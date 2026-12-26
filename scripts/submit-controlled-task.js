'use strict';

// 本机受控档的提交 + 轮询脚本：登录夹具账号、按 operation 构造 payload、提交任务、
// 等它落定，最后打印一行 JSON 摘要。
//
// 存在的理由：受控宿主受 `assertControlledImageSubmission` 约束（必须是指定 owner、
// 指定 logicalModelId、指定 taskType），而仓库的 Studio 前端只发 `image.generate`。
// 图生图的提交只能由这类小工具完成，且它必须与 Studio **同一套**尺寸规则——
// 所以这里直接 require 服务端的 `imagePayload`，不另抄一份。
//
// 安全边界：
//   - 密码只从 `PAINTTRACK_CONTROLLED_IMAGE_PASSWORD` 读，不接受命令行参数
//     （命令行会进 shell 历史与进程列表）；
//   - 不打印会话 cookie、不打印响应头；
//   - `--dry-run` 打印将要发送的 payload 后退出，不发任何请求。
//
// 用法（仓库根目录，宿主已 READY）：
//   PAINTTRACK_CONTROLLED_IMAGE_PASSWORD=<夹具口令> node scripts/submit-controlled-task.js \
//     --origin http://127.0.0.1:3000 \
//     --email controlled-image@example.test \
//     --model local-controlled-image \
//     --task-type image.edit \
//     --asset <seed 脚本输出的 assetId> \
//     --prompt "把背景换成纯白，保留主体轮廓" \
//     --aspect-ratio 1:1 --quality-tier 1k

const { AUTO_SIZE, QUALITY_TIERS, ASPECT_RATIOS, parseCustomSize, sizeForPreset } = require('../lib/server/tasks/imagePayload');

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

function parseArgs(argv) {
    const options = {};
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        if (token === '--dry-run') { options.dryRun = true; continue; }
        const value = argv[index + 1];
        if (token === '--origin') { options.origin = value; index += 1; }
        else if (token === '--email') { options.email = value; index += 1; }
        else if (token === '--model') { options.model = value; index += 1; }
        else if (token === '--task-type') { options.taskType = value; index += 1; }
        else if (token === '--asset') { options.asset = value; index += 1; }
        else if (token === '--prompt') { options.prompt = value; index += 1; }
        else if (token === '--aspect-ratio') { options.aspectRatio = value; index += 1; }
        else if (token === '--quality-tier') { options.qualityTier = value; index += 1; }
        else if (token === '--size') { options.size = value; index += 1; }
        else if (token === '--idempotency-key') { options.idempotencyKey = value; index += 1; }
        else if (token === '--timeout-ms') { options.timeoutMs = Number(value); index += 1; }
        else if (token === '--interval-ms') { options.intervalMs = Number(value); index += 1; }
        else throw new Error(`Unknown argument: ${token}`);
    }
    return options;
}

function buildPayload(options) {
    const aspectRatio = options.aspectRatio ?? '1:1';
    const qualityTier = options.qualityTier ?? '1k';
    if (!ASPECT_RATIOS.includes(aspectRatio)) throw new Error('SUBMIT_ASPECT_RATIO_INVALID');
    if (!QUALITY_TIERS.includes(qualityTier)) throw new Error('SUBMIT_QUALITY_TIER_INVALID');
    let size;
    if (options.size !== undefined) {
        if (aspectRatio === 'custom') {
            if (parseCustomSize(options.size) === null) throw new Error('SUBMIT_SIZE_INVALID');
            size = options.size;
        } else if (aspectRatio === 'auto') {
            if (options.size !== AUTO_SIZE) throw new Error('SUBMIT_SIZE_INVALID');
            size = options.size;
        } else {
            if (options.size !== sizeForPreset(aspectRatio, qualityTier)) throw new Error('SUBMIT_SIZE_MISMATCH');
            size = options.size;
        }
    } else if (aspectRatio === 'custom') {
        throw new Error('SUBMIT_SIZE_REQUIRED_FOR_CUSTOM');
    } else {
        size = aspectRatio === 'auto' ? AUTO_SIZE : sizeForPreset(aspectRatio, qualityTier);
    }

    const payload = {
        logicalModelId: options.model,
        prompt: options.prompt,
        aspectRatio,
        qualityTier,
        size,
        outputCount: 1,
    };
    if (options.taskType === 'image.edit') {
        if (typeof options.asset !== 'string' || options.asset === '') throw new Error('SUBMIT_ASSET_REQUIRED');
        payload.imageAssetId = options.asset;
    }
    return payload;
}

