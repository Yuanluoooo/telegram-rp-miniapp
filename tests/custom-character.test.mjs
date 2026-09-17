import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const origin = 'https://app.test';
const now = () => Math.floor(Date.now() / 1000);
const config = { telegramBotToken: 'synthetic-bot', modelApiKey: 'synthetic-key', modelBaseUrl: 'https://provider.test', modelName: 'deepseek-v4-pro' };
const token = 'a'.repeat(64);
const { SESSION_COOKIE } = loadTs(path.join(root, 'lib/email-auth.ts'));
const { loadCharacter, loadPublishedCharacters } = loadTs(path.join(root, 'lib/characters.ts'));
const { chargeAndSaveUserMessage } = loadTs(path.join(root, 'lib/credits.ts'));
const { buildChatboxMessages } = loadTs(path.join(root, 'lib/chatbox-request.ts'));
const rawCard = '  姓名：向导\r\n身份：博物馆讲解员。\n说话请用「」标记。\n';
const secondCard = '姓名：船长\n身份：航海博物馆的讲解员。';
function tgData() {
  const params = new URLSearchParams({ auth_date: String(now()), user: JSON.stringify({ id: 22, first_name: 'Bob' }) });
  const data = [...params].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(config.telegramBotToken).digest();
  params.set('hash', createHmac('sha256', secret).update(data).digest('hex'));
  return params.toString();
}
function request(user = 'alice', { method = 'GET', body, route = '/api/characters/custom', source = origin, extra = {} } = {}) {
  return new Request(`${origin}${route}`, { method, headers: {
    Origin: source, 'Content-Type': 'application/json',
    ...(user === 'alice' ? { Cookie: `${SESSION_COOKIE}=${token}`, 'X-Muyu-User-Id': 'email:alice' }
      : user === 'bob' ? { 'X-Telegram-Init-Data': tgData(), 'X-Muyu-User-Id': 'tg:22' } : {}), ...extra,
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function fixture(t) {
  const f = createDatabase(); t.after(() => f.sqlite.close());
  for (const [id, telegramId] of [['email:alice', null], ['tg:22', '22']]) {
    f.sqlite.prepare(`INSERT INTO users (id, telegram_user_id, display_name, credit_balance, welcome_credit_granted_at)
      VALUES (?, ?, 'Member', 4000, 1)`).run(id, telegramId);
  }
  f.sqlite.prepare('INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(createHash('sha256').update(token).digest('hex'), 'email:alice', now(), now() + 3600);
  f.sqlite.prepare(`INSERT INTO characters (id, slug, name, subtitle, description, system_prompt, first_message, accent, monogram)
    VALUES ('guide', 'guide', 'Guide', 'Museum', 'Museum', 'Guide card', 'Hello', '', 'G')`).run();
  const calls = []; let lifetime;
  const stubs = {
    '@/lib/database': { getDatabase: () => f.db, getRuntimeConfig: () => config },
    '@/lib/model': { generateCharacterReply: async (character, history, input, options) => {
      calls.push({ character, history, input, options });
      options.onEvent?.({ type: 'delta', text: 'Guide:「欢迎参观。」' });
      return { content: 'Guide:「欢迎参观。」', reasoning: 'Compare exhibits.', model: config.modelName };
    } },
    'cloudflare:workers': { waitUntil: (value) => { lifetime = value; } },
  };
  const route = (name) => loadTs(path.join(root, name), stubs);
  return { ...f, route, api: route('app/api/characters/custom/route.ts'), calls,
    balance: (id = 'email:alice') => f.sqlite.prepare('SELECT credit_balance FROM users WHERE id=?').get(id).credit_balance,
    lifetime: () => lifetime,
  };
}
async function save(f, user = 'alice', { version = null, name = '向导', systemPrompt = rawCard } = {}) {
  const response = await f.api.PUT(request(user, { method: 'PUT', body: { name, systemPrompt, version } }));
  assert.equal(response.status, 200); return (await response.json()).character;
}

test('custom card persists exact input per owner, never enters the public catalogue, and saves without spending credits', async (t) => {
  const f = fixture(t);
  assert.equal((await (await f.api.GET(request())).json()).character, null);
  const a = await save(f);
  assert.match(a.id, /^custom:[0-9a-f-]{36}$/);
  assert.equal(a.systemPrompt, rawCard); assert.equal(a.version, 0);
  const response = await f.api.GET(request());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await response.json()).character, a);
  assert.equal((await (await f.api.GET(request('bob', { route: `/api/characters/custom?userId=email:alice&id=${a.id}` }))).json()).character, null);
  const b = await save(f, 'bob', { name: '策展人', systemPrompt: secondCard });
  assert.notEqual(a.id, b.id);
  assert.equal((await loadCharacter(f.db, a.id, 'email:alice')).systemPrompt, rawCard);
  assert.equal(await loadCharacter(f.db, a.id, 'tg:22'), undefined);
  assert.equal(await loadCharacter(f.db, a.id), undefined);
  const publicIds = (await loadPublishedCharacters(f.db)).map(row => row.id);
  assert.ok(publicIds.includes('guide'));
  assert.equal(publicIds.includes(a.id) || publicIds.includes(b.id), false);
  assert.ok(publicIds.every(id => !id.startsWith('custom:')));
  assert.equal(f.balance(), 4000); assert.equal(f.balance('tg:22'), 4000);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_ledger').get().n, 0);
});

test('custom writes require owner authentication, same origin, bounded input and a valid revision', async (t) => {
  const f = fixture(t);
  const body = { name: 'Guide', systemPrompt: rawCard, version: null };
  assert.equal((await f.api.GET(request('guest'))).status, 401);
  assert.equal((await f.api.PUT(request('guest', { method: 'PUT', body }))).status, 401);
  assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body, source: 'https://evil.test' }))).status, 401);
  assert.equal((await f.api.PUT(request('bob', { method: 'PUT', body, source: 'https://evil.test' }))).status, 403);
  assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body, extra: { 'X-Muyu-User-Id': 'tg:22' } }))).status, 401);
  for (const invalid of [{ ...body, name: '' }, { ...body, systemPrompt: ' ' }, { ...body, systemPrompt: 'x'.repeat(12001) },
    { ...body, userId: 'tg:22' }, { ...body, id: 'guide' }]) {
    assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body: invalid }))).status, 400);
  }
  assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body: { ...body, version: -1 } }))).status, 409);
  assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body: { ...body, systemPrompt: 'x'.repeat(97000) } }))).status, 413);
  assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body, extra: { 'Content-Type': 'text/plain' } }))).status, 415);
  f.sqlite.prepare("UPDATE users SET status='banned' WHERE id='email:alice'").run();
  assert.equal((await f.api.PUT(request('alice', { method: 'PUT', body }))).status, 401);
  f.sqlite.prepare("UPDATE users SET status='banned' WHERE id='tg:22'").run();
  assert.equal((await f.api.PUT(request('bob', { method: 'PUT', body }))).status, 403);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM custom_characters').get().n, 0);
});

