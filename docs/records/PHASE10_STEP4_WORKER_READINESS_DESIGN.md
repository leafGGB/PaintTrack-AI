# 阶段 10 · PT-WF-READINESS Worker readiness 门禁设计

**状态：**设计契约已转为 `0053` readiness 迁移配套、schema/owner、journal/snapshot、离线契约测试和真实隔离 PostgreSQL fixture。离线 `workflowWorkerReadiness` 5/5、`databaseLifecycle` 15/15、`creditFoundation` 47/47 通过；报告 `.workbuddy/database-acceptance-my2qwyix_f4938c.json` 在全新随机 loopback PostgreSQL 库上通过 owner/ACL、SQL 生命周期、代表性路由/能力门禁、revoke、人工设置过期后的拒绝与清理、显式 `failed` 终态专项。该数据库专项跳过了验收 Worker 子进程，不能替代 #102 或完整 §8.2 矩阵。

**2026-12-26 授权切片：**§6 第 2 项已实现为显式管理员入口 `grantWorkflowReadinessPermissions`，仅有离线证据（readiness 10/10，相关回归合计 72/72）。Web 只拿 `admit`，Worker 拿 `register`/`mark_ready`/`heartbeat`/`begin_draining`/`stop`/`fail`/`claim_gate`，可选 cleanup 只拿 `expire_stale`；`revoke` 保留给受控 owner 操作，不授普通 Worker 运行身份。不授任何 readiness 直表权限。授权尚未挂入启动器或应用到数据库。

**2026-12-26 可信 Worker 生命周期切片：**§6 第 3–4 项及第 7 项的 Worker 收尾已接入显式可信宿主，生命周期 13/13、十组定向离线 188/188。普通停机用数据库时钟计算排空截止，轮换传入可信宿主截止时间；心跳故障停止领取，按原租约放弃并尝试一次 `fail`。探针在注册前失败不写虚假终态；本地撤销 Provider gate 不调用 owner 专用 SQL `revoke`。未连接数据库、未接默认启动器或生产对象存储探针；第 5–6 项由下条接续。

**2026-12-26 提交/领取事务门禁切片：**§6 第 5–6 项已接线并通过离线回归（门禁与宿主三组 61/61、相邻十五组合计 272/272）。首次正式提交先查重放，再在模型锁内让 `admit` 校验精确路由和完整 V1 能力，通过后才读价格与写入；已有键重放不重验 readiness。领取锁定候选后须收到 `claim_gate` 单行严格 `true` 才写租约；拒绝回滚同事务内已执行的过期回收，只有回收而没有候选时仍可提交。允许显式本地开发护栏下固定合成身份的 V1 Mock 例外；数据库目录 `mock`、普通 `mockOnly` 与历史 NULL 路由都不构成工作流豁免。隔离持久化 fixture 已适配，但未执行；完整 §8.2、启动器授权和生产存储仍待，不得视为已可接入真实模型执行。

**2026-12-26 #103 实际授权及事务专项：**独立报告 `.workbuddy/database-acceptance-my3zraz0_6e2677.json` 顶层及八项专项 `passed`。在全新回环 PostgreSQL 16.15 上，使用实际管理员入口（不是夹具手写 readiness GRANT），验证 ACL、无直表权及 owner 成员撤回；数据库目录 Mock 走正式门禁，覆盖未就绪零写入、就绪首次原子提交、停止后重放零增量、两连接单租约、领取提交前回滚和门禁拒绝回滚同事务过期回收。夹具直接调用提交服务与队列，不启动 Worker 子进程或 Provider；旧持久化 fixture 未跑。该证据不表示默认启动器、实际宿主或生产对象存储已接通。

**2026-12-26 本地对象存储探针切片：**`probeLocalObjectStore(objectStore)` 复用将用于归档的同一存储实例；以私有 ACL 在 `internal/workflow-readiness/<UUID>` 写 16 个随机字节，读回校验同键同字节，要求删除严格返回 `true`、复读严格返回 `null`。任何失败返回 `false`，只尽力清理本次键；清理成功不改变失败结果，清理也失败则可能留下合成对象。真实临时目录和替身 bootstrap 下的可信宿主契约通过定向 27/27、扩展 139/139，失败不进入 bootstrap、不发布就绪。该证据只补 §6 的本地存储探针验证，不证明实际进程的目标存储权限、生产探针或完整 §8.2，未接启动器。

**2026-12-26 普通工作流显式启动入口（仅设计）：**§6.1–6.4 定义独立启动模式、管理员授权窗口、可信输入、归档探针、进程接管与分层验收。现有队列的 readiness 路由过滤并非工作流专用，显式入口不得直接沿用这个范围；目录查询与 Worker 列级 ACL 尚未逐列证实。本文没有实现启动器接线或开展运行时验收；接续与授权只看总体计划 §10.4。

**适用范围：**普通 Web 内置工作流 V1，固定契约为 `input.text → model.image.generate → output.asset`，固定执行能力为单模型、单张 `image.generate`、`qualityTier: '1k'`、`outputCount: 1`。

**当前安全边界：**本设计阶段不打开 `PAINTTRACK_CHARGED_SUBMISSION`，不读取 Provider 凭据，不启动真实 Worker/Provider，不连接既有业务 PostgreSQL，不提交任务，不产生费用，不部署生产环境。下文定义设计契约；已在隔离 PostgreSQL 取证的范围以上述状态和报告为准，不能视为业务库或产品运行时现状。

---

## 1. 要解决的问题

当前 Worker 有两层“在线”概念，但都不足以成为收费提交门禁：

