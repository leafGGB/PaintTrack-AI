'use strict';

const { canonicalJson, sha256CanonicalJson } = require('../jsonCanonicalization');
const { TaskApiError } = require('./taskSubmission');
const { ASPECT_RATIO_PRESETS, QUALITY_TIERS, sizeForPreset } = require('./imagePayload');

const TEMPLATE_ID = 'builtin.image.basic';
const TEMPLATE_VERSION = 1;
const CONTRACT_VERSION = 1;
const CATALOG_POLICY_VERSION = 1;
const PRICING_POLICY_VERSION = 1;
const DEFAULT_ASPECT_RATIO = '1:1';
const DEFAULT_QUALITY_TIER = '1k';
// Full execution capability for readiness; the route's capabilitySnapshot is only a projection.
const WORKFLOW_READINESS_CAPABILITY = Object.freeze({
    taskType: 'image.generate', mediaType: 'image', operation: 'image.generate',
    qualityTiers: Object.freeze([DEFAULT_QUALITY_TIER]), outputCount: 1, inputAssets: Object.freeze([]),
});
const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const INPUT_KEYS = Object.freeze(['prompt', 'aspectRatio', 'qualityTier']);
const SELECTION_KEYS = Object.freeze(['logicalModelId']);

function invalidRequest() {
    throw new TaskApiError('INVALID_WORKFLOW_REQUEST', 400);
}

function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const entry of Object.values(value)) deepFreeze(entry);
    return Object.freeze(value);
}

function exactKeys(value, keys) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function publicSchemaFor() {
    return {
        type: 'object',
        additionalProperties: false,
        required: ['inputs', 'selection'],
        properties: {
            inputs: {
                type: 'object',
                additionalProperties: false,
                required: ['prompt'],
                properties: {
                    prompt: { type: 'string', minLength: 1, maxLength: 4096 },
                    aspectRatio: { type: 'string', enum: [...ASPECT_RATIO_PRESETS], default: DEFAULT_ASPECT_RATIO },
                    qualityTier: { type: 'string', enum: [...QUALITY_TIERS], default: DEFAULT_QUALITY_TIER },
                },
            },
            selection: {
                type: 'object',
                additionalProperties: false,
                required: ['logicalModelId'],
                properties: { logicalModelId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,127}$' } },
            },
        },
    };
}

function definitionFor() {
    return {
        contractVersion: CONTRACT_VERSION,
        templateId: TEMPLATE_ID,
        templateVersion: TEMPLATE_VERSION,
        catalogPolicyVersion: CATALOG_POLICY_VERSION,
        pricingPolicyVersion: PRICING_POLICY_VERSION,
        nodes: [
            { id: 'prompt', type: 'input.text', outputs: { text: { type: 'text' } } },
            {
                id: 'generate',
                type: 'model.image.generate',
                taskType: 'image.generate',
                modelPolicy: { kind: 'current_enabled_catalog', mediaType: 'image', operation: 'image.generate' },
                inputs: { prompt: { ref: 'prompt.text' } },
                parameters: {
                    aspectRatio: { source: 'input', default: DEFAULT_ASPECT_RATIO, enum: [...ASPECT_RATIO_PRESETS] },
                    qualityTier: { source: 'input', default: DEFAULT_QUALITY_TIER, enum: [...QUALITY_TIERS] },
                    outputCount: 1,
                },
                outputs: { asset: { type: 'image_asset' } },
            },
            { id: 'result', type: 'output.asset', inputs: { asset: { ref: 'generate.asset' } } },
        ],
        edges: [
            { source: 'prompt', sourcePort: 'text', target: 'generate', targetPort: 'prompt' },
            { source: 'generate', sourcePort: 'asset', target: 'result', targetPort: 'asset' },
        ],
        output: { nodeId: 'result', port: 'asset', type: 'image_asset' },
        limits: { maxNodes: 3, maxEdges: 2, maxProviderCalls: 1, maxOutputAssets: 1, maxPromptChars: 4096 },
    };
}

function createBuiltinImageBasicV1() {
    const definition = definitionFor();
    return deepFreeze({
        templateId: TEMPLATE_ID,
        templateVersion: TEMPLATE_VERSION,
        contractVersion: CONTRACT_VERSION,
        displayName: '基础图片生成',
        publicSchema: publicSchemaFor(),
        definition,
        definitionHash: sha256CanonicalJson(definition),
        catalogPolicyVersion: CATALOG_POLICY_VERSION,
        pricingPolicyVersion: PRICING_POLICY_VERSION,
    });
}

