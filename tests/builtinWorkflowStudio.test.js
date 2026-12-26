'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const createRenderer = require('react-reconciler');
const { ConcurrentRoot, DefaultEventPriority } = require('react-reconciler/constants');
const { createBuiltinImageBasicV1 } = require('../lib/server/tasks/workflowTemplateV1');

const root = path.resolve(__dirname, '..');
const templatePath = '/api/workflows/templates';
const modelPath = '/api/catalog/models?media=image';
const runPath = '/api/workflows/runs';
const runId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const taskId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const assetId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const { templateId, templateVersion, publicSchema } = createBuiltinImageBasicV1();
const template = { templateId, templateVersion, publicSchema, displayName: '目录中的模板' };
const published = { templates: [template] };
const model = (id, fields = {}) => ({ logicalModelId: id, displayName: `目录-${id}`, mediaType: 'image',
    operations: ['image.generate'], availability: 'available', ...fields });

// Bundle the actual package entry and taskClient. Only fetch and the DOM are replaced.
function compile(entry, options = {}) {
    return buildSync({ absWorkingDir: root, entryPoints: [entry], bundle: true, write: false, metafile: true,
        format: 'cjs', jsx: 'automatic', external: ['react', 'next/*', 'studio/*'], ...options });
}
const bundle = compile(require.resolve('studio/BuiltinWorkflowStudio'));
function load(output, globals = {}) {
    const mod = { exports: {} };
    vm.runInNewContext(output.outputFiles[0].text, { module: mod, exports: mod.exports, require, AbortController, crypto: webcrypto, ...globals });
    return mod.exports.default;
}

