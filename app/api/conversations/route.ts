import {
  listRecentConversations,
  resetCharacterConversations,
} from '@/lib/chat-store';
import { ensureUserAccount } from '@/lib/credits';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';
import { isConversationVersion } from '@/lib/conversation-state';

type ResetConversationRequest = {
  characterId?: string;
  conversationVersion?: number;
  conversationId?: string | null;
};

export async function GET(request: Request) {
  const config = getRuntimeConfig();

  const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
  if (!viewer) {
    return Response.json(
      { error: '登录已失效，请重新登录；TG 用户请从机器人重新打开' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const headers = new Headers({ 'Cache-Control': 'no-store' });

  const db = getDatabase();
  if (!db) {
    return Response.json(
      { error: '数据服务暂时不可用' },
      { status: 503, headers },
    );
  }

  try {
    const account = await ensureUserAccount(db, viewer);
    if (account.status !== 'active') {
      return Response.json(
        { error: '当前账号已暂停使用' },
        { status: 403, headers },
      );
    }

    const conversations = await listRecentConversations(db, viewer.id);
    return Response.json({ conversations }, { headers });
  } catch {
    return Response.json(
      { error: '读取消息列表失败，请稍后重试' },
      { status: 503, headers },
    );
  }
}

export async function DELETE(request: Request) {
  let body: ResetConversationRequest;
  try {
    body = (await request.json()) as ResetConversationRequest;
  } catch {
    return Response.json({ error: '请求格式不正确' }, { status: 400 });
  }

  const characterId = typeof body.characterId === 'string' ? body.characterId.trim() : '';
  if (!characterId || characterId.length > 120) {
    return Response.json({ error: '角色不存在' }, { status: 404 });
  }
  if (!isConversationVersion(body.conversationVersion) ||
      !(body.conversationId === null || (typeof body.conversationId === 'string' && body.conversationId.length > 0 && body.conversationId.length <= 120))) {
    return Response.json({ code: 'CONVERSATION_EXPIRED', error: '会话状态已更新，请重新打开角色后再重置' }, { status: 409 });
  }

  const config = getRuntimeConfig();

  const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
  if (!viewer) {
    return Response.json(
      { error: '登录已失效，请重新登录；TG 用户请从机器人重新打开' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const headers = new Headers({ 'Cache-Control': 'no-store' });

  const db = getDatabase();
  if (!db) {
    return Response.json(
      { error: '数据服务暂时不可用' },
      { status: 503, headers },
    );
  }

  try {
    const result = await resetCharacterConversations(
      db,
      viewer.id,
      characterId,
      body.conversationVersion,
      body.conversationId,
    );
    if (result.hasProcessing) {
      return Response.json(
        { code: 'MESSAGE_PROCESSING', error: '角色正在回复，请等回复结束后再重置' },
        { status: 409, headers },
      );
    }
    if (result.expired) {
      return Response.json({ code: 'CONVERSATION_EXPIRED', error: '会话已发生变化，本次没有删除任何对话，请刷新后确认' }, { status: 409, headers });
    }

    return Response.json(
      {
        ok: true,
        conversationVersion: result.conversationVersion,
        deletedMessages: result.deletedMessages,
        deletedConversations: result.deletedConversations,
      },
      { headers },
    );
  } catch {
    return Response.json(
      { error: '重置对话失败，请稍后重试' },
      { status: 503, headers },
    );
  }
}
