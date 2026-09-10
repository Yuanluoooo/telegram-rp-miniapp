import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';
import { settleInterruptedMessage } from '@/lib/chat-interruption';
import { readAuthJson, authFailure } from '@/lib/email-auth';

export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  const db = getDatabase();
  if (!db) return Response.json({ error: '数据服务暂时不可用' }, { status: 503, headers });
  const viewer = await resolveViewer(request, getRuntimeConfig().telegramBotToken, db);
  if (!viewer) return Response.json({ error: '登录已失效，请重新登录' }, { status: 401, headers });
  let body: { characterId?: unknown; messageId?: unknown };
  try {
    body = await readAuthJson(request);
  } catch (error) { return authFailure(error); }
  if (!body || typeof body.characterId !== 'string' || !body.characterId || body.characterId.length > 120 ||
    typeof body.messageId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.messageId)) {
    return Response.json({ error: '消息参数不正确' }, { status: 400, headers });
  }
  try {
    const state = await settleInterruptedMessage(db, viewer.id, body.characterId, body.messageId);
    if (!state) return Response.json({ error: '这条消息已不存在，请刷新会话' }, { status: 404, headers });
    return Response.json(state, { headers });
  } catch {
    console.warn('chat_interruption_unconfirmed', { messageId: body.messageId });
    return Response.json({ error: '中断状态确认失败，正在重试，请勿重复发送' }, { status: 503, headers });
  }
}