test('工作流宿主能渲染登录检查，按账号、活动标签挂载只读组件，不再引入旧编辑器', () => {
    const entry = 'components/StandaloneShell.js';
    const shell = compile(entry, { loader: { '.js': 'jsx' }, alias: { '@/lib/locales': path.join(root, 'lib/locales.js') } });
    const Shell = load(shell, { require(id) {
        if (id === 'next/navigation') return { useParams: () => ({ slug: ['workflows'] }) };
        if (id === 'next/dynamic') return () => () => null;
        return require(id);
    } });
    assert.match(renderToStaticMarkup(React.createElement(Shell)), /正在验证登录状态/);
    const source = readFileSync(path.join(root, entry), 'utf8');
    assert.match(source, /import\('studio\/BuiltinWorkflowStudio'\)/);
    assert.match(source, /activeTab === 'workflows' && \(\s*<BuiltinWorkflowStudio key=\{currentUser\.id\} locale=\{locale\} \/>/);
    assert.match(source, /setIsHeaderVisible\(activeTab !== 'design-agent'\)/);
    assert.doesNotMatch(source, /studio\/WorkflowStudio|urlWorkflowId|fromWorkflowBuilder/);
    assert.doesNotMatch(Object.keys(bundle.metafile.inputs).join('\n'), /WorkflowUI|\/WorkflowStudio\.jsx|workflow-builder|muapi|\/models\.js/);
});

test('模板客户端只保留展示字段，拒绝无效结构、重复版本和缺失的输入或选择契约', async () => {
    const { getWorkflowTemplates } = await import('../packages/studio/src/taskClient.js');
    const read = body => getWorkflowTemplates({ fetchImpl: async () => Response.json(body) });
    assert.deepEqual(await read({ templates: [{ ...template, definition: 'internal' }] }),
        [{ templateId, templateVersion, displayName: template.displayName }]);
    assert.deepEqual(await read({ templates: [] }), []);
    for (const body of [null, {}, { templates: [null] }, { templates: [template, template] },
        ...[{ templateId: '' }, { templateVersion: 0 }, { templateVersion: 1.5 }, { displayName: ' ' },
            { publicSchema: {} }, { publicSchema: { properties: { inputs: publicSchema.properties.inputs } } }]
            .map(fields => ({ templates: [{ ...template, ...fields }] }))]) {
        await assert.rejects(read(body), { code: 'INVALID_WORKFLOW_TEMPLATES' });
    }
});

// Use the locked React renderer for real effects, state, keyed remounts and unmount cleanup.
// This minimal host stores elements in memory rather than simulating a browser.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const never = () => false;
const context = {};
let priority = 0;
function remove(parent, child) { parent.children.splice(parent.children.indexOf(child), 1); }
function append(parent, child) { parent.children.push(child); }
const renderer = createRenderer({
    supportsMutation: true, isPrimaryRenderer: false,
    getRootHostContext: () => context, getChildHostContext: () => context, getPublicInstance: node => node,
    prepareForCommit: noop, resetAfterCommit: noop, finalizeInitialChildren: never, shouldSetTextContent: never,
    createInstance: (type, props) => ({ type, props, children: [] }), createTextInstance: text => ({ text }),
    appendInitialChild: append, appendChild: append, appendChildToContainer: append,
    removeChild: remove, removeChildFromContainer: remove, clearContainer: parent => { parent.children = []; },
    insertBefore(parent, child, before) { parent.children.splice(parent.children.indexOf(before), 0, child); },
    commitUpdate(node, type, oldProps, props) { node.props = props; },
    commitTextUpdate(node, oldText, text) { node.text = text; }, detachDeletedInstance: noop,
    setCurrentUpdatePriority: value => { priority = value; }, getCurrentUpdatePriority: () => priority,
    resolveUpdatePriority: () => priority || DefaultEventPriority, shouldAttemptEagerTransition: never,
    maySuspendCommit: never, maySuspendCommitOnUpdate: never, maySuspendCommitInSyncRender: never,
    trackSchedulerEvent: noop, resolveEventTimeStamp: () => -1, resolveEventType: () => null,
    noTimeout: -1, scheduleTimeout: setTimeout, cancelTimeout: clearTimeout,
});
function flatten(node) { return [node, ...(node.children ?? []).flatMap(flatten)]; }
function text(node) { return flatten(node).map(item => item.text ?? '').join(''); }

async function mount(t, strict = false) {
    const requests = [];
    const Studio = load(bundle, { fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })) });
    const host = { children: [] };
    const fail = error => { throw error; };
    const container = renderer.createContainer(host, ConcurrentRoot, null, strict, null, '', fail, fail, fail, noop);
    const render = key => React.act(async () => {
        renderer.updateContainer(key ? React.createElement(Studio, { key }) : null, container, null, null);
    });
    const nodes = type => flatten(host).filter(node => node.type === type);
    t.after(async () => {
        await render(null);
        for (const { url, options } of requests) {
            if (url.startsWith(runPath) && options.method === 'GET') {
                assert.equal(options.credentials, 'same-origin');
                assert.equal(options.cache, 'no-store');
                assert.equal(options.headers.Accept, 'application/json');
            } else if (url === runPath && options.method === 'POST') {
                assert.equal(options.credentials, 'same-origin');
                assert.equal(options.headers['Content-Type'], 'application/json');
                assert.match(options.headers['Idempotency-Key'], /^studio_/);
            } else {
                assert.ok([templatePath, modelPath].includes(url), url);
                assert.equal(options.method, 'GET');
                assert.equal(options.credentials, 'same-origin');
                assert.equal(options.cache, 'no-store');
                assert.equal(options.body, undefined);
            }
            assert.equal(options.signal.aborted, true);
        }
    });
    await render('account-a');
    return { requests, render, nodes, text: () => text(host),
        reply: (body, status = 200, request = requests.at(-1)) => React.act(async () => { request.resolve(Response.json(body, { status })); }),
        click: label => React.act(async () => { nodes('button').find(node => text(node) === label).props.onClick(); }),
    };
}

