'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createNextEnvironment, copySystemEnvironment } = require('../../scripts/local-registration');
const { grantImagePriceHeadReadPermission, grantChargedSubmissionPermissions, ROUTE_SNAPSHOT_COLUMNS } = require('../../lib/server/db/runtimePermissions');
const { ledgerOwnerRole } = require('../../lib/server/db/migrate');
const { createCreditSettlementStore } = require('../../lib/server/tasks/creditSettlement');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { models, createLocalMockCatalog } = require('../../lib/server/tasks/localMockCatalog');
const { createImagePriceHeadReader } = require('../../lib/server/tasks/imagePriceHeadRead');
const { preparePricingVersion } = require('../../lib/server/tasks/pricingQuote');
const { createAssetArchive } = require('../../lib/server/assetArchive');
const { createFileObjectStore } = require('../../lib/server/storage/fileObjectStore');

const root = path.resolve(__dirname, '../..');
const model = models.find(entry => entry.mediaType === 'image');
const failedReleasePrompt = 'Isolated failure release fixture';
const successfulSessionPrompt = 'Isolated continuous success session fixture';
const signature = 'public.image_price_head_read(uuid,text,integer,text)';
const catalogPath = '/api/catalog/models?media=image';
const estimatePath = '/api/catalog/image-price-estimate?' + new URLSearchParams({ modelId: model.logicalModelId,
    taskType: model.operation, aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: '1' });

async function withNext(runtimeUrl, enabled, check, browserOrigin, productionDist, environmentOverrides = {}) {
    const socket = createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    const origin = `http://127.0.0.1:${port}`;
    const secret = randomBytes(32).toString('hex');
    const env = createNextEnvironment({ runtimeUrl, internalPort: port, origin: browserOrigin || origin, secret,
        mfaEncryptionKey: randomBytes(32).toString('hex'), suffix: randomBytes(6).toString('hex'),
        heapMb: 3072, mockRouting: true, chargedSubmission: true });
    if (enabled) env.PAINTTRACK_IMAGE_PRICE_READ = '1';
    Object.assign(env, environmentOverrides);
    env.NEXT_TELEMETRY_DISABLED = '1';
    env.NEXT_DISABLE_SWC_WASM = '1';
    if (productionDist) {
        assert.match(productionDist, /^\.next_verify_[a-f0-9]{12}$/);
        Object.assign(env, { NODE_ENV: 'production', PAINTTRACK_DIST_DIR: productionDist,
            APP_BASE_URL: 'https://painttrack-smoke.invalid', PAINTTRACK_LOCAL_MOCK_ROUTING: '0',
            PAINTTRACK_CHARGED_SUBMISSION: '0', PAINTTRACK_IMAGE_PRICE_READ: '0' });
    }
    const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), productionDist ? 'start' : 'dev', root, '--hostname',
        '127.0.0.1', '--port', String(port)], { cwd: root, env, windowsHide: true,
        detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let launchError;
    child.on('error', error => { launchError = error.code || error.name; });
    let closed = false;
    const close = new Promise(resolve => child.once('close', () => { closed = true; resolve(); }));
    child.stdout.resume();
    child.stderr.on('data', chunk => {
        if (/Array buffer allocation failed|heap out of memory/i.test(chunk.toString())) {
            process.stderr.write('Next fixture encountered an allocation failure\n');
        }
    });
    const request = (route, { cookie, etag, originHeader = browserOrigin || origin, internal = true, submission } = {}) => fetch(origin + route, {
        ...(submission ? { method: 'POST', body: JSON.stringify(submission.body) } : {}),
        redirect: 'manual', signal: AbortSignal.timeout(60000), headers: { origin: originHeader,
            ...(submission ? { 'content-type': 'application/json', 'idempotency-key': submission.key } : {}),
            ...(internal ? { 'x-painttrack-local-capability': secret } : {}),
            ...(cookie ? { cookie } : {}), ...(etag ? { 'if-none-match': etag } : {}) },
    });
    let checkError;
    try {
        const deadline = Date.now() + 60000;
        while (true) {
            if (launchError || closed) throw new Error(`Next startup failed (${launchError || child.exitCode})`);
            if (Date.now() >= deadline) throw new Error('Next startup timed out');
            try {
                const res = await request(estimatePath, { internal: false });
                await res.arrayBuffer();
                assert.equal(res.status, 403, 'Next internal middleware');
                break;
            } catch (error) {
                if (error.cause?.code !== 'ECONNREFUSED') throw error;
                await delay(250);
            }
        }
        await check(request, { port, secret });
    } catch (error) {
        checkError = error;
        throw error;
    } finally {
        if (!closed && child.pid && child.exitCode === null) {
            if (process.platform === 'win32') {
                const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
                    env: copySystemEnvironment(process.env), windowsHide: true, stdio: 'ignore', signal: AbortSignal.timeout(15000),
                });
                const [code] = await once(killer, 'exit');
                if (code !== 0 && child.exitCode === null && !closed) {
                    await Promise.race([close, delay(2000)]);
                    if (!closed) {
                        if (!checkError) throw new Error('Next fixture process did not stop');
                        process.stderr.write('Next fixture cleanup could not confirm process exit\n');
                    }
                }
            } else {
                process.kill(-child.pid, 'SIGKILL');
            }
        }
        await Promise.race([close, delay(5000)]);
        if (!closed && !checkError) throw new Error('Next fixture process did not close');
    }
}

async function seedSession(admin, role) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await admin.query(`INSERT INTO public.users(id,email,password_hash,email_verified_at,role)
        VALUES ($1,$2,$3,now(),$4)`, [id, `${id}@example.test`, `scrypt:32768:8:3:${'a'.repeat(32)}:${'b'.repeat(128)}`, role]);
    await admin.query(`INSERT INTO public.auth_sessions(user_id,token_hash,created_at,expires_at,auth_level)
        VALUES ($1,$2,now(),now()+interval '1 hour','password')`, [id, tokenDigest(token)]);
    return { id, cookie: `${COOKIE_NAME}=${token}` };
}

const secondModel = { ...model, id: 'c3333333-3333-4333-8333-333333333333', logicalModelId: 'fixture-mock-image-b' };
const dualCards = [
    { identity: model, label: 'Mock Image A', tenths: '2', version: 'next-v1' },
    { identity: secondModel, label: 'Mock Image B', tenths: '7', version: 'next-dual-b' },
];

function dualPricePage(width) {
    const script = `const frame = document.querySelector('iframe');
        const result = document.querySelector('output');
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const wait = async (read, label) => {
            for (let i = 0; i < 240; i++) {
                const value = read();
                if (value) return value;
                await pause(100);
            }
            throw new Error(label);
        };
        const norm = text => (text || '').replace(/\\s+/g, ' ').trim();
        const doc = () => frame.contentDocument;
        const trigger = () => [...(doc()?.querySelectorAll('button[aria-expanded]') ?? [])]
            .find(button => ['Mock Image A', 'Mock Image A (Mock)', 'Mock Image B', 'Mock Image B (Mock)'].includes(norm(button.textContent)));
        const status = () => norm(doc()?.querySelector('[role="status"][id]')?.textContent);
        const priceIs = amount => ['预计 ' + amount + ' credit', 'Estimated ' + amount + ' credit'].includes(status());
        const rows = button => [...(button.nextElementSibling?.querySelectorAll('button') ?? [])];
        const readRow = (button, model) => rows(button).find(row => norm(row.textContent).startsWith('Mock Image ' + model));
        const labelIs = (row, amount) => norm(row?.textContent).includes(amount + ' credit/张')
            || norm(row?.textContent).includes(amount + ' credit per image');
        const select = async (from, to, oldAmount, amount) => {
            const button = await wait(trigger, 'model trigger unavailable');
            if (!button.textContent.includes('Mock Image ' + from)) throw new Error('unexpected starting model');
            button.click();
            const option = await wait(() => button.getAttribute('aria-expanded') === 'true' && readRow(button, to), 'model menu did not open');
            if (rows(button).length !== 2 || !labelIs(readRow(button, 'A'), '0.2') || !labelIs(readRow(button, 'B'), '0.7')) {
                throw new Error('model price labels mismatch');
            }
            option.click();
            await wait(() => trigger()?.textContent.includes('Mock Image ' + to) && trigger()?.getAttribute('aria-expanded') === 'false', 'model selection failed');
            if (priceIs(oldAmount) || !['正在获取估价…', 'Getting estimate…'].includes(status())) throw new Error('pending estimate not visible after switch');
            await wait(() => priceIs(amount), 'new server estimate missing for ' + to);
        };
        (async () => {
            try {
                await wait(() => trigger() && priceIs('0.2'), 'initial estimate unavailable');
                const width = frame.contentWindow.innerWidth;
                if (width !== ${width} || frame.contentWindow.innerHeight !== 740) throw new Error('incorrect viewport dimensions');
                await select('A', 'B', '0.2', '0.7');
                await select('B', 'A', '0.7', '0.2');
                document.title = result.textContent = 'PASS ' + width + 'x740 | labels A=0.2 B=0.7 | estimate 0.2 -> pending -> 0.7 -> pending -> 0.2';
            } catch (error) { document.title = result.textContent = 'FAIL ' + error.message; }
        })();`;
    return `<!doctype html><meta charset="utf-8"><title>Dual model price acceptance ${width}</title><output>Measuring model price switches…</output><iframe title="Unscaled Studio" src="/studio?fixture=viewport" style="display:block;width:${width}px;height:740px;border:0"></iframe><script>${script}</script>`;
}

const submissionPrompt = 'Isolated B3 image price acceptance';

