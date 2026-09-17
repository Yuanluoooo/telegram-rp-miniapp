export type CharacterIntroduction = {
  age?: number;
  identity?: string;
  personality?: string;
  relationship?: string;
  scene?: string;
};

type TextField = Exclude<keyof CharacterIntroduction, 'age'>;

const sections: Record<string, TextField> = {
  身份: 'identity',
  性格: 'personality',
  与用户的关系: 'relationship',
  当前场景: 'scene',
};

const textLimits: Record<TextField, number> = {
  identity: 160,
  personality: 320,
  relationship: 320,
  scene: 320,
};

/** Read only public biography paragraphs; never expose the whole card as a fallback. */
export function extractCharacterIntroduction(
  systemPrompt: string,
): CharacterIntroduction | undefined {
  const introduction: CharacterIntroduction = {};
  const paragraphs: Partial<Record<TextField, string[]>> = {};
  let current: TextField | undefined;

  for (const rawLine of systemPrompt.slice(0, 24_000).split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) {
      current = undefined;
      continue;
    }
    const heading = /^([^\s:：]{1,24})\s*[:：]\s*(.*)$/u.exec(line);
    if (heading) {
      current = undefined;
      const [, label, inlineText] = heading;
      if (label === '年龄' && introduction.age === undefined) {
        const match = /^(\d{1,3})\s*岁(?:\s*[（(]已成年[）)])?[。.]?$/u.exec(inlineText);
        const age = match ? Number(match[1]) : 0;
        if (age >= 18 && age <= 120) introduction.age = age;
      }
      const field = Object.hasOwn(sections, label) ? sections[label] : undefined;
      if (field && !paragraphs[field]) {
        paragraphs[field] = inlineText ? [inlineText] : [];
        current = field;
      }
      continue;
    }
    if (current) paragraphs[current]?.push(line);
  }

  for (const field of Object.values(sections)) {
    const text = paragraphs[field]?.join(' ').replace(/\p{Cc}/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (!text) continue;
    const characters = Array.from(text);
    const limit = textLimits[field];
    introduction[field] = characters.length > limit
      ? `${characters.slice(0, limit - 1).join('')}…`
      : text;
  }

  return Object.keys(introduction).length ? introduction : undefined;
}