async function readJson(response) {
    const text = await response.text();
    try { return text === '' ? null : JSON.parse(text); }
    catch { return { raw: text.slice(0, 200) }; }
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const origin = options.origin ?? 'http://127.0.0.1:3000';
    const taskType = options.taskType ?? 'image.generate';
    if (taskType !== 'image.generate' && taskType !== 'image.edit') throw new Error('SUBMIT_TASK_TYPE_INVALID');
    if (typeof options.model !== 'string' || options.model === '') throw new Error('SUBMIT_MODEL_REQUIRED');
    if (typeof options.prompt !== 'string' || options.prompt.trim() === '') throw new Error('SUBMIT_PROMPT_REQUIRED');

    const payload = buildPayload({ ...options, taskType });
    const planned = { taskType, payload };
    if (options.dryRun === true) {
        process.stdout.write(`${JSON.stringify({ dryRun: true, origin, ...planned }, null, 2)}\n`);
        return;
    }
    if (typeof options.email !== 'string' || options.email === '') throw new Error('SUBMIT_EMAIL_REQUIRED');

    const password = process.env.PAINTTRACK_CONTROLLED_IMAGE_PASSWORD;
    if (typeof password !== 'string' || password === '') throw new Error('SUBMIT_PASSWORD_ENV_REQUIRED');

    const loginResponse = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ email: options.email, password }),
        redirect: 'manual',
    });
    if (loginResponse.status !== 200 && loginResponse.status !== 204) {
        process.stderr.write(`LOGIN_FAILED status=${loginResponse.status}\n`);
        process.exitCode = 1;
        return;
    }
    const cookie = (loginResponse.headers.getSetCookie?.() ?? [])
        .map((value) => value.split(';')[0])
        .filter((value) => value.includes('='))
        .join('; ');
    if (cookie === '') {
        process.stderr.write('LOGIN_NO_SESSION_COOKIE\n');
        process.exitCode = 1;
        return;
    }

    const idempotencyKey = options.idempotencyKey ?? `trial-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const submitResponse = await fetch(`${origin}/api/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, cookie, 'idempotency-key': idempotencyKey },
        body: JSON.stringify(planned),
    });
    const submitted = await readJson(submitResponse);
    if (submitResponse.status !== 201) {
        process.stderr.write(`${JSON.stringify({ phase: 'submit', status: submitResponse.status, body: submitted })}\n`);
        process.exitCode = 1;
        return;
    }
    const taskId = submitted?.task?.id;
    process.stdout.write(`${JSON.stringify({ phase: 'submitted', taskId, idempotencyKey })}\n`);

    const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 240_000;
    const intervalMs = Number.isSafeInteger(options.intervalMs) && options.intervalMs > 0 ? options.intervalMs : 3_000;
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        const response = await fetch(`${origin}/api/tasks/${taskId}`, { headers: { cookie, origin } });
        const body = await readJson(response);
        last = body?.task;
        if (!last) continue;
        if (TERMINAL.has(last.status)) break;
    }

    const summary = {
        phase: 'settled',
        taskId,
        status: last?.status ?? 'timeout',
        lastError: last?.lastError ?? null,
        resultUrl: last?.resultUrl ?? last?.result?.resultUrl ?? null,
        archive: last?.result?.archive ?? null,
    };
    // 超时不是失败：真实上游可能还在处理。这里只如实报告状态，不自动重提。
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (summary.status !== 'succeeded') process.exitCode = 2;
}

main().catch((error) => {
    process.stderr.write(`${error && error.message ? error.message : 'SUBMIT_CONTROLLED_TASK_FAILED'}\n`);
    process.exitCode = 1;
});
