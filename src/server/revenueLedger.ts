import crypto from 'node:crypto';
import { supabaseBridge } from './supabaseBridge.ts';

export type AdPlatform = 'adsgram' | 'adsun';

export type RevenueTxStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'APPROVED'
  | 'SETTLED'
  | 'REJECTED'
  | 'REVERSED';

export interface RevenueConfig {
  userSharePct: number;
  platformSharePct: number;
  minWithdrawalUsdCents: number;
  updatedAt: string;
}

export interface RevenueLedgerEntry {
  transactionId: string;
  platform: AdPlatform;
  telegramUserId: string;
  firebaseUid?: string;
  adReferenceId: string;
  campaignId?: string;
  pendingEstimatedUserUsdCents: number;
  grossRevenueUsdCents: number;
  feesAdjustmentsUsdCents: number;
  netApprovedRevenueUsdCents: number;
  userSharePctApplied: number;
  userAllocationUsdCents: number;
  earnflowAllocationUsdCents: number;
  documentedAdjustmentUsdCents: number;
  status: RevenueTxStatus;
  rejectionOrReversalReason?: string;
  createdAt: string;
  verifiedAt?: string;
  approvalTimestamp?: string;
  settlementTimestamp?: string;
  reversedAt?: string;
}

export interface UserRewardAccount {
  telegramUserId: string;
  pendingRewardsUsdCents: number;
  approvedRewardsUsdCents: number;
  availableWithdrawalUsdCents: number;
  totalLifetimeEarningsUsdCents: number;
  totalWithdrawnUsdCents: number;
  rejectedRewardsUsdCents: number;
  reversedAdjustmentsDueUsdCents: number;
  updatedAt: string;
}

export interface RevenueWithdrawalRecord {
  withdrawalId: string;
  telegramUserId: string;
  amountUsdCents: number;
  methodName: string;
  payoutDetails: string;
  country: string;
  status: 'pending' | 'approved' | 'paid' | 'failed';
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RevenueAdjustmentRecord {
  adjustmentId: string;
  transactionId: string;
  telegramUserId: string;
  platform: AdPlatform;
  originalUserAllocationUsdCents: number;
  recoveredFromAvailableUsdCents: number;
  documentedShortfallDueUsdCents: number;
  reason: string;
  createdAt: string;
}

export interface PlatformRevenueMetrics {
  platform: AdPlatform;
  totalRecords: number;
  pendingCount: number;
  verifiedCount: number;
  approvedCount: number;
  settledCount: number;
  rejectedCount: number;
  reversedCount: number;
  pendingEstimatedUsdCents: number;
  verifiedUnapprovedCount: number;
  approvedGrossRevenueUsdCents: number;
  approvedFeesUsdCents: number;
  approvedNetRevenueUsdCents: number;
  settledNetRevenueUsdCents: number;
  rejectedAmountUsdCents: number;
  reversedAmountUsdCents: number;
  userRewardAllocationUsdCents: number;
  earnflowRevenueAllocationUsdCents: number;
}

export interface RevenueFilterOptions {
  platform?: AdPlatform | 'all';
  telegramUserId?: string;
  status?: RevenueTxStatus | 'all';
  dateFrom?: string;
  dateTo?: string;
}

/**
 * Atomic, auditable 50/50 Revenue & Payment Ledger Engine.
 * - Independent accounting per platform ('adsgram' vs 'adsun').
 * - Strict separation between activity completion (VERIFIED) and payable revenue (APPROVED / SETTLED).
 * - Uses integer cents with exact conservation (userShare + earnflowShare === netApproved).
 * - Never deletes financial records or allows negative wallet balances.
 */
class RevenueLedgerStore {
  private config: RevenueConfig = {
    userSharePct: 50,
    platformSharePct: 50,
    minWithdrawalUsdCents: 500,
    updatedAt: new Date().toISOString(),
  };

