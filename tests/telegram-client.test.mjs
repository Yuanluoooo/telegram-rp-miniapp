import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';

function fixture(t, { hash = '', remembered = false, app } = {}) {
  const previous = { window: globalThis.window, document: globalThis.document, sessionStorage: globalThis.sessionStorage };
  const data = new Map(remembered ? [['muyu:telegram-launch', '1']] : []);
  const scripts = [];
  const timers = new Set();
  globalThis.sessionStorage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  globalThis.window = { location: { hash, search: '' }, Telegram: app ? { WebApp: app } : undefined,
    setTimeout: (callback, delay) => { const timer = setTimeout(() => callback(), delay); timers.add(timer); return timer; }, clearTimeout };
  globalThis.document = { createElement: () => ({}), head: { appendChild: script => scripts.push(script) } };
  t.after(() => { for (const timer of timers) clearTimeout(timer); Object.assign(globalThis, previous); });
  return { client: loadTs(path.join(root, 'lib/telegram-client.ts')), scripts, data };
}

test('ordinary web login never downloads or waits for Telegram SDK', async t => {
  const f = fixture(t);
  assert.equal(await f.client.prepareTelegram(), undefined);
  assert.equal(f.scripts.length, 0); assert.deepEqual(f.client.getTelegramHeaders(), {});
});

test('already initialized Telegram uses signed SDK data and preserves navigation hint', async t => {
  const app = { initData: 'signed-launch-data' }, f = fixture(t, { app });
  assert.equal(await f.client.prepareTelegram(), app); assert.equal(f.scripts.length, 0);
  assert.equal(f.data.get('muyu:telegram-launch'), '1');
  assert.deepEqual(f.client.getTelegramHeaders(), { 'X-Telegram-Init-Data': 'signed-launch-data' });
});

test('Telegram auth waits for a shared async SDK load; query data alone is not a credential', async t => {
  const f = fixture(t, { hash: '#tgWebAppData=unverified' });
  const first = f.client.prepareTelegram(), second = f.client.prepareTelegram();
  assert.equal(first, second); assert.equal(f.scripts.length, 1); assert.equal(f.scripts[0].async, true);
  let settled = false; void first.then(() => { settled = true; });
  await Promise.resolve(); assert.equal(settled, false); assert.deepEqual(f.client.getTelegramHeaders(), {});
  globalThis.window.Telegram = { WebApp: { initData: 'sdk-init-data' } };
  f.scripts[0].onload();
  assert.equal((await first).initData, 'sdk-init-data');
});

test('same-tab admin navigation reloads SDK; failure cannot silently select an email account', async t => {
  const f = fixture(t, { remembered: true });
  const loading = f.client.prepareTelegram();
  const rejected = assert.rejects(loading, /Telegram/);
  assert.equal(f.scripts.length, 1); f.scripts[0].onerror(); await rejected;
  assert.deepEqual(f.client.getTelegramHeaders(), {});
});
