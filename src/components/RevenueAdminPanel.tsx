import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  RefreshCw,
  RotateCcw,
  Search,
  Sliders,
  XCircle,
  AlertTriangle,
  Plus,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { formatUsdCents } from '../lib/currency';

type AdPlatform = 'adsgram' | 'adsun';
type RevenueTxStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'APPROVED'
  | 'SETTLED'
  | 'REJECTED'
  | 'REVERSED';

interface PlatformMetrics {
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

interface LedgerEntry {
  transactionId: string;
  platform: AdPlatform;
  telegramUserId: string;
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

interface RevenueWithdrawalRecord {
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

interface RevenueAdjustmentRecord {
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

interface AdminRevenueSummary {
  config: {
    userSharePct: number;
    platformSharePct: number;
    minWithdrawalUsdCents: number;
    updatedAt: string;
  };
  platforms: {
    adsgram: PlatformMetrics;
    adsun: PlatformMetrics;
  };
  totals: {
    combinedApprovedNetRevenueUsdCents: number;
    combinedPendingEstimatedUsdCents: number;
    combinedSettledRevenueUsdCents: number;
    totalUserRewardAllocationUsdCents: number;
    totalEarnflowAllocationUsdCents: number;
    totalUserWithdrawalsPaidUsdCents: number;
    totalRejectedAndReversedUsdCents: number;
  };
  ledger: LedgerEntry[];
  withdrawals: RevenueWithdrawalRecord[];
  adjustments: RevenueAdjustmentRecord[];
}

export function RevenueAdminPanel({ adminSessionToken }: { adminSessionToken?: string | null }) {
  const [summary, setSummary] = useState<AdminRevenueSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [platformFilter, setPlatformFilter] = useState<'all' | AdPlatform>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | RevenueTxStatus>('all');
  const [tgidFilter, setTgidFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Share config form
  const [userShareInput, setUserShareInput] = useState('50');
  const [minWdrUsdInput, setMinWdrUsdInput] = useState('5.00');
  const [savingConfig, setSavingConfig] = useState(false);

  // Approval inline modal
  const [approveTarget, setApproveTarget] = useState<LedgerEntry | null>(null);
  const [grossUsdInput, setGrossUsdInput] = useState('0.10');
  const [feesUsdInput, setFeesUsdInput] = useState('0.00');

  // Reject / Reverse prompt modal
  const [reasonTarget, setReasonTarget] = useState<{
    mode: 'reject' | 'reverse';
    entry: LedgerEntry;
  } | null>(null);
  const [reasonText, setReasonText] = useState('');

  const [busyTxId, setBusyTxId] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        setError('Admin authentication token missing.');
        return;
      }
      const qs = new URLSearchParams();
      if (platformFilter !== 'all') qs.set('platform', platformFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (tgidFilter.trim()) qs.set('tgid', tgidFilter.trim());
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);

      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (adminSessionToken) {
        headers['X-Admin-Session'] = adminSessionToken;
      }

      const res = await fetch(`/api/revenue/admin/summary?${qs.toString()}`, {
        headers,
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Failed to load revenue ledger.');
        return;
      }
      setSummary(json);
      setUserShareInput(String(json.config.userSharePct));
      setMinWdrUsdInput((json.config.minWithdrawalUsdCents / 100).toFixed(2));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading revenue data.');
    } finally {
      setLoading(false);
    }
  }, [platformFilter, statusFilter, tgidFilter, dateFrom, dateTo, adminSessionToken]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const callAdminPost = async (url: string, body: Record<string, unknown>) => {
    const token = await auth.currentUser?.getIdToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token || ''}`,
    };
    if (adminSessionToken) {
      headers['X-Admin-Session'] = adminSessionToken;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.message || json.error || 'Operation failed');
    }
    return json;
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setNotice(null);
    setError(null);
    try {
      const share = Math.max(10, Math.min(90, Math.round(Number(userShareInput) || 50)));
      const minWdrCents = Math.max(100, Math.round((Number(minWdrUsdInput) || 5) * 100));
      await callAdminPost('/api/revenue/admin/config', {
        userSharePct: share,
        minWithdrawalUsdCents: minWdrCents,
      });
      setNotice(`Saved revenue share policy: ${share}% User / ${100 - share}% EarnFlow.`);
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update revenue configuration.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleConfirmApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget) return;
    setBusyTxId(approveTarget.transactionId);
    setError(null);
    setNotice(null);
    try {
      const grossCents = Math.round(Number(grossUsdInput) * 100);
      const feesCents = Math.round(Number(feesUsdInput) * 100);
      const res = await callAdminPost('/api/revenue/admin/approve', {
        transactionId: approveTarget.transactionId,
        grossRevenueUsdCents: grossCents,
        feesAdjustmentsUsdCents: feesCents,
      });
      setNotice(res.message);
      setApproveTarget(null);
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyTxId(null);
    }
  };

  const handleSettle = async (txId: string) => {
    setBusyTxId(txId);
    setError(null);
    try {
      const res = await callAdminPost('/api/revenue/admin/settle', { transactionId: txId });
      setNotice(res.message);
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement failed.');
    } finally {
      setBusyTxId(null);
    }
  };

  const handleConfirmReasonAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reasonTarget) return;
    setBusyTxId(reasonTarget.entry.transactionId);
    setError(null);
    try {
      const url =
        reasonTarget.mode === 'reject'
          ? '/api/revenue/admin/reject'
          : '/api/revenue/admin/reverse';
      const res = await callAdminPost(url, {
        transactionId: reasonTarget.entry.transactionId,
        reason: reasonText.trim() || 'Network compliance adjustment',
      });
      setNotice(res.message);
      setReasonTarget(null);
      setReasonText('');
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyTxId(null);
    }
  };

  const handleCreateVerifiedSample = async (platform: AdPlatform) => {
    setError(null);
    try {
      await callAdminPost('/api/revenue/admin/record-verified-test', {
        platform,
        telegramUserId: tgidFilter.trim() || '842019552',
        estimatedPendingUserCents: platform === 'adsgram' ? 2 : 3,
      });
      setNotice(
        `Recorded VERIFIED ${platform === 'adsgram' ? 'AdsGram' : 'Adsun'} test activity awaiting net revenue approval.`
      );
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create test entry.');
    }
  };

  const exportCsv = () => {
    if (!summary) return;
    const rows = [
      [
        'transaction_id',
        'platform',
        'telegram_user_id',
        'ad_reference_id',
        'gross_usd',
        'fees_usd',
        'net_approved_usd',
        'user_share_usd',
        'earnflow_share_usd',
        'status',
        'approval_timestamp',
        'settlement_timestamp',
      ].join(','),
      ...summary.ledger.map((e) =>
        [
          e.transactionId,
          e.platform,
          e.telegramUserId,
          e.adReferenceId,
          (e.grossRevenueUsdCents / 100).toFixed(2),
          (e.feesAdjustmentsUsdCents / 100).toFixed(2),
          (e.netApprovedRevenueUsdCents / 100).toFixed(2),
          (e.userAllocationUsdCents / 100).toFixed(2),
          (e.earnflowAllocationUsdCents / 100).toFixed(2),
          e.status,
          e.approvalTimestamp || '',
          e.settlementTimestamp || '',
        ].join(',')
      ),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `earnflow-5050-revenue-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const grossPreviewCents = Math.max(0, Math.round((Number(grossUsdInput) || 0) * 100));
  const feesPreviewCents = Math.max(0, Math.round((Number(feesUsdInput) || 0) * 100));
  const netPreviewCents = Math.max(0, grossPreviewCents - feesPreviewCents);
  const pct = summary?.config.userSharePct ?? 50;
  const userPreviewCents = Math.floor((netPreviewCents * pct) / 100);
  const platformPreviewCents = netPreviewCents - userPreviewCents;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Advertising Revenue Management & 50/50 Payment Ledger
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Independent accounting for AdsGram and Adsun · Verified completions remain non-withdrawable until actual net revenue is approved
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleCreateVerifiedSample('adsgram')}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5 text-blue-600" />
            Record Verified AdsGram
          </button>
          <button
            type="button"
            onClick={() => handleCreateVerifiedSample('adsun')}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5 text-emerald-600" />
            Record Verified Adsun
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!summary}
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#0A1628] text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => loadSummary()}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}

