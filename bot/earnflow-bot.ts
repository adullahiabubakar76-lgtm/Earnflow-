import 'dotenv/config';
import { handleTelegramCommand } from '../src/server/botHandlers.ts';
import { adsGramBotAdapter } from '../src/server/adapters/adsgramBotAdapter.ts';
import { adsGramRewardStore } from '../src/server/adsgramStore.ts';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const APP_URL = process.env.APP_URL || 'https://earnflow.example.com';
const BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'EarnFlowBot';

export async function sendTelegramMessage(
  chatId: number,
  text: string,
  options?: {
    replyMarkup?: unknown;
    parseMode?: 'HTML';
    protectContent?: boolean;
  }
) {
  if (!BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: options?.parseMode,
      protect_content: options?.protectContent,
      reply_markup: options?.replyMarkup,
    }),
  });
}

export async function sendAdsGramAdMessage(params: {
  chatId: number;
  telegramUserId: string;
  username?: string;
  firstName?: string;
  language?: string;
}) {
  const fetched = await adsGramBotAdapter.fetchBotAd({
    telegramUserId: params.telegramUserId,
    language: params.language || 'en',
    appBaseUrl: APP_URL,
    sandboxFallback: !adsGramBotAdapter.isLiveConfigured,
  });

  adsGramRewardStore.issueAdSession({
    telegramUserId: params.telegramUserId,
    blockId: fetched.blockId,
    username: params.username,
    firstName: params.firstName,
    sandboxMode: fetched.sandboxMode,
  });

  const keyboard = {
    inline_keyboard: [
      [{ text: fetched.ad.button_name, url: fetched.ad.click_url }],
      [{ text: fetched.ad.button_reward_name, url: fetched.ad.reward_url }],
      [{ text: 'My Balance', callback_data: 'my_balance' }],
    ],
  };

  if (!BOT_TOKEN) {
    return { fetched, keyboard };
  }

  // Telegram requires ad messages to prevent forwarding (protect_content: true)
  if (fetched.ad.image_url) {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: params.chatId,
        photo: fetched.ad.image_url,
        caption: fetched.ad.text_html,
        parse_mode: 'HTML',
        protect_content: true,
        reply_markup: keyboard,
      }),
    });
  } else {
    await sendTelegramMessage(params.chatId, fetched.ad.text_html, {
      parseMode: 'HTML',
      protectContent: true,
      replyMarkup: keyboard,
    });
  }

  return { fetched, keyboard };
}

export async function sendEarningsNotification(chatId: number, amountUsd: string, source: string) {
  await sendTelegramMessage(
    chatId,
    `EarnFlow Reward Verified\n\n+${amountUsd} credited to your Available balance from ${source}.`
  );
}

export async function sendWithdrawalStatusNotification(
  chatId: number,
  status: string,
  amountUsd: string
) {
  await sendTelegramMessage(
    chatId,
    `EarnFlow Withdrawal Update\n\nAmount: ${amountUsd}\nCurrent Status: ${status.toUpperCase()}`
  );
}

async function answerCallbackQuery(callbackQueryId: string, text?: string) {
  if (!BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
  });
}

async function pollUpdates() {
  if (!BOT_TOKEN) {
    console.error('TELEGRAM_BOT_TOKEN is missing. Set it in .env before starting the standalone bot.');
    process.exit(1);
  }

  let offset = 0;
  console.log(`EarnFlow Telegram Bot polling active as @${BOT_USERNAME}...`);

  while (true) {
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?timeout=30&offset=${offset}`
      );
      const data = (await res.json()) as {
        ok: boolean;
        result?: Array<{
          update_id: number;
          message?: {
            chat: { id: number };
            from?: { id: number; username?: string; first_name?: string; language_code?: string };
            text?: string;
          };
          callback_query?: {
            id: string;
            from: { id: number; username?: string; first_name?: string; language_code?: string };
            message?: { chat: { id: number } };
            data?: string;
          };
        }>;
      };

      for (const update of data.result ?? []) {
        offset = update.update_id + 1;
        const msg = update.message;
        const cb = update.callback_query;

        const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;
        const from = msg?.from ?? cb?.from;
        const inputText = msg?.text ?? cb?.data;
        if (!chatId || !from || !inputText) continue;

        if (cb) {
          await answerCallbackQuery(cb.id);
        }

        const tgid = String(from.id);
        adsGramRewardStore.ensureBotUser({
          telegramUserId: tgid,
          username: from.username,
          firstName: from.first_name,
        });

        const summary = adsGramRewardStore.getUserSummary(tgid);
        const reply = handleTelegramCommand(inputText, {
          appUrl: APP_URL,
          botUsername: BOT_USERNAME,
          referralCode: `EF${tgid}`,
          botBalanceUsd: `$${(summary.user.balanceUsdCents / 100).toFixed(2)}`,
          botTotalEarnedUsd: `$${(summary.user.totalEarnedUsdCents / 100).toFixed(2)}`,
          recentAdsGramTx: summary.recentTransactions,
          activeAdsGramSessions: summary.activeSessionsCount,
        });

        if (reply.action === 'FETCH_ADSGRAM_AD') {
          try {
            await sendAdsGramAdMessage({
              chatId,
              telegramUserId: tgid,
              username: from.username,
              firstName: from.first_name,
              language: from.language_code,
            });
          } catch (err) {
            await sendTelegramMessage(
              chatId,
              err instanceof Error
                ? `No advertisements available right now (${err.message}). Normal bot commands remain available.`
                : 'No advertisements available right now.'
            );
          }
        } else {
          await sendTelegramMessage(chatId, reply.text, { replyMarkup: reply.reply_markup });
        }
      }
    } catch (err) {
      console.error('Telegram polling error:', err);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  pollUpdates();
}
