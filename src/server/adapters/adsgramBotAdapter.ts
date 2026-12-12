import crypto from 'node:crypto';

export interface AdsGramBotAdResponse {
  text_html: string;
  click_url: string;
  button_name: string;
  image_url?: string;
  button_reward_name: string;
  reward_url: string;
}

export interface AdsGramAdapterConfig {
  rewardAmountUsdCents: number;
  minWatchSeconds: number;
  sessionTtlSeconds: number;
  maxClaimsPerHourPerUser: number;
  userIdParamCandidates: string[];
  claimIdParamCandidates: string[];
  requireConfiguredSecret: boolean;
}

export interface ParsedAdsGramCallback {
  validFormat: boolean;
  telegramUserId: string | null;
  claimReference: string | null;
  providedSecret: string | null;
  rawParams: Record<string, string>;
  error?: string;
}

export function normalizeAdsGramBlockId(rawBlockId: string): string {
  // AdsGram Bot API requires the numeric Block ID without the 'bot-' prefix
  return rawBlockId.trim().replace(/^bot-/i, '');
}

export class AdsGramBotAdapter {
  public config: AdsGramAdapterConfig;

  constructor(initialConfig?: Partial<AdsGramAdapterConfig>) {
    this.config = {
      rewardAmountUsdCents: initialConfig?.rewardAmountUsdCents ?? 2, // $0.02 default per verified bot ad
      minWatchSeconds: initialConfig?.minWatchSeconds ?? 3,
      sessionTtlSeconds: initialConfig?.sessionTtlSeconds ?? 3600, // AdsGram reward_url is valid for 1 hour
      maxClaimsPerHourPerUser: initialConfig?.maxClaimsPerHourPerUser ?? 20,
      userIdParamCandidates: initialConfig?.userIdParamCandidates ?? [
        process.env.ADSGRAM_USER_ID_PARAM || 'userid',
        'telegramId',
        'tgid',
        'user_id',
      ],
      claimIdParamCandidates: initialConfig?.claimIdParamCandidates ?? [
        process.env.ADSGRAM_CLAIM_ID_PARAM || 'claim_id',
        'record_id',
        'reward_id',
        'event_id',
        'cid',
      ],
      requireConfiguredSecret:
        initialConfig?.requireConfiguredSecret ?? Boolean(process.env.ADSGRAM_REWARD_SECRET),
    };
  }

  get isLiveConfigured(): boolean {
    return Boolean(process.env.ADSGRAM_TOKEN && process.env.ADSGRAM_BLOCK_ID);
  }

