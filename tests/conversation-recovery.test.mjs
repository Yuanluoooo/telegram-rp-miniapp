import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';
const { fetchChatResponse, fetchConversationJson, readChatError, startConversationPolling } = loadTs(path.join(root, 'lib/conversation-recovery.ts'));
const { readConversationStatus } = loadTs(path.join(root, 'lib/conversation-status.ts'));
const credits = loadTs(path.join(root, 'lib/credits.ts'));
const store = loadTs(path.join(root, 'lib/chat-store.ts'));

test('a hanging body read times out and the polling scheduler retries without overlap', { timeout: 3000 }, async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0, active = 0, maxActive = 0, stop;
  globalThis.fetch = async () => { calls++; return { ok: true, status: 200, json: () => new Promise(() => {}) }; };
  try {
    await new Promise(resolve => {
      stop = startConversationPolling(async () => {
        active++; maxActive = Math.max(active, maxActive);
        try { await assert.rejects(fetchConversationJson('/fixture', {}, 10), /超时/); }
        finally { active--; }
        if (calls === 3) { stop(); resolve(); }
      }, 5);
    });
    assert.equal(maxActive, 1); assert.equal(calls, 3);
  } finally { stop?.(); globalThis.fetch = originalFetch; }
});

test('401 produces a re-login instruction instead of misleading processing status', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: 'invalid' }, { status: 401 });
  try { await assert.rejects(fetchConversationJson('/fixture', {}, 100), /从机器人重新打开/); }
  finally { globalThis.fetch = originalFetch; }
});

test('chat header timeout does not leave the send handler waiting forever', { timeout: 1000 }, async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {});
  try { await assert.rejects(fetchChatResponse('/fixture', {}, 10), /确认是否已提交/); }
  finally { globalThis.fetch = originalFetch; }
});

test('a hanging non-2xx error body is bounded and canceled without delaying reconciliation', { timeout: 1000 }, async () => {
  let canceled = false;
  const response = new Response(new ReadableStream({ cancel() { canceled = true; return new Promise(() => {}); } }), { status: 502 });
  assert.equal(await readChatError(response, 10), null);
  assert.equal(canceled, true);
  assert.deepEqual(await readChatError(Response.json({ error: 'Not enough credits', balance: 0 }, { status: 402 })),
    { error: 'Not enough credits', balance: 0 });
});

test('a completed reply winning against stale cleanup is not falsely reported as refunded', async () => {
  const { sqlite, db } = createDatabase();
  const viewer = { id: 'visitor', displayName: 'Visitor', locale: 'zh-CN' };
  try {
    await credits.ensureUserAccount(db, viewer);
    await credits.chargeAndSaveUserMessage({ db, viewer, conversationId: 'c1', characterId: 'guide', characterName: 'Guide',
      messageId: 'm1', content: 'A museum guide.', isNewConversation: true, conversationVersion: 0 });
    sqlite.prepare('UPDATE messages SET created_at=unixepoch()-300').run();
    let won = false;
    const racingDb = { ...db, prepare(sql) {
      const statement = db.prepare(sql);
      if (sql.includes('SELECT u.status')) {
        const first = statement.first.bind(statement);
        statement.first = async () => {
          const row = await first();
          if (!won) { won = true; await store.saveAssistantMessage({ db, userId: viewer.id, conversationId: 'c1',
            userMessageId: 'm1', messageId: 'a1', content: 'Here is the map.', model: 'fixture' }); }
          return row;
        };
      }
      return statement;
    } };
    const status = await readConversationStatus(racingDb, viewer, 'guide');
    assert.equal(status.pending, false); assert.equal(status.recovered, false); assert.equal(status.balance, 6000);
  } finally { sqlite.close(); }
});

test('targeted status recovers stale charged work once, preserves a live other role, and requires no full history', async () => {
  const { sqlite, db } = createDatabase();
  const viewer = { id: 'visitor', displayName: 'Visitor', locale: 'zh-CN' };
  try {
    await credits.ensureUserAccount(db, viewer);
    for (const id of ['guide', 'other']) {
      await credits.chargeAndSaveUserMessage({ db, viewer, conversationId: `c-${id}`, characterId: id, characterName: id,
        messageId: `m-${id}`, content: 'Explain the museum map.', isNewConversation: true, conversationVersion: 0 });
    }
    sqlite.prepare("UPDATE messages SET created_at=unixepoch()-300 WHERE id='m-guide'").run();
    const snapshot = await readConversationStatus(db, viewer, 'guide');
    assert.equal(snapshot.pending, false); assert.equal(snapshot.recovered, true); assert.equal(snapshot.balance, 6000);
    assert.equal((await readConversationStatus(db, viewer, 'guide')).balance, 6000);
    assert.equal((await readConversationStatus(db, viewer, 'other')).pending, true);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM usage_ledger WHERE type='message_refund'").get().n, 1);
    const before = sqlite.prepare('SELECT total_changes() AS n').get().n;
    await readConversationStatus(db, viewer, 'other');
    assert.equal(sqlite.prepare('SELECT total_changes() AS n').get().n, before, 'live status polling performs no writes');
  } finally { sqlite.close(); }
});

test('absolute lifetime expires despite a fresh heartbeat; saved reasoning stays server-side and reset removes it', async () => {
  const { sqlite, db } = createDatabase();
  const viewer = { id: 'visitor', displayName: 'Visitor', locale: 'zh-CN' };
  try {
    await credits.ensureUserAccount(db, viewer);
    await credits.chargeAndSaveUserMessage({ db, viewer, conversationId: 'c1', characterId: 'guide', characterName: 'Guide',
      messageId: 'm1', content: 'A museum guide.', isNewConversation: true, conversationVersion: 0, messageKind: 'character_card' });
    await store.saveAssistantMessage({ db, userId: viewer.id, conversationId: 'c1', userMessageId: 'm1', messageId: 'a1',
      content: 'Here is the map.', reasoning: 'Synthetic fixture reasoning.', model: 'mock' });
    assert.equal((await store.listMessages(db, 'c1'))[1].reasoning, 'Synthetic fixture reasoning.');
    assert.equal('reasoning' in (await store.readConversationSnapshot(db, viewer.id, 'guide')).messages[0], false);
    await credits.chargeAndSaveUserMessage({ db, viewer, conversationId: 'c1', characterId: 'guide', characterName: 'Guide',
      messageId: 'm2', content: 'Explain it.', isNewConversation: false, conversationVersion: 1 });
    sqlite.prepare("UPDATE messages SET created_at=unixepoch()-1500, processing_updated_at=unixepoch() WHERE id='m2'").run();
    assert.equal((await readConversationStatus(db, viewer, 'guide')).pending, false);
    await store.resetCharacterConversations(db, viewer.id, 'guide', 2, 'c1');
    assert.equal((await store.listMessages(db, 'c1')).length, 0);
  } finally { sqlite.close(); }
});
