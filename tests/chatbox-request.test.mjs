import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Workers run in UTC; make the fixture independent of the developer device.
process.env.TZ = 'UTC';

function evaluate(source, resolveImport) {
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  compileFunction(output, ['require', 'module', 'exports'])(resolveImport, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}

function loadTs(filename, stubs = {}) {
  return evaluate(readFileSync(filename, 'utf8'), (specifier) => {
    if (Object.hasOwn(stubs, specifier)) return stubs[specifier];
    if (specifier.startsWith('.')) {
      return loadTs(path.resolve(path.dirname(filename), `${specifier}.ts`), stubs);
    }
    if (specifier.startsWith('@/')) {
      return loadTs(path.join(root, `${specifier.slice(2)}.ts`), stubs);
    }
    return require(specifier);
  });
}

const { buildChatboxMessages } = loadTs(path.join(root, 'lib/chatbox-request.ts'));
const { sequenceMessages } = loadTs(path.join(root, 'lib/chatbox/message.ts'));
const now = Date.UTC(2026, 8, 9, 12, 0, 0);
const fixture = {
  systemPrompt: 'Act as a museum guide. Explain the exhibits clearly.',
  characterCard: '  Name: Guide\r\nRole: Museum guide.\n',
  greeting: 'Welcome to the museum.\nWhich exhibit interests you?',
  model: 'deepseek-v4-flash',
  history: [],
  userMessage: 'Tell me about the first exhibit.',
  now,
};
const messageText = (message) => typeof message.content === 'string'
  ? message.content
  : message.content.map((part) => part.text).join('');

test('legacy history replays the raw card as user and the displayed greeting as assistant', () => {
  const messages = buildChatboxMessages(fixture);
  assert.deepEqual(messages.map((message) => message.role), ['system', 'user', 'assistant', 'user']);
  assert.ok(messages[0].content.startsWith(`${fixture.systemPrompt}\n\nAdditional info`));
  assert.match(messages[0].content, /Current model: deepseek-v4-flash/);
  assert.equal(messageText(messages[1]), fixture.characterCard);
  assert.equal(messageText(messages[2]), fixture.greeting);
  assert.equal(messageText(messages[3]), fixture.userMessage);
});

test('full completed history survives and current input is sent once', () => {
  const history = Array.from({ length: 120 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `museum turn ${index}`,
    createdAt: now / 1000 + index,
  }));
  const copy = structuredClone(history);
  const messages = buildChatboxMessages({ ...fixture, history, now: now + 120_000 });
  assert.equal(messages.length, 124);
  assert.deepEqual(history, copy);
  assert.equal(messageText(messages.at(-1)), fixture.userMessage);
  for (let index = 0; index < history.length; index++) {
    assert.ok(messageText(messages[index + 3]).includes(history[index].content));
  }
});

test('system prefix stays stable and a long gap appends runtime metadata only to the user turn', () => {
  const first = buildChatboxMessages(fixture);
  const history = [
    { role: 'user', content: fixture.userMessage, createdAt: now / 1000 },
    { role: 'assistant', content: 'The first exhibit is a map.', createdAt: now / 1000 + 10 },
  ];
  const later = buildChatboxMessages({ ...fixture, history, now: now + 3_600_000 });
  assert.equal(first[0].content, later[0].content);
  assert.match(messageText(later.at(-1)), /<system-reminder>\nCurrent date and time:/);
  assert.equal(history.length, 2);
});

