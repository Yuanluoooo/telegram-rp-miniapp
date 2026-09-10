import { refundMessageCharge } from './credits';

// Reconcile only the turn whose stream this client lost. A delayed retry must
// never cancel another tab's newer turn, reset a conversation, or refund a reply
// that already committed. The refund/save transactions arbitrate that race.
export async function settleInterruptedMessage(db: D1Database, userId: string, characterId: string, messageId: string) {
  const read = () => db.prepare(
    `SELECT m.status, u.credit_balance AS balance,
       EXISTS (SELECT 1 FROM usage_ledger WHERE reference_id = ?4 AND user_id = ?1
         AND type = 'message_refund') AS refunded
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     JOIN users u ON u.id = c.user_id
     WHERE c.user_id = ?1 AND c.character_id = ?2 AND m.id = ?3 AND m.role = 'user'`,
  ).bind(userId, characterId, messageId, `message_refund:${userId}:${messageId}`)
    .first<{ status: string; balance: number; refunded: number }>();
  let row = await read();
  if (!row) return null;
  if (row.status === 'processing') {
    try { await refundMessageCharge(db, userId, messageId); }
    catch { /* Re-read: a complete reply may have won, or the commit ack was lost. */ }
    row = await read();
  }
  if (!row) return null;
  if (row.status !== 'complete' && !(row.status === 'failed' && row.refunded)) {
    throw new Error('interrupted_message_unconfirmed');
  }
  return { status: row.status as 'complete' | 'failed', balance: Number(row.balance), refunded: Boolean(row.refunded) };
}
