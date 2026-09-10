import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { loadTs, root } from './load-ts.mjs';

// Run the real form handlers and mount cleanup with synthetic responses only.
function harness({ character = null, onSaved = () => {}, onReload = () => {} } = {}) {
  let cursor = 0;
  const slots = [], effects = [], cleanups = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useEffect(callback) { const index = cursor++; if (!(index in slots)) { slots[index] = true; effects.push(callback); } },
  };
  const jsx = (type, props) => ({ type, props });
  const source = ts.transpileModule(readFileSync(path.join(root, 'app/custom-character-editor.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const loaded = { exports: {} };
  compileFunction(source, ['require', 'module', 'exports'])(specifier => {
    if (specifier === 'react') return react;
    if (specifier === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (specifier === '@/lib/custom-character-client') return loadTs(path.join(root, 'lib/custom-character-client.ts'));
    return new Proxy({}, { get: (_, name) => String(name) });
  }, loaded, loaded.exports);
  function render() {
    cursor = 0;
    const element = loaded.exports.CustomCharacterForm({ character, onSaved, onReload,
      status: 'ready', error: '', getHeaders: () => ({ 'X-Muyu-User-Id': 'synthetic-owner' }), onClose() {} });
    while (effects.length) cleanups.push(effects.shift()());
    return element;
  }
  function nodes(tree) {
    if (tree == null || typeof tree !== 'object') return [];
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    return [tree, ...nodes(tree.props?.children)];
  }
  return { render, unmount: () => cleanups.forEach(cleanup => cleanup?.()),
    field: id => nodes(render()).find(n => n.props?.id === id),
    submit: () => render().props.onSubmit({ preventDefault() {} }),
    button: () => nodes(render()).find(n => n.props?.type === 'submit'),
    error: () => nodes(render()).find(n => n.props?.role === 'alert'),
  };
}
const text = tree => tree == null ? '' : typeof tree !== 'object' ? String(tree)
  : Array.isArray(tree) ? tree.map(text).join('') : text(tree.props?.children);
const raw = '  姓名：向导\r\n身份：博物馆讲解员。\n';
const saved = { id: 'custom:synthetic', name: '向导', systemPrompt: raw, version: 0, updatedAt: 1 };
function fill(h, prompt = raw) {
  h.field('custom-name').props.onChange({ target: { value: '向导' } });
  h.field('custom-prompt').props.onChange({ target: { value: prompt } });
}

test('blank card requires both fields and saves exact settings only once before entering chat', async (t) => {
  const calls = [], completions = []; let finish;
  t.mock.method(globalThis, 'fetch', (url, init) => { calls.push({ url, init }); return new Promise(resolve => { finish = resolve; }); });
  const h = harness({ onSaved: card => completions.push(card) });
  assert.equal(h.field('custom-name').props.value, '');
  assert.equal(h.field('custom-prompt').props.value, '');
  assert.equal(h.button().props.disabled, true);
  await h.submit(); assert.equal(calls.length, 0);
  fill(h); assert.equal(h.button().props.disabled, false);
  const pending = h.submit(); await h.submit();
  assert.equal(calls.length, 1); assert.equal(h.button().props.disabled, true);
  assert.equal(calls[0].url, '/api/characters/custom');
  assert.equal(calls[0].init.method, 'PUT'); assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[0].init.headers['X-Muyu-User-Id'], 'synthetic-owner');
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: '向导', systemPrompt: raw, version: null });
  finish(Response.json({ character: saved })); await pending;
  assert.deepEqual(completions, [saved]);
  assert.equal(calls.some(call => call.url === '/api/chat'), false, 'saving never charges or invokes the model');
});

test('edit conflict shows server guidance and preserves the local draft and revision', async (t) => {
  let payload; const completions = [];
  const conflict = '角色已在其他页面修改，请重新载入后再保存';
  t.mock.method(globalThis, 'fetch', async (_, init) => { payload = JSON.parse(init.body); return Response.json({ error: conflict }, { status: 409 }); });
  const h = harness({ character: saved, onSaved: card => completions.push(card) });
  assert.equal(h.field('custom-name').props.value, saved.name);
  assert.ok(text(h.render()).includes('保存不会清除历史'));
  fill(h, '新草稿'); await h.submit();
  assert.equal(payload.version, 0); assert.equal(h.field('custom-prompt').props.value, '新草稿');
  assert.ok(text(h.error()).includes(conflict)); assert.equal(h.button().props.disabled, false);
  assert.equal(completions.length, 0);
});

test('late save after close cannot navigate or replace a reopened editor draft', async (t) => {
  let finish; const completions = [];
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { finish = resolve; }));
  const first = harness({ onSaved: card => completions.push(card) }); fill(first);
  const pending = first.submit(); first.unmount();
  const second = harness({ onSaved: card => completions.push(card) }); fill(second, '新窗口中的草稿');
  finish(Response.json({ character: saved })); await pending;
  assert.equal(completions.length, 0);
  assert.equal(second.field('custom-prompt').props.value, '新窗口中的草稿');
  assert.equal(second.button().props.disabled, false);
});

test('custom API client bounds stalled success and error bodies and renders a safe fallback for HTML', async (t) => {
  const { fetchCustomCharacter } = loadTs(path.join(root, 'lib/custom-character-client.ts'));
  for (const status of [200, 409]) {
    t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({}), { status }));
    await assert.rejects(fetchCustomCharacter({}, 10), /请求超时，请重新载入确认角色是否已保存/);
    t.mock.restoreAll();
  }
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>unavailable</html>', { status: 503 }));
  await assert.rejects(fetchCustomCharacter({}), /角色保存或读取失败/);
});
