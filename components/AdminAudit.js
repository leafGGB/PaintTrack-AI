'use client';

import { useEffect, useState } from 'react';
import { actionLabels, loadAdminAudit, outcomeLabels, resourceTypeLabels } from '@/lib/adminAuditData';

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900';

const readAudit = (params, options) => loadAdminAudit({ ...params, ...options });

function formatTime(value) {
  if (!value) return '—';
  // 固定 UTC 呈现，避免服务端/客户端本地时区差异导致水合不一致。
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
}

// 跨页面切换时保留上次成功结果（仅存本标签页内存，刷新浏览器即失效）：
// 切回本页先用它渲染，同时后台重新读取；读取失败即丢弃缓存并显示错误态。
let lastAuditPage = null;

function useAuditPage(initialFilters) {
  const [query, setQuery] = useState(() => lastAuditPage?.query ?? { filters: initialFilters, cursors: [null] });
  const [resolved, setResolved] = useState(() => lastAuditPage);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await readAudit({ ...query.filters, limit: 20, cursor: query.cursors.at(-1) }, { signal: controller.signal });
        if (!controller.signal.aborted) {
          lastAuditPage = { query, status: 'ready', data };
          setResolved(lastAuditPage);
        }
      } catch {
        if (!controller.signal.aborted) {
          lastAuditPage = null;
          setResolved({ query, status: 'error' });
        }
      }
    }
    load();
    return () => controller.abort();
  }, [query]);

  const state = resolved?.query === query ? resolved : { status: 'loading' };
  return {
    ...state,
    filters: query.filters,
    page: query.cursors.length,
    filter: filters => setQuery({ filters, cursors: [null] }),
    previous: () => setQuery(current => current === query && current.cursors.length > 1
      ? { ...current, cursors: current.cursors.slice(0, -1) } : current),
    next: () => setQuery(current => current === query && state.data?.nextCursor
      ? { ...current, cursors: [...current.cursors, state.data.nextCursor] } : current),
    retry: () => setQuery(current => ({ ...current })),
  };
}

function VersionCell({ before, after }) {
  if (before === null && after === null) return <span className="text-slate-400">—</span>;
  return <span className="whitespace-nowrap text-slate-600">{before ?? '无'} → {after ?? '无'}</span>;
}

function KeysCell({ keys }) {
  if (!keys.length) return <span className="text-slate-400">—</span>;
  return <span className="text-slate-600">{keys.join('、')}</span>;
}

export function AdminAuditView({ catalog }) {
  const items = catalog.status === 'ready' ? catalog.data.items : [];

  return <section className={card} aria-labelledby="admin-audit-title">
    <h2 id="admin-audit-title" className="text-xl font-semibold">风险与审计</h2>
    <p className="mt-2 text-sm leading-6 text-slate-600">
      真实 API 数据 · 只读。按发生时间倒序展示持久审计事件：动作、资源、结果、失败原因码与配置版本前后值。
      邮箱按前两位掩码，操作人 UUID 以短标识呈现。
    </p>
    <p className="mt-2 text-sm leading-6 text-slate-600">
      变更摘要只展示字段名，不展示字段值（值可能含配置片段）；本页也不能代替配置管理，
      任何新增/删除/绑定编辑与价格发布仍未开放。当前唯一写入方是逻辑模型的启用/停用。
    </p>

    <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={event => event.preventDefault()}>
      <label className="flex flex-col gap-1 text-sm">动作
        <select className={input} value={catalog.filters.action}
          onChange={event => catalog.filter({ ...catalog.filters, action: event.target.value })}>
          <option value="all">全部动作</option>
          {Object.entries(actionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">资源类型
        <select className={input} value={catalog.filters.resourceType}
          onChange={event => catalog.filter({ ...catalog.filters, resourceType: event.target.value })}>
          <option value="all">全部资源</option>
          {Object.entries(resourceTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">结果
        <select className={input} value={catalog.filters.outcome}
          onChange={event => catalog.filter({ ...catalog.filters, outcome: event.target.value })}>
          <option value="all">全部结果</option>
          {Object.entries(outcomeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <button type="button" className={button} onClick={catalog.retry} disabled={catalog.status === 'loading'}>刷新</button>
    </form>

    {catalog.status === 'loading' ? <p role="status" className="mt-4 text-sm text-slate-600">正在读取审计事件……</p> : null}
    {catalog.status === 'error' ? <div className="mt-4 flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-rose-700">暂时无法读取审计事件。</p>
      <button type="button" className={button} onClick={catalog.retry}>重试</button>
    </div> : null}

    {catalog.status === 'ready' && (items.length ? <div className="mt-4 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-slate-600"><tr>
          {['发生时间', '动作', '资源', '结果', '操作人', '版本变化', '变更字段', '原因码'].map(label =>
            <th key={label} scope="col" className="whitespace-nowrap p-3">{label}</th>)}
        </tr></thead>
        <tbody>{items.map(item => <tr key={item.eventId} className="border-t border-slate-100 align-top">
          <th scope="row" className="whitespace-nowrap p-3 font-medium">
            {formatTime(item.createdAt)}
            <span className="mt-1 block font-mono text-xs font-normal text-slate-500">{item.eventId.slice(0, 8)}</span>
          </th>
          <td className="whitespace-nowrap p-3">{actionLabels[item.action] || item.action}</td>
          <td className="whitespace-nowrap p-3">
            {resourceTypeLabels[item.resourceType] || item.resourceType}
            <span className="mt-1 block font-mono text-xs text-slate-500">{item.resourceId.slice(0, 8)}</span>
          </td>
          <td className="whitespace-nowrap p-3">
            <span className={item.outcome === 'succeeded' ? 'text-emerald-700' : 'text-rose-700'}>
              {outcomeLabels[item.outcome] || item.outcome}
            </span>
          </td>
          <td className="whitespace-nowrap p-3">
            {item.actor ? <>
              {item.actor.emailMasked}
              <span className="mt-1 block font-mono text-xs text-slate-500">{item.actor.userId.slice(0, 8)}</span>
            </> : <span className="text-slate-500">系统/未记录操作人</span>}
          </td>
          <td className="p-3"><VersionCell before={item.configVersionBefore} after={item.configVersionAfter} /></td>
          <td className="p-3"><KeysCell keys={item.changeSummaryKeys} /></td>
          <td className="whitespace-nowrap p-3">{item.reasonCode || <span className="text-slate-400">—</span>}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p role="status" className="mt-4 text-sm text-slate-600">
      {catalog.page > 1
        ? '这一页没有审计事件。'
        : '没有符合当前筛选条件的审计事件。当前唯一写入方是逻辑模型启用/停用，本地库若从未执行过启停，这里就会是空的。'}
    </p>)}

    <nav className="mt-4 flex flex-wrap items-center gap-3" aria-label="审计事件分页">
      <button type="button" className={button} disabled={catalog.page === 1 || catalog.status === 'loading'} onClick={catalog.previous}>上一页</button>
      <span className="text-sm text-slate-600">第 {catalog.page} 页</span>
      <button type="button" className={button} disabled={!catalog.data?.nextCursor} onClick={catalog.next}>下一页</button>
    </nav>
  </section>;
}

export default function AdminAudit() {
  const catalog = useAuditPage({ action: 'all', resourceType: 'all', outcome: 'all' });
  return <AdminAuditView catalog={catalog} />;
}
