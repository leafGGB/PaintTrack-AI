'use strict';

const { getDatabase } = require('./db');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');
const { AdminTaskReviewError, createAdminTaskReview } = require('./adminTaskReview');

function createAdminTaskReviewHandler({ database = getDatabase, session = createSessionService,
    command = createAdminTaskReview, environment = process.env, sink = console } = {}) {
    return async function handle(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let actor = null;
        try {
            checkOrigin(request, authPolicy(environment), true);
            if (request.method !== 'POST') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
            const length = Number(request.headers.get('content-length'));
            if (Number.isFinite(length) && length > 8192) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 413);
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            actor = (await sessionService.me(sessionCookie(request))).user;
            if (!actor) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(actor);
            const reader = request.body?.getReader();
            if (!reader) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
            const chunks = [];
            let size = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    size += value.byteLength;
                    if (size > 8192) {
                        await reader.cancel();
                        throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 413);
                    }
                    chunks.push(Buffer.from(value));
                }
            } catch (error) {
                if (error instanceof AdminTaskReviewError) throw error;
                throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
            } finally { reader.releaseLock(); }
            let body;
            try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
            catch { throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400); }
            const service = typeof command === 'function' ? command({ database: db }) : command;
            const data = await service.execute({ actorId: actor.id, requestId, idempotencyKey: request.headers.get('idempotency-key'), body });
            return Response.json({ ok: true, data, requestId }, { status: 200, headers });
        } catch (error) {
            const known = error instanceof RegistrationError || error instanceof AdminTaskReviewError;
            const code = known ? error.code : 'ADMIN_TASK_REVIEW_UNAVAILABLE';
            const status = known ? error.status : 503;
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'admin-task-review', event: 'request.rejected', errorCode: code, actorId: actor?.id, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'POST' } : {}) } });
        }
    };
}

function createAdminTaskAuditReadHandler({ database = getDatabase, session = createSessionService,
    command = createAdminTaskReview, environment = process.env, sink = console } = {}) {
    return async function GET(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let actor = null;
        try {
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            checkOrigin(request, authPolicy(environment), false);
            const params = new URL(request.url).searchParams;
            if ([...params.keys()].some(key => !['taskId', 'cursor', 'limit'].includes(key))
                || params.getAll('taskId').length !== 1 || params.getAll('cursor').length > 1 || params.getAll('limit').length > 1) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
            const limitText = params.get('limit') ?? '20';
            if (!/^(?:[1-9]|1[0-9]|20)$/.test(limitText)) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
            const taskId = params.get('taskId').toLowerCase();
            let cursorTime = null, cursorId = null;
            const cursor = params.get('cursor');
            if (cursor !== null) {
                if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
                let decoded;
                try { decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400); }
                if (!decoded || Object.keys(decoded).sort().join(',') !== 'i,t,taskId,v' || decoded.v !== 1
                    || decoded.taskId !== params.get('taskId') || typeof decoded.t !== 'string' || typeof decoded.i !== 'string'
                    || Buffer.from(JSON.stringify(decoded)).toString('base64url') !== cursor) throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400);
                cursorTime = decoded.t;
                cursorId = decoded.i;
            }
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            actor = (await sessionService.me(sessionCookie(request))).user;
            if (!actor) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(actor);
            const service = typeof command === 'function' ? command({ database: db }) : command;
            const page = await service.read({ taskId, cursorTime, cursorId, limit: Number(limitText) });
            const nextCursor = page.nextCursor ? Buffer.from(JSON.stringify({ v: 1, taskId, t: page.nextCursor.time, i: page.nextCursor.id })).toString('base64url') : null;
            const { nextCursor: internalCursor, ...publicPage } = page;
            const data = { ...publicPage, nextCursor };
            return Response.json({ ok: true, data, error: null, requestId, meta: {
                source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_task_action_events_read_v1',
                timeZone: 'UTC', asOf: page.asOf, requestId, capabilities: { taskActionEventsRead: true, taskActions: false },
            } }, { status: 200, headers });
        } catch (error) {
            const known = error instanceof RegistrationError || error instanceof AdminTaskReviewError;
            const code = known ? error.code : 'ADMIN_TASK_AUDIT_UNAVAILABLE';
            const status = known ? error.status : 503;
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'admin-task-audit', event: 'request.rejected', errorCode: code, actorId: actor?.id, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'GET' } : {}) } });
        }
    };
}

module.exports = { createAdminTaskReviewHandler, createAdminTaskAuditReadHandler };
