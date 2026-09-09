import { readConversationSnapshot } from '@/lib/chat-store';
import { readConversationStatus } from '@/lib/conversation-status';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const characterId = url.searchParams.get('characterId');
  if (!characterId || characterId.length > 120) {
    return Response.json({ error: '角色不存在' }, { status: 404 });
  }

  const config = getRuntimeConfig();
  const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
  if (!viewer)
    return Response.json({ error: '登录已失效，请重新登录；TG 用户请从机器人重新打开' }, { status: 401 });
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  const db = getDatabase();
  if (!db)
    return Response.json(
      { error: '数据服务暂时不可用' },
      { status: 503, headers },
    );

  try {
    const account = await readConversationStatus(db, viewer, characterId);
    if (account.status !== 'active') {
      return Response.json(
        { error: '当前账号已暂停使用' },
        { status: 403, headers },
      );
    }
    if (!account.published) {
      return Response.json(
        { error: '角色不存在或暂未发布' },
        { status: 404, headers },
      );
    }
    const snapshot = await readConversationSnapshot(
      db,
      viewer.id,
      characterId,
    );
    return Response.json({ ...snapshot, balance: account.balance, recovered: account.recovered }, { headers });
  } catch {
    console.error('conversation_snapshot_failed');
    return Response.json(
      { error: '读取会话失败，请稍后重试' },
      { status: 503, headers },
    );
  }
}
