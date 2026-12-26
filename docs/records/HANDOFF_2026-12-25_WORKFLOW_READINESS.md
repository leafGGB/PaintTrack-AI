# PaintTrack 工作流 Worker readiness 交接记录

> **进度更新（2026-12-25）：**本文为设计阶段交接，其中「迁移尚未实现」的进度描述已过时；readiness 迁移配套与离线契约已完成并通过离线检查，仍未有真实 PostgreSQL 或运行时证据。最新停点见 [`HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md`](./HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md)。

**交接日期：**2026-12-25

**适用仓库：**`F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack`

**当前阶段：**阶段 10，PT-WF-READINESS Worker readiness 门禁

**交接目的：**为新会话提供当前实施进度、已完成事实、未完成事项、权威文档入口和严格安全边界。新会话不得从旧阶段重新做起，也不得把设计状态误报成功能已上线。

---

## 1. 当前结论

当前已经完成普通 Web 内置工作流可信 Worker 的初步接线，并完成 Worker readiness 的设计；尚未完成 readiness 数据库迁移、权限、运行时接线、提交/领取门禁和隔离 PostgreSQL 验收。

因此当前不能宣称：

- 真实模型已经可以安全收费提交；
- 真实 Worker 已经部署并能稳定领取任务；
- Provider 凭据已经接通；
- 真实 Provider 已经被调用；
- 收费工作流已经可以开放；
- 生产环境已经具备上线条件。

当前正确表述是：

```text
工作流 V1 契约已收口；
正式目录提交链和可信 Worker 接线已有离线证据；
readiness 设计已完成；
readiness 实现和隔离验收尚未完成；
所有真实执行、收费、Provider 和生产路径继续关闭。
```

---

## 2. 固定 V1 工作流契约

V1 只允许以下固定流程：

```text
input.text
  -> model.image.generate
  -> output.asset
```

固定执行范围：

```js
{
  taskType: 'image.generate',
  mediaType: 'image',
  operation: 'image.generate',
  qualityTier: '1k',
  outputCount: 1,
  inputAssets: [],
}
```

当前不开放：

- 用户自定义节点图；
- 用户自行选择 Provider；
- 多输出图片；
- 未经批准的真实 Provider 路径；
- 任何绕过可信 Worker 宿主的普通 Worker 路径；
- 真实收费提交。

必须区分三个状态：

1. 模型目录可见：只表示目录投影可读；
2. 工作流任务已受理：只表示服务端事务成功写入；
3. 图片已生成：必须经过 Worker 领取、Provider 调用、对象存储归档、资产写入和 workflow run 输出挂载。

UI 和交接文档不能把前两个状态说成第三个状态。

---

## 3. 已完成工作

### 3.1 工作流持久化和 HTTP 闭环

已完成并保留的能力包括：

- 固定内置工作流模板；
- 工作流模板只读读取；
- 工作流提交 HTTP 写链；
- workflow run 状态与结果只读 API；
- owner 隔离；
- 同幂等键重放；
- 路由快照写入任务；
- 任务成功后资产归档和 workflow output 关联的事务边界；
- 明确的收费门禁拒绝与未知提交状态区分。

正式收费工作流仍必须同时满足现有环境开关和目录开关，且后续还必须满足 readiness admission。readiness 未验收前不得打开收费开关。

### 3.2 可信 Worker 初步接线

已新增并接入：

```text
lib/server/worker/trustedWorkflowWorker.js
```

当前行为：

- 构造阶段固定当前目录与历史目录快照；
- 深度冻结目录输入；
- 预解析固定的 `image.generate` / `1k` 路由；
- 缺少 `1k` 能力时构造失败；
- `run()` 阶段才启动 Worker bootstrap；
- 使用批准绑定、secret resolver、对象存储和数据库连接；
- 不使用旧的普通环境变量 Provider 路径；
- 构造阶段不读取秘密；
- 构造阶段不创建数据库连接池；
- 现有定向回归历史结果为 `3/3` 通过。

目前 `onReady` 和 Worker lifecycle 仍主要是内存状态，尚未写入 readiness 表或续租数据库 TTL。

### 3.3 失败语义和未知提交语义

已保留以下边界：

- 明确收费门禁拒绝：服务端确定未创建任务，前端显示未创建任务并保留草稿；
- 未知提交：客户端无法确认事务结果，必须保留原幂等键、原请求体和原请求指纹；
- 未知状态不得自动换新幂等键重提；
- 幂等重放只读取原任务、原报价、原冻结和原 workflow run，不重新按当前价格提交。

---

## 4. 本阶段已经完成的 readiness 设计

权威设计文档：

