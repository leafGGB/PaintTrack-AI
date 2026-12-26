'use strict';

const { getDatabase } = require('./db');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { requireUser, requireAdminMfa } = require('./authorization');
const { RegistrationError } = require('./registration');
const { createErrorResponse, emitAuditEvent, getRequestId, writeLog } = require('./observability');
const { parseMediaFilter, createModelCatalogService } = require('./modelCatalog');
const { createHash } = require('node:crypto');
const { controlledImageOwner, hasControlledImageAccess } = require('./tasks/controlledImageDevelopment');
const { resolveControlledProfile } = require('./tasks/controlledTrialProfile');
const { createChargedLocalMockCatalog, localMockImageEditEnabled } = require('./tasks/localMockCatalog');
const { resolveChargedRouteGate } = require('./tasks/chargedRouteGate');
const { imagePriceReadEnabled } = require('./imagePriceHttp');
const { createImagePriceHeadReader } = require('./tasks/imagePriceHeadRead');
const { PricingError } = require('./tasks/pricingQuote');
const { FLAG: TRUSTED_IMAGE_FLAG, MODEL_ID: TRUSTED_IMAGE_MODEL_ID, assertTrustedImageTarget,
    hasTrustedImageAccess, publicModel } = require('./tasks/localTrustedImage');

async function localMockImageCatalog(environment, mediaType, pool, charged) {
    if (environment.NODE_ENV !== 'development'
        || environment.PAINTTRACK_LOCAL_INTERNAL_GUARD !== '1'
        || environment.PAINTTRACK_LOCAL_MOCK_ROUTING !== '1'
        || (mediaType !== null && mediaType !== 'image' && mediaType !== 'video')) return null;
    const allowImageEdit = localMockImageEditEnabled(environment);
    let models = mediaType === 'video' ? [{
        logicalModelId: 'local-mock-video',
        displayName: 'Local Mock Video',
        providerDisplayName: 'Synthetic',
        mediaType: 'video',
        operations: ['video.generate'],
        studioModeIds: ['t2v'],
        capabilityTemplate: null,
        parameterSchemaVersion: 1,
        catalogVersion: 1,
        availability: 'available',
        description: 'Synthetic local video task execution; generated media preview is not archived.',
        iconKey: null,
        sortOrder: -1,
    }] : [{
        logicalModelId: 'local-mock-image',
        displayName: 'Local Mock Image',
        providerDisplayName: 'Synthetic',
        mediaType: 'image',
        operations: allowImageEdit ? ['image.generate', 'image.edit'] : ['image.generate'],
        studioModeIds: allowImageEdit ? ['t2i', 'i2i'] : ['t2i'],
        // 与 `localMockCatalog` 里的路由能力位同值：目录告诉前端可选什么，路由按同一份声明校验。
        // 两处若不一致，前端会给出「面板上能选、提交必被拒」的选项。
        qualityTiers: ['1k'],
        capabilityTemplate: null,
        parameterSchemaVersion: null,
        catalogVersion: 1,
        availability: 'available',
        description: 'Synthetic local task execution; generated media preview is not archived.',
        iconKey: null,
        sortOrder: -1,
    }];
    if (charged) {
        // 同一 DB 模型读取接口；只投影公开卡片字段，不把合成绑定或路由配置送给客户端。
        const [card] = models;
        const chargedCatalog = createChargedLocalMockCatalog({ environment, pool });
        const model = await chargedCatalog.getLogicalModel(card.logicalModelId);
        models = model?.enabled && card.operations.every(operation => model.supportedOperations.includes(operation))
            ? [{ ...card, catalogVersion: model.catalogVersion }] : [];
        if (models.length && card.mediaType === 'image' && imagePriceReadEnabled(environment)) {
            // Bind the price read to the exact directory version used for this card.
            const reader = createImagePriceHeadReader({ pool, catalog: { getLogicalModel: async () => model } });
            try {
                models[0].pricing = await reader.summarizeImagePrice({ modelId: card.logicalModelId, taskType: model.operation });
            } catch (error) {
                if (error instanceof PricingError && error.reason === 'NO_ACTIVE_VERSION') models[0].pricing = { kind: 'unavailable' };
                else throw error;
            }
        }
    }
    const serialized = JSON.stringify({ models, catalogVersions: models.map(model => model.catalogVersion) });
    const digest = createHash('sha256').update(serialized).digest('hex');
    return { catalogVersion: digest, etag: `\"${digest}\"`, models };
}

function headersFor(requestId, etag) {
    return {
        'Cache-Control': 'private, max-age=60, must-revalidate',
        ETag: etag,
        Vary: 'Cookie, Accept-Encoding',
        'Referrer-Policy': 'no-referrer',
        'x-request-id': requestId,
    };
}

