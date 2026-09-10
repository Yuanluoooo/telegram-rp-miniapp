import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const auth = loadTs(path.join(root, 'lib/email-auth.ts'));
const telegram = loadTs(path.join(root, 'lib/telegram-auth.ts'));
const credits = loadTs(path.join(root, 'lib/credits.ts'));
const config = { authSecret: 'test-only-secret-material-'.repeat(3), resendApiKey: 'test-only', emailFrom: 'Login <login@example.test>' };
const origin = 'https://app.test';
const tokenUsers = new Map();
function request(route = '/api/auth/email/request', { token, body, method = 'POST', source = origin, extra = {} } = {}) {
  return new Request(`${origin}${route}`, { method,
    headers: { Origin: source, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1',
      ...(token ? { Cookie: `${auth.SESSION_COOKIE}=${token}` } : {}),
      ...(tokenUsers.has(token) ? { 'X-Muyu-User-Id': tokenUsers.get(token) } : {}), ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
function fixture(t) {
  const result = createDatabase();
  t.after(() => result.sqlite.close());
  const sent = [];
  const send = async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    const body = JSON.parse(init.body);
    const code = body.text.match(/\b\d{6}\b/)?.[0];
    assert.ok(code);
    sent.push({ code, body, key: init.headers['Idempotency-Key'] });
    return Response.json({ id: 'mock-mail' });
  };
  return { ...result, sent, send };
}
async function issue(f, email = 'person@example.test', now = Math.floor(Date.now() / 1000)) {
  const result = await auth.requestEmailCode(f.db, config, request(), email, f.send, now);
  return { ...result, code: f.sent.at(-1).code, now };
}
async function login(f, email, now) {
  const otp = await issue(f, email, now);
  const signed = await auth.verifyEmailCode(f.db, config, request(), otp.requestId, otp.code, otp.now);
  tokenUsers.set(signed.token, signed.userId);
  return { ...signed, otp };
}
function count(f, table) { return f.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; }
function route(f, filename, additions = {}) {
  return loadTs(path.join(root, filename), {
    '@/lib/database': { getDatabase: () => f.db, getRuntimeConfig: () => config }, ...additions,
  });
}

test('email normalization, safe stored hashes, no account before verification, no key/code in response', async t => {
  const f = fixture(t);
  const otp = await issue(f, '  Person@EXAMPLE.test  ');
  assert.equal(auth.normalizeEmail('Person@EXAMPLE.test'), 'person@example.test');
  for (const value of ['', null, 'a@b', '.a@example.test', 'a..b@example.test', 'a@example.test\r\nBcc:x@y.test']) assert.throws(() => auth.normalizeEmail(value));
  assert.equal(count(f, 'users'), 0);
  assert.equal(count(f, 'email_identities'), 0);
  const stored = f.sqlite.prepare('SELECT * FROM email_challenges').get();
  assert.equal(stored.email, 'person@example.test');
  assert.match(stored.code_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(stored.code_hash, otp.code);
  assert.deepEqual(f.sent[0].body.to, ['person@example.test']);
  assert.equal(f.sent[0].body.subject, '慕语 · 登录验证码');
  assert.ok(f.sent[0].body.text.startsWith('你的慕语登录验证码是：'));
  assert.equal(stored.sent_at, otp.now);
  assert.equal(stored.expires_at, otp.now + 600);
});

test('concurrent correct verification creates one identity and session; replay fails', async t => {
  const f = fixture(t), otp = await issue(f);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => auth.verifyEmailCode(f.db, config, request(), otp.requestId, otp.code, otp.now)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(count(f, 'web_sessions'), 1); assert.equal(count(f, 'email_identities'), 1);
  const { token, userId } = results.find(r => r.status === 'fulfilled').value;
  assert.match(userId, /^email:/); assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(f.sqlite.prepare('SELECT token_hash FROM web_sessions').get().token_hash, token);
  await assert.rejects(auth.verifyEmailCode(f.db, config, request(), otp.requestId, otp.code, otp.now));
});

test('concurrent wrong guesses stop at five, expired and undelivered challenges fail', async t => {
  const f = fixture(t), otp = await issue(f);
  const wrong = otp.code === '000000' ? '111111' : '000000';
  await Promise.allSettled(Array.from({ length: 10 }, () => auth.verifyEmailCode(f.db, config, request(), otp.requestId, wrong, otp.now)));
  assert.equal(f.sqlite.prepare('SELECT attempts FROM email_challenges').get().attempts, 5);
  await assert.rejects(auth.verifyEmailCode(f.db, config, request(), otp.requestId, otp.code, otp.now));
  const next = await issue(f, 'next@example.test', otp.now);
  await assert.rejects(auth.verifyEmailCode(f.db, config, request(), next.requestId, next.code, otp.now + 600));
  f.sqlite.prepare('UPDATE email_challenges SET sent_at=NULL WHERE id=?').run(next.requestId);
  await assert.rejects(auth.verifyEmailCode(f.db, config, request(), next.requestId, next.code, otp.now));
  assert.equal(count(f, 'users'), 0);
});

test('resend permanently revokes an old verification already paused in flight', async t => {
  const f = fixture(t), old = await issue(f, 'person@example.test', 1000);
  let resume, paused;
  const gate = new Promise(r => { resume = r; });
  const started = new Promise(r => { paused = r; });
  const slowDb = { ...f.db, prepare(sql) {
    const stmt = f.db.prepare(sql);
    if (sql === 'SELECT email FROM email_challenges WHERE id = ?1') {
      const first = stmt.first.bind(stmt);
      stmt.first = async () => { const result = await first(); paused(); await gate; return result; };
    }
    return stmt;
  } };
  const pending = auth.verifyEmailCode(slowDb, config, request(), old.requestId, old.code, 1061);
  const rejected = assert.rejects(pending);
  await started;
  const newer = await issue(f, 'person@example.test', 1062);
  resume(); await rejected;
  assert.equal(count(f, 'web_sessions'), 0);
  await auth.verifyEmailCode(f.db, config, request(), newer.requestId, newer.code, 1062);
  assert.equal(count(f, 'web_sessions'), 1);
});

test('concurrent sends reserve one challenge; send errors and missing configuration fail closed', async t => {
  const f = fixture(t);
  const outcomes = await Promise.allSettled(Array.from({ length: 4 }, () => auth.requestEmailCode(f.db, config, request(), 'p@example.test', f.send, 1000)));
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1); assert.equal(f.sent.length, 1);
  await assert.rejects(auth.requestEmailCode(f.db, {}, request(), 'x@example.test', f.send), e => e.status === 503);
  let failedCode;
  await assert.rejects(auth.requestEmailCode(f.db, config, request(), 'x@example.test', async (_url, init) => {
    failedCode = JSON.parse(init.body).text.match(/\b\d{6}\b/)[0]; return new Response('', { status: 503 });
  }, 1000));
  const failed = f.sqlite.prepare("SELECT * FROM email_challenges WHERE email='x@example.test'").get();
  assert.equal(failed.sent_at, null); assert.equal(failed.expires_at, 0);
  await assert.rejects(auth.verifyEmailCode(f.db, config, request(), failed.id, failedCode, 1000));
});

test('new email welcome credit is granted once across logins; TG balance and email edits preserved', async t => {
  const f = fixture(t), first = await login(f, 'Person@example.test');
  f.sqlite.prepare("INSERT INTO users (id,telegram_user_id,display_name,credit_balance,welcome_credit_granted_at) VALUES ('tg:123','123','Existing',4321,1)").run();
  const viewer = await auth.resolveEmailSession(f.db, request('/', { method: 'GET', token: first.token }));
  await Promise.all([credits.ensureUserAccount(f.db, viewer), credits.ensureUserAccount(f.db, viewer)]);
  assert.equal(f.sqlite.prepare('SELECT credit_balance FROM users WHERE id=?').get(viewer.id).credit_balance, 4000);
  f.sqlite.prepare("UPDATE users SET credit_balance=6000, display_name='Renamed' WHERE id=?").run(viewer.id);
  const second = await login(f, 'person@EXAMPLE.test', first.otp.now + 61);
  assert.equal(second.userId, first.userId);
  const returning = await auth.resolveEmailSession(f.db, request('/', { method: 'GET', token: second.token }), first.otp.now + 61);
  assert.equal(returning.displayName, 'Renamed');
  await credits.ensureUserAccount(f.db, returning);
  assert.equal(f.sqlite.prepare('SELECT credit_balance FROM users WHERE id=?').get(viewer.id).credit_balance, 6000);
  assert.equal(f.sqlite.prepare("SELECT credit_balance FROM users WHERE id='tg:123'").get().credit_balance, 4321);
  assert.equal(count(f, 'usage_ledger'), 1); assert.equal(count(f, 'email_identities'), 1);
});

test('SQL transaction failure rolls back challenge claim, identity, user and session', async t => {
  const f = fixture(t), otp = await issue(f);
  const broken = { ...f.db, batch: statements => f.db.batch([...statements, { execute() { throw new Error('injected failure'); } }]) };
  await assert.rejects(auth.verifyEmailCode(broken, config, request(), otp.requestId, otp.code, otp.now), /injected failure/);
  assert.equal(f.sqlite.prepare('SELECT consumed_by FROM email_challenges').get().consumed_by, null);
  for (const table of ['users', 'email_identities', 'web_sessions']) assert.equal(count(f, table), 0);
  await auth.verifyEmailCode(f.db, config, request(), otp.requestId, otp.code, otp.now);
});

test('cookie session expiry, tampering, account suspension, CSRF and logout', async t => {
  const f = fixture(t), signed = await login(f);
  const get = request('/', { method: 'GET', token: signed.token });
  assert.equal((await auth.resolveEmailSession(f.db, get)).id, signed.userId);
  assert.equal(await auth.resolveEmailSession(f.db, get, signed.otp.now + auth.SESSION_SECONDS), null);
  assert.equal(await auth.resolveEmailSession(f.db, request('/', { method: 'GET', token: 'a'.repeat(64) })), null);
  assert.equal(await auth.resolveEmailSession(f.db, request('/api/chat', { token: signed.token, source: 'https://evil.test' })), null);
  assert.equal(await auth.resolveEmailSession(f.db, request('/api/chat', { token: signed.token, source: '' })), null);
  f.sqlite.prepare("UPDATE users SET status='suspended' WHERE id=?").run(signed.userId);
  assert.equal(await auth.resolveEmailSession(f.db, get), null);
  f.sqlite.prepare("UPDATE users SET status='active' WHERE id=?").run(signed.userId);
  const logout = route(f, 'app/api/auth/logout/route.ts').POST;
  assert.equal((await logout(request('/api/auth/logout', { token: signed.token, source: 'https://evil.test' }))).status, 403);
  assert.ok(await auth.resolveEmailSession(f.db, get));
  const response = await logout(request('/api/auth/logout', { token: signed.token }));
  assert.equal(response.status, 200);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=0']) assert.ok(response.headers.get('set-cookie').includes(flag));
  assert.equal(await auth.resolveEmailSession(f.db, get), null);
});

test('auth routes enforce origin and JSON size; verification sets cookie and bonus only once', async t => {
  const f = fixture(t), otp = await issue(f);
  const verify = route(f, 'app/api/auth/email/verify/route.ts').POST;
  const body = { requestId: otp.requestId, code: otp.code };
  assert.equal((await verify(request('/api/auth/email/verify', { body, source: 'https://evil.test' }))).status, 403);
  assert.equal((await verify(request('/api/auth/email/verify', { body: { code: 'x'.repeat(2050) } }))).status, 413);
  assert.equal(count(f, 'users'), 0);
  const response = await verify(request('/api/auth/email/verify', { body }));
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('set-cookie'), /^__Host-muyu_session=[0-9a-f]{64};/);
  const verified = await response.json();
  assert.deepEqual(verified, { ok: true, userId: f.sqlite.prepare('SELECT id FROM users').get().id });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const session = await route(f, 'app/api/auth/session/route.ts').GET(request('/api/auth/session', {
    method: 'GET', extra: { Cookie: cookie },
  }));
  const sessionBody = await session.json();
  assert.equal(sessionBody.authenticated, true);
  assert.equal(sessionBody.viewer.id, verified.userId);
  assert.equal(sessionBody.viewer.authMethod, 'email');
  assert.equal(f.sqlite.prepare('SELECT credit_balance FROM users').get().credit_balance, 4000);
  const replay = await verify(request('/api/auth/email/verify', { body }));
  assert.equal(replay.status, 400); assert.equal(replay.headers.get('set-cookie'), null);
  const sendRoute = route(f, 'app/api/auth/email/request/route.ts').POST;
  assert.equal((await sendRoute(request('/api/auth/email/request', { body: { email: 'a@example.test' }, source: '' }))).status, 403);
});

test('Telegram ids remain stable; invalid TG never falls back to email, no demo or email admin', async t => {
  const f = fixture(t), signed = await login(f);
  const botToken = 'test-bot-token';
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 123, first_name: 'Existing' }) });
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const key = createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', createHmac('sha256', key).update(check).digest('hex'));
  const tgRequest = request('/', { method: 'GET', token: signed.token, extra: { 'x-telegram-init-data': params.toString(), 'X-Muyu-User-Id': 'tg:123' } });
  const viewer = await telegram.resolveViewer(tgRequest, botToken, f.db);
  assert.equal(viewer.id, 'tg:123'); assert.equal(viewer.authMethod, 'telegram');
  for (const initData of ['', 'invalid']) {
    assert.equal(await telegram.resolveViewer(request('/', { method: 'GET', token: signed.token, extra: { 'x-telegram-init-data': initData } }), botToken, f.db), null);
  }
  assert.equal(await telegram.resolveViewer(request('/', { method: 'GET', extra: { Cookie: 'muyu_sid=forged' } }), undefined, f.db), null);
  assert.equal((await telegram.resolveViewer(request('/', { method: 'GET', token: signed.token }), undefined, f.db)).authMethod, 'email');
  const admin = loadTs(path.join(root, 'lib/admin-auth.ts'), { '@/lib/database': { getRuntimeConfig: () => ({ telegramBotToken: botToken, adminTelegramUserIds: '123' }) } });
  assert.equal((await admin.authenticateAdminRequest(request('/api/admin/session', { method: 'GET', token: signed.token }))).status, 401);
  assert.equal((await admin.authenticateAdminRequest(tgRequest)).ok, true);
});

