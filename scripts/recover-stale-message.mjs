// Owner maintenance for one explicitly identified abandoned request. Uses the
// same guarded refund transaction as the app, via Wrangler's D1 batch API.
// Never deletes history, resets a conversation, or loads model credentials.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { loadTs, root } from '../tests/load-ts.mjs';
const args = process.argv.slice(2);
const userId = args[args.indexOf('--user') + 1];
const messageId = args[args.indexOf('--message') + 1];
if (!args.includes('--user') || !args.includes('--message') || !userId || !messageId) throw new Error('--user and --message required');
const quote = value => value == null ? 'NULL' : typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`;
function query(statements) {
  const sql = statements.map(s => s.sql.replace(/\?(\d+)/g, (_, n) => quote(s.params[Number(n) - 1]))).join(';\n');
  const output = execFileSync(process.execPath, [path.join(root, 'node_modules/wrangler/bin/wrangler.js'),
    'd1', 'execute', 'telegram-rp-miniapp-db', '--config', path.join(root, 'dist/server/wrangler.json'),
    '--remote', '--command', sql, '--json'], { cwd: root, encoding: 'utf8', timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const results = JSON.parse(output);
  if (!Array.isArray(results) || results.some(r => !r.success)) throw new Error('D1 batch failed');
  return results;
}
const db = { prepare(sql) { return { sql, params: [], bind(...params) { this.params = params; return this; },
  async first() { return query([this])[0].results[0] ?? null; },
}; }, async batch(statements) { return query(statements); } };
const metadata = () => db.prepare(`SELECT m.status, unixepoch()-COALESCE(m.processing_updated_at,m.created_at) AS idleSeconds,
  EXISTS(SELECT 1 FROM usage_ledger WHERE reference_id='message_refund:'||?1||':'||?2) AS refunded
  FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?2 AND c.user_id=?1 AND m.role='user'`).bind(userId, messageId).first();
const before = await metadata();
console.log(JSON.stringify({ before }));
if (args.includes('--apply')) {
  if (!before || before.status !== 'processing' || before.idleSeconds < 120) throw new Error('Target is not an abandoned processing request');
  const { refundMessageCharge } = loadTs(path.join(root, 'lib/credits.ts'));
  await refundMessageCharge(db, userId, messageId, Math.floor(Date.now()/1000)-120);
  const after = await metadata();
  console.log(JSON.stringify({ after, recovered: after.status === 'failed' && after.refunded === 1 }));
}