1. `generation_tasks.worker_id / lease_token / lease_expires_at` 只证明某一条任务租约，不能证明 Worker 进程整体存活、路由正确、Provider 能力正确或对象存储可用。
2. `trustedWorkflowWorker.js` 与 `worker/index.js` 中的 `ready` 只是内存生命周期状态，进程退出后没有数据库事实，Web 提交也无法原子地观察它。

因此需要把以下事实持久化，并由数据库在提交与领取时直接裁决：

```text
Worker 实例身份
+ 部署/实例版本
+ 固定 image.generate/1k 路由快照
+ Provider instance/model/config/credential/binding/adapter 版本
+ 数据库与对象存储探针
+ 能力快照
+ 数据库时钟下的心跳租约
```

目标不是保证 Worker 永远不会在提交后崩溃；目标是保证“提交时确有一个能够执行这条精确路由的 Worker readiness”，并让失效、撤销和排空立即阻止新的提交与领取。提交后 Worker 崩溃仍由现有任务租约、失败/恢复和未知 Provider 语义处理。

---

## 2. 总体决策

### 2.1 readiness 是“实例 + 精确路由”的事实

readiness 不能只按 `worker_id` 判断在线。每一条 active readiness 必须绑定：

- `worker_id`：宿主分配的稳定实例标识；
- `worker_instance_version`：部署版本或镜像/构建版本；
- `task_type`：V1 固定为 `image.generate`；
- `logical_model_pk` 与 `logical_model_id`；
- 完整 `route_snapshot`、`route_snapshot_version`、`route_snapshot_hash`；
- `provider_instance_id`、`provider_config_version`、`credential_ref_version`；
- `provider_model_id`、`binding_id`、`binding_version`；
- `adapter_type`、`adapter_version`、`upstream_model_name`、`operation_profile`；
- `capability_snapshot`：至少证明 `image.generate`、`image`、`1k`、单输出；
- `database_probe` 与 `object_store_probe`：只保存结果摘要，不保存凭据、不保存对象内容。

Worker 只能领取与 readiness 行逐字段匹配的任务。提交侧不能接受客户端传入 readiness ID 或能力声明；这些值必须由服务端可信路由解析器和 Worker 宿主生成。

### 2.2 readiness 表是独立边界

新增独立表 `workflow_worker_readiness`，由专用 owner 角色持有。Web、Worker、cleanup 均不获得该表的直接读写权限，只通过固定 `SECURITY DEFINER` 窄函数访问。

建议专用 owner 名称：

```text
pt_worker_readiness_owner_<md5(current_database())前16位>
```

不要复用 Web、Worker 或 ledger owner 的表级权限。Worker 需要的是注册/心跳/状态变更/领取判定函数；Web 只需要提交前“是否存在匹配 ready 行”的函数；cleanup 只需要可选的过期扫尾函数。

### 2.3 PostgreSQL 是唯一时间来源

所有 readiness 时间判据使用：

```sql
pg_catalog.clock_timestamp()
```

不使用 Node.js 本机时间，不使用异步清理及时运行作为安全前提。即使没有 cleanup 进程，以下判据也必须立即失败：

```sql
state = 'ready'
AND lease_expires_at > pg_catalog.clock_timestamp()
AND revoked_at IS NULL
AND route snapshot 完全匹配
AND capability snapshot 满足 V1 固定能力
AND database_probe.status = 'ready'
AND object_store_probe.status = 'ready'
```

`state='ready'` 但租约已过期的旧行可以暂时保留为历史记录；所有门禁必须把它当作不可用，并在读路径上按需标记为 `expired`。异步过期扫尾只是维护，不是门禁依赖。

### 2.4 提交与领取必须使用等价判据

提交与领取不各写一套“差不多”的条件。下一步实现时应提供同一组内部 SQL predicate 或同一组 SECURITY DEFINER 函数：

- 提交：`workflow_worker_readiness_admit(...)` 选择任意匹配且有效的 `ready` 行，并在当前事务内锁住该行；
- 领取：`workflow_worker_readiness_claim_gate(...)` 要求传入的 `readiness_id` 精确匹配同一完整快照和能力，且状态仍为有效 `ready`；
- 两者共享状态、TTL、快照、能力、探针字段的判断，不允许提交侧只查 `worker_id`、领取侧只查 `state`。

---

## 3. 表结构契约

迁移目标文件为 `drizzle/0053_workflow_worker_readiness.sql`；实现时必须同步 `lib/server/db/schema.js` 和 `drizzle/meta/_journal.json`，但本设计阶段不创建或登记迁移。

### 3.1 逻辑字段

