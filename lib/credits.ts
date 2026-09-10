import type { Viewer } from '@/lib/telegram-auth';
import { ensureConversationState } from '@/lib/conversation-state';
import { visibleMessageSql, type BranchChange } from './message-branches';

export const WELCOME_CREDIT = 4_000;
export const MESSAGE_CREDIT_COST = 1_000;
export const STALE_PROCESSING_SECONDS = 120;
export const MAX_PROCESSING_SECONDS = 22 * 60;

export type CreditAccount = {
  balance: number;
  status: string;
  welcomeCreditGrantedAt: number | null;
};

function changed(result: D1Result<unknown>) {
  return Number(result.meta?.changes ?? 0);
}

async function readCreditAccount(db: D1Database, userId: string) {
  const row = await db
    .prepare(
      `SELECT credit_balance AS balance, status,
              welcome_credit_granted_at AS welcomeCreditGrantedAt
       FROM users
       WHERE id = ?1
       LIMIT 1`,
    )
    .bind(userId)
    .first<CreditAccount>();
  return row
    ? {
        balance: Number(row.balance),
        status: row.status,
        welcomeCreditGrantedAt:
          row.welcomeCreditGrantedAt === null
            ? null
            : Number(row.welcomeCreditGrantedAt),
      }
    : null;
}

