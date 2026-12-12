import crypto from 'node:crypto';
import { adminPasscodeStore } from './adminPasscode.ts';

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  return process.env.TELEGRAM_WEBHOOK_SECRET || process.env.ADSUN_WEBHOOK_SECRET || EPHEMERAL_SIGNING_KEY;
}

export interface VerifiedTelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
}

export interface TelegramInitDataResult {
  valid: boolean;
  sandboxMode: boolean;
  authDate: number;
  user?: VerifiedTelegramUser;
  startParam?: string;
  error?: string;
}

/**
 * Verifies Telegram Mini App initData per Telegram's documented HMAC-SHA256 procedure:
 * secret_key = HMAC_SHA256("WebAppData", bot_token)
 * hash = HMAC_SHA256(secret_key, data_check_string)
 */
export function verifyTelegramInitData(
  initDataRaw: string,
  options?: { botToken?: string; maxAgeSeconds?: number; allowSandbox?: boolean }
): TelegramInitDataResult {
  const maxAge = options?.maxAgeSeconds ?? 86400;
  const botToken = options?.botToken ?? process.env.TELEGRAM_BOT_TOKEN;

  if (!initDataRaw || typeof initDataRaw !== 'string') {
    return { valid: false, sandboxMode: false, authDate: 0, error: 'Missing initData payload' };
  }

  const params = new URLSearchParams(initDataRaw);
  const receivedHash = params.get('hash');
  const authDateStr = params.get('auth_date');
  const userJson = params.get('user');
  const startParam = params.get('start_param') ?? undefined;

  if (!receivedHash || !authDateStr || !userJson) {
    return { valid: false, sandboxMode: false, authDate: 0, error: 'Incomplete initData fields' };
  }

  const authDate = Number(authDateStr);
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { valid: false, sandboxMode: false, authDate: 0, error: 'Invalid auth_date' };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (nowSeconds - authDate > maxAge) {
    return { valid: false, sandboxMode: false, authDate, error: 'initData expired' };
  }

  let parsedUser: VerifiedTelegramUser;
  try {
    parsedUser = JSON.parse(userJson) as VerifiedTelegramUser;
    if (!parsedUser || typeof parsedUser.id !== 'number' || !parsedUser.first_name) {
      return { valid: false, sandboxMode: false, authDate, error: 'Invalid Telegram user object' };
    }
  } catch {
    return { valid: false, sandboxMode: false, authDate, error: 'Malformed user JSON' };
  }

  if (!botToken) {
    if (options?.allowSandbox) {
      return {
        valid: true,
        sandboxMode: true,
        authDate,
        user: parsedUser,
        startParam,
      };
    }
    return {
      valid: false,
      sandboxMode: false,
      authDate,
      error: 'TELEGRAM_BOT_TOKEN is not configured on the server',
    };
  }

  const pairs: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      pairs.push(`${key}=${value}`);
    }
  });
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const a = Buffer.from(computedHash, 'hex');
  const b = Buffer.from(receivedHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, sandboxMode: false, authDate, error: 'HMAC signature mismatch' };
  }

  return {
    valid: true,
    sandboxMode: false,
    authDate,
    user: parsedUser,
    startParam,
  };
}

/**
 * Generates deterministic Telegram-compatible initData strictly for Sandbox / Automated Tests
 * using a test token or sandbox key.
 */
export function buildSignedTestInitData(
  user: VerifiedTelegramUser,
  botToken: string,
  authDateSeconds?: number,
  startParam?: string
): string {
  const authDate = String(authDateSeconds ?? Math.floor(Date.now() / 1000));
  const params = new URLSearchParams();
  params.set('auth_date', authDate);
  params.set('user', JSON.stringify(user));
  if (startParam) {
    params.set('start_param', startParam);
  }
  const pairs: string[] = [];
  params.forEach((value, key) => pairs.push(`${key}=${value}`));
  pairs.sort();
  const dataCheckString = pairs.join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

export function signServerReceipt(payload: Record<string, unknown>, secretOverride?: string): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return crypto
    .createHmac('sha256', secretOverride || getSigningSecret())
    .update(canonical)
    .digest('hex');
}

