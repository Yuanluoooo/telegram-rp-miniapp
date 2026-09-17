import type { CharacterProfile } from '@/lib/characters';
import type { StoredMessage } from '@/lib/chat-store';
import type { ChatModelOption } from '@/lib/chat-model-options';
import { buildChatboxMessages } from '@/lib/chatbox-request';
import { getRuntimeConfig } from '@/lib/database';
import { GLOBAL_SYSTEM_PROMPT } from '@/lib/system-prompt';
import type { ReplyEvent } from '@/lib/live-chat-stream';
import { consumeDeepSeekStream, deepSeekHeaders, serializeDeepSeekMessages } from '@/lib/deepseek-stream';

const CHAT_MODEL_NAMES: Record<ChatModelOption, string> = {
  'model-1': 'deepseek-flash',
  'model-2': 'deepseek-v4-pro',
};

export async function generateCharacterReply(
  character: CharacterProfile,
  history: StoredMessage[],
  userMessage: string,
  options: { onEvent?: (event: ReplyEvent) => void; onProgress?: () => void; signal?: AbortSignal; isOpening?: boolean; utcOffsetMinutes?: number; modelOption?: ChatModelOption } = {},
) {
  const config = getRuntimeConfig();
  const modelName = options.modelOption === undefined ? config.modelName : CHAT_MODEL_NAMES[options.modelOption];

  if (!config.modelApiKey) throw new Error('Model API key is not configured');

  options.signal?.throwIfAborted();
  const response = await fetch(`${config.modelBaseUrl.replace(/\/$/, '').replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: deepSeekHeaders(config.modelApiKey),
    signal: options.signal,
    body: JSON.stringify({
      model: modelName,
      messages: serializeDeepSeekMessages(buildChatboxMessages({
        systemPrompt: GLOBAL_SYSTEM_PROMPT,
        characterCard: character.systemPrompt,
        isOpening: options.isOpening,
        greeting: character.greeting,
        history,
        userMessage,
        model: modelName,
        utcOffsetMinutes: options.utcOffsetMinutes,
      }), modelName),
      stream: true,
      stream_options: { include_usage: true },
    }),
  });
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`Model provider request failed (HTTP ${response.status})`);
  }

  let content = '';
  let reasoning = '';
  let phase: 'thinking' | 'writing' | undefined;
  await consumeDeepSeekStream(response.body, (delta) => {
    options.signal?.throwIfAborted();
    if (delta.reasoning_content) {
      reasoning += delta.reasoning_content;
      options.onProgress?.();
      if (phase !== 'thinking') {
        phase = 'thinking';
        options.onEvent?.({ type: 'status', phase });
      }
    }
    if (delta.content) {
      options.onProgress?.();
      if (phase !== 'writing') {
        phase = 'writing';
        options.onEvent?.({ type: 'status', phase });
      }
      content += delta.content;
      options.onEvent?.({ type: 'delta', text: delta.content });
    }
  }, options.signal);

  if (!content.trim()) {
    throw new Error('Model provider returned an incomplete or empty response');
  }

  return {
    content,
    reasoning,
    model: modelName,
  };
}
