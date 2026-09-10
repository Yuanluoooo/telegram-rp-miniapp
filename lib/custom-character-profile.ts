import type { PublicCharacterProfile } from './characters';

export type CustomCharacterData = {
  id: string;
  name: string;
  systemPrompt: string;
  version: number;
  updatedAt: number;
};

export function publicCustomCharacter(card: CustomCharacterData): PublicCharacterProfile {
  return { id: card.id, name: card.name, subtitle: '你的专属角色', description: '由你定义身份、性格和故事场景。',
    greeting: '', accent: 'from-[#785550] to-[#242033]', monogram: Array.from(card.name)[0] || '自',
    chats: '0', tags: ['自定义', '仅自己可见'], customVersion: card.version };
}
