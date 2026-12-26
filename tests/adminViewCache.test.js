'use strict';

// 回归门禁：后台只读页在“切走再切回”时，应先用上次成功结果渲染，再后台重新读取；
// 任何一次读取失败都要丢弃缓存并显示错误态，不能拿旧数据长期冒充当前状态。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '..');
const adapter = require('../lib/adminModelsData');
const tick = () => new Promise(resolve => setImmediate(resolve));

// 一次“访问”= 一次组件挂载：hooks 槽位全新，但模块级缓存跨访问保留（等同切走再切回）。
function createVisits(file, mocks = {}) {
  let visit = null;
  const hooks = {
    ...React,
    useState(initial) {
      const slot = visit.index++;
      if (!(slot in visit.slots)) visit.slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [visit.slots[slot], next => { visit.slots[slot] = typeof next === 'function' ? next(visit.slots[slot]) : next; }];
    },
    useRef(initial) {
      const slot = visit.index++;
      if (!(slot in visit.slots)) visit.slots[slot] = { current: initial };
      return visit.slots[slot];
    },
    useEffect(run) {
      const slot = visit.index++;
      if (!(slot in visit.slots)) { visit.slots[slot] = true; visit.effects.push(run); }
    },
  };
  const code = transformSync(fs.readFileSync(path.join(root, file), 'utf8'), {
    loader: 'jsx', format: 'cjs', jsx: 'automatic',
  }).code;
  const loaded = { exports: {} };
  vm.runInNewContext('(function(require,module,exports){' + code + '\n})', { AbortController, URLSearchParams, fetch: undefined })(
    id => (id === 'react' ? hooks : mocks[id] ? mocks[id] : require(id)), loaded, loaded.exports);
  return function startVisit(props = {}) {
    visit = { slots: [], effects: [], index: 0 };
    const render = () => {
      visit.index = 0;
      const element = loaded.exports.default(props);
      return element.type(element.props);
    };
    return {
      html: () => renderToStaticMarkup(render()),
      render,
      mount() { for (const run of visit.effects.splice(0)) run(); },
    };
  };
}

function model(overrides = {}) {
  return {
    id: 'image.standard.v1', name: '标准图像模型', type: 'image', enabled: true,
    catalogVersion: 3, logicalModelPk: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    capabilities: ['image.generate'], capabilitiesState: 'known', parameterSchemaVersion: 2,
    capabilityTemplate: { key: 'image-default', version: 1 }, bindings: [{
      providerInstanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      providerModelId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', routeRole: 'primary',
      routeOrder: 1, bindingVersion: 4, active: true,
    }], ...overrides,
  };
}

function catalog(overrides = {}) {
  return {
    source: 'api', mock: false, writesAvailable: false, models: [model()], nextCursor: null,
    meta: { requestId: 'request-1', asOf: '2026-12-01T01:30:00.123Z', timeZone: 'UTC' }, ...overrides,
  };
}

function auditData(overrides = {}) {
  return {
    items: [{
      eventId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', createdAt: '2026-12-01T01:00:00.000Z',
      action: 'model.enable', resourceType: 'logical_model', resourceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      outcome: 'succeeded', actor: { emailMasked: 'ad***@example.com', userId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
      configVersionBefore: 3, configVersionAfter: 4, changeSummaryKeys: ['enabled'], reasonCode: null,
    }],
    nextCursor: null, ...overrides,
  };
}

// 模型页：用注入的 gateway 控制请求时序，验证 setState 型页面。
function modelsVisits() {
  const startVisit = createVisits('components/AdminModels.js', { '@/lib/adminModelsData': adapter });
  return () => {
    const requests = [];
    const gateway = { read: (params, { signal }) => new Promise((resolve, reject) => requests.push({ params, signal, resolve, reject })) };
    return { requests, ...startVisit({ gateway }) };
  };
}

// 审计页：resolved/query 型页面，验证“缓存里存的是同一个 query 引用”，否则会又退回加载态。
function auditVisits() {
  let requests = [];
  const startVisit = createVisits('components/AdminAudit.js', {
    '@/lib/adminAuditData': {
      actionLabels: {}, outcomeLabels: {}, resourceTypeLabels: {},
      loadAdminAudit: (params, { signal } = {}) => new Promise((resolve, reject) => requests.push({ params, signal, resolve, reject })),
    },
  });
  return () => {
    requests = [];
    const visit = startVisit({});
    return { requests, ...visit };
  };
}

test('切回模型页先用上次目录渲染：不再闪加载态，且仍后台重新读取一次', async () => {
  const startVisit = modelsVisits();

  const first = startVisit();
  assert.match(first.html(), /正在加载真实模型目录/, '首次进入仍要有真实加载态');
  first.mount();
  await tick();
  first.requests[0].resolve(catalog());
  await tick();
  assert.match(first.html(), /标准图像模型/);

  // 第二次进入（切走再切回）：同一个模块实例 ⇒ 模块级缓存可用。
  const second = startVisit();
  const immediate = second.html();
  second.mount();
  assert.doesNotMatch(immediate, /正在加载真实模型目录/, '有缓存时首帧不得再出现加载文案');
  assert.match(immediate, /标准图像模型/, '首帧应直接显示上次目录');
  await tick();
  assert.equal(second.requests.length, 1, '缓存渲染不是免刷新：后台仍要重新读取');

  second.requests[0].resolve(catalog({ models: [model({ name: '标准图像模型（新版）' })] }));
  await tick();
  assert.match(second.html(), /标准图像模型（新版）/, '后台结果到达后就地替换');
});

test('切回后后台读取失败：丢弃缓存并显示错误，下次进入回到加载态', async () => {
  const startVisit = modelsVisits();

  const first = startVisit();
  first.html();
  first.mount();
  await tick();
  first.requests[0].resolve(catalog());
  await tick();
  assert.match(first.html(), /标准图像模型/);

  const second = startVisit();
  assert.match(second.html(), /标准图像模型/, '切回先显示上次结果');
  second.mount();
  await tick();
  second.requests[0].reject(Object.assign(new Error('内部异常详情'), { status: 500 }));
  await tick();
  const failed = second.html();
  assert.match(failed, /真实模型目录暂时不可用/);
  assert.doesNotMatch(failed, /标准图像模型|内部异常详情/, '失败后不得继续展示旧目录或泄露异常原文');

  const third = startVisit();
  assert.match(third.html(), /正在加载真实模型目录/, '缓存已丢弃，再进入应回到真实加载态');
});

test('审计页切回同样先渲染上次结果，且不会退回加载态（缓存复用同一 query 引用）', async () => {
  const startVisit = auditVisits();

  const first = startVisit();
  assert.match(first.html(), /正在读取审计事件/);
  first.mount();
  await tick();
  first.requests[0].resolve(auditData());
  await tick();
  assert.match(first.html(), /model\.enable|启用/);

  const second = startVisit();
  const immediate = second.html();
  assert.doesNotMatch(immediate, /正在读取审计事件/, '有缓存时不得再显示读取提示');
  assert.match(immediate, /eeeeeeee/, '首帧直接显示上次事件');
  second.mount();
  await tick();
  assert.equal(second.requests.length, 1, '切回后仍要后台重新读取');
});
