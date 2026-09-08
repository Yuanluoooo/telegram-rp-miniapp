import { getRuntimeConfig } from '@/lib/database';
import {
  validateTelegramInitData,
  type TelegramUser,
} from '@/lib/telegram-auth';

type AdminAuthSuccess = {
  ok: true;
  user: TelegramUser;
};

type AdminAuthFailure = {
  ok: false;
  status: 401 | 403 | 503;
  error: string;
};

export type AdminAuthResult = AdminAuthSuccess | AdminAuthFailure;

function parseAdminIds(rawValue?: string) {
  return new Set(
    (rawValue ?? '')
      .split(/[\s,]+/)
      .map((value) => value.trim())
      .filter((value) => /^\d+$/.test(value)),
  );
}

export async function authenticateAdminRequest(
  request: Request,
): Promise<AdminAuthResult> {
  const { telegramBotToken, adminTelegramUserIds } = getRuntimeConfig();
  const allowedIds = parseAdminIds(adminTelegramUserIds);

  if (!telegramBotToken || allowedIds.size === 0) {
    return { ok: false, status: 503, error: '管理后台尚未完成安全配置' };
  }

  const initData = request.headers.get('x-telegram-init-data');
  if (!initData) {
    return {
      ok: false,
      status: 401,
      error: '请从 Telegram 小程序进入管理后台',
    };
  }

  const authDate = Number(new URLSearchParams(initData).get('auth_date'));
  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
  if (!Number.isFinite(authDate) || ageSeconds < -30 || ageSeconds > 15 * 60) {
    return {
      ok: false,
      status: 401,
      error: '管理会话已过期，请重新打开小程序',
    };
  }

  const user = await validateTelegramInitData(initData, telegramBotToken);
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: 'Telegram 身份校验失败，请重新打开小程序',
    };
  }

  if (!allowedIds.has(String(user.id))) {
    return {
      ok: false,
      status: 403,
      error: '当前 Telegram 账号没有管理员权限',
    };
  }

  return { ok: true, user };
}

export function isTrustedWriteRequest(request: Request) {
  const origin = request.headers.get('origin');
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  return (
    origin === new URL(request.url).origin &&
    contentType.startsWith('application/json')
  );
}

export function adminAuthError(result: AdminAuthFailure) {
  return Response.json(
    { error: result.error },
    {
      status: result.status,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

export function adminJson(data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-store');
  return Response.json(data, { ...init, headers });
}
