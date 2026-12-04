import { useState } from 'react';
import type { OplFullDrilldownReadback } from '../bridge/oplBridge';

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function readMemoryRefs(readback: OplFullDrilldownReadback): { ref: string; role: string }[] | null {
  const envelope = record(readback.drilldown);
  const root = record(envelope.app_operator_drilldown ?? envelope);
  const refs = record(record(root.ref_family_refs).memory_refs).refs;
  return Array.isArray(refs) ? refs.flatMap(value => {
    const row = record(value);
    return typeof row.ref === 'string' && typeof row.role === 'string' ? [{ ref: row.ref, role: row.role }] : [];
  }) : null;
}
export function MemoryRefsPanel({ locale, read }: { locale: 'zh' | 'en'; read(): Promise<OplFullDrilldownReadback> }) {
  const [refs, setRefs] = useState<{ ref: string; role: string }[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  async function refresh() {
    setBusy(true);
    setError('');
    setStatus('');
    setRefs(null);
    try {
      const value = await read();
      if (value.readback?.exitCode !== 0 && value.drilldown?.status !== 'unsupported') {
        throw new Error(locale === 'zh' ? '读取失败，请重试。' : 'Read failed. Please retry.');
      }
      const result = readMemoryRefs(value);
      setRefs(result);
      if (result === null) setStatus(locale === 'zh' ? '当前运行环境暂未提供记忆引用。' : 'Memory references are not available in this environment.');
      else if (!result.length) setStatus(locale === 'zh' ? '本次读取没有记忆引用。' : 'No memory references in this read.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  return <section data-testid="opl-memory-refs" className="feature-status-panel"><h3>{locale === 'zh' ? '记忆引用' : 'Memory references'}</h3>
    <button type="button" disabled={busy} onClick={refresh}>{locale === 'zh' ? '读取项目记忆引用' : 'Read project memory refs'}</button>
    {error && <p role="alert">{error}</p>}
    <div role="status">{status}</div>
    {refs?.map((item, index) => <p key={`${item.ref}:${index}`}><code>{item.ref}</code> · {item.role}</p>)}
    <small>{locale === 'zh' ? '仅展示当前项目的记忆引用目录；记忆内容的写入与清理由对应模块管理，会话草稿不会自动写入长期记忆。' : 'Shows memory reference pointers for the current project. Memory writes and cleanup are managed by each module; drafts are not long-term memory.'}</small>
  </section>;
}
