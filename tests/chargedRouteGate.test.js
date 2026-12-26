'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const {
    CHARGED_DB_CATALOG_DISABLED,
    resolveChargedRouteGate,
} = require('../lib/server/tasks/chargedRouteGate');

test('未开收费时判为免费路径，目录开关单独打开也不构成收费入口', () => {
    assert.deepEqual(resolveChargedRouteGate({}), { charged: false, databaseCatalog: false, errorCode: null });
    assert.deepEqual(resolveChargedRouteGate({ PAINTTRACK_CHARGED_DB_CATALOG: '1' }),
        { charged: false, databaseCatalog: false, errorCode: null });
});

test('只开收费开关时给出独立固定码，不冒充「没开收费」', () => {
    const gate = resolveChargedRouteGate({ PAINTTRACK_CHARGED_SUBMISSION: '1' });
    assert.equal(gate.charged, true);
    assert.equal(gate.databaseCatalog, false);
    assert.equal(gate.errorCode, CHARGED_DB_CATALOG_DISABLED);
    assert.equal(CHARGED_DB_CATALOG_DISABLED, 'CHARGED_DB_CATALOG_DISABLED');
});

test('两个开关都开才允许收费走数据库目录', () => {
    assert.deepEqual(resolveChargedRouteGate({
        PAINTTRACK_CHARGED_SUBMISSION: '1',
        PAINTTRACK_CHARGED_DB_CATALOG: '1',
    }), { charged: true, databaseCatalog: true, errorCode: null });
});

test('开关只认字符串 1，其他「看着像开着」的取值一律不算', () => {
    for (const value of ['true', '0', 'yes', 'on', 1, true]) {
        const gate = resolveChargedRouteGate({ PAINTTRACK_CHARGED_SUBMISSION: value, PAINTTRACK_CHARGED_DB_CATALOG: value });
        assert.equal(gate.charged, false, `value ${JSON.stringify(value)} must not enable charging`);
        assert.equal(gate.errorCode, null);
    }
});

// 结构性锚点：路由文件是 ESM、测试进程 require 不进来，所以这里只钉住接线事实，
// 不代表运行时行为已验（真正的行为证据在隔离 PostgreSQL 验收里）。
test('route.js 的收费分支走目录工厂，且不再用旧码兜底或回落免费提交', () => {
    const source = readFileSync(join(__dirname, '..', 'app/api/tasks/route.js'), 'utf8');
    assert.match(source, /resolveChargedRouteGate\(process\.env\)/);
    assert.match(source, /if \(gate\.errorCode\) \{[\s\S]*?gate\.errorCode/);
    assert.match(source, /if \(gate\.charged\) \{\s*return createChargedTaskHandler\(\{\s*catalogFactory: \(\{ pool \}\) => createDbModelCatalog\(\{ pool \}\),\s*\}\)\(request\);/);
    // 旧码不再由入口发出：它留着只会让人以为「目录通道没授权」还有另一条路。
    assert.equal(source.includes('CHARGED_SUBMISSION_UNAVAILABLE'), false);
    // 收费路径不回落免费提交（回落=建无快照任务、绕过计费）。
    assert.equal(source.includes('createTasksHandler()(request)'), false);
});
