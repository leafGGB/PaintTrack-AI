const { createTask } = require('../worker/taskQueue');
const { TaskApiError, requestFingerprint } = require('./taskSubmission');
const { assertTaskTypeInputs, inputAssetsFromPayload } = require('./taskInputAssets');
const { toPublicTask } = require('./taskView');

// 这两类任务都必须经可信路由解析：没有 route snapshot，Worker 无从确定 provider、
// 模型与映射版本，任务建出来也只是躺在队列里。
const REQUIRES_TRUSTED_ROUTE = Object.freeze(['video.generate', 'image.edit']);

function createTaskSubmissionService({ pool, routeResolver } = {}) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('pool is required');
    if (routeResolver != null && typeof routeResolver.resolve !== 'function') {
        throw new TypeError('trusted routeResolver must provide resolve');
    }

    return Object.freeze({
        async submit({ ownerId, idempotencyKey, taskType, payload, inputAssets } = {}) {
            const fingerprint = requestFingerprint({ taskType, payload });
            if (REQUIRES_TRUSTED_ROUTE.includes(taskType) && !routeResolver) {
                throw new TaskApiError('MODEL_PARAMETERS_UNSUPPORTED', 409);
            }
            // 引用只认 payload 派生的那一份。允许调用方另传 inputAssets 就等于允许
            // 「引用 B、意图 A」：B 被锁住、阻止删除，而 Worker 按 payload 里的 A 构造请求，
            // 两边对不上却都自认为正确。HTTP 层此前从不传它，引用链在真实路径上一直是死的。
            if (inputAssets !== undefined) {
                throw new TaskApiError('TASK_INPUTS_NOT_ACCEPTED', 400);
            }
            // 任务类型还没声明输入能力时，带素材必须在建任务之前拒绝：
            // 否则会留下「任务建了、引用也写了、但没人执行也无人计价」的悬挂数据。
            const orderedInputAssets = assertTaskTypeInputs(taskType, inputAssetsFromPayload(taskType, payload));
            const { task, inserted } = await createTask(pool, {
                ownerId,
                idempotencyKey,
                requestFingerprint: fingerprint,
                taskType,
                payload,
                routeResolver: routeResolver ?? undefined,
                inputAssets: orderedInputAssets,
            });
            if (!inserted && task.request_fingerprint !== fingerprint) {
                // 同键不同请求必须拒绝，不能把旧任务伪装成这次提交的结果。
                throw new TaskApiError('IDEMPOTENCY_KEY_REUSED', 409);
            }
            return Object.freeze({ task: toPublicTask(task), replayed: !inserted });
        },
    });
}

module.exports = { createTaskSubmissionService, toPublicTask };
