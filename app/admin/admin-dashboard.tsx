'use client';

import {
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Database,
  FileClock,
  MessagesSquare,
  Pencil,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  Users,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { prepareTelegram } from '@/lib/telegram-client';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

type SectionKey =
  | 'users'
  | 'characters'
  | 'conversations'
  | 'messages'
  | 'usage_ledger'
  | 'payments'
  | 'reports'
  | 'admin_audit_logs';

type DataRow = Record<string, unknown> & { id: string };

type Overview = {
  admin: { id: string; displayName: string; username: string | null };
  stats: Record<string, number>;
  generatedAt: number;
};

type RecordsResponse = {
  table: SectionKey;
  columns: readonly string[];
  editableFields: string[];
  rows: DataRow[];
  total: number;
  limit: number;
  offset: number;
};

type FieldSpec = {
  key: string;
  label: string;
  kind?: 'input' | 'number' | 'textarea' | 'select';
  options?: Array<{ value: string; label: string }>;
  help?: string;
};

const SECTIONS: Array<{ key: SectionKey; label: string }> = [
  { key: 'users', label: '用户' },
  { key: 'characters', label: '角色' },
  { key: 'conversations', label: '会话' },
  { key: 'messages', label: '消息' },
  { key: 'usage_ledger', label: '额度流水' },
  { key: 'payments', label: '支付' },
  { key: 'reports', label: '举报' },
  { key: 'admin_audit_logs', label: '操作记录' },
];

const FIELD_LABELS: Record<string, string> = {
  id: 'ID',
  request_id: '请求 ID',
  request_fingerprint: '请求指纹',
  telegram_user_id: 'Telegram ID',
  admin_telegram_user_id: '管理员 ID',
  display_name: '名称',
  email: '注册邮箱',
  username: '用户名',
  locale: '语言',
  status: '状态',
  credit_balance: '可用额度',
  slug: '标识',
  name: '角色名',
  subtitle: '副标题',
  description: '简介',
  system_prompt: '系统提示词',
  first_message: '开场白',
  tags_json: '标签',
  chat_count: '聊天数',
  user_id: '用户 ID',
  character_id: '角色 ID',
  character_name: '角色',
  title: '标题',
  summary: '摘要',
  last_message_at: '最近消息',
  conversation_id: '会话 ID',
  role: '发送方',
  content: '内容',
  model: '模型',
  prompt_tokens: '输入 Token',
  completion_tokens: '输出 Token',
  type: '类型',
  amount: '数量',
  reference_id: '关联 ID',
  balance_after: '变更后余额',
  telegram_charge_id: 'Telegram 支付 ID',
  stars: 'Stars',
  message_id: '消息 ID',
  reason: '原因',
  action: '操作',
  table_name: '数据表',
  record_id: '记录 ID',
  before_json: '修改前',
  after_json: '修改后',
  created_at: '创建时间',
  updated_at: '更新时间',
};

const STATUS_OPTIONS = {
  users: [
    { value: 'active', label: '正常' },
    { value: 'suspended', label: '暂停' },
    { value: 'banned', label: '封禁' },
  ],
  characters: [
    { value: 'draft', label: '草稿' },
    { value: 'published', label: '已发布' },
    { value: 'archived', label: '已归档' },
  ],
  messages: [
    { value: 'processing', label: '生成中（暂不展示）' },
    { value: 'complete', label: '正常' },
    { value: 'failed', label: '发送失败（不展示）' },
    { value: 'flagged', label: '已标记（暂不展示）' },
    { value: 'hidden', label: '已隐藏' },
  ],
  reports: [
    { value: 'open', label: '待处理' },
    { value: 'reviewing', label: '处理中' },
    { value: 'resolved', label: '已解决' },
    { value: 'dismissed', label: '已忽略' },
  ],
};

const EDIT_FIELDS: Partial<Record<SectionKey, FieldSpec[]>> = {
  users: [
    {
      key: 'credit_balance',
      label: '可用额度',
      kind: 'number',
      help: '填写修改后的总额度（0～10 亿）；保存后会自动写入额度流水。',
    },
    {
      key: 'status',
      label: '用户状态',
      kind: 'select',
      options: STATUS_OPTIONS.users,
    },
  ],
  characters: [
    { key: 'name', label: '角色名' },
    { key: 'subtitle', label: '副标题' },
    { key: 'description', label: '简介', kind: 'textarea' },
    {
      key: 'system_prompt',
      label: '系统提示词',
      kind: 'textarea',
      help: '这会改变角色后续回复方式，请勿写入任何密钥。',
    },
    { key: 'first_message', label: '开场白', kind: 'textarea' },
    { key: 'tags_json', label: '标签 JSON', help: '例如：["都市", "慢热"]' },
    {
      key: 'status',
      label: '角色状态',
      kind: 'select',
      options: STATUS_OPTIONS.characters,
    },
  ],
  conversations: [
    { key: 'title', label: '会话标题' },
    { key: 'summary', label: '会话摘要', kind: 'textarea' },
  ],
  messages: [
    {
      key: 'content',
      label: '消息内容',
      kind: 'textarea',
      help: '修改内容会影响后续对话上下文。',
    },
    {
      key: 'status',
      label: '消息状态',
      kind: 'select',
      options: STATUS_OPTIONS.messages,
      help: '“已标记”和“已隐藏”都会从用户界面及后续模型上下文中移除。',
    },
  ],
  reports: [
    {
      key: 'status',
      label: '处理状态',
      kind: 'select',
      options: STATUS_OPTIONS.reports,
    },
  ],
};

const DATE_FIELDS = new Set(['created_at', 'updated_at', 'last_message_at']);
const LONG_FIELDS = new Set([
  'description',
  'system_prompt',
  'first_message',
  'summary',
  'content',
  'reason',
  'before_json',
  'after_json',
]);
const MONO_FIELDS = new Set([
  'id',
  'request_id',
  'telegram_user_id',
  'admin_telegram_user_id',
  'user_id',
  'character_id',
  'conversation_id',
  'message_id',
  'record_id',
  'reference_id',
  'telegram_charge_id',
]);

function adminHeaders(initData: string, json = false) {
  const headers: Record<string, string> = { 'X-Telegram-Init-Data': initData };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

async function responseError(response: Response) {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error || `请求失败（${response.status}）`;
  } catch {
    return `请求失败（${response.status}）`;
  }
}

function displayValue(field: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  if (DATE_FIELDS.has(field) && typeof value === 'number') {
    return new Intl.DateTimeFormat('zh-CN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      hour12: false,
    }).format(new Date(value * 1000));
  }
  if (typeof value === 'string')
    return field === 'username' ? `@${value}` : value;
  if (
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'boolean'
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '无法显示';
  }
}

