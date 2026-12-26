'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '..');

function loadAssetsStudio(items) {
  const modules = {
    react: React,
    '../useAssets.js': () => ({ items, loading: false, error: null, nextCursor: null, refresh() {}, retry() {}, loadMore() {} }),
    '../taskClient.js': { deleteAsset: async () => {} },
    '../assetInvalidations.js': { invalidateAssets() {} },
    './ui/ConfirmDialog.jsx': { __esModule: true, default: () => null },
    './CardActionMenu.jsx': { __esModule: true, default: ({ testId, triggerLabel }) => React.createElement('div', { 'data-testid': testId }, React.createElement('button', { 'aria-label': triggerLabel })) },
    '../utils/downloadImage.js': { downloadImage() {} },
  };
  const source = fs.readFileSync(path.join(root, 'packages/studio/src/components/AssetsStudio.jsx'), 'utf8');
  const code = transformSync(source, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code;
  const loaded = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${code}\n})`, { AbortController, URL, window: {} })(
    (id) => modules[id] || require(id), loaded, loaded.exports,
  );
  return loaded.exports.default;
}

const assets = [
  { id: 'image-1', mediaType: 'image', mimeType: 'image/png', sizeBytes: 2048, createdAt: '2026-12-03T12:00:00.000Z', resultUrl: '/api/assets/image-1/content' },
  { id: 'video-1', mediaType: 'video', mimeType: 'video/mp4', sizeBytes: 4096, createdAt: '2026-12-03T12:00:00.000Z', resultUrl: '/api/assets/video-1/content' }
];

test('Assets uses Studio-style media cards with protected downloads and touch actions', () => {
  const AssetsStudio = loadAssetsStudio(assets);
  const html = renderToStaticMarkup(React.createElement(AssetsStudio, { accountId: 'account-1' }));

  assert.match(html, /grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8 gap-3 sm:gap-4/);
  assert.match(html, /aspect-square/);
  assert.match(html, /aspect-video/);
  assert.match(html, /object-cover/);
  assert.match(html, /playsInline/);
  assert.match(html, /aria-label="Download asset"/);
  assert.match(html, /aria-label="Delete asset"/);
  assert.match(html, /data-testid="assets-mobile-actions"/);
  assert.match(html, /aria-label="Asset actions"/);
  assert.doesNotMatch(html, />Download<|>Delete</);

  const actionMenu = fs.readFileSync(path.join(root, 'packages/studio/src/components/CardActionMenu.jsx'), 'utf8');
  const generationActions = fs.readFileSync(path.join(root, 'packages/studio/src/components/MobileGenerationActions.jsx'), 'utf8');
  assert.match(actionMenu, /createPortal\([\s\S]*document\.body/);
  assert.match(actionMenu, /aria-haspopup="menu"/);
  assert.match(actionMenu, /md:hidden/);
  assert.match(actionMenu, /h-8 w-8/);
  assert.match(actionMenu, /min-h-8/);
  assert.match(actionMenu, /text-xs/);
  assert.match(actionMenu, /\[scrollbar-width:none\].*\[&::\-webkit-scrollbar\]:hidden/);
  assert.match(actionMenu, /overflow-y-auto/);
  assert.match(actionMenu, /width: 188/);
  assert.match(actionMenu, /position\?\.layout === "grid" \? "grid grid-cols-2"/);
  assert.match(actionMenu, /calculateCardActionMenuPosition/);
  assert.match(generationActions, /import CardActionMenu from ["']\.\/CardActionMenu\.jsx["']/);
  assert.match(generationActions, /<CardActionMenu/);
  assert.match(fs.readFileSync(path.join(root, 'packages/studio/src/components/AssetsStudio.jsx'), 'utf8'), /kind: 'download'[\s\S]*kind: 'delete'/);
  assert.doesNotThrow(() => transformSync(actionMenu, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }));
  assert.doesNotThrow(() => transformSync(generationActions, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }));

  const positionSource = fs.readFileSync(path.join(root, 'packages/studio/src/components/cardActionMenuPosition.js'), 'utf8');
  const positionCode = transformSync(positionSource, { loader: 'js', format: 'cjs' }).code;
  const positionModule = { exports: {} };
  vm.runInNewContext(`(function(module,exports){${positionCode}\n})`, {})(positionModule, positionModule.exports);
  const narrowPosition = positionModule.exports.calculateCardActionMenuPosition(
    { top: 72, left: 150, right: 184, bottom: 116 },
    { left: 90, top: 40, right: 265, bottom: 450 },
    { height: 280 },
    { width: 320, height: 640 },
  );
  assert.equal(narrowPosition.width, 163);
  assert.equal(narrowPosition.left, 96);
  assert.ok(narrowPosition.left >= 96);
  assert.ok(narrowPosition.left + narrowPosition.width <= 259);
  assert.equal(narrowPosition.layout, 'list');

  const compactCardPosition = positionModule.exports.calculateCardActionMenuPosition(
    { top: 110, left: 136, right: 170, bottom: 154 },
    { left: 25, top: 80, right: 180, bottom: 310 },
    { height: 180 },
    { width: 247, height: 722 },
  );
  assert.equal(compactCardPosition.width, 143);
  assert.equal(compactCardPosition.left, 31);
  assert.equal(compactCardPosition.left + compactCardPosition.width, 174);
  assert.equal(compactCardPosition.layout, 'grid');
  assert.ok(compactCardPosition.top >= 86);
  assert.ok(compactCardPosition.top + compactCardPosition.maxHeight <= 304);

  const bottomPosition = positionModule.exports.calculateCardActionMenuPosition(
    { top: 540, left: 246, right: 280, bottom: 584 },
    { left: 90, top: 450, right: 300, bottom: 620 },
    { height: 300 },
    { width: 320, height: 640 },
  );
  assert.equal(bottomPosition.placement, 'above');
  assert.ok(bottomPosition.top >= 456);
  assert.ok(bottomPosition.top + bottomPosition.maxHeight <= 614);

  const imageStudio = fs.readFileSync(path.join(root, 'packages/studio/src/components/ImageStudio.jsx'), 'utf8');
  const videoStudio = fs.readFileSync(path.join(root, 'packages/studio/src/components/VideoStudio.jsx'), 'utf8');
  const promptComposer = fs.readFileSync(path.join(root, 'packages/studio/src/components/prompt/PromptComposer.jsx'), 'utf8');
  const audioStudio = fs.readFileSync(path.join(root, 'packages/studio/src/components/AudioStudio.jsx'), 'utf8');
  const influencerStudio = fs.readFileSync(path.join(root, 'packages/studio/src/components/AiInfluencerStudio.jsx'), 'utf8');
  assert.match(imageStudio, /grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-6/);
  assert.match(videoStudio, /grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6/);
  assert.match(promptComposer, /relative self-stretch w-full px-2 pb-\[env\(safe-area-inset-bottom\)\] md:absolute md:inset-x-0 md:bottom-4 md:mx-auto md:w-\[95%\]/);
  assert.match(videoStudio, /min-h-\[30vh\] md:min-h-\[50vh\]/);
  // 原断言保护空态的居中装饰叠片；叠片（外部 CDN 图）已移除，改为断言空态容器钩子仍在。
  assert.match(videoStudio, /data-video-studio-empty-state/);
  assert.doesNotMatch(videoStudio, /data-video-catalog-status|VIDEO_CATALOG_EMPTY|视频模型目录为空|刷新视频模型/);
  assert.match(audioStudio, /w-full h-full flex flex-col lg:flex-row bg-app-bg/);
  // 仍保护底部固定操作条（shrink-0 + 顶部分隔线 + 全宽 + z-40 叠层）；仅换为黑青令牌并去掉毛玻璃。
  assert.match(audioStudio, /shrink-0 p-4 border-t border-line bg-surface-1\/80 w-full z-40/);
  assert.doesNotMatch(audioStudio, /absolute bottom-0 left-0 w-full lg:w-\[400px\]/);
  assert.doesNotThrow(() => transformSync(audioStudio, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }));
  assert.match(influencerStudio, /flex h-full min-h-0 flex-col overflow-y-auto.*md:flex-row md:overflow-hidden/);
  assert.match(influencerStudio, /mobileBuilderOpen \? "max-h-\[50vh\] min-h-\[300px\]" : "h-\[52px\]"/);
  assert.match(influencerStudio, /order-1 flex min-h-\[420px\].*md:order-none/);
  assert.match(influencerStudio, /flex shrink-0 flex-col items-stretch.*md:flex-row/);
  assert.match(influencerStudio, /width: "min\(100%, 280px\)"/);
  assert.match(influencerStudio, /overflow-x-auto px-3 pb-2.*md:overflow-visible/);
  assert.match(influencerStudio, /history\.length \? "h-\[112px\]" : "h-\[58px\] md:h-full"/);
  assert.match(influencerStudio, /md:hidden.*copy\.gallery\.emptyText\.replace/);
  assert.doesNotThrow(() => transformSync(influencerStudio, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }));
  const sharedActionStudios = ['AiInfluencerStudio', 'CinemaStudio', 'ClippingStudio', 'ImageStudio', 'LipSyncStudio', 'MarketingStudio', 'MotionControlStudio', 'RecastStudio', 'VibeMotionStudio', 'VideoStudio'];
  for (const name of ['CinemaStudio', 'ClippingStudio', 'ImageStudio', 'LipSyncStudio', 'MarketingStudio', 'MotionControlStudio', 'RecastStudio', 'VibeMotionStudio', 'VideoStudio']) {
    const source = fs.readFileSync(path.join(root, `packages/studio/src/components/${name}.jsx`), 'utf8');
    assert.match(source, /min-h-0 flex-1 w-full max-w-7xl mx-auto overflow-y-auto custom-scrollbar/);
    if (name === 'ImageStudio') {
      assert.match(source, /<PromptComposer className="shrink-0" positionClassName="relative /);
      assert.match(source, /<PromptTextarea[\s\S]*?\bcompact\b[\s\S]*?maxHeightMobile=\{96\}/);
      for (const menu of ['model', 'ar']) {
        assert.match(source, new RegExp(`dropdownOpen === "${menu}" && \\(\\s*<PromptPopover\\s+fitViewport\\b`));
      }
      assert.doesNotMatch(source, /positionClassName="order-last basis-full"/);
    } else {
      assert.match(source, /custom-scrollbar pb-4 md:pb-40/);
    }
  }
  for (const name of sharedActionStudios) {
    const source = fs.readFileSync(path.join(root, `packages/studio/src/components/${name}.jsx`), 'utf8');
    assert.match(source, /<MobileGenerationActions/);
    assert.doesNotThrow(() => transformSync(source, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }));
  }
  assert.doesNotMatch(videoStudio, /视频模型目录为空|VIDEO_CATALOG_EMPTY|刷新视频模型/);
  assert.match(html, /\/api\/assets\/image-1\/content/);
  assert.match(html, /\/api\/assets\/video-1\/content/);
  assert.doesNotMatch(html, /prompt|model/i);
});
