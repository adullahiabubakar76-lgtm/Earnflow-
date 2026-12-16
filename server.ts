import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  getEarnflowAdminAuth,
  getEarnflowAdminDb,
} from './src/server/firebaseAdmin.ts';
import {
  verifyTelegramInitData,
  buildSignedTestInitData,
  signServerReceipt,
  verifyFirebaseAdminBearer,
  verifyFirebaseUserBearer,
  ReplayGuard,
  SlidingWindowRateLimiter,
} from './src/server/security.ts';
import { adAdapters, getAdapter } from './src/server/adapters/adNetworks.ts';
import { adsGramBotAdapter } from './src/server/adapters/adsgramBotAdapter.ts';
import { adsGramRewardStore } from './src/server/adsgramStore.ts';
import { adminPasscodeStore } from './src/server/adminPasscode.ts';
import { supabaseBridge, validateSupabaseUrl } from './src/server/supabaseBridge.ts';
import {
  revenueLedgerStore,
  type AdPlatform,
  type RevenueTxStatus,
} from './src/server/revenueLedger.ts';
import { payoutAdapters } from './src/server/adapters/payoutProviders.ts';
import {
  buildTelegramMenuButtonPayload,
  handleTelegramCommand,
  sanitizeReplyMarkupForTelegram,
  TELEGRAM_BOT_COMMANDS,
  validatePublicAppOrigin,
} from './src/server/botHandlers.ts';


async function verifyFirebaseUserBearer(
  authorization: string | undefined,
  expectedProjectId: string
): Promise<{
  ok: boolean;
  uid?: string;
  emailVerified?: boolean;
  error?: string;
}> {
  try {
    if (!authorization?.startsWith('Bearer ')) {
      return { ok: false, error: 'Authentication token is missing.' };
    }

    const idToken = authorization.slice(7).trim();

    if (!idToken) {
      return { ok: false, error: 'Authentication token is empty.' };
    }

    const decodedToken =
      await getEarnflowAdminAuth().verifyIdToken(idToken);

    if (decodedToken.aud !== expectedProjectId) {
      return { ok: false, error: 'Invalid Firebase project.' };
    }

    return {
      ok: true,
      uid: decodedToken.uid,
      emailVerified: decodedToken.email_verified === true,
    };
  } catch {
    return {
      ok: false,
      error: 'Firebase authentication failed. Please sign in again.',
    };
  }
}

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '256kb' }));

const adReplayGuard = new ReplayGuard();
const cpaReplayGuard = new ReplayGuard();
const apiRateLimiter = new SlidingWindowRateLimiter(30, 60_000);
const adsgramRateLimiter = new SlidingWindowRateLimiter(25, 60_000);
const adminPasscodeRateLimiter = new SlidingWindowRateLimiter(10, 15 * 60_000);

function getClientKey(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  const ip = typeof fwd === 'string' ? fwd.split(',')[0].trim() : req.ip || 'unknown';
  return ip;
}

function getAdminSessionHeader(req: express.Request): string | undefined {
  const header = req.headers['x-admin-session'];
  return typeof header === 'string' ? header : undefined;
}

async function ensureSupabaseHydrated() {
  if (!supabaseBridge.isConfigured()) return;
  await supabaseBridge.ensureHydrated({
    onHydrateRevenue: (snap) => revenueLedgerStore.hydrateFromSnapshot(snap),
    onHydrateAdsGram: (snap) => adsGramRewardStore.hydrateFromSnapshot(snap),
  });
}

async function sendTelegramNotification(chatId: string | number, text: string) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
  } catch (err) {
    console.error('Telegram notification error:', err);
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'earnflow-api',
    telegramBotConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    telegramBotMode: telegramBotRuntimeState.mode,
    telegramBotUsername: telegramBotRuntimeState.botUsername,
    telegramLastError: telegramBotRuntimeState.lastError,
    adsunConfigured: Boolean(process.env.ADSUN_API_KEY && process.env.ADSUN_API_SECRET),
    adsgramConfigured: adsGramBotAdapter.isLiveConfigured,
    paystackConfigured: Boolean(process.env.PAYSTACK_SECRET_KEY),
    adminPasscodeConfigured: adminPasscodeStore.isConfigured(),
    supabaseConfigured: supabaseBridge.isConfigured(),
  });
});

// ============================================================================
// ADMIN PASSCODE AUTHENTICATION (SERVER-SIDE SCRYPT / ENV OVERRIDE)
// ============================================================================
app.get('/api/admin/passcode/status', async (req, res) => {
  const userCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );
  if (!userCheck.ok || !userCheck.uid) {
    return res.status(401).json({ error: userCheck.error || 'Authentication required.' });
  }
  const sessionCheck = adminPasscodeStore.verifySessionToken(
    getAdminSessionHeader(req),
    userCheck.uid
  );
  return res.json({
    ...adminPasscodeStore.getStatus(),
    sessionValid: sessionCheck.ok,
  });
});

app.post('/api/admin/passcode/setup', async (req, res) => {
  const clientIp = getClientKey(req);
  if (!adminPasscodeRateLimiter.allow(`adm_setup:${clientIp}`)) {
    return res.status(429).json({ error: 'Too many admin setup attempts. Please wait 15 minutes.' });
  }
  const userCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );
  if (!userCheck.ok || !userCheck.uid || !userCheck.emailVerified) {
    return res.status(401).json({ error: 'Verified sign-in is required to configure the admin password.' });
  }
  const { password } = req.body ?? {};
  const result = adminPasscodeStore.claimInitialPasscode(
    typeof password === 'string' ? password : '',
    userCheck.uid
  );
  if (!result.ok) {
    return res.status(result.httpStatus).json({ error: result.error });
  }
  return res.json({
    ok: true,
    mode: result.mode,
    adminSessionToken: result.token,
    expiresAt: result.expiresAt,
  });
});

app.post('/api/admin/passcode/verify', async (req, res) => {
  const clientIp = getClientKey(req);
  if (!adminPasscodeRateLimiter.allow(`adm_verify:${clientIp}`)) {
    return res.status(429).json({ error: 'Too many password attempts. Please wait 15 minutes.' });
  }
  const userCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );
  if (!userCheck.ok || !userCheck.uid || !userCheck.emailVerified) {
    return res.status(401).json({ error: 'Verified sign-in is required to unlock Admin Console.' });
  }
  const { password } = req.body ?? {};
  const result = adminPasscodeStore.verifyPasscode(
    typeof password === 'string' ? password : '',
    userCheck.uid
  );
  if (!result.ok) {
    return res.status(result.httpStatus).json({ error: result.error });
  }
  return res.json({
    ok: true,
    mode: result.mode,
    adminSessionToken: result.token,
    expiresAt: result.expiresAt,
  });
});

