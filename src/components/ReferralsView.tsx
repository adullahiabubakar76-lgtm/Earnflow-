import React, { useState } from 'react';
import { Copy, Check, Users, ShieldCheck, Clock } from 'lucide-react';
import { formatTimestamp, formatUsdCents } from '../lib/currency';
import { triggerHaptic } from '../lib/telegram';
import type { PlatformConfig, Referral, UserProfile } from '../types/earnflow';

interface ReferralsViewProps {
  profile: UserProfile;
  referrals: Referral[];
  config: PlatformConfig;
}

export function ReferralsView({ profile, referrals, config }: ReferralsViewProps) {
  const [copied, setCopied] = useState(false);

  const botUsername = 'EarnFlowBot';
  const referralLink = `https://t.me/${botUsername}?start=${profile.referralCode}`;
  const qualifiedCount = referrals.filter((r) => r.qualified).length;
  const totalEarnedCents = referrals.reduce((sum, r) => sum + r.totalEarnedUsdCents, 0);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopied(true);
      triggerHaptic('light');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Referral Program</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          {config.referralCommissionPct}% of platform net commission from qualifying activities for {config.referralWindowDays} days
        </p>
      </div>

      {/* Invite Link Card */}
      <section className="rounded-2xl bg-[#0A1628] text-white p-6 space-y-4 border border-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-xs text-slate-300">Your Unique Telegram Referral Link</p>
            <p className="text-base font-semibold mt-0.5">Code: <span className="font-mono text-emerald-400">{profile.referralCode}</span></p>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Link Copied' : 'Copy Referral Link'}
          </button>
        </div>

        <div className="px-4 py-3 rounded-xl bg-white/10 font-mono text-xs text-slate-200 break-all select-all">
          {referralLink}
        </div>
      </section>

      {/* Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs text-slate-500">Invited Users</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {referrals.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs text-slate-500">Qualified Referrals</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {qualifiedCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs text-slate-500">Referral Commission Earned</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-blue-700">
            {formatUsdCents(totalEarnedCents)}
          </p>
        </div>
      </div>

      {/* Anti-Abuse Policy */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <ShieldCheck className="w-4 h-4 text-emerald-600" />
          <span>Referral Integrity & Commission Rules</span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          Commissions are credited strictly after your invited friend completes a verified conversion approved by the advertising partner. Self-referrals, duplicate devices, referral loops, and fake accounts are blocked automatically. If a conversion is reversed, the associated referral commission is reversed.
        </p>
      </div>

      {/* Referral History Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Referral History</h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">{referrals.length} records</span>
        </div>

        {referrals.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Users className="w-6 h-6 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-700">No invited users yet</p>
            <p className="text-xs text-slate-500">
              Share your Telegram bot link above to start earning referral commissions.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-6 font-medium">Invited User</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Rate</th>
                  <th className="py-3 px-4 font-medium">Joined</th>
                  <th className="py-3 px-6 font-medium text-right">Earned</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {referrals.map((ref) => (
                  <tr key={ref.id} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-6 font-medium text-slate-900">
                      {ref.referredUsername || ref.referredUid.slice(0, 10)}
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      <span className={ref.qualified ? 'text-emerald-700 font-medium' : 'text-amber-700'}>
                        {ref.qualified ? 'Qualified' : 'Pending 1st Conversion'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-600">
                      {ref.commissionRatePct}%
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatTimestamp(ref.createdAt)}
                      </span>
                    </td>
                    <td className="py-3.5 px-6 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatUsdCents(ref.totalEarnedUsdCents)}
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
