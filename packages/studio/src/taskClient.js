import {
  IMAGE_ASPECT_RATIOS,
  IMAGE_ASPECT_RATIO_PRESETS,
  IMAGE_AUTO_SIZE,
  IMAGE_QUALITY_TIERS,
  normalizeQualityTiers,
  parseCustomSize,
  sizeForPreset,
} from "./imageGeometry.js";

const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
const TASKS_PATH = "/api/tasks";
const ASSETS_PATH = "/api/assets";
const IMAGE_CATALOG_PATH = "/api/catalog/models?media=image";
const VIDEO_CATALOG_PATH = "/api/catalog/models?media=video";
// 与服务端 `imagePayload.ASPECT_RATIOS` 同一份枚举（含 `custom`）。
// 面板要区分「比例」与「自定义」，所以另导出 preset 子集，避免在 UI 里再手抄一遍。
export const IMAGE_TASK_ASPECT_RATIOS = IMAGE_ASPECT_RATIOS;
export const IMAGE_TASK_PRESET_ASPECT_RATIOS = IMAGE_ASPECT_RATIO_PRESETS;
export const IMAGE_TASK_QUALITY_TIERS = IMAGE_QUALITY_TIERS;
export const IMAGE_TASK_CUSTOM_ASPECT_RATIO = "custom";
const LOGICAL_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ASSET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// 只有本服务归档出来的内容地址才可删除；外部供应商 CDN 地址不在本服务管辖范围内。
const ASSET_CONTENT_PATH = /^\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/content\/?$/i;

function createIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return `studio_${globalThis.crypto.randomUUID()}`;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `studio_${Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function getErrorCode(body, fallback) {
  return body?.error?.code || body?.code || fallback;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function requestJson(fetchImpl, url, options, fallbackCode) {
  const response = await fetchImpl(url, options);
  const body = await readJson(response);
  if (!response.ok) {
    const error = new Error(getErrorCode(body, fallbackCode));
    error.code = getErrorCode(body, fallbackCode);
    error.status = response.status;
    throw error;
  }
  return body;
}

function studioHistoryError(code) {
  return Object.assign(new Error(code), { code });
}

export async function getStudioHistory({
  accountId, media, limit = 20, cursor = null, fetchImpl = globalThis.fetch, signal,
} = {}) {
  if (typeof accountId !== "string" || !accountId.trim()) {
    throw studioHistoryError("STUDIO_HISTORY_ACCOUNT_REQUIRED");
  }
  if (media !== "image" && media !== "video") throw new TypeError("INVALID_STUDIO_HISTORY_MEDIA");
  const query = new URLSearchParams({ view: "studio-history", media, limit: String(limit) });
  if (cursor !== null) query.set("cursor", cursor);

  signal?.throwIfAborted();
  const body = await requestJson(fetchImpl, `${TASKS_PATH}?${query}`, {
    method: "GET", credentials: "same-origin", cache: "no-store", signal,
  }, "STUDIO_HISTORY_QUERY_FAILED");
  signal?.throwIfAborted();
  if (body?.accountId !== accountId) throw studioHistoryError("STUDIO_HISTORY_ACCOUNT_MISMATCH");
  if (!Array.isArray(body.items)
    || (body.nextCursor !== null && (typeof body.nextCursor !== "string" || !body.nextCursor || body.nextCursor === cursor))) {
    throw studioHistoryError("INVALID_STUDIO_HISTORY_RESPONSE");
  }
  const items = body.items.map((item) => {
    if (typeof item?.id !== "string" || !item.id
      || typeof item.assetId !== "string" || assetIdFromResultUrl(item.resultUrl) !== item.assetId
      || typeof item.assetAvailable !== "boolean"
      || (item.logicalModelId !== null && typeof item.logicalModelId !== "string")
      || (item.prompt !== null && typeof item.prompt !== "string")
      || typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt))) {
      throw studioHistoryError("INVALID_STUDIO_HISTORY_RESPONSE");
    }
    const { id, assetId, resultUrl, logicalModelId, prompt, createdAt, assetAvailable } = item;
    return { id, assetId, resultUrl, assetAvailable, logicalModelId, prompt, createdAt };
  });
  return { accountId, items, nextCursor: body.nextCursor };
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The operation was aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("The operation was aborted", "AbortError"));
    }, { once: true });
  });
}

function invalidCatalogError(message = "INVALID_IMAGE_CATALOG") {
  const error = new Error(message);
  error.code = message;
  return error;
}

function normalizeVideoCatalog(body) {
  if (!body || !Array.isArray(body.models)) {
    throw invalidCatalogError("INVALID_VIDEO_CATALOG");
  }
  const models = [];
  const seenIds = new Set();
  for (const entry of body.models) {
    if (!entry || typeof entry !== "object") throw invalidCatalogError("INVALID_VIDEO_CATALOG");
    if (entry.mediaType !== "video") continue;
    if (Array.isArray(entry.operations) && entry.operations.includes("video.edit")
      && !entry.operations.includes("video.generate")) continue;
    if (typeof entry.logicalModelId !== "string"
      || !LOGICAL_MODEL_ID_PATTERN.test(entry.logicalModelId)
      || typeof entry.displayName !== "string" || !entry.displayName.trim()
      || !Array.isArray(entry.operations)
      || !entry.operations.includes("video.generate")) {
      throw invalidCatalogError("INVALID_VIDEO_CATALOG");
    }
    if (seenIds.has(entry.logicalModelId)) {
      throw invalidCatalogError("DUPLICATE_VIDEO_MODEL_ID");
    }
    seenIds.add(entry.logicalModelId);
    const rawDisplayName = entry.displayName.trim();
    const displayName = entry.logicalModelId.startsWith("local-mock-")
      && !/\\bmock\\b/i.test(rawDisplayName)
      ? `${rawDisplayName} (Mock)`
      : rawDisplayName;
    const capabilityTemplate = entry.capabilityTemplate === null
      ? null
      : entry.capabilityTemplate && typeof entry.capabilityTemplate.key === "string"
        && Number.isSafeInteger(entry.capabilityTemplate.version) && entry.capabilityTemplate.version > 0
        ? Object.freeze({ key: entry.capabilityTemplate.key, version: entry.capabilityTemplate.version })
        : null;
    const parameterSchemaVersion = Number.isSafeInteger(entry.parameterSchemaVersion)
      && entry.parameterSchemaVersion > 0 ? entry.parameterSchemaVersion : null;
    models.push(Object.freeze({
      logicalModelId: entry.logicalModelId,
      displayName,
      mediaType: "video",
      operations: ["video.generate"],
      studioModeIds: ["t2v"],
      capabilityTemplate,
      parameterSchemaVersion,
    }));
  }
  return Object.freeze(models);
}

const CREDIT_TENTHS_PATTERN = /^(0|[1-9][0-9]*)$/;

export function formatImageCredits(creditTenths) {
  if (typeof creditTenths !== "string" || !CREDIT_TENTHS_PATTERN.test(creditTenths)) return null;
  const whole = creditTenths.slice(0, -1) || "0";
  const fraction = creditTenths.slice(-1);
  return fraction === "0" ? whole : `${whole}.${fraction}`;
}

function normalizeImagePriceContext(value, modelId, modelVersion) {
  if (!value || value.modelId !== modelId || value.taskType !== "image.generate"
    || !Number.isSafeInteger(value.modelVersion) || value.modelVersion <= 0 || value.modelVersion !== modelVersion
    || value.currencyUnit !== "credit_tenths" || typeof value.pricingVersion !== "string"
    || !value.pricingVersion.trim()) return null;
  return { modelId, taskType: value.taskType, modelVersion, currencyUnit: value.currencyUnit, pricingVersion: value.pricingVersion };
}

function normalizeImagePricing(entry) {
  const { pricing } = entry;
  const context = normalizeImagePriceContext(pricing, entry.logicalModelId, entry.catalogVersion);
  if (context && pricing.kind === "by_resolution") return Object.freeze({ ...context, kind: pricing.kind });
  if (context && pricing.kind === "per_image" && formatImageCredits(pricing.unitCreditTenths) !== null) {
    return Object.freeze({ ...context, kind: pricing.kind, unitCreditTenths: pricing.unitCreditTenths });
  }
  return Object.freeze({ kind: "unavailable" });
}

function normalizeImageCatalog(body) {
  if (!body || !Array.isArray(body.models)) throw invalidCatalogError();
  const models = [];
  const seenIds = new Set();
  for (const entry of body.models) {
    if (!entry || typeof entry !== "object") throw invalidCatalogError();
    // Never offer a model explicitly disabled by the directory, even if its operations remain listed.
    if (entry.enabled === false || (Object.hasOwn(entry, "availability") && entry.availability !== "available")) continue;
    if (entry.mediaType === "image" && Array.isArray(entry.operations)
      && entry.operations.includes("image.edit")
      && !entry.operations.includes("image.generate")) {
      continue;
    }
    if (typeof entry.logicalModelId !== "string"
      || !LOGICAL_MODEL_ID_PATTERN.test(entry.logicalModelId)
      || typeof entry.displayName !== "string" || !entry.displayName.trim()
      || entry.mediaType !== "image"
      || !Array.isArray(entry.operations)
      || !entry.operations.includes("image.generate")) {
      throw invalidCatalogError();
    }
    if (seenIds.has(entry.logicalModelId)) throw invalidCatalogError("DUPLICATE_IMAGE_MODEL_ID");
    seenIds.add(entry.logicalModelId);
    const rawDisplayName = entry.displayName.trim();
    const displayName = entry.logicalModelId.startsWith("local-mock-")
      && !/\\bmock\\b/i.test(rawDisplayName)
      ? `${rawDisplayName} (Mock)`
      : rawDisplayName;
    models.push(Object.freeze({
      logicalModelId: entry.logicalModelId,
      displayName,
      mediaType: "image",
      operations: ["image.generate"],
      studioModeIds: ["t2i"],
      // 服务端目录里已经声明了 `image.edit` 的模型才显示参考图槽位。
      // 不在客户端猜能力：猜错的两种后果都是坏的——多显示等于让用户提交一个必然被拒的任务，
      // 少显示等于把一个能用的模型藏起来。
      supportsImageEdit: Array.isArray(entry.operations) && entry.operations.includes("image.edit"),
      // 面板只呈现服务端声明过的档位。字段缺失或声明违法时保守降级为 1K，
      // 而不是回退成三档全给——那样用户能选中一个路由必然拒绝的档位。
      qualityTiers: normalizeQualityTiers(entry.qualityTiers),
      ...(Object.hasOwn(entry, "pricing") ? { pricing: normalizeImagePricing(entry) } : {}),
    }));
  }
  return Object.freeze(models);
}

async function getTaskCatalog(path, normalize, fetchImpl, signal) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  const body = await requestJson(fetchImpl, path, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { Accept: "application/json" },
  }, "CATALOG_QUERY_FAILED");
  return normalize(body);
}

function normalizeWorkflowTemplates(body) {
  if (!Array.isArray(body?.templates)) throw invalidCatalogError("INVALID_WORKFLOW_TEMPLATES");
  const seen = new Set();
  return body.templates.map((entry) => {
    const { templateId, templateVersion, displayName, publicSchema } = entry ?? {};
    const key = `${templateId}@${templateVersion}`;
    const inputs = publicSchema?.properties?.inputs?.properties;
    if (typeof templateId !== "string" || !templateId.trim() || !Number.isSafeInteger(templateVersion)
      || templateVersion < 1 || seen.has(key) || typeof displayName !== "string" || !displayName.trim()
      || inputs?.prompt?.type !== "string" || publicSchema?.properties?.selection?.properties?.logicalModelId?.type !== "string") {
      throw invalidCatalogError("INVALID_WORKFLOW_TEMPLATES");
    }
    seen.add(key);
    return { templateId, templateVersion, displayName: displayName.trim() };
  });
}

export async function getWorkflowTemplates({ fetchImpl = globalThis.fetch, signal } = {}) {
  return getTaskCatalog("/api/workflows/templates", normalizeWorkflowTemplates, fetchImpl, signal);
}

const WORKFLOW_RUNS_PATH = "/api/workflows/runs";
const WORKFLOW_RUN_STATUS = new Set(["queued", "running", "succeeded", "failed", "cancelled"]);
const WORKFLOW_RESULT_STATUS = new Set(["pending", "not_produced", "available", "unavailable"]);

function workflowError(message) {
  const error = new Error(message);
  error.code = message;
  return error;
}

function assertWorkflowUuid(value, fieldName) {
  if (typeof value !== "string" || !TASK_ID_PATTERN.test(value)) {
    throw new TypeError(`${fieldName} must be a UUID`);
  }
}

function normalizeWorkflowRunResponse(body) {
  const task = body?.task;
  const workflow = body?.workflow;
  if (!task || typeof task.id !== "string" || !TASK_ID_PATTERN.test(task.id)
    || !workflow || typeof workflow.runId !== "string" || !TASK_ID_PATTERN.test(workflow.runId)
    || typeof workflow.templateId !== "string" || !Number.isSafeInteger(workflow.templateVersion)
    || workflow.templateVersion < 1) {
    throw workflowError("INVALID_WORKFLOW_RUN_RESPONSE");
  }
  return Object.freeze({ task, workflow, credit: body.credit ?? null });
}

export async function submitWorkflowRun({
  templateId,
  templateVersion,
  prompt,
  aspectRatio = "1:1",
  qualityTier = "1k",
  logicalModelId,
  fetchImpl = globalThis.fetch,
  idempotencyKey = createIdempotencyKey(),
  signal,
} = {}) {
  if (typeof templateId !== "string" || !templateId.trim()
    || !Number.isSafeInteger(templateVersion) || templateVersion < 1) {
    throw new TypeError("templateId and templateVersion are required");
  }
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4096) {
    throw new TypeError("prompt is required and must not exceed 4096 characters");
  }
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) throw new TypeError("aspectRatio is unsupported");
  if (!IMAGE_QUALITY_TIERS.includes(qualityTier)) throw new TypeError("qualityTier is unsupported");
  if (typeof logicalModelId !== "string" || !LOGICAL_MODEL_ID_PATTERN.test(logicalModelId)) {
    throw new TypeError("logicalModelId is required");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  if (typeof idempotencyKey !== "string" || !idempotencyKey.trim()) throw new TypeError("idempotencyKey is required");

  const body = await requestJson(fetchImpl, WORKFLOW_RUNS_PATH, {
    method: "POST",
    credentials: "same-origin",
    signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({
      templateId,
      templateVersion,
      inputs: { prompt: prompt.trim(), aspectRatio, qualityTier },
      selection: { logicalModelId },
    }),
  }, "WORKFLOW_RUN_SUBMISSION_FAILED");
  return normalizeWorkflowRunResponse(body);
}

function normalizeWorkflowRunDetail(body, runId) {
  const run = body?.run;
  const task = body?.task;
  const result = body?.result;
  if (!run || run.id !== runId || typeof run.templateId !== "string"
    || !Number.isSafeInteger(run.templateVersion) || run.templateVersion < 1
    || typeof run.taskId !== "string" || !TASK_ID_PATTERN.test(run.taskId)
    || !task || task.id !== run.taskId || !WORKFLOW_RUN_STATUS.has(task.status)
    || !result || !WORKFLOW_RESULT_STATUS.has(result.status)
    || (result.assetId !== null && (typeof result.assetId !== "string" || !ASSET_ID_PATTERN.test(result.assetId)))
    || (result.contentUrl !== null && typeof result.contentUrl !== "string")) {
    throw workflowError("INVALID_WORKFLOW_RUN_DETAIL");
  }
  if (result.status === "available" && (!result.assetId || assetIdFromResultUrl(result.contentUrl) !== result.assetId)) {
    throw workflowError("INVALID_WORKFLOW_RUN_DETAIL");
  }
  return Object.freeze({ run, task, result });
}

export async function getWorkflowRunDetail({ runId, fetchImpl = globalThis.fetch, signal } = {}) {
  assertWorkflowUuid(runId, "runId");
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  const body = await requestJson(fetchImpl, `${WORKFLOW_RUNS_PATH}/${encodeURIComponent(runId)}`, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { Accept: "application/json" },
  }, "WORKFLOW_RUN_QUERY_FAILED");
  return normalizeWorkflowRunDetail(body, runId);
}

export async function getImageTaskCatalog({ fetchImpl = globalThis.fetch, signal } = {}) {
  return getTaskCatalog(IMAGE_CATALOG_PATH, normalizeImageCatalog, fetchImpl, signal);
}

export async function getImagePriceEstimate({ logicalModelId, modelVersion, aspectRatio, qualityTier, size,
  fetchImpl = globalThis.fetch, signal } = {}) {
  const resolvedSize = resolveImageTaskSize(aspectRatio, qualityTier, size);
  const query = new URLSearchParams({ modelId: logicalModelId, taskType: "image.generate",
    aspectRatio, qualityTier, size: resolvedSize, outputCount: "1" });
  const body = await requestJson(fetchImpl, `/api/catalog/image-price-estimate?${query}`, {
    method: "GET", credentials: "same-origin", cache: "no-store", signal, headers: { Accept: "application/json" },
  }, "IMAGE_PRICE_ESTIMATE_FAILED");
  const value = body?.estimate;
  const context = normalizeImagePriceContext(value, logicalModelId, modelVersion);
  if (!context || formatImageCredits(value.estimatedCreditTenths) === null) {
    throw invalidCatalogError("INVALID_IMAGE_PRICE_ESTIMATE");
  }
  return Object.freeze({ ...context, estimatedCreditTenths: value.estimatedCreditTenths });
}

export async function getVideoTaskCatalog({ fetchImpl = globalThis.fetch, signal } = {}) {
  return getTaskCatalog(VIDEO_CATALOG_PATH, normalizeVideoCatalog, fetchImpl, signal);
}

export async function getImageTaskModel({ fetchImpl = globalThis.fetch, signal, logicalModelId } = {}) {
  const models = await getImageTaskCatalog({ fetchImpl, signal });
  if (logicalModelId !== undefined && logicalModelId !== null) {
    return models.find((model) => model.logicalModelId === logicalModelId) || null;
  }
  return models[0] || null;
}

function isTaskResultImage(task) {
  const result = task?.result;
  return task?.status === "succeeded"
    && result?.mediaType === "image"
    && typeof result.resultUrl === "string"
    && result.resultUrl.length > 0;
}

function isTaskResultVideo(task) {
  const result = task?.result;
  return task?.status === "succeeded"
    && result?.mediaType === "video"
    && typeof result.resultUrl === "string"
    && result.resultUrl.length > 0;
}

function resolveImageTaskSize(aspectRatio, qualityTier, size) {
  if (!IMAGE_TASK_ASPECT_RATIOS.includes(aspectRatio)) throw new TypeError("aspectRatio is unsupported");
  if (!IMAGE_QUALITY_TIERS.includes(qualityTier)) throw new TypeError("qualityTier is required");
  if (aspectRatio === "auto") {
    if (size !== undefined && size !== IMAGE_AUTO_SIZE) throw new TypeError("size is fixed for auto aspect ratio");
    return IMAGE_AUTO_SIZE;
  }
  if (aspectRatio === "custom") {
    if (parseCustomSize(size) === null) throw new TypeError("size must be a valid custom dimension");
    return size;
  }
  const expected = sizeForPreset(aspectRatio, qualityTier);
  if (size !== undefined && size !== expected) throw new TypeError("size does not match aspect ratio and quality tier");
  return expected;
}

export async function createImageTask({
  logicalModelId,
  prompt,
  aspectRatio = "1:1",
  qualityTier,
  size,
  outputCount,
  imageAssetId,
  fetchImpl = globalThis.fetch,
  idempotencyKey = createIdempotencyKey(),
  signal,
} = {}) {
  if (typeof logicalModelId !== "string" || !LOGICAL_MODEL_ID_PATTERN.test(logicalModelId)) {
    throw new TypeError("logicalModelId is required");
  }
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4096) throw new TypeError("prompt is required and must not exceed 4096 characters");
  if (!Number.isSafeInteger(outputCount) || outputCount <= 0) throw new TypeError("outputCount must be a positive safe integer");
  if (outputCount !== 1) throw new TypeError("outputCount is unsupported");
  // 传了参考图就是图生图：`image.edit` 的 payload 是封闭字段集（恰好 7 个键），
  // 少了 `imageAssetId` 会被服务端按生图拒、多了任何字段会被按字段集拒。
  if (imageAssetId !== undefined && (typeof imageAssetId !== "string" || !ASSET_ID_PATTERN.test(imageAssetId))) {
    throw new TypeError("imageAssetId must be an asset id");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");

  const resolvedSize = resolveImageTaskSize(aspectRatio, qualityTier, size);

  const body = await requestJson(fetchImpl, TASKS_PATH, {
    method: "POST",
    credentials: "same-origin",
    signal,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      taskType: imageAssetId === undefined ? "image.generate" : "image.edit",
      payload: {
        logicalModelId,
        prompt: prompt.trim(),
        aspectRatio,
        qualityTier,
        size: resolvedSize,
        outputCount,
        ...(imageAssetId === undefined ? {} : { imageAssetId }),
      },
    }),
  }, "TASK_SUBMISSION_FAILED");

  if (!body?.task || typeof body.task.id !== "string") {
    throw new Error("INVALID_TASK_RESPONSE");
  }
  const tenths = body.credit?.tenths;
  return formatImageCredits(tenths) === null ? body.task : { ...body.task, acceptedCreditTenths: tenths };
}

// 只提交任务；不代表存在视频生成 UI 或可播放结果。
export async function createVideoTask({
  logicalModelId, prompt, durationMs, fps,
  fetchImpl = globalThis.fetch, idempotencyKey = createIdempotencyKey(), signal,
  ...unsupportedOptions
} = {}) {
  if (Object.keys(unsupportedOptions).length > 0) {
    const error = new TypeError("Video task API supports text-to-video parameters only");
    error.code = "VIDEO_TASK_OPTIONS_UNSUPPORTED";
    throw error;
  }
  if (typeof logicalModelId !== "string" || !LOGICAL_MODEL_ID_PATTERN.test(logicalModelId)) {
    throw new TypeError("logicalModelId is required");
  }
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4096) throw new TypeError("prompt is required and must not exceed 4096 characters");
  for (const [name, value] of [["durationMs", durationMs], ["fps", fps]]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive safe integer`);
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  const body = await requestJson(fetchImpl, TASKS_PATH, {
    method: "POST", credentials: "same-origin", signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ taskType: "video.generate", payload: { logicalModelId, prompt: prompt.trim(), durationMs, fps } }),
  }, "TASK_SUBMISSION_FAILED");
  if (!body?.task || typeof body.task.id !== "string") throw new Error("INVALID_TASK_RESPONSE");
  return body.task;
}

