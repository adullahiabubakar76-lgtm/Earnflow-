import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Copy,
  Database,
  Download,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  RotateCcw,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { AdsGramAdminPanel } from './AdsGramAdminPanel';
import { RevenueAdminPanel } from './RevenueAdminPanel';
import { formatTimestamp, formatUsdCents } from '../lib/currency';
import {
  DEFAULT_PLATFORM_CONFIG,
  adminAssignRole,
  adminBootstrapDefaults,
  adminCreateFraudFlag,
  adminDecideConversion,
  adminReplySupportTicket,
  adminResolveFraudFlag,
  adminSavePlatformConfig,
  adminUpdateAdNetwork,
  adminUpdateCampaignStatus,
  adminUpdateCountryRule,
  adminUpdateUserStatus,
  adminUpdateWithdrawalStatus,
  loadAdminConsoleData,
} from '../services/earnflowStore';
import type {
  AdNetwork,
  AdminAuditLog,
  AdminRole,
  AdminUser,
  Campaign,
  Conversion,
  CountryRule,
  FraudFlag,
  PlatformConfig,
  Referral,
  SupportTicket,
  UserProfile,
  WalletTransaction,
  WithdrawalRequest,
} from '../types/earnflow';

type AdminModule =
  | 'overview'
  | 'users'
  | 'campaigns'
  | 'networks'
  | 'conversions'
  | 'ledger'
  | 'withdrawals'
  | 'referrals'
  | 'countries'
  | 'fraud'
  | 'reports'
  | 'tickets'
  | 'roles'
  | 'audit'
  | 'config'
  | 'adsgram'
  | 'revenue';

const MODULE_LABELS: { id: AdminModule; label: string }[] = [
  { id: 'overview', label: 'Overview & KPIs' },
  { id: 'revenue', label: '16. Revenue & 50/50 Ledger' },
  { id: 'users', label: '1. Users' },
  { id: 'campaigns', label: '2. Campaigns' },
  { id: 'networks', label: '3. Ad Networks' },
  { id: 'conversions', label: '4. Conversions' },
  { id: 'ledger', label: '5. Ledger Monitor' },
  { id: 'withdrawals', label: '6. Withdrawals' },
  { id: 'referrals', label: '7. Referrals' },
  { id: 'countries', label: '8. Countries' },
  { id: 'fraud', label: '9. Fraud Alerts' },
  { id: 'reports', label: '10. Financial Reports' },
  { id: 'tickets', label: '11. Support Tickets' },
  { id: 'roles', label: '12. Admin Roles' },
  { id: 'audit', label: '13. Audit Logs' },
  { id: 'config', label: '14. Platform Config' },
  { id: 'adsgram', label: '15. AdsGram Bot Rewards' },
];

interface AdminDashboardProps {
  onExitAdmin: () => void;
  onLockAdmin?: () => void;
  adminSessionToken?: string | null;
  isFirebaseAdmin?: boolean;
}

