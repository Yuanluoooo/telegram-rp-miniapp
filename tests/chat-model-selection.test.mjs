import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const choices = loadTs(path.join(root, 'lib/chat-model-options.ts'));
const store = loadTs(path.join(root, 'lib/chat-store.ts'));
const viewer = { id: 'visitor', displayName: 'Visitor', locale: 'zh-CN' };
const character = { id: 'guide', name: 'Guide', systemPrompt: 'Museum guide.', greeting: 'Welcome.' };
const config = Object.freeze({ modelApiKey: 'synthetic-only', modelBaseUrl: 'https://provider.test/', modelName: 'configured-legacy-model' });
const names = { 'model-1': 'deepseek-flash', 'model-2': 'deepseek-v4-pro' };
const concreteNames = /deepseek|configured-legacy-model|private provider detail/i;
const modes = ['start', 'chat', 'edit', 'regenerate', 'regenerate-opening'];

function providerResponse() {
  const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
    choices: [{ delta, finish_reason }],
  })}\n\n`;
  return new Response(frame({ reasoning_content: 'Consider the map.', content: 'Here is the museum map.' })
    + frame({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

function fixture(t, { seeded = false, provider = providerResponse } = {}) {
  const f = createDatabase();
  t.after(() => f.sqlite.close());
  f.sqlite.exec("INSERT INTO users (id,display_name,credit_balance,welcome_credit_granted_at) VALUES ('visitor','Visitor',50000,1)");
  if (seeded) {
    f.sqlite.exec(`INSERT INTO conversations (id,user_id,character_id,title) VALUES ('conversation','visitor','guide','Museum');
      INSERT INTO conversation_states VALUES ('visitor','guide',2,NULL);`);
    const at = Math.floor(Date.now() / 1000) - 10;
    for (const [id, role, content, kind] of [
      ['card', 'user', 'Saved museum card.', 'character_card'],
      ['opening', 'assistant', 'Museum opening.', 'chat'],
      ['question', 'user', 'Explain the painting.', 'chat'],
      ['answer', 'assistant', 'Painting explanation.', 'chat'],
    ]) f.sqlite.prepare('INSERT INTO messages (id,conversation_id,role,content,kind,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'conversation', role, content, kind, at);
  }
  const requests = [], lifetimes = [];
  let accountChecks = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    return provider(body);
  });
  const credits = loadTs(path.join(root, 'lib/credits.ts'));
  const { POST } = loadTs(path.join(root, 'app/api/chat/route.ts'), {
    '@/lib/database': { getDatabase: () => f.db, getRuntimeConfig: () => config },
    '@/lib/telegram-auth': { resolveViewer: async () => viewer },
    '@/lib/characters': { loadCharacter: async () => character },
    '@/lib/credits': { ...credits, ensureUserAccount: async (...args) => {
      accountChecks++;
      return credits.ensureUserAccount(...args);
    } },
    '@/lib/system-prompt': { GLOBAL_SYSTEM_PROMPT: 'Synthetic museum instructions.' },
    'cloudflare:workers': { waitUntil: promise => lifetimes.push(promise) },
  });
  return { ...f, requests, accountChecks: () => accountChecks,
    balance: () => f.sqlite.prepare("SELECT credit_balance AS value FROM users WHERE id='visitor'").get().value,
    ledgerCount: () => f.sqlite.prepare('SELECT count(*) AS value FROM usage_ledger').get().value,
    snapshot: () => store.readConversationSnapshot(f.db, viewer.id, character.id),
    post: body => POST(new Request('https://app.test/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })),
    done: () => Promise.all(lifetimes),
  };
}

function requestBody(mode, modelOption) {
  return {
    characterId: character.id,
    conversationId: mode === 'start' ? null : 'conversation',
    conversationVersion: mode === 'start' ? 0 : 2,
    mode: mode === 'regenerate-opening' ? 'regenerate' : mode,
    messageId: crypto.randomUUID(), content: 'Describe the new exhibit.',
    ...(mode === 'edit' ? { targetMessageId: 'question' } : {}),
    ...(mode === 'regenerate' ? { targetMessageId: 'answer' } : {}),
    ...(mode === 'regenerate-opening' ? { targetMessageId: 'opening' } : {}),
    ...(modelOption === undefined ? {} : { modelOption }),
  };
}

test('shared model choices contain only public aliases and labels', () => {
  assert.deepEqual(choices.CHAT_MODEL_OPTIONS, [
    { id: 'model-1', label: '模型一' }, { id: 'model-2', label: '模型二（旧模型）' },
  ]);
  assert.equal(choices.DEFAULT_CHAT_MODEL_OPTION, 'model-1');
  for (const value of ['model-1', 'model-2']) assert.equal(choices.isChatModelOption(value), true);
  for (const value of [undefined, null, 1, true, '', 'MODEL-1', 'model-1 ', 'deepseek-flash', 'deepseek-v4-pro', {}, ['model-1']]) {
    assert.equal(choices.isChatModelOption(value), false);
  }
  assert.doesNotMatch(readFileSync(path.join(root, 'lib/chat-model-options.ts'), 'utf8'), concreteNames);
});

test('each request mode selects the provider, runtime prompt and stored model with a private default', async t => {
  for (const mode of modes) for (const modelOption of [undefined, 'model-1', 'model-2']) {
    await t.test(`${mode}: ${modelOption ?? 'missing defaults to model-1'}`, async st => {
      const f = fixture(st, { seeded: mode !== 'start' });
      const response = await f.post(requestBody(mode, modelOption));
      assert.equal(response.status, 200);
      const text = await response.text();
      await f.done();
      assert.match(text, /"type":"done"/);
      assert.doesNotMatch(text, concreteNames);
      const selected = names[modelOption ?? 'model-1'];
      assert.equal(f.requests.length, 1);
      const body = f.requests[0].body;
      assert.equal(body.model, selected);
      assert.ok(body.messages[0].content.includes(`Current model: ${selected}\n`));
      assert.ok(body.messages[0].content.startsWith('Synthetic museum instructions.\n\n'));
      assert.equal(body.messages.at(-1).content, mode === 'start' ? character.systemPrompt
        : mode === 'regenerate-opening' ? 'Saved museum card.'
        : mode === 'regenerate' ? 'Explain the painting.' : 'Describe the new exhibit.');
      assert.equal(f.sqlite.prepare("SELECT model FROM messages WHERE role='assistant' ORDER BY rowid DESC LIMIT 1").get().model, selected);
      assert.doesNotMatch(JSON.stringify(await f.snapshot()), concreteNames);
      assert.equal(f.balance(), 49000);
      assert.equal(f.ledgerCount(), 1);
      assert.equal(config.modelName, 'configured-legacy-model');
    });
  }
});

test('invalid selections in every mode reject before account checks, charging or provider calls', async t => {
  const f = fixture(t, { seeded: true });
  for (const mode of modes) for (const value of [null, 0, 1, false, '', 'model-3', 'model-1 ', 'MODEL-1', 'deepseek-flash', 'deepseek-v4-pro', {}, ['model-1']]) {
    const response = await f.post(requestBody(mode, value));
    assert.equal(response.status, 400, `${mode}: ${JSON.stringify(value)}`);
    assert.deepEqual(await response.json(), { error: '模型选项不正确' });
  }
  for (const body of [null, [], 1, 'model-1']) assert.equal((await f.post(body)).status, 400);
  assert.equal(f.accountChecks(), 0);
  assert.equal(f.balance(), 50000);
  assert.equal(f.ledgerCount(), 0);
  assert.equal(f.requests.length, 0);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM messages').get().n, 4);
});

test('selection stays local to each HTTP request and changing it cannot bypass duplicate protection', async t => {
  const f = fixture(t);
  let state = { conversationId: null, conversationVersion: 0 };
  for (const [mode, modelOption, expected] of [
    ['start', 'model-2', names['model-2']],
    ['chat', undefined, names['model-1']],
    ['chat', 'model-2', names['model-2']],
  ]) {
    const input = { ...requestBody(mode, modelOption), ...state };
    const response = await f.post(input);
    assert.match(await response.text(), /"type":"done"/);
    await f.done();
    assert.equal(f.requests.at(-1).body.model, expected);
    const snapshot = await f.snapshot();
    state = { conversationId: snapshot.conversation.id, conversationVersion: snapshot.conversationVersion };
    const count = f.requests.length, balance = f.balance(), ledger = f.ledgerCount();
    const retry = await f.post({ ...input, ...state, mode: 'chat', modelOption: modelOption === 'model-2' ? 'model-1' : 'model-2' });
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).code, 'MESSAGE_DUPLICATE');
    assert.equal(f.requests.length, count);
    assert.equal(f.balance(), balance);
    assert.equal(f.ledgerCount(), ledger);
  }
  assert.equal(f.balance(), 47000);
});

test('concurrent model calls preserve independent selections and the legacy low-level fallback', async t => {
  const { generateCharacterReply } = loadTs(path.join(root, 'lib/model.ts'), {
    '@/lib/database': { getRuntimeConfig: () => config },
    '@/lib/system-prompt': { GLOBAL_SYSTEM_PROMPT: 'Synthetic museum instructions.' },
  });
  const captured = [];
  let releaseFirst;
  const firstReady = new Promise(resolve => { releaseFirst = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    captured.push(JSON.parse(init.body).model);
    if (captured.length === 1) await firstReady;
    return providerResponse();
  });
  const first = generateCharacterReply(character, [], 'Exhibit one.', { modelOption: 'model-1' });
  const second = await generateCharacterReply(character, [], 'Exhibit two.', { modelOption: 'model-2' });
  const legacy = await generateCharacterReply(character, [], 'Legacy caller.');
  releaseFirst();
  assert.equal((await first).model, names['model-1']);
  assert.equal(second.model, names['model-2']);
  assert.equal(legacy.model, config.modelName);
  assert.deepEqual(captured, [names['model-1'], names['model-2'], config.modelName]);
  assert.equal(config.modelName, 'configured-legacy-model');
});

test('provider failures for either selection refund once without exposing model names or provider details', async t => {
  for (const modelOption of ['model-1', 'model-2']) await t.test(modelOption, async st => {
    const warnings = [];
    st.mock.method(console, 'warn', (...args) => warnings.push(args));
    const f = fixture(st, { provider: () => new Response(`private provider detail: ${names[modelOption]}`, { status: 400 }) });
    const response = await f.post(requestBody('start', modelOption));
    assert.equal(response.status, 200);
    const text = await response.text();
    await f.done();
    assert.match(text, /"refunded":true/);
    assert.doesNotMatch(text, /"type":"done"/);
    assert.doesNotMatch(text, concreteNames);
    assert.doesNotMatch(JSON.stringify(warnings), concreteNames);
    assert.equal(f.balance(), 50000);
    assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM usage_ledger WHERE type='message_refund'").get().n, 1);
    assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM messages WHERE role='assistant'").get().n, 0);
  });
});