// ============================================================================
// ADSGRAM TELEGRAM BOT REWARD URL & BOT AD INTEGRATION
// ============================================================================
async function handleAdsGramRewardCallback(req: express.Request, res: express.Response) {
  const clientIp = getClientKey(req);
  if (!adsgramRateLimiter.allow(`ag_cb:${clientIp}`)) {
    return res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      error: 'Too many reward callback requests.',
    });
  }
  await ensureSupabaseHydrated();

  const parsed = adsGramBotAdapter.parseRewardCallback(
    req.query as Record<string, unknown>,
    req.body as Record<string, unknown> | undefined
  );

  const result = adsGramRewardStore.processRewardClaim({
    telegramUserId: parsed.telegramUserId,
    claimReference: parsed.claimReference,
    providedSecret: parsed.providedSecret,
    clientIp,
    method: req.method,
    rawParams: parsed.rawParams,
  });

  let ledgerEntryId: string | null = null;
  let ledgerStatus: string | null = null;
  if (result.ok && result.telegramUserId && result.transaction) {
    const verified = revenueLedgerStore.markActivityVerified({
      platform: 'adsgram',
      adReferenceId: result.transaction.sessionId,
      telegramUserId: result.telegramUserId,
      campaignId: 'adsgram_bot_block',
      estimatedPendingUserCents: result.transaction.rewardAmountUsdCents,
    });
    ledgerEntryId = verified.entry.transactionId;
    ledgerStatus = verified.entry.status;

    const estUsd = `$${(result.transaction.rewardAmountUsdCents / 100).toFixed(2)}`;
    const revAcct = revenueLedgerStore.ensureUserAccount(result.telegramUserId);
    const pendingUsd = `$${(revAcct.pendingRewardsUsdCents / 100).toFixed(2)}`;
    const availUsd = `$${(revAcct.availableWithdrawalUsdCents / 100).toFixed(2)}`;
    await sendTelegramNotification(
      result.telegramUserId,
      `AdsGram Activity Verified\n\nEst. User Share (${revenueLedgerStore.getConfig().userSharePct}%): ${estUsd}\nStatus: VERIFIED (awaiting publisher net revenue approval before withdrawal)\nPending Approval: ${pendingUsd}\nAvailable to Withdraw: ${availUsd}\nRef: ${ledgerEntryId}`
    );
  }

  return res.status(result.httpStatus).json({
    ok: result.ok,
    code: result.code,
    message: result.message,
    telegramUserId: result.telegramUserId,
    transactionId: result.transaction?.transactionId ?? null,
    ledgerTransactionId: ledgerEntryId,
    ledgerStatus,
    rewardAmountUsdCents: result.transaction?.rewardAmountUsdCents ?? 0,
    newBalanceUsdCents: result.newBalanceUsdCents ?? null,
  });
}

// Public HTTPS Reward URL endpoint for AdsGram Bot Ad Block configuration
app.get('/api/adsgram/reward', handleAdsGramRewardCallback);
app.post('/api/adsgram/reward', handleAdsGramRewardCallback);

// Fetch an ad from AdsGram Bot API (/advbot) and issue a 1-hour server-side ad session
app.post('/api/adsgram/bot-ad', async (req, res) => {
  const clientIp = getClientKey(req);
  if (!adsgramRateLimiter.allow(`ag_ad:${clientIp}`)) {
    return res.status(429).json({ error: 'Too many ad requests.' });
  }

  const { telegramUserId, username, firstName, language, sandboxPreview } = req.body ?? {};
  const tgid = String(telegramUserId || '').trim();
  if (!/^\d+$/.test(tgid)) {
    return res.status(400).json({ error: 'Valid numeric telegramUserId is required.' });
  }

  // Require server-side bot/admin authorization unless explicitly requesting sandbox preview
  const authHeader = req.headers.authorization;
  if (!sandboxPreview) {
    const adminCheck = await verifyFirebaseAdminBearer(
      authHeader,
      firebaseConfig.projectId,
      getAdminSessionHeader(req)
    );
    const botSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    const headerBotSecret = req.headers['x-earnflow-bot-secret'];
    const botAuthorized = Boolean(botSecret && headerBotSecret === botSecret);
    if (!adminCheck.ok && !botAuthorized) {
      return res.status(401).json({ error: 'Unauthorized ad fetch request.' });
    }
  }

  try {
    const appBaseUrl =
      process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const fetched = await adsGramBotAdapter.fetchBotAd({
      telegramUserId: tgid,
      language: typeof language === 'string' ? language : 'en',
      appBaseUrl,
      sandboxFallback: Boolean(sandboxPreview) || !adsGramBotAdapter.isLiveConfigured,
    });

    const session = adsGramRewardStore.issueAdSession({
      telegramUserId: tgid,
      blockId: fetched.blockId,
      username: typeof username === 'string' ? username : undefined,
      firstName: typeof firstName === 'string' ? firstName : undefined,
      sandboxMode: fetched.sandboxMode,
    });

    const ledgerEntry = revenueLedgerStore.recordPendingActivity({
      platform: 'adsgram',
      telegramUserId: tgid,
      adReferenceId: session.sessionId,
      campaignId: fetched.blockId,
      estimatedPendingUserCents: adsGramBotAdapter.config.rewardAmountUsdCents,
    });

    return res.json({
      ok: true,
      sandboxMode: fetched.sandboxMode,
      blockId: fetched.blockId,
      sessionId: session.sessionId,
      ledgerTransactionId: ledgerEntry.entry.transactionId,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      ad: fetched.ad,
    });
  } catch (err) {
    return res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to fetch AdsGram bot ad.',
    });
  }
});

// Admin endpoints for AdsGram Bot Rewards monitoring & configuration
app.get('/api/adsgram/admin/summary', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  await ensureSupabaseHydrated();
  const search = typeof req.query.tgid === 'string' ? req.query.tgid : undefined;
  return res.json(adsGramRewardStore.getAdminSummary(search));
});

