import type { ModelMessage } from 'ai';

import { sequenceMessages } from './chatbox/message';
import { buildModelSystemPrompt, injectModelSystemPrompt } from './chatbox/prompt';
import { insertTimeGapReminders } from './chatbox/system-reminder';
import type { Message } from './chatbox/types';

export type ChatHistoryMessage = {
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
};

export function buildChatboxMessages({
  systemPrompt,
  greeting,
  history,
  userMessage,
  model,
  now = Date.now(),
}: {
  systemPrompt: string;
  greeting: string;
  history: ChatHistoryMessage[];
  userMessage: string;
  model: string;
  now?: number;
}): ModelMessage[] {
  // D1 stores seconds; upstream uses milliseconds. Keep the first-request
  // anchor at second precision so the next history rebuild has identical bytes.
  const startedAt = history.length
    ? history[0].createdAt * 1000
    : Math.floor(now / 1000) * 1000;
  const messages: Message[] = [
    { id: 'system', role: 'system', contentParts: [{ type: 'text', text: systemPrompt }] },
    {
      id: 'greeting',
      role: 'assistant',
      timestamp: startedAt,
      contentParts: [{ type: 'text', text: greeting }],
    },
    ...history.map((message, index) => ({
      id: `history-${index}`,
      role: message.role,
      timestamp: message.createdAt * 1000,
      contentParts: [{ type: 'text' as const, text: message.content }],
    })),
    {
      id: 'current',
      role: 'user',
      timestamp: now,
      contentParts: [{ type: 'text', text: userMessage }],
    },
  ];
  const runtimePrompt = buildModelSystemPrompt(model, '', {
    conversationStartedAt: startedAt,
    conversationStartUtcOffsetMinutes: 0,
  });
  const injected = injectModelSystemPrompt(model, messages, '', 'system', runtimePrompt);
  const ordered = sequenceMessages(
    insertTimeGapReminders(injected, { anchorTimestamp: startedAt, now }),
  );
  return ordered.map((message): ModelMessage => {
    // Match Chatbox's plain-text branch of convertToModelMessages: system
    // parts join with newlines; user/assistant parts stay separate for the SDK.
    const parts = message.contentParts.flatMap((part) =>
      part.type === 'text' ? [{ type: 'text' as const, text: part.text }] : [],
    );
    if (message.role === 'system') {
      return { role: 'system', content: parts.map((part) => part.text).join('\n') };
    }
    return { role: message.role, content: parts };
  });
}
