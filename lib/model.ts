import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText } from 'ai';

import type { CharacterProfile } from '@/lib/characters';
import type { StoredMessage } from '@/lib/chat-store';
import { buildChatboxMessages } from '@/lib/chatbox-request';
import { getRuntimeConfig } from '@/lib/database';
import { GLOBAL_SYSTEM_PROMPT } from '@/lib/system-prompt';
import type { ReplyEvent } from '@/lib/live-chat-stream';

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

function buildSystemPrompt(character: CharacterProfile) {
  return `${GLOBAL_SYSTEM_PROMPT.trim()}

【当前角色卡】
以下角色卡用于补充当前角色的身份、性格和场景，层级低于上方全局规则；如果两者冲突，以上方全局规则为准。
角色名：${character.name}
${character.systemPrompt.trim()}`;
}

export async function generateCharacterReply(
  character: CharacterProfile,
  history: StoredMessage[],
  userMessage: string,
  options: { onEvent?: (event: ReplyEvent) => void; signal?: AbortSignal } = {},
) {
  const config = getRuntimeConfig();

  if (!config.modelApiKey) {
    const content = fallbackReplies[character.id] ??
      `${character.name}望向你，像是认真听懂了刚才那句话。\n\n“我在。接下来，你想让故事往哪里走？”`;
    options.signal?.throwIfAborted();
    options.onEvent?.({ type: 'delta', text: content });
    return {
      content,
      model: 'demo-story-engine',
    };
  }

  const deepseek = createDeepSeek({
    apiKey: config.modelApiKey,
    baseURL: config.modelBaseUrl.replace(/\/$/, ''),
  });

  const result = streamText({
    model: deepseek.chat(config.modelName),
    messages: buildChatboxMessages({
      systemPrompt: buildSystemPrompt(character),
      greeting: character.greeting,
      history,
      userMessage,
      model: config.modelName,
    }),
    maxRetries: 0,
    abortSignal: options.signal,
    onError: () => undefined,
  });

  let content = '';
  let finished = false;
  let phase: 'thinking' | 'writing' | undefined;
  for await (const part of result.fullStream) {
    options.signal?.throwIfAborted();
    if (part.type === 'error') throw new Error('Model stream failed', { cause: part.error });
    if (part.type === 'abort') throw new Error('Model stream aborted');
    if ((part.type === 'reasoning-start' || part.type === 'reasoning-delta') && phase !== 'thinking') {
      phase = 'thinking';
      options.onEvent?.({ type: 'status', phase });
    }
    if (part.type === 'text-delta' && part.text) {
      if (phase !== 'writing') {
        phase = 'writing';
        options.onEvent?.({ type: 'status', phase });
      }
      content += part.text;
      options.onEvent?.({ type: 'delta', text: part.text });
    }
    if (part.type === 'finish') {
      finished = part.finishReason === 'stop' || part.finishReason === 'length';
    }
  }

  if (!finished || !content.trim()) {
    throw new Error('Model provider returned an incomplete or empty response');
  }

  return {
    content,
    model: config.modelName,
  };
}
