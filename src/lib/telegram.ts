export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

interface TelegramWebAppInstance {
  initData: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
    start_param?: string;
  };
  platform?: string;
  colorScheme?: 'light' | 'dark';
  ready: () => void;
  expand: () => void;
  HapticFeedback?: {
    impactOccurred: (style: 'light' | 'medium' | 'heavy') => void;
    notificationOccurred: (type: 'error' | 'success' | 'warning') => void;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

export function getTelegramWebApp(): TelegramWebAppInstance | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

export function initTelegramMiniApp(): {
  isInsideTelegram: boolean;
  initData: string;
  unsafeUser?: TelegramWebAppUser;
  startParam?: string;
  platform: string;
} {
  const tg = getTelegramWebApp();
  if (tg && tg.initData) {
    try {
      tg.ready();
      tg.expand();
    } catch {
      // Ignore if invoked outside Telegram WebView
    }
    return {
      isInsideTelegram: true,
      initData: tg.initData,
      unsafeUser: tg.initDataUnsafe?.user,
      startParam: tg.initDataUnsafe?.start_param,
      platform: tg.platform || 'telegram',
    };
  }
  const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  return {
    isInsideTelegram: false,
    initData: '',
    startParam: urlParams?.get('start') || urlParams?.get('ref') || undefined,
    platform: 'web',
  };
}

export function triggerHaptic(type: 'light' | 'success' | 'error' = 'light') {
  const tg = getTelegramWebApp();
  if (!tg?.HapticFeedback) return;
  try {
    if (type === 'light') tg.HapticFeedback.impactOccurred('light');
    else tg.HapticFeedback.notificationOccurred(type);
  } catch {
    // Ignore outside Telegram
  }
}
