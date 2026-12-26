'use strict';

const { isDeepStrictEqual } = require('node:util');
const { getDatabase } = require('./db');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { requireUser, requireAdminMfa } = require('./authorization');
const { RegistrationError } = require('./registration');
const { createErrorResponse, emitAuditEvent, getRequestId, writeLog } = require('./observability');
const { createBuiltinImageBasicV1, createWorkflowTemplateStore } = require('./tasks/workflowTemplateV1');

// The contract is an allowlist, not a fallback when the published row is missing.
const v1 = createBuiltinImageBasicV1();

function publicTemplates(rows) {
    const templates = [];
    for (const row of rows) {
        if (row.templateId !== v1.templateId || row.templateVersion !== v1.templateVersion) continue;
        if (templates.length || typeof row.displayName !== 'string' || !row.displayName.trim()
            || row.contractVersion !== v1.contractVersion || row.definitionHash !== v1.definitionHash
            || row.catalogPolicyVersion !== v1.catalogPolicyVersion || row.pricingPolicyVersion !== v1.pricingPolicyVersion
            || !isDeepStrictEqual(row.publicSchema, v1.publicSchema)) {
            throw new Error('Invalid published workflow projection');
        }
        templates.push({ templateId: row.templateId, templateVersion: row.templateVersion,
            displayName: row.displayName.trim(), publicSchema: row.publicSchema });
    }
    return templates;
}

function createWorkflowTemplatesHandler({ database = getDatabase, environment = process.env, sink = console } = {}) {
    return async (request) => {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie', 'x-request-id': requestId };
        const action = 'workflow.templates.read';
        let user;
        try {
            checkOrigin(request, authPolicy(environment), false);
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            if (new URL(request.url).search) throw new RegistrationError('INVALID_WORKFLOW_FILTER', 400);
            const db = typeof database === 'function' ? database() : database;
            user = await requireUser(request, db);
            if (user.role === 'admin') requireAdminMfa(user);
            const store = createWorkflowTemplateStore({ pool: db.$client });
            const templates = publicTemplates(await store.listPublished());
            emitAuditEvent({ action, actorId: user.id, outcome: 'accepted', requestId }, sink);
            return Response.json({ templates }, { headers });
        } catch (error) {
            const known = error instanceof RegistrationError;
            const code = known ? error.code : 'WORKFLOW_TEMPLATES_UNAVAILABLE';
            const status = known ? error.status : 503;
            emitAuditEvent({ action, actorId: user?.id, outcome: 'rejected', requestId }, sink);
            writeLog(status >= 500 ? 'error' : 'warn', {
                service: 'workflow', event: 'request.rejected', errorCode: code, requestId,
            }, sink);
            return Response.json(createErrorResponse({ code, requestId }).body, { status, headers });
        }
    };
}

module.exports = { createWorkflowTemplatesHandler };