  private entriesById = new Map<string, RevenueLedgerEntry>();
  private entryIdByPlatformRef = new Map<string, string>(); // `${platform}:${adReferenceId}` -> txId
  private userAccounts = new Map<string, UserRewardAccount>();
  private withdrawals = new Map<string, RevenueWithdrawalRecord>();
  private adjustments: RevenueAdjustmentRecord[] = [];

  getConfig(): RevenueConfig {
    return { ...this.config };
  }

  updateConfig(params: {
    userSharePct?: number;
    minWithdrawalUsdCents?: number;
  }): RevenueConfig {
    if (typeof params.userSharePct === 'number') {
      const clamped = Math.max(10, Math.min(90, Math.round(params.userSharePct)));
      this.config.userSharePct = clamped;
      this.config.platformSharePct = 100 - clamped;
    }
    if (typeof params.minWithdrawalUsdCents === 'number') {
      this.config.minWithdrawalUsdCents = Math.max(
        100,
        Math.min(100_000, Math.round(params.minWithdrawalUsdCents))
      );
    }
    this.config.updatedAt = new Date().toISOString();
    void supabaseBridge.syncRevenueConfig(this.config);
    return this.getConfig();
  }

  ensureUserAccount(telegramUserId: string): UserRewardAccount {
    const tgid = String(telegramUserId).trim();
    const existing = this.userAccounts.get(tgid);
    if (existing) return existing;
    const created: UserRewardAccount = {
      telegramUserId: tgid,
      pendingRewardsUsdCents: 0,
      approvedRewardsUsdCents: 0,
      availableWithdrawalUsdCents: 0,
      totalLifetimeEarningsUsdCents: 0,
      totalWithdrawnUsdCents: 0,
      rejectedRewardsUsdCents: 0,
      reversedAdjustmentsDueUsdCents: 0,
      updatedAt: new Date().toISOString(),
    };
    this.userAccounts.set(tgid, created);
    void supabaseBridge.syncRevenueAccount(created);
    return created;
  }

  private getPlatformKey(platform: AdPlatform, adReferenceId: string): string {
    return `${platform}:${adReferenceId.trim()}`;
  }

  getEntryByPlatformRef(platform: AdPlatform, adReferenceId: string): RevenueLedgerEntry | null {
    const txId = this.entryIdByPlatformRef.get(this.getPlatformKey(platform, adReferenceId));
    return txId ? this.entriesById.get(txId) ?? null : null;
  }

  recordPendingActivity(params: {
    platform: AdPlatform;
    telegramUserId: string;
    firebaseUid?: string;
    adReferenceId: string;
    campaignId?: string;
    estimatedPendingUserCents?: number;
  }): { entry: RevenueLedgerEntry; duplicate: boolean } {
    const pKey = this.getPlatformKey(params.platform, params.adReferenceId);
    const existingId = this.entryIdByPlatformRef.get(pKey);
    if (existingId) {
      return { entry: this.entriesById.get(existingId)!, duplicate: true };
    }

    const tgid = String(params.telegramUserId).trim();
    const acct = this.ensureUserAccount(tgid);
    const estPending = Math.max(0, Math.round(params.estimatedPendingUserCents ?? 0));
    const nowIso = new Date().toISOString();

    const entry: RevenueLedgerEntry = {
      transactionId: `rev_${params.platform === 'adsgram' ? 'ag' : 'as'}_${crypto
        .randomUUID()
        .replace(/-/g, '')
        .slice(0, 14)}`,
      platform: params.platform,
      telegramUserId: tgid,
      firebaseUid: params.firebaseUid,
      adReferenceId: params.adReferenceId.trim(),
      campaignId: params.campaignId,
      pendingEstimatedUserUsdCents: estPending,
      grossRevenueUsdCents: 0,
      feesAdjustmentsUsdCents: 0,
      netApprovedRevenueUsdCents: 0,
      userSharePctApplied: this.config.userSharePct,
      userAllocationUsdCents: 0,
      earnflowAllocationUsdCents: 0,
      documentedAdjustmentUsdCents: 0,
      status: 'PENDING',
      createdAt: nowIso,
    };

    this.entriesById.set(entry.transactionId, entry);
    this.entryIdByPlatformRef.set(pKey, entry.transactionId);

    if (estPending > 0) {
      acct.pendingRewardsUsdCents += estPending;
      acct.updatedAt = nowIso;
      void supabaseBridge.syncRevenueAccount(acct);
    }

    void supabaseBridge.syncRevenueEntry(entry);
    return { entry, duplicate: false };
  }

