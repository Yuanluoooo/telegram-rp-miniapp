import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const credits = loadTs(path.join(root, 'lib/credits.ts'));
const store = loadTs(path.join(root, 'lib/chat-store.ts'));
const { readChatEvents } = loadTs(path.join(root, 'lib/chat-events.ts'));
const viewer = { id: 'visitor', displayName: 'Visitor', locale: 'zh-CN' };
const character = { id: 'guide', name: 'Guide', systemPrompt: 'A museum guide.', greeting: 'Welcome.' };
async function fixture() {
  const result = createDatabase();
  await credits.ensureUserAccount(result.db, viewer);
  return result;
}
function opening(db, overrides = {}) {
  return { db, viewer, conversationId: 'c1', characterId: character.id, characterName: character.name,
    messageId: 'm1', content: character.systemPrompt, messageKind: 'character_card', isNewConversation: true,
    conversationVersion: 0, ...overrides };
}
async function finish(db, overrides = {}) {
  await store.saveAssistantMessage({ db, userId: viewer.id, conversationId: 'c1', userMessageId: 'm1',
    messageId: 'a1', content: 'Welcome to the museum.', model: 'mock', ...overrides });
}
const version = (sqlite) => sqlite.prepare('SELECT revision FROM conversation_states WHERE user_id=? AND character_id=?').get(viewer.id, character.id)?.revision;
const balance = (sqlite) => sqlite.prepare('SELECT credit_balance AS value FROM users WHERE id=?').get(viewer.id).value;

test('simultaneous openings debit once; pending snapshot is not mistaken for a fresh conversation', async () => {
  const { sqlite, db } = await fixture();
  try {
    const results = await Promise.all([
      credits.chargeAndSaveUserMessage(opening(db)),
      credits.chargeAndSaveUserMessage(opening(db, { messageId: 'm2', conversationId: 'c2' })),
    ]);
    assert.equal(results.filter(r => r.ok).length, 1);
    assert.equal(results.find(r => !r.ok).reason, 'processing');
    assert.equal(balance(sqlite), 6000); assert.equal(version(sqlite), 1);
    const snapshot = await store.readConversationSnapshot(db, viewer.id, character.id);
    assert.equal(snapshot.pending, true); assert.equal(snapshot.messages.length, 0);
    assert.equal(snapshot.conversationVersion, 1); assert.ok(snapshot.conversation.id);
  } finally { sqlite.close(); }
});

test('normal turns reject both in-flight work and old versions without charging', async () => {
  const { sqlite, db } = await fixture();
  try {
    await credits.chargeAndSaveUserMessage(opening(db)); await finish(db);
    const chat = opening(db, { isNewConversation: false, messageKind: 'chat', content: 'Explain the map.', messageId: 'm2', conversationVersion: 1 });
    assert.equal((await credits.chargeAndSaveUserMessage(chat)).ok, true);
    assert.equal((await credits.chargeAndSaveUserMessage({ ...chat, messageId: 'm3', conversationVersion: 2 })).reason, 'processing');
    await finish(db, { userMessageId: 'm2', messageId: 'a2' });
    assert.equal((await credits.chargeAndSaveUserMessage({ ...chat, messageId: 'm4' })).reason, 'expired');
    assert.equal(balance(sqlite), 5000); assert.equal(version(sqlite), 2);
  } finally { sqlite.close(); }
});

test('empty reset fences an uncharged start, and retries cannot delete a new conversation', async () => {
  const { sqlite, db } = await fixture();
  try {
    const reset = await store.resetCharacterConversations(db, viewer.id, character.id, 0, null);
    assert.equal(reset.expired, false); assert.equal(reset.conversationVersion, 1);
    assert.equal((await credits.chargeAndSaveUserMessage(opening(db))).reason, 'expired');
    assert.equal(balance(sqlite), 7000);
    await credits.chargeAndSaveUserMessage(opening(db, { conversationVersion: 1 })); await finish(db);
    const retry = await store.resetCharacterConversations(db, viewer.id, character.id, 0, null);
    assert.equal(retry.expired, true); assert.equal(retry.deletedMessages, 0);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM messages').get().n, 2);
    // Also exercise the dangerous current == expected+1 case after a reset claim.
    assert.equal((await store.resetCharacterConversations(db, viewer.id, character.id, 2, 'c1')).expired, false);
    await credits.chargeAndSaveUserMessage(opening(db, { conversationVersion: 3, conversationId: 'c2', messageId: 'm2' }));
    await finish(db, { conversationId: 'c2', userMessageId: 'm2', messageId: 'a2' });
    assert.equal((await store.resetCharacterConversations(db, viewer.id, character.id, 2, 'c1')).expired, true);
    assert.equal((await store.readConversationSnapshot(db, viewer.id, character.id)).conversation.id, 'c2');
  } finally { sqlite.close(); }
});

