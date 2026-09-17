import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const { characterProfiles, loadCharacter, loadPublishedCharacters, publicCharacter } = loadTs(path.join(root, 'lib/characters.ts'));
const { extractCharacterIntroduction } = loadTs(path.join(root, 'lib/character-introduction.ts'));
const migration = readFileSync(path.join(root, 'drizzle/0010_public_character_catalog.sql'), 'utf8');
const oldIds = ['lin-lan', 'su-tao', 'tang-yuan', 'xu-fei', 'gu-wanqing', 'jiang-xia'];
const newIds = ['shen-zhiyi', 'cheng-xingyao', 'wen-tang', 'li-man', 'song-yuning'];
const ages = [24, 25, 24, 26, 27];
const placeholders = newIds.map(() => '?').join(',');
const count = (sqlite) => sqlite.prepare('SELECT COUNT(*) AS n FROM characters').get().n;
const rows = (sqlite) => sqlite.prepare('SELECT * FROM characters ORDER BY id').all();

function fixture(t, { beforeCatalogMigration = false } = {}) {
  const f = createDatabase();
  t.after(() => f.sqlite.close());
  if (beforeCatalogMigration) {
    f.sqlite.prepare(`DELETE FROM characters WHERE id IN (${placeholders})`).run(...newIds);
    f.sqlite.prepare("DELETE FROM admin_audit_logs WHERE request_id = '00000000-0000-4000-8000-000000000010'").run();
  }
  return f;
}

function markInitialized(sqlite, action) {
  sqlite.prepare(`INSERT INTO admin_audit_logs
    (id, request_id, request_fingerprint, admin_telegram_user_id, action, table_name, record_id, before_json, after_json)
    VALUES ('fixture-audit', 'fixture-request', 'fixture-fingerprint', 'fixture-admin', ?, 'characters', '*', '{}', '{}')`).run(action);
}

test('a fresh migration creates all eleven public characters matching the built-in cards', async (t) => {
  const { db, sqlite } = fixture(t);
  assert.equal(count(sqlite), 11);
  assert.deepEqual(characterProfiles.map(card => card.id), [...oldIds, ...newIds]);
  const published = await loadPublishedCharacters(db);
  assert.equal(published.length, 11);
  for (const card of characterProfiles) {
    assert.deepEqual(await loadCharacter(db, card.id), card);
    const profile = published.find(value => value.id === card.id);
    assert.equal(profile.introduction.age >= 18, true);
    assert.equal(typeof profile.introduction.identity, 'string');
    assert.equal(typeof profile.introduction.personality, 'string');
    assert.equal(typeof profile.introduction.relationship, 'string');
    assert.equal(typeof profile.introduction.scene, 'string');
    assert.equal(Object.hasOwn(profile, 'systemPrompt'), false);
    assert.equal(JSON.stringify(profile).includes(card.systemPrompt), false);
  }
  for (const [index, id] of newIds.entries()) {
    const card = await loadCharacter(db, id);
    assert.equal(publicCharacter(card).introduction.age, ages[index]);
    assert.match(card.systemPrompt, /成年女性/u);
    assert.match(card.greeting, new RegExp(`^${card.name}：『`, 'u'));
  }
});

test('upgrading an existing six-card catalogue adds exactly five rows and is idempotent', async (t) => {
  const { db, sqlite } = fixture(t, { beforeCatalogMigration: true });
  const before = rows(sqlite);
  assert.equal(before.length, 6);
  sqlite.exec(migration);
  assert.equal(count(sqlite), 11);
  assert.deepEqual(rows(sqlite).filter(row => oldIds.includes(row.id)), before);
  for (const id of newIds) assert.equal((await loadCharacter(db, id)).id, id);
  const after = rows(sqlite);
  const audit = sqlite.prepare('SELECT * FROM admin_audit_logs').all();
  sqlite.exec(migration);
  assert.deepEqual(rows(sqlite), after);
  assert.deepEqual(sqlite.prepare('SELECT * FROM admin_audit_logs').all(), audit);
});

