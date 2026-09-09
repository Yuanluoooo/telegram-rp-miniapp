import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const { listRecentConversations, resetCharacterConversations } = loadTs(path.join(root, 'lib/chat-store.ts'));
const { currentTheatreLabel, conversationTimeLabel } = loadTs(path.join(root, 'lib/conversation-display.ts'));

function fixture() {
  const result = createDatabase();
  const { sqlite } = result;
  sqlite.exec("INSERT INTO users(id, display_name, credit_balance) VALUES ('u1', 'A', 7000), ('u2', 'B', 5000)");
  return {
    ...result,
    character(id, status = 'published') {
      sqlite.prepare(`INSERT INTO characters(id, slug, name, subtitle, description, system_prompt, first_message, accent, monogram, status)
        VALUES (?, ?, ?, '', '', 'Private card', '', '', 'G', ?)`).run(id, id, id, status);
    },
    conversation(id, character, time = 100, user = 'u1') {
      sqlite.prepare('INSERT INTO conversations(id, user_id, character_id, title, last_message_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, user, character, character, time, time);
    },
    message(id, conversation, {time = 100, role = 'assistant', status = 'complete', kind = 'chat', content = 'Hello'} = {}) {
      sqlite.prepare('INSERT INTO messages(id, conversation_id, role, content, status, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, conversation, role, content, status, kind, time);
    },
  };
}

test('list includes every chatted role, including unavailable roles, and isolates the viewer', async () => {
  const f = fixture();
  try {
    for (let i = 0; i < 105; i++) {
      f.character(`role-${i}`, i === 4 ? 'draft' : 'published');
      f.conversation(`c-${i}`, `role-${i}`, 100 + i);
      f.message(`m-${i}`, `c-${i}`, {time: 100 + i});
    }
    f.conversation('private-other', 'role-0', 999, 'u2');
    f.message('other-message', 'private-other', {time: 999, content: 'Other account secret'});
    const list = await listRecentConversations(f.db, 'u1');
    assert.equal(list.length, 105);
    assert.equal(list[0].characterId, 'role-104');
    assert.equal(list.at(-1).characterId, 'role-0');
    assert.equal(list.find(c => c.characterId === 'role-4').available, false);
    assert.ok(list.every(c => typeof c.available === 'boolean' && typeof c.pending === 'boolean'));
    assert.ok(!JSON.stringify(list).includes('Other account secret'));
    f.sqlite.prepare('DELETE FROM characters WHERE id = ?').run('role-4');
    const missing = (await listRecentConversations(f.db, 'u1')).find(c => c.characterId === 'role-4');
    assert.equal(missing.characterName, '已下架角色');
    assert.equal(missing.available, false);
  } finally { f.sqlite.close(); }
});

test('a pending opening points to the latest conversation without exposing a character card', async () => {
  const f = fixture();
  try {
    f.character('guide');
    f.conversation('old', 'guide', 100);
    f.message('old-reply', 'old');
    f.conversation('new', 'guide', 200);
    f.message('opening-card', 'new', {time: 200, role: 'user', status: 'processing', kind: 'character_card', content: 'PRIVATE CARD'});
    const [pending] = await listRecentConversations(f.db, 'u1');
    assert.equal(pending.conversationId, 'new');
    assert.equal(pending.lastMessage, '');
    assert.equal(pending.lastMessageAt, 200);
    assert.equal(pending.pending, true);
    f.sqlite.exec("UPDATE messages SET status = 'failed' WHERE id = 'opening-card'");
    assert.deepEqual(await listRecentConversations(f.db, 'u1'), [], 'do not advertise an older conversation that clicking cannot open');
    f.sqlite.exec("UPDATE messages SET status = 'complete' WHERE id = 'opening-card'");
    assert.deepEqual(await listRecentConversations(f.db, 'u1'), [], 'a card alone is not a visible conversation');
    f.message('opening-reply', 'new', {time: 201, content: 'Good evening'});
    assert.equal((await listRecentConversations(f.db, 'u1'))[0].lastMessage, 'Good evening');
  } finally { f.sqlite.close(); }
});

test('pending chat affects ordering but failed work, reasoning and cards never replace the saved preview', async () => {
  const f = fixture();
  try {
    f.character('guide'); f.character('other');
    f.conversation('a', 'guide', 100); f.conversation('b', 'other', 150);
    f.message('a1', 'a', {content: 'First reply'});
    f.message('a2', 'a', {content: 'Latest\nreply', time: 100});
    f.message('card', 'a', {content: 'PRIVATE CARD', time: 101, role: 'user', kind: 'character_card'});
    f.message('b1', 'b', {time: 150});
    f.message('a3', 'a', {content: 'Unsaved user input', time: 200, role: 'user', status: 'processing'});
    f.sqlite.exec("UPDATE messages SET reasoning = 'PRIVATE REASONING' WHERE id = 'a2'");
    let list = await listRecentConversations(f.db, 'u1');
    assert.equal(list[0].conversationId, 'a');
    assert.equal(list[0].lastMessage, 'Latest reply');
    assert.equal(list[0].pending, true);
    assert.ok(!JSON.stringify(list).includes('PRIVATE'));
    f.sqlite.exec("UPDATE messages SET status = 'failed' WHERE id = 'a3'");
    list = await listRecentConversations(f.db, 'u1');
    assert.equal(list[0].conversationId, 'b');
    assert.equal(list[1].lastMessageAt, 100);
    assert.equal(list[1].pending, false);
  } finally { f.sqlite.close(); }
});

test('reset removes the selected list row without changing another role or viewer', async () => {
  const f = fixture();
  try {
    f.character('guide'); f.character('other');
    f.conversation('a', 'guide'); f.message('a1', 'a');
    f.conversation('b', 'other'); f.message('b1', 'b');
    f.conversation('private', 'guide', 100, 'u2'); f.message('p1', 'private');
    await resetCharacterConversations(f.db, 'u1', 'guide', 0, 'a');
    assert.deepEqual((await listRecentConversations(f.db, 'u1')).map(c => c.characterId), ['other']);
    assert.equal((await listRecentConversations(f.db, 'u2')).length, 1);
    assert.equal(f.sqlite.prepare("SELECT credit_balance FROM users WHERE id='u1'").get().credit_balance, 7000);
  } finally { f.sqlite.close(); }
});

test('weekday and message dates follow the current local day, including midnight and year changes', () => {
  assert.equal(currentTheatreLabel(new Date(2026, 8, 10, 12)), '周四 · 晚间剧场');
  assert.equal(currentTheatreLabel(new Date(2026, 8, 13, 12)), '周日 · 晚间剧场');
  assert.equal(currentTheatreLabel(new Date(2026, 8, 14, 0)), '周一 · 晚间剧场');
  const now = new Date(2026, 8, 10, 12);
  const stamp = (year, month, day, hour = 12, minute = 0) => new Date(year, month, day, hour, minute).getTime() / 1000;
  assert.equal(conversationTimeLabel(stamp(2026, 8, 10, 8, 5), now), '08:05');
  assert.equal(conversationTimeLabel(stamp(2026, 8, 9, 23, 59), now), '昨天');
  assert.equal(conversationTimeLabel(stamp(2026, 7, 28), now), '8月28日');
  assert.equal(conversationTimeLabel(stamp(2025, 11, 20), now), '2025/12/20');
  assert.equal(conversationTimeLabel(stamp(2025, 11, 31, 23, 59), new Date(2026, 0, 1, 0, 1)), '昨天');
  assert.equal(conversationTimeLabel(NaN, now), '');
});
