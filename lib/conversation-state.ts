export function isConversationVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export async function ensureConversationState(db: D1Database, userId: string, characterId: string) {
  await db.prepare(
    `INSERT INTO conversation_states (user_id, character_id, revision)
     VALUES (?1, ?2, 0) ON CONFLICT(user_id, character_id) DO NOTHING`,
  ).bind(userId, characterId).run();
}
