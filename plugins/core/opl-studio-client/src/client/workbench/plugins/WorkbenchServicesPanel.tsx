import "./WorkbenchServicesPanel.css";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SettingsActionRequest } from '../settingsActions';
import { TaskManagerPage, createEditorStore, scheduleManagerEn, scheduleManagerZh } from '../../integrations/deepseek-harness/scheduleComponents.mjs';
import { createDshScheduleController } from '../../composition/dshScheduleController';
import { taskOwnerValues, timingFromOplDraft, validTaskOwnerValues } from '../../composition/dshScheduleAdapterModel';
import { bindSnapshotSelector } from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";

export type WorkbenchServicesClient = {
  read(operation: string, input?: Record<string, unknown>): Promise<unknown>;
  openThread(id: string): Promise<string | null>;
  execute(operation: string, input: Record<string, unknown>, label: string): Promise<{ status: string; [key: string]: unknown }>;
};
type Props = { onOpened?(): void; client: WorkbenchServicesClient; locale: 'zh' | 'en'; onAction(request: SettingsActionRequest): void; busy: boolean; revision?: string; cwd?: string };
const record = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const rows = (v: unknown): Record<string, any>[] => Array.isArray(v) ? v.map(record) : [];

export type WorkbenchErrorPresentation = {
  title: string;
  detail: string;
  nextStep: string;
};

/**
 * Electron adds a remote-method prefix to bridge failures. Keep that transport
 * detail out of the product UI and explain which part of the App is affected.
 */
export function presentWorkbenchError(error: unknown, locale: 'zh' | 'en'): WorkbenchErrorPresentation {
  const raw = String(error ?? '').replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '').trim();
  const zh = locale === 'zh';
  if (/export is unavailable|update Framework/i.test(raw)) {
    return {
      title: zh ? '基础服务版本需要更新' : 'Base services need an update',
      detail: zh ? '计划任务、记忆管理和日志清理由后台基础服务提供，当前运行环境没有可用的服务接口。普通对话仍可继续。' : 'Scheduled tasks, memory management, and log cleanup are provided by OPL Base services. The active carrier does not expose the workbench service interface. Ordinary conversations remain available.',
      nextStep: zh ? '在“更新与修复”中更新基础服务，重启应用后再刷新。' : 'Update Base services in Runtime & Maintenance, restart the App, then refresh.'
    };
  }
  if (/workbench services are unavailable|workbench services have not initialized/i.test(raw)) {
    return {
      title: zh ? '基础服务暂不可用' : 'Base services are temporarily unavailable',
      detail: zh ? '计划任务、记忆管理和日志清理尚未连接到后台基础服务。普通对话不受影响。' : 'Scheduled tasks, memory management, and log cleanup are not connected to OPL Base services. Ordinary conversations are unaffected.',
      nextStep: zh ? '先检查“更新与修复”，完成更新并重启后重新读取。' : 'Check Runtime & Maintenance, finish the update, restart, and read again.'
    };
  }
  if (/unsupported workbench schema|schema/i.test(raw)) {
    return {
      title: zh ? '基础服务接口版本不匹配' : 'Base service interface is incompatible',
      detail: zh ? '当前界面与后台基础服务的接口版本不同，因此暂时无法读取此页面。普通对话仍可继续。' : 'The App and Base services expose different interface versions, so this page cannot be read yet. Ordinary conversations remain available.',
      nextStep: zh ? '更新基础服务并重启应用。' : 'Update Base services and restart the App.'
    };
  }
  return {
    title: zh ? '读取失败' : 'Could not refresh this page',
    detail: zh ? '此页面暂时无法取得最新状态，已有的普通对话不受影响。' : 'This page did not receive the latest service state. Existing ordinary conversations are unaffected.',
    nextStep: zh ? '刷新一次；如果仍然失败，请在“更新与修复”中检查基础服务。' : 'Refresh once. If it still fails, check Base services in Runtime & Maintenance.'
  };
}

function useRead(client: WorkbenchServicesClient, operation: string, revision?: string) {
  const [data, setData] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const serial = useRef(0);
  const [observedAt, setObservedAt] = useState<Date | null>(null);
  const refresh = useCallback(async (input?: Record<string, unknown>) => {
    const id = ++serial.current; setBusy(true); setError('');
    try { const value = await client.read(operation, input); if (id === serial.current) { setData(record(value)); setObservedAt(new Date()); } }
    catch (error) { if (id === serial.current) { setError(String(error)); } }
    finally { if (id === serial.current) setBusy(false); }
  }, [client, operation]);
  useEffect(() => { void refresh(); return () => { serial.current++; }; }, [refresh, revision]);
  return { data, error, busy, refresh, observedAt };
}
function action(props: Props, operation: string, input: Record<string, unknown>, label: string) {
  props.onAction({ key: `workbench:${operation}`, actionId: 'package_contribution_execute', label,
    payload: { package_id: 'opl-workbench-services', ref: `workbench#${operation}`, input: { ...input, requestId: crypto.randomUUID() } },
    confirmationRequired: true, dryRunSupported: true });
}
function ReadStatus({ value, zh }: { value: ReturnType<typeof useRead>; zh: boolean }) {
  const presentation = value.error ? presentWorkbenchError(value.error, zh ? 'zh' : 'en') : null;
  return <>
    {value.busy ? <p className="settings-inline-note" role="status">{zh ? '正在盘点存储占用…' : 'Scanning local storage…'}</p> : null}
    {value.error && value.data ? <p className="settings-inline-note">{zh ? '保留上次成功结果；涉及更改的操作暂时停用。' : 'Showing the last successful result; changes are temporarily disabled.'}</p> : null}
    {presentation && <div className="workbench-service-error" role="alert">
      <strong>{presentation.title}</strong>
      <p>{presentation.detail}</p>
      <small>{presentation.nextStep}</small>
    </div>}
  </>;
}

