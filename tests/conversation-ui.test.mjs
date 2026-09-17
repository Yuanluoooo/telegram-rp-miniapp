import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { loadTs, root } from './load-ts.mjs';

// A hook/element harness exercises the real handlers without a browser, network,
// mounting side effects (Telegram, account APIs), or an extra test dependency.
function harness({ authState = 'email', characters: suppliedCharacters, pollingMs } = {}) {
  let cursor = 0;
  let recoveryEffect;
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
    useEffect(callback) {
      cursor++;
      // Opt in to the real recovery effect; unrelated auth/TG effects stay off.
      if (callback.toString().includes('startConversationPolling')) recoveryEffect = callback;
    },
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
    if (specifier === './chat-appearance-settings') return { ChatAppearanceSettings: 'ChatAppearanceSettings',
      useChatAppearance: () => ({ backgroundUrl: null, overlayOpacity: .56, mode: 'default' }) };
    if (specifier === '@/lib/chat-events') return loadTs(path.join(root, 'lib/chat-events.ts'));
    if (specifier === '@/lib/chat-model-options') return loadTs(path.join(root, 'lib/chat-model-options.ts'));
    if (specifier === '@/lib/conversation-recovery') {
      const recovery = loadTs(path.join(root, 'lib/conversation-recovery.ts'));
      return { ...recovery, startConversationPolling: (refresh, interval) => recovery.startConversationPolling(refresh, pollingMs ?? interval) };
    }
    if (specifier === '@/lib/conversation-display') return loadTs(path.join(root, 'lib/conversation-display.ts'));
    if (specifier === '@/lib/custom-character-profile') return loadTs(path.join(root, 'lib/custom-character-profile.ts'));
    if (specifier === '@/lib/custom-character-client') return loadTs(path.join(root, 'lib/custom-character-client.ts'));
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
  return { render, nodes, character, startRecovery: () => { render(); assert.ok(recoveryEffect); return recoveryEffect(); } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const snapshot = (overrides = {}) => ({ conversation: { id: 'c1' }, conversationVersion: 1, pending: false,
  messages: [{ id: 'a1', role: 'assistant', content: 'Welcome to the museum.', createdAt: 1 }], ...overrides });
async function enter(h) {
  const card = h.nodes(h.render()).find(n => n.props?.onClick && n.props?.className === 'featured-card');
  assert.ok(card, 'character card exists'); card.props.onClick(); await tick();
  const profile = h.nodes(h.render()).find(n => n.type === 'CharacterIntroduction');
  assert.ok(profile, 'card first opens the introduction'); profile.props.onStart(); await tick();
}
function returnToDiscover(h) {
  h.nodes(h.render()).find(n => n.props?.['aria-label'] === '返回角色简介').props.onClick();
  h.nodes(h.render()).find(n => n.type === 'CharacterIntroduction').props.onBack();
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

test('all public cards open an introduction without conversation reads, model calls or login redirects', async t => {
  const previousWindow = globalThis.window, locations = [], calls = [];
  globalThis.window = { location: { assign: url => locations.push(url) } };
  t.after(() => { globalThis.window = previousWindow; });
  t.mock.method(globalThis, 'fetch', async url => { calls.push(url); return Response.json(snapshot()); });
  const base = harness().character;
  const characters = [base, { ...base, id: 'second', name: 'Second', introduction: { age: 25, identity: 'Photographer', scene: 'At the studio' } }];
  for (const authState of ['guest', 'email']) {
    const h = harness({ authState, characters });
    for (const character of characters) {
      h.nodes(h.render()).find(n => n.props?.['aria-label'] === `查看${character.name}的角色简介`).props.onClick();
      await tick();
      const profile = h.nodes(h.render()).find(n => n.type === 'CharacterIntroduction');
      assert.equal(profile.props.character.id, character.id);
      assert.equal(profile.props.hasConversation, false);
      assert.equal(profile.props.authenticated, authState === 'email');
      assert.equal(input(h), undefined);
      assert.equal(calls.length, 0); assert.equal(locations.length, 0);
      profile.props.onBack();
    }
  }
});

test('profile CTA gates guests and loads only the selected conversation for members; appearance opens without requests', async t => {
  const previousWindow = globalThis.window, locations = [], calls = [];
  globalThis.window = { location: { assign: url => locations.push(url) } };
  t.after(() => { globalThis.window = previousWindow; });
  t.mock.method(globalThis, 'fetch', async url => { calls.push(url); return Response.json(snapshot()); });
  const guest = harness({ authState: 'guest' }); await enter(guest);
  assert.deepEqual(locations, ['/login']); assert.equal(calls.length, 0);
  const h = harness(); await enter(h);
  assert.deepEqual(calls, ['/api/conversations/latest?characterId=guide']);
  h.nodes(h.render()).find(n => n.props?.['aria-label'] === '聊天外观设置').props.onClick();
  const settings = h.nodes(h.render()).find(n => n.type === 'ChatAppearanceSettings');
  assert.equal(settings.props.open, true); settings.props.onOpenChange(false);
  h.nodes(h.render()).find(n => n.props?.['aria-label'] === '返回角色简介').props.onClick();
  assert.equal(h.nodes(h.render()).find(n => n.type === 'CharacterIntroduction').props.hasConversation, true);
  assert.equal(calls.length, 1);
});

test('custom entry replaces Recent, opens a blank editor, and saved private role works from discover and inbox', async (t) => {
  const previousWindow = globalThis.window;
  globalThis.window = {}; t.after(() => { globalThis.window = previousWindow; });
  const calls = [];
  const card = { id: 'custom:synthetic', name: '向导', systemPrompt: 'Synthetic private card', version: 0, updatedAt: 1 };
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url === '/api/characters/custom') return Response.json({ character: null });
    if (url === '/api/conversations') return Response.json({ conversations: [{ characterId: card.id, characterName: card.name,
      conversationId: 'c1', lastMessage: '欢迎参观', lastMessageAt: 200, lastMessageRole: 'assistant', available: true, pending: false }] });
    return Response.json(snapshot());
  });
  const h = harness();
  assert.ok(!h.nodes(h.render()).some(n => n.props?.label === '最近'));
  h.nodes(h.render()).find(n => n.type === 'button' && n.props?.['aria-label'] === '自定义角色').props.onClick(); await tick();
  const editor = h.nodes(h.render()).find(n => n.type === 'CustomCharacterEditor');
  assert.equal(editor.props.status, 'ready'); assert.equal(editor.props.character, null);
  editor.props.onSaved(card); await tick();
  assert.equal(calls.some(url => url.startsWith('/api/conversations/latest')), false);
  h.nodes(h.render()).find(n => n.type === 'CharacterIntroduction').props.onStart(); await tick();
  assert.ok(calls.includes('/api/conversations/latest?characterId=custom%3Asynthetic'));
  assert.ok(input(h)); assert.ok(textContent(h.render()).includes(card.name));
  returnToDiscover(h);
  assert.ok(textContent(h.render()).includes('你的专属角色 · 仅自己可见'));
  openInbox(h); await refreshInbox(h);
  const inboxRole = h.nodes(h.render()).find(n => n.props?.['aria-label'] === `继续与${card.name}的对话`);
  assert.equal(inboxRole.props.disabled, false); inboxRole.props.onClick(); await tick();
  assert.ok(input(h));
  assert.equal(calls.some(url => url === '/api/chat'), false);
});

