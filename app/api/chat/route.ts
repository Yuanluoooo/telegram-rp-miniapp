import {
  readConversationSnapshot,
  listMessages,
  saveAssistantMessage,
} from '@/lib/chat-store';
import { loadCharacter } from '@/lib/characters';
import {
  chargeAndSaveUserMessage,
  ensureUserAccount,
  MESSAGE_CREDIT_COST,
  refundMessageCharge,
  touchProcessingMessage,
} from '@/lib/credits';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { generateCharacterReply } from '@/lib/model';
import { resolveViewer } from '@/lib/telegram-auth';
import { createLiveChatStream } from '@/lib/live-chat-stream';
import { waitUntil } from 'cloudflare:workers';
import { isConversationVersion } from '@/lib/conversation-state';
import { prepareBranchChange, type BranchChange } from '@/lib/message-branches';
import { DEFAULT_CHAT_MODEL_OPTION, isChatModelOption } from '@/lib/chat-model-options';

type ChatRequest = {
  characterId?: string;
  conversationId?: string;
  content?: string;
  messageId?: string;
  mode?: 'start' | 'chat' | 'edit' | 'regenerate';
  targetMessageId?: string;
  conversationVersion?: number;
  utcOffsetMinutes?: number;
  modelOption?: unknown;
};

