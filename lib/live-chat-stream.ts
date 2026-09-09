import type { ChatEvent } from './chat-events';

type Reply = { content: string; model: string };
export type ReplyEvent = Extract<ChatEvent, { type: 'delta' | 'status' }>;

export function createLiveChatStream({
  meta, generate, save, refund, signal, heartbeat, heartbeatMs = 15_000,
}: {
  meta: Extract<ChatEvent, { type: 'meta' }>;
  generate: (emit: (event: ReplyEvent) => void, signal: AbortSignal) => Promise<Reply>;
  save: (reply: Reply) => Promise<void>;
  refund: () => Promise<number>;
  signal?: AbortSignal;
  heartbeat?: () => Promise<void>;
  heartbeatMs?: number;
}) {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  let writable = true;
  let completion: Promise<void> = Promise.resolve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueue = (text: string) => {
        if (writable) controller.enqueue(encoder.encode(text));
      };
      const emit = (event: ChatEvent) => enqueue(`data: ${JSON.stringify(event)}\n\n`);
      const disconnect = () => {
        abort.abort();
        if (writable) {
          writable = false;
          controller.close();
        }
      };
      signal?.addEventListener('abort', disconnect, { once: true });
      if (signal?.aborted) disconnect();
      let heartbeatPending = false;
      const interval = setInterval(() => {
        if (abort.signal.aborted) return;
        enqueue(': keep-alive\n\n');
        if (heartbeat && !heartbeatPending) {
          heartbeatPending = true;
          void heartbeat().catch(() => abort.abort()).finally(() => { heartbeatPending = false; });
        }
      }, heartbeatMs);
      completion = (async () => {
        let saving = false;
        try {
          abort.signal.throwIfAborted();
          emit(meta);
          const reply = await generate(emit, abort.signal);
          abort.signal.throwIfAborted();
          if (!reply.content.trim()) throw new Error('Empty model response');
          saving = true;
          emit({ type: 'status', phase: 'saving' });
          await save(reply);
          emit({ type: 'done' });
        } catch {
          const cost = meta.messageCost.toLocaleString('zh-CN');
          try {
            const balance = await refund();
            emit({ type: 'error', error: `${saving ? '回复保存失败' : '回复中断或未完成'}，本次 ${cost} 额度已退回`,
              balance, messageCost: meta.messageCost, refunded: true });
          } catch {
            emit({ type: 'error', error: '回复未完成，退款状态暂时无法确认，请重新打开会话查看或联系管理员',
              messageCost: meta.messageCost, refunded: false });
          }
        } finally {
          clearInterval(interval);
          signal?.removeEventListener('abort', disconnect);
          if (writable) {
            writable = false;
            controller.close();
          }
        }
      })();
    },
    cancel() {
      writable = false;
      abort.abort();
      return completion;
    },
  });
  return { stream, completion };
}
