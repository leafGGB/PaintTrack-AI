'use strict';

const { getDatabase } = require('./db');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { requireUser, requireAdminMfa } = require('./authorization');
const { RegistrationError } = require('./registration');
const { createErrorResponse, emitAuditEvent, getRequestId, writeLog } = require('./observability');
const { readJsonBody } = require('./tasks/taskHttp');
const { createChargedSubmissionService } = require('./tasks/chargedSubmission');
const { createChargedLocalMockCatalog } = require('./tasks/localMockCatalog');
const { createDbModelCatalog } = require('./tasks/modelCatalogDb');
const { createModelRouteResolver, ModelRouteError } = require('./tasks/modelRouteResolver');
const { createWorkflowTemplateStore, normalizeWorkflowRequest } = require('./tasks/workflowTemplateV1');
const { resolveChargedRouteGate } = require('./tasks/chargedRouteGate');
const { FLAG: TRUSTED_IMAGE_FLAG } = require('./tasks/localTrustedImage');
const { TaskApiError, parseIdempotencyKey } = require('./tasks/taskSubmission');

const SPECIAL_HOST_UNSUPPORTED = 'WORKFLOW_SPECIAL_HOST_UNSUPPORTED';
const CHARGED_SUBMISSION_DISABLED = 'WORKFLOW_CHARGED_SUBMISSION_DISABLED';
const ACTION = 'workflow.run.create';

function requestHeaders(requestId) {
    return {
        'Cache-Control': 'no-store',
        Vary: 'Cookie',
        'Referrer-Policy': 'no-referrer',
        'x-request-id': requestId,
    };
}

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function validateWorkflowBody(body) {
    if (!isPlainObject(body)
        || Object.keys(body).length !== 4
        || !Object.hasOwn(body, 'templateId')
        || !Object.hasOwn(body, 'templateVersion')
        || !Object.hasOwn(body, 'inputs')
        || !Object.hasOwn(body, 'selection')) {
        throw new TaskApiError('INVALID_WORKFLOW_REQUEST', 400);
    }
    const normalized = normalizeWorkflowRequest(body);
    return Object.freeze({
        templateId: normalized.templateId,
        templateVersion: normalized.templateVersion,
        inputs: normalized.inputs,
        selection: normalized.selection,
    });
}

function workflowGate(environment) {
    // 这些宿主有各自的受控任务入口，不能把工作流写链偷偷接到特殊分支上。
    if (environment[TRUSTED_IMAGE_FLAG] !== undefined
        || environment.PAINTTRACK_LOCAL_CONTROLLED_IMAGE !== undefined) {
        throw new TaskApiError(SPECIAL_HOST_UNSUPPORTED, 503);
    }

    const gate = resolveChargedRouteGate(environment);
    if (!gate.charged) throw new TaskApiError(CHARGED_SUBMISSION_DISABLED, 503);

    const localMock = environment.PAINTTRACK_LOCAL_MOCK_ROUTING === '1';
    if (localMock) {
        // 与 /api/tasks 的收费 Mock 分支使用同一宿主门禁；仅收费开关即可使用合成目录。
        if (environment.NODE_ENV !== 'development' || environment.PAINTTRACK_LOCAL_INTERNAL_GUARD !== '1') {
            throw new TaskApiError('LOCAL_MOCK_ROUTING_FORBIDDEN', 503);
        }
        return Object.freeze({ localMock: true });
    }

    if (gate.errorCode) throw new TaskApiError(gate.errorCode, 503);
    if (!gate.databaseCatalog) throw new TaskApiError('CHARGED_DB_CATALOG_DISABLED', 503);
    return Object.freeze({ localMock: false });
}

function mapRouteError(error) {
    const routeCodes = new Set([
        'LOGICAL_MODEL_REQUIRED', 'MODEL_UNAVAILABLE', 'MODEL_OPERATION_UNSUPPORTED', 'MODEL_ROUTE_UNAVAILABLE',
        'MODEL_ROUTE_INVALID', 'MODEL_ROUTE_AMBIGUOUS', 'MODEL_ROUTE_UNSUPPORTED_OPERATION',
        'MODEL_PARAMETERS_UNSUPPORTED', 'CATALOG_UNAVAILABLE',
    ]);
    if (error instanceof ModelRouteError && routeCodes.has(error.code)) {
        return new TaskApiError(error.code, error.status);
    }
    return error;
}

function reject(error, { requestId, headers, sink, actorId }) {
    const mapped = mapRouteError(error);
    const known = mapped instanceof TaskApiError || mapped instanceof RegistrationError;
    const code = known ? mapped.code : 'WORKFLOW_RUN_UNAVAILABLE';
    const status = known ? mapped.status : 503;
    emitAuditEvent({ action: ACTION, actorId, outcome: 'rejected', requestId }, sink);
    writeLog(status >= 500 ? 'error' : 'warn', {
        service: 'workflow', event: 'request.rejected', errorCode: code, requestId,
    }, sink);
    const response = createErrorResponse({ code, requestId });
    return Response.json(response.body, { status, headers: { ...headers, ...response.headers } });
}

function createWorkflowRunHandler({ database = getDatabase, environment = process.env, sink = console, serviceFactory } = {}) {
    if (serviceFactory !== undefined && typeof serviceFactory !== 'function') {
        throw new TypeError('serviceFactory must be a function');
    }

    return async function handleWorkflowRun(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = requestHeaders(requestId);
        let user;
        try {
            checkOrigin(request, authPolicy(environment), true);
            if (request.method !== 'POST') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);

            const idempotencyKey = parseIdempotencyKey(request.headers.get('idempotency-key'));
            const body = validateWorkflowBody(await readJsonBody(request));
            const gate = workflowGate(environment);

            const db = typeof database === 'function' ? database() : database;
            user = await requireUser(request, db);
            if (user.role === 'admin') requireAdminMfa(user);

            const pool = db.$client;
            if (!pool) throw new Error('Workflow submission requires a PostgreSQL pool');

            const service = serviceFactory
                ? serviceFactory({ pool, environment, localMock: gate.localMock })
                : (() => {
                    const catalog = gate.localMock
                        ? createChargedLocalMockCatalog({ environment, pool })
                        : createDbModelCatalog({ pool });
                    return createChargedSubmissionService({
                        pool,
                        routeResolver: createModelRouteResolver({ catalog }),
                        workflowTemplateStore: createWorkflowTemplateStore({ pool }),
                        localMockWorkflow: gate.localMock,
                    });
                })();

            const result = await service.submitWorkflow({
                ownerId: user.id,
                idempotencyKey,
                ...body,
            });

            emitAuditEvent({
                action: ACTION,
                actorId: user.id,
                resourceType: 'workflow_run',
                resourceId: result.workflow?.runId,
                outcome: 'accepted',
                requestId,
            }, sink);
            return Response.json({
                task: result.task,
                workflow: result.workflow,
                credit: result.credit,
            }, {
                status: result.replayed ? 200 : 201,
                headers: { ...headers, 'Idempotency-Replayed': result.replayed ? 'true' : 'false' },
            });
        } catch (error) {
            return reject(error, { requestId, headers, sink, actorId: user?.id });
        }
    };
}

module.exports = {
    CHARGED_SUBMISSION_DISABLED,
    SPECIAL_HOST_UNSUPPORTED,
    createWorkflowRunHandler,
    validateWorkflowBody,
    workflowGate,
};
