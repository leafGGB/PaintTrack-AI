'use client';

import { useEffect, useState } from 'react';
import {
  formatTenths, kindHints, kindLabels, loadAdminBillingAccounts, loadAdminBillingEvents, sourceTypeLabels,
} from '@/lib/adminBillingData';

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900';

function formatTime(value) {
  if (!value) return '—';
  // 固定 UTC 呈现，避免服务端/客户端本地时区差异导致水合不一致。
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
}

// 纯字符串分组，不经 Number：tenths 上限接近 9.2e18，转 Number 会丢精度。
function groupDigits(whole) {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function showTenths(value) {
  const [whole, frac] = formatTenths(value).split('.');
  return frac ? `${groupDigits(whole)}.${frac}` : groupDigits(whole);
}

function Amount({ tenths }) {
  return <span className="whitespace-nowrap">
    <span className="font-medium tabular-nums">{showTenths(tenths)}</span>
    <span className="mt-1 block text-xs text-slate-500 tabular-nums">{groupDigits(tenths)} tenths</span>
  </span>;
}

function Stat({ label, value, hint, tone }) {
  return <div className="min-w-0 rounded-xl border border-slate-200 p-4">
    <p className="text-xs text-slate-500">{label}</p>
    <p className={`mt-1 text-2xl font-semibold tabular-nums ${tone || 'text-slate-900'}`}>{value}</p>
    {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
  </div>;
}

function ErrorBox({ title, onRetry }) {
  return <div className="mt-4 flex flex-wrap items-center gap-3">
    <p role="alert" className="text-sm text-rose-700">{title}</p>
    <button type="button" className={button} onClick={onRetry}>重试</button>
  </div>;
}

// 跨页面切换时保留上次成功结果（仅存本标签页内存，刷新浏览器即失效）：账户按邮箱、流水按"筛选+游标"分别缓存。
// 切回本页先用上次结果渲染，同时后台重新读取；读取失败即丢弃对应缓存并显示错误态。
const accountsCache = new Map();
const eventsCache = new Map();

// 依赖全部是原始值（email / nonce），不接受对象参数：对象字面量每次渲染都是新引用，
// 会让 effect 反复触发并导致无限重拉。
function useAccounts(email) {
  const [resolved, setResolved] = useState(() => accountsCache.has(email) ? { status: 'ready', data: accountsCache.get(email) } : null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    loadAdminBillingAccounts({ ownerEmail: email, limit: 20 }, { signal: controller.signal })
      .then(data => { accountsCache.set(email, data); if (alive) setResolved({ status: 'ready', data }); })
      .catch(() => { accountsCache.delete(email); if (alive) setResolved({ status: 'error' }); });
    return () => { alive = false; controller.abort(); };
  }, [email, nonce]);
  return { ...(resolved ?? { status: 'loading' }), retry: () => setNonce(value => value + 1) };
}

function useEvents({ kind, userId, ownerEmail }) {
  // 分页游标与筛选条件绑定：筛选一变就自动回到第一页，不会拿旧游标去配新条件。
  const filterKey = `${kind}|${userId}|${ownerEmail}`;
  const [paging, setPaging] = useState(() => ({ key: filterKey, cursors: [null] }));
  const cursors = paging.key === filterKey ? paging.cursors : [null];
  const cursor = cursors.at(-1);
  const cacheKey = `${filterKey}|${cursor}`;
  const [resolved, setResolved] = useState(() => eventsCache.has(cacheKey) ? { status: 'ready', data: eventsCache.get(cacheKey) } : null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    loadAdminBillingEvents({ kind, userId, ownerEmail, limit: 20, cursor }, { signal: controller.signal })
      .then(data => { eventsCache.set(cacheKey, data); if (alive) setResolved({ status: 'ready', data }); })
      .catch(() => { eventsCache.delete(cacheKey); if (alive) setResolved({ status: 'error' }); });
    return () => { alive = false; controller.abort(); };
  }, [kind, userId, ownerEmail, cursor, nonce, cacheKey]);

  const state = resolved ?? { status: 'loading' };
  return {
    ...state,
    page: cursors.length,
    next: () => {
      const nextCursor = state.data?.nextCursor;
      if (nextCursor) setPaging({ key: filterKey, cursors: [...cursors, nextCursor] });
    },
    previous: () => {
      if (cursors.length > 1) setPaging({ key: filterKey, cursors: cursors.slice(0, -1) });
    },
    retry: () => setNonce(value => value + 1),
  };
}

