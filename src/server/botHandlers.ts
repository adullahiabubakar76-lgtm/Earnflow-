import type { AdsGramRewardTransaction } from './adsgramStore.ts';

export interface TelegramBotResponse {
  text: string;
  action?: 'FETCH_ADSGRAM_AD' | 'SHOW_BALANCE' | 'SHOW_TRANSACTIONS' | 'CHECK_CLAIM_STATUS';
  reply_markup?: {
    inline_keyboard: Array<
      Array<{ text: string; web_app?: { url: string }; url?: string; callback_data?: string }>
    >;
  };
}

export const WELCOME_MESSAGE =
  'Welcome to EarnFlow!\n\n' +
  'Earn rewards by completing eligible advertising activities and approved offers. Track your earnings, invite friends and request withdrawals from your personal dashboard.\n\n' +
  'Click • Complete • Earn.';

export const TELEGRAM_BOT_COMMANDS = [
  { command: 'start', description: 'Welcome & Mini App menu' },
  { command: 'watch', description: 'Watch an AdsGram advertisement' },
  { command: 'claim', description: 'Check ad reward claim status' },
  { command: 'balance', description: 'Check My Balance' },
  { command: 'transactions', description: 'Recent ad reward transactions' },
  { command: 'dashboard', description: 'Earnings summary' },
  { command: 'earn', description: 'Rewarded ads & CPA offers' },
  { command: 'wallet', description: 'Wallet & ledger' },
  { command: 'referrals', description: 'Invite friends (5% commission)' },
  { command: 'withdraw', description: 'Cash withdrawal info' },
  { command: 'support', description: 'Support & disputes' },
  { command: 'help', description: 'Command reference' },
] as const;

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '169.254.169.254'
  ) {
    return true;
  }
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts;
    if (a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function validatePublicAppOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || isPrivateOrBlockedHost(parsed.hostname)) return null;
    if (parsed.hostname === 'earnflow.example.com') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildTelegramMenuButtonPayload(appUrl: string, text = 'Open EarnFlow') {
  const origin = validatePublicAppOrigin(appUrl);
  if (!origin) return null;
  return {
    menu_button: {
      type: 'web_app' as const,
      text: text.slice(0, 32) || 'Open EarnFlow',
      web_app: { url: origin },
    },
  };
}

export function sanitizeReplyMarkupForTelegram(
  replyMarkup?: TelegramBotResponse['reply_markup']
): TelegramBotResponse['reply_markup'] | undefined {
  if (!replyMarkup?.inline_keyboard) return undefined;
  const sanitizedRows = replyMarkup.inline_keyboard
    .map((row) =>
      row.filter((btn) => {
        if (btn.callback_data) return true;
        if (btn.url) return btn.url.startsWith('https://');
        if (btn.web_app?.url) return btn.web_app.url.startsWith('https://');
        return false;
      })
    )
    .filter((row) => row.length > 0);
  return sanitizedRows.length > 0 ? { inline_keyboard: sanitizedRows } : undefined;
}