app.post('/api/adsgram/admin/config', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { rewardAmountUsdCents, minWatchSeconds, maxClaimsPerHourPerUser } = req.body ?? {};
  if (typeof rewardAmountUsdCents === 'number' && rewardAmountUsdCents >= 1 && rewardAmountUsdCents <= 500) {
    adsGramBotAdapter.config.rewardAmountUsdCents = Math.round(rewardAmountUsdCents);
  }
  if (typeof minWatchSeconds === 'number' && minWatchSeconds >= 0 && minWatchSeconds <= 120) {
    adsGramBotAdapter.config.minWatchSeconds = Math.round(minWatchSeconds);
  }
  if (
    typeof maxClaimsPerHourPerUser === 'number' &&
    maxClaimsPerHourPerUser >= 1 &&
    maxClaimsPerHourPerUser <= 100
  ) {
    adsGramBotAdapter.config.maxClaimsPerHourPerUser = Math.round(maxClaimsPerHourPerUser);
  }
  void supabaseBridge.syncAdsGramConfig(adsGramBotAdapter.config);
  return res.json({ ok: true, config: adsGramBotAdapter.config });
});

// ============================================================================
// REVENUE MANAGEMENT & 50/50 PAYMENT SYSTEM APIs
// ============================================================================
app.get('/api/revenue/admin/summary', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  await ensureSupabaseHydrated();

  const platformParam = typeof req.query.platform === 'string' ? req.query.platform : 'all';
  const platform: AdPlatform | 'all' =
    platformParam === 'adsgram' || platformParam === 'adsun' ? platformParam : 'all';
  const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
  const validStatuses: RevenueTxStatus[] = [
    'PENDING',
    'VERIFIED',
    'APPROVED',
    'SETTLED',
    'REJECTED',
    'REVERSED',
  ];
  const status: RevenueTxStatus | 'all' = validStatuses.includes(statusParam as RevenueTxStatus)
    ? (statusParam as RevenueTxStatus)
    : 'all';

  return res.json(
    revenueLedgerStore.getAdminDashboardSummary({
      platform,
      telegramUserId: typeof req.query.tgid === 'string' ? req.query.tgid : undefined,
      status,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
    })
  );
});

app.post('/api/revenue/admin/config', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { userSharePct, minWithdrawalUsdCents } = req.body ?? {};
  const updated = revenueLedgerStore.updateConfig({
    userSharePct: typeof userSharePct === 'number' ? userSharePct : undefined,
    minWithdrawalUsdCents:
      typeof minWithdrawalUsdCents === 'number' ? minWithdrawalUsdCents : undefined,
  });
  return res.json({ ok: true, config: updated });
});

app.post('/api/revenue/admin/approve', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { transactionId, grossRevenueUsdCents, feesAdjustmentsUsdCents, userSharePctOverride } =
    req.body ?? {};
  const result = revenueLedgerStore.approveRevenue({
    transactionId: String(transactionId || ''),
    grossRevenueUsdCents: Number(grossRevenueUsdCents),
    feesAdjustmentsUsdCents: Number(feesAdjustmentsUsdCents ?? 0),
    userSharePctOverride:
      typeof userSharePctOverride === 'number' ? userSharePctOverride : undefined,
  });
  return res.status(result.httpStatus).json(result);
});

app.post('/api/revenue/admin/settle', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { transactionId } = req.body ?? {};
  const result = revenueLedgerStore.settleRevenue({ transactionId: String(transactionId || '') });
  return res.status(result.httpStatus).json(result);
});

app.post('/api/revenue/admin/reject', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { transactionId, reason } = req.body ?? {};
  const result = revenueLedgerStore.rejectActivity({
    transactionId: String(transactionId || ''),
    reason: String(reason || 'Rejected by network/compliance audit.'),
  });
  return res.status(result.httpStatus).json(result);
});

app.post('/api/revenue/admin/reverse', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { transactionId, reason } = req.body ?? {};
  const result = revenueLedgerStore.reverseRevenue({
    transactionId: String(transactionId || ''),
    reason: String(reason || 'Advertiser revenue reversal / invalid traffic.'),
  });
  return res.status(result.httpStatus).json(result);
});

app.post('/api/revenue/admin/withdrawal-decide', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { withdrawalId, decision, note } = req.body ?? {};
  if (decision !== 'approved' && decision !== 'paid' && decision !== 'failed') {
    return res.status(400).json({ error: 'Decision must be approved, paid, or failed.' });
  }
  const result = revenueLedgerStore.decideWithdrawal({
    withdrawalId: String(withdrawalId || ''),
    decision,
    note: typeof note === 'string' ? note : undefined,
  });
  return res.status(result.httpStatus).json(result);
});