// 取消请求必须以服务端响应为准：202 只表示意图已登记，不等于任务已取消。
// 不在本客户端 abort 任务轮询，也不将 409/网络故障吞成成功。
export async function cancelTask(taskId, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (typeof taskId !== "string" || !TASK_ID_PATTERN.test(taskId)) throw new TypeError("taskId must be a UUID");
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  const response = await fetchImpl(`${TASKS_PATH}/${encodeURIComponent(taskId)}/cancel`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { Accept: "application/json" },
  });
  const body = await readJson(response);
  if (!response.ok) {
    const code = getErrorCode(body, "TASK_CANCELLATION_FAILED");
    const error = new Error(code);
    error.code = code;
    error.status = response.status;
    throw error;
  }

  const task = body?.task;
  const cancelRequested = body?.cancelRequested;
  const validPending = response.status === 202 && cancelRequested === true && ["queued", "running"].includes(task?.status);
  const validCancelled = response.status === 200 && cancelRequested === false && task?.status === "cancelled";
  if (task?.id !== taskId || (!validPending && !validCancelled)) {
    throw new Error("INVALID_TASK_CANCELLATION_RESPONSE");
  }
  return { task, cancelRequested };
}

// 排队 ≠ 在跑。任务在 `queued` 停留过久，说明没有任何 Worker 把它领走（本机 Worker 没起，
// 或任务不满足 Worker 的可信路由条件）。此时继续等只是让用户干等到总超时，还会把
// "根本没派发"误读成"模型太慢"，所以单独给一个更短的上限并抛可识别的错误码。
export const DEFAULT_QUEUED_STALL_MS = 45000;

