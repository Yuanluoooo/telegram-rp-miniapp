import { findLatestConversation, listMessages } from '@/lib/chat-store';
import { findCharacter } from '@/lib/characters';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const characterId = url.searchParams.get('characterId');
  if (!characterId || !findCharacter(characterId)) {
    return Response.json({ error: '角色不存在' }, { status: 404 });
  }

  const viewer = await resolveViewer(request, getRuntimeConfig().telegramBotToken);
  if (!viewer) return Response.json({ error: 'Telegram 身份校验失败' }, { status: 401 });
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (viewer.setCookie) headers.set('Set-Cookie', viewer.setCookie);
  const db = getDatabase();
  if (!db) return Response.json({ conversation: null, messages: [] }, { headers });

  try {
    const conversation = await findLatestConversation(db, viewer.id, characterId);
    if (!conversation) {
      return Response.json({ conversation: null, messages: [] }, { headers });
    }
    const messages = await listMessages(db, conversation.id);
    return Response.json({ conversation, messages }, { headers });
  } catch {
    return Response.json({ conversation: null, messages: [] }, { headers });
  }
}