test('migration initialization history prevents a fresh catalogue from resurrecting after an administrator clears it', async (t) => {
  const { db, sqlite } = fixture(t);
  const audit = sqlite.prepare("SELECT * FROM admin_audit_logs WHERE action = 'import_builtin_characters'").all();
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(audit[0].after_json), {
    source: '0010_public_character_catalog', catalogueInitialized: true, attemptedNewCharacterIds: newIds,
  });
  sqlite.exec('DELETE FROM characters');
  assert.deepEqual(await loadPublishedCharacters(db), []);
  assert.equal(await loadCharacter(db, 'lin-lan'), undefined);
  assert.equal(await loadCharacter(db, 'shen-zhiyi'), undefined);
  assert.equal(count(sqlite), 0);
});

test('migration and normal reads preserve administrator edits, hidden cards and deleted original cards', async (t) => {
  const { db, sqlite } = fixture(t, { beforeCatalogMigration: true });
  sqlite.prepare(`UPDATE characters SET name = '编辑后的林岚', subtitle = '管理员简介',
    system_prompt = '姓名：编辑后的林岚\n年龄：30岁\n\n身份：管理员保存的新身份。',
    first_message = '管理员开场白', status = 'draft', admin_version = 8, updated_at = 1234 WHERE id = 'lin-lan'`).run();
  sqlite.prepare("DELETE FROM characters WHERE id = 'jiang-xia'").run();
  const before = rows(sqlite);
  sqlite.exec(migration);
  assert.equal(count(sqlite), before.length + 5);
  assert.deepEqual(rows(sqlite).filter(row => oldIds.includes(row.id)), before);
  assert.equal(await loadCharacter(db, 'lin-lan'), undefined);
  assert.equal(await loadCharacter(db, 'jiang-xia'), undefined);
  const published = await loadPublishedCharacters(db);
  assert.equal(published.some(card => ['lin-lan', 'jiang-xia'].includes(card.id)), false);
  assert.equal(sqlite.prepare("SELECT id FROM characters WHERE id = 'jiang-xia'").get(), undefined);
  assert.deepEqual(rows(sqlite).filter(row => oldIds.includes(row.id)), before);
});

test('reapplying the migration does not overwrite a new card or its status', async (t) => {
  const { db, sqlite } = fixture(t);
  sqlite.prepare(`UPDATE characters SET description = '管理员更改', system_prompt = '不可替换的角色卡',
    status = 'draft', admin_version = 9, chat_count = 45 WHERE id = 'wen-tang'`).run();
  const before = rows(sqlite);
  sqlite.exec(migration);
  assert.deepEqual(rows(sqlite), before);
  assert.equal(await loadCharacter(db, 'wen-tang'), undefined);
});

test('an occupied slug is preserved when the matching new card is inserted', (t) => {
  const { sqlite } = fixture(t, { beforeCatalogMigration: true });
  sqlite.prepare("UPDATE characters SET slug = 'shen-zhiyi' WHERE id = 'lin-lan'").run();
  const existing = sqlite.prepare("SELECT * FROM characters WHERE id = 'lin-lan'").get();
  sqlite.exec(migration);
  assert.equal(count(sqlite), 10);
  assert.equal(sqlite.prepare("SELECT id FROM characters WHERE id = 'shen-zhiyi'").get(), undefined);
  assert.deepEqual(sqlite.prepare("SELECT * FROM characters WHERE id = 'lin-lan'").get(), existing);
});

for (const action of ['bootstrap_builtin_characters', 'import_builtin_characters']) {
  test(`a deliberately emptied catalogue with ${action} history does not resurrect the original six`, async (t) => {
    const { db, sqlite } = fixture(t, { beforeCatalogMigration: true });
    markInitialized(sqlite, action);
    sqlite.exec('DELETE FROM characters');
    sqlite.exec(migration);
    assert.deepEqual(rows(sqlite).map(row => row.id).sort(), [...newIds].sort());
    assert.equal(await loadCharacter(db, 'lin-lan'), undefined);
    sqlite.exec('DELETE FROM characters');
    assert.deepEqual(await loadPublishedCharacters(db), []);
    assert.equal(await loadCharacter(db, 'shen-zhiyi'), undefined);
    assert.equal(count(sqlite), 0);
  });
}

