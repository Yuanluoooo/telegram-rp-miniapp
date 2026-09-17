export const CHAT_APPEARANCE_VERSION = 1;
export const DEFAULT_OVERLAY_OPACITY = 0.56;
export const MIN_OVERLAY_OPACITY = 0.15;
export const MAX_OVERLAY_OPACITY = 0.9;
export const MAX_BACKGROUND_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_BACKGROUND_BLOB_BYTES = 2 * 1024 * 1024;
export const MAX_BACKGROUND_EDGE = 1600;
const MAX_SOURCE_PIXELS = 40_000_000;

export type ChatAppearanceMode = 'default' | 'character' | 'local';
export type ChatAppearance = {
  version: typeof CHAT_APPEARANCE_VERSION;
  mode: ChatAppearanceMode;
  overlayOpacity: number;
  image?: Blob;
};

export function defaultChatAppearance(): ChatAppearance {
  return { version: CHAT_APPEARANCE_VERSION, mode: 'default', overlayOpacity: DEFAULT_OVERLAY_OPACITY };
}

/** Account and character boundaries cannot collide through separators in IDs. */
export function chatAppearanceStorageKey(userId: string | null | undefined, characterId: string): string | null {
  if (!userId?.trim() || !characterId.trim()) return null;
  return `muyu:chat-appearance:v1:${JSON.stringify([userId, characterId])}`;
}

export function clampOverlayOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OVERLAY_OPACITY;
  return Math.min(MAX_OVERLAY_OPACITY, Math.max(MIN_OVERLAY_OPACITY, value));
}

/** Character backgrounds use bundled assets, never an arbitrary remote URL. */
export function characterBackgroundUrl(value?: string): string | null {
  return value && /^\/characters\/[a-zA-Z0-9_/-]+\.(?:jpe?g|png|webp|avif)$/i.test(value) ? value : null;
}

export function parseChatAppearance(value: unknown): { appearance: ChatAppearance; corrupted: boolean } {
  const fallback = () => ({ appearance: defaultChatAppearance(), corrupted: true });
  if (value === null || value === undefined) return { appearance: defaultChatAppearance(), corrupted: false };
  if (typeof value !== 'object' || Array.isArray(value)) return fallback();
  const record = value as Record<string, unknown>;
  if (record.version !== CHAT_APPEARANCE_VERSION || (record.mode !== 'default' && record.mode !== 'character' && record.mode !== 'local')) return fallback();
  if (typeof record.overlayOpacity !== 'number' || !Number.isFinite(record.overlayOpacity)
    || record.overlayOpacity < MIN_OVERLAY_OPACITY || record.overlayOpacity > MAX_OVERLAY_OPACITY) return fallback();
  const image = record.image;
  if (image !== undefined && (!(image instanceof Blob) || image.type !== 'image/jpeg'
    || image.size === 0 || image.size > MAX_BACKGROUND_BLOB_BYTES)) return fallback();
  if (record.mode === 'local' && !image) return fallback();
  return { appearance: {
    version: CHAT_APPEARANCE_VERSION,
    mode: record.mode as ChatAppearanceMode,
    overlayOpacity: record.overlayOpacity,
    ...(image ? { image: image as Blob } : {}),
  }, corrupted: false };
}

export function validateBackgroundFile(file: { type: string; size: number }): string | null {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return '请选择 JPG、PNG 或 WebP 图片，不支持 SVG。';
  if (!Number.isFinite(file.size) || file.size <= 0) return '图片为空或无法读取，请重新选择。';
  if (file.size > MAX_BACKGROUND_FILE_BYTES) return '图片不能超过 8 MB，请先缩小后再选择。';
  return null;
}

export function matchesImageSignature(bytes: Uint8Array, mime: string): boolean {
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
  if (mime === 'image/webp') return bytes.length >= 12 && [82, 73, 70, 70].every((byte, index) => bytes[index] === byte)
    && [87, 69, 66, 80].every((byte, index) => bytes[index + 8] === byte);
  return false;
}

export function fitBackgroundDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0
    || width * height > MAX_SOURCE_PIXELS) throw new Error('图片尺寸过大或无效，请选择不超过 4000 万像素的图片。');
  const scale = Math.min(1, MAX_BACKGROUND_EDGE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('图片处理已取消', 'AbortError');
}

function decodeLocalImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      image.onload = null;
      image.onerror = null;
    };
    const abort = () => { cleanup(); image.src = ''; reject(new DOMException('图片处理已取消', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); image.src = ''; reject(new Error('图片读取超时，请尝试较小的图片。')); }, 20_000);
    image.onload = () => { cleanup(); resolve(image); };
    image.onerror = () => { cleanup(); reject(new Error('无法解码这张图片，请选择有效的 JPG、PNG 或 WebP 图片。')); };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    image.src = url;
  });
}