  markActivityVerified(params: {
    platform: AdPlatform;
    adReferenceId: string;
    telegramUserId: string;
    firebaseUid?: string;
    campaignId?: string;
    estimatedPendingUserCents?: number;
  }): { ok: boolean; code: 'VERIFIED' | 'ALREADY_PROCESSED'; entry: RevenueLedgerEntry } {
    const pKey = this.getPlatformKey(params.platform, params.adReferenceId);
    let txId = this.entryIdByPlatformRef.get(pKey);

    if (!txId) {
      const created = this.recordPendingActivity(params);
      txId = created.entry.transactionId;
    }

    const entry = this.entriesById.get(txId)!;
    if (entry.status !== 'PENDING') {
      return { ok: false, code: 'ALREADY_PROCESSED', entry };
    }

    const nowIso = new Date().toISOString();
    entry.status = 'VERIFIED';
    entry.verifiedAt = nowIso;
    void supabaseBridge.syncRevenueEntry(entry);
    return { ok: true, code: 'VERIFIED', entry };
  }

  /**
   * Backend-only revenue approval.
   * Requires activity to be VERIFIED first (never approves unverified clicks).
   * Calculates 50/50 (or configured %) on actual approved NET revenue = gross - fees.
   */
  approveRevenue(params: {
    transactionId: string;
    grossRevenueUsdCents: number;
    feesAdjustmentsUsdCents?: number;
    userSharePctOverride?: number;
  }): {
    ok: boolean;
    httpStatus: number;
    code: string;
    message: string;
    entry?: RevenueLedgerEntry;
  } {
    const entry = this.entriesById.get(params.transactionId);
    if (!entry) {
      return {
        ok: false,
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Revenue ledger transaction not found.',
      };
    }

    if (entry.status !== 'VERIFIED') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'INVALID_STATUS_TRANSITION',
        message: `Cannot approve transaction in status ${entry.status}. Activity must be VERIFIED first.`,
      };
    }

    const gross = Math.round(params.grossRevenueUsdCents);
    const fees = Math.max(0, Math.round(params.feesAdjustmentsUsdCents ?? 0));
    if (!Number.isFinite(gross) || gross <= 0) {
      return {
        ok: false,
        httpStatus: 400,
        code: 'INVALID_REVENUE_AMOUNT',
        message: 'Approved gross revenue must be a positive integer (in USD cents).',
      };
    }
    if (fees > gross) {
      return {
        ok: false,
        httpStatus: 400,
        code: 'FEES_EXCEED_GROSS',
        message: 'Fees and invalid-traffic adjustments cannot exceed gross revenue.',
      };
    }

    const net = gross - fees;
    const sharePct =
      typeof params.userSharePctOverride === 'number'
        ? Math.max(10, Math.min(90, Math.round(params.userSharePctOverride)))
        : this.config.userSharePct;
    const userShare = Math.floor((net * sharePct) / 100);
    const earnflowShare = net - userShare;
    const nowIso = new Date().toISOString();

    entry.grossRevenueUsdCents = gross;
    entry.feesAdjustmentsUsdCents = fees;
    entry.netApprovedRevenueUsdCents = net;
    entry.userSharePctApplied = sharePct;
    entry.userAllocationUsdCents = userShare;
    entry.earnflowAllocationUsdCents = earnflowShare;
    entry.status = 'APPROVED';
    entry.approvalTimestamp = nowIso;

