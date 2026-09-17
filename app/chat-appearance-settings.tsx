'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Image from 'next/image';
import { Check, ImagePlus, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  type ChatAppearance,
  type ChatAppearanceMode,
  characterBackgroundUrl,
  chatAppearanceStorageKey,
  clampOverlayOpacity,
  createBrowserAppearanceStorage,
  createChatAppearanceRepository,
  defaultChatAppearance,
  MAX_OVERLAY_OPACITY,
  MIN_OVERLAY_OPACITY,
  prepareBackgroundImage,
} from '@/lib/chat-appearance';
import './chat-appearance.css';

const repository = createChatAppearanceRepository(createBrowserAppearanceStorage());
type AppearanceState = {
  scope: string | null;
  appearance: ChatAppearance;
  loading: boolean;
  saving: boolean;
  processing: boolean;
  error: string;
};

export function useChatAppearance({ characterId, userId, characterImage }: {
  characterId: string;
  userId: string | null | undefined;
  characterImage?: string;
}) {
  const storageKey = chatAppearanceStorageKey(userId, characterId);
  const scope = storageKey ?? `guest:${JSON.stringify(characterId)}`;
  const characterUrl = characterBackgroundUrl(characterImage);
  const [state, setState] = useState<AppearanceState>(() => ({ scope: null, appearance: defaultChatAppearance(), loading: !!storageKey, saving: false, processing: false, error: '' }));
  const stateRef = useRef(state);
  const currentScope = useRef(scope);
  const epoch = useRef(0);
  const mounted = useRef(false);
  const saveRevision = useRef(0);
  const fileRequest = useRef<AbortController | null>(null);
  const cancelPendingImage = useCallback(() => fileRequest.current?.abort(), []);
  const update = useCallback((patch: Partial<AppearanceState>) => {
    stateRef.current = { ...stateRef.current, ...patch };
    setState(stateRef.current);
  }, []);

  useEffect(() => {
    mounted.current = true;
    currentScope.current = scope;
    const generation = ++epoch.current;
    cancelPendingImage();
    update({ scope, appearance: defaultChatAppearance(), loading: !!storageKey, saving: false, processing: false, error: '' });
    if (storageKey) {
      void repository.load(storageKey).then((result) => {
        if (mounted.current && epoch.current === generation && currentScope.current === scope) update({ ...result, loading: false });
      });
    }
    return () => {
      mounted.current = false;
      epoch.current = generation + 1;
      cancelPendingImage();
    };
  }, [cancelPendingImage, scope, storageKey, update]);

  const persist = useCallback((appearance: ChatAppearance, remove = false) => {
    if (!mounted.current || currentScope.current !== scope || stateRef.current.scope !== scope) return;
    const generation = epoch.current;
    const revision = ++saveRevision.current;
    update({ appearance, error: '', saving: !!storageKey });
    if (!storageKey) return;
    void (remove ? repository.remove(storageKey) : repository.save(storageKey, appearance)).then(() => {
      if (mounted.current && epoch.current === generation && currentScope.current === scope && revision === saveRevision.current) update({ saving: false });
    }).catch(() => {
      if (mounted.current && epoch.current === generation && currentScope.current === scope && revision === saveRevision.current) {
        update({ saving: false, error: '背景已预览，但无法保存在此浏览器中。刷新后可能恢复旧设置；聊天不受影响。' });
      }
    });
  }, [scope, storageKey, update]);

  const selectMode = useCallback((mode: ChatAppearanceMode) => {
    if (stateRef.current.loading || currentScope.current !== scope) return;
    if (mode === 'character' && !characterUrl) return;
    if (mode === 'local' && !stateRef.current.appearance.image) return;
    fileRequest.current?.abort();
    update({ processing: false });
    persist({ ...stateRef.current.appearance, mode });
  }, [characterUrl, persist, scope, update]);

  const selectFile = useCallback(async (file: File) => {
    if (stateRef.current.loading || currentScope.current !== scope) return;
    fileRequest.current?.abort();
    const controller = new AbortController();
    fileRequest.current = controller;
    const generation = epoch.current;
    const active = () => mounted.current && !controller.signal.aborted && epoch.current === generation && currentScope.current === scope;
    update({ error: '', processing: true });
    try {
      const image = await prepareBackgroundImage(file, controller.signal);
      if (active()) { update({ processing: false }); persist({ ...stateRef.current.appearance, mode: 'local', image }); }
    } catch (error) {
      if (active()) update({ processing: false, error: error instanceof Error ? error.message : '无法读取这张图片，请重新选择。' });
    } finally {
      if (fileRequest.current === controller) fileRequest.current = null;
    }
  }, [persist, scope, update]);

  const setOverlayOpacity = useCallback((value: number) => {
    if (!stateRef.current.loading) persist({ ...stateRef.current.appearance, overlayOpacity: clampOverlayOpacity(value) });
  }, [persist]);
  const reset = useCallback(() => {
    if (stateRef.current.loading) return;
    fileRequest.current?.abort();
    update({ processing: false });
    persist(defaultChatAppearance(), true);
  }, [persist, update]);

  // Hide the previous account's image immediately, before the loading effect runs.
  const visible = state.scope === scope ? state : { ...state, appearance: defaultChatAppearance(), loading: !!storageKey, saving: false, processing: false, error: '' };
  const localImage = visible.appearance.mode === 'local' ? visible.appearance.image : undefined;
  const [preview, setPreview] = useState<{ image: Blob; url: string } | null>(null);
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    queueMicrotask(() => {
      if (!active) return;
      if (!localImage) { setPreview(null); return; }
      try {
        url = URL.createObjectURL(localImage);
        setPreview({ image: localImage, url });
      } catch { update({ error: '此浏览器无法显示本地图片，请重新选择背景。' }); }
    });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [localImage, update]);

  return {
    backgroundUrl: visible.appearance.mode === 'character' ? characterUrl
      : localImage && preview?.image === localImage ? preview.url : null,
    overlayOpacity: visible.appearance.overlayOpacity,
    mode: visible.appearance.mode,
    loading: visible.loading,
    saving: visible.saving,
    processing: visible.processing,
    error: visible.error,
    canUseCharacterImage: !!characterUrl,
    hasLocalImage: !!visible.appearance.image,
    persistent: !!storageKey,
    selectMode,
    selectFile,
    setOverlayOpacity,
    reset,
  };
}

