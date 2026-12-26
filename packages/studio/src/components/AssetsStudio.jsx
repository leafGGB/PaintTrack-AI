"use client";

import { useEffect, useRef, useState } from 'react';
import useAssets from '../useAssets.js';
import { deleteAsset } from '../taskClient.js';
import { invalidateAssets } from '../assetInvalidations.js';
import ConfirmDialog from './ui/ConfirmDialog.jsx';
import { downloadImage } from '../utils/downloadImage.js';
import CardActionMenu from './CardActionMenu.jsx';

async function downloadVideo(url, filename) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Asset download failed');
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(blobUrl);
  } catch {
    window.open(url, '_blank');
  }
}

export default function AssetsStudio({ accountId, active = true, locale = 'en' }) {
  const zh = locale === 'zh';
  const [media, setMedia] = useState('all');
  const filters = zh ? { all: '全部资产', image: '图片', video: '视频' } : { all: 'All assets', image: 'Images', video: 'Videos' };
  const assets = useAssets(accountId, media, active);
  const [preview, setPreview] = useState(null);
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const scope = useRef(null);
  const identity = `${accountId || ''}:${media}:${active}`;
  scope.current = identity;
  const currentPreview = preview?.scope === identity && assets.items.some((item) => item.id === preview.item.id) ? preview.item : null;
  const currentTarget = target?.scope === identity ? target.item : null;
  const deleting = useRef(false);
  useEffect(() => {
    if (!currentPreview) return;
    const close = (event) => { if (event.key === 'Escape') setPreview(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [currentPreview]);
  async function remove() {
    if (!currentTarget || deleting.current) return;
    const captured = identity;
    deleting.current = true;
    setBusy(true); setError(null);
    try {
      await deleteAsset(currentTarget.id);
      invalidateAssets(accountId, { type: 'deleted', assetId: currentTarget.id });
      if (scope.current !== captured) return;
      setTarget(null); setPreview(null);
    } catch {
      if (scope.current === captured) setError(zh ? '删除失败，请重试。' : 'Deletion failed. Please retry.');
    } finally {
      deleting.current = false;
      if (scope.current === captured) setBusy(false);
    }
  }
  return (
    <section className="h-full overflow-y-auto p-4 sm:p-8 text-ink-1" aria-label={zh ? '我的资产' : 'My assets'}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="text-xl font-semibold">{zh ? '我的资产' : 'My assets'}</h1>
        <div className="flex flex-wrap gap-2">
          <div role="group" aria-label={zh ? '资产分组' : 'Asset type'} className="flex flex-wrap gap-2">
            {Object.entries(filters).map(([value, label]) => <button key={value} type="button" aria-pressed={media === value} className={`rounded-lg border px-4 py-2 text-sm ${media === value ? 'border-primary text-primary' : 'border-line-strong text-ink-3'}`} onClick={() => { if (value !== media) { setMedia(value); setTarget(null); setPreview(null); setBusy(false); setError(null); } }}>{label}</button>)}
          </div>
          <button type="button" className="px-3 text-sm" disabled={assets.loading} onClick={() => void assets.refresh()}>{zh ? '刷新' : 'Refresh'}</button>
        </div>
      </div>
      <p className="text-xs text-ink-3 mb-4">{zh ? '仅展示当前账号已归档的资产。删除后将同步从生成历史中移除。' : 'Only archived assets belonging to this account. Deletion also removes them from generation history.'}</p>
      {assets.error && <div role="alert" className="mb-4 text-amber-200">{zh ? '资产加载失败。' : 'Assets could not be loaded.'}<button type="button" className="ml-3 underline" onClick={() => void assets.retry()}>{zh ? '重试' : 'Retry'}</button></div>}
      {!assets.loading && !assets.error && assets.items.length === 0 && <p className="py-16 text-center text-ink-3">{zh ? '暂无资产' : 'No assets yet'}</p>}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8 gap-3 sm:gap-4">
        {assets.items.map((item) => {
          const isImage = item.mediaType === 'image';
          const filename = `painttrack-${item.id}.${isImage ? 'jpg' : 'mp4'}`;
          const expiryLabel = item.expiresAt
            ? `${zh ? '计划到期：' : 'Scheduled expiry: '}${new Date(item.expiresAt).toLocaleString(zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}`
            : (zh ? '到期时间未登记' : 'Expiry not recorded');
          const download = () => isImage
            ? downloadImage(item.resultUrl, filename)
            : downloadVideo(item.resultUrl, filename);
          const requestDelete = () => {
            setTarget({ scope: identity, item });
            setError(null);
          };
          const stopAndDownload = (event) => {
            event.stopPropagation();
            void download();
          };
          const stopAndDelete = (event) => {
            event.stopPropagation();
            requestDelete();
          };
          return <article key={item.id} className="relative group rounded-lg overflow-hidden border border-line bg-surface-1 shadow-xl hover:border-primary/50 transition-all duration-300 flex flex-col">
            <button type="button" aria-label={zh ? '预览资产' : 'Preview asset'} className={`block w-full ${isImage ? 'aspect-square' : 'aspect-video'} bg-black/40`} onClick={() => setPreview({ scope: identity, item })}>
              {isImage
                ? <img src={item.resultUrl} alt={zh ? '生成图片' : 'Generated image'} loading="lazy" className="w-full h-full object-cover hover:opacity-80 transition-opacity" />
                : <video src={item.resultUrl} preload="metadata" muted loop playsInline className="w-full h-full object-cover hover:opacity-80 transition-opacity" onMouseOver={(event) => { void event.currentTarget.play().catch(() => {}); }} onMouseOut={(event) => { event.currentTarget.pause(); event.currentTarget.currentTime = 0; }} />}
            </button>
            <div className="absolute top-2 right-2 hidden md:flex flex-col gap-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
              <button type="button" aria-label={zh ? '下载资产' : 'Download asset'} title={zh ? '下载' : 'Download'} onClick={stopAndDownload} className="p-2 bg-black/60 rounded-full text-ink-1 hover:bg-primary hover:text-cyan-ink transition-all border border-line">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
              </button>
              <button type="button" aria-label={zh ? '删除资产' : 'Delete asset'} title={zh ? '删除' : 'Delete'} onClick={stopAndDelete} className="p-2 bg-black/60 rounded-full text-danger hover:bg-danger hover:text-ink-1 transition-all border border-line">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" /><line x1="10" y1="11" x2="10" y2="17" /><line x1="14" y1="11" x2="14" y2="17" /></svg>
              </button>
            </div>
            <CardActionMenu
              testId="assets-mobile-actions"
              triggerLabel={zh ? '资产操作' : 'Asset actions'}
              actions={[
                { kind: 'download', label: zh ? '下载' : 'Download', onSelect: download },
                { kind: 'delete', label: zh ? '删除' : 'Delete', danger: true, onSelect: requestDelete },
              ]}
            />
            <div className="p-3 bg-black/80 border-t border-line flex-1 text-xs text-ink-3">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{new Date(item.createdAt).toLocaleDateString()}</span>
                <span className="shrink-0">{(item.sizeBytes / 1024).toFixed(1)} KB</span>
              </div>
              <p className="mt-1 text-[11px] leading-snug text-ink-3">{expiryLabel}</p>
            </div>
          </article>;
        })}
      </div>
      {assets.loading && <p role="status" className="py-6 text-center text-ink-3">{zh ? '加载中…' : 'Loading…'}</p>}
      {assets.nextCursor && !assets.error && <button type="button" disabled={assets.loading} className="block mx-auto my-6 px-5 py-2 rounded-lg border border-line-strong" onClick={() => void assets.loadMore()}>{zh ? '加载更多' : 'Load more'}</button>}
      {currentPreview && <div role="dialog" aria-modal="true" aria-label={zh ? '资产预览' : 'Asset preview'} className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-6" onClick={() => setPreview(null)}><button type="button" className="absolute right-6 top-6" onClick={() => setPreview(null)}>{zh ? '关闭' : 'Close'}</button>{currentPreview.mediaType === 'image' ? <img src={currentPreview.resultUrl} alt="" className="max-w-full max-h-[85vh] object-contain" onClick={(event) => event.stopPropagation()} /> : <video src={currentPreview.resultUrl} controls autoPlay className="max-w-full max-h-[85vh]" onClick={(event) => event.stopPropagation()} />}</div>}
      <ConfirmDialog open={Boolean(currentTarget)} title={zh ? '删除资产？' : 'Delete asset?'} description={zh ? '删除后将无法在资产列表与生成历史中访问。' : 'This asset will no longer be available in assets or generation history.'} confirmLabel={zh ? '删除' : 'Delete'} cancelLabel={zh ? '取消' : 'Cancel'} busyLabel={zh ? '删除中…' : 'Deleting…'} busy={busy} error={error} onConfirm={remove} onCancel={() => { if (!busy) setTarget(null); }} />
    </section>
  );
}
