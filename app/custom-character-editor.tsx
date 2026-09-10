'use client';

import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { CustomCharacterData } from '@/lib/custom-character-profile';
import { fetchCustomCharacter } from '@/lib/custom-character-client';

type EditorProps = {
  character: CustomCharacterData | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string;
  getHeaders: () => Record<string, string>;
  onReload: () => void;
  onClose: () => void;
  onSaved: (character: CustomCharacterData) => void;
};

export function CustomCharacterEditor(props: EditorProps) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto border-white/10 bg-[#151a27] text-white sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{props.character ? '编辑自定义角色' : '空白角色卡'}</DialogTitle>
          <DialogDescription>每个账号独立保存一张，仅自己可见。填写设定后即可开始对话。</DialogDescription>
        </DialogHeader>
        {props.status === 'ready' ? <CustomCharacterForm key={`${props.character?.id ?? 'new'}:${props.character?.version ?? 0}`} {...props} />
          : props.status === 'error' ? <div className="grid gap-4"><p role="alert" className="text-sm text-red-300">{props.error}</p><Button onClick={props.onReload}>重新载入角色</Button></div>
          : <output className="block py-6 text-sm text-white/60">正在读取你的角色…</output>}
      </DialogContent>
    </Dialog>
  );
}

export function CustomCharacterForm({ character, getHeaders, onSaved, onReload }: EditorProps) {
  const [name, setName] = useState(character?.name ?? '');
  const [systemPrompt, setSystemPrompt] = useState(character?.systemPrompt ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!name.trim() || !systemPrompt.trim()) { setError('请填写角色名称和角色设定'); return; }
    inFlight.current = true;
    setSaving(true); setError('');
    try {
      const result = await fetchCustomCharacter({
        method: 'PUT', credentials: 'include', cache: 'no-store',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, systemPrompt, version: character?.version ?? null }),
      });
      if (!result.character?.id || !Number.isSafeInteger(result.character.version)) throw new Error('保存结果不完整，请重新载入后确认');
      // A dismissed/replaced editor must not navigate or overwrite a newer draft.
      if (mounted.current) onSaved(result.character);
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '保存失败，请稍后重试'); }
    finally { inFlight.current = false; if (mounted.current) setSaving(false); }
  }
  return (
    <form onSubmit={submit} className="grid gap-4">
      <label htmlFor="custom-name" className="grid gap-2 text-sm">角色名称
        <Input id="custom-name" value={name} maxLength={80} required disabled={saving} placeholder="给角色起个名字"
          className="text-base" onChange={(event) => setName(event.target.value)} />
      </label>
      <label htmlFor="custom-prompt" className="grid gap-2 text-sm">角色设定
        <Textarea id="custom-prompt" value={systemPrompt} maxLength={12000} required disabled={saving} rows={10}
          className="min-h-56 text-base leading-7" placeholder="填写角色姓名、身份、性格、外貌、说话习惯、与你的关系，以及当前场景。"
          onChange={(event) => setSystemPrompt(event.target.value)} />
      </label>
      <p className="text-sm leading-6 text-white/55">角色名称用于展示；角色设定会原文发送给模型。保存角色免费，开始对话和发消息按现有额度规则计费。</p>
      {character && <p className="text-sm leading-6 text-[#ffbc9b]">已有对话保留开始时的设定。修改后，在聊天页重置对话，新设定才会生效；保存不会清除历史。</p>}
      {error && <div role="alert" className="grid gap-2 text-sm text-red-300"><p>{error}</p><Button type="button" variant="outline" onClick={onReload} disabled={saving}>重新载入（放弃未保存内容）</Button></div>}
      <Button type="submit" className="min-h-11" disabled={saving || !name.trim() || !systemPrompt.trim()}>{saving ? '保存中…' : '保存并进入对话'}</Button>
    </form>
  );
}
