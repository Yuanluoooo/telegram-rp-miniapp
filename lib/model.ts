import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText } from 'ai';

import type { CharacterProfile } from '@/lib/characters';
import type { StoredMessage } from '@/lib/chat-store';
import { buildChatboxMessages } from '@/lib/chatbox-request';
import { getRuntimeConfig } from '@/lib/database';
import { GLOBAL_SYSTEM_PROMPT } from '@/lib/system-prompt';
import type { ReplyEvent } from '@/lib/live-chat-stream';

export async function generateCharacterReply(
  character: CharacterProfile,
  history: StoredMessage[],
  userMessage: string,
  options: { onEvent?: (event: ReplyEvent) => void; onProgress?: () => void; signal?: AbortSignal; isOpening?: boolean; utcOffsetMinutes?: number } = {},
) {
  const config = getRuntimeConfig();

  if (!config.modelApiKey) throw new Error('Model API key is not configured');

  const deepseek = createDeepSeek({
    apiKey: config.modelApiKey,
    baseURL: config.modelBaseUrl.replace(/\/$/, ''),
  });

  const result = streamText({
    model: deepseek.chat(config.modelName),
    messages: buildChatboxMessages({
      systemPrompt: GLOBAL_SYSTEM_PROMPT,
      characterCard: character.systemPrompt,
      isOpening: options.isOpening,
      greeting: character.greeting,
      history,
      userMessage,
      model: config.modelName,
      utcOffsetMinutes: options.utcOffsetMinutes,
    }),
    maxRetries: 0,
    abortSignal: options.signal,
    onError: () => undefined,
  });

  let content = '';
  let reasoning = '';
  let finished = false;
  let phase: 'thinking' | 'writing' | undefined;
  for await (const part of result.fullStream) {
    options.signal?.throwIfAborted();
    if (part.type === 'error') throw new Error('Model stream failed', { cause: part.error });
    if (part.type === 'abort') throw new Error('Model stream aborted');
    if (part.type === 'reasoning-delta' && part.text) {
      reasoning += part.text;
      options.onProgress?.();
    }
    if ((part.type === 'reasoning-start' || part.type === 'reasoning-delta') && phase !== 'thinking') {
      phase = 'thinking';
      options.onEvent?.({ type: 'status', phase });
    }
    if (part.type === 'text-delta' && part.text) {
      options.onProgress?.();
      if (phase !== 'writing') {
        phase = 'writing';
        options.onEvent?.({ type: 'status', phase });
      }
      content += part.text;
      options.onEvent?.({ type: 'delta', text: part.text });
    }
    if (part.type === 'finish') {
      finished = part.finishReason === 'stop' || part.finishReason === 'length';
    }
  }

  if (!finished || !content.trim()) {
    throw new Error('Model provider returned an incomplete or empty response');
  }

  return {
    content,
    reasoning,
    model: config.modelName,
  };
}
