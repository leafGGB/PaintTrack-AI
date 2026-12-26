'use strict';

// 渲染门禁：权限矩阵必须在页面上如实呈现三件事——谁能读、谁不该读、哪个对象根本不存在。
// 判据不依赖数据读取：直接渲染 RulesCard，避免测试因网络/数据库不可用而失真。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '..');
const RUNTIME = 'pt_local_runtime_000000000000';
const WORKER = 'pt_local_worker_000000000000';

function loadRolesCard() {
    const modules = {
        react: React,
        '@/lib/adminSettingsData': { loadAdminSettings: () => Promise.reject(new Error('渲染门禁不应发起读取')) },
    };
    const code = transformSync(fs.readFileSync(path.join(root, 'components/AdminSettings.js'), 'utf8'), {
        loader: 'jsx', format: 'cjs', jsx: 'automatic',
    }).code;
    const loaded = { exports: {} };
    vm.runInNewContext('(function(require,module,exports){' + code + '\n})', { AbortController, URLSearchParams })(
        id => (modules[id] ? modules[id] : require(id)), loaded, loaded.exports);
    return loaded.exports.RolesCard;
}

function roles(overrides = {}) {
    return {
        objects: [
            { key: 'providerCalls', label: '上游调用明细表', kind: 'table', ident: 'public.provider_calls', present: true },
            { key: 'projectionCalls', label: '上游调用明细投影', kind: 'function', ident: 'public.admin_provider_calls_read(uuid,integer)', present: true },
        ],
        roles: [
            {
                name: RUNTIME, family: 'runtime', familyLabel: 'Web 运行身份',
                grants: [{ key: 'projectionCalls', label: '上游调用明细投影', kind: 'function', privileges: ['EXECUTE'] }],
            },
            {
                name: WORKER, family: 'worker', familyLabel: 'Worker',
                grants: [{ key: 'providerCalls', label: '上游调用明细表', kind: 'table', privileges: ['SELECT', 'INSERT'] }],
            },
        ],
        flags: [],
        runtimeWrites: [],
        scope: { objectCount: 2, roleCount: 2, checkedBy: 'acl' },
        ...overrides,
    };
}

test('矩阵按角色分列、按对象分行，权限渲染成单字母且完整名在 title 上', () => {
    const RolesCard = loadRolesCard();
    const html = renderToStaticMarkup(RolesCard({ roles: roles() }));

    assert.match(html, /本库角色权限矩阵/);
    assert.match(html, /Web 运行身份/);
    assert.match(html, new RegExp(RUNTIME));
    assert.match(html, /上游调用明细表/);
    // Worker 那格是 S + I；运行身份在明细表上应是「—」（没有该权限）。
    assert.match(html, /title="SELECT"[^>]*>S</);
    assert.match(html, /title="INSERT"[^>]*>I</);
    assert.match(html, /title="EXECUTE"[^>]*>X</);
    assert.match(html, /S 读 · I 插 · U 改 · D 删/);
    assert.match(html, /本库未发现越权/);
});

test('越权与缺失都要渲染出来，且红灯优先出现', () => {
    const RolesCard = loadRolesCard();
    const html = renderToStaticMarkup(RolesCard({
        roles: roles({
            objects: [
                { key: 'providerCalls', label: '上游调用明细表', kind: 'table', ident: 'public.provider_calls', present: false },
                { key: 'projectionCalls', label: '上游调用明细投影', kind: 'function', ident: 'public.admin_provider_calls_read(uuid,integer)', present: true },
            ],
            flags: [
                { code: 'MISSING_OBJECT', severity: 'warn', message: '有 1 个被检对象在本库不存在（迁移可能未应用）：上游调用明细表' },
                { code: 'PUBLIC_GRANT', severity: 'danger', message: 'PUBLIC 对本库被检对象持有权限（应为空）：上游调用明细表(SELECT)' },
            ],
        }),
    }));

    assert.match(html, /PUBLIC_GRANT/);
    assert.match(html, /MISSING_OBJECT/);
    assert.match(html, /对象不存在/, '缺失对象必须在对应行标出，而不是只在页首说一句');
    assert.doesNotMatch(html, /本库未发现越权/, '有漂移时不得再显示「一切正常」');
    assert.ok(html.indexOf('PUBLIC_GRANT') < html.indexOf('MISSING_OBJECT'), '红灯排在告警之前');
});

test('运行身份的写权限只做如实陈列，不渲染成错误', () => {
    const RolesCard = loadRolesCard();
    const html = renderToStaticMarkup(RolesCard({
        roles: roles({ runtimeWrites: [{ key: 'providerCalls', label: '上游调用明细表', kind: 'table', privileges: ['INSERT'] }] }),
    }));
    assert.match(html, /运行身份仍持有写权限/);
    assert.match(html, /如实陈列，未按越权处理/);
});
