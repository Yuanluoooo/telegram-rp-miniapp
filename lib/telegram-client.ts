type TelegramWebApp = {
  initData?: string;
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  BackButton?: {
    show: () => void;
    hide: () => void;
    onClick: (handler: () => void) => void;
    offClick: (handler: () => void) => void;
  };
};

function webApp() {
  return (window as Window & { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;
}

function telegramLaunch() {
  const present = new URLSearchParams(window.location.hash.slice(1)).has('tgWebAppData') ||
    new URLSearchParams(window.location.search).has('tgWebAppData') || Boolean(webApp()?.initData);
  // Only a loading hint, never an authentication credential. The SDK restores its
  // own launch parameters on same-tab navigation; the server still verifies them.
  try {
    if (present) sessionStorage.setItem('muyu:telegram-launch', '1');
    return present || sessionStorage.getItem('muyu:telegram-launch') === '1';
  } catch { return present; }
}

let readiness: Promise<TelegramWebApp | undefined> | undefined;

export function prepareTelegram(): Promise<TelegramWebApp | undefined> {
  if (!telegramLaunch()) return Promise.resolve(undefined);
  if (webApp()?.initData) return Promise.resolve(webApp());
  if (readiness) return readiness;
  readiness = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-web-app.js?63';
    script.async = true;
    const fail = () => reject(new Error('Telegram 登录组件加载失败，请关闭小程序后重新打开'));
    const timer = window.setTimeout(fail, 12_000);
    script.onload = () => {
      window.clearTimeout(timer);
      if (webApp()?.initData) resolve(webApp());
      else fail();
    };
    script.onerror = () => { window.clearTimeout(timer); fail(); };
    document.head.appendChild(script);
  });
  return readiness;
}

export function getTelegramHeaders(): Record<string, string> {
  const initData = webApp()?.initData;
  return initData ? { 'X-Telegram-Init-Data': initData } : {};
}
