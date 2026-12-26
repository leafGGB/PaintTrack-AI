'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const adapter = require('../lib/adminModelsData');
const { readAdminModelsMock } = require('../lib/adminModelsMock');
const root = path.resolve(__dirname, '..');

function load(overrides = {}) {
  const source = fs.readFileSync(path.join(root, 'components/AdminModels.js'), 'utf8');
  const code = transformSync(source, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code;
  const loaded = { exports: {} };
  vm.runInNewContext('(function(require,module,exports){' + code + '\n})', { AbortController, URLSearchParams })((id) => {
    if (overrides[id]) return overrides[id];
    if (id === '@/lib/adminModelsData') return adapter;
    return require(id);
  }, loaded, loaded.exports);
  return loaded.exports;
}

function elements(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  return [...(predicate(tree) ? [tree] : []), ...React.Children.toArray(tree.props?.children).flatMap(child => elements(child, predicate))];
}

function buttonText(element) {
  return React.Children.toArray(element.props.children).map(child => typeof child === 'string' ? child : '').join('');
}

function apiModel(overrides = {}) {
  return {
    id: 'image.standard.v1',
    name: '标准图像模型',
    type: 'image',
    enabled: true,
    catalogVersion: 3,
    logicalModelPk: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    capabilities: ['image.generate'],
    capabilitiesState: 'known',
    parameterSchemaVersion: 2,
    capabilityTemplate: { key: 'image-default', version: 1 },
    bindings: [{
      providerInstanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      providerModelId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      routeRole: 'primary',
      routeOrder: 1,
      bindingVersion: 4,
      active: true,
    }],
    ...overrides,
  };
}

function apiData(overrides = {}) {
  return {
    source: 'api',
    mock: false,
    writesAvailable: false,
    models: [apiModel(), apiModel({
      id: 'video.motion.v2', name: '动态视频模型', type: 'video', enabled: false,
      logicalModelPk: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', capabilities: ['video.generate'],
      parameterSchemaVersion: null, capabilityTemplate: null, bindings: [],
    })],
    nextCursor: 'next-page-token',
    meta: { requestId: 'request-1', asOf: '2026-11-20T01:30:00.123Z', timeZone: 'UTC' },
    ...overrides,
  };
}

function readyState(data = apiData(), overrides = {}) {
  return {
    status: 'ready',
    data,
    filters: { search: '', type: 'all', enabled: 'all' },
    selectedId: null,
    query: { q: '', type: 'all', enabled: 'all', limit: 20 },
    cursors: [null],
    page: 0,
    ...overrides,
  };
}

function viewHarness(initialState, gateway = null) {
  const { AdminModelsView } = load({ react: React });
  let state = initialState;
  const setState = next => { state = typeof next === 'function' ? next(state) : next; };
  return {
    render() {
      const tree = AdminModelsView({ state, setState, gateway });
      return { tree, html: renderToStaticMarkup(tree) };
    },
    click(label, at = 0) {
      const match = elements(this.render().tree, element => element.type === 'button' && renderToStaticMarkup(element).includes(label))[at];
      assert.ok(match, label);
      assert.notEqual(match.props.disabled, true, label);
      match.props.onClick();
    },
    change(type, at, value) {
      const match = elements(this.render().tree, element => element.type === type)[at];
      assert.ok(match, `${type}[${at}]`);
      match.props.onChange({ target: { value } });
    },
    submit() {
      const form = elements(this.render().tree, element => element.type === 'form')[0];
      assert.ok(form);
      form.props.onSubmit({ preventDefault() {} });
    },
    get state() { return state; },
  };
}

function lifecycleHarness(gateway) {
  const slots = [];
  const effects = [];
  let index = 0;
  let writes = 0;
  let mounted = false;
  const hooks = {
    ...React,
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], next => {
        writes += 1;
        slots[slot] = typeof next === 'function' ? next(slots[slot]) : next;
      }];
    },
    useRef(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = { current: initial };
      return slots[slot];
    },
    useEffect(run, dependencies) {
      const slot = index++;
      const previous = slots[slot];
      const changed = !mounted || !previous || dependencies?.some((value, item) => !Object.is(value, previous[item]));
      slots[slot] = dependencies;
      if (changed) effects.push(run);
    },
  };
  const components = load({ react: hooks });
  const api = {
    render() {
      index = 0;
      const element = components.default({ gateway });
      const tree = element.type(element.props);
      return { tree, html: renderToStaticMarkup(tree) };
    },
    mount() {
      mounted = true;
      for (const run of effects.splice(0)) api.cleanup = run();
    },
    unmount() { api.cleanup?.(); },
    get state() { return slots[0]; },
    get writes() { return writes; },
  };
  return api;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

