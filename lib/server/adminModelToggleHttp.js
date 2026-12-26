'use strict';

const { getDatabase } = require('./db');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');
const { AdminModelToggleError, createAdminModelToggle } = require('./adminModelToggle');

function createAdminModelToggleHandler({ database = getDatabase, session = createSessionService,
    command = createAdminModelToggle, environment = process.env, sink = console } = {}) {
    return async function handle(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let actor = null;
        try {
            // GET 是只读预览，浏览器同源 GET 不发送 Origin 头，强制要求会把正常预览拒成 403；
            // 写入方法仍按 mutation 校验，Origin 必须显式等于站点 origin。
            checkOrigin(request, authPolicy(environment), request.method !== 'GET');
            if (request.method === 'GET') {
                const params = new URL(request.url).searchParams;
                if ([...params.keys()].some(key => key !== 'modelPk') || params.getAll('modelPk').length !== 1) {
                    throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400);
                }
                const db = typeof database === 'function' ? database() : database;
                const sessionService = typeof session === 'function' ? session({ database: db }) : session;
                const { user } = await sessionService.me(sessionCookie(request));
                if (!user) throw new RegistrationError('UNAUTHENTICATED', 401);
                actor = user;
                // 2026-11-30 用户决定：启停不再要求 300 秒 step-up（登录 MFA 后再补验一次过于繁琐）。
                // 只降到「管理员 + MFA 会话」这一道，不能进一步降到仅 role=admin——那等于去掉整层 MFA。
                requireAdminMfa(user);
                const service = typeof command === 'function' ? command({ database: db }) : command;
                const preview = await service.preview(params.get('modelPk'));
                return Response.json({ ok: true, data: preview, requestId }, { status: 200, headers });
            }
            if (request.method !== 'POST') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            const { user } = await sessionService.me(sessionCookie(request));
            if (!user) throw new RegistrationError('UNAUTHENTICATED', 401);
            actor = user;
            requireAdminMfa(user);
            if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
                throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400);
            }
            const contentLength = Number(request.headers.get('content-length'));
            if (Number.isFinite(contentLength) && contentLength > 8192) {
                throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 413);
            }
            let body;
            try { body = await request.json(); } catch { throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400); }
            const idempotencyKey = request.headers.get('idempotency-key');
            const service = typeof command === 'function' ? command({ database: db }) : command;
            const result = await service.execute({ actorId: user.id, requestId, idempotencyKey, body });
            return Response.json({ ok: true, data: result, requestId }, { status: 200, headers });
        } catch (error) {
            const known = error instanceof RegistrationError || error instanceof AdminModelToggleError;
            const code = known ? error.code : 'ADMIN_MODEL_TOGGLE_UNAVAILABLE';
            const status = known ? error.status : 503;
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'admin-model-toggle', event: 'request.rejected', errorCode: code, actorId: actor?.id, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'GET, POST' } : {}) } });
        }
    };
}

module.exports = { createAdminModelToggleHandler };