export async function POST(request: Request) {
  let body: ChatRequest;
  try {
    body = (await request.json()) as ChatRequest;
  } catch {
    return Response.json({ error: '请求格式不正确' }, { status: 400 });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ error: '请求格式不正确' }, { status: 400 });
  }
  const modelOption = body.modelOption === undefined ? DEFAULT_CHAT_MODEL_OPTION : body.modelOption;
  if (!isChatModelOption(modelOption)) {
    return Response.json({ error: '模型选项不正确' }, { status: 400 });
  }

  const characterId = typeof body.characterId === 'string' ? body.characterId.trim() : '';
  let isOpening = body.mode === 'start';
  const isRevision = body.mode === 'edit' || body.mode === 'regenerate';
  const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId : '';
  const content = typeof body.content === 'string' ? body.content : '';
  const requestedMessageId = typeof body.messageId === 'string' ? body.messageId.trim() : '';
  const requestedConversationId = body.conversationId ?? null;
  const utcOffsetMinutes = Number.isInteger(body.utcOffsetMinutes) && Math.abs(body.utcOffsetMinutes!) <= 14 * 60 ? body.utcOffsetMinutes! : 0;
  if (!isConversationVersion(body.conversationVersion)) {
    return Response.json({ code: 'CONVERSATION_EXPIRED', error: '会话状态已更新，请重新打开角色后再发送' }, { status: 409 });
  }
  if (requestedConversationId !== null && (typeof requestedConversationId !== 'string' || !requestedConversationId || requestedConversationId.length > 120)) {
    return Response.json({ error: '会话参数不正确' }, { status: 400 });
  }
  if (!characterId || characterId.length > 120) {
    return Response.json({ error: '角色不存在' }, { status: 404 });
  }
  if (!isOpening && body.mode !== 'regenerate' && (!content.trim() || content.length > 4000)) {
    return Response.json(
      { error: '消息长度需要在 1～4000 字之间' },
      { status: 400 },
    );
  }
  if (isRevision && (!targetMessageId || targetMessageId.length > 120)) return Response.json({ error: '请选择要修改或重生成的消息' }, { status: 400 });
  if (
    !requestedMessageId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      requestedMessageId,
    )
  ) {
    return Response.json({ error: '消息请求 ID 不正确' }, { status: 400 });
  }

  const config = getRuntimeConfig();
  const viewer = await resolveViewer(request, config.telegramBotToken, getDatabase());
  if (!viewer)
    return Response.json({ error: '登录已失效，请重新登录；TG 用户请从机器人重新打开' }, { status: 401 });
  const db = getDatabase();
  if (!db) {
    return Response.json({ error: '数据服务暂时不可用' }, { status: 503 });
  }

  let character: Awaited<ReturnType<typeof loadCharacter>>;
  try {
    const account = await ensureUserAccount(db, viewer);
    if (account.status !== 'active') {
      return Response.json({ error: '当前账号已暂停使用' }, { status: 403 });
    }
    character = await loadCharacter(db, characterId, viewer.id);
  } catch {
    return Response.json(
      { error: '暂时无法确认账号或角色状态，请稍后重试' },
      { status: 503 },
    );
  }
  if (!character)
    return Response.json({ error: '角色不存在或暂未发布' }, { status: 404 });
  let modelInput = isOpening ? character.systemPrompt : content;
  let branchChange: BranchChange | undefined;
  let conversationId: string;
  let isNewConversation: boolean;

  try {
    const snapshot = await readConversationSnapshot(db, viewer.id, character.id);
    if (requestedConversationId !== (snapshot.conversation?.id ?? null)) {
      return Response.json({ code: 'CONVERSATION_EXPIRED', error: '这段对话已重置或更新，请重新载入后再发送' }, { status: 409 });
    }
    if (snapshot.pending) {
      return Response.json({ code: 'MESSAGE_PROCESSING', error: '上一条回复仍在处理中，请等待完成' }, { status: 409 });
    }
    if (snapshot.conversationVersion !== body.conversationVersion) {
      return Response.json({ code: 'CONVERSATION_EXPIRED', error: '会话已有更新，请重新载入后再发送' }, { status: 409 });
    }
    if (isRevision) {
      if (!snapshot.conversation) return Response.json({ error: '会话不存在，请刷新后再试' }, { status: 409 });
      const prepared = await prepareBranchChange(db, snapshot.conversation.id, viewer.id, targetMessageId, body.mode as 'edit' | 'regenerate');
      if (!prepared) return Response.json({ error: '这条消息不在当前版本中，或无法修改，请刷新后再试' }, { status: 409 });
      branchChange = prepared.change;
      isOpening = prepared.isOpening;
      if (isOpening) character = { ...character, systemPrompt: prepared.sourceContent };
      modelInput = body.mode === 'regenerate' ? prepared.sourceContent : content;
    }
    if (!isRevision && isOpening && snapshot.messages.length > 0) {
      return Response.json({ code: 'CONVERSATION_STARTED', error: '对话已经开始，请重新载入后继续' }, { status: 409 });
    }
    if (!isOpening && snapshot.messages.length === 0) {
      return Response.json({ code: 'CONVERSATION_EXPIRED', error: '请先点击开始对话' }, { status: 409 });
    }
    isNewConversation = snapshot.conversation === null;
    conversationId = snapshot.conversation?.id ?? crypto.randomUUID();
  } catch {
    return Response.json(
      { error: '读取会话失败，请稍后重试' },
      { status: 503 },
    );
  }

  const userMessageId = requestedMessageId;
  let balanceAfterCharge: number;
  try {
    const charge = await chargeAndSaveUserMessage({
      db,
      viewer,
      conversationId,
      characterId: character.id,
      characterName: character.name,
      customCharacterVersion: character.customVersion,
      branchChange,
      messageId: userMessageId,
      content: modelInput,
      messageKind: isOpening ? 'character_card' : 'chat',
      isNewConversation,
      conversationVersion: body.conversationVersion,
    });
    if (!charge.ok) {
      if (charge.reason === 'insufficient') {
        return Response.json(
          {
            error: '额度不足，暂时无法发送消息',
            balance: charge.balance,
            messageCost: MESSAGE_CREDIT_COST,
          },
          { status: 402 },
        );
      }
      if (charge.reason === 'inactive') {
        return Response.json(
          { error: '当前账号已暂停使用', balance: charge.balance },
          { status: 403 },
        );
      }
      return Response.json(
        {
          code: charge.reason === 'processing' ? 'MESSAGE_PROCESSING'
            : charge.reason === 'duplicate' ? 'MESSAGE_DUPLICATE'
            : charge.reason === 'started' ? 'CONVERSATION_STARTED' : 'CONVERSATION_EXPIRED',
          error: charge.reason === 'processing' ? '上一条回复仍在处理中，请等待完成'
            : charge.reason === 'duplicate' ? '这条消息已经提交，请勿重复发送'
            : charge.reason === 'started' ? '对话已经开始，请重新载入后继续'
            : '会话已重置或更新，本次未扣额度，请重新载入后再发送',
          balance: charge.balance,
          messageCost: MESSAGE_CREDIT_COST,
        },
        { status: 409 },
      );
    }
    balanceAfterCharge = charge.balance;
  } catch {
    return Response.json(
      { error: '保存消息失败，请稍后重试' },
      { status: 503 },
    );
  }

  const assistantMessageId = crypto.randomUUID();
  const { stream, completion } = createLiveChatStream({
    meta: {
      type: 'meta',
      conversationId,
      conversationVersion: body.conversationVersion + 1,
      messageId: assistantMessageId,
      balance: balanceAfterCharge,
      messageCost: MESSAGE_CREDIT_COST,
    },
    signal: request.signal,
    generate: async (onEvent, signal, onProgress) => {
      // The charge claims the single in-flight turn. Re-read after that claim so
      // an earlier reply finishing during validation cannot leave stale history.
      const history = await listMessages(db, conversationId, branchChange ? userMessageId : undefined);
      return generateCharacterReply(character, history, modelInput, { onEvent, signal, isOpening, onProgress, utcOffsetMinutes, modelOption });
    },
    save: (reply) => saveAssistantMessage({
      db,
      userId: viewer.id,
      conversationId,
      userMessageId,
      messageId: assistantMessageId,
      content: reply.content,
      model: reply.model,
      reasoning: reply.reasoning,
    }),
    refund: () => refundMessageCharge(db, viewer.id, userMessageId),
    heartbeat: () => touchProcessingMessage(db, viewer.id, userMessageId),
    // Only diagnostic codes and an opaque request ID; never log chat text,
    // reasoning, provider error bodies, account credentials or prompts.
    onFailure: (reason) => console.warn('chat_stream_failure', { messageId: userMessageId, reason }),
  });
  // Keep save/refund alive if the client closes its response stream.
  waitUntil(completion);
  const headers = new Headers({
    'Cache-Control': 'no-cache, no-transform',
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
  });
  return new Response(stream, { headers });
}