test('先模板后目录，只展示启用的文生图模型；切换不发请求，刷新目录保留草稿且可提交工作流', async t => {
    const ui = await mount(t);
    assert.deepEqual(ui.requests.map(r => r.url), [templatePath]);
    assert.match(ui.text(), /正在读取模板/);
    await ui.reply(published);
    assert.deepEqual(ui.requests.map(r => r.url), [templatePath, modelPath]);
    assert.match(ui.text(), /目录中的模板.*正在读取可用模型/);
    assert.equal(ui.nodes('select').length, 0);
    await ui.reply({ models: [model('disabled', { enabled: false }), model('unavailable', { availability: 'unavailable' }),
        model('edit', { operations: ['image.edit'] }), model('first'), model('second', { operations: ['image.edit', 'image.generate'] })] });
    assert.deepEqual(ui.nodes('option').map(text), ['目录-first', '目录-second']);
    const select = () => ui.nodes('select')[0].props;
    assert.equal(select().value, 'first');
    await React.act(async () => { select().onChange({ target: { value: 'second' } }); });
    assert.equal(select().value, 'second');
    assert.equal(ui.requests.length, 2);
    const run = ui.nodes('button').find(node => text(node) === '运行工作流');
    assert.equal(run.props.disabled, true);
    assert.match(ui.text(), /请先填写提示词/);
    assert.match(ui.text(), /默认设置.*画面比例.*1:1.*清晰度.*1k.*数量.*1 张/);
    assert.match(ui.nodes('ol')[0].props.className, /lg:grid-cols-\[1\.05fr_0\.8fr_1\.25fr\]/);
    assert.equal(typeof run.props.onClick, 'function');
    const prompt = ui.nodes('textarea')[0].props;
    await React.act(async () => { prompt.onChange({ target: { value: '一只蓝色的猫' } }); });
    const enabledRun = ui.nodes('button').find(node => text(node) === '运行工作流');
    assert.equal(enabledRun.props.disabled, false);
    await ui.click('刷新目录');
    assert.equal(ui.nodes('select').length, 1);
    assert.equal(ui.nodes('select')[0].props.value, 'second');
    assert.equal(ui.nodes('textarea')[0].props.value, '一只蓝色的猫');
    assert.equal(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled, true);
    assert.match(ui.text(), /正在刷新目录/);
    await ui.reply(published);
    await ui.reply({ models: [model('new'), model('second')] });
    assert.equal(select().value, 'second');
    assert.equal(ui.nodes('textarea')[0].props.value, '一只蓝色的猫');
    assert.equal(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled, false);
    assert.deepEqual(ui.requests.map(r => r.url), [templatePath, modelPath, templatePath, modelPath]);
});

test('刷新目录失败保留同一模板的草稿与模型选项，但暂停新的提交', async t => {
    const ui = await mount(t);
    await ui.reply(published);
    await ui.reply({ models: [model('kept')] });
    await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '保留这个草稿' } }); });
    await ui.click('刷新目录');
    assert.match(ui.text(), /正在刷新目录/);
    const refreshRequest = ui.requests.at(-1);
    await ui.reply({ error: { code: 'private-test-field' } }, 503, refreshRequest);
    assert.equal(ui.nodes('textarea')[0].props.value, '保留这个草稿');
    assert.equal(ui.nodes('select')[0].props.value, 'kept');
    assert.match(ui.text(), /工作流模板加载失败，请重试/);
    assert.equal(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled, true);
    assert.doesNotMatch(ui.text(), /private-test-field/);
    await ui.click('重试');
    await ui.reply(published);
    await ui.reply({ models: [model('kept')] });
    assert.equal(ui.nodes('textarea')[0].props.value, '保留这个草稿');
    assert.equal(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled, false);
});

