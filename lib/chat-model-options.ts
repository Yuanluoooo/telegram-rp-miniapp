export type ChatModelOption = 'model-1' | 'model-2';

export const DEFAULT_CHAT_MODEL_OPTION: ChatModelOption = 'model-1';

export const CHAT_MODEL_OPTIONS = [
  { id: 'model-1', label: '模型一' },
  { id: 'model-2', label: '模型二（旧模型）' },
] as const;

export function isChatModelOption(value: unknown): value is ChatModelOption {
  return value === 'model-1' || value === 'model-2';
}
