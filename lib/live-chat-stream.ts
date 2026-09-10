import type { ChatEvent } from './chat-events';

type Reply = { content: string; model: string; reasoning?: string };
export type ReplyEvent = Extract<ChatEvent, { type: 'delta' | 'status' }>;

export function createLiveChatStream({
  meta, generate, save, refund, signal, heartbeat, heartbeatMs = 15_000,
  idleTimeoutMs = 90_000, generationTimeoutMs = 20 * 60_000,
  refundTimeoutMs = 10_000, saveTimeoutMs = 15_000,
  heartbeatTimeoutMs = 5_000, leaseTimeoutMs = 60_000, onFailure,
}: {
  meta: Extract<ChatEvent, { type: 'meta' }>;
  generate: (emit: (event: ReplyEvent) => void, signal: AbortSignal, progress: () => void) => Promise<Reply>;
  save: (reply: Reply) => Promise<void>;
  refund: () => Promise<number>;
  signal?: AbortSignal;
  heartbeat?: () => Promise<boolean | void>;
  heartbeatMs?: number;
  idleTimeoutMs?: number;
  generationTimeoutMs?: number;
  refundTimeoutMs?: number;
  saveTimeoutMs?: number;
  heartbeatTimeoutMs?: number;
  leaseTimeoutMs?: number;
  onFailure?: (reason: string) => void;
}) {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  let writable = true;
  let completion: Promise<void> = Promise.resolve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let lastProgressAt = Date.now();
      let lastLeaseAt = Date.now();
      let phase: 'generating' | 'saving' | 'settling' = 'generating';
      const progress = () => { lastProgressAt = Date.now(); };
      const enqueue = (text: string) => {
        if (writable) controller.enqueue(encoder.encode(text));
      };
      const emit = (event: ChatEvent) => {
        if (event.type === 'delta' || event.type === 'status') progress();
        enqueue(`data: ${JSON.stringify(event)}\n\n`);
      };
      const disconnect = () => {
        abort.abort(new Error('client_disconnected'));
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
        if (abort.signal.aborted || phase === 'settling') return;
        // A live socket is not evidence of model progress. Reasoning deltas
        // count as progress too, but an idle provider cannot renew forever.
        if (phase === 'generating' && Date.now() - lastProgressAt >= idleTimeoutMs) {
          abort.abort(new Error('provider_idle_timeout'));
          return;
        }
        enqueue(': keep-alive\n\n');
        if (heartbeat && Date.now() - lastLeaseAt >= leaseTimeoutMs) {
          abort.abort(new Error('heartbeat_unavailable'));
          return;
        }
        if (heartbeat && !heartbeatPending) {
          heartbeatPending = true;
          // A transient D1 failure must not discard an otherwise healthy reply.
          // A hung renewal must not prevent all future attempts either.
          void withTimeout(heartbeat(), heartbeatTimeoutMs, 'heartbeat_timeout')
            .then((active) => {
              if (phase === 'settling' || abort.signal.aborted) return;
              if (active === false) abort.abort(new Error('processing_lease_lost'));
              else lastLeaseAt = Date.now();
            }).catch(() => { /* Retry within the bounded lease window. */ })
            .finally(() => { heartbeatPending = false; });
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
          phase = 'saving';
          clearTimeout(deadline);
          emit({ type: 'status', phase: 'saving' });
          // Once a complete reply exists, a browser disconnect should not race
          // its commit against a refund. Bound the save independently instead.
          await withTimeout(save(reply), saveTimeoutMs, 'save_timeout');
          emit({ type: 'done' });
        } catch (error) {
          phase = 'settling';
          clearInterval(interval);
          clearTimeout(deadline);
          abort.abort(new Error('stream_failed'));
          const reasons = ['client_disconnected', 'provider_idle_timeout', 'generation_deadline',
            'heartbeat_unavailable', 'processing_lease_lost', 'save_timeout'];
          const reason = error instanceof Error && reasons.includes(error.message)
            ? error.message : saving ? 'save_failed' : 'provider_stream_failed';
          onFailure?.(reason);
          const cost = meta.messageCost.toLocaleString('zh-CN');
          let refundTimer: ReturnType<typeof setTimeout>;
          try {
            const balance = await Promise.race([(async () => {
              // Refunds are idempotent: retry one transient database failure.
              try { return await refund(); } catch { return await refund(); }
            })(), new Promise<never>((_, reject) => {
              refundTimer = setTimeout(() => reject(new Error('refund_confirmation_timeout')), refundTimeoutMs);
            })]);
            emit({ type: 'error', error: `${saving ? '回复保存失败' : '回复中断或未完成'}，本次 ${cost} 额度已退回`,
              balance, messageCost: meta.messageCost, refunded: true });
          } catch {
            onFailure?.('refund_unconfirmed');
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
      abort.abort(new Error('client_disconnected'));
      return completion;
    },
  });
  return { stream, completion };
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, reason: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(reason)), timeoutMs);
    })]);
  } finally { clearTimeout(timer!); }
}
