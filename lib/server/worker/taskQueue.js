const { randomUUID } = require('node:crypto');
const { TASK_STATUS } = require('./taskStateMachine');
const { WORKFLOW_READINESS_CAPABILITY } = require('../tasks/workflowTemplateV1');
const { LOCAL_MOCK_WORKFLOW_ROUTE, isLocalMockWorkflowRoute } = require('../tasks/localMockCatalog');
const { attachInputAssets, lockInputAssets, normalizeInputAssets } = require('../tasks/taskInputAssets');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

class TaskQueueError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'TaskQueueError';
        this.code = code;
    }
}

function assertPositiveInteger(value, name) {
    if (!Number.isInteger(value) || value <= 0) {
        throw new TypeError(`${name} must be a positive integer`);
    }
}

function assertNonNegativeInteger(value, name) {
    if (!Number.isInteger(value) || value < 0) {
        throw new TypeError(`${name} must be a non-negative integer`);
    }
}

function normalizeTaskRow(row) {
    return row ? { ...row } : null;
}

async function withTransaction(pool, callback) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// 创建任务是唯一会生成新任务的入口，因此归属、幂等键和请求指纹在这里强制校验。
// 幂等键在 owner 范围内唯一：同一 owner 用同一键并发提交时，只有一个 INSERT 生效，
// 另一个会在同一事务里读回原任务，由调用方比较指纹后决定"重放"还是"同键不同请求"。
async function createTask(pool, {
    ownerId, idempotencyKey, requestFingerprint, taskType, payload,
    routeResolver, maxAttempts = 3, availableAt = new Date(), inputAssets,
}) {
    if (!pool || typeof pool.connect !== 'function') {
        throw new TypeError('pool is required');
    }
    if (typeof ownerId !== 'string' || !UUID_PATTERN.test(ownerId)) {
        throw new TypeError('ownerId must be a UUID');
    }
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
        throw new TypeError('idempotencyKey must be 8-128 URL-safe characters');
    }
    if (typeof requestFingerprint !== 'string' || !FINGERPRINT_PATTERN.test(requestFingerprint)) {
        throw new TypeError('requestFingerprint must be a lowercase sha256 hex digest');
    }
    if (typeof taskType !== 'string' || taskType.trim() === '') {
        throw new TypeError('taskType is required');
    }
    assertPositiveInteger(maxAttempts, 'maxAttempts');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new TypeError('payload must be an object');
    }

    if (routeResolver !== undefined && (!routeResolver || typeof routeResolver.resolve !== 'function')) {
        throw new TypeError('routeResolver must provide resolve when supplied');
    }
    // 校验并排序放在事务外：参数错误不该先开一个事务再去回滚。
    const orderedInputAssets = normalizeInputAssets(inputAssets);

    return withTransaction(pool, async (client) => {
        if (routeResolver) {
            const existing = await client.query(
                `SELECT * FROM generation_tasks WHERE owner_id = $1::uuid AND idempotency_key = $2 FOR SHARE`,
                [ownerId, idempotencyKey],
            );
            if (existing.rowCount === 1) return { task: normalizeTaskRow(existing.rows[0]), inserted: false };
        }
        const route = routeResolver ? await routeResolver.resolve({ taskType: taskType.trim(), payload }) : null;
        const inserted = routeResolver
            ? await client.query(
                `INSERT INTO generation_tasks
                    (owner_id, idempotency_key, request_fingerprint, task_type, payload, max_attempts, available_at, updated_at,
                     logical_model_pk, route_snapshot, route_snapshot_version, route_snapshot_hash)
                 VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7, now(), $8::uuid, $9::jsonb, $10, $11)
                 ON CONFLICT (owner_id, idempotency_key) DO NOTHING
                 RETURNING *`,
                [ownerId, idempotencyKey, requestFingerprint, taskType.trim(), JSON.stringify(payload), maxAttempts, availableAt,
                    route.logicalModelPk, JSON.stringify(route.routeSnapshot), route.routeSnapshotVersion, route.routeSnapshotHash],
            )
            : await client.query(
                `INSERT INTO generation_tasks
                    (owner_id, idempotency_key, request_fingerprint, task_type, payload, max_attempts, available_at, updated_at)
                 VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7, now())
                 ON CONFLICT (owner_id, idempotency_key) DO NOTHING
                 RETURNING *`,
                [ownerId, idempotencyKey, requestFingerprint, taskType.trim(), JSON.stringify(payload), maxAttempts, availableAt],
            );
        if (inserted.rowCount === 1) {
            const task = normalizeTaskRow(inserted.rows[0]);
            // 只有「确实新建了任务」才建立引用：幂等重放必须原样返回旧任务，
            // 否则调用方事后删掉那张图，重试同一个键就会变成 INPUT_ASSET_UNAVAILABLE。
            // 锁与引用写入都在本事务内：先锁素材、再写引用，中间没有可被软删除插入的窗口。
            if (orderedInputAssets.length > 0) {
                await lockInputAssets(client, { ownerId, inputAssets: orderedInputAssets });
                await attachInputAssets(client, { taskId: task.id, ownerId, inputAssets: orderedInputAssets });
            }
            return { task, inserted: true };
        }

        const existing = await client.query(
            `SELECT * FROM generation_tasks WHERE owner_id = $1::uuid AND idempotency_key = $2`,
            [ownerId, idempotencyKey],
        );
        if (existing.rowCount !== 1) {
            // 唯一冲突后原行又不可见，说明并发删除或权限异常；不能把它当成成功重放。
            throw new TaskQueueError('CREATE_CONFLICT', 'Idempotent task could not be read back');
        }
        return { task: normalizeTaskRow(existing.rows[0]), inserted: false };
    });
}