function AccountsTable({ catalog, activeUserId, onInspect }) {
  if (catalog.status === 'loading') return <p role="status" className="mt-4 text-sm text-slate-600">正在读取账户……</p>;
  if (catalog.status === 'error') return <ErrorBox title="暂时无法读取账户余额。" onRetry={catalog.retry} />;
  const accounts = catalog.data.accounts;
  if (!accounts.length) {
    return <p role="status" className="mt-4 text-sm text-slate-600">
      当前数据库没有账户记录。本地开发环境未开启收费入口，账本为空属于预期状态，不代表页面故障。
    </p>;
  }
  return <>
    <div className="mt-4 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-slate-600"><tr>
          {['用户', '可用', '冻结', '合计', ''].map((label, index) =>
            <th key={label || index} scope="col" className="whitespace-nowrap p-3">{label}</th>)}
        </tr></thead>
        <tbody>{accounts.map(account => <tr key={account.userId}
          className={`border-t border-slate-100 align-top ${account.userId === activeUserId ? 'bg-slate-100' : ''}`}>
          <th scope="row" className="whitespace-nowrap p-3 font-medium">
            {account.emailMasked}
            <span className="mt-1 block font-mono text-xs font-normal text-slate-500">{account.userId.slice(0, 8)}</span>
          </th>
          <td className="p-3"><Amount tenths={account.availableTenths} /></td>
          <td className="p-3"><Amount tenths={account.reservedTenths} /></td>
          <td className="p-3"><Amount tenths={account.totalTenths} /></td>
          <td className="p-3">
            <button type="button" className={button} onClick={() => onInspect(account.userId)}>查看流水</button>
          </td>
        </tr>)}</tbody>
      </table>
    </div>
    {catalog.data.truncated ? <p className="mt-3 text-sm text-slate-600">
      仅显示前 20 个账户（按冻结额降序）。可用邮箱精确筛选定位单个账户。
    </p> : null}
  </>;
}

