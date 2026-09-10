import type { CharacterProfile } from './characters';
import { publicCustomCharacter, type CustomCharacterData } from './custom-character-profile';

export async function readCustomCharacter(db: D1Database, userId: string) {
  return db.prepare(`SELECT id, name, system_prompt AS systemPrompt, version, updated_at AS updatedAt
    FROM custom_characters WHERE user_id = ?1`).bind(userId).first<CustomCharacterData>();
}

export function customCharacterProfile(card: CustomCharacterData): CharacterProfile {
  return { ...publicCustomCharacter(card), systemPrompt: card.systemPrompt };
}

export async function saveCustomCharacter(db: D1Database, userId: string, input: {
  name: string; systemPrompt: string; version: number | null;
}) {
  const now = Math.floor(Date.now() / 1000);
  const statement = input.version === null
    ? db.prepare(`INSERT INTO custom_characters (user_id, id, name, system_prompt, version, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5) ON CONFLICT(user_id) DO NOTHING`)
      .bind(userId, `custom:${crypto.randomUUID()}`, input.name, input.systemPrompt, now)
    : db.prepare(`UPDATE custom_characters SET name = ?1, system_prompt = ?2, version = version + 1, updated_at = ?3
        WHERE user_id = ?4 AND version = ?5`)
      .bind(input.name, input.systemPrompt, now, userId, input.version);
  // Atomic compare-and-swap and return the very version this editor saved.
  const [saved, current] = await db.batch([statement,
    db.prepare(`SELECT id, name, system_prompt AS systemPrompt, version, updated_at AS updatedAt
      FROM custom_characters WHERE user_id = ?1`).bind(userId),
  ]);
  return Number(saved.meta?.changes ?? 0) === 1 ? current.results[0] as CustomCharacterData : null;
}
