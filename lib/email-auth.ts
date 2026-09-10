import type { Viewer } from '@/lib/telegram-auth';

export const SESSION_COOKIE = '__Host-muyu_session';
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
export const CODE_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 5;
const encoder = new TextEncoder();

export type EmailAuthConfig = { authSecret?: string; resendApiKey?: string; emailFrom?: string };

export class AuthError extends Error {
  constructor(message: string, public status = 400, public retryAfter = 0) { super(message); }
}

export function emailAuthEnabled(config: EmailAuthConfig) {
  return Boolean(config.authSecret && config.authSecret.length >= 32 && config.resendApiKey && config.emailFrom);
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw new AuthError('请输入有效的邮箱地址');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) || email.split('@')[0]!.length > 64 || email.startsWith('.') || email.includes('..') || email.includes('.@')) {
    throw new AuthError('请输入有效的邮箱地址');
  }
  return email;
}

function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) => value.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  const values = new Uint32Array(1);
  do { crypto.getRandomValues(values); } while (values[0]! >= 4_294_000_000);
  return String(values[0]! % 1_000_000).padStart(6, '0');
}

export async function tokenDigest(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function keyedDigest(secret: string, value: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function readSessionToken(request: Request) {
  const matches = (request.headers.get('cookie') || '').split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (matches.length !== 1) return null;
  const token = matches[0]!.slice(SESSION_COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

export function sessionCookie(token: string, clear = false) {
  return `${SESSION_COOKIE}=${clear ? '' : token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${clear ? 0 : SESSION_SECONDS}`;
}

export function isSameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  return origin === new URL(request.url).origin && request.headers.get('sec-fetch-site') !== 'cross-site';
}

export async function readAuthJson(request: Request, maxBytes = 2_048): Promise<Record<string, unknown>> {
  if (!isSameOrigin(request)) throw new AuthError('请从本站页面发起请求', 403);
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new AuthError('请求格式不正确', 415);
  if (Number(request.headers.get('content-length') || 0) > maxBytes) throw new AuthError('请求过大', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AuthError('请求格式不正确');
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { void reader.cancel().catch(() => undefined); throw new AuthError('请求过大', 413); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError('请求格式不正确');
  } finally { reader.releaseLock(); }
}

export function authFailure(error: unknown) {
  const known = error instanceof AuthError;
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (known && error.retryAfter) headers.set('Retry-After', String(error.retryAfter));
  if (!known) console.error('email_auth_failed');
  return Response.json({ error: known ? error.message : '登录服务暂时不可用，请稍后重试', ...(known && error.retryAfter ? { retryAfter: error.retryAfter } : {}) }, { status: known ? error.status : 503, headers });
}

async function enforceRate(db: D1Database, key: string, limit: number, windowSeconds: number, now: number) {
  const bucket = Math.floor(now / windowSeconds);
  const result = await db.prepare(`INSERT INTO auth_limits (bucket_key, count, expires_at)
    VALUES (?1, 1, ?2) ON CONFLICT(bucket_key) DO UPDATE SET count = MIN(auth_limits.count + 1, ?3)
    RETURNING count`).bind(`${key}:${bucket}`, (bucket + 1) * windowSeconds, limit + 1).first<{ count: number }>();
  if (!result || result.count > limit) throw new AuthError('操作过于频繁，请稍后再试', 429, (bucket + 1) * windowSeconds - now);
}

function clientIp(request: Request) {
  // Cloudflare supplies this header; never use caller-controlled X-Forwarded-For.
  const ip = request.headers.get('cf-connecting-ip');
  if (ip && ip.length <= 64 && /^[0-9a-f:.]+$/i.test(ip)) return ip;
  if (process.env.NODE_ENV !== 'production') return 'local-development';
  throw new AuthError('暂时无法验证请求来源，请稍后重试', 503);
}

async function cleanAuthRows(db: D1Database, now: number) {
  await db.batch([
    db.prepare('DELETE FROM auth_limits WHERE bucket_key IN (SELECT bucket_key FROM auth_limits WHERE expires_at < ?1 LIMIT 100)').bind(now - 86_400),
    db.prepare('DELETE FROM email_challenges WHERE id IN (SELECT id FROM email_challenges WHERE expires_at < ?1 LIMIT 100)').bind(now - 86_400),
    db.prepare('DELETE FROM web_sessions WHERE token_hash IN (SELECT token_hash FROM web_sessions WHERE expires_at < ?1 LIMIT 100)').bind(now),
  ]);
}

export async function requestEmailCode(db: D1Database, config: EmailAuthConfig, request: Request, value: unknown, send: typeof fetch = fetch, now = Math.floor(Date.now() / 1_000)) {
  if (!emailAuthEnabled(config)) throw new AuthError('邮箱登录尚未开放，请稍后再试或使用 Telegram', 503);
  const email = normalizeEmail(value);
  const ipKey = await keyedDigest(config.authSecret!, `rate:ip:${clientIp(request)}`);
  const emailKey = await keyedDigest(config.authSecret!, `rate:email:${email}`);
  await enforceRate(db, `send:ip:${ipKey}`, 10, 3_600, now);
  await enforceRate(db, `send:email:${emailKey}`, 5, 3_600, now);
  await enforceRate(db, 'send:global', 100, 3_600, now);
  const id = crypto.randomUUID();
  const code = randomCode();
  const hash = await keyedDigest(config.authSecret!, `otp:${id}:${email}:${code}`);
  const [reserved] = await db.batch([
    db.prepare(`INSERT INTO email_challenges (id, email, code_hash, created_at, expires_at)
      SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS
      (SELECT 1 FROM email_challenges WHERE email = ?2 AND created_at > ?6)`).bind(id, email, hash, now, now + CODE_SECONDS, now - 60),
    // Only the successful reservation may supersede older challenges.
    db.prepare(`UPDATE email_challenges SET expires_at = 0 WHERE email = ?1 AND id != ?2
      AND consumed_by IS NULL AND EXISTS (SELECT 1 FROM email_challenges WHERE id = ?2)`).bind(email, id),
  ]);
  if (!reserved || Number(reserved.meta?.changes || 0) !== 1) throw new AuthError('请稍等一分钟再获取验证码', 429, 60);
  try {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `muyu-login/${id}` },
      body: JSON.stringify({ from: config.emailFrom, to: [email], subject: '慕语 · 登录验证码',
        text: `你的慕语登录验证码是：${code}\n\n验证码十分钟内有效，仅可使用一次。请勿转发或告知他人。\n如果不是你本人操作，请忽略此邮件。` }),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error('mail_delivery_failed'); }
    await response.body?.cancel();
    const sent = await db.prepare(`UPDATE email_challenges SET sent_at = ?1 WHERE id = ?2 AND expires_at = ?3
      AND consumed_by IS NULL`).bind(now, id, now + CODE_SECONDS).run();
    if (Number(sent.meta?.changes || 0) !== 1) throw new Error('challenge_superseded');
  } catch {
    await db.prepare('UPDATE email_challenges SET expires_at = 0 WHERE id = ?1').bind(id).run();
    throw new AuthError('验证码暂时发送失败，请稍后重试', 503, 60);
  }
  // Cleanup is maintenance; an already delivered code must remain usable if it fails.
  try { await cleanAuthRows(db, now); } catch { console.error('email_auth_cleanup_failed'); }
  return { requestId: id, retryAfter: 60 };
}

export async function verifyEmailCode(db: D1Database, config: EmailAuthConfig, request: Request, requestId: unknown, code: unknown, now = Math.floor(Date.now() / 1_000)) {
  if (!emailAuthEnabled(config)) throw new AuthError('邮箱登录尚未开放', 503);
  if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId) || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new AuthError('请输入六位验证码');
  const ipKey = await keyedDigest(config.authSecret!, `rate:ip:${clientIp(request)}`);
  await enforceRate(db, `verify:ip:${ipKey}`, 30, 600, now);
  const challenge = await db.prepare('SELECT email FROM email_challenges WHERE id = ?1').bind(requestId).first<{ email: string }>();
  if (!challenge) throw new AuthError('验证码无效或已过期，请重新获取');
  const hash = await keyedDigest(config.authSecret!, `otp:${requestId}:${challenge.email}:${code}`);
  const token = randomToken();
  const tokenHash = await tokenDigest(token);
  const newUserId = `email:${crypto.randomUUID()}`;
  const [, , , , session] = await db.batch([
    db.prepare(`UPDATE email_challenges SET attempts = attempts + 1,
      consumed_by = CASE WHEN code_hash = ?1 THEN ?2 ELSE NULL END
      WHERE id = ?3 AND expires_at > ?4 AND sent_at IS NOT NULL AND attempts < ?5 AND consumed_by IS NULL`)
      .bind(hash, tokenHash, requestId, now, MAX_ATTEMPTS),
    db.prepare(`INSERT INTO email_identities (email, user_id, verified_at)
      SELECT email, ?1, ?2 FROM email_challenges WHERE id = ?3 AND consumed_by = ?4
      ON CONFLICT(email) DO NOTHING`).bind(newUserId, now, requestId, tokenHash),
    db.prepare(`INSERT INTO users (id, display_name, locale, status, created_at, updated_at)
      SELECT e.user_id, '邮箱用户', 'zh-CN', 'active', ?1, ?1 FROM email_identities e
      JOIN email_challenges c ON c.email = e.email WHERE c.id = ?2 AND c.consumed_by = ?3
      ON CONFLICT(id) DO NOTHING`).bind(now, requestId, tokenHash),
    db.prepare(`INSERT INTO web_sessions (token_hash, user_id, created_at, expires_at)
      SELECT ?1, e.user_id, ?2, ?3 FROM email_identities e JOIN email_challenges c ON c.email = e.email
      JOIN users u ON u.id = e.user_id WHERE c.id = ?4 AND c.consumed_by = ?1 AND u.status = 'active'`)
      .bind(tokenHash, now, now + SESSION_SECONDS, requestId),
    db.prepare('SELECT user_id FROM web_sessions WHERE token_hash = ?1').bind(tokenHash),
  ]);
  const userId = (session?.results[0] as { user_id: string } | undefined)?.user_id;
  if (!userId) throw new AuthError('验证码无效、已过期或账号不可用，请重新获取');
  return { token, userId };
}

export async function resolveEmailSession(db: D1Database, request: Request, now = Math.floor(Date.now() / 1_000)): Promise<Viewer | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !isSameOrigin(request)) return null;
  const row = await db.prepare(`SELECT u.id, u.display_name, u.username, u.locale FROM web_sessions s
    JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1 AND s.expires_at > ?2 AND u.status = 'active'`)
    .bind(await tokenDigest(token), now).first<{ id: string; display_name: string; username: string | null; locale: string }>();
  return row ? { id: row.id, displayName: row.display_name, username: row.username ?? undefined, locale: row.locale, authMethod: 'email' } : null;
}

export async function revokeEmailSession(db: D1Database, request: Request) {
  if (!isSameOrigin(request)) throw new AuthError('请从本站页面退出登录', 403);
  const token = readSessionToken(request);
  if (!token) return;
  const viewer = await resolveEmailSession(db, request);
  if (viewer && request.headers.get('x-muyu-user-id') !== viewer.id) throw new AuthError('账号已切换，请刷新页面后操作', 401);
  await db.prepare('DELETE FROM web_sessions WHERE token_hash = ?1').bind(await tokenDigest(token)).run();
}
