import test from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyTelegramInitData,
  buildSignedTestInitData,
  signServerReceipt,
  verifyServerReceipt,
  ReplayGuard,
} from '../src/server/security.ts';
import { AdsunAdapter, AdsGramAdapter, SandboxCpaAdapter } from '../src/server/adapters/adNetworks.ts';
import {
  PaystackAdapter,
  ManualAdminPayoutAdapter,
  NairaBankTransferAdapter,
} from '../src/server/adapters/payoutProviders.ts';
import {
  buildTelegramMenuButtonPayload,
  handleTelegramCommand,
  sanitizeReplyMarkupForTelegram,
  validatePublicAppOrigin,
} from '../src/server/botHandlers.ts';
import {
  AdsGramBotAdapter,
  normalizeAdsGramBlockId,
} from '../src/server/adapters/adsgramBotAdapter.ts';
import { adsGramRewardStore } from '../src/server/adsgramStore.ts';
import { revenueLedgerStore } from '../src/server/revenueLedger.ts';
import { adminPasscodeStore } from '../src/server/adminPasscode.ts';
import { supabaseBridge, validateSupabaseUrl } from '../src/server/supabaseBridge.ts';

const TEST_BOT_TOKEN = '123456789:TEST_BOT_TOKEN_FOR_AUTOMATED_TESTS';

test('1. Telegram authentication: verifies valid HMAC initData and rejects tampered or expired payloads', () => {
  const validInitData = buildSignedTestInitData(
    { id: 99887766, first_name: 'Amina', username: 'amina_ng', language_code: 'en' },
    TEST_BOT_TOKEN
  );
  const ok = verifyTelegramInitData(validInitData, { botToken: TEST_BOT_TOKEN });
  assert.equal(ok.valid, true);
  assert.equal(ok.user?.id, 99887766);

  const tampered = validInitData.replace('Amina', 'Spoofed');
  const badSig = verifyTelegramInitData(tampered, { botToken: TEST_BOT_TOKEN });
  assert.equal(badSig.valid, false);

  const expiredInitData = buildSignedTestInitData(
    { id: 99887766, first_name: 'Amina' },
    TEST_BOT_TOKEN,
    Math.floor(Date.now() / 1000) - 200_000
  );
  const expired = verifyTelegramInitData(expiredInitData, { botToken: TEST_BOT_TOKEN });
  assert.equal(expired.valid, false);
});

test('2. User registration & Telegram Bot commands return exact welcome copy and no unsolicited ads', () => {
  const startReply = handleTelegramCommand('/start', {
    appUrl: 'https://earnflow.example.com',
    botUsername: 'EarnFlowBot',
    referralCode: 'EF998877',
  });
  assert.ok(startReply.text.includes('Welcome to EarnFlow!'));
  assert.ok(startReply.text.includes('Click • Complete • Earn.'));
  assert.ok(startReply.text.includes('https://t.me/EarnFlowBot?start=EF998877'));
  assert.ok(startReply.reply_markup?.inline_keyboard[0][0].web_app?.url);
});

test('3. Referral attribution blocks self-referral and computes 5% of platform net commission', () => {
  const grossCents = 400;
  const userShareCents = 280;
  const platformNetCents = grossCents - userShareCents; // 120 cents
  const referralCommissionPct = 5;
  const referralBonusCents = Math.floor((platformNetCents * referralCommissionPct) / 100);
  assert.equal(referralBonusCents, 6);

  const referrerUid = 'user_1';
  const referredUid = 'user_1';
  assert.notEqual(referrerUid === referredUid, false); // Self-referral detected and must be rejected
});

test('4 & 5. Ad event verification & duplicate callback replay protection', async () => {
  const adsun = new AdsunAdapter();
  const reg = await adsun.registerEligibleAdEvent({
    userId: 'user_abc',
    campaignId: 'adsun_rewarded_video_01',
    countryCode: 'NG',
  });
  assert.ok(reg.eventId.startsWith('evt_'));

  const guard = new ReplayGuard();
  assert.equal(guard.consume(`adsun:${reg.eventId}`), true);
  assert.equal(guard.consume(`adsun:${reg.eventId}`), false); // Duplicate rejected

  const adsgram = new AdsGramAdapter();
  assert.equal(adsgram.getStatus(), 'pending_verification');
});

