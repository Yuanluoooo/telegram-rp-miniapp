export type StoredMessage = {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  createdAt: number;
};

export async function findLatestConversation(
  db: D1Database,
  userId: string,
  characterId: string,
) {
  return db
    .prepare(
      `SELECT id, title, summary, last_message_at AS lastMessageAt
       FROM conversations
       WHERE user_id = ?1 AND character_id = ?2
       ORDER BY last_message_at DESC
       LIMIT 1`,
    )
    .bind(userId, characterId)
    .first<{
      id: string;
      title: string;
      summary: string;
      lastMessageAt: number;
    }>();
}

export async function listMessages(db: D1Database, conversationId: string) {
  const result = await db
    .prepare(
      `SELECT id, role, content, created_at AS createdAt
       FROM messages
       WHERE conversation_id = ?1 AND status = 'complete'
       ORDER BY created_at ASC, rowid ASC
       LIMIT 80`,
    )
    .bind(conversationId)
    .all<StoredMessage>();
  return result.results;
}

export async function resetCharacterConversations(
  db: D1Database,
  userId: string,
  characterId: string,
) {
  const processingGuard = `NOT EXISTS (
    SELECT 1
    FROM messages pending_message
    JOIN conversations pending_conversation
      ON pending_conversation.id = pending_message.conversation_id
    WHERE pending_conversation.user_id = ?1
      AND pending_conversation.character_id = ?2
      AND pending_message.role = 'user'
      AND pending_message.status = 'processing'
  )`;
  const [pendingResult, messagesResult, conversationsResult] = await db.batch([
    db
      .prepare(
        `SELECT EXISTS (
           SELECT 1
           FROM messages pending_message
           JOIN conversations pending_conversation
             ON pending_conversation.id = pending_message.conversation_id
           WHERE pending_conversation.user_id = ?1
             AND pending_conversation.character_id = ?2
             AND pending_message.role = 'user'
             AND pending_message.status = 'processing'
         ) AS hasProcessing`,
      )
      .bind(userId, characterId),
    db
      .prepare(
        `DELETE FROM messages
         WHERE conversation_id IN (
           SELECT id FROM conversations
           WHERE user_id = ?1 AND character_id = ?2
         )
         AND ${processingGuard}`,
      )
      .bind(userId, characterId),
    db
      .prepare(
        `DELETE FROM conversations
         WHERE user_id = ?1 AND character_id = ?2
           AND ${processingGuard}`,
      )
      .bind(userId, characterId),
  ]);
  const pendingRow = pendingResult.results?.[0] as
    | { hasProcessing?: number }
    | undefined;

  return {
    hasProcessing: Number(pendingRow?.hasProcessing ?? 0) === 1,
    deletedMessages: Number(messagesResult.meta?.changes ?? 0),
    deletedConversations: Number(conversationsResult.meta?.changes ?? 0),
  };
}

export async function saveAssistantMessage({
  db,
  userId,
  conversationId,
  userMessageId,
  messageId,
  content,
  model,
}: {
  db: D1Database;
  userId: string;
  conversationId: string;
  userMessageId: string;
  messageId: string;
  content: string;
  model: string;
}) {
  const now = Math.floor(Date.now() / 1000);
  const refundReference = `message_refund:${userId}:${userMessageId}`;
  const [, assistantResult] = await db.batch([
    db
      .prepare(
        `UPDATE messages
         SET status = 'complete',
             admin_version = admin_version + 1,
             last_admin_request_id = NULL
         WHERE id = ?1 AND conversation_id = ?2
           AND role = 'user' AND status = 'processing'
           AND NOT EXISTS (
             SELECT 1 FROM usage_ledger WHERE reference_id = ?3
           )`,
      )
      .bind(userMessageId, conversationId, refundReference),
    db
      .prepare(
        `INSERT INTO messages
           (id, conversation_id, role, content, model, status, created_at)
         SELECT ?1, ?2, 'assistant', ?3, ?4, 'complete', ?5
         WHERE EXISTS (
           SELECT 1 FROM messages
           WHERE id = ?6 AND conversation_id = ?2
             AND role = 'user' AND status = 'complete'
         )
         AND NOT EXISTS (
           SELECT 1 FROM usage_ledger WHERE reference_id = ?7
         )`,
      )
      .bind(
        messageId,
        conversationId,
        content,
        model,
        now,
        userMessageId,
        refundReference,
      ),
    db
      .prepare(
        `UPDATE conversations
         SET last_message_at = ?1
         WHERE id = ?2
           AND EXISTS (SELECT 1 FROM messages WHERE id = ?3)`,
      )
      .bind(now, conversationId, messageId),
  ]);
  if (Number(assistantResult.meta?.changes ?? 0) !== 1) {
    throw new Error('Assistant response was not finalized');
  }
}