test('reset refunds stale work once, but preserves live work and other users/roles', async () => {
  const { sqlite, db } = await fixture();
  try {
    await credits.chargeAndSaveUserMessage(opening(db));
    await credits.chargeAndSaveUserMessage(opening(db, { characterId: 'other', conversationId: 'other-c', messageId: 'other-m' }));
    const live = await store.resetCharacterConversations(db, viewer.id, character.id, 1, 'c1');
    assert.equal(live.hasProcessing, true); assert.equal(version(sqlite), 1); assert.equal(balance(sqlite), 5000);
    sqlite.prepare('UPDATE messages SET created_at=?').run(Math.floor(Date.now()/1000)-300);
    await credits.touchProcessingMessage(db, viewer.id, 'm1');
    assert.equal((await store.resetCharacterConversations(db, viewer.id, character.id, 1, 'c1')).hasProcessing, true);
    sqlite.prepare('UPDATE messages SET processing_updated_at=NULL WHERE id=?').run('m1');
    const cleared = await store.resetCharacterConversations(db, viewer.id, character.id, 1, 'c1');
    assert.equal(cleared.expired, false); assert.equal(balance(sqlite), 6000);
    assert.equal(sqlite.prepare('SELECT status FROM messages WHERE id=?').get('other-m').status, 'processing');
    await store.resetCharacterConversations(db, viewer.id, character.id, 1, 'c1');
    assert.equal(balance(sqlite), 6000);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM usage_ledger WHERE type='message_refund'").get().n, 1);
    assert.equal((await store.resetCharacterConversations(db, 'another-user', 'other', 0, null)).expired, false);
    assert.ok(sqlite.prepare('SELECT id FROM conversations WHERE id=?').get('other-c'));
  } finally { sqlite.close(); }
});

test('reset after history was read rejects the old charge, keeping the ledger unchanged', async () => {
  const { sqlite, db } = await fixture();
  try {
    await credits.chargeAndSaveUserMessage(opening(db)); await finish(db);
    assert.equal((await store.listMessages(db, 'c1')).length, 2);
    await store.resetCharacterConversations(db, viewer.id, character.id, 1, 'c1');
    const rejected = await credits.chargeAndSaveUserMessage(opening(db, { conversationVersion: 1, isNewConversation: false, messageId: 'late', messageKind: 'chat' }));
    assert.equal(rejected.reason, 'expired'); assert.equal(balance(sqlite), 6000); assert.equal(version(sqlite), 2);
  } finally { sqlite.close(); }
});

test('insufficient funds and duplicate IDs do not advance the conversation version', async () => {
  const { sqlite, db } = await fixture();
  try {
    await credits.chargeAndSaveUserMessage(opening(db)); await finish(db);
    assert.equal((await credits.chargeAndSaveUserMessage(opening(db))).reason, 'duplicate');
    sqlite.prepare('UPDATE users SET credit_balance=0').run();
    const failed = await credits.chargeAndSaveUserMessage(opening(db, { messageId: 'm2', isNewConversation: false, messageKind: 'chat', conversationVersion: 1 }));
    assert.equal(failed.reason, 'insufficient'); assert.equal(version(sqlite), 1);
  } finally { sqlite.close(); }
});