test('legacy biography metadata comes from the saved database card rather than a fixed built-in lookup', async (t) => {
  const { db, sqlite } = fixture(t);
  sqlite.prepare(`UPDATE characters SET system_prompt = ? WHERE id = 'su-tao'`).run(`姓名：苏桃
年龄：28岁

身份：
管理员调整后的咖啡店店长。

性格：
坦率、耐心。

与用户的关系：
多年邻居。

当前场景：
下午一起试喝新品。

全局提示词：
DO_NOT_EXPOSE_THIS_PARAGRAPH`);
  const profile = (await loadPublishedCharacters(db)).find(card => card.id === 'su-tao');
  assert.deepEqual(profile.introduction, {
    age: 28, identity: '管理员调整后的咖啡店店长。', personality: '坦率、耐心。',
    relationship: '多年邻居。', scene: '下午一起试喝新品。',
  });
  assert.equal(JSON.stringify(profile).includes('DO_NOT_EXPOSE_THIS_PARAGRAPH'), false);
});

test('biography extraction exposes only named public paragraphs and stops at unknown headings or blank lines', () => {
  const prompt = `姓名：示例\r
年龄: 27岁（已成年）
身份：摄影师。
从事城市纪实摄影。
模型指令：DO_NOT_EXPOSE_INSTRUCTIONS
性格：坦诚。

DO_NOT_EXPOSE_UNLABELED_PARAGRAPH

与用户的关系：朋友。
当前场景：挑选照片。
全局提示词：DO_NOT_EXPOSE_GLOBAL
身份：DO_NOT_REPLACE_FIRST_IDENTITY
constructor：DO_NOT_EXPOSE_PROTOTYPE_KEY`;
  const introduction = extractCharacterIntroduction(prompt);
  assert.deepEqual(introduction, {
    age: 27, identity: '摄影师。 从事城市纪实摄影。', personality: '坦诚。', relationship: '朋友。', scene: '挑选照片。',
  });
  assert.equal(JSON.stringify(introduction).includes('DO_NOT_'), false);
  assert.equal(extractCharacterIntroduction('raw unstructured card, no public biography'), undefined);
  assert.equal(extractCharacterIntroduction('年龄：17岁\n\n全局提示词：private'), undefined);
  assert.equal(extractCharacterIntroduction('年龄：999岁'), undefined);
});

test('biography fields have strict lengths, preserve Unicode, and do not return an unstructured fallback', () => {
  const introduction = extractCharacterIntroduction(`身份：${'甲'.repeat(300)}
性格：${'😀'.repeat(500)}
与用户的关系：${'乙'.repeat(500)}
当前场景：${'丙'.repeat(500)}`);
  assert.equal(Array.from(introduction.identity).length, 160);
  for (const field of ['personality', 'relationship', 'scene']) {
    assert.equal(Array.from(introduction[field]).length, 320);
    assert.equal(introduction[field].endsWith('…'), true);
    assert.equal(introduction[field].includes('\ufffd'), false);
  }
  assert.equal(extractCharacterIntroduction(`${'x'.repeat(24_000)}\n身份：outside parser budget`), undefined);
});

test('public serialization allows only public fields and keeps custom profiles compatible', () => {
  const card = { ...characterProfiles[0], globalPrompt: 'PRIVATE_GLOBAL', extraSecret: 'PRIVATE_EXTRA' };
  const publicProfile = publicCharacter(card);
  assert.equal(Object.hasOwn(publicProfile, 'systemPrompt'), false);
  assert.equal(Object.hasOwn(publicProfile, 'globalPrompt'), false);
  assert.equal(Object.hasOwn(publicProfile, 'extraSecret'), false);
  assert.equal(JSON.stringify(publicProfile).includes('PRIVATE_'), false);
  const custom = { ...characterProfiles[0], id: 'custom:fixture', customVersion: 4 };
  const { systemPrompt: _systemPrompt, ...expected } = custom;
  assert.deepEqual(publicCharacter(custom), expected);
  assert.equal(Object.hasOwn(publicCharacter(custom), 'introduction'), false);
});