// 这些测试保留 Mock 适配器的纯函数契约，不把 Mock DTO 当作 API 页面数据。
test('独立 Mock 覆盖两类型、启停、档位/绑定/价格配置差异，每次读取重新复制', async () => {
  const initial = await adapter.loadAdminModels();
  assert.equal(initial.source, 'mock');
  assert.deepEqual(new Set(initial.models.map(row => row.type)), new Set(['image', 'video']));
  assert.ok(initial.models.some(row => row.enabled));
  assert.ok(initial.models.some(row => !row.enabled));
  assert.deepEqual(new Set(initial.models.map(row => row.pricingStatus)), new Set(['configured', 'draft', 'unconfigured']));
  const raw = readAdminModelsMock();
  raw.models[0].tiers.push('改动'); raw.models[0].capabilities.length = 0; raw.models[0].providerBindings.length = 0;
  assert.deepEqual(await adapter.loadAdminModels(), initial);
});

test('Mock 适配仅投影安全字段、来源必须明确，真实来源不再复用旧 Mock 读取路径', async () => {
  const raw = readAdminModelsMock();
  raw.models[0].secret = '不得传入组件';
  const data = await adapter.loadAdminModels({ read: async () => raw, source: 'mock' });
  assert.equal(data.source, 'mock');
  assert.equal(data.models[0].secret, undefined);
  assert.throws(() => adapter.adaptAdminModels(raw), /来源必须明确/);
  assert.throws(() => adapter.adaptAdminModels({ models: [...raw.models, raw.models[0]] }, 'mock'), /条目无效/);
  assert.throws(() => adapter.adaptAdminModels({ models: [{ ...raw.models[0], enabled: 'true' }] }, 'mock'), /条目无效/);
  assert.throws(() => adapter.addMockModel({ ...data, source: 'api' }, { id: 'demo-new-model', name: '新增演示模型', type: 'image', capabilities: ['text-to-image'] }), /仅允许/);
  assert.throws(() => adapter.setMockModelEnabled({ ...data, source: 'api' }, data.models[0].id, false), /仅允许/);
  const error = new Error('读取失败');
  await assert.rejects(adapter.loadAdminModels({ source: 'mock', read: async () => { throw error; } }), value => value === error);
});

test('名称/稳定 ID 大小写无关搜索、类型和启停组合过滤不修改原列表', async () => {
  const { models } = await adapter.loadAdminModels();
  assert.equal(adapter.filterAdminModels(models, { search: ' 标准 ' })[0].id, 'demo-image-standard');
  assert.equal(adapter.filterAdminModels(models, { search: 'DEMO-VIDEO-MOTION' })[0].type, 'video');
  assert.equal(adapter.filterAdminModels(models, { type: 'image' }).length, 2);
  assert.equal(adapter.filterAdminModels(models, { enabled: 'false' }).length, 2);
  assert.deepEqual(adapter.filterAdminModels(models, { search: '演示', type: 'video', enabled: 'true' }).map(row => row.id), ['demo-video-motion']);
  assert.equal(adapter.filterAdminModels(models, { type: 'image', search: 'video' }).length, 0);
  assert.equal(models.length, 4);
});