// 参数编号只由本模块固定传入；任务内容与批准范围始终作为参数传递。
//
// 载荷形态按 task_type 分派，**不再把 task_type 写死成 image.generate**：写死会让带可信
// 路由的 Worker 永远领不到视频任务（视频的 payload 没有 outputCount），表现为任务一直
// 排队、界面等到超时、门禁计数停在 0/0/0 —— 看起来像"模型太慢"，其实是根本没派发。
// 两个分支保留的都是"执行器只处理单结果"这一前提：生图必须 outputCount=1，视频必须带
// 整秒时长。未知 task_type 一律 false（失败关闭），不放宽。
//
// `image.edit` 也要求 outputCount=1，并且额外要求 payload 里有 `imageAssetId`：没有素材 ID
// 的图生图任务在领取这一步就漏过去，会在执行器里以 INPUT_ASSET_UNAVAILABLE 结束——看起来
// 像"读图失败"，实际是任务本身不该存在。
function routePayloadScope() {
    return `CASE generation_tasks.task_type
        WHEN 'image.generate' THEN generation_tasks.payload->'outputCount' = '1'::jsonb
        WHEN 'image.edit' THEN (generation_tasks.payload->'outputCount' = '1'::jsonb
            AND generation_tasks.payload ? 'imageAssetId')
        WHEN 'video.generate' THEN (generation_tasks.payload ? 'durationMs')
        ELSE false END`;
}

function approvedRoutePredicate(parameter) {
    return `EXISTS (SELECT 1 FROM jsonb_to_recordset($${parameter}::jsonb)
        AS approved(model_pk uuid, snapshot_version integer, snapshot_hash text, snapshot jsonb, owner_id uuid)
        WHERE ${routePayloadScope()}
          AND (approved.owner_id IS NULL OR generation_tasks.owner_id = approved.owner_id)
          AND generation_tasks.logical_model_pk = approved.model_pk
          AND generation_tasks.route_snapshot_version = approved.snapshot_version
          AND generation_tasks.route_snapshot_hash = approved.snapshot_hash
          AND generation_tasks.route_snapshot = approved.snapshot
          AND generation_tasks.payload->>'logicalModelId' = approved.snapshot->>'logicalModelId')`;
}

const MOCK_SCOPE = "(route_snapshot IS NULL OR route_snapshot->>'adapterType' = 'mock')";

function taskTypeScope(allowedTaskTypes, parameter) {
    return allowedTaskTypes === undefined ? '' : `generation_tasks.task_type = ANY($${parameter}::text[])`;
}