function formatBytes(value: unknown, locale: string, fallback: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = Math.max(0, value);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(size)} ${units[unit]}`;
}

function categoryMeta(category: Record<string, any>, zh: boolean): { title: string; description: string } {
  const id = String(category.id ?? '');
  if (id === 'engine_old_versions') {
    return {
      title: zh ? '旧版引擎与临时文件' : 'Old engine versions & staging',
      description: zh
        ? '非当前使用的旧版助手引擎槽位（含可提前释放的回滚备份）及残留安装暂存目录；运行中会话的槽位受自动保护。'
        : 'Inactive engine version slots (including rollback backups) and orphan staging files. Active sessions remain protected.'
    };
  }
  if (id === 'package_cache') {
    return {
      title: zh ? '智能体与扩展包缓存' : 'Agent & package download cache',
      description: zh
        ? '安装包下载归档缓存，清理后不影响任何已安装的智能体与技能。'
        : 'Downloaded package archives. Clearing this cache does not affect installed agents or skills.'
    };
  }
  if (id === 'app_cache') {
    return {
      title: zh ? 'App 缓存' : 'App cache',
      description: zh
        ? '界面与渲染器本地缓存，清理后会在需要时自动重建。'
        : 'Renderer and UI cache files, automatically rebuilt on demand.'
    };
  }
  if (id === 'family_caches') {
    return {
      title: zh ? 'OPL 家族应用缓存' : 'OPL family app caches',
      description: zh
        ? '独立家族应用在系统缓存目录中的可重建缓存文件，清理不影响业务数据。'
        : 'Rebuildable cache files from standalone OPL family apps; clearing does not affect user data.'
    };
  }
  if (id === 'codex_logs') {
    return {
      title: zh ? '执行引擎运行日志' : 'Engine runtime logs',
      description: zh
        ? '非当前活跃写入的历史运行日志，清理不影响对话记录。'
        : 'Historical engine runtime logs not currently in active use.'
    };
  }
  if (id === 'app_logs') {
    return {
      title: zh ? 'App 与后台服务日志' : 'App & service logs',
      description: zh
        ? '非当前活跃写入的宿主与守护进程诊断日志。'
        : 'Historical host and background service diagnostic logs.'
    };
  }
  return {
    title: id || (zh ? '其他缓存数据' : 'Other cached data'),
    description: zh ? '未被当前会话占用的缓存或日志文件。' : 'Cached or log files not currently in use.'
  };
}

function protectedCategoryMeta(category: Record<string, any>, zh: boolean): { title: string; subtitle: string } {
  const id = String(category.id ?? '');
  const version = typeof category.version === 'string' && category.version ? ` v${category.version.replace(/^v/i, '')}` : '';
  if (id === 'active_engine_codex') {
    return {
      title: zh ? `当前活跃引擎 · Codex CLI${version}` : `Active engine · Codex CLI${version}`,
      subtitle: zh ? '当前会话正在使用的受管 Codex 运行槽位' : 'Active OPL-managed Codex execution slot'
    };
  }
  if (id === 'active_engine_agy') {
    return {
      title: zh ? `当前活跃引擎 · AGY CLI${version}` : `Active engine · AGY CLI${version}`,
      subtitle: zh ? '当前会话正在使用的受管 Antigravity 运行槽位' : 'Active OPL-managed Antigravity execution slot'
    };
  }
  if (id === 'installed_agents') {
    return {
      title: zh ? '已安装智能体与能力包' : 'Installed agents & packages',
      subtitle: zh ? '本地已安装的领域智能体、插件与工作流包' : 'Installed domain agents, extensions, and workflow packages'
    };
  }
  if (id === 'codex_home') {
    return {
      title: zh ? '对话记录与长期记忆 ($CODEX_HOME)' : 'Conversations & memory ($CODEX_HOME)',
      subtitle: zh ? '历史对话线程、长期记忆、技能与认证配置（严禁误删）' : 'Conversation history, long-term memory, skills, and auth config (always retained)'
    };
  }
  if (id === 'app_data') {
    return {
      title: zh ? 'App 核心数据与工作区索引' : 'App core data & workspace state',
      subtitle: zh ? '工作区数据库、计划任务与连接授权记录' : 'Workspace database, scheduled tasks, and connection grants'
    };
  }
  if (id === 'family_unified_data') {
    return {
      title: zh ? 'OPL 家族统一数据目录' : 'OPL family unified data',
      subtitle: zh ? '独立家族应用收编后的统一业务数据（严禁误删）' : 'Unified business data adopted from standalone OPL family apps (always retained)'
    };
  }
  if (id === 'runtime_substrate') {
    return {
      title: zh ? '共享运行环境与工具链' : 'Shared runtime & toolchain',
      subtitle: zh ? '内置 Node / Python / 离线运行底座' : 'Managed Node / Python / runtime substrate'
    };
  }
  return {
    title: id || (zh ? '受保护核心数据' : 'Protected core data'),
    subtitle: zh ? '应用正常运行所需的数据' : 'Retained application data'
  };
}

const SEGMENT_DEFS: Array<{ id: string; colorClass: string; zh: string; en: string }> = [
  { id: 'engines_runtime', colorClass: 'seg-engines', zh: '活跃引擎与底座', en: 'Active engines & runtime' },
  { id: 'installed_agents', colorClass: 'seg-agents', zh: '智能体与扩展', en: 'Installed agents' },
  { id: 'conversations_memory', colorClass: 'seg-memory', zh: '对话与记忆', en: 'Chats & memory' },
  { id: 'app_data', colorClass: 'seg-appdata', zh: 'App 核心数据', en: 'App core data' },
  { id: 'reclaimable', colorClass: 'seg-reclaimable', zh: '可清理空间', en: 'Reclaimable' }
];

export function remainingStorageBytes(total: unknown, selected: number): number | undefined {
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? Math.max(0, total - selected) : undefined;
}

const SCHEDULE_COPY_OVERRIDES = {
  zh: {
    "recommend.pluginCompat.description": "OPL 出新版本时，检查已装的扩展和自己做的扩展要不要改。",
    "recommend.pluginCompat.prompt": "创建一个名为「插件兼容检查」的自动化任务：每天 10:00 检查 OPL 有没有新版本；有的话读这个版本的升级指引，逐个检查我装的非官方扩展和自己做的扩展会不会受影响，列出要改的地方和改法。"
  },
  en: {
    "recommend.pluginCompat.description": "When a new OPL version ships, check whether installed and self-made extensions need changes.",
    "recommend.pluginCompat.prompt": "Create an automation task named \"Plugin compatibility check\": every day at 10:00, check whether a new OPL version is available; if so, read its upgrade guide, check whether each non-official or self-made extension I have installed is affected, and list what to change and how."
  }
} as const;

export function translatedScheduleCopy(locale: 'zh' | 'en', key: string, params: Record<string, unknown> = {}): string {
  const overrides = SCHEDULE_COPY_OVERRIDES[locale] as Record<string, string>;
  let value = overrides[key] ?? (locale === 'zh' ? scheduleManagerZh : scheduleManagerEn)[key] ?? key;
  for (const [name, replacement] of Object.entries(params)) value = value.replaceAll(`{${name}}`, String(replacement));
  return value;
}

export function scheduleRunStatus(status: unknown, zh: boolean): string {
  const labels: Record<string, [string, string]> = { completed: ['已完成', 'Completed'], failed: ['执行失败', 'Failed'], running: ['运行中', 'Running'], skipped: ['已跳过', 'Skipped'], cancelled: ['已取消', 'Cancelled'], timed_out: ['已超时', 'Timed out'] };
  return labels[String(status)]?.[zh ? 0 : 1] ?? (zh ? '待确认' : 'Pending');
}

function OplTaskHistory({ client, locale, onOpened, taskId }: { client: WorkbenchServicesClient; locale: 'zh' | 'en'; onOpened?(): void; taskId?: string }) {
  const [state, setState] = useState<{ items: Record<string, any>[]; status: 'loading' | 'ready' | 'error'; error?: string }>({ items: [], status: 'loading' });
  const serial = useRef(0);
  const [openError, setOpenError] = useState('');
  const refresh = useCallback(async () => {
    const current = ++serial.current;
    setState(current => ({ ...current, status: 'loading', error: undefined }));
    try {
      const result = record(await client.read('history', taskId ? { id: taskId } : {}));
      if (result.status !== 'available') throw new Error(String(result.reason ?? 'Task history is unavailable.'));
      if (current === serial.current) setState({ items: rows(result.items), status: 'ready' });
    } catch (error) { if (current === serial.current) setState(current => ({ ...current, status: 'error', error: String(error) })); }
  }, [client, taskId]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 15000);
    return () => { serial.current++; clearInterval(timer); };
  }, [refresh]);
  const zh = locale === 'zh';
  return <section className="opl-dsh-schedule-history" aria-label={zh ? 'OPL 执行历史' : 'OPL execution history'}>
    <div className="opl-dsh-schedule-history-heading"><h3>{zh ? (taskId ? '此任务的自动执行历史' : '自动执行历史') : (taskId ? 'Automated runs for this task' : 'Automated execution history')}</h3>
      <Button variant="ghost" size="sm" type="button" disabled={state.status === 'loading'} onClick={() => void refresh()}>{zh ? '刷新' : 'Refresh'}</Button></div>
    {state.status === 'loading' && <p role="status">{zh ? '正在读取…' : 'Loading…'}</p>}
    {state.status === 'error' && <div role="alert"><p>{state.error}</p><Button variant="outline" size="sm" onClick={() => void refresh()}>{zh ? '重试' : 'Retry'}</Button></div>}
    {state.status === 'ready' && state.items.length === 0 && <p>{zh ? '暂无执行记录。' : 'No executions yet.'}</p>}
    {state.items.map(run => <article key={`${run.workflowId}:${run.runId}`}>
      <div><strong>{run.title ?? run.taskId}</strong><small>{run.startTime ? new Date(run.startTime).toLocaleString(zh ? 'zh-CN' : 'en-US') : ''} · {scheduleRunStatus(run.result?.status, zh)}</small>
        {(run.result?.reason || run.result?.summary) && <p>{run.result.reason ?? run.result.summary}</p>}</div>
      {run.result?.threadId && <Button variant="ghost" size="sm" onClick={async () => { try { const error = await client.openThread(run.result.threadId); setOpenError(error ?? ''); if (!error) onOpened?.(); } catch (error) { setOpenError(String(error)); } }}>{zh ? '查看执行结果' : 'Open result'}</Button>}
    </article>)}
    {openError && <p role="alert">{zh ? '无法打开执行结果，请刷新后重试。' : 'Could not open this execution. Refresh and try again.'}</p>}
  </section>;
}

export function DshScheduledTasksPanel(props: Props) {
  const cwd = useRef(props.cwd ?? '');
  cwd.current = props.cwd ?? '';
  const controller = useMemo(() => createDshScheduleController({ client: props.client, getCwd: () => cwd.current }), [props.client]);
  const catalogHook = useMemo(() => bindSnapshotSelector(controller.catalog.hooks.catalog), [controller]);
  const useCatalog = useCallback((selector: (snapshot: any) => unknown) => catalogHook(selector), [catalogHook]);
  const editor = useMemo(() => createEditorStore().create(), []);
  const useEditorStore = useMemo(() => bindSnapshotSelector(editor.store), [editor]);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const locale = props.locale;
  const t = useCallback((key: string, params?: Record<string, unknown>) => translatedScheduleCopy(locale, key, params), [locale]);
  const ownerView = useMemo(() => ({
    values: (entry: any) => taskOwnerValues(entry ? controller.ownerTask(entry.id) : undefined),
    validate: validTaskOwnerValues,
    targets: ['new'] as const,
    frequencies: ['once', 'minutely', 'hourly', 'daily', 'weekly'] as const,
    titleMaxLength: 160,
    promptMaxLength: 32000,
    cwdInput: true,
    minutePrecisionRecurrence: true,
    timing: timingFromOplDraft,
    renderFields: ({ values, disabled, onChange }: any) => <div className="opl-dsh-schedule-owner-fields">
      <label>{locale === 'zh' ? '执行权限' : 'Execution permissions'}<select value={String(values.permissions ?? ':read-only')} disabled={disabled}
        onChange={event => onChange({ ...values, permissions: event.target.value })}>
        <option value=":read-only">{locale === 'zh' ? '只读' : 'Read only'}</option><option value=":workspace">{locale === 'zh' ? '工作区可写' : 'Workspace write'}</option>
      </select></label>
      <label>{locale === 'zh' ? '超时（分钟）' : 'Timeout (minutes)'}<input type="number" min={1} step={1} required disabled={disabled}
        value={Number(values.timeoutMinutes ?? 30)} onChange={event => onChange({ ...values, timeoutMinutes: Number(event.target.value) })} /></label>
      <p>{locale === 'zh' ? '每次运行创建独立对话，使用默认对话模型。后台服务保持运行时将按计划自动执行。' : 'Each run creates a separate conversation with the default model. Keep the service running for scheduled executions.'}</p>
    </div>,
    renderHistory: (entry: any) => <OplTaskHistory client={props.client} locale={locale} onOpened={props.onOpened} taskId={entry.id} />,
  }), [controller, locale, props.client, props.onOpened]);
  const history = historyExpanded ? <OplTaskHistory client={props.client} locale={locale} onOpened={props.onOpened} /> : null;
  const workspace = useMemo(() => ({ phase: 'ready', items: props.cwd ? [{ path: props.cwd, title: props.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? props.cwd }] : [] }), [props.cwd]);
  const sessions = useMemo(() => ({ ids: [], byId: {} }), []);
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void controller.refresh().catch(() => undefined); }, 15000);
    return () => clearInterval(timer);
  }, [controller]);
  useEffect(() => { if (props.revision) void controller.refresh().catch(() => undefined); }, [controller, props.revision]);
  const pageProps = useMemo(() => ({
    hooks: controller.catalog.hooks,
    useCatalog,
    useStore: useEditorStore,
    actions: editor.actions,
    onNewTask: () => undefined,
    manualCreateOnly: true,
    allowClearEnded: false,
    catalogFooter: <details className="opl-dsh-schedule-global-history" open={historyExpanded} onToggle={event => setHistoryExpanded(event.currentTarget.open)}>
      <summary>{locale === 'zh' ? '自动执行历史（含已删除任务）' : 'Execution history, including deleted tasks'}</summary>{history}</details>,
    onRetry: controller.onRetry,
    onDelete: controller.catalog.onDelete,
    onCreateTask: controller.create,
    hostActions: { edit: controller.edit, run: controller.run, loadNewSessionInterval: async () => undefined },
    ownerView,
    onOpenSession: () => undefined,
    loadHistory: async () => ({ ok: false, error: { code: 'not-supported' } }),
    onOpenThread: props.client.openThread,
    useSessions: (selector: (value: any) => unknown) => selector(sessions),
    useWorkspaces: (selector: (value: any) => unknown) => selector(workspace),
    t,
  }), [controller, useCatalog, useEditorStore, editor, historyExpanded, locale, ownerView, props.client.openThread, sessions, workspace, t]);
  return <div className="opl-dsh-schedule-page" data-testid="opl-scheduled-tasks"><TaskManagerPage {...pageProps} /></div>;
}

export function MemoryManagerPanel(props: Props) {
  const { client, locale, revision } = props; const zh = locale === 'zh';
  const list = useRead(client, 'memory', revision);
  const [query, setQuery] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [selected, setSelected] = useState<Record<string, any> | null>(null);
  const [content, setContent] = useState(''); const [correction, setCorrection] = useState(''); const [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(() => { serial.current++; setSelected(null); if (revision?.split(':')[0]) setCorrection(''); }, [revision?.split(':')[0]]);
  async function open(id: string) { const seq = ++serial.current; setError(''); setSelected(null); try { const value = record(await client.read('memory_read', { id })); if (seq === serial.current) { setSelected(value); setContent(value.content); } } catch (error) { if (seq === serial.current) setError(String(error)); } }
  return <section className="feature-status-panel workbench-services" data-testid="opl-memory-manager">
    <p>{zh ? '查看现有对话记忆。纠错会提交到记忆系统的用户建议目录，由记忆系统后续处理；提交不表示主记忆已被改写。' : 'Read existing assistant memory. Corrections become user notes for the memory service to process; submission does not rewrite canonical memory.'}</p>
    <ReadStatus value={list} zh={zh} />
    {list.data && !rows(list.data.items).length && <p>{zh ? '当前尚无记忆文件。' : 'No memory files yet.'}</p>}
    <label className="settings-search-field"><input aria-label={zh ? '搜索记忆文件' : 'Search memory files'} placeholder={zh ? '搜索记忆文件' : 'Search memory files'} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="memory-file-list">{rows(list.data?.items).filter(item => !item.editable && (showHistory || query || !item.name?.includes("/")) && item.name?.toLowerCase().includes(query.toLowerCase())).map(item => <button className="memory-file-row" type="button" key={item.id} aria-pressed={selected?.id === item.id} onClick={() => void open(item.id)}><span>{item.name}</span><small>{zh ? '查看' : 'View'}</small></button>)}</div>
    <Button variant="ghost" size="sm" type="button" onClick={() => setShowHistory(value => !value)}>{showHistory ? (zh ? '只看主要记忆' : 'Show main memory') : (zh ? '查看历史记录与其他文件' : 'Show history and other files')}</Button>
    <details className="settings-secondary-details"><summary>{zh ? '已提交的纠错建议' : 'Submitted corrections'} · {rows(list.data?.items).filter(item => item.editable).length}</summary><div className="memory-file-list">{rows(list.data?.items).filter(item => item.editable && (item.name ?? '').toLowerCase().includes(query.toLowerCase())).map(item => <button className="memory-file-row" type="button" key={item.id} onClick={() => void open(item.id)}>{new Date(item.modifiedAt).toLocaleString(locale)}</button>)}</div></details>
    {error && <div className="workbench-service-error" role="alert"><strong>{presentWorkbenchError(error, zh ? 'zh' : 'en').title}</strong><p>{presentWorkbenchError(error, zh ? 'zh' : 'en').detail}</p><small>{presentWorkbenchError(error, zh ? 'zh' : 'en').nextStep}</small></div>}
    {selected && <><label>{zh ? '记忆正文' : 'Memory content'}<textarea readOnly={!selected.editable} value={content} onChange={e => setContent(e.target.value)} rows={12} /></label>
      {selected.editable && <div><Button variant="outline" size="sm" type="button" disabled={props.busy || list.busy || Boolean(list.error)} onClick={() => action(props, 'memory_update_note', { id: selected.id, revision: selected.revision, content }, zh ? '修改纠错建议' : 'Edit correction')}>{zh ? '预览修改' : 'Preview edit'}</Button><Button variant="outline" size="sm" type="button" disabled={props.busy || list.busy || Boolean(list.error)} onClick={() => action(props, 'memory_delete_note', { id: selected.id, revision: selected.revision }, zh ? '删除纠错建议' : 'Delete correction')}>{zh ? '删除建议' : 'Delete note'}</Button></div>}</>}
    <label>{zh ? '纠错建议' : 'Correction'}<textarea value={correction} maxLength={64000} onChange={e => setCorrection(e.target.value)} /></label>
    <Button variant="outline" size="sm" type="button" disabled={props.busy || list.busy || Boolean(list.error) || !list.data || !correction.trim()} onClick={() => action(props, 'memory_correct', { content: correction, ...(selected ? { source_id: selected.id } : {}) }, zh ? '提交记忆纠错建议' : 'Submit memory correction')}>{zh ? '预览并提交建议' : 'Preview and submit correction'}</Button>
  </section>;
}

export function StorageCleanupPanel(props: Props) {
  const zh = props.locale === 'zh';
  const inventory = useRead(props.client, 'inventory', props.revision);
  const [selection, setSelection] = useState<string[]>([]);
  useEffect(() => { setSelection([]); }, [inventory.data]);

  const categories = rows(inventory.data?.categories);
  const protectedCategories = rows(inventory.data?.protectedCategories);
  const rawSegments = rows(inventory.data?.segments);
  const eligibleFiles = categories.flatMap(category => rows(category.files));
  const selectedBytes = eligibleFiles.filter(file => selection.includes(file.id)).reduce((total, file) => total + (typeof file.bytes === 'number' ? file.bytes : 0), 0);
  const reclaimableBytes = !inventory.data ? undefined : typeof inventory.data?.reclaimable_bytes === 'number'
    ? inventory.data.reclaimable_bytes
    : categories.reduce((total, category) => total + (typeof category.reclaimableBytes === 'number' ? category.reclaimableBytes : 0), 0);
  const totalBytes = typeof inventory.data?.total_bytes === 'number' ? inventory.data.total_bytes : inventory.data?.totalBytes;
  const selectedAll = eligibleFiles.length > 0 && selection.length === eligibleFiles.length;
  const observedAt = typeof inventory.data?.observed_at === 'string' ? new Date(inventory.data.observed_at) : inventory.observedAt;
  const observedLabel = observedAt && !Number.isNaN(observedAt.getTime())
    ? observedAt.toLocaleString(props.locale)
    : inventory.data
      ? (zh ? '已完成' : 'Complete')
      : (zh ? '尚未统计' : 'Not scanned yet');

  const segmentMap = new Map<string, number>();
  for (const s of rawSegments) {
    if (typeof s.id === 'string' && typeof s.bytes === 'number' && Number.isFinite(s.bytes)) {
      segmentMap.set(s.id, Math.max(0, s.bytes));
    }
  }
  if (!segmentMap.size && inventory.data) {
    const codexHomeBytes = protectedCategories.find(c => c.id === 'codex_home')?.bytes ?? 0;
    const appDataBytes = protectedCategories.find(c => c.id === 'app_data')?.bytes ?? 0;
    const runtimeBytes = protectedCategories.filter(c => ['runtime_substrate', 'active_engine_codex', 'active_engine_agy'].includes(String(c.id))).reduce((sum, c) => sum + (Number(c.bytes) || 0), 0);
    const agentBytes = protectedCategories.find(c => c.id === 'installed_agents')?.bytes ?? 0;
    segmentMap.set('engines_runtime', runtimeBytes);
    segmentMap.set('installed_agents', agentBytes);
    segmentMap.set('conversations_memory', codexHomeBytes);
    segmentMap.set('app_data', appDataBytes);
    segmentMap.set('reclaimable', reclaimableBytes ?? 0);
  }

  const barTotal = Math.max(1, [...segmentMap.values()].reduce((a, b) => a + b, 0));
  const selectAll = () => setSelection(selectedAll ? [] : eligibleFiles.map(file => file.id));
  const controlsDisabled = props.busy || inventory.busy || Boolean(inventory.error);

  const handleOneClickCleanAll = () => {
    const allIds = eligibleFiles.map(file => file.id);
    if (!allIds.length) return;
    setSelection(allIds);
    action(props, 'cleanup', { ids: allIds }, zh ? '一键清理可释放空间' : 'Clean all reclaimable space');
  };

  const handleCleanSelected = () => {
    if (!selection.length) return;
    action(props, 'cleanup', { ids: selection }, zh ? '清理所选存储项' : 'Clean selected storage items');
  };

  return <section className="feature-status-panel workbench-services storage-center" data-testid="opl-storage-cleanup">
    <div className="storage-center-heading">
      <div className="storage-center-title-row">
        <div>
          <h3>{zh ? '存储空间管理' : 'Storage Management'}</h3>
          <p>{zh ? '直观查看各模块占用，一键清理旧版引擎、安装包缓存与历史日志；对话记录、项目与长期记忆始终完整保留。' : 'Inspect storage usage by module and safely clean old engine slots, package caches, and logs while keeping conversations and memory intact.'}</p>
        </div>
        <div className="storage-heading-meta">
          <span className="storage-freshness">{zh ? `更新于 ${observedLabel}` : `Updated ${observedLabel}`}</span>
          <Button variant="ghost" size="sm" type="button" disabled={props.busy || inventory.busy} onClick={() => void inventory.refresh({ refresh: true })}>
            <RefreshCw size={12} aria-hidden="true" />
            {zh ? '重新统计' : 'Rescan'}
          </Button>
        </div>
      </div>
    </div>
    <ReadStatus value={inventory} zh={zh} />

    <div className="storage-wechat-hero" aria-label={zh ? '存储空间总览' : 'Storage usage overview'}>
      <div className="storage-hero-top">
        <div className="storage-hero-metric">
          <span className="storage-hero-caption">{zh ? 'OPL 本地已用空间' : 'OPL Local Storage Used'}</span>
          <strong className="storage-hero-total" data-testid="opl-storage-total-bytes">
            {formatBytes(totalBytes, props.locale, zh ? '统计中…' : 'Measuring…')}
          </strong>
          <small>
            {typeof reclaimableBytes === 'number' && reclaimableBytes > 0
              ? (zh ? `其中 ${formatBytes(reclaimableBytes, props.locale, '0 B')} 可安全释放` : `${formatBytes(reclaimableBytes, props.locale, '0 B')} safely reclaimable`)
              : (zh ? '当前存储非常干净，无冗余旧引擎或缓存堆积' : 'Storage is clean with no redundant engine slots or cache bloat')}
          </small>
        </div>
        <div className="storage-hero-actions">
          {selection.length > 0 ? (
            <Button
              variant="primary"
              size="sm"
              type="button"
              data-testid="opl-storage-clean-selected"
              disabled={controlsDisabled || !inventory.data}
              onClick={handleCleanSelected}
            >
              {zh ? `清理已选 (${formatBytes(selectedBytes, props.locale, '0 B')})` : `Clean selected (${formatBytes(selectedBytes, props.locale, '0 B')})`}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              type="button"
              data-testid="opl-storage-one-click-clean"
              disabled={controlsDisabled || !eligibleFiles.length || !inventory.data}
              onClick={handleOneClickCleanAll}
            >
              {eligibleFiles.length > 0
                ? (zh ? `一键清理 (${formatBytes(reclaimableBytes, props.locale, '0 B')})` : `Clean now (${formatBytes(reclaimableBytes, props.locale, '0 B')})`)
                : (zh ? '暂无可清理项' : 'Nothing to clean')}
            </Button>
          )}
          {eligibleFiles.length > 0 ? (
            <Button variant="outline" size="sm" type="button" disabled={controlsDisabled} onClick={selectAll}>
              {selectedAll ? (zh ? '取消全选' : 'Clear selection') : (zh ? '全选明细' : 'Select all')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="storage-wechat-bar" role="img" aria-label={zh ? '存储空间分类占比条' : 'Storage breakdown bar'}>
        {SEGMENT_DEFS.map(seg => {
          const val = segmentMap.get(seg.id) ?? 0;
          if (val <= 0) return null;
          const pct = Math.max(1.5, (val / barTotal) * 100);
          return <div
            key={seg.id}
            className={`storage-bar-segment ${seg.colorClass}`}
            style={{ width: `${pct}%` }}
            title={`${zh ? seg.zh : seg.en}: ${formatBytes(val, props.locale, '0 B')}`}
          />;
        })}
      </div>

      <div className="storage-wechat-legend">
        {SEGMENT_DEFS.map(seg => {
          const val = segmentMap.get(seg.id) ?? 0;
          return <div key={seg.id} className="storage-legend-item">
            <span className={`storage-legend-dot ${seg.colorClass}`} aria-hidden="true" />
            <span className="storage-legend-name">{zh ? seg.zh : seg.en}</span>
            <strong className="storage-legend-size">{formatBytes(val, props.locale, '0 B')}</strong>
          </div>;
        })}
      </div>
    </div>

    <section className="storage-intent-section" aria-labelledby="storage-safe-release-title">
      <div className="storage-section-header-row">
        <h4 id="storage-safe-release-title">{zh ? '可安全清理（不影响对话与已装智能体）' : 'Safe to clean (preserves chats & installed agents)'}</h4>
        {selection.length > 0 ? (
          <small className="storage-selection-hint">
            {zh
              ? `已选 ${formatBytes(selectedBytes, props.locale, '0 B')} · 清理后预计占用 ${formatBytes(remainingStorageBytes(totalBytes, selectedBytes), props.locale, '--')}`
              : `Selected ${formatBytes(selectedBytes, props.locale, '0 B')} · Remaining ${formatBytes(remainingStorageBytes(totalBytes, selectedBytes), props.locale, '--')}`}
          </small>
        ) : null}
      </div>
      {categories.length ? categories.map(category => {
        const files = rows(category.files);
        const meta = categoryMeta(category, zh);
        const categorySelected = files.filter(file => selection.includes(file.id)).length;
        const allCategorySelected = files.length > 0 && categorySelected === files.length;
        return <article key={category.id} className="storage-category-row" data-testid={`storage-category-${category.id}`}>
          <div className="storage-category-header">
            <label>
              <input
                type="checkbox"
                checked={allCategorySelected}
                disabled={!files.length || controlsDisabled}
                onChange={event => setSelection(current => event.target.checked
                  ? [...new Set([...current, ...files.map(file => file.id)])]
                  : current.filter(id => !files.some(file => file.id === id)))}
              />
              <strong>{meta.title}</strong>
            </label>
            <div className="storage-category-actions">
              <span className="storage-category-bytes">{formatBytes(category.reclaimableBytes, props.locale, '0 B')}</span>
              {files.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => action(props, 'cleanup', { ids: files.map(f => f.id) }, `${zh ? '清理' : 'Clean'} ${meta.title}`)}
                >
                  {zh ? '清理' : 'Clean'}
                </Button>
              ) : null}
            </div>
          </div>
          <p>{meta.description}</p>
          {files.length > 0 ? (
            <details>
              <summary>{zh ? `展开明细（共 ${files.length} 项，已选 ${categorySelected} 项）` : `View items (${categorySelected}/${files.length} selected)`}</summary>
              <div className="storage-detail-list">
                {files.map(file => <label key={file.id}>
                  <input
                    type="checkbox"
                    checked={selection.includes(file.id)}
                    disabled={controlsDisabled}
                    onChange={event => setSelection(current => event.target.checked ? [...current, file.id] : current.filter(id => id !== file.id))}
                  />
                  <span>{file.name}</span>
                  <small>{formatBytes(file.bytes, props.locale, '0 B')}</small>
                </label>)}
              </div>
            </details>
          ) : null}
        </article>;
      }) : <p className="storage-muted">{zh ? '当前没有可清理的旧版引擎、缓存或过期日志。' : 'No old engine slots, caches, or stale logs to clean right now.'}</p>}
    </section>

    {inventory.data?.family_hygiene ? (() => {
      const hygiene = record(inventory.data.family_hygiene);
      const familyApps = rows(hygiene.apps);
      const legacyRemnants = rows(hygiene.legacyRemnants);
      const isClean = hygiene.status === 'clean';
      return <section className="storage-family-hygiene-section" aria-labelledby="storage-family-hygiene-title" data-testid="opl-storage-family-hygiene">
        <div className="storage-section-header-row">
          <h4 id="storage-family-hygiene-title">{zh ? 'OPL 家族目录与旧数据健康' : 'OPL Family Directory & Legacy Hygiene'}</h4>
          <span className={isClean ? 'storage-retained-badge' : 'storage-hygiene-warn-badge'}>
            {isClean
              ? (zh ? '家族目录已统一' : 'Unified & clean')
              : (zh ? `发现 ${legacyRemnants.length} 处旧目录残留` : `${legacyRemnants.length} legacy path(s) found`)}
          </span>
        </div>
        {familyApps.length > 0 ? (
          <div className="storage-family-app-chips">
            {familyApps.map(app => <span key={app.id} className="storage-family-app-chip">
              <span>{app.id}</span>
              <strong>{formatBytes(app.bytes, props.locale, '0 B')}</strong>
            </span>)}
          </div>
        ) : (
          <p className="storage-muted">{zh ? '当前统一数据目录暂无独立家族应用记录。' : 'No standalone OPL family app data found in the unified root yet.'}</p>
        )}
        {legacyRemnants.length > 0 ? (
          <div className="storage-hygiene-remnants">
            <p className="storage-muted">{zh ? '检测到以下尚未收编的历史旧目录，升级并启动对应家族应用后会自动无损迁移：' : 'Un-adopted legacy directories detected; launching the updated family app migrates them automatically:'}</p>
            {legacyRemnants.map(item => <div key={`${item.appId}:${item.label}`} className="storage-retained-row">
              <div className="storage-retained-info">
                <strong>{item.appId}</strong>
                <small>{item.label}</small>
              </div>
              <div className="storage-retained-size">
                <strong>{formatBytes(item.bytes, props.locale, '0 B')}</strong>
              </div>
            </div>)}
          </div>
        ) : null}
      </section>;
    })() : null}

    <section className="storage-retained-section" aria-labelledby="storage-retained-title">
      <h4 id="storage-retained-title">{zh ? '保留的核心数据（不会被清理）' : 'Retained Core Data (Protected)'}</h4>
      {protectedCategories.length ? (
        <div className="storage-retained-list">
          {protectedCategories.map(category => {
            const meta = protectedCategoryMeta(category, zh);
            return <div key={category.id} className="storage-retained-row" data-testid={`storage-protected-${category.id}`}>
              <div className="storage-retained-info">
                <strong>{meta.title}</strong>
                <small>{meta.subtitle}</small>
              </div>
              <div className="storage-retained-size">
                <strong>{category.bytes === null || category.bytes === undefined ? (zh ? '未取得用量' : 'Unavailable') : formatBytes(category.bytes, props.locale, '0 B')}</strong>
                <span className="storage-retained-badge">{zh ? '已保护' : 'Protected'}</span>
              </div>
            </div>;
          })}
        </div>
      ) : <p className="storage-muted">{zh ? '正在等待核心目录用量读数。' : 'Waiting for core directory usage readback.'}</p>}
    </section>
  </section>;
}