```text
docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md
```

设计确定：

- 独立表：`workflow_worker_readiness`；
- 专用 owner：`pt_worker_readiness_owner_<md5(current_database())前16位>`；
- readiness 绑定 Worker 实例和完整 route snapshot；
- readiness 绑定 Provider instance、config、credential、model、binding、adapter 版本；
- readiness 绑定固定 capability snapshot；
- 数据库和对象存储 probe 只保存摘要，不保存 secret、连接串、签名或对象字节；
- 所有 TTL 和心跳使用 PostgreSQL `pg_catalog.clock_timestamp()`；
- 默认 `heartbeat_interval_ms = 10000`；
- 默认 `lease_ttl_seconds = 30`；
- `heartbeat_interval_ms` 必须小于 TTL 的一半；
- 提交和领取必须使用等价的 readiness 判据；
- readiness 失败时，任务、报价、credit reservation 和 workflow run 都不能产生；
- 幂等重放不因当前 readiness 离线而重新提交；
- 同一路由允许多个 ready Worker 并存；
- draining Worker 不再接受新提交或领取；
- revoked、expired、stopped、failed 是终态，不能复活；
- Worker 重启必须新建 readiness row 和新 `readiness_id`；
- 旧 Worker 过期不影响同一路由其他有效 Worker。

设计状态机：

```text
starting -> ready
starting -> failed
ready -> draining
ready -> revoked
ready -> stopped
ready -> expired
draining -> revoked
draining -> stopped
draining -> expired
```

终态不能回到 `ready`。

拟议窄函数：

```text
workflow_worker_readiness_register(...)
workflow_worker_readiness_mark_ready(uuid)
workflow_worker_readiness_heartbeat(uuid)
workflow_worker_readiness_begin_draining(uuid, timestamptz)
workflow_worker_readiness_stop(uuid, text)
workflow_worker_readiness_revoke(uuid, text)
workflow_worker_readiness_fail(uuid, text)
workflow_worker_readiness_admit(...)
workflow_worker_readiness_claim_gate(...)
workflow_worker_readiness_expire_stale(integer)
```

---

## 5. 当前未完成事项

### 5.1 数据库层

当前尚未完成：

- `drizzle/0053_workflow_worker_readiness.sql`；
- readiness 表 owner；
- 表字段、约束和索引；
- readiness lifecycle 函数；
- 提交 admission 函数；
- 任务 claim gate 函数；
- 过期扫尾函数；
- `lib/server/db/schema.js` 中的 readiness 表定义；
- `drizzle/meta/_journal.json` 中的 `0053_workflow_worker_readiness` 登记；
- `DB_SETUP.md` 的数据库变更记录。

必须保留的数据库约束包括：

- `task_type = 'image.generate'`；
- 状态只能是 `starting/ready/draining/stopped/revoked/expired/failed`；
- 版本字段为正整数；
- route snapshot、capability snapshot、probe snapshot 必须是 JSON object；
- route snapshot hash 必须是 64 位小写 SHA-256；
- active readiness 不能缺少 TTL；
- 同一 `worker_id` 不能有两条 active readiness；
- `(state, lease_expires_at)` 索引；
- route 匹配索引；
- 历史查询索引。

### 5.2 权限层

当前尚未在 `lib/server/db/runtimePermissions.js` 中增加 readiness 函数签名和权限探针。

目标权限：

- Web/charged submission：仅 `EXECUTE` `workflow_worker_readiness_admit`；
- Worker：仅 lifecycle 函数和 `workflow_worker_readiness_claim_gate`；
- cleanup：仅 `workflow_worker_readiness_expire_stale`；
- Web、Worker、cleanup 均不得直接 `SELECT/INSERT/UPDATE` readiness 表；
- 所有 readiness 函数 `REVOKE ALL FROM PUBLIC`；
- 所有函数 `SECURITY DEFINER`，固定 `search_path = pg_catalog`；
- 需要验证函数 owner 与表 owner 一致且符合专用 owner 设计。

### 5.3 Worker 运行时

当前尚未接入：

- `trustedWorkflowWorker.js` 的 register / mark-ready；
- Worker heartbeat；
- draining、stop、revoke、fail 的数据库状态回写；
- Worker heartbeat 失败后的停止领取和现有任务放弃/失败路径；
- `worker/index.js` 中 readiness lifecycle；
- `taskQueue.claimNextTask()` 的 readiness claim gate。

### 5.4 收费提交运行时

当前尚未接入：

- `chargedSubmission.submitWorkflow()` 中的 admission；
- route 已解析、模型已锁定后，任务 INSERT、报价和 credit reservation 之前的原子门禁；
- readiness 不可用时的固定 503 `WORKFLOW_WORKER_READINESS_UNAVAILABLE`；
- readiness 失败时不产生任何任务/报价/冻结/run 的回归验证。

