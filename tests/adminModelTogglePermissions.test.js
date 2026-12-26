'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { grantAdminModelTogglePermission } = require('../lib/server/db/runtimePermissions');

const runtimeRole = 'pt_local_runtime_ci_0123456789ab';
const migrationRole = 'pt_local_migrate_ci_0123456789ab';
const ownerRole = 'pt_admin_models_owner_0123456789abcdef';

function recordingClient({ failAt } = {}) {
    const calls = [];
    return {
        calls,
        async query(text, values) {
            calls.push({ text, values });
            if (failAt && text.includes(failAt)) throw Object.assign(new Error('synthetic failure'), { code: 'SYNTHETIC_FAILURE' });
            if (text.startsWith('SELECT pg_catalog.has_function_privilege')) return { rows: [{ allowed: true }] };
            return { rows: [] };
        },
    };
}

test('启停授权撤销通用审计写权限并用 migration 身份临时切到函数 owner', async () => {
    const client = recordingClient();
    await grantAdminModelTogglePermission(client, runtimeRole, ownerRole, migrationRole);
    const sql = client.calls.map(call => call.text);
    assert.match(sql[0], /REVOKE INSERT ON provider_config_audit_events/);
    assert.match(sql[1], /^GRANT ".+admin_models_owner_.+" TO "pt_local_migrate_.+" WITH INHERIT FALSE, SET TRUE$/);
    assert.equal(sql[2], `SET ROLE "${migrationRole}"`);
    assert.equal(sql[3], `SET ROLE "${ownerRole}"`);
    assert.equal(sql[4], `GRANT EXECUTE ON FUNCTION public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text) TO "${runtimeRole}"`);
    // 预览走固定投影函数，Web 仍不拿 provider/绑定表 SELECT。
    assert.equal(sql[5], `GRANT EXECUTE ON FUNCTION public.admin_model_toggle_preview(uuid) TO "${runtimeRole}"`);
    assert.equal(sql[6], 'RESET ROLE');
    assert.equal(sql[7], 'RESET ROLE');
    assert.match(sql[8], new RegExp(`^REVOKE "${ownerRole}" FROM "${migrationRole}"$`));
    assert.match(sql[9], /has_function_privilege/);
    assert.match(sql[9], /admin_model_toggle\(uuid,uuid,boolean,integer,text,text,text,text\)/);
    assert.match(sql[10], /has_function_privilege/);
    assert.match(sql[10], /admin_model_toggle_preview\(uuid\)/);
});

test('预览函数授权失败同样恢复角色并撤销临时 owner membership', async () => {
    const client = recordingClient({ failAt: 'GRANT EXECUTE ON FUNCTION public.admin_model_toggle_preview' });
    await assert.rejects(grantAdminModelTogglePermission(client, runtimeRole, ownerRole, migrationRole), /synthetic failure/);
    const sql = client.calls.map(call => call.text);
    assert.equal(sql.at(-2), 'RESET ROLE');
    assert.match(sql.at(-1), /^REVOKE "pt_admin_models_owner_.+" FROM "pt_local_migrate_.+"$/);
    assert.equal(sql.some(text => text.includes('has_function_privilege')), false);
});

test('中途授权失败仍恢复角色并撤销临时 owner membership', async () => {
    const client = recordingClient({ failAt: 'GRANT EXECUTE ON FUNCTION public.admin_model_toggle' });
    await assert.rejects(grantAdminModelTogglePermission(client, runtimeRole, ownerRole, migrationRole), /synthetic failure/);
    const sql = client.calls.map(call => call.text);
    assert.equal(sql.at(-2), 'RESET ROLE');
    assert.match(sql.at(-1), /^REVOKE "pt_admin_models_owner_.+" FROM "pt_local_migrate_.+"$/);
    assert.equal(sql.some(text => text.includes('has_function_privilege')), false);
});

test('owner membership 撤销失败会明确阻断授权准备', async () => {
    const client = recordingClient({ failAt: `REVOKE "${ownerRole}" FROM "${migrationRole}"` });
    await assert.rejects(
        grantAdminModelTogglePermission(client, runtimeRole, ownerRole, migrationRole),
        (error) => error.code === 'SYNTHETIC_FAILURE',
    );
    assert.equal(client.calls.some(({ text }) => text.includes('has_function_privilege')), false);
});

test('拒绝非 runtime、非 migration 或非预期 owner 身份且不执行 SQL', async () => {
    for (const args of [
        ['pt_worker_ci_0123456789ab', ownerRole, migrationRole],
        [runtimeRole, 'pt_ledger_owner_0123456789abcdef', migrationRole],
        [runtimeRole, ownerRole, 'pt_runtime_ci_0123456789ab'],
    ]) {
        const client = recordingClient();
        await assert.rejects(grantAdminModelTogglePermission(client, ...args));
        assert.equal(client.calls.length, 0);
    }
});
