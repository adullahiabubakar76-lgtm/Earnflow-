import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AdPlatform,
  RevenueAdjustmentRecord,
  RevenueConfig,
  RevenueLedgerEntry,
  RevenueTxStatus,
  RevenueWithdrawalRecord,
  UserRewardAccount,
} from './revenueLedger.ts';
import type {
  AdsGramAdSession,
  AdsGramRequestLog,
  AdsGramRewardTransaction,
  BotRewardUser,
} from './adsgramStore.ts';

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '169.254.169.254'
  ) {
    return true;
  }
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function validateSupabaseUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || isPrivateOrBlockedHost(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export interface SupabaseTableCheck {
  table: string;
  migration: '001' | '002' | '003' | '004';
  exists: boolean;
  count: number;
}

export interface SupabaseStatusReport {
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  projectOrigin: string | null;
  readyCount: number;
  totalCount: number;
  tables: SupabaseTableCheck[];
}

export interface SupabaseSyncReport {
  configured: boolean;
  connected: boolean;
  projectOrigin: string | null;
  syncedCounts: {
    revenueConfig: number;
    revenueAccounts: number;
    revenueEntries: number;
    revenueWithdrawals: number;
    revenueAdjustments: number;
    botUsers: number;
    adsgramSessions: number;
    adsgramTransactions: number;
    adsgramConfig: number;
  };
  message: string;
}

const REQUIRED_SUPABASE_TABLES: ReadonlyArray<{
  table: string;
  migration: '001' | '002' | '003' | '004';
}> = [
  { table: 'profiles', migration: '001' },
  { table: 'user_settings', migration: '001' },
  { table: 'ad_networks', migration: '001' },
  { table: 'campaigns', migration: '001' },
  { table: 'ad_events', migration: '001' },
  { table: 'conversions', migration: '001' },
  { table: 'wallet_accounts', migration: '001' },
  { table: 'wallet_transactions', migration: '001' },
  { table: 'referrals', migration: '001' },
  { table: 'referral_rewards', migration: '001' },
  { table: 'withdrawal_methods', migration: '001' },
  { table: 'withdrawal_requests', migration: '001' },
  { table: 'payout_records', migration: '001' },
  { table: 'fraud_flags', migration: '001' },
  { table: 'admin_users', migration: '001' },
  { table: 'admin_audit_logs', migration: '001' },
  { table: 'support_tickets', migration: '001' },
  { table: 'bot_users', migration: '002' },
  { table: 'adsgram_ad_sessions', migration: '002' },
  { table: 'adsgram_reward_transactions', migration: '002' },
  { table: 'adsgram_request_logs', migration: '002' },
  { table: 'adsgram_config', migration: '002' },
  { table: 'revenue_config', migration: '003' },
  { table: 'revenue_ledger', migration: '003' },
  { table: 'revenue_user_accounts', migration: '003' },
  { table: 'revenue_adjustments', migration: '003' },
  { table: 'revenue_withdrawals', migration: '004' },
];

const MIGRATION_FILES = [
  '001_initial_schema.sql',
  '002_adsgram_bot_rewards.sql',
  '003_revenue_50_50_system.sql',
  '004_revenue_withdrawals_and_sync.sql',
] as const;

class SupabaseBridge {
  private client: SupabaseClient | null = null;
  private cachedSignature = '';
  private hydrated = false;
  private hydratingPromise: Promise<void> | null = null;

  isConfigured(): boolean {
    const url = validateSupabaseUrl(process.env.SUPABASE_URL);
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    return Boolean(url && key);
  }

  getClient(): SupabaseClient | null {
    const url = validateSupabaseUrl(process.env.SUPABASE_URL);
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!url || !key) return null;

    const sig = `${url}|${key.length}`;
    if (!this.client || this.cachedSignature !== sig) {
      this.client = createClient(url, key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      });
      this.cachedSignature = sig;
      this.hydrated = false;
    }
    return this.client;
  }

  async ensureHydrated(hooks: {
    onHydrateRevenue: (snapshot: {
      config?: RevenueConfig;
      accounts: UserRewardAccount[];
      entries: RevenueLedgerEntry[];
      withdrawals: RevenueWithdrawalRecord[];
      adjustments: RevenueAdjustmentRecord[];
    }) => void;
    onHydrateAdsGram: (snapshot: {
      users: BotRewardUser[];
      sessions: AdsGramAdSession[];
      transactions: AdsGramRewardTransaction[];
      config?: {
        rewardAmountUsdCents: number;
        minWatchSeconds: number;
        maxClaimsPerHourPerUser: number;
      };
    }) => void;
  }): Promise<void> {
    if (this.hydrated || !this.isConfigured()) return;
    if (this.hydratingPromise) return this.hydratingPromise;

    this.hydratingPromise = (async () => {
      const sb = this.getClient();
      if (!sb) return;
      try {
        const [
          revCfgRes,
          revAcctRes,
          revLedgerRes,
          revWdrRes,
          revAdjRes,
          botUsersRes,
          agSessRes,
          agTxRes,
          agCfgRes,
        ] = await Promise.all([
          sb.from('revenue_config').select('*').eq('id', 'global').maybeSingle(),
          sb.from('revenue_user_accounts').select('*').limit(1000),
          sb.from('revenue_ledger').select('*').order('created_at', { ascending: false }).limit(1000),
          sb.from('revenue_withdrawals').select('*').order('created_at', { ascending: false }).limit(500),
          sb.from('revenue_adjustments').select('*').order('created_at', { ascending: false }).limit(500),
          sb.from('bot_users').select('*').limit(1000),
          sb.from('adsgram_ad_sessions').select('*').order('issued_at', { ascending: false }).limit(500),
          sb.from('adsgram_reward_transactions').select('*').order('created_at', { ascending: false }).limit(500),
          sb.from('adsgram_config').select('*').eq('id', 'global').maybeSingle(),
        ]);

        const revConfig: RevenueConfig | undefined = revCfgRes.data
          ? {
              userSharePct: Number(revCfgRes.data.user_share_pct ?? 50),
              platformSharePct: Number(revCfgRes.data.platform_share_pct ?? 50),
              minWithdrawalUsdCents: Number(revCfgRes.data.min_withdrawal_usd_cents ?? 500),
              updatedAt: String(revCfgRes.data.updated_at || new Date().toISOString()),
            }
          : undefined;

        const accounts: UserRewardAccount[] = (revAcctRes.data || []).map((r) => ({
          telegramUserId: String(r.telegram_user_id),
          pendingRewardsUsdCents: Number(r.pending_rewards_usd_cents ?? 0),
          approvedRewardsUsdCents: Number(r.approved_rewards_usd_cents ?? 0),
          availableWithdrawalUsdCents: Number(r.available_withdrawal_usd_cents ?? 0),
          totalLifetimeEarningsUsdCents: Number(r.total_lifetime_earnings_usd_cents ?? 0),
          totalWithdrawnUsdCents: Number(r.total_withdrawn_usd_cents ?? 0),
          rejectedRewardsUsdCents: Number(r.rejected_rewards_usd_cents ?? 0),
          reversedAdjustmentsDueUsdCents: Number(r.reversed_adjustments_due_usd_cents ?? 0),
          updatedAt: String(r.updated_at || new Date().toISOString()),
        }));

        const entries: RevenueLedgerEntry[] = (revLedgerRes.data || []).map((r) => ({
          transactionId: String(r.transaction_id),
          platform: (r.platform === 'adsun' ? 'adsun' : 'adsgram') as AdPlatform,
          telegramUserId: String(r.telegram_user_id),
          firebaseUid: r.firebase_uid ? String(r.firebase_uid) : undefined,
          adReferenceId: String(r.ad_reference_id),
          campaignId: r.campaign_id ? String(r.campaign_id) : undefined,
          pendingEstimatedUserUsdCents: Number(r.pending_estimated_user_usd_cents ?? 0),
          grossRevenueUsdCents: Number(r.gross_revenue_usd_cents ?? 0),
          feesAdjustmentsUsdCents: Number(r.fees_adjustments_usd_cents ?? 0),
          netApprovedRevenueUsdCents: Number(r.net_approved_revenue_usd_cents ?? 0),
          userSharePctApplied: Number(r.user_share_pct_applied ?? 50),
          userAllocationUsdCents: Number(r.user_allocation_usd_cents ?? 0),
          earnflowAllocationUsdCents: Number(r.earnflow_allocation_usd_cents ?? 0),
          documentedAdjustmentUsdCents: Number(r.documented_adjustment_usd_cents ?? 0),
          status: r.status as RevenueTxStatus,
          rejectionOrReversalReason: r.rejection_or_reversal_reason
            ? String(r.rejection_or_reversal_reason)
            : undefined,
          createdAt: String(r.created_at),
          verifiedAt: r.verified_at ? String(r.verified_at) : undefined,
          approvalTimestamp: r.approval_timestamp ? String(r.approval_timestamp) : undefined,
          settlementTimestamp: r.settlement_timestamp ? String(r.settlement_timestamp) : undefined,
          reversedAt: r.reversed_at ? String(r.reversed_at) : undefined,
        }));

        const withdrawals: RevenueWithdrawalRecord[] = (revWdrRes.data || []).map((r) => ({
          withdrawalId: String(r.withdrawal_id),
          telegramUserId: String(r.telegram_user_id),
          amountUsdCents: Number(r.amount_usd_cents ?? 0),
          methodName: String(r.method_name),
          payoutDetails: String(r.payout_details),
          country: String(r.country || 'US'),
          status: (r.status || 'pending') as RevenueWithdrawalRecord['status'],
          note: r.note ? String(r.note) : undefined,
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
        }));

        const adjustments: RevenueAdjustmentRecord[] = (revAdjRes.data || []).map((r) => ({
          adjustmentId: String(r.adjustment_id),
          transactionId: String(r.transaction_id),
          telegramUserId: String(r.telegram_user_id),
          platform: (r.platform === 'adsun' ? 'adsun' : 'adsgram') as AdPlatform,
          originalUserAllocationUsdCents: Number(r.original_user_allocation_usd_cents ?? 0),
          recoveredFromAvailableUsdCents: Number(r.recovered_from_available_usd_cents ?? 0),
          documentedShortfallDueUsdCents: Number(r.documented_shortfall_due_usd_cents ?? 0),
          reason: String(r.reason),
          createdAt: String(r.created_at),
        }));

        if (!revLedgerRes.error && !revAcctRes.error) {
          hooks.onHydrateRevenue({
            config: revConfig,
            accounts,
            entries,
            withdrawals,
            adjustments,
          });
        }

        const botUsers: BotRewardUser[] = (botUsersRes.data || []).map((u) => ({
          telegramUserId: String(u.telegram_user_id),
          username: u.username ? String(u.username) : undefined,
          firstName: u.first_name ? String(u.first_name) : undefined,
          balanceUsdCents: Number(u.balance_usd_cents ?? 0),
          totalEarnedUsdCents: Number(u.total_earned_usd_cents ?? 0),
          registeredAt: String(u.registered_at || new Date().toISOString()),
          lastClaimAt: u.last_claim_at ? String(u.last_claim_at) : undefined,
          suspiciousFlags: Number(u.suspicious_flags ?? 0),
        }));

        const sessions: AdsGramAdSession[] = (agSessRes.data || []).map((s) => ({
          sessionId: String(s.session_id),
          telegramUserId: String(s.telegram_user_id),
          blockId: String(s.block_id),
          issuedAtMs: new Date(String(s.issued_at)).getTime(),
          expiresAtMs: new Date(String(s.expires_at)).getTime(),
          status: (s.status || 'issued') as AdsGramAdSession['status'],
          sandboxMode: Boolean(s.sandbox_mode),
        }));

        const transactions: AdsGramRewardTransaction[] = (agTxRes.data || []).map((t) => ({
          transactionId: String(t.transaction_id),
          telegramUserId: String(t.telegram_user_id),
          rewardAmountUsdCents: Number(t.reward_amount_usd_cents ?? 0),
          claimReference: String(t.claim_reference),
          sessionId: t.session_id ? String(t.session_id) : 'none',
          status: (t.transaction_status || 'completed') as AdsGramRewardTransaction['status'],
          reason: t.reason ? String(t.reason) : undefined,
          sandboxMode: Boolean(t.sandbox_mode),
          createdAt: String(t.created_at),
        }));

        const agConfig = agCfgRes.data
          ? {
              rewardAmountUsdCents: Number(agCfgRes.data.reward_amount_usd_cents ?? 2),
              minWatchSeconds: Number(agCfgRes.data.min_watch_seconds ?? 3),
              maxClaimsPerHourPerUser: Number(agCfgRes.data.max_claims_per_hour ?? 20),
            }
          : undefined;

        if (!botUsersRes.error && !agTxRes.error) {
          hooks.onHydrateAdsGram({
            users: botUsers,
            sessions,
            transactions,
            config: agConfig,
          });
        }

        this.hydrated = true;
      } catch (err) {
        console.warn('Supabase hydration deferred (check schema or connection):', err instanceof Error ? err.message : err);
      } finally {
        this.hydratingPromise = null;
      }
    })();

    return this.hydratingPromise;
  }

  async syncRevenueConfig(config: RevenueConfig): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('revenue_config').upsert({
      id: 'global',
      user_share_pct: config.userSharePct,
      platform_share_pct: config.platformSharePct,
      min_withdrawal_usd_cents: config.minWithdrawalUsdCents,
      updated_at: config.updatedAt,
    });
  }

  async syncRevenueAccount(acct: UserRewardAccount): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('revenue_user_accounts').upsert({
      telegram_user_id: acct.telegramUserId,
      pending_rewards_usd_cents: acct.pendingRewardsUsdCents,
      approved_rewards_usd_cents: acct.approvedRewardsUsdCents,
      available_withdrawal_usd_cents: acct.availableWithdrawalUsdCents,
      total_lifetime_earnings_usd_cents: acct.totalLifetimeEarningsUsdCents,
      total_withdrawn_usd_cents: acct.totalWithdrawnUsdCents,
      rejected_rewards_usd_cents: acct.rejectedRewardsUsdCents,
      reversed_adjustments_due_usd_cents: acct.reversedAdjustmentsDueUsdCents,
      updated_at: acct.updatedAt,
    });
  }

  async syncRevenueEntry(entry: RevenueLedgerEntry): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('revenue_ledger').upsert({
      transaction_id: entry.transactionId,
      platform: entry.platform,
      telegram_user_id: entry.telegramUserId,
      firebase_uid: entry.firebaseUid ?? null,
      ad_reference_id: entry.adReferenceId,
      campaign_id: entry.campaignId ?? null,
      pending_estimated_user_usd_cents: entry.pendingEstimatedUserUsdCents,
      gross_revenue_usd_cents: entry.grossRevenueUsdCents,
      fees_adjustments_usd_cents: entry.feesAdjustmentsUsdCents,
      net_approved_revenue_usd_cents: entry.netApprovedRevenueUsdCents,
      user_share_pct_applied: entry.userSharePctApplied,
      user_allocation_usd_cents: entry.userAllocationUsdCents,
      earnflow_allocation_usd_cents: entry.earnflowAllocationUsdCents,
      documented_adjustment_usd_cents: entry.documentedAdjustmentUsdCents,
      status: entry.status,
      rejection_or_reversal_reason: entry.rejectionOrReversalReason ?? null,
      created_at: entry.createdAt,
      verified_at: entry.verifiedAt ?? null,
      approval_timestamp: entry.approvalTimestamp ?? null,
      settlement_timestamp: entry.settlementTimestamp ?? null,
      reversed_at: entry.reversedAt ?? null,
    });
  }

  async syncRevenueAdjustment(adj: RevenueAdjustmentRecord): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('revenue_adjustments').upsert({
      adjustment_id: adj.adjustmentId,
      transaction_id: adj.transactionId,
      telegram_user_id: adj.telegramUserId,
      platform: adj.platform,
      original_user_allocation_usd_cents: adj.originalUserAllocationUsdCents,
      recovered_from_available_usd_cents: adj.recoveredFromAvailableUsdCents,
      documented_shortfall_due_usd_cents: adj.documentedShortfallDueUsdCents,
      reason: adj.reason,
      created_at: adj.createdAt,
    });
  }

  async syncRevenueWithdrawal(wd: RevenueWithdrawalRecord): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('revenue_withdrawals').upsert({
      withdrawal_id: wd.withdrawalId,
      telegram_user_id: wd.telegramUserId,
      amount_usd_cents: wd.amountUsdCents,
      method_name: wd.methodName,
      payout_details: wd.payoutDetails,
      country: wd.country,
      status: wd.status,
      note: wd.note ?? null,
      created_at: wd.createdAt,
      updated_at: wd.updatedAt,
    });
  }

  async syncBotUser(user: BotRewardUser): Promise<void> {
    const sb = this.getClient();
    if (!sb || !/^\d+$/.test(user.telegramUserId)) return;
    await sb.from('bot_users').upsert({
      telegram_user_id: Number(user.telegramUserId),
      username: user.username ?? null,
      first_name: user.firstName ?? null,
      balance_usd_cents: user.balanceUsdCents,
      total_earned_usd_cents: user.totalEarnedUsdCents,
      suspicious_flags: user.suspiciousFlags,
      last_claim_at: user.lastClaimAt ?? null,
      registered_at: user.registeredAt,
      updated_at: new Date().toISOString(),
    });
  }

  async syncAdsGramSession(session: AdsGramAdSession): Promise<void> {
    const sb = this.getClient();
    if (!sb || !/^\d+$/.test(session.telegramUserId)) return;
    await sb.from('adsgram_ad_sessions').upsert({
      session_id: session.sessionId,
      telegram_user_id: Number(session.telegramUserId),
      block_id: session.blockId,
      status: session.status,
      sandbox_mode: session.sandboxMode,
      issued_at: new Date(session.issuedAtMs).toISOString(),
      expires_at: new Date(session.expiresAtMs).toISOString(),
    });
  }

  async syncAdsGramTransaction(tx: AdsGramRewardTransaction): Promise<void> {
    const sb = this.getClient();
    if (!sb || !/^\d+$/.test(tx.telegramUserId)) return;
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    await sb.from('adsgram_reward_transactions').upsert(
      {
        ...(uuidRegex.test(tx.transactionId) ? { transaction_id: tx.transactionId } : {}),
        telegram_user_id: Number(tx.telegramUserId),
        reward_amount_usd_cents: tx.rewardAmountUsdCents,
        claim_reference: tx.claimReference,
        session_id: tx.sessionId === 'rejected' || tx.sessionId === 'duplicate' || tx.sessionId === 'none'
          ? null
          : tx.sessionId,
        transaction_status: tx.status,
        reason: tx.reason ?? null,
        sandbox_mode: tx.sandboxMode,
        created_at: tx.createdAt,
      },
      { onConflict: 'claim_reference' }
    );
  }

  async syncAdsGramLog(log: AdsGramRequestLog): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('adsgram_request_logs').insert({
      telegram_user_id: log.telegramUserId && /^\d+$/.test(log.telegramUserId) ? Number(log.telegramUserId) : null,
      client_ip: log.clientIp,
      http_method: log.method,
      outcome: log.outcome,
      detail: log.detail,
      raw_params: log.rawParams,
      created_at: log.createdAt,
    });
  }

  async syncAdsGramConfig(cfg: {
    rewardAmountUsdCents: number;
    minWatchSeconds: number;
    maxClaimsPerHourPerUser: number;
  }): Promise<void> {
    const sb = this.getClient();
    if (!sb) return;
    await sb.from('adsgram_config').upsert({
      id: 'global',
      reward_amount_usd_cents: cfg.rewardAmountUsdCents,
      min_watch_seconds: cfg.minWatchSeconds,
      max_claims_per_hour: cfg.maxClaimsPerHourPerUser,
      updated_at: new Date().toISOString(),
    });
  }

  private isMissingTableError(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    if (error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST204') {
      return true;
    }
    return /schema cache|does not exist/i.test(error.message || '');
  }

  async syncUserProfile(params: {
    firebaseUid: string;
    telegramUserId?: string;
    firstName: string;
    username?: string;
    country: string;
    language: string;
    referralCode: string;
    accountStatus: string;
    verificationStatus: string;
    legalAccepted: boolean;
  }): Promise<{ ok: boolean; missingSchema?: boolean; error?: string }> {
    const sb = this.getClient();
    if (!sb) return { ok: false, error: 'Supabase is not configured on the server.' };
    try {
      const tgidNum =
        params.telegramUserId && /^\d+$/.test(params.telegramUserId)
          ? Number(params.telegramUserId)
          : null;
      const payload = {
        firebase_uid: params.firebaseUid,
        telegram_user_id: tgidNum,
        first_name: params.firstName.slice(0, 100) || 'EarnFlow Member',
        username: params.username?.slice(0, 100) ?? null,
        country: params.country.slice(0, 2).toUpperCase() || 'US',
        language: params.language.slice(0, 16) || 'en',
        referral_code: params.referralCode.slice(0, 32),
        account_status: ['active', 'suspended', 'flagged'].includes(params.accountStatus)
          ? params.accountStatus
          : 'active',
        verification_status: ['unverified', 'telegram_verified', 'kyc_verified'].includes(
          params.verificationStatus
        )
          ? params.verificationStatus
          : 'unverified',
        legal_accepted: Boolean(params.legalAccepted),
        updated_at: new Date().toISOString(),
      };

      const { error } = await sb.from('profiles').upsert(payload, { onConflict: 'firebase_uid' });
      if (error) {
        if (this.isMissingTableError(error)) {
          return {
            ok: false,
            missingSchema: true,
            error: 'Supabase profiles table is awaiting SQL migration initialization.',
          };
        }
        if (error.code === '23505') {
          const fallbackCode = `${params.referralCode.slice(0, 20)}_${params.firebaseUid.slice(0, 6)}`.slice(0, 32);
          const retry = await sb
            .from('profiles')
            .upsert({ ...payload, telegram_user_id: null, referral_code: fallbackCode }, { onConflict: 'firebase_uid' });
          if (!retry.error) {
            return { ok: true };
          }
        }
        return { ok: false, error: 'Unable to sync profile to Supabase schema.' };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Supabase profile sync error.' };
    }
  }

  async syncFullSnapshot(snapshot: {
    revenueConfig: RevenueConfig;
    revenueAccounts: UserRewardAccount[];
    revenueEntries: RevenueLedgerEntry[];
    revenueWithdrawals: RevenueWithdrawalRecord[];
    revenueAdjustments: RevenueAdjustmentRecord[];
    botUsers: BotRewardUser[];
    adsgramSessions: AdsGramAdSession[];
    adsgramTransactions: AdsGramRewardTransaction[];
    adsgramConfig: {
      rewardAmountUsdCents: number;
      minWatchSeconds: number;
      maxClaimsPerHourPerUser: number;
    };
  }): Promise<SupabaseSyncReport> {
    const projectOrigin = validateSupabaseUrl(process.env.SUPABASE_URL);
    const sb = this.getClient();
    if (!sb || !projectOrigin) {
      return {
        configured: false,
        connected: false,
        projectOrigin: null,
        syncedCounts: {
          revenueConfig: 0,
          revenueAccounts: 0,
          revenueEntries: 0,
          revenueWithdrawals: 0,
          revenueAdjustments: 0,
          botUsers: 0,
          adsgramSessions: 0,
          adsgramTransactions: 0,
          adsgramConfig: 0,
        },
        message: 'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Settings -> Secrets to enable Supabase synchronization.',
      };
    }

    try {
      const [revProbe, profProbe] = await Promise.all([
        sb.from('revenue_config').select('id').limit(1),
        sb.from('profiles').select('id').limit(1),
      ]);
      if (revProbe.error || profProbe.error) {
        const missingRev = this.isMissingTableError(revProbe.error);
        const missingProf = this.isMissingTableError(profProbe.error);
        const reachable = missingRev || missingProf || !revProbe.error || !profProbe.error;
        return {
          configured: true,
          connected: reachable,
          projectOrigin,
          syncedCounts: {
            revenueConfig: 0,
            revenueAccounts: 0,
            revenueEntries: 0,
            revenueWithdrawals: 0,
            revenueAdjustments: 0,
            botUsers: 0,
            adsgramSessions: 0,
            adsgramTransactions: 0,
            adsgramConfig: 0,
          },
          message: reachable
            ? 'Connected to Supabase, but required tables are missing or schema cache needs refresh. Copy & run the SQL schema in your Supabase SQL Editor first.'
            : 'Failed to connect to Supabase. Verify SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
        };
      }

      await this.syncRevenueConfig(snapshot.revenueConfig);
      await this.syncAdsGramConfig(snapshot.adsgramConfig);

      for (const acct of snapshot.revenueAccounts) {
        await this.syncRevenueAccount(acct);
      }
      for (const entry of snapshot.revenueEntries) {
        await this.syncRevenueEntry(entry);
      }
      for (const wd of snapshot.revenueWithdrawals) {
        await this.syncRevenueWithdrawal(wd);
      }
      for (const adj of snapshot.revenueAdjustments) {
        await this.syncRevenueAdjustment(adj);
      }
      for (const user of snapshot.botUsers) {
        await this.syncBotUser(user);
      }
      for (const sess of snapshot.adsgramSessions) {
        await this.syncAdsGramSession(sess);
      }
      for (const tx of snapshot.adsgramTransactions.filter((t) => t.status === 'completed')) {
        await this.syncAdsGramTransaction(tx);
      }

      return {
        configured: true,
        connected: true,
        projectOrigin,
        syncedCounts: {
          revenueConfig: 1,
          revenueAccounts: snapshot.revenueAccounts.length,
          revenueEntries: snapshot.revenueEntries.length,
          revenueWithdrawals: snapshot.revenueWithdrawals.length,
          revenueAdjustments: snapshot.revenueAdjustments.length,
          botUsers: snapshot.botUsers.length,
          adsgramSessions: snapshot.adsgramSessions.length,
          adsgramTransactions: snapshot.adsgramTransactions.filter((t) => t.status === 'completed').length,
          adsgramConfig: 1,
        },
        message: 'Supabase PostgreSQL synchronization completed successfully.',
      };
    } catch (err) {
      console.warn('Supabase full sync failed:', err instanceof Error ? err.message : err);
      return {
        configured: true,
        connected: false,
        projectOrigin,
        syncedCounts: {
          revenueConfig: 0,
          revenueAccounts: 0,
          revenueEntries: 0,
          revenueWithdrawals: 0,
          revenueAdjustments: 0,
          botUsers: 0,
          adsgramSessions: 0,
          adsgramTransactions: 0,
          adsgramConfig: 0,
        },
        message: 'Failed to connect to Supabase. Verify SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
      };
    }
  }

  async verifyTables(): Promise<SupabaseStatusReport> {
    const projectOrigin = validateSupabaseUrl(process.env.SUPABASE_URL);
    const sb = this.getClient();
    const totalCount = REQUIRED_SUPABASE_TABLES.length;

    if (!sb || !projectOrigin) {
      return {
        configured: false,
        connected: false,
        schemaReady: false,
        projectOrigin: null,
        readyCount: 0,
        totalCount,
        tables: [],
      };
    }

    let reachable = false;
    const checks = await Promise.all(
      REQUIRED_SUPABASE_TABLES.map(async (entry): Promise<SupabaseTableCheck> => {
        try {
          const res = await sb.from(entry.table).select('*', { count: 'exact', head: true });
          if (!res.error) {
            reachable = true;
            return {
              table: entry.table,
              migration: entry.migration,
              exists: true,
              count: typeof res.count === 'number' ? res.count : 0,
            };
          }
          if (res.error.code === '42P01' || res.error.code === 'PGRST205' || res.error.code === 'PGRST204') {
            reachable = true;
          }
          return {
            table: entry.table,
            migration: entry.migration,
            exists: false,
            count: 0,
          };
        } catch {
          return {
            table: entry.table,
            migration: entry.migration,
            exists: false,
            count: 0,
          };
        }
      })
    );

    const readyCount = checks.filter((c) => c.exists).length;
    return {
      configured: true,
      connected: reachable,
      schemaReady: reachable && readyCount === totalCount,
      projectOrigin,
      readyCount,
      totalCount,
      tables: checks,
    };
  }

  async getCombinedMigrationsSql(): Promise<string> {
    const baseDir = path.resolve(process.cwd(), 'supabase', 'migrations');
    const chunks: string[] = [];
    for (const file of MIGRATION_FILES) {
      const resolved = path.resolve(baseDir, file);
      if (!resolved.startsWith(baseDir + path.sep)) {
        throw new Error('Invalid migration path');
      }
      const sql = await fs.readFile(resolved, 'utf8');
      chunks.push(`-- >>> ${file}\n${sql}`);
    }
    return chunks.join('\n\n');
  }
}

export const supabaseBridge = new SupabaseBridge();
