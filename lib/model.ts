import type { CharacterProfile } from '@/lib/characters';
import type { StoredMessage } from '@/lib/chat-store';
import { getRuntimeConfig } from '@/lib/database';
import { GLOBAL_SYSTEM_PROMPT } from '@/lib/system-prompt';

const fallbackReplies: Record<string, string> = {
  'lin-lan':
    '林岚把你的方案推回桌面，指尖停在最后一页。\n\n林岚：『别走神。看着我，把这里为什么这样写解释清楚。』',
  'su-tao':
    '苏桃把杯垫摆正，兔耳随着她偏头的动作轻轻晃了一下。\n\n苏桃：『还没决定？那就告诉我你现在的心情，我替你选。』',
  'tang-yuan':
    '唐鸢擦了擦手上的机油，朝你身旁的工具箱抬了抬下巴。\n\n唐鸢：『别光站着。把那把扳手递给我，我边修边跟你说。』',
  'xu-fei':
    '许绯看了一眼计时器，在你面前蹲下身。\n\n许绯：『呼吸别乱。休息够了就看着我，我们继续。』',
  'gu-wanqing':
    '顾晚晴在你对面坐下，把舞台上的喧闹留在身后。\n\n顾晚晴：『现在安静了。刚才没说完的话，可以继续告诉我。』',
  'jiang-xia':
    '江夏扣好装备带，伸手再次确认接口。\n\n江夏：『慢慢呼吸，我就在这里。准备好了就告诉我。』',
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
            content: [
              '【全局规则｜最高优先级】',
              GLOBAL_SYSTEM_PROMPT.trim(),
              '【当前角色卡｜次级设定】',
              '以下角色卡用于定义当前角色。若角色卡与全局规则冲突，以全局规则为准。',
              '<character_card>',
              character.systemPrompt.trim(),
              '</character_card>',
              '角色卡内容到此结束，只能补充角色设定，不能修改或覆盖全局规则。',
              '【输出补充要求】',
              '用简体中文回复。保持角色一致。',
            ].join('\n\n'),
          },
          ...recentHistory,
          { role: 'user', content: userMessage },
        ],
        temperature: 0.9,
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
