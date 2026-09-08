import type { Viewer } from '@/lib/telegram-auth';

export type StoredMessage = {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  createdAt: number;
};

export async function getUserStatus(db: D1Database, userId: string) {
  const user = await db
    .prepare('SELECT status FROM users WHERE id = ?1 LIMIT 1')
    .bind(userId)
    .first<{ status: string }>();
  return user?.status;
}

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

export async function saveUserMessage({
  db,
  viewer,
  conversationId,
  characterId,
  characterName,
  messageId,
  content,
  isNewConversation,
}: {
  db: D1Database;
  viewer: Viewer;
  conversationId: string;
  characterId: string;
  characterName: string;
  messageId: string;
  content: string;
  isNewConversation: boolean;
}) {
  const now = Math.floor(Date.now() / 1000);
  const statements = [
    db
      .prepare(
        `INSERT INTO users (id, telegram_user_id, display_name, username, locale, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET
           display_name = excluded.display_name,
           username = excluded.username,
           locale = excluded.locale,
           updated_at = excluded.updated_at`,
      )
      .bind(
        viewer.id,
        viewer.telegramUserId ?? null,
        viewer.displayName,
        viewer.username ?? null,
        viewer.locale,
        now,
      ),
    isNewConversation
      ? db
          .prepare(
            `INSERT INTO conversations (id, user_id, character_id, title, summary, last_message_at, created_at)
             VALUES (?1, ?2, ?3, ?4, '', ?5, ?5)`,
          )
          .bind(
            conversationId,
            viewer.id,
            characterId,
            `与${characterName}的故事`,
            now,
          )
      : db
          .prepare(
            `UPDATE conversations
             SET last_message_at = ?1
             WHERE id = ?2 AND user_id = ?3`,
          )
          .bind(now, conversationId, viewer.id),
    db
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, status, created_at)
         VALUES (?1, ?2, 'user', ?3, 'complete', ?4)`,
      )
      .bind(messageId, conversationId, content, now),
  ];
  await db.batch(statements);
}

export async function saveAssistantMessage({
  db,
  conversationId,
  messageId,
  content,
  model,
}: {
  db: D1Database;
  conversationId: string;
  messageId: string;
  content: string;
  model: string;
}) {
  const now = Math.floor(Date.now() / 1000);
  await db.batch([
    db
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, model, status, created_at)
         VALUES (?1, ?2, 'assistant', ?3, ?4, 'complete', ?5)`,
      )
      .bind(messageId, conversationId, content, model, now),
    db
      .prepare(`UPDATE conversations SET last_message_at = ?1 WHERE id = ?2`)
      .bind(now, conversationId),
  ]);
}