function CellValue({ field, value }: { field: string; value: unknown }) {
  const text = displayValue(field, value);
  if (field === 'email') {
    return (
      <span className="block min-w-40 max-w-80 select-text break-all whitespace-normal text-white/76" dir="ltr" title={text}>
        {text}
      </span>
    );
  }
  if (field === 'status') {
    return (
      <span className="inline-flex rounded-full border border-white/10 bg-white/5 px-2 py-1 text-xs text-white/76">
        {text}
      </span>
    );
  }
  if (LONG_FIELDS.has(field) && text.length > 80) {
    return (
      <details className="group min-w-[280px] max-w-[520px] whitespace-normal">
        <summary className="cursor-pointer list-none leading-6 text-white/72 group-open:hidden">
          {text.slice(0, 80)}… <span className="text-[#f0a17e]">展开</span>
        </summary>
        <p className="m-0 max-h-72 overflow-y-auto whitespace-pre-wrap leading-6 text-white/78">
          {text}
        </p>
      </details>
    );
  }
  return (
    <span
      className={
        MONO_FIELDS.has(field)
          ? 'font-mono text-xs text-white/62'
          : 'text-white/76'
      }
      title={text}
    >
      {MONO_FIELDS.has(field) && text.length > 26
        ? `${text.slice(0, 12)}…${text.slice(-8)}`
        : text}
    </span>
  );
}

