# 阶段 9 · 数据库目录收费提交 API 的开放前置与门禁

> 状态：**设计完成；S1–S5 已完成（S3、S4、S5 含真实隔离 PG 证据）**（#124，2026-12-07）。本文件定义开放前置条件、门禁顺序、分片与验收矩阵；**不授权**打开收费默认值、不授权迁移开发库或生产库、不授权真实 Provider 与真实扣款。
> 前置基线：`PHASE9_CHARGED_SUBMISSION_SNAPSHOT_DESIGN.md`（事务原子性与模型锁，已通过隔离 PG 验收）、`PHASE9_DB_CATALOG_ROUTING_DESIGN.md`（免费路径的目录路由）。

## 1. 目标

把「数据库目录 + 收费提交」这个当前被显式拒绝的组合，改造成**可被受控开关打开**的路径，且任何一步不满足都失败关闭、不回落免费提交、不产生半成品账务。

非目标：真实 Provider 联调；支付/充值入口；价格规则变更；`image.edit` 全局开放；生产库迁移；把收费默认打开。

## 2. 当前事实（带位置，供复核）

| 事实 | 位置 |
|---|---|
| 收费开关存在且影响分支选择 | `app/api/tasks/route.js:35` |
| 数据库目录 + 收费：S2 起由双开关接线，`catalogFactory` 取数据库目录 | `app/api/tasks/route.js:34-56` |
| 只开 `PAINTTRACK_CHARGED_SUBMISSION`、未开 `PAINTTRACK_CHARGED_DB_CATALOG` → 503 `CHARGED_DB_CATALOG_DISABLED`；S2 之前的旧码 `CHARGED_SUBMISSION_UNAVAILABLE` 入口不再发出 | `lib/server/tasks/chargedRouteGate.js`、`route.js:45-48` |
| 免费分支用 `catalogFactory`（按请求取池）接数据库目录 | `app/api/tasks/route.js:53-55` |
| `createRoutedTaskHandler` 支持 `catalog`/`catalogFactory` 二选一，都不给即 `TypeError` | `lib/server/tasks/taskHttp.js:104-107` |
| **`createChargedTaskHandler` 只接受固定 `catalog`，没有 `catalogFactory`** ⇒ 数据库目录在收费路径上**结构上接不进去** | `lib/server/tasks/taskHttp.js:120-127` |
| 重放短路：池级只读预查询（owner + 幂等键）命中则不解析路由；未命中仍先解析再进事务 | `chargedSubmission.js` 的 `findPriorTask` / `submit` |
| 事务内顺序：625 owner+幂等键锁 → 查既有任务 → 626 模型锁 → 目录版本比对 → 价格 → 建任务 → 报价/冻结 | `chargedSubmission.js` 的 `replayExisting` / `submit` |
| 逻辑模型版本不匹配即 `MODEL_ROUTE_INVALID` | `chargedSubmission.js:141-143` |
| 启动器强制：收费必须同时开结算宿主、且必须 `--fresh`（全新隔离库） | `scripts/local-registration.js:300-301` |
| 收费模式才追加运行身份权限：`pricing_versions_for_submission`、`credit_charge_task_verified` 执行权，并撤销裸 `credit_charge_task` | `lib/server/db/runtimePermissions.js:192-210` |

**结论：**「原生收费 + 数据库目录」原先不是缺一个开关，而是缺三块：处理器工厂能力、启动器组合条件、重放语义。S1 补上第一块，S2 把入口按双开关接上；**S5 的启动器条件与 S3 的重放语义仍未处理**，所以现在只到「入口可接线」，离「可打开」还差验收与启动器授权。

## 3. 门禁清单（G1–G8，全部满足才可提交）

