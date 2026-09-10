import type { CustomCharacterData } from './custom-character-profile';
import { fetchConversationJson } from './conversation-recovery';

export function fetchCustomCharacter(init: RequestInit, timeoutMs = 20_000) {
  return fetchConversationJson<{ character: CustomCharacterData | null }>('/api/characters/custom', init, timeoutMs, {
    fallback: '角色保存或读取失败，请稍后重试',
    timeout: '请求超时，请重新载入确认角色是否已保存',
    readServerError: true,
  });
}
