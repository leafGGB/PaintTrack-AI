'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const adapter = require('../lib/adminProvidersData');

const code = transformSync(fs.readFileSync(path.join(__dirname, '../components/AdminProviders.js'), 'utf8'), {
  loader: 'jsx', format: 'cjs', jsx: 'automatic',
}).code;
const load = vm.runInNewContext('(function(require,module,exports){' + code + '\n})', { AbortController });

function find(tree, predicate) {
  if (!React.isValidElement(tree)) return undefined;
  if (predicate(tree)) return tree;
  if (typeof tree.type === 'function') return find(tree.type(tree.props), predicate);
  return React.Children.toArray(tree.props.children).map(child => find(child, predicate)).find(Boolean);
}

function harness() {
  const states = [];
  const effects = [];
  const pending = [];
  const requests = [];
  let stateIndex;
  let effectIndex;
  function read(type, query, signal) {
    return new Promise((resolve, reject) => requests.push({ type, query, signal, resolve, reject }));
  }
  const hooks = {
    useState(initial) {
      const slot = stateIndex++;
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      return [states[slot], next => { states[slot] = typeof next === 'function' ? next(states[slot]) : next; }];
    },
    useEffect(run, deps) {
      const slot = effectIndex++;
      const previous = effects[slot];
      if (previous && deps.every((value, i) => value === previous.deps[i])) return;
      pending.push(() => {
        previous?.cleanup();
        effects[slot] = { deps, cleanup: run() };
      });
    },
  };
  const module = { exports: {} };
  load(id => {
    if (id === 'react') return hooks;
    if (id === '@/lib/adminProvidersData') return { loadAdminProviderInstances: ({ signal, ...query }) => read('instances', query, signal) };
    if (id === '@/lib/adminModelsData') return { createAdminModelsGateway: () => ({ read: (query, { signal }) => read('routes', query, signal) }) };
    return require(id);
  }, module, module.exports);
  return {
    requests,
    render() {
      stateIndex = effectIndex = 0;
      const tree = module.exports.default();
      pending.splice(0).forEach(run => run());
      return tree;
    },
    html() { return renderToStaticMarkup(this.render()); },
    filter(value) {
      find(this.render(), el => el.type === 'select').props.onChange({ target: { value } });
    },
    click(region, label) {
      const container = find(this.render(), el => el.props['aria-label'] === region || el.props['aria-labelledby'] === region);
      const button = find(container, el => el.type === 'button' && el.props.children === label);
      assert.ok(button && !button.props.disabled, label);
      button.props.onClick();
    },
    unmount() { effects.forEach(effect => effect.cleanup()); },
  };
}

const instance = { providerInstanceId: 'instance-1', slug: 'alpha', displayName: 'Provider Alpha', enabled: false, configVersion: 3 };
const binding = { providerInstanceId: 'outside-instance-page', providerModelId: 'upstream-model', routeRole: 'secondary', routeOrder: 2, bindingVersion: 4, active: false };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('真实页面处理独立加载、零绑定和多条路由绑定，展示未出现在实例页的绑定', async () => {
  const ui = harness();
  const loading = ui.html();
  assert.match(loading, /正在读取Provider 实例/);
  assert.match(loading, /正在读取模型路由摘要/);
  const [instances, routes] = ui.requests;
  instances.resolve({ providers: [instance], nextCursor: null });
  await tick();
  assert.match(ui.html(), /Provider Alpha/);
  assert.match(ui.html(), /正在读取模型路由摘要/);
  routes.resolve({ models: [{ id: 'image.empty', name: '无绑定', bindings: [] }, {
    id: 'video.standard', name: '视频模型', bindings: [{ ...binding, routeRole: 'primary', routeOrder: 1, active: true }, binding],
  }], nextCursor: null });
  await tick();
  const html = ui.html();
  for (const text of ['真实 API 数据', '此模型暂无路由绑定', '主路由', '备用路由', 'outside-instance-page', '绑定版本']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Mock|优先级|健康|互换|保存|demo-provider/);
});

test('实例和模型独立翻页，实例筛选回到首页并取消旧请求', async () => {
  const ui = harness();
  ui.render();
  ui.requests[0].resolve({ providers: [instance], nextCursor: 'provider-next' });
  ui.requests[1].resolve({ models: [], nextCursor: 'model-next' });
  await tick();
  ui.click('Provider 实例分页', '下一页');
  ui.render();
  assert.equal(ui.requests[2].query.cursor, 'provider-next');
  ui.click('模型路由摘要分页', '下一页');
  ui.render();
  assert.equal(ui.requests[3].query.cursor, 'model-next');
  ui.filter('false');
  ui.render();
  assert.equal(ui.requests[2].signal.aborted, true);
  assert.equal(ui.requests[3].signal.aborted, false);
  assert.equal(ui.requests[4].query.enabled, 'false');
  assert.equal(ui.requests[4].query.cursor, null);
  ui.requests[2].resolve({ providers: [{ ...instance, displayName: '旧请求' }], nextCursor: null });
  ui.requests[4].resolve({ providers: [], nextCursor: null });
  ui.requests[3].resolve({ models: [], nextCursor: null });
  await tick();
  assert.match(ui.html(), /没有符合当前筛选条件的 Provider 实例/);
  assert.doesNotMatch(ui.html(), /旧请求/);
  ui.click('模型路由摘要分页', '上一页');
  ui.render();
  assert.equal(ui.requests[5].query.cursor, null);
});

test('单区失败只重试该请求且脱敏，卸载取消所有请求', async () => {
  const ui = harness();
  ui.render();
  const [instances, routes] = ui.requests;
  instances.reject(new Error('内部异常详情'));
  routes.resolve({ models: [], nextCursor: null });
  await tick();
  assert.match(ui.html(), /暂时无法读取Provider 实例/);
  assert.match(ui.html(), /模型目录为空/);
  assert.doesNotMatch(ui.html(), /内部异常详情|Mock/);
  ui.click('admin-provider-instances', '重试');
  ui.render();
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.requests[2].type, 'instances');
  ui.unmount();
  assert.ok(ui.requests.every(request => request.signal.aborted));
});

test('遗留演示数据仍独立，内存指令拒绝 API 数据来源', async () => {
  const initial = await adapter.loadAdminProviders();
  const disabled = adapter.setMockProviderEnabled(initial, initial.providers[0].id, false);
  const changed = adapter.setMockProviderPriority(disabled, initial.providers[0].id, 100);
  assert.equal(changed.providers[0].priority, 100);
  assert.equal(changed.routes, initial.routes);
  assert.deepEqual(await adapter.loadAdminProviders(), initial);
  const api = { ...initial, source: 'api' };
  assert.throws(() => adapter.setMockProviderEnabled(api, initial.providers[0].id, false), /仅允许/);
  assert.throws(() => adapter.setMockProviderPriority(api, initial.providers[0].id, 1), /仅允许/);
  assert.throws(() => adapter.swapMockProviderRoute(api, initial.routes[0].id), /仅允许/);
});
