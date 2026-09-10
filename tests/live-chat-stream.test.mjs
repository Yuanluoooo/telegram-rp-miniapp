import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';

const { createLiveChatStream } = loadTs(path.join(root, 'lib/live-chat-stream.ts'));
const { readChatEvents } = loadTs(path.join(root, 'lib/chat-events.ts'));
const meta = { type: 'meta', conversationId: 'conversation', conversationVersion: 1, messageId: 'assistant', balance: 6000, messageCost: 1000 };
function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}
async function collect(body) {
  const events = [];
  for await (const event of readChatEvents(body)) events.push(event);
  return events;
}

test('HTTP route delivers real provider deltas before provider completion and done only after persistence', { timeout: 5000 }, async () => {
  const originalFetch = globalThis.fetch;
  let providerController;
  const connected = deferred();
  const saveGate = deferred();
  let saved;
  let saveStarted = false;
  let lifetime = Promise.resolve();
  let refunds = 0;
  const character = { id: 'museum', name: 'Guide', systemPrompt: 'A museum guide.', greeting: 'Welcome.' };
  const config = { telegramBotToken: 'test-token', modelApiKey: 'test-only', modelBaseUrl: 'https://provider.test', modelName: 'deepseek-v4-flash' };
  globalThis.fetch = async (url) => {
    assert.equal(url, 'https://provider.test/chat/completions');
    return new Response(new ReadableStream({ start(controller) {
      providerController = controller;
      connected.resolve();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const stubs = {
      '@/lib/database': { getDatabase: () => ({}), getRuntimeConfig: () => config },
      '@/lib/system-prompt': { GLOBAL_SYSTEM_PROMPT: 'Explain museum exhibits.' },
      '@/lib/telegram-auth': { resolveViewer: async () => ({ id: 'viewer' }) },
      '@/lib/characters': { loadCharacter: async () => character },
      '@/lib/chat-store': {
        readConversationSnapshot: async () => ({ conversation: null, messages: [], pending: false, conversationVersion: 0 }), listMessages: async () => [],
        saveAssistantMessage: async (reply) => { saveStarted = true; await saveGate.promise; saved = reply; },
      },
      '@/lib/credits': {
        MESSAGE_CREDIT_COST: 1000, ensureUserAccount: async () => ({ status: 'active' }),
        chargeAndSaveUserMessage: async (input) => {
          assert.equal(input.content, character.systemPrompt);
          assert.equal(input.messageKind, 'character_card');
          return { ok: true, balance: 6000 };
        },
        refundMessageCharge: async () => { refunds++; return 7000; }, touchProcessingMessage: async () => {},
      },
      'cloudflare:workers': { waitUntil: (promise) => { lifetime = promise; } },
    };
    const { POST } = loadTs(path.join(root, 'app/api/chat/route.ts'), stubs);
    const response = await POST(new Request('https://app.test/api/chat', { method: 'POST',
      body: JSON.stringify({ characterId: 'museum', mode: 'start', conversationVersion: 0, messageId: crypto.randomUUID() }),
    }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const events = readChatEvents(response.body);
    assert.equal((await events.next()).value.type, 'meta');
    await connected.promise;
    const send = (delta, finishReason = null) => providerController.enqueue(new TextEncoder().encode(
      `data: ${JSON.stringify({ id: 'fixture', model: config.modelName, created: 1,
        choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
    ));
    send({ reasoning_content: 'Compare the exhibits.' });
    assert.deepEqual((await events.next()).value, { type: 'status', phase: 'thinking' });
    send({ content: '第一段' });
    assert.deepEqual((await events.next()).value, { type: 'status', phase: 'writing' });
    assert.deepEqual((await events.next()).value, { type: 'delta', text: '第一段' });
    assert.equal(saveStarted, false, 'provider is still open when the browser receives the first delta');
    send({ content: '，第二段。' });
    assert.deepEqual((await events.next()).value, { type: 'delta', text: '，第二段。' });
    send({}, 'stop');
    providerController.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
    providerController.close();
    assert.deepEqual((await events.next()).value, { type: 'status', phase: 'saving' });
    assert.equal(saved, undefined);
    saveGate.resolve();
    assert.deepEqual((await events.next()).value, { type: 'done' });
    assert.equal((await events.next()).done, true);
    await lifetime;
    assert.equal(saved.content, '第一段，第二段。');
    assert.equal(saved.reasoning, 'Compare the exhibits.');
    assert.equal(refunds, 0);
  } finally { saveGate.resolve(); globalThis.fetch = originalFetch; }
});

test('idle provider expires and refunds even when it ignores cancellation', { timeout: 3000 }, async () => {
  let refunds = 0;
  const result = createLiveChatStream({ meta, heartbeatMs: 5, idleTimeoutMs: 20,
    generate: () => new Promise(() => {}),
    save: async () => assert.fail('idle reply cannot save'),
    refund: async () => { refunds++; return 7000; },
  });
  assert.equal((await collect(result.stream)).at(-1).refunded, true);
  await result.completion;
  assert.equal(refunds, 1);
});

test('reasoning progress keeps a live model alive but cannot bypass total deadline', { timeout: 3000 }, async () => {
  let interval;
  const result = createLiveChatStream({ meta, heartbeatMs: 5, idleTimeoutMs: 25, generationTimeoutMs: 75,
    generate: (_emit, _signal, progress) => new Promise(() => { interval = setInterval(() => progress(), 5); }),
    save: async () => assert.fail('deadline cannot save'), refund: async () => 7000,
  });
  try { assert.equal((await collect(result.stream)).at(-1).refunded, true); await result.completion; }
  finally { clearInterval(interval); }
});

test('mid-stream failure refunds once, emits error, and never saves a partial reply', async () => {
  let refunds = 0;
  let saves = 0;
  const result = createLiveChatStream({ meta,
    generate: async (emit) => { emit({ type: 'delta', text: 'partial' }); throw new Error('provider disconnected'); },
    save: async () => { saves++; }, refund: async () => { refunds++; return 7000; },
  });
  const events = await collect(result.stream);
  await result.completion;
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).refunded, true);
  assert.equal(events.at(-1).balance, 7000);
  assert.equal(refunds, 1);
  assert.equal(saves, 0);
  assert.equal(events.some((event) => event.type === 'done'), false);
});

test('a hung refund returns an uncertain error and closes instead of blocking recovery', { timeout: 1000 }, async () => {
  const result = createLiveChatStream({ meta, refundTimeoutMs: 10,
    generate: async () => { throw new Error('disconnected'); },
    save: async () => assert.fail('cannot save'), refund: () => new Promise(() => {}),
  });
  const events = await collect(result.stream);
  assert.equal(events.at(-1).refunded, false);
  await result.completion;
});

test('a hung stream and hung cancellation cannot block client reconciliation', { timeout: 1000 }, async () => {
  const body = new ReadableStream({ cancel: () => new Promise(() => {}) });
  await assert.rejects(async () => { for await (const _event of readChatEvents(body, 10)) {} }, /连接中断/);
});

test('persistence failure and uncertain refunds are not reported as success', async () => {
  const result = createLiveChatStream({ meta,
    generate: async (emit) => { emit({ type: 'delta', text: 'answer' }); return { content: 'answer', model: 'fixture' }; },
    save: async () => { throw new Error('database unavailable'); },
    refund: async () => { throw new Error('refund unavailable'); },
  });
  const events = await collect(result.stream);
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).refunded, false);
  assert.equal(events.at(-1).balance, undefined);
  await result.completion;
});

test('client cancellation aborts the provider and completes the refund', { timeout: 3000 }, async () => {
  let aborted = false;
  let refunded = false;
  const result = createLiveChatStream({ meta,
    generate: (_emit, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      aborted = true; reject(new Error('abort'));
    }, { once: true })),
    save: async () => assert.fail('canceled reply must not be saved'),
    refund: async () => { refunded = true; return 7000; },
  });
  const reader = result.stream.getReader();
  await reader.read();
  await reader.cancel();
  await result.completion;
  assert.equal(aborted, true);
  assert.equal(refunded, true);
});

test('client parser handles UTF-8 split across bytes and rejects truncated completion', async () => {
  const bytes = new TextEncoder().encode(': keep-alive\r\n\r\ndata: {"type":"delta","text":"你好"}\r\n\r\ndata: {"type":"done"}\r\n\r\n');
  const body = new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  assert.deepEqual(await collect(body), [{ type: 'delta', text: '你好' }, { type: 'done' }]);
  const truncated = new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"partial"}\n\n'));
    controller.close();
  } });
  await assert.rejects(collect(truncated), /连接中断/);
});

test('one transient renewal failure does not abort healthy generation', { timeout: 3000 }, async () => {
  let attempts = 0, interval;
  const renewed = deferred();
  const result = createLiveChatStream({ meta, heartbeatMs: 5, heartbeatTimeoutMs: 15, leaseTimeoutMs: 500,
    heartbeat: async () => { if (++attempts === 1) throw new Error('transient D1 failure'); renewed.resolve(); return true; },
    generate: async (emit, _signal, progress) => { interval = setInterval(() => progress(), 5); await renewed.promise;
      emit({ type: 'delta', text: 'Complete reply.' }); return { content: 'Complete reply.', model: 'fixture' }; },
    save: async () => {}, refund: async () => assert.fail('healthy generation must not refund'),
  });
  try { assert.equal((await collect(result.stream)).at(-1).type, 'done'); assert.ok(attempts >= 2); }
  finally { clearInterval(interval); await result.completion; }
});

test('hung renewals retry within a finite lease budget instead of blocking forever', { timeout: 3000 }, async () => {
  let attempts = 0, progressTimer;
  const reasons = [];
  const result = createLiveChatStream({ meta, heartbeatMs: 5, heartbeatTimeoutMs: 10, leaseTimeoutMs: 100, idleTimeoutMs: 500,
    heartbeat: () => { attempts++; return new Promise(() => {}); },
    generate: (_emit, _signal, progress) => new Promise(() => { progressTimer = setInterval(() => progress(), 5); }),
    save: async () => assert.fail('lost lease cannot save'), refund: async () => 7000, onFailure: code => reasons.push(code),
  });
  try {
    assert.equal((await collect(result.stream)).at(-1).refunded, true);
    assert.ok(attempts >= 2); assert.ok(reasons.includes('heartbeat_unavailable'));
  } finally { clearInterval(progressTimer); await result.completion; }
});

test('confirmed lease loss aborts promptly and aborts the provider transport', { timeout: 3000 }, async () => {
  let signal;
  const reasons = [];
  const result = createLiveChatStream({ meta, heartbeatMs: 5, heartbeat: async () => false,
    generate: (_emit, value) => { signal = value; return new Promise(() => {}); },
    save: async () => assert.fail('lost lease cannot save'), refund: async () => 7000, onFailure: code => reasons.push(code),
  });
  assert.equal((await collect(result.stream)).at(-1).refunded, true);
  assert.equal(signal.aborted, true); assert.deepEqual(reasons, ['processing_lease_lost']);
});

test('provider failure stops transport and lease renewal before retrying an idempotent refund', async () => {
  let signal, attempts = 0;
  const result = createLiveChatStream({ meta,
    generate: async (emit, value) => { signal = value; emit({ type: 'delta', text: 'Partial' }); throw new Error('private provider payload'); },
    save: async () => assert.fail('partial cannot save'),
    refund: async () => { assert.equal(signal.aborted, true); if (++attempts === 1) throw new Error('transient'); return 7000; },
    onFailure: reason => assert.equal(reason, 'provider_stream_failed'),
  });
  assert.equal((await collect(result.stream)).at(-1).refunded, true); assert.equal(attempts, 2);
});

test('disconnect while a complete reply is committing does not race it against a refund', { timeout: 3000 }, async () => {
  const gate = deferred(), saving = deferred();
  let saved = false;
  const result = createLiveChatStream({ meta,
    generate: async () => ({ content: 'Complete', model: 'fixture' }),
    save: async () => { saving.resolve(); await gate.promise; saved = true; },
    refund: async () => assert.fail('disconnect must not interrupt a complete reply commit'),
  });
  const reader = result.stream.getReader(); await reader.read(); await saving.promise;
  const cancel = reader.cancel(); gate.resolve(); await cancel; await result.completion;
  assert.equal(saved, true);
});

test('a hung save is bounded so it cannot keep processing alive until the generation deadline', { timeout: 1000 }, async () => {
  const result = createLiveChatStream({ meta, saveTimeoutMs: 10,
    generate: async () => ({ content: 'Complete', model: 'fixture' }), save: () => new Promise(() => {}),
    refund: async () => 7000,
  });
  assert.equal((await collect(result.stream)).at(-1).refunded, true);
});