export function handleTelegramCommand(
  commandRaw: string,
  options: {
    appUrl: string;
    botUsername: string;
    referralCode: string;
    availableUsd?: string;
    pendingUsd?: string;
    botBalanceUsd?: string;
    botTotalEarnedUsd?: string;
    approvedWithdrawableUsd?: string;
    pendingRevenueUsd?: string;
    recentAdsGramTx?: AdsGramRewardTransaction[];
    activeAdsGramSessions?: number;
  }
): TelegramBotResponse {
  const command = commandRaw.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
  const miniAppUrl = options.appUrl;
  const referralLink = `https://t.me/${options.botUsername}?start=${options.referralCode}`;

  const defaultKeyboard = [
    [{ text: 'Launch EarnFlow Mini App', web_app: { url: miniAppUrl } }],
    [
      { text: 'Watch Advertisement', callback_data: 'watch_ad' },
      { text: 'My Balance', callback_data: 'my_balance' },
    ],
    [
      { text: 'Transaction History', callback_data: 'tx_history' },
      { text: 'Claim Status', callback_data: 'claim_status' },
    ],
    [
      { text: 'Invite Friends (5% Commission)', url: referralLink },
      { text: 'Support', callback_data: 'support_menu' },
    ],
    [
      { text: 'Terms of Service', url: `${miniAppUrl}?legal=terms` },
      { text: 'Privacy Policy', url: `${miniAppUrl}?legal=privacy` },
    ],
  ];

  switch (command) {
    case '/start':
      return {
        text: `${WELCOME_MESSAGE}\n\nYour referral link:\n${referralLink}`,
        reply_markup: { inline_keyboard: defaultKeyboard },
      };
    case '/watch':
    case 'watch_ad':
      return {
        text: 'Loading an eligible AdsGram advertisement...',
        action: 'FETCH_ADSGRAM_AD',
      };
    case '/claim':
    case 'claim_status': {
      const activeCount = options.activeAdsGramSessions ?? 0;
      const latestCompleted = (options.recentAdsGramTx ?? []).find(
        (t) => t.status === 'completed'
      );
      const statusText =
        activeCount > 0
          ? `You have ${activeCount} active ad session(s) valid for 1 hour.\n\nTo claim:\n1. Click the sponsored advertisement button in the ad message first.\n2. Return to the bot and click the Claim Reward button.\n\nYour activity is verified and enters Approved Withdrawable balance once AdsGram net revenue is confirmed (50/50 share).`
          : latestCompleted
          ? `Your last verified claim (${latestCompleted.claimReference}) was recorded on ${new Date(latestCompleted.createdAt).toLocaleString()}.\n\nApproved Withdrawable Balance: ${options.approvedWithdrawableUsd ?? options.botBalanceUsd ?? '$0.00'}`
          : 'No active ad session found. Tap "Watch Advertisement" or send /watch to view an eligible ad first.';
      return {
        text: `Reward Claim Status\n\n${statusText}`,
        action: 'CHECK_CLAIM_STATUS',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Watch Advertisement', callback_data: 'watch_ad' }],
            [{ text: 'My Balance', callback_data: 'my_balance' }],
          ],
        },
      };
    }
    case '/balance':
    case 'my_balance':
      return {
        text:
          `My EarnFlow Balance (50/50 Approved Net Revenue)\n\n` +
          `Available to Withdraw: ${options.approvedWithdrawableUsd ?? options.botBalanceUsd ?? options.availableUsd ?? '$0.00'}\n` +
          `Pending Approval: ${options.pendingRevenueUsd ?? options.pendingUsd ?? '$0.00'}\n` +
          `Total Earned (Lifetime): ${options.botTotalEarnedUsd ?? '$0.00'}\n\n` +
          `Note: Only network-approved rewards can be withdrawn.`,
        action: 'SHOW_BALANCE',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Watch Advertisement', callback_data: 'watch_ad' }],
            [{ text: 'Transaction History', callback_data: 'tx_history' }],
            [{ text: 'Open Mini App Wallet', web_app: { url: `${miniAppUrl}?tab=wallet` } }],
          ],
        },
      };
    case '/dashboard':
      return {
        text: `EarnFlow Dashboard\n\nAvailable (Approved): ${options.approvedWithdrawableUsd ?? options.availableUsd ?? '$0.00'}\nPending Approval: ${options.pendingRevenueUsd ?? options.pendingUsd ?? '$0.00'}\n\nOpen the Mini App for AdsGram & Adsun revenue attribution.`,
        reply_markup: { inline_keyboard: defaultKeyboard },
      };
    case '/earn':
      return {
        text: 'Eligible Earning Activities\n\n1. Watch Telegram Bot Ads (AdsGram)\n2. Opt-in Rewarded Ads (Adsun)\n3. Verified CPA Offers & Sponsored Tasks\n\nTap "Watch Advertisement" right here or open the Mini App Earn Hub.',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Watch Advertisement', callback_data: 'watch_ad' }],
            [{ text: 'Open Earn Hub', web_app: { url: `${miniAppUrl}?tab=earn` } }],
          ],
        },
      };
    case '/wallet':
      return {
        text: `Cash Rewards Wallet\n\nAvailable (Approved): ${options.approvedWithdrawableUsd ?? options.availableUsd ?? '$0.00'}\nPending Approval: ${options.pendingRevenueUsd ?? options.pendingUsd ?? '$0.00'}\n\nRewards enter Available balance strictly after network revenue approval (50% user share).`,
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Transaction History', callback_data: 'tx_history' }],
            [{ text: 'Open Wallet', web_app: { url: `${miniAppUrl}?tab=wallet` } }],
          ],
        },
      };
    case '/referrals':
      return {
        text: `EarnFlow Referral Program\n\nEarn 5% of platform net commission from qualifying activities for 90 days.\n\nShare your link:\n${referralLink}`,
        reply_markup: {
          inline_keyboard: [[{ text: 'View Referral Stats', web_app: { url: `${miniAppUrl}?tab=referrals` } }]],
        },
      };
    case '/withdraw':
      return {
        text: 'Cash Withdrawals\n\nMinimum withdrawal: $5.00 equivalent (configurable by admin). Only Approved rewards are eligible for withdrawal.',
        reply_markup: {
          inline_keyboard: [[{ text: 'Request Withdrawal', web_app: { url: `${miniAppUrl}?tab=wallet` } }]],
        },
      };
    case '/history':
    case '/transactions':
    case 'tx_history': {
      const txList = (options.recentAdsGramTx ?? []).slice(0, 6);
      const formatted =
        txList.length === 0
          ? 'No ad reward transactions recorded yet.'
          : txList
              .map(
                (t) =>
                  `• ${t.status === 'completed' ? `+$${(t.rewardAmountUsdCents / 100).toFixed(2)}` : t.status.toUpperCase()} · ${t.claimReference} (${new Date(t.createdAt).toLocaleDateString()})`
              )
              .join('\n');
      return {
        text: `Transaction History\n\n${formatted}\n\nOpen the Mini App Wallet for your full immutable AdsGram & Adsun ledger.`,
        action: 'SHOW_TRANSACTIONS',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Watch Advertisement', callback_data: 'watch_ad' }],
            [{ text: 'Open Full Ledger', web_app: { url: `${miniAppUrl}?tab=wallet` } }],
          ],
        },
      };
    }
    case '/support':
    case 'support_menu':
      return {
        text: 'EarnFlow Support & Disputes\n\nNeed help with an ad reward, conversion, or withdrawal? Open a tracked support ticket inside Profile -> Support.',
        reply_markup: {
          inline_keyboard: [[{ text: 'Open Support Center', web_app: { url: `${miniAppUrl}?tab=profile` } }]],
        },
      };
    case '/help':
    default:
      return {
        text:
          'EarnFlow Bot Commands\n\n' +
          '/start - Welcome & Mini App\n' +
          '/watch - Watch an AdsGram advertisement\n' +
          '/claim - Check reward claim instructions\n' +
          '/balance - Check My Balance\n' +
          '/history - View Transaction History\n' +
          '/dashboard - Balance & summary\n' +
          '/earn - Rewarded ads & CPA offers\n' +
          '/wallet - Balances & ledger\n' +
          '/referrals - Your invite link\n' +
          '/withdraw - Cash payout status\n' +
          '/support - Dispute & help desk\n' +
          '/help - Command reference',
        reply_markup: { inline_keyboard: defaultKeyboard },
      };
  }
}
