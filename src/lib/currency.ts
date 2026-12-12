export interface CurrencyOption {
  code: string;
  symbol: string;
  rateFromUsd: number;
  countryCode: string;
  countryName: string;
}

export const SUPPORTED_COUNTRIES: CurrencyOption[] = [
  { code: 'USD', symbol: '$', rateFromUsd: 1, countryCode: 'US', countryName: 'United States' },
  { code: 'NGN', symbol: '₦', rateFromUsd: 1580, countryCode: 'NG', countryName: 'Nigeria' },
  { code: 'GBP', symbol: '£', rateFromUsd: 0.79, countryCode: 'GB', countryName: 'United Kingdom' },
  { code: 'EUR', symbol: '€', rateFromUsd: 0.92, countryCode: 'DE', countryName: 'Germany / EU' },
  { code: 'CAD', symbol: 'C$', rateFromUsd: 1.38, countryCode: 'CA', countryName: 'Canada' },
  { code: 'KES', symbol: 'KSh ', rateFromUsd: 129, countryCode: 'KE', countryName: 'Kenya' },
  { code: 'GHS', symbol: 'GH₵', rateFromUsd: 15.2, countryCode: 'GH', countryName: 'Ghana' },
  { code: 'ZAR', symbol: 'R', rateFromUsd: 18.1, countryCode: 'ZA', countryName: 'South Africa' },
  { code: 'INR', symbol: '₹', rateFromUsd: 84.5, countryCode: 'IN', countryName: 'India' },
  { code: 'BRL', symbol: 'R$', rateFromUsd: 5.75, countryCode: 'BR', countryName: 'Brazil' },
];

export function formatUsdCents(cents: number): string {
  const safe = Number.isFinite(cents) ? cents : 0;
  return `$${(safe / 100).toFixed(2)}`;
}

export function formatDisplayCurrency(
  usdCents: number,
  displayCurrency: string,
  customRate?: number
): string {
  const safe = Number.isFinite(usdCents) ? usdCents : 0;
  const usd = safe / 100;
  const matched = SUPPORTED_COUNTRIES.find((c) => c.code === displayCurrency);
  const rate = customRate ?? matched?.rateFromUsd ?? 1;
  const symbol = matched?.symbol ?? `${displayCurrency} `;
  const converted = usd * rate;
  if (rate >= 100) {
    return `${symbol}${Math.round(converted).toLocaleString('en-US')}`;
  }
  return `${symbol}${converted.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatTimestamp(ts: unknown): string {
  if (!ts) return 'Just now';
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate().toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (ts instanceof Date) {
    return ts.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (typeof ts === 'string') {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return 'Just now';
}

export function toDateSafe(ts: unknown): Date {
  if (!ts) return new Date();
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate();
  }
  if (ts instanceof Date) return ts;
  if (typeof ts === 'string') {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}