| 门 | 判据 | 不满足时 |
|---|---|---|
| G1 开关双确认 | `PAINTTRACK_CHARGED_SUBMISSION=1` **且** `PAINTTRACK_CHARGED_DB_CATALOG=1` | 404/503 固定码，不静默降级 |
| G2 目录可达 | `createDbModelCatalog` 查询成功 | `CATALOG_UNAVAILABLE`(503)，不回落免费 |
| G3 模型可用 | 模型存在、`enabled`、`supported_operations` 含本次 operation | `MODEL_UNAVAILABLE`/`MODEL_OPERATION_UNSUPPORTED`(409) |
| G4 快照自洽 | 哈希可自检、`logicalModelPk` 与目录版本与锁后行一致 | `MODEL_ROUTE_INVALID`/`MODEL_ROUTE_HASH_MISMATCH`(409) |
| G5 价格可用 | 存在已生效未撤销价格版本 | `NO_ACTIVE_VERSION`(409) |
| G6 账户可付 | 账户存在且 `available >= 报价` | `CREDIT_ACCOUNT_NOT_FOUND`/`CREDIT_INSUFFICIENT`(402) |
| G7 权限就位 | 运行身份仅持有两个 owner 函数执行权 + 快照四列 INSERT；无定价表/账本直接读写 | 42501 → 503 固定码 |
| G8 无残留 | 任一失败后 task/quote/reservation/reserve event 与余额零变化 | 视为设计缺陷，停手排查 |

## 4. 设计决策

### D1 处理器工厂对齐（代码缺口）——S1 已落地

`createChargedTaskHandler` 改为与 routed 版同一形状：接受 `catalog` **或** `catalogFactory`，两者都不给或都给即 `TypeError`；`serviceFactory`/`routeResolverFactory` 仍禁止外部注入。数据库目录走 `catalogFactory({ pool })`，每次请求取池，不共享跨请求解析器实例（避免持有已关闭池）。

### D2 双开关，而不是复用单开关

新增 `PAINTTRACK_CHARGED_DB_CATALOG=1`，与既有收费开关是「与」关系。理由：单开关一旦被打开，任何环境都会立刻把「数据库目录 + 收费」接上；双开关让「收费（固定/合成目录）」与「收费 + 真实目录」成为两个可独立回滚的状态，也避免本地开发环境被误开。

### D3 启动器组合条件改造（S5 已落地）

原状态：`--fresh` 是硬要求，等于「收费只能在全新库里跑」。落地后：