| 字段 | 类型/约束 | 语义 |
| --- | --- | --- |
| `id` | `uuid` PK | readiness 实例 ID；每次 Worker 启动新建，不跨进程复用 |
| `worker_id` | `text NOT NULL` | 宿主稳定实例身份，长度 1–128 |
| `worker_instance_version` | `text NOT NULL` | 部署/构建版本，不能用可变目录描述替代 |
| `task_type` | `text NOT NULL` | V1 必须为 `image.generate` |
| `logical_model_pk` | `uuid NOT NULL` FK | 快照对应的逻辑模型主键 |
| `logical_model_id` | `text NOT NULL` | 快照对应的逻辑模型逻辑 ID |
| `route_snapshot_version` | `integer NOT NULL` | 必须为正整数 |
| `route_snapshot_hash` | `text NOT NULL` | 64 位小写 SHA-256 字符串 |
| `route_snapshot` | `jsonb NOT NULL` | 完整执行边界，不允许只存摘要 |
| `provider_instance_id` | `uuid NOT NULL` FK | Provider 实例 |
| `provider_config_version` | `integer NOT NULL` | 必须为正整数 |
| `credential_ref_version` | `integer NOT NULL` | 必须为正整数；不保存 secret 内容 |
| `provider_model_id` | `uuid NOT NULL` FK | Provider 模型 |
| `binding_id` | `uuid NOT NULL` FK | 逻辑模型到 Provider 模型的绑定 |
| `binding_version` | `integer NOT NULL` | 必须为正整数 |
| `adapter_type` | `text NOT NULL` | 适配器类别 |
| `adapter_version` | `text NOT NULL` | 适配器版本，不能硬编码为目录外的默认值 |
| `upstream_model_name` | `text NOT NULL` | 上游模型名 |
| `operation_profile` | `text NOT NULL` | V1 为 `image.generate` |
| `capability_snapshot` | `jsonb NOT NULL` | 固定能力快照，必须是 object |
| `database_probe` | `jsonb NOT NULL` | DB 探针结果摘要，必须是 object |
| `object_store_probe` | `jsonb NOT NULL` | 对象存储探针结果摘要，必须是 object |
| `heartbeat_interval_ms` | `integer NOT NULL` | Worker 使用的心跳间隔 |
| `lease_ttl_seconds` | `integer NOT NULL` | readiness 租约 TTL |
| `state` | `text NOT NULL` | 状态机值，见 §4 |
| `last_heartbeat_at` | `timestamptz NOT NULL` | 最近一次数据库心跳时间 |
| `lease_expires_at` | `timestamptz NOT NULL` | 数据库时钟下的租约失效时间 |
| `ready_at` | `timestamptz` | 首次进入 ready 的时间 |
| `drain_deadline` | `timestamptz` | draining 最晚完成时间 |
| `revoked_at` | `timestamptz` | 显式撤销时间 |
| `stopped_at` | `timestamptz` | 正常停止时间 |
| `expired_at` | `timestamptz` | 发现自然过期的时间 |
| `failed_at` | `timestamptz` | 启动/探针/运行失败时间 |
| `failure_code` | `text` | 固定错误码，不存供应商原文或 secret |
| `created_at` | `timestamptz NOT NULL` | 创建时间 |
| `updated_at` | `timestamptz NOT NULL` | 最后状态/心跳更新时间 |

### 3.2 约束与索引

迁移必须至少包含：

- `state IN ('starting','ready','draining','stopped','revoked','expired','failed')`；
- `task_type = 'image.generate'`（V1 readiness 不为其他任务类型预留隐式通道）；
- 所有版本字段为正整数；
- route snapshot 为 object，capability/probe snapshot 为 object；
- `route_snapshot_hash ~ '^[0-9a-f]{64}$'`；
- active 状态（`starting/ready/draining`）必须有 `lease_expires_at`；terminal 状态必须不能继续通过门禁；
- `credential_ref_version` 只存版本号，不存 credential 内容；
- partial unique index：同一 `worker_id` 不能同时拥有两条 active readiness；
- `(state, lease_expires_at)` 索引，支持过期判定和可选扫尾；
- `(task_type, logical_model_pk, route_snapshot_version, route_snapshot_hash, state, lease_expires_at)` 索引，支持提交/领取匹配；
- `created_at`/`updated_at` 索引或等价历史查询索引。

不要在表上授予 `SELECT` 给 Web 或 Worker。表 owner 以外的访问全部走函数。

### 3.3 能力快照的 V1 形状

能力快照不是客户端输入，下一步由可信 Worker 宿主依据固定探针参数生成并做严格校验。V1 最小形状为：

```json
{
  "taskType": "image.generate",
  "mediaType": "image",
  "operation": "image.generate",
  "qualityTiers": ["1k"],
  "outputCount": 1,
  "inputAssets": []
}
```

`database_probe` 与 `object_store_probe` 至少要有：

```json
{
  "status": "ready",
  "probeVersion": 1,
  "checkedAtSource": "postgresql.clock_timestamp"
}
```

不得把 Provider secret、对象存储签名、原始图片字节、数据库连接串写入任一 snapshot。

---

## 4. 状态机与转换

### 4.1 状态语义

| 状态 | 是否可提交 | 是否可领取新任务 | 是否可续 readiness | 语义 |
| --- | --- | --- | --- | --- |
| `starting` | 否 | 否 | 仅允许启动完成流程 | 已注册但探针/Provider/目录检查未完成 |
| `ready` | 是 | 是 | 是 | 租约有效、路由与能力完全匹配 |
| `draining` | 否 | 否 | 是，直到 drain deadline | 不再接新任务，只允许完成已领取任务 |
| `stopped` | 否 | 否 | 否 | 正常停止或排空完成 |
| `revoked` | 否 | 否 | 否 | 显式撤销，旧 Worker 不能恢复 |
| `expired` | 否 | 否 | 否 | TTL 自然失效，旧 Worker 不能续租 |
| `failed` | 否 | 否 | 否 | 启动、探针或运行失败 |

### 4.2 允许的转换

```text
register                 → starting
starting + probes_ok    → ready
starting + probe_fail   → failed
ready + begin_drain     → draining
ready + revoke          → revoked
ready + stop            → stopped
ready + ttl_elapsed     → expired
draining + revoke       → revoked
draining + stop         → stopped
draining + ttl_elapsed  → expired
draining + deadline     → stopped
```

`stopped/revoked/expired/failed` 是终态。任何终态都不能回到 `ready`；Worker 重启必须建立新的 readiness 行和新的 `id`。数据库函数必须拒绝状态回退。

### 4.3 心跳与 TTL

V1 默认值：

```text
heartbeat_interval_ms = 10_000
lease_ttl_seconds      = 30
```