app.post('/api/revenue/admin/record-verified-test', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const { platform, telegramUserId, adReferenceId, campaignId, estimatedPendingUserCents } =
    req.body ?? {};
  const resolvedPlatform: AdPlatform = platform === 'adsun' ? 'adsun' : 'adsgram';
  const tgid = String(telegramUserId || '842019552').trim();
  const refId =
    String(adReferenceId || '').trim() ||
    `${resolvedPlatform}_test_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

  const resVerified = revenueLedgerStore.markActivityVerified({
    platform: resolvedPlatform,
    adReferenceId: refId,
    telegramUserId: tgid,
    campaignId: String(campaignId || `${resolvedPlatform}_sample_block`),
    estimatedPendingUserCents: Number(estimatedPendingUserCents) || 5,
  });
  return res.json({ ok: true, entry: resVerified.entry });
});

app.get('/api/revenue/user/summary', async (req, res) => {
  const userCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );
  if (!userCheck.ok || !userCheck.uid) {
    return res.status(401).json({ error: userCheck.error || 'Authentication required.' });
  }
  await ensureSupabaseHydrated();
  const tgid = String(req.query.tgid || userCheck.uid).trim();
  return res.json(revenueLedgerStore.getUserDashboardSummary(tgid));
});

// ============================================================================
// SUPABASE POSTGRESQL SYNC & MIGRATION APIs
// ============================================================================
app.get('/api/admin/supabase/status', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const report = await supabaseBridge.verifyTables();
  return res.json(report);
});

app.post('/api/admin/supabase/verify', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const report = await supabaseBridge.verifyTables();
  return res.json(report);
});

app.post('/api/admin/supabase/sync', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const rev = revenueLedgerStore.exportSnapshot();
  const ag = adsGramRewardStore.exportSnapshot();
  const report = await supabaseBridge.syncFullSnapshot({
    ...rev,
    ...ag,
  });
  return res.json(report);
});

app.get('/api/admin/supabase/migrations', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  try {
    const sql = await supabaseBridge.getCombinedMigrationsSql();
    return res.json({ ok: true, sql });
  } catch {
    return res.status(500).json({ error: 'Unable to load Supabase migration scripts.' });
  }
});

app.post('/api/supabase/sync-profile', async (req, res) => {
  const userCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );
  if (!userCheck.ok || !userCheck.uid) {
    return res.status(401).json({ error: userCheck.error || 'Authentication required.' });
  }
  if (!supabaseBridge.isConfigured()) {
    return res.json({ ok: true, synced: false });
  }
  const body = req.body ?? {};
  const result = await supabaseBridge.syncUserProfile({
    firebaseUid: userCheck.uid,
    telegramUserId: typeof body.telegramUserId === 'string' ? body.telegramUserId : undefined,
    firstName: typeof body.firstName === 'string' ? body.firstName : 'EarnFlow Member',
    username: typeof body.username === 'string' ? body.username : undefined,
    country: typeof body.country === 'string' ? body.country : 'US',
    language: typeof body.language === 'string' ? body.language : 'en',
    referralCode: typeof body.referralCode === 'string' ? body.referralCode : `EF${userCheck.uid.slice(0, 6).toUpperCase()}`,
    accountStatus: typeof body.accountStatus === 'string' ? body.accountStatus : 'active',
    verificationStatus: typeof body.verificationStatus === 'string' ? body.verificationStatus : 'unverified',
    legalAccepted: Boolean(body.legalAccepted),
  });
  return res.json({
    ok: true,
    synced: result.ok,
    schemaPending: Boolean(result.missingSchema),
  });
});

app.post('/api/revenue/user/withdraw', async (req, res) => {
  const userCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );
  if (!userCheck.ok || !userCheck.uid) {
    return res.status(401).json({ error: userCheck.error || 'Authentication required.' });
  }
  const { telegramUserId, amountUsdCents, methodKey, methodName, payoutDetails, country } =
    req.body ?? {};
  const resolvedCountry = String(country || 'US');
  const resolvedDetails = String(payoutDetails || '');
  if (methodKey && payoutAdapters[String(methodKey)]) {
    const check = payoutAdapters[String(methodKey)].validateDetails(
      resolvedCountry,
      resolvedDetails
    );
    if (!check.valid) {
      return res.status(400).json({ error: check.reason, message: check.reason });
    }
  }
  const tgid = String(telegramUserId || userCheck.uid).trim();
  const result = revenueLedgerStore.requestWithdrawal({
    telegramUserId: tgid,
    amountUsdCents: Number(amountUsdCents),
    methodName: String(methodName || 'Operations Payout'),
    payoutDetails: resolvedDetails,
    country: resolvedCountry,
  });
  return res.status(result.httpStatus).json(result);
});

// PART 2: Telegram Mini App initData verification


const telegramId = String(result.user.id);
const adminDb = getEarnflowAdminDb();

// If a Google/Firebase user is already signed in,
// use their existing account when linking Telegram.
let authenticatedUid: string | undefined;

if (req.headers.authorization) {
  const authCheck = await verifyFirebaseUserBearer(
    req.headers.authorization,
    firebaseConfig.projectId
  );

  if (!authCheck.ok || !authCheck.uid) {
    return res.status(401).json({
      verified: false,
      error: 'Your existing account session could not be verified.',
    });
  }

  authenticatedUid = authCheck.uid;
}

// Find accounts already linked to this Telegram ID.
const matches = await adminDb
  .collection('profiles')
  .where('telegramUserId', '==', telegramId)
  .limit(2)
  .get();

if (matches.size > 1) {
  return res.status(409).json({
    verified: false,
    error: 'Multiple accounts are linked to this Telegram ID. Support is required.',
  });
}

let firebaseUid: string;

if (!matches.empty) {
  const linkedUid = matches.docs[0].id;

  // Never silently merge two different accounts.
  if (authenticatedUid && authenticatedUid !== linkedUid) {
    return res.status(409).json({
      verified: false,
      error: 'This Telegram account is already linked to another Earnflow account.',
    });
  }

  firebaseUid = linkedUid;
} else if (authenticatedUid) {
  // Link Telegram to the currently authenticated account.
  firebaseUid = authenticatedUid;

  const profileRef = adminDb.collection('profiles').doc(firebaseUid);
  const profileSnap = await profileRef.get();

  if (profileSnap.exists) {
    const profileData = profileSnap.data() || {};
    const existingTelegramId = profileData.telegramUserId;

    if (
      existingTelegramId &&
      String(existingTelegramId) !== telegramId
    ) {
      return res.status(409).json({
        verified: false,
        error: 'This Earnflow account is already linked to another Telegram account.',
      });
    }

    await profileRef.set({
      telegramUserId: telegramId,
      username: result.user.username || profileData.username || '',
      firstName: result.user.first_name || profileData.firstName || 'EarnFlow Member',
      verificationStatus: 'telegram_verified',
      updatedAt: new Date(),
    }, { merge: true });
  }
} else {
  // No existing linked account or signed-in Firebase account.
  firebaseUid = `tg_${telegramId}`;
}



    return res.json({
      verified: true,
      sandboxMode: false,
      user: result.user,
      authDate: result.authDate,
      startParam: result.startParam ?? null,
      firebaseUid,
      customToken,
    });
  } catch (error) {
    console.error('Telegram authentication error:', error);

    return res.status(500).json({
      verified: false,
      error: 'Unable to complete Telegram sign-in.',
    });
  }
});

// PART 4 & 10: Advertising network status & country-filtered campaigns
app.get('/api/ad-networks/status', async (_req, res) => {
  const reports = await Promise.all(Object.values(adAdapters).map((a) => a.getProviderReport()));
  res.json({
    networks: reports.map((r) => ({
      ...r,
      displayName: adAdapters[r.networkId]?.displayName || r.networkId,
    })),
  });
});

app.get('/api/ad-networks/campaigns', async (req, res) => {
  const country = typeof req.query.country === 'string' ? req.query.country.toUpperCase() : 'US';
  const results = await Promise.all(
    Object.values(adAdapters).map((adapter) => adapter.getAvailableCampaigns(country))
  );
  res.json({
    country,
    campaigns: results.flat(),
  });
});

// PART 4A: Initiate rewarded ad placement
app.post('/api/ads/initiate', async (req, res) => {
  const { userId, telegramUserId, campaignId, networkId, countryCode } = req.body ?? {};
  if (!userId || !campaignId || !networkId) {
    return res.status(400).json({ error: 'userId, campaignId, and networkId are required.' });
  }
  if (!apiRateLimiter.allow(`ad:${userId}`)) {
    return res.status(429).json({ error: 'Rate limit exceeded for ad events.' });
  }

  const adapter = getAdapter(String(networkId));
  if (!adapter) {
    return res.status(404).json({ error: 'Unknown advertising network adapter.' });
  }
  if (adapter.getStatus() === 'pending_verification' || adapter.getStatus() === 'disabled') {
    return res.status(403).json({
      error: `${adapter.displayName} is not active for live placements.`,
    });
  }

  const campaign = await adapter.getCampaignDetails(String(campaignId));
  if (!campaign) {
    return res.status(404).json({ error: 'Campaign not found or inactive.' });
  }
  const cc = String(countryCode || 'US').toUpperCase();
  if (!campaign.eligibleCountries.includes(cc)) {
    return res.status(403).json({ error: `Campaign is not eligible in ${cc}.` });
  }

  const registration = await adapter.registerEligibleAdEvent({
    userId: String(userId),
    campaignId: String(campaignId),
    countryCode: cc,
  });

  if (networkId === 'adsun') {
    const sharePct = revenueLedgerStore.getConfig().userSharePct;
    const estPending = Math.floor((campaign.payoutUsdCents * sharePct) / 100);
    revenueLedgerStore.recordPendingActivity({
      platform: 'adsun',
      telegramUserId: String(telegramUserId || userId),
      firebaseUid: String(userId),
      adReferenceId: registration.eventId,
      campaignId: String(campaignId),
      estimatedPendingUserCents: estPending,
    });
  }

  res.json({
    ...registration,
    expectedRewardUsdCents: campaign.userRewardUsdCents,
    grossPayoutUsdCents: campaign.payoutUsdCents,
  });
});

// PART 4A & 10: Server-side rewarded ad completion callback
// Strict rule: Completion callback only marks activity VERIFIED (or REJECTED/REVERSED).
// Actual payable reward unlocks strictly via backend revenue approval (50/50 split on net revenue).
app.post('/api/ads/callback', async (req, res) => {
  const { eventId, userId, telegramUserId, campaignId, networkId, signature, eventStatus } =
    req.body ?? {};
  if (!eventId || !userId || !campaignId || !networkId) {
    return res.status(400).json({ error: 'Missing required callback fields.' });
  }

  const adapter = getAdapter(String(networkId));
  if (!adapter) {
    return res.status(404).json({ error: 'Unknown advertising network.' });
  }

  if (!adReplayGuard.consume(`${networkId}:${eventId}`)) {
    return res.status(409).json({ error: 'Duplicate ad event callback rejected (replay protection).' });
  }

  const campaign = await adapter.getCampaignDetails(String(campaignId));
  if (!campaign) {
    return res.status(404).json({ error: 'Campaign not found.' });
  }

  const sig = String(signature || '');
  if (!adapter.verifySignature({ eventId, userId, campaignId }, sig)) {
    return res.status(401).json({ error: 'Invalid ad network callback signature.' });
  }

  const sharePct = revenueLedgerStore.getConfig().userSharePct;
  const result = await adapter.processConversionCallback(
    {
      eventId: String(eventId),
      campaignId: String(campaignId),
      userId: String(userId),
      grossUsdCents: campaign.payoutUsdCents,
      eventStatus: eventStatus === 'rejected' || eventStatus === 'reversed' ? eventStatus : 'approved',
      signature: sig,
      timestamp: Date.now(),
    },
    sharePct
  );

  let ledgerEntryId: string | null = null;
  let ledgerStatus: string | null = null;
  if (networkId === 'adsun') {
    const resolvedTgId = String(telegramUserId || userId);
    const verified = revenueLedgerStore.markActivityVerified({
      platform: 'adsun',
      adReferenceId: String(eventId),
      telegramUserId: resolvedTgId,
      firebaseUid: String(userId),
      campaignId: String(campaignId),
      estimatedPendingUserCents: result.userRewardUsdCents,
    });
    if (eventStatus === 'rejected') {
      const rej = revenueLedgerStore.rejectActivity({
        transactionId: verified.entry.transactionId,
        reason: 'Adsun completion callback reported rejected activity.',
      });
      ledgerEntryId = verified.entry.transactionId;
      ledgerStatus = rej.entry?.status ?? 'REJECTED';
    } else {
      ledgerEntryId = verified.entry.transactionId;
      ledgerStatus = verified.entry.status; // 'VERIFIED' — awaits publisher net revenue approval
    }
  }

  res.json({
    ...result,
    eventId,
    ledgerTransactionId: ledgerEntryId,
    ledgerStatus,
    txId: `tx_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
    reference: `AD_${String(eventId).slice(0, 14).toUpperCase()}`,
  });
});

