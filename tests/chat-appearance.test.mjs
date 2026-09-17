import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { loadTs, root } from './load-ts.mjs';

const appearanceLibrary = loadTs(path.join(root, 'lib/chat-appearance.ts'));
const {
  DEFAULT_OVERLAY_OPACITY, MAX_BACKGROUND_BLOB_BYTES, MAX_BACKGROUND_FILE_BYTES,
  characterBackgroundUrl, chatAppearanceStorageKey, clampOverlayOpacity,
  createBrowserAppearanceStorage, createChatAppearanceRepository, defaultChatAppearance,
  fitBackgroundDimensions, matchesImageSignature, parseChatAppearance,
  prepareBackgroundImage, validateBackgroundFile,
} = appearanceLibrary;
const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' });
const local = () => ({ version: 1, mode: 'local', overlayOpacity: 0.62, image: jpeg });
function storageFixture() {
  const data = new Map();
  const storage = {
    get: async key => data.get(key),
    set: async (key, value) => { data.set(key, value); },
    remove: async key => { data.delete(key); },
  };
  return { data, storage, repository: createChatAppearanceRepository(storage) };
}

test('default settings are fresh values and user/character keys do not collide', () => {
  assert.deepEqual(defaultChatAppearance(), { version: 1, mode: 'default', overlayOpacity: 0.56 });
  const changed = defaultChatAppearance(); changed.mode = 'character';
  assert.equal(defaultChatAppearance().mode, 'default');
  const keys = [['a:b', 'c'], ['a', 'b:c'], ['a', 'c'], ['b', 'c'], ['a', 'custom:x']]
    .map(([user, character]) => chatAppearanceStorageKey(user, character));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(chatAppearanceStorageKey(null, 'guide'), null);
  assert.equal(chatAppearanceStorageKey('', 'guide'), null);
  assert.equal(chatAppearanceStorageKey('a', ' '), null);
});

test('malformed, unsupported and oversized persisted settings recover to defaults', () => {
  for (const input of [false, '', 'data:image/jpeg;base64,AAAA', [], {}, { version: 2 },
    { ...local(), mode: 'remote' }, { ...local(), mode: { toString: () => 'local' } },
    { ...local(), image: 'https://external.example/test.jpg' }, { ...local(), image: undefined },
    { ...local(), overlayOpacity: NaN }, { ...local(), overlayOpacity: Infinity },
    { ...local(), overlayOpacity: 0 }, { ...local(), overlayOpacity: 1 },
    { ...local(), image: new Blob(['<svg/>'], { type: 'image/svg+xml' }) },
    { ...local(), image: new Blob([], { type: 'image/jpeg' }) },
    { ...local(), image: new Blob([new Uint8Array(MAX_BACKGROUND_BLOB_BYTES + 1)], { type: 'image/jpeg' }) },
  ]) {
    assert.deepEqual(parseChatAppearance(input), { appearance: defaultChatAppearance(), corrupted: true });
  }
  assert.deepEqual(parseChatAppearance(undefined), { appearance: defaultChatAppearance(), corrupted: false });
  assert.deepEqual(parseChatAppearance(null), { appearance: defaultChatAppearance(), corrupted: false });
  assert.deepEqual(parseChatAppearance(local()), { appearance: local(), corrupted: false });
});