function successfulSessionPage() {
    const script = `const frame = document.querySelector('iframe');
        const authorize = document.querySelector('#authorize');
        const status = document.querySelector('#status');
        const promptPrefix = ${JSON.stringify(successfulSessionPrompt.slice(0, 30))};
        let frameLoads = 0;
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const wait = async (read, label, attempts = 240) => {
            for (let i = 0; i < attempts; i++) {
                const value = read();
                if (value) return value;
                await pause(100);
            }
            throw new Error(label);
        };
        const doc = () => frame.contentDocument;
        const generate = () => doc()?.querySelector('button[aria-describedby]');
        const resultImage = () => [...(doc()?.querySelectorAll('img') ?? [])].find(image => {
            const source = image.getAttribute('src');
            if (!source || !image.alt.startsWith(promptPrefix)) return false;
            const pathname = new URL(source, frame.src).pathname;
            return /^\\/api\\/assets\\/[0-9a-f-]+\\/content$/i.test(pathname)
                && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
        });
        function reportFailure(message) {
            status.textContent = '验收失败：' + message;
            document.title = 'FAIL | ' + message;
            if (frameLoads === 1) {
                void fetch('/__fixture/finish', { method: 'POST',
                    headers: { 'x-painttrack-acceptance-command': 'fail' } }).catch(() => {});
            }
        }
        async function prepare() {
            try {
                const textarea = await wait(() => doc()?.querySelector('textarea'), 'Studio prompt input unavailable');
                const view = frame.contentWindow;
                Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set.call(textarea, ${JSON.stringify(successfulSessionPrompt)});
                textarea.dispatchEvent(new view.Event('input', { bubbles: true }));
                const action = await wait(() => generate(), 'Generate button unavailable');
                await wait(() => !action.disabled && /0\\.2 credit/.test(doc()?.querySelector('[role="status"][id]')?.textContent ?? ''), '0.2 credit estimate unavailable');
                status.textContent = '固定提示词已填入，估价为 0.2 credit。获得本轮明确授权后，点击下方按钮会提交一次 Mock 图片任务。';
                authorize.disabled = false;
            } catch (error) {
                reportFailure('准备失败：' + error.message);
            }
        }
        async function observeResult() {
            try {
                const image = await wait(() => resultImage(), 'Studio result image did not load without a page refresh', 600);
                if (frameLoads !== 1) throw new Error('Studio frame navigated or refreshed during generation');
                status.textContent = 'PASS：同一 Studio 页面已显示并加载结果图片；正在完成服务端结算核对…';
                const response = await fetch('/__fixture/finish', { method: 'POST',
                    headers: { 'x-painttrack-acceptance-command': 'finish' } });
                if (response.status !== 204) throw new Error('服务端闭环核对失败：HTTP ' + response.status);
                authorize.disabled = true;
                authorize.textContent = '验收完成';
                status.textContent = 'PASS：同一页面、未刷新；结果卡图片已加载（' + image.naturalWidth + '×' + image.naturalHeight + '）；服务端归档与结算核对通过。';
                document.title = 'PASS | continuous Studio session | image loaded | no refresh';
            } catch (error) {
                reportFailure(error.message);
            }
        }
        authorize.addEventListener('click', async () => {
            authorize.disabled = true;
            try {
                const response = await fetch('/__fixture/authorize', { method: 'POST',
                    headers: { 'x-painttrack-acceptance-command': 'authorize' } });
                if (response.status !== 204) throw new Error('提交门禁拒绝：HTTP ' + response.status);
                const action = generate();
                if (!action || action.disabled) throw new Error('Studio Generate button is unavailable');
                status.textContent = '唯一一次提交已放行，正在由 Studio 提交任务…';
                action.click();
                void observeResult();
            } catch (error) {
                reportFailure(error.message);
            }
        });
        frame.addEventListener('load', () => {
            frameLoads++;
            if (frameLoads === 1) void prepare();
        });`;
    return `<!doctype html><meta charset="utf-8"><title>成功任务连续会话验收</title><button id="authorize" type="button" disabled>提交一次 0.2 credit Mock 图片</button><p id="status" role="status">正在准备 Studio 提示词…</p><iframe title="图片 Studio" src="/studio?fixture=viewport" style="display:block;width:100%;height:740px;border:0"></iframe><script>${script}</script>`;
}

function submissionPage() {
    const script = `const frame = document.querySelector('iframe');
        const result = document.querySelector('output');
        const norm = text => (text || '').trim();
        const wait = async (read, label) => {
            for (let i = 0; i < 450; i++) {
                const value = read();
                if (value) return value;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            throw new Error(label);
        };
        const doc = () => frame.contentDocument;
        const action = () => doc()?.querySelector('button[aria-describedby]');
        const estimate = () => doc()?.getElementById(action()?.getAttribute('aria-describedby'));
        const price = value => ['预计 ' + value + ' credit', 'Estimated ' + value + ' credit'].includes(norm(estimate()?.textContent));
        const model = () => [...(doc()?.querySelectorAll('button[aria-expanded]') ?? [])]
            .find(button => norm(button.textContent) === 'Local Mock Image (Mock)');
        (async () => {
            let dialogs = 0;
            try {
                await wait(() => price('0.2') && model(), 'old estimate not rendered');
                const textarea = doc().querySelector('textarea');
                const view = frame.contentWindow;
                view.confirm = () => { dialogs++; return false; };
                view.alert = () => { dialogs++; };
                Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set.call(textarea, ${JSON.stringify(submissionPrompt)});
                textarea.dispatchEvent(new view.Event('input', { bubbles: true }));
                const generate = await wait(() => price('0.2') && action() && !action().disabled && action(), 'generate did not enable at old estimate');
                generate.click();
                await wait(() => [...(doc()?.querySelectorAll('[role="status"]') ?? [])].some(node =>
                    ['上一笔任务计价 0.7 credit', 'Last accepted task price: 0.7 credit'].includes(norm(node.textContent))), 'accepted price not rendered');
                await wait(() => price('0.7'), 'new estimate not rendered');
                const button = await wait(model, 'updated model not rendered');
                if (button.getAttribute('aria-expanded') !== 'true') button.click();
                await wait(() => /0\\.7 credit(?:\\/张| per image)/.test(button.nextElementSibling?.textContent || ''), 'updated price badge not rendered');
                if (dialogs || doc().querySelector('[role="alertdialog"], dialog[open]')) throw new Error('unexpected confirmation UI');
                document.title = result.textContent = 'PASS | old estimate 0.2 | single click | accepted 0.7 | new badge and estimate 0.7 | no dialogs';
            } catch (error) { document.title = result.textContent = 'FAIL ' + error.message; }
        })();`;
    return `<!doctype html><meta charset="utf-8"><title>B3 submission acceptance</title><output>Checking one submission…</output><iframe title="Unscaled Studio" src="/studio?fixture=viewport" style="display:block;width:1200px;height:740px;border:0"></iframe><script>${script}</script>`;
}