规则：

- `heartbeat_interval_ms` 必须小于 `lease_ttl_seconds * 1000 / 2`；
- 生产宿主可显式指定，但不能在数据库中使用 0 或负数；
- 心跳更新 `last_heartbeat_at = clock_timestamp()`；
- `ready` 心跳将 `lease_expires_at` 延至 `clock_timestamp() + ttl`；
- `draining` 心跳只能延至 `LEAST(clock_timestamp() + ttl, drain_deadline)`；
- 已过期、已撤销或非 active 状态的心跳必须失败关闭，不能“顺手复活”；
- 发现过期时可在同一函数内将状态置为 `expired`，但门禁不能依赖该 UPDATE 成功；
- 进程异常退出不需要 cleanup 才能失效：下一次提交、领取或心跳都直接按 TTL 拒绝。

### 4.4 排空、撤销和异常退出

- `draining` 立即从提交/领取 predicate 排除；当前任务仍可通过任务 lease 和 readiness heartbeat 完成；
- 到达 `drain_deadline` 后，Worker 不得继续续 readiness。若当前任务无法在 deadline 前完成，任务 heartbeat/执行路径应按既有规则放弃任务，不能伪报成功；
- `revoke` 立即使 readiness 失效，且不删除历史行；Worker 后续心跳、领取、提交结果若需要 readiness 写权都必须失败；
- `failed` 用于已创建 readiness 但启动探针/Provider gate/运行收尾失败的显式结果；异常进程没有机会写 `failed` 时，TTL 仍提供安全失效；
- 旧 readiness 行不可被新 Worker 复用。新 Worker 使用不同 `id`，同一 `worker_id` 的旧 active 行须先进入终态，partial unique index 防止双活。

---

## 5. 窄函数契约

函数名以下划线形式给出，实际实现必须固定参数类型，避免重载歧义；全部 `REVOKE ALL FROM PUBLIC`。

### 5.1 Worker 生命周期函数

1. `workflow_worker_readiness_register(...)`
   - 只允许 Worker 角色执行；
   - 接收完整 route/capability/probe snapshot、Worker identity 和 TTL；
   - 创建 `starting` 行并返回 `readiness_id`；
   - 如果同一 `worker_id` 已存在 active 行，返回固定冲突 `WORKFLOW_WORKER_READINESS_ALREADY_ACTIVE`；
   - 不读取 secret，不从环境变量补字段。

2. `workflow_worker_readiness_mark_ready(uuid readiness_id)`
   - 只允许 Worker 角色执行；
   - 只允许 `starting → ready`；
   - 在 DB 时钟下写 `ready_at`、`last_heartbeat_at`、`lease_expires_at`；
   - 调用前的数据库/对象存储/Provider 探针必须已由宿主完成并以摘要传入 register；函数只接受已验证的固定形状。

3. `workflow_worker_readiness_heartbeat(uuid readiness_id)`
   - 只允许 Worker 角色执行；
   - `ready` 续 TTL，`draining` 不得超过 deadline；
   - 过期、撤销、停止、失败时固定拒绝，不得复活；
   - 返回当前 state、lease expiry 和 drain deadline，供宿主更新内存控制。

4. `workflow_worker_readiness_begin_draining(uuid readiness_id, timestamptz drain_deadline)`
   - 只允许 `ready → draining`；
   - `drain_deadline` 必须晚于数据库当前时刻；
   - 不接受新任务，不影响已经持有的任务 lease。

5. `workflow_worker_readiness_stop(uuid readiness_id, text reason_code)`
   - 允许 `starting/ready/draining → stopped`；
   - 置空或冻结 lease，使后续门禁失败；
   - 正常关闭使用固定 reason code，不记录自由文本。

6. `workflow_worker_readiness_revoke(uuid readiness_id, text reason_code)`
   - 允许 Worker 宿主/运维受控入口执行；
   - 任何非终态 → `revoked`；
   - 不删除历史行，不允许旧 Worker 再续租。

7. `workflow_worker_readiness_fail(uuid readiness_id, text failure_code)`
   - 允许 `starting/ready/draining → failed`；
   - `failure_code` 只能是大写固定码，供应商原文留在本机脱敏诊断，不写 readiness 表。

### 5.2 提交门禁函数

`workflow_worker_readiness_admit(task_type, logical_model_pk, route_snapshot_version, route_snapshot_hash, route_snapshot, capability_snapshot)`：

- 只允许 Web/charged submission runtime 角色 `EXECUTE`；
- 不接受 owner、价格、credit 或客户端 readiness ID；
- 仅匹配 `state='ready'`、TTL 未过期、探针 ready、完整 route snapshot 和能力 snapshot 相等的行；
- 多个匹配 Worker 时任意选择一行；不选 draining；
- 使用 `FOR UPDATE` 或等价锁把所选 readiness 保持到当前提交事务结束，防止 revoke/drain 在“检查 → INSERT → credit reservation”之间插队；
- 返回 `readiness_id` 只用于审计/诊断，不需要暴露给前端；
- 找不到匹配行时抛固定错误 `WORKFLOW_WORKER_READINESS_UNAVAILABLE`（HTTP 503），调用方不得插入任务、报价、冻结或 workflow run。

**重要：**幂等重放分支不重新要求 ready。已有任务只读重放原报价/冻结/run，不创建新任务、不重新报价、不改变原受理事实。预查询、路由解析失败或 readiness 函数失败时，未知数据库状态不得自动重提。

### 5.3 领取门禁函数

`workflow_worker_readiness_claim_gate(readiness_id, task_id, task_type, logical_model_pk, route_snapshot_version, route_snapshot_hash, route_snapshot, capability_snapshot)`：

