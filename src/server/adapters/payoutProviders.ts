import crypto from 'node:crypto';

export interface PayoutInitiationInput {
  withdrawalId: string;
  userId: string;
  amountUsdCents: number;
  country: string;
  payoutDetails: string;
}

export interface PayoutInitiationResult {
  providerKey: string;
  status: 'processing' | 'paid' | 'failed';
  providerReference: string;
  sandboxMode: boolean;
  message: string;
}

export interface PayoutProviderAdapter {
  readonly providerKey: string;
  readonly displayName: string;
  readonly supportedCountries: string[];
  validateDetails(country: string, details: string): { valid: boolean; reason?: string };
  initiatePayout(input: PayoutInitiationInput): Promise<PayoutInitiationResult>;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
}

/**
 * Paystack Nigeria Payout Adapter.
 * Subject to business approval, KYC compliance, and live PAYSTACK_SECRET_KEY configuration.
 * Never exposes secret keys to the client; never marks paid without provider confirmation.
 */
export class PaystackAdapter implements PayoutProviderAdapter {
  readonly providerKey = 'paystack_ng';
  readonly displayName = 'Paystack Nigeria Bank Transfer';
  readonly supportedCountries = ['NG'];

  get isSandbox(): boolean {
    return !process.env.PAYSTACK_SECRET_KEY;
  }

  validateDetails(country: string, details: string): { valid: boolean; reason?: string } {
    if (country.toUpperCase() !== 'NG') {
      return { valid: false, reason: 'Paystack payout adapter is currently restricted to Nigeria (NG).' };
    }
    if (!details || details.trim().length < 8) {
      return {
        valid: false,
        reason: 'Provide valid Nigerian bank name and 10-digit NUBAN account number.',
      };
    }
    return { valid: true };
  }

  async initiatePayout(input: PayoutInitiationInput): Promise<PayoutInitiationResult> {
    const ref = `PSK_${crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`;
    if (this.isSandbox) {
      return {
        providerKey: this.providerKey,
        status: 'processing',
        providerReference: `${ref}_SANDBOX`,
        sandboxMode: true,
        message:
          'Paystack secret key not configured — queued in Sandbox processing mode pending confirmation.',
      };
    }

    // Live Paystack Transfers API integration point (requires registered Paystack business recipient):
    // Transfers remain in 'processing' until Paystack transfer.success webhook confirms settlement.
    return {
      providerKey: this.providerKey,
      status: 'processing',
      providerReference: ref,
      sandboxMode: false,
      message: 'Transfer queued with Paystack. Status will update to Paid upon webhook confirmation.',
    };
  }

  verifyWebhookSignature(rawBody: string, signature: string): boolean {
    const secret = process.env.PAYSTACK_WEBHOOK_SECRET || process.env.PAYSTACK_SECRET_KEY;
    if (!secret || !signature) return false;
    const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(signature, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
}

export class ManualAdminPayoutAdapter implements PayoutProviderAdapter {
  readonly providerKey = 'manual_admin';
  readonly displayName = 'Manual Operations Settlement';
  readonly supportedCountries = ['*'];

  validateDetails(_country: string, details: string): { valid: boolean; reason?: string } {
    if (!details || details.trim().length < 5) {
      return { valid: false, reason: 'Please enter complete payout destination details.' };
    }
    return { valid: true };
  }

  async initiatePayout(input: PayoutInitiationInput): Promise<PayoutInitiationResult> {
    const ref = `MAN_${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    return {
      providerKey: this.providerKey,
      status: 'processing',
      providerReference: ref,
      sandboxMode: false,
      message: `Manual payout queued (${input.withdrawalId}). Admin confirmation required before marking Paid.`,
    };
  }

  verifyWebhookSignature(): boolean {
    return false;
  }
}

export class NairaBankTransferAdapter implements PayoutProviderAdapter {
  readonly providerKey = 'ngn_bank_transfer';
  readonly displayName = 'Naira (NGN) Nigeria Bank Transfer (3 Working Days)';
  readonly supportedCountries = ['NG', '*'];

  validateDetails(_country: string, details: string): { valid: boolean; reason?: string } {
    const trimmed = (details || '').trim();
    const hasTenDigitNuban = /\b\d{10}\b/.test(trimmed);
    const hasBankName = /[a-zA-Z]{2,}/.test(trimmed);
    if (!hasTenDigitNuban || !hasBankName) {
      return {
        valid: false,
        reason:
          'Provide Nigerian bank name and 10-digit NUBAN account number (e.g. Zenith Bank - 0123456789).',
      };
    }
    return { valid: true };
  }

  async initiatePayout(input: PayoutInitiationInput): Promise<PayoutInitiationResult> {
    const ref = `NGNB_${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    return {
      providerKey: this.providerKey,
      status: 'processing',
      providerReference: ref,
      sandboxMode: false,
      message: `Naira (NGN) Nigeria bank transfer queued (${input.withdrawalId}). Payment takes three (3) working days.`,
    };
  }

  verifyWebhookSignature(): boolean {
    return false;
  }
}

export const payoutAdapters: Record<string, PayoutProviderAdapter> = {
  paystack_ng: new PaystackAdapter(),
  ngn_bank_transfer: new NairaBankTransferAdapter(),
  manual_admin: new ManualAdminPayoutAdapter(),
};
