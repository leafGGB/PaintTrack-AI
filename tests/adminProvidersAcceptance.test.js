'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPlan, runProvidersAcceptance } = require('../scripts/accept-admin-readonly-local');
const { checkProvidersProjection } = require('./fixtures/admin-providers-projection-postgres.cjs');

const suffix = 'offline_abcdef';

test('Provider 投影验收夹具可加载且导出固定检查函数', () => {
    assert.equal(typeof checkProvidersProjection, 'function');
    assert.deepEqual(createPlan(suffix), {
        database: 'pt_acceptance_offline_abcdef',
        migrationRole: 'pt_migrate_offline_abcdef',
        runtimeRole: 'pt_runtime_offline_abcdef',
        ledgerOwnerRole: 'pt_ledger_owner_' + require('node:crypto').createHash('md5').update('pt_acceptance_offline_abcdef').digest('hex').slice(0, 16),
        adminModelsOwnerRole: 'pt_admin_models_owner_' + require('node:crypto').createHash('md5').update('pt_acceptance_offline_abcdef').digest('hex').slice(0, 16),
        adminProvidersOwnerRole: 'pt_admin_providers_owner_' + require('node:crypto').createHash('md5').update('pt_acceptance_offline_abcdef').digest('hex').slice(0, 16),
        adminPricingOwnerRole: 'pt_admin_pricing_owner_' + require('node:crypto').createHash('md5').update('pt_acceptance_offline_abcdef').digest('hex').slice(0, 16),
    });
});

test('Provider 投影默认与显式 dry-run 不加载夹具、不连接数据库', async () => {
    const environment = new Proxy({}, { getOwnPropertyDescriptor() { assert.fail('dry-run 不应读取环境'); } });
    const dependencies = new Proxy({ suffix }, { get(_, key) {
        if (key === 'suffix') return suffix;
        assert.fail(`dry-run 不应调用依赖 ${String(key)}`);
    } });
    for (const args of [[], ['--dry-run']]) {
        const result = await runProvidersAcceptance({ args, environment }, dependencies);
        assert.equal(result.exitCode, 0);
        assert.equal(result.report.status, 'dry-run');
        assert.deepEqual(result.report.proposed, createPlan(suffix));
        assert.deepEqual(result.report.routes, []);
        assert.deepEqual(result.report.evidence, {
            postgres: { status: 'skipped' },
            http: { status: 'skipped' },
            faultInjection: { status: 'skipped' },
            browser: { status: 'skipped', runInThisAcceptance: false },
        });
    }
});