test('HTTP rejects deleted IDs without rerouting and rejects clients missing a version', async () => {
  const { sqlite, db } = await fixture();
  let modelCalls = 0;
  try {
    await credits.chargeAndSaveUserMessage(opening(db)); await finish(db);
    await store.resetCharacterConversations(db, viewer.id, character.id, 1, 'c1');
    await credits.chargeAndSaveUserMessage(opening(db, { conversationId: 'c2', messageId: 'm2', conversationVersion: 2 }));
    await finish(db, { conversationId: 'c2', userMessageId: 'm2', messageId: 'a2' });
    const { POST } = loadTs(path.join(root, 'app/api/chat/route.ts'), {
      '@/lib/database': { getDatabase: () => db, getRuntimeConfig: () => ({ telegramBotToken: 'test-only' }) },
      '@/lib/telegram-auth': { resolveViewer: async () => viewer },
      '@/lib/characters': { loadCharacter: async () => character },
      '@/lib/model': { generateCharacterReply: async () => { modelCalls++; throw new Error('must not run'); } },
      'cloudflare:workers': { waitUntil: () => {} },
    });
    for (const extra of [{ conversationVersion: 3 }, {}]) {
      const response = await POST(new Request('https://app.test/api/chat', { method: 'POST', body: JSON.stringify({
        characterId: character.id, conversationId: 'c1', content: 'Old page input.', messageId: crypto.randomUUID(), ...extra,
      }) }));
      assert.equal(response.status, 409); assert.equal((await response.json()).code, 'CONVERSATION_EXPIRED');
    }
    assert.equal(modelCalls, 0); assert.equal(balance(sqlite), 5000); assert.equal(version(sqlite), 3);
    assert.equal((await store.listMessages(db, 'c2')).length, 2);
  } finally { sqlite.close(); }
});

test('post-charge history failure is refunded, and history is read only after the turn is claimed', async () => {
  const { sqlite, db } = await fixture();
  let completed = Promise.resolve(), modelCalls = 0, reads = 0;
  try {
    const { POST } = loadTs(path.join(root, 'app/api/chat/route.ts'), {
      '@/lib/database': { getDatabase: () => db, getRuntimeConfig: () => ({ telegramBotToken: 'test-only' }) },
      '@/lib/telegram-auth': { resolveViewer: async () => viewer },
      '@/lib/characters': { loadCharacter: async () => character },
      '@/lib/chat-store': { ...store, listMessages: async () => {
        reads++;
        assert.equal(sqlite.prepare("SELECT count(*) AS n FROM messages WHERE status='processing'").get().n, 1);
        assert.equal(version(sqlite), 1);
        throw new Error('simulated database read failure');
      } },
      '@/lib/model': { generateCharacterReply: async () => { modelCalls++; throw new Error('must not run'); } },
      'cloudflare:workers': { waitUntil: promise => { completed = promise; } },
    });
    const response = await POST(new Request('https://app.test/api/chat', { method: 'POST', body: JSON.stringify({
      characterId: character.id, mode: 'start', conversationVersion: 0, messageId: crypto.randomUUID(),
    }) }));
    assert.equal(response.status, 200);
    const events = []; for await (const event of readChatEvents(response.body)) events.push(event);
    await completed;
    assert.equal(events[0].conversationVersion, 1);
    assert.equal(events.at(-1).refunded, true); assert.equal(reads, 1); assert.equal(modelCalls, 0);
    assert.equal(balance(sqlite), 7000); assert.equal(version(sqlite), 1);
    assert.equal(sqlite.prepare('SELECT status FROM messages').get().status, 'failed');
  } finally { sqlite.close(); }
});

test('DELETE route recovers a stale opening before resetting and preserves the new epoch', async () => {
  const { sqlite, db } = await fixture();
  try {
    await credits.chargeAndSaveUserMessage(opening(db));
    sqlite.prepare('UPDATE messages SET created_at=?').run(Math.floor(Date.now()/1000)-300);
    const { DELETE } = loadTs(path.join(root, 'app/api/conversations/route.ts'), {
      '@/lib/database': { getDatabase: () => db, getRuntimeConfig: () => ({ telegramBotToken: 'test-only' }) },
      '@/lib/telegram-auth': { resolveViewer: async () => viewer },
    });
    const response = await DELETE(new Request('https://app.test/api/conversations', { method: 'DELETE', body: JSON.stringify({
      characterId: character.id, conversationId: 'c1', conversationVersion: 1,
    }) }));
    assert.equal(response.status, 200); assert.equal((await response.json()).conversationVersion, 2);
    assert.equal(balance(sqlite), 7000); assert.equal(version(sqlite), 2);
    assert.equal((await store.readConversationSnapshot(db, viewer.id, character.id)).conversation, null);
  } finally { sqlite.close(); }
});
