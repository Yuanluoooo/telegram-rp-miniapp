import {
  findLatestConversation,
  getUserStatus,
  listMessages,
} from '@/lib/chat-store';
import { loadCharacter } from '@/lib/characters';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const characterId = url.searchParams.get('characterId');
  if (!characterId || characterId.length > 120) {
    return Response.json({ error: '角色不存在' }, { status: 404 });
  }

  const viewer = await resolveViewer(
    request,
    getRuntimeConfig().telegramBotToken,
  );
  if (!viewer)
    return Response.json({ error: 'Telegram 身份校验失败' }, { status: 401 });
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (viewer.setCookie) headers.set('Set-Cookie', viewer.setCookie);
  const db = getDatabase();
  if (!db)
    return Response.json(
      { error: '数据服务暂时不可用' },
      { status: 503, headers },
    );

  try {
    const character = await loadCharacter(db, characterId);
    if (!character) {
      return Response.json(
        { error: '角色不存在或暂未发布' },
        { status: 404, headers },
      );
    }
    const userStatus = await getUserStatus(db, viewer.id);
    if (userStatus && userStatus !== 'active') {
      return Response.json(
        { error: '当前账号已暂停使用' },
        { status: 403, headers },
      );
    }
    const conversation = await findLatestConversation(
      db,
      viewer.id,
      characterId,
    );
    if (!conversation) {
      return Response.json({ conversation: null, messages: [] }, { headers });
    }
    const messages = await listMessages(db, conversation.id);
    return Response.json({ conversation, messages }, { headers });
  } catch {
    return Response.json(
      { error: '读取会话失败，请稍后重试' },
      { status: 503, headers },
    );
  }
}