export function AdminDashboard({
  onExitAdmin,
  onLockAdmin,
  adminSessionToken,
  isFirebaseAdmin = true,
}: AdminDashboardProps) {
  const [module, setModule] = useState<AdminModule>(isFirebaseAdmin ? 'overview' : 'revenue');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [firestoreLimited, setFirestoreLimited] = useState(false);

  const [data, setData] = useState<{
    profiles: UserProfile[];
    campaigns: Campaign[];
    adNetworks: AdNetwork[];
    conversions: Conversion[];
    transactions: WalletTransaction[];
    withdrawals: WithdrawalRequest[];
    referrals: Referral[];
    countryRules: CountryRule[];
    fraudFlags: FraudFlag[];
    tickets: SupportTicket[];
    admins: AdminUser[];
    auditLogs: AdminAuditLog[];
    platformConfig: PlatformConfig;
  } | null>(null);

  // Forms state
  const [newFraudUser, setNewFraudUser] = useState('');
  const [newFraudReason, setNewFraudReason] = useState('');
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<AdminRole>('moderator');
  const [ticketReplies, setTicketReplies] = useState<Record<string, string>>({});

  const refresh = async () => {
    setLoading(true);
    if (!isFirebaseAdmin) {
      setFirestoreLimited(true);
      setData({
        profiles: [],
        campaigns: [],
        adNetworks: [],
        conversions: [],
        transactions: [],
        withdrawals: [],
        referrals: [],
        countryRules: [],
        fraudFlags: [],
        tickets: [],
        admins: [],
        auditLogs: [],
        platformConfig: DEFAULT_PLATFORM_CONFIG,
      });
      setLoading(false);
      return;
    }
    try {
      const loaded = await loadAdminConsoleData();
      setFirestoreLimited(false);
      setData(loaded);
    } catch {
      setFirestoreLimited(true);
      setModule('revenue');
      setData({
        profiles: [],
        campaigns: [],
        adNetworks: [],
        conversions: [],
        transactions: [],
        withdrawals: [],
        referrals: [],
        countryRules: [],
        fraudFlags: [],
        tickets: [],
        admins: [],
        auditLogs: [],
        platformConfig: DEFAULT_PLATFORM_CONFIG,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [isFirebaseAdmin]);

  if (loading || !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
        <RefreshCw className="w-5 h-5 animate-spin text-blue-600 mx-auto" />
        <p className="text-sm font-medium text-slate-700">Loading Admin Console...</p>
      </div>
    );
  }

  // Computed Admin KPIs
  const totalUsers = data.profiles.length;
  const activeUsers = data.profiles.filter((p) => p.accountStatus === 'active').length;
  const recentCutoff = Date.now() - 7 * 86400 * 1000;
  const newRegistrations = data.profiles.filter((p) => {
    const ts = p.createdAt as { toMillis?: () => number } | undefined;
    return ts?.toMillis ? ts.toMillis() >= recentCutoff : true;
  }).length;
  const usersByCountry = data.profiles.reduce<Record<string, number>>((acc, p) => {
    acc[p.country] = (acc[p.country] || 0) + 1;
    return acc;
  }, {});

  const approvedConversions = data.conversions.filter((c) => c.status === 'approved');
  const pendingConversions = data.conversions.filter((c) => c.status === 'pending');
  const rejectedConversions = data.conversions.filter((c) => c.status === 'rejected' || c.status === 'reversed');

  const totalAdvertiserRevenue = approvedConversions.reduce((s, c) => s + c.grossUsdCents, 0);
  const totalUserRewards = approvedConversions.reduce((s, c) => s + c.userRewardUsdCents, 0);
  const platformGrossMargin = totalAdvertiserRevenue - totalUserRewards;

  const totalWithdrawalsPaid = data.withdrawals
    .filter((w) => w.status === 'paid')
    .reduce((s, w) => s + w.amountUsdCents, 0);
  const pendingWithdrawalRequests = data.withdrawals.filter(
    (w) => w.status === 'pending' || w.status === 'under_review' || w.status === 'approved' || w.status === 'processing'
  );
  const openFraudAlerts = data.fraudFlags.filter((f) => f.status === 'open').length;

  const exportCsvReport = () => {
    const rows = [
      ['tx_id', 'reference', 'user_id', 'type', 'amount_usd', 'status', 'source'].join(','),
      ...data.transactions.map((t) =>
        [
          t.id,
          t.reference,
          t.userId,
          t.txType,
          (t.amountUsdCents / 100).toFixed(2),
          t.status,
          `"${t.source.replace(/"/g, '""')}"`,
        ].join(',')
      ),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `earnflow-financial-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onExitAdmin}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to User Mini App
          </button>
          <h1 className="text-xl font-bold text-slate-900">EarnFlow Operations & Admin Console</h1>
          <p className="text-xs text-slate-500">
            Role-based controls · Every privileged action is recorded in the immutable audit log
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!firestoreLimited && data.adNetworks.length === 0 && (
            <button
              type="button"
              onClick={async () => {
                await adminBootstrapDefaults();
                setFeedback('Initialized platform config, ad networks, country rules, and withdrawal methods.');
                await refresh();
              }}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
            >
              Initialize Platform Catalog
            </button>
          )}
          <button
            type="button"
            onClick={refresh}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          {onLockAdmin && (
            <button
              type="button"
              onClick={onLockAdmin}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              Lock Console
            </button>
          )}
        </div>
      </div>

      {firestoreLimited && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
          Admin Password session active. Server-side Revenue &amp; 50/50 Ledger (Module 16) and AdsGram Bot Rewards (Module 15) are unlocked. To also manage global Firestore user collections (Modules 1–14), sign in with your Google admin email <code className="font-mono font-semibold">onwuchiegbe@gmail.com</code>.
        </div>
      )}

      {feedback && (
        <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}

      {/* Layout: Sidebar + Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-3 bg-white border border-slate-200 rounded-2xl p-2 flex lg:flex-col gap-1 overflow-x-auto">
          {MODULE_LABELS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setModule(item.id)}
              className={`px-3.5 py-2.5 rounded-xl text-left text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                module === item.id
                  ? 'bg-[#0A1628] text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </aside>

        <div className="lg:col-span-9 space-y-6">
          {module === 'overview' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {[
                  { label: 'Total Users', value: String(totalUsers) },
                  { label: 'Active Users', value: String(activeUsers) },
                  { label: 'New Registrations (7d)', value: String(newRegistrations) },
                  { label: 'Advertiser Revenue', value: formatUsdCents(totalAdvertiserRevenue) },
                  { label: 'Total User Rewards', value: formatUsdCents(totalUserRewards) },
                  { label: 'Platform Gross Margin', value: formatUsdCents(platformGrossMargin) },
                  { label: 'Pending Conversions', value: String(pendingConversions.length) },
                  { label: 'Approved Conversions', value: String(approvedConversions.length) },
                  { label: 'Rejected / Reversed', value: String(rejectedConversions.length) },
                  { label: 'Paid Withdrawals', value: formatUsdCents(totalWithdrawalsPaid) },
                  { label: 'Pending Withdrawals', value: String(pendingWithdrawalRequests.length) },
                  { label: 'Open Fraud Alerts', value: String(openFraudAlerts) },
                ].map((kpi) => (
                  <div key={kpi.label} className="bg-white border border-slate-200 rounded-2xl p-4">
                    <p className="text-xs text-slate-500">{kpi.label}</p>
                    <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                      {kpi.value}
                    </p>
                  </div>
                ))}
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-5">
                <h2 className="text-sm font-semibold text-slate-900 mb-3">Users by Country</h2>
                {Object.keys(usersByCountry).length === 0 ? (
                  <p className="text-xs text-slate-500">No registered users yet.</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {Object.entries(usersByCountry).map(([code, count]) => (
                      <div key={code} className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800">{code}</span>
                        <span className="font-mono tabular-nums text-slate-600">{count}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {module === 'users' && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">User Management ({data.profiles.length})</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-6 font-medium">User / UID</th>
                      <th className="py-3 px-4 font-medium">Country</th>
                      <th className="py-3 px-4 font-medium">Verification</th>
                      <th className="py-3 px-4 font-medium">Status</th>
                      <th className="py-3 px-6 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.profiles.map((u) => (
                      <tr key={u.uid}>
                        <td className="py-3 px-6">
                          <p className="font-semibold text-slate-900">{u.firstName}</p>
                          <p className="font-mono text-slate-500">{u.uid.slice(0, 14)}</p>
                        </td>
                        <td className="py-3 px-4">{u.country}</td>
                        <td className="py-3 px-4">{u.verificationStatus}</td>
                        <td className="py-3 px-4 font-medium capitalize">{u.accountStatus}</td>
                        <td className="py-3 px-6 text-right space-x-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await adminUpdateUserStatus(u.uid, u.accountStatus === 'active' ? 'suspended' : 'active');
                              await refresh();
                            }}
                            className="text-blue-600 hover:underline font-medium"
                          >
                            {u.accountStatus === 'active' ? 'Suspend' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await adminUpdateUserStatus(u.uid, 'flagged');
                              await refresh();
                            }}
                            className="text-amber-700 hover:underline font-medium"
                          >
                            Flag
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {module === 'campaigns' && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">Campaign & Sponsored Task Moderation</h2>
              </div>
              {data.campaigns.length === 0 ? (
                <p className="p-6 text-xs text-slate-500">
                  No custom or sponsored campaigns submitted yet. Adapter campaigns load dynamically from Adsun & Sandbox CPA adapters.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.campaigns.map((c) => (
                    <div key={c.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{c.title}</p>
                        <p className="text-xs text-slate-500">
                          {c.category} · {c.eligibleCountries.join(', ')} · Reward {formatUsdCents(c.userRewardUsdCents)} · Status: {c.status}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await adminUpdateCampaignStatus(c.id, 'active');
                            await refresh();
                          }}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await adminUpdateCampaignStatus(c.id, 'paused');
                            await refresh();
                          }}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium"
                        >
                          Pause
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await adminUpdateCampaignStatus(c.id, 'rejected');
                            await refresh();
                          }}
                          className="px-3 py-1.5 rounded-lg text-red-600 border border-red-200 text-xs font-medium"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {module === 'networks' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">Advertising Network Adapters</h2>
              {data.adNetworks.length === 0 ? (
                <p className="text-xs text-slate-500">Click "Initialize Platform Catalog" above to save adapter configuration records.</p>
              ) : (
                <div className="space-y-3">
                  {data.adNetworks.map((net) => (
                    <div key={net.id} className="p-4 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{net.name}</p>
                        <p className="text-xs text-slate-500">
                          Status: {net.status} · Daily Cap: {net.dailyUserCap}/user · Cash Incentivized: {net.supportsIncentivizedCash ? 'Approved' : 'Restricted'}
                        </p>
                        {net.notes && <p className="text-xs text-slate-600 mt-1">{net.notes}</p>}
                      </div>
                      <select
                        value={net.status}
                        onChange={async (e) => {
                          await adminUpdateAdNetwork({
                            ...net,
                            status: e.target.value as AdNetwork['status'],
                          });
                          await refresh();
                        }}
                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                      >
                        <option value="active">Active (Live)</option>
                        <option value="sandbox">Sandbox Mode</option>
                        <option value="pending_verification">Pending Verification</option>
                        <option value="disabled">Disabled</option>
                      </select>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {module === 'conversions' && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">CPA & Ad Conversion Approvals</h2>
              </div>
              {data.conversions.length === 0 ? (
                <p className="p-6 text-xs text-slate-500">No conversions recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.conversions.map((c) => (
                    <div key={c.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-0.5">
                        <p className="text-sm font-semibold text-slate-900">
                          {c.campaignId} · <span className="font-mono text-xs">{c.clickReference}</span>
                        </p>
                        <p className="text-xs text-slate-500">
                          User: {c.userId.slice(0, 12)} · Gross: {formatUsdCents(c.grossUsdCents)} · User Share: {formatUsdCents(c.userRewardUsdCents)} · Status: {c.status}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {c.status === 'pending' && (
                          <>
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={async () => {
                                setBusyId(c.id);
                                await adminDecideConversion(c, 'approved', {
                                  commissionPct: data.platformConfig.referralCommissionPct,
                                });
                                setBusyId(null);
                                await refresh();
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={async () => {
                                setBusyId(c.id);
                                await adminDecideConversion(c, 'rejected', {
                                  commissionPct: data.platformConfig.referralCommissionPct,
                                });
                                setBusyId(null);
                                await refresh();
                              }}
                              className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 text-xs font-medium inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </>
                        )}
                        {c.status === 'approved' && (
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={async () => {
                              setBusyId(c.id);
                              await adminDecideConversion(c, 'reversed', {
                                commissionPct: data.platformConfig.referralCommissionPct,
                              });
                              setBusyId(null);
                              await refresh();
                            }}
                            className="px-3 py-1.5 rounded-lg border border-amber-200 text-amber-700 text-xs font-medium inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Reverse
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {module === 'ledger' && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">Immutable Wallet & Ledger Monitor</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-6">Reference / Source</th>
                      <th className="py-3 px-4">User</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-6 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.transactions.map((t) => (
                      <tr key={t.id}>
                        <td className="py-3 px-6">
                          <p className="font-medium text-slate-900">{t.source}</p>
                          <p className="font-mono text-slate-400">{t.idempotencyKey}</p>
                        </td>
                        <td className="py-3 px-4 font-mono">{t.userId.slice(0, 10)}</td>
                        <td className="py-3 px-4 font-mono">{t.txType}</td>
                        <td className="py-3 px-4 capitalize">{t.status}</td>
                        <td className="py-3 px-6 text-right font-mono tabular-nums font-semibold">
                          {formatUsdCents(t.amountUsdCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {module === 'withdrawals' && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">Withdrawal Approvals & Settlement</h2>
              </div>
              {data.withdrawals.length === 0 ? (
                <p className="p-6 text-xs text-slate-500">No withdrawal requests submitted yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.withdrawals.map((w) => (
                    <div key={w.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-slate-900">
                          {formatUsdCents(w.amountUsdCents)} · {w.methodName}
                        </p>
                        <p className="text-xs text-slate-600">
                          Details: {w.payoutDetails} · Country: {w.country} · Status: <span className="font-semibold">{w.status}</span>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {w.status === 'pending' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await adminUpdateWithdrawalStatus(w, 'under_review');
                              await refresh();
                            }}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium"
                          >
                            Under Review
                          </button>
                        )}
                        {(w.status === 'pending' || w.status === 'under_review') && (
                          <button
                            type="button"
                            onClick={async () => {
                              await adminUpdateWithdrawalStatus(w, 'approved');
                              await refresh();
                            }}
                            className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium"
                          >
                            Approve
                          </button>
                        )}
                        {(w.status === 'approved' || w.status === 'processing') && (
                          <button
                            type="button"
                            onClick={async () => {
                              await adminUpdateWithdrawalStatus(w, 'paid', {
                                providerReference: `SETTLED_${Date.now()}`,
                              });
                              await refresh();
                            }}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                          >
                            Confirm Paid
                          </button>
                        )}
                        {(w.status === 'pending' || w.status === 'under_review' || w.status === 'approved' || w.status === 'processing') && (
                          <button
                            type="button"
                            onClick={async () => {
                              await adminUpdateWithdrawalStatus(w, 'failed', {
                                adminNote: 'Payout rejected or failed; funds returned to available balance.',
                              });
                              await refresh();
                            }}
                            className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 text-xs font-medium"
                          >
                            Fail & Release
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {module === 'referrals' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Referral Attribution Monitor ({data.referrals.length})</h2>
              {data.referrals.length === 0 ? (
                <p className="text-xs text-slate-500">No referral records yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {data.referrals.map((r) => (
                    <div key={r.id} className="py-3 flex items-center justify-between">
                      <span>
                        Referrer {r.referrerUid.slice(0, 10)} → Referred {r.referredUid.slice(0, 10)} ({r.commissionRatePct}%)
                      </span>
                      <span className="font-mono tabular-nums font-semibold">
                        {r.qualified ? 'Qualified' : 'Unqualified'} · {formatUsdCents(r.totalEarnedUsdCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {module === 'countries' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Country Restrictions & Display Currencies</h2>
              <div className="divide-y divide-slate-100 text-xs">
                {data.countryRules.map((c) => (
                  <div key={c.code} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <span className="font-semibold text-slate-900">{c.name} ({c.code})</span>
                      <span className="text-slate-500 ml-2 font-mono">1 USD = {c.exchangeRateFromUsd} {c.displayCurrency}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await adminUpdateCountryRule({ ...c, eligible: !c.eligible });
                        await refresh();
                      }}
                      className={`px-3 py-1.5 rounded-lg font-medium ${
                        c.eligible ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {c.eligible ? 'Eligible' : 'Restricted'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {module === 'fraud' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
              <h2 className="text-sm font-semibold text-slate-900">Fraud Detection & Risk Flags</h2>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newFraudUser.trim() || !newFraudReason.trim()) return;
                  await adminCreateFraudFlag({
                    userId: newFraudUser.trim(),
                    reason: newFraudReason.trim(),
                    severity: 'high',
                  });
                  setNewFraudUser('');
                  setNewFraudReason('');
                  await refresh();
                }}
                className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                <input
                  required
                  value={newFraudUser}
                  onChange={(e) => setNewFraudUser(e.target.value)}
                  placeholder="User UID"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <input
                  required
                  value={newFraudReason}
                  onChange={(e) => setNewFraudReason(e.target.value)}
                  placeholder="Risk reason (e.g. Duplicate device)"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#0A1628] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Create Fraud Flag
                </button>
              </form>

              <div className="divide-y divide-slate-100 text-xs">
                {data.fraudFlags.map((f) => (
                  <div key={f.id} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="font-semibold text-slate-900">
                        User {f.userId} · Severity: {f.severity}
                      </p>
                      <p className="text-slate-600">{f.reason}</p>
                    </div>
                    {f.status === 'open' ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await adminResolveFraudFlag(f.id, 'resolved');
                          await refresh();
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 font-medium"
                      >
                        Resolve
                      </button>
                    ) : (
                      <span className="text-slate-500 capitalize">{f.status}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {module === 'reports' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Financial Reconciliation Report</h2>
                  <p className="text-xs text-slate-500">Advertiser gross revenue vs user rewards & net platform margin</p>
                </div>
                <button
                  type="button"
                  onClick={exportCsvReport}
                  className="px-4 py-2 rounded-xl bg-[#0A1628] text-white text-xs font-semibold inline-flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Ledger CSV
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-xs text-slate-500">Gross Advertiser Revenue</p>
                  <p className="mt-1 text-xl font-bold font-mono tabular-nums">{formatUsdCents(totalAdvertiserRevenue)}</p>
                </div>
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-xs text-slate-500">Approved User Payouts</p>
                  <p className="mt-1 text-xl font-bold font-mono tabular-nums">{formatUsdCents(totalUserRewards)}</p>
                </div>
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-xs text-emerald-800">Platform Gross Margin</p>
                  <p className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-900">{formatUsdCents(platformGrossMargin)}</p>
                </div>
              </div>
            </div>
          )}

          {module === 'tickets' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">Support Tickets ({data.tickets.length})</h2>
              {data.tickets.map((t) => (
                <div key={t.id} className="p-4 rounded-xl border border-slate-200 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">{t.subject}</span>
                    <span className="capitalize text-slate-500">{t.status}</span>
                  </div>
                  <p className="text-slate-600">{t.message}</p>
                  <div className="flex gap-2 pt-1">
                    <input
                      value={ticketReplies[t.id] ?? t.adminReply ?? ''}
                      onChange={(e) => setTicketReplies({ ...ticketReplies, [t.id]: e.target.value })}
                      placeholder="Write support response..."
                      className="flex-1 px-3 py-2 rounded-lg border border-slate-200"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        await adminReplySupportTicket(t.id, 'resolved', ticketReplies[t.id] || 'Resolved by support.');
                        await refresh();
                      }}
                      className="px-3 py-2 rounded-lg bg-blue-600 text-white font-medium"
                    >
                      Reply & Resolve
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {module === 'roles' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">Admin Role Management</h2>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newAdminUid.trim() || !newAdminEmail.trim()) return;
                  await adminAssignRole(newAdminUid.trim(), newAdminEmail.trim(), newAdminRole);
                  setNewAdminUid('');
                  setNewAdminEmail('');
                  await refresh();
                }}
                className="grid grid-cols-1 sm:grid-cols-4 gap-2"
              >
                <input
                  required
                  value={newAdminUid}
                  onChange={(e) => setNewAdminUid(e.target.value)}
                  placeholder="Firebase UID"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <input
                  required
                  type="email"
                  value={newAdminEmail}
                  onChange={(e) => setNewAdminEmail(e.target.value)}
                  placeholder="Admin Email"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
                <select
                  value={newAdminRole}
                  onChange={(e) => setNewAdminRole(e.target.value as AdminRole)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="super_admin">Super Admin</option>
                  <option value="finance_admin">Finance Admin</option>
                  <option value="fraud_analyst">Fraud Analyst</option>
                  <option value="moderator">Moderator</option>
                </select>
                <button type="submit" className="px-4 py-2 rounded-xl bg-[#0A1628] text-white text-xs font-semibold">
                  Assign Role
                </button>
              </form>
              <div className="divide-y divide-slate-100 text-xs">
                {data.admins.map((a) => (
                  <div key={a.uid} className="py-2.5 flex justify-between">
                    <span>{a.email} ({a.uid.slice(0, 10)})</span>
                    <span className="font-mono font-semibold">{a.role}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {module === 'audit' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Immutable Admin Audit Logs</h2>
              <div className="divide-y divide-slate-100 text-xs">
                {data.auditLogs.map((log) => (
                  <div key={log.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-slate-900">{log.action}</p>
                      <p className="text-slate-600">{log.summary}</p>
                    </div>
                    <div className="text-slate-500 text-right shrink-0">
                      <p>{log.adminEmail}</p>
                      <p>{formatTimestamp(log.createdAt)}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {module === 'config' && (
            <div className="space-y-6">
              {!firestoreLimited && (
                <PlatformConfigEditor
                  initialConfig={data.platformConfig}
                  onSave={async (cfg) => {
                    await adminSavePlatformConfig(cfg);
                    setFeedback('Platform configuration saved and logged.');
                    await refresh();
                  }}
                />
              )}
              <TelegramBotPanel adminSessionToken={adminSessionToken} />
              <SupabaseSyncPanel adminSessionToken={adminSessionToken} />
            </div>
          )}

          {module === 'adsgram' && <AdsGramAdminPanel adminSessionToken={adminSessionToken} />}

          {module === 'revenue' && <RevenueAdminPanel adminSessionToken={adminSessionToken} />}
        </div>
      </div>
    </div>
  );
}

function PlatformConfigEditor({
  initialConfig,
  onSave,
}: {
  initialConfig: PlatformConfig;
  onSave: (cfg: PlatformConfig) => Promise<void>;
}) {
  const [minUsd, setMinUsd] = useState((initialConfig.minWithdrawalUsdCents / 100).toFixed(2));
  const [refPct, setRefPct] = useState(String(initialConfig.referralCommissionPct));
  const [refDays, setRefDays] = useState(String(initialConfig.referralWindowDays));
  const [sharePct, setSharePct] = useState(String(initialConfig.userRevenueSharePct));
  const [manualMode, setManualMode] = useState(initialConfig.manualPayoutMode);
  const [saving, setSaving] = useState(false);

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
          await onSave({
            id: 'global',
            minWithdrawalUsdCents: Math.max(100, Math.round(Number(minUsd) * 100)),
            referralCommissionPct: Number(refPct),
            referralWindowDays: Number(refDays),
            userRevenueSharePct: Number(sharePct),
            manualPayoutMode: manualMode,
          });
        } finally {
          setSaving(false);
        }
      }}
      className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4"
    >
      <h2 className="text-sm font-semibold text-slate-900">Global Platform Configuration</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
        <div>
          <label className="block font-medium text-slate-700 mb-1">Minimum Withdrawal (USD)</label>
          <input
            type="number"
            step="0.50"
            min="1"
            value={minUsd}
            onChange={(e) => setMinUsd(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-mono"
          />
        </div>
        <div>
          <label className="block font-medium text-slate-700 mb-1">Referral Net Commission (%)</label>
          <input
            type="number"
            min="0"
            max="50"
            value={refPct}
            onChange={(e) => setRefPct(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-mono"
          />
        </div>
        <div>
          <label className="block font-medium text-slate-700 mb-1">Referral Window (Days)</label>
          <input
            type="number"
            min="1"
            max="365"
            value={refDays}
            onChange={(e) => setRefDays(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-mono"
          />
        </div>
        <div>
          <label className="block font-medium text-slate-700 mb-1">User Revenue Share (%)</label>
          <input
            type="number"
            min="10"
            max="95"
            value={sharePct}
            onChange={(e) => setSharePct(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-slate-200 font-mono"
          />
        </div>
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          checked={manualMode}
          onChange={(e) => setManualMode(e.target.checked)}
          className="w-4 h-4 rounded border-slate-300 text-blue-600"
        />
        <span>Enable Manual Operations Payout Mode for launch</span>
      </label>

      <button
        type="submit"
        disabled={saving}
        className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
      >
        {saving ? 'Saving Configuration...' : 'Save Configuration'}
      </button>
    </form>
  );
}

interface SupabaseTableCheckView {
  table: string;
  migration: '001' | '002' | '003' | '004';
  exists: boolean;
  count: number;
}

interface SupabaseStatusView {
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  projectOrigin: string | null;
  readyCount: number;
  totalCount: number;
  tables: SupabaseTableCheckView[];
}

interface SupabaseSyncedCountsView {
  revenueConfig: number;
  revenueAccounts: number;
  revenueEntries: number;
  revenueWithdrawals: number;
  revenueAdjustments: number;
  botUsers: number;
  adsgramSessions: number;
  adsgramTransactions: number;
  adsgramConfig: number;
}

function SupabaseSyncPanel({ adminSessionToken }: { adminSessionToken?: string | null }) {
  const [status, setStatus] = useState<SupabaseStatusView | null>(null);
  const [syncedCounts, setSyncedCounts] = useState<SupabaseSyncedCountsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const authHeaders = async () => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return null;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (adminSessionToken) headers['X-Admin-Session'] = adminSessionToken;
    return headers;
  };

  const fetchStatus = async () => {
    try {
      const headers = await authHeaders();
      if (!headers) return;
      const res = await fetch('/api/admin/supabase/status', { headers });
      if (res.ok) {
        setStatus(await res.json());
      }
    } catch {
      // Ignore transient check failure
    }
  };

  useEffect(() => {
    void fetchStatus();
  }, [adminSessionToken]);

  const handleVerifyTables = async () => {
    setVerifying(true);
    setMessage(null);
    try {
      const headers = await authHeaders();
      if (!headers) return;
      const res = await fetch('/api/admin/supabase/verify', { method: 'POST', headers });
      const json: SupabaseStatusView & { error?: string } = await res.json();
      if (!res.ok) {
        setMessage(json.error || 'Unable to verify Supabase tables.');
        return;
      }
      setStatus(json);
      if (!json.configured) {
        setMessage(
          'Supabase environment variables (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) are not set in Settings -> Secrets yet.'
        );
      } else if (!json.connected) {
        setMessage(
          'Could not authenticate against Supabase. Double-check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Settings -> Secrets.'
        );
      } else if (json.schemaReady) {
        setMessage(`Verified all ${json.readyCount}/${json.totalCount} Supabase tables are live and accessible.`);
      } else {
        setMessage(
          `Found ${json.readyCount}/${json.totalCount} tables. Paste the SQL schema into your Supabase SQL Editor and run it, then click Verify Tables again.`
        );
      }
    } catch {
      setMessage('Network error verifying Supabase tables.');
    } finally {
      setVerifying(false);
    }
  };

  const handleSyncNow = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const headers = await authHeaders();
      if (!headers) return;
      const res = await fetch('/api/admin/supabase/sync', { method: 'POST', headers });
      const json = await res.json();
      if (json.syncedCounts) {
        setSyncedCounts(json.syncedCounts);
      }
      setMessage(json.message || json.error || 'Sync completed.');
      await fetchStatus();
    } catch {
      setMessage('Network error communicating with Supabase sync endpoint.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadMigrations = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const headers = await authHeaders();
      if (!headers) return;
      const res = await fetch('/api/admin/supabase/migrations', { headers });
      const json = await res.json();
      if (!res.ok || !json.sql) {
        setMessage(json.error || 'Unable to load SQL migrations.');
        return;
      }
      const blob = new Blob([json.sql], { type: 'text/sql;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'earnflow-supabase-migrations.sql';
      a.click();
      URL.revokeObjectURL(url);
      setMessage('Downloaded combined SQL migration file. Run it in your Supabase SQL Editor.');
    } catch {
      setMessage('Failed to download Supabase SQL migrations.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyMigrations = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const headers = await authHeaders();
      if (!headers) return;
      const res = await fetch('/api/admin/supabase/migrations', { headers });
      const json = await res.json();
      if (!res.ok || !json.sql) {
        setMessage(json.error || 'Unable to load SQL migrations.');
        return;
      }
      await navigator.clipboard.writeText(json.sql);
      setMessage('Copied full SQL schema (001-004) to clipboard. Paste and run it in your Supabase SQL Editor.');
    } catch {
      setMessage('Clipboard unavailable in preview iframe — use Download SQL Schema instead.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Database className="w-4 h-4 text-emerald-600 shrink-0" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Supabase PostgreSQL Integration
            </h2>
            <p className="text-xs text-slate-500">
              {status?.configured
                ? status.schemaReady
                  ? `Connected & all ${status.readyCount}/${status.totalCount} tables verified (${status.projectOrigin})`
                  : status.connected
                    ? `Connected (${status.projectOrigin}) — ${status.readyCount}/${status.totalCount} tables ready; run SQL schema in Supabase SQL Editor`
                    : `Credentials detected (${status.projectOrigin}) — click Verify Tables to test connection`
                : 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Settings -> Secrets to verify tables and sync live data'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || verifying}
            onClick={handleCopyMigrations}
            className="min-h-[38px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy SQL Schema
          </button>
          <button
            type="button"
            disabled={busy || verifying}
            onClick={handleDownloadMigrations}
            className="min-h-[38px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            Download SQL Schema
          </button>
          <button
            type="button"
            disabled={busy || verifying}
            onClick={handleVerifyTables}
            className="min-h-[38px] px-3.5 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold text-emerald-800 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <CheckCircle2 className={`w-3.5 h-3.5 ${verifying ? 'animate-pulse' : ''}`} />
            {verifying ? 'Verifying...' : 'Verify Tables'}
          </button>
          <button
            type="button"
            disabled={busy || verifying}
            onClick={handleSyncNow}
            className="min-h-[38px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Sync to Supabase
          </button>
        </div>
      </div>

      {message && (
        <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
          {message}
        </p>
      )}

      {syncedCounts && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
            <span className="text-slate-500 block">Revenue Accounts</span>
            <span className="font-mono font-semibold text-slate-900">{syncedCounts.revenueAccounts}</span>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
            <span className="text-slate-500 block">Revenue Ledger</span>
            <span className="font-mono font-semibold text-slate-900">{syncedCounts.revenueEntries}</span>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
            <span className="text-slate-500 block">Withdrawals</span>
            <span className="font-mono font-semibold text-slate-900">{syncedCounts.revenueWithdrawals}</span>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
            <span className="text-slate-500 block">Bot Users &amp; Ads</span>
            <span className="font-mono font-semibold text-slate-900">
              {syncedCounts.botUsers} / {syncedCounts.adsgramSessions}
            </span>
          </div>
        </div>
      )}

      {status?.configured && status.tables.length > 0 && (
        <div className="border-t border-slate-100 pt-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Live Table Verification ({status.readyCount}/{status.totalCount})
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
            {status.tables.map((t) => (
              <div
                key={t.table}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-[11px]"
              >
                <span className="inline-flex items-center gap-1.5 font-mono text-slate-800 truncate">
                  {t.exists ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                  )}
                  <span className="truncate">{t.table}</span>
                </span>
                <span className="font-mono text-slate-500 shrink-0">
                  {t.exists ? `${t.count} rows` : `missing (${t.migration})`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface TelegramBotStatusView {
  configured: boolean;
  mode: 'unconfigured' | 'polling' | 'webhook';
  botUsername: string;
  liveAppUrl: string;
  menuButtonType: string | null;
  menuButtonText: string | null;
  menuButtonUrl: string | null;
  webhookUrl: string | null;
  pendingUpdateCount?: number;
  lastError: string | null;
}

function TelegramBotPanel({ adminSessionToken }: { adminSessionToken?: string | null }) {
  const [status, setStatus] = useState<TelegramBotStatusView | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const authHeaders = async (withJson = false) => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return null;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (withJson) headers['Content-Type'] = 'application/json';
    if (adminSessionToken) headers['X-Admin-Session'] = adminSessionToken;
    return headers;
  };

  const fetchStatus = async () => {
    try {
      const headers = await authHeaders();
      if (!headers) return;
      const res = await fetch('/api/telegram/bot-status', { headers });
      if (res.ok) {
        const json: TelegramBotStatusView = await res.json();
        setStatus(json);
        if (!customUrl) {
          setCustomUrl(json.menuButtonUrl || json.liveAppUrl || '');
        }
      }
    } catch {
      // Ignore transient status fetch error
    }
  };

  useEffect(() => {
    void fetchStatus();
  }, [adminSessionToken]);

  const liveUrl =
    customUrl.trim() || status?.liveAppUrl || (typeof window !== 'undefined' ? window.location.origin : '');
  const isPrivateDevPreview = liveUrl.includes('ais-dev-');

  const handleCopyUrl = async () => {
    if (!liveUrl) return;
    try {
      await navigator.clipboard.writeText(liveUrl);
      setMessage(`Copied Mini App URL: ${liveUrl}`);
    } catch {
      setMessage(`Mini App URL: ${liveUrl}`);
    }
  };

  const runBotAction = async (
    action: 'register_menu_button' | 'enable_webhook' | 'enable_polling'
  ) => {
    setBusy(true);
    setMessage(null);
    try {
      const headers = await authHeaders(true);
      if (!headers) return;
      const res = await fetch('/api/telegram/configure-bot', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, menuAppUrl: customUrl.trim() || undefined }),
      });
      const json = await res.json();
      setMessage(json.message || json.error || 'Telegram configuration updated.');
      await fetchStatus();
    } catch {
      setMessage('Network error communicating with Telegram bot endpoint.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Bot className="w-4 h-4 text-blue-600 shrink-0" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Telegram Bot &amp; Mini App Registration
            </h2>
            <p className="text-xs text-slate-500">
              {status?.configured
                ? `Connected @${status.botUsername} (${status.mode} mode)`
                : 'Add TELEGRAM_BOT_TOKEN in Settings -> Secrets to activate your live Telegram bot'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!liveUrl}
            onClick={handleCopyUrl}
            className="min-h-[38px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy Mini App URL
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runBotAction('register_menu_button')}
            className="min-h-[38px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <Send className="w-3.5 h-3.5" />
            Register Menu Button
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void fetchStatus()}
            className="min-h-[38px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-slate-700">
          Public Mini App URL (your custom domain e.g. https://yourdomain.com or published https://ais-pre-... URL)
        </label>
        <input
          type="url"
          value={customUrl}
          onChange={(e) => setCustomUrl(e.target.value)}
          placeholder="https://yourdomain.com"
          className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs text-slate-900"
        />
      </div>

      {isPrivateDevPreview && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5">
          <strong>Heads up:</strong> <span className="font-mono">ais-dev-...</span> URLs require your private AI Studio developer login and show Not Found inside Telegram. After publishing or pointing your custom domain (with HTTPS), paste your public domain URL above and click <strong>Register Menu Button</strong> (and update <span className="font-mono">@BotFather</span>).
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <span className="text-[11px] text-slate-500 block">Selected Mini App URL</span>
          <span className="font-mono text-slate-900 break-all">{liveUrl}</span>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <span className="text-[11px] text-slate-500 block">Telegram Menu Button</span>
          <span className="font-mono text-slate-900 break-all">
            {status?.menuButtonUrl
              ? `${status.menuButtonText || 'Open EarnFlow'} -> ${status.menuButtonUrl}`
              : 'Not registered yet'}
          </span>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <span className="text-[11px] text-slate-500 block">Update Delivery</span>
          <span className="font-mono text-slate-900 break-all">
            {status?.mode === 'webhook' && status.webhookUrl
              ? `Webhook (${status.webhookUrl})`
              : status?.mode === 'polling'
                ? 'Automatic Polling (Active)'
                : 'Waiting for TELEGRAM_BOT_TOKEN'}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <p className="text-slate-600">
          In <span className="font-mono">@BotFather</span>, run <span className="font-mono">/setmenubutton</span> or <span className="font-mono">/newapp</span> with your published URL, or click <strong>Register Menu Button</strong> above.
        </p>
        {status?.configured && (
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void runBotAction('enable_polling')}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 disabled:opacity-60"
            >
              Use Polling Mode
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runBotAction('enable_webhook')}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 disabled:opacity-60"
            >
              Use Webhook Mode
            </button>
          </div>
        )}
      </div>

      {status?.lastError && (
        <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
          Telegram diagnostic: {status.lastError}
        </p>
      )}

      {message && (
        <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
          {message}
        </p>
      )}
    </div>
  );
}
