import crypto from 'node:crypto';

export type AdminPasscodeMode = 'env' | 'claimed' | 'unclaimed';

interface ClaimedHashRecord {
  saltHex: string;
  hashHex: string;
  claimedAt: string;
  claimedByUid: string;
}

interface AdminSessionPayload {
  uid: string;
  role: 'admin';
  iat: number;
  exp: number;
}

const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours
const TOKEN_PREFIX = 'efadm';

// Process-scoped secret fallback (never persisted to disk or .env.example)
const fallbackSessionSecret = crypto.randomBytes(32);

function getSessionSecret(): Buffer {
  const envSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  return fallbackSessionSecret;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

class AdminPasscodeManager {
  private claimedRecord: ClaimedHashRecord | null = null;

  getMode(): AdminPasscodeMode {
    if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim().length > 0) {
      return 'env';
    }
    if (this.claimedRecord) {
      return 'claimed';
    }
    return 'unclaimed';
  }

  isConfigured(): boolean {
    return this.getMode() !== 'unclaimed';
  }

  getStatus() {
    const mode = this.getMode();
    return {
      configured: mode !== 'unclaimed',
      mode,
      envOverride: mode === 'env',
      claimedAt: this.claimedRecord?.claimedAt ?? null,
    };
  }

  claimInitialPasscode(
    password: string,
    claimedByUid: string
  ): { ok: true; token: string; expiresAt: string; mode: AdminPasscodeMode } | { ok: false; httpStatus: number; error: string } {
    if (this.getMode() !== 'unclaimed') {
      return {
        ok: false,
        httpStatus: 409,
        error: 'Admin password is already configured. Please enter the existing admin password.',
      };
    }

    if (typeof password !== 'string' || password.trim().length < 6 || password.length > 128) {
      return {
        ok: false,
        httpStatus: 400,
        error: 'Admin password must be between 6 and 128 characters.',
      };
    }

    const salt = crypto.randomBytes(16);
    const derived = crypto.scryptSync(password, salt, 64);

    this.claimedRecord = {
      saltHex: salt.toString('hex'),
      hashHex: derived.toString('hex'),
      claimedAt: new Date().toISOString(),
      claimedByUid,
    };

    const issued = this.issueSessionToken(claimedByUid);
    return {
      ok: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      mode: 'claimed',
    };
  }

  verifyPasscode(
    password: string,
    uid: string
  ): { ok: true; token: string; expiresAt: string; mode: AdminPasscodeMode } | { ok: false; httpStatus: number; error: string } {
    if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
      return {
        ok: false,
        httpStatus: 400,
        error: 'Please enter a valid admin password.',
      };
    }

    const mode = this.getMode();
    if (mode === 'unclaimed') {
      return {
        ok: false,
        httpStatus: 409,
        error: 'Admin password has not been set up yet. Complete first-run setup first.',
      };
    }

    let matched = false;
    if (mode === 'env') {
      const configured = process.env.ADMIN_PASSWORD || '';
      matched = crypto.timingSafeEqual(sha256Buffer(password), sha256Buffer(configured));
    } else if (this.claimedRecord) {
      const salt = Buffer.from(this.claimedRecord.saltHex, 'hex');
      const expectedHash = Buffer.from(this.claimedRecord.hashHex, 'hex');
      const actualHash = crypto.scryptSync(password, salt, 64);
      matched =
        expectedHash.length === actualHash.length &&
        crypto.timingSafeEqual(actualHash, expectedHash);
    }

    if (!matched) {
      return {
        ok: false,
        httpStatus: 401,
        error: 'Incorrect admin password.',
      };
    }

    const issued = this.issueSessionToken(uid);
    return {
      ok: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      mode,
    };
  }

  issueSessionToken(uid: string): { token: string; expiresAt: string } {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + SESSION_TTL_SECONDS;
    const payload: AdminSessionPayload = {
      uid,
      role: 'admin',
      iat: nowSec,
      exp: expSec,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', getSessionSecret())
      .update(payloadB64)
      .digest('base64url');
    return {
      token: `${TOKEN_PREFIX}.${payloadB64}.${sigB64}`,
      expiresAt: new Date(expSec * 1000).toISOString(),
    };
  }

  verifySessionToken(
    token: string | undefined,
    expectedUid?: string
  ): { ok: boolean; uid?: string; error?: string } {
    if (!token || typeof token !== 'string') {
      return { ok: false, error: 'Missing admin session token.' };
    }
    const parts = token.trim().split('.');
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
      return { ok: false, error: 'Malformed admin session token.' };
    }
    const [, payloadB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(payloadB64)
      .digest();
    let providedSig: Buffer;
    try {
      providedSig = Buffer.from(sigB64, 'base64url');
    } catch {
      return { ok: false, error: 'Invalid admin session signature encoding.' };
    }
    if (
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig)
    ) {
      return { ok: false, error: 'Invalid admin session signature.' };
    }

    try {
      const payload = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8')
      ) as Partial<AdminSessionPayload>;
      const nowSec = Math.floor(Date.now() / 1000);
      if (
        payload.role !== 'admin' ||
        typeof payload.uid !== 'string' ||
        typeof payload.exp !== 'number' ||
        payload.exp <= nowSec
      ) {
        return { ok: false, error: 'Admin session expired.' };
      }
      if (expectedUid && payload.uid !== expectedUid) {
        return { ok: false, error: 'Admin session does not match authenticated user.' };
      }
      return { ok: true, uid: payload.uid };
    } catch {
      return { ok: false, error: 'Invalid admin session payload.' };
    }
  }

  resetForTests() {
    this.claimedRecord = null;
  }
}

export const adminPasscodeStore = new AdminPasscodeManager();