    const acct = this.ensureUserAccount(entry.telegramUserId);
    acct.pendingRewardsUsdCents = Math.max(
      0,
      acct.pendingRewardsUsdCents - entry.pendingEstimatedUserUsdCents
    );
    acct.approvedRewardsUsdCents += userShare;
    acct.availableWithdrawalUsdCents += userShare;
    acct.totalLifetimeEarningsUsdCents += userShare;
    acct.updatedAt = nowIso;

    void supabaseBridge.syncRevenueEntry(entry);
    void supabaseBridge.syncRevenueAccount(acct);

    return {
      ok: true,
      httpStatus: 200,
      code: 'APPROVED',
      message: `Approved net $${(net / 100).toFixed(2)} (${sharePct}/${100 - sharePct} split: User $${(
        userShare / 100
      ).toFixed(2)}, EarnFlow $${(earnflowShare / 100).toFixed(2)}).`,
      entry,
    };
  }

  settleRevenue(params: { transactionId: string }): {
    ok: boolean;
    httpStatus: number;
    code: string;
    message: string;
    entry?: RevenueLedgerEntry;
  } {
    const entry = this.entriesById.get(params.transactionId);
    if (!entry) {
      return { ok: false, httpStatus: 404, code: 'NOT_FOUND', message: 'Transaction not found.' };
    }
    if (entry.status !== 'APPROVED') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'INVALID_STATUS_TRANSITION',
        message: `Only APPROVED transactions can transition to SETTLED (current: ${entry.status}).`,
      };
    }
    entry.status = 'SETTLED';
    entry.settlementTimestamp = new Date().toISOString();
    void supabaseBridge.syncRevenueEntry(entry);
    return {
      ok: true,
      httpStatus: 200,
      code: 'SETTLED',
      message: `Transaction ${entry.transactionId} confirmed as SETTLED.`,
      entry,
    };
  }

  rejectActivity(params: { transactionId: string; reason: string }): {
    ok: boolean;
    httpStatus: number;
    code: string;
    message: string;
    entry?: RevenueLedgerEntry;
  } {
    const entry = this.entriesById.get(params.transactionId);
    if (!entry) {
      return { ok: false, httpStatus: 404, code: 'NOT_FOUND', message: 'Transaction not found.' };
    }
    if (entry.status !== 'PENDING' && entry.status !== 'VERIFIED') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'INVALID_STATUS_TRANSITION',
        message: `Cannot reject transaction in status ${entry.status}. Use Reversal for approved/settled records.`,
      };
    }
    const nowIso = new Date().toISOString();
    entry.status = 'REJECTED';
    entry.rejectionOrReversalReason = params.reason.trim().slice(0, 300) || 'Rejected by network verification.';

    const acct = this.ensureUserAccount(entry.telegramUserId);
    acct.pendingRewardsUsdCents = Math.max(
      0,
      acct.pendingRewardsUsdCents - entry.pendingEstimatedUserUsdCents
    );
    acct.rejectedRewardsUsdCents += entry.pendingEstimatedUserUsdCents;
    acct.updatedAt = nowIso;

    void supabaseBridge.syncRevenueEntry(entry);
    void supabaseBridge.syncRevenueAccount(acct);

    return {
      ok: true,
      httpStatus: 200,
      code: 'REJECTED',
      message: `Transaction ${entry.transactionId} marked REJECTED.`,
      entry,
    };
  }

  /**
   * Reverses previously APPROVED or SETTLED revenue without deleting records or creating negative balances.
   * Unpaid balances are deducted from availableWithdrawalUsdCents; already-withdrawn funds create
   * a documented RevenueAdjustmentRecord for operations reconciliation.
   */
  reverseRevenue(params: { transactionId: string; reason: string }): {
    ok: boolean;
    httpStatus: number;
    code: string;
    message: string;
    entry?: RevenueLedgerEntry;
    adjustment?: RevenueAdjustmentRecord;
  } {
    const entry = this.entriesById.get(params.transactionId);
    if (!entry) {
      return { ok: false, httpStatus: 404, code: 'NOT_FOUND', message: 'Transaction not found.' };
    }
    if (entry.status !== 'APPROVED' && entry.status !== 'SETTLED') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'INVALID_STATUS_TRANSITION',
        message: `Only APPROVED or SETTLED transactions can be reversed (current: ${entry.status}).`,
      };
    }

    const nowIso = new Date().toISOString();
    const reasonText = params.reason.trim().slice(0, 300) || 'Advertiser revenue reversal / invalid traffic.';
    const acct = this.ensureUserAccount(entry.telegramUserId);

    const userAlloc = entry.userAllocationUsdCents;
    const recovered = Math.min(acct.availableWithdrawalUsdCents, userAlloc);
    const shortfall = userAlloc - recovered;

    acct.availableWithdrawalUsdCents -= recovered; // Guaranteed >= 0
    acct.approvedRewardsUsdCents = Math.max(0, acct.approvedRewardsUsdCents - userAlloc);
    acct.totalLifetimeEarningsUsdCents = Math.max(0, acct.totalLifetimeEarningsUsdCents - userAlloc);
    acct.rejectedRewardsUsdCents += userAlloc;
    if (shortfall > 0) {
      acct.reversedAdjustmentsDueUsdCents += shortfall;
    }
    acct.updatedAt = nowIso;

    entry.status = 'REVERSED';
    entry.reversedAt = nowIso;
    entry.rejectionOrReversalReason = reasonText;
    entry.documentedAdjustmentUsdCents = shortfall;

    const adjustment: RevenueAdjustmentRecord = {
      adjustmentId: `adj_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      transactionId: entry.transactionId,
      telegramUserId: entry.telegramUserId,
      platform: entry.platform,
      originalUserAllocationUsdCents: userAlloc,
      recoveredFromAvailableUsdCents: recovered,
      documentedShortfallDueUsdCents: shortfall,
      reason: reasonText,
      createdAt: nowIso,
    };
    this.adjustments.unshift(adjustment);

    void supabaseBridge.syncRevenueEntry(entry);
    void supabaseBridge.syncRevenueAccount(acct);
    void supabaseBridge.syncRevenueAdjustment(adjustment);

    return {
      ok: true,
      httpStatus: 200,
      code: 'REVERSED',
      message:
        shortfall > 0
          ? `Reversed $${(userAlloc / 100).toFixed(2)}. Recovered $${(recovered / 100).toFixed(
              2
            )} from unpaid balance; $${(shortfall / 100).toFixed(2)} logged as documented adjustment.`
          : `Reversed $${(userAlloc / 100).toFixed(2)} cleanly from unpaid balance.`,
      entry,
      adjustment,
    };
  }

  requestWithdrawal(params: {
    telegramUserId: string;
    amountUsdCents: number;
    methodName: string;
    payoutDetails: string;
    country: string;
  }): {
    ok: boolean;
    httpStatus: number;
    code: string;
    message: string;
    withdrawal?: RevenueWithdrawalRecord;
  } {
    const tgid = String(params.telegramUserId).trim();
    const acct = this.ensureUserAccount(tgid);
    const amount = Math.round(params.amountUsdCents);

    if (!Number.isFinite(amount) || amount < this.config.minWithdrawalUsdCents) {
      return {
        ok: false,
        httpStatus: 400,
        code: 'BELOW_MINIMUM',
        message: `Minimum withdrawal is $${(this.config.minWithdrawalUsdCents / 100).toFixed(2)}.`,
      };
    }
    if (acct.reversedAdjustmentsDueUsdCents > 0) {
      return {
        ok: false,
        httpStatus: 403,
        code: 'REVERSAL_ADJUSTMENT_OPEN',
        message: `Withdrawals paused while $${(acct.reversedAdjustmentsDueUsdCents / 100).toFixed(
          2
        )} reversal adjustment is pending.`,
      };
    }
    if (amount > acct.availableWithdrawalUsdCents) {
      return {
        ok: false,
        httpStatus: 400,
        code: 'INSUFFICIENT_APPROVED_BALANCE',
        message:
          'Insufficient approved withdrawable balance. Pending or unapproved ad rewards cannot be withdrawn.',
      };
    }

    const nowIso = new Date().toISOString();
    acct.availableWithdrawalUsdCents -= amount;
    acct.updatedAt = nowIso;

    const record: RevenueWithdrawalRecord = {
      withdrawalId: `rwdr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      telegramUserId: tgid,
      amountUsdCents: amount,
      methodName: params.methodName.trim().slice(0, 80) || 'Operations Payout',
      payoutDetails: params.payoutDetails.trim().slice(0, 200),
      country: params.country.trim().toUpperCase().slice(0, 8) || 'US',
      status: 'pending',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.withdrawals.set(record.withdrawalId, record);
    void supabaseBridge.syncRevenueWithdrawal(record);
    void supabaseBridge.syncRevenueAccount(acct);

    return {
      ok: true,
      httpStatus: 200,
      code: 'WITHDRAWAL_RESERVED',
      message: `Withdrawal ${record.withdrawalId} reserved for $${(amount / 100).toFixed(2)}.`,
      withdrawal: record,
    };
  }

  decideWithdrawal(params: {
    withdrawalId: string;
    decision: 'approved' | 'paid' | 'failed';
    note?: string;
  }): {
    ok: boolean;
    httpStatus: number;
    code: string;
    message: string;
    withdrawal?: RevenueWithdrawalRecord;
  } {
    const wd = this.withdrawals.get(params.withdrawalId);
    if (!wd) {
      return { ok: false, httpStatus: 404, code: 'NOT_FOUND', message: 'Withdrawal not found.' };
    }
    if (wd.status === 'paid' || wd.status === 'failed') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'ALREADY_FINALIZED',
        message: `Withdrawal already ${wd.status}.`,
      };
    }

    const nowIso = new Date().toISOString();
    const acct = this.ensureUserAccount(wd.telegramUserId);
    wd.status = params.decision;
    if (params.note) wd.note = params.note.trim().slice(0, 240);
    wd.updatedAt = nowIso;

    if (params.decision === 'paid') {
      acct.totalWithdrawnUsdCents += wd.amountUsdCents;
      acct.updatedAt = nowIso;
    } else if (params.decision === 'failed') {
      acct.availableWithdrawalUsdCents += wd.amountUsdCents;
      acct.updatedAt = nowIso;
    }

    void supabaseBridge.syncRevenueWithdrawal(wd);
    void supabaseBridge.syncRevenueAccount(acct);

    return {
      ok: true,
      httpStatus: 200,
      code: `WITHDRAWAL_${params.decision.toUpperCase()}`,
      message: `Withdrawal ${wd.withdrawalId} updated to ${params.decision}.`,
      withdrawal: wd,
    };
  }

  computePlatformMetrics(platform: AdPlatform): PlatformRevenueMetrics {
    const entries = Array.from(this.entriesById.values()).filter((e) => e.platform === platform);
    const metrics: PlatformRevenueMetrics = {
      platform,
      totalRecords: entries.length,
      pendingCount: 0,
      verifiedCount: 0,
      approvedCount: 0,
      settledCount: 0,
      rejectedCount: 0,
      reversedCount: 0,
      pendingEstimatedUsdCents: 0,
      verifiedUnapprovedCount: 0,
      approvedGrossRevenueUsdCents: 0,
      approvedFeesUsdCents: 0,
      approvedNetRevenueUsdCents: 0,
      settledNetRevenueUsdCents: 0,
      rejectedAmountUsdCents: 0,
      reversedAmountUsdCents: 0,
      userRewardAllocationUsdCents: 0,
      earnflowRevenueAllocationUsdCents: 0,
    };

    for (const e of entries) {
      if (e.status === 'PENDING') {
        metrics.pendingCount += 1;
        metrics.pendingEstimatedUsdCents += e.pendingEstimatedUserUsdCents;
      } else if (e.status === 'VERIFIED') {
        metrics.verifiedCount += 1;
        metrics.verifiedUnapprovedCount += 1;
        metrics.pendingEstimatedUsdCents += e.pendingEstimatedUserUsdCents;
      } else if (e.status === 'APPROVED') {
        metrics.approvedCount += 1;
        metrics.approvedGrossRevenueUsdCents += e.grossRevenueUsdCents;
        metrics.approvedFeesUsdCents += e.feesAdjustmentsUsdCents;
        metrics.approvedNetRevenueUsdCents += e.netApprovedRevenueUsdCents;
        metrics.userRewardAllocationUsdCents += e.userAllocationUsdCents;
        metrics.earnflowRevenueAllocationUsdCents += e.earnflowAllocationUsdCents;
      } else if (e.status === 'SETTLED') {
        metrics.settledCount += 1;
        metrics.approvedGrossRevenueUsdCents += e.grossRevenueUsdCents;
        metrics.approvedFeesUsdCents += e.feesAdjustmentsUsdCents;
        metrics.approvedNetRevenueUsdCents += e.netApprovedRevenueUsdCents;
        metrics.settledNetRevenueUsdCents += e.netApprovedRevenueUsdCents;
        metrics.userRewardAllocationUsdCents += e.userAllocationUsdCents;
        metrics.earnflowRevenueAllocationUsdCents += e.earnflowAllocationUsdCents;
      } else if (e.status === 'REJECTED') {
        metrics.rejectedCount += 1;
        metrics.rejectedAmountUsdCents += e.pendingEstimatedUserUsdCents;
      } else if (e.status === 'REVERSED') {
        metrics.reversedCount += 1;
        metrics.reversedAmountUsdCents += e.netApprovedRevenueUsdCents;
      }
    }

    return metrics;
  }

  getAdminDashboardSummary(filters?: RevenueFilterOptions) {
    const adsgram = this.computePlatformMetrics('adsgram');
    const adsun = this.computePlatformMetrics('adsun');

    let ledger = Array.from(this.entriesById.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    if (filters?.platform && filters.platform !== 'all') {
      ledger = ledger.filter((e) => e.platform === filters.platform);
    }
    if (filters?.telegramUserId?.trim()) {
      const q = filters.telegramUserId.trim();
      ledger = ledger.filter((e) => e.telegramUserId.includes(q));
    }
    if (filters?.status && filters.status !== 'all') {
      ledger = ledger.filter((e) => e.status === filters.status);
    }
    if (filters?.dateFrom) {
      const fromMs = new Date(filters.dateFrom).getTime();
      if (Number.isFinite(fromMs)) {
        ledger = ledger.filter((e) => new Date(e.createdAt).getTime() >= fromMs);
      }
    }
    if (filters?.dateTo) {
      const toMs = new Date(filters.dateTo).getTime() + 86_400_000;
      if (Number.isFinite(toMs)) {
        ledger = ledger.filter((e) => new Date(e.createdAt).getTime() <= toMs);
      }
    }

    const withdrawals = Array.from(this.withdrawals.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    const totalUserWithdrawalsPaidUsdCents = withdrawals
      .filter((w) => w.status === 'paid')
      .reduce((s, w) => s + w.amountUsdCents, 0);

    return {
      config: this.getConfig(),
      platforms: {
        adsgram,
        adsun,
      },
      totals: {
        combinedApprovedNetRevenueUsdCents:
          adsgram.approvedNetRevenueUsdCents + adsun.approvedNetRevenueUsdCents,
        combinedPendingEstimatedUsdCents:
          adsgram.pendingEstimatedUsdCents + adsun.pendingEstimatedUsdCents,
        combinedSettledRevenueUsdCents:
          adsgram.settledNetRevenueUsdCents + adsun.settledNetRevenueUsdCents,
        totalUserRewardAllocationUsdCents:
          adsgram.userRewardAllocationUsdCents + adsun.userRewardAllocationUsdCents,
        totalEarnflowAllocationUsdCents:
          adsgram.earnflowRevenueAllocationUsdCents + adsun.earnflowRevenueAllocationUsdCents,
        totalUserWithdrawalsPaidUsdCents,
        totalRejectedAndReversedUsdCents:
          adsgram.rejectedAmountUsdCents +
          adsun.rejectedAmountUsdCents +
          adsgram.reversedAmountUsdCents +
          adsun.reversedAmountUsdCents,
      },
      ledger: ledger.slice(0, 200),
      withdrawals: withdrawals.slice(0, 100),
      adjustments: this.adjustments.slice(0, 100),
      users: Array.from(this.userAccounts.values()),
    };
  }

  getUserDashboardSummary(telegramUserId: string) {
    const tgid = String(telegramUserId).trim();
    const account = this.ensureUserAccount(tgid);
    const transactions = Array.from(this.entriesById.values())
      .filter((e) => e.telegramUserId === tgid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);
    const withdrawals = Array.from(this.withdrawals.values())
      .filter((w) => w.telegramUserId === tgid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50);
    const adjustments = this.adjustments.filter((a) => a.telegramUserId === tgid);

    const byPlatform = {
      adsgram: {
        approvedUsdCents: transactions
          .filter((t) => t.platform === 'adsgram' && (t.status === 'APPROVED' || t.status === 'SETTLED'))
          .reduce((s, t) => s + t.userAllocationUsdCents, 0),
        pendingCount: transactions.filter(
          (t) => t.platform === 'adsgram' && (t.status === 'PENDING' || t.status === 'VERIFIED')
        ).length,
      },
      adsun: {
        approvedUsdCents: transactions
          .filter((t) => t.platform === 'adsun' && (t.status === 'APPROVED' || t.status === 'SETTLED'))
          .reduce((s, t) => s + t.userAllocationUsdCents, 0),
        pendingCount: transactions.filter(
          (t) => t.platform === 'adsun' && (t.status === 'PENDING' || t.status === 'VERIFIED')
        ).length,
      },
    };

    return {
      config: this.getConfig(),
      account: { ...account },
      byPlatform,
      transactions,
      withdrawals,
      adjustments,
    };
  }

  exportSnapshot() {
    return {
      revenueConfig: this.getConfig(),
      revenueAccounts: Array.from(this.userAccounts.values()),
      revenueEntries: Array.from(this.entriesById.values()),
      revenueWithdrawals: Array.from(this.withdrawals.values()),
      revenueAdjustments: [...this.adjustments],
    };
  }

  hydrateFromSnapshot(snapshot: {
    config?: RevenueConfig;
    accounts: UserRewardAccount[];
    entries: RevenueLedgerEntry[];
    withdrawals: RevenueWithdrawalRecord[];
    adjustments: RevenueAdjustmentRecord[];
  }) {
    if (snapshot.config) {
      this.config = { ...snapshot.config };
    }
    for (const acct of snapshot.accounts) {
      if (!this.userAccounts.has(acct.telegramUserId)) {
        this.userAccounts.set(acct.telegramUserId, acct);
      }
    }
    for (const entry of snapshot.entries) {
      const pKey = this.getPlatformKey(entry.platform, entry.adReferenceId);
      if (!this.entriesById.has(entry.transactionId) && !this.entryIdByPlatformRef.has(pKey)) {
        this.entriesById.set(entry.transactionId, entry);
        this.entryIdByPlatformRef.set(pKey, entry.transactionId);
      }
    }
    for (const wd of snapshot.withdrawals) {
      if (!this.withdrawals.has(wd.withdrawalId)) {
        this.withdrawals.set(wd.withdrawalId, wd);
      }
    }
    if (snapshot.adjustments.length > 0 && this.adjustments.length === 0) {
      this.adjustments = [...snapshot.adjustments];
    }
  }

  resetForTests() {
    this.config = {
      userSharePct: 50,
      platformSharePct: 50,
      minWithdrawalUsdCents: 500,
      updatedAt: new Date().toISOString(),
    };
    this.entriesById.clear();
    this.entryIdByPlatformRef.clear();
    this.userAccounts.clear();
    this.withdrawals.clear();
    this.adjustments = [];
  }
}

export const revenueLedgerStore = new RevenueLedgerStore();
