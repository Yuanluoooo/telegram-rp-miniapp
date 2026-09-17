'use client';

import {
  type ReactNode,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Image from 'next/image';
import {
  ArrowLeft,
  Compass,
  Database,
  Heart,
  MessageCircle,
  Palette,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  User,
  WalletCards,
  Zap,
} from 'lucide-react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ConversationBranch } from '@/lib/message-branches';
import { CustomCharacterEditor } from './custom-character-editor';
import { CharacterIntroduction } from './character-introduction';
import { ChatAppearanceSettings, useChatAppearance } from './chat-appearance-settings';
import { publicCustomCharacter, type CustomCharacterData } from '@/lib/custom-character-profile';
import { fetchCustomCharacter } from '@/lib/custom-character-client';
import type { PublicCharacterProfile } from '@/lib/characters';
import type { RecentConversation as ConversationPreview } from '@/lib/chat-store';
import { currentTheatreLabel, conversationTimeLabel } from '@/lib/conversation-display';
import { readChatEvents } from '@/lib/chat-events';
import { CHAT_MODEL_OPTIONS, DEFAULT_CHAT_MODEL_OPTION, type ChatModelOption } from '@/lib/chat-model-options';
import { getTelegramHeaders, prepareTelegram } from '@/lib/telegram-client';
import { fetchChatResponse, fetchConversationJson, readChatError, settleChatInterruption, startConversationPolling } from '@/lib/conversation-recovery';

type ChatMessage = {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  time: string;
  delivery?: 'streaming' | 'complete' | 'unconfirmed';
};

type AppView = 'discover' | 'messages' | 'profile' | 'character' | 'chat';
type MessageRevision = { mode: 'edit' | 'regenerate'; targetMessageId: string; content: string;
  characterId: string; conversationId: string; conversationVersion: number };

type QuotaResponse = {
  userId: string;
  balance: number;
  messageCost: number;
  remainingMessages: number;
  status: string;
};

const rechargePlans = [
  { price: 6, credits: 66_666 },
  { price: 30, credits: 366_666 },
  { price: 68, credits: 966_666 },
  { price: 128, credits: 1_888_888, badge: '热门' },
  { price: 328, credits: 5_888_888 },
  { price: 648, credits: 11_888_888, badge: '最划算' },
] as const;

type RechargePlan = (typeof rechargePlans)[number];

const characterArtwork: Record<
  string,
  { src: string; objectPosition: string }
> = {
  'lin-lan': {
    src: '/characters/lin-lan.webp',
    objectPosition: '50% 28%',
  },
  'su-tao': {
    src: '/characters/su-tao.webp',
    objectPosition: '50% 27%',
  },
  'tang-yuan': {
    src: '/characters/tang-yuan.webp',
    objectPosition: '50% 26%',
  },
  'xu-fei': {
    src: '/characters/xu-fei.webp',
    objectPosition: '50% 25%',
  },
  'gu-wanqing': {
    src: '/characters/gu-wanqing.webp',
    objectPosition: '50% 27%',
  },
  'jiang-xia': {
    src: '/characters/jiang-xia.webp',
    objectPosition: '50% 25%',
  },
  'shen-zhiyi': { src: '/characters/shen-zhiyi.webp', objectPosition: '50% 25%' },
  'cheng-xingyao': { src: '/characters/cheng-xingyao.webp', objectPosition: '50% 25%' },
  'wen-tang': { src: '/characters/wen-tang.webp', objectPosition: '50% 25%' },
  'li-man': { src: '/characters/li-man.webp', objectPosition: '50% 25%' },
  'song-yuning': { src: '/characters/song-yuning.webp', objectPosition: '50% 25%' },
};

const initialMessages = (_character: PublicCharacterProfile): ChatMessage[] => [];

function nowLabel() {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

export function RoleplayApp({
  characters,
}: {
  characters: PublicCharacterProfile[];
}) {
  const firstCharacter = characters[0]!;
  const [view, setView] = useState<AppView>('discover');
  const [theatreLabel, setTheatreLabel] = useState('今日 · 晚间剧场');
  const [selected, setSelected] =
    useState<PublicCharacterProfile>(firstCharacter);
  const [messagesByCharacter, setMessagesByCharacter] = useState<
    Record<string, ChatMessage[]>
  >({
    [firstCharacter.id]: initialMessages(firstCharacter),
  });
  const [conversationIds, setConversationIds] = useState<
    Record<string, string>
  >({});
  const [conversationVersions, setConversationVersions] = useState<Record<string, number>>({});
  const [conversationReady, setConversationReady] = useState<Record<string, boolean>>({});
  const [pendingByCharacter, setPendingByCharacter] = useState<Record<string, boolean>>({});
  const [modelOptionsByCharacter, setModelOptionsByCharacter] = useState<Record<string, ChatModelOption>>({});
  const selectedModelOption = modelOptionsByCharacter[selected.id] ?? DEFAULT_CHAT_MODEL_OPTION;
  const [draft, setDraft] = useState('');
  const [isReplying, setIsReplying] = useState(false);
  const [isLoadingConversation, setIsLoadingConversation] = useState(false);
  const [replyPhase, setReplyPhase] = useState<'connecting' | 'thinking' | 'writing' | 'saving'>('connecting');
  const [replyingCharacterId, setReplyingCharacterId] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authState, setAuthState] = useState<'loading' | 'guest' | 'email' | 'telegram' | 'error'>('loading');
  const [authError, setAuthError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const viewerIdRef = useRef<string | null>(null);
  const [appearanceUserId, setAppearanceUserId] = useState<string | null>(null);
  const authenticated = authState === 'email' || authState === 'telegram';
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const appearance = useChatAppearance({ characterId: selected.id,
    userId: authenticated ? appearanceUserId : null, characterImage: characterArtwork[selected.id]?.src });
  const getAccountHeaders = useCallback(() => ({
    ...getTelegramHeaders(),
    ...(viewerIdRef.current ? { 'X-Muyu-User-Id': viewerIdRef.current } : {}),
  }), []);
  const [viewerLabel, setViewerLabel] = useState('你');
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [messageCost, setMessageCost] = useState(1_000);
  const [accountStatus, setAccountStatus] = useState<string | null>(null);
  const [quotaError, setQuotaError] = useState('');
  const [chatError, setChatError] = useState('');
  const [chatNotice, setChatNotice] = useState('');
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [conversationPreviews, setConversationPreviews] = useState<
    ConversationPreview[]
  >([]);
  const [conversationListStatus, setConversationListStatus] = useState<
    'idle' | 'loading' | 'ready' | 'error'
  >('idle');
  const [conversationListError, setConversationListError] = useState('');
  const [conversationSearch, setConversationSearch] = useState('');
  const [selectedRechargePlan, setSelectedRechargePlan] =
    useState<RechargePlan>(rechargePlans[0]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const quotaRequestRef = useRef(0);
  const conversationRequestRef = useRef(0);
  const conversationFetchRef = useRef(0);
  const conversationListRequestRef = useRef(0);
  const conversationListInFlightRef = useRef<number | null>(null);
  const [chatReturnView, setChatReturnView] = useState<'discover' | 'messages' | 'character'>('discover');
  const actionRef = useRef<{ kind: 'send' | 'reset' | 'branch'; characterId: string } | null>(null);
  const visibleCharacterRef = useRef(firstCharacter.id);
  const recoveryDraftRef = useRef<Record<string, { id: string; content: string }>>({});
  const interruptedTurnsRef = useRef<Record<string, { userId: string; assistantId: string; revision: boolean }>>({});
  const resetTargetRef = useRef<{ characterId: string; conversationId: string | null; conversationVersion: number } | null>(null);
  const hasPendingReply = pendingByCharacter[selected.id] ?? false;
  const readyToSend = conversationReady[selected.id] ?? false;
  const showingConversations = view === 'messages';
  const [customCharacter, setCustomCharacter] = useState<CustomCharacterData | null>(null);
  const [customStatus, setCustomStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [customError, setCustomError] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const customRequestRef = useRef(0);
  const messageEditDrafts = useRef<Record<string, string>>({});
  const [messageRevision, setMessageRevision] = useState<MessageRevision | null>(null);
  const [branchesByCharacter, setBranchesByCharacter] = useState<Record<string, ConversationBranch[]>>({});
  const [activeBranches, setActiveBranches] = useState<Record<string, string>>({});
  const allCharacters = useMemo(() => customCharacter ? [...characters, publicCustomCharacter(customCharacter)] : characters,
    [characters, customCharacter]);
  const searchTerm = conversationSearch.trim().toLocaleLowerCase();
  const visibleConversations = conversationPreviews.filter((conversation) =>
    `${conversation.characterName} ${conversation.lastMessage}`.toLocaleLowerCase().includes(searchTerm),
  );

  const messages = useMemo(
    () => messagesByCharacter[selected.id] ?? initialMessages(selected),
    [messagesByCharacter, selected],
  );

  const contactRechargeAdmin = useCallback(() => {
    const adminUrl = 'https://t.me/muyubar';
    const telegramWindow = window as Window & {
      Telegram?: { WebApp?: { openTelegramLink?: (url: string) => void } };
    };
    const openTelegramLink = telegramWindow.Telegram?.WebApp?.openTelegramLink;
    if (openTelegramLink) {
      openTelegramLink(adminUrl);
      return;
    }
    window.open(adminUrl, '_blank', 'noopener,noreferrer');
  }, []);

  const loadQuota = useCallback(async () => {
    const requestSequence = ++quotaRequestRef.current;
    try {
      const response = await fetch('/api/quota', {
        headers: getAccountHeaders(),
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) {
        if (response.status === 401) {
          // A full navigation clears all in-memory transcripts and pending UI.
          window.location.replace(getTelegramHeaders()['X-Telegram-Init-Data'] ? '/' : '/login');
          return;
        }
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (quotaRequestRef.current === requestSequence) {
          setQuotaError(body?.error || '暂时无法读取额度');
        }
        return;
      }
      const quota = (await response.json()) as QuotaResponse;
      if (quotaRequestRef.current !== requestSequence) return;
      if (viewerIdRef.current && quota.userId !== viewerIdRef.current) {
        window.location.replace('/');
        return;
      }
      setCreditBalance(quota.balance);
      setMessageCost(quota.messageCost);
      setAccountStatus(quota.status);
      setQuotaError('');
    } catch {
      if (quotaRequestRef.current === requestSequence) {
        setQuotaError('暂时无法读取额度');
      }
    }
  }, [getAccountHeaders]);

  const loadCustomCharacter = useCallback(async () => {
    if (!authenticated) return;
    const sequence = ++customRequestRef.current;
    setCustomStatus('loading'); setCustomError('');
    try {
      const data = await fetchCustomCharacter({
        headers: getAccountHeaders(), credentials: 'include', cache: 'no-store',
      });
      if (sequence !== customRequestRef.current) return;
      if (data.character !== null && (!data.character?.id || !Number.isSafeInteger(data.character.version))) throw new Error('角色资料不完整，请重新载入');
      setCustomCharacter(data.character); setCustomStatus('ready');
    } catch (error) {
      if (sequence !== customRequestRef.current) return;
      setCustomStatus('error'); setCustomError(error instanceof Error ? error.message : '读取自定义角色失败');
    }
  }, [authenticated, getAccountHeaders]);

  useEffect(() => {
    const requestEpoch = customRequestRef;
    // Auth changes reload private server data; this is not derived render state.
    // oxlint-disable-next-line react/react-compiler
    void loadCustomCharacter();
    return () => { requestEpoch.current++; };
  }, [loadCustomCharacter]);

  function openCustomEditor() {
    if (!authenticated) {
      if (authState === 'guest') window.location.assign('/login'); else setView('profile');
      return;
    }
    setCustomOpen(true);
    void loadCustomCharacter();
  }

  const loadConversationPreviews = useCallback(async () => {
    if (!authenticated || conversationListInFlightRef.current !== null) return;
    const requestSequence = ++conversationListRequestRef.current;
    conversationListInFlightRef.current = requestSequence;
    setConversationListStatus('loading');
    setConversationListError('');
    try {
      const data = await fetchConversationJson<{ conversations: ConversationPreview[] }>('/api/conversations', {
        headers: getAccountHeaders(),
        credentials: 'include',
        cache: 'no-store',
      });
      if (conversationListRequestRef.current !== requestSequence) return;
      if (!Array.isArray(data.conversations)) throw new Error('消息列表暂时不可用，请刷新重试');
      setConversationPreviews(data.conversations);
      setConversationListStatus('ready');
    } catch (error) {
      if (conversationListRequestRef.current !== requestSequence) return;
      setConversationPreviews([]);
      setConversationListError(
        error instanceof Error ? error.message : '消息暂时加载失败',
      );
      setConversationListStatus('error');
    } finally {
      if (conversationListInFlightRef.current === requestSequence) conversationListInFlightRef.current = null;
    }
  }, [getAccountHeaders, authenticated]);

  useEffect(() => {
    let cancelled = false;
    async function initializeAccount() {
      try {
        const webApp = await prepareTelegram();
        webApp?.ready?.();
        webApp?.expand?.();
        webApp?.setHeaderColor?.('#0d0f19');
        webApp?.setBackgroundColor?.('#080a12');
        const response = await fetch('/api/auth/session', {
          headers: getAccountHeaders(), credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error('登录服务暂时不可用，请刷新重试');
        const data = await response.json() as {
          authenticated: boolean;
          viewer: { id: string; displayName: string; authMethod: 'email' | 'telegram' } | null;
        };
        if (cancelled) return;
        if (!data.authenticated || !data.viewer) {
          if (webApp?.initData) throw new Error('Telegram 登录已失效，请关闭小程序后从机器人重新打开');
          setAuthState('guest');
          return;
        }
        viewerIdRef.current = data.viewer.id;
        setAppearanceUserId(data.viewer.id);
        setAuthState(data.viewer.authMethod);
        setViewerLabel(data.viewer.displayName.slice(0, 1));
        void loadQuota();
        if (data.viewer.authMethod === 'telegram') {
          void fetch('/api/admin/session', { headers: getAccountHeaders(), cache: 'no-store', signal: AbortSignal.timeout(15_000) })
            .then((adminResponse) => { if (!cancelled) setIsAdmin(adminResponse.ok); })
            .catch(() => { if (!cancelled) setIsAdmin(false); });
        }
      } catch (error) {
        if (!cancelled) {
          setAuthState('error');
          setAuthError(error instanceof Error ? error.message : '登录服务暂时不可用');
        }
      }
    }
    void initializeAccount();
    document.documentElement.classList.add('dark');
    return () => { cancelled = true; };
  }, [loadQuota, getAccountHeaders]);

  async function logout() {
    if (loggingOut || isReplying || isResetting) return;
    setLoggingOut(true);
    setAuthError('');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', headers: getAccountHeaders(), credentials: 'include', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error();
      window.location.replace('/');
    } catch {
      setAuthError('退出失败，请稍后重试');
      setLoggingOut(false);
    }
  }

  useEffect(() => {
    const syncTheatreLabel = () => setTheatreLabel(currentTheatreLabel());
    syncTheatreLabel();
    const timer = window.setInterval(syncTheatreLabel, 60_000);
    document.addEventListener('visibilitychange', syncTheatreLabel);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncTheatreLabel);
    };
  }, []);

  useEffect(() => {
    if (!showingConversations || !authenticated) return;
    const refresh = async () => {
      if (document.visibilityState === 'visible') await loadConversationPreviews();
    };
    void loadConversationPreviews();
    const stop = startConversationPolling(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      // A snapshot requested before a reset must not put the cleared row back.
      conversationListRequestRef.current += 1;
      conversationListInFlightRef.current = null;
    };
  }, [loadConversationPreviews, showingConversations, authenticated]);

  useEffect(() => {
    if (!authenticated) return;
    const timer = window.setInterval(() => void loadQuota(), 30_000);
    return () => window.clearInterval(timer);
  }, [loadQuota, authenticated]);

  useEffect(() => {
    const telegramWindow = window as Window & {
      Telegram?: {
        WebApp?: {
          BackButton?: {
            show: () => void;
            hide: () => void;
            onClick: (handler: () => void) => void;
            offClick: (handler: () => void) => void;
          };
        };
      };
    };
    const backButton = telegramWindow.Telegram?.WebApp?.BackButton;
    const handleBack = () => {
      if (appearanceOpen) { setAppearanceOpen(false); return; }
      if (messageRevision) { setMessageRevision(null); return; }
      if (customOpen) { setCustomOpen(false); return; }
      if (resetOpen) {
        setResetOpen(false);
        return;
      }
      if (rechargeOpen) {
        setRechargeOpen(false);
        return;
      }
      setView(view === 'chat' ? chatReturnView : 'discover');
    };
    if (view === 'chat' || view === 'character' || rechargeOpen || resetOpen || customOpen) {
      backButton?.show();
      backButton?.onClick(handleBack);
    } else {
      backButton?.hide();
    }
    return () => backButton?.offClick(handleBack);
  }, [rechargeOpen, resetOpen, customOpen, messageRevision, appearanceOpen, view, chatReturnView]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isReplying]);

  const loadConversation = useCallback(async (character: PublicCharacterProfile) => {
    if (actionRef.current?.characterId === character.id || visibleCharacterRef.current !== character.id) return;
    const requestSequence = ++conversationRequestRef.current;
    conversationFetchRef.current = requestSequence;
    setIsLoadingConversation(true);

    try {
      const interrupted = interruptedTurnsRef.current[character.id];
      let settled: Awaited<ReturnType<typeof settleChatInterruption>> | undefined;
      if (interrupted) {
        setChatNotice('回复连接已中断，正在确认保存和退款状态，请勿重复发送。');
        try { settled = await settleChatInterruption(character.id, interrupted.userId, getAccountHeaders()); }
        catch { /* Status polling retries this exact turn; never resend the model request. */ }
        if (requestSequence !== conversationRequestRef.current) return;
      }
      const data = await fetchConversationJson<{
        conversationVersion: number;
        pending: boolean;
        balance?: number;
        recovered?: boolean;
        conversation?: { id: string; activeBranchId?: string } | null;
        branches?: ConversationBranch[];
        messages?: Array<{
          id: string;
          role: 'assistant' | 'user';
          content: string;
          createdAt: number;
        }>;
      }>(`/api/conversations/latest?characterId=${encodeURIComponent(character.id)}`,
        { headers: getAccountHeaders(), credentials: 'include' });
      if (requestSequence !== conversationRequestRef.current) return;
      if (!Number.isSafeInteger(data.conversationVersion) || data.conversationVersion < 0 || typeof data.pending !== 'boolean') {
        throw new Error('会话版本不匹配，请重新打开小程序');
      }
      setConversationVersions((current) => ({ ...current, [character.id]: data.conversationVersion }));
      setBranchesByCharacter((current) => ({ ...current, [character.id]: data.branches ?? [] }));
      setActiveBranches((current) => ({ ...current, [character.id]: data.conversation?.activeBranchId ?? '' }));
      setPendingByCharacter((current) => ({ ...current, [character.id]: data.pending }));
      setConversationReady((current) => ({ ...current, [character.id]: true }));
      setChatError('');
      if (typeof data.balance === 'number') setCreditBalance(data.balance);
      if (data.recovered) setChatNotice('上次回复已超时，额度已退回，可以重新发送。');
      const recovery = recoveryDraftRef.current[character.id];
      if (interrupted && !data.pending) {
        const saved = data.messages?.some((message) => message.id === interrupted.assistantId);
        setChatNotice(saved ? '连接曾中断，回复已保存，可以继续对话。'
          : `本次回复未完成${settled?.refunded || data.recovered ? '，额度已退回' : ''}。${recovery ? '消息已放回输入框，可重新发送。' : '可以重新开始对话。'}`);
        delete interruptedTurnsRef.current[character.id];
      }
      if (recovery) {
        if (data.messages?.some((message) => message.id === recovery.id)) {
          delete recoveryDraftRef.current[character.id];
        } else if (!data.pending) {
          setDraft((current) => current || recovery.content);
          delete recoveryDraftRef.current[character.id];
        }
      }
      if (data.conversation?.id) {
        setConversationIds((current) => ({
          ...current,
          [character.id]: data.conversation!.id,
        }));
      } else {
        setConversationIds((current) => {
          const next = { ...current };
          delete next[character.id];
          return next;
        });
      }
      const serverMessages = data.messages;
      if (serverMessages) {
        setMessagesByCharacter((current) => ({
          ...current,
          [character.id]: [
            ...serverMessages.map((message) => ({
                id: message.id,
                role: message.role,
                content: message.content,
                time: new Intl.DateTimeFormat('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }).format(new Date(message.createdAt * 1000)),
              })),
            // A pending snapshot contains only committed history. Keep the
            // interrupted turn visible, explicitly unconfirmed, until settled.
            // A revision belongs to an uncommitted branch, not this active history.
            ...(data.pending && interrupted && !interrupted.revision ? (current[character.id] ?? []).filter((message) =>
              (message.id === interrupted.userId || message.id === interrupted.assistantId) &&
              !serverMessages.some((stored) => stored.id === message.id)) : []),
          ],
        }));
      }
    } catch (error) {
      if (requestSequence !== conversationRequestRef.current) return;
      setConversationReady((current) => ({ ...current, [character.id]: false }));
      setChatError(error instanceof Error ? error.message : '读取会话失败，请刷新会话');
    } finally {
      if (conversationFetchRef.current === requestSequence) conversationFetchRef.current = 0;
      if (requestSequence === conversationRequestRef.current) setIsLoadingConversation(false);
    }
  }, [getAccountHeaders]);

  const openCharacterProfile = useCallback((character: PublicCharacterProfile) => {
    if (actionRef.current?.kind === 'reset' || actionRef.current?.kind === 'branch') return;
    // Browsing a public profile must never fetch/create a conversation or call the model.
    conversationRequestRef.current += 1;
    visibleCharacterRef.current = character.id;
    setIsLoadingConversation(false);
    setMessageRevision(null);
    setAppearanceOpen(false);
    setSelected(character);
    setView('character');
    window.scrollTo?.({ top: 0, behavior: 'instant' });
  }, []);

  const openChat = useCallback(async (character: PublicCharacterProfile) => {
    if (!authenticated) {
      if (authState === 'guest') window.location.assign('/login');
      else setView('profile');
      return;
    }
    if (actionRef.current?.kind === 'reset' || actionRef.current?.kind === 'branch') return;
    setMessageRevision(null);
    visibleCharacterRef.current = character.id;
    conversationRequestRef.current += 1;
    setIsLoadingConversation(false);
    setChatError('');
    setChatNotice('');
    setSelected(character);
    setChatReturnView(view === 'messages' ? 'messages' : view === 'character' ? 'character' : 'discover');
    setView('chat');
    // Returning to an active stream must not replace its partial reply with DB history.
    await loadConversation(character);
  }, [loadConversation, authenticated, authState, view]);

  useEffect(() => {
    if (view !== 'chat' || (!hasPendingReply && readyToSend) || isReplying || isResetting) return;
    let stopped = false;
    const stop = startConversationPolling(async () => {
      if (actionRef.current || conversationFetchRef.current || visibleCharacterRef.current !== selected.id) return;
      if (interruptedTurnsRef.current[selected.id]) {
        await loadConversation(selected);
        return;
      }
      const sequence = conversationRequestRef.current;
      try {
        const state = await fetchConversationJson<{ pending: boolean; recovered: boolean; balance: number }>(
          `/api/conversations/status?characterId=${encodeURIComponent(selected.id)}`,
          { headers: getAccountHeaders(), credentials: 'include' },
        );
        if (stopped || actionRef.current || sequence !== conversationRequestRef.current) return;
        if (typeof state.pending !== 'boolean') throw new Error('会话状态不匹配，请重新打开小程序');
        setPendingByCharacter((current) => ({ ...current, [selected.id]: state.pending }));
        setCreditBalance(state.balance);
        setChatError('');
        if (state.recovered) setChatNotice('上次回复已超时，额度已退回，可以重新发送。');
        // Keep sending disabled until the full, versioned transcript arrives.
        if (!state.pending || !readyToSend) await loadConversation(selected);
      } catch (error) {
        if (stopped || sequence !== conversationRequestRef.current) return;
        setChatError(error instanceof Error ? error.message : '状态刷新失败，正在重试');
      }
    });
    return () => { stopped = true; stop(); };
  }, [view, hasPendingReply, readyToSend, isReplying, isResetting, selected, loadConversation, getAccountHeaders]);

  async function resetConversation() {
    if (actionRef.current || isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply) return;
    const character = selected;
    const target = resetTargetRef.current;
    if (!target || target.characterId !== character.id) return;
    actionRef.current = { kind: 'reset', characterId: character.id };
    conversationRequestRef.current += 1;
    setIsResetting(true);
    setResetError('');
    setChatError('');

    try {
      const response = await fetch('/api/conversations', {
        method: 'DELETE',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAccountHeaders(),
        },
        body: JSON.stringify(target),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error || `重置失败（${response.status}）`);
      }

      const result = await response.json() as { conversationVersion: number };
      if (!Number.isSafeInteger(result.conversationVersion)) throw new Error('请刷新会话确认重置结果');
      setConversationVersions((current) => ({ ...current, [character.id]: result.conversationVersion }));
      setPendingByCharacter((current) => ({ ...current, [character.id]: false }));
      delete recoveryDraftRef.current[character.id];

      conversationRequestRef.current += 1;
      setConversationIds((current) => {
        const next = { ...current };
        delete next[character.id];
        return next;
      });
      setMessagesByCharacter((current) => ({
        ...current,
        [character.id]: initialMessages(character),
      }));
      setConversationPreviews((current) =>
        current.filter((conversation) => conversation.characterId !== character.id),
      );
      setDraft('');
      setChatNotice(`已清空与${character.name}的历史，对话重新开始`);
      setResetOpen(false);
    } catch (error) {
      setResetError(
        error instanceof Error ? error.message : '重置失败，请稍后再试',
      );
    } finally {
      actionRef.current = null;
      setIsResetting(false);
      void loadConversation(character);
      void loadQuota();
    }
  }

  useEffect(() => {
    type ToolRegistration = {
      name: string;
      title: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
      execute: (input: unknown) => Promise<unknown>;
    };
    type ModelContext = {
      registerTool: (
        tool: ToolRegistration,
        options?: { signal?: AbortSignal },
      ) => void | Promise<void>;
    };
    const context = (document as Document & { modelContext?: ModelContext })
      .modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    void Promise.resolve(
      context.registerTool(
        {
          name: 'start_character_story',
          title: '开始角色故事',
          description:
            '从角色大厅选择一个角色，并在当前页面打开该角色的聊天故事。',
          inputSchema: {
            type: 'object',
            properties: {
              characterId: {
                type: 'string',
                enum: allCharacters.map((character) => character.id),
              },
            },
            required: ['characterId'],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          async execute(input) {
            const characterId =
              typeof input === 'object' &&
              input !== null &&
              'characterId' in input
                ? String(input.characterId)
                : '';
            const character = allCharacters.find(
              (candidate) => candidate.id === characterId,
            );
            if (!character) throw new Error('请选择有效的角色');
            await openChat(character);
            return {
              status: 'opened',
              characterId: character.id,
              characterName: character.name,
            };
          },
        },
        { signal: lifecycle.signal },
      ),
    ).catch(() => undefined);
    return () => lifecycle.abort();
  }, [allCharacters, openChat]);

  async function changeBranch(branchId: string) {
    if (actionRef.current || isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply) return;
    actionRef.current = { kind: 'branch', characterId: selected.id };
    conversationRequestRef.current++;
    setIsLoadingConversation(true); setChatError(''); setChatNotice('');
    try {
      await fetchConversationJson('/api/conversations/branch', { method: 'POST', credentials: 'include',
        headers: { ...getAccountHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId: selected.id, conversationId: conversationIds[selected.id],
          conversationVersion: conversationVersions[selected.id], branchId }),
      }, 20_000, { fallback: '切换失败，请刷新后重试', timeout: '切换超时，请刷新确认当前版本', readServerError: true });
    } catch (error) { setChatNotice(error instanceof Error ? error.message : '版本切换失败'); }
    finally { actionRef.current = null; await loadConversation(selected); }
  }

  function renderModelSelector(scope: 'composer' | 'revision') {
    const disabled = isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply;
    return (
      <fieldset className="chat-model-selector" disabled={disabled} data-scope={scope}>
        <legend className="sr-only">回复模型</legend>
        <span className="chat-model-caption" aria-hidden="true">回复模型</span>
        {CHAT_MODEL_OPTIONS.map(option => (
          <label className="chat-model-option" key={option.id}>
            <input type="radio" name={`chat-model-${scope}`} value={option.id}
              checked={selectedModelOption === option.id} disabled={disabled}
              onChange={() => {
                if (disabled || actionRef.current) return;
                setModelOptionsByCharacter(current => ({ ...current, [selected.id]: option.id }));
              }} />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
    );
  }

  async function submitMessage(event?: SyntheticEvent<HTMLFormElement>, isOpening = false, revision?: MessageRevision) {
    event?.preventDefault();
    const targetIndex = revision ? messages.findIndex(message => message.id === revision.targetMessageId) : -1;
    const sourceIndex = revision?.mode === 'regenerate' ? targetIndex - 1 : targetIndex;
    if (revision && (targetIndex < 0 || revision.characterId !== selected.id || revision.conversationId !== conversationIds[selected.id] ||
      revision.conversationVersion !== conversationVersions[selected.id])) {
      setMessageRevision(null); setChatNotice('会话已变化，请刷新后重新选择消息'); return;
    }
    if (revision) isOpening = revision.mode === 'regenerate' && sourceIndex < 0;
    const content = isOpening ? '' : revision ? revision.mode === 'edit' ? revision.content : messages[sourceIndex]?.content ?? '' : draft;
    if ((!isOpening && !content.trim()) || actionRef.current || isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply) return;
    if (accountStatus && accountStatus !== 'active') {
      setChatError('当前账号已暂停使用');
      return;
    }
    if (creditBalance !== null && creditBalance < messageCost) {
      setChatError(
        `额度不足，每条消息需要 ${messageCost.toLocaleString('zh-CN')} 额度`,
      );
      return;
    }

    const requestModelOption = selectedModelOption;
    actionRef.current = { kind: 'send', characterId: selected.id };
    if (revision?.mode === 'edit') messageEditDrafts.current[revision.targetMessageId] = content;
    setMessageRevision(null);
    conversationRequestRef.current += 1;
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      time: nowLabel(),
    };
    if (!isOpening && !revision) setDraft('');
    setChatNotice('');
    setIsReplying(true);
    setReplyPhase('connecting');
    setReplyingCharacterId(selected.id);
    setChatError('');
    setMessagesByCharacter((current) => ({
      ...current,
      [selected.id]: [
        ...(revision ? messages.slice(0, Math.max(0, sourceIndex)) : current[selected.id] ?? initialMessages(selected)),
        ...(isOpening ? [] : [userMessage]),
      ],
    }));

    let assistantMessageId = crypto.randomUUID();
    let receivedText = false;
    let accepted = false;
    let confirmedDone = false;
    let shouldRemoveOptimisticMessage = false;
    try {
      const response = await fetchChatResponse('/api/chat', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAccountHeaders(),
        },
        body: JSON.stringify({
          characterId: selected.id,
          conversationId: conversationIds[selected.id],
          conversationVersion: conversationVersions[selected.id],
          utcOffsetMinutes: -new Date().getTimezoneOffset(),
          content,
          modelOption: requestModelOption,
          mode: revision?.mode ?? (isOpening ? 'start' : 'chat'),
          ...(revision ? { targetMessageId: revision.targetMessageId } : {}),
          messageId: userMessage.id,
        }),
      });
      if (!response.ok) {
        const body = await readChatError(response);
        if (typeof body?.balance === 'number') {
          quotaRequestRef.current += 1;
          setCreditBalance(body.balance);
        }
        if (typeof body?.messageCost === 'number')
          setMessageCost(body.messageCost);
        shouldRemoveOptimisticMessage = true;
        throw new Error(body?.error || `发送失败（${response.status}）`);
      }
      if (!response.body) throw new Error('没有收到角色回复');

      for await (const event of readChatEvents(response.body)) {
        if (event.type === 'meta') {
          accepted = true;
          setConversationIds((current) => ({ ...current, [selected.id]: event.conversationId }));
          setConversationVersions((current) => ({ ...current, [selected.id]: event.conversationVersion }));
          assistantMessageId = event.messageId;
          quotaRequestRef.current += 1;
          setCreditBalance(event.balance);
          setMessageCost(event.messageCost);
        }
        if (event.type === 'status') setReplyPhase(event.phase);
        if (event.type === 'error') {
          if (typeof event.balance === 'number') {
            quotaRequestRef.current += 1;
            setCreditBalance(event.balance);
          }
          setMessageCost(event.messageCost);
          shouldRemoveOptimisticMessage = event.refunded;
          throw new Error(event.error);
        }
        if (event.type === 'delta' && event.text) {
          setReplyPhase('writing');
          if (!receivedText) {
            receivedText = true;
            const firstReply: ChatMessage = {
              id: assistantMessageId,
              role: 'assistant',
              content: event.text,
              time: nowLabel(),
              delivery: 'streaming',
            };
            setMessagesByCharacter((current) => ({
              ...current,
              [selected.id]: [...(current[selected.id] ?? []), firstReply],
            }));
          } else {
            setMessagesByCharacter((current) => ({
              ...current,
              [selected.id]: (current[selected.id] ?? []).map((message) =>
                message.id === assistantMessageId
                  ? { ...message, content: message.content + event.text }
                  : message,
              ),
            }));
          }
        }
        if (event.type === 'done') {
          confirmedDone = true;
          if (revision?.mode === 'edit') delete messageEditDrafts.current[revision.targetMessageId];
          setMessagesByCharacter((current) => ({
            ...current,
            [selected.id]: (current[selected.id] ?? []).map((message) =>
              message.id === assistantMessageId ? { ...message, delivery: 'complete' } : message,
            ),
          }));
        }
      }
      if (!receivedText) throw new Error('角色没有返回有效内容');
    } catch (error) {
      if (accepted && !confirmedDone && !shouldRemoveOptimisticMessage) {
        interruptedTurnsRef.current[selected.id] = { userId: userMessage.id, assistantId: assistantMessageId, revision: Boolean(revision) };
        setChatNotice('回复连接已中断，正在确认保存和退款状态，请勿重复发送。');
      } else {
        // Snapshot refresh may clear a transient read error, but must not hide
        // the actual stream failure behind a generic processing message.
        setChatNotice(error instanceof Error ? error.message : '本次回复未完成，请重试。');
      }
      if (!isOpening && !revision) recoveryDraftRef.current[selected.id] = { id: userMessage.id, content };
      setChatError(
        error instanceof Error ? error.message : '发送失败，请稍后再试',
      );
      if (shouldRemoveOptimisticMessage) {
        setMessagesByCharacter((current) => ({
          ...current,
          [selected.id]: (current[selected.id] ?? []).filter(
            (message) => message.id !== userMessage.id && message.id !== assistantMessageId,
          ),
        }));
      }
      if (shouldRemoveOptimisticMessage) {
        if (!isOpening && !revision && visibleCharacterRef.current === selected.id) setDraft((current) => current || content);
      } else {
        setMessagesByCharacter((current) => ({
          ...current,
          [selected.id]: (current[selected.id] ?? []).map((message) =>
            message.id === assistantMessageId ? { ...message, delivery: 'unconfirmed' } : message,
          ),
        }));
      }
      void loadQuota();
    } finally {
      actionRef.current = null;
      setIsReplying(false);
      setReplyingCharacterId(null);
      // Reconcile success, ambiguous EOF, or conflict; never automatically resend.
      void loadConversation(selected);
    }
  }

  if (view === 'character') {
    return <CharacterIntroduction character={selected} artwork={characterArtwork[selected.id]}
      onBack={() => setView('discover')} onStart={() => void openChat(selected)}
      hasConversation={Boolean(conversationIds[selected.id] || conversationPreviews.some(item => item.characterId === selected.id))}
      authenticated={authenticated} checkingAccount={authState === 'loading'} messageCost={messageCost} />;
  }

  if (view === 'chat') {
    return (
      <main className={`app-shell chat-shell${appearance.backgroundUrl ? ' chat-shell-personalized' : ''}`}>
        {appearance.backgroundUrl && <div className="chat-wallpaper" aria-hidden="true"
          style={{ backgroundImage: `url("${appearance.backgroundUrl}")` }}>
          <div style={{ backgroundColor: `rgba(10, 11, 18, ${appearance.overlayOpacity})` }} />
        </div>}
        <header className="chat-header">
          <Button
            aria-label={chatReturnView === 'character' ? '返回角色简介' : chatReturnView === 'discover' ? '返回角色大厅' : '返回消息列表'}
            className="rounded-full text-white/80 hover:bg-white/10"
            onClick={() => setView(chatReturnView)}
            size="icon-lg"
            variant="ghost"
          >
            <ArrowLeft />
          </Button>
          <Avatar className="h-10 w-10 border border-white/10" size="lg">
            <AvatarFallback
              className={`bg-gradient-to-br ${selected.accent} font-semibold text-white`}
            >
              {selected.monogram}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[15px] font-semibold text-white">
              {selected.name}
            </h1>
            <p className="flex items-center gap-1.5 text-[11px] text-emerald-300/80">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />{' '}
              正在等你
            </p>
          </div>
          <Button aria-label="聊天外观设置" title="聊天背景" variant="ghost" size="icon-lg"
            className="rounded-full text-white/70 hover:bg-white/10" onClick={() => setAppearanceOpen(true)}>
            <Palette />
          </Button>
          <Button
            aria-label={`重置与${selected.name}的对话`}
            className="rounded-full text-white/70 hover:bg-white/10"
            disabled={isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply}
            onClick={() => {
              setResetError('');
              resetTargetRef.current = { characterId: selected.id, conversationId: conversationIds[selected.id] ?? null,
                conversationVersion: conversationVersions[selected.id] };
              setResetOpen(true);
            }}
            size="icon-lg"
            title="重置对话"
            variant="ghost"
          >
            <RotateCcw />
          </Button>
        </header>

        <section
          aria-label={`与${selected.name}的聊天`}
          className="chat-thread"
        >
          <div className="scene-chip">
            <Sparkles className="h-3.5 w-3.5" />
            与{selected.name}的对话
          </div>
          {(branchesByCharacter[selected.id]?.length ?? 0) > 1 && <div className="branch-picker">
            <span>对话版本</span>
            <Select value={activeBranches[selected.id] || 'original'} disabled={isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply || Boolean(messageRevision)}
              onValueChange={(value) => { if (typeof value === 'string') void changeBranch(value === 'original' ? '' : value); }}>
              <SelectTrigger aria-label="切换对话版本" className="min-h-11"><SelectValue /></SelectTrigger>
              <SelectContent>{branchesByCharacter[selected.id].map((branch, index) => <SelectItem key={branch.id} value={branch.id || 'original'}>
                {branch.action === 'original' ? '原始版本' : `${branch.action === 'edit' ? '编辑' : '重生成'}版本 ${index}`}
              </SelectItem>)}</SelectContent>
            </Select>
          </div>}
          {messages.length === 0 && !isReplying && (
            <div className="mx-auto flex max-w-sm flex-col items-center gap-4 px-4 py-10 text-center">
              <p className="text-base leading-7 text-white/70">{selected.description}</p>
              <Button
                onClick={() => void submitMessage(undefined, true)}
                disabled={isLoadingConversation || isResetting || !readyToSend || hasPendingReply || (creditBalance !== null && creditBalance < messageCost)}
              >
                {isLoadingConversation ? '读取会话中…' : hasPendingReply ? '开场生成中…' : '开始对话'}
              </Button>
              <p className="text-sm text-white/50">生成开场消耗 {messageCost.toLocaleString('zh-CN')} 额度</p>
            </div>
          )}
          {hasPendingReply && !isReplying && (
            <p className="px-4 py-3 text-sm text-white/70" role="status">上一条回复仍在处理中，完成后会自动更新，请勿重复发送。</p>
          )}
          {messages.map((message) => (
            <article
              className={
                message.role === 'user'
                  ? 'message-row message-row-user'
                  : 'message-row'
              }
              key={message.id}
            >
              {message.role === 'assistant' && (
                <Avatar className="mt-1 h-7 w-7 border border-white/10">
                  <AvatarFallback
                    className={`bg-gradient-to-br ${selected.accent} text-[11px] text-white`}
                  >
                    {selected.monogram}
                  </AvatarFallback>
                </Avatar>
              )}
              <div>
                <div
                  className={
                    message.role === 'user'
                      ? 'bubble bubble-user'
                      : 'bubble bubble-character'
                  }
                >
                  {message.content.split('\n').map((line, index) => (
                    <p
                      className={index ? 'mt-2' : undefined}
                      key={`${message.id}-${index}`}
                    >
                      {line || '\u00a0'}
                    </p>
                  ))}
                </div>
                <p
                  className={
                    message.role === 'user'
                      ? 'message-time text-right'
                      : 'message-time'
                  }
                >
                  {message.time}
                  {message.delivery === 'unconfirmed' && ' · 未确认保存'}
                </p>
                {(!message.delivery || message.delivery === 'complete') && <div className={`message-actions ${message.role === 'user' ? 'justify-end' : ''}`}>
                  <button type="button" disabled={isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply}
                    aria-label={message.role === 'user' ? '编辑这条消息' : '重新生成这条回复'}
                    onClick={() => setMessageRevision({ mode: message.role === 'user' ? 'edit' : 'regenerate', targetMessageId: message.id,
                      content: message.role === 'user' ? messageEditDrafts.current[message.id] ?? message.content : '', characterId: selected.id,
                      conversationId: conversationIds[selected.id], conversationVersion: conversationVersions[selected.id] })}>
                    {message.role === 'user' ? '编辑' : '重新生成'}
                  </button>
                </div>}
              </div>
            </article>
          ))}
          {isReplying && replyingCharacterId === selected.id && (
            <div className="message-row">
              <Avatar className="mt-1 h-7 w-7 border border-white/10">
                <AvatarFallback
                  className={`bg-gradient-to-br ${selected.accent} text-[11px] text-white`}
                >
                  {selected.monogram}
                </AvatarFallback>
              </Avatar>
              <output className="flex items-center gap-2" aria-live="polite">
                <span className="typing-bubble" aria-hidden="true"><span /><span /><span /></span>
                <span className="text-sm text-white/60">
                  {{ connecting: '正在连接…', thinking: '正在思考…', writing: '正在回复…', saving: '正在保存…' }[replyPhase]}
                </span>
              </output>
            </div>
          )}
          <div ref={bottomRef} />
        </section>

        <div className="composer-wrap">
          {renderModelSelector('composer')}
          <div className="memory-line">
            <Zap className="h-3 w-3" />{' '}
            {creditBalance === null
              ? quotaError || '额度读取中…'
              : `可用 ${creditBalance.toLocaleString('zh-CN')} · 本条消耗 ${messageCost.toLocaleString('zh-CN')}`}
          </div>
          {chatError && (
            <p
              className="mb-2 rounded-xl border border-red-300/15 bg-red-300/5 px-3 py-2 text-xs leading-5 text-red-100"
              role="alert"
            >
              {chatError}
            </p>
          )}
          {(chatError || hasPendingReply) && !isReplying && (
            <Button variant="ghost" disabled={isLoadingConversation || isResetting}
              onClick={() => { setChatError(''); void loadConversation(selected); }}>刷新会话</Button>
          )}
          {chatNotice && (
            <output className="mb-2 rounded-xl border border-emerald-300/15 bg-emerald-300/5 px-3 py-2 text-xs leading-5 text-emerald-100">
              {chatNotice}
            </output>
          )}
          <form className="composer" onSubmit={(event) => void submitMessage(event)}>
            <Input
              aria-label="输入聊天内容"
              disabled={messages.length === 0 || isLoadingConversation || isReplying || isResetting || !readyToSend || hasPendingReply}
              className="h-12 flex-1 border-0 bg-transparent px-1 text-[15px] text-white shadow-none placeholder:text-white/32 focus-visible:ring-0"
              onChange={(event) => setDraft(event.target.value)}
              placeholder={
                creditBalance !== null && creditBalance < messageCost
                  ? '额度不足，暂时无法发送'
                  : '说点什么，让故事继续…'
              }
              value={draft}
            />
            <Button
              aria-label="发送消息"
              className="send-button rounded-full"
              disabled={
                !draft.trim() ||
                messages.length === 0 ||
                isLoadingConversation ||
                isResetting || !readyToSend || hasPendingReply ||
                isReplying ||
                (accountStatus !== null && accountStatus !== 'active') ||
                (creditBalance !== null && creditBalance < messageCost)
              }
              size="icon-lg"
              type="submit"
            >
              <Send />
            </Button>
          </form>
        </div>

        <Dialog open={Boolean(messageRevision)} onOpenChange={(open) => { if (!open) setMessageRevision(null); }}>
          <DialogContent className="max-h-[85dvh] overflow-y-auto border-white/10 bg-[#151a27] text-white sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{messageRevision?.mode === 'edit' ? '编辑消息并重新生成' : '重新生成这条回复？'}</DialogTitle>
              <DialogDescription>新回复会形成独立版本，原来的回复和后续聊天会保留，可从“对话版本”切回。生成成功后才切换，失败保留旧版本。</DialogDescription>
            </DialogHeader>
            {renderModelSelector('revision')}
            {messageRevision?.mode === 'edit' && <label htmlFor="message-revision-content" className="grid gap-2 text-sm">消息内容
              <Textarea id="message-revision-content" aria-label="编辑消息内容" className="min-h-36 text-base" maxLength={4000} value={messageRevision.content}
                onChange={(event) => setMessageRevision(current => current ? { ...current, content: event.target.value } : null)} />
            </label>}
            <p className="text-sm text-white/65">本次生成消耗 {messageCost.toLocaleString('zh-CN')} 额度；失败按现有规则退款。切换已有版本免费。</p>
            {creditBalance !== null && creditBalance < messageCost && <p role="alert" className="text-sm text-red-300">额度不足，请充值后再生成。原对话不受影响。</p>}
            <div className="flex justify-end gap-3">
              <Button variant="outline" onClick={() => setMessageRevision(null)}>取消</Button>
              <Button disabled={!messageRevision || (messageRevision.mode === 'edit' && !messageRevision.content.trim()) || isReplying || isResetting || isLoadingConversation || !readyToSend || hasPendingReply || (creditBalance !== null && creditBalance < messageCost)}
                onClick={() => { if (messageRevision) void submitMessage(undefined, false, messageRevision); }}>确认生成</Button>
            </div>
          </DialogContent>
        </Dialog>
        <AlertDialog
          onOpenChange={(open) => {
            if (!isResetting) setResetOpen(open);
          }}
          open={resetOpen}
        >
          <AlertDialogContent className="reset-dialog">
            <AlertDialogHeader>
              <AlertDialogTitle>重置与{selected.name}的对话？</AlertDialogTitle>
              <AlertDialogDescription className="reset-dialog-description">
                这会永久清空你与该角色的全部聊天记录，并从角色的开场重新开始。已经消耗的额度不会退回。
              </AlertDialogDescription>
            </AlertDialogHeader>
            {resetError && (
              <p className="reset-dialog-error" role="alert">
                {resetError}
              </p>
            )}
            <AlertDialogFooter className="reset-dialog-footer">
              <AlertDialogCancel disabled={isResetting}>取消</AlertDialogCancel>
              <AlertDialogAction
                className="reset-dialog-action"
                disabled={isResetting || isReplying || isLoadingConversation || !readyToSend || hasPendingReply}
                onClick={resetConversation}
                type="button"
              >
                {isResetting ? '正在重置…' : '确认重置'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <ChatAppearanceSettings open={appearanceOpen} onOpenChange={setAppearanceOpen}
          appearance={appearance} characterName={selected.name} />
      </main>
    );
  }

  return (
    <main className="app-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />

      {showingConversations ? (
        <section className="inbox-panel" aria-labelledby="inbox-title">
          <header className="inbox-header">
            <div>
              <p className="eyebrow">慕语 · 你的对话</p>
              <h1 id="inbox-title">消息</h1>
            </div>
            {authenticated && (
              <Button aria-label="刷新消息列表" variant="ghost" className="inbox-refresh"
                disabled={conversationListStatus === 'loading'} onClick={() => void loadConversationPreviews()}>
                <RotateCcw className={conversationListStatus === 'loading' ? 'animate-spin' : ''} />
                <span>{conversationListStatus === 'loading' ? '更新中' : '刷新'}</span>
              </Button>
            )}
          </header>
          {!authenticated ? (
            <div className="inbox-state">
              <MessageCircle aria-hidden="true" />
              <h2>{authState === 'guest' ? '登录后查看消息' : authState === 'loading' ? '正在验证登录状态…' : '暂时无法读取账号'}</h2>
              <p>{authState === 'guest' ? '和角色聊过的故事，会保存在这里。' : authState === 'error' ? authError : '请稍候'}</p>
              {authState === 'guest' && <Button onClick={() => window.location.assign('/login')}>邮箱注册／登录</Button>}
              {authState === 'error' && <Button onClick={() => window.location.reload()}>刷新登录状态</Button>}
            </div>
          ) : (
            <>
              <div className="inbox-search">
                <Search aria-hidden="true" />
                <Input aria-label="搜索对话" placeholder="搜索角色或最近消息" value={conversationSearch}
                  onChange={(event) => setConversationSearch(event.target.value)} />
              </div>
              {conversationListStatus === 'error' ? (
                <div className="inbox-state" role="alert">
                  <MessageCircle aria-hidden="true" /><h2>消息暂时加载失败</h2>
                  <p>{conversationListError}</p>
                  <Button onClick={() => void loadConversationPreviews()}>重新加载</Button>
                </div>
              ) : conversationPreviews.length === 0 && conversationListStatus !== 'ready' ? (
                <div className="inbox-state" aria-live="polite"><RotateCcw className="animate-spin" aria-hidden="true" /><p>正在读取你的对话…</p></div>
              ) : conversationPreviews.length === 0 ? (
                <div className="inbox-state">
                  <MessageCircle aria-hidden="true" /><h2>还没有开始的对话</h2>
                  <p>选择一个角色，开始你们的第一段故事。</p>
                  <Button onClick={() => setView('discover')}>去发现角色</Button>
                </div>
              ) : visibleConversations.length === 0 ? (
                <div className="inbox-state"><Search aria-hidden="true" /><h2>没有找到相关对话</h2>
                  <Button variant="secondary" onClick={() => setConversationSearch('')}>清除搜索</Button></div>
              ) : (
                <ul className="inbox-list" aria-label="已聊角色" aria-busy={conversationListStatus === 'loading'}>
                  {visibleConversations.map((conversation) => {
                    const character = allCharacters.find((item) => item.id === conversation.characterId);
                    const available = conversation.available && Boolean(character);
                    const name = conversation.characterName;
                    return (
                      <li key={conversation.characterId}>
                        <button className="inbox-row" type="button" disabled={!available}
                          aria-label={available ? `继续与${name}的对话` : `${name}，角色暂不可用`}
                          onClick={() => { if (available && character) void openChat(character); }}>
                          <span className={`inbox-avatar bg-gradient-to-br ${character?.accent ?? ''}`}>
                            {character ? <CharacterArtwork character={character} compact /> : name.slice(0, 1)}
                          </span>
                          <span className="inbox-copy">
                            <span className="inbox-row-heading"><strong>{name}</strong>
                              <time dateTime={new Date(conversation.lastMessageAt * 1_000).toISOString()}>{conversationTimeLabel(conversation.lastMessageAt)}</time>
                            </span>
                            <span className="inbox-preview">{conversation.lastMessage
                              ? `${conversation.lastMessageRole === 'user' ? '你：' : ''}${conversation.lastMessage}`
                              : conversation.pending ? '正在生成开场…' : '点击继续对话'}</span>
                            {!available ? <span className="inbox-note">{conversation.available ? '角色资料已更新，请刷新页面后继续' : '角色已下架，暂不能继续对话'}</span>
                              : conversation.pending ? <span className="inbox-note inbox-pending">回复处理中…</span> : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>
      ) : (
      <>
      <header className="home-header">
        <div>
          <p className="eyebrow">{theatreLabel}</p>
          <h1>今晚，想进入谁的故事？</h1>
        </div>
        <button
          aria-label="查看个人资料"
          className="profile-orb"
          onClick={() => setView('profile')}
        >
          <span>{viewerLabel}</span>
          <i />
        </button>
      </header>

      <section className="usage-card" aria-label="可用额度">
        <div className="usage-icon">
          <Zap className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-4">
            <p className="text-[12px] font-medium text-white/78">可用额度</p>
            <p className="text-[11px] text-white/45">
              {creditBalance === null
                ? authState === 'guest' ? '登录领取 4,000 额度' : authError || quotaError || '读取中…'
                : `还可发送 ${Math.floor(creditBalance / messageCost)} 条`}
            </p>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/8">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#ff9d7a] to-[#ffd08a] transition-[width]"
              style={{
                width: `${Math.min(100, Math.max(0, ((creditBalance ?? 0) / 4_000) * 100))}%`,
              }}
            />
          </div>
        </div>
        <div className="usage-actions">
          <span className="usage-balance">
            {creditBalance === null
              ? '—'
              : creditBalance.toLocaleString('zh-CN')}
          </span>
          <button
            className="recharge-entry"
            onClick={() => authenticated ? setRechargeOpen(true) : authState === 'guest' ? window.location.assign('/login') : setView('profile')}
            type="button"
          >
            {authenticated ? '充值' : '登录'}
          </button>
        </div>
      </section>

      <section className="content-section" aria-label="自定义角色">
        <div className="custom-role-card">
          <div className="custom-role-heading"><span className="custom-role-icon"><Plus aria-hidden="true" /></span>
            <div><h2>{customCharacter?.name ?? '空白角色卡'}</h2><p>{customCharacter ? '你的专属角色 · 仅自己可见' : '从名字到故事，都由你来定义'}</p></div>
          </div>
          <div className="custom-role-actions">
            {customCharacter && <Button onClick={() => openCharacterProfile(publicCustomCharacter(customCharacter))}>查看角色</Button>}
            <Button variant={customCharacter ? 'outline' : 'default'} onClick={openCustomEditor}>{customCharacter ? '编辑角色设定' : '自定义角色'}</Button>
          </div>
          {customStatus === 'error' && <p role="alert" className="mt-3 text-sm text-red-300">{customError}</p>}
        </div>
      </section>

      <section className="content-section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">为你开场</p>
            <h2>编辑精选</h2>
          </div>
          <Button
            aria-label="搜索角色"
            className="glass-icon"
            size="icon"
            variant="ghost"
          >
            <Search />
          </Button>
        </div>

        <button
          className="featured-card"
          aria-label={`查看${characters[0].name}的角色简介`}
          onClick={() => openCharacterProfile(characters[0])}
        >
          <div className="featured-art">
            <CharacterArtwork character={characters[0]} featured />
            <span className="featured-noise" />
          </div>
          <div className="featured-copy">
            <div className="flex items-center gap-2">
              <span className="live-dot" />
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#ffc5ad]">
                本周热演
              </span>
            </div>
            <h3>{characters[0].name}</h3>
            <p className="featured-subtitle">{characters[0].subtitle}</p>
            <p className="featured-description">{characters[0].description}</p>
            <div className="featured-footer">
              <span>
                <MessageCircle className="h-3.5 w-3.5" /> {characters[0].chats}{' '}
                人聊过
              </span>
              <span className="start-pill">
                查看角色 <span>→</span>
              </span>
            </div>
          </div>
        </button>
      </section>

      <section className="content-section pb-28">
        <div className="section-heading">
          <div>
            <p className="eyebrow">不同的世界</p>
            <h2>正在流行</h2>
          </div>
          <Button
            className="text-xs text-white/48 hover:bg-white/5 hover:text-white"
            variant="ghost"
          >
            查看全部
          </Button>
        </div>
        <div className="character-grid">
          {characters.slice(1).map((character) => (
            <article className="character-card" key={character.id}>
              <button
                aria-label={`查看${character.name}的角色简介`}
                className="character-main"
                onClick={() => openCharacterProfile(character)}
              >
                <div
                  className={`character-art bg-gradient-to-br ${character.accent}`}
                >
                  <CharacterArtwork character={character} />
                </div>
                <div className="character-copy">
                  <h3>{character.name}</h3>
                  <p>{character.subtitle}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {character.tags.map((tag) => (
                      <span className="tag" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              </button>
              <button
                aria-label={`收藏${character.name}`}
                className="heart-button"
              >
                <Heart className="h-3.5 w-3.5" />
              </button>
            </article>
          ))}
        </div>
      </section>

      </>
      )}
      <nav aria-label="主导航" className="bottom-nav">
        <NavItem
          active={view === 'discover'}
          icon={<Compass />}
          label="发现"
          onClick={() => setView('discover')}
        />
        <button aria-label="自定义角色" title="自定义角色" className="nav-create" onClick={openCustomEditor}>
          <Sparkles />
        </button>
        <NavItem
          active={view === 'messages'}
          icon={<MessageCircle />}
          label="消息"
          onClick={() => setView('messages')}
        />
        <NavItem
          active={view === 'profile'}
          icon={<User />}
          label="我的"
          onClick={() => setView('profile')}
        />
      </nav>

      {customOpen && <CustomCharacterEditor character={customCharacter} status={customStatus} error={customError}
        getHeaders={getAccountHeaders} onReload={() => void loadCustomCharacter()} onClose={() => setCustomOpen(false)}
        onSaved={(character) => {
          customRequestRef.current++;
          setCustomCharacter(character); setCustomStatus('ready'); setCustomOpen(false);
          openCharacterProfile(publicCustomCharacter(character));
        }} />}

      <Dialog onOpenChange={setRechargeOpen} open={rechargeOpen}>
        <DialogContent className="recharge-dialog">
          <DialogHeader className="recharge-dialog-header">
            <div className="recharge-heading-icon">
              <WalletCards />
            </div>
            <p className="eyebrow mt-2">额度中心</p>
            <DialogTitle className="recharge-title">充值额度</DialogTitle>
            <DialogDescription className="recharge-intro">
              选择充值档位后，联系管理员完成充值。
            </DialogDescription>
          </DialogHeader>
          <div className="recharge-grid">
            {rechargePlans.map((plan) => {
              const active = selectedRechargePlan.price === plan.price;
              return (
                <button
                  aria-label={`选择 ${plan.price} 元，${plan.credits.toLocaleString('zh-CN')} 额度`}
                  aria-pressed={active}
                  className={
                    active
                      ? 'recharge-plan recharge-plan-active'
                      : 'recharge-plan'
                  }
                  key={plan.price}
                  onClick={() => setSelectedRechargePlan(plan)}
                  type="button"
                >
                  {'badge' in plan && plan.badge ? (
                    <span className="recharge-badge">{plan.badge}</span>
                  ) : null}
                  <span className="recharge-price">¥{plan.price}</span>
                  <strong>{plan.credits.toLocaleString('zh-CN')}</strong>
                  <span className="recharge-credit-label">额度</span>
                </button>
              );
            })}
          </div>
          <div className="recharge-summary">
            已选择 ¥{selectedRechargePlan.price}，获得{' '}
            {selectedRechargePlan.credits.toLocaleString('zh-CN')} 额度
          </div>
          <Button
            className="recharge-contact h-11 w-full rounded-xl"
            onClick={contactRechargeAdmin}
          >
            <WalletCards /> 联系管理员充值
          </Button>
          <p className="recharge-admin-note">
            充值请联系管理员 <strong>@muyubar</strong>
          </p>
        </DialogContent>
      </Dialog>

      {view === 'profile' && (
        <div className="overlay-panel">
          <div className="overlay-card">
            <Button
              aria-label="关闭"
              className="absolute right-4 top-4 rounded-full"
              onClick={() => setView('discover')}
              size="icon"
              variant="ghost"
            >
              <ArrowLeft />
            </Button>
            <div className="profile-large">{viewerLabel}</div>
            <p className="eyebrow mt-5">抢先体验</p>
            <h2>你的故事档案</h2>
            <p>
              {!authenticated
                  ? authState === 'guest' ? '使用邮箱验证码注册／登录，无需 Telegram 账号。' : authError || '正在验证登录状态…'
                  : creditBalance === null
                  ? quotaError || '正在读取你的账号与额度。'
                  : `当前可用 ${creditBalance.toLocaleString('zh-CN')} 额度，每发送一条消息消耗 ${messageCost.toLocaleString('zh-CN')}。`}
            </p>
            <div className="mt-6 grid gap-2">
              {view === 'profile' && authenticated && (
                <Button
                  className="h-10 w-full rounded-xl"
                  onClick={() => setRechargeOpen(true)}
                  variant="secondary"
                >
                  <WalletCards /> 充值额度
                </Button>
              )}
              {view === 'profile' && authState === 'guest' && (
                <Button className="h-10 w-full rounded-xl" onClick={() => window.location.assign('/login')}>邮箱注册／登录</Button>
              )}
              {view === 'profile' && authState === 'guest' && (
                <a className="py-2 text-sm text-[#ffbc9b]" href="https://t.me/ahappydog_bot?startapp">在 Telegram 中打开</a>
              )}
              {view === 'profile' && authState === 'error' && (
                <Button className="h-10 w-full rounded-xl" onClick={() => window.location.reload()}>刷新登录状态</Button>
              )}
              {view === 'profile' && authState === 'email' && (
                <>
                  <p className="text-sm text-white/60">当前使用邮箱账号</p>
                  <Button className="h-10 w-full rounded-xl" variant="outline" disabled={loggingOut || isReplying || isResetting} onClick={logout}>
                    {loggingOut ? '退出中…' : '退出登录'}
                  </Button>
                  {authError && <p role="alert" className="text-sm text-red-300">{authError}</p>}
                </>
              )}
              {view === 'profile' && isAdmin && (
                <Button
                  className="h-10 w-full rounded-xl"
                  onClick={() => window.location.assign('/admin')}
                  variant="secondary"
                >
                  <Database /> 数据后台
                </Button>
              )}
              <Button
                className="h-10 w-full rounded-xl"
                onClick={() => setView('discover')}
              >
                返回发现
              </Button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function CharacterArtwork({
  character,
  featured = false,
  compact = false,
}: {
  character: PublicCharacterProfile;
  featured?: boolean;
  compact?: boolean;
}) {
  const artwork = characterArtwork[character.id];
  const [imageFailed, setImageFailed] = useState(false);
  if (!artwork || imageFailed) {
    return (
      <span className={featured ? 'featured-monogram' : 'character-letter'}>
        {character.monogram}
      </span>
    );
  }

  return (
    <Image
      alt=""
      className={featured ? 'featured-image' : 'character-image'}
      fill
      onError={() => setImageFailed(true)}
      priority={featured}
      sizes={
        compact ? '56px' : featured
          ? '(max-width: 520px) 42vw, (max-width: 760px) 43vw, 327px'
          : '(max-width: 520px) 46vw, (max-width: 760px) 31vw, 230px'
      }
      src={artwork.src}
      style={{ objectPosition: artwork.objectPosition }}
    />
  );
}

function NavItem({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className={active ? 'nav-item nav-item-active' : 'nav-item'}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
