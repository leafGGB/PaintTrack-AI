'use strict';

const { getDatabase } = require('./db');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');
const { createAdminProvidersProjectionRead, parseQuery, providerPageEnvelope } = require('./adminProvidersProjectionRead');

function createAdminProvidersHandler({ database = getDatabase, session = createSessionService, projection = createAdminProvidersProjectionRead, environment = process.env, sink = console } = {}) {
    return async function GET(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let actor = null;
        try {
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            checkOrigin(request, authPolicy(environment), false);
            const db = typeof database === 'function' ? database() : database;
            const sessionService = typeof session === 'function' ? session({ database: db }) : session;
            actor = (await sessionService.me(sessionCookie(request))).user;
            if (!actor) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(actor);
            const params = new URL(request.url).searchParams;
            let query;
            try {
                query = parseQuery(params);
            } catch (error) {
                if (error?.code !== 'INVALID_ADMIN_PROVIDER_QUERY') throw error;
                throw new RegistrationError('INVALID_ADMIN_PROVIDER_QUERY', 400);
            }
            try {
                const service = typeof projection === 'function' ? projection({ database: db }) : projection;
                const result = await service.read(params);
                if (result?.ok !== true || result.error !== null) throw new Error('ADMIN_PROVIDERS_DATA_INVALID');
                const envelope = providerPageEnvelope(result.data, result.meta?.asOf, query, requestId);
                return Response.json({ ...envelope, requestId }, { status: 200, headers });
            } catch {
                throw new RegistrationError('ADMIN_PROVIDERS_UNAVAILABLE', 503);
            }
        } catch (error) {
            const known = error instanceof RegistrationError;
            const code = known ? error.code : 'ADMIN_PROVIDERS_UNAVAILABLE';
            const status = known ? error.status : 503;
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'admin-providers', event: 'request.rejected', errorCode: code, actorId: actor?.id, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...headers, ...response.headers, ...(status === 405 ? { Allow: 'GET' } : {}) } });
        }
    };
}

module.exports = { createAdminProvidersHandler };