test('concurrent creation and edits do not overwrite another editor or create extra cards', async (t) => {
  const f = fixture(t);
  const responses = await Promise.all([1, 2].map(i => f.api.PUT(request('alice', { method: 'PUT', body: { name: `Guide ${i}`, systemPrompt: rawCard, version: null } }))));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const edits = await Promise.all([1, 2].map(i => f.api.PUT(request('alice', { method: 'PUT', body: { name: `Edit ${i}`, systemPrompt: secondCard, version: 0 } }))));
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409]);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM custom_characters').get().n, 1);
  assert.equal((await (await f.api.GET(request())).json()).character.version, 1);
});

test('custom opening, continuation, inbox, status and reset preserve ownership and the saved initial card', async (t) => {
  const f = fixture(t); const card = await save(f);
  const chat = f.route('app/api/chat/route.ts');
  const latest = f.route('app/api/conversations/latest/route.ts');
  const inbox = f.route('app/api/conversations/route.ts');
  const status = f.route('app/api/conversations/status/route.ts');
  const chatBody = { characterId: card.id, mode: 'start', conversationVersion: 0, messageId: crypto.randomUUID() };
  assert.equal((await chat.POST(request('bob', { route: '/api/chat', method: 'POST', body: chatBody }))).status, 404);
  assert.equal((await latest.GET(request('bob', { route: `/api/conversations/latest?characterId=${card.id}` }))).status, 404);
  assert.equal(f.balance('tg:22'), 4000); assert.equal(f.calls.length, 0);
  const opening = await chat.POST(request('alice', { route: '/api/chat', method: 'POST', body: chatBody }));
  assert.equal(opening.status, 200); assert.match(await opening.text(), /"type":"done"/); await f.lifetime();
  assert.equal(f.calls[0].input, rawCard); assert.equal(f.calls[0].options.isOpening, true);
  assert.equal(f.sqlite.prepare("SELECT content FROM messages WHERE kind='character_card'").get().content, rawCard);
  const snapshot = await (await latest.GET(request('alice', { route: `/api/conversations/latest?characterId=${card.id}` }))).json();
  assert.equal(snapshot.messages.length, 1); assert.equal(snapshot.conversationVersion, 1);
  assert.equal(snapshot.messages.some(message => message.content === rawCard), false);
  const list = await (await inbox.GET(request())).json();
  assert.equal(list.conversations.length, 1); assert.equal(list.conversations[0].available, true);
  assert.equal(list.conversations[0].characterName, '向导');
  assert.equal((await (await inbox.GET(request('bob'))).json()).conversations.length, 0);
  assert.equal((await (await status.GET(request('alice', { route: `/api/conversations/status?characterId=${card.id}` }))).json()).published, true);
  await save(f, 'alice', { version: 0, name: '船长', systemPrompt: secondCard });
  const continuation = await chat.POST(request('alice', { route: '/api/chat', method: 'POST', body: {
    characterId: card.id, conversationId: snapshot.conversation.id, conversationVersion: 1, mode: 'chat', content: '讲讲这幅地图', messageId: crypto.randomUUID(),
  } }));
  assert.equal(continuation.status, 200); await continuation.text(); await f.lifetime();
  const call = f.calls[1];
  const wire = buildChatboxMessages({ systemPrompt: 'Neutral global', characterCard: call.character.systemPrompt,
    greeting: '', history: call.history, userMessage: call.input, model: config.modelName });
  const userCard = wire[1].content.map(part => part.text).join('');
  assert.equal(userCard, rawCard); assert.equal(JSON.stringify(wire).includes(secondCard), false);
  const reset = await inbox.DELETE(request('alice', { method: 'DELETE', body: {
    characterId: card.id, conversationId: snapshot.conversation.id, conversationVersion: 2,
  } }));
  assert.equal(reset.status, 200); const epoch = (await reset.json()).conversationVersion;
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
  assert.equal((await (await f.api.GET(request())).json()).character.systemPrompt, secondCard);
  const restarted = await chat.POST(request('alice', { route: '/api/chat', method: 'POST', body: { ...chatBody, conversationVersion: epoch, messageId: crypto.randomUUID() } }));
  assert.equal(restarted.status, 200); await restarted.text(); await f.lifetime();
  assert.equal(f.calls[2].input, secondCard); assert.equal(f.balance(), 1000);
});

test('atomic charge rejects a stale custom revision or foreign owner without debit or a model call', async (t) => {
  const f = fixture(t); const card = await save(f);
  await save(f, 'alice', { version: 0, systemPrompt: secondCard });
  for (const [id, version] of [['email:alice', 0], ['tg:22', 1]]) {
    const result = await chargeAndSaveUserMessage({ db: f.db,
      viewer: { id, displayName: 'Member', locale: 'zh-CN', authMethod: id.startsWith('email:') ? 'email' : 'telegram' },
      conversationId: crypto.randomUUID(), characterId: card.id, characterName: 'Guide', content: rawCard,
      messageId: crypto.randomUUID(), isNewConversation: true, messageKind: 'character_card', conversationVersion: 0,
      customCharacterVersion: version,
    });
    assert.equal(result.ok, false); assert.equal(f.balance(id), 4000);
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_ledger').get().n, 0);
});