export type ChatAppearanceController = ReturnType<typeof useChatAppearance>;

export function ChatAppearanceSettings({ open, onOpenChange, appearance, characterName }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  appearance: ChatAppearanceController;
  characterName: string;
}) {
  const inputId = useId();
  const sliderId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="chat-appearance-dialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>聊天设置</DialogTitle>
          <DialogDescription>为「{characterName}」设置专属聊天背景。</DialogDescription>
        </DialogHeader>
        <DialogClose render={<Button variant="ghost" size="icon-sm" className="chat-appearance-close" aria-label="关闭聊天设置" />}><X /></DialogClose>
        <div className="chat-appearance-preview" aria-label="聊天背景预览">
          {appearance.backgroundUrl && <Image src={appearance.backgroundUrl} alt="" fill unoptimized sizes="400px" className="chat-appearance-preview-image" />}
          {appearance.backgroundUrl && <div className="chat-appearance-preview-shade" style={{ opacity: appearance.overlayOpacity }} />}
          <span className="chat-appearance-preview-label">背景预览</span>
          <span className="chat-appearance-preview-message">故事在这里继续……</span>
          <span className="chat-appearance-preview-reply">我在听。</span>
        </div>
        <fieldset className="chat-appearance-options" disabled={appearance.loading}>
          <legend>背景图片</legend>
          {([
            { mode: 'default', label: '默认背景', detail: '简洁深色', disabled: false },
            { mode: 'character', label: '当前角色', detail: appearance.canUseCharacterImage ? '使用角色插画' : '该角色暂无图片', disabled: !appearance.canUseCharacterImage },
            { mode: 'local', label: '本机图片', detail: appearance.hasLocalImage ? '已选图片' : '先从本机选择', disabled: !appearance.hasLocalImage },
          ] as const).map((option) => (
            <label key={option.mode} className={`chat-appearance-option${option.disabled ? ' is-disabled' : ''}`}>
              <input type="radio" name={`${inputId}-mode`} value={option.mode} checked={appearance.mode === option.mode} disabled={option.disabled}
                onChange={() => appearance.selectMode(option.mode)} />
              <span><strong>{option.label}</strong><small>{option.detail}</small></span>
              <Check aria-hidden="true" className="chat-appearance-option-check" />
            </label>
          ))}
        </fieldset>
        <div className="chat-appearance-upload">
          <input ref={fileInput} id={inputId} className="sr-only" type="file" tabIndex={-1} accept="image/jpeg,image/png,image/webp" aria-label="从本机选择聊天背景图片"
            disabled={appearance.loading} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void appearance.selectFile(file);
            }} />
          <Button type="button" variant="outline" className="chat-appearance-upload-button" disabled={appearance.loading} onClick={() => fileInput.current?.click()}>
            <ImagePlus />{appearance.processing ? '正在处理图片…' : appearance.hasLocalImage ? '更换本机图片' : '从本机选择图片'}
          </Button>
          <p>JPG / PNG / WebP，最大 8 MB。图片会缩小保存，仅保留在当前浏览器，不会上传。</p>
        </div>
        <div className="chat-appearance-opacity">
          <div><label htmlFor={sliderId}>背景暗度</label><output htmlFor={sliderId}>{Math.round(appearance.overlayOpacity * 100)}%</output></div>
          <input id={sliderId} type="range" min={MIN_OVERLAY_OPACITY * 100} max={MAX_OVERLAY_OPACITY * 100} step="1"
            value={Math.round(appearance.overlayOpacity * 100)} disabled={appearance.loading || appearance.mode === 'default'}
            aria-valuetext={`${Math.round(appearance.overlayOpacity * 100)}%，数值越大背景越暗`}
            onChange={(event) => appearance.setOverlayOpacity(Number(event.currentTarget.value) / 100)} />
          <p>向右调暗背景，让聊天文字更清楚。</p>
        </div>
        {appearance.error && <p className="chat-appearance-error" role="alert">{appearance.error}</p>}
        <div className="chat-appearance-footer">
          <Button type="button" variant="ghost" disabled={appearance.loading} onClick={appearance.reset}><RotateCcw />恢复默认</Button>
          <output aria-live="polite">{appearance.loading ? '读取设置中…' : appearance.processing ? '处理图片中…' : appearance.saving ? '保存中…' : appearance.error ? '请查看上方提示' : appearance.persistent ? '设置自动保存在本机' : '登录后可在本机保存设置'}</output>
        </div>
      </DialogContent>
    </Dialog>
  );
}