- 只允许 Worker 角色 `EXECUTE`；
- 必须匹配指定 readiness 行，不允许按 worker_id 猜测；
- 只允许 `state='ready'` 且 TTL 有效；
- 逐项匹配任务的 task type、logical model、snapshot version/hash/full JSON 和 capability snapshot；
- 领取事务中与 `SELECT ... FOR UPDATE SKIP LOCKED` 同一事务运行；
- 失效返回固定内部码：`WORKER_READINESS_EXPIRED`、`WORKER_READINESS_REVOKED`、`WORKER_READINESS_ROUTE_MISMATCH`；不能退回不带 readiness 的旧领取路径。

`draining` 永远不能通过该函数领取新任务。当前已领取任务的执行只依赖任务 lease 与 readiness heartbeat；readiness heartbeat 失败时复用现有 Worker 放弃/失败语义。

### 5.4 过期扫尾函数

可选函数：`workflow_worker_readiness_expire_stale(integer p_limit)`。

- 只给 cleanup 或受控运维角色 `EXECUTE`；
- 使用 `clock_timestamp()` 把 active 且 TTL 已过的行标记为 `expired`；
- 不得删除 readiness 历史；
- 即使该函数完全没有运行，提交/领取门禁也必须正确拒绝过期行。

---

## 6. 运行时接线顺序

本设计之后的实现按以下顺序，不跨步打开收费：

1. **迁移与 schema**：创建 `0053` 表、约束、索引、owner 和窄函数；登记 journal；补 `schema.js`。
2. **权限**：在 `runtimePermissions.js` 增加 readiness 函数签名探针和最小 EXECUTE 授权；Web 只拿 admit，Worker 只拿生命周期/claim，cleanup 只拿 expire；不授 readiness 表 SELECT。
3. **可信 Worker**：`bootstrapWorker` 在数据库启动探针、固定目录/Provider gate、对象存储探针完成后 register → mark_ready；`onHostLifecycle` 暴露 readiness control，而不再只暴露内存 `getState`。
4. **心跳**：`runWorkerProcess` 或 Worker 宿主按 10s/30s 默认值续 readiness；任何 readiness heartbeat 失败都停止领取并触发现有任务放弃/失败路径。
5. **任务领取**：`createWorker` 给 `claimNextTask` 传 `readinessId`；`taskQueue.js` 在任务选择与租约写入事务中调用 claim gate；旧任务 `route_snapshot IS NULL` 的 Mock 兼容路径保持原有范围，但不允许普通可信工作流通过无 readiness 的旧路径。
6. **收费提交**：`chargedSubmission.submitWorkflow()` 在 route 已解析、模型已锁定后、任务 INSERT 和 `credit_charge_task_verified` 之前调用 admit；没有 ready 时返回明确 503，不能回落普通任务 handler；replay 分支保留原语义。
7. **生命周期收尾**：正常 stop 写 `stopped`，drain 写 `draining` 后 stop，显式撤销写 `revoked`，启动/探针失败写 `failed`；finally 中先撤销 readiness，再关闭 Provider gate、secret boundary 和数据库池。

`workflowGate(environment)` 仍只负责特殊宿主/收费开关/目录开关等静态门禁；不能把一个事务外的“有无 ready”池查询塞进它来替代 `submitWorkflow()` 内的原子 gate。否则会出现 gate 通过、事务内 readiness 失效的竞态。

> **以现有宿主实现为准（取代上面第 3、7 项的早期收尾表述）：**目录在宿主构造时解析，对象存储在 `host.run()` 中且先于 bootstrap；bootstrap 才建立 Provider gate、执行 `SELECT 1` 并注册。注册前失败没有 readiness 行；只有已取得 ID 才尝试 `stop` 或 `fail`。运营撤销与常规 Worker 收尾分开，Worker 关闭本地 Provider gate 不调用 SQL `revoke`。

<a id="workflow-local-launch-design"></a>

### 6.1 显式本地启动入口（配置传递与内容已离线验证，父子进程未接线）

**部署文件契约（2026-12-26，离线）：**`PAINTTRACK_WORKFLOW_WORKER_CONFIG_PATH` 指向运维方提供的普通本地文件；拒绝最终路径为链接、超过 16 KiB、非法 UTF-8/JSON、重复键及未知字段。仅允许以下五个顶层键：

| 字段 | 约束 |
| --- | --- |
| `logicalModelId` | 单一逻辑模型 ID，沿用工作流 V1 的小写标识格式。 |
| `workerInstanceVersion` | 部署版本，沿用可信宿主的标识符格式；不是进程实例 ID。 |
| `descriptor` | 仅 `providerInstanceId`、`credentialRef`、正安全整数 `credentialVersion`、`adapterType`、`baseUrl`、`upstreamModel`。只支持 `myvigna-image`；端点须为 HTTPS `/v1`，默认或 443 端口，无用户信息、查询、片段。只放凭据引用与版本，不放秘密。 |
| `approvedBindings` | 恰好一个对象，字段与 `descriptor` 完全相同且逐字段相等；不接受候选列表或回退绑定。 |
| `expectedWorkflowRoute` | 仅 `{ version, hash }`；正安全整数版本、64 位小写十六进制 hash。只验格式，不重算 hash 或查询目录。 |

复用 Provider 的纯绑定校验；非法输入统一报 `LOCAL_WORKFLOW_WORKER_CONFIG_INVALID`，不回显路径或内容；合法输入仍报 `LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED`，不创建目录池、不读凭据、不发 IPC 就绪。十组串行离线 121/121，仅合成临时配置与替身。描述和批准项来自同一文件，匹配只验证内部一致性；文件/父目录的可信来源、归属与实际 ACL 仍需部署侧保证，本加载器不充当签名或外部批准验证。

