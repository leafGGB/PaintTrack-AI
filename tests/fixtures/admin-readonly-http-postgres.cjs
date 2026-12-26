'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { isIPv4 } = require('node:net');
const { isDeepStrictEqual } = require('node:util');
const { drizzle } = require('drizzle-orm/node-postgres');
const { createAdminSummaryHandler } = require('../../lib/server/adminSummaryHttp');
const { createAdminUsersHandlers } = require('../../lib/server/adminUsersHttp');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME, createSessionService } = require('../../lib/server/session');

const SUMMARY = '/api/admin/summary';
const USERS = '/api/admin/users';
const CREATED_AT = '2026-11-18T02:00:00.123456Z';
const IDENTITY = `SELECT current_database() AS db, current_user AS role, session_user AS login,
    host(inet_server_addr()) AS host, inet_server_port() AS port`;

// 响应或结构化日志偏离白名单时，断言只输出检查名称。
function expectEqual(actual, expected, label) {
    assert.ok(isDeepStrictEqual(actual, expected), label);
}

function readJson(text, label) {
    try { return JSON.parse(text); } catch { throw new Error(label); }
}

function safeDatabaseError(label, error) {
    const state = /^[A-Z0-9]{5}$/.test(error?.code ?? '') ? error.code : 'UNKNOWN';
    return new Error(`${label}（SQLSTATE ${state}）`);
}

async function checkWebPermissions(web) {
    const { rows: [acl] } = await web.query(`SELECT
        NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
            AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
            AND NOT has_schema_privilege(current_user,'public','CREATE') AS restricted_role,
        NOT has_column_privilege(current_user,'public.users','role','INSERT')
            AND NOT has_column_privilege(current_user,'public.users','role','UPDATE') AS restricted_user_role,
        NOT EXISTS (SELECT 1 FROM (VALUES ('public.credit_accounts'), ('public.credit_ledger_events')) AS t(name)
            WHERE has_table_privilege(current_user,t.name,'SELECT,DELETE,TRUNCATE')
               OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE')) AS ledger_read_only,
        NOT has_column_privilege(current_user,'public.credit_ledger_events','source_id','SELECT')
            AND NOT has_column_privilege(current_user,'public.credit_ledger_events','idempotency_key','SELECT')
            AND NOT has_column_privilege(current_user,'public.credit_ledger_events','actor','SELECT') AS restricted_ledger_fields,
        NOT has_function_privilege(current_user,'public.credit_grant(uuid,numeric,text,uuid)','EXECUTE')
            AND NOT has_function_privilege(current_user,
                'public.credit_charge_task_verified(uuid,uuid,uuid,jsonb,text,numeric,numeric,numeric)','EXECUTE') AS no_credit_writes
        FROM pg_roles r WHERE r.rolname=current_user`);
    expectEqual(acl, { restricted_role: true, restricted_user_role: true, ledger_read_only: true,
        restricted_ledger_fields: true, no_credit_writes: true }, 'Web 运行角色不符合基线权限');
}

