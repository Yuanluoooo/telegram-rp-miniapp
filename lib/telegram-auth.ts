import { resolveEmailSession } from '@/lib/email-auth';

export type TelegramUser = {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
};

export type Viewer = {
  id: string;
  displayName: string;
  username?: string;
  locale: string;
  telegramUserId?: string;
  authMethod: 'telegram' | 'email';
};

const encoder = new TextEncoder();
const MAX_INIT_DATA_AGE_SECONDS = 24 * 60 * 60;

async function hmac(key: ArrayBuffer | string, value: string) {
  const material = typeof key === 'string' ? encoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    material,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(value));
}

function toHex(buffer: ArrayBuffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

export async function validateTelegramInitData(initData: string, botToken: string) {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  if (!receivedHash || !Number.isFinite(authDate)) return null;

  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age < -30 || age > MAX_INIT_DATA_AGE_SECONDS) return null;

  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = await hmac('WebAppData', botToken);
  const calculatedHash = toHex(await hmac(secretKey, dataCheckString));
  if (!constantTimeEqual(calculatedHash, receivedHash.toLowerCase())) return null;

  const rawUser = params.get('user');
  if (!rawUser) return null;
  try {
    const user = JSON.parse(rawUser) as TelegramUser;
    return Number.isSafeInteger(user.id) && user.id > 0 && typeof user.first_name === 'string' ? user : null;
  } catch {
    return null;
  }
}

async function readVerifiedViewer(request: Request, botToken?: string, db?: D1Database | null): Promise<Viewer | null> {
  const initData = request.headers.get('x-telegram-init-data');
  // An invalid Telegram credential must never fall back to a different account.
  if (initData !== null) {
    if (!botToken || !initData || initData.length > 16_384) return null;
    const user = await validateTelegramInitData(initData, botToken);
    if (!user) return null;
    return {
      id: `tg:${user.id}`,
      displayName: [user.first_name, user.last_name].filter(Boolean).join(' '),
      username: user.username,
      locale: user.language_code || 'zh-CN',
      telegramUserId: String(user.id),
      authMethod: 'telegram',
    };
  }

  return db ? resolveEmailSession(db, request) : null;
}

export async function resolveViewer(request: Request, botToken?: string, db?: D1Database | null): Promise<Viewer | null> {
  const viewer = await readVerifiedViewer(request, botToken, db);
  const expectedId = request.headers.get('x-muyu-user-id');
  // This header never authenticates a user: it fences stale tabs after a cookie
  // is replaced by another login. Only the already verified identity is trusted.
  if (!viewer || (expectedId !== null && expectedId !== viewer.id)) return null;
  if (viewer.authMethod === 'email' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && expectedId !== viewer.id) return null;
  return viewer;
}
