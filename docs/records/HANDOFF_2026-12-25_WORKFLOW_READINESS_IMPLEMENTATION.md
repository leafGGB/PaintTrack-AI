# PaintTrack 工作流 Worker readiness 迁移实现交接

> **已被取代（2026-12-25，迁移配套与离线契约已落盘并通过检查）：**本文件记录实现中途停点，其中「尚未验证」「未运行测试」「未生成 snapshot」等描述均已过时。当前状态、验证结果、剩余文档同步与下一步见 [`HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md`](./HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md)。

- **交接日期：**2026-12-25
- **适用仓库：**PaintTrack
- **当前工作项：**#104「实现 readiness 迁移与离线契约」
- **状态：**实现已起步，当前工作树包含未验证的增量；尚未完成本步，也没有运行测试或应用迁移。

> 本文件是本次「迁移实现」交接，不取代 readiness 设计基线，也不代表功能已经可用。接手时务必保留本仓库原有大量未提交改动以及本文件列出的新增改动。

---

## 1. 当前目标与已确认范围

继续实现普通 Web 内置工作流 V1 readiness 数据库层。固定工作流仍是：

```text
input.text → model.image.generate → output.asset
```

固定执行能力：单模型、单张 `image.generate`、`qualityTier: '1k'`、`outputCount: 1`、无输入素材。

用户在上一轮范围确认中选择了「补齐迁移配套（推荐）」。该选择包含：

- 新迁移 `0053_workflow_worker_readiness.sql`；
- Drizzle `schema.js`、journal、snapshot；
- readiness 专属 owner 的创建/检查、迁移期间临时 `SET` 成员关系和撤回/复核；
- `databaseLifecycle` 迁移一致性测试和 readiness 离线契约测试；
- 数据库变更记录和必要的执行文档/交接同步。

本步仍**不包含**运行时权限 ACL（`runtimePermissions.js`）、Worker lifecycle、任务 claim 接线、收费提交 admission 接线、连接或应用到 PostgreSQL、启动 Worker/Provider、读取 Provider 凭据、提交任务、收费或部署。

---

## 2. 已完成的只读前置核对

已经确认并阅读：

- `AGENTS.md`：本仓库要求单步推进、先检查现有 Git 状态和目标文件 diff、不得清理或重置工作树；完成后需同步文档和 workspace memory。
- `docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md`：唯一执行计划，当前 §10.4 卡仍记录 readiness 设计完成、实现未开始，需在实现/离线验证完成后按实际证据更新。
- `docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md`：顶部状态仍记录 readiness 迁移、权限、运行时接线和隔离验收未开始。
- `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS.md`：设计阶段交接；其中迁移目标、文件入口和停止边界仍有效。
- `docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md`：readiness 权威设计基线。
- `docs/records/DB_SETUP.md`：迁移只由 launcher/迁移器执行；不得把管理员连接交给 Web/Worker；真实隔离 PG 需要另立授权。
- `drizzle/0052_workflow_functions.sql`：workflow owner 安装范式。
- `lib/server/db/migrate.js`、`lib/server/db/schema.js`、`drizzle/meta/_journal.json`、`tests/databaseLifecycle.test.js`。
- `lib/server/tasks/modelRouteResolver.js`：可信 route snapshot 形状和字段。
- `lib/server/tasks/chargedSubmission.js` 与 `lib/server/worker/taskQueue.js`：已核对现有写链/领取边界；本步不接线这些运行时文件。

工作树原先就有大量未提交修改。`schema.js`、`migrate.js`、`_journal.json` 和 `databaseLifecycle.test.js` 在本次任务启动前均有既存 diff；不能从 HEAD 覆盖或按文件重做。目标新增文件 `0053`、`0053_snapshot.json`、`tests/workflowWorkerReadiness.test.js` 启动时不存在。

---

## 3. 本次已写入的增量（尚未验证）

### 3.1 `drizzle/0053_workflow_worker_readiness.sql`

已新建，包含以下草稿内容：