test('添加校验稳定 ID、非空名称、合法类型、至少一项且同类型能力', () => {
  const draft = { id: 'demo-new-model', name: '新增演示模型', type: 'image', capabilities: ['text-to-image'] };
  for (const id of ['', 'a', 'UpperCase', '-bad', '含中文', 'a/b', 'a b', 'a'.repeat(129)]) assert.ok(adapter.validateModelDraft({ ...draft, id }).errors.id, id);
  for (const id of ['a0', '9demo._-v1', 'a'.repeat(128)]) assert.equal(adapter.validateModelDraft({ ...draft, id }).errors.id, undefined);
  for (const name of ['', '  ', 'a'.repeat(81)]) assert.ok(adapter.validateModelDraft({ ...draft, name }).errors.name);
  for (const type of ['', 'audio', 'toString', '__proto__']) assert.ok(adapter.validateModelDraft({ ...draft, type }).errors.type);
  for (const capabilities of [[], null, ['text-to-video'], ['invalid']]) assert.ok(adapter.validateModelDraft({ ...draft, capabilities }).errors.capabilities);
  assert.deepEqual(adapter.validateModelDraft({ ...draft, type: 'video', capabilities: ['image-to-video'] }).errors, {});
  assert.deepEqual(adapter.validateModelDraft({ ...draft, id: ' demo-new-model ', name: ' 新模型 ' }).value, { ...draft, name: '新模型' });
});

test('重复 ID 拒绝；合法添加仅生成禁用无绑定/价格的内存条目，不修改初始目录', async () => {
  const draft = { id: 'demo-new-model', name: '新增演示模型', type: 'image', capabilities: ['text-to-image'] };
  const initial = await adapter.loadAdminModels();
  const duplicate = adapter.addMockModel(initial, { ...draft, id: ` ${initial.models[0].id} ` });
  assert.match(duplicate.errors.id, /已存在/);
  assert.equal(duplicate.data, initial);
  const added = adapter.addMockModel(initial, draft);
  assert.equal(added.data.models.length, 5);
  assert.deepEqual(added.model, { ...draft, enabled: false, tiers: [], providerBindings: [], pricingStatus: 'unconfigured' });
  assert.equal(initial.models.length, 4);
  assert.match(adapter.addMockModel(added.data, draft).errors.id, /已存在/);
  assert.deepEqual(await adapter.loadAdminModels(), initial);
});

test('启停只更换对应模型内存状态，读回初始化恢复，不改能力/绑定/定价', async () => {
  const initial = await adapter.loadAdminModels();
  const original = initial.models[0];
  const disabled = adapter.setMockModelEnabled(initial, original.id, false);
  assert.deepEqual(disabled.models[0], { ...original, enabled: false });
  assert.equal(initial.models[0].enabled, true);
  assert.equal(disabled.models[1], initial.models[1]);
  assert.deepEqual(adapter.setMockModelEnabled(disabled, original.id, true), initial);
  assert.throws(() => adapter.setMockModelEnabled(initial, 'unknown', true), /无效/);
  assert.throws(() => adapter.setMockModelEnabled(initial, original.id, 'false'), /无效/);
  assert.deepEqual(await adapter.loadAdminModels(), initial);
});

test('真实 API 模型页显示目录、详情和安全字段，不出现 Mock 写入口', () => {
  const ui = viewHarness(readyState());
  const initial = ui.render().html;
  assert.match(initial, /标准图像模型/);
  assert.match(initial, /image\.standard\.v1/);
  assert.match(initial, /视频模型/);
  assert.doesNotMatch(initial, /Mock|演示添加|保存/);
  // 服务端未声明启停能力时不得出现启停入口，页面保持只读。
  assert.equal(elements(ui.render().tree, element => element.type === 'button' && ['启用', '停用'].includes(buttonText(element))).length, 0);
  assert.match(initial, /未声明启停能力/);
  ui.click('查看详情');
  assert.equal(ui.state.selectedId, 'image.standard.v1');
  const detail = renderToStaticMarkup(elements(ui.render().tree, element => element.type === 'aside')[0]);
  assert.match(detail, /标准图像模型|image\.standard\.v1|image\.generate|image-default/);
  ui.click('关闭详情');
  assert.equal(ui.state.selectedId, null);
});