> **2026-12-26 前序配置传递切片：**`scripts/local-workflow-worker.js` 用显式参数构造子环境，子入口再次校验：开发标志、现存 IPC 通道、数值回环 `:5433` 的隔离库 Worker 专用身份、绝对归档根与 `PAINTTRACK_WORKFLOW_WORKER_CONFIG_PATH`。只复制有限系统键；不继承其他数据库身份、Provider 凭据、旧 Mock/试跑/收费开关或 Node 注入选项。六组离线 81/81（七个新增用例），含 VM 入口替身；父启动器不调用此模块，合法配置仍在 `LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED` 停止。不加载文件、验证文件归属或批准绑定，不连接目录和归档，不发送就绪消息。下段为前序父启动器停点。

> **实施停点（2026-12-26）：**下文保留原设计目标。#17 已静态核对目录查询四表 10/7/10/5 列均由 Worker 现有源码授权覆盖，未用目标身份查询。#18 首批离线实现已接 `expectedWorkflowRoute` 与 `workflowOnly`：候选与过期回收共用作用域，保留 `claim_gate` 的事务及回滚边界。定向 55/55、九组串行 161/161，五个代码/测试文件语法通过。父启动器准备已接：显式选项只允许全新随机 `--fresh` 目标，拒绝旧档组合或目标撞名；迁移及基础授权后，同目标库窄授权严格返回 `true` 且管理员关闭成功才到 `LOCAL_WORKFLOW_WORKER_CHILD_NOT_WIRED`。五组串行离线 103/103；没有在真实数据库执行此启动器。独立子进程、实际目录/归档实例注入、IPC 及取消回收仍待；当前执行卡见[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

- **选项与范围。** 拟用 `--workflow-worker` 显式选择本地普通 Web 工作流 V1 Worker。无此选项时，默认启动、`--worker` 及其环境别名、`--trusted-image` 和受控试跑保持原样；显式模式与这些 Worker 模式及合成路由开关互斥，冲突在迁移、授权及 spawn 前拒绝。不新增代理能力请求头，不把入口标志读成「就绪」，也不自动打开收费、结算、清理或目录开关。既有收费/结算/目标库组合校验一律保留。首轮只设计将来用全新随机回环目标、数据库目录中唯一合成绑定和禁外连替身验证；不继承旧特殊宿主环境或试跑许可。
- **范围必须加在队列读写前。** 现有 `taskQueue.js` 的匹配条件是 `非工作流 OR route_snapshot_hash 匹配`，同路由普通 `image.generate` 任务仍可能被选择，过期回收也复用该范围。为新入口新增显式的工作流专用队列范围：必须同时具有工作流标记、固定任务类型、精确已批准路由/版本/hash ，并必须传入格式正确、与批准路由一致的 readiness ID/hash；范围同时用于候选选择和过期租约回收，不能等领取后再丢弃。是否仍在线以事务内门禁为准，不新增事务外探测；只有回收没有候选时仍保留既有提交语义。非工作流、历史 NULL 快照、其他路由和本地合成旁路不进入此入口；`claim_gate` 仍在锁候选后的同一事务里裁决完整能力与租约。此范围只对显式入口生效，不收窄旧通用可信宿主或普通 Worker 的行为。初版不加载历史路由列表；要接管旧路由，必须另起与旧任务快照精确匹配的就绪实例，不静默改路由或换凭据。

### 6.2 授权、可信输入及就绪时序

1. **父进程校验 → 迁移 → 授权。** 先在纯配置层检查互斥选项、显式目标/角色及必需输入。现有 `scripts/local-registration.js` 在迁移后、`projectionAdmin.end()` 前已有旧 workflow 授权窗口；显式模式在同一目标库完成既有基础授权后，调用 `grantWorkflowReadinessPermissions(projectionAdmin, { webRole, workerRole, ownerRole, migrationRole, ... })`。复用固定签名/owner/迁移锁检查；仅当该调用返回严格 `true` 且管理员连接成功关闭，才允许 spawn。整套缺失（`false`）、部分安装、ACL/角色/目标错配、连接关闭失败均中止，不降级为旧模式。Web 仅 `admit`，Worker 仅七个生命周期/领取函数，不授 readiness 直表、owner 成员或 SQL `revoke`。探针和 TTL 门禁不依赖 cleanup；首轮不授 `expire_stale`，后续若启用只给独立 cleanup 身份。正常停机不撤持久函数授权；后续进程失败不承诺回滚已完成的迁移或授权事务，也不自动清理隔离资源。
2. **子进程配置按名单分发。** 父进程只把最小 Worker 数据库身份、绝对归档存储根和经验证的启动配置引用交给独立普通工作流进程。可信部署配置固定一个 `logicalModelId`、部署版本、批准绑定及精确预期路由版本/hash；实例 ID 每个进程新发，不从 HTTP、任务 payload、动态 UI 选项或任意父环境继承。Worker 侧加载批准描述和独立 `secretResolver`，只按匹配的配置及凭据引用版本解析；首轮替身不得读取真实凭据、外连或发真实请求。管理员、owner、迁移、Web、结算和 cleanup 的连接信息不进入 Worker；真实凭据也不进入父进程参数、Web 环境、IPC、日志或快照。
3. **解析目录 → 探针 → 注册。** Worker 用同一目标库的自身运行身份，通过 `createDbModelCatalog({ pool })` 仅解析该逻辑模型，并让正式 resolver 核对目录路由与预期版本/hash、绑定/凭据版本和固定 V1 能力；无行、权限不足、错配、旧快照均失败关闭。宿主构造阶段已经读取目录，不是后续 `SELECT 1`；目录池由调用方持有、限时并在所有退出路径关闭。**源码覆盖已核对、目标 ACL 未证**：四表查询引用的列已逐项对照现有 Worker 源码授权；仍须在后续隔离角色下执行实际查询取证。若现有授权不足则停并另提最小只读投影方案，不临时加 SELECT、不用 Web 或管理员身份代查。然后构造实际将服务归档的本地对象存储，向 `createTrustedWorkflowWorker` 显式注入 `probeLocalObjectStore`；只有同一实例严格通过私有写/读/删/复读才进入 bootstrap。再由 bootstrap 执行本地 Provider gate、数据库 `SELECT 1`，最后 `register → mark_ready → 心跳和对宿主发布就绪`。探针失败在注册前终止，不造 `failed` 行，也不发 IPC 就绪。
4. **启动协调不接管产品门禁。** 只接受本次受管 Worker IPC 通道的固定无敏感数据的就绪事件，且只能由宿主 `onReady`（在 `mark_ready` 成功后）发出。父进程先等待内部 Next 就绪，再启动受管 Worker；两者均已就绪且存活才开放该本地入口。Next 与 Worker 分别设启动期限，避免冷启动耗尽 Worker 的探针预算。IPC 不替代数据库事实，不给 HTTP 注入就绪头；之后每笔新工作流仍由事务内的 `admit` 和 `claim_gate` 裁决。同键重放不重验 readiness；本地入口关闭期间是传输不可用，而不是修改重放业务语义。

