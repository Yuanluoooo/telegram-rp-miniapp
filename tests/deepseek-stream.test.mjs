import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';
import { sdkReply, frame, responseFromChunks } from './helpers/deepseek-reference.mjs';

process.env.TZ = 'UTC';
const adapter = loadTs(path.join(root, 'lib/deepseek-stream.ts'));
const { buildChatboxMessages } = loadTs(path.join(root, 'lib/chatbox-request.ts'));
const encoder = new TextEncoder();
const now = Date.UTC(2026, 8, 9, 12);
const prompt = 'Explain museum exhibits. Use Guide:「dialogue」 for speech.';
const character = { id: 'museum', name: 'Guide', systemPrompt: '  Museum guide.\r\n地图 🗺️\n', greeting: 'Welcome.\nPlease come in.' };
const config = { modelApiKey: 'synthetic-only', modelBaseUrl: 'https://provider.test/', modelName: 'deepseek-v4-pro' };
const { generateCharacterReply } = loadTs(path.join(root, 'lib/model.ts'), {
  '@/lib/database': { getRuntimeConfig: () => config },
  '@/lib/system-prompt': { GLOBAL_SYSTEM_PROMPT: prompt },
});
const makeMessages = (history = [], options = {}) => buildChatboxMessages({
  systemPrompt: prompt, characterCard: character.systemPrompt, greeting: character.greeting,
  history, userMessage: 'Describe the map.', model: config.modelName, ...options,
});
const complete = frame({ reasoning_content: 'Read the map. ', content: 'Guide:「地图 🗺️」\n' })
  + frame({ content: '  The coast.  ' }) + frame({}, 'stop') + 'data: [DONE]\n\n';

test('production request body, URL, method, headers and events match the installed SDK exactly', async () => {
  const nativeFetch = globalThis.fetch;
  const nativeNow = Date.now;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, method: init.method, body: init.body,
      headers: Object.fromEntries(new Headers(init.headers)) };
    return responseFromChunks([encoder.encode(complete)]);
  };
  Date.now = () => now;
  const saved = [
    { role: 'user', content: 'Saved old card.\n', kind: 'character_card', createdAt: now / 1000 - 3600 },
    { role: 'assistant', content: 'A', reasoning: 'R1', createdAt: now / 1000 - 3599 },
    { role: 'assistant', content: 'B', reasoning: 'R2', createdAt: now / 1000 - 3598 },
  ];
  const scenarios = [
    { history: [], options: { isOpening: true, utcOffsetMinutes: 480 } },
    { history: [], options: {} },
    { history: saved, options: { utcOffsetMinutes: -330 } },
    { history: [{ role: 'user', content: 'Boundary', createdAt: now / 1000 - 1800 }], options: {} },
    { history: Array.from({ length: 120 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user',
      content: ` full turn ${i}\n`, reasoning: i % 2 ? `reason ${i}` : undefined,
      createdAt: now / 1000 - 120 + i })), options: {} },
  ];
  try {
    for (const model of ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-chat']) {
      config.modelName = model;
      for (const base of ['https://provider.test/', 'https://provider.test/v1//']) {
        config.modelBaseUrl = base;
        for (const { history, options } of scenarios) {
          const oldEvents = []; const newEvents = [];
          const expected = await sdkReply(config, makeMessages(history, options), { onEvent: (event) => oldEvents.push(event) });
          const oldRequest = captured;
          const actual = await generateCharacterReply(character, history, 'Describe the map.', {
            ...options, onEvent: (event) => newEvents.push(event),
          });
          assert.deepEqual(captured, oldRequest, `${model}: entire request must remain identical`);
          assert.deepEqual(actual, expected);
          assert.deepEqual(newEvents, oldEvents);
        }
      }
    }
    // Exercise string/empty/multipart inputs independently of Chatbox sequencing.
    const messages = [{ role: 'system', content: '  S\n' }, { role: 'user', content: 'Q' },
      { role: 'assistant', content: [{ type: 'reasoning', text: '' }, { type: 'text', text: '' }, { type: 'text', text: ' A ' }] }];
    await sdkReply(config, messages);
    assert.deepEqual(JSON.parse(captured.body).messages, JSON.parse(JSON.stringify(adapter.serializeDeepSeekMessages(messages, config.modelName))));
    assert.equal(JSON.parse(captured.body).messages[2].reasoning_content, '');
  } finally { globalThis.fetch = nativeFetch; Date.now = nativeNow; config.modelName = 'deepseek-v4-pro'; config.modelBaseUrl = 'https://provider.test/'; }
});

test('SSE parsing preserves unicode, reasoning order, whitespace, mixed line endings and usage-only tails', async () => {
  const nativeFetch = globalThis.fetch;
  const multiline = 'data: {"choices":[\r\ndata: {"index":7,"delta":{"reasoning_content":"想一想","content":"开头 🗺️"},"finish_reason":null}]}\r\n\r\n';
  const stream = '\uFEFF: comment\r\nid: ignored\r\n\r\n' + multiline
    + frame({ content: '\n 后续 ' }, null, '\r') + frame({}, 'length', '\r\n')
    + 'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}\n\n'
    + 'data: [DONE]\n\n';
  const bytes = encoder.encode(stream);
  try {
    for (const size of [1, 2, 3, 7, 64, bytes.length]) {
      const chunks = [];
      for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.slice(i, i + size));
      globalThis.fetch = async () => responseFromChunks(chunks);
      const events = [];
      const actual = await generateCharacterReply(character, [], 'Describe the map.', { onEvent: (event) => events.push(event) });
      const referenceEvents = [];
      const expected = await sdkReply(config, makeMessages(), { onEvent: (event) => referenceEvents.push(event) });
      assert.deepEqual(actual, expected, `chunk size ${size}`);
      assert.deepEqual(events, referenceEvents);
      assert.equal(actual.content, '开头 🗺️\n 后续 ');
      assert.equal(actual.reasoning, '想一想');
    }
  } finally { globalThis.fetch = nativeFetch; }
});