const togglePk = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function previewDto(overrides = {}) {
  return {
    modelPk: togglePk, logicalModelId: 'image.standard.v1', displayName: '标准图像模型', enabled: true,
    catalogVersion: 3, availabilityVersion: 8, nextEnabled: false, routeAvailable: true, effect: 'stops_new_catalog_visibility',
    canEnable: true, ...overrides,
  };
}
function toggleGateway(overrides = {}) {
  const calls = { preview: [], toggle: [], stepUp: [] };
  return {
    calls,
    async previewToggle(modelPk) {
      calls.preview.push(modelPk);
      if (overrides.preview) return overrides.preview(modelPk, calls.preview.length);
      return previewDto();
    },
    async toggle(input) {
      calls.toggle.push(input);
      if (overrides.toggle) return overrides.toggle(input);
      return { modelPk: input.modelPk, enabled: input.enabled, catalogVersion: 3, availabilityVersion: input.expectedVersion + 1,
        auditEventId: 'audit-event-1', requestId: 'request-toggle-1', replayed: false };
    },
    async stepUp(code) {
      calls.stepUp.push(code);
      if (overrides.stepUp) return overrides.stepUp(code);
      return { status: 'verified' };
    },
  };
}
function panelButton(ui, label) {
  return elements(ui.render().tree, element => element.type === 'button' && renderToStaticMarkup(element).includes(label))[0];
}
function submitPanel(ui, marker) {
  const form = elements(ui.render().tree, element => element.type === 'form')
    .find(element => renderToStaticMarkup(element).includes(marker));
  assert.ok(form, marker);
  form.props.onSubmit({ preventDefault() {} });
}

test('启停入口按服务端能力声明渲染，启用与停用两行各自对应动作', () => {
  const ui = viewHarness(readyState(apiData({ toggleAvailable: true })));
  const actions = elements(ui.render().tree, element => element.type === 'button' && ['启用', '停用'].includes(buttonText(element)));
  assert.deepEqual(actions.map(buttonText), ['停用', '启用']);
  assert.match(ui.render().html, /启停入口已由服务端声明为可用/);
});

test('启停先预览再提交：无理由不可提交，成功后按服务端返回版本就地更新该行', async () => {
  const gateway = toggleGateway();
  const ui = viewHarness(readyState(apiData({ toggleAvailable: true })), gateway);
  ui.click('停用');
  assert.equal(ui.state.toggle.stage, 'loading');
  await tick();
  assert.equal(ui.state.toggle.stage, 'ready');
  assert.deepEqual(gateway.calls.preview, [togglePk]);
  const html = ui.render().html;
  assert.match(html, /停用模型 · 确认/);
  assert.match(html, /当前状态 \/ 启停版本/);
  assert.match(html, /既有任务、已记录的路由快照与已开始的 Provider 调用不受影响/);
  assert.equal(panelButton(ui, '确认停用').props.disabled, true);
  assert.match(ui.render().html, /请填写变更理由/);

  ui.change('textarea', 0, '  上游持续 5xx，临时下线  ');
  assert.equal(ui.state.toggle.reason, '  上游持续 5xx，临时下线  ');
  assert.equal(panelButton(ui, '确认停用').props.disabled, false);
  ui.click('确认停用');
  assert.equal(ui.state.toggle.stage, 'sending');
  await tick();
  assert.equal(ui.state.toggle.stage, 'done');
  assert.equal(gateway.calls.toggle.length, 1);
  const sent = gateway.calls.toggle[0];
  assert.deepEqual({ ...sent, idempotencyKey: undefined }, {
    modelPk: togglePk, enabled: false, expectedVersion: 8, reason: '上游持续 5xx，临时下线', idempotencyKey: undefined,
  });
  assert.match(sent.idempotencyKey, /^[A-Za-z0-9_-]{22,128}$/);
  assert.equal(ui.state.data.models[0].enabled, false);
  assert.equal(ui.state.data.models[0].catalogVersion, 3);
  assert.equal(ui.state.data.models[1].enabled, false);
  const done = ui.render().html;
  assert.match(done, /路由配置版本仍为 v3，启停版本为 v9/);
  assert.match(done, /audit-event-1/);
  assert.doesNotMatch(done, /幂等重放/);
});

