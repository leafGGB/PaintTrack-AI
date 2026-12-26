'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const adapter = require('../lib/adminPricingReadData');
const { createAdminPricingHandler } = require('../lib/server/adminPricingHttp');

const origin = 'https://painttrack.example';
const model = { id: 'fixture-model', name: '测试逻辑模型', logicalModelPk: '11111111-1111-4111-8111-111111111111' };
const versionId = '22222222-2222-4222-8222-222222222222';
const page = { modelPk: model.logicalModelPk, asOfUs: '9007199256000001', nextCursor: null,
  head: { versionId, state: 'revoked' }, versions: [{ versionId, version: 'V1', template: 'video_duration_fps', status: 'revoked',
    effectiveFromUs: '9007199255000000', tierSummary: { minDurationMs: 2000, maxDurationMs: 8000, fps: [24, 60] } }] };
const source = fs.readFileSync(path.join(__dirname, '../components/AdminPricing.js'), 'utf8');
const compiled = transformSync(source, { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code;
function load(react = React, data = adapter, gateway = require('../lib/adminModelsData')) {
  const module = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${compiled}\n})`, { AbortController })(id => {
    if (id === 'react') return react;
    if (id === '@/lib/adminPricingReadData') return data;
    if (id === '@/lib/adminModelsData') return gateway;
    return require(id);
  }, module, module.exports);
  return module.exports;
}

test('真实客户端使用同源只读 GET 对接处理器，保留服务端候选头及微秒', async () => {
  const handler = createAdminPricingHandler({ database: {}, environment: { APP_BASE_URL: origin },
    session: { async me() { return { user: { role: 'admin', authLevel: 'mfa' } }; } },
    projection: { async read() { return page; } } });
  const signal = new AbortController().signal;
  const result = await adapter.readAdminPricingApi({ modelId: model.id, cursor: null }, { signal, fetcher(url, options) {
    assert.equal(url, '/api/admin/pricing?modelId=fixture-model&limit=20');
    assert.deepEqual(options, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
    return handler(new Request(origin + url, options));
  } });
  assert.deepEqual(result.head, page.head);
  assert.deepEqual(result.versions, page.versions);
  assert.equal(result.source, 'api');
  assert.equal(result.writesAvailable, false);
  assert.match(adapter.formatPricingMicrosUtc(result.asOfUs), /\.000001Z$/);
  assert.equal(adapter.formatPricingMicrosUtc('1000001'), '1970-01-01T00:00:01.000001Z');
});

test('客户端对 404、故障以及不匹配或 Mock 信封失败关闭', async () => {
  const input = { modelId: model.id };
  for (const status of [404, 503]) await assert.rejects(adapter.readAdminPricingApi(input, {
    fetcher: async () => new Response('private-error', { status }),
  }), { message: 'ADMIN_PRICING_UNAVAILABLE', status });
  const requestId = versionId;
  const data = { ...page, modelId: model.id };
  const meta = { source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_pricing_read_v1',
    scope: 'admin_pricing_version_summary', timeZone: 'UTC', orderBy: ['effectiveFromUs:desc'], requestId };
  for (const bad of [{ data: { ...data, modelId: 'other-model' }, meta }, { data, meta: { ...meta, mock: true } },
    { data: { ...data, versions: [{ ...page.versions[0], tierSummary: { minDurationMs: 1, maxDurationMs: 2, fps: [30, 30] } }] }, meta }]) {
    await assert.rejects(adapter.readAdminPricingApi(input, { fetcher: async () => Response.json({ ok: true, error: null, requestId, ...bad }) }),
      /ADMIN_PRICING_DATA_INVALID/);
  }
});

test('摘要页面显示候选头、时间线和档位结构，不显示旧演示写操作', () => {
  const { AdminPricingTimelineView } = load();
  const render = (status, data) => renderToStaticMarkup(React.createElement(AdminPricingTimelineView, { model, timeline: { status, data, page: 1 } }));
  const html = render('ready', page);
  assert.match(html, /候选头：已撤销/);
  assert.match(html, /不回退旧版本/);
  assert.match(html, /2000–8000 ms.*24、60 fps/);
  assert.match(html, /\.000001Z/);
  assert.doesNotMatch(html, /<form|新增草稿|确认操作|credit|Mock/);
  assert.match(render('ready', { ...page, head: null, versions: [] }), /暂无已发布/);
  assert.match(render('not-found'), /所选模型已不存在/);
  assert.match(render('error'), /暂时无法读取定价版本.*重试/);
  assert.match(render('loading'), /正在读取定价版本/);
});

test('切换模型改变时间线挂载键，目录翻页不触发或替换所选模型', async () => {
  const states = [], effects = [], loads = [];
  let index;
  const hooks = {
    useState(value) {
      const slot = index++;
      if (!(slot in states)) states[slot] = typeof value === 'function' ? value() : value;
      return [states[slot], next => { states[slot] = typeof next === 'function' ? next(states[slot]) : next; }];
    },
    useEffect(run, deps) {
      if (effects[0] && deps.every((value, i) => value === effects[0].deps[i])) return;
      effects[0]?.cleanup();
      effects[0] = { deps, cleanup: run() };
    },
  };
  const other = { ...model, id: 'other-model', logicalModelPk: versionId };
  const { default: Component } = load(hooks, { ...adapter, readAdminPricingApi() { assert.fail('目录不可读取时间线'); } }, {
    createAdminModelsGateway: () => ({ read(query, { signal }) {
      loads.push({ query, signal });
      return Promise.resolve({ models: query.cursor ? [other] : [model], nextCursor: query.cursor ? null : 'MORE' });
    } }),
  });
  const render = () => { index = 0; return Component().props; };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(render().children, null);
  await flush();
  const first = render();
  assert.equal(first.catalog.data.models[0], model);
  first.selectModel(model);
  assert.equal(render().children.key, model.logicalModelPk);
  first.catalog.next();
  const loading = render();
  assert.equal(loading.children.key, model.logicalModelPk);
  assert.equal(loads[0].signal.aborted, true);
  assert.equal(loads[1].query.cursor, 'MORE');
  await flush();
  const second = render();
  assert.equal(second.catalog.data.models[0], other);
  second.selectModel(other);
  assert.equal(render().children.key, other.logicalModelPk);
  assert.equal(loads.length, 2);
  render().selectModel(null);
  assert.equal(render().children, null);
  effects[0].cleanup();
});

test('同一时间线的离线交互：分页、刷新与卸载取消，不进行跨模型回退', async () => {
  const states = [], effects = [], pending = [], calls = [];
  let i, j;
  const fakeReact = {
    useState(initial) {
      const slot = i++;
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      return [states[slot], value => { states[slot] = typeof value === 'function' ? value(states[slot]) : value; }];
    },
    useEffect(run, deps) {
      const slot = j++;
      const old = effects[slot];
      if (old && deps.every((value, index) => value === old.deps[index])) return;
      pending.push(() => { old?.cleanup(); effects[slot] = { deps, cleanup: run() }; });
    },
  };
  const components = load(fakeReact, { ...adapter, readAdminPricingApi(query, { signal }) {
    return new Promise((resolve, reject) => calls.push({ query, signal, resolve, reject }));
  } }, { createAdminModelsGateway: () => ({ read: () => new Promise(() => {}) }) });
  function render(component, props) {
    i = j = 0;
    const tree = component(props);
    pending.splice(0).forEach(run => run());
    return tree;
  }
  const start = render(components.default);
  assert.equal(start.props.children, null);
  assert.equal(calls.length, 0);
  start.props.selectModel(model);
  const chosen = render(components.default).props.children;
  assert.equal(chosen.key, model.logicalModelPk);
  for (const effect of effects) effect.cleanup();
  states.length = effects.length = 0;
  const timeline = () => render(chosen.type, chosen.props).props.timeline;
  assert.equal(timeline().status, 'loading');
  assert.deepEqual({ ...calls[0].query }, { modelId: model.id, limit: 20, cursor: null });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  calls[0].resolve({ ...page, nextCursor: 'NEXT' });
  await flush();
  timeline().next();
  assert.equal(timeline().page, 2);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].query.cursor, 'NEXT');
  timeline().refresh();
  assert.equal(timeline().page, 1);
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(calls[2].query.cursor, null);
  calls[1].resolve(page);
  await flush();
  assert.equal(timeline().status, 'loading');
  calls[2].resolve({ ...page, modelPk: versionId });
  await flush();
  assert.equal(timeline().status, 'error');
  timeline().retry();
  timeline();
  assert.equal(calls[3].query.cursor, null);
  effects[0].cleanup();
  assert.equal(calls[3].signal.aborted, true);
});