test('finish semantics: EOF after stop/length succeeds without DONE; incomplete/invalid streams fail', async () => {
  const cases = [
    [frame({ content: 'answer' }) + frame({}, 'stop'), true],
    [frame({ content: 'answer' }) + frame({}, 'length'), true],
    [frame({ content: 'answer' }) + 'data: [DONE]\n\n', false],
    [frame({ content: 'answer' }) + frame({}, 'stop').trimEnd(), false],
    [frame({ content: 'answer' }) + frame({}, 'stop') + frame({}, 'content_filter'), false],
    [frame({ content: 'answer' }) + frame({}, 'tool_calls'), false],
    [frame({ content: 'answer' }) + 'data: {broken}\n\n', false],
    [frame({ content: 'answer' }) + 'data: {"error":{"message":"private provider body","type":"failed"}}\n\n', false],
    [frame({ content: 'answer' }) + frame({ content: 123 }) + frame({}, 'stop'), false],
    [frame({ content: 'answer' }) + frame({ role: 'user' }, 'stop'), false],
    [frame({ content: 'answer' }) + frame({}, 'stop') + 'data: {"choices":[[]]}\n\n', false],
    [frame({ content: 'answer' }) + frame({}, 'stop') + 'data: {"choices":[{},false]}\n\n', false],
    [frame({ content: 'answer' }) + frame({}, 'stop') + 'data: {"choices":[],"usage":{"total_tokens":"bad"}}\n\n', false],
    ['data: {}\n\n', false],
  ];
  for (const [stream, succeeds] of cases) {
    const run = () => adapter.consumeDeepSeekStream(responseFromChunks([encoder.encode(stream)]).body, () => {});
    if (succeeds) await run(); else await assert.rejects(run);
  }
});

test('an empty answer, HTTP error or late transport failure never returns a completed reply', async () => {
  const nativeFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => responseFromChunks([encoder.encode(frame({ content: '  ' }) + frame({}, 'stop'))]);
    await assert.rejects(() => generateCharacterReply(character, [], 'Q'), /empty response/);
    globalThis.fetch = async () => new Response('private body', { status: 429 });
    await assert.rejects(() => generateCharacterReply(character, [], 'Q'), /^Error: Model provider request failed \(HTTP 429\)$/);
    const received = [];
    globalThis.fetch = async () => {
      let first = true;
      return new Response(new ReadableStream({ pull(controller) {
        if (first) { first = false; controller.enqueue(encoder.encode(complete)); }
        else controller.error(new Error('late disconnect'));
      } }));
    };
    await assert.rejects(() => generateCharacterReply(character, [], 'Q', { onEvent: (event) => received.push(event) }), /late disconnect/);
    assert.ok(received.some((event) => event.type === 'delta'));
  } finally { globalThis.fetch = nativeFetch; }
});

test('abort cancels an idle upstream promptly, including one whose cancel hook hangs', { timeout: 1000 }, async () => {
  const abort = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}); } });
  const read = adapter.consumeDeepSeekStream(body, () => {}, abort.signal);
  abort.abort(new Error('cancel requested'));
  await assert.rejects(read, /cancel requested/);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('parser failure cancels unread upstream and releases its lock', async () => {
  let cancelled = false;
  const body = new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('data: broken\n\n')); },
    cancel() { cancelled = true; } });
  await assert.rejects(() => adapter.consumeDeepSeekStream(body, () => {}), /malformed/);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('native provider failure after text uses the existing refund path and never saves partial content', async () => {
  const { createLiveChatStream } = loadTs(path.join(root, 'lib/live-chat-stream.ts'));
  const { readChatEvents } = loadTs(path.join(root, 'lib/chat-events.ts'));
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async () => responseFromChunks([encoder.encode(frame({ content: 'partial' }) + 'data: malformed\n\n')]);
  let refunds = 0;
  try {
    const live = createLiveChatStream({
      meta: { type: 'meta', conversationId: 'museum', conversationVersion: 1, messageId: 'turn', balance: 3000, messageCost: 1000 },
      generate: (onEvent, signal, onProgress) => generateCharacterReply(character, [], 'Q', { onEvent, signal, onProgress }),
      save: async () => assert.fail('partial reply cannot save'),
      refund: async () => { refunds++; return 4000; },
    });
    const events = [];
    for await (const event of readChatEvents(live.stream)) events.push(event);
    await live.completion;
    assert.ok(events.some((event) => event.type === 'delta' && event.text === 'partial'));
    assert.equal(events.at(-1).type, 'error');
    assert.equal(events.at(-1).refunded, true);
    assert.equal(refunds, 1);
    assert.equal(events.some((event) => event.type === 'done'), false);
  } finally { globalThis.fetch = nativeFetch; }
});