test('版本冲突与主路由缺失都拒绝提交，冲突时不改动列表状态', async () => {
  const conflict = toggleGateway({ toggle: async () => {
    const error = new Error('ADMIN_MODEL_VERSION_CONFLICT');
    error.code = 'ADMIN_MODEL_VERSION_CONFLICT';
    error.status = 409;
    throw error;
  } });
  const ui = viewHarness(readyState(apiData({ toggleAvailable: true })), conflict);
  ui.click('停用');
  await tick();
  ui.change('textarea', 0, '维护');
  ui.click('确认停用');
  await tick();
  assert.equal(ui.state.toggle.stage, 'failed');
  assert.match(ui.render().html, /目录版本已变化，本次未写入/);
  assert.equal(ui.state.data.models[0].enabled, true);
  assert.equal(ui.state.data.models[0].catalogVersion, 3);

  const blocked = toggleGateway({ preview: async () => previewDto({ enabled: false, nextEnabled: true, routeAvailable: false, canEnable: false, effect: 'adds_to_catalog_if_route_valid' }) });
  const enabling = viewHarness(readyState(apiData({ toggleAvailable: true })), blocked);
  enabling.click('启用');
  await tick();
  assert.match(enabling.render().html, /没有可用的主路由（需启用且校验通过的主绑定），无法启用/);
  enabling.change('textarea', 0, '恢复上线');
  assert.equal(panelButton(enabling, '确认启用').props.disabled, true);
  assert.equal(blocked.calls.toggle.length, 0);
});

test('step-up 已取消：服务端若返回 STEP_UP_REQUIRED 也只走失败态，不再就地补验', async () => {
  const gateway = toggleGateway({ preview: async () => {
    const error = new Error('STEP_UP_REQUIRED');
    error.code = 'STEP_UP_REQUIRED';
    error.status = 403;
    throw error;
  } });
  const ui = viewHarness(readyState(apiData({ toggleAvailable: true })), gateway);
  ui.click('停用');
  await tick();
  assert.equal(ui.state.toggle.stage, 'failed');
  // 页面不得再出现 6 位动态码输入，也不得调用 step-up 端点——这是"取消"的界面侧门禁。
  const codeInput = elements(ui.render().tree, element => element.type === 'input' && element.props.inputMode === 'numeric')[0];
  assert.equal(codeInput, undefined);
  assert.equal(gateway.calls.stepUp.length, 0);
  assert.match(ui.render().html, /启停未能完成/);
});

test('应用筛选保留筛选条件并清空分页游标，分页按钮追踪 cursors 和 page', () => {
  const ui = viewHarness(readyState(apiData(), { filters: { search: '', type: 'all', enabled: 'all' }, page: 0, cursors: [null] }));
  ui.change('input', 0, '标准');
  ui.change('select', 0, 'image');
  ui.change('select', 1, 'true');
  ui.submit();
  assert.equal(ui.state.filters.search, '标准');
  assert.equal(ui.state.filters.type, 'image');
  assert.equal(ui.state.filters.enabled, 'true');
  assert.equal(ui.state.query.q, '标准');
  assert.equal(ui.state.query.type, 'image');
  assert.equal(ui.state.query.enabled, 'true');
  assert.equal(ui.state.query.limit, 20);
  assert.deepEqual([...ui.state.cursors], [null]);
  assert.equal(ui.state.page, 0);

  assert.equal(ui.state.status, 'loading');
  assert.equal(ui.state.data, null);
  const pageUi = viewHarness(readyState(apiData(), { ...ui.state, status: 'ready', data: apiData() }));
  pageUi.click('下一页');
  assert.equal(pageUi.state.page, 1);
  assert.equal(pageUi.state.cursors[0], null);
  assert.equal(pageUi.state.cursors[1], 'next-page-token');
  assert.equal(pageUi.state.query.q, '标准');
  assert.equal(pageUi.state.query.type, 'image');
  assert.equal(pageUi.state.query.enabled, 'true');
  assert.equal(pageUi.state.query.limit, 20);
  assert.equal(pageUi.state.status, 'loading');
  assert.equal(pageUi.state.data, null);
  const previousUi = viewHarness(readyState(apiData({ nextCursor: null }), { ...pageUi.state, status: 'ready', data: apiData({ nextCursor: null }) }));
  previousUi.click('上一页');
  assert.equal(previousUi.state.page, 0);
  assert.equal(previousUi.state.cursors[0], null);
  assert.equal(previousUi.state.cursors[1], 'next-page-token');
  assert.deepEqual(previousUi.state.query, pageUi.state.query);
  assert.equal(previousUi.state.status, 'loading');
  assert.equal(previousUi.state.data, null);
});