// PART 4B: CPA Offer click tracking & postback verification
app.post('/api/cpa/click', async (req, res) => {
  const { userId, campaignId, networkId, countryCode } = req.body ?? {};
  if (!userId || !campaignId || !networkId) {
    return res.status(400).json({ error: 'userId, campaignId, and networkId are required.' });
  }
  const adapter = getAdapter(String(networkId));
  if (!adapter) {
    return res.status(404).json({ error: 'CPA provider adapter not found.' });
  }
  const campaign = await adapter.getCampaignDetails(String(campaignId));
  if (!campaign || !campaign.supportsIncentivizedCash) {
    return res.status(403).json({ error: 'Only incentivized-cash approved CPA offers are allowed.' });
  }
  const cc = String(countryCode || 'US').toUpperCase();
  if (!campaign.eligibleCountries.includes(cc)) {
    return res.status(403).json({ error: `Offer unavailable in ${cc}.` });
  }

  const clickReference = `CLK_${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
  const signature = signServerReceipt({ clickReference, userId, campaignId });
  res.json({
    clickReference,
    campaignId,
    networkId,
    expectedUserRewardUsdCents: campaign.userRewardUsdCents,
    grossUsdCents: campaign.payoutUsdCents,
    signature,
    sandboxMode: campaign.sandboxOnly,
  });
});

app.post('/api/cpa/postback', async (req, res) => {
  const { clickReference, userId, campaignId, networkId, status, grossUsdCents, signature } =
    req.body ?? {};
  if (!clickReference || !userId || !campaignId || !networkId) {
    return res.status(400).json({ error: 'Missing required CPA postback fields.' });
  }

  const replayKey = `cpa:${networkId}:${clickReference}:${status || 'approved'}`;
  if (!cpaReplayGuard.consume(replayKey)) {
    return res.status(409).json({ error: 'Duplicate CPA conversion postback ignored.' });
  }

  const adapter = getAdapter(String(networkId));
  if (!adapter) {
    return res.status(404).json({ error: 'Unknown CPA network.' });
  }

  const campaign = await adapter.getCampaignDetails(String(campaignId));
  const gross = Number(grossUsdCents) || campaign?.payoutUsdCents || 100;
  const resolvedStatus =
    status === 'rejected' || status === 'reversed' ? status : 'approved';

  const result = await adapter.processConversionCallback({
    eventId: String(clickReference),
    clickReference: String(clickReference),
    campaignId: String(campaignId),
    userId: String(userId),
    grossUsdCents: gross,
    eventStatus: resolvedStatus,
    signature: String(signature || 'sandbox_postback_sig'),
    timestamp: Date.now(),
  });

  res.json({
    ...result,
    conversionId: `cnv_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    clickReference,
  });
});

