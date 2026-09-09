// Bound both headers and body reads. A hung refresh must not hold the polling
// loop forever, including when the WebView does not promptly honor abort.
export async function fetchConversationJson<T>(url: string, init: RequestInit, timeoutMs = 20_000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, { ...init, cache: 'no-store', signal: controller.signal });
        if (response.status === 401) throw new Error('Telegram 登录已失效，请关闭小程序后从机器人重新打开');
        if (!response.ok) throw new Error(`读取会话失败（${response.status}），请刷新重试`);
        return await response.json() as T;
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => {
        controller.abort();
        reject(new Error('会话刷新超时，正在重试；请检查网络连接'));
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
