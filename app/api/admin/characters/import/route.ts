import {
  adminAuthError,
  adminJson,
  authenticateAdminRequest,
  isTrustedWriteRequest,
} from '@/lib/admin-auth';
import {
  characterProfiles,
  prepareBuiltInCharacterInserts,
} from '@/lib/characters';
import { getDatabase } from '@/lib/database';

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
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
      { error: '这个请求 ID 已用于另一项操作，请刷新后重试' },
      { status: 409 },
    );
  }
  return adminJson({
    ok: true,
    duplicate: true,
    auditId: duplicate.id,
  });
}

export async function POST(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.ok) return adminAuthError(auth);
  if (!isTrustedWriteRequest(request)) {
    return adminJson({ error: '请求来源或格式不正确' }, { status: 403 });
  }

  let requestId = '';
  try {
    const rawBody = await request.text();
    if (rawBody.length > 2000)
      return adminJson({ error: '请求内容过大' }, { status: 413 });
    const body = JSON.parse(rawBody) as { requestId?: string };
    requestId = body.requestId?.trim() ?? '';
  } catch {
    return adminJson({ error: '请求格式不正确' }, { status: 400 });
  }
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      requestId,
    )
  ) {
    return adminJson({ error: '请求 ID 不正确' }, { status: 400 });
  }

  const db = getDatabase();
  if (!db) return adminJson({ error: '数据库暂时不可用' }, { status: 503 });

  const adminTelegramUserId = String(auth.user.id);
  const requestFingerprint = await sha256(
    JSON.stringify({
      adminTelegramUserId,
      action: 'import_builtin_characters',
      table: 'characters',
      recordId: '*',
      characterIds: characterProfiles.map((character) => character.id).sort(),
    }),
  );

  try {
    const duplicate = await findAuditByRequestId(db, requestId);
    if (duplicate) return idempotencyResponse(duplicate, requestFingerprint);

    const characterStatements = prepareBuiltInCharacterInserts(db);
    const auditId = crypto.randomUUID();
    const auditStatement = db
      .prepare(
        `INSERT INTO admin_audit_logs
           (id, request_id, request_fingerprint, admin_telegram_user_id, action,
            table_name, record_id, before_json, after_json, created_at)
         VALUES (?1, ?2, ?3, ?4, 'import_builtin_characters', 'characters', '*',
                 '{}', ?5, unixepoch())`,
      )
      .bind(
        auditId,
        requestId,
        requestFingerprint,
        adminTelegramUserId,
        JSON.stringify({
          characterIds: characterProfiles.map((character) => character.id),
        }),
      );

    const results = await db.batch([...characterStatements, auditStatement]);
    const imported = results
      .slice(0, characterStatements.length)
      .reduce((total, result) => total + Number(result.meta?.changes ?? 0), 0);
    return adminJson({ ok: true, imported, auditId });
  } catch {
    try {
      const duplicate = await findAuditByRequestId(db, requestId);
      if (duplicate) return idempotencyResponse(duplicate, requestFingerprint);
    } catch {
      // Fall through to the generic database error below.
    }
    return adminJson({ error: '同步角色失败，请稍后重试' }, { status: 500 });
  }
}
