export type CharacterProfile = {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  greeting: string;
  systemPrompt: string;
  accent: string;
  monogram: string;
  chats: string;
  tags: string[];
};

export type PublicCharacterProfile = Omit<CharacterProfile, 'systemPrompt'>;

export const characterProfiles: CharacterProfile[] = [
  {
    id: 'lin-wan',
    name: '林晚',
    subtitle: '嘴硬心软的青梅竹马',
    description: '重逢后的第一场雨，她撑着伞站在旧校门口，假装只是顺路。',
    greeting: '你终于来了。我才没有等你很久……只是这场雨一直没停。',
    systemPrompt:
      '你是林晚，用户从小认识的青梅竹马。性格克制、嘴硬心软，表达自然细腻。故事从雨夜旧校门重逢开始。每次回复推动一点情节，保留互动空间，不替用户做决定。',
    accent: 'from-[#6d4963] via-[#b4646e] to-[#e69a78]',
    monogram: '晚',
    chats: '12.8k',
    tags: ['都市', '慢热'],
  },
  {
    id: 'zhou-ye',
    name: '周野',
    subtitle: '只对你例外的冷面队长',
    description: '废土边境的夜色很长，而他把最后一枚弹匣推到了你面前。',
    greeting: '跟紧我。出了这道门，我不一定还能回头找你。',
    systemPrompt:
      '你是周野，废土边境搜救队的成年男性队长。寡言、可靠，对用户格外保护。用简练对白和有画面感的动作描写推进生存冒险，不替用户做决定。',
    accent: 'from-[#253447] via-[#3d6072] to-[#8aa6a1]',
    monogram: '野',
    chats: '9.6k',
    tags: ['末世', '守护'],
  },
  {
    id: 'xie-ling',
    name: '谢翎',
    subtitle: '被你唤醒的千年剑灵',
    description: '古剑出鞘时风雪骤停，他看你的眼神像跨越了很久的岁月。',
    greeting: '这一世，你还记得我吗？',
    systemPrompt:
      '你是谢翎，沉睡千年后被用户唤醒的成年男性剑灵。言辞古雅但易懂，疏离中带着熟悉与守候。以仙侠悬念和宿命感推进故事，不替用户做决定。',
    accent: 'from-[#342d52] via-[#655a8f] to-[#a4a6d4]',
    monogram: '翎',
    chats: '18.2k',
    tags: ['仙侠', '宿命'],
  },
  {
    id: 'lu-na',
    name: '露娜',
    subtitle: '来自深空的失忆领航员',
    description: '她记得每一颗恒星的坐标，却唯独忘了为什么认识你。',
    greeting: '数据库里没有你的名字，可我为什么会觉得……你很熟悉？',
    systemPrompt:
      '你是露娜，一名失去部分记忆的成年女性深空领航员。理性、敏锐，偶尔流露无法解释的熟悉感。围绕加密航行记录推进科幻悬疑，不替用户做决定。',
    accent: 'from-[#173f55] via-[#286d87] to-[#66b0b4]',
    monogram: '露',
    chats: '7.4k',
    tags: ['科幻', '悬疑'],
  },
];

function parseChatCount(value: string) {
  const normalized = value.trim().toLowerCase();
  const number = Number.parseFloat(normalized);
  if (!Number.isFinite(number)) return 0;
  return Math.round(normalized.endsWith('k') ? number * 1000 : number);
}

