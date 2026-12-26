'use strict';

const { getDatabase } = require('./db');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { requireUser, requireAdminMfa } = require('./authorization');
const { RegistrationError } = require('./registration');
const { createErrorResponse, emitAuditEvent, getRequestId, writeLog } = require('./observability');
const { TaskApiError } = require('./tasks/taskSubmission');
const { createWorkflowRunQueryService } = require('./workflowRunQuery');

function routeParam(context, name) {
    const params = context && context.params;
    return params && typeof params.then === 'function'
        ? params.then((resolved) => resolved?.[name])
        : Promise.resolve(params?.[name]);
}

function requestHeaders(requestId) {
    return {
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
        'Referrer-Policy': 'no-referrer',
        'x-request-id': requestId,
    };
}

function reject(error, { requestId, headers, sink, actorId }) {
    const known = error instanceof TaskApiError || error instanceof RegistrationError;
    const code = known ? error.code : 'WORKFLOW_RUN_QUERY_UNAVAILABLE';
    const status = known ? error.status : 503;
    emitAuditEvent({ action: 'workflow.run.read', actorId, outcome: 'rejected', requestId }, sink);
    writeLog(status >= 500 ? 'error' : 'warn', {
        service: 'workflow', event: 'request.rejected', errorCode: code, requestId,
    }, sink);
    const response = createErrorResponse({ code, requestId });
    return Response.json(response.body, { status, headers: { ...headers, ...response.headers } });
}

function createWorkflowRunDetailHandler({ database = getDatabase, environment = process.env, sink = console, queryFactory } = {}) {
    if (queryFactory !== undefined && typeof queryFactory !== 'function') {
        throw new TypeError('queryFactory must be a function');
    }

    return async function handleWorkflowRunDetail(request, context) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = requestHeaders(requestId);
        let user;
        try {
            checkOrigin(request, authPolicy(environment), false);
            if (request.method !== 'GET' && request.method !== 'HEAD') {
                throw new TaskApiError('METHOD_NOT_ALLOWED', 405);
            }
            const db = typeof database === 'function' ? database() : database;
            user = await requireUser(request, db);
            if (user.role === 'admin') requireAdminMfa(user);
            const pool = db.$client;
            if (!pool) throw new Error('Workflow run detail requires a PostgreSQL pool');

            const service = queryFactory ? queryFactory({ pool }) : createWorkflowRunQueryService({ pool });
            const detail = await service.get({ ownerId: user.id, runId: await routeParam(context, 'runId') });
            if (!detail) throw new TaskApiError('WORKFLOW_RUN_NOT_FOUND', 404);
            emitAuditEvent({
                action: 'workflow.run.read',
                actorId: user.id,
                resourceType: 'workflow_run',
                resourceId: detail.run.id,
                outcome: 'accepted',
                requestId,
            }, sink);
            return Response.json(detail, { status: 200, headers });
        } catch (error) {
            return reject(error, { requestId, headers, sink, actorId: user?.id });
        }
    };
}

module.exports = { createWorkflowRunDetailHandler };