export function verifyServerReceipt(
  payload: Record<string, unknown>,
  signatureHex: string,
  secretOverride?: string
): boolean {
  if (!signatureHex || typeof signatureHex !== 'string') return false;
  const expected = signServerReceipt(payload, secretOverride);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signatureHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class ReplayGuard {
  private seen = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs = 24 * 60 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }

  consume(key: string): boolean {
    const now = Date.now();
    this.prune(now);
    if (this.seen.has(key)) {
      return false;
    }
    this.seen.set(key, now + this.ttlMs);
    return true;
  }

  has(key: string): boolean {
    const exp = this.seen.get(key);
    if (!exp) return false;
    if (exp < Date.now()) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  private prune(now: number) {
    if (this.seen.size < 500) return;
    for (const [k, exp] of this.seen.entries()) {
      if (exp < now) this.seen.delete(k);
    }
  }
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  allow(key: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= this.maxRequests) {
      this.buckets.set(key, timestamps);
      return false;
    }
    timestamps.push(now);
    this.buckets.set(key, timestamps);
    return true;
  }
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && cachedCerts.expiresAt > Date.now()) {
    return cachedCerts.certs;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error('Failed to fetch Firebase public signing certificates');
  }
  const certs = (await res.json()) as Record<string, string>;
  cachedCerts = { certs, expiresAt: Date.now() + 3600_000 };
  return certs;
}

export async function verifyFirebaseUserBearer(
  authHeader: string | undefined,
  expectedProjectId: string
): Promise<{ ok: boolean; email?: string; emailVerified?: boolean; uid?: string; error?: string }> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, error: 'Missing Bearer token' };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, error: 'Malformed JWT' };
  }

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      email?: string;
      email_verified?: boolean;
    };

    if (header.alg !== 'RS256' || !header.kid) {
      return { ok: false, error: 'Unsupported token algorithm' };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) {
      return { ok: false, error: 'Token expired' };
    }
    if (
      payload.aud !== expectedProjectId ||
      payload.iss !== `https://securetoken.google.com/${expectedProjectId}`
    ) {
      return { ok: false, error: 'Invalid token audience or issuer' };
    }

    const certs = await getFirebasePublicCerts();
    const pem = certs[header.kid];
    if (!pem) {
      return { ok: false, error: 'Unknown signing key' };
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    const sigValid = verifier.verify(pem, Buffer.from(parts[2], 'base64url'));
    if (!sigValid) {
      return { ok: false, error: 'Invalid JWT signature' };
    }

    return {
      ok: true,
      email: payload.email,
      emailVerified: Boolean(payload.email_verified),
      uid: payload.sub,
    };
  } catch {
    return { ok: false, error: 'Token verification error' };
  }
}

export async function verifyFirebaseAdminBearer(
  authHeader: string | undefined,
  expectedProjectId: string,
  adminSessionHeader?: string
): Promise<{ ok: boolean; email?: string; uid?: string; error?: string }> {
  const userCheck = await verifyFirebaseUserBearer(authHeader, expectedProjectId);
  if (!userCheck.ok) {
    return userCheck;
  }

  const sessionCheck = adminPasscodeStore.verifySessionToken(adminSessionHeader, userCheck.uid);

  if (adminPasscodeStore.isConfigured()) {
    if (!sessionCheck.ok) {
      return { ok: false, error: sessionCheck.error || 'Admin password unlock required' };
    }
    return { ok: true, email: userCheck.email, uid: userCheck.uid };
  }

  if (sessionCheck.ok) {
    return { ok: true, email: userCheck.email, uid: userCheck.uid };
  }

  const allowedAdminEmail = (
    process.env.ADMIN_BOOTSTRAP_EMAIL || 'onwuchiegbe@gmail.com'
  ).toLowerCase();
  if (!userCheck.emailVerified || userCheck.email?.toLowerCase() !== allowedAdminEmail) {
    return { ok: false, error: 'Admin privileges required' };
  }

  return { ok: true, email: userCheck.email, uid: userCheck.uid };
}