function normalizeWorkflowRequest({ templateId, templateVersion, inputs, selection } = {}) {
    try {
        canonicalJson(inputs);
        canonicalJson(selection);
    } catch {
        invalidRequest();
    }
    if (templateId !== TEMPLATE_ID || templateVersion !== TEMPLATE_VERSION
        || inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)
        || Object.keys(inputs).some(key => !INPUT_KEYS.includes(key))
        || !Object.hasOwn(inputs, 'prompt')
        || typeof inputs.prompt !== 'string' || inputs.prompt.trim() === '' || inputs.prompt.length > 4096
        || !exactKeys(selection, SELECTION_KEYS)
        || typeof selection.logicalModelId !== 'string' || !MODEL_ID_PATTERN.test(selection.logicalModelId)) {
        invalidRequest();
    }
    const aspectRatio = Object.hasOwn(inputs, 'aspectRatio') ? inputs.aspectRatio : DEFAULT_ASPECT_RATIO;
    const qualityTier = Object.hasOwn(inputs, 'qualityTier') ? inputs.qualityTier : DEFAULT_QUALITY_TIER;
    if (!ASPECT_RATIO_PRESETS.includes(aspectRatio) || !QUALITY_TIERS.includes(qualityTier)) invalidRequest();

    const normalized = {
        templateId,
        templateVersion,
        inputs: { prompt: inputs.prompt, aspectRatio, qualityTier },
        selection: { logicalModelId: selection.logicalModelId },
    };
    return deepFreeze({ ...normalized, requestFingerprint: sha256CanonicalJson(normalized) });
}

function validateExecutionTemplate(row) {
    const nodes = Array.isArray(row?.definition?.nodes) ? row.definition.nodes : [];
    const modelPolicy = nodes.find(node => node?.id === 'generate')?.modelPolicy;
    if (!row || row.template_id !== TEMPLATE_ID || row.template_version !== TEMPLATE_VERSION
        || row.contract_version !== CONTRACT_VERSION || row.catalog_policy_version !== CATALOG_POLICY_VERSION
        || row.pricing_policy_version !== PRICING_POLICY_VERSION || modelPolicy?.kind !== 'current_enabled_catalog'
        || modelPolicy.mediaType !== 'image' || modelPolicy.operation !== 'image.generate') {
        throw new TaskApiError('WORKFLOW_TEMPLATE_INVALID', 503);
    }
    const template = createBuiltinImageBasicV1();
    let definitionHash;
    let publicSchemaHash;
    let expectedPublicSchemaHash;
    let expectedDefinitionHash;
    try {
        definitionHash = sha256CanonicalJson(row.definition);
        publicSchemaHash = sha256CanonicalJson(row.public_schema);
        expectedPublicSchemaHash = sha256CanonicalJson(template.publicSchema);
        expectedDefinitionHash = sha256CanonicalJson(template.definition);
    } catch {
        throw new TaskApiError('WORKFLOW_TEMPLATE_HASH_MISMATCH', 503);
    }
    if (row.definition_hash !== template.definitionHash || definitionHash !== row.definition_hash
        || publicSchemaHash !== expectedPublicSchemaHash || definitionHash !== expectedDefinitionHash) {
        throw new TaskApiError('WORKFLOW_TEMPLATE_HASH_MISMATCH', 503);
    }
    return template;
}

function buildImageTaskPayload(request, template) {
    const modelPolicy = template?.definition?.nodes?.find(node => node?.id === 'generate')?.modelPolicy;
    if (!template || template.templateId !== request.templateId || template.templateVersion !== request.templateVersion
        || modelPolicy?.kind !== 'current_enabled_catalog' || modelPolicy.mediaType !== 'image'
        || modelPolicy.operation !== 'image.generate' || !MODEL_ID_PATTERN.test(request.selection.logicalModelId)) {
        throw new TaskApiError('WORKFLOW_MODEL_UNAVAILABLE', 409);
    }
    return Object.freeze({
        logicalModelId: request.selection.logicalModelId,
        prompt: request.inputs.prompt,
        aspectRatio: request.inputs.aspectRatio,
        qualityTier: request.inputs.qualityTier,
        size: sizeForPreset(request.inputs.aspectRatio, request.inputs.qualityTier),
        outputCount: 1,
    });
}

function createWorkflowTemplateStore({ pool } = {}) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('PostgreSQL pool is required');
    return Object.freeze({
        async listPublished() {
            const result = await pool.query('SELECT * FROM public.workflow_templates_public_read()');
            return (result.rows ?? []).map(row => ({
                templateId: row.template_id,
                templateVersion: row.template_version,
                contractVersion: row.contract_version,
                displayName: row.display_name,
                publicSchema: row.public_schema,
                definitionHash: row.definition_hash,
                catalogPolicyVersion: row.catalog_policy_version,
                pricingPolicyVersion: row.pricing_policy_version,
                publishedAt: row.published_at,
            }));
        },
        async getForExecution(templateId, templateVersion) {
            const result = await pool.query(
                'SELECT * FROM public.workflow_template_for_execution($1,$2)',
                [templateId, templateVersion],
            );
            const row = result.rows?.[0];
            if (!row) throw new TaskApiError('WORKFLOW_TEMPLATE_UNAVAILABLE', 409);
            return validateExecutionTemplate(row);
        },
    });
}

module.exports = {
    CATALOG_POLICY_VERSION,
    CONTRACT_VERSION,
    DEFAULT_ASPECT_RATIO,
    DEFAULT_QUALITY_TIER,
    PRICING_POLICY_VERSION,
    TEMPLATE_ID,
    TEMPLATE_VERSION,
    WORKFLOW_READINESS_CAPABILITY,
    buildImageTaskPayload,
    createBuiltinImageBasicV1,
    createWorkflowTemplateStore,
    normalizeWorkflowRequest,
    validateExecutionTemplate,
};
