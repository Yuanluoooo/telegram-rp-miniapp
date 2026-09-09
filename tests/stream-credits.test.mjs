import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';

const credits = loadTs(path.join(root, 'lib/credits.ts'));
const { saveAssistantMessage } = loadTs(path.join(root, 'lib/chat-store.ts'));

function createDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(path.join(root, 'drizzle')).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(path.join(root, 'drizzle', file), 'utf8'));
  }
  function prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let bindings = {};
    return {
      bind(...values) { bindings = Object.fromEntries(values.map((value, index) => [`?${index + 1}`, value])); return this; },
      async first() { return stmt.get(bindings) ?? null; },
      async all() { return { results: stmt.all(bindings) }; },
      async run() { return { meta: { changes: Number(stmt.run(bindings).changes) } }; },
    };
  }
  return { sqlite, db: { prepare, async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const result = [];
      for (const stmt of statements) result.push(await stmt.run());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } } };
}

async function chargedFixture() {
  const fixture = createDatabase();
  const viewer = { id: 'viewer', displayName: 'Museum visitor', locale: 'zh-CN' };
  await credits.ensureUserAccount(fixture.db, viewer);
  const charge = await credits.chargeAndSaveUserMessage({ db: fixture.db, viewer,
    conversationId: 'conversation', characterId: 'museum', characterName: 'Guide',
    messageId: 'question', content: 'Explain the exhibit.', isNewConversation: true,
  });
  assert.equal(charge.balance, 6000);
  return { ...fixture, viewer };
}

test('a live heartbeat prevents the stale refund, including a cleanup race', async () => {
  const { sqlite, db, viewer } = await chargedFixture();
  try {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare('UPDATE messages SET created_at = ?').run(now - 300);
    await credits.touchProcessingMessage(db, viewer.id, 'question');
    assert.equal((await credits.ensureUserAccount(db, viewer)).balance, 6000);
    // Simulate a cleanup that selected the row before the heartbeat arrived.
    await credits.refundMessageCharge(db, viewer.id, 'question', now - 120);
    assert.equal(sqlite.prepare('SELECT credit_balance FROM users').get().credit_balance, 6000);
    assert.equal(sqlite.prepare('SELECT status FROM messages').get().status, 'processing');
    sqlite.prepare('UPDATE messages SET processing_updated_at = ?').run(now - 180);
    assert.equal((await credits.ensureUserAccount(db, viewer)).balance, 7000);
    assert.equal(await credits.refundMessageCharge(db, viewer.id, 'question'), 7000);
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM usage_ledger WHERE type = 'message_refund'").get().count, 1);
  } finally { sqlite.close(); }
});

test('a response committed before a disconnect cannot be refunded or marked failed', async () => {
  const { sqlite, db, viewer } = await chargedFixture();
  try {
    await saveAssistantMessage({ db, userId: viewer.id, conversationId: 'conversation', userMessageId: 'question',
      messageId: 'answer', content: 'The exhibit is a map.', model: 'fixture' });
    await assert.rejects(credits.refundMessageCharge(db, viewer.id, 'question'), /Refund not confirmed/);
    assert.equal(sqlite.prepare('SELECT credit_balance FROM users').get().credit_balance, 6000);
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM messages WHERE status = 'complete'").get().count, 2);
  } finally { sqlite.close(); }
});

test('another user cannot refresh the processing heartbeat', async () => {
  const { sqlite, db } = await chargedFixture();
  try {
    await credits.touchProcessingMessage(db, 'another-user', 'question');
    assert.equal(sqlite.prepare('SELECT processing_updated_at FROM messages').get().processing_updated_at, null);
  } finally { sqlite.close(); }
});

test('starting a character persists the exact card and rejects a competing opening without charging twice', async () => {
  const { sqlite, db } = createDatabase();
  const viewer = { id: 'viewer', displayName: 'Visitor', locale: 'zh-CN' };
  try {
    await credits.ensureUserAccount(db, viewer);
    const card = '  Name: Guide\r\nRole: Museum guide.\n';
    const request = { db, viewer, conversationId: 'new-conversation', characterId: 'museum', characterName: 'Guide',
      messageId: 'card-message', content: card, isNewConversation: true, messageKind: 'character_card' };
    assert.equal((await credits.chargeAndSaveUserMessage(request)).balance, 6000);
    const savedCard = sqlite.prepare('SELECT content, kind FROM messages').get();
    assert.equal(savedCard.content, card);
    assert.equal(savedCard.kind, 'character_card');
    const competing = await credits.chargeAndSaveUserMessage({ ...request, conversationId: 'another-conversation', messageId: 'another-card' });
    assert.equal(competing.ok, false);
    assert.equal(competing.balance, 6000);
    assert.equal(sqlite.prepare('SELECT count(*) AS count FROM messages').get().count, 1);
  } finally { sqlite.close(); }
});
