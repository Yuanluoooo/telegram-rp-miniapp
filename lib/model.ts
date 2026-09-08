import type { CharacterProfile } from '@/lib/characters';
import type { StoredMessage } from '@/lib/chat-store';
import { getRuntimeConfig } from '@/lib/database';
import { GLOBAL_SYSTEM_PROMPT } from '@/lib/system-prompt';

const fallbackReplies: Record<string, string> = {
  'lin-wan':
    '林晚把伞稍稍往你这边倾了倾，目光却看向别处。\n\n“走吧。再磨蹭，巷口那家店就要关门了。”',
  'zhou-ye':
    '他没有立刻回答，只抬手替你扣紧了外套领口。\n\n“害怕也没关系。留在我能看见的地方。”',
  'xie-ling':
    '剑鸣在风中渐渐安静下来。他垂眸看着你，像是在确认一个等待千年的答案。\n\n“那便从现在开始，重新认识。”',
  'lu-na':
    '舷窗外的星云缓慢流动，露娜的指尖停在一段被加密的航行记录上。\n\n“奇怪……你的声纹可以解开它。要一起看看吗？”',
};

export async function generateCharacterReply(
  character: CharacterProfile,
  history: StoredMessage[],
  userMessage: string,
) {
  const config = getRuntimeConfig();
  if (!config.modelApiKey) {
    return {
      content:
        fallbackReplies[character.id] ??
        `${character.name}望向你，像是认真听懂了刚才那句话。\n\n“我在。接下来，你想让故事往哪里走？”`,
      model: 'demo-story-engine',
    };
  }

  const recentHistory = history.slice(-24).map((message) => ({
    role: message.role,
    content: message.content,
  }));
  const response = await fetch(
    `${config.modelBaseUrl.replace(/\/$/, '')}/chat/completions`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: {
        Authorization: `Bearer ${config.modelApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.modelName,
        messages: [
          {
            role: 'system',
            content: `${character.systemPrompt}\n\n用简体中文回复。保持角色一致，通常回复 80～220 字。`,
          },
          ...recentHistory,
          { role: 'user', content: userMessage },
        ],
        temperature: 0.9,
        max_tokens: 420,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`Model provider returned ${response.status}`);
  }
  const result = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = result.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error('Model provider returned an empty response');
  return { content, model: config.modelName };
}
