export type ChatEvent =
  | { type: 'meta'; conversationId: string; conversationVersion: number; messageId: string; balance: number; messageCost: number }
  | { type: 'status'; phase: 'thinking' | 'writing' | 'saving' }
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'error'; error: string; balance?: number; messageCost: number; refunded: boolean };

export async function* readChatEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let separator: number;
      while ((separator = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = block.split('\n').filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        const event = JSON.parse(data) as ChatEvent;
        yield event;
        if (event.type === 'done' || event.type === 'error') {
          completed = true;
          return;
        }
      }
      if (done) break;
    }
    if (!completed) throw new Error('连接中断，回复尚未确认保存，请重新打开会话查看');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
