import React, { useState } from 'react';
import {
  Play,
  ExternalLink,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Plus,
  X,
  Info,
} from 'lucide-react';
import { formatUsdCents, SUPPORTED_COUNTRIES } from '../lib/currency';
import { triggerHaptic } from '../lib/telegram';
import { recordPendingRewardEvent, submitSponsoredTask } from '../services/earnflowStore';
import type { Campaign, PlatformConfig, UserProfile } from '../types/earnflow';

interface EarnHubProps {
  profile: UserProfile;
  platformConfig?: PlatformConfig;
  adapterCampaigns: Campaign[];
  sponsoredCampaigns: Campaign[];
  onRefresh: () => Promise<void>;
  onRequireLegal: () => void;
}

export function EarnHub({
  profile,
  platformConfig,
  adapterCampaigns,
  sponsoredCampaigns,
  onRefresh,
  onRequireLegal,
}: EarnHubProps) {
  const [category, setCategory] = useState<'rewarded_ad' | 'cpa_offer' | 'sponsored_task'>('rewarded_ad');
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Rewarded ad modal state
  const [activeAd, setActiveAd] = useState<{
    campaign: Campaign;
    eventId: string;
    nonce: string;
    placementId: string;
    secondsLeft: number;
    sandboxMode: boolean;
  } | null>(null);
  const [adSubmitting, setAdSubmitting] = useState(false);

  // CPA Offer detail & click modal
  const [activeOffer, setActiveOffer] = useState<Campaign | null>(null);
  const [activeClickRef, setActiveClickRef] = useState<{
    clickReference: string;
    signature: string;
    campaign: Campaign;
  } | null>(null);
  const [cpaSubmitting, setCpaSubmitting] = useState(false);

  // Advertiser Sponsored Task submission drawer
  const [showCreateSponsored, setShowCreateSponsored] = useState(false);
  const [spTitle, setSpTitle] = useState('');
  const [spDesc, setSpDesc] = useState('');
  const [spAction, setSpAction] = useState('');
  const [spTerms, setSpTerms] = useState('One completion per verified user. Automated traffic is disqualified.');
  const [spCountries, setSpCountries] = useState<string[]>(['US', 'GB', 'NG']);
  const [spPayoutUsd, setSpPayoutUsd] = useState('1.50');
  const [spBudgetUsd, setSpBudgetUsd] = useState('50.00');
  const [spSubmitting, setSpSubmitting] = useState(false);

  const allCampaigns = [...adapterCampaigns, ...sponsoredCampaigns].filter((c) => {
    const countryOk = c.eligibleCountries.includes(profile.country);
    return c.status === 'active' && countryOk;
  });

  const filteredCampaigns = allCampaigns.filter((c) => c.category === category);

  const startRewardedAd = async (campaign: Campaign) => {
    if (!profile.legalAccepted) {
      onRequireLegal();
      return;
    }
    setStatusMessage(null);
    try {
      const res = await fetch('/api/ads/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: profile.uid,
          telegramUserId: profile.telegramUserId || profile.uid,
          campaignId: campaign.id,
          networkId: campaign.networkId,
          countryCode: profile.country,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: data.error || 'Could not initiate rewarded ad.' });
        return;
      }

      setActiveAd({
        campaign,
        eventId: data.eventId,
        nonce: data.nonce,
        placementId: data.placementId,
        secondsLeft: 5,
        sandboxMode: Boolean(data.sandboxMode),
      });

      const timer = setInterval(() => {
        setActiveAd((prev) => {
          if (!prev) {
            clearInterval(timer);
            return null;
          }
          if (prev.secondsLeft <= 1) {
            clearInterval(timer);
            return { ...prev, secondsLeft: 0 };
          }
          return { ...prev, secondsLeft: prev.secondsLeft - 1 };
        });
      }, 1000);
    } catch {
      setStatusMessage({ type: 'error', text: 'Network error starting ad placement.' });
    }
  };

  const completeRewardedAd = async () => {
    if (!activeAd || activeAd.secondsLeft > 0) return;
    setAdSubmitting(true);
    try {
      const cbRes = await fetch('/api/ads/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: activeAd.eventId,
          userId: profile.uid,
          telegramUserId: profile.telegramUserId || profile.uid,
          campaignId: activeAd.campaign.id,
          networkId: activeAd.campaign.networkId,
          signature: activeAd.nonce,
          eventStatus: 'approved',
        }),
      });
      const cbData = await cbRes.json();
      if (!cbRes.ok) {
        setStatusMessage({ type: 'error', text: cbData.error || 'Server verification rejected.' });
        setActiveAd(null);
        return;
      }

      await recordPendingRewardEvent({
        uid: profile.uid,
        eventId: activeAd.eventId,
        campaignId: activeAd.campaign.id,
        campaignTitle: activeAd.campaign.title,
        networkId: activeAd.campaign.networkId,
        placementId: activeAd.placementId,
        grossUsdCents: cbData.grossUsdCents,
        userRewardUsdCents: cbData.userRewardUsdCents,
        serverSignature: cbData.serverSignature,
        kind: 'rewarded_ad',
      });

      triggerHaptic('success');
      setStatusMessage({
        type: 'success',
        text: `Ad activity verified (${activeAd.campaign.networkId.toUpperCase()})! Est. ${formatUsdCents(
          cbData.userRewardUsdCents
        )} logged as Pending Approval until publisher net revenue settles.`,
      });
      setActiveAd(null);
      await onRefresh();
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to record verified ad reward.',
      });
    } finally {
      setAdSubmitting(false);
    }
  };

  const startCpaClick = async (campaign: Campaign) => {
    if (!profile.legalAccepted) {
      onRequireLegal();
      return;
    }
    setCpaSubmitting(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/cpa/click', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: profile.uid,
          campaignId: campaign.id,
          networkId: campaign.networkId,
          countryCode: profile.country,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: data.error || 'Offer click blocked.' });
        return;
      }
      setActiveClickRef({
        clickReference: data.clickReference,
        signature: data.signature,
        campaign,
      });
      setActiveOffer(null);
    } finally {
      setCpaSubmitting(false);
    }
  };

  const submitCpaPostback = async () => {
    if (!activeClickRef) return;
    setCpaSubmitting(true);
    try {
      const res = await fetch('/api/cpa/postback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clickReference: activeClickRef.clickReference,
          userId: profile.uid,
          campaignId: activeClickRef.campaign.id,
          networkId: activeClickRef.campaign.networkId,
          grossUsdCents: activeClickRef.campaign.payoutUsdCents,
          status: 'approved',
          signature: activeClickRef.signature,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({ type: 'error', text: data.error || 'Postback rejected.' });
        return;
      }

      await recordPendingRewardEvent({
        uid: profile.uid,
        eventId: activeClickRef.clickReference,
        clickReference: activeClickRef.clickReference,
        campaignId: activeClickRef.campaign.id,
        campaignTitle: activeClickRef.campaign.title,
        networkId: activeClickRef.campaign.networkId,
        grossUsdCents: data.grossUsdCents,
        userRewardUsdCents: data.userRewardUsdCents,
        serverSignature: data.serverSignature,
        kind: 'cpa_offer',
      });

      triggerHaptic('success');
      setStatusMessage({
        type: 'success',
        text: `Conversion ${activeClickRef.clickReference} recorded as Pending. Awaiting admin/advertiser clearance.`,
      });
      setActiveClickRef(null);
      await onRefresh();
    } finally {
      setCpaSubmitting(false);
    }
  };

  const handleCreateSponsored = async (e: React.FormEvent) => {
    e.preventDefault();
    const payoutCents = Math.round(Number(spPayoutUsd) * 100);
    const budgetCents = Math.round(Number(spBudgetUsd) * 100);
    if (!spTitle.trim() || !spDesc.trim() || !spAction.trim() || payoutCents < 10 || budgetCents < payoutCents) {
      setStatusMessage({ type: 'error', text: 'Complete all fields with valid USD payout and budget.' });
      return;
    }
    setSpSubmitting(true);
    try {
      const sharePct = platformConfig?.userRevenueSharePct ?? 50;
      const userRewardUsdCents = Math.floor((payoutCents * sharePct) / 100);
      await submitSponsoredTask({
        uid: profile.uid,
        title: spTitle.trim(),
        description: spDesc.trim(),
        requiredAction: spAction.trim(),
        terms: spTerms.trim(),
        eligibleCountries: spCountries.length > 0 ? spCountries : ['US'],
        payoutUsdCents: payoutCents,
        userRewardUsdCents,
        budgetUsdCents: budgetCents,
        estimatedMinutes: 3,
      });
      setShowCreateSponsored(false);
      setSpTitle('');
      setSpDesc('');
      setSpAction('');
      setStatusMessage({
        type: 'success',
        text: 'Sponsored task submitted for Admin moderation review before publication.',
      });
      await onRefresh();
    } finally {
      setSpSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Earn Hub</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Country: {profile.country} · Only server-verified, incentivized-approved activities are shown
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
          {(
            [
              { id: 'rewarded_ad', label: 'Rewarded Ads' },
              { id: 'cpa_offer', label: 'CPA Offers' },
              { id: 'sponsored_task', label: 'Sponsored Tasks' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategory(tab.id)}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                category === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {statusMessage && (
        <div
          className={`p-4 rounded-xl border text-sm flex items-start justify-between gap-3 ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{statusMessage.text}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-current opacity-60 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {category === 'sponsored_task' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">Advertiser Sponsored Task Portal</h2>
            <p className="text-xs text-slate-600">
              Launch a moderated campaign with country targeting, budget caps, and verified conversion rules.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreateSponsored(true)}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-2 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create Sponsored Task
          </button>
        </div>
      )}

      {/* Campaign Grid */}
      {filteredCampaigns.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
          <Info className="w-6 h-6 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">
            No active {category.replace('_', ' ')} campaigns in {profile.country}
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Campaigns are filtered strictly by country eligibility and advertiser approval. Switch category or update your country in Profile.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredCampaigns.map((cmp) => (
            <div
              key={cmp.id}
              className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {cmp.networkId === 'adsun' ? 'Adsun Network' : cmp.networkId === 'sandbox_cpa' ? 'Verified CPA Offerwall' : 'Sponsored Task'}
                    {(cmp as Campaign & { sandboxOnly?: boolean }).sandboxOnly ? ' · Sandbox Mode' : ''}
                  </span>
                  <span className="font-mono tabular-nums">~{cmp.estimatedMinutes || 2} min</span>
                </div>

                <h3 className="text-base font-semibold text-slate-900">{cmp.title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed">{cmp.description}</p>
                <p className="text-xs text-slate-500">
                  Required: {cmp.requiredAction}
                </p>
              </div>

              <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-4">
                <div>
                  <p className="text-xs text-slate-500">Estimated Reward</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-emerald-700">
                    {formatUsdCents(cmp.userRewardUsdCents)}
                  </p>
                </div>

                {cmp.category === 'rewarded_ad' ? (
                  <button
                    type="button"
                    onClick={() => startRewardedAd(cmp)}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Watch Opt-In Ad
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveOffer(cmp)}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition-colors"
                  >
                    View Offer Terms
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Opt-In Rewarded Ad Verification Modal */}
      {activeAd && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white max-w-md w-full rounded-2xl border border-slate-200 overflow-hidden">
            <div className="bg-[#0A1628] text-white px-6 py-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-slate-300">
                  {activeAd.sandboxMode ? 'Adsun Adapter · Sandbox Preview' : 'Adsun Rewarded Placement'}
                </p>
                <h3 className="text-base font-semibold mt-0.5">{activeAd.campaign.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveAd(null)}
                className="text-slate-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              <div className="rounded-xl bg-slate-900 text-white p-6 text-center space-y-3">
                <p className="text-xs text-slate-400 font-mono">
                  Event ID: {activeAd.eventId}
                </p>
                <p className="text-2xl font-bold font-mono tabular-nums">
                  {activeAd.secondsLeft > 0 ? `${activeAd.secondsLeft}s remaining` : 'Placement Complete'}
                </p>
                <p className="text-xs text-slate-300">
                  Rewards are credited only after server-side callback verification.
                </p>
              </div>

              <button
                type="button"
                disabled={activeAd.secondsLeft > 0 || adSubmitting}
                onClick={completeRewardedAd}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4" />
                {adSubmitting
                  ? 'Verifying Server Callback...'
                  : activeAd.secondsLeft > 0
                  ? `Wait ${activeAd.secondsLeft}s for Ad Completion`
                  : `Verify & Claim ${formatUsdCents(activeAd.campaign.userRewardUsdCents)}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CPA Offer Detail & Terms Modal */}
      {activeOffer && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">{activeOffer.title}</h3>
              <button
                type="button"
                onClick={() => setActiveOffer(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-sm">
              <p className="text-slate-700">{activeOffer.description}</p>
              <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block">Estimated Reward</span>
                  <span className="font-mono tabular-nums font-semibold text-emerald-700 text-sm">
                    {formatUsdCents(activeOffer.userRewardUsdCents)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Est. Completion Time</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 text-sm">
                    {activeOffer.estimatedMinutes || 5} mins
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Eligible Countries</span>
                  <span className="font-medium text-slate-900">
                    {activeOffer.eligibleCountries.join(', ')}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Traffic Policy</span>
                  <span className="font-medium text-slate-900">Cash-Incentive Approved</span>
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-900">Required Action</p>
                <p className="text-xs text-slate-600">{activeOffer.requiredAction}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-900">Offer Terms & Reversal Rules</p>
                <p className="text-xs text-slate-600">
                  {activeOffer.terms || 'Conversions remain Pending until verified by advertiser postback. Reversals deduct credited funds.'}
                </p>
              </div>
              <button
                type="button"
                disabled={cpaSubmitting}
                onClick={() => startCpaClick(activeOffer)}
                className="w-full min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
              >
                {cpaSubmitting ? 'Generating Click Reference...' : 'Generate Tracked Offer Link'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tracked Click & Sandbox Postback Verification Modal */}
      {activeClickRef && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white max-w-md w-full rounded-2xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Tracked Offer Session</h3>
              <button type="button" onClick={() => setActiveClickRef(null)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <p className="text-slate-500">Unique Click Reference</p>
              <p className="font-mono font-semibold text-slate-900 select-all">
                {activeClickRef.clickReference}
              </p>
              <p className="text-slate-600 pt-1">
                In production, the advertiser sends a signed server-to-server postback with this click reference. In Sandbox Mode, you can trigger a signed test conversion postback below.
              </p>
            </div>
            <button
              type="button"
              disabled={cpaSubmitting}
              onClick={submitCpaPostback}
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
            >
              <Clock className="w-4 h-4" />
              {cpaSubmitting ? 'Sending Postback...' : 'Send Sandbox Conversion Postback (Pending)'}
            </button>
          </div>
        </div>
      )}

      {/* Advertiser Sponsored Task Submission Modal */}
      {showCreateSponsored && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleCreateSponsored}
            className="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl border border-slate-200 max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Submit Sponsored Task</h3>
                <p className="text-xs text-slate-500">Requires Admin moderation before going live</p>
              </div>
              <button type="button" onClick={() => setShowCreateSponsored(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-4 text-sm">
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Fake clicks, forced engagement, or automated traffic tasks are strictly rejected during moderation.</span>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Task Title</label>
                <input
                  required
                  value={spTitle}
                  onChange={(e) => setSpTitle(e.target.value)}
                  placeholder="e.g. Verified Newsletter Onboarding & Survey"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <textarea
                  required
                  rows={2}
                  value={spDesc}
                  onChange={(e) => setSpDesc(e.target.value)}
                  placeholder="Clear description of the sponsored activity..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Required Action & Conversion Rule</label>
                <input
                  required
                  value={spAction}
                  onChange={(e) => setSpAction(e.target.value)}
                  placeholder="e.g. Confirm email opt-in and complete feedback form"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Gross Payout (USD)</label>
                  <input
                    type="number"
                    step="0.10"
                    min="0.10"
                    required
                    value={spPayoutUsd}
                    onChange={(e) => setSpPayoutUsd(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Total Budget (USD)</label>
                  <input
                    type="number"
                    step="1"
                    min="5"
                    required
                    value={spBudgetUsd}
                    onChange={(e) => setSpBudgetUsd(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Eligible Countries</label>
                <div className="flex flex-wrap gap-1.5">
                  {SUPPORTED_COUNTRIES.map((c) => {
                    const selected = spCountries.includes(c.countryCode);
                    return (
                      <button
                        key={c.countryCode}
                        type="button"
                        onClick={() =>
                          setSpCountries((prev) =>
                            selected ? prev.filter((x) => x !== c.countryCode) : [...prev, c.countryCode]
                          )
                        }
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                          selected
                            ? 'bg-[#0A1628] text-white border-[#0A1628]'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {c.countryCode}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Terms & Eligibility</label>
                <input
                  value={spTerms}
                  onChange={(e) => setSpTerms(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs"
                />
              </div>
            </div>
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50">
              <button
                type="submit"
                disabled={spSubmitting}
                className="w-full min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
              >
                {spSubmitting ? 'Submitting for Review...' : 'Submit Sponsored Task for Moderation'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
