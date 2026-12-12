import React, { useState } from 'react';
import { ShieldCheck, FileText, Scale, AlertCircle, CheckCircle2, X } from 'lucide-react';

interface LegalModalProps {
  open: boolean;
  initialSection?: 'terms' | 'privacy' | 'advertising' | 'rewards' | 'fraud' | 'disputes';
  alreadyAccepted: boolean;
  onAcceptEligibility?: () => Promise<void>;
  onClose: () => void;
}

const LEGAL_SECTIONS = [
  {
    id: 'terms' as const,
    title: 'Terms of Service',
    body: [
      'EarnFlow is an international rewarded advertising and Cost-Per-Action (CPA) platform operated for eligible users aged 18+ (or age of majority in your jurisdiction).',
      'Participation does not constitute employment or a guarantee of income. Rewards are earned solely from verified, eligible advertising interactions and approved partner conversions.',
      'Access is restricted to countries supported by approved advertising networks and payout providers. VPNs, proxies, emulators, and automated scripts are strictly prohibited.',
    ],
  },
  {
    id: 'privacy' as const,
    title: 'Privacy Policy',
    body: [
      'We collect only the minimum data needed to operate your account and verify advertising conversions: Telegram user ID, first name, username, country code, language preference, device risk fingerprint, and payout details provided at withdrawal.',
      'Your private profile and financial ledger are isolated and never sold to unauthorized third parties. Payout credentials are transmitted solely to approved settlement providers.',
      'You may request account review or data deletion via Profile -> Support.',
    ],
  },
  {
    id: 'advertising' as const,
    title: 'Advertising Disclosure',
    body: [
      'EarnFlow displays opt-in rewarded advertisements, cash-incentive-approved CPA offers, and moderated advertiser-sponsored tasks.',
      'EarnFlow never sends unsolicited promotional broadcasts via Telegram. Every rewarded ad interaction is initiated voluntarily by the user.',
      'Advertisers compensate EarnFlow for verified engagement and valid conversions; EarnFlow shares an agreed percentage with users and retains platform commission.',
    ],
  },
  {
    id: 'rewards' as const,
    title: 'Rewards & Withdrawal Policy',
    body: [
      'Completed tasks first enter Pending status until the advertising partner or platform administrator confirms conversion validity via server-side callback.',
      'Once approved, funds move to Available balance. The initial minimum withdrawal is $5.00 USD equivalent (configurable by administrators) via approved regional or manual payout channels.',
      'If an advertiser rejects or reverses a conversion (e.g., cancelled sign-up or duplicate device), the corresponding pending or available reward and any referral commission are reversed.',
    ],
  },
  {
    id: 'fraud' as const,
    title: 'Fraud & Prohibited Activity Policy',
    body: [
      'Prohibited conduct includes: self-referrals, multiple accounts per person/device, fake clicks, automated bots, emulator farms, forged webhook payloads, and misleading task submissions.',
      'Detected violations result in immediate account flagging or suspension, forfeiture of fraudulent rewards, and permanent payout restriction.',
    ],
  },
  {
    id: 'disputes' as const,
    title: 'User Support & Dispute Procedure',
    body: [
      'If a verified offer fails to track or a withdrawal requires review, submit a Support Ticket under Profile -> Support with the offer title or withdrawal reference ID.',
      'Support tickets are reviewed alongside server callback logs and provider postbacks. Decisions are recorded transparently in your ticket history.',
    ],
  },
];

export function LegalModal({
  open,
  initialSection = 'terms',
  alreadyAccepted,
  onAcceptEligibility,
  onClose,
}: LegalModalProps) {
  const [activeTab, setActiveTab] = useState(initialSection);
  const [ageConfirmed, setAgeConfirmed] = useState(alreadyAccepted);
  const [rulesConfirmed, setRulesConfirmed] = useState(alreadyAccepted);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const current = LEGAL_SECTIONS.find((s) => s.id === activeTab) ?? LEGAL_SECTIONS[0];

  const handleAccept = async () => {
    if (!onAcceptEligibility || !ageConfirmed || !rulesConfirmed) return;
    setSaving(true);
    try {
      await onAcceptEligibility();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl border border-slate-200 max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-[#0A1628] text-white">
          <div className="flex items-center gap-3">
            <Scale className="w-5 h-5 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                Legal & User Transparency Center
              </h2>
              <p className="text-xs text-slate-300">
                Eligibility, rewards rules, and platform policies
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close legal center"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex gap-1 overflow-x-auto px-4 py-2.5 bg-slate-50 border-b border-slate-200">
          {LEGAL_SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setActiveTab(sec.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                activeTab === sec.id
                  ? 'bg-[#0A1628] text-white'
                  : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {sec.title}
            </button>
          ))}
        </div>

        <div className="p-6 overflow-y-auto space-y-4 text-sm text-slate-700 leading-relaxed">
          <div className="flex items-center gap-2 text-[#0A1628] font-semibold text-base">
            <FileText className="w-4 h-4 text-blue-600" />
            <span>{current.title}</span>
          </div>
          <div className="space-y-3">
            {current.body.map((para, idx) => (
              <p key={idx}>{para}</p>
            ))}
          </div>

          <div className="mt-6 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <AlertCircle className="w-4 h-4 text-blue-600" />
              <span>Important Earnings Notice</span>
            </div>
            <p className="text-xs text-slate-600">
              EarnFlow does not promise guaranteed income. All rewards depend on country availability, advertiser budgets, and verified conversion callbacks.
            </p>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 space-y-3">
          {!alreadyAccepted && onAcceptEligibility ? (
            <>
              <label className="flex items-start gap-3 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ageConfirmed}
                  onChange={(e) => setAgeConfirmed(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>
                  I confirm I meet the minimum age requirement (18+) and reside in an eligible country without using VPNs or automated tools.
                </span>
              </label>
              <label className="flex items-start gap-3 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rulesConfirmed}
                  onChange={(e) => setRulesConfirmed(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>
                  I accept the EarnFlow Terms of Service, Privacy Policy, Advertising Disclosure, and Fraud Prevention Rules.
                </span>
              </label>
              <button
                type="button"
                disabled={!ageConfirmed || !rulesConfirmed || saving}
                onClick={handleAccept}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-40 transition-colors flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-4 h-4" />
                {saving ? 'Confirming Eligibility...' : 'Confirm Eligibility & Accept Rules'}
              </button>
            </>
          ) : (
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs text-emerald-700 font-medium">
                <CheckCircle2 className="w-4 h-4" />
                <span>Eligibility & rules confirmed</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-[#0A1628] text-white text-xs font-medium hover:bg-slate-800 transition-colors"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
