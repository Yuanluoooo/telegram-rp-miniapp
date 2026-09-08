import {
  findLatestConversation,
  listMessages,
  saveAssistantMessage,
  type StoredMessage,
} from '@/lib/chat-store';
import { loadCharacter } from '@/lib/characters';
import {
  chargeAndSaveUserMessage,
  ensureUserAccount,
  MESSAGE_CREDIT_COST,
  refundMessageCharge,
} from '@/lib/credits';
import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { generateCharacterReply } from '@/lib/model';
import { resolveViewer } from '@/lib/telegram-auth';

type ChatRequest = {
  characterId?: string;
  conversationId?: string;
  content?: string;
  messageId?: string;
};

function streamReply(
  conversationId: string,
  messageId: string,
  content: string,
  balance: number,
) {
  const encoder = new TextEncoder();
  const chunks = content.match(/[\s\S]{1,8}/g) ?? [content];
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'meta',
            conversationId,
            messageId,
            balance,
            messageCost: MESSAGE_CREDIT_COST,
          })}\n\n`,
        ),
      );
      for (const chunk of chunks) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: 'delta', text: chunk })}\n\n`,
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 18));
      }
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`),
      );
      controller.close();
    },
  });
}

export async function POST(request: Request) {
  let body: ChatRequest;
  try {
    body = (await request.json()) as ChatRequest;
  } catch {
    return Response.json({ error: '请求格式不正确' }, { status: 400 });
  }

  const characterId = body.characterId?.trim();
  const content = body.content?.trim();
  const requestedMessageId = body.messageId?.trim();
  if (!characterId || characterId.length > 120) {
    return Response.json({ error: '角色不存在' }, { status: 404 });
  }
  if (!content || content.length > 4000) {
    return Response.json(
      { error: '消息长度需要在 1～4000 字之间' },
      { status: 400 },
    );
  }
  if (
    !requestedMessageId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      requestedMessageId,
    )
  ) {
    return Response.json({ error: '消息请求 ID 不正确' }, { status: 400 });
  }

  const config = getRuntimeConfig();
  if (!config.telegramBotToken && process.env.NODE_ENV === 'production') {
    return Response.json(
      { error: 'Telegram 登录尚未完成配置' },
      { status: 503 },
    );
  }
  const viewer = await resolveViewer(request, config.telegramBotToken);
  if (!viewer)
    return Response.json({ error: 'Telegram 身份校验失败' }, { status: 401 });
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
    character = await loadCharacter(db, characterId);
  } catch {
    return Response.json(
      { error: '暂时无法确认账号或角色状态，请稍后重试' },
      { status: 503 },
    );
  }
  if (!character)
    return Response.json({ error: '角色不存在或暂未发布' }, { status: 404 });
  let conversationId = body.conversationId;
  let history: StoredMessage[] = [];
  let isNewConversation = false;

  try {
    if (conversationId) {
      const ownedConversation = await db
        .prepare(
          `SELECT id FROM conversations
             WHERE id = ?1 AND user_id = ?2 AND character_id = ?3
             LIMIT 1`,
        )
        .bind(conversationId, viewer.id, character.id)
        .first<{ id: string }>();
      if (!ownedConversation) conversationId = undefined;
    }
    if (!conversationId) {
      conversationId = (
        await findLatestConversation(db, viewer.id, character.id)
      )?.id;
    }
    if (conversationId) history = await listMessages(db, conversationId);
  } catch {
    return Response.json(
      { error: '读取会话失败，请稍后重试' },
      { status: 503 },
    );
  }

  if (!conversationId) {
    conversationId = crypto.randomUUID();
    isNewConversation = true;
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
      messageId: userMessageId,
      content,
      isNewConversation,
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
          error:
            charge.reason === 'duplicate'
              ? '这条消息已经提交，请勿重复发送'
              : '消息状态发生冲突，请刷新后重试',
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

  let reply: Awaited<ReturnType<typeof generateCharacterReply>>;
  try {
    reply = await generateCharacterReply(character, history, content);
  } catch {
    try {
      const refundedBalance = await refundMessageCharge(
        db,
        viewer.id,
        userMessageId,
      );
      return Response.json(
        {
          error: '角色暂时没有回应，本次 1,000 额度已退回',
          balance: refundedBalance,
          messageCost: MESSAGE_CREDIT_COST,
        },
        { status: 502 },
      );
    } catch {
      return Response.json(
        { error: '角色回复失败，退款状态暂时无法确认，请联系管理员' },
        { status: 503 },
      );
    }
  }

  const assistantMessageId = crypto.randomUUID();
  try {
    await saveAssistantMessage({
      db,
      userId: viewer.id,
      conversationId,
      userMessageId,
      messageId: assistantMessageId,
      content: reply.content,
      model: reply.model,
    });
  } catch {
    try {
      const refundedBalance = await refundMessageCharge(
        db,
        viewer.id,
        userMessageId,
      );
      return Response.json(
        {
          error: '回复保存失败，本次 1,000 额度已退回',
          balance: refundedBalance,
          messageCost: MESSAGE_CREDIT_COST,
        },
        { status: 503 },
      );
    } catch {
      return Response.json(
        { error: '回复保存失败，退款状态暂时无法确认，请联系管理员' },
        { status: 503 },
      );
    }
  }

  const headers = new Headers({
    'Cache-Control': 'no-cache, no-transform',
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
  });
  if (viewer.setCookie) headers.set('Set-Cookie', viewer.setCookie);
  return new Response(
    streamReply(
      conversationId,
      assistantMessageId,
      reply.content,
      balanceAfterCharge,
    ),
    { headers },
  );
}