export function AdminDashboard() {
  const [initData, setInitData] = useState('');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [section, setSection] = useState<SectionKey>('users');
  const [records, setRecords] = useState<RecordsResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [gateError, setGateError] = useState('');
  const [dataError, setDataError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncingCharacters, setSyncingCharacters] = useState(false);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<DataRow | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    const goBack = () => window.location.assign('/');
    void prepareTelegram().then((webApp) => {
      if (cancelled) return;
      webApp?.ready?.();
      webApp?.expand?.();
      webApp?.setHeaderColor?.('#0b0e17');
      webApp?.setBackgroundColor?.('#080a12');
      webApp?.BackButton?.show();
      webApp?.BackButton?.onClick(goBack);
      cleanup = () => { webApp?.BackButton?.offClick(goBack); webApp?.BackButton?.hide(); };
      if (!webApp?.initData) throw new Error('请从 Telegram 的 @ahappydog_bot 打开小程序，再从「我的」进入后台。');
      setInitData(webApp.initData);
    }).catch((error) => {
      if (!cancelled) { setGateError(error instanceof Error ? error.message : '登录组件加载失败'); setLoading(false); }
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  const loadOverview = useCallback(async () => {
    if (!initData) return;
    try {
      const response = await fetch('/api/admin/overview', {
        headers: adminHeaders(initData),
        cache: 'no-store',
      });
      if (!response.ok) {
        setGateError(await responseError(response));
        return;
      }
      setOverview((await response.json()) as Overview);
      setGateError('');
    } catch {
      setGateError('后台暂时无法连接，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, [initData]);

  const loadRecords = useCallback(async () => {
    if (!initData || !overview) return;
    setDataError('');
    try {
      const response = await fetch(
        `/api/admin/records?table=${encodeURIComponent(section)}&offset=${offset}`,
        { headers: adminHeaders(initData), cache: 'no-store' },
      );
      if (!response.ok) {
        setDataError(await responseError(response));
        return;
      }
      setRecords((await response.json()) as RecordsResponse);
    } catch {
      setDataError('读取数据失败，请稍后重试');
    }
  }, [initData, offset, overview, section]);

  useEffect(() => {
    void Promise.resolve().then(loadOverview);
  }, [loadOverview]);

  useEffect(() => {
    void Promise.resolve().then(loadRecords);
  }, [loadRecords]);

  const editors = useMemo(() => {
    const allowed = new Set(records?.editableFields ?? []);
    return (EDIT_FIELDS[section] ?? []).filter((field) =>
      allowed.has(field.key),
    );
  }, [records?.editableFields, section]);

  function beginEdit(row: DataRow) {
    const nextDraft = Object.fromEntries(
      editors.map((field) => [
        field.key,
        displayValue(field.key, row[field.key]) === '—'
          ? ''
          : displayValue(field.key, row[field.key]),
      ]),
    );
    setDraft(nextDraft);
    setDataError('');
    setEditing(row);
  }

  async function saveEdit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !initData) return;
    setSaving(true);
    setDataError('');
    try {
      const response = await fetch('/api/admin/records', {
        method: 'PATCH',
        headers: adminHeaders(initData, true),
        body: JSON.stringify({
          table: section,
          id: editing.id,
          requestId: crypto.randomUUID(),
          version: Number(editing.admin_version),
          changes: draft,
        }),
      });
      if (!response.ok) {
        setDataError(await responseError(response));
        return;
      }
      setEditing(null);
      setNotice('修改已保存，并写入操作记录');
      await Promise.all([loadRecords(), loadOverview()]);
      window.setTimeout(() => setNotice(''), 2800);
    } catch {
      setDataError('保存失败，请检查网络后重试');
    } finally {
      setSaving(false);
    }
  }

  async function syncCharacters() {
    if (!initData || syncingCharacters) return;
    setSyncingCharacters(true);
    setDataError('');
    try {
      const response = await fetch('/api/admin/characters/import', {
        method: 'POST',
        headers: adminHeaders(initData, true),
        body: JSON.stringify({ requestId: crypto.randomUUID() }),
      });
      if (!response.ok) {
        setDataError(await responseError(response));
        return;
      }
      const result = (await response.json()) as { imported?: number };
      setNotice(
        result.imported
          ? `已同步 ${result.imported} 个内置角色`
          : '内置角色已经同步，无需重复导入',
      );
      await Promise.all([loadRecords(), loadOverview()]);
      window.setTimeout(() => setNotice(''), 2800);
    } catch {
      setDataError('同步角色失败，请检查网络后重试');
    } finally {
      setSyncingCharacters(false);
    }
  }

  function changeSection(value: string) {
    if (!SECTIONS.some((item) => item.key === value)) return;
    setSection(value as SectionKey);
    setOffset(0);
    setNotice('');
  }

  if (loading) {
    return (
      <main className="grid min-h-dvh place-items-center bg-[#080a12] px-6 text-white">
        <div className="text-center">
          <Database className="mx-auto mb-4 size-8 animate-pulse text-[#f0a17e]" />
          <p className="text-sm text-white/52">正在验证管理员身份…</p>
        </div>
      </main>
    );
  }

  if (gateError || !overview) {
    return (
      <main className="grid min-h-dvh place-items-center bg-[#080a12] px-6 text-white">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-[#121622] p-7 text-center shadow-2xl">
          <ShieldX className="mx-auto mb-5 size-10 text-[#f08080]" />
          <h1 className="font-serif text-2xl">无法进入数据后台</h1>
          <p className="mt-3 text-sm leading-7 text-white/52">
            {gateError || '管理员身份验证失败'}
          </p>
          <Button
            className="mt-6 w-full"
            onClick={() => window.location.assign('/')}
          >
            返回角色剧场
          </Button>
        </section>
      </main>
    );
  }

  const stats = overview.stats;
  const summaryCards = [
    { label: '用户', value: stats.users ?? 0, icon: Users },
    { label: '会话', value: stats.conversations ?? 0, icon: MessagesSquare },
    { label: '消息', value: stats.messages ?? 0, icon: Database },
    { label: '待处理举报', value: stats.openReports ?? 0, icon: FileClock },
  ];

  return (
    <main className="min-h-dvh bg-[radial-gradient(circle_at_10%_-10%,rgba(112,76,118,.22),transparent_28%),linear-gradient(180deg,#0b0e17,#070911)] px-4 pb-12 text-white sm:px-6">
      <div className="mx-auto w-full max-w-[1440px]">
        <header className="flex flex-wrap items-center justify-between gap-4 py-6 sm:py-8">
          <div className="flex items-center gap-3">
            <Button
              aria-label="返回剧场"
              onClick={() => window.location.assign('/')}
              size="icon"
              variant="ghost"
            >
              <ArrowLeft />
            </Button>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#f0a17e]">
                慕语控制台
              </p>
              <h1 className="mt-1 font-serif text-2xl sm:text-3xl">数据后台</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden items-center gap-2 rounded-full border border-emerald-300/15 bg-emerald-300/5 px-3 py-2 text-xs text-emerald-200/76 sm:inline-flex">
              <ShieldCheck className="size-4" />
              {overview.admin.username
                ? `@${overview.admin.username}`
                : overview.admin.displayName}
            </span>
            <Button
              aria-label="刷新数据"
              onClick={() => void Promise.all([loadOverview(), loadRecords()])}
              size="icon"
              variant="outline"
            >
              <RefreshCw />
            </Button>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {summaryCards.map(({ label, value, icon: Icon }) => (
            <article
              className="rounded-2xl border border-white/8 bg-white/[0.035] p-4 sm:p-5"
              key={label}
            >
              <div className="flex items-center justify-between text-white/42">
                <span className="text-sm">{label}</span>
                <Icon className="size-4" />
              </div>
              <strong className="mt-4 block text-2xl font-semibold tracking-tight sm:text-3xl">
                {value.toLocaleString('zh-CN')}
              </strong>
            </article>
          ))}
        </section>

        <section className="mt-6 overflow-hidden rounded-3xl border border-white/8 bg-[#10141f]/88 shadow-2xl shadow-black/20">
          <Tabs onValueChange={changeSection} value={section}>
            <div className="border-b border-white/8 px-3 pt-3 sm:px-5 sm:pt-5">
              <TabsList
                className="max-w-full justify-start overflow-x-auto bg-transparent"
                variant="line"
              >
                {SECTIONS.map((item) => (
                  <TabsTrigger
                    className="min-h-9 px-3"
                    key={item.key}
                    value={item.key}
                  >
                    {item.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>

            {SECTIONS.map((item) => (
              <TabsContent key={item.key} value={item.key}>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 px-4 py-4 sm:px-6">
                  <div>
                    <h2 className="text-base font-medium">{item.label}</h2>
                    <p className="mt-1 text-xs text-white/38">
                      {records?.table === item.key
                        ? `共 ${records.total.toLocaleString('zh-CN')} 条记录`
                        : '正在读取…'}
                    </p>
                  </div>
                  {item.key === 'characters' ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        disabled={syncingCharacters}
                        onClick={() => void syncCharacters()}
                        size="sm"
                        variant="outline"
                      >
                        <RefreshCw />{' '}
                        {syncingCharacters ? '同步中…' : '同步内置角色'}
                      </Button>
                      <span className="rounded-full border border-[#f0a17e]/15 bg-[#f0a17e]/5 px-3 py-1.5 text-xs text-[#f4b091]">
                        同步不会覆盖已有修改
                      </span>
                    </div>
                  ) : item.key === 'payments' || item.key === 'usage_ledger' ? (
                    <span className="rounded-full border border-white/8 px-3 py-1.5 text-xs text-white/38">
                      财务记录仅查看
                    </span>
                  ) : item.key === 'admin_audit_logs' ? (
                    <span className="rounded-full border border-white/8 px-3 py-1.5 text-xs text-white/38">
                      操作记录不可修改
                    </span>
                  ) : (
                    <span className="rounded-full border border-[#f0a17e]/15 bg-[#f0a17e]/5 px-3 py-1.5 text-xs text-[#f4b091]">
                      可编辑字段已受保护
                    </span>
                  )}
                </div>

                {notice && (
                  <div className="mx-4 mt-4 rounded-xl border border-emerald-300/15 bg-emerald-300/5 px-4 py-3 text-sm text-emerald-200 sm:mx-6">
                    {notice}
                  </div>
                )}
                {dataError && (
                  <div className="mx-4 mt-4 rounded-xl border border-red-300/15 bg-red-300/5 px-4 py-3 text-sm text-red-200 sm:mx-6">
                    {dataError}
                  </div>
                )}

                {!records || records.table !== item.key ? (
                  <div className="grid min-h-64 place-items-center text-sm text-white/36">
                    正在读取数据…
                  </div>
                ) : records.rows.length === 0 ? (
                  <div className="grid min-h-64 place-items-center px-5 text-center text-sm text-white/36">
                    这个数据表暂时没有记录
                  </div>
                ) : (
                  <Table className="min-w-max">
                    <TableHeader>
                      <TableRow className="border-white/8 hover:bg-transparent">
                        {records.editableFields.length > 0 && (
                          <TableHead className="sticky left-0 z-10 w-20 bg-[#10141f] px-4 text-white/44">
                            操作
                          </TableHead>
                        )}
                        {records.columns.map((column) => (
                          <TableHead
                            className="px-4 text-xs text-white/44"
                            key={column}
                          >
                            {FIELD_LABELS[column] ?? column}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {records.rows.map((row) => (
                        <TableRow
                          className="border-white/6 hover:bg-white/[0.025]"
                          key={row.id}
                        >
                          {records.editableFields.length > 0 && (
                            <TableCell className="sticky left-0 z-10 bg-[#10141f] px-4">
                              <Button
                                onClick={() => beginEdit(row)}
                                size="sm"
                                variant="outline"
                              >
                                <Pencil /> 修改
                              </Button>
                            </TableCell>
                          )}
                          {records.columns.map((column) => (
                            <TableCell
                              className="max-w-[540px] px-4 py-3"
                              key={column}
                            >
                              <CellValue field={column} value={row[column]} />
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {records?.table === item.key &&
                  records.total > records.limit && (
                    <div className="flex items-center justify-between border-t border-white/8 px-4 py-4 sm:px-6">
                      <span className="text-xs text-white/38">
                        {records.offset + 1}–
                        {Math.min(
                          records.offset + records.limit,
                          records.total,
                        )}{' '}
                        / {records.total}
                      </span>
                      <div className="flex gap-2">
                        <Button
                          disabled={records.offset === 0}
                          onClick={() =>
                            setOffset(Math.max(0, offset - records.limit))
                          }
                          size="sm"
                          variant="outline"
                        >
                          <ChevronLeft /> 上一页
                        </Button>
                        <Button
                          disabled={
                            records.offset + records.limit >= records.total
                          }
                          onClick={() => setOffset(offset + records.limit)}
                          size="sm"
                          variant="outline"
                        >
                          下一页 <ChevronRight />
                        </Button>
                      </div>
                    </div>
                  )}
              </TabsContent>
            ))}
          </Tabs>
        </section>
      </div>

      <Dialog
        onOpenChange={(open) => !open && setEditing(null)}
        open={Boolean(editing)}
      >
        <DialogContent className="max-h-[88dvh] overflow-y-auto border-white/10 bg-[#151a27] sm:max-w-xl">
          <form onSubmit={saveEdit}>
            <DialogHeader>
              <DialogTitle className="text-lg">
                修改{SECTIONS.find((item) => item.key === section)?.label}
              </DialogTitle>
              <DialogDescription>
                {section === 'users' && typeof editing?.email === 'string' && (
                  <span className="mb-1 block select-text break-all">注册邮箱：{editing.email}</span>
                )}
                只显示允许修改的字段；保存后会自动记录管理员和修改时间。
              </DialogDescription>
            </DialogHeader>
            <div className="my-5 grid gap-4">
              {editors.map((field) => (
                <label className="grid gap-2 text-sm" key={field.key}>
                  <span className="font-medium text-white/76">
                    {field.label}
                  </span>
                  {field.kind === 'textarea' ? (
                    <Textarea
                      className="min-h-28 resize-y"
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          [field.key]: event.target.value,
                        }))
                      }
                      value={draft[field.key] ?? ''}
                    />
                  ) : field.kind === 'select' ? (
                    <Select
                      onValueChange={(value) =>
                        setDraft((current) => ({
                          ...current,
                          [field.key]: value ?? '',
                        }))
                      }
                      value={draft[field.key] ?? ''}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {field.options?.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      inputMode={
                        field.kind === 'number' ? 'numeric' : undefined
                      }
                      max={field.kind === 'number' ? 1_000_000_000 : undefined}
                      min={field.kind === 'number' ? 0 : undefined}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          [field.key]: event.target.value,
                        }))
                      }
                      step={field.kind === 'number' ? 1 : undefined}
                      type={field.kind === 'number' ? 'number' : 'text'}
                      value={draft[field.key] ?? ''}
                    />
                  )}
                  {field.help && (
                    <span className="text-xs leading-5 text-white/36">
                      {field.help}
                    </span>
                  )}
                </label>
              ))}
            </div>
            {dataError && (
              <p className="mb-4 rounded-xl border border-red-300/15 bg-red-300/5 px-3 py-2 text-sm text-red-200">
                {dataError}
              </p>
            )}
            <DialogFooter className="-mx-4 -mb-4">
              <Button
                disabled={saving}
                onClick={() => setEditing(null)}
                type="button"
                variant="outline"
              >
                取消
              </Button>
              <Button disabled={saving} type="submit">
                {saving ? '保存中…' : '保存修改'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}
