'use client';

import { useEffect, useState } from 'react';
import { createAdminModelsGateway } from '@/lib/adminModelsData';
import { formatPricingMicrosUtc, readAdminPricingApi } from '@/lib/adminPricingReadData';

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-6';
const button = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 hover:border-slate-900 hover:bg-slate-100 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-50';
const rowLabels = { scheduled: '待生效', effective: '时间线头', superseded: '已替代', cancelled: '已取消', revoked: '已撤销' };
const headLabels = { current: '当前候选', revoked: '已撤销', disabled: '配置已禁用', model_version_mismatch: '模型身份或版本不匹配',
  unsupported_template: '模板不支持', invalid_config: '配置无效' };
const modelsGateway = createAdminModelsGateway();
const readModels = (cursor, signal) => modelsGateway.read({ limit: 20, cursor }, { signal });
const readTimeline = (cursor, signal, model) => readAdminPricingApi({ modelId: model.id, limit: 20, cursor }, { signal }).then(data => {
  if (data.modelPk !== model.logicalModelPk) throw new Error('ADMIN_PRICING_MODEL_CHANGED');
  return data;
});

// 跨页面切换时保留上次成功结果（仅存本标签页内存，刷新浏览器即失效）：模型目录与各模型时间线分别缓存。
const readPageCache = new Map();

function useReadPage(read, model = null, cacheKey = '') {
  const [query, setQuery] = useState(() => readPageCache.get(cacheKey)?.query ?? { cursors: [null] });
  const [resolved, setResolved] = useState(() => readPageCache.get(cacheKey) ?? null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await read(query.cursors.at(-1), controller.signal, model);
        if (!controller.signal.aborted) {
          readPageCache.set(cacheKey, { query, model, status: 'ready', data });
          setResolved({ query, model, status: 'ready', data });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          readPageCache.delete(cacheKey);
          setResolved({ query, model, status: model && error?.status === 404 ? 'not-found' : 'error' });
        }
      }
    }
    load();
    return () => controller.abort();
  }, [read, model, query, cacheKey]);
  const state = resolved?.query === query && resolved.model === model ? resolved : { status: 'loading' };
  return { ...state, page: query.cursors.length,
    previous: () => setQuery(current => current === query && current.cursors.length > 1
      ? { cursors: current.cursors.slice(0, -1) } : current),
    next: () => setQuery(current => current === query && state.data?.nextCursor
      ? { cursors: [...current.cursors, state.data.nextCursor] } : current),
    retry: () => setQuery(current => ({ ...current })),
    refresh: () => setQuery({ cursors: [null] }),
  };
}

function Pagination({ state, label }) {
  return <nav className="mt-4 flex flex-wrap items-center gap-3" aria-label={label}>
    <button type="button" className={button} disabled={state.page === 1 || state.status === 'loading'} onClick={state.previous}>上一页</button>
    <span className="text-sm text-slate-600">第 {state.page} 页</span>
    <button type="button" className={button} disabled={!state.data?.nextCursor} onClick={state.next}>下一页</button>
  </nav>;
}

function ReadStatus({ state, name }) {
  if (state.status === 'loading') return <p role="status" className="mt-4 text-sm text-slate-600">正在读取{name}……</p>;
  if (state.status === 'not-found') return <p role="status" className="mt-4 text-sm text-slate-600">所选模型已不存在，请重新选择模型或刷新目录。</p>;
  if (state.status === 'error') return <div className="mt-4 flex flex-wrap items-center gap-3">
    <p role="alert" className="text-sm text-rose-700">暂时无法读取{name}。</p>
    <button type="button" className={button} onClick={state.retry}>重试</button>
  </div>;
  return null;
}

// tenths 是账本原子单位（0.1 credit），展示时才转成一位小数。
function formatTenthsCredit(value) {
  const atoms = BigInt(value);
  return `${atoms / 10n}.${atoms % 10n}`;
}

function TierSummary({ row }) {
  const tiers = row.tierSummary;
  // 按张计价没有分辨率维度，档位只决定请求尺寸，不进价格。
  if (row.template === 'image_unit_quantity') return <p className="mt-2 text-sm text-slate-600">图片 · 按张 {formatTenthsCredit(tiers.unitPriceTenths)} credit/张 · 最多 {tiers.maxOutputCount} 张</p>;
  if (row.template === 'image_resolution_quantity') return <p className="mt-2 text-sm text-slate-600">图片 · 分辨率 {tiers.resolutionKeys.join('、')} · 最多 {tiers.maxOutputCount} 张</p>;
  if (row.template === 'video_duration_fps') return <p className="mt-2 text-sm text-slate-600">视频 · 时长 {tiers.minDurationMs}–{tiers.maxDurationMs} ms · 帧率 {tiers.fps.join('、')} fps</p>;
  return <p className="mt-2 text-sm text-slate-600">此模板无可展示的档位摘要。</p>;
}