- `workflow_worker_readiness` 表、V1 字段、版本/hash/JSON shape/state/lifecycle/TTL 约束和外键；
- 同 worker active readiness partial unique index、状态/租约索引、路由匹配索引、历史索引；
- owner `pt_worker_readiness_owner_<md5(current_database())前16位>` 的安装 DO block；
- 通过 `$function$` 动态 DDL 在专属 owner 身份下建立窄函数；
- lifecycle：`register`、`mark_ready`、`heartbeat`、`begin_draining`、`stop`、`revoke`、`fail`；
- gate/cleanup：`admit`、`claim_gate`、`expire_stale`；
- 所有函数及表撤销 `PUBLIC` 权限，并在安装后复核 owner、撤销 owner 的 schema CREATE。

**重要：**这是未验收草稿。没有真实 PostgreSQL 解析或执行证据；不要依据源文件存在就说迁移可执行。下一会话应先逐段复核 SQL、与设计及 Drizzle schema 对齐，再补测试。此前编辑曾修改 JSONB object shape 保护、任务 payload 的 `qualityTier/outputCount` 检查和 PL/pgSQL 函数动态安装包裹，这些调整都尚未通过 PostgreSQL 验证。

### 3.2 `lib/server/db/schema.js`

在 `workflowRuns` 定义之后新增了 `workflowWorkerReadiness` 表定义，并在末尾 `module.exports` 导出。包括 readiness 字段、外键、约束和索引。此文件原本已有大量历史 diff，本次只做增量编辑。

仍需验证 Drizzle 生成的 schema 语句与 `0053` 中表/外键/索引一致。`schema.cjs` 是 `module.exports = require('./schema.js')`，无需另写第二套定义。

### 3.3 `lib/server/db/migrate.js`

已增加：

- `workflowReadinessOwnerRole(database)`；
- `prepareWorkflowReadinessOwner(client, database)`；
- `migrateDatabase()` 中 readiness owner 身份排除、owner 准备、迁移锁内临时 `GRANT ... WITH INHERIT FALSE, SET TRUE`、`finally` 里的撤销和成员关系复核；
- 导出对应 helper。

这些变更尚未同步到已有 migration harness 测试，预计现有迁移模拟器里 owner 数量、grant/revoke 顺序和 owner 名称断言需要扩展。不要把测试未更新误当成产品失败，也不要为了让测试通过而弱化 owner 属性或撤回检查。

---

## 4. 尚未完成事项（当前停点）

当前实现**尚不能结束本步**。待完成：

1. 复核并修正 `0053_workflow_worker_readiness.sql`，确保 SQL 语法、owner 安装顺序、SECURITY DEFINER、固定 `search_path = pg_catalog`、函数参数签名、错误码和状态机均正确；函数权限保持 `PUBLIC` 全撤销，不给任何 runtime 角色新增授权。
2. 复核 `schema.js` 中 readiness 定义与迁移完全一致，并确保 snapshot 只含 schema DDL、没有因旧修改被回滚或误覆盖。
3. 在 `drizzle/meta/_journal.json` 追加 `0053_workflow_worker_readiness`，`idx` 连续、`when` 严格大于前一项；**不要覆盖现有 journal 改动**。
4. 生成 `drizzle/meta/0053_snapshot.json`，要求 `prevId` 精确指向现有 `0052_snapshot.json` 的 `id`。用 Drizzle API/项目既有方式生成，禁止猜 ID；核对最新 schema 与 snapshot 的差分为空。
5. 更新 `tests/databaseLifecycle.test.js` 的最新迁移安全扩展数量。`0053` 中的安全 DDL 收在一个 owner-install DO block，需按实际迁移拆分结果核实数量，并新增/保留关键断言；当前测试源已有未提交改动，不要覆盖。
6. 更新 `tests/creditFoundation.test.js` 的迁移 owner harness：readiness owner 的命名、严格 NOLOGIN/NOINHERIT 属性和无成员关系检查、临时 grant、finally revoke、迁移失败时撤权顺序/关闭语义。现有测试已大量覆盖类似 workflow owner，可在其基础上作最小增量。
7. 新增 `tests/workflowWorkerReadiness.test.js`，至少覆盖迁移/journal 文件一致、schema snapshot 形状、字段/约束/索引、V1 capability 固定形状、10s/30s 和 heartbeat < TTL/2、终态不能复活、所有十个函数、PUBLIC 撤权、固定 search_path、secret/连接串/签名/对象字节不入 snapshot、没有对 Web/Worker/cleanup 授予 readiness 表直接权限。
8. 按 DB 记录约定更新 `docs/records/DB_SETUP.md`，明确 0053 是新增迁移草稿，尚未应用到任何数据库；不能写成隔离 PG 已通过。
9. 更新 `docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md` 中的实现状态/补记，以及总体计划 §10.4 当前卡、Onboarding 顶部和当前 handoff，描述离线代码/测试实际结果与仍关闭的边界。**不要删除旧历史；将旧卡移至历史状态或在顶部明确被本卡取代，按现有文档惯例同步。**
10. 仅运行离线检查：专项 readiness 测试、`databaseLifecycle.test.js`、相关 owner 测试（例如 `creditFoundation.test.js` 的迁移部分或整文件）、`node --check`、`git diff --check`；失败时先诊断并保留真实结果。
11. 更新 `.workbuddy/memory/2026-12-25.md`（append-only），完成本步后将 #104 设为 completed；随后停止并汇报。

