'use client';

import { useEffect, useState } from 'react';
import { loadAdminProviderInstances } from '@/lib/adminProvidersData';
import { createAdminModelsGateway } from '@/lib/adminModelsData';

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const modelsGateway = createAdminModelsGateway();
const readInstances = (params, options) => loadAdminProviderInstances({ ...params, ...options });
const readRoutes = (params, options) => modelsGateway.read(params, options);

// 跨页面切换时保留上次成功结果（仅存本标签页内存，刷新浏览器即失效）：按缓存键区分实例与路由两份目录。
const catalogCache = new Map();

function useCatalogPage(read, initialFilters, cacheKey) {
  const [query, setQuery] = useState(() => catalogCache.get(cacheKey)?.query ?? { filters: initialFilters, cursors: [null] });
  const [resolved, setResolved] = useState(() => catalogCache.get(cacheKey) ?? null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await read({ ...query.filters, limit: 20, cursor: query.cursors.at(-1) }, { signal: controller.signal });
        if (!controller.signal.aborted) {
          catalogCache.set(cacheKey, { query, status: 'ready', data });
          setResolved({ query, status: 'ready', data });
        }
      } catch {
        if (!controller.signal.aborted) {
          catalogCache.delete(cacheKey);
          setResolved({ query, status: 'error' });
        }
      }
    }
    load();
    return () => controller.abort();
  }, [read, query, cacheKey]);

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

function PageControls({ catalog, label }) {
  return <nav className="mt-4 flex flex-wrap items-center gap-3" aria-label={label}>
    <button type="button" className={button} disabled={catalog.page === 1 || catalog.status === 'loading'} onClick={catalog.previous}>上一页</button>
    <span className="text-sm text-slate-600">第 {catalog.page} 页</span>
    <button type="button" className={button} disabled={!catalog.data?.nextCursor} onClick={catalog.next}>下一页</button>
  </nav>;
}

function ReadStatus({ catalog, name }) {
  if (catalog.status === 'loading') return <p role="status" className="mt-4 text-sm text-slate-600">正在读取{name}……</p>;
  if (catalog.status === 'error') return <div className="mt-4 flex flex-wrap items-center gap-3">
    <p role="alert" className="text-sm text-rose-700">暂时无法读取{name}。</p>
    <button type="button" className={button} onClick={catalog.retry}>重试</button>
  </div>;
  return null;
}

export function AdminProvidersView({ instances, routes }) {
  return <div className="space-y-6">
    <section className={card} aria-labelledby="admin-provider-instances">
      <h2 id="admin-provider-instances" className="text-xl font-semibold">Provider 实例</h2>
      <p className="mt-2 text-sm text-slate-600">真实 API 数据 · 只读。启停状态来自实例配置。</p>
      <label className="mt-4 flex flex-wrap items-center gap-3 text-sm">启停状态
        <select className="rounded-lg border border-slate-300 bg-white px-3 py-2 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900" value={instances.filters.enabled}
          onChange={event => instances.filter({ enabled: event.target.value })}>
          <option value="all">全部状态</option><option value="true">启用</option><option value="false">禁用</option>
        </select>
      </label>
      <ReadStatus catalog={instances} name="Provider 实例" />
      {instances.status === 'ready' && (instances.data.providers.length ? <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-slate-600"><tr>
            {['显示名', 'Slug', '实例 ID', '启停状态', '配置版本'].map(label => <th key={label} scope="col" className="whitespace-nowrap p-3">{label}</th>)}
          </tr></thead>
          <tbody>{instances.data.providers.map(row => <tr key={row.providerInstanceId} className="border-t border-slate-100">
            <th scope="row" className="p-3 font-medium">{row.displayName || '—'}</th>
            <td className="p-3">{row.slug}</td><td className="p-3 font-mono text-xs">{row.providerInstanceId}</td>
            <td className="whitespace-nowrap p-3">{row.enabled ? '启用' : '禁用'}</td><td className="p-3">{row.configVersion}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p role="status" className="mt-4 text-sm text-slate-600">{instances.page > 1 ? '这一页没有 Provider 实例。' : '没有符合当前筛选条件的 Provider 实例。'}</p>)}
      <PageControls catalog={instances} label="Provider 实例分页" />
    </section>

    <section className={card} aria-labelledby="admin-provider-routes">
      <h2 id="admin-provider-routes" className="text-xl font-semibold">模型路由摘要</h2>
      <p className="mt-2 text-sm text-slate-600">真实 API 数据 · 只读。按逻辑模型展示绑定，单独分页。</p>
      <ReadStatus catalog={routes} name="模型路由摘要" />
      {routes.status === 'ready' && (routes.data.models.length ? <ul className="mt-4 divide-y divide-slate-200">
        {routes.data.models.map(model => <li key={model.id} className="py-4">
          <h3 className="break-words font-semibold">{model.name} <span className="text-sm font-normal text-slate-600">/ {model.id}</span></h3>
          {model.bindings.length ? <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-sm" aria-label={`${model.id} 的路由绑定`}>
              <thead className="text-slate-600"><tr>
                {['角色', '顺序', '实例 ID', '上游模型 ID', '绑定版本', '绑定状态'].map(label => <th key={label} scope="col" className="whitespace-nowrap p-2">{label}</th>)}
              </tr></thead>
              <tbody>{model.bindings.map(binding => <tr key={`${binding.routeRole}:${binding.routeOrder}:${binding.providerModelId}`} className="border-t border-slate-100">
                <td className="whitespace-nowrap p-2">{binding.routeRole === 'primary' ? '主路由' : '备用路由'}</td>
                <td className="p-2">{binding.routeOrder}</td>
                <td className="p-2 font-mono text-xs">{binding.providerInstanceId}</td><td className="p-2 font-mono text-xs">{binding.providerModelId}</td>
                <td className="p-2">{binding.bindingVersion}</td><td className="whitespace-nowrap p-2">{binding.active ? '启用' : '禁用'}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p className="mt-2 text-sm text-slate-600">此模型暂无路由绑定。</p>}
        </li>)}
      </ul> : <p role="status" className="mt-4 text-sm text-slate-600">{routes.page > 1 ? '这一页没有逻辑模型。' : '模型目录为空。'}</p>)}
      <PageControls catalog={routes} label="模型路由摘要分页" />
    </section>
  </div>;
}

export default function AdminProviders() {
  const instances = useCatalogPage(readInstances, { enabled: 'all' }, 'instances');
  const routes = useCatalogPage(readRoutes, {}, 'routes');
  return <AdminProvidersView instances={instances} routes={routes} />;
}