const WORKFLOW_TASK_SCOPE = "COALESCE(jsonb_typeof(payload) = 'object' AND payload ? '_workflow', false)";

function routeScope(approvedRoutesJson, mockOnly, allowedTaskTypes, readinessRouteHash, localMockWorkflow, workflowOnly = false) {
    const clauses = [];
    const values = [];
    // Both callers reserve $1-$3 for their fixed parameters.
    if (approvedRoutesJson !== undefined) clauses.push(approvedRoutePredicate(3 + values.push(approvedRoutesJson)));
    else if (mockOnly) clauses.push(MOCK_SCOPE);
    const typeScope = taskTypeScope(allowedTaskTypes, 4 + values.length);
    if (typeScope) {
        clauses.push(typeScope);
        values.push(allowedTaskTypes);
    }
    const notWorkflow = `NOT ${WORKFLOW_TASK_SCOPE}`;
    // A historical approval still applies to ordinary tasks, but is not a readiness for workflows.
    // Mock's NULL-snapshot legacy scope is likewise for ordinary tasks only.
    if (workflowOnly) {
        clauses.push(WORKFLOW_TASK_SCOPE,
            `generation_tasks.task_type = $${3 + values.push(WORKFLOW_READINESS_CAPABILITY.taskType)}::text`,
            `generation_tasks.route_snapshot_hash = $${3 + values.push(readinessRouteHash)}`);
    } else if (readinessRouteHash !== undefined) {
        clauses.push(`(${notWorkflow} OR route_snapshot_hash = $${3 + values.push(readinessRouteHash)})`);
    } else if (localMockWorkflow) {
        const { taskType, modelPk, snapshotIdentity } = LOCAL_MOCK_WORKFLOW_ROUTE;
        const typeParam = 3 + values.push(taskType);
        const modelParam = 3 + values.push(modelPk);
        const identityParam = 3 + values.push(JSON.stringify(snapshotIdentity));
        clauses.push(`(${notWorkflow} OR (task_type = $${typeParam}::text
            AND logical_model_pk = $${modelParam}::uuid AND route_snapshot @> $${identityParam}::jsonb))`);
    } else {
        clauses.push(notWorkflow);
    }
    return { sql: `AND ${clauses.join(' AND ')}`, values };
}

function normalizeAllowedTaskTypes(allowedTaskTypes) {
    if (allowedTaskTypes === undefined) return undefined;
    if (!Array.isArray(allowedTaskTypes) || allowedTaskTypes.length < 1 || allowedTaskTypes.length > 8
        || allowedTaskTypes.some(type => typeof type !== 'string' || type.trim() === '')) {
        throw new TypeError('allowedTaskTypes must be a non-empty array of unique strings');
    }
    const normalized = allowedTaskTypes.map(type => type.trim());
    if (new Set(normalized).size !== normalized.length) {
        throw new TypeError('allowedTaskTypes must be a non-empty array of unique strings');
    }
    return normalized;
}

async function recoverExpiredTasks(client, approvedRoutesJson, mockOnly = false, allowedTaskTypes, readinessRouteHash, localMockWorkflow = false) {
    return recoverExpiredTasksInScope(client,
        routeScope(approvedRoutesJson, mockOnly, allowedTaskTypes, readinessRouteHash, localMockWorkflow && mockOnly));
}

async function recoverExpiredTasksInScope(client, scope) {
    // Recovery only clears expired task leases; a new workflow lease still requires claim_gate.
    // 预算判断一律看 `attempts - resume_count`：resume_count 是人工恢复追加的额度，
    // 不该让"本地故障 + 恢复"把自动重试预算的账算糊（0035 起两套计数分开）。
    const result = await client.query(
        `UPDATE generation_tasks
         SET status = CASE
                 WHEN attempts - resume_count < max_attempts THEN $1
                 ELSE $2
             END,
             available_at = CASE
                 WHEN attempts - resume_count < max_attempts THEN now()
                 ELSE available_at
             END,
             lease_token = NULL,
             lease_expires_at = NULL,
             worker_id = NULL,
             last_error = CASE
                 WHEN attempts - resume_count >= max_attempts
                     THEN COALESCE(last_error, 'Task lease expired after maximum attempts')
                 ELSE last_error
             END,
             updated_at = now(),
             completed_at = CASE
                 WHEN attempts - resume_count < max_attempts THEN completed_at
                 ELSE COALESCE(completed_at, now())
             END
         WHERE status = $3 AND lease_expires_at <= now()
           ${scope.sql}
         RETURNING id, status`,
        [TASK_STATUS.QUEUED, TASK_STATUS.FAILED, TASK_STATUS.RUNNING, ...scope.values],
    );
    return result.rowCount;
}

