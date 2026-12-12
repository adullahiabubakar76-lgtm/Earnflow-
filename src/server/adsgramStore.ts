import crypto from 'node:crypto';
import { adsGramBotAdapter } from './adapters/adsgramBotAdapter.ts';
import { supabaseBridge } from './supabaseBridge.ts';

export interface BotRewardUser {
  telegramUserId: string;
  username?: string;
  firstName?: string;
  balanceUsdCents: number;
  totalEarnedUsdCents: number;
  registeredAt: string;
  lastClaimAt?: string;
  suspiciousFlags: number;
}

export interface AdsGramAdSession {
  sessionId: string;
  telegramUserId: string;
  blockId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  status: 'issued' | 'claimed' | 'expired';
  sandboxMode: boolean;
}

export interface AdsGramRewardTransaction {
  transactionId: string;
  telegramUserId: string;
  rewardAmountUsdCents: number;
  claimReference: string;
  sessionId: string;
  status: 'completed' | 'rejected' | 'duplicate';
  reason?: string;
  sandboxMode: boolean;
  createdAt: string;
}

export interface AdsGramRequestLog {
  logId: string;
  telegramUserId: string | null;
  clientIp: string;
  method: string;
  outcome: 'credited' | 'rejected_no_session' | 'rejected_expired' | 'rejected_duplicate' | 'rejected_cooldown' | 'rejected_auth' | 'rejected_invalid' | 'suspicious';
  detail: string;
  rawParams: Record<string, string>;
  createdAt: string;
}

export interface ClaimEvaluationResult {
  ok: boolean;
  httpStatus: number;
  code:
    | 'CREDITED'
    | 'DUPLICATE_CLAIM'
    | 'NO_ACTIVE_AD_SESSION'
    | 'SESSION_EXPIRED'
    | 'TOO_FAST_COOLDOWN'
    | 'RATE_LIMITED'
    | 'INVALID_SECRET_OR_IP'
    | 'INVALID_PARAMETERS';
  message: string;
  telegramUserId: string | null;
  transaction?: AdsGramRewardTransaction;
  newBalanceUsdCents?: number;
}

/**
 * Atomic transactional store for AdsGram Bot Rewards.
 * Enforces unique claim references, 1-hour session expiry, minimum watch delay,
 * and optional Supabase PostgreSQL synchronization when SUPABASE_URL + SERVICE_ROLE_KEY are set.
 */
class AdsGramRewardStore {
  private users = new Map<string, BotRewardUser>();
  private sessionsById = new Map<string, AdsGramAdSession>();
  private latestSessionsByUser = new Map<string, string[]>();
  private processedClaimRefs = new Set<string>();
  private transactions: AdsGramRewardTransaction[] = [];
  private requestLogs: AdsGramRequestLog[] = [];
  private failedAttemptsByIp = new Map<string, number[]>();

  ensureBotUser(params: {
    telegramUserId: string;
    username?: string;
    firstName?: string;
  }): BotRewardUser {
    const tgid = String(params.telegramUserId).trim();
    const existing = this.users.get(tgid);
    if (existing) {
      if (params.username) existing.username = params.username;
      if (params.firstName) existing.firstName = params.firstName;
      return existing;
    }
    const created: BotRewardUser = {
      telegramUserId: tgid,
      username: params.username,
      firstName: params.firstName,
      balanceUsdCents: 0,
      totalEarnedUsdCents: 0,
      registeredAt: new Date().toISOString(),
      suspiciousFlags: 0,
    };
    this.users.set(tgid, created);
    void supabaseBridge.syncBotUser(created);
    return created;
  }