test('guest custom entry requests login without fetching or saving private cards', async (t) => {
  const previousWindow = globalThis.window, locations = [];
  globalThis.window = { location: { assign: url => locations.push(url) } };
  t.after(() => { globalThis.window = previousWindow; });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('guest must not call private APIs'); });
  const h = harness({ authState: 'guest' });
  h.nodes(h.render()).find(n => n.type === 'button' && n.props?.['aria-label'] === '自定义角色').props.onClick();
  assert.deepEqual(locations, ['/login']);
  assert.ok(!h.nodes(h.render()).some(n => n.type === 'CustomCharacterEditor'));
});

const branchHistory = () => snapshot({ conversation: { id: 'c1', activeBranchId: '' }, conversationVersion: 3,
  branches: [{ id: '', action: 'original', createdAt: 0 }],
  messages: [['a0','assistant','Opening'],['u1','user','Original question'],['a1','assistant','Original answer'],
    ['u2','user','Later question'],['a2','assistant','Later answer']].map(([id,role,content])=>({id,role,content,createdAt:1})) });
const streamReply = (request, text='Edited answer') => new Response(
  'data: '+JSON.stringify({type:'meta',conversationId:'c1',conversationVersion:4,messageId:'new-answer',balance:3000,messageCost:1000})+'\n\n'+
  'data: '+JSON.stringify({type:'delta',text})+'\n\n'+
  'data: '+JSON.stringify({type:'done'})+'\n\n', {headers:{'Content-Type':'text/event-stream'}});