test('file validation rejects empty, unsupported, disguised and oversized images', async () => {
  for (const type of ['image/svg+xml', 'image/gif', 'text/html', '']) assert.match(validateBackgroundFile({ type, size: 123 }), /不支持 SVG/);
  assert.match(validateBackgroundFile({ type: 'image/png', size: 0 }), /为空/);
  assert.match(validateBackgroundFile({ type: 'image/jpeg', size: MAX_BACKGROUND_FILE_BYTES + 1 }), /8 MB/);
  assert.equal(validateBackgroundFile({ type: 'image/png', size: MAX_BACKGROUND_FILE_BYTES }), null);
  assert.equal(matchesImageSignature(new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg'), true);
  assert.equal(matchesImageSignature(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png'), true);
  assert.equal(matchesImageSignature(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]), 'image/webp'), true);
  assert.equal(matchesImageSignature(new TextEncoder().encode('<svg/>'), 'image/jpeg'), false);
  assert.equal(matchesImageSignature(new Uint8Array([]), 'image/png'), false);
  await assert.rejects(prepareBackgroundImage(new File(['<svg/>'], 'fake.jpg', { type: 'image/jpeg' })), /内容与格式不符/);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(prepareBackgroundImage(new File([jpeg], 'photo.jpg', { type: 'image/jpeg' }), aborted.signal), { name: 'AbortError' });
});

test('image resize preserves aspect ratio within 1600px and rejects extreme source dimensions', () => {
  assert.deepEqual(fitBackgroundDimensions(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(fitBackgroundDimensions(1200, 2400), { width: 800, height: 1600 });
  assert.deepEqual(fitBackgroundDimensions(400, 300), { width: 400, height: 300 });
  for (const dimensions of [[0, 2], [NaN, 1], [Infinity, 1], [-1, 100], [10_000, 10_000]]) {
    assert.throws(() => fitBackgroundDimensions(...dimensions), /尺寸过大或无效/);
  }
  assert.equal(clampOverlayOpacity(-5), 0.15);
  assert.equal(clampOverlayOpacity(10), 0.9);
  assert.equal(clampOverlayOpacity(NaN), DEFAULT_OVERLAY_OPACITY);
});

test('character images are restricted to bundled raster assets', () => {
  assert.equal(characterBackgroundUrl('/characters/lin-lan.webp'), '/characters/lin-lan.webp');
  for (const input of [undefined, '', 'https://external.example/photo.jpg', '//external.example/photo.jpg',
    'data:image/png;base64,AAA', 'blob:untrusted', '/characters/test.svg', '/characters/../private.jpg',
    '/characters/image.jpg?url=https://external.example', '/api/image.png']) assert.equal(characterBackgroundUrl(input), null);
});

test('repository stores blobs separately per account and character, and reset deletes the image', async () => {
  const f = storageFixture();
  const alice = chatAppearanceStorageKey('alice', 'guide');
  const bob = chatAppearanceStorageKey('bob', 'guide');
  const other = chatAppearanceStorageKey('alice', 'custom:guide');
  await f.repository.save(alice, local());
  assert.equal((await f.repository.load(alice)).appearance.image, jpeg);
  assert.deepEqual((await f.repository.load(bob)).appearance, defaultChatAppearance());
  assert.deepEqual((await f.repository.load(other)).appearance, defaultChatAppearance());
  await f.repository.save(other, { ...defaultChatAppearance(), mode: 'character' });
  await f.repository.remove(alice);
  assert.equal(f.data.has(alice), false);
  assert.equal((await f.repository.load(other)).appearance.mode, 'character');
});

test('corrupted records and unavailable browser storage give actionable recovery messages', async () => {
  const f = storageFixture(); f.data.set('broken', { mode: 'local', image: 'unbounded-data-url' });
  const damaged = await f.repository.load('broken');
  assert.deepEqual(damaged.appearance, defaultChatAppearance());
  assert.match(damaged.error, /损坏/);
  const unavailable = createChatAppearanceRepository({ get: async () => { throw new Error('denied'); } });
  const result = await unavailable.load('a');
  assert.deepEqual(result.appearance, defaultChatAppearance());
  assert.match(result.error, /聊天不受影响/);
  const browser = createBrowserAppearanceStorage();
  await assert.rejects(browser.get('a'), /不支持本地图片存储/);
});

test('writes remain ordered with reset, failed writes recover, and distinct users do not block each other', async () => {
  const f = storageFixture(); let release;
  const gated = new Promise(resolve => { release = resolve; });
  const writes = [];
  const repo = createChatAppearanceRepository({ ...f.storage, set: async (key, value) => {
    writes.push([key, value.mode]);
    if (key === 'a' && value.mode === 'local') await gated;
    f.data.set(key, value);
  } });
  const first = repo.save('a', local());
  const second = repo.save('a', { ...defaultChatAppearance(), mode: 'character' });
  const reset = repo.remove('a');
  await repo.save('b', defaultChatAppearance());
  assert.equal(f.data.has('b'), true); assert.equal(f.data.has('a'), false);
  release(); await Promise.all([first, second, reset]);
  assert.deepEqual(writes.filter(([key]) => key === 'a').map(([, mode]) => mode), ['local', 'character']);
  assert.equal(f.data.has('a'), false);
  await assert.rejects(repo.save('a', { ...local(), image: 'data:too-big' }), /未保存/);
  await repo.save('a', defaultChatAppearance());
  assert.equal(f.data.get('a').mode, 'default');
});

const settle = () => new Promise(resolve => setImmediate(resolve));
function hookHarness({ repository, prepare = async () => jpeg } = {}) {
  const slots = [], effects = [];
  let cursor = 0;
  let props = { userId: 'alice', characterId: 'guide', characterImage: '/characters/guide.webp' };
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, value => { slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { deps, callback };
      return slots[index].callback;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) effects.push(() => {
        slots[index]?.cleanup?.();
        slots[index] = { deps, cleanup: callback() };
      });
    },
  };
  const source = ts.transpileModule(readFileSync(path.join(root, 'app/chat-appearance-settings.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const loaded = { exports: {} };
  compileFunction(source, ['require', 'module', 'exports'])(specifier => {
    if (specifier === 'react') return react;
    if (specifier === '@/lib/chat-appearance') return { ...appearanceLibrary,
      createChatAppearanceRepository: () => repository ?? storageFixture().repository,
      prepareBackgroundImage: prepare,
    };
    return new Proxy({}, { get: (_, name) => String(name) });
  }, loaded, loaded.exports);
  return {
    render(next = {}) {
      props = { ...props, ...next }; cursor = 0;
      const appearance = loaded.exports.useChatAppearance(props);
      while (effects.length) effects.shift()();
      return appearance;
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

test('hook rejects late background loads after switching characters or accounts', async () => {
  const loads = new Map();
  const h = hookHarness({ repository: {
    load: key => new Promise(resolve => loads.set(key, resolve)), save: async () => {}, remove: async () => {},
  } });
  h.render();
  h.render({ characterId: 'captain', characterImage: '/characters/captain.webp' });
  loads.get(chatAppearanceStorageKey('alice', 'guide'))({ appearance: { ...defaultChatAppearance(), mode: 'character' }, error: '' });
  await settle();
  assert.equal(h.render().backgroundUrl, null);
  assert.equal(h.render().loading, true);
  loads.get(chatAppearanceStorageKey('alice', 'captain'))({ appearance: { ...defaultChatAppearance(), mode: 'character' }, error: '' });
  await settle();
  assert.equal(h.render().backgroundUrl, '/characters/captain.webp');
  assert.equal(h.render({ userId: 'bob' }).backgroundUrl, null, 'old account image is hidden during the very first render');
  loads.get(chatAppearanceStorageKey('bob', 'captain'))({ appearance: defaultChatAppearance(), error: '' });
  await settle();
  assert.equal(h.render().backgroundUrl, null);
  h.unmount();
});

test('hook aborts in-flight files on character switch and ignores their eventual completion', async () => {
  const f = storageFixture(); let finish, signal;
  const h = hookHarness({ repository: f.repository, prepare: (_, receivedSignal) => {
    signal = receivedSignal; return new Promise(resolve => { finish = resolve; });
  } });
  h.render(); await settle();
  const pending = h.render().selectFile(new File([jpeg], 'photo.jpg', { type: 'image/jpeg' }));
  assert.equal(h.render().processing, true);
  h.render({ characterId: 'custom:captain', characterImage: undefined });
  assert.equal(signal.aborted, true);
  finish(jpeg); await pending; await settle();
  assert.equal(h.render().mode, 'default');
  assert.equal(h.render().canUseCharacterImage, false);
  assert.equal(f.data.size, 0);
  h.unmount();
});

test('local preview object URLs are released on reset and unmount, including custom characters', async (t) => {
  const revoked = []; let created = 0;
  t.mock.method(URL, 'createObjectURL', () => `blob:test-${++created}`);
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  const f = storageFixture();
  const h = hookHarness({ repository: f.repository });
  h.render({ characterId: 'custom:guide', characterImage: undefined }); await settle();
  assert.equal(h.render().canUseCharacterImage, false);
  await h.render().selectFile(new File([jpeg], 'photo.jpg', { type: 'image/jpeg' }));
  h.render(); await settle();
  assert.equal(h.render().backgroundUrl, 'blob:test-1');
  h.render().reset(); h.render(); await settle();
  assert.deepEqual(revoked, ['blob:test-1']);
  assert.equal(h.render().backgroundUrl, null);
  assert.equal(f.data.size, 0);
  await h.render().selectFile(new File([jpeg], 'photo.jpg', { type: 'image/jpeg' }));
  h.render(); await settle();
  assert.equal(h.render().backgroundUrl, 'blob:test-2');
  h.unmount();
  assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2']);
});

test('failed browser saves keep a usable preview and show an error without escaping the hook', async () => {
  const h = hookHarness({ repository: { load: async () => ({ appearance: defaultChatAppearance(), error: '' }),
    save: async () => { throw new Error('QuotaExceededError'); }, remove: async () => {},
  } });
  h.render(); await settle();
  h.render().selectMode('character'); await settle();
  assert.equal(h.render().backgroundUrl, '/characters/guide.webp');
  assert.equal(h.render().saving, false);
  assert.match(h.render().error, /无法保存在此浏览器中/);
  h.unmount();
});