1. **条件收窄，不是取消**：`assertLedgerLaunchCombination` 仍要求「`--fresh` 或 `PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 声明」二者之一，缺失时抛 `CHARGED_ACCEPTANCE_DATABASE_REQUIRED`（取代原 `CHARGED_SUBMISSION_REQUIRES_FRESH_ISOLATED_DATABASE`）。声明写成**库名**而不是布尔开关——布尔开关会让「手一抖指到有历史账务的库」变成合法启动。
2. **声明必须与目标库逐字相同**：`assertChargedAcceptanceTarget(env, args, database)` 在拿到 `plan.database` 后立刻比对，不一致抛 `CHARGED_ACCEPTANCE_DATABASE_MISMATCH`；不是合法本地库名或受控图库前缀抛 `CHARGED_ACCEPTANCE_DATABASE_INVALID`。
3. **启动前只读核对**：`assertChargedAcceptanceSettled(client, scope)` 在迁移之后、授权与服务启动之前执行；「未结清」定义为「有 `credit_reservations` 但没有对应 `credit_settlements`」或「`credit_accounts.reserved_tenths > 0`」，命中即抛 `CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER` 并带出两个计数（不自动补账、不回滚历史）。收费关闭时不查库。
4. **授权幂等**：`grantChargedSubmissionPermissions` 只做 GRANT/REVOKE，真实 PG 上连续调用两次不报错且执行权集合不变（第二次授权是重启时的常态）。
5. **可核对日志**：`CHARGED_SUBMISSION_ENABLED database=<db> scope=<fresh|declared> permissions=ledger-owner-functions grants=applied`，不含连接串与口令。

**仍未改变**：收费默认关闭；本步只改启动器的准入条件，不打开任何默认值。

### D4 重放语义修正（S3 已落地）

现状（修正前）：`resolve()` 在事务外，重放已存在的收费任务时若目录不可用，会以 `CATALOG_UNAVAILABLE` 失败，而不是返回原任务。对免费路径这是「宁可失败」，对**收费**路径很糟：用户看得到任务却看不到结果。

落地方式：`submit()` 先做一次池级只读预查询（`SELECT 1 … WHERE owner_id=$1 AND idempotency_key=$2 LIMIT 1`），命中就不解析路由，直接进事务走 `replayExisting`；未命中才解析路由再进事务。判断仍以事务内为准：

- **预查询命中、事务内已删** → 事务返回 `null`，按未命中处理，回落正常建单（不报错、不跳过建单）。
- **预查询未命中、事务内出现**（并发同键）→ 事务内 `replayExisting` 先跑，按重放返回，不撞唯一键。
- **预查询本身失败**（连接/42501）→ 失败关闭，不把「查不动」当成「没有任务」。

代价：每次收费提交多一次索引点查（`generation_tasks_owner_idempotency_unique`）；预查询命中但行已删时多一次空事务。取舍明确：不加新表、不加新锁。

### D5 错误码矩阵不变，新增一个

保留 `chargedSubmission.js` 现有映射；新增 `CHARGED_DB_CATALOG_DISABLED`(503) 表示「收费已开但没有数据库目录授权」，与 `CHARGED_SUBMISSION_UNAVAILABLE` 区分，避免排查时把「开关没开」和「目录通道没授权」混为一谈。**S2 已落地**：入口不再发旧码，旧码只留在历史文档里。

### D6 可观测

提交被拒时审计与日志必须能区分 G1–G8 的哪道门；日志只写固定码与 `requestId`，不写价格、余额、连接串。

## 5. 分片

| 片 | 内容 | 授权状态 |
|---|---|---|
| S0 | 本设计稿 | 本次完成 |
| S1 | `createChargedTaskHandler` 支持 `catalogFactory`；离线测试（二选一、都不给、都给、不共享实例） | **已完成（离线）**：`taskHttp.js:120-141`；新增 2 例，`tests/taskApi.test.js` 33/33 通过 |
| S2 | `route.js` 收费分支接 `catalogFactory`，双开关判定与 `CHARGED_DB_CATALOG_DISABLED` | **已完成（离线）**：判定抽到 `lib/server/tasks/chargedRouteGate.js`（路由文件是 ESM，测试 require 不进来）；`tests/chargedRouteGate.test.js` 5/5，含 `route.js` 接线结构锚点 |
| S3 | D4 重放短路 + 竞态测试 | **已完成**：`findPriorTask` + `replayExisting`；离线 4 例（目录不可用重放、命中原删、预查询失败失败关闭、预查询参数），真实隔离 PG 报告 `database-acceptance-mxcug11y_baa889.json` 顶层 `passed`（68 passed / 0 failed / 2 skipped），含「目录不可用时重放既有任务返回原单，新单仍 503」 |
| S4 | 隔离 PostgreSQL 验收：真实目录 + 收费 + 目录版本并发 + 重放 + 余额不足 + 零价档 | **已完成（接线等价口径）**：`tests/fixtures/charged-catalog-api-postgres.cjs`，10 项断言全绿；报告 `database-acceptance-mxcuoczv_6cd283.json` 顶层 `passed`（78 passed / 0 failed / 2 skipped）。**限制见 §7**：不是字面走 `route.js` 的端到端验收 |
| S5 | 启动器组合改造（D3） | **已完成（用户批准后实施）**：`--fresh` 硬要求收窄为「`--fresh` 或显式声明 `PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 且与目标库名逐字一致」；启动前只读核对未结清冻结；授权可重复执行；新增 `CHARGED_SUBMISSION_ENABLED` 启动日志。离线 `tests/localRegistrationLauncher.test.js` 24/24；真实隔离 PG 报告 `database-acceptance-mxcuwg12_805119.json` 顶层 `passed`（82 passed / 0 failed / 2 skipped），含 3 条 S5 断言。**限制见 §7**：未实际执行启动器（未起服务、未碰开发库） |

## 6. 验收矩阵（S4 已逐条取证）

S4 的取证方式统一为「接线等价」（见 §7 限制）：同一组环境变量 + 同一条 `resolveChargedRouteGate` 判定 + 同一个 `createChargedTaskHandler({ catalogFactory: ({ pool }) => createDbModelCatalog({ pool }) })` 构造，请求走真实 HTTP，目录走真实数据库列级 SELECT，事务走真实运行身份。