`workflowRunsHttp.js` 的静态门禁仍只负责：

- 特殊宿主拒绝；
- 收费开关；
- 数据库目录开关；
- Mock 路由边界。

不要用事务外的简单 ready 查询替代 `submitWorkflow()` 内的原子 admission。

### 5.5 测试与隔离验收

尚未完成：

- `tests/workflowWorkerReadiness.test.js`；
- readiness 有效、过期、撤销、排空、失败和恢复测试；
- route snapshot 不匹配测试；
- capability snapshot 不匹配测试；
- 多 Worker 同路由并发测试；
- Worker 异常退出后的 TTL 测试；
- readiness 权限负例；
- 全新随机 loopback PostgreSQL readiness fixture；
- 函数 owner、SECURITY DEFINER、search_path 和 PUBLIC 权限验收；
- Web/Worker/cleanup 最小权限验收。

---

## 6. 权威实施文档入口

新会话按以下顺序阅读，不要从零散源文件猜测状态。

### 6.1 总体执行计划

```text
docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md
```

用途：

- 查看唯一当前执行卡；
- 查看阶段 10 的任务顺序；
- 查看 §10.4 的接续授权和停止条件；
- 判断哪些历史任务已完成、哪些仍是待办。

### 6.2 新会话项目入口

```text
docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md
```

用途：

- 新协作者快速了解项目背景；
- 查看当前阶段快照；
- 查看真实 Provider、Worker、生产库和收费路径的证据边界；
- 接续时先读本文件顶部的当前近况。

### 6.3 readiness 设计基线

```text
docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md
```

用途：

- readiness 表结构；
- 状态机；
- TTL 和 PostgreSQL 时钟语义；
- admission 与 claim gate 契约；
- 运行时接线顺序；
- 多 Worker、draining、revoke、expired 和 unknown 策略；
- 离线测试与隔离验收清单。

### 6.4 本次交接记录

```text
docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS.md
```

用途：

- 作为本次交接的当前快照；
- 记录本次阶段边界；
- 避免新会话误把 readiness 设计当成实现完成。

### 6.5 上一份工作流交接

```text
docs/records/HANDOFF_2026-12-19.md
```

用途：

- 查看普通工作流可信 Worker 接线之前的历史背景；
- 只作为历史上下文，不覆盖本文件的最新 readiness 状态。

### 6.6 数据库和运行时核心文件

```text
lib/server/db/schema.js
lib/server/db/runtimePermissions.js
lib/server/worker/trustedWorkflowWorker.js
lib/server/worker/index.js
lib/server/worker/taskQueue.js
lib/server/tasks/chargedSubmission.js
lib/server/workflowRunsHttp.js
lib/server/tasks/modelRouteResolver.js
drizzle/0052_workflow_functions.sql
drizzle/meta/_journal.json
```

阅读重点：

- `schema.js`：现有表和 route snapshot 字段；
- `runtimePermissions.js`：现有角色权限和函数探针模式；
- `taskQueue.js`：现有任务租约、`FOR UPDATE SKIP LOCKED` 和过期恢复；
- `chargedSubmission.js`：任务 INSERT、报价和冻结的实际事务顺序；
- `trustedWorkflowWorker.js` / `worker/index.js`：可信宿主和生命周期；
- `modelRouteResolver.js`：route snapshot 字段和 hash 生成；
- `0052_workflow_functions.sql`：workflow owner、SECURITY DEFINER 和迁移写法；
- `_journal.json`：当前最后迁移是 `0052_workflow_functions`。

### 6.7 项目长期记忆

```text
.workbuddy/memory/MEMORY.md
.workbuddy/memory/2026-12-25.md
```

用途：

- 读取项目长期安全约定；
- 读取本次 Mock 目录验收、工作流接线和 readiness 设计上下文；
- 了解禁止触碰真实库、Provider、凭据和收费路径的历史决定。

---

## 7. 新会话建议实施顺序

新会话不要直接启动数据库或 Worker。建议按以下小步推进：

### 第一步：实现 readiness 迁移

在保持真实执行路径关闭的情况下：

1. 新建 `drizzle/0053_workflow_worker_readiness.sql`；
2. 创建表、owner、约束、索引；
3. 创建 lifecycle、admit、claim gate 和 expire 函数；
4. 撤销 PUBLIC 权限；
5. 登记 `_journal.json`；
6. 增加 `schema.js` 定义；
7. 增加 `DB_SETUP.md` 记录。