function modelRadio(h, value, scope = 'composer') {
  return h.nodes(h.render()).find(n => n.type === 'input' && n.props.name === `chat-model-${scope}` && n.props.value === value);
}

test('model picker uses public labels, defaults to model one, and applies changes to each new request', async t => {
  const previousWindow = globalThis.window; globalThis.window = {}; t.after(() => { globalThis.window = previousWindow; });
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/chat') { const body = JSON.parse(init.body); posts.push(body); return streamReply(body, 'Museum answer'); }
    return Response.json(snapshot({ conversationVersion: 4 }));
  });
  const h = harness(); await enter(h);
  assert.equal(modelRadio(h, 'model-1').props.checked, true);
  assert.equal(modelRadio(h, 'model-2').props.checked, false);
  assert.ok(textContent(h.render()).includes('模型二（旧模型）'));
  assert.doesNotMatch(textContent(h.render()), /deepseek|v4|flash|pro\b/i);
  for (const option of ['model-1', 'model-2', 'model-1']) {
    modelRadio(h, option).props.onChange();
    input(h).props.onChange({ target: { value: 'Tell me about the museum.' } });
    h.nodes(h.render()).find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
    await tick(); await tick();
    assert.equal(posts.at(-1).modelOption, option);
    assert.equal(posts.at(-1).mode, 'chat');
    assert.equal(modelRadio(h, option).props.checked, true);
  }
  assert.equal(posts.length, 3);
});

test('opening generation uses the selected model and in-flight controls cannot change the request', async t => {
  const previousWindow = globalThis.window; globalThis.window = {}; t.after(() => { globalThis.window = previousWindow; });
  let current = snapshot({ messages: [] }), finish;
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/chat') { posts.push(JSON.parse(init.body)); return new Promise(resolve => { finish = resolve; }); }
    return Response.json(current);
  });
  const h = harness(); await enter(h);
  modelRadio(h, 'model-2').props.onChange();
  const staleModelOne = modelRadio(h, 'model-1');
  h.nodes(h.render()).find(n => n.props?.children === '开始对话').props.onClick();
  staleModelOne.props.onChange();
  assert.equal(posts.length, 1); assert.equal(posts[0].mode, 'start'); assert.equal(posts[0].content, '');
  assert.equal(posts[0].modelOption, 'model-2');
  assert.equal(modelRadio(h, 'model-1').props.disabled, true);
  assert.equal(modelRadio(h, 'model-2').props.disabled, true);
  assert.equal(modelRadio(h, 'model-2').props.checked, true);
  current = snapshot({ conversationVersion: 4 }); finish(streamReply(posts[0])); await tick(); await tick();
  assert.equal(modelRadio(h, 'model-2').props.disabled, false);
  assert.equal(modelRadio(h, 'model-2').props.checked, true);
});