| 场景 | 必须成立 | S4 证据 |
|---|---|---|
| 双开关开启、目录正常、价格生效、余额充足 | 201；task 带非空快照；quote/reservation/reserve event 各一条；余额减少值等于冻结值 | 已验：`route_snapshot.logicalModelId` / `logicalModelVersion=1` / 64 位哈希回库核对；余额 14→7/7 |
| 仅收费开关开、目录开关关 | `CHARGED_DB_CATALOG_DISABLED`(503)，零写入 | 已验：判据纯函数断言；该分支不构造服务，零写入由「服务未被创建」保证 |
| 目录查询失败 | `CATALOG_UNAVAILABLE`(503)，**不回落**免费提交 | 已验：已关闭的池 → `createDbModelCatalog` 包成 `CATALOG_UNAVAILABLE` → 503；四表行数不变 |
| 模型禁用 / operation 不支持 | 409，零写入 | 已验：`MODEL_UNAVAILABLE` / `MODEL_OPERATION_UNSUPPORTED`，四表零行 |
| 目录版本在提交中被更新 | 收费先持锁则更新等待；旧快照提交失败，task/quote/reservation/ledger 零残留 | 已验：`catalogFactory` 内「读目录后立刻前进版本」制造时序 → `MODEL_ROUTE_INVALID`(409)，四表与余额零残留；「先持锁则更新等待」由 #123 的真实 advisory lock 场景覆盖 |
| 余额不足 / 无账户 | 402，零写入 | 已验：`CREDIT_INSUFFICIENT` / `CREDIT_ACCOUNT_NOT_FOUND`，四表零行，余额未动 |
| 零价档 | 有 task 与 quote，无账户变更、无冻结、无账本事件 | 已验：201、quote=0、无 `credit_accounts` 行、无 reservation、无 ledger |
| 同键重放（目录可用） | 返回原任务与原冻结，不重算价格、不新增事件 | 已验：200 + `Idempotency-Replayed: true`，同 task id，报价行数仍 1，余额不变 |
| 同键重放（目录不可用） | 按 D4 返回原任务与原冻结，不解析路由、不新增事件 | 已验（S3，`charged-submission-postgres`）：目录抛 `CATALOG_UNAVAILABLE` 时重放返回原单；同夹具另证「新单仍 503」 |
| 运行身份越权 | 定价表/账本直接写 42501；仅两个 owner 函数可执行 | 已验：`pricing_quotes`/`pricing_versions` SELECT 与直接 INSERT 均 42501，`credit_charge_task` 无执行权；`pricing_versions_for_submission` 只回时间轴 |

## 7. 停止条件与未取得证据

- 不打开收费默认值；不迁移开发库与生产库；不调用真实 Provider；不执行真实扣款。
- **S5 的口径限制（不得省略）**：S5 落地后**没有实际执行过启动器**——没有起 Next/Worker、没有在开发库 `pt_local_auth_000000000000` 上跑过一次 `PAINTTRACK_CHARGED_SUBMISSION=1` 的启动。证据只到「准入判定（纯函数，离线）+ 未结清核对与授权幂等（真实隔离 PG）」。首次真跑必须由用户单独决定，且在跑之前先确认该库的 `credit_reservations`/`credit_settlements`/`credit_accounts.reserved_tenths` 现状。
- **S4 的口径限制（不得省略）**：`app/api/tasks/route.js` 是 Next 的 ESM 模块，验收脚本（CommonJS）require 不进来，所以 S4 是**接线等价**验收——判定函数、处理器工厂、目录实现、服务实现都是产品代码本身，唯一差别是「谁读环境变量、谁写那条 503」。它**不能**证明 `route.js` 在运行时被正确加载、也不等于端到端路由验收。要取得字面端到端证据，需把路由装配抽成可在 Node 里 import 的模块（会改动产品结构，未获授权）。
- 未取得证据：真实 Provider 下的收费任务执行、生产库权限、真实支付/退款、`next build`、目录规模下的查询性能、`image.edit` 在收费路径上的定价与门禁、S5 改造后的既有开发库行为（未实际启动）。
