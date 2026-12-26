'use client';

import { useEffect, useState } from 'react';
import { createAdminModelsGateway } from '@/lib/adminModelsData';

const gatewayDefault = createAdminModelsGateway();
const card = 'rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const primary = 'rounded-lg border border-slate-900 bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:border-slate-800 hover:bg-slate-800 disabled:opacity-50';
const input = 'mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900';
const labels = { 'image.generate': '文生图', 'image.edit': '图像编辑', 'video.generate': '文生视频', 'video.generate_from_image': '图生视频', 'video.edit': '视频编辑' };
// 只按稳定错误码提示，不回显服务端正文或异常原文。
const toggleMessages = {
  MFA_REQUIRED: '当前会话不是管理员 MFA 会话，请重新登录并完成 MFA。',
  UNAUTHENTICATED: '会话已失效，请重新登录。',
  ADMIN_MODEL_VERSION_CONFLICT: '目录版本已变化，本次未写入。请重新读取后核对版本再次确认。',
  ADMIN_MODEL_STATE_UNCHANGED: '该模型已处于目标状态，本次未写入。',
  ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED: '没有可用的主路由，无法启用该模型。',
  IDEMPOTENCY_KEY_REUSED: '该幂等键已用于不同请求内容，本次未写入；请重新发起。',
  ADMIN_MODEL_NOT_FOUND: '模型不存在或已被移除。',
  INVALID_ADMIN_MODEL_TOGGLE: '提交内容未通过服务端校验，请检查理由与目录版本。',
  MFA_UNAVAILABLE: 'MFA 服务暂时不可用，请稍后重试。',
  // 这两类若落到兜底文案，会把"权限/来源校验"误读成"服务暂时不可用"，必须显式区分。
  FORBIDDEN: '当前账号没有管理员权限，无法启停模型。',
  ORIGIN_REJECTED: '请求来源校验未通过，请刷新页面后重试。',
};
const toggleFallback = '启停未能完成，请稍后重试；在确认结果前不要重复提交。';
const toggleMessage = code => toggleMessages[code] || toggleFallback;

function newIdempotencyKey() {
  const raw = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return raw.replaceAll('-', '_');
}

// 跨页面切换时保留上次成功结果（仅存本标签页内存，刷新浏览器即失效）：
// 切回本页先按上次的筛选、页码与数据渲染，同时后台重新读取；读取失败即丢弃缓存并显示错误态。
let lastModelsView = null;

export default function AdminModels({ gateway = gatewayDefault } = {}) {
  const [state, setState] = useState(() => lastModelsView
    // 筛选表单的状态可以从已提交的 query 还原，避免把它也塞进缓存（那会让 effect 多一个依赖）。
    ? { filters: { search: lastModelsView.query.q, type: lastModelsView.query.type, enabled: lastModelsView.query.enabled }, ...lastModelsView, status: 'ready', selectedId: null, retry: 0, toggle: null }
    : { status: 'loading', filters: { search: '', type: 'all', enabled: 'all' }, query: { q: '', type: 'all', enabled: 'all', limit: 20 }, cursors: [null], page: 0, selectedId: null, retry: 0, toggle: null });
  // 同一查询/同一页已有数据时不清空：切回页面复用缓存、StrictMode 下 effect 跑两次，
  // 都不该再闪一次加载态；换页或换筛选时查询引用会变，仍然照常显示加载态。
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const requestQuery = state.query;
    const requestCursors = state.cursors;
    const requestPage = state.page;
    setState(current => (current.data && current.query === requestQuery
      && current.cursors === requestCursors && current.page === requestPage
      ? current
      : { ...current, status: 'loading', data: null, selectedId: null }));
    Promise.resolve().then(() => active ? gateway.read({ ...state.query, cursor: state.cursors[state.page] }, { signal: controller.signal }) : null).then(data => {
      if (!active) return;
      lastModelsView = { query: state.query, cursors: state.cursors, page: state.page, data };
      setState(current => ({ ...current, status: 'ready', data }));
    }).catch(error => {
      if (!active) return;
      lastModelsView = null;
      setState(current => ({ ...current, status: 'error', data: null, authError: [401, 403].includes(error?.status) }));
    });
    return () => { active = false; controller.abort(); };
  }, [gateway, state.query, state.page, state.cursors, state.retry]);
  return <AdminModelsView state={state} setState={setState} gateway={gateway} />;
}

