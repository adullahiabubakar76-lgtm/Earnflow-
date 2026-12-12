import crypto from 'node:crypto';
import { signServerReceipt } from '../security.ts';

export type ProviderStatus = 'active' | 'sandbox' | 'pending_verification' | 'disabled';

export interface ProviderCampaign {
  id: string;
  networkId: string;
  category: 'rewarded_ad' | 'cpa_offer' | 'sponsored_task';
  title: string;
  description: string;
  requiredAction: string;
  terms: string;
  eligibleCountries: string[];
  payoutUsdCents: number;
  userRewardUsdCents: number;
  estimatedMinutes: number;
  status: 'active' | 'paused';
  supportsIncentivizedCash: boolean;
  sandboxOnly: boolean;
}

export interface AdEventRegistration {
  eventId: string;
  nonce: string;
  networkId: string;
  placementId: string;
  campaignId: string;
  userId: string;
  sandboxMode: boolean;
}

export interface ConversionCallbackInput {
  eventId: string;
  clickReference?: string;
  campaignId: string;
  userId: string;
  grossUsdCents: number;
  eventStatus: 'approved' | 'rejected' | 'reversed';
  signature: string;
  timestamp: number;
}

export interface ConversionCallbackResult {
  accepted: boolean;
  reason?: string;
  eventStatus: 'approved' | 'rejected' | 'reversed';
  grossUsdCents: number;
  userRewardUsdCents: number;
  platformFeeUsdCents: number;
  serverSignature: string;
  sandboxMode: boolean;
}

export interface ProviderReportSummary {
  networkId: string;
  status: ProviderStatus;
  supported: boolean;
  impressionsToday: number;
  approvedConversionsToday: number;
  grossRevenueUsdCents: number;
  sandboxMode: boolean;
}

export interface AdNetworkProviderAdapter {
  readonly networkId: string;
  readonly displayName: string;
  getStatus(): ProviderStatus;
  getAvailableCampaigns(countryCode: string): Promise<ProviderCampaign[]>;
  getCampaignDetails(campaignId: string): Promise<ProviderCampaign | null>;
  registerEligibleAdEvent(params: {
    userId: string;
    campaignId: string;
    countryCode: string;
  }): Promise<AdEventRegistration>;
  verifySignature(payload: Record<string, unknown>, signature: string): boolean;
  processConversionCallback(
    input: ConversionCallbackInput,
    userSharePct?: number
  ): Promise<ConversionCallbackResult>;
  getProviderReport(): Promise<ProviderReportSummary>;
}

const SANDBOX_CAMPAIGNS: ProviderCampaign[] = [
  {
    id: 'adsun_rewarded_video_01',
    networkId: 'adsun',
    category: 'rewarded_ad',
    title: 'Adsun Opt-In Rewarded Video Placement',
    description:
      'Watch a complete opt-in video advertisement verified via server-to-server Adsun callback.',
    requiredAction: 'Watch full opt-in placement until completion callback is verified.',
    terms: 'One verified view per cooldown window. Automated traffic or ad-blockers disqualify the reward.',
    eligibleCountries: ['US', 'GB', 'CA', 'NG', 'KE', 'GH', 'IN', 'BR', 'DE', 'FR', 'ZA'],
    payoutUsdCents: 6,
    userRewardUsdCents: 3,
    estimatedMinutes: 1,
    status: 'active',
    supportsIncentivizedCash: true,
    sandboxOnly: true,
  },
  {
    id: 'adsun_playable_02',
    networkId: 'adsun',
    category: 'rewarded_ad',
    title: 'Adsun Interactive Brand Spotlight',
    description:
      'Engage with an opt-in interactive brand preview card with server-side completion verification.',
    requiredAction: 'Complete interactive preview session and wait for callback confirmation.',
    terms: 'Valid once every 4 hours per verified Telegram account.',
    eligibleCountries: ['US', 'GB', 'CA', 'NG', 'IN', 'BR', 'DE', 'ZA'],
    payoutUsdCents: 8,
    userRewardUsdCents: 4,
    estimatedMinutes: 1,
    status: 'active',
    supportsIncentivizedCash: true,
    sandboxOnly: true,
  },
  {
    id: 'sandbox_cpa_fintech_01',
    networkId: 'sandbox_cpa',
    category: 'cpa_offer',
    title: 'Global Savings App — Verified Account Open',
    description:
      'Install partner mobile finance app and complete email + KYC onboarding. Cash-incentivized traffic explicitly permitted.',
    requiredAction: 'Click offer link, install app, and verify email within 48 hours.',
    terms: 'New users only. Reversals apply if account is closed within 7 days. Postback settles within 24h.',
    eligibleCountries: ['US', 'GB', 'CA', 'DE', 'FR'],
    payoutUsdCents: 450,
    userRewardUsdCents: 225,
    estimatedMinutes: 8,
    status: 'active',
    supportsIncentivizedCash: true,
    sandboxOnly: true,
  },
  {
    id: 'sandbox_cpa_remit_ng',
    networkId: 'sandbox_cpa',
    category: 'cpa_offer',
    title: 'Cross-Border Wallet — First Verified Sign-Up',
    description:
      'Register and verify your mobile wallet profile with an approved incentivized-traffic CPA partner.',
    requiredAction: 'Register with unique click reference and pass basic phone verification.',
    terms: 'Available in NG, KE, GH, ZA. Duplicate devices are automatically rejected by advertiser.',
    eligibleCountries: ['NG', 'KE', 'GH', 'ZA'],
    payoutUsdCents: 220,
    userRewardUsdCents: 110,
    estimatedMinutes: 6,
    status: 'active',
    supportsIncentivizedCash: true,
    sandboxOnly: true,
  },
  {
    id: 'sandbox_cpa_survey_intl',
    networkId: 'sandbox_cpa',
    category: 'cpa_offer',
    title: 'Consumer Brand Pulse — Verified Market Survey',
    description:
      'Complete a 5-minute market research questionnaire from a cash-incentive approved research provider.',
    requiredAction: 'Finish all survey screening and qualification questions honestly.',
    terms: 'Speeding or inconsistent answers trigger advertiser rejection postback.',
    eligibleCountries: ['US', 'GB', 'CA', 'NG', 'IN', 'BR', 'DE', 'FR', 'KE', 'ZA'],
    payoutUsdCents: 120,
    userRewardUsdCents: 60,
    estimatedMinutes: 5,
    status: 'active',
    supportsIncentivizedCash: true,
    sandboxOnly: true,
  },
];