async function claimNextTask(pool, {
    workerId, leaseSeconds = 60, taskType, taskId, approvedRoutes, allowedTaskTypes, mockOnly = false,
    readinessId, readinessRouteHash, localMockWorkflow = false, workflowOnly = false,
} = {}) {
    if (!pool || typeof pool.connect !== 'function') {
        throw new TypeError('pool is required');
    }
    if (typeof workerId !== 'string' || workerId.trim() === '') {
        throw new TypeError('workerId is required');
    }
    assertPositiveInteger(leaseSeconds, 'leaseSeconds');
    if (taskType !== undefined && (typeof taskType !== 'string' || taskType.trim() === '')) {
        throw new TypeError('taskType must be a non-empty string when provided');
    }
    if (taskId !== undefined && (typeof taskId !== 'string' || !UUID_PATTERN.test(taskId))) {
        throw new TypeError('taskId must be a UUID when provided');
    }

    if (typeof mockOnly !== 'boolean' || (approvedRoutes !== undefined && (mockOnly || !Array.isArray(approvedRoutes)
        || approvedRoutes.length < 1 || approvedRoutes.length > 16 || approvedRoutes.some(route => !route
            || !UUID_PATTERN.test(route.model_pk) || !Number.isInteger(route.snapshot_version) || route.snapshot_version < 1
            || !FINGERPRINT_PATTERN.test(route.snapshot_hash) || !route.snapshot || typeof route.snapshot !== 'object'
            || (route.owner_id !== undefined && (typeof route.owner_id !== 'string' || !UUID_PATTERN.test(route.owner_id))))))) {
        throw new TypeError('Invalid queue route scope');
    }
    if ((readinessId !== undefined || readinessRouteHash !== undefined)
        && (typeof readinessId !== 'string' || !UUID_PATTERN.test(readinessId)
            || typeof readinessRouteHash !== 'string' || !FINGERPRINT_PATTERN.test(readinessRouteHash)
            || !approvedRoutes?.some(route => route.snapshot_hash === readinessRouteHash))) {
        throw new TypeError('Workflow readiness must identify an approved route');
    }
    if (typeof localMockWorkflow !== 'boolean' || (localMockWorkflow && !mockOnly)) {
        throw new TypeError('Local Mock workflows require an explicit Mock queue scope');
    }
    const normalizedAllowedTaskTypes = normalizeAllowedTaskTypes(allowedTaskTypes);
    const workflowTaskType = WORKFLOW_READINESS_CAPABILITY.taskType;
    if (typeof workflowOnly !== 'boolean' || (workflowOnly && (readinessId === undefined || mockOnly || localMockWorkflow
        || approvedRoutes?.length !== 1 || (taskType !== undefined && taskType.trim() !== workflowTaskType)
        || (normalizedAllowedTaskTypes && !normalizedAllowedTaskTypes.includes(workflowTaskType))))) {
        throw new TypeError('Workflow-only queue requires readiness for one approved V1 route');
    }
    const approvedRoutesJson = approvedRoutes === undefined ? undefined : JSON.stringify(approvedRoutes);
    const scope = routeScope(approvedRoutesJson, mockOnly, normalizedAllowedTaskTypes, readinessRouteHash, localMockWorkflow, workflowOnly);
    return withTransaction(pool, async (client) => {
        await recoverExpiredTasksInScope(client, scope);
        // `attempts - resume_count < max_attempts` 是防御条件：预算已尽的 queued 行不该再被领取。
        // 正常路径不会出现（failTask 会直接判 failed），但恢复或人工改库可能留下这种行；
        // 真被领走会让 attempts 超过 CHECK 上界，写入失败而不是"多跑一次"。
        const selected = await client.query(
            `SELECT *
             FROM generation_tasks
             WHERE status = $1 AND available_at <= now()
               AND attempts - resume_count < max_attempts
               AND ($2::text IS NULL OR task_type = $2)
               AND ($3::uuid IS NULL OR id = $3::uuid)
               ${scope.sql}
             ORDER BY available_at ASC, created_at ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1`,
            [TASK_STATUS.QUEUED, taskType ? taskType.trim() : null, taskId || null, ...scope.values],
        );
        if (selected.rowCount === 0) {
            return null;
        }

        const task = selected.rows[0];
        const workflow = isWorkflowTask(task);
        if (workflowOnly && (!workflow || task.task_type !== workflowTaskType)) {
            throw new TaskQueueError('WORKFLOW_WORKER_READINESS_UNAVAILABLE', 'Unexpected workflow-only queue candidate');
        }
        if (workflow && !(localMockWorkflow
            && isLocalMockWorkflowRoute(task.task_type, task.logical_model_pk, task.route_snapshot))) {
            const unavailable = 'WORKFLOW_WORKER_READINESS_UNAVAILABLE';
            if (readinessId === undefined || task.route_snapshot_hash !== readinessRouteHash) {
                throw new TaskQueueError(unavailable, 'Workflow claim requires readiness for the task route');
            }
            const gate = await client.query(`SELECT public.workflow_worker_readiness_claim_gate(
                $1::uuid,$2::uuid,$3::text,$4::uuid,$5::integer,$6::text,$7::jsonb,$8::jsonb
            ) AS allowed`, [readinessId, task.id, task.task_type, task.logical_model_pk, task.route_snapshot_version,
                task.route_snapshot_hash, JSON.stringify(task.route_snapshot), JSON.stringify(WORKFLOW_READINESS_CAPABILITY)]);
            if (gate.rows.length !== 1 || gate.rows[0]?.allowed !== true) {
                throw new TaskQueueError(unavailable, 'Workflow claim gate did not confirm readiness');
            }
        }
        const leaseToken = randomUUID();
        const updated = await client.query(
            `UPDATE generation_tasks
             SET status = $1,
                 attempts = attempts + 1,
                 lease_token = $2::uuid,
                 lease_expires_at = now() + ($3::text || ' seconds')::interval,
                 worker_id = $4,
                 updated_at = now()
             WHERE id = $5 AND status = $6
             RETURNING *`,
            [TASK_STATUS.RUNNING, leaseToken, leaseSeconds, workerId.trim(), task.id, TASK_STATUS.QUEUED],
        );
        if (updated.rowCount !== 1) {
            throw new TaskQueueError('CLAIM_CONFLICT', 'Task could not be claimed');
        }
        return normalizeTaskRow(updated.rows[0]);
    });
}

