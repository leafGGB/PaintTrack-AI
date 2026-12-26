# PaintTrack 工作流 Worker readiness 迁移与隔离验收交接

> **2026-12-26 后续补记（#102 首个切片）：**下文保留 #103 当时的证据和停点。其后已在 `runtimePermissions.js` 实现显式管理员入口 `grantWorkflowReadinessPermissions`，Web 仅 admit、Worker 仅七个常规生命周期/claim、可选 cleanup 仅 expire；不授运行角色 revoke 或 readiness 表权限。五个新增离线用例，并与历史相关套件合跑 72/72；未调用入口连接真实数据库，也未挂入启动器。当时 Worker 生命周期、提交/领取事务接线及完整 §8.2 仍未开始；该停点由下条接续。
>
> **2026-12-26 后续补记（#102 可信 Worker 生命周期）：**`trustedWorkflowWorker.js` 接入显式存储探针和冻结路由注册资料；`worker/index.js` 接入数据库探针、注册/就绪、单飞心跳与排空/终态收尾。`trustedWorkflowWorker.test.js` 通过 13/13，十组相邻离线用例 188/188（0 失败、0 跳过）。心跳故障复用原任务与租约放弃路径，验证主池和旁路池均收尾；未连接 PostgreSQL、启动产品 Worker 或调用真实 Provider。当时默认启动器、生产对象存储探针、提交/领取事务门禁与完整 §8.2 仍待。
>
> **2026-12-26 后续补记（#102 提交/领取事务门禁）：**`chargedSubmission.js` 在重放分流及模型复核后、计价前调用 `admit`；`taskQueue.js` 在锁候选后、写租约前调用 `claim_gate`，拒绝时同事务回滚。`workflowRunsHttp.js` 与 Worker 入口只在本地开发护栏下放行固定合成 Mock 路由，不豁免数据库目录中的 Mock 绑定。三组门禁/宿主测试 61/61，十五组离线回归 272/272（0 失败、0 跳过）；隔离持久化 fixture 已适配，未执行。未连接 PostgreSQL、把权限接入默认启动器、启动产品 Worker、调用模型、真实收费或部署；生产对象存储和完整 §8.2 仍待。下文为 #103 当时的历史记录；新会话接续和授权只看总体计划 §10.4，不执行本文 §10 的历史开场提示词。

> **2026-12-26 后续补记（#103 实际授权及事务专项，历史停点）：**报告 `.workbuddy/database-acceptance-my3zraz0_6e2677.json` 顶层及八项专项 `passed`，库 `pt_acceptance_my3zraz0_6e2677`（16.15，`loopback:5433`）。新 fixture 经实际管理员入口授权并复查 ACL / owner 成员；用数据库目录 Mock 走正式提交服务与队列，验证未就绪 503 零写入、首次原子写入、停止后重放零增量、两连接竞争单租约、领取提交前异常回滚，以及门禁拒绝回滚先前的过期任务租约回收。四组相邻离线回归 79/79。旧持久化 fixture 和 Worker 子进程为跳过；不证明产品 HTTP/宿主端到端、自然 TTL、故障接管或未知 Provider 不重提。未改迁移或产品代码、未触及既有库、真实模型、收费或部署。下一候选为显式授权与对象存储探针的宿主接线预核对，待新确认；接续只看总体计划 §10.4。