export function AdminPricingTimelineView({ model, timeline }) {
  const data = timeline.data;
  return <section className={card} aria-labelledby="pricing-timeline">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 id="pricing-timeline" className="font-semibold">版本时间线</h3>
      <button type="button" className={button} onClick={timeline.refresh} disabled={timeline.status === 'loading'}>刷新时间线</button>
    </div>
    <p className="mt-2 break-words text-sm text-slate-600">{model.name} / {model.id}</p>
    <ReadStatus state={timeline} name="定价版本" />
    {timeline.status === 'ready' && <>
      <p className="mt-4 text-sm text-slate-600">数据库采样时间（UTC）：<time dateTime={formatPricingMicrosUtc(data.asOfUs)}>{formatPricingMicrosUtc(data.asOfUs)}</time></p>
      <p className="mt-2 break-words text-sm">候选头：{data.head ? `${headLabels[data.head.state]} · ${data.head.versionId}` : '无'}</p>
      <p className="mt-2 text-xs text-slate-600">候选头不随页内列表选取；受阻时不回退旧版本。候选状态不代表可报价或收费。各页独立采样，刷新从首页开始。</p>
      {data.versions.length ? <ol className="mt-4 divide-y divide-slate-200">{data.versions.map(row => <li className="py-3" key={row.versionId}>
        <h4 className="break-words font-medium">{row.version} · {rowLabels[row.status]}</h4>
        <p className="mt-1 break-all text-xs text-slate-600">版本 ID：{row.versionId}</p>
        <p className="mt-2 text-sm">生效点（UTC）：<time dateTime={formatPricingMicrosUtc(row.effectiveFromUs)}>{formatPricingMicrosUtc(row.effectiveFromUs)}</time></p>
        <TierSummary row={row} />
      </li>)}</ol> : <p role="status" className="mt-4 text-sm text-slate-600">{timeline.page === 1 ? '该模型暂无已发布的定价版本。' : '这一页没有定价版本。'}</p>}
    </>}
    <Pagination state={timeline} label="定价时间线分页" />
  </section>;
}

function AdminPricingTimeline({ model }) {
  const timeline = useReadPage(readTimeline, model, `timeline:${model?.logicalModelPk ?? model?.id ?? ''}`);
  return <AdminPricingTimelineView model={model} timeline={timeline} />;
}

export function AdminPricingView({ catalog, selected, selectModel, children }) {
  const models = catalog.data?.models ?? [];
  const onPage = models.some(model => model.id === selected?.id && model.logicalModelPk === selected?.logicalModelPk);
  return <div className="space-y-6">
    <section className={card} aria-labelledby="pricing-models">
      <h2 id="pricing-models" className="text-xl font-semibold">定价版本摘要</h2>
      <p className="mt-2 text-sm text-slate-600">真实 API 数据 · 只读。仅展示版本状态和档位结构，不展示金额、系数或报价。</p>
      <ReadStatus state={catalog} name="模型目录" />
      {catalog.status === 'ready' && (models.length ? <label className="mt-4 flex flex-wrap items-center gap-3 text-sm">逻辑模型
        <select className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900" value={onPage ? selected.id : ''}
          onChange={event => selectModel(models.find(model => model.id === event.target.value) ?? null)}>
          <option value="">{selected && !onPage ? '所选模型不在本页 · 选择本页模型' : '请选择模型'}</option>
          {models.map(model => <option key={model.logicalModelPk} value={model.id}>{model.name} / {model.id}{model.enabled ? '' : '（已停用）'}</option>)}
        </select>
      </label> : <p role="status" className="mt-4 text-sm text-slate-600">{catalog.page === 1 ? '模型目录为空。' : '这一页没有逻辑模型。'}</p>)}
      <Pagination state={catalog} label="定价模型目录分页" />
      <button type="button" className={`${button} mt-4`} disabled={catalog.status === 'loading'} onClick={catalog.refresh}>刷新目录</button>
      {selected && <button type="button" className={`${button} ml-3 mt-4`} onClick={() => selectModel(null)}>清除选择</button>}
    </section>
    {children}
  </div>;
}

export default function AdminPricing() {
  const catalog = useReadPage(readModels, null, 'models');
  const [selected, selectModel] = useState(null);
  return <AdminPricingView catalog={catalog} selected={selected} selectModel={selectModel}>
    {selected && <AdminPricingTimeline key={selected.logicalModelPk} model={selected} />}
  </AdminPricingView>;
}