export function AdminModelsView({ state, setState, gateway = null }) {
  const patch = changes => setState(current => ({ ...current, ...changes }));
  const updateToggle = changes => setState(current => current.toggle ? { ...current, toggle: { ...current.toggle, ...changes } } : current);
  if (state.status === 'loading') return <section role="status" className={card}>正在加载真实模型目录……</section>;
  if (state.status === 'error') return <section role="alert" className={card}><p>{state.authError ? '请重新完成管理员登录与 MFA 后重试。' : '真实模型目录暂时不可用，请重试；未回退到 Mock。'}</p><button className={`${button} mt-4`} onClick={() => setState(current => ({ ...current, status: 'loading', data: null, retry: current.retry + 1 }))}>重试</button></section>;
  const { data, filters } = state;
  // 防止注入旧 Mock DTO 后错误标记为真实来源。
  if (data?.source !== 'api' || data.mock !== false || data.writesAvailable !== false) return <section role="alert" className={card}>模型数据来源无效，未展示目录。</section>;
  const selected = data.models.find(row => row.id === state.selectedId);
  const filter = (key, value) => patch({ filters: { ...filters, [key]: value } });
  const capabilities = row => row.capabilities.map(value => labels[value] || value).join('、') || '不支持的能力声明';
  const template = row => row.capabilityTemplate ? `${row.capabilityTemplate.key} · v${row.capabilityTemplate.version}` : '未声明';
  const toggle = state.toggle;
  function apply(event) {
    event.preventDefault();
    patch({ query: { q: filters.search.trim(), type: filters.type, enabled: filters.enabled, limit: 20 }, cursors: [null], page: 0, status: 'loading', data: null, selectedId: null, toggle: null });
  }
  function next() {
    if (!data.nextCursor) return;
    patch({ cursors: [...state.cursors.slice(0, state.page + 1), data.nextCursor], page: state.page + 1, status: 'loading', data: null, selectedId: null, toggle: null });
  }
  function toggleFailure(error) {
    const code = typeof error?.code === 'string' ? error.code : null;
    if (code === 'IDEMPOTENCY_KEY_REUSED') return { stage: 'ready', errorCode: code, idempotencyKey: newIdempotencyKey() };
    if (code === 'ADMIN_MODEL_VERSION_CONFLICT') return { stage: 'failed', errorCode: code };
    return { stage: 'failed', errorCode: code };
  }
  async function loadPreview(current) {
    updateToggle({ stage: 'loading', preview: null, errorCode: null, result: null });
    if (!gateway) return updateToggle({ stage: 'failed', errorCode: 'ADMIN_MODEL_TOGGLE_UNAVAILABLE' });
    try {
      const preview = await gateway.previewToggle(current.modelPk);
      updateToggle({ stage: 'ready', preview, expectedVersion: preview.availabilityVersion, nextEnabled: preview.nextEnabled, errorCode: null });
    } catch (error) {
      updateToggle(toggleFailure(error));
    }
  }
  function openToggle(row) {
    const draft = {
      modelPk: row.logicalModelPk, displayName: row.name, logicalModelId: row.id,
      expectedVersion: row.catalogVersion, nextEnabled: !row.enabled, stage: 'loading',
      preview: null, reason: '', errorCode: null, result: null, idempotencyKey: newIdempotencyKey(),
    };
    patch({ toggle: draft });
    Promise.resolve().then(() => loadPreview(draft));
  }
  async function confirmToggle() {
    const current = state.toggle;
    if (!gateway || !current || current.stage !== 'ready' || !current.reason.trim()) return;
    if (current.nextEnabled && !current.preview?.canEnable) return;
    updateToggle({ stage: 'sending', errorCode: null });
    try {
      const result = await gateway.toggle({
        modelPk: current.modelPk, enabled: current.nextEnabled, expectedVersion: current.expectedVersion,
        reason: current.reason.trim(), idempotencyKey: current.idempotencyKey,
      });
      // 用服务端返回的权威版本就地更新该行，避免为一次启停触发整页重读。
      setState(latest => {
        const models = latest.data?.models?.map(row => row.logicalModelPk === current.modelPk
          ? { ...row, enabled: result.enabled, catalogVersion: result.catalogVersion } : row);
        return { ...latest, data: latest.data ? { ...latest.data, models } : latest.data,
          toggle: latest.toggle ? { ...latest.toggle, stage: 'done', result } : { modelPk: current.modelPk, displayName: current.displayName, logicalModelId: current.logicalModelId, expectedVersion: result.catalogVersion, nextEnabled: !result.enabled, stage: 'done', preview: null, reason: current.reason, errorCode: null, result, idempotencyKey: current.idempotencyKey } };
      });
    } catch (error) {
      updateToggle(toggleFailure(error));
    }
  }
  const disabledReason = !toggle?.reason?.trim() ? '请填写变更理由'
    : (toggle?.nextEnabled && !toggle?.preview?.canEnable ? '没有可用的主路由，无法启用' : null);
  return <div className="space-y-6">
    <section className="rounded-2xl border-2 border-sky-300 bg-sky-50 p-6">
      <p className="font-semibold text-sky-900">真实数据 / API</p><h2 className="mt-3 text-2xl font-semibold">模型目录 · 启用与停用</h2>
      <p className="mt-3 text-sm leading-7 text-slate-700">目录本身只读：列表与绑定摘要来自当前数据库投影，不在页面内新增、删除或改写绑定。启用/停用经独立受控端点执行，要求管理员 MFA 会话、必填理由、目录版本校验与幂等键，并与持久审计在同一事务提交；按 2026-11-30 的决定，不再要求每次操作额外补验 300 秒 step-up。</p>
      <p className="mt-2 text-sm leading-7 text-slate-700">停用只影响后续目录可见性与新任务路由：不取消已存在的任务、不改写历史路由快照，也不保证中止已开始的 Provider 请求。启用前必须存在可用的主路由。</p>
      <p className="mt-2 text-sm text-slate-600">价格未授权读取，不等于未配置或免费；当前目录不用于改写历史快照。</p>
      <p className="mt-2 break-all text-xs text-slate-500">快照时间（UTC）：{data.meta?.asOf} · 请求标识：{data.meta?.requestId}</p>
    </section>
    <section className={card} aria-label="模型目录筛选"><form onSubmit={apply}>
      <div className="grid gap-4 md:grid-cols-3">
        <label className="text-sm">搜索名称 / 稳定 ID<input className={input} maxLength={128} value={filters.search} onChange={event => filter('search', event.target.value)} placeholder="输入模型名称或 ID" /></label>
        <label className="text-sm">类型<select className={input} value={filters.type} onChange={event => filter('type', event.target.value)}><option value="all">全部类型</option><option value="image">image · 图像</option><option value="video">video · 视频</option></select></label>
        <label className="text-sm">启用状态<select className={input} value={filters.enabled} onChange={event => filter('enabled', event.target.value)}><option value="all">全部状态</option><option value="true">启用</option><option value="false">禁用</option></select></label>
      </div><button type="submit" className={`${button} mt-4`}>应用筛选</button><p className="mt-3 text-xs text-slate-500">筛选提交到服务器；每页最多 20 项，不代表目录总数。分页读取为独立快照。</p>
    </form></section>
    {toggle ? <section className={card} aria-label="启停确认">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="font-semibold">{toggle.nextEnabled ? '启用模型' : '停用模型'} · 确认</h3>
        <p className="break-all text-xs text-slate-500">{toggle.displayName} · {toggle.logicalModelId}</p>
      </div>
      {toggle.stage === 'loading' ? <p role="status" className="mt-4 text-sm text-slate-600">正在读取当前目录版本与主路由状态……</p> : null}
      {toggle.stage === 'sending' ? <p role="status" className="mt-4 text-sm text-slate-600">正在提交，请勿重复点击……</p> : null}
      {toggle.stage === 'ready' || toggle.stage === 'sending' ? <>
        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-slate-500">当前状态 / 启停版本</dt><dd className="mt-1 font-medium">{toggle.preview.enabled ? '启用' : '禁用'} · v{toggle.expectedVersion}</dd></div>
          <div><dt className="text-slate-500">主路由可用</dt><dd className="mt-1 font-medium">{toggle.preview.routeAvailable ? '是' : '否'}</dd></div>
        </dl>
        <p className="mt-3 text-sm leading-7 text-slate-700">{toggle.nextEnabled
          ? '启用后，若主路由有效，该模型重新进入目录并参与新任务路由。'
          : '停用后停止进入新目录与新任务路由；既有任务、已记录的路由快照与已开始的 Provider 调用不受影响。'}</p>
        {toggle.nextEnabled && !toggle.preview.canEnable ? <p role="alert" className="mt-3 text-sm text-rose-700">没有可用的主路由（需启用且校验通过的主绑定），无法启用；请先修复 Provider 绑定。</p> : null}
        <label className="mt-4 block text-sm">变更理由（必填，最多 500 字）
          <textarea className={input} rows={3} maxLength={500} value={toggle.reason} onChange={event => updateToggle({ reason: event.target.value })} placeholder="例如：上游持续 5xx，临时下线" />
        </label>
        {toggle.errorCode ? <p role="alert" className="mt-3 text-sm text-rose-700">{toggleMessage(toggle.errorCode)}</p> : null}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className={primary} disabled={Boolean(disabledReason) || toggle.stage === 'sending'} onClick={confirmToggle}>确认{toggle.nextEnabled ? '启用' : '停用'}</button>
          <button type="button" className={button} onClick={() => patch({ toggle: null })}>取消</button>
          {disabledReason ? <span className="text-xs text-slate-500">{disabledReason}</span> : null}
        </div>
      </> : null}
      {toggle.stage === 'failed' ? <>
        <p role="alert" className="mt-4 text-sm text-rose-700">{toggleMessage(toggle.errorCode)}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" className={button} onClick={() => loadPreview(toggle)}>重新读取</button>
          <button type="button" className={button} onClick={() => patch({ toggle: null })}>关闭</button>
        </div>
      </> : null}
      {toggle.stage === 'done' ? <>
        <p role="status" className="mt-4 text-sm text-emerald-800">已{toggle.result.enabled ? '启用' : '停用'}，路由配置版本仍为 v{toggle.result.catalogVersion}，启停版本为 v{toggle.result.availabilityVersion}。列表该项已按服务端返回值更新。</p>
        <p className="mt-2 break-all text-xs text-slate-500">审计事件：{toggle.result.auditEventId} · 请求标识：{toggle.result.requestId}{toggle.result.replayed ? ' · 幂等重放，返回的是首次成功结果' : ''}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" className={button} onClick={() => patch({ toggle: null })}>关闭</button>
        </div>
      </> : null}
    </section> : null}
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
      <section className={`${card} min-w-0`} aria-label="模型列表">
        <h3 className="font-semibold">模型列表 · API</h3>
        {!data.models.length ? <p role="status" className="mt-5 text-sm text-slate-500">没有匹配的模型，请调整筛选条件。</p> : <div className="mt-5 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-slate-500"><tr>{['名称 / 稳定 ID', '类型 / 能力', '状态 / 目录版本', '能力模板', 'Provider 绑定', '价格', '操作'].map(title => <th key={title} scope="col" className="whitespace-nowrap px-3 py-3">{title}</th>)}</tr></thead><tbody>{data.models.map(row => <tr key={row.id} className="border-t border-slate-100 align-top">
          <td className="px-3 py-4"><p className="font-medium">{row.name}</p><p className="mt-1 break-all text-xs text-slate-500">{row.id}</p></td>
          <td className="px-3 py-4">{row.type}<p className="mt-1 text-xs text-slate-500">{capabilities(row)}</p></td>
          <td className="whitespace-nowrap px-3 py-4">{row.enabled ? '启用' : '禁用'}<p className="mt-1 text-xs text-slate-500">v{row.catalogVersion}</p></td>
          <td className="px-3 py-4">{template(row)}</td><td className="px-3 py-4">{row.bindings.length ? `${row.bindings.length} 条绑定摘要` : '无绑定'}</td><td className="px-3 py-4">未授权读取</td>
          <td className="whitespace-nowrap px-3 py-4"><div className="flex flex-wrap gap-2">
            <button className={button} aria-pressed={selected?.id === row.id} onClick={() => patch({ selectedId: row.id })}>查看详情</button>
            {data.toggleAvailable ? <button className={button} onClick={() => openToggle(row)}>{row.enabled ? '停用' : '启用'}</button> : null}
          </div></td>
        </tr>)}</tbody></table></div>}
        <div className="mt-5 flex flex-wrap items-center gap-3"><button className={button} disabled={state.page === 0} onClick={() => patch({ page: state.page - 1, status: 'loading', data: null, selectedId: null, toggle: null })}>上一页</button><span className="text-sm text-slate-500">第 {state.page + 1} 页 · 本页 {data.models.length} 项</span><button className={button} disabled={!data.nextCursor} onClick={next}>下一页</button></div>
        <p className="mt-4 text-xs leading-6 text-slate-500">{data.toggleAvailable
          ? '启停入口已由服务端声明为可用；每次操作仍逐次校验管理员 MFA 会话、理由、目录版本与幂等键。'
          : '当前服务端未声明启停能力，页面保持只读；不要据此推断后台已开放写入。'}</p>
      </section>
      <aside className={card} aria-label="模型详情"><h3 className="font-semibold">模型详情 · API</h3>
        {!selected ? <p className="mt-4 text-sm text-slate-500">选择一个模型查看详情。</p> : <><dl className="mt-4 space-y-4 break-words text-sm">{[
          ['名称', selected.name], ['稳定 ID', selected.id], ['模型 UUID', selected.logicalModelPk], ['类型', selected.type], ['启用状态', selected.enabled ? '启用' : '禁用'],
          ['目录版本', selected.catalogVersion], ['能力', capabilities(selected)], ['能力模板', template(selected)], ['参数版本', selected.parameterSchemaVersion ?? '未声明'], ['价格', '未授权读取'],
        ].map(([label, value]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd className="mt-1 font-medium">{value}</dd></div>)}</dl>
          <h4 className="mt-5 text-sm font-semibold">Provider 绑定摘要</h4>{!selected.bindings.length ? <p className="mt-2 text-sm">无绑定</p> : <ul className="mt-3 space-y-3">{selected.bindings.map((binding, index) => <li key={index} className="break-all rounded-lg border border-slate-200 p-3 text-xs leading-6">实例：{binding.providerInstanceId}<br />模型：{binding.providerModelId}<br />{binding.routeRole === 'primary' ? '主路由' : '备用路由'} · 顺序 {binding.routeOrder} · 绑定 v{binding.bindingVersion} · {binding.active ? '绑定启用' : '绑定禁用'}</li>)}</ul>}
          <button className={`${button} mt-5`} onClick={() => patch({ selectedId: null })}>关闭详情</button></>}
        <p className="mt-5 text-xs leading-6 text-slate-500">仅展示白名单标识、主备角色、顺序和版本；不读取 Provider 秘密、地址或实时健康状态。</p>
      </aside>
    </div>
  </div>;
}