test('目录刷新不会卸载正在轮询的 run，详情仍可完成并展示结果', async t => {
    const ui = await mount(t);
    await ui.reply(published);
    await ui.reply({ models: [model('run-model')] });
    await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '保留运行中的工作流' } }); });
    await ui.click('运行工作流');
    const post = ui.requests.at(-1);
    await ui.reply({
        task: { id: taskId, taskType: 'image.generate', status: 'queued' },
        workflow: { runId, templateId, templateVersion, outputAssetId: null },
    }, 201, post);
    const detailRequest = ui.requests.at(-1);
    assert.equal(detailRequest.url, `${runPath}/${runId}`);
    await ui.click('刷新目录');
    assert.match(ui.text(), /正在刷新目录/);
    assert.equal(detailRequest.options.signal.aborted, false);
    await ui.reply(published);
    await ui.reply({ models: [model('run-model')] });
    assert.equal(detailRequest.options.signal.aborted, false);
    assert.match(ui.text(), /任务排队中/);
    await ui.reply({
        run: { id: runId, templateId, templateVersion, taskId, createdAt: '2026-12-23T00:00:00.000Z' },
        task: { id: taskId, taskType: 'image.generate', status: 'succeeded', errorCode: null },
        result: { status: 'available', assetId, contentUrl: `/api/assets/${assetId}/content` },
    }, 200, detailRequest);
    assert.equal(ui.nodes('img').length, 1);
    assert.equal(ui.nodes('img')[0].props.src, `/api/assets/${assetId}/content`);
    assert.match(ui.text(), /工作流已完成/);
});

test('空模板不查模型；没有可生成的模型时保留模板，不用旧目录或默认模型兜底', async t => {
    const ui = await mount(t);
    await ui.reply({ templates: [] });
    assert.match(ui.text(), /暂无已发布/);
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.nodes('article').length, 0);
    for (const models of [[], [model('edit', { operations: ['image.edit'] }), model('off', { enabled: false })]]) {
        await ui.click('刷新目录');
        await ui.reply(published);
        await ui.reply({ models });
        assert.match(ui.text(), /目录中的模板.*暂无可用的文生图模型/);
        assert.equal(ui.nodes('select').length, 0);
        assert.ok(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled);
    }
});

test('模板和目录故障分别提示，重试重新读模板，错误详情不下发到界面', async t => {
    const ui = await mount(t);
    await ui.reply({ error: { code: 'private-test-field' } }, 503);
    assert.match(ui.text(), /工作流模板加载失败/);
    assert.doesNotMatch(ui.text(), /暂无|private-test-field/);
    await ui.click('重试');
    await ui.reply(published);
    await ui.reply({ models: null });
    assert.match(ui.text(), /目录中的模板.*模型目录加载失败/);
    assert.doesNotMatch(ui.text(), /暂无/);
    await ui.click('重试');
    assert.equal(ui.requests.at(-1).url, templatePath);
    await ui.reply({ templates: [] });
    assert.match(ui.text(), /暂无已发布/);
    assert.match(ui.text(), /目录中的模板/);
    assert.equal(ui.nodes('article').length, 1);
    assert.ok(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled);
});

test('模板 401 与目录 403 清空页面数据，分别引导登录和提示权限', async t => {
    const ui = await mount(t);
    await ui.reply({}, 401);
    assert.equal(ui.nodes('a')[0].props.href, '/login');
    assert.equal(ui.requests.length, 1);
    await ui.render('account-b');
    await ui.reply(published);
    await ui.reply({}, 403);
    assert.match(ui.text(), /无权访问/);
    assert.doesNotMatch(ui.text(), /目录中的模板|暂无|登录已失效/);
    assert.equal(ui.nodes('select').length, 0);
});