### 6.3 启动失败、退出与接管

- **启动中取消。** 父进程在 spawn 时立即挂接 error、exit、IPC disconnect 与启动期限；失效先关闭入口并锁定终止状态，迟到消息不能复开。子进程在第一次异步目录/存储操作前就安装取消入口，逐阶段检查取消并限制 I/O 等待；取消后不得再启动下一阶段、发布就绪或开始领任务。现有 `host.stop()` 在取得就绪控制前返回 `false`，不能独自处理启动取消；如取消与 `register`/`mark_ready` 重叠且系统已收到 readiness ID，使用现有进程收尾路径尝试终态化。未收到 ID（包括提交结果不明）不猜测或直表补写，由 TTL 兜底。目录查询、探针或存储清理卡住时，父进程按有界宽限升级到强制终止，仅回收本轮受管进程树并等待退出；超时参数与 Windows 回收行为由实现和进程测试固定，不能无限等。
- **已就绪退出。** 收到本轮停机、Worker 退出（含退出码 0 或 signal）、IPC 断开或 Next 失败时，当前模式先停止对外接收新请求；已有事务仍由数据库门禁串行裁决。正常停止交给 Worker 走 `begin_draining`、完成或按现有租约放弃在途任务，再尝试 `stop`；运行失败走 `fail`。有 readiness ID 才尝试终态写入，随后关闭本地 Provider gate、秘密边界和连接池；终态写入失败不重试、不复活、不调用 SQL `revoke`。父进程只负责管理本轮子进程，不代跑 SQL 生命周期、不自动重启 Worker 或重提任务。硬退出、连接断开与终态写入之间可能仍存在未过期行；同一启动器关闭入口可阻止新流量，其他客户端仍以数据库时钟及 TTL 判定，不能承诺强杀后全局瞬时失效。
- **接管与未知结果。** 重启后使用新实例身份和新 readiness 行；既有任务由任务租约管理，只允许精确匹配原快照的实例接管。`unknown` 继续冻结，不由启动器自动重提或换 Provider。探针尽力清理只针对本次随机私有键；底层一直不可用时可能留合成对象，不扩大删除范围。

### 6.4 实施顺序与证据边界

| 小步 | 判据 | 不证明 |
| --- | --- | --- |
| 当前：设计与只读核对 | 授权时序、进程/领取边界、未证前置与文档一致；无运行变更 | 任何新增运行能力 |
| 候选：显式入口最小实现＋离线回归（另行授权） | 无标志路径不变；模式冲突、目标/授权 `false` 或异常在 spawn 前拒绝；环境白名单和凭据隔离；同一存储实例；工作流专用候选与回收范围；探针、启动竞态、退出和回收故障注入 | 目标库列级 ACL、真实子进程/产品 HTTP 或生产对象存储 |
| 隔离产品路径（再授权） | 全新随机回环库与角色，禁外连的数据库目录绑定；运行身份实际目录查询和目标文件根探针；启动真实本地宿主及 HTTP，验证首单及重放、拒绝零写入、排空、自然 TTL、并发和精确快照接管、`unknown` 不重提；SQL 部分引用 §8.2 已有报告不重复冒充 | 生产部署、真实凭据/上游、真实收费和生产存储 |

既有两轮 #103 是隔离 SQL/事务证据，27/27 与 139/139 是本地探针证据；本次不重跑或升级它们。真实 Provider、生产身份/存储、收费与部署均另立授权，不随新入口开启。

---

## 7. 并发与故障策略

### 7.1 多 Worker 同一路由

- 允许多个 `ready` Worker 同时绑定同一 route snapshot；不设 leader，不做单点选主；
- 每次提交由 `admit` 任意选一个匹配行并锁定至提交事务结束；
- 每次领取由任务行 `FOR UPDATE SKIP LOCKED` + 指定 readiness gate 双重保护；
- 一个 Worker draining 或过期不影响同路由其它 ready Worker；所有同路由 readiness 失效后，新提交立即 503，新领取返回空/内部 readiness 失效，不伪造执行；
- 新 Worker 必须注册新 readiness 行，不能修改旧行的路由或能力。