function EventsTable({ catalog }) {
  if (catalog.status === 'loading') return <p role="status" className="mt-4 text-sm text-slate-600">正在读取流水……</p>;
  if (catalog.status === 'error') return <ErrorBox title="暂时无法读取额度流水。" onRetry={catalog.retry} />;
  const items = catalog.data.items;
  if (!items.length) {
    return <p role="status" className="mt-4 text-sm text-slate-600">
      {catalog.page > 1 ? '这一页没有流水。' : '没有符合当前筛选条件的流水记录。'}
    </p>;
  }
  return <div className="mt-4 overflow-x-auto">
    <table className="w-full text-left text-sm">
      <thead className="text-slate-600"><tr>
        {['时间', '类型', '金额', '用户', '任务', '来源'].map(label =>
          <th key={label} scope="col" className="whitespace-nowrap p-3">{label}</th>)}
      </tr></thead>
      <tbody>{items.map(event => <tr key={event.eventId} className="border-t border-slate-100 align-top">
        <th scope="row" className="whitespace-nowrap p-3 font-medium">
          {formatTime(event.createdAt)}
          <span className="mt-1 block font-mono text-xs font-normal text-slate-500">{event.eventId.slice(0, 8)}</span>
        </th>
        <td className="whitespace-nowrap p-3">
          {kindLabels[event.kind] || event.kind}
          <span className="mt-1 block text-xs text-slate-500">{kindHints[event.kind]}</span>
        </td>
        <td className="p-3"><Amount tenths={event.creditTenths} /></td>
        <td className="whitespace-nowrap p-3">
          {event.user.emailMasked}
          <span className="mt-1 block font-mono text-xs text-slate-500">{event.user.userId.slice(0, 8)}</span>
        </td>
        <td className="whitespace-nowrap p-3">
          {event.task ? <>
            {event.task.taskType}
            <span className="mt-1 block font-mono text-xs text-slate-500">{event.task.taskId.slice(0, 8)}</span>
          </> : <span className="text-slate-400">—（不绑定任务）</span>}
        </td>
        <td className="whitespace-nowrap p-3">{sourceTypeLabels[event.sourceType] || event.sourceType}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function AdminBillingView({ accounts, events, filters, onSubmitEmail, onKindChange, onInspectUser, emailDraft, onEmailDraft, onClear }) {
  const summary = accounts.status === 'ready' ? accounts.data.summary : null;
  const eventSummary = events.status === 'ready' ? events.data.summary : null;

  return <section className={card} aria-labelledby="admin-billing-title">
    <h2 id="admin-billing-title" className="text-xl font-semibold">额度与账务</h2>
    <p className="mt-2 text-sm leading-6 text-slate-600">
      真实 API 数据 · 只读。展示账户余额与额度流水，金额一律以 tenths 整数传输
      （10 tenths = 1 额度），不做任何货币换算。邮箱按前两位掩码，支持按完整邮箱精确筛选。
    </p>
    <p className="mt-2 text-sm leading-6 text-slate-600">
      未开放：冻结明细行与结算终态行（Web 运行角色没有 credit_reservations / credit_settlements 读取权），
      以及流水的记账人字段（actor 未授权）。但 reserve / settle / release 三类事件本身就在下方流水里，
      足以还原每个任务的冻结与最终扣费。充值、调账、退款等写操作未开放。
    </p>

    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="账户数" value={summary ? String(summary.accountCount) : '—'} hint="全库口径，不受筛选影响" />
      <Stat label="总可用额度" value={summary ? showTenths(summary.totalAvailableTenths) : '—'}
        hint={summary ? `${groupDigits(summary.totalAvailableTenths)} tenths` : null} />
      <Stat label="总冻结额度" value={summary ? showTenths(summary.totalReservedTenths) : '—'}
        tone={summary && summary.totalReservedTenths !== '0' ? 'text-amber-700' : undefined}
        hint={summary ? `${groupDigits(summary.totalReservedTenths)} tenths` : null} />
      <Stat label="总合计" value={summary ? showTenths(summary.totalTenths) : '—'}
        hint={summary ? `${groupDigits(summary.totalTenths)} tenths` : null} />
    </div>

    <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); onSubmitEmail(); }}>
      <label className="flex flex-col gap-1 text-sm">按用户邮箱精确筛选
        <input className={input} type="search" value={emailDraft} placeholder="user@example.com"
          onChange={event => onEmailDraft(event.target.value)} />
      </label>
      <button type="submit" className={button} disabled={accounts.status === 'loading'}>查询</button>
      {(filters.ownerEmail || filters.userId) ? <button type="button" className={button} onClick={onClear}>清除筛选</button> : null}
    </form>

    <h3 className="mt-6 text-lg font-semibold">账户余额</h3>
    <AccountsTable catalog={accounts} activeUserId={filters.userId} onInspect={onInspectUser} />

    <h3 className="mt-8 text-lg font-semibold">额度流水</h3>
    <div className="mt-3 flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm">类型
        <select className={input} value={filters.kind} onChange={event => onKindChange(event.target.value)}>
          <option value="all">全部类型</option>
          {Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {filters.userId ? <p className="text-sm text-slate-600">
        仅显示该用户流水 <span className="font-mono text-xs">{filters.userId.slice(0, 8)}</span>
        <button type="button" className={`${button} ml-2`} onClick={() => onInspectUser('')}>取消用户筛选</button>
      </p> : null}
      {eventSummary ? <p className="text-sm text-slate-600">
        当前筛选 {eventSummary.eventCount} 条，合计 {showTenths(eventSummary.totalTenths)} 额度
        （{groupDigits(eventSummary.totalTenths)} tenths）
      </p> : null}
    </div>

    <EventsTable catalog={events} />

    <nav className="mt-4 flex flex-wrap items-center gap-3" aria-label="额度流水分页">
      <button type="button" className={button} disabled={events.page === 1 || events.status === 'loading'} onClick={events.previous}>上一页</button>
      <span className="text-sm text-slate-600">第 {events.page} 页</span>
      <button type="button" className={button} disabled={!events.data?.nextCursor || events.status === 'loading'} onClick={events.next}>下一页</button>
    </nav>
  </section>;
}

export default function AdminBilling() {
  // 单一筛选状态源：账户与流水共享同一份 ownerEmail，避免两侧显示不同用户的数字。
  const [filters, setFilters] = useState({ ownerEmail: '', userId: '', kind: 'all' });
  const [emailDraft, setEmailDraft] = useState('');
  const accounts = useAccounts(filters.ownerEmail);
  const events = useEvents(filters);

  return <AdminBillingView
    accounts={accounts}
    events={events}
    filters={filters}
    emailDraft={emailDraft}
    onEmailDraft={setEmailDraft}
    // 只有显式提交/清除才应用输入框内容；切换类型不接受未提交的草稿，避免筛选条件互相污染。
    onSubmitEmail={() => setFilters(current => ({ ...current, ownerEmail: emailDraft.trim() }))}
    onKindChange={kind => setFilters(current => ({ ...current, kind }))}
    onInspectUser={userId => setFilters(current => ({ ...current, userId }))}
    onClear={() => { setEmailDraft(''); setFilters({ ownerEmail: '', userId: '', kind: 'all' }); }}
  />;
}