async function observeStudio(runtimeUrl, cookie, dualReader, publishBeforeSubmission, productionDist, onTaskAccepted,
    acceptedPrompt = failedReleasePrompt, environmentOverrides = {}) {
    let taskCheck;
    const taskScenario = acceptedPrompt === successfulSessionPrompt ? 'Success' : 'Failure';
    const successBrowserRequested = process.env.ACCEPT_IMAGE_SUCCESS_SESSION_BROWSER === '1';
    const successSubmissionAuthorized = process.env.ACCEPT_IMAGE_SUCCESS_SESSION_SUBMIT === '1';
    const preflightOnly = Boolean(onTaskAccepted && (acceptedPrompt === successfulSessionPrompt
        ? process.env.ACCEPT_IMAGE_SUCCESS_SESSION_PREFLIGHT_ONLY === '1' || !successBrowserRequested || !successSubmissionAuthorized
        : process.env.ACCEPT_FAILED_RELEASE_PREFLIGHT_ONLY === '1'));
    const manualAuthorizationRequired = Boolean(onTaskAccepted && acceptedPrompt === successfulSessionPrompt);
    const successBrowserSession = manualAuthorizationRequired && !preflightOnly
        && successBrowserRequested && successSubmissionAuthorized;
    const allowsSubmission = publishBeforeSubmission || onTaskAccepted;
    let submissionReady = false;
    let next;
    let failOnce = false;
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    const checkExternalHealth = process.env.ACCEPT_STUDIO_EXTERNAL_HEALTH === '1' && !productionDist && !dualReader && !publishBeforeSubmission;
    const upstreamErrors = new Set();
    const observed = { estimates: 0, injectedFailures: 0, ...(dualReader && { modelEstimateCounts: { 'Mock Image A': 0, 'Mock Image B': 0 } }) };
    let submissionPageOpened = false;
    let successPageOpened = false;
    if (allowsSubmission) Object.assign(observed, { submitRequests: 0, upstreamSubmissions: 0, submitStatus: null, acceptedTenths: null, estimatesByAmount: {} });
    let internalRequest;
    let acceptedTaskId;
    let successAssetPath;
    const proxy = http.createServer((req, res) => {
        const host = `127.0.0.1:${proxy.address().port}`;
        const origin = `http://${host}`;
        if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)
            || ![undefined, 'none', 'same-origin'].includes(req.headers['sec-fetch-site'])) {
            res.writeHead(403).end();
            return;
        }
        if (req.method === 'POST' && req.url === '/__fixture/authorize'
            && req.headers['x-painttrack-acceptance-command'] === 'authorize' && req.headers.origin === origin) {
            if (!manualAuthorizationRequired || preflightOnly || !successPageOpened || submissionReady) { res.writeHead(409).end(); return; }
            submissionReady = true;
            res.writeHead(204).end();
            return;
        }
        if (req.method === 'POST' && req.url === '/__fixture/finish'
            && successBrowserSession && req.headers.origin === origin) {
            const command = req.headers['x-painttrack-acceptance-command'];
            if (command === 'fail') {
                observed.browserObservationFailed = true;
                finish();
                res.writeHead(204).end();
                return;
            }
            if (command !== 'finish') { res.writeHead(403).end(); return; }
            void (async () => {
                try {
                    const result = await taskCheck;
                    if (result?.error) throw result.error;
                    observed.continuousSessionImageLoaded = true;
                    finish();
                    res.writeHead(204).end();
                } catch {
                    finish();
                    res.writeHead(409).end();
                }
            })();
            return;
        }
        if (allowsSubmission && next && req.method === 'POST' && req.url === '/api/tasks') {
            observed.submitRequests++;
            if (preflightOnly || (onTaskAccepted && !submissionReady) || observed.submitRequests !== 1
                || (!onTaskAccepted && !submissionPageOpened) || req.headers.origin !== origin
                || !req.headers['idempotency-key'] || !req.headers['content-type']?.startsWith('application/json')) {
                res.writeHead(409).end();
                return;
            }
            void (async () => {
                const chunks = [];
                let bytes = 0;
                for await (const chunk of req) {
                    bytes += chunk.length;
                    if (bytes > 4096) throw new Error('Fixture request too large');
                    chunks.push(chunk);
                }
                const body = Buffer.concat(chunks);
                assert.deepEqual(JSON.parse(body), { taskType: 'image.generate', payload: {
                    logicalModelId: model.logicalModelId, prompt: onTaskAccepted ? acceptedPrompt : submissionPrompt,
                    aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1,
                } });
                if (publishBeforeSubmission) {
                    assert.ok(observed.estimatesByAmount['2'] >= 1, 'old estimate must precede publish');
                    await publishBeforeSubmission();
                }
                observed.upstreamSubmissions++;
                const response = await fetch(`http://127.0.0.1:${next.port}/api/tasks`, { method: 'POST', body,
                    redirect: 'manual', signal: AbortSignal.timeout(60000), headers: { origin, host, cookie,
                        'x-forwarded-host': host, 'x-painttrack-local-capability': next.secret,
                        'idempotency-key': req.headers['idempotency-key'], 'content-type': 'application/json' } });
                const text = await response.text();
                const accepted = JSON.parse(text);
                observed.submitStatus = response.status;
                observed.acceptedTenths = accepted.credit?.tenths ?? null;
                observed.submitError = accepted.error?.code ?? null;
                if (onTaskAccepted && response.status === 201) {
                    acceptedTaskId = accepted.task.id;
                    taskCheck = onTaskAccepted(accepted, internalRequest, {
                        setAssetPath: assetPath => { successAssetPath = assetPath; },
                    }).then(() => ({}), error => ({ error }));
                }
                res.writeHead(response.status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }).end(text);
            })().catch(() => { if (!res.headersSent) res.writeHead(503).end(); });
            return;
        }
        if (req.method === 'GET' && req.url === '/__fixture/success-session' && successBrowserSession) {
            if (successPageOpened) { res.writeHead(409).end(); return; }
            successPageOpened = true;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(successfulSessionPage());
            return;
        }
        if (req.method !== 'GET' || !next || !req.url.startsWith('/') || req.url.startsWith('//')) {
            res.writeHead(405).end();
            return;
        }
        const url = new URL(req.url, origin);
        const isSuccessAssetPath = acceptedPrompt === successfulSessionPrompt && successAssetPath
            && url.pathname === successAssetPath;
        if (onTaskAccepted && !['/studio', '/account', '/api/auth/me', '/api/tasks', '/api/assets',
            '/api/account/credits', '/api/catalog/models', '/api/catalog/image-price-estimate',
            ...(acceptedTaskId ? [`/api/tasks/${acceptedTaskId}`] : []),
            ...(successAssetPath ? [successAssetPath] : [])].includes(url.pathname)
            && !isSuccessAssetPath && !url.pathname.startsWith('/_next/static/')) {
            res.writeHead(404).end();
            return;
        }
        if (publishBeforeSubmission && url.pathname === '/__fixture/submit-price') {
            if (submissionPageOpened) { res.writeHead(409).end(); return; }
            submissionPageOpened = true;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(submissionPage());
            return;
        }
        if (dualReader && url.pathname === '/__fixture/dual-price') {
            const width = Number(url.searchParams.get('width'));
            if (![390, 1200].includes(width)) { res.writeHead(400).end(); return; }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(dualPricePage(width));
            return;
        }
        if (dualReader && (url.pathname + url.search === catalogPath || url.pathname === '/api/catalog/image-price-estimate')) {
            const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }).end(JSON.stringify(body));
            void (async () => {
                if (url.pathname + url.search === catalogPath) {
                    const cards = [];
                    for (const [index, { identity, label, tenths, version }] of dualCards.entries()) {
                        const pricing = await dualReader.summarizeImagePrice({ modelId: identity.logicalModelId, taskType: identity.operation });
                        assert.equal(pricing.unitCreditTenths, tenths);
                        assert.equal(pricing.pricingVersion, version);
                        cards.push({ logicalModelId: identity.logicalModelId, displayName: label,
                            providerDisplayName: 'Synthetic', mediaType: 'image', operations: [identity.operation],
                            studioModeIds: ['t2i'], qualityTiers: ['1k'], catalogVersion: 2, availability: 'available', sortOrder: index, pricing });
                    }
                    json(200, { catalogVersion: 'isolated-dual-price-fixture', models: cards });
                    return;
                }
                const params = url.searchParams;
                const card = dualCards.find(({ identity }) => identity.logicalModelId === params.get('modelId'));
                const fixed = { taskType: 'image.generate', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: '1' };
                if (!card || params.size !== 6 || params.getAll('modelId').length !== 1
                    || Object.entries(fixed).some(([key, value]) => params.getAll(key).length !== 1 || params.get(key) !== value)) {
                    json(400, { error: { code: 'INVALID_PRICE_PARAMETERS' } });
                    return;
                }
                await delay(650);
                const estimate = await dualReader.estimateImagePrice({ modelId: card.identity.logicalModelId, taskType: fixed.taskType,
                    parameters: { aspectRatio: fixed.aspectRatio, qualityTier: fixed.qualityTier, size: fixed.size, outputCount: 1 } });
                assert.equal(estimate.estimatedCreditTenths, card.tenths);
                assert.equal(estimate.pricingVersion, card.version);
                observed.estimates++;
                observed.modelEstimateCounts[card.label]++;
                json(200, { estimate });
            })().catch(() => { if (!res.headersSent) json(503, { error: { code: 'PRICING_UNAVAILABLE' } }); });
            return;
        }
        if (productionDist) {
            const pages = ['/studio/image', '/studio/video', '/studio/assets', '/account', '/admin'];
            const apis = ['/api/auth/me', '/api/tasks', '/api/assets', '/api/account/credits', '/api/catalog/models', '/api/admin/summary'];
            if (!pages.includes(url.pathname) && !apis.includes(url.pathname) && !url.pathname.startsWith('/_next/static/')) {
                res.writeHead(404).end();
                return;
            }
        }
        if (url.pathname === '/__fixture/recast-responsive') {
            const script = `const frame = document.querySelector('iframe');
                const report = text => { document.title = text; document.querySelector('output').textContent = text; };
                const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
                const doc = () => frame.contentDocument;
                const button = label => [...doc().querySelectorAll('button')].find(node => label.test(node.textContent.trim()));
                const library = () => button(/^(素材库|Library)$/);
                const action = () => button(/^(开始换体|Swap Body)$/);
                function hit(node) {
                    const r = node.getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && node.contains(doc().elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                }
                function fits(node) {
                    const r = node.getBoundingClientRect();
                    return r.x >= -1 && r.right <= frame.contentWindow.innerWidth + 1;
                }
                async function run() {
                    for (let i = 0; i < 160 && !library(); i++) await pause(250);
                    const empty = doc().querySelector('[data-studio-empty-state]');
                    if (!empty || !library() || !action()) throw Error('Recast controls unavailable');
                    const scroller = empty.parentElement;
                    scroller.scrollTop = scroller.scrollHeight;
                    await pause(120);
                    const scroll = Math.round(scroller.scrollTop);
                    const view = frame.contentWindow;
                    const shortViewport = Math.abs(view.innerWidth - 640) <= 1 && Math.abs(view.innerHeight - 360) <= 1;
                    const shortHit = shortViewport && hit(library()) && hit(action());
                    if (scroll <= 0 || !shortHit) throw Error('640x360 scroll=' + scroll + ' controls reachable=' + shortHit);
                    library().click();
                    await pause(120);
                    const menu = library().nextElementSibling;
                    const tabs = [...(menu?.querySelectorAll('button') || [])].slice(0, 3);
                    if (tabs.length !== 3 || !hit(tabs[1])) throw Error('640x360 library opened but image tab is clipped');
                    tabs[1].click();
                    await pause(100);
                    if (!tabs[1].className.includes('border-b')) throw Error('640x360 image tab did not activate');
                    library().click();
                    let steps = 0;
                    const failures = [];
                    for (const [start, end, step] of [[640, 280, -8], [280, 1200, 8], [1200, 640, -8]]) {
                        for (let width = start; step > 0 ? width <= end : width >= end; width += step) {
                            frame.style.width = width + 'px';
                            await pause(30);
                            const view = frame.contentWindow;
                            const frameWidth = Math.round(frame.getBoundingClientRect().width);
                            const layoutWidth = doc().documentElement.clientWidth;
                            const exactWidth = Math.abs(view.innerWidth - width) <= 1 && Math.abs(layoutWidth - width) <= 1;
                            const issues = [
                                (frameWidth !== width || !exactWidth) && ('viewport=' + frameWidth + '/' + layoutWidth + '/' + view.innerWidth),
                                scroller.scrollWidth > scroller.clientWidth + 1 && 'scrollWidth',
                                !fits(empty) && 'empty', !fits(library()) && 'library-x', !fits(action()) && 'action-x',
                                !hit(library()) && 'library-hit', !hit(action()) && 'action-hit',
                            ].filter(Boolean);
                            if (issues.length) failures.push(width + ':' + issues.join('+'));
                            steps++;
                        }
                    }
                    if (failures.length) throw Error('640x360 library OK | resize failures=' + failures.join(',') + ' of ' + steps);
                    report('PASS 640x360 | scroll=' + scroll + 'px | library image tab activated | ' + steps + ' resize samples, 280–1200px');
                }
                run().catch(error => report('FAIL ' + error.message));`;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                `<!doctype html><title>Recast responsive loading</title><output></output><iframe title="Recast Studio" src="/studio/body-swap?fixture=viewport" style="display:block;width:640px;height:360px;border:0"></iframe><script>${script}</script>`);
            return;
        }
        if (url.pathname === '/__fixture/layout') {
            const studios = ['cinema', 'clipping', 'lipsync', 'marketing', 'body-swap', 'vibe-motion'];
            const studio = url.searchParams.get('studio');
            const width = Number(url.searchParams.get('width'));
            const height = Number(url.searchParams.get('height'));
            if (!studios.includes(studio) || !Number.isInteger(width) || width < 280 || width > 1600
                || !Number.isInteger(height) || height < 300 || height > 1000) {
                res.writeHead(400).end();
                return;
            }
            const script = `const frame = document.querySelector('iframe');
                const timer = setInterval(() => {
                    const doc = frame.contentDocument;
                    const empty = doc?.querySelector('[data-studio-empty-state]');
                    if (!empty) return;
                    const panel = empty.parentElement;
                    const box = panel.getBoundingClientRect();
                    const parts = [...empty.querySelectorAll('img, h1, p')];
                    const loaded = parts.filter(part => part.tagName === 'IMG' && part.naturalWidth > 0).length;
                    const fits = panel.scrollWidth <= panel.clientWidth + 1 && parts.every(part => {
                        const rect = part.getBoundingClientRect();
                        return rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.height > 0;
                    });
                    document.title = '${studio} ' + frame.contentWindow.innerWidth + 'x' + frame.contentWindow.innerHeight
                        + ' ' + (fits ? 'fits' : 'overflow') + ' images=' + loaded + '/4'
                        + ' scroll=' + panel.scrollHeight + '/' + panel.clientHeight;
                }, 250);
                addEventListener('pagehide', () => clearInterval(timer), { once: true });`;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                `<!doctype html><title>PaintTrack layout loading</title><iframe title="PaintTrack ${studio}" src="/studio/${studio}?fixture=viewport" style="display:block;width:${width}px;height:${height}px;border:0"></iframe><script>${script}</script>`);
            return;
        }
        if (url.pathname === '/__fixture/desktop-menus') {
            // Measure real Next layout at intrinsic size, independently of the outer browser pane.
            const script = `const frame = document.querySelector('iframe');
                const run = document.querySelector('button');
                const result = document.querySelector('output');
                const rect = element => element.getBoundingClientRect();
                const unchanged = (a, b) => ['left', 'top', 'width', 'height'].every(k => Math.abs(a[k] - b[k]) <= 1);
                const within = (outer, inner) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1;
                // Timers still advance when the desktop view is clipped or not actively painting.
                const settle = () => new Promise(resolve => setTimeout(resolve, 80));
                const check = async () => {
                    const doc = frame.contentDocument;
                    const view = frame.contentWindow;
                    const model = [...doc.querySelectorAll('button[aria-expanded="false"]')]
                        .find(button => button.textContent.trim() === 'Local Mock Image (Mock)');
                    const controls = model?.parentElement.parentElement;
                    const ratio = [...(controls?.querySelectorAll('button[aria-expanded="false"]') ?? [])]
                        .find(button => button !== model && button.textContent.trim() === '1:1');
                    const footer = controls?.parentElement;
                    const action = footer?.querySelector('button[aria-describedby]');
                    const estimate = doc.getElementById(action?.getAttribute('aria-describedby'));
                    if (!model || !ratio || ratio.textContent.trim() !== '1:1' || !action || !estimate?.textContent.includes('0.2')) {
                        throw new Error('Studio controls or estimate not ready');
                    }
                    const panel = footer.parentElement;
                    const initial = [rect(panel), rect(estimate), rect(action)];
                    const width = view.innerWidth;
                    const height = view.innerHeight;
                    const viewport = {left: 0, right: width};
                    const inspect = async (label, trigger) => {
                        trigger.click();
                        try {
                            await settle();
                            const menu = trigger.nextElementSibling;
                            if (trigger.getAttribute('aria-expanded') !== 'true' || !menu) throw new Error(label + ' did not open');
                            const box = rect(menu);
                            const gap = rect(trigger).top - box.bottom;
                            const hit = menu.contains(doc.elementFromPoint(box.left + box.width / 2, box.top + Math.min(20, box.height / 2)));
                            const stable = [panel, estimate, action].every((node, i) => unchanged(rect(node), initial[i]));
                            const fits = within(viewport, box) && within(initial[0], box) && box.top >= 0;
                            const passed = Math.abs(gap - 12) <= 1 && box.height > 0 && hit && fits && stable;
                            return { passed, detail: label + ' gap=' + gap.toFixed(1) + 'px, x=' + Math.round(box.left)
                                + '..' + Math.round(box.right) + ', fits=' + fits + ', visible=' + hit + ', stable=' + stable };
                        } finally {
                            if (trigger.getAttribute('aria-expanded') === 'true') trigger.click();
                            await settle();
                        }
                    };
                    const modelResult = await inspect('model', model);
                    const ratioResult = await inspect('ratio', ratio);
                    const summary = (width === 1200 && height === 740 && modelResult.passed && ratioResult.passed ? 'PASS ' : 'FAIL ')
                        + width + 'x' + height + ' | panel=' + Math.round(initial[0].left) + '..' + Math.round(initial[0].right)
                        + ' | ' + modelResult.detail + ' | ' + ratioResult.detail;
                    document.title = summary;
                    result.textContent = summary;
                };
                const measure = async () => {
                    run.disabled = true;
                    try { await check(); }
                    catch (error) { document.title = result.textContent = 'FAIL ' + error.message; }
                    finally { run.disabled = false; }
                };
                run.addEventListener('click', measure);
                let attempts = 0;
                const ready = setInterval(() => {
                    const doc = frame.contentDocument;
                    const estimate = doc?.querySelector('[role="status"][id]');
                    if (!estimate?.textContent.includes('0.2') && ++attempts < 120) return;
                    clearInterval(ready);
                    void measure();
                }, 250);
                addEventListener('pagehide', () => clearInterval(ready), { once: true });`;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                `<!doctype html><meta charset="utf-8"><title>Desktop menu acceptance</title><button type="button">Measure Studio menus</button> <output></output><iframe title="Unscaled Studio desktop" src="/studio?fixture=viewport" style="display:block;width:1200px;height:740px;border:0"></iframe><script>${script}</script>`);
            return;
        }
        if (url.pathname === '/__fixture/narrow' || url.pathname === '/__fixture/desktop') {
            const desktop = url.pathname.endsWith('/desktop');
            const width = desktop ? 1200 : 390;
            const scale = desktop ? 'transform:scale(.48);transform-origin:top left;' : 'max-width:100%;margin:auto;';
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                `<!doctype html><title>PaintTrack ${width}px</title><iframe title="PaintTrack ${width}px" src="/studio?fixture=viewport" style="display:block;width:${width}px;height:740px;border:0;${scale}"></iframe>`);
            return;
        }
        if (url.pathname === '/api/catalog/image-price-estimate') {
            observed.estimates++;
            if (url.searchParams.get('aspectRatio') === '16:9' && !failOnce) {
                failOnce = true;
                observed.injectedFailures++;
                res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
                    .end(JSON.stringify({ error: { code: 'PRICING_UNAVAILABLE' } }));
                return;
            }
        }
        const headers = { ...req.headers, host, cookie, 'x-forwarded-host': host, 'x-painttrack-local-capability': next.secret };
        delete headers['x-forwarded-for'];
        if (publishBeforeSubmission || successBrowserSession) headers['accept-encoding'] = 'identity';
        const upstream = http.request({ hostname: '127.0.0.1', port: next.port, method: 'GET', path: req.url, headers }, response => {
            const output = { ...response.headers };
            delete output['set-cookie'];
            if (/^\/studio(?:\/(?:cinema|clipping|lipsync|marketing|body-swap|vibe-motion))?$/.test(url.pathname)
                && url.searchParams.get('fixture') === 'viewport') output['x-frame-options'] = 'SAMEORIGIN';
            if (successBrowserSession && acceptedTaskId && url.pathname === `/api/tasks/${acceptedTaskId}`
                && response.statusCode === 200) {
                const chunks = [];
                let responseReadFailed = false;
                const failResponseRead = () => {
                    if (responseReadFailed) return;
                    responseReadFailed = true;
                    upstreamErrors.add('SUCCESS_TASK_DETAIL_READ_FAILED');
                    if (!res.headersSent && !res.destroyed) res.writeHead(503).end();
                };
                response.on('data', chunk => chunks.push(chunk));
                response.on('error', failResponseRead);
                response.on('aborted', failResponseRead);
                response.on('end', () => {
                    if (responseReadFailed || res.destroyed) return;
                    const body = Buffer.concat(chunks);
                    try {
                        const task = JSON.parse(body).task;
                        if (task?.status === 'succeeded') {
                            const assetPath = task.result?.resultUrl;
                            if (typeof assetPath !== 'string' || !/^\/api\/assets\/[0-9a-f-]+\/content$/i.test(assetPath)) {
                                throw new Error('Unexpected successful task asset URL');
                            }
                            if (successAssetPath && successAssetPath !== assetPath) {
                                throw new Error('Successful task asset URL changed');
                            }
                            successAssetPath = assetPath;
                        }
                        res.writeHead(response.statusCode, output).end(body);
                    } catch {
                        upstreamErrors.add('INVALID_SUCCESS_TASK_DETAIL');
                        if (!res.headersSent && !res.destroyed) res.writeHead(502).end();
                    }
                });
                return;
            }
        if (publishBeforeSubmission && url.pathname === '/api/catalog/image-price-estimate' && response.statusCode === 200) {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('error', () => { if (!res.headersSent) res.writeHead(503).end(); });
            response.on('end', () => {
                const body = Buffer.concat(chunks);
                try {
                    const amount = JSON.parse(body).estimate?.estimatedCreditTenths;
                    if (amount === '2' || amount === '7') observed.estimatesByAmount[amount] = (observed.estimatesByAmount[amount] ?? 0) + 1;
                } catch { /* Preserve the upstream response; assertions require observed amounts. */ }
                res.writeHead(response.statusCode, output).end(body);
            });
            return;
        }
        if (productionDist && url.pathname.startsWith('/api/')) {
                (observed.responses ??= {})[url.pathname] = response.statusCode;
            }
            if (isSuccessAssetPath) {
                observed.assetContentStatus = response.statusCode;
                observed.assetContentBytes = 0;
                response.on('data', chunk => { observed.assetContentBytes += chunk.length; });
            }
            res.writeHead(response.statusCode, output);
            response.pipe(res);
        });
        upstream.on('error', error => {
            if (checkExternalHealth || onTaskAccepted) upstreamErrors.add(error.code || error.name);
            if (!res.headersSent) res.writeHead(503);
            res.end();
        });
        upstream.end();
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const origin = `http://127.0.0.1:${proxy.address().port}`;
    let timer;
    try {
        await withNext(runtimeUrl, true, async (_request, endpoint) => {
            internalRequest = _request;
            next = endpoint;
            if (onTaskAccepted) {
                // This round needs the live Studio error only. Warm the largest route first,
                // without also compiling the account page whose visual evidence is already captured.
                const studioProbe = await fetch(origin + '/studio', { signal: AbortSignal.timeout(60000) });
                await studioProbe.arrayBuffer();
                process.stdout.write(`${taskScenario} browser preflight /studio: ${studioProbe.status}; proxy errors: ${[...upstreamErrors].join(',') || 'none'}\n`);
                assert.equal(studioProbe.status, 200, '/studio');
                // Compile and check the authenticated detail handler without creating a task.
                const detailProbe = await _request(`/api/tasks/${randomUUID()}`, { cookie, originHeader: origin }).catch(error => {
                    process.stderr.write(`${taskScenario} browser preflight task detail transport: ${error.cause?.code || error.name}\n`);
                    throw error;
                });
                const detailBody = await detailProbe.json();
                const detailCode = /^[A-Z_]{1,64}$/.test(detailBody?.error?.code ?? '') ? detailBody.error.code : 'none';
                process.stdout.write(`${taskScenario} browser preflight task detail: ${detailProbe.status} ${detailCode}\n`);
                assert.equal(detailProbe.status, 404, 'missing task detail preflight');
                assert.equal(detailCode, 'TASK_NOT_FOUND');
                for (const route of ['/api/auth/me', catalogPath, estimatePath]) {
                    const response = await fetch(origin + route, { signal: AbortSignal.timeout(60000) });
                    await response.arrayBuffer();
                    process.stdout.write(`${taskScenario} browser preflight ${route}: ${response.status}; proxy errors: ${[...upstreamErrors].join(',') || 'none'}\n`);
                    assert.equal(response.status, 200, route);
                }
            }
            const probe = async () => {
                const statuses = {};
                for (const route of ['/studio', '/studio/assets', '/api/auth/me']) {
                    const response = await fetch(origin + route, { redirect: 'manual', signal: AbortSignal.timeout(120000) });
                    await response.arrayBuffer();
                    statuses[route] = response.status;
                }
                return statuses;
            };
            const verifyHealth = async phase => {
                const statuses = await probe();
                observed[phase] = statuses;
                process.stdout.write(`Studio fixture ${phase}: ${JSON.stringify({ statuses, upstreamErrors: [...upstreamErrors] })}\n`);
                assert.ok(Object.values(statuses).every(status => status === 200), `Studio ${phase}; upstream errors: ${[...upstreamErrors].join(',') || 'none'}`);
            };
            if (checkExternalHealth) await verifyHealth('readyHealth');
            if (preflightOnly) {
                assert.equal(observed.submitRequests, 0);
                observed.preflightOnly = true;
                return;
            }
            submissionReady = !manualAuthorizationRequired;
            process.stdout.write(`Studio browser fixture ready: ${origin}${successBrowserSession ? '/__fixture/success-session' : ''}\n`);
            await Promise.race([done, new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Studio browser observation timed out')), 600000);
            })]);
            if (onTaskAccepted) {
                assert.equal(observed.submitRequests, 1);
                assert.equal(observed.upstreamSubmissions, 1);
                assert.equal(observed.submitStatus, 201, observed.submitError);
                const result = await taskCheck;
                if (result.error) throw result.error;
                if (successBrowserSession) {
                    assert.equal(observed.browserObservationFailed, undefined, 'browser result observation failed');
                    assert.equal(observed.continuousSessionImageLoaded, true, 'result image must load in the unchanged Studio session');
                }
            }
            if (checkExternalHealth) await verifyHealth('finishHealth');
        }, origin, productionDist, environmentOverrides);
        return observed;
    } finally {
        clearTimeout(timer);
        proxy.closeAllConnections();
        await new Promise(resolve => proxy.close(resolve));
    }
}