test('actual production model function emits the expected DeepSeek request using a mocked provider', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    assert.equal(requestUrl, 'https://provider.test/chat/completions');
    captured = JSON.parse(init.body);
    const data = [
      { id: 'fixture', object: 'chat.completion.chunk', created: now / 1000,
        model: fixture.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'The map shows the old city.' }, finish_reason: null }] },
      { id: 'fixture', object: 'chat.completion.chunk', created: now / 1000,
        model: fixture.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ];
    return new Response(data.map((item) => `data: ${JSON.stringify(item)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    const { generateCharacterReply } = loadTs(path.join(root, 'lib/model.ts'), {
      '@/lib/database': { getRuntimeConfig: () => ({
        modelApiKey: 'test-only', modelBaseUrl: 'https://provider.test', modelName: fixture.model,
      }) },
      '@/lib/system-prompt': { GLOBAL_SYSTEM_PROMPT: fixture.systemPrompt },
    });
    const reply = await generateCharacterReply({
      id: 'museum-guide', name: 'Guide', systemPrompt: 'An experienced museum guide.', greeting: fixture.greeting,
    }, [], fixture.userMessage);
    assert.equal(reply.content, 'The map shows the old city.');
    assert.deepEqual(captured.messages.map((message) => message.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(messageText(captured.messages[1]), 'An experienced museum guide.');
    assert.equal(messageText(captured.messages[2]), fixture.greeting);
    assert.equal(messageText(captured.messages[3]), fixture.userMessage);
    assert.ok(captured.messages[0].content.startsWith(fixture.systemPrompt + '\n\nAdditional info'));
    assert.equal(captured.messages[0].content.includes('An experienced museum guide.'), false);
    assert.equal(captured.model, fixture.model);
    assert.equal(captured.stream, true);
    for (const key of ['temperature', 'top_p', 'max_tokens', 'thinking', 'reasoning_effort']) {
      assert.equal(Object.hasOwn(captured, key), false, `${key} must use the provider default`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

const upstreamRoot = process.env.CHATBOX_SOURCE_DIR;
test('differential comparison with the pinned upstream sequencing and prompt injection code', {
  skip: !upstreamRoot && 'Set CHATBOX_SOURCE_DIR to the pinned Chatbox checkout for upstream comparison',
}, () => {
  function upstreamFunctions(relativePath, names) {
    const source = readFileSync(path.join(upstreamRoot, relativePath), 'utf8');
    const ast = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true);
    return ast.statements.filter((statement) => names.includes(statement.name?.text))
      .map((statement) => statement.getFullText(ast)).join('\n');
  }
  const source = upstreamFunctions('src/shared/utils/message.ts', [
    'getMessageText', 'cloneMessage', 'isEmptyMessage', 'mergeMessages', 'hasCompletedToolCalls',
    'isEmptyForModelRequest', 'sequenceMessages', 'orderSteeredMessagesForModel',
  ]);
  const reference = evaluate(`const cloneDeep = structuredClone;\n${source}`, require);
  const makeMessage = (role, text, index) => ({ id: String(index), role, contentParts: [{ type: 'text', text }] });
  // All short role combinations exercise system merging, leading assistant
  // quotes, empty turns, consecutive roles, and the system-only fallback.
  for (let seed = 0; seed < 256; seed++) {
    let value = seed;
    const messages = Array.from({ length: 4 }, (_, index) => {
      const choice = value % 4;
      value = Math.floor(value / 4);
      return makeMessage(['system', 'user', 'assistant', 'user'][choice], choice === 3 ? '' : `line ${index}\nnext\n`, index);
    });
    const original = structuredClone(messages);
    assert.deepEqual(sequenceMessages(messages), reference.sequenceMessages(messages), `case ${seed}`);
    assert.deepEqual(messages, original, `mutation in case ${seed}`);
  }
  const reminderSource = readFileSync(path.join(upstreamRoot, 'src/shared/utils/system-reminder.ts'), 'utf8');
  const reminderReference = evaluate(reminderSource, require);
  const promptSource = upstreamFunctions('src/renderer/packages/model-calls/message-utils.ts', [
    'ModelSystemPromptMetadataOptions', 'buildModelSystemPrompt', 'injectModelSystemPrompt',
  ]);
  const promptReference = evaluate(`
    const { cloneMessage, getMessageText } = require('reference-message');
    const { formatTimestampWithZone, SYSTEM_REMINDER_PROMPT_INSTRUCTION } = require('reference-reminder');
    const dayjs = () => ({ valueOf: () => Date.now() });
    ${promptSource}
  `, (id) => id === 'reference-message' ? reference : reminderReference);
  const messages = [makeMessage('system', fixture.systemPrompt, 0),
    { ...makeMessage('user', fixture.characterCard, 1), timestamp: now },
    { ...makeMessage('assistant', fixture.greeting, 2), timestamp: now },
    { ...makeMessage('user', fixture.userMessage, 3), timestamp: now }];
  const metadata = promptReference.buildModelSystemPrompt(fixture.model, '', {
    conversationStartedAt: now, conversationStartUtcOffsetMinutes: 0,
  });
  const expected = reference.sequenceMessages(reminderReference.insertTimeGapReminders(
    promptReference.injectModelSystemPrompt(fixture.model, messages, '', 'system', metadata),
    { anchorTimestamp: now, now },
  ));
  const actual = buildChatboxMessages(fixture);
  assert.deepEqual(actual.map((message) => ({ role: message.role, text: messageText(message) })),
    expected.map((message) => ({ role: message.role, text: message.role === 'system'
      ? reference.getMessageText(message) : message.contentParts.map((part) => part.text).join('') })));
  const openingReference = reference.sequenceMessages(promptReference.injectModelSystemPrompt(
    fixture.model, messages.slice(0, 2), '', 'system', metadata));
  const opening = buildChatboxMessages({ ...fixture, isOpening: true });
  assert.deepEqual(opening.map((message) => ({ role: message.role, text: messageText(message) })),
    openingReference.map((message) => ({ role: message.role, text: reference.getMessageText(message) })));
});

test('opening request has only system and the unchanged character card; no canned opening or extra user text', () => {
  const opening = buildChatboxMessages({ ...fixture, isOpening: true });
  assert.deepEqual(opening.map((message) => message.role), ['system', 'user']);
  assert.equal(messageText(opening[1]), fixture.characterCard);
  assert.equal(JSON.stringify(opening).includes(fixture.greeting), false);
  assert.equal(JSON.stringify(opening).includes(fixture.userMessage), false);
});

test('new conversations replay the saved card and generated opening exactly once, even after card edits', () => {
  const history = [
    { role: 'user', content: fixture.characterCard, kind: 'character_card', createdAt: now / 1000 },
    { role: 'assistant', content: 'This opening was generated by the model.', createdAt: now / 1000 + 1 },
  ];
  const messages = buildChatboxMessages({ ...fixture, characterCard: 'edited card', history, now: now + 2000 });
  assert.deepEqual(messages.map((message) => message.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(messageText(messages[1]), fixture.characterCard);
  assert.equal(messageText(messages[2]), history[1].content);
  assert.equal(messageText(messages[3]), fixture.userMessage);
  assert.equal(JSON.stringify(messages).includes('edited card'), false);
});