> **2026-12-26 后续补记（本地对象存储探针）：**只读核对确认 `scripts/local-registration.js` 有迁移后的管理员授权时序，但未调用 readiness 授权入口；`--trusted-image` 是独立合成宿主，不能替代普通工作流。新增 `lib/server/storage/probeLocalObjectStore.js` 和 `tests/probeLocalObjectStore.test.js`，在 `tests/trustedWorkflowWorker.test.js` 显式注入实际探针。用真实临时目录验证私有对象写入、按键与字节读回、删除和复读，保留既有归档对象；故障注入验证尽力清理仅限本次键。宿主探针失败在替身 bootstrap 前关闭，不发布就绪。三组定向 27/27，七组扩展 139/139（0 失败、0 跳过），三个代码/测试文件语法检查通过。未接启动器、未连库、未启动产品 Worker、未调用 Provider 或启用收费。临时目录不证明生产存储或实际部署身份的权限。下一候选和授权见[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

> **2026-12-26 后续补记（普通工作流 Worker 显式启动入口设计）：**[设计稿 §6.1–6.4](PHASE10_STEP4_WORKER_READINESS_DESIGN.md#workflow-local-launch-design) 记录显式模式、迁移后的目标库最小授权、管理员关闭后启动子进程、独立可信配置与同一归档实例探针。IPC 仅协调启动，实际提交/领取仍由数据库事务门禁判断。现有队列的 readiness hash 筛选并非工作流专用，新入口须从候选与回收阶段就排除同路由普通任务；目录实际查询与 Worker 列级 ACL 未逐项证实，不扩权。启动中取消、异常收尾、自然 TTL 与精确快照接管分层验证。仅设计和只读核对，未改运行代码、连库、授权实际角色、启动 Worker、调用 Provider、收费或部署。两轮隔离报告及本地探针仍是原范围证据；接续与授权只看[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

> **2026-12-26 后续补记（显式入口：专用队列与可信宿主离线切片）：**#17 核对 `createDbModelCatalog` 四表查询引用 10/7/10/5 列，Worker 源码授权均覆盖；未扩权、未验证目标角色 ACL。#18 首批接线要求精确预期快照方可启用 `workflowOnly`，让候选和过期回收共用专用范围，保留原领取门禁及回滚顺序。定向 55/55、九组串行 161/161，五个代码/测试文件语法通过。未接 `--workflow-worker`、未连库、启动真实 Worker、读取真实凭据、调用 Provider 或收费部署。剩余启动器实施、环境及进程协调、隔离产品路径验收看[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

> **2026-12-26 后续补记（#18 父启动器离线切片）：**`scripts/local-registration.js` 在副作用前拒绝 `--workflow-worker` 与旧 Worker、合成/受控档组合，准备切片要求显式全新随机目标，库/登录角色碰撞即停。复用迁移后的目标库管理员连接执行 readiness 窄授权（不含 cleanup `expire_stale`）；严格 `true` 且成功关闭连接后明确报 `LOCAL_WORKFLOW_WORKER_CHILD_NOT_WIRED`，不启动 Next 或 Worker。该阶段命令不是运行说明。`localRegistrationLauncher.test.js` 五个新增替身覆盖，五组串行 103/103、两个 JS 语法检查通过。未运行实际启动器连接 PostgreSQL、读取凭据、调用 Provider、收费或部署。子进程配置、目录/存储和 IPC 尚待；接续只看[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

> **2026-12-26 后续补记（#18 独立入口配置传递）：**新增 `scripts/local-workflow-worker.js` 与 `tests/localWorkflowWorker.test.js`。父侧环境构造与子入口均校验隔离 Worker URL、绝对归档根及配置文件引用；只传有限系统键和显式输入，不继承其他身份、旧模式或运行时注入选项。子入口只输出固定错误码，配置合法仍停在 `LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED`。七个新增离线用例，六组串行 81/81，两个 JS 语法检查通过。父启动器未接 spawn；未读取配置文件或凭据、连库、启动实际子进程或发布就绪。接续与授权只看[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

> **2026-12-26 后续补记（#18 部署配置内容离线切片）：**独立入口先校验环境及 IPC 通道，再从显式路径读取合成临时部署文件。仅接受一个逻辑模型、部署版本、一条图片描述及精确匹配的批准绑定、预期路由版本/hash。无效输入统一 `LOCAL_WORKFLOW_WORKER_CONFIG_INVALID`；合法内容仍停在 `LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED`。复用 Provider 的无 I/O 绑定判断，不解析秘密；新增四个用例，十组串行 121/121，三个 JS 语法检查通过。父启动器仍不 spawn；未接目录池、连库、启动工作流受管 Worker、读取真实凭据、调用 Provider 或发布就绪。文件内匹配不等于验证操作者授权或目录快照；接续与授权只看[总体计划 §10.4](../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。

> **以下为 2026-12-25 首轮隔离 PostgreSQL 验收的历史交接。**旧时点的“当前”“下一步”和 §10 开场提示词保留供追溯，不作为现状或开工授权。

- **交接日期：**2026-12-25；文档收口于 2026-12-26。
- **适用仓库：**`F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack`
- **当前工作项：**#103「隔离 PostgreSQL readiness 专项验收」
- **状态：**#104/#107 已完成；#103 已在全新随机回环 PostgreSQL 库验证迁移、owner/ACL、SQL 生命周期与代表性门禁正负例。readiness **仍未接入运行时**；完整 §8.2 矩阵尚未完成。

> 本文件取代 `HANDOFF_2026-12-25_WORKFLOW_READINESS_IMPLEMENTATION.md`（实现中途停点）与 `HANDOFF_2026-12-25_WORKFLOW_READINESS.md`（设计阶段交接）中的进度描述。仓库工作树原本就有大量未提交改动，接手时不得 reset、checkout 或清理工作树。

---

## 1. 一句话结论

`0053_workflow_worker_readiness.sql` 已写成并通过离线校验：只新增 readiness 表、四个具名外键、四个索引和一个 owner-install 安装块（十个固定函数）。Drizzle schema/journal/snapshot 与手写 SQL 的表/外键/索引部分逐条一致，三组离线测试全部通过（5/5、15/15、47/47）。随后 #103 在全新随机 loopback PostgreSQL 库真实执行迁移，并由 `workflow-readiness-postgres` fixture 验证 owner/ACL、生命周期与失败关闭；报告为 `.workbuddy/database-acceptance-my2qwyix_f4938c.json`。

因此现在仍**不能**说：

- readiness 已接入运行时，或提交/领取门禁已在产品路径生效；
- 提交事务在 readiness 失败时对任务/quote/reservation/workflow run 保持零副作用；
- 两个同路由 Worker 并发领取同一任务最多一个成功，或新 Worker 可按同一快照恢复；
- 幂等重放不重新读取当前价格、不新增冻结，或 unknown Provider 不自动重提；
- 普通工作流已可安全收费提交或能稳定执行；
- 真实 Provider、真实产品 Worker、部署或云服务已接通。

---

## 2. 工作项进度

| 任务 | 状态（交接时） | 说明 |
|---|---|---|
| #104 实现 readiness 迁移与离线契约 | 已完成 | SQL、schema、owner、journal、snapshot 与离线契约已落盘；三组离线测试通过 |
| #105 复核 0053 迁移与 owner | 已完成 | 将四个自动外键改为显式短名；十个签名、owner 安装、PUBLIC 撤权、`search_path`、七列授权均已复核 |
| #106 补齐元数据与离线契约 | 已完成 | journal 追加、snapshot 生成、三处测试与全部离线检查均已通过 |
| #107 按证据同步项目文档 | 已完成 | 计划 §10.4、Onboarding、设计稿状态、DB_SETUP、workspace memory 已同步离线事实 |
| #102 接入提交与领取门禁 | 待办，未开始 | 运行时 ACL、Worker lifecycle、admission/claim 接线；需另行授权 |
| #103 补充 readiness 回归验证 | 部分完成，保留未完成项 | 新随机隔离库迁移与 readiness 专项通过；完整 §8.2 的事务零副作用、并发领取、恢复、幂等和 unknown Provider 仍待运行时接线/专项验收 |
| #101 实现 readiness 数据库迁移 | 实现已满足收口条件（父任务） | #104–#106 的实现证据已齐；不声明外部任务跟踪状态已更新 |
| #28、#44 | 历史待办 | 本地 Mock 验收、Web 失败/恢复路径验收；用户已明确不补 Mock，不自动恢复 |

已完成的历史基线：#50 的 `0052_workflow_functions` 隔离验收（2026-12-23，新随机回环库 313 项通过、工作流 8/8）；#80/#81/#82/#87 工作流 Studio 提交与只读结果；正式构建 `.next_verify_b4e6f8a1c2d9`（`BUILD_ID=RquHeK7KfJauHoqhgeewc`）；正式工作流 HTTP 10/10、可信 Worker 快照 1/1 等均属历史证据，不因本轮离线工作而升级为真实执行证据。

---

## 3. 本次落盘文件与内容

### 新增文件

- **`drizzle/0053_workflow_worker_readiness.sql`**（约 41 KB，未跟踪）
  - `workflow_worker_readiness` 表：状态/lifecycle 字段、`route_snapshot`/`capability_snapshot`/`database_probe`/`object_store_probe` 四个 NOT NULL jsonb 列、版本/hash、租约字段。
  - 四个显式命名的外键（避免 PostgreSQL 63 字节标识符上限），均 `ON DELETE restrict ON UPDATE no action`：
    - `workflow_worker_readiness_logical_model_fk` → `logical_models.id`
    - `workflow_worker_readiness_provider_instance_fk` → `provider_instances.id`
    - `workflow_worker_readiness_provider_model_fk` → `provider_models.id`
    - `workflow_worker_readiness_binding_fk` → `model_provider_bindings.id`
  - 四个索引：`workflow_worker_readiness_active_worker_unique`（部分唯一，限制同 `worker_id` 仅一条 `starting/ready/draining`）、`..._state_lease_idx`、`..._route_match_idx`、`..._history_idx`。
  - 生命周期/快照 CHECK 约束；探针与能力采用闭合字段集合与整对象比较。
  - 一个 owner-install `DO` 块：专属 owner `pt_worker_readiness_owner_<md5(current_database())前16位>`（`NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`）；动态建立十个固定签名函数，`LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog`；撤销全部函数与表的 `PUBLIC` 权限；安装后复核 owner 并撤销 owner 的 schema CREATE。唯一新增业务表读取授权为 `generation_tasks` 七列（`id, task_type, payload, logical_model_pk, route_snapshot, route_snapshot_version, route_snapshot_hash`）。
  - 十个函数：`register`（最后两个整数参数默认 `10000`、`30`）、`mark_ready`、`heartbeat`、`begin_draining(uuid, timestamptz)`、`stop(uuid,text)`、`revoke(uuid,text)`、`fail(uuid,text)`、`admit(text,uuid,integer,text,jsonb,jsonb)`、`claim_gate(uuid,uuid,text,uuid,integer,text,jsonb,jsonb)`、`expire_stale(integer)`。完整签名列表见 `tests/workflowWorkerReadiness.test.js` 的 `signatures` 常量。
- **`drizzle/meta/0053_snapshot.json`**（约 177 KB，未跟踪）
  - `prevId = 51a4bedd-7875-4b5e-ac6a-928c3dd27337`（等于 `0052_snapshot.json` 的 `id`），新 `id = 26944949-ac2b-4020-a90b-44746864f02e`，共 31 张表（较 0052 只多 `public.workflow_worker_readiness`）。除新表外其余表与元数据与 0052 完全相同。
- **`tests/workflowWorkerReadiness.test.js`**（约 14 KB，未跟踪，5 个用例）
  1. journal 链连续（idx 52、when 严格递增）且 0053 只追加 readiness 表/四外键/四索引；快照与 `generateMigration(0052, 0053)` 生成的九条 DDL 与 SQL 前九条按顺序逐条一致；标识符长度 ≤ 63；
  2. 只安装十个固定签名函数，`PUBLIC` 撤权齐全，仅两条 GRANT（owner 的 schema USAGE/CREATE 与七列 SELECT），安装与复核顺序正确；
  3. 注册固定 V1 能力、闭合 route/capability/probe 对象；
  4. 生命周期在取得行锁之后用 `clock_timestamp()` 采时，终态不可复活；
  5. `admit`/`claim_gate` 对过期或不匹配 readiness 失败关闭，领取校验持久化任务快照。
- **`tests/fixtures/workflow-readiness-postgres.cjs`**：新建真实 PostgreSQL fixture，并由 `scripts/accept-database-local.js` 接入；临时授权 Worker/runtime/cleanup 函数，收尾撤回；覆盖安装 ACL、register/ready/heartbeat/drain/stop、同 worker 双活拒绝、route/payload 门禁、revoke、TTL expiry 和 failed 终态不可复活。
- **`scripts/accept-database-local.js`**：接入 opt-in readiness fixture；新增 `ACCEPT_SKIP_POSTGRES_WORKERS=1`，且只允许与单独 `ACCEPT_FIXTURES=workflow-readiness-postgres` 联用，避免把“未启动验收 Worker”扩散为默认行为。
- **本交接文件**。

### 在既有修改上增量编辑的文件（均有本轮之前的历史 diff）

- **`lib/server/db/schema.js`**：`workflowRuns` 之后新增 `workflowWorkerReadiness` 表定义（含四个显式命名外键）并导出；`schema.cjs` 仍只是复用包装，未改。
- **`lib/server/db/migrate.js`**：新增 `workflowReadinessOwnerRole(database)`、`prepareWorkflowReadinessOwner(client, database)`；迁移器识别并排除 readiness owner 登录身份，校验 owner 属性与无成员关系；在 advisory lock 内临时 `GRANT ... WITH INHERIT FALSE, SET TRUE`，`finally` 先撤权并复核再清理其他 owner/解锁；覆盖「服务端已执行授权但客户端报错」的分支。
- **`drizzle/meta/_journal.json`**：追加 `idx: 52`、`when: 1798182568980`、`tag: 0053_workflow_worker_readiness`、`breakpoints: true`；历史条目未动。
- **`tests/databaseLifecycle.test.js`**：`expectedExtensions` 追加 `0053` 的安全扩展数量 `1`（owner-install 块）；双 schema 入口空差分、快照一致性、SQL DDL 对照继续覆盖新迁移。
- **`tests/creditFoundation.test.js`**：迁移 owner harness 由 6 个扩为 7 个，加入 readiness owner 的命名、属性、无成员关系、临时授权顺序、授权后报错注入、`finally` 撤权复核与撤权失败聚合断言。

---

## 4. 本次实际验证结果（2026-12-25）

在仓库根目录执行：

| 命令 | 结果 |
|---|---|
| `node --test tests/workflowWorkerReadiness.test.js` | 5 通过，0 失败，0 跳过 |
| `node --test tests/databaseLifecycle.test.js` | 15 通过，0 失败，0 跳过（既有本轮证据） |
| `node --test tests/creditFoundation.test.js` | 47 通过，0 失败，0 跳过（既有本轮证据） |
| `node --check scripts/accept-database-local.js` | 通过 |
| `node --check tests/fixtures/workflow-readiness-postgres.cjs` | 通过 |
| `ACCEPT_FIXTURES=workflow-readiness-postgres ACCEPT_SKIP_POSTGRES_WORKERS=1 node --env-file=<仓库已有 env 文件> scripts/accept-database-local.js` | **通过**；报告 `.workbuddy/database-acceptance-my2qwyix_f4938c.json`，迁移/结构/ACL 与 readiness 三个专项记录均 passed |
| `git diff --check`（本轮目标文件） | 无空白问题 |

说明：

- 真实验收只在脚本新建的随机 loopback:5433 数据库上执行；开发库、业务库、生产库均未连接或迁移。数据库、角色和报告按脚本策略保留。
- 报告中 `PostgreSQL Worker 子进程验收` 是显式 skipped，不是 passed；本轮没有启动该合成验收 Worker，也没有启动产品 Worker、Provider 或收费流程。
- readiness fixture 通过 owner/ACL、生命周期、同 worker 双活拒绝、route/payload/版本门禁、revoke、TTL expiry、failed 终态不可复活；这不覆盖 #102 运行时原子接线及 §8.2 的提交零副作用、并发领取、恢复、幂等重放和 unknown Provider 矩阵。
- 当时整仓 `git diff --check` 报三处既有尾空格，未在 readiness 实现中处理；已在 2026-12-26 GitHub 同步准备中清理。同步前串行全量为 1,801 通过、0 失败、2 跳过；`0042` 已用于隔离库验收，保留原迁移字节及文件末尾空行。这不新增 #18 产品或 Provider 证据。
- Node 测试会输出 `LF will be replaced by CRLF` 提示，属工作区换行配置，不代表改动异常。

---

## 5. 关键契约速查（避免新会话重复设计）

- **固定工作流与固定 V1 能力**：`input.text → model.image.generate → output.asset`；单逻辑模型、`image.generate`、`image`、`qualityTiers: ['1k']`、`outputCount: 1`、`inputAssets: []`。route 快照内嵌的 `capabilitySnapshot` 只含 `operation` 与 `mediaType`。公开模板继续用 `QUALITY_TIERS`，`1k` 为默认，模板/UI 未收窄为只支持 `1k`。
- **readiness 不等于任务租约**：`generation_tasks.worker_id/lease_token/lease_expires_at` 是单任务租约；readiness 绑定 Worker 实例与版本、逻辑模型、完整 route/version/hash、Provider 与 adapter 版本、能力与两个探针，不保证 Worker 提交后不崩溃。
- **时钟与 TTL**：唯一时间源 `pg_catalog.clock_timestamp()`；默认 heartbeat `10000ms`、TTL `30s`，心跳间隔严格小于 TTL 一半。`mark_ready`/`heartbeat`/`begin_draining`/`claim_gate` 取得行锁后采时；`admit` 先按扫描时间缩小候选，再逐行锁定并用锁后新采样复核，过期候选跳过并继续扫描。
- **状态机**：`starting → ready → draining → stopped`，另有 `revoked`、`expired`、`failed`；终态不可恢复，重启需新 readiness UUID；部分唯一索引限制每个 `worker_id` 至多一条活跃记录。`draining` 不接新提交/领取，进入排空只截短现有租约（`LEAST(lease_expires_at, drain_deadline)`），心跳不得越过截止；截止先到归 `stopped`，自然租约先到归 `expired`。心跳遇失效直接拒绝，不把同一抛错事务里的 UPDATE 当已持久化的终态。
- **两个门禁**：`admit` 与 `claim_gate` 均要求 `ready`、租约有效、未撤销、完整 route/version/hash 匹配、固定 V1 能力匹配、两个探针严格等于 `{"status":"ready","probeVersion":1,"checkedAtSource":"postgresql.clock_timestamp"}`（`probeVersion` 为 JSON 数字）。未来首次 admission 必须在任务、报价、额度预留、workflow run 写入前的同一事务执行；领取须与任务 `FOR UPDATE SKIP LOCKED` 和租约写入同事务。幂等重放沿用原任务/报价/预留/run，不重新检查 readiness。
- **已知边界**：`claim_gate` 只核查持久化 `payload` 的允许顶层键与关键字段类型/值（保留合法 `_workflow`，拒绝额外素材 ID/URL 等键），**不独立查询 `task_input_assets`**，不能证明绕过可信写链后该表没有独立引用行。
- **权限现状**：`0053` 仅给 readiness owner 上述七列读取；未给 Web、Worker、cleanup 新增任何 readiness 函数或表权限。`lib/server/db/runtimePermissions.js` 本轮**未改**（其当前内容不含 readiness 相关授权）。

---

## 6. 下一步（新会话照此继续）

### 6.1 当前停点与剩余矩阵

- #107 离线文档同步已完成并归档。#103 的隔离 PostgreSQL 数据库专项已通过，最终报告见 §4；无需为交接重复运行。#103 整体仍是部分完成。
- 设计稿 §8.2 尚未在产品路径验证：首次提交被拒绝时任务、报价、额度预留与 workflow run 零写入；同路由两个 Worker 竞争同一任务至多一方领取成功；Worker 失效后新实例按同一快照接管；幂等重放不依赖新的 readiness、不重新定价或冻结；Provider `unknown` 保持冻结且不自动重提。
- 两个 SQL 门禁各有代表性正负例，不是对每种路由不匹配逐门禁穷举，也不等同于实际领取或写入任务租约。

### 6.2 文档收口与停点

- 总体计划 §10.4、Onboarding、设计稿状态和 `DB_SETUP.md` 已区分离线实现、隔离 PostgreSQL 专项、产品运行时与真实模型四层证据；历史卡与旧交接保留。
- 本次文档收尾不变更产品代码、数据库或外部任务跟踪状态。当前执行卡、下一小步和授权以总体计划 §10.4 为准。

### 6.3 后续候选（均需用户另行授权）

- **#102 接入提交与领取门禁**：扩展 `runtimePermissions.js` 与运行角色授权；`trustedWorkflowWorker.js`/`worker/index.js` 的 `onReady`、心跳、`beginDraining`、`stop`/`revoke` 写入 readiness；`chargedSubmission.js` 在写入任务/报价/预留/run 前同事务 `admit`；`taskQueue.js` 领取与租约写入同事务 `claim_gate`。并补齐对外释放开关与 readiness 失效之间的 fail-closed 行为。
- **#103 剩余回归**：在 #102 接线后，按设计稿 §8.2 对照产品路径补齐缺失用例。若需真实 PostgreSQL 回归，另行明确授权并新建随机回环库，不复用开发库、业务库或生产库。真实 Provider、收费和部署不随 #102/#103 自动启用。

---

## 7. 明确未做与边界

- `0053` 已应用到脚本新建的随机回环验收库；未将迁移应用于开发库、业务库或生产库。验收库和角色按策略保留，最终报告确认无遗留连接或事务。
- 专项用了真实 PostgreSQL 加合成路由、任务和探针摘要；人工将 readiness 租约设为过去时间以验证过期路径，不证明自然到期、产品 Worker 崩溃或接管，也不证明真实对象存储或 Provider 探针可用。`PostgreSQL Worker 子进程验收` 为 `skipped`。
- 未执行全量测试、Next 构建、浏览器验收或 Provider 预检；未启动产品 Next、产品 Worker 或真实 Provider，未读取真实 Provider 凭据，未改收费或目录开关，未提交产品任务、真实收费或部署。
- 未恢复补跑普通 Mock 产品验收（用户原话：「不用了，保证接入真实模型的时候能正常提交就行，继续推进项目吧」）。
- 验收 runner 与 fixture 已增量修改；未改 `lib/server/db/runtimePermissions.js`、`chargedSubmission.js`、`taskQueue.js`、`trustedWorkflowWorker.js`、`worker/index.js` 等产品路径，也未运行隔离资源清理脚本。

---

## 8. 文档与代码入口地图

按推荐阅读顺序：

| 路径 | 用途 |
|---|---|
| `AGENTS.md` | 仓库协作规则：授权核对、单步推进、保护既有改动、文档与 memory 同步 |
| `docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md` | 项目总入口、分层近况 |
| `docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md` §10.0、§10.4 | 唯一执行计划、当前执行卡与授权 |
| **本文件** `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md` | 当前停点、验证结果与证据边界 |
| `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS_IMPLEMENTATION.md` | 实现中途交接（进度已过时，顶部有指向本文件的说明） |
| `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS.md` | 设计阶段历史交接，不作当前进度或授权依据 |
| `docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md` | readiness 设计基线与 §8.2 验收矩阵 |
| `docs/records/PHASE10_STEP2_BUILTIN_WORKFLOW_CONTRACT.md`、`PHASE10_STEP3_WORKFLOW_PERSISTENCE_DESIGN.md` | 内置工作流契约与持久化设计 |
| `docs/records/DB_SETUP.md` | 迁移纪律、身份与 `0053` 隔离专项记录 |
| `docs/records/HANDOFF_2026-12-19.md` | 界面与真实模型接入前置的较早交接 |
| `../.workbuddy/memory/2026-12-25.md` | 工作区日志，append-only |

代码入口：

| 路径 | 说明 |
|---|---|
| `drizzle/0053_workflow_worker_readiness.sql` | 本次新迁移，含表、约束、索引与 owner-install 函数块 |
| `drizzle/0052_workflow_functions.sql` | 既有 workflow owner 安装范式，对照参考 |
| `lib/server/db/schema.js`、`schema.cjs` | Drizzle schema，readiness 表定义已加入 |
| `lib/server/db/migrate.js` | owner 准备、临时授权与撤回复核 |
| `drizzle/meta/_journal.json`、`drizzle/meta/0052_snapshot.json`、`drizzle/meta/0053_snapshot.json` | 迁移链元数据；0053 `prevId` 指向 0052 |
| `tests/workflowWorkerReadiness.test.js` | 新增 readiness 离线契约（5 例） |
| `tests/databaseLifecycle.test.js` | 迁移一致性、双 schema 入口空差分（15 例） |
| `tests/creditFoundation.test.js` | 迁移 owner harness（47 例） |
| `lib/server/db/runtimePermissions.js` | 尚未包含 readiness 运行角色授权（后续 #102） |
| `lib/server/worker/trustedWorkflowWorker.js`、`worker/index.js`、`taskQueue.js` | 现有可信 Worker 与领取路径，尚未调用 readiness 函数（后续 #102） |
| `lib/server/tasks/chargedSubmission.js`、`chargedRouteGate.js`、`modelRouteResolver.js`、`taskInputAssets.js` | 提交门禁与快照来源，尚未调用 `admit`（后续 #102） |
| `scripts/accept-database-local.js`、`tests/fixtures/workflow-readiness-postgres.cjs` | #103 实际执行过的验收入口与专项夹具 |
| `scripts/cleanup-acceptance-databases.js` | 隔离资源清理入口，本轮未运行 |

---

## 9. 工作树保护说明

- 交接时 `git status` 显示上百个已修改/未跟踪文件（管理后台、Studio、工作流、阶段 9/10 历史实现与文档等），均早于本轮存在。不要 `git reset`、`git clean`、`git stash` 或按文件从 HEAD 重写。
- 本轮有增量编辑的已跟踪文件：`drizzle/meta/_journal.json`、`lib/server/db/migrate.js`、`lib/server/db/schema.js`、`tests/databaseLifecycle.test.js`、`tests/creditFoundation.test.js`、两份旧交接文件；它们在本轮开始前都有历史 diff。
- 本轮新增未跟踪文件：`drizzle/0053_workflow_worker_readiness.sql`、`drizzle/meta/0053_snapshot.json`、`tests/workflowWorkerReadiness.test.js`、本文件。
- 不要重新生成历史迁移、不要改写 `_journal.json` 已有条目、不要手改 `0053_snapshot.json`（需要变更时用 `drizzle-kit/api` 从 `schema.js` 重新生成并核对差分）。

---

## 10. 新会话开场提示词

```text
请先读取 AGENTS.md、docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md、docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md §10.0/§10.4、docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md、docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md 和 docs/records/DB_SETUP.md。保留当前工作树所有既有修改与未提交增量，先检查目标文件 diff。

当前停点：#104 离线实现和 #107 离线文档同步已完成；#103 隔离 PostgreSQL 数据库专项已通过，最终报告为 .workbuddy/database-acceptance-my2qwyix_f4938c.json，验收 Worker 子进程为 skipped。完整 §8.2 回归仍未完成，#102 产品运行时接线未开始。不要把直接调用 SQL 门禁当作产品已经提交、领取或执行任务，也不要把人工过期当作实际 Worker 故障接管。当前执行卡及授权只看总体计划 §10.4；没有新授权时停下，不重跑已通过的数据库专项，不自动开始 #102，不连接开发库/业务库/生产库，不启动真实 Provider 或产品 Worker，不启用收费、部署或补跑普通 Mock 产品验收。
```