async function checkFailedRelease({ admin, adminUrl, workerPool, runtimeUrl, user, record, browser }) {
    const { createMockProvider } = require('../../lib/server/providers/mockProvider');
    const { createWorker } = require('../../lib/server/worker');
    const { createTaskProcessor } = require('../../lib/server/worker/taskExecutor');
    const { createSnapshotProviderSelector } = require('../../lib/server/worker/snapshotProviderSelector');
    const { startSettlementHost } = require('../../lib/server/tasks/settlementHost');
    const balances = async () => (await admin.query(`SELECT available_tenths::text AS available, reserved_tenths::text AS reserved
        FROM public.credit_accounts WHERE user_id=$1`, [user.id])).rows[0];
    const assetCount = async () => (await admin.query('SELECT count(*) FROM public.assets')).rows[0].count;
    const before = await balances();
    const assets = await assetCount();
    const verify = async (body, request) => {
        assert.equal(body.credit.tenths, '2');
        const taskId = body.task.id;
        const events = async () => (await admin.query(`SELECT kind, credit_tenths::text AS amount
            FROM public.credit_ledger_events WHERE task_id=$1 ORDER BY kind`, [taskId])).rows;
        const reservation = { kind: 'reserve', amount: '2' };
        assert.deepEqual(await balances(), { available: '18', reserved: '2' });
        assert.deepEqual(await events(), [reservation]);
        const workerId = 'fixture-failed-release';
        const mock = createMockProvider();
        let calls = 0;
        const provider = { ...mock, submit(input, options) {
            assert.equal(input.taskId, taskId);
            calls += 1;
            return mock.submit({ ...input, input: { ...input.input, mock: { error: 'INVALID_REQUEST', retryable: false } } }, options);
        } };
        const processTask = createTaskProcessor({ pool: workerPool, workerId, provider,
            providerSelector: createSnapshotProviderSelector({ provider }), requireTrustedRoute: true });
        const worker = createWorker({ pool: workerPool, workerId, onlyTaskId: taskId, mockOnly: true, processTask });
        await worker.runOnce();
        assert.equal(calls, 1);
        assert.deepEqual(await balances(), { available: '18', reserved: '2' });
        assert.deepEqual(await events(), [reservation]);
        const host = await startSettlementHost({ env: { LEDGER_DATABASE_URL: adminUrl, DATABASE_URL: runtimeUrl } });
        try {
            const expected = [{ kind: 'release', amount: '2' }, reservation];
            const settlements = async () => (await admin.query(`SELECT kind, credit_tenths::text AS amount
                FROM public.credit_settlements WHERE task_id=$1`, [taskId])).rows;
            assert.deepEqual(await events(), expected);
            assert.deepEqual(await settlements(), [expected[0]]);
            assert.deepEqual(await balances(), before);
            const repeat = await host.runOnce();
            assert.equal(repeat.examined, 0);
            assert.deepEqual(await events(), expected);
            assert.deepEqual(await settlements(), [expected[0]]);
            assert.deepEqual(await balances(), before);
            assert.equal(await assetCount(), assets);
            const detail = await request(`/api/tasks/${taskId}`, { cookie: user.cookie });
            assert.equal(detail.status, 200);
            assert.equal((await detail.json()).task.status, 'failed');
            record('Web Mock failure: HTTP 201 → failed → release once', 'passed', {
                taskId, submitted: 201, terminal: 'failed', before, frozen: { available: '18', reserved: '2' },
                after: await balances(), events: expected, mockCalls: calls, assetDelta: 0, repeatExamined: repeat.examined,
            });
        } finally {
            await host.stop();
        }
    };
    if (browser) {
        const observed = await observeStudio(runtimeUrl, user.cookie, null, null, null, verify);
        record(observed.preflightOnly ? 'Web Mock failure: browser preflight without submission'
            : 'Web Mock failure: browser submission forwarded once', 'passed', observed);
        return;
    }
    await withNext(runtimeUrl, false, async request => {
        const res = await request('/api/tasks', { cookie: user.cookie, submission: { key: randomUUID(), body: {
            taskType: 'image.generate', payload: { logicalModelId: model.logicalModelId, prompt: failedReleasePrompt,
                aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 },
        } } });
        const body = await res.json();
        assert.equal(res.status, 201, body.error?.code);
        await verify(body, request);
    });
}

