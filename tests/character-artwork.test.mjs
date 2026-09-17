import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';

test('every public built-in character has a checked-in WebP mapped by the home and introduction views', () => {
  const { characterProfiles } = loadTs(path.join(root, 'lib/characters.ts'));
  const source = readFileSync(path.join(root, 'app/roleplay-app.tsx'), 'utf8');
  for (const character of characterProfiles) {
    const relative = `/characters/${character.id}.webp`;
    assert.ok(source.includes(`src: '${relative}'`), `${character.id} has an artwork mapping`);
    const bytes = readFileSync(path.join(root, 'public', relative));
    assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
    assert.equal(bytes.subarray(8, 12).toString(), 'WEBP');
  }
});

test('the five generated portraits are compressed for mobile delivery and have reproducible prompts', () => {
  const prompts = readFileSync(path.join(root, 'docs/character-artwork-prompts.md'), 'utf8');
  for (const id of ['shen-zhiyi', 'cheng-xingyao', 'wen-tang', 'li-man', 'song-yuning']) {
    assert.ok(prompts.includes(`## ${id} · `));
    assert.ok(statSync(path.join(root, 'public/characters', `${id}.webp`)).size < 250_000);
  }
});
