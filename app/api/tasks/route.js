import { createChargedTaskHandler, createTasksHandler, createRoutedTaskHandler } from '../../../lib/server/tasks/taskHttp';
import { createLocalMockCatalog, createChargedLocalMockCatalog } from '../../../lib/server/tasks/localMockCatalog';
import { createDbModelCatalog } from '../../../lib/server/tasks/modelCatalogDb';
import { controlledImageOwner, hasControlledImageAccess, assertControlledImageSubmission } from '../../../lib/server/tasks/controlledImageDevelopment';
import { resolveControlledProfile, controlledTaskTypeFor } from '../../../lib/server/tasks/controlledTrialProfile';
import { TaskApiError } from '../../../lib/server/tasks/taskSubmission';
import { resolveChargedRouteGate } from '../../../lib/server/tasks/chargedRouteGate';
import { FLAG as TRUSTED_IMAGE_FLAG, assertTrustedImageTarget, assertTrustedImageSubmission, assertTrustedImageRoute } from '../../../lib/server/tasks/localTrustedImage';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createTasksHandler();
export async function POST(request) {
    if (process.env[TRUSTED_IMAGE_FLAG] !== undefined) {
        try { assertTrustedImageTarget(process.env, process.env.DATABASE_URL, 'runtime'); }
        catch { return Response.json({ error: { code: 'LOCAL_TRUSTED_IMAGE_CONFIG_INVALID' } }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
        return createRoutedTaskHandler({
            catalogFactory: ({ pool }) => createDbModelCatalog({ pool }),
            authorizeSubmission: (context) => assertTrustedImageSubmission(context, request, process.env),
            verifyResolvedRoute: assertTrustedImageRoute,
        })(request);
    }
    if (process.env.PAINTTRACK_LOCAL_CONTROLLED_IMAGE !== undefined) {
        let ownerId;
        let profile;
        let taskType;
        // 三件事任一失败都是「宿主配置不对」：拿固定的 503 码，不让 TypeError 冒成 500。
        // operation 写错（例如 `image-edit`）属于这一类，必须启动即拒，而不是回退成文生图。
        try {
            ownerId = controlledImageOwner(process.env, process.env.DATABASE_URL, 'runtime');
            profile = resolveControlledProfile(process.env);
            taskType = controlledTaskTypeFor(profile, process.env);
        } catch {
            return Response.json({ error: { code: 'CONTROLLED_IMAGE_CONFIG_INVALID' } }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
        }
        return createRoutedTaskHandler({
            catalog: profile.catalog,
            // `image.edit` 只在这个宿主上开放：默认白名单里没有它，别处提交仍是 UNSUPPORTED_TASK_TYPE。
            ...(taskType === 'image.edit' ? { extraTaskTypes: ['image.edit'] } : {}),
            authorizeSubmission(context) {
                assertControlledImageSubmission(context, ownerId, profile.logicalModelId, { taskType });
                if (!hasControlledImageAccess(request, process.env)) throw new TaskApiError('CONTROLLED_IMAGE_HOST_UNAVAILABLE', 503);
            },
        })(request);
    }
    // 收费开关只替换提交实现。数据库目录是**另一个**开关：两个都开才把真实目录接到收费路径，
    // 只开收费开关时给独立固定码（`CHARGED_DB_CATALOG_DISABLED`），
    // 既不复用「没开收费」的错误码，也绝不回落到下方免费提交。
    const gate = resolveChargedRouteGate(process.env);
    if (process.env.PAINTTRACK_LOCAL_MOCK_ROUTING === '1') {
        // 生产或非隔离启动即拒绝，不回退旧提交路径。
        if (process.env.NODE_ENV !== 'development' || process.env.PAINTTRACK_LOCAL_INTERNAL_GUARD !== '1') {
            return Response.json({ error: { code: 'LOCAL_MOCK_ROUTING_FORBIDDEN' } }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
        }
        if (gate.charged) {
            return createChargedTaskHandler({
                catalogFactory: ({ pool }) => createChargedLocalMockCatalog({ environment: process.env, pool }),
            })(request);
        }
        const catalog = createLocalMockCatalog(process.env);
        return createRoutedTaskHandler({
            catalog,
            ...(process.env.PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT === '1' ? { extraTaskTypes: ['image.edit'] } : {}),
        })(request);
    }
    // 收费已开但没拿到目录授权：显式失败，静默回退成免费提交等于绕过计费。
    if (gate.errorCode) {
        return Response.json({ error: { code: gate.errorCode } }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    // 收费 + 数据库目录（双开关）：与免费路径同一个目录来源，只是提交实现换成「报价 + 冻结」。
    // 目录按请求取池构造，目录查不动就是 503 `CATALOG_UNAVAILABLE`，不回落任何免费提交。
    if (gate.charged) {
        return createChargedTaskHandler({
            catalogFactory: ({ pool }) => createDbModelCatalog({ pool }),
        })(request);
    }
    // 免费本地路径：目录来自数据库（`logical_models` + 唯一可用主绑定），
    // 在提交时解析出路由快照并写进任务行（设计 D1：锁值，不在执行时再解析）。
    // 目录查不动就 503 `CATALOG_UNAVAILABLE`，**不**静默回退 `createTasksHandler()`：
    // 回退等于建一条 `route_snapshot IS NULL` 的任务，只有 `MOCK_SCOPE` 兜得住，
    // 而那正是 #119 记录的缺陷形态。
    return createRoutedTaskHandler({
        catalogFactory: ({ pool }) => createDbModelCatalog({ pool }),
    })(request);
}