async function checkSuccessfulSession({ admin, adminUrl, workerPool, runtimeUrl, storageRoot, user, record, browser }) {
    const { createMockProvider } = require('../../lib/server/providers/mockProvider');
    const { createWorker } = require('../../lib/server/worker');
    const { createTaskProcessor } = require('../../lib/server/worker/taskExecutor');
    const { createSnapshotProviderSelector } = require('../../lib/server/worker/snapshotProviderSelector');
    const { createFileObjectStore } = require('../../lib/server/storage/fileObjectStore');
    const { startSettlementHost } = require('../../lib/server/tasks/settlementHost');
    const balances = async () => (await admin.query(`SELECT available_tenths::text AS available, reserved_tenths::text AS reserved
        FROM public.credit_accounts WHERE user_id=$1`, [user.id])).rows[0];
    const assetsBefore = Number((await admin.query('SELECT count(*) FROM public.assets')).rows[0].count);
    const before = await balances();
    assert.deepEqual(before, { available: '20', reserved: '0' });
    const verify = async (body, request, { setAssetPath }) => {
        assert.equal(body.credit.tenths, '2');
        const taskId = body.task.id;
        const workerId = 'fixture-success-session';
        let calls = 0;
        const mock = createMockProvider();
        const provider = { ...mock, async submit(input, options) {
            assert.equal(input.taskId, taskId);
            calls += 1;
            return mock.submit(input, options);
        } };
        const objectStore = createFileObjectStore({ rootDirectory: storageRoot });
        const processTask = createTaskProcessor({ pool: workerPool, provider, workerId, objectStore,
            providerSelector: createSnapshotProviderSelector({ provider }), requireTrustedRoute: true });
        const worker = createWorker({ pool: workerPool, workerId, onlyTaskId: taskId, mockOnly: true, processTask });
        assert.deepEqual(await balances(), { available: '18', reserved: '2' });
        const outcome = await worker.runOnce();
        assert.equal(outcome.status, 'succeeded');
        assert.equal(outcome.taskId, taskId);
        assert.equal(calls, 1);
        const detail = await request(`/api/tasks/${taskId}`, { cookie: user.cookie });
        assert.equal(detail.status, 200);
        const task = (await detail.json()).task;
        assert.equal(task.status, 'succeeded');
        assert.equal(task.result.archive, 'ready');
        assert.equal(task.result.mediaType, 'image');
        assert.match(task.result.resultUrl, /^\/api\/assets\/[0-9a-f-]+\/content$/i);
        setAssetPath(task.result.resultUrl);
        const asset = (await admin.query(`SELECT id,owner_id,media_type,mime_type,size_bytes,status,storage_key
            FROM public.assets WHERE id=$1`, [task.result.assetId])).rows[0];
        assert.ok(asset);
        assert.equal(asset.owner_id, user.id);
        assert.equal(asset.status, 'ready');
        assert.equal(asset.media_type, 'image');
        assert.ok(Number(asset.size_bytes) > 0);
        const content = await request(task.result.resultUrl, { cookie: user.cookie });
        assert.equal(content.status, 200);
        const contentBytes = Buffer.from(await content.arrayBuffer());
        assert.ok(contentBytes.length > 0);
        assert.equal(content.headers.get('content-type'), 'image/png');
        const settlementLogs = [];
        const settlementHost = await startSettlementHost({ env: { LEDGER_DATABASE_URL: adminUrl, DATABASE_URL: runtimeUrl },
            output: line => settlementLogs.push(line) });
        try {
            assert.ok(settlementLogs.some(line => line === 'LOCAL_SETTLEMENT_SWEEP examined=1 finalized=1 failed=0'));
            assert.deepEqual(await balances(), { available: '18', reserved: '0' });
            const events = (await admin.query(`SELECT kind,credit_tenths::text AS amount
                FROM public.credit_ledger_events WHERE task_id=$1 ORDER BY kind`, [taskId])).rows;
            assert.deepEqual(events, [{ kind: 'reserve', amount: '2' }, { kind: 'settle', amount: '2' }]);
            const settled = (await admin.query('SELECT kind,credit_tenths::text AS amount FROM public.credit_settlements WHERE task_id=$1', [taskId])).rows;
            assert.deepEqual(settled, [{ kind: 'settle', amount: '2' }]);
            const repeat = await settlementHost.runOnce();
            assert.equal(repeat.examined, 0);
            assert.equal(Number((await admin.query('SELECT count(*) FROM public.assets')).rows[0].count) - assetsBefore, 1);
            record('Studio 连续会话：201 → Mock succeeded → 归档图片即时读取并结算', 'passed', {
                taskId, submitted: 201, terminal: task.status, acceptedTenths: body.credit.tenths,
                mockCalls: calls, assetId: asset.id, assetStatus: asset.status, mimeType: asset.mime_type,
                assetBytes: contentBytes.length, ledgerEvents: events, balanceBefore: before,
                balanceAfter: await balances(), repeatExamined: repeat.examined,
            });
        } finally {
            await settlementHost.stop();
        }
    };
    const observed = await observeStudio(runtimeUrl, user.cookie, null, null, null, verify,
        successfulSessionPrompt, { PAINTTRACK_ASSET_STORAGE_ROOT: storageRoot });
    if (observed.preflightOnly) {
        record('Studio success browser preflight without submission', 'passed', observed);
        return;
    }
    assert.equal(observed.submitRequests, 1);
    assert.equal(observed.upstreamSubmissions, 1);
    assert.equal(observed.submitStatus, 201, observed.submitError);
    assert.equal(observed.acceptedTenths, '2');
    assert.equal(observed.assetContentStatus, 200);
    assert.ok(observed.assetContentBytes > 0);
    record('Studio success browser result image loaded without page refresh', 'passed', observed);
}