async function heartbeatTask(pool, { taskId, leaseToken, leaseSeconds = 60 }) {
    assertPositiveInteger(leaseSeconds, 'leaseSeconds');
    const result = await pool.query(
        `UPDATE generation_tasks
         SET lease_expires_at = now() + ($1::text || ' seconds')::interval,
             updated_at = now()
         WHERE id = $2 AND status = $3 AND lease_token = $4::uuid AND lease_expires_at > now()
         RETURNING *`,
        [leaseSeconds, taskId, TASK_STATUS.RUNNING, leaseToken],
    );
    if (result.rowCount !== 1) {
        throw new TaskQueueError('LEASE_LOST', 'Task lease is no longer valid');
    }
    return normalizeTaskRow(result.rows[0]);
}

// 成功必须同时写入结果描述符：succeeded 却没有结果会让用户看到一个"成功但什么都没有"的任务。
// result 只保存可审计的结构化摘要（媒体类型、大小、来源、归档状态），不保存生成内容本身。
function assertTaskResult(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new TypeError('result must be an object');
    }
    return result;
}

/**
 * 终态释放：任务一旦落进 succeeded/failed/cancelled，就在**同一条语句**里
 * ①释放输入引用（`task_input_assets.released_at`）②给仍是 NULL 的参考图登记用后即删的过期时间。
 *
 * 为什么必须同一条语句，而不是在 JS 里判断之后再补一条 UPDATE：
 * `failTask` 的最终状态由 SQL 里的 CASE 决定（可能回到 queued 重试），JS 侧拿不到
 * "这一轮到底是不是终态"；交给数据库判断，重试分支才不会误释放。
 *
 * 为什么 `expires_at` 只在 IS NULL 时写：
 * 出图结果归档时已登记 7 天保留期，若它又被当作参考图，不能因为一次终态就被改短成 1 小时；
 * 反之手写上传的参考图没有保留期，第一次释放就定成 1 小时。
 *
 * 释放被写入而不删除引用行：恢复、审计、以及「这份素材当时被哪个任务用过」都依赖这些行。
 * 依赖 `updated` 这个 CTE 提供的 id/status；调用方的 UPDATE 必须 `RETURNING *`。
 */
