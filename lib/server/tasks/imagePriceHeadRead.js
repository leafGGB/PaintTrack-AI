const { createModelRouteResolver } = require('./modelRouteResolver');
const { createTrustedImagePriceReader, preparePricingVersion, PricingError } = require('./pricingQuote');
const { validateImagePricingParams } = require('./taskSubmission');

const readSql = 'SELECT * FROM public.image_price_head_read($1::uuid, $2::text, $3::integer, $4::text)';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const priceFields = ['config', 'config_hash', 'publication_mode', 'published_at_us', 'effective_from_us', 'revoked_at_us', 'cancelled_at_us'];
const fail = reason => { throw new PricingError(reason); };

// Trusted host supplies the charged catalog and a runtime pool, never from request data.
function createImagePriceHeadReader({ pool, catalog, allowImageEdit = false } = {}) {
    if (typeof pool?.query !== 'function' || typeof catalog?.getLogicalModel !== 'function') {
        throw new TypeError('trusted catalog and runtime pool are required');
    }
    const resolver = createModelRouteResolver({ catalog });
    const extraTaskTypes = allowImageEdit === true ? ['image.edit'] : [];

    async function read(args, estimate) {
        if (!args || typeof args !== 'object'
            || Object.keys(args).some(key => !['modelId', 'taskType', ...(estimate ? ['parameters'] : [])].includes(key))) fail('INPUT_INVALID');
        const { modelId, taskType, parameters } = args;
        if (typeof modelId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,127}$/.test(modelId)
            || !(taskType === 'image.generate' || extraTaskTypes.includes(taskType))) fail('INPUT_INVALID');
        let identity;
        if (estimate) {
            const keys = ['aspectRatio', 'qualityTier', 'size', 'outputCount'];
            if (!parameters || Object.keys(parameters).length !== keys.length
                || keys.some(key => !Object.hasOwn(parameters, key))) fail('INPUT_INVALID');
            try { validateImagePricingParams(parameters); } catch { fail('INPUT_INVALID'); }
            const route = await resolver.resolve({ taskType, payload: { ...parameters, logicalModelId: modelId } });
            const snapshot = route.routeSnapshot;
            if (snapshot.logicalModelId !== modelId || snapshot.capabilitySnapshot?.operation !== taskType
                || snapshot.capabilitySnapshot?.mediaType !== 'image') fail('CONFIG_INVALID');
            identity = { id: route.logicalModelPk, catalogVersion: snapshot.logicalModelVersion };
        } else {
            identity = await catalog.getLogicalModel(modelId);
            if (identity?.enabled !== true || identity.logicalModelId !== modelId || identity.mediaType !== 'image'
                || !Array.isArray(identity.supportedOperations) || !identity.supportedOperations.includes(taskType)) fail('MODEL_UNAVAILABLE');
        }
        const { id, catalogVersion } = identity;
        if (typeof id !== 'string' || !uuid.test(id) || !Number.isInteger(catalogVersion)
            || catalogVersion < 1 || catalogVersion > 2147483647) fail('CONFIG_INVALID');
        let rows;
        try { ({ rows } = await pool.query(readSql, [id.toLowerCase(), modelId, catalogVersion, taskType])); }
        catch { fail('PRICE_READ_UNAVAILABLE'); }
        if (!Array.isArray(rows) || rows.length > 1) fail('CONFIG_INVALID');
        if (rows.length === 0) fail('MODEL_UNAVAILABLE');
        const [row] = rows;
        if (row?.model_pk !== id.toLowerCase() || row.model_id !== modelId || row.model_version !== catalogVersion
            || typeof row.sampled_at_us !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(row.sampled_at_us)
            || BigInt(row.sampled_at_us) > 253402300799999999n) fail('CONFIG_INVALID');
        if (row.pricing_version === null && priceFields.every(key => row[key] === null)) fail('NO_ACTIVE_VERSION');
        if (typeof row.pricing_version !== 'string' || typeof row.config_hash !== 'string' || row.cancelled_at_us !== null) fail('CONFIG_INVALID');
        const version = { config: row.config, publicationMode: row.publication_mode, publishedAtUs: row.published_at_us,
            effectiveFromUs: row.effective_from_us, revokedAtUs: row.revoked_at_us, cancelledAtUs: row.cancelled_at_us };
        const prepared = preparePricingVersion(version);
        if (prepared.configHash !== row.config_hash || prepared.config.pricingVersion !== row.pricing_version
            || prepared.config.modelId !== modelId || prepared.config.modelVersion !== catalogVersion
            || prepared.publishedAtUs === null || BigInt(prepared.publishedAtUs) > BigInt(row.sampled_at_us)
            || BigInt(prepared.effectiveFromUs) > BigInt(row.sampled_at_us)) fail('CONFIG_INVALID');
        const reader = createTrustedImagePriceReader({ versions: [version], extraTaskTypes });
        const context = { modelId, modelVersion: catalogVersion, taskType,
            databaseTime: { source: 'postgresql.clock_timestamp', epochMicroseconds: row.sampled_at_us } };
        return estimate ? reader.estimateImagePrice({ ...context, parameters }) : reader.summarizeImagePrice(context);
    }
    return Object.freeze({ summarizeImagePrice: args => read(args, false), estimateImagePrice: args => read(args, true) });
}

module.exports = { createImagePriceHeadReader };