async function checkPrivateAssetContent({ admin, runtimeUrl, storageRoot, record }) {
    const counts = async () => (await admin.query(`SELECT
        (SELECT count(*) FROM public.generation_tasks) AS tasks,
        (SELECT count(*) FROM public.pricing_quotes) AS quotes,
        (SELECT count(*) FROM public.credit_reservations) AS reservations,
        (SELECT count(*) FROM public.credit_ledger_events) AS ledger,
        (SELECT count(*) FROM public.provider_calls) AS provider_calls,
        (SELECT count(*) FROM public.credit_accounts) AS credit_accounts,
        (SELECT count(*) FROM public.assets) AS assets`)).rows[0];
    const before = await counts();
    let owner;
    let other;
    let asset;
    const objectStore = createFileObjectStore({ rootDirectory: storageRoot });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
    try {
        owner = await seedSession(admin, 'user');
        other = await seedSession(admin, 'user');
        asset = await createAssetArchive({ pool: admin, objectStore }).archive({
            ownerId: owner.id, mediaType: 'image', mimeType: 'image/png', bytes,
            metadata: { acceptance: 'private-content-404' },
        });
        const during = await counts();
        for (const key of ['tasks', 'quotes', 'reservations', 'ledger', 'provider_calls', 'credit_accounts']) {
            assert.equal(during[key], before[key], `${key} must not change while preparing private asset`);
        }
        assert.equal(Number(during.assets) - Number(before.assets), 1);

        await withNext(runtimeUrl, false, async request => {
            const owned = await request(asset.resultUrl, { cookie: owner.cookie });
            assert.equal(owned.status, 200, 'asset owner must read private content through the Next route');
            assert.equal(owned.headers.get('content-type'), 'image/png');
            assert.equal(owned.headers.get('cache-control'), 'private, no-store');
            const received = Buffer.from(await owned.arrayBuffer());
            assert.deepEqual(received, bytes, 'owner must receive the exact archived image bytes');

            const hidden = await request(asset.resultUrl, { cookie: other.cookie });
            assert.equal(hidden.status, 404, 'another ordinary user must not read private content');
            assert.equal(hidden.headers.get('cache-control'), 'no-store');
            assert.equal((await hidden.json()).error.code, 'NOT_FOUND');

            record('正式 Next 资产内容路由：本人 200、另一普通用户 404', 'passed', {
                assetId: asset.assetId, ownerStatus: owned.status, otherUserStatus: hidden.status,
                mimeType: owned.headers.get('content-type'), bytes: received.length,
            });
        }, undefined, undefined, { PAINTTRACK_ASSET_STORAGE_ROOT: storageRoot });
    } finally {
        const userIds = [owner?.id, other?.id].filter(Boolean);
        if (asset) await objectStore.deleteObject({ key: asset.storageKey });
        if (userIds.length) {
            await admin.query('DELETE FROM public.assets WHERE owner_id=ANY($1::uuid[])', [userIds]);
            await admin.query('DELETE FROM public.auth_sessions WHERE user_id=ANY($1::uuid[])', [userIds]);
            await admin.query('DELETE FROM public.users WHERE id=ANY($1::uuid[])', [userIds]);
        }
    }
    const after = await counts();
    assert.deepEqual(after, before, 'private content acceptance must leave tasks, provider calls, assets and billing unchanged');
    record('私有图片内容验收不提交任务、不调用 Provider、不改账务且清理合成资产', 'passed', after);
}