const TERMINAL_RELEASE_CTE = `
    released AS (
        UPDATE task_input_assets AS t
           SET released_at = now(), release_reason = updated.status
          FROM updated
         WHERE t.task_id = updated.id AND t.released_at IS NULL
           AND updated.status IN ('succeeded', 'failed', 'cancelled')
    ), expiring AS (
        UPDATE assets AS a
           SET expires_at = now() + interval '1 hour'
          FROM task_input_assets AS t
         WHERE t.task_id IN (SELECT id FROM updated WHERE status IN ('succeeded', 'failed', 'cancelled'))
           AND a.id = t.asset_id AND a.expires_at IS NULL
    )`;

function isWorkflowTask(task) {
    return task?.payload != null && Object.hasOwn(task.payload, '_workflow');
}

async function completeTaskWithResult(pool, { taskId, leaseToken, result }, workflow) {
    const taskResult = assertTaskResult(result);
    const updated = await pool.query(
        `WITH updated AS (
         UPDATE generation_tasks
         SET status = $1,
             result = $6::jsonb,
             lease_token = NULL,
             lease_expires_at = NULL,
             worker_id = NULL,
             completed_at = now(),
             updated_at = now()
         WHERE id = $2 AND status = $3 AND lease_token = $4::uuid AND lease_expires_at > now()
           AND COALESCE(jsonb_typeof(payload) = 'object' AND payload ? '_workflow', false) = $5::boolean
         RETURNING *),${TERMINAL_RELEASE_CTE}
         SELECT * FROM updated`,
        [TASK_STATUS.SUCCEEDED, taskId, TASK_STATUS.RUNNING, leaseToken, workflow, JSON.stringify(taskResult)],
    );
    if (updated.rowCount !== 1) {
        throw new TaskQueueError('LEASE_LOST', 'Task lease or completion path no longer matches');
    }
    return normalizeTaskRow(updated.rows[0]);
}

async function completeTask(pool, args) {
    return completeTaskWithResult(pool, args, false);
}

async function completeWorkflowTask(client, { taskId, leaseToken, result }) {
    if (result?.kind !== 'asset' || result.mediaType !== 'image' || result.archive !== 'ready'
        || typeof result.assetId !== 'string' || !UUID_PATTERN.test(result.assetId)) {
        throw new TaskQueueError('WORKFLOW_OUTPUT_IMAGE_REQUIRED', 'Workflow completion requires an archived image');
    }
    if (typeof client?.release !== 'function') {
        throw new TypeError('Workflow completion requires a checked-out database client');
    }
    // Fails before the task update if a caller passed a client without an open transaction.
    // The owning transaction must commit or roll back archive, provider call, task and run together.
    await client.query('SAVEPOINT workflow_task_completion');
    try {
        const updated = await completeTaskWithResult(client, { taskId, leaseToken, result }, true);
        const attachment = await client.query(
            `SELECT run_id, output_asset_id, attached FROM public.workflow_run_attach_output($1::uuid,$2::uuid,$3::uuid)`,
            [updated.owner_id, updated.id, result.assetId],
        );
        const row = attachment.rows[0];
        if (attachment.rowCount !== 1 || typeof row?.run_id !== 'string' || !UUID_PATTERN.test(row.run_id)
            || row.output_asset_id !== result.assetId || typeof row.attached !== 'boolean') {
            throw new TaskQueueError('WORKFLOW_OUTPUT_ATTACH_FAILED', 'Workflow attachment did not confirm the output asset');
        }
        await client.query('RELEASE SAVEPOINT workflow_task_completion');
        return updated;
    } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT workflow_task_completion').catch(() => {});
        throw error;
    }
}

