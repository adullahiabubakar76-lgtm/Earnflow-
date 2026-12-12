import React, { useMemo } from 'react';
import { ArrowUpRight, Clock, CheckCircle2, Users, Wallet, ChevronRight } from 'lucide-react';
import { formatDisplayCurrency, formatTimestamp, formatUsdCents, toDateSafe } from '../lib/currency';
import type {
  Campaign,
  CountryRule,
  Referral,
  UserProfile,
  UserRevenueSummary,
  UserSettings,
  WalletAccount,
  WalletTransaction,
} from '../types/earnflow';

interface HomeDashboardProps {
  profile: UserProfile;
  wallet: WalletAccount;
  settings: UserSettings;
  transactions: WalletTransaction[];
  campaigns: Campaign[];
  referrals: Referral[];
  countryRules: CountryRule[];
  revenueSummary?: UserRevenueSummary | null;
  onNavigate: (tab: 'home' | 'earn' | 'referrals' | 'wallet' | 'profile') => void;
  onOpenLegal: () => void;
}

export function HomeDashboard({
  profile,
  wallet,
  settings,
  transactions,
  campaigns,
  referrals,
  countryRules,
  revenueSummary,
  onNavigate,
  onOpenLegal,
}: HomeDashboardProps) {
  const combinedAvailableCents =
    wallet.availableUsdCents + (revenueSummary?.account.availableWithdrawalUsdCents ?? 0);
  const combinedPendingCents =
    wallet.pendingUsdCents + (revenueSummary?.account.pendingRewardsUsdCents ?? 0);
  const combinedLifetimeCents =
    wallet.lifetimeUsdCents + (revenueSummary?.account.totalLifetimeEarningsUsdCents ?? 0);
  const combinedPaidCents =
    wallet.paidUsdCents + (revenueSummary?.account.totalWithdrawnUsdCents ?? 0);
  const rejectedRewardsCents = revenueSummary?.account.rejectedRewardsUsdCents ?? 0;
  const userSharePct = revenueSummary?.config.userSharePct ?? 50;
  const activeRule = countryRules.find((r) => r.displayCurrency === settings.displayCurrency);
  const rate = activeRule?.exchangeRateFromUsd;

  const dailyActivity = useMemo(() => {
    const days: { label: string; key: string; cents: number }[] = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const label = d.toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 3);
      days.push({ label, key, cents: 0 });
    }

    for (const tx of transactions) {
      if (tx.txType === 'reward_approved' || tx.txType === 'reward_pending' || tx.txType === 'referral_commission') {
        const key = toDateSafe(tx.createdAt).toISOString().slice(0, 10);
        const match = days.find((d) => d.key === key);
        if (match) match.cents += tx.amountUsdCents;
      }
    }

    const maxCents = Math.max(100, ...days.map((d) => d.cents));
    return { days, maxCents };
  }, [transactions]);

  const qualifiedReferrals = referrals.filter((r) => r.qualified).length;
  const referralTotalCents = referrals.reduce((acc, r) => acc + r.totalEarnedUsdCents, 0);

  return (
    <div className="space-y-6">
      {!profile.legalAccepted && (
        <div className="rounded-2xl bg-[#0A1628] text-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-slate-800">
          <div className="space-y-1">
            <p className="text-sm font-semibold">Complete Eligibility Confirmation</p>
            <p className="text-xs text-slate-300">
              Confirm age (18+) and EarnFlow platform rules before starting tasks or requesting withdrawals.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenLegal}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            Review & Confirm
          </button>
        </div>
      )}

      {/* Primary Balance Anchor */}
      <section className="rounded-2xl bg-[#0A1628] text-white p-6 sm:p-7 border border-slate-800">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <span>Available Balance</span>
              <span aria-hidden="true">·</span>
              <span>{profile.country}</span>
              <span aria-hidden="true">·</span>
              <span>{settings.displayCurrency} Display</span>
            </div>
            <div className="flex items-baseline gap-3 flex-wrap">
              <p className="text-3xl sm:text-4xl font-bold tracking-tight font-mono tabular-nums">
                {formatUsdCents(combinedAvailableCents)}
              </p>
              {settings.displayCurrency !== 'USD' && (
                <span className="text-sm text-emerald-400 font-mono tabular-nums">
                  ≈ {formatDisplayCurrency(combinedAvailableCents, settings.displayCurrency, rate)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Click • Complete • Earn — {userSharePct}% of approved net ad revenue goes to users
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('earn')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold whitespace-nowrap transition-colors flex items-center gap-2"
            >
              Start Earning
              <ArrowUpRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('wallet')}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-sm font-medium whitespace-nowrap transition-colors"
            >
              Withdraw
            </button>
          </div>
        </div>

        <div className="mt-6 pt-6 border-t border-white/10 grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <p className="text-xs text-slate-400">Pending Ad Rewards</p>
            <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-amber-300">
              {formatUsdCents(combinedPendingCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Total Earnings</p>
            <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-white">
              {formatUsdCents(combinedLifetimeCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Total Withdrawn</p>
            <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-emerald-400">
              {formatUsdCents(combinedPaidCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Rejected / Reversed</p>
            <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-300">
              {formatUsdCents(rejectedRewardsCents)}
            </p>
          </div>
        </div>

        {revenueSummary && (
          <div className="mt-4 pt-4 border-t border-white/10 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl bg-white/5 px-4 py-3 flex items-center justify-between">
              <div>
                <span className="text-slate-300 font-semibold">AdsGram Network</span>
                <p className="text-slate-400 text-[11px]">
                  {revenueSummary.byPlatform.adsgram.pendingCount} pending verification
                </p>
              </div>
              <span className="font-mono tabular-nums font-semibold text-blue-300">
                Approved: {formatUsdCents(revenueSummary.byPlatform.adsgram.approvedUsdCents)}
              </span>
            </div>
            <div className="rounded-xl bg-white/5 px-4 py-3 flex items-center justify-between">
              <div>
                <span className="text-slate-300 font-semibold">Adsun Network</span>
                <p className="text-slate-400 text-[11px]">
                  {revenueSummary.byPlatform.adsun.pendingCount} pending verification
                </p>
              </div>
              <span className="font-mono tabular-nums font-semibold text-emerald-300">
                Approved: {formatUsdCents(revenueSummary.byPlatform.adsun.approvedUsdCents)}
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Activity Chart & Referral Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Daily Earning Activity</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Last 7 days · Verified & pending reward activity (USD)
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-600">
              7D Total: {formatUsdCents(dailyActivity.days.reduce((a, b) => a + b.cents, 0))}
            </span>
          </div>

          <div className="grid grid-cols-7 gap-2 sm:gap-3 items-end h-36 pt-4">
            {dailyActivity.days.map((day) => {
              const heightPct = day.cents > 0 ? Math.max(12, Math.round((day.cents / dailyActivity.maxCents) * 100)) : 6;
              return (
                <div key={day.key} className="flex flex-col items-center gap-2 h-full justify-end">
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {day.cents > 0 ? formatUsdCents(day.cents) : '—'}
                  </span>
                  <div className="w-full max-w-[36px] bg-slate-100 rounded-lg h-24 flex items-end overflow-hidden">
                    <div
                      className={`w-full rounded-t-md transition-all ${
                        day.cents > 0 ? 'bg-blue-600' : 'bg-slate-200'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span className="text-xs text-slate-600 font-medium">{day.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Referral Program</h2>
              <Users className="w-4 h-4 text-blue-600" />
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Earn 5% of platform net commission from qualifying activities of invited friends for 90 days.
            </p>
            <div className="pt-2 space-y-2.5 border-t border-slate-100">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Invited Users</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">{referrals.length}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Qualified Referrals</span>
                <span className="font-mono tabular-nums font-semibold text-emerald-700">{qualifiedReferrals}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Referral Earnings</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {formatUsdCents(referralTotalCents)}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('referrals')}
            className="w-full min-h-[44px] rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-900 text-sm font-medium transition-colors flex items-center justify-center gap-1.5"
          >
            Manage Referral Link
            <ChevronRight className="w-4 h-4 text-slate-500" />
          </button>
        </div>
      </div>

      {/* Available Tasks & Recent Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Available Tasks ({profile.country})</h2>
            <button
              type="button"
              onClick={() => onNavigate('earn')}
              className="text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              View all tasks
            </button>
          </div>

          {campaigns.length === 0 ? (
            <div className="py-8 text-center space-y-2 border-t border-slate-100">
              <p className="text-sm font-medium text-slate-700">No tasks available for {profile.country}</p>
              <p className="text-xs text-slate-500">
                Check country eligibility in Profile or check back as new campaigns launch.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {campaigns.slice(0, 4).map((cmp) => (
                <button
                  key={cmp.id}
                  type="button"
                  onClick={() => onNavigate('earn')}
                  className="w-full py-3.5 text-left flex items-center justify-between gap-4 hover:bg-slate-50/80 -mx-2 px-2 rounded-xl transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{cmp.title}</p>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {cmp.category.replace('_', ' ')} · ~{cmp.estimatedMinutes || 2} min
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold font-mono tabular-nums text-emerald-700">
                      +{formatUsdCents(cmp.userRewardUsdCents)}
                    </p>
                    <p className="text-[11px] text-slate-500">Est. reward</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Recent Transactions</h2>
            <button
              type="button"
              onClick={() => onNavigate('wallet')}
              className="text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              Full ledger
            </button>
          </div>

          {transactions.length === 0 ? (
            <div className="py-8 text-center space-y-2 border-t border-slate-100">
              <Wallet className="w-6 h-6 text-slate-300 mx-auto" />
              <p className="text-sm font-medium text-slate-700">No ledger entries yet</p>
              <p className="text-xs text-slate-500">
                Complete an eligible ad or CPA offer to see verified transactions here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {transactions.slice(0, 5).map((tx) => (
                <div key={tx.id} className="py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{tx.source}</p>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                      {tx.status === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      )}
                      <span className="capitalize">{tx.status}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTimestamp(tx.createdAt)}</span>
                    </div>
                  </div>
                  <p className="text-sm font-semibold font-mono tabular-nums text-slate-900 shrink-0">
                    {tx.txType.includes('reserved') || tx.txType.includes('reversed') || tx.txType.includes('rejected')
                      ? `-${formatUsdCents(tx.amountUsdCents)}`
                      : `+${formatUsdCents(tx.amountUsdCents)}`}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
