const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildResumeWorkerEnvironment, makeWorkerConnection, parseLocalDatabaseUrl, resolveVideoResumeParameters } = require('../scripts/resume-trial-worker');

test('resume worker builds an isolated minimum-role URL without exposing credentials', () => {
    const admin = 'postgresql://postgres:admin%40secret@127.0.0.1:5433/postgres';
    const url = new URL(makeWorkerConnection(
        admin,
        'pt_local_auth_ci_3e61e34c3897',
        'pt_local_worker_ci_3e61e34c3897',
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ));
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.port, '5433');
    assert.equal(url.pathname, '/pt_local_auth_ci_3e61e34c3897');
    assert.equal(url.username, 'pt_local_worker_ci_3e61e34c3897');
    assert.equal(url.password, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
    assert.equal(url.search, '');
    assert.deepEqual(parseLocalDatabaseUrl(url.href), {
        database: 'pt_local_auth_ci_3e61e34c3897',
        hex: '3e61e34c3897',
        databaseUrl: url.href,
    });
});

test('video resume rejects missing task parameters before environment construction', () => {
    assert.throws(() => buildResumeWorkerEnvironment({}, {
        ownerId: 'owner', databaseUrl: 'postgres://worker:new@127.0.0.1:5433/db',
        assetRoot: 'C:/repo/.local-assets', credentialFile: 'C:/secrets/provider.credential',
        permitId: 'current-permit', taskId: '50780f58-d3d6-46db-840a-d576b4880cac',
        queries: 97, downloads: 0, model: 'minimax-h3-f', isVideo: true,
    }), /videoParameters are required/);
});

test('video resume accepts payload without resolution/aspect when the operator declares the original ones', () => {
    // 真实目标任务 50780f58 的 payload 只有 durationMs/fps；清晰度与比例靠操作者按原任务声明。
    const resolved = resolveVideoResumeParameters({
        payload: { durationMs: 4000, fps: 24 },
        snapshotModel: 'minimax-h3-f',
        model: 'minimax-h3-f',
        resolution: '480p',
        aspectRatio: '16:9',
    });
    assert.equal(resolved.ok, true);
    assert.deepEqual({ ...resolved.parameters }, {
        model: 'minimax-h3-f', durationMs: 4000, fps: 24, resolution: '480p', aspectRatio: '16:9',
    });
});

test('video resume fails closed on missing, conflicting or unverified parameters', () => {
    const base = {
        payload: { durationMs: 4000, fps: 24 },
        snapshotModel: 'minimax-h3-f',
        model: 'minimax-h3-f',
        resolution: '480p',
        aspectRatio: '16:9',
    };
    assert.match(resolveVideoResumeParameters({ ...base, resolution: '' }).error, /--resolution/);
    assert.match(resolveVideoResumeParameters({ ...base, aspectRatio: '' }).error, /--aspect-ratio/);
    assert.match(resolveVideoResumeParameters({ ...base, model: '' }).error, /模型名/);
    assert.match(resolveVideoResumeParameters({ ...base, snapshotModel: 'other-model' }).error, /路由快照/);
    assert.match(resolveVideoResumeParameters({ ...base, payload: { durationMs: 8000, fps: 24 } }).error, /4 秒 \/ 24 FPS/);
    assert.match(resolveVideoResumeParameters({ ...base, payload: { durationMs: 4000, fps: 30 } }).error, /4 秒 \/ 24 FPS/);
    assert.match(resolveVideoResumeParameters({
        ...base, payload: { durationMs: 4000, fps: 24, resolution: '720p' },
    }).error, /payload 记录不一致/);
    assert.match(resolveVideoResumeParameters({
        ...base, payload: { durationMs: 4000, fps: 24, aspectRatio: '9:16' },
    }).error, /payload 记录不一致/);
    assert.equal(resolveVideoResumeParameters({
        ...base, payload: { durationMs: 4000, fps: 24, resolution: '480p', aspectRatio: '16:9' },
    }).ok, true);
});