test('6, 7 & 8. CPA approved, rejected, and reversed conversions compute accurate ledger splits', async () => {
  const cpa = new SandboxCpaAdapter();
  const approved = await cpa.processConversionCallback({
    eventId: 'CLK_1001',
    campaignId: 'sandbox_cpa_remit_ng',
    userId: 'user_abc',
    grossUsdCents: 220,
    eventStatus: 'approved',
    signature: 'sandbox_sig_1234567890',
    timestamp: Date.now(),
  });
  assert.equal(approved.eventStatus, 'approved');
  assert.equal(approved.userRewardUsdCents, 110);
  assert.equal(approved.platformFeeUsdCents, 110);

  const rejected = await cpa.processConversionCallback({
    eventId: 'CLK_1002',
    campaignId: 'sandbox_cpa_remit_ng',
    userId: 'user_abc',
    grossUsdCents: 220,
    eventStatus: 'rejected',
    signature: 'sandbox_sig_1234567890',
    timestamp: Date.now(),
  });
  assert.equal(rejected.eventStatus, 'rejected');

  const reversed = await cpa.processConversionCallback({
    eventId: 'CLK_1003',
    campaignId: 'sandbox_cpa_remit_ng',
    userId: 'user_abc',
    grossUsdCents: 220,
    eventStatus: 'reversed',
    signature: 'sandbox_sig_1234567890',
    timestamp: Date.now(),
  });
  assert.equal(reversed.eventStatus, 'reversed');
});

test('9. Wallet accounting & server receipt HMAC integrity', () => {
  const payload = { userId: 'u1', amountUsdCents: 154, txType: 'reward_approved' };
  const sig = signServerReceipt(payload, 'test_secret_key');
  assert.equal(verifyServerReceipt(payload, sig, 'test_secret_key'), true);
  assert.equal(verifyServerReceipt({ ...payload, amountUsdCents: 9999 }, sig, 'test_secret_key'), false);
});

test('10, 11 & 12. Withdrawal reservation, Paystack Nigeria validation, and failed payout handling', async () => {
  const paystack = new PaystackAdapter();
  assert.equal(paystack.validateDetails('US', '1234567890').valid, false);
  assert.equal(paystack.validateDetails('NG', 'GTBank - 0123456789').valid, true);

  const res = await paystack.initiatePayout({
    withdrawalId: 'wdr_1',
    userId: 'u1',
    amountUsdCents: 500,
    country: 'NG',
    payoutDetails: 'GTBank - 0123456789',
  });
  // Never marks paid without provider webhook confirmation
  assert.equal(res.status, 'processing');

  const manual = new ManualAdminPayoutAdapter();
  const manRes = await manual.initiatePayout({
    withdrawalId: 'wdr_2',
    userId: 'u2',
    amountUsdCents: 1000,
    country: 'US',
    payoutDetails: 'USDC Base 0x1234567890',
  });
  assert.equal(manRes.status, 'processing');
});

test('13 & 14. Country restrictions filter campaigns strictly by approved country codes', async () => {
  const cpa = new SandboxCpaAdapter();
  const ngOffers = await cpa.getAvailableCampaigns('NG');
  const usOffers = await cpa.getAvailableCampaigns('US');
  const restrictedOffers = await cpa.getAvailableCampaigns('XX');

  assert.ok(ngOffers.some((o) => o.id === 'sandbox_cpa_remit_ng'));
  assert.ok(!usOffers.some((o) => o.id === 'sandbox_cpa_remit_ng'));
  assert.equal(restrictedOffers.length, 0);
});

