'use strict';

// 回归门禁：§4.3.10 的「上游结果未知」必须在**列表层**就标出来。
// 判据只认 Worker 写入的固定错误码，不做自由文本猜测；渲染层不得按当前时间算"冻结多久"。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const review = require('../lib/adminTasksReview');

const root = path.resolve(__dirname, '..');
const TASK_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

function task(overrides = {}) {
    return {
        taskId: TASK_ID,
        taskType: 'image.generate',
        status: 'failed',
        attempts: 3,
        maxAttempts: 3,
        resumeCount: 0,
        createdAt: '2026-12-01T01:00:00.000Z',
        updatedAt: '2026-12-01T01:05:00.000Z',
        completedAt: null,
        cancelRequestedAt: null,
        leaseExpiresAt: null,
        logicalModelId: 'image.standard.v1',
        routeSnapshotVersion: 2,
        owner: { userId: '33333333-3333-4333-8333-333333333333', emailMasked: 'ad***@example.com' },
        result: null,
        lastError: { text: 'PROVIDER_SUBMISSION_UNKNOWN', truncated: false },
        ...overrides,
    };
}

test('只有 failed 且错误码为冻结码的任务才需要人工核对', () => {
    assert.deepEqual(review.classifyTaskReview(task()),
        { needsReview: true, reason: review.REVIEW_REASON_UNKNOWN_OUTCOME });

    // 同名字样出现在非终态/成功任务上不算：状态是第一判据。
    for (const status of ['queued', 'running', 'succeeded', 'cancelled']) {
        assert.equal(review.classifyTaskReview(task({ status })).needsReview, false, `${status} 不应被判为需核对`);
    }
});

test('冻结码允许带细节后缀，但不同码不得前缀误配', () => {
    const needsReview = text => review.classifyTaskReview(task({ lastError: { text, truncated: false } })).needsReview;

    assert.equal(needsReview('PROVIDER_SUBMISSION_UNKNOWN'), true);
    assert.equal(needsReview('PROVIDER_SUBMISSION_UNKNOWN: upstream 504'), true);
    assert.equal(needsReview('  PROVIDER_SUBMISSION_UNKNOWN  '), true);
    assert.equal(needsReview('PROVIDER_SUBMISSION_UNKNOWNX'), false, '前缀相同的另一个码不能算冻结态');
    assert.equal(needsReview('PROVIDER_TIMEOUT'), false);
    assert.equal(needsReview(''), false);
});

test('缺少 lastError 或字段损坏时按"不需要核对"处理，不抛异常', () => {
    assert.equal(review.classifyTaskReview(task({ lastError: null })).needsReview, false);
    assert.equal(review.classifyTaskReview({ status: 'failed' }).needsReview, false);
    assert.equal(review.classifyTaskReview({ status: 'failed', lastError: { text: 42 } }).needsReview, false);
    assert.equal(review.classifyTaskReview(undefined).needsReview, false);
    assert.equal(review.isFrozenOutcomeCode(null), false);
});

test('countNeedsReview 只数冻结态，且容忍非数组输入', () => {
    const items = [task(), task({ taskId: OTHER_ID, status: 'succeeded', lastError: null }), task({ taskId: OTHER_ID, lastError: { text: 'PROVIDER_TIMEOUT', truncated: false } })];
    assert.equal(review.countNeedsReview(items), 1);
    assert.equal(review.countNeedsReview([]), 0);
    assert.equal(review.countNeedsReview(null), 0);
});

