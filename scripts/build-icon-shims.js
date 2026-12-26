#!/usr/bin/env node
'use strict';
/**
 * 生成 lib/shims/icons/<pack>.js：每个图标包只保留仓库实际 import 的图标。
 *
 * 为什么要做：开发模式下打包器不会 tree-shake，直接 import 'react-icons/fa' 会把
 * 整包（fa 1.3MB、md 2.0MB、tb 3.5MB……全仓 19 包共约 18MB 源码）全部解析并内联进
 * sourcemap，实测让 `next dev --turbopack` 首编 /studio 的峰值内存多出约 650MB。
 * shim 只导出用到的图标，导入路径保持不变（由 next.config.js 的别名接管）。
 *
 * 用法：新增或删除 react-icons 图标后运行 `node scripts/build-icon-shims.js`。
 * 若引入的图标尚未生成，构建会报 “export not found / does not provide an export”，
 * 重跑本脚本即可。
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const packageDir = path.join(root, 'node_modules', 'react-icons');
const outDir = path.join(root, 'lib', 'shims', 'icons');
const SCAN_SKIP = new Set(['node_modules', '.git', '.next', '.local-assets', '.workbuddy']);
const SOURCE_EXT = /\.(js|jsx|mjs|cjs|ts|tsx)$/;

function walk(dir, onFile) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SCAN_SKIP.has(entry.name) || entry.name.startsWith('.next')) continue;
        const full = path.join(dir, entry.name);
        if (path.resolve(full) === path.resolve(outDir)) continue;
        if (entry.isDirectory()) walk(full, onFile);
        else if (SOURCE_EXT.test(entry.name)) onFile(full);
    }
}

const importPattern = /import\s*\{([^}]*)\}\s*from\s*['"]react-icons\/([a-z0-9]+)['"]/g;
const usedByPack = new Map();
walk(root, (file) => {
    if (path.resolve(file) === path.resolve(__filename)) return;
    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes('react-icons/')) return;
    let match;
    while ((match = importPattern.exec(source))) {
        const pack = match[2];
        if (!fs.existsSync(path.join(packageDir, pack, 'index.mjs'))) continue;
        if (!usedByPack.has(pack)) usedByPack.set(pack, new Set());
        const names = usedByPack.get(pack);
        for (const spec of match[1].split(',')) {
            const name = spec.trim().split(/\s+as\s+/)[0].trim();
            if (/^[A-Za-z0-9_$]+$/.test(name)) names.add(name);
        }
    }
});

if (usedByPack.size === 0) {
    console.error('未找到任何 react-icons 导入，拒绝清空 lib/shims/icons。');
    process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
let totalIcons = 0;
let totalBytes = 0;
const missing = [];
const written = new Set();

for (const [pack, names] of [...usedByPack].sort(([a], [b]) => a.localeCompare(b))) {
    const indexPath = path.join(packageDir, pack, 'index.mjs');
    const source = fs.readFileSync(indexPath, 'utf8');
    const definitions = new Map();
    const fnPattern = /^export function ([A-Za-z0-9_$]+)\s*\(props\)\s*\{[\s\S]*?^\};/gm;
    let match;
    while ((match = fnPattern.exec(source))) definitions.set(match[1], match[0]);

    const blocks = [];
    for (const name of [...names].sort()) {
        const block = definitions.get(name);
        if (!block) { missing.push(`react-icons/${pack} -> ${name}`); continue; }
        blocks.push(block);
    }
    const outName = `${pack}.js`;
    written.add(outName);
    const header = [
        '// 自动生成：node scripts/build-icon-shims.js（勿手改）。',
        `// 只导出仓库实际引用的 react-icons/${pack} 图标，避免开发模式解析整包。`,
        "import { GenIcon } from 'react-icons/lib';",
        '',
        '',
    ].join('\n');
    const content = header + blocks.join('\n') + '\n';
    fs.writeFileSync(path.join(outDir, outName), content);
    totalIcons += blocks.length;
    totalBytes += Buffer.byteLength(content);
}

if (missing.length) {
    console.error('以下图标在对应包的 index.mjs 里找不到定义：\n  ' + missing.join('\n  '));
    process.exit(1);
}

for (const file of fs.readdirSync(outDir)) {
    if (file.endsWith('.js') && !written.has(file)) fs.unlinkSync(path.join(outDir, file));
}

console.log(`icon shims: ${written.size} packs, ${totalIcons} icons, ${(totalBytes / 1024).toFixed(0)}KB -> lib/shims/icons`);