// PART 7: Withdrawal validation & payout adapter execution
app.post('/api/withdrawals/execute-payout', async (req, res) => {
  const { withdrawalId, userId, methodKey, amountUsdCents, country, payoutDetails } = req.body ?? {};
  if (!withdrawalId || !userId || !methodKey || !amountUsdCents || !country || !payoutDetails) {
    return res.status(400).json({ error: 'Missing withdrawal payout parameters.' });
  }

  const adapter = payoutAdapters[String(methodKey)] || payoutAdapters.manual_admin;
  const check = adapter.validateDetails(String(country), String(payoutDetails));
  if (!check.valid) {
    return res.status(400).json({ error: check.reason });
  }

  const result = await adapter.initiatePayout({
    withdrawalId: String(withdrawalId),
    userId: String(userId),
    amountUsdCents: Number(amountUsdCents),
    country: String(country),
    payoutDetails: String(payoutDetails),
  });

  res.json(result);
});

// PART 1 & AdsGram Bot Integration: Shared Telegram Update Processor + Webhook + Preview + Auto-Polling
interface TelegramUpdate {
  update_id?: number;
  message?: {
    chat?: { id: number };
    from?: { id: number; username?: string; first_name?: string; language_code?: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    from?: { id: number; username?: string; first_name?: string; language_code?: string };
    message?: { chat?: { id: number } };
    data?: string;
  };
}

let resolvedBotUsername = process.env.TELEGRAM_BOT_USERNAME || 'EarnFlowBot';
let telegramBotRuntimeState: {
  mode: 'unconfigured' | 'polling' | 'webhook';
  botUsername: string;
  configuredMiniAppUrl: string | null;
  webhookUrl: string | null;
  lastError: string | null;
} = {
  mode: 'unconfigured',
  botUsername: resolvedBotUsername,
  configuredMiniAppUrl: null,
  webhookUrl: null,
  lastError: null,
};

async function callTelegramApi(method: string, payload: Record<string, unknown>) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as { ok?: boolean; description?: string; result?: unknown };
    if (!res.ok || !json.ok) {
      console.error(`Telegram API ${method} failed:`, json.description || res.status);
    }
    return json;
  } catch (err) {
    console.error(`Telegram API ${method} network error:`, err);
    return null;
  }
}

async function processTelegramUpdate(
  update: TelegramUpdate,
  appUrl: string,
  options?: { sendToTelegram?: boolean }
) {
  const sendToTelegram = options?.sendToTelegram ?? true;
  const msg = update?.message;
  const cb = update?.callback_query;
  const text: string = msg?.text || cb?.data || '/help';
  const chatId: number | undefined = msg?.chat?.id ?? cb?.message?.chat?.id;
  const from = msg?.from ?? cb?.from;
  const tgid = from?.id ? String(from.id) : String(chatId ?? '842019552');

  if (sendToTelegram && cb?.id) {
    await callTelegramApi('answerCallbackQuery', { callback_query_id: cb.id });
  }

  adsGramRewardStore.ensureBotUser({
    telegramUserId: tgid,
    username: from?.username,
    firstName: from?.first_name,
  });
  const summary = adsGramRewardStore.getUserSummary(tgid);
  const revSummary = revenueLedgerStore.getUserDashboardSummary(tgid);

  const responsePayload = handleTelegramCommand(text, {
    appUrl,
    botUsername: resolvedBotUsername,
    referralCode: `EF${tgid}`,
    botBalanceUsd: `$${(revSummary.account.availableWithdrawalUsdCents / 100).toFixed(2)}`,
    botTotalEarnedUsd: `$${(revSummary.account.totalLifetimeEarningsUsdCents / 100).toFixed(2)}`,
    approvedWithdrawableUsd: `$${(revSummary.account.availableWithdrawalUsdCents / 100).toFixed(2)}`,
    pendingRevenueUsd: `$${(revSummary.account.pendingRewardsUsdCents / 100).toFixed(2)}`,
    recentAdsGramTx: summary.recentTransactions,
    activeAdsGramSessions: summary.activeSessionsCount,
  });

  if (responsePayload.action === 'FETCH_ADSGRAM_AD') {
    try {
      const fetched = await adsGramBotAdapter.fetchBotAd({
        telegramUserId: tgid,
        language: from?.language_code || 'en',
        appBaseUrl: appUrl,
        sandboxFallback: !adsGramBotAdapter.isLiveConfigured,
      });
      const issuedSession = adsGramRewardStore.issueAdSession({
        telegramUserId: tgid,
        blockId: fetched.blockId,
        username: from?.username,
        firstName: from?.first_name,
        sandboxMode: fetched.sandboxMode,
      });
      revenueLedgerStore.recordPendingActivity({
        platform: 'adsgram',
        telegramUserId: tgid,
        adReferenceId: issuedSession.sessionId,
        campaignId: fetched.blockId,
        estimatedPendingUserCents: adsGramBotAdapter.config.rewardAmountUsdCents,
      });

      const rawAdKeyboard = {
        inline_keyboard: [
          [{ text: fetched.ad.button_name, url: fetched.ad.click_url }],
          [{ text: fetched.ad.button_reward_name, url: fetched.ad.reward_url }],
          [{ text: 'My Balance', callback_data: 'my_balance' }],
        ],
      };
      const safeAdKeyboard = sanitizeReplyMarkupForTelegram(rawAdKeyboard);

      if (sendToTelegram && process.env.TELEGRAM_BOT_TOKEN && chatId) {
        if (fetched.ad.image_url) {
          await callTelegramApi('sendPhoto', {
            chat_id: chatId,
            photo: fetched.ad.image_url,
            caption: fetched.ad.text_html,
            parse_mode: 'HTML',
            protect_content: true,
            reply_markup: safeAdKeyboard,
          });
        } else {
          await callTelegramApi('sendMessage', {
            chat_id: chatId,
            text: fetched.ad.text_html,
            parse_mode: 'HTML',
            protect_content: true,
            reply_markup: safeAdKeyboard,
          });
        }
      }

      return {
        ok: true,
        adDelivered: true,
        sandboxMode: fetched.sandboxMode,
        previewReply: {
          text: fetched.ad.text_html.replace(/<[^>]+>/g, ''),
          reply_markup: rawAdKeyboard,
        },
      };
    } catch (err) {
      const fallbackText =
        err instanceof Error
          ? `No advertisements available right now (${err.message}). Normal bot commands remain available.`
          : 'No advertisements available right now. Normal bot commands remain available.';
      if (sendToTelegram && process.env.TELEGRAM_BOT_TOKEN && chatId) {
        await callTelegramApi('sendMessage', {
          chat_id: chatId,
          text: fallbackText,
        });
      }
      return {
        ok: false,
        error: fallbackText,
        previewReply: { text: fallbackText },
      };
    }
  }

  if (sendToTelegram && process.env.TELEGRAM_BOT_TOKEN && chatId) {
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: responsePayload.text,
      reply_markup: sanitizeReplyMarkupForTelegram(responsePayload.reply_markup),
    });
  }

  return { ok: true, previewReply: responsePayload };
}

