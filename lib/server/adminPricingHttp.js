'use strict';

const { getDatabase } = require('./db');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');
const { PricingQueryError, parseQuery, pricingPageEnvelope, createAdminPricingProjectionRead } = require('./adminPricingProjectionRead');

function createAdminPricingHandler({ database = getDatabase, session = createSessionService,
    projection = createAdminPricingProjectionRead, environment = process.env, sink = console } = {}) {
    return async function handle(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        try {
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            checkOrigin(request, authPolicy(environment), false);
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            const { user } = await sessionService.me(sessionCookie(request));
            if (!user) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(user);
            const params = new URL(request.url).searchParams;
            let page;
            let query;
            try {
                query = parseQuery(params);
                const service = typeof projection === 'function' ? projection({ database: db }) : projection;
                page = await service.read(params);
            } catch (error) {
                if (error instanceof PricingQueryError) throw new RegistrationError('INVALID_ADMIN_PRICING_QUERY', 400);
                throw new RegistrationError('ADMIN_PRICING_UNAVAILABLE', 503);
            }
            if (page === null) throw new RegistrationError('ADMIN_PRICING_MODEL_NOT_FOUND', 404);
            return Response.json({ ...pricingPageEnvelope(page, query, requestId), requestId }, { status: 200, headers });
        } catch (error) {
            const code = error instanceof RegistrationError ? error.code : 'ADMIN_PRICING_UNAVAILABLE';
            const status = error instanceof RegistrationError ? error.status : 503;
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'admin-pricing', event: 'request.rejected', errorCode: code, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'GET' } : {}) } });
        }
    };
}

module.exports = { createAdminPricingHandler };