// 渲染门禁：列表层要同时给出「行内徽标」与「页首汇总」，且不提供任何处置入口。
function renderTasksView(items) {
    const slots = [];
    let index = 0;
    const hooks = {
        ...React,
        useState(initial) {
            const slot = index++;
            if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
            return [slots[slot], next => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
        },
        useRef(initial) {
            const slot = index++;
            if (!(slot in slots)) slots[slot] = { current: initial };
            return slots[slot];
        },
        useEffect() { index++; },
    };
    const modules = {
        react: hooks,
        '@/lib/adminTasksData': {
            statusLabels: { queued: '排队中', running: '执行中', succeeded: '成功', failed: '失败', cancelled: '已取消' },
            taskTypeLabels: { 'image.generate': '图片生成', 'video.generate': '视频生成' },
            loadAdminTasks: () => Promise.reject(new Error('渲染门禁不应发起读取')),
        },
        '@/lib/adminProviderCallsData': {
            callStatusLabels: { succeeded: '成功', failed: '失败', unknown: '未知' },
            loadAdminProviderCalls: () => Promise.reject(new Error('渲染门禁不应读取明细')),
        },
        '@/lib/adminTaskActionData': {
            loadAdminTaskAudit: () => Promise.reject(new Error('渲染门禁不应读取核查记录')),
            submitAdminTaskReview: () => Promise.reject(new Error('渲染门禁不应提交核查备注')),
        },
        '@/lib/adminTasksReview': review,
    };
    const code = transformSync(fs.readFileSync(path.join(root, 'components/AdminTasks.js'), 'utf8'), {
        loader: 'jsx', format: 'cjs', jsx: 'automatic',
    }).code;
    const loaded = { exports: {} };
    vm.runInNewContext('(function(require,module,exports){' + code + '\n})', { AbortController, URLSearchParams })(
        id => (modules[id] ? modules[id] : require(id)), loaded, loaded.exports);

    index = 0;
    const catalog = {
        status: 'ready',
        data: { items, nextCursor: null },
        filters: { status: 'all', taskType: 'all', ownerEmail: '' },
        page: 1,
        filter() {}, previous() {}, next() {}, retry() {},
    };
    return renderToStaticMarkup(loaded.exports.AdminTasksView({ catalog }));
}

test('列表层标注冻结态：行内徽标 + 页首汇总，且不出现处置入口', () => {
    const html = renderTasksView([task(), task({ taskId: OTHER_ID, status: 'succeeded', lastError: null })]);

    assert.match(html, /上游结果未知 · 需人工核对/);
    assert.equal((html.match(/上游结果未知 · 需人工核对/g) || []).length, 1, '只有冻结那一行才带徽标');
    assert.match(html, /本页有 1 个任务的上游结果未知/);
    assert.match(html, /证据不足时保持冻结/);
    assert.match(html, /不自动重试、不自动退款、不改余额/);
    assert.doesNotMatch(html, /重试任务|结案|标记为失败/, '人工裁决是独立写链，本页不得给处置按钮');
});

test('没有冻结态时不渲染汇总条，普通失败行不标冻结', () => {
    const html = renderTasksView([
        task({ lastError: { text: 'PROVIDER_TIMEOUT', truncated: false } }),
        task({ taskId: OTHER_ID, status: 'succeeded', lastError: null }),
    ]);
    assert.doesNotMatch(html, /上游结果未知/);
    assert.doesNotMatch(html, /本页有 \d+ 个任务/);
    assert.match(html, /失败/, '普通失败仍按状态列呈现');
});

// 跨层门禁：服务端 SQL 正则与客户端判定必须同一口径，否则会出现"列表标了、筛选筛不到"。
test('服务端筛选正则与客户端判定口径一致（同一个码、同一种后缀）', () => {
    const { FROZEN_OUTCOME_CODE, FROZEN_OUTCOME_SQL } = require('../lib/server/adminTasksProjectionRead');
    // PostgreSQL ARE supports POSIX character classes and bracket alternatives; translate them for JS parity testing.
    const jsPattern = FROZEN_OUTCOME_SQL
        .replace('^[[:space:]]*', '^\\s*')
        .replace('([[:space:]:]|$)', '(?:\\s|:|$)');
    const sqlPattern = new RegExp(jsPattern);
    const samples = [
        [FROZEN_OUTCOME_CODE, true],
        [`${FROZEN_OUTCOME_CODE}: upstream 504`, true],
        [`${FROZEN_OUTCOME_CODE} upstream 504`, true],
        [`  ${FROZEN_OUTCOME_CODE}`, true],
        [`${FROZEN_OUTCOME_CODE}  : detail`, true],
        [`\t${FROZEN_OUTCOME_CODE}: upstream 504`, true],
        [`${FROZEN_OUTCOME_CODE}X`, false],
        [`${FROZEN_OUTCOME_CODE}_X`, false],
        ['PROVIDER_TIMEOUT', false],
    ];
    for (const [text, expected] of samples) {
        assert.equal(sqlPattern.test(text), expected, `SQL 正则判定 ${text}`);
        assert.equal(review.isFrozenOutcomeCode(text), expected, `客户端判定 ${text}`);
    }
    assert.equal(FROZEN_OUTCOME_CODE, review.FROZEN_OUTCOME_CODES[0], '两端必须指向同一个冻结码');
});

test('客户端只在启用核对范围时附带 review=frozen', async () => {
    const { loadAdminTasks } = require('../lib/adminTasksData');
    const envelope = {
        ok: true, error: null, requestId: 'req-1',
        data: { items: [], nextCursor: null },
        meta: {
            contractVersion: 'admin_tasks_read_v1', source: 'api', mock: false, writesAvailable: false,
            timeZone: 'UTC', requestId: 'req-1', asOf: '2026-12-01T01:00:00.000Z',
            capabilities: { tasksRead: true, providerCallsRead: false, taskActions: false },
        },
    };
    const urls = [];
    const fetcher = async url => { urls.push(String(url)); return { ok: true, json: async () => envelope }; };
    await loadAdminTasks({ review: 'frozen', fetcher });
    await loadAdminTasks({ review: 'all', fetcher });
    assert.match(urls[0], /review=frozen/);
    assert.doesNotMatch(urls[1], /review=/, '"全部"用不带参数表达，不发 review=all');
});