test('加载生命周期不提前显示、成功显示真实数据、失败清除旧数据并拒绝泄露异常', async () => {
  let resolve;
  const pending = new Promise(yes => { resolve = yes; });
  const gateway = { read: async () => pending };
  const ui = lifecycleHarness(gateway);
  assert.match(ui.render().html, /正在加载真实模型目录/);
  assert.doesNotMatch(ui.render().html, /标准图像模型/);
  ui.mount();
  resolve(apiData());
  await tick();
  ui.render();
  assert.equal(ui.state.status, 'ready');
  assert.match(ui.render().html, /标准图像模型/);

  let reject;
  const failed = new Promise((yes, no) => { resolve = yes; reject = no; });
  const failing = lifecycleHarness({ read: async () => failed });
  failing.render();
  failing.mount();
  reject(Object.assign(new Error('内部秘密异常'), { status: 503 }));
  await tick();
  const failedHtml = failing.render().html;
  assert.match(failedHtml, /真实模型目录暂时不可用/);
  assert.doesNotMatch(failedHtml, /标准图像模型|内部秘密异常/);
});

test('卸载后忽略延迟网关响应，不写入状态', async () => {
  let resolve;
  const pending = new Promise(yes => { resolve = yes; });
  const ui = lifecycleHarness({ read: async () => pending });
  ui.render();
  ui.mount();
  const writes = ui.writes;
  ui.unmount();
  resolve(apiData());
  await tick();
  assert.equal(ui.writes, writes);
});

test('401/403 模型读取错误提示管理员登录与 MFA', async () => {
  for (const status of [401, 403]) {
    const gateway = { read: async () => { throw Object.assign(new Error('拒绝原因不应展示'), { status }); } };
    const ui = lifecycleHarness(gateway);
    ui.render();
    ui.mount();
    await tick();
    const html = ui.render().html;
    assert.match(html, /管理员登录与 MFA/);
    assert.doesNotMatch(html, /拒绝原因不应展示|标准图像模型/);
  }
});

function previewBody(overrides = {}) {
  return { ok: true, data: {
    modelPk: togglePk, logicalModelId: 'image.standard.v1', displayName: '标准图像模型', enabled: true,
    catalogVersion: 3, availabilityVersion: 8, nextEnabled: false, routeAvailable: true, effect: 'stops_new_catalog_visibility',
    existingTaskSnapshotsChanged: false, canEnable: true, ...overrides,
  } };
}