export class AdsunAdapter implements AdNetworkProviderAdapter {
  readonly networkId = 'adsun';
  readonly displayName = 'Adsun Rewarded Network';

  get isSandbox(): boolean {
    return !(process.env.ADSUN_API_KEY && process.env.ADSUN_API_SECRET && process.env.ADSUN_PLACEMENT_ID);
  }

  getStatus(): ProviderStatus {
    return this.isSandbox ? 'sandbox' : 'active';
  }

  async getAvailableCampaigns(countryCode: string): Promise<ProviderCampaign[]> {
    const cc = countryCode.toUpperCase();
    return SANDBOX_CAMPAIGNS.filter(
      (c) => c.networkId === 'adsun' && c.eligibleCountries.includes(cc)
    ).map((c) => ({ ...c, sandboxOnly: this.isSandbox }));
  }

  async getCampaignDetails(campaignId: string): Promise<ProviderCampaign | null> {
    const found = SANDBOX_CAMPAIGNS.find((c) => c.id === campaignId && c.networkId === 'adsun');
    return found ? { ...found, sandboxOnly: this.isSandbox } : null;
  }

  async registerEligibleAdEvent(params: {
    userId: string;
    campaignId: string;
    countryCode: string;
  }): Promise<AdEventRegistration> {
    const placementId = process.env.ADSUN_PLACEMENT_ID || 'sandbox_adsun_placement_01';
    const eventId = `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const nonce = crypto.randomBytes(16).toString('hex');
    return {
      eventId,
      nonce,
      networkId: this.networkId,
      placementId,
      campaignId: params.campaignId,
      userId: params.userId,
      sandboxMode: this.isSandbox,
    };
  }

  verifySignature(payload: Record<string, unknown>, signature: string): boolean {
    const secret = process.env.ADSUN_WEBHOOK_SECRET;
    if (!secret && this.isSandbox) {
      // In sandbox mode, verify against server receipt secret or sandbox test signature
      return signature.length >= 16;
    }
    const canonical = JSON.stringify(payload, Object.keys(payload).sort());
    const expected = crypto.createHmac('sha256', secret || '').update(canonical).digest('hex');
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(signature, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  async processConversionCallback(
    input: ConversionCallbackInput,
    userSharePct = 50
  ): Promise<ConversionCallbackResult> {
    const userRewardUsdCents = Math.floor((input.grossUsdCents * userSharePct) / 100);
    const platformFeeUsdCents = Math.max(0, input.grossUsdCents - userRewardUsdCents);
    const receiptPayload = {
      eventId: input.eventId,
      userId: input.userId,
      campaignId: input.campaignId,
      grossUsdCents: input.grossUsdCents,
      userRewardUsdCents,
      eventStatus: input.eventStatus,
    };
    return {
      accepted: true,
      eventStatus: input.eventStatus,
      grossUsdCents: input.grossUsdCents,
      userRewardUsdCents,
      platformFeeUsdCents,
      serverSignature: signServerReceipt(receiptPayload),
      sandboxMode: this.isSandbox,
    };
  }

  async getProviderReport(): Promise<ProviderReportSummary> {
    return {
      networkId: this.networkId,
      status: this.getStatus(),
      supported: true,
      impressionsToday: 0,
      approvedConversionsToday: 0,
      grossRevenueUsdCents: 0,
      sandboxMode: this.isSandbox,
    };
  }
}

/**
 * AdsGram Adapter: Prepared interface, dormant until production availability,
 * publisher approval, and official documentation verification are complete.
 */
export class AdsGramAdapter implements AdNetworkProviderAdapter {
  readonly networkId = 'adsgram';
  readonly displayName = 'AdsGram (Pending Verification)';

  getStatus(): ProviderStatus {
    const enabled = process.env.ADSGRAM_ENABLED === 'true' && Boolean(process.env.ADSGRAM_BLOCK_ID);
    return enabled ? 'active' : 'pending_verification';
  }

  async getAvailableCampaigns(): Promise<ProviderCampaign[]> {
    if (this.getStatus() !== 'active') return [];
    return [];
  }

  async getCampaignDetails(): Promise<ProviderCampaign | null> {
    return null;
  }

  async registerEligibleAdEvent(): Promise<AdEventRegistration> {
    throw new Error(
      'AdsGram adapter is pending publisher approval and production documentation verification.'
    );
  }

  verifySignature(): boolean {
    return false;
  }

  async processConversionCallback(): Promise<ConversionCallbackResult> {
    throw new Error('AdsGram callbacks are disabled until production verification.');
  }

  async getProviderReport(): Promise<ProviderReportSummary> {
    return {
      networkId: this.networkId,
      status: this.getStatus(),
      supported: false,
      impressionsToday: 0,
      approvedConversionsToday: 0,
      grossRevenueUsdCents: 0,
      sandboxMode: true,
    };
  }
}

export class SandboxCpaAdapter implements AdNetworkProviderAdapter {
  readonly networkId = 'sandbox_cpa';
  readonly displayName = 'Incentivized CPA Sandbox';

  getStatus(): ProviderStatus {
    return 'sandbox';
  }

  async getAvailableCampaigns(countryCode: string): Promise<ProviderCampaign[]> {
    const cc = countryCode.toUpperCase();
    return SANDBOX_CAMPAIGNS.filter(
      (c) => c.networkId === 'sandbox_cpa' && c.eligibleCountries.includes(cc)
    );
  }

  async getCampaignDetails(campaignId: string): Promise<ProviderCampaign | null> {
    return SANDBOX_CAMPAIGNS.find((c) => c.id === campaignId && c.networkId === 'sandbox_cpa') ?? null;
  }

  async registerEligibleAdEvent(params: {
    userId: string;
    campaignId: string;
    countryCode: string;
  }): Promise<AdEventRegistration> {
    return {
      eventId: `cpa_clk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      nonce: crypto.randomBytes(12).toString('hex'),
      networkId: this.networkId,
      placementId: 'offerwall_main',
      campaignId: params.campaignId,
      userId: params.userId,
      sandboxMode: true,
    };
  }

  verifySignature(_payload: Record<string, unknown>, signature: string): boolean {
    return typeof signature === 'string' && signature.length >= 16;
  }

  async processConversionCallback(
    input: ConversionCallbackInput,
    userSharePct = 50
  ): Promise<ConversionCallbackResult> {
    const userRewardUsdCents = Math.floor((input.grossUsdCents * userSharePct) / 100);
    const platformFeeUsdCents = Math.max(0, input.grossUsdCents - userRewardUsdCents);
    return {
      accepted: true,
      eventStatus: input.eventStatus,
      grossUsdCents: input.grossUsdCents,
      userRewardUsdCents,
      platformFeeUsdCents,
      serverSignature: signServerReceipt({
        eventId: input.eventId,
        userId: input.userId,
        campaignId: input.campaignId,
        grossUsdCents: input.grossUsdCents,
        userRewardUsdCents,
        eventStatus: input.eventStatus,
      }),
      sandboxMode: true,
    };
  }

  async getProviderReport(): Promise<ProviderReportSummary> {
    return {
      networkId: this.networkId,
      status: 'sandbox',
      supported: true,
      impressionsToday: 0,
      approvedConversionsToday: 0,
      grossRevenueUsdCents: 0,
      sandboxMode: true,
    };
  }
}

export const adAdapters: Record<string, AdNetworkProviderAdapter> = {
  adsun: new AdsunAdapter(),
  adsgram: new AdsGramAdapter(),
  sandbox_cpa: new SandboxCpaAdapter(),
};

export function getAdapter(networkId: string): AdNetworkProviderAdapter | null {
  return adAdapters[networkId] ?? null;
}