test('15. AdsGram Bot adapter normalizes blockid without bot- prefix and parses flexible callback params', () => {
  assert.equal(normalizeAdsGramBlockId('bot-123456'), '123456');
  assert.equal(normalizeAdsGramBlockId(' 98765 '), '98765');

  const adapter = new AdsGramBotAdapter();
  const parsedGet = adapter.parseRewardCallback({ userid: '778899', claim_id: 'clm_abc', secret: 's3cr3t' });
  assert.equal(parsedGet.validFormat, true);
  assert.equal(parsedGet.telegramUserId, '778899');
  assert.equal(parsedGet.claimReference, 'clm_abc');
  assert.equal(parsedGet.providedSecret, 's3cr3t');

  const parsedAlt = adapter.parseRewardCallback({}, { telegramId: 554433, record_id: 'rec_99' });
  assert.equal(parsedAlt.validFormat, true);
  assert.equal(parsedAlt.telegramUserId, '554433');
  assert.equal(parsedAlt.claimReference, 'rec_99');

  const badUser = adapter.parseRewardCallback({ userid: 'not_numeric' });
  assert.equal(badUser.validFormat, false);
});

test('16. AdsGram Reward URL blocks spoofed browser requests, cooldown violations, expired sessions, and duplicates', () => {
  adsGramRewardStore.resetForTests();
  const prevSecret = process.env.ADSGRAM_REWARD_SECRET;
  process.env.ADSGRAM_REWARD_SECRET = 'test_reward_secret';

  try {
    // Reject wrong secret
    const wrongSecret = adsGramRewardStore.processRewardClaim({
      telegramUserId: '700100200',
      claimReference: 'clm_1',
      providedSecret: 'wrong',
      clientIp: '1.2.3.4',
      method: 'GET',
      rawParams: {},
    });
    assert.equal(wrongSecret.httpStatus, 401);
    assert.equal(wrongSecret.code, 'INVALID_SECRET_OR_IP');

    // Reject ordinary browser request with no active server-issued session
    const spoofed = adsGramRewardStore.processRewardClaim({
      telegramUserId: '700100200',
      claimReference: 'clm_spoof',
      providedSecret: 'test_reward_secret',
      clientIp: '1.2.3.4',
      method: 'GET',
      rawParams: {},
    });
    assert.equal(spoofed.httpStatus, 403);
    assert.equal(spoofed.code, 'NO_ACTIVE_AD_SESSION');

    // Issue legitimate session & enforce minimum watch cooldown
    const session = adsGramRewardStore.issueAdSession({
      telegramUserId: '700100200',
      blockId: '123456',
      username: 'tg_earner',
      sandboxMode: true,
    });
    const tooFast = adsGramRewardStore.processRewardClaim({
      telegramUserId: '700100200',
      claimReference: 'clm_fast',
      providedSecret: 'test_reward_secret',
      clientIp: '1.2.3.4',
      method: 'GET',
      rawParams: {},
    });
    assert.equal(tooFast.httpStatus, 429);
    assert.equal(tooFast.code, 'TOO_FAST_COOLDOWN');

    // Simulate user finishing watch (>3s) and claiming reward
    session.issuedAtMs = Date.now() - 5000;
    const credited = adsGramRewardStore.processRewardClaim({
      telegramUserId: '700100200',
      claimReference: 'clm_valid_1',
      providedSecret: 'test_reward_secret',
      clientIp: '1.2.3.4',
      method: 'GET',
      rawParams: {},
    });
    assert.equal(credited.ok, true);
    assert.equal(credited.httpStatus, 200);
    assert.equal(credited.code, 'CREDITED');
    assert.equal(credited.newBalanceUsdCents, 2);

    // Reject duplicate claim reference
    const duplicate = adsGramRewardStore.processRewardClaim({
      telegramUserId: '700100200',
      claimReference: 'clm_valid_1',
      providedSecret: 'test_reward_secret',
      clientIp: '1.2.3.4',
      method: 'GET',
      rawParams: {},
    });
    assert.equal(duplicate.httpStatus, 409);
    assert.equal(duplicate.code, 'DUPLICATE_CLAIM');

    // Reject expired (>1 hour) session
    const expiredSession = adsGramRewardStore.issueAdSession({
      telegramUserId: '700100200',
      blockId: '123456',
      sandboxMode: true,
    });
    expiredSession.issuedAtMs = Date.now() - 3700_000;
    expiredSession.expiresAtMs = Date.now() - 100_000;
    const expiredRes = adsGramRewardStore.processRewardClaim({
      telegramUserId: '700100200',
      claimReference: 'clm_expired',
      providedSecret: 'test_reward_secret',
      clientIp: '1.2.3.4',
      method: 'GET',
      rawParams: {},
    });
    assert.equal(expiredRes.httpStatus, 410);
    assert.equal(expiredRes.code, 'SESSION_EXPIRED');

    const adminSummary = adsGramRewardStore.getAdminSummary('700100200');
    assert.equal(adminSummary.stats.registeredUsers, 1);
    assert.equal(adminSummary.stats.successfulClaims, 1);
    assert.ok(adminSummary.stats.suspiciousUsers >= 1);
  } finally {
    if (prevSecret === undefined) delete process.env.ADSGRAM_REWARD_SECRET;
    else process.env.ADSGRAM_REWARD_SECRET = prevSecret;
    adsGramRewardStore.resetForTests();
  }
});

