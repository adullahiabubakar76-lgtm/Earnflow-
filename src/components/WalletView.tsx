import React, { useState } from 'react';
import {
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  AlertCircle,
  XCircle,
  Lock,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { formatDisplayCurrency, formatTimestamp, formatUsdCents } from '../lib/currency';
import { triggerHaptic } from '../lib/telegram';
import { cancelPendingWithdrawal, createWithdrawalRequest } from '../services/earnflowStore';
import type {
  CountryRule,
  PlatformConfig,
  UserProfile,
  UserRevenueSummary,
  UserSettings,
  WalletAccount,
  WalletTransaction,
  WithdrawalMethod,
  WithdrawalRequest,
} from '../types/earnflow';

interface WalletViewProps {
  profile: UserProfile;
  wallet: WalletAccount;
  settings: UserSettings;
  config: PlatformConfig;
  methods: WithdrawalMethod[];
  withdrawals: WithdrawalRequest[];
  transactions: WalletTransaction[];
  countryRules: CountryRule[];
  revenueSummary?: UserRevenueSummary | null;
  onRefresh: () => Promise<void>;
  onRequireLegal: () => void;
}

export function WalletView({
  profile,
  wallet,
  settings,
  config,
  methods,
  withdrawals,
  transactions,
  countryRules,
  revenueSummary,
  onRefresh,
  onRequireLegal,
}: WalletViewProps) {
  const eligibleMethods = methods.filter(
    (m) => m.enabled && (m.countries.includes(profile.country) || m.countries.includes('*'))
  );

  const [selectedMethodId, setSelectedMethodId] = useState<string>(eligibleMethods[0]?.id || 'manual_admin');
  const [amountUsd, setAmountUsd] = useState<string>((config.minWithdrawalUsdCents / 100).toFixed(2));
  const [payoutDetails, setPayoutDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [ledgerTab, setLedgerTab] = useState<'withdrawals' | 'ledger' | 'network_revenue'>('withdrawals');

  const activeRule = countryRules.find((r) => r.displayCurrency === settings.displayCurrency);
  const rate = activeRule?.exchangeRateFromUsd;
  const selectedMethod = eligibleMethods.find((m) => m.id === selectedMethodId) || eligibleMethods[0];
  const minCents = Math.max(
    config.minWithdrawalUsdCents,
    revenueSummary?.config.minWithdrawalUsdCents || 500,
    selectedMethod?.minUsdCents || 500
  );
  const revPendingCents = revenueSummary?.account.pendingRewardsUsdCents ?? 0;
  const revAvailCents = revenueSummary?.account.availableWithdrawalUsdCents ?? 0;
  const revPaidCents = revenueSummary?.account.totalWithdrawnUsdCents ?? 0;
  const revRejectedCents = revenueSummary?.account.rejectedRewardsUsdCents ?? 0;
  const combinedAvailableCents = wallet.availableUsdCents + revAvailCents;
  const combinedPendingCents = wallet.pendingUsdCents + revPendingCents;
  const combinedPaidCents = wallet.paidUsdCents + revPaidCents;

  const handleRequestWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (!profile.legalAccepted) {
      onRequireLegal();
      return;
    }
    if (profile.accountStatus !== 'active') {
      setNotice({ type: 'error', text: 'Withdrawals are paused while account status is restricted.' });
      return;
    }
    if (!selectedMethod) {
      setNotice({ type: 'error', text: 'No approved payout method is available in your country.' });
      return;
    }

    const amountCents = Math.round(Number(amountUsd) * 100);
    if (!Number.isFinite(amountCents) || amountCents < minCents) {
      setNotice({
        type: 'error',
        text: `Minimum withdrawal is ${formatUsdCents(minCents)}.`,
      });
      return;
    }
    if (amountCents > combinedAvailableCents) {
      setNotice({
        type: 'error',
        text: `Insufficient approved withdrawable balance (${formatUsdCents(
          combinedAvailableCents
        )}). Pending ad rewards cannot be withdrawn until approved.`,
      });
      return;
    }
    if (payoutDetails.trim().length < 5) {
      setNotice({ type: 'error', text: 'Enter complete payout destination details.' });
      return;
    }

    setSubmitting(true);
    try {
      // If drawing from the 50/50 revenue ledger, enforce backend payout policy directly
      if (revAvailCents >= amountCents && revenueSummary) {
        const token = await auth.currentUser?.getIdToken();
        const revWdrRes = await fetch('/api/revenue/user/withdraw', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token || ''}`,
          },
          body: JSON.stringify({
            telegramUserId: profile.telegramUserId || profile.uid,
            amountUsdCents: amountCents,
            methodKey: selectedMethod.providerKey,
            methodName: selectedMethod.name,
            payoutDetails: payoutDetails.trim(),
            country: profile.country,
          }),
        });
        const revWdrJson = await revWdrRes.json();
        if (!revWdrRes.ok) {
          setNotice({ type: 'error', text: revWdrJson.message || revWdrJson.error || 'Withdrawal blocked by payout policy.' });
          return;
        }
        triggerHaptic('success');
        setPayoutDetails('');
        setNotice({
          type: 'success',
          text: `${revWdrJson.message} Track status under Ad Network Ledger & Withdrawals.`,
        });
        await onRefresh();
        return;
      }

      // Server-side validation via payout adapter for existing Firestore wallet balances
      const valRes = await fetch('/api/withdrawals/execute-payout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          withdrawalId: `precheck_${Date.now()}`,
          userId: profile.uid,
          methodKey: selectedMethod.providerKey,
          amountUsdCents: amountCents,
          country: profile.country,
          payoutDetails: payoutDetails.trim(),
        }),
      });
      const valData = await valRes.json();
      if (!valRes.ok) {
        setNotice({ type: 'error', text: valData.error || 'Payout validation failed.' });
        return;
      }

      const requestId = await createWithdrawalRequest({
        uid: profile.uid,
        methodId: selectedMethod.id,
        methodName: selectedMethod.name,
        amountUsdCents: amountCents,
        payoutDetails: payoutDetails.trim(),
        country: profile.country,
        serverSignature: (valData.providerReference || 'wdr_reserved').padEnd(20, '0'),
      });

      triggerHaptic('success');
      setPayoutDetails('');
      setNotice({
        type: 'success',
        text: `Withdrawal ${requestId} submitted (${formatUsdCents(amountCents)} reserved). Track status below.`,
      });
      await onRefresh();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit withdrawal request.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (req: WithdrawalRequest) => {
    if (req.status !== 'pending') return;
    setSubmitting(true);
    try {
      await cancelPendingWithdrawal(req.id);
      setNotice({
        type: 'success',
        text: `Withdrawal ${req.id} marked cancelled. Operations will release reserved funds to Available balance.`,
      });
      await onRefresh();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Cash Rewards Wallet</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Immutable USD financial ledger · Display currency: {settings.displayCurrency}
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-xs text-slate-500">
          <Lock className="w-3.5 h-3.5 text-emerald-600" />
          <span>Ledger edits disabled client-side</span>
        </div>
      </div>

      {/* Four Balances */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs text-slate-500">Pending Ad Rewards</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-amber-600">
            {formatUsdCents(combinedPendingCents)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Non-withdrawable until approved
          </p>
        </div>
        <div className="bg-[#0A1628] text-white border border-slate-800 rounded-2xl p-5">
          <p className="text-xs text-slate-300">Available Withdrawal Balance</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-white">
            {formatUsdCents(combinedAvailableCents)}
          </p>
          <p className="mt-1 text-xs text-emerald-400 font-mono tabular-nums">
            {settings.displayCurrency !== 'USD'
              ? `≈ ${formatDisplayCurrency(combinedAvailableCents, settings.displayCurrency, rate)}`
              : `Approved ${revenueSummary?.config.userSharePct ?? 50}% revenue share`}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs text-slate-500">Total Withdrawn</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {formatUsdCents(combinedPaidCents)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Confirmed settled payouts
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs text-slate-500">Rejected / Reversed</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-700">
            {formatUsdCents(revRejectedCents)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            AdsGram: {formatUsdCents(revenueSummary?.byPlatform.adsgram.approvedUsdCents ?? 0)} · Adsun:{' '}
            {formatUsdCents(revenueSummary?.byPlatform.adsun.approvedUsdCents ?? 0)}
          </p>
        </div>
      </div>

      {notice && (
        <div
          className={`p-4 rounded-xl border text-sm ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Request Withdrawal Form */}
      <form
        onSubmit={handleRequestWithdrawal}
        className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Request Cash Withdrawal</h2>
            <p className="text-xs text-slate-500">
              Minimum threshold: {formatUsdCents(minCents)} · Country: {profile.country}
            </p>
          </div>
          {config.manualPayoutMode && (
            <span className="text-xs text-slate-600 font-medium">
              Launch Mode: Manual Operations Review
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Approved Payout Method</label>
            <select
              value={selectedMethod?.id || ''}
              onChange={(e) => setSelectedMethodId(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {eligibleMethods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Amount (USD)</label>
            <input
              type="number"
              step="0.01"
              min={(minCents / 100).toFixed(2)}
              value={amountUsd}
              onChange={(e) => setAmountUsd(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Payout Details (
              {selectedMethod?.providerKey === 'paystack_ng' ||
              selectedMethod?.providerKey === 'ngn_bank_transfer'
                ? 'Nigerian Bank + 10-Digit NUBAN Account'
                : 'Bank / Wallet / Email'}
              )
            </label>
            <input
              required
              value={payoutDetails}
              onChange={(e) => setPayoutDetails(e.target.value)}
              placeholder={
                selectedMethod?.providerKey === 'paystack_ng' ||
                selectedMethod?.providerKey === 'ngn_bank_transfer'
                  ? 'e.g. GTBank / Access Bank - 0123456789'
                  : 'e.g. USDC Base 0x... or PayPal email'
              }
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        {selectedMethod?.providerKey === 'ngn_bank_transfer' && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span>
              <strong>Naira (₦ NGN) Nigeria Bank Transfer:</strong> Settlement takes{' '}
              <strong>3 working days</strong> directly to your Nigerian bank account.
            </span>
            <span className="font-mono tabular-nums font-semibold shrink-0">
              Est. Payout:{' '}
              {formatDisplayCurrency(
                Math.max(0, Math.round((Number(amountUsd) || 0) * 100)),
                'NGN',
                countryRules.find((r) => r.displayCurrency === 'NGN')?.exchangeRateFromUsd
              )}
            </span>
          </div>
        )}

        {selectedMethod?.approvalNote && (
          <p className="text-xs text-slate-500">{selectedMethod.approvalNote}</p>
        )}

        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={submitting || eligibleMethods.length === 0}
            className="min-h-[44px] px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors"
          >
            <ArrowDownToLine className="w-4 h-4" />
            {submitting ? 'Submitting Request...' : 'Request Withdrawal'}
          </button>
        </div>
      </form>

      {/* Switcher: Withdrawals vs Immutable Ledger vs Ad Network 50/50 Ledger */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setLedgerTab('withdrawals')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                ledgerTab === 'withdrawals' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Withdrawal Requests ({withdrawals.length + (revenueSummary?.withdrawals.length ?? 0)})
            </button>
            <button
              type="button"
              onClick={() => setLedgerTab('network_revenue')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                ledgerTab === 'network_revenue' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Ad Network 50/50 Ledger ({revenueSummary?.transactions.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setLedgerTab('ledger')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                ledgerTab === 'ledger' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Wallet History ({transactions.length})
            </button>
          </div>
        </div>

        {ledgerTab === 'network_revenue' ? (
          !revenueSummary || revenueSummary.transactions.length === 0 ? (
            <div className="p-10 text-center space-y-1.5">
              <AlertCircle className="w-6 h-6 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-700">No network revenue transactions yet</p>
              <p className="text-xs text-slate-500">
                Complete AdsGram bot ads or Adsun placements to see network attribution and 50/50 reward status here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-6 font-medium">Transaction & Ref</th>
                    <th className="py-3 px-4 font-medium">Network</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium">Net Rev</th>
                    <th className="py-3 px-6 font-medium text-right">Your Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {revenueSummary.transactions.map((rt) => (
                    <tr key={rt.transactionId}>
                      <td className="py-3.5 px-6">
                        <p className="font-mono font-semibold text-slate-900">{rt.transactionId}</p>
                        <p className="font-mono text-slate-500">Ref: {rt.adReferenceId}</p>
                      </td>
                      <td className="py-3.5 px-4 font-semibold uppercase">
                        {rt.platform === 'adsgram' ? 'AdsGram' : 'Adsun'}
                      </td>
                      <td className="py-3.5 px-4 font-mono font-semibold text-slate-800">
                        {rt.status}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600">
                        {rt.netApprovedRevenueUsdCents > 0
                          ? formatUsdCents(rt.netApprovedRevenueUsdCents)
                          : 'Awaiting Network'}
                      </td>
                      <td className="py-3.5 px-6 text-right font-mono tabular-nums font-semibold text-emerald-700">
                        {rt.userAllocationUsdCents > 0
                          ? `+${formatUsdCents(rt.userAllocationUsdCents)}`
                          : `Est ${formatUsdCents(rt.pendingEstimatedUserUsdCents)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : ledgerTab === 'withdrawals' ? (
          withdrawals.length === 0 && (revenueSummary?.withdrawals.length ?? 0) === 0 ? (
            <div className="p-10 text-center space-y-1.5">
              <p className="text-sm font-medium text-slate-700">No withdrawal requests yet</p>
              <p className="text-xs text-slate-500">
                Once your Available balance reaches {formatUsdCents(minCents)}, submit a request above.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-6 font-medium">Reference & Method</th>
                    <th className="py-3 px-4 font-medium">Destination</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium">Requested</th>
                    <th className="py-3 px-4 font-medium text-right">Amount</th>
                    <th className="py-3 px-6 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(revenueSummary?.withdrawals ?? []).map((rw) => (
                    <tr key={rw.withdrawalId}>
                      <td className="py-3.5 px-6">
                        <p className="font-medium text-slate-900">{rw.methodName}</p>
                        <p className="text-xs font-mono text-slate-500">{rw.withdrawalId} · 50/50 Ledger</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 max-w-[200px] truncate">
                        {rw.payoutDetails}
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium capitalize">
                          {rw.status === 'paid' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          ) : rw.status === 'failed' ? (
                            <XCircle className="w-3.5 h-3.5 text-red-600" />
                          ) : (
                            <Clock className="w-3.5 h-3.5 text-amber-600" />
                          )}
                          {rw.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-500">
                        {formatTimestamp(rw.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatUsdCents(rw.amountUsdCents)}
                      </td>
                      <td className="py-3.5 px-6 text-right">
                        <span className="text-xs text-slate-400">Backend Managed</span>
                      </td>
                    </tr>
                  ))}
                  {withdrawals.map((wd) => (
                    <tr key={wd.id}>
                      <td className="py-3.5 px-6">
                        <p className="font-medium text-slate-900">{wd.methodName}</p>
                        <p className="text-xs font-mono text-slate-500">{wd.id}</p>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 max-w-[200px] truncate">
                        {wd.payoutDetails}
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium capitalize">
                          {wd.status === 'paid' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          ) : wd.status === 'failed' || wd.status === 'cancelled' ? (
                            <XCircle className="w-3.5 h-3.5 text-red-600" />
                          ) : (
                            <Clock className="w-3.5 h-3.5 text-amber-600" />
                          )}
                          {wd.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-500">
                        {formatTimestamp(wd.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatUsdCents(wd.amountUsdCents)}
                      </td>
                      <td className="py-3.5 px-6 text-right">
                        {wd.status === 'pending' ? (
                          <button
                            type="button"
                            onClick={() => handleCancel(wd)}
                            className="text-xs font-medium text-red-600 hover:text-red-700"
                          >
                            Cancel
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : transactions.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <AlertCircle className="w-6 h-6 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-700">No ledger transactions recorded</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-6 font-medium">Reference / Source</th>
                  <th className="py-3 px-4 font-medium">Type</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Created</th>
                  <th className="py-3 px-6 font-medium text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="py-3.5 px-6">
                      <p className="font-medium text-slate-900">{tx.source}</p>
                      <p className="text-xs font-mono text-slate-500">{tx.reference}</p>
                    </td>
                    <td className="py-3.5 px-4 text-xs font-mono text-slate-600">
                      {tx.txType}
                    </td>
                    <td className="py-3.5 px-4 text-xs capitalize text-slate-700">
                      {tx.status}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500">
                      {formatTimestamp(tx.createdAt)}
                    </td>
                    <td className="py-3.5 px-6 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatUsdCents(tx.amountUsdCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
