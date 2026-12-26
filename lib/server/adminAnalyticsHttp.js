'use strict';

const { getDatabase } = require('./db');
const { createAdminAnalyticsReadService } = require('./adminAnalyticsRead');
const { createSessionService, sessionCookie } = require('./session');
const { requireAdminMfa } = require('./authorization');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { RegistrationError } = require('./registration');

const publicStatuses = new Map([
    ['METHOD_NOT_ALLOWED', 405],
    ['ORIGIN_REJECTED', 403],
    ['UNAUTHENTICATED', 401],
    ['FORBIDDEN', 403],
    ['MFA_REQUIRED', 403],
    ['INVALID_ADMIN_ANALYTICS_QUERY', 400],
]);

function counts({ taskCount, succeededTaskCount }) {
    return { taskCount, succeededTaskCount };
}

function projectAnalytics(data) {
    const { models, users, totals, unclassified, window, timeBasis, capabilities } = data;
    const { missing_route, unsupported_version, invalid_identity } = unclassified.reasons;
    return {
        models: models.map(row => ({ logicalModelPk: row.logicalModelPk, logicalModelId: row.logicalModelId, ...counts(row) })),
        users: users.map(row => ({ userId: row.userId, email: row.email, profileAvailable: row.profileAvailable,
            ...counts(row), settledTenths: row.settledTenths })),
        totals: { ...counts(totals), settledTenths: totals.settledTenths, modelCount: totals.modelCount, userCount: totals.userCount },
        unclassified: { ...counts(unclassified), reasons: {
            missing_route: counts(missing_route),
            unsupported_version: counts(unsupported_version),
            invalid_identity: counts(invalid_identity),
        } },
        window: { from: window.from, to: window.to, asOf: window.asOf, timeZone: window.timeZone,
            interval: window.interval, defaultDays: window.defaultDays, maxDays: window.maxDays },
        timeBasis: { taskCount: timeBasis.taskCount, succeededTaskCount: timeBasis.succeededTaskCount,
            settledTenths: timeBasis.settledTenths },
        unitVersion: data.unitVersion,
        topLimit: data.topLimit,
        orderBy: data.orderBy,
        capabilities: { attemptsAvailable: false, attemptCount: null, reason: capabilities.reason },
        modelAttribution: data.modelAttribution,
        scope: data.scope,
    };
}

function createAdminAnalyticsHandler({ database = getDatabase, session = createSessionService,
    analytics = createAdminAnalyticsReadService, environment = process.env, sink = console } = {}) {
    return async function handleAdminAnalytics(request) {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        try {
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            checkOrigin(request, authPolicy(environment), false);
            const db = typeof database === 'function' ? database() : database;
            const { user } = await session({ database: db }).me(sessionCookie(request));
            if (!user) throw new RegistrationError('UNAUTHENTICATED', 401);
            requireAdminMfa(user);
            const params = new URL(request.url).searchParams;
            const result = await analytics({ database: db, environment }).read(params);
            return Response.json({ data: projectAnalytics(result), requestId }, { headers });
        } catch (error) {
            const known = error instanceof RegistrationError && publicStatuses.get(error.code) === error.status;
            const code = known ? error.code : 'ADMIN_ANALYTICS_UNAVAILABLE';
            const status = known ? error.status : 503;
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'admin-analytics', event: 'request.rejected',
                errorCode: code, status, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            if (status === 405) headers.Allow = 'GET';
            if (request.method === 'HEAD') return new Response(null, { status, headers });
            return Response.json(response.body, { status, headers });
        }
    };
}

module.exports = { createAdminAnalyticsHandler };