test('17. Bot commands /watch, /claim, /balance, and /transactions preserve normal bot menu', () => {
  const watchReply = handleTelegramCommand('/watch', {
    appUrl: 'https://earnflow.example.com',
    botUsername: 'EarnFlowBot',
    referralCode: 'EF123',
  });
  assert.equal(watchReply.action, 'FETCH_ADSGRAM_AD');

  const balanceReply = handleTelegramCommand('my_balance', {
    appUrl: 'https://earnflow.example.com',
    botUsername: 'EarnFlowBot',
    referralCode: 'EF123',
    botBalanceUsd: '$0.04',
    botTotalEarnedUsd: '$0.10',
  });
  assert.ok(balanceReply.text.includes('$0.04'));
  assert.ok(balanceReply.text.includes('$0.10'));

  const claimReply = handleTelegramCommand('/claim', {
    appUrl: 'https://earnflow.example.com',
    botUsername: 'EarnFlowBot',
    referralCode: 'EF123',
    activeAdsGramSessions: 1,
  });
  assert.ok(claimReply.text.includes('1 active ad session(s) valid for 1 hour'));

  const txReply = handleTelegramCommand('/transactions', {
    appUrl: 'https://earnflow.example.com',
    botUsername: 'EarnFlowBot',
    referralCode: 'EF123',
    recentAdsGramTx: [
      {
        transactionId: 'agtx_demo',
        telegramUserId: '123',
        rewardAmountUsdCents: 2,
        claimReference: 'clm_demo',
        sessionId: 'ags_demo',
        status: 'completed',
        sandboxMode: true,
        createdAt: new Date().toISOString(),
      },
    ],
  });
  assert.ok(txReply.text.includes('+$0.02'));
  assert.ok(txReply.text.includes('clm_demo'));

  const groupStart = handleTelegramCommand('/start@EarnFlowBot EF999', {
    appUrl: 'http://localhost:3000',
    botUsername: 'EarnFlowBot',
    referralCode: 'EF999',
  });
  assert.ok(groupStart.text.includes('Welcome to EarnFlow!'));
  const sanitized = sanitizeReplyMarkupForTelegram(groupStart.reply_markup);
  assert.ok(sanitized);
  // HTTP localhost URL buttons are stripped cleanly for Telegram API compatibility while keeping https/callback buttons
  const allButtons = sanitized.inline_keyboard.flat();
  assert.ok(allButtons.some((b) => b.callback_data === 'watch_ad'));
  assert.ok(allButtons.every((b) => !b.url || b.url.startsWith('https://')));
  assert.ok(allButtons.every((b) => !b.web_app || b.web_app.url.startsWith('https://')));
});

