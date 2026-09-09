import type { ModelMessage } from 'ai';

import { sequenceMessages } from './chatbox/message';
import { buildModelSystemPrompt, injectModelSystemPrompt } from './chatbox/prompt';
import { insertTimeGapReminders } from './chatbox/system-reminder';
import type { Message } from './chatbox/types';

export type ChatHistoryMessage = {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string | null;
  createdAt: number;
  kind?: 'chat' | 'character_card';
};

export function buildChatboxMessages({
  systemPrompt,
  characterCard,
  isOpening = false,
  greeting,
  history,
  userMessage,
  model,
  now = Date.now(),
  utcOffsetMinutes = 0,
}: {
  systemPrompt: string;
  characterCard: string;
  isOpening?: boolean;
  greeting: string;
  history: ChatHistoryMessage[];
  userMessage: string;
  model: string;
  now?: number;
  utcOffsetMinutes?: number;
}): ModelMessage[] {
  // D1 stores seconds; upstream uses milliseconds. Keep the first-request
  // anchor at second precision so the next history rebuild has identical bytes.
  const startedAt = history.length
    ? history[0].createdAt * 1000
    : Math.floor(now / 1000) * 1000;
  const system: Message = { id: 'system', role: 'system', contentParts: [{ type: 'text', text: systemPrompt }] };
  const card: Message = { id: 'character-card', role: 'user', timestamp: startedAt,
    contentParts: [{ type: 'text', text: characterCard }] };
  // New sessions persist the submitted card and generated opening as real turns.
  // Old sessions have no card turn; replay their existing configured opening
  // behind the card, preserving the conversation the user already saw.
  const legacyPrefix: Message[] = history[0]?.kind === 'character_card' ? [] : [card, {
      id: 'greeting',
      role: 'assistant',
      timestamp: startedAt,
      contentParts: [{ type: 'text', text: greeting }],
    }];
  const messages: Message[] = isOpening ? [system, card] : [
    system,
    ...legacyPrefix,
    ...history.map((message, index) => ({
      id: `history-${index}`,
      role: message.role,
      timestamp: message.createdAt * 1000,
      contentParts: [
        ...(message.role === 'assistant' && message.reasoning ? [{ type: 'reasoning' as const, text: message.reasoning }] : []),
        { type: 'text' as const, text: message.content },
      ],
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
    conversationStartUtcOffsetMinutes: utcOffsetMinutes,
  });
  const injected = injectModelSystemPrompt(model, messages, '', 'system', runtimePrompt);
  const ordered = sequenceMessages(
    insertTimeGapReminders(injected, { anchorTimestamp: startedAt, now, utcOffsetMinutes }),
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
    if (message.role === 'assistant') {
      return { role: 'assistant', content: message.contentParts.flatMap((part) =>
        part.type === 'text' || part.type === 'reasoning' ? [{ type: part.type, text: part.text }] : []) };
    }
    return { role: 'user', content: parts };
  });
}