async function checkImagePriceNext(admin, runtime, runtimeUrl, record, { browser = false, productionDist, failedRelease, successSession, privateAssetContent } = {}) {
    const { db, role } = (await runtime.query('SELECT current_database() AS db, current_user AS role')).rows[0];
    const url = new URL(runtimeUrl);
    assert.match(db, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    assert.match(role, /^pt_runtime_[a-z0-9]+_[a-f0-9]{6}$/);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, `/${db}`);
    assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db, db);
    const users = [];
    let granted = false;
    let chargedGranted = false;
    let submissionOwner = null;
    const revoke = async () => {
        await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${role}"`);
        granted = false;
    };
    const expectError = async (response, status, code, cache = 'private, no-store') => {
        assert.equal(response.status, status, code);
        assert.equal(response.headers.get('cache-control'), cache, code);
        assert.equal(response.headers.get('etag'), null, code);
        assert.equal((await response.json()).error.code, code);
    };
    const count = async () => (await admin.query(`SELECT
        (SELECT count(*) FROM public.generation_tasks) AS tasks, (SELECT count(*) FROM public.pricing_quotes) AS quotes,
        (SELECT count(*) FROM public.credit_reservations) AS reservations,
        (SELECT count(*) FROM public.credit_ledger_events) AS ledger`)).rows[0];
    const publish = async (pricingVersion, identity = model, unitPriceTenths = '2') => {
        const config = { modelId: identity.logicalModelId, modelVersion: 2, pricingVersion, enabled: true,
            templateType: 'image_unit_quantity', currencyUnit: 'credit_tenths', roundingMode: 'ceil_to_atom',
            precisionVersion: 'integer_rational_ms_v1', roundingModeVersion: 'ceil_to_atom_v1', maxOutputCount: 1, unitPriceTenths };
        const { configHash } = preparePricingVersion({ config, publishedAtUs: null, effectiveFromUs: '0', revokedAtUs: null, cancelledAtUs: null });
        return (await admin.query('SELECT id FROM public.pricing_publish_immediate($1,$2::jsonb,$3,$4::jsonb)',
            [identity.id, JSON.stringify(config), configHash, JSON.stringify({ reason: 'isolated Next fixture', cancelScheduledVersions: [] })])).rows[0].id;
    };
    try {
        if (privateAssetContent) {
            await checkPrivateAssetContent({ admin, runtimeUrl, storageRoot: privateAssetContent.storageRoot, record });
            return;
        }
        const user = await seedSession(admin, 'user');
        users.push(user.id);
        if (browser === 'production') {
            assert.match(productionDist ?? '', /^\.next_verify_[a-f0-9]{12}$/);
            const baseline = await count();
            const { responses } = await observeStudio(runtimeUrl, user.cookie, null, null, productionDist);
            assert.deepEqual(await count(), baseline);
            for (const route of ['/api/auth/me', '/api/tasks', '/api/assets', '/api/account/credits', '/api/catalog/models']) {
                assert.equal(responses?.[route], 200, route);
            }
            assert.equal(responses['/api/admin/summary'], 403);
            record('生产浏览器：普通会话读接口通过、后台拒绝且账务零增量', 'passed', { responses });
            return;
        }
        const administrator = await seedSession(admin, 'admin');
        users.push(administrator.id);
        const { cookie } = user;
        const baseline = await count();
        await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled,catalog_version)
            VALUES ($1,$2,'Next price fixture','image','["image.generate"]',true,2)`, [model.id, model.logicalModelId]);
        await publish('next-v1');
        if (failedRelease || successSession) {
            await grantChargedSubmissionPermissions(admin, role, ledgerOwnerRole(db));
            chargedGranted = true;
            submissionOwner = user.id;
            await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,20,0)', [user.id]);
            const sessionConfig = failedRelease || successSession;
            // 成功会话的零提交预检也会读取带价签的模型目录；即使禁止打开提交浏览器，
            // 仍需授予同一只读价格投影权限，否则目录接口会把 42501 映射成 CATALOG_UNAVAILABLE。
            if (sessionConfig.browser || successSession) {
                await grantImagePriceHeadReadPermission(admin, role);
                granted = true;
            }
            if (successSession) {
                await checkSuccessfulSession({ ...successSession, admin, runtimeUrl, user, record });
            } else {
                await checkFailedRelease({ ...failedRelease, admin, runtimeUrl, user, record });
            }
            return;
        }
        if (browser) {
            await grantImagePriceHeadReadPermission(admin, role);
            granted = true;
            let dualReader;
            if (browser === 'dual') {
                await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled,catalog_version)
                    VALUES ($1,$2,'Mock Image B','image','["image.generate"]',true,2)`, [secondModel.id, secondModel.logicalModelId]);
                await publish('next-dual-b', secondModel, '7');
                const synthetic = createLocalMockCatalog({ NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' });
                const base = await synthetic.getLogicalModel(model.logicalModelId);
                // Isolated read-only proxy only. Do not add this identity to the app's catalog or submission allowlist.
                const catalog = { async getLogicalModel(id) {
                    const card = dualCards.find(({ identity }) => identity.logicalModelId === id);
                    return card ? { ...base, ...card.identity, catalogVersion: 2 } : null;
                } };
                dualReader = createImagePriceHeadReader({ pool: runtime, catalog });
            }
            if (browser === 'submit') {
                await grantChargedSubmissionPermissions(admin, role, ledgerOwnerRole(db));
                chargedGranted = true;
                submissionOwner = user.id;
                await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,20,0)', [user.id]);
                const observed = await observeStudio(runtimeUrl, cookie, null, () => publish('next-b3-v2', model, '7'));
                record('Studio 单次提交 HTTP 与估价观测',
                    observed.submitRequests === 1 && observed.submitStatus === 201 && observed.acceptedTenths === '7' ? 'passed' : 'failed', observed);
                assert.equal(observed.submitRequests, 1);
                assert.equal(observed.upstreamSubmissions, 1);
                assert.equal(observed.submitStatus, 201);
                assert.equal(observed.acceptedTenths, '7');
                assert.ok(observed.estimatesByAmount['2'] && observed.estimatesByAmount['7']);
                const counts = await count();
                for (const key of Object.keys(baseline)) assert.equal(BigInt(counts[key]) - BigInt(baseline[key]), 1n, key);
                const saved = (await admin.query(`SELECT t.status AS "taskStatus", t.route_snapshot->>'adapterType' AS adapter,
                    q.credit_tenths::text AS quote_amount, p.pricing_version,
                    a.available_tenths::text AS available, a.reserved_tenths::text AS reserved,
                    e.credit_tenths::text AS reserve_amount
                    FROM public.generation_tasks t JOIN public.pricing_quotes q ON q.task_id=t.id
                    JOIN public.pricing_versions p ON p.id=q.pricing_version_id
                    JOIN public.credit_accounts a ON a.user_id=t.owner_id
                    JOIN public.credit_ledger_events e ON e.task_id=t.id AND e.kind='reserve'
                    WHERE t.owner_id=$1`, [user.id])).rows;
                assert.deepEqual(saved, [{ taskStatus: 'queued', adapter: 'mock', quote_amount: '7', pricing_version: 'next-b3-v2',
                    available: '13', reserved: '7', reserve_amount: '7' }]);
                record('Studio 真实 Next：一次 Mock 提交，任务报价及冻结均使用新价', 'passed', saved[0]);
                return;
            }
            const observed = await observeStudio(runtimeUrl, cookie, dualReader);
            assert.deepEqual(await count(), baseline);
            record('Studio 浏览器夹具：估价请求计数及账务零增量', 'passed', observed);
            return;
        }
        await withNext(runtimeUrl, false, async request => {
            await expectError(await request(estimatePath, { cookie }), 404, 'IMAGE_PRICE_READ_DISABLED');
            const res = await request(catalogPath, { cookie });
            assert.equal(res.status, 200);
            const [card] = (await res.json()).models;
            assert.equal(card.logicalModelId, model.logicalModelId);
            assert.equal(Object.hasOwn(card, 'pricing'), false);
        });
        record('真实 Next：内层回环守卫和默认关闭，收费 Mock 目录正常返回且无价格字段', 'passed');
        await withNext(runtimeUrl, true, async request => {
            assert.equal((await request(estimatePath)).status, 401);
            await expectError(await request(estimatePath, { cookie: administrator.cookie }), 403, 'MFA_REQUIRED');
            await expectError(await request(estimatePath, { cookie, originHeader: 'https://fixture.invalid' }), 403, 'ORIGIN_REJECTED');
            await expectError(await request(`${estimatePath}&outputCount=1`, { cookie }), 400, 'INVALID_PRICE_PARAMETERS');
            await expectError(await request(estimatePath, { cookie }), 503, 'PRICING_UNAVAILABLE');
            await expectError(await request(catalogPath, { cookie }), 503, 'CATALOG_UNAVAILABLE', 'no-store');
            await grantImagePriceHeadReadPermission(admin, role);
            granted = true;
            await assert.rejects(runtime.query('SELECT config FROM public.pricing_versions LIMIT 1'), { code: '42501' });
            const estimate = await request(estimatePath, { cookie, etag: '"fixture"' });
            assert.equal(estimate.status, 200);
            assert.equal(estimate.headers.get('cache-control'), 'private, no-store');
            assert.equal(estimate.headers.get('etag'), null);
            assert.deepEqual(await estimate.json(), { estimate: { modelId: model.logicalModelId, taskType: model.operation,
                modelVersion: 2, pricingVersion: 'next-v1', currencyUnit: 'credit_tenths', estimatedCreditTenths: '2' } });
            record('真实 Next：会话、MFA、同源和参数门禁；具名授权前拒绝，授权后精确估价且禁止缓存', 'passed');
            const first = await request(catalogPath, { cookie });
            assert.equal(first.status, 200);
            assert.equal(first.headers.get('cache-control'), 'private, no-cache');
            const firstTag = first.headers.get('etag');
            assert.ok(firstTag);
            const firstPricing = (await first.json()).models[0].pricing;
            assert.equal(firstPricing.pricingVersion, 'next-v1');
            assert.equal(firstPricing.unitCreditTenths, '2');
            const unchanged = await request(catalogPath, { cookie, etag: firstTag });
            assert.equal(unchanged.status, 304);
            assert.equal(await unchanged.text(), '');
            const latestId = await publish('next-v2');
            const changed = await request(catalogPath, { cookie, etag: firstTag });
            assert.equal(changed.status, 200);
            const changedTag = changed.headers.get('etag');
            assert.ok(changedTag && changedTag !== firstTag);
            assert.deepEqual((await changed.json()).models[0].pricing, { ...firstPricing, pricingVersion: 'next-v2' });
            await admin.query('UPDATE public.pricing_versions SET revoked_at_us=trunc(extract(epoch FROM clock_timestamp())*1000000) WHERE id=$1', [latestId]);
            const revoked = await request(catalogPath, { cookie, etag: changedTag });
            assert.equal(revoked.status, 200);
            const revokedTag = revoked.headers.get('etag');
            assert.ok(revokedTag && revokedTag !== changedTag);
            assert.deepEqual((await revoked.json()).models[0].pricing, { kind: 'unavailable' });
            await expectError(await request(estimatePath, { cookie }), 409, 'PRICING_UNAVAILABLE');
            await revoke();
            await expectError(await request(catalogPath, { cookie, etag: revokedTag }), 503, 'CATALOG_UNAVAILABLE', 'no-store');
            await expectError(await request(estimatePath, { cookie }), 503, 'PRICING_UNAVAILABLE');
            record('真实 Next：相同 ETag 返回 304，同额换版失效，撤销不回退，权限故障禁缓存且拒绝旧 ETag', 'passed');
        });
        assert.deepEqual(await count(), baseline);
        record('真实 Next：读取前后任务、持久报价、冻结和账本计数不变', 'passed', { next: require('next/package.json').version, database: db });
    } finally {
        if (granted) await revoke();
        if (chargedGranted) {
            await admin.query(`REVOKE INSERT(${ROUTE_SNAPSHOT_COLUMNS}) ON public.generation_tasks FROM "${role}"`);
            await admin.query(`REVOKE EXECUTE ON FUNCTION public.pricing_versions_for_submission(uuid),
                public.credit_charge_task_verified(uuid,uuid,uuid,jsonb,text,numeric,numeric,numeric) FROM "${role}"`);
        }
        if (users.length) {
            await admin.query('DELETE FROM public.auth_sessions WHERE user_id=ANY($1::uuid[])', [users]);
            await admin.query('DELETE FROM public.users WHERE id=ANY($1::uuid[]) AND id IS DISTINCT FROM $2::uuid', [users, submissionOwner]);
        }
        if (submissionOwner) {
            const tasks = (await admin.query(`UPDATE public.generation_tasks SET status='cancelled', completed_at=clock_timestamp()
                WHERE owner_id=$1 AND status='queued' RETURNING id`, [submissionOwner])).rows;
            const ownerPool = { async connect() { return { async query(sql, values) {
                const result = await admin.query(sql, values);
                if (sql.startsWith('BEGIN')) await admin.query(`SET LOCAL ROLE "${ledgerOwnerRole(db)}"`);
                return result;
            }, release() {} }; } };
            for (const { id } of tasks) await createCreditSettlementStore({ pool: ownerPool }).finalize({ ownerId: submissionOwner, taskId: id, outcome: 'release' });
            if (tasks.length) {
                const { available, reserved } = (await admin.query(`SELECT available_tenths::text AS available, reserved_tenths::text AS reserved
                    FROM public.credit_accounts WHERE user_id=$1`, [submissionOwner])).rows[0];
                assert.deepEqual({ available, reserved }, { available: '20', reserved: '0' });
                record('隔离收尾：未启动 Worker，测试任务取消并释放冻结', 'passed');
            }
        }
    }
}

