import { getDatabase, getRuntimeConfig } from '@/lib/database';
import { resolveViewer } from '@/lib/telegram-auth';
import { ensureUserAccount } from '@/lib/credits';
import { AuthError, readAuthJson } from '@/lib/email-auth';
import { readCustomCharacter, saveCustomCharacter } from '@/lib/custom-character';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function account(request: Request) {
  const db = getDatabase();
  const viewer = await resolveViewer(request, getRuntimeConfig().telegramBotToken, db);
  if (!viewer) throw new AuthError('请先登录后再自定义角色', 401);
  if (!db) throw new AuthError('数据服务暂时不可用', 503);
  const user = await ensureUserAccount(db, viewer);
  if (user.status !== 'active') throw new AuthError('当前账号已暂停使用', 403);
  return { db, viewer };
}

function failure(error: unknown) {
  return error instanceof AuthError ? json({ error: error.message }, error.status)
    : json({ error: '自定义角色暂时无法保存或读取，请稍后重试' }, 503);
}

export async function GET(request: Request) {
  try {
    const { db, viewer } = await account(request);
    return json({ character: await readCustomCharacter(db, viewer.id) });
  } catch (error) { return failure(error); }
}

export async function PUT(request: Request) {
  try {
    const { db, viewer } = await account(request);
    const body = await readAuthJson(request, 96_000);
    if (Object.keys(body).some((key) => !['name', 'systemPrompt', 'version'].includes(key))) {
      throw new AuthError('角色参数不正确');
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const systemPrompt = body.systemPrompt;
    const version = body.version;
    if (!name || name.length > 80 || /[\r\n\t]/.test(name)) throw new AuthError('角色名称需要在 1～80 字之间，且不能换行');
    if (typeof systemPrompt !== 'string' || !systemPrompt.trim() || systemPrompt.length > 12_000) {
      throw new AuthError('角色设定需要在 1～12000 字之间');
    }
    if (version !== null && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0)) {
      throw new AuthError('角色版本已变化，请重新载入', 409);
    }
    const character = await saveCustomCharacter(db, viewer.id, { name, systemPrompt, version });
    if (!character) return json({ error: '角色已在其他页面修改，请重新载入后再保存' }, 409);
    return json({ character });
  } catch (error) { return failure(error); }
}