  issueAdSession(params: {
    telegramUserId: string;
    blockId: string;
    username?: string;
    firstName?: string;
    sandboxMode: boolean;
  }): AdsGramAdSession {
    this.ensureBotUser({
      telegramUserId: params.telegramUserId,
      username: params.username,
      firstName: params.firstName,
    });

    const nowMs = Date.now();
    const session: AdsGramAdSession = {
      sessionId: `ags_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      telegramUserId: params.telegramUserId,
      blockId: params.blockId,
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + adsGramBotAdapter.config.sessionTtlSeconds * 1000,
      status: 'issued',
      sandboxMode: params.sandboxMode,
    };
    this.sessionsById.set(session.sessionId, session);
    const list = this.latestSessionsByUser.get(params.telegramUserId) ?? [];
    list.push(session.sessionId);
    this.latestSessionsByUser.set(params.telegramUserId, list.slice(-20));
    void supabaseBridge.syncAdsGramSession(session);
    return session;
  }

  /**
   * Atomically validates and processes an incoming AdsGram Reward URL callback.
   * Rejects claims without an active server-issued ad session (blocks direct browser abuse).
   */
  processRewardClaim(params: {
    telegramUserId: string | null;
    claimReference: string | null;
    providedSecret: string | null;
    clientIp: string;
    method: string;
    rawParams: Record<string, string>;
    allowBypassSessionForTrustedSecret?: boolean;
  }): ClaimEvaluationResult {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    if (!adsGramBotAdapter.verifyAllowedIp(params.clientIp)) {
      this.recordFailure(params.clientIp, params.telegramUserId, params.method, 'rejected_auth', 'Source IP not in ADSGRAM_ALLOWED_IPS', params.rawParams);
      return {
        ok: false,
        httpStatus: 403,
        code: 'INVALID_SECRET_OR_IP',
        message: 'Unauthorized callback source.',
        telegramUserId: params.telegramUserId,
      };
    }

    if (!adsGramBotAdapter.verifyConfiguredSecret(params.providedSecret)) {
      this.recordFailure(params.clientIp, params.telegramUserId, params.method, 'rejected_auth', 'Invalid Reward URL secret token', params.rawParams);
      return {
        ok: false,
        httpStatus: 401,
        code: 'INVALID_SECRET_OR_IP',
        message: 'Invalid callback secret.',
        telegramUserId: params.telegramUserId,
      };
    }

    if (!params.telegramUserId || !/^\d+$/.test(params.telegramUserId)) {
      this.recordFailure(params.clientIp, params.telegramUserId, params.method, 'rejected_invalid', 'Missing or invalid Telegram user ID', params.rawParams);
      return {
        ok: false,
        httpStatus: 400,
        code: 'INVALID_PARAMETERS',
        message: 'Valid numeric Telegram user ID is required.',
        telegramUserId: null,
      };
    }

    const tgid = params.telegramUserId;

    // Duplicate claim reference guard (unique constraint)
    if (params.claimReference && this.processedClaimRefs.has(params.claimReference)) {
      const dupTx: AdsGramRewardTransaction = {
        transactionId: `tx_dup_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        telegramUserId: tgid,
        rewardAmountUsdCents: 0,
        claimReference: params.claimReference,
        sessionId: 'duplicate',
        status: 'duplicate',
        reason: 'Claim reference already processed.',
        sandboxMode: !adsGramBotAdapter.isLiveConfigured,
        createdAt: nowIso,
      };
      this.transactions.unshift(dupTx);
      this.recordFailure(params.clientIp, tgid, params.method, 'rejected_duplicate', `Duplicate claim reference ${params.claimReference}`, params.rawParams);
      return {
        ok: false,
        httpStatus: 409,
        code: 'DUPLICATE_CLAIM',
        message: 'This ad reward claim has already been processed.',
        telegramUserId: tgid,
        transaction: dupTx,
      };
    }

    // Check hourly rate cap per user
    const oneHourAgo = nowMs - 3600_000;
    const recentClaims = this.transactions.filter(
      (t) =>
        t.telegramUserId === tgid &&
        t.status === 'completed' &&
        new Date(t.createdAt).getTime() >= oneHourAgo
    ).length;

    if (recentClaims >= adsGramBotAdapter.config.maxClaimsPerHourPerUser) {
      this.flagSuspicious(tgid, 'Exceeded hourly AdsGram claim cap');
      this.recordFailure(params.clientIp, tgid, params.method, 'suspicious', 'Hourly claim cap exceeded', params.rawParams);
      return {
        ok: false,
        httpStatus: 429,
        code: 'RATE_LIMITED',
        message: 'Hourly ad reward limit reached. Try again later.',
        telegramUserId: tgid,
      };
    }

    // Locate the user's oldest unexpired issued ad session
    const userSessionIds = this.latestSessionsByUser.get(tgid) ?? [];
    const sessions = userSessionIds
      .map((id) => this.sessionsById.get(id))
      .filter((s): s is AdsGramAdSession => Boolean(s));

    const activeSession = sessions.find((s) => s.status === 'issued' && s.expiresAtMs >= nowMs);
    const expiredSession = sessions.find((s) => s.status === 'issued' && s.expiresAtMs < nowMs);

    if (!activeSession) {
      if (expiredSession) {
        expiredSession.status = 'expired';
        this.recordFailure(params.clientIp, tgid, params.method, 'rejected_expired', `Session ${expiredSession.sessionId} expired (> 1 hour)`, params.rawParams);
        return {
          ok: false,
          httpStatus: 410,
          code: 'SESSION_EXPIRED',
          message: 'Ad reward link expired (valid for 1 hour). Request a new advertisement.',
          telegramUserId: tgid,
        };
      }

      // Reject ordinary browser requests trying to spoof ?userid= without an active server-issued session
      this.flagSuspicious(tgid, 'Reward URL hit without active server-issued AdsGram ad session');
      this.recordFailure(params.clientIp, tgid, params.method, 'rejected_no_session', 'No active server-issued ad session for user', params.rawParams);
      return {
        ok: false,
        httpStatus: 403,
        code: 'NO_ACTIVE_AD_SESSION',
        message: 'No eligible active ad session found for this user. Watch an ad in the bot first.',
        telegramUserId: tgid,
      };
    }