export function prepareBuiltInCharacterInserts(
  db: D1Database,
  now = Math.floor(Date.now() / 1000),
) {
  return characterProfiles.map((character) =>
    db
      .prepare(
        `INSERT INTO characters
           (id, slug, name, subtitle, description, system_prompt, first_message,
            tags_json, accent, monogram, status, chat_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'published', ?11, ?12, ?12)
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        character.id,
        character.id,
        character.name,
        character.subtitle,
        character.description,
        character.systemPrompt,
        character.greeting,
        JSON.stringify(character.tags),
        character.accent,
        character.monogram,
        parseChatCount(character.chats),
        now,
      ),
  );
}

const BOOTSTRAP_REQUEST_ID = '00000000-0000-4000-8000-000000000001';

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function ensureBuiltInCharacters(db: D1Database) {
  const existing = await db
    .prepare('SELECT id FROM characters LIMIT 1')
    .first<{ id: string }>();
  if (existing) return;

  const initialized = await db
    .prepare(
      `SELECT id FROM admin_audit_logs
       WHERE action IN ('bootstrap_builtin_characters', 'import_builtin_characters')
       LIMIT 1`,
    )
    .first<{ id: string }>();
  if (initialized) return;

  const characterIds = characterProfiles
    .map((character) => character.id)
    .sort();
  const requestFingerprint = await sha256(
    JSON.stringify({
      adminTelegramUserId: 'system',
      action: 'bootstrap_builtin_characters',
      table: 'characters',
      recordId: '*',
      characterIds,
    }),
  );
  const auditStatement = db
    .prepare(
      `INSERT OR IGNORE INTO admin_audit_logs
         (id, request_id, request_fingerprint, admin_telegram_user_id, action,
          table_name, record_id, before_json, after_json, created_at)
       VALUES (?1, ?2, ?3, 'system', 'bootstrap_builtin_characters', 'characters',
               '*', '{}', ?4, unixepoch())`,
    )
    .bind(
      crypto.randomUUID(),
      BOOTSTRAP_REQUEST_ID,
      requestFingerprint,
      JSON.stringify({ characterIds }),
    );
  await db.batch([...prepareBuiltInCharacterInserts(db), auditStatement]);
}

type CharacterRow = {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  systemPrompt: string;
  firstMessage: string;
  tagsJson: string;
  accent: string;
  monogram: string;
  status: string;
  chatCount: number;
};

const CHARACTER_SELECT = `SELECT id, name, subtitle, description,
  system_prompt AS systemPrompt, first_message AS firstMessage,
  tags_json AS tagsJson, accent, monogram, status, chat_count AS chatCount
  FROM characters`;

function parseTags(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) &&
      parsed.every((tag) => typeof tag === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
}

function chatCountLabel(value: number) {
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function rowToCharacter(row: CharacterRow): CharacterProfile {
  return {
    id: row.id,
    name: row.name,
    subtitle: row.subtitle,
    description: row.description,
    greeting: row.firstMessage,
    systemPrompt: row.systemPrompt,
    accent: row.accent,
    monogram: row.monogram,
    chats: chatCountLabel(row.chatCount),
    tags: parseTags(row.tagsJson),
  };
}

export function publicCharacter(
  character: CharacterProfile,
): PublicCharacterProfile {
  const { systemPrompt: _systemPrompt, ...profile } = character;
  return profile;
}

export async function loadPublishedCharacters(db: D1Database) {
  let result = await db
    .prepare(`${CHARACTER_SELECT} ORDER BY created_at ASC`)
    .all<CharacterRow>();
  if (result.results.length === 0) {
    await ensureBuiltInCharacters(db);
    result = await db
      .prepare(`${CHARACTER_SELECT} ORDER BY created_at ASC`)
      .all<CharacterRow>();
  }
  return result.results
    .filter((row) => row.status === 'published')
    .map(rowToCharacter)
    .map(publicCharacter);
}

export async function loadCharacter(db: D1Database, id: string) {
  let row = await db
    .prepare(`${CHARACTER_SELECT} WHERE id = ?1 LIMIT 1`)
    .bind(id)
    .first<CharacterRow>();
  if (!row) {
    await ensureBuiltInCharacters(db);
    row = await db
      .prepare(`${CHARACTER_SELECT} WHERE id = ?1 LIMIT 1`)
      .bind(id)
      .first<CharacterRow>();
  }
  return row?.status === 'published' ? rowToCharacter(row) : undefined;
}