test('model choice is retained per character within the page and locked for pending conversations', async t => {
  const previousWindow = globalThis.window; globalThis.window = {}; t.after(() => { globalThis.window = previousWindow; });
  t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot()));
  const base = harness().character, second = { ...base, id: 'curator', name: 'Curator' };
  const h = harness({ characters: [base, second] }); await enter(h);
  modelRadio(h, 'model-2').props.onChange(); returnToDiscover(h);
  h.nodes(h.render()).find(n => n.props?.['aria-label'] === '查看Curator的角色简介').props.onClick();
  h.nodes(h.render()).find(n => n.type === 'CharacterIntroduction').props.onStart(); await tick();
  assert.equal(modelRadio(h, 'model-1').props.checked, true); returnToDiscover(h); await enter(h);
  assert.equal(modelRadio(h, 'model-2').props.checked, true);
  t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot({ pending: true })));
  const pending = harness(); await enter(pending);
  assert.equal(modelRadio(pending, 'model-1').props.disabled, true);
  assert.equal(modelRadio(pending, 'model-2').props.disabled, true);
  modelRadio(pending, 'model-2').props.onChange();
  assert.equal(modelRadio(pending, 'model-1').props.checked, true);
});

test('edit confirmation sends one revision request, trims optimistic old continuation and allows free version switching', async t => {
  const previousWindow=globalThis.window; globalThis.window={}; t.after(()=>{globalThis.window=previousWindow;});
  let current=branchHistory(), finish; const posts=[],switches=[];
  t.mock.method(globalThis,'fetch',async(url,init)=> {
    if(url==='/api/chat') { posts.push(JSON.parse(init.body)); return new Promise(resolve=>{finish=resolve;}); }
    if(url==='/api/conversations/branch') { switches.push(JSON.parse(init.body)); current={...branchHistory(),conversationVersion:5}; return Response.json({ok:true}); }
    return Response.json(current);
  });
  const h=harness(); await enter(h);
  input(h).props.onChange({target:{value:'Unsent normal draft'}});
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑这条消息').props.onClick();
  const field=h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑消息内容');
  assert.equal(field.props.value,'Original question'); field.props.onChange({target:{value:'Edited question'}});
  assert.ok(textContent(h.render()).includes('切换已有版本免费'));
  modelRadio(h, 'model-2', 'revision').props.onChange();
  assert.equal(modelRadio(h, 'model-2', 'composer').props.checked, true);
  const confirm=h.nodes(h.render()).find(n=>n.props?.children==='确认生成');
  confirm.props.onClick(); confirm.props.onClick();
  assert.equal(posts.length,1); assert.equal(posts[0].mode,'edit'); assert.equal(posts[0].targetMessageId,'u1');
  assert.equal(posts[0].conversationVersion,3); assert.equal(posts[0].content,'Edited question');
  assert.equal(posts[0].modelOption, 'model-2');
  assert.equal(textContent(h.render()).includes('Later answer'),false);
  current={...branchHistory(),conversation:{id:'c1',activeBranchId:posts[0].messageId},conversationVersion:4,
    branches:[...branchHistory().branches,{id:posts[0].messageId,action:'edit',createdAt:2}],
    messages:[branchHistory().messages[0],{id:posts[0].messageId,role:'user',content:'Edited question',createdAt:2},
      {id:'new-answer',role:'assistant',content:'Edited answer',createdAt:2}]};
  finish(streamReply(posts[0])); await tick(); await tick();
  assert.ok(textContent(h.render()).includes('Edited answer')); assert.equal(input(h).props.value,'Unsent normal draft');
  const picker=h.nodes(h.render()).find(n=>n.type==='Select' && n.props?.onValueChange);
  assert.equal(picker.props.value,posts[0].messageId); picker.props.onValueChange('original'); await tick(); await tick();
  assert.equal(switches.length,1); assert.equal(switches[0].branchId,''); assert.equal(switches[0].conversationVersion,4);
  assert.ok(textContent(h.render()).includes('Later answer')); assert.equal(posts.length,1);
});