export async function ensureUserAccount(db: D1Database, viewer: Viewer) {
  const now = Math.floor(Date.now() / 1000);
  const welcomeReference = `welcome:${viewer.id}`;
  const welcomeLedgerId = crypto.randomUUID();
  const [upsertResult, grantResult, ledgerResult] = await db.batch([
    db
      .prepare(
        `INSERT INTO users
           (id, telegram_user_id, display_name, username, locale, status,
            created_at, updated_at)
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
    db
      .prepare(
        `UPDATE users
         SET credit_balance = credit_balance + ?1,
             welcome_credit_granted_at = ?2,
             last_credit_request_id = ?3,
             updated_at = ?2,
             admin_version = admin_version + 1,
             last_admin_request_id = NULL
         WHERE id = ?4
           AND status = 'active'
           AND welcome_credit_granted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM usage_ledger WHERE reference_id = ?3
           )`,
      )
      .bind(WELCOME_CREDIT, now, welcomeReference, viewer.id),
    db
      .prepare(
        `INSERT INTO usage_ledger
           (id, user_id, type, amount, reference_id, balance_after, created_at)
         SELECT ?1, id, 'welcome_bonus', ?2, ?3, credit_balance, ?4
         FROM users
         WHERE id = ?5
           AND status = 'active'
           AND welcome_credit_granted_at = ?4
           AND last_credit_request_id = ?3
         ON CONFLICT(reference_id) DO NOTHING`,
      )
      .bind(welcomeLedgerId, WELCOME_CREDIT, welcomeReference, now, viewer.id),
  ]);

  if (
    changed(upsertResult) < 1 ||
    changed(grantResult) !== changed(ledgerResult)
  ) {
    throw new Error('Could not initialize the credit account consistently');
  }

  await cleanupStaleMessages(db, viewer.id);

  const account = await readCreditAccount(db, viewer.id);
  if (!account) throw new Error('Credit account was not created');
  return account;
}

export async function cleanupStaleMessages(db: D1Database, userId: string, characterId?: string) {
  const now = Math.floor(Date.now() / 1000);
  const staleMessages = await db
    .prepare(
      `SELECT m.id
       FROM conversations c
       JOIN messages m ON m.conversation_id = c.id
       WHERE c.user_id = ?1
         AND m.role = 'user'
         AND m.status = 'processing'
         AND (COALESCE(m.processing_updated_at, m.created_at) <= ?2 OR m.created_at <= ?5)
         AND (?3 IS NULL OR c.character_id = ?3)
       ORDER BY m.created_at ASC
       LIMIT ?4`,
    )
    .bind(userId, now - STALE_PROCESSING_SECONDS, characterId ?? null, characterId ? 50 : 5, now - MAX_PROCESSING_SECONDS)
    .all<{ id: string }>();
  for (const message of staleMessages.results) {
    await refundMessageCharge(db, userId, message.id, now - STALE_PROCESSING_SECONDS);
  }
}

export type ChargeMessageResult =
  | { ok: true; balance: number; conversationVersion: number }
  | {
      ok: false;
      reason: 'conflict' | 'duplicate' | 'inactive' | 'insufficient' | 'processing' | 'expired' | 'started';
      balance: number;
      status: string;
    };

export async function chargeAndSaveUserMessage({
  db,
  viewer,
  conversationId,
  characterId,
  characterName,
  messageId,
  content,
  isNewConversation,
  messageKind = 'chat',
  conversationVersion,
  customCharacterVersion,
  branchChange,
}: {
  db: D1Database;
  viewer: Viewer;
  conversationId: string;
  characterId: string;
  characterName: string;
  messageId: string;
  content: string;
  isNewConversation: boolean;
  messageKind?: 'chat' | 'character_card';
  conversationVersion: number;
  customCharacterVersion?: number;
  branchChange?: BranchChange;
}): Promise<ChargeMessageResult> {
  const chargeReference = `message_charge:${viewer.id}:${messageId}`;
  const existingCharge = await db
    .prepare(
      `SELECT user_id, type, amount
       FROM usage_ledger
       WHERE reference_id = ?1
       LIMIT 1`,
    )
    .bind(chargeReference)
    .first<{ user_id: string; type: string; amount: number }>();
  if (
    existingCharge?.user_id === viewer.id &&
    existingCharge.type === 'message_charge' &&
    Number(existingCharge.amount) === -MESSAGE_CREDIT_COST
  ) {
    const account = await readCreditAccount(db, viewer.id);
    return {
      ok: false,
      reason: 'duplicate',
      balance: account?.balance ?? 0,
      status: account?.status ?? 'missing',
    };
  }
  if (existingCharge) {
    const account = await readCreditAccount(db, viewer.id);
    return {
      ok: false,
      reason: 'conflict',
      balance: account?.balance ?? 0,
      status: account?.status ?? 'missing',
    };
  }

  const now = Math.floor(Date.now() / 1000);
  const ledgerId = crypto.randomUUID();
  await ensureConversationState(db, viewer.id, characterId);
  const conversationGuard = isNewConversation
    ? `NOT EXISTS (SELECT 1 FROM conversations WHERE id = ?6)`
    : `EXISTS (
         SELECT 1 FROM conversations
         WHERE id = ?6 AND user_id = ?4 AND character_id = ?7
       )`;
  const chargeStatement = db
    .prepare(
      `UPDATE users
       SET credit_balance = credit_balance - ?1,
           last_credit_request_id = ?2,
           updated_at = ?3,
           admin_version = admin_version + 1,
           last_admin_request_id = NULL
       WHERE id = ?4
         AND status = 'active'
         AND credit_balance >= ?1
         AND NOT EXISTS (
           SELECT 1 FROM usage_ledger WHERE reference_id = ?2
         )
         AND NOT EXISTS (SELECT 1 FROM messages WHERE id = ?5)
         AND ${conversationGuard}
         AND (substr(?7, 1, 7) != 'custom:' OR EXISTS (
           SELECT 1 FROM custom_characters WHERE id = ?7 AND user_id = ?4 AND version = ?10
         ))
         AND (?11 IS NULL OR EXISTS (
           SELECT 1 FROM messages source JOIN messages target ON target.conversation_id = source.conversation_id
             JOIN conversations c ON c.id = source.conversation_id
           WHERE c.id = ?6 AND c.active_branch_id = ?11 AND source.id = ?12 AND target.id = ?13
             AND source.status = 'complete' AND source.role = 'user' AND source.admin_version = ?14
             AND target.status = 'complete' AND target.admin_version = ?15
             AND ${visibleMessageSql('source', '?11')} AND ${visibleMessageSql('target', '?11')}
         ))
         AND EXISTS (
           SELECT 1 FROM conversation_states
           WHERE user_id = ?4 AND character_id = ?7 AND revision = ?9
         )
         AND NOT EXISTS (
           SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE c.user_id = ?4 AND c.character_id = ?7
             AND m.role = 'user' AND m.status = 'processing'
         )
         AND (?11 IS NOT NULL OR ?8 != 'character_card' OR NOT EXISTS (
           SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE c.user_id = ?4 AND c.character_id = ?7
             AND m.status IN ('processing', 'complete')
         ))`,
    )
    .bind(
      MESSAGE_CREDIT_COST,
      chargeReference,
      now,
      viewer.id,
      messageId,
      conversationId,
      characterId,
      messageKind,
      conversationVersion,
      customCharacterVersion ?? null,
      branchChange?.parentBranchId ?? null,
      branchChange?.sourceMessageId ?? null,
      branchChange?.targetMessageId ?? null,
      branchChange?.sourceVersion ?? null,
      branchChange?.targetVersion ?? null,
    );
  const ledgerStatement = db
    .prepare(
      `INSERT INTO usage_ledger
         (id, user_id, type, amount, reference_id, balance_after, created_at)
       SELECT ?1, id, 'message_charge', ?2, ?3, credit_balance, ?4
       FROM users
       WHERE id = ?5 AND last_credit_request_id = ?3
       ON CONFLICT(reference_id) DO NOTHING`,
    )
    .bind(ledgerId, -MESSAGE_CREDIT_COST, chargeReference, now, viewer.id);
  const conversationStatement = isNewConversation
    ? db
        .prepare(
          `INSERT INTO conversations
             (id, user_id, character_id, title, summary, last_message_at, created_at)
           SELECT ?1, ?2, ?3, ?4, '', ?5, ?5
           WHERE EXISTS (
             SELECT 1 FROM usage_ledger
             WHERE reference_id = ?6 AND user_id = ?2 AND id = ?7
           )
           ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          conversationId,
          viewer.id,
          characterId,
          `与${characterName}的故事`,
          now,
          chargeReference,
          ledgerId,
        )
    : db
        .prepare(
          `UPDATE conversations
           SET last_message_at = ?1
           WHERE id = ?2 AND user_id = ?3 AND character_id = ?4
             AND EXISTS (
               SELECT 1 FROM usage_ledger
               WHERE reference_id = ?5 AND user_id = ?3 AND id = ?6
             )`,
        )
        .bind(
          now,
          conversationId,
          viewer.id,
          characterId,
          chargeReference,
          ledgerId,
        );
  const messageStatement = db
    .prepare(
      `INSERT INTO messages
         (id, conversation_id, role, content, status, created_at, kind, branch_id)
       SELECT ?1, ?2, 'user', ?3, 'processing', ?4, ?9, COALESCE(?10, (SELECT active_branch_id FROM conversations WHERE id = ?2))
       WHERE EXISTS (
         SELECT 1 FROM usage_ledger
         WHERE reference_id = ?5 AND user_id = ?6 AND id = ?8
       )
       AND EXISTS (
         SELECT 1 FROM conversations
         WHERE id = ?2 AND user_id = ?6 AND character_id = ?7
       )
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      messageId,
      conversationId,
      content,
      now,
      chargeReference,
      viewer.id,
      characterId,
      ledgerId,
      messageKind,
      branchChange ? messageId : null,
    );

  const branchStatements = branchChange ? [
    db.prepare(`INSERT INTO chat_branches (id, conversation_id, parent_branch_id, target_message_id, action, created_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM usage_ledger WHERE id = ?7 AND reference_id = ?8)`)
      .bind(messageId, conversationId, branchChange.parentBranchId, branchChange.targetMessageId, branchChange.action, now, ledgerId, chargeReference),
    db.prepare(`INSERT INTO branch_messages (branch_id, message_id)
      SELECT ?1, m.id FROM messages m JOIN messages source ON source.id = ?3
      WHERE m.conversation_id = ?2 AND m.status = 'complete'
        AND ${visibleMessageSql('m', '?4')}
        AND (m.created_at < source.created_at OR (m.created_at = source.created_at AND m.rowid < source.rowid))
        AND EXISTS (SELECT 1 FROM usage_ledger WHERE id = ?5 AND reference_id = ?6)`)
      .bind(messageId, conversationId, branchChange.sourceMessageId, branchChange.parentBranchId, ledgerId, chargeReference),
  ] : [];

  const [chargeResult, ledgerResult, conversationResult, messageResult, versionResult] =
    await db.batch([
      chargeStatement,
      ledgerStatement,
      conversationStatement,
      messageStatement,
      db.prepare(
        `UPDATE conversation_states SET revision = revision + 1, last_mutation_id = ?1
         WHERE user_id = ?2 AND character_id = ?3 AND revision = ?4
           AND EXISTS (SELECT 1 FROM usage_ledger WHERE id = ?5 AND reference_id = ?6)`,
      ).bind(messageId, viewer.id, characterId, conversationVersion, ledgerId, chargeReference),
      ...branchStatements,
    ]);
  const account = await readCreditAccount(db, viewer.id);
  if (!account) throw new Error('Credit account disappeared during charge');

  if (changed(chargeResult) === 1) {
    if (
      changed(ledgerResult) !== 1 ||
      changed(conversationResult) !== 1 ||
      changed(messageResult) !== 1 || changed(versionResult) !== 1
    ) {
      throw new Error('Message charge was not persisted consistently');
    }
    return { ok: true, balance: account.balance, conversationVersion: conversationVersion + 1 };
  }

  const duplicate = await db
    .prepare(
      `SELECT 1 AS found
       FROM usage_ledger
       WHERE reference_id = ?1
         AND user_id = ?2
         AND type = 'message_charge'
         AND amount = ?3
       LIMIT 1`,
    )
    .bind(chargeReference, viewer.id, -MESSAGE_CREDIT_COST)
    .first<{ found: number }>();
  const state = await db.prepare(
    `SELECT revision,
       EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.user_id = ?1 AND c.character_id = ?2 AND m.status = 'processing') AS pending,
       EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.user_id = ?1 AND c.character_id = ?2 AND m.status = 'complete') AS started,
       EXISTS (SELECT 1 FROM conversations WHERE id = ?3 AND user_id = ?1 AND character_id = ?2) AS present
     FROM conversation_states WHERE user_id = ?1 AND character_id = ?2`,
  ).bind(viewer.id, characterId, conversationId).first<{ revision: number; pending: number; started: number; present: number }>();
  return {
    ok: false,
    reason: duplicate
      ? 'duplicate'
      : account.status !== 'active'
        ? 'inactive'
        : account.balance < MESSAGE_CREDIT_COST
          ? 'insufficient'
          : state?.pending ? 'processing'
          : !state || state.revision !== conversationVersion || (!isNewConversation && !state.present) ? 'expired'
          : messageKind === 'character_card' && state.started ? 'started'
          : 'conflict',
    balance: account.balance,
    status: account.status,
  };
}

export async function refundMessageCharge(
  db: D1Database,
  userId: string,
  messageId: string,
  staleBefore?: number,
) {
  const chargeReference = `message_charge:${userId}:${messageId}`;
  const refundReference = `message_refund:${userId}:${messageId}`;
  const refundLedgerId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const [refundResult, ledgerResult] = await db.batch([
    db
      .prepare(
        `UPDATE users
         SET credit_balance = credit_balance + ?1,
             last_credit_request_id = ?2,
             updated_at = ?3,
             admin_version = admin_version + 1,
             last_admin_request_id = NULL
         WHERE id = ?4
           AND EXISTS (
             SELECT 1 FROM usage_ledger
             WHERE reference_id = ?5 AND user_id = ?4
               AND type = 'message_charge' AND amount = ?6
           )
           AND NOT EXISTS (
             SELECT 1 FROM usage_ledger WHERE reference_id = ?2
           )
           AND EXISTS (
             SELECT 1 FROM messages m
             JOIN conversations c ON c.id = m.conversation_id
             WHERE m.id = ?7 AND c.user_id = ?4
               AND m.role = 'user' AND m.status = 'processing'
               AND (?8 IS NULL OR COALESCE(m.processing_updated_at, m.created_at) <= ?8 OR m.created_at <= ?9)
           )`,
      )
      .bind(
        MESSAGE_CREDIT_COST,
        refundReference,
        now,
        userId,
        chargeReference,
        -MESSAGE_CREDIT_COST,
        messageId,
        staleBefore ?? null,
        now - MAX_PROCESSING_SECONDS,
      ),
    db
      .prepare(
        `INSERT INTO usage_ledger
           (id, user_id, type, amount, reference_id, balance_after, created_at)
         SELECT ?1, id, 'message_refund', ?2, ?3, credit_balance, ?4
         FROM users
         WHERE id = ?5 AND last_credit_request_id = ?3
         ON CONFLICT(reference_id) DO NOTHING`,
      )
      .bind(refundLedgerId, MESSAGE_CREDIT_COST, refundReference, now, userId),
    db
      .prepare(
        `UPDATE messages
         SET status = 'failed',
             admin_version = admin_version + 1,
             last_admin_request_id = NULL
         WHERE id = ?1 AND status != 'failed'
           AND EXISTS (
             SELECT 1 FROM usage_ledger
             WHERE reference_id = ?2 AND user_id = ?3
               AND type = 'message_refund' AND amount = ?4
           )`,
      )
      .bind(messageId, refundReference, userId, MESSAGE_CREDIT_COST),
  ]);

  if (changed(refundResult) === 1 && changed(ledgerResult) !== 1) {
    throw new Error('Message refund was not persisted consistently');
  }

  const account = await readCreditAccount(db, userId);
  if (!account) throw new Error('Credit account disappeared during refund');
  if (staleBefore === undefined) {
    const confirmed = await db.prepare(
      'SELECT 1 AS found FROM usage_ledger WHERE reference_id = ?1 AND user_id = ?2',
    ).bind(refundReference, userId).first<{ found: number }>();
    if (!confirmed) throw new Error('Refund not confirmed; the message may already be complete');
  }
  return account.balance;
}

export async function touchProcessingMessage(db: D1Database, userId: string, messageId: string) {
  const result = await db.prepare(
    `UPDATE messages SET processing_updated_at = ?1
     WHERE id = ?2 AND role = 'user' AND status = 'processing'
       AND conversation_id IN (SELECT id FROM conversations WHERE user_id = ?3)`,
  ).bind(Math.floor(Date.now() / 1000), messageId, userId).run();
  return changed(result) === 1;
}