test('password rotation utility is a separate no-worker, no-provider command', () => {
    const source = fs.readFileSync(path.join(__dirname, '../scripts/rotate-resume-worker-password.js'), 'utf8');
    const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
    assert.equal(packageJson.scripts['trial:rotate-resume-worker'], 'node scripts/rotate-resume-worker-password.js');
    assert.match(source, /ALTER ROLE/);
    assert.match(source, /current_user AS username, current_database\(\) AS database/);
    assert.doesNotMatch(source, /child_process|\bfork\s*\(|https?:\/\//);
    assert.doesNotMatch(source, /writeFile|console\.log\(password|stdout\.write\(`[^`]*\$\{password\}/);
    assert.ok(source.indexOf("call.status !== 'accepted'") < source.indexOf('ALTER ROLE'));
    assert.ok(source.indexOf('task.status !== \'queued\'') < source.indexOf('ALTER ROLE'));
});

test('resume worker environment strips admin/runtime credentials and pins this permit', () => {
    const environment = buildResumeWorkerEnvironment({
        LOCAL_DATABASE_ADMIN_URL: 'postgres://admin:secret@127.0.0.1:5433/postgres',
        DATABASE_URL: 'postgres://web:secret@127.0.0.1:5433/db',
        MIGRATION_DATABASE_URL: 'postgres://migration:secret@127.0.0.1:5433/db',
        PAINTTRACK_TRIAL_SUBMISSIONS: '1',
        PAINTTRACK_TRIAL_QUERIES: '60',
        PAINTTRACK_TRIAL_DOWNLOADS: '2',
        PAINTTRACK_TRIAL_PERMIT_ID: 'old-permit',
    }, {
        ownerId: 'owner', databaseUrl: 'postgres://worker:new@127.0.0.1:5433/db',
        assetRoot: 'C:/repo/.local-assets', credentialFile: 'C:/secrets/provider.credential',
        permitId: 'current-permit', taskId: '50780f58-d3d6-46db-840a-d576b4880cac',
        queries: 97, downloads: 0, model: 'minimax-h3-f', isVideo: true,
        videoParameters: { durationMs: 4000, fps: 24, resolution: '480p', aspectRatio: '16:9' },
    });
    assert.equal(environment.LOCAL_DATABASE_ADMIN_URL, undefined);
    assert.equal(environment.DATABASE_URL, undefined);
    assert.equal(environment.MIGRATION_DATABASE_URL, undefined);
    assert.equal(environment.PAINTTRACK_TRIAL_SUBMISSIONS, '0');
    assert.equal(environment.PAINTTRACK_TRIAL_QUERIES, '97');
    assert.equal(environment.PAINTTRACK_TRIAL_DOWNLOADS, '0');
    assert.equal(environment.PAINTTRACK_TRIAL_PERMIT_ID, 'current-permit');
    assert.equal(environment.PAINTTRACK_TRIAL_RESUME_TASK_ID, '50780f58-d3d6-46db-840a-d576b4880cac');
    assert.equal(environment.PAINTTRACK_VIDEO_MODEL, 'minimax-h3-f');
    assert.equal(environment.PAINTTRACK_VIDEO_DURATION_MS, '4000');
    assert.equal(environment.PAINTTRACK_VIDEO_FPS, '24');
    assert.equal(environment.PAINTTRACK_VIDEO_RESOLUTION, '480p');
    assert.equal(environment.PAINTTRACK_VIDEO_ASPECT_RATIO, '16:9');
});

test('下载预算只在显式给出时透传，缺省不替操作者放宽超时', () => {
    const base = {
        ownerId: 'owner', databaseUrl: 'postgres://worker:new@127.0.0.1:5433/db',
        assetRoot: 'C:/repo/.local-assets', credentialFile: 'C:/secrets/provider.credential',
        permitId: 'current-permit', taskId: '50780f58-d3d6-46db-840a-d576b4880cac',
        queries: 25, downloads: 0, model: 'minimax-h3-f', isVideo: true,
        videoParameters: { durationMs: 4000, fps: 24, resolution: '480p', aspectRatio: '16:9' },
    };
    const withoutBudget = buildResumeWorkerEnvironment({}, base);
    assert.equal(withoutBudget.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS, undefined);

    const withBudget = buildResumeWorkerEnvironment({ PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS: ' 170000 ' }, base);
    assert.equal(withBudget.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS, '170000');
});