async function viewRecoveredRelease(adminUrl, taskId) {
    const { Client } = require('pg');
    const url = new URL(adminUrl);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.port, '5433');
    const suffix = /^\/pt_acceptance_([a-z0-9]+_[a-f0-9]{6})$/.exec(url.pathname)?.[1];
    assert.ok(suffix, 'isolated acceptance database required');
    const admin = new Client({ connectionString: url.href });
    const token = randomBytes(32).toString('base64url');
    const tokenHash = tokenDigest(token);
    const role = `pt_view_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(24).toString('hex');
    let roleCreated = false;
    let sessionCreated = false;
    let proxy;
    let timer;
    await admin.connect();
    try {
        const readEvidence = async () => (await admin.query(`SELECT t.owner_id, t.status, a.available_tenths::text AS available,
            a.reserved_tenths::text AS reserved, (SELECT jsonb_agg(kind ORDER BY kind) FROM public.credit_ledger_events WHERE task_id=t.id) AS events,
            (SELECT count(*) FROM public.generation_tasks) AS tasks, (SELECT count(*) FROM public.credit_ledger_events) AS ledger,
            (SELECT count(*) FROM public.assets) AS assets
            FROM public.generation_tasks t JOIN public.credit_accounts a ON a.user_id=t.owner_id
            JOIN public.users u ON u.id=t.owner_id AND u.role='user' WHERE t.id=$1`, [taskId])).rows[0];
        const before = await readEvidence();
        assert.deepEqual({ ...before, owner_id: undefined }, { owner_id: undefined, status: 'failed', available: '20', reserved: '0',
            events: ['release', 'reserve'], tasks: '1', ledger: '2', assets: '0' });
        await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
        roleCreated = true;
        await admin.query(`GRANT "pt_runtime_${suffix}" TO "${role}"`);
        await admin.query(`ALTER ROLE "${role}" SET default_transaction_read_only = on`);
        await admin.query(`INSERT INTO public.auth_sessions(user_id,token_hash,created_at,expires_at,auth_level)
            VALUES ($1,$2,now(),now()+interval '10 minutes','password')`, [before.owner_id, tokenHash]);
        sessionCreated = true;
        url.username = role;
        url.password = password;
        let endpoint;
        let finish;
        const done = new Promise(resolve => { finish = resolve; });
        proxy = http.createServer((req, res) => {
            const host = `127.0.0.1:${proxy.address().port}`;
            if (req.headers.host !== host || req.headers.origin || ![undefined, 'none', 'same-origin'].includes(req.headers['sec-fetch-site'])) {
                res.writeHead(403).end(); return;
            }
            if (req.method === 'POST' && req.url === '/__fixture/finish' && req.headers['x-painttrack-acceptance-command'] === 'finish') {
                res.writeHead(204).end(finish); return;
            }
            const pathname = req.url?.split('?')[0];
            if (req.method !== 'GET' || !endpoint || (!['/account', '/api/auth/me', '/api/account/credits'].includes(pathname) && !pathname?.startsWith('/_next/static/'))) {
                res.writeHead(404).end(); return;
            }
            const headers = { host, cookie: `${COOKIE_NAME}=${token}`, 'x-forwarded-host': host,
                'x-painttrack-local-capability': endpoint.secret };
            const upstream = http.get({ hostname: '127.0.0.1', port: endpoint.port, path: req.url, headers }, response => {
                const output = { ...response.headers };
                delete output['set-cookie'];
                res.writeHead(response.statusCode, output);
                response.pipe(res);
            });
            upstream.on('error', () => { if (!res.headersSent) res.writeHead(503); res.end(); });
        });
        proxy.listen(0, '127.0.0.1');
        await once(proxy, 'listening');
        const origin = `http://127.0.0.1:${proxy.address().port}`;
        await withNext(url.href, false, async (_request, next) => {
            endpoint = next;
            for (const route of ['/account', '/api/account/credits?limit=20']) {
                const response = await fetch(origin + route, { signal: AbortSignal.timeout(60000) });
                await response.arrayBuffer();
                assert.equal(response.status, 200, route);
            }
            console.log(`Recovered release browser ready: ${origin}/account`);
            await Promise.race([done, new Promise(resolve => { timer = setTimeout(resolve, 480000); })]);
            assert.deepEqual(await readEvidence(), before);
            console.log('Recovered release evidence unchanged: 1 task, 2 ledger events, 0 assets, balances 20/0');
        }, origin);
    } finally {
        clearTimeout(timer);
        if (proxy?.listening) {
            proxy.closeAllConnections();
            await new Promise(resolve => proxy.close(resolve));
        }
        try {
            if (sessionCreated) await admin.query('DELETE FROM public.auth_sessions WHERE token_hash=$1', [tokenHash]);
        } finally {
            try { if (roleCreated) await admin.query(`DROP ROLE "${role}"`); }
            finally { await admin.end(); }
        }
    }
}

module.exports = { checkImagePriceNext, viewRecoveredRelease };
