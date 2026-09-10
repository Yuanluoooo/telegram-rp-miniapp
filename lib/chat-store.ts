import { ensureConversationState } from '@/lib/conversation-state';
import { cleanupStaleMessages } from '@/lib/credits';
import { visibleMessageSql, type ConversationBranch } from './message-branches';

export type StoredMessage = {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  reasoning?: string | null;
  createdAt: number;
  kind?: 'chat' | 'character_card';
};

export type RecentConversation = {
  conversationId: string;
  characterId: string;
  characterName: string;
  available: boolean;
  pending: boolean;
  lastMessage: string;
  lastMessageRole: 'assistant' | 'user';
  lastMessageAt: number;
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
       ORDER BY last_message_at DESC, created_at DESC, id DESC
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

export async function listRecentConversations(
  db: D1Database,
  userId: string,
) {
  const result = await db
    .prepare(
      `WITH ranked_conversations AS (
         SELECT
           conversation.id,
           conversation.character_id,
           conversation.last_message_at,
           conversation.created_at,
           conversation.active_branch_id,
           ROW_NUMBER() OVER (
             PARTITION BY conversation.character_id
             ORDER BY
               conversation.last_message_at DESC,
               conversation.created_at DESC,
               conversation.id DESC
           ) AS recent_rank
         FROM conversations conversation
         WHERE conversation.user_id = ?1
       )
       SELECT
         recent_conversation.id AS conversationId,
         recent_conversation.character_id AS characterId,
         COALESCE(character.name, custom.name, '已下架角色') AS characterName,
         (COALESCE(character.status = 'published', 0) OR custom.id IS NOT NULL) AS available,
         pending_message.rowid IS NOT NULL AS pending,
         COALESCE(latest_message.role, 'assistant') AS lastMessageRole,
         substr(
           trim(
             replace(
               replace(COALESCE(latest_message.content, ''), char(13), ' '),
               char(10),
               ' '
             )
           ),
           1,
           180
         ) AS lastMessage,
         MAX(COALESCE(latest_message.created_at, 0),
             COALESCE(pending_message.created_at, 0)) AS lastMessageAt
       FROM ranked_conversations recent_conversation
       LEFT JOIN characters character
         ON character.id = recent_conversation.character_id
       LEFT JOIN custom_characters custom
         ON custom.id = recent_conversation.character_id AND custom.user_id = ?1
       LEFT JOIN messages latest_message
         ON latest_message.rowid = (
           SELECT candidate_message.rowid
           FROM messages candidate_message
           WHERE candidate_message.conversation_id = recent_conversation.id
             AND candidate_message.status = 'complete'
             AND candidate_message.kind = 'chat'
             AND ${visibleMessageSql('candidate_message', 'recent_conversation.active_branch_id')}
           ORDER BY candidate_message.created_at DESC, candidate_message.rowid DESC
           LIMIT 1
         )
       LEFT JOIN messages pending_message
         ON pending_message.rowid = (
           SELECT pending.rowid FROM messages pending
           WHERE pending.conversation_id = recent_conversation.id
             AND pending.role = 'user' AND pending.status = 'processing'
           ORDER BY pending.created_at DESC, pending.rowid DESC
           LIMIT 1
         )
       WHERE recent_conversation.recent_rank = 1
         AND (latest_message.rowid IS NOT NULL OR pending_message.rowid IS NOT NULL)
       ORDER BY
         lastMessageAt DESC,
         recent_conversation.last_message_at DESC,
         recent_conversation.id DESC`,
    )
    .bind(userId)
    .all<Omit<RecentConversation, 'available' | 'pending'> & { available: number; pending: number }>();

  return result.results.map((row) => ({ ...row, available: Boolean(row.available), pending: Boolean(row.pending) }));
}

export async function listMessages(db: D1Database, conversationId: string, branchId?: string) {
  const result = await db
    .prepare(
      `SELECT m.id, m.role, m.content, m.reasoning, m.kind, m.created_at AS createdAt
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.conversation_id = ?1 AND m.status = 'complete'
         AND ${visibleMessageSql('m', 'COALESCE(?2, c.active_branch_id)')}
       ORDER BY m.created_at ASC, m.rowid ASC`,
    )
    .bind(conversationId, branchId ?? null)
    .all<StoredMessage>();
  return result.results;
}

export async function resetCharacterConversations(
  db: D1Database,
  userId: string,
  characterId: string,
  conversationVersion: number,
  expectedConversationId: string | null,
) {
  await cleanupStaleMessages(db, userId, characterId);
  await ensureConversationState(db, userId, characterId);
  const mutationId = crypto.randomUUID();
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
  const mutationGuard = `EXISTS (
    SELECT 1 FROM conversation_states WHERE user_id = ?1 AND character_id = ?2
      AND last_mutation_id = ?3
  )`;
  const [pendingResult, claimResult, messagesResult, conversationsResult] = await db.batch([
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
    db.prepare(
      `UPDATE conversation_states SET revision = revision + 1, last_mutation_id = ?5
       WHERE user_id = ?1 AND character_id = ?2 AND revision = ?3
         AND (SELECT id FROM conversations WHERE user_id = ?1 AND character_id = ?2
           ORDER BY last_message_at DESC, created_at DESC, id DESC LIMIT 1) IS ?4
         AND ${processingGuard}`,
    ).bind(userId, characterId, conversationVersion, expectedConversationId, mutationId),
    db
      .prepare(
        `DELETE FROM messages
         WHERE conversation_id IN (
           SELECT id FROM conversations
           WHERE user_id = ?1 AND character_id = ?2
         )
         AND ${mutationGuard}`,
      )
      .bind(userId, characterId, mutationId),
    db
      .prepare(
        `DELETE FROM conversations
         WHERE user_id = ?1 AND character_id = ?2
           AND ${mutationGuard}`,
      )
      .bind(userId, characterId, mutationId),
  ]);
  const pendingRow = pendingResult.results?.[0] as
    | { hasProcessing?: number }
    | undefined;

  return {
    hasProcessing: Number(pendingRow?.hasProcessing ?? 0) === 1,
    expired: Number(claimResult.meta?.changes ?? 0) !== 1,
    conversationVersion: conversationVersion + 1,
    deletedMessages: Number(messagesResult.meta?.changes ?? 0),
    deletedConversations: Number(conversationsResult.meta?.changes ?? 0),
  };
}

export async function readConversationSnapshot(db: D1Database, userId: string, characterId: string) {
  await ensureConversationState(db, userId, characterId);
  const latest = `SELECT id FROM conversations WHERE user_id = ?1 AND character_id = ?2
    ORDER BY last_message_at DESC, created_at DESC, id DESC LIMIT 1`;
  // These reads share a D1 transaction: no mixing pre-reset messages with a post-reset version.
  const [state, conversations, messages, pending, branches] = await db.batch([
    db.prepare('SELECT revision FROM conversation_states WHERE user_id = ?1 AND character_id = ?2').bind(userId, characterId),
    db.prepare(`SELECT id, active_branch_id AS activeBranchId FROM conversations WHERE id = (${latest})`).bind(userId, characterId),
    db.prepare(`SELECT m.id, m.role, m.content, m.kind, m.created_at AS createdAt FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.conversation_id = (${latest}) AND m.status = 'complete'
        AND ${visibleMessageSql('m', 'c.active_branch_id')}
      ORDER BY m.created_at ASC, m.rowid ASC`).bind(userId, characterId),
    db.prepare(`SELECT EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.user_id = ?1 AND c.character_id = ?2 AND m.role = 'user' AND m.status = 'processing') AS pending`).bind(userId, characterId),
    db.prepare(`SELECT b.id, b.action, b.created_at AS createdAt FROM chat_branches b JOIN messages u ON u.id = b.id
      WHERE b.conversation_id = (${latest}) AND u.status = 'complete'
        AND EXISTS (SELECT 1 FROM messages a WHERE a.conversation_id = b.conversation_id AND a.branch_id = b.id AND a.role = 'assistant' AND a.status = 'complete')
        AND NOT EXISTS (SELECT 1 FROM usage_ledger WHERE reference_id = 'message_refund:' || ?1 || ':' || b.id)
      ORDER BY b.created_at, b.rowid`).bind(userId, characterId),
  ]);
  return {
    conversationVersion: Number((state.results[0] as { revision: number }).revision),
    conversation: (conversations.results[0] as { id: string; activeBranchId: string } | undefined) ?? null,
    branches: [{ id: '', action: 'original', createdAt: 0 }, ...branches.results] as ConversationBranch[],
    messages: (messages.results as StoredMessage[]).filter((message) => message.kind !== 'character_card'),
    pending: Boolean((pending.results[0] as { pending: number }).pending),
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
  reasoning,
}: {
  db: D1Database;
  userId: string;
  conversationId: string;
  userMessageId: string;
  messageId: string;
  content: string;
  model: string;
  reasoning?: string;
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
           AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = ?2 AND c.user_id = ?4)
           AND (NOT EXISTS (SELECT 1 FROM chat_branches WHERE id = ?1) OR EXISTS (
             SELECT 1 FROM chat_branches b JOIN conversations c ON c.id = b.conversation_id
             JOIN conversation_states s ON s.user_id = c.user_id AND s.character_id = c.character_id
             WHERE b.id = ?1 AND b.conversation_id = ?2 AND b.parent_branch_id = c.active_branch_id AND s.last_mutation_id = ?1
           ))
           AND NOT EXISTS (
             SELECT 1 FROM usage_ledger WHERE reference_id = ?3
           )`,
      )
      .bind(userMessageId, conversationId, refundReference, userId),
    db
      .prepare(
        `INSERT INTO messages
           (id, conversation_id, role, content, model, status, created_at, reasoning, branch_id)
         SELECT ?1, ?2, 'assistant', ?3, ?4, 'complete', ?5, ?8, (SELECT branch_id FROM messages WHERE id = ?6)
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
        reasoning ?? null,
      ),
    db.prepare(`UPDATE conversations SET active_branch_id = ?1, admin_version = admin_version + 1, last_admin_request_id = NULL
      WHERE id = ?2 AND user_id = ?3
        AND EXISTS (SELECT 1 FROM chat_branches WHERE id = ?1 AND conversation_id = ?2 AND parent_branch_id = conversations.active_branch_id)
        AND EXISTS (SELECT 1 FROM messages WHERE id = ?4 AND conversation_id = ?2 AND branch_id = ?1 AND status = 'complete')`)
      .bind(userMessageId, conversationId, userId, messageId),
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