test('启停 transport 固定 GET/POST 语义、幂等键头与稳定错误码，不回传服务端文案', async () => {
  const calls = [];
  const signal = { aborted: false };
  const okFetcher = body => async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => body }; };
  const preview = await adapter.previewAdminModelToggle(togglePk, { fetcher: okFetcher(previewBody()), signal });
  assert.equal(calls[0].url, `/api/admin/models/toggle?modelPk=${togglePk}`);
  assert.deepEqual(calls[0].options, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal, redirect: 'error' });
  assert.deepEqual(preview, {
    modelPk: togglePk, logicalModelId: 'image.standard.v1', displayName: '标准图像模型', enabled: true,
    catalogVersion: 3, availabilityVersion: 8, nextEnabled: false, routeAvailable: true, effect: 'stops_new_catalog_visibility', canEnable: true,
  });

  calls.length = 0;
  const key = 'k'.repeat(24);
  const input = { modelPk: togglePk, enabled: false, expectedVersion: 3, reason: '维护', idempotencyKey: key };
  const done = await adapter.submitAdminModelToggle(input, {
    fetcher: okFetcher({ ok: true, data: { modelId: togglePk, enabled: false, catalogVersion: 3, availabilityVersion: 4, auditEventId: 'audit-1', requestId: 'request-1', replayed: false } }),
    signal,
  });
  assert.equal(calls[0].url, '/api/admin/models/toggle');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.equal(calls[0].options.headers['idempotency-key'], key);
  assert.equal(calls[0].options.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].options.body), { modelPk: togglePk, enabled: false, expectedVersion: 3, reason: '维护' });
  assert.deepEqual(done, { modelPk: togglePk, enabled: false, catalogVersion: 3, availabilityVersion: 4, auditEventId: 'audit-1', requestId: 'request-1', replayed: false });

  calls.length = 0;
  assert.deepEqual(await adapter.verifyAdminStepUp('123456', { fetcher: okFetcher({ status: 'verified' }), signal }), { status: 'verified' });
  assert.equal(calls[0].url, '/api/auth/mfa/step-up/verify');
  assert.deepEqual(JSON.parse(calls[0].options.body), { code: '123456' });

  // 服务端只回稳定 code：不得把正文 message 或异常原文带到界面。
  const rejecting = (status, body) => async () => (body === undefined
    ? { ok: false, status, json: async () => { throw new Error('原始异常'); } }
    : { ok: false, status, json: async () => body });
  await assert.rejects(adapter.submitAdminModelToggle(input, { fetcher: rejecting(409, { error: { code: 'ADMIN_MODEL_VERSION_CONFLICT', message: '内部 SQL 片段' } }) }),
    error => error.code === 'ADMIN_MODEL_VERSION_CONFLICT' && error.status === 409 && error.message === 'ADMIN_MODEL_VERSION_CONFLICT');
  await assert.rejects(adapter.previewAdminModelToggle(togglePk, { fetcher: rejecting(503) }),
    error => error.code === 'ADMIN_MODEL_TOGGLE_UNAVAILABLE' && error.status === 503);
  await assert.rejects(adapter.verifyAdminStepUp('123456', { fetcher: rejecting(429, {}) }), error => error.code === 'MFA_UNAVAILABLE' && error.status === 429);
  await assert.rejects(adapter.verifyAdminStepUp('12ab56', { fetcher: async () => { throw new Error('不应调用'); } }), { message: 'ADMIN_MODELS_DATA_INVALID' });
});

test('启停 transport 拒绝自相矛盾的预览 DTO，不把可疑数据当作可提交依据', async () => {
  const cases = [
    ['nextEnabled 与 enabled 不互补', { nextEnabled: true }],
    ['未知 effect', { effect: 'deletes_rows' }],
    ['宣称改动历史快照', { existingTaskSnapshotsChanged: true }],
    ['canEnable 非布尔', { canEnable: 'yes' }],
    ['缺显示名', { displayName: '  ' }],
  ];
  for (const [label, overrides] of cases) {
    await assert.rejects(adapter.previewAdminModelToggle(togglePk, { fetcher: async () => ({ ok: true, json: async () => previewBody(overrides) }) }),
      { message: 'ADMIN_MODELS_DATA_INVALID' }, label);
  }
  await assert.rejects(adapter.submitAdminModelToggle({ modelPk: togglePk, enabled: false, expectedVersion: 0, reason: '维护', idempotencyKey: 'k'.repeat(24) },
    { fetcher: async () => { throw new Error('不应调用'); } }), { message: 'ADMIN_MODELS_DATA_INVALID' });
});