// terminal=true 表示"这类错误重试也没用"（例如供应商拒绝请求），立即进入 failed，不再浪费重试预算。
// 默认按"自动预算还有剩就回队列"判断，而自动预算 = attempts - resume_count：
// resume_count 记的是人工恢复次数，恢复额外追加的执行额度不该被算成"自动重试已经用过"。
// preservePreviousError=true 用于"下游护栏码"：这类错误只是上一次执行留下的结果，本身不携带根因。
// 任务上已有 last_error 时保留它，避免把真正的原因（例如被放弃的工作进程）覆盖成"不许复用历史调用"。
async function failTask(pool, {
    taskId, leaseToken, errorMessage, retryDelaySeconds = 0, terminal = false, preservePreviousError = false,
}) {
    assertNonNegativeInteger(retryDelaySeconds, 'retryDelaySeconds');
    if (typeof terminal !== 'boolean') {
        throw new TypeError('terminal must be a boolean');
    }
    if (typeof preservePreviousError !== 'boolean') {
        throw new TypeError('preservePreviousError must be a boolean');
    }
    const safeMessage = typeof errorMessage === 'string' && errorMessage.trim()
        ? errorMessage.trim().slice(0, 1000)
        : 'Task failed';
    const giveUp = terminal ? 'true' : 'attempts - resume_count >= max_attempts';
    const updated = await pool.query(
        `WITH updated AS (
         UPDATE generation_tasks
         SET status = CASE
                 WHEN ${giveUp} THEN $2 ELSE $1
             END,
             available_at = CASE
                 WHEN ${giveUp} THEN available_at
                 ELSE now() + ($3::text || ' seconds')::interval
             END,
             lease_token = NULL,
             lease_expires_at = NULL,
             worker_id = NULL,
             last_error = CASE WHEN $8 THEN COALESCE(last_error, $4) ELSE $4 END,
             completed_at = CASE
                 WHEN ${giveUp} THEN COALESCE(completed_at, now())
                 ELSE completed_at
             END,
             updated_at = now()
         WHERE id = $5 AND status = $6 AND lease_token = $7::uuid AND lease_expires_at > now()
         RETURNING *),${TERMINAL_RELEASE_CTE}
         SELECT * FROM updated`,
        [TASK_STATUS.QUEUED, TASK_STATUS.FAILED, retryDelaySeconds, safeMessage, taskId, TASK_STATUS.RUNNING,
            leaseToken, preservePreviousError],
    );
    if (updated.rowCount !== 1) {
        throw new TaskQueueError('LEASE_LOST', 'Task lease is no longer valid');
    }
    return normalizeTaskRow(updated.rows[0]);
}

// 执行方被放弃时（处理器超时、心跳失败、宿主停机）必须留下终态。
// 不这么做的话任务会停在 running：租约过期后被重新领取，撞上"不许复用历史调用"之类的护栏，
// 真正的原因（放弃）反而丢失。这里刻意不要求 `lease_expires_at > now()`：
// 走到放弃通常意味着租约已经过期，但仍由本 Worker 持有；租约令牌才是"是否还有写入权"的依据。
// 返回 null 表示当前任务不再由该令牌持有。
async function abandonTask(pool, { taskId, leaseToken, errorCode }) {
    const safeCode = typeof errorCode === 'string' && errorCode.trim() ? errorCode.trim().slice(0, 200) : 'WORKER_ABANDONED';
    const updated = await pool.query(
        `WITH updated AS (
         UPDATE generation_tasks
         SET status = $1,
             lease_token = NULL,
             lease_expires_at = NULL,
             worker_id = NULL,
             last_error = COALESCE(last_error, $2),
             completed_at = COALESCE(completed_at, now()),
             updated_at = now()
         WHERE id = $3::uuid AND status = $4 AND lease_token = $5::uuid
         RETURNING *),${TERMINAL_RELEASE_CTE}
         SELECT * FROM updated`,
        [TASK_STATUS.FAILED, safeCode, taskId, TASK_STATUS.RUNNING, leaseToken],
    );
    if (updated.rowCount !== 1) return null;
    return normalizeTaskRow(updated.rows[0]);
}

