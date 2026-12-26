'use client';

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const AdminContext = createContext(null);
const modules = [
  ['', '总览', '当前平台快照'], ['users', '用户', '精确邮箱搜索与用户只读详情'],
  ['models', '模型目录', '真实只读目录；启用/停用经受控端点，需管理员 MFA 会话、理由与版本校验。'],
  ['providers', 'Provider 与路由', '只读查看 Provider 实例配置与逻辑模型的路由绑定。'],
  ['pricing', '定价', '按逻辑模型查看真实定价版本摘要；不展示金额或报价，不开放写入。'],
  ['analytics', '使用分析', '查看默认近 31 天的模型任务量、用户用量与实际结算积分。'],
  ['tasks', '任务运营', '真实只读任务列表：状态、尝试/恢复、租约与结果摘要；可展开查看上游调用明细（含 unknown 证据）。人工裁决未开放。'],
  ['billing', '额度与账务', '账户余额与额度流水只读已接入；冻结/结算明细行与充值、调账、退款等写操作未开放。'],
  ['audit', '风险与审计', '真实只读持久审计：动作、资源、结果、版本变化与变更字段名；变更值、配置管理与价格发布未开放。'],
  ['settings', '系统设置', '只读自检：当前会话门禁、运行身份授权与本地开关摘要；不开放策略写入，也不是环境变量或凭据编辑器。'],
];

const basePath = '/admin';
const accountPath = '/zh/account';

export default function AdminShell({ children }) {
  const pathname = usePathname();
  const active = modules.find(([slug]) => pathname === `${basePath}${slug ? `/${slug}` : ''}`) || modules[0];
  const [state, setState] = useState({ status: 'loading', data: null });
  const summaryRequest = useRef({ sequence: 0, controller: null });

  async function loadSummary() {
    const request = summaryRequest.current;
    const sequence = ++request.sequence;
    request.controller?.abort();
    const controller = new AbortController();
    request.controller = controller;
    setState({ status: 'loading', data: null });
    try {
      const response = await fetch('/api/admin/summary', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
      const body = await response.json();
      if (sequence !== request.sequence || controller.signal.aborted) return;
      if (!response.ok) {
        setState({ status: [401, 403].includes(response.status) ? 'denied' : 'error', data: null });
        return;
      }
      setState({ status: 'ready', data: body.data });
    } catch {
      if (sequence !== request.sequence || controller.signal.aborted) return;
      setState({ status: 'error', data: null });
    }
  }

  useEffect(() => {
    const request = summaryRequest.current;
    loadSummary();
    return () => { ++request.sequence; request.controller?.abort(); };
  }, []);

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    window.location.assign(accountPath);
  }

  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <div className="mx-auto min-h-screen max-w-[1600px] lg:grid lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside className="border-b border-slate-200 bg-white p-5 lg:border-b-0 lg:border-r">
        <Link href={basePath} className="text-lg font-semibold tracking-tight text-slate-900">PaintTrack 管理控制台</Link>
        <nav aria-label="后台导航" className="mt-6 grid grid-cols-2 gap-1 lg:grid-cols-1">
          {modules.map(([slug, label]) => {
            const href = `${basePath}${slug ? `/${slug}` : ''}`;
            const isActive = active[0] === slug;
            return <Link key={slug} href={href} aria-current={isActive ? 'page' : undefined} className={`rounded-xl px-3 py-3 text-sm ${isActive ? 'bg-slate-900 font-semibold text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}>{label}</Link>;
          })}
        </nav>
        <p className="mt-6 text-xs leading-6 text-slate-500">只读为主 · 管理接口逐请求校验管理员身份与 MFA。除逻辑模型启停外，管理写操作尚未开放。</p>
        <a href={accountPath} className="mt-4 inline-block text-sm font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900">返回账户中心</a>
      </aside>
      <div className="min-w-0">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-5">
          <div><p className="text-xs text-slate-500">工作空间 / 管理控制台</p><h1 className="mt-2 text-xl font-semibold">{active[1]}</h1></div>
          <div className="flex items-center gap-4"><span className="text-xs text-slate-500">管理员身份与 MFA 保护</span><button onClick={signOut} className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600">安全退出</button></div>
        </header>
        <main className="p-6 lg:p-8">
          {state.status === 'loading' && <section role="status" className="rounded-2xl border border-slate-200 bg-white p-8 text-slate-600">正在检查管理员会话……</section>}
          {state.status === 'denied' && <section role="alert" className="rounded-2xl border border-amber-200 bg-white p-8"><h2 className="font-semibold text-amber-800">进入后台前必须登录管理员账户并完成 MFA 验证。</h2><a href={accountPath} className="mt-4 inline-block text-sm font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900">返回账户中心</a></section>}
          {state.status === 'error' && <section role="alert" className="rounded-2xl border border-rose-200 bg-white p-8"><h2 className="font-semibold text-rose-700">管理员后台暂时不可用。</h2><button onClick={loadSummary} className="mt-4 rounded-lg border border-slate-200 px-4 py-2 text-sm">重试</button></section>}
          {state.status === 'ready' && <AdminContext.Provider value={{ data: state.data, basePath }}>{children}</AdminContext.Provider>}
        </main>
      </div>
    </div>
  </div>;
}

export function AdminOverview() {
  const { data, basePath } = useContext(AdminContext);
  return <div className="space-y-6">
    <section className="rounded-2xl border border-slate-200 bg-white p-6"><p className="text-xs font-semibold tracking-wider text-slate-900">当前快照 · 真实数据</p><h2 className="mt-3 text-2xl font-semibold">运营概览</h2><p className="mt-3 text-sm leading-6 text-slate-500">计数来自现有汇总 API，不包含增长率、收入或历史趋势；日期筛选尚未开放，当前为全量快照。</p></section>
    <section aria-label="平台指标" className="grid gap-4 sm:grid-cols-3">{[['注册用户', data.counts.users], ['活跃任务', data.counts.activeTasks], ['有效资产', data.counts.activeAssets]].map(([label, value]) => <div key={label} className="rounded-2xl border border-slate-200 bg-white p-6"><p className="text-sm text-slate-500">{label}</p><p className="mt-4 text-3xl font-semibold">{value}</p></div>)}</section>
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]"><section className="rounded-2xl border border-slate-200 bg-white p-6"><h2 className="font-semibold">用户目录</h2><p className="mt-3 text-sm text-slate-500">精确邮箱搜索，查看身份、有效会话数与额度摘要。</p><Link href={`${basePath}/users`} className="mt-5 inline-block text-sm font-semibold text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900">查看用户 →</Link></section><aside className="rounded-2xl border border-slate-200 bg-white p-6"><h2 className="font-semibold">运营提醒</h2><p className="mt-3 text-sm leading-7 text-slate-500">总览、用户、模型、Provider 与路由、定价摘要、使用分析、任务运营（含上游调用明细）、额度与账务、风险与审计、系统设置均已接入真实只读数据；逻辑模型启停经受控端点开放。账务调整、配置管理与价格发布尚未开放。</p></aside></div>
  </div>;
}

export function AdminPendingPage({ module }) {
  const entry = modules.find(([slug]) => slug === module);
  return <section className="rounded-2xl border border-slate-200 bg-white p-8"><span className="rounded-full border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-900">尚未开放</span><h2 className="mt-5 text-xl font-semibold">{entry[1]}</h2><p className="mt-4 max-w-2xl text-sm leading-7 text-slate-500">{entry[2]}</p><p className="mt-4 text-xs text-slate-500">当前仅完成独立页面骨架，不提供模拟数据、管理写操作或未接入功能。</p></section>;
}