test('StrictMode 重放、账号切换和卸载均中止旧请求，迟到响应不触发目录查询或覆盖新账号', async t => {
    const ui = await mount(t, true);
    const stale = ui.requests[0];
    assert.equal(stale.options.signal.aborted, true);
    await ui.reply(published, 200, stale);
    assert.ok(ui.requests.every(r => r.url === templatePath));
    await ui.reply(published);
    const oldModels = ui.requests.at(-1);
    assert.equal(oldModels.url, modelPath);
    await ui.render('account-b');
    assert.equal(oldModels.options.signal.aborted, true);
    await ui.reply({ templates: [] });
    await ui.reply({ models: [model('late')] }, 200, oldModels);
    assert.match(ui.text(), /暂无已发布/);
    assert.doesNotMatch(ui.text(), /目录-late/);
    await ui.render('account-c');
    const pending = ui.requests.length;
    await ui.render(null);
    await ui.reply(published);
    assert.equal(ui.requests.length, pending);
    assert.equal(ui.text(), '');
});

test('工作流提交只发送目录模型与固定 V1 DTO，读取服务端状态后展示私有图片结果', async t => {
    const ui = await mount(t);
    await ui.reply(published);
    await ui.reply({ models: [model('model-from-catalog')] });
    await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '一只蓝色的猫' } }); });
    await ui.click('运行工作流');
    const post = ui.requests.at(-1);
    assert.equal(post.url, runPath);
    assert.equal(post.options.method, 'POST');
    assert.equal(post.options.credentials, 'same-origin');
    assert.equal(post.options.headers['Content-Type'], 'application/json');
    assert.match(post.options.headers['Idempotency-Key'], /^studio_/);
    assert.deepEqual(JSON.parse(post.options.body), {
        templateId, templateVersion,
        inputs: { prompt: '一只蓝色的猫', aspectRatio: '1:1', qualityTier: '1k' },
        selection: { logicalModelId: 'model-from-catalog' },
    });
    assert.equal(ui.nodes('button').find(node => text(node) === '正在提交…').props.disabled, true);
    await ui.reply({
        task: { id: taskId, taskType: 'image.generate', status: 'queued' },
        workflow: { runId, templateId, templateVersion, outputAssetId: null },
        credit: { tenths: '1', quoteId: 'quote-1', reserved: true },
    }, 201, post);
    const get = ui.requests.at(-1);
    assert.equal(get.url, `${runPath}/${runId}`);
    assert.equal(get.options.method, 'GET');
    await ui.reply({
        run: { id: runId, templateId, templateVersion, taskId, createdAt: '2026-12-23T00:00:00.000Z' },
        task: { id: taskId, taskType: 'image.generate', status: 'succeeded', errorCode: null },
        result: { status: 'available', assetId, contentUrl: `/api/assets/${assetId}/content` },
    }, 200, get);
    assert.equal(ui.nodes('img').length, 1);
    assert.equal(ui.nodes('img')[0].props.src, `/api/assets/${assetId}/content`);
    assert.match(ui.text(), /工作流已完成/);
    assert.doesNotMatch(ui.text(), /provider\.example|quote-1/);
});

test('工作流失败、取消和资产不可用均展示服务端状态，不展示图片', async t => {
    const cases = [
        { taskStatus: 'failed', resultStatus: 'not_produced', message: '工作流执行失败' },
        { taskStatus: 'cancelled', resultStatus: 'not_produced', message: '工作流已取消' },
        { taskStatus: 'succeeded', resultStatus: 'unavailable', message: '结果图片当前不可用' },
    ];
    for (const scenario of cases) {
        const ui = await mount(t);
        await ui.reply(published);
        await ui.reply({ models: [model('model-from-catalog')] });
        await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '状态分支检查' } }); });
        await ui.click('运行工作流');
        const post = ui.requests.at(-1);
        await ui.reply({
            task: { id: taskId, taskType: 'image.generate', status: 'queued' },
            workflow: { runId, templateId, templateVersion, outputAssetId: null },
        }, 201, post);
        const get = ui.requests.at(-1);
        await ui.reply({
            run: { id: runId, templateId, templateVersion, taskId, createdAt: '2026-12-23T00:00:00.000Z' },
            task: { id: taskId, taskType: 'image.generate', status: scenario.taskStatus, errorCode: scenario.taskStatus === 'failed' ? 'TASK_FAILED' : null },
            result: { status: scenario.resultStatus, assetId: null, contentUrl: null },
        }, 200, get);
        assert.match(ui.text(), new RegExp(scenario.message));
        assert.equal(ui.nodes('img').length, 0);
    }
});

