'use strict';

const { getDatabase } = require('./db');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { requireUser, requireAdminMfa } = require('./authorization');
const { RegistrationError } = require('./registration');
const { createErrorResponse, getRequestId, writeLog } = require('./observability');
const { createChargedLocalMockCatalog } = require('./tasks/localMockCatalog');
const { createImagePriceHeadReader } = require('./tasks/imagePriceHeadRead');
const { ModelRouteError } = require('./tasks/modelRouteResolver');
const { PricingError } = require('./tasks/pricingQuote');

function imagePriceReadEnabled(env) {
    return env.PAINTTRACK_IMAGE_PRICE_READ === '1' && env.PAINTTRACK_CHARGED_SUBMISSION === '1'
        && env.NODE_ENV === 'development' && env.PAINTTRACK_LOCAL_INTERNAL_GUARD === '1'
        && env.PAINTTRACK_LOCAL_MOCK_ROUTING === '1' && env.PAINTTRACK_LOCAL_CONTROLLED_IMAGE === undefined;
}

function parseEstimate(url) {
    const fields = ['modelId', 'taskType', 'aspectRatio', 'qualityTier', 'size', 'outputCount'];
    const params = new URL(url).searchParams;
    if (params.size !== fields.length || fields.some(key => params.getAll(key).length !== 1)
        || params.get('outputCount') !== '1' || params.get('taskType') !== 'image.generate') {
        throw new RegistrationError('INVALID_PRICE_PARAMETERS', 400);
    }
    return { modelId: params.get('modelId'), taskType: params.get('taskType'), parameters: {
        aspectRatio: params.get('aspectRatio'), qualityTier: params.get('qualityTier'), size: params.get('size'), outputCount: 1,
    } };
}

function estimateError(error) {
    if (error instanceof RegistrationError) return [error.code, error.status];
    if (error instanceof PricingError && error.reason === 'INPUT_INVALID') return ['INVALID_PRICE_PARAMETERS', 400];
    if ((error instanceof PricingError && error.reason === 'MODEL_UNAVAILABLE')
        || (error instanceof ModelRouteError && error.code === 'MODEL_UNAVAILABLE')) return ['MODEL_UNAVAILABLE', 409];
    if ((error instanceof PricingError && ['NO_ACTIVE_VERSION', 'RESOLUTION_UNMAPPED'].includes(error.reason))
        || (error instanceof ModelRouteError && ['MODEL_OPERATION_UNSUPPORTED', 'MODEL_PARAMETERS_UNSUPPORTED',
            'MODEL_ROUTE_UNAVAILABLE'].includes(error.code))) return ['PRICING_UNAVAILABLE', 409];
    return ['PRICING_UNAVAILABLE', 503];
}

function createImagePriceEstimateHandler({ database = getDatabase, environment = process.env, sink = console } = {}) {
    return async request => {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        try {
            checkOrigin(request, authPolicy(environment), false);
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            if (!imagePriceReadEnabled(environment)) throw new RegistrationError('IMAGE_PRICE_READ_DISABLED', 404);
            const db = typeof database === 'function' ? database() : database;
            const user = await requireUser(request, db);
            if (user.role === 'admin') requireAdminMfa(user);
            const args = parseEstimate(request.url);
            const pool = db.$client;
            const catalog = createChargedLocalMockCatalog({ environment, pool });
            const estimate = await createImagePriceHeadReader({ pool, catalog }).estimateImagePrice(args);
            return Response.json({ estimate }, { headers });
        } catch (error) {
            const [code, status] = estimateError(error);
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'catalog', event: 'request.rejected', errorCode: code, requestId }, sink);
            return Response.json(createErrorResponse({ code, requestId }).body, { status, headers });
        }
    };
}

module.exports = { createImagePriceEstimateHandler, imagePriceReadEnabled };
