import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const config = { telegramBotToken: 'synthetic-bot-token', adminTelegramUserIds: '11' };
const fullEmail = 'verified.long.address+registration@example.test';
const origin = 'https://app.test';
function signed(id = 11, age = 0) {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - age), user: JSON.stringify({ id, first_name: 'Test' }) });
  const data = [...params].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(config.telegramBotToken).digest();
  params.set('hash', createHmac('sha256', secret).update(data).digest('hex'));
  return params.toString();
}
function request({ initData = signed(), cookie, table = 'users', offset = 0, body } = {}) {
  return new Request(`${origin}/api/admin/records?table=${table}&offset=${offset}`, {
    method: body ? 'PATCH' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json',
      ...(initData === null ? {} : { 'X-Telegram-Init-Data': initData }), ...(cookie ? { Cookie: cookie } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
function fixture(t) {
  const f = createDatabase();
  t.after(() => f.sqlite.close());
  f.sqlite.prepare('INSERT INTO users (id, display_name, telegram_user_id, created_at, credit_balance) VALUES (?, ?, ?, ?, ?)').run('email:verified', '邮箱用户', null, 3, 4000);
  f.sqlite.prepare('INSERT INTO users (id, display_name, telegram_user_id, created_at) VALUES (?, ?, ?, ?)').run('tg:22', 'TG member', '22', 2);
  f.sqlite.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)').run('email:no-identity', 'unverified@example.test', 1);
  f.sqlite.prepare('INSERT INTO email_identities (email, user_id, verified_at) VALUES (?, ?, ?)').run(fullEmail, 'email:verified', 3);
  f.sqlite.prepare('INSERT INTO email_challenges (id, email, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run('pending', 'pending@example.test', 'synthetic-hash', 1, 10);
  let databaseReads = 0;
  const stubs = { '@/lib/database': { getDatabase: () => { databaseReads++; return f.db; }, getRuntimeConfig: () => config } };
  const route = loadTs(path.join(root, 'app/api/admin/records/route.ts'), stubs);
  return { ...f, route, stubs, reads: () => databaseReads };
}

test('admin users show verified full email, preserve Telegram rows and return no auth secrets', async (t) => {
  const f = fixture(t);
  const response = await f.route.GET(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.total, 3);
  assert.ok(body.columns.includes('email'));
  assert.deepEqual(body.editableFields.sort(), ['credit_balance', 'status']);
  assert.equal(body.rows[0].email, fullEmail);
  assert.equal(body.rows[0].credit_balance, 4000);
  assert.equal(body.rows[1].email, null);
  assert.equal(body.rows[2].email, null, 'never infer a verified address from a display name or pending challenge');
  for (const excluded of ['pending@example.test', 'code_hash', 'token_hash', 'synthetic-bot-token']) {
    assert.equal(JSON.stringify(body).includes(excluded), false);
  }
  for (let i = 0; i < 22; i++) f.sqlite.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)').run(`tg:extra-${i}`, 'Extra', i + 10);
  const first = await (await f.route.GET(request())).json();
  const second = await (await f.route.GET(request({ offset: 20 }))).json();
  assert.equal(first.total, 25); assert.equal(second.total, 25);
  assert.equal(first.rows.length, 20); assert.equal(second.rows.length, 5);
  assert.equal(new Set([...first.rows, ...second.rows].map(row => row.id)).size, 25);
  assert.equal(second.rows.find(row => row.id === 'email:verified').email, fullEmail);
});

test('guest, email member, non-admin, expired and forged Telegram requests cannot query emails', async (t) => {
  const f = fixture(t);
  const token = 'a'.repeat(64);
  const now = Math.floor(Date.now() / 1000);
  f.sqlite.prepare('INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(createHash('sha256').update(token).digest('hex'), 'email:verified', now, now + 3600);
  const { SESSION_COOKIE } = loadTs(path.join(root, 'lib/email-auth.ts'));
  for (const [params, status] of [
    [{ initData: null }, 401],
    [{ initData: null, cookie: `${SESSION_COOKIE}=${token}` }, 401],
    [{ initData: signed(22) }, 403],
    [{ initData: signed(11, 901) }, 401],
    [{ initData: signed().replace(/hash=[^&]+/, `hash=${'0'.repeat(64)}`) }, 401],
  ]) {
    const response = await f.route.GET(request(params));
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.text()).includes(fullEmail), false);
    assert.equal(f.reads(), 0, 'admin authorization must run before database reads');
  }
  // Public session responses still expose no email, even to the email member.
  const session = loadTs(path.join(root, 'app/api/auth/session/route.ts'), f.stubs);
  const publicResponse = await session.GET(new Request(`${origin}/api/auth/session`, { headers: { Cookie: `${SESSION_COOKIE}=${token}` } }));
  const publicBody = await publicResponse.json();
  assert.equal(publicBody.authenticated, true);
  assert.equal(JSON.stringify(publicBody).includes(fullEmail), false);
  assert.equal(Object.hasOwn(publicBody.viewer, 'email'), false);
});

test('admin email is not editable and raw identity/session/challenge tables remain inaccessible', async (t) => {
  const f = fixture(t);
  const response = await f.route.PATCH(request({ body: { table: 'users', id: 'email:verified', version: 0,
    requestId: crypto.randomUUID(), changes: { email: 'replacement@example.test' } } }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /email.*不允许修改/);
  assert.equal(f.sqlite.prepare('SELECT email FROM email_identities').get().email, fullEmail);
  for (const table of ['email_identities', 'web_sessions', 'email_challenges']) {
    assert.equal((await f.route.GET(request({ table }))).status, 404);
  }
});

test('admin message edits invalidate conversation versions and cannot alter a role during generation', async t => {
  const f=fixture(t);
  f.sqlite.exec(`INSERT INTO conversations(id,user_id,character_id,title) VALUES ('c','email:verified','guide','Museum');
    INSERT INTO conversation_states VALUES ('email:verified','guide',5,NULL);
    INSERT INTO messages(id,conversation_id,role,content) VALUES ('m','c','user','Original');`);
  const update=()=>f.route.PATCH(request({table:'messages',body:{table:'messages',id:'m',version:0,requestId:crypto.randomUUID(),changes:{content:'Admin correction'}}}));
  const prepared=f.sqlite.prepare("SELECT revision FROM conversation_states WHERE user_id='email:verified'");
  f.sqlite.exec("INSERT INTO messages(id,conversation_id,role,content,status) VALUES ('pending','c','user','Synthetic','processing')");
  assert.equal((await update()).status,409);
  assert.equal(f.sqlite.prepare("SELECT content FROM messages WHERE id='m'").get().content,'Original'); assert.equal(prepared.get().revision,5);
  f.sqlite.exec("UPDATE messages SET status='failed' WHERE id='pending'");
  assert.equal((await update()).status,200);
  assert.equal(f.sqlite.prepare("SELECT content FROM messages WHERE id='m'").get().content,'Admin correction'); assert.equal(prepared.get().revision,6);
  const invalid = await f.route.PATCH(request({table:'messages',body:{table:'messages',id:'m',version:1,requestId:crypto.randomUUID(),changes:{status:'processing'}}}));
  assert.equal(invalid.status,400, 'only the charged request pipeline may create a processing message');
  assert.equal(f.sqlite.prepare("SELECT status FROM messages WHERE id='m'").get().status,'complete');
  assert.equal(prepared.get().revision,6);
});

test('admin email cells render the whole address without ellipsis and handle Telegram blanks', () => {
  const source = readFileSync(path.join(root, 'app/admin/admin-dashboard.tsx'), 'utf8');
  // Evaluate the actual rendering functions without a browser or an admin session.
  const ast = ts.createSourceFile('admin-dashboard.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const wanted = new Set(['FIELD_LABELS', 'DATE_FIELDS', 'LONG_FIELDS', 'MONO_FIELDS', 'displayValue', 'CellValue']);
  const snippets = ast.statements.filter(statement => wanted.has(statement.name?.text)
    || statement.declarationList?.declarations.some(declaration => wanted.has(declaration.name.text)))
    .map(statement => statement.getFullText(ast)).join('\n');
  const compiled = ts.transpileModule(snippets + '\nexport { CellValue, FIELD_LABELS };', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const loaded = { exports: {} };
  const jsx = (type, props) => ({ type, props });
  compileFunction(compiled, ['require', 'module', 'exports'])(() => ({ jsx, jsxs: jsx }), loaded, loaded.exports);
  assert.equal(loaded.exports.FIELD_LABELS.email, '注册邮箱');
  const cell = loaded.exports.CellValue({ field: 'email', value: fullEmail });
  assert.equal(cell.props.children, fullEmail);
  assert.equal(cell.props.title, fullEmail);
  assert.match(cell.props.className, /select-text/);
  assert.equal(loaded.exports.CellValue({ field: 'email', value: null }).props.children, '—');
});
