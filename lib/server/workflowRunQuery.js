'use strict';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTENT_PATH = (assetId) => `/api/assets/${assetId}/content`;

function assertOwnerId(ownerId) {
    if (typeof ownerId !== 'string' || !UUID_PATTERN.test(ownerId)) {
        throw new TypeError('ownerId must be a UUID');
    }
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function taskErrorCode(status, lastError) {
    const value = typeof lastError === 'string' ? lastError.trim() : '';
    // Unknown submission is a frozen outcome callers must not interpret as an ordinary retryable failure.
    if (/^PROVIDER_SUBMISSION_UNKNOWN(?:$|[:\s])/.test(value)) return 'PROVIDER_SUBMISSION_UNKNOWN';
    if (status === 'failed') return 'TASK_FAILED';
    if (status === 'cancelled') return 'TASK_CANCELLED';
    return null;
}

function publicTask(row) {
    return Object.freeze({
        id: row.id,
        taskType: row.task_type,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at ?? null,
        cancelRequestedAt: row.cancel_requested_at ?? null,
        errorCode: taskErrorCode(row.status, row.last_error),
    });
}

function resultUnavailable(reason = 'OUTPUT_UNAVAILABLE') {
    return Object.freeze({ status: 'unavailable', reason, assetId: null, contentUrl: null });
}

function taskResultMatches(row, assetId) {
    const result = row.result;
    return isRecord(result)
        && result.kind === 'asset'
        && result.mediaType === 'image'
        && result.archive === 'ready'
        && result.assetId === assetId
        && result.resultUrl === CONTENT_PATH(assetId);
}

function createWorkflowRunQueryService({ pool } = {}) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('pool is required');

    return Object.freeze({
        async get({ ownerId, runId } = {}) {
            assertOwnerId(ownerId);
            // Invalid and cross-owner IDs have the same public outcome and do not trigger follow-up reads.
            if (typeof runId !== 'string' || !UUID_PATTERN.test(runId)) return null;

            const runResult = await pool.query(
                `SELECT run_id, template_id, template_version, task_id, output_asset_id, created_at
                 FROM public.workflow_runs_read($1::uuid, $2::uuid, NULL::timestamptz, NULL::uuid, 1)`,
                [ownerId, runId],
            );
            const run = runResult.rows?.[0];
            if (!run) return null;
            if (run.run_id !== runId || typeof run.task_id !== 'string' || !UUID_PATTERN.test(run.task_id)) {
                throw new Error('WORKFLOW_RUN_PROJECTION_INVALID');
            }

            const taskResult = await pool.query(
                `SELECT id, task_type, status, created_at, updated_at, completed_at, cancel_requested_at, result, last_error
                 FROM public.generation_tasks
                 WHERE id = $1::uuid AND owner_id = $2::uuid
                 LIMIT 1`,
                [run.task_id, ownerId],
            );
            const taskRow = taskResult.rows?.[0];
            if (!taskRow || taskRow.id !== run.task_id || taskRow.task_type !== 'image.generate'
                || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(taskRow.status)) {
                throw new Error('WORKFLOW_RUN_TASK_UNAVAILABLE');
            }

            let result;
            if (taskRow.status === 'queued' || taskRow.status === 'running') {
                result = Object.freeze({ status: 'pending', reason: null, assetId: null, contentUrl: null });
            } else if (taskRow.status !== 'succeeded') {
                result = Object.freeze({ status: 'not_produced', reason: 'TASK_NOT_SUCCEEDED', assetId: null, contentUrl: null });
            } else if (typeof run.output_asset_id !== 'string' || !UUID_PATTERN.test(run.output_asset_id)
                || !taskResultMatches(taskRow, run.output_asset_id)) {
                result = resultUnavailable();
            } else {
                const assetResult = await pool.query(
                    `SELECT id
                     FROM public.assets
                     WHERE id = $1::uuid AND owner_id = $2::uuid
                       AND status = 'ready' AND deleted_at IS NULL
                       AND media_type = 'image' AND storage_key IS NOT NULL AND storage_key <> ''
                     LIMIT 1`,
                    [run.output_asset_id, ownerId],
                );
                const asset = assetResult.rows?.[0];
                result = asset?.id === run.output_asset_id
                    ? Object.freeze({ status: 'available', reason: null, assetId: asset.id, contentUrl: CONTENT_PATH(asset.id) })
                    : resultUnavailable();
            }

            return Object.freeze({
                run: Object.freeze({
                    id: run.run_id,
                    templateId: run.template_id,
                    templateVersion: run.template_version,
                    taskId: run.task_id,
                    createdAt: run.created_at,
                }),
                task: publicTask(taskRow),
                result,
            });
        },
    });
}

module.exports = {
    createWorkflowRunQueryService,
    taskErrorCode,
    taskResultMatches,
};