async function seed(owner, { admin, user, similar }, sessions) {
    const passwordHash = `scrypt:32768:8:3:${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;
    const [queued, running, failed, lease] = Array.from({ length: 4 }, () => randomUUID());
    const taskType = 'image.generate';
    await owner.query(`INSERT INTO public.users(id,email,password_hash,email_verified_at,role,created_at)
        VALUES ($1,$2,$7,$8,'admin',$8), ($3,$4,$7,$8,'user',$8), ($5,$6,$7,NULL,'user',$8)`,
    [admin.id, admin.email, user.id, user.email, similar.id, similar.email, passwordHash, CREATED_AT]);
    for (const session of Object.values(sessions)) {
        await owner.query(`INSERT INTO public.auth_sessions(user_id,token_hash,auth_level,created_at,expires_at,revoked_at,mfa_verified_at)
            VALUES ($1,$2,$3,now()-interval '2 hours',
                now()+CASE WHEN $4::text='expired' THEN interval '-1 hour' ELSE interval '2 hours' END,
                CASE WHEN $4='revoked' THEN now()-interval '1 hour' END,
                CASE WHEN $3='mfa' THEN now()-interval '1 hour' END)`,
        [session.userId, session.digest, session.level, session.state]);
    }
    await owner.query(`INSERT INTO public.generation_tasks
        (id,owner_id,task_type,payload,status,idempotency_key,request_fingerprint,lease_token,lease_expires_at,worker_id,completed_at)
        VALUES ($1,$4,$5,'{}','queued','fixture:' || $1::uuid::text,repeat('a',64),NULL,NULL,NULL,NULL),
               ($2,$4,$5,'{}','running','fixture:' || $2::uuid::text,repeat('b',64),$6,now()+interval '1 hour','fixture-admin-readonly',NULL),
               ($3,$4,$5,'{}','failed','fixture:' || $3::uuid::text,repeat('c',64),NULL,NULL,NULL,now())`,
    [queued, running, failed, user.id, taskType, lease]);
    const storagePrefix = `fixture-admin-readonly/${randomUUID()}/`;
    await owner.query(`INSERT INTO public.assets(id,owner_id,media_type,mime_type,size_bytes,storage_key,status,deleted_at)
        VALUES (gen_random_uuid(),$1,'image','image/png',42,$2 || 'ready','ready',NULL),
               (gen_random_uuid(),$1,'image','image/png',42,$2 || 'deleted','deleted',now()),
               (gen_random_uuid(),$1,'image',NULL,NULL,NULL,'pending',NULL),
               (gen_random_uuid(),$1,'image',NULL,NULL,NULL,'uploading',NULL),
               (gen_random_uuid(),$1,'image',NULL,NULL,NULL,'failed',NULL)`, [user.id, storagePrefix]);
    await owner.query(`INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths)
        VALUES ($1,93,7), ($2,40,0)`, [user.id, admin.id]);
    const events = [];
    const sourceIds = [];
    for (const [index, amount] of [10, 20, 30, 15, 25, 40].entries()) {
        const id = randomUUID();
        const source = randomUUID();
        const createdAt = `2026-11-18T02:00:0${index === 5 ? 6 : index}.000Z`;
        await owner.query(`INSERT INTO public.credit_ledger_events
            (id,user_id,kind,credit_tenths,source_type,source_id,idempotency_key,actor,created_at)
            VALUES ($1,$2,'grant',$3,'manual',$4,'grant:manual:' || $4::uuid::text,'admin',$5)`,
        [id, index === 5 ? admin.id : user.id, amount, source, createdAt]);
        sourceIds.push(source);
        if (index < 5) events.unshift({ id, kind: 'grant', amountTenths: String(amount),
            taskId: null, task: null, sourceType: 'manual', createdAt });
    }
    const reserveId = randomUUID();
    const createdAt = '2026-11-18T02:00:05.000Z';
    await owner.query(`INSERT INTO public.credit_ledger_events
        (id,user_id,task_id,kind,credit_tenths,source_type,source_id,idempotency_key,actor,created_at)
        VALUES ($1,$2,$3,'reserve',7,'task',$3,'reserve:' || $3::uuid::text,'system',$4)`,
    [reserveId, user.id, queued, createdAt]);
    await owner.query(`INSERT INTO public.credit_reservations(task_id,user_id,credit_tenths,reserve_event_id,created_at)
        VALUES ($1,$2,7,$3,$4)`, [queued, user.id, reserveId, createdAt]);
    events.unshift({ id: reserveId, kind: 'reserve', amountTenths: '7', taskId: queued,
        task: { id: queued, taskType, status: 'queued' }, sourceType: 'task', createdAt });
    return { recentLedger: events.slice(0, 5), privateValues: [passwordHash, storagePrefix, ...sourceIds,
        ...Object.values(sessions).flatMap(({ token, digest }) => [token, digest])] };
}

async function withAdminHttp(db, run) {
    let active;
    let inFlight;
    let origin;
    const server = createServer((incoming, outgoing) => {
        // 仅接受本夹具当前正在等待的请求。故障开关仅保存在进程内。
        const probe = active;
        if (!probe || incoming.method !== 'GET' || incoming.url !== probe.path ||
            incoming.headers['x-request-id'] !== probe.id) {
            outgoing.writeHead(404).end();
            return;
        }
        active = null;
        inFlight = (async () => {
            const query = (kind, statement) => {
                probe[kind] += 1;
                if (kind === 'businessReads' && probe.businessReads === probe.failAt) {
                    probe.injected += 1;
                    const error = new Error(probe.canary);
                    error.code = 'XX000';
                    return Promise.reject(error);
                }
                // Drizzle 的 PgRaw 是惰性 thenable。转成单个 Promise，供 handler 和收尾共用。
                const pending = Promise.resolve(db.execute(statement));
                probe.pending.push(pending);
                return pending;
            };
            const sink = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (...args) => probe.logs.push({ level, args })]));
            const options = {
                environment: { APP_BASE_URL: origin, NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' },
                database: { execute: statement => query('businessReads', statement) },
                session: () => createSessionService({ database: { execute: statement => query('sessionReads', statement) }, sink }),
                sink,
            };
            try {
                const request = new Request(origin + incoming.url, { method: incoming.method, headers: incoming.headers });
                const { pathname } = new URL(request.url);
                const users = createAdminUsersHandlers(options);
                const response = pathname === SUMMARY ? await createAdminSummaryHandler(options)(request)
                    : pathname === USERS ? await users.list(request)
                        : pathname.startsWith(`${USERS}/`) && pathname.split('/').length === 5
                            ? await users.detail(request, pathname.slice(USERS.length + 1)) : new Response(null, { status: 404 });
                // Promise.all 失败时，其余业务查询可能仍在运行。
                await Promise.allSettled(probe.pending);
                const body = Buffer.from(await response.arrayBuffer());
                outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(body);
            } catch {
                await Promise.allSettled(probe.pending);
                if (!outgoing.headersSent) outgoing.writeHead(500).end();
                else outgoing.destroy();
            }
        })();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;
    try {
        await run(async (path, { cookie, headers, failAt, canary } = {}) => {
            const probe = { id: randomUUID(), path, failAt, canary, sessionReads: 0, businessReads: 0,
                injected: 0, pending: [], logs: [] };
            active = probe;
            try {
                const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(10000),
                    headers: { origin, 'x-request-id': probe.id, ...(cookie ? { cookie } : {}), ...headers } });
                const body = await response.text();
                return { probe, response, body };
            } catch {
                throw new Error('管理员只读回环 HTTP 请求失败');
            } finally {
                active = null;
            }
        });
    } finally {
        await new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        });
        await inFlight;
    }
}

function checkTransport(result, status, reads, injected, label) {
    const { response, probe } = result;
    assert.equal(response.status, status, `${label} HTTP 状态`);
    assert.ok(response.headers.get('cache-control') === 'no-store' &&
        response.headers.get('vary')?.toLowerCase().split(/,\s*/).includes('cookie'), `${label} 私有缓存头`);
    assert.ok(!response.headers.has('set-cookie'), `${label} 意外签发会话`);
    expectEqual([probe.sessionReads, probe.businessReads, probe.injected], [...reads, injected], `${label} 查询计数`);
}

function checkError(result, { status, code, service, reads, injected = 0 }, label) {
    checkTransport(result, status, reads, injected, label);
    const { probe, response } = result;
    assert.ok(response.headers.get('x-request-id') === probe.id, `${label} 请求标识`);
    expectEqual(readJson(result.body, `${label} 错误正文格式`),
        { error: { code, message: 'Request failed', requestId: probe.id } }, `${label} 错误正文`);
    const [entry] = probe.logs;
    assert.ok(probe.logs.length === 1 && entry.level === (status >= 500 ? 'error' : 'warn') &&
        entry.args.length === 1 && typeof entry.args[0] === 'string', `${label} 日志条数或级别`);
    const { timestamp, environment, ...fields } = readJson(entry.args[0], `${label} 日志格式`) ?? {};
    assert.ok(typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)) &&
        environment === (process.env.NODE_ENV || 'development'), `${label} 日志元数据`);
    expectEqual(fields, { service, event: 'request.rejected', errorCode: code, requestId: probe.id }, `${label} 日志字段`);
}

function checkSuccess(result, businessReads, privateValues, label) {
    checkTransport(result, 200, [1, businessReads], 0, label);
    assert.equal(result.probe.logs.length, 0, `${label} 意外日志`);
    assert.ok(privateValues.every(value => !result.body.includes(value)), `${label} 正文含内部值`);
    const body = readJson(result.body, `${label} 正文格式`);
    assert.ok(body?.requestId === result.probe.id && Object.keys(body).length === 2 &&
        Object.hasOwn(body, 'data'), `${label} 响应外层字段`);
    return body.data;
}

async function checkAdminReadonlyHttp(ownerClient, webPool, { database, runtimeRole }, record) {
    const suffix = /^pt_acceptance_([a-z0-9]+_[a-f0-9]{6})$/.exec(database)?.[1];
    assert.ok(suffix && runtimeRole === `pt_runtime_${suffix}`, '需要匹配的隔离验收数据库与 Web 运行角色');
    const { rows: [owner] } = await ownerClient.query(IDENTITY);
    assert.ok(owner.db === database && owner.role !== runtimeRole && owner.login !== runtimeRole &&
        (owner.host === '::1' || (isIPv4(owner.host) && owner.host.startsWith('127.'))) && owner.port === 5433,
        '准备身份必须连接 5433 上匹配的回环验收数据库');
    const web = await webPool.connect();
    let readTransaction = false;
    try {
        const { rows: [runtime] } = await web.query(IDENTITY);
        assert.ok(runtime.db === database && runtime.role === runtimeRole && runtime.login === runtimeRole &&
            runtime.host === owner.host && runtime.port === owner.port, 'Web 实际连接身份不匹配');
        await checkWebPermissions(web);
        record('真实 PG｜隔离目标、Web 会话身份及账务列级权限', 'passed');

        const tag = randomUUID();
        // The seed keeps microseconds for pagination, while the public DTO uses milliseconds.
        const createdAt = new Date(CREATED_AT).toISOString();
        const account = (name, role, emailVerified) => ({ id: randomUUID(), email: `${tag}-${name}@example.test`,
            role, emailVerified, createdAt });
        const admin = account('admin', 'admin', true);
        const user = account('user', 'user', true);
        const similar = { ...account('user-extra', 'user', false), email: `extra-${user.email}` };
        const session = (userId, level = 'password', state = 'active') => {
            const token = randomBytes(32).toString('base64url');
            return { userId, level, state, token, digest: tokenDigest(token), cookie: `${COOKIE_NAME}=${token}` };
        };
        const sessions = { user: session(user.id), second: session(user.id), expired: session(user.id, 'password', 'expired'),
            revoked: session(user.id, 'password', 'revoked'), passwordAdmin: session(admin.id), mfa: session(admin.id, 'mfa') };
        await ownerClient.query('BEGIN');
        let fixture;
        try {
            await ownerClient.query("SET LOCAL statement_timeout = '5s'");
            const { rows: [empty] } = await ownerClient.query(`SELECT NOT EXISTS (SELECT 1 FROM public.users)
                AND NOT EXISTS (SELECT 1 FROM public.generation_tasks) AND NOT EXISTS (SELECT 1 FROM public.assets) AS ok`);
            assert.ok(empty.ok, '管理员只读专项需要尚无业务数据的隔离库');
            fixture = await seed(ownerClient, { admin, user, similar }, sessions);
            // 保留合成种子供验收取证。账本不可变触发器保持启用。
            await ownerClient.query('COMMIT');
        } catch (error) {
            await ownerClient.query('ROLLBACK').catch(() => {});
            if (error instanceof assert.AssertionError) throw error;
            throw safeDatabaseError('管理员只读种子准备失败', error);
        }

        await web.query('BEGIN READ ONLY');
        readTransaction = true;
        await web.query("SET LOCAL statement_timeout = '5s'");
        const detailPath = `${USERS}/${user.id}`;
        await withAdminHttp(drizzle(web), async request => {
            const mfa = { cookie: sessions.mfa.cookie };
            const exactPath = `${USERS}?${new URLSearchParams({ email: ` ${user.email.toUpperCase()} ` })}`;
            const expectedSummary = { actor: { id: admin.id, role: 'admin' }, counts: { users: 3, activeTasks: 2, activeAssets: 4 } };
            const expectedList = { users: [user], nextCursor: null };
            const expectedDetail = { user, activeSessionCount: 2,
                credits: { availableTenths: '93', frozenTenths: '7', unitVersion: 'credit_tenths_v1' }, recentLedger: fixture.recentLedger };
            const routes = [
                { label: '总览', path: SUMMARY, service: 'admin-summary', code: 'ADMIN_SUMMARY_UNAVAILABLE', reads: 3, failAt: 1, data: expectedSummary },
                { label: '用户列表', path: exactPath, service: 'admin-users', code: 'ADMIN_USERS_UNAVAILABLE', reads: 1, failAt: 1, data: expectedList },
                { label: '用户详情', path: detailPath, service: 'admin-users', code: 'ADMIN_USER_DETAIL_UNAVAILABLE', reads: 4, failAt: 3, data: expectedDetail },
            ];
            const denials = [
                { label: '匿名', status: 401, code: 'UNAUTHENTICATED', authReads: 0 },
                { label: '过期会话', status: 401, code: 'UNAUTHENTICATED', authReads: 1, options: { cookie: sessions.expired.cookie } },
                { label: '撤销会话', status: 401, code: 'UNAUTHENTICATED', authReads: 1, options: { cookie: sessions.revoked.cookie } },
                { label: '普通用户', status: 403, code: 'FORBIDDEN', authReads: 1, options: { cookie: sessions.user.cookie } },
                { label: '密码级管理员', status: 403, code: 'MFA_REQUIRED', authReads: 1, options: { cookie: sessions.passwordAdmin.cookie } },
                { label: '异源 Origin', status: 403, code: 'ORIGIN_REJECTED', authReads: 0,
                    options: { ...mfa, headers: { origin: 'https://admin-fixture.invalid' } } },
                { label: '跨站 Fetch Metadata', status: 403, code: 'ORIGIN_REJECTED', authReads: 0,
                    options: { ...mfa, headers: { 'sec-fetch-site': 'cross-site' } } },
            ];
            for (const route of routes) {
                for (const { label, status, code, authReads, options } of denials) {
                    checkError(await request(route.path, options), { status, code, service: route.service, reads: [authReads, 0] },
                        `${route.label} ${label}`);
                }
                expectEqual(checkSuccess(await request(route.path, mfa), route.reads, fixture.privateValues, route.label),
                    route.data, `${route.label} 数据投影`);
            }
            record('回环 HTTP＋真实 PG｜三条 GET 的身份、跨站拒绝、零业务读取及 MFA 正向投影', 'passed');

            const noMatch = `${USERS}?${new URLSearchParams({ email: `${tag}-use@example.test` })}`;
            expectEqual(checkSuccess(await request(noMatch, mfa), 1, fixture.privateValues, '非完整邮箱'),
                { users: [], nextCursor: null }, '邮箱搜索不匹配近似值');
            const expectedUsers = [admin, user, similar].sort((a, b) => a.id > b.id ? -1 : 1);
            let cursor = null;
            for (const [index, expected] of expectedUsers.entries()) {
                const path = `${USERS}?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
                const page = checkSuccess(await request(path, mfa), 1, fixture.privateValues, '同时间戳用户分页');
                expectEqual(Object.keys(page).sort(), ['nextCursor', 'users'], '列表分页字段');
                expectEqual(page.users, [expected], '同时间戳分页顺序或成员不匹配');
                cursor = page.nextCursor;
                assert.ok(index < expectedUsers.length - 1 ? typeof cursor === 'string' && cursor.length > 0 : cursor === null,
                    '列表分页边界');
            }
            for (const [id, businessReads] of [['not-a-uuid', 0], [randomUUID(), 1]]) {
                checkError(await request(`${USERS}/${id}`, mfa), { status: 404, code: 'NOT_FOUND',
                    service: 'admin-users', reads: [1, businessReads] }, '用户详情 404');
            }
            record('回环 HTTP＋真实 PG｜精确邮箱、同时间戳分页、详情 404 和读取边界', 'passed');

            for (const route of routes) {
                const marker = `synthetic-db-error-${randomUUID()}`;
                const canary = `postgresql://fixture:${marker}@127.0.0.1/synthetic; SELECT private_column; ${sessions.mfa.token}`;
                const failure = await request(route.path, { ...mfa, failAt: route.failAt, canary });
                checkError(failure, { status: 503, code: route.code, service: route.service, reads: [1, route.reads], injected: 1 },
                    `${route.label} 注入故障`);
                const outputs = [failure.body, ...failure.probe.logs.flatMap(entry => entry.args)];
                const forbidden = [marker, 'postgresql://', 'SELECT private_column', ...fixture.privateValues];
                assert.ok(outputs.every(output => forbidden.every(value => !output.includes(value))), `${route.label} 故障输出泄露内部值`);
                expectEqual(checkSuccess(await request(route.path, mfa), route.reads, fixture.privateValues, `${route.label} 故障后复查`),
                    route.data, `${route.label} 故障后数据投影`);
            }
            record('受控故障注入｜三条 GET 各注入一次，验证脱敏 503、结构化日志和故障后复查', 'passed');
        });
    } finally {
        let rollbackError;
        if (readTransaction) {
            try { await web.query('ROLLBACK'); } catch (error) {
                rollbackError = safeDatabaseError('Web 只读事务回滚失败', error);
            }
        }
        web.release(rollbackError);
        if (rollbackError) throw rollbackError;
    }
}

module.exports = { checkAdminReadonlyHttp };