// Interactive Bot Preview endpoint (used inside ProfileView UI without requiring webhook secret)
app.post('/api/telegram/preview', async (req, res) => {
  if (!apiRateLimiter.allow(`tg_prev:${getClientKey(req)}`)) {
    return res.status(429).json({ error: 'Too many preview requests.' });
  }
  const { command, telegramUserId, firstName, username } = req.body ?? {};
  const tgidNum = /^\d+$/.test(String(telegramUserId || '')) ? Number(telegramUserId) : 842019552;
  const appUrl =
    process.env.APP_URL || `${req.protocol}://${req.get('host') || 'https://earnflow.example.com'}`;

  const result = await processTelegramUpdate(
    {
      message: {
        chat: { id: tgidNum },
        from: {
          id: tgidNum,
          first_name: typeof firstName === 'string' ? firstName : 'User',
          username: typeof username === 'string' ? username : undefined,
        },
        text: typeof command === 'string' && command.trim() ? command.trim() : '/help',
      },
    },
    appUrl,
    { sendToTelegram: false }
  );
  return res.json(result);
});

function resolvePublicAppUrl(req?: express.Request): string {
  const fromRuntime = validatePublicAppOrigin(telegramBotRuntimeState.configuredMiniAppUrl ?? undefined);
  if (fromRuntime) return fromRuntime;
  const fromMiniAppEnv = validatePublicAppOrigin(process.env.TELEGRAM_MINI_APP_URL);
  if (fromMiniAppEnv) return fromMiniAppEnv;
  const fromEnv = validatePublicAppOrigin(process.env.APP_URL);
  if (fromEnv) return fromEnv;
  if (req) {
    const host = req.get('host');
    if (host) {
      const fromHost = validatePublicAppOrigin(`https://${host}`);
      if (fromHost) return fromHost;
    }
  }
  return 'https://earnflow.example.com';
}

async function registerTelegramMenuAndCommands(appUrl: string) {
  await callTelegramApi('setMyCommands', {
    commands: TELEGRAM_BOT_COMMANDS,
  });

  const menuPayload = buildTelegramMenuButtonPayload(appUrl, 'Open EarnFlow');
  if (menuPayload) {
    return callTelegramApi('setChatMenuButton', menuPayload);
  }
  return null;
}

let pollingLoopActive = false;

function ensurePollingLoop(botToken: string) {
  if (pollingLoopActive) return;
  pollingLoopActive = true;
  let offset = 0;

  const poll = async () => {
    try {
      while (telegramBotRuntimeState.mode === 'polling') {
        try {
          const updRes = await fetch(
            `https://api.telegram.org/bot${botToken}/getUpdates?timeout=15&offset=${offset}`
          );
          const updJson = (await updRes.json()) as {
            ok?: boolean;
            error_code?: number;
            description?: string;
            result?: TelegramUpdate[];
          };

          if (!updJson.ok) {
            if (updJson.error_code === 409) {
              telegramBotRuntimeState.mode = 'webhook';
              telegramBotRuntimeState.lastError = updJson.description || 'Conflict 409';
              return;
            }
            telegramBotRuntimeState.lastError = updJson.description || 'Polling error';
            await new Promise((r) => setTimeout(r, 4000));
            continue;
          }

          telegramBotRuntimeState.lastError = null;
          const activeAppUrl = resolvePublicAppUrl();
          for (const upd of updJson.result ?? []) {
            if (typeof upd.update_id === 'number') {
              offset = upd.update_id + 1;
            }
            await processTelegramUpdate(upd, activeAppUrl, { sendToTelegram: true });
          }
        } catch (err) {
          telegramBotRuntimeState.lastError =
            err instanceof Error ? err.message : 'Network polling error';
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    } finally {
      pollingLoopActive = false;
    }
  };

  void poll();
}

// Live Telegram Bot diagnostics endpoint (Admin authenticated)
app.get('/api/telegram/bot-status', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const liveAppUrl = resolvePublicAppUrl(req);
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!botToken) {
    return res.json({
      configured: false,
      mode: 'unconfigured',
      botUsername: resolvedBotUsername,
      liveAppUrl,
      menuButtonType: null,
      menuButtonText: null,
      menuButtonUrl: null,
      webhookUrl: null,
      pendingUpdateCount: 0,
      lastError: null,
    });
  }

  const [me, wh, menu] = await Promise.all([
    fetch(`https://api.telegram.org/bot${botToken}/getMe`).then((r) => r.json()).catch(() => null),
    fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`).then((r) => r.json()).catch(() => null),
    fetch(`https://api.telegram.org/bot${botToken}/getChatMenuButton`).then((r) => r.json()).catch(() => null),
  ]);
  const botUsername = me?.result?.username || resolvedBotUsername;
  if (me?.result?.username) {
    resolvedBotUsername = me.result.username;
    telegramBotRuntimeState.botUsername = me.result.username;
  }

  const webhookUrl = wh?.result?.url || null;
  const effectiveMode = webhookUrl ? 'webhook' : telegramBotRuntimeState.mode === 'unconfigured' ? 'polling' : telegramBotRuntimeState.mode;

  return res.json({
    configured: Boolean(me?.ok),
    mode: effectiveMode,
    botUsername,
    liveAppUrl,
    menuButtonType: menu?.result?.type || null,
    menuButtonText: menu?.result?.text || null,
    menuButtonUrl: menu?.result?.web_app?.url || null,
    webhookUrl,
    pendingUpdateCount: wh?.result?.pending_update_count ?? 0,
    lastError:
      (!me?.ok && me?.description) ||
      wh?.result?.last_error_message ||
      telegramBotRuntimeState.lastError,
  });
});