当前没有更新 runtime 权限，不修改 `runtimePermissions.js`，不更新 `trustedWorkflowWorker.js`、`worker/index.js`、`taskQueue.js` 或 `chargedSubmission.js`。

---

## 5. 尚未发生的操作与证据边界

截至本交接：

- 没有运行 `node --test`、`npm test`、构建或迁移检查；
- 没有运行 `git diff --check`；
- 没有连接 PostgreSQL、创建数据库/角色或应用迁移；
- 没有启动 Next、Worker 或 Provider；
- 没有读取 Provider 凭据、提交任务、打开收费、产生费用或部署；
- 没有真实 PostgreSQL 或真实执行证据。

所以目前只能说「readiness 迁移/schema/owner 接线已开始，有未验证的本地改动」，不能说「迁移实现完成」「测试通过」「readiness 可用」或「真实模型已可收费提交」。

---

## 6. 新会话权威文件地图

建议新会话先按顺序读取：

1. `AGENTS.md` — 仓库安全流程、授权核对、单步节奏和文档同步要求。
2. `docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md` — 项目入口和顶部当前近况。
3. `docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md` §10.0、§10.4 — 唯一执行计划/执行卡；本交接完成后需要更新当前状态。
4. `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS_IMPLEMENTATION.md` — 本次迁移实现交接，记录未验证的部分工作树改动。
5. `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS.md` — 前一份 readiness 设计交接。
6. `docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md` — readiness 设计权威基线。
7. `docs/records/DB_SETUP.md` — 数据库迁移、身份和隔离验收边界。
8. 代码入口：`drizzle/0052_workflow_functions.sql`、`drizzle/0053_workflow_worker_readiness.sql`、`lib/server/db/schema.js`、`lib/server/db/migrate.js`、`drizzle/meta/_journal.json`、`drizzle/meta/0052_snapshot.json`、`tests/databaseLifecycle.test.js`、`tests/creditFoundation.test.js`。

### 新会话开场提示词

```text
请先读取 AGENTS.md、docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md、docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md §10.0/§10.4、docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS_IMPLEMENTATION.md、docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS.md、docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md 和 docs/records/DB_SETUP.md。保留当前工作树所有既有修改，先检查目标文件 diff。当前 0053、schema.js 和 migrate.js 已有未验证增量，不能重做或覆盖。请从复核这些部分开始，完成 readiness migration owner、schema/journal/snapshot 和离线契约测试，更新必要文档与 workspace memory，然后停下汇报。不要连接或迁移 PostgreSQL，不要改 runtimePermissions/Worker/chargedSubmission，不要打开收费、调用 Provider 或部署。
```