  /**
   * Fetches a live ad from AdsGram's documented Bot API:
   * GET https://api.adsgram.ai/advbot?tgid={TELEGRAM_USER_ID}&blockid={BLOCK_ID}&language={LANGUAGE}&token={ADSGRAM_TOKEN}
   */
  async fetchBotAd(params: {
    telegramUserId: string;
    language?: string;
    appBaseUrl?: string;
    sandboxFallback?: boolean;
  }): Promise<{
    ad: AdsGramBotAdResponse;
    blockId: string;
    sandboxMode: boolean;
  }> {
    const tgid = String(params.telegramUserId).trim();
    if (!/^\d+$/.test(tgid)) {
      throw new Error('Invalid numeric Telegram user ID.');
    }

    const token = process.env.ADSGRAM_TOKEN;
    const rawBlockId = process.env.ADSGRAM_BLOCK_ID;
    const language = (params.language || 'en').slice(0, 8);

    if (token && rawBlockId) {
      const numericBlockId = normalizeAdsGramBlockId(rawBlockId);
      const url = new URL('https://api.adsgram.ai/advbot');
      url.searchParams.set('tgid', tgid);
      url.searchParams.set('blockid', numericBlockId);
      url.searchParams.set('language', language);
      url.searchParams.set('token', token);

      const res = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`AdsGram advbot API returned HTTP ${res.status}`);
      }
      const payload = (await res.json()) as Partial<AdsGramBotAdResponse>;
      if (!payload.click_url || !payload.reward_url || !payload.text_html) {
        throw new Error('AdsGram advbot returned an incomplete or empty ad response.');
      }
      return {
        ad: {
          text_html: payload.text_html,
          click_url: payload.click_url,
          button_name: payload.button_name || 'Visit Sponsor',
          image_url: payload.image_url,
          button_reward_name: payload.button_reward_name || 'Claim Reward',
          reward_url: payload.reward_url,
        },
        blockId: numericBlockId,
        sandboxMode: false,
      };
    }

    if (!params.sandboxFallback) {
      throw new Error(
        'ADSGRAM_TOKEN and ADSGRAM_BLOCK_ID are not configured on the server.'
      );
    }

    // Clearly labelled Sandbox Mode for local testing when AdsGram credentials are absent
    const baseUrl = params.appBaseUrl || 'http://localhost:3000';
    const sandboxClaimId = `sbx_${crypto.randomBytes(8).toString('hex')}`;
    const secretQuery = process.env.ADSGRAM_REWARD_SECRET
      ? `&secret=${encodeURIComponent(process.env.ADSGRAM_REWARD_SECRET)}`
      : '';
    return {
      ad: {
        text_html:
          '<b>[SANDBOX AD] Partner Fintech Spotlight</b>\nSponsored preview message. Click the sponsor link first, then click Claim Reward within 1 hour.',
        click_url: `${baseUrl}/?adsgram_sandbox_click=${sandboxClaimId}`,
        button_name: 'Open Sponsor Link (Sandbox)',
        button_reward_name: 'Claim Reward (Sandbox)',
        reward_url: `${baseUrl}/api/adsgram/reward?userid=${encodeURIComponent(tgid)}&claim_id=${sandboxClaimId}${secretQuery}`,
      },
      blockId: normalizeAdsGramBlockId(rawBlockId || '000000'),
      sandboxMode: true,
    };
  }

  /**
   * Parses an incoming AdsGram Reward URL HTTP callback.
   * Uses configurable parameter candidates rather than inventing undocumented headers/signatures.
   */
  parseRewardCallback(
    query: Record<string, unknown>,
    body?: Record<string, unknown>
  ): ParsedAdsGramCallback {
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries(query || {})) {
      if (typeof v === 'string') merged[k] = v;
      else if (Array.isArray(v) && typeof v[0] === 'string') merged[k] = v[0];
    }
    if (body && typeof body === 'object') {
      for (const [k, v] of Object.entries(body)) {
        if (typeof v === 'string' || typeof v === 'number') {
          merged[k] = String(v);
        }
      }
    }

    let telegramUserId: string | null = null;
    for (const key of this.config.userIdParamCandidates) {
      const candidate = merged[key];
      if (candidate && /^\d+$/.test(candidate.trim())) {
        telegramUserId = candidate.trim();
        break;
      }
    }

    if (!telegramUserId) {
      return {
        validFormat: false,
        telegramUserId: null,
        claimReference: null,
        providedSecret: merged.secret || null,
        rawParams: merged,
        error: `Missing or non-numeric Telegram user ID parameter (checked: ${this.config.userIdParamCandidates.join(', ')}).`,
      };
    }

    let claimReference: string | null = null;
    for (const key of this.config.claimIdParamCandidates) {
      const candidate = merged[key];
      if (candidate && candidate.trim().length > 0 && candidate.trim().length <= 128) {
        claimReference = candidate.trim();
        break;
      }
    }

    return {
      validFormat: true,
      telegramUserId,
      claimReference,
      providedSecret: merged.secret || null,
      rawParams: merged,
    };
  }

  verifyConfiguredSecret(providedSecret: string | null): boolean {
    const expected = process.env.ADSGRAM_REWARD_SECRET;
    if (!expected) return true;
    if (!providedSecret) return false;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(providedSecret, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  verifyAllowedIp(clientIp: string): boolean {
    const rawAllowlist = process.env.ADSGRAM_ALLOWED_IPS;
    if (!rawAllowlist || !rawAllowlist.trim()) return true;
    const allowed = rawAllowlist
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return allowed.includes(clientIp.trim());
  }
}

export const adsGramBotAdapter = new AdsGramBotAdapter();
