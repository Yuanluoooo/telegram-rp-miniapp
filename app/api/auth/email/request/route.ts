import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { AuthError, authFailure, readAuthJson, requestEmailCode } from '@/lib/email-auth';

export async function POST(request: Request) {
  try {
    const body = await readAuthJson(request);
    const db = getDatabase();
    if (!db) throw new AuthError('数据服务暂时不可用', 503);
    const result = await requestEmailCode(db, getRuntimeConfig(), request, body.email);
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return authFailure(error); }
}
