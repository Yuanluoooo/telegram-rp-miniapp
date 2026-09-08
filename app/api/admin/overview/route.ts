import {
  adminAuthError,
  adminJson,
  authenticateAdminRequest,
} from '@/lib/admin-auth';
import { getDatabase } from '@/lib/database';

const COUNT_QUERIES = [
  ['users', 'SELECT COUNT(*) AS total FROM users'],
  ['characters', 'SELECT COUNT(*) AS total FROM characters'],
  ['conversations', 'SELECT COUNT(*) AS total FROM conversations'],
  ['messages', 'SELECT COUNT(*) AS total FROM messages'],
  ['payments', 'SELECT COUNT(*) AS total FROM payments'],
  ['reports', 'SELECT COUNT(*) AS total FROM reports'],
  [
    'openReports',
    "SELECT COUNT(*) AS total FROM reports WHERE status = 'open'",
  ],
  ['usageLedger', 'SELECT COUNT(*) AS total FROM usage_ledger'],
  ['auditLogs', 'SELECT COUNT(*) AS total FROM admin_audit_logs'],
] as const;

function readTotal(result: D1Result<unknown> | undefined) {
  const first = result?.results?.[0] as { total?: number | string } | undefined;
  return Number(first?.total ?? 0);
}

export async function GET(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.ok) return adminAuthError(auth);

  const db = getDatabase();
  if (!db) return adminJson({ error: '数据库暂时不可用' }, { status: 503 });

  try {
    const results = await db.batch(
      COUNT_QUERIES.map(([, query]) => db.prepare(query)),
    );
    const stats = Object.fromEntries(
      COUNT_QUERIES.map(([key], index) => [key, readTotal(results[index])]),
    );

    return adminJson({
      admin: {
        id: String(auth.user.id),
        displayName: [auth.user.first_name, auth.user.last_name]
          .filter(Boolean)
          .join(' '),
        username: auth.user.username ?? null,
      },
      stats,
      generatedAt: Math.floor(Date.now() / 1000),
    });
  } catch {
    return adminJson({ error: '读取统计数据失败' }, { status: 500 });
  }
}
