'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { sql } = require('drizzle-orm');
const { drizzle } = require('drizzle-orm/node-postgres');
const { createAdminAnalyticsReadService } = require('../../lib/server/adminAnalyticsRead');
const { withAnalyticsHttp } = require('./admin-analytics-http-postgres.cjs');
const { seedVolume } = require('./admin-analytics-postgres-seed.cjs');

function planMetrics(raw) {
    const [report] = typeof raw === 'string' ? JSON.parse(raw) : raw;
    assert.ok(report?.Plan && Number.isFinite(report['Execution Time']));
    const plan = report.Plan;
    const stats = { executionMs: report['Execution Time'], planningMs: report['Planning Time'],
        sharedHitBlocks: plan['Shared Hit Blocks'] || 0, sharedReadBlocks: plan['Shared Read Blocks'] || 0,
        tempReadBlocks: plan['Temp Read Blocks'] || 0, tempWrittenBlocks: plan['Temp Written Blocks'] || 0,
        scannedRows: 0, sortNodes: 0, diskSortNodes: 0, peakSortMemoryKb: 0 };
    function visit(node) {
        if (node['Relation Name']) stats.scannedRows += ((node['Actual Rows'] || 0) + (node['Rows Removed by Filter'] || 0)) * (node['Actual Loops'] || 0);
        if (node['Sort Method']) {
            stats.sortNodes++;
            if (node['Sort Space Type'] === 'Disk') stats.diskSortNodes++;
            if (node['Sort Space Type'] === 'Memory') stats.peakSortMemoryKb = Math.max(stats.peakSortMemoryKb, node['Sort Space Used'] || 0);
        }
        for (const child of node.Plans || []) visit(child);
    }
    visit(plan);
    return stats;
}

async function measurePlan(pool, params) {
    const db = drizzle(pool);
    let plan;
    const service = createAdminAnalyticsReadService({ database: {
        transaction(fn, options) {
            return db.transaction(async tx => {
                let executed = 0;
                return fn({ async execute(statement) {
                    if (++executed !== 3) return tx.execute(statement);
                    // The first two statements keep the production timeout and clock; explain the identical parameterized ranking statement.
                    const result = await tx.execute(sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`);
                    plan = planMetrics(result.rows[0]?.['QUERY PLAN']);
                    return tx.execute(statement);
                } });
            }, options);
        },
    } });
    const dto = await service.read(params);
    assert.ok(plan);
    return { plan, dto };
}

async function checkAnalyticsPerformance(owner, pool, { database, runtimeRole }, record, cookie) {
    assert.match(database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    assert.equal(runtimeRole, database.replace(/^pt_acceptance_/, 'pt_runtime_'));
    assert.equal(typeof cookie, 'string');
    const { windows, counts } = await seedVolume(owner);
    const metrics = { counts, windows: { typical: [], dense: [], empty: [] } };
    try {
        await withAnalyticsHttp(pool, async request => {
            for (const name of ['typical', 'dense', 'empty']) {
                const [from, to] = windows[name];
                const query = new URLSearchParams({ from, to });
                const expectedTasks = { typical: counts.typicalTasks, dense: counts.denseTasks, empty: 0 }[name];
                for (let sample = 0; sample < 4; sample++) {
                    const { plan, dto } = await measurePlan(pool, query);
                    assert.equal(dto.totals.taskCount, String(expectedTasks));
                    const started = performance.now();
                    const response = await request({ query, cookie });
                    const requestMs = performance.now() - started;
                    assert.equal(response.status, 200);
                    assert.deepEqual(response.body.data.totals, dto.totals);
                    if (sample > 0) metrics.windows[name].push({ ...plan, requestMs });
                    assert.ok(plan.executionMs < 5000);
                }
            }
        });
    } catch (error) { record('volume-budget', 'failed', metrics); throw error; }
    record('volume-budget', 'passed', metrics);
}
module.exports = { checkAnalyticsPerformance, planMetrics };