test('opening regeneration sends a target without adding a fake user prompt, and pending replies disable revisions', async t => {
  const previousWindow=globalThis.window; globalThis.window={}; t.after(()=>{globalThis.window=previousWindow;});
  let current=branchHistory(); const posts=[];
  t.mock.method(globalThis,'fetch',async(url,init)=> {
    if(url==='/api/chat') { const body=JSON.parse(init.body); posts.push(body); current={...branchHistory(),conversationVersion:4,messages:[{id:'new-answer',role:'assistant',content:'New opening',createdAt:2}]}; return streamReply(body,'New opening'); }
    return Response.json(current);
  });
  const h=harness(); await enter(h);
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='重新生成这条回复').props.onClick();
  assert.equal(h.nodes(h.render()).some(n=>n.props?.['aria-label']==='编辑消息内容'),false);
  modelRadio(h, 'model-2', 'revision').props.onChange();
  h.nodes(h.render()).find(n=>n.props?.children==='确认生成').props.onClick(); await tick(); await tick();
  assert.equal(posts.length,1); assert.equal(posts[0].mode,'regenerate'); assert.equal(posts[0].targetMessageId,'a0'); assert.equal(posts[0].content,'');
  assert.equal(posts[0].modelOption, 'model-2');
  assert.ok(textContent(h.render()).includes('New opening')); assert.equal(textContent(h.render()).includes('Later answer'),false);
  current={...branchHistory(),pending:true}; const pending=harness(); await enter(pending);
  for (const action of pending.nodes(pending.render()).filter(n=>['编辑这条消息','重新生成这条回复'].includes(n.props?.['aria-label']))) assert.equal(action.props.disabled,true);
});

test('failed edit restores the original conversation and keeps the edited draft for a deliberate retry', async t => {
  const previousWindow=globalThis.window; globalThis.window={}; t.after(()=>{globalThis.window=previousWindow;});
  let current=branchHistory(),posts=0;
  t.mock.method(globalThis,'fetch',async(url)=> {
    if(url==='/api/quota') return Response.json({balance:4000,messageCost:1000,status:'active'});
    if(url==='/api/chat') { posts++; current={...current,conversationVersion:4}; return Response.json({error:'Synthetic failure; credits returned',balance:4000},{status:503}); }
    return Response.json(current);
  });
  const h=harness(); await enter(h);
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑这条消息').props.onClick();
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑消息内容').props.onChange({target:{value:'Keep my edited draft'}});
  h.nodes(h.render()).find(n=>n.props?.children==='确认生成').props.onClick(); await tick(); await tick();
  assert.ok(textContent(h.render()).includes('Later answer')); assert.equal(input(h).props.value,''); assert.equal(posts,1);
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑这条消息').props.onClick();
  assert.equal(h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑消息内容').props.value,'Keep my edited draft');
});

test('interrupted revisions never append uncommitted partial text to the original branch', async t => {
  const previousWindow=globalThis.window; globalThis.window={}; t.after(()=>{globalThis.window=previousWindow;});
  let current=branchHistory();
  t.mock.method(globalThis,'fetch',async(url)=> {
    if(url==='/api/quota') return Response.json({balance:3000,messageCost:1000,status:'active'});
    if(url==='/api/chat/cancel') return Response.json({error:'Temporary recovery failure'},{status:503});
    if(url==='/api/chat') {
      current={...current,pending:true,conversationVersion:4};
      return new Response('data: {"type":"meta","conversationId":"c1","conversationVersion":4,"messageId":"new-answer","balance":3000,"messageCost":1000}\n\ndata: {"type":"delta","text":"Uncommitted revision fragment"}\n\n');
    }
    return Response.json(current);
  });
  const h=harness(); await enter(h);
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑这条消息').props.onClick();
  h.nodes(h.render()).find(n=>n.props?.['aria-label']==='编辑消息内容').props.onChange({target:{value:'Changed question'}});
  h.nodes(h.render()).find(n=>n.props?.children==='确认生成').props.onClick(); await tick(); await tick();
  assert.ok(textContent(h.render()).includes('Later answer'));
  assert.equal(textContent(h.render()).includes('Uncommitted revision fragment'),false);
  assert.equal(textContent(h.render()).includes('Changed question'),false);
  assert.equal(input(h).props.disabled,true);
  assert.ok(textContent(h.render()).includes('回复连接已中断'));
});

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
    assert.ok(!h.nodes(h.render()).some(n => n.props?.label === '最近'));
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
    returnToDiscover(h);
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

test('a killed streaming request is automatically settled and unlocked without a new model request', { timeout: 3000 }, async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  let controller, sent, posts = 0, cancellations = 0, pending = false, settled = false, stop;
  globalThis.window = {};
  globalThis.fetch = async (url, init) => {
    if (url === '/api/chat') {
      posts++; sent = JSON.parse(init.body); pending = true;
      return new Response(new ReadableStream({ start(c) { controller = c; } }));
    }
    if (url === '/api/chat/cancel') {
      assert.deepEqual(JSON.parse(init.body), { characterId: 'guide', messageId: sent.messageId });
      assert.equal(init.credentials, 'include');
      if (++cancellations === 1) return Response.json({ error: 'temporary' }, { status: 503 });
      pending = false; settled = true;
      return Response.json({ status: 'failed', refunded: true, balance: 6000 });
    }
    if (typeof url === 'string' && url.startsWith('/api/conversations/latest')) return Response.json(snapshot({ pending }));
    return Response.json({ balance: 6000, status: 'active', messageCost: 1000 });
  };
  try {
    const h = harness({ pollingMs: 5 }); await enter(h);
    input(h).props.onChange({ target: { value: 'Explain the painting.' } });
    h.nodes(h.render()).find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); await tick();
    const encode = event => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
    controller.enqueue(encode({ type: 'meta', conversationId: 'c1', conversationVersion: 2, messageId: 'a2', balance: 5000, messageCost: 1000 }));
    controller.enqueue(encode({ type: 'delta', text: 'A partially delivered answer' }));
    controller.close(); await tick(); await tick();
    assert.ok(textContent(h.render()).includes('A partially delivered answer'), 'pending snapshot preserves partial text');
    assert.ok(textContent(h.render()).includes('回复连接已中断'), 'reconciliation does not hide the interruption');
    assert.equal(input(h).props.disabled, true);
    stop = h.startRecovery();
    for (let i = 0; i < 50 && !settled; i++) await new Promise(resolve => setTimeout(resolve, 5));
    await tick();
    assert.equal(settled, true, 'actual recovery polling retries without manual refresh or a new send');
    assert.equal(cancellations, 2); assert.equal(posts, 1);
    assert.equal(input(h).props.disabled, false);
    assert.equal(input(h).props.value, 'Explain the painting.');
    assert.ok(textContent(h.render()).includes('额度已退回'));
  } finally { stop?.(); globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});

