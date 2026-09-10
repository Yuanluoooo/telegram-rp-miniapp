import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';
const credits = loadTs(path.join(root, 'lib/credits.ts'));
const store = loadTs(path.join(root, 'lib/chat-store.ts'));
const { settleInterruptedMessage } = loadTs(path.join(root, 'lib/chat-interruption.ts'));
const viewer = { id: 'viewer', displayName: 'Visitor', locale: 'zh-CN', authMethod: 'email' };
const messageId = '00000000-0000-4000-8000-000000000001';
async function fixture() {
  const f = createDatabase();
  await credits.ensureUserAccount(f.db, viewer);
  await credits.chargeAndSaveUserMessage({ db: f.db, viewer, conversationId: 'c1', characterId: 'guide',
    characterName: 'Guide', messageId, content: 'Explain the painting.', isNewConversation: true, conversationVersion: 0 });
  return f;
}
const answer = db => store.saveAssistantMessage({ db, userId: viewer.id, conversationId: 'c1',
  userMessageId: messageId, messageId: 'a1', content: 'Here is the map.', model: 'fixture' });

test('a killed stream is settled by a separate request immediately, once, without waiting for its lease', async () => {
  const { db, sqlite } = await fixture();
  try {
    assert.equal(await credits.touchProcessingMessage(db, viewer.id, messageId), true);
    for (let i = 0; i < 2; i++) assert.deepEqual(await settleInterruptedMessage(db, viewer.id, 'guide', messageId),
      { status: 'failed', refunded: true, balance: 4000 });
    assert.equal((await store.readConversationSnapshot(db, viewer.id, 'guide')).pending, false);
    assert.equal(await credits.touchProcessingMessage(db, viewer.id, messageId), false);
    await assert.rejects(answer(db), /not finalized/);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM usage_ledger WHERE type='message_refund'").get().n, 1);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM messages WHERE role='assistant'").get().n, 0);
  } finally { sqlite.close(); }
});

test('an already committed reply wins: recovery neither refunds nor deletes it', async () => {
  const { db, sqlite } = await fixture();
  try {
    await answer(db);
    assert.deepEqual(await settleInterruptedMessage(db, viewer.id, 'guide', messageId), { status: 'complete', refunded: false, balance: 3000 });
    assert.equal((await store.listMessages(db, 'c1')).length, 2);
  } finally { sqlite.close(); }
});

test('a reply completing after the recovery read still wins the atomic refund/save race', async () => {
  const { db, sqlite } = await fixture();
  try {
    let raced = false;
    const racing = { ...db, prepare(sql) {
      const statement = db.prepare(sql);
      if (sql.includes('SELECT m.status')) {
        const first = statement.first.bind(statement);
        statement.first = async () => { const row = await first(); if (!raced) { raced = true; await answer(db); } return row; };
      }
      return statement;
    } };
    assert.deepEqual(await settleInterruptedMessage(racing, viewer.id, 'guide', messageId), { status: 'complete', refunded: false, balance: 3000 });
  } finally { sqlite.close(); }
});

test('foreign users, wrong characters and old retries cannot cancel a newer turn', async () => {
  const { db, sqlite } = await fixture();
  try {
    assert.equal(await settleInterruptedMessage(db, 'other-user', 'guide', messageId), null);
    assert.equal(await settleInterruptedMessage(db, viewer.id, 'other-role', messageId), null);
    assert.equal((await store.readConversationSnapshot(db, viewer.id, 'guide')).pending, true);
    await settleInterruptedMessage(db, viewer.id, 'guide', messageId);
    await credits.chargeAndSaveUserMessage({ db, viewer, conversationId: 'c1', characterId: 'guide', characterName: 'Guide',
      messageId: 'new-message', content: 'Explain the map.', isNewConversation: false, conversationVersion: 1 });
    await settleInterruptedMessage(db, viewer.id, 'guide', messageId);
    assert.equal(sqlite.prepare("SELECT status FROM messages WHERE id='new-message'").get().status, 'processing');
    assert.equal(sqlite.prepare('SELECT credit_balance FROM users').get().credit_balance, 3000);
  } finally { sqlite.close(); }
});

test('a failed refund remains unconfirmed; no false success or lost charge', async () => {
  const { db, sqlite } = await fixture();
  try {
    const broken = { ...db, batch: async () => { throw new Error('database unavailable'); } };
    await assert.rejects(settleInterruptedMessage(broken, viewer.id, 'guide', messageId), /unconfirmed/);
    assert.equal(sqlite.prepare('SELECT status FROM messages').get().status, 'processing');
    assert.equal(sqlite.prepare('SELECT credit_balance FROM users').get().credit_balance, 3000);
  } finally { sqlite.close(); }
});

test('recovery route requires authentication, same-origin JSON and an exact owned request', async () => {
  const { db, sqlite } = await fixture();
  let signedIn = true;
  const { POST } = loadTs(path.join(root, 'app/api/chat/cancel/route.ts'), {
    '@/lib/database': { getDatabase: () => db, getRuntimeConfig: () => ({}) },
    '@/lib/telegram-auth': { resolveViewer: async () => signedIn ? viewer : null },
  });
  const request = (body = { characterId: 'guide', messageId }, origin = 'https://muyu.bar') => new Request('https://muyu.bar/api/chat/cancel', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
  });
  try {
    signedIn = false; assert.equal((await POST(request())).status, 401); signedIn = true;
    assert.equal((await POST(request(undefined, 'https://other.test'))).status, 403);
    assert.equal((await POST(request({ characterId: 'guide', messageId: 'invalid' }))).status, 400);
    assert.equal((await POST(request({ characterId: 'guide', messageId: '00000000-0000-4000-8000-000000000002' }))).status, 404);
    const response = await POST(request());
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { status: 'failed', refunded: true, balance: 4000 });
  } finally { sqlite.close(); }
});
