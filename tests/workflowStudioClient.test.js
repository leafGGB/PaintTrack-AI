'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const RUN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ASSET_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TEMPLATE_ID = 'builtin.image.basic';
const MODEL_ID = 'local-mock-image';

function response(body, status = 200) {
  return Response.json(body, { status });
}

function accepted() {
  return {
    task: { id: TASK_ID, taskType: 'image.generate', status: 'queued' },
    workflow: { runId: RUN_ID, templateId: TEMPLATE_ID, templateVersion: 1, outputAssetId: null },
    credit: { tenths: '1', quoteId: 'quote-1', reserved: true },
  };
}

function detail(status = 'queued', result = { status: 'pending', assetId: null, contentUrl: null }) {
  return {
    run: { id: RUN_ID, templateId: TEMPLATE_ID, templateVersion: 1, taskId: TASK_ID, createdAt: '2026-12-23T00:00:00.000Z' },
    task: { id: TASK_ID, taskType: 'image.generate', status, errorCode: null },
    result,
  };
}

test('submitWorkflowRun sends the closed V1 body and stable idempotency header', async () => {
  const { submitWorkflowRun } = await import('../packages/studio/src/taskClient.js');
  const calls = [];
  const result = await submitWorkflowRun({
    templateId: TEMPLATE_ID,
    templateVersion: 1,
    prompt: '  a blue cat  ',
    logicalModelId: MODEL_ID,
    idempotencyKey: 'studio-test-key',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response(accepted(), 201);
    },
  });
  assert.equal(result.workflow.runId, RUN_ID);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/workflows/runs');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.equal(calls[0].options.headers['Idempotency-Key'], 'studio-test-key');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    templateId: TEMPLATE_ID,
    templateVersion: 1,
    inputs: { prompt: 'a blue cat', aspectRatio: '1:1', qualityTier: '1k' },
    selection: { logicalModelId: MODEL_ID },
  });
});

test('submitWorkflowRun rejects invalid inputs before making a request', async () => {
  const { submitWorkflowRun } = await import('../packages/studio/src/taskClient.js');
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return response(accepted()); };
  for (const fields of [
    { prompt: '' },
    { templateVersion: 0 },
    { logicalModelId: 'not valid' },
    { aspectRatio: '2:1' },
    { qualityTier: '8k' },
  ]) {
    await assert.rejects(submitWorkflowRun({
      templateId: TEMPLATE_ID, templateVersion: 1, prompt: 'ok', logicalModelId: MODEL_ID,
      fetchImpl, ...fields,
    }), TypeError);
  }
  assert.equal(calls, 0);
});

test('getWorkflowRunDetail reads owner-scoped status and accepts only archived private content paths', async () => {
  const { getWorkflowRunDetail } = await import('../packages/studio/src/taskClient.js');
  const calls = [];
  const result = await getWorkflowRunDetail({
    runId: RUN_ID,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response(detail('succeeded', {
        status: 'available', assetId: ASSET_ID, contentUrl: `/api/assets/${ASSET_ID}/content`,
      }));
    },
  });
  assert.equal(result.result.status, 'available');
  assert.equal(calls[0].url, `/api/workflows/runs/${RUN_ID}`);
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[0].options.headers.Accept, 'application/json');
});

test('getWorkflowRunDetail rejects mismatched run IDs, malformed DTOs and external result URLs', async () => {
  const { getWorkflowRunDetail } = await import('../packages/studio/src/taskClient.js');
  const fetchImpl = async () => response(detail('succeeded', {
    status: 'available', assetId: ASSET_ID, contentUrl: 'https://provider.example/result.png',
  }));
  await assert.rejects(getWorkflowRunDetail({ runId: RUN_ID, fetchImpl }), { code: 'INVALID_WORKFLOW_RUN_DETAIL' });
  await assert.rejects(getWorkflowRunDetail({ runId: 'not-a-uuid', fetchImpl }), TypeError);
  await assert.rejects(getWorkflowRunDetail({ runId: RUN_ID, fetchImpl: async () => response({ run: detail().run }) }), { code: 'INVALID_WORKFLOW_RUN_DETAIL' });
});

test('workflow client preserves server error codes and does not turn unknown submission into retry success', async () => {
  const { submitWorkflowRun, getWorkflowRunDetail } = await import('../packages/studio/src/taskClient.js');
  const failed = async () => response({ error: { code: 'PROVIDER_SUBMISSION_UNKNOWN' } }, 503);
  await assert.rejects(submitWorkflowRun({
    templateId: TEMPLATE_ID, templateVersion: 1, prompt: 'ok', logicalModelId: MODEL_ID,
    idempotencyKey: 'studio-unknown', fetchImpl: failed,
  }), { code: 'PROVIDER_SUBMISSION_UNKNOWN', status: 503 });
  await assert.rejects(getWorkflowRunDetail({ runId: RUN_ID, fetchImpl: failed }), { code: 'PROVIDER_SUBMISSION_UNKNOWN', status: 503 });
});
