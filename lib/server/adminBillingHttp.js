'use strict';

const { getDatabase } = require('./db');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');
const {
    BillingQueryError, createAdminBillingAccountsRead, createAdminBillingEventsRead,
    parseAccountsQuery, parseEventsQuery,
} = require('./adminBillingProjectionRead');

// drizzle 会把 SQL 错误包成 DrizzleQueryError：顶层 code 为 undefined，真实 SQLSTATE 只在 cause 链上。
// 读接口对外仍用稳定兜底码（503），但日志必须记到真实 SQLSTATE，否则排障只能靠猜。
function causeSqlState(error) {
    let current = error;
    for (let depth = 0; current && depth < 6; depth += 1) {
        if (typeof current.code === 'string' && /^[0-9A-Z]{5}$/.test(current.code)) return current.code;
        current = current.cause;
    }
    return null;
}

function createHandler({ projection, validate, serviceName, database, session, environment, sink }) {
    return async function GET(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let actor = null;
        try {
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            // 只读接口按非 mutation 校验来源：浏览器对同源 GET 不发送 Origin 头。
            checkOrigin(request, authPolicy(environment), false);
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            actor = (await sessionService.me(sessionCookie(request))).user;
            if (!actor) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(actor);
            const service = typeof projection === 'function' ? projection({ database: db }) : projection;
            const params = new URL(request.url).searchParams;
            // 读前预校验：非法参数不进入事务，也不产生任何数据库访问。
            validate(params);
            const result = await service.read(params);
            return Response.json({ ...result, meta: { ...result.meta, requestId }, requestId }, { status: 200, headers });
        } catch (error) {
            const known = error instanceof RegistrationError;
            const invalidQuery = error instanceof BillingQueryError && error.code === 'INVALID_ADMIN_BILLING_QUERY';
            const code = known ? error.code : invalidQuery ? error.code : 'ADMIN_BILLING_UNAVAILABLE';
            const status = known ? error.status : invalidQuery ? 400 : 503;
            const payload = { service: serviceName, event: 'request.rejected', errorCode: code, requestId };
            const sqlState = causeSqlState(error);
            if (sqlState) payload.sqlState = sqlState;
            writeLog(status >= 500 ? 'error' : 'warn', payload, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'GET' } : {}) } });
        }
    };
}

function createAdminBillingAccountsHandler({
    database = getDatabase, session = createSessionService, projection, environment = process.env, sink = console,
} = {}) {
    return createHandler({
        database, session, environment, sink,
        serviceName: 'admin-billing-accounts',
        projection: projection ?? createAdminBillingAccountsRead,
        validate: parseAccountsQuery,
    });
}

function createAdminBillingEventsHandler({
    database = getDatabase, session = createSessionService, projection, environment = process.env, sink = console,
} = {}) {
    return createHandler({
        database, session, environment, sink,
        serviceName: 'admin-billing-events',
        projection: projection ?? createAdminBillingEventsRead,
        validate: parseEventsQuery,
    });
}

module.exports = { createAdminBillingAccountsHandler, createAdminBillingEventsHandler, causeSqlState };