test('lost done event recovers the saved answer instead of restoring a duplicate draft', async () => {
  const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
  let controller, sent, complete = false, posts = 0;
  globalThis.window = {};
  globalThis.fetch = async (url, init) => {
    if (url === '/api/chat') {
      posts++; sent = JSON.parse(init.body);
      return new Response(new ReadableStream({ start(c) { controller = c; } }));
    }
    if (url === '/api/chat/cancel') {
      complete = true;
      return Response.json({ status: 'complete', refunded: false, balance: 5000 });
    }
    if (typeof url === 'string' && url.startsWith('/api/conversations/latest')) return Response.json(snapshot(complete ? {
      conversationVersion: 2, messages: [...snapshot().messages,
        { id: sent.messageId, role: 'user', content: sent.content, createdAt: 2 },
        { id: 'a2', role: 'assistant', content: 'A complete answer.', createdAt: 3 }],
    } : {}));
    return Response.json({ balance: 5000, status: 'active', messageCost: 1000 });
  };
  try {
    const h = harness(); await enter(h);
    input(h).props.onChange({ target: { value: 'Explain this map.' } });
    h.nodes(h.render()).find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }); await tick();
    controller.enqueue(new TextEncoder().encode('data: {"type":"meta","conversationId":"c1","conversationVersion":2,"messageId":"a2","balance":5000,"messageCost":1000}\n\ndata: {"type":"delta","text":"A complete answer."}\n\n'));
    controller.close(); await tick(); await tick();
    assert.equal(input(h).props.disabled, false); assert.equal(input(h).props.value, '');
    assert.ok(textContent(h.render()).includes('回复已保存'));
    assert.equal(h.nodes(h.render()).filter(n => n.props?.children === 'A complete answer.').length, 1);
    assert.equal(posts, 1);
  } finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; }
});