// Admin action to register Mini App Menu Button, commands, and webhook/polling mode
app.post('/api/telegram/configure-bot', async (req, res) => {
  const adminCheck = await verifyFirebaseAdminBearer(
    req.headers.authorization,
    firebaseConfig.projectId,
    getAdminSessionHeader(req)
  );
  if (!adminCheck.ok) {
    return res.status(401).json({ error: adminCheck.error || 'Admin authorization required.' });
  }
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!botToken) {
    return res.status(400).json({
      error: 'TELEGRAM_BOT_TOKEN is not set in Settings -> Secrets yet.',
    });
  }

  const requestedUrl =
    typeof req.body?.menuAppUrl === 'string' && req.body.menuAppUrl.trim()
      ? validatePublicAppOrigin(req.body.menuAppUrl)
      : null;
  if (typeof req.body?.menuAppUrl === 'string' && req.body.menuAppUrl.trim() && !requestedUrl) {
    return res.status(400).json({ error: 'Mini App URL must be a valid public HTTPS origin.' });
  }
  const liveAppUrl = requestedUrl || resolvePublicAppUrl(req);
  if (requestedUrl) {
    telegramBotRuntimeState.configuredMiniAppUrl = requestedUrl;
  }
  const action = String(req.body?.action || 'register_menu_button');

  if (action === 'register_menu_button') {
    const menuRes = await registerTelegramMenuAndCommands(liveAppUrl);
    if (menuRes && !menuRes.ok) {
      return res.status(502).json({
        error: menuRes.description || 'Telegram rejected menu button registration.',
      });
    }
    return res.json({
      ok: true,
      message: `Registered Mini App Menu Button (${liveAppUrl}) and bot commands with Telegram.`,
    });
  }

  if (action === 'enable_webhook') {
    const validOrigin = validatePublicAppOrigin(liveAppUrl);
    if (!validOrigin) {
      return res.status(400).json({ error: 'Public HTTPS APP_URL is required for webhooks.' });
    }
    const webhookUrl = `${validOrigin}/api/telegram/webhook`;
    const whPayload: Record<string, unknown> = {
      url: webhookUrl,
      allowed_updates: ['message', 'callback_query'],
    };
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (secret) {
      whPayload.secret_token = secret;
    }
    telegramBotRuntimeState.mode = 'webhook';
    const whRes = await callTelegramApi('setWebhook', whPayload);
    if (!whRes?.ok) {
      return res.status(502).json({
        error: whRes?.description || 'Failed to register Telegram webhook.',
      });
    }
    telegramBotRuntimeState.webhookUrl = webhookUrl;
    telegramBotRuntimeState.lastError = null;
    await registerTelegramMenuAndCommands(validOrigin);
    return res.json({
      ok: true,
      message: `Enabled live Telegram webhook (${webhookUrl}) and updated Menu Button.`,
    });
  }

  if (action === 'enable_polling') {
    const delRes = await callTelegramApi('deleteWebhook', { drop_pending_updates: false });
    if (!delRes?.ok) {
      return res.status(502).json({
        error: delRes?.description || 'Failed to switch Telegram bot to polling mode.',
      });
    }
    telegramBotRuntimeState.webhookUrl = null;
    telegramBotRuntimeState.mode = 'polling';
    telegramBotRuntimeState.lastError = null;
    await registerTelegramMenuAndCommands(liveAppUrl);
    ensurePollingLoop(botToken);
    return res.json({
      ok: true,
      message: 'Switched Telegram bot to automatic long-polling mode and updated Menu Button.',
    });
  }

  return res.status(400).json({ error: 'Unsupported Telegram bot action.' });
});

// Telegram Bot webhook endpoint
app.post('/api/telegram/webhook', async (req, res) => {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (expectedSecret) {
    const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
    if (headerSecret !== expectedSecret) {
      return res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
    }
  }

  const appUrl = resolvePublicAppUrl(req);
  const result = await processTelegramUpdate((req.body ?? {}) as TelegramUpdate, appUrl, {
    sendToTelegram: true,
  });
  return res.json(result);
});

async function startTelegramBotRuntime() {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!botToken) {
    telegramBotRuntimeState.mode = 'unconfigured';
    return;
  }

  const appUrl = resolvePublicAppUrl();

  try {
    const [meJson, menuJson] = await Promise.all([
      fetch(`https://api.telegram.org/bot${botToken}/getMe`).then((r) => r.json()).catch(() => null),
      fetch(`https://api.telegram.org/bot${botToken}/getChatMenuButton`).then((r) => r.json()).catch(() => null),
    ]);
    if (meJson?.ok && meJson.result?.username) {
      resolvedBotUsername = meJson.result.username;
      telegramBotRuntimeState.botUsername = resolvedBotUsername;
    }

    const existingMenuOrigin = validatePublicAppOrigin(menuJson?.result?.web_app?.url);
    if (existingMenuOrigin && !existingMenuOrigin.includes('ais-dev-') && !process.env.TELEGRAM_MINI_APP_URL) {
      telegramBotRuntimeState.configuredMiniAppUrl = existingMenuOrigin;
      await callTelegramApi('setMyCommands', { commands: TELEGRAM_BOT_COMMANDS });
    } else {
      await registerTelegramMenuAndCommands(resolvePublicAppUrl());
    }

    const whRes = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`);
    const whJson = (await whRes.json()) as { ok?: boolean; result?: { url?: string } };
    const existingWebhookUrl = whJson?.result?.url || '';

    if (existingWebhookUrl) {
      telegramBotRuntimeState.mode = 'webhook';
      telegramBotRuntimeState.webhookUrl = existingWebhookUrl;
      console.log(`Telegram Bot @${resolvedBotUsername} active via webhook: ${existingWebhookUrl}`);
      return;
    }

    telegramBotRuntimeState.mode = 'polling';
    console.log(`Telegram Bot @${resolvedBotUsername} active via getUpdates polling.`);
    ensurePollingLoop(botToken);
  } catch (err) {
    telegramBotRuntimeState.lastError = err instanceof Error ? err.message : 'Telegram init failed';
    console.error('Telegram Bot startup warning:', telegramBotRuntimeState.lastError);
  }
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EARNFLOW server running on http://0.0.0.0:${PORT}`);
    void startTelegramBotRuntime();
  });
}

if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export { app };
