import { cleanupStaleMessages, ensureUserAccount, MAX_PROCESSING_SECONDS, STALE_PROCESSING_SECONDS } from './credits';
import type { Viewer } from './telegram-auth';

type StatusRow = {
  status: string; balance: number; published: number; conversationVersion: number;
  pendingId: string | null; pendingSince: number | null; lastProgressAt: number | null;
};

// One indexed read on the normal polling path. Never reload prompts or the full
// transcript, rewrite the account, or scan unrelated characters on every tick.
export async function readConversationStatus(db: D1Database, viewer: Viewer, characterId: string) {
  const read = () => db.prepare(
    `SELECT u.status, u.credit_balance AS balance,
       (EXISTS (SELECT 1 FROM characters WHERE id = ?2 AND status = 'published')
         OR EXISTS (SELECT 1 FROM custom_characters WHERE id = ?2 AND user_id = ?1)) AS published,
       COALESCE((SELECT revision FROM conversation_states WHERE user_id = ?1 AND character_id = ?2), 0) AS conversationVersion,
       m.id AS pendingId, m.created_at AS pendingSince,
       COALESCE(m.processing_updated_at, m.created_at) AS lastProgressAt
     FROM users u
     LEFT JOIN conversations c ON c.user_id = u.id AND c.character_id = ?2
     LEFT JOIN messages m ON m.conversation_id = c.id AND m.role = 'user' AND m.status = 'processing'
     WHERE u.id = ?1
     ORDER BY m.id IS NULL ASC, m.created_at ASC LIMIT 1`,
  ).bind(viewer.id, characterId).first<StatusRow>();
  let row = await read();
  if (!row) { await ensureUserAccount(db, viewer); row = await read(); }
  if (!row) throw new Error('Account unavailable');
  let recovered = false;
  const now = Math.floor(Date.now() / 1000);
  if (row.pendingId && (now - row.lastProgressAt! >= STALE_PROCESSING_SECONDS || now - row.pendingSince! >= MAX_PROCESSING_SECONDS)) {
    const refundReference = `message_refund:${viewer.id}:${row.pendingId}`;
    await cleanupStaleMessages(db, viewer.id, characterId);
    row = await read();
    if (!row) throw new Error('Account unavailable after recovery');
    // A live reply may win the race and complete before cleanup. Do not claim
    // a refund just because the row is no longer processing.
    recovered = Boolean(await db.prepare(
      "SELECT 1 AS found FROM usage_ledger WHERE reference_id = ?1 AND user_id = ?2 AND type = 'message_refund'",
    ).bind(refundReference, viewer.id).first());
  }
  return { status: row.status, published: Boolean(row.published), balance: row.balance,
    conversationVersion: row.conversationVersion, pending: Boolean(row.pendingId),
    pendingSince: row.pendingSince, lastProgressAt: row.lastProgressAt, recovered };
}
