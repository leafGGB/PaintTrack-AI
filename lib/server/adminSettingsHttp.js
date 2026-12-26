'use strict';

const { getDatabase } = require('./db');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');
const { createAdminSettingsRead, SettingsReadError } = require('./adminSettingsRead');

// 本页不接受任何查询参数：它没有筛选维度，多出来的参数只会是误解（以为能筛开关）。
// 主动 400 比静默忽略更诚实。
function assertNoParameters(params) {
    if ([...params.keys()].length > 0) throw new SettingsReadError('INVALID_QUERY');
}

function createAdminSettingsHandler({ database = getDatabase, session = createSessionService, reader = createAdminSettingsRead, environment = process.env, sink = console } = {}) {
    return async function GET(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let actor = null;
        try {
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            // 只读 GET 不强制 Origin：浏览器对同源 GET 不发送该头（启停预览那次的同类风险）。
            checkOrigin(request, authPolicy(environment), false);
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            actor = (await sessionService.me(sessionCookie(request))).user;
            if (!actor) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(actor);
            assertNoParameters(new URL(request.url).searchParams);
            const service = typeof reader === 'function' ? reader({ database: db, environment }) : reader;
            const result = await service.read({ actor });
            return Response.json({ ...result, meta: { ...result.meta, requestId }, requestId }, { status: 200, headers });
        } catch (error) {
            const known = error instanceof RegistrationError;
            const queryError = error instanceof SettingsReadError;
            const code = known ? error.code : queryError ? error.code : 'ADMIN_SETTINGS_UNAVAILABLE';
            const status = known ? error.status : queryError && error.code === 'INVALID_QUERY' ? 400 : 503;
            writeLog(status >= 500 ? 'error' : 'warn', {
                service: 'admin-settings', event: 'request.rejected', errorCode: code, actorId: actor?.id, requestId,
                // drizzle 把真实 SQLSTATE 埋在 cause 链里；日志白名单已含 sqlState。
                sqlState: error?.code && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : undefined,
            }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'GET' } : {}) } });
        }
    };
}

module.exports = { createAdminSettingsHandler };