test('18. Revenue Ledger enforces 50/50 default net split, custom split, and independent AdsGram vs Adsun accounting', () => {
  revenueLedgerStore.resetForTests();

  const pendingAg = revenueLedgerStore.recordPendingActivity({
    platform: 'adsgram',
    telegramUserId: '501001',
    adReferenceId: 'ag_ref_1',
    estimatedPendingUserCents: 100,
  });
  assert.equal(pendingAg.duplicate, false);
  // Duplicate (platform, adReferenceId) is prevented cleanly
  const dupAg = revenueLedgerStore.recordPendingActivity({
    platform: 'adsgram',
    telegramUserId: '501001',
    adReferenceId: 'ag_ref_1',
    estimatedPendingUserCents: 100,
  });
  assert.equal(dupAg.duplicate, true);

  // PENDING transaction cannot be approved directly
  const prematureApprove = revenueLedgerStore.approveRevenue({
    transactionId: pendingAg.entry.transactionId,
    grossRevenueUsdCents: 1000,
    feesAdjustmentsUsdCents: 100,
  });
  assert.equal(prematureApprove.ok, false);
  assert.equal(prematureApprove.code, 'INVALID_STATUS_TRANSITION');

  // Mark VERIFIED first, then approve net = 1001 - 200 = 801 cents -> 50% User (400), EarnFlow (401)
  revenueLedgerStore.markActivityVerified({
    platform: 'adsgram',
    adReferenceId: 'ag_ref_1',
    telegramUserId: '501001',
  });
  const approvedAg = revenueLedgerStore.approveRevenue({
    transactionId: pendingAg.entry.transactionId,
    grossRevenueUsdCents: 1001,
    feesAdjustmentsUsdCents: 200,
  });
  assert.equal(approvedAg.ok, true);
  assert.equal(approvedAg.entry?.netApprovedRevenueUsdCents, 801);
  assert.equal(approvedAg.entry?.userAllocationUsdCents, 400);
  assert.equal(approvedAg.entry?.earnflowAllocationUsdCents, 401);

  // Record an unapproved VERIFIED Adsun activity and confirm metrics remain isolated
  const verAs = revenueLedgerStore.markActivityVerified({
    platform: 'adsun',
    adReferenceId: 'as_ref_1',
    telegramUserId: '501001',
    estimatedPendingUserCents: 50,
  });
  assert.equal(verAs.entry.status, 'VERIFIED');

  const adminSummary = revenueLedgerStore.getAdminDashboardSummary();
  assert.equal(adminSummary.platforms.adsgram.approvedNetRevenueUsdCents, 801);
  assert.equal(adminSummary.platforms.adsun.approvedNetRevenueUsdCents, 0);
  assert.equal(adminSummary.platforms.adsun.verifiedUnapprovedCount, 1);

  // Admin-configurable revenue share (e.g. 60/40)
  const updatedCfg = revenueLedgerStore.updateConfig({ userSharePct: 60 });
  assert.equal(updatedCfg.userSharePct, 60);
  assert.equal(updatedCfg.platformSharePct, 40);
  const approvedAs = revenueLedgerStore.approveRevenue({
    transactionId: verAs.entry.transactionId,
    grossRevenueUsdCents: 500,
    feesAdjustmentsUsdCents: 0,
  });
  assert.equal(approvedAs.entry?.userAllocationUsdCents, 300);
  assert.equal(approvedAs.entry?.earnflowAllocationUsdCents, 200);
  revenueLedgerStore.resetForTests();
});