    // Minimum watch cooldown check to deter automated instant claiming
    const elapsedSeconds = (nowMs - activeSession.issuedAtMs) / 1000;
    if (elapsedSeconds < adsGramBotAdapter.config.minWatchSeconds) {
      this.flagSuspicious(tgid, `Claim attempted too fast (${elapsedSeconds.toFixed(1)}s)`);
      this.recordFailure(
        params.clientIp,
        tgid,
        params.method,
        'rejected_cooldown',
        `Claimed in ${elapsedSeconds.toFixed(1)}s (< ${adsGramBotAdapter.config.minWatchSeconds}s)`,
        params.rawParams
      );
      return {
        ok: false,
        httpStatus: 429,
        code: 'TOO_FAST_COOLDOWN',
        message: 'Please complete viewing the advertisement before claiming your reward.',
        telegramUserId: tgid,
      };
    }

    // Atomic credit mutation
    const rewardCents = adsGramBotAdapter.config.rewardAmountUsdCents;
    const claimRef = params.claimReference || activeSession.sessionId;
    activeSession.status = 'claimed';
    this.processedClaimRefs.add(claimRef);

    const user = this.ensureBotUser({ telegramUserId: tgid });
    user.balanceUsdCents += rewardCents;
    user.totalEarnedUsdCents += rewardCents;
    user.lastClaimAt = nowIso;

    const tx: AdsGramRewardTransaction = {
      transactionId: `agtx_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      telegramUserId: tgid,
      rewardAmountUsdCents: rewardCents,
      claimReference: claimRef,
      sessionId: activeSession.sessionId,
      status: 'completed',
      sandboxMode: activeSession.sandboxMode,
      createdAt: nowIso,
    };
    this.transactions.unshift(tx);

    const creditLog: AdsGramRequestLog = {
      logId: `aglog_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      telegramUserId: tgid,
      clientIp: params.clientIp,
      method: params.method,
      outcome: 'credited',
      detail: `Credited ${rewardCents} cents via session ${activeSession.sessionId}`,
      rawParams: params.rawParams,
      createdAt: nowIso,
    };
    this.requestLogs.unshift(creditLog);
    this.trimLogs();

    void supabaseBridge.syncAdsGramSession(activeSession);
    void supabaseBridge.syncBotUser(user);
    void supabaseBridge.syncAdsGramTransaction(tx);
    void supabaseBridge.syncAdsGramLog(creditLog);

