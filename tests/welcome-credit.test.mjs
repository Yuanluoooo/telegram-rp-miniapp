import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const credits = loadTs(path.join(root, 'lib/credits.ts'));

test('new Telegram and email accounts receive exactly 4000 once; each message still costs 1000', async () => {
  const { db, sqlite } = createDatabase();
  try {
    assert.equal(credits.WELCOME_CREDIT, 4000);
    assert.equal(credits.MESSAGE_CREDIT_COST, 1000);
    for (const authMethod of ['telegram', 'email']) {
      const viewer = { id: `${authMethod}:new`, authMethod, displayName: 'New visitor', locale: 'zh-CN',
        ...(authMethod === 'telegram' ? { telegramUserId: '12345' } : {}) };
      const accounts = await Promise.all(Array.from({ length: 3 }, () => credits.ensureUserAccount(db, viewer)));
      assert.ok(accounts.every(account => account.balance === 4000));
      const grants = sqlite.prepare("SELECT amount FROM usage_ledger WHERE user_id=? AND type='welcome_bonus'").all(viewer.id);
      assert.equal(grants.length, 1); assert.equal(grants[0].amount, 4000);
      const charge = await credits.chargeAndSaveUserMessage({ db, viewer, characterId: 'guide', characterName: 'Guide',
        conversationId: `c-${authMethod}`, messageId: `m-${authMethod}`, content: 'Explain the exhibit.',
        isNewConversation: true, conversationVersion: 0 });
      assert.equal(charge.ok, true); assert.equal(charge.balance, 3000);
      assert.equal((await credits.ensureUserAccount(db, viewer)).balance, 3000, 'returning users do not get another grant');
    }
  } finally { sqlite.close(); }
});

test('the new grant amount never overwrites existing balances or historical 7000-credit grants', async () => {
  const { db, sqlite } = createDatabase();
  try {
    for (const authMethod of ['telegram', 'email']) {
      for (const balance of [0, 7000, 11888888]) {
        const viewer = { id: `${authMethod}:existing:${balance}`, authMethod, displayName: 'Existing visitor', locale: 'zh-CN' };
        sqlite.prepare('INSERT INTO users(id,display_name,credit_balance,welcome_credit_granted_at) VALUES (?,?,?,1)')
          .run(viewer.id, viewer.displayName, balance);
        sqlite.prepare("INSERT INTO usage_ledger(id,user_id,type,amount,reference_id,balance_after,created_at) VALUES (?,?,'welcome_bonus',7000,?,7000,1)")
          .run(`grant:${viewer.id}`, viewer.id, `welcome:${viewer.id}`);
        assert.equal((await credits.ensureUserAccount(db, viewer)).balance, balance);
        const grants = sqlite.prepare("SELECT amount FROM usage_ledger WHERE user_id=? AND type='welcome_bonus'").all(viewer.id);
        assert.equal(grants.length, 1); assert.equal(grants[0].amount, 7000);
      }
    }
  } finally { sqlite.close(); }
});