async function waitForMediaTask(taskId, {
  fetchImpl = globalThis.fetch,
  signal,
  pollIntervalMs = 1000,
  timeoutMs = 120000,
  queuedStallMs = DEFAULT_QUEUED_STALL_MS,
  now = () => Date.now(),
  sleep = delay,
  mediaType,
  resultPredicate,
  missingResultCode,
} = {}) {
  if (typeof taskId !== "string" || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(taskId)) {
    throw new TypeError("taskId must be a UUID");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 100) {
    throw new TypeError("pollIntervalMs must be at least 100ms");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeoutMs must be positive");
  if (!Number.isSafeInteger(queuedStallMs) || queuedStallMs <= 0) {
    throw new TypeError("queuedStallMs must be positive");
  }

  const deadline = now() + timeoutMs;
  let queuedSince = null;
  while (now() < deadline) {
    const body = await requestJson(fetchImpl, `${TASKS_PATH}/${encodeURIComponent(taskId)}`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: { Accept: "application/json" },
    }, "TASK_QUERY_FAILED");
    const task = body?.task;
    if (!task || task.id !== taskId) throw new Error("INVALID_TASK_RESPONSE");
    if (TERMINAL_STATUSES.has(task.status)) {
      if (task.status !== "succeeded") {
        const error = new Error(task.errorCode || `TASK_${task.status.toUpperCase()}`);
        error.code = task.errorCode || `TASK_${task.status.toUpperCase()}`;
        error.task = task;
        throw error;
      }
      if (!resultPredicate(task)) {
        const error = new Error(missingResultCode);
        error.code = missingResultCode;
        error.mediaType = mediaType;
        error.task = task;
        throw error;
      }
      return task;
    }
    if (task.status === "queued") {
      if (queuedSince === null) queuedSince = now();
      else if (now() - queuedSince >= queuedStallMs) {
        const error = new Error("Task stayed queued with no worker claiming it");
        error.code = "TASK_NOT_DISPATCHED";
        error.taskId = taskId;
        error.mediaType = mediaType;
        error.queuedMs = now() - queuedSince;
        throw error;
      }
    } else {
      // 一旦被领走（running 等），就说明派发成功，不再按排队判定。
      queuedSince = null;
    }
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - now())), signal);
  }
  const error = new Error("TASK_POLL_TIMEOUT");
  error.code = "TASK_POLL_TIMEOUT";
  error.taskId = taskId;
  error.mediaType = mediaType;
  throw error;
}