    return {
      ok: true,
      httpStatus: 200,
      code: 'CREDITED',
      message: `Reward of $${(rewardCents / 100).toFixed(2)} credited successfully.`,
      telegramUserId: tgid,
      transaction: tx,
      newBalanceUsdCents: user.balanceUsdCents,
    };
  }

  getUserSummary(telegramUserId: string): {
    user: BotRewardUser;
    recentTransactions: AdsGramRewardTransaction[];
    activeSessionsCount: number;
  } {
    const user = this.ensureBotUser({ telegramUserId });
    const recentTransactions = this.transactions
      .filter((t) => t.telegramUserId === telegramUserId)
      .slice(0, 15);
    const nowMs = Date.now();
    const sessionIds = this.latestSessionsByUser.get(telegramUserId) ?? [];
    const activeSessionsCount = sessionIds
      .map((id) => this.sessionsById.get(id))
      .filter((s) => s && s.status === 'issued' && s.expiresAtMs >= nowMs).length;

    return { user, recentTransactions, activeSessionsCount };
  }

  getAdminSummary(searchTgId?: string) {
    const users = Array.from(this.users.values());
    const filteredTx = searchTgId
      ? this.transactions.filter((t) => t.telegramUserId.includes(searchTgId.trim()))
      : this.transactions;
    const completedTx = this.transactions.filter((t) => t.status === 'completed');
    const totalRewardsIssuedUsdCents = completedTx.reduce(
      (sum, t) => sum + t.rewardAmountUsdCents,
      0
    );
    const failedClaimsCount = this.requestLogs.filter(
      (l) => l.outcome !== 'credited'
    ).length;

    return {
      users,
      transactions: filteredTx.slice(0, 100),
      logs: this.requestLogs.slice(0, 100),
      stats: {
        registeredUsers: users.length,
        totalRewardsIssuedUsdCents,
        successfulClaims: completedTx.length,
        failedClaims: failedClaimsCount,
        suspiciousUsers: users.filter((u) => u.suspiciousFlags > 0).length,
      },
      config: adsGramBotAdapter.config,
      liveConfigured: adsGramBotAdapter.isLiveConfigured,
      secretConfigured: Boolean(process.env.ADSGRAM_REWARD_SECRET),
    };
  }

  private flagSuspicious(tgid: string, reason: string) {
    const existing = this.users.get(tgid);
    if (existing) {
      existing.suspiciousFlags += 1;
    } else {
      const created = this.ensureBotUser({ telegramUserId: tgid });
      created.suspiciousFlags = 1;
    }
    console.warn(`[AdsGram Suspicious Activity] tgid=${tgid}: ${reason}`);
  }

  private recordFailure(
    clientIp: string,
    tgid: string | null,
    method: string,
    outcome: AdsGramRequestLog['outcome'],
    detail: string,
    rawParams: Record<string, string>
  ) {
    const now = Date.now();
    const ipAttempts = (this.failedAttemptsByIp.get(clientIp) ?? []).filter((ts) => ts > now - 300_000);
    ipAttempts.push(now);
    this.failedAttemptsByIp.set(clientIp, ipAttempts);

    if (tgid) {
      this.transactions.unshift({
        transactionId: `agfail_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
        telegramUserId: tgid,
        rewardAmountUsdCents: 0,
        claimReference: rawParams.claim_id || rawParams.record_id || 'none',
        sessionId: 'rejected',
        status: 'rejected',
        reason: detail,
        sandboxMode: !adsGramBotAdapter.isLiveConfigured,
        createdAt: new Date().toISOString(),
      });
    }

    this.requestLogs.unshift({
      logId: `aglog_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      telegramUserId: tgid,
      clientIp,
      method,
      outcome: ipAttempts.length >= 10 ? 'suspicious' : outcome,
      detail,
      rawParams,
      createdAt: new Date().toISOString(),
    });
    this.trimLogs();
  }

  private trimLogs() {
    if (this.requestLogs.length > 500) this.requestLogs.length = 500;
    if (this.transactions.length > 500) this.transactions.length = 500;
  }

  exportSnapshot() {
    return {
      botUsers: Array.from(this.users.values()),
      adsgramSessions: Array.from(this.sessionsById.values()),
      adsgramTransactions: [...this.transactions],
      adsgramConfig: {
        rewardAmountUsdCents: adsGramBotAdapter.config.rewardAmountUsdCents,
        minWatchSeconds: adsGramBotAdapter.config.minWatchSeconds,
        maxClaimsPerHourPerUser: adsGramBotAdapter.config.maxClaimsPerHourPerUser,
      },
    };
  }

  hydrateFromSnapshot(snapshot: {
    users: BotRewardUser[];
    sessions: AdsGramAdSession[];
    transactions: AdsGramRewardTransaction[];
    config?: {
      rewardAmountUsdCents: number;
      minWatchSeconds: number;
      maxClaimsPerHourPerUser: number;
    };
  }) {
    if (snapshot.config) {
      adsGramBotAdapter.config.rewardAmountUsdCents = snapshot.config.rewardAmountUsdCents;
      adsGramBotAdapter.config.minWatchSeconds = snapshot.config.minWatchSeconds;
      adsGramBotAdapter.config.maxClaimsPerHourPerUser = snapshot.config.maxClaimsPerHourPerUser;
    }
    for (const u of snapshot.users) {
      if (!this.users.has(u.telegramUserId)) {
        this.users.set(u.telegramUserId, u);
      }
    }
    for (const s of snapshot.sessions) {
      if (!this.sessionsById.has(s.sessionId)) {
        this.sessionsById.set(s.sessionId, s);
        const list = this.latestSessionsByUser.get(s.telegramUserId) ?? [];
        list.push(s.sessionId);
        this.latestSessionsByUser.set(s.telegramUserId, list.slice(-20));
      }
    }
    for (const t of snapshot.transactions) {
      if (t.claimReference) this.processedClaimRefs.add(t.claimReference);
      if (!this.transactions.some((x) => x.transactionId === t.transactionId)) {
        this.transactions.push(t);
      }
    }
  }

  resetForTests() {
    this.users.clear();
    this.sessionsById.clear();
    this.latestSessionsByUser.clear();
    this.processedClaimRefs.clear();
    this.transactions = [];
    this.requestLogs = [];
    this.failedAttemptsByIp.clear();
  }
}

export const adsGramRewardStore = new AdsGramRewardStore();
