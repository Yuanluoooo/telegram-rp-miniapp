import {
  ensureUserAccount,
  MESSAGE_CREDIT_COST,
  WELCOME_CREDIT,
} from '@/lib/credits';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  const config = getRuntimeConfig();
  const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
  if (!viewer) {
    return Response.json(
      { error: '登录已失效，请重新登录；TG 用户请从机器人重新打开' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const headers = new Headers({ 'Cache-Control': 'no-store' });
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
        userId: viewer.id,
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