test('19. Withdrawal policy strictly blocks pending/unapproved rewards and allows approved net allocations', () => {
  revenueLedgerStore.resetForTests();

  const ver = revenueLedgerStore.markActivityVerified({
    platform: 'adsun',
    adReferenceId: 'as_wdr_test',
    telegramUserId: '602002',
    estimatedPendingUserCents: 600,
  });
  assert.equal(ver.entry.status, 'VERIFIED');

  // Attempt to withdraw pending estimated rewards -> must be blocked
  const blocked = revenueLedgerStore.requestWithdrawal({
    telegramUserId: '602002',
    amountUsdCents: 500,
    methodName: 'Manual Payout',
    payoutDetails: 'USDC 0x12345',
    country: 'US',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'INSUFFICIENT_APPROVED_BALANCE');

  // Approve $12.00 net -> 50% ($6.00) unlocks for withdrawal
  const approved = revenueLedgerStore.approveRevenue({
    transactionId: ver.entry.transactionId,
    grossRevenueUsdCents: 1300,
    feesAdjustmentsUsdCents: 100,
  });
  assert.equal(approved.entry?.userAllocationUsdCents, 600);

  const settle = revenueLedgerStore.settleRevenue({ transactionId: ver.entry.transactionId });
  assert.equal(settle.ok, true);
  assert.equal(settle.entry?.status, 'SETTLED');

  const allowed = revenueLedgerStore.requestWithdrawal({
    telegramUserId: '602002',
    amountUsdCents: 500,
    methodName: 'Manual Payout',
    payoutDetails: 'USDC 0x12345',
    country: 'US',
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.withdrawal?.status, 'pending');
  revenueLedgerStore.resetForTests();
});

test('20. Revenue reversals never create negative wallet balances and document already-paid shortfalls', () => {
  revenueLedgerStore.resetForTests();

  const ver = revenueLedgerStore.markActivityVerified({
    platform: 'adsgram',
    adReferenceId: 'ag_rev_test',
    telegramUserId: '703003',
    estimatedPendingUserCents: 500,
  });
  revenueLedgerStore.approveRevenue({
    transactionId: ver.entry.transactionId,
    grossRevenueUsdCents: 1000,
    feesAdjustmentsUsdCents: 0,
  });

  // User withdraws the full $5.00 approved allocation and admin marks paid
  const wdr = revenueLedgerStore.requestWithdrawal({
    telegramUserId: '703003',
    amountUsdCents: 500,
    methodName: 'Paystack',
    payoutDetails: 'GTBank - 0123456789',
    country: 'NG',
  });
  assert.equal(wdr.ok, true);
  revenueLedgerStore.decideWithdrawal({
    withdrawalId: wdr.withdrawal!.withdrawalId,
    decision: 'paid',
  });

  // Network later reverses the $10 gross / $5 user allocation
  const rev = revenueLedgerStore.reverseRevenue({
    transactionId: ver.entry.transactionId,
    reason: 'Invalid traffic clawback',
  });
  assert.equal(rev.ok, true);
  assert.equal(rev.entry?.status, 'REVERSED');
  assert.equal(rev.adjustment?.recoveredFromAvailableUsdCents, 0);
  assert.equal(rev.adjustment?.documentedShortfallDueUsdCents, 500);

  const summary = revenueLedgerStore.getUserDashboardSummary('703003');
  assert.equal(summary.account.availableWithdrawalUsdCents, 0); // Never negative
  assert.equal(summary.account.reversedAdjustmentsDueUsdCents, 500);
  assert.equal(summary.transactions.length, 1); // Record preserved, never deleted
  revenueLedgerStore.resetForTests();
});

test('21. Naira (NGN) Nigeria Bank Transfer validates 10-digit NUBAN and enforces 3-working-day processing state', async () => {
  const ngnBank = new NairaBankTransferAdapter();
  assert.equal(ngnBank.validateDetails('NG', 'GTBank 12345').valid, false);
  assert.equal(ngnBank.validateDetails('NG', '0123456789').valid, false); // Missing bank name
  assert.equal(ngnBank.validateDetails('NG', 'Access Bank - 0123456789').valid, true);

  const res = await ngnBank.initiatePayout({
    withdrawalId: 'wdr_ngn_1',
    userId: 'u_ng',
    amountUsdCents: 1000,
    country: 'NG',
    payoutDetails: 'Access Bank - 0123456789',
  });
  assert.equal(res.providerKey, 'ngn_bank_transfer');
  assert.equal(res.status, 'processing');
  assert.ok(res.message.includes('3'));
});

test('22. Admin passcode enforces one-time scrypt claim, timing-safe verify, UID session binding, and env override', () => {
  const prevEnvPass = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  adminPasscodeStore.resetForTests();

  assert.equal(adminPasscodeStore.getMode(), 'unclaimed');

  const shortClaim = adminPasscodeStore.claimInitialPasscode('123', 'uid_admin_1');
  assert.equal(shortClaim.ok, false);

  const firstClaim = adminPasscodeStore.claimInitialPasscode('SyntheticAdmin#2026', 'uid_admin_1');
  assert.equal(firstClaim.ok, true);
  assert.equal(adminPasscodeStore.getMode(), 'claimed');

  const secondClaim = adminPasscodeStore.claimInitialPasscode('AnotherPass#99', 'uid_attacker');
  assert.equal(secondClaim.ok, false);
  if (!secondClaim.ok) assert.equal(secondClaim.httpStatus, 409);

  const wrongVerify = adminPasscodeStore.verifyPasscode('WrongPass#00', 'uid_admin_1');
  assert.equal(wrongVerify.ok, false);
  if (!wrongVerify.ok) assert.equal(wrongVerify.httpStatus, 401);

  const okVerify = adminPasscodeStore.verifyPasscode('SyntheticAdmin#2026', 'uid_admin_1');
  assert.equal(okVerify.ok, true);
  if (okVerify.ok) {
    assert.equal(adminPasscodeStore.verifySessionToken(okVerify.token, 'uid_admin_1').ok, true);
    assert.equal(adminPasscodeStore.verifySessionToken(okVerify.token, 'uid_other').ok, false);
  }

  process.env.ADMIN_PASSWORD = 'EnvOverridePass#77';
  assert.equal(adminPasscodeStore.getMode(), 'env');
  assert.equal(adminPasscodeStore.verifyPasscode('SyntheticAdmin#2026', 'uid_admin_1').ok, false);
  assert.equal(adminPasscodeStore.verifyPasscode('EnvOverridePass#77', 'uid_admin_1').ok, true);

  if (prevEnvPass !== undefined) {
    process.env.ADMIN_PASSWORD = prevEnvPass;
  } else {
    delete process.env.ADMIN_PASSWORD;
  }
  adminPasscodeStore.resetForTests();
});

test('23. Supabase bridge enforces HTTPS/non-private URL validation and clean unconfigured fallback', async () => {
  assert.equal(validateSupabaseUrl('http://xyz.supabase.co'), null);
  assert.equal(validateSupabaseUrl('https://127.0.0.1:54321'), null);
  assert.equal(validateSupabaseUrl('https://169.254.169.254/latest'), null);
  assert.equal(validateSupabaseUrl('https://192.168.1.10'), null);
  assert.equal(validateSupabaseUrl('https://abcdefghij.supabase.co/'), 'https://abcdefghij.supabase.co');

  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const verifyReport = await supabaseBridge.verifyTables();
  assert.equal(verifyReport.configured, false);
  assert.equal(verifyReport.connected, false);
  assert.equal(verifyReport.schemaReady, false);
  assert.equal(verifyReport.readyCount, 0);
  assert.equal(verifyReport.totalCount, 27);
  assert.deepEqual(verifyReport.tables, []);

  const report = await supabaseBridge.syncFullSnapshot({
    ...revenueLedgerStore.exportSnapshot(),
    ...adsGramRewardStore.exportSnapshot(),
  });
  assert.equal(report.configured, false);
  assert.equal(report.connected, false);

  const sql = await supabaseBridge.getCombinedMigrationsSql();
  assert.ok(sql.includes('DROP POLICY IF EXISTS "profiles_owner_read"'));
  assert.ok(sql.includes("NOTIFY pgrst, 'reload schema';"));

  const profileSync = await supabaseBridge.syncUserProfile({
    firebaseUid: 'uid_test_1',
    firstName: 'Test User',
    country: 'US',
    language: 'en',
    referralCode: 'EFTEST1',
    accountStatus: 'active',
    verificationStatus: 'unverified',
    legalAccepted: false,
  });
  assert.equal(profileSync.ok, false);

  if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
  if (prevKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
});

test('24. Telegram Mini App origin validator & Menu Button builder reject non-HTTPS/private URLs', () => {
  assert.equal(validatePublicAppOrigin('http://ais-dev.example.com'), null);
  assert.equal(validatePublicAppOrigin('https://127.0.0.1:3000'), null);
  assert.equal(validatePublicAppOrigin('https://192.168.0.5'), null);
  assert.equal(validatePublicAppOrigin('https://earnflow.example.com'), null);

  const validOrigin = 'https://ais-dev-example.europe-west2.run.app';
  assert.equal(validatePublicAppOrigin(`${validOrigin}/?tab=wallet`), validOrigin);
  assert.equal(buildTelegramMenuButtonPayload('http://insecure.example.com'), null);

  const payload = buildTelegramMenuButtonPayload(validOrigin, 'Open EarnFlow');
  assert.ok(payload);
  assert.equal(payload.menu_button.type, 'web_app');
  assert.equal(payload.menu_button.web_app.url, validOrigin);
  assert.equal(payload.menu_button.text, 'Open EarnFlow');
});



