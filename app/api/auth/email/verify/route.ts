import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { ensureUserAccount } from '@/lib/credits';
import { AuthError, authFailure, readAuthJson, resolveEmailSession, sessionCookie, verifyEmailCode } from '@/lib/email-auth';

export async function POST(request: Request) {
  try {
    const body = await readAuthJson(request);
    const db = getDatabase();
    if (!db) throw new AuthError('数据服务暂时不可用', 503);
    const { token } = await verifyEmailCode(db, getRuntimeConfig(), request, body.requestId, body.code);
    const cookie = sessionCookie(token);
    const viewer = await resolveEmailSession(db, new Request(request.url, { headers: { Cookie: cookie } }));
    if (!viewer) throw new AuthError('登录失败，请重新获取验证码', 503);
    // Existing idempotent welcome-credit logic is shared with Telegram accounts.
    await ensureUserAccount(db, viewer);
    return Response.json({ ok: true, userId: viewer.id }, { headers: { 'Cache-Control': 'no-store', 'Set-Cookie': cookie } });
  } catch (error) { return authFailure(error); }
}
