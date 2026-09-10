// Only internal SQL aliases/expressions enter this helper, never request strings.
export const visibleMessageSql = (alias: string, branch: string) =>
  `(${alias}.branch_id = ${branch} OR EXISTS (SELECT 1 FROM branch_messages bm WHERE bm.branch_id = ${branch} AND bm.message_id = ${alias}.id))`;

export type BranchChange = {
  action: 'edit' | 'regenerate'; parentBranchId: string;
  sourceMessageId: string; targetMessageId: string; sourceVersion: number; targetVersion: number;
};
export type ConversationBranch = { id: string; action: 'original' | 'edit' | 'regenerate'; createdAt: number };

export async function prepareBranchChange(db: D1Database, conversationId: string, userId: string,
  targetMessageId: string, action: 'edit' | 'regenerate') {
  // Fetch only the input being revised, not a second copy of the full transcript.
  const row = await db.prepare(`SELECT source.id AS sourceId, source.role AS sourceRole, source.content,
      source.kind, source.admin_version AS sourceVersion, target.admin_version AS targetVersion,
      target.role AS targetRole, target.kind AS targetKind, c.active_branch_id AS branchId
    FROM messages target JOIN conversations c ON c.id = target.conversation_id
    JOIN messages source ON source.rowid = CASE WHEN ?4 = 'edit' THEN target.rowid ELSE (
      SELECT m.rowid FROM messages m WHERE m.conversation_id = c.id AND m.status = 'complete'
        AND ${visibleMessageSql('m', 'c.active_branch_id')}
        AND (m.created_at < target.created_at OR (m.created_at = target.created_at AND m.rowid < target.rowid))
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) END
    WHERE c.id = ?1 AND c.user_id = ?2 AND target.id = ?3 AND target.status = 'complete'
      AND ${visibleMessageSql('target', 'c.active_branch_id')}`).bind(conversationId, userId, targetMessageId, action)
    .first<{ sourceId: string; sourceRole: string; content: string; kind: string; sourceVersion: number; targetVersion: number;
      targetRole: string; targetKind: string; branchId: string }>();
  if (!row || (action === 'edit' ? row.targetRole !== 'user' || row.targetKind === 'character_card' : row.targetRole !== 'assistant')) return null;
  // A legacy static greeting with no stored input cannot be regenerated.
  if (row.sourceRole !== 'user') return null;
  return { sourceContent: row.content, isOpening: row.kind === 'character_card',
    change: { action, parentBranchId: row.branchId, targetMessageId, sourceMessageId: row.sourceId,
      sourceVersion: row.sourceVersion, targetVersion: row.targetVersion } satisfies BranchChange };
}

export async function selectConversationBranch(db: D1Database, userId: string, characterId: string,
  conversationId: string, version: number, branchId: string) {
  const mutation = crypto.randomUUID();
  const [claimed] = await db.batch([
    db.prepare(`UPDATE conversation_states SET revision = revision + 1, last_mutation_id = ?6
      WHERE user_id = ?1 AND character_id = ?2 AND revision = ?3
        AND (SELECT id FROM conversations WHERE user_id = ?1 AND character_id = ?2 ORDER BY last_message_at DESC, created_at DESC, id DESC LIMIT 1) = ?4
        AND (?5 = '' OR EXISTS (SELECT 1 FROM chat_branches b JOIN messages u ON u.id = b.id
          WHERE b.id = ?5 AND b.conversation_id = ?4 AND u.status = 'complete'
            AND EXISTS (SELECT 1 FROM messages a WHERE a.conversation_id = ?4 AND a.branch_id = b.id AND a.role = 'assistant' AND a.status = 'complete')
            AND NOT EXISTS (SELECT 1 FROM usage_ledger WHERE reference_id = 'message_refund:' || ?1 || ':' || b.id)))
        AND NOT EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE c.user_id = ?1 AND c.character_id = ?2 AND m.role = 'user' AND m.status = 'processing')`)
      .bind(userId, characterId, version, conversationId, branchId, mutation),
    db.prepare(`UPDATE conversations SET active_branch_id = ?1, admin_version = admin_version + 1, last_admin_request_id = NULL
      WHERE id = ?2 AND user_id = ?3 AND character_id = ?4 AND EXISTS (
        SELECT 1 FROM conversation_states WHERE user_id = ?3 AND character_id = ?4 AND last_mutation_id = ?5)`)
      .bind(branchId, conversationId, userId, characterId, mutation),
  ]);
  return Number(claimed.meta.changes) === 1;
}
