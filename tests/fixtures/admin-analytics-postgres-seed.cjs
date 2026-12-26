'use strict';
const assert = require('node:assert/strict');
const id = (group, n) => `10000000-0000-4000-800${group}-${String(n).padStart(12, '0')}`;
const email = n => `analytics-${n}@example.test`;
const { randomBytes } = require('node:crypto');
const hash = '1'.repeat(64);
const fixturePasswordHash = () => `scrypt:32768:8:3:${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;
const correct = ['2025-01-01T00:00:00Z', '2025-02-01T00:00:00Z'];
const windows = { typical: ['2025-04-01T00:00:00Z', '2025-05-02T00:00:00Z'],
    dense: ['2025-06-01T00:00:00Z', '2025-07-02T00:00:00Z'], empty: ['2025-08-01T00:00:00Z', '2025-09-01T00:00:00Z'] };
const model = n => `fixture-model-${n}`;
const counts = (taskCount, succeededTaskCount) => ({ taskCount: String(taskCount), succeededTaskCount: String(succeededTaskCount) });

async function transaction(owner, work) {
    await owner.query('BEGIN');
    try { const result = await work(); await owner.query('COMMIT'); return result; }
    catch (error) { await owner.query('ROLLBACK'); throw error; }
}

async function dimensions(owner, start, end) {
    for (let n = start; n <= end; n++) {
        const media = n % 2 ? 'image' : 'video';
        await owner.query('INSERT INTO public.users(id,email,password_hash,email_verified_at) VALUES ($1,$2,$3,now())', [id(1, n), email(n), fixturePasswordHash()]);
        await owner.query('INSERT INTO public.credit_accounts(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [id(1, n)]);
        await owner.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,catalog_version)
            VALUES ($1,$2,$2,$3,jsonb_build_array($4::text),3)`, [id(2, n), model(n), media, `${media}.generate`]);
    }
}

async function seedCorrectness(owner) {
    const before = '2024-12-31T23:59:59.999999Z';
    const last = '2025-01-31T23:59:59.999999Z';
    await transaction(owner, async () => {
        await dimensions(owner, 1, 14);
        let seq = 0;
        async function task({ user, m = user, time = correct[0], kind = 'normal', version = 1, settleAt, amount = '7.00' }) {
            const media = m % 2 ? 'image' : 'video';
            const type = `${media}.generate`;
            const uid = id(1, user);
            const tid = id(3, ++seq);
            const snapshot = kind === 'missing' ? null : JSON.stringify({ snapshotVersion: kind === 'unsupported' ? 2 : 1,
                catalogVersion: version, logicalModelVersion: version, logicalModelId: kind === 'invalid' ? 42 : model(m),
                capabilitySnapshot: { operation: type, mediaType: media } });
            await owner.query(`INSERT INTO public.generation_tasks(id,owner_id,task_type,payload,status,result,created_at,completed_at,
                idempotency_key,request_fingerprint,logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash)
                VALUES ($1,$2,$3,'{}','succeeded','{}',$4,$4,$5,$6,$7,$8,$9,$10)`,
            [tid, uid, type, time, `fixture-${seq}`, hash, snapshot ? id(2, m) : null, snapshot,
                snapshot ? (kind === 'unsupported' ? 2 : 1) : null, snapshot ? hash : null]);
            if (settleAt) await owner.query(`INSERT INTO public.credit_ledger_events(user_id,task_id,kind,credit_tenths,source_type,source_id,idempotency_key,actor,created_at)
                VALUES ($1::uuid,$2::uuid,'settle',$3::numeric,'task',$2::uuid,'settle:' || ($2::uuid)::text,'system',$4::timestamptz)`,
            [uid, tid, amount, settleAt]);
        }
        await task({ user: 1, settleAt: correct[0] });
        await task({ user: 1, time: last, version: 2, settleAt: last });
        for (let user = 2; user <= 11; user++) await task({ user });
        for (const kind of ['missing', 'unsupported', 'invalid']) await task({ user: 12, kind });
        // Four microsecond boundaries for task creation and independent settlement time.
        await task({ user: 14, time: before, settleAt: before });
        await task({ user: 14, time: correct[1], settleAt: correct[1] });
        await task({ user: 13, time: before, settleAt: last, amount: '9223372036854775807' });
        await task({ user: 13, time: before, settleAt: correct[0], amount: '9223372036854775807' });
        await task({ user: 13, time: before, settleAt: '2025-02-03T00:00:00Z', amount: '7' });
    });
    const rank = (n, size) => ({ ...counts(size, size), logicalModelPk: id(2, n), logicalModelId: model(n) });
    const user = (n, size) => ({ ...counts(size, size), userId: id(1, n), email: email(n), profileAvailable: true, settledTenths: n === 1 ? '14' : '0' });
    const total = '18446744073709551628';
    return { query: new URLSearchParams({ from: correct[0], to: correct[1] }),
        settlementOnlyQuery: new URLSearchParams({ from: '2025-02-02T00:00:00Z', to: '2025-02-04T00:00:00Z' }),
        settlementOnlyUser: { ...user(13, 0), settledTenths: '7' }, expected: {
        models: [rank(1, 2), ...Array.from({ length: 9 }, (_, i) => rank(i + 2, 1))],
        users: [user(12, 3), user(1, 2), ...Array.from({ length: 8 }, (_, i) => user(i + 2, 1))],
        totals: { ...counts(15, 15), settledTenths: total, modelCount: '11', userCount: '13' },
        unclassified: { ...counts(3, 3), reasons: { missing_route: counts(1, 1), unsupported_version: counts(1, 1), invalid_identity: counts(1, 1) } },
    } };
}