test('服务端明确关闭提交时保留可编辑草稿，不提供无效重试', async t => {
    for (const code of ['WORKFLOW_CHARGED_SUBMISSION_DISABLED', 'CHARGED_DB_CATALOG_DISABLED',
        'WORKFLOW_SPECIAL_HOST_UNSUPPORTED', 'LOCAL_MOCK_ROUTING_FORBIDDEN']) {
        const ui = await mount(t);
        await ui.reply(published);
        await ui.reply({ models: [model('model-from-catalog')] });
        await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '保留草稿' } }); });
        await ui.click('运行工作流');
        await ui.reply({ error: { code } }, 503);
        assert.match(ui.text(), /当前环境未开放工作流提交，未创建任务/);
        assert.doesNotMatch(ui.text(), /提交未能确认|用同一请求重试/);
        assert.equal(ui.text().includes(code), false);
        assert.equal(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled, true);
        assert.equal(ui.nodes('textarea')[0].props.value, '保留草稿');
        assert.equal(ui.nodes('textarea')[0].props.disabled, false);
        await ui.click('刷新目录');
        await ui.reply(published);
        await ui.reply({ models: [model('model-from-catalog')] });
        assert.equal(ui.nodes('button').find(node => text(node) === '运行工作流').props.disabled, true);
        assert.equal(ui.requests.filter(request => request.options.method === 'POST').length, 1);
    }
});

test('未知请求的重试被门禁拒绝时，不把先前请求宣告未创建或换幂等键', async t => {
    const ui = await mount(t);
    await ui.reply(published);
    await ui.reply({ models: [model('model-from-catalog')] });
    await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '安全核对' } }); });
    await ui.click('运行工作流');
    const first = ui.requests.at(-1);
    await ui.reply({ error: { code: 'WORKFLOW_RUN_UNAVAILABLE' } }, 503);
    await ui.click('用同一请求重试');
    await ui.reply({ error: { code: 'WORKFLOW_CHARGED_SUBMISSION_DISABLED' } }, 503);
    assert.match(ui.text(), /先前的请求仍未核实/);
    assert.doesNotMatch(ui.text(), /未创建任务/);
    assert.equal(ui.nodes('textarea')[0].props.disabled, true);
    assert.equal(ui.requests.filter(request => request.options.method === 'POST').length, 2);
    await ui.click('用同一请求重试');
    assert.equal(ui.requests.at(-1).options.headers['Idempotency-Key'], first.options.headers['Idempotency-Key']);
    assert.equal(ui.requests.at(-1).options.body, first.options.body);
});

test('失败后重试沿用原幂等键和请求内容；未知提交不自动重发', async t => {
    const ui = await mount(t);
    await ui.reply(published);
    await ui.reply({ models: [model('model-from-catalog')] });
    await React.act(async () => { ui.nodes('textarea')[0].props.onChange({ target: { value: '一次安全重试' } }); });
    await ui.click('运行工作流');
    const first = ui.requests.at(-1);
    await ui.reply({ error: { code: 'PROVIDER_SUBMISSION_UNKNOWN' } }, 503, first);
    assert.match(ui.text(), /不会自动重新提交/);
    assert.equal(ui.requests.filter(request => request.options.method === 'POST').length, 1);
    const firstKey = first.options.headers['Idempotency-Key'];
    const firstBody = first.options.body;
    await ui.click('用同一请求重试');
    const retry = ui.requests.at(-1);
    assert.equal(retry.options.method, 'POST');
    assert.equal(retry.options.headers['Idempotency-Key'], firstKey);
    assert.equal(retry.options.body, firstBody);
    assert.equal(ui.requests.filter(request => request.options.method === 'POST').length, 2);
});
