import { readConversationStatus } from '@/lib/conversation-status';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  const characterId = new URL(request.url).searchParams.get('characterId');
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (!characterId || characterId.length > 120) return Response.json({ error: '角色不存在' }, { status: 404, headers });
  const config = getRuntimeConfig();
  const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
  if (!viewer) return Response.json({ error: '登录已失效，请重新登录；TG 用户请从机器人重新打开' }, { status: 401, headers });
  const db = getDatabase();
  if (!db) return Response.json({ error: '数据服务暂时不可用' }, { status: 503, headers });
  try {
    const state = await readConversationStatus(db, viewer, characterId);
    if (state.status !== 'active') return Response.json({ error: '当前账号已暂停使用' }, { status: 403, headers });
    if (!state.published) return Response.json({ error: '角色不存在或暂未发布' }, { status: 404, headers });
    return Response.json(state, { headers });
  } catch {
    console.error('conversation_status_failed');
    return Response.json({ error: '读取会话状态失败，正在重试；若持续失败请联系管理员' }, { status: 503, headers });
  }
}
