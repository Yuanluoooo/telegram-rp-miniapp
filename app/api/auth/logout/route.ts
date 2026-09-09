import { getDatabase } from '@/lib/database';
import { AuthError, authFailure, revokeEmailSession, sessionCookie } from '@/lib/email-auth';

export async function POST(request: Request) {
  try {
    const db = getDatabase();
    if (!db) throw new AuthError('数据服务暂时不可用', 503);
    await revokeEmailSession(db, request);
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store', 'Set-Cookie': sessionCookie('', true) } });
  } catch (error) { return authFailure(error); }
}
