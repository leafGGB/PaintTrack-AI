'use client';

import { Fragment, useEffect, useState } from 'react';
import { loadAdminTasks, statusLabels, taskTypeLabels } from '@/lib/adminTasksData';
import { callStatusLabels, loadAdminProviderCalls } from '@/lib/adminProviderCallsData';
import { loadAdminTaskAudit, submitAdminTaskReview } from '@/lib/adminTaskActionData';
import { classifyTaskReview, countNeedsReview } from '@/lib/adminTasksReview';

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900';
const readTasks = (params, options) => loadAdminTasks({ ...params, ...options });

function formatTime(value) {
  if (!value) return '—';
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
}

let lastTasksPage = null;
function useTasksPage(initialFilters) {
  const [query, setQuery] = useState(() => lastTasksPage?.query ?? { filters: initialFilters, cursors: [null] });
  const [resolved, setResolved] = useState(() => lastTasksPage);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await readTasks({ ...query.filters, limit: 20, cursor: query.cursors.at(-1) }, { signal: controller.signal });
        if (!controller.signal.aborted) {
          lastTasksPage = { query, status: 'ready', data };
          setResolved(lastTasksPage);
        }
      } catch {
        if (!controller.signal.aborted) { lastTasksPage = null; setResolved({ query, status: 'error' }); }
      }
    }
    load();
    return () => controller.abort();
  }, [query]);
  const state = resolved?.query === query ? resolved : { status: 'loading' };
  return { ...state, filters: query.filters, page: query.cursors.length,
    filter: filters => setQuery({ filters, cursors: [null] }),
    previous: () => setQuery(current => current === query && current.cursors.length > 1 ? { ...current, cursors: current.cursors.slice(0, -1) } : current),
    next: () => setQuery(current => current === query && state.data?.nextCursor ? { ...current, cursors: [...current.cursors, state.data.nextCursor] } : current),
    retry: () => setQuery(current => ({ ...current })) };
}
function PageControls({ catalog, label }) {
  return <nav className="mt-4 flex flex-wrap items-center gap-3" aria-label={label}>
    <button type="button" className={button} disabled={catalog.page === 1 || catalog.status === 'loading'} onClick={catalog.previous}>上一页</button>
    <span className="text-sm text-slate-600">第 {catalog.page} 页</span>
    <button type="button" className={button} disabled={!catalog.data?.nextCursor} onClick={catalog.next}>下一页</button>
  </nav>;
}
function ReadStatus({ catalog }) {
  if (catalog.status === 'loading') return <p role="status" className="mt-4 text-sm text-slate-600">正在读取任务……</p>;
  if (catalog.status === 'error') return <div className="mt-4 flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-rose-700">暂时无法读取任务列表。</p><button type="button" className={button} onClick={catalog.retry}>重试</button></div>;
  return null;
}
function LeaseCell({ item }) {
  if (item.status !== 'running') return <span className="text-slate-400">—</span>;
  if (!item.leaseExpiresAt) return <span className="text-slate-600">运行中（无租约）</span>;
  return <span className="text-slate-600">租约至 {formatTime(item.leaseExpiresAt)}</span>;
}
function ResultCell({ result }) {
  if (!result) return <span className="text-slate-400">—</span>;
  const size = result.sizeBytes === null ? '大小未知' : `${result.sizeBytes.toLocaleString('en-US')} B`;
  const archive = result.archive === null ? '未声明归档' : `归档 ${result.archive}`;
  return <span className="text-slate-600">{result.mediaType} · {size} · {archive}</span>;
}
function ErrorCell({ lastError }) {
  if (!lastError) return <span className="text-slate-400">—</span>;
  return <details className="max-w-md"><summary className="cursor-pointer text-sm text-slate-700">查看记录的最后错误{lastError.truncated ? '（已截断）' : ''}</summary>
    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{lastError.text}</pre></details>;
}
const callCache = new Map();
function ProviderCallsPanel({ taskId }) {
  const [state, setState] = useState(() => callCache.get(taskId) ?? { status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    loadAdminProviderCalls({ taskId, limit: 50, signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) { const next = { status: 'ready', data }; callCache.set(taskId, next); setState(next); }
    }).catch(() => { if (!controller.signal.aborted) { callCache.delete(taskId); setState({ status: 'error' }); } });
    return () => controller.abort();
  }, [taskId]);
  if (state.status === 'loading') return <p role="status" className="text-sm text-slate-600">正在读取上游调用……</p>;
  if (state.status === 'error') return <p role="alert" className="text-sm text-rose-700">暂时无法读取该任务的上游调用明细。</p>;
  const { items, truncated, asOf } = state.data;
  if (!items.length) return <p role="status" className="text-sm text-slate-600">该任务没有上游调用记录（可能尚未派发，或派发前就已失败）。</p>;
  return <div className="min-w-0"><p className="text-xs text-slate-500">截至 {formatTime(asOf)} · 按尝试序号升序 · 共 {items.length} 次{truncated ? '（已达上限，更早的尝试未显示）' : ''}</p>
    <div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-slate-600"><tr>
      {['尝试', '状态', 'Provider', '上游作业', '适配器', '上游模型', '绑定 / 配置版本', '恢复', '错误码', '提交时间'].map(label => <th key={label} scope="col" className="whitespace-nowrap p-2">{label}</th>)}
    </tr></thead><tbody>{items.map(item => <tr key={item.callId} className="border-t border-slate-100 align-top">
      <th scope="row" className="whitespace-nowrap p-2 font-medium">#{item.attemptNo}</th><td className="whitespace-nowrap p-2"><span className={item.status === 'unknown' ? 'font-semibold text-amber-700' : ''}>{callStatusLabels[item.status] || item.status}</span></td>
      <td className="whitespace-nowrap p-2">{item.providerName}</td><td className="p-2 font-mono break-all">{item.providerJobId || '—'}</td>
      <td className="whitespace-nowrap p-2">{item.adapterType ? `${item.adapterType}${item.adapterVersion ? `@${item.adapterVersion}` : ''}` : '—'}</td><td className="whitespace-nowrap p-2">{item.upstreamModelName || '—'}</td>
      <td className="whitespace-nowrap p-2">{item.bindingVersion === null ? '—' : `绑定 v${item.bindingVersion}`}{item.providerConfigVersion === null ? null : <span className="block text-slate-500">配置 v{item.providerConfigVersion}</span>}{item.credentialRefVersion === null ? null : <span className="block text-slate-500">凭据 v{item.credentialRefVersion}</span>}</td>
      <td className="whitespace-nowrap p-2">{item.recoveryAttempts}</td><td className="p-2 font-mono">{item.lastErrorCode || '—'}</td><td className="whitespace-nowrap p-2">{formatTime(item.createdAt)}</td>
    </tr>)}</tbody></table></div></div>;
}
const auditCache = new Map();
function TaskAuditPanel({ taskId }) {
  const [cursorStack, setCursorStack] = useState([null]);
  const cursor = cursorStack.at(-1);
  const cacheKey = `${taskId}:${cursor || 'first'}`;
  const [loaded, setLoaded] = useState(() => auditCache.get(cacheKey) ?? { cacheKey, status: 'loading' });
  const state = loaded.cacheKey === cacheKey ? loaded : auditCache.get(cacheKey) ?? { cacheKey, status: 'loading' };
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState(null);
  const [submissionToken, setSubmissionToken] = useState(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadAdminTaskAudit({ taskId, cursor, limit: 20, signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) { const next = { cacheKey, status: 'ready', data }; auditCache.set(cacheKey, next); setLoaded(next); }
    }).catch(() => { if (!controller.signal.aborted) { auditCache.delete(cacheKey); setLoaded({ cacheKey, status: 'error' }); } });
    return () => controller.abort();
  }, [taskId, cursor, cacheKey, refresh]);
  async function submit(event) {
    event.preventDefault();
    if (submitting || !reason.trim()) return;
    setSubmitting(true); setMessage(null);
    try {
      const normalizedReason = reason.trim();
      const normalizedEvidence = evidence.trim() || null;
      const fingerprint = JSON.stringify([taskId, normalizedReason, normalizedEvidence]);
      const token = submissionToken?.fingerprint === fingerprint ? submissionToken : {
        fingerprint, key: crypto.randomUUID().replaceAll('-', ''),
      };
      setSubmissionToken(token);
      const result = await submitAdminTaskReview({ taskId, reason: normalizedReason, evidenceRef: normalizedEvidence, idempotencyKey: token.key });
      setSubmissionToken(null);
      setReason(''); setEvidence('');
      setMessage(result.conflict ? `任务状态已变化（${result.taskStatus}），备注已记录为冲突；未执行处置。`
        : result.replayed ? '已确认此前提交成功，未重复写入。' : '核查备注已保存，任务仍保持 unknown。');
      setCursorStack([null]);
      setRefresh(value => value + 1);
    } catch (error) { setMessage(error.message === 'IDEMPOTENCY_KEY_REUSED' ? '该请求键已用于不同内容；请修改备注后重新提交。' : '备注提交失败，可原样重试以安全核对提交结果。'); }
    finally { setSubmitting(false); }
  }
  return <section className="mt-5 border-t border-slate-200 pt-4" aria-label="核查记录">
    <h3 className="text-sm font-semibold text-slate-900">上游结果核查记录</h3>
    {state.status === 'loading' ? <p role="status" className="mt-2 text-sm text-slate-600">正在读取核查记录……</p> : null}
    {state.status === 'error' ? <div className="mt-2 flex items-center gap-3"><p role="alert" className="text-sm text-rose-700">暂时无法读取核查记录。</p><button type="button" className={button} onClick={() => setRefresh(value => value + 1)}>重试读取</button></div> : null}
    {state.status === 'ready' ? <>
      <ol className="mt-2 space-y-3">{state.data.items.map(item => <li key={item.id} className="border-l-2 border-slate-300 pl-3 text-sm">
        <p className="text-xs text-slate-500">{formatTime(item.createdAt)} · {item.outcome === 'still_unknown' ? '仍未知' : `状态冲突（${item.beforeStatus}）`}</p>
        <p className="mt-1 whitespace-pre-wrap">{item.reason}</p>{item.evidenceRef ? <p className="mt-1 break-all text-xs text-slate-600">证据引用：{item.evidenceRef}</p> : null}
      </li>)}</ol>
      {state.data.items.length === 0 && cursorStack.length === 1 ? <p className="mt-2 text-sm text-slate-600">尚无核查记录。</p> : null}
      <nav className="mt-3 flex items-center gap-3" aria-label="核查记录分页">
        <button type="button" className={button} disabled={cursorStack.length === 1 || state.status === 'loading'} onClick={() => setCursorStack(stack => stack.slice(0, -1))}>更新的记录</button>
        <span className="text-xs text-slate-500">第 {cursorStack.length} 页</span>
        <button type="button" className={button} disabled={!state.data.nextCursor || state.status === 'loading'} onClick={() => setCursorStack(stack => [...stack, state.data.nextCursor])}>更早的记录</button>
      </nav>
    </> : null}
    <form className="mt-4 grid gap-3" onSubmit={submit}>
      <label className="grid gap-1 text-sm">核查备注（必填）<textarea className={input} rows={3} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} required /></label>
      <label className="grid gap-1 text-sm">证据引用（可选）<input className={input} maxLength={256} value={evidence} onChange={event => setEvidence(event.target.value)} /></label>
      <div className="flex flex-wrap items-center gap-3"><button type="submit" className={button} disabled={submitting || !reason.trim()}>记录“仍未知”</button>
        {message ? <p role="status" className="text-sm text-slate-700">{message}</p> : null}</div>
      <p className="text-xs text-slate-500">此操作仅追加核查备注，不改变任务、上游调用或账务状态，不触发重试、取消或供应商请求。</p>
    </form>
  </section>;
}
function ReviewNotice({ items }) {
  const needsReview = countNeedsReview(items);
  if (!needsReview) return null;
  return <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
    <p className="font-semibold">本页有 {needsReview} 个任务的上游结果未知（派发后未取得上游确认）。</p>
    <p className="mt-1">按 §4.3.10 需本人核对：证据不足时保持冻结，不自动重试、不自动退款、不改余额。核对依据是原幂等身份与上游作业号，见该行「查看」中的调用明细。</p>
  </div>;
}
export function AdminTasksView({ catalog }) {
  const [emailDraft, setEmailDraft] = useState(catalog.filters.ownerEmail || '');
  const [expanded, setExpanded] = useState(null);
  const submitEmail = event => { event.preventDefault(); catalog.filter({ ...catalog.filters, ownerEmail: emailDraft.trim() }); };
  const items = catalog.status === 'ready' ? catalog.data.items : [];
  return <section className={card} aria-labelledby="admin-tasks-title">
    <h2 id="admin-tasks-title" className="text-xl font-semibold">任务运营</h2>
    <p className="mt-2 text-sm leading-6 text-slate-600">真实 API 数据 · 只读列表。按创建时间倒序展示任务状态、尝试/恢复计数、租约与结果摘要。不给页面传递任务 payload、幂等键或路由快照原文；邮箱按前两位掩码。</p>
    <p className="mt-2 text-sm leading-6 text-slate-600">上游调用明细和核查记录按需展开。unknown 是派发后未取得上游确认的冻结态，不会被渲染成可重试的失败。核查备注仅用于记录本人已检查的证据，不改变任务或账务状态。</p>
    <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={submitEmail}>
      <label className="flex flex-col gap-1 text-sm">状态<select className={input} value={catalog.filters.status} onChange={event => catalog.filter({ ...catalog.filters, status: event.target.value })}><option value="all">全部状态</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label className="flex flex-col gap-1 text-sm">类型<select className={input} value={catalog.filters.taskType} onChange={event => catalog.filter({ ...catalog.filters, taskType: event.target.value })}><option value="all">全部类型</option><option value="image">图片生成</option><option value="video">视频生成</option></select></label>
      <label className="flex flex-col gap-1 text-sm">核对范围<select className={input} value={catalog.filters.review ?? 'all'} onChange={event => catalog.filter({ ...catalog.filters, review: event.target.value })}><option value="all">全部任务</option><option value="frozen">仅看需人工核对</option></select></label>
      <label className="flex flex-col gap-1 text-sm">按用户邮箱精确筛选<input className={input} type="search" value={emailDraft} placeholder="user@example.com" onChange={event => setEmailDraft(event.target.value)} /></label>
      <button type="submit" className={button} disabled={catalog.status === 'loading'}>查询</button>
      {catalog.filters.ownerEmail ? <button type="button" className={button} onClick={() => { setEmailDraft(''); catalog.filter({ ...catalog.filters, ownerEmail: '' }); }}>清除邮箱</button> : null}
    </form>
    <ReadStatus catalog={catalog} />
    {catalog.status === 'ready' ? <ReviewNotice items={items} /> : null}
    {catalog.status === 'ready' && (items.length ? <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-slate-600"><tr>
      {['创建时间', '类型', '状态', '用户', '逻辑模型', '尝试 / 恢复', '租约', '结果', '详情', '最后错误'].map(label => <th key={label} scope="col" className="whitespace-nowrap p-3">{label}</th>)}
    </tr></thead><tbody>{items.map(item => {
      const review = classifyTaskReview(item);
      return <Fragment key={item.taskId}><tr className={`border-t border-slate-100 align-top${review.needsReview ? ' bg-amber-50/50' : ''}`}>
        <th scope="row" className="whitespace-nowrap p-3 font-medium">{formatTime(item.createdAt)}<span className="mt-1 block font-mono text-xs font-normal text-slate-500">{item.taskId.slice(0, 8)}</span></th>
        <td className="whitespace-nowrap p-3">{taskTypeLabels[item.taskType] || item.taskType}</td>
        <td className="whitespace-nowrap p-3">{statusLabels[item.status] || item.status}{review.needsReview ? <span className="mt-1 block text-xs font-semibold text-amber-700">上游结果未知 · 需人工核对</span> : null}{item.cancelRequestedAt ? <span className="mt-1 block text-xs text-amber-700">已请求取消</span> : null}</td>
        <td className="whitespace-nowrap p-3">{item.owner.emailMasked}<span className="mt-1 block font-mono text-xs text-slate-500">{item.owner.userId.slice(0, 8)}</span></td>
        <td className="whitespace-nowrap p-3">{item.logicalModelId || '—'}</td><td className="whitespace-nowrap p-3">{item.attempts} / {item.maxAttempts}{item.resumeCount ? <span className="mt-1 block text-xs text-slate-500">人工恢复 {item.resumeCount} 次</span> : null}</td>
        <td className="p-3"><LeaseCell item={item} /></td><td className="p-3"><ResultCell result={item.result} /></td>
        <td className="whitespace-nowrap p-3"><button type="button" className={button} aria-expanded={expanded === item.taskId} onClick={() => setExpanded(current => current === item.taskId ? null : item.taskId)}>{expanded === item.taskId ? '收起' : '查看'}</button></td>
        <td className="p-3"><ErrorCell lastError={item.lastError} /></td>
      </tr>{expanded === item.taskId ? <tr className="border-t border-slate-100 bg-slate-50/60"><td colSpan={10} className="p-4"><ProviderCallsPanel taskId={item.taskId} />{review.needsReview ? <TaskAuditPanel taskId={item.taskId} /> : null}</td></tr> : null}</Fragment>;
    })}</tbody></table></div> : <p role="status" className="mt-4 text-sm text-slate-600">{catalog.page > 1 ? '这一页没有任务。' : '没有符合当前筛选条件的任务。'}</p>)}
    <PageControls catalog={catalog} label="任务列表分页" />
  </section>;
}
export default function AdminTasks() {
  const catalog = useTasksPage({ status: 'all', taskType: 'all', ownerEmail: '', review: 'all' });
  return <AdminTasksView catalog={catalog} />;
}
