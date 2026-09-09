import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { loadTs, root } from './load-ts.mjs';

// A hook/element harness exercises the real handlers without a browser, network,
// mounting side effects (Telegram, account APIs), or an extra test dependency.
function harness({ authState = 'email', characters: suppliedCharacters } = {}) {
  let cursor = 0;
  const slots = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      // Mount effects are intentionally disabled here; set the account gate explicitly.
      if (!(index in slots)) slots[index] = initial === 'loading' ? authState : typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useCallback(callback) { cursor++; return callback; },
    useMemo(callback) { cursor++; return callback(); },
    useEffect() { cursor++; },
  };
  const jsx = (type, props) => ({ type, props });
  const source = ts.transpileModule(readFileSync(path.join(root, 'app/roleplay-app.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const loaded = { exports: {} };
  const components = new Proxy({}, { get: (_, name) => String(name) });
  compileFunction(source, ['require', 'module', 'exports'])(specifier => {
    if (specifier === 'react') return react;
    if (specifier === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (specifier === '@/lib/chat-events') return loadTs(path.join(root, 'lib/chat-events.ts'));
    if (specifier === '@/lib/conversation-recovery') return loadTs(path.join(root, 'lib/conversation-recovery.ts'));
    if (specifier === '@/lib/conversation-display') return loadTs(path.join(root, 'lib/conversation-display.ts'));
    if (specifier === '@/lib/telegram-client') return { getTelegramHeaders: () => ({}), prepareTelegram: async () => undefined };
    if (specifier === 'next/image') return { default: 'Image' };
    return components;
  }, loaded, loaded.exports);
  const character = { id: 'guide', name: 'Guide', subtitle: 'Guide', description: 'Museum guide', greeting: 'Welcome', accent: '', monogram: 'G', chats: '1', tags: [] };
  function render() { cursor = 0; return loaded.exports.RoleplayApp({ characters: suppliedCharacters ?? [character] }); }
  function nodes(tree) {
    if (tree == null || typeof tree !== 'object') return [];
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    return [tree, ...nodes(tree.props?.children)];
  }
  return { render, nodes, character };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const snapshot = (overrides = {}) => ({ conversation: { id: 'c1' }, conversationVersion: 1, pending: false,
  messages: [{ id: 'a1', role: 'assistant', content: 'Welcome to the museum.', createdAt: 1 }], ...overrides });
async function enter(h) {
  const card = h.nodes(h.render()).find(n => n.props?.onClick && n.props?.className === 'featured-card');
  assert.ok(card, 'character card exists'); card.props.onClick(); await tick();
}
function input(h) { return h.nodes(h.render()).find(n => n.props?.['aria-label'] === '输入聊天内容'); }

function openInbox(h, label = '消息') {
  const tab = h.nodes(h.render()).find(n => n.props?.label === label);
  assert.ok(tab); tab.props.onClick();
}
async function refreshInbox(h) {
  h.nodes(h.render()).find(n => n.props?.['aria-label'] === '刷新消息列表').props.onClick();
  await tick();
}
function textContent(tree) {
  if (tree == null || typeof tree === 'boolean') return '';
  if (typeof tree !== 'object') return String(tree);
  if (Array.isArray(tree)) return tree.map(textContent).join('');
  return textContent(tree.props?.children);
}

test('messages tab loads real roles, searches previews, opens the selected role and returns to the inbox', async () => {
  const previousFetch = globalThis.fetch, previousWindow = globalThis.window;
  const base = harness().character;
  const characters = [base, { ...base, id: 'curator', name: 'Curator' }];
  const previews = [
    { characterId: 'curator', characterName: 'Curator', conversationId: 'c2', lastMessage: 'The blue painting', lastMessageRole: 'assistant', lastMessageAt: 200, available: true, pending: false },
    { characterId: 'guide', characterName: 'Guide', conversationId: 'c1', lastMessage: '', lastMessageRole: 'assistant', lastMessageAt: 100, available: true, pending: true },
    { characterId: 'retired', characterName: 'Retired', conversationId: 'c3', lastMessage: 'Saved memory', lastMessageRole: 'user', lastMessageAt: 50, available: false, pending: false },
  ];
  const requests = [];
  globalThis.window = {};
  globalThis.fetch = async url => {
    requests.push(url);
    return Response.json(url === '/api/conversations' ? { conversations: previews } : snapshot({ conversation: { id: 'c2' } }));
  };
  try {
    const h = harness({ characters }); openInbox(h); await refreshInbox(h);
    assert.equal(h.nodes(h.render()).find(n => n.props?.label === '消息').props.active, true);
    assert.equal(h.nodes(h.render()).filter(n => n.props?.className === 'inbox-row').length, 3);
    assert.ok(textContent(h.render()).includes('正在生成开场…'));
    assert.ok(textContent(h.render()).includes('你：Saved memory'));
    assert.equal(h.nodes(h.render()).find(n => n.props?.['aria-label'] === 'Retired，角色暂不可用').props.disabled, true);
    h.nodes(h.render()).find(n => n.props?.['aria-label'] === '搜索对话').props.onChange({ target: { value: 'BLUE' } });
    assert.equal(h.nodes(h.render()).filter(n => n.props?.className === 'inbox-row').length, 1);
    h.nodes(h.render()).find(n => n.props?.['aria-label'] === '继续与Curator的对话').props.onClick(); await tick();
    assert.ok(requests.includes('/api/conversations/latest?characterId=curator'));
    h.nodes(h.render()).find(n => n.props?.['aria-label'] === '返回消息列表').props.onClick();
    assert.ok(h.nodes(h.render()).some(n => n.props?.['aria-label'] === '已聊角色'));
    assert.equal(h.nodes(h.render()).find(n => n.props?.['aria-label'] === '搜索对话').props.value, 'BLUE');
    openInbox(h, '最近');
    assert.ok(textContent(h.render()).includes('最近的故事'));
    assert.ok(!h.nodes(h.render()).some(n => n.props?.className === 'overlay-panel'));
  } finally { globalThis.fetch = previousFetch; globalThis.window = previousWindow; }
});

test('messages handles guests, empty lists, errors and a deduplicated retry without inventing a first conversation', async () => {
  const previousFetch = globalThis.fetch, previousWindow = globalThis.window;
  let requests = 0, finish;
  const locations = [];
  globalThis.window = { location: { assign: url => locations.push(url) } };
  globalThis.fetch = async () => { requests++; return new Promise(resolve => { finish = resolve; }); };
  try {
    const guest = harness({ authState: 'guest' }); openInbox(guest);
    assert.ok(textContent(guest.render()).includes('登录后查看消息'));
    guest.nodes(guest.render()).find(n => n.props?.children === '邮箱注册／登录').props.onClick();
    assert.deepEqual(locations, ['/login']); assert.equal(requests, 0);
    const h = harness(); openInbox(h);
    const refresh = h.nodes(h.render()).find(n => n.props?.['aria-label'] === '刷新消息列表');
    refresh.props.onClick(); refresh.props.onClick();
    assert.equal(requests, 1);
    assert.ok(textContent(h.render()).includes('正在读取你的对话…'));
    finish(Response.json({ error: 'unavailable' }, { status: 503 })); await tick();
    assert.ok(textContent(h.render()).includes('消息暂时加载失败'));
    h.nodes(h.render()).find(n => n.props?.children === '重新加载').props.onClick();
    assert.equal(requests, 2);
    finish(Response.json({ conversations: [] })); await tick();
    assert.ok(textContent(h.render()).includes('还没有开始的对话'));
    assert.equal(h.nodes(h.render()).filter(n => n.props?.className === 'inbox-row').length, 0);
    assert.ok(textContent(harness().render()).includes('今日 · 晚间剧场'), 'server render has a neutral placeholder, never a hard-coded Monday');
  } finally { globalThis.fetch = previousFetch; globalThis.window = previousWindow; }
});

test('guest chat redirects to login; a loading account cannot start a conversation', async () => {
  const previousWindow = globalThis.window, previousFetch = globalThis.fetch;
  const locations = [];
  let calls = 0;
  globalThis.window = { location: { assign: url => locations.push(url) } };
  globalThis.fetch = async () => { calls++; throw new Error('guest must not call chat APIs'); };
  try {
    const guest = harness({ authState: 'guest' }); await enter(guest);
    assert.deepEqual(locations, ['/login']); assert.equal(input(guest), undefined);
    const loading = harness({ authState: 'loading' }); await enter(loading);
    assert.equal(input(loading), undefined); assert.equal(calls, 0);
  } finally { globalThis.window = previousWindow; globalThis.fetch = previousFetch; }
});

test('a network failure restores the draft after reconciliation without automatically resending', async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  let posts = 0;
  globalThis.window = {};
  globalThis.fetch = async (url) => {
    if (url === '/api/chat') { posts++; throw new TypeError('network disconnected'); }
    if (typeof url === 'string' && url.startsWith('/api/conversations/latest')) return Response.json(snapshot());
    return Response.json({ balance: 6000, status: 'active', messageCost: 1000 });
  };
  try {
    const h = harness(); await enter(h);
    input(h).props.onChange({ target: { value: 'Please explain this map.' } });
    await h.nodes(h.render()).find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
    await tick();
    assert.equal(input(h).props.value, 'Please explain this map.');
    assert.equal(posts, 1);
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});

test('a pending opening disables Start and Reset instead of treating it as empty', async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  globalThis.window = {};
  globalThis.fetch = async () => Response.json(snapshot({ messages: [], pending: true }));
  try {
    const h = harness(); await enter(h);
    const nodes = h.nodes(h.render());
    assert.equal(nodes.find(n => n.props?.children === '开场生成中…').props.disabled, true);
    assert.equal(nodes.find(n => n.props?.['aria-label'] === '重置与Guide的对话').props.disabled, true);
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});

test('a reset retry keeps the originally confirmed version instead of deleting a newer session', async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  const resets = []; let current = snapshot();
  globalThis.window = {};
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'DELETE') {
      resets.push(JSON.parse(init.body));
      current = snapshot({ conversation: { id: 'c2' }, conversationVersion: 3 });
      return Response.json({ code: 'CONVERSATION_EXPIRED', error: 'Conversation changed.' }, { status: 409 });
    }
    if (typeof url === 'string' && url.startsWith('/api/conversations/latest')) return Response.json(current);
    return Response.json({ balance: 6000, status: 'active', messageCost: 1000 });
  };
  try {
    const h = harness(); await enter(h);
    h.nodes(h.render()).find(n => n.props?.['aria-label'] === '重置与Guide的对话').props.onClick();
    for (let i = 0; i < 2; i++) {
      await h.nodes(h.render()).find(n => n.type === 'AlertDialogAction').props.onClick(); await tick();
    }
    assert.equal(resets.length, 2);
    assert.deepEqual(resets[0], { characterId: 'guide', conversationId: 'c1', conversationVersion: 1 });
    assert.deepEqual(resets[1], resets[0]);
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});

test('returning to a streaming role preserves its bubble, and an unconfirmed EOF preserves the draft', async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  const encoder = new TextEncoder();
  let controller, postBody, latestReads = 0;
  globalThis.window = {};
  globalThis.fetch = async (url, init) => {
    if (url === '/api/chat') {
      postBody = JSON.parse(init.body);
      return new Response(new ReadableStream({ start(c) { controller = c; } }));
    }
    if (typeof url === 'string' && url.startsWith('/api/conversations/latest')) { latestReads++; return Response.json(snapshot()); }
    return Response.json({ balance: 6000, status: 'active', messageCost: 1000 });
  };
  const send = event => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  try {
    const h = harness(); await enter(h);
    input(h).props.onChange({ target: { value: 'Explain the painting.' } });
    h.nodes(h.render()).find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); await tick();
    send({ type: 'meta', conversationId: 'c1', conversationVersion: 2, messageId: 'a2', balance: 5000, messageCost: 1000 });
    send({ type: 'delta', text: 'First part' }); await tick();
    assert.equal(input(h).props.disabled, true, 'do not overwrite the in-flight draft with new input');
    h.nodes(h.render()).find(n => n.props?.['aria-label'] === '返回角色大厅').props.onClick();
    await enter(h);
    assert.equal(latestReads, 1, 're-entering an active stream does not overwrite it with stored history');
    assert.ok(h.nodes(h.render()).some(n => n.props?.children === 'First part'));
    send({ type: 'delta', text: ' continues' }); await tick();
    assert.ok(h.nodes(h.render()).some(n => n.props?.children === 'First part continues'));
    controller.close(); await tick(); await tick();
    assert.equal(postBody.conversationVersion, 1);
    assert.equal(input(h).props.value, 'Explain the painting.');
    assert.equal(latestReads, 2);
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});

test('a failed snapshot load blocks sending rather than using cached conversation state', async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  globalThis.window = {};
  globalThis.fetch = async () => Response.json({ error: 'unavailable' }, { status: 503 });
  try {
    const h = harness(); await enter(h);
    assert.equal(input(h).props.disabled, true);
    assert.ok(h.nodes(h.render()).some(n => n.props?.children === '刷新会话'));
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});
