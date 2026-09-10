// Bound both headers and body reads. A hung refresh must not hold the polling
// loop forever, including when the WebView does not promptly honor abort.
export async function fetchConversationJson<T>(url: string, init: RequestInit, timeoutMs = 20_000,
  errors?: { fallback: string; timeout: string; readServerError?: boolean }): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, { ...init, cache: 'no-store', signal: controller.signal });
        if (response.status === 401) throw new Error('登录已失效，请重新登录；TG 用户请从机器人重新打开');
        if (!response.ok) {
          const body = errors?.readServerError ? await readChatError(response) : null;
          const message = typeof body?.error === 'string' && body.error.length <= 500 ? body.error : null;
          throw new Error(message || errors?.fallback || `读取会话失败（${response.status}），请刷新重试`);
        }
        return await response.json() as T;
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => {
        controller.abort();
        reject(new Error(errors?.timeout || '会话刷新超时，正在重试；请检查网络连接'));
      }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer!); }
}

export function startConversationPolling(refresh: () => Promise<void>, intervalMs = 10_000) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async () => {
    try { await refresh(); } catch { /* The caller surfaces the error; retry the next tick. */ }
    if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
  };
  timer = setTimeout(() => void tick(), intervalMs);
  return () => { stopped = true; clearTimeout(timer); };
}

// Limit only the header wait; do not attach a short total deadline to a healthy
// streaming reply. readChatEvents separately bounds gaps between stream chunks.
export async function fetchChatResponse(url: string, init: RequestInit, timeoutMs = 30_000) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      fetch(url, { ...init, signal: controller.signal }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => {
        controller.abort(); reject(new Error('连接超时，请刷新会话确认是否已提交，请勿重复发送'));
      }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer!); }
}

export async function readChatError(response: Response, timeoutMs = 5_000) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      (async () => {
        const decoder = new TextDecoder();
        let text = '', size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 32_768) return null;
          text += decoder.decode(value, { stream: true });
        }
        return JSON.parse(text + decoder.decode());
      })().catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]) as { error?: string; balance?: number; messageCost?: number } | null;
  } finally {
    clearTimeout(timer!);
    // A stuck error body must not keep isReplying locked and polling disabled.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function settleChatInterruption(characterId: string, messageId: string, headers: HeadersInit) {
  const state = await fetchConversationJson<{ status: 'complete' | 'failed'; balance: number; refunded: boolean }>(
    '/api/chat/cancel', { method: 'POST', credentials: 'include',
      headers: { ...Object.fromEntries(new Headers(headers)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ characterId, messageId }) }, 10_000,
  );
  if (!['complete', 'failed'].includes(state.status) || typeof state.balance !== 'number' ||
    (state.status === 'failed' && state.refunded !== true)) throw new Error('中断状态尚未确认，正在重试');
  return state;
}
