import {
  adminAuthError,
  adminJson,
  authenticateAdminRequest,
  isTrustedWriteRequest,
} from '@/lib/admin-auth';
import { getDatabase } from '@/lib/database';

const PAGE_SIZE = 20;

const TABLES = {
  users: {
    columns: [
      'id',
      'telegram_user_id',
      'display_name',
      'email',
      'username',
      'locale',
      'status',
      'credit_balance',
      'created_at',
      'updated_at',
    ],
    query: `SELECT u.id, u.telegram_user_id, u.display_name, e.email,
                   u.username, u.locale, u.status, u.credit_balance,
                   u.created_at, u.updated_at, u.admin_version
            FROM users u
            LEFT JOIN email_identities e ON e.user_id = u.id
            ORDER BY u.created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM users',
  },
  characters: {
    columns: [
      'id',
      'slug',
      'name',
      'subtitle',
      'description',
      'system_prompt',
      'first_message',
      'tags_json',
      'status',
      'chat_count',
      'created_at',
      'updated_at',
    ],
    query: `SELECT id, slug, name, subtitle, description, system_prompt, first_message,
                   tags_json, status, chat_count, created_at, updated_at, admin_version
            FROM characters ORDER BY created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM characters',
  },
  conversations: {
    columns: [
      'id',
      'user_id',
      'display_name',
      'username',
      'character_id',
      'character_name',
      'title',
      'summary',
      'last_message_at',
      'created_at',
    ],
    query: `SELECT c.id, c.user_id, u.display_name, u.username, c.character_id,
                   COALESCE(ch.name, c.character_id) AS character_name,
                   c.title, c.summary, c.last_message_at, c.created_at, c.admin_version
            FROM conversations c
            LEFT JOIN users u ON u.id = c.user_id
            LEFT JOIN characters ch ON ch.id = c.character_id
            ORDER BY c.last_message_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM conversations',
  },
  messages: {
    columns: [
      'id',
      'conversation_id',
      'display_name',
      'character_name',
      'role',
      'content',
      'model',
      'prompt_tokens',
      'completion_tokens',
      'status',
      'created_at',
    ],
    query: `SELECT m.id, m.conversation_id, u.display_name,
                   COALESCE(ch.name, c.character_id) AS character_name,
                   m.role, m.content, m.model, m.prompt_tokens, m.completion_tokens,
                   m.status, m.created_at, m.admin_version
            FROM messages m
            LEFT JOIN conversations c ON c.id = m.conversation_id
            LEFT JOIN users u ON u.id = c.user_id
            LEFT JOIN characters ch ON ch.id = c.character_id
            ORDER BY m.created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM messages',
  },
  usage_ledger: {
    columns: [
      'id',
      'user_id',
      'display_name',
      'type',
      'amount',
      'reference_id',
      'balance_after',
      'created_at',
    ],
    query: `SELECT l.id, l.user_id, u.display_name, l.type, l.amount,
                   l.reference_id, l.balance_after, l.created_at
            FROM usage_ledger l
            LEFT JOIN users u ON u.id = l.user_id
            ORDER BY l.created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM usage_ledger',
  },
  payments: {
    columns: [
      'id',
      'user_id',
      'display_name',
      'telegram_charge_id',
      'stars',
      'status',
      'created_at',
    ],
    query: `SELECT p.id, p.user_id, u.display_name, p.telegram_charge_id,
                   p.stars, p.status, p.created_at
            FROM payments p
            LEFT JOIN users u ON u.id = p.user_id
            ORDER BY p.created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM payments',
  },
  reports: {
    columns: [
      'id',
      'user_id',
      'display_name',
      'character_id',
      'character_name',
      'message_id',
      'reason',
      'status',
      'created_at',
    ],
    query: `SELECT r.id, r.user_id, u.display_name, r.character_id,
                   COALESCE(ch.name, r.character_id) AS character_name,
                   r.message_id, r.reason, r.status, r.created_at, r.admin_version
            FROM reports r
            LEFT JOIN users u ON u.id = r.user_id
            LEFT JOIN characters ch ON ch.id = r.character_id
            ORDER BY r.created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM reports',
  },
  admin_audit_logs: {
    columns: [
      'id',
      'request_id',
      'request_fingerprint',
      'admin_telegram_user_id',
      'action',
      'table_name',
      'record_id',
      'before_json',
      'after_json',
      'created_at',
    ],
    query: `SELECT id, request_id, request_fingerprint, admin_telegram_user_id,
                   action, table_name, record_id, before_json, after_json, created_at
            FROM admin_audit_logs ORDER BY created_at DESC`,
    count: 'SELECT COUNT(*) AS total FROM admin_audit_logs',
  },
} as const;

type TableKey = keyof typeof TABLES;

type FieldRule = {
  min: number;
  max: number;
  options?: readonly string[];
  jsonStringArray?: boolean;
  integerRange?: { min: number; max: number };
};

const EDIT_RULES: Partial<Record<TableKey, Record<string, FieldRule>>> = {
  users: {
    status: { min: 1, max: 20, options: ['active', 'suspended', 'banned'] },
    credit_balance: {
      min: 1,
      max: 10,
      integerRange: { min: 0, max: 1_000_000_000 },
    },
  },
  characters: {
    name: { min: 1, max: 80 },
    subtitle: { min: 1, max: 160 },
    description: { min: 1, max: 2000 },
    system_prompt: { min: 1, max: 12000 },
    first_message: { min: 1, max: 6000 },
    tags_json: { min: 2, max: 2000, jsonStringArray: true },
    status: { min: 1, max: 20, options: ['draft', 'published', 'archived'] },
  },
  conversations: {
    title: { min: 1, max: 200 },
    summary: { min: 0, max: 4000 },
  },
  messages: {
    content: { min: 1, max: 12000 },
    status: {
      min: 1,
      max: 20,
      options: ['complete', 'failed', 'flagged', 'hidden'],
    },
  },
  reports: {
    status: {
      min: 1,
      max: 20,
      options: ['open', 'reviewing', 'resolved', 'dismissed'],
    },
  },
};

function isTableKey(value: string | null): value is TableKey {
  return Boolean(value && Object.prototype.hasOwnProperty.call(TABLES, value));
}

function parseOffset(value: string | null) {
  const offset = Number(value);
  return Number.isSafeInteger(offset) && offset >= 0
    ? Math.min(offset, 1_000_000)
    : 0;
}

function readTotal(result: D1Result<unknown>) {
  const first = result.results?.[0] as { total?: number | string } | undefined;
  return Number(first?.total ?? 0);
}

function hasControlCharacters(value: string, allowTextWhitespace: boolean) {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (
      code === 127 ||
      (code < 32 &&
        !(allowTextWhitespace && (code === 9 || code === 10 || code === 13)))
    ) {
      return true;
    }
  }
  return false;
}

function validateChanges(table: TableKey, rawChanges: unknown) {
  const rules = EDIT_RULES[table];
  if (!rules) return { error: '这个数据表不允许直接修改' } as const;
  if (
    !rawChanges ||
    typeof rawChanges !== 'object' ||
    Array.isArray(rawChanges)
  ) {
    return { error: '修改内容格式不正确' } as const;
  }

  const changes: Record<string, string> = {};
  for (const [field, rawValue] of Object.entries(rawChanges)) {
    if (!Object.prototype.hasOwnProperty.call(rules, field)) {
      return { error: `字段 ${field} 不允许修改` } as const;
    }
    const rule = rules[field];
    if (!rule) return { error: `字段 ${field} 不允许修改` } as const;
    if (typeof rawValue !== 'string')
      return { error: `字段 ${field} 格式不正确` } as const;

    const value = rawValue.trim();
    if (hasControlCharacters(value, true)) {
      return { error: `字段 ${field} 含有不支持的控制字符` } as const;
    }
    if (value.length < rule.min || value.length > rule.max) {
      return {
        error: `字段 ${field} 长度需要在 ${rule.min}～${rule.max} 个字符之间`,
      } as const;
    }
    if (rule.options && !rule.options.includes(value)) {
      return { error: `字段 ${field} 的值不受支持` } as const;
    }
    if (rule.integerRange) {
      if (!/^(0|[1-9]\d*)$/.test(value)) {
        return { error: `字段 ${field} 必须是非负整数` } as const;
      }
      const integer = Number(value);
      if (
        !Number.isSafeInteger(integer) ||
        integer < rule.integerRange.min ||
        integer > rule.integerRange.max
      ) {
        return {
          error: `字段 ${field} 需要在 ${rule.integerRange.min}～${rule.integerRange.max} 之间`,
        } as const;
      }
      changes[field] = String(integer);
      continue;
    }
    if (rule.jsonStringArray) {
      try {
        const parsed = JSON.parse(value) as unknown;
        if (
          !Array.isArray(parsed) ||
          parsed.length > 12 ||
          parsed.some(
            (item) =>
              typeof item !== 'string' ||
              item.trim().length < 1 ||
              item.trim().length > 32 ||
              hasControlCharacters(item, false),
          )
        ) {
          return {
            error:
              '标签必须是最多 12 个、每个 1～32 字的字符串数组，例如 ["都市", "治愈"]',
          } as const;
        }
        changes[field] = JSON.stringify([
          ...new Set(parsed.map((item) => item.trim())),
        ]);
        continue;
      } catch {
        return { error: '标签 JSON 格式不正确' } as const;
      }
    }
    changes[field] = value;
  }

  if (Object.keys(changes).length === 0)
    return { error: '没有需要保存的修改' } as const;
  return { changes } as const;
}

export async function GET(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.ok) return adminAuthError(auth);

  const url = new URL(request.url);
  const table = url.searchParams.get('table');
  if (!isTableKey(table))
    return adminJson({ error: '数据表不存在' }, { status: 404 });

  const db = getDatabase();
  if (!db) return adminJson({ error: '数据库暂时不可用' }, { status: 503 });

  const offset = parseOffset(url.searchParams.get('offset'));
  const config = TABLES[table];
  try {
    const [rowsResult, countResult] = await db.batch([
      db.prepare(`${config.query} LIMIT ?1 OFFSET ?2`).bind(PAGE_SIZE, offset),
      db.prepare(config.count),
    ]);
    return adminJson({
      table,
      columns: config.columns,
      editableFields: Object.keys(EDIT_RULES[table] ?? {}),
      rows: rowsResult.results ?? [],
      total: readTotal(countResult),
      limit: PAGE_SIZE,
      offset,
    });
  } catch {
    return adminJson({ error: '读取数据失败' }, { status: 500 });
  }
}

type UpdateBody = {
  table?: string;
  id?: string;
  requestId?: string;
  version?: unknown;
  changes?: unknown;
};

const PRIVATE_AUDIT_FIELDS = new Set([
  'content',
  'system_prompt',
  'first_message',
]);

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function auditSnapshot(values: Record<string, string>) {
  const snapshot: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(values)) {
    snapshot[field] = PRIVATE_AUDIT_FIELDS.has(field)
      ? { length: value.length, sha256: await sha256(value) }
      : value;
  }
  return snapshot;
}

async function updateFingerprint({
  adminTelegramUserId,
  table,
  recordId,
  changes,
}: {
  adminTelegramUserId: string;
  table: TableKey;
  recordId: string;
  changes: Record<string, string>;
}) {
  const sortedChanges = Object.entries(changes).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  return sha256(
    JSON.stringify({
      adminTelegramUserId,
      action: 'update',
      table,
      recordId,
      changes: sortedChanges,
    }),
  );
}

type ExistingAudit = { id: string; requestFingerprint: string };

async function findAuditByRequestId(db: D1Database, requestId: string) {
  return db
    .prepare(
      `SELECT id, request_fingerprint AS requestFingerprint
       FROM admin_audit_logs
       WHERE request_id = ?1
       LIMIT 1`,
    )
    .bind(requestId)
    .first<ExistingAudit>();
}

function idempotencyResponse(
  duplicate: ExistingAudit,
  requestFingerprint: string,
) {
  if (duplicate.requestFingerprint !== requestFingerprint) {
    return adminJson(
      { error: '这个请求 ID 已用于另一项修改，请刷新后重试' },
      { status: 409 },
    );
  }
  return adminJson({
    ok: true,
    duplicate: true,
    auditId: duplicate.id,
  });
}

export async function PATCH(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.ok) return adminAuthError(auth);

  if (!isTrustedWriteRequest(request)) {
    return adminJson({ error: '请求来源或格式不正确' }, { status: 403 });
  }

  let body: UpdateBody;
  try {
    const length = Number(request.headers.get('content-length') ?? 0);
    if (Number.isFinite(length) && length > 50_000) {
      return adminJson({ error: '修改内容过大' }, { status: 413 });
    }
    const rawBody = await request.text();
    if (rawBody.length > 50_000)
      return adminJson({ error: '修改内容过大' }, { status: 413 });
    body = JSON.parse(rawBody) as UpdateBody;
  } catch {
    return adminJson({ error: '请求格式不正确' }, { status: 400 });
  }

  const requestedTable = body.table ?? null;
  if (!isTableKey(requestedTable)) {
    return adminJson({ error: '数据表不存在' }, { status: 404 });
  }
  const table: TableKey = requestedTable;
  const recordId = body.id?.trim();
  if (!recordId || recordId.length > 200) {
    return adminJson({ error: '记录 ID 不正确' }, { status: 400 });
  }
  const requestId = body.requestId?.trim();
  if (
    !requestId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      requestId,
    )
  ) {
    return adminJson({ error: '请求 ID 不正确' }, { status: 400 });
  }

  const validated = validateChanges(table, body.changes);
  if ('error' in validated)
    return adminJson({ error: validated.error }, { status: 400 });
  if (!Number.isSafeInteger(body.version) || Number(body.version) < 0) {
    return adminJson(
      { error: '记录版本不正确，请刷新后重试' },
      { status: 400 },
    );
  }
  const expectedVersion = Number(body.version);

  const db = getDatabase();
  if (!db) return adminJson({ error: '数据库暂时不可用' }, { status: 503 });

  const rules = EDIT_RULES[table];
  if (!rules)
    return adminJson({ error: '这个数据表不允许直接修改' }, { status: 400 });

  const adminTelegramUserId = String(auth.user.id);
  const requestFingerprint = await updateFingerprint({
    adminTelegramUserId,
    table,
    recordId,
    changes: validated.changes,
  });

  try {
    const duplicate = await findAuditByRequestId(db, requestId);
    if (duplicate) return idempotencyResponse(duplicate, requestFingerprint);

    const editableColumns = Object.keys(rules);
    const supplementalColumns =
      table === 'users' ? ', welcome_credit_granted_at' : '';
    const before = await db
      .prepare(
        `SELECT ${editableColumns.join(', ')}, admin_version${supplementalColumns}
         FROM ${table}
         WHERE id = ?1
         LIMIT 1`,
      )
      .bind(recordId)
      .first<Record<string, string | number | null>>();
    if (!before)
      return adminJson({ error: '记录不存在或已经被删除' }, { status: 404 });
    if (Number(before.admin_version) !== expectedVersion) {
      return adminJson(
        { error: '这条记录刚刚发生了变化，请刷新后再修改' },
        { status: 409 },
      );
    }
    if (table === 'messages' && await db.prepare(`SELECT 1 FROM messages target
      JOIN conversations owner ON owner.id = target.conversation_id
      JOIN conversations other ON other.user_id = owner.user_id AND other.character_id = owner.character_id
      JOIN messages pending ON pending.conversation_id = other.id
      WHERE target.id = ?1 AND pending.role = 'user' AND pending.status = 'processing' LIMIT 1`).bind(recordId).first()) {
      return adminJson({ error: '该角色正在生成回复，请完成后再修改消息' }, { status: 409 });
    }

    const beforeValues = Object.fromEntries(
      editableColumns.map((field) => [field, String(before[field] ?? '')]),
    );
    const confirmsCurrentBalance =
      table === 'users' &&
      before.welcome_credit_granted_at === null &&
      Object.prototype.hasOwnProperty.call(validated.changes, 'credit_balance');

    const effectiveChanges = Object.fromEntries(
      Object.entries(validated.changes).filter(
        ([field, value]) =>
          beforeValues[field] !== value ||
          (field === 'credit_balance' && confirmsCurrentBalance),
      ),
    );
    const entries = Object.entries(effectiveChanges);
    if (entries.length === 0) return adminJson({ ok: true, unchanged: true });

    const assignments = entries.map(
      ([field], index) => `${field} = ?${index + 1}`,
    );
    if (table === 'users' || table === 'characters')
      assignments.push('updated_at = unixepoch()');
    const requestIdIndex = entries.length + 1;
    const recordIdIndex = entries.length + 2;
    const versionIndex = entries.length + 3;
    const balanceChanged =
      table === 'users' &&
      Object.prototype.hasOwnProperty.call(effectiveChanges, 'credit_balance');
    const creditReference = `admin:${requestId}`;
    const nextBalance = balanceChanged
      ? Number(effectiveChanges.credit_balance)
      : null;
    const balanceDelta = balanceChanged
      ? Number(nextBalance) - Number(before.credit_balance)
      : null;
    assignments.push(
      'admin_version = admin_version + 1',
      `last_admin_request_id = ?${requestIdIndex}`,
    );
    if (balanceChanged) {
      assignments.push(
        'welcome_credit_granted_at = COALESCE(welcome_credit_granted_at, unixepoch())',
        `last_credit_request_id = 'admin:' || ?${requestIdIndex}`,
      );
    }

    const beforeForAudit = { ...beforeValues };
    const after = { ...beforeValues, ...effectiveChanges };
    if (balanceChanged) {
      beforeForAudit.welcome_credit_granted = String(
        before.welcome_credit_granted_at !== null,
      );
      after.welcome_credit_granted = 'true';
    }
    const [beforeAudit, afterAudit] = await Promise.all([
      auditSnapshot(beforeForAudit),
      auditSnapshot(after),
    ]);
    const auditId = crypto.randomUUID();
    const updateStatement = db
      .prepare(
        `UPDATE ${table}
         SET ${assignments.join(', ')}
         WHERE id = ?${recordIdIndex} AND admin_version = ?${versionIndex}
         ${table === 'messages' ? `AND NOT EXISTS (
           SELECT 1 FROM conversations owner JOIN conversations other
             ON other.user_id = owner.user_id AND other.character_id = owner.character_id
           JOIN messages pending ON pending.conversation_id = other.id
           WHERE owner.id = messages.conversation_id AND pending.role = 'user' AND pending.status = 'processing'
         )` : ''}`,
      )
      .bind(
        ...entries.map(([field, value]) =>
          field === 'credit_balance' ? Number(value) : value,
        ),
        requestId,
        recordId,
        expectedVersion,
      );
    const nextVersion = expectedVersion + 1;
    const ledgerId = crypto.randomUUID();
    const ledgerStatement = balanceChanged
      ? db
          .prepare(
            `INSERT INTO usage_ledger
               (id, user_id, type, amount, reference_id, balance_after, created_at)
             SELECT
               CASE WHEN EXISTS (
                 SELECT 1 FROM users
                 WHERE id = ?6 AND admin_version = ?7
                   AND last_admin_request_id = ?8
                   AND last_credit_request_id = ?9
                   AND credit_balance = ?10
               ) THEN ?1 END,
               ?2, 'admin_adjustment', ?3, ?4, ?5, unixepoch()`,
          )
          .bind(
            ledgerId,
            recordId,
            balanceDelta,
            creditReference,
            nextBalance,
            recordId,
            nextVersion,
            requestId,
            creditReference,
            nextBalance,
          )
      : null;
    const auditBalanceGuard = balanceChanged
      ? `
               AND credit_balance = ?12
               AND last_credit_request_id = ?13
               AND EXISTS (
                 SELECT 1 FROM usage_ledger
                 WHERE reference_id = ?13 AND user_id = ?9
                   AND type = 'admin_adjustment' AND balance_after = ?12
               )`
      : '';
    const auditStatement = db
      .prepare(
        `INSERT INTO admin_audit_logs
           (id, request_id, request_fingerprint, admin_telegram_user_id, action,
            table_name, record_id, before_json, after_json, created_at)
         SELECT
           CASE WHEN EXISTS (
             SELECT 1 FROM ${table}
             WHERE id = ?9 AND admin_version = ?10 AND last_admin_request_id = ?11
             ${auditBalanceGuard}
           ) THEN ?1 END,
           ?2, ?3, ?4, 'update', ?5, ?6, ?7, ?8, unixepoch()`,
      )
      .bind(
        auditId,
        requestId,
        requestFingerprint,
        adminTelegramUserId,
        table,
        recordId,
        JSON.stringify(beforeAudit),
        JSON.stringify(afterAudit),
        recordId,
        nextVersion,
        requestId,
        ...(balanceChanged ? [nextBalance, creditReference] : []),
      );

    const statements = ledgerStatement
      ? [updateStatement, ledgerStatement, auditStatement]
      : [updateStatement, auditStatement];
    if (table === 'messages') {
      // Admin edits invalidate user-side branch targets too. The mutation above
      // blocks while generation is running, so saved prefixes cannot change mid-turn.
      statements.splice(1, 0, db.prepare(`INSERT INTO conversation_states (user_id, character_id, revision, last_mutation_id)
        SELECT c.user_id, c.character_id, 1, ?2 FROM conversations c JOIN messages m ON m.conversation_id = c.id
        WHERE m.id = ?1 AND m.last_admin_request_id = ?2
        ON CONFLICT(user_id, character_id) DO UPDATE SET revision = revision + 1, last_mutation_id = excluded.last_mutation_id`)
        .bind(recordId, requestId));
    }
    const results = await db.batch(statements);
    const updateResult = results[0]!;
    const ledgerResult = ledgerStatement ? results[1] : null;
    const auditResult = results[results.length - 1]!;
    if (
      Number(updateResult.meta?.changes ?? 0) !== 1 ||
      (ledgerResult && Number(ledgerResult.meta?.changes ?? 0) !== 1) ||
      Number(auditResult.meta?.changes ?? 0) !== 1
    ) {
      const committed = await findAuditByRequestId(db, requestId);
      if (committed) return idempotencyResponse(committed, requestFingerprint);
      return adminJson(
        { error: '这条记录刚刚发生了变化，请刷新后再修改' },
        { status: 409 },
      );
    }
    return adminJson({ ok: true, auditId });
  } catch {
    try {
      const duplicate = await findAuditByRequestId(db, requestId);
      if (duplicate) return idempotencyResponse(duplicate, requestFingerprint);

      const current = await db
        .prepare(`SELECT admin_version FROM ${table} WHERE id = ?1 LIMIT 1`)
        .bind(recordId)
        .first<{ admin_version: number }>();
      if (!current || Number(current.admin_version) !== expectedVersion) {
        return adminJson(
          { error: '这条记录刚刚发生了变化，请刷新后再修改' },
          { status: 409 },
        );
      }
    } catch {
      // Fall through to the generic database error below.
    }
    return adminJson({ error: '保存修改失败，请稍后重试' }, { status: 500 });
  }
}