function createCatalogHandler({
    database = getDatabase, environment = process.env, sink = console, serviceFactory,
} = {}) {
    return async (request) => {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        let user;
        try {
            checkOrigin(request, authPolicy(environment), false);
            if (request.method !== 'GET') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            const mediaType = parseMediaFilter(new URL(request.url).searchParams);
            if (mediaType === undefined) throw new RegistrationError('INVALID_CATALOG_FILTER', 400);
            const db = typeof database === 'function' ? database() : database;
            user = await requireUser(request, db);
            if (user.role === 'admin') requireAdminMfa(user);
            const pool = db.$client;
            if (!pool) throw new Error('Catalog requires a PostgreSQL pool');
            const controlled = environment.PAINTTRACK_LOCAL_CONTROLLED_IMAGE !== undefined;
            const trustedImage = environment[TRUSTED_IMAGE_FLAG] !== undefined;
            let catalog;
            let chargedMock = false;
            if (trustedImage) {
                try { assertTrustedImageTarget(environment, environment.DATABASE_URL, 'runtime'); }
                catch { throw new RegistrationError('LOCAL_TRUSTED_IMAGE_CONFIG_INVALID', 503); }
                if (!hasTrustedImageAccess(request, environment)) throw new RegistrationError('LOCAL_TRUSTED_IMAGE_HOST_UNAVAILABLE', 503);
                const service = serviceFactory ? serviceFactory({ pool }) : createModelCatalogService({ pool });
                const databaseCatalog = await service.list({ mediaType: mediaType ?? 'image' });
                const models = databaseCatalog.models
                    .filter(model => model.logicalModelId === TRUSTED_IMAGE_MODEL_ID).map(publicModel);
                const serialized = JSON.stringify({ models, catalogVersions: models.map(model => model.catalogVersion) });
                const digest = createHash('sha256').update(serialized).digest('hex');
                catalog = { catalogVersion: digest, etag: `"${digest}"`, models };
            } else if (controlled) {
                const ownerId = controlledImageOwner(environment, environment.DATABASE_URL, 'runtime');
                if (!hasControlledImageAccess(request, environment)) throw new RegistrationError('CONTROLLED_IMAGE_HOST_UNAVAILABLE', 503);
                const profile = resolveControlledProfile(environment);
                // 按档位自身的媒体类型过滤，而不是硬编码排除 video：
                // 视频档只应出现在 mediaType=video 的查询里，反之亦然。
                const models = user.id === ownerId
                    && (mediaType === null || mediaType === profile.publicModel.mediaType)
                    ? [profile.publicModel] : [];
                const digest = createHash('sha256').update(JSON.stringify(models)).digest('hex');
                catalog = { models, catalogVersion: digest, etag: `"${digest}"` };
            } else {
                // 与收费 Mock POST 一样，使用收费开关；真实收费目录授权不控制合成绑定。
                const { charged } = resolveChargedRouteGate(environment);
                const localMockCatalog = await localMockImageCatalog(environment, mediaType, pool, charged);
                chargedMock = charged && localMockCatalog !== null;
                if (localMockCatalog) {
                    catalog = localMockCatalog;
                } else {
                    const service = serviceFactory ? serviceFactory({ pool }) : createModelCatalogService({ pool });
                    catalog = await service.list({ mediaType });
                }
            }
            const headers = headersFor(requestId, catalog.etag);
            if (controlled || trustedImage) headers['Cache-Control'] = 'no-store';
            if (chargedMock) headers['Cache-Control'] = 'private, no-cache';
            if (request.headers.get('if-none-match') === catalog.etag) {
                emitAuditEvent({ action: 'catalog.models.read', actorId: user.id, outcome: 'accepted', requestId }, sink);
                return new Response(null, { status: 304, headers });
            }
            emitAuditEvent({ action: 'catalog.models.read', actorId: user.id, outcome: 'accepted', requestId }, sink);
            return Response.json({ catalogVersion: catalog.catalogVersion, models: catalog.models }, { headers });
        } catch (error) {
            const known = error instanceof RegistrationError;
            const code = known ? error.code : 'CATALOG_UNAVAILABLE';
            const status = known ? error.status : 503;
            emitAuditEvent({ action: 'catalog.models.read', actorId: user?.id, outcome: 'rejected', requestId }, sink);
            writeLog(status >= 500 ? 'error' : 'warn', {
                service: 'catalog', event: 'request.rejected', errorCode: code, requestId,
            }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, {
                status,
                headers: { ...response.headers, 'Cache-Control': 'no-store', Vary: 'Cookie' },
            });
        }
    };
}

module.exports = { createCatalogHandler };
