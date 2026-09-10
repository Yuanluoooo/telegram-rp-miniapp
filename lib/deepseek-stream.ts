import type { ModelMessage } from 'ai';

// Provider-compatible message/header behavior adapted from Vercel AI SDK.
// See deepseek-stream.NOTICE for attribution and license.
// Text-only equivalent of the installed DeepSeek provider's wire conversion.
// Keep the Chatbox message builder upstream of this adapter unchanged.
export function serializeDeepSeekMessages(messages: ModelMessage[], model: string) {
  const isV4 = model.includes('deepseek-v4');
  const lastUser = messages.findLastIndex((message) => message.role === 'user');
  return messages.map((message, index) => {
    if (message.role === 'system') return { role: message.role, content: message.content };
    if (message.role !== 'user' && message.role !== 'assistant') {
      throw new Error('Unsupported model message role');
    }
    let content = '';
    let reasoning: string | undefined;
    if (typeof message.content === 'string') content = message.content;
    else for (const part of message.content) {
      if (part.type === 'text') content += part.text;
      else if (part.type === 'reasoning' && message.role === 'assistant') {
        if (isV4 || index > lastUser) reasoning = (reasoning ?? '') + part.text;
      } else throw new Error('Unsupported model message part');
    }
    return message.role === 'user' ? { role: message.role, content } : {
      role: message.role,
      content,
      reasoning_content: reasoning ?? (isV4 ? '' : undefined),
    };
  });
}

export function deepSeekHeaders(apiKey: string) {
  // Retain the previous adapter's explicit headers as well as its JSON body.
  // Differential tests intentionally flag changes to these SDK versions.
  const runtime = globalThis as typeof globalThis & { EdgeRuntime?: unknown };
  const environment = runtime.window ? 'browser'
    : runtime.navigator?.userAgent ? runtime.navigator.userAgent.toLowerCase()
    : runtime.process?.versions?.node ? `node.js/${runtime.process.version}`
    : runtime.EdgeRuntime ? 'vercel-edge' : 'unknown';
  return {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
    'user-agent': `ai-sdk/deepseek/2.0.50 ai-sdk/provider-utils/4.0.40 runtime/${environment}`,
  };
}

type Delta = { content?: string | null; reasoning_content?: string | null };

// One decoder and one synchronous parser per response. No SDK transforms,
// stream tees, or serialization of the accumulated answer on every token.
// Partial lines are carried forward without rescanning their existing prefix.
export async function consumeDeepSeekStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: Delta) => void,
  signal?: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let linePrefix = '';
  let data = '';
  let hasData = false;
  let skipLF = false;
  let finishReason: string | undefined;
  let reachedEOF = false;
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => undefined); };

  function dispatch() {
    if (!hasData) return;
    const payload = data;
    data = '';
    hasData = false;
    // Like the previous provider adapter, wait for EOF even after [DONE]. A
    // late network error must not turn a partial response into a saved reply.
    if (payload === '[DONE]') return;
    let event;
    try { event = JSON.parse(payload); }
    catch { throw new Error('Model provider returned malformed stream data'); }
    if (!event || typeof event !== 'object' || 'error' in event || !Array.isArray(event.choices)
      || (event.id != null && typeof event.id !== 'string')
      || (event.model != null && typeof event.model !== 'string')
      || (event.created != null && (typeof event.created !== 'number' || !Number.isFinite(event.created)))) {
      throw new Error('Model stream failed');
    }
    // Validate the response shape without allocating schema/transform results
    // for each token. Malformed tails still fail instead of saving a reply.
    if (event.usage != null) {
      const usage = event.usage;
      if (typeof usage !== 'object' || Array.isArray(usage)) throw new Error('Invalid model usage');
      for (const key of ['prompt_tokens', 'completion_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens', 'total_tokens']) {
        if (usage[key] != null && (typeof usage[key] !== 'number' || !Number.isFinite(usage[key]))) {
          throw new Error('Invalid model usage');
        }
      }
      const details = usage.completion_tokens_details;
      if (details != null && (typeof details !== 'object' || Array.isArray(details)
        || (details.reasoning_tokens != null && (typeof details.reasoning_tokens !== 'number' || !Number.isFinite(details.reasoning_tokens))))) {
        throw new Error('Invalid model usage');
      }
    }
    for (const item of event.choices) {
      if (!item || typeof item !== 'object' || Array.isArray(item)
        || (item.finish_reason != null && typeof item.finish_reason !== 'string')) {
        throw new Error('Invalid model stream choice');
      }
      const delta = item.delta;
      if (delta != null && (typeof delta !== 'object' || Array.isArray(delta)
        || (delta.role != null && delta.role !== 'assistant')
        || (delta.content != null && typeof delta.content !== 'string')
        || (delta.reasoning_content != null && typeof delta.reasoning_content !== 'string')
        || (delta.tool_calls != null && (!Array.isArray(delta.tool_calls) || delta.tool_calls.length > 0)))) {
        throw new Error('Unsupported model stream delta');
      }
    }
    const choice = event.choices[0];
    if (choice === undefined) return; // Usage-only tail.
    if (choice.finish_reason != null) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (delta == null) return;
    if (delta.content || delta.reasoning_content) onDelta(delta);
  }

  function acceptLine(line: string) {
    if (line === '') { dispatch(); return; }
    if (!line.startsWith('data:') && line !== 'data') return;
    const value = line[5] === ' ' ? line.slice(6) : line.slice(5);
    data = hasData ? `${data}\n${value}` : value;
    hasData = true;
  }

  function feed(text: string) {
    if (!text) return;
    let start = skipLF && text[0] === '\n' ? 1 : 0;
    skipLF = false;
    const endings = /[\r\n]/g;
    endings.lastIndex = start;
    let match;
    while ((match = endings.exec(text)) !== null) {
      acceptLine(linePrefix + text.slice(start, match.index));
      linePrefix = '';
      start = match.index + 1;
      if (text[match.index] === '\r') {
        if (text[start] === '\n') start++;
        else if (start === text.length) skipLF = true;
      }
      endings.lastIndex = start;
    }
    linePrefix += text.slice(start);
  }

  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    while (true) {
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) {
        feed(decoder.decode());
        reachedEOF = true;
        break;
      }
      feed(decoder.decode(chunk.value, { stream: true }));
    }
    // Unterminated SSE events are not dispatched at EOF. A complete finish
    // event is required, but [DONE] is optional for parity with the SDK.
    if (finishReason !== 'stop' && finishReason !== 'length') {
      throw new Error('Model provider returned an incomplete or empty response');
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!reachedEOF) cancel(); // Never wait on a broken upstream cancel hook.
    reader.releaseLock();
  }
}