      {summary && (
        <>
          {/* Combined Overview KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                label: 'Combined Approved Net',
                value: formatUsdCents(summary.totals.combinedApprovedNetRevenueUsdCents),
                tone: 'text-slate-900',
              },
              {
                label: 'Pending Est. Revenue',
                value: formatUsdCents(summary.totals.combinedPendingEstimatedUsdCents),
                tone: 'text-amber-700',
              },
              {
                label: 'Settled Publisher Rev',
                value: formatUsdCents(summary.totals.combinedSettledRevenueUsdCents),
                tone: 'text-emerald-700',
              },
              {
                label: `User Share (${summary.config.userSharePct}%)`,
                value: formatUsdCents(summary.totals.totalUserRewardAllocationUsdCents),
                tone: 'text-blue-700',
              },
              {
                label: `EarnFlow Share (${summary.config.platformSharePct}%)`,
                value: formatUsdCents(summary.totals.totalEarnflowAllocationUsdCents),
                tone: 'text-slate-900',
              },
              {
                label: 'Paid Withdrawals / Rev.',
                value: `${formatUsdCents(summary.totals.totalUserWithdrawalsPaidUsdCents)} / ${formatUsdCents(
                  summary.totals.totalRejectedAndReversedUsdCents
                )}`,
                tone: 'text-slate-700',
              },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-2xl p-4">
                <p className="text-[11px] text-slate-500">{k.label}</p>
                <p className={`mt-1 text-base font-bold font-mono tabular-nums ${k.tone}`}>
                  {k.value}
                </p>
              </div>
            ))}
          </div>

          {/* Independent AdsGram vs Adsun Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[
              {
                title: 'AdsGram Independent Ledger',
                subtitle: 'Telegram Bot Ad Blocks · Independent network accounting',
                metrics: summary.platforms.adsgram,
                accent: 'border-blue-200',
              },
              {
                title: 'Adsun Independent Ledger',
                subtitle: 'Mini App Opt-In Placements · Independent network accounting',
                metrics: summary.platforms.adsun,
                accent: 'border-emerald-200',
              },
            ].map(({ title, subtitle, metrics, accent }) => (
              <div
                key={metrics.platform}
                className={`bg-white border ${accent} rounded-2xl p-5 space-y-4`}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">{title}</h3>
                    <p className="text-xs text-slate-500">{subtitle}</p>
                  </div>
                  <span className="text-xs font-mono text-slate-600">
                    {metrics.totalRecords} records
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-slate-500 block">Approved Net</span>
                    <span className="font-mono tabular-nums font-bold text-slate-900">
                      {formatUsdCents(metrics.approvedNetRevenueUsdCents)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-slate-500 block">Settled Rev</span>
                    <span className="font-mono tabular-nums font-bold text-emerald-700">
                      {formatUsdCents(metrics.settledNetRevenueUsdCents)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                    <span className="text-blue-700 block">User Allocation</span>
                    <span className="font-mono tabular-nums font-bold text-blue-900">
                      {formatUsdCents(metrics.userRewardAllocationUsdCents)}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                    <span className="text-emerald-800 block">EarnFlow Share</span>
                    <span className="font-mono tabular-nums font-bold text-emerald-900">
                      {formatUsdCents(metrics.earnflowRevenueAllocationUsdCents)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 border-t border-slate-100 pt-3">
                  <span>Pending: {metrics.pendingCount}</span>
                  <span>Verified (Awaiting Approval): {metrics.verifiedUnapprovedCount}</span>
                  <span>Approved: {metrics.approvedCount}</span>
                  <span>Settled: {metrics.settledCount}</span>
                  <span>Rejected: {metrics.rejectedCount}</span>
                  <span>Reversed: {metrics.reversedCount}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Configurable Revenue Sharing Policy (50/50 Default) */}
          <form
            onSubmit={handleSaveConfig}
            className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Sliders className="w-4 h-4 text-blue-600" />
                <span>Revenue Share & Payout Policy Configuration</span>
              </div>
              <p className="text-xs text-slate-500">
                Applies to newly approved net publisher revenue (gross minus fees/invalid-traffic deductions). Default: 50% Users / 50% EarnFlow.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3 text-xs">
              <div>
                <label className="block text-slate-600 font-medium mb-1">User Share (%)</label>
                <input
                  type="number"
                  min={10}
                  max={90}
                  value={userShareInput}
                  onChange={(e) => setUserShareInput(e.target.value)}
                  className="w-24 px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">EarnFlow (%)</label>
                <input
                  readOnly
                  value={Math.max(10, Math.min(90, 100 - (Number(userShareInput) || 50)))}
                  className="w-20 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 font-mono text-slate-600"
                />
              </div>
              <div>
                <label className="block text-slate-600 font-medium mb-1">Min Withdrawal ($)</label>
                <input
                  type="number"
                  step="0.50"
                  min={1}
                  value={minWdrUsdInput}
                  onChange={(e) => setMinWdrUsdInput(e.target.value)}
                  className="w-28 px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={savingConfig}
                className="min-h-[38px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold"
              >
                {savingConfig ? 'Saving...' : 'Save Policy'}
              </button>
            </div>
          </form>

          {/* Auditable Revenue Ledger Filters + Table */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="p-5 border-b border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Auditable Payment & Revenue Ledger ({summary.ledger.length})
                </h3>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={platformFilter}
                    onChange={(e) => setPlatformFilter(e.target.value as 'all' | AdPlatform)}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="all">All Platforms</option>
                    <option value="adsgram">AdsGram Only</option>
                    <option value="adsun">Adsun Only</option>
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as 'all' | RevenueTxStatus)}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="all">All Statuses</option>
                    <option value="PENDING">PENDING</option>
                    <option value="VERIFIED">VERIFIED</option>
                    <option value="APPROVED">APPROVED</option>
                    <option value="SETTLED">SETTLED</option>
                    <option value="REJECTED">REJECTED</option>
                    <option value="REVERSED">REVERSED</option>
                  </select>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      value={tgidFilter}
                      onChange={(e) => setTgidFilter(e.target.value)}
                      placeholder="Telegram User ID"
                      className="pl-8 pr-3 py-2 rounded-xl border border-slate-200 w-40"
                    />
                  </div>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="px-2.5 py-2 rounded-xl border border-slate-200"
                    aria-label="Date from"
                  />
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="px-2.5 py-2 rounded-xl border border-slate-200"
                    aria-label="Date to"
                  />
                </div>
              </div>
            </div>

            {summary.ledger.length === 0 ? (
              <p className="p-8 text-center text-xs text-slate-500">
                No revenue ledger entries match the current filters. Record a verified test event above or trigger an ad completion.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-4 font-medium">Transaction & Ad Ref</th>
                      <th className="py-3 px-3 font-medium">Network</th>
                      <th className="py-3 px-3 font-medium">TG User ID</th>
                      <th className="py-3 px-3 font-medium text-right">Gross</th>
                      <th className="py-3 px-3 font-medium text-right">Fees/Adj</th>
                      <th className="py-3 px-3 font-medium text-right">Net Approved</th>
                      <th className="py-3 px-3 font-medium text-right">User / EarnFlow</th>
                      <th className="py-3 px-3 font-medium">Status & Timestamps</th>
                      <th className="py-3 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary.ledger.map((e) => (
                      <tr key={e.transactionId} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <p className="font-mono font-semibold text-slate-900">
                            {e.transactionId}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            Ad Ref: {e.adReferenceId}
                          </p>
                        </td>
                        <td className="py-3 px-3 font-semibold uppercase">
                          {e.platform === 'adsgram' ? 'AdsGram' : 'Adsun'}
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-700">{e.telegramUserId}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {e.grossRevenueUsdCents > 0
                            ? formatUsdCents(e.grossRevenueUsdCents)
                            : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                          {e.feesAdjustmentsUsdCents > 0
                            ? formatUsdCents(e.feesAdjustmentsUsdCents)
                            : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {e.netApprovedRevenueUsdCents > 0
                            ? formatUsdCents(e.netApprovedRevenueUsdCents)
                            : `Est ${formatUsdCents(e.pendingEstimatedUserUsdCents)}`}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {e.netApprovedRevenueUsdCents > 0 ? (
                            <span>
                              <span className="text-blue-700 font-semibold">
                                {formatUsdCents(e.userAllocationUsdCents)}
                              </span>
                              {' / '}
                              <span className="text-emerald-700 font-semibold">
                                {formatUsdCents(e.earnflowAllocationUsdCents)}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-400">Awaiting Approval</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-mono font-semibold text-slate-800">{e.status}</p>
                          <p className="text-[11px] text-slate-500">
                            {e.settlementTimestamp
                              ? `Settled: ${new Date(e.settlementTimestamp).toLocaleDateString()}`
                              : e.approvalTimestamp
                              ? `Approved: ${new Date(e.approvalTimestamp).toLocaleDateString()}`
                              : e.verifiedAt
                              ? `Verified: ${new Date(e.verifiedAt).toLocaleDateString()}`
                              : `Created: ${new Date(e.createdAt).toLocaleDateString()}`}
                          </p>
                          {e.rejectionOrReversalReason && (
                            <p className="text-[11px] text-red-600 max-w-[180px] truncate">
                              {e.rejectionOrReversalReason}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                          {e.status === 'VERIFIED' && (
                            <button
                              type="button"
                              disabled={busyTxId === e.transactionId}
                              onClick={() => {
                                setApproveTarget(e);
                                setGrossUsdInput('0.10');
                                setFeesUsdInput('0.00');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Approve Net
                            </button>
                          )}
                          {(e.status === 'PENDING' || e.status === 'VERIFIED') && (
                            <button
                              type="button"
                              disabled={busyTxId === e.transactionId}
                              onClick={() => {
                                setReasonTarget({ mode: 'reject', entry: e });
                                setReasonText('');
                              }}
                              className="px-2.5 py-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 font-medium inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3 h-3" />
                              Reject
                            </button>
                          )}
                          {e.status === 'APPROVED' && (
                            <button
                              type="button"
                              disabled={busyTxId === e.transactionId}
                              onClick={() => handleSettle(e.transactionId)}
                              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium"
                            >
                              Mark Settled
                            </button>
                          )}
                          {(e.status === 'APPROVED' || e.status === 'SETTLED') && (
                            <button
                              type="button"
                              disabled={busyTxId === e.transactionId}
                              onClick={() => {
                                setReasonTarget({ mode: 'reverse', entry: e });
                                setReasonText('');
                              }}
                              className="px-2.5 py-1 rounded-lg border border-amber-300 text-amber-800 hover:bg-amber-50 font-medium inline-flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reverse
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Revenue Withdrawal Queue + Documented Reversal Adjustments */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                50/50 Ledger Withdrawals ({summary.withdrawals.length})
              </h3>
              {summary.withdrawals.length === 0 ? (
                <p className="text-xs text-slate-500">No withdrawals submitted against the 50/50 revenue ledger yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {summary.withdrawals.map((w) => (
                    <div key={w.withdrawalId} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-semibold text-slate-900">
                          {formatUsdCents(w.amountUsdCents)} · TG {w.telegramUserId}
                        </p>
                        <p className="text-slate-500">
                          {w.methodName} ({w.country}) · {w.payoutDetails} ·{' '}
                          <span className="font-semibold uppercase">{w.status}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {w.status === 'pending' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await callAdminPost('/api/revenue/admin/withdrawal-decide', {
                                withdrawalId: w.withdrawalId,
                                decision: 'approved',
                              });
                              await loadSummary();
                            }}
                            className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-medium"
                          >
                            Approve
                          </button>
                        )}
                        {(w.status === 'pending' || w.status === 'approved') && (
                          <>
                            <button
                              type="button"
                              onClick={async () => {
                                await callAdminPost('/api/revenue/admin/withdrawal-decide', {
                                  withdrawalId: w.withdrawalId,
                                  decision: 'paid',
                                });
                                await loadSummary();
                              }}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-medium"
                            >
                              Mark Paid
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await callAdminPost('/api/revenue/admin/withdrawal-decide', {
                                  withdrawalId: w.withdrawalId,
                                  decision: 'failed',
                                  note: 'Released back to available balance',
                                });
                                await loadSummary();
                              }}
                              className="px-2.5 py-1 rounded-lg border border-red-200 text-red-600 font-medium"
                            >
                              Fail
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Documented Reversal Adjustments ({summary.adjustments.length})
                </h3>
              </div>
              {summary.adjustments.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No revenue reversals recorded. Already-paid shortfalls are tracked here without forcing negative user wallet balances.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {summary.adjustments.map((a) => (
                    <div key={a.adjustmentId} className="py-3 space-y-1">
                      <div className="flex items-center justify-between font-semibold text-slate-900">
                        <span>
                          {a.platform.toUpperCase()} · TG {a.telegramUserId}
                        </span>
                        <span className="font-mono text-amber-700">
                          Shortfall: {formatUsdCents(a.documentedShortfallDueUsdCents)}
                        </span>
                      </div>
                      <p className="text-slate-600">
                        Reversed {formatUsdCents(a.originalUserAllocationUsdCents)} · Recovered{' '}
                        {formatUsdCents(a.recoveredFromAvailableUsdCents)} · Reason: {a.reason}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Approve Net Revenue Modal */}
      {approveTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmApprove}
            className="bg-white max-w-md w-full rounded-2xl border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              Approve Confirmed Net Publisher Revenue
            </h3>
            <p className="text-xs text-slate-600">
              Transaction <span className="font-mono">{approveTarget.transactionId}</span> (
              {approveTarget.platform.toUpperCase()} · TG {approveTarget.telegramUserId})
            </p>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Gross Publisher Revenue ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={grossUsdInput}
                  onChange={(e) => setGrossUsdInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Fees / Deductions ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.00"
                  required
                  value={feesUsdInput}
                  onChange={(e) => setFeesUsdInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
                />
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-500">Approved Net Revenue</span>
                <span className="font-mono font-bold text-slate-900">
                  {formatUsdCents(netPreviewCents)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-blue-700">User Share ({pct}%)</span>
                <span className="font-mono font-bold text-blue-700">
                  {formatUsdCents(userPreviewCents)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-emerald-700">EarnFlow Share ({100 - pct}%)</span>
                <span className="font-mono font-bold text-emerald-700">
                  {formatUsdCents(platformPreviewCents)}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setApproveTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={netPreviewCents <= 0 || busyTxId === approveTarget.transactionId}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
              >
                Approve & Unlock User Share
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reject or Reverse Reason Modal */}
      {reasonTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmReasonAction}
            className="bg-white max-w-md w-full rounded-2xl border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              {reasonTarget.mode === 'reject'
                ? 'Reject Advertising Activity'
                : 'Reverse Approved Revenue'}
            </h3>
            <p className="text-xs text-slate-600">
              {reasonTarget.mode === 'reverse'
                ? 'Reversals preserve all financial records, deduct unpaid amounts without allowing negative wallet balances, and create a documented adjustment if funds were already paid out.'
                : 'Rejected activities will not credit withdrawable user balances.'}
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Audit Reason
              </label>
              <input
                required
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                placeholder="e.g. Invalid traffic deduction / Advertiser chargeback"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReasonTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyTxId === reasonTarget.entry.transactionId}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
              >
                Confirm {reasonTarget.mode === 'reject' ? 'Rejection' : 'Reversal'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
