const fs = require('node:fs');
const path = require('node:path');

// lib/shims/icons 由 `node scripts/build-icon-shims.js` 生成：每个 react-icons 包只导出
// 仓库实际用到的图标，避免开发模式把 19 个整包（约 18MB 源码）解析进模块图。
const iconShimDir = path.join(__dirname, 'lib/shims/icons');
const iconPacks = fs.existsSync(iconShimDir)
    ? fs.readdirSync(iconShimDir)
        .filter((name) => name.endsWith('.js'))
        .map((name) => path.basename(name, '.js'))
    : [];

// design-agent 从 Markdown 代码块渲染语法高亮时，整包入口会拖入全部 Prism 语言、
// highlight.js 与全部主题；改为精简 shim，未注册语言仍回退为纯文本。
const webpackResolveAlias = {
    'react-syntax-highlighter$': path.join(__dirname, 'lib/shims/syntaxHighlighter.js'),
    'react-syntax-highlighter/dist/esm/styles/prism$': path.join(__dirname, 'lib/shims/syntaxHighlighterStyles.js'),
    ...Object.fromEntries(iconPacks.map((pack) => [`react-icons/${pack}$`, path.join(iconShimDir, `${pack}.js`)])),
};
// Turbopack 的 resolveAlias 按键名精确匹配模块名（不做子路径前缀转发），
// 同一份 shim 可直接复用到 `next dev --turbopack`。
const turbopackResolveAlias = {
    'react-syntax-highlighter': './lib/shims/syntaxHighlighter.js',
    'react-syntax-highlighter/dist/esm/styles/prism': './lib/shims/syntaxHighlighterStyles.js',
    ...Object.fromEntries(iconPacks.map((pack) => [`react-icons/${pack}`, `./lib/shims/icons/${pack}.js`])),
};

/** @type {import('next').NextConfig} */
const nextConfig = {
    turbopack: {
        resolveAlias: turbopackResolveAlias,
    },
    // Keep local development and explicit production verification out of the default .next cache.
    ...(process.env.NODE_ENV === 'development' && /^\.next_local_[a-f0-9]{12}$/.test(process.env.PAINTTRACK_DIST_DIR || '')
        ? { distDir: process.env.PAINTTRACK_DIST_DIR } : {}),
    ...(process.env.NODE_ENV === 'production' && /^\.next_verify_[a-f0-9]{12}$/.test(process.env.PAINTTRACK_DIST_DIR || '')
        ? { distDir: process.env.PAINTTRACK_DIST_DIR } : {}),
    webpack(config, { dev }) {
        config.resolve = config.resolve || {};
        config.resolve.alias = {
            ...config.resolve.alias,
            ...webpackResolveAlias,
        };
        if (dev && process.env.PAINTTRACK_DEV_DISABLE_WEBPACK_CACHE === '1') config.cache = false;
        return config;
    },
    async redirects() {
        return [{ source: '/zh/admin/:path*', destination: '/admin/:path*', permanent: true }];
    },
};

module.exports = nextConfig;