export async function waitForImageTask(taskId, options = {}) {
  return waitForMediaTask(taskId, {
    ...options,
    mediaType: "image",
    resultPredicate: isTaskResultImage,
    missingResultCode: "IMAGE_RESULT_NOT_AVAILABLE",
  });
}

// 视频生成比生图慢一个量级（排队 + 生成常达数分钟），沿用 waitForMediaTask 的生图
// 默认上限（2 分钟）会让界面在任务仍被正常轮询时先抛 TASK_POLL_TIMEOUT，看起来像
// 「生成失败」，其实任务还在跑。这里给视频单独的默认上限，且刻意比 Worker 的轮询
// 预算（约 14.5 分钟：59 次、5s→15s）略长，保证先由 Worker 给出终态，再由界面转述。
export const VIDEO_POLL_TIMEOUT_MS = 15 * 60 * 1000;

export async function waitForVideoTask(taskId, options = {}) {
  const { timeoutMs = VIDEO_POLL_TIMEOUT_MS, ...rest } = options;
  return waitForMediaTask(taskId, {
    ...rest,
    timeoutMs,
    mediaType: "video",
    resultPredicate: isTaskResultVideo,
    missingResultCode: "VIDEO_RESULT_NOT_AVAILABLE",
  });
}

// 历史条目可能来自 localStorage 或旧版本（只有 url），因此删除前统一从内容地址反推资产 ID。
function assetIdFromResultUrl(url) {
  if (typeof url !== "string") return null;
  const match = ASSET_CONTENT_PATH.exec(url.trim());
  if (!match) return null;
  const assetId = match[1];
  return ASSET_ID_PATTERN.test(assetId) ? assetId : null;
}

// 调用 DELETE /api/assets/:id。删除是幂等的：资产已不存在或不属于当前用户时，
// 服务端统一返回 404（不区分两种情况），对 UI 而言都等价于「已经没有这个资产」。
export async function deleteAsset(assetId, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (typeof assetId !== "string" || !ASSET_ID_PATTERN.test(assetId)) {
    throw new TypeError("assetId must be a UUID");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required");
  const response = await fetchImpl(`${ASSETS_PATH}/${encodeURIComponent(assetId)}`, {
    method: "DELETE",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { Accept: "application/json" },
  });
  const body = await readJson(response);
  if (response.ok) {
    const asset = body?.asset;
    return {
      id: assetId,
      status: asset?.status || "deleted",
      deletedAt: asset?.deletedAt ?? null,
      alreadyDeleted: asset?.alreadyDeleted === true,
    };
  }
  if (response.status === 404) {
    return { id: assetId, status: "deleted", alreadyDeleted: true };
  }
  const code = getErrorCode(body, "ASSET_DELETE_FAILED");
  const error = new Error(code);
  error.code = code;
  error.status = response.status;
  throw error;
}

export { createIdempotencyKey, isTaskResultImage, assetIdFromResultUrl };