// 取消意图由 API 写入 cancel_requested_at；这里只读取、不改状态。
// 真正的 cancelled 统一由 cancelClaimedTask 写入，避免"检查取消"顺带产生状态变更，
// 让两条路径互相覆盖。读取时同时校验租约：租约已被回收说明本次执行不再有写入权，
// 必须按 LEASE_LOST 退出，而不是继续对别人的任务做取消判断。
async function isCancellationRequested(pool, { taskId, leaseToken }) {
    const result = await pool.query(
        `SELECT cancel_requested_at IS NOT NULL AS requested
         FROM generation_tasks
         WHERE id = $1::uuid AND status = $2 AND lease_token = $3::uuid AND lease_expires_at > now()`,
        [taskId, TASK_STATUS.RUNNING, leaseToken],
    );
    if (result.rowCount !== 1) {
        throw new TaskQueueError('LEASE_LOST', 'Task lease is no longer valid');
    }
    return result.rows[0].requested === true;
}

// 协作取消只适用于有取消请求、尚未登记任何上游调用的任务。
// 派发登记和终态取消都以同一任务行及有效租约为边界。
async function cancelClaimedTask(pool, { taskId, leaseToken }) {
    const updated = await pool.query(
        `WITH updated AS (
         UPDATE generation_tasks
         SET status = $1,
             lease_token = NULL,
             lease_expires_at = NULL,
             worker_id = NULL,
             completed_at = COALESCE(completed_at, now()),
             updated_at = now()
         WHERE id = $2 AND status = $3 AND lease_token = $4::uuid AND lease_expires_at > clock_timestamp()
           AND cancel_requested_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM provider_calls p WHERE p.task_id = generation_tasks.id)
         RETURNING *),${TERMINAL_RELEASE_CTE}
         SELECT * FROM updated`,
        [TASK_STATUS.CANCELLED, taskId, TASK_STATUS.RUNNING, leaseToken],
    );
    if (updated.rowCount !== 1) {
        throw new TaskQueueError('LEASE_LOST', 'Task lease is no longer valid');
    }
    return normalizeTaskRow(updated.rows[0]);
}

// 成功结算前在事务内锁定任务行：既确认租约仍有效，也把"取消请求"与"写入成功"串行化。
// 若取消事务先提交，这里能看到 cancel_requested；若这里先提交，取消 API 随后会看到 succeeded 并拒绝取消。
// 没有行锁时两者之间存在一个可被忽略的时间窗，会把用户已取消的任务写成成功。
async function lockClaimedTask(client, { taskId, leaseToken }) {
    const result = await client.query(
        `WITH held AS MATERIALIZED (
             SELECT id, status, cancel_requested_at, lease_expires_at
             FROM generation_tasks
             WHERE id = $1::uuid AND status = $2 AND lease_token = $3::uuid
             FOR UPDATE
         )
         SELECT id, status, cancel_requested_at IS NOT NULL AS cancel_requested
         FROM held WHERE lease_expires_at > clock_timestamp()`,
        [taskId, TASK_STATUS.RUNNING, leaseToken],
    );
    if (result.rowCount !== 1) {
        throw new TaskQueueError('LEASE_LOST', 'Task lease is no longer valid');
    }
    return result.rows[0];
}

module.exports = {
    TASK_STATUS,
    TaskQueueError,
    abandonTask,
    cancelClaimedTask,
    claimNextTask,
    completeTask,
    completeWorkflowTask,
    createTask,
    failTask,
    heartbeatTask,
    isCancellationRequested,
    isWorkflowTask,
    lockClaimedTask,
    recoverExpiredTasks,
};
