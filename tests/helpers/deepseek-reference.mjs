// Frozen pre-optimization SDK path, retained only for offline parity/CPU tests.
import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText } from 'ai';

export async function sdkReply(config, messages, options = {}) {
  const provider = createDeepSeek({ apiKey: config.modelApiKey, baseURL: config.modelBaseUrl.replace(/\/$/, '') });
  const result = streamText({ model: provider.chat(config.modelName), messages,
    maxRetries: 0, abortSignal: options.signal, onError: () => undefined });
  let content = '';
  let reasoning = '';
  let finished = false;
  let phase;
  for await (const part of result.fullStream) {
    options.signal?.throwIfAborted();
    if (part.type === 'error') throw new Error('Model stream failed', { cause: part.error });
    if (part.type === 'abort') throw new Error('Model stream aborted');
    if (part.type === 'reasoning-delta' && part.text) { reasoning += part.text; options.onProgress?.(); }
    if ((part.type === 'reasoning-start' || part.type === 'reasoning-delta') && phase !== 'thinking') {
      phase = 'thinking'; options.onEvent?.({ type: 'status', phase });
    }
    if (part.type === 'text-delta' && part.text) {
      options.onProgress?.();
      if (phase !== 'writing') { phase = 'writing'; options.onEvent?.({ type: 'status', phase }); }
      content += part.text; options.onEvent?.({ type: 'delta', text: part.text });
    }
    if (part.type === 'finish') finished = part.finishReason === 'stop' || part.finishReason === 'length';
  }
  if (!finished || !content.trim()) throw new Error('Model provider returned an incomplete or empty response');
  return { content, reasoning, model: config.modelName };
}

export function frame(delta = {}, finish_reason = null, ending = '\n') {
  return `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1,
    model: 'deepseek-v4-pro', choices: [{ index: 0, delta, finish_reason }] })}${ending}${ending}`;
}

export function responseFromChunks(chunks, cancel = () => {}) {
  let index = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    }, cancel,
  }), { headers: { 'content-type': 'text/event-stream' } });
}