这一小步只写代码和离线结构测试，不应用到业务数据库。

### 第二步：补离线契约测试

新增 `tests/workflowWorkerReadiness.test.js`，验证：

- 迁移文件和 journal 名称一致；
- 表字段、状态常量和约束存在；
- 默认 heartbeat/TTL 正确；
- V1 capability snapshot 形状正确；
- 终态不能复活；
- 提交和领取函数存在；
- 不允许把 secret、连接串或对象字节写入 snapshot；
- 迁移未扩大 PUBLIC 权限。

### 第三步：复核权限和 SQL

只读复核：

- owner 角色是否专用；
- `SECURITY DEFINER` 是否固定 search_path；
- 函数是否全部撤销 PUBLIC；
- Web/Worker/cleanup 权限是否按最小边界设计；
- 不能让 Web 或 Worker 直接获得 readiness 表 SELECT。

### 第四步：接入 Worker readiness lifecycle

按设计顺序接入：

```text
数据库/目录/对象存储探针完成
  -> register(starting)
  -> mark_ready(ready)
  -> heartbeat
  -> draining / stopped / revoked / failed
```

任何 heartbeat 失败都必须停止领取新任务，不能继续假装 ready。

### 第五步：接入领取门禁

在 `taskQueue.claimNextTask()` 的领取事务内，和任务行锁定/任务租约写入一起调用 claim gate。

旧的历史 NULL route snapshot Mock 兼容路径可以保留，但普通可信工作流不能通过无 readiness 的旧领取路径。

### 第六步：接入收费提交 admission

在 `chargedSubmission.submitWorkflow()` 中：

```text
幂等重放预查询
  -> 路由解析
  -> 模型锁定
  -> readiness admission
  -> 读取价格
  -> generation_tasks INSERT
  -> quote / credit reservation
  -> workflow run
  -> COMMIT
```

幂等重放分支不能重新要求新的 readiness，也不能重新报价或重新冻结。

### 第七步：新隔离 PostgreSQL 验收

必须使用全新随机 loopback 数据库和随机角色，不复用开发库、生产库或旧预览库。

验收 readiness 状态机、权限、TTL、route/capability 匹配、失败不写任务、并发领取和幂等重放。

在隔离验收通过前，不开放真实收费和真实 Provider。

---

## 8. 严格禁止事项

新会话在 readiness 隔离验收完成前不得：

- 打开 `PAINTTRACK_CHARGED_SUBMISSION`；
- 打开真实 Provider；
- 读取真实 Provider 凭据；
- 启动真实 Worker；
- 连接既有业务 PostgreSQL；
- 提交真实任务；
- 产生真实费用；
- 部署生产环境；
- 使用旧的普通 Worker CLI 绕过可信宿主；
- 用事务外 ready 查询冒充原子 readiness admission；
- 把历史测试、Mock 目录或死代码当成真实执行证据；
- reset、clean、checkout、覆盖式重做或清理现有工作树修改。

数据库迁移开发约束：

- 迁移应用只允许走项目启动器规定的流程；
- 不能加 `--fresh`；
- 不得把连接串、凭据或 secret 写入文档、日志或 snapshot；
- 重启启动器前先确认没有 `generation_tasks` 的 `running/submitting` 任务；
- 未取得新的明确许可前，不进行任何真实执行或收费验证。

---

## 9. 当前任务状态

项目任务列表中与本阶段直接相关的状态：

| 任务 | 状态 | 说明 |
| --- | --- | --- |
| 设计工作流 Worker readiness 门禁 | 已完成 | 已形成设计基线并同步项目记录 |
| 设计 Worker readiness 门禁契约 | 已完成 | 已明确表、状态机、TTL、快照与窄函数契约 |
| 实现 readiness 数据库迁移 | 进行中 | 下一实施小步，尚未创建 `0053` |
| 接入提交与领取门禁 | 待开始 | 依赖迁移、权限和 lifecycle 基础 |
| 补充 readiness 回归验证 | 待开始 | 依赖迁移和接线完成 |

---

## 10. 新会话开场建议

新会话第一句话可直接使用：

```text
请先读取 docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS.md、docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md、docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md 和 docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md。不要启动数据库、Worker 或 Provider，不要打开收费。请从“实现 readiness 数据库迁移”这一步开始，先只新增 0053 迁移、schema、journal 和离线契约测试，完成后停下汇报结果。
```

交接完成标准：

```text
新会话能找到本文件；
新会话能找到 readiness 设计基线；
新会话知道迁移尚未实现；
新会话知道真实执行路径仍关闭；
新会话不会把目录可见或任务受理误报为图片已生成。
```