test('email-only production can stream, spend credits, list history and reset only its own conversation', async t => {
  const f = fixture(t), signed = await login(f);
  const oldNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  t.after(() => { if (oldNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldNodeEnv; });
  const character = { id: 'guide', name: 'Guide', systemPrompt: 'A museum guide.', greeting: 'Welcome.' };
  f.sqlite.prepare("INSERT INTO characters (id,slug,name,subtitle,description,system_prompt,first_message,accent,monogram) VALUES ('guide','guide','Guide','Guide','Museum','A museum guide.','Welcome.','','G')").run();
  let lifetime = Promise.resolve();
  const chat = route(f, 'app/api/chat/route.ts', {
    '@/lib/characters': { loadCharacter: async () => character },
    '@/lib/model': { generateCharacterReply: async (_character, _history, _input, { onEvent }) => { onEvent?.({ type: 'delta', text: 'Welcome.' }); return { content: 'Welcome.', model: 'mock' }; } },
    'cloudflare:workers': { waitUntil: value => { lifetime = value; } },
  }).POST;
  const body = { mode: 'start', characterId: 'guide', conversationVersion: 0, messageId: crypto.randomUUID() };
  assert.equal((await chat(request('/api/chat', { body, token: signed.token, source: 'https://evil.test' }))).status, 401);
  const response = await chat(request('/api/chat', { body, token: signed.token }));
  assert.equal(response.status, 200);
  const stream = await response.text(); await lifetime;
  assert.match(stream, /"type":"done"/);
  assert.match(stream, /"type":"delta","text":"Welcome\."/);
  const quota = route(f, 'app/api/quota/route.ts').GET;
  assert.equal((await (await quota(request('/api/quota', { method: 'GET', token: signed.token }))).json()).balance, 3000);
  const conversations = route(f, 'app/api/conversations/route.ts');
  const listing = await (await conversations.GET(request('/api/conversations', { method: 'GET', token: signed.token }))).json();
  assert.equal(listing.conversations.length, 1);
  const convo = f.sqlite.prepare('SELECT id FROM conversations').get();
  const latest = route(f, 'app/api/conversations/latest/route.ts').GET;
  const status = route(f, 'app/api/conversations/status/route.ts').GET;
  // The stored opening card is intentionally hidden from the client transcript.
  assert.equal((await (await latest(request('/api/conversations/latest?characterId=guide', { method: 'GET', token: signed.token }))).json()).messages.length, 1);
  assert.equal((await (await status(request('/api/conversations/status?characterId=guide', { method: 'GET', token: signed.token }))).json()).pending, false);
  const second = await login(f, 'other@example.test');
  const staleHeaders = { 'X-Muyu-User-Id': signed.userId };
  const staleBody = { ...body, messageId: crypto.randomUUID() };
  assert.equal((await chat(request('/api/chat', { body: staleBody, token: second.token, extra: staleHeaders }))).status, 401);
  assert.equal((await quota(request('/api/quota', { method: 'GET', token: second.token, extra: staleHeaders }))).status, 401);
  assert.equal(f.sqlite.prepare('SELECT credit_balance FROM users WHERE id=?').get(second.userId).credit_balance, 0, 'stale A page did not initialize or charge B');
  assert.equal((await chat(request('/api/chat', { body: staleBody, token: second.token, extra: { 'X-Muyu-User-Id': '' } }))).status, 401);
  assert.equal((await route(f, 'app/api/auth/logout/route.ts').POST(request('/api/auth/logout', { token: second.token, extra: staleHeaders }))).status, 401);
  const otherListing = await (await conversations.GET(request('/api/conversations', { method: 'GET', token: second.token }))).json();
  assert.equal(otherListing.conversations.length, 0);
  const reset = { characterId: 'guide', conversationVersion: 1, conversationId: convo.id };
  assert.equal((await conversations.DELETE(request('/api/conversations', { method: 'DELETE', token: second.token, body: reset }))).status, 409);
  assert.equal(count(f, 'messages'), 2);
  assert.equal((await conversations.DELETE(request('/api/conversations', { method: 'DELETE', token: signed.token, body: reset, source: 'https://evil.test' }))).status, 401);
  assert.equal((await conversations.DELETE(request('/api/conversations', { method: 'DELETE', token: signed.token, body: reset }))).status, 200);
  assert.equal(count(f, 'messages'), 0);
});