/** Only locally selected binary files enter the canvas; metadata is stripped. */
export async function prepareBackgroundImage(file: File, signal?: AbortSignal): Promise<Blob> {
  const validationError = validateBackgroundFile(file);
  if (validationError) throw new Error(validationError);
  throwIfAborted(signal);
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  throwIfAborted(signal);
  if (!matchesImageSignature(header, file.type)) throw new Error('图片内容与格式不符，请重新选择有效图片。');
  const sourceUrl = URL.createObjectURL(file);
  let canvas: HTMLCanvasElement | undefined;
  try {
    const image = await decodeLocalImage(sourceUrl, signal);
    throwIfAborted(signal);
    const dimensions = fitBackgroundDimensions(image.naturalWidth, image.naturalHeight);
    canvas = document.createElement('canvas');
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法处理图片，请更换浏览器重试。');
    context.fillStyle = '#171614';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.7, 0.55]) {
      throwIfAborted(signal);
      const blob = await new Promise<Blob | null>((resolve) => canvas!.toBlob(resolve, 'image/jpeg', quality));
      throwIfAborted(signal);
      if (blob?.type === 'image/jpeg' && blob.size > 0 && blob.size <= MAX_BACKGROUND_BLOB_BYTES) return blob;
    }
    throw new Error('压缩后的图片仍然过大，请选择更小的图片。');
  } finally {
    URL.revokeObjectURL(sourceUrl);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}

export interface ChatAppearanceStorage {
  get(key: string): Promise<unknown>;
  set(key: string, appearance: ChatAppearance): Promise<void>;
  remove(key: string): Promise<void>;
}

function browserStorageOperation<T>(operation: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode): Promise<T> {
  return new Promise((resolve, reject) => {
    let database: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    let settled = false;
    const finish = (error?: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      database?.close();
      if (error) reject(error); else resolve(value as T);
    };
    const timer = setTimeout(() => {
      try { transaction?.abort(); } catch { /* The transaction may already have completed. */ }
      finish(new Error('浏览器存储响应超时。'));
    }, 8_000);
    try {
      if (typeof indexedDB === 'undefined') throw new Error('此浏览器不支持本地图片存储。');
      const request = indexedDB.open('muyu-chat-appearance', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('appearance')) request.result.createObjectStore('appearance');
      };
      request.onerror = () => finish(request.error ?? new Error('无法打开本地存储。'));
      request.onblocked = () => finish(new Error('本地存储被其他页面占用，请关闭旧页面后重试。'));
      request.onsuccess = () => {
        database = request.result;
        if (settled) { database.close(); return; }
        database.onversionchange = () => database?.close();
        try {
          transaction = database.transaction('appearance', mode);
          const action = operation(transaction.objectStore('appearance'));
          let result: T;
          action.onsuccess = () => { result = action.result; };
          transaction.oncomplete = () => finish(undefined, result);
          transaction.onerror = () => finish(transaction?.error ?? new Error('无法访问本地存储。'));
          transaction.onabort = () => finish(transaction?.error ?? new Error('本地保存已中断。'));
        } catch (error) { finish(error); }
      };
    } catch (error) { finish(error); }
  });
}

/** Constructing this adapter is SSR-safe; browser APIs are touched on use only. */
export function createBrowserAppearanceStorage(): ChatAppearanceStorage {
  return {
    get: (key) => browserStorageOperation((store) => store.get(key), 'readonly'),
    set: async (key, appearance) => { await browserStorageOperation((store) => store.put(appearance, key), 'readwrite'); },
    remove: async (key) => { await browserStorageOperation((store) => store.delete(key), 'readwrite'); },
  };
}

export function createChatAppearanceRepository(storage: ChatAppearanceStorage) {
  const pending = new Map<string, Promise<unknown>>();
  // Serialize per scope so a slow write cannot replace a newer selection or a reset.
  const enqueue = <T>(key: string, operation: () => Promise<T>): Promise<T> => {
    const next = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(operation);
    pending.set(key, next);
    const clear = () => { if (pending.get(key) === next) pending.delete(key); };
    next.then(clear, clear);
    return next;
  };
  return {
    load: (key: string) => enqueue(key, async () => {
      try {
        const parsed = parseChatAppearance(await storage.get(key));
        return { appearance: parsed.appearance, error: parsed.corrupted ? '保存的背景设置已损坏，已恢复默认背景。' : '' };
      } catch {
        return { appearance: defaultChatAppearance(), error: '无法读取此浏览器的背景设置，已使用默认背景。聊天不受影响。' };
      }
    }),
    save: (key: string, appearance: ChatAppearance) => enqueue(key, async () => {
      const parsed = parseChatAppearance(appearance);
      if (parsed.corrupted) throw new Error('背景设置无效，未保存。');
      await storage.set(key, parsed.appearance);
    }),
    remove: (key: string) => enqueue(key, () => storage.remove(key)),
  };
}