### 7.2 Worker 崩溃

1. 旧 readiness 不再 heartbeat；数据库时钟下 TTL 到期，门禁立即失败；
2. 已领取任务仍由任务租约和 `recoverExpiredTasks()` 管理；
3. 新 Worker 以同一完整 route snapshot 建立新 readiness 后，才可领取可恢复任务；
4. 不因为新 Worker 使用同一逻辑模型就允许它执行旧任务，必须匹配任务保存的完整 snapshot/hash。

### 7.3 Provider unknown

readiness 不把 Provider 调用结果改成成功或失败。Provider 提交未知仍保持 `provider_calls.status='unknown'` / `PROVIDER_SUBMISSION_UNKNOWN` 语义；readiness 只回答 Worker 是否具备执行这条固定路由的在线资格。未知结果不自动重提、不自动换 Worker 复用同一个上游调用。

---

## 8. 离线契约与隔离验收要求

### 8.1 离线测试（下一步实现前必须先补）

建议新增 `tests/workflowWorkerReadiness.test.js`，至少覆盖：

- 表/函数/状态常量的固定名称与禁止字段；
- 默认心跳 10s、TTL 30s，间隔必须小于 TTL 一半；
- V1 capability snapshot 只能是 `image.generate`、`1k`、单输出；
- route snapshot 缺版本/hash/credential/adapter 任一字段时 fail-closed；
- `starting` 不可提交/领取，`ready` 可，`draining` 不可新提交/领取；
- `revoked/expired/stopped/failed` 不能复活；
- 提交 SQL 在 `generation_tasks INSERT` 和 `credit_charge_task_verified` 之前调用 admit；
- replay 分支不因当前 readiness 离线而重算价格或重新冻结；
- claim SQL 不允许省略 readiness gate；
- readiness heartbeat 失败会停止领取并走 abandon/失败路径；
- 不读取 secret，不把 secret/连接串/对象字节放入 snapshot。

这些是离线替身契约，不宣称真实 PostgreSQL 已验证。

### 8.2 新隔离 PostgreSQL 验收（迁移和接线完成后另立授权）

必须使用全新随机 loopback PostgreSQL 数据库和随机角色，不复用开发库/生产库。验收至少包括：

1. 迁移、journal、表约束、索引、函数 `SECURITY DEFINER` / 固定 search path / owner；
2. Web runtime 只能 EXECUTE admit，直接 `SELECT/INSERT/UPDATE` readiness 表均 42501；
3. Worker 只能执行生命周期/claim 函数，不能直读 workflow readiness 表或账务/模板 owner 表；
4. register → starting → ready → heartbeat → draining → stopped；
5. revoke、probe failure、过期心跳、自然 TTL 到期；
6. route hash、版本、Provider/config/credential/binding/adapter 不匹配时提交/领取均失败；
7. ready 时提交事务顺序正确，readiness 失败时任务/quote/reservation/workflow run 均为零；
8. 两个同路由 Worker 并发领取同一任务最多一个成功；draining Worker 不领取新任务；
9. Worker 异常退出后不依赖 cleanup，数据库时钟前移或人工设置到期后新提交/领取立即失败；
10. 新 Worker 重新 readiness 后可以按同一任务快照恢复，旧 readiness 不能复活或越权；
11. 幂等重放不重新读取当前价格、不新增冻结、不要求新 readiness；
12. 未知 Provider 提交保持 unknown，不自动重提。

**矩阵对照（2026-12-26）：**两份隔离报告覆盖第 1–4 项的数据库安装、角色权限与 SQL 生命周期，以及第 5–6 项中的代表性 SQL 正负例；不等于可信宿主生命周期实机验收。事务报告覆盖第 7 项的提交服务与原子写入、第 8 项的两连接单租约子项及第 11 项的停止后重放零增量。第 8 项的 draining 宿主行为、第 9–10 项的进程退出、自然到期与接管，以及第 12 项的完整产品路径仍待，不以人工回拨任务租约代替。价格读取旁路顺序仍有离线证据，本轮未在隔离库注入价格改版。

在该隔离验收完成前，不能宣称真实模型已安全可收费提交或执行。

---

## 9. 未做事项与停止条件

截至 2026-12-26，新写 §6.1–6.4 只是设计。普通工作流显式启动尚未实现；目录查询与 Worker 的逐列 ACL、工作流专用领取/回收、启动中取消及进程回收仍待实施或验收。实际产品 HTTP 首单、自然 TTL、排空与接管、完整 `unknown` 路径、生产对象存储仍未取证。下一步授权只看总体计划 §10.4。

> **以下为原始设计停点，已由页首各切片状态及总体计划 §10.4 取代；列表和末尾的“下一小步”均为历史。**

原始设计完成时尚未完成：

- `0053` readiness 迁移及 journal；
- `schema.js` 表定义；
- `runtimePermissions.js` 权限与函数探针；
- `trustedWorkflowWorker.js` / `worker/index.js` 生命周期接线；
- `taskQueue.js` 领取门禁；
- `chargedSubmission.js` 提交门禁；
- 离线测试和隔离 PostgreSQL fixture；
- 普通 Worker 部署清单、真实 secret store、对象存储探针的生产实现。

在用户明确进入下一小步前，不应用迁移、不重启启动器、不启动 Worker、不连接业务库、不打开收费、不调用 Provider、不产生费用。

**下一小步候选：**把本设计转成 readiness 数据库迁移和离线契约测试；仍需保持真实执行路径关闭，迁移只准备下一轮新隔离 PostgreSQL 验收。
