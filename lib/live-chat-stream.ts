import type { ChatEvent } from './chat-events';

type Reply = { content: string; model: string; reasoning?: string };
export type ReplyEvent = Extract<ChatEvent, { type: 'delta' | 'status' }>;

export function createLiveChatStream({
  meta, generate, save, refund, signal, heartbeat, heartbeatMs = 15_000,
  idleTimeoutMs = 90_000, generationTimeoutMs = 20 * 60_000,
  refundTimeoutMs = 10_000,
}: {
  meta: Extract<ChatEvent, { type: 'meta' }>;
  generate: (emit: (event: ReplyEvent) => void, signal: AbortSignal, progress: () => void) => Promise<Reply>;
  save: (reply: Reply) => Promise<void>;
  refund: () => Promise<number>;
  signal?: AbortSignal;
  heartbeat?: () => Promise<void>;
  heartbeatMs?: number;
  idleTimeoutMs?: number;
  generationTimeoutMs?: number;
  refundTimeoutMs?: number;
}) {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  let writable = true;
  let completion: Promise<void> = Promise.resolve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let lastProgressAt = Date.now();
      const progress = () => { lastProgressAt = Date.now(); };
      const enqueue = (text: string) => {
        if (writable) controller.enqueue(encoder.encode(text));
      };
      const emit = (event: ChatEvent) => {
        if (event.type === 'delta' || event.type === 'status') progress();
        enqueue(`data: ${JSON.stringify(event)}\n\n`);
      };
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
      const deadline = setTimeout(() => abort.abort(new Error('generation_deadline')), generationTimeoutMs);
      const interval = setInterval(() => {
        if (abort.signal.aborted) return;
        // A live socket is not evidence of model progress. Reasoning deltas
        // count as progress too, but an idle provider cannot renew forever.
        if (Date.now() - lastProgressAt >= idleTimeoutMs) {
          abort.abort(new Error('provider_idle_timeout'));
          return;
        }
        enqueue(': keep-alive\n\n');
        if (heartbeat && !heartbeatPending) {
          heartbeatPending = true;
          void heartbeat().catch(() => abort.abort()).finally(() => { heartbeatPending = false; });
        }
      }, Math.min(heartbeatMs, idleTimeoutMs));
      completion = (async () => {
        let saving = false;
        let onAbort: () => void = () => {};
        try {
          abort.signal.throwIfAborted();
          const interrupted = new Promise<never>((_, reject) => {
            onAbort = () => reject(abort.signal.reason ?? new Error('aborted'));
            abort.signal.addEventListener('abort', onAbort, { once: true });
          });
          emit(meta);
          const reply = await Promise.race([generate(emit, abort.signal, progress), interrupted]);
          abort.signal.throwIfAborted();
          if (!reply.content.trim()) throw new Error('Empty model response');
          saving = true;
          emit({ type: 'status', phase: 'saving' });
          await Promise.race([save(reply), interrupted]);
          emit({ type: 'done' });
        } catch {
          const cost = meta.messageCost.toLocaleString('zh-CN');
          let refundTimer: ReturnType<typeof setTimeout>;
          try {
            const balance = await Promise.race([refund(), new Promise<never>((_, reject) => {
              refundTimer = setTimeout(() => reject(new Error('refund_confirmation_timeout')), refundTimeoutMs);
            })]);
            emit({ type: 'error', error: `${saving ? '回复保存失败' : '回复中断或未完成'}，本次 ${cost} 额度已退回`,
              balance, messageCost: meta.messageCost, refunded: true });
          } catch {
            emit({ type: 'error', error: '回复未完成，退款状态暂时无法确认，请重新打开会话查看或联系管理员',
              messageCost: meta.messageCost, refunded: false });
          } finally { clearTimeout(refundTimer!); }
        } finally {
          clearInterval(interval);
          clearTimeout(deadline);
          abort.signal.removeEventListener('abort', onAbort);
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
