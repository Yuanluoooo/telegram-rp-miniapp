import {
  ensureUserAccount,
  MESSAGE_CREDIT_COST,
  WELCOME_CREDIT,
} from '@/lib/credits';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  const config = getRuntimeConfig();
  if (!config.telegramBotToken && process.env.NODE_ENV === 'production') {
    return Response.json(
      { error: 'Telegram 登录尚未完成配置' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const viewer = await resolveViewer(request, config.telegramBotToken);
  if (!viewer) {
    return Response.json(
      { error: 'Telegram 身份校验失败' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (viewer.setCookie) headers.set('Set-Cookie', viewer.setCookie);
  const db = getDatabase();
  if (!db) {
    return Response.json(
      { error: '数据服务暂时不可用' },
      { status: 503, headers },
    );
  }

  try {
    const account = await ensureUserAccount(db, viewer);
    return Response.json(
      {
        balance: account.balance,
        messageCost: MESSAGE_CREDIT_COST,
        remainingMessages: Math.floor(account.balance / MESSAGE_CREDIT_COST),
        welcomeCredit: WELCOME_CREDIT,
        status: account.status,
      },
      { headers },
    );
  } catch {
    return Response.json(
      { error: '读取额度失败，请稍后重试' },
      { status: 503, headers },
    );
  }
}
