import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';
import { AuthError, readAuthJson } from '@/lib/email-auth';
import { readConversationStatus } from '@/lib/conversation-status';
import { isConversationVersion } from '@/lib/conversation-state';
import { selectConversationBranch } from '@/lib/message-branches';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
export async function POST(request: Request) {
  try {
    const db = getDatabase();
    const viewer = await resolveViewer(request, getRuntimeConfig().telegramBotToken, db);
    if (!viewer) return json({ error: '登录已失效，请重新登录' }, 401);
    if (!db) return json({ error: '数据服务暂时不可用' }, 503);
    const body = await readAuthJson(request);
    if (typeof body.characterId !== 'string' || !body.characterId || body.characterId.length > 120 ||
      typeof body.conversationId !== 'string' || !body.conversationId || body.conversationId.length > 120 ||
      typeof body.branchId !== 'string' || body.branchId.length > 120 || !isConversationVersion(body.conversationVersion)) return json({ error: '版本参数不正确' }, 400);
    const state = await readConversationStatus(db, viewer, body.characterId);
    if (state.status !== 'active') return json({ error: '当前账号已暂停使用' }, 403);
    if (!state.published) return json({ error: '角色不存在或暂未发布' }, 404);
    if (!await selectConversationBranch(db, viewer.id, body.characterId, body.conversationId, body.conversationVersion, body.branchId)) {
      return json({ error: '会话已更新或仍在生成中，请刷新后再切换' }, 409);
    }
    return json({ ok: true });
  } catch (error) { return error instanceof AuthError ? json({ error: error.message }, error.status) : json({ error: '版本切换失败，请刷新后重试' }, 503); }
}