async function seedVolume(owner) {
    await transaction(owner, async () => {
        await owner.query("SET LOCAL TIME ZONE 'UTC'");
        await dimensions(owner, 101, 140);
        for (let start = 1; start <= 100000; start += 5000) {
            await owner.query(`WITH src AS (
                SELECT g, 101+(g%40) AS u, CASE WHEN g%5<3 THEN 101 ELSE 101+((g/5)%40) END AS m,
                    CASE WHEN g<=20000 THEN '2025-04-01'::timestamptz WHEN g<=90000 THEN '2025-06-01'::timestamptz
                         ELSE '2025-03-01'::timestamptz END + (g%27)*interval '1 day' AS ts
                FROM generate_series($1::int,$2::int) g
            )
                INSERT INTO public.generation_tasks(id,owner_id,task_type,payload,status,result,created_at,completed_at,idempotency_key,
                    request_fingerprint,logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash)
                SELECT ('10000000-0000-4000-8004-'||lpad(g::text,12,'0'))::uuid,
                    ('10000000-0000-4000-8001-'||lpad(u::text,12,'0'))::uuid,
                    CASE WHEN m%2=1 THEN 'image.generate' ELSE 'video.generate' END,'{}','succeeded','{}',ts,ts,'volume-'||g,$3,
                    ('10000000-0000-4000-8002-'||lpad(m::text,12,'0'))::uuid,
                    jsonb_build_object('snapshotVersion',1,'logicalModelId','fixture-model-'||m,'logicalModelVersion',1,
                    'capabilitySnapshot',jsonb_build_object('operation',CASE WHEN m%2=1 THEN 'image.generate' ELSE 'video.generate' END,
                    'mediaType',CASE WHEN m%2=1 THEN 'image' ELSE 'video' END)),1,$3
                FROM src`, [start, start + 4999, hash]);
            // Separate statements so the ledger ownership trigger can see the inserted task rows.
            await owner.query(`INSERT INTO public.credit_ledger_events(user_id,task_id,kind,credit_tenths,source_type,source_id,idempotency_key,actor,created_at)
                SELECT t.owner_id,t.id,'settle',7,'task',t.id,'settle:'||t.id::text,'system',t.created_at
                FROM generate_series($1::int,$2::int) g JOIN public.generation_tasks t
                ON t.id=('10000000-0000-4000-8004-'||lpad(g::text,12,'0'))::uuid WHERE g%2=0`, [start, start + 4999]);
        }
    });
    await owner.query('ANALYZE public.generation_tasks, public.credit_ledger_events, public.users');
    const { rows: [observed] } = await owner.query(`SELECT count(*)::int AS tasks,
        count(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::int AS "typicalTasks",
        count(*) FILTER (WHERE created_at >= $3 AND created_at < $4)::int AS "denseTasks"
        FROM public.generation_tasks WHERE idempotency_key LIKE 'volume-%'`, [...windows.typical, ...windows.dense]);
    const { rows: [ledger] } = await owner.query(`SELECT count(*)::int AS settles,
        count(*) FILTER (WHERE e.created_at >= $1 AND e.created_at < $2)::int AS "typicalSettles",
        count(*) FILTER (WHERE e.created_at >= $3 AND e.created_at < $4)::int AS "denseSettles"
        FROM public.credit_ledger_events e JOIN public.generation_tasks t ON t.id=e.task_id
        WHERE t.idempotency_key LIKE 'volume-%' AND e.kind='settle'`, [...windows.typical, ...windows.dense]);
    assert.deepEqual(observed, { tasks: 100000, typicalTasks: 20000, denseTasks: 70000 });
    assert.deepEqual(ledger, { settles: 50000, typicalSettles: 10000, denseSettles: 35000 });
    return { windows, counts: { ...observed, ...ledger } };
}
module.exports = { fixturePasswordHash, seedCorrectness, seedVolume };
