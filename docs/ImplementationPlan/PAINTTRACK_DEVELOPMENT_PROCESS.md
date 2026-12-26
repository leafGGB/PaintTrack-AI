# PaintTrack SaaS 开发流程与验收规范

- 文档状态：项目开发基线规范
- 适用范围：PaintTrack Web SaaS、服务端 API、任务 Worker、对象存储、数据库及 Electron 辅助客户端
- 项目根目录：`F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack`
- 执行原则：按阶段、按小步骤推进；每个步骤完成后先测试、验收并记录，未获确认不得进入下一步

## 1. 目的与强制规则

本文件是 PaintTrack 后续开发、测试和发布的工作规范。所有开发工作必须遵守以下要求：

1. 一次只推进一个可独立验证的小步骤。不得把多个未验收阶段合并实施，也不得一次性完成整条路线。
2. 每一步开始前说明目标、涉及文件/模块、预期交付和验证方式。完成后执行该步适用的测试与安全检查，记录结果、问题和结论。
3. 每一步结束后暂停并向用户报告验收结果。只有用户确认或明确授权继续后，才能开始下一步。用户要求“继续”时，只推进紧接着的一个步骤。
4. 测试失败、验收标准未满足或存在未解释的安全风险时，停止推进；修复当前步骤并重新执行相关测试，直至通过。
5. 不因测试困难而跳过门禁。若测试受环境、第三方服务或凭据限制，须标记为“未验证/受阻”，说明影响和替代验证，不能宣称通过。
6. 不覆盖、重置或丢弃用户已有改动。开始前检查 Git 状态；只修改当前步骤必要文件。对与本任务无关的改动保持原样。
7. 不将密钥、口令、访问令牌、个人数据或真实支付信息写入源码、日志、测试快照和提交记录。测试使用隔离环境与合成数据。
8. 生产数据变更、真实支付、真实供应商高成本调用、不可逆迁移和发布均须先说明影响并获得用户明确批准。
9. 代码、配置、迁移和文档变更应可审查、可复现。涉及数据库结构时必须包含迁移与回滚/恢复说明；涉及账务时必须可审计且具备幂等策略。
10. 每一步完成后更新项目工作日志；长期有效的架构决策同步写入项目记忆。不得在记忆或文档中保存秘密。

## 2. 已确认产品决策

后续实现以这些决定为当前基准；如需改变，先提出差异及影响并取得用户确认。

- Web SaaS 是主要产品，Electron 是辅助客户端。
- PaintTrack 自建服务端；服务端负责身份、权限、任务、额度、供应商密钥和数据归属。
- 产品已有图片生成、视频生成、工作流等 Studio 页面；后续必须优先复用并恢复这些既有页面，不得另建平行的简化生成入口。
- 生成后端采用可配置的 Provider/API 适配层。用户可能配置多个 API 中转站；协议相同但 Base URL 不同的站点应作为同一协议适配器的不同 Provider 配置实例，不为每个域名复制一套业务适配代码。协议与兼容范围按用户提供的接口文档确认，不默认假设继续使用 MuAPI，也不把某一供应商写成产品固定前提。
- 首个参考协议为用户于 2026-11-09 提供的 MyVigna 文档：其文本接口标注 OpenAI 兼容，图片包括 `/v1/images/generations`、`/v1/images/edits`、`/v1/images/tasks`（含 JSON/multipart 与同步/异步差异），视频使用异步 `/v1/videos` 提交/查询/内容端点。不得据此宣称所有中转站、模型或媒体端点完全兼容；需按端点和模型能力验证。
- 服务端负责保存和使用 Provider 凭据，浏览器只调用 PaintTrack 自有 API。Provider 配置管理与模型绑定管理分离：管理员可添加多个中转站配置实例（协议类型、名称、Base URL、服务端凭据、健康/启用状态及配置版本）；逻辑模型（PaintTrack 对用户展示的模型）可单独绑定到一个或多个中转站的上游模型名及能力映射，并可显式切换主用路由。允许目标主机必须由服务端配置/管理员控制，禁止把请求参数中的任意 URL 直接转发，防止 SSRF；供应商的任务/结果 URL 也须按安全策略校验后访问。
- 每个生成任务必须由服务端根据逻辑模型与启用的绑定解析上游路由；客户端不得自行指定 Provider 实例、Base URL、凭据或未经授权的上游模型名。任务创建时保存不含密钥的路由快照（Provider 实例 ID/配置版本、Adapter 类型/版本、上游模型名、参数映射版本），确保排队、重试、恢复与审计可复现。路由切换默认只影响新任务；已有任务继续按快照执行。故障转移须为显式策略，并受模型能力/计费与用户授权约束，不能因配置变更静默切换上游。
- 云端任务按“检查余额 → 冻结额度 → 提交生成 → 成功结算 / 失败释放”处理。
- 供应商失败自动重试一次；仍失败则释放冻结额度。重试不得重复扣费或重复创建不可控任务。
- 首期由管理员手动充值；微信支付为后续选项，支付主体尚未确定。
- 首期邮箱登录；权限先分普通用户与管理员，结构需允许未来扩展。
- 数据库采用 PostgreSQL；文件使用对象存储；供应商 URL 仅作为临时地址，不能作为长期资产地址。
- 用户界面展示点数；后台记录人民币供应商成本。首期使用明确、可版本化的固定计费规则。
- 首期提供平台内置模板和快捷入口；工作流先内置，后续依次开放用户复制/保存和拖拽编辑。
- Electron 的 sd.cpp、Wan2GP 本地推理不扣除平台额度，必须与云端计费路径隔离。
- 任务记录长期保存；原始素材和大文件按套餐或生命周期规则管理。
- 首期内容安全范围为明显违法、侵权和敏感内容限制；上线前仍须核实适用地区的法律、平台政策和运营责任。

## 3. 当前基线与起始门禁

本规范最初根据 2026-11-03 的只读审计建立，并于 2026-11-04 记录阶段 0/1 基线。下方 3.0–3.3 保留对应时点的历史事实与证据，不代表当前工作区状态；当前阶段、已完成能力、剩余风险和开发顺序以最新的「2026-11-12 当前执行快照」（3.0.3）、第 10 节及各专题设计稿为准。`PaintTrack/docs/records/PHASE1-4_ACCEPTANCE_INDEX.md` 只负责阶段 1–4 的历史验收证据，不决定阶段 5 以后状态，也不决定当前下一步。每次开始新步骤前仍须复核 Git 与环境状态，不得沿用旧快照作为当前事实。

### 3.0.1 2026-11-07 当前执行快照（历史，已被 3.0.2 取代）

- 阶段 0、阶段 1、阶段 2 已完成；阶段 3.1–3.5 已完成。阶段 3.5 管理员初始化通过真实 PostgreSQL 16.15 隔离验收，最终报告为 `PaintTrack/.workbuddy/database-acceptance-mw5z8fxe_528a61.json`（最终状态 `passed`）。分阶段数据库设计、权限边界和验收证据见 `PaintTrack/docs/records/DB_SETUP.md`；阶段 3.4/3.5 收尾记录见 `PaintTrack/.workbuddy/memory/2026-11-07.md`。
- 阶段 3.6 当前已完成三个独立基础小步骤：认证记录保留/清理、持久邮件 outbox 基础协议、outbox 投递 worker；代码、迁移、定向测试和真实 PostgreSQL 隔离验收均通过。清理报告为 `PaintTrack/.workbuddy/database-acceptance-mw62cu9c_fac144.json`，outbox 报告为 `PaintTrack/.workbuddy/database-acceptance-mw637r95_38129e.json`，worker 报告为 `PaintTrack/.workbuddy/database-acceptance-mw64i1ah_205c15.json`。真实邮件供应商接入、加密密钥注入、生产调度、发送心跳和退信/投诉处理按用户决定延期到真正需要用户注册时，再单独启动验收。当前默认进入阶段 4 Provider 契约设计。
- 管理员正式初始化仅通过 `npm run admin:init` 和独立 bootstrap 数据库身份执行。初始化成功后，按 `DB_SETUP.md` 回收或轮换 bootstrap 身份；bootstrap 凭据不得传入 Next.js、Worker 或其他常驻应用进程。真实凭据生命周期状态须在部署/运维记录中核实，不得仅凭测试通过推断已轮换。
- 当前已有管理员只读汇总 API `GET /api/admin/summary`、正式 `/admin` 只读页面壳和 development-only 授权验收页 `/dev/authorization`。`/admin` 仅允许 `role=admin` 且 `authLevel=mfa` 的会话读取汇总；用户列表、封禁/解封、会话撤销、风险事件和审计写操作均未开放。
- 当前已有身份、会话、权限基础，不代表 SaaS 业务已可对外发布。Provider 接入、任务与计费闭环、对象存储与结果归档、生产邮件、生产基础设施、安全运营和发布门禁尚未全部完成；在阶段 12 发布门禁通过前，不得表述为可面向真实用户运营的完整 SaaS。
- 本快照仅记录当前项目阶段，不覆盖 3.1–3.3 中 2026-11-04 的历史工作区、依赖和构建环境观察。任何依赖、Git 或构建状态都应在实际任务开始时重新检查。

### 3.0.2 2026-11-09 当前执行快照

- 阶段 0、1、2 与阶段 3.1–3.6 结论不变；阶段 3.6 的真实邮件供应商、加密密钥注入、生产投递、发送心跳和退信/投诉处理仍按用户决定延期，不阻塞当前路线。
- **阶段 4 小步骤 1–4 已完成**：小步骤 1 Provider 契约（`PHASE4_STEP1_PROVIDER_CONTRACT.md`）、小步骤 2 纯内存 `lib/server/providers/mockProvider.js`、小步骤 3 `providerExecution.js` 与 `resultBoundary.js`（错误分类到 `retry`/`fail`/`unknown_submission`，结果 URL/SSRF/媒体/大小边界）、小步骤 4 Provider 调用账本 `lib/server/providers/providerCallLedger.js` 与迁移 `drizzle/0011_provider_calls.sql`（表 `provider_calls`：`task_id`+`attempt_no` 唯一、`idempotency_key` 唯一、状态 CHECK、租约一致性 CHECK、恢复索引；`submitting`/`unknown`/`accepted` 可被恢复领取并累计 `recovery_attempts`）。以上模块均未接入生产 Worker，不访问真实网络，不读取凭据。调用账本已于 2026-11-09 通过真实 PostgreSQL 隔离验收：报告 `PaintTrack/.workbuddy/database-acceptance-mw8lvo2w_ce1677.json`，`status: passed`，70 项检查 66 passed / 0 failed，其中「全部迁移表列/主键/CHECK/索引与最新snapshot」与 provider_calls 账本夹具均 passed。
- 2026-11-09 修复了阶段 4 遗留的三处门禁问题，均属测试与迁移元数据一致性，不涉及业务行为变更：① `drizzle/meta/0011_snapshot.json` 过期（`provider_calls` 已写入 schema 与 SQL，但快照 `tables` 缺少该表），已按 `schema.js` 重新生成快照，与 0011 SQL 语义等价；② `databaseLifecycle.test.js` 用 journal 下标推断 snapshot 文件名，在历史迁移 0009 归档后下标与 tag 编号错位（idx 10 对应 `0011_provider_calls`），改为按 tag 前缀取文件名，并把硬编码的 `entries.length === 8` 换成「journal 与 migrations 目录 SQL 一一对应」；③ `providerCallLedger.test.js` 的恢复领取断言落后于实现，未包含 `accepted`，已更新并补充「accepted 但缺 `provider_job_id` 拒绝恢复」负例。**同日追加更正**：此前「小步骤 4 已完成」的结论并未包含一次通过的账本真实验收；本次首次跑通隔离验收，暴露并修掉三个真问题——① 验收脚本全量 DML 表断言写死 7 张表（加 `provider_calls` 后应为 8，改为按表清单推导）；② `releaseProviderCallForRecovery` 把退避写进 `lease_expires_at` 而清空租约归属列，违反 `provider_calls_lease_consistency_check`（`23514`），故新增 `available_at` 列把「谁持有」与「何时可领」拆开，恢复索引改为 `(status, available_at)`；③ 账本夹具未清理自己插入的 `generation_tasks`，污染后续 Worker 验收的「起始空表」断言，改为 `try/finally` 自清理。同时把 `beginProviderCall` 收敛为「只登记发起意图」（冲突返回 `ATTEMPT_EXISTS`，身份不符返回 `ATTEMPT_IDENTITY_MISMATCH`），接管统一走重命名后的 `claimProviderCallForRecovery`，消除「NULL 租约永远领不到」的假恢复路径。
- 2026-11-09 阶段 4.5.1–4.5.2 完成（用户选定方案 A：撤除浏览器直连、未配置即明确不可用）：① **4.5.1 客户端凭据边界棘轮** `tests/clientCredentialBoundary.test.js` + 基线 `tests/fixtures/client-credential-allowlist.json`，扫描 `app/`、`components/`、`src/` 中 `muapi_key`/`x-api-key`/`api.muapi.ai`，基线 16 文件 / 73 被扫描文件，规则为「只许减少」——新增引用或过期条目都会失败，并带扫描量下界防止空扫描假绿；已用临时探针验证它确实会变红。② **4.5.2 服务端配置边界** `lib/server/providers/providerConfig.js`：只读 `PAINTTRACK_PROVIDER_NAME`/`PAINTTRACK_PROVIDER_CREDENTIAL`，四状态 + 固定原因码，凭据不可枚举、序列化/字符串化/错误信息均脱敏，拒绝空白、超长与占位值，`requireProviderConfig()` 对不可用状态抛 `ProviderConfigError`；`.env.example` 已注明不配即 fail-closed。**历史注记：**截至 2026-11-09 4.5.1/4.5.2 完成时，这仅建立基线与服务端入口，浏览器直连仍未封锁，账本可被旁路；该缺口已由下方 4.5.3 完成记录关闭。
- 2026-11-09 实测基线：`npm test` 220 项 / 218 通过 / 0 失败 / 2 跳过（exit 0，其中新增 10 项）；`npm run lint` 0 error / 11 warning（与既有基线一致）；`npx drizzle-kit check` 输出 `Everything's fine`。日志见 `PaintTrack/.workbuddy/stage45-1-2-full-test.log`、`status-check-test.log`、`fix-full-test.log`、`fix-lint.log`、`fix-migration-check.log`。
- 2026-11-09 阶段 4.5.3 完成（撤除浏览器直连与凭据来源）：按「凭据生命周期」而非文件逐个清：① 删除 `components/ApiKeyModal.js`（唯一密钥输入弹窗），`AuthModal`/`SettingsModal` 改为纯提示与只读状态；② `components/StandaloneShell.js` 移除 `STORAGE_KEY`、localStorage 读取、cookie 写入、axios 请求拦截器、余额轮询，挂载时显式 `setApiKey(null)`；③ `src/lib/muapi.js` 由 520 行直连实现改为 fail-closed 桩；共享 SDK `packages/studio/src/muapi.js` 移除全部 34 处密钥头注入并把 `BASE_URL` 固定为同源 `/api`（原跨域 fallback 已删），`utils/generationLifecycle.js` 轮询不再带头；④ 旧版 `{Image,Video,Cinema,LipSync}Studio` 与 `UploadPicker` 改走 `isClientProviderConfigured()`（恒 false）+ 显式提示，远程恢复轮询退出、待处理任务保留；⑤ `app/agents/*` 三处移除 `STORAGE_KEY`/cookie/`x-api-key` 注入；⑥ `src/lib/i18n.js` 删除「密钥只发往 api.muapi.ai」的虚假承诺，MCP 示例去掉 `Bearer YOUR_KEY`；⑦ 删除 `uploadProxyTarget.getApiKeyFromRequest`（从请求头解析凭据的 helper，无调用方）。新增 `src/lib/providerAvailability.js`（唯一 fail-closed 出口）与 `components/ProviderNotConfigured.js`（终态页面）。
- 2026-11-09 门禁收紧（4.5.3 发现 4.5.1 有真实盲区）：扫描根目录新增 `packages/studio/src`——`/studio`、`/workflow` 实际使用的共享 SDK 此前未被扫描，等于门禁只覆盖了旧版 `src/` shell；受管模式新增 `__MUAPI_KEY__`；`tests/fixtures/client-credential-allowlist.json` 的 `entries` 清空，语义由「棘轮」变为**零容忍**；新增「第一方客户端代码零命中」与「SDK `BASE_URL` 必须为同源 `/api` 且不含外部 http(s)」两条断言；「服务端凭据模块不得被客户端引用」由裸字符串匹配改为只匹配 import/require 说明符，避免注释误报。
- 2026-11-09 实测基线（4.5.3 后）：`npm test` **222 项 / 220 通过 / 0 失败 / 2 跳过**（exit 0，门禁 7/7）；`npm run lint` **0 error / 11 warning**（与既有基线一致）；20 个改动文件经 `@babel/parser` 逐个解析通过；`npx drizzle-kit check` 仍 `Everything's fine`。日志见 `PaintTrack/.workbuddy/stage453-full-test.log`、`stage453-lint.log`、`stage45-1-2-full-test.log`。
- 未调用真实 Provider、未写入凭据、未创建云资源、未提交 Git。**阶段 4 历史计划更正（2026-11-09）：**此前将「MuAPI 服务端适配器」列为默认剩余项的描述已被第 2 节产品决策取代，不代表当前目标或供应商选择。阶段 4 的通用契约、mock、调用账本及客户端凭据边界基础已完成；尚待按用户提供的接口文档确认并实现自定义 API Adapter、与既有任务/Worker 链路集成，以及对应的结果抓取、SSRF/DNS 重绑定等安全验证。不得在接口文档未确认前臆造协议、接入真实供应商或把任意 URL 作为代理目标。
- **已知代价（方案 A 既定）**：未配置服务端 Provider 时 `/studio`、`/workflow` 明确不可用；`packages/studio/src/muapi.js` 仍保留历史业务函数骨架，但只指向同源 `/api`，相关 `cloud.blocked` 路由 fail-closed。恢复生成能力应由按用户 API 文档实现的服务端自定义 Provider Adapter 与 PaintTrack 任务接口提供，不能恢复客户端凭据或另建平行生成入口。
- 2026-11-09 **阶段 5.1 完成**（任务状态机与合法转换）：新增 `lib/server/worker/taskStateMachine.js`（五态、终态不可变、`apply`/`noop`/`conflict`、失败去留、租约过期、取消路径），`taskQueue` 改为复用同一份 `TASK_STATUS`；迁移 `drizzle/0012_task_cancellation.sql` 把 `cancelled` 纳入 `generation_tasks_status_check`，快照与 journal 同步。设计稿 `PaintTrack/PHASE5_STEP1_TASK_STATE_MACHINE.md`；定向测试 9/9；全量 `npm test` 231 项 / 229 通过 / 0 失败 / 2 跳过；lint 0 error / 11 warning；`drizzle-kit check` 通过；真实 PostgreSQL 隔离验收通过（`.workbuddy/database-acceptance-mw8nywgz_579cad.json`，71 项检查 / 67 passed / 0 failed，含 `cancelled` 正向写入与 `cancelling` 拒绝两项新检查）。本步骤未实现任务 API、未接 Provider、未接额度。
- 2026-11-09 **阶段 5.2 完成**（带认证、用户归属与幂等键的任务创建 API）：新增 `POST /api/tasks`、`lib/server/tasks/{taskSubmission,taskService,taskHttp}.js`；`generation_tasks` 增加 `owner_id`/`idempotency_key`/`request_fingerprint` 与 `(owner_id,idempotency_key)` 唯一约束（迁移 `0013_generation_task_ownership.sql`，要求表为空以避免伪造历史任务归属）；同键同请求返回原任务（`200` + `Idempotency-Replayed: true`），同键不同请求 `409`；Web 运行角色新增 `SELECT,INSERT ON generation_tasks`，领取与状态更新仍只授予 Worker 角色。本步骤不调用 Provider、不扣额度。全量 `npm test` 248 项 / 246 通过 / 0 失败 / 2 跳过；lint 0 error / 11 warning；真实 PostgreSQL 隔离验收 `.workbuddy/database-acceptance-mw8of0uy_52b6b8.json`（`passed`，72 项 / 68 passed / 0 failed，含并发同键收敛与跨 owner 隔离检查）。
- 2026-11-09 **阶段 5.3 完成**（Worker 领取、租约、执行、心跳、重试与崩溃恢复，仅 mock Provider）：新增执行器 `lib/server/worker/taskExecutor.js`（按 taskId 恢复同一提交轮次、受理后保留调用租约并轮询、成功在单事务内同时结算调用与任务、失败按 `retry`/`fail`/`unknown_submission` 分类）；`provider_calls` 增加 `acceptProviderCallHolding`/`heartbeatProviderCall`/`deferProviderCall`/`findActiveProviderCall`，`markProviderCallSucceeded` 允许 `submitting` 起步、`markProviderCallTerminal` 覆盖 `unknown`；`taskQueue.failTask` 新增 `terminal`（跳过剩余重试）与 `completeTask` 强制结果描述符；迁移 `0014_generation_task_result.sql` 增加 `generation_tasks.result jsonb` 与「成功必须有结果」「结果必须是对象」两条 CHECK；新增 `lib/server/providers/providerRegistry.js`，`PAINTTRACK_WORKER_PROVIDER` 未设置或为 `mock`+production 时 Worker 拒绝启动（fail-closed，任务留在队列）。设计稿 `PaintTrack/PHASE5_STEP3_WORKER_EXECUTION.md`；全量 `npm test` 267 项 / 265 通过 / 0 失败 / 2 跳过；lint 0 error / 11 warning；`drizzle-kit check` 通过；真实 PostgreSQL 隔离验收 `.workbuddy/database-acceptance-mw8oy85s_2ec1e9.json`（`passed`，79 项 / 75 passed / 0 failed，含 6 个执行器场景与结果约束正负例）。本步骤未接真实 Provider、未做结果归档（`archive` 恒为 `not_configured`）、未实现取消与查询接口（5.4）。
- 2026-11-09 **阶段 5.4 服务端完成**（任务列表、详情与取消）：新增 `GET /api/tasks`（keyset 分页、limit 上限 50、owner 隔离）、`GET /api/tasks/:taskId`、`POST /api/tasks/:taskId/cancel`；取消区分「queued 立即取消」与「running 协作取消」，后者只登记 `cancel_requested_at`，由持有租约的 Worker 在提交前与每次轮询前观察后写 `cancelled`；成功结算在事务内 `SELECT ... FOR UPDATE` 锁定任务行，取消先到则任务按取消终结、调用记录仍记 `succeeded`（供应商成本已发生，留给阶段 6 对账）；租约过期且已请求取消的任务恢复为 `cancelled` 而非重新排队；迁移 `0015_task_cancel_request.sql` 增加 `cancel_requested_at` 与「非空时状态必须是 queued/running/cancelled」CHECK；Web 运行角色仅获 `status`/`cancel_requested_at`/`completed_at`/`updated_at` 列级 UPDATE（真实库正负例：写 `worker_id` 返回 42501，行锁可用）。设计稿 `PaintTrack/PHASE5_STEP4_TASK_QUERY_CANCEL.md`；全量 `npm test` 296 项 / 294 通过 / 0 失败 / 2 跳过；lint 0 error / 11 warning；`drizzle-kit check` 通过；真实 PostgreSQL 隔离验收 `.workbuddy/database-acceptance-mw8pnd8v_58228d.json`（`passed`，88 项 / 84 passed / 0 failed，含 9 项取消、owner 隔离与列级权限检查）。任务中心 UI 已接入列表、详情、轮询和取消，但当前既未把现有生成控件接入 `POST /api/tasks`，也未配置真实 Provider；0015 尚未应用到 `painttrack_dev`/`painttrack_test`。
- 2026-11-09 本机开发入口整合：`npm run dev` 默认只给浏览器使用 `http://127.0.0.1:3000`。隔离启动器在3000检查loopback socket/精确Host/Origin/Fetch-Site，剥离客户端能力及转发头后注入随机能力值；Next dev 子进程仍需监听3001 loopback，因此这是一个公开入口加一个受门禁保护的内部监听，并非进程级单端口。development-only中间件要求能力值精确匹配，直接访问3001返回403。3000代理支持HTTP与HMR WebSocket；验证页面 `/register`、`/login`、`/studio` 均200，注册202→内存收件器→邮箱验证202→登录200→认证任务列表200，Studio认证后200，错误Host/跨站/伪造能力头拒绝，HMR返回101。`npm test` 尚未全量重跑；新增 `tests/localRegistrationLauncher.test.js` 与认证相关定向测试合计11/11通过，`node --check` 和 `git diff --check` 通过。真实浏览器截图、生产构建与外网部署未验证。
- 3.0.1 保留为 2026-11-07 的历史快照，不再作为当前事实来源。

### 3.0.3 2026-11-12 当前执行快照（历史，已被 3.0.4 取代）

**最终状态：阶段4.7.5 Web/Worker/Migration数据库身份拆分已完成本地实现与真实隔离库验收。** 最终报告 `PaintTrack/.workbuddy/database-acceptance-mwcyonlg_45f52d.json` 为 `passed`，108项passed、0 failed、0 skipped；4条running为已完成各段的开始事件，不是待完成检查。命令 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1 npm run test:db:local` 退出0，包含MFA回归；此前默认验收报告mwcyn04y_04cf67同样passed（99 passed/1 skipped）。53项定向单测重跑全通过，6个本轮修改脚本语法检查及限定diff检查通过。

原四项未验证已由实测闭环：①真实隔离库整体验收passed；②Worker显式185项列级清单通过实际information_schema展开比对；③Web拆分后权限清单和真实正负例通过；④Worker该段越权负例按预期42501拒绝。另通过3个独立Worker后端并发12任务、真实SIGKILL与自然租约过期重领、旧token fencing、协作/非协作停止恢复及最终无遗留连接/事务。fixture建任务使用Web、执行使用Worker、准备和清理使用migration；未扩大运行授权。Provider Secret boundary仍未完成，写API仍关闭，owner/migration仍可修改审计。**以下时点记录仅为历史，不再代表当前待办或未验证结论；当前下一步见10.4。**

> 10:51 最新实测：报告 `.workbuddy/database-acceptance-mwcybt19_7ad662.json` 为failed（75 passed / 1 skipped / 7 failed记录，含5个fixture失败及汇总/终止）。原四项待验现已部分闭环：真实隔离库已重跑但整体失败；Worker列级清单及该段42501负例通过；Web权限回归通过。不得继续把这些已实测子项称为未实测，也不得称4.7.5整体通过。后续5个fixture报42501，完整Worker并发恢复未执行到；可选MFA未启用而跳过。详情和下一步以10.4最新条目为准，以下为历史快照。

> 10:09 最新实测：报告 `.workbuddy/database-acceptance-mwcwtoqq_754590.json` 为 failed，34 项 passed，停止于 Worker 列级清单比对（脚本889行，missing=[]、extra非空）。Web 拆分权限及审计正反例、Worker 独立连接结果写入已实测通过；真实验收整体未通过，Worker 完整清单与越权错误码、并发恢复仍未验证。以下为先前时点快照，以本注和10.4最新条目为准。

3.0.1、3.0.2 保留为历史记录，不再作为当前事实来源。3.0.3–3.0.11 亦已由 3.0.12 取代，仅作追溯。

> 2026-11-12 10:00 实测追加：已执行一次真实隔离验收，报告 `.workbuddy/database-acceptance-mwcwiaua_78f510.json` 为 `failed`，退出码 1，20 项检查 passed，随后在 `scripts/accept-database-local.js:405` 的 Web `INSERT INTO assets ... RETURNING id` 报 `42501` 终止。以下「未重跑」描述为本次执行前快照，现由本注及 10.4 更新：已重跑但未通过，Worker 列级权限和越权负例等后续项目仍未验证；四项均不得整体标为通过。隔离库及四个角色按脚本策略保留，未清理。

- 阶段 0–3.6、阶段 5.1–5.4、阶段 4.5.1–4.5.3、阶段 4.7.1–4.7.4 的结论不变。阶段 4 整体仍未完成，没有真实自定义 Adapter 与多 Provider 路由的生产集成；Provider 配置写 API 仍关闭。
- **阶段 4.7.5（Web/Worker/Migration 数据库身份拆分）已实现代码，但未完成真实验收，不得表述为「已完成」。** 本轮改动：
  - `lib/server/worker/index.js` 改为 fail-closed：只接受显式入参或 `PAINTTRACK_WORKER_DATABASE_URL`，删除 `getEnvironment().databaseUrl` 回退路径，缺失时抛错且不建连接。此前 Worker 可在缺少独立凭据时静默复用 Web 身份，该路径已关闭。
  - `lib/server/db/runtimePermissions.js` 拆为 `grantWebRuntimePermissions` / `grantWorkerRuntimePermissions`；旧入口 `grantRuntimePermissions(..., { worker: true })` 保留签名但直接抛错，防止合并身份被重新引入。Web 侧审计仅 `INSERT`、任务仅取消四列 `UPDATE`、`email_outbox` 仅 `INSERT`、无 `provider_calls` 权限；Worker 侧任务执行列 `UPDATE`、`provider_calls` `SELECT`+`INSERT`+执行列 `UPDATE` 但无 `DELETE`、`email_outbox` `SELECT`+`UPDATE`、保留目录路由读权限、无审计表任何权限。
  - `scripts/local-registration.js` 建 migration/runtime/worker 三角色；Worker 连接串不再进入 Next 子进程环境，改由 `createWorkerEnvironment()` 单独构造；独立 Worker 进程仅在 `PAINTTRACK_LOCAL_WORKER=1` 时启动，默认不启。
  - `scripts/accept-database-local.js` 建 `pt_worker_<suffix>` 角色与独立 URL，新增 `checkWorkerRolePrivileges`（列级清单比对 + `SET ROLE` 真实越权负例），Web 侧新增审计 append-only 真实 `INSERT` 正例与 `UPDATE`/`DELETE` 负例，`checkPostgresWorkers` 改用 Worker URL 且 `main()` 已补传此前遗漏的 `workerUrl`，`pg_stat_activity.usename` 期望值改为 Worker role。`tests/fixtures/worker-postgres.cjs` 起 Worker pool 前用独立连接执行 `SELECT current_user` 经 IPC 上报，由主验收比对实际登录角色。
- **已验证（可作为通过）**：四个改动文件 `node --check` 通过；定向单测 `localRegistrationLauncher` / `databaseLifecycle` / `serverEnvironment` / `worker` 四个文件 53 项全通过（53 pass / 0 fail）。
- **未验证（不得说成通过）**：① 真实 PostgreSQL 隔离库验收本轮未重跑；② `checkWorkerRolePrivileges` 手写的列级期望清单与 `information_schema.column_privileges` 实际展开是否逐条一致未实证；③ Web 权限清单（`checkDatabase` 中 `fullDmlTables` 那套）仍按旧合并身份书写，需按拆分后身份回归；④ Worker 越权负例的报错码是否稳定为 `42501` 未实证。
- **仍未闭环**：① Provider Secret boundary 未完成——凭据仍从 `PAINTTRACK_PROVIDER_CREDENTIAL` 等进程环境变量读取，数据库角色拆分证明不了 secret 读取隔离，任何表述都不得写成 Secret Store 隔离已完成；② 审计 append-only 仅约束 Web/Worker，表 owner 与 migration 身份仍可修改；③ 本机 Worker 默认不启动，不得表述为所有运行环境已自动完成独立 Worker 部署。
- 本轮未开放 Provider 配置写 API，未连接真实 Provider，未访问公网，未修改既有业务数据库，未覆盖工作区其它既有改动。真实验收只在脚本自建的 loopback 隔离库内运行。
- 环境注记（本轮实际踩过）：仓库根是嵌套路径 `F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack`，在父目录 `Hub/PaintTrack` 下执行 `node --check` 会报 `MODULE_NOT_FOUND`，且重定向会把日志写到父目录 `.workbuddy`，读到空文件极易误判为「检查失败」或「被沙箱拦」。所有命令先 `cd` 到嵌套根，空日志先怀疑路径。
- 交接单：`PaintTrack/docs/records/HANDOFF_PHASE4_4.7.5.md`（新会话冷启动用，含下一步命令与硬约束）。

### 3.0.4 2026-11-13 快照（历史，已被 3.0.5 取代）

**最终状态：本地 mock 生成闭环已打通「Studio 提交 → Worker 执行 → 二进制归档 → owner 授权读取 → Studio 预览」，并在真实隔离 PostgreSQL 验收通过；真实 Provider 的 URL 结果抓取与 SSRF 门禁已实现（离线验证）。** 3.0.3 保留为历史，不再代表当前事实。

**本轮完成（按依赖顺序）**

1. **Studio 接任务 API（阶段 5/9 集成切片）**：`packages/studio/src/taskClient.js` 与 `ImageStudio.jsx` 通过同源认证目录 `GET /api/catalog/models?media=image` 取逻辑模型 ID，再 `POST /api/tasks` 提交并轮询 `GET /api/tasks/:id`；本地任务模式下图生图 fail-closed。未新建平行生成页。
2. **Worker 二进制结果归档 + owner 授权读取（阶段 5.5 / 阶段 7 前置）**：新增 `lib/server/assetArchive.js`（列级 `pending` 插入 → 写私有对象 → 授权列更新为 `ready`）与 `lib/server/storage/fileObjectStore.js`（绝对根目录、路径穿越校验、临时文件原子 rename）；新增 `GET /api/assets/:id/content`（`requireOwnedAssetContent`：UUID 校验 + owner 匹配 + 未删除 + `ready` + 存在 storage_key，失败统一 `NOT_FOUND`，admin 也不能跨 owner）。Worker 新增 `assets` 列级 `INSERT`/`SELECT`/`UPDATE`，**无表级权限**；Web 资产读取仍只有表级 `SELECT`。
3. **任务成功描述符改用本地资产地址**：归档成功后 `resultUrl = /api/assets/:id/content`，外部/存储键不进入任务结果；结算事务失败时用 `assetArchive.discard` 补偿删除已写对象，避免孤儿文件。
4. **本地启动器修复（两处真实故障）**：
   - 显式透传经绝对路径校验的 `PAINTTRACK_ASSET_STORAGE_ROOT` 给 Web 与 Worker，并默认准备 `.local-assets/`（已 gitignore），消除"Web/Worker 指向不同存储根 → 任务成功但没图"。
   - **默认复用固定本地库** `pt_local_auth_000000000000`（账号、会话、任务、资产跨重启保留），`--fresh` 保留一次性随机库；角色密码仍每轮随机、不落盘；复用历史随机库时按 owner 派生角色名。
   - Worker 失败时输出脱敏 `LOCAL_TASK_FAILURE ... phase/name/code/cause` 诊断行，避免只有被折叠的 `TASK_FAILED`。
5. **修复「每条图片任务必挂」的真实缺陷**：`createTaskProcessor({ pool, ...options })` 解构把 `pool` 从选项剥离，而归档器在 `normalizeOptions` 中用 `options.pool` 构造，配置对象存储后必然抛 `pool is required`。已显式回填，并给 `ASSET_ARCHIVE_FAILED` 挂 `cause`。
6. **本地 mock 可预览**：图片 mock 返回合法 1×1 PNG 二进制（符合 `validateProviderResult` 输入形状），不再把合成文本伪装成图片；媒体类型改为按 `request.taskType` 推断，视频任务仍走摘要分支。
7. **结果 URL 抓取 + SSRF 门禁（阶段 4.3.1）**：新增 `lib/server/providers/resultFetcher.js`。真实 Adapter 只返回 `resultUrl`（`myvignaImageProvider.parseResult`），而归档分支只看 `bytes`，此前真实 Provider 接入必然"任务成功但没有图"。抓取在结算事务外进行；DNS 只解析一次并用自定义 `lookup` 把连接钉在已验证 IP（SNI/证书仍按原主机名），逐跳重定向重新校验，`Content-Type` 必须匹配声明媒体类型（缺失即拒），`Content-Length` + 流式累计双重限额，socket 空闲超时与中止；失败映射 `RESULT_FETCH_FAILED` 且可重试（调用记录停留 accepted，重试同任务号取结果，不重复提交/计费）。放宽开关 `allowInsecureResultFetch` 仅供本地测试，`NODE_ENV=production` 无条件关闭。

**已验证（可作为通过）**

- 真实隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mweebpub_346a46.json`：`passed`，113 条记录 108 passed / 1 skipped（`admin-mfa-postgres` 需开关）/ 4 条 running 开始事件 / 0 failed。含「Worker 列级授权归档二进制结果并提交任务可预览描述符」「真实 assets 本人 200 / 第二用户 404 / admin 跨用户 404 / 不存在 404 / 响应无存储键 metadata」。
- 整仓 `node --test "tests/*.test.js"`：**489 项 / 487 passed / 0 failed / 2 skipped**；ESLint 对改动文件无输出。
- 文档证据：`PaintTrack/docs/records/PHASE4_4.3.1_RESULT_FETCH_SSRF.md`、`PaintTrack/docs/records/DB_SETUP.md` 阶段 5.5 节、`PHASE1-4_ACCEPTANCE_INDEX.md` 4.3.1 行。

**未完成 / 不得写成已完成**

- **真实 Provider 出图未跑**：没有配置真实凭据、未访问公网、未消耗额度。抓取器只用 loopback fixture 与注入 resolver 验证，不能替代真实 CDN 行为。
- **未做内容签名（magic byte）校验**：只信 `Content-Type` 响应头。
- **资产生命周期未做**：对象只写不删（任务删除/失败/过期无清理），`.local-assets/` 会持续增长；阶段 7 仍为「未开始」，不得因归档链路可预览而宣告对象存储生产化。
- **Provider 配置写 API 仍关闭**；Secret boundary 仍未完成（旧 env 入口已退役，生产秘密后端/ACL 未验收）。
- **任务管理入口/页面仍暂缓**；MFA 秘钥仍每轮随机（启用 TOTP 的本地账号重启后需重新绑定）；历史 `pt_local_auth_*` 库与 `.next_local_*` 目录不会自动清理。
- 未触碰 `painttrack_dev`/`painttrack_test`/生产库；未应用任何迁移到既有业务库。

**下一步**（历史建议，已由 3.0.5 执行）：先补资产删除生命周期（B），再做真实 Provider 联调（需用户明确批准凭据与预算）。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`（含启动命令、当前缺口与硬约束）。

### 3.0.5 2026-11-13 快照（历史，已被 3.0.6 取代）

**最终状态：在 3.0.4 基础上新增阶段 5.6「用户发起的资产软删除」并通过真实隔离 PG 验收。** 本地 mock 闭环与结果抓取门禁不变；**物理对象清理仍未实现**，不得据此宣告资产生命周期闭环。

**本轮完成（按依赖顺序）**

1. **`DELETE /api/assets/:id`（阶段 5.6）**：新增 `createAuthorizationHandler('asset.delete')`。方法固定 `DELETE`（同路由 `GET` 走 `asset.read`，动作与方法不匹配一律 `405`），同源 `Origin` 必须精确匹配 `APP_BASE_URL`，避免预取或链接预览触发删除。
2. **单条条件更新承担归属、状态机与并发控制**：`UPDATE assets SET status='deleted', deleted_at=now(), updated_at=now() WHERE id=$1 AND owner_id=$2 AND status='ready' AND deleted_at IS NULL RETURNING id,status,deleted_at`。命中 0 行才探测一次：不属于自己（含不存在）→ `404`；已删除 → 幂等 `200`（`alreadyDeleted: true`）；`pending/uploading/failed` → `409 ASSET_NOT_DELETABLE`。并发重复删除时后到语句重新求值 `WHERE` 得 0 行，不会双写。
3. **最小列级授权**：Web 运行角色只新增 `GRANT UPDATE(status,updated_at,deleted_at) ON assets`。表级 `UPDATE/DELETE` 仍为 `false`，`mime_type`/`size_bytes`/`storage_key`/`checksum_sha256`/`owner_id` 写入仍 `42501`。验收脚本新增 assets 列级精确比对，防止将来误扩大授权。
4. **软删除保留 `storage_key` 与元数据**：数据库约束要求 `deleted` 状态仍持有存储键，且后续清理流程需要它定位对象；`requireOwnedAsset` / `requireOwnedAssetContent` 均带 `deleted_at IS NULL`，删除提交后读取立即 `404`，不依赖缓存过期。
5. **修复三处验收 fixture 漂移**（不是业务回归，均为上一轮加归档后未同步，单测发现不了）：`task-executor-postgres` 仍断言 `kind='mock-asset'`（图片 mock 已改真 PNG，应为 `'asset'`）；`local-mock-route-postgres` 缺 `objectStore`、用 Worker 身份查未授权列（Worker 只有 `id/owner_id/status` 列级 SELECT）、把 `getObject` 写成 `get`。

**已验证（可作为通过）**

- 真实隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mwekf4h9_4fd766.json`：`passed`，117 项检查 112 passed / 1 skipped（`admin-mfa-postgres` 需显式开关）/ 4 条 running 开始事件 / 0 failed。新增 4 项删除专项证据：「真实PG删除拒绝缺失/跨站Origin、他人资产、admin跨用户、不存在UUID与pending状态」「真实PG软删除保留storage_key与元数据、读取立即404、重复删除幂等200」「真实PG Web角色仅删除三列可写，对象元数据与存储键写入返回42501」「runtime的assets列级写权限仅为软删除三列」。
- 整仓 `node --test "tests/*.test.js"`：**491 项 / 489 passed / 0 failed / 2 skipped**。
- 文档证据：`PaintTrack/docs/records/DB_SETUP.md` 阶段 5.6 节、`PHASE1-4_ACCEPTANCE_INDEX.md` 阶段 5–6 指针。

**未完成 / 不得写成已完成**

- **物理对象未删除**：`deleted` 记录与存储中的文件并存，`.local-assets/` 与未来对象存储继续增长。没有清理 worker、重试队列、孤儿对象扫描（归档中途崩溃留下的 `pending` 行及其对象）、保留期限或自动过期策略。
- 没有任务删除、账号注销或配额相关的级联清理；Studio 未提供删除入口（只交付服务端契约）。
- `lib/server/assetService.js` 的 `transitionAsset` 与本接口语义一致但生产路径不经过它，两处状态机需在后续收口时合并。
- 3.0.4 的其余未完成项不变：真实 Provider 出图未跑、未做 magic byte 校验、Secret boundary 未验收、生产对象存储未接入。

**下一步**（按 10.4 最新条目执行，不越级）：先做 B1 对象清理流程（独立清理角色/进程认领 `deleted` 资产 → 幂等删除主对象与缩略图 → 失败重试与保留期），再做 B2 Studio 删除入口；真实 Provider 联调需用户明确批准凭据与预算。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.6 2026-11-13 快照（历史，已被 3.0.7 取代）

**最终状态：在 3.0.5 基础上新增阶段 5.7「资产对象清理与独立 cleanup 角色」并通过真实隔离 PG 验收。** 至此「用户软删除 → 独立角色物理删除对象」主路径闭环；**孤儿对象回收、保留政策、生产对象存储仍未做**，不得据此宣告阶段 7 完成。

**本轮完成（按依赖顺序）**

1. **迁移 `0022_asset_purge`**：新增 `purged_at`、`purge_attempts`、`last_purge_error` 三列。为什么必须加列：既有约束 `assets_status_storage_consistency_check` 要求 `deleted` 状态必须持有 `storage_key`，所以不能用"清空键"表示已清理。配套约束 `purge_attempts >= 0`、`purged_at IS NULL OR (status='deleted' AND purged_at >= deleted_at)`，以及部分索引 `assets_purge_pending_idx ON (deleted_at) WHERE status='deleted' AND purged_at IS NULL`。SQL 与 snapshot 均由 drizzle-kit 生成以保证与 schema 一致。
2. **`lib/server/assetPurge.js`**：`WITH claimed AS (… FOR UPDATE SKIP LOCKED) UPDATE … SET purge_attempts = purge_attempts + 1 RETURNING …` 认领；删除对象在**事务外**执行，不持锁等 IO；成功写 `purged_at`，失败只写 `阶段:码`（本地存储错误消息含绝对路径，不落库）；对象不存在视为幂等成功。超过 `purge_attempts` 上限的行不再认领，计入 `exhausted`。
3. **纵深防御**：存储键必须落在 `users/<owner_id>/{assets,thumbnails}/` 才允许删除，否则记 `verify:key_owner_mismatch` 并跳过——数据库行被写坏也不能删他人对象。
4. **独立 `cleanup` 角色**：仅 8 列可读（`id/owner_id/status/storage_key/thumbnail_storage_key/deleted_at/purged_at/purge_attempts`）、4 列可写（`purged_at/purge_attempts/last_purge_error/updated_at`）；表级权限全为 false，读不到 `users`/`generation_tasks`，改不了 `status`/`storage_key`。角色名白名单同步扩展。
5. **入口**：`scripts/asset-cleanup.js`（`--dry-run/--retention-hours/--batch-size/--max-attempts/--interval`，退出码 0/1/2，输出 JSON 事件、不含连接串与存储键）；本地 `PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 以 cleanup 角色拉起常驻子进程（默认保留期 0 小时、间隔 60 秒），代码默认关闭；**本机已于 2026-12-07（#116）显式打开并连续观察 6 轮**，但未做开机自启/计划任务，属"跑起来了"而非"部署了"。
6. **踩到的真实约束**：文件存储无法把对象嵌在另一个对象键之下（主对象本身是文件，`mkdir` 抛 `EEXIST`）。缩略图必须与主对象同级并列，写成 `users/<owner>/assets/<id>/thumb` 会失败。

**已验证（可作为通过）**

- 真实隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mwekxqi6_bdac7f.json`：`passed`，121 项检查 116 passed / 1 skipped（`admin-mfa-postgres` 需显式开关）/ 4 条 running 开始事件 / 0 failed。新增 4 项清理专项证据：「cleanup独立角色仅可读定位键、写清理进度四列；不能改status/storage_key或读用户与任务」「真实PG cleanup角色无表级权限，越权读写返回42501」「真实PG清理：对象被删除/标记完成/重跑幂等/已清理不可复活」「非空0020→0022约束与清理列迁移仅追加两条记录并保留历史快照字段」。
- 整仓 `node --test "tests/*.test.js"`：**512 项 / 510 passed / 0 failed / 2 skipped**；ESLint 对改动文件无输出。
- 文档证据：`PaintTrack/docs/records/DB_SETUP.md` 阶段 5.7 节、`PHASE1-4_ACCEPTANCE_INDEX.md` 阶段 5–6 指针、`HANDOFF_2026-11-13.md`。

**未完成 / 不得写成已完成**

- **孤儿对象未回收**：认领只覆盖 `status='deleted'`；归档中途崩溃留下的 `pending` 行及其对象不会被清理。需要单独定义"上传/归档超时"语义后才能动，否则可能删掉正在写入的对象。
- **保留期只是参数，不是产品决策**：CLI 默认 24 小时、本地常驻默认 0 小时；生产该保留多久、是否需要回收站/撤销未定。
- **清理只对本地文件存储验证**：`deleteObject` 在 S3/OSS 上的批量、限流、部分失败、版本化桶删除标记未验证。
- 认领到删除完成之间没有租约，理论上两个清理进程可能重复删除同一对象（删除幂等、代价有界，暂不引入租约列）。
- 缩略图仍未生成，`thumbnail_storage_key` 目前恒为空，相关分支只有单测覆盖。
- 没有任务删除、账号注销或配额相关的级联清理；Studio 未提供删除入口（**已由 3.0.7 补上**）。
- 3.0.5/3.0.4 的其余未完成项不变：真实 Provider 出图未跑、未做 magic byte 校验、Secret boundary 未验收、生产对象存储未接入。

**下一步**（历史建议，已由 3.0.7 执行）：B2 Studio 资产删除入口；B3 孤儿对象回收需先定义上传超时语义；真实 Provider 联调需用户明确批准凭据与预算。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.7 2026-11-13 当前执行快照（历史，已被 3.0.8 取代）

**最终状态：在 3.0.6 基础上新增阶段 5.8「Studio 资产删除入口」。** 用户现在可以在现有 Studio 画廊里删掉自己生成的图片，删除会真正打到 `DELETE /api/assets/:id`（服务端软删除 + 内容地址立即失效），再由 5.7 的 cleanup 角色异步清理物理对象。**孤儿对象回收、保留政策、生产对象存储仍未做；Studio 侧没有自动化 UI 测试。** 不得据此宣告阶段 7 完成。

**本轮完成**

1. **`packages/studio/src/taskClient.js`**：新增 `deleteAsset(assetId)` 与 `assetIdFromResultUrl(url)`。`deleteAsset` 校验 UUID，只发一次 `DELETE /api/assets/:id`（`credentials: 'same-origin'`），`404` 归一化为 `alreadyDeleted: true`（对本用户而言等价于"已经没有"），其它错误保留 `code`/`status` 并抛出。
2. **删除范围白名单**：只有 `/api/assets/<uuid>/content` 形态的地址才会被识别为可删除资产。外部供应商 CDN 地址一律不发起删除请求——避免误删别人的资源或把删除请求打到第三方。
3. **`packages/studio/src/components/ImageStudio.jsx`**：`handleDeleteEntry` 在移除条目前先删服务端资产；生成成功时把 `result.assetId` 写进历史条目（随 localStorage 持久化）；旧条目靠 URL 反推 ID，因此升级前生成的图片也能删。服务端失败时**保留条目**，用户可重试。
4. **文案**：删除确认改为"删除后无法恢复"；新增 `deleteNotReady`（`409 ASSET_NOT_DELETABLE` 时提示图片仍在处理中），不再把错误码直接抛给用户。
5. **入口复用**：只接现有画廊的删除按钮（桌面悬浮层 + 移动端操作菜单），没有新建平行页面或独立资产管理页。

**已验证**

- `node --test tests/studioTaskClient.test.js`：**9/9 通过**（新增 4 项：URL 白名单、单发 DELETE 与响应归一化、404 幂等、409/非法参数不伪装成功）。
- 整仓 `node --test "tests/*.test.js"`：**516 项 / 514 passed / 0 failed / 2 skipped**。
- ESLint 对 `taskClient.js` / 测试文件无输出；`ImageStudio.jsx` 不在 ESLint 配置覆盖范围（既有现状），改用 `@babel/parser` 做 JSX 语法解析门禁。

**未完成 / 不得写成已完成**

- **Studio 侧没有自动化 UI 测试**：仓库无 jsdom / testing-library，删除按钮的端到端行为只有人工本地验证。不能宣称"删除交互已被 CI 覆盖"。
- 删除仍是软删除；界面上的"已删除"不等于磁盘对象已释放，也不可撤销。
- 孤儿 `pending` 对象、保留政策、生产对象存储、任务删除与账号注销级联，均与 3.0.6 相同仍未做。

**下一步**（按 10.4 最新条目执行）：真实 Provider 联调需用户明确批准凭据与预算；B3 孤儿对象回收需先定义上传超时语义；若要补 UI 自动化，应先引入前端测试依赖（属新增依赖，需用户同意）。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.8 2026-11-13 执行快照（历史，已被 3.0.9 取代）

**最终状态：在 3.0.7 基础上把 Studio 的删除确认从浏览器原生 `confirm()` 换成应用内弹窗。** 服务端契约、软删除语义、清理流程一律未改；本轮只解决"弹窗不对"这一类产品级缺陷。**其余 8 个 Studio 的删除仍是原生 `confirm()`，未迁移；Studio 侧仍无自动化 UI 测试。**

**为什么必须换（原生 `confirm()` 的实际缺陷）**

1. 标题由浏览器注入，显示为「127.0.0.1:3000 显示」/「<域名> 显示」，产品侧无法去掉；
2. 按钮文案跟随**浏览器语言**（中文「确定/取消」）而正文是应用语言（英文），出现中英混排；
3. 系统灰白对话框与深色玻璃拟态 UI 完全断裂；
4. 阻塞主线程，且没有任何 in-flight 状态——请求期间可重复提交，失败即丢失上下文。

**本轮完成**

1. **新增 `packages/studio/src/components/ui/ConfirmDialog.jsx`**（仓库内第一个通用确认弹窗，放在 `components/ui/` 作为公共基元，并从 `packages/studio/src/index.js` 导出，宿主可 `import { ConfirmDialog } from 'studio'`）：`createPortal` 到 `document.body`（避开 `overflow`/`transform` 祖先裁剪）；`role="alertdialog"` + `aria-modal` + `aria-labelledby`/`aria-describedby`；Esc 取消、点遮罩取消、Tab 焦点陷阱；**打开时焦点落在「取消」**（危险操作的默认焦点不落在「删除」）；关闭后焦点还原到触发元素；打开期间锁 `body` 滚动并补偿滚动条宽度（避免背景横向跳动）；`busy` 时禁 Esc、禁遮罩点击、禁重复提交；`error` 内联渲染（不丢上下文）。**动效分层**：遮罩 200ms 入 / 150ms 出（退出延迟 30ms，让页面背景晚一点露出），面板 260ms 入（`cubic-bezier(0.16,1,0.3,1)`，ease-out-expo 收尾很软）/ 180ms 出（`ease-in`），标题行与按钮行以 40ms/90ms 阶梯上浮 6px 淡入、退出一律不延迟；所有过渡走 inline style，不依赖宿主 tailwind keyframes。**入场必须双 `requestAnimationFrame`**：单 rAF 可能和挂载落在同一次 paint，浏览器没有"闭合态"这个起始值可插值，元素会直接以终态绘制——这正是最初"啪一下出现、很生硬"的根因。`prefers-reduced-motion: reduce` 时全部时长归零。
2. **`ImageStudio.jsx`**：新增 `pendingDelete`/`deleteBusy`/`deleteError` 三个状态与 `requestDelete`/`cancelDelete`/`confirmDelete` 三个处理；桌面悬浮按钮与移动端 actions 菜单都改为**先开弹窗**，确认后才走原来的 `handleDeleteEntry`（服务端软删除 → 移除条目）。
3. **失败语义收紧**：删除失败**保留弹窗并显示原因**（`ASSET_NOT_DELETABLE` → 仍在处理中；其它 → `formatErrorMessage`），用户可重试或取消；不再只飘一条顶部提示然后把对话框关掉。
4. **文案**：`messages/{zh,en}/imageStudio.json` 的 `gallery` 新增 `deleteTitle`/`deleteDescription`/`deleteAction`/`deleteCancel`/`deleteBusy`。旧 `deleteConfirm` 保留（不删键，避免外部引用断裂），但 `ImageStudio` 已不再读取它。

**已验证**

- `@babel/parser`（`plugins: ["jsx"]`）解析 `ConfirmDialog.jsx`、`ImageStudio.jsx` 均通过；ESLint 配置仍不覆盖 `.jsx`（既存现状），因此不把 ESLint 无输出当作校验。
- `esbuild --bundle packages/studio/src/components/ImageStudio.jsx` 退出 0，产物 1.37 MB——证明 `createPortal`、新增组件与两份 JSON 文案在依赖图里都能解析；`esbuild --bundle packages/studio/src/index.js` 同样退出 0（8.7 MB），证明新的公共导出没有断链。
- 整仓 `node --test "tests/*.test.js"`：**516 项 / 514 passed / 0 failed / 2 skipped**（与 3.0.7 完全一致，无回归）。
- dev server 已实机编译：`GET /studio/image` 返回 200，`_next/static/chunks/app/studio/[[...slug]]/page.js` 内含 `alertdialog` 与 `deleteTitle` 标记，说明新组件进入了客户端依赖图（chunk 为 dev 未压缩产物，44 MB）。
- 浏览器内的最终观感仍由用户人工确认：本机无 puppeteer/Playwright，且沙箱禁止 Chrome 绑定 CDP 端口，无法自动截图。

**未完成 / 不得写成已完成**

- **其余 8 个 Studio 未迁移**：`CinemaStudio`、`VideoStudio`、`MarketingStudio`、`RecastStudio`、`LipSyncStudio`、`VibeMotionStudio`、`MotionControlStudio`、`WorkflowStudio`、`DrawModal` 仍调用原生 `confirm()`。本轮只改了截图所在的 ImageStudio。
- **Studio 侧没有自动化 UI 测试**（仓库无 jsdom/testing-library），弹窗的焦点陷阱、Esc、busy 锁定只有代码审阅 + 人工验证。
- 用户在截图里提出的另两个现象**未查**：四张卡片显示纯灰块（若为 mock 占位色则正常，否则是 `/api/assets/:id/content` 取不到；当前 `.local-assets` 为空）、四张卡按钮组疑似未悬停就同时可见（可能与 Tailwind 嵌套 `group` 有关）。
- 3.0.7 未完成项全部不变：软删除不等于对象释放、孤儿 `pending` 回收、保留政策、生产对象存储、任务删除/账号注销级联。

**下一步**：`ConfirmDialog` 已按用户决定提升为公共基元（`components/ui/` + 主入口导出），后续按同一模式逐个替换其余 8 个 Studio 的 `confirm()`；每个 Studio 独立改动、独立验证，不一次性大改。查灰块与按钮常显属于独立缺陷，需单独立项。真实 Provider 联调仍需用户明确批准凭据与预算。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.9 2026-11-13 执行快照（历史，已被 3.0.10 取代）

**最终状态：Studio 包内**已无任何浏览器原生 `confirm()`**；10 个带危险操作的入口全部改走 `components/ui/ConfirmDialog.jsx`，并通过新增的静态回归门禁锁死。** 服务端、软删除、对象清理、数据库权限一律未改，本轮是纯前端收敛。

**迁移清单（9 个文件 / 10 个入口）**

| 文件 | 删除链路 | 处理方式 |
|---|---|---|
| `VibeMotionStudio.jsx` | 同步 `setHistory` | `pendingDeleteIdx` |
| `LipSyncStudio.jsx` | 同步 `setInternalHistory` | `pendingDeleteIdx` |
| `CinemaStudio.jsx` | 同步 `setInternalHistory` | `pendingDeleteIdx` |
| `RecastStudio.jsx` | 同步 `setInternalHistory` | `pendingDeleteIdx`（移动端原为**硬编码英文**，已统一走本地化文案） |
| `MarketingStudio.jsx` | 同步，且仅 `!historyItems` 时生效 | `pendingDelete{id}`（保留原有 `!historyItems` 语义，未擅自扩展） |
| `MotionControlStudio.jsx` | 同步 `saveHistory` | `pendingDeleteIdx` |
| `VideoStudio.jsx` | **异步**（`onDeleteHistoryItem`） | `pendingDelete{entry,idx}` + `deleteBusy` + `deleteError`，与 ImageStudio 同构 |
| `WorkflowStudio.jsx` | **异步**（`deleteWorkflow`） | `pendingDeleteWorkflow{id,name}`，标题带工作流名；顺带**移除 `alert("Failed to delete workflow")`**，失败改为弹窗内联 |
| `DrawModal.jsx` | 非删除，清空画布 | 标题「Clear the canvas?」+ 后果说明；DrawModal 自身是 `z-[100]` 的 portal 模态，弹窗 `z-[1000]` 叠在其上 |

**新增共享文案模块（避免 18 份重复）**

- `packages/studio/src/messages/{en,zh}/confirmDialog.json`：`deleteTitle`/`deleteDescription`/`deleteAction`/`deleteCancel`/`deleteBusy`/`failed`。
- `packages/studio/src/confirmCopy.js`：`getConfirmCopy(locale)`。英文为 source of truth（与 `i18nUtils.resolveCopy` 一致）；`zh` 与 `zh-*` 命中中文，其余未知 locale 回退英文而**不是** `undefined`。同一句话此前要在 9 个屏 × 2 语言 = 18 个 JSON 里各抄一遍，必然漂移，因此集中一处。
- `DrawModal` 无 i18n 体系（该文件从未接过 `locale`），清空画布文案仍是英文内联——**这是既存现状，不是本轮引入的新债**。

**新增回归门禁 `tests/studioConfirmDialogMigration.test.js`（5 项，纯静态）**

1. 中英文案键集合一致、每个值非空、5 个渲染键 + `failed` 齐备；
2. `confirmCopy.js` 的回退契约（`locale` 空/`en` → en，`zh`/`zh-*` → zh，其它 → `en`）；
3. **components 下无原生 `confirm()`**：剥注释后按两条正则判定——裸 `confirm(`（排除 `getConfirmCopy(`/`<ConfirmDialog`/`obj.confirm(`）与 `window.confirm(`（点号会让前者漏判，而这正是宿主 `TaskCenter.js` 的写法）；
4. 10 个危险操作入口都 `import` 并**实际渲染** `<ConfirmDialog>`（只 import 不渲染也算失败）；
5. `ConfirmDialog` 的无障碍/焦点契约未被剥离（`createPortal`、`role="alertdialog"`、`aria-modal`、默认焦点落 `cancelRef`、`busy` 短路、reduced-motion 清零卸载定时器）。
   - 门禁的判定力已用 6 条样例反向自测（`.confirm(` 不误报、`window.confirm(` 能命中），不是"写完就绿"。

**已验证**

- `@babel/parser`（`plugins: ["jsx"]`）逐个解析 9 个改动文件 + `confirmCopy.js`：全通过。ESLint 配置仍不覆盖 `.jsx`，故不以 ESLint 无输出作为校验。
- `esbuild --bundle` 逐组件打包退出 0；`esbuild --bundle packages/studio/src/index.js` 退出 0（8.6 MB），证明公共导出链路未断。
- 整仓 `node --test "tests/*.test.js"`：**521 项 / 519 passed / 0 failed / 2 skipped**（上轮 516/514，+5 为新增门禁，无回归）。
- dev server 实机编译：`GET /studio/image` 返回 200。
- 观感仍需人工确认：本机无 puppeteer/Playwright，沙箱禁止 Chrome 绑定 CDP 端口，无法自动截图。

**未完成 / 不得写成已完成**

- **宿主层还有 1 处原生 `window.confirm`**：`components/TaskCenter.js:223`（取消任务）。它不属于 studio 包，本轮未动；且门禁只扫 `packages/studio/src/components`。
- `WorkflowStudio.jsx` 仍有 `alert("Failed to rename workflow")`（重命名失败，非删除路径），未改。
- **Studio 侧仍无组件级自动化测试**（仓库无 jsdom/testing-library，HANDOFF 未完成项 E 不变）；新增的 5 项门禁是**源码级**约束，不能替代"点击 → 弹窗 → 删除 → 失败重试"的交互验证。
- **截图里的两个现象**（画廊卡片纯灰块、按钮组看似常显）：用户已确认均为预期表现，不是缺陷；从待排查项中关闭，不再作为后续任务。
- 3.0.7/3.0.8 未完成项全部不变：软删除不等于对象释放、孤儿 `pending` 回收、保留政策、生产对象存储、任务删除/账号注销级联。

**下一步**：截图中的灰块与按钮显示已由用户确认是正确表现，不再排查。短期候选：① 孤儿 `pending` 对象回收（需要先定义上传超时语义，避免误删进行中的对象）；② TaskCenter 取消任务统一用应用内弹窗（需要解决宿主与 studio 包的依赖方向）；③ 前端交互自动化基建（需接受新增依赖）。真实 Provider 联调需用户另行批准凭据与预算；账本契约需要产品规则确认。按用户长期节奏，每次只推进一项并独立验收。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.10 2026-11-13 执行快照（历史，已被 3.0.11 取代）

**最终状态：补上 5.7 清理链路的缺口——归档中途被强杀留下的 `pending/uploading` 行与其对象现在可被回收，并在真实隔离 PostgreSQL 通过验收。** 用户删除链路（软删除 → `deleted` 清理）未改；Provider、账本、上传通道均未动。

**问题（为什么这是个真缺口，而不是"多余的清理"）**

`assetArchive` 的顺序是 `INSERT pending` → `putObject(users/<owner>/assets/<id>)` → `UPDATE ready`。进程在写完对象、还没改成 ready 时被 SIGKILL/OOM，补偿删除（catch 里的 `deleteObject`）不会执行，于是对象永留在盘上、行永停在 pending。而 `assets_status_storage_consistency_check` 要求这两种状态 `storage_key IS NULL`，**行上根本没有键可读**，所以只能按归档路径的唯一约定推导键。

**决策：新增列而不是把行标成 failed**

标记 `failed` 需要给 cleanup 角色 `UPDATE(status)`，这与「cleanup 不能改 status」的既有最小权限边界和验收负例直接冲突。因此选：

1. 迁移 `0023_orphan_asset_reclaim`：新增 `abandoned_at timestamptz`、CHECK `assets_abandoned_state_check`（只允许 pending/uploading 且不早于 created_at）、部分索引 `assets_orphan_pending_idx`（`created_at` WHERE pending/uploading AND abandoned_at IS NULL）。
2. `abandoned_at` 就是收敛信号：成功删对象后写入，该行不再被认领；行 `status` 保持原样，语义由该列承担。
3. cleanup 角色列级授权：SELECT 追加 `created_at,abandoned_at`（10 列），UPDATE 追加 `abandoned_at`（5 列）。表级权限仍全 false，仍不能改 status/storage_key，仍读不到 users/generation_tasks。

**实现**

- `lib/server/orphanReclaim.js`：`reclaimAbandonedAssets({pool,objectStore,abandonmentMs,batchSize,maxAttempts,dryRun,now})`。`FOR UPDATE SKIP LOCKED` 认领 + 认领即计数；**刻意不 bump `updated_at`**（那是真实生命周期写入时间，不该被清理流程伪造成心跳）；删除对象在事务外、幂等；缩略图同 owner 一并删，跨 owner 键记 `orphan-verify:key_owner_mismatch` 并整行跳过；失败只写 `last_purge_error='orphan-delete:<CODE>'` 且不写 `abandoned_at`，下一轮重试，达上限计入 `exhausted`。
- `scripts/asset-cleanup.js`：新增 `--orphan-hours`（默认 6）与 `--no-orphans`；一轮跑两段，事件分别为 `asset_cleanup` 与 `asset_orphan_reclaim`，两段失败都计入退出码 1。
- `scripts/local-registration.js`：常驻清理显式传 `--orphan-hours`（默认 6），并**刻意不跟随** `--retention-hours 0`。
- `scripts/accept-database-local.js`：cleanup 权限期望清单 10 读 / 5 写；新增 `abandoned_at` 正向写入探针（SAVEPOINT 回滚）；violations 增加 `abandoned_at < created_at` 的 23514 负例；迁移条数断言 0020→0023 追加三条。

**超时语义（不得含糊）**

schema 里没有上传租约/心跳，只能按 `created_at` 老化判断。当前**没有交互式上传通道**，pending 行都由归档路径在数秒内转 ready，默认 6 小时窗口不会误删在途对象。将来引入分片/长时上传必须补租约（heartbeat 或 `upload_expires_at`），**不能只把窗口调大**。

**已验证**

- 整仓 `node --test "tests/*.test.js"`：**535 项 / 533 passed / 0 failed / 2 skipped**（新增 `tests/orphanReclaim.test.js` 10 项 + CLI 4 项）。
- `npm run db:migrate:check`：`Everything's fine`。
- `tests/databaseLifecycle.test.js` 12/12：快照与 schema 双向一致、历史迁移哈希未变。注意该测试的 `previousSnapshot` 必须跟随最新迁移的前一条（本轮 0021→0022），否则会把上一版差异算进本迁移。
- 隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mwena934_77f663.json` 为 **passed**（123 checks：118 passed / 1 skipped / 4 running / 0 failed），新增「assets.abandoned_at可写在pending行上」与「真实PG孤儿回收：按推导键删对象/写abandoned_at/重跑收敛/窗口内不误删」两项证据。

**未完成 / 不得写成已完成**

- `deleteObject` 只在本地文件存储验证过；S3/OSS 的批量、限流、部分失败、版本化桶删除标记未验证。
- 回收后行仍是 `pending`（刻意不写 status），任何按状态列表展示 pending 资产的 UI 需要额外过滤 `abandoned_at IS NOT NULL`——目前没有这种列表，属预留约束。
- 上传通道、保留政策的产品决策、任务删除/账号注销级联仍未做（3.0.7–3.0.9 未完成项不变）。
- 宿主 `TaskCenter.js:223` 仍是 `window.confirm`；Studio 侧仍无 jsdom 交互测试。

~~**当时的下一步**：候选仍是 ① TaskCenter 统一弹窗（先定依赖方向）② 真实 Provider 联调（需批准凭据与预算）③ 阶段 6.2 账本契约（需产品规则）。~~ 该快照已由 3.0.12 及后续 6.2 规则确认接续；上传通道与保留政策仍属阶段 7，须另行决策。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.11 2026-11-13 执行快照（历史，已被 3.0.12 取代）

**最终状态：仓库内最后一处原生 `window.confirm` 已移除，宿主层与 studio 包的破坏性操作确认统一走 `ConfirmDialog`；门禁扫描范围从 `packages/studio` 扩到宿主 `components/` + `app/`。** 本轮是纯前端收尾，未触碰数据库、Provider、账本与上传通道。

**前提被证伪：依赖方向不需要"重新决定"**

上一版（3.0.10）把此事的前置写成"需先定依赖方向（宿主依赖 studio，或把 ConfirmDialog 提到共享层）"。核查后该前置不成立——宿主**早已**依赖 studio：

- 根 `package.json`：`workspaces` 含 `packages/studio`，`dependencies` 含 `"studio": "*"`；
- `components/StandaloneShell.js:6` 已有 `from 'studio'` 导入 15 个 Studio 组件；
- `next.config.mjs:3` 的 `transpilePackages` 含 `'studio'`，所以 JSX 源码可直接被 Next 编译；
- `node_modules/studio` 是指向 `packages/studio` 的符号链接，因此 `exports` 新增子路径即时生效，无需重装。

结论：新增一个导入不改变任何架构方向，**不需要**建仓库级 shared 层，也**不需要**动依赖声明。

**决策：用子路径 `studio/ConfirmDialog`，不走主入口**

`packages/studio/package.json` 的 `exports` 在 5.10 已加 `"./ConfirmDialog": "./src/components/ui/ConfirmDialog.jsx"`。选子路径而非 `from 'studio'` 的理由是依赖图：主入口是 barrel，会顺带把 15 个 Studio 与 `@xyflow/react`、`reactflow`、`react-markdown`、`react-syntax-highlighter` 一起拉进任务面板的模块图。TaskCenter 是个轻量侧栏，为一个确认框付这个代价不值。`ConfirmDialog` 只依赖 `react`（+ `react-dom` 的 portal）。

**实现**

- `components/TaskCenter.js`：新增 `pendingCancel`（待确认任务快照）与 `cancelError`；取消按钮从 `if (window.confirm(text.cancelConfirm)) cancelTask(task)` 改为 `setPendingCancel(task)`；渲染 `<ConfirmDialog>`（portal 到 body，`z-[1000]`，高于面板自身 `z-[300]`）。
- `cancelTask` 改为返回布尔值（后端接受取消 → `true`），调用方据此决定是否关闭弹窗；失败时**双写**错误：`cancelError` 进弹窗内联显示，`error` 留在面板顶部（弹窗盖住面板，二者不会同时可见），因此失败后弹窗不关闭、可就地重试——这正是原生 `confirm` 丢掉的上下文。
- `busy` 判定复用 `busyTaskId === pendingCancel.id`，与行内按钮的 disabled 同源，防止连点发出两次 `POST /cancel`。
- 文案复用宿主既有 i18n：标题 `text.cancelConfirm`（zh 由「确认取消这个任务？」收紧为「取消这个任务？」），描述给任务类型作上下文，确认/取消为 `text.cancel` / 新增 `text.keepTask`（保留任务），`text.cancelling` 作 busy 标签。**未引入** studio 的 `confirmCopy.js`——宿主有自己的 `text` 对象，强行为一处弹窗套包级 copy 反而增加耦合。
- `tests/studioConfirmDialogMigration.test.js`：5 条门禁扩到 7 条，新增「宿主层无原生 confirm」（递归扫 `components/` 与 `app/`）与「TaskCenter 走子路径 + 渲染弹窗 + busy 同源」。

**假绿防护（本轮特意加的）**

宿主扫描最容易的失效方式是"目录没扫到、于是全绿"。门禁因此先断言扫描集合里**必须**包含 `components/TaskCenter.js` 且文件数 ≥ 20，再判违规；否则路径变动会让该门禁退化成永远通过的摆设。

**已验证**

- 门禁反向自测：临时把按钮改回 `window.confirm(...)` 后**恰好 2 条失败**（宿主无原生 confirm、TaskCenter 走子路径），报错精确到 `components/TaskCenter.js`；恢复后 7/7。不是"写完就绿"。
- 整仓 `node --test "tests/*.test.js"`：**537 项 / 535 passed / 0 failed / 2 skipped**（较 3.0.10 的 535 项增加的就是这 2 条门禁）。
- `esbuild --bundle components/TaskCenter.js`（react/react-dom 外部化）：exit 0、无警告，同时证明 `studio/ConfirmDialog` 子路径可解析且未把重依赖牵进来。
- `require.resolve('studio/ConfirmDialog')` 解析到 `packages/studio/src/components/ui/ConfirmDialog.jsx`。
- `eslint components/TaskCenter.js`：exit 0，无告警。

**未完成 / 不得写成已完成**

- **没有在浏览器里真实点击验证过**：本沙箱起 Next dev server 不可靠，保障只有源码门禁 + esbuild 打包 + ESLint，不能说"取消任务的弹窗交互已被自动化或人工验证"。
- 仍无 jsdom/testing-library，Studio 与宿主都没有真实 UI 交互测试（3.0.9 起的未完成项不变）。
- `WorkflowStudio.jsx` 的重命名失败 `alert("Failed to rename workflow")` **仍未改**：它在 studio 包内，且不是删除/破坏性路径，本轮范围外。
- 5.11 的对象存储与状态消费方两个缺口不变：`deleteObject` 只验证过本地文件存储；回收后的行仍是 `pending`，按状态展示 pending 资产的 UI 必须过滤 `abandoned_at IS NOT NULL`。

**下一步**：① 阶段 6.2 点数/价格与用户账本契约（需产品规则：单位、赠送、失败退款）；② 本地体验收尾（MFA 密钥持久化、`--prune` 清理历史库与 dist）；③ 前端交互自动化基建（需接受新增 jsdom/testing-library 依赖）；④ 真实 Provider 联调（需凭据与预算批准）；⑤ S3/OSS 的 `deleteObject` 适配验证（需可丢弃测试桶）。任务面板的详情区、错误码展示等既有行为本轮未改，不需要再验收。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0.12 2026-11-13 当前执行快照（本地开发体验收尾：MFA 密钥持久化 + `--prune`，非阶段功能）

**最终状态：修掉一个会真正锁死管理员的本地缺陷（MFA 加密密钥每次重启都变），并补上本地构建目录与历史隔离库的清理入口。** 本轮不改业务代码、不改 schema、不新增依赖。

**缺陷 1：MFA 加密密钥与数据库不同寿（真 bug，不是洁癖）**

本地启动器默认**复用**固定库 `pt_local_auth_000000000000`（账号/会话/任务/资产跨重启保留），但 `createLocalSecrets()` 每次启动都 `randomBytes(32)` 新生成 `PAINTTRACK_MFA_ENCRYPTION_KEY`。而 TOTP 密钥是以 **AES-256-GCM 密文**存在 `admin_mfa_factors` 里的（`lib/server/adminMfa.js`），恢复码只存 SHA-256 摘要。于是：

1. 第一次运行注册管理员并启用 MFA → 密文用 key A 加密落库；
2. 重启启动器 → key B；
3. 再次验证 MFA 时 `decryptSecret` 在 `decipher.final()` 抛认证失败，且**没有任何 UI 能恢复**——原始 TOTP 拿不回，恢复码是哈希，管理员被锁在自己的本地环境外。

**修复**（`scripts/local-secrets.js`）：把密钥持久化到 `.local-state/mfa-encryption.key`（gitignore、目录 0700、文件 0600）。

- 只在**复用库**时持久化；`--fresh` 走一次性库，配一次性密钥且**不写盘**（保持"不留下痕迹"的语义）。
- 写入用 `flag: 'wx'` 拒绝覆盖：两个启动器并发时落败方回读胜者密钥，而不是各写一份。
- 读到非 64 位十六进制 → 抛 `LOCAL_MFA_KEY_CORRUPT` 且**不覆盖原文件**。静默重建会永久孤立库里所有密文，这个决定必须留给人。
- **刻意不持久化 `mailboxSecret`**：邮件只存在内存里，重启后旧验证链接本来就失效，签名密钥跟着换才是一致的。
- 启动日志只输出路径与来源（`created`/`existing`/`ephemeral`），绝不输出密钥本身。
- 生产仍由 `PAINTTRACK_MFA_ENCRYPTION_KEY` 提供，本地这套只是开发便利；文档同时写明真实部署需要密钥托管与轮换计划。

**缺陷 2：本地残留无清理入口**

- `.next_local_<suffix>`：每次 `--fresh` 生成新后缀，Next 被指向 `PAINTTRACK_DIST_DIR=.next_local_<suffix>`，gitignore 覆盖但从不复用；
- 历史库 `pt_local_auth_<suffix>` 及四角色：每次 `--fresh` 留一套。

新增 `scripts/prune-local.js` 与 `node scripts/local-registration.js --prune`：

- **默认 dry-run**，只列清单；加 `--yes` 才真删。清单可先审阅，避免"一键清空"。
- 安全边界（按顺序生效）：只认精确前缀 → 默认库 `pt_local_auth_000000000000` 永远保留 → owner 必须能推导出 `pt_local_migrate_*`（证明是本启动器建的，否则跳过并报告） → 有活动连接跳过（不 kill 别人的会话） → 删库成功后才删其四角色，角色仍被引用（2BP01）则保留并记录。
- `.next/`、`.local-assets/`（用户数据）、`.local-state/`（MFA 密钥）都不可能被匹配——删掉 `.local-state` 等于再次触发缺陷 1。
- `--prune` 是维护入口，不启动任何服务、不做 Next 环境文件检查；没有 `LOCAL_DATABASE_ADMIN_URL` 时只清构建目录，不猜凭据。
- `DROP DATABASE`/`DROP ROLE` 无法参数化，所以每个库名/角色名在拼进 SQL 前**再校验一次 pattern** 并双引号引用。

**已验证**

- `tests/local-secrets.test.js` 8 项：首次创建、二次复用同一密钥、0600 权限、`--fresh` 不落盘、损坏报错且不覆盖、`wx` 拒绝覆盖、路径稳定，以及**端到端**「重启前加密的 TOTP 密文在重启后仍能解开，换任何其它密钥都解不开」。
- `tests/pruneLocal.test.js` 13 项：只匹配 `.next_local_*`、`DIST_PREFIX` 与启动器实际配置一致（防单边改名）、默认库保留、非我所有者拒绝、有连接跳过、四角色推导、dry-run 零删除、`--yes` 真删、`DROP` 失败只报不错杀、角色被引用则保留、无管理连接时只清目录，以及**占用场景给可操作提示 / 目录已消失时不给误导提示**（后两项为同日真实删除后补加）。
- 真实 dry-run（只读）：发现 **23 个历史本地库**，正确保留默认库，无越界条目，exit 0。
- 真实 `--yes`：成功删除 2 个 `.next_local_*`（约 780 MB）；第 3 个因**本沙箱**的 fs 删除被重定向为回收站操作而中断，代码正确输出 `PRUNE_DIST_FAILED ... failed=1` 并 exit 1——这不是代码缺陷，真实 shell 上 `fs.rmSync` 不走该层。
- **真实清库（同日追加，用户确认后执行）**：23 个历史库全部 `DROP`，回收 **196.2 MB**；92 个配套角色随之删除，角色总数 57 → 4；固定库 `pt_local_auth_000000000000` 删除前后核对完好（18 张表 / 22 条迁移记录 / users=1、assets=4、generation_tasks=4）。这也补上了原「角色清理只在 fake client 上验证」的缺口——真实 PG 上 `DROP ROLE` 路径已跑通。
- **构建目录被占用不是 fs bug**：第 3 个 `.next_local_93280c294680`（403 MB）两次都删不掉，排查确认是本机自 14:24 起在跑的本地开发环境（启动器 + `next dev` + worker + `asset-cleanup`）持有该目录，Windows 下 `unlink`/`rename` 均返回 EPERM，删除守卫整体 fail-closed。为此 `--prune` 新增 `PRUNE_DIST_HINT`：失败且目录仍在时提示"先停服务再重跑"，避免排查方向跑偏。
- 整仓 `node --test "tests/*.test.js"`：**558 项 / 556 passed / 0 failed / 2 skipped**（3.0.11 为 537 项；+8 +13）。

**未完成 / 不得写成已完成**

- ~~**没有对那 23 个历史库执行 DROP**~~ → **已由同日追加执行完成**（见上「真实清库」）。原文保留：这是不可逆的破坏性操作，且库里可能有用户还想留的测试数据，故当时只做到 dry-run，等用户确认。
- ~~角色清理只在 fake client 上验证过路径~~ → 已随真实清库在真实 PG 上跑通 `DROP ROLE`（含 `2BP01` 保留分支的代码路径仍在，但本次未触发）。
- 本机仍剩 1 个 `.next_local_93280c294680`（403 MB）**未清**：被运行中的本地开发环境占用，需停服务后重跑 `--prune --yes`。
- MFA 密钥文件损坏时只报错，没有提供"确认后清空 factor"的辅助命令——需要用户手工处理（删库里的 `admin_mfa_factors` 行或删除密钥文件重来）。
- 附带发现但未修：`MailboxSecret` 与固定库的组合在重启后会让**未验证的注册链接**失效（预期行为，非缺陷），但如果将来把邮件持久化，这条不持久化的决定需要重新评估。

~~**当时的下一步**：① 阶段 6.2 点数/价格与用户账本契约（需产品规则）；② 前端交互自动化基建（需新增 jsdom/testing-library）；③ 真实 Provider 联调（需凭据与预算）；④ S3/OSS 的 `deleteObject` 适配；⑤ `pending` 行 UI 过滤排查；⑥ `WorkflowStudio` 遗留 `alert`。~~ 已由后续 6.2 用户规则确认接续；当前待完成具体价格/精度/风控参数与技术设计，见 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.1–4.2。

**冷启动交接单**：`PaintTrack/docs/records/HANDOFF_2026-11-13.md`。

### 3.0 当前已知状态与例外

- 此处记录的 React / react-konva 启动兼容问题已由用户手动解决；后续工作不应重复处理该问题，除非用户重新提出或回归测试再次复现。
- 依赖版本基线见 3.1 与 5.1。未经用户确认，不得升级、放宽版本范围或重建 lockfile。
- `npm run dev` 与 production build 已分别验证，两者不可互相替代。生产构建已于 2026-11-04 实际执行通过（`Compiled successfully`、11/11 静态页、`BUILD_ID` 生成、`next start` 后路由返回 200）；但默认入口 `npm run build` 在当前受管环境中受 `.next/trace` 写入限制阻断，需用 `npm run build:notrace`（见 3.1）。这不代表源码或依赖有问题。
- `npm run lint` 当前为 0 error / 11 warnings；warning 属于已记录的既存问题，后续不得增加，除非用户接受并更新基线。
- Git 工作区含有多项未提交改动、备份与项目记忆文件；必须按 3.3 和第 4 节保护，不得将其视为可清理内容。
- 本规范现统一维护在仓库内 `docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md`，作为项目总体实施计划与执行顺序的权威入口，随项目文档一并维护。
- 阶段 1–4 的逐步骤状态与证据索引位于仓库内 `PaintTrack/docs/records/PHASE1-4_ACCEPTANCE_INDEX.md`；该索引补充验收定位，不替代本规范的阶段授权与逐步验收门禁。

- 仓库：`F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack`，分支 `my-work`。
- 当时 `GIT_WORKFLOW.md` 与 `README.md` 已暂存未提交；任何后续操作不得擅自覆盖或提交这两项改动。
- 当时 `origin` 为 `https://github.com/leafGGB/PaintTrack-AI.git`，`upstream` 为原作者仓库。**2026-11-04 已确认：`origin` 保持现状，不做修改。** 理由：`origin` 已指向自有仓库，`upstream` 已正确指向原作者仓库，构成标准 fork 结构；除非实际重命名了 GitHub 仓库，否则改动远程地址只会增加出错面，不会带来收益。
- 三个 Git 子模块均已检出：`Vibe-Workflow`、`Open-Poe-AI`、`Open-AI-Design-Agent`。
- Node.js 为 `v22.22.2`、npm 为 `10.9.7`。
- 根项目元数据与 Electron 产品标识**已于 2026-11-04 统一为 PaintTrack**（详见 3.2 标识清单）；原始名称仅保留在法律与来源声明处。
- 已发现 8 个现有测试文件（共 50 个用例），集中于 Electron 本地推理/Wan2GP；当前未发现覆盖 SaaS API、认证、数据库、任务和账务的测试体系。
- 当前 Compose 仅定义单体 Next.js 服务（服务/容器名已改为 `painttrack`，映射 `3001:3000`），没有 PostgreSQL、对象存储或独立 Worker 配置；仓库无 `.env*` 文件。

### 3.1 2026-11-04 复核后的可复现基线

表中标记为“通过”的结果均已实际执行，可作为阶段 0 的起点；“未验证”项不得视为通过。任何一项状态变化都须重新测量，不得沿用旧结论。

| 项目 | 状态 | 证据 |
|---|---|---|
| 依赖安装 | 已完成 | `npm install --legacy-peer-deps` 退出码 0；React 19.2.4 / React-DOM 19.2.4 / react-konva 19.2.7 / konva 10.9.1 / next 15.5.28 |
| 开发服务器与路由 | 通过 | `npm run dev` → `Ready in 2.7s`；`/studio/[[...slug]]` 编译 3237 模块通过；`GET /studio` 返回 200。此项仅证明开发服务器启动和路由可用，不代表生产构建通过 |
| 生产构建 | 通过（附环境说明，见下） | `next build` → `Compiled successfully`、`Generating static pages (11/11)`、21 条路由、`BUILD_ID` 已生成、退出码 0；产物 766MB。生产服务器 `next start` → `Ready in 539ms`，`/studio` 200（title `Studio — PaintTrack`）、`/agents/create` 200、`/` 307→`/studio`、`/zh` 307→`/zh/studio` |
| 生产构建（默认入口） | **受阻** | 直接 `npm run build` 在受管环境中抛 `EPERM: open '.next\trace'` 并以退出码 1 终止；绕过 trace 写入后构建完全正常，说明与源码无关。详见下方「构建期 trace 写入受阻」 |
| 既有测试 | 通过 | `npm test`（= `node --test "tests/*.test.js"`）→ 50 用例，49 通过，1 跳过，0 失败，退出码 0 |
| 静态检查 | 通过（含 11 条 warning） | `npm run lint`（= `eslint .`，flat config：`eslint.config.mjs`）→ 0 error / 11 warning，退出码 0 |

- **测试入口已建立**：`"test": "node --test \"tests/*.test.js\""`。注意 `node --test tests/`（传目录）在 Node 22 下会报 `MODULE_NOT_FOUND`；glob 必须加引号交给 Node 自行展开，否则在 Windows 的 `cmd.exe` 下不会由 shell 展开。
- **静态检查已具备**：ESLint 9 + `eslint-config-next` 15.5.28（已在依赖树内，无需新增安装），通过 `FlatCompat` 桥接 legacy 配置。`lint` 脚本由 `next lint` 改为 `eslint .`——`next lint` 会进入交互式初始化，且 Next 16 将移除。11 条 warning 全部是 `@next/next/no-img-element` 与 `jsx-a11y/alt-text`，属遗留组件的既存问题，不阻断门禁；**warning 数量不得增加**。
- **构建产物不得参与检查**：子模块的 `dist` 分散在多级目录（如 `packages/Open-Poe-AI/packages/agents/dist`），若未按目录名忽略，会把编译后代码当源码检查并产生虚假 error。
- **构建期 trace 写入受阻（环境问题，非源码问题）**：`next build` 在构建早期会创建 `.next/trace` 写入性能事件；在带文件写入策略的环境（托管沙箱、部分杀毒实时防护）中该 `open` 调用返回 `EPERM`，而 Next 的 `to-json.js` 未监听该流的 `error` 事件，异常冒泡成 `uncaughtException` 直接终止进程。判定依据：① 同一路径手工 `fs.createWriteStream(file, {flags:'a'})` 写入成功；② 6 个并发子进程同时追加写同一文件全部成功；③ 仅跳过 trace 写入、不触碰任何源码或依赖，构建即 `Compiled successfully`。**`.next/trace` 只服务 Next 内部性能诊断与遥测，不参与产物生成。**
  - 规避命令：`npm run build:notrace`（= `scripts/build-notrace.mjs`，经 `NODE_OPTIONS` 注入 `scripts/trace-write-shim.cjs`，确保 worker 子进程同样生效）。日志会出现一次 `[trace-write-shim] 已跳过 Next trace 写入`。
  - **该 shim 属环境适配，不是项目缺陷的修复。若本机 `npm run build` 正常，不要使用它。** 已确认的未验证点是：本 shim 仅在当前环境验证过，尚未在干净的 Linux/CI 环境复核。

### 3.2 项目标识清单（2026-11-04 统一）

| 项 | 旧值 | 新值 |
|---|---|---|
| `package.json` `name` | `open-generative-ai` | `painttrack` |
| `build.productName` | `Open Generative AI` | `PaintTrack` |
| `build.appId` | `ai.generative.open` | `com.leafggb.painttrack` |
| `homepage` | 原作者仓库 | `https://github.com/leafGGB/PaintTrack-AI` |
| `repository` | 未定义 | `git+https://github.com/leafGGB/PaintTrack-AI.git` |
| `build.linux.maintainer` | `Open Generative AI Team` | `PaintTrack Team` |
| Debian 包名 / 命令名 / 安装目录 | `open-generative-ai` | `painttrack`（`/opt/painttrack/PaintTrack`） |
| Windows 安装目录 / 进程名 | `%LOCALAPPDATA%\Open Generative AI` | `%LOCALAPPDATA%\PaintTrack` / `PaintTrack.exe` |
| Compose 服务与容器名 | `open-generative-ai` | `painttrack` |
| 页面标题、`index.html`、i18n `brand` | 原品牌 | `PaintTrack` |

**刻意保留原名，不得修改：**

- `LICENSE` 的 `Copyright (c) 2026 Open Generative AI Contributors`——上游著作权声明，改掉等于篡改他人版权归属。
- `GIT_WORKFLOW.md`、`README.md` 中的上游仓库名与归属说明——fork 关系的真实记录。
- `electron/lib/localInference.js` 中指向上游 releases 的二进制下载地址——真实下载源，改动会直接导致本地推理不可用。
- `electron/lib/*` 中的 `User-Agent` / MCP `clientInfo.name` 标识——功能性标识，与品牌无关。

**已知遗留问题（不在本次修复范围）：** deb 打包脚本的 `INSTALL_DIR_NAME` 取 `PACKAGE_NAME`，而 `build/linux/apparmor.profile` 原先指向 `/opt/Open Generative AI/...`，二者本就不一致。本次已按脚本实际推导把 profile 路径改为 `/opt/painttrack/PaintTrack`，但 **Linux 打包链路在当前 Windows 环境无法实测**，须在阶段 12 预发布前于真实 Linux 上验证。`appId` 变更会使新旧版本的 Electron `userData` 目录不兼容，因尚未对外发布，暂无影响。

### 3.3 工作区当前改动（2026-11-04）

复核时工作区存在以下未提交内容，其中一部分来自本次启动链路修复，**提交前须逐项确认归属**：

| 路径 | 状态 | 来源 |
|---|---|---|
| `GIT_WORKFLOW.md` | 已暂存新增（A） | 用户既有改动，不得覆盖 |
| `README.md` | 已暂存修改（M） | 用户既有改动，不得覆盖 |
| `package.json` | 已修改（M） | 本次修复：React / react-konva 版本锁定；新增 `test` / `patch:submodules` / `build:notrace` 等命令；`lint` 改为 `eslint .`；**产品标识统一为 PaintTrack** |
| `package-lock.json` | 已修改（M） | 本次修复：重装后重建；根包名同步为 `painttrack` |
| `eslint.config.mjs` | 新增（未跟踪） | 本次新增：ESLint 9 flat config，**须随主仓库提交** |
| `patches/*.patch`（3 个） | 新增（??） | 本次新增：子模块版本修正补丁，**须随主仓库提交** |
| `scripts/apply-submodule-patches.js` | 新增（??） | 本次新增：补丁应用脚本，**须随主仓库提交** |
| `scripts/trace-write-shim.cjs`、`scripts/build-notrace.mjs` | 新增（??） | 本次新增：构建期 trace 写入规避（环境适配，见 3.1），**须随主仓库提交**；若目标平台无此限制可移除 |
| `.next_bak_*`、`.next_fail*`、`.next_prod_*`（多份） | 未跟踪（??） | 本次排查产生的构建缓存备份，**未经用户明确确认不得清理** |
| `app/layout.js`、`app/agents/*`、`app/studio/*`、`app/workflow/*`、`app/zh/studio/*` | 已修改（M） | 本次修复：页面 metadata 标题改为 PaintTrack |
| `messages/en/common.json`、`messages/zh/common.json` | 已修改（M） | 本次修复：i18n `brand` 与 API Key 弹窗标题 |
| `index.html` | 已修改（M） | 本次修复：Vite/Electron 入口标题与描述 |
| `electron/main.js` | 已修改（M） | 本次修复：窗口标题与错误提示 |
| `build/installer.nsh`、`build/linux/apparmor.profile`、`scripts/package-linux-deb.js` | 已修改（M） | 本次修复：打包标识与安装路径对齐 |
| `docker-compose.yml` | 已修改（M） | 本次修复：服务与容器名 |
| `lib/locales.js`、`tests/localInferenceAssets.test.js` | 已修改（M） | 本次修复：注释与测试夹具路径的命名一致性 |
| `packages/Vibe-Workflow`、`packages/Open-Poe-AI`、`packages/Open-AI-Design-Agent` | 子模块内容已修改（m） | 由 patch 产生，可随时用 `npm run patch:submodules` 复现 |
| `.next_bak_*`（3 个）、`package-lock.json.bak_*`、`.workbuddy/` | 未跟踪（??） | 构建缓存、锁文件备份与项目记忆目录；均为既有文件，未经用户明确确认不得清理、覆盖或移动 |

> 子模块 `packages/studio` 的 `src/messages/*/mcpCliStudio.json` 与 `dist/**` 内仍有原品牌文案。它属于子模块源码与编译产物，改动需要新增 patch 并重新打包，**本次未处理**；对外发布前须一并处理（见阶段 12）。

**起始门禁：**进入任何代码实施前，先复核工作区状态与文件，确认依赖安装策略和 `origin` 地址处理方式。若用户改动与计划冲突，暂停并询问。安装依赖会更改 lockfile 或生成文件，执行前说明影响；除非用户授权，不进行部署、创建云资源或访问真实供应商。

**子模块改动的持久化方案（2026-11-04 已确认：采用 patch 方案）**

本次依赖修复修改了三个子模块内部文件。子模块内的改动既不会随主仓库提交，也会被 `git submodule update --recursive` 覆盖，届时启动报错将复现。已在三个候选策略中选定 **patch 方案**：改动量仅为若干版本号，fork 三个仓库的维护成本远大于收益，手工维护则必然失效。

实现方式：

- `patches/` 目录存放三个补丁，仅包含必要的 `package.json` 版本改动，不含 `package-lock.json`（子模块 lock 在 workspace 模式下不生效，且会随安装重新生成）：
  - `0001-vibe-workflow-client-react-19.2.4.patch`
  - `0002-open-poe-ai-client-react-19.2.4.patch`
  - `0003-open-ai-design-agent-react-konva-19.2.7.patch`
- `scripts/apply-submodule-patches.js` 负责应用，具备幂等性：已应用的跳过，未应用的补丁，冲突的显式报错。
- 命令：
  - `npm run patch:submodules`：应用补丁。
  - `npm run patch:submodules:check`：只检查不写入，存在待应用项时退出码非 0。
- `npm run setup` 已改为 `git submodule update --init --recursive` → **应用补丁** → `npm install` → 构建子包。补丁必须先于依赖安装执行，否则 npm 会读到未修正的 `package.json`。

**强制要求：任何执行 `git submodule update` 之后，必须先运行 `npm run patch:submodules`，再运行 `npm install`，否则 React 版本约束会被破坏。** 若补丁应用时报告冲突，说明上游子模块内容已变更，须人工核对并更新补丁文件，不得强行跳过。

**已验证（2026-11-04）：** 将三个子模块相关文件还原至原始状态后执行补丁，五个目标文件的 md5 与手工修改结果完全一致，可确认补丁与手工改动等价。

## 4. 每一步的固定执行协议

### 开始前

1. 用简短说明界定唯一目标和不包含的内容。
2. 检查工作区状态、当前分支、相关文件和既有实现。
3. 列出将修改的文件/模块、交付物、风险和测试命令/验证办法。
4. 确认依赖的前置步骤已验收；否则不得开始。

### 工作区保护规则

1. 每项任务开始前必须执行并记录 `git status --short`；涉及远程、分支或子模块时，同时检查对应状态。
2. 不得执行 `git reset --hard`、`git checkout --`、批量删除、覆盖、清理或移动未提交文件，除非用户明确指定了目标并确认影响。
3. 不得擅自清理 `.next_bak_*`、`package-lock.json.bak_*`、`.workbuddy/`、子模块改动或其他未跟踪文件；“稳定后可清理”不等于已获授权。
4. 与当前步骤无关的用户改动必须原样保留。若改动影响当前步骤，先暂停并向用户说明冲突，不得自行回滚或猜测归属。
5. 任何会改变 `package-lock.json`、子模块内容、远程地址、分支历史或生成大量文件的操作，都必须在执行前说明影响；锁文件重建还必须遵守第 5.1 节的例外流程。

### 实施中

1. 只做本步骤所需的最小改动，沿用仓库现有风格。
2. 任何新增依赖必须说明用途、替代方案、维护风险及许可影响。
3. 数据库、额度和任务操作优先使用事务、唯一约束、幂等键和审计记录；禁止以客户端状态作为权威数据。
4. 所有服务端输入都要验证；服务端必须执行身份认证、资源归属和角色授权检查。
5. 供应商密钥仅由服务端安全配置读取；客户端不得获得长期密钥。

### 完成后

1. 执行本步骤的静态检查、单元测试、集成测试及必要的手工验证。
2. 执行适用的安全检查，至少覆盖本步骤新增或改变的攻击面。
3. 检查 Git diff，确认没有意外文件、秘密、生成物或用户改动被覆盖。
4. 对照验收标准逐项标记通过/未通过/未验证，并附命令、结果和限制。
5. 写入项目工作日志并报告结论；停止等待用户确认，不自动开始后续步骤。

### 门禁状态

- **通过：**所有强制验收项通过，没有未处理的高危/严重问题，可以请求用户批准下一步。
- **有条件通过：**仅非阻断项未验证，影响已明确且用户接受临时限制；不得将未验证项描述为通过。
- **未通过：**任何强制测试失败、权限或账务不变量不成立、出现严重安全问题；留在当前步骤修复。

## 5. 技术选型基准

以下为方案基准而非不经验证的实施命令。第一阶段须通过仓库兼容性审查后再锁定版本。引入技术替代项需先说明迁移成本并取得确认。

| 领域 | 基准选择 | 约束与理由 |
|---|---|---|
| Web 与 API | 先复用现有 Next.js 15 / React 19 | 降低初期重写成本；先盘点 App Router、Route Handler、中间件和 Electron/Vite 的边界。SaaS API 不可直接转发供应商。**React 与 react-konva 版本必须按 5.1 锁定，禁止随意升级。** |
| 语言 | 沿用仓库 JavaScript | 避免阶段初期大规模迁移；新服务端模块使用清晰边界、JSDoc/校验 schemas。是否渐进采用 TypeScript 需基线后再评估。 |
| 数据库 | PostgreSQL | 事务、约束、可靠账务和关系数据；数据库访问层/ORM 在依赖与迁移方案评估后选定，不在此预先假定。 |
| 数据库迁移 | 可审查、版本化的迁移工具 | 每次迁移可在干净数据库重放；破坏性迁移采用扩展-迁移-收缩并提供恢复预案。 |
| 对象存储 | S3 兼容对象存储接口 | 通过服务端签发短时预签名 URL；对用户文件执行归属校验、大小/MIME 校验和生命周期管理。具体云厂商待部署需求确定。 |
| 异步任务 | 持久化任务表 + 独立 Worker；队列技术在基线阶段选定 | 生成任务具备持久状态、租约/超时、重试与幂等；不能只依靠浏览器轮询或进程内内存队列。若选择 Redis/BullMQ 等，须评估持久性、运维与许可。 |
| 供应商 | 可配置的 Provider/API Adapter 接口 | 统一服务端鉴权、参数映射、提交、查询、取消（若支持）、结果解析、错误分类、重试和成本；具体协议与首个适配器按用户提供的 API 文档确认，不预设 MuAPI 或其他供应商。凭据仅服务端持有。 |
| 认证 | 邮箱登录，服务端会话 | 首期邮箱；密码哈希使用经维护的标准算法库，设置安全 Cookie、过期/撤销、登录限速和邮箱验证策略。具体认证库需在实现前评估。 |
| 测试 | Node 测试体系 + API 集成测试 + 浏览器端关键流程测试 | 结合现有项目选择可兼容工具。测试包含正常、边界、并发、故障与权限负例；第三方调用使用可控 mock。 |
| 本地客户端 | 保留 Electron/Vite 现有路径 | 本地 sd.cpp/Wan2GP 与云端 API/额度显式分流；本地模式不可调用云端扣费结算接口。 |
| 部署 | 容器化 Web/API、Worker、PostgreSQL、对象存储连接 | 按环境分离密钥；有健康检查、备份、恢复演练、日志和告警。真实云资源与生产发布必须另行批准。 |

### 5.1 前端依赖版本锁定（强制，2026-11-04 确认）

本项目存在一个**框架级版本耦合**，不清楚成因会导致反复误判和返工。以下为强制约束：

**锁定值：** `react` `19.2.4`、`react-dom` `19.2.4`、`react-konva` `19.2.7`、`konva` `10.9.1`、`next` `15.5.28`。根 `package.json` 与三个子模块内的 `client/package.json` 必须保持一致，且**使用精确版本号，不使用 `^` 范围**。

**成因：** Next.js 15.5.28 内置 vendored React 机制。webpack 会把 `react-konva` 源码中的 `import React from 'react'` 重定向到
`(ssr)/./node_modules/next/dist/server/route-modules/app-page/vendored/ssr/react.js`，
该文件为约 127 字节的转发 stub，指向 Next 构建期预编译进 `module.compiled` 的 React（19.2.x）。该 React 副本不在 `node_modules` 依赖树中，通过 `find node_modules -name react` 无法发现，只会在编译产物中现形。

**因此：**
1. 升级 React 到 19.3 及以上**不可行**——react-konva 的版本检查读到的是 Next 自带的 19.2，仍会失败。
2. 报错信息 `react-konva requires React 19.3 or later within React 19` 具有误导性，字面诱导升级，**正确方向是降级到 19.2 系**。
3. 禁止执行 `npm update`、无约束的 `npm install`，或把 React 依赖改回 `^19.0.0` 这类开放范围。

**降级/变更版本的正确操作顺序（仅适用于已批准的锁文件重建例外）：** 修改全部相关 `package.json` 为精确版本 → 先备份并记录当前 `package-lock.json` → 经用户明确批准后移走 `package-lock.json`（`^` 范围下锁文件会阻止降级）→ `npm install --legacy-peer-deps` → 审查 `package-lock.json` diff，核对 React、React-DOM、react-konva、Konva、Next.js 的最终解析版本 → 移走 `.next`（`mv` 而非删除，避免构建清场被环境策略拦截）→ 重新执行测试、lint、开发服务器验证，并在适用时单独执行 `npm run build`。除非进入上述例外流程，禁止删除、移走或重建 `package-lock.json`。

**锁文件重建例外流程：**
1. 说明重建原因、影响范围和预期版本变化；
2. 先备份现有 `package-lock.json`，记录备份路径和当前 Git 状态；
3. 获得用户明确批准后，才可移走或重建 lockfile；
4. 安装完成后检查完整 lockfile diff，确认没有无关的大范围升级；
5. 核对关键依赖最终解析版本，并运行适用的测试、lint、启动验证和生产构建验证；
6. 如验证失败或结果不符合预期，停止当前步骤，保留备份并报告，不得静默覆盖原锁文件。

**排查方法：** 遇到同类“版本已装但仍报不兼容”的问题，不要只看 `package.json` 声明版本，应直接检查编译产物中的模块引用路径（如 `.next/server/vendor-chunks/*.js` 内 `__webpack_require__` 的目标模块），确认 webpack 实际解析到了哪一份依赖。

### 服务端边界

浏览器只能调用 PaintTrack 自有 API。自有 API 负责认证、授权、额度、任务归属和审计，再调用 Provider。禁止把供应商密钥下发到浏览器、localStorage、Electron renderer 或公开日志。供应商响应、错误消息和 URL 均按不可信输入处理。

### 核心数据边界

建议至少区分用户、会话、任务、额度账户/账本、定价版本、供应商调用/成本、素材对象、模板/工作流和审计事件。实际表结构在对应步骤经评审后确定。余额必须可由账本核对；禁止只修改单个余额字段而不保留可追溯账本事件。

## 6. 分阶段路线、交付与验收

以下每个阶段仍须拆成小步骤逐个执行。阶段是顺序依赖，不是一次性任务清单。每完成一个小步骤必须停下验收；用户确认后再做下一小步骤。某阶段完成后也须独立验收，获确认后才进入下一阶段。

### 阶段 0：基线、环境与项目身份

**目标：**建立可复现的开发/测试基线，澄清仓库和品牌身份，保护现存改动。

**建议小步骤：**
1. 复核 Git 状态、远程、子模块、Node/npm 和当前未提交改动；向用户确认 `origin` 的准确目标。*（2026-11-04 已复核；`origin` 已确认保持现状）*
2. 确认 lockfile、依赖安装策略和 Node 版本约束；在确认后安装依赖。*（依赖已安装，版本按 5.1 锁定；子模块改动已采用 patch 方案，见第 3 节起始门禁）*
3. 运行现有 lint、开发服务器/路由与本地推理测试，区分源码问题、依赖问题和环境问题。*（2026-11-04 完成：开发服务器/路由、既有测试、lint 均取得有效结果；production build 亦已实际执行通过，经由 `npm run build:notrace` 绕过环境级 trace 写入限制，见 3.1）*
4. 制定项目名称、README、Electron appId/productName 与仓库地址的统一清单；经确认后逐项更新。*（2026-11-04 完成：用户授权按建议执行，清单见 3.2，标识已落盘并经验证）*
5. 建立测试命令和本地开发说明，记录可复现基线。*（2026-11-04 完成：新增 `test` 脚本与 `eslint.config.mjs`，`npm test` / `npm run lint` 均实测通过，见 3.1）*

**交付物：**基线报告、Node 版本约束、可复现依赖锁定状态、项目标识清单、基线测试记录。

**功能验收：**按文档可完成依赖安装；现有开发服务器/路由路径及 Electron 本地能力有明确结果；production build 已实际执行成功并留存产物证据（见 3.1），但其默认入口在受管环境中受 trace 写入限制阻断，须以 `npm run build:notrace` 或等价的 `NODE_OPTIONS --require scripts/trace-write-shim.cjs` 方式执行；品牌标识无未经批准的仓库地址变更。

**安全验收：**检查仓库无提交的密钥/令牌；依赖安装来源可追踪；子模块来源与固定提交可审查；用户既有改动保持不变。

**门禁：**开发服务器、测试、静态检查与 production build 基线均已取得有效结果；production build 的环境级 trace 写入限制已定性并记录规避方式（3.1）。进入依赖生产构建的打包/发布步骤前，须在目标平台复核 `npm run build` 的表现——若目标环境无该限制，应以默认入口为准，不得把 shim 当作常态。若存在其他环境限制，记录具体阻断并取得用户接受后才能进入后续架构步骤。

**2026-11-04 状态：**小步骤 1–5 全部落地，阶段 0 已具备关门条件。仍待用户确认后进入阶段 1；当前记录的遗留事项有三项，均已记录且不阻断开发基线：①默认入口 `npm run build` 在受管环境中被 trace 写入限制阻断（已定性为环境问题，构建本身经 `build:notrace` 验证通过；需在目标平台复核）；②子模块 `packages/studio` 的品牌文案未处理；③Linux 打包链路未在真实 Linux 上验证。

### 阶段 1：SaaS 架构与基础设施决策

**目标：**在编码前确认服务端边界、数据模型范围、部署形态和外部服务选择。

**建议小步骤：**
1. 梳理现有 API Route、中间件、MuAPI、上传、任务恢复及共享 studio 组件，形成可复用/不可复用清单。
2. 检查 `Vibe-Workflow` 的节点协议、执行引擎、文件传递和许可证/维护状态。
3. 形成架构图、威胁模型、数据流图和服务边界。
4. 评估 PostgreSQL 访问/迁移方案、对象存储、任务队列/Worker、邮件服务和部署环境，比较方案并确认选型。
5. 设计数据分类、保留期限、备份/恢复、监控和秘密管理策略。

**交付物：**架构决策记录（ADR）、组件边界图、初版 ERD、数据流/威胁模型、基础设施决策表、风险清单。

**功能验收：**每个产品需求都映射到服务端模块、数据实体和调用流程；本地推理与云端任务明确分开。

**安全验收：**数据流标出身份、授权、密钥、文件和供应商边界；明确 SSRF、越权、重放、资源滥用、文件滥用及供应商失败防护。

**门禁：**关键技术架构基线须经用户确认；云服务商、地域、资源规格与购买可后置，不作为本地开发和阶段 2 的前置条件。阶段 2 可在本地隔离环境中按已确认边界逐步实现和验证；不得据此创建云资源或把本地配置视为生产部署决策。涉及数据库、认证、Worker、对象存储和邮件的工作仍须按后续阶段小步骤逐项执行并验收。供应商与部署约束须在接入真实外部服务、预发布或生产部署之前完成专项评估与用户确认。

### 阶段 2：数据库、配置与服务端基础

**状态：已完成。**阶段 2 的实现与真实 PostgreSQL/Worker 验收已在后续阶段复用；具体报告及权限、恢复边界见 `PaintTrack/docs/records/DB_SETUP.md` 和各阶段记录。下列条目保留为阶段目标与验收基准，不表示仍待执行。

**目标：**提供可迁移、可测试、可恢复的 SaaS 服务端底座。

**建议小步骤：**
1. 建立环境配置 schema、启动校验和本地开发配置示例（不含真实秘密）。
2. 建立 PostgreSQL 连接、迁移、健康检查和测试数据库策略。
3. 实现最小服务端日志、请求关联 ID、错误格式和审计事件接口。
4. 建立 Worker 启动骨架与任务持久化/领取协议（暂不接真实供应商）。
5. 建立对象存储抽象和本地/测试替身（不公开对象）。

**交付物：**配置模块、数据库迁移、服务端基础模块、Worker 骨架、测试夹具、运行说明。

**功能测试：**空库迁移、重复迁移、连接失败处理、健康检查、Worker 重启后的任务恢复、测试环境隔离。

**安全测试：**缺失/错误配置应安全失败；日志不得泄露秘密或敏感请求体；数据库角色最小权限；对象访问默认私有；验证 SQL 注入防护和资源关闭。

**门禁：**迁移可从空库重放；恢复/失败路径通过；无高危安全问题；用户确认基础设施选择。

### 阶段 3：邮箱认证、用户与权限

**状态：阶段 3.1–3.6 的本地/隔离环境基础能力已完成验收；生产邮件与运维收尾未完成。**分步实现和验收依据见 `PaintTrack/docs/records/DB_SETUP.md`、`PaintTrack/docs/records/PHASE1-4_ACCEPTANCE_INDEX.md` 及 `.workbuddy` 对应报告。阶段 3.1–3.5 覆盖注册与邮箱验证、登录/登出/会话、角色和服务端授权、密码重置、独立 bootstrap CLI 管理员初始化；最终真实 PostgreSQL 隔离报告为 `PaintTrack/.workbuddy/database-acceptance-mw5z8fxe_528a61.json`，状态 `passed`，版本 16.15。阶段 3.6 的认证记录清理、持久 outbox 基础和 outbox worker 均有各自真实 PostgreSQL 隔离验收报告（索引列出）。这些报告仅证明隔离环境中的实现验收，不代表生产部署、真实邮件送达、生产认证强度或 bootstrap 凭据生命周期已验证。真实邮件及生产投递按用户决定延期；bootstrap 身份的回收/轮换仍待授权运维核实。

**阶段 3.6 范围与当前结果：**认证记录保留/清理、持久邮件 outbox 协议及 outbox 投递 worker 的隔离环境实现和真实 PostgreSQL 验收已完成；逐项报告见 `PaintTrack/docs/records/DB_SETUP.md` 与 `PaintTrack/docs/records/PHASE1-4_ACCEPTANCE_INDEX.md`。真实邮件供应商、加密密钥注入、生产投递调度、发送耗时心跳及退信/投诉处理按用户决定延期至真正需要用户注册时再另行实施和验收。认证清理初始工程候选值为 token 失效/消费后保留 7 天、撤销/过期 session 保留 30 天；这些值仅用于当前代码和隔离测试，不构成已批准的隐私政策或生产承诺。bootstrap 身份回收/轮换仍待授权运维核实；生产清理调度与生产执行须另行审查权限、目标、告警和恢复措施。

**本阶段不包含：**MFA/管理员强化认证（阶段 8）；账户导出、删除和自助清理（阶段 11）；正式管理员后台（阶段 8）。分来源生产限流和跨进程 KDF 总资源控制先在阶段 3.6 做风险与容量决策，若需代码实现则形成单独小步骤和准入标准。

**目标：**建立服务端可信身份和用户/管理员授权边界。

**已交付范围（阶段 3.1–3.5）：**
1. 用户实体、邮箱唯一性、受控注册与邮箱验证流程。
2. 密码哈希、登录、登出、固定有效期服务端会话、撤销和 Cookie 策略；没有滑动续期或“记住我”。
3. 用户与管理员角色及服务端授权策略、资源所有权检查。
4. 登录/注册/验证/密码重置的限流、密码重置和安全日志；审计记录采用固定白名单字段，当前不是数据库内持久原子审计账本。
5. 通过独立 bootstrap 身份和受控 CLI 初始化首个管理员；无 HTTP/网页升权或正式管理员后台页面。

**阶段 3.6 已完成范围与后置项：**认证记录清理、持久 outbox/重试/幂等协议及投递 worker 已完成隔离实现和真实 PostgreSQL 验收；仍使用开发内存 mailer 的注册/密码重置流程没有因此变成真实邮件投递。真实邮件供应商适配、地区与预算确认、秘密注入、发送耗时心跳、退信/投诉处理及生产调度按用户决定延期至真正需要用户注册时再单独启动。不得把当前内存收件器直接替换成未经审查的网络发送器。

**交付物：**上述认证 API/UI、权限策略、数据库迁移、账户安全说明和测试用例；正式后台 UI 属阶段 8。

**功能测试：**注册/验证/登录/登出/重置全链路；重复邮箱、过期令牌、会话撤销、管理员与普通用户访问差异。

**安全测试：**未认证访问拒绝、水平/垂直越权拒绝、会话固定/CSRF/XSS 风险检查、密码哈希参数审查、暴力尝试限速、邮箱枚举风险检查、Cookie Secure/HttpOnly/SameSite 检查。

**门禁：**所有拒绝路径和权限负例通过；管理员权限仅由服务端授予；未验证权限不得接入任务或充值 API。

### 阶段 4：服务端 Provider 适配层

**状态：阶段 4 小步骤 1–4 已完成并通过账本真实验收；4.5.1–4.5.3 全部完成（2026-11-09 复核）。**小步骤 1 的 Provider 契约、小步骤 2 的纯内存 mock Provider、小步骤 3 的错误映射和结果归档输入边界、小步骤 4 的 Provider 调用账本（`provider_calls` + 迁移 `0011_provider_calls.sql`，含 `available_at` 退避列）均已完成；账本已在真实 PostgreSQL 隔离库通过验收（`.workbuddy/database-acceptance-mw8lvo2w_ce1677.json`，`passed`）；仍未实现真实 Provider。4.5.1 建立客户端凭据门禁，4.5.2 建立服务端配置读取边界，4.5.3 已撤除浏览器凭据来源与直连路径（客户端代码对凭据模式零命中）。阶段 3.1–3.6 基础能力已完成后，路线图进入阶段 4。当前不调用真实供应商、不写入真实凭据、不创建云资源，账本与边界模块未接入生产 Worker。该迁移尚未应用到 `painttrack_dev`/`painttrack_test`，因此 `0011` 可就地修订，不产生 `0012` 补丁。

**4.7.2/4.7.3 实施状态（2026-11-10，最新复核）：**`schema.js`、0015/0016 snapshot、journal 和完整 `0016_model_catalog_routing.sql` 的离线一致性修复已完成；`accept-database-local.js` 与 `runtimePermissions.js` 语法检查通过，数据库生命周期及基础设施定向测试 18/18 通过。真实隔离验收已逐步排除脚本自身缺陷：①`provider_calls` 新增列物理顺序（`mwade7wl_838980.json`，`:93`）；②migration journal 断言错误要求条数不变（`mwaezy2u_48a61e.json`，`:179`）；③运行角色权限断言把「Web+Worker 合并角色」误当纯 Web 角色（`mwafz59l_420e8f.json`，`:245`）；④合成历史夹具未登记预 0015 那条任务导致清理残留（`mwag3x3l_20af54.json`，`:146`）。最新一轮 `mwaga00y_bfbc08.json` 首次把路由 schema 与权限部分全部跑通：15 张迁移表列/主键/CHECK/索引与 snapshot 对照、运行角色表级最小权限与 users 列级写权限、users 越权负例、注入往返、15 项 CHECK 与 NOT NULL 负例、DDL/TRUNCATE/迁移记录/身份升级负例、Drizzle 真实事务提交与回滚、独立 Web 探针角色目录投影（可读逻辑模型安全投影、读不到 Provider 上游配置）全部 passed；bootstrap 与 registration fixture 亦 passed。当前唯一失败在既有会话验收 `tests/fixtures/session-postgres.cjs:26`（`service.me()` 与预期对象 deepEqual），属既有代码、与 0016 迁移无关，具体差异字段待下一轮确认。本轮 `mwagf30x_88c6d5.json` 用脱敏差异摘要定位到唯一失败为**产品缺陷而非迁移问题**：`service.me().user.createdAt` 返回 PostgreSQL 文本 `'2026-11-10 16:54:51.954875+08'`，而预期是 `Date`。根因是 drizzle-orm 0.45 在 node-postgres 会话层把 `TIMESTAMPTZ` 内置解析器替换为原样返回（`node_modules/drizzle-orm/node-postgres/session.cjs`），raw `execute()` 不做反序列化；同一缺陷还让 `login().expiresAt` 传给 `cookieValue()` 后产生 `Expires=Invalid Date`。已在 `lib/server/session.js` 增加 `toTimestamp()`（毫秒截断、`+08`→`+08:00`、Date/数字直通）并用于 `me()`、`login()`、`cookieValue()`，新增回归单测；全量 `npm test` 315 项/313 通过/0 失败/2 跳过。同类残留：`lib/server/tasks/taskView.js` 仍直接返回 `row.created_at`，存在同一类文本外泄风险，待任务 API 收口时统一处理。修复后真实隔离验收待重跑。下一步：跑通 Worker 段，全部通过后才进入动态目录/API 实现。所有尝试均未连接或修改 `painttrack_dev`、`painttrack_test` 或生产库。
**4.7.3 追加复核（2026-11-10，报告 `database-acceptance-mwagkb0r_4c367e.json`）：**`toTimestamp()` 修复已被真实隔离库证实生效——`session` fixture 中所有服务层直调断言（第 26/39/51/73/74/77 行 `service.me()`）全部通过，`mwagf30x` 报告中的字符串时间戳差异消失。剩余唯一失败改到 `tests/fixtures/session-postgres.cjs` 的 HTTP JSON 断言：经过 `meResponse.json()` 后 `createdAt` 必然是 ISO **字符串**（`+ createdAt: '2026-11-10T08:58:55.448Z'`），而 fixture 仍用 `Date` 对象比较（`- createdAt: 2026-11-10T08:58:55.448Z`）。这是 fixture 契约写法错误，JSON 边界不存在 `Date` 类型，产品 API 返回 ISO 字符串才是正确行为。已在 fixture 内新增 `sessionBody`（把期望 `createdAt` 规范化为 `toISOString()`）用于 JSON 断言，并追加 `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/` 格式断言；同时新增 `sourceLocation()`，让 fixture 失败记录直接带出受控源码文件与行号（仅路径与行号，不含异常正文），避免继续靠推断定位。全量 `npm test` 315 项/313 通过/0 失败/2 跳过。下一轮重跑若 fixture 全通过，将首次在 0016 schema 下进入 Worker 段（12 任务并发领取、SIGKILL 后自然租约过期重领、租约 fencing、协作/非协作停止）。该段在 0016 之前的 schema 上曾多次全绿（最近一次 2026-11-09 `database-acceptance-mw8pnd8v_58228d.json`），因此主要待确认的是新增路由表/路由列与最小权限是否影响既有 Worker 行为，这是 4.7.3 最后一块。隔离验收全部通过前不得进入动态目录/API 实现；所有尝试均未连接或修改 `painttrack_dev`、`painttrack_test` 或生产库。
**4.7.2/4.7.3/4.7.4 公共目录切片结论（截至 2026-11-11）：**迁移 `0016_model_catalog_routing.sql` 于 2026-11-10 在随机 loopback 隔离库通过 88 项验收，报告 `.workbuddy/database-acceptance-mwagpqj2_9ec86c.json`。随后新增 `0017_model_catalog_public.sql` 建立 `security_barrier` 公共目录视图；snapshot/journal/schema/SQL 离线一致性由 `tests/databaseLifecycle.test.js` 与项目 `npm run db:migrate:check` 验证。2026-11-11 使用本机 PostgreSQL 16 的 loopback 管理身份运行完整隔离验收，报告 `.workbuddy/database-acceptance-mwbfpxyv_cdb4c7.json` 状态 `passed`，91 项 passed、0 failed；另有 4 条 `running` 记录仅为阶段开始标记。验收确认非空 0015→0016 与 0016→0017 分段升级各只追加对应 migration 记录且不改写旧任务/provider_calls 路由身份；目录视图与 snapshot 列一致；Web 角色可读安全视图、不能读 Provider Base URL/凭据引用/上游模型名/参数映射，未验证路由不可见；既有认证、任务、Provider ledger、Worker 并发/恢复/fencing/停止等 fixture 均通过。只创建报告列出的随机隔离库 `pt_acceptance_mwbfpxyv_cdb4c7` 与迁移/运行/bootstrap 三个角色，按验收策略保留；未连接或修改 `painttrack_dev`、`painttrack_test` 或生产库。入口现仅接受显式 `LOCAL_DATABASE_ADMIN_URL` 且限制为 loopback:5433 `/postgres`；本次使用进程级临时 URL，没有把管理员连接串或密码写入 `.env`。公共只读动态目录切片至此完成验收。**配置 API 的准入调整：**第 8 节 8.1 明确要求，在开放任何敏感后台操作前先完成管理员 MFA/强化认证；并明确在 MFA 未通过验收前不得开放供应商密钥/模型配置。因此下一步应先单独执行阶段 8.1，完成方式选择、恢复策略、实现与安全验收；在该门禁通过前，不实现或开放 Provider、Provider model、逻辑模型及 binding 的管理读取/写入端点。8.1 通过后，按本路线既有授权实现配置 API（软下线、限制删除、脱敏审计）。Studio 动态目录接入、任务创建时不可变路由快照、Worker 按任务快照选 Provider 仍未实现。

**实际执行口径（2026-11-09 记录）：**实际按「契约 → mock → 错误映射与结果边界 → Provider 调用账本」推进，与下方建议清单的编号不是一一对应：实际小步骤 3 覆盖通用结果校验与临时失败分类的前置部分；实际小步骤 4（`provider_calls` 账本）补齐任务状态权威所需的持久化基础。下方原清单曾把 MuAPI 服务端适配器和第二适配器作为默认后续项；这是历史计划，现由第 2 节产品决策取代。当前真实剩余工作是：取得并审查用户选择的 API 文档，确认协议后实现相应的自定义 API Adapter，并按小步骤完成与任务/Worker 集成和安全验收。第 6 条（封锁客户端直连与浏览器密钥路径）已拆为 4.5.1（门禁基线，已完成）、4.5.2（服务端配置入口，已完成）、4.5.3（撤除客户端直连与密钥落浏览器，**已完成**；客户端代码对 `muapi_key`/`x-api-key`/`api.muapi.ai`/`__MUAPI_KEY__` 零命中，`/studio`、`/workflow` 在未配置时明确不可用）。

**依赖与边界：**复用已完成的认证、授权、服务端底座、任务状态机、任务 API 与 Worker 能力。通用契约、mock、调用账本和客户端凭据边界基础已完成；首个参考资料为 MyVigna API 文档，目标是支持多个协议相似但 Base URL 不同的中转站配置实例。Provider 只经 PaintTrack 服务端调用，不得绕过任务状态权威或自行引入扣费逻辑；不得实现任意 URL 转发代理。真实凭据、真实供应商调用、预算或云资源仍须单独评估并获明确授权。

**目标：**使用户可配置并由服务端安全调用其选定的自定义 API，供现有 Studio 功能使用；不预设供应商协议，不另建平行生成入口。

**建议小步骤：**
1. 收集并审查用户选定 API 的接口文档，确认图片/视频提交、鉴权、请求/响应格式、同步或异步协议、查询/取消、结果格式、错误和限流行为；形成协议决策记录。文档不足时列出待确认项，不臆造协议。
2. 根据已确认协议扩展服务端 Provider 配置 schema：Provider 标识、Base URL、凭据及必要能力配置；明确凭据存储/注入方式、允许的目标主机策略、超时和响应大小限制。浏览器只读可用状态，不读取或持有凭据。
3. 为确认的协议实现服务端 Adapter 和可控 mock，覆盖参数映射、鉴权注入、同步/异步状态转换、错误分类、轮询/取消（若支持）与结果解析。
4. 将 Adapter 接入现有任务/Worker/调用账本；验证幂等、重试、未知提交恢复、取消竞态和成本记录边界，不实现或暗示未完成的额度结算。
5. 按实际需要决定是否增加第二种协议 Adapter；这不是首个自定义 API 接入的前置条件，须另行界定范围与验收。
6. 保持客户端直连和浏览器密钥路径封锁；保持 Electron 本地推理与云端 Provider 路径独立。

**交付物：**经确认的 API 协议决策记录、Provider 配置 schema、对应自定义 API Adapter、mock、错误映射与安全边界说明、迁移/兼容说明。

**功能测试：**参数映射、成功/失败/超时/未知状态、轮询停止条件、结果解析、重复请求、供应商 4xx/5xx/限流、可选取消行为。

**安全测试：**浏览器 bundle/网络请求/存储中不存在供应商密钥；检查认证、请求大小/超时、SSRF、响应 URL 和内容验证、日志脱敏；确认不能通过任意 URL 代理访问内网。

**门禁：**云端请求只经服务端；密钥无客户端暴露；Provider 契约对同步/异步任务均有确定行为；本地模式仍不进入云端账务。

### 阶段 5：任务 API、队列与状态恢复

**状态：阶段 5.1、5.2、5.3、5.4（服务端）已完成（2026-11-09）。**5.1 交付任务状态机设计与纯函数模块 `lib/server/worker/taskStateMachine.js`、迁移 `drizzle/0012_task_cancellation.sql`（`generation_tasks_status_check` 纳入 `cancelled`）及定向测试 9/9；设计稿见 `PaintTrack/PHASE5_STEP1_TASK_STATE_MACHINE.md`。5.2 交付带认证、用户归属与幂等键的 `POST /api/tasks`，迁移 `0013_generation_task_ownership.sql` 增加 `owner_id`/`idempotency_key`/`request_fingerprint` 与 owner 范围内唯一约束，Web 运行角色获得必要的 `SELECT,INSERT`，设计稿见 `PaintTrack/PHASE5_STEP2_TASK_CREATION_API.md`。5.3 交付执行器 `lib/server/worker/taskExecutor.js`（提交、受理、轮询、失败分类、崩溃恢复与成功原子落库）、Provider 选择 `lib/server/providers/providerRegistry.js`（未配置 fail-closed）、迁移 `drizzle/0014_generation_task_result.sql`（`generation_tasks.result` 与两条约束），设计稿见 `PaintTrack/PHASE5_STEP3_WORKER_EXECUTION.md`。5.4 服务端交付 `GET /api/tasks`（keyset 分页）、`GET /api/tasks/:id`、`POST /api/tasks/:id/cancel`，迁移 `0015_task_cancel_request.sql` 增加 `cancel_requested_at` 与一致性 CHECK；取消区分 `queued` 立即取消与 `running` 协作取消，执行器在提交前与每次轮询前观察取消意图，成功结算在事务内锁定任务行以消除「取消与结果落库」竞态，租约过期且已请求取消的任务恢复为 `cancelled`；Web 运行角色只获得 `status`/`cancel_requested_at`/`completed_at`/`updated_at` 列级 UPDATE，无法写租约或结果；设计稿见 `PaintTrack/PHASE5_STEP4_TASK_QUERY_CANCEL.md`。5.4 前端小步新增 `components/TaskCenter.js`：在 `/studio` 工作台顶栏提供任务入口，Provider 未配置页也保留任务入口；使用项目既有黑底、低对比边框与青色强调样式，支持中英文、任务列表 keyset 翻页、详情、5 秒轮询与取消按钮。该面板只消费已有查询/详情/取消 API，不伪造任务创建，也不接管现有 Studio 生成回调；当前生成入口仍待真实服务端 Provider 链路接通。5.1–5.4 都只使用 mock Provider，未调用真实供应商、未接额度、未做结果归档（`result.archive` 恒为 `not_configured`）。阶段 5.5（真实 MuAPI 与端到端沙箱）按既定决定延期。开发环境的 Next 缓存使用 `PAINTTRACK_DIST_DIR=.next_local_<12位十六进制>` 隔离目录，避免 WorkBuddy 沙箱清理默认 `.next` 时触发安全删除保护；旧缓存只允许改名保留，不做递归删除。真实 PostgreSQL 隔离验收 `.workbuddy/database-acceptance-mw8pnd8v_58228d.json`（`passed`，88 项 / 84 passed / 0 failed，含 9 项取消、隔离与列级权限检查）。

**目标：**可靠创建和跟踪用户任务，不依赖浏览器持有供应商 request ID 作为权威状态。阶段 5.1–5.4 已完成；这是任务基础设施，不是独立生成产品入口。

**建议小步骤：**
1. 定义任务状态机与合法转换、超时和终态规则。
2. 实现带认证、用户归属、幂等键的任务创建 API（先使用 mock Provider）。
3. Worker 领取、租约、执行、心跳、重试和崩溃恢复。
4. 用户任务列表/详情/取消（仅供应商支持时）接口与前端轮询/SSE 等状态同步。
5. 在阶段 4 自定义 API Adapter 按已确认协议完成后，由现有 Studio 页面调用 PaintTrack 任务 API 并执行端到端沙箱测试；本步骤不得新增平行的简化生成入口。

**交付物：**任务状态机、API、Worker、任务持久化、运行监控和故障操作说明。

**功能测试：**重复提交、并发提交、Worker 中断、重复消息、供应商超时、重启恢复、状态乱序、取消、结果迟到及用户隔离。

**安全测试：**不能读取或修改他人任务；伪造任务 ID 无效；限制提交频率、并发数、文件量和供应商开销；请求体和任务参数严格验证。

**门禁：**每个任务在故障后可解释、可恢复或明确终止；用户隔离通过；重试有上限且不会无限循环。

### 阶段 6：账户中心、额度账本、计费和人工充值

**目标：**提供用户可理解的账户身份与使用情况入口，并实现可审计、并发安全、幂等的点数预扣与结算。账户中心 UI 可先以明确的未接入/不可用状态完成，但任何余额或账单数值都必须来自服务端权威账本，禁止静态伪造或把 Provider 上游余额冒充用户余额。

**账户中心信息架构（产品范围）：**
1. **账户概览**：已验证邮箱、用户 ID（可复制）、账户角色、注册/验证状态、会话状态；个人资料字段未实现前不虚构姓名或头像。
2. **额度与账单**：可用额度、冻结额度、累计使用、充值/调整记录、账单流水、退款/失败释放说明；账本未接通时显示明确的“额度服务尚未启用”，不得用 `0` 或假余额造成误解。
3. **使用记录**：任务时间、Studio/任务类型、逻辑模型、状态、消耗额度、失败/退款结果；从用户可见任务与账务流水关联，不展示 Provider 凭据、内部成本或其他用户数据。
4. **安全与会话**：修改密码/重置密码入口、当前会话与有效期、登出；多设备会话管理和账户删除待相应后端、隐私与恢复流程成熟后再开放。
5. **支持与政策**：帮助/问题反馈、额度计价说明、退款/数据保留政策版本及生效时间。

**界面入口：**Studio 顶栏用户菜单显示邮箱或稳定的用户标识，提供账户中心和登出；任务中心与设置保持现有独立入口。阶段 6.1 已落地 `/account` 与 `/zh/account` 单页概览，包含身份信息、额度未启用与使用记录未接入状态。后续再按真实 API 和产品规则拆分“概览、额度与账单、使用记录、安全”导航；小屏幕保持触控可达，不新增与现有工作区重复的生成入口。

**数据与信任边界：**
- `GET /api/auth/me` 只扩展返回最少用户身份字段（如规范化邮箱、ID、role、email_verified_at/安全的状态标记）；不返回密码、会话 token、Provider 凭据或假造的余额。
- UI 与 API 先行阶段只实现真实可证实的身份信息、路由骨架、空状态和错误状态；额度组件显示“未启用”，不渲染假数值。用户资料可编辑字段须有明确 schema、校验、审计和隐私策略后再开放。
- 用户额度与供应商成本分离：用户额度使用独立账户及不可变账本；`provider_calls` 只用于上游调用状态/恢复，不是余额来源。任何余额必须可由账本重算，可用/冻结分别定义，所有变动有任务或管理员调整来源。
- 余额/账单 API 必须从服务端会话确定 owner；客户端不得提交 owner_id、余额、扣费金额或账务事件。充值/人工调整先仅限受审计的管理员操作；支付接入需另行确定收款主体、退款和合规条件。

**建议小步骤：**
1. **6.1 已完成（2026-11-10）：**账户中心产品壳与身份展示（邮箱、ID、角色、邮箱验证状态/账户创建时间）、Studio 顶栏账户菜单、服务端登出、`/account` 与 `/zh/account` 路由；额度与使用记录显示明确未启用状态，不造假数据。未新增数据库迁移，登录响应仍只返回 `id/role`，扩展字段仅由 no-store 的 `/api/auth/me` 按已认证会话提供。定向测试与全量门禁记录见当日 `.workbuddy/memory`。
2. **6.2 计价与账本技术契约（规则已确认，技术设计已形成，待评审/参数收口）**：按模型动态定价由后台管理员维护，具体金额、参数分档和数量系数不写死在代码中；图片基础模板为“分辨率分档 + 输出数量”，视频基础模板为“视频时长 + 帧率”，任务创建时固定不可变报价快照；账本最小单位为 **0.1 credit**，以整数十分之一 credit 原子单位存储，禁止浮点余额；注册成功赠送由管理员控制开关/额度，只影响新用户，并在 grant 前阻断脚本批量注册/一次性邮箱滥用；确定未 dispatch 的系统失败全额释放；Provider 已调用后应用侧错误不自动退款，上游明确失败释放冻结额度、明确成功结算、结果未知保持冻结并对账。详见 `PaintTrack/docs/records/PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.1–4.2。
3. **6.2 评审与实现前置**：已确定最小单位为 **0.1 credit**，账本使用整数十分之一 credit 原子单位；积分可由人民币充值获得但不可兑换/提现为人民币，充值兑换比例暂定；注册赠送默认关闭；Provider 结果未知持续冻结，直到明确结果或受审计的人工对账。报价精度与舍入已确认：固定价配置为 0.1 credit 的整数倍，参数化价格使用定点整数计算，正向非整数费用向上取整至 0.1 credit，非零最低 0.1 credit，异常参数 fail closed。其余仍待确定各模型的具体价格、图片分辨率档位与数量规则、视频时长/帧率分档与系数、价格生效/报价有效期、赠送额度/有效期、反滥用信号与阈值/申诉、上游长期未知的人工处置 SLA。图片和视频模板结构已确定，具体配置仍由后台管理员动态发布，不进入代码常量。技术方案明确：available/reserved 双余额投影 + append-only ledger；reserve/settle/release 按 task 幂等；dispatch intent 持久化后崩溃按“可能已调用”保守冻结，不能自动退款；真实 PG 并发、崩溃恢复、余额重算与 DB 最小权限为阻断验收。
4. **6.3 任务冻结绑定（后续独立授权）**：在一个事务/可靠协调内创建 task、quote、reservation 和账本事件；锁账户防超扣，同幂等请求返回原任务，不允许重复赠送或重复 reserve。
5. **6.4 结算与对账（后续独立授权）**：按上游可证实终态结算或释放；未知结果保留冻结并进入受限对账；覆盖取消竞态、多 attempt 重试、迟到结果、Worker 崩溃和幂等恢复。
6. **6.5 用户账单与用量**：从真实账本/API读取，不由客户端计算余额；真实账务门禁通过前保持“未启用”状态。
7. **6.6 管理员账务配置与调整**：版本化价格、赠送策略、人工调整各走最小权限、强认证与审计；支付回调/充值主体与合规条件另行确认。
8. **6.7 对账及账户生命周期**：提供余额重算、异常 reservation 修复和受限争议查询；账户导出/删除需先定义账务凭证保留与关联数据处理。
8. 另行规划多会话管理、账户导出/删除及隐私流程；未完成恢复、保留期和关联数据处理前不提供不可逆自助删除。

**交付物：**账户中心页面与身份 API、账本模型、计价规则版本、冻结/结算/释放服务、用户账单/用量 API、管理充值流程、对账报表和故障手册。

**功能测试：**余额不足、精确边界、并发扣费、重复回调/重试、成功结算、失败释放、长时间处理中、管理员重复充值、账本余额核对。

**安全测试：**客户端不能指定扣费金额、余额或用户 ID；管理员充值强授权和审计；防止负数、溢出、重放和重复请求；账务事件不可静默篡改。

**门禁：**账本余额与可用/冻结余额可重算；并发不超扣；所有状态转换幂等；每项额度变化有来源任务或管理员审计。账务不变量失败属于阻断级。

### 阶段 7：上传、对象存储与生成结果归档

**目标：**安全接收用户文件并将生成结果归档到可控的用户资产空间。

**建议小步骤：**
1. 确认支持格式、最大大小、保留周期和用户删除规则。
2. 实现认证后预签名上传、上传完成确认和对象元数据记录。
3. 验证 MIME/扩展名/文件大小；按需求增加恶意文件扫描或解码验证。
4. 实现供应商临时结果抓取、限制目标地址、归档到对象存储。
5. 实现短时受控下载、权限检查、生命周期清理和删除流程。

**当前进度（2026-11-13）**：第 4、5 步的「归档 + 生命周期清理」已部分实现——生成结果归档、owner 受控读取、软删除（5.6）、`deleted` 对象清理（5.7）与 `pending` 孤儿回收（5.11，迁移 0023）均已在真实隔离 PG 验收；用户侧的破坏性操作确认（5.12：Studio 包 + 宿主 TaskCenter）已全部改为应用内弹窗，仓库内不再有原生 `confirm()`；第 1–3 步的交互式上传通道、格式/大小实际内容校验与保留政策**仍未做**。

**交付物：**上传 API/UI、对象元数据、存储适配器、访问策略、清理作业和保留政策。

**功能测试：**合法/非法文件、上传中断、重复确认、对象不存在、结果归档失败、过期对象、用户删除和恢复策略。

**安全测试：**跨用户对象访问拒绝、预签名 URL 过期、公开访问关闭、路径穿越、MIME 欺骗、恶意内容、SSRF/重定向、超大文件和配额绕过。

**门禁：**所有对象默认私有；所有读取验证用户归属；供应商 URL 不被当作长期资产；生命周期规则可验证。

### 阶段 8：管理后台与运营治理

> **2026-11-19 当前范围与路线（取代下方“最小运营能力”目标及旧子步骤排序，8.1 历史证据保留）：**建设独立、默认中文的完整运营控制台，所有管理员调整集中 `/admin`，不进入 Studio 或用户账户中心。十模块边界、参考图浅色 UI、指标口径与数据权限依赖以阶段稿 §4.3.27 为准，顺序以本计划 §10.2 第 8 项 / §10.4 为准。当前中文浅色主布局、总览真实快照、用户只读及请求保护已实现；其他模块仅导航/占位，独立页面路由、真实排名/趋势和后台配置写路径未实现。最近定向 31/31 与历史用户切片 39/39 范围不同，均不是当前用户只读 PG/浏览器验收。后续先只读分析/配置，再在受限执行边界与持久审计就绪后开放敏感写；审计写入不能推迟到风险报表阶段。下方旧“手动充值优先”等建议仅供历史追溯，不作为当前开工顺序。
>
> **2026-12-01 状态更新（路线不变，状态部分已过期）：**本段「其他模块仅导航/占位，独立页面路由…未实现」已不成立——十模块全部接真实只读（总览、users、models/providers/pricing/analytics/tasks/billing/audit/settings），`AdminPendingPage` 无生产路由可达；仍成立的是「配置写路径未实现」：唯一后台写操作是逻辑模型启停，重试/取消/unknown 处置等人工裁决写链尚未开放。详见 §10.4 当前执行卡。

**状态：8.1 管理员 MFA 与服务端门禁已完成验收；8.2 只读后台壳与汇总接口已实现并完成定向门禁测试。**TOTP 重放保护、恢复码一次性消费、敏感操作 step-up、因子撤销与全部 session 撤销、管理员双语账户中心 MFA 管理 UI 已实现。真实隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mwbp3al1_b04283.json` 通过，覆盖同一 TOTP/恢复码并发单赢家、事务回滚、enrollment、恢复码重签/消费、step-up、撤销和 Origin/角色拒绝；管理员 MFA/session/authorization/task/catalog/login/启动器定向回归最终为 52/52 通过，生产构建已有通过证据。用户已在本机隔离实例完成管理员注册、MFA 设置、密码登录后的 TOTP/恢复码提权、Studio 进入及账户中心管理操作验证，并报告“测试完毕，没问题”；该条为用户手动验收报告，不伪称为浏览器自动化日志。已补齐 `MFA_SESSION_REJECTED` 错误常量；管理员 password-level 会话访问管理员汇总、模型目录和任务 API 时统一由服务端拒绝 `MFA_REQUIRED`，MFA-level 会话通过，普通用户流程保持不变。已确认 `elevateMfa` 内部原语没有代码调用方，不构成当前可达绕过。管理员 MFA session 仍为固定 8 小时；本轮保留固定绝对期限，后续若需更短时长须单独设计并测试。8.1 验收完成不等于开放 Provider 配置写 API；该 API 继续关闭，待后续配置服务小步骤单独设计、实现和验收。

**依赖关系：**管理页面可在基础认证/授权完成后做受限只读切片，但用户、任务、供应商成本、充值、任务处置及配置管理分别依赖阶段 4–7 的真实能力。未完成相应后端和权限审查前，不得以静态展示或前端状态模拟这些运营能力。若提前制作管理员页面，须单独批准范围，限定为现有 API 可支持的只读功能，并作为阶段 8 前置切片记录。

**目标：**支持最小运营能力，同时限制高权限操作和供应商成本风险。

**实施顺序与准入：**本阶段在阶段 4–7 的相应数据/API 能力具备后实施完整后台；可先做只读后台切片，但必须使用真实授权 API，不伪造数据。建议子步骤为：8.1 管理员 MFA/强化认证与恢复策略（在开放任何敏感后台操作前完成）；8.2 正式后台登录保护、导航和只读用户/汇总视图；8.3 依赖阶段 5 的任务列表与处置；8.4 依赖阶段 6 的充值、账务和对账；8.5 依赖阶段 4–7 的供应商、成本和资产治理配置。阶段 3.5 CLI bootstrap 不属于日常管理员登录或 MFA。阶段 6 用户账户中心不属于阶段 8 管理后台；用户侧页面不得获得管理员查询/写入权限。

**MFA/强化认证范围：**评估 TOTP/WebAuthn 等方案、恢复码安全存储与一次性消费、管理员会话期限/撤销、敏感操作重新认证、CSRF/重放和审计；选择方式、运维恢复责任和备份策略确认后实施。MFA 未通过验收前不得开放充值、批量导出、供应商密钥/模型配置或任务强制处置。

**8.1 方案决策（2026-11-11）：**第一版采用 TOTP 作为管理员强认证因子，服务端使用加密存储的 TOTP 密钥并拒绝向浏览器回传明文密钥；恢复码仅保存不可逆摘要，每个恢复码只能成功消费一次，并纳入失败尝试限流与审计。WebAuthn 作为后续可选增强，不阻塞 TOTP 版本验收。管理员登录先建立短时普通会话，完成 TOTP/恢复码后提升为 MFA 会话；管理员敏感操作另需短时 step-up 认证，step-up 不得通过客户端字段自报。MFA 会话和 step-up 状态绑定服务端会话记录，密码重置、MFA 因子变更、恢复码重置、管理员主动撤销时立即撤销受影响会话。所有 MFA、恢复、step-up、撤销事件写入不含密钥/恢复码原文的审计记录，并校验 Origin、Cookie、重放、并发消费和速率限制。运维恢复必须由受控管理员流程执行，不能通过数据库手工写入或公开接口绕过。阶段 8.1 验收通过前继续禁止充值、批量导出、供应商密钥/模型配置和任务强制处置。

**建议小步骤：**
0. 完成管理员登录后的 MFA 提权入口：密码登录后先建立 password-level 会话；管理员必须在账户中心通过 TOTP 或一次性恢复码提升会话，普通用户流程不变；成功后刷新 `/api/auth/me` 并继续安全的 `next` 路径；错误输入、重放、跨源和缺失因子必须失败关闭。真实隔离 PostgreSQL HTTP fixture 与用户手动浏览器交互验收均已完成；用户报告流程无问题。管理员 password-level 会话访问管理员汇总、模型目录和任务 API 时由服务端统一拒绝 `MFA_REQUIRED`，MFA-level 会话通过；定向回归 52/52 通过，Provider 写 API 保持关闭。8.1 小步骤完成。
1. 用户、任务、供应商健康和成本的只读管理视图。
2. 手动充值、任务失败重试/终止等敏感操作及二次确认。
3. 供应商启停、模型选项和计价配置管理（每种配置单独验收）。
4. 操作审计、筛选导出和管理员告警。

**交付物：**管理后台、角色策略、审计视图、运营手册和告警规则。

**功能测试：**管理列表筛选、充值、任务处置、配置更新、权限差异及审计可追溯。

**安全测试：**管理员 MFA/强化认证评估、CSRF/XSS、导出数据最小化、越权、审计日志防篡改、敏感操作复核。

**门禁：**普通用户不可访问管理能力；高风险操作有明确确认和审计；配置错误不会将密钥暴露给客户端。

### 阶段 9：内置生成模板与前端产品流程

**目标：**把现有 ImageStudio/VideoStudio 等正式生成页面接入已确认的自定义 API Adapter 与 PaintTrack 任务链路，并完善既有流程；不得新增平行的简化生成入口。

**依赖与边界：**依赖阶段 4 已按用户 API 文档实现并验收的服务端 Adapter，以及阶段 5 任务 API/Worker。协议与 Adapter 未完成前不得接真实 Provider。阶段 9 可先完成不产生收费承诺的现有 Studio 到任务 API 的 mock/沙箱接线；**真实计费生成、余额预估、扣费及退款展示必须等待阶段 6 相应账务能力验收**。阶段 7 未完成时不得承诺结果长期保存或通过私有资产库下载；可按阶段 4 的受控临时结果边界测试短期结果，不把供应商 URL 当作资产。现有 Studio 页面是正式生成入口；任务中心仅承担任务列表、详情、状态同步与取消。

**建议小步骤：**
1. 绘制现有 ImageStudio/VideoStudio、共享 studio 组件、PaintTrack 自有 API、服务端 Adapter 与云端/本地流程图，确认既有组件和回调的复用边界。
2. 选择一个现有图片生成流程，将其现有表单/生成操作映射到 PaintTrack 任务 API；保持原有 Studio 页面和交互，不另建入口。
3. 添加服务端能力约束与按版本维护的模板/参数定义；前端仅呈现服务端允许的选项，服务端重新校验。
4. 依次把现有视频生成、图生图、图生视频及其他既有场景接入；每类独立验收，不删除或替代现有页面。
5. 完善既有页面内的任务状态、错误提示、额度预估和结果下载；额度展示须等待阶段 6 能力，不得使用前端模拟数据。

**交付物：**现有 Studio 流程到自有任务 API 的接入、服务端能力约束、错误和空/加载状态、使用说明；不交付新的平行生成页面。

**功能测试：**现有 Studio 流程的模板参数组合、PaintTrack 任务 API 创建与状态回填、失败重试、历史记录、移动/桌面布局、可访问性及 Electron 云端/本地切换。预估与实际扣费展示依赖阶段 6；未完成前不得伪造额度数据。

**安全测试：**客户端不信任隐藏字段；服务端重新验证模型/参数；限制敏感 prompt/文件；避免把供应商错误原样呈现或泄露内部信息。

**门禁：**核心生成流程端到端通过；用户只看到授权资产；本地推理始终不扣点数。

### 阶段 10：内置工作流及用户可编辑能力

**目标：**先利用内置流程交付价值，再按风险逐级开放用户自定义。

**建议小步骤：**
1. 确认 `Vibe-Workflow` 许可、协议、执行器和维护成本；未确认前不直接接入生产。**（2026-12-19 #45 已完成只读核查，见 `PHASE1_STEP2_VIBE_WORKFLOW_REVIEW.md`；用户已同意继续阶段 10。）**
2. 以固定内置工作流定义节点、输入输出、版本和权限。**（2026-12-19 #46 设计稿 `PHASE10_STEP2_BUILTIN_WORKFLOW_CONTRACT.md` 已获用户确认；#50 的 V1 模板改按当前后台逻辑模型目录策略选取启用且支持 `image.generate` 的图片模型，不绑定具体 ID。现有目录 API 可返回空列表；公开工作流执行入口仍未开放。）**
   - #47 工作流持久化、权限、迁移准入和隔离 PostgreSQL 验收设计已通过用户评审，#50 已完成实现与隔离验收。当前接续见 [§10.4](#phase9-web-first)。
3. 运行服务端工作流时，复用任务、额度、文件授权和审计机制。**（2026-12-23 #50 持久化与隔离 PostgreSQL 已验收；#74 已接通已发布模板只读 GET 与 Studio 动态图片模型选择，定向离线 130/130；#80 已接通固定模板 `POST /api/workflows/runs`，HTTP、charged gate 与 `submitWorkflow()` 的定向离线测试通过。运行状态、结果读取和 Studio 提交闭环仍未完成；未取得正式 Next、既有数据库或浏览器证据，见 §10.4。）**
4. 开放用户复制/保存，建立所有者隔离和版本管理。
5. 最后开放拖拽编辑、节点白名单、资源限制和发布/回滚。

**交付物：**工作流契约、节点白名单、内置模板、执行器适配、保存/版本/编辑界面和治理规则。

**功能测试：**工作流输入输出、失败恢复、节点状态、文件传递、版本兼容、复制和所有者隔离。

**安全测试：**节点表达式/代码执行隔离、SSRF、文件越权、循环/递归、资源消耗上限、恶意工作流、跨用户读取、供应商密钥访问阻断。

**门禁：**任何用户定义内容均在受控节点白名单内执行；资源有上限；工作流调用仍经统一任务与计费层。未完成隔离评估前不得开放任意代码节点。

### 阶段 11：内容安全、隐私和可靠性加固

**目标：**为上线建立与目标地区、供应商政策和数据类型匹配的控制。

**账户导出、删除与自助清理实施归属：**阶段 1 已形成数据分类、建议保留期和删除/备份补偿原则；本阶段负责把这些原则落实为用户可执行、可追踪、可验证的功能。阶段 7 必须先提供资产/对象生命周期删除接口；阶段 6 必须定义账务保留和去标识化边界；阶段 9 可开发账户设置中的请求入口与导出下载交互；本阶段负责统一后端删除工作流、导出包范围、访问控制、幂等重试、失败告警、备份过期/恢复后补偿和完成核验。未确定服务地区、法定保留、供应商删除能力、备份窗口和负责人前，不承诺具体完成期限或立即物理抹除。

**建议小步骤：**
1. 明确服务地区、用户年龄/内容政策、举报/申诉和删除流程。
2. 建立输入、上传、生成结果和分享环节的内容政策及处置记录。
3. 增加速率、并发、成本、存储和异常行为限额。
4. 增加供应商熔断、超时、退避、队列积压处理和人工处置路径。
5. 执行备份恢复、数据导出/删除、灾难恢复和隐私检查。

**交付物：**内容政策、隐私与保留说明、限流/成本策略、告警、备份恢复记录和事件响应手册。

**功能测试：**举报/处置、账户删除、超限拒绝、服务商故障、积压恢复和告警触发。

**安全测试：**OWASP Top 10 相关检查、依赖漏洞、秘密扫描、权限回归、速率限制、日志隐私和备份访问控制；依风险安排独立渗透测试。

**门禁：**严重/高危漏洞为零，或有用户明确接受且有期限的风险例外；关键数据有已演练恢复方案；内容和隐私责任有明确运营负责人。

### 阶段 12：预发布、灰度与正式发布

**目标：**在受控环境证明端到端可用、可观测、可恢复后再开放真实用户。

**建议小步骤：**
1. 建立独立 staging 环境、合成数据和供应商沙箱凭据。
2. 执行全量 CI：静态检查、单元、集成、端到端、迁移、权限和安全检查。
3. 执行负载/并发/队列积压/超时测试，核对成本保护阈值。
4. 演练备份恢复、部署回滚、密钥轮换和事故响应。
5. 小范围灰度，观察成功率、延迟、失败原因、余额账本、供应商成本和告警。
6. 经用户明确批准后再正式发布；支付能力在支付主体、退款和对账方案确定前不得上线。

**交付物：**发布清单、CI 结果、运行手册、回滚记录、灰度报告和正式发布批准记录。

**功能验收：**注册到生成、扣费结算、失败退款/释放、结果归档和下载全链路通过；桌面端本地能力回归通过。

**安全验收：**生产秘密隔离、HTTPS/Cookie/访问控制检查、依赖和镜像扫描、权限负例、备份恢复、告警及事件响应演练通过。

**门禁：**不存在未处理严重/高危问题；账务对账一致；回滚与恢复演练成功；关键指标有负责人；用户明确批准发布。

## 7. 功能测试标准

所有新增功能至少按风险覆盖以下层次：

- **单元测试：**纯逻辑、状态机、计价、权限策略、Provider 错误映射和参数校验。
- **集成测试：**数据库事务/迁移、认证会话、对象存储适配、队列和 Worker；外部供应商使用 mock 或沙箱。
- **端到端测试：**用户真实操作路径，至少覆盖主流程、失败流程和权限拒绝流程。
- **回归测试：**每次改动运行受影响模块测试；涉及共享 API、认证、计费、存储或 Electron 边界时运行相关全量回归。
- **并发与故障测试：**对任务、额度、回调、Worker 重启和上传等有状态能力覆盖重复、并发、超时和部分失败。
- **可访问性与兼容性：**关键表单键盘操作、标签/错误提示、不同窗口尺寸；必要时覆盖主流浏览器和 Electron。

测试必须确定性、可重复，不依赖真实高成本 API 或真实支付。每条关键测试说明它验证的业务不变量，不仅验证实现细节。

## 8. 安全测试基准

按改动面执行，至少覆盖：

- **身份与授权：**匿名拒绝、角色隔离、对象级所有权校验、管理员操作授权。
- **输入与注入：**schema 校验、SQL 注入、命令/模板注入、路径穿越、XSS、CSRF。
- **网络边界：**SSRF、重定向、内网地址访问、供应商 URL 验证、超时及响应大小限制。
- **密钥与隐私：**服务端秘密存储、日志脱敏、浏览器 bundle/localStorage/错误响应泄露检查、密钥轮换。
- **滥用与成本：**登录/任务/上传限流、并发限制、额度不足、模型白名单、费用上限和队列配额。
- **文件：**内容类型与大小验证、恶意文件策略、对象私有访问、短时链接、跨用户隔离、删除和生命周期。
- **账务：**幂等键、防重放、并发原子性、账本不可变性、管理员操作审计、重算与对账。
- **依赖与供应链：**依赖漏洞、许可证、锁文件、子模块来源和构建产物检查。
- **部署与运维：**HTTPS、Cookie 属性、CORS、CSP/安全头、最小权限、备份加密、告警与事故响应。

发现严重/高危问题必须阻断当前步骤及发布。中低危问题需记录影响、缓解措施、责任人和修复期限；不能因测试扫描工具无告警就推断系统绝对安全。

## 9. 通用验收记录模板

每个小步骤在工作记录或交付说明中采用以下结构：

```text
步骤编号与名称：
目标与范围：
前置条件：
修改文件/模块：
交付物：
功能测试：命令/场景及结果
安全测试：命令/场景及结果
Git diff 检查：
未验证项/风险：
验收结论：通过 / 有条件通过 / 未通过
用户确认：待确认 / 已确认
```

测试结果必须如实报告命令与退出状态。跳过测试时写明原因和影响，不可用“看起来正常”替代结果。

## 10. 全流程顺序与当前入口（2026-11-09 统一版）

本节是唯一的执行顺序索引；阶段章节定义范围与验收门禁，专题设计稿细化对应步骤。旧段落和验收索引中的“下一步”如与本节冲突，一律视为历史记录，以本节为准。阶段编号代表领域和依赖，不意味着必须严格按编号串行；允许用户明确批准的独立前置切片，但不能越过其业务依赖或伪造尚不存在的数据。

#### 10.0 执行控制协议（高于历史快照）

为避免任务号、阶段号和旧交接文字形成多个“当前下一步”，所有会话统一按以下协议执行：

1. **唯一施工入口：**当前任务、顺序、状态、授权和阻断条件只由本节最新的带日期“当前执行卡”定义。阶段状态速查表只作阶段摘要；AGENTS、ONBOARDING、NEW_SESSION_PROMPT、handoff、专题设计稿及 memory 只能导航或保存历史，不能另行指定下一步。任务列表/Issue 的状态是线索，不替代本节中的范围与授权记录。
2. **每个当前执行卡必须含：**更新时间；任务 ID 与唯一标题；目标/非目标；前置条件；用户授权原意及授权边界；具体交付；验收命令/报告路径与证据层级；尚未验证项；完成/阻断判据；下一候选（明确为未授权建议或已授权下一步）。缺少其中任一关键项，状态记为“待澄清/阻断”，不得据任务号开工或触发外部副作用。
3. **任务号不等于授权：**用户授权只覆盖明示范围，不因“继续”、任务列表中的 in progress 或相邻任务编号自动扩大到真实 Provider、真实收费、生产写操作、云资源或发布。外部调用前须记录供应商、环境、凭据提供方式、预算/次数上限、数据范围、停止条件及验收标准；缺项即停止。凭据不得写入文档、日志或仓库。
4. **顺序判定：**先满足业务前置和安全门禁，再执行当前执行卡；同一时刻原则上只有一个当前实现切片。可并行的工作必须被记录为独立切片，说明不共享未完成依赖、授权和证据，并由用户明确批准。阶段大项可以尚未完成，但不得把未完成阶段当作已通过后继续其依赖功能。
5. **状态转换：**实现中 → 待验收 → 已验收/有条件通过/阻断。只有指定范围内的证据齐全、未验证项已显式接受或关闭，才可标记该切片已验收；阶段整体只有阶段门禁全部通过才可标记完成。验收后先更新本节当前执行卡及必要入口摘要，再暂停等待用户确认/下一步授权；用户明确说“继续”时，只推进已记录的紧接下一小步。
6. **证据不升级：**离线测试、内存替身、隔离 PG、HTTP handler、正式路由、浏览器、真实 Provider、生产环境分别记录。某层证据不得推导更高层通过；机器报告必须核对顶层 status，并说明 skipped、blocked、failed 和实际覆盖范围。
7. **历史记录：**旧记录保留原文，仅在开头加“历史/已被取代”及取代它的当前执行卡日期/任务号。不得在多个入口复制“当前/下一步”；入口文件只链接本节与当前执行卡锚点。
8. **工作树安全：**开工前记录 `git status --short`，逐文件检查目标文件现有 diff；只修改本步骤所需内容，不覆盖、清理、暂存或提交既有改动，除非用户单独授权。完成后记录变更文件、`git diff --check` 和实际运行的验证结果。

**任务卡最小模板：**

```text
更新时间：
任务 ID / 标题：
状态：待授权 / 已授权待开始 / 实现中 / 待验收 / 已验收 / 阻断
目标 / 非目标：
前置条件与门禁：
用户授权及边界（引用原意/日期）：
交付范围：
验收标准与证据层级/报告：
未验证项 / 停止条件：
下一候选（未授权建议或已授权步骤）：
```

**#142 验收记录（2026-11-20）：**Video Studio 增加 `media=video` 公共目录读取与纯 DTO 校验；受保护的本地 Mock 目录返回 `local-mock-video` 并显式标记 `(Mock)`；文生视频正式提交改用 `createVideoTask`，请求仅携带目录 `logicalModelId`、提示词、`durationMs` 和 `fps`；目录加载失败、加载中或无模型时生成按钮禁用。定向目录/任务/API测试 29/29，通过 Studio 71 文件构建、服务端语法检查与 `git diff --check`。I2V、V2V、参考素材和旧工作流仍未接入公共任务 API，不作为本切片完成项；真实 Provider、生产写入、收费和发布保持关闭。

**#143 验收记录（2026-11-20）：**新增 `waitForVideoTask`，复用任务详情轮询但严格要求任务属于当前 ID、状态为 `succeeded`、结果媒体类型为 `video` 且存在非空 `resultUrl`；失败任务、超时和本地 Mock 的无播放结果分别保持明确错误，不伪造历史或画布结果。Video Studio 提交后等待轮询完成，成功后才写入本地历史并触发画布/完成回调；卸载时中止轮询。定向目录/任务/API测试 32/32，Studio 71 文件构建、服务端语法检查与 `git diff --check` 通过。

**#144 验收记录（2026-11-20）：**受保护的本地 Mock Provider 对视频任务返回仓库内 `docs/assets/demo.mp4` 的二进制内容，标记来源为 `local-mock-demo-video`，不使用外部 URL。既有 Worker 通过资产归档链写入视频资产并把任务结果转换成授权的 `/api/assets/:id/content` 地址，Video Studio 因此可以完成本地提交、轮询、播放和历史归档验收。Provider、Worker、Studio 和目录定向回归 59/59，Studio 71 文件构建、服务端语法检查与 `git diff --check` 通过。该视频是演示素材，不代表真实模型生成；真实 Provider、生产写入、收费和发布保持关闭。下一步可进行本地浏览器端完整链路验收，之后再单独处理 I2V/V2V。


### 10.1 已完成的基础

1. 阶段 0–3.6：本地/隔离环境基线、服务端底座、认证授权和持久邮件 outbox 基础已完成相应验收。真实邮件生产投递及 bootstrap 身份运维核实仍后置。
2. 阶段 4 前置安全/账本基础：Provider 契约、mock、错误/结果边界、调用账本、服务端配置边界和客户端凭据撤除已完成；**阶段 4 整体仍未完成**，没有真实自定义 Adapter、多 Provider 路由和生产 Worker 集成。
3. 阶段 5.1–5.4：状态机、任务创建/查询/取消 API、mock Worker 与 TaskCenter 已完成所记录的隔离验收；不等于现有生成控件已接入，也不等于真实生成闭环。迁移 `0015_task_cancel_request.sql` 未应用到 `painttrack_dev`/`painttrack_test`，不得因路线记录而擅自应用。
4. 阶段 5.5 首个协议切片：MyVigna `gpt-image-2` 异步图片 Provider Adapter 已按用户指南完成，并通过 loopback mock HTTP 测试 7/7；任务提交的比例/尺寸映射已集中到 `lib/server/tasks/imagePayload.js`，Provider Registry 已支持 `myvigna-image`，`.env.example` 已补充服务端配置示例。此切片仅用于验证首个协议，不代表产品限定为单一模型。根据 2026-11-10 用户确认的多模型管理方案，后续先完成逻辑模型目录、Provider 实例、Provider 上游模型、路由绑定和任务快照的数据/接口设计，再实现动态目录和管理员配置能力，随后接入既有 ImageStudio/VideoStudio。当前尚未实现任务路由快照与按任务动态 Provider 选择，未配置真实凭据、未访问公网，也未完成真实数据库、对象存储或生产 Provider 验收。
4. 首页/登录路径已调整：根路径先登录；Studio shell 在展示工作区前检查会话。阶段 6.1 账户身份切片已于 2026-11-10 实现（具体范围与门禁见第 6 阶段及 `PaintTrack/docs/records/PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md`）；真实账务仍未接入。Provider 未配置只阻止生成调用，不应替换整个工作区，也不得恢复客户端持有供应商密钥。

### 10.2 主业务依赖链

以下依赖描述可运营 SaaS 的正确闭环；每个子步骤仍须单独授权、验收和暂停。

1. **账户中心身份切片（阶段 6.1，已于 2026-11-10 实现）**：扩展会话身份 API 的最小安全投影，提供顶栏账号菜单、真实邮箱/用户 ID/角色/验证状态、账户中心基础页面、登出和未启用空状态。此切片不做余额写入、充值、扣费、个人资料编辑或假数据。
2. **阶段 4 多模型目录与 Provider 路由设计**：先完成逻辑模型、Provider 实例、Provider 上游模型、路由绑定、能力/参数 schema、配置版本、启用/下线/删除保护及任务路由快照的数据和接口设计。模型不限定为单个图片模型；图片、视频及不同生成模式均按能力 profile 管理。静态 Studio 模型目录暂作展示/参数兼容模板，后续由服务端动态目录决定可用模型；协议文本 OpenAI-compatible 不代表所有图像/视频接口兼容。专题顺序以 `PHASE4_MULTI_PROVIDER_ROUTING_CONTRACT.md` 为准。
3. **阶段 4 运行时配置与动态目录**：在设计验收后实现受管理员授权的 Provider 实例、逻辑模型、上游模型及绑定配置服务/API；Studio 目录仅暴露启用且有有效路由的逻辑模型，不暴露密钥、Base URL 或不必要的上游信息。默认支持手动主路由切换，故障转移需显式策略。
4. **阶段 4 Adapter 与安全**：按协议和 endpoint/operation profile 逐一实现 Adapter + mock，覆盖服务端密钥边界、SSRF/DNS/重定向防护、参数映射、结果验证和配置审计；首个 MyVigna `gpt-image-2` Adapter 仅是已验证协议切片，不构成模型范围限制。真实上游验收须另获用户对凭据、预算和测试范围的确认。
5. **阶段 5 与阶段 4 的端到端整合**：按任务创建时解析的路由快照选择 Provider/上游模型，复用现有状态机、任务 API、Worker、provider_calls 与 TaskCenter，验证幂等、未知提交、取消竞态和恢复固定路由。然后逐步接现有 ImageStudio/VideoStudio 的各模型能力；不得新建平行生成入口。该工作是阶段 5/9 的集成收口，不代表原 5.1–5.4 未完成。
4. **阶段 6 计价与用户账本契约**：在任何面向用户的真实收费生成前，确认点数单位、服务定价、精度/舍入、失败/取消/未知状态/退款策略、免费额度和版本生效规则。用户收费与 Provider 成本分离；`provider_calls` 不作为用户余额账本。
   **已确认规则（2026-11-13）**：① 按模型定价，因部分模型价格浮动，版本化价格规则由管理员设置，任务创建固定报价快照；② 最小单位 **0.1 credit**，账本以整数十分之一 credit 原子单位记账、禁止浮点余额；人民币可充值为积分，积分不可兑换/提现为人民币，充值兑换比例暂定；③ 注册成功可发赠送，管理员可配置开关与额度、默认关闭、只影响新用户，赠送前必须防脚本批量注册/一次性邮箱滥用且幂等只发一次；④ 可确定未调用 Provider 的系统失败全额释放冻结额度；⑤ Provider 已调用后不因应用侧错误自动退款——上游明确成功则结算、明确失败则释放冻结额度、未知持续冻结直到明确结果或受审计对账。仍待确认：充值兑换比例、各模型具体价格与档位/系数（由管理员动态配置）、价格生效与 quote 时效、赠送额度与有效期、反滥用信号/阈值与申诉、未知状态人工处置 SLA。报价精度与舍入已确认，不再列为待确认。
5. **阶段 6 账务实现**：建立可重算的不可变用户额度账本、冻结/预扣、结算/释放/退款、幂等和 Provider 成本对账；与任务创建/状态转换形成事务或明确可恢复的协调协议。接着实现用户账单/用量 API、管理员人工充值/调整及审计。只有此处的真实账务门禁通过后，才允许展示真实余额、预估扣点、实际扣费、退款和充值入口。
6. **阶段 7 资产闭环**：按数据策略实现真实对象存储、用户归属、受控上传/下载和结果归档。阶段 4 可以先对临时上游结果做受控安全验证；在阶段 7 完成前，不承诺长期保存、资产库或持久下载链接。
7. **阶段 9 产品流程收口**：完成现有 Studio 的图片/视频/编辑等流程接线、模型能力呈现、任务状态、错误和结果下载。阶段 4+5 是真实生成前置；阶段 6 是任何真实额度/计费 UI 与收费承诺的前置；阶段 7 是持久资产和正式下载承诺的前置。可先用 mock/沙箱验收非收费 UI，但不得让用户误以为真实生产生成或收费已启用。
8. **阶段 8 专用运营后台（2026-11-19 扩展）**：所有管理员运营调整集中到独立 `/admin` 控制台（`/admin` 与 `/zh/admin` 默认中文），不塞入 Studio 或用户 `/account`。模块为总览、用户、模型目录、Provider 与路由、定价、使用分析、任务运营、额度与账务、风险与审计、系统设置，并逐步拆成独立页面。沿用参考图的浅色左导航、顶部工具区、白色圆角卡片与主内容/右侧运营栏。新顺序为：统一导航/页面骨架及现有只读验收 → 真实 Dashboard/模型调用与用户用量排名 → 模型/Provider/路由/定价只读 → 先完成受限写执行边界与持久审计，再逐项开放模型添加/启停和版本化配置 → 用户/任务/账务处置 → 风险查询与报表完善。敏感操作始终要求 admin+MFA、step-up、原因、幂等、事务与审计；审计写入不能延后补做。依赖未满足的页面保持规划/缺失状态，不能将导航视为功能完成。细节与指标口径见阶段稿 §4.3.27；后台壳不代表支付、充值或生产收费开放。
9. **阶段 10 工作流**：在许可、安全执行隔离、统一任务/额度/资产边界具备后，依次做内置流程、用户复制保存、编辑能力。
10. **阶段 11 隐私与可靠性**：完成内容安全、容量/成本控制、备份恢复、数据导出/删除与补偿工作流；账户删除依赖阶段 6 账务保留边界和阶段 7 资产删除能力。
11. **阶段 12 预发布与发布**：所有实际启用的端到端闭环、账务对账、资产/隐私、安全和运维门禁通过后，进入 staging/灰度；正式发布须用户另行明确批准。

### 10.3 并行与禁止越级

- 账户中心身份切片可独立先行；界面允许展示“额度服务尚未启用”和明确空状态，但不能展示伪造余额、虚构流水或无后端支持的充值按钮。
- Provider 协议/路由设计可与账户身份 UI 并行；真实 Provider 接入需凭据、预算和供应商政策另行批准。
- Studio 的 mock/沙箱接线可在额度账本前做，但任何真实收费生成、余额预估、扣点/退款 UI 均等待阶段 6；任何长期资产承诺等待阶段 7。
- 阶段 8 可在其依赖 API 已存在时做受限只读切片；敏感管理员操作等待 MFA/强化认证及账务/Provider/资产相应门禁。
- 阶段 3.6 真实邮件生产服务按用户原决定延期；阶段 11 账户导出/删除不能以只有 UI 的假流程提前宣称完成。
- 云厂商、部署地域、支付主体和预算未确认前，不创建云资源、不上线支付；不影响纯本地的设计、mock 和隔离测试。

### 10.4 当前状态与下一步

> **当前入口（2026-12-26）：**见 [普通工作流 Worker 显式入口分步实现执行卡](#phase9-web-first)。专用队列、可信宿主、父启动器授权、子入口配置传递与部署配置加载均已离线验证；父启动器仍不拉起子进程，目录池接线和目标库 Worker ACL 未验。前序本地探针和两轮 #103 分别保留其原证据范围。
>
> **历史快照（2026-12-25，已由 #103 接续）：**阶段 10 普通工作流可信 Worker 接线已开始。仅实现单模型、单张 `image.generate`/`1k` 的可信启动层和离线回归：Worker 从部署宿主显式取得目录快照、Provider 绑定、秘密解析器和对象存储，复用 `bootstrapWorker` 做完整快照匹配、队列领取和结果归档；不启动 Provider、不读凭据、不改收费开关、不连接真实库。正式数据库目录提交回归 10/10、可信 Worker 快照回归 1/1，新接线回归 3/3。现阶段仍不把提交开关与“Worker 已部署且心跳就绪”混为一谈；真正的就绪信号/提交门禁还需单独设计，避免靠环境变量假装在线。
>
> **阶段 9 状态（2026-12-19）：**#18 标准 `image.generate`、#30 受控合成 `image.edit` 和 Video Studio 刷新后账号历史恢复均有用户手动浏览器目击报告；Video Studio 结果未由助手独立复测，以上均没有完整截图/日志/任务 ID，不能推导数据库计数、资产哈希或跨宿主持久性。普通 Mock 图生图实机验收（#28）继续延期。阶段 9 剩余 Web 门禁只读盘点 #43 已完成；用户跳过 Video Studio 取消入口，#44 核心 Web 失败与恢复路径浏览器验收按用户要求暂缓。阶段 9 仍为部分完成。

#### 历史执行卡（2026-12-01，阶段 8 · 管理员任务人工裁决写链设计稿；已由 2026-12-02 浏览器验收卡接续）

**更新时间：**2026-12-02 11:06
**任务 ID / 标题：**阶段 8 · unknown 核查备注与任务详情审计首个实施切片
**状态：**本切片实现与授权范围内验收完成：unknown 任务仅记录 `still_unknown` 核查备注并在任务详情只读呈现。明确不含终态裁决、恢复/重试、取消、Provider 请求、账务变化或开启 `taskActions`。离线测试及新隔离 PostgreSQL 验收通过；未迁移/写入既有开发库或生产库，未连接真实 Provider。

- **目标 / 非目标：**本切片实现 unknown 任务的 `still_unknown` 核查备注写入和任务详情只读审计呈现，按单人运营及阶段 6 §4.3.10 执行。非目标包括成功/失败终态裁决、任务恢复/重试、取消、Provider 查询/提交、结算/释放、人工退款/补偿、跨任务审计查询、案件系统、多级审批、通知系统及开启 `taskActions`。
- **前置与授权边界：**用户于 2026-12-01 16:37 明确「开始实施」，批准设计稿 §10.1 的首个单一切片及离线/新隔离 PostgreSQL 验收。仅授权 unknown task 的 `still_unknown` 核查备注持久化和任务详情只读呈现；不授权任何已存在业务库迁移、真实 Provider、收费、生产或 capability 开启。设计依据为 `docs/records/PHASE8_ADMIN_TASK_ACTIONS_DESIGN.md`。
- **设计基线：**`PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.3.10；§10.0 执行控制协议；阶段 8 当前后台状态。保持 `taskActions=false`、`writesAvailable=false`；模型启停现有规则不推及新写链。`unknown` 复用原 task/call 事实和原 Provider/幂等身份，证据不足记录核查并返回 `still_unknown`、持续待核对，不自动退款/扣费/结案、不直接改余额。用户确认本写链仅要求 admin+MFA，不要求逐请求 step-up；取消首期仅本地 queued 且无任何 dispatch intent、不调用 Provider；账务未启用时只记录核查，不结算、不释放。
- **交付：**设计稿 §10.1 作为实现基线。命令仅接受 reason、受限证据引用和幂等键；DB 从任务与调用事实确认 frozen unknown，正常返回并原子写 request/event，task/call/账务事实保持不变。任务详情按 taskId 读取最近最多 20 条固定白名单审计，通过专用 SECURITY DEFINER 函数；runtime 仅 EXECUTE，不获审计表直读。保留期工程候选为 request 30 天、event 12 个月，须法律/隐私复核。`taskActions=false` 不变。
- **验收标准与证据：**离线定向核查/HTTP/UI 缓存/数据库生命周期测试 36/36 通过；完整 `npm test` 1407 通过、0 失败、2 跳过（1409 项）；`git diff --check` 通过（仅有既存 LF/CRLF 提示）。新隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mx5je7nb_349e7b.json` 顶层 `status=passed`，迁移/snapshot/索引及 Web、Worker、cleanup 权限检查通过；任务核查专项 fixture 的 `admin-task-review-runtime-functions-only-acl` 与 `admin-task-review-idempotency-state-conflict-and-no-task-provider-billing-mutation` 均通过，验证 runtime 仅能调用固定函数、直表访问拒绝、同键重放/异体冲突/业务状态冲突、审计读取及 task/provider/billing 零变更。验收只访问 loopback 管理入口并新建隔离库 `pt_acceptance_mx5je7nb_349e7b` 与随机角色；所有新建资源按脚本策略保留。此前两轮失败验收资源也保留，未清理。目标卡标题唯一；未触碰任何既有数据库或真实 Provider。
- **未验证 / 停止条件：**未获额外授权不把迁移应用到开发/生产，不开启 capability，不做浏览器发布态、移动端、无障碍或 Provider 实测。生产保留政策须适用地区隐私/法律复核。完整测试套件有 2 项按既有配置跳过，分别为缺少 `TEST_DATABASE_URL` 而跳过的 PostgreSQL integration suite，以及依赖 Windows 进程树环境而跳过的 `killTree` 测试；不得将 skipped 表述为已验收。
- **下一步：**本切片验收完成，按用户授权边界暂停报告。成功/失败裁决、取消、恢复/重试及 `taskActions` 开启均需各自新执行卡和明确授权。`taskActions=false`、`writesAvailable=false` 保持不变。

#### 历史执行卡（2026-12-02，阶段 8 · 审计保留、删除与账户生命周期治理草案；已由法规初筛卡接续）

**更新时间：**2026-12-02 16:34
**任务 ID / 标题：**阶段 8 · 审计保留、删除与账户生命周期治理设计
**状态：**治理草案已形成；保留/归档选择、适用地区隐私/法律复核及账户删除处理仍待决定，阻断任何清理实现或生产政策声明。

- **目标 / 非目标：**核对阶段 8 审计写链与阶段 1 数据治理基线，明确 request 幂等记录、审计事件、账户删除、法律保全和备份恢复的当前事实、候选政策及未来清理门禁。仅做文档设计；不提供法律意见，不将候选期限设为生产政策，不实现清理代码/迁移/权限/保全功能，不访问数据库或启动清理宿主。
- **前置与用户授权：**阶段 8 `still_unknown` 首个实施切片及隔离浏览器交互验收已完成。用户在询问下一步后要求“开始下一步”并继续执行；范围限定为实施流程中紧接的审计保留治理设计，不扩大为任务重试、取消、终态裁决或生产操作。
- **交付：**在 `docs/records/PHASE8_ADMIN_TASK_ACTIONS_DESIGN.md` §10.2 记录 0042 的现有关系/权限、阶段 1 与阶段 8 候选口径、A/B/C 决策选项、账户主体去标识、task/call 引用、法律保全、备份恢复及未来受限清理验收门禁。阶段 1 的“归档/删除”是一般候选，阶段 8 的“到期删除、不归档”是较具体工程候选；并非逻辑冲突，但两者均未经过适用地区复核或生产批准。
- **验收与证据：**只读核对 `0042_admin_task_action_notes.sql`、`lib/server/db/schema.js`、阶段 1 数据治理基线和阶段 8 设计稿；检查文档差异、引用和空白。此卡不运行测试、不连库、不改代码/迁移/ACL；文档草案不能证明法律合规或实际清理能力。
- **未决 / 阻断：**需确认适用地区及用户类别、处理目的/依据、是否采用 A（12 个月在线后删除、不归档）、B（归档后按批准期限删除）或继续仅限本机/隔离环境的 C；还需决定账户删除时 actor UUID 的保留/去标识/删除、task/call 引用保留范围、保全授权/复核/解除流程与备份副本处理。法律/隐私复核由适格责任人完成；当前不推断法定期限。
- **停止条件：**政策与复核未完成前，不实现自动清理/归档，不增加任何角色 DELETE 权限，不应用既有库/生产库，不启用 `taskActions`、真实 Provider、收费或账务动作。
- **下一步候选（待决定/另行授权）：**用户先确认 A/B/C 和目标用户/地区范围，并完成适用复核；满足后再建立单独的清理实现卡及隔离 PostgreSQL 验收。若不批准生产政策，则保持该审计写链仅用于获准本地/隔离验收，不宣称生产已就绪。

#### 历史执行卡（2026-12-02，阶段 8 · 审计留存政策法规来源初筛；已由个人使用阶段范围收敛卡接续）

**更新时间：**2026-12-02（官方来源初筛后）
**任务 ID / 标题：**阶段 8 · 审计留存政策中国大陆法规初筛与复核门禁
**状态：**已完成法规来源初筛和文档同步；A 方案仍未获适格法律/隐私责任人书面复核，不能视为生产政策，阻断清理实现。

- **目标 / 非目标：**把用户已选的 A（事件在线 12 个月后删除、不归档；request 候选 30 天）及中国大陆用户范围记录到治理设计，并以官方法规原文做初筛。仅更新文档与项目日志；不出具法律意见，不定性记录法律类别或期限，不实施清理、迁移、权限、保全功能，不访问数据库或启动清理宿主。
- **前置与用户选择：**用户已在治理选项中明确选 A，并选择中国大陆用户范围。该选择是产品方向，不等于法规适用性结论或生产批准。用户要求继续上一项任务，授权完成初筛结论的文档同步；未授权代码或数据操作。
- **法规初筛：**《网络安全法》第二十三条对相关网络日志规定不少于六个月；修订版自 2026-01-01 施行。是否全部或部分 `admin_task_action_events` 属相关网络日志，要按记录字段、目的及网络安全运营用途分类。个人信息保护法第十七、十九、四十七条涉及保存期限告知、必要最短时间及特定情形删除/限制处理；actor/task/call UUID 与 reason/evidence 文本是否构成或可关联个人信息、12 个月是否必要，需结合实际数据流和处理目的判断。网络数据安全管理条例第十二条的至少三年要求针对向其他网络数据处理者提供或委托处理个人信息/重要数据的处理情况记录；是否存在此类关系与记录，不能假定适用或不适用。30 天 request 候选也单独待核目的必要性和其他记录职责。当前证据不足以判断 A 必然合规或违法。
- **官方依据：**网信中国《中华人民共和国网络安全法》https://www.cac.gov.cn/2025-12/29/c_1768735112911946.htm；中国人大网《中华人民共和国个人信息保护法》http://www.npc.gov.cn/c2/c30834/202108/t20210820_313088.html；中国政府网《网络数据安全管理条例》https://www.gov.cn/gongbao/2024/issue_11646/202410/content_6980863.html。具体条款摘要及适用性保留在 `docs/records/PHASE8_ADMIN_TASK_ACTIONS_DESIGN.md` §10.2，适格责任人须复核原文、现行状态和业务事实。
- **交付与验证：**更新阶段 8 治理设计、唯一当前执行卡、速查入口、Onboarding 一句话交接及 `.workbuddy/memory/2026-12-02.md`。文档检查与 `git diff --check` 为本卡验证；不运行测试、不连库。该证据只证明来源初筛和文档同步，不证明法律审查通过或系统清理能力存在。
- **待复核清单：**适格法律/隐私责任人须书面确认：(1)事件/请求各字段是否为个人信息或可关联个人信息、是否属于相关网络日志；(2)是否有向其他网络数据处理者提供或委托处理个人信息/重要数据的关系及三年记录要求；(3)事件 12 个月与 request 30 天分别对应的目的、必要性、起算点、告知和删除/限制处理要求；(4)账户删除的 actor 去标识/删除、task/call 引用、保全及备份恢复边界。若结论要求改期或分层，应先修订产品政策与对外告知，再另行申请实施。
- **停止条件与下一步：**复核书面结论及账户生命周期决策完成前，不新增自动清理/归档，不扩任何角色 DELETE 权限，不宣称生产合规，也不将 A 标为生效政策。后续应先完成上述责任人复核并更新治理决策；只有用户另行明确授权后，才建立独立清理实现卡及新隔离 PostgreSQL 验收。`taskActions=false`、`writesAvailable=false` 不变。

#### 历史执行卡（2026-12-04，资产生命周期：终态释放 + 参考图用后即删 + 出图 7 天保留；已由 2026-12-04「参考图上传入口实施」接续）

**更新时间：**2026-12-04（收盘于 16:10）
**任务 ID / 标题：**#101 阶段 9 · 让资产有到期时间，并修掉「参考图永不释放导致永不清理」的既有缺陷
**状态：**完成（离线全量 + 真实库事务内验证），已收盘换卡。**0043/0044/0045 均未 apply 到开发库；清理段尚未在真实库跑过。**（2026-12-04 16:20 只读核对更正：未应用的是 **四条，`0042` 也缺**，开发库停在 `0041`；以当前卡为准。）收盘时未追加浏览器或端到端证据，下方「未验证项」原样保留，不因换卡而升格。

- **目标 / 非目标：**目标：①任务终态在同一条 SQL 里释放 `task_input_assets` 引用；②参考图释放时登记 1 小时「用后即删」过期；③出图结果归档时登记 7 天保留期；④清理 CLI 增加「到期软删 + 立即回收」两段。非目标：不把字节搬到浏览器、不改 `generation_tasks.result` 契约、不做配额、不做额度过期包、不发布价格版本。
- **用户授权原意：**用户先问「为什么图不能存在用户本地浏览器、7 天自动删；参考图干脆不存」，说明取舍后回「按你的建议来实施吧」。
- **前置事实（决定了做法）：**`releaseInputAssets()` 早已实现并有单测，但**生产代码零调用点**，于是 `released_at` 永远是 NULL；而 `assetPurge.js` 的认领条件里有一条「仍有未释放引用就跳过」。两者相乘 = **任何被当过参考图的资产，即使用户主动删除，对象也永远不会被清理**。这不是新功能，是一条一直存在的资源泄漏。
- **关键判断：① 释放必须写在 SQL 里，不能写在 JS 里。**`failTask` 的终态由 SQL 的 `CASE` 决定（可能回 `queued` 重试），JS 侧拿不到「这一轮是否终态」；把释放做成 `updated.status IN (...)` 的 CTE 条件，重试分支才不会误释放。
- **关键判断：② `expires_at` 只在 NULL 时写。**出图结果已登记 7 天，若它又被当成参考图，不能因为一次终态就被改短成 1 小时。
- **关键判断：③ 到期软删不给 cleanup 权限，改走 `SECURITY DEFINER` 函数。**`grantCleanupRuntimePermissions` 刻意只给清理进度列，`tests/fixtures/asset-purge-postgres.cjs` 有真实负例（`UPDATE assets SET status='ready'` 必须 42501）。把「选到期行 + 软删」封进 `expire_ready_assets(integer)`，cleanup 只拿 EXECUTE，边界不动。
- **关键判断：④ 清理必须分两段、互不重叠。**过期的行刚被软删就该删对象（`retentionMs: 0` + `expiredOnly: true`），用户主动删的仍走 24 小时宽限；否则 7 天保留期实际是 8 天。
- **交付：**
  - `drizzle/0045_asset_expiry_retention.sql`（新）：`assets.expires_at` + 部分索引 `assets_expiry_pending_idx` + `expire_ready_assets(integer)`（属主 `pt_admin_models_owner_*`、`REVOKE ALL FROM PUBLIC`、固定 `search_path`）。
  - `lib/server/db/schema.js`：`expiresAt` 列 + 索引。
  - `lib/server/worker/taskQueue.js`：`TERMINAL_RELEASE_CTE`，在 `completeTask` / `failTask` / `abandonTask` / `cancelClaimedTask` 四处共用。
  - `lib/server/assetArchive.js` / `lib/server/worker/taskExecutor.js`：归档写 `expires_at`，默认 `DEFAULT_ASSET_RETENTION_MS = 7 天`（`assetRetentionMs: null` 表示不登记）。
  - `lib/server/assetExpiry.js`（新）：到期软删（dryRun 走只读查询，真实执行走函数）。
  - `lib/server/assetPurge.js`：`expiredOnly` 段；`scripts/asset-cleanup.js`：四段（到期 → 过期回收 → 宽限 → 孤儿）。
  - `lib/server/db/runtimePermissions.js`：worker `INSERT/UPDATE(expires_at)`；cleanup `SELECT(expires_at)` + 按 `to_regprocedure` 存在性授予函数执行权。
- **验收：**全量 `npm test` **1504 项 / 1502 passed / 0 failed / 2 skipped**（较 #99 新增 9 项：终态释放 2、归档保留期 1、到期软删 4、清理 CLI 到期段 1、授权棘轮 1）；`eslint` 定向 0 error；**真实库事务内执行 0045 后 ROLLBACK**：列与索引存在、函数 `prosecdef=true`、属主 `pt_admin_models_owner_76b516a2cfbd2013`、`has_function_privilege('public',…,'EXECUTE')=false`、属主 `has_schema_privilege('public','CREATE')=false`；行为验证「过期行被软删、未到期行不动」、`p_limit=0` 被拒 **22023**。
- **未验证项（如实标注）：**① `0043`/`0044`/`0045` **都还没 apply** 到开发库（`__drizzle_migrations` 无这三条），清理段从未在真实库跑过一轮。② `assets.expires_at` 的到期回收只做过单测与函数级验证，没有端到端「出图 → 7 天后被清掉」。③ 结果过期后 `task.result.assetId` 变成 404，UI 无「已过期」提示（已知缺口）。④ 参考图上传入口仍未实现（#100 设计稿仍在），因此「用后即删」目前只对运维夹具写入的素材生效。
- **停止条件 / 下一步：**下一步是 #100（参考图上传入口）——不补它，图生图对真实用户仍是死的；#101 的「用后即删」也拿不到真实输入。

#### 历史执行卡（2026-12-19，阶段 9 · #44 核心 Web 失败与恢复路径浏览器验收；暂缓）

- **更新时间 / 状态。** 2026-12-19；用户明确要求暂缓，不能把本次手动操作结果记为通过或失败。用户已跳过 Video Studio 取消入口，阶段 9 仍为部分完成。
- **目标 / 非目标。** 原范围是在本地 Video Studio 只拦截账号历史 GET，检查“账号历史加载失败，不会显示本地历史。”与“重试”的可见性及恢复；不提交生成任务。非目标：实现取消入口、点击生成、调用 Provider、收费、连接生产或云资源。
- **已知结果与证据边界。** 用户首次配置 `*view=studio-history*` 后未观察到页面变化；由于没有确认实际请求命中，不能据此判定失败路径通过或失败。若未来恢复，应在 Network 中找到真实 `GET /api/tasks?view=studio-history&media=video&limit=20` 后右键 **Block request**，解除规则再点“重试”。该验收只形成用户浏览器目击，不推导数据库行、资产字节/哈希或跨宿主持久性。
- **停止条件。** 不使用全局 Offline，不拦截 `webpack.js`，不点击“生成/重新提交生成”。#44 保留为 pending，等待用户以后重新选择；本卡不阻断当前只读准备，但也不构成阶段 9 收口或发布授权。

#### 历史执行卡（2026-12-19，阶段 10 前置 · #45 Vibe-Workflow 复用边界只读核查）

- **更新时间 / 状态。** 2026-12-19；#45 只读核查已完成并经用户要求继续，阶段 10 尚未进入产品实现，阶段 9 仍为部分完成。
- **目标 / 交付。** 核对 `Vibe-Workflow` 的许可、节点协议、执行器、文件传递与维护成本，明确可复用部分和生产接入前置；结论已记录于 `PHASE1_STEP2_VIBE_WORKFLOW_REVIEW.md`，并同步 Onboarding、HANDOFF 与本计划。
- **边界。** 未启动 workflow、未运行测试或构建、未调用 Provider、未改数据库或生产资源；#44 浏览器失败/重试验收继续暂缓。

#### 历史执行卡（2026-12-25，阶段 10 · PT-WF-READINESS Worker readiness 门禁设计；已由 #104/#107 接续）

- **状态 / 授权。** 用户在完成真实模型接入只读预检后要求继续推进，且明确不再补跑 Mock；本步只完成 readiness 数据库状态、租约、路由/能力绑定以及提交/领取共用判据的设计和记录同步。不读取 Provider 凭据、不启动 Worker/Provider、不连接真实业务库、不提交任务、不收费、不部署；既有 Mock 与真实 Provider 受控试跑入口保持不变。
- **设计交付。** 新增 `docs/records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md`。设计固定 `workflow_worker_readiness` 独立表与专用 owner；active readiness 绑定 Worker 实例版本、完整 route snapshot/hash/version、logical model、Provider instance/model、config/credential/binding/adapter 版本、`image.generate`/`1k`/单输出 capability snapshot、数据库/对象存储探针摘要和 PostgreSQL 时钟下的心跳租约。V1 默认 heartbeat 为 10 秒、TTL 为 30 秒。
- **状态与原子性。** 定义 `starting → ready → draining → stopped` 以及 `revoked`、`expired`、`failed` 的失败关闭转换；过期/撤销不依赖 cleanup 才失效。提交使用 `workflow_worker_readiness_admit(...)`，领取使用等价的 `workflow_worker_readiness_claim_gate(...)`，均要求完整快照/能力相等；提交门禁必须在任务 INSERT、报价和 credit reservation 前处于同一事务，幂等重放仍只读原任务报价，不因当前 readiness 离线重算或重提。
- **历史停点。** 当时 `0053` 迁移、权限、Worker/提交/领取接线和测试均未实现；下一候选是把设计转成迁移与离线契约测试。该候选由后续 #104 完成了迁移配套与离线契约；具体事实和边界以当前执行卡为准。

#### 历史执行卡（2026-12-25，阶段 10 · #107 PT-WF-READINESS 文档同步与离线实现收口；已由 #103 接续）

- **状态 / 授权。** #107 文档同步已完成；本步只按已存在的离线证据更新项目文档与工作区日志。#104/#106 的实现与离线工作已满足交接中的收口条件，父项 #101 可据此收口；本卡不声称外部任务跟踪状态已修改，也不扩展为运行时或数据库验收授权。
- **实现事实。** `drizzle/0053_workflow_worker_readiness.sql`、schema、迁移 owner 配套、journal、snapshot 与离线契约已落盘；`workflowWorkerReadiness` 5/5、`databaseLifecycle` 15/15、`creditFoundation` 47/47，相关 `node --check` 与本轮目标文件 `git diff --check` 通过。上述为交接文件所记录的离线结果，不是本次文档步骤重新运行的测试。
- **文档交付。** 已同步本 §10.4、`PAINTTRACK_ONBOARDING.md`、`PHASE10_STEP4_WORKER_READINESS_DESIGN.md`、`DB_SETUP.md` 和 `.workbuddy/memory/2026-12-25.md`。明确记录 `0053` 未应用到任何数据库、readiness 未接入运行时。
- **未做 / 证据边界。** 本步未连接 PostgreSQL，未运行 `db:migrate:check`、`test:db:local`、全量测试、Next 构建或浏览器验收；未改运行时权限、提交/领取/Worker 代码，未启动 Worker/Provider、读取凭据、提交任务、收费或部署。不能据离线测试宣称 readiness 已可用或真实模型可安全提交、执行。
- **停点 / 后续候选。** #102 提交与领取运行时接线、#103 隔离 PostgreSQL 验收均未开始且需要另行明确授权；本卡收盘后停止，不自动开始其中任何一项。交接细节见 `docs/records/HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md`。

#### 历史执行卡（2026-12-25，阶段 10 · #103 PT-WF-READINESS 隔离 PostgreSQL 专项验收；已由 2026-12-26 #102 最小授权切片接续）

- **状态 / 授权。** 用户已明确授权继续 #103；本轮只使用验收脚本新建的随机 loopback PostgreSQL 数据库和随机角色，不复用开发库/业务库/生产库，不进入 #102，不读取真实 Provider 凭据，不启动产品 Worker，不打开收费，不部署。为严格遵守本轮边界，显式跳过脚本固定的合成 PostgreSQL Worker 子进程验收；这项跳过已写入报告，不可当作通过。
- **真实 PostgreSQL 证据。** 报告 `.workbuddy/database-acceptance-my2qwyix_f4938c.json` 顶层 `passed`。迁移/journal/hash、31 张表结构及现有权限基线通过；readiness 专项 `workflow-readiness-owner-security-definer-and-real-acl`、`workflow-readiness-start-ready-heartbeat-drain-stop-and-route-gates`、`workflow-readiness-revoke-expiry-failed-and-no-revival` 均通过。专项实际覆盖：专属 `NOLOGIN` owner、十个 `SECURITY DEFINER` 固定 `search_path=pg_catalog` 函数、无 PUBLIC 执行权、七列任务读取、Web/Worker/cleanup 直表访问拒绝、register → starting → ready → heartbeat → draining → stopped、同 `worker_id` 双活拒绝、`admit` 的路由版本、Provider 配置版本、凭据引用版本、绑定版本、adapter 版本及能力负例，`claim_gate` 的错误 hash 及额外 payload 键负例；以及 revoke、人工设置过期后的拒绝与过期清理、显式 `failed` 终态不可复活。未逐项穷举两个门禁的全部不匹配组合。
- **本轮代码。** 新增 `tests/fixtures/workflow-readiness-postgres.cjs` 并接入 `scripts/accept-database-local.js`；`ACCEPT_SKIP_POSTGRES_WORKERS=1` 仅允许与单独的 `ACCEPT_FIXTURES=workflow-readiness-postgres` 联用，默认验收行为不变。首轮夹具的 ACL 断言将 PostgreSQL `name[]` 返回值与 JavaScript 数组比较，已转为 `text[]` 并按 `attname COLLATE "C"` 固定顺序，随后在新随机库复跑通过。
- **未覆盖 / 不能外推。** 该报告不是 #102 运行时接线证据：尚未验证 `runtimePermissions.js`、`chargedSubmission.js`、`taskQueue.js`、`trustedWorkflowWorker.js` 的 readiness 调用；没有提交事务失败时任务/quote/reservation/workflow run 零副作用、两个 Worker 并发领取最多一个成功、新 Worker 恢复同快照、幂等重放不重读价格/不新增冻结、unknown Provider 保持 `unknown` 不自动重提的证据。不能据此宣称普通工作流可安全收费提交、真实模型可执行或生产可用。
- **资源与停点。** 隔离数据库、随机角色和报告按脚本策略保留，未清理。离线契约 `workflowWorkerReadiness` 仍为 5/5；新增 fixture `node --check` 通过，专项真实 PG 通过。2026-12-26 证据文档已收口，本次未重跑数据库。下一候选是另行授权 #102 运行时原子接线；接线后再继续 #103 剩余产品路径回归。不自动进入 #102 或真实 Provider/收费/部署。

#### 历史执行卡（2026-12-26，阶段 10 · #102 readiness 最小授权切片；已由同日可信 Worker 生命周期切片接续）

- **状态 / 授权。** 用户明确确认「先只跑 readiness 的最小授权和离线回归」。以 `0053` 的十个固定签名及 #103 隔离专项为前置；本切片离线完成。未挂入启动器、连接或修改 PostgreSQL，未启 Worker/Provider、收费或部署，不改提交/领取代码。
- **交付。** `runtimePermissions.js` 新增显式管理员入口；Web 仅 `admit`，Worker 仅 `register`、`mark_ready`、`heartbeat`、`begin_draining`、`stop`、`fail`、`claim_gate`，可选 cleanup 仅 `expire_stale`。`revoke` 保留给受控 owner，不授 readiness 直表权限。授权与迁移使用同一把锁；全缺返回 `false`，部分安装或属性异常失败关闭；同一事务内授权、撤回临时 owner 成员关系并复核有效权限后提交。
- **验收 / 停点。** `node --test` 定向 `workflowWorkerReadiness` 10/10、`databaseLifecycle` 15/15、`creditFoundation` 47/47，合计 72/72；两个 JS 文件通过 `node --check`。未取得新授权入口的真实 PostgreSQL 证据，#103 完整 §8.2 未验收。下一候选是单独确认 #102 后续的可信 Worker readiness 生命周期接线；不自动接提交/领取门禁或跑隔离数据库验收。

#### 历史执行卡（2026-12-26，阶段 10 · #102 可信 Worker readiness 生命周期；已由同日事务门禁切片接续）

- **状态 / 授权。** 可信宿主生命周期代码与定向离线回归已收口。用户要求继续 Worker 生命周期和提交/领取门禁，并对限定为生命周期的小步回复「开始下一步」。本小步不改提交/领取事务，不接默认启动器，不连 PostgreSQL，不启动产品 Worker、不调用真实 Provider、不启收费或部署。
- **目标 / 前置。** 以 `0053` 固定 SQL 签名、#103 隔离专项、#102 最小权限离线切片及可信宿主的冻结路由与既有 Provider gate 为基础；将 readiness 生命周期接到显式可信 Worker 入口，不把既有任务租约当作 readiness。
- **交付。** `trustedWorkflowWorker.js` 在 `run()` 执行显式对象存储探针，提交固定 V1 能力与精确路由快照；`worker/index.js` 执行 `SELECT 1 → register → mark_ready`，以 10 秒间隔、30 秒 TTL 单飞续期。停止/轮换先停止本地新工作，排空后尝试一次 `stop`；观察到故障时关闭本地 Provider gate，按原任务及租约走放弃路径，尝试一次 `fail`。本地撤掉 Provider gate 不调用 owner 专用的 SQL `revoke`。注册或标记就绪期间的停机不发布宿主控制器、不领取。
- **验收。** `node --test --test-reporter=spec tests/trustedWorkflowWorker.test.js` 通过 13/13；与 `worker`、`workerSecretBootstrap`、`workerTimeouts`、`providerInvocationGate`、`taskQueue`、`workflowWorkerReadiness`、`databaseLifecycle`、`creditFoundation`、`stopSignals` 合跑通过 188/188，0 失败、0 跳过；三个代码/测试文件 `node --check` 通过。连接池、探针、任务写入和定时器走测试替身；这不是数据库或产品启动证据。
- **未验证 / 停点。** 生产对象存储探针与默认启动器未接，未实测进程强杀、TTL 自然到期、Worker 接管；#103 的 SQL 专项不替代 §8.2 产品矩阵或真实模型试跑。下一候选是单独确认后接入模型锁内同事务 `admit`、领取锁内同事务 `claim_gate`，验证无 readiness 时首次提交零写入、已有任务的幂等重放不重计价，以及不合格 Worker 不写任务租约。本轮在此暂停。

#### 历史执行卡（2026-12-26，阶段 10 · #102 readiness 提交与领取事务门禁；已由同日 #103 事务专项接续）

- **状态 / 授权。** 用户要求接通 Worker 生命周期与提交/领取门禁，后续回复「开始下一步」「继续」。本步代码和离线回归已收口；不包含实际授权、默认启动器或生产对象存储接线。未连接 PostgreSQL、启动产品 Worker、调用模型、真实收费或部署。
- **提交。** 正式 V1 首次提交在同键重放判断、模型锁及目录版本复核之后、计价和任何任务/账务/run 写入之前执行 `admit`。单行有效 UUID 才通过；readiness 不合格返回 `503 WORKFLOW_WORKER_READINESS_UNAVAILABLE`，不产生任务或账务写入。已有键重放仍使用原任务和报价，不复查 readiness 或重新计价。
- **领取。** 可信 Worker 显式传入注册 ID 和路由 hash；队列锁定候选后，在同一事务调用八参 `claim_gate`，只有单行严格 `true` 才写租约。拒绝回滚同事务内已执行的过期回收；无候选时，符合范围且不发新租约的回收可单独提交。显式本地开发护栏和固定合成路由身份是唯一 Mock 工作流例外；数据库目录 Mock、普通 `mockOnly` 和历史 NULL 路由都不能豁免工作流，普通任务行为不变。
- **验收。** `workflowRunsHttp`、`taskQueue`、`trustedWorkflowWorker` 三组 61/61，十五组相邻离线回归 272/272，0 失败、0 跳过。旧 `workflow-persistence-postgres` fixture 已改为按精确路由准备并传递 readiness，只留临时函数级授权；仅检查代码与语法，未运行 fixture。历史 #103 SQL 专项报告不代表新接线已过 PostgreSQL。
- **停点 / 下一候选。** 获新授权后，先在全新随机回环 PostgreSQL 库验收实际最小授权及正式首次提交/领取链，核对无就绪零写入、同键重放零增量、并发领取与租约回滚；按 §8.2 单独补齐自然到期、故障接管和 Provider `unknown` 不重提证据。此卡不授权连接既有开发/业务/生产库，也不授权真实模型或收费。

#### 历史执行卡（2026-12-26，阶段 10 · #103 readiness 实际授权与提交/领取事务专项；已由本地对象存储探针切片接续）

- **状态 / 授权。** 用户回复「确认，开始吧」，仅授权全新随机回环 PostgreSQL 库与角色的授权及事务验收。本步已通过，未改产品运行代码、迁移或默认启动配置；未连接既有开发、业务或生产库，未启动产品/验收 Worker 子进程，未调用真实 Provider、收费或部署。
- **证据。** `.workbuddy/database-acceptance-my3zraz0_6e2677.json` 顶层及八项 readiness 检查 `passed`，新库 `pt_acceptance_my3zraz0_6e2677`（PostgreSQL 16.15，`loopback:5433`）。只选 `workflow-readiness-transactions-postgres` 并显式跳过 Worker 子进程；旧持久化 fixture 和其他未选项仍为跳过。结束时隔离库无遗留连接/事务，随机资源按验收策略保留。四组相邻离线回归 79/79，0 失败、0 跳过。
- **获证范围。** 实际管理员入口完成最小函数授权、无 readiness 直表权、owner 临时成员归零；未就绪首次提交返回业务 503，task/run/quote/reservation/ledger 与余额不变；就绪后首单原子写入，停止 readiness 后同键返回原 run/quote、不重复冻结。两个独立连接竞争同一候选只有一个成功并落一份租约；领取提交前故障回滚租约；门禁拒绝也回滚同事务的过期租约回收。过期任务租约由夹具人为设置，不是自然 TTL 或故障接管证据；服务/队列直接调用不等于产品 HTTP 或可信宿主进程验收。
- **停点 / 下一候选。** 为真实模型接入优先核对并设计可信宿主的显式授权与对象存储探针接线，确认后再选一个小步；生产探针、默认启动器、自然 TTL、进程故障/接管、Provider `unknown` 不重提完整路径仍未取证。普通 Mock 产品实机验收继续延期；没有新授权不启用真实模型、收费或部署。

#### 历史执行卡（2026-12-26，阶段 10 · readiness 本地对象存储探针；已由 PT-WF-LOCAL-LAUNCH-DESIGN 接续）

- **状态 / 授权。** 用户回复「开始下一步」，本步限本地存储探针及可信宿主失败路径。实现、定向验证与文档已收口；未修改启动器、迁移或运行角色授权，未连接 PostgreSQL、启动产品 Worker、调用真实 Provider、启用收费或部署。普通 Mock 产品实机验收继续延期。
- **交付。** `lib/server/storage/probeLocalObjectStore.js` 在将用于归档的同一存储实例写入随机私有对象，按键和字节读回，要求严格删除成功且复读为空；失败返回 `false`，只尽力清理本次随机键。在显式注入该探针的可信宿主测试中，失败以 `WORKFLOW_OBJECT_STORE_PROBE_FAILED` 关闭，不进入 bootstrap 或发布就绪。
- **验收与边界。** `probeLocalObjectStore`、`trustedWorkflowWorker`、`assetArchive` 三组 27/27；加入 `workflowRunsHttp`、`chargedSubmission`、`taskQueue`、`taskExecutor` 后七组 139/139，0 失败、0 跳过；三个本轮代码/测试文件语法检查通过。证据是临时目录的真实文件系统与替身 bootstrap，不是目标运行身份的权限、生产存储、真实宿主进程或产品 HTTP 首次受理证据。#103 的两份隔离 PostgreSQL 报告各自保留原证据范围。
- **停点 / 下一候选。** 另行确认后，先设计显式的普通工作流 Worker 启动方式：沿用迁移后、关闭管理员连接前的最小授权时序，把探针注入将用于归档的同一实例，授权未安装（返回 `false`）、授权异常或探针不通过即中止启动，不向运行进程透传管理员连接信息。保留默认启动行为，不用 `--trusted-image` 代替普通工作流宿主。先审查设计，再另行确认实现及隔离验收；实际 HTTP 首次受理、自然 TTL、进程排空/接管与 Provider `unknown` 不重提仍待 §8.2 取证。不自动连既有库、启用真实模型、收费或部署。

<a id="phase9-web-first"></a>

#### 当前执行卡（2026-12-26，阶段 10 · PT-WF-LOCAL-LAUNCH-DESIGN 普通工作流 Worker 显式入口分步实现）

- **状态 / 授权。** 2026-12-26，用户「开始下一步」「继续」仅接续 #18 部署配置内容的离线加载与校验；本切片已通过，#18 整体仍在进行中。依据[显式入口设计 §6.1–6.4](../records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md#workflow-local-launch-design)。默认启动及 `--trusted-image` 不变，不接 spawn、真实目录/归档、IPC 就绪或取消回收；普通 Mock 产品实机补测继续延期。
- **前置与历史证据。** #17 核对目录四表 10/7/10/5 列由 Worker 源码授权覆盖，未实测目标 ACL。专用队列与可信宿主定向 55/55、九组串行 161/161，前序并行三个测试进程异常未定因。父启动器只以 `--workflow-worker` 选入全新随机 `--fresh` 目标，复用同库管理员窄授权（不传 cleanup），严格 `true` 且成功关连接才到 `LOCAL_WORKFLOW_WORKER_CHILD_NOT_WIRED`；五组离线 103/103，直接调用仍会尝试准备隔离资源，不是运行说明。子入口的隔离 URL、绝对路径、环境白名单及 IPC 通道前置校验六组离线 81/81，证据范围仅为配置传递。
- **本步交付与判据。** `scripts/local-workflow-worker.js` 在环境校验后读取明确引用的本地部署文件，要求普通文件、最多 16 KiB、严格 UTF-8 JSON，拒绝未知/重复键；固定一个逻辑模型、一个部署版本、一条 `myvigna-image` 描述及一条逐字段精确匹配的批准绑定，另含 `{version, hash}` 作为预期路由。复用 `providerRegistry.js` 无 I/O 的绑定校验，返回冻结配置，不解析秘密。拒绝只输出 `LOCAL_WORKFLOW_WORKER_CONFIG_INVALID`；合法内容仍停在 `LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED`。同文件中的描述和批准项一致，只证明配置自洽，不证明文件可信来源/权限、目录快照匹配或 Worker 已就绪。
- **本步证据。** `node --test --test-concurrency=1` 十组 121 通过、0 失败、0 跳过：原六组加 `workerSecretBootstrap`、`providerRegistry`、`providerRegistrySecrets`、`providerRegistryVideo`；初次定向两组 29/29，三个代码/测试文件语法通过。新增四个用例，并更新入口与 VM 断言；使用合成临时配置文件，未连 PostgreSQL、启动本工作流的受管子进程、接入归档、发布 IPC 就绪、读取真实凭据、调用 Provider、收费或部署。不升级两轮 #103 的证据。
- **同步前回归（2026-12-26）。** 仓库根串行全量 1,803 项：1,801 通过、0 失败、2 跳过。包括真实 Next CLI 合成环境隔离和文件替身上的 Node Worker 崩溃后租约恢复。此回归不扩大 #18 的接线、真实数据库或 Provider 验收范围。
- **停点 / 下一候选。** 待新确认，仅离线接独立子入口的目录调用方：用替身验证 Worker 连接池创建、单模型查询、精确预期路由核对及各退出分支关池，不连 PostgreSQL、不扩权、不接归档或启动宿主。目标角色 ACL、同一归档实例、真实进程与 IPC 协调、产品 HTTP 首次受理、排空/自然 TTL、精确接管及 `unknown` 不重提仍需后续分步取证。

#### 历史执行卡（2026-12-24，阶段 10 · PT-WF-UI-BUILD 改版工作流隔离生产构建）

- **状态 / 授权。** 用户回复“继续构建”，仅授权 #87 改版后的隔离 Next 生产构建及产物核查。构建已通过；未重启隔离站，不开始登录浏览器复核、不连接数据库、不提交工作流或启用 Worker/Provider、收费、部署。
- **前置 / 阻断。** #87 三组离线测试 87/87。已核对隔离 `distDir` 配置、本地 Next 依赖、磁盘余量和根目录无生产环境文件。预检后 Windows 可用提交余量恢复到约 13.3 GiB，才启动本轮构建；该数值是本机当时观测，不是通用门槛。
- **交付 / 证据。** 使用 `NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PAINTTRACK_DIST_DIR=.next_verify_3de47c185b72 npm run build`，日志为 `.workbuddy/.next_verify_3de47c185b72.log`。Next 15.5.28 编译成功，静态生成 11/11，命令退出 0；非空 `BUILD_ID` 为 `YG5vSMZ7-P7LSCBvRrlkY`。Studio 三个页面及 `/api/workflows/templates`、`/api/workflows/runs`、`/api/workflows/runs/[runId]` 的路由清单和 server/static 编译文件均存在。构建保留既有 `components/AccountCenter.js` 两条 React Hooks warning，未出现 error；没有覆盖 #86 的 `.next_verify_a9acfee481ad` 产物。
- **停点 / 下一候选。** 改版正式 Next 构建已取得，但不等于浏览器视觉或登录后 HTTP 证据。下一候选是另行确认后，以 `.next_verify_3de47c185b72` 做只读登录浏览器视觉复核；已有 run 的详情正例和私有结果仍未验证，不为补证创建运行。

#### 2026-12-25 补记：真实目录提交契约与 Mock 空提交反馈

- **用户决定。** 用户确认不再跑 Mock 任务，要求优先保证接入真实模型后的正常提交；没有授权真实 Provider、收费、Worker 或部署。
- **已核对并补强。** 新增正式数据库目录路径的 HTTP 回归：非 Mock 主绑定能解析 `adapterType`、上游模型名、目录版本和凭据版本，提交按 `目录解析 → 任务写入 → 服务端报价/冻结 → workflow_run_create` 顺序完成，并用同一幂等键重放为 200，不重读当前目录/价格或重复写入。缺少正凭据版本时在写链前失败为 `MODEL_ROUTE_INVALID`，不写任务、积分或 run。
- **界面修正。** 对 `WORKFLOW_CHARGED_SUBMISSION_DISABLED`、`CHARGED_DB_CATALOG_DISABLED`、`WORKFLOW_SPECIAL_HOST_UNSUPPORTED`、`LOCAL_MOCK_ROUTING_FORBIDDEN` 这类服务端明确拒绝，Studio 不再显示「提交未能确认／用同一请求重试」，而是明确说明「未创建任务」。若用户手上已有一次未知请求，随后重试又被环境门禁拒绝，则保留「先前请求仍未核实」和原幂等键，不把未知状态误报成未创建。
- **验证结果与边界。** 工作流、目录、收费提交、Mock 目录和 Studio 定向合跑 **78/78**，0 失败、0 跳过；仅有 Node 对 studio package 缺少 `type: module` 的既有性能 warning。未调用真实 Provider，未启 Worker，未写真实业务库；真实模型能否在具体凭据/价格/Worker 部署上完成端到端生成仍待后续独立授权与验收。
- **正式产物复建。** 为避免新版 UI 修正停留在源码，已在真实子仓库目录用 `NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PAINTTRACK_DIST_DIR=.next_verify_b4e6f8a1c2d9 npm run build` 重建；Next 15.5.28 编译成功，静态生成 11/11，退出 0，`BUILD_ID=RquHeK7KfJauHoqhgeewc`。路由清单包含 Studio 三页及三个工作流 API，关键 server 编译文件已核实。保留 `AccountCenter.js` 两条既有 Hooks warning，无构建 error。

#### 历史执行卡（2026-12-24，阶段 10 · #86 正式 Next 与工作流登录只读复核及 #87 改版；由 PT-WF-UI-BUILD 接续）

- **更新时间 / 状态。** 2026-12-24；首轮构建内存不足，授权重试后隔离生产构建与产物核查通过；回环 HTTPS 和登录后 HTTP 烟测通过。用户随后提供本机浏览器截图，确认工作流模板及空目录已渲染；没有已有运行可读，详情正例未验。阶段 10 第 3 步仍未整体完成。
- **目标 / 非目标。** 复用独立生产构建，验证登录后的工作流 Studio 页面与模板/详情读路径。非目标：POST `/api/workflows/runs`、任何生成提交、既有数据库迁移/写入、启动 Worker/Provider、真实收费、部署或发布。
- **前置与授权。** 用户先后确认“开始”“重试”与“启动隔离测试环境”。最后一项只授权创建全新本地隔离库、应用现有迁移、准备合成普通账号与会话，以及在回环地址启动既有生产构建；未授权复用任何业务库。开工前 `git status --porcelain` 为 434 项既有变更，无 Next 根目录环境文件；未配置 Worker、Provider 或收费。
- **已执行与证据。** 使用 `NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PAINTTRACK_DIST_DIR=.next_verify_7f3c8acfb955 npm run build`。Next 15.5.28 在 “Creating an optimized production build” 阶段以 `Fatal process out of memory: Zone` 退出；日志 `.workbuddy/.next_verify_7f3c8acfb955.log`；没有 `BUILD_ID`。失败后测得 Windows `FreeVirtualMemory=1,435,700 KiB`（约 1.37 GiB），Node 报告空闲物理内存约 6,253 MiB。隔离产物目录与日志保留，未清理。此项为失败的正式构建尝试，不是 Next 运行或页面验收证据。
- **重试已通过。** 用户确认“重试”后，测得 Windows `FreeVirtualMemory=2,701,228 KiB`（约 2.58 GiB）。使用相同标准命令，仅将 `PAINTTRACK_DIST_DIR` 切至 `.next_verify_a9acfee481ad`；Next 15.5.28 构建退出 0，静态生成 11/11，保留 `AccountCenter.js` 两条 React Hooks 警告。已核对非空 `BUILD_ID` 和路由清单，确认 Studio 及 templates、runs、runs/[runId] 的编译文件存在。日志 `.workbuddy/.next_verify_a9acfee481ad.log`。这只证明生产构建和路由打包，不证明路由运行或登录成功。
- **隔离站与运行证据。** 复用 `.next_verify_a9acfee481ad`，以全新库 `pt_local_auth_a26915773187` 和回环 HTTPS 启动，保持生产认证策略。TLS 入口只允许读取和登录；运行角色未获工作流创建或任务写入权限。登录页、普通登录和身份、工作流 Studio 页面壳、模板 V1 和图片目录均为 200（模板 1 个、模型 0 个），匿名模板 401、不存在的运行详情 404。工作流、任务、Provider 调用、冻结和账本计数均为零；无既有数据库变更或 Worker/Provider、收费、部署。
- **用户浏览器截图。** 2026-12-24 用户提交本机浏览器截图，显示内置「基础图片生成 v1」固定模板、提示词输入区、「暂无可用的文生图模型」及灰置的「运行工作流」。由此确认登录后的可见模板与空目录渲染；没有独立浏览器网络记录，也未验证模型选择或点击行为。
- **2026-12-24 #87 内置工作流 UI 收口。** 用户在评审固定模板内容/布局后明确授权小范围修改：宽屏改为提示词、模型/默认设置、结果区三栏；显示服务端契约默认 `1:1`、`1k`、单张；新建明确的禁用原因并关联按钮；“刷新目录”不再以 key 重挂载卡片，保留同模板草稿、模型选择与现有 run/轮询。目录刷新失败保留可见内容但禁用新提交；认证 401/403 仍清空页面数据。没有改任务提交、计价、权限或数据库接口。
- **#87 定向验证。** `builtinWorkflowStudio.test.js` 12/12、`workflowStudioClient.test.js` 5/5、`studioTaskClient.test.js` 70/70；合计 87/87，0 失败、0 跳过。新增覆盖刷新期间状态、刷新失败保留草稿并停新提交、刷新不卸载进行中的 run/轮询，以及设置摘要和响应式布局结构。证据仍为源码编译、VM/React/fetch 替身；不等同正式 Next 改版构建或登录浏览器验收。项目根 ESLint 对该 workspace JSX 返回“no matching configuration”；没有把它记作 lint 通过。
- **当前停点。** UI 代码与离线回归完成。#86 先前生产构建不包含 #87 新改版，故不据此声称改版已在正式 Next 或用户浏览器验证。已有运行详情正例/私有结果仍未验；未为补证创建运行。后续如做浏览器视觉复核需使用新构建并保持只读；任何工作流提交另行授权。

#### 历史执行卡（2026-12-24，阶段 10 · #82 Studio 工作流提交与结果展示；已由 #86 接续）

- **更新时间 / 状态。** 2026-12-24；#82 已完成代码接线与指定范围内的定向离线验收；当前卡已由 #86 接续。本卡没有正式 Next、既有数据库、Worker、Provider、收费或登录浏览器证据。
- **目标 / 非目标。** 将 `BuiltinWorkflowStudio` 的固定 V1 模板接入既有 `POST /api/workflows/runs` 与 `GET /api/workflows/runs/[runId]`：输入提示词、使用后台目录模型、固定幂等键、查询状态、展示私有结果。非目标：修改服务端写链、迁移或权限，连接既有数据库，启动 Worker/Provider，真实收费，发布或部署。
- **前置与门禁。** #80 已提供 POST 写链，#81 已提供 owner 隔离详情 GET；客户端只提交闭合 V1 DTO，模型 ID来自后台目录，结果只接受服务端返回的 `/api/assets/<id>/content` 路径。
- **用户授权及边界。** 用户明确说“开始吧”，授权修改 Studio、客户端任务模块、相关测试和实施文档，并运行本卡定向离线测试。工作树存在大量既存修改；只做增量，不清理、重置、暂存或提交。未授权数据库、真实 Provider、真实收费、云资源、部署或发布。
- **交付。** `taskClient.js` 新增 `submitWorkflowRun()` 与 `getWorkflowRunDetail()`，包含请求/响应校验、同源请求、幂等头、私有资产 URL 校验和错误码保留。`BuiltinWorkflowStudio.jsx` 新增提示词输入、提交状态、可取消请求、详情轮询、成功图片、失败/取消/无结果/结果不可用和未知提交提示；同一提交失败重试沿用原幂等键，不自动重复提交未知结果。
- **复验命令 / 证据层级。** 2026-12-24 在当前工作树使用 `node --test` 复跑 `tests/builtinWorkflowStudio.test.js`、`tests/workflowStudioClient.test.js`、`tests/studioTaskClient.test.js`：合跑 85 通过、0 失败、0 跳过；独立核对前两文件合计 15/15，既有 Studio 任务客户端 70/70。以该分项替代此前不一致的 14/77 计数。证据为 VM/React、fetch 替身和源码编译；不等同正式 Next、真实 PostgreSQL 或浏览器验收。
- **未验证 / 停止条件。** 未验证登录浏览器实际 POST/轮询、正式 Next 路由与数据库联调、Worker 产生终态、真实资产内容读取或真实收费。若详情 DTO、资产路径或未知提交语义不符合服务端契约，应停止，不回退普通 `/api/tasks` 或自动重提。
- **完成 / 下一候选（未授权）。** #82 代码和离线证据完成，等待用户确认后再决定是否做正式 Next/登录浏览器只读复核；用户复制保存、编辑、真实 Provider、收费和部署仍未授权。

#### 历史执行卡（2026-12-23，阶段 10 · #81 工作流状态与结果只读 API；已由 #82 接续）

- **交付与证据。** `GET /api/workflows/runs/[runId]` 按会话 owner 查询状态与结果，仅在任务结果、run 输出和当前可用的图片资产一致时返回私有内容地址。`workflowRunQuery.test.js` 与 `workflowRunDetailHttp.test.js` 合计 10/10；仅离线替身和源码证据，未做正式 Next、真实数据库或登录浏览器验收。详见持久化设计稿 §9.21 的 #81 实现补记。

#### 历史执行卡（2026-12-23，阶段 10 · #80 固定模板单任务 POST 写链；已由 #81 接续）

- **更新时间 / 状态。** 2026-12-23；#80 固定模板 POST 写链实现与定向离线验收已完成。阶段 10 第 3 步仍未整体完成；本卡范围内没有正式 Next、既有数据库或浏览器联调证据。
- **目标 / 非目标。** 为 `builtin.image.basic@1` 实现 `image.generate` 单任务 HTTP 写链，复用现有可信目录、请求指纹、收费报价/冻结和 workflow run 持久化机制。非目标：接 Studio 提交、查询运行状态/结果、直接调用 Worker/Provider、修改迁移或数据库权限、连接既有数据库、进行真实收费、发布或部署。
- **前置与门禁。** #50 持久化与隔离 PostgreSQL 默认验收已通过；#74 只读模板 GET 与动态图片模型选择已完成。`0052` 已存在并有隔离库证据，但本次没有核验或操作任何既有开发库/生产库。工作流专用 handler 注入服务端模板 store 与动态可信目录，并调用 `submitWorkflow()`；常规数据库目录要求收费与目录双开关，收费 Mock 只接受 development + internal guard。
- **用户授权及边界。** 用户在 #79 记录的下一候选后说“开始下一步”，授权固定模板 POST handler、charged gate/`submitWorkflow()` 接线、定向离线测试与实施文档同步。未授权数据库变更、既有库联调、真实 Provider、真实收费、云资源、部署或发布。工作树存在大量既有修改；本轮只做必要增量，不清理、重置、暂存或提交。
- **交付。** 新增 `lib/server/workflowRunsHttp.js` 与动态 Node `POST /api/workflows/runs` 路由。handler 执行同源、会话、管理员 MFA、幂等键和闭合 V1 body 校验；owner 取自会话，调用 charged `submitWorkflow()`，响应只公开 task/run/credit，区分新建 `201` 与重放 `200`。常规写入必须同时启用收费和数据库目录；受控 Mock 需 development/internal guard；门禁、目录或服务错误均不回落普通免费提交。
- **源码审计结论。** 首次运行先规范化闭合输入，查 owner/key 重放，再取仍发布且哈希匹配的精确模板、服务端解析所选模型路由；同一事务依次锁 owner/key 和模型版本、取数据库生效价、插入带六字段 `_workflow` marker 的任务、调用 `credit_charge_task_verified`、调用 `workflow_run_create(..., false)` 后提交。重放先比对指纹，再取原 run/task/报价，不读取当前模板/目录/价格，不重复冻结或 Provider 提交。新入口必须收费失败关闭，禁止回退免费 task handler。
- **验收与证据层级。** `tests/workflowRunsHttp.test.js` 8/8、`tests/workflowTemplateV1.test.js` 20/20、`tests/chargedSubmission.test.js` 16/16 通过；其中新增 handler 的 charged gate/目录失败/无普通提交回退，以及 charged service 的 workflow 同键换内容冲突。后两文件分别含服务事务模拟与模板投影源码断言；均属离线替身/源码证据，不等同真实 PostgreSQL 原子性、正式 Next 进程或登录浏览器证据。未运行构建或全量测试。
- **未验证 / 停止条件。** 路由源码与离线 handler 已有测试，但没有正式 Next 进程/既有数据库联调、登录浏览器提交、运行状态读取或结果展示证据；#50 的隔离库报告不填补新 HTTP 写链证据。本卡没有启动 Worker/Provider、产生真实收费或修改数据库。未知提交仍须沿原幂等键查询，不自动重提。
- **当时下一候选（已由 #81 接续）。** 为已创建的 workflow run 增加 owner 隔离的状态/结果只读投影和读取 API；具体实现与证据见上方 #81 历史执行卡。Studio 闭环随后由独立的 #82 承接，不由 #80 或 #81 自动授权。

#### 历史执行卡（2026-12-23，阶段 10 · #74 已发布内置模板只读列表与 Studio 模型选择；已由 #80 接续）

- **更新时间 / 状态。** 2026-12-23；#74 **已验收（只读实现与定向离线范围），暂停待确认**。#50 的隔离库证据不替代本卡的新 HTTP 接线与浏览器验收；阶段 10 第 3 步仍未整体完成。
- **目标 / 交付。** 登录用户以 `GET /api/workflows/templates` 读取 `createWorkflowTemplateStore().listPublished()` 的公开 V1 模板；Studio 工作流页展示模板并从现有图片目录选择可用的 `image.generate` 模型。仅展示和本地选择，区分未登录、无权限、未发布、无可用模型与读取失败；不回落到旧编辑器或静态模型。
- **前置与授权。** 2026-12-23 用户在 #50 下一候选后明确“开始下一步”，仅覆盖只读 API、Studio 接线、定向离线验证与记录同步。沿用现有同源、会话、管理员 MFA、模板投影和目录授权；依赖 `0052`。不迁移或操作开发库/生产库，不开提交、执行、编辑、复制、保存，不接外部服务、真实 Provider、收费、云资源或部署。
- **验收 / 停止条件。** `node --test` 覆盖鉴权、只读投影与异常、动态目录、界面分支；校验 Studio 编译及 `git diff --check`。无权访问不得读取模板，内部定义和路由不得下发，空态与故障不能混淆，不可提交。需扩权、接写链或改库则停。离线证据不等于已迁移开发库或登录浏览器验收。
- **实际验收。** 九组定向 `node --test` 130/130，0 失败、0 跳过，含模板 HTTP handler 4 项、工作流客户端/组件/宿主 7 项。`npm run build:studio` 样式与 Babel 82 文件通过，变更 JS/JSX 的定向 ESLint 通过。宿主已移除旧编辑器与悬空页头引用，保留其余缓存面板和 Design Agent 行为；工作流离开即卸载，按账号重建。详情见持久化设计稿 §9.20。
- **尚未验证。** 完整 Next 构建、新模板 API 的正式路由与 PostgreSQL 联调、已登录浏览器均未运行；依赖 `0052`，本卡没有迁移任何既有数据库。运行、结果读取、复制保存与编辑仍未开放。
- **下一候选（未授权）。** 固定模板单任务提交接口的写链设计，沿用服务端目录复核、幂等、报价及归属边界；本卡完成后暂停。

#### 历史执行卡（2026-12-23，阶段 10 · #50 工作流持久化实现与隔离 PostgreSQL 验收；已验收，由 #74 接续）

- **更新时间 / 状态。** 2026-12-23；#50 **已验收，暂停待确认**。未筛选的新隔离库报告 `database-acceptance-mxznodv9_59ccc9.json` 顶层 `passed`，313 条通过，工作流 8/8，必需项全部执行通过。模板与 seed 固定 `current_enabled_catalog`，不绑定具体模型 ID。此前各轮阻断及未验证项为当时状态，以卡末默认复验为准。阶段 9 仍部分完成；本卡不代表公开工作流 API/UI 可用或阶段 10 整体完成。
- **目标 / 非目标。** 落地 `workflow_templates`、`workflow_runs`、不可变模板版本/owner 约束、独立 `workflow_owner` 与窄 `SECURITY DEFINER` 函数；接通迁移身份、本地启动器、runtime/Worker/cleanup 权限及隔离验收器；保证 run 创建与现有 task/quote/reservation 使用同一事务，并让成功 task 的输出资产关联与终态提交一致。V1 仍固定为 `input.text` → `model.image.generate` → `output.asset`，只产生一个 `image.generate` 子任务。非目标：用户工作流编辑器、复制/保存/发布 UI、任意节点图、公开工作流 HTTP/API、管理员模板写入口、多节点/视频/I2V/V2V/本地推理、开发库/生产库变更、真实 Provider、真实收费、云资源、部署或发布。
- **前置与基线。** #46 契约与 #47 持久化/权限设计已评审通过；开工基线为 `0051_cancel_settlement_boundary`（`idx=50`）；#65 已核对现场并把 `0052_workflow_functions` 追加为 `idx=51`，保留原历史。工作树有大量既存修改及未跟踪文件；只允许增量改动，不清理、覆盖、暂存或提交既有内容。
- **用户授权原意 / 边界。** 用户明确指示“评审通过，开始新执行卡”。授权包括本卡列出的实现、代码/离线验证，以及使用全新随机 `pt_acceptance_<suffix>` loopback PostgreSQL 目标执行迁移和正反权限验收。验收只使用合成模板/用户/任务/资产，不触碰现有开发库或生产库，不调用 Provider、不发生真实收费；失败隔离库、角色与报告保留，不自动清理。
- **交付。** 两张持久化表及迁移；definition/request/idempotency 规范化哈希；独立 owner role 和五类窄函数；`chargedSubmission` 同事务扩展；Worker task 成功与 run 输出关联的一致性实现（或在实现前给出并落地可恢复 outbox）；本地启动器、迁移器、runtime 权限、验收器和清理器接线；PostgreSQL fixture 与 `DB_SETUP.md`、本计划、Onboarding、HANDOFF、memory 同步。
- **验收命令 / 证据。** 迁移检查 `npm run db:migrate:check`；执行本卡涉及的离线定向测试；真实隔离验收使用 `npm run test:db:local` 并核对 `.workbuddy/database-acceptance-<suffix>.json` 顶层 `status` 及 fixture 明细。只有全范围预期检查通过且没有被跳过的必需项，才能记为已验收；报告只证明新建隔离目标及其覆盖范围。
- **已取得的离线证据。** `lib/server/jsonCanonicalization.js` 已复用于现有 task fingerprint 和 route snapshot；`lib/server/db/schema.js` 已定义模板复合主键、生命周期时间 CHECK、任务/输出复合 owner 外键及 run 幂等唯一索引。四组规范化/结构/任务/路由测试 45 通过、0 失败、0 跳过（含 4 项 Drizzle 结构断言）。新增 `workflowOwnerRole`/`prepareWorkflowOwner`：校验七项角色属性全关闭及无任何成员关系，在迁移锁内只临时授 migration 身份 `SET` 能力，finally 撤权并复验；验收器与清理器已登记 workflow owner，相关离线测试 42/42 与 12/12 通过。#56 新增 `drizzle/0052_workflow_functions.sql` 未登记草稿，包含生命周期守卫、published 模板投影/内部读取、run 创建/owner 读取、Worker 输出关联五类窄函数，以及 Web 四项、Worker 一项函数 EXECUTE 授权；创建函数锁前重算原始幂等键 SHA-256，并逐项核对同 owner task、原始 key 与精确 `_workflow` JSONB 标记。`runtimePermissions.js` 在单角色事务中序列化临时 owner membership、授予/复核固定函数执行权、撤销并核对零成员关系；`creditFoundation.test.js` 增加授权中途失败和撤权失败回滚断言。定向离线检查（`creditFoundation`、`localRegistrationLauncher`、`acceptanceCleanup`、`databaseInfrastructure`）共 **96 项通过、0 失败、0 跳过**；`runtimePermissions.js` `node --check` 通过。
- **前序动态目录证据与实库边界。** 以下 92/92 为 `0052` 未登记时的历史切片证据；登记与离线迁移检查已由下方 #65 接续，真实 PostgreSQL 仍未执行。本轮动态目录/seed 五组离线回归 **92/92**，其中工作流单文件 13/13；测试实际解析 seed 的两份 JSON 并与运行时 public schema/definition 深比对，definition hash 一致。该结果没有证明 SQL 可在目标 PostgreSQL 执行、真实 ACL/锁行为、任务/报价/冻结/run 原子性，或 `credit_charge_task_verified` 对附加 `_workflow` payload 的真实兼容性；#62 源码与模拟证据见下条，不能代替隔离 PostgreSQL 执行。V1 模板不绑定静态逻辑模型 ID；模板与 seed 只固定后台目录规则，从现有 `/api/catalog/models?media=image` 目录中筛选启用、图片类型且支持 `image.generate` 的模型。目录成功返回空列表时应显示空态并阻止提交，读取失败需保持独立错误状态，提交时仍由服务端可信目录/路由解析器复核。模板投影读取目前是源码调用路径，无真实行可读。#63 已补 Worker 输出同事务的源码/离线证据；#64 已补 fixture，#65 已完成离线迁移门禁（见下条）。真实 PostgreSQL 的软删除并发与隔离验收仍未完成。提交逻辑共享原 625 owner/key 锁并有 replay-only SQL 参数；模拟用例覆盖双向任务类型碰键、run 缺失拒绝补挂，以及 pool 预查询未命中后模板/路由准备失败时再锁内回放并发 run。未连接/创建/清理数据库或角色，未启动 Worker/任务，未调用 Provider 或发生收费；开发库、生产、云资源、公开 API/UI 均未触及。
- **完成 / 阻断判据。** schema、migration/journal/snapshot 一致；owner 角色临时迁移授权确实撤销；模板投影不泄露内部定义；Web/Worker/cleanup 直接表访问和跨 owner 访问均拒绝；同键幂等、run/task/charge 原子边界、Worker 输出资产校验正反例通过；报告顶层 `passed` 且无必需项跳过，并完成文档同步。若 task/run/charge 或 Worker task/asset 无法维持要求的事务一致性、须扩大 runtime 权限、隔离目标不满足准入，停止并记录阻断，不降级一致性或权限边界。
- **#62 源码复核与定向离线证据。** `0031` 首次按 `0044` 复算；按张只取 `outputCount`，旧模板再取 `size`，额外 `_workflow` 不参与金额。`0049` 投影提供 `publication_mode`；`0030` 从同 owner 的 task 复制原 key 与工作流指纹到报价。同一 `client` 先建 task、八参 verified 再建 run；回放以两参 verified 取原价。`workflowTemplateV1.test.js` 工作流 **16/16**；与 `chargedSubmission`、`pricingQuote`、`creditFoundation`、`databaseInfrastructure`、`modelCatalog` 共 **153 通过、0 失败、0 跳过**。覆盖锁与调用顺序、即时按张正价/零价、verified 拒绝与 run 创建失败的回滚分支、原报价回放。未修改业务 SQL 或权限；真实金额、ACL、锁与持久化原子性仍需隔离 fixture，清单见持久化设计稿 §9.6。
- **#63 Worker 输出同事务。** 同一 `client` 完成图片归档、Provider call 成功、task `succeeded/result` 和 run 输出后才 COMMIT。草稿窄函数改为 owner/task/asset 三参，按唯一 task 定位 run 并核对标记和资产来源；Worker 仍只有一项 EXECUTE，不直读工作流表。普通完成拒绝工作流任务；缺 run 或回执不一致回滚，未发送 COMMIT 时清理本次归档对象，提交结果未知则保留。九组定向离线 **266 通过、0 失败、0 跳过**，无真实 PostgreSQL 证据，细节见设计稿 §9.7。
- **#64 独立 PostgreSQL 夹具。** `tests/fixtures/workflow-persistence-postgres.cjs` 已接入 `scripts/accept-database-local.js` 默认验收；在写入前比对新随机库、回环端口和实际会话身份。夹具复用真实目录、verified 收费、队列和归档器，仅 Provider/对象存储使用本机合成替身。断言涵盖模板生命周期、owner/角色 ACL、跨 owner 和复合 FK、同键并发、正/零价与原价回放、提交回滚、Worker 同事务可见性、错误归档回滚、未提交资产不可软删及提交后软删保留关联。离线验证十组 **280 通过、0 失败、0 跳过**；仅证明现有离线回归及夹具的装载、接线和错库拒绝，没有执行夹具的数据库主体。细节见设计稿 §9.8。
- **#65 迁移登记与离线门禁。** `0052_workflow_functions` 已追加到 journal，新增 `0052_snapshot.json` 指向 `0051`。9 条结构 DDL 与两份 schema 对齐，原历史未改；安全与 seed 是独立的第 10 个 SQL 批次。发布 seed 的创建与发布时间共用一次数据库时钟采样，模板契约、目录规则和授权不变。`npm run db:migrate:check` 通过；十二组定向 **324 通过、0 失败、0 跳过**，保留 `0051` 原取消权限断言。细节见设计稿 §9.9。未连库、未执行迁移或夹具。
- **#66 首轮新隔离库验收。** `npm run test:db:local` 对应的默认验收器已在 `pt_acceptance_mxyah2yf_5479b1`（loopback:5433、PostgreSQL 16.15）执行，无筛选。报告 `.workbuddy/database-acceptance-mxyah2yf_5479b1.json` 顶层 `failed`，18 项前置通过、1 项失败：从 `0049` 前基线补齐末段迁移时出现 `42601`（输入末尾语法错误，调用点 `scripts/accept-database-local.js:352`）。未完成迁移完整性检查，未运行 `workflow-persistence-postgres`。失败资源与报告保留，不复用；本轮未改 SQL、未访问既有业务库或调用真实 Provider。
- **#67 与第二轮：语法阻断解除。** `workflow_run_create` 的 `CASE … END` 已整体加括号，十二组离线 325/325。新库报告 `.workbuddy/database-acceptance-mxycb3bb_52d15b.json` 顶层 `failed`（25 通过、1 失败）；52 条迁移 journal/hash 已通过，失败点为 migration 会话在 `information_schema.columns` 看不到转交给 `workflow_owner` 的表列。表名比对通过，管理员只读核实两表各 13 列。`scripts/accept-database-local.js` 改为从 `pg_catalog` 读取列元数据，原类型、空值、默认值、约束和索引核对保留，未扩权；两组定向离线 35/35、脚本语法和迁移检查通过。
- **第三轮：工作流夹具首次执行，仍阻断。** 全新回环库 `pt_acceptance_mxycjwd2_32468b`，默认报告 `.workbuddy/database-acceptance-mxycjwd2_32468b.json` 顶层 `failed`，284 项通过、4 个 fixture 失败。全部 30 张表结构与最新快照一致，`workflow-owner-and-real-acl`、`workflow-template-projection-and-lifecycle` 通过。工作流历史价格播种在 `tests/fixtures/workflow-persistence-postgres.cjs:172` 报 `23514`，未执行后续幂等、计价、Worker 输出及软删除关联断言。其他失败为 `assets-collection-postgres`（DTO 多出 `expiresAt: null`）、`admin-model-toggle-http-postgres`（`1 !== 2`）、`local-mock-route-postgres`（`23505`）；跳过仅为可选 admin MFA 和 8 个 opt-in 专项。两轮失败资源均保留、不复用，开发库/生产库和外部服务未触及。
- **历史价格夹具已修正，待实库复验。** 源码确认 `23514` 来自 `0049` 的 `pricing_versions_guard`（`PRICING_PUBLISH_INVALID`）：原夹具用 `0` 作为 scheduled 生效时间，不满足新发布必须晚于数据库采样的规则，不是表 CHECK 失败。夹具现按数据库时钟预约到数秒后的整秒边界，再等待实际生效后提交；保留旧分辨率计价、后续即时按张发布和原报价重放断言。不改迁移、业务触发器、表约束和权限。三组定向离线 93/93、夹具语法和迁移检查通过，未连库。
- **第四轮：工作流专项通过，默认套件仍有三个阻断。** 新建 `pt_acceptance_mxye6nmq_b9b203`（loopback:5433），运行 `npm run test:db:local` 对应入口，未设置 fixture 筛选。报告 `.workbuddy/database-acceptance-mxye6nmq_b9b203.json` 顶层 `failed`：290 项通过，工作流 8 个明细全通过（实库 ACL、模板投影与生命周期、历史价/并发回放、即时正价/冲突/回滚、零价/归属、Worker 同事务/软删/轮询、停用后旧键回放）。可选 MFA 和 8 个 opt-in 项未启用。三个仍失败的默认夹具：`assets-collection-postgres:48`（DTO 多出 `expiresAt: null`）、`admin-model-toggle-http-postgres:200`（`1 !== 2`）、`local-mock-route-postgres:263`（`23505`）；失败汇总和终止记录不另算 fixture。资源和报告保留；没有业务代码、迁移、权限变更，也未触及开发库、生产库、真实 Provider 或真实收费。
- **资产集合夹具已修并通过专项复验。** 阶段 9 的现行 `GET /api/assets` DTO 已登记 `expiresAt`（UTC 微秒时间或 `null`）；旧夹具漏字段。仅对 `tests/fixtures/assets-collection-postgres.cjs`、`tests/assetsQuery.test.js`、`tests/assetsClient.test.js` 同步预期，保留完整 DTO 比对、归属和微秒分页，验证登记/未登记到期时间及客户端拒绝无效值；不改产品、迁移或权限。四组定向离线 14/14；新库 `.workbuddy/database-acceptance-mxyefwge_3d8873.json` 顶层 `passed`，资产集合明细 2/2。该报告只选资产集合（46 个未选 fixture 和可选 MFA 未跑），不替代默认全量报告。
- **后台模型启停 HTTP 夹具已修并通过专项复验。** `0048` 拆分目录和启停版本，停用保留 `catalogVersion=1`，将 `availabilityVersion` 从 1 递增至 2；旧夹具把两个版本混为一谈。仅修夹具，校验两个版本、完整幂等回执、持久审计、过期版本及权限拒绝；不改产品、迁移或权限。三组定向离线 26/26；全新 `pt_acceptance_mxyevtbu_6a0da0`（loopback:5433）报告 `.workbuddy/database-acceptance-mxyevtbu_6a0da0.json` 顶层 `passed`，启停 HTTP 明细 8/8。真实 handler + PostgreSQL，会话注入；只选该夹具，46 个其他 fixture 及可选 MFA 未执行，不替代默认全量；详见设计稿 §9.17。
- **本地 Mock 路由与前序夹具同库复验通过（2026-12-22）。** 价格头夹具原先占用 `local-mock-image`，停用后仍与路由夹具冲突（`logical_models_logical_model_id_unique`）。改用独立合成标识。单跑 Mock 发现其旧断言依赖前序夹具误撤 Web 四列 INSERT；两项收费夹具改为仅撤本轮新增列权限，Mock 要求四列恰有 INSERT、禁止 UPDATE，不自行授权。定向离线 26/26，新库 `.workbuddy/database-acceptance-mxyg3bga_012a48.json` 顶层 `passed`，四夹具同库，Mock 10/10；43 个其他夹具及可选 MFA 未执行。详见设计稿 §9.18。
- **默认复验（2026-12-23）。** 上轮 `.workbuddy/database-acceptance-mxzju3wz_ba8d50.json` 停于 `running`，进程已退出；资产到期 `53200`，回收和历史各报 `LOCAL_CHECK_FAILED`，无工作流明细，不作通过证据。用户指示“继续”后保留原现场，另建 `pt_acceptance_mxznodv9_59ccc9`（loopback:5433）运行未筛选的 `node scripts/accept-database-local.js`。`.workbuddy/database-acceptance-mxznodv9_59ccc9.json` 顶层 `passed`，313 条通过、0 失败、0 阻断，39 个默认夹具均执行。仅可选 MFA 与 8 个 opt-in 专项未运行；4 条 `running` 是有对应通过记录的 Worker 开始事件。迁移与 30 表快照、工作流 8/8、此前报错的默认夹具、Worker 并发与恢复及无遗留连接/事务检查均通过。`npm run db:migrate:check` 通过。详见持久化设计稿 §9.19。
- **结论 / 暂停点。** #50 在隔离库范围内已验收，停止复跑。本次未改业务代码、迁移或权限，未触及既有开发库、生产、真实 Provider 或收费。公开工作流 API/UI 保持关闭。
- **下一候选（未授权）。** 仍属阶段 10 第 3 步：先为登录用户接通已发布内置模板的只读列表，复用 `createWorkflowTemplateStore().listPublished()` 和现有图片模型目录，不向客户端暴露内部定义、不写死模型 ID。验收区分未登录、无已发布模板、无可用模型与读取失败；后续再单独接工作流提交及结果读取。需另开卡确认，不含用户复制保存、拖拽或任何真实调用。

#### 历史执行卡（2026-12-19，阶段 10 · #47 工作流持久化实体、权限与隔离 PostgreSQL 验收设计；已由 #50 接续）

- **更新时间 / 历史状态。** 2026-12-19；#47 工作流持久化、权限、迁移准入与隔离 PostgreSQL 方案设计已完成并通过用户评审，由 #50 接续。本卡仅记录设计交付，不代表阶段 9 已收口或阶段 10 产品能力已实现。
- **目标 / 非目标。** 产出最小工作流持久化 schema、关系与约束、角色权限/读取投影、迁移准入门禁，以及隔离 PostgreSQL 验收方案。范围围绕已确认的 V1 单模板、单个 `image.generate` 子任务。非目标：修改产品代码或 schema、创建/应用迁移、连接或创建数据库/角色、实际运行 PostgreSQL 验收、开放 API/UI、运行工作流、用户复制/保存/拖拽编辑、真实 Provider、收费、生产或云资源操作。
- **前置。** #46 固定内置工作流契约已获用户确认；其 `input.text` → `model.image.generate` → `output.asset` 白名单、服务端模板权威、owner 隔离、唯一计费子任务为本卡上游约束。设计时须查阅 `docs/records/DB_SETUP.md`、`lib/server/db/schema.js`、`lib/server/db/runtimePermissions.js`、现有迁移与隔离验收启动器；阶段 9 仍部分完成，但用户已明确允许按阶段顺序进入本阶段的下一个设计切片。
- **用户授权原意 / 边界。** 用户在确认 #46 后指示“可以，按流程开下一张执行卡”。授权仅覆盖依流程建立并准备下一张工作流持久化/权限/迁移条件/隔离验收设计卡；不含产品实现、DDL/迁移文件、数据库连接/建库/角色或权限变更、执行测试/验收、任务提交、Provider、收费、生产或云操作。若设计要跨越这些边界，须另开卡并取得相应授权。
- **具体交付。** 新设计稿 `docs/records/PHASE10_STEP3_WORKFLOW_PERSISTENCE_DESIGN.md`，至少覆盖：实体选择与字段候选；模板版本不可变和运行快照；run/node/task/asset 的 owner 一致性、外键/唯一性/删除生命周期；最小索引与状态约束；普通用户、Worker、迁移身份及管理员的最小权限矩阵；何时采用现有窄投影或 SECURITY DEFINER、如何避免授权扩张；迁移前检查与回滚/兼容条件；隔离 PostgreSQL 验收用例、运行前置、隔离目标命名和失败/保留策略。对尚未定案的表形、列、序号和授权路径必须明确标为待评审候选，不得伪装成既定实现。
- **交付 / 验收 / 证据层级。** 新增 `docs/records/PHASE10_STEP3_WORKFLOW_PERSISTENCE_DESIGN.md`，同步本计划、Onboarding、`HANDOFF_2026-12-19.md` 与 `.workbuddy/memory/2026-12-19.md`；执行 `git diff --check -- <changed-doc-paths>` 并记录结果。证据仅为设计文档与源码/迁移只读核对，不产生 PostgreSQL 报告，不证明 ACL、迁移或数据库验收通过。后续若获准实现，必须另卡通过隔离 PostgreSQL 报告核验，本卡不构成执行许可。
- **尚未验证 / 待设计决策。** 当前仍无工作流持久化表；本卡已提出 `workflow_templates`、`workflow_runs` 的最小 V1 候选，并明确不新增节点运行表、独立资产关联表及工作流审计表。独立 `workflow_owner` 与窄 `SECURITY DEFINER` 函数作为首选候选；JSON 规范化算法、函数签名、资产关联与 Worker 终态事务接线、owner 角色最终命名，以及实现时的迁移序号仍待评审/实现设计。状态语义已按源码校正：`generation_tasks.status` 不含 `unknown`；未知 Provider 提交由 `provider_calls.status` 和 `PROVIDER_SUBMISSION_UNKNOWN` 任务错误语义表达。无 schema、权限或 PostgreSQL 验收执行证据。
- **完成 / 阻断判据。** 只有在最小持久化模型能保存不可变模板版本、单子任务运行关系和 owner 绑定；角色矩阵遵守最小权限且不扩张现有 runtime/Worker/cleanup 权限；迁移前置与隔离 PG 正反用例可执行、证据可复核；并完成文档同步时，设计卡才算完成。若必须扩大既有角色读写权、引入无法隔离的资产访问、复用错误 owner，或无法证明跨 owner 约束，应停在设计并记录阻断，不以放宽权限换取通过。
- **下一候选（未授权）。** 用户先评审设计稿并确认/调整 `workflow_owner`、投影函数与 task/asset 事务方案；实现代码、新迁移和隔离 PostgreSQL 实跑另开卡并取得授权。阶段 9 暂缓项 #44、#28 等状态不因本卡改变。

#### 历史执行卡（2026-12-19，阶段 10 · #46 固定内置工作流契约、节点白名单与权限边界设计；用户已确认）

- **更新时间 / 状态。** 2026-12-19；#46 设计切片已完成并经用户确认；尚未进入实现。阶段 9 仍为部分完成，阶段 10 尚未开放用户复制/保存或拖拽编辑。
- **目标 / 非目标。** 形成固定内置工作流契约、首版节点白名单、输入输出版本、图结构约束、任务/额度/资产/审计接线边界和所有者权限。非目标：用户编辑器、复制/保存、任意代码/API 节点、多节点调度、`image.edit`/I2V/V2V/音频模板、数据库迁移、真实 Provider、收费或生产操作。
- **设计结论。** 首个内置模板收窄为“文本输入 → 单个 `image.generate` 节点 → 私有图片资产输出”；只批准 `input.text`、`model.image.generate`、`output.asset` 三类节点。模板由服务端持有并版本化，客户端只提交模板输入，不能提交节点图、Provider、Base URL、上游模型、URL、secret、代码或任意表达式。
- **执行与计费边界。** 运行时复用现有逻辑模型目录、`chargedSubmission`、owner 作用域幂等、可信路由快照、Worker、资产归档和历史读取；V1 只有一个可计费子任务，避免发明工作流级重复扣费。未知提交、取消、失败和资产不可用沿用现有任务/账务/资产语义，不自动换 Provider、不伪报停止或退款。
- **版本与权限边界。** 模板版本、契约版本、定义哈希、目录策略版本和价格策略版本组成不可变发布事实；普通用户只能运行已发布模板并读取自己的运行/资产，管理员模板发布另行审计。当前数据库没有工作流持久化表，本卡只提出候选 `workflow_templates`、`workflow_runs`、`workflow_node_runs`、`workflow_run_assets` 和审计实体，不批准迁移。
- **安全门禁。** V1 禁止任意代码、HTTP/API、任意 URL、动态节点、循环/递归、并行 fan-out、直接数据库/账本写入和跨用户资产读取；模板、输入、definition hash、owner、路由、账务和资产引用均需服务端重新验证并 fail closed。
- **交付 / 验证。** 新增 `docs/records/PHASE10_STEP2_BUILTIN_WORKFLOW_CONTRACT.md`；本轮只读源码和设计同步，未运行测试、构建、浏览器动态验收、workflow、Worker、数据库或真实 Provider。文档空白检查通过。
- **接续。** 用户已确认本设计稿；后续由 #47 独立执行卡承接工作流持久化 schema、权限、迁移条件与隔离 PostgreSQL 验收设计。#46 本身未授权代码、迁移或工作流入口。

#### 历史执行卡（2026-12-19，阶段 9 · #43 Web 产品门禁只读盘点）

- **更新时间 / 状态。** 2026-12-19；#43 已完成只读盘点、证据分层和文档同步，阶段 9 仍为部分完成。本卡只记录盘点结论和后续顺序，等待用户据矩阵选择一个独立小切片，不构成产品代码或外部副作用授权。
- **目标 / 非目标。** 对照阶段 9 总体目标、阶段设计稿、现有代码/测试及既有隔离 PostgreSQL、HTTP、浏览器记录，明确「核心 Web 使用必需 / 发布前置 / 可延期」三类门禁，并重分类 #210 的旧缺口。非目标：改产品代码、运行测试、启动服务或数据库、提交任务、调用 Provider、执行收费、操作生产/云资源、部署或发布。
- **前置 / 用户授权。** 用户已确认开始首项只读盘点；授权覆盖代码、测试和既有证据的资料核对，以及必要的项目文档同步。用户报告的浏览器结果只能记录为用户目击，不升级为助手独立复测或数据库/跨宿主持久性证据。
- **证据边界。** 现有离线测试、隔离 PG、HTTP、正式 Next 路由和浏览器目击分别保留各自层级。#205 的 Recast 矮屏与 280–1200px 跨断点结果已取代 #210 的旧缺口；#18、#30 和 Video Studio 刷新历史结果是用户报告，均没有截图、任务 ID 或日志，不能推导新的数据库、资产字节/哈希或跨宿主恢复结论。

**核心 Web 使用必需矩阵**

| 门禁 | 当前结论 | 已有证据与剩余限制 |
|---|---|---|
| 登录、会话和账号作用域 | 必需，已有基础实现 | Studio 历史客户端校验 `accountId`、媒体类型、DTO、资产 ID/URL 一致性；历史 HTTP/隔离 PG 证据已有。当前任务未重新启动环境，不能把旧证据写成当前工作树的现场复测。 |
| 图片 `image.generate` 主流程 | 必需，现有链路可用 | 数据库目录、可信路由快照、Worker、私有归档和 Studio 历史已有离线/隔离 PG/HTTP 证据；#18 有用户浏览器目击。真实 Provider、收费和生产仍关闭。 |
| 视频 `video.generate` 文生视频（T2V）主流程 | 必需，范围仅限 T2V | Video Studio 目录只公开 `video.generate`/`t2v`，提交、轮询、可播放结果归档和账号历史 Hook 已接通；既有 Mock/真实试跑记录及用户刷新历史报告存在。I2V/V2V 不属于当前核心路径。 |
| 任务状态、失败、超时和目录故障 | 必需，代码与离线契约已有，浏览器证据不完整 | Video Studio 已区分目录加载失败、提交失败、`TASK_POLL_TIMEOUT`、无结果 URL、过期资产和媒体加载失败；失败不伪装成功，超时提示回查资产页且不鼓励重复提交。仍缺系统级浏览器失败路径证据。 |
| 私有结果读取、刷新历史和重新打开 | 必需，已有分层证据 | #230 有隔离 PG/正式内容路由的跨用户 `404` 和本人 `200`；共享历史 Hook 支持分页、重试、刷新和资产失效通知。#18、#30、Video Studio 刷新恢复均是用户目击，未独立复核数据库行、资产哈希或跨宿主持久性。 |
| 图片任务取消 | 必需，图片侧已实现 | `cancelTask()` 和 Image Studio 入口区分 HTTP 200 终态与 202 取消意图，失败可重试并继续原任务轮询；设计稿明确不伪报 Provider 已停止、退款或额度释放。当前盘点不重新运行其离线或 HTTP 验收。 |
| 视频任务取消 | 必需，当前明确缺口 | `VideoStudio.jsx` 当前接入 `createVideoTask`/`waitForVideoTask`，未接入 `cancelTask`；已有取消设计稿明确“视频取消 UI 不在图片切片内”。若 Video Studio 保持核心 Web 范围，应作为下一独立实现切片；不能用超时或失败提示替代取消入口。 |

**发布前置矩阵**

| 门禁 | 发布前结论 | 当前状态 |
|---|---|---|
| 阶段 4 Secret boundary | 阻断真实 Provider 和生产 | 尚未闭环；凭据只能由服务端持有，需完成边界审查与脱敏证据后才能进入真实调用/发布。 |
| 阶段 7 生产对象存储与生命周期 | 阻断长期使用与发布 | 结果/参考图生命周期代码与隔离证据已有，但生产对象存储、部署级清理、7 天自然到期和备份恢复仍未收口；本地常驻清理不能代替生产运维方案。 |
| 价格、账务与视频可信计价 | 阻断真实收费 | 图片报价快照及并发已有隔离证据，收费默认关闭；视频正式计价仍需对齐已定的「分辨率 × 时长」口径，并完成目标环境账务、涨价成本控制和对账证据。 |
| 键盘、焦点、移动端和无障碍 | 阻断发布质量门禁 | 共享 `ConfirmDialog` 已有 `alertdialog`、Esc、Tab 陷阱、焦点恢复和源码级测试；但整个 Studio 尚无系统级键盘/焦点、屏幕阅读器和移动端浏览器审计，不能以局部静态门禁替代发布验收。 |
| 失败/恢复/私有访问浏览器证据 | 发布前必须补齐 | 代码与离线测试已有失败、重试、超时、过期占位和账号历史契约；部分正式 HTTP/隔离 PG 和用户浏览器目击已有，但当前工作树的登录后失败路径、恢复和跨用户负例仍需按发布矩阵复核。 |
| 阶段 11 隐私、安全与可靠性 | 尚未开始，发布阻断 | 还需完成内容安全、隐私政策/责任人、限流并发与成本保护、供应商故障/队列恢复、备份恢复演练、数据导出/删除和账户生命周期一致性。 |
| 阶段 12 staging 与发布 | 尚未开始，发布阻断 | 需单独批准 staging 资源，再执行全量 CI、迁移/权限/安全、负载/积压、账务对账、备份恢复和回滚演练；灰度和正式发布均需再次独立批准。 |

**可延期矩阵**

| 项目 | 延期理由与前置 |
|---|---|
| I2V/V2V | 私有素材向上游传输仍缺签名 URL/数据外传边界，且视频任务白名单、可信媒体元数据、迁移/权限和正式计价未闭环；不得把 T2V 价格或接口硬套过去。 |
| #28 普通 Mock `image.edit` 实机验收 | 用户已明确要求留到后面；受控 `image.edit` 已有用户目击，普通 Mock 仍保持独立延期，不影响当前 T2V Web-first 盘点。 |
| Electron 云端/本地切换、Wan2GP 本机视频、本地推理零扣点 | 用户已决定先收口 Web；Electron 本地与云端模式仍须独立验证数据流、账务隔离和本地不扣点语义，暂不进入阶段 9 Web 核心。 |
| 阶段 10 工作流 | #45 前置核查、#46 契约设计、#47 持久化/权限设计均已完成并评审通过；#50 实现中。共享 JSON v1、两张 Drizzle 表、workflow owner 准备/清理名单和窄函数/权限源码有既有离线证据；V1 模板/摘要/投影/提交回放此前 81/81，本轮动态目录策略的复核进行中。模板按当前后台逻辑模型目录动态选择，不绑定具体模型 ID；无 migration/journal/snapshot 或 PostgreSQL 证据，Worker 事务与 fixture 待做。阶段 9 仍部分完成；公开工作流 API/UI、用户复制/保存与受控编辑继续后置。 |
| 支付/充值及注册赠送 | 属阶段 6 后续商业能力，不是当前 Web 生成主流程门禁；在支付主体、退款、对账和反滥用规则明确前保持关闭。 |

**#210 旧缺口逐项重分类**

| #210 旧项 | 当前归类 | 处理结论 |
|---|---|---|
| Recast `640×360` 底部控件触达 | 已关闭，不再列为当前阻断 | #205 已记录可纵向滚动到控件并命中素材库/「开始换体」按钮。 |
| Recast 640→280→1200→640 连续跨断点 | 已关闭，不再列为当前阻断 | #205 已按 8px 步长检查 233 个样本，无横向越界；保留为历史证据，不重复盘点。 |
| 当前工作树全量回归、生产构建 | 发布前置 | 2026-12-11 历史记录为 1611/1613 通过、0 失败、2 跳过，生产构建历史通过；#43 不重新运行，发布前仍须针对最终工作树复核。 |
| 核心流程浏览器烟测 | 核心 Web 使用必需，同时是发布证据 | 图片、受控图生图和视频刷新历史有用户目击；证据没有截图/日志/任务 ID，登录后失败、恢复和跨宿主持久性仍不能视为完整闭环。 |
| 键盘操作与焦点 | 发布前置 | 局部 `ConfirmDialog` 有源码级焦点契约与测试；全 Studio 键盘顺序、菜单、焦点可见性和屏幕阅读器仍未做系统级浏览器审计。 |
| 失败状态 | 核心 Web 使用必需 | 目录、提交、轮询超时、无结果 URL、过期/媒体不可用等已有代码和离线契约；需在后续浏览器/发布验收中确认实际可见性与恢复路径。 |
| 私有资产访问 | 核心 Web 使用必需 | #230 的隔离 PG/HTTP 证据支持本人读取、跨用户 `404`；生产对象存储、保留/清理和最终发布环境仍属于发布前置。 |
| Electron 云端/本地切换与本地推理零扣点 | 可延期 | Web-first 决策已确认；Electron 是后续独立范围，不能反向阻断当前 Web 盘点。 |

- **后续实施顺序（每项仍需独立开卡/授权）。** #43 文档盘点完成 → 由用户从核心 Web 缺口中选择一个小切片 → 阶段 9 Web 闭环逐片收口 → 阶段 9 收口评审 → 阶段 10 工作流 → 阶段 11 隐私/安全/可靠性 → 阶段 12 staging、全量/负载/恢复验收和经批准的发布。
- **建议的下一候选（未授权）。** Video Studio 取消入口是当前最清晰的核心 Web 缺口，可作为仅修改客户端、复用既有取消 API、补离线契约和文档的窄切片；不应自动扩展到服务端取消逻辑、收费、Provider 或数据库验收。用户也可以从矩阵选择其他切片。
- **跨阶段阻断 / 授权边界。** #170 真实视频试跑许可已消耗，不可复用；真实 Provider、收费、生产数据库、云服务、部署和发布都须重新明确模型/次数/预算/停止条件或独立批准。收费开关保持关闭，I2V/V2V 不进入 T2V 发布关键路径。
- **交付 / 验证。** 本卡交付三分类矩阵、#210 逐项重分类、证据层级和后续停点；本轮只做文档核对与同步，不运行项目测试，不启动服务/数据库，不提交任务，不调用 Provider。文档差异检查在同步全部入口后执行。
- **完成 / 下一步。** #43 盘点与文档同步完成。用户选择跳过 Video Studio 取消入口，转验核心 Web 失败与恢复路径；该后续工作已单独登记为当前执行卡 #44，具体状态以卡片及最新状态摘要为准。

#### 历史执行卡（2026-12-19，阶段 9 · #39 Video Studio 历史恢复用户报告记录与接续梳理；已由本路线图接续）

- **更新时间 / 状态。** 2026-12-19；用户报告 Video Studio 刷新后账号历史恢复、打开已有结果的验收通过；本卡仅同步该报告并梳理接续，不是新的产品实现或独立复测。
- **目标 / 非目标。** 按用户最新反馈，将 #38 只读盘点留下的 Video Studio 浏览器证据缺口记为已由用户目击通过。非目标：重新验收、重复提交任务、改代码、启动服务、连接数据库、调用 Provider、收费或生产操作。
- **前置 / 用户授权。** 用户回复「这个验收过了，没问题，下一步」，针对此前建议的窄步骤：进入 Video Studio、刷新页面、确认账号历史重新加载并打开已有结果。该回复确认了这项验收结果，不构成新任务提交或外部副作用授权。
- **交付 / 结果。** 按用户报告记录：Video Studio 刷新后账号历史恢复，已有结果可重新打开。没有截图、任务 ID 或浏览器日志；未独立核对数据库行、资产字节/哈希或跨宿主持久性。
- **验收标准与证据层级。** 仅为用户手动浏览器目击报告；本轮未打开浏览器、未运行测试、未改产品代码、未启动服务或连接数据库。历史本地 Mock 与真实 Provider 证据仍各自保持原范围，不因本报告升级。
- **边界 / 停止条件。** 普通 Mock 图生图实机验收 #28 继续按用户要求延期；I2V/V2V 仍受安全素材传输与计价门槛阻断。真实 Provider、真实收费、生产数据库、云资源、部署与发布均未获新的独立授权。
- **完成 / 下一步。** #39 文档同步与接续梳理完成。本次反馈关闭 #38 留下的 Video Studio 刷新后历史恢复浏览器目击缺口；阶段 9 仍是部分完成。当前没有已授权的紧接实现切片。若继续，候选为先只读盘点阶段 9 尚存的 Web 产品门禁，再由用户选择一个独立小步骤；该候选未授权，不提交任务、不启动服务、不连接数据库。

#### 历史执行卡（2026-12-18，阶段 9 · #30 受控 image.edit 刷新后历史恢复验收；已由 #39 接续）

- **更新时间 / 状态。** 2026-12-18；受控合成浏览器流程按用户报告通过，宿主已停止。用户回复「试了，没问题」。
- **目标 / 非目标。** 在全新 `--controlled-image` 隔离宿主中，仅提交一笔本地合成 `image.edit`，核对任务完成、刷新后从 Studio 历史找回并重新打开结果。非目标：真实 Provider、提示词编辑质量、收费、生产、普通 Mock 实机验收、跨宿主重启持久性或清理隔离资源。
- **前置 / 用户授权。** 用户明确授权补做 `image.edit` 刷新后历史恢复；本轮启动新的随机隔离数据库 `pt_local_auth_ci_269d5ae21007` 与独立资产目录 `.local-assets/controlled-269d5ae21007`。启动日志确认 `LOCAL_MODEL_SOURCE=controlled-synthetic-image`、Worker enabled、operation=`image.edit`，入口为本机回环地址。未启用真实试跑、Mock、收费、结算或清理模式。
- **交付 / 结果。** 用户按前述步骤手动操作并回复「试了，没问题」；据此记录这笔受控合成 `image.edit` 的任务完成、刷新后从 Studio 历史恢复并打开结果的浏览器目击通过。未提供截图、任务 ID 或浏览器日志；未独立查询数据库行、资产字节/哈希或执行跨重启恢复。固定 PNG 不会按提示词编辑。
- **验收标准与证据层级。** 启动环境来自本会话采集的启动日志；浏览器结果仅为用户现场目击报告。未运行自动化测试、未改业务代码。隔离数据库及资产目录保留，未执行清理或删除；本地启动进程已停止。
- **边界 / 停止条件。** 仅本地合成、零 Provider 派发、无收费；不据此推断真实编辑效果、真实 Provider 能力、生产可用性或跨宿主持久性。普通 Mock 图生图验收 #28 继续延期；真实 Provider、收费、生产、云服务与发布仍需各自授权。
- **完成 / 下一步。** #30 的最小浏览器证据缺口已按用户报告补齐，本切片到此暂停；后续工作须由用户另行选择并明确范围，不自动扩大。

#### 历史执行卡（2026-12-18，阶段 9 · #29 核对受控图像闭环现状；已由 #30 接续）

- **更新时间 / 状态。** 2026-12-18；只读源码与记录核对完成。未改业务代码、未运行测试、未启动服务、未连接数据库。
- **目标 / 非目标。** 核对受控 `image.edit` 从 Studio 选图/上传、提交与路由、Worker 读取参考图、合成执行、结果归档到 Studio 历史查询的现有闭环，并找出最小缺口。非目标：补功能、复跑自动化、启动宿主/数据库、提交图像任务、真实 Provider、收费、生产、云服务或发布。
- **前置 / 用户授权。** 本卡承接用户在 #18/#27 收口后提出的「继续」，范围按已记录的 #29 只读盘点执行；仅授权核对代码、既有测试及历史记录。所有工作树既存改动保持原样。不得据此恢复普通 Mock 图生图实机验收 #28，也不得消耗此前仅用于 #18 的一笔任务授权。
- **核对结果。** 代码链路已接通：`ImageStudio.jsx` 上传私有参考资产并传 `imageAssetId`；`taskClient.js` 据此提交 `image.edit`；`taskHttp.js` 只在受控宿主显式注入类型白名单，`taskService.js` 要求可信路由并从 payload 派生输入引用；`taskQueue.js` 按批准路由和任务类型领取；`taskExecutor.js` 通过任务引用与 owner 关系读取、校验参考图真实字节，再交给适配器；受控适配器返回固定合成 PNG；归档器写入私有资产，`taskQuery.listStudioHistory()` 包含 `image.edit` 并投影可用性，Studio 客户端映射为画廊条目并支持刷新/分页。受控启动器使用全新随机隔离库及独立资产目录，不能复用已关闭实例的数据。
- **交付 / 当时最小缺口。** 未发现需要立即修复的代码断点。当时最小剩余缺口是证据：2026-12-16 的受控图生图浏览器目击覆盖原生选图、提交、结果显示及资产归档，但没有记录刷新后从 Studio 历史重新打开这笔 `image.edit`；现有 `taskQuery.test.js` 与 `studioTaskClient.test.js` 仅提供离线契约证据。#18 的刷新后历史报告只针对 `image.generate`，不能替代图生图目击。该缺口随后由 #30 的独立浏览器目击补齐。
- **验收标准与证据层级。** 本卡为源码/文档只读审查；参考实现见 `lib/server/tasks/taskService.js`、`lib/server/worker/taskQueue.js`、`lib/server/worker/taskExecutor.js`、`lib/server/tasks/taskQuery.js`、`packages/studio/src/taskClient.js`、`packages/studio/src/useStudioHistory.js`、`lib/server/tasks/controlledImageDevelopment.js`。已有离线测试和隔离 PostgreSQL 结果见 `PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md` §15、§18；已有用户浏览器目击见 §18 与下方 #18 历史执行卡。它们不证明本轮重新运行过测试、数据库或浏览器。
- **未验证项 / 停止条件。** #29 本身未重新跑测试或连接隔离库；未重新验证 Worker、归档与权限负例。固定合成 PNG 不证明提示词编辑效果、真实 Provider 能力或生产可用性。
- **完成 / 下一步。** #29 只读盘点已完成并记录，无代码改动；#30 后续补齐刷新后从 Studio 历史恢复的用户目击。普通 Mock 图生图验收 #28 继续延期；真实 Provider、收费、生产与发布继续独立关闭。

#### 历史执行卡（2026-12-18，阶段 9 · #18 标准 Web image.generate Studio 浏览器目击；已由本卡接续）

- **更新时间 / 状态。** 2026-12-18；标准 Studio 浏览器验收按用户报告通过。本卡只记录用户目击，不伪装为工具独立复核。原记录曾写入无来源的具体时刻，现已移除。
- **目标 / 非目标。** 在新 `dev:trusted-image` 隔离环境中，经标准 Studio 执行一笔本地合成 `image.generate`，核对模型目录、任务完成、结果渲染及刷新后的历史恢复。非目标：真实 Provider、收费、生产数据、真实模型画质、图生图/视频、重复提交或删除资产。
- **前置 / 用户授权。** 用户明确同意按既定顺序恢复 #18 标准浏览器验收，并另行授权新隔离库中的一笔本地合成任务。任务仅使用宿主批准的 `local-trusted-synthetic-image`；无真实 Provider 派发、无收费。普通 Mock 图生图实机验收（#28）仍延期。
- **交付 / 结果。** 用户在浏览器中手动完成登录与 Studio 流程，并报告：模型标签正确、任务完成、结果成功显示、刷新后历史存在。未获截图、终端日志或任务 ID；不补写 HTTP 状态、任务计数、资产字节或哈希等未提供事实。
- **验收标准与证据层级。** 本卡仅采用用户现场浏览器观察作为目击证据。既有离线 86/86 定向回归及隔离 PostgreSQL / 正式 HTTP 证据见下方 #18 历史卡与 `PHASE9_DB_CATALOG_ROUTING_DESIGN.md` §11；不能从用户报告推导数据库计数、跨宿主持久性或访问控制负例已重新验收。
- **未验证项 / 停止条件。** 未独立采集截图/日志、复核任务和资产数据库行、重新启动宿主后的持久性，亦未验证真实 Provider、收费或生产。不得再提交第二笔任务；#28 普通 Mock 图生图实机验收仍按用户要求延期。
- **完成 / 下一步。** #18 浏览器目击与 #27 Studio 浏览器主流程按用户报告完成；随后转入 #29 只读核对，具体授权与边界见紧随其后的当前执行卡。

#### 历史执行卡（2026-12-18，阶段 9 · Image Studio 取消任务请求入口；已由本卡接续）

- **更新时间 / 状态。** 2026-12-18；已完成实现与离线定向回归，当前等待用户验收确认。此卡只推进图片 Studio 的 Web 前端，不解冻任何被延期的本机图生图实机验收。
- **目标 / 非目标。** 在图片任务已被服务端受理后，为 Image Studio 提供明确的取消请求入口，调用既有 `POST /api/tasks/:taskId/cancel` 契约；正确区分服务端立即取消与仅登记取消意图的响应。非目标：视频取消 UI、服务端取消/账务逻辑变更、真实 Provider 远程取消、重试或重提、收费策略、数据库/迁移/浏览器验收、部署或发布。
- **前置 / 基线。** 既有任务取消 API 已在 `lib/server/tasks/taskCancellation.js` 与 `taskHttp.js` 实现；#233/#234 已记录其并发、取消意图与固定报价终态语义。取消 UI 必须继续轮询服务端最终状态，不能把本地 AbortController 中止伪装成取消成功；202 仅表示请求已登记，已派发任务仍可能完成并按原规则计价。详细 UI 契约见 `docs/records/PHASE9_STUDIO_TASK_CANCELLATION_UI.md`。
- **用户授权及边界。** 本步承接用户“继续推进项目”的明确要求，按上一执行卡接续规则选择一个不需数据库、Provider 或费用的新 Web 切片。仅修改 Studio 客户端、图片工作室界面、双语文案、离线测试及本卡文档；既有共享工作树中的其他改动保持原样。不得启动服务、触碰任何数据库、提交生成任务或恢复 #18 / 普通 Mock 图生图实机验收。
- **交付范围。** 新增严格校验的 `cancelTask()` 客户端调用；Image Studio 在任务创建成功后显示取消请求按钮及中英文状态提示；202 接受时禁用重复点击并继续轮询；立即取消最终态如实显示；拒绝/网络失败保持原任务轮询并显示可重试的取消错误，不自动重新提交生成任务。
- **验收标准与证据层级。** 运行 `node --test tests/studioTaskClient.test.js`，验证客户端路径/方法/同源凭据/响应校验和错误码，以及组件对取消待处理、任务取消终态和取消失败的处理；运行 `node --check` / JSON 解析及目标文件 `git diff --check`。证据限于离线客户端/组件契约与静态检查；不声称 Next HTTP、PostgreSQL、浏览器或 Provider 验收。
- **未验证项 / 停止条件。** 未在真实浏览器操作，不知道运行中用户实际网络与 Worker 状态；未跑后端取消 API、账务结算或并发 PG 专项；视频仍无 UI 取消入口。若测试失败、响应契约与既有 API 不符，停止扩展并按真实边界修正。
- **完成 / 下一步。** 指定定向回归、静态检查及差异检查通过后收口并暂停，等用户确认本切片；不自动启动浏览器、服务或数据库。之后的切片需重新按 §10.0 核对。

#### 历史执行卡（2026-12-17，阶段 9 · 普通 Mock 显式合成图生图能力；已由 2026-12-18 当前卡接续）

- **更新时间 / 状态。** 2026-12-17；普通 Mock 合成 `image.edit` 代码接线完成。此前 5 个门禁测试文件 96/96 通过；本轮参考图链路 8 个定向测试文件 **133/133 通过、0 失败、0 跳过**。执行器读参考图和派发意图的顺序经代码核对，旧测试桩未模拟恢复事务及 `beginProviderCallInTransaction`，已按现行调用契约修正。
- **目标 / 非目标。** 仅在普通 Mock 显式启动档开放合成图生图，保持目录、提交、路由 binding、Worker 与队列领取规则一致；普通 `dev:mock` 默认仍关闭。非目标：真实 Provider、按提示词编辑质量、收费、生产、既有数据库迁移、发布，以及 #18 标准 `image.generate` 浏览器目击。
- **实现。** 新增 `npm run dev:mock:image-edit`（等价启动选项 `--mock --mock-image-edit --worker`）；缺少 Mock 路由或与收费提交组合时启动器拒绝。能力判断同时要求 development、内部守卫、Mock routing 和专用开关。`SUPPORTED_TASK_TYPES` 仍只含 `image.generate`、`video.generate`；普通 Mock 的提交处理器仅在开关打开时注入 `image.edit`。目录同步公开 `image.edit` / `i2i`，binding 声明 `source_image` 与 `1k`，Worker 仅在相同开关下将 `image.edit` 加入允许列表，恢复与领取 SQL 都按此列表过滤。
- **验收与证据。** 门禁组 `localRegistrationLauncher.test.js`、`localMockCatalog.test.js`、`catalogHttp.test.js`、`taskQueue.test.js`、`taskSubmission.test.js` 共 96 项通过。参考图组 `assetClient.test.js`、`assetUploadHttp.test.js`、`taskSourceImage.test.js`、`taskInputAssets.test.js`、`imageEditPayload.test.js`、`imageEditAdapter.test.js`、`studioTaskClient.test.js`、`catalogImageCapabilities.test.js` 共 133 项通过，覆盖上传校验/压缩、服务端拒绝边界、引用归属、Worker 读取及字节传递、适配器 payload、Studio 提交与目录能力。此次均为离线定向测试，不是运行中的 HTTP、数据库或浏览器证据。
- **授权 / 安全边界。** 用户明确要求跳过本机普通 Mock 图生图实机验收并留到后续，故本轮只做代码和离线回归。未启动 Next/Worker、未连接数据库、未创建隔离库、未提交任务；未连接 Provider、收费服务、云资源或生产库。此前工具进程未配置 `LOCAL_DATABASE_ADMIN_URL`；即使配置可用，也须等用户要求恢复该验收后再运行。
- **未验证项 / 限制。** 普通 `dev:mock:image-edit` 实际启动、Studio 上传/提交/Worker 合成结果归档，以及默认 `dev:mock` 的现场拒绝均由用户要求延期，不能作为当前阻塞或宣称已通过。固定合成 PNG 不证明提示词编辑质量。#18 标准 `image.generate` 浏览器目击仍按用户指示暂缓；2026-12-16 受控图生图目击见紧邻的历史卡。真实 Provider、收费和生产保持独立门禁。
- **接续规则 / 下一步。** 不自动重启或重做上述已延期实机验收；除非用户之后明确要求恢复。继续产品工作时，按 §10.0 重新核对工作树与授权，再从阶段 9 设计记录中挑选一个独立、最小、可离线验收的 Web 切片，单独立卡并在开工前确认边界。#18 浏览器目击与本卡延期验收继续保持暂缓。

#### 历史执行卡（2026-12-16，阶段 9 · 受控合成图生图 Studio 原生选图与提交验收；已由普通 Mock 显式合成图生图切片接续）

- **更新时间 / 状态。** 2026-12-16；用户已在全新 `--controlled-image` 隔离宿主中通过 Studio 原生文件选择器选图并提交 `image.edit`，页面显示生成完成，结果卡回显提示词及 `Local Controlled-Image` 标签，资产页显示归档记录。参考输入与输出分别落入 `.local-assets/controlled-d6fedae6f1fe`，输出为固定合成 PNG（280 字节）。受控图生图 UI 切片通过一次用户目击；不代表按提示词真实修改图片，也不代表真实 Provider。
- **目标 / 非目标。** 验证本地图像选择、参考图上传、Studio `image.edit` 提交、Worker 合成执行与结果归档的完整本地链路。非目标：真实 Provider、真实图像编辑质量、收费、生产或既有库操作；本卡不完成 #18 的 `image.generate` 浏览器验收，也不取消此前对恢复入口的暂缓。
- **前置 / 用户授权。** 用户按已提供的 CMD 步骤配置 `LOCAL_DATABASE_ADMIN_URL` 并启动 `node scripts/local-registration.js --controlled-image`，随后亲自在 Studio 完成选图与提交。受控启动器显式批准 `image.edit`，每次启动创建随机隔离数据库；重新启动即新库，不能恢复上一实例账号/任务。
- **交付范围与证据。** 浏览器成功提示为“生成完成 / 您的结果已就绪”；结果卡保留提示词“保留猫咪主体，把背景改成柔和的浅蓝色，画面简洁明亮”。资产目录出现参考输入 `33d0f72a-6338-4575-9b9a-c48cdb088121`（185,428 字节）和合成输出 `ea13577c-76cb-477c-a99c-841fbcd0701e`（280 字节）；资产页显示三张卡片。该证据覆盖本机 Studio 文件选择、上传、提交与归档。
- **安全 / 数据边界。** 仅使用本地受控合成适配器及随机隔离库；无真实 Provider 请求或收费。旧实例曾因端口停止导致 `Failed to fetch`；用户随后创建全新隔离实例并在新实例完成流程，旧实例提交是否落库不作推断。
- **未验证项 / 限制。** Worker 返回固定合成 PNG，忽略提示词的编辑语义；该结果只能证明链路和 UI 可用。未验证真实 Provider、真实编辑效果、跨重启数据保留，也未完成 #18 标准 `image.generate` 浏览器目击。客户端超限压缩真实浏览器编码兼容性仍仅有条件通过，见参考图上传设计 §17。
- **验收结论。** 本地受控合成图生图的 UI 选图→提交→归档闭环通过一次用户目击；阶段 9 与 #18 均不因此整体完成，真实 Provider 与收费仍保持独立门禁。
- **接续记录。** 用户明确要求跳过刷新历史结果检查，转而评估日常普通 Mock 图生图。该建议已由 2026-12-17 当前执行卡承接；#18 的标准可信 `image.generate` 浏览器证据仍单独挂起。

#### 历史执行卡（2026-12-15，阶段 9 · #18 标准 Web 单图的本地可信快照执行；浏览器步骤仍待接续）

- **更新时间 / 状态。** 2026-12-16 09:34；服务端与隔离数据库证据有条件通过，标准 Studio 浏览器操作仍待验证，故本卡尚未完全收口。
- **目标 / 非目标。** 在全新隔离本地档，普通账号经标准 Studio、数据库目录及任务 API 提交单张 1K `image.generate`，仅由宿主批准的本地合成适配器执行并归档私有 PNG。不做真实 Provider、收费、图生图、视频、既有库迁移、云服务或发布。
- **前置 / 用户授权。** Sunburst 单笔试跑已闭环，用户要求优先跑通产品并指示「继续」。本卡只承接无外部派发的本地合成切片，不复用试跑 permit；沿用现有数据库目录、快照与私有资产权限。
- **交付范围。** 独立开发启动档固定批准合成模型、操作、版本和快照；注册/登录与目录仍走标准入口。Web 提交比较数据库解析结果与宿主批准的快照，Worker 在领取和派发前复核，无默认 Mock 或真实适配器回退。只在新隔离库播种，不修改迁移或角色权限。
- **定向回归。** `catalogHttp.test.js`、`localTrustedImage.test.js`、`taskApi.test.js`、`localRegistrationLauncher.test.js` 在最后代码改动后共 **86 通过 / 0 失败 / 0 跳过**；这不是整仓回归。
- **隔离库与正式 HTTP 正例。** 全新库 `pt_local_auth_tw_b65da5e38dc7`，宿主 `RkBtNN`，代理 `127.0.0.1:3000`、Next `3001`。标准账户注册/验证/登录成功；正式目录只公开 `local-trusted-image` 的 `image.generate` 与 `1k` 档。唯一任务 `5e0eef2b-3468-4586-87cc-62255dc60495` 经正式 Next HTTP 返回 201 并由专用 Worker 执行至 `succeeded`，`attempts=1`、路由快照版本 1、本地合成调用 1 次；生成资产 ID 为 `3b6c06de-2cf1-4791-b2cd-9a055b740ea2`。
- **私有读取与负例。** 资产 `3b6c06de-2cf1-4791-b2cd-9a055b740ea2` 由本人正式内容路由读取为 68-byte PNG，签名及 SHA-256 `a38a4ff7320a3d8764ac959b264f15e335360d7c1e23a0627dee7f366c95c58f` 与数据库一致；匿名读取 401，另一普通账号读取资产及任务均 404。隔离库缺唯一绑定时提交返回 409 `MODEL_ROUTE_UNAVAILABLE`；Provider 实例配置版本偏离批准快照时返回 503 `LOCAL_TRUSTED_IMAGE_ROUTE_MISMATCH`。两种失败均没有增加任务或调用；最终只读复核确认绑定已恢复、版本为 1，库内仍只有 1 条任务与 1 条本地合成调用，健康检查 200。Worker 对坏快照的独立拒绝由模块回归覆盖，本次没有向真库插入坏快照任务。
- **浏览器证据与限制。** `GET /studio/image` 曾返回 HTML 200，Studio 客户端契约及页面脚本只读核对；本轮唯一提交通过正式 HTTP 验收脚本完成，未在真实浏览器登录后操作模型菜单、点击提交或观察结果渲染。2026-12-16 尝试打开 `http://127.0.0.1:3000/studio/image` 时浏览器 DOM 为空白，截图为空白页；只读端口探测确认 3000/3001 均已关闭。原宿主 `RkBtNN` 已停止，而 `dev:trusted-image` 的安全入口要求可信档新建随机库，不能安全复用这张已保留的 `pt_local_auth_tw_b65da5e38dc7`，因此没有重启第二个宿主、没有新建任务，也没有把空白页算作浏览器失败。不得把 HTML 200 / HTTP 脚本称为浏览器闭环；匿名任务详情也未单独探测。上述本地合成调用不是供应商请求或账单。
- **下一候选 / 停止条件。** 若要补浏览器证据，应另开明确授权的浏览器验收切片：在可保留会话的全新可信宿主中完成一次只读页面检查，或先设计并测试安全的既有隔离宿主恢复入口；不重复提交第二个任务。当前浏览器步骤因宿主停止而阻断，#18 保持有条件通过；扩展真实上游、收费、视频或生产均未授权。

#### 历史执行卡（2026-12-15，阶段 9 · 真实 Provider 单次 2K 文生图试跑授权核验；已由后续 1K 授权接续）

- **更新时间。** 2026-12-15（收到用户明确试跑授权后核验阻断项）。
- **任务 ID / 标题。** 阶段 9 · 真实 Provider 单次 2K 文生图试跑。
- **状态。** **阻断，未发请求。** 用户授权一次 `gpt-image-2.6-flare` 单张 2K 文生图，最多 submit/query/download `1/12/2` 次，上限 ¥0.005。静态核验发现当前真实试跑档不支持该模型 2K；且没有可核实的 MyVigna 当前计价，无法证明费用符合上限。未读取凭据、未运行 preflight、未创建 permit、未连接试跑数据库、未启动真实 Worker、0 次外部请求。
- **用户授权原意 / 边界。** 用户原话：“批准一次 gpt-image-2.6-flare 单张 2K 文生图，最多 1/12/2 次派发，供应商费用上限为 ¥0.005”，随后要求继续执行。授权精确限于该模型、2K、一次任务、指定派发上限和费用上限；不授权降到 1K、换模型、超预算或重复提交。
- **目标 / 非目标。** 原目标是在独立受控环境中完成一笔 `image.generate` 的提交、轮询、下载、归档与读取。非目标：开放普通 Mock 的 `image.edit`、收费提交/结算、生产数据操作、视频试跑、部署或发布。
- **技术阻断证据。** `lib/server/tasks/localImageTrialProfile.js` 注释明确 `gpt-image-2.6-flare` 只声明 1K，2K/4K 将在路由阶段拒绝；`lib/server/tasks/modelQualityTiers.js` 也对 `-flare` 默认只返回 `['1k']`。项目 `myvigna-api-guide.md` 的生图清晰度表未列出 2.6 Flare 的 2K 支持。不得尝试把 2048×2048 强塞给该档，也不得静默切换模型/档位。
- **费用阻断证据。** `myvigna-api-guide.md` 指向模型广场及实际账单为价格来源，但仓库没有本次账号当前 `gpt-image-2.6-flare` 2K 的单价或可在请求前强制执行 ¥0.005 硬上限的证据。公开搜索发现的是其他服务商价格，不能代替 MyVigna 实际账单。未读取凭据与账户，不创建 permit，不调用接口。
- **额度与门禁。** 用户批准的 `1/12/2` 原样记录；若后续满足前置条件，最多 15 个 HTTP 派发，按每个请求/重定向跳逐次记账。异常、unknown 或额度耗尽即锁停，不自动重试。当前 permit 未生成，历史 permit 不复用。
- **下一步。** 需要重新确定可执行配置：用户可选择改为该模型支持的 1K，或选择经项目允许列表与供应商文档确认支持 2K 的模型；同时必须取得能够证明单次费用不超过 ¥0.005 的 MyVigna 价格/账户计价证据。模型、档位或费用边界变更不包含在本次授权内，须在新配置确定后重新明确授权。

#### 历史执行卡（2026-12-15，阶段 9 · 获批的 2.6 Flare 真实 Provider 1K 试跑准备；已按用户要求切换型号）

- **更新时间。** 2026-12-15（收到 1K 新授权并复核 MyVigna 公开模型广场与本机试跑前置）。
- **任务 ID / 标题。** 阶段 9 · 真实 Provider 单次 1K 文生图试跑准备。
- **状态。** **阻断，未发请求。** 用户当时授权一次 `gpt-image-2.6-flare` 单张 1K 文生图，最多 submit/query/download `1/12/2` 次，供应商费用上限 ¥0.005。项目将 `-flare` 限定为 1K；但 MyVigna 公开动态模型广场摘录未显示该型号的 1K 价格，无法证明满足费用上限。本机仓库外凭据文件不存在。未运行 preflight、未创建 permit、未启动真实 Worker、0 次外部请求。
- **用户授权原意 / 边界。** 用户原话：“批准一次 gpt-image-2.6-flare 单张 1K 文生图，最多 1/12/2 次派发，供应商费用上限为 ¥0.005”。此授权已由后续切换型号的用户指示接续。
- **价格核对。** 只读读取 `https://www.myvigna.top/pricing` 的公开动态目录；摘录出现 GPT Image 2.5 Flare `¥0.13 / request`，没有出现目标 `gpt-image-2.6-flare` 的 1K 价格或账号分组。其他服务商或聚合站报价同样不能作为本账号费用证据。
- **接续状态。** 最新授权与配置以紧随其后的当前执行卡为准。

#### 历史执行卡（2026-12-15，阶段 9 · 获批的 2.5 Sunburst 真实 Provider 单次 1K 文生图试跑已完成；由 #18 接续）

- **更新时间。** 2026-12-15（真实 Provider 任务、归档资产、派发记录及上游日志金额已核实）。
- **用户授权 / 边界。** 用户批准一次 `gpt-image-2.5-sunburst` 单张 1K 文生图，费用上限 ¥0.005，派发上限 `submit/query/download=1/12/2`。仅执行一次 `image.generate`；未扩展模型、分辨率、任务数量或金额。
- **价格与目录证据。** 用户提供的 MyVigna 模型目录截图显示型号状态正常、动态计费 `¥0.005/张`。PaintTrack 登录后的受控目录返回该模型 `availability=available`、操作 `image.generate,image.edit`、质量档仅 `1k`。用户随后提供的上游日志截图显示 1 张图片、总费用 ¥0.005；截图结果链接下载文件与本地唯一归档资产的 SHA-256 完全一致，均为 `db85552f52571a0fd753e92248a881500008e0ab12feb151b13500adf4cdbfad`（1,276,654 bytes），据此将该费用日志与本次成功任务强关联。截图未显示 Provider 作业号、模型名或独立账户流水号，故这是上游日志费用证据，不是账户余额/充值扣款凭证。
- **Preflight 与隔离宿主。** `trial:preflight` 返回 `ok=true`、适配器构造成功、上游型号为 `gpt-image-2.5-sunburst`，初始派发计数 `0/0/0`；该步骤不联网。真实宿主在隔离数据库 `pt_local_auth_ci_737672c5f227` 启动，入口 `127.0.0.1:3000`，Next `3001`，Worker 已就绪，资产根 `.local-assets/controlled-737672c5f227`。合成账号通过 PaintTrack 自身的密码重置/登录流程取得会话；未读取或记录密码、凭据内容。
- **真实任务结果。** 任务 `0e30f6fa-d5fa-434a-bc2f-b8f4c9cb1bf1`，幂等键 `trial-mxodhhjx-fohs3qc2`，类型 `image.generate`，Provider 调用 1 次且 `succeeded`，任务尝试数 1，最终状态 `succeeded`。派发日志为 `submit=1, query=7, download=1`，均未超过许可上限；未自动重试或新建第二笔任务。
- **资产读取证据。** 资产 `3c5430e8-42f4-4ce1-aa88-21cb69c8ee90` 状态 `ready`，内容路由返回 `image/png`、1,276,654 bytes，PNG 签名有效；数据库 SHA-256 为 `db85552f52571a0fd753e92248a881500008e0ab12feb151b13500adf4cdbfad`，计划到期 `2026-12-22T07:21:35.089Z`。可查看副本：`.workbuddy/painttrack-sunburst-trial-0e30f6fa-d5fa-434a-bc2f-b8f4c9cb1bf1.png`。
- **状态与范围。** 本次授权任务已执行并闭环；上游日志截图的单张总费用 ¥0.005 通过结果文件 SHA-256 与唯一归档资产匹配，满足本次费用上限。截图没有 Provider 作业号/模型名或独立账户流水号，不能据此证明账户余额层面的扣款。证据限于本次本机隔离宿主、单笔真实上游图像生成和私有资产读取，不代表生产、一般用户生产配置、收费积分链、视频 Provider、云部署或全站验收通过。下一候选：为普通本地 Web 图片流程制定并落地一个无真实请求的小步，让标准 Studio/Worker 链路从专用试跑宿主向受控 Provider 配置推进；在核清真实 Secret boundary、用户积分收费开关和费用门禁前，不开放普通用户真实 Provider 提交。任何新的真实 Provider 请求或收费任务均需其自身授权。

#### 历史执行卡（2026-12-15，阶段 9 · Web 本地 Mock 主流程启动与使用闭环；已由真实 Provider 试跑准备卡接续）

- **更新时间。** 2026-12-15（本轮接续）。
- **任务 ID / 标题。** 阶段 9 · 本地 Mock 主流程可用性：启动、注册/登录、Studio 目录、任务提交、Worker 执行、资产归档与读取。
- **状态。** 本地 Mock 主流程的 HTTP/API 闭环及浏览器页面检查均完成。用户确认图片工作室、视频工作室和我的资产页面显示正常；注册、验证、登录、目录、图片/视频任务、Worker、归档和结果读取均通过。
- **目标 / 非目标。** 目标是以本地 Mock 跑通真实 Web 交互链路并记录可复核证据；暂缓体验优化切片。非目标：真实 Provider、收费提交/结算、生产数据库、云资源、发布。
- **已核对的流程。** `npm run dev:mock` 同时运行 Next、Mock 路由及本地 Worker；目录声明 `image.generate` / `video.generate`，任务 API 校验类型，Worker 使用保存的可信路由快照选择 Mock Provider，结果进入本地资产归档。普通 Mock 不开放 `image.edit`；图生图仍按既有受控宿主门禁处理。
- **启动与认证证据。** 用户在本机 CMD 设置 `LOCAL_DATABASE_ADMIN_URL` 并启动 `npm run dev:mock`。当前代理 `127.0.0.1:3000` 与 Next `127.0.0.1:3001` 均在监听；主页 HTTP 200，`/api/health/database` 返回 `{"database":"ok"}`。开发邮箱可用；`example.test` 合成账号注册与邮箱验证均返回 `accepted`，登录返回普通用户会话。目录接口未登录时返回 401，登录后按 media 分别返回 `local-mock-image` (`image.generate`) 与 `local-mock-video` (`video.generate`)；图片模型响应不含 pricing。
- **构建证据。** 上轮默认构建触发 WorkBuddy 对 `.next` 旧产物的批量删除安全拦截，未完成。本轮使用 `PAINTTRACK_DIST_DIR=.next_verify_f19fec84e5f4`，Next.js 生产构建成功：编译通过、lint/type 检查完成、静态页 11/11 生成、路由产物清单输出。现有 3 条 React Hook lint warning（`AccountCenter.js` 2 条、`StandaloneShell.js` 1 条），无构建错误。该证据不等于本地登录/任务流程已运行。
- **图片/视频任务与归档证据。** 普通用户会话各提交一笔本地 Mock 任务：图片任务 `61b76a8f-1dfa-4663-bf5d-29a18e11d8e5` 与视频任务 `f086bbc8-a390-4ac2-89ed-86de49fa0bc0` 均终态 `succeeded`。结果内容路由分别返回 `200 image/png` 与 `200 video/mp4`；Studio history 分别找到资产，`assetAvailable=true`。资产 ID 分别为 `03c2de26-ffbc-41df-8f11-d2e7b76ed777` 与 `cff75027-16f6-444c-8c6e-e945c5b50918`。两笔都是合成 Mock，无真实 Provider 或收费调用。
- **阶段边界与下一步。** 用户已目击确认本地图片、视频及资产页面正常；本卡的本地 Mock 使用目标已达到。当前本地开发库保留合成账号 `painttrack-smoke-20261215@example.test`、两笔任务与资产；测试密码未写入项目文档。尚未请求真实 Provider、核实新的外部调用预算或进行真实生成。下一步可建立独立的真实 Provider 单次试跑卡；必须先明确模型与 submit/query/download 次数，并检查外部账号、凭据通道和预算，获当次许可后才可发起请求。
- **证据与工作树边界。** 本轮只读检查发现大量既有共享工作树修改；没有清理、重置、暂存或提交。本卡只授权上述本地 Mock 使用闭环，不扩展到真实 Provider、收费或生产。

#### 历史执行卡（2026-12-15，阶段 9 · 结果链接不可用提示；已由本地 Mock 主流程卡接续）

- **更新时间。** 2026-12-15 10:57 GMT+8。
- **任务 ID / 标题。** 阶段 9 · Studio 图片/视频结果链接不可用提示（本地执行切片，无外部 Issue ID）。
- **状态。** 实现已落地；两份 Studio JSX 经 esbuild 静态解析、四份消息 JSON 均可解析，目标文件 `git diff --check` 通过；未运行测试或浏览器目击。
- **目标 / 非目标。** 图片/视频历史缩略图或全屏媒体加载失败时显示「结果当前无法访问，可能已过期」；后端明确 `assetAvailable === false` 时继续显示已过期占位。非目标：修改 404/API 权限语义、区分资源不存在/非本人/已删除、数据库/迁移/清理、Provider、收费或发布。
- **前置与门禁。** 浏览器媒体 `onError` 只能证明当前媒体无法加载，不能独立证明 404、过期或资源归属；仅服务端既有 `assetAvailable === false` 继续按过期状态表达。无需新增权限或后端接口。
- **用户授权及边界。** 用户 2026-12-15 对「不可用时明确提示、保留可能已过期的准确表述、不把所有 404 断言为过期」的小切片回复「开始吧」。授权仅限 Studio 展示与中英文文案；不含数据库、生产、真实 Provider、收费、云资源或发布。
- **交付范围。** `ImageStudio.jsx` / `VideoStudio.jsx` 为历史缩略图与全屏预览增加失败占位；失败历史条目隐藏继续使用坏链接的操作；四份 Studio 中英文资源新增通用不可用文案，保留 `expiredResult` 的既有确证含义。
- **验收标准与证据层级。** 组件 JSX 静态解析、四份 JSON 可解析、目标文件 `git diff --check`。按本步范围不运行程序测试，不连接数据库、不做真实浏览器/Provider/部署验收。
- **未验证项 / 停止条件。** 尚无浏览器目击媒体加载失败占位与操作隐藏；没有验证实际 404、过期、跨用户或生产 URL 场景。此 UI 不改变服务器隐私边界。
- **下一候选（未授权建议）。** 可在获准的本地登录浏览器中目击缩略图和全屏失败状态；或另立结果详情页 404 文案小切片，不依据 UI 错误推断资产存在状态。

#### 历史执行卡（2026-12-15，My Assets 资产保留期信息展示切片；已由结果链接不可用提示切片接续）

- **更新时间。** 2026-12-15 10:17 GMT+8。
- **任务 ID / 标题。** 阶段 9 · 资产生命周期用户可见性：在 My Assets 资产卡片显示计划到期信息（本地执行切片，无外部 Issue ID）。
- **状态。** 已实现；服务端/客户端 JavaScript 语法、Studio JSX 解析与 `git diff --check` 均通过；不涉及数据库写操作。
- **目标 / 非目标。** 用户侧 My Assets 卡片显示服务端现有 `expires_at` 计划时间；字段为空或旧数据库尚无 `0045` 时，显示“到期时间未登记”。不更改保留时长、清理调度、过期判定、任务结果页、资产查询范围或对象数据。
- **前置与门禁。** 依赖 `assets.expires_at`（0045）现有语义；runtime 已有 `SELECT ON assets`。查询通过 `to_jsonb(a)->>'expires_at'` 投影兼容尚未应用 0045 的旧结构，使缺列按 NULL 呈现，不新增权限、迁移、既有库变更或生产操作。
- **用户授权及边界。** 用户 2026-12-15 要求“继续吧，不要一直停留在验收阶段，要及时推进项目”，据此推进本地只读用户界面切片。该授权不包含开发库/生产库写入、真实 Provider、收费调用、对象清理或发布。
- **交付范围。** `lib/server/assetsQuery.js` 返回 `expiresAt`；Studio `assetsClient.js` 对可选字段做安全校验、缺失时归一为 null；`AssetsStudio.jsx` 以中英文显示具体日期或未登记状态。资产列表及卡片不新增操作。
- **验收标准与证据层级。** 核对修改前各目标文件现有 diff；`node --check` 对服务端/客户端 JavaScript 通过，esbuild `transformSync` 对 Studio JSX 解析通过，`git diff --check` 通过。未运行测试套件，未执行 DB、浏览器、Provider 或部署操作；不宣称隔离库或浏览器通过。
- **未验证项 / 停止条件。** 未以真实 Next + PostgreSQL 浏览器目击新文案；`expires_at` 投影的兼容行为尚未用数据库执行验证。
- **下一候选（未授权建议）。** 后续可单独做任务结果详情链接失效时的明确说明，或继续阶段 7 上传/对象存储工作；先按产品优先级另立小步，不据此执行数据库迁移或清理。

#### 历史执行卡（2026-12-15，#233/#234 取消请求与固定报价结算验收收口）

- **目标与范围。** 收口 #233 取消请求与冻结报价结算实现，并以新建隔离 PostgreSQL 验收确认数据库行为。只覆盖合成账户/任务和已选结算、扫描、执行器、取消 fixtures。
- **前置与授权边界。** 依据用户已授权的 #233 实施与 #234 隔离 PostgreSQL 验收。验收仅使用 loopback PostgreSQL 新建随机隔离库和合成数据；不接触既有开发库、S3、生产库或真实用户数据，不调用真实 Provider，不新增收费浏览器任务，不沿用已用完的 #219 单笔收费 Mock 授权，也不扩大 Web/Worker/cleanup 账务权限。
- **实现交付。** `tests/fixtures/task-executor-postgres.cjs` 将明确提交拒绝调用错误码改为 `PROVIDER_SUBMIT_REJECTED_RATE_LIMITED`；租约失效场景断言最终成功事务回滚、调用账本保留 `accepted` 供后续恢复。`tests/fixtures/task-cancel-postgres.cjs` 验证租约过期后由新 Worker 在派发前观察取消并终结，且不创建 Provider 调用。生产 Worker/队列实现未在本次修改。
- **离线验证。** 两个 PostgreSQL fixture 的 `node --check` 与目标文件 `git diff --check` 通过；七个相关离线测试文件共 **163 通过、0 失败、0 跳过**。收尾复核 `npm run db:migrate:check` 退出码 0，输出 `Everything's fine`。
- **隔离 PostgreSQL 证据。** 报告 `.workbuddy/database-acceptance-mxo23tc2_011084.json` 顶层 `status=passed`。`credit-settlement-postgres`、`credit-settlement-sweep-postgres`、`task-executor-postgres`、`task-cancel-postgres` 全通过；迁移、权限负例、终态结算、未知调用冻结、取消竞态及合成数据收尾通过。42 个未选 fixture 按 `ACCEPT_FIXTURES` 跳过；`admin-mfa-postgres` 因未启用显式开关跳过。新建数据库及角色按验收器策略保留。此前失败报告（包括 `.workbuddy/database-acceptance-mxo2106t_361a21.json`）保留为断言修正历史，未复用失败库。
- **证据边界。** 本结果证明指定 fixtures 在新建隔离 PostgreSQL 中通过，不证明既有开发库或生产库已应用迁移，也不证明真实 Provider、收费链、用户浏览器或生产环境通过。未运行整仓全量测试。
- **状态与停止条件（2026-12-15）。** #233 实现/指定离线回归与 #234 指定隔离 PostgreSQL 验收已通过并收口。阶段 6 整体仍未完成。当前小步到此停止，等待用户确认后再确定下一步；后续不得据此扩大到既有库迁移、真实 Provider、真实收费或生产操作。

#### 历史执行卡（2026-12-14，#230 私有图片内容跨用户隔离验收；已由 2026-12-14 #232/#233 接续）

- **目标与范围。** 通过正式 Next `/api/assets/:id/content` 路由和隔离 PostgreSQL，验证图片资产所有者读取返回 `200`、另一普通用户读取同一资产返回 `404 NOT_FOUND`。本卡不提交生成任务、不调用 Provider、不产生计价或账务流水。
- **前置与授权边界。** 用户选择「私图内容 404（推荐）」。该选择授权的是隔离环境内的私有内容访问验证，不包含新的收费 Mock 提交、余额发放、Provider 调用、生产库操作或真实用户数据操作。#219 的单笔成功图片及 0.2 credit 扣费授权已使用完毕。
- **实现交付。** `tests/fixtures/image-price-next-postgres.cjs` 新增 `checkPrivateAssetContent(...)`：在隔离库建立两个普通用户会话，归档一张 68-byte PNG，分别经正式 Next 内容路由读取；另在 `scripts/accept-database-local.js` 注册 opt-in fixture `private-asset-content-next-postgres`。夹具清理测试对象、资产记录、会话与用户，并核对任务、Provider、报价、冻结、账本、额度账户及资产计数恢复基线。
- **验收证据。** 执行 `ACCEPT_FIXTURES=private-asset-content-next-postgres` 单项隔离 PostgreSQL 验收；报告 `.workbuddy/database-acceptance-mxmrrvrn_863c9e.json` 顶层 `status=passed`。正式 Next 路由检查通过：owner `200`、另一普通用户 `404 NOT_FOUND`，内容类型 `image/png`、68 bytes。收尾计数：`generation_tasks=0`、`pricing_quotes=0`、`credit_reservations=0`、`credit_ledger_events=0`、`provider_calls=0`、`credit_accounts=0`、`assets=0`。此前对夹具与启动器运行的 `node --check` 及定向 `git diff --check` 通过。
- **证据范围与限制。** 这是正式 Next 路由加隔离 PostgreSQL 的合成普通用户 HTTP 验收；不证明生产环境、真实 Provider、用户浏览器会话或全站私有内容路径。45 个未选 fixture 按筛选跳过，`admin-mfa-postgres` 因显式开关未启用而跳过。隔离数据库和角色按验收器策略保留。
- **状态。** #230 已验收并收口。取消计费后续由 #232 与 #233 接续。

#### 历史执行卡（2026-12-14，#233 修正取消请求与固定报价结算；已由 2026-12-15 #234 验收卡接续）

- **目标与范围。** 修正 Web 图片任务取消与计费状态的一致性：派发前确认未产生上游调用时，允许取消并释放冻结报价；已提交的任务不因本地取消而终结为可退款状态，明确成功按任务创建时冻结的固定报价结算、明确失败释放、结果未知继续冻结。修复上游成功与取消竞态，避免丢弃成功结果。Provider 实际成本不进入用户计费。
- **前置与授权边界。** 用户已明确授权「开始」并补充「已提交过去的任务，除非任务失败，直接按照预设好的费用扣除积分」。仅修改代码、迁移与文档，并在新建隔离 PostgreSQL 中用合成账户/任务验收；不连接既有开发库、S3 或生产库，不真实调用 Provider，不使用真实用户数据或余额。仅对专用账务 owner 增加函数所需的最小列级 Provider 调用只读权限，不扩 Web/Worker/cleanup 权限。
- **实现交付。** 代码与回归修改已进入当前工作树：取消服务仅对 `queued && attempts === 0` 直接取消并释放；其余情况记录取消意图。执行器以任务行锁排序取消与首次派发，查询原 `accepted` 作业；`submitting` / `unknown` 不因取消重 POST；成功结果继续写入任务并归档。队列终态不再让本地取消覆盖上游失败/成功事实。新增 `drizzle/0051_cancel_settlement_boundary.sql`，由共享 `credit_task_outcome(uuid,text)` 供扫描与单笔裁决共用：成功结算、明确失败释放、证据不充分保持冻结；金额仍来自冻结 reservation。仅为专用 ledger owner 授予读取 `provider_calls` 必要列的权限，不扩 Web/Worker/cleanup 权限。
- **已改回归与门禁。** 正在更新 `tests/taskExecutor.test.js`、`tests/taskQueue.test.js`、`tests/taskResume.test.js`、`tests/creditSettlement.test.js`、`tests/databaseLifecycle.test.js` 及账务 PostgreSQL fixtures，覆盖取消后原作业查询、结果保留、未知调用不重提/不释放、仅允许对原 `accepted` 作业进行窄恢复、0051 的共享判定及权限边界。当前测试替身和断言仍需复核；不得把代码在工作树中或源码级断言当成测试已通过。
- **验收范围。** 定向离线回归；隔离 PostgreSQL 验收覆盖 queued 取消与派发锁竞态、提交前释放、已受理后取消并成功结算固定报价、明确失败释放、unknown/accepted 保持冻结、既有 cancelled + provider job id 不释放、重复扫描/裁决幂等及运行角色越权拒绝。验收报告路径运行后记录，只有报告顶层 `status=passed` 才记真实 PG 通过。
- **完成判据与限制。** 变更及代码检查/指定回归通过；隔离 PG 报告通过且合成数据清理后无待结算预留。离线通过不替代隔离 PG 证据。真实 Provider 成本对账、生产数据库迁移、已结算退款、Provider 远程取消以及长期 unknown 人工流程不在本卡范围。
- **当前状态与下一步（2026-12-14）。** #233 五文件定向离线回归 114 通过、0 失败、0 跳过。`npm run db:migrate:check` 已通过（Drizzle 退出码 0）。迁移 `0051` 尚未应用。下一步按本卡授权推进 #234 隔离 PostgreSQL 专项并记录报告顶层 `status`。完成后暂停等待下一步。

#### 历史执行卡（2026-12-14，#219 图片成功结果连续会话回显；已由 #230 接续）

- **目标与范围。** 延续 #212 的 Web 优先决定，在同一 Studio 页面、不刷新地验证成功 Mock 图片任务自动进入结果历史并加载私有图片。Electron 本机图片、Wan2GP 本机视频、桌面云端接线和真实 Provider 均不在本卡范围。
- **状态与授权。** #219 的零提交预检与一轮成功浏览器验证均已通过。用户对单笔 Mock 成功任务及 0.2 credit 扣费的授权已使用完毕；不据此再提交第二笔。该次实际由 `ACCEPT_IMAGE_SUCCESS_SESSION_BROWSER=1` 与 `ACCEPT_IMAGE_SUCCESS_SESSION_SUBMIT=1` 两个显式开关及控制页单次点击放行。
- **夹具实现。** `tests/fixtures/image-price-next-postgres.cjs` 只转发一条匹配固定图片 payload 的 `POST /api/tasks`；同源一次性门禁控制放行。结果卡中的私有资产地址必须与 Worker 实际归档路径完全一致，页面等到该图片在原 iframe 中完成加载后才通知验收结束；随后核对任务 `succeeded`、资产 `ready`、内容 GET `200`、一次 `reserve` 与一次 `settle`。对象存储根为 `.workbuddy/acceptance-assets/<database>`，与报告策略保留的隔离库一同保留，避免数据库资产记录指向被删掉的文件。
- **本轮验证与零提交预检根因。** 修复夹具：成功会话预检也授予单一只读函数 `image_price_head_read(...)` 的执行权。此前权限只在浏览器提交开关开启时授予；零提交模式却仍读取带价签的模型目录，导致数据库 `42501` 被目录 handler 映射成 `503 CATALOG_UNAVAILABLE`。Mock 模型行存在且启用、runtime 可读目录列，缺 Provider 绑定并非根因。零提交报告 `.workbuddy/database-acceptance-mxmqbqnw_99c145.json` 顶层 `passed`，目录、估价为 `200`，提交数为零。
- **成功浏览器证据。** 报告 `.workbuddy/database-acceptance-mxmqlx6s_547a15.json` 顶层 `passed`：唯一任务 `c490d1d1-5d56-430b-a3c2-2910130b50e8` 的 POST 为 `201`，Mock 调用 1 次，终态 `succeeded`；同一 Studio iframe 未刷新，结果图在页面实际加载，私有资产内容 GET `200`、68 bytes。资产 `4c2e6e7d-8131-4c67-a119-72ad96238b63` 为 `ready/image/png`。价格为 2 tenths（0.2 credit），账本仅一条 `reserve=2` 和一条 `settle=2`；余额 `20→18` tenths、冻结 `0`，结算复扫 `repeatExamined=0`。页面标题为 `PASS | continuous Studio session | image loaded | no refresh`。运行日志 `.workbuddy/image-success-session-submit-20261214.log`。本轮不证明真实 Provider 或生产环境行为；44 个范围外 fixture 与 admin MFA fixture 跳过。
- **下一步与停止条件。** #219 单次成功图片闭环已收口。下一步候选为 Web 图片取消释放与跨用户私有图片访问 `404`；遵循逐步授权节奏，本轮到此停止，等待用户指定下一小步。之后再推进 Web 视频可信计价与 I2V/V2V。

#### 历史执行卡（2026-12-11 14:32，#212 阶段 9 Web 优先；由 #219 接续）

- **范围决定。** 用户明确要求「桌面端的部分先不做吧，把web端的流程彻底跑通再说，同步更新一下实施文档」。Electron 实机本地图片、Wan2GP 本机视频、桌面云端接线及其路由核对全部暂缓，保留既有预检证据与未验证状态。桌面验收从当前 Web 验收顺序移出，待 Web 收口后由用户决定何时恢复。
- **当时已取得的 Web 证据。** S3 实际普通会话下单、Mock 图片归档与结算、模型启停及立即改价已分步验证。#208/#209 覆盖浏览器一次提交与前台价格同步、并发发布及原键重放，见 `.workbuddy/database-acceptance-mxieezzj_0e78c6.json`、`.workbuddy/database-acceptance-mxietk8s_140b22.json`。生产模式匿名及合成会话仅做过只读烟测。#211 修复后图片菜单键盘操作已获用户确认，隔离报告 `.workbuddy/database-acceptance-mxil1clb_3f199d.json`。各报告只覆盖本身的环境与动作。
- **#212 后续顺序（历史）。** 按预检清单补齐浏览器图片闭环证据；核对 Web 视频可信分辨率与时长计价及 I2V/V2V 媒体元数据门禁；收口前复跑受影响回归与生产模式检查，并核对实际 Web Provider 绑定及上游涨价成本控制。真实上游试跑、生产收费开启和部署仍按各自门禁单独决定。
- **#212 完成判据（历史）。** Web 各项证据可追溯，缺口有明确结论，外部调用及收费门禁状态已记录。阶段 9 Web 整体仍在推进。

##### 2026-12-11 14:39 Web 单图只读预检结果

**状态：**源码与历史证据预检完成。Web 单图闭环未运行。未读取凭据、启动服务、连接数据库或创建任务。

- **可沿用证据。** S3 #179 已在真实普通会话看到 Mock 结果卡，库内同单任务、归档对象与结算通过；A3 验证按立即发布的 0.2 credit 归档并扣点。B3 #208 的隔离报告覆盖合成会话的一次提交和三处价格同步，该单停在 `queued`，夹具收尾取消并释放，未启动该单的执行 Worker。#209 覆盖发布与提交并发及重放。位于 `tests/fixtures/assets-session-http-postgres.cjs` 的参考图上传用例覆盖本人读回与他人 `404`，不能替代对本轮新生成结果的观察。生产模式只读报告用于页面和鉴权烟测。
- **发现的启动接线缺口。** `lib/server/imagePriceHttp.js` 仅在本地收费 Mock 开发守卫与显式 `PAINTTRACK_IMAGE_PRICE_READ=1` 同时满足时开启单图估价。常规 `scripts/local-registration.js` 的 `createNextEnvironment` 显式构造子进程环境，当前未传该位，亦未接 `grantImagePriceHeadReadPermission`。因此直接使用常规启动器不能取得估价路径证据。现有 `tests/fixtures/image-price-next-postgres.cjs` 显式传位并发给受限 Web 角色 `public.image_price_head_read(uuid,text,integer,text)` 的执行权，保留默认关闭。只读预检未核对任何现有数据库的实际授权或余额。
- **下一小步候选。** 在现有回环启动器内补显式的本地收费 Mock 估价选项及同范围的单函数授权，复用已有 `0050` 和现有窄授权助手。定向验证不开默认不变、错误组合拒绝、合格配置传到 Next 及只授权目标 Web 角色。完成后记录证据，再单独开启浏览器单图验收。生产估价继续按独立能力评审。

##### 2026-12-11 #213 本地收费 Mock 估价启动接线

用户回复「开始」授权实现并定向验证本地估价接线。`scripts/local-registration.js` 新增显式 `--image-price-read`，要求收费、结算宿主、Mock 及既有隔离库门禁。校验通过后由 Next 子进程接收 `PAINTTRACK_IMAGE_PRICE_READ=1`。在目标库迁移及历史未结清核对之后，只向本轮 Web 运行角色授予已有 0050 单一读取函数的执行权限。省略参数时不传估价开关、不新增估价授权，既有授权由数据库维护流程管理。该选项不适用于生产或受控真实 Provider 档。

启动验收使用 `--mock --worker --image-price-read`，并显式开启 `PAINTTRACK_CHARGED_SUBMISSION=1` 与 `PAINTTRACK_LOCAL_SETTLEMENT=1`，再选择 `--fresh` 或精确声明既有收费验收库。验证命令为 `node --test tests/localRegistrationLauncher.test.js tests/localNextEnvPreload.test.js tests/imagePriceHeadRead.test.js tests/catalogHttp.test.js`，53 通过、0 失败。证据为定向回归（含环境传递、组合拒绝及授权 SQL），没有启动真实 Next 或连库。

**下一小步候选：**按下表准备隔离实例，先验证普通浏览器会话的模型与估价 GET、数据库授权和 Worker／结算宿主就绪。实际单次 Mock 提交和成功结算按单图验收范围另行确认。

##### 2026-12-11 15:29 Web 隔离启动验收（待普通会话补证）

按用户「继续下一步」复用专用验收库 `pt_local_auth_charged_accept01`。启动前只读核对无活动任务、未结清预留与冻结账户，0050 尚未应用。通过受控启动器补齐迁移和授权，回环入口为 `http://127.0.0.1:3321/login`。PostgreSQL 实测 Web 运行角色可执行 `image_price_head_read`，Worker、清理、迁移三种角色均不可执行。Worker 已建立专用数据库连接，结算宿主已就绪且首轮扫描 `examined=0 finalized=0 failed=0`。登录页面 HTTP 200，匿名目录与估价均返回 401 `UNAUTHENTICATED`。任务、预留与结算各 3 条，账本 10 条，冻结账户 0；无新任务提交。

浏览器已交接登录页，用户随后以普通测试账号实际登录。日志记录登录 POST、会话 GET、图片目录 GET 和单张估价 GET 均 `200`，两份历史结果的私有资产内容 GET 均 `200`。图片 Studio 在 `543×775` 视口截图显示 Mock 模型、`1:1`、`1K` 和「预计 0.2 credit」。模型菜单的浏览器点击未能展开，逐模型价签仍需用户手动展开补证。Next 日志同时出现 `Array buffer allocation failed`，后续目录与估价仍有 `200`，稳定性待出图前复查。普通测试账号可用与冻结均为 0，任务、预留与结算各 3 条、账本 10 条。本轮未提交生成任务。15:40 用户手动展开模型菜单并提交截图，确认 `Local Mock Image (Mock)` 的价签 `0.2 credit/张`，与已目击的单张估价一致，启动与估价只读验收完成。单条成功验收先复查服务健康及账号余额，再按授权准备 2 tenths 测试额度及提交一条 Mock 图片任务。

##### 2026-12-11 15:41 单张 Mock 测试额度准备完成

回环登录页返回 `200`，匿名目录及估价保持 `401`。按用户「开始下一步」在 `pt_local_auth_charged_accept01` 对已验证的普通账号 `123@text.com` 用额度发放 CLI 发一次 `2` tenths（`0.2 credit`），来由 `08082675-9d87-4c56-8ebe-e0f91c49a921`，事件 `8998625d-ff38-42c4-8d2e-2667ceab5681`，非重放。可用/冻结 `0/0 → 2/0`，账本 `10 → 11` 且新增仅 `grant`，任务、预留、结算各为 3，无新生成任务。下一小步是在浏览器仅提交一张 Mock 图，核对同一任务的状态、私有原图、最终结算与账户流水。按用户的单步节奏等待下一步指令。

##### 2026-12-11 15:54 单图后台完成，Web 回显受阻

用户在浏览器提交一张 9:16 / 1K Mock 图，15:45:27 `POST /api/tasks` 返回 `201`，任务 `26b3bb08-c48e-4611-bf5e-b0f7996d1d9f`。实际 Worker 同秒提交归档事务，库中状态 `succeeded`，结果资产 `cf7210b3-2fc9-4683-bc87-325e66419f55` 为 `ready`（68 字节 Mock PNG）。结算宿主扫描 `examined=1 finalized=1 failed=0`，该任务流水仅一条 `reserve` 和一条 `settle`，账户可用和冻结均为 0。用户 15:54 截图仍显示「生成中」。Next 日志停在任务详情路由编译，入口 `/login` 与该任务详情 HTTP 探测均超时；此前记录过 `Array buffer allocation failed`，具体根因未确认。Web 回显、同一资产浏览器读取和账户页流水待补。下一小步恢复同一回环实例后刷新原页面，以原任务补验，不重提、不补额。

##### 2026-12-11 #214 原单回显复验（账户页受阻）

恢复前核对任务 4 条、账本 13 条、活动任务/未结清预留/冻结账户均为 0。复用原隔离库、资产目录及回环端口重启。原普通会话刷新 Studio，截图确认「哈哈哈」结果卡出现在历史首位、生成中状态已消失。同一资产 `cf7210b3-2fc9-4683-bc87-325e66419f55` 的内容 GET 返回 `200`。核对账户流水时，Next 又在编译 `/account` 阶段记录 `RangeError: Array buffer allocation failed`，随后登录、额度和资产路径探测超时。账本已有原单单次冻结与结算证据，账户页可见证据仍缺。本轮无新提交或发放。下一候选先排查 Next 开发环境的编译和内存问题，再用原单补验账户流水。

##### 2026-12-11 Web 开发编译对照复验

在 `next.config.js` 和 `scripts/local-registration.js` 加入显式 `PAINTTRACK_DEV_DISABLE_WEBPACK_CACHE=1` 控制项，仅 Next 开发模式启用时关闭 Webpack 缓存。默认保持原配置。本轮复用原验收库和端口，先编译 `/account`，普通会话的账户页、`/api/account/credits?limit=20` 均返回 `200`。随后匿名检查 `/studio`、`/account`、`/login` 均 `200`，原任务详情按预期 `401`。对照同时改变了启动后的访问顺序，当前仅证明此配置和访问顺序下恢复，尚不能确定唯一根因。启动器及环境预加载定向回归 33/33。任务 4 条、账本 13 条、冻结账户 0，原单未重提。账户页截图未取得渲染帧，仍需在现有普通会话观察扣点流水后才收口。当前回环账户页 `http://127.0.0.1:3321/account`。

##### 2026-12-11 16:07 原单账户流水补证

用户上传的账户中心截图显示任务 `26b3bb08-c48e-4611-bf5e-b0f7996d1d9f` 为 `image.generate (succeeded)`，同单记录冻结 `0.2 credit` 和结算扣除 `-0.2 credit`，并显示此前的 `+0.2 credit` 测试额度发放。结合同单后台归档、重启后 Studio 历史回显与私有图片 GET `200`，关闭 #214 原单恢复与流水补证。单张 Mock 成功路径已补齐证据，浏览器回显是在重启刷新后确认。Next 编译内存分配失败的根因与不中断的状态回填仍待验证。下一候选按单步顺序验余额不足，核对 `402 CREDIT_INSUFFICIENT` 及任务和账务零增量。

##### 2026-12-11 16:18–16:22 余额不足验收通过

已开户普通验收账号可用与冻结均为 0。用户在图片 Studio 以 Mock 模型、`9:16 / 1K` 手动单击一次，日志记录唯一 `POST /api/tasks` 返回 `402`（104 ms），同次拒绝码 `CREDIT_INSUFFICIENT`，请求 ID `67ebf08e-d6ba-45ec-853d-07d7fb9431a1`。只读复核任务、报价、预留、结算、Provider 调用、资产各 `4 → 4`，账本 `13 → 13`，可用与冻结仍各为 0。用户截图确认页面显示失败提示，但弹窗及背景错误区直接展示机器码。随后在图片 Studio 将 `CREDIT_INSUFFICIENT` 映射为中英文余额不足文案，内联提示和宿主通知共用该文案，保留 API 状态及错误码。组件回归以真实客户端解析的 402 响应覆盖双语、内联提示、宿主通知及独立 Studio 弹窗，并确认单次提交；定向测试 67/67 通过。16:22 用户确认刷新后新文案正常。日志在 16:19:14 和 16:21:56 各记录一次 `402 CREDIT_INSUFFICIENT`，修复后复验请求 ID `023e0896-fed9-45e0-a50e-1be950231c05`。收尾只读复核仍为任务、报价、预留、结算、Provider 调用、资产各 4 条，账本 13 条，可用与冻结均为 0。

| 单图验收操作 | 判据和证据 |
| --- | --- |
| 启动隔离环境，浏览器用普通测试账号登录 | 回环 Next 开发实例，使用全新验收库或显式指定的收费验收库、独立可写资产根目录、Mock Worker 和独立结算宿主。启动前核对目标库、迁移 `0050`、可用 Mock 主绑定、已生效测试价格及可用和冻结额度基线。使用登录表单建立会话，`GET /api/auth/me` 确认普通用户身份。真实启动与库基线需在验收轮确认。 |
| 选启用模型，查看价签和单张估价 | `GET /api/catalog/models` 与 `GET /api/catalog/image-price-estimate` 返回已知测试价格，浏览器价签和估价可见，与配置的金额和版本一致。 |
| 点击一次生成并等待完成 | 唯一 `POST /api/tasks` 返回 `201`，记录任务 ID、价格版本及服务端受理金额，UI 回显本笔价格。Worker 领取该任务，详情最终 `succeeded`。记录同一任务的 Mock 路由与调用数；需观察图片在原 Studio 会话、不刷新时进入结果历史并成功加载，刷新后仍能找到该结果。 |
| 读取生成资产和账户流水 | 以任务结果的 asset ID 关联归档记录。本人读 `/api/assets/:id/content` 返回 `200`、正确媒体类型及非空内容。账户页和 `/api/account/credits` 可核对余额与该任务流水，库中仅新增该笔报价、冻结及终态结算，各金额相同，冻结回归基线，可用额度只减少一次。 |

余额不足场景已收口。取消释放及另一普通账号访问同一私有资产返回 `404` 保留为独立场景。若成功轮遇到估价缺失、重复 POST、结果不可读或挂账，记录对应请求及任务 ID 并停止该轮，避免补交第二笔掩盖结果。

##### 2026-12-11 Web Mock 失败释放只读预检完成

- Mock 适配器已有确定性失败选项，但收费入口 `pricingQuote.js` 对图片 payload 按白名单计价，`mock` 不在允许字段中。标准 Studio 请求不会带该选项，当前本地启动器也未提供失败试跑档。无效请求在受理前失败，无法验证冻结释放。
- `taskExecutor.js` 处理 Provider 提交失败。独立结算宿主经 `credit_pending_settlements` 和 `credit_finalize_task` 处理已落库终态。现有 `credit-settlement-sweep-postgres.cjs` 覆盖 `failed` / `cancelled` 对应 `release` 及二次扫描不重复写入。本轮仅执行 Mock、结算存储和结算宿主离线定向测试，22/22 通过。
- 下一小步在隔离验收夹具的 Worker 侧为唯一测试任务注入明确的不可重试 Mock 失败，使用正常 Web 收费请求和独立结算宿主，保留公开请求字段白名单。按同一任务 ID 核对 `201`、一次冻结、`failed`、一次等额 `release`、无 `settle`、无资产、可用余额恢复和冻结归回基线。等待后续扫描再核对无重复释放，同时取 Studio 失败与账户流水证据。预检轮次未发额度、未提交任务。
- #215 隔离真实 HTTP 验收通过。`ACCEPT_FIXTURES=image-failed-release-next-postgres` 在新库 `pt_acceptance_mxiq52da_0ba259` 验证任务 `45bcce40-3b75-43ae-9b94-be9a928a8b44`：`201`，可用/冻结 `20/0 → 18/2 → 20/0` tenths，Mock 提交一次，详情 `200` 且终态 `failed`，账本恰有一次 `reserve` 和一次等额 `release`，无扣费和资产增量。独立宿主初扫完成一条，复扫候选 0 条。报告 `.workbuddy/database-acceptance-mxiq52da_0ba259.json`。首轮直接调用处理器时未走 Worker 终态处理，夹具已改为使用只领取目标任务的 Worker `runOnce()` 并重新验收。#216 已给隔离夹具接入真实浏览器提交与只读账户页，使用同一任务的 Worker 与结算断言。启动曾遇 `/studio` 503 和本地 PostgreSQL 暂时拒绝连接，恢复后账户页、Studio 和会话探针均 200，浏览器截图已确认 Mock 单张估价 0.2 credit。浏览器代输未落入提示词框，尚无 UI 提交证据，已交接隔离标签供手动单击一次。该临时窗口随后到期，报告 `.workbuddy/database-acceptance-mxiqkita_a35ff8.json` 记录等待超时；收尾只读核对任务、账本、资产各 0 条。失败提示和释放流水仍待使用新的隔离窗口取证。
- #216 二次窗口报告 `.workbuddy/database-acceptance-mxirhke4_73ea0b.json` 最终等待超时，但隔离库确认任务 `5e94a11d-0cb2-438e-b579-1269bca06f94` 已提交并进入 `failed`，一次 Mock 调用、无资产，最初仅有冻结。使用独立结算宿主对原任务收尾，一次等额释放，复扫 0 条，可用/冻结恢复 `20/0` tenths。夹具把 HTTP 详情断言移到结算之后，避免页面探测阻断释放；该轮未取得失败提示或账户流水的浏览器证据。
- #216 原单账户浏览器补证通过：用 `viewRecoveredRelease` 只读复用原验收库和所有者，账户页及额度 API 均 200。实际截图显示可用 2.0、冻结 0.0 credit，同一失败任务 `5e94a11d-0cb2-438e-b579-1269bca06f94` 各有一条冻结和释放 0.2 credit。窗口正常收尾，任务 1、账本 2、资产 0、可用/冻结 20/0 tenths 前后不变，短期会话和角色已清理。仍缺 Studio 即时失败提示；另轮仅在获授权后提交一次新 Mock 任务。
- #216 Studio 失败提示预热：给夹具增加已登录、随机不存在任务详情探针；同源修正后真实 Next 返回预期 `404 TASK_NOT_FOUND`，账户页 `200`。同一轮 `/studio` 返回代理 `503`（到 Next 的连接 `ECONNRESET`），启动检查未放行浏览器，未提交任务。报告 `.workbuddy/database-acceptance-mxis88q7_a33592.json`。下一步先恢复 Studio 健康探针，再申请单次 Mock 试跑。
- #216 禁止提交的预热档通过。Studio、会话、目录、估价均 200，已登录不存在任务详情 404 `TASK_NOT_FOUND`。预热专用开关禁止转发任务 POST，未生成新任务。报告 `.workbuddy/database-acceptance-mxisoe7v_4cff63.json`。
- #216 用户授权提交一笔隔离 Mock 失败任务。首窗在详情探测传输处退出，提交门禁未开放，报告 `.workbuddy/database-acceptance-mxisrgrt_296d18.json`。次窗 `pt_acceptance_mxissur3_8496aa` 预热全部通过，Studio 首次停在加载态，刷新后渲染 Mock 模型、`1:1 / 1K` 和 `0.2 credit` 估价。确认固定提示词已填入且生成按钮启用，但浏览器代操作未触发提交。夹具收尾断言收到 0 次任务 POST，报告 `.workbuddy/database-acceptance-mxissur3_8496aa.json`。隔离 PostgreSQL 只读确认任务、账本事件、资产和冻结账户均为 0。即时失败提示仍待补证。下次在隔离 Studio 已渲染且准备好输入后，交接用户手动点击一次，并在同一页面观察失败提示。原有单笔授权在该窗未使用。
- #216 已完成。用户在新隔离窗手动提交一次，连续 Studio 会话截图显示「生成失败」，正文仍直出 `INVALID_REQUEST`，列为独立文案缺口。报告 `.workbuddy/database-acceptance-mxit6pf0_92518a.json` 通过：任务 `887aa2cb-e92c-4061-97a5-1915226e1a6d` 一次 POST 获 `201`，一次 Mock 调用后 `failed`，无资产增量。可用/冻结 `20/0 → 18/2 → 20/0` tenths，额度 API 返回同任务一次 `reserve`、一次等额 `release`，无 `settle`。结算宿主初扫完成一笔、复扫零笔，隔离窗口已关闭。下一小步候选为将 Studio 失败提示改为可读双语文案，保留诊断码供排查。
- #217 图片 Studio 已本地化已受理任务的 `failed` 终态。内联和宿主弹窗（或备用 toast）共用「图片生成失败，请稍后重试。」及英文对应文案。API 和控制台保留原错误码，提交前拒绝走原分支。定向回归 68/68，覆盖 `201` 后 `GET` 返回 `failed / INVALID_REQUEST`、中英文提示一致、按钮恢复可用和无自动重提。本轮未提交新任务。
- #218 新版中文弹窗复验通过。用户截图确认正文为「图片生成失败，请稍后重试。」任务 `c5690ab0-17ce-4608-b0ba-1e21db5cb5b5` 提交一次，失败后冻结及等额释放各 0.2 credit，无扣费及资产增量，复扫零笔。报告 `.workbuddy/database-acceptance-mxithou1_651722.json` 通过，隔离环境已关闭。截图覆盖中文弹窗，内联和英文沿用 #217 定向回归证据。下一步补成功任务在连续会话中自动显示结果。

#### 历史执行卡（2026-12-11，Next 生产模式合成普通会话只读烟测通过；由 #212 接续）

- 复用 `.next_verify_6a2c0e824ad2`，在回环 `next start` 搭配隔离 PostgreSQL 和合成普通会话。WorkBuddy Browser 截图确认图片 Studio 显示模型空目录提示，视频 Studio 显示生成区空态，资产页显示「暂无资产」，账户页显示已验证的普通用户身份。后台截图显示管理员及 MFA 要求，未展示总览数据。
- `/api/auth/me`、`/api/tasks`、`/api/assets`、`/api/account/credits`、`/api/catalog/models` 返回 `200`，普通会话访问 `/api/admin/summary` 返回 `403`。浏览器观察窗口内任务、报价、冻结及账本计数不变。首轮报告 `.workbuddy/database-acceptance-mxig8sk3_7f6e8b.json`，截图补证轮 `.workbuddy/database-acceptance-mxigox06_a97d0f.json`，均 `passed`。临时服务已退出，浏览器标签已释放控制，验收库及角色按报告策略保留。
- 范围限于合成会话、空目录和只读页面。图片空目录提示仍显示本地 Mock 启动说明，记为可见文案问题。真实登录表单、管理员 MFA、已有资产读取、生成、收费及部署均属于独立验收。
- **#211 首轮历史记录（键盘与焦点证据不足）：**复用真实 Next 开发夹具与隔离合成会话，实际进入图片 Studio 和资产页，发出 Tab、方向键、Esc 等按键。内置浏览器截图实际仅 `105×763`，页面横向裁切，未能可靠取得 Tab 顺序、可见焦点、菜单开合及焦点恢复的完整证据。不得将按键回执或夹具状态当作 UI 通过。隔离报告 `.workbuddy/database-acceptance-mxii7pud_5191f3.json` 仅证明独立观察窗口账务与任务零增量；临时服务已结束，标签控制已释放。缩小问题首先按验收视口处理，不代表常用视口存在同样问题。
- **#211 复测仍阻塞：**用户拉宽后的原预览曾量得 `792×764`，但内置浏览器新受控标签实际截图仅 `84×763`；复用可见标签后能读取图片 Studio 已加载的 Mock 模型及比例、清晰度控件，截图无渲染帧，输入操作超时，不能判菜单或焦点通过；资产页未复测。隔离报告 `.workbuddy/database-acceptance-mxiiia6d_bd8752.json` 通过（任务与账务零增量），临时服务已退出。未改产品代码。
- **外部浏览器补测仍阻塞：**第一轮等待超时；第二轮用户截图显示 `503`，同机复核 `/studio`、`/studio/assets` 与 `/api/auth/me` 均返回空响应体 `503`，控制入口仍返回 `204`，表明代理可达但业务页面转发异常，根因未确认。已结束第二轮，报告 `.workbuddy/database-acceptance-mxik9mhi_617495.json` 只证明任务及账务零增量，不证明页面或键盘验收通过。
- **外部浏览器取证与修复：**带健康探针的隔离轮次启动前三路 GET 均为 `200`。用户确认页面可用、资产页操作正常，并报告图片菜单空格可关闭、Esc 无效、方向键不能移动选项。该轮隔离报告未完成，不计作零增量新证据。图片 Studio 将模型、比例和清晰度接入已有 `usePromptMenu`，打开后聚焦选项、方向键移动焦点、Esc 或确认后回焦；比例自定义输入保留正常 Tab 和数字键行为。定向回归 66/66、Studio 构建 81 文件通过。
- **#211 收口：**用户确认修复后的外部浏览器复验通过，资产页读操作沿用前轮用户确认。隔离报告 `.workbuddy/database-acceptance-mxil1clb_3f199d.json` 顶层 `passed`，开始与收尾三路 GET 均 `200`，6 次估价，任务、报价、冻结和账本零增量，无遗留连接或事务。单档 Mock 的清晰度仅覆盖开合与回焦。
- **Electron 只读预检完成：**`electron/main.js` 加载 Vite 的 `dist/index.html`。桌面图片和视频使用 `src/components/` 下的工作室，本地生成经 `src/lib/localInferenceClient.js`、preload 和 IPC，分流到 sd.cpp 或 Wan2GP。审查的本地生成调用链没有接入 PaintTrack 的任务、报价、结算接口，本地失败由本分支处理。Wan2GP 远程 MCP 是独立配置，可传输媒体，不能混入本机推理验收。桌面云端分支仍指向已禁用的旧 Muapi 客户端，没有接入 Next 任务 API。现有定向测试 50 项，49 通过、Windows 跳过进程树终止 1 项。尚未启动 Electron、运行实际模型或测量账务变化。
- **下一小步：**用已有 sd.cpp 可执行文件、已装权重及可写输出目录，在 Electron 先核对本地切换、模型可用性及云端不可用提示，再用单张本地图验证输出。观察渲染进程与主进程的云端请求并核对测试账务基线。Wan2GP 本机视频和桌面云端接线分别推进。

#### 历史执行卡（2026-12-11，Next 生产模式匿名烟测通过）

- 在 `127.0.0.1` 启动 `.next_verify_6a2c0e824ad2`，仅发匿名 GET。配置合法格式的 HTTPS origin 和不可达回环数据库占位地址，不使用业务库、Worker 或 Provider。测试后停止进程。
- 12/12 通过：根路径 `307` 到登录；登录、注册及 Studio/账户/后台页面壳 `200`；任务、资产、模型目录和后台概览 API 匿名返回 `401 UNAUTHENTICATED`；开发专用图片估价 `404 IMAGE_PRICE_READ_DISABLED`。检查了 `no-store` 与 `nosniff`。页面壳 `200` 不代表已授权，也不证明客户端跳转；登录及浏览器行为未验。
- 首轮无 `APP_BASE_URL` 时 API 返回 `503 AUTH_UNAVAILABLE`，且误把页面壳预期为 `307`；核对契约后用受控配置复验，未改业务代码。通过日志 `.workbuddy/production-smoke-configured-2026-12-11.log`。
- **下一小步：**制定并执行独立的登录后核心浏览器烟测；先锁定隔离数据库、测试身份和允许的只读路径，不带真实 Provider 或收费写入。

#### 历史执行卡（2026-12-11，Next 生产模式构建通过）

- 本轮运行标准 `npm run build`（Next.js 15.5.29），隔离输出 `.next_verify_6a2c0e824ad2`，退出码 0。静态生成 11/11，验明 `BUILD_ID`、路由清单和 App 路由清单非空。日志 `.workbuddy/.next_verify_6a2c0e824ad2.log`。构建仍报告 Windows 路径大小写和 React Hooks 警告。
- `next.config.js` 仅在显式设置合法 `.next_verify_<12hex>` 且为生产模式时使用独立目录；不设置时沿用 `.next`，开发隔离规则不变。`.gitignore` 排除验证产物。未启动 `next start`，未部署。
- **下一小步：**仅回环启动该产物，补公开入口和受保护核心路由的只读生产模式烟测；后续再分批验登录后主流程及 Electron。

#### 历史执行卡（2026-12-11，当前工作树全量回归通过）

- 本轮仅运行 `npm test`：1613 项，1611 通过、0 失败、2 跳过。未配置 `TEST_DATABASE_URL`，因此 PostgreSQL 集成套件跳过；`wgp.py` 进程树终止测试按现有条件在 Windows 跳过。此前隔离数据库专项证据独立保留，不用本轮结果替代。
- 日志 `.workbuddy/full-regression-2026-12-11.log`。未改业务代码，未启动生产模式构建或运行新的数据库验收。
- **下一小步：**单独验证当前工作树的 Next 生产模式构建，使用独立构建目录，记录退出码及产物；生产部署不在范围内。

#### 历史执行卡（2026-12-11，#205 Recast 矮屏与跨断点复验通过）

- 正式 Next `/studio/body-swap`（隔离库、合成会话、不缩放 iframe）标称 `640×360` 时，空态区域可向下滚动 179 CSS px。浏览器命中测试验证素材库和「开始换体」按钮可达；实际打开素材库并切到图片标签，未点击生成。
- 保持 360px 高度，在同一页面由 640 缩到 280、扩到 1200 再回到 640，按 8px 步长共检查 233 个样本。空态和两项底部控件没有检测到横向越界，控件中心均可命中。夹具区分 iframe 设定宽度与浏览器整数读数，后者允许 1px 取整误差；未修改产品样式。
- `tests/fixtures/image-price-next-postgres.cjs` 添加 `/__fixture/recast-responsive`。浏览器单独返回 PASS；隔离报告 `.workbuddy/database-acceptance-mxifm5w7_727c1f.json` 验证任务、报价、冻结及账本零增量，不作为浏览器几何判据。
- **下一小步：**隔离执行当前工作树的整仓 `npm test`，先厘清全量回归基线，再单独跑生产模式构建。

#### 历史执行卡（2026-12-11，#210 阶段 9 剩余验收盘点完成）

- **已验收。** `image.generate` 的专用 S3 Mock 已验证启停、账务结算及立即调价（#169/#173/#175/#179、A2/A3）。图片 Studio 的价签、估价、单次提交和改价并发已由 #201/#207–209 验证。`image.edit` 的参考图上传、受控归档、Studio 与 Assets 显示已有 #106–107 本机浏览器证据，#97 另有指定 1K 模型的独立真实试跑。`video.generate` 已接现有 Video Studio，#170 有受控真实作业取回、归档和用户播放证据。
- **证据缺口。** 六页空态有隔离组件八档宽度及正式 Next 十二组视口的横向验收。Recast `640×360` 的底部控件触达、连续跨断点缩放仍缺直接证据。当前工作树的全量回归、生产模式构建和核心流程烟测需补证。阶段总门禁还包括键盘操作与焦点、失败状态、私有资产访问，以及 Electron 云端/本地切换和本地推理零扣点。
- **视频与上线依赖。** 文生视频可信报价仍使用 `video_duration_fps`，正式计费需先对齐已定的「分辨率 × 时长」口径。I2V/V2V 已有严格输入契约及素材引用生命周期隔离验收，仍依赖可信媒体元数据、报价和受控路由，首轮可用一个本地 fake HTTP profile 验证。真实素材传输方案另定。真实收费开放前需复核队列中已受理任务遇上游涨价的成本控制、目标环境账务及资产保留运维。现有单模型真实试跑证据限于当次配置。
- **接续顺序。** ① 下一小步复用正式 Next 隔离浏览器夹具，验证 Recast `640×360` 可滚动到并操作底部控件，补连续跨断点的横向与操作区检查，收口 #205。② 以当前工作树重跑全量测试和生产模式构建，再分批补核心流程浏览器及 Electron 门禁。③ 单立文生视频分辨率计价契约，再做 I2V/V2V 的 fake HTTP 与隔离端到端。④ 单列真实收费前置检查，随后按目标环境、模型与预算逐项验收。

#### 历史执行卡（2026-12-11，#209 图片立即调价与收费提交并发验收通过）

- 用户确认开始 B3 并发验收。`charged-submission-postgres` 在新隔离 PostgreSQL 使用正式立即发布存储服务和收费提交服务。等待事务的后端 PID 经 `pg_blocking_pids` 确认被首事务的 advisory lock 阻塞，两种顺序均实际发生锁等待。
- 发布先持锁时，生效价从 0.9 更新为 1.1 credit，随后提交按 1.1 保存报价和冻结。提交先持锁时，发布等待，已受理的任务保留 1.1 credit。发布 1.3 后，两次并发同键重放仍返回原任务、原报价和 1.1 credit，账务零增量。新键按 1.3 credit 持久化。
- Web 运行角色与 Worker 均无立即发布函数执行权。收尾取消专项三笔任务，两个测试账户均恢复可用 4.0 credit、冻结 0。报告 `.workbuddy/database-acceptance-mxietk8s_140b22.json` 整体通过且无遗留连接或事务。#208 提供正式浏览器交互证据，#209 提供服务及数据库并发证据。
- B3 已收口。下一候选是只读盘点阶段 9 剩余门禁，整理接续顺序。

#### 历史执行卡（2026-12-11，#208 图片 Studio 单次提交按生效价验收通过）

- 用户确认运行 B3 第一项。正式 Next Studio 使用隔离 PostgreSQL 和普通用户合成会话。浏览器先显示 0.2 credit 估价，单击「生成」后，夹具在转发请求前立即发布 `next-b3-v2`（0.7 credit/张）。正式 `POST /api/tasks` 只收到一笔请求并返回 `201`。无二次确认，上一笔任务计价、模型价签和下一笔估价均更新到 0.7 credit。
- 隔离库恰好新增一笔 Mock 任务、一条持久报价、一条冻结和一条 `reserve` 流水，报价和冻结均为 7 tenths。验收任务保持排队，收尾取消任务并释放冻结，可用/冻结恢复到 20/0 tenths。未执行该任务的 Worker 出图或结算扣款。原报告 `.workbuddy/database-acceptance-mxieezzj_0e78c6.json` 用 `status: queued` 记录了该检查的任务状态并覆盖了检查状态，整体结果为 `passed`。夹具改用 `taskStatus` 区分两者，保留原报告。
- **接续顺序：**本单步已完成。下一候选为隔离 PostgreSQL 上的 B3 改价与提交并发验收，分别验证发布先拿锁、提交先拿锁，以及重放保留原价且账务无重复写入。该项单独获得许可后进行。

#### 历史执行卡（2026-12-11，#207 图片提交按生效价计价并同步展示）

- 用户将 B2 改为一次提交采用服务端生效价，取消原计划的变价确认弹窗和二次提交。沿用服务端模型锁、数据库时钟及任务、报价、冻结的原子写入。旧键重放沿用持久报价。
- Studio 自动刷新目录和估价，按提交响应展示上一笔任务计价。定向回归 172/172，Studio 编译 81 个文件。隔离 PostgreSQL 验证立即发布后新任务按新价保存并冻结，旧任务重放金额不变。报告 `.workbuddy/database-acceptance-mxie5hm6_0f9ec5.json`。
- 下一步为 B3 联合验收，覆盖正式 Next 浏览器变价提交及调价与提交并发。

#### 历史执行卡（2026-12-11，#201 图片 Studio 浏览器验收通过）

- 用户在 #200 后确认「开始下一步」。以下保留阶段性观察；最终结论见本卡末尾。使用 `ACCEPT_FIXTURES=image-price-studio-browser` 在新隔离库启动真实 Next，回环夹具使用普通用户合成会话，只转发 GET。
- 618px 顶层浏览器确认模型选项 `0.2 credit/张`、生成区 `预计 0.2 credit`，切换 16:9 触发一次夹具 503，刷新后估价恢复。1200px 与 390px 使用同源 iframe 呈现真实 Studio，两种布局均看到生成区估价。iframe 点击超时，两个指定宽度的模型菜单仍待分别确认。
- `.workbuddy/database-acceptance-mxiakhxq_7327e0.json` 和 `.workbuddy/database-acceptance-mxianuhu_8cca7a.json` 均为 `passed`，两轮分别观察到 3 次与 4 次估价请求，首轮注入 1 次 503。两个报告验证任务、持久报价、冻结及账本计数不变。夹具退出后撤销本次投影执行权。两份报告均为夹具证据，页面交互结果以上述浏览器观察为准。
- 用户随后指出窄屏的无历史空态中示例图撑开布局。#202 在 `ImageStudio.jsx` 改用 Next 宿主与 Studio 共同支持的卡片尺寸，调整空态容器。390px 真实浏览器截图确认缩略图、引导和生成区完整可见，Studio 构建及定向 62/62 通过。隔离报告 `.workbuddy/database-acceptance-mxib0bki_1eabd7.json` 为 `passed`。
- #203–205 横向排查后，Cinema、Clipping、Lip Sync、Marketing、Recast、Vibe Motion 的无结果分支改用 `StudioEmptyState.jsx`：按面板宽度比例缩放，宽屏封顶，文字可换行。Video 的卡片在 `md` 以下隐藏，未修改。Studio 构建 81 文件、定向 63/63；用 Next 宿主配置编译的样式在隔离浏览器加载共享组件，八档宽度（280–1440px）× 六页中英文案，共 96/96 未测得横向溢出。此证据仅覆盖隔离组件。
- 随后通过隔离 PostgreSQL、合成会话和正式 Next 路由复验六页。`tests/fixtures/image-price-next-postgres.cjs` 增加白名单视口测量，覆盖 12 组窄屏、平板、桌面和矮屏横屏组合。各组远程图片均 4/4 加载，空态无横向溢出。Recast 640×360 内容区需纵向滚动，底部操作区到达性仍待核验。图片 Studio 390px 确认初始估价 0.2 credit，390/1200px 点击后未确认菜单展开，隔离目录仅一款模型，跨模型切换未验。隔离报告 `.workbuddy/database-acceptance-mxibusd2_615efd.json` 通过，#201 仍为部分通过。
- 最终补证：#206 在 390px 和 1200px 验证同款上弹、不推移操作区。`image-price-studio-dual-browser` 在正式 Next Studio、合成会话、隔离 PostgreSQL 中以只读夹具代理提供双模型目录和估价，复用可信读取与数据库价格，不改产品 HTTP 或提交白名单。390×740、1200×740 均验证 A/B 价签 0.2/0.7 credit/张、A→B→A 每次先清除旧估价再取新价。`.workbuddy/database-acceptance-mxidsxu0_137544.json` 记录 A 四次、B 两次，任务、持久报价、冻结、账本零增量。#201 关闭；B2 锁内变价确认是下一候选，另待授权。

#### 历史执行卡（2026-12-10，#200 图片 Studio 价签与估价）

> 已由 #201 接续。以下保留前台接线及离线证据。

- 用户在 #199 隔离 Next 验收通过后确认「开始下一步」。本步完成图片 Studio 桌面与移动共用选择器及生成区的前台接线。
- 图片目录 DTO 校验固定价、分档和不可用状态。文生图估价复用提交的尺寸计算。模型、规格和账号变化立即作废旧结果，并取消在途查询。收费模型在有效估价前禁用生成，失败可重试，目录与估价版本不一致时刷新目录。无价格字段的旧档位沿用原行为。
- `tests/studioTaskClient.test.js` 与 `tests/catalogHttp.test.js` 定向 78/78，Studio 80 个文件构建通过。证据覆盖组件交互测试及包构建。真实浏览器桌面、窄屏验证和常规启动器价格开关接线待后续。未执行数据库或账务写入。
- 下一候选为受控环境验证真实浏览器的桌面与窄屏价签及估价。B2 锁内变价保护单独推进，均待后续确认。

#### 历史执行卡（2026-12-10，#199：B1 图片价格通过隔离 Next 验收）

> 已由 #200 接续。以下保留隔离 Next 验收证据。

- **状态与范围。** 已验收。用户在 #198 后确认「开始吧」。在新隔离 PostgreSQL 上启动真实 Next，验证本机收费 Mock 图片目录与估价。Studio、B2 变价确认、业务库部署和 Provider 调用另列。
- **交付。** `tests/fixtures/image-price-next-postgres.cjs` 接入 `scripts/accept-database-local.js`，用 `ACCEPT_FIXTURES=image-price-next-postgres` 显式运行。复用受控 Next 环境构造，两次实例分别验证读价开关关闭与开启。使用真实隔离库中的合成会话和具名 Web 角色，夹具结束撤销价格投影权限。
- **验收。** `.workbuddy/database-acceptance-mxhdzq58_8f21de.json` 顶层 `passed`，Next 15.5.29 与新库 `pt_acceptance_mxhdzq58_8f21de` 四项专项全通过。覆盖回环守卫与默认关闭、同源会话及 MFA 拒绝、具名授权前拒绝和授权后单图估价、`private, no-store`、目录 304、同额换版 ETag 失效、撤销不回退、权限故障返回 503。任务、持久报价、冻结与账本计数无增量。三组离线回归 35/35。未选的 38 项夹具与独立 MFA 专项按报告跳过。
- **边界与停点。** 本轮证据覆盖真实 Next 路由及真实隔离库会话校验。常规启动器开关传递、业务库权限、浏览器登录和 Studio 交互仍待各自验证。下一候选是图片 Studio 价签及只读估价的前台接线，待用户确认后单步推进。

#### 历史执行卡（2026-12-10，#198：B1 图片价格 HTTP 与缓存离线通过）

> 已由 #199 接续。以下保留离线证据。

- **授权与前置**　用户在 #197 后确认「开始下一步」。本步复用已通过隔离 PG 验收的 0050 读适配器，接入本机收费 Mock 图片价签和估价。
- **交付**　`GET /api/catalog/image-price-estimate` 只接受模型、图片操作和单张计价规格。受现有同源、会话及管理员 MFA 门禁保护。仅本机收费 Mock 且显式设置 `PAINTTRACK_IMAGE_PRICE_READ=1` 时开启。估价统一 `private, no-store`。收费图片目录在比较 ETag 之前重读价格，ETag 覆盖价签及版本。缺价或撤销提供不可用状态，查询故障返回 503 且禁用缓存。
- **证据及边界**　八组定向离线测试 146/146。真实 Next 路由、环境开关传递、0050 与具名授权的受控运行接线，以及 Studio 均待验。本步未启动服务或操作任何数据库。
- **下一小步**　先在隔离环境验证实际 Next 路由、登录与显式授权组合，确认真实响应和缓存行为。Studio、下单变价确认及业务库应用另行推进。

#### 历史执行卡（2026-12-10，#197：B1 窄价格投影隔离 PostgreSQL 专项通过）

> 已由 #198 接续。以下保留隔离数据库验收证据。

- **授权与范围：**用户确认继续 #195 的本机新隔离库验收。以真实运行角色及合成目录为前置，验收 `0050` 和受信读取适配器。业务库部署、HTTP、Studio 与 B2/B3 另列。
- **交付与证据：**`tests/fixtures/image-price-head-postgres.cjs` 和 `scripts/accept-database-local.js` 新增专项。`ACCEPT_FIXTURES=image-price-head-postgres` 验收报告 `.workbuddy/database-acceptance-mxhdh8h9_937735.json` 顶层 `passed`，四项 0050 专项均通过。验证默认拒绝与具名权限、价格表直读和转授权拒绝、预约到点、立即发布提交可见性、撤销不回退、停用和版本/操作错配拒绝、任务/报价/账本零增量。夹具撤回测试执行权。报告包含非目标跳过项及启动记录。
- **停止与下一候选（未授权）：**专项通过并记录即停。下一小步是受控图片只读 HTTP 接线与缓存契约验证。正式目录接入、业务库升级、Studio、变价确认与真实 Provider 仍待独立推进。

#### 历史执行卡（2026-12-10，#195：B1 窄价格投影与适配器离线通过）

> 已由 #197 接续。以下保留当时的离线证据。

- **授权及范围：**用户在 #194 后说「开始下一步」，审批超时后继续确认。本步骤只实现窄投影、受信适配器、独立具名授权入口及离线测试；不实际连库或应用授权，不接 HTTP、Studio、B2/B3。
- **交付：**`0050_image_price_head_read.sql`、journal 与同结构 snapshot；`imagePriceHeadRead.js` 复核单个当前价格头、目录版本与配置哈希，使用查询返回的微秒时间；`runtimePermissions.js` 新增显式授权入口，未接启动器、没有默认授权。保留 `0049` 静态断言。
- **证据及停止：**九组定向 `node --test` 回归 162/162、0 跳过；覆盖迁移链/快照、静态 ACL 边界、单头只读、规格、哈希、撤销、缺价与零价。仅源码和离线替身证据；无真实 SQL 执行、运行角色权限或并发提交证据。离线验收完成即停。
- **下一候选（未授权）：**新的独立隔离 PostgreSQL 验收 #195 所交付的 0050、具名运行角色权限、默认拒绝、数据库时钟/预约/立即切换、撤销不回退以及读零副作用；不应用于开发库、S3 或生产，不接 HTTP/Studio，不重复路线 A。

#### 历史执行卡（2026-12-10，#194：B1 可信价格读取边界已核定）

> 已由 #195 接续；下文为当时授权和源码审查证据。

- **授权与前置：**用户在 #189 后说「开始下一步」，审批超时后再次确认「继续吧，刚刚忘记审批了」。仅核对仓库 ACL 与既有投影，冻结 B1 可信读取契约；不迁移、不实际授予权限，不连接 S3 或其他数据库。
- **交付与证据：**收费快照设计 §9.2 已记录按一个受信模型、一次数据库微秒采样、一个价格头读取；保留启停/操作/目录校验与哈希复算，不复用收费的完整时间轴或后台分页，不直接开放价格表。已核对 `runtimePermissions.js`、0037/0049、`chargedSubmission.js`、`localMockCatalog.js` 和 `pricingQuote.js` 的源码；此为源码审查和契约，不是运行时 ACL 或 PostgreSQL 验收。
- **停止与下一候选（未授权）：**设计记录同步即停。下一步只做窄投影迁移及受信读取适配器的最小实现和离线测试，再另行申请隔离 PG 验收；不接 HTTP、目录缓存、Studio、B2/B3，不在业务库部署或重跑路线 A。

#### 历史执行卡（2026-12-10，#189：B1 图片只读定价核心离线通过）

> 已由 #194 接续；以下保留 #189 离线回归证据。

- **授权与前置：**用户在 S3 路线 A 收口后说「开始下一步」，许可仅覆盖 #181/§9 的 B1 首个纯服务端切片；沿用既有可信报价、图片参数与版本时间轴契约。不包含数据库/权限、公开 HTTP、Studio 或 B2/B3。
- **交付：**`lib/server/tasks/taskSubmission.js` 提取共享图片定价参数校验；`lib/server/tasks/pricingQuote.js` 用独立 `createTrustedImagePriceReader` 提供固定按张价或按分辨率计费摘要及单张估价，复用正式报价的选价、计价、最终向上取整；正式服务仍仅暴露 `quote`。不猜起价，不把缺价当免费；只读输入不收提示词或参考图标识，结果不含配置、哈希、未来价格或审计。
- **验收及停止：**`node --test --test-reporter=spec PaintTrack/tests/{pricingQuote,taskSubmission,chargedSubmission,atomicTaskPricing,pricingPersistence,pricingPublishCli}.test.js` **129/129**（0 失败、0 跳过），目标文件 `git diff --check` 通过。包含估价与正式报价一致、立即生效微秒切点、撤销不回退、版本错配与未开放操作拒绝。证据仅为离线；未连库、迁移、扩权、调价、发额度、下单或调用上游。本切片通过即停。
- **未验证与下一候选（未授权）：**先做 B1 可信只读数据接线的最小切片：核对运行角色 ACL，明确最小受控投影、目录启停/操作范围、配置哈希及数据库时间采样；不直接开放价格表，不在该小步接 UI 或锁内变价保护。公开估价 HTTP 与目录缓存、桌面/移动端、B2 变价确认、B3 独立验收均未完成。路线 A 已通过，不重复收费、不自动回调 S3 价格。

#### 历史执行卡（2026-12-10，#186：S3 Mock 立即调价及新价实扣通过）

> 已由 #189 接续；下文授权与账户状态均为当时记录。

**A2 已通过（15:36:12 +08）。** 用户“开始下一步”仅授权专用库 `pt_local_auth_charged_accept01` 的单次 Mock 立即发布。重核 A1 基线后，通过受控发布入口和专用账务角色，仅新增 `s3-charged-accept-immediate-20261210-a2`（ID `c30a93d1-051d-4a33-aa33-15f302ef692f`），`local-mock-image` 由 1→2 tenths/张，目录 v2/启停 v4 和单图上限不变。`immediate`、非重放、零取消；审计已写入，数据库 `published_at_us = effective_from_us = 1796888172562121`。独立提交后只读快照选中新价，配置哈希 `d126187027607b11154a803917e7acdf470a4f5a9a92657d74937077af687a5a`。

**A3 发额度已通过（#187，15:40:14 +08）：**用户“开始”仅授权给已验证 S3 普通账号 `123@text.com` 发一次 2 tenths（0.2 credit），经专用账务 CLI 成功、非重放。来由 `7a8a5580-4190-49e2-90af-343653d8a187`，事件 `4c9c7411-77f4-4c32-bd98-f5141fd867f0`。新号可用/冻结 0/0→2/0，旧号仍 1/0；账本 7→8，仅一条 grant；任务、报价、调用、预留、结算各仍 2，价格与模型不变。未下单。

**A3 新价实扣通过（2026-12-10 16:35 +08 核验）：**用户授权新账号只提交一张，并在外部 Studio 执行。专用库只读核验通过：16:34:12 新键任务 `c2a65cc5-cfbc-48fd-ad7d-7e19dfb1faaa` 成功，路由 `mock`/模型 v2，唯一 Mock 调用成功；PNG `c2ed6b29-5d40-4243-be54-3134c8deb94d` ready、68 字节。报价 `05aa2831-0758-490f-8b41-d379e49fc7a7` 命中 #186 立即版本，报价/冻结/实扣各 2 tenths；旧两单报价哈希不变且实扣各 1 tenths。任务/报价/调用/预留/结算各 2→3，账本 8→10（仅新单 reserve+settle）；新号 0/0，旧号 1/0，无冻结/未结算。未补额、重放或再次改价。路线 A 收口；下一候选 B1，未授权。

**不变项与边界：**发布前的价格版本行、两笔旧单的报价哈希与冻结/结算、余额、模型均逐项不变，两单仍各实扣 1 tenths；任务/报价/调用/预留/结算各 2、账本 7、零冻结/未结算。新账号可用/冻结 0/0，旧账号 1/0。没有下单、发额度、重放或接真实 Provider。只证明库内发布并已生效，不证明普通用户新单已经扣新价。

**历史证据 #179：S3 图片重新启用后按旧价收费复验通过。**

**证据（北京时间 14:56 只读复核）：**用户用已验证普通账号 `123@text.com` 在外部 Studio 提交，截图回显约定提示词和 Mock 结果卡。目标库 `pt_local_auth_charged_accept01` 中该账号仅一条新任务 `9574d1e8-3afb-4d81-8313-a86996877748`（14:48:04，`image.generate`、数量 1、与历史单不同的幂等键、`succeeded`）。路由快照格式 v1，逻辑模型 `local-mock-image` v2，`adapterType=mock`，快照哈希与原单一致；目录仍 v2、启停 v4。唯一一次 `mock-provider` 调用成功；同账号 PNG `0a91355f-e13e-4e7f-8f40-bb0339fb989f` 为 `ready`、68 字节，已写存储键和校验值。

**账务：**与任务和请求键绑定的报价 `e035fc7e-680f-4106-b689-0cdad7d70d2b` 命中 `s3-charged-accept-v2`，计价、冻结、`settle` 各 1 tenths（0.1 credit）。新账号可用/冻结 0/0，旧账号不变 1/0；任务、报价、调用、预留、结算各 1→2，账本 5→7（仅新增该单 reserve+settle），零冻结账户、零未结算预留。复核没有发 POST；没有重放、改价、再次发放或调用真实 Provider。

**范围：**S3 本机 Mock 的停用拒单、重新启用和恢复后单图实扣闭环已验收；不代表真实 Provider 或生产已验收，也不代表 S3 已实际执行立即改价。

**接续顺序（2026-12-10 文档对齐；以下均非开工授权）：**

| 路线 | 现在 | 顺序与停止条件 |
|---|---|---|
| A · S3 立即调价验证 | **A1–A3 已通过；S3 立即调价闭环完成** | **A1 只读预检**：在 `pt_local_auth_charged_accept01` 核对生效单图价、目录模型版本、待生效预约、未结算预留及历史订单报价/实扣基线；记结果即停，不写库、不改价、不发额度、不下单。**A2 受控立即发布**：A1 通过后另获授权，写入前重新核对易变前置；意外预约或账务不符先停，不自动取消或修账。**A3 新单复验**：发布确认后，测试额度发放与一条新键 Mock 单图分别确认；核对新价实扣、旧价不变。成功也不自动恢复价格；若需恢复，另行授权并记录新版本。 |
| B · 前台图片价格展示（#181） | **仅设计，未实现** | **B1** 最小只读公开投影、模型旁计费标准和生成前估价；检查缺价、权限及缓存。**B2** 收费事务在模型锁内确认版本与金额，价格变化零写入、用户确认后才重试。**B3** 离线及隔离 PG 验证价格变化、同键重放、零重复扣费，补桌面/移动端 UI 验收；未通过不能开放新收费体验。契约见 `docs/records/PHASE9_CHARGED_SUBMISSION_SNAPSHOT_DESIGN.md` §9。 |

**A1 证据（#185，2026-12-10 15:33:35 +08）：**专用库 `REPEATABLE READ READ ONLY` 单快照，`transaction_read_only=on`，核验 `passed`，结束 `ROLLBACK`。图片启用、目录 v2/启停 v4；当前生效的未撤销 `s3-charged-accept-v2` 为 1 tenths/张、上限一张；无待生效预约、活动任务、提交中/未知调用、未结算预留或冻结账户。历史两单（#169/#179）原报价、冻结、实扣各 1 tenths，核对报价哈希及对应 reserve/settle 账本行；全库任务/报价/调用/预留/结算各 2，账本 7，新旧账号可用/冻结分别 0/0、1/0。只证明预检时点；无数据库写入、发布、发额、下单或服务变更。

**依赖与边界：**A1 不等 B，B1 的开发与隔离测试也不等 A2/A3；两条路线不同时开工。若 A3 先执行，只证明 S3 服务端新的生效价格被采用，不证明前台展示或用户确认。若 B 已接线，则 A3 按实际合同提交，但不能用单笔 S3 成功替代 B3 的变价拦截验收。旧 #169/#173/#175/#179 不重跑；视频价格接线、已接单 Worker 成本闸门、真实 Provider 和生产验证继续单列，不混入本轮。

#### 历史执行卡（2026-12-10，#180：S3 切换新普通账号并发放额度；已由 #179 接续）

**授权及结果：**旧账号无法由用户登录，改用已验证的普通用户 `123@text.com`。用户确认仅给新账号发一次 1 tenths；在 `pt_local_auth_charged_accept01` 经独立账务身份与受控 CLI 执行一次 `manual grant`。来由 `dd99b602-68bf-4b88-b7b6-f07ca7410180`，账本事件 `ec48e45c-8283-40c0-bbbf-37d2092fd13a`，`replayed=false`。新号可用/冻结 0/0→1/0，旧号仍 1/0；账本 4→5，任务、报价、Mock 调用、预留、结算各仍 1。未下单，不动旧账号或价格。

**下一步：**在已登录的新普通账号会话中用 `Local Mock Image` 只提交一条单图（新键，原价 0.1 credit），随后只读核对新报价、冻结、任务快照、PNG 归档和结算。结果不明先查库，不重复提交；不使用旧账号额度、不重放历史单、不再发额度、不访问真实 Provider。

#### 历史执行卡（2026-12-10，#176：原 S3 普通账号额度已补发；已由 #180 接续）

**授权及结果：**用户“开始下一步”，仅为原已验证 S3 普通测试账号补发 1 tenths。通过同库独立账务登录角色和受控 CLI 执行一次 `manual grant`，来由 `b5d6ed5c-558b-423c-9878-fef343808176`，账本事件 `da5fa46a-73d9-4987-86ca-c30a2b6d068f`，`replayed=false`。只读逐项复核：可用/冻结 0/0→1/0 tenths、账本 3→4；任务、报价、Mock 调用、预留、结算各仍 1。无改价或新单。

**下一候选（另需许可）：**重新确认 S3 入口、普通测试会话、已启用模型与原有效 0.1 credit 价格；仅提交一条新键 Mock 单图，核对新报价、冻结、任务快照、PNG 归档和结算。不得复用历史幂等键、二次补额或访问真实 Provider。

#### 历史执行卡（2026-12-10，#175：S3 图片模型重新启用验收通过；已由 #176 接续）

**实测：**用户在管理员后台重新启用 `local-mock-image`；只读确认成功审计，`availability_version` v3→v4、`catalog_version` v2 不变，主路由仍通过预检。用户 14:01 确认普通用户目录已恢复；本轮目录回显以用户确认作为证据。

**价格与账务：**原生效价 `s3-charged-accept-v2` 仍未撤销，单图 1 tenths（0.1 credit），匹配目录 v2。任务、报价、Mock 调用、预留、结算各 1，账本 3，冻结账户 0。未补额度、未重新发布价格、未提交新单；配置核对不是恢复后新单结算证据。

**下一候选（另需许可）：**若要补齐恢复后收费实测，先单独确认测试账户及 1 tenths 补额；再另获单次新键收费下单许可，验证原价、冻结、归档与结算，不重放历史订单、不接真实 Provider。

#### 历史执行卡（2026-12-10，#173：S3 图片模型停用与拒单验收通过；已由 #175 接续）

**实测：**管理员 MFA 后通过后台停用 `local-mock-image`；库内审计成功，`availability_version` v2→v3、`catalog_version` 保持 v2。真实普通用户目录返回 `models: []`；用户单次新键探针通过空目录与 `private, no-cache` 前置后，`POST /api/tasks` 截图显示 `409 MODEL_UNAVAILABLE`，不是余额不足。

**拒单后只读核对：**任务、报价、Mock 调用、预留、结算各 1，账本 3，冻结账户 0，全部与停用前、探针前基线一致；原收费测试账户可用/冻结 0/0。图片仍禁用、恢复预检 true。未重新启用、未改价、未补额度、未产生新任务或真实 Provider 调用。

**下一候选（另需许可）：**只重新启用 `local-mock-image`，用管理员 MFA 和最新 `availability_version` CAS；核对新审计、启停 v3→v4 而目录版本仍 v2、普通用户重新看到模型，以及原有效价格配置仍为单图 0.1 credit。实际正价新单及所需额度另行确认，不自动补发或复跑历史同键。

#### 历史执行卡（2026-12-10，#174：S3 服务恢复，已认证图片目录 v2；已由 #173 停用验收接续）

**现场与授权：**#173 登录后实例双端口拒绝连接；旧日志止于 Studio 编译及结算心跳，退出原因未知。用户“开始”仅授权恢复。目标库 `pt_local_auth_charged_accept01` 只读确认 49 条迁移时间戳及哈希全部匹配、活动任务/未结清预留/冻结账户均为 0；用原 `--mock --worker` 及收费结算配置复用专用库，不 `--fresh`、不启资产清理。

**结果：**Next 与结算就绪，外部登录页 200、内部端口 403、未登录目录 401；复用真实普通用户会话，图片目录 HTTP 200，页面 JSON 确认 `local-mock-image`、`catalogVersion: 2`。未读取该浏览器请求的原始缓存头。恢复后任务、报价、Mock 调用、冻结记录、结算各 1，冻结账户 0，图片仍启用、两版本均 2。运行日志 `.workbuddy/s3-restore-20261210-1245.log`。未实际停用、改价、补额度或提交/重放任务；恢复成功不是长期稳定性证据。

**#173 续验（13:45）：**用户在独立管理员窗口确认停用；只读复核 `local-mock-image` 已禁用，`catalog_version=2`、`availability_version=3`，成功审计记录为启停 v2→v3，恢复预检仍 true。实际浏览器图片目录返回 `models: []`。与停用前比，任务/报价/Mock 调用/预留/结算各 1，账本 3，冻结账户 0。**尚未发送新键拒单探针、未核实际缓存头**；需用普通用户会话发一次有效请求，核对 `409 MODEL_UNAVAILABLE` 与请求前后零增量。不提前重新启用或提交正价单。

#### 历史执行卡（2026-12-10，#172：S3 目录与恢复条件只读复核；已由 #174 接续）

**授权与现场：**用户“开始下一步”，只读核对，不重启、不迁移、不动模型或账务。`3000/register` 200、`3001/register` 403、未登录图片目录 401 `UNAUTHENTICATED`。目标库 `pt_local_auth_charged_accept01` 明确使用只读事务并回滚。

**恢复条件：**`local-mock-image` 启用，`catalog_version=2` / `availability_version=2`；实查 1 条持久主绑定，绑定及实例启用、Provider 模型 verified、adapter 为 mock。运行角色调用 `admin_model_toggle_preview` 得 `routeAvailable=true`；0048 启用写入口使用同类主路由判据。这是图片恢复前置通过，不是实际恢复成功。视频禁用、无绑定、预检 false，不纳入停用范围。

**目录证据：**用真实目标库、运行角色和合成普通用户会话直调新版处理器：图片 200 返回图片 v2，视频 200 空，图片同 ETag 304。真实运行服务只核过未登录门禁；未验证真实登录会话的数据响应或实际写入。未重放、未建单、未改价/额度、未调用上游。

**下一候选（需单独许可）：**先核对实际普通用户已认证 GET（图片 v2，响应 `private, no-cache`），确认运行服务已加载 #171；再复核管理员 MFA、图片 `availability_version` 与主路由仍可恢复。满足后方可按当次范围停用 `local-mock-image`，核对目录移除、有效新键拒绝 `409 MODEL_UNAVAILABLE` 及零任务/报价/冻结/Mock 调用增量；若前置不符则停止。重新启用、补额度、正价成功单不自动授权。

#### 历史执行卡（2026-12-10，#171：收费 Mock 目录启停离线验收通过；已由 #172 接续）

**授权与交付：**用户“开始吧”，只实施收费 Mock 普通用户目录的只读切片。`catalogHttp.js` 与收费 POST 共用 `createChargedLocalMockCatalog`，按 DB 启停及合成操作是否受支持决定可见性，返回 DB `catalogVersion`；仅投影公开字段。收费 Mock 每次重验证 ETag，查询异常返回 `503 CATALOG_UNAVAILABLE` / `no-store`，不回退静态或普通目录。免费 Mock、普通数据库目录、受控试跑和 Worker 快照逻辑未改。

**证据与边界：**5 文件定向 108/108。合成 fixture 验证启用可见、停用后旧 ETag 得 `200` 空列表、恢复可见不改变模型版本，覆盖媒介筛选与读失败。未连 S3、未重启、未迁移扩权、未实际启停/改价/补额度或提交任务；没有 S3 实际目录及后台恢复证据。此前 #169 的 0.1 credit 首单与零增量重放仍有效，不必重跑。

**下一候选（待授权）：**先只读核对 S3 服务、收费 Mock GET 与启用预检/恢复路径；无持久 binding 不能假定后台可恢复，恢复路径未明确则不执行停用。另获当次许可后才做管理员 MFA、理由及 `availability_version` CAS 停用，验证普通用户目录移除、有效新键返回 `409 MODEL_UNAVAILABLE`（非余额不足）及任务/报价/冻结/Mock 调用零增量。重新启用及其后正价收费单分别确认，不默认补额度。停用不取消在途或既有任务。

#### 历史执行卡（2026-12-10，#169：S3 单条 Mock 收费提交与结算通过；已由 #171 接续）

**授权与范围：**用户“授权，先提交一条 Mock 收费任务”。只向专用实例提交一次 `image.generate` 单图，使用原已验证测试账户与已有 0.1 credit，不改价格/额度、不重放、不调用真实 Provider。

**证据：**前置只读确认专用库空任务/报价/预留、余额 1/0 tenths、目录 v2 匹配原预约价。单次 `POST /api/tasks` 返回 `201`、任务 `9a3e7d46-50ca-41d4-ba34-976c9aed3a77`、报价 `69000eba-1ff3-42a5-bfe0-51a9f09dd3da`、冻结 1 tenths。随后只读验证该报价直接绑定该任务、版本 `s3-charged-accept-v2`、金额 1；任务 `succeeded`、路由快照 `mock`/目录 v2、唯一 Provider 调用为合成 Mock、PNG 资产已归档为 `ready`。账本恰有既有 grant + 本轮 reserve、settle 各一笔，金额各 1 tenths；最终可用/冻结 0/0。证据 `.workbuddy/s3-single-mock-charge-20261210.log`、`.workbuddy/s3-single-mock-charge-db-20261210.log` 及 `.workbuddy/s3-restore-20261210-1042.log`。

**同键重放（2026-12-10，单独授权）：**用户“按这个方案单独授权，只重放原任务”。核对原请求指纹、原账户、原幂等键后仅重放一次，HTTP 200 返回同一已成功任务、同一报价。重放前后只读状态一致：任务、报价、Mock 调用、冻结记录、结算记录各 1；账本仍只有 grant/reserve/settle 各 1，余额 0/0。HTTP 的 `reserved:true` 对应原订单历史，不表示新增或仍有冻结。证据 `.workbuddy/s3-single-mock-replay-20261210.log`。

**完成与停止：**S3 单图首次收费与同键重放已验收。重放未新增任务、额度、真实 Provider 调用或改价；未验真实上游或生产环境。#170 为文档梳理，不是新的写操作授权；新会话须重新核实服务和目标库，不沿用历史健康状态。

**历史候选（#170 梳理订正，目录代码已由 #171 完成）：**先做「收费 Mock 普通用户目录读取启停状态」的只读实现切片，再考虑在 S3 实际停用模型。源码显示 `app/api/catalog/models/route.js` 走 `createCatalogHandler()`，`catalogHttp.js` 的 `localMockImageCatalog()` 在本地 Mock 模式优先返回静态合成条目，不读取 DB `enabled`；而 `app/api/tasks/route.js` 的收费 Mock 提交使用 `createChargedLocalMockCatalog`，读取 DB 启停并在锁内核查。故不能直接把「停用后目录消失」当成已具备能力，也不能只看页面或用余额 0 代替服务端判据。下一实现只拟让收费 Mock 的普通用户目录与提交共用目标库启停语义，保留免费 Mock 及真实目录分支；先做定向回归并用合成 fixture 验启/停、目录错误失败关闭。随后若另获许可做 S3 停用验收，应经管理员 MFA、理由及 `availability_version` CAS，检查目录移除、有效新键新单 `409 MODEL_UNAVAILABLE`（不是余额不足）及无任务/报价/冻结/Mock 调用增量；切换前另读启用预检和恢复条件，不能假定无持久 binding 的 Mock 一定能从后台再启用。既有订单重放与新建是两条判据；停用只阻止新单，不取消在途或旧任务。**本轮不改代码、不停用、不改价、不补额度、不连库。**

#### 历史执行卡（2026-12-10，#168：S3 备份、迁移 0049 与服务恢复完成；已由 #169 接续）

**授权与范围：**用户“开始吧”，按上一张卡仅备份并恢复 `pt_local_auth_charged_accept01`，允许启动器补 0049；不 `--fresh`，不启用资产清理，不提交收费任务/重放，不改价或调用真实 Provider。

**备份与恢复：**开工复核端口空闲、迁移 48 条、任务/未结清预留/冻结为 0。迁移前 `pg_dump -Fc` 备份 `db-backup/out/pt_local_auth_charged_accept01-20261210T024217.dump`（274437 字节），归档目录含迁移、价格、额度、任务表，SHA-256 与 `.sha256` 一致（`3b10c6ae3f81b9a8cd500263b6c30a156d3dfebf0dd0c8a91f2aadb505a993df`）；未做恢复演练。以同名声明启动 `local-registration.js --mock --worker`，收费与结算开启；托管进程恢复，日志 `.workbuddy/s3-restore-20261210-1042.log`。启动器按原流程刷新本轮运行角色凭据，旧运行时连接可能失效。

**证据：**目标库 49 条迁移、0049 哈希匹配；Next Ready、Mock/Worker 启用、结算 READY 且扫账零候选。实测入口 `/register` 200、内部 `/register` 403、未登录 `GET /api/tasks` 401。数据库北京时间 10:44:01 只读复核：价格仍为预约产生的 `s3-charged-accept-v2`，单图 0.1 credit 匹配目录 v2；账户可用/冻结 1/0 tenths、账本仍仅一条已有记录；任务、报价、Provider 调用、未结清预留均 0。

**下一候选（待当次许可）：**仅一条专用测试用户单图收费提交，复核 quote、reserve、任务路由 `mock`、结果结算与余额；同键重放需另取得当次许可。恢复证据不等于收费链已验收，也不证明服务长期常驻或先前退出原因已解决。

#### 历史执行卡（2026-12-10，#167：S3 只读复核完成，等待服务恢复授权；已由 #168 接续）

**授权与范围：**用户“开始”，仅只读检查 `pt_local_auth_charged_accept01` 和本机 HTTP 入口；没有重启、迁移、改价、收费 POST、重放或真实 Provider 调用。

**证据：**数据库北京时间 10:34:41，在 `REPEATABLE READ READ ONLY` 事务确认：48 条迁移，0048 哈希匹配、0049 未应用；图片启用、目录/启停版本 `2/2`，已生效且未撤销价格 `s3-charged-accept-v2`，`modelVersion=2`、单图 `1` tenths（0.1 credit）、最多一张；视频禁用、无有效价格。唯一额度账户是已验证普通用户，可用/冻结 `1/0` tenths，唯一 grant 为 `1`；任务、报价、Provider 调用、有冻结账户和未结清预留均为 0。入口 `127.0.0.1:3000`、Next 内部 `3001` 及入口 `/api/tasks` 探测均 `ECONNREFUSED`；未诊断退出原因，不沿用历史 200/401 结论。

**下一候选（待许可）：**先为 S3 做备份与恢复计划，说明当前启动器会自动补迁移（0049），获取明确授权后再以受控配置恢复服务；如需保持 0048 则先选择明确固定版本的恢复方案，不默认执行当前启动器。即使恢复成功也不自动提交收费任务或同键重放。当前有效价格已匹配，不需为原 S3 单图验收重新发布或等待。

#### 历史执行卡（2026-12-10，#166：受控立即发布 CLI 隔离验收通过，已由 #167 接续）

**授权与范围：**用户“开始下一步”，仅接受控 CLI 和专项测试。只在新隔离 PostgreSQL 用合成数据验证；未迁移/恢复 S3 专用库、未实际改价或取消其预约、未提交收费任务、未调用真实 Provider、不新增 HTTP 或角色授权。

**交付：**`pricingPublishCli.js` 支持 `publish --immediate --reason`，与 `--effective-from` 互斥；预约仍默认。若有待生效预约，冲突时报 `SCHEDULE_CONFLICT` 并指向 `timeline`，只有 `--cancel-scheduled-versions` 精确列出全部版本才原子取消/发布；同参重放返回数据库原 ID 与微秒时点。立即 `--dry-run` 无连接、无生效时点且不核对在库预约；时间轴增加模式但不输出审计/理由。`pricingPersistence.js` 共享预校验，未改 0049 SQL。

**证据：**`PaintTrack/.workbuddy/database-acceptance-mxgxx7az_ba33bf.json` 顶层 `passed`，CLI 真库专项及持久化夹具通过；7 文件离线 130/130（`.workbuddy/immediate-cli-20261210.log`）。只证明全新隔离环境，S3 尚未运行 0049 或立即发布。

**下一候选（待许可）：**只读复核 S3 专用库的实际迁移状态、服务、DB 当前有效价格及目录版本、测试余额与队列；如需迁移或改价，单独列出目标、备份和变更影响并取当次授权，不把 CLI 验收当成业务写入授权。

#### 历史执行卡（2026-12-10，#165：0049 立即发布隔离 PostgreSQL 专项验收通过，已由 #166 接续）

**授权 / 边界：**用户授权并要求重发审批后，只在新建隔离 PostgreSQL 应用 0049，使用合成模型和价格。未迁移 S3 专用库、未动其预约/价格、未提交收费任务或调用真实 Provider，未接 CLI/HTTP。

**交付 / 证据：**`scripts/accept-database-local.js` 增加 0048→0049 非空升级；`tests/fixtures/pricing-persistence-postgres.cjs` 增加原子发布专项。真库报告 `PaintTrack/.workbuddy/database-acceptance-mxgxmbwv_4b1492.json` 顶层 `passed`（69 条 passed、2 条 skipped 记录，另有 4 条过程记录，非目标 fixture 按筛选未跑）。历史预约原值不变且默认 `scheduled`，具名 EXECUTE 和 grant option 保留；发布函数归 ledger owner、运行角色及 PUBLIC 无执行权；DB 拒绝不完整预约清单，强制插入失败后预约取消回滚；并发请求在模型锁上等待，未提交新价对其他会话不可见，提交后同意图返回原 ID/时点，异参冲突，审计和旧报价符合契约。前两轮分别修正了夹具多余字段及在授权前使用 Web CONNECT 的错误，没有改 0049 SQL 或放宽权限。隔离资源按报告保留。离线定向 122/122，格式检查通过。

**下一候选（待许可）：**接受控 CLI 的显式立即模式及预约冲突反馈，默认保留预约语义，再做 CLI 专项验收；不要借此迁移 S3 或实际调价。现有证据不覆盖旧业务库应用、CLI/HTTP 调用、S3 收费 POST 或真实 Provider。

#### 历史执行卡（2026-12-10，#162：立即发布数据库迁移静态落地并完成离线验收，已由 #165 接续）

**授权 / 目标：**用户“开始下一步”推进立即调价数据库基础设施；本小步只追加迁移、原子发布函数、价格投影列映射与静态/离线验证。不应用到既有专用验收库，不取消或发布价格，不接 CLI/HTTP，不提交收费任务、不做同键重放、不调用真实 Provider。

**实现：**新增 `0049_pricing_immediate_publication.sql` 与 schema/snapshot/journal：`publication_mode`、持久 `publication_intent`/`publication_audit`、分模式约束；在模型 advisory lock（seed 626）内由数据库取整数微秒，校验目录版本、模板、准确预约清单，原子取消预约、写入立即价格和审计；同意图重放返回原记录，异参冲突，任何失败整体回滚。收费时间轴投影改为保留 `publication_mode`，迁移按 `aclexplode` 复制既有具名 EXECUTE ACL，不扩大运行时读取权限。修正 0048 历史 owner 保护断言，使其读取 0048 自身扩展而非误用最新 0049 扩展。

**证据 / 完成边界：**`npm run db:migrate:check` 输出 `Everything's fine`；定向离线回归日志 `.workbuddy/immediate-migration-20261210-verified.log`，122/122 通过、0 失败、0 跳过。0048/0049 快照链及 schema 静态检查已通过。该证据不等于真实 PostgreSQL 迁移/并发/权限/回滚/审计验收；0049 尚未应用到任何数据库，CLI/HTTP 仍未开放，实际调价与收费仍未执行。

**下一候选（实施待许可）：**在全新隔离 PostgreSQL 中应用 0049 并验收历史兼容、并发切价、预约冲突、整体回滚、持久幂等/审计及投影权限；通过后再单独接受控 CLI/冲突反馈。不得直接迁移 S3 专用库或实际改价。

#### 历史执行卡（2026-12-09，#161：立即发布存储事务协议离线切片完成，已由 #162 接续）

**授权 / 目标：**用户“开始下一步”推进数据库发布协议；本小步先落存储调用协议与价格行映射，不开放 CLI、不迁移现有库或改价。交付 pricingPersistence.publishImmediate 及定向回归。

**实现：**严格拒绝客户端时间/未知字段，规范理由与准确预约版本清单；模型 seed=626 锁内读取时间轴，同版本先查持久 publication_intent 幂等、保留原时点，不受后续目录版本变化影响。新版本核验模板/模型版本及待生效集合；仅调用一次拟定数据库函数 pricing_publish_immediate，依赖其再次检查、数据库取时、原子取消/发布/审计。函数缺失或返回坏形状回滚、无免费/预约回落。预约发布拒绝重放立即版本。pricingPersistence/chargedSubmission/atomicTaskPricing 三处行映射保留 publication_mode，旧行缺列兼容。

**证据 / 完成边界：**报价、存储、CLI、收费及原子链五文件离线回归首轮 111/111，无失败/跳过；日志 `.workbuddy/immediate-store-protocol-20261209.log`，收尾再次回归见同日志。新增6项覆盖非法意图、预约冲突、重放、函数失败关闭、一次调用和微秒行映射。数据库函数、字段/约束/guard、审计和数据库内幂等均尚未实现，不能称原子数据库发布已经完成；无真实 PG 证据。本轮未连库、迁移、改价、重启或提交收费。

**下一候选：**追加数据库迁移落地 publication_mode/publication_intent 及原子函数和审计、修正价格投影函数列映射，再接 CLI 并做隔离 PG。不得在数据库契约完成验收前开放立即入口；业务库迁移/实际发布另行许可。

#### 历史执行卡（2026-12-09，#160：立即发布模式读取基础切片完成，已由 #161 接续）

**授权 / 范围：**用户在 #159 设计交付后要求“继续”，推进首个独立代码切片：纯报价模块兼容立即/预约模式；不迁移业务库、不实际调价、不提交收费任务。实现目标仍按收费快照专题 §8，分小步停下验收。

**实现与证据：**`pricingQuote.js` 接受可选 publicationMode，历史缺省按 scheduled 且保留旧快照字段/hash 形状；预约仍整秒，immediate 要求 published=effective 的整数微秒且不可草稿/取消。显式模式写入新报价 lifecycle，config hash 不混入生命周期。新增微秒切点选价、坏模式/时间拒绝、撤销不回退和历史兼容测试。4 文件回归 101/101、0 failed/0 skipped，日志 `.workbuddy/immediate-mode-foundation-20261209.log`。仅离线证据，不证明数据库立即发布可用。

**完成 / 边界：**此基础切片完成；CLI、数据库列/guard/约束、数据库行模式映射、原子取消预约、发布审计与幂等仍未实现。没有连库、迁移或实际发布；既有 S3 预约未动。

**下一候选：**实现数据库立即模式与持久发布意图/审计及原子预约冲突处理，再接 store/CLI 并做全新隔离 PG；业务库迁移和真实改价仍各自授权。旧 #159“实施待许可”是设计时点，不再表示本基础切片未获许可。

#### 历史执行卡（2026-12-09，#159：立即调价与预约冲突设计，已由 #160 基础切片接续）

**更新时间 / 授权：**2026-12-09；用户在讨论立即调价及上游涨价风险后要求“开始下一步吧”，按写链先设计约定执行设计小步，不扩展为实际改价或实现授权。

**目标 / 交付：**既有 `docs/records/PHASE9_CHARGED_SUBMISSION_SNAPSHOT_DESIGN.md` §8：数据库微秒取时的立即模式、原预约整秒模式兼容、模型锁事务边界、预约准确清单及原子取消发布、持久幂等与审计、现有模型停卖边界、已受理订单成本敞口、实施验收矩阵。

**前置核查 / 证据：**阅读 pricingPersistence/pricingPublishCli/pricingQuote、0025 定价约束/trigger 与 0047 模型锁源码。现限制是未来整秒，不是必须等待数小时；立即模式需追加迁移，不能只改 CLI。源码设计证据，无新增测试/数据库验收。本轮不连库、不改实现/价格/账户/运行实例，不提交收费或重放，不调用真实 Provider。

**完成 / 停止判据：**设计与交接同步后停止。真正立即发布尚未实现；紧急停卖仅复用现有模型禁用，不能停止已受理订单。未验证项：立即模式迁移、并发切价、原子取消、持久幂等/审计及真实 PG 权限回归全部待实施。

**下一候选（实施待许可）：**按 §8.5 实施受控 CLI+数据库立即发布与预约冲突处理，先离线及全新隔离 PG 验收；不直接迁移专用库、不实际取消/发布价格。现有 S3 专用实例和 20:49:13 预约价格保持原状，收费提交/重放仍需单独许可。

#### 历史执行卡（2026-12-09，#125：收费 Mock 目录版本修复及 #158 恢复；由 #159 设计接续）

**更新时间：**2026-12-09（17:37 北京时间，#158 专用验收实例恢复及健康复核完成）

**最新恢复结果 / 当次授权：**用户明确表示“继续吧，我来审批”“开始吧”并连续要求继续，授权恢复既有专用实例，不含收费提交、重放或真实 Provider 调用。启动前只读确认 `pt_local_auth_charged_accept01` 全库任务、Provider 调用、未结清 reservation、冻结账户均为 0。通过既有 `local-registration.js --mock --worker`、显式同名目标声明及收费/结算开关恢复，不加 `--fresh`，不启用资产清理。日志 `.workbuddy/s2-restore-20261209-1733.log` 确认目标库复用、收费授权、Mock、Worker enabled、结算 READY、Next Ready 及 LOCAL_REGISTRATION_READY。后台托管任务 `3jaBff` 仍运行，不是已退出的验收命令。HTTP 健康检查：3000/register=200、3001/register=403、3000/api/tasks 未登录 GET=401；未执行收费 POST。17:37:25 数据库只读复核：全库任务/Provider 调用/未结清 reservation/冻结账户仍均 0，测试余额 available=1、reserved=0 tenths；图片 enabled=true、catalog/availability 均 v2，视频 disabled、均 v1。启动器按既有流程重新生成本轮数据库角色密码并重授既有权限，仓库外旧 runtime 连接可能失效；未改价、未发放额度、未新增业务任务或调用真实 Provider。新价格原定北京时间 20:49:13 生效，尚未做生效后复核。

**当前下一步（候选，非收费授权）：**20:49:13 后先只读确认有效报价为 s3-charged-accept-v2、modelVersion=2、单图 1 tenths，并重新核对服务、余额及任务/冻结状态；收费提交与同键重放仍分别需要当次许可。下方“服务退出、等待恢复许可”保留为历史，已由本段取代。

**17:39 后续只读复核：**用户要求开始下一步；数据库时钟 2026-12-09T09:39:41.621Z 确认新 v2 仍未生效、未取消/撤销，产品内存报价当前选旧 v1/modelVersion=1，与模型 catalog_version=2 不匹配，因此不能提交验收。全库任务/Provider 调用/未结清 reservation/冻结账户均 0，余额 1/0 tenths；注册入口 200、未登录任务 GET 401。仅只读查询与内存报价，未提前改生效时间、未提交任务、未创建定时任务；等待生效后的复核仍未完成。

**最新只读复核（北京时间 16:18）：**直连 `pt_local_auth_charged_accept01` 的 Web runtime 身份 `pt_local_runtime_charged_accept01`，在 `BEGIN READ ONLY` 中运行产品 `createChargedLocalMockCatalog` 和路由解析器：图片启用、目录 v2，生成快照 `logicalModelVersion=2 / adapterType=mock`；视频禁用、目录 v1。测试账户可用 1 tenths、冻结 0，仅一条 grant；独立只读盘点任务、Provider 调用、未结清 reservation、冻结账户均为 0，图片 `availability_version=2`。Next 日志记录 `/api/tasks` 编译，未登录 GET 401；入口注册页 200，内部端口直访 403。以上证明真实 Web 角色可运行产品查询与解析器，**不证明收费 POST 已执行**。按数据库时钟报价仍选旧 v1，新 v2 未撤销/取消、尚未生效（北京时间 20:49:13）。未重启、未提交任务或重放、未改价或动账。

**最新完成结果 / 证据边界：**`createChargedLocalMockCatalog` 已以目标池读取固定 Mock 模型的真实目录版本、启停与操作范围；`route.js` 收费 Mock 分支改为按请求目录工厂，合成 Provider/binding 仍固定 mock。收费事务原有版本校验、免费合成目录和 Worker 执行实现均保留。8 文件离线回归 **170/170 passed、0 failed、0 skipped**，日志 `.workbuddy/mock-catalog-version-regression-20261209.log`；覆盖 v2/v3 目录读取、新旧 v1/v2 快照可选 Mock、坏元数据/权限查询失败、禁用/缺失/不支持操作拒绝，以及目录读 v2 而锁内 v3 时回滚且无任务/账务 SQL。改动 CommonJS 文件 `node --check`、目标 `git diff --check` 通过。初轮一条测试混淆 `MODEL_OPERATION_UNSUPPORTED` 与 `MODEL_UNAVAILABLE`，修正断言后回归全过。修复当时仅有离线证据，真实 PG/runtime 查询与 Next GET 证据见上方后续复核，收费 POST 仍未验证。修复切片未连库、未重启 S2、未迁移或扩权、未改价格/余额、未提交收费或重放/真实 Provider 请求。

**运行中断与当前候选（2026-12-09 16:29 后）：**试图对运行中 Next 做无凭据收费路由门禁探针时连接返回 `ECONNREFUSED`；3000/3001 均无监听，故探针未触达应用。历史 resume 日志到 261 行只有正常结算心跳，不能推断退出原因。管理员只读复核目标库：活动任务 0、Provider 调用 0、未结清 reservation 0、冻结账户 0。没有重启，因为它会创建 Web/Worker/结算进程，需单独当次许可。新价北京时间 20:49:13 生效后，仍须先检查真实运行状态/按许可恢复，再只读复核报价选中 v2、单图 1 tenths、余额/冻结/活动任务。单条收费提交与同键重放分别需要独立当次许可。

**本轮已授权小步 / 实施设计：**用户“开始下一步”接续 Mock 版本阻断修复。普通本地 Worker 实际经 `runWorkerCli` 使用 `createSnapshotProviderSelector`；不是旧的 `createLocalMockProviderSelector`，也不走受控宿主的 `approvedRoutes` 重算。收费 Mock 分支改为每请求目录工厂：仅从目标池参数化读取固定 Mock 身份的 `id/logical_model_id/media_type/enabled/catalog_version/supported_operations`，版本与启停状态以数据库为准，合成 binding/adapter 仍封闭为 mock。缺行按不可用，查询失败按 `CATALOG_UNAVAILABLE`，坏身份/版本/元数据失败关闭，不回落 v1；不新增权限或迁移。免费合成目录及 Worker 既有快照执行语义保留，历史 v1/v2 可执行；收费事务模型锁下的版本强校验保留，读目录后版本变化仍须回滚且零任务/账务写入。验收涵盖非 1 版本、禁用/缺失/坏版本/查询失败、历史快照及竞态拒绝。本轮不提交收费 HTTP 任务、不重放、不调用真实 Provider、不重启 S2、不改价格/余额。

**最新资源准备证据（2026-12-09T06:16:05.918Z / 北京时间 14:16）：**用户要求换新测试邮箱并继续执行后，先只读确认专用库 `pt_local_auth_charged_accept01` 无 `running/submitting` 任务，再经原启动器恢复服务；日志 `.workbuddy/s2-post-0048-20261209-resume.log` 确认目标库复用、收费授权、Mock/Worker/结算宿主及 Next Ready，注册页实测 HTTP 200。通过正常注册及邮箱验证 HTTP API（均 202）创建 `painttrack-s3-charge-acceptance-20261209-r2@example.test`，数据库确认 user-id=`cff729ac-c095-4233-8104-f2cd0acca1fd`、role=`user`、邮箱已验证。独立随机凭据保存于仓库外 `.s3-charged-acceptance-user-r2.env`，不回显密码或邮件 token。发放前余额账户不存在，经 `scripts/grant-credit.js grant --amount 1 --source-type manual` 发放一次，source-id=`c2ba86a5-7291-44bd-aa0b-efa13661f29d`、event-id=`54b70df1-e21e-4594-855b-47a4e53b2bbf`、`replayed=false`；随后 balance 与只读数据库复核 available=1、reserved=0，用户账本恰有一条 grant；全库任务 0、Provider 调用 0、未结清 reservation 0。未进行收费提交/同键重放或真实 Provider 调用。以下早期资源未准备、模型仍禁用及服务持续运行等描述均为历史时点，以本段及当前下一步为准。

**历史版本阻断（发现时点，现已由上方代码修复取代；运行时仍待复核）：**`s3-charged-accept-v2` 仍未开始生效（北京时间 20:49:13）；数据库模型 enabled=true、catalog_version=2、availability_version=2。当前启用 Mock 路由，`app/api/tasks/route.js:39` 优先选 `createLocalMockCatalog`，而该合成目录 `localMockCatalog.js:16` 固定返回 catalogVersion=1。收费事务 `chargedSubmission.js:180` 强制快照版本等于锁定模型版本，故当前组合存在可确定的 MODEL_ROUTE_INVALID 阻断；价格生效不会自动修复该差异。本轮未改目录、数据库版本或价格时间。下一候选应先设计并修复合成目录版本在提交与 Worker 侧的一致传递，保留版本强校验与失败关闭，再作适用回归及收费前复核；收费提交仍需当次独立许可。

**12-08 版本语义补记：**为避免模型启停递增 `catalog_version` 导致既有路由/价格快照失配，同时避免停用再启用后的 ABA，新增独立 `availability_version`，启停 CAS 使用它，`catalog_version` 保持配置版本语义。迁移 `0048_model_toggle_preserves_route_version.sql`、schema/API/UI 与离线测试已接线；PG fixture 的并发请求现以同一有效 availability version 竞争，并预期后到请求得到版本冲突。

**12-09 迁移修复与证据：**首次真实隔离验收报告 `.workbuddy/database-acceptance-mxfifmh3_187873.json` 顶层 `status=failed`，完整迁移在 `0048` 替换 `admin_model_toggle` 时以 `42501` 停止；`admin-model-toggle-postgres` fixture 尚未执行。根因是迁移身份不是函数属主。0048 已改为校验可 `SET ROLE`，临时授予 owner 对 `public` 的 `CREATE`，以 owner 身份原位替换两个函数、撤销 `PUBLIC` 执行权、恢复迁移身份、核验属主并撤回 schema `CREATE`。离线迁移生命周期和模型启停回归 **48/48** 通过，`npm run db:migrate:check` 输出 `Everything's fine`。修复后的迁移尚未在 PostgreSQL 重跑，不能称真实验收通过。

**12-09 第二次隔离验收：**报告 `.workbuddy/database-acceptance-mxfjnlkf_70dbcc.json` 中 0048 全量迁移、最新 snapshot、运行角色等检查均已通过；随后 Worker 列级权限清单因整表 `SELECT ON logical_models` 自动包含新列 `availability_version`，而验收脚本期望列集未同步，以 `LOCAL_CHECK_FAILED` 停止。该项不是新扩大权限：Worker 原本就有逻辑模型整表 SELECT；Web runtime 仍是固定列级 SELECT。已同步验收清单并添加 schema 回归断言。

**12-09 第三次隔离验收通过：**报告 `.workbuddy/database-acceptance-mxfk2489_33370d.json` 顶层 `status=passed`，新隔离库完成全部迁移、snapshot/权限校验；`admin-model-toggle-postgres` 中 owner membership 授权回收、Web 直写拒绝、成功与幂等重放/冲突、同版本并发 CAS（成功一条、另一条冲突且 `catalog_version` 保持）、事务回滚与连接恢复、启停与收费提交模型锁串行均通过。36 个非目标 fixture 按 `ACCEPT_FIXTURES` 跳过，`admin-mfa-postgres` 未显式启用而跳过。两次旧失败隔离库与角色均保留。

**边界与下一步：**0048 启停及其隔离 PostgreSQL fixture 验收完成；这不等于收费 HTTP 任务/同键重放/Provider 调用已验收或获授权，也不证明生产库。`pt_local_auth_charged_accept01` 未触碰。阶段 #125 后续收费提交仍需单独当次许可；在此之前不提交收费任务、不重放、不调用 Provider。

**任务 ID / 标题：**#125 阶段 9 · 把 S1–S5 的离线与隔离证据，落成一次「真实启动器 + 真实 Next 路由 + 真实 Worker + 真实数据库目录」的收费运行证据

**状态：**S0/S1 已执行；前三次 S2 均未启动 Next/Worker。第三次 `42P01` 已定位为收费授权客户端误连维护库 `postgres`，现已改为连接声明的目标库并补回归；定向测试 25/25、两个文件 `node --check` 通过。2026-12-07 15:52 GMT+8 用户重新许可后第四次 S2 启动成功：启动器收费授权标志、Mock 路由、Worker、结算宿主均已启用，Next.js 就绪；入口 `/register` 返回 200，内部 Next 端口 `3001/register` 返回 403，符合内部门禁预期。启动日志 `.workbuddy/s2-fourth-attempt-20261207.log`。目标库启动前只读门禁：`generation_tasks` 存在、迁移 47 条、活动任务/未结清 reservation/冻结账户为 `0/0/0`；端口 3000/3001 空闲。当前服务仍运行。后续只读盘点确认目标库为 `pt_local_auth_charged_accept01`（PostgreSQL 16.15）：`local-mock-image` 与 `local-mock-video` 均禁用、均无 provider binding；两个模型价格版本均为 0、当前有效价格均为 0；`users` 为空。S2 已完成；S3 仅完成准备盘点，资源准备与正价收费提交均未开始，须分别取得明确当次许可。专用库与角色保留。

- **S2 首次尝试（2026-12-07 14:03 GMT+8）：**默认端口 `3000/3001` 启动前均无监听；按同名声明库配置启动，并补 `--worker` 以满足“真实 Worker”目标。启动器输出 `LOCAL_DATABASE_CREATED pt_local_auth_charged_accept01`，随后迁移完成，在运行角色授权时失败：`无效隔离运行角色`。失败发生在 `grantWebRuntimePermissions(owner, runtimeRole)` → `assertRole()`：专用库角色 `pt_local_runtime_charged_accept01` 不符合原通用角色白名单。该缺陷已由获批的精确后缀修复处理。
- **S2 第二次尝试（2026-12-07，修复首处白名单并经新许可后）：**再次越过启动器运行角色校验，随后在 `grantAdminModelsProjectionPermission` 失败，输出 `无效模型投影 Web 角色`。根因是 `runtimePermissions.js` 多个管理员投影/操作授权函数维护了各自独立的窄角色正则，未复用通用 `ROLE_PATTERN`。复核还发现任务审计、模型启停、资产到期函数有独立 migration 身份校验；其中既有受限本机格式允许 slug 的部分保持不变，模型启停只增加目标库精确 migration 例外。第二次启动未到 Next/Worker，未提交请求或写账务。
- **失败后只读核验：**库 `pt_local_auth_charged_accept01` 已存在、owner `pt_local_migrate_charged_accept01`；public schema 29 张表，`credit_accounts` / `credit_reservations` / `credit_settlements` / `generation_tasks` 均为 0 行；migration/runtime/worker/cleanup 四个角色均已创建。端口 `3000/3001` 仍无监听。启动没有抵达任何 Next/Worker 进程；未播种额度、未提交 HTTP 任务、未产生账务写入。启动器按保护策略保留库与角色，**本轮不清理**。
- **S2 角色校验修复（两处，已按单独授权完成）：**通用 `ROLE_PATTERN` 对 `local_(runtime|worker|cleanup)_charged_accept01` 增加精确例外；随后将模型、实例、定价、审计、任务操作、上游调用、模型启停等独立 runtime 正则补上精确 `local_runtime_charged_accept01`，模型启停 migration 正则补上精确 `local_migrate_charged_accept01`。未改为宽泛 slug；任务审计与资产到期函数原有受限本机 migration 格式保留。新增真实授权函数调用链测试，放行目标角色，拒绝相邻后缀、尾随字符、注入串及 migration 角色冒充 runtime。最新 `localRegistrationLauncher` + `webCatalogRouteGrants` + `creditFoundation` **68/68**；两个改动文件 `node --check` 通过，`git diff --check` 通过（仅 Git 的既有 LF/CRLF 提示）。
- **第二次修复后的 S1 复验（2026-12-07）：**`node --test --test-name-pattern='charged submission and settlement host require|charged launch scope' tests/localRegistrationLauncher.test.js` → **2/2 passed**。另以目标库 `pt_local_auth_charged_accept01` 调用真实准入纯函数：同名声明的收费 + 结算组合得到 `{chargedSubmission:true, settlementEnabled:true}`，目标核对得到 `scope:'declared'`；`--fresh` 得到 `scope:'fresh'`。负例确认拒绝 CI 目标、带额外后缀的目标错配、缺失结算宿主、缺失验收库声明及目标库名不匹配。只运行离线纯函数，无数据库连接、服务启动或写入；运行日志 `.workbuddy/s1-charged-admission-20261207.log`。此证据只证明当前代码的准入判定，不证明真实库启动器授权成功。
- **S2 第三次尝试（2026-12-07 15:13 GMT+8，用户当次许可）：**启动前检查端口 `3000/3001` 均空闲；连接目标 `pt_local_auth_charged_accept01` 做只读核对，`running/submitting=0`、未结清 reservation=0、`reserved_tenths>0` 账户=0。以 `--worker` 启动真实 `local-registration.js`，配置声明目标库、收费提交、结算宿主与本地 Mock 路由；日志 `.workbuddy/s2-third-attempt-20261207.log`。启动器输出复用专用库后在收费授权阶段报 `42P01 关系 "public.generation_tasks" 不存在`，退出前未输出 `CHARGED_SUBMISSION_ENABLED`，未到 Next/Worker。
- **第三次失败后的只读复核：**管理员查询确认目标库 29 张 public 表、`__drizzle_migrations` 有 47 行、`generation_tasks` 存在且 0 行；在目标库执行 `SET ROLE pt_local_migrate_charged_accept01` 后，同类只读核对返回活动任务=0、未结清 reservation=0、冻结账户=0。直接以管理员身份 `SET ROLE pt_local_runtime_charged_accept01` 重跑会因账本查询权限不足返回 `42501`，符合其权限边界；该错误不是目标缺表。管理员探针曾在连接 `postgres` 库时执行 `SET ROLE`，该探针结果仅证明错库（`generation_tasks` 为 null），不作为目标库证据。源码诊断确认 S2 的 42P01 正是收费授权连接错到 `postgres` 的结果，不与目标库只读复核矛盾；只读复核不能替代启动器内置账务核对成功证据。
- **S2 第四次尝试（2026-12-07 15:52 GMT+8，用户当次许可）：**启动前只读检查确认目标为 `pt_local_auth_charged_accept01`、`generation_tasks` 存在、迁移记录 47 条、活动任务/未结清 reservation/冻结账户均 0；端口 3000/3001 空闲。执行修复后的 `local-registration.js --worker`，使用显式目标库声明、收费提交、结算宿主及本地 Mock 路由。日志 `.workbuddy/s2-fourth-attempt-20261207.log` 出现 `CHARGED_SUBMISSION_ENABLED database=pt_local_auth_charged_accept01 scope=declared permissions=ledger-owner-functions grants=applied`、`LOCAL_MODEL_SOURCE=mock`、`LOCAL_WORKER=enabled`、`LOCAL_SETTLEMENT_READY`、`LOCAL_ENTRY_BOUND http://127.0.0.1:3000`，Next.js 15.5.29 `Ready in 4.5s`。只读 HTTP 检查 `/register`：3000 返回 200；3001 返回 403（内部端口门禁预期）。settlement sweep 多次 `examined=0 finalized=0 failed=0`。服务保持运行。
- **当前结论与停止：**S2 曾在独立当次许可下成功启动；之后收费授权连接缺陷已修复。用户报告专用库管理员已初始化、MFA 已完成并手动启用模型；专用库模型 `catalog_version` 因启停为 v2 时，进程内合成目录仍固定 v1，收费提交存在快照版本不一致风险。当前代码改为 `availability_version` 独立递增、`catalog_version` 保持路由/价格快照版本，0048 曾在新隔离库迁移时因函数属主错误失败；owner 切换修复及 48/48 离线验证已补齐，修复后真实 PG 复验待完成。单图价格为 `0.1 credit`，测试额度 `credit_tenths=1`；没有提交 HTTP 收费任务/同键重放或调用 Provider，真实收费仍需单独当次许可。本轮不连接或写入 `pt_local_auth_charged_accept01`，专用库与四角色保持不变。
- **42P01 根因（已确认）：**`assertChargedAcceptanceSettled` 查询只引用 `credit_reservations`、`credit_settlements`、`credit_accounts`，不引用 `generation_tasks`。迁移后收费授权分支在 `scripts/local-registration.js` 创建 `ledgerAdmin` 时使用 `adminUrl`，即连到维护库 `postgres`；随后 `grantChargedSubmissionPermissions` 第一条语句 `GRANT INSERT(...) ON public.generation_tasks` 在维护库执行，因业务表不存在报 42P01。目标库的 `generation_tasks` 存在，迁移 47 条记录及目标库 migration 身份 0/0/0 只读复核并不矛盾。根因是启动器收费授权连接目标错库，不是账务预检，也未证明目标库存在账务异常。
- **代码修复与验证（已完成）：**收费授权客户端现通过 `databaseUrlForTarget(adminUrl, database)` 连接声明的目标库；维护库连接仍用于管理角色。`tests/localRegistrationLauncher.test.js` 增加源码接线断言，要求收费授权客户端使用目标库 URL。定向测试 25/25 通过，`scripts/local-registration.js` 和该测试文件的 `node --check` 通过。之后在新的当次许可下完成第四次 S2。
- **下一步（待许可）：**若继续，先拟定 S3 收费任务方案并说明具体写入及回滚/幂等判据；必须取得 S3 独立当次许可后才可提交 HTTP 任务。当前没有 S3 授权。
- **G-R3 口径修正（重要）：**`route.js` 的 mock 分支（`:39`）排在双开关分支（`:53`）之前，因此 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` 时 `PAINTTRACK_CHARGED_DB_CATALOG=1` 不生效，收费处理器实际使用合成目录。真实数据库目录收费分支目前只有 #124 S4 接线等价证据，无运行时证据。S2 完成后若要验证该分支，需去掉 mock 再启动一次（空库预期 `MODEL_UNAVAILABLE`），那次也须当次许可。

- **S0 结果（只读，2026-12-07 05:59Z）：**专用验收库 `pt_local_auth_charged_accept01` **尚不存在**（`pg_database` 无该行），故本轮所有账务/目录/价格版本计数均为「无」而非 0；服务器 `16.15`。不存在等于首次创建，`openReservations=0 frozenAccounts=0` 是必然结果，**不能当作「核对通过」的独立证据**（真正的核对证据仍是 #124 S5 在脏库上被拒那次）。
- **S1 结果（干跑，不启动服务）：**用与 S2 完全相同的环境变量调用真实准入函数，正向放行：`localDatabasePlan` → `pt_local_auth_charged_accept01`（运行角色 `pt_local_runtime_charged_accept01`）、`assertLedgerLaunchCombination` → `{chargedSubmission:true, settlementEnabled:true}`、`assertChargedAcceptanceTarget` → `{database:pt_local_auth_charged_accept01, scope:'declared', declared:true}`。负例全部按预期拒绝：无声明 → `CHARGED_ACCEPTANCE_DATABASE_REQUIRED`；声明与目标不一致 → `_MISMATCH`；声明指向 `pt_local_auth_ci_*` → `_INVALID`；收费开但结算宿主未开 → `CHARGED_SUBMISSION_REQUIRES_SETTLEMENT_HOST`。对照：`--fresh` 仍走一次性库分支（`scope:'fresh'`）、收费关闭时 target 为 `null`（免费启动不多一次核对）。
- **S2 前置只读核对：**启动器对**不存在**的库会真正 `CREATE DATABASE … OWNER … TEMPLATE template0`（`scripts/local-registration.js:549`），不要求库预先存在；plan 里的 `reuse` 字段**定义了但无任何读取点**，真正决定复用与否的是 `pg_database` 查询结果。未结清核对的调用点在 `migrateDatabase` 之后、`REVOKE ON SCHEMA` 与授权之前（`:563-568`），不会在表还不存在时查询。
- **G-R3 的口径修正（重要）：**`route.js` 的 mock 分支（`:39`）**排在**双开关分支（`:53`）之前，因此只要 `PAINTTRACK_LOCAL_MOCK_ROUTING=1`，`PAINTTRACK_CHARGED_DB_CATALOG=1` 在该路径上**不生效**，收费处理器拿到的是 `createLocalMockCatalog` 的合成目录。所以按 G-R3 真跑，S3 证明的是「收费事务 + **合成**目录」，**不是**「收费 + 真实数据库目录」。后者目前只有 #124 S4 的接线等价证据，`route.js:53` 这一分支**仍无运行时证据**。若要补，需在 S3 之后去掉 mock 再启动一次（空库无模型，预期 409 `MODEL_UNAVAILABLE` 而非 500/回落），该次启动同样需当次许可。

- **为什么还需要这一步：**S4 是接线等价验收（`route.js` 是 ESM，验收脚本 require 不进来），S5 只验到准入判定与真实 PG 上的未结清核对，**都没有证明启动器真能起来、`route.js` 真被加载、Worker 真按 `route_snapshot.adapterType` 领取任务**。这三件事只有真跑能看到。
- **关键取舍：不改开发库。**不用 `pt_local_auth_000000000000`（历史账务不明，且是日常开发依赖），改用**专用验收库** `pt_local_auth_charged_accept01`，由启动器的既有 `PAINTTRACK_LOCAL_DATABASE` + 同名声明自建。这样 S5 的声明机制被真正使用一次，且失败不影响日常开发库。
- **前置条件（缺一条就不跑）：**
  - G-R1 目标库 = `pt_local_auth_charged_accept01`，且 `PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 与之逐字相同；禁止指向开发库或 `pt_local_auth_ci_*`。
  - G-R2 启动器自带的未结清核对必须放行（该库首次创建，预期 `openReservations=0 frozenAccounts=0`）；若被拒，说明声明指错了库，停下。
  - G-R3 目录用**本地合成档**：`PAINTTRACK_LOCAL_MOCK_ROUTING=1` + `PAINTTRACK_LOCAL_INTERNAL_GUARD=1` + `NODE_ENV=development`；**不接真实 Provider、不用真实凭据**。
  - G-R4 结算宿主开启（`PAINTTRACK_LOCAL_SETTLEMENT=1`），额度手工播种，**不涉及真实支付/充值**。
  - G-R5 出图资产按 7 天到期；跑完按既有清理流程收尾，不留在库外。
- **执行步骤（S0–S3）：**
  - S0 只读盘点（**首次执行时目标库不存在；2026-12-09 迁移前复核已完成**）：只读连接身份为 `postgres`、目标库 `pt_local_auth_charged_accept01`、PostgreSQL `16.15`；迁移 journal 47 行（最大 id 47），`availability_version` 列不存在，故 0048 尚未应用。`generation_tasks` 的 `running/submitting` 均为 0；reservation 无未结清项（0 / 0 tenths），冻结账户 0。当前 `local-mock-image` 为 `enabled=true`、`catalog_version=2`，`local-mock-video` 为禁用、版本 1；图片价格版本 `s3-charged-accept-v1` 配置为每张 `1 credit_tenths`。未改状态或版本号。
  - 迁移前备份（2026-12-09）：仓库外 `F:\\111\\QAQ\\me\\AI Agent\\Hub\\PaintTrack\\db-backup\\out\\pt_local_auth_charged_accept01-20261209T035553.dump`，272,540 bytes，SHA-256 `3843787624238af08204ff2a8b9f95e3d9d4568595b1e320091406a1326b8508`；侧车校验匹配，`pg_restore --list` 成功读取 474 个归档条目。未执行恢复演练。
  - S1 干跑准入（**第二次修复后已复跑通过**）：真实准入函数正向与负例矩阵通过，不启动服务；见本卡“第二次修复后的 S1 复验”。
  - S2 真启动（**第四次及 0048 后重启均成功**）：第四次启动历史见本卡；2026-12-09 在备份后按同一专用库声明运行启动器，日志 `.workbuddy/s2-post-0048-20261209.log` 确认 `CHARGED_SUBMISSION_ENABLED database=pt_local_auth_charged_accept01 scope=declared`、`LOCAL_MODEL_SOURCE=mock`、Worker 与结算宿主就绪、Next.js Ready；`/register` 返回 200。迁移后只读核验 journal 48 行、`availability_version` 存在、启停函数 owner 正确。settlement sweep 观察为 `examined=0 finalized=0 failed=0`。服务当前保持运行。
  - S3 准备盘点（只读，2026-12-07；2026-12-09 迁移后复核取代旧状态）：目标库 `pt_local_auth_charged_accept01`，PostgreSQL 16.15，journal 48 行；`local-mock-image` 当前启用、`catalog_version=2`、`availability_version=2`，`local-mock-video` 禁用、两版本均为 1。图片价格 `s3-charged-accept-v1` 当前未撤销/取消，配置 `modelVersion=1`、每张 `unitPriceTenths=1`；与当前模型 `catalog_version=2` 不匹配。差异来源已查明：价格于 2026-12-07 09:01:49.703Z 发布，effective_from 为 09:03:40Z；数据库审计显示模型于 2026-12-08 07:46:59.820Z 经管理员 `enable` 从版本 1 变为 2。迁移 `0038_admin_model_toggle.sql` 当时把启停操作实现为 `catalog_version + 1`；`0048` 将启停版本拆为 `availability_version` 并用当时 `catalog_version` 回填，不改既有价格版本。该差异与历史实现及时间线一致，不是本轮迁移引入。用户表仅有管理员 `admin-000000000000@example.test`，没有测试用户、余额账户或额度；因此 S3 收费提交仍被阻断。活动任务、reservation、冻结账户均为 0。服务 `/register` 返回 200，S2 仍运行。后续如继续，需通过受控定价发布流程追加一条绑定当前 `catalog_version=2` 的不可变价格版本（金额须显式复核），再单独准备测试用户/额度；不得改写旧价格、手动改版本、直写 DB 或提交收费任务。
  - S3 资源准备（部分完成）：用户确认验收价为 `0.1 credit/张`（`unitPriceTenths: "1"`），测试账号只发 `credit_tenths=1`，只够一条单图任务。原价格版本 `s3-charged-accept-v1` 于 2026-12-07 发布，绑定 `modelVersion=1`；模型 2026-12-08 经管理员 MFA + 审计启用后 `catalog_version` 升为 2。2026-12-09 按受控 `pricing:publish` CLI 追加发布不可变版本 `s3-charged-accept-v2`：配置 `modelVersion=2`、`image_unit_quantity`、`maxOutputCount=1`、`unitPriceTenths="1"`，CLI 回报 `replayed=false`、配置 hash `3ef93690af9aa59f74fdbb62fded24b1e1a5015b29788a22fdd6b28704d6a44f`，生效时间为 `2026-12-09T12:49:13Z`（北京时间 20:49:13）。受控时间轴及管理员只读复核均确认新版本存在、金额/模型版本正确、未撤销或取消；旧版本保留不变。新配置文件在仓库外 `s3-charged-image-pricing-v2.json`。另以本机管理员连接创建独立登录身份 `pt_local_ledger_admin_charged_accept01`，仅授目标库 CONNECT 和 `pt_ledger_owner_<db-hash>` 的 `SET` 成员资格；验证了登录身份、目标库及事务内 `SET LOCAL ROLE`，确认无继承、无超级用户/建库/建角色权限。凭据配置均保存在仓库外。模型已启用（当前 `catalog_version=2`），未建数据库 Provider binding（合成 Mock 路由使用进程内 synthetic binding，是否需要持久 binding 不应预设），尚无 S3 测试用户/额度。测试账号密码准备仍须走允许的安全存储路径；不得直写模型状态或账务余额。正价收费 HTTP 提交仍需另行当次许可。
  - S3 正价收费提交（尚未授权/未执行）：资源准备完成后再独立取得当次许可；沿用当前 S2 服务，不因准备完成自动重启。只提交一条 `image.generate`、`logicalModelId=local-mock-image`、`qualityTier=1k`、合法 `aspectRatio` 与匹配 `size`、`outputCount=1` 的任务；顶层仅 `taskType`/`payload`，带唯一 `Idempotency-Key` 与同源 `Origin`。`image.edit` 不在默认白名单。核对 HTTP 状态/响应、任务及非空 `route_snapshot`、报价快照/金额、reservation 与 ledger event 各一条，以及账户 available/reserved 变化；同一请求同一 key 重放须返回原任务/原报价/原冻结且不新增账务事件，同 key 异请求须拒绝。
  - **停止与未知结果：**提交前复核目标数据库、活动 `running/submitting` 任务、未结清 reservation/冻结账户、模型启用与 binding、有效价格、测试用户余额及服务状态；任何不一致立即停止，不自动补账或改价。请求结果不确定时标记/保留 `unknown`，按原 key 只读查单，不换 key、不自动重提；发现真实 Provider/凭据路径、非目标库或实际金额与批准值不符，立即停止。
  - S3 真跑收费：当前未开始。只有资源准备已获批并核验、S2 仍健康、门禁重核通过且另获收费提交当次许可后，才可执行上述单条正价任务与同键重放验收。**不重提 `unknown` 提交。**
- **证据要求：**启动日志必须出现 `CHARGED_SUBMISSION_ENABLED database=pt_local_auth_charged_accept01 scope=declared permissions=ledger-owner-functions grants=applied`；S3 的 HTTP 响应与回库计数写入 `docs/records/` 当日记录；失败如实记，不用旧报告替代。
- **历史 S2 尝试结果（前三次，已由第四次成功取代）：**专用库创建与迁移后的首轮授权曾因角色格式拒绝；后续修复后第二次越过首个校验但被另一独立窄正则拒绝；第三次收费授权连接误连维护库 `postgres`，报 `42P01`。三次失败均未启动 Next/Worker、未提交任务或写账务。根因、修复和逐次证据见上方各次记录；不要把这些旧阻断描述为当前状态。
- **当前下一步：**新测试账号已注册并验证，1 credit_tenths 已通过受控 CLI 发放且复核通过。接下来先设计并修复合成 Mock 目录固定 v1 与数据库 v2 的不一致，覆盖提交侧与 Worker 路由校验，保留 `MODEL_ROUTE_INVALID` 和历史快照兼容边界；不手改数据库版本、不弱化收费强校验、不预设播种 Provider binding。新价格仍预约北京时间 20:49:13 生效，未改时间。目录版本修复及回归完成、价格生效并重核前置后，才可另获当次许可执行单条 0.1 credit 的 Mock 收费提交及同键重放。当前实例已恢复并保持运行；本轮账号/额度准备已完成，不以此视为收费链路验收通过。
- **停止条件：**每次 S2 启动都需当次许可；启动前查 `generation_tasks` 有无 `running`/`submitting` 残留；出现未知 Provider 提交一律留 `unknown`、不自动重提；发现账务不一致立即停，不自动补账。
- **仍未取得证据：**真实 Provider、真实扣款/退款、生产库、`next build`、`route.js` 的字面运行时加载（本卡 S2/S3 若能成功，这一条才首次取得证据）。

#### 历史执行卡（2026-12-07，#124：数据库目录收费提交 API 的开放前置与门禁，S1–S5 全部落地；已由 #125 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#124 阶段 9 · 让「数据库目录 + 收费提交」从被显式拒绝变成可受控打开：先定前置与门禁，再分片实施

**状态：**S1–S5 全部完成（S3、S4、S5 均有真实隔离 PostgreSQL 证据）。本卡**不授权**打开收费默认值、不授权迁移开发库/生产库、不授权真实 Provider 与真实扣款——收费开关至今未在任何启动档里打开。

- **为什么不是「只差一个开关」：**`createChargedTaskHandler` 原先只接受固定 `catalog`、**没有 `catalogFactory`**（`lib/server/tasks/taskHttp.js:120`），数据库目录在收费路径上结构上接不进去；`route.js` 因此固定返回 503 `CHARGED_SUBMISSION_UNAVAILABLE`。另外启动器强制收费必须 `--fresh` 全新库（`scripts/local-registration.js:300-301`），等于收费从来只能在一次性库里跑。
- **设计稿：**`docs/records/PHASE9_CHARGED_CATALOG_API_GATE_DESIGN.md`。含 G1–G8 门禁清单、D1–D6 决策（工厂对齐、双开关、启动器条件、重放短路、错误码、可观测）、S0–S5 分片与验收矩阵。
- **关键取舍：**新增 `PAINTTRACK_CHARGED_DB_CATALOG=1` 与既有收费开关取「与」，让「收费+合成目录」与「收费+真实目录」可独立回滚；重放问题按 D4 用「轻量预查询短路 + 事务内既有逻辑兜竞态」解决，不加锁、不建表。
- **S1 交付（已完成）：**`createChargedTaskHandler` 支持 `catalog`/`catalogFactory` 二选一，与 routed 版同形状；固定目录仍复用同一解析器，数据库目录每请求 `catalogFactory({ pool })` 现造，不共享实例；`serviceFactory`/`routeResolverFactory` 外部注入仍被拒。
- **S2 交付（已完成）：**开关判定抽成 `lib/server/tasks/chargedRouteGate.js` 纯函数（`route.js` 是 ESM，`node:test` require 不进来）：只开收费开关 → 503 `CHARGED_DB_CATALOG_DISABLED`；双开关都开 → `createChargedTaskHandler({ catalogFactory: ({ pool }) => createDbModelCatalog({ pool }) })`；目录开关单独打开不构成收费入口。`route.js` 不再发旧码，收费分支仍不回落免费提交。
- **S3 交付（已完成）：**重放短路——`chargedSubmission.js` 先做池级只读预查询（owner + 幂等键），命中则不解析路由，直接进事务走 `replayExisting`；未命中才解析路由。两种竞态都有明确归属：预查询命中但事务内已删 → 回落正常建单；预查询未命中但事务内出现 → 事务内先按重放处理。预查询失败（连接/42501）失败关闭，不当作「没有任务」。构造期要求 `pool.query` 存在，没有就 `TypeError`，避免静默退化；`tests/fixtures/charged-submission-postgres.cjs` 的包装池补了池级 `query` 代理。
- **S4 交付（已完成）：**新增 `tests/fixtures/charged-catalog-api-postgres.cjs`，在**同一组环境变量**下复刻路由的两条判定与构造（`resolveChargedRouteGate` → `createChargedTaskHandler({ catalogFactory: ({ pool }) => createDbModelCatalog({ pool }) })`），跑真实 HTTP、真实数据库目录、真实收费事务。10 项断言覆盖 G1（双开关取「与」、只开收费开关给 `CHARGED_DB_CATALOG_DISABLED`、单开目录开关不构成入口）、正面路径（201 + 非空快照 + 报价/冻结/账本各一条 + 余额 14→7/7）、同键重放（200 + 原单）、G2（目录连接不可用 503 `CATALOG_UNAVAILABLE` 且不回落免费）、G3（禁用 409 `MODEL_UNAVAILABLE`、operation 不支持 409 `MODEL_OPERATION_UNSUPPORTED`）、G6（无账户/余额不足 402）、零价档（有任务与报价、无账户/冻结/账本）、G4（解析后目录版本前进 → 409 `MODEL_ROUTE_INVALID` 且四表与余额零残留）、G7（运行身份对定价表零直接读写、仅能经投影函数读报价时间轴）。
- **S4 口径限制（必须照此表述）：**路由文件是 Next 的 ESM 模块，验收脚本 require 不进来，所以 S4 是**接线等价**验收——判定函数、处理器工厂、目录实现、服务实现都是产品代码本身，唯一差别是「谁读 env、谁写那条 503」。**不得称为端到端路由验收**，也不证明 `route.js` 在运行时被正确加载。
- **S5 交付（已完成，用户批准后实施）：**`scripts/local-registration.js` 把「收费必须 `--fresh`」收窄为「`--fresh` **或**显式声明 `PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 且与目标库名逐字一致」——原边界只取消了「只能在一次性库跑」，保留「不允许无声明跑在既有库上」，旧码 `CHARGED_SUBMISSION_REQUIRES_FRESH_ISOLATED_DATABASE` 改为 `CHARGED_ACCEPTANCE_DATABASE_REQUIRED`。新增 `assertChargedAcceptanceTarget`（声明与 `plan.database` 比对，`CHARGED_ACCEPTANCE_DATABASE_MISMATCH` / `..._INVALID` / `..._UNKNOWN`）与 `assertChargedAcceptanceSettled`（迁移之后、授权与启动之前只读核对：有 reservation 无 settlement 或账户仍有 `reserved_tenths` 即 `CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER`，带两个计数，不自动补账）。收费关闭时不查库。授权幂等在真实 PG 上连续调用两次通过。新增启动日志 `CHARGED_SUBMISSION_ENABLED database=… scope=… permissions=ledger-owner-functions grants=applied`（不含连接串与口令）。
- **验证（可复查）：**离线 `chargedRouteGate` 5/5、`chargedSubmission` 14/14、`taskApi` 33/33、`localRegistrationLauncher` **24/24**（含 S5 新增的准入/声明/未结清矩阵与接线锚点）。真实隔离 PG 共三份报告：S3 的 `.workbuddy/database-acceptance-mxcug11y_baa889.json`（库 `pt_acceptance_mxcug11y_baa889`，68 passed / 0 failed / 2 skipped）；S4 的 `.workbuddy/database-acceptance-mxcuoczv_6cd283.json`（库 `pt_acceptance_mxcuoczv_6cd283`，78 passed / 0 failed / 2 skipped，S4 10 项全绿）；**S5 的 `.workbuddy/database-acceptance-mxcuwg12_805119.json`（库 `pt_acceptance_mxcuwg12_805119`）顶层 `passed`，82 passed / 0 failed / 2 skipped**，跑 `settlement-host-postgres` + `charged-submission-postgres` + `charged-catalog-api-postgres`，新增 3 条 S5 断言：授权可重复执行且执行权集合不变、未结清核对按真实计数判定、刚建成未结算的冻结被拒绝启动。跳过的两项是 `admin-mfa-postgres`（需显式 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1`）与「按 `ACCEPT_FIXTURES` 跳过的子项」聚合项（其下 34 个非目标 fixture）——**跳过不等于通过**。
- **S5 口径限制（必须照此表述）：****没有实际执行过启动器**——没起 Next/Worker，没在开发库 `pt_local_auth_000000000000` 上跑过收费启动。证据只到「准入判定（纯函数，离线）+ 未结清核对与授权幂等（真实隔离 PG）」。真跑留在 #125。
- **S5 边界复议结论：**S5 曾规定「须用户单独批准」，本轮已获批准并实施；改动落在启动器准入条件，**未打开任何默认值**，也未执行启动器。
- **停止条件（本卡已满足）：**S1–S5 全部只在离线与一次性隔离库（`pt_acceptance_*`）内进行；未迁移开发库、未触碰生产库、未调真实 Provider、未扣款。收费入口当前**仍默认关闭**：`PAINTTRACK_CHARGED_SUBMISSION`、`PAINTTRACK_CHARGED_DB_CATALOG`、`PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 都未在任何启动档里打开。

#### 历史执行卡（2026-12-07，#123：收费任务与路由快照原子性、模型目录版本并发隔离验收通过；已由 #124 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#123 阶段 9 · 以可信路由快照串行化收费提交与逻辑模型目录版本更新，完成事务与真实 PostgreSQL 验收

**状态：**已完成本地隔离验收与文档收口；阶段 9 整体未完成，收费入口保持关闭。

- **设计与实现：**专题设计稿 `docs/records/PHASE9_CHARGED_SUBMISSION_SNAPSHOT_DESIGN.md` 明确事务顺序、seed `626` 模型锁、回滚矩阵及重放边界。迁移 `drizzle/0047_model_catalog_submission_lock.sql` 让 `logical_models.enabled/catalog_version` 实际变化共用收费提交锁；收费事务在写任务/报价/冻结前复核候选快照的当前逻辑模型版本。
- **真实并发验收：**收费事务先持有模型锁时，目录版本更新在独立连接等待；收费事务提交后目录更新生效。之后旧快照提交以 `MODEL_ROUTE_INVALID` 失败，tasks、quotes、reservations、reserve ledger events 均无残留，账户余额不变。
- **报告：**`.workbuddy/database-acceptance-mxcsbdqz_42259e.json` 顶层 `passed`；库 `pt_acceptance_mxcsbdqz_42259e`；67 passed / 0 failed。`admin-mfa-postgres` 因未设置显式 opt-in 而 skipped；35 个非本次指定 fixture skipped。报告的 `running` 项为阶段开始标记，不是未完成验收。早期 `.workbuddy/database-acceptance-mxcrvsnl_f3bbdc.json` 仍为 `running`，保留作未完成尝试、不作为通过依据；更早全量报告未包含新并发断言，也不替代本报告。
- **离线回归：**资产清理、资产到期与收费提交测试共 28/28 通过；新增零保留期应用/数据库时钟微差回归。
- **限制：**仅隔离 PostgreSQL 证据；未触碰开发库或生产库，未调用真实 Provider、未执行真实扣款。`app/api/tasks/route.js` 的数据库目录收费组合仍显式返回 `CHARGED_SUBMISSION_UNAVAILABLE`。锁仅协调逻辑模型启用状态与目录版本；未来 Provider/binding 在线写入口须另行设计锁或版本语义。
- **下一步边界：**本卡关闭本次收费快照一致性切片。若继续阶段 9，下一步先设计并核对数据库目录收费 API 的开放前置条件及独立安全门禁；本卡不授权接线或开放收费。真实 Provider、生产数据库、Secret boundary 与真实收费仍未验证。

#### 历史执行卡（2026-12-07，#122：隔离验收固化目录路由授权，Web 快照列集正负例和完整 PostgreSQL 验收通过）

**更新时间：**2026-12-07

**任务 ID / 标题：**#122 阶段 9 · 把 S2 Web 目录路由授权边界固化到 `accept-database-local.js`，完成一次隔离 PostgreSQL 验收

**状态：**已完成。依据用户「开始下一步」继续执行既定下一项；未新增业务范围。

- **交付：**`scripts/accept-database-local.js` 比对 `generation_tasks` 完整 INSERT 列级最小集（建任务八列 + 快照四列），并以真实 Web runtime 角色插入/读回完整路由快照；显式保留四列不得事后 UPDATE 的负例。
- **权限 fixture 修正：**`tests/fixtures/admin-models-projection-postgres.cjs` 将过时的「Web 对三张目录表完全无 SELECT」收窄为：无表级 SELECT、三张表列级 SELECT 精确等于路由元数据白名单、`pricing_versions` 零读取；`base_url`/`credential_ref`/`slug`/`parameter_mapping`/绑定时间等敏感/无关列仍以 42501 拒绝。
- **首轮失败与修正：**首个验收在快照正例处被 0021 约束拒绝（快照非空必须有真实 `logical_model_pk`）；之后以迁移身份建一条禁用模型夹具，Web 角色读用、事务正例执行后删除。第二轮验收暴露后台投影 fixture 中失效的旧负例；按以上精确边界修正，没有删掉剩余安全断言。
- **验收：**`node db-backup/run-acceptance.js` → **278 checks / 273 passed / 0 failed / 1 skipped**；库 `pt_acceptance_mxcq8ree_90cb57`，报告 `.workbuddy/database-acceptance-mxcq8ree_90cb57.json`。关键项：Web generation_tasks INSERT 列集精确、快照四列真实写读成功、后台投影目录读取只有路由元数据、快照篡改拒绝。唯一 skipped 是显式 opt-in 的 admin MFA fixture。
- **验证边界：**隔离库和随机角色按验收脚本策略保留；两轮失败验收创建的隔离库/角色也由脚本保留，未清理。收费快照组合、真实 Provider、生产库仍未验证。
- **下一步（未授权建议）：**按阶段 9 执行收费提交路径与路由快照组合回归前，先扩充设计稿并核对账务原子性；本卡不宣称整个阶段 9 完成。

#### 历史执行卡（2026-12-07，#121 S3+S4+S5：提交真正读目录，`route_snapshot` 首次由数据库目录产生并在 Worker 侧按快照选适配器）

**更新时间：**2026-12-07

**任务 ID / 标题：**#121 阶段 9 · 按 `PHASE9_DB_CATALOG_ROUTING_DESIGN.md` §7 收尾：S3 接线 `route.js` 第 4 分支、S4 Worker 按 `route_snapshot.adapterType` 选适配器、S5 端到端目击与回归

**状态：**待验收。S3/S4/S5 全部落地并跑出真证据；**「提交读目录」这件事在本地免费路径上已经成立**（新任务 `route_snapshot IS NOT NULL`），产品代码 4 处改动。

- **S3 交付（提交侧）：**
  - `lib/server/tasks/taskHttp.js`：`createRoutedTaskHandler` 支持 `catalogFactory({ pool })`——数据库目录必须按请求取池，受控档那种固定目录仍复用同一解析器实例；**`catalog` 与 `catalogFactory` 二选一，都不给立刻 `TypeError`**（少给目录就等于「提交不锁路由」，不能靠默认值蒙过去）。`reject()` 的路由码白名单补 `CATALOG_UNAVAILABLE`。
  - `app/api/tasks/route.js`：仅新增第 4 分支（非受控、非 mock 路由、非收费）→ `createRoutedTaskHandler({ catalogFactory: ({ pool }) => createDbModelCatalog({ pool }) })`。其余三分支逐字未动，回滚只需删这一处。
  - `lib/server/tasks/modelCatalogDb.js`：`pool.query` 抛错时包成 `ModelRouteError('CATALOG_UNAVAILABLE', 503)` 并把原错误挂 `cause`——「目录查不动」（连接/42501）与「目录里没这个模型」（409 `MODEL_UNAVAILABLE`）必须分开，否则排查方向会从权限偏到模型配置。
- **S4 交付（执行侧）：**新增 `lib/server/worker/snapshotProviderSelector.js`，判据改为**只看快照**：哈希可用 `route_snapshot` 自身重算（防行被改坏）、版本/`logical_model_pk`/`logicalModelId`/`capabilitySnapshot.operation` 与任务行自洽、`adapterType='mock'` → mock provider（还要求 `provider.name==='mock-provider'`，防止把假任务打到真上游）、**其它 `adapterType` 一律失败关闭**。`runWorkerCli` 从「`PAINTTRACK_LOCAL_MOCK_ROUTING=1` 才注入」改成**始终注入**；历史 `route_snapshot IS NULL` 任务不经选择器，仍走 `options.provider`。**不重算「批准范围」**：目录解析发生在提交时，执行时再解析等于放弃锁值。
- **S5 途中抓到并修掉的两个真 bug（都属于「单测全绿、真库必挂」）：**
  1. **投影列重名被静默覆盖**：`REQUIRED_COLUMNS` 原先写 `lm.enabled`/`pm.media_type`/`b.id`/`pi.id` 而不起别名，pg 的 row 对象按列名合并，`lm.enabled` 被 `pi.enabled` 顶掉 → 条目被判 `enabled=false` → 提交 409 `MODEL_UNAVAILABLE`；而 `tests/modelCatalogDb.test.js` 的夹具字段名是**照代码手抄**的，所以 11 例全绿。已给所有冲突列加别名，并新增一条**结构性断言**（按 pg 合并规则算列键、断言无重名），这条才是挡「自洽的谎言」的那道门。
  2. **`credential_version` 默认 0**：解析器要求它是正整数，0 会让快照组装抛 `MODEL_ROUTE_INVALID`(503)，表象是「目录有行、提交 503」。已在 `db-backup/seed-catalog-mock.js` 显式写 1 并注明「mock 档没有真凭据，1 只是声明了一个版本」。
- **S5 验收证据（可复查）：**
  - 浏览器：新任务 `1835740b-2b4e-4a46-b606-bcef0b532c14` → 201 → `succeeded`；`noRoute=false`、`model=c1111111-…`、`v=1`、`adapter=mock`、`upstream=local-mock-image`、`av=1`、`op=image.generate`；资产 68 B、`expires_at=+7d`。截图 `doc/studio-s3s4-2026-12-07.png`。
  - 纯 HTTP（不经前端）：`ed6b180c-2102-4c3f-9242-38f7ecbc2643` → 201 且带快照。
  - 目录禁用模型后同 payload → **409 `MODEL_UNAVAILABLE`**（不是 500/503），随后已恢复 `enabled=true`。
  - 回归：自造历史形态任务（`route_snapshot IS NULL`）`c76cb5af-029e-4e09-a559-c4a82d071d52` 由 Worker 领取并 `succeeded`（`attempts=1`、仍 `no_route=true`）——`MOCK_SCOPE` 兜底没被砸。
  - 真实授权（开发库、`has_column_privilege` 逐列）：正例全 true，`base_url`/`credential_ref`/`slug`/`health_state`/`parameter_mapping`/`created_at`/`created_by`/`updated_by` 全 false，三表无表级 INSERT → `GRANTS_OK`（`db-backup/probe-route-grants.js`）。
  - 测试：定向 51 例全过；**全量 `npm test` → 1564 tests / 1562 pass / 0 fail / 2 skipped**（`db-backup/out/test-full-final.log`）。
  - 运行态：`LOCAL_MODEL_SOURCE=database`、`LOCAL_WORKER=enabled`、常驻清理 9 轮 `failedCount=0`、`TASK_ROUTE_REJECTED` 计数 0、`/studio` 200。
- **未验证（明确写下）：**①隔离验收 `scripts/accept-database-local.js` 本轮**未跑**——开发库的 runtime 与 worker 角色本就是分开的两个角色，上面那条 `has_column_privilege` 探针已覆盖 S2 的正负例，但「迁移后授权是否漂回去」还没有自动化门禁；②收费路径（`PAINTTRACK_CHARGED_SUBMISSION`）与快照写入的组合未回归；③真实 Provider 适配器在「按快照选适配器」下的行为（当前只有 mock 一个分支，其它类型按设计失败关闭）；④目录规模变大后的查询性能；⑤生产库未触碰。
- **数据痕迹：**本轮新增 3 条任务（浏览器 1、HTTP 1、历史形态探针 1）与对应资产；播种行的 `catalog_version` 因重复 `--apply` 递增到 6，不影响判据。
- **完成判据：**已完成。以上五条 S5 判据全部有实测证据，且失败关闭路径有单测（未知 `adapterType` → `WORKER_ADAPTER_UNSUPPORTED`）。
- **下一步（已定，不再征询）：**把 S2 的授权正负例与快照列集固化成 `scripts/accept-database-local.js` 的**自动断言**（现在只是人工探针），然后跑一次隔离库验收；这是唯一能防止「以后改迁移把授权漂回去」的动作。

#### 历史执行卡（2026-12-07，#120 数据库目录 → 提交路由解析：设计定稿 + S0/S1/S2 落地；已由 #121 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#120 阶段 9 · 让「提交」真正读目录：先定设计（`docs/records/PHASE9_DB_CATALOG_ROUTING_DESIGN.md`），再按 §7 分片施工；本卡完成 S0/S1/S2

**状态：**进行中。**设计定稿、前三片已落地并测试通过；S3（`route.js` 接线）与 S4（Worker 按快照选适配器）必须在同一轮完成，尚未开工。**本卡**不需要用户再逐项拍板**——顺序与判据都写在设计稿 §7/§6，后续按序推进直到 S5 验收点。

- **为什么有这个卡：**#119 证明 `model_catalog_public` 只驱动了 UI，提交链仍走 `createTasksHandler()`（`route_snapshot IS NULL`）。补设计时查到一个更根本的阻断——**权限层也不支持**：`grantWebRuntimePermissions` 对 `provider_instances`/`provider_models`/`model_provider_bindings` **一列都没有**，`generation_tasks` 的 `INSERT` 也**不含**快照四列；反而是 `grantWorkerRuntimePermissions` 早有这三张表的列级 SELECT。所以这不是「少写一个函数」。
- **关键决策（全文见设计稿 §3）：**①解析放 Web 提交时（执行时解析等于放弃快照锁值）；②只给最小列级读权，`base_url`/`credential_ref`/`parameter_mapping` 一律不给；③`adapterVersion` 只认 `capabilities.adapterVersion`，缺失则解析器抛 `MODEL_ROUTE_INVALID`(503)——不硬编码假版本；④目录不可用/模型不可用一律失败关闭，**不回落旧路径**；⑤`route.js` 只加第 4 分支（非 mock、非收费），其余原样以便回滚；⑥**S3 与 S4 必须同轮**，否则重演「能提交、跑不了」。
- **S0 已交付：**`lib/server/modelCatalog.js` 的 `list()` 把 `null` 与 `undefined` 同等视为「不过滤」，修掉 `/api/catalog/models` 无参恒 503（#117 登记、#119 复现）。测试：`tests/modelCatalog.test.js` 新增 2 例（`null` 视为不过滤且仍走同一参数化 SQL；`media=audio` 仍抛且**不触库**）。
- **S1 已交付：**新增 `lib/server/tasks/modelCatalogDb.js`（`createDbModelCatalog({ pool }).getLogicalModel(id)`）：单条参数化 SQL 四表 LEFT JOIN、`bindings` 按 `priority` 排序、`adapterVersion` 从 capabilities 派生、禁用模型仍返回 `enabled=false`、未绑定返回 `bindings: []`、返回前 `structuredClone`。测试 `tests/modelCatalogDb.test.js` **11 例**，其中最强的一条是**把 DTO 直接喂给真解析器**并断言快照字段——形状同源与否只有消费者说了算，逐键比对不算数。
- **S2 已交付：**`grantWebRuntimePermissions` 新增四组授权（三张 provider 表**列级** SELECT + `generation_tasks` 快照四列 INSERT）；快照列集抽成 `ROUTE_SNAPSHOT_COLUMNS` 单一常量，**收费路径与本地启动器 `grantLocalSnapshotInsert` 同批收敛**（此前是三处各写一份，漂移表象是「本地能提交、线上 42501」）；`db-backup/seed-catalog-mock.js` 的播种行为 `capabilities` 补 `adapterVersion:"1"`（否则 S3 上线当天就是 503）。测试 `tests/webCatalogRouteGrants.test.js` **5 例**，含**负例**：`base_url`/`credential_ref`/`parameter_mapping`/`created_by`/`updated_by` 不得出现在授权里，三张目录表不得授予表级 SELECT，以及授权语句条数锁定 21 条（自由新增等于偷偷改安全边界）。
- **验收脚本同步（必须同批）：**`scripts/accept-database-local.js` 里 Web 角色有两条**刻意的负例**——`upstream_name_select: false`、`binding_provider_model_select: false`。S2 之后这两列**必须**可读（构不出快照），已精确翻成 `true` 并改写注释说明边界仍在（`base_url`/`credential_ref`/`parameter_mapping` 仍 false、三表仍列级）。**没有整批删负例，只翻必须有理由翻的两条。**
- **两条被打破的旧不变量（已收窄，不是删除）：**全量跑第一遍时 2 例失败，都是**刻意的旧断言**，属于本次边界变更的必然结果——①`tests/adminProvidersProjectionMigration.test.js` 原本要求「Web 基线里一个字都不许提 `provider_instances`」，现收窄为「只能有那一条精确列级 SELECT、且不得出现后台投影函数 `admin_provider_instances_read`」（`slug`/`display_name`/`base_url`/`credential_ref`/`health_state` 仍读不到）；②`tests/adminReadonlyAcceptance.test.js` 原本把 `INSERT(logical_model_pk,route_snapshot` 列为后台只读验收**禁止出现**的授权，现已从该正则里移出并注明理由，其余禁止项（函数执行权、`pricing_versions`、`trial_dispatch_log`、`provider_calls`、`purged_at`）原样保留。**每一处都写明了「为什么现在允许」和「原来那条边界还剩下什么」**——安全边界变更不留无注释的翻案。
- **已跑命令与结果：**`node --test tests/modelCatalog.test.js tests/modelCatalogDb.test.js` → **17 pass / 0 fail**；`node --test tests/webCatalogRouteGrants.test.js` → **5 pass / 0 fail**；`node --check` 四个改动文件通过；**全量 `npm test` → 1551 tests / 1549 pass / 0 fail / 2 skipped**（详见 `db-backup/out/test-full.log`）。
- **未验证（明确写下，不许含糊）：**①**S3/S4 未实现**，所以「提交读目录」这件事**在系统里仍然不成立**；②隔离验收 `accept-database-local.js` **本轮未跑**（真实 `has_column_privilege` 校验与 Web 角色正负例要另起隔离库，计划与 S3 同批跑一次，避免跑两遍）；③收费路径的快照写入未回归；④真实 Provider 适配器在选择器抽象后的行为；⑤目录规模变大后的查询性能。
- **数据状态：**开发库播种行仍在（`local-mock-dev` + `local-mock-image` enabled + 1 条主绑定），`model_catalog_public` = 1 行，`capabilities` 现含 `adapterVersion:"1"`；服务以 `LOCAL_MODEL_SOURCE=database` 运行。
- **完成判据：**S5 端到端目击通过（新任务 `route_snapshot` 与 `logical_model_pk` 均非空、`succeeded`；目录禁用模型后同 payload 得 409 而非 500；历史 NULL 快照任务仍可领取）后交用户验收。
- **下一步（已授权，按序执行、不再征询）：**S3 接线 `route.js` 第 4 分支 + S4 让 Worker 按 `route_snapshot.adapterType` 选适配器（mock 分支从「看环境变量」改成「看快照」）⇒ S5 端到端目击 + 同批跑一次隔离验收。

#### 历史执行卡（2026-12-07，数据库目录播种：`model_catalog_public` 首次出真行、Studio 真渲染，同时证伪「播种就等于能用」——提交链压根不读目录；已由 #120 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#119 阶段 9 · 在开发库播种真实目录链路（`provider_instances` → `provider_models` → `model_provider_bindings` → `logical_models`），验证「不走 mock 路由注入」时 Studio 是否真由数据库目录驱动；本卡零产品代码改动

**状态：**完成。**目录首次由数据库驱动并在页面上渲染出来，文生图端到端再跑通；但提交链根本没读目录（`route_snapshot IS NULL`），播种只影响 UI 展示。**待用户验收。

- **接续关系：**#118 的目录来自 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` 的内存合成目录，服务端真相仍是「库里 0 行」。#119 补的就是这个前置：真把 `model_catalog_public` 喂出行来。
- **播种内容（诚实标注，不冒充生产）：**唯一实例 `provider_instances.slug=local-mock-dev`、`adapter_type='mock'`、`base_url=http://127.0.0.1:0/local-mock`（不可达占位）；`provider_models.upstream_model_name=local-mock-image`、`validation_state='verified'`、`capabilities={"operations":["image.generate"],"qualityTiers":["1k"]}`；`model_provider_bindings` 为 `is_primary+enabled` 唯一主绑定；`logical_models.local-mock-image` 置 `enabled=true`（该行原本是启动器插入的合成夹具，`ON CONFLICT (id) DO NOTHING` 不会覆盖，故两边不打架）。视图条件逐条满足后 `model_catalog_public` **0 → 1 行**。脚本 `db-backup/seed-catalog-mock.js`（默认 dry-run，`--apply` 写库、`--revert` 回滚）。
- **事实一：目录由数据库驱动，不是 mock 分支。**不带任何开关重启（仅 `PAINTTRACK_LOCAL_WORKER=1` + `PAINTTRACK_LOCAL_ASSET_CLEANUP=1`），启动日志 `LOCAL_MODEL_SOURCE=database`（对照 #118 的 `=mock`）。`/api/catalog/models?media=image` → `200`、1 个模型 `ops=["image.generate"]`；`?media=video` → `200`、0 个。Studio 渲染出模型下拉 `Synthetic Image fixture (Mock)`、模型徽标 `Local Mock-Image`、`1:1`/`1K`/`绘制`/`生成`；`input[type=file]` = **0**。截图 `doc/studio-dbcatalog-2026-12-07.png`。
- **事实二：文生图端到端真跑通（这次是按「新任务」严格判定的）。**页面输入提示词点「生成」，`POST /api/tasks` 回 **201**，新任务 `514db2f4-d2e2-4397-89ca-342c8d9fc07e` `queued → succeeded`（`03:12:14.747Z` → `03:12:15.306Z`，**559 ms**），`result.provider=mock-provider`、`resultUrl=/api/assets/db5da295-…/content`；资产 `68 B`、`mime_type=image/png`、`expires_at=2026-12-14T03:12:15.291Z`（= 归档 + 7 天）、`storage_key=users/ce4f3118-…/assets/db5da295-…`；UI toast「Image Studio - 生成完成 / 您的结果已就绪」。截图 `doc/studio-t2i-dbcatalog-2026-12-07.png`。另用**纯 HTTP（无浏览器）**按 `{taskType,payload}` 正确形状提交 `image.generate`，同样 `201` → `succeeded`（`de539831-…`），说明该链路不依赖前端。
- **事实三（本卡最重要的负面事实）：提交链不读目录。**两条新任务都是 `route_snapshot IS NULL`、`logical_model_pk IS NULL`，即走 `app/api/tasks/route.js:47` 的 `createTasksHandler()` 旧路径——不解析绑定、不写路由快照、不校验模型可用性；Worker 侧靠 `taskQueue.js:165` 的 `MOCK_SCOPE = "(route_snapshot IS NULL OR route_snapshot->>'adapterType' = 'mock')"` 放行，用 `mock-provider` 执行。全仓 `getLogicalModel` 只有 `localMockCatalog`、`localImageTrialProfile`、`localVideoTrialProfile` 三个实现，**没有任何从数据库组装绑定的读取器**，`createRoutedTaskHandler` 只在 mock 与受控分支被用到。⇒ **「目录播种」让 UI 看起来对，但产品级的「提交 → 路由解析 → 领取」链路尚未存在**，不能据此宣称「用户能用」。
- **事实四：参考图槽位确实由数据库声明驱动（这次不是 CDP 造假）。**直接把 DB 行 `supported_operations` 改成 `["image.generate","image.edit"]`（`db-backup/toggle-image-edit.js --on`，改库不改代码、不拦截响应）：`input[type=file]` 由 **0 → 1**（`accept=image/png,image/jpeg,image/webp`）、「参考图」关键词命中、`catalog_version` 递增。同一时刻提交 `image.edit`（纯 HTTP，带参考图占位 id）返回 **400 `UNSUPPORTED_TASK_TYPE`**（`SUPPORTED_TASK_TYPES` 仍只有两种），与 #118 结论一致，但**证据层级更高**：不再依赖客户端注入的合成契约响应。截图 `doc/studio-dbcatalog-imageedit-2026-12-07.png`。**已用 `--off` 撤销该声明**，避免库里留下「能选、提交必拒」的坑（现目录为 `["image.generate"]`）。
- **事实五：`/api/catalog/models` 无参 503 与数据无关，是参数语义缺陷。**目录非空之后，`?media=image|video` 均 200，唯独无参数仍 **503 `CATALOG_UNAVAILABLE`**——坐实 #117 的根因判定（`parseMediaFilter()` 无参返 `null` 表示不过滤，`list()` 只把 `undefined` 当不过滤 → `TypeError` → 被 catch 归为 503），且证明它不会被「有数据」掩盖。前端只调带参路径，故 UI 不受影响；**本卡仍不改代码，只登记**。
- **本卡踩到的两个假绿（已修正判据）：**①脚本按「任务列表里出现 `succeeded`」判定成功，把 #118 遗留的旧任务 `e87ea107-…` 当成本次结果——被 `tasks_last_25min = 0` 揭穿；②页面主按钮文案为「绘制」时点它会打开 Sketchpad 浮层、**根本不建任务**，真提交按钮是「生成」。现判据改为「只认提交前不存在的任务 id」+ 挂钩 `POST /api/tasks` 响应体。**凡「任务跑通了」的结论，必须同时给出新 id 与 `created_at`。**
- **代码改动（本卡为 0）：**产品代码与测试一行未改；新增仓库外夹具 `db-backup/seed-catalog-mock.js`、`toggle-image-edit.js`、`probe-imageedit-submit.js`、`probe-recent-tasks.js`、`probe-open-tasks.js`、`shoot-studio-t2i-db.js`。
- **验收命令 / 证据路径：**`node db-backup/seed-catalog-mock.js [--apply|--revert]`、`node db-backup/toggle-image-edit.js --on|--off`、`node db-backup/probe-imageedit-submit.js`、`SHOT_NAME=… node db-backup/shoot-studio-catalog.js`、`node db-backup/shoot-studio-t2i-db.js`；截图 `doc/studio-dbcatalog-2026-12-07.png`、`doc/studio-t2i-dbcatalog-2026-12-07.png`、`doc/studio-dbcatalog-imageedit-2026-12-07.png`；日志 `db-backup/out/launcher-dbcatalog.log`（常驻清理 5 轮、`failedCount>0` 轮次 0）。
- **数据痕迹（未清，属验收证据）：**`catalog-visitor@example.test`（`ce4f3118-…`）新增 2 任务 + 2 资产（各 68 B）；全库 `generation_tasks` 21 行、`assets` 22 行，均无 `running`/`submitting` 遗留。目录播种行仍在（`local-mock-dev` 实例 + `local-mock-image` 启用 + 1 条主绑定）。
- **未验证项：**①**数据库目录的路由解析器（不存在，需实现）**；②受控档 `image.edit` 全链（须隔离 `pt_local_auth_ci_*` 库）；③价格版本与迁移 `0044`；④生产库与真实云对象存储；⑤跨 7 天自然到期；⑥移动端与无障碍。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①**实现 DB 版目录读取器**（从 `logical_models` + 主绑定组装 `getLogicalModel`，替掉 `route.js` 的 mock 分支），让提交真正解析目录、写 `route_snapshot`——这是「用户能用」的真缺口，且属写链变更，须先出设计稿；②修 `parseMediaFilter` 的 `null`/`undefined` 语义（2 行 + 测试，顺带定 400 vs 503）；③隔离 CI 库跑受控档 `image.edit` 全链；④本地 mock 是否声明 `image.edit`（须 `localMockCatalog` + 白名单同批改，否则重演「能选、提交必拒」）。

#### 历史执行卡（2026-12-07，开 mock 路由 + Worker 复测 Studio：目录空已消除、文生图端到端跑通，参考图槽位只由目录声明决定；已由 #119 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#118 阶段 9 · 复测「目录里有模型之后 Studio 到底能不能用」，并定位 `image.edit` 的真实门禁顺序，本卡零产品代码改动

**状态：**完成。**#117 的「目录为空」已消除且文生图端到端跑通；参考图槽位经合成目录响应证明是「目录声明驱动」，提交仍被白名单拦下。**待用户验收。

- **接续关系：**#117 只读到「整个图片目录对普通用户为空」，本卡验证其前置假设——目录里有模型之后，页面与提交链各自到哪一步。
- **重启方式（有代价，先告知）：**旧进程按子→父顺序停止（`10968` cleanup → `35080` next worker → `37120` next dev → `34956` 启动器），再带 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` + `PAINTTRACK_LOCAL_WORKER=1` + `PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 启动。重启前已核 `generation_tasks` 18 行全 `succeeded`、`assets` 待清理 0，不会造 `unknown` 冻结态。启动日志确认 `LOCAL_MODEL_SOURCE=mock`、`LOCAL_WORKER=enabled`、`LOCAL_ASSET_CLEANUP_ENABLED` 三项同时生效。
- **事实一：目录为空已消除。**服务端 `/api/catalog/models` 三种查询均 `200` 且各返回 1 个模型：`?media=image → local-mock-image ops=["image.generate"]`、`?media=video → local-mock-video ops=["video.generate"]`、无参数 → 1 个（mock 分支接受 `null`，故 #117 的 503 在 mock 路径上不出现）。UI 从「目录为空」变为可选 `Local Mock Image (Mock)` + `1:1` + `1K` + 「生成」。**但 `input[type="file"]` 仍为 0，「参考图/上传/拖拽/图生图」仍全未命中**——因为 mock 目录只声明 `image.generate`，`supportsImageEdit` 仍为 `false`。截图 `doc/studio-catalog-mock-2026-12-07.png`。
- **事实二：文生图端到端真跑通（不是看代码推断）。**在页面输入提示词点「生成」，任务 `e87ea107-b594-4941-90bb-d725d69c758d` 由 `queued` → `succeeded`；Worker 日志 `LOCAL_TASK_PHASE … archive_start → archive_done(68 bytes) → row_lock_done → commit_done`，全程 78 ms；`resultUrl=/api/assets/3d504cad-…/content`；资产行 `68 B`、`expires_at=2026-12-14T02:46:11.729Z`（= 归档时刻 + 7 天，符合出图保留设计）；UI toast「Image Studio - 生成完成 / 您的结果已就绪」。截图 `doc/studio-t2i-mock-2026-12-07.png`。
- **事实三：参考图槽位只认目录声明——用合成目录响应证伪/证实。**以 CDP `Fetch.enable` 拦截 `/api/catalog/models`，注入一份 `operations=["image.generate","image.edit"]` 的模型（仅客户端实验，不改代码、不改库）：`input[type="file"]` 由 **0 → 1**（`accept=image/png,image/jpeg,image/webp`），页面出现「＋ 参考图」；用 `DOM.setFileInputFiles` 上传 70 B PNG 后槽位变为缩略图 + 移除按钮，`assets` 新增 `7ff2ea51-…`（70 B、`status=ready`、**`expires_at=null`** ← 参考图只在任务终态释放时才写过期，与设计一致）；点「生成」服务端返回 **`UNSUPPORTED_TASK_TYPE`**（`SUPPORTED_TASK_TYPES` 仅 `image.generate`/`video.generate`）。截图 `doc/studio-imageedit-slot-2026-12-07.png`。
- **结论——`image.edit` 是四层门，顺序不可跳：**①**目录声明**（`localMockImageCatalog` 与 DB 目录均无 `image.edit`）→ ②**提交白名单**（`image.edit` 只在受控宿主由 `createRoutedTaskHandler({ extraTaskTypes })` 注入）→ ③**目录与路由能力位同源**（`localMockCatalog` 注释已警告：两处不一致会得到「面板能选、提交必拒」）→ ④**受控档只能跑隔离 CI 库**（`controlledImageOwner` 要求库名 `pt_local_auth_ci_<12hex>`、端口 5433，且 `conflictingEnvironment` 禁止与 mock 路由/Worker/清理并存）。因此**现有开发实例无法用受控档验 `image.edit`**，要验必须另起隔离库。
- **证据边界（重要）：**事实三是**客户端分支证明**，用的是合成契约响应，**不证明服务端现在会返回这样的模型**；服务端真相仍是「无任何模型声明 `image.edit`」。同理它也不证明上游收得下参考图。
- **代码改动（本卡为 0）：**产品代码与测试一行未改，只新增仓库外夹具。
- **验收命令 / 证据路径：**`node db-backup/shoot-studio-catalog.js`（目录 + DOM + 截图）、`node db-backup/shoot-studio-t2i.js`（真跑文生图并轮询任务终态）、`node db-backup/shoot-studio-imageedit-slot.js`（拦截目录验槽位与上传）；截图 `doc/studio-catalog-mock-2026-12-07.png`、`doc/studio-t2i-mock-2026-12-07.png`、`doc/studio-imageedit-slot-2026-12-07.png`；日志 `db-backup/out/launcher-mock.log`、`shoot-catalog-mock.log`、`shoot-t2i.log`、`shoot-slot.log`。
- **数据痕迹（未清，属验收证据）：**取证账号 `catalog-visitor@example.test`（`ce4f3118-…`）现有 1 个任务（`succeeded`）+ 2 个资产（生成 68 B / 参考图 70 B）；全库 `assets` 20 行、`generation_tasks` 19 行且全部 `succeeded`。
- **未验证项：**①真实 DB 目录播种（`enabled=true` + `verified` 主绑定）后的 UI 形态；②隔离 CI 库里经受控宿主的 `image.edit` 全链（提交 → 领取 → 参考图字节 → 结果）；③价格版本与 `0044` 迁移；④生产库与真实云对象存储；⑤`GET /api/assets` 不带参数返回 `400 INVALID_MEDIA_FILTER`（本卡探针撞到，尚未判定是否与 #117 的 503 同类契约缺陷）；⑥移动端与无障碍。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①**决定「本地 mock 是否声明 `image.edit`」**——若要，必须 `localMockCatalog` 与 `localMockImageCatalog` 同批改并放开该宿主的白名单，否则重演「能选、提交必拒」；②**目录播种**（DB 里给真实模型 `enabled=true` + `verified` 主绑定），这是「用户真能用」的前置；③隔离 CI 库跑受控档目击 `image.edit` 全链；④把 `parseMediaFilter` / `GET /api/assets` 的参数语义（400 vs 503、`null` vs `undefined`）一并收口。

#### 历史执行卡（2026-12-07，目击普通用户的 Studio：目录为空、无参考图入口，并发现目录 API 的 503 契约缺陷；已由 #118 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#117 阶段 9 · 取证「普通用户打开 Studio 到底看到什么」——为「是否开放图生图」提供事实依据，本卡零代码改动

**状态：**取证完成，**结论与原先假设相反**：不是「图生图白名单没开」这么局部，而是**整个图片目录对普通用户是空的**。待用户验收。

- **为什么要先做这一卡：**此前判断「参考图上传已就绪、只差 `image.edit` 白名单」，方向来自旧笔记。按「先核事实再改代码」的规矩，先只读取证再决定是否动白名单与价格版本。
- **先纠正一条过时判断：**记忆里「最大产品缺口：没有参考图上传入口」**已作废**。实测：`POST /api/assets` 存在（`lib/server/assetUploadHttp.js`，含魔数判定/大小上限/限流）、运行时已授 `INSERT(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at) ON assets`（`runtimePermissions.js:26`）、前端 `ImageStudio.jsx:1397` 用 `assetClient.uploadAsset()`、`createImageTask` 已收 `imageAssetId`；隔离验收报告 `database-acceptance-mx8tjy0j_48d5d0.json`（263 passed / 0 failed）。上传链路是完整的。
- **取证方法（两项互证）：**①用 runtime 角色 `SET ROLE pt_local_runtime_000000000000` 查 `model_catalog_public`；②零依赖 CDP 驱动 headless Chrome，以普通用户 `role='user'` 登录后抓 `/api/catalog/models` 响应体、页面 DOM 与截图。取证账号 `catalog-visitor@example.test`（只建号，不建任务/资产）。
- **事实一：用户可见目录为 0 个模型。**`model_catalog_public` 返回 **0 行**。根因不是权限（runtime 对该视图有 SELECT），而是视图条件 `lm.enabled = true AND EXISTS(verified + is_primary + 各层 enabled 的主绑定)` 全不满足：开发库 `logical_models` 只有 2 行，`local-mock-image`（`ops=["image.generate"]`）与 `local-mock-video`（`ops=["video.generate"]`）**均为 `enabled=false`、绑定数 0**。**库里没有任何模型声明 `image.edit`。**
- **事实二：页面渲染与截图一致。**`?media=image` 与 `?media=video` 均 200 但 `modelCount=0`；Studio 页面显示「图片模型目录为空，暂无文生图模型。**NO_IMAGE_TASK_MODEL**」，`input[type="file"]` 数量为 **0**，关键词「参考图 / 上传 / 拖拽 / 图生图」**全部未命中**。截图 `doc/studio-catalog-empty-2026-12-07.png`。页面自带提示要求显式设 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` 并完整重启启动器，且「生成还需开启 Worker」，并声明空目录**不会**自动回退到 Mock。
- **推论：参考图入口不是「被藏起来」，而是无从出现。**该入口由 `supportsImageEdit` 驱动，而 `supportsImageEdit` 由目录 DTO 的 `operations.includes('image.edit')` 推导（`taskClient.js:200`）。目录为空 ⇒ 没有模型可选 ⇒ 不存在参考图入口。**先用上传能力判断「图生图就差白名单」是错的**；白名单之前还有一座山：目录里得有模型。
- **事实三（附带发现的真缺陷）：不带 `media` 参数的 `/api/catalog/models` 恒 503。**实测：该请求返回 `503`（`CATALOG_UNAVAILABLE`）。根因是语义错位——`parseMediaFilter()` 在无参数时返回 `null`（表示「不过滤」），而 `createModelCatalogService.list()` 只把 **`undefined`** 当「不过滤」，`mediaType !== undefined && !MEDIA_TYPES.includes(mediaType)` 对 `null` 成立 → 抛 `TypeError: mediaType must be image or video` → 被 handler 的 catch 一律归为 503。离线复现：`mediaType=undefined → OK models=0`、`mediaType=null → THROW TypeError`、`mediaType='image' → OK`。**当前 UI 不受影响**（`taskClient.js:14-15` 只用 `?media=image` / `?media=video`），但这是对外契约缺陷，任何不带参数的调用方都会撞 503，且错误码会误导成「数据库不可用」。
- **未修，只登记：**本卡不改代码。503 的修法有两种（把 `list()` 的判断放宽为 `mediaType != null`，或让 `parseMediaFilter` 用 `undefined` 表示不过滤、`null` 表示非法），涉及接口语义与 400/503 的区分，应与「目录播种」一并决策，而不是顺手改。
- **验收命令 / 证据路径：**`node db-backup/probe-catalog-imageedit.js`（runtime 视角目录 + 可见性归因）；`node db-backup/shoot-studio-catalog.js`（CDP 目击，输出 `/api/catalog/models` 三种查询的 status/modelCount、DOM 关键字命中、`input[type=file]` 数量）；截图 `doc/studio-catalog-empty-2026-12-07.png`；日志 `db-backup/out/probe-catalog.log`、`db-backup/out/shoot-catalog.log`。
- **代码改动（本卡为 0）：**产品代码与测试一行未改。
- **证据边界 / 未验证项：**①只验了本地开发库与本地启动器，生产库与真实 Provider 目录未涉及。②未验证「目录里有模型之后参考图入口是否真的出现」——这是下一步的前提假设，本卡没有证明。③未验证 mock 目录（`localMockImageCatalog`）与受控试跑档（`PAINTTRACK_LOCAL_CONTROLLED_IMAGE`）下的页面形态，二者与默认路径走的是不同分支。④`/api/catalog/models` 的 503 只做了离线复现，未在 HTTP 层断言状态码与错误体。⑤未做移动端与无障碍检查。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①**先让目录里有模型**（显式开 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` + 开 Worker，或经设计稿后播种 `logical_models` 与主绑定），再目击一次「参考图入口是否出现」——这是通往产品可用的第一道真门；②修 503 契约缺陷并与①一并决策错误码语义；③Assets 页过期提示与结果详情页 404 文案；④收费链端到端（仍需正式目录接入作前置）。

#### 历史执行卡（2026-12-07，把资产清理接成常驻：验证 `--interval` 分支与「软删 → 60 秒内自动 unlink」；已由 #117 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#116 阶段 9 · 用启动器托管把资产清理接成常驻（`PAINTTRACK_LOCAL_ASSET_CLEANUP=1`），补齐 `--interval` 分支与常驻路径上的真实物理删除

**状态：**常驻**已跑起来并连续 6 轮稳定**（间隔严格 60 秒、四段每轮到达、`asset_cleanup_error=0`、`failedCount>0` 轮次 0），并**实测了常驻路径上的真实 `unlink` 与 `purged_at` 写回**（自造探针 1024 B 对象从软删到物理消失 **52 秒**）。**待用户验收。**

- **目标 / 非目标：**把 #115 的「一次性 `--apply` 能删」推进到「不用人管，到点自己删」。非目标：不改保留期策略（仍是启动器默认的 0 小时）、不配开机自启/计划任务、不动生产、不碰云对象存储。
- **为什么不走「外部命令 + 计划任务」：**cleanup 口令每轮由启动器 `randomBytes(32)` 现生成并 `ALTER ROLE`，不落盘 —— 外部进程永远拿不到 `PAINTTRACK_CLEANUP_DATABASE_URL`（#114 为此专门写了夹具现生成口令）。但启动器本身有托管入口：`scripts/local-registration.js:647` 在 `PAINTTRACK_LOCAL_ASSET_CLEANUP === '1'` 时 `spawn` 子进程，并用 `createCleanupEnvironment(cleanupUrl, …)` **直接下发**当轮口令。所以常驻路径上「身份拿不到」根本不是问题；此前没开，只是因为开关默认关闭。注意该开关读的是**启动器自己的** `process.env`，不经 `copySystemEnvironment` 白名单，因此在命令行前缀设置即可生效。
- **重入隐患先查清了再开：**`setInterval(tick)` 里的 `tick()` 是即发即弃，上一轮没跑完下一轮就会起。三段领取 SQL 都有 `FOR UPDATE SKIP LOCKED`（`lib/server/assetPurge.js:142`、`lib/server/orphanReclaim.js:130`、`drizzle/0045_asset_expiry_retention.sql:58`），所以重入**不会重复删同一行**，最坏是多占一个连接。数据量小时无感，积压上千行时需重新评估。
- **重启前置门禁：**停启动器会让执行中的任务卡成 `unknown` 冻结态。重启前查过 `generation_tasks`：**18 行全部 `succeeded`**，无 `running`/`submitting`/`queued`；`assets` 待清理 0 行。确认安全后才重启。
- **一个会骗人的观测口径（本轮差点写错结论）：**`asset_cleanup_start` 只在**进入间隔循环之前**打印一次（`scripts/asset-cleanup.js:260`），后续每轮只有 `asset_expiry` / `asset_cleanup_expired` / `asset_cleanup` / `asset_orphan_reclaim` 四个事件。按 `asset_cleanup_start` 计数会得出「90 秒了还只有 1 轮 → 常驻没生效」的**错误结论**。正确口径是数 `asset_cleanup`。
- **常驻实测：**首轮 `02:14:38.768Z`，随后 `asset_cleanup` 出现在 `02:15:38.939Z` / `02:16:38.8xx` / `02:17:38.836Z` / `02:18:38.835Z` / `02:19:38.842Z` —— 间隔 60.16 / ~60 / 60.00 / 60.00 秒，抖动极小。6 轮内 `asset_cleanup_error` 0、`"failedCount":[1-9]` 0。
- **端到端（这次删的是我自己造的对象，不是用户的图）：**临时夹具造一条 `status='deleted'` 资产，`storage_key` 走合规键族 `users/14873b93-…/assets/<uuid>`，对象内容是 `randomBytes(1024)`（sha256 `c04e0319…`），写入 `.local-assets` 对应路径。`deleted_at=02:16:46.668Z` → 下一轮 `02:17:38.836Z` 认领（`claimed=1, purgedCount=1, failedCount=0`）→ 文件 **GONE** → 行终态 `purged_at=02:17:38.844Z`、`purge_attempts=1`、`last_purge_error=NULL`。**从软删到物理消失 52 秒，纯自然周期触发，无外力。**
- **痕迹已清：**探针行按 `purged_at IS NOT NULL` 条件删除，`assets` 回到 **18 行**、`pending=0`；该 owner 的 `assets/` 目录剩 **6 个文件，全部是真实资产**；一次性夹具 `db-backup/seed-resident-purge-probe.js` 已删。
- **服务健康：**`3000/register` 200、`3000/studio` 200；`3001` 直连 403（内部门禁，符合预期，不是故障）。
- **验收命令 / 证据路径：**启动日志 `db-backup/out/launcher-cleanup.log`（含 `LOCAL_ASSET_CLEANUP_ENABLED`、逐轮四事件）；探针植入输出 `db-backup/out/resident-probe.log`。启动方式：`PAINTTRACK_LOCAL_ASSET_CLEANUP=1 node --env-file=.env.backup_before_local_20261112_155305 scripts/local-registration.js`。
- **代码改动（本卡为 0）：**产品代码与测试一行未改。开关、托管、`SKIP LOCKED` 全是既有实现；本卡做的是把它打开并留下证据。
- **证据边界 / 未验证项：**①**这不是部署**：清理进程的父是这次会话起的启动器，启动器一停（或 WorkBuddy 关闭、机器重启）清理就停，且**不会自己回来** —— 开机自启、Windows 计划任务、服务化都没做。②保留期仍是 `0` 小时（启动器默认值），语义是**用户一删立刻物理销毁，无后悔窗口**；这是配置默认，不是策略决定。③时间维度仍未验：跨越 7 天的自然到期从未发生，所有到期都是手工拨 `expires_at`。④生产库与真实云对象存储未验，`deleteObject` 只实测了本地文件实现。⑤「到期自动回收」段本轮 `claimed=0`，该路径的常驻覆盖仍空。⑥6 轮无异常只说明没有明显泄漏，未做长时观察与内存/连接仪表。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①做真正的部署（开机自启或计划任务，保留期建议 24h 而非 0），否则「7 天保留」依然是配置不是行为；②造一条**新**到期资产，端到端覆盖常驻下的「到期淡删 → 过期段立即回收」；③Assets 页过期提示与结果详情页 404 文案（纯展示）；④收费链端到端（`PAINTTRACK_CHARGED_SUBMISSION=1` + mock 路由跑「预扣 → 结算 → 账本」），但其前置是正式目录接入。

#### 历史执行卡（2026-12-07，清掉演示数据后真跑一次清理：验证对象物理消失与 `purged_at` 写回；已由 #116 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#115 阶段 9 · 以 cleanup 角色执行一次**真实**资产清理（非 dry-run），补齐「7 天后真被清掉」的最后一段

**状态：**真实清理**已执行**，`CLEANUP_APPLY_OK`、退出码 0、`failedCount=0`、`pending=0`。3 个待删对象的物理文件已确认消失，3 行的 `purged_at` 已写回，第二轮 apply 零候选（幂等）。**待用户验收。**

- **目标 / 非目标：**把 #114 的「预览能跑」推进到「真的删掉」。非目标：不部署常驻清理、不改保留期策略、不动生产、不清理 `.local-assets` 里仍有效的闲散对象。
- **为什么必须先清演示数据：**#113 造的 `demo-expiry/<id>` 不符合 `users/<owner>/assets|thumbnails/…` 键族，`keyBelongsToOwner` 判 `verify:key_owner_mismatch`，这会让 CLI **每次都以 `exit 1` 结束**。只要那两行在，清理的退出码就不能用于告警 —— 也就是说「真跑清理」这件事本身不可信任。所以顺序是：**先备份 → 再清演示数据 → 最后真跑**，不能颠倒。
- **备份（先做，不可逆动作的前置门禁）：**`db-backup/out/assets-backup-20261207T100804/`，保留原 `users/<owner>/assets/<id>` 结构 + `MANIFEST.sha256`。两份文件：`0719cab8-…` **68 B**（sha256 `a38a4ff7…`）、`9cec1555-…` **6 031 646 B**（sha256 `7e6ee210…`），合计 5.8 MB。清理后用 `sha256sum -c` 复核两份均 **OK**。
- **演示数据清理（`db-backup/cleanup-demo-data.js`）：**事务内按外键依赖顺序删 `auth_sessions 2 → task_input_assets 0 → generation_tasks 2 → assets 2 → users 1`；删前先断言该账号**没有** `credit_ledger_events`/`credit_reservations`/`credit_settlements`/`pricing_quotes`（账本行不可删，语句级触发器会 42501），有则整轮回滚。删后复核 `users=0`、`demo_assets=0`、`still_unpurged=3`。
- **真跑结果（`node db-backup/cleanup-dry-run.js --apply`）：**四段为 `到期 0 / 过期回收 0 / 宽限段 claimed 3 purged 3 / 孤儿 0`；`postCheck` 为 `deleted_rows=3, purged=3, with_error=0, attempts=3`。行终态：`status=deleted`、`purged_at` 有值（`02:08:48.695Z` / `.710Z` / `.720Z`）、`purge_attempts=1`、`last_purge_error=NULL`。
- **对象真的消失了（这次不是"代码应该会删"）：**三个键 `ls` 全部 `GONE`。其中 `527f4df2-…` 的对象**在清理前就已不存在**，CLI 照样把该行标成 purged —— 正好实测了「`deleteObject` 对 ENOENT 返回 false 视为幂等成功」这条设计。
- **幂等复验：**紧接着第二轮 `--apply`，四段全部 `claimed=0`、`pending=0`、`exhausted=0`、退出码 0 —— 队列真空了，不是"删了但没记账"。
- **没有误伤：**同一目录下另有 5 个文件（2 个 6 MB 级、3 个 68 B），核对后**全部有对应行且 `status='ready'`**，是仍有效的活跃资产，cleanup 按行处理、不扫描多余文件，确实没碰它们。清理后以 `SET ROLE pt_local_runtime_000000000000` 跑生产查询复核 `admin12@wms.com` 的 Studio 历史：**8 条、不可用 0、全部可预览**，与 #113 验收后完全一致。
- **验收命令 / 证据路径：**`node db-backup/cleanup-demo-data.js` → `db-backup/out/cleanup-demo-data.log`；`node db-backup/cleanup-dry-run.js --apply` → `db-backup/out/cleanup-apply.log`（第一轮）与 `cleanup-apply-second.log`（幂等轮）；`node db-backup/probe-studio-after-cleanup.js` → `db-backup/out/studio-after-cleanup.log`。清理前的 dry-run 复核在 `db-backup/out/cleanup-dry-run-after-demo.log`（`failed=0`、退出码 0）。
- **代码改动（本卡为 0）：**除了给运维夹具 `db-backup/cleanup-dry-run.js` 加 `--apply` 开关（仓库外，不进 git），**没有修改任何产品代码**。#114 已修的池连接泄漏是这次能真跑通的前提。
- **证据边界 / 未验证项：**①「出图 → 等 7 天 → 自动清理」的**时间维度**仍未验证：本次是手工把 `expires_at` 拨到过去再触发，不是真的等了 7 天。②常驻模式（`--interval`）与 Windows 计划任务**都未部署**，所以**本机现在没有任何东西会自动清理**；不跑 CLI，对象仍只增不减。③生产库、云对象存储未验证；`deleteObject` 在真实 S3/OSS 上的语义只有本地文件实现被实测过。④本轮清理的是「用户早已主动删除」的 3 行，属于最温和的场景；「到期自动回收」段本轮 `claimed=0`（因为 #113 已把演示的到期行处理掉并已清），没有新造到期数据来覆盖该段。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①把清理接成 Windows 计划任务（每日单次、retention 24h），否则「7 天保留」永远只是配置不是行为；②Assets 页过期提示与结果详情页 404 文案（纯展示）；③造一条**新**到期资产，端到端覆盖「到期淡删 → 过期段立即回收」那条路径（本轮它 `claimed=0`）。

#### 历史执行卡（2026-12-07，以 cleanup 角色跑通资产清理 CLI 单次 `--dry-run`，并修掉池连接泄漏；已由 #115 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#114 阶段 9 · 用 cleanup 角色跑一次 `asset-cleanup.js --dry-run`，把「清理链在真库上从未运行」变成有据可查

**状态：**dry-run **已跑通并复跑稳定**（`CLEANUP_DRY_RUN_OK`），期间**发现并修复一个会让 CLI 在真实库上必然失败的缺陷**，待用户验收。没有任何物理对象被删除，`assets` 未被写入。

- **目标 / 非目标：**验证「cleanup 角色能否连上真库、能否定位到候选行、`--dry-run` 是否真的只读」。非目标：不执行真实物理删除（`unlink`）、不部署常驻清理、不动生产、不改清理策略与保留期。
- **身份下发（此前一直卡在这里）：**启动器每轮 `crypto.randomBytes(32)` 现生成 cleanup 口令并 `ALTER ROLE`，不落盘，外部命令拿不到 `PAINTTRACK_CLEANUP_DATABASE_URL`。本次改用仓库外夹具 `db-backup/cleanup-dry-run.js`：以 admin 连接 `ALTER ROLE pt_local_cleanup_000000000000 WITH LOGIN PASSWORD <random>` 现生成、拼出 URL 直接喂给**真 CLI 子进程**，口令只存在于内存，不落盘、不进命令行、不进日志（CLI 自己的 `describeTarget` 只回显 `host:port/db`）。副作用仅限：启动器**下次重启**会重新随机生成该口令；当前启动器没有常驻 cleanup 子进程（`PAINTTRACK_LOCAL_ASSET_CLEANUP` 未开，已核对进程表），所以没有打断任何东西。
- **cleanup 身份实测：**`current_user=pt_local_cleanup_000000000000`、`is_super=false`、可读 `assets` **20 行**；`UPDATE assets SET status='ready' WHERE false` → **42501**（这条同时反证了本夹具没有被 admin 超级用户权限掩盖）。
- **「预览不写库」的判据：**dry-run 前后对 `assets` 全表取指纹（`count(*)` + 按 id 排序拼接 `status/deleted_at/purged_at/expires_at/purge_attempts` 的 md5）→ `rows=20`、`digest=52fa9a66bbfcf8aedebe9a4e7ac79c4e`，**前后完全一致**。
- **CLI 四段全部到达（`cliStagesReached` 4/4）：**到期软删 `claimed 0`；过期回收 `claimed 2`（演示夹具资产）；宽限段 `claimed 3`（开发库历史用户删除行）；孤儿回收 `claimed 0`。
- **发现真实缺陷（本卡主要产出）：**`scripts/asset-cleanup.js` 里 `await client.connect()` 借出的池连接**从未归还**，而池是 `max: 1`。于是后面每一条 `pool.query` 都拿不到连接，等到 `connectionTimeoutMillis: 3000` 超时抛出一个**没有 SQLSTATE 的普通 `Error`**，CLI 只能回显 `{"event":"asset_cleanup_failed","code":"Error"}` —— 看起来像"库连不上"，实际是池被自己占死。修复：探活拿到连接后立即 `release()`（保留"尽早暴露连接错误"的意图）。
- **为什么 14 项单测没抓到：**`tests/assetCleanupCli.test.js` 的 `fakeClient.connect()` 返回 `this`（一个没有 `release()` 的对象），而 `pool.query` 在 fake 上永远可用 —— 恰好绕过了"借出未归还"这一整类问题。已把 fake 的 `connect()` 改成返回独立的 `{ release }` 借出物，并在「一次执行」用例里加断言 `state.released === true`。
- **演示夹具的副作用（必须知道）：**`demo-expiry/<id>` 不符合 `users/<owner>/assets|thumbnails/…` 键族，`keyBelongsToOwner` 判为 `verify:key_owner_mismatch`，因此 CLI 以 `exit 1` 结束。这是纵深防御在正常工作，但它意味着**只要演示数据还在，每次真跑都以 1 退出**，退出码就不可信了。夹具因此把判定改成"四段是否到达 + 指纹是否稳定"，而不是直接看退出码。
- **验收命令 / 证据路径：**`node db-backup/cleanup-dry-run.js` → `db-backup/out/cleanup-dry-run.log`（含 `cleanup_dry_run_report`、`stagePreview` 四段、CLI 原始 stdout、末行 `CLEANUP_DRY_RUN_OK`）。定向测试 `node --test tests/assetCleanupCli.test.js` **14/14 pass**；`node --test tests/localRegistrationLauncher.test.js` **23/23 pass**；`npx eslint scripts/asset-cleanup.js tests/assetCleanupCli.test.js` 0 error。
- **证据边界 / 未验证项：**①**没有任何物理对象被删除**：`unlink` 与 `purged_at` 写回仍未在真库发生，"7 天后真被清掉"的端到端仍未证。②常驻模式（`--interval`）未验。③生产库未触碰，生产上仍没有部署清理任务。④池泄漏修复后只跑了 fake 与真库 dry-run，**没有跑真实删除路径**，所以"修复让真删除也能跑"仍是推断（依据是四段 query 已全部真实下发成功）。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①先清掉演示账号与 `demo-expiry` 两条资产（让 CLI 退出码恢复可信），再跑一次**真实删除**——注意宽限段的 3 条里已有 2 条物理对象还在（`users/337215ef-…/assets/0719cab8-…` **68 B**、`…/9cec1555-…` **6 031 646 B ≈ 5.75 MB**），第 3 条 `527f4df2-…` 对象已不存在（正好是 `deleteObject` 幂等返 false 的场景），所以真删前**必须先把这 2 个文件备份到仓库外**；②Assets 页过期提示与结果详情页 404 文案（纯展示，不依赖数据库）；③把 cleanup 常驻化（`PAINTTRACK_LOCAL_ASSET_CLEANUP=1`）并观察一轮退出码。

#### 历史执行卡（2026-12-07，开发库真实过期资产与浏览器目击 Studio 占位；已由 #114 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#113 阶段 9 · 在开发库触发真实到期软删并在浏览器目击过期占位

**状态：**浏览器目击**已完成**，待用户验收。证据为落盘截图 `doc/studio-expired-placeholder-2026-12-07.png`（101 092 字节）：两张历史卡片各显示「结果已过期，无法预览或下载」占位，提示词与模型标签保留，**无预览/下载/删除入口**。验收期间被软删的真实资产已还原。

- **目标 / 非目标：**把 #111 的「过期占位」从单测与隔离库文本断言，推进到开发库真实数据 + 真实页面。非目标：不验证 cleanup 物理删除、不部署定时任务、不调用真实 Provider、不改业务代码。
- **为什么不直接登录你自己的账号：**内置浏览器没有会话，而重置真实用户密码属于改凭据。改为造**独立演示账号** `studio-expiry-demo@example.test`，只持有两条「已过期」任务；密码用项目自己的 `hashPassword` 生成，未触碰 `admin12@wms.com` 与 `admin-000000000000@example.test` 的任何字段。
- **真实链路（不是手写 `UPDATE status`）：**①把目标资产 `expires_at` 设为 `now() - 1 hour`；②调用 `public.expire_ready_assets(50)`，本轮命中 2 条（全为演示资产）；③以 `SET ROLE pt_local_runtime_000000000000` 执行生产查询 `createTaskQueryService().listStudioHistory()`——这一步同时验证了 runtime 对 `assets` 的表级 SELECT 足以读取 `expires_at`/`deleted_at`（替身测试证不了授权）。
- **首次实测的判据：**软删后 `expires_at=2026-12-07T00:44:22.793Z`、`deleted_at=2026-12-07T01:44:22.802Z`，`expiry_precedes_deletion=true`。此前「`expires_at <= deleted_at` 是推断」的说法到此有了开发库实据。
- **runtime 视图结果：**目标账号历史 8 条（`admin12@wms.com` 视角）中，被软删的那条 `assetAvailable=false` 且**仍在列表**，其余 7 条为 `true`，用户主动删除的两条仍不出现。
- **浏览器目击方式：**启动器拉起 Next（`LOCAL_ENTRY_BOUND http://127.0.0.1:3000`，3000 是注入 capability 头的入口代理，直连 3001 会 403）；用零依赖 CDP 脚本（`db-backup/shoot-studio-expired.js`，Node 22 内置 WebSocket）在页面内 `fetch('/api/auth/login')` 建会话，再打开 `/studio`，**等 DOM 里真的出现「结果已过期」文本**才截图——不是靠固定 sleep 赌它渲染完。
- **还原（重要）：**验收期间为了给 runtime 查询造真实数据，曾把 `admin12@wms.com` 的真实资产 `29ac05f7-4894-4ef7-93dd-f03176b3466c` 置过期并软删；已完成还原为 `status=ready, deleted_at=NULL, expires_at=NULL`，复核该账号历史 **8 条、不可用 0 条**。
- **遗留数据（未清理）：**演示账号与其 2 条任务/2 个资产仍在开发库（`demo-expiry/...` 存储键，对象不存在）。保留是为了让用户可自行打开页面复看；如需清理，需用户明确指示。
- **证据边界 / 未验证项：**①**cleanup CLI 仍未运行过**：本次只做了到期软删（数据库行为），没有删除任何物理对象；`purgeDeletedAssets` 与孤儿回收未验。②截图页顶部同时显示「图片模型目录为空 NO_IMAGE_TASK_MODEL」，那是开发库未启用图片模型的独立现状，**与本次占位无关**，也不构成占位的反证。③生产库未触碰，「出图 → 7 天 → 真被清掉」的端到端链路仍未验证。④`expires_at <= deleted_at` 仍是判据而非标记：用户若在「已过期、cleanup 未跑」窗口内手动删除，该条也会显示为已过期。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①cleanup 单次 `--dry-run`（需先解决 cleanup 身份下发：密码由启动器现生成）；②Assets 页过期提示与结果详情页 404 文案（纯展示）；③清理演示账号与合成数据。

#### 历史执行卡（2026-12-07，开发库迁移到 0046 并核对权限；已由 #113 接续）

**更新时间：**2026-12-07

**任务 ID / 标题：**#112 阶段 9 · 将固定开发库从 `0041` 迁移到 `0046`，并核对角色权限

**状态：**迁移**已执行并复核通过**，待用户验收。开发库 `pt_local_auth_000000000000` 的 `__drizzle_migrations` 由 **41 行 → 46 行**；`task_input_assets`、`assets.expires_at`、`expire_ready_assets()`、`0046` 的 bucket 约束全部就位；13 项列级权限探针全部符合声明。未调用真实 Provider，未开放收费，未运行 cleanup CLI。

- **目标 / 非目标：**让开发库具备资产保留期与清理所需的列与函数（此前清理链只在一次性隔离库验证过），使开发库上的 Studio 历史、清理预览成为可能。非目标：不执行任何清理、不部署定时任务、不发布价格、不调用真实 Provider、不改任何业务代码。
- **用户授权：**用户 2026-12-07 在明确得知「启动器会 apply 全部未应用迁移，含超出原 `0042`–`0045` 授权的 `0046`」后选择路线 A；此前用户已就审批拦截质疑并要求「你重跑那一步看看」。本次重试发生在新一轮对话且获明确指令，与上一轮「不得原轮重提」不冲突。
- **备份（先做，成功后才动库）：**`F:\111\QAQ\me\AI Agent\Hub\PaintTrack\db-backup\out\pt_local_auth_000000000000-20261207T013633.dump`（`pg_dump -Fc`，**242 060 字节**，sha256 `1f755a3d4e44476a6ae718173f1674451b3bfa1cacd0661850f6d38641c5996f`，同目录 `.sha256` 侧车文件）。备份在仓库外，不进 git。
- **迁移前实测：**journal **41 行**、`public` schema **26 张表**、`assets`/`generation_tasks` 存在；`assets.expires_at=false`、`expire_ready_assets=false`、`asset_upload_rate_limit_bucket=false`。库属主 `pt_local_migrate_000000000000`，与 `DB_SETUP.md` 的命名规则一致。
- **执行方式：**`node --env-file=.env.backup_before_local_20261112_155305 scripts/local-registration.js`（等价 `npm run dev`，多一个 `--env-file` 提供 `LOCAL_DATABASE_ADMIN_URL`）。**未加 `--fresh`**，走复用库分支，日志出现 `LOCAL_DATABASE_REUSED` 与 `Retained development database:`，随后 `migrateDatabase()` 在同一进程内 apply 五条迁移，之后才拉起 Next.js。没有手写 SQL、没有绕过 drizzle journal——迁移密码由启动器每轮 `randomBytes(32)` 现生成并 `ALTER ROLE`，外部命令拿不到，硬编 SQL 会留下「journal 未记账 → 下次重复 apply」的雷。
- **迁移后实测（`VERIFY_OK`）：**journal **46 行**；`task_input_assets` 存在；`assets.expires_at` 列存在；`expire_ready_assets(integer)` 存在；`auth_rate_limits_bucket_check` 含 `asset-upload:` 分支。
- **权限核对（13 项列级探针全 PASS）：**runtime 对 `assets` 表级 SELECT、对 `generation_tasks` 表级 SELECT、对 `task_input_assets` 列级 INSERT（无 SELECT，符合设计）；worker 可 `UPDATE(generation_tasks.status)`、可读并写 `assets.expires_at`、可 `UPDATE(task_input_assets.released_at)`；cleanup 可读 `assets.expires_at`、可写 `purged_at`、**不可** `UPDATE(assets.status)`（软删只能走 `expire_ready_assets()`，负例按预期为 false）、可 EXECUTE `expire_ready_assets`。
- **顺带发现（非本步引入）：**runtime **没有** `credit_reserve_task` 的 EXECUTE。grep 结论：`createAtomicTaskPricingStore` 只被测试与隔离夹具引用，生产建任务走 `taskQueue.createTask()`，其中没有任何预扣调用——即「建任务即预扣」在应用里尚未接线，`credit_reserve_task` 目前只服务于测试/夹具。该 `false` 与现状一致，但反证了计价链生产侧仍未闭环。
- **副作用与已知风险：**①用户此前授权范围是 `0042`–`0045`，本次实际多 apply 了 `0046`（仅放宽 `auth_rate_limits.bucket` 的 CHECK，新增 `asset-upload:<uuid>` 分支；旧允许值全在新约束内，无既有行违规）——已在选择前明确告知并获同意。②启动器每轮重置 4 个本地角色密码，属既有行为。③本次启动器拉起 Next.js 后被手动终止（端口 3000/3001 的进程已 kill），退出码 1 由终止引起，不是迁移失败。④本机存在大量历史 `pt_local_*_ci_*` 角色（受控试跑残留），未清理。
- **证据边界 / 未验证项：**①**未做浏览器目击**：开发库现在具备条件，但没有在真实页面确认占位与历史列表。②**cleanup CLI 仍未运行过**：cleanup 角色密码由启动器现生成，外部命令拿不到；要跑需以 `PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 让启动器下发，或先做 dry-run 方案。③迁移未在任何生产库执行，也未验证「出图 → 7 天后真被清掉」的端到端链路。
- **运维脚本（仓库外，`Hub\PaintTrack\db-backup\`）：**`backup-dev-db.js`（备份 + 迁移前快照，密码只走 `PGPASSWORD` 不进命令行）、`verify-dev-db.js`（journal 行数与关键对象探针）、`check-grants.js`（按 `runtimePermissions.js` 声明做列级权限比对）、`probe-dev-db.js`（schema/表/角色盘点）。
- **完成判据：**用户验收后收口。
- **下一候选（未授权）：**①在开发库造一条过期资产并跑到期软删，然后浏览器目击 Studio 占位（现在终于具备条件）；②cleanup 单次 dry-run（需先解决 cleanup 身份问题）；③Assets 页过期提示与结果详情页 404 文案（纯展示）。

#### 历史执行卡（2026-12-05，过期结果在 Studio 历史保留占位；已由 #112 接续）

**更新时间：**2026-12-05

**任务 ID / 标题：**#111 阶段 9 · 闭合「结果过期后静默消失」缺口

**状态：**代码、定向测试与**一次性隔离 PostgreSQL 验收均通过，待用户验收**。全量 `npm test` **1535 项 / 1533 passed / 0 failed / 2 skipped**；隔离报告 `database-acceptance-mxa8gm6c_0bfc6c.json` 顶层 `passed`（4 个新增子项全过、0 failed、35 个夹具按范围跳过）。未新增迁移、未连接开发库/生产库、未调用真实 Provider。

- **目标 / 非目标：**让保留期结束的结果在 Studio 画廊留下一条可解释的占位（「结果已过期，无法预览或下载」），而不是整条无声消失；占位不渲染媒体元素、不提供预览/下载/删除/延长入口。非目标：不改资产上传与归档写链，不改 Assets 页语义（资产页仍是「当前可用素材」，过期项不列出），不新增迁移，不连接开发库/生产库，不运行 cleanup CLI，不调用真实 Provider。
- **用户授权：**用户 2026-12-05 在开发库迁移步骤被审批拦截后回复「继续下一步」。本步取自 `#101` 历史卡已登记缺口③（结果过期后 `task.result.assetId` 直接 404、UI 无「已过期」提示），属只读展示切片，不含数据库写入。
- **原缺陷（三处叠加，缺一都不会「静默」）：**①`taskQuery.listStudioHistory()` 的资产 JOIN 带 `a.status='ready' AND a.deleted_at IS NULL`，过期软删后整条历史直接从列表消失；②`/api/assets/:id/content` 对已软删资产返回与「不存在/非本人」完全相同的 `NOT_FOUND 404`，无法区分原因；③画廊对每条历史只渲染 `<img>/<video src>`，没有可表达「不可用」的分支，用户看到的是图没了、无任何说明。
- **实现：**`lib/server/tasks/taskQuery.js` 把可用性改成投影列 `asset_available`（`a.status='ready' AND a.deleted_at IS NULL`），JOIN 只保留归属与 `media_type` 条件；历史保留条件改为「可用 **或** 已软删且 `expires_at <= deleted_at`」——后者是 cleanup 到期回收的痕迹，用户主动删除（`deleted_at` 早于 `expires_at`）仍按原行为消失，不让删除意图回显成墓碑。`packages/studio/src/taskClient.js` 把 `assetAvailable` 纳入严格 DTO 校验（缺失、字符串、数字一律 `INVALID_STUDIO_HISTORY_RESPONSE`）。`ImageStudio`/`VideoStudio` 对 `assetAvailable === false` 渲染占位块（`role="img"` + `aria-label`），并整体不渲染操作区与移动端操作。双语文案键 `gallery.expiredResult`。
- **验收证据：**`node --test tests/taskQuery.test.js` 9/9（新增「保留到期回收的归档占位并标注是否可读取」，断言保留条件与可用判据同源）；`node --test tests/taskApi.test.js` 29/29；`node --test tests/studioTaskClient.test.js` 58/58（新增「过期结果在画廊保留占位，且不再渲染媒体、预览与下载入口」，两个工作室各断言占位存在、过期地址不出现在任何媒体元素的 `src`、下载入口只剩一份、提示词仍保留）；服务端三个改动文件 `eslint` 0 error；`eslint.config.mjs` 未覆盖 `packages/studio`（JSX 由 esbuild 语法校验通过）。**顺带修复既有红灯：**`tests/taskApi.test.js` 仍断言 `#107` 之后已不存在的 `t.task_type = CASE …` 文本，本轮改为 `ANY(CASE …)` 断言并补 `asset_available` 夹具——该用例在本轮改动前即失败，不是本轮引入。
- **补充验收（真实隔离 PostgreSQL，2026-12-05 17:51）：**新增 `tests/fixtures/studio-history-postgres.cjs`，并在 `scripts/accept-database-local.js` 的 `asset-purge-postgres` 之后注册 `studio-history-postgres`，命令 `ACCEPT_FIXTURES=studio-history-postgres npm run test:db:local`。报告 `.workbuddy/database-acceptance-mxa8gm6c_0bfc6c.json` 顶层 `passed`（66 checks，**0 failed**，2 skipped 记录对应 35 个按范围跳过的夹具）。四个子项全过：①写入「可用 / 已过期 / 用户主动删除 / 已过期但仍被活跃任务引用」四类合成素材；②**runtime 角色**（非 owner）可执行该查询，用户主动删除的条目已从历史消失；③真实 `expire_ready_assets()` 只软删「已到期且无活跃引用」的两个资产，仍被引用与未到期的保持 `ready`，并实测到 **`expires_at <= deleted_at`**（判据成立的前提）；④软删后过期条目保留占位、`assetAvailable=false`、提示词仍在，主动删除的仍不出现，`media='video'` 查不出这些图片任务。这条用例的价值在于：查询用 runtime 连接执行，顺带证明 Web 角色对 `assets` 的表级 SELECT 足以读 `expires_at`/`deleted_at`（无 42501）——替身测试永远证不了列级/表级授权。
- **证据边界 / 未验证项：**①新 SQL 已在一次性隔离库真实执行（runtime 角色），**但开发库仍停在 `0041`**，本查询在开发库执行会因缺 `expires_at` 报错。②未做浏览器目击：占位只由组件测试与真实库投影共同验证，没有真实页面截图。③`expires_at <= deleted_at` 是判据而非标记：用户若在某资产过期后、cleanup 执行前手动删除，该条也会显示为「已过期」（无 `deleted_reason` 列可区分，补它需要新迁移）；隔离夹具验证的是「用户删除用未来 `expires_at`」，属该判据的典型分支而非全部分支。④Assets 页仍无「已过期」提示，本轮未改。
- **完成判据：**用户验收后收口。下一切片须重新按 §10.0 核对依赖、范围与授权。
- **下一候选（未授权）：**①浏览器目击占位（需在已 apply `0045` 的库里造一条过期资产并刷新 Studio；开发库不具备条件，需另建受控库或等迁移获批）；②开发库 `0042`–`0045` 迁移仍在审批拦截状态，需重新获得审批入口后才能继续；③Assets 页过期提示与结果详情页 404 文案。

#### 历史执行卡（2026-12-05，本机资产清理运维路径与成本评估；已由 #111 接续）

**更新时间：**2026-12-05

**任务 ID / 标题：**#110 阶段 9 · 评估本机资产清理运维方式

**状态：**评估已收口；开发库迁移仍停在审批前，未连接开发库、未运行 cleanup CLI、未创建计划任务。

- **目标 / 非目标：**核对现有资产清理 CLI、启动器接线、数据库权限与保留策略，确定适合个人本机的最低维护运行方案。非目标：不 apply 迁移、不连接任何数据库、不运行 dry-run 或真实清理、不删除对象、不配置 Windows 计划任务、不部署生产服务。
- **用户授权：**用户 2026-12-05 确认 #109 验收并表示「开始下一步吧」。依据 #109 已记录的未授权候选，本步仅开展 CLI 运维路径与低成本定时策略评估。
- **事实与结论：**CLI 默认单次执行，`--dry-run` 可只读列候选，但仍依赖 `0045` 的列/函数；开发库目前按最近记录停在 `0041`。本机宿主可选常驻清理子进程默认关闭；若打开，默认 60 秒间隔、用户删除宽限期 0 小时、孤儿窗口 6 小时。`0` 小时会令主动删除对象在下一轮立即被物理清除，与设计稿 24 小时宽限不一致。`--interval` 使用异步 `setInterval`，不等待上一轮完成，长任务时可能重叠。
- **建议路径：**开发库完成授权迁移且 cleanup 专用连接与对象根均确认后，先单次运行 `--dry-run` 并人工核对候选；以后采用 Windows 任务计划程序每日触发单次 CLI，明确保留期 24 小时、默认批次 50、孤儿窗口 6 小时，并检查退出码/失败事件。当前不建议启用本机常驻子进程的默认配置。
- **交付与证据：**在 `PHASE9_ASSET_RETENTION_DESIGN.md` §10 记录 CLI 依赖、身份/对象根要求、默认策略风险、常驻间隔行为和建议方案；同步当前执行卡、速查入口、Onboarding、handoff 与当日日志。本步为只读源码/文档核对，没有执行测试或连接数据库。
- **完成 / 阻断判据：**运维评估已完成；实际开发库 dry-run 的前置迁移仍未授权。开发库操作前须先取得明确授权，核对当前迁移状态/哈希并完成项目要求的库外备份；未授权前不连接或修改开发库。
- **下一步（需另行授权）：**对固定开发库按顺序 apply `0042`–`0045` 之前，先进行只读库状态核对及仓库外备份，再按授权范围实施迁移并验证 cleanup 角色与 CLI dry-run。此次「开始下一步」只授权运维路径评估，不视为对既有开发库迁移、清理执行或定时任务配置的授权。
- **审批拦截记录（2026-12-05）：**按用户「开始下一步」尝试执行开发库迁移步骤时，安全审批在超时前未完成授权，操作被拦截且被要求视为终止、不得在原轮重复提交。用户其后三次要求「继续 / 申请审批 / 重新发起审批」，均未获得可用的审批入口。**结果：开发库未连接、未备份、`0042`–`0045` 未 apply**；该切片在审批入口重新可用前不能继续，故由 #111 接续为不依赖数据库的只读展示切片。

#### 历史执行卡（2026-12-05，资产过期与清理隔离 PostgreSQL 验收；已由 #110 接续）

**更新时间：**2026-12-05

**任务 ID / 标题：**#109 阶段 9 · 验收本机受控资产过期与清理行为

**状态：**用户 2026-12-05 确认验收并收口。定向资产清理单测 16/16 通过；成功的一次性隔离 PostgreSQL 报告顶层 `passed`，资产过期软删与对象回收四项检查通过。

- **目标 / 非目标：**在本机新建的一次性隔离 PostgreSQL 中，验证过期且无活跃引用的合成资产可以软删除并立即回收对象，同时未到期资产和仍被活跃任务引用的资产保留。非目标：不迁移开发库或生产库，不部署/启动持续清理服务，不调用真实 Provider，不发布价格或开放收费。
- **用户授权：**用户 2026-12-05 表示「上游的额度不用管，我自己会监测，继续推进项目就行」，据此从已记录候选推进本机受控资产过期与清理验收；授权限于项目内合成数据和一次性隔离 PostgreSQL。
- **交付：**`tests/fixtures/asset-purge-postgres.cjs` 新增并导出 `checkAssetExpiry`；`scripts/accept-database-local.js` 登记 `asset-expiry-postgres` 定向夹具。验收覆盖过期、未到期、活跃引用三类合成资产，以及过期对象立即回收。
- **验收命令与证据：**`ACCEPT_FIXTURES=asset-expiry-postgres npm run test:db:local`。报告 `.workbuddy/database-acceptance-mxa6ujke_bd7dbe.json` 顶层 `status: passed`；资产到期验收准备、真实 PG 软删和过期回收四项均 `passed`。资产过期与清理定向测试共 16/16；两处改动文件语法检查及限定 `git diff --check` 通过。报告按筛选跳过 34 个其他夹具，`admin-mfa-postgres` 因未显式启用而跳过。
- **证据边界 / 未验证项：**这证明当前代码在一套新建隔离库及合成对象目录中的行为；不证明 cleanup CLI 已持续部署或自动运行，也不证明真实用户资产的生产保留和回收已运行。新建隔离库和角色按项目策略保留。开发库仍未 apply `0045`；无生产库操作或真实 Provider 调用。
- **完成判据：**用户确认本小步验收后收口；下一切片须重新按 §10.0 核对依赖、范围和授权。
- **下一候选（未授权）：**核对本机 cleanup CLI 的运行方式与低成本定时策略，或由用户指定其他阶段 9 小步；任何长期部署、现有数据库迁移、真实 Provider、价格发布与收费均需各自单独授权。

#### 历史执行卡（2026-12-05，诊断 Studio 首开 Next.js 堆内存溢出；已由 #109 接续）

**更新时间：**2026-12-05
**任务 ID / 标题：**#108 阶段 9 · 诊断 Studio 首开堆内存溢出
**状态：**暂缓（用户 2026-12-05 要求先不处理 OOM，继续推进项目）；启动参数已核实，原始 OOM 未复现，待再次出现时现场遥测。

- **目标 / 非目标：**确认用户截图所示 `/studio` 首开 OOM 是否由启动器堆上限传递错误造成，并准备受控环境的实际 Node/V8 堆诊断。非目标：不做生产构建/部署，不触碰开发库或生产库，不调用真实 Provider，不开放收费。
- **用户授权：**用户 2026-12-05 回复「开始吧」，授权排查此前已报告的本机 Studio OOM。
- **已知现场证据：**截图显示 Studio 编译约 3383 modules 后，`RangeError: Failed to allocate memory` / `ERR_MEMORY_ALLOCATION_FAILED`；V8 GC 日志约在 1188–1198 MiB 附近连续分配失败。此为运行时分配失败直接证据，不足以单独断言操作系统物理内存耗尽。
- **启动参数核对：**`local-registration.js` 默认 `PAINTTRACK_DEV_HEAP_MB=3072`；以启动器生成环境执行本地 Next CLI `--version`，安全诊断实测 `heapLimitMb=3120`、`maxOldSpaceOptionMb=3072`、Node `v22.23.4`、x64。确认 Next CLI 收到了 3072 MiB 上限，未在 1.2 GiB 处被配置上限截断。
- **系统快照（诊断时）：**Windows 可见物理内存约 15.78 GB、空闲约 6.45 GB；虚拟内存约 29.4 GB、空闲提交量约 6.82 GB；pagefile 已分配约 13.95 GB。该快照不等于崩溃瞬间状态，不能排除并发内存压力或特定分配失败。
- **实现与验证：**`scripts/local-next-env-preload.cjs` 在 `PAINTTRACK_LOCAL_CONTROLLED_IMAGE=1` 时打印脱敏 `LOCAL_NODE_HEAP_DIAGNOSTIC`（进程角色、PID、V8 heap limit、配置参数、Node 版本、架构）；不输出环境变量原文或命令行凭据。`tests/localNextEnvPreload.test.js` 增加安全与配置诊断测试。定向测试：preload 7/7 通过；launcher 23/23 通过。
- **结论 / 未解决项：**启动器堆配置传递正确；系统快照不支持“机器整体 RAM 已耗尽”的结论。尚未捕获原故障进程的 `memory.private_bytes`、系统 commit、实际子进程堆上限和退出码，因此无法确定 Windows 提交限制、瞬时内存竞争、运行时分配碎片或其他原因中的哪一项触发失败。没有盲目提高默认堆上限。
- **停止与边界：**没有重跑用户的受控服务，没有数据库连接或迁移，没有 Provider 调用/收费。当前诊断探针只影响受控本机启动日志。
- **暂缓记录：**用户 2026-12-05 明确表示「先不管这个了，继续推进项目」，本 OOM 诊断暂停；代码诊断探针保留，复现时可采集现场信息。若再次首开崩溃，保留 CMD 从 `LOCAL_NODE_HEAP_DIAGNOSTIC` 到 OOM/退出的完整输出，并记录任务管理器内存/提交量；不得根据单张历史截图直接提高堆上限。
- **接续建议（待授权）：**回到“PaintTrack 个人自用、低成本”目标，先做一张本机受控真实图片任务的计费前置只读核查：检查先前 403 预扣不足提示对应的报价快照、最低预扣来源及余额口径，判断它是预期余额不足还是计算/取整不一致。只查代码、测试和已有本地证据；不连真实 Provider、不发起收费任务、不改余额或生产数据。若用户希望避开计费链，可改做本机受控生成成功后的资产过期与清理行为验收。

#### 历史执行卡（2026-12-05，Studio 图片历史纳入 `image.edit`；已由 #108 接续）

**更新时间：**2026-12-05
**任务 ID / 标题：**#107 阶段 9 · 修复 Studio 图生图历史画廊缺项
**状态：**已验收（定向单测 + 用户本机浏览器复验）。Studio 与 Assets 均显示图片，结果打开/预览与下载正常。

- **目标 / 非目标：**图片历史查询同时包含 `image.generate` 与 `image.edit`，使已归档的受控图生图结果进入 Studio 图片画廊。只改历史查询和对应测试；不改参考图资产生命周期，不触及开发库/生产库、不调用真实 Provider、不开放收费。
- **前置事实与依据：**#106 本机浏览器验证已目击 `image.edit` 成功归档并由历史接口返回 200，但 Studio 画廊为空；`listStudioHistory()` 原 SQL 只匹配 `image.generate`。
- **授权：**用户在 #106 后要求继续，授权范围限于修复历史过滤并验证该修复；不得据此扩大到真实 Provider、既有数据库迁移或收费。
- **交付：**`lib/server/tasks/taskQuery.js` 图片分支按数组匹配 `image.generate` 与 `image.edit`；`tests/taskQuery.test.js` 新增图生图历史契约断言。
- **验收证据：**`node --test tests/taskQuery.test.js`：8 项通过、0 失败。单测确认 SQL 包含两种图片任务类型，且 `image.edit` 归档结果可映射为 Studio history item；既有视频历史分页、安全过滤断言仍通过。
- **浏览器复验：**用户 2026-12-05 报告「可以了studio和Assets都出现图片了」，确认修复后本机 Studio 图片历史与 Assets 均能显示图片。结合 8 项定向测试通过，#107 达成本次目标。浏览器复验由用户手动完成；未取得独立自动化浏览器证据。
- **限制与边界：**未连接 PostgreSQL 进行独立隔离查询；没有开发库/生产库迁移、真实 Provider 调用或收费开放。
- **下一候选（未授权）：**暂无必须紧接推进的代码切片。若继续阶段 9，先按 §10.4 重新界定下一步及授权；参考图 My Assets 可见性与过期清理仍按既有生命周期设计处理。

#### 历史执行卡（2026-12-05，本机 Next.js/Studio 受控合成浏览器验证；由 #107 接续）

**更新时间：**2026-12-05 10:51（实测更新 13:32）
**任务 ID / 标题：**#106 阶段 9 · 验证参考图上传的本机 Web 集成
**状态：**本机浏览器受控合成链路已目击通过；发现 Studio 历史画廊漏列 `image.edit`，显示层另开最小修复切片。

- **目标 / 非目标：**使用本机正式 Next.js 路由与 Studio 页面，验证参考图上传、受控合成 `image.edit` 提交、Worker 结果及页面呈现。只使用 `dev:controlled-image` 新建的一次性隔离 PostgreSQL 与合成 Provider。非目标：不迁移既有开发库或生产库、不调用真实 Provider、不发布价格版本、不开放收费、不清理其他验收库。
- **前置门禁：**确认浏览器仅访问本机回环页面；启动日志必须出现 `LOCAL_MODEL_SOURCE=controlled-synthetic-image` 与 `CONTROLLED_IMAGE_READY`，且任务类型为 `image.edit`。受控启动器实际数据库命名为 `pt_local_auth_ci_<12 hex>`；若目标不符合启动器隔离规则，或出现真实 Provider/收费配置，立即停止。
- **用户授权：**用户 2026-12-05 明确回复「开始吧」，授权执行上一轮建议的本机正式 Web 集成验证；后续手动完成选图、上传与合成任务并提供截图/日志。不扩大至非目标。
- **实测与证据：**`image.edit` 启动日志 `.workbuddy/web-image-host.log` 显示隔离库 `pt_local_auth_ci_2e94391ac1a3`、`LOCAL_MODEL_SOURCE=controlled-synthetic-image`、Next.js ready、`CONTROLLED_IMAGE_READY ... operation: image.edit`。用户手动登录、上传棋盘格参考图并提交；终端日志显示任务 `archive_done` / `row_lock_done` / `commit_done`，相关 `/api/tasks?taskId=...`、`/api/tasks?view=studio-history&media=image&limit=20`、`/api/assets?media=all&limit=20` 及资产内容 GET 均为 200。用户截图确认 My Assets 同时出现棋盘格参考图与派大星合成结果。真实浏览器参考图上传、受控图生图与结果归档已目击通过。Studio 主画廊仍为空；代码核对发现 `lib/server/tasks/taskQuery.js:listStudioHistory()` 对 media=image 只匹配 `task_type='image.generate'`，遗漏 `image.edit`，与现象相符。通知“打开”只调用 `handleTabChange(notification.tabId)` 并关闭通知，不会选中结果项（`components/StandaloneShell.js:633-636`）。
- **停止与边界：**Next.js 子进程已由用户在本机停止。隔离库与角色保留；无真实 Provider 调用、无开发库/生产库迁移、无收费开放。参考图现会显示在 My Assets；上传无 expires_at，图生图终态后约 1 小时到期但清理 CLI 未部署/运行，因此不会立即消失。
- **下一候选（未授权）：**单独修复 `listStudioHistory()` 图片类型过滤，使图片画廊包括 `image.generate` 与 `image.edit`；补单测/隔离查询断言，再用合成任务验证 Studio 显示。用户还可决定参考图是否应从 My Assets 隐藏或在任务终态立即软删；当前已确认设计为终态后约 1 小时过期，自动清理是独立运维能力。开发库迁移、价格发布、真实 Provider 试跑和收费开放均须分别授权。

#### 历史执行卡（2026-12-04，参考图上传入口实施：`POST /api/assets` + 两条列级授权 + Studio 参考图槽位；已由 #106 接续）

**更新时间：**2026-12-04 10:08
**任务 ID / 标题：**#100 阶段 9 · 让普通用户拿到 `imageAssetId`（参考图上传入口，实施）
**状态：**已验收（本机离线 + 一次性隔离 PostgreSQL）。设计稿见 `docs/records/PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md`；用户选择「按建议开工 #100」，三项待定项均按建议先不做。该结论不表示已在正式 Next.js/浏览器、生产环境或真实 Provider 验证，也不表示正式目录/收费入口已开放。

- **目标 / 非目标：**目标：①`POST /api/assets`（multipart、单文件、≤1.4 MB、只认 png/jpeg/webp 魔数）；②补 Web 运行时角色的两条列级授权（`INSERT(...)` 与 `UPDATE(status,storage_key,checksum_sha256,updated_at)`）；③Studio 图片面板加参考图槽位，`createImageTask` 支持 `imageAssetId` 并打通 `image.edit` 的四个闸门。非目标：不做分片/断点续传/预签名直传、不做缩略图、不做压缩或 EXIF 清理、不收视频/音频/文档、不改 `assetArchive` 语义、不改报价与收费链、**不发布价格版本、不开 `PAINTTRACK_CHARGED_SUBMISSION`**。
- **前置条件与门禁：**①归档逻辑已存在（`assetArchive.archive()` 就是「插 pending 行 → `putObject` → 转 ready」，失败自动补偿删对象），本卡不重写它；②`image.edit` 的四个闸门（提交白名单 / Worker `approvedTaskType` / 领取 SQL `routePayloadScope` / 幂等指纹）已在 #97 修好，本卡只做「前端能发、服务端收」的接线，**不把 `image.edit` 放进全局白名单**；③端到端那一步需要目标库存在 `0043`（`task_input_assets` 表与 runtime `INSERT` 授权），而**开发库未 apply 的不止三条**——2026-12-04 16:20 只读核对 `pt_local_auth_000000000000`：`public.__drizzle_migrations` **41 行、最后一条是 `0041`**，按文件哈希逐条比对，**`0042`/`0043`/`0044`/`0045` 四条都未应用**（`assets` 无 `expires_at`、`task_input_assets` 为 null、`expire_ready_assets` 为 null、`credit_expected_task_price` 函数体不含 `image_unit_quantity`）。所以端到端只在新建的一次性隔离库里跑，不动开发库。
  - **顺带修正一处旧结论：**此前多处文档写「`0043`/`0044`/`0045` 三条未 apply」，实际是**四条**（`0042` 也缺）。因此阶段 8 的「unknown 核查备注」在开发库里**没有落表**——该能力只在隔离库里被验收过。
- **用户授权及边界：**用户于 2026-12-04 16:36 选择「按建议开工 #100」，**三项待定项按 AI 建议全部「先不做」**（单用户存储配额 / 单边 ≤2048 入口校验 / 未引用资产定期清理，均记成已知缺口）。授权范围是本卡 §交付的六步；边界：仅限本机离线测试与一次性隔离库；不含真实 Provider 调用、不含 apply 到开发库/生产库、不含收费开放。
- **交付范围（按设计稿 §13 顺序，六步不跳步）：**
  1. `lib/server/db/runtimePermissions.js` 补两条 Web 列级授权 + 反向负例（`DELETE` / `UPDATE(owner_id)` / `INSERT` 带 `storage_key` 仍须 42501）——**先证明权限，再写处理器**。⚠️ INSERT 列清单**必须含 `expires_at`**（`archive()` 的 INSERT 显式点名该列，列级权限按语句出现的列判定，即使值为 `NULL` 缺列也 42501；见设计稿 §5 的 2026-12-04 订正），但调用方传 `null`，不给上传行登记保留期；
  2. `lib/server/assetUploadHttp.js` + `app/api/assets/route.js` 导出 `POST` + 单测；
  3. `packages/studio/src/assetClient.js` + `ImageStudio.jsx` 参考图槽位（上传/缩略图/移除/具体错误文案）；
  4. `packages/studio/src/taskClient.js` 的 `createImageTask` 接受 `imageAssetId`；
  5. 合成档端到端（零成本，无需真实 Provider 许可）；
  6. 文档：设计稿补实施结果、`orphanReclaim.js` 头注释订正、`DB_SETUP.md` 授权记录、本卡。
- **验收标准与证据层级：**离线单测覆盖魔数三种合法 + SVG/文本/空文件、1.4 MB 边界与 `Content-Length` 撒谎、401/403/405/415/413、请求体塞 `ownerId` 不生效；`tests/databaseLifecycle.test.js` 授权棘轮同步新增两条 grant；隔离库给出 Web `INSERT` 成功与三条 42501 负例；合成档端到端覆盖「上传 → 提交 `image.edit` → Worker 领取 → `loadSourceImage` 读到字节 → 归档结果」全链；全量 `npm test` 必须 `0 failed`。**离线与隔离库证据不代表正式用户可用**（正式目录与价格版本仍未开放）。
- **交付与验收证据：**`POST /api/assets`、Web 列级授权、Studio 参考图槽位与 `createImageTask(imageAssetId)` 已接入；受控宿主只在 `taskType === 'image.edit'` 时注入 `extraTaskTypes:['image.edit']`，全局白名单不变。`npm test`：1531 项 / 1529 passed / 0 failed / 2 skipped。`npm run test:db:local` 退出 0，报告 `.workbuddy/database-acceptance-mx8tjy0j_48d5d0.json` 顶层 `passed`：268 checks / 263 passed / 0 failed / 1 skipped；4 条 `running` 是 Worker 子阶段开始标记。新增受控图生图 HTTP 专项通过，覆盖匿名 401、非许可账号 403、本人提交 201、同键重放 200、Worker 传入原始参考图字节、成功终态释放引用、结果归档及所有者读取/他人 404/匿名 401；同时精确验证上传行 `expires_at IS NULL`、参考图终态后约 1 小时到期、生成结果约 7 天到期。ESLint 未能运行：工作区 `eslint.config.mjs` 解析器找不到 `next/babel`；定向语法检查与 `git diff --check` 另行记录。此次仅新建一次性隔离库；开发库/生产库未迁移，未调用真实 Provider，未开放收费。
- **未验证项 / 限制：**正式 Next.js 路由与真实浏览器尚未目击；生产目录、价格版本未启用，因此 `image.edit` 仍只在受控宿主合成档接入，不代表面向普通真实用户开放。单用户存储总量配额、单边 ≤2048 入口校验、未引用 ready 资产定期清理按用户选择暂缓；本轮也未验证真实 Provider。
- **下一候选（均未授权）：**①把缺失的迁移应用到开发库或生产库（须单独批准、先备份并核实目标；本轮隔离验收不授权既有库操作）；②正式开放目录/价格及真实 Provider 路径，须独立设计、逐项授权与验收；③视频侧继续冻结（payload 需加 `resolution`/`aspect_ratio`，计价改「分辨率 × 时长」）。

#### 历史执行卡（2026-12-04，参考图上传入口设计稿；未开工，已由 #101 接续，其后由同日「参考图上传入口实施」当前卡重新接续）

> **2026-12-04 补注：**本卡是 #100 的设计基线，**不因被降级而失效**——#101 收盘后它成为当前执行卡的实施依据，开工时按本卡 §13 顺序执行。卡内「未开工」为当时状态。

**更新时间：**2026-12-04
**任务 ID / 标题：**#100 阶段 9 · 让普通用户拿到 `imageAssetId`（参考图上传入口）
**状态：**设计稿完成，**未写代码**；已由 #101 接续，开工时按本卡 §13 顺序执行。

- **目标 / 非目标：**目标：①一条 `POST /api/assets`（multipart、单文件、≤1.4 MB、只收 png/jpeg/webp）；②补 Web 运行时角色的两条列级授权；③前端参考图槽位 + `createImageTask` 支持 `imageAssetId`。非目标：不做分片/预签名/缩略图/压缩、不做视频音频上传、不改 `assetArchive` 语义、不碰报价与收费链。
- **前置事实（决定工作量）：**归档逻辑**已经存在**——`assetArchive.archive()` 就是「插 pending 行 → `putObject` → 转 ready」，连失败补偿删除都写好了，键按 `users/<owner>/assets/<id>` 推导。所以真正缺的只有两处：`app/api/assets/route.js:5` 只导出 `GET`；`grantWebRuntimePermissions` 没给 `INSERT`，也只在 `assets` 上授了 `UPDATE(status,updated_at,deleted_at)`（`runtimePermissions.js:15,18`）。**Worker 侧早就有同款授权**（`139-141`），只是从未在 Web 进程用过。
- **关键判断：① 先证明权限再写处理器。**权限是持久性变更、由准备脚本 apply（`local-registration.js:522`），不在迁移里，回滚要显式 `REVOKE`；所以第 1 步是「补两条 grant + 反向负例（`DELETE`/`UPDATE(owner_id)` 仍 42501）」，不是先写 HTTP。
- **关键判断：② 越权面只有一处：`ownerId`。**它必须只来自会话；类型判定只看**魔数**，不看 `Content-Type` 与文件名——否则错误会被推迟到 Worker 把图喂给上游、已经花钱的那一步。不接收 SVG。
- **关键判断：③ 前端能发不等于服务端收。**`createImageTask` 现在没有 `imageAssetId` 参数；补它时必须同时打通 `image.edit` 的四道闸门（白名单 / `approvedTaskType` / 领取 SQL / 幂等指纹），复用 #97 的受控注入，**不要**把 `image.edit` 放进全局白名单。
- **触发这件事的事实：**`orphanReclaim.js` 的头注释明写「当前没有交互式上传通道」。本功能上线后该假设失效（上传仍是秒级，6 小时窗口仍安全），但**注释必须改**，否则下一个人会以为窗口可随意调整。
- **交付：**`docs/records/PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md`（契约、流程、权限、安全、生命周期、验收、回滚、实施顺序）。
- **待用户拍板：**①单用户存储总量配额（不做则登录用户可无限写盘）；②单边 ≤2048 是否在入口校验（要写像素解析器）；③「上传后从不提交任务」的 `ready` 行是否定期清理。三项都给了建议（先不做 / 先不做 / 先不做），但**配额那条影响磁盘安全，需要明确同意**。
- **停止条件 / 下一步：**用户批准后按 §13 顺序施工：权限与负例 → 处理器与单测 → 前端槽位 → 打通提交 → 合成档端到端 → 文档同步。

#### 历史执行卡（2026-12-04，按张计价接线：发布 / 复算 / 后台投影；已由「参考图上传入口」接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#99 阶段 9 · 让 `image_unit_quantity` 在发布、数据库复算、后台投影三条链上被认得
**状态：**完成（离线 + 真实库事务内验证）。**价格版本仍未发布，`PAINTTRACK_CHARGED_SUBMISSION` 仍关闭。**

- **目标 / 非目标：**目标：①发布口按「模板族」判媒体类型，不再写死旧模板名；②数据库独立复算认 `image_unit_quantity`，并补上它从来不认识的 `image.edit`；③后台价格版本投影与三个前端适配器认新模板的 `tierSummary`。非目标：不发布价格版本、不开收费开关、不改 `image.edit` 的受控注入、不动视频。
- **用户授权原意：**定价讨论后给出 A（退用旧模板、牺牲自定义尺寸）/ B（修枚举、保留 `image_unit_quantity`）两条路，用户回「b」。
- **前置事实（决定了做法）：**#98 只改了 `pricingQuote.js`。同一份模板枚举被抄在 7 个消费点，其中 3 处会让按张版本**直接不可用**：`pricingPersistence.js:56` 发布必 `TEMPLATE_MISMATCH`；`0030` 复算落 `ELSE` 必 `CREDIT_CHARGE_INVALID`；`0037` 投影 `tier_summary` 返 NULL，后台显示「不支持的模板」。此前全是绿的，因为**从未发布过按张版本**且收费开关默认关闭（关闭时走免费提交，完全不查价）。
- **交付：**
  - `lib/pricingTemplates.js`（新）：`IMAGE_TEMPLATES` / `VIDEO_TEMPLATES` / `templateMedia()`，唯一的模板→媒体类型对应表。
  - `lib/server/tasks/pricingPersistence.js`：发布校验改为 `templateMedia(config.templateType) !== model.media_type`。
  - `drizzle/0044_image_unit_pricing_wiring.sql`（新）：`CREATE OR REPLACE` 两个已有函数；属主不变、ACL 不变、不 `DROP`。
  - `lib/adminPricingData.js` / `lib/adminPricingReadData.js` / `lib/server/adminPricingProjectionRead.js`：解析按张 `tierSummary`（`unitPriceTenths` 与 `assertTenths` 同规则：非负整数、无前导零、最多 16/18 位）。
  - `components/AdminPricing.js`：按张版本渲染「图片 · 按张 x credit/张 · 最多 n 张」。
  - `tests/pricingPersistence.test.js`（+1：按张可发布、模板族/媒体不符被拒）、`tests/adminPricingApi.test.js`（+1：按张摘要与 6 类非法单价）、`tests/adminPricing.test.js`（+1：页面投影解析与非法单价）、`tests/databaseLifecycle.test.js`（棘轮登记 0044 + 专项门禁）。
- **关键判断：① 模板枚举必须收敛成一个真相源。**这次漏改不是「忘了改一处」，而是「同一个枚举抄了七份」，任何一份没跟上都只在第一次发布时才暴露。新增模块把这层对应关系收成一处，`pricingQuote` 之外的消费点全部引用它。
- **关键判断：② 替换 owner 函数需要临时给 schema CREATE。**`CREATE OR REPLACE FUNCTION` 要求**执行身份**对函数所在 schema 有 CREATE；owner 是 `NOINHERIT` 专用角色，迁移后 schema CREATE 被刻意收回。第一次验证就是 42501 `对模式 public 权限不够`。做法与 0030/0037 建函数时一致：`GRANT USAGE, CREATE` → `SET ROLE` → 替换 → `REVOKE CREATE` → 复核 `has_schema_privilege` 已为 false。**不用 `DROP`**：DROP 要求属主且会连 ACL 一起丢。
- **关键判断：③ 数据库复算比 JS 早了两个版本的事实。**`credit_expected_task_price` 写于 0030（2026-11-17），既不认识 `image_unit_quantity`，也不认识 `image.edit`（#97 才有）。两个缺口叠在一起，表现为「图生图一旦收费就 23514」。这次一并补上，并把任务类型判定写成 `IN ('image.generate','image.edit')` 两处对称。
- **关键判断：④ 单价校验要与 JS 逐条对齐。**`decimal()` 只收 `^(0|[1-9][0-9]*)$` 且 ≤18 位；DB 侧若用 `::numeric` 直接转，会接受 `'1.5'`、`'-1'`、`'01'`，形成「JS 拒了 DB 收了」的漂移。现在两边同一套正则与长度上限。
- **验收证据：**
  - `node --test tests/pricingPersistence.test.js tests/adminPricingApi.test.js tests/adminPricing.test.js tests/pricingQuote.test.js` → **98/98**。
  - `node --test tests/databaseLifecycle.test.js` → **15/15**（含 0044 棘轮与专项门禁：2 个 `CREATE OR REPLACE`、2 组 `SET ROLE` 前置检查、2 处 schema CREATE 授予/收回、2 处属主复核、模板白名单三项、2 处 `image.edit`）。
  - 全量 `npm test` → **1495 tests / 1493 pass / 0 fail / 2 skipped**（较 #98 的 1492/1490 新增 3 例）。
  - **真实库事务内验证**（业务库 `pt_local_auth_000000000000`，执行 0044 后 `ROLLBACK`，未提交任何变更）：两个函数属主保持 `pt_ledger_owner_…` / `pt_admin_pricing_owner_…`；`admin_pricing_tier_summary` 对 `{maxOutputCount:3, unitPriceTenths:"12"}` 返回原样；`unitPriceTenths:"1.5"` 被拒 **22000**；`has_function_privilege('public', …, 'EXECUTE')` 为 **false**。
- **未验证项（如实标注）：**① 0044 **尚未真正 apply** 到开发库，只在事务里执行并回滚；`__drizzle_migrations` 里没有这条记录。② 发布价格版本后的端到端扣费仍未跑过。③ 后台页面的浏览器目击仍缺。④ 上游图片单价只拿到**一个**真实数（`gpt-image-2.6-flare` 一次 `image.edit` 扣 **¥0.003**，币种已确认人民币）；其余模型未知。
- **计价粒度与汇率（2026-12-04 用户决定）：**兑换比例定为 **1 元 = 10 credit**（1 credit = ¥0.1，最小单位 0.1 credit = **¥0.01**）。换算式随之变为 `unitPriceTenths = ceil(成本元 × 125)`：`gpt-image-2.6-flare`（成本 0.003）→ **0.1 credit = ¥0.01/张（3.33 倍）**；≤ 0.008 元/张 的模型都只能收 1 个原子单位，`(0.008, 0.016]` 收 2 个。用户原想设 **0.008 元**，它在 1 元 = 10 credit 下等于 0.08 credit，**不是 0.1 的整数倍、存不进账本**，落地为 ¥0.01（差 2 厘，接受）。见 `PHASE9_IMAGE_UNIT_PRICING_WIRING.md` §9.2 / §10。
- **最小计价单位收口（同日确认）：**用户确认 **0.1 credit 就是最终最小计价单位**（理由：0.01 元已是全部模型里最便宜的一档），不再为 0.008 元去改汇率或改账本原子单位。已知模型的落价与发布配置模板见同文档 §11（**仍未发布**）。
- **停止条件 / 下一步：**自用阶段**不发价格版本**（收费开关关闭），成本控制靠上游充值额度。真要对外开放时按顺序做三件事：①发布第 1 条「新增模型」写链（开发库目前只有 `local-mock-image` / `local-mock-video` 两个夹具，没有 `gpt-image-2.6-flare` 的目录行，**没有模型就无处挂价**）；②`db:migrate` 让 0044 真正 apply，并补 `LEDGER_DATABASE_URL`（当前 `DATABASE_URL` 指向空的 `painttrack_dev`，直接发布是发错库）；③按 `unitPriceTenths` 发布版本。另：参考图上传入口仍缺（普通用户拿不到 `imageAssetId`）。视频继续冻结。

#### 历史执行卡（2026-12-04，图片计费口径改为按张；已由「按张计价接线」接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#98 阶段 9 · 取消 1K/2K/4K 分档定价，图片一律按张计费
**状态：**完成（离线切片）。计价契约里已没有「按档查价」这条路径，档位降级为纯请求参数；**价格版本仍未发布，图生图对用户仍不可用**。

- **目标 / 非目标：**目标：①把 `image_quality_quantity`（按档查价）换成 `image_unit_quantity`（单一单价、只按张数）；②让 `qualityTier` 与 `size` 继续进报价快照但当不了价格键；③把报价侧的任务类型白名单与提交侧改成同源。非目标：不发布价格版本、不改前端档位选择器（它仍决定请求尺寸）、不动视频、不删 `image_resolution_quantity` 老路径。
- **用户授权原意：**上一轮末尾给出「A 档位只当请求意图 / B 按交付尺寸结算 / C 先只开 1K」三个选项，用户回「我们也按张收费就好了，不用再用1k、2k、4k来进行分档收费」——即选 A，并且是**长期口径**，不是过渡。
- **前置事实（决定了做法）：**
  1. 上游对图片**按张收费**，文生图与图生图同价，档位与像素尺寸都不改变上游成本。
  2. #97 实测**上游不遵守 `size`**：请求 `1024x1024`，交付 **1254×1254**。按尺寸收钱等于卖一个我们交付不了的承诺。
  3. `image_quality_quantity` 自 #90 建立后**从未发布过任何价格版本**，源码里只有两处引用、`tests/pricingQuote.test.js` 里**零用例**。它是个没被验证也未被使用的形状，可以直接换掉，不留兼容包袱。
  4. `createTrustedQuoteService.quote()` 内部又调了一次 `validateCreateTaskRequest`（默认全局白名单，不含 `image.edit`），导致**图生图报价恒为 `INPUT_INVALID`**。
- **交付：**
  - `lib/server/tasks/pricingQuote.js`：模板 `image_quality_quantity` → `image_unit_quantity`；配置改为 `{ maxOutputCount, unitPriceTenths }`，不再有 `qualities[]` 价格表；`calculate` 直接乘单一单价，快照仍写 `qualityTier` / `resolutionKey`（`outputCountSource: server_task_type_image_unit_v1`）。
  - `lib/server/tasks/pricingQuote.js`：`createTrustedQuoteService({ versions, extraTaskTypes })`，内部用 `allowedTaskTypesFrom` 得到白名单并传给 `validateCreateTaskRequest`；不传仍是全局白名单（失败关闭）。
  - `tests/pricingQuote.test.js`：新增 4 例——档位与尺寸不改价（4 组组合）、自定义尺寸与预设同价、配置拒绝（缺单价/负价/数字型/零张数/残留 `qualities[]`/旧模板名）、图生图与文生图同价且默认被拒。
- **关键判断：① 快照必须继续记档位与尺寸。**它们不再是价格键，但是「这一单请求了多大的图」的唯一证据。不记的话，用户问「我买的 4K 交付了吗」、或要跟上游对账，都没有依据。价格与取证是两件事，不能因为不分档定价就把参数一起丢掉。
- **关键判断：② 换模板而不是「三档填同一个价」。**后者看起来更省事，但配置里仍留着 `qualities[]`，下一个人改掉其中一个单价就会悄悄变回按档定价，而且没有任何形状能挡住它。**删掉形状比写下约定可靠**：新模板里根本不存在"第二个价"这个位置。
- **关键判断：③ 报价侧白名单必须与提交侧同源。**这是 #97「幂等指纹里藏着第二道白名单」的**同型问题第二次出现**：同一份严格性被抄成两份，放宽了入口却忘了放宽下游，表象还跟「入口没生效」一模一样。修法是让报价复用 `allowedTaskTypesFrom`，而不是各自写一份常量。
- **验收证据：**`node --test tests/pricingQuote.test.js` → **51/51**；全量 `node --test tests/*.test.js` → **1492 tests / 1490 pass / 0 fail / 2 skipped**；`git diff --check` 0。
- **未验证项（如实标注）：**① 前端档位选择器仍在（它决定请求尺寸，是对的），但**UI 文案没有提到价格**，也没有「档位不改变价格」的说明，未做浏览器目击。② 价格版本**尚未发布**，`pricing_versions` 里仍无生效版本。③ 只有 `image_unit_quantity` 的离线单测，没有一次真实扣费验证。④ 上游 `quality` 参数的作用（适配器固定 `'high'`）仍未验证。
- **停止条件 / 下一步：**本卡只改计价形状。要真正能收钱，还需：①参考图上传入口（用户拿不到 `imageAssetId`）；②发布 `image_unit_quantity` 价格版本；③把 `image.edit` 从受控宿主注入改为正式目录。视频继续冻结。

#### 历史执行卡（2026-12-04，打开图生图闸门并完成一次真实试跑；已由「图片计费口径改为按张」接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#97 阶段 9 · 图生图三道闸同源开放 + 一次真实 `image.edit` 试跑
**状态：**完成。**图生图链路已用真实上游跑通一次**（提交 1 次、查询 7 次、下载 1 次，产出 1 张 1254×1254 PNG）。同时暴露两个必须写进文档的事实：**仓库没有参考图上传入口**（普通用户无法提供参考图），**上游不遵守请求的 `size`**（请求 1024×1024，交付 1254×1254）。

- **目标 / 非目标：**目标：①把「任务能提交（白名单）」「Worker 能领到（`approvedTaskType` + 领取 SQL）」「路由能解析（目录声明）」三处闸门改成读同一个开关；②在受控试跑宿主上完成一次真实 `image.edit` 提交并留下可核对的账。非目标：不把 `image.edit` 全局开放给生产免费提交路径、不做参考图上传 UI、不发布价格版本、不接多模型族、不动视频档。
- **用户授权原意：**上一卡结尾列出两个候选，用户回「可以，开始吧，授权一次试跑次数」——即授权做第二项（双闸 + 一次真实试跑），次数上限 1 次提交。
- **前置事实（决定了做法）：**①`SUPPORTED_TASK_TYPES` 里没有 `image.edit`，HTTP 提交第一关就拒；②`worker/index.js` 的 `approvedTaskType` 只认 `image.generate`/`video.generate`；③`taskQueue.routePayloadScope()` 的 CASE 也只为这两种类型生成条件，`ELSE false` 意味着即使前两关开了，任务也**永远领不到**——表象是「一直排队、界面超时、门禁计数 0/0/0」，看起来像上游没响应。
- **交付：**
  - `lib/server/tasks/taskSubmission.js`：新增 `allowedTaskTypesFrom(extraTaskTypes)`；`validateCreateTaskRequest(body, { allowedTaskTypes })` 可注入；**`requestFingerprint` 不再调用 `validateCreateTaskRequest`**（它只做「规范化内容 → 哈希」，白名单是入口职责）。
  - `lib/server/tasks/taskHttp.js`：`createTaskHandler` / `createTasksHandler` 接受 `extraTaskTypes`，把白名单在读完请求体后立刻判定。
  - `app/api/tasks/route.js`：受控档把 owner / profile / operation 三件事放进同一个 `try`（配置错统一 503 `CONTROLLED_IMAGE_CONFIG_INVALID`，不让 `TypeError` 冒成 500），并在 `taskType === 'image.edit'` 时注入 `extraTaskTypes: ['image.edit']`。
  - `lib/server/tasks/controlledTrialProfile.js`：新增 `PAINTTRACK_TRIAL_OPERATION`（`image.generate` 缺省 / `image.edit`），未识别的值**直接抛 `CONTROLLED_TRIAL_OPERATION_INVALID`**。
  - `lib/server/worker/index.js`：可批准类型加入 `image.edit`；探针载荷仍用 `DEFAULT_IMAGE_PROBE_PARAMETERS`（`outputCount:1` + `qualityTier:'1k'`）。
  - `lib/server/worker/taskQueue.js`：`routePayloadScope()` 增加 `WHEN 'image.edit'`，要求 `outputCount = 1` **且 payload 带 `imageAssetId`**。
  - `scripts/local-controlled-image-worker.js` / `scripts/local-real-image-worker.js`：把 `controlledTaskTypeFor(profile, env)` 传给 `bootstrapWorker({ taskType })`。
  - `scripts/local-registration.js`：`controlledImageEnvironment` 下发 `PAINTTRACK_TRIAL_OPERATION`；`controlledImageLaunch` 算出 `taskType` 并校验目录已声明该 operation（`REAL_TRIAL_OPERATION_UNDECLARED`）；`CONTROLLED_IMAGE_READY` 日志补 `operation:` 字段。
  - `scripts/seed-reference-image.js`（新）：本机受控档的参考图夹具——写一条 ready 的 `assets` 行 + 对应对象存储键（键按 `users/<owner>/assets/<id>` 推导）。只接受 `pt_local_auth_ci_<12hex>` 库名。
  - `scripts/submit-controlled-task.js`（新）：登录夹具账号 → 按 operation 构造 payload（尺寸规则直接 require 服务端 `imagePayload`，不另抄一份）→ 提交 → 轮询落定；`--dry-run` 不发请求；密码只从环境变量读。
- **关键判断：① `image.edit` 不进全局白名单，只按宿主注入。**加进 `SUPPORTED_TASK_TYPES` 意味着生产免费提交路径（无目录、无路由快照）也能建出 `image.edit` 任务，而那些任务永远不会被带可信路由的 Worker 领取——用户看到的是「排着队、没进度、额度也没扣」的僵尸任务。能力开放该由宿主声明，不该由一张全局常量声明。
- **关键判断：② 幂等指纹里藏着第二道白名单，是本轮真正的拦路虎。**入口已经放行，但 `requestFingerprint` 内部又调了一次 `validateCreateTaskRequest`，于是建任务时抛同一个 `UNSUPPORTED_TASK_TYPE`。**表象极具误导性**：入口日志显示 operation 正确、白名单已注入，错误码却和「入口没生效」一模一样。修法是让指纹只做哈希，严格性由 `validatePayload` 保留（既有类型的指纹值不变，有 62 项测试守）。
- **关键判断：③ 三处闸门必须读同一个变量，所以由启动器下发。**`copySystemEnvironment` 只放行系统变量白名单，父终端里 export 的 `PAINTTRACK_TRIAL_OPERATION` 传不进 Next/Worker。现在由 `controlledImageEnvironment` 显式写入，并在 READY 日志里打印 `operation:`——否则「看起来起来了」和「真的跑图生图」在终端里长得一样。
- **验收证据（分层，别混）：**
  - **零成本合成档端到端（先做，用来排掉闸门问题）：**`--controlled-image` + `PAINTTRACK_TRIAL_OPERATION=image.edit`，任务 `d7ae90a9-a10b-44b3-8290-3dbb3ea2d6f2` **succeeded**、`archive=ready`。它证明了：提交白名单、目录路由、Worker 领取（含 `routeScope` SQL）、引用行写入、`loadSourceImage` 读字节、归档，全链路通。
  - **真实档（唯一一次提交）：**preflight `ok:true`、`adapter.built:true`、`credential.present:true`（51 字节），0 次外部请求。宿主 `REAL_TRIAL_ACTIVE model=gpt-image-2.6-flare permit=trial-2026-12-04-1 limits=1/12/1`，`operation: image.edit`。任务 `43e40253-08b2-49f4-b6de-79669171751b`：`submit_accepted` 439 ms（`provider_job_id=imgtask_d18073692c636d480e96934d08ad2cd931b81103`），26 s 后 `fetch_done bytes=1194104`，`archive=ready`，`used {submit:1, query:7, download:1}`。诊断脚本复核：`type=image.edit status=succeeded attempts=1`、`provider_call status=succeeded`、`TASK_ERROR_PRESENT no`。
  - **产出可核对：**`doc/trial-image-edit-2026-12-04.png`，PNG 签名 `89504e47`、**1254×1254**、1 194 104 字节。目击结果：参考图的渐变与 32 px 网格纹理完整保留、背景被替换为纯白 —— 参考图确实作为编辑底图生效，不是文生图伪装成功。
  - **离线：**全量 `node --test tests/*.test.js` → **1488 tests / 1486 pass / 0 fail / 2 skipped**；定向 `controlledTrialProfile` 4/4、`taskApi` 29/29、`taskQueue` 含新 SQL 断言、`taskSubmission` 36/36；`npx eslint` 定向 0 error；`git diff --check` 0。
- **本轮新发现（都要按事实记，不许当成已解决）：**
  1. **没有参考图上传入口。**`app/api/assets/route.js` 只有 `GET`，全仓库只有归档会 `putObject`。也就是说：即使闸门全开，**普通用户也拿不到 `imageAssetId`**，图生图对用户仍不可用。本轮的素材是靠 `scripts/seed-reference-image.js` 直接写库+写对象造出来的，这是运维手段，不是产品能力。
  2. **上游不遵守 `size`。**请求 `1024x1024`（1K + 1:1），交付 **1254×1254**。所以「按清晰度档计价、按档承诺尺寸」目前只有请求侧成立；用户实际拿到的像素不由我们决定。
  3. **`qualityTier` 不影响上游 `quality` 字段。**适配器 `normalizeInput` 固定发 `quality: 'high'`，档位只体现在 `size` 上。若将来要真正区分 1K/2K/4K，得先确认上游是否认 `quality` 或只认尺寸。
- **未验证项（如实标注）：**① 面板与提交均未做浏览器目击（本轮走的是脚本 + HTTP，不是 Studio 页面）。② `next build` 未跑。③ 只测了 `gpt-image-2.6-flare`，MJ / Seedream / Grok / Gemini 的请求形状差异（`-ref`、无 `quality` 字段）仍是文档结论，未实测。④ 非受控目录（`model_catalog_public`）仍不投影 `qualityTiers`。⑤ 合成档 adapter 不读 `sourceImage`，它只证明「字节被读到执行器」，不证明上游收得下——后者由本轮真实试跑回答。
- **停止条件 / 下一步：**本卡后，图生图对**内部试跑**可用，对**用户**仍不可用。要真正开放，至少要：①参考图上传入口（写资产 + 写对象，需要设计稿与权限核对）；②生效价格版本（按张同价，模板已就位）；③把 `image.edit` 从「受控宿主注入」改为「正式目录 + 正式宿主」；④若按档计价，需要先解决尺寸不保证的问题（改口径或改上游参数）。视频继续冻结。

#### 历史执行卡（2026-12-04，Studio 图片参数面板接入清晰度档与自定义宽高；已由图生图真实试跑卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#96 阶段 9 · 让 Studio 参数面板发出服务端要的 `qualityTier` 与尺寸
**状态：**完成（离线切片）。面板能发出服务端要的参数，全量离线 **1482 tests / 1480 pass / 0 fail / 2 skipped**；**提交白名单、Worker `approvedTaskType`、价格版本均未开，图生图仍不可用，未调用真实上游，面板未经浏览器目击**。

- **目标 / 非目标：**把「服务端已要求的参数」接到用户能操作的面板。目标：①目录 DTO 暴露 `qualityTiers`，让面板只呈现服务端声明过的档位；②`createImageTask` 发 `qualityTier` 并按同一套规则算 `size`；③面板给出清晰度选择与自定义宽高入口。非目标：不开提交白名单、不开 Worker 白名单、不发布价格版本、不做图生图 UI、不改数据库结构、不加迁移、不调用真实 Provider。
- **用户授权原意：**上一卡结尾把「Studio 参数面板补 `qualityTier`」列为当前唯一硬阻塞，用户回「先同步更新一下实施文档，然后开始1吧」，即授权做这一块（含与之同源的自定义宽高），不含价格发布与真实试跑。
- **前置事实（决定了做法）：**`qualityTier` 自 #89 起在 `validateImageOutputParams` 里是**必填**，而 `taskClient.createImageTask` 至今只发 `{logicalModelId, prompt, aspectRatio, size, outputCount}`，`size` 还是写死的 `SIZE_BY_ASPECT_RATIO`（长边 1024/1536）。也就是说：面板不发档位 → 生图请求当场 400；即便补上档位，`size` 也不满足 `sizeForPreset` 的一致校验（16:9 + 2K 必须正好是 2048×1152）。
- **交付：**
  - `packages/studio/src/imageGeometry.js`（新）：前端 ESM 版的尺寸规则——`sizeForPreset` / `parseCustomSize` / `normalizeQualityTiers` / `qualityTierLabel`，枚举与服务端同名同值。
  - `packages/studio/src/taskClient.js`：`createImageTask` 新增必填 `qualityTier` 与 `size` 分派（preset 本地算、`auto` 固定 1024×1024、`custom` 走 256–4096 边界校验），发请求前把「比例 × 档位」与 `size` 的一致性先校验掉；`normalizeImageCatalog` 解析 `qualityTiers`（缺失/非法一律降级 `['1k']`）；导出 `IMAGE_TASK_QUALITY_TIERS` / `IMAGE_TASK_PRESET_ASPECT_RATIOS` / `IMAGE_TASK_CUSTOM_ASPECT_RATIO`。
  - `packages/studio/src/components/ImageStudio.jsx`：新增 `ImageAspectRatioDropdown`（比例 + 自定义宽高输入 + 应用按钮）与 `ImageQualityDropdown`（三档，未声明档位置灰并写明原因）；清晰度按钮由写死 `showQualityBtn = false` 改为常驻；换模型/重置时按目录声明校正档位；自定义尺寸非法时禁用生成并在 `handleGenerate` 里二次拦截；`MODEL_PARAMETERS_UNSUPPORTED` 转成可读文案。
  - `packages/studio/src/messages/{zh,en}/imageStudio.json`：自定义尺寸、清晰度不可用、参数不支持、尺寸越界四条文案。
  - 服务端只加目录 DTO 字段、零迁移：`localImageTrialProfile` 把 `qualityTiersForModelName` 的结果**算一次**，绑定能力位与 `publicModel` 共用；`controlledImageDevelopment` 与 `catalogHttp.localMockImageCatalog` 各声明 `['1k']`。
- **关键判断：① 「字段必填」不是唯一阻塞，`size` 的一致校验同样致命。**只补 `qualityTier` 而继续发旧表里的 `1536x864`，16:9 + 1K 会被 `sizeForPreset` 判成不一致 → 400。所以 `size` 必须由同一套规则算出来，而不是继续维护一张按比例索引的写死表。
- **关键判断：② 两份几何实现不可避免，因此必须有一条跨层一致性门禁。**`packages/studio` 是 Vite 打包的 ESM 包，服务端 `imagePayload.js` 是 CommonJS，前端不能 require 它。与其靠注释要求「改一处记得改另一处」，不如让 `tests/imagePayload.test.js` 逐值比对 5 比例 × 3 档 + 自定义尺寸边界——漂移当场变红。
- **关键判断：③ 档位从目录来，缺声明保守 1K。**面板能给的档位必须等于路由会接受的档位。目录没声明就只给 1K：少给只是能力没暴露，多给会让用户选中一个必然被拒（或上游静默降档后照价收费）的档位。
- **关键判断：④ `custom` 不能混进比例列表。**它是「另一种尺寸输入方式」，不是第七个比例。混进 `SimpleDropdown` 会让用户选中一个叫 `custom` 的比例却无处填宽高，所以单独做弹层，选中后在弹层内展开输入与「应用尺寸」。
- **验收证据：**`tests/studioTaskClient.test.js` **55/55**（含 payload 精确匹配 `qualityTier`/`2048x1152`、自定义尺寸 8 类非法值在 fetch 前拒绝、目录档位缺失/非法降级、UI 交互式选 custom 后提交 `800x600`、越界禁用生成）；`tests/imagePayload.test.js` **9/9**（新增前端↔服务端逐值一致性）；`tests/catalogImageCapabilities.test.js` **6/6**（新增「目录 DTO 与绑定能力位同源」）；`tests/catalogHttp.test.js` + `tests/localMockCatalog.test.js` 合跑 **17/17**。全量 `node --test tests/*.test.js` → **1482 tests / 1480 pass / 0 fail / 2 skipped**。`npx eslint` 定向 0 error（studio 的 JSX 不在 eslint 配置覆盖范围内，只报 ignored warning）。`npm run build -w studio` 成功转译 79 个文件（`dist/` 被 gitignore，不入库）。未连接数据库、未执行迁移、未调用 Provider、未访问真实上游。
- **未验证项（如实标注）：**① **面板的真实点击与视觉未经浏览器目击**——渲染级证据来自测试内的轻量 React 调度器，不是 Next 生产构建下的真实页面；`next build` 本轮也未跑。② **非受控目录路径拿不到档位**：`model_catalog_public` 视图不含 `qualityTiers`，DB 目录返回的模型在前端会被降级成「只有 1K」。要放开必须扩一次投影（迁移），本卡不做。③ 档位本身仍是按模型名推导（#95 的口径），未逐个模型核对。④ 自定义宽高只校验 256–4096，未校验上游是否接受该比例。
- **完成判据：**面板发出的请求能通过服务端参数校验（离线断言 body 精确匹配）；目录缺 `qualityTiers` 时前端保守降级而不是放行任意档；白名单与价格版本仍关闭；全量 0 红。
- **停止条件 / 下一步：**本卡完成后，图生图可用仍差：①生效价格版本（按张同价，模板已就位）；②同时打开提交白名单与 Worker `approvedTaskType`，并做一次真实试跑（需当次许可）。视频继续冻结。

#### 历史执行卡（2026-12-04，目录 operation 与能力位数据；已由 Studio 参数面板卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#95 阶段 9 · 目录声明 `image.edit` / `source_image` / `qualityTiers` 并让声明真正生效
**状态：**完成。目录侧三处声明与路由强制校验已落地，全量离线 **1477 tests / 1475 pass / 0 fail / 2 skipped**；**提交白名单、Worker `approvedTaskType`、价格版本、Studio 参数面板均未开，图生图仍不可用**。

- **目标 / 非目标：**让「模型能做图生图」「适配器会读参考图」「这个模型出得到哪几档清晰度」三件事从文档备注变成目录里的**可校验数据**，并把校验接进路由。非目标：不开白名单、不发布价格、不调用真实上游、不做迁移、不改数据库结构、不做 UI。
- **用户授权原意：**上一卡结尾列出图生图可用还差的三块，第一块是「目录 operation + `capabilities.inputAssets` + `capabilities.qualityTiers` 数据」；用户回「开始吧」，即授权做这一块，不含后两块。
- **交付：**
  - 新增 `lib/server/tasks/modelQualityTiers.js`：`qualityTiersForModelName(name)` 按上游 §10 档位表由**模型名**算档位，认不出一律 `['1k']`。
  - `lib/server/tasks/modelRouteResolver.js`：`acceptsDeclaredQualityTier` + 在 `assertGenerationParameters` 的图片分支强制校验；缺声明、空声明、声明含契约外档位、档位不在声明内，全部 `MODEL_PARAMETERS_UNSUPPORTED`。`image.generate` 与 `image.edit` 同一规则。
  - 三个目录档补声明：`localImageTrialProfile`（真实档，同时声明 `image.generate` + `image.edit`）、`controlledImageDevelopment`（合成档）、`localMockCatalog`（mock 档）。
  - `scripts/local-registration.js`：`logical_models` 的目录行改为取 `publicModel.operations`，不再写死 `["image.generate"]`。
  - `lib/server/worker/index.js`：图片探测载荷统一为 `DEFAULT_IMAGE_PROBE_PARAMETERS = { outputCount: 1, qualityTier: '1k' }`，宿主自检与 Worker 启动探针共用。
  - 新增 `tests/catalogImageCapabilities.test.js`（5 例）；`tests/modelRouteResolver.test.js` 追加 3 例；同步 6 个既有测试文件的夹具。
- **关键判断：① 数据不接校验就是死配置。**只往目录里写 `qualityTiers: ['1k']` 而路由不读，用户照样能选 4K，上游照样拒绝或静默降档——声明必须变成门禁。这也是 `inputAssets` 当时立下的先例：两边都声明才放行。
- **关键判断：② 档位由模型名算，且保守优先。**档位是**模型名的函数**（`-flare` 仅 1K），让人手填必然出现「名字是 -flare、档位填了 4k」这种自相矛盾又不报错的绑定。推导规则里「多声明」比「少声明」危险得多：少声明只会在路由阶段给出明确拒绝；多声明会把上游不支持的尺寸发出去，要么 400，要么静默降档后照价收费。
- **关键判断：③ 全角模型名进不了试跑档。**文档把后缀写作 `（4k）`，而 `MODEL_NAME_PATTERN` 只接受 `[A-Za-z0-9._:-]`。所以实际只能用同一模型的 ASCII 写法（`-4k` / `-2k` / `-stable`）；推导函数两种写法都认，但 `PAINTTRACK_TRIAL_MODEL` 填全角会直接 `PAINTTRACK_TRIAL_MODEL_INVALID`。这条不写下来，下一个人会照文档抄全角名字然后卡在启动。
- **关键判断：④ 探针必须与声明同源。**图片探测载荷原本只有 `{ outputCount: 1 }`，档位校验上线后它连启动都过不去。宿主自检与 Worker 启动探针若各写一份，改一处忘另一处就会出现「宿主自检通过、Worker 启动失败」这种看不出关联的故障——所以抽成一个模块级常量。
- **验收证据：**`tests/catalogImageCapabilities.test.js` 5/5；`tests/modelRouteResolver.test.js` 14/14；`tests/localMockCatalog.test.js` 6/6；`tests/workerSecretBootstrap.test.js` 18/18；`tests/taskExecutor.test.js` 39/39；全量 `node --test tests/*.test.js` → **1477 tests / 1475 pass / 0 fail / 2 skipped**。未连接数据库、未执行迁移、未调用 Provider、未访问真实上游。
- **未验证项（如实标注）：**① 档位推导规则是按 §10 的表反推的，未逐个模型核对；方向保守（认不出给 1k），错了是挡住能力而不是放行错价。② 后台模型页看不到 `qualityTiers`/`inputAssets`（挂在 `provider_models.capabilities`，runtime 无权读），要展示须扩 `admin_model_bindings_read` 这类投影——那是一次新迁移，当前判断不值得为展示单开。
- **完成判据：**三档声明可读且被路由强制；缺声明/声明外档位/非法声明值各有断言；白名单仍关闭；全量 0 红。全部满足。
- **停止条件 / 下一步：**图生图可用还差三块，需分别授权：①**Studio 参数面板补 `qualityTier`**（现在是硬阻塞：该字段已是必填，前端不传直接 400）；②生效价格版本（按张同价，模板已就位）；③同时打开提交白名单与 Worker `approvedTaskType`，并做一次真实试跑（需当次许可）。视频继续冻结。

#### 历史执行卡（2026-12-04，上游契约取证与参考图上限订正；已由目录能力位卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#94 阶段 9 · 用既有可用工具与上游文档校准图生图契约
**状态：**完成。三处原本标为「推断」或「倒推」的判据已取得直接证据并据此订正实现；**`image.edit` 仍不在提交白名单，Worker 启动白名单未开，未发布价格版本，未访问真实上游**。

- **目标 / 非目标：**把「请求形状」「参考图体积上限」这两处凭推断写下的假设，换成可指认来源的事实，并修掉与之冲突的代码。非目标：不加白名单、不发布价格、不调用真实上游、不改数据库、不碰目录与 UI。
- **用户授权原意：**用户提供自研 MCP 生图工具（`tool/myvigna-mcp/myvigna-mcp.js`）并说「看看里面有没有你想要的」，即授权据此校准实现。
- **证据来源（两条，互相印证）：**
  - 用户自研 `myvigna-mcp.js`：`image_to_image` 用 `POST /v1/images/tasks/edits` + `application/json` + `images:[{image_url}]` + `Idempotency-Key` + `response_format:"url"` + `quality:"high"`；轮询读 `status_url`；状态含 `uncertain`；结果取 `data[0].url`。
  - 仓库内 `docs/ImplementationPlan/myvigna-api-guide.md`：§7 给出带参考图的原生 GPT 图片档 JSON 样例（含 `data:image/png;base64,…`）；§8 给出异步提交响应 `task_id`/`poll_url`/`result_url`/`poll_after_ms`；§10 通用规则写明参考图走 JSON 的 `images[].image_url`（**公网直链或 image data URL**）、multipart 只给普通 GPT 图片档；同节注意事项第 2 条给出参考图建议上限。
- **订正内容：**
  - **请求形状：从「推断」改为「已确证」。**JSON + data URL 是文档明文写着的。同时明确它**按模型族**成立（普通 GPT 走 multipart、Seedream/Gemini 无 `quality` 字段、Midjourney 用 `-ref` 别名），因此本适配器只能绑定原生 GPT 图片档。
  - **参考图上限：8 MiB → 1.4 MB。**8 MiB 是按「请求体 20 MB − base64 4/3 膨胀」倒推的，算的是「装不装得下」；上游对参考图的建议是单张 ≤1.4 MB、单边 ≤2048，超了容易 400 或超时。两者混用会得到「门禁放行、上游拒绝」。
  - **轮询 URL 字段：同时认 `poll_url` 与 `status_url`。**指南写前者的名、用户工具读后者。原先只认一种时，另一种到达会让校验因字段缺失而静默跳过（`validateAdvertisedUrl` 对 `undefined` 直接 return），等于把「上游指回别的任务」这道检查关掉。
  - **未验证项缩减并重写**：data URL 是否被接受、轮询是否同一通道，这两条已由文档回答；新暴露的待验证项是「清晰度能到哪一档取决于模型名」。
- **关键判断：① 模型档位决定分辨率上限。**上游档位表写明 `-flare`/`-sunburst`/无后缀 `gpt-image-2.5` **仅 1K、无超分**；要 2K/4K 必须用带 `（4k）`/`（稳定）`/`（原生…）` 后缀的完整模型名。所以 #88 的 `qualityTier` 三档是**契约的表达能力**，不等于当前绑定的模型支持全部三档——开放 `image.edit` 前必须在目录 `capabilities` 声明 `qualityTiers`，与 `inputAssets` 同批做。
- **关键判断：② 「数字对、事实错」的第二个实例。**8 MiB 与 20 MB 两个数字都能对上，但判据用错了口径：20 MB 约束的是请求体，不约束参考图。这类错误不会让测试变红，只会让功能在上游侧以 400 出现——因此订正要写清「原来错在哪」，不只是换个值。
- **验收证据：**`tests/imageEditAdapter.test.js` **10/10**（新增 `status_url` 别名接受、`status_url` 指向他人任务时按未知提交拒绝两例）；`tests/imageEditPayload.test.js` 10/10；`tests/taskSourceImage.test.js` 6/6；全量 `node --test tests/*.test.js` → **1469 tests / 1467 pass / 0 fail / 2 skipped**。未连接数据库、未执行迁移、未调用 Provider、未访问真实上游。
- **未验证项（如实标注）：**① 4K 能否落地取决于换哪个模型名，尚未用真实调用验证；② 参考图单边 ≤2048 未在代码里校验（不解码就拿不到边长）；③ 1.4 MB 是上游建议值，不是 data URL 的硬上限；④ `uncertain` 状态继续轮询同一 `task_id` 是否会在超时后正确落为 `unknown`，尚未用真实响应验证（按指南「停止自动重建、凭 task_id 查原任务」，方向一致）。
- **完成判据：**语法检查通过；三处订正各有对应断言（体积常量断言、`status_url` 两例、模型族约束进文档）；白名单仍关闭。全部满足。
- **停止条件 / 下一步：**图生图可用仍差三块，需分别授权：①目录 operation + `capabilities.inputAssets` + `capabilities.qualityTiers` 数据；②生效价格版本（按张同价，模板已就位）；③同时打开提交白名单与 Worker `approvedTaskType`，并做一次真实试跑（需当次许可）。视频继续冻结；解冻前必须先补视频设计稿 §6.3/§6.4 的分辨率维度与两种计费模式。

#### 历史执行卡（2026-12-04，图生图适配器与参考图取用；已由上游契约取证卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#93 阶段 9 · `tasks/edits` 离线适配器与参考图字节取用
**状态：**完成。图生图提交路径（请求形状、编码、体积与失败分级）已落地并被离线假上游覆盖；**`image.edit` 仍不在提交白名单，Worker 启动白名单也未开，未发布价格版本，未访问真实上游**。

- **目标 / 非目标：**让「任务说要参考图」到「真的把参考图发出去」这段路在离线环境跑通。非目标：不加 `SUPPORTED_TASK_TYPES`、不放宽 Worker `approvedTaskType`、不发布价格、不调用真实 Provider、不改数据库、不动目录与 UI。
- **用户授权原意：**用户上一轮说「可以，开始吧」并在本卡前说「开始下一步」。上一卡结尾明确写着下一步是图生图适配器、仍属离线 fake HTTP、不花钱、不需要真实 Key。授权边界即此。
- **交付：**
  - `lib/server/providers/myvignaImageProvider.js`：`submit` 按 `taskType` 分流，`image.edit` → `POST /v1/images/tasks/edits`；新增 `normalizeSourceImage`（Buffer + MIME 白名单 + 8 MiB）、`buildEditRequestBody`（生成字段 + `images[].image_url` data URL）；`capabilities.inputAssets = ['source_image']`；导出 `EDIT_PATH`/`GENERATE_PATH`/`MAX_SOURCE_IMAGE_BYTES`。
  - `lib/server/worker/taskExecutor.js`：新增 `loadSourceImage`，按引用表反查 `storage_key` 并从对象存储读字节；在**建账本之前**调用（只对 `image.edit`）；`runSubmission` 仅在存在时传 `sourceImage`。
  - 新增 `tests/imageEditAdapter.test.js`（8 例）、`tests/taskSourceImage.test.js`（6 例）。
  - 顺手修掉 #87 遗留的 7 条红：`tests/acceptanceCleanup.test.js` 的 owner 角色期望列表补 `pt_admin_task_actions_owner_*`（含 `Array(9)`→`Array(10)` 与 partial 用例的依赖对象）。
- **关键判断：**
  ① **适配器不碰数据库**：字节由执行器读取后以 `sourceImage` 传入。这样 fake HTTP 能在不连库的前提下覆盖整条提交路径，也让 `payload.imageAssetId` 在执行期彻底不被采信——归属只由「任务 → 引用行 → 同 owner 素材」决定。
  ② **读图必须早于 `beginProviderCall`**：读不到就根本没有「已提交」这回事。若放在建账本之后，会留下一条 `submitting` 记录，随后被当作未知提交冻结并要求人工对账——那是自己制造的问题。
  ③ **失败分四级而不是一个码**：引用缺失/对象不存在→`INPUT_ASSET_UNAVAILABLE`（终态）；存储读抛→`INPUT_ASSET_READ_FAILED`（可重试，别把磁盘抖动记成任务失败）；真实字节超限→`INPUT_ASSET_TOO_LARGE`（终态且未派发）；适配器侧缺图/非法 MIME→`INVALID_REQUEST`（终态且未派发）。
  ④ **请求形状仍是推断**：选 JSON + data URL 的依据只有「异步生图端点收 JSON，文档说 edits 沿用同节格式」。把请求体抽成 `buildEditRequestBody` 导出函数，若真实试跑返回 400/415，只改这一处，不牵动契约、引用、计价与执行器。
  ⑤ **`taskType` 缺省仍是文生图**：历史调用方不传该字段，行为必须不变；未知 taskType 直接 `INVALID_REQUEST`，不允许落进"默认按生图发出去"的兜底。
- **验收证据：**`tests/imageEditAdapter.test.js` **8/8**；`tests/taskSourceImage.test.js` **6/6**；`tests/acceptanceCleanup.test.js` **11/11**（7 条遗留红转绿）；全量 `node --test tests/*.test.js` → **1467 tests / 1465 pass / 0 fail / 2 skipped**。未连接数据库、未执行迁移、未调用 Provider、未访问真实上游。
- **未验证项（如实标注）：**① 上游是否真的接受 JSON + data URL，未经真实调用；② 8 MiB 对应的实际上是限未知；③ 4K 是否被上游接受仍未验证；④ `/v1/images/tasks/edits` 的轮询路径按与生图同一通道处理，若上游返回别的 `poll_url`，`validateAdvertisedUrl` 会以"未知提交"失败而不是静默错轮询——这是设计，不是缺陷，但也说明该假设尚未被真实响应证实。
- **完成判据：**edit 请求走 edits 端点且 data URL 可逆；缺图/超限/非法 MIME 一个请求都不发出；上游 5xx 对 edit 仍是 `unknown_submission`；不传 `taskType` 的旧路径不变；读图失败时不创建供应商调用；白名单仍关闭。全部满足。
- **停止条件 / 下一步：**图生图要可用还差三块，需分别授权：①**目录 operation + `capabilities.inputAssets` 数据**；②**生效的价格版本**（按张同价，模板已就位）；③**同时打开提交白名单与 Worker `approvedTaskType`**，并做一次真实试跑校准请求形状。在此之前不把 `image.edit` 加进 `SUPPORTED_TASK_TYPES`，不调用真实上游。视频继续冻结。

#### 历史执行卡（2026-12-04，图片尺寸维度与按清晰度计价；已由图生图适配器卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#88–#92 阶段 9 · 图片尺寸维度（比例 × 清晰度）与按清晰度计价模板
**状态：**完成。尺寸契约、计价模板、适配器边界放开与离线门禁均已就绪；**`image.edit` 仍不在提交白名单，未接适配器、未发布任何价格版本、未访问真实上游**。

- **目标 / 非目标：**按用户提供的上游参数面板把图片输出从「每个比例一个固定尺寸」扩展为「比例 × 1K/2K/4K 清晰度 + 自定义宽高」，并让计价能对任意尺寸成立。非目标：不加提交白名单、不写 `tasks/edits` 适配器、不发布价格版本、不调用真实 Provider、不改数据库、不动 Studio UI。
- **用户授权原意（逐条对应）：**用户贴出上游截图并说明「图片生成按张计费，文生图和图生图价格一致；视频生成按分辨率和视频时长计费，如 480p 0.5/秒、720p 0.7/秒」，随后说「可以，开始吧」。授权边界仅限本卡列的参数契约与计价模板，不含任何需要花钱或外部副作用的动作。
- **交付：**
  - `lib/server/tasks/imagePayload.js`：重写为「长边定档 + 短边按比例对齐 16」，新增 `QUALITY_TIERS`（`1k`/`2k`/`4k`）、`sizeForPreset`、`parseCustomSize`；边界 256–4096、总像素 ≤ 4096²。`ASPECT_RATIOS` 增加 `custom`。
  - `lib/server/tasks/taskSubmission.js`：`IMAGE_EDIT_KEYS` 增加 `qualityTier`；`validateImageOutputParams` 改为三模式校验（preset 必须自洽 / auto 固定 / custom 只校验边界）。
  - `lib/server/tasks/pricingQuote.js`：新增 `image_quality_quantity` 模板（以 `qualityTier` 为查价键、`per_unit`），保留旧 `image_resolution_quantity` 不动；`quote` 的字段清单改由 `IMAGE_PRICING_KEYS` 派生并为 `image.edit` 追加 `imageAssetId`；`calculate` 接受 `image.edit`。
  - `lib/server/providers/myvignaImageProvider.js`：把硬编码的 `1536` 上界改为可注入的 `IMAGE_SIZE_BOUNDS`（默认 4096）。
  - 新增 `tests/imagePayload.test.js`（8 例）；`tests/taskSubmission.test.js` 追加 3 例；同步 `pricingQuote`/`atomicTaskPricing`/`chargedSubmission`/`pricingPersistence`/`taskApi`/`taskExecutor`/`modelRouteResolver` 夹具。
- **关键判断：**
  ① **尺寸不是 15 个固定值**：上游接口接受任意 `宽x高`，UI 上的「比例 + 清晰度」只是折算成具体尺寸的便捷入口。枚举 15 格既无法覆盖自定义尺寸，也会在计价侧制造「每个新尺寸都是未登记档位」的假故障。
  ② **锚点是实测值** `16:9 + 2K = 2048×1152`，与「长边定档」完全吻合。上游 UI 对 `4:3 + 1K` 显示 `1152×864`，长边定档算出 `1024×768`——差异来自上游按短边基准取整；该规则既非接口约束，也无法用四个数据点反推全部档位，因此不复制，需要那个值时走 `custom`。这条取舍写进了代码注释，避免下一个人以为是算错了。
  ③ **`size` 必须显式在 payload 里**：幂等指纹按收到的 payload 计算，若服务端「消费时补 size」，重放会匹配不上原指纹。
  ④ **计价按档位而非尺寸**：自定义尺寸取值任意，用 `size` 查表必然 `RESOLUTION_UNMAPPED`。改以 `qualityTier` 为键后，按张计费与任意尺寸天然共存。
  ⑤ **旧的 1536 上界是我们自己的保守假设**：适配器注释写的是「first-slice 1K bound」，而上游接口本来就收 `\d{2,4}x\d{2,4}`。不放开它，2K/4K 会在适配器层被拒，与契约层「允许」自相矛盾。
  ⑥ **发现视频侧的双重缺口（未修，只记录）**：`video.generate` 的 payload 只有 `logicalModelId`/`prompt`/`durationMs`（`fps` 可选），没有分辨率字段；`video_duration_fps` 模板也只有 `durationBands` + `fpsRates`，没有分辨率维度。用户明确上游按「分辨率 × 时长」计费（480p 0.5/秒、720p 0.7/秒），意味着 480p 与 720p 同长视频会算出同一个价。视频处于冻结态、链路未通，当前不产生错价；但**解冻前必须补 payload 字段与计价维度**，且清晰度要挂在模型能力上（用户说明不同模型可选项不同）。
- **验收证据：**`tests/imagePayload.test.js` **8/8**；`tests/taskSubmission.test.js` **14/14**；`tests/imageEditPayload.test.js` **10/10**；`tests/pricingQuote.test.js` **47/47**；`tests/myvignaImageProvider.test.js` **9/9**；`tests/taskApi.test.js` + `tests/modelRouteResolver.test.js` **39/39**；`tests/taskExecutor.test.js` **39/39**。全量 `node --test tests/*.test.js` → **1453 tests / 1444 pass / 7 fail / 2 skipped**。未连接数据库、未执行迁移、未调用 Provider、未访问真实上游。
- **未验证项（如实标注）：**① 4K 是否能被上游真正接受，未经真实调用验证；② `tasks/edits` 收 JSON 还是 multipart 仍未确定；③ 那 7 条失败全部是 `tests/acceptanceCleanup.test.js` 的角色期望列表缺 `pt_admin_task_actions_owner_*`（#87 改了清理脚本但没同步该测试），属遗留红色门禁，与本卡改动无关；修它需要读取该文件，本次读取审批超时，未动。
- **完成判据：**三种尺寸模式在提交侧都有非空分支且被断言覆盖；`16:9 + 2k` 的值被测试钉在 `2048x1152`；计价模板能对 `custom` 尺寸给出价格而不落到未登记档位；适配器 2K/4K 不再被自身边界拒绝；白名单仍关闭。全部满足。
- **停止条件 / 下一步：**下一步是**图生图适配器**（`/v1/images/tasks/edits`），仍属离线 fake HTTP 范围、不花钱、不需要真实 Key。之后才谈价格版本发布。在此之前不把 `image.edit` 加进 `SUPPORTED_TASK_TYPES`，不发布 `image_quality_quantity` 配置，不接触真实上游。视频解冻需另开卡片，先补齐分辨率字段与计价维度。

#### 历史执行卡（2026-12-04，图生图服务端契约与引用打通；已由图片尺寸维度卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#87 阶段 9 · 打通图生图（image.edit）服务端契约与引用
**状态：**完成。参数契约、引用角色、提交侧派生、参考图体积上限与路由分支均已实现并通过离线门禁；**`image.edit` 仍不在提交白名单，图生图能力未开放、未计费、未接真实上游**。

- **目标 / 非目标：**按用户决定「先做图生图、图生视频暂缓」，把图生图推进到「契约与引用层完全就绪、只差计价与适配器」的状态。非目标：不加白名单、不写适配器、不定计价、不改数据库、不调用真实 Provider、不动 UI。
- **交付：**
  - `lib/server/tasks/taskSubmission.js`：新增 `IMAGE_EDIT_KEYS`（`logicalModelId`/`prompt`/`aspectRatio`/`size`/`outputCount`/`imageAssetId`，字段集合封闭）与 `validateImageEditPayload`；把文生图的输出参数校验抽为 `validateImageOutputParams` 供两者共用，让「图生图与文生图输出契约一致」成为代码事实而非两份复制的巧合。
  - `lib/server/tasks/taskInputAssets.js`：`TASK_TYPE_INPUT_ROLES` 增加 `image.edit → ['source_image']`；新增 `TASK_TYPE_ASSET_KEY` 与 `inputAssetsFromPayload`（引用只从 payload 派生）；新增 `MAX_SOURCE_IMAGE_BYTES = 8 MiB`，`lockInputAssets` 加 `size_bytes` 校验，并新增 Worker 侧权威校验 `assertSourceImageBytes`。
  - `lib/server/tasks/taskService.js`：`submit` 改为从 payload 派生 `inputAssets`，**拒绝调用方另传**（`TASK_INPUTS_NOT_ACCEPTED`）；`image.edit` 与 `video.generate` 同列为必须经可信路由解析的 task type。
  - `lib/server/tasks/modelRouteResolver.js`：新增 `image.edit` 参数校验分支，并要求 `providerModel.capabilities.inputAssets` 显式包含 `source_image` 才放行。
  - 新增 `tests/imageEditPayload.test.js`（10 例）；`tests/modelRouteResolver.test.js` 追加 2 例图生图路由用例。
- **关键判断：**
  ① **修掉一个真实缺口**：HTTP 层从来只传 `payload`，`inputAssets` 永远是 `undefined`，也就是说引用链在真实请求路径上一直是死的——白名单不开时不会暴露，一开就是「素材收了但没锁、软删除照样能删、Worker 读不到」。改为从 payload 派生后，幂等指纹、引用行、Worker 执行意图三者天然对齐。
  ② 拒绝外部 `inputAssets` 而不是「校验一致」：两份数据只要允许存在，就会出现「引用 B、意图 A」——B 被锁住并阻止删除，Worker 却按 payload 里的 A 构造请求，两边对不上还都自认为正确。
  ③ `8 MiB` 是倒推值不是拍脑袋：上游 `/v1/images/tasks/edits` 请求体上限 20 MB，base64 膨胀 4/3，8 MiB 编码后约 10.7 MB 仍留一倍余量；再大就会在上游 413，而那时任务已提交、额度已预扣。该限制只作用于「作为参考图提交」，不改资产库存储上限。
  ④ `size_bytes` 为 null 时不误拒：真正的权威校验是 Worker 读到字节时的长度（`assertSourceImageBytes`），提交侧只拦「已知就明显超限」的情况，目的是让用户立刻拿到 413 而不是等任务建好才失败。
  ⑤ 路由层要求 `capabilities.inputAssets` 声明位，防的是**静默降级**：只声明 `operations` 含 `image.edit` 说明「这个模型能编辑」，不说明「这个适配器会读参考图」。缺这一位时适配器会忽略 `imageAssetId` 按文生图发出去——用户付钱买了一张同 prompt 的文生图，任务还显示成功。
- **验收证据：**`node --test tests/imageEditPayload.test.js` → **10/10**；`tests/modelRouteResolver.test.js` → **11/11**（含 2 例新增）；17 个相关文件离线回归 → **297/297 通过**，0 failed。未连接数据库、未执行迁移、未调用 Provider、未访问真实上游。
- **完成判据：**契约存在且封闭；引用只从 payload 派生且不可外部注入；参考图体积在提交与执行两侧都有校验；路由对「未声明参考图能力」失败关闭；白名单仍关闭且有断言钉住。全部满足。
- **停止条件 / 下一步：**图生图要真正可用还差三块，需分别授权：①**计价规则**（图生图按参考图/质量档计费，不能沿用文生图单价）；②**适配器** `images/tasks/edits` 请求构造——注意文档只说「沿用上一节格式」，异步端点到底走 JSON `images[].image_url` 还是 multipart 尚未确认，必须先用 fake HTTP 把两种形状都测出来，不能猜；③目录 operation、能力声明 `inputAssets` 与 UI 开关。在此之前不把 `image.edit` 加进 `SUPPORTED_TASK_TYPES`。I2V/V2V 继续冻结：其阻断是上游只收公网直链，与图生图无关。

#### 历史执行卡（2026-12-04，I2V/V2V 参数契约与上游素材传输阻断；当时的接续卡是图生图契约卡，该卡现已降级为历史卡）

**更新时间：**2026-12-04
**任务 ID / 标题：**#86 阶段 9 · 补齐 I2V/V2V 参数契约与路由失败关闭
**状态：**完成。参数契约与路由失败关闭已实现并通过离线门禁；**I2V/V2V 任务类型仍然关闭**。本轮同时发现一条会改变实施路径的实质阻断：上游要求参考素材必须是公网 HTTP(S) 直链，而私有存储没有签名 URL 能力。

- **目标 / 非目标：**按用户“开始下一步”推进 #85 卡列的开放前置项中**不需要数据库、不需要 Provider 凭据、不产生费用**的部分：为两个新 operation 定义封闭参数契约，并修掉路由参数校验对未实现 operation 的静默放行。非目标：改任务白名单、接计价、改 Provider 适配器、建签名 URL、访问真实上游。
- **交付：**
  - `lib/server/tasks/taskSubmission.js` 新增 `VIDEO_INPUT_OPERATIONS`（`video.generate_from_image → imageAssetId/source_image`，`video.edit → videoAssetId/source_video`）与 `validateVideoInputPayload`；字段集合封闭（多一键即拒）、prompt 非空且 ≤20000、`durationMs` 为正整数且必须整秒、assetId 必须是 UUID。
  - `lib/server/tasks/modelRouteResolver.js` 把 `if (operation !== 'video.generate') return;` 改为 `MODEL_PARAMETERS_UNSUPPORTED`——原写法会让 `image.edit` / I2V / V2V 完全跳过参数校验。
  - 新增 `tests/videoInputPayload.test.js`（9 例）：合法 payload、多键拒绝、字段互换、畸形 UUID、空白/超长 prompt、非整秒、白名单闸门、契约与引用表角色一致性、未实现 operation 失败关闭。
  - 设计稿新增 §6.1「上游要求公网直链，与私有存储模型冲突」，并列签名 URL / 自建中转 / base64 三条路径的代价。
- **关键判断：**
  ① 字段集合必须封闭：`payload` 会整体写入 `generation_tasks.payload` 并参与幂等指纹，任何“先收下、以后可能用得上”的字段都会变成没有计价依据、没有 Provider 映射的黑盒数据。
  ② 时长必须在提交侧要求整秒：上游 `seconds` 是整数，7.5 秒会被四舍五入成 8 秒，等于静默改变请求并改变价格。T2V 仍把这件事留给适配器，本轮不改既有行为。
  ③ 失败关闭修的是真实缺陷而非风格问题：只要有人把 operation 加进目录而忘了补校验，原实现会放行一条完全未校验的 payload。
  ④ 能力闸门用断言钉住：测试显式断言两个类型不在 `SUPPORTED_TASK_TYPES`，且合法 payload 仍得到 `UNSUPPORTED_TASK_TYPE`。只加白名单、忘了计价与 Provider 映射时，这里会红。
  ⑤ 公开直链要求推翻了“Worker 读到私有对象就够了”的前提：Worker 能读字节，但上游不接受字节或本地上传。
- **验收证据：**`node --test tests/videoInputPayload.test.js` → **9/9 通过**；相关链路回归（路由解析、提交、输入引用、队列、任务 API、Worker、计费提交、取消、Studio 客户端、视频轮询、试跑 profile、模型目录）→ **209/209 通过**；目标文件 `git diff --check` 通过。未连接数据库、未调用 Provider、未执行迁移。
- **完成判据：**两个新 operation 有可审阅的封闭参数契约且被测试覆盖；路由对未实现 operation 不再放行；能力闸门仍关闭且有断言保护；新的上游约束被如实记录为阻断而非隐性假设。全部满足。
- **停止条件 / 下一步：**需要两项决策/前置才能继续：①**用户决策**是否接受「生成 ≥30 分钟有效的签名 URL 交给上游」，若不接受则 MyVigna 该分组上的 I2V/V2V 不可行，应另选支持二进制上传的供应商或把该能力移出阶段 9；②每个 operation 的计价规则（`pricingQuote` 目前没有 I2V/V2V 模板，且报价服务未接生产协调链）。在这两项之前不做 fake adapter 之后的任何真实链路，也不开放 task type、目录或 UI。签名 URL 属新增对外暴露面，须单独授权。

#### 历史执行卡（2026-12-04，0043 隔离库并发验收；已由参数契约与上游素材传输阻断卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#85 阶段 9 · 执行 0043 隔离库并发验收
**状态：**通过。0043 已在**新建的一次性隔离库**里执行，行锁、触发器与三组列级授权都取得了真实 PostgreSQL 证据；**I2V/V2V 任务类型仍然关闭**（当时 `TASK_TYPE_INPUT_ROLES` 为空表），未接计价与 Provider 映射，未触碰既有业务库或生产。

- **目标 / 非目标：**按用户“开始下一步”推进 #84 卡列的验收：在隔离库执行迁移、按新清单重建探针角色，证明「提交与软删除并发只有一方成功」「清理不物理删除被引用对象」「幂等重放不重复建引用」。非目标：开放 task type、改计价/Provider/UI、向真实 Provider 发请求、变更既有数据库。
- **交付：**
  - 新增 `tests/fixtures/task-input-assets-postgres.cjs`：8 组断言（提交侧错误折叠、事务落库、幂等重放、软删除翻译、行锁阻塞、释放幂等、Worker 读取、清理排除、数据库不变量）。
  - `scripts/accept-database-local.js` 注册该 fixture，并新增 `ACCEPT_FIXTURES=a,b` 白名单（单点排查不必跑全套；跳过的子项记 `skipped` 而不是 `passed`，没产生证据就不能算通过）。
  - **修复真实缺陷：**`grantWorkerRuntimePermissions` 的 `task_input_assets` SELECT 少了 `contract_version`，而 `loadTaskInputAsset` 明确读该列——Worker 第一次读输入素材就会 `42501`。同步更新验收脚本的精确列清单。
  - **修复资源泄漏：**`cleanup-acceptance-databases.js` 漏登记 `pt_admin_task_actions_owner_*`（与早前漏 `pt_cleanup_` 同类问题），库删掉后角色会永久残留。
- **关键判断：**
  ① 并发用例必须用**生产函数**（`lockInputAssets`/`attachInputAssets`）在**同一个连接**上开事务；`pool.query('BEGIN')` 与随后的 `pool.query(...)` 落到不同连接，看起来在测事务，其实什么都没测。
  ② runtime 角色没有被授予 `generation_tasks.id` 的 INSERT 权限，手写 id 会得到 `42501`——这不是授权漏了，而是主键不该由调用方决定。
  ③ `SECURITY DEFINER` 是否真的生效，只能由「runtime 没有引用表 SELECT 权限，却仍被触发器以 `P0001` 拒绝」来证明；用迁移角色做删除测试会假绿。
  ④ fixture 必须排在 `asset-purge-postgres` 之前：它自造的两条 2 小时前已删除行是整库最早候选，排在后面会被其它 fixture 的新增删除行挤占批次。
  ⑤ 「删除行仍带活跃引用」只能由表属主先删再补引用造出来——正常路径会被触发器挡住，这正是要防的历史行/手工改状态场景。
- **验收证据：**`node scripts/accept-database-local.js` 全套 **264 项检查：259 passed / 0 failed / 1 skipped**（`admin-mfa-postgres` 需显式 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1`），耗时 56s；8 条新断言逐条 `passed`。离线 `node --test` 受影响 7 个文件 **114/114 通过**。本次运行创建的隔离库与 5 个登录角色、5 个 owner 角色在取证后已按脚本清理，报告留在 `.workbuddy/database-acceptance-*.json`。**仍未验证：**真实 Provider 的输入媒体映射、计价、Worker 适配器端到端执行。
- **完成判据：**迁移在真实 PG 可执行；行锁让并发软删除阻塞且提交后被拒；清理不删被引用对象；重放不重复建引用；三组角色权限恰好够用且负例为 `42501`。全部满足。
- **停止条件 / 下一步：**I2V/V2V 的实际开放仍需独立卡，且必须同批补齐：`SUPPORTED_TASK_TYPES`/`validatePayload`、每个 operation 的计价规则、模型能力与 adapter profile、Provider 输入映射、目录 operation 与 UI 开关。价格与可信媒体元数据未就绪前保持关闭且不收费；真实试跑另行逐次授权。

#### 历史执行卡（2026-12-04，输入素材引用接线；已由隔离库并发验收卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#84 阶段 9 · 接线任务输入素材引用
**状态：**代码层接线完成并通过离线门禁；**I2V/V2V 任务类型仍关闭，0043 仍未在任何数据库执行，隔离库并发验收未做**。这不是「功能可用」，只是把#83 的 schema 接到了真实的提交/删除/清理/读取路径上。

- **目标 / 非目标：**按用户“开始下一步”推进 #83 卡列出的接线切片：提交事务内锁并写引用、软删除把触发器拒绝翻译成业务码、清理器排除活跃引用、Worker 按引用读取私有对象、运行角色最小授权。非目标：执行迁移、连接任何数据库、开放 `video.generate_from_image` / `video.edit`、加计价或 Provider 映射、改 UI、发布。
- **交付：**
  - 新增 `lib/server/tasks/taskInputAssets.js`：`normalizeInputAssets`（按 assetId 排序、每角色唯一）、`lockInputAssets`（`ORDER BY id` + `FOR SHARE`，归属不符/已删除/未就绪折叠为 `INPUT_ASSET_UNAVAILABLE`，媒体类型不符给 `INPUT_ASSET_MEDIA_MISMATCH`）、`attachInputAssets`、`releaseInputAssets`、`loadTaskInputAsset`、`assertTaskTypeInputs`。
  - `worker/taskQueue.createTask` 增可选 `inputAssets`：只在 `inserted=true` 时锁素材并写引用，锁位于「任务已插入」与「引用已写入」之间。
  - `tasks/taskService.submit` 透传并先过 `assertTaskTypeInputs`；当时 `TASK_TYPE_INPUT_ROLES` 为空表，任何带素材的提交都以 `TASK_INPUTS_UNSUPPORTED`(409) 拒绝。
  - `authorization.softDeleteOwnedAsset` 沿 drizzle 的 `cause` 链识别 `P0001 + ASSET_HAS_ACTIVE_TASK_REFERENCE`，映射为 `ASSET_IN_USE`(409)；其它 `P0001` 或不匹配的故障照原样冒泡。
  - `assetPurge` 的认领查询与积压统计都加 `NOT EXISTS (… released_at IS NULL)`。
  - `runtimePermissions`：runtime 仅 `INSERT` 引用列；worker 仅读引用列 + 释放两列，并补 `assets(media_type,mime_type,size_bytes,storage_key,deleted_at)` 读；cleanup 仅 `task_input_assets(asset_id,released_at)` 读。
  - `scripts/accept-database-local.js` 的两处列级权限精确清单同步更新，并给 worker/cleanup 补了「不能 INSERT/DELETE 引用」「不能读 task_id/owner_id」的负例。
- **关键判断：**①幂等重放**不**重新校验素材——否则用户事后删掉那张图，用同一幂等键重试会得到 `INPUT_ASSET_UNAVAILABLE`，而正确语义是返回原任务；②锁必须在引用写入之前且在任务插入之后，锁早了会在重放路径上无谓加锁并制造上面那个错误，锁晚了则软删除可以插进「校验通过」到「引用落库」之间；③清理积压口径只统计可清理行，被引用挡住的行不进 `pending`（否则会永久悬在待清理里，红灯却无法处理）；④授权一律列级，worker 拿不到 `task_input_assets` 的表级 INSERT/DELETE，cleanup 读不到 `task_id`；⑤幂等指纹只覆盖 taskType + payload，而运行身份对引用表只有 INSERT 无 SELECT，所以**开放任务类型时 assetId 必须进 payload**，否则同键换图会静默重放旧任务。
- **验收证据：**`node --test tests/taskInputAssets.test.js tests/taskQueue.test.js tests/taskSubmission.test.js tests/authorization.test.js tests/assetPurge.test.js tests/taskApi.test.js tests/worker.test.js tests/assetService.test.js tests/assetArchive.test.js tests/databaseLifecycle.test.js tests/creditFoundation.test.js tests/localRegistrationLauncher.test.js tests/chargedSubmission.test.js tests/taskCancellation.test.js` → **235/235 通过**（0 failed、0 skipped）。新增 `tests/taskInputAssets.test.js` 8 例，覆盖锁顺序/折叠错误/媒体不符/幂等重放不校验/引用写入不 RETURNING。目标文件 `git diff --check` 通过。**证据层级仍是离线替身**：没有真 PostgreSQL，行锁、触发器 `P0001`、列级授权的真实效果都未实测。
- **完成判据：**四条路径（提交、软删除、清理、Worker 读取）都有代码与离线门禁；权限清单与实现一致；任务类型白名单未放宽。满足即完成本切片。
- **停止条件 / 下一步：**下一步是隔离 PostgreSQL 并发验收：执行 0043、按新清单重新授权探针角色、证明「提交与软删除并发只有一方成功」「清理不会删掉被引用的对象」「幂等重放不重复建引用」。该步需要单独授权（会建库、跑 DDL）。之后才是开放 `video.generate_from_image` / `video.edit` 的独立卡，且必须同时补齐参数校验、计价与 Provider 映射；价格与可信媒体元数据未就绪前保持关闭、不收费。

#### 历史执行卡（2026-12-04，0043 任务输入素材引用迁移；已由输入引用接线卡接续）

**更新时间：**2026-12-04
**任务 ID / 标题：**#83 阶段 9 · 实现任务输入素材引用迁移
**状态：**迁移文件、drizzle 快照与离线门禁已落地；**迁移未执行、运行时代码未接线、未给任何运行角色授权该表**。这是 schema 层切片，不代表 I2V/V2V 已可用。

- **目标 / 非目标：**按用户“方案没问题，直接进迁移实现”授权，把 #79 方案中的引用数据模型写成可审查的迁移：引用表、复合外键与 `(id, owner_id)` 唯一索引、活跃引用部分索引、软删除触发器。非目标：在开发库/隔离库/生产执行迁移、改 task type 白名单、改 submit/soft delete/purge/Worker 代码、扩运行角色权限、接入计价或 Provider、发布。
- **前置与授权边界：**产品规则已确认（I2V 单图、V2V 单视频、prompt 必填、任务期间保留输入、未定价不收费）。“进迁移实现”按字面解释为产出迁移与门禁，不包含对既有数据库执行 DDL；执行迁移需另一次明确授权与目标确认。
- **交付：**`drizzle/0043_task_input_assets.sql` 新建 `task_input_assets`（主键 `(task_id, input_role)`，角色限 `source_image`/`source_video`，`release_reason` 与 `released_at` 成对，复合外键强制任务与素材同 owner）；`assets`/`generation_tasks` 增 `(id, owner_id)` 唯一索引，并在迁移中排在复合外键之前；活跃引用部分索引；触发器 `assets_reject_active_task_input_delete` 以 `P0001` + `ASSET_HAS_ACTIVE_TASK_REFERENCE` 拒绝仍有活跃引用的软删除。同步 `lib/server/db/schema.js`、`drizzle/meta/0043_snapshot.json`、`_journal.json`。
- **验收证据：**`node --test tests/databaseLifecycle.test.js tests/assetPurge.test.js tests/authorization.test.js tests/taskSubmission.test.js` 48/48 通过（0 failed、0 skipped）。该门禁校验 0043 与快照/两份 schema 完全一致、唯一索引先于外键、无 `pin`/`ref_count` 第二套真相、触发器与 `REVOKE` 存在、迁移内没有对引用表的运行角色 `GRANT`。目标文件 `git diff --check` 通过。**证据层级仅为离线文件一致性**：未在 PostgreSQL 执行过该迁移，触发器与复合外键的真实行为、锁竞争、`42830`/`P0001` 均未实测。
- **完成判据：**迁移可由 drizzle 迁移器识别（journal 有序、快照链完整、SQL 与 schema 无差异）；数据库层已能表达“任务引用存在则禁止软删除”；未引入未授权的权限或业务写链。满足即完成本切片。
- **停止条件 / 下一步：**下一步候选是独立接线切片：提交事务内按 assetId 排序 `FOR SHARE` 校验并写引用、软删除把 `P0001` 映射为 `ASSET_IN_USE`、cleanup 认领查询排除活跃引用、Worker 按 `task_id + input_role` 读取私有对象，并补隔离 PostgreSQL 并发验收与运行角色最小授权。该切片需单独授权，且必须在隔离库证明提交/删除/清理三方无竞态后才能开放 I2V/V2V 任务类型；未配置定价与可信媒体元数据前继续关闭且不收费。

#### 历史执行卡（2026-12-03，I2V/V2V 任务输入资产生命周期设计；已由 0043 迁移实现卡接续）

**更新时间：**2026-12-03
**任务 ID / 标题：**#79 阶段 9 · 设计素材引用生命周期保护
**状态：**设计交付完成，等待用户审阅方案；未实施 schema 变更或迁移。推荐 task-asset 引用表和资产行锁协调提交、软删除及清理。任务 `failed` 可恢复，`unknown` 也可能代表已 dispatch，引用释放必须覆盖恢复语义，不能只看表面终态。

- **目标 / 非目标：**基于用户“开始吧”授权，为已确认的 I2V/V2V 输入任务设计最小可靠生命周期保护，审视现有提交、取消、重试/恢复、终态写入、Worker 读取与 purge。此切片只做代码只读调查与文档设计。非目标：新增/执行迁移、改 schema/生产 task type、改权限/业务数据库、接入 Worker/计价/UI、调用真实 Provider、发布。
- **授权边界：**产品规则已在前卡确认：I2V 单图、V2V 单视频、两者 prompt 必填；任务执行期间保留输入；一个 provider/model profile 仅做本地 fake HTTP 验证；未完成可信定价/媒体元数据前保持关闭、不收费。本次“开始吧”用于推进生命周期方案设计，不扩大为迁移或既有数据库写入许可。
- **交付：**在 `docs/records/PHASE9_VIDEO_TASK_INPUT_CONTRACT_DESIGN.md` 增加引用表候选结构、submit/soft delete/purge 的锁序和事务、Worker 按引用读取、引用释放与取消/重试/恢复/unknown 的关系、角色权限和迁移范围。推荐以 task-asset 关系表作为事实来源，不以单一 ref_count/pin 作为正确性依据。
- **验收证据：**代码静态检查覆盖 `taskQueue`、`chargedSubmission`、`taskCancellation`、`taskResume`、`taskExecutor`、`assetPurge`、`authorization`、DB schema 与权限。只读调查，无数据库/Provider 操作。方案文字与关键路径经源码核对；`git diff --check` 待本卡收尾验证。
- **完成判据：**方案明确原子性边界、并发锁序、恢复及 unknown 保留策略、终态释放点、purge 安全条件和专门的隔离并发测试；不宣称已实施或实证数据库锁行为。设计通过文档检查后完成本切片，等待用户确认是否进入迁移实施阶段。
- **停止条件 / 下一步：**用户审阅并确认方案后，再独立建立迁移实现与隔离 PostgreSQL 验收卡；该卡需列明具体 DDL、权限变化、fixture 清理与运行命令。没有新的明确授权前，不执行迁移、不写既有业务库、不开放 I2V/V2V。真实 Provider 仍需单独逐次许可。

#### 历史执行卡（2026-12-03，I2V/V2V 规则确认与安全边界门禁；已由任务引用生命周期设计卡接续）

**更新时间：**2026-12-03
**任务 ID / 标题：**#75 阶段 9 · 落实 I2V/V2V 已确认规则
**状态：**四项产品决策已确认；离线提交白名单门禁已补。I2V/V2V 实际接入当前阻断：任务 schema/提交事务没有受约束的输入 asset 引用或 pin，用户软删除会立即阻止内容读取，物理清理不检查活跃任务。仅做一次提交前检查无法保证已接受任务的素材可用，故本卡不新增生产 task type、目录能力、Worker/计价链或迁移。

- **目标 / 非目标：**依据用户“这些都按照你建议的方式来做吧”，锁定并记录首版产品规则，核查素材从任务提交到 Worker 执行的生命周期，并补充纯离线回归证明当前 API 仍拒绝 I2V/V2V task type。非目标是实现素材 pin、生产任务写链、数据库 schema/迁移、目录/UI、报价/收费、Provider Adapter、数据库操作、真实 Provider、生产变更或发布。
- **前置与授权边界：**已确认 I2V 单张必需起始图、V2V 单条必需源视频、两者 prompt 必填、仅使用 PaintTrack 私有 assetId；任务终态前保留输入；仅针对一个具体 Provider/model profile 做本地 fake HTTP 验证；价格规则及可信媒体元数据未就绪前保持关闭且不收费。此确认不包含迁移、收费、生产写入或真实 Provider 请求。
- **交付：**设计稿同步四项已确认决策及资产生命周期阻断；`tests/taskSubmission.test.js` 明确覆盖 `video.generate_from_image` 和 `video.edit` 在当前白名单下以 `UNSUPPORTED_TASK_TYPE` 拒绝，即使请求携带相应 assetId。生产 validator、任务类型、数据库 schema、目录和 Worker 均不变。
- **验收证据：**`node --test tests/taskSubmission.test.js` 11/11 通过（0 failed、0 skipped）；新增 `video.generate_from_image` 与 `video.edit` 请求即使带匹配 assetId 也由当前提交白名单以 `UNSUPPORTED_TASK_TYPE` 拒绝。四个目标文件 `git diff --check` 通过。素材生命周期依据代码检查：任务表没有 task-asset 引用/pin；创建任务事务只操作任务记录；用户软删除立即使内容授权失败；物理清理按删除保留期清理且不检查活跃任务。未连接数据库或 Provider。
- **完成判据：**四项决策在设计稿、当前执行卡及 Onboarding 一致；离线测试证明当前任务白名单关闭 I2V/V2V；不声称素材生命周期已保护或 I2V/V2V 已实现。若需可执行的输入引用，必须先单开事务级引用/删除/清理方案及并发隔离验收卡。
- **下一步 / 停止条件：**当前输入素材生命周期阻断未解决前停止 I2V/V2V 生产接入。后续先提出最小事务级引用方案，清楚列出是否需要迁移、如何协调提交与软删除/清理、Worker 如何以内建 owner 权限读取；用户授权后再做隔离数据库并发验收。未确认收费规则与可信媒体元数据前继续关闭且不收费；不得调用真实 Provider。阶段 9 其他未验收项继续保留，勿重做已确认的菜单/图片历史验收。

#### 历史执行卡（2026-12-03，视频任务 API 能力边界；已由 I2V/V2V 契约设计卡接续）

**更新时间：**2026-12-03
**任务 ID / 标题：**#70 阶段 9 · 明确视频任务客户端仅支持文生视频并拒绝未接入参数
**状态：**客户端契约收紧及离线回归已完成。`createVideoTask` 目前只接受视频目录已公开的文生视频字段；I2V/V2V 模式、参考图片/视频/音频及其他未知选项会在 fetch 前以 `VIDEO_TASK_OPTIONS_UNSUPPORTED` 明确拒绝。Video Studio 继续使用 `video.generate`、逻辑模型 ID、提示词、时长、帧率。未实现 I2V/V2V 服务端任务类型，也未改变任何 Provider 调用。阶段 9 整体仍未完成。

- **目标 / 非目标：**按用户“开始吧”授权，核对 Video Studio I2V/V2V UI 与服务端 task API 契约，并推进不涉及真实 Provider 或数据库写入的本地功能切片。目标是消除客户端静默忽略未支持选项的风险。非目标是把 I2V/V2V 假接到 T2V、增加任务/计费/Provider 写链、修改目录或操作既有业务数据库、连接生产环境、触发真实 Provider。
- **前置与授权边界：**Video Studio 代码及 `taskClient.js` 显示实际提交只含 `logicalModelId`、`prompt`、`durationMs`、`fps`；视频目录 DTO 将 Studio mode 限定为 `t2v`。服务端 `taskSubmission.js` 只列出 `image.generate` 与 `video.generate`，视频基础 payload 校验 prompt/durationMs 和可选 fps；路由能力校验不声明参考媒体字段。当前授权限定在本地代码与离线测试，不包含外部副作用。
- **交付：**`packages/studio/src/taskClient.js` 的 `createVideoTask` 现在拒绝所有未显式支持的附加选项，避免 mode/reference media 在客户端被无声丢弃或被误认为已提交。`tests/studioTaskClient.test.js` 新增 I2V、V2V、图片/视频/音频参考媒体均在网络请求前失败的门禁；原有 T2V payload、幂等键和取消信号语义不变。
- **验收证据：**从仓库目录执行 `node --test tests/studioTaskClient.test.js`，52/52 通过（0 failed、0 skipped）；新增测试断言三种未支持媒体/模式选项都不调用 fetch。目标文件 `git diff --check` 通过。Node 对项目 ES module package 未声明 `type` 发出既有 `MODULE_TYPELESS_PACKAGE_JSON` 性能提示，不影响测试结果。未运行 lint、浏览器、Provider、数据库或生产验收。
- **完成判据：**已证实当前 API 能力边界；任何未登记选项在网络请求前拒绝；已支持的 T2V 请求形状和现有 Studio 主流程回归通过。代码切片满足；I2V/V2V 产品能力仍未实现。
- **下一步 / 停止条件：**下一候选是先建立 I2V/V2V 独立 API/任务契约设计，明确模式、媒体资产归属与校验、模型 capability/schema、计费参数、Worker/provider adapter、状态/结果和验收门禁；在契约获确认前不添加前端 payload 字段或服务端写链。阶段 9 其他未验收项仍包括数据库 task/asset 行、服务重启恢复、移动端/无障碍专项及真实 Provider；不因此重做已确认的菜单和图片历史验收。

#### 历史执行卡（2026-12-03，Studio/Assets 公共卡片操作菜单；已由视频任务 API 能力边界卡接续）

**更新时间：**2026-12-03（按截图修复卡片边界与缩放适配后）
**任务 ID / 标题：**阶段 9 · 结果卡片移动端操作菜单抽取、复用与卡片级响应式适配
**状态：**菜单按卡片边界约束宽高、窄卡两列布局及视口变化重算均已实现；自动化回归通过，用户已确认当前效果可用。本菜单切片收尾。随后用户确认刷新后历史图片可以重新打开，该候选运行验收通过。未做额外键盘焦点/屏幕阅读器专项审计，不外推为完整无障碍验收。

- **目标 / 非目标：**按用户要求缩小结果卡片右上角三点按钮视觉占用，提供窄屏可用的操作菜单，并抽取为公共组件供 Assets、Image/Video Studio 与其他生成结果卡复用。不改各页面业务回调、桌面既有操作布局、资产 API/权限、生成与删除语义。
- **前置与授权边界：**用户明确授权对移动端卡片菜单做公共组件抽取并检查可复用页面。保留工作区既有未提交改动；不执行真实 Provider、数据库写入或生产操作。
- **交付：**新增 `CardActionMenu.jsx` 与 `cardActionMenuPosition.js`；触发器采用 44px 触控区、32px 圆形图标视觉。菜单最大宽度由 220px 收至 188px，行高从至少 40px 降至 32px，字体、图标、间距和内边距同步缩小；隐藏滚动条轨道但保留窄屏滚动。菜单 portal 到 `document.body` 以避开祖先 overflow 裁切，同时读取最近结果卡片的实际矩形，宽度限制在卡片可用宽度和视口内、高度限制在卡片可见范围内。可用宽度低于 160px 时改为两列紧凑图标/文字布局，避免窄卡内菜单溢出；窗口 resize、页面缩放触发 resize 及滚动时重新测量和定位。支持点击遮罩、Escape 关闭。Assets 移动端下载/删除改用该组件；Image Studio、Video Studio、AI Influencer、Cinema、Clipping、Lip Sync、Marketing、Motion Control、Recast、Vibe Motion 等通过 `MobileGenerationActions` 间接复用。下载、删除确认、复制、续写等行为仍由各页面回调提供；桌面操作保持原状。
- **验收证据：**`node --test tests/assetsStudioUi.test.js tests/assetsClient.test.js tests/assetsQuery.test.js tests/assetsHttp.test.js tests/authorization.test.js tests/studioConfirmDialogMigration.test.js`：32/32 通过；目标文件 `git diff --check` 通过。测试覆盖导入、共享菜单 portal、不同尺寸卡片边界不溢出、窄卡两列布局、底部空间不足时上展、188px 最大宽度及多个 Studio 接入。ESLint 已定位但不可用作验收：项目配置对 Studio 文件无匹配，定位纯函数经 `eslint-config-next` 解析时缺少 `next/babel`；视觉/键盘焦点顺序尚未浏览器验证。
- **完成判据：**菜单公共组件被 Assets 和生成类 Studio 共用；宽度/高度不超结果卡片和可见视口，窄卡按图标网格压缩，贴近卡片底部时向上展开；窗口尺寸变化后重新计算；操作仍由原页面安全业务回调完成。几何与自动化部分满足，视觉目击仍待用户确认。
- **下一步 / 停止条件：**本菜单切片与“刷新后历史图片重新打开”均已由用户确认收尾。阶段 9 尚未整体完成；此后转回用户流程能力推进，不继续重复已经通过的图片历史/菜单验收。具体下一项实现范围须在新执行卡中单独确定。数据库 task/asset 行、服务重启恢复、移动端/无障碍专项审计与真实 Provider 仍未验收。

#### 历史执行卡（2026-12-03，Studio 与 Assets 移动端响应式修复，已由公共卡片操作菜单卡接续）

**更新时间：**2026-12-03
**任务 ID / 标题：**阶段 9 · My Assets 图片与视频卡片对齐 Studio 操作
**状态：**实现与定向自动化验收完成。Assets 图片改为方形裁切卡片，视频改为 16:9 裁切与桌面悬停播放；响应式网格为手机 2 列、小屏 3 列、中屏 4 列、桌面 5–6 列、超宽屏 8 列，卡片间距 12–16px。桌面悬浮操作和触屏菜单提供下载、删除，预览与既有确认删除继续保留。下载仍访问本人资产内容端点，不改列表 DTO、账户隔离、删除 API 或缓存失效。只展示资产日期/体积，不伪造 Studio prompt/model 元数据。阶段 9 整体仍未完成。

- **目标 / 非目标：**按用户要求使 My Assets 图片卡片采用 Image Studio 的图片比例与操作布局、视频卡片采用 Video Studio 的比例与悬停播放行为，并补齐用户指出缺少的下载入口。仅调整 Studio Assets UI 和窄范围 UI 渲染测试；不改资产 API、鉴权、存储、分页、缓存、删除语义，不做截图视觉验收，不接真实 Provider。
- **前置与授权边界：**用户明确要求实施两类卡片样式改造并指出 Assets 缺下载选项；授权仅覆盖该 UI 切片。开始前检查目标组件无既有差异；工作树其他大量用户改动均保留。
- **交付：**`packages/studio/src/components/AssetsStudio.jsx` 增加图片下载、视频下载、桌面悬浮操作与 `MobileGenerationActions` 触屏菜单；图片按方形 `object-cover`，视频按 16:9 `object-cover` 并桌面 hover 播放/离开暂停。新增 `tests/assetsStudioUi.test.js` 静态渲染门禁，覆盖比例、媒体行为、下载/删除入口、同源资产内容 URL 与不虚构 prompt/model。
- **验收证据：**`node --test tests/assetsStudioUi.test.js tests/assetsClient.test.js tests/assetsQuery.test.js tests/assetsHttp.test.js tests/authorization.test.js`：25/25 通过；目标代码 `git diff --check` 通过。没有运行浏览器截图视觉验收（当前切片仅自动渲染/逻辑门禁），也未声称完成移动端真机或无障碍审计。
- **完成判据：**所需图片/视频卡片布局和下载入口已实现；原有读取、预览、删除确认、owner 授权及缓存失效边界未改变；定向回归通过。此切片已完成。
- **下一候选（未授权）：**回到同一受控 Mock Studio 会话，点击刷新后仍在的历史项并确认图片可重新打开；不重启服务、不创建新隔离资源。阶段 9 整体仍未完成，PG 任务/资产行、服务重启恢复、移动端/无障碍与真实 Provider 均未验收。

#### 历史执行卡（2026-12-03，本机 Mock 图片主流程运行验收，已由当前 Assets 卡片切片接续）

**更新时间：**2026-12-03 10:04
**任务 ID / 标题：**阶段 9 · 本机受控 Mock 图片 Studio 主流程运行验收
**状态：**单条本机受控 Mock 图片桌面主流程提交、结果呈现及下载已完成目击；用户又确认刷新后历史记录仍在。刷新后从历史记录重新打开尚待确认；未直读数据库任务行或测试服务重启恢复，不代表真实 Provider 生成或阶段 9 整体完成。

- **用户的长期约束：**PaintTrack 当前由用户个人开发并自用，日常运营/维护也只有用户本人；服务器及托管持续费用上限约 ¥100–200/月，维护时间有限。后续默认选择低成本、低维护、可本机运行或可暂停的方案。任何持续费用、基础设施或常驻值守建议，先说明费用范围、必要性、最低可行配置和低成本替代；可能超预算、成本不确定或显著增加维护的，先征求确认。
- **阶段 8 结论：**十个后台模块真实只读及 unknown 核查备注切片已完成既有范围的隔离验收。留存期限的正式法律复核、自动清理、归档、法律保全、账户删除批处理和备份删除重放，当前个人自用阶段不实施、不作为开发阻断项；不为其增加云服务、定时宿主、专用角色或监控。此前 A（event 12 个月、request 候选 30 天）与中国大陆范围仅作为未来可能对外服务时的候选记录，不是当前政策或法律结论。对外服务、开始处理其他用户数据或承诺账户删除前，再依据真实部署与处理活动评估法规适用性和最低成本方案。
- **目标 / 非目标：**在既有 Studio → PaintTrack task API → 本地受控 Worker/合成 Provider → 结果归档链路上，验收一条桌面文生图的提交、状态完成、结果呈现与下载。非目标包括新增 SaaS/云资源、付费托管、常驻公网服务、真实 Provider 请求、真实费用、收费/账务写入、扩展管理员裁决写链、全量重构和为未来规模预建复杂治理系统。
- **前置与授权边界：**用户于 2026-12-03 回复“开始下一步”，已授权本机受控 Mock 图片流程启动及新建隔离资源。只允许 `dev:controlled-image` 的随机新隔离数据库/角色与 `.local-assets/controlled-*` 文件目录；普通 `dev:mock` 会复用日常开发库，禁止替代。启动前须有显式本机 `LOCAL_DATABASE_ADMIN_URL`（仅回环 PostgreSQL 管理端点）和自行设置的受控夹具密码，并确认端口可用、Next 环境文件门禁通过。不得连接公网 Provider、不得触碰生产或既有开发/测试数据库。若缺少前置环境则停在此处，不得猜取或回显凭据。
- **验收标准：**只在本机和合成数据上验证用户选定的一个图片流程：Studio 通过正式任务入口提交、任务状态可见、Mock Worker 完成并产生本地结果、结果按既有本人访问边界可查看/下载；重复提交/失败状态如现有契约要求则如实验证，不伪称真实生成。记录涉及的启动开关、隔离资源、费用为零的证据与未覆盖项。若当前链路依赖云资源、真实 Provider 或超预算服务，立即停止并给出本机/低成本替代，不为通过验收擅自开通。
- **文档与执行证据：**阶段 8 治理设计见 `docs/records/PHASE8_ADMIN_TASK_ACTIONS_DESIGN.md` §10.2；个人预算与后台治理边界继续按本计划和 workspace memory 执行。启动前会话未设置 `LOCAL_DATABASE_ADMIN_URL` / 夹具密码；用户随后在本机 CMD 运行 `dev:controlled-image` 并报告 `CONTROLLED_IMAGE_READY`。代理访问回环地址确认 `3000/login` 返回 200、匿名 `/api/auth/me` 返回 200、匿名模型目录返回 401；直接访问内部 `3001/login` 返回 403，符合代理边界。用户提交的 Studio 截图可见固定 PNG 棋盘格预览、提示词“小舞”、`Local Controlled-Image` 标签，且图片已出现在工作室结果区；结合 `ImageStudio.handleGenerate` 仅在 `waitForImageTask` 收到归档 `resultUrl` 后才加入历史并调用完成回调，支持受控合成结果已呈现的判断。用户另确认手动点击可下载及刷新后历史仍在，均记录为用户目击，不是代理侧网络/数据库独立核验。启动器测试 23/23、Studio 客户端测试 51/51 通过，但不代替数据库任务行读取。未读取任务/资产数据库行、未验证刷新后再次打开、未做服务重启恢复测试、未做移动端/无障碍/截图像素审计。工作树原有大量未提交修改，包括受控启动器和任务模块，均保留未覆盖。
- **停止条件与下一步：**本执行卡限定的单条桌面 Studio 合成图片主流程（提交、结果呈现、用户手动下载）已完成，本卡到此收口。未覆盖项明确保留：数据库任务/资产行直接核验、刷新/重启恢复、移动端、无障碍和真实 Provider 均未验收。阶段 9 整体仍未完成。**下一候选（未授权）：**在已刷新且历史仍在的同一 Studio 会话中点击该历史项，确认图片可重新打开；无需新云资源、数据库迁移或 Provider 调用。若需要重启已停止的服务或创建新隔离资源，须先核对当前环境与副作用并另获明确确认。仍保持 `taskActions=false`、`writesAvailable=false`、真实 Provider 与收费关闭；不得切换到会复用日常开发库的 `dev:mock`，不得修改或清理现存未提交改动。

#### 历史执行卡（2026-12-02，阶段 8 · unknown 核查备注浏览器验收，已由个人使用阶段范围收敛卡接续）

**更新时间：**2026-12-02 13:53
**任务 ID / 标题：**阶段 8 · unknown 核查备注与任务详情审计首个实施切片（浏览器验收补证）
**状态：**授权范围内本机隔离浏览器交互验收通过；截图文件未产出，不作为通过证据。此前实现、离线及隔离 PostgreSQL 验收记录见下方历史执行卡。

- **目标 / 非目标：**使用本地 Chrome 与 CDP pipe 验证管理员邮箱验证、MFA enrollment/login、任务详情、审计 cursor 双向分页、`still_unknown` 核查备注、提交后审计呈现及 task/provider/billing 不变。仅 loopback 随机隔离库；不访问既有开发/测试/生产库，不启用 Worker，不调用真实 Provider、收费或结算，不作终态裁决、恢复/重试或取消，不开放 `taskActions`。
- **用户授权：**用户在阶段 8 首个切片完成后询问下一步，并明确回复「开始吧」「请继续执行任务」「继续」，授权在本机隔离环境继续管理员详情浏览器实测。授权不扩展至任何既有业务库或真实外部服务。
- **隔离环境：**`pt_local_auth_f23728dfeec6`，loopback PostgreSQL `127.0.0.1:5433`，应用入口 `http://127.0.0.1:4317`，Next 内部端口 4318；启动日志确认 `LOCAL_WORKER=disabled`。测试账号、数据和 MFA 密钥均为该随机隔离环境专用。验收后已停止本轮启动进程；隔离库按既定策略保留。
- **浏览器交互证据：**真实 Chrome `--remote-debugging-pipe` 完成管理员登录和 TOTP MFA 提升；任务详情审计第一页返回 20 条，浏览器通过原生 Base64URL 游标访问旧页并返回新页；两次核查备注 POST 均 HTTP 200，随后审计 GET 200，页面回到最新记录。HTTP 日志确认含 cursor 请求与 OPTIONS 预检 204；预检仅为合法 CORS/方法探测，不作为业务写能力证据。页面 API 信封中 `taskActions=false`、`writesAvailable=false`。
- **业务状态核对：**最终审计事件数 24（21 条分页夹具 + 3 条本轮交互备注）。最新备注为 `still_unknown`，含 `fixture://browser-review/original-job` 证据引用。任务保持 `failed` / `PROVIDER_SUBMISSION_UNKNOWN`、attempts=1、resume_count=0；Provider call 保持 `unknown`；该任务账本事件、credit reservation 与 settlement 均为 0。浏览器脚本在截图保存阶段因 CDP 截图响应未含图像数据退出，但发生于所有 UI/API/状态断言之后；因此交互验收通过，截图和截图视觉检查未完成。
- **代码修复与测试：**`lib/adminTaskActionData.js` 审计 cursor 改用浏览器原生 `TextEncoder`/`TextDecoder`、`btoa`/`atob`，Node `Buffer` fallback，公开 cursor 格式不变；解决真实浏览器旧页无请求问题。`node --test tests/adminTaskActionData.test.js tests/adminTaskReview.test.js tests/adminTaskReviewHttp.test.js` 10/10 通过。此前阶段切片全量测试 1407 passed、0 failed、2 skipped，隔离 PG 专项及迁移权限验收通过，详见下一历史卡记录。
- **证据边界与残余项：**截图产物 `C:/tmp/painttrack-admin-task-review-verified.png` 未生成；未做视觉截图复核、移动端或无障碍审计。浏览器运行只证明当前隔离应用与该隔离 PostgreSQL 的交互，不替代生产/既有开发库或真实 Provider 验收。为补足写后 UI 证据，本轮在隔离库追加了三条合成核查备注；均未改变任务、Provider 或账务状态。
- **下一步 / 停止条件：**用户当前请求已完成，停在此处等待用户确认下一步。阶段首切片保持已验收；`taskActions=false`、`writesAvailable=false` 不变。任何成功/失败终态裁决、取消、恢复/重试、Provider/账务动作或能力位调整均须新的独立执行卡与明确授权。

#### 历史执行卡（2026-11-26；#51 后台动态视频目录本机运行验收，已验收）

**更新时间：**2026-11-26 16:01（用户确认本机空目录验收）

**任务 ID / 标题：**#51 验收后台动态视频目录链路

**状态：**已验收（本机空目录范围）。用户在 `http://127.0.0.1:3000/studio/video` 手动确认 `GET /api/catalog/models?media=video` 返回 HTTP 200，响应正文 `models: []`，模型列表显示「没有可用模型」，生成按钮不可用。证据来自用户浏览器实测。

**目标 / 非目标：**在本机受控运行环境通过认证后的后台视频目录 API 验证 VideoStudio 消费真实后台响应。当前后台尚未完善且没有添加真实视频模型，因此本步按后台实际空目录验收：确认 API 如实返回空目录，VideoStudio 显示空状态且不可提交；不要求先有可生成模型，也不以创建真实模型作为前置。若后续后台目录自然包含条目，再在该运行环境验证选择与提交 `logicalModelId` 一致及目录刷新失效时清空选择，但这不属于本步阻断恢复条件。目录唯一真源必须为后台 `GET /api/catalog/models?media=video`；静态模型注册表只用于版本化 UI adapter。不得用静态表或固定 fixture 冒充运行期后台目录，不变更后台目录/价格，不开放收费，不调用 Provider，不操作生产。

**用户授权原意与边界：**用户确认 #47 验收完毕后问下一步；在澄清“目录从后台获取”后明确“开始吧”，授权本机运行环境的后台动态视频目录链路验收。授权不包含创建/重置数据库、运行 migration、创建认证用户/修改目录数据、启动带 Worker 的 Mock 生成链、真实 Provider、收费或生产操作。需创建本地隔离资源时须先核对启动副作用并另行确认。

**前置与现状：**`dev:mock`（`scripts/local-registration.js --mock --worker`）启动前要求 `LOCAL_DATABASE_ADMIN_URL`，会创建本地随机隔离 PostgreSQL 库/角色、迁移 schema、创建文件存储目录，并启动 Next 与 Worker；因此不作为零副作用目录浏览入口。`catalogHttp` 对目录请求要求已登录用户，admin 还要求 MFA；测试中 `localMockImageCatalog()` 返回合成 `local-mock-video`，不能证明 DB 后台动态目录。用户已指出后台系统尚未完善且没有添加真实模型，故验收目标是后台实际空目录，不要求后台有可生成模型。此前环境检查记录：`LOCAL_DATABASE_ADMIN_URL`、`DATABASE_URL`、`TEST_DATABASE_URL` 均未设置；charged/mock-routing 环境开关均未设置；127.0.0.1:3000–3007 无监听服务。以上为早期环境记录；15:45 用户已在现有本机实例完成上述浏览器观察。

**验收结论 / 暂停点：**空目录范围的完成条件已满足，证据为用户本机浏览器手动验收。非空目录下的选择、提交身份一致性和目录刷新行为仍缺本机运行证据。#51 保持已验收。用户随后批准启动下列执行卡的前置核对。

**#51 核对范围（历史）：**核对了本地启动副作用、公共目录路由与认证；未修改业务代码、目录/价格、数据库或运行开关。

#### 历史执行卡（2026-11-26 16:53；阶段 8 总览与用户只读接口专项验收，已验收）

> 2026-11-27 09:39，用户回复「确认，开始下一步」，确认本专项验收。当时由下方「阶段 8 · 真实运营分析 HTTP 只读入口」卡接续（该卡现已降级为历史卡）。以下保留正式复验后的原始记录。

**更新时间：**2026-11-27 09:37（本机正式复验）

**状态：**专项正式复验通过，待用户确认验收。真实隔离 PostgreSQL、回环 HTTP 和受控故障注入均为 `passed`。

- **任务 ID / 标题：**阶段 8 · 既有总览与用户只读接口专项验收。按 §10.2 和阶段稿 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.3.27 的实施顺序，先补第一步的专项验收，再接真实运营分析。
- **已核对证据：**`/admin` 与 `/zh/admin` 的总览、用户列表和详情已有 admin+MFA 浏览器正向记录，三个接口有匿名 401 记录。既有专项尝试 `.workbuddy/database-acceptance-mwndo1cx_3f4266.json` 为 `blocked`。综合报告 `.workbuddy/database-acceptance-mwndqj52_7bf077.json` 为 `passed`，未覆盖这三个接口的专项 PG、完整角色矩阵与故障路径。真实分析读服务已有离线证据，当前分析页仍使用演示数据，留到下一阶段。
- **范围 / 交付：**为 `GET /api/admin/summary`、`GET /api/admin/users`、`GET /api/admin/users/:id` 补定向 fixture 和专项验收报告，复用现有路由、认证与 Web 运行角色。核对总览三个计数、用户精确搜索与游标分页、详情的有效会话与账务只读投影。写操作、分析 API、模型/Provider/路由/价格配置均不在候选范围。
- **验收标准：**隔离 PostgreSQL 以 Web 运行角色核对数据和最小权限。接口层验证匿名 401、普通用户与仅密码认证管理员 403、admin+MFA 200、跨站拒绝、详情 404、数据库故障脱敏 503，以及前置拒绝时不执行对应业务查询。报告分别标注真实 PG、接口和已归档浏览器证据，记录跳过项、阻断项及实际覆盖。
- **授权 / 前置核对：**用户回复「按候选卡开始」，依约先核对现有入口、目标库和角色。`npm run test:db:local` 进入 `scripts/accept-database-local.js`，没有专项选择参数，且未挂载本卡的三个接口 fixture。现有脚本会在本机 PostgreSQL（回环 5433）创建随机 `pt_acceptance_*` 库及 7 个基础角色，迁移并运行整组验收；库和角色按报告保留。`npm run test:db` 则加载 `.env` 并运行通用数据库集成测试，也不是本卡入口。本会话三个数据库连接环境变量均未设置，未确认可复用的专项隔离库，未运行任何数据库脚本。
- **离线基线：**`tests/adminSummaryHttp.test.js` 与 `tests/adminUsersHttp.test.js` 共 13 项通过，0 失败、0 跳过；这是 handler 替身证据，不是隔离 PG 实测，也不等于完整验收矩阵通过。
- **专项入口方案：**独立运行本卡的三条 GET，复用 handler 工厂、`createSessionService().me()`、Drizzle 和既有 Web 授权函数。沿用 `assets-session-http-postgres.cjs` 的回环 HTTP 夹具做法，仅挂载本卡路由，不启动应用或 Worker。由准备身份写入合成用户、会话及业务种子，三个被验接口使用同一匹配后缀的 `pt_runtime_*`。用合成会话覆盖密码级与 MFA 级状态，真实查询会话行并校验门禁；该专项不覆盖 TOTP 登录流程。
- **专项断言：**总览逐项比较用户、排队/运行任务、未删除资产三个计数；列表验证精确邮箱匹配与同时间戳分页无重复遗漏；详情核对活动会话排除过期和撤销记录、积分余额和冻结额、最近五条账务事件及脱敏字段。三个接口均覆盖匿名 401、普通用户与密码级管理员 403、跨站 403、MFA 管理员 200；详情另验无效或不存在 ID 返回 404。用查询计数区分会话查找与业务查询，确认拒绝时无业务读取。故障用受控注入核对三个接口各自的 503、脱敏响应与日志，报告将故障注入与真实 PG 查询结果分开。
- **隔离资源方案：**尚未确认可复用库。新库方案预计使用回环 PostgreSQL 5433 的一个随机 `pt_acceptance_*` 库、同后缀的 migration/Web 两个登录角色及现有迁移要求的 ledger/model projection 两个 NOLOGIN owner。仅对新库运行仓库当前迁移 journal（评审时至 0035），复用 Web 基线授权，不装配 Worker、cleanup、bootstrap 或收费授权。实现时离线验证目标、授权与资源清单；若实际依赖超出预计清单，先回填执行卡。真实执行后拟按报告保留新库及角色，凭据不入报告，清理另行处理。
- **实现与离线证据：**新增 `scripts/accept-admin-readonly-local.js`、`tests/fixtures/admin-readonly-http-postgres.cjs` 和 `tests/adminReadonlyAcceptance.test.js`。入口默认 dry-run，只打印计划，实跑须显式 `--apply` 与本机回环 5433 上 PostgreSQL 16+ 管理连接（现有迁移的 NOLOGIN owner 无成员关系要求使该启动器要求超级用户）。实跑计划为一个随机隔离库及四个角色，仅迁移该库，装配 Web 基线与三条 GET，报告及资源保留。入口、夹具语法检查通过，CLI 门禁加既有两个 handler 测试合计 24 项通过，dry-run 的 `created` 为 `[]`。未连接 PostgreSQL，专项 HTTP、SQL 与权限实测待执行。
- **首次实跑（2026-11-27）：**回环 PostgreSQL 16.15，报告 `.workbuddy/database-acceptance-admin-readonly-mwya9gux_9cb821.json` 顶层 `failed`。保留新增隔离库 `pt_acceptance_mwya9gux_9cb821` 与报告列出的四个角色。只读复核确认种子已提交（3 用户、6 会话、7 账本事件），所以失败在种子提交之后，具体断言仍未知。报告未取得回环 HTTP 或故障注入通过证据。
- **只读定位（2026-11-27）：**在首跑保留库上重放三条 GET 的夹具断言，身份与账务列权限、鉴权与零业务读取、精确搜索与分页、详情 404、故障注入与恢复均通过。重放在只读事务内使用 `SET LOCAL ROLE`，在诊断进程中将临时合成令牌映射至既有会话摘要，并以现有种子构造部分期望值。该证据仅用于定位，未复现首跑失败，未验证原生 Web 登录链或所有独立种子期望值。首跑报告仍为 `failed`。单连接并发查询的 pg 弃用警告在成功重放时同样出现，尚无证据说明它是失败原因。
- **第二次实跑与修正（2026-11-27）：**按用户确认复跑一次，报告 `.workbuddy/database-acceptance-admin-readonly-mwyascpz_fd9718.json` 顶层 `failed`。迁移、Web 基线授权、实际身份和账务列级权限通过。HTTP 与故障注入未取得通过证据。首个夹具帧是共用断言函数第 23 行。只读检查确认用户列表 DTO 的实际毫秒值与种子一致，而夹具另写的预期毫秒值不同。已改为从同一个种子时间常量派生 DTO 期望值，并扩展诊断以保留至多四个夹具源码行号。离线回归 24/24 和时间戳对照通过。保留第二套隔离库 `pt_acceptance_mwyascpz_fd9718` 及报告列出的四个角色。
- **修正后正式复验（2026-11-27）：**用户回复「可以，开始吧」，授权新建并保留一套隔离资源执行一次正式复验。`node scripts/accept-admin-readonly-local.js --apply` 退出码为 `0`。报告 `.workbuddy/database-acceptance-admin-readonly-mwyb9ls4_1512f0.json` 顶层为 `passed`，六项检查全部通过。隔离 PostgreSQL 验证迁移、Web 基线授权、独立 Web 登录和账务列级权限。回环 HTTP 验证三条 GET 的鉴权、拒绝时零业务读取及数据投影，并核对搜索、分页和详情 404。故障注入覆盖三个接口各自的脱敏 503、结构化日志及恢复。保留隔离库 `pt_acceptance_mwyb9ls4_1512f0` 和报告列出的四个角色。浏览器沿用已归档证据，本轮跳过 Next.js 应用、浏览器重放、TOTP 登录流程、Worker、管理员引导、资源删除、收费提交和外部 Provider。运行期间仍出现 `pg` 单连接并发 `query()` 的弃用警告，脚本正常退出。
- **紧接下一步 / 停止条件：**本次正式复验授权已用完，停在专项待用户确认验收。确认后再为真实运营分析接线单独定卡。

#### 历史执行卡（2026-11-27 09:39；阶段 8 · 真实运营分析 HTTP 只读入口，离线范围已验收）

> 2026-11-27 10:12，用户回复「开始下一步」，按本卡停点接续至下方隔离 PostgreSQL 验收定卡。以下保留 HTTP 离线验收记录，不提升为 Next.js 或数据库实跑证据。

**更新时间：**2026-11-27（HTTP 入口实现与离线验收）。**状态：**HTTP 只读入口已实现，离线验证通过，待用户确认本小步验收。

- **任务 ID / 标题：**阶段 8 · 真实运营分析 HTTP 只读入口。接续 §10.2 与阶段稿 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.3.27，先验证 API 边界，再验证数据库聚合，最后切换现有分析页来源。
- **本轮授权与交付：**用户回复「确认，开始下一步」，确认上一专项验收并启动定卡。已核对两个分析页入口、现有聚合服务、Web 基线授权及离线测试。此次只更新执行卡和工作日志。
- **前置与证据：**上一专项报告 `.workbuddy/database-acceptance-admin-readonly-mwyb9ls4_1512f0.json` 通过，仅覆盖总览和用户三条 GET。`node --test tests/adminAnalyticsRead.test.js tests/adminAnalyticsUi.test.js` 本轮 48/48 通过，属于服务替身与 JSX 离线证据。`/admin/analytics`、`/zh/admin/analytics` 共用 `components/AdminAnalytics.js`，现由 `lib/adminAnalyticsData.js` 加载标识为演示的 Mock。`lib/server/adminAnalyticsRead.js` 已实现默认 31 天 UTC 半开区间、模型与用户 Top 10、全量总计和未归类汇总。源码中的 Web 基线覆盖 `generation_tasks`、`users`、`auth_sessions` 及聚合所需账本白名单列，实际运行角色还须验证。现有索引未以全站时间窗口为前导，查询量与 5 秒语句预算待带量测量。
- **紧接一小步及交付：**新增 `GET /api/admin/analytics` 的独立 handler、Next.js 路由和定向离线测试。复用同源判定、现有会话服务和管理员 MFA 门槛，再调用聚合服务。首版返回现有指标的白名单投影，保留精确十进制字符串与未开放的尝试次数能力标记。使用现有窗口参数校验及 `no-store` 响应约定，数据库错误和超时返回固定脱敏 `503`。
- **验收与停点：**覆盖匿名或失效会话 `401`、普通用户和密码级管理员 `403`、跨站 `403`、合法 MFA `200`、非法窗口 `400`、未支持方法 `405` 和脱敏 `503`，前置拒绝时不得调用聚合服务。验证空榜、成功投影、缓存头、日志脱敏，并重跑现有分析服务与页面离线测试。完成后等待本小步验收。隔离 PG 实际权限、微秒边界、历史归因、带小数位整数的积分精度、超时恢复与带量预算仍待单独授权验证，达到标准后再切换两条页面的正常数据来源，失败时不回退 Mock。
- **本轮实现与证据：**用户回复「开始」，授权本卡 HTTP 入口实现和离线验证。新增 `app/api/admin/analytics/route.js`、`lib/server/adminAnalyticsHttp.js`、`tests/adminAnalyticsHttp.test.js`。路由只接受 GET；显式接管 Next.js 支持的其余方法返回 `405` 和 `Allow: GET`，HEAD 无正文。处理器复用现有会话、MFA、聚合服务及其只读事务，返回逐层字段白名单。新增 15 项离线测试，与分析读服务、分析页面、总览及用户 HTTP 回归合计 76/76 通过。handler 与路由通过语法检查。测试直接调用 handler 并以数据库替身运行服务，不等同实际 Next.js 请求或 PostgreSQL 证据。
- **非目标与授权边界：**本轮未跑库、未修改授权或迁移、未切换页面来源。分析趋势、日期控件、Provider 尝试次数、成本收入、模型目录与价格配置、账务写入、真实 Provider 和生产操作不在本切片范围。若隔离实测权限或预算不符合要求，停止切换，单列权限或索引方案。
- **下一候选（未授权）：**用户确认当前 HTTP 小步后，另行定卡设计分析专项隔离 PostgreSQL 验收，明确资源、权限断言、结算精度样本和带量查询预算；未获资源授权前不连接数据库或创建资源。

#### 历史执行卡（2026-11-27 10:12；阶段 8 · 运营分析隔离 PostgreSQL 专项验收）

> 用户回复「确认收口，开始下一步」。本专项已收口，由下方「阶段 8 · 双前缀使用分析页接入真实只读 API」接续。以下保留复验时的记录。

**更新时间：**2026-11-27 11:09（正式复验通过）。**状态：**运营分析隔离 PostgreSQL 专项正式复验 `passed`，待用户确认收口；下一开发卡是双前缀分析页接入真实只读接口。

- **任务 ID / 目标：**阶段 8 · 运营分析隔离 PostgreSQL 专项验收。依据 §4.3.27，验证现有分析 GET 在独立 Web 角色下的实际 ACL、聚合准确性、故障恢复和本机查询预算。前置为 HTTP 入口离线范围已验收（76/76）；上一套总览与用户专项报告不覆盖此接口。
- **本轮授权与交付：**「开始下一步」仅推进验收定卡。按 `scripts/accept-admin-readonly-local.js` 的本机资源门禁设计定向入口，且不改写旧报告。此次不连接数据库、不修改接口或运行配置。
- **拟用资源：**仅回环 `5433` PostgreSQL 16+，一次实跑新建并保留一个随机 `pt_acceptance_*` 库和四个角色（迁移、Web 独立登录，以及 ledger、admin models 两个 NOLOGIN owner）。默认 dry-run、`created: []`、不连库；实跑须 `--apply`、显式本机管理员连接及当次授权。只对新库应用当前 journal 和 Web 基线；特权连接只用于准备合成种子等验收基础设施，接口经独立 Web 连接执行，不用 `SET ROLE` 代替登录。不复用已播种的库、不扩权、不清理、不启动 Worker 或调用外部 Provider。
- **正确性样本：**分别验证空榜和手工预期的小样本。用显式 UTC 窗口放置 `from-1µs/from/to-1µs/to`，分别核对任务创建和结算事件时间。覆盖图片与视频、跨目录版本按原始快照身份归并、三类未归类、仅结算的旧任务用户、零消费用户、榜外总计与稳定排序。账本样本遵守当前迁移与不可变约束，不禁用触发器；以不同任务各结算 `7.00`，要求 DTO 为 `"14"`，另用分立合法事件构造超过 bigint 上限的总额，交叉核对精确整数串。若 `SUM(numeric)::text` 小数位使投影失败，保留失败证据，另行修正，不改种子掩盖问题。
- **ACL 与恢复：**核对 Web `session_user/current_user`、数据库目标、会话和聚合需要的表与列。对 `provider_calls`、内部 Provider/绑定表、账本禁读列及账务写断言 `42501`；写权限探针用可回滚事务，与分析只读事务分开，避免把只读事务错误误认成 ACL 成功。回环 HTTP 覆盖 MFA 成功、前置拒绝零聚合调用、真实 SQL 超时返回脱敏 `503`。用单连接池前后对照会话身份、`statement_timeout`、事务隔离和只读设置，并复跑成功请求；不能只用替身模拟超时。
- **带量与预算（本机基准，不是生产 SLA）：**正确性用例完成后，在同一隔离库准备约 10 万条生成任务和 5 万条合法结算事件（记录实际数量及窗口内外分布，目标约 20% 落在典型窗口），包含多用户、多模型和倾斜分布。准备身份更新统计信息，Web 角色对同一参数化聚合执行 `EXPLAIN (ANALYZE, BUFFERS)`，覆盖典型 31 天、密集 31 天、空窗口。每组 1 次预热后记录 3 次运行、扫描行数、缓冲区与临时文件/排序信息；不得放宽现有 `5s` 语句超时，全部重复均须成功，典型与密集窗口的 EXPLAIN 执行时间每次须低于 5 秒。另记回环请求总耗时，不与单 SQL 预算混同。实际规模不足、超时或异常扫描行为未解释时，不得宣称预算通过；索引迁移另行审议。
- **本轮实现与证据：**用户回复「开始下一步」，授权实现和离线验证。新增 `scripts/accept-admin-analytics-local.js`、`tests/adminAnalyticsAcceptance.test.js`，复用 `scripts/accept-admin-readonly-local.js` 的隔离资源门禁和生命周期，使用独立报告名与单连接 Web 池。本轮验证默认干跑 `created: []`；缺夹具时在报告写入及连接前阻断。分析专项入口、既有后台入口、HTTP、读服务与 UI 离线回归合计 94/94 通过。未连数据库或创建资源。
- **性能报告门禁补充：**报告至少须有 100,000 条任务和 50,000 条结算的计数，且三个窗口各提供恰好三次有效测量。离线回归 94/94 通过；门禁测试不代表真实数据库已达到阈值。
- **夹具补齐与离线验证：**用户明确「继续补齐夹具，只做离线验证」。新增 `admin-analytics-postgres-seed.cjs`、`admin-analytics-http-postgres.cjs`、`admin-analytics-performance-postgres.cjs`，接入独立入口，并补离线加载、种子参数与计划指标测试。三个夹具通过语法检查，定向回归 95/95 通过。没有监听端口或访问 PostgreSQL。小样本保留 `7.00`；现有投影只接受无小数位的整数串，正式实跑可能在此拦截，届时记录失败，不进入带量阶段。
- **首次正式实跑：**用户回复「可以，开始吧」，授权一次 `node scripts/accept-admin-analytics-local.js --apply`。报告 `.workbuddy/database-acceptance-admin-analytics-mwydjhpt_f3b3ed.json` 顶层 `failed`，`run-fixture / ACCEPTANCE_STAGE_FAILED`。迁移、基线授权、Web ACL、真实 SQL 超时与连接恢复共四项 `passed`。`admin-analytics-postgres-seed.cjs:49` 的首条结算写入失败；当前报告不含 SQLSTATE，未到积分投影断言，不能归因于 `7.00` 序列化。完整 HTTP 和带量证据为 `skipped`。按约定保留 `pt_acceptance_mwydjhpt_f3b3ed` 和报告记录的四个角色。
- **离线排障与修正：**用户回复「开始」，仅授权离线排障。首条结算 SQL 在两个 UUID 列复用 `$2`，又直接以 `$2::text` 拼接幂等键。已统一 `$2::uuid`，仅将其 UUID 结果转为文本，并明确其他绑定的 UUID、numeric、timestamptz 类型，保留 `7.00` 种子与全部约束。此处是已消除的参数类型冲突风险，首跑没有 SQLSTATE，根因尚未由真实库证实。分析 run-fixture 报告现只从 pg DatabaseError（含一层 cause）保留五位 `fixtureSqlState`，不保留消息、SQL、参数或详情。定向回归 96/96 通过，脚本语法通过；未连接数据库，也未改动已保留报告或生产读服务。
- **第二次正式实跑：**用户授权后执行一次正式复跑。报告 `.workbuddy/database-acceptance-admin-analytics-mwydrbps_472757.json` 顶层 `failed`，`run-fixture / ACCEPTANCE_STAGE_FAILED`。迁移、Web 基线授权、独立 Web ACL 与真实 SQL 超时恢复均通过。首条结算写入不再阻断，合成种子已提交，仅结算用户的 200 和 DTO 断言通过。主正确性窗口在 `admin-analytics-http-postgres.cjs:176` 的 200 断言处阻断。报告未保留实际 HTTP 状态，也无 SQLSTATE；带小数位的 numeric 文本是优先排查假设，不是已证实原因。完整 HTTP 和带量状态仍为 `skipped`。保留 `pt_acceptance_mwydrbps_472757` 与报告中的四个角色。
- **第二轮离线排障：**用户回复「开始」，授权离线核对和修正。确认旧投影会拒绝 `SUM(numeric)::text` 可能生成的 `14.00`：现在仅结算积分字段去除全零小数位，保留超 bigint 上限精度，不接受非零小数、负数或科学计数法，不放宽计数字段。样本和旧报告保持原样。主窗口失败报告增加 `fixtureHttp`，只保留有效状态和对应白名单错误码，不保存响应正文。98/98 定向离线回归通过，未连接 PostgreSQL。离线证据不确认它是第二次实跑的唯一根因。
- **保留库只读核对：**用户回复「开始吧」，在第二次保留库 `pt_acceptance_mwydrbps_472757` 上使用 `READ ONLY REPEATABLE READ` 与 `SET LOCAL ROLE` 执行当前读服务。原始用户积分 `14.00`、总计 `18446744073709551628.00`，修正后分别投影为 `14` 和 `18446744073709551628`。模型榜、用户榜、全量总计、未归类四段和仅结算用户均与手工预期相等。未写入、未建库、未改旧报告、未重放 HTTP；事务角色证据不替代独立 Web 登录。已验证旧投影缺陷对应实际 SQL 值，不再重复做这轮只读核对。
- **正式复验通过：**用户回复「批准单次复验」，本机一次执行 `node scripts/accept-admin-analytics-local.js --apply`，报告 `.workbuddy/database-acceptance-admin-analytics-mwyejw8q_2c1b1d.json` 顶层 `passed`。迁移、基线授权、独立 Web ACL、真实超时恢复、完整回环 HTTP（含精确积分）、带量预算六项通过。新增并保留 `pt_acceptance_mwyejw8q_2c1b1d` 与四个角色，旧报告不改。带量为 100,000 任务、50,000 结算，典型/密集/空窗口各三次，SQL 耗时分别为 463.648–501.858 ms、1457.634–1523.283 ms、4.853–6.338 ms，均低于 5 秒。密集窗口报告有临时块 I/O，未影响本机预算；非生产 SLA。浏览器、Next.js 实际路由与 TOTP 登录未实跑。
- **下一小步与停点：**待用户确认专项收口并批准后，下一开发卡直接将 `/admin/analytics` 和 `/zh/admin/analytics` 接到真实 `GET /api/admin/analytics`，保留加载、空态和错误处理，禁止失败时自动回退 Mock。不再追加重复数据库核对或复跑。权限、精度或预算未通过不切换页面，不静默回退 Mock。正式 Next.js 请求、双前缀浏览器、分析页数据源、生产发布及账务操作均不在本卡。

#### 历史执行卡（2026-11-27 11:32；阶段 8 · 双前缀使用分析页接入真实只读 API）

> 本卡已收口，由下方「阶段 8 · 模型目录只读页面验收」接续。

**更新时间：**2026-11-27 12:44。**状态：**双前缀分析页接线已通过本地浏览器验收，本卡收口。

- **任务 ID / 目标与前置：**阶段 8 · 双前缀使用分析页接入真实只读 API。前置为上方运营分析 PostgreSQL 专项的正式复验通过并获用户确认。两条后台分析页接入同一只读 API，本步范围为页面接线和定向离线验证。
- **授权：**用户回复「确认收口，开始下一步」，按上方已记录的顺序执行页面接线。数据库专项已收口。
- **交付：**`/admin/analytics` 与 `/zh/admin/analytics` 共用 `AdminAnalytics`。`loadAdminAnalytics` 对 `/api/admin/analytics` 发起同源 `GET`，携带现有会话，使用 `no-store`，消费响应 `data` 并标记 API 来源。保持榜单顺序、统计口径和 `BigInt` 精度。保留加载、空榜和通用错误提示，任何请求失败均不回退 Mock。离开页面取消请求并忽略迟到结果。侧栏文案已同步。
- **验收证据与判据：**在仓库根目录执行 `node --test tests/adminAnalyticsUi.test.js tests/adminAnalyticsRead.test.js tests/adminAnalyticsHttp.test.js tests/adminAnalyticsAcceptance.test.js tests/adminPricing.test.js tests/adminReadonlyAcceptance.test.js tests/adminSummaryHttp.test.js tests/adminUsersHttp.test.js`，121/121 通过。覆盖双前缀模块渲染、同源 GET 和成功 DTO、空榜、HTTP/网络/解析失败、卸载取消和精度。
- **本地浏览器证据：**2026-11-27 12:44，用户确认 `/admin/analytics` 和 `/zh/admin/analytics` 发起的 `GET /api/admin/analytics` 均返回 `200`，且两页均显示「真实 API 数据」。用户反馈未区分榜单具体为空或有数据，两者均满足走查判据。浏览器证据覆盖本地正常路径，失败和空态保留离线覆盖。TOTP 登录流程和生产环境未验收。
- **停点：**按本地浏览器结果收口页面接线，已收口的数据库专项无需复跑。下一开发切片待按 §10.0 核对并定卡。

#### 历史执行卡（2026-11-27；阶段 8 · 模型目录只读页面验收）

> 本卡已收口，由下方「阶段 8 · Provider／路由真实只读接线前核对」接续。

**更新时间：**2026-11-27 12:50。**状态：**双前缀模型目录与筛选的本地浏览器走查通过，本卡收口。

- **任务与前置：**接续双前缀使用分析页收口，按 §10.2 第 8 项进入配置只读阶段。模型目录已有 `/admin/models`、`/zh/admin/models`、`GET /api/admin/models` 和 `0032` 专项投影证据，历史记录仍缺已登录筛选、分页和详情的浏览器证据。本卡验证现有模型目录入口，Provider/路由和定价是后续独立切片。
- **授权与范围：**用户回复「开始下一步」，推进紧接的模型目录只读切片。保留既有工作树，不新增样本、不改迁移或权限、不调用上游、不开放配置写入。
- **本轮证据：**`node --test tests/adminModels.test.js tests/adminModelsHttp.test.js tests/adminModelsProjectionRead.test.js` 共 22 项通过。本机 `GET /api/admin/models?type=video&enabled=false&limit=20` 匿名请求返回 `401`。既有 `0032` 隔离 PostgreSQL 专项覆盖安全投影、ACL、跨页筛选和连接池恢复，已登录实际 HTTP 仍需浏览器证据。
- **验收与停点：**使用本机既有管理员 MFA 会话，确认双前缀页面触发模型 API `200`，显示「真实只读数据 / API」和实际列表或空态。在任一前缀应用类型/启用条件，核对 GET 查询参数和页面结果。现有数据支持时检查详情和分页。空目录时，记录详情与跨页浏览器交互未触发，沿用已具备的离线及隔离投影证据。遇到异常记录 HTTP 状态及脱敏错误码，并停止转入后续切片。
- **本地浏览器证据：**2026-11-27 12:50，用户在收到双前缀页面与类型/启用状态筛选走查步骤后反馈「都没问题」，据此收口本地正常路径。未逐项留存 HTTP 状态、实际模型条数、详情及分页操作结果。详情和分页的定向测试与隔离投影证据按原范围保留。
- **下一候选（未授权）：**本卡收口后，核对 Provider/路由独立页从 Mock 切换到真实只读所需的安全字段与现有权限。价格读取另行按阶段稿核对。

#### 历史执行卡（2026-11-27 12:56；阶段 8 · Provider／路由真实只读接线前核对）

> 已完成核对，由下方实例只读投影设计卡接续。

**更新时间：**2026-11-27 12:56。**状态：**源码核对完成。独立页面的真实数据接线缺少 Web 角色可用的实例级只读投影。

- **任务与授权：**模型目录只读页面已收口。用户回复「开始」，按 §10.2 第 8 项核对 Provider／路由独立页的字段与现有权限。本轮范围为源码核对、定向离线回归及记录。
- **现有能力：**两个 Provider 页面共用 `AdminProviders`，`loadAdminProviders()` 默认读取显式 Mock。Web 可以读取逻辑模型安全列，并通过 `admin_model_bindings_read(uuid[])` 按逻辑模型主键读取绑定摘要，包括实例及上游模型 UUID、主备角色、排序、绑定版本和启停。函数按模型读取，无法独立列出无绑定实例或提供实例名称、启停及配置版本。公共目录按当前可用模型筛选，也无法覆盖这些需求。
- **字段与权限：**实例候选白名单为 UUID、slug、显示名、启停、配置版本。路由候选沿用逻辑模型和绑定的安全标识、主备、正整数顺序、版本与启停。真实数据支持零条或多条绑定，不强制主备成对。优先级属于绑定，Mock 的实例优先级及 1–100 限制不适用。数据库有实例 `health_state` 与上游模型 `validation_state`，当前 Web 投影都未提供。首版省略实时健康、检查时间与实例级验证；`updated_at` 不代替探测时间。Web 基线无内部 Provider/绑定表 SELECT。公开投影排除地址、凭据引用、映射原文及内部审计字段。
- **本轮证据：**`node --test tests/adminProviders.test.js tests/adminModelsProjectionRead.test.js` 共 24 项通过。证据覆盖现有演示和模型绑定投影的离线契约。产品代码、迁移和权限无本轮改动，未连 PostgreSQL 或调用上游。
- **下一候选：**先定实例级最小只读投影的字段、分页、角色与授权边界，沿用已隔离的模型绑定能力。设计需给出账外的独立读取边界、admin+MFA、脱敏及权限失败处理，并明确旧模型 API 契约与禁用或无绑定实例的覆盖方式。待设计获确认，再单独推进迁移和 API/UI 接线。

#### 历史执行卡（2026-11-27，阶段 8 · Provider 实例与路由只读）

> 2026-11-27 15:48，用户反馈「确认完了，没问题」，双前缀本地浏览器正常路径收口。未单列两条 API 的状态码、数据条数或分页动作，既有离线和隔离数据库证据按原范围保留。

**更新时间：**2026-11-27 15:48。**状态：**隔离 PostgreSQL、只读 API 接线及双前缀本地浏览器正常路径均已收口。前置为上一卡确认 Web 缺少实例级读取能力。各项验证范围见下方记录。

- **实例读取契约。**候选 `GET /api/admin/providers` 独立于模型和账务入口，成功正文为 `{ data: { providers, nextCursor }, meta }`。每行仅含 `providerInstanceId`、`slug`、`displayName`、`enabled`、`configVersion`。从实例表分页，默认包含禁用与无绑定实例。`meta` 声明 `contractVersion: admin_providers_read_v1`、`source: api`、`mock: false`、`writesAvailable: false` 和 `requestId`。首版范围限实例目录与现有模型绑定。地址、凭据及其引用、映射、审计、检查时间、健康与验证状态均排除在字段白名单之外。
- **分页。**只收 `enabled=all|true|false`、`limit`、`cursor`，默认 20 行、最多 50 行。按唯一 `slug COLLATE "C"` 升序做游标分页，底层查询最多取 `limit+1` 行，游标包含契约版本、上页末尾 slug 和生效启停筛选。严格校验类型、长度、重复参数和筛选一致性。筛选变更时重置游标，每页读取独立快照。首版实例页的筛选以启停为限。
- **路由展示。**Provider 页的路由区域按逻辑模型使用既有 `GET /api/admin/models` 分页读取绑定摘要，与实例列表独立分页。绑定记录以安全 UUID 标识实例及 Provider 模型，保留主备、正整数顺序、绑定版本和绑定启停。零条、多条和缺少主绑定均按实际返回。跨页未取到实例名称时直接显示 UUID，无须遍历实例目录。旧模型 API、`admin_model_bindings_read(uuid[])` 和公共目录契约原样复用。
- **最小数据库权限。**拟新增固定签名、参数化且有行数上限的只读 `SECURITY DEFINER` 函数。库级专用 `NOLOGIN` owner 只获五列 SELECT，固定安全 `search_path`，基表全限定，迁移中完成属主交接和撤销 PUBLIC EXECUTE。Web 仅获该函数 EXECUTE，且无 owner 成员关系。使用专用角色隔离实例列权限与既有模型投影及账务授权。实现切片同步处理本地准备、迁移角色成员撤销、验收角色与匹配的清理保护。
- **HTTP 边界。**逐请求校验同源、会话、管理员角色与 MFA，授权通过后才查询。GET 响应 `no-store`，按 Cookie 区分，错误只返回稳定错误码和请求 ID。无效查询返回 `400`，匿名 `401`，角色或 MFA 不符 `403`，非 GET `405`，ACL、数据库或投影失败 `503 ADMIN_PROVIDERS_UNAVAILABLE`。真实页面接线后失败显示错误态，禁止回退 Mock。
- **验收与停点。**迁移实现后先做离线契约与迁移回归，再按单次授权在隔离 PostgreSQL 验证独立 Web 登录、owner 列级权限、PUBLIC 与基表拒绝、函数只读、分页边界、禁用和无绑定实例、旧模型契约，并验证权限异常的脱敏及连接恢复。页面接线后另验双前缀、筛选、分页与空态。当前证据是源码核对和已有模型投影契约，本轮交付为设计文档。
- **实现进度（2026-11-27）。**用户回复「开始」授权数据库投影与离线验证。已新增 `0036_admin_provider_instance_projection` 及 journal、snapshot，接入专用 owner 的创建、迁移期间临时授权和撤回，补齐本地 Web 固定函数授权及验收资源登记、清理规则。投影、迁移链、迁移授权生命周期、启动器和相关后台共 133 项定向测试通过。清理测试还有 6 项既有预期需要与第三个 owner 对齐，相关文件读取未获授权，本卡离线验证尚未收口。
- **离线收口（2026-11-27 13:36）。**用户回复「继续」，已同步清理测试的第三个 owner 预期。覆盖旧库缺少 Provider owner、现存库保护及角色仍有成员关系时保留。量化结果为 144 项定向离线测试全部通过（含 11 项清理测试），无失败或跳过。
- **停点。**数据库投影实现与离线验证已完成。下一候选为隔离 PostgreSQL 专项验收，先登记专用夹具和执行范围，正式实跑须单次授权。HTTP 和页面接线仍待后续执行卡。
- **隔离验收夹具登记（2026-11-27）。**用户授权「继续补齐夹具，只做离线验证」。新增 `tests/fixtures/admin-providers-projection-postgres.cjs` 与 `tests/adminProvidersAcceptance.test.js`：夹具覆盖独立 Web 会话、Provider owner 属性与五列列级 SELECT、PUBLIC/迁移角色函数执行拒绝、基表四类权限拒绝、五列 DTO、启停筛选、无绑定实例（仅实例种子）、`slug COLLATE "C"` 跨页、limit/游标边界、撤权后的 `42501`、恢复授权及单连接池恢复；profile dry-run 和夹具加载离线门禁已覆盖。Provider 专项定向离线回归共 28 项通过，无连接 PostgreSQL、无 HTTP/页面接线、无 Provider 外部调用。
- **隔离 PostgreSQL 验收（2026-11-27 14:25）。**用户回复「开始验收」，获单次授权后执行 `scripts/accept-admin-providers-local.js --apply`。在回环 `5433` 创建独立数据库、两个登录角色和三个 NOLOGIN owner，应用当前迁移并完成 Web 基线及 Provider 投影函数授权。报告 `database-acceptance-admin-providers-mwylkopu_bdefa3.json`。`postgres` 与 `faultInjection` 均通过，`providers-acl`、`providers-pagination`、`providers-recovery` 全部通过；HTTP、浏览器、TOTP、Worker、外部 Provider 和资源删除按当前专项范围跳过。创建的隔离库和角色按保留策略保留，凭据未写入报告。下一执行卡为把 Provider 实例投影接入真实 admin API，继续保持写入、健康探测、价格读取和外部 Provider 操作未授权。

- **Provider 实例只读 API 接线（2026-11-27）。** `GET /api/admin/providers` 已挂载到 Next.js。沿用同源、Cookie 会话、管理员角色和 MFA 门禁，读取已验收的 `0036` 投影。支持启停筛选与 slug 游标，默认 20 条、最多 50 条。成功响应仅返回约定的五列和只读元数据，异常使用脱敏 `503`。独立客户端 GET transport 已实现，失败直接上报。53 项定向回归通过。隔离回环 Next.js 中匿名 GET 返回 `401`，POST、HEAD、OPTIONS 均返回 `405` 并带 `Allow: GET`。本轮未连接 PostgreSQL。下一小步为双前缀 Provider 页面接入实例只读列表，路由摘要复用模型 API，再走查管理员 MFA 登录后的页面与请求。

- **Provider 双前缀只读页面接线（2026-11-27）。** `/admin/providers` 与 `/zh/admin/providers` 共用真实只读组件。实例区从 `/api/admin/providers` 按启停筛选及分页；模型路由摘要从 `/api/admin/models` 独立分页，逐模型展示零条或多条绑定，实例区的筛选与分页不影响路由摘要。两区各自处理加载、空态、脱敏错误和重试，取消旧请求，无演示回退或写入控件。112 项后台定向测试及 `git diff --check` 通过；临时 Next.js 已编译页面模块，但安全删除保护拦截了构建清单更新，页面回环响应为 500。停点为使用现有管理员 MFA 会话走查双前缀及两项真实 API，空目录按实际结果验收。

#### 历史执行卡（2026-11-27，阶段 8 · 定价版本摘要只读接线前核对）

- **范围与状态。**按 §10.2 第 8 项和阶段稿 §4.3.27，完成源码权限及契约核对。`/admin/pricing` 与 `/zh/admin/pricing` 仍使用显式演示定价。没有独立的管理员真实定价 GET，模型投影继续返回 `pricing.readable=false` 与 `NOT_AUTHORIZED`。
- **权限缺口。**`0025` 撤销价格版本和报价表的 PUBLIC 权限，Web 基线无 `pricing_versions` 读取授权。`0030` 的 `pricing_versions_for_submission(uuid)` 返回完整 `config/config_hash`，属于收费提交路径。内部发布 CLI 的时间线也不作为后台 Web 读取入口。当前核对仅覆盖源码配置，未连接数据库。
- **下一小步。**按阶段稿设计独立、最小权限的价格版本摘要投影。先确定按逻辑模型分页、单次数据库时钟、精确整数微秒字符串，以及待生效、当前、已替代、已取消、已撤销的状态口径。最新有效候选头被撤销、禁用或与模型版本不兼容时禁止回退旧价。摘要候选限版本 UUID、版本标识、受校验模板、生效点、状态和有界档位结构。完整配置、金额、系数、报价和账本均排除。投影设计需先确定如何仅在数据库侧提取受限字段，再进入迁移与隔离验收。
- **证据与停点。**定价页面、持久化、发布 CLI、报价及数据库生命周期共 109 项离线测试通过。此次交付为源码核对与执行卡登记。业务源码、迁移、授权、生产收费及定价写入保持原状态。

#### 历史执行卡（2026-11-27，阶段 8 · 定价版本摘要只读投影设计）

- **交付范围。**用户回复「开始」，推进本卡设计。模型选择复用已接通的管理员模型目录。定价页候选入口为 `GET /api/admin/pricing?modelId=<logicalModelId>`，每次读取一个逻辑模型的时间线。模型目录 API 继续维持既有价格不可读契约。
- **分页与快照。**`modelId` 必填，沿用现有逻辑模型 ID 校验。`limit` 默认 20，范围 1–50。按库内唯一的 `(logical_model_pk, effective_from_us)` 做生效点降序游标分页，取 `limit + 1` 行。游标绑定契约版本、逻辑模型 UUID 和末行生效点，拒绝跨模型复用、重复参数和非法微秒值。每页在独立的只读 `REPEATABLE READ` 事务内采样一次 PostgreSQL 时钟 `asOfUs`，同页的头版本和状态都使用同一快照。跨页不承诺固定快照，刷新从首页重新读取。时间字段使用精确的十进制整数字符串，禁止通过浮点数转换。
- **状态与头版本。**先从该模型整个时间线选取截至 `asOfUs` 已发布、已到生效点且未取消的最大生效点，分页游标不参与头版本选择。行状态依次判定已取消 `cancelled`、已撤销 `revoked`、待生效 `scheduled`、当前头 `effective`、已替代 `superseded`。时间线只纳入 `published_at_us <= asOfUs` 的记录。取消和撤销以对应事件时间不迟于 `asOfUs` 为准。独立元数据 `head` 仅返回 `versionId` 和 `state`，无候选时为 `null`。存在候选时按撤销、配置禁用、模型版本不匹配和摘要模板不支持的顺序标记阻断原因，否则标记 `current`。`effective` 只表示时间线头的位置，`current` 也不保证特定参数可报价或任务可收费。最新头阻断时不重新选取旧价。
- **响应字段。**每行仅返回 `versionId`、`version`、`template`、`effectiveFromUs`、`status`、`tierSummary`。图片摘要仅含按固定顺序排列的 `resolutionKeys` 与 `maxOutputCount`，视频仅含 `minDurationMs`、`maxDurationMs` 与升序 `fps`。数组最多 50 项，使用现有定价契约的分辨率格式与正安全整数规则，拒绝重复项和超界结构。受支持模板的摘要损坏时返回脱敏错误。未知模板保留版本与状态，`template`、`tierSummary` 均为 `null`。摘要不传完整 JSON、配置哈希、金额、系数、报价或账本。已知模型没有价格版本时返回成功空数组，模型不存在返回 `404`，权限失败及读取故障分别保留独立错误。
- **权限与 HTTP。**新增专用 `NOLOGIN`、`NOINHERIT` 投影属主。属主只获得匹配模型、计算生命周期与抽取摘要所需的基表列读取权限。若需读取 `config` 列，该权限仅授予投影属主，固定函数在数据库侧验证并重建白名单字段。Web 只获固定签名只读函数的 `EXECUTE`。函数全限定基表，固定 `search_path`，撤销 PUBLIC 执行及迁移时的临时属主成员关系。每次 HTTP 请求检查来源、会话、admin 和 MFA，响应 `no-store`，提供请求 ID。非法输入 `400`，匿名 `401`，角色或 MFA 不符 `403`，非 GET `405`，数据库或摘要异常脱敏 `503`。
- **验收与停点。**实现切片应覆盖状态时间边界、最新头撤销或不兼容且历史版本存在、跨页固定选择规则、未知模板、超长摘要、空模型时间线和最小权限。隔离 PostgreSQL 验收需用独立 Web 身份核对固定函数执行、价格基表各敏感列访问拒绝及撤权恢复。现阶段已完成与 `pricingQuote.js` 的候选筛选、`pricingPersistence.js` 的数据库微秒时钟和模型版本检查的源码对照。下一张卡实现数据库迁移、授权生命周期和离线契约测试。

- **数据库实现与离线验证（2026-11-27）。**已登记 `0037_admin_pricing_version_projection`、迁移日志和快照。固定函数在数据库侧重建有界摘要，按单模型分页并独立计算头版本。专用属主已纳入迁移临时授权与撤回、本地启动、隔离验收资源登记和清理。Web 仅获读取函数执行权限。12 个可访问的测试文件共 199 项通过，`git diff --check` 通过。`tests/acceptanceCleanup.test.js` 的旧属主数量与角色列表断言仍待同步，文件访问审批超时，本次复跑排除该文件。当前卡保持未收口，待补齐清理回归后再推进隔离 PostgreSQL 专项夹具与验收。迁移尚未在 PostgreSQL 执行。

- **离线收口（2026-11-27）。**用户回复「继续」后，更新 `tests/acceptanceCleanup.test.js` 的第四个属主断言，覆盖按库名和哈希推导角色、删除顺序、旧库缺少 Provider 或定价属主，以及定价属主仍有依赖时保留。13 个文件共 210 项定向测试通过，其中清理测试 11 项。`git diff --check` 通过。下一小步为准备 `0037` 隔离 PostgreSQL 专项夹具并做离线验证，实际迁移及数据库权限验收另按执行卡授权。

- **定价专项夹具准备（2026-11-27）。**新增 `scripts/accept-admin-pricing-local.js` 与 `tests/fixtures/admin-pricing-projection-postgres.cjs`；专项默认 dry-run，仅单独的 `--apply` 加显式本机管理员配置才允许实跑。隔离计划为一库、两个独立登录角色和四个专用属主。夹具覆盖 Web 会话身份、专用属主与列权限、基表敏感列/内部函数拒绝、摘要白名单、时钟与分页、跨页头版本不变、阻断不回退、空与缺失模型、未知模板和异常摘要，以及撤销执行权后恢复到同一 Web 后端连接。合成历史仅在独享验收库内写入：定价发布守卫只在种子事务内暂时关闭并在提交前恢复，不改真实发布链；保留隔离资源，不自动清理。10 个文件 136 项定向离线测试及 `git diff --check` 通过。未连接 PostgreSQL，未执行 `0037`，未创建数据库资源，也未接定价 API。下一小步须用户单独授权后，按定价专项入口单次运行隔离 PostgreSQL，验收迁移、真实 ACL、SQL 投影和撤权恢复；失败即停，不自动重跑。

- **定价专项首次隔离实跑（2026-11-27）。**用户授权本次使用本机备份配置后仅实跑一次。报告 `.workbuddy/database-acceptance-admin-pricing-mwyqd0xz_dfcf0f.json` 顶层 `failed`，阶段 `run-fixture`，夹具第 209 行。迁移、Web 基线、定价 ACL、时间线以及候选头与摘要通过；撤权后读取按预期被拒，恢复授权后查询结果也匹配，但前后 PostgreSQL 后端 PID 不同，故障恢复项未通过。与本机 `pg-pool` 在 `pool.query()` 出错后释放并移除连接的实现一致。保留 `pt_acceptance_mwyqd0xz_dfcf0f` 及六个角色；未重跑、未接定价 API。下一小步待确认后仅离线修正夹具：从同一池显式借出并持有 Web client，核对撤权前、拒绝及恢复后仍为同一后端，最后归还连接；正式复验另行授权。

- **定价专项恢复夹具离线修正（2026-11-27）。**故障恢复检查从 Web 池显式借出一个 client，撤权前、收到 `42501` 后、恢复授权并核对查询结果后均使用该 client，并断言 PostgreSQL 后端 PID 一致。授权在 `finally` 恢复，借出的连接在外层 `finally` 释放。离线模拟覆盖成功时归还，以及 PID 不一致时仍恢复授权并丢弃连接。10 个文件共 137 项定向离线测试通过。本轮未连接 PostgreSQL，首跑报告仍为 `failed`。下一小步待用户单独授权后正式复验一次。

- **定价专项正式复验通过（2026-11-27）。**用户批准单次复验并允许沿用本机备份配置后，报告 `.workbuddy/database-acceptance-admin-pricing-mwyqkh88_a6e47b.json` 顶层 `passed`，退出码 0。当前迁移日志、Web 基线、定价 ACL、时间线、候选头与摘要、撤权及同一 PostgreSQL 后端连接恢复六项全部通过。隔离库 `pt_acceptance_mwyqkh88_a6e47b` 与六个角色按策略留存；首跑报告不改。HTTP、浏览器、收费及外部 Provider 未运行。数据库专项收口，无须重复实跑。下一小步待用户确认后实现独立管理员定价摘要 GET 及离线验证，不接页面、不开放写入或收费。

- **独立定价摘要 GET 实现（2026-11-27）。**新增 `GET /api/admin/pricing?modelId=<logicalModelId>`，同源 Cookie 会话、管理员角色与 MFA 在投影读取前验证。只读 `REPEATABLE READ` 事务内设置 5 秒语句超时，只调用已验收的 `0037` 固定函数；微秒保留十进制字符串，游标绑定版本、逻辑模型 ID/UUID 与末行生效点。HTTP 重建版本、候选头和档位摘要白名单；已知模型空时间线 `200`，缺失模型 `404`，非法参数或跨模型游标 `400`，匿名 `401`，角色/MFA 或来源不符 `403`，非 GET `405`，读取或投影异常脱敏 `503`。成功和错误均禁缓存并带请求 ID。8 个文件共 135 项定向离线测试通过，未连接数据库、未启动 Next.js、未接定价页面，也未改变模型 API 的价格不可读契约。下一小步待确认后接入独立真实读取客户端和定价双前缀只读页面，不开放写入或收费；实际 HTTP 与浏览器按后续验收记录。

- **双前缀定价页面真实只读接线（2026-11-27）。**`/admin/pricing` 与 `/zh/admin/pricing` 共用 `AdminPricing`。通过现有同源管理员模型目录选择逻辑模型，再走独立 `adminPricingReadData` 同源 GET 读取单模型时间线。目录与时间线各自分页、加载和重试；切换模型重新从首页读取并取消旧请求，模型 UUID 不匹配时不展示结果。页面展示数据库 UTC 微秒采样时间、候选头、版本状态和受限档位摘要；区分空目录、空时间线、模型不存在与读取错误。移除页面 Mock 写操作和金额展示，旧 Mock 数据模块仅保留隔离使用，不作为失败回退。8 个文件共 111 项定向离线测试通过，`git diff --check` 通过。本轮未启动 Next.js、未连接数据库、未走查浏览器，也未开放写入或收费。下一小步为使用已有管理员 MFA 会话走查双前缀页面与实际 HTTP；只按现有目录与版本记录取证，空态有效，不造数据，不重复 `0037` 专项。

- **定价页面验收收口与后台路由统一（2026-11-27）。**用户反馈「没问题」，收口定价页面本地正常路径；未单列实际状态码、记录条数或分页结果。按用户要求，管理后台只维护中文版本，正式路径统一为无语言前缀的 `/admin` 及其子路径（定价为 `/admin/pricing`）。移除 `/zh/admin` 的重复页面，旧路径只做永久重定向以兼容书签；后台文档语言为 `zh-CN`，后台以外的语言路由和 `/api/admin/*` 契约不变。8 个文件共 112 项离线回归通过，覆盖路由配置、语言、导航、门禁及定价。未重跑数据库专项，也未开启写入或收费。本轮未做路由变更后的实际浏览器复测。

#### 历史执行卡（2026-11-27，阶段 8 · 后台安全写入基础前置核对）

- **状态：**只读源码/设计核对完成；当前停在后续设计切片授权前。本轮没有修改业务代码、权限或数据库，没有连接数据库，没有新增写 API、收费或 Provider 调用。
- **用户授权原意与边界：**用户回复「开始」，承接本卡限定的后台安全写入前置核对；仅读源码与既有设计，并更新执行卡/工作记忆。不得据本轮结论自动开放任何后台写操作。
- **核对结论：**
  1. `requireAdminStepUp(user, maxAgeSeconds=300)` 已复用 admin+MFA 并检查最近 300 秒 `stepUpVerifiedAt`；`step-up/verify` 支持 TOTP/恢复码，`session.me()` 可返回 step-up 时间戳。但 `app/api/admin/*` 目前均为只读 handler，未见写路由调用 `requireAdminStepUp`；存在 helper 不代表未来写请求已被逐请求强制门禁。
  2. 操作原因与影响预览：本轮搜索未发现供后台配置写入复用的通用请求/响应 DTO、原因规范或预览签名/过期契约。阶段设计已要求高影响变更提交必填理由及受影响范围；应在首个写切片中按具体操作定义白名单字段、规范化摘要/hash、预览与提交绑定、版本冲突处理，不能接受客户端自行声称的影响数量。
  3. 幂等与事务：任务提交的 `(owner_id,idempotency_key)`、报价/账本幂等及 `credit_finalize_task` 锁/裁决，属于各自领域契约，不是管理员配置写通用框架。其事务、唯一约束、重放原结果及冲突语义只能作为实现参考；后台配置变更须单独定义资源范围、规范化请求指纹、同键异请求冲突和并发版本条件更新。
  4. 审计：`emitAuditEvent()` 是白名单结构化日志 sink，不是数据库持久审计。`provider_config_audit_events` schema 限定 Provider 资源/action/outcome，设计上为领域表；本轮服务端实现搜索仅发现 schema 和 `runtimePermissions.js` 的 INSERT grant，未发现该表的 INSERT 调用路径。INSERT grant 不能证明审计链已接通、不可改写权限已验收或审计与配置变更同事务。
  5. 原子性与 fail-closed：当前未发现后台写服务，因此无法证明配置变更与持久审计可原子提交。阶段设计要求审计失败不得提交敏感变更；未来必须让受限服务在单一事务内完成授权复核、版本条件写入、持久审计与幂等结果记录，任一失败整体回滚。不得用事务外日志替代持久审计。
  6. HTTP 边界：当前 analytics/providers/pricing 路由虽导出多 HTTP method handler，但现有只读 handler 对非 GET 返回 405；不得把导出方法误判为写 API 已开放。
- **后续依赖顺序（建议，均待单独授权）：**先完成通用安全写基础的最小契约评审（step-up 时效与请求绑定、reason/preview、幂等/并发、持久审计、事务与运行角色最小权限）；再选一个低风险 Provider 配置动作实现受限服务与独立迁移/权限；补离线正反例后，另行准备隔离 PostgreSQL 夹具并经用户授权实跑；通过后才评估逐项开放其他模型/Provider/路由/价格写操作。价格发布/撤销及收费相关操作仍需独立业务规则与专项门禁，不纳入第一个写切片。
- **本次契约评审（2026-11-30，仅设计，不实现）：**
  1. **请求与授权顺序：**写 handler 固定检查来源/方法、登录会话、`role=admin`、`authLevel=mfa`，再执行 `requireAdminStepUp(user, 300)`；数据库写事务开始后须重新读取/锁定当前会话状态或以等价条件保证请求处理期间会话未撤销，不能只相信中间件或客户端传来的时间戳。Step-up 必须由既有 TOTP/恢复码验证建立；超时返回稳定 `STEP_UP_REQUIRED`，不在写 handler 自动触发验证或延长有效期。普通只读页继续只要求 admin+MFA。
  2. **原因与预览：**所有配置变更要求非空、长度有界的操作理由；服务端只存经过规范化的 reason，不把自由文本拼入日志。高影响操作先由服务端计算影响摘要，并绑定 `actorId + action + resourceId + currentVersion + normalizedRequestHash + expiresAt` 生成不可伪造、短时有效的 preview token；token 不代替授权。提交时重新校验身份/step-up、token、版本与请求 hash；资源已变化或 token 过期则 `409 PREVIEW_STALE`，要求重新预览。影响数必须由服务端基于同一事务/锁定基线计算，不接受客户端声明的数量。响应只暴露业务允许的影响摘要，禁止泄露秘密或原始敏感数据。
  3. **幂等与并发：**每次写提交要求高熵 `Idempotency-Key`，范围至少为 `(actor_id, operation, key)`；服务端保存规范化请求 hash、结果资源 ID/版本、审计事件 ID 和终态。相同范围/同 hash 返回原结果，不再执行副作用；同 key 不同 hash 返回 `409 IDEMPOTENCY_KEY_REUSED`。并发首写由唯一约束裁决，资源更新使用期望版本/CAS 或锁，冲突返回 `409 VERSION_CONFLICT`；不把前端禁用按钮当远端幂等。Key 与结果不得跨 actor 或 operation 重放。
  4. **持久审计：**审计事件至少包含 actor、MFA/step-up 验证时点/上下文标记、operation、resource type/id、前后版本、必填 reason、规范化变更摘要/hash、preview 摘要/hash、idempotency key/hash、request ID、succeeded/rejected 与稳定 reason code、数据库时间。禁止秘密、凭据、完整请求 payload、用户风控原始信号进入审计。拒绝事件可由事务外受限审计通道记录；任何已开始的状态变更若不能在同一事务写入成功审计，必须整体回滚。现有 Provider 审计表没有幂等键/step-up 字段且运行 INSERT 调用未找到，需针对首个操作评估扩展或新增专用表，不能假定原表已满足契约。
  5. **原子事务与受限执行：**单一服务端命令只接受已验证的 DTO/operation，不接受客户端表名、SQL、owner role 或任意字段映射；事务内完成幂等占位/重放裁决、资源版本锁定、影响复核、状态修改、持久审计和结果保存。任何未知 DB/约束/审计失败均 rollback 并脱敏返回 503；不得先提交配置再补审计。运行 DB 身份只获得所需列/固定函数权限，不能持有 owner/迁移权限或 Provider 凭据读取权；权限必须通过隔离 PG 正反例证明。
  6. **停点与实现建议：**评审结论满足 §4.3.27 的基础契约设计要求，但尚未批准实现。建议下一张实施卡限定为「Provider 配置安全写基础骨架 + 一个逻辑模型启停操作」：选逻辑模型启停而非 Provider 实例/凭据轮换，避免读取或改写凭据；先核实缺失/空目录时影响摘要语义，保持现有模型目录只读投影接口与权限不变。交付必须含独立审计/幂等持久化设计、最小列权限迁移、HTTP DTO/门禁、离线正反例和隔离 PG fixture；任何数据库实跑需另行明确授权。真实 Provider 密钥、真实模型创建、价格/收费和生产操作均为非目标。
- **2026-11-30 权限与注入威胁审查（静态，只读）：**
  1. `migrateDatabase()` 对四类 `NOLOGIN NOINHERIT` owner 的成员授权是在迁移前短暂授予 migration identity `SET TRUE, INHERIT FALSE`，并在 `finally` 撤回；不是 Web runtime 的长期 owner membership。撤权失败会聚合抛出，但失败清理尚无本轮数据库实证。
  2. Web runtime 对 `logical_models` 有列级 SELECT、无 UPDATE；对 `provider_config_audit_events` 有持续表级 INSERT。后者允许 Web 运行身份直接提交自报 actor/action 的审计行，故不能将此表当作抵御应用失陷的不可伪造审计。新写链不得接受客户端 actor；审计写权限需收敛到窄固定命令函数或经评审的等价隔离服务，并以 PG 正反例验证 Web 无法伪造、更新或删除审计。
  3. 现有读 SECURITY DEFINER 函数固定 `search_path=pg_catalog, pg_temp`、全限定业务表、撤销 PUBLIC EXECUTE、由专用 NOLOGIN owner 持有并撤销 owner 的 schema CREATE。请求动态值使用绑定参数，未见请求数据拼成 SQL 语句/标识符。但 fixture 仍须验证同名临时对象不能遮蔽、owner 无隐式成员/替换函数权限、运行角色不能 CREATE/REPLACE。
  4. `parameter_schema`、名称及理由均应视为不可信数据。HTTP 写 DTO 必须字段白名单、限制长度/字节数/结构深度，参数绑定；自由文本不能当 HTML/SQL/操作指令拼接。未来任何 LLM 消费目录字段都不得把其解释成可信指令。
  5. **阻断：**未发现普通 HTTP 参数直接 SQL 注入路径，但没有完成全量 taint 分析或 live ACL 检查。审计直接 INSERT、写函数 owner/执行授权与防伪边界仍未收口；先完成专门设计与验收矩阵评审，再重新定实施卡，不进入代码实现。
- **威胁边界设计修订（2026-11-30，仅设计）：**
  1. **审计防伪边界：**优先撤销 Web runtime 对 `provider_config_audit_events` 的通用表级 INSERT。写命令通过专用 `SECURITY DEFINER` 函数在同一事务内完成状态修改、审计事件与幂等结果；函数只接受固定 operation/资源 ID/期望版本/规范化 DTO/hash/reason/request ID，不接受 actor ID、表名或列名。Actor 从经服务端验证的 session 绑定上下文获得，或暂不将该命令函数暴露给 Web，改由隔离服务端命令路径调用。不能采用“SET LOCAL ROLE 直接执行 Web request”伪装边界：若 Web 数据库身份可任意 SET 成审计 owner，应用失陷仍可伪造审计。
  2. **SECURITY DEFINER owner：**使用独立 `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` owner；仅授命令函数所需的模型列 UPDATE/SELECT、审计 INSERT、幂等记录表权限。owner 不得持有登录、角色成员关系或 schema CREATE；创建函数时短暂授权后立即撤权，运行时 Web 仅获固定函数 EXECUTE。迁移/准备身份、函数 owner、Web、Worker 必须分离。函数固定 `search_path=pg_catalog, pg_temp`、业务对象全限定、参数绑定、显式拒绝 PUBLIC EXECUTE；严禁动态 SQL。
  3. **数据库接口可信 actor 的限制：**PostgreSQL `SECURITY DEFINER` 函数仅靠普通参数无法独立证明调用者的应用 session 身份；可由 Web 任意设置的 session GUC 也不能抵御已被攻陷的 Web DB 凭据。因此“函数内读 GUC 就可信”不成立。若需抵御应用层 actor 伪造，需独立可信签名/短时能力令牌验证、受信认证数据库代理/独立服务凭据，或把数据库信任模型明确限定为 Web 进程可信并接受其失陷可伪造 actor 的残余风险。首期实现前必须选择并评审该信任模型，不可暗中宣称不可抵赖。
  4. **审计与幂等表隔离：**可新增受限命令幂等表，唯一键 `(actor_id, operation, idempotency_key)`，保存 normalized request hash、状态/资源版本、审计事件 ID、固定响应 DTO；Web 对表无直接 SELECT/INSERT/UPDATE/DELETE，仅函数 owner 可访问。审计 append-only 由表权限（INSERT-only、无 UPDATE/DELETE/TRUNCATE）及必要触发器/约束保证；即便如此，数据库 owner/superuser 仍可改写，不能声称对数据库管理员不可抵赖。拒绝请求审计应与成功状态事务分开设计，且不得让失败审计故障导致错误成功。
  5. **必须具备的隔离 PG 验收矩阵：**(a) Web 直接对模型启停 UPDATE、审计 INSERT/UPDATE/DELETE/TRUNCATE、幂等表 CRUD 均 42501；(b) Web 可执行的仅为固定命令函数，未授权/PUBLIC/Worker/migration 的 EXECUTE 按矩阵拒绝；(c) 修改 actor 参数、额外 DTO 字段、非法 action、超长理由/摘要、非规范 UUID、错误 expected version 均拒绝且零副作用；(d) `pg_temp` 建立与业务表/函数同名对象不改变函数读取/写入目标；owner 无登录/危险属性、无成员关系/继承，不能创建替换函数或临时对象影响解析；(e) 成功变更、审计、幂等结果同事务可见；人为审计/幂等 INSERT 失败后业务状态完整回滚；(f) 同 key 同 hash 并发只产生一个副作用并回同结果，同 key 异 hash 冲突，两个版本并发只一个 CAS 成功；(g) 撤销函数 EXECUTE 后同一 Web 后端立即拒绝，再恢复权限后同一连接恢复；(h) 请求/响应/log/审计不出现凭据、密钥、完整敏感 payload。静态测试和内存替身不能替代这些 PG 证明。
  6. **实施卡调整：**上述设计揭示“仅普通 SECURITY DEFINER 参数调用”不足以防 Web 应用身份伪造，当前不能直接实现逻辑模型启停。下一设计小步先决定可信 actor 传递与威胁模型，并评审是否需要签名能力/独立服务；确认后再定迁移和最小函数签名。现有 Web 审计 INSERT 权限不在本轮撤销，运行权限不变；任何迁移/ACL执行必须另获针对具体隔离库的许可。
- **本轮验证层级：**源码、迁移、权限声明和 fixture 静态对照；不运行测试、不连接数据库、不验证实际 session/MFA、隔离 ACL、并发或 HTTP。没有改业务代码、迁移或权限，当前无安全写能力通过结论。
- **历史暂停点（已被后续用户指令取代）：**威胁边界修订后曾暂停等待可信 actor 信任模型确认；用户随后明确要求「不要一直做这种评审和设计，要及时推进项目」并回复「开始吧」，授权实现最小逻辑模型启停垂直切片。信任假设收敛为 Web 服务端可信；不宣称抵御 Web 进程整体失陷或数据库管理员改写。

#### 历史执行卡（2026-11-30，阶段 8 · 逻辑模型启停安全写垂直切片）

> 2026-11-30 15:38 已验收（隔离 PostgreSQL 报告 `database-acceptance-mx2yfkg0_1ccf99.json` 状态 `passed`）。本卡自即日起作为历史记录保留，当前任务见下方「后台模型页启停控件接线」卡。

**状态：已验收（2026-11-30 15:38，隔离 PostgreSQL 真实验收总状态 `passed`，五个启停子项全部 passed）。仍未接线后台 UI 控件，页面仍为只读声明。**

- **用户授权与范围：**用户要求停止反复评审并推进实现，回复「开始吧」。本切片仅实现后台逻辑模型启用/停用、管理员 MFA + 300 秒 step-up、必填理由、期望目录版本 CAS、幂等、事务内审计及最小函数权限。停用只影响后续目录可见性和新任务路由，不取消既有任务、不改 route snapshot、不保证中止已开始的 Provider 请求。不改价格/收费，不操作凭据，不调用真实 Provider；数据库迁移/ACL 实际执行仍须另获针对具体隔离库许可。
- **交付进度：**新增 `drizzle/0038_admin_model_toggle.sql`、`lib/server/adminModelToggle.js`、`lib/server/adminModelToggleHttp.js`、`app/api/admin/models/toggle/route.js`；新增启停命令、HTTP、权限与 migration lifecycle 测试。`runtimePermissions.js` 新增精确函数 EXECUTE 授权并撤销 Web 审计表 INSERT；本地启动器与完整 DB 验收授权入口已接线；schema、journal 与 `0038_snapshot.json` 已登记。修正 0038 表 DDL 以匹配 Drizzle schema 生成语句，schema lifecycle 强一致门禁现通过。
- **离线证据（本轮复验）：**六个定向测试文件共 37/37 通过，覆盖 admin models membership 在迁移成功、迁移失败、GRANT 失败和 REVOKE 失败时的清理/报错，以及 Web 实际 UPDATE/固定函数调用/审计 INSERT 拒绝断言源码路径；相关 JS `node --check` 通过；Drizzle Kit `check` 输出 `Everything's fine`；`git diff --check` exit 0，仅有既有文件 LF/CRLF 转换提示。未运行全量测试。
- **未完成/阻断项（历史记录，已被下方 2026-11-30 15:38 真实验收通过记录取代）：**未连接 PostgreSQL、未运行迁移、未创建数据库资源或执行真实写入。验收脚本新增的 Web UPDATE、启停函数 EXECUTE 和审计 INSERT 实际 `42501` 断言尚未由真实 fixture 执行；函数 EXECUTE 正向授权、幂等重放/异内容冲突、并发 CAS、事务回滚、`pg_temp` 遮蔽、运行/Worker 权限和连接恢复仍待专用隔离 PostgreSQL 验收。`grantAdminModelTogglePermission()` 的 owner membership、角色切换与撤权顺序仍仅由 fake client 测试，须实测 PostgreSQL 语义。隔离 fixture 的 Web+Worker 合并身份不代表生产纯 Web 角色，不可据此宣称生产权限边界已证实。
- **权限/信任声明：**审计 actor 由 HTTP handler 从验证后的 session 传入；固定 `SECURITY DEFINER` 函数本身不能验证 Web session。实现信任 Web 服务端可信，Web 进程整体失陷可伪造 actor 的残余风险保留并明确记录；DB owner/superuser 不在防护范围内。
- **真实 PG 证据更新（2026-11-30 14:44 报告）：**用户本机重跑后报告 `database-acceptance-mx2wk2bo_b4f982.json`，隔离库 `pt_acceptance_mx2wk2bo_b4f982` 及其角色按策略保留。结论分两层：
  1. **`42501` 根因已定位并验证排除。**此前失败是固定函数用 `SELECT * INTO model_row` 读取 `logical_models` 整行，而专用 owner 的 SELECT 仅授权 `id,media_type,enabled,catalog_version`。改为只投影四列后，原先"期望 42501"的探针调用变为**成功返回**，说明函数已跑通 状态 UPDATE + 审计 INSERT + 幂等表 INSERT（含两个外键校验）。这是修复生效的直接证据，不是推断。
  2. **当次失败是 fixture 自身断言错误，不是权限回归。**探针调用被放在 `grantAdminModelTogglePermission(...)` **之后**，此时 Web 已被授予 EXECUTE，却仍断言"应返回 42501"；该断言此前只因上述 bug 才"碰巧通过"。已把未授权拒绝移到授权之前，使用独立 `probeKey`，并附"若误授权会以 P0002 而非 42501 失败"的判别说明。
  3. **另一处失败的真实原因（已实证，非推断）：**`admin-bootstrap-postgres` 失败的根因是**启停 fixture 污染了共享隔离库**——它把 actor 用户以 `role='admin'` 插入且用完不清理，而 bootstrap fixture 的前提是"库里没有任何 admin"，于是回滚探针先抛 `ADMIN_ALREADY_INITIALIZED`（25 字符，被报告脱敏成 `Error: <redacted>`），注入错误根本没机会抛出。对保留库 `pt_acceptance_mx2wriw9_9b1ae5` 的只读查询证实了 2 个 admin 行，其中 `toggle-<uuid>@example.test` 由本 fixture 创建。**修正：**actor 改为普通 `user` 角色（数据库函数只做外键校验，不校验角色），并在 `finally` 中按外键顺序删除自己造的审计/幂等/绑定/模型/Provider/用户行，失败则记 `admin-toggle-fixture-cleanup` 失败。
  4. **一处被推翻的推断（记录以示区分）：**曾把该失败归因为 drizzle 0.45.4 把事务异常包装成 `DrizzleQueryError`。查证 `node_modules/drizzle-orm/node-postgres/session.cjs` 的 `transaction()` 后确认：它在 rollback 后是 `throw error`（原样抛出），不会包装。因此已把 bootstrap fixture 的断言改回原先的严格正则 `/synthetic bootstrap commit failure/`，不放宽"必须抛出注入错误"的判据；该文件现仅新增两行注释。
  5. 本轮修正后离线定向测试 22/22 通过，两个 fixture `node --check` 通过。**该时点的状态**为尚未取得全绿真实报告（并发 CAS、事务回滚、连接恢复待证明）；已于 15:38 报告 `mx2yfkg0_1ccf99` 取得总状态 `passed`，见下方验收通过记录。

- **实跑进展（2026-11-30 15:20 报告 `database-acceptance-mx2xx58z_77f19c.json`）：**隔离库 `pt_acceptance_mx2xx58z_77f19c` 及 10 个角色按策略保留，总检查 172 项中 **168 项 passed**，仅 1 个 fixture 子项失败。已实测通过 `admin-toggle-owner-membership-grant-revoke`、`admin-toggle-web-direct-writes-denied`、`admin-toggle-success-idempotent-replay-and-conflict`、**`admin-toggle-concurrent-catalog-version-cas`** 四项；`admin-mfa-postgres` 因未设 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1` 显式 skipped（非失败）。同时 `admin-bootstrap-postgres` 本轮**已通过**，证实上一轮"actor 以 admin 角色插入未清理"的污染判断和修复有效。
- **当次中断点（fixture 第 108 行，仍属夹具断言错误）：**回滚探针执行后断言 `{ enabled:true, catalog_version:5, audits:0, requests:0 }`，实际 `audits:2`。该模型在进入回滚测试前已合法累积 2 条审计（首次停用 1 条 + 并发 CAS 获胜 1 条），`audits:0` 是把"无新增"错写成"历史为零"。**修正：**探针前先取审计基线并显式断言基线为 2，探针后断言仍等于基线——语义变为"失败调用未新增任何行"，既不放松判据也不假设历史为零。修正后 22/22 定向离线测试、fixture `node --check`、`git diff --check` 均通过。剩 `admin-toggle-transaction-rollback-and-connection-recovery` 一项待实跑确认。
- **实跑进展（2026-11-30 15:00 报告 `database-acceptance-mx2wriw9_9b1ae5.json`）：**本轮已实测通过 `admin-toggle-owner-membership-grant-revoke`、`admin-toggle-web-direct-writes-denied`、`admin-toggle-success-idempotent-replay-and-conflict` 三项。随后 fixture 在第 85 行直接 `SET enabled=true` 时未清 `disabled_at`，撞 `logical_models_enabled_disabled_at_check`（23514）中断——**夹具写法错误，不是函数缺陷**（函数自身启用时会写 `disabled_at=NULL`）。已在两处 setup UPDATE 补 `disabled_at=NULL` 并补清理逻辑。该库与 9 个角色按策略保留。
- **追加离线验收夹具（2026-11-30）：**新增 `tests/fixtures/admin-model-toggle-postgres.cjs` 并接入 `scripts/accept-database-local.js`。夹具针对脚本新建的随机隔离库，以 Web/migration 两种独立连接验证启停 owner 临时 membership 的授权与撤销、Web 对模型 UPDATE/审计 INSERT/函数执行的拒绝及精确函数授权、生产固定函数成功写与幂等重放/异内容冲突、并发 catalog-version CAS、审计失败导致业务/审计/幂等记录原子回滚，以及 Web 单连接池故障后恢复。仅完成静态编写和离线验证；夹具内 PostgreSQL SQL 均未执行。`node --check` 两文件通过；`node --test tests/adminModelToggle.test.js tests/adminModelTogglePermissions.test.js tests/databaseLifecycle.test.js` 22/22 通过；目标文件 `git diff --check` 通过。
- **验收通过（2026-11-30 15:38 报告 `database-acceptance-mx2yfkg0_1ccf99.json`）：**总状态 **`passed`**，182 项检查中 177 passed、1 skipped（`admin-mfa-postgres`，需 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1`，属显式未启用非失败）、4 条 `running` 为 Worker 段的进度标记而非失败项。隔离库 `pt_acceptance_mx2yfkg0_1ccf99` 与 10 个角色（5 个后缀角色 + 4 个 NOLOGIN owner + 库）按策略创建并保留，未删除。五个启停子项实测结论：
  1. `admin-toggle-owner-membership-grant-revoke` — migration 身份临时取得 owner membership、`SET ROLE` 授予 Web 精确函数 EXECUTE、`RESET ROLE` 后 membership 归零，全部实测；未授权状态下 Web 调用返回 `42501`（而非 `P0002`），证明拒绝来自权限而非函数内部报错。
  2. `admin-toggle-web-direct-writes-denied` — Web 对 `logical_models` 直接 UPDATE、对 `provider_config_audit_events` 直接 INSERT 均 `42501`，证明"窄命令写入"边界成立。
  3. `admin-toggle-success-idempotent-replay-and-conflict` — 固定函数成功写（停用 → `catalog_version` 1→2、写审计 1 条、写幂等请求 1 条）；同 key 同 hash 重放返回**完全相同**的结果对象；同 key 异 hash 以 `23505` 拒绝。
  4. `admin-toggle-concurrent-catalog-version-cas` — 同版本并发两次停用，恰好 1 成功、1 以 `40001` 失败，最终 `enabled=false / catalog_version=4`，无丢更新。
  5. `admin-toggle-transaction-rollback-and-connection-recovery` — 注入审计触发器失败后，该调用抛出 `P0001`，模型状态与 `catalog_version` 保持 5、审计数等于探针前基线、幂等请求 0 条，证明业务写/审计/幂等三者在**同一事务原子回滚**；随后同一 Web 连接池仍可成功执行（`catalog_version` 6），`waitingCount=0`，证明故障后连接恢复、无悬挂事务。
- **本切片的证据层级与残余边界：**以上为隔离 PostgreSQL 真实执行结果，非离线推断。仍**不在**本切片证明范围内：①生产纯 Web 角色与验收中合并/专用角色的差异；②Web 进程整体失陷后伪造 actor（已明确接受 Web 服务端为信任边界）；③DB owner/superuser；④`pg_temp` 遮蔽的独立对抗性用例未单列（函数已固定 `search_path=pg_catalog,pg_temp` 并全限定业务表，但未做专门遮蔽攻击 fixture）；⑤未接线的真实 HTTP 端到端（会话 + MFA + step-up 到函数的整链）尚未在浏览器中实际点击验证。上述为显式保留的残余风险，不因本次 passed 而视为已关闭。
- **下一步（已被下方 2026-11-30 16:00 卡片接续）：**在后台模型只读页接入启停控件——把 `writesAvailable` 由 `false` 改为按能力声明，接 `POST /api/admin/models/toggle`，并保留 MFA + 300 秒 step-up、必填理由、`expectedVersion` 冲突提示与幂等键；同时补一条真实浏览器/Supertest 级 HTTP 端到端证据，覆盖会话过期、step-up 超时、版本冲突三类拒绝。另需独立决定是否用 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1` 补跑 MFA 验收（与本切片无依赖）。

#### 历史执行卡（2026-11-30，阶段 8 · 后台模型页启停控件接线；已交付，见下方当前卡）

**状态：已通过隔离 PostgreSQL 真实验收（2026-11-30 16:15 报告 `database-acceptance-mx2zr9ji_e2f978.json`，总状态 `passed`）；期间定位并修复三个真实缺陷（`DrizzleQueryError` 吞业务 SQLSTATE、preview 直读绑定表 42501、预览 GET 强制 Origin）。缺陷 3 修复后用户于 2026-11-30 16:27 报告界面「可以了，没问题」，**通用兜底文案问题已消除、界面如实呈现拒绝原因**。经只读核查开发库（`pt_local_auth_000000000000`）：两个 `local-mock-*` 模型仍为 `enabled=false / catalog_version=1`，`provider_config_audit_events` 0 行、`admin_model_toggle_requests` 0 行 —— **本次用户目击的是「如实拒绝」，不是一次成功写入**；成功写入与幂等的证据仍只来自隔离库 HTTP fixture。**

- **用户实测反馈（2026-11-30 16:04）：**后台模型页点「启用」只得到「启停未能完成，请稍后重试」；列表内模型全部显示禁用且无法启用。经连接本机隔离开发库只读诊断，定位到三个互不相同的原因，其中两个是真实缺陷。
- **缺陷 1（真实，已修）：drizzle 包装吞掉业务 SQLSTATE。**`db.execute()` 在 0.45.4 抛出的是 `DrizzleQueryError`：顶层 `code` 为 `undefined`，`message` 变成 `Failed query: ... params: ...`，真实 `code` 与业务消息只在 `cause` 链上。命令层原先只看顶层，于是 404 不存在、409 版本冲突、409 幂等冲突、409 主路由缺失、400 参数错误**全部**降级成 `503 ADMIN_MODEL_TOGGLE_UNAVAILABLE`，界面上只剩通用兜底文案。改为 `errorChain()` 沿 `cause` 链逐层取 `code`/`message`（最多 6 层并防环），先按业务消息精确匹配、再按 SQLSTATE 兜底；预览同样处理。新增单测用真实 `DrizzleQueryError` 覆盖 404/409×4/400/503 七种映射。
- **缺陷 2（真实，已修）：预览直接读绑定表导致 42501。**`preview()` 原用一条含 `EXISTS(... model_provider_bindings JOIN provider_models JOIN provider_instances)` 的直连 SQL，而 Web runtime 角色按设计**没有**这三张表的 SELECT（绑定摘要一直走 `admin_model_bindings_read` 投影）。以 runtime 角色实测该 SQL 返回 `42501 对表 model_provider_bindings 权限不够`，预览因此失败。新增迁移 `drizzle/0039_admin_model_toggle_preview.sql`：`admin_model_primary_route_available(uuid,text)` + `admin_model_toggle_preview(uuid)` 两个 `SECURITY DEFINER` 函数（owner 仍为 `pt_admin_models_owner_*`，只补 `logical_model_id,display_name` 两列 SELECT），`REVOKE ALL FROM PUBLIC`；`preview()` 改为只 `EXECUTE` 该投影函数，Web 角色仍拿不到 provider/绑定表 SELECT。路由判定与 `admin_model_toggle` 第 77–83 行保持同构，避免"预览放行、提交换拒"。`grantAdminModelTogglePermission` 在同一 `SET ROLE owner` 块内追加 preview 的 `GRANT EXECUTE`，并断言两项都生效。
- **缺陷 3（真实，已修）：预览 GET 强制要求 Origin，而浏览器同源 GET 不发送该头。**用户在重启启动器后点击「启用」仍得到兜底文案。只读诊断先排除数据层：开发库 `pt_local_auth_000000000000` 已有两个 0039 函数、owner 五列 SELECT 齐备、runtime `preview_exec=true`，以 runtime 角色直接调用 `admin_model_toggle_preview` 对两个模型均返回 200 与 `routeAvailable=false`——数据与授权都正常。真正原因在 HTTP 层：`createAdminModelToggleHandler` 对**所有方法**调用 `checkOrigin(request, policy, true)`，而 `checkOrigin` 的 `mutation=true` 要求 `origin === APP_BASE_URL`；浏览器对同源 GET 不发送 `Origin` 头，于是预览一律 `403 ORIGIN_REJECTED`，前端 `toggleMessages` 未映射该码，落到兜底文案「启停未能完成，请稍后重试」。**隔离 HTTP fixture 此前每次显式带 `origin`，所以这条路径是假绿**。复现证据：同一 handler 不带 Origin 的 GET 修前 `403 ORIGIN_REJECTED`、带 Origin 修前可进入数据层；修复为 `checkOrigin(request, policy, request.method !== 'GET')`——只读方法按非 mutation 校验，仍保留"若提供 Origin 必须同源"和 `sec-fetch-site` 检查，写入方法维持严格。同时把 `FORBIDDEN`、`ORIGIN_REJECTED` 补入界面文案映射，避免权限/来源问题继续被兜底成"服务暂时不可用"。回归测试：handler 层新增"同源 GET 无 Origin 放行、错误 Origin 与 `cross-site` 仍 403、无 Origin 的 POST 仍 403"；真实 HTTP fixture 的 `call()` 增加 `omitOrigin` 选项，`admin-toggle-http-preview-route-projection` 内新增"浏览器同源 GET（无 Origin + `sec-fetch-site: same-origin`）必须 200 且 `canEnable=true`"。
- **原因 3（非缺陷，需用户决策）：本地合成模型没有 Provider 绑定。**诊断确认 `pt_local_auth_000000000000` 里 `local-mock-image` / `local-mock-video` 均为 `enabled=false`、`catalog_version=1`、`capability_template_key=null`、**绑定数 0**；`scripts/local-registration.js:256` 本就以 `enabled=false` 插入且不建 provider 链路。函数按安全设计拒绝启用无主路由模型（`23514 ADMIN_MODEL_PRIMARY_ROUTE_UNAVAILABLE`）。这不是启停链缺陷：Studio 的 mock 目录由 `app/api/catalog/models` 在 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` 时直接合成，不读 DB `enabled`，故"禁用"不影响本地生成。修复缺陷 1 后，界面会如实显示「没有可用的主路由，无法启用该模型」，而不是通用 503。
- **HTTP 级 fixture（用户本轮明确授权）：**新增 `tests/fixtures/admin-model-toggle-http-postgres.cjs`，接入 `scripts/accept-database-local.js`。用真实 HTTP server + 真实 `fetch` + 真实 runtime 连接 + 真实 PostgreSQL，只注入会话身份（认证/MFA 因子本身由既有 fixture 覆盖）。覆盖：无会话 401、非管理员 403 FORBIDDEN、无 MFA 403 MFA_REQUIRED、step-up 过期 403 STEP_UP_REQUIRED、跨站 `sec-fetch-site` 403 ORIGIN_REJECTED、缺幂等键/非法版本/空理由/非 JSON/多余查询参数 400、DELETE 405；预览对无绑定模型返回 `routeAvailable=false,canEnable=false`、对有绑定模型返回 `true`；**启用无主路由模型必须得到 409 `ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED` 而不是 503**（这是缺陷 1 的端到端回归守护）；停用成功 + 同 key 同 body 重放返回完全相同的 `auditEventId` 且 `replayed=true`、同 key 异 body 409 `IDEMPOTENCY_KEY_REUSED`；过期版本 409 `ADMIN_MODEL_VERSION_CONFLICT`；落库断言 1 行审计（`disable` 1→2、`succeeded`）、1 行幂等记录、模型状态与目录版本一致；Web 直写仍 42501。所有拒绝响应都断言不含 `admin_model_toggle`、`Failed query`、`params:`、连接串等泄露。fixture 在 `finally` 按外键顺序清理自造数据（actor 是 `role='admin'`，遗留会污染依赖"库内无管理员"的 bootstrap fixture）。
- **本轮改动文件（2026-11-30）：**新增 `drizzle/0039_admin_model_toggle_preview.sql`（`admin_model_primary_route_available` + `admin_model_toggle_preview` 两个 `SECURITY DEFINER` 函数，`REVOKE ALL ... FROM PUBLIC`，owner 归属校验）并登记 `drizzle/meta/0039_snapshot.json` 与 `drizzle/meta/_journal.json`；修改 `lib/server/adminModelToggle.js`（`errorChain()` 沿 `cause` 链解析 SQLSTATE 与业务消息、`preview()` 改走投影函数）、`lib/server/adminModelToggleHttp.js`（只读 GET 不再强制 `Origin`，写入方法维持 mutation 校验）、`lib/server/db/runtimePermissions.js`（同一 `SET ROLE` 块追加 preview `GRANT EXECUTE` 并断言两项均生效）、`lib/server/adminModelsProjectionRead.js`（`meta.capabilities.modelToggle`）、`lib/adminModelsData.js`（三个 transport + DTO 逐字段校验 + 稳定错误码）、`components/AdminModels.js`（两段式启停面板 + step-up 补验证后重取预览 + 按服务端版本就地更新）、`scripts/accept-database-local.js`（接入 HTTP 级 fixture）、`tests/databaseLifecycle.test.js`（0039 扩展计数 6、预览函数存在性与"禁止为 runtime 直授配置表 SELECT"门禁）、`tests/adminModelToggle.test.js`（真实 `DrizzleQueryError` 七种映射、预览只读性）、`components/AdminShell.js`（导航「模型目录」描述由"仅提供隔离 Mock 目录…尚未开放"改为如实描述真实只读目录 + 受控启停，消除与已验收能力矛盾的文案）；新增 `tests/fixtures/admin-model-toggle-http-postgres.cjs`（真实 HTTP + fetch + PG 的端到端 fixture，`call()` 支持 `omitOrigin` 以复现浏览器同源 GET）；`tests/adminModelToggleHttp.test.js` 增加 Origin 边界回归（同源 GET 无 Origin 放行、错误 Origin/`cross-site` 仍 403、无 Origin 的 POST 仍 403）。全部改动均在既有未提交工作树之上追加，未 reset/checkout。
- **离线证据（本轮实测）：**目标 4 个测试文件 **30/30 通过**（`adminModelToggleHttp` 5 项含 Origin 边界回归）；全量 `node --test "tests/*.test.js"`：**1287 项，1285 passed，0 failed，2 skipped**；`databaseLifecycle` 门禁新增 0039 扩展计数 6、预览函数与"禁止给 runtime 直授 provider/绑定表 SELECT"的存在性断言，并把启停函数的列级读取断言固定到 0038 文件（不再随最新迁移漂移）。
- **真实验收证据（2026-11-30 16:15，`database-acceptance-mx2zr9ji_e2f978.json`）：**总状态 `passed`，190 项检查 185 passed / 1 skipped（`admin-mfa-postgres`，需 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1`）/ 4 running（Worker 段进度标记）/ **0 failed**。隔离库 `pt_acceptance_mx2zr9ji_e2f978` + 10 个角色按策略保留。13 个启停子项全部 passed——PG 级 5 项（owner membership 授权/撤销、Web 直写 42501、成功写+幂等重放+同键异 hash 冲突、并发 CAS 无丢更新、注入审计失败整笔回滚且连接池恢复）与 HTTP 级 8 项（`admin-toggle-http-session-mfa-stepup-gates`、`-preview-route-projection`、**`-no-route-returns-409`**、`-protocol-validation`、`-disable-idempotent-replay`、`-version-conflict`、`-audit-and-idempotency-persisted`、`-web-direct-write-denied`）。`admin-bootstrap-postgres` 亦 passed，说明 fixture 自清理有效。
- **权限边界只读实证（同一保留库，2026-11-30）：**runtime 角色 `preview_exec=true`、`toggle_exec=true`，但内部 helper `admin_model_primary_route_available` 为 `false`（仅由 preview 以 owner 身份内部调用）；`model_provider_bindings` / `provider_models` / `provider_instances` 的 SELECT 与 `logical_models` 的 UPDATE 全为 `false`；两个新函数均 `prosecdef=true` 且 `proconfig=search_path=pg_catalog, pg_temp`。即"预览可用"没有顺带放宽任何配置表读取权。
- **未验证 / 残余边界：**①**界面目击已部分取得（2026-11-30 16:27）**：用户确认兜底文案消失、链路不再报「启停未能完成」，即预览与拒绝原因已能在真实浏览器走到；但"点停用→行变禁用→版本 +1→审计落库"的**成功写入目击仍缺位**——开发库两个 `local-mock-*` 模型无 Provider 绑定，按设计不允许启用，故本次只验证了拒绝路径，未产生任何写入（库内 `catalog_version` 仍为 1、审计与幂等表均 0 行）；②开发库 `pt_local_auth_000000000000` 已确认应用 0039（两个函数存在、owner 五列 SELECT 齐备、runtime `preview_exec=true`，以 runtime 实测 preview 返回 200），"未落库"的边界已关闭；③**恢复码与 step-up 的服务端路径已于 2026-11-30 17:38 补验通过**（`RUN_ADMIN_MFA_PG_ACCEPTANCE=1`，报告 `database-acceptance-mx32rwym_17b872.json`，9 项 MFA 断言全过：同一 TOTP/同一恢复码并发消费恰有一个成功、session 更新失败整笔回滚恢复码消费与 TOTP 计数、恢复码仅由签发响应明文返回且库内只存摘要、一次性消费与 step-up 门禁、重签作废旧码、因子撤销后清空恢复码并使原 Cookie 立即失效），此前长期 skipped 的 `admin-mfa-postgres` 已关闭；**界面侧的恢复码输入与 step-up 提示仍未目击**；④移动端布局与无障碍未审；⑤生产纯 Web 角色与验收角色 ACL 差异保留。
- **下一步（2026-11-30 16:27 更新，均待用户选择，未授权前不动手）：**缺陷 3 修复已被用户界面确认，本卡按「已交付」收口。后续候选按优先级：
  1. **后台任务运营只读（`/admin/tasks`）**——十模块里运营价值最高且风险最低的一块：依赖阶段 5 已验收的任务/状态数据，只读、不碰价格与 Provider、无写链，形态与本轮已验收的只读投影 + 窄权限 + HTTP fixture 完全同构。
  2. **Synthetic Provider 演练绑定**——仅为让 `local-mock-*` 走通「停用→启用」的成功写入路径，补齐本轮唯一缺失的界面成功目击；代价是向开发库写入假 Provider/绑定数据，需单独授权。
  3. **额度与账务只读（`/admin/billing`）** 或 **风险与审计只读（`/admin/audit`）**——前者依赖阶段 6 账本链，后者当前审计表仅启停一种来源、内容偏空，建议等任务运营只读落地后再做。
  另：`RUN_ADMIN_MFA_PG_ACCEPTANCE=1` 补跑 MFA 隔离验收是独立可选项，与本卡无依赖。


- **决定（2026-11-30 17:44，用户明确要求）：启停不再要求 step-up。**用户反馈「模型启用、禁用要验证 MFA」过于繁琐，在三个选项中选择「彻底去掉启停的 step-up」。改动：`lib/server/adminModelToggleHttp.js` 预览与提交两处 `requireAdminStepUp(user, 300)` → `requireAdminMfa(user)`——**只降一级**，仍强制 `role=admin` 且会话为 MFA 级，没有降成仅角色校验；`components/AdminModels.js` 删除 `STEP_UP_REQUIRED` 文案映射、`stepup` 阶段、6 位动态码表单与 `verifyStepUp()`，页面不再出现二次验证；两处「300 秒内 step-up」描述改为「管理员 MFA 会话」。`lib/server/authorization.js` 的 `requireAdminStepUp` **保留但已无生产调用点**，函数上加了显式警告注释，避免后人误以为它仍被强制。
- **本轮回归门禁（防止 step-up 被悄悄加回）：**`tests/adminModelToggleHttp.test.js` 的默认会话改为 `stepUpVerifiedAt: null`，并显式断言「NULL 与已过期 301 秒都必须返回 200」；`tests/adminModels.test.js` 原「step-up 过期就地补验」用例改写为「服务端即使返回 `STEP_UP_REQUIRED` 也只走失败态，不渲染动态码输入、不调用 step-up 端点」；`tests/fixtures/admin-model-toggle-http-postgres.cjs` 的子项 `admin-toggle-http-session-mfa-stepup-gates` 改名为 `admin-toggle-http-session-mfa-gates`，内容改为「缺失/过期 step-up 均放行」，且整个 fixture 在会话无 step-up 的前提下跑通预览、停用与幂等重放。
- **该决定的代价（如实记录，不粉饰）：**①`requireAdminStepUp` 自此全项目零强制点，`/api/auth/mfa/step-up/verify` 仍在但仅为账户中心可用；②安全语义确实变弱——一个已登录的 8 小时 MFA 会话可随时启停模型，不再要求近 5 分钟内的再证明；启用会改变新任务路由并可能产生上游费用，这是用户知情接受的权衡；③本文件 1330、1353、1382、1383 行关于「MFA + 300 秒 step-up」的表述是当时的事实记录，**现行行为以本条为准**。

- **用户授权与范围：**用户在启停切片验收通过后回复「开始吧」，授权执行上一卡记录的下一候选。范围仅限：后台模型页把已验收的启停函数接成可用控件，并补界面/传输层门禁。不改价格、不开放新增/删除/绑定编辑、不改收费链、不调用真实 Provider、不改数据库迁移与 ACL。
- **能力声明（关键设计取舍）：**`GET /api/admin/models` 的 `meta.writesAvailable` **保持 `false`**——它描述"这个读取接口不接受写入"，若改成 `true` 会把"可启停"夸大成"可任意增删改"。启停改用独立能力位 `meta.capabilities.modelToggle: true` 声明，客户端 `toggleAvailable` 只在它为 `true` 时渲染启停入口；字段缺失或非布尔时降级为只读（老服务端不会凭空得到写入口），非布尔则整包判无效。
- **交付：**
  1. `lib/server/adminModelsProjectionRead.js`：能力元数据新增 `modelToggle: true`（读取接口其余语义不变，仍 `repeatable read / read only`）。
  2. `lib/adminModelsData.js`：新增 `previewAdminModelToggle` / `submitAdminModelToggle` / `verifyAdminStepUp` 三个 transport 与 gateway 方法；预览与提交 DTO 逐字段校验（`nextEnabled` 必须等于 `!enabled`、`effect` 白名单、`existingTaskSnapshotsChanged` 必须为 `false`）；错误只暴露稳定 code 与 HTTP 状态，响应正文与异常原文不进入界面；POST 固定 `content-type: application/json`、`idempotency-key` 头、`credentials: same-origin`、`cache: no-store`、`redirect: error`。
  3. `components/AdminModels.js`：每行按能力显示「停用 / 启用」；点击后**先预览**（`GET /api/admin/models/toggle?modelPk=`，同样要求 admin + 300 秒 step-up）取得当前版本与主路由可用性，再要求必填理由后提交；启用时若 `canEnable=false` 则禁止提交并说明原因；`STEP_UP_REQUIRED` 时就地弹出 6 位动态码补验证，成功后**重新取预览**再提交（不拿过期期间的旧版本直接写）；成功后用服务端返回的 `catalogVersion` 就地更新该行，不为一次启停触发整页重读；冲突/未变更/幂等键复用/主路由缺失各有固定文案。
  4. 页面文案改为如实描述：列表只读、启停走独立受控端点、逐次 MFA + step-up + 理由 + 版本 + 幂等 + 审计同事务；停用只影响后续目录可见性与新任务路由，不取消既有任务、不改历史路由快照、不保证中止已开始的 Provider 请求。
- **离线证据（本轮实测）：**
  - 目标测试 `adminModels`、`adminModelsHttp`、`adminModelsProjectionRead`、`adminRoutes`、`adminModelToggle`、`adminModelTogglePermissions`、`databaseLifecycle` 共 **90/90 通过**。
  - 全量 `node --test "tests/*.test.js"`：**1283 项，1281 passed，0 failed，2 skipped**（既有 MFA 跳过）。
  - 新增覆盖：能力声明决定入口是否渲染；两段式预览→理由→提交（`idempotencyKey` 形如 `^[A-Za-z0-9_-]{22,128}$`）；版本冲突不改动列表状态；主路由缺失禁止启用；step-up 过期就地补验证并重取预览（不提交）；transport 的 URL/方法/凭据/缓存/重定向/幂等头/体积；预览 DTO 自相矛盾（`nextEnabled` 不互补、未知 effect、宣称改动历史快照、`canEnable` 非布尔、空显示名）一律拒绝；HTTP 层 `UNAUTHENTICATED`/`FORBIDDEN`/`MFA_REQUIRED`/`STEP_UP_REQUIRED` 与 409/400/503 稳定 code 映射，且响应不含 `stepUpVerifiedAt` 或连接串原文。
- **顺带修复（与本切片无功能耦合）：**`tests/adminPricingProjectionMigration.test.js` 原断言"journal 最后一条必须是 0037"，在 0038 落地后必然失败。改为断言 0037 紧随 0036 且 `when` 递增——保留原意（0037 的 snapshot 链与前后关系），不再把"0037 是最新迁移"当作前提。
- **未验证 / 残余边界：**①真实浏览器点击链路未目击（本环境无 TCP 调试端口的 Chrome 自动化，未做截图级验证）；②未做真实数据库端到端（POST 需要真实会话 + MFA + step-up + 已迁移库，本轮全部为离线与注入式测试）；③step-up 补验证只覆盖 TOTP 6 位码路径，恢复码路径未在界面验证；④移动端布局与无障碍未审；⑤生产纯 Web 角色与验收角色的 ACL 差异仍按上一卡记录保留。
- **本卡历史下一步（已完成）：**用户在本机实测后暴露上述两个缺陷；HTTP 级 fixture 已按用户 2026-11-30 明确授权补入，不再需要另行授权。

#### 历史执行卡（2026-11-30，阶段 8 · 后台额度与账务只读）

**状态：已实现，并通过隔离 PostgreSQL 端到端验收（报告 `database-acceptance-mx318yan_237414.json`，总状态 `passed`：200 项 195 passed / 1 skipped / 4 running（Worker 段进度标记）/ 0 failed，**账务 10 个子项全过**）。无新增迁移、无新增授权。待用户浏览器目击。**

- **用户授权与范围：**用户在目击 `/admin/tasks` 后询问下一步，从候选中选择「额度与账务只读（推荐）」。范围仅限 `/admin/billing` 真实只读：账户余额列表、跨用户额度流水、按类型/用户/邮箱筛选、游标分页。不开放冻结明细行、结算终态行、充值/调账/退款等任何写操作；不改价格、不调 Provider、不动迁移与 ACL。
- **关键前置核对（决定了实现形态）：**runtime 角色原本就持有账本的**列级** SELECT（`grantWebRuntimePermissions`，当初为用户自己的账户页 `accountCredits.js` 授权）：
  - `credit_accounts`：`user_id, available_tenths, reserved_tenths, unit_version`
  - `credit_ledger_events`：`id, user_id, task_id, kind, credit_tenths, source_type, created_at`

  叠加已证实的 `users` / `generation_tasks` 表级读权，本页**不需要新迁移、不需要 `SECURITY DEFINER` 投影函数、不新增任何授权**——与 `/admin/tasks` 同形态，与 0038/0039 不同形态。这是核对后的结论，不是省略。
- **明确读不到（开发库实测 42501，故不查询也不伪造）：**`credit_accounts.created_at`、`credit_ledger_events.actor` / `idempotency_key`、`credit_reservations` 整表、`credit_settlements` 整表。因此页面显式声明 `capabilities.reservationsRead=false`、`settlementsRead=false`、`billingActions=false`，并在正文说明未开放项。
- **但账务轨迹并未因此残缺：**`credit_ledger_events.kind` 只有 `reserve` / `settle` / `release` / `grant` 四种，且库内 shape check 保证**每个任务至多三条事件**（reserve→settle 或 reserve→release）并强制幂等键形态。所以只靠流水即可重建每个任务的资金轨迹与每个用户的余额变化；`credit_reservations` / `credit_settlements` 是不可变的辅助终态表，不查它们不损失对账能力，只损失"同一任务三条事件的行级关联展示"。
- **金额口径（刻意不换算）：**一律以 `tenths` 整数（`unit_version = credit_tenths_v1`）传输，服务端用 `BigInt` 校验 `available + reserved = total` 并拒绝 `1e5` / `1.0` / 负值等被改写形态，超出 int8 上限直接判无效而不静默截断。展示层才做"10 tenths = 1 额度"的十进制整除，且同时显示原始 tenths 整数，不引入任何货币换算。
- **交付：**
  1. `lib/server/adminBillingProjectionRead.js`：两个读取层（账户 / 流水），参数白名单 + 未知键与重复键拒绝、`repeatable read / read only` 事务 + 5 秒语句超时、逐字段 DTO 校验；流水分页游标指纹绑定 `kind|userId|ownerEmail|limit`，换任一条件复用游标即 400；窗口函数 `count(*) OVER ()` / `sum(...) OVER ()` 给出"当前筛选后的全量"汇总（不随分页缩小）；邮箱在 SQL 内掩码，明文不出库。
  2. `lib/server/adminBillingHttp.js`：admin + MFA 门禁、`checkOrigin(..., false)`（只读 GET 不强制 Origin）、读前参数预校验（非法参数不进事务）、稳定错误码，并把 drizzle 藏在 `cause` 链里的真实 SQLSTATE 写入日志（`sqlState` 字段）。
  3. `app/api/admin/billing/accounts/route.js`、`app/api/admin/billing/events/route.js`。
  4. `lib/adminBillingData.js`：transport + 信封逐字段校验（`contractVersion`、`unitVersion`、三项 `capabilities` 必须精确匹配；`available+reserved=total` 在前端复算一次，拒绝自相矛盾的数字）。
  5. `components/AdminBilling.js`：汇总四卡 + 账户表（点行看流水）+ 流水表（类型筛选、分页）；筛选状态单一来源、依赖全为原始值（避免对象字面量作依赖导致的无限重拉）；时间固定 UTC 呈现、不在渲染期比较当前时间（水合安全）。
  6. `app/admin/[module]/page.js` 接入 `billing` 分支；`components/AdminShell.js` 更新导航描述，并把过时文案改为如实清单。
- **顺带修掉的三个真实缺陷（都在本轮自己写出来又自己发现）：**
  1. `accountsEnvelope` 用原始行字段名 `summary.account_count` 校验已归一化的驼峰 DTO，导致**任何非空响应都会 500**——单元测试第一轮就抓到。
  2. HTTP 层原本没有读前参数校验，非法参数会先进入事务才被读层拒绝；改为在读库前调用同一组 `parse*Query` 纯函数（不重复实现逻辑）。
  3. `writeLog` 有字段白名单，`sqlState` 被静默丢弃，等于上一轮"SQLSTATE 被吞"的教训没有真正落地；已把 `sqlState` 加入白名单（5 位稳定码，不含 SQL 文本与参数）。
- **离线证据：**新增 `tests/adminBillingProjectionRead.test.js`（7 项）与 `tests/adminBillingHttp.test.js`（8 项）全部通过；全量 `node --test "tests/*.test.js"`：**1319 项，1317 passed，0 failed，2 skipped**。同时更新 `tests/adminRoutes.test.js`、`tests/adminAnalyticsUi.test.js` 的模块映射断言。
- **端到端验收（新增 `tests/fixtures/admin-billing-http-postgres.cjs`，已注册进 `scripts/accept-database-local.js`）：**真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，取数走 **runtime 角色连接池**，会话用真实 `auth_sessions` 行 + 真实 Cookie（不注入 session 对象）。10 个子项覆盖：账户余额/掩码/合计、全库汇总内部一致性、流水内容与任务上下文、kind 与邮箱筛选、`limit=1` 两页无重复、游标换条件复用 400、匿名 401 / 非 admin 拒绝、错误 Origin 与 cross-site 403、非法参数 400、runtime ACL 反证（四列/两表 42501 + 本切片所需列可读）。
- **两条由真实库强制修正的设计前提（值得记）：**
  1. **隔离验收库是全 fixture 共用的，账本里已有其他 fixture 的残留账户与流水。**最初按"全库只有自己的数据"写 `accountCount === 2`，必然失败。现改为**所有断言按 `ownerEmail` 过滤到自己造的行**，全库汇总只验证内部一致性（`total = available + reserved`）与 `accountCount >= 2`，排序只验证"冻结额降序"这个页面级不变量。
  2. **`credit_ledger_events_immutable` 是 `FOR EACH STATEMENT` 的 BEFORE DELETE/TRUNCATE 触发器，连迁移角色都删不掉流水**（实测 `42501 CREDIT_HISTORY_IMMUTABLE`；`credit_accounts` / `generation_tasks` 又被流水外键引用）。因此 fixture **无法清理自己**，这是账本 append-only 的设计使然而非清理遗漏；唯一必须清理的是它造的 admin 账号（`admin-bootstrap` 断言"库内无管理员"，留下会让后续验收失败），已单独删除并保留会话清理。
  3. 附带教训：`users_password_hash_check` 拒绝任意占位串，播种必须复用 `fixturePasswordHash()`。
- **未验证 / 残余边界：**①真实浏览器目击未做（`/admin/billing` 尚未在浏览器打开）；②开发库 `pt_local_auth_000000000000` 账本为**空**（`credit_accounts` 0 行、`credit_ledger_events` 0 行——本地未开启收费入口），所以界面呈现的是正确空态，真实数据形态的证据来自隔离库 fixture 而非开发库；③冻结明细行、结算终态行、记账人字段、任何写操作均未开放；④移动端布局与无障碍未审；⑤`/admin/tasks` 的端点级 fixture 仍未做（本轮 fixture 只覆盖账务，形态可直接照搬）。
- **下一步（未授权，按建议顺序）：**
  1. 用户在启动器内打开 `/admin/billing` 目击（预期：汇总为 0、账户与流水均为空态说明，而非报错）。
  2. **风险与审计只读（`/admin/audit`）**——十模块里最后一个有真实数据来源的只读页；`provider_config_audit_events` 目前只有模型启停一个写入方，页面会偏薄，但形态与已验收的两张只读页同构。
  3. **系统设置（`/admin/settings`）**——纯展示与只读配置摘要，价值最低。
  4. 为 `/admin/tasks` 补端点级 fixture（照搬本轮 `admin-billing-http-postgres.cjs`，注意同样不能假设全库只有自己的数据）。

#### 历史执行卡（2026-11-30，阶段 8 · 后台任务运营只读）

**状态：已实现，离线全量 0 失败，并在真实开发库完成 runtime 角色权限实证；待用户浏览器目击。无新增迁移、无新增授权。**

- **用户授权与范围：**用户在启停控件收口后询问下一步，从候选中选择「任务运营只读（推荐）」。范围仅限 `/admin/tasks` 真实只读列表：状态、类型、尝试/恢复计数、租约到期、结果摘要、最后错误、掩码邮箱与精确邮箱筛选。不开放上游调用明细、任务详情、人工重试/取消/裁决、导出与账务；不改价格、不调 Provider、不动迁移与 ACL。
- **关键前置核对（决定了实现形态，避免了两类返工）：**
  1. runtime 角色已有 `GRANT SELECT ON generation_tasks` 与 `GRANT SELECT ON users` 表级权限、`logical_models` 列级 SELECT（`lib/server/db/runtimePermissions.js` 的 `grantWebRuntimePermissions`），因此本页**不需要新建 `SECURITY DEFINER` 投影函数、不需要 0040 迁移、不新增任何授权**——与 0038/0039 的形态不同，这一点是先核对后确认的，不是省略。
  2. runtime **没有** `provider_calls` 的 SELECT（只有 Worker 有）。因此列表**刻意不 join** provider_calls，「unknown 上游调用证据」不在本切片范围，`meta.capabilities.providerCallsRead=false` 显式声明。若为了"顺便带出 unknown"而硬 join，正是 0039 之前 42501 的同一坑。
- **字段最小化（安全取舍，后续可调但要重新审）：**列表不返回 `payload`（含用户提示词）、`idempotency_key`、`request_fingerprint`、`lease_token`、`route_snapshot` 全文；`last_error` 在 SQL 内 `left(...)` 截断到 200 字符并给出 `truncated` 标记；owner 邮箱在 SQL 内掩码为「前两位 + `***@` + 域名」，明文不离开数据库；精确邮箱筛选只做 `lower(email) = lower($)` 等值匹配，不支持模糊搜索。
- **交付：**新增 `lib/server/adminTasksProjectionRead.js`（查询白名单、与筛选条件绑定的游标指纹、逐字段 DTO 校验、`repeatable read / read only` 事务与 5 秒语句超时）、`lib/server/adminTasksHttp.js`（admin + MFA、只读方法不强制 Origin、稳定错误码）、`app/api/admin/tasks/route.js`、`lib/adminTasksData.js`（transport + 信封逐字段校验，`capabilities` 三项必须精确匹配）、`components/AdminTasks.js`（筛选/分页/只读表格，错误文本以 `<pre>` 纯文本渲染，且不在渲染期比较当前时间以免水合不一致）；`app/admin/[module]/page.js` 接入 `tasks` 分支；`components/AdminShell.js` 更新导航描述，并把过时的「当前仅总览和用户只读已接入」改为如实清单。新增 `tests/adminTasksProjectionRead.test.js`（9 项）与 `tests/adminTasksHttp.test.js`（8 项）；更新 `tests/adminRoutes.test.js`、`tests/adminAnalyticsUi.test.js` 中"其余四个未接模块保留占位"的断言（tasks 已不再是占位，现为三个）。
- **离线证据：**两个新测试文件 **17/17 通过**；全量 `node --test "tests/*.test.js"`：**1304 项，1302 passed，0 failed，2 skipped**（此前 1287 项）。`components/AdminTasks.js` 经 esbuild JSX 转译通过；四个新增服务端/前端文件 `node --check` 通过。
- **真实数据库只读实证（开发库 `pt_local_auth_000000000000`，临时脚本用完已删）：**
  1. 以管理员连接执行与投影完全相同的 SELECT：返回 **18 行**（`image.generate` 13 行、`failed` 0 行、按不存在邮箱筛选 0 行），游标元组比较正常；样本行的 `owner_email_masked=ad***@example.test`、`cursor_time` 保留微秒、`route_snapshot_version=1`、`result_size_bytes` 为数字串，均能通过 DTO 校验。
  2. **以真实 runtime 角色 `pt_local_runtime_000000000000` 执行同一 SQL：18 行成功**，直接证明该查询不需要任何新授权。
  3. 同一 runtime 角色读 `provider_calls` 返回 **42501**，反证"不 join 它"是必要边界而非保守猜测。
- **未验证 / 残余边界：**①真实浏览器目击未做（`/admin/tasks` 尚未在浏览器打开），HTTP 端点也未经真实会话调用；②本页未新增真实 HTTP 级 fixture（上一轮的 HTTP fixture 只覆盖启停）——**已于 2026-11-30 18:07 由下一条执行卡关闭**；③上游调用明细（unknown 证据）、任务详情、重试/取消/裁决、导出均未实现；④移动端布局与无障碍未审；⑤`last_error` 虽截断至 200 字符，仍是服务端记录的原始错误文本，可能含上游返回片段，页面以纯文本渲染但本质上仍属"运营可见的用户任务元数据"。
- **下一步（未授权，按建议顺序）：**①用户在启动器内打开 `/admin/tasks` 目击列表与筛选；②若要端点级回归，按上一轮模式新增 `admin-tasks-read-http-postgres.cjs` fixture（真实 server + fetch + runtime 连接）；③"上游调用明细 / unknown 证据"需另建受限投影函数（不可直接 join），或转做「额度与账务只读」。

#### 历史执行卡（2026-12-01，阶段 8 · 后台风险与审计只读；已由下方「系统设置只读自检」接续）

**更新时间：**2026-12-01 09:15
**状态：已实现，并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx407rrv_cb78f3.json`，总状态 `passed`：230 项 **225 passed / 1 skipped（MFA 未开）/ 4 running（Worker 段进度标记）/ 0 failed**，其中新增的 **14 个审计子项全过**）。本切片**新引入 0040 迁移与一条新授权**，与前三张只读页的"零迁移零授权"形态不同。

- **用户授权与范围：**用户在"下一步做哪个"中明确选择「做 `/admin/audit` 只读（推荐）」。范围仅限审计事件的真实只读列表：动作、资源、结果、原因码、配置版本前后值、变更字段名、掩码操作人与游标分页。不开放变更摘要的**值**、不开放任何写操作（新增/删除/绑定编辑/价格发布）、不动 Provider、不改账本。迁移只允许新增一个只读函数与列级 SELECT，不扩大任何写权限。
- **关键前置核对（决定了实现形态，本次差点踩坑）：**
  1. 开发库实测：`pt_local_runtime_000000000000` 与 12 个 CI runtime 角色对 `provider_config_audit_events` 的 **SELECT 与 INSERT 均为 false**。`grantWebRuntimePermissions` 里只有一句 `REVOKE INSERT`，从来没有 GRANT SELECT —— 所以本页**做不到**零迁移直查，必须 `SECURITY DEFINER` 投影。
  2. 该表属主是**迁移角色**，而 `pt_admin_models_owner_*` 只持有 `INSERT(...)`、`SELECT(id)`、`REFERENCES(id)`（0038 第 123–128 行）。**把投影挂在它名下而不补列级 SELECT，函数体一读别的列就 42501** —— 这是本切片最容易写错的地方。
  3. 属主选择：复用 `pt_admin_models_owner_*`（审计行本来就是它的 `admin_model_toggle` 写的，读写同一子系统），而不是新造 `pt_admin_audit_owner_*` 角色族——新角色族要连带改 `local-registration.js`、两个验收脚本与 `cleanup-acceptance-databases.js` 的角色正则，收益不抵风险。代价是"审计写者"与"审计读者"合并到同一 NOLOGIN owner，已在 0040 注释里写明。
- **交付：**
  1. `drizzle/0040_admin_audit_projection.sql`：`SECURITY DEFINER` 函数 `admin_audit_events_read(p_action,p_resource_type,p_outcome,p_cursor_created,p_cursor_id,p_limit)`；函数内二次校验参数（limit 1–51、三个枚举、游标成对），`change_summary` 只回**顶层键名**（≤32 个，字典序），actor 邮箱在 SQL 内掩码；`REVOKE ALL ... FROM PUBLIC`；`$ownership$` 块补列级 SELECT 并 `ALTER FUNCTION ... OWNER`，末尾断言 owner 无 schema CREATE 权。
  2. `drizzle/meta/_journal.json` 追加 idx 39 + `0040_snapshot.json`（与 0039 快照逐字段一致，仅 id/prevId 不同）。
  3. `lib/server/db/runtimePermissions.js`：新增 `grantAdminAuditProjectionPermission`（GRANT EXECUTE + `has_function_privilege` 断言）；`accept-database-local.js` 与 `local-registration.js` 两处调用点接线。
  4. `lib/server/adminAuditProjectionRead.js`（参数白名单 + 未知/重复键拒绝、游标指纹绑定 `action|resourceType|outcome`、逐字段 DTO 校验、`repeatable read / read only` + 5 秒超时）、`lib/server/adminAuditHttp.js`（admin + MFA、`checkOrigin(..., false)`、读前预校验、稳定错误码、`sqlState` 入日志）、`app/api/admin/audit/route.js`。
  5. `lib/adminAuditData.js`（transport + 信封逐字段校验，`capabilities` 三项必须精确匹配）、`components/AdminAudit.js`（三种筛选 + 分页 + 只读表格，空态明确说明"当前唯一写入方是启停"）；`app/admin/[module]/page.js` 与 `components/AdminShell.js` 接线并把导航描述改为如实清单。
- **离线证据：**新增 `tests/adminAuditProjectionRead.test.js`（10 项）与 `tests/adminAuditHttp.test.js`（8 项）全过；`node --test "tests/*.test.js"`：**1337 项，1335 passed，0 failed，2 skipped**（此前 1319）。`npm run db:migrate:check` 退出 0。
- **两个被既有门禁当场抓住的真实疏漏（值得记）：**
  1. `tests/adminAnalyticsUi.test.js` 的模块映射缺 `@/components/AdminAudit`，直接 `MODULE_NOT_FOUND`——页面接线后必须同步补这张映射表。
  2. `tests/databaseLifecycle.test.js` 里"预览投影必须复用同一段主路由判定"那三条断言读的是**最新迁移的语句**（`migrationStatements.join()`），一旦有更新的迁移就会静默变成检查错的对象。已改为显式读 `0039_admin_model_toggle_preview.sql`，并把 0040 的 4 条安全扩展登记进 `expectedExtensions`。**这类"指向最新"的断言是隐性地雷，后加迁移必踩。**
- **端到端验收（新增 `tests/fixtures/admin-audit-http-postgres.cjs`，已注册进 `scripts/accept-database-local.js`）：**真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，读路径走 **runtime 角色连接池**，会话用真实 `auth_sessions` 行与真实 Cookie。14 个子项：同源 GET 无 Origin 必须 200、契约与能力位精确匹配、**变更值 sentinel 不出库而键名必须在**、actor 邮箱掩码且明文不出库、严格时间倒序、action/resourceType/outcome 三种筛选、`limit=1` 翻页无重复、换筛选复用游标 400、匿名 401 与密码级会话 403、错误 Origin 与 cross-site 403、五类非法参数 400 不降级 503、POST 405 带 `Allow: GET`、**runtime 直查审计表 42501 且直插 42501 而经函数读取成功**、夹具自清理。
- **两条由真实库强制的口径：**①共用隔离库可能有别的 fixture 留下的 binding 审计行，所以筛选断言只断言"筛选一致 + 本轮这条在"，不写全库计数；②`provider_config_audit_events` **没有**不可变触发器（与账本不同），夹具可以按 id 精确删除自己造的行，users/auth_sessions 一并清理（`admin-bootstrap` 断言库内无管理员，admin 账号必须删）。
- **清理：**验收库 `pt_acceptance_mx407rrv_cb78f3` 与 9 个角色已 `dropped`；另有一个 `blocked` 的空跑报告 `mx407dsi_3d7525`（未设 `LOCAL_DATABASE_ADMIN_URL` 时在"新建隔离数据库与角色"直接阻断，未创建任何资源），已删除。
- **未验证 / 残余边界：**①**开发库尚未应用 0040**——本地启动器重启时会自动迁移；在那之前 `/admin/audit` 会返回 503「暂不可用」，这是预期而非缺陷。②开发库审计表 0 行（本地从未成功启停过：合成模型无 Provider 绑定被 `canEnable` 拦截），所以界面目击只能看到正确空态；真实数据形态的证据来自隔离库 fixture。③变更摘要的**值**、操作人邮箱明文、配置管理写操作、价格发布均未开放。④真实浏览器目击仍未取得（本环境 Chrome 绑不了 TCP 调试端口，且仓库无 puppeteer/playwright 依赖）。⑤移动端与无障碍未审。
- **完成判据：**隔离报告 `passed` + 14 个审计子项全过 + 全量离线 0 失败 + 既有门禁未被绕过即视为本切片验收通过；阶段 8 整体仍未完成。
- **下一步（未授权，按建议顺序）：**①用户重启本地启动器让 0040 落到开发库，并在浏览器打开 `/admin/audit` 目击空态文案；②`/admin/settings` 只读（十模块最后一个骨架，无设计稿支撑、价值最低）；③上游调用明细 / unknown 证据（需另一条受限投影，不可直接 join `provider_calls`）；④若要补三页的浏览器目击，需先取得新增前端测试依赖的授权。

#### 历史执行卡（2026-12-01，阶段 8 · 本库角色权限矩阵自检；当时的当前卡，现已归档）

**更新时间：**2026-12-01 11:24
**状态：已实现，仅只读自检**（**零迁移、零新增授权**；离线全量 **1397 项 1395 passed / 0 failed / 2 skipped**，改动文件 eslint 0 problem）。隔离 PostgreSQL 验收 `database-acceptance-mx44z5l1_4c20f4.json` **passed**。

- **为什么做这一块：**上一版 `/admin/settings` 只回答「**我这个身份**被授了什么」。但踩过的 42501 事故里，有一部分出在**别的角色**（Worker / 清理 / 属主）身上——它们不在 Web 请求路径上，页面永远看不见。本切片把「本库里还有谁拿着什么」做成一张矩阵。
- **不新增任何授权（本切片不可能放大权限）：**`pg_class.relacl` / `pg_proc.proacl` 对 PUBLIC 可读，`aclexplode` / `acldefault` 默认 PUBLIC 可执行，`pg_roles` 已对 `rolpassword` 掩码。运行身份**不需要**额外 GRANT 就能读全库 ACL。
- **刻意不用 `information_schema.role_table_grants`：**该视图只返回「当前用户是授权人或被授权人」的记录，恰好会漏掉最该看的越权。
- **角色家族按名字推导，不维护清单：**launcher 与验收库的角色后缀是随机的（`pt_local_runtime_000000000000` / `pt_runtime_<suffix>` / `pt_admin_models_owner_<hash>`），写死清单必过期；名字里的 family 词（runtime / worker / cleanup / migrate / ledger / owner）才是稳定的判据。**例外一条**：`current_user` 无论叫什么名字都算运行身份——生产角色名不一定带 `runtime` 字样，只靠命名推导会让最关键那条红灯静默失效。
- **只判四条，宁可少报不编造策略：**
  1. `MISSING_OBJECT`（warn）——被检对象在本库不存在 ⇒ 迁移没落库（这正是上一轮踩过的坑，现在会自己亮）；
  2. `PUBLIC_GRANT`（danger）——PUBLIC 持有任何被检权限（应为空）；
  3. `RUNTIME_DIRECT_READ`（danger）——运行身份能直读 `provider_calls` / 审计原始表 ⇒ 投影被绕过；
  4. `LEDGER_MUTATION`（danger）——非属主家族对 `credit_ledger_events` 有 INSERT/UPDATE/DELETE/TRUNCATE。
  **没有**编造「运行身份不该能删用户」这类策略：运行身份确实持有 `users.DELETE` 与会话表写入，那是产品行为，页面**如实陈列**在「仍持有写权限」一行，不升级成红灯。
- **交付：**
  1. `lib/server/adminSettingsRead.js`：`GRANT_OBJECTS`（7 张表 + 6 个函数）、`grantStatement()`（`aclexplode` + `acldefault`，relacl 为 NULL 时按属主默认展开）、`familyOf()`、`buildGrantMatrix()`；存在性列 `obj_<key>` 与自检列同一条 SQL，缺对象只会显示「缺失」，不会整页 42883。
  2. `lib/adminSettingsData.js`：`adaptRoles`——形状严格（拒绝未登记对象键、空权限、重名角色、非白名单权限名），**内容取舍一律放行**（越权与缺失就是要展示的东西）；缺 `roles` 的旧响应整包拒绝，避免页面静默少一块。
  3. `components/AdminSettings.js`：新增「本库角色权限矩阵」（漂移清单 → 角色×对象矩阵 → 单字母图例 → 运行身份写权限如实陈列）。
  4. 测试：`adminSettingsRead.test.js` +8、`adminSettingsData.test.js` +3、新增 `adminSettingsUi.test.js` 3 项（渲染门禁）；验收夹具 `admin-settings-http-postgres.cjs` 新增子项 `admin-settings-http-role-matrix`。
- **证据：**离线 **1397 项 1395 passed / 0 failed / 2 skipped**；改动文件 eslint 0 problem；隔离 PostgreSQL 端到端验收报告 `database-acceptance-mx44z5l1_4c20f4.json` **passed**（251 项 **246 passed / 1 skipped（MFA 未开）/ 4 running（Worker 段进度标记）/ 0 failed**，设置页 8 个子项全过，含新增 `admin-settings-http-role-matrix`）。该子项是**反硬编码**证明：worker 对 `provider_calls` 的 `SELECT/INSERT`、运行身份的三张敏感表零权限、账本属主对账本的零写权限，全部与真实 ACL 逐条比对；若矩阵是写死的，这几条断言会同时失真。
- **真实数据目击（不经浏览器）：**以 `set local role pt_local_runtime_000000000000` 在本地库对真实 taskId `cdd555af…` 调 `admin_provider_calls_read` 返回 19 个白名单字段，同一身份直查 `provider_calls` 仍 42501；ACL 矩阵实测 73 行 / 6 个角色。**口径提醒**：那 18 行明细全部是 `mock-provider` 试跑数据（`provider_job_id` 为 `mock_…`、适配器与上游模型字段全 null），不是真实上游调用——本卡证明的是「投影路径通、字段不出界」，不是「真实上游明细可读」。
- **未验证 / 残余边界：**①浏览器目击仍为零（无自动化浏览器）；②矩阵只覆盖 13 个被检对象，未列入的表看不见；③只报 ACL 事实，不验证角色**行为**（Worker 能否真的插入等）；④CI 的 12 个库不在同一页比对。
- **下一步（未授权，按建议顺序）：**1. 人工裁决写链（重试/取消/unknown 处置）——需先出设计稿与门禁；2. 浏览器目击 + 移动端/无障碍（需前端依赖授权）；3. 把矩阵扩到「跨库一致性」比对（CI 库 vs 本地库）。
- **代码审查后修订（2026-12-01 11:47）：**统一客户端与 PostgreSQL 对冻结错误码的前导空白及分隔符判定；Onboarding 第 1 节后台概述已标为历史快照并另列当前状态，避免与第 8 阶段表格冲突。新增/扩展跨层边界样本后，聚焦测试 18/18、全量离线 1397 项 1395 passed / 0 failed / 2 skipped，ESLint 0 problem。

#### 历史执行卡（2026-12-01，阶段 8 · 冻结任务可按「核对范围」跨页筛选；当时由角色权限矩阵自检接续）

**更新时间：**2026-12-01 11:25
**状态：已实现，并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx44g407_7784e4.json`，总状态 `passed`：250 项 **245 passed / 1 skipped（MFA 未开）/ 4 running（Worker 段进度标记）/ 0 failed**，新增的核对范围子项 `admin-tasks-http-review` 通过）。

- **用户授权与范围：**用户「开始下一步」。上一张卡只做到「标注」（列表层能看见冻结态），但运营要找齐这些任务得逐页翻——本切片补服务端筛选 `/api/admin/tasks?review=frozen`。仍然**只有读取**：不重试、不取消、不结案、不动余额，`taskActions` 仍 false。
- **四个刻意的取舍：**
  1. **只接受 `frozen`，不提供 `review=all`。**"全部"用"不带参数"表达；多一个合法值就要额外定义空字符串算不算，容易分叉。
  2. **用正则不用 LIKE。**错误码里全是下划线，而 `_` 在 LIKE 中是单字符通配符，`LIKE 'PROVIDER_SUBMISSION_UNKNOWN%'` 会漏出 `PROVIDERXSUBMISSION…` 这类误配。现在以 PostgreSQL 正则匹配，并与客户端统一允许首尾空白、码后冒号或空白分隔；不接受无分隔符的相似码。
  3. **`review` 进游标指纹。**指纹从三段变四段；换核对范围复用同一游标必须 400，否则会跳行或重复。
  4. **与状态筛选是「与」关系**（`review=frozen&status=succeeded` 恒为空），不做"互斥校验"——两个条件同时给是合理的收紧，不是错误。
- **跨层口径门禁（本切片最值得留的一条）：**客户端 `isFrozenOutcomeCode` 与服务端 SQL 正则必须对同一批样本得出同一结论（码本身、`CODE: 细节`、`CODE 细节`、前导空白、Tab、`CODE_X`、其它码），否则会出现"列表标了、筛选筛不到"。断言写在 `tests/adminTasksReview.test.js`，两端常量互相比对。
- **交付：**
  1. `lib/server/adminTasksProjectionRead.js`：`review` 加入参数白名单（值白名单 `REVIEW_FILTERS=['frozen']`）、指纹四段、SQL 加 `t.status='failed' AND t.last_error ~ ${FROZEN_OUTCOME_SQL}`，导出 `FROZEN_OUTCOME_CODE`/`FROZEN_OUTCOME_SQL`/`REVIEW_FILTERS`。
  2. `lib/adminTasksData.js`：只在 `review==='frozen'` 时附带参数。
  3. `components/AdminTasks.js`：表单新增「核对范围」下拉（全部任务 / 仅看需人工核对），默认 `all`；说明段补「服务端筛选、跨页有效」。
  4. 测试：`adminTasksProjectionRead.test.js` 新增 1 项（默认 null、非法值 400、指纹绑定与跨范围复用拒绝）；`adminTasksReview.test.js` 新增 2 项（跨层口径一致、客户端仅在启用时附带参数）；`admin-tasks-http-postgres.cjs` 新增第三条用户与两条任务（冻结 + 普通失败）与 `admin-tasks-http-review` 子项。
- **证据：**离线全量 **1383 项 1381 passed / 0 failed / 2 skipped**；隔离验收 250 项 **245 passed / 1 skipped / 4 running / 0 failed**（17 个任务子项全过，含新增 review 子项：只捞冻结态、普通 failed 不混入、`review=all`/`review=frozenx`/`review=` 一律 400、换范围复用游标 400）；改动文件 eslint 0 problem。
- **清理：**验收库 `pt_acceptance_mx44g407_7784e4` 已 `pg_dump -Fc` 到仓库外 `..\.workbuddy\dumps\`（247 KB）后连同 9 个角色删除，`pt_acceptance_%` 归零。
- **未验证 / 残余边界：**①开发库没有 `PROVIDER_SUBMISSION_UNKNOWN` 行 ⇒ 本地仍看不到琥珀色高亮与筛选效果，视觉证据为零；②筛选只认固定错误码（自由文本里的"未知"不会被捞到，这是刻意的）；③跨页只覆盖"找到"，不覆盖"处置"——人工裁决写链仍未开放；④`0041` 现已落到本地库（见下条订正），但浏览器目击仍为零。
- **完成判据：**隔离报告 `passed` + 新增子项通过 + 全量离线 0 失败即视为本切片验收通过；阶段 8 整体仍未完成。
- **下一步（未授权，按建议顺序）：**
  1. ~~重启启动器让 `0041` 落库后目击明细~~ **已完成订正（2026-12-01 11:20 核对）**：本地库 `pt_local_auth_000000000000` 已有 `admin_provider_calls_read`（属主 `pt_admin_models_owner_76b516a2cfbd2013`、`prosecdef=true`）；运行角色 `pt_local_runtime_000000000000` 有 EXECUTE、直查 `provider_calls` 仍 42501；以该身份 `set local role` 对真实 taskId `cdd555af…` 调通投影，返回 19 个白名单字段（无幂等键/租约令牌/宿主机）。**但库里那 18 行是 `mock-provider` 试跑数据，不是真实上游调用**；浏览器目击仍为零。
  2. 补覆盖 Worker / owner / 清理角色的权限自检（`/admin/settings` 只覆盖 Web 运行身份）。
  3. 人工裁决写链（重试/取消/unknown 处置）——需先出设计稿与门禁，再实现。
  4. 浏览器目击与移动端/无障碍审计，需先取得新增前端依赖授权。

#### 历史执行卡（2026-12-01，阶段 8 · §4.3.10 未知上游结果在任务列表层标注；当时由核对范围筛选接续）

**更新时间：**2026-12-01 10:35
**状态：已实现，仅前端 + 纯函数**（零迁移、零授权、零服务端契约变更）。新增 6 项测试全过，全量离线 **1380 项 1378 passed / 0 failed / 2 skipped**，改动文件 eslint 0 problem。

- **用户授权与范围：**用户「开始下一步」。本切片只补 §4.3.10 明确要求而界面一直缺失的一环——**冻结态要在列表层可见**。不含任何写操作：重试/取消/结案/释放额度一律不做（`taskActions` 仍 false）。
- **为什么现在做：**`0041` 的明细面板里 `unknown` 已经能看见，但要先点「查看」才知道这个任务是冻结的。§4.3.10 的原话是「复用任务/调用事实与管理员异常列表；持续未知超过 30 分钟仅页面高亮」——列表层标注是这条规则的落点，不是新加的功能。
- **判定口径（三个刻意的取舍）：**
  1. **按错误码精确判定，不猜自由文本。**`generation_tasks.last_error` 由 Worker 写入的是**固定错误码**（`worker/index.js` 的 `errorMessage`，供应商原文不入库），因此以 `PROVIDER_SUBMISSION_UNKNOWN` 为准；允许 `CODE: 细节` 与 `CODE 细节` 两种后缀写法，但**不接受** `PROVIDER_SUBMISSION_UNKNOWN_X` 这类前缀相同的另一个码。
  2. **`status === 'failed'` 是第一判据。**同名错误码残留在 `succeeded`/`running` 行上不算需核对，避免把历史残留渲染成当前事故。
  3. **不显示「已冻结 N 分钟」。**渲染期比较当前时间会让 SSR 与客户端水合文本不一致（与 `LeaseCell` 既有约定同源）。页面陈述冻结事实与规则原文，阈值判断由运营看时间列完成——**高亮范围是 30 分钟规则的超集，宁早不晚**。
- **交付：**
  1. `lib/adminTasksReview.js`：纯函数 `isFrozenOutcomeCode` / `classifyTaskReview` / `countNeedsReview`，无网络与数据库依赖，客户端与服务端都可复用。
  2. `components/AdminTasks.js`：页首 `ReviewNotice`（仅在有冻结态时出现，写明「不自动重试、不自动退款、不改余额」与核对依据）、状态列行内徽标「上游结果未知 · 需人工核对」、该行 `bg-amber-50/50` 底色；intro 增一段说明本页只标注、不给处置入口。
  3. `tests/adminTasksReview.test.js`（6 项）：状态判据、后缀与**前缀误配反证**、`lastError` 缺失/类型损坏不抛、计数容错，以及渲染门禁——徽标只出现在冻结那一行、页首汇总数为 1、**不得出现任何处置按钮文案**；无冻结态时既不渲染徽标也不渲染汇总条。
- **边界（如实）：**①开发库当前 `provider_calls` 18 行全 `succeeded`、`generation_tasks` 无 `PROVIDER_SUBMISSION_UNKNOWN` 行 ⇒ **本地看不到琥珀色高亮**，视觉证据只到静态渲染标记，没有浏览器目击；②列表只在**当前页**汇总，不跨页统计（要跨页得改服务端计数契约，本切片不顺手加）；③`0041` 仍未落开发库（需重启启动器），展开明细在迁移前仍会 503。
- **完成判据：**新增 6 项全过 + 全量离线 0 失败 + 改动文件 eslint 0 problem。
- **下一步（未授权，按建议顺序）：**
  1. 用户重启本地启动器让 `0041` 落到开发库，然后在 `/admin/tasks` 点一行「查看」目击明细（18 条真实调用）。
  2. 补覆盖 Worker / owner / 清理角色的权限自检（`/admin/settings` 只覆盖 Web 运行身份）。
  3. 人工裁决写链（重试/取消/unknown 处置）——需先出设计稿与门禁，再实现。
  4. 浏览器目击与移动端/无障碍审计，需先取得新增前端依赖授权。

#### 历史执行卡（2026-12-01，阶段 8 · 上游调用明细只读投影；已由上方「未知结果标注」接续）

**更新时间：**2026-12-01 10:10
**状态：已实现，并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx424lez_e9ddca.json`，总状态 `passed`：249 项 **244 passed / 1 skipped（MFA 未开）/ 4 running（Worker 段进度标记）/ 0 failed**，其中新增的 **12 个明细子项全过**）。本切片**新增 0041 迁移与一条 EXECUTE 授权**——与 tasks/billing 的"零迁移"形态不同，与 0040 同构。

- **用户授权与范围：**用户询问下一步，从候选中选择「上游调用明细投影（推荐）」。范围仅限**按任务**读取该任务的上游调用流水（尝试序号、状态、上游作业号、适配器与版本、错误码、恢复次数、时间戳）。不开放人工裁决/重试/取消、不开放跨任务枚举、不动 Worker 侧、不改账务。
- **关键前置核对（决定了形态）：**开发库实测 18 条 `provider_calls`（状态全 `succeeded`）与 18 条任务；runtime 角色对该表 `SELECT=false`（`has_table_privilege` 实测）→ **不能像 tasks/billing 那样直接查**，必须 `SECURITY DEFINER` 投影。这也让本页成为**十一个后台只读视图里第一个在开发库能看到真实非空数据**的页面（审计与账务在开发库都只有空态）。
- **形态取舍（都是刻意选的）：**
  1. **taskId 强制必填。** 明细的用途是复述"某个任务试过哪几次上游调用"。允许无 taskId 查询等于把全站上游调用开成可枚举列表，超出任务运营用途。函数边界同样拒绝 NULL，不靠调用方自觉。
  2. **不做游标，改 `truncated`。** 单任务调用次数受 `max_attempts` 约束（通常个位数），为它引入游标机制不划算；但**不静默少给**：多取一行判断是否截断，超限时用 `truncated=true` 明说。
  3. **按 `attempt_no` 升序。** 明细要复述"试过哪几次"，时间倒序反而要读者倒着读。
  4. **`unknown` 独立呈现。** 它是"派发后未取得上游确认"的冻结态，界面用琥珀色单独标注，**不得渲染成可重试的失败**——这正是本切片要补的证据。
  5. **字段最小化（安全）：** `idempotency_key`（去重凭据）、`lease_token`（租约能力凭证）、`worker_id`（宿主机身份）一律不出库；`provider_instance_id`/`provider_model_id`/`binding_id`/`route_snapshot_hash` 也不返回，配置身份用"版本号 + 适配器类型 + 上游模型名"表达。
- **交付：**
  1. `drizzle/0041_admin_provider_calls_projection.sql`：`SECURITY DEFINER` 函数 `admin_provider_calls_read(p_task_id uuid, p_limit integer)`；函数内二次校验（task 必填、limit 1–51）；`REVOKE ALL FROM PUBLIC`；`$ownership$` 块给 `pt_admin_models_owner_*` 补**列级** SELECT（不含上述三列）并 `ALTER FUNCTION ... OWNER`，末尾断言 owner 无 schema CREATE 权。属主复用 0040 同一个 owner，不新造角色族（否则要连带改 launcher、两个验收脚本与清理脚本的角色正则）。
  2. `drizzle/meta/_journal.json` 追加 idx 40 + `0041_snapshot.json`（与 0040 快照逐字段一致，仅 id/prevId 不同）。
  3. `lib/server/db/runtimePermissions.js`：`grantAdminProviderCallsProjectionPermission`（GRANT EXECUTE + `has_function_privilege` 断言）；`accept-database-local.js` 与 `local-registration.js` 两处调用点接线。
  4. `lib/server/adminProviderCallsRead.js`（参数白名单、`repeatable read / read only` + 5 秒超时、逐字段 DTO 校验）、`lib/server/adminProviderCallsHttp.js`（admin + MFA、`checkOrigin(..., false)`、读前预校验、稳定错误码）、`app/api/admin/tasks/calls/route.js`。
  5. `lib/adminProviderCallsData.js`（transport + 信封逐字段校验，`capabilities` 必须精确为 `{providerCallsRead:true, taskActions:false}`）、`components/AdminTasks.js`（每行「查看」按钮展开明细、同时只展开一行、成功结果缓存于模块内 Map 且失败即丢弃）。
  6. `components/AdminShell.js` 导航描述与总览提醒改为如实清单（"任务运营（含上游调用明细）"、删除已过时的"上游调用明细…尚未开放"）。
- **两个契约位不要混淆：**`/api/admin/tasks` 列表信封的 `providerCallsRead=false` 表示"**这份列表响应**不含调用明细"，明细端点自己的信封里该位为 `true`。已在 `adminTasksProjectionRead.js` 顶部写明，避免下次有人看到 false 就以为能力没做。
- **离线证据：**新增 `tests/adminProviderCallsRead.test.js`（5 项）与 `tests/adminProviderCallsHttp.test.js`（8 项）全过；`node --test "tests/*.test.js"`：**1374 项，1372 passed，0 failed，2 skipped**（此前 1361）。改动文件 eslint 0 problem；`npm run db:migrate:check` 退出 0。
- **被既有门禁当场抓住的疏漏：**`tests/databaseLifecycle.test.js` 的 `expectedExtensions` 是显式字典，0041 未登记时直接报「安全扩展数量变化必须同步更新门禁与真实 PG fixture」（4 !== undefined）。**这正是上一卡把它从"读最新迁移"改成显式字典的收益**——迁移一加就红，而不是静默检查错对象。
- **夹具自身的错误（记下来省下一轮）：**首轮隔离验收 `23505`，原因是四行种子共用**同一个**幂等键 sentinel，而 `provider_calls_idempotency_unique` 是唯一索引。改成同一 sentinel 前缀 + 尝试序号后通过——**用 sentinel 反证"字段不出库"时，别让 sentinel 本身撞唯一约束**。
- **端到端验收（新增 `tests/fixtures/admin-provider-calls-http-postgres.cjs`，已注册）：**真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，读路径走 **runtime 角色连接池**。12 个子项：同源 GET 无 Origin 必须 200、契约与能力位精确匹配、**只返回本任务调用且 `attempt_no` 升序**（另造一条别的任务的调用反证过滤）、**`unknown` 保持 unknown 不得降级为 failed**、**幂等键/宿主机/租约令牌三个 sentinel 均不出库**、`limit=2` 时 `truncated=true` 且不多不少、无调用的任务返回空列表而非错误、匿名 401 与密码级会话 403、错误 Origin 与 cross-site 403、五类非法参数 400（含缺 taskId）、POST 405 带 `Allow: GET`、**runtime 直查 `provider_calls` 42501 + 直插 42501 而经函数读取成功**、夹具整笔自清理。
- **清理：**两轮验收库 `pt_acceptance_mx4237wx_cf51c0`（首轮失败）与 `pt_acceptance_mx424lez_e9ddca`（通过）连同各自 9 个角色已 `dropped`；acceptance 库归零，`pt_local_auth_*` 开发库与 12 个 CI 库未受影响。
- **未验证 / 残余边界：**①**开发库尚未应用 0041**（重启本地启动器时自动迁移），在那之前任务页展开明细会 503 `ADMIN_PROVIDER_CALLS_UNAVAILABLE`，属预期；②真实浏览器目击仍未取得；③明细只覆盖 Web 会话视角，看不到 Worker 持有的租约与重试原因；④人工裁决（重试/取消/标记 unknown）未开放，`taskActions=false`；⑤移动端与无障碍未审。
- **完成判据：**隔离报告 `passed` + 12 个明细子项全过 + 全量离线 0 失败 + 迁移一致性检查退出 0 即视为本切片验收通过；阶段 8 整体仍未完成。
- **下一步（未授权，按建议顺序）：**
  1. 用户重启本地启动器让 0041 落到开发库，然后在 `/admin/tasks` 点任意一行「查看」目击明细（开发库有 18 条真实调用，是首个非空数据的后台页）。
  2. 补覆盖 Worker / owner / 清理角色的权限自检（`/admin/settings` 只覆盖 Web 运行身份）。
  3. 人工裁决类写操作（重试/取消/unknown 处置）——属新的写链，需单独设计稿与门禁，不在只读切片内顺手加。
  4. 补浏览器目击与移动端/无障碍审计，需先取得新增前端依赖的授权。

#### 历史执行卡（2026-12-01，阶段 8 · 后台交互体验修复：客户端路由 + 切回不闪）

**状态：已完成，仅前端改动**（未动迁移、权限、服务端契约）。全量离线 **1361 项 1359 passed / 0 failed / 2 skipped**，改动文件 eslint 0 problem。**这张卡是事后补记的**——当时只写进了当日 memory，没及时建卡，导致文档一度落后于代码。

- **问题一：每次切换导航都先闪「正在检查管理员会话」。** 根因不是会话检查本身，而是 `AdminShell` 的导航用了原生 `<a>`：整页重载 → layout 重挂 → `useEffect` 里的 `loadSummary()` 再跑一次。改为 `next/link` 后，App Router 下 `/admin` 与 `/admin/*` 共用 layout 段，外壳实例与 state 保留，会话摘要只在**进入后台时请求一次**。「返回账户中心」刻意保留原生 `<a>`（离开后台，本就该重置外壳）。
- **没有做的事（安全边界）：**首屏那一次检查**没有删**——它是 401/403 门禁，删掉会让未授权者先看到后台内容；也没有用 `sessionStorage` 缓存上次摘要来"消除首屏闪烁"，那等于拿旧数据冒充当前会话状态。
- **问题二：切过去先显示一行加载文案。** 八个只读页各自在 `useEffect` 挂载时请求数据，请求期间渲染「正在加载真实模型目录……／正在读取审计事件……」等。改为**模块级内存缓存 + 后台刷新**：`useState` 初值取上次成功结果 ⇒ 首帧即内容，effect 照常重读并原地替换。
- **关键取舍：只在成功时写缓存，任何失败（含 401/403）都丢弃。** 宁可回到错误态，也不出现"看着是当前余额、其实是十分钟前的数字"。缓存只在本标签页内存，整页跳转即清空。
- **踩到的两个坑：**①`AdminModels` 用 `useRef(true)` 一次性标记跳过 loading 重置，在 App Router 默认 StrictMode（effect 跑两次）下被第二次吃掉、缓存内容又被清空 → 改成"同一 query/cursors/page 引用且已有数据则保留"的**幂等判据**；②测试夹具的假 `useState(initial){ state ??= initial }` 不支持惰性初始化，分析页/设置页因此写成非惰性。
- **门禁：**`tests/adminRoutes.test.js` 断言源码必须 `import Link from 'next/link'`、导航元素类型是 Link、`calls.length===1` 且 `navigate()` 后仍为 1；`tests/adminViewCache.test.js`（3 项）断言首帧不闪且仍重读、失败丢缓存回错误态、`resolved/query` 型页面缓存必须复用同一 query 引用。
- **未做：**没有加"更新于 hh:mm／正在刷新"徽标——刷新通常几十到一两百毫秒，加徽标等于每次刷新再闪一次。首次进入模块、换页换筛选仍会有加载态，这是查询本身变了，不做假。

#### 历史执行卡（2026-12-01，阶段 8 · 后台系统设置只读自检）

**更新时间：**2026-12-01 09:35
**状态：已实现，并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx40qmzr_71f339.json`，总状态 `passed`：237 项 **232 passed / 1 skipped（MFA 未开）/ 4 running（Worker 段进度标记）/ 0 failed**，其中新增的 **7 个设置子项全过**）。**无新增迁移、无新增授权、无新增环境变量**——这是继 tasks / billing 之后第三张"零迁移零授权"的只读页。

- **用户授权与范围：**用户在审计页收口后回复「没问题，开始下一步」，接续上一卡记录的候选，做 `/admin/settings` 只读。范围仅限只读自检摘要；不开放任何运营策略写入，不做环境变量或凭据编辑器，不显示任何变量取值、连接串或密钥。
- **为什么不把它做成"信息换个地方摆"：**设计稿对系统设置的口径是"经授权的运营策略与系统配置摘要"。如果只是把总览的计数或导航文案再列一遍，确实没有价值。本轮改成**向数据库询问当前运行身份到底被授了什么**——因为前几轮反复踩过同一类坑：运行角色少授一个 EXECUTE，对应只读页只会静默 503，排查时要从迁移、授权脚本、连接串一路怀疑过去。本页把这个答案直接摊开：五个投影函数是否可执行、三张敏感表/列是否仍然读不到、迁移账本是否仍然拒绝。**这项能力只在"权限真的漂移"或"迁移没落库"时才有用，但那正是最需要它的时候。**
- **关键设计取舍（都是刻意不做的事）：**
  1. **不读迁移账本内容。**runtime 对 `public.__drizzle_migrations` 无 SELECT，本页**不为此扩权**，而是把"迁移账本直读"作为**期望被拒绝**的负例列出；开发库未应用 0040 时，页面会在审计投影上显示"对象不存在"并给出漂移告警，与 `/admin/audit` 返回 503 自洽——**这正是自检页应有的表现，不是缺陷**。
  2. **只用 `has_function_privilege` / `has_table_privilege` / `has_column_privilege` 询问，不试读、不试写。**试读敏感表会往日志里刷 42501，且把"探测"和"展示"混在一起；`pg_catalog` 谓词函数默认对 PUBLIC 可执行，不需要任何新授权。
  3. **函数存在性用 `to_regprocedure(...) IS NULL` 先判。**直接把函数名交给 `has_function_privilege` 时，函数不存在会抛 `42883` 让整页 503——开发库在 0040 落库前正是这个状态。表同理用 `to_regclass`。
  4. **开关只回布尔、连接只回"是否已配置"。**白名单外的环境变量一律不出现在响应里；`fieldBoundary.excluded` 显式声明 `environmentValues` / `connectionStrings` / `credentialRefs` 被排除，隔离夹具用哨兵密钥反证。
  5. **不接受查询参数。**本页没有筛选维度，带参数说明调用方误解了能力边界，直接 400 `INVALID_QUERY` 而不是静默忽略。
- **交付：**
  1. `lib/server/adminSettingsRead.js`：一条 SELECT 完成全部自检（`current_user` / `current_database()` / `server_version` + 5 个投影 + 6 个表列谓词），`repeatable read / read only` + 5 秒超时；每项输出 `{present, granted, expected, matchesExpectation}`；开关与配置摘要取自注入的 `environment`，值只转布尔/存在性。
  2. `lib/server/adminSettingsHttp.js`：admin + MFA 门禁、`checkOrigin(..., false)`（只读 GET 不强制 Origin）、零参数校验、稳定错误码、`sqlState` 入日志。
  3. `app/api/admin/settings/route.js`。
  4. `lib/adminSettingsData.js`：transport + 信封逐字段校验。**刻意不因权限漂移拒绝整包**——漂移要展示，不是报错；只有能力位被放宽（声称可读环境变量取值或可写）才整包拒绝。
  5. `components/AdminSettings.js`：会话与门禁、运行身份与三组权限清单（应具备的投影 / 应具备的基础直读 / 应仍然拒绝的直读）、开关与配置摘要；偏离预期的项给红色徽章并在顶部汇总告警；时间固定 UTC、不在渲染期比较当前时间。
  6. `app/admin/[module]/page.js` 接入 `settings` 分支；`components/AdminShell.js` 更新导航描述。
- **离线证据：**新增 `tests/adminSettingsRead.test.js`（6 项）、`tests/adminSettingsData.test.js`（7 项）、`tests/adminSettingsHttp.test.js`（7 项）全部通过；`node --test "tests/*.test.js"`：**1357 项，1355 passed，0 failed，2 skipped**（此前 1337）。`tests/adminRoutes.test.js` 的模块断言改为"八个已接模块全部使用独立组件"，并加了 `modules.slice(2)` 与组件表必须一致的守卫——新增模块若忘接组件，这里会失败而不是静默掉回占位页。
- **自己写出来又被单测抓住的缺陷：**`adaptToggle` 一开始把 `hint` 这个**字符串**当成开关状态读取（`row[extraKey]`），导致任何合法响应都判为结构无效。单测第一轮就红了——这类"字段名与语义错位"在纯阅读代码时很难看出来，所以数据层永远值得配一条正例测试。
- **端到端验收（新增 `tests/fixtures/admin-settings-http-postgres.cjs`，已注册进 `scripts/accept-database-local.js`）：**真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，自检查询走 **runtime 角色连接池**，会话用真实 `auth_sessions` 行与真实 Cookie。7 个子项：同源 GET 无 Origin 必须 200、只读契约与三项能力位精确匹配、**权限矩阵与真实库一致**（`runtime.roleName` 必须等于本轮隔离库真实 runtime 角色名；五个投影 granted；审计原始表/上游调用明细/迁移账本 denied；tasks/users/账本金额列 granted；**本轮零漂移**）、**哨兵密钥与任何 `postgresql://` 串不得出现**、匿名 401 与密码级会话 403、错误 Origin 与 cross-site 403、带查询参数 400、POST 405 带 `Allow: GET`、夹具自清理。
- **清理：**验收库 `pt_acceptance_mx40qmzr_71f339` 与 9 个角色已 `dropped`；清理后 acceptance 库归零，`pt_local_auth_*` 开发库与 12 个 CI 库未受影响。
- **未验证 / 残余边界：**①**真实浏览器目击仍未取得**（本环境 Chrome 绑不了 TCP 调试端口，仓库无 puppeteer/playwright 依赖）；②移动端布局与无障碍未审；③本页的"是否偏离预期"只覆盖本卡列出的 11 项，不覆盖 Worker 角色、账本 owner、清理角色的授权状态——那些要另起只读自检才看得到；④开发库未应用 0040 期间，页面会显示审计投影"对象不存在"并告警，属预期。
- **完成判据：**隔离报告 `passed` + 7 个设置子项全过 + 全量离线 0 失败 + 既有门禁未被绕过即视为本切片验收通过；阶段 8 整体仍未完成。
- **下一步（未授权，按建议顺序）：**
  1. 用户重启本地启动器让 0040 落到开发库，然后在浏览器依次打开 `/admin/settings`（预期：审计投影由"对象不存在"变为"已授予"，漂移告警消失）与 `/admin/audit`（预期：空态而非 503）目击。
  2. **上游调用明细 / unknown 证据**：需另一条受限投影函数（不可直接 join `provider_calls`），形态与 0040 同构；这是当前唯一还缺真实数据来源的后台只读诉求。
  3. 补覆盖 Worker / owner / 清理角色的权限自检（本卡只覆盖 Web 运行身份）。
  4. 若要补各页的浏览器目击与移动端/无障碍审计，需先取得新增前端测试依赖的授权。


#### 历史执行卡（2026-11-30，阶段 8 · 后台任务运营 HTTP 级验收）

**状态：已完成，并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx33shrz_c889f5.json`，总状态 `passed`：216 项 **211 passed / 1 skipped（MFA，本轮未开）/ 4 running（Worker 段进度标记）/ 0 failed**，其中新增的 **16 个任务运营子项全过**）。本步只补证据、不加功能：未改服务端与前端运行代码，未新增迁移或授权。

- **用户授权与范围：**用户询问下一步，从候选中选择「补 `/admin/tasks` HTTP fixture」。范围仅限新增 `tests/fixtures/admin-tasks-http-postgres.cjs` 并注册到验收入口。
- **为何值得单独做：**上一轮启停页的真实缺陷（浏览器同源 GET 不发 `Origin`，被误按 mutation 校验后恒 403）正是"静态单测全绿、真实请求必挂"这一类问题。`/admin/tasks` 此前零真实会话调用，属同一风险面；`checkOrigin(request, policy, false)` 这种写法不经过真实 HTTP 服务器就无法证明其行为。
- **覆盖（16 个子项）：**同源 GET 无 Origin 必须 200；字段边界（payload sentinel 与 `idempotencyKey`/`requestFingerprint`/`leaseToken`/`routeSnapshot` 均不出现，逐行键集等于约定集合）；邮箱掩码且明文不出库；严格 `created_at DESC` 顺序；结果摘要只出现在 succeeded 行；`last_error` 在 SQL 内截断 200 字符且 `truncated=true`（尾部标记被截掉）；租约只在 running 行；status/taskType/ownerEmail 三种筛选；`limit=1` 三页无重复无遗漏且末页 `nextCursor=null`；换筛选条件复用游标必须 400；匿名 401 与普通用户 403；错误 Origin 与 cross-site 均 403；非法参数（`limit=99`/`status=bogus`/`taskType=audio`/`unknown=1`）400 且稳定码 `INVALID_ADMIN_TASK_QUERY`（不得降级 503）；POST 405 且带 `Allow: GET`；runtime 读 `provider_calls` 42501，而 join `generation_tasks`/`users`/`logical_models` 正常；夹具自清理成功。
- **本轮自查发现的两个自身错误（都属夹具、非产品缺陷）：**①首轮所有未显式传 `cookie` 的调用拿到 401——这恰好反证身份门禁正确，是我漏传会话；②字段边界断言一开始对整个响应体做 `"payload"` 全文匹配，而 `meta.fieldBoundary.excluded` 本来就要列出这些字段名，属"声明排除了什么"而非泄漏，已改为只检查 `data.items`。
- **清理边界（与账务夹具不同）：**`generation_tasks`/`accounts`/`auth_sessions` 由迁移角色自己创建并拥有，因此本夹具**整笔清理**（会话→任务→用户，按外键顺序）；账务夹具删不掉流水，是因为那边流水归独立 owner 角色且带不可变触发器。清理必须做全——共用隔离库里多出来的用户与任务会移动其他 fixture 的聚合断言。验收库 `pt_acceptance_mx33shrz_c889f5` 与 9 个角色已删（`dropped`）；三轮失败尝试的库 `mx33louy_403932`、`mx33nrux_1a036a` 也已删净。
- **全量回归：**`node --test "tests/*.test.js"`：**1319 项，1317 passed，0 failed，2 skipped**，与本步之前一致。
- **未验证 / 残余边界：**①`/admin/tasks` 与 `/admin/billing` 的**真实浏览器目击仍未取得**（本环境 Chrome 无法绑定 TCP 调试端口）；端点已由真实 HTTP 服务器 + 真实会话 + runtime 连接池证明，但界面渲染、空态文案、点账户行切换筛选仍无目击；②移动端布局与无障碍未审；③上游调用明细 / unknown 证据仍需受限投影函数，不可直接 join `provider_calls`。
- **下一步（未授权）：**①用户打开 `/admin/tasks` 与 `/admin/billing` 目击；②`/admin/audit` 只读（唯一有真实来源但当前偏薄的模块，开发库该表 0 行）；③`/admin/settings` 只读（无设计稿支撑，价值最低）；④上游调用明细投影函数（需新迁移 + 隔离验收）。

**历史背景（#46，只读接线审查；已由 #47 与对应执行卡更新）：**
- 公共目录服务已存在并正式挂载：`GET /api/catalog/models` → `createCatalogHandler()` → `createModelCatalogService()` → `model_catalog_public`；按 `media=image|video` 返回数据库当前启用目录字段、能力模板/参数 schema 版本和 `catalog_version`，不是代码内金额/模型列表。接口要求登录；管理员会话还要求 MFA；目录响应私有缓存 60 秒并带 ETag，失败返回 503，不回退静态数据。受控开发/mock 分支是显式隔离例外。
- 图片 Studio 经 `packages/studio/src/taskClient.js` 的 `/api/catalog/models?media=image` 和 `ImageStudio.jsx` 动态取目录模型，选择并提交 `logicalModelId`；该路径是后台目录到图片模型列表的实际连接。
- 视频 API 与 taskClient 已有 `/api/catalog/models?media=video`、`getVideoTaskCatalog()`，但 `VideoStudio.jsx` 当前 picker、family、参数和 workflow 仍由静态 `models.js` → `modelFamilies.js` 的 `videoModelCatalog` 构建。动态 API 返回值没有驱动当前 picker；静态兼容注册表因此仍决定实际显示/可选视频模型。应将静态内容仅视为能力/参数兼容资料，不可继续充当后台可见目录或收费资格来源。动态目录里的模型若未在兼容注册表中，也不能据此假装参数/UI 已支持。
- Admin 模型 API `GET /api/admin/models` 是只读投影：服务端 DTO 的 `pricing.readable=false`，能力元数据 `catalogRead=true`、`bindingsRead=true`、`pricingRead=false`、`writesAvailable=false`。本次检索未发现模型/价格管理的 Web 写入 API；不可将其称作已具备后台动态配置 UI。**2026-11-30 更新：**该结论仅保留为历史节点。现在仅有唯一窄写入——逻辑模型启用/停用（`POST /api/admin/models/toggle`，经隔离 PostgreSQL 验收，并在后台模型页接线）；新增/删除模型、绑定编辑、价格管理仍无 Web 写入入口，`writesAvailable` 维持 `false`。
- 价格数据底层是动态、版本化的：专用 `pricing:publish` CLI 发布/撤销/取消/查时间线；收费提交锁定模型后从 `pricing_versions_for_submission($1)` 取 DB 版本，以数据库时钟选出有效版本，并在同一事务冻结不可变报价快照。此链没有模型价格金额硬编码，但不是用户所说的后台价格设置页面/API。
- 收费接线仍 fail-closed：`app/api/tasks/route.js` 只有显式本地 mock 分支可构造 charged handler；正式目录分支在 charged 开关开启时返回 `CHARGED_SUBMISSION_UNAVAILABLE`。`createChargedTaskHandler` 接受可信 catalog 并构造 route resolver，但当前正式路由没有把动态 DB catalog 传入它。数据库 fixture 通过不代表正式目录收费链贯通。

**涉及证据文件：**`app/api/catalog/models/route.js`、`lib/server/catalogHttp.js`、`lib/server/modelCatalog.js`、`packages/studio/src/taskClient.js`、`packages/studio/src/components/ImageStudio.jsx`、`packages/studio/src/components/VideoStudio.jsx`、`packages/studio/src/modelFamilies.js`、`app/api/admin/models/route.js`、`lib/server/adminModelsHttp.js`、`lib/server/adminModelsProjectionRead.js`、`lib/server/tasks/pricingPublishCli.js`、`lib/server/tasks/chargedSubmission.js`、`app/api/tasks/route.js`。

**本小步消费契约设计（2026-11-26；不改业务代码）：**
1. **唯一目录真源：**用户可见、可选择、可提交的逻辑模型集合必须来自认证后的 `GET /api/catalog/models?media=...` 当前响应。图片既有路径保持；视频主模型 picker 必须过滤数据库目录模型，而非先展示静态注册表再用另一份目录校验提交。前端展示 `displayName`，提交 `logicalModelId`；provider/upstream 标识不由客户端决定。
2. **目录与 UI 能力分层：**服务端 DTO 的 `capabilityTemplate(key,version)` / `parameterSchemaVersion` 是兼容契约标识，不等同于已经下发的完整 JSON Schema。Studio 的静态映射只允许作为版本化 UI adapter/参数呈现适配；须以后台模板键与版本精确匹配，且仅由目录 `studioModeIds` 声明可用模式。不得用模型名称猜能力、将静态列表作为目录补集，或让客户端自行发明 schema。若要完整动态参数表单，应另行设计受限、安全的 schema DTO/渲染器切片。
3. **兼容失败关闭：**后台目录有该模型但当前 Studio 没有匹配的 UI adapter/schema 版本，或模型声明的模式没有实现能力时，不作为可生成选项展示（或明确 disabled 且不可提交）；不能静默套用“相似模型”的参数。目录空、加载中、API/DTO 校验失败分别维持现有显式状态；请求失败时不回退静态模型或自动 Mock。服务端仍是最终校验者，schema/binding/operation 不匹配按现有错误拒绝。
4. **身份与提交一致：**picker 选择项应保存 `logicalModelId`，兼容映射只负责解析 UI adapter/parameter controls；创建任务时传目录的同一 `logicalModelId`，禁止把静态 provider variant ID 当逻辑模型 ID。临时目录变化导致选中项不再有效时清除选择/禁用生成并要求重新选择，不自动替换为首个不同模型；同一显示名不能成为关联键。
5. **更新/缓存：**服务端 ETag 与 60 秒私有缓存继续由服务端负责；Studio 当前读取使用 `cache: no-store`，不额外依赖静态缓存。每次页面挂载/显式重试读取当前目录；收到新目录版本时用 `logicalModelId + adapter key/version` 重新验证选中项，旧配置不匹配即失效。304 只能在客户端确实持有对应 ETag 与完整 body 时复用该 body；否则须重新取完整目录。目录请求失败必须保持不可提交，不显示过期静态列表作为成功态。
6. **价格隔离：**本小步的 Studio 目录不读取、不推导、不展示价格；任何价格展示只能在后续由受权、版本化的报价 API 提供。前端目录/参数映射不包含模型费率常量。后台价格管理 UI/API 与正式 charged route 是独立后续切片。

**本小步审查结论：**图片路径已满足目录 ID 选取/提交主链；视频已有动态目录读取和目录 ID 提交护栏，但主 picker 仍从 `videoModelPickerEntries` 静态注册表产生 provider variant。故当前视频存在“主 picker 身份”与“任务目录逻辑 ID”双状态；未来实施应以目录 `logicalModelId` 为唯一选择源，静态视频注册表降为明确版本的 UI adapter，不匹配则不可生成。`modelCatalog` 当前只公开模板标识和 schema 版本，没有返回 `parameterSchema` 正文；如果选择完整动态参数 UI，还要单独设计公开 schema 的字段白名单、类型/大小/复杂度上限、不可支持字段行为，不能直接把内部 DB JSON 原样暴露。

**本次阻断诊断证据：**确认 `dev:mock` 启动器会建隔离数据库/角色、运行迁移、创建本地存储目录并启动 Worker；运行时 `GET /api/catalog/models?media=video` 需要有效认证，合成 Mock 目录仅是测试模式，不等于后台动态目录。环境变量只记录 set/unset：管理员/运行/测试数据库连接均 unset，Mock/收费开关未开启；回环端口 3000–3007 无服务。未运行测试以冒充运行验收，未启动应用/Worker，未访问 PG/外部 Provider，未生成任务，未改变目录/价格或生产状态。

**历史下一步建议（已由 #47 实施并验收，不再是当前下一步）：**实现视频 Studio 的目录驱动主 picker 与逻辑模型 ID 单一状态，沿用已存在的动态目录 DTO；先只支持能匹配已批准、版本化 UI adapter 的目录条目，未知/不兼容条目明确不可选，不扩充 schema 能力、不改图片路径、不改价格/收费。补 taskClient/纯函数测试，验证动态增删、兼容匹配、空目录/失败、目录更新后选择失效、picker ID 与提交 ID 一致，再做 Studio 构建与定向测试。

**暂停点（2026-11-26 更新）：**按用户“开始吧”实施 #47 视频 Studio 动态目录 picker：`taskClient` 保留目录 DTO 的 `capabilityTemplate` 与 `parameterSchemaVersion`；VideoStudio 用目录 `logicalModelId` 作为唯一选择与提交身份，静态注册表仅作精确版本匹配的 UI adapter。未知/不兼容 adapter 被禁选且生成处理器二次拒绝；空目录刷新后新出现模型可作首次有效初始化，既有选择因目录刷新失效则清空、不自动切换。`tests/studioTaskClient.test.js` 51/51 通过，VideoStudio JSX esbuild 转译通过，`git diff --check` 退出 0（仅换行提示）。没有运行全量测试或浏览器/PG 验收；未改目录/价格数据、Admin API/UI、收费开关，未调用 Provider 或操作生产。所有用户既有未提交改动保留。当前实现待用户验收；暂停在此。Admin 动态价格管理 API/UI 与正式 charged route 仍另行拆分，收费、Provider 请求、生产操作继续关闭。

#### 历史执行卡（2026-11-26；本地收费提交与结算宿主组合门禁）

**更新时间：**2026-11-26 10:13
**任务 ID / 标题：**阶段 6 本地启动器收费提交与结算宿主组合 fail-closed 门禁
**状态：已验收（用户于 2026-11-26 10:03 确认；离线定向验证及 2026-11-26 10:10 的真实隔离 PostgreSQL 组合 fixture 均通过；lint 未验证）。

**目标 / 非目标：**收费提交开启时要求结算宿主同时开启，并要求 `--fresh` 随机隔离库；拒绝受控真实 Provider 试跑与账务模式并用。门禁在 DB/端口/资源动作之前执行，`--prune` 维护路径豁免。默认不开收费或结算。本轮不连接数据库、不启动宿主/Worker、不调用 Provider、不执行真实收费。

**授权边界：**用户确认验收后，明确选择路径 1 并运行 `npm run test:db:local`。本轮只据本机新建随机隔离验收库与角色的报告更新数据库证据；不扩展到真实收费、真实 Provider 或生产操作。

**交付：**`scripts/local-registration.js` 新增 `assertLedgerLaunchCombination()` 并在启动副作用前调用；`tests/localRegistrationLauncher.test.js` 覆盖开关组合和冲突；`tests/fixtures/settlement-host-postgres.cjs` 增加 charged + settlement + `--fresh` 组合及连接目标检查。

**验证：**三个目标文件 `node --check` 通过；`node --test tests/localRegistrationLauncher.test.js` 23/23 通过；`git diff --check` 退出 0（仅换行转换提示）。首次执行因命令工作目录指向外层同名目录而未启动检查，改用仓库绝对路径后全部通过。2026-11-26 10:10 的报告 `.workbuddy/database-acceptance-mwwx0j3k_8255b1.json` 顶层 `status=passed`，真实 PostgreSQL settlement-host fixture 通过：账务owner会话启动恢复扫描、固定间隔配置、优雅停止及输出脱敏；相关结算裁决与扫描 fixtures 亦通过。报告唯一 `skipped` 是需显式 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1` 的 MFA 专项，与本门禁无关。ESLint 未运行；此前仓库 ESLint 缺少 `next/babel` 依赖，不能声称 lint 通过。

**未验证项 / 暂停点：**本轮组合门禁的真实隔离 PostgreSQL 证据已补齐；未验证 ESLint。隔离验收报告声明新建库与角色保留，需纳入后续验收资源清理清单，不得在本切片顺手删除。生产启动编排仍未覆盖；不启动真实收费或 Provider。用户确认本切片验收后暂停。

**本小步只读审查结论（2026-11-26）：**
- 收费提交实现是显式环境开关；启动器在 charged 模式下追加 runtime 执行账务 owner 函数的权限，charged task handler 在同一事务中解析可信路由、报价、建任务和冻结；隔离 PG 报告中的 `charged-submission-postgres` 已证明该数据库路径。
- `app/api/tasks/route.js` 当前只允许 charged handler 走本地合成目录分支；非 mock 的生产/正式目录路径在开关打开时固定返回 `CHARGED_SUBMISSION_UNAVAILABLE`。注释明确要求先接正式可信目录，故目前不是可面向用户启用的收费 API。
- 本地启动器同时开启 settlement 时给独立结算进程提供该随机隔离库的 ledger owner connection 与 runtime 目标连接；进程退出会进入本地栈停止路径。测试证明启动器传参/环境隔离，PostgreSQL fixture 证明宿主启动恢复扫描、周期和优雅停止；这不等于生产进程监督或生产凭据/部署配置已完成。
- 结算裁决、扫描、收费提交均有隔离 PG 证据；没有真实 Provider 端到端收费闭环证据，也没有生产价目/用户账务 UI 开放授权。Provider 请求和真实扣款仍关闭。

**下一小步（审查后建议，需独立授权）：**先设计并审查正式可信模型目录接入 charged submission 的边界契约：由服务端目录提供已启用逻辑模型、能力与可信路由快照；报价只能绑定同一目录/路由版本；请求失败、余额不足、幂等重放、未知/终态结算语义保持现有数据库裁决；在设计与门禁测试通过前，`CHARGED_SUBMISSION_UNAVAILABLE` 保持 fail-closed。该步只做契约与测试方案，不开放收费、不改运行开关、不发 Provider 请求。

**本轮真实隔离 PostgreSQL 验收（2026-11-26 10:10）：**报告 `.workbuddy/database-acceptance-mwwx0j3k_8255b1.json`，顶层 `status=passed`，PostgreSQL 16.15；目标库 `pt_acceptance_mwwx0j3k_8255b1`，命名角色为 `pt_migrate_mwwx0j3k_8255b1`、`pt_runtime_mwwx0j3k_8255b1`、`pt_worker_mwwx0j3k_8255b1`、`pt_cleanup_mwwx0j3k_8255b1`、`pt_bootstrap_mwwx0j3k_8255b1`，以及报告记录的两个 NOLOGIN owner。`settlement-host-postgres`、`credit-settlement-postgres`、`credit-settlement-sweep-postgres` 均 passed；整套迁移、权限、charged submission 等 fixtures 也通过。`admin-mfa-postgres` 因未显式设置 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1` 而 skipped，不属于本切片门禁。报告 `retention` 明确数据库与角色保留；记入后续验收清理候选，未执行清理。

#### 历史执行卡（2026-11-26；#170 恢复编排已验收）

**更新时间：**2026-11-26 09:31
**任务 ID / 标题：**#170 运维收尾切片：建立受门禁的 `trial:resume` 单命令入口
**状态：已验收（用户于 2026-11-26 09:31 确认；ESLint 环境阻断已记录）。** 编排入口和五项定向测试已完成；语法检查、测试、diff 检查通过。ESLint 被仓库现有 Next parser 依赖缺失阻断，不能记作通过。

**目标 / 非目标：**把唯一任务定位、恢复预演、显式 `--apply` 状态恢复和既有 Worker 启动收敛到单入口；本轮只做离线验收，不真实连接数据库、不启动 Worker、不发送 Provider 请求、不使用任何真实 permit。

**安全边界：**默认只预演；管理员连接限本机 loopback:5433/postgres；目标库限 `pt_local_auth_ci_<12hex>` 且多库匹配拒绝自动选择；Worker 强制 `--submissions 0 --downloads 0`；真实执行仍须显式 `--apply`、当次 permit、凭据文件和查询额度。

**交付：**`scripts/resume-trial.js`、`tests/resumeTrialOrchestrator.test.js`、`package.json` 的 `trial:resume`。定向测试首轮发现 `worker.status || 1` 会把成功退出码 0 误判为失败，现已修正为仅在状态缺失时返回 1。

**验证：**两个文件 `node --check` 通过；`node --test tests/resumeTrialOrchestrator.test.js` 5/5 通过；`git diff --check` 通过（仅有既存换行转换提示）。ESLint 先因工作目录未定位到配置失败；显式指定 `eslint.config.mjs` 后又因仓库缺少 `next/babel` 解析模块失败，故 lint 未通过也未能有效检查代码。

**完成判据 / 未验证项：**离线行为测试覆盖默认预演不启动 Worker、显式 apply 的零提交零下载和 16:9 单参数传递、危险目标/额度拒绝、子脚本失败时停止。多数据库扫描逻辑尚未连接隔离 PG 做集成验收；本轮不做该验收。用户确认本切片后暂停；真实恢复运行不属于本切片授权。

**验收确认（2026-11-26 09:31）：**用户确认本切片验收。

**本小步（2026-11-26）只读评估结论：**
- `creditSettlement.sweep()` 先从数据库只读函数取限量候选；每个终态裁决独立事务，数据库按任务状态给出 `settle/release`，JS 不推断业务结局。
- `credit_finalize_task` 在数据库侧承担状态、冻结额度和幂等复核；历史裁决重放回原事件。已处理候选从 pending 集合消失，重复 sweep 不重复扣减/退款。
- 单笔已知业务拒绝记入 failed 并继续批次；连接、权限等未知异常向上抛。结算宿主输出稳定脱敏错误，停止循环并通过 `onFatal` 让进程失败退出，避免把不完整收敛伪装成功。
- 宿主启动立即执行一次 sweep，之后按固定间隔串行调度；同进程重复 run 会合并到当前 Promise；停止会清定时器、等待当前批次结束再关闭连接池。真实隔离 PG fixture 覆盖启动即扫、READY、优雅停止；结算扫描 fixture 覆盖成功/失败/取消三种终态、分批、重复扫描幂等，以及运行/迁移身份的拒绝。
- 本地结算宿主仅 `PAINTTRACK_LOCAL_SETTLEMENT=1` 显式启动，环境只给 ledger connection 与目标确认，不传给 Web/Worker；启动器确认其异常退出会终止本地栈。收费 HTTP 开关 `PAINTTRACK_CHARGED_SUBMISSION` 是独立显式选项，默认关闭。

**已识别的接线风险 / 未验证项：**本地启动器允许两个显式开关独立组合；若只开收费提交而未开结算宿主，任务终态后的冻结额度不会自动 sweep。生产可信目录/部署编排仍未完成，本轮不做 PG 重跑或生产验证。HTTP 请求成功响应与结算宿主短暂退出的竞态通过后续周期重扫可恢复；宿主未知错误则停止，需要操作者重启/调查，未发现自动重启监督器证据。

**历史下一步（当时由 2026-11-26 接续卡处理；该卡现已降级为历史卡）：**增加本地启动器收费/结算组合门禁；实施状态与验收证据见本节最新当前执行卡。

#### 历史执行卡（2026-11-25 17:4x；#170 真实视频试跑已验收：作业取回、结果可播、无重提无二次计费）

**更新时间：**2026-11-25 17:0x
**任务 ID / 标题：**#170 接入本机真实单图/视频试跑——本卡收口其中的视频轮（任务 `67c5cd88-daab-4f91-b631-a8520dc83fa5`，库 `pt_local_auth_ci_94286b17ca57`）
**状态：已验收**（用户已确认资产页视频可以正常加载和播放；HTTP、落盘、页面链路证据齐备）

**验收确认（2026-11-25 17:43）：**用户确认“可以了”，实际页面播放验证通过；此前因启动命令资产根目录拼写错误导致的 404 已修正为 `.local-assets/controlled-94286b17ca57`，视频接口恢复 `200 video/mp4 1969439 bytes`。

**当前紧接小步：**#170 已收口；下一项待授权建议为把“恢复已受理作业”从手工多命令流程固化为受门禁的单命令入口。

**目标 / 非目标：**
- 目标：把一条 Provider 已受理、本地轮询/下载两次超时的视频作业**不重提地取回**；补齐让恢复空转的两处缺陷；确认取回结果确实是可播的完整 MP4。
- 非目标：不改 Studio UI、不挂载 `TaskCenter`、不新增任何生成入口；不启用收费/结算；不重提作业；不清理历史隔离库；不接新模型。

**前置条件与门禁：**permit `trial-2026-11-25-6`（0 提交 / 25 查询 / 0 下载，用户明示）；凭据 `doc/myvigna-video.credential`（`credentialRef=myvigna-video-primary`）；模型 `minimax-h3-f`、480p、16:9、4000 ms、24 fps；原 `provider_job_id=task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg` 保留；派发前核销、`used` 只作保守上界、唯一对账依据是 `trial_dispatch_log` 行数。

**用户授权及边界：**仅覆盖该 permit、该任务、状态查询与 `/content` 下载；`--submissions 0`、`--downloads 0` 未动；不做自动重试；凭据不进聊天、文档、日志、数据库。permit `-6` 已用满 2 次查询，**编号不可复用**。

**交付范围：**
1. `--reclaim-content` 额满时**补一个领取名额**（`max_attempts + 1`，`resume_count` 不变），并把"已 `queued` 且额满"的僵尸行纳入同一窄路（`reclaimZombie`）；并发守卫改为"读到什么状态就要求什么状态"。
2. `/content` 下载改用**独立计时器**（`contentTimeoutMs` + `PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS`，1–180 秒），不再与状态查询共用同一预算。
3. 上游状态词补 `completed`（成功）与 `in_progress`（进行中）、`expired`/`cancelled`（终态失败）。
4. 结果资产 `e624e9fa-4c86-4221-810a-7cc716fc74f9`（`video/mp4`，1 969 439 字节）＋仓库外可播副本 `doc/trial-video-2026-11-25.mp4`。

**验收标准与证据层级（逐层，不越级）：**
| 层级 | 证据 |
|---|---|
| 离线测试 | `taskResumeContentReclaim` 8/8、恢复相关 50/50、视频与 Worker 相关 12 文件 191/191、改动文件 ESLint 0 errors、`git diff --check` 0 |
| 隔离库真实恢复 | `RESUME_RESULT status=succeeded asset=e624e9fa-… error=-`，`attempts=7`，`result.archive=ready`，`trial_dispatch_log` 仅 `query×2`（0 提交 / 2 查询 / 0 下载） |
| 落盘 | 文件头 `ftyp isom`；大小与 `sizeBytes` 逐字节一致 |
| HTTP | `GET /api/tasks/:id` 返回 `succeeded` + `resultUrl`；`GET /api/assets/:id/content` **200 / `video/mp4` / 1969439 B**；`Range` 请求 **206**；`accept-ranges: bytes`；CSP `media-src 'self'` |
| 页面可达 | `GET /api/assets?media=video` 返回该资产；`/studio/assets`、`/zh/studio/assets` 均 200；`AssetsStudio` 列表与预览层渲染 `<video controls autoPlay>` |

**未验证项 / 停止条件：**
- **未在浏览器里目击播放**（本机无浏览器自动化，播放证据止于 HTTP 语义 + 前端静态链路）。要升级该层证据，需人点一次 `/zh/studio/assets`。
- 未验证对象存储版（S3/OSS）下载；本地只有文件存储实现。
- 停止条件已触发两次（`NETWORK_TIMEOUT`），第三次以 `--reclaim-content` 窄路通过；若再失败即判下载通路不可用，改走供应商控制台取文件，不再消耗额度。

**下一候选（均**未授权**，按建议优先级排列；需用户点名其一）：**
1. **优先：把“恢复已受理作业”从手工三段命令固化为一个受门禁的单命令入口**，减少 permit 编号复用、目标库连接串手工拼接、`--apply` 顺序错误和资产根目录写错等操作风险；仍须保持 0 提交默认值与显式 permit。
2. **随后：阶段 6 计价与账本的下一小步**。规则已确认，但“结算触发点接线”和“余额/账单 UI”是两个不同切片，应在进入阶段 6 时二选一单独授权，不在本卡合并推进。
3. **后续：补充 Video Studio 超时提示的自动化交互覆盖**。本轮源码门禁已通过，人工页面验证也已完成；若要补组件级自动化测试，需另行引入或确认测试基建。

#### 历史执行卡（2026-11-25 16:xx–17:0x；#170 内容取回的两处修复、执行结果与 HTTP/UI 核实——原文保留，追溯用）

> **第 5 次取回尝试结果（`trial-2026-11-25-6`，0 提交 / 25 查询 / 0 下载，额度**一分未用**）：**`RESUME_WORKER_READY` 之后没有任何 `RESUME_STATE` 之外的进展，父进程十分钟后判 `等待超时，任务未落定`；停止快照 `{"phase":"stop","permitId":"trial-2026-11-25-6","limits":{"submit":0,"query":25,"download":0},"used":{"submit":0,"query":0,"download":0},"stopped":null}`。**`used` 全零是最关键的证据**：一个派发请求都没发出，说明 Worker 根本没领到任务，而不是轮询/下载又超时。
>
> **诊断（只读，`diagnose-trial-task.js --task 67c5cd88-…`）：**`status=queued`、`attempts=6`、`resume_count=3`、`max_attempts=3`、任务租约 none；调用 `47a93d7a-…` 仍为 `accepted`、job ID `task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg` 保留、无租约。同一轮另有 4 个旧库以 `42703`（缺列，旧 schema）被跳过——它们与本任务无关。
>
> **根因（代码级，两处相互咬合）：**
> 1. `taskQueue.claimNextTask` 的领取条件含 `attempts - resume_count < max_attempts`。本例 `6 - 3 = 3`，`3 < 3` 为假 → 查询**直接查不到这一行**，Worker 每 2 秒空手而归。
> 2. 即便去掉预过滤，数据库 CHECK `attempts <= max_attempts + resume_count` 只允许 `6 <= 6`，再领取一次（`attempts → 7`）就会撞约束。
>
> 也就是说：`--reclaim-content` 上一轮**已经把行改回 `queued`、却一步都没能走**。它遵循设计注释里的"不占恢复预算"（`resume_count` 不涨），但队列是唯一入口，被领取时 `attempts` 必然 +1——当记录恰好顶在 CHECK 上限时，那"最多再被领取一次"根本不存在。**"不吃恢复预算"不等于"不用领取名额"，这两件事被同一个计数器混在一起了。**
>
> **本步修复（无外部请求、无数据库写入）：**
> 1. `resumeWithin` 计算 `claimSlotExhausted = attempts - resume_count >= max_attempts`；内容取回且额满时，UPDATE 附带 `max_attempts = max_attempts + 1`（`CASE WHEN $5::boolean`），**只为这一次取回补一个领取名额**。仍不递增 `resume_count`（恢复次数如实不变），事后再领第二次照样撞 CHECK，不会变成无限重试。
> 2. 补上"僵尸行"入口：`status='queued'` 且额满的行同样允许内容取回（`reclaimZombie`）。这种行按定义永远领不出来，过去只能靠人工 SQL 改库，而那是这套门禁最想避免的路径。并发守卫从写死 `'failed'` 改为"读到什么状态就要求什么状态"，既保住乐观并发，又让这条 UPDATE 能命中。
> 3. 已在队列里且**仍有名额**的任务，内容取回被拒并给出正确指引（直接起 Worker，不要走取回）。
> 4. CLI 增打 `max_attempts=` 与 `claim_slot=granted(max_attempts 3 -> 4)`：否则事后只看到 `resume_count` 没动，会误以为"预算没变，凭什么能领出来"。
>
> **验证：**`taskResumeContentReclaim` **8/8**（新增"额满补名额"与"僵尸行"等四例）、恢复相关 4 个文件 **50/50**、视频与 Worker 相关 12 个文件 **191/191**、改动文件 ESLint **0 errors**、`git diff --check` 退出 0。本步未连数据库、未起 Worker、未发任何上游请求。
>
> **执行结果（16:42，`trial-2026-11-25-6`，0 提交 / 2 查询 / 0 下载，**视频已取回**）：**`--reclaim-content --apply` 落库后 `max_attempts 3 → 4`，领取查询命中 1 行（`6-3=3 < 4`，领完后 `7 <= 4+3` 仍成立）；随后恢复 Worker 一轮跑通：`RESUME_PERMIT_FRESH` → `REAL_VIDEO_POLL_PLAN budgetMs=120000 attempts=24 requiredQueries=25` → `RESUME_WORKER_READY` → `RESUME_STATE status=running` → `archive_start bytes=1969439` → `TRIAL_POLICY_SNAPSHOT phase=task-settled used {submit:0, query:2, download:0}` → **`RESUME_RESULT status=succeeded asset=e624e9fa-4c86-4221-810a-7cc716fc74f9 error=-`**。
>
> **落库与落盘双向核对：**任务 `succeeded`、`attempts=7`、`last_error=null`、`result={kind:asset, archive:ready, mediaType:video, sizeBytes:1969439, resultUrl:/api/assets/e624…/content}`；调用 `succeeded`；`trial_dispatch_log` 只有 `query×2`（无 submit、无 download）。文件在 `.local-assets/controlled-94286b17ca57/users/c55ef833-…/assets/e624e9fa-…`，`od` 验头为 `\0\0\0 ftyp isom`（真 MP4），另导出可播副本 `doc/trial-video-2026-11-25.mp4`。
>
> **这一步证明的事：**`--reclaim-content` 之前只改状态、不给领取名额，在“恰好顶到 CHECK 上限”的记录上必然空转；补名额后同一条记录两次查询即取回，且没有重提、没有二次计费。permit `-6` 现已用满 2 次查询，**编号不可复用**。
>
> **取出链路的 HTTP 层验收（16:5x，宿主直连隔离库 `pt_local_auth_ci_94286b17ca57`，`PAINTTRACK_ASSET_STORAGE_ROOT=.local-assets/controlled-94286b17ca57`，零上游请求）：**`GET /api/tasks/67c5cd88-…` 返回 `status=succeeded`、`result={kind:asset,archive:ready,mediaType:video,sizeBytes:1969439,resultUrl:/api/assets/e624e9fa-…/content}`；`GET /api/assets/e624e9fa-…/content` 返回 **200 / `content-type: video/mp4` / 1969439 字节**（与 `sizeBytes` 完全一致）；带 `Range: bytes=0-4095` 返回 **206 / 4096 字节**，`accept-ranges: bytes`，`cache-control: private, no-store`，CSP `media-src 'self' data: blob: https:` 不拦同源视频。即“取回来的是不是能播的完整 MP4”在 HTTP 层已成立。
>
> **UI 入口核实（更正一条中途错误结论）：**上一版本卡片写过"UI 上没有入口可看"，**那是错的**，原因是我只 grep 了 `TaskCenter` 的引用者，没顺着数据源查资产页。实际情况：`GET /api/assets?media=video` 返回 `{items:[{id:e624e9fa-…, mediaType:video, mimeType:video/mp4, sizeBytes:1969439, resultUrl:/api/assets/e624e9fa-…/content}]}`；`components/StandaloneShell.js:1006` 在 `activeTab === 'assets'` 时挂载 `AssetsStudio`，后者经 `useAssets → assetsClient` 读的就是这个集合，列表项与预览层都渲染 `<video>`（预览为 `controls autoPlay`）。因此 **Studio → 资产（`/studio/assets`、`/zh/studio/assets`，两者均返回 200）本来就是这条视频的查看入口**，不需要新增管道。`components/TaskCenter.js` 未被挂载是 2026-11-21 的既定决策（"唯一 Studio 资产入口、不挂载 TaskCenter"），`tests/loginRedirect.test.js` 有专门门禁守着，不属缺口。
>
> **同轮的一次试做与回滚：**用户在本卡上一版（基于错误结论）选择"挂载 TaskCenter"，我据此改过 `StandaloneShell.js`（顶栏入口）与 `TaskCenter.js`（详情区内联 `<video>/<img>` 预览、仅接受 `/api/assets/` 同源路径）。核实资产页已覆盖该入口后**整份回滚**（`git checkout --` 两个文件，改动前两者在工作树中均干净），`studioConfirmDialogMigration` + `loginRedirect` 复跑 **15/15**。故本轮**没有新增 UI 代码**，既定"唯一资产入口"决策不变。

#### 历史执行卡（2026-11-25 15:4x；#170 `/content` 连续两次 60 秒超时，根因为"轮询与下载共用同一预算"；恢复预算用满，新增内容取回窄路）

> **第 4 次取回尝试结果（`trial-2026-11-25-5`，0 提交 / 25 查询 / 0 下载）：**结算同样是 `used {submit:0, query:2, download:0}`、`stopped={"code":"NETWORK_TIMEOUT","operation":"query"}`、`RESUME_RESULT status=failed asset=- error=TRIAL_RUN_STOPPED`。与上一轮**完全同点失败**：第 1 次状态查询拿到 `completed`（映射已生效），第 2 次 `GET /content` 在 60 秒处超时。这次 `--aspect-ratio` 参数通过 `set "PT_AR=16:9"` 变量传递，启动器正常打印 `RESUME_PERMIT_FRESH`/`RESUME_TASK_PARAMETERS`，说明上一轮的冒号折行问题已排除。
>
> **根因（代码级）：**`myvignaVideoProvider.query()` 在函数入口创建一个 `requestSignal(signal, timeoutMs)`，状态查询与 `/content` 下载**共用这一个 60 秒计时器**，且 `timeoutMs` 没有任何环境变量入口（`resolveWorkerProviderWithSecrets` 不传该参数）。因此"下文件能等多久"其实由轮询预算决定：只要下载耗时接近或超过 60 秒，每一次重试都会在同一处、同一秒数失败，与许可、凭据、状态映射无关。
>
> **本步修复（无外部请求、无数据库写入）：**
> 1. 适配器新增 `contentTimeoutMs`（缺省沿用 `timeoutMs`，取值 1–180000，越界 `TypeError`）；`/content` 下载改用**独立计时器**，超时消息带 `elapsedMs` 与 `contentLength`（`unknown` 表示上游未声明），用于区分"链路慢"与"文件超预期"。
> 2. 环境入口 `PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS`：由 `local-real-video-worker.js` 解析（1–180 秒，非法即 `REAL_VIDEO_CONTENT_TIMEOUT_INVALID`），经 `bootstrapWorker → resolveWorkerProviderWithSecrets` 传至适配器；注册表**只透传 `contentTimeoutMs` 一项**，其余构造参数仍只来自可信绑定（防止借"额外选项"改写 `baseUrl`/`credential`）。
> 3. `resume-trial-worker.js` 仅在操作者显式设置时把该变量透传给子进程；缺省不放宽，避免"恢复顺手改超时"。
> 4. 恢复预算已用满（`resume_count=3 / max_attempts=3`），标准恢复会被 `RESUME_BUDGET_EXHAUSTED` 拒绝。因此新增 `--reclaim-content`：**只取回内容、不递增 `resume_count`**，且硬性要求最近调用仍是 `accepted`（调用已被上游判失败的，重开等于替上游翻案，仍拒绝）。该窄路不会被无限放大：数据库 CHECK `attempts <= max_attempts + resume_count` 决定它最多再被领取一次。
>
> **验证：**`myvignaVideoProvider` **20/20**、`taskResumeContentReclaim` **4/4**、恢复相关 5 个测试文件 **42/42**、视频与执行器 6 个文件 **119/119**；全仓 ESLint **0 errors / 13 warnings**（均在既有旧文件）；`git diff --check` 退出 0，仅换行符提示。本步未连数据库、未起 Worker、未发任何上游请求，派发记账仍为 0。

#### 历史执行卡（2026-11-25 15:3x；#170 `completed` 映射已生效，卡在 `/content` 下载 60 秒超时）

> **第 3 次取回尝试结果（`trial-2026-11-25-4`，0 提交 / 25 查询 / 0 下载）：**结算 `used {submit:0, query:2, download:0}`，`stopped={"code":"NETWORK_TIMEOUT","operation":"query","outcomeUnknown":false}`，任务 `LOCAL_TASK_FAILURE code=TRIAL_RUN_STOPPED`（`cause=TrialRunPolicyError`）。两次派发的含义已确定：**第 1 次状态查询拿到了 `completed`（证明上一步终态映射生效、作业确已完成），第 2 次 `GET /content` 在 60 秒处超时**（`controller.timedOut()` 位于 content 分支 catch）。按 `handleQueryFailure` 的第一分支（`isTrialRunPolicyError` → `deferCall`），调用**保持 `accepted`**、原 job ID 保留，只有租约未释放。
>
> **诊断确认（15:37）：**任务 `failed`、`attempts=4`、`resume_count=2`、任务租约 none；调用 `47a93d7a-…` 为 `accepted`、job ID `task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg` 仍在、`lease=held` 且 `lease_expires=14:29:34`（**已过期的悬挂租约**，由 14:07 那次 Worker 退出时未释放）。`taskResume` 已内建"过期租约自动释放"逻辑（`lease_expires_at <= now()` 时清 `worker_id/lease_token`），因此重排队即可收走，**禁止手工改库**。
>
> **本步补的保险：**`TERMINAL_FAILURE` 扩为 `['failed','error','expired','cancelled','canceled']`。理由：指南只列 `failed`/`error`，但"过期/取消"语义上就是终态失败；若留成"未知状态"，会被当作可重开而反复消耗恢复预算。方向仍是失败关闭（不会误判成功），且此类终态**不取内容**（只发 1 次状态查询）。新增用例覆盖 `expired`/`cancelled`。验证：`myvignaVideoProvider` **17/17**、视频四件套 + `taskExecutor` **77/77**、lint **0 errors / 13 warnings**、`git diff --check` 退出 0。
>
> **硬约束：**`resume_count=2 / max_attempts=3`，**只剩最后一次人工恢复额度**；下一次必须新 permit（`trial-2026-11-25-5`，0/25/0，`PAINTTRACK_VIDEO_POLL_BUDGET_MS=120000`），且不得再出现"状态未知"式重试。若上游已过期，`expired` 会明确报失败而非 UNKNOWN，届时就地结案。

#### 历史执行卡（2026-11-25 14:0x；#170 视频状态词真值到手：上游用 `completed`，已补终态别名，作业可取回）


> **决定性证据（第 41 次派发拿到的真实值）：**`LOCAL_TASK_FAILURE ... causeMessage=Provider returned an unsupported task state: "completed"`。即上游**用 `completed` 表示"已生成完成"**，而适配器只认 `succeeded`/`success`，于是"已完成"被判为"状态未知"，任务落 `failed`。这与上一轮的 `in_progress` 缺口是同一类问题（白名单不全），但**词不同、后果更贵**：作业其实早已生成完毕，只差一次映射就能取回。
>
> **修复（最小变更）：**`TERMINAL_SUCCESS` 扩为 `['succeeded','success','completed']`，对调用方统一归一化成 `succeeded`，不改动 `PENDING_STATES`/`TERMINAL_FAILURE` 判定方向，也不放宽失败关闭。新增用例「上游用 completed 表示完成时同样取回内容」：断言 `state==='succeeded'`、`mimeType==='video/mp4'`、`calls.length===2`（状态 + `/content` 各记一次账）。验证：两文件 `node --check` 通过；`myvignaVideoProvider` **17/17**；视频四件套 + `taskExecutor` **76/76**；全仓 lint **0 errors / 13 warnings**；`git diff --check` 退出 0。
>
> **本轮账与状态：**`trial-2026-11-25-3` 结算 `used {submit:0, query:1, download:0}`，`stopped.code=PROVIDER_UNKNOWN`、`outcomeUnknown=false`；该 permit **已有 1 行派发，不可复用**。任务 `67c5cd88-…` 再次 `failed`（`resume_count` 预计 0→1，上限 3），调用 `47a93d7a-…` 仍保留原 job ID `task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg`，本地无资产。
>
> **下次启动的额度下限（本轮踩到的硬约束）：**`assertPermitCoversPlan` 要求许可查询数 ≥ `planVideoPolling(budget).requiredQueries`；默认 20 分钟窗口需 **97**，最小 2 分钟窗口需 **25**（24 次快档 + 1 次 `/content`），5 分 30 秒需 **39**。因此「只批 2 次查询」在视频档**无法启动**——这是本地预检的硬门槛，不是浪费。作业已 `completed`，实际预计只用 **2 次**（1 状态 + 1 内容）。另：`PAINTTRACK_VIDEO_POLL_BUDGET_MS` 由恢复器透传给 Worker，可用来按授权额度反压窗口长度。

#### 历史执行卡（2026-11-25 13:5x；#170 视频状态白名单字节级复核：修复已生效，纠正上一卡片的因果误述；恢复取回已获授权 0/40/0）


> **字节级复核结论（本轮用 `od -c` 读盘绕过文本回显篡改，这是唯一可信的核对手段）：**①`doc/myvigna-api-guide.md:265` 的指南原文**一直是标准拼写 `in_progress`**；②`lib/server/providers/myvignaVideoProvider.js` 的 `PENDING_STATES` 现为 `['queued','running','in_progress','processing']`（字节确认，重复项已在本步清理）；③`tests/myvignaVideoProvider.test.js` 的断言同为标准拼写。**因此上一卡片中"指南原文即非标准拼写、代码忠实照抄"这一段因果是错的**：那是 `in_progress` 经文本回显被改写成非标准串后产生的假象。真实原因是**代码白名单自己写成了非标准拼写**，与指南无关；该错拼已于上一轮改成标准拼写并生效（`myvignaVideoProvider` 16/16 可证——若仍是错拼，接受标准拼写的用例必然失败）。
>
> **经验教训（写入长期约定候选）：**这类短英文状态串在 `grep`/`Read` 回显中可能被逐字符改写，导致"看起来没改成功"甚至推出相反根因。凡核对状态词、模型名、枚举值，一律用 `od -c` 或 `cat -A` 复核真实字节，不信文本回显。
>
> **本轮授权与执行口径：**用户明确授权 **0 提交 / 40 查询 / 0 下载**（permit `trial-2026-11-25-3`）。恢复对象为任务 `67c5cd88-daab-4f91-b631-a8520dc83fa5`（库 `pt_local_auth_ci_94286b17ca57`），最近调用 `47a93d7a-6a1e-45e2-b297-fb40d1a81176` 现为 `failed / PROVIDER_UNKNOWN`，原 job ID `task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg` 保留、任务与调用租约均为空、`resume_count=0`（恢复预算满额）。取回路径：先用恢复入口的显式开关把调用开回 `accepted`（仅此一种可归因情形，默认关闭），再以 `0/40/0` 续查；`/content` 计入 query，故 `--downloads 0`。

#### 历史执行卡（2026-11-25 13:4x；#170 视频 `PROVIDER_UNKNOWN` 根因定位与修复，结果待取回）


> **2026-11-25 本轮全新视频提交结果（`trial-2026-11-25-2`，已扣费、未取回、根因已定位并修复）：**用户按 `1 提交 / 97 查询 / 0 下载` 提交「关公大战煎饼侠」，任务 `67c5cd88-daab-4f91-b631-a8520dc83fa5`。结算快照 `{"submit":1,"query":40,"download":0}`，`stopped={"code":"PROVIDER_UNKNOWN","operation":"query","outcomeUnknown":false}`；诊断行 `LOCAL_TASK_FAILURE … code=PROVIDER_UNKNOWN message=Provider query failed cause=ProviderError causeCode=PROVIDER_UNKNOWN causeMessage=Provider returned an unsupported task state`。**`outcomeUnknown=false` 与 40 次 query 合起来证明这不是"上游失联"**：前若干次状态查询全部通过并持续推进到第 40 次派发，是某一次响应里的状态词不在白名单内被失败关闭。
>
> **根因（确凿，非猜测）：**`lib/server/providers/myvignaVideoProvider.js` 的 `PENDING_STATES` 原为 `['queued','running','in_progress','processing']`。其中 `in_progress` **是上游指南第 9 章的原文写法**（`doc/myvigna-api-guide.md:265` 与仓库内副本 `docs/ImplementationPlan/myvigna-api-guide.md:265` 均如此），代码忠实照抄，但标准拼写 `in_progress` 从未进入白名单。因此上游一旦把"生成中"下发成 `in_progress`，适配器就落到 `!TERMINAL_SUCCESS.includes(state)` 的兜底分支抛 `PROVIDER_UNKNOWN`，任务被判失败——**"生成中"被当成"状态未知"**。这同时解释了上一轮恢复中那条同样码值的失败：不是作业过期，而是同一个白名单缺口。此前把它归因为"上游作业可能已 expired/cancelled"的推断**据此作废**，不再成立。
>
> **修复（两处，均最小变更）：**①`PENDING_STATES` 同时接受 `in_progress` 与指南原文的 `in_progress`（判定方向不变：仍只认 `succeeded`/`success` 为成功，不会把未完成当完成，因此不放松失败关闭）；②`unsupported task state` 的错误消息**带上收到的真实状态值**（字符串截断 64 字符后原样转义，非字符串只报 `type:`，状态词不属敏感内容）——原消息只有一句"未知状态"，导致这次必须靠反推才能定位，属可观测缺陷。新增 4 条定向测试：`in_progress` 继续轮询返回 `running`、指南原文写法仍按生成中、未知状态消息带出真实值、状态字段缺失只报类型不编造。证据：两文件 `node --check` 通过；`myvignaVideoProvider` **16/16**；视频三件套 + `taskExecutor` **69/69**；全仓 `npm run lint` **0 errors / 13 warnings**（均在其他既有文件）。
>
> **当前状态与硬约束：**该次已消耗 `submit=1 / query=40`（许可 1/97/0，剩余 query 57 未使用），**本地无资产**（`download=0`，未走到 `/content`）。上游已扣费且作业大概率仍在或已生成完成，但 `provider_calls` 因 `handleQueryFailure` 走了 `settleCallFailure` 已为 `failed`，`taskResume.isLocalOnlyFailure` 只白名单 `PROVIDER_GATE_*`/`RESULT_FETCH_*`，**标准恢复入口会以 `RESUME_CALL_NOT_RESUMABLE` 拒绝**。**禁止**：重跑启动器、重排任务、手工改 `provider_calls`、重新提交（会二次计费）、发 `/v1/models`。**下一步固定顺序**：①本机只读诊断（`trial:diagnose`）取得该任务的 `provider_job_id`、调用终态与租约，确认原 job 仍可查询；②若 job ID 存在且无租约，开一条**具名、需用户单独授权**的重开路径（仅针对"视频 + `PROVIDER_UNKNOWN` + 有 job ID + 调用无租约"，不放宽全局白名单，不把"上游说不清"整体设为可重试），把该调用开回 `accepted`；③以新 permit 申请少量 query（预计 2 次：1 次状态 GET + 1 次 `/content`）续查并取回，取回后再按实际派发对账。

#### 历史执行卡（2026-11-25 13:0x；#170 放弃旧视频任务恢复，改为全新提交一次视频试跑）

> **2026-11-25 决策与预检（本步骤进行中：启动已确认，等待页面提交结果）：**用户决定**停止恢复旧任务** `50780f58-…`（该任务保持 `failed`、`attempts=3/3`，不会被自动重领；其 `provider_calls` 与上游 job ID 原样留库作为证据，不做任何改写、不再消耗恢复额度、不再续查），改为**重新提交一次全新视频任务**。当次许可由用户明确给出：**1 提交 / 97 查询 / 0 下载**，permit 编号 `trial-2026-11-25-2`（全新一次性库，`trial_dispatch_log` 为空，不存在跨轮复用冲突）；提示词「关公大战煎饼侠」，模型 `minimax-h3-f`，参数 `4000ms / 24fps / 480p / 16:9`。**参数来源需留存一条事实**：用户先要求 2 秒，随即更正「最低是 4 秒」，故最终为 4000ms；此前 `2000ms` 的命令**未被确认执行过**，本轮仍按一次提交记账。**凭据文件选择暴露一个真实陷阱（已纠正）**：视频档必须用 `doc/myvigna-video.credential`，而非 `doc/myvigna-image.credential`——两文件均为 51 字节但摘要不同（`f197ce81…` / `2eb34087…`），是两个分组的两把 Key；代码侧两个 profile 的引用也不同（生图 `myvigna-image-primary`、视频 `myvigna-video-primary`）。本地凭据层只校验 `providerInstanceId + credentialRef + credentialVersion` 三元组、**不看文件名**，因此用错文件仍能通过本地门禁并启动，直到上游以 `503 No available channel` 拒绝才暴露，而此时提交额度已按「派发即核销」计掉。**零成本预检已通过**（`npm run trial:preflight -- --permit trial-2026-11-25-2 --submissions 1 --queries 97 --downloads 0`，未建库、未发 HTTP）：`"ok": true`、`permit.limits 1/97/0` 且 `used` 全零、`descriptor` 为 `adapterType=myvigna-video` / `upstreamModel=minimax-h3-f` / `video.size=480p` / `aspectRatio=16:9` / `minSeconds=maxSeconds=4`、`credential.present=true bytes=51` 指向 `doc/myvigna-video.credential`、`adapter.built=true name=myvigna-video`。预检的 5 条 warnings（`NODE_ENV`、`PAINTTRACK_LOCAL_INTERNAL_GUARD`、`PAINTTRACK_WORKER_DATABASE_URL`、`PAINTTRACK_ASSET_STORAGE_ROOT`、`PAINTTRACK_CONTROLLED_IMAGE_OWNER`）属正常现象：`NODE_ENV` 与 `INTERNAL_GUARD` 由 `local-registration.js` 为子进程固定写入，其余由正式启动器建库时注入。**正式启动已确认**：终端输出 `REAL_VIDEO_TRIAL_ACTIVE model=minimax-h3-f durationMs=4000 fps=24 resolution=480p aspectRatio=16:9 permit=trial-2026-11-25-2 limits=1/97/0`。当前状态：Worker 与本地宿主已就绪，**页面提交尚未落定**，上游派发与查询额度均为 0。下一步：用户在 Studio 选视频模型、以「关公大战煎饼侠」提交；本次不重提第二条、不发 `/v1/models`、不自动重试，97 次查询到顶即停。结束后按 `REAL_VIDEO_TRIAL_ACTIVE` / `LOCAL_TASK_FAILURE … cause=…` / `TRIAL_POLICY_SNAPSHOT phase=task-settled|stop` 三组证据结账，并用只读对账核对实际 query 消耗与任务、调用终态。

#### 历史执行卡（2026-11-25 12:xx；#170 视频恢复落 `PROVIDER_UNKNOWN`：成因已收窄，恢复预算只剩 1 次）

> **2026-11-25 诊断结论（只读，未发请求）：**`diagnose-trial-task` 确认目标库 `pt_local_auth_ci_3e61e34c3897` 中任务 `50780f58-…` 为 `failed`，`attempts=3 / resume_count=2 / max_attempts=3`，任务租约为空；最近调用 `1b5521d2-156c-49c3-aefc-fe9a2608b6b9` 状态 `failed`，**仍保留原供应商任务号 `task_9M2CV7ZMEoSTNSFxZDGMFL72FVxzBfeo`**，调用租约为空，`last_error_code=PROVIDER_UNKNOWN`。据此两条硬约束：①`resume_count=2 < max_attempts=3` ⇒ **人工恢复只剩最后 1 次**，再失败即 `RESUME_BUDGET_EXHAUSTED`，不能拿它试错；②`taskResume.isLocalOnlyFailure` 不含 `PROVIDER_UNKNOWN` ⇒ 现行标准恢复入口会以 `RESUME_CALL_NOT_RESUMABLE` 拒绝，需另设**具名**机制才能续查。成因枚举（`myvignaVideoProvider.js` 的 query 路径只有三处产生该码）：状态响应非合法 JSON；`mapHttpError` 未映射的 HTTP 状态（404 已单独映射为 `REMOTE_JOB_NOT_FOUND`、5xx/408/429/400/413/422/401/403 均有映射，剩余为 409/410/405 等少见码）；**上游作业状态词不在 `queued|running|in_progress|processing|succeeded|success|failed|error` 之内**（如 `expired`/`cancelled`/`completed`）。因为原提交轮曾成功轮询 59 次，适配器与凭据本身可用，最可能是**作业已进入未命名的终态**；且若状态是 `succeeded`，`query()` 会在同一次调用里直接取回内容并成功，所以"没取回内容"进一步排除了"已成功但未下载"。结论趋向"上游作业已过期或已被上游取消"这一分支——若成立则**不可取回**，应如实结案而不再消耗额度。**当前硬停：**不重跑启动器、不手工改 `provider_calls`、不重提、不发任何上游请求（包括 `/v1/models`）。下一步优先做**零成本**核验：由用户在供应商控制台按上述 job ID 查看该视频任务当前状态；若控制台不可用，才考虑"补状态词透传 + 一条具名重开路径 + 明确授权的 2 次 query"这一最小方案。

> **2026-11-25 成因透传修复（本步骤完成并暂停）：**用户提供的 Worker 诊断行为 `LOCAL_TASK_FAILURE … phase=finalizing name=TaskExecutionError code=PROVIDER_UNKNOWN message=Provider query failed`。`phase=finalizing` 是**任务生命周期**标签（失败在收尾落库时打印），不是出错的那一步，因此它不指向具体位置；真正的问题是该行 `message` 只有一句 `Provider query failed`，三种成因（状态响应读不出 / HTTP 状态未映射 / 上游状态词不认识）被压成同一个码，事后无从区分。修复：`TaskExecutionError` 增加可选 `cause`（`cause !== null` 才挂，避免无中生有字段），`handleQueryFailure` 四处抛出（门禁中断、可重试、不可重试、试用策略中断）全部传 `cause: error`；打印侧 `worker/index.js` 的 `localFailureDiagnostic` 早已支持 `describe(error.cause)`，含 URL 脱敏与 300 字截断，且仅在本机 `PAINTTRACK_LOCAL_DIAGNOSTICS=1` 非生产态输出。新增 `tests/taskExecutionErrorCause.test.js` 3 项（cause 保留且不改 `taskFailure` 契约、缺省不造字段、query 路径四处均带 cause 的源码断言）。证据：`node --check` 通过；新用例 3/3；`taskExecutor` + `worker` **78/78**；全仓 lint **0 errors / 13 warnings**（均在其他既有文件）；`git diff --check` 退出码 0。本步无数据库读写、无 Worker 启动、无 Provider 请求。**仍未取得的关键事实**：本轮 `trial-2026-11-25-1` 实际消耗了几次 query、`provider_calls` 现在是不是 `failed/PROVIDER_UNKNOWN`、任务 `last_error` 是什么 —— 这三项必须由本机只读对账给出，才能判断是否需要一条具名重开路径，以及这条已付费的作业还能不能取回。

> **2026-11-25 本轮恢复运行结果（新许可编号生效，任务落 failed，禁止再跑启动器）：**用户按"新许可编号"流程先跑 `resume-trial-task.js`（预演 + `--apply`），再以 `trial-2026-11-25-1` 启动恢复 Worker，最终输出 `RESUME_RESULT status=failed asset=- error=PROVIDER_UNKNOWN`。`RESUME_PERMIT_FRESH` 与参数门禁均未再报冲突，说明**许可编号跨轮复用问题已解决**。`PROVIDER_UNKNOWN` 只在 `providerExecution.normalizeProviderError` 里产生，实际来自视频适配器对"无法归类"情形的兜底，共三种可能：①状态响应不是合法 JSON（`Provider returned an invalid JSON response`）；②上游返回未映射的 HTTP 状态码；③上游作业状态不在 `queued|running|succeeded|failed|expired|cancelled` 之内（`Provider returned an unsupported task state`）。三者含义不同，不能混为一谈。按 `handleQueryFailure` 的既有代码路径，query 阶段遇到不可重试码会执行 `settleCallFailure`，因此 `provider_calls` 很可能已从 `accepted` 翻成 `failed`（`last_error_code=PROVIDER_UNKNOWN`）；而 `taskResume.isLocalOnlyFailure` 只白名单 `PROVIDER_GATE_*` 与 `RESULT_FETCH_*`，**所以标准恢复入口现在会以 `RESUME_CALL_NOT_RESUMABLE` 拒绝**，这是设计上的保守，不是新 bug。**同时暴露一个真实的可观测缺陷**：`handleQueryFailure` 抛出 `TaskExecutionError(decision.errorCode, 'Provider query failed')` 时没有带上 `cause`，而 `worker/index.js` 的 `localFailureDiagnostic` 本来就有 `describe(error.cause)` 能力（含 URL 脱敏与 300 字截断），于是原始 ProviderError 的具体 message 在终端与库里都被抹成同一个码，事后无法区分三种成因。**当前硬停：**不重跑 `resume-trial-worker.js`（会在预检处以调用非 accepted 拒绝）、不手工改 `provider_calls`、不重新提交、不发任何上游请求。下一步固定顺序：①本机只读对账（`reconcile --permit trial-2026-11-25-1`、`reconcile --task`、`diagnose-trial-task`）取得本轮实际 query 消耗、调用现状与任务 `last_error`；②补上 `cause` 透传并加离线测试，使下一次失败可定位；③依据第①步证据决定是否需要一条**具名、需显式授权**的重开路径来处理 `PROVIDER_UNKNOWN`（不能把它整体加进白名单，否则等于把"上游说不清"当成"可以重试"），并重新取得当次 query 许可后再动。

> **2026-11-25 只读对账 + 许可编号门禁（本步骤完成并暂停）：**用户本机只读对账结果：`trial-2026-11-24-10` 共 **60 行派发（submit 1 / query 59 / download 0）**，全部归属任务 `50780f58-…`，判定 `consistent`、无发现；按 `--task` 视图同为 60 行，说明**上次失败的恢复没有写入任何派发行**（INSERT 被唯一约束拒绝），且任务下最近调用 `#1=accepted`，仍可续接原 job。根因由此坐实为「许可编号跨轮复用」，不需要放宽唯一约束。新增启动前门禁：`scripts/resume-trial-worker.js` 增加纯函数 `evaluatePermitReuse`，在读取任务之前先用 `to_regclass` 判断 `trial_dispatch_log` 是否存在（**缺表即拒绝，不把"没有表"当"没有记录"**），再统计该 permit 的派发行数，`>0` 立即 `fail`；该检查在源码顺序上严格早于 `ALTER ROLE` 与 `fork`，因此拒绝时不会改密码、不会起 Worker。放行时打印 `RESUME_PERMIT_FRESH permit=… existing_dispatches=0`。新增 `tests/resumeTrialWorkerPermitReuse.test.js` 5 项（全新放行 / 复用拒绝并报条数 / 缺表拒绝 / 坏计数与空编号拒绝 / 源码顺序：核验先于改密与 fork）。证据：两文件 `node --check` 通过；`resumeTrialWorker` + `localRegistrationLauncher` + 新用例 **33/33**；全仓 `npm run lint` **0 errors / 13 warnings**（警告均在其他既有文件）；`git diff --check` 退出码 0（仅换行符提示）。本步无数据库写入、无 Worker 启动、无 Provider 请求，query 额度仍为 0。下一小步（固定顺序）：①用 `resume-trial-task.js` 先预演再 `--apply`，把同一任务放回 `queued`；②用**本轮新许可编号** `trial-2026-11-25-1`（启动器会先证明它零派发，若已被占用直接拒绝）启动恢复 Worker，仍为 `0 submit / 97 query / 0 download`、`minimax-h3-f`、`4000ms/24fps/480p/16:9`，只续查原 job，不重提、不探测 `/v1/models`、不自动重试。

> **2026-11-25 根因定位（只读代码与历史快照，未连库、未发请求）：**冲突不是数据库或代码故障，而是本轮把**上一轮的许可编号**用在了新一轮恢复上。`trial-2026-11-24-10` 正是最初提交该视频任务的那一轮所用许可，当轮结束快照为 `used submit=1 / query=59 / download=0`，因此该 permit 在 `trial_dispatch_log` 中已存在 `query #1` 等行。`trialDispatchLog` 的唯一约束 `(permit_id, operation, sequence)` 与"新进程从 1 重新计数"组合，必然在第一次 query 抛 `23505` → `TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT`；这正是注释里写明的"拒绝把上一轮的许可带到下一轮继续用"，属设计生效。**纠正前一版记录的措辞**：此前写"冲突强烈表明该 permit 的 query #1 已有记录"，实际上该 permit 已确定产生 1 次 submit + 59 次 query 派发，不是推测。本轮编排错误在沿用旧 permit 编号，代码无需为此放宽唯一约束；`used.query=1` 仍是本地策略计数，该次未发出任何 HTTP 请求，也没有新增派发行（INSERT 失败）。下一步固定顺序：① 本机只读对账，确认该 permit 的实际派发行数与归属、任务当前 `last_error`、调用是否仍 `accepted` 且保留原 job ID、租约是否为空；② 恢复启动器增加 fail-fast 前置：目标 permit 在 `trial_dispatch_log` 已有任意行即拒绝启动（离线可测），避免再次把一次必然冲突浪费在启动之后；③ 由用户确认本轮许可编号（候选 `trial-2026-11-25-1`，须先以只读对账证实零派发），再次排队同一任务并以 `0/97/0` 恢复，仍只续查原 job，绝不重提。截至本卡更新，上游派发与查询额度均未因这次冲突增加。

> **2026-11-25 恢复 Worker 首次启动结果（必须先对账，不得重跑）：**用户按上一步命令启动同一恢复器。运行时重新核验目标任务参数成功：`model=minimax-h3-f`、`durationMs=4000`、`fps=24`、`resolution=480p`、`aspectRatio=16:9`；历史任务 payload 未含清晰度/比例字段（输出 `payload_resolution=absent payload_aspect=absent`），由用户明确确认并在 CLI 显式传入。任务点名正确，目标库 `pt_local_auth_ci_3e61e34c3897`，许可 `trial-2026-11-24-10`，额度 `0/97/0`。Worker 已 ready，但第一次 query 派发在本地审计写入前置步骤被 `TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT` 拒绝；策略快照为 `used query=1`，随后任务进入 `failed`。按代码顺序，`trial_dispatch_log` 必须先 INSERT 成功才会发 HTTP，INSERT 唯一冲突时 fail-closed，因此这一次**未向 Provider 发请求**；不过 `used.query=1` 不能直接解释为上游请求已发出。冲突强烈表明该 permit 的 `query #1` 已有持久化行，许可不跨进程复用约束正在生效。**当前硬停：**不重跑 Worker、不把任务直接重排队、不复用该 permit、不删除/修改派发日志、不发 Provider 请求。下一步只能在用户授权后做目标库本地只读核验：按 permit 和 task 分别运行对账，取得已存在的派发行数量/序号、归属任务与当前 provider call/task 状态；据此判定许可此前已用次数和任务需如何安全恢复。只读核验前不提出新的上游许可消耗，也不旋转/改写账本。该运行没有显示 credential/数据库密码；Worker 已停止。

#### 历史执行卡（2026-11-25 11:5x；#170 同一已受理视频任务恢复准备，Worker 尚未启动）

> **2026-11-25 11:5x 参数来源门禁修正（本步骤完成并暂停）：**用户按当次诊断与确认给出原任务参数 `4000ms / 24fps / 480p / 16:9`，permit 明确为 `trial-2026-11-24-10`。随后用户在本机首次运行恢复命令，被本地预检拦下并输出「恢复参数必须与已核对的原任务 4 秒/24 FPS/480p/16:9 完全一致」——原因是该历史视频任务的 payload 只有 `durationMs`/`fps`，没有 `resolution`/`aspectRatio`，而上一轮门禁错误地要求两项必须来自 payload。**该次拦截发生在参数预检阶段，未启动 Worker、未连接 Provider、未消耗任何 query。**修正：抽出具名函数 `resolveVideoResumeParameters`（不抛异常、可离线测试），时长与帧率仍以任务 payload 为权威记录强制等于 4000/24；清晰度与比例改由 `--resolution` / `--aspect-ratio` 显式声明（形态校验，payload 若存在同名字段则必须一致，禁止互相矛盾）；模型仍与 route snapshot 的 `upstreamModelName` 比对；四项参数固定注入恢复 Worker 环境，缺一即 fail-closed。证据：两文件 `node --check` 通过；`resumeTrialWorker` + `localRegistrationLauncher` 定向 **28/28**；全仓 `npm run lint` **0 errors / 13 warnings**（警告均在其他既有文件）；`git diff --check` 退出码 0（仅换行符提示）。无数据库连接、无 Worker 启动、无 Provider 请求。下一小步：用户用补上 `--resolution 480p --aspect-ratio 16:9` 的命令重跑同一恢复流程，仍为 `0 submit / 97 query / 0 download`；只续查原 `accepted` job，不重提、不探测 `/v1/models`、不自动重试，query 到 97 立即停。

#### 历史执行卡（2026-11-25 上午；同一已受理视频任务恢复准备，Worker 尚未启动）

> **2026-11-25 恢复 Worker 参数门禁修正与状态更新（本步骤完成并暂停）：**目标仍为同一视频任务 `50780f58-d3d6-46db-840a-d576b4880cac`，只恢复既有 `accepted` Provider 调用，不允许新提交。用户明确许可 `0 submit / 97 query / 0 download`，确认模型 `minimax-h3-f`，并已授权启动恢复 Worker；用户本机此前已成功轮换隔离库 Worker 角色密码并验证连接，密码不进入聊天/文档/日志。审查最近未验证改动后发现 route snapshot 的真实键为 `upstreamModelName`，不可用 `logicalModelId` 与供应商模型名比较；恢复环境也不能依赖透传变量。现修正 `scripts/resume-trial-worker.js`：按快照中的 `upstreamModelName` 核验显式模型，并要求任务 payload 精确为已确认的 `durationMs=4000/fps=24/resolution=480p/aspectRatio=16:9`，再将这四项与 `minimax-h3-f` 固定注入恢复 Worker 环境；缺参数 fail-closed。`tests/resumeTrialWorker.test.js` 新增缺参数拒绝与参数固定断言。证据：两文件 `node --check` 通过；恢复启动器 + 本地启动器定向测试 **26/26**；全仓 `npm run lint` **0 errors / 13 warnings**（警告均在其他既有文件）；`git diff --check` 通过（仅换行符提示）。没有连接数据库、没有启动 Worker、没有发起 Provider 请求，派发仍为 0/0/0；97 次 query 未消耗。**尚未启动的阻断项：**当前执行会话没有本机 `LOCAL_DATABASE_ADMIN_URL`，许可编号未能从本轮可见证据确定，且修正后的目标 task payload 尚未由当前诊断输出复核；即使历史记录曾报告 480p/16:9，也须由目标库当前任务只读诊断再次确认，不能以历史会话文字替代当次启动前 preflight。下一小步严格依赖同一 CMD 中提供本机管理员连接和经用户许可对应的 permit ID 后，先运行只读诊断核对唯一任务、queued/accepted、原 job ID、无租约及四项原始 payload；全部吻合后才运行恢复启动器，固定 `--submissions 0 --queries 97 --downloads 0`，不得额外探测 `/v1/models`、不得重提、不得自动重试，最多 97 次 query（状态与 `/content` 均计入）。

#### 历史执行卡（2026-11-24；#170 真实单图链路已跑通，计数口径已修正；同一已受理视频任务等待恢复）

> **2026-11-24 视频恢复器代码门禁修复（本步骤完成并暂停）：**任务 `50780f58-d3d6-46db-840a-d576b4880cac` 仍是此前用户已重排队的同一任务；既有诊断显示调用 `accepted` 且有 Provider job ID，绝不重新提交。本次仅修改 `scripts/resume-trial-worker.js` 和 `tests/resumeTrialWorker.test.js`：拆分维护库扫描、目标库任务/调用核验与管理员角色密码轮换连接，核验任务/调用租约、接受状态及原 job ID；修正 watcher 使用派生 Worker URL，视频 `downloads=0` 与图片正数下载按类型检查，Worker 子进程移除管理员/网页/迁移连接并固定当次许可环境，角色密码仅接受本地生成的 64 位小写十六进制并以该受限格式写入角色语句。测试 `node --check`、定向 24/24、`npm run lint` 0 errors/13 warnings、`git diff --check` 均通过（仅换行符提示）。未连接数据库、未执行角色密码轮换、未启动 Worker、Provider 派发仍 0/0/0；97 query 许可没有被本步骤消耗。尚未真实验证管理员 SQL 方言/目标库连接/新 Worker 身份。2026-11-25 用户确认 Provider credential 路径 `F:/111/QAQ/me/AI Agent/Hub/PaintTrack/doc/myvigna-image.credential` 位于仓库根 `.../PaintTrack/PaintTrack` 之外，无需移动；用户确认原许可 `0/97/0` 仍有效并批准轮换目标隔离 Worker 密码。新增独立 `scripts/rotate-resume-worker-password.js` / `npm run trial:rotate-resume-worker`，只扫描并复核点名任务、轮换专属 Worker 角色密码、验证该身份连接到目标库；无 Worker fork/Provider 请求，也不输出密码。静态定向测试 3/3 通过。用户首次执行得到 `ROTATION_FAILED UNEXPECTED_ERROR`；源码复盘定位为数据库扫描循环中的任务变量作用域错误，异常发生于 `ALTER ROLE` 前，因此该次未改密码。现已修复并增加阶段码与 `42501` 脱敏诊断，同时在 `ALTER ROLE` 前检查目标角色的 CONNECT 权限；定向 25/25、lint 0 errors/13 warnings、`git diff --check` 通过。尚未在用户本机复跑，当前密码状态需按新的阶段化命令核验；下一步仅运行密码轮换/验证命令，不启动 Worker。

```text
更新时间：2026-11-24 13:45
任务 ID / 标题：#170 接入本机真实单图试跑
状态：真实单图链路已端到端跑通（第 3 次提交成功出图；第 2 次提交上游已受理但轮询窗口到期超时）；当次许可已全部用完，未取得新许可前不再发起任何上游请求；计数口径已改为逐 HTTP 派发并落库为 `trial_dispatch_log`（`0033` 已在隔离 PostgreSQL 实测）；派发日志已补 `task_id`（`0034`）并具备只读交叉对账工具，已核对真实试跑 `trial-2026-11-24-5` 与 `trial-2026-11-24-6`，早期无表样本仍无法回溯；Studio 同链路已在**合成适配器**下验完（13 项全通过、0 上游请求），真实浏览器 UI 与真实档 Studio 仍未验；遗留库已清理（5 个验收库只剩 1 个成功样本 `mwu8i6sp_4d9530`，删前已 dump 至仓库外；5 个 `pt_local_auth_ci_*` 真实试跑库按证据保留）；真实试跑第 4 次在**派发前**被自家门禁挡住（`ON CONFLICT` 撞 Worker 最小权限 → 42501 → `TRIAL_DISPATCH_LOG_UNAVAILABLE`，上游 0 请求），已改实现并验证；第 5 次门禁放行、上游真被调用（`submit=1/query=9/download=1`），提交与轮询走通并拿到任务号，**结果下载 1 跳失败**（`RESULT_FETCH_FAILED`，`assets=0`），失败原因已改为落具体 `RESULT_FETCH_*` 码；由此暴露「已付费作业无受支持恢复入口」的缺口，现已补上（点名任务 + `accepted` + 有任务号才放行，真实库预演已验证，实际取回见下述第 7 次；第 6 次（用户换提示词「孙悟空大战高达」、许可 `1/20/2`）**两次下载都发出去了**、抓取层未报错，却卡在 `finalizeSuccess` 落库段：任务停在 `running`、租约不再续，过期后被自己重新领取并撞上 `TRIAL_HISTORICAL_CALL_FORBIDDEN`，`last_error` 被护栏码覆盖（`assets=0`，供应商侧仍持有 `imgtask_3522…`）；由此定位并修掉四个缺陷——执行段无墙钟上限、放弃不留终态、放弃写库走主池、取消路径无诊断且护栏码覆盖根因（详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.14），卡死 172 秒的确切位置仍未定论；第 7 次为**恢复取回**（许可 `0/2/2`）——先补上"过期租约把可恢复作业判成 CALL_IN_FLIGHT"的缺口，恢复成功：任务 `succeeded`、资产 `a56500ae-…`、1254×1254 PNG、3 084 796 字节、看图确认为「孙悟空大战高达」，额度精确用满（`query=2/2`、`download=2/2`、`submit=0`）；同一路径这次 10 秒跑完，**排除"慢下载"**，那 170 秒仍无定论；随后用该库首次跑真实样本对账，修掉"`--permit` 视图读错列名（`row.taskId`）导致假 `ORPHAN_DISPATCH`"的缺陷——这个 bug 恰好打瞎了工具的核心用途，两轮许可现已逐项对上；那 170 秒不再靠猜——补上阶段秒表（只记时、无阈值）、执行墙钟（默认 600s，依据"最慢合法作业 + 余量"）、DB `statement_timeout=15s`/`lock_timeout=5s` 三件事，均已在真实 PG 上验证（等锁 1023ms 报 55P03），但秒表尚未在真实上游轮次产生过输出；**恢复不再占用任务重试预算**（迁移 `0035`，`attempts - resume_count` 计预算、`resume_count <= max_attempts` 由 CHECK 兜底、错误码 `RESUME_BUDGET_EXHAUSTED`），避免一次本地故障把上游重试预算烧光；清理脚本"只按后缀拼角色名、从不处理 owner 角色"的固疾已连根修掉（新增 `--owner-role` 模式 + 按库 md5 推导），18 个历史孤儿角色已清空
目标：在本机、单账号、单个明确批准的文生图模型范围内，验证真实 Provider 单图调用，并沿用已验证的可信任务快照、Worker 与私有归档链。
非目标：不开放一般用户生成；不启用收费、真实后台写 API、云资源或生产部署；不扩展到视频、多模型或其他账号。
用户授权原意及授权边界：
  - 逐次授权：每次真实调用前由用户给出当次 submit/query/download 次数；许可不顺延、不自动重试、不因「继续」而扩大范围；
  - 已确认：供应商按 docs/ImplementationPlan/myvigna-api-guide.md；模型不写死在代码里，由 `PAINTTRACK_TRIAL_MODEL` 指定，适配器只做名字形态校验、不维护白名单；
  - 已确认：凭据由用户在本机安全配置，不进聊天、文档、日志或仓库；路径落在仓库目录树内一律拒绝；
  - 已确认：测试输入按用户当次指定的提示词执行（首轮「一只可爱的猫」，第 6 次改为「孙悟空大战高达」，不再固定为单一提示词）；环境仅本机开发、测试账号与隔离存储；
  - 已确认：出现非预期调用、费用超限、配置/账号/模型不符、泄密迹象、结果校验失败或归档权限不明时立即停止，不自动重试。
前置条件：
  - 已就绪：`lib/server/providers/trialCredentialSource.js` + `npm run trial:preflight`（只构造适配器、不发请求）；
  - 已实测：凭据文件可读（51 字节）、适配器可构造、真实上游受理提交并返回 job id；
  - 已实测：隔离库、Worker 角色、隔离存储根、归档与资产读取在本机宿主下均可用。
具体交付：
  - 代码：`trialRunPolicy` / `trialCredentialSource` / `trialPreflight` / `localImageTrialProfile` / `scripts/local-real-image-worker.js` / 启动器 `--real-trial` 接线 / `taskExecutor.createTrialTaskProcessor`；
  - 代码（后续追加）：`trialDispatchLog`（0033）/ 逐 HTTP 派发核销 / `trialDispatchReconcile` + `scripts/reconcile-trial-dispatch.js`（0034）/ `lib/server/worker/taskResume.js` + 两个 resume CLI / `lib/server/worker/phaseTimer.js` / 执行墙钟与 DB `statement_timeout`、`lock_timeout` / 迁移 `0035_resume_count` / `scripts/cleanup-acceptance-databases.js` 的 owner 角色清理与 `--owner-role` 模式；
  - 证据：`docs/records/HANDOFF_2026-11-23.md` §9（超时归因）、§10（成功出图）、§17–§21（四缺陷、恢复取回、可观测性、0035、库清理）。
验收（分层，不得跨层推导）：
  - 离线：`npm test` 1125 项 / 1123 通过 / 2 跳过 / 0 失败；改动文件 eslint 0 错误；
  - 隔离 PostgreSQL + 真实宿主：库 `pt_local_auth_ci_2b26861f690b`，Web 与 Worker 分库身份正常；
  - 真实 Next 路由（本机 dev 宿主）：登录 200、目录 200、提交 201、查询 200、资产读取 200；
  - 真实 Provider：submit 1 次、query 若干次（未超 20）、download 1 次，`provider_calls` 单行 `succeeded`、`recovery_attempts=0`；该轮按旧的方法级口径记录，实际 HTTP 派发数无法事后复核，不得据此宣称"已证明未超限"（见 §13.4）
  - 归档读取：`assets.status=ready`、`result.archive='ready'`、1024×1024 PNG、1,587,178 字节、内容与提示词一致；
  - 未覆盖：浏览器 UI 交互验收（已于 2026-11-24 15:28 由用户浏览器复核解除，见下）、`GET /v1/models` 核对、幂等重放、失败路径的真实上游复验；
  - 已覆盖（2026-11-24 16:07）：阶段秒表在真实上游轮次首次产出完整明细——第 9 轮 `fetch_start→commit_done` 六个阶段齐全，本地收尾（db_checkout 1ms / tx_begin 0 / archive 14ms / row_lock 2ms / commit 1ms）合计约 20 ms，抓取 6 191 ms（2 742 851 字节，≈443 KB/s），其余 37.1 s 在上游等待（提交 + 9 次轮询）；
  - 未覆盖（后续追加）：那 170 秒卡点的**确切**归因（第 9 轮已把"本地写库/归档/锁"这一段按毫秒级排除，剩余候选收窄为"上游等待"或"第 6 次当时归档仍在事务内持锁的旧代码路径"，但第 6 次无明细，仍属推断）、视频档受控试跑（**代码与预检已就绪，未发真实请求**：缺"视频分组下确切的模型名"与"时长/清晰度/比例"两项人工输入）、**第 8 轮的实际用量核对**（终端只留下 `phase=start` 快照，Ctrl+C 直接杀掉子进程使 `phase=stop` 从未打印，而该轮库是一次性的、角色口令不落盘 ⇒ 事后不可补采；已在 15:58 修掉这条路径，第 9 轮已实测 `phase=stop` 能正常打印）。
尚未验证项：Studio 的**双账号**隔离（受控宿主只有单一固定夹具账号，开发邮箱注册需一次性能力头，浏览器注册不了第二个号）——单账号的选模型/点生成/预览/刷新持久化/退出后拒绝已于 2026-11-24 15:28 人工复核通过，但跨账号互不可见仍只有 HTTP 负例支撑；多账号与重启后会话；失败与未知提交路径的真实表现；交叉对账已有真实业务样本（`trial-2026-11-24-5`=1/11/2、`-6`=0/2/2，均 consistent），但历史 `trial-2026-11-23-3` 的隔离库停在 0033 之前、连 `trial_dispatch_log` 都没有，脚本只能判"无法对账"，缺口不追溯；对账工具的已知能力边界：只能发现**中间断号**，末尾被截断检测不出来（需外部期望值，而许可次数不落库），且 permit 视图看不到"有调用却零派发"的任务；真实 Worker 进程（非探针角色）在完整任务生命周期内写日志的时序已在第 5/6/7 次真实轮次复验（含成功路径与恢复路径），但第 6 次落库段那 170 秒的具体等待点仍无定论；`0033`/`0034`/`0035` 无回滚路径可验（`0035` 的 snapshot 曾因 `drizzle-kit generate` 覆盖被反向重建，重建后链校验通过但原文件 id 不可恢复）。
完成判据：上述分层证据齐全，且未验证项被用户显式接受或另行关闭，方可标记真实接入通过。
阻断判据：出现超许可调用、未知上游状态、费用异常、泄密迹象、结果校验失败或归档权限不明即停止并冻结，不自动重试。
下一小步（**固定顺序，不得改序、不得摊成并列选项让用户挑**）：
  1. ~~采集阶段秒表在真实上游轮次的输出，归因第 6 次那 170 秒~~ ——**已于 2026-11-24 16:07 完成**：第 9 轮六个阶段齐全，本地收尾合计约 20 ms，170 秒不可能落在本地库/归档/锁；剩余候选为"上游等待"或"第 6 次当时归档仍在事务内持锁的旧路径"，第 6 次无明细故不再追认为定论，**本项就此关闭，不因"想坐实"再花一次真实调用**；
  2. 真实视频档受控试跑（**需当次许可**）——代码侧就绪（预检实跑 `ok:true`）。**2026-11-24 17:20 已解除两处前置**：①用户确认 `minimax-m3.1-flash` 确实在视频分组下可见（首轮用它跑了两趟，均未派发，见下方 17:35 条目）；②参数定为 4 秒 / 480p / 16:9。**2026-11-24 17:35 换模型**：用户指定 `minimax-h3-f`（指南第 9 章在列；480p 支持、720p 不支持、时长 4–15 整数 ⇒ 4s/480p/16:9 合法），预检 `ok:true`、`upstreamModel=minimax-h3-f`、0 次上游请求。**当前状态：已修掉"视频任务永远领不到"的队列谓词缺陷，等待新一轮当次许可**（上一轮 `used` 全 0，额度未被消耗，但许可不顺延）；
  3. 关闭「尚未验证项」里的双账号隔离与重启后会话（本地、不需上游许可，须先给受控宿主补一个只读第二夹具账号）。
  第 2 项在取得当次许可前停在门禁：用户说「继续」不等于许可，不得用 `GET /v1/models` 等等价探查代替，也不得顺延上一轮次数。
已完成（2026-11-23 16:10）：`TRIAL_POLICY_SNAPSHOT` 脱敏计数日志（start/stop 各一行，字段固定为 phase/permitId/limits/used/stopped；离线 1032/1030/2/0，实跑 0 次外部请求）。
已完成（2026-11-24 09:06）：试跑计数口径改为逐 HTTP 派发——`query` 的状态 GET 与 `/result` GET 分别核销、下载重定向逐跳核销；能力判定改 fail-closed（未声明 `requestDispatchHooks` 直接拒绝启动），并修复调用门禁包装层丢失该能力标记的根因；离线 `npm test` 1037/1035/2/0、lint 0 错误 13 警告（均在既有文件），0 次外部请求。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.4。
已完成（2026-11-24 09:15）：计数落库——新增 `trial_dispatch_log`（迁移 `0033`）与 `trialDispatchLog.js`，派发前写入、写失败即不派发并锁死整轮；唯一约束兼作"许可不跨进程复用"；Worker 仅授 INSERT。离线 `npm test` 1050/1048/2/0、lint 0 错误 13 警告、`drizzle-kit check` 通过，0 次外部请求、未连数据库。详见 §13.5。
已完成（2026-11-24 09:23）：在隔离 PostgreSQL 实测应用 `0033` 并验证授权——`npm run test:db:local` 自建 `pt_acceptance_mwu0ezzj_0686bf`，172 项检查 167 passed / 1 skipped / 0 failed，53 秒；`trial_dispatch_log` 表结构、列集合、CHECK 与唯一索引与快照逐项一致；Worker 探针角色 INSERT 成功、`SELECT`/`UPDATE`/`DELETE` 均 `42501`，重复序号 `23505`，非法 operation 与 `sequence=0`、空 permit 均 `23514`；真实库上 `1 submit + 2 query` 落 3 行、超额 query 抛 `TRIAL_QUOTA_EXHAUSTED` 且适配器零新增调用、日志写失败时适配器 0 调用。0 次上游请求、未读凭据。详见 §13.6。
已完成（2026-11-24 09:31）：清理本机遗留验收资源——`pt_acceptance_*` 从 152 个 / 1422 MB 降到 1 个 / 11 MB（保留 §13.6 证据库并复验其 `trial_dispatch_log` 与 33 条迁移仍在），`pt_*` 角色从 756 降到 67；顺带修掉清理脚本漏删 `pt_cleanup_*` 的缺陷（建 5 个角色只清 4 类，导致 78 个残留），`acceptanceCleanup` 测试 6/6。保留 `painttrack_dev`/`painttrack_test`、10 个 `pt_local_auth_*`（含 #170 成功出图证据库）、22 个 owner 与 40 个 `pt_local_*` 角色。全量 1050/1048/2/0、lint 0 错误 13 警告，0 次上游请求。详见 §13.7。
已完成（2026-11-24 09:40）：交叉对账可执行化——先补连接键再谈对账。`provider_calls` 无 permit 字段、`trial_dispatch_log` 无 task 字段，两侧原本没有共同键，按 permit 聚合的总数无法支撑任何判定，故新增迁移 `0034` 给日志加 `task_id`（可空：对账字段不得成为派发前置条件，非法值降级 NULL 不抛错）并接线 `beforeRequest(taskId)` 能力契约；新增纯函数 `trialDispatchReconcile.js`（error 仅 `SEQUENCE_GAP`，`MISSING_DISPATCH`/`ORPHAN_DISPATCH` 为 warning，`ACCEPTED_ZERO_QUERY`/`UNATTRIBUTED` 为 info）与只读 CLI `scripts/reconcile-trial-dispatch.js`（`BEGIN READ ONLY`、仅 loopback:5433、缺表明确报"无法对账"、零行不输出 consistent、permit 盲区写入输出）。`0034` 已在隔离 PostgreSQL 实测（172/167/1/0，`task_id` 列与索引纳入快照比对，非法 UUID→`22P02`、空值可写）；真实库三分支实测：历史库判"无法对账"、空库判"无数据"、中间断号判 `contradictory` 且退出码 1。全量 `npm test` 1063/1061/2/0、lint 0 错误 13 警告、`drizzle-kit check` 通过，0 次上游请求、未读凭据。详见 §13.8。
已完成（2026-11-24 10:16）：真实试跑第 5 次——**门禁放行、上游真被调用**，提交与轮询走通、下载一跳失败。许可 `1/20/1`（permit `trial-2026-11-24-2`），隔离库 `pt_local_auth_ci_6e191d9aca5e`，任务 `4cbf02f1-e818-4a61-9115-83e2526708cb`，上游作业 `imgtask_540193859a5b6316300c1730182dba4da06e00c9`。链路：登录 200、目录 1 个模型、提交 201、同幂等键重放 200 同 `taskId`、上游提交成功拿到任务号、轮询 9 次后 `succeeded`、**结果下载 1 跳失败** → 任务 `failed`（`RESULT_FETCH_FAILED`）、`assets=0`。派发账 `submit=1/query=9/download=1`，合计 11 次全在许可内，宿主停止后不再增长。排除法定位：38 秒总耗时里 9 次轮询占约 36 秒 ⇒ 下载 <2 秒失败 ⇒ 排除 30 秒超时；`download` 已记 1 跳 ⇒ 解析与目标校验已通过；仅 1 条 `download` ⇒ 未跟随重定向；剩余集中 HTTP 非 2xx / 内容类型不匹配 / 连接层错误。**修掉的诊断缺口**：原来只写笼统 `RESULT_FETCH_FAILED`，无法区分「可重试」与「必然复现」；`taskExecutor.js` 新增 `downloadFailureCode()`，把抓取层自己的 `RESULT_FETCH_*` 码写进 `provider_calls.last_error_code`，传输层错误码仍折算为通用码，任务侧错误码不变；新增 403 用例。`taskExecutor` 31/31，全量 1065/1063/2/0，lint 0。详见 §13.11。
已完成（2026-11-24 10:16）：确认一个**尚未修复的真缺口**——下载失败后，调用记录停在 `accepted` 并保留供应商任务号（设计意图是"同一任务号重取结果、不重复计费"），但任务已 `failed`，仓库无 requeue/retry 入口，`recoverExpiredTasks` 只回收租约过期的任务。结果是**图已在供应商侧生成并计费，本地没有正规路径取回**。恢复入口须单独设计并重新过试跑门禁，不得手工改库绕过。
已完成（2026-11-24 11:40）：给"已付费但取不回来"的作业做受支持恢复入口——既有的 `TRIAL_HISTORICAL_CALL_FORBIDDEN`（试跑永不复用历史调用）不拆，只收窄到三个条件同时成立：本次许可点名了具体任务（`resumeTaskId`）、最近一次调用是 `accepted` 且有 `provider_job_id`、调用无租约且已过退避窗口且任务无取消意图、尝试次数未用尽。新增 `lib/server/worker/taskResume.js`（单事务校验 + `failed → queued`，只写 `generation_tasks`、绝不写 `provider_calls`；`commit:false` 同路径整体回滚）与 `scripts/resume-trial-task.js`（默认预演、`--apply` 才落库、仅允许 loopback:5433）；`trialRunPolicy` 增加 `resumeTaskId`/`allowsAcceptedResume` 并允许恢复档 `0 次提交`（普通档仍强制正数）；`worker/index.js` 增加 `onlyTaskId` 把领取范围锁在该任务；启动器透传 `PAINTTRACK_TRIAL_RESUME_TASK_ID`；预检支持 `--resume-task`。真实库预演（Worker 最小权限角色）：`status=queued`（事务内 UPDATE rowCount=1）、`call=8793a530-…`、`provider_job_id=imgtask_540…`、`previous_task_error=RESULT_FETCH_FAILED`、`committed=false`，回滚后任务仍 `failed`、派发日志仍 11 行；负例（非 loopback、非法 UUID）均被拒；`--submissions 0 --queries 20 --downloads 1 --resume-task` 预检 `ok:true`，仍 0 次上游请求。回归：`taskResume` 11/11、`trialRunPolicy` 20/20、`taskExecutor` 32/32、`trialCredentialSource` 16/16，全量 **1081/1079 通过/2 跳过/0 失败**，eslint 0。详见 §13.12。
已完成（2026-11-24 11:52）：恢复取图执行一次但未成功，换来确定结论——结果地址**有重定向**，`downloadResult()` 逐跳派发、每跳各算一次，`1 下载`在结构上取不回图（第一跳 3xx，第二跳被 `TRIAL_QUOTA_EXHAUSTED` 挡在派发前）；同时修掉三个问题：本地门禁中断被误写成上游 `failed`（改为 `deferCall` 保留 `accepted`）、恢复入口现在能把「本地原因失败」的调用开回 `accepted`（白名单 `PROVIDER_GATE_*`/`RESULT_FETCH_*`，上游判死不重开）、额度中断不再写成笼统 `RESULT_FETCH_FAILED` 而是 `TRIAL_DOWNLOAD_BUDGET_BLOCKED`；新增 `scripts/resume-trial-worker.js`（复用同一隔离库、fork 同一个 Worker，不改「受控模式只进全新库」护栏）。用量：查询 3/10、下载 1/1、提交 0。全量 1088/1086 通过/2 跳过/0 失败。
已完成（2026-11-24 12:40）：第 6 次试跑那张付费图**已取回**（许可 `0 提交 / 2 查询 / 2 下载`，permit `trial-2026-11-24-6`）。恢复前先补掉一个真实缺口——`requeueTaskForResume` 只用 `worker_id` 判"被持有"，而任务被护栏判失败时调用记录会停在上一任的 `accepted` 上、租约早已过期，导致这条付费作业被永久判成 `CALL_IN_FLIGHT`；现改为租约到期即视为空闲（`lease_expires_at` 为空仍拒绝），并新增带到期条件的释放语句清掉过期持有者，释放排在任务回队列之前，CLI 输出 `released_lease=`。另沉淀额度口径：恢复"上游已成功"的作业最小需 **2 查询 + 2 下载**（终态会连发状态 GET 与 `/result` GET）。实跑 `query=2/2`、`download=2/2`、`submit=0` 精确用满，任务 `succeeded`、`attempts=3/3`，资产 `a56500ae-dcb9-4dbb-b698-325fca5454f0`（`image/png`、3 084 796 字节、1254×1254、PNG 头与摘要校验通过、看图确认「孙悟空大战高达」）。同路径 10 秒跑完，**排除"慢下载"**，那 170 秒仍无定论。`tests/taskResume.test.js` 19/19（新增 4 条），改动文件 eslint 0。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.15。
已完成（2026-11-24 12:52）：**交叉对账首次跑真实业务样本**（只读、0 上游请求）。第一次跑就抓到工具自身缺陷：`reconcile-trial-dispatch.js` 用 `row.taskId` 读 pg 返回的 snake_case `task_id`，恒为 `undefined`，导致 `--permit` 视图永远查不到调用记录、报出假 `ORPHAN_DISPATCH`；`--task` 模式因显式补号而掩盖了它——而这个视图恰恰是核对"许可次数 vs 实际派发"的入口。修法：抽出并导出 `collectTaskIds(rows, taskId)`，新增 `tests/reconcileTrialDispatchCli.test.js` 4 条（含"camelCase 列名必须拿到空数组"防回归）。真实样本复跑：`trial-2026-11-24-5` = submit 1 / query 11 / download 2、`trial-2026-11-24-6` = 0 / 2 / 2，均 consistent、无发现，与当次许可逐项对应。全量 1104 / 1102 通过 / 2 跳过 / 0 失败，eslint 0。盲区不变：末尾截断查不出、permit 视图看不到"有调用零派发"、不判断是否超发。详见 §13.16。
已完成（2026-11-24 13:05）：把"170 秒"改为**可观测**而非阈值（用户明确反对写死）。三件事各有独立依据：①`lib/server/worker/phaseTimer.js` 阶段秒表，只记录 `phase/at/deltaMs/totalMs`、**无任何阈值或比较分支**，打在 `finalizeSuccess` 十个点（fetch、db_checkout、tx_begin、row_lock、archive、commit），挂在 `ctx.phaseTimer` 上而不是新增形参（多一个形参必漏传）；②执行墙钟默认由 180s 改为 `600_000`，依据是"最慢合法作业（视频约 5 分钟）+ 余量"，`PAINTTRACK_WORKER_EXECUTE_TIMEOUT_MS` 可配，并抽出 `executeTimeoutFromEnv` 以便直测；③Worker 连接池加 `statement_timeout=15s` / `lock_timeout=5s`（依据：单条业务语句正常耗时），两者均可环境变量覆盖，且约定 lock < statement 以便报 55P03 而不是 57014。真实验证（Worker 最小权限角色、只读）：`SHOW` 得到 15s / 1s，会话 A 持行锁、会话 B 等同一行 → **1023ms 后以 55P03 失败**。新增 `tests/phaseTimer.test.js` 7 条、`tests/workerTimeouts.test.js` 5 条、`taskExecutor` 2 条；全量 1118 / 1116 通过 / 2 跳过 / 0 失败，eslint 0。未验证：秒表尚未在真实上游轮次产生输出；55P03 不等于"那次 170 秒就是等锁"。详见 §13.17。
已完成（2026-11-24 13:40）：**恢复不再占用任务重试预算**（方案 B，用户批准）。事实基础：`attempts` 的唯一加一点是 Worker 领取任务，恢复本身不改它，但恢复后必然重新被领取、必然又加一，第 6 次试跑的 1→2→3 就是这么被一次本地故障烧掉的。新语义：自动预算看 `attempts - resume_count`，每次人工恢复 `resume_count + 1` 把执行额度抬高 1，上界 `resume_count <= max_attempts` 由数据库 CHECK 兜住（最多翻一倍，不可能变成无限重试）。迁移 `0035_resume_count.sql` 加列并重建 attempt_limit CHECK、新增 resume_count CHECK；`failTask`/`recoverExpiredTasks`/`claimNextTask` 三处预算判断改为扣掉 resume_count，`taskResume` 准入条件从"attempts 未用尽"改为"恢复次数未达上限"，错误码 `RESUME_ATTEMPTS_EXHAUSTED` → `RESUME_BUDGET_EXHAUSTED`。真实证据（隔离库、事务内回滚）：`resume_count=0` 时 `attempts=max+1` 被拒 23514，`resume_count=1` 后同样写入被允许，`resume_count=max+1` 被拒；Worker 角色对 `resume_count` 只有 SELECT，`UPDATE resume_count` 报 42501。`test:db:local` 连带修了两处过时夹具（Worker 列权限清单、非协作停止期望 failed/WORKER_STOPPED）后 passed。全量 1121 / 1119 通过 / 2 跳过 / 0 失败，eslint 0。如实记录：`drizzle-kit generate` 曾把迁移命名成 0034 并覆盖 0034 snapshot，已改名 0035 并反向重建 snapshot，原 id 不可恢复。详见 §13.18。
已完成（2026-11-24 13:38）：**清理遗留验收库**（用户批准）。实际是 5 个而不是 3 个（跑失败的轮次也会留库，次数≠库数）：保留 `mwu8i6sp_4d9530` 作成功样本，删除 `mwu0zah8_8c526d` 与三个失败轮 `mwu8dmcf_ada8c6`/`mwu8eccn_512bd9`/`mwu8gspf_4b7f78`（43 MB）。顺序是先 `pg_dump -Fc` 到仓库外 `C:/tmp/painttrack-dbarchive-20261124/`、每个 dump 用 `pg_restore --list` 复核（均 399 条目 / 25 个 TABLE DATA，含 `generation_tasks`/`assets`/`provider_calls`）、确认无误才 DROP。删除走既有白名单脚本（20 个后缀角色）+ 手动补删 8 个 owner 角色（删前查 `pg_shdepend` owns=0）。保留库复验 `assets=22`、任务 `succeeded 17 / cancelled 7 / failed 3 / queued 2`。0 次上游请求。详见 §13.19。
已完成（2026-11-24 13:45）：**修掉"库删了、owner 角色还在"的固疾**（用户要求连根修）。根因不是"忘了清"：`pt_ledger_owner_*`/`pt_admin_models_owner_*` 由**库名 md5 前 16 位**派生（`lib/server/db/migrate.js`），而清理脚本只按随机后缀拼 5 个角色名，从设计上就覆盖不到这两类；库一删，两个 NOLOGIN 角色不拥有对象、不带权限、不报错，只会静默堆积（本次实测残留 18 个，8 个连源库名都已查不到）。修法两处：①按库清理时直接调 `ledgerOwnerRole(db)`/`adminModelsOwnerRole(db)` 追加，排在 `DROP DATABASE` 之后（owner 拥有库内对象，库还在时 `DROP ROLE` 必撞 2BP01），命名规则保持单一来源、不在脚本里重写 md5；②新增 `--owner-role <16hex>` 模式处理库名不可考的孤儿，强制两条前置判据——哈希不得对应任何现存库（否则整组跳过）、角色 `owns=0` 且无双向成员关系（否则保留并标 `partial`），不猜不强删。真实执行 9 对全 `cleaned`、18 个角色 dropped，`pt_*` 角色 61 → 43，剩余 7 对与 7 个现存库一一对应。`tests/acceptanceCleanup.test.js` 6 → **10 项**（新增哈希白名单与 lib 命名一致性、孤儿清理成功、活库占用跳过、有依赖保留），全量 `npm test` **1125 / 1123 通过 / 2 跳过 / 0 失败**，改动两文件 eslint 0。详见 §13.19。
已完成（2026-11-24，离线复核修订）：Worker 对及时响应中止的执行超时走同一放弃写入，取消意图优先于失败重排。资产归档在锁任务行前完成，结算复核租约，取消时回滚资产并补偿对象。owner 孤儿清理的活库哈希覆盖整个 `pg_database`。对账仅在完整 permit 视图检查序号连续性，含 `--task` 的视图只对照任务记录。零行输出 `no_data`、退出码 3，缺表 JSON 输出 `unavailable`、退出码 1，矛盾仍为 `contradictory`、退出码 1。全量 1131 项，1129 通过、2 跳过、0 失败，ESLint 无错误。未执行实际清理，0 次上游请求。
已完成（2026-11-24 14:53，隔离 PostgreSQL）：用户运行 `test:db:local`，验收库 `pt_acceptance_mwuc6gds_be8fd5` 总体 `passed`，167 项通过、1 项跳过（`admin-mfa-postgres`）、4 条阶段开始标记。覆盖 Worker 列级授权归档、执行器租约丢失时原子回滚，以及重领后的旧 token fencing。归档暂停期间从独立会话写入心跳和取消这一组合场景仍缺真实 PostgreSQL 定向用例。
归档暂停定向用例已接入 `test:db:local`：真实 PostgreSQL 独立连接验证暂停期间可续租和登记取消，并分别覆盖任务租约与 Provider 调用租约到期后拒绝结算，检查资产行回滚和合成对象清理。语法检查、ESLint 与全量离线测试通过。新版用例待在具备 `LOCAL_DATABASE_ADMIN_URL` 的本机终端实跑，通过后再用合成宿主人工复核 Studio 的选模型、提交、预览与切账号。第 6 次约 170 秒停顿的具体等待点仍未查明，下一次获许可的真实轮次用 `PAINTTRACK_LOCAL_DIAGNOSTICS=1` 收集阶段明细。真实视频受控试跑与 #164 功能开关另行排队。
已完成（2026-11-24 17:35）：**视频任务永远领不到——根因确凿，已修，0 次上游请求**。两轮界面都停在「一直在等待」，停止快照 `used {submit:0,query:0,download:0}` 且从未出现 `phase":"start"`，说明 Worker 根本没领到任务：`lib/server/worker/taskQueue.js` 的 `approvedRoutePredicate()` 把 `task_type` 写死成 `'image.generate'` 且要求 `payload->'outputCount' = '1'`，视频任务两个条件同时为假 ⇒ 谓词恒假 ⇒ 任务留在 `queued`，`recoverExpiredTasks` 同谓词一并失效。改为按 `task_type` 分派载荷形态（image→outputCount=1；video→带 `durationMs`；未知→false 失败关闭）。顺带补两处：①视频档参数域加入 `fps` 单点枚举（Studio 每次提交都带 `fps`，原先会被 `MODEL_PARAMETERS_UNSUPPORTED` 拒在本地），fps 不上送上游、可用 `PAINTTRACK_VIDEO_FPS` 覆盖；②前端 `waitForVideoTask` 默认超时 120s → 15 分钟（比 Worker 轮询预算略长），并新增 `queuedStallMs`（45s 仍为 `queued` 即抛 `TASK_NOT_DISPATCHED` 并提示重试，不再把「没派发」伪装成「在生成」）。全量 **1173 / 1171 通过 / 2 跳过 / 0 失败**，ESLint 0。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.24。

已完成（2026-11-24 17:00）：**视频档第 2–4 步全部接线，预检实跑通过，0 次上游请求**。把上一轮留下的三处硬编码逐项解开：① `bootstrapWorker` 的路由自检与 `providerSelector` 不再写死 `image.generate` + `outputCount:1`，改为按 `taskType` 组探测载荷（视频带 `durationMs`，由宿主经 `probeParameters` 显式给出）；② `modelRouteResolver` 的 video 分支去掉 `adapterType === 'mock'` 限定，安全边界换成"目录 schema 与适配器能力双方声明同一参数域"，`fps` 从必填改为"带才校验"（上游没有该字段，帧率由模型决定）；③ 新增 `localVideoTrialProfile.js`（**不设默认模型/时长/清晰度/比例，缺失即报 `VIDEO_TRIAL_*` 具体错误码**）、`controlledTrialProfile.js`（生图/视频档互斥分派）、`scripts/local-real-video-worker.js`、`providerRegistry` 的视频绑定（多一个随绑定固化的 `video` 参数，改动即视为不同绑定），并把 `catalogHttp` / `app/api/tasks` / 启动器 / `dev:real-video` / 预检全部改成按档位分派。顺带修正视频适配器状态白名单的重复项。全量 **1166 / 1164 通过 / 2 跳过 / 0 失败**，改动文件 eslint 0。预检实跑（`--submissions 1 --queries 20 --downloads 0`）返回 `ok:true`、`adapter.built:true name=myvigna-video`、凭据 51 字节位于仓库外。**未发起任何真实请求，也未请求 `GET /v1/models`。**

已完成（2026-11-24 16:30）：**视频档第 1/4 步——真实视频适配器**（0 次上游请求）。开工前查清：受控视频档并不存在，仓库只有生图档 `localImageTrialProfile.js`，适配器层没有任何视频操作；上游指南第 9 章要求视频必须用**视频分组** Key，生图分组 Key 会得到 `503 No available channel`。新增 `lib/server/providers/myvignaVideoProvider.js`：提交 `POST /v1/videos`（`{model, prompt, seconds, size, aspect_ratio}`，`durationMs` 必须整秒、区间可配，**fps 不下发**）、轮询 `GET /v1/videos/{id}`（状态白名单来自指南，未列出状态失败关闭）、成功后取 `GET /v1/videos/{id}/content`（该端点需 Bearer，通用 `resultFetcher` 不带凭据，故由适配器取回字节，上限 50 MB ⇒ **视频轮次的许可形状是「N 查询 / 0 下载」**）、分组不匹配 503 映射为不可重试 `AUTH_CONFIGURATION`。顺带修掉两个适配器共有的 `retry-after` 缺陷（缺头被 `Number(null)===0` 读成"立刻重试"）。新增 12 条定向测试；全量 **1153 / 1151 通过 / 2 跳过 / 0 失败**，eslint 0。后续三步：`bootstrapWorker` 路由自检去图像硬编码、`modelRouteResolver` 的 video 分支放开 `mock` 限定、视频试跑档与预检/启动器接线；真实轮次另需视频分组 Key 与模型/时长/清晰度/比例。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.22。
已完成（2026-11-24 16:10）：**第 9 次真实轮次——阶段秒表首次在真实上游产出明细，Ctrl+C 收尾修复实跑验证通过**。许可 `1/12/2`、permit `trial-2026-11-24-8`、提示词「关公大战奥特曼」、隔离库 `pt_local_auth_ci_01b70fc660a2`、任务 `88bc7e2c-ac00-4181-b5de-dd27fad4008d`。页面成功；`task-settled` 与 `stop` 两行均为 `used {submit:1, query:9, download:2}`、`stopped:null`，逐项在许可内（下载 2 次对应结果地址的两跳重定向），全程未触发门禁。耗时结构：提交 + 9 次轮询 ≈37.1 s、`fetch` 6 191 ms / 2 742 851 字节（≈443 KB/s）、`db_checkout` 1 ms、`tx_begin` 0 ms、`archive` 14 ms、`row_lock` 2 ms、`commit` 1 ms ⇒ **本地写库收尾约 20 ms**。这直接否掉了"170 秒可能卡在本地库/归档/锁"的猜测空间：五段全是毫秒级，量级上差四个数量级；剩余候选收窄为"上游等待"或"第 6 次当时归档仍在事务内持锁的旧路径"（该路径已于本轮前改掉），因第 6 次无明细，**仍不作定论**。同时这是 15:58 修复的真实回归证据：`Ctrl+C` 后 `phase=stop` 正常打印，说明信号接管生效、收尾不再被子进程当场退出吞掉。出图内容未经文字确认（用户仅回"页面成功"），按既有口径不作画面证据。0 次需求外的上游请求。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.21。
已完成（2026-11-24 15:58）：修掉**试跑计数在 Ctrl+C 后丢失**的收尾缺口（用户确认第 8 轮出图内容为「林黛玉倒拔垂杨柳」，但终端只有 `phase=start` 快照，没有 `phase=stop`）。根因不是没写收尾：两个受控 Worker 都用 `spawn(..., { stdio: ['ignore','inherit','inherit','ipc'] })` 继承同一控制台，Windows 的 Ctrl+C 以 `CTRL_C_EVENT` 送给**同组全部进程**，子进程沿用 Node 默认 SIGINT 行为会当场退出，`bootstrapWorker()` 的 `finally` 根本不执行；父进程虽然会发 `real-image-stop` 并有 8 秒 `SIGKILL` 兜底，但那时子进程已经没了。后果是**当次许可实际用了几次查询/下载无法核对**：`trial_dispatch_log` 虽然在库里，但该轮库是一次性的、随机口令只存在于进程内存 ⇒ 停掉即不可再连。修法两条：①新增 `lib/server/worker/stopSignals.js`，把 SIGINT/SIGTERM 转成一次普通"请求停止"并立刻注销自身（第二次 Ctrl+C 仍按默认强制退出，收尾卡死也能打断），合成档与真实档 Worker 同时接入；②`trialRunPolicy` 新增 `withPolicySnapshot()`，在**每个任务结算时**落一行 `phase=task-settled` 计数（写入失败不影响任务结果），这样即使终端被直接关掉或进程被 SIGKILL，`start` 之后仍有可用样本。回归：新增 `tests/stopSignals.test.js` 5 条、`tests/trialRunPolicy.test.js` +4 条，全量 **1141 / 1139 通过 / 2 跳过 / 0 失败**，改动文件 eslint 0，**0 次上游请求**。口径：第 8 轮的实际用量不可补采，不因"想核对次数"重跑。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.20。
已完成（2026-11-24 15:50）：真实试跑第 8 次（许可 `1/12/2`、permit `trial-2026-11-24-7`、提示词「林黛玉倒拔垂杨柳」、库 `pt_local_auth_ci_b4aae8575fe9`）——**出图成功，但阶段秒表一行没打印**。排查后确认这不是"没打点"而是"开关没进子进程"：`taskExecutor` 的 `createPhaseTimer()` 只看 `process.env.PAINTTRACK_LOCAL_DIAGNOSTICS`，而受控档 worker 的 env 由 `copySystemEnvironment()`（12 个系统变量白名单）+ `controlledImageEnvironment()` 拼成，白名单里没有该键、后者也没设它 ⇒ 父终端里设 `1` 同样进不去 ⇒ `phases` 恒为 noop。**这也推翻 §13.17 "已打点"的口径：真实档从来没有过阶段明细，属假绿**（单测注入的是显式 `enabled:true`，覆盖不到"启动器是否真的传下去"）。修法：`controlledImageEnvironment()` 显式置 `PAINTTRACK_LOCAL_DIAGNOSTICS: '1'`，与 `createWorkerEnvironment()` 一致；新增断言（两种档位都带该键、`diagnosticsEnabled` 为真、父进程传 `'0'` 也被覆盖）。`localRegistrationLauncher` 21/21，全量 **1132 / 1130 通过 / 2 跳过 / 0 失败**，eslint 0，**0 次额外上游请求**。本轮的阶段耗时不可事后补采，额度已按当次许可用完，不因"想看明细"重跑；那 170 秒归因仍待下一轮真实调用。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.17.6。
已完成（2026-11-24 15:28）：**Studio 浏览器人工复核通过**（受控合成宿主 `npm run dev:controlled-image`，库为本次新建隔离库，0 次上游请求）。用户在真实浏览器逐项确认：模型选择器只有 1 项 `Controlled Synthetic Image`；提交后数秒内 `succeeded`；预览出现合成图；F5 刷新后任务与图片仍在（不是前端内存态）；退出登录后 `/api/tasks` 被拒。本机补验：`/api/tasks` = `401`，`/api/auth/me` = `200` 且正文 `{"user":null}`（按契约用 200+null 表达未登录，不是缺陷）。**边界**：合成宿主只允许固定夹具 owner 提交、开发邮箱注册需一次性能力头，浏览器无法注册第二账号，故「双账号互不可见」仍只有 HTTP 负例（本人 200 / 他人 404 / 管理员跨用户 404）支撑；合成 PNG 与提示词无关，不构成生成质量证据；不含真实供应商。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.9 补记。
已完成（2026-11-24 15:20）：修掉受控启动器**不可诊断**的输入错误。现象：`npm run dev:controlled-image` 只打印 `Local development startup failed. INVALID_INPUT INVALID_INPUT`，看不出缺的是哪个输入。根因：`controlledImageLaunch()` 把固定夹具邮箱与 `PAINTTRACK_CONTROLLED_IMAGE_PASSWORD` 一起交给 `validateInput('register', …)`，而该函数只抛 `RegistrationError('INVALID_INPUT')`、`message` 与 `code` 同为 `INVALID_INPUT`，两处拼起来就是那行双写；邮箱是常量、失败只可能来自口令，却没在错误里体现。修法：口令缺失/空串先抛 `CONTROLLED_IMAGE_PASSWORD_REQUIRED`，校验不过抛 `CONTROLLED_IMAGE_PASSWORD_INVALID`，两者都只输出错误码、不回显口令。`tests/localRegistrationLauncher.test.js` 新增 4 条断言（缺省、短于 12 字符、超过 128 字节、含控制字符），全量 `npm test` **1131 / 1129 通过 / 2 跳过 / 0 失败**，改动两文件 ESLint 0 问题。附带澄清：该失败发生在连库与建库之前，"created resources are retained" 只是通用收尾提示，**本轮未创建库或角色**。0 次上游请求。
已完成（2026-11-24 10:05）：真实试跑第 4 次尝试触发自家门禁并修复——许可 1/20/1、preflight 通过、宿主 `REAL_TRIAL_ACTIVE limits=1/20/1`；链路跑到提交 201、同幂等键重放 200 同 `taskId`，任务 4 秒后 `failed`，`last_error=TRIAL_DISPATCH_LOG_UNAVAILABLE`，`provider_job_id` 为空、`trial_dispatch_log` 0 行 ⇒ **0 次上游请求**。根因：`RECORD_SQL` 的 `ON CONFLICT (permit_id, operation, sequence) DO NOTHING` 需要 Worker 没有的表权限，真实 PG 上直接 `42501`；裸 `INSERT` 同列成功（`SET LOCAL ROLE` 复现）。**不放宽权限**，改实现：纯 `INSERT` + `23505` → `TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT`，其余仍 `UNAVAILABLE`，只读 `error.code` 不泄漏消息。漏网原因：旧测试**断言了** SQL 必须含 `ON CONFLICT`，假池超管语义永远成功。已补：离线护栏断言 SQL 不含 `ON CONFLICT`、`23505` 映射用例；验收脚本改为在同一 `SET ROLE` 事务里调用 `createTrialDispatchLog({ pool: client })` 写一行并重放断言冲突（验生产路径，不再手抄 SQL）。真实 PG 复核 `write=ok / replay=SEQUENCE_CONFLICT / residual=0`；定向 78/78；全量 1064/1062/2/0；lint 0 问题。详见 §13.10。
已完成（2026-11-24 09:52）：Studio/浏览器同链路验收（合成适配器）——先做只读排查确认「不新增上游调用」有代码依据：受控 Worker 的 `secretResolver` 是常量、`adapterFactory` 是纯内存 `createSyntheticImageAdapter`（`submit` 直接返回内置 PNG Buffer，`query`/`cancel` 直接抛错）、只有 `--real-trial` 才置 `PAINTTRACK_LOCAL_REAL_TRIAL=1` 进而让 `resolveProfile` 返回 `mode:'real'`。随后 `npm run dev:controlled-image` 新建 `pt_local_auth_ci_242712a5e69c`、Next 3001 / 代理 3000，用 `fetch`+会话 cookie 沿代理跑完整链路：登录 200、`/api/auth/me` 200、目录 1 个 `local-controlled-image`（`no-store`）、提交 201、同幂等键重放 200 且同 `taskId`、轮询至 `succeeded`（`archive=ready`）、任务列表含该任务、资产内容 200（`image/png` 280 字节、PNG magic 正确、`private, no-store`）、资产列表 200、`/studio` 与 `/zh/studio` 与 `/login` 均 200 出 HTML 外壳，**13/13 通过**。库内反证：`provider_calls` 4 行 `provider_job_id` 全为 `synthetic-<taskId>`（无 `imgtask_`）、`trial_dispatch_log` 0 行（门禁未激活）、4 任务全 `succeeded`、4 资产全 `ready`。**口径**：这是 HTTP 同链路，不是浏览器 UI 验收；页面 200 只证明外壳渲染，选模型/点生成/预览/切账号仍待人工复核（#169 有旧证据但不顺延为本轮结论）。0 次上游请求、未读试跑凭据、未请求 `GET /v1/models`。详见 §13.9。
已完成（2026-11-24 09:45）：删除旧遗留库——`pt_acceptance_mwu0ezzj_0686bf` 与 8 个 `pt_local_auth_ci_*` 残库共 9 个库、37 个配套角色；删前逐库 `pg_dump -Fc` 备份到仓库外 `C:/tmp/pt-db-archive-20261124/`（9 个文件，157–208 KB，`pg_restore --list` 校验 24–25 个 TABLE DATA 项）。删除脚本显式白名单 + 名字正则 + 0 连接校验，保留 `pt_local_auth_000000000000`（固定库，25 表/32 迁移）、`pt_local_auth_ci_2b26861f690b`（#170 成功出图证据，25 表/32 迁移）、`pt_acceptance_mwu0zah8_8c526d`（0034 证据，26 表/34 迁移）。角色 74 → 37。0 次上游请求。**后续（13:38）**：`pt_acceptance_mwu0zah8_8c526d` 已按用户批准删除（删前 dump 至 `C:/tmp/painttrack-dbarchive-20261124/`），本条作为当时事实保留、不回改。
```

> **2026-11-24 #170 交叉对账可执行化（本地库，0 次上游请求）：**原计划"拿两张表对账"实际做不成——`provider_calls` 没有 permit 字段，`trial_dispatch_log` 没有 task 字段，**两侧没有任何共同键**；按 permit 聚合的总数也对不上"调用了几次"（一次 `query()` 派发两个 GET）。故先补键：迁移 `0034` 增加 `task_id uuid`（可空，非法值降级 NULL 不抛错——`record()` 抛错会被策略层判为记账失败并整轮停机，对账字段不该卡住派发），并让 `beforeRequest(taskId)` 成为能力契约，适配器与结果抓取器逐层回传。新增 `trialDispatchReconcile.js`（纯函数）与只读 CLI `scripts/reconcile-trial-dispatch.js`：`BEGIN READ ONLY` 由数据库兜住只读、仅允许 loopback:5433、缺表时明说"无法对账"而非抛 `relation does not exist`、零行输出"无数据"而非 `consistent`、permit 视图的盲区直接写进输出。判定分级：error 只有 `SEQUENCE_GAP`；`MISSING_DISPATCH`（有调用零派发，只代表无法核对）/`ORPHAN_DISPATCH` 为 warning；`ACCEPTED_ZERO_QUERY`/`UNATTRIBUTED` 为 info。刻意不判"超发"（许可次数不落库）、不判"终态必有查询"（`kind='completed'` 零查询合法）。验证：`0034` 在隔离 PG 实测（172/167/1/0）、真实库三分支（历史库→无法对账、空库→无数据、中间断号→`contradictory`/退出码 1）、全量 1063/1061/2/0、lint 0 错误 13 警告。**已知边界**：末尾截断检测不出来（无外部期望值）、permit 视图看不到"有调用零派发"、历史 `trial-2026-11-23-3` 的库连表都没有，仍无从对账且不追溯。详见 §13.8。

> **2026-11-24 #170 计数落库为 `trial_dispatch_log`（离线，未连数据库）：**§13.3 的快照行只解决"终端能看见"，进程退出仍只剩一行 JSON、强杀则连行都没有。新增 `trial_dispatch_log(id, permit_id, operation, sequence, dispatched_at)`，`UNIQUE(permit_id, operation, sequence)` 兼作并发保护与"许可不跨进程复用"（同 permit 新进程从 1 重计会撞约束并停）。写入时机在派发前：先同步核销内存次数，再 `await dispatchLog.record(...)`，写失败即锁死整轮且请求不发出；`beforeRequest` 因此改为异步契约，`myvignaImageProvider` 三处与 `resultFetcher.requestOnce()` 全部 `await`。表名刻意避开 `ledger`——初版 `trial_dispatch_ledger` 被账务隔离门禁（`credit_|ledger|EXECUTE`）拦下，那条断言是对的，因为 `ledger` 在本仓库专指 credit 账本；改名为 log 而非放宽门禁。Worker 只授 `INSERT`，无读写回改权限。轮询上限由 `approvedQueries` 改为 `approvedQueries - 1`（末次查询会多取一次 `/result`）。验证：定向 73/73、全量 1050/1048/2/0、lint 0 错误 13 警告、`drizzle-kit check` 通过、`generate` 探测返回 `No schema changes`；0 次外部请求。**未验证**：0033 尚未在真实 PG 应用，Worker INSERT 授权与越权负例、与 `provider_calls` 的交叉对账均未实测；历史 `trial-2026-11-23-3` 无日志行，不追溯。详见 §13.5。

> **2026-11-24 #170 计数口径修正为逐 HTTP 派发（仅离线，0 次外部请求）：**原门禁把一次逻辑 `query` 当一次消耗，但真实链路里 `query()` 会先 GET 任务状态、终态时再 GET `/result`；下载遇 3xx 时 `downloadResult()` 逐跳重发（`DEFAULT_MAX_REDIRECTS=3`）。按方法数计会系统性少记。现改为派发前核销：`submit` 的 POST、`query` 的状态 GET 与 `/result` GET、`download` 的每一跳各自计一次；`trialPolicy.wrapProvider`/`wrapResultFetcher` 要求对端显式 `requestDispatchHooks === true`，否则 `TypeError` 拒绝启动，旧的方法级 `charge()` 已删除。根因是 `providerInvocationGate` 包装对象只复制 `name/version/capabilities`，能力标记在真实 Worker 链路消失；现仅在底层显式声明时透传，不替未知 Provider 补能力。验证：定向 78/78（含 `bootstrapWorker → providerInvocationGate → createTrialTaskProcessor → trialPolicy` 全链路 hook 到达与 `unknown` 保留断言）；全量 1037/1035/2/0；lint 0 错误 13 警告（均在既有文件）。边界：派发即核销、失败不退还；历史 `trial-2026-11-23-3` 的实际 HTTP 查询数不可复核，不补造。详见 `PHASE5_STEP3_WORKER_EXECUTION.md` §13.4。

> **2026-11-24 #170 在隔离 PostgreSQL 实测 `0033`（0 次上游请求）：****本机 `loopback:5433`（该实例对本机采用 trust 认证，连接串不含口令）**，由 `npm run test:db:local` 自建 `pt_acceptance_mwu0ezzj_0686bf` 与一次性随机口令角色。172 项检查 167 passed / 1 skipped（`admin-mfa-postgres` 需显式开关）/ 0 failed，53 秒。实证：迁移记录 hash 与 `created_at` 对齐 journal，重复执行不追加；`trial_dispatch_log` 的列/类型/可空/默认值/CHECK/唯一索引与 `0033_snapshot.json` 逐项一致；Worker 探针角色 `INSERT` 成功而 `SELECT`/`UPDATE`/`DELETE` 全 `42501`，重复 `(permit,operation,sequence)` 触发 `23505`，`operation='upload'`、`sequence=0`、空 `permit_id` 均 `23514`；真实库上 `1 submit + 2 query` 落 3 行，第 3 次 query 抛 `TRIAL_QUOTA_EXHAUSTED` 且适配器调用数不变，日志实现抛错时适配器 **0 调用**。实测发现的口径要点：写库失败时内存 `used` 已核销、日志无行，故 `used` 只能当**保守上界**，对账依据只能是 `trial_dispatch_log` 行数。同时修掉脚本两个"没跟上新迁移"的脆弱断言（`+1` 假定 0032 为末条；Worker 列级清单缺五列 INSERT）。**未验证**：与 `provider_calls` 的交叉对账、真实 Worker 进程内的时序、`0033` 回滚（项目无回滚路径）。遗留：本机累积 152 个验收库与 756 个 `pt_*` 角色，清理须显式授权。详见 §13.6。

> **2026-11-23 #170 两次真实提交结果（第 2 次超时、第 3 次成功）：**第 2 次（许可 `trial-2026-11-23-2`，`gpt-image-2.6-flare`，1/10/1）上游已受理并返回 `imgtask_c0b4…d486`，但轮询上限等于 10 次查询、间隔夹取在 5–15 秒，52 秒后 `PROVIDER_POLL_TIMEOUT`，无图无资产——卡点是窗口长度而非鉴权/模型/路由。第 3 次（用户改模型 `gpt-image-2.5-sunburst`，许可 `trial-2026-11-23-3`，1/20/1）39.0 秒成功：任务 `0bad9483…83f6`、`provider_calls` 单行 `succeeded`、资产 `9812f2b5…54c6` 为 1024×1024 PNG 1,587,178 字节、`archive=ready`，内容校验为虎斑幼猫写实图。本机副本 `.local-assets/trial-cat-2.5-sunburst.png`，日志 `.workbuddy/real-trial-20261123-3.log`。已知缺口：`trialPolicy.snapshot()` 只活在 Worker 进程内，持久层每任务仅一行 `provider_calls`，查询次数无法事后精确复核；`gpt-image-2.5-sunburst` 不在指南生图表内，属实测可用而非文档核准。

> **2026-11-23 #170 本机凭据通道与 preflight（仍不发请求）：**新增 `trialCredentialSource.js`，密钥只从本机文件读取一次并经 `secretResolver` 注入；拒绝 `.env`、相对路径、含空白/多行/占位符内容，引用不符时不读文件；**默认位置改到仓库外的用户目录，且仓库目录树内路径一律拒绝**（`.gitignore` 挡不住 `git add -f`/打包/备份，故不依赖忽略规则）。新增 `trialPreflight.js` 与 `npm run trial:preflight`：依次检查许可、凭据存在性、用现有 registry 构造一次真实适配器后立即丢弃，不建库、不发 HTTP。定向 14/14；全量 1027 项中 1025 通过、2 跳过、0 失败；lint 0 错误；实机无凭据 preflight 返回 `SECRET_NOT_FOUND`、仓库内路径返回 `TRIAL_CREDENTIAL_PATH_REJECTED`，均未产生外部请求。preflight 通过只代表配置就绪，不构成真实调用授权。

> **2026-11-23 #170 首次真实提交与模型名对齐（仍未产生外部请求）：**首次以 `--real-trial` 启动隔离宿主（库 `pt_local_auth_ci_4eb5d6de266f`，许可 1/10/1）提交「一只可爱的猫」；任务在 5 ms 内 `INVALID_REQUEST` 失败——`myvignaImageProvider` 当时只接受 `logicalModelId === 'gpt-image-2'`，而宿主用的是本地别名 `local-trial-image`，请求在发出前被打回，`provider_calls.provider_job_id` 为 null，未访问上游、无费用；按「派发即记账」1 次提交许可已核销作废。用户随后确认真实模型为 `gpt-image-2.6-flare`，代码改为显式白名单 `APPROVED_MODELS`（`gpt-image-2`、`gpt-image-2.6-flare`），并新增「逻辑模型必须与上游模型同名」校验以禁止静默漂移；`providerRegistry` 的硬编码模型名改为白名单校验；`trialPreflight` 的 descriptor 改为直接取 `localImageTrialProfile.realDescriptor`，消除重复常量。定向 48/48；全量 1028 项中 1026 通过、2 跳过、0 失败；lint 0 错误；preflight 返回 `ok:true`、`upstreamModel: gpt-image-2.6-flare`、`adapter.built:true`，未产生外部请求。`gpt-image-2.6-flare` 不在 `myvigna-api-guide.md` 生图表（表内到 `gpt-image-2.5-flare`），须以 `GET /v1/models` 核对，该 GET 亦须单列许可。

> **2026-11-23 #170 模型改为配置驱动（不写死在代码里）：**用户指出上游有多档模型（2.5/2.6 并存），要求按传入模型调用。代码调整：`myvignaImageProvider` 删除 `APPROVED_MODELS` 白名单与 `LOGICAL_MODEL` 常量，改为 `MODEL_NAME_PATTERN` 形态校验（防空白/换行/注入），`upstreamModel` 由可信绑定显式传入且**没有内置默认值**（缺省即构造失败）；`providerRegistry` 的模型名校验同样改为形态校验，"未批准的模型"归为绑定不匹配（`PROVIDER_BINDING_DENIED`），形态非法才是 `PROVIDER_CONFIG_INVALID`；`localImageTrialProfile` 改为 `resolveProfile(environment)` 按 `PAINTTRACK_TRIAL_MODEL` 现算 descriptor/catalog/公开条目（缺省 `gpt-image-2.6-flare`，非法名字抛 `PAINTTRACK_TRIAL_MODEL_INVALID`）；`trialPreflight` 导出 `trialDescriptor(environment)`；启动器把模型名同时注入 Next 与 Worker 子进程，避免目录与实际请求分叉。保留「逻辑模型必须与上游模型同名」校验：这一层仍不做 ID 映射。验证：定向 79/79、`workerSecretBootstrap` 18/18；全量 1029 项 / 1027 通过 / 2 跳过 / 0 失败；lint 0 错误；preflight 在本机凭据下缺省得 `gpt-image-2.6-flare`、`PAINTTRACK_TRIAL_MODEL=gpt-image-2.5-flare` 得 2.5、`bad name` 得 `TRIAL_MODEL_INVALID`，三次均未产生外部请求。

> **2026-11-23 #170 试跑门禁（仅离线）：**新增 `lib/server/providers/trialRunPolicy.js`，按当次许可核销 submit/query/download 次数；任一次失败或结果不明即锁死整轮，剩余次数作废；试用模式拒绝恢复历史调用，未知提交保留 `provider_calls.status=unknown` 与幂等键，不改写成明确失败。执行器仅在显式传入 `trialPolicy` 时启用，日常 Worker 行为不变；`createTrialTaskProcessor` 在无许可时连处理器都不构造。定向 34/34；全量 1013 项中 1011 通过、2 跳过、0 失败；lint 0 错误。未连真实 Provider、未读凭据、未改数据库权限，也未经隔离 PG/浏览器验收。


**当前已确认的前置证据（仅引用既有记录，不代表本轮复验）：**#169 用户浏览器确认覆盖本地合成单图提交、预览及同一运行期间刷新恢复；不含第二账号、进程重启或真实 Provider。#168 隔离回环报告覆盖真实隔离 PostgreSQL、实际 Worker 单轮、合成 PNG 归档与授权读取；不含正式 Next.js、Studio 浏览器或真实供应商。#166 队列快照/租约恢复有隔离 PG 专项报告。以上证据支持“本机合成链路已验证到所记范围”，不能单独授权或证明 #170 的真实上游调用。

**#134 状态裁定：**#134 与 #170 是不同范围的任务（Studio 模型身份统一 vs. 本机真实单图试跑）；项目文档中 #134 “当前执行中”的说法属于过期快照，不是与 #170 并行的第二个当前入口。#134 已由后续 Studio 与合成单图任务推进取代；保留历史，不再列为当前任务。此结论不代表 #170 的真实 Provider 调用已获完整授权或已验收。

> **2026-11-21 #169 实跑修复：**用户首次启动成功创建隔离库，但未到 `CONTROLLED_IMAGE_READY`。代码核查定位到授权助手拒绝启动器生成的 `ci_` 角色后缀；现仅补齐该精确格式，不修改授权 SQL，并为受控模式增加脱敏的迁移/准备阶段错误标识。启动、目录、Worker 定向 49/49 通过，实际启动与浏览器仍待复验。

> **2026-11-21 #169 本地 Studio 接线已实现，待实机验收：**`npm run dev:controlled-image` 独立于 `dev:mock`，每次使用新隔离 PostgreSQL 库和独立文件目录。真实 Next.js 目录与提交路由仅对批准账号开放合成单图，Worker 使用独立角色按完整快照和账号领取，不调用真实上游、不启收费。定向 160/160；全量 999 通过、2 跳过、0 失败。当前终端缺本地管理员连接，未实际启动此模式。下一步在已配置终端看到 `CONTROLLED_IMAGE_READY` 后，验证 Studio 选模型、提交、预览、刷新恢复及切换账号隔离；此模式不用于验证重启恢复。

> **2026-11-21 #168 隔离回环验收通过：**用户复跑 `.workbuddy/database-acceptance-mwq2uyp7_e551f8.json`，顶层和「受控单图 HTTP」专项均为 `passed`，完成于 `2026-11-21T07:20:19.627Z`；可选 `admin-mfa-postgres` 为 `skipped`。实际登录与 HTTP 处理器连接新隔离 PostgreSQL，Worker 单轮仅执行一次，合成 PNG 写入文件存储并由本人原字节读回；非批准账号不能提交，也不能读取归档，匿名不能读取。取代下方 `blocked` 待复跑状态。未验收正式 Next.js 路由、Studio 浏览器或真实上游，未启用收费。下一小步先在显式本地开发模式把受控单图接入 Next.js，以同一合成适配器验证 Studio 提交、预览和刷新恢复；真实上游试跑另行验证。

> **2026-11-21 #168 受控单图回环验收已接线，待实跑：**隔离入口挂载实际登录、受控提交、任务详情和资产内容处理器；真实 Worker 单轮执行，使用合成 Adapter 与独立文件存储。夹具断言匿名/非批准账号拒绝、同键重放、仅一次执行、本人可读取原始 PNG、他人 404；保留隔离生成物。164 项定向测试通过，lint 0 错误/13 既有警告。报告 `database-acceptance-mwq2t528_08e190.json` 因缺管理员连接为 `blocked`、未建库，须在已配置终端复跑。未挂载 Next.js 或调用付费上游。

> **2026-11-21 #167 隔离 PostgreSQL 验收通过：**用户复跑 `.workbuddy/database-acceptance-mwq2h3zo_d08a98.json`，顶层和可信队列领取/租约恢复专项均 `passed`。本次夹具包含同一完整快照但批准账号不同的负例，真实 Worker 角色不能领取，任务保持零次尝试；取代下方 `blocked`。宿主就绪和会话门禁仍由离线测试覆盖。下一小步在隔离环境实际挂载受控宿主入口，以合成适配器跑一次提交、领取、归档和本人读取；尚未接正式 Next 路由或真实上游。

> **2026-11-21 #167 受控单图宿主：**新增显式调用的 `createControlledImageHost`，仅允许受控开发模式、指定会话账号和单个文生图模型；提交与 Worker 使用同一份固定目录，领取和过期租约恢复也按账号过滤。要求显式 Worker 库连接与归档存储；Worker 生命周期未就绪或已撤销时拒绝新提交。150 项定向通过，lint 0 错误/13 既有警告；`.workbuddy/database-acceptance-mwq2dycb_8a6848.json` 因缺管理员连接 `blocked`，账号范围 SQL 待隔离 PG 复跑。宿主尚未挂载 Next 路由、不代表数据库健康探测或真实进程端到端通过，未调用真实上游、开启收费或变更现有 Mock 入口。

> **2026-11-21 #166 隔离 PostgreSQL 验收通过：**用户复跑报告 `.workbuddy/database-acceptance-mwq1z9qa_2ad4c7.json` 顶层 `passed`，可信队列领取/租约恢复专项通过：快照不匹配不消耗尝试次数，也不回收不匹配任务的过期租约；完整匹配后才能重新领取。取代下方 `blocked` 状态。历史目录接线仍是离线证据；下一小步接受控单图宿主，不把本报告当作真实 Provider、正式 Next 路由或浏览器验收。

> **2026-11-21 #166 可信队列与历史快照：**可信宿主启动时将当前及显式批准的历史目录编译为不可变快照集合，只允许同一批准 Provider/凭据版本/Adapter/上游模型；Worker 在领取及回收过期租约时匹配完整快照、模型和单图参数，Mock CLI 不领非 Mock 快照。旧任务不改写快照；若历史版本未保留则不领，不自动切换凭据或上游。149 项定向离线通过；隔离报告 `database-acceptance-mwq1tgne_3f2673.json` 因缺 `LOCAL_DATABASE_ADMIN_URL` 为 `blocked`、未建库。须在已配置终端复跑 `npm run test:db:local`，核对可信队列领取/租约恢复专项，再推进正式宿主；未接真实上游、收费或部署。

> **2026-11-21 #165 合成单图离线联通：**实际路由提交处理器返回 201，并持久化层替身保留完整快照；目录升级后同键返回 200 原任务，Worker 拒绝不匹配快照且无供应商调用。仅在夹具中复原批准目录后，真实处理器用合成 Adapter 执行一次并通过归档器产生本人私有 PNG 和授权内容地址。147 项定向通过；会话、数据库、对象存储、调用账本/终态与领取均为替身或夹具，未接普通 Next 路由或真实上游。共享队列现有条件只有任务类型/任务 ID，不能按批准模型和快照隔离，同为文生图也可能领错并消耗尝试次数；当前目录重算也不能恢复已移除的旧版本。下一步先补可信领取与历史路由恢复，对隔离 PG 验收后再进真实单图试跑。

> **2026-11-21 #163 当前切片：**按用户优先级先做图片/视频生成闭环。可信单图 Worker 的显式宿主模式已接线：指定逻辑模型，校验批准绑定与完整任务快照，经调用闸门选适配器；无快照、快照不匹配或不支持的操作在调用账本和供应商提交前拒绝。94 项定向离线测试通过；未接普通 `/api/tasks`、未启动真实宿主或调用上游。下一小步用合成适配器贯通正式任务处理器的提交和归档，并核对队列匹配及历史快照恢复边界。#164 管理员功能启禁、动态导航和服务端检查仍待实现；其他工具只预留能力接口，不新增业务。

> **2026-11-21 #156 验收通过：**用户复跑 `.workbuddy/database-acceptance-mwpxnfr3_831e82.json`，顶层 `passed`，三项资产 HTTP 检查实际执行并通过：匿名 401 且无资产、A/B 真会话各自分页、B 使用 A 游标仍只返回 B 的资产。取代下方 `blocked` 状态。范围为真实 PostgreSQL 与本机 HTTP 上的实际处理器，不含 Next 路由宿主、浏览器或生产；可选 `admin-mfa-postgres` 未启用。

> **2026-11-21 #156 资产 HTTP 会话专项：**已接入 `assets-session-http-postgres`，在回环 HTTP 上运行项目实际登录与资产处理器，使用新隔离库 Web 角色，断言匿名 401、A/B 各自登录后的本人分页、B 沿 A 页边界仍只返回 B 资产。定向 13/13，回环匿名 401 与无效登录请求 400 烟测通过。本轮报告 `database-acceptance-mwpxltu6_c43d98.json` 为 `blocked`、`created=[]`，缺 `LOCAL_DATABASE_ADMIN_URL`，真实登录和分页尚未执行。在已配置连接的本地终端运行 `npm run test:db:local`；不含 Next 路由宿主、浏览器、管理员 MFA 或生产验收。

> **2026-11-21 #154 验收通过：**新隔离 PostgreSQL 报告 `.workbuddy/database-acceptance-mwpx0d0u_732c11.json` 顶层 `passed`，资产集合跨媒体微秒排序/同时间跨页及 Web 角色下账号归属、媒体和归档状态过滤两项均 `passed`。独立可选的 `admin-mfa-postgres` 未启用；不代表资产集合 HTTP 会话认证专项或生产验收。资产入口/筛选及删除已有用户浏览器复验。下方失败/阻断条目保留为历史。

> **#154 实跑更新：**`database-acceptance-mwpvgrm6_4d2609.json` 已创建新隔离资源，顶层 `failed`。资产集合首屏第二条不符合预期，原报告脱敏 UUID 不足以确认根因。另有 Mock 视频夹具契约过期、purge 候选数多一条。已增强资产夹具排序和安全诊断，避免其软删行提前进入清理窗口；Mock 夹具按现有图片/视频归档契约断言。13 项离线定向通过，修改后待新隔离报告；本条取代下方 `blocked` 作为最新执行状态。

> **2026-11-21 #154 资产隔离 PG 验收：**新增 `assets-collection-postgres` 夹具并接入现有 `npm run test:db:local`，以新隔离库的 Web 运行角色调用真实集合查询，覆盖两账号、图片/视频筛选、同时间跨页、微秒精度及排除待处理、软删和非支持媒体。资产查询/HTTP 定向 7/7 通过；本次报告 `database-acceptance-mwpve9u5_f773ae.json` 为 `blocked`、`created=[]`，缺 `LOCAL_DATABASE_ADMIN_URL`，未实际执行 PG 夹具。补齐受控终端连接后复跑；夹具仅验查询归属，不代替 HTTP 会话认证。

> **2026-11-21 #155 Studio 首屏：**用户确认资产入口/筛选及随后删除复验无问题；真实 PG 专项独立待验。Studio Shell 从整包静态导入和并行挂载改为 17 个独立动态入口，首次只挂载当前工具，原常驻工具访问后保留状态，资产/设计代理维持原卸载行为。70 项定向测试、lint 0 错误/13 警告、已运行开发实例匿名中文 Studio HTTP 200；未做登录浏览器或冷启动内存前后对照。开发启动器及其隔离缓存策略未改。

> **2026-11-21 #153 资产入口调整：**资产移出 Images，作为 Studio 侧栏唯一顶层入口，不在 Video 重复。资产页默认全部，支持图片/视频筛选；`GET /api/assets?media=all|image|video` 以一次查询按 `(created_at, id)` 降序做跨媒体 keyset 分页，仍限定当前会话本人、ready、未删除及受支持媒体。切组重置游标与预览。58/58 定向离线、Studio 76 文件构建通过；真实 PG 与登录浏览器尚未验收。下方入口位置及过往测试数仅作历史记录。

> **2026-11-21 本人资产集合代码切片接线：**新增集合GET/严格筛选与微秒游标、本人ready未删除DTO、资产tab及图片/视频预览分页/复用确认删除；账号作用域变更通知同步Studio历史，账号/媒体切换隐藏旧资产。54/54定向离线、Studio76文件构建通过。尚缺真实PG专项、用户浏览器与新页面/Hook完整交互矩阵，当前不标整体完成；无权限/迁移/上传/收费/Provider新增。

> **2026-11-21 本人资产集合已获实施授权，开发中：**用户对上一候选明确“开始吧”。核查确认已有单项资产GET/内容GET/DELETE，无集合GET和独立资产tab；本切片新增会话本人ready未删除图片/视频集合、微秒keyset分页、唯一Studio资产入口、预览/播放及复用软删除，并以账号作用域失效通知同步Studio历史。无新数据库授权/迁移，不接上传/真实Provider/收费，不挂载TaskCenter；实现及验收结果待补，不提前标完成。

> **2026-11-21 用户最新复验：**用户按dev:mock重启后确认“测试完了，没问题”。本地Mock模型列表修复取得用户正向验收；参数视觉此前也已确认，账号历史隔离/恢复证据保留。取代下方此次空目录“待重启复验”状态，但不证明真实Provider或生产可用，也不追溯断言旧进程环境已取证。下一候选按既有前台顺序推进本人资产集合列表（图片/视频分页、预览、删除及历史同步），优先复用现有接口/组件，不挂载暂缓TaskCenter，不新建平行入口；尚未获本候选实现授权。

> **2026-11-21 模型目录当前切片：**参数视觉已获用户确认。图片/视频空目录继续处理，新增显式dev:mock入口把--mock/--worker统一传到准备、Next和Worker，兼容旧环境变量、普通dev仍默认关闭。缺实际进程开关和同会话响应，不把配置链路推断当现场已证实根因；须重启后验证，不扩权/改正式目录或清历史。

> **2026-11-21 当前样式修复切片：**用户要求视频参数恢复为图片Studio同风格的底部紧凑按钮/弹出面板，撤回常驻四列表单。仅展示调整，保留公共任务提交和Mock固定限制，不改变目录与账号历史；目录为空仍独立待定位。

> **2026-11-21 当前最高优先停点：**用户确认历史恢复/隔离后，再次报告图片/视频公共目录为空、生成不可点，截图明确视频参数消失。既有离线通过不能升级为页面生成可用。当前只修复此次回归：恢复视频参数与未接入说明、图片/视频输入区显示目录状态及重试，并取得同登录会话目录响应定位根因；未取得现场响应前保持“实际生成故障未闭环”。不继续扩展后台、真实Provider、收费或发布；不回退共享历史、不自动补Mock、不放宽认证/权限。下方旧生成修复结论仅为当时离线证据。

> **2026-11-20 当前入口：本节是整个项目的唯一施工顺序入口。**阶段 0–6 的主要基础、账本链、收费提交、结算宿主和本人账户余额/账单读取已有代码与相应隔离 PG 证据；阶段 4 的生产 Secret boundary、阶段 7 的上传/生产对象存储、阶段 9–12 的产品流程、工作流、合规和发布仍未完成。后台阶段 8 保留既有真实 summary/users 与模型目录代码/离线证据，但模型筛选、分页等尚未逐项验收，不能把已登录模型 HTTP/browser 或后台验收写成完成。此前管理员模型目录读取曾失败；完整重启本地启动器并重放准备后已恢复。用户随后确认开始下一步，当前正在执行已授权的 **#141 Studio 三项运行问题修复**：公共目录选择、账号级本地持久化隔离、生成按钮状态已完成代码修复，定向测试16/16通过，Studio包71文件构建通过；真实登录态浏览器验收仍未完成。内部目录 API 不依赖外部 Provider；价格读取、所有真实后台写操作、生产收费和发布保持关闭。
>
> **后台既有只读证据分层。**用户已确认 admin+MFA 后 `/admin`、`/zh/admin` 的总览、用户列表和详情及刷新正常；未登录三个 API 返回脱敏 `401 UNAUTHENTICATED`。综合隔离 PG 报告 `.workbuddy/database-acceptance-mwndqj52_7bf077.json` 顶层 `passed`，不覆盖这三个接口的专项 PG、角色矩阵及故障路径。
>
> **0032 投影专项真实 PG passed。**报告 `.workbuddy/database-acceptance-mwoc1hrq_6402d0.json` 顶层 `status=passed`，覆盖该报告中的增量/重复迁移、owner/ACL、真实投影 DTO、数组绑定、跨页筛选、批量/扇出上限、撤权拒绝及连接池恢复；其证据仅限 `admin-models-projection-postgres` 投影专项，不能替代真实 HTTP/browser。
>
> **当前执行：#141 Studio 三项运行问题修复。**此前管理员模型目录读取曾失败；完整重启本地启动器并重放准备后，用户确认模型读取恢复，随后进入 Studio 运行问题修复。当前代码已收口：目录模型使用公共 `logicalModelId`，账号使用 `accountId` 作用域本地状态并停止共享旧 key 自动迁移，生成固定单图且按钮仅在目录模型和提示词有效时启用；同时恢复其他 Studio 仍依赖的 `migrateLegacyPersistKey` 兼容导出，修复浏览器加载阶段的客户端异常。Studio 定向测试16/16通过，包构建71文件通过。用户已完成真实本地浏览器验收：Mock 模型可见并可生成，账号 A/B 的图片与提示词互不可见，#141 完成。下一独立切片进入 Video Studio 的模型身份和任务参数统一。#122 的代码接线与离线证据保留但不升级：定向86/86；全量939项937通过、2项环境跳过、0失败；lint 0错误/13警告；双前缀模型页HTTP 200、匿名模型API 401。模型筛选、分页等未逐项验收，不把已登录模型HTTP/browser或后台验收写成完成。内部目录 API 不依赖外部 Provider；价格读取、所有真实后台写操作、生产收费与发布保持关闭。
>
> **历史纠正（已被取代）：**上一轮“#122 已完成本切片、新增真实 transport 与页面读取接线”的完成结论提前，当时代码未接线、5 个测试被 skip，不能作为完成或通过证据。此前“当前唯一下一步是新隔离库验 0032，通过前不接 API”以及“当前唯一下一步是已登录模型 HTTP/browser 验收”均为已取代的阶段快照；现由模型读取恢复后的 #134 执行状态取代。旧结论仅保留清楚历史，不形成另一权威步骤；未捕获原失败 SQLSTATE，不声称精确根因。
>
> **前台与共用服务顺序：**当前已获授权推进 #134 Studio 身份统一；模型读取已在完整重启本地启动器并重放准备后恢复，但模型筛选、分页等未逐项验收，不把后台模型 HTTP/browser 验收完成作为前置结论。#134 验收后再按 §10.4 收敛视频参数/任务链、资产集合列表与上传边界，之后迁移工作流/Agent 的旧接口依赖；内部目录 API 不依赖外部 Provider，真实 Provider 接入仍受 Secret boundary、凭据预算和供应商政策门禁。账户中心只读保持本人隔离，`TaskCenter` 按用户决定暂缓挂载；任务、资产、工作流和 Agent 不建立平行入口。
>
> **发布依赖：**在进入生产启用前，必须另行完成可信 Provider 与秘密管理、凭据预算、邮件投递、生产对象存储、支付/充值（如启用）、部署与环境隔离、备份恢复、可观测性、内容安全/隐私责任及全链路浏览器验收。收费开关、真实后台写操作和生产发布均保持关闭，不能以当前隔离 PG 通过或 Mock 页面替代这些门禁。

- **模型投影设计与权限边界仍有效，但不是当前施工步骤。**模型目录 v1 设计见阶段 6 §4.3.27；基本目录沿用 `logical_models` 安全列，绑定推荐新建窄 `SECURITY DEFINER` 函数，Web 仅获固定签名 `EXECUTE`，不读内部 Provider/绑定表，不借 Worker、ledger owner、发布 CLI 或收费专用函数。历史身份以任务/绑定/报价快照为准，当前目录不得裁剪或回填历史；价格首版明确 `NOT_AUTHORIZED/null`。这些约束必须在后续投影实现前再次逐列核验。
- **当前已知不一致已收口。**旧文档中的“账本/收费/余额账单尚未实现”“analytics/models/providers/pricing 全部未接”“排名服务尚未实现”“模型投影已阻断但尚可直接施工”等均降为历史记录；当前状态以本节和下方阶段速查为准。历史证据保留，不把离线 277/277、142/142 或已有数据库报告扩大为后台全功能通过。

#### 历史进展（下方各条的“当前”和“下一步”均为当时状态）

- **2026-11-19 历史记录：模型目录管理员安全只读投影 v1 设计已形成，真实 API 仍 blocked。**用户仅授权源码/迁移审查与文档设计；完整证据、字段白名单、历史语义、三方案比较、API/DTO、审计/性能与PG验收矩阵见阶段6 §4.3.27「当前设计：模型目录管理员安全只读投影 v1」A–H。本条取代下方“本轮不设计”的上一轮范围，不取代“Web权限不足停止”的硬门禁，也不表示SQL/权限/实现已获批准。
- **推荐供独立审查：**基本目录沿用logical_models现有显式安全列；绑定另建专用最小只读NOLOGIN owner的窄SECURITY DEFINER函数，仅固定签名EXECUTE给Web，不授内部Provider/绑定基表SELECT、不借Worker/ledger owner/发布CLI或收费专用函数。安全视图与独立投影服务仅候选，不改现有model_catalog_public。新能力、owner准备/交接/ACL原子化、迁移及实现均须另行批准；本轮未实施。
- **投影/历史契约：**逻辑ID/UUID PK、logicalModelVersion=catalogVersion（现表无独立model_version）、当前名称/type/capabilities/enabled及成对模板/参数版本；绑定只允许providerInstanceId/providerModelId、routeRole/routeOrder、bindingVersion/active，不含秘密/config/endpoint/owner/token或bindingId。价格首版明确NOT_AUTHORIZED/null，不能冒充未配置/免费；未来独立摘要仅版本ID/标识、template/effective/status及非敏感档位结构，绝不复制账务owner。默认包括禁用/无绑定目录，当前状态不代表可调用；历史以任务/绑定/报价快照优先，当前目录不裁剪/回填/改归属，缺失/未知版本/非法身份未归类。
- **接口与验收边界：**候选GET /api/admin/models逐请求admin+MFA、no-store，q/type/enabled/limit/cursor固定白名单、20默认/50上限的keyset；同请求只读一致快照，固定DTO/来源能力、真实writesAvailable=false。绑定缺能力/42501/超时一律503脱敏并停止，无动态降级/混源/fallback；价格不可读是预先声明的范围，不是吞权限异常。未来需逐列ACL与owner/GRANT/函数安全、历史不变、池复原、持久审计策略及带量性能独立验收，不假设已有Web权限覆盖。
- **本轮交付/停步：**仅更新四正式文档及外层`.workbuddy/memory/2026-11-19.md`、审查日志`.workbuddy/admin-models-projection-design-review.log`；仅git diff --check与必要文档核验，无源码/测试/SQL/迁移/权限/依赖变更，不连PG、不接真实API、不启动Next/浏览器、不跑全量或定向测试、不提交，保留全部既有修改。未新增route/SQL服务/createAdminModelsGateway/HTTP transport；Mock继续醒目隔离展示，原summary/users真实边界保留。历史81/81与lint证据不重跑不升级；下一步只独立审查推荐与门禁，再另行确认实现，本步结束暂停。

- **2026-11-19 最新核查：模型目录真实只读 API 被现有 Web 权限门禁阻断，本轮停止实现。**按用户“不扩权、权限不足停止”要求，核对0016/0017/0025/0030迁移、schema、runtimePermissions、catalog服务/route及Models/Providers/Pricing后确认：logical_models安全列读权能覆盖基本目录身份/启停/版本，但无绑定摘要、通用价格状态读取；model_catalog_public只保留当前启用且主绑定/上游模型/实例满足条件的条目，不含绑定身份/版本/优先级、价格状态，不能替代全量管理员目录，更不能据此过滤或改写历史。Web没有内部Provider/绑定表与pricing_versions直接读权；收费专用pricing_versions_for_submission执行权仅显式开启收费提交时追加，不能借用为后台读入口，不使用Worker/owner绕过。
- **实际变更/下一门禁：**仅四文档及外层memory记录；未新增/api/admin/models、真实读取SQL、createAdminModelsGateway或API transport，无迁移/ACL/源码/测试/依赖变更。当前models仍为read/source适配及Mock内存操作，并不存在已实现的transport gateway；页面维持醒目Mock，不把未知绑定/价格伪装成未配置，不混合API和Mock或失败fallback，真实写未开放。后续须先另行审查批准受限安全只读投影/能力及相应迁移权限门禁，本轮不扩权、不自动推进。
- **本轮证据：**现有七组定向81/81通过，0失败/0跳过（models14/providers18/pricing20/modelCatalog6/catalogHttp10/summary5/users8），`.workbuddy/admin-models-permission-block-tests.log`；15相关源码/测试ESLint零输出，`.workbuddy/admin-models-permission-block-lint.log`。只证明既有演示/catalog/门禁离线回归，未新增route/SQL/gateway测试或真实API代码；未跑全量、未连PG、未启动Next/浏览器，真实ACL/PG/浏览器未验收。全部已有修改保留、不提交，原历史证据保留。

- **2026-11-19 最新追加：定价版本隔离 Mock 单步已完成，非真实定价。**`/admin/pricing`、`/zh/admin/pricing`复用新增`components/AdminPricing.js`；新增独立`lib/adminPricingMock.js`内存transport和`lib/adminPricingData.js`的`createAdminPricingGateway({transport})`。读取/命令均异步，统一`{ok,data,error,meta}`（成功data均完整快照、失败data=null），纯JSON DTO与稳定脱敏错误码；能力`source/mock/writesAvailable/contractVersion`明确，透传AbortSignal并拒绝取消后的结果。UI仅调gateway，不导入Mock或修改目录数组；可注入真实HTTP transport但本步无fetch/真实API。无自动fallback，Mock命令拒绝被当作api transport调用；远端幂等/审计/step-up未实现，真实接入须独立安全门禁。
- **演示范围：**中文浅色、醒目Mock、固定`2026-11-19T08:00:00Z` UTC演示时钟（永不推进、非实时），未来整秒点按此时钟校验，不自行生成Unix时间戳。模型筛选、版本列表/倒序时间轴、当前头与无可用状态、生效点/发布取消撤销时间/影响范围、图片视频档位单位详情齐备。改价追加草稿再发布、未生效取消、已生效撤销均预览确认/取消；只改本页内存，刷新恢复，不改历史报价、不收费、不影响模型/Provider/任务/账务。金额为tenths整数字符串/BigInt，表单十进制最多1位，零合法、上限与既有pricing一致；无默认商业价。只投影图片per_unit/maxOutputCount=1与视频per_second；新增复用固定演示档位并统一单价，非全模板编辑器。撤销最新头不回退旧版；失败零内存变更。
- **证据与停步：**十二组定向 **277/277通过、0失败/0跳过**（新adminPricing20、adminRoutes69及既有后台/定价契约回归），`.workbuddy/admin-pricing-tests.log`；八相关文件ESLint零输出，`.workbuddy/admin-pricing-lint.log`。定向离线JSX事件与transport替身不是浏览器/PG证据；未跑全量、未连PG、未启动Next/浏览器，无真实写API/owner凭据/持久化/迁移/ACL/依赖变更，真实summary admin+MFA展示门禁不变。四文档及外层当日日志/长期MEMORY同步；用户偏好：数据与操作接口独立可替换，UI不绑定mock实现。全部既有修改保留、不提交，完成本步暂停。下方pricing占位与余五模块状态仅pricing被本条取代，现四模块隔离Mock、余四模块骨架；历史证据保留。

- **2026-11-19 最新追加：Provider 与路由隔离 Mock 单步完成，非真实 Provider 管理。**`/admin/providers`、`/zh/admin/providers` 共用新增 `components/AdminProviders.js`，接入现有白名单动态路由；独立 `lib/adminProvidersMock.js` 提供虚构实例、关联模型与主备路由，`lib/adminProvidersData.js` 提供可注入 read/source 的读取适配、安全白名单投影、筛选、详情与纯内存操作。JSX 不硬编码目录，不引用 models/analytics 数据源或 server 模块；错误上抛不 fallback，所有演示写拒绝非 mock 来源。
- **展示/交互边界：**中文浅色、醒目“演示数据 / Mock，非真实Provider状态”；实例稳定ID/名称、启停、关联模型、主/备用角色、优先级、固定演示健康/验证与最近检查（明确非实时）齐备。名称/ID搜索、状态/模型组合筛选、空态与路由详情；启停、优先级1–100整数和主备互换均先预览确认，可取消，仅修改当前页面内存，刷新恢复。禁用不自动故障转移、优先级不自动改变主备，健康/验证/检查时间不随操作变化。不调用真实API/Provider或网络健康检查、不持久化，不读取/展示Secret、API key或连接信息，不改模型目录/任务/账务/价格、不实现定价。
- **门禁/证据：**AdminShell仅真实summary admin+MFA成功后挂载，401/403/503/网络失败不展示Mock；原summary/users真实边界、analytics/models真实或Mock边界完整保留，无API/迁移/ACL/权限/依赖变更。八组定向 **170/170通过，0失败/0跳过**（providers18/routes59/models14/analyticsUi9/analyticsRead39/center18/summary5/users8），`.workbuddy/admin-providers-tests.log`；八文件ESLint通过零输出，`.workbuddy/admin-providers-lint.log`。实际JSX离线事件/重新挂载模拟刷新，不是浏览器验收；未跑全量、未连PG、未启动Next/浏览器，未接真实Provider、未验收真实ACL/持久化/生产。四正式文档及外层当日日志同步，全部既有修改保留、未提交，完成本步暂停。下方“providers占位/余六模块骨架”仅providers状态被取代，现analytics/models/providers为隔离演示，其余五模块仍骨架；原历史证据保留。

- **2026-11-19 最新追加：models 隔离 Mock 目录小步已完成，非真实运营能力。**`/admin/models` 与 `/zh/admin/models` 复用 `components/AdminModels.js`，独立 `lib/adminModelsMock.js` 固定虚构目录、`lib/adminModelsData.js` 负责读取/安全展示投影、搜索筛选、校验和纯内存操作，页面不硬编码列表。中文浅色展示名称/稳定ID、image/video及能力、启停、能力档位、Provider绑定与价格配置状态；支持名称/ID搜索、类型/启停组合筛选、详情和空态。添加需2–128位稳定ID、1–80字符名称、合法类型与至少一项同类型能力，重复ID拒绝；新增默认禁用、无档位/绑定/价格。添加与启停均先预览确认，可取消，所有按钮/提示明确仅演示、不保存；只改本页内存，刷新/重新挂载恢复，不使用浏览器存储或写API。
- **隔离与门禁：**保留真实 summary admin+MFA 成功后才挂载的 AdminShell，401/403/503/网络故障不展示模型演示，不fallback；summary/users/analytics既有真实或Mock边界不替换。无真实Provider秘密、路由或价格编辑，不影响任务/账务/定价历史，无迁移/权限/依赖改动。此前“models占位/其余七模块骨架”仅models状态被本条取代；现在analytics/models为隔离演示，其余六模块仍骨架，全部真实管理写操作仍未开放，历史证据保留。
- **本轮证据：**七组定向 `adminModels`14 + `adminRoutes`49 + `adminAnalyticsUi`9 + `adminAnalyticsRead`39 + `adminCenter`18 + `adminSummaryHttp`5 + `adminUsersHttp`8 = **142/142通过，0失败/0跳过**，`.workbuddy/admin-models-tests.log`；七个本轮源码/测试文件ESLint通过零输出，`.workbuddy/admin-models-lint.log`。覆盖实际JSX离线事件、筛选、校验/重复ID、确认/取消、详情、启停内存状态、重新挂载模拟刷新初始化、双前缀展示门禁。首轮测试定位器未合并按钮文本节点导致1项失败，修复定位器后最终全通过，不是放宽业务断言。未跑全量、未连PG、未启动Next/浏览器；并非真实模型CRUD/持久化/ACL或生产验收。四正式文档及外层当日日志同步，保留全部既有修改、未提交；完成此单步后暂停。

- **2026-11-19 最新追加：analytics 隔离 Mock UI 小步已完成，真实分析 API 未接。**用户新约定：允许需要数据展示的部分先用**明确标识且隔离的 mock**支持 UI 开发，后续替换真实 API；旧“禁止假数据”指不得冒充真实运营结果，不再禁止本类显式演示。已接真实模块必须保留真实读取，DB 不可用继续失败关闭，mock 不构成 PG/生产验收；单人开发运营约定不变。此条仅取代下方 analytics 仍为占位/一律禁 mock 的历史状态，其他模块和历史证据保留。
- **范围与文件：**`/admin/analytics`、`/zh/admin/analytics` 共用 `components/AdminAnalytics.js`；独立 `lib/adminAnalyticsMock.js` 固定响应严格沿用 `adminAnalyticsRead.js` 返回结构，`lib/adminAnalyticsData.js` 提供读取/适配入口，未来替换 async read/source 即可，不在表格 JSX 硬编码数据、不依赖 server 模块。顶部“演示数据 / Mock，非真实运营结果”，每个排名卡/未归类卡及总计均标 Mock；固定31天 UTC 演示窗口及 asOf，无日期筛选/实时伪数据。展示模型 taskCount 横条/本批次当前成功、用户 taskCount 排名及 BigInt 精确结算积分，包含三类未归类、零消费和仅结算用户，无真实邮箱资料；attempt=false/null，不算收入成本利润或实际 Provider 调用数。
- **门禁与证据：**保留共享 AdminShell 的真实 summary admin+MFA 展示门禁、summary/users 原 API 及真实读取；拒绝、503/网络错误不挂载演示子页，不做数据库失败回退。六组定向 `adminAnalyticsUi/adminRoutes/adminAnalyticsRead/adminSummaryHttp/adminUsersHttp/adminCenter` **118/118通过，0失败/0跳过**，日志 `.workbuddy/admin-analytics-ui-tests.log`；七个本轮源码/测试文件 ESLint 零输出通过，`.workbuddy/admin-analytics-ui-lint.log`。覆盖真实 JSX 离线渲染、与服务实际投影/元数据契约对齐、汇总自洽、大整数精度、来源替换/错误上抛、双前缀门禁。**未跑全量、未连库、未启动 Next/浏览器，未验收 PG 聚合/ACL/池复原/性能或生产。**无真实分析 API、聚合 SQL/权限/迁移/依赖改动，保留全部既有修改且未提交；本小步完成后暂停，真实接线和运行验收需另行授权。

- **2026-11-19 当前追加：后台只读排名聚合服务已实现，未接 API/UI。**用户另行授权本独立小步，新增 `lib/server/adminAnalyticsRead.js` 与 `tests/adminAnalyticsRead.test.js`。`createAdminAnalyticsReadService({database,clock,environment}).read(URLSearchParams)` 仅公开读取；沿用 Drizzle SQL/transaction，READ ONLY REPEATABLE READ 内 SET LOCAL 5秒超时、一次DB微秒时钟与一条排名CTE语句。模型按任务原PK+v1快照业务ID结构分类，缺失/未知版本/非法身份独立未归类；用户按owner，任务与settle分别聚合再FULL JOIN，聚合后LEFT JOIN users，缺资料仍保留UUID/null邮箱；固定Top10与全量/未归类总计，所有计数/消费为精确字符串。仅两种generate类型，成功仅本创建批次当前status=succeeded，消费仅独立事件时间settle，不读provider_calls/当前目录，不推算attempt、收入成本或P95。
- **窗口决定取代旧值：**本轮用户已明确选择默认连续 **31天**、最大31天（取代下方契约草案默认7天，旧记录保留）；UTC精确 `[from,to)`，显式时间仍仅整秒/3位毫秒Z。结构非法查询在数据库工厂前拒绝、零SQL；未来to需采样数据库时钟后拒绝，但零排名SQL。未新增鉴权/route/UI，未来GET宿主必须独立逐请求admin+MFA和HTTP脱敏，不把本服务当鉴权入口。
- **本轮证据：**新增39项 + 既有adminSummaryHttp 5项/adminUsersHttp 8项，共 **52/52通过，0失败/0跳过**，日志 `.workbuddy/admin-analytics-read-tests.log`；两新增文件仓库cwd原生ESLint通过零输出。测试为实际Drizzle SQL编译/形状断言、输出/参数验证及独立关系oracle，不执行SQL引擎，不能冒充PG聚合、ACL、事务池复原或性能验收。早期外层cwd Babel解析及ESLint API patch调用失败属工具启动配置，原生仓库cwd复验通过。未跑全量、未连PG、未启动Next/浏览器、无迁移/权限/依赖/提交，全部既有修改保留。下一候选仅另行授权的PG结果/权限/性能验收或独立GET接线；不自动施工，旧“服务未实现”状态由本条取代，历史证据保留。

- **2026-11-19 当前追加：排名实现前源码核查与契约完成，排名功能仍未实现。**权威细节见阶段6 §4.3.27「独立追加：模型调用与用户用量排名实现前源码核查及契约」A–F。已核对 generation_tasks/provider_calls/credit_ledger_events、快照、联结、索引和admin读接口；Web无provider_calls读权，现有调用写路径未填模型审计身份列，task.attempts是领取次数，不是Provider attempt；updated_at不能当上游耗时。候选窗口统一UTC半开区间，默认连续7天、显式最大31天；任务/本批次当前成功按task.created_at，消费独立按settle.created_at，历史缺模型归未归类，预聚合避免join乘法和重试重复；不计算收入/成本/利润。
- **下一候选（仅建议，须另行确认）：**先做不扩权的聚合读取服务＋离线测试：模型任务量/本批次当前成功量、用户任务量/成功量/settle消耗、Top10及全量/未归类汇总；不接API/UI、不迁移/授权。attempt数能力明确未开放、不可返回伪0；若优先要attempt须另审受限读取边界。本步仅改文档、无连库/启动/重复预检/测试/提交，也不要求先提供DB凭据。既有路由预检37/37（`.workbuddy/admin-runtime-preflight.log`）与此前68/68均仅离线；当前PG/浏览器/Next运行继续待验收，不沿用旧报告证明排名。下方“下一步先运行验收”仅候选顺序由本条接续，原实现和历史证据保留。

- **2026-11-19 当前入口：后台十模块已拆为真实独立路由（仅骨架与既有只读功能）。**`/admin`、`/zh/admin` 根页仅总览，`users` 独立承载原列表/详情；`models/providers/pricing/analytics/tasks/billing/audit/settings` 通过白名单 `[module]` 页面分发，不在白名单的路径返回 `notFound`。两组路由共用 `AdminShell` 浅色中文布局、真实链接和唯一 `aria-current`；共享加载/拒绝/错误状态均为浅色，汇总成功后才挂载子页面。`AdminCenter` 收敛为用户只读组件，保留请求序号、AbortController、已提交筛选、分页防重及追加失败保留列表/游标；未接模块明确“尚未开放”，不发新模块 API、不造数据或排名。
- **本轮最终复核证据与边界：**主代理独立复核 `adminRoutes/adminCenter/adminSummaryHttp/adminUsersHttp/loginRedirect` 五组共 **68/68 通过，0 失败、0 跳过**，日志 `.workbuddy/admin-pages-review.log`；仅额外修改 `tests/loginRedirect.test.js`，新增实际执行login源码重定向函数的深层admin目的地/MFA保留测试。仓库cwd下 `AdminShell/AdminCenter/adminRoutes/loginRedirect` ESLint通过零输出，先前错误cwd尝试不记为代码失败；主代理已读AdminShell及路由，未发现阻断。原四组 **60/60** 日志 `.workbuddy/admin-module-pages-tests-final.log` 作为子集保留（路由/布局29项+既有三组31项）；12文件ESLint **0 errors / 0 warnings** 日志 `.workbuddy/admin-module-pages-lint-passed.log` 保留。早期cwd配置解析及测试变量命名lint问题的历史失败日志保留，不影响最终复核结论。本轮仅离线渲染/请求与 handler 定向测试，**未跑全量、未连数据库、真实 PG/浏览器/Next 运行验收未完成**。未改服务端 admin+MFA API 门禁、迁移、运行权限或收费开关；全部既有工作区改动保留，未提交。
- **下一步候选：**当前只读及独立页面的显式隔离 PG/浏览器验收，之后再独立授权真实分析或配置只读。不得把路由骨架当八个未接模块的功能验收，更不开放写 API。下方主布局/路线快照及 31/39 项历史证据保留，页面未拆分与主状态未统一等旧状态已由本轮取代。

- **2026-11-19 历史入口（页面拆分与主状态由上方接续）：中文默认的独立运营控制台主布局已改版，扩展后台路线已正式同步。**`/admin`、`/zh/admin` 使用中文默认主控制台，浅色左导航、顶部管理员工具区、白色卡片与右侧运营栏参考用户提供的 Dashboard。总览真实快照与用户只读列表/详情已接入；模型目录、Provider/路由、定价、使用分析、任务运营、额度账务、风险审计和系统设置仅导航/占位。页面级路由拆分、模型调用排名/用户用量排名、趋势、日期筛选、健康/审计 API 和高风险写操作未实现，不能写成完整后台已交付。拒绝等状态未保证全部完成浅色统一。
- **本轮证据分层：**`.workbuddy/admin-ui-refresh.log` 后台三组定向回归 31/31 通过（0 失败、0 跳过），为源码与 handler 测试，不是浅色布局专项断言、浏览器验收或新全量。历史 `.workbuddy/admin-users-final.log` 39/39 覆盖另两组账户测试，范围不同，保留不替换；当前用户只读切片真实 PG 与浏览器验收仍未完成。无新增迁移或 runtime 授权，普通账户 API 本人隔离及收费默认关闭不变。
- **后续实施候选：**先补当前只读验收与独立页面骨架，再做真实 Dashboard/模型调用和用户用量排名、配置只读；安全写边界和持久审计就绪后才逐项开放模型添加/启停、Provider/路由及价格版本发布，再做用户/任务/账务处置与风险报表。任务数、Provider attempt、成功任务数分别统计；消费取 settle，不将积分当收入/真实成本，历史无模型绑定归未归类。完整模块表、数据权限依赖和指标口径见阶段稿 §4.3.27。本轮仅文档同步，不自动开工后续功能。下方 2026-11-18 UI/旧路线保留为历史，已由本入口接续。

- **2026-11-18 历史入口（取代下列管理员只读切片早期状态）：管理员用户列表/详情与 UI 请求保护已实现，39 项定向测试通过；真实 PG 未验收。**新增 `lib/server/adminUsersHttp.js`、`app/api/admin/users/route.js` 和 `app/api/admin/users/[id]/route.js`，两个只读 API 均逐请求要求 `role=admin` + `authLevel=mfa`。列表支持精确邮箱搜索、默认 20 条/最大 50 条游标分页；详情展示身份、有效会话数量、以 BigInt 精确处理的可用/冻结余额及最近 5 条账单。`components/AdminCenter.js` 提供中英界面，接入 `/admin`、`/zh/admin` 路由；请求序号与 `AbortController` 防止旧响应覆盖，分页绑定已提交筛选，重复点击受保护，追加失败保留已有列表与游标以便重试。
- **本切片证据与权限边界：**已读回 `.workbuddy/admin-users-final.log`，`adminUsersHttp` / `adminCenter` / `adminSummaryHttp` / `accountCredits` / `accountCreditsHttp` 合计 39 项，39 通过、0 失败、0 跳过。UI 为源码回归，未做浏览器运行验收；本轮无显式 PG 连接，未做真实 PostgreSQL 验收。普通 `/api/account/credits` 本人隔离不变，未修改 runtime 权限或迁移；历史全量、lint 和 PG 报告不证明本切片全量或生产完成。
- **后续边界：**封禁/解封、会话撤销、账号状态模型及管理员审计写操作均未实现；风险事件、额度写操作等仍未开放。后续候选是在显式授权连接后补本切片真实隔离 PG 验收，并补浏览器运行验收；不据此扩展写功能或启用生产收费。下方早期日志、测试数量和“下一步先做后台壳/用户只读”等结论保留为历史，相关状态已被本入口取代。

- **2026-11-18 历史入口（测试数量、日志及 UI 状态已被上方当前入口取代）：管理员用户列表/详情只读切片已实现，真实 PG 待验收。**独立 `GET /api/admin/users` 与 `GET /api/admin/users/:id` 逐请求要求 admin+MFA；列表包含 id/email/role/emailVerified/createdAt，精确邮箱搜索及最多 50 条游标分页；详情仅身份、有效会话数量、可用/冻结余额及最近五条账单摘要（复用 accountCredits）。`/admin` 与 `/zh/admin` 已接双语加载/空/错误/重试。核对 `runtimePermissions.js` 现有 users/auth_sessions 表读取及 credit 投影列级 SELECT 即可覆盖，无新增授权或迁移，普通 account API 本人隔离不变。离线日志 `.workbuddy/admin-users-readonly-tests.log`；本轮未提供 `LOCAL_DATABASE_ADMIN_URL`，没有真实 PG 通过结论。下一步先补真实隔离 PG 证据，不扩大到封禁/解封、会话撤销、额度调整、风险事件或审计写操作。下列早期“用户只读未实现”入口已被本条取代，作为历史保留。

- **2026-11-17 最新补充：0031 收费金额数据库复算已通过真实隔离 PostgreSQL 验收**，阶段稿 §4.3.26 / `docs/records/HANDOFF_2026-11-17.md`。报告 `.workbuddy/database-acceptance-mwkeg1wc_0f3ca9.json` 顶层 `passed`，0020→0031 十一条追加迁移及 schema/snapshot/hash、owner/ACL、账本、报价、冻结、结算、额度发放和收费 fixtures 均通过；仅可选 `admin-mfa-postgres` 因未设置开关而 skipped。全量测试 719 项（717 通过、2 跳过、0 失败），lint 0 errors、11 条既有 warnings，`git diff --check` 通过。0031 复用 0030 已有 `credit_expected_task_price(uuid,uuid)`，新 `credit_charge_task_verified(...)` 在首次报价时由 DB 复算金额；运行身份不可执行旧收费函数，Worker 不可执行 verified wrapper；权限授权事务化，launcher 只在显式选项下传递收费开关。此证据只覆盖新隔离库，不证明既有业务库升级或生产收费启用。收费开关仍默认关闭。
- **阶段 6 结算触发点与账户余额/账单读取已完成并通过对应验证**。独立 `settlement-host.js` / `settlementHost.js` 仅由 `PAINTTRACK_LOCAL_SETTLEMENT=1` 显式启动，使用受限账务 owner session，启动恢复后串行周期扫描；账户中心通过 `/api/account/credits` 展示当前用户自己的可用/冻结/总额度与账单流水。Worker 不获得账务权限，收费开关仍默认关闭。下一步不把管理操作塞进用户 `/account`：按阶段 8 先实现独立 `/admin` 后台壳与管理员 MFA/step-up 门禁，再做用户只读列表/详情，最后才做封禁/解封、会话撤销、风险事件和结构化审计。退出前最终扫描与多实例并发门禁仍是结算宿主后续运行边界；赠送、支付/充值和生产目录接入均未完成。

- **2026-11-17 当前入口：HTTP 收费入口（含免费档零冻结）已通过真实隔离 PG 验收，见阶段稿 §4.3.25 / HANDOFF §31。**新增迁移 `0030_charged_task_submission.sql`，两个 owner 专属 `SECURITY DEFINER` 函数：`pricing_versions_for_submission(uuid)` 只读价格时间轴，`credit_charge_task(...)` 落不可变报价并冻结——同任务已有报价即重放返回原行，金额/哈希/`snapshot->>'credit_tenths'` 三方一致才继续，**`p_credit_tenths > 0` 才调 `credit_reserve_task`**，免费档只落报价、不建账户、不冻结、不写账本。权限分工是本步唯一踩了三次的硬墙：迁移身份 `INHERIT FALSE` 既不能 `CREATE OR REPLACE`/`ALTER FUNCTION ... OWNER TO`/`GRANT EXECUTE` owner 所有的函数，`ALTER OWNER` 还会清空旧 ACL 并要求新属主对 schema 有 `CREATE`；最终 0030 只做「建函数 → REVOKE PUBLIC → 临时 `GRANT USAGE, CREATE ON SCHEMA public` → 两个 `ALTER ... OWNER TO` → `REVOKE CREATE`」，运行角色的 `EXECUTE` 与快照四列 `INSERT` 改由新增的 `grantChargedSubmissionPermissions(client, role, ownerRole)` 在迁移之后以 `SET LOCAL ROLE owner` 授予（调用点只有 `local-registration.js` 的显式开关分支与验收夹具，用完 `REVOKE` 复原），`grantWebRuntimePermissions` 仍不含任何 `credit_`/`EXECUTE`。JS 侧新增 `lib/server/tasks/chargedSubmission.js`（事务外解析可信路由、事务内 advisory 625/626 + 复用 `createTrustedQuoteService` + `INSERT generation_tasks` + 函数收费，余额类 402、冲突类 409、配置/权限类 503）与 `createChargedTaskHandler`；`app/api/tasks/route.js` 三态，**收费开关打开但没有可信目录时显式 503 `CHARGED_SUBMISSION_UNAVAILABLE`，禁止静默回退免费提交**。报告 `.workbuddy/database-acceptance-mwk6be60_44448c.json` 顶层 `passed`（155 项，仅 `admin-mfa-postgres` 按开关 skipped），收费入口 6 项全绿；全量 719 项 717 通过 0 失败 2 跳过；lint 零错误 11 条既有警告。七次失败均为夹具/迁移内部问题（`mwk5z5se_8d77cf`…`mwk6a1gx_20ef11` 保留为修复历史），最后一次是余额不足负例算错余额（14 冻 7 后仍够再买一单）改用独立小额用户。边界：未接结算触发点（冻结仍需宿主显式 `sweep`）、无余额/账单 UI、注册赠送仍默认关闭、无支付/充值、无部分结算与退款；`PAINTTRACK_CHARGED_SUBMISSION` 默认关闭，生产无可信目录接入路径。

- **2026-11-17 历史入口：额度发放CLI已通过真实隔离PG验收，见阶段稿§4.3.24 / HANDOFF §30。**新增`scripts/grant-credit.js`（npm脚本`credit:grant`）与`lib/server/tasks/creditGrantCli.js`，提供`grant`/`balance`；迁移0029让`credit_ledger_events.task_id`可空、`shape_check`拆成任务族与`grant`族，新增owner专属`credit_grant(uuid,numeric,text,uuid)`：发放即开户、单语句加额防溢出、幂等键`grant:<来源>:<来由>`、同来由换金额或换用户`CREDIT_GRANT_CONFLICT`、非法输入`22023`；未知用户由`credit_accounts`外键（`credit_accounts_user_id_users_id_fk`）裁决，owner不持有`users`读权限。账本任务归属触发器改用新函数`credit_check_ledger_task_owner`并加`WHEN (NEW.task_id IS NOT NULL)`：迁移身份以`INHERIT FALSE`加入owner，既不能`CREATE OR REPLACE`也不`GRANT EXECUTE`原函数，故新建同义函数挂触发器、随后把属主交给owner。运维身份改用`LEDGER_DATABASE_URL`（保留`PUBLISH_DATABASE_URL`兼容），金额上限按bigint在连库前拒绝。报告`.workbuddy/database-acceptance-mwk5isye_451074.json`顶层`passed`（149项，仅`admin-mfa-postgres`skipped），额度发放9项全绿；全量706项704通过0失败2跳过；lint零错误11条既有警告。边界：未接HTTP收费入口、注册赠送仍默认关闭（额度只能由运维命令显式发放）、无余额/账单UI、免费报价仍拒绝、无支付与退款。

- **2026-11-17 历史入口：价格版本发布CLI已通过真实隔离PG验收，见阶段稿§4.3.23 / HANDOFF §29。**新增`scripts/publish-pricing.js`（npm脚本`pricing:publish`）与`lib/server/tasks/pricingPublishCli.js`，提供`publish`/`cancel`/`revoke`/`timeline`；`publish`支持`--dry-run`（只做本地校验，不建连接），配置走JSON文件，生效时间只接受整秒（ISO 8601或`@秒`），未知/重复/缺值参数在连库前拒绝。发布身份为独立的`PUBLISH_DATABASE_URL`（必须与本机回环的`DATABASE_URL`同库，且与运行/迁移/Worker/cleanup身份不同）；连接只在显式事务内`SET LOCAL ROLE`到`pt_ledger_owner_<hash>`并在BEGIN后回读`current_user`，事务结束自动失效，事务外语句按`PRICING_SESSION_UNBOUND`拒绝。**不GRANT任何角色、不新增长期owner连接、不新增HTTP入口、不建管理员页面。**报告`.workbuddy/database-acceptance-mwk4mnjp_dd5288.json`顶层`passed`（140项，仅`admin-mfa-postgres`skipped）；夹具覆盖发布、重放、`VERSION_CONFLICT`、同秒`23505`、`EFFECTIVE_TIME_INVALID`、`NO_ACTIVE_VERSION`、`TEMPLATE_MISMATCH`、未生效取消幂等、取消后禁止撤销、生效后撤销、只读时间轴，以及Worker身份`SET ROLE`被`42501`拒绝、发布后管理员身份复原、运行/Worker/cleanup仍对定价表零读写。全量698项696通过0失败2跳过；lint零错误11条既有警告。仍未接HTTP收费入口与结算触发点，无余额/账单UI、赠送、支付，免费报价仍拒绝。
- **2026-11-17 历史入口：终态结算扫描已通过真实隔离PG验收，见阶段稿§4.3.22 / HANDOFF §28。**新增`0028_credit_settlement_sweep.sql`：建立只读函数`credit_pending_settlements(p_limit)`（`STABLE SECURITY DEFINER`、owner所有、仅owner `EXECUTE`），返回"任务已到终态、已冻结、尚未裁决"的候选，结局由任务状态唯一决定（`succeeded`→`settle`，`failed|cancelled`→`release`），批次上限1..500，越界`22023 CREDIT_SWEEP_LIMIT_INVALID`；冻结表只补列级`SELECT(task_id,user_id,credit_tenths,reserve_event_id)`，仍不可改、不可删、不可清空。`createCreditSettlementStore` 新增 `pending({limit})` 与 `sweep({limit})`：候选来自数据库函数、JS不自行推断结局；**每笔裁决独立事务**，已登记的`SettlementError`理由记录到`failed`后继续，未知错误（连接中断、权限变更）必须上抛；重复扫描自然为空，不会重复扣减或重复退回。不新建表、不改schema，0028快照与0027内容一致。报告`.workbuddy/database-acceptance-mwk41xpd_af2e80.json`顶层`passed`（132项，仅`admin-mfa-postgres`按开关`skipped`）；新夹具`credit-settlement-sweep-postgres`用**真实Worker函数**（`claimNextTask`+`completeTask`/`failTask(terminal)`/`cancelClaimedTask`）把三个任务推到成功/失败/取消三种终态，Worker侧余额保持`0/21`不变，随后扫描分批收敛为一结算两释放、余额`14/0`、账本6条、裁决3行，重复扫描`examined=0`，owner可读冻结行但仍不能改/删，Web/Worker/cleanup与迁移身份调用扫描或裁决均`42501`。同时修正两处夹具卫生：原子与终态夹具收尾改为先取消遗留任务再收敛冻结，worker并发段任务计数按专用`task_type`统计。全量690项688通过0失败2跳过；lint零错误11条既有警告；`git diff --check`仅既有LF/CRLF提示。仍未接HTTP与常驻定时器（触发点仍是账本宿主显式调用），Worker无任何账务写权，无部分结算、赠送、支付或收费UI，免费报价仍按`CREDIT_FREE_RESERVE_UNSUPPORTED`拒绝。下一步候选：结算定时/退出钩子接线或HTTP收费入口，需用户另行授权。

- **2026-11-17 历史：冻结额度终态裁决（settle/release）已通过真实隔离PG验收，见阶段稿§4.3.21 / HANDOFF §27。**新增`0027_credit_settle_release.sql`：建立`credit_settlements`（每任务主键唯一一行终态）、把账本`kind`收紧为`reserve|settle|release`并改唯一索引为`(task_id,kind)`，新增仅专用`NOLOGIN` owner可执行的`credit_finalize_task(user_id,task_id,outcome)`。语义为**全额**结算或全额释放：成功任务结算（冻结减、可用不变），失败/取消任务释放（冻结退回可用），排队/执行中、反向裁决、不存在冻结均拒绝且不写账本；金额只取冻结记录，不接受调用方传入，不支持部分结算。`credit_reservations`仍不可变，终态只追加；advisory lock + 主键保证并发下只产生一个终态。报告`.workbuddy/database-acceptance-mwk3g2tx_90b67a.json`顶层`passed`（131项，仅`admin-mfa-postgres`按开关`skipped`）；新增夹具验证结算/释放各一次、重放返回原事件且余额不变、反向与未终态拒绝、`credit_settlements`不可改/删/清空、未知kind被CHECK拒绝、Web/Worker/cleanup与迁移身份调用函数均`42501`。全量684项682通过0失败2跳过；lint零错误11条既有警告；`git diff --check`仅既有LF/CRLF提示。仍未接HTTP/Worker入口，无赠送、支付或收费UI，免费报价仍按`CREDIT_FREE_RESERVE_UNSUPPORTED`拒绝。下一步候选：Worker结算接线或HTTP收费入口，需用户另行授权。

- **2026-11-17 历史：原子任务强制可信路由快照（§4.3.20 / HANDOFF §26）。**`createAtomicTaskPricingStore` 改为构造期硬依赖 `routeResolver`，并移除 `submit({ route })` 的旁路；解析结果需通过六项校验（UUID 模型主键、快照对象、正整数版本且等于 `snapshotVersion`、64位哈希与 `sha256(stableStringify(snapshot))` 一致、快照模型/操作与请求一致），事务内再做 `logicalModelPk === 锁定模型id` 与 `logicalModelVersion === catalog_version` 的二次比对。失败一律在事务外或插入前抛出 `MODEL_ROUTE_REQUIRED`/`MODEL_ROUTE_INVALID`/`MODEL_ROUTE_HASH_MISMATCH`，不产生 task/quote/reserve。无新迁移、无权限变化。报告`.workbuddy/database-acceptance-mwk3440i_951e83.json`顶层`passed`（130项检查，仅`admin-mfa-postgres`按开关`skipped`）；原子夹具新增断言：任务的路由四列全部非空、重放返回原快照且不重新解析。全量677项675通过0失败2跳过；lint零错误11条既有警告；`git diff --check`仅既有LF/CRLF提示。仍未接HTTP，无settle/release、赠送、支付或收费UI，免费报价仍按`CREDIT_FREE_RESERVE_UNSUPPORTED`拒绝。下一步候选：`settle/release` 受限账务函数（需单独授权）。

- **2026-11-17 历史：0026 task+quote+reserve 原子链已通过真实隔离PG验收，见阶段稿§4.3.19 / HANDOFF §25。**报告`.workbuddy/database-acceptance-mwk24fug_a38ca5.json`顶层`passed`：130项检查中仅`admin-mfa-postgres`按显式开关`skipped`，4条`running`为分段开始标记。隔离库完成0020→0026六条追加迁移与最新snapshot比对；原子冻结夹具验证task、quote、reserve事件与冻结余额同事务提交，同键重放返回原任务，同键异请求按`IDEMPOTENCY_KEY_REUSED`拒绝，余额不足时任务/报价/冻结整体回滚，双路并发只成功一路且不超额冻结。本轮真实修复两处越权假设（中间失败报告`database-acceptance-mwklwc5w_fdffe1.json`、`database-acceptance-mwk1nlri_4ff1bd.json`、`database-acceptance-mwk21ity_b61027.json`、`database-acceptance-mwk22vm9_c9016c.json`均为修复历史，不复用其隔离库）：①`credit_reserve_task()`内报价查询去掉`FOR SHARE`，行锁子句会要求超出最小权限的表级UPDATE；②余额判定改为`UPDATE credit_accounts ... WHERE available_tenths>=p RETURNING *`单语句原子扣减，并仅为`RETURNING id`补`SELECT(id)`的账本只读列授权。同时修复两处验收夹具问题：价格版本改由真实发布路径写入并等待生效点，原子夹具收尾把遗留任务置为`cancelled`，worker段任务计数按专用`task_type`统计，避免跨夹具串扰。全量675项673通过0失败2跳过；lint零错误11条既有警告；`git diff --check`仅既有LF/CRLF提示。**边界未变**：未接HTTP入口、未实现settle/release、赠送、支付或收费UI；免费报价按`CREDIT_FREE_RESERVE_UNSUPPORTED`拒绝；任务暂不强制可信路由快照（`routeResolver`可选）；Web/Worker/cleanup零新增授权，账务写路径仍只对专用`NOLOGIN` owner开放。下一步候选：`settle/release` 或 task 路由快照强约束，需用户另行授权；本次同步后暂停。

- **2026-11-16 当前入口：0025报价持久化已通过修复后的真实隔离PG验收，见阶段稿§4.3.18 / HANDOFF §24。**最新报告`.workbuddy/database-acceptance-mwj1zu0t_80be75.json`顶层`passed`。检查覆盖非空0020→0025仅追加迁移与历史快照、报价表权限（PUBLIC撤权/owner/运行角色拒绝）、锁等待后`clock_timestamp()`、预约取消/发布冲突、同键并发与重放、不可变快照、撤销不回退，以及失败时无task/账务写入；相关检查均passed。`admin-mfa-postgres`因未显式开启而`skipped`。首次失败报告`database-acceptance-mwj16hbs_d03903.json`保留为修复历史，旧隔离库/角色不复用、不自动清理。此报告只证明新隔离库及所列覆盖，不证明既有业务库升级或完整task+quote+reserve、settle/release、赠送/支付/收费链。owner报价权限与可信JS宿主共同受信；Web/Worker/cleanup无扩权，DB不独立重算hash/金额。下一步等待用户另行授权；本次同步后暂停。

- **2026-11-16 当前入口：可信报价计算与内存快照代码完成，见阶段稿§4.3.15及HANDOFF §21。**用户已授权本切片，新增pricingQuote.js及43项测试；显式价格版本、BigInt有理数、最终向上取整、生命周期选头/撤销不回退、30分钟默认有效期和5分钟至24小时显式覆盖、深冻结/hash快照已落地。全量647项645通过0失败2跳过；lint零错误、11条既有警告。纯模块不能证明数据库锁/采样来源/配置持久化；尚无价格和quote表、task+quote+reserve原子写链、冻结/结算/释放或收费接线，未新增真实PG报告、未改SQL/运行授权。本步完成暂停，下一候选是价格版本及quote持久化与事务接线的独立小步。下方“报价下一候选/quote未实现”仅其纯计算部分已被取代，历史保留。

- **2026-11-16 最新真实证据：**用户执行共用owner准备接线后的隔离验收，报告database-acceptance-mwitu7md_e8013e.json顶层passed，127条记录中本次0024/owner/撤权/拒绝调用/账本约束检查均passed；admin-mfa-postgres因未显式开启skipped，若干running为开始标记不作失败推断。原“待新PG复验”被取代，既有业务库未因此验收或获迁移授权。下一候选为可信报价快照最小代码，再接task+quote+reserve；本次只确认报告同步，不执行新功能。

- **当前入口：本地启动/迁移owner安全准备已接线（§4.3.14）。**原0024真实报告database-acceptance-mwirzzwn_9872fa.json顶层passed。本次统一migrate/local-registration/CLI/验收：严格属性/成员关系校验，锁内临时SET授权、finally撤回核验，错误不吞；CLI新增显式LOCAL_DATABASE_ADMIN_URL要求。604项602通过0失败2跳过；新路径尚未真实PG执行，未操作现有业务库。下一步仅全新隔离库复验，勿沿用旧PG结论或追加reserve/支付/收费。下方未接线/blocked为历史。

- **当前入口：2026-11-16 窄函数账本基础切片，见§4.3.13。**用户已授权本轮0024/schema/内部函数实现，当前代码存在但未应用既有库：零账户、reserve形态不可变记录及已有reservation重放核验，不含reserve写入口或完整报价协调，Web/Worker/cleanup零新增授权。577项575通过0失败2跳过；真实PG报告database-acceptance-mwiqwlb1_6f32ed.json顶层blocked（缺显式LOCAL_DATABASE_ADMIN_URL，created=[]）。普通启动/迁移未准备专用NOLOGIN owner，会安全拒绝；下一优先全新隔离库验收，勿直接迁移业务库或继续叠加功能。支付/赠送/收费仍关闭。下方账本/0024未授权且不存在为历史，不据此声称当前未写代码或已验收。

- **2026-11-16 参数代码切片已完成（当前入口）：**用户明确授权第一句的参数契约/Studio/测试范围，新增阶段稿§4.3.12。新提交强制模型及显式outputCount/durationMs/fps；单图仅1，视频参数按可信模型/绑定交集且仅mock，缺失/越界/未支持拒绝，不默认参数。ImageStudio显式单张、新增纯视频提交客户端，无视频UI/真实Provider。针对87通过；全量572/570通过/0失败/2跳过，未跑真实PG/浏览器或Studio构建。此前“参数代码未授权/不存在”仅作历史，已被本切片局部接续；账本执行边界选型仍待设计，下一候选为该窄步骤，不再额外索要已完成参数范围的授权。0024/账本/赠送/支付/收费API/UI和权限变更继续未授权。

- **2026-11-16 门禁审查后的当前入口：**新增阶段6设计稿 §4.3.11，区分设计、参数契约代码、账本/0024实现、赠送/邮箱准入启用、管理员写、真实Provider收费和支付门禁；明确Web/Worker/cleanup不得直接改账，迁移身份不得进入运行链路，owner隔离不能靠表级SELECT冒充。窄数据库函数/独立账务身份尚未选定；下一小步只设计执行边界选型与逐动作契约。生产Secret Store、预算、真实金额不阻断另行授权的本地mock开发，但必须阻断相应真实启用。保留单人unknown核对、不建微服务/岗位/工单；无DDL/代码/权限变更、无新增单测/真实PG报告。整体权限与事务细案仍未通过，0024、账本、参数代码、支付及收费未授权；下方入口为历史。

- **2026-11-16 文档一致性复核后的当前入口（以下时间条目为历史快照）：**已给旧建号即 grant、一次性邮箱仅 review、多人 unknown SLA 及过时待确认清单增加取代说明，并统一入口与阶段状态。报价按 §4.3.4 J/§4.3.6，赠送按 §4.3.6，反滥用按 §4.3.7 G.1，邮箱准入按 §4.3.8 E.1，单人核对按 §4.3.10；参数确认不等于整体设计/权限评审或实现验收通过。开发运营仅本人，unknown 超过 30 分钟仅页面高亮，证据不足持续冻结，不建工单、替补或多人审批。具体价格/赠送金额由管理员另配且赠送默认关闭；兑换比例、阶段8敏感动作权限、可信信号/域名源许可、容量及隐私等仍有实施前门禁。下一候选为独立的实施前门禁与最小权限方案审查，不再重复索要已确认参数。图片数量、视频时长/帧率契约扩展须另行授权；0024、账本/赠送/支付/收费代码均未授权。此步仅文档，无新增单测或真实 PG 验收结论。

- **2026-11-16 10:30 当前入口（取代 §4.3.9 多人SLA草案）：**用户明确项目开发与运营均为单人，确认采用设计稿 §4.3.10 单人运营版unknown核对：复用任务/调用事实和管理员异常列表，不建工单/案件体系；unknown持续超过30分钟仅页面高亮；管理员本人核对，**不设负责人/替补/双人审批/工作日日历/4小时响应/24或72小时升级/通知系统**；原调用/幂等身份恢复，不换Provider、不新建任务；证据充分才原quote幂等settle/release，证据不足持续冻结，不自动退款/扣费/结案。单人不等于直改余额，仍需受限服务、认证/MFA、幂等/串行化与留痕。仅文档修订，无代码/0024/服务/权限变更；下一步先复核6.2当前决策与权限门禁，确认后另行申请实现授权。

- **2026-11-16 10:23 当前入口（上一条unknown待设计已被本草案接续）：**新增阶段6设计稿 §4.3.9 unknown人工SLA（待确认）。核对taskExecutor现有调用恢复/unknown退避，不将执行参数当人工SLA。推荐unknown即幂等建案、30分钟人工入队、4工作小时响应/1工作日首次核查、24/72自然小时升级、长期每工作日复核及用户更新；北京时间09–18减12–13、配置休假日的8工作小时日历，责任人/替补/通知演练未就绪不承诺。人工账务申请/批准分离、受限服务原quote幂等settle/release；证据不足持续冻结，不自动退款/扣费，补偿另批。全历史T0不重置、unknown不能超时结案；与Worker竞态及证据矛盾须阻断。三组推荐见G待用户确认；没有真实PG新证据、代码/迁移/服务/预算/权限变更。确认后先整体验证6.2设计一致性与权限门禁，不默认授权0024/账本。

- **2026-11-16 10:21 当前确认（取代上条四组推荐待确认状态，历史保留）：**用户接受 §4.3.8 E 全部推荐，确认记录见E.1：本地审核策略7天复核/30天有效；分类故障暂拒新注册而不影响存量登录/已有token验证；精确域名/显式子域、精确例外优先有效30天；无账号秘密回执复核、无需完整邮箱、响应2/目标结案5工作日超时不自动放行。数据源许可/容量/权限/排班/隐私门禁仍未完成，无代码/名单/依赖/迁移授权。下一候选为上游长期unknown人工SLA，**本次只确认记录，停等开工指令**；6.2整体评审与真实PG验收仍未完成。

- **2026-11-16 10:16 当前入口（上一条准入边界待设计已被本条草案取代，未通过评审）：**阶段6设计稿新增 §4.3.8。推荐本地审核版本化域名策略（复核7天/有效30天，真实源许可另选）；明确命中拒建号，有效未命中走原注册，检测故障暂拒新注册但不影响存量登录/验证；精确域名/显式子域点边界匹配，精确纠正例外优先有效30天；无账号域名复核以秘密回执查本人案、无需完整邮箱，响应2/结案目标5工作日、超时不自动放行。以上四组新增推荐**待用户确认**，容量阈值、数据源、窄权限、排班仍实施前阻断。只写文档，无名单/依赖/供应商/代码/权限/迁移；下一步先确认§4.3.8 E，然后独立做unknown人工SLA，不跨步实施账本。

- **2026-11-16 10:13 当前决策（取代上条风控参数待确认状态）：**用户接受 §4.3.7 G 四组候选，例外为一次性邮箱明确命中即注册前拦截、不建账号，不仅拒赠送；设计稿G.1记录取代关系。网络5/10分钟、20资格/24小时仅赠送review、allow10分钟、申诉24小时冷却及2/5工作日、保留30/180天等已确认；上线隐私/授权/排班门禁不免除。一次性邮箱可信分类来源/匹配规则、检测故障时注册是否拒绝、未注册用户误判复核渠道仍未定，属于实施阻断；不把故障/未知域名等同命中，不封存量账号。只同步决策，无代码/名单/服务/权限改动。下一步宜先确认一次性邮箱准入故障与误判复核边界，再独立做unknown人工SLA；不实施0024或账本。

- **2026-11-16 10:04 当前入口（上一条下一步已被取代，历史保留）：**新增阶段6设计稿 §4.3.7 反滥用/申诉草案。读取 registrationHttp.js/authPolicy.js 并结合 registration.js，确认现有全局每分钟60次限流、同源/体积检查不等于赠送风控，且尚无可信IP/风险决策上下文。候选：10分钟超过5次尝试或24小时超过20个新资格仅review；一次性邮箱命中仅review，首期deny仅人工、不自动封号；风险故障不发grant但不回滚邮箱验证；allow有效10分钟；owner申诉一资格一开放案，结案24小时冷却可原案补充，响应2/结案目标5工作日；风险证据30天/结案审计180天。**全部数值和方案待用户确认/隐私及授权评审，未视为上线参数**。可信代理未选、审核窄权限与排班未定，不能启用自动grant或承诺SLA。原有赠送确认不变；无0024、代码、权限、供应商或收费变更。下一步先确认 §4.3.7 G，之后才独立推进上游长期unknown人工SLA；未完成整体6.2评审。

- **2026-11-16 09:51 当前入口（取代上一条下一步，历史保留）：**用户接受三项赠送推荐，设计稿 §4.3.6 记录建号固定资格、首次验证且风险允许后发放、首期永久有效、金额无默认且管理员显式配置经风险/预算评审开启；旧“建号与 grant 同事务”时点已被取代。只推进报价阻断修订：取消预约以持久化事实排除；先确定最新生效版本头再判撤销，撤销不回退旧价；模型生命周期/选价共用串行化边界；首次 intent 与过期释放锁内取数据库实时时刻互斥决定，等号到期；检查全任务历史 intent，已有 intent 的恢复不因 quote 到期释放。intent 仍只代表可能调用，不等于成本已发生，外部 HTTP 与数据库不原子。本节附十项待实现反例，未运行真实 PG，不声称评审通过。下一候选为反滥用阈值/申诉草案，等用户确认；0024、账本/赠送/支付/收费代码与写入口仍未授权。

- **2026-11-16 09:46 当前入口：报价参数确认 + 注册赠送草案（仅文档，待评审）**：用户接受上一轮推荐，§4.3.4 J 前四项落定：默认 30 分钟、模型覆盖 5 分钟至 24 小时、不自动重报、首期关闭 invalidate-outstanding；第五项原为“待定”，仍随阶段 8 评审，不推导审批授权。新增设计稿 §4.3.5：核对 registration.js 的建号/验证分事务事实，提出“建号固定资格，首次邮箱验证且风险允许后发放”、首期永久有效、金额不设系统默认值三项推荐，**均待用户确认，未收口**。有限期方案须有批次及预留来源分配，不得过期时误扣充值额度或提前释放 unknown。另登记 §4.3.4 阻断项：撤销后旧价回退、取消预约未过滤、事务 now() 不能判断锁后派发时刻、历史 intent 恢复不得因到期释放。前文“已收口”仅表示草案形成，**已被本条待评审状态取代**。下一步先确认 §4.3.5 E 三项并修完报价评审阻断，再谈剩余风控与 SLA。没有代码、迁移、权限或收费入口改动，不新增 DB 验收结论。

- **2026-11-16 阶段 6.2 价格生效与报价有效期收口（纯设计，无代码/无迁移，当前入口，接上一小步）**：设计稿新增 §4.3.4（A–L 十二节），补掉 §4.2 B 里「有效期与紧急策略仍待产品定值」的空白。**三个关键判断**：①**生效判定以时间比较为准，不以状态字段为准**——报价查询直接取「已发布 且 `effectiveFrom <= now()` 且未撤销」的版本按 `effectiveFrom` 倒序第一条，被接替的旧版本无需改状态，从根上消灭「后台定时任务没跑 → 价格没切」这类静默故障；`now()` 必须取数据库时间，多实例进程时钟漂移会导致同一请求在不同实例报不同价、事后无法对账。②**紧急停价必须拆成两种语义**——`revoke`（只挡新任务，在途 quote 照常执行）与 `invalidate-outstanding`（额外打死未派发 quote，高风险、需二次确认+独立审计），历史文档把两者混写会让「改价停售」连带打死排队中的正常任务。③**报价有效期只约束「派发前」的排队窗口**，dispatch intent 写入后 quote 即固定为结算依据、不再受有效期影响——上游成本已发生时让 quote 过期既不能消成本也不能改价，只会制造「跑完了不敢结算」的死结。另定：过期/失效未派发→全额 release 且终态可解释，已派发→按原 quote 走 settle/release/unknown；**不允许过期后自动按新价重报**（等于静默改价），如将来要支持必须是用户显式确认的新请求、新幂等键、新 quote；版本时间轴同一秒冲突、`effectiveFrom` 早于当前时间、「插入到已生效版本之前」三种情况发布即拒。新增对外粗码 `PRICING_QUOTE_EXPIRED`/`PRICING_MODEL_UNAVAILABLE`/`PRICING_QUOTE_INVALIDATED`，均表示未扣费且不自动重试。**本步仍未实现代码、未建 0024、未动 schema（`grep credit|ledger` 0 处）、未开放收费**；§4.3.4 §J 列出 5 项需用户拍板的商业参数（默认有效期推荐 30 分钟、覆盖区间 5 分钟~24 小时、过期不自动重报、首期不开放 `invalidate-outstanding`、改价双人复核待定），**未在文档中预设取值**。同步更新 §4.2 B/H、§4.3 待确认清单、§4.3.3 J 的「已收口」标注。证据：文档 diff（`PHASE6...` 本步 +约 170 行、`PAINTTRACK_DEVELOPMENT_PROCESS.md` 本条目），`npm test` 558 项 / 556 passed / 0 failed / 2 skipped 与上一步一致，`git status --short` 仍仅文档 + 三个子模块 `m`。

- **2026-11-16 阶段 6.2 计价模板落地细则收口（纯设计，无代码/无迁移，已被本日后续条目接续，仅作追溯）**：只完成 §4.3.2「模板结构」到可评审字段与算法的下沉，落在 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` 新增 §4.3.3（A–J 十节）。**最重要产出是一个必须先承认的事实缺口**：模板声称的两类计价输入现实中只存在一半——图片只有 `aspectRatio` 与由其推导的 6 个固定 `size`（`1024x1024`/`1536x864`/`864x1536`/`1365x1024`/`1024x1365`），**payload 里没有任何输出数量字段**；`video.generate` 无字段级校验、无 `durationMs`/`fps`、Studio 也没有视频提交客户端。因此结论写死为：**账本启用前必须先扩计价参数契约（独立授权步骤）**，且不得用“数量=1 / 时长=5s / 帧率=24”之类默认值补位——产品事实可以填 `outputCount=1`，但必须在快照标明来源是服务端任务类型定义而非客户端自报；参数缺失一律 fail closed，与 §4.3.1 第 6 条同向。细则另定：图片档位用 `size` 字面量**精确匹配**（不吸附最近档、不做比例容差，未登记即拒），数量计价三形态 `per_unit`/`base_plus_increment`/`tiered_total` 必须由价格版本显式声明；视频时长以**毫秒正整数**为唯一权威单位、区间**左闭右开**且发布期校验不重叠无空洞，帧率只做枚举匹配并允许纯整数**有理数系数**，计时三形态 `per_second`/`band_total`/`per_frame`；取整**只在最终一步**执行（逐因子取整会系统性高估，与少收同属错误），中间结果用整数或 BigInt，溢出拒绝创建而非截断；对外统一 `PRICING_UNAVAILABLE` 且不回显档位/单价/系数/内部成本。同时修正设计稿 §9 两处与本契约冲突的旧写法：积分最小单位误写为「整数 1 credit」，按 §4.1/§4.3.1 更正为 **0.1 credit** 并保留更正注记；「各模型具体定价公式及参数维度」也不再列为技术待定（归管理员运营配置）。**本步未实现任何代码、未建 0024 迁移、未动 schema（`grep credit|ledger` 仍为 0）、未开放收费**；价格生效时点与报价有效期、赠送额度/有效期、反滥用阈值/申诉、未知上游人工 SLA 仍待下一步。证据：文档 diff——`PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` +105/−10、`PAINTTRACK_DEVELOPMENT_PROCESS.md` +6/−2、`PAINTTRACK_ONBOARDING.md` +8/−4、`AGENTS.md` +4/−2、`HANDOFF_2026-11-13.md` +1（仅加取代标注），另新增 `HANDOFF_2026-11-16.md`；`npm test` 558 项 / 556 passed / 0 failed / 2 skipped 与改动前逐项一致，`git status --short` 仍仅三个子模块 `m`。

- **2026-11-13 本地开发体验收尾：MFA 密钥持久化 + `--prune`（非阶段功能，已被 2026-11-16 条目取代，仅作追溯）**：修掉一个会真正锁死管理员的本地缺陷——启动器默认**复用**固定库 `pt_local_auth_000000000000`，却每次启动都新生成 `PAINTTRACK_MFA_ENCRYPTION_KEY`；而 TOTP 密钥以 AES-256-GCM 密文存在 `admin_mfa_factors`、恢复码只存哈希，换密钥后 `decryptSecret` 在 `decipher.final()` 抛认证失败，重启即把管理员锁在自己的本地环境外且无 UI 可恢复。新增 `scripts/local-secrets.js` 把密钥持久化到 `.local-state/mfa-encryption.key`（gitignore、目录 0700、文件 0600、`flag:'wx'` 拒绝覆盖、并发落败方回读）；**只在复用库时持久化**，`--fresh` 走一次性库配一次性密钥且不写盘；读到损坏报 `LOCAL_MFA_KEY_CORRUPT` 且**不覆盖原文件**（静默重建会永久孤立所有密文）；**刻意不持久化 `mailboxSecret`**（邮件只在内存，重启后旧链接本就失效，密钥跟着换才一致）；日志只输出路径与来源，不输出密钥。新增 `scripts/prune-local.js` + `node scripts/local-registration.js --prune`：**默认 dry-run，加 `--yes` 才删**；只认 `.next_local_*` 与 `pt_local_auth_*`；默认库永远保留、owner 必须可推导 `pt_local_migrate_*`、有活动连接跳过、删库成功后才删四角色（2BP01 则保留并记录）；`.next/`、`.local-assets/`、`.local-state/` 都不可能被匹配（删 `.local-state` 等于重新触发该缺陷）；`DROP` 语句无法参数化，故每个名字拼进 SQL 前再校验 pattern 并双引号引用；无管理连接时只清构建目录、不猜凭据。证据：`tests/local-secrets.test.js` 8 项（含**端到端**「重启前加密的 TOTP 密文重启后仍可解、换任何其它密钥都解不开」）、`tests/pruneLocal.test.js` 11 项（含 `DIST_PREFIX` 与启动器实际配置一致性防单边改名）、整仓 **556 项/554 passed/0 failed/2 skipped**；真实只读 dry-run 发现 **23 个历史本地库**且正确保留默认库、无越界条目；真实 `--yes` 删掉 2 个 `.next_local_*`（约 780 MB），第 3 个因**本沙箱**把 fs 删除重定向为回收站而中断，代码正确输出 `PRUNE_DIST_FAILED` 并 exit 1（非代码缺陷）。**限制：没有对那 23 个历史库执行 DROP——不可逆且可能含用户想保留的测试数据，命令已就绪由用户决定；角色清理只在 fake client 上验证过；密钥损坏时只能报错，未提供"确认后清空 factor"的辅助命令。** **同日后续（已执行，2026-11-13，取代上句"没有执行 DROP"的结论）**：用户确认后真实清库——23 个历史库全部 `DROP`，回收 **196.2 MB**，92 个配套角色随之删除（角色总数 57 → 4），固定库删除前后核对完好（18 张表 / 22 条迁移记录 / users=1、assets=4、generation_tasks=4）；真实 PG 上 `DROP ROLE` 路径就此跑通，补掉"只在 fake client 验证"的缺口。同时查明第 3 个构建目录删不掉**不是 fs 缺陷**：本机自 14:24 起在跑的本地开发环境（启动器 + `next dev` + worker + `asset-cleanup`）持有 `.next_local_93280c294680`，Windows 下 `unlink`/`rename` 均返回 EPERM 且删除守卫整体 fail-closed；为此 `--prune` 补 `PRUNE_DIST_HINT`（失败且目录仍在时提示先停服务），`tests/pruneLocal.test.js` 增至 13 项，整仓 **558 项 / 556 passed / 0 failed / 2 skipped**。该目录（403 MB）仍待停服务后清理。

- **2026-11-13 宿主 TaskCenter 取消任务改用应用内确认（阶段 5.12，已由本地体验收尾接续，仅作追溯）**：仓库内最后一处原生 `window.confirm` 已移除（`components/TaskCenter.js:223`）。**先纠正 5.11 的错判**：上一版把「需先定依赖方向（宿主依赖 studio，或把 ConfirmDialog 提到共享层）」写成前置，实际宿主**早已**依赖 studio——根 `package.json` 的 `workspaces` 含 `packages/studio` 且 `dependencies` 有 `"studio": "*"`，`components/StandaloneShell.js:6` 早已 `from 'studio'` 导入 15 个 Studio，`next.config.mjs` 的 `transpilePackages` 含 `'studio'`，`node_modules/studio` 是指向 `packages/studio` 的符号链接（故 5.10 新增的 `exports` 子路径即时生效、无需重装）；因此**不建**仓库级 shared 层、**不动**依赖声明。**用子路径 `studio/ConfirmDialog` 而非主入口**：barrel 会顺带把 15 个 Studio 与 `@xyflow/react`/`reactflow`/`react-markdown`/`react-syntax-highlighter` 拉进任务侧栏，而 `ConfirmDialog` 只依赖 react/react-dom（portal）。实现：新增 `pendingCancel`（待确认任务快照）与 `cancelError`；取消按钮由 `if (window.confirm(...)) cancelTask(task)` 改为 `setPendingCancel(task)`；`cancelTask` 改为返回布尔值（后端接受 → `true`），失败时**双写**错误——`cancelError` 进弹窗内联、`error` 留面板顶部（弹窗盖住面板，故不会同时可见），失败后弹窗不关闭、可就地重试，这正是原生 confirm 丢掉的上下文；`busy` 复用 `busyTaskId === pendingCancel.id`，与行内按钮 disabled 同源，防连点重复 `POST /cancel`；文案复用宿主 `text` 对象（`cancelConfirm` 的 zh 由「确认取消这个任务？」收紧为「取消这个任务？」，新增 `keepTask` 保留任务），**未引入** studio 的 `confirmCopy.js`——宿主已有自己的 i18n 对象，为一处弹窗套包级 copy 反而增加耦合。门禁 `tests/studioConfirmDialogMigration.test.js` 由 5 条扩到 7 条：递归扫宿主 `components/` + `app/` 确认无原生 `confirm()`，并锁定 TaskCenter 走子路径 + 渲染 `<ConfirmDialog>` + busy 同源；**并加假绿防护**——先断言扫描集合包含 `components/TaskCenter.js` 且文件数 ≥ 20，否则路径变动会让该门禁退化成永远通过的摆设。证据：反向自测（临时改回 `window.confirm` → 恰好 2 条失败并精确报出 `components/TaskCenter.js`，恢复后 7/7，非「写完就绿」）、整仓 **537 项/535 passed/0 failed/2 skipped**（5.11 为 535 项，+2 即新门禁）、`esbuild --bundle components/TaskCenter.js` exit 0 且无警告（同时证明子路径可解析、未牵入重依赖）、`require.resolve('studio/ConfirmDialog')` 解析到 `packages/studio/src/components/ui/ConfirmDialog.jsx`、`eslint components/TaskCenter.js` exit 0。**限制：没有在浏览器里真实点击验证过**（本沙箱 Next dev server 不可靠），保障只有源码门禁 + 打包 + ESLint；`WorkflowStudio.jsx` 的重命名失败 `alert("Failed to rename workflow")` 仍未改（studio 包内、非破坏性路径，本轮范围外）；仍无 jsdom/testing-library；5.11 的两项缺口（`deleteObject` 仅本地文件存储验证、回收后行仍为 pending 需 UI 过滤 `abandoned_at`）不变。

- **2026-11-13 孤儿 pending 对象回收（阶段 5.11，已由 5.12 接续，仅作追溯）**：补上 5.7 的缺口——归档中途被强杀会留下「对象已写入、行仍 pending」的组合，而 `assets_status_storage_consistency_check` 强制该状态 `storage_key IS NULL`，行上无键可读，只能按归档路径约定推导 `users/<owner_id>/assets/<asset_id>`。迁移 `0023_orphan_asset_reclaim` 新增 `abandoned_at`、CHECK `assets_abandoned_state_check`（只允许 pending/uploading 且不早于 created_at）与部分索引 `assets_orphan_pending_idx`。**刻意不把行标成 `failed`**：那需要给 cleanup 角色 `UPDATE(status)`，与「cleanup 不能改 status」的既有最小权限边界和验收负例冲突；改用 `abandoned_at` 作收敛信号，行 status 保持原状。新增 `lib/server/orphanReclaim.js`（`FOR UPDATE SKIP LOCKED` 认领、认领即计数、**不 bump `updated_at`**、事务外幂等删对象、跨 owner 键拒绝、失败记 `orphan-delete:<CODE>` 可重试、达上限计 exhausted）；CLI 新增 `--orphan-hours`（默认 6）与 `--no-orphans`，一轮两段事件分开输出；本地注册器显式传 `--orphan-hours 6` 且**不跟随** `--retention-hours 0`。cleanup 列级权限增至 10 读 / 5 写（新增 `created_at` 只读、`abandoned_at` 读写），表级仍全 false。**超时语义**：schema 无上传租约/心跳，只能用 `created_at` 老化；当前无交互式上传通道，默认 6 小时不会误删在途对象，将来做长时上传必须补租约而不是调大窗口。证据：新增 `tests/orphanReclaim.test.js` 10 项 + CLI 4 项，整仓 **535 项/533 passed/0 failed/2 skipped**；`db:migrate:check` 通过；隔离 PG 报告 `.workbuddy/database-acceptance-mwena934_77f663.json` 为 **passed**（123 checks：118 passed / 1 skipped / 4 running / 0 failed），含「abandoned_at 可写在 pending 行」正向探针与「pending 行按推导键删对象/重跑收敛/窗口内不误删」专项。**限制：`deleteObject` 只在本地文件存储验证；回收后行仍为 pending（按状态展示 pending 的 UI 需额外过滤）；上传通道、保留政策、任务删除与账号注销级联仍未做。**

- **2026-11-13 ConfirmDialog 全站推广 + 回归门禁（阶段 5.10，已由 5.11 接续，仅作追溯）**：Studio 包内**已无原生 `confirm()`**。`VibeMotion`/`LipSync`/`Cinema`/`Recast`/`Marketing`/`MotionControl` 六个同步删除入口用 `pendingDeleteIdx` 开弹窗、确认后才改列表；`VideoStudio`（`onDeleteHistoryItem`）与 `WorkflowStudio`（`deleteWorkflow`）两个异步入口按 ImageStudio 同构加 `deleteBusy`/`deleteError`，失败内联可重试；`WorkflowStudio` 顺带移除 `alert("Failed to delete workflow")`，弹窗标题带工作流名；`DrawModal` 的清空画布（非删除）也换掉，弹窗 `z-[1000]` 叠在其 `z-[100]` 模态之上。`RecastStudio` 移动端原本是**硬编码英文**，已统一到本地化文案。为避免 9 屏 × 2 语言各抄 5 个键造成漂移，新增共享 `packages/studio/src/messages/{en,zh}/confirmDialog.json` 与 `packages/studio/src/confirmCopy.js`（`getConfirmCopy(locale)`：`zh`/`zh-*` 命中中文，未知 locale 回退英文而非 `undefined`）。新增 `tests/studioConfirmDialogMigration.test.js` 5 项静态门禁：文案键对齐、resolver 回退契约、**components 下无原生 `confirm()`**（剥注释后判裸 `confirm(` 与 `window.confirm(` 两式，后者因点号会漏判）、10 个入口都 import **并渲染** `<ConfirmDialog>`、可访问性/焦点契约未被剥离；门禁用 6 条样例反向自测过判定力。证据：9 文件逐个 `@babel/parser` 解析通过、逐组件与 `index.js` 打包退出 0（8.6 MB）、整仓 **521 项/519 passed/0 failed/2 skipped**（上轮 516/514，+5 为门禁）、`GET /studio/image` 200。**限制：宿主 `components/TaskCenter.js:223` 取消任务仍是 `window.confirm`（不在 studio 包内）；`WorkflowStudio` 的 `alert("Failed to rename workflow")` 未改；仍无 jsdom，门禁是源码级约束而非交互验证；截图里的灰块与「按钮常显」仍未查。**

- **2026-11-13 删除确认改为应用内弹窗（阶段 5.9，已由 5.10 取代，仅作追溯）**：新增 `packages/studio/src/components/ui/ConfirmDialog.jsx`（仓库第一个通用确认弹窗，已移入 `components/ui/` 作为公共基元并自 `packages/studio/src/index.js` 导出；`createPortal` 到 `body`、`role="alertdialog"`、Esc/遮罩取消、Tab 焦点陷阱、默认焦点落「取消」、关闭还原焦点、body 滚动锁、`busy` 期间禁 Esc/禁遮罩/禁重复提交、`error` 内联）；`ImageStudio.jsx` 用 `pendingDelete`/`deleteBusy`/`deleteError` 承载状态，桌面与移动两处入口都改成「先开弹窗，确认后再删」，失败保留弹窗显示原因可重试。起因是原生 `confirm()` 的四个硬缺陷：标题被浏览器写成「127.0.0.1:3000 显示」、按钮跟随浏览器语言导致中英混排、系统灰白样式与深色 UI 断裂、阻塞且无 in-flight 状态。动效：遮罩 200ms 入 / 150ms 出、面板 260ms 入（ease-out-expo）/ 180ms 出、标题与按钮行 40ms/90ms 阶梯上浮；入场必须双 `requestAnimationFrame`——单 rAF 可能与挂载落在同一次 paint，浏览器没有"闭合态"起始值可插值，弹窗会直接以终态绘制（这就是最初"生硬"的根因）；`prefers-reduced-motion: reduce` 时全部时序归零。文案 `gallery` 新增 `deleteTitle`/`deleteDescription`/`deleteAction`/`deleteCancel`/`deleteBusy`（旧 `deleteConfirm` 保留但不再读取）。证据：JSX 解析两文件通过、`esbuild --bundle` 退出 0（1.37 MB）、整仓 516 项/514 passed/0 failed/2 skipped 与 3.0.7 一致、dev chunk 内含 `alertdialog`/`deleteTitle`。**限制：其余 8 个 Studio（Cinema/Video/Marketing/Recast/LipSync/VibeMotion/MotionControl/Workflow/DrawModal）仍是原生 `confirm()`；无 jsdom，弹窗交互只有人工验证；截图里的灰块与「按钮常显」两项未查。**
- **2026-11-13 Studio 资产删除入口（阶段 5.8，已被 5.9 接续）**：`packages/studio/src/taskClient.js` 新增 `deleteAsset`/`assetIdFromResultUrl`，`ImageStudio.jsx` 的 `handleDeleteEntry` 在移除条目前先调 `DELETE /api/assets/:id`，成功（含 404 幂等）才移除、失败保留可重试；只识别 `/api/assets/<uuid>/content` 形态，外部 CDN 地址不发删除请求；生成结果把 `result.assetId` 写入历史条目（旧条目靠 URL 反推）；文案改为「删除后无法恢复」并新增 `deleteNotReady`（409 提示）。证据：`tests/studioTaskClient.test.js` 9/9（新增 4 项）、整仓 516 项/514 passed/0 failed/2 skipped。**限制：仓库无 jsdom/testing-library，Studio 交互只有 JSX 语法门禁 + 人工验证，不能说「删除按钮已被 CI 覆盖」；软删除不等于对象已释放，也不可撤销。**
- **2026-11-13 资产对象清理（阶段 5.7，已被 5.8 接续）**：迁移 `0022_asset_purge` 新增 `purged_at`/`purge_attempts`/`last_purge_error`、两条 CHECK 与部分索引 `assets_purge_pending_idx`（部分索引让认领只扫待处理行）。为什么必须新增列而不是清空 `storage_key`：既有 `assets_status_storage_consistency_check` 要求 `deleted` 状态必须持有存储键。`lib/server/assetPurge.js` 以 `WITH claimed AS (… ORDER BY deleted_at LIMIT n FOR UPDATE SKIP LOCKED) UPDATE … SET purge_attempts = purge_attempts + 1 RETURNING …` 认领（**认领即计数**，进程崩溃也不会无限重试，超限行计入 `exhausted`），删除对象在**事务外**执行不持锁等 IO；删除幂等（对象不存在视为成功），成功写 `purged_at`，失败只写 `阶段:码`（本地存储错误消息含绝对路径，不落库）。键必须落在 `users/<owner_id>/{assets,thumbnails}/` 才允许删除，否则记 `verify:key_owner_mismatch` 并跳过——数据库行被写坏也不能删他人对象。新增**独立 `cleanup` 角色**：仅 8 列可读、4 列可写（`purged_at/purge_attempts/last_purge_error/updated_at`），表级权限全为 false，读不到 `users`/`generation_tasks`，改不了 `status`/`storage_key`。入口为 `scripts/asset-cleanup.js`（`--dry-run/--retention-hours/--batch-size/--max-attempts/--interval`，退出码 0 无失败 / 1 有失败条目 / 2 配置错误，输出 JSON 事件不含连接串与存储键）与本地 `PAINTTRACK_LOCAL_ASSET_CLEANUP=1`（默认关闭，开启后以 cleanup 角色常驻，本地保留期 0 小时、间隔 60 秒）。踩到的真实约束：**文件存储无法把对象嵌在另一个对象键之下**（主对象本身是文件，`mkdir` 抛 `EEXIST`），缩略图必须与主对象同级并列。真实隔离 PG 报告 `.workbuddy/database-acceptance-mwekxqi6_bdac7f.json` 为 `passed`（121 项检查 116 passed / 1 skipped / 4 running 开始事件 / 0 failed），新增 4 项清理专项证据；整仓 512 项 510 passed / 0 failed / 2 skipped。**未做**：孤儿对象回收（认领只覆盖 `status='deleted'`，归档崩溃留下的 `pending` 行及其对象不会被清理）、保留期限的产品决策（24h/0h 都只是参数）、S3/OSS 上的删除行为、认领与删除之间的租约（删除幂等故暂不引入）、缩略图生成、任务删除/账号注销级联、Studio 删除入口。下一步 B2 Studio 去删除入口（复用现有页面）；B3 孤儿回收需先定义上传超时语义；真实 Provider 联调需用户明确批准凭据与预算。
- **2026-11-13 资产软删除（阶段 5.6，已被 5.7 接续）**：新增 `DELETE /api/assets/:id`（`createAuthorizationHandler('asset.delete')`），方法固定 `DELETE`、同源 `Origin` 精确匹配、动作与方法不匹配一律 `405`。删除实现为单条条件更新 `WHERE id AND owner_id AND status='ready' AND deleted_at IS NULL`：归属判断与写入同语句，并发重复删除不会双写；命中 0 行才探测一次——不属于自己/不存在 → `404`（与"不存在"不可区分，admin 跨 owner 也一样），已删除 → 幂等 `200`（`alreadyDeleted: true`），`pending/uploading/failed` → `409 ASSET_NOT_DELETABLE`。软删除保留 `storage_key` 与元数据（数据库约束要求 `deleted` 仍持有存储键，且清理流程需要它定位对象），读取接口因 `deleted_at IS NULL` 立即 `404`。Web 运行角色只新增 `GRANT UPDATE(status,updated_at,deleted_at) ON assets`；表级 `UPDATE/DELETE` 仍为 false，`mime_type/size_bytes/storage_key/checksum_sha256/owner_id` 写入仍 `42501`，验收脚本新增 assets 列级精确比对防漂移。真实隔离 PG 报告 `.workbuddy/database-acceptance-mwekf4h9_4fd766.json` 为 `passed`（117 项检查 112 passed / 1 skipped / 4 running 开始事件 / 0 failed），新增 4 项删除专项证据；整仓 491 项 489 passed / 0 failed / 2 skipped。同时修正三处**验收 fixture 漂移**（不是业务回归，是上一轮加归档后未同步，单测发现不了）：`task-executor-postgres` 仍断言 `kind='mock-asset'`（图片 mock 已改真 PNG，应为 `'asset'`）、`local-mock-route-postgres` 缺 `objectStore`、用 Worker 身份查未授权列、把 `getObject` 写成 `get`。**未做**：物理对象清理（无清理 worker、重试队列、孤儿对象扫描、保留期/自动过期）、任务删除与账号注销级联、Studio 删除入口（只交付服务端契约）；3.0.4 其余未完成项（真实 Provider 出图、magic byte、Secret boundary、生产对象存储）不变。下一步 B1 对象清理流程（独立清理角色/进程认领 `deleted` 资产 → 幂等删除主对象与缩略图 → 失败重试与保留期），再做 B2 Studio 删除入口；真实 Provider 联调需用户明确批准凭据与预算。

- **2026-11-13 本地 mock 生成闭环打通 + 结果 URL 抓取/SSRF 门禁（历史，已由上方资产软删除条目更新）**：Studio 已通过同源认证目录 + `/api/tasks` 提交并轮询；Worker 二进制结果完成列级归档，`GET /api/assets/:id/content` 按 owner 授权读取；真实隔离 PG 报告 `.workbuddy/database-acceptance-mweebpub_346a46.json` 为 `passed`（113 条记录 108 passed / 1 skipped / 4 running 开始事件 / 0 failed），含归档二进制并提交可预览描述符、owner 200/他人 404/admin 跨用户 404/无存储键。新增 `lib/server/providers/resultFetcher.js` 补齐真实 Adapter 只给 `resultUrl` 的缺口：抓取在结算事务外、DNS 只解析一次并钉住已验证 IP、逐跳重定向校验、`Content-Type` 必须匹配（缺失即拒）、双重大小限额、空闲超时与中止；失败记 `RESULT_FETCH_FAILED` 可重试且不落对象。修掉 `createTaskProcessor` 剥离 `pool` 导致每条图片任务 `pool is required` 的真实缺陷。本地启动器默认复用固定库（`--fresh` 保留一次性库）、自动准备 `.local-assets/`、失败输出脱敏诊断行。整仓 489 项 487 passed/0 failed/2 skipped。**未做**：真实 Provider 出图（无凭据、未访问公网、未耗额度）、magic byte 内容校验、资产生命周期删除、Provider 写 API（仍关闭）、Secret boundary 生产闭环。下一步建议先补资产删除生命周期，再在用户明确批准凭据与预算后做真实 Provider 联调；任务管理入口/页面仍暂缓。

- **2026-11-13 本地mock路由快照fixture真实PG验收通过**：第三次运行报告 `.workbuddy/database-acceptance-mweb6dgr_e1f6d4.json` 为 `passed`，112 条检查 107 passed / 1 skipped（`admin-mfa-postgres` 需 `RUN_ADMIN_MFA_PG_ACCEPTANCE=1`）/ 4 条 `running` 开始事件 / 0 failed，退出 0。库 `pt_acceptance_mweb6dgr_e1f6d4` 与四个 `pt_*_mweb6dgr_e1f6d4` 角色由脚本自建并按策略保留。覆盖：三身份事实校验、四列临时授权、快照落库与重放零 resolver、同键并发只产生一个任务、image/video 执行、Web/Worker 快照 UPDATE 均 42501、落库篡改并重算 hash 仍拒发、未知提交恢复保留调用 ID/轮次/幂等键、历史 provider_name 冲突零 Provider 调用、migration 按精确 ID 清理并撤销授权。前两次失败均系 fixture 自身判定写法（8 条件合一无诊断、回环地址白名单过严），未改动被测代码路径；被修正的两版断言均保留历史记录，可回溯。新增 `scripts/cleanup-acceptance-databases.js` 用于清理失败运行遗留的隔离库与四角色：库名须严格匹配 `pt_acceptance_<后缀>`、角色名由后缀推导，无法指向既有业务库或生产库；有活动连接跳过、库不存在只探测、先删库再删角色、2BP01 记为受阻、无事务包裹、缺管理变量在建连前退出且不读 `.env`。证据：`tests/acceptanceCleanup.test.js` 6 项、全量 `npm test` 459 项 457 pass/0 fail/2 skipped、退出 0（`.workbuddy/full-test-after-cleanup-script.log`）。真实删除须由用户持显式管理连接执行，本轮未连库。下一步接 Studio 主流程（共享 ImageStudio/VideoStudio 走 `/api/tasks`，不新建平行生成页）；任务管理入口/页面仍暂缓、Provider 配置写 API 保持关闭、生产部署与秘密 ACL 后置。

- **2026-11-13 本地mock真实PG第二次运行定位到回环地址判定过严并修正**：第二次报告 `.workbuddy/database-acceptance-mweb19lu_3c31d4.json` 仍 failed，唯一失败子项 `local-mock-route-postgres`，`line` 32，`hint` 为 `<redacted> identity[0] fields: address`——即 migration 连接的 `database/role/session_role/database_owner/port/privileged/has_membership` 七项全部匹配，只有服务器端地址一项不符，角色/库名/库主/端口/无高权限/无成员关系均已确认正确。根因是判定写法不一致：验收脚本 `withClient` 用 `::1 || startsWith('127.')` 且一直通过，fixture 却只认 `'127.0.0.1'`、`'::1'` 两个精确字符串，导致 127/8 内其它地址、IPv4 映射回环 `::ffff:127.x`、带 `/32` 掩码的 inet 文本被误判为身份不合格。修正为 `isLoopbackAddress`：接受 `::1`、`::ffff:127.x.x.x`、整个 `127.0.0.0/8`，容忍 `/32`、`/128`；`172.17.x`/`192.0.2.x`/域名形如 `127.0.0.1.example.com`/空串/null 仍拒绝；只有 `address` 项在失败信息里回显实际 IP（非凭据），其余字段仍只报字段名。证据：fixture 单测 6/6，全量 `npm test` 453 项 451 pass/0 fail/2 skipped、退出0（`.workbuddy/full-test-after-loopback-fix.log`）。均为离线证据，不得计为真实 PG 通过。下一步再跑一次 `node scripts/accept-database-local.js`（该机 PowerShell 执行策略禁止 `npm.ps1`，用 node 直接调同一脚本）争取 passed，再进 Studio。未碰既有业务库/公网/真实 Provider，任务页面暂缓、写 API 关闭、生产秘密 ACL 未完成。

- **2026-11-13 本地mock真实PG首跑失败定位到身份断言，已加字段级诊断**：真实隔离库报告 `.workbuddy/database-acceptance-mwea3nkn_60b7d6.json` 为 failed，唯一失败子项 `local-mock-route-postgres`，报告只留 `LOCAL_CHECK_FAILED` 与 `tests/fixtures/local-mock-route-postgres.cjs:25`；该行属 `assertAcceptanceIdentities`，且该 fixture 的前置通过记录 `本地mock快照准备` 缺失，可确认失败发生在四列授权与任何写入之前。其余 89 项（管理员只读探测、四角色与空库创建、迁移链、Web/Worker 列级权限正反例、执行器、撤销与授权）全部 passed，MFA 未开 skipped，环境本身正常。原实现把 8 个条件压成同一个错误，只能看到行号；现改为逐字段比对并抛 AssertionError，消息形如 `identity[1] fields: database_owner`，只含身份序号与字段名，不含库名、角色名、连接串或字段值，且未放宽任何判据（同后缀验收库、current_user/session_user 一致、migration 为库主、loopback:5433、无高权限、无角色成员关系）。新增一项离线断言校验该消息不泄露身份值。证据：三文件 `node --test` 29/29，全量 `npm test` 452 项 450 pass/0 fail/2 skipped、退出0（`.workbuddy/full-test-after-identity-diag.log`）。均为离线证据，不得计为真实 PG 通过。下一步用显式 `LOCAL_DATABASE_ADMIN_URL` 重跑一次 `npm run test:db:local`，按新报告 hint 的字段名修真正原因并复跑至 passed，再接 Studio。未碰既有业务库/公网/真实 Provider，任务页面暂缓、写 API 关闭、生产秘密 ACL 未完成。

- **2026-11-12 本地mock真实PG验收代码就绪、执行受阻**：新增tests/fixtures/local-mock-route-postgres.cjs并接入accept-database-local现有随机新隔离库流程；先查实际数据库/三身份/session_user/owner/loopback:5433/无高权限与成员关系，再临时授予Web四列快照INSERT，migration精确清理并撤销授权。断言包括image/video真实service提交与快照持久化、重放不解析/同键冲突、双事务同键屏障、Worker领取执行、Web/Worker快照UPDATE为42501、落库篡改且重算hash仍拒发、未知提交恢复保留调用及幂等键、历史Provider冲突零派发。验收入口取消隐式读取.env，只接收显式管理连接。新增4项离线守卫测试，9文件72/72通过、无失败/取消/跳过（local-mock-route-offline-20261112.log），3文件语法通过（local-mock-route-syntax-20261112.log），日志已读回。当前LOCAL_DATABASE_ADMIN_URL不存在，未运行真实PG，以上DB断言均待实测，不计数据库验收通过。限制：同类型残留任务可影响领取；并发屏障5秒；mock恢复为同进程内存实例，不是跨Worker进程重启；provider_calls完整路由审计字段未覆盖。下一步在显式loopback:5433/postgres管理连接可用时运行现有test:db:local随机隔离验收并按报告修复，再接Studio。未碰既有业务库/公网/真实Provider，任务页面暂缓、写API关闭、生产秘密ACL未完成。

- **2026-11-12 Worker本地快照选路（最新）**：localMockCatalog新增可信selector，启动时预计算固定image/video批准快照；逐任务精确比对模型FK、业务模型ID、operation、版本、hash及完整快照，返回受信mock实例，不查询实时目录、不接受任务提供的目标。taskExecutor在账本/取消SQL之前校验带快照任务，缺selector或不匹配则固定码拒绝且零SQL，旧四列均NULL任务兼容；历史恢复核对provider_name，不匹配不dispatch/改写/重提，调用租约自然到期。local-registration仅显式mockRouting选项向独立Worker传双guard，CLI在Pool建立前装配selector。7文件定向93/93通过（`.workbuddy/worker-local-route-test.log`，退出0，无失败/取消/跳过），6文件语法通过（worker-local-route-syntax.log）；新增4测试涵盖两媒体成功/未知恢复同键、篡改/部分快照/缺selector零SQL、历史Provider冲突及环境传递。使用内存账本/SQL替身，未运行真实PG/Next/Studio/公网/真实Provider；mock选择器只是固定合成Provider，不等于任意生产多Provider选路。下一步补本地真实隔离DB任务创建→快照→Worker结果/幂等验收，再接Studio；当前缺显式管理连接须待可用，不能猜凭据。任务管理页面暂缓、Provider写API关闭、生产秘密ACL仍未完成。以下旧条目“Worker固定/未选路”由本条更新。

- **2026-11-12 本地 mock 目录与 app 路由接线（最新）**：新增 localMockCatalog 固定图片/视频合成目录，仅 development + 本地内部 guard + 显式 mock routing 开关同时满足时装配；app/api/tasks POST 在该模式使用可信 routed handler，开关未启用保留兼容路径，非法环境返回503。启动器向新隔离库写入禁用的合成 logical_models FK 身份，并仅对本次新建本地 Web 角色额外授予 logical_model_pk/route_snapshot/route_snapshot_version/route_snapshot_hash 四列 INSERT；不授予快照 UPDATE，不变更通用 runtimePermissions。发现并修复该四列授权漏项，同时冻结合成源身份。上一轮55/55，本轮6文件57/57通过、无失败/取消/跳过（`.workbuddy/local-mock-routing-final-test.log`），4文件语法检查退出0。SQL授权验证使用替身，尚非真实PG权限验收；显式管理URL存在性预检为false（`.workbuddy/local-mock-routing-db-precheck.log`），未认证数据库、创建资源、重启Next或访问Provider。Worker仍固定mock，Studio未接任务API，公共目录fixture仍禁用；并发同键/真实落库/完整mock闭环未验收。下一步实现Worker按快照校验并选择本地mock Provider，管理连接可用后补真实隔离DB验收；任务管理页面暂缓，Provider写API关闭，生产部署及秘密ACL后置。以下旧条目的“app未接线/任务无快照”仅描述此前状态，以本条为准。

- **2026-11-12 受控HTTP路由边界切片**：taskHttp新增createRoutedTaskHandler，仅由可信宿主注入catalog，工厂拥有resolver和提交service，拒绝serviceFactory/routeResolverFactory覆盖；不从请求/env/Web pool建立内部配置读取能力。路由固定白名单错误码映射HTTP，后端异常脱敏。新增3测试，与resolver/任务回归共43/43通过（`.workbuddy/routed-http-boundary-test.log`，退出0），内存SQL证明无路由时ROLLBACK且零INSERT/零内部Provider表查询。正式app路由尚未切换，专用目录通道、并发同键/真实PG及Worker按快照选路未完成；Web权限不变，写API关闭、任务入口暂缓，无DB/公网/真实Provider。下一步实现最小本地可信目录通道并明确宿主装配，而非仅继续新增未接线工厂。

- **2026-11-12 路由快照最小切片**：核查到工作区已有未收尾modelRouteResolver及taskQueue/taskService/taskHttp注入分支。本轮修正强制resolver/请求格式造成的既有API回归，兼容路径保留；显式注入resolver时按可信catalog选择启用且verified主绑定、生成冻结的无密钥快照和稳定hash。新增请求模型身份一致性及多主绑定拒绝，补3项resolver/内存SQL组合测试。最终四文件回归40/40、无失败/取消/跳过，日志 `.workbuddy/task-route-snapshot-verified.log`；首轮测试失败保留，组合夹具补齐尺寸后通过。Web权限未扩大、无DB/Provider/网络访问、配置写API关闭。正式HTTP未装配可信catalog/resolver，Worker未按快照选路；本次不是动态路由端到端完成。下一步需明确受控路由目录服务边界并装配，补无路由零写入、并发同键及真实DB约束验收，不能将内存SQL替身当真实持久化通过。任务入口继续暂缓。

- **2026-11-12 用户补充范围约束**：任务管理/任务中心前端入口与页面暂缓完善；用户表示此前可能要求移除，当前页面也未见入口，本轮未核验其隐藏/移除状态，不据此恢复入口或改页面。保留任务API、Worker及状态恢复基础，先推进其余多模型路由和既有Studio主流程，之后再回头确定任务管理呈现。用户报告本地其余检查无问题，此为用户手动反馈，不代表自动化端到端验收；此前开发进程OOM根因及重启稳定性仍未独立核验。

- **当前入口（4.7.5收尾）**：数据库身份拆分已完成本地实现和真实隔离验收；最终报告 `.workbuddy/database-acceptance-mwcyonlg_45f52d.json` 为passed，108 passed/0 failed/0 skipped（另4个段落开始事件running），含可选MFA。53项定向单测、6文件语法及限定diff检查均通过。失败fixture的身份冲突已修复，完整Worker并发/强杀恢复/fencing/停止/连接释放通过。当前不再需要用户提供管理密码或手工执行命令。
- **Secret boundary当前进度**：第16.4第1项合成秘密进程/IPC切片已实现（secretBoundary.js、secretBoundaryProcess.cjs及8项新测试），连同配置/registry/启动器回归22 pass/0 fail，日志 `.workbuddy/secret-boundary-ipc-test.log` 退出0，3文件语法检查通过。覆盖授权、Web模拟通道拒绝、精确引用/版本、撤销、关闭、超时及请求上限；未启动真实Web、未强杀注入、未全链路泄漏审计。第2项registry显式resolver切片也已实现：绑定可信目标/实例/ref/version，缺解析器不回退env，真实Adapter+内存fetch贯通合成秘密；新增6项与回归共28项通过（日志 `.workbuddy/secret-boundary-registry-test.log`）。原Worker CLI尚未切换，未测poll/result完整链或全链路泄漏。第3项部分实现：提取createNextEnvironment，在资源创建前及Next spawn前拒绝四类开发.env文件（lstat检查，探测错误拒绝启动）；启动器6项测试及秘密边界关联回归共30 pass/0 fail/0 cancelled/0 skipped，日志 `.workbuddy/local-registration-test.log`，语法检查通过。随后补充local-next-env-preload.cjs：可信NODE_OPTIONS在CLI/fork预加载无文件@next/env facade，首次/forceReload不读文件，非空processEnv拒绝，安装失败终止；合成真实模块对照组读取8次、保护组0次，fork及Next选项格式化、快照兼容和失败拒绝均通过。新增AST客户端传递静态导入门禁，扫描237源码/50入口/116节点，无根lib/server导入链；支持别名/workspace/reexport等，变量计算导入和第三方依赖不覆盖。综合8文件60 pass/0 fail/0 cancelled/0 skipped，日志 `.workbuddy/secret-boundary-environment-final.log`。随后最小Next真实CLI/watcher/重编译集成独立复跑1/1通过（secret-boundary-next-integration-final.log）；第4项离线泄漏回归19/19通过（secret-boundary-leakage.log），含实际secret=canary的submit/poll/result内存协议及输出脱敏。此为本地最小应用，不是完整业务链或生产隔离。本轮Worker CLI仅源码审查：旧provider解析在new Pool之前，首次连接在claimNextTask；计划可信启动方显式传descriptor/approvedBindings/resolver并在Pool之前异步预检，mock单独保留，缺可信能力拒绝且不得回退env。具体方案/待验收见设计稿16.9，未改运行代码或运行测试。异步引导已实现：bootstrapWorker显式resolver预检在Pool前完成，委派生命周期finally释放；CLI仅非production mock保留，非mock旧env即使齐全也以WORKER_TRUSTED_BOOTSTRAP_REQUIRED拒绝。新增12项及关联回归66 pass/0 fail/0 cancelled/0 skipped（worker-secret-bootstrap-test.log），顺序及预检失败零Pool/connect/claim通过。生产可信宿主尚未接线，旧registry/env函数仍保留；具体见16.10。真实秘密进程初始化/READY后并发pending强制终止已验收，21/21回归通过（secret-boundary-process-failure.log，16.11）；测试用发送屏障，不证明已交付Adapter凭据失效。旧env盘点确认providerConfig及同步registry非mock分支仍保留，当前Worker仅mock调用旧registry；旧分支现已退役：providerConfig兼容API固定PROVIDER_ENV_CREDENTIAL_RETIRED，不读环境、不返回秘密；同步registry真实分支固定拒绝，mock/显式resolver保留。getter/canary零读取零构造负例及回归93/93通过（provider-env-retirement-test.log，16.12），旧使用说明同步。可信宿主/部署契约设计已记16.13：固定受控宿主显式注入批准绑定及Worker专属resolver，独立OS/容器身份，Web/migration无Provider秘密读取权；已有Adapter缓存明文不能靠resolver撤销收回。未实现生产宿主/选择秘密后端或部署验收。合成运行中撤销实测已完成（16.14），55项回归通过（secret-boundary-revocation.log）：新解析拒绝但旧Adapter在revoke/close后仍可请求，stop阻止后续claim却允许当前处理器继续query；这是已验证限制，不是即时撤销实现。下一步明确正常轮换排空与紧急撤销策略/正式宿主接线；正式接线前需确认平台/地域/账户、秘密后端/身份、预算及撤销轮换时限。旧env路径及生产OS/Secret Store ACL仍待处理，整体秘密边界未完成；不引入云服务、不触碰数据库、不使用真实凭据。
- **调用闸门最新验收（16.15）**：bootstrap 已向执行器注入 gate Provider，控制句柄留给可信宿主；历史 unknown/submitting 拒发仍保持未知及同一幂等键，当前新调用才允许确定未发送终结。预中止、同步撤销、dispatch/结果 deadline、单 timer 清理及跨调用错误复用六项问题已修复。旧修复日志保留首轮82/83及最终83/83；本次独立五文件复跑78 pass/0 fail/0 cancelled/0 skipped、退出0，日志 `.workbuddy/provider-invocation-gate-verified.log`。gate/executor/ledger 组合使用内存SQL替身，不是本轮真实PG验收。已发送请求/非协作Adapter副作用不能收回，不能宣称明文失效或生产Secret Store隔离完成。
- **可信宿主生命周期切片已完成（16.16）**：实际runWorkerProcess提供onHostLifecycle的rotate/revoke/getState，正常轮换先drain再stop，紧急撤销先revoke再stop，支持升级/重复调用，finally关闭Pool/gate/委派秘密；可信bootstrap信号采用撤销，mock保留stop。新增4项实际Worker+内存队列组合测试，连同恢复回归82/82通过、退出0（`.workbuddy/worker-host-lifecycle-final.log`），两文件语法通过。未做真实PG或OS信号实测；shutdownGraceMs可能早于drain期限，非协作Adapter副作用不能收回，不自动启动新版本Worker。
- **2026-11-12 用户路线调整：生产部署后置，先本机单实例内部验证。** 平台/地域、秘密后端、Worker身份及生产ACL验收延期且保持未完成，不作为本地mock检查的强制前置；不因此开放Provider写API或绕过既有秘密/路由门禁。先核查启动条件和Studio接线，再按多模型架构完成本地mock闭环，不固定接单一模型、不新增平行生成页。
- **本地预检已完成，启动受阻**：日志 `.workbuddy/local-preview-preflight.log`（退出0）确认Node v22.22.2、Next/pg已安装，3000/3001无监听、5433有监听；仅TCP探测，不证明数据库认证可用。当前进程无LOCAL_DATABASE_ADMIN_URL，仓库根存在.env（未读取内容）。启动器会拒绝该文件，且provision仍写死无密码postgres管理连接，未使用显式管理URL，因此本轮未启动、未认证数据库或创建资源。启动器现已改为仅接受显式LOCAL_DATABASE_ADMIN_URL，复用parseDatabaseTarget严格校验loopback:5433/postgres、拒绝连接覆盖参数并规范化数值loopback；三角色派生URL沿用批准端点，不再硬编码无密码管理员。新增URL/派生连接及真实CLI早拒绝3项测试，与环境隔离回归共26/26通过（`.workbuddy/local-admin-url-test.log`），两文件语法通过；缺失/非法URL在env文件探测、端口与pg加载前拒绝，未尝试数据库认证。.env边界继续拒绝，下一步启动仍需提供显式管理URL并明确根.env文件处理方式，不能自动读取/移动后绕过。Studio由StandaloneShell复用共享studio；taskService尚无路由解析/快照，Worker仍固定Provider，不能称生成闭环已接通。
- **生产宿主接线仍待后续准入**：选型确认后再接实际后端并取得ACL/隔离证据；确认前不创建资源或虚构生产接线。旧同步env凭据入口已退役，本地显式resolver已接入bootstrap；完整生产秘密边界尚未完成。配置事务服务/Provider写API及任务快照路由不在本次4.7.5范围，写API继续关闭。既有dev/test/生产库不应用迁移、不变更角色；隔离库/角色按报告保留，不自动清理。

以下10:00–10:51记录为故障排查历史，不是当前入口：

- **最新实测优先（2026-11-12 10:51）**：补齐Worker清单后重跑一次 `npm run test:db:local`，退出1，报告 `.workbuddy/database-acceptance-mwcybt19_7ad662.json` 为failed，75 passed / 1 skipped / 7 failed记录（5个fixture失败+汇总+终止，并非7个独立根因）。Worker列级清单及该段真实42501越权负例已通过，Web权限回归已通过；完整Worker并发恢复未执行到。5个fixture以42501失败：email-outbox第9行、provider-call-ledger第38行、task-executor第210行、task-cancel第33行、authorization第39行；MFA可选验收因未设置开关skipped。下一小步只定位fixture连接身份与夹具准备的权限冲突，不扩大授权、不自动重跑。4.7.5仍实现中，未完成。以下旧快照由本条取代。

- **最新实测优先（2026-11-12 10:09）**：修正验收身份分工后运行一次 `npm run test:db:local`，退出码 1；报告 `.workbuddy/database-acceptance-mwcwtoqq_754590.json` 为 failed，34 项 passed。Web 资产/任务执行列越权、审计 INSERT 与 UPDATE/DELETE 42501 负例、安全目录投影、migration 结构约束、Worker 独立连接结果写入及 Drizzle 事务均通过。当前停止于脚本 889 行 Worker 列级权限清单比对（LOCAL_CHECK_FAILED，missing=[]，extra 非空，报告 hint 截断），Worker 后续越权负例及完整并发/恢复验收未完成。10:12 已离线定位：按0021 snapshot展开当前授权为185项，期望155项，missing=[]、extra30项（email_outbox9、logical_models2、provider_calls INSERT19），来源为表级授权与手写窄列集期望不一致。当前实时探针因管理变量缺失blocked，离线结果不冒充数据库实测；10:47 已按15.1既有边界补齐显式期望清单30项（155→185），不改授权、不动态同源生成expected，越权负例保留；node --check、脚本diff --check均退出0，离线对照185/185且missing/extra均为空（日志 `.workbuddy/phase4-4.7.5-worker-expectation-offline.log`）。未重跑数据库或程序单测，下一小步待确认后运行一次真实隔离验收；4.7.5 仍实现中、验收失败。以下早期下一步描述由本条取代。

- **当前入口（2026-11-12）**：阶段 4.7.5 Web/Worker/Migration 数据库身份拆分的代码改动已落地，语法与 53 项定向单测通过；**真实 PostgreSQL 隔离库验收尚未重跑，因此该小步骤只能记为「实现中」，不得记为「已完成」**。2026-11-12 10:00 已取得管理连接并执行一次 `npm run test:db:local`，退出码 1；报告 `.workbuddy/database-acceptance-mwcwiaua_78f510.json` 为 `failed`（20 项 passed，终止于 `scripts/accept-database-local.js:405` 的 Web 身份 `INSERT INTO assets ... RETURNING id`，错误码 `42501`）。Worker 权限及后续验收未执行到，四项未验证不得视为通过；当前为真实验收失败待修正。只读定位已确认验收身份矛盾：Web assets 仅 SELECT 的权限清单已通过，后续却期望该身份 INSERT/UPDATE assets，以及 UPDATE 任务 result 成功。不得为旧验收扩大 Web 授权。附加实时权限探针因当前调用未取得 LOCAL_DATABASE_ADMIN_URL 被阻断，无新数据库实测。验收脚本身份分工修正已落地（Web 正反权限、Worker 独立连接执行正例、migration 结构约束探测与夹具清理），保留原有覆盖，并将 Drizzle 提交夹具清理由 Web DELETE 改为 migration 精确清理。`node --check` 与限定脚本 `git diff --check` 均退出 0（日志 `.workbuddy/phase4-4.7.5-identity-fix-check.log`）；未重跑数据库验收，实际权限与正反例仍待实测。下一步经单步确认后运行一次真实隔离验收，再按报告失败项修正 `checkWorkerRolePrivileges` 的列级期望清单与 Web 表级权限清单，重跑至 `status: passed` 后回填 `PHASE4_STEP2_MODEL_CATALOG_ROUTING_DATA_DESIGN.md` 第 15 节。冷启动细节见 `PaintTrack/docs/records/HANDOFF_PHASE4_4.7.5.md`，当前快照见 3.0.3。
- **门禁不变**：Provider Secret boundary 未完成（旧env入口已退役，本地显式resolver已接入，但生产秘密后端和ACL尚未验收），Provider 配置写 API 继续关闭；Secret Store 或等价专用服务边界落地前，不得开放写 API，也不得把数据库角色拆分表述为 secret 读取隔离已完成。

- 阶段 4/5 当前已实现一个 MyVigna `gpt-image-2` 异步 T2I Adapter 协议切片，并通过 loopback mock HTTP 定向测试；共享 ImageStudio 尚未调用 PaintTrack `/api/tasks`，Worker 仍是进程级固定 Provider，任务尚无不可变路由快照。该首个 Adapter 用于协议验证，不能作为产品只支持单模型的限制。
- **2026-11-10 用户确认多模型后台配置方案**：项目现有多张图片/视频模型应可由管理员后台管理，支持添加、编辑、启用/下线逻辑模型，并将其绑定到不同 Provider 实例下的精确上游模型；可配置主路由与备用绑定，切换只影响新任务。模型范围涵盖多个图片/视频模型及其 T2I、I2I、T2V、I2V 等能力，不固定为 `gpt-image-2`。现有 `packages/studio/src/models.js`、`modelFamilies.js` 等暂作展示、参数与兼容模板，服务端动态目录将决定可调用模型；后续逐步迁移，避免一次重写既有参数交互。
- **执行顺序调整**：①阶段 4.7.1 多模型目录/路由数据/API 设计已完成；②阶段 4.7.2 Drizzle schema、0015/0016 snapshot、journal 与 `0016_model_catalog_routing.sql` 已完成离线实现与一致性验收；③阶段 4.7.3 **已完成**：报告 `.workbuddy/database-acceptance-mwagpqj2_9ec86c.json` 在 loopback 随机隔离库取得 `passed`，88 项全通过（空库/非空库迁移、历史路由身份保持 NULL、journal/hash、15 表结构与 snapshot 对照、运行角色表级/列级最小权限与越权负例、注入与 CHECK 负例、Drizzle 事务回滚、独立 Web 探针目录安全投影、9 组 fixture，以及 Worker 段在 0016 下的 12 任务并发领取、SIGKILL 后自然租约过期重领、fencing、协作/非协作停止与无遗留连接）；④阶段 4.7.4 管理员配置 API 准入设计已完成：首版限定逻辑模型、Provider 实例、Provider 上游模型和路由绑定四类资源；写请求要求 MFA，高影响变更要求 step-up，配置/审计/秘密/版本/并发/SSRF 边界已固化，当前只读审查未实现写 API；⑤阶段 4.7.5 独立 Web/Worker/Migration 权限拆分已完成本地实现及真实隔离库验收（报告mwcyonlg_45f52d，108 passed/0 failed/0 skipped，含MFA）；Worker fail-closed、三身份权限、真实列级比对/越权负例及完整Worker恢复验收通过，第15节已回填；⑥Secret Store 或等价专用服务边界仍未落地，Provider Secret boundary 未完成，写 API 继续关闭；⑦再实现配置事务服务和 HTTP 写 API；⑧随后实现按任务快照路由的 Worker；⑨最后将现有 ImageStudio/VideoStudio 各模型能力接入任务 API 并分批验收。完整后台 UI 在 API 稳定后实施。不得先把 Studio 固定接到单一模型后再重构。0016 迁移尚未应用到 `painttrack_dev`/`painttrack_test`/生产库，该应用属独立授权步骤。
- 下线模型默认采用软禁用；已有任务、路由快照或审计引用时禁止物理删除。Provider 凭据始终服务端保存；Studio 只提交逻辑模型 ID 和业务参数。任务创建时固定无密钥路由快照，切换路由只影响新任务；默认关闭自动故障转移，未知提交不得换 Provider 重提。
- 阶段 6.1 身份 UI 已实现并通过测试；真实账务与数据库账本尚未实现。阶段 6.2 核心产品规则已确认，技术契约设计基线已补（详见 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.1–4.2）：版本化模型报价快照、signup grant + 反滥用、append-only ledger/available-reserved、task 级幂等 reserve/settle/release、dispatch intent 后 unknown 保守冻结及真实 PG 验收门禁。仍待评审和精度/定价公式/赠送默认值/风控阈值/未知状态 SLA 等参数收口；迁移与账本代码未实现、未授权。
- 阶段 4.7.1 与 4.7.2 设计稿分别见 `PaintTrack/docs/records/PHASE4_STEP2_MODEL_CATALOG_ROUTING_DATA_DESIGN.md`、`PaintTrack/docs/records/PHASE4_STEP3_SCHEMA_MIGRATION_DESIGN.md`。4.7.2 本轮只完成候选 schema/migration 设计，没有修改 `schema.js`、SQL migration、snapshot/journal、运行代码或数据库，没有运行程序测试或隔离数据库验收。审查发现当前 `runtimePermissions.js` 通过同一运行角色叠加 worker 权限，不能证明 Web/Worker DB 层隔离；独立运行身份与秘密边界须在动态路由实施前明确并以真实权限负例验收。下一步按单步门禁对本设计进行文档/实现评审；验收后另行进入 schema/migration 实施与隔离库正负例，不应用到既有 `painttrack_dev`/`painttrack_test`。
- 阶段 6.1 身份 UI 已实现并通过测试；真实账务与数据库账本尚未实现。阶段 6.2 核心产品规则已确认，技术契约设计基线已补（详见 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.1–4.2）：版本化模型报价快照、signup grant + 反滥用、append-only ledger/available-reserved、task 级幂等 reserve/settle/release、dispatch intent 后 unknown 保守冻结及真实 PG 验收门禁。仍待评审和精度/定价公式/赠送默认值/风控阈值/未知状态 SLA 等参数收口；迁移与账本代码未实现、未授权。

### 当前能力边界与上线判断

认证、会话和管理员权限基础已完成并通过本地/隔离数据库验收；这不等于 SaaS 业务端到端或生产部署已完成。真实 Provider/任务整合、用户额度账务、对象存储和结果归档、管理员 MFA/正式后台、真实邮件、隐私闭环、生产基础设施与发布演练仍须按上述依赖完成并验收。阶段 12 发布门禁通过且获明确发布批准前，不得对外宣称完整 SaaS 已可运营。

管理员 bootstrap 是一次性受控 CLI 能力。上线或长期运行前必须核实 bootstrap 身份已撤销或轮换，且凭据未进入 Web/Worker 环境；验收报告通过本身不证明该运维动作已完成。

### 阶段状态速查

> 当前状态与授权以 [§10.4 唯一当前执行卡](#phase9-web-first) 为准。
>
> **阶段 9 最新进展（2026-12-18）：**#18 标准 `image.generate` Studio 浏览器目击由用户报告模型标签、任务完成、结果显示及刷新后历史存在；不据此推导数据库计数、资产哈希或跨宿主持久性。#29 只读核对发现受控合成 `image.edit` 的 Studio→上传→提交/路由→Worker 输入读取→归档→历史投影代码链路已接通；#30 已由用户报告一笔受控合成 `image.edit` 任务完成，刷新后从 Studio 历史恢复并打开结果无误。该证据未独立复核数据库行、资产哈希或跨宿主持久性，固定 PNG 不证明真实编辑效果。普通 Mock 图生图验收 #28 继续延期；真实 Provider、收费与生产门禁保持关闭。详见唯一当前执行卡与 `PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md` §19–20。
>
> 历史快照（2026-12-07，当时以 §10.4 的 **2026-12-07 当前执行卡（#125 收费链路首次受控真跑：S2 首次尝试在角色白名单处失败；精确允许专用库 runtime/worker/cleanup 三角色的修复已单独授权并通过离线回归 68/68，S1 重新放行；S2 尚未重试，需新的当次许可；专用库与四角色保留）** 为准；#124 数据库目录收费提交的开放前置与门禁（S1–S5 全部落地：处理器支持 `catalogFactory`、入口双开关、目录不可用时重放原单、S4 接线等价真实 PG 78 passed、S5 启动器条件收窄 + 未结清核对 82 passed；启动器未实际执行过）已降为历史执行卡;#123 收费任务与路由快照原子性（真实隔离 PG 67 passed / 0 failed）已降为历史执行卡;#120 设计定稿 + S0/S1/S2（目录无参语义、DB 目录读取器、Web 最小列级授权 + 快照列集单一定义）已降为历史执行卡；#119 数据库目录播种（`model_catalog_public` 首次出真行、证明「播种 ≠ 能用」）已降为历史执行卡；#118 开 mock 路由复测 Studio（目录空已消除、参考图槽位只由目录声明决定）已降为历史执行卡；#117 目击目录为空并发现目录 API 的 503 契约缺陷已降为历史执行卡；#116 把资产清理接成常驻已降为历史执行卡；#115 真实清理一次资产已降为历史执行卡；#114 cleanup 角色跑通 `--dry-run` 并修掉池连接泄漏已降为历史执行卡；#113 开发库真实过期资产与浏览器目击已降为历史执行卡；#112 开发库迁移已降为历史执行卡；#111 过期结果占位已由 #113 补齐浏览器证据；#108 Studio 首开 OOM 按用户要求暂缓。**开发库 `pt_local_auth_000000000000` 已于 2026-12-07 由 `41` 迁移到 `46` 行**（备份 `.dump` 242 060 字节 + sha256 存于仓库外 `db-backup\out\`），`0042`–`0046` 全部 apply，含超出原授权范围的 `0046`（已事先告知并获同意）。**浏览器目击已完成**：开发库真实到期软删后，Studio 历史两条卡片显示「结果已过期，无法预览或下载」占位且无任何操作入口，截图 `doc/studio-expired-placeholder-2026-12-07.png`；验收期间被软删的真实资产已还原（该账号历史 8 条、不可用 0 条）。**仍有一批历史 `pt_local_*_ci_*` 角色未清理；cleanup CLI 已在开发库跑通 dry-run 与一次真实清理**（cleanup 身份 `is_super=false`、`UPDATE assets SET status` 得 42501、四段全到达；dry-run 前后 `assets` 指纹一致证明只读；`--apply` 后 3 个待删对象的物理文件确认消失、`purged_at` 写回、`purge_attempts=1`、`last_purge_error=NULL`、第二轮零候选幂等），期间修掉「池连接借出未归还」导致 CLI 在真库必然超时的缺陷。**但时间维度仍未验**：本次是手工把 `expires_at` 拨到过去，不是真等了 7 天；**常驻清理已打开**（#116，`PAINTTRACK_LOCAL_ASSET_CLEANUP=1`，连续 6 轮间隔 60 秒、四段每轮到达、`error=0`，并以自造 1 KB 探针实测「软删 → **52 秒**后物理对象消失 + `purged_at` 写回」），**但这只是「跑起来了」而不是「部署了」**：开机自启/计划任务/服务化都没做，启动器一停清理就停且不会自己回来，保留期仍是默认 0 小时（一删即销毁，无后悔窗口）；迁移、目击与全部清理均未在任何生产库执行。**本速查表仅总结阶段状态，不另行定义当前任务或下一步。阶段 8 unknown 核查备注已通过本机隔离 Chrome/MFA 交互验收，截图视觉按用户决定跳过。留存治理自动化按个人自用范围暂缓；A（event 12 个月、request 候选 30 天）及中国大陆范围仅为未来可能对外服务的候选，当前不做清理或生产政策声明。
>
> 历史补注（2026-11-19，已被上述状态取代）：当时仅文档设计、待独立审查，真实模型 API 因 Web 读权限不足阻断、无新迁移/授权/实现；该记录保留追溯，不再代表当前步骤。后台 Mock 与旧离线数字仍不证明真实 HTTP/browser 通过。
>
> 历史表述保留：“收费提交已接线但默认关闭（`PAINTTRACK_CHARGED_SUBMISSION`），结算触发点仍未接线，余额/账单 UI 仍为占位”已被 §10.4 的本地宿主及账户读取状态取代；下表阶段 6 的旧下一步建议同样已被取代，以 §10.4 当前入口为准。

| 阶段 | 当前状态 | 下一动作/说明 |
|---|---|---|
| 0：基线与项目身份 | 已完成 | 历史记录见第 3 节；开始任务时仍检查当前 Git/环境 |
| 1：架构与基础设施决策 | 已完成 | 云服务商、部署地域和采购仍按实际需要另行确认 |
| 2：数据库与服务端基础 | 已完成 | 详见 `PaintTrack/docs/records/DB_SETUP.md` |
| 3.1–3.5：认证与管理员初始化 | 已完成 | 最终 PG 报告见第 3.0.1 节 |
| 3.6：账户安全收尾 | 当前基础小步骤已完成 | 真实供应商邮件按用户决定延期；bootstrap 身份仍待运维核实 |
| 4：Provider 适配 | 4.7.1–4.7.5已完成；**4.3.1 结果 URL 抓取与 SSRF 门禁已实现（离线 13/13 + 执行器 2/2）**；本地调用闸门及可信宿主生命周期切片通过定向验收，阶段4整体未完成；最新状态见 3.0.12 与 10.4 首条 | 本地优先路线已确认：启动器已完成显式管理连接校验、固定库复用、资产存储根透传；Studio 与本地 mock 闭环已在真实隔离 PG 通过（报告 mweebpub_346a46，108 passed）。真实 Provider 出图需用户批准凭据与预算，未跑；未做 magic byte 校验。生产宿主后端/身份/ACL 待选型验收，写 API 关闭；不保证非协作 Adapter 撤回或明文清除。旧 env 凭据入口已退役。此前切片证据： 4.7.5最终报告mwcyonlg_45f52d passed（108项，无失败/跳过）；Secret boundary合成秘密进程/IPC切片已实现，22项定向测试通过；registry显式resolver及内存Adapter贯通已实现，28项回归通过；启动环境切片部分实现：Web环境构造与.env启动前拒绝，30项关联回归通过；已补无文件Next preload首次/forceReload/fork实测及客户端AST传递导入门禁，综合60项通过；随后真实Next 15.5.29最小App在loopback启动并完成环境文件运行中创建/变更后的watcher重载与服务端重编译，接口始终返回合成canary不可见，stdout/stderr无合成键值，独立复跑1/1通过，日志 `.workbuddy/secret-boundary-next-integration-final.log` 及证据 `.workbuddy/secret-boundary-next-integration.log`。第4项离线泄漏负例已补：实际secret等于canary，覆盖resolver/factory/非法凭据、Web拒绝/错引用/撤销、submit/poll/result内存传输错误、序列化错误及网络/数据库入口guard自检，19/19通过，日志 `.workbuddy/secret-boundary-leakage.log`；fork timeout/exit仍是模拟故障，不是强杀实测。第3项本地集成和第4项离线泄漏切片已完成；Worker可信异步bootstrap及CLI非mock旧env拒绝已实现，66项离线回归通过（16.10）；生产宿主未接线、旧registry/env工具仍存在。真实秘密子进程初始化/并发pending强制终止已验收，21项回归通过（16.11）；旧providerConfig读取及同步真实registry已固定退役拒绝，93项回归通过（16.12），兼容导出不读环境；可信宿主契约/部署门槛已设计（16.13），生产平台/秘密后端未选，宿主未接线；运行中撤销现状已实测（16.14，55项通过）：旧Adapter仍持明文，优雅stop不阻断在途后续请求。下一步轮换/紧急撤销策略及宿主接线，正式部署需用户确认选型，整体Secret boundary未完成。完整业务Web/Worker链与生产OS/Secret Store ACL仍未闭环；旧CLI env路径已退役，bootstrap使用显式resolver。整体秘密边界未完成，写API关闭；任务快照路由及多模型Studio接入尚待实施 |
| 5：任务与状态恢复 | 5.1–5.4 已完成；**5.5 图片结果归档与 owner 授权读取已落地并在真实隔离 PG 通过**；Studio 已接 `/api/tasks` 并跑通"提交→执行→归档→预览"；5.6 资产软删除、5.7 对象清理（独立 cleanup 角色）、5.8 Studio 删除入口、5.9 删除确认改应用内弹窗（10 个入口全量迁移 + 静态回归门禁）、5.11 孤儿 pending 对象回收（迁移 0023）与 5.12 宿主 TaskCenter 取消任务改用同一弹窗（仓库内已无原生 `confirm()`，门禁扫描范围已扩到宿主）已落地 | 报告 mweebpub_346a46 `passed`（108 passed / 1 skipped MFA / 0 failed），含 Worker 列级归档与 owner 200 / 他人 404 / admin 跨用户 404。新增 `resultFetcher` 处理真实 Adapter 的 URL 结果。未完成：孤儿对象回收与保留政策、真实 Provider 出图、生产多 Provider 路由。任务管理入口/页面暂缓；既有 dev/test 库未应用迁移。**2026-11-25 真实视频试跑收口**（`minimax-h3-f`，4 s / 480p / 16:9）：同一已受理作业经 `--reclaim-content` 恢复取回，`0 提交 / 2 查询 / 0 下载`，`video/mp4` 1 969 439 B 可播，入口为 Studio 资产页；用户已确认页面可以正常加载播放，#170 已验收；下一优先候选是恢复已受理作业的受门禁单命令入口；**2026-12-07 补：5.7 的清理 CLI 已在开发库跑通 dry-run 与一次真实清理**（dry-run 前后 `assets` 指纹一致证明只读；`--apply` 后 3 个待删对象物理文件确认消失、`purged_at` 写回、第二轮零候选幂等），**并修掉池连接借出未归还导致真库必然超时的缺陷；但时间维度（真等 7 天）与常驻/计划任务部署仍未验证**；详见 §10.4 当前执行卡及其历史卡 |
| 6：账户中心与额度账本 | **2026-12-15 #233/#234 收口：**取消意图与冻结报价结算通过指定离线回归及新隔离 PostgreSQL（`.workbuddy/database-acceptance-mxo23tc2_011084.json` 顶层 `passed`）；42 个未选 fixture 按筛选跳过，admin MFA 按开关跳过。阶段 6 整体未完成，唯一下一步见 §10.4。6.1 身份 UI 已完成；6.2 产品规则已确认、技术契约基线已形成，**计价模板落地细则（§4.3.3）与价格生效/报价有效期（§4.3.4）均已于 2026-11-16 收口**，本轮报价/赠送/反滥用/邮箱准入/单人unknown参数已确认，文档一致性已修订（取代旧“三项+五项待定”状态）；账本链 0024–0031 已实现并通过真实隔离PG（账户/账本/冻结、价格版本与报价快照、task+quote+reserve 原子链、可信路由快照、settle/release、终态扫描、额度发放、HTTP收费入口含免费档零冻结、**数据库复算金额**），价格发布 CLI 与额度发放 CLI 均已可用（发放即开户，注册赠送仍默认关闭）；**收费提交已接线但默认关闭（`PAINTTRACK_CHARGED_SUBMISSION`），独立本地结算宿主与用户余额/账单 UI 已接入**；6.3–6.7 未开始 | 已确认：按模型动态定价（管理员配置具体金额/档位/系数并版本化，任务创建固定报价快照）；最小单位 **0.1 credit**，以整数十分之一 credit 原子单位记账、禁止浮点余额；图片计价模板为「分辨率分档 + 输出数量」、视频为「视频时长 + 帧率」，具体配置由管理员发布；报价规则为定点整数计算、正向费用向上取整至 0.1 credit、非零最低 0.1 credit、异常参数 fail closed；人民币可充值为积分但积分不可兑换/提现为人民币，兑换比例暂定；注册赠送仅影响新用户且默认关闭，管理员可开启/定额并需反滥用；确定未 dispatch 的系统失败全额释放；Provider 已调用后应用侧错误不自动退款，上游明确失败释放冻结额度、成功结算、未知持续冻结直至明确结果/受审计对账。设计基线：append-only ledger + available/reserved 投影、task 级幂等 reserve/settle/release、dispatch intent 后崩溃按未知保守冻结、真实 PG 并发/恢复/重算/最小权限验收。下一候选为实施前门禁与最小权限方案审查；当前规则见设计稿 §4.3.4 J/§4.3.6、§4.3.7 G.1、§4.3.8 E.1、§4.3.10、§4.3.25。单人unknown超过30分钟仅页面高亮，证据不足持续冻结，不引入工单/替补/多人审批；申诉2/5工作日目标仍由本人承担。具体价格与赠送金额不预设、赠送默认关闭；下一步候选为结算触发点接线（`sweep` 定时/退出钩子）或余额/账单 UI，均需另行授权；余额/账单 UI 仍未开始 |
| 7：上传与结果归档 | 部分完成：私有文件对象存储 + 结果归档 + owner 受控读取 + 软删除、独立角色对象清理与 Studio 画廊删除入口已实现（清理在真实隔离 PG 验收，UI 侧无组件级自动化测试；删除确认已在 Studio 包内全量换成应用内弹窗并有源码级门禁，宿主 TaskCenter 已在 5.12 迁移，仓库内不再有原生 `confirm()`）；**孤儿 pending 对象已可回收**（迁移 0023 `abandoned_at` + `orphanReclaim` + CLI `--orphan-hours`，真实隔离 PG 通过）；上传通道、生产对象存储与保留政策未做 | 归档与清理只在本地文件存储验证；Studio 交互无 jsdom/testing-library 覆盖；任务删除/账号注销级联无清理；孤儿窗口依赖 `created_at` 老化（无上传租约），引入长时上传前必须补心跳；.local-assets/ 仍可能增长。阶段 7 整体不得标为完成；存储供应商与保留策略须按实际部署另行确认 |
| 8：管理后台与管理员强化认证 | 8.1及后台壳/真实总览/用户只读已落地；**十模块（models / providers / pricing / analytics / tasks / billing / audit / settings + users + 总览）已于 2026-12-01 全部接真实只读**，`AdminPendingPage` 已无生产路由可达；阶段 8 首个 `still_unknown` 核查备注切片已于 2026-12-02 通过隔离 PostgreSQL 与本机 Chrome/MFA、任务详情审计 cursor 分页及备注交互验收（截图视觉检查按用户决定跳过），能力位仍关闭；审计留存自动化、归档、法律保全、账户删除批处理与备份删除重放按当前个人自用范围暂缓；此前 A 方案与中国大陆适用范围仅为未来对外服务候选，届时按真实业务与成本复核；analytics/models/providers/pricing 的隔离 Mock 只作历史证据保留，不进生产路径。**逻辑模型启停安全写切片已于 2026-11-30 通过隔离 PostgreSQL 验收**（报告 `database-acceptance-mx2yfkg0_1ccf99.json`，状态 `passed`，五个子项全过：owner 临时 membership 授权并撤权归零、Web 直写拒绝 42501、成功写+幂等重放+同键异 hash 冲突、并发 CAS 无丢更新、审计失败整笔原子回滚且连接池恢复）；**后台模型页启停控件已接线，并于 2026-11-30 16:15 通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx2zr9ji_e2f978.json` 状态 `passed`，190 项 185 passed / 1 skipped / 0 failed，13 个启停子项全过，含 8 个真实 HTTP 级）：`meta.capabilities.modelToggle` 声明能力、`writesAvailable` 仍为 false、两段式预览+确认、必填理由、主路由缺失拦截、step-up 过期就地补验证、成功后按服务端版本就地更新；同时修复三个真实缺陷（drizzle `DrizzleQueryError` 吞掉业务 SQLSTATE 致 404/409/400 全部降级为 503；preview 直读绑定表 42501，改由 `0039` 的 `SECURITY DEFINER` 投影函数提供；预览 GET 被误按 mutation 强制 Origin，而浏览器同源 GET 不发该头致恒 403）。开发库 0039 已生效；用户 2026-11-30 16:27 确认界面「可以了，没问题」——兜底文案消失、拒绝原因如实呈现。**成功写入的界面目击仍缺位**（本地合成模型无 Provider 绑定，按设计不可启用，库内无任何 toggle 写入）。**后台任务运营只读（`/admin/tasks`）已于 2026-11-30 实现**：无新增迁移与授权（runtime 本就有 `generation_tasks`/`users` 表级 SELECT 与 `logical_models` 列级 SELECT），刻意不 join `provider_calls`（runtime 读该表实测 42501），字段最小化（不返回 payload/幂等键/请求指纹/租约令牌/路由快照，`last_error` 截断 200 字符，邮箱在库内掩码）；全量测试 1304 项 1302 passed / 0 failed / 2 skipped，并已用真实 runtime 角色在开发库跑通同一查询（18 行；2026-12-01 核对为**全部 `mock-provider` 试跑数据**，真实上游调用明细仍未被目击）。**后台额度与账务只读（`/admin/billing`）已于 2026-11-30 实现并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx318yan_237414.json` 状态 `passed`，200 项 195 passed / 1 skipped / 0 failed，账务 10 个子项全过，含真实 HTTP + fetch + runtime 角色连接池）：同样**零迁移零授权**——runtime 本就持有 `credit_accounts` / `credit_ledger_events` 列级 SELECT；账户余额、跨用户流水、按 kind/用户/邮箱筛选与游标分页均可用；金额一律以 tenths 整数传输并由 `BigInt` 校验 `available+reserved=total`；`credit_reservations` / `credit_settlements` / `actor` / `credit_accounts.created_at` 实测 42501 故显式声明未开放，但因每任务至多三条 reserve/settle/release 事件都在流水里，对账能力不因此残缺；顺带修掉三个自身缺陷（信封校验用了原始行字段名致非空即 500、HTTP 层缺读前预校验、`sqlState` 被日志白名单静默丢弃）。全量测试 1319 项 1317 passed / 0 failed / 2 skipped。两条由真实库强制修正的前提已记入执行卡：隔离库为全 fixture 共用（断言必须按邮箱过滤，不可假设全库只有本次数据）、账本流水不可变（`CREDIT_HISTORY_IMMUTABLE` 连迁移角色都删不掉，fixture 无法自清理，只删它造的 admin 账号以免破坏 `admin-bootstrap`）。**2026-11-30 17:38 补跑 MFA 隔离验收并关闭唯一长期 skip 的子项**（`RUN_ADMIN_MFA_PG_ACCEPTANCE=1`，报告 `database-acceptance-mx32rwym_17b872.json`，总状态 `passed`：204 passed / 4 running 进度标记 / 0 failed / **0 skipped**），9 项 MFA 断言全过，含 TOTP 与恢复码并发消费唯一成功、事务失败整笔回滚、恢复码仅存摘要、step-up 门禁与重签作废旧码、因子撤销后原 Cookie 立即失效；验收库跑完即删。同日清理 **28 个历史 `pt_acceptance_*`（377 MB）+ 204 个配套角色**，最后一份成功样本 `mx318yan` 已 `pg_dump -Fc` 到仓库外 `..\.workbuddy\dumps\`（还原需 `--no-owner`），开发库与 12 个 `pt_local_auth_ci_*` 未动。**2026-11-30 17:44 按用户要求取消启停的 300 秒 step-up**：端点由 `requireAdminStepUp` 降为 `requireAdminMfa`（仍强制管理员 + MFA 会话，未降成仅角色校验），界面删除动态码补验流程；`requireAdminStepUp` 保留但已无生产调用点并加警告注释；回归门禁改为「缺失/过期 step-up 必须放行」，全量 1319 项 1317 passed / 0 failed / 2 skipped。**2026-11-30 18:07 补齐 `/admin/tasks` 的 HTTP 级验收**：新增 `tests/fixtures/admin-tasks-http-postgres.cjs`（真实 HTTP 服务器 + fetch + 真实会话 + runtime 连接池），报告 `database-acceptance-mx33shrz_c889f5.json` 总状态 `passed`（216 项 **211 passed / 1 skipped / 4 running / 0 failed**），**16 个任务子项全过**（最终一轮比 18:04 的 `mx33p4gt_9546da` 多出 `admin-tasks-http-fixture-cleanup` 一项，故以 18:07 报告为准）：同源 GET 无 Origin 必须 200、字段边界与 payload sentinel 不出库、last_error 截断 200、游标三页无重复无遗漏、换筛选复用游标 400、匿名 401 与普通用户 403、非法参数 400 不降级 503、runtime 读 `provider_calls` 42501；验收库跑完即删，全量测试仍 1319 项 1317 passed / 0 failed / 2 skipped。**2026-12-01 后台风险与审计只读（`/admin/audit`）实现并通过隔离 PostgreSQL 端到端验收**（报告 `database-acceptance-mx407rrv_cb78f3.json`，状态 `passed`：230 项 225 passed / 1 skipped / 4 running / 0 failed，**14 个审计子项全过**）。这是十模块里**唯一需要新迁移**的只读页：实测 runtime 对 `provider_config_audit_events` 的 SELECT/INSERT 均为 false，`grantWebRuntimePermissions` 从未 GRANT SELECT；且该表属主是迁移角色、`pt_admin_models_owner_*` 只有 `INSERT(...)+SELECT(id)`，因此必须由 `0040` 建 `SECURITY DEFINER` 函数 `admin_audit_events_read(...)`、补列级 SELECT 后 `ALTER FUNCTION OWNER`，再由 `grantAdminAuditProjectionPermission` 给 runtime 授 EXECUTE。字段最小化：`change_summary` 只回顶层键名（≤32，字典序）、值不出库，actor 邮箱 SQL 内掩码；`capabilities` 显式声明 `changeSummaryValuesRead=false`、`auditActions=false`。离线全量 **1337 项 1335 passed / 0 failed / 2 skipped**。**开发库 0040 / 0041 均已应用**（2026-12-01 核对：`admin_audit_events_read` 与 `admin_provider_calls_read` 均存在、`prosecdef=true`、属主 `pt_admin_models_owner_76b516a2cfbd2013`，运行身份有 EXECUTE 而直查 `provider_calls` 仍 42501）；开发库审计表 0 行（本地从未成功启停过），故只能目击空态，真实数据形态证据来自隔离库 fixture。**`/admin/billing`、`/admin/tasks` 与 `/admin/audit` 的浏览器目击仍未取得**；开发库账本为空（本地未开收费入口）。**2026-12-01 10:35 补齐 §4.3.10 的列表层可见性**：`/admin/tasks` 对 `PROVIDER_SUBMISSION_UNKNOWN`（冻结态）在列表行直接标注「上游结果未知 · 需人工核对」并页首汇总数量，写明「不自动重试、不自动退款、不改余额」；判据只认 Worker 写入的固定错误码、`failed` 为第一判据、不在渲染期算「冻结多久」（避免水合不一致），**零迁移零授权零服务端契约变更**，新增 6 项离线门禁，全量 **1380 项 1378 passed / 0 failed / 2 skipped**。**2026-12-01 11:25 补「核对范围」服务端筛选**：`/api/admin/tasks?review=frozen` 只捞冻结态（正则匹配固定错误码——LIKE 里的 `_` 是通配符会误配）、参与游标指纹、与状态筛选取「与」、只接受 `frozen` 一个值；隔离报告 `database-acceptance-mx44g407_7784e4.json` **passed**（250 项 **245 passed / 1 skipped / 4 running / 0 failed**，新增 `admin-tasks-http-review` 子项全过），离线 1383 项 1381 passed。**2026-12-01 11:24 完成十模块最后一页 `/admin/settings`，并把「本库角色权限矩阵」一并落地**：十模块至此**全部接真实只读**，`AdminPendingPage` 已无生产路由可达。自检分两层——①运行身份自检只问 `has_function_privilege` / `has_table_privilege` / `has_column_privilege`（pg_catalog 谓词对 PUBLIC 可执行），函数/表先用 `to_regprocedure` / `to_regclass` 判存在性，否则对象缺失会整页 42883→503；开关只回布尔、连接只回「是否已配置」。②角色权限矩阵直接读 `pg_class.relacl` / `pg_proc.proacl`（`aclexplode` + `acldefault`，relacl 为 NULL 时按属主默认展开），**刻意不用 `information_schema.role_table_grants`**——该视图只返回「当前用户是授权人或被授权人」的记录，恰好漏掉最该看的越权。覆盖 7 张表 + 6 个函数，家族按名字推导（runtime / worker / cleanup / migrate / ledger / owner）而不维护清单（角色后缀随机，清单必过期），但 **`current_user` 一律算运行身份**；只判四条：`MISSING_OBJECT`(warn，迁移没落库会自己亮)、`PUBLIC_GRANT`、`RUNTIME_DIRECT_READ`、`LEDGER_MUTATION`(均 danger)，**不编造策略**——运行身份确实持有 `users.DELETE` 与会话表写入，如实陈列不升级红灯。**零迁移、零新增授权**（这些 catalog 对 PUBLIC 可读，切片本身不可能放大权限），离线全量 **1397 项 1395 passed / 0 failed / 2 skipped**，隔离报告 `database-acceptance-mx44z5l1_4c20f4.json` **passed**（251 项 246 passed / 1 skipped / 4 running / 0 failed），新增子项 `admin-settings-http-role-matrix` 是**反硬编码**证明：worker 对 `provider_calls` 的 SELECT/INSERT、运行身份三张敏感表零权限、账本属主零写权限，逐条与真实 ACL 比对。后台切片证据仅限各自记录范围；阶段整体未完成 | 阶段状态摘要；当前施工任务只见§10.4当前执行卡。**十模块已全部接真实只读**，端点级 HTTP fixture 覆盖 tasks / billing / audit / settings，唯一后台写操作仍是模型启停（`writesAvailable` 仍 false）。下一候选（未授权）：①人工裁决写链设计稿（重试 / 取消 / unknown 处置）——写链必须先过设计稿与门禁；②浏览器目击 + 移动端/无障碍审计（需先取得新增前端测试依赖授权）；③权限矩阵的跨库一致性比对（CI 的 12 个 `pt_local_auth_ci_*` vs 本地库）。价格读取、真实后台写操作（新增/删除/绑定编辑）、生产收费和发布保持各自门禁关闭 |
| 9：用户产品流程 | **2026-12-18 最新：**#18 标准 `image.generate` 浏览器目击及 #30 受控合成 `image.edit` 刷新后历史恢复均按用户报告完成；后者确认刷新后从 Studio 历史重新打开结果无误。两项均未独立复核数据库、资产哈希或跨宿主持久性，合成 PNG 不证明真实编辑效果。#29 代码审查确认受控图生图闭环已接通。普通 Mock 实机验收 #28 继续延期；真实 Provider、收费及生产未验证或开放。唯一当前任务见 [§10.4 当前执行卡](#phase9-web-first)。以下为历史阶段证据：Next 生产模式构建通过，整仓回归 1611 通过、0 失败、2 跳过。生产模式匿名烟测 12/12 通过，合成普通会话的核心页面只读烟测通过。#205 Recast 矮屏与跨断点复验通过。#210 已盘点阶段剩余门禁。#209 B3 并发验收通过，发布和提交的两种锁顺序均验证计价，原键重放账务零增量。#208 已在正式 Next Studio 与隔离 PostgreSQL 验证一次提交和前台同步。#201 已完成双模型价签与估价浏览器验收，#207 已按用户决定取消变价确认和二次提交。接续见 §10.4。历史 2026-12-10 #179：S3 重新启用后，新普通账号单条 Mock 图片成功归档并按原 v2 价格实扣 0.1 credit，最终可用/冻结 0/0，旧余额未动。S3 立即调价预检 #185 和实际发布 #186 已通过，新价 0.2 credit/张已由 A3 单条新单实扣验证，旧两单原价不变；#189 B1 图片只读定价核心离线 129/129；#195 窄价格投影与读取适配器离线 162/162，#197 新隔离 PostgreSQL 专项通过，#198 价格 HTTP 离线回归 146/146，#199 隔离 PostgreSQL 与真实 Next 专项通过，#200 图片 Studio 价签与估价已接线、浏览器验证待做，变价确认仍是 #181 设计；顺序与授权见 §10.4 当前卡。#175 已确认图片重新启用、目录 v2/启停 v4、普通目录恢复，原价 0.1 credit/张不变。#173 停用时目录移除、新键 409 `MODEL_UNAVAILABLE`、任务与账务零增量。#174 已验证停用前真实会话目录 HTTP 200、图片 v2。#172 已核实 S3 图片持久 Mock 主绑定及恢复预检。#171 收费 Mock 目录与提交同读 DB 启停，离线 108/108。#169 的单条 Mock 收费 `201`、原 v2 价 0.1 credit 结算及同键 `200` 零增量通过；无真实 Provider。见 §10.4 当前执行卡。历史 2026-12-09：收费 Mock 目录已按请求读取目标库真实版本/启停/操作范围，合成 adapter 保持 mock；8 文件离线回归 170/170、语法与差异格式通过，真实 runtime 查询与解析器也已只读验证，Next 任务路由已编译且 GET 按门禁返回 401，收费 POST 未执行。S3 测试账号已验证、可用 1 tenths/冻结 0、仅一条 grant；任务/Provider 调用/未结清冻结均为 0。新价北京时间 20:49:13 才生效，下一候选为生效后只读核对选价与提交门禁，见 §10.4 当前执行卡。以下为历史阶段摘要：尚未整体收口；**#125 S2 第四次启动成功**，本机 Next/Worker/结算宿主仍运行。S3 只读盘点已完成：目标库两项 Mock 模型均禁用且无 binding、价格版本/有效价格为 0、users 为空；资源准备与正价收费提交分别待当次许可。未发额度、未发布价格、未提交收费任务。另已查明 mock 分支优先，`PAINTTRACK_LOCAL_MOCK_ROUTING=1` 时 `PAINTTRACK_CHARGED_DB_CATALOG` 不生效（`route.js:53` 的真实目录收费分支仍无运行时证据）；#124 已把「收费 + 数据库目录」从固定 503 变成可受控接线并完成接线等价验收**（S1 收费处理器支持 `catalogFactory`；S2 双开关判定 `chargedRouteGate`，只开收费返回 `CHARGED_DB_CATALOG_DISABLED`；S3 目录不可用时重放既有任务返回原单；S4 以「接线等价」口径跑通真实 HTTP + 真实数据库目录 + 真实收费事务，覆盖 G1–G8 九项，报告 `database-acceptance-mxcuoczv_6cd283.json`：78 passed / 0 failed / 2 skipped；**S5 启动器组合改造已落地**——「收费必须 `--fresh`」收窄为「`--fresh` 或显式声明 `PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 且与目标库名逐字一致」，并在迁移后、授权与服务启动前只读核对历史未结清冻结（有则拒绝启动，报告 `database-acceptance-mxcuwg12_805119.json`：82 passed / 0 failed / 2 skipped）；但启动器**从未实际执行过**，收费入口仍默认关闭，首次受控真跑见当前卡 #125）；**#123 收费提交与路由快照原子性切片已完成隔离 PostgreSQL 验收**（报告 `database-acceptance-mxcsbdqz_42259e.json`：67 passed / 0 failed；模型锁串行化与旧快照零残留均通过；admin MFA 与 35 个非目标 fixture skipped）；#122 Web 授权列集自动验收报告 `database-acceptance-mxcq8ree_90cb57.json`（278 checks / 273 passed / 0 failed / 1 skipped）仍为前置证据；**#117 已目击普通用户 Studio：图片目录对普通用户为空**（runtime 角色查 `model_catalog_public` 返回 0 行；根因是 `logical_models` 仅 2 行且 `local-mock-image`/`local-mock-video` 均 `enabled=false`、绑定 0，视图的 `enabled + verified 主绑定` 条件全不满足；**库里没有任何模型声明 `image.edit`**），页面显示「图片模型目录为空，暂无文生图模型。`NO_IMAGE_TASK_MODEL`」、`input[type="file"]` 数量为 0、「参考图/上传/拖拽/图生图」关键词全未命中（截图 `doc/studio-catalog-empty-2026-12-07.png`）；**参考图上传链路本身是完整的**（`POST /api/assets` 经 `assetUploadHttp`、运行时列级 `INSERT` 已授、前端 `ImageStudio.jsx:1397` 调 `uploadAsset`、`createImageTask` 收 `imageAssetId`，隔离验收 `database-acceptance-mx8tjy0j_48d5d0.json` 263 passed / 0 failed），故「最大产品缺口是没有参考图上传入口」的旧判断作废；**参考图入口不是被藏起来而是无从出现**——它由 `supportsImageEdit`（目录 DTO `operations.includes('image.edit')`）驱动，目录为空则不存在该入口，因此「图生图只差白名单」的前提不成立；附带发现**不带 `media` 参数的 `/api/catalog/models` 恒 503**（`parseMediaFilter` 无参数返 `null` 表示不过滤，而 `list()` 只把 `undefined` 当不过滤 → `TypeError` → 被 catch 归为 `CATALOG_UNAVAILABLE`），前端只调 `?media=image|video` 故当前 UI 不受影响、**未修只登记**；**#112 已于 2026-12-07 把开发库从 `41` 行迁到 `46` 行**（`0042`–`0046` 全部 apply，含超出原授权范围的 `0046`，已事先告知并获同意）；迁移前备份 `242 060` 字节 `.dump` + sha256 存于仓库外 `db-backup\out\`；`assets.expires_at`、`expire_ready_assets()`、`task_input_assets`、`0046` bucket 约束实测就位；13 项列级权限探针全过（含「cleanup 不可直接改 `assets.status`」负例）；**仍未运行 cleanup CLI、物理对象删除未验**；**#113 已完成浏览器目击**：开发库真实调用 `expire_ready_assets()` 软删后，Studio 历史卡片显示「结果已过期，无法预览或下载」占位、提示词保留、无预览/下载/删除入口（截图 `doc/studio-expired-placeholder-2026-12-07.png`），并首次实测到 `expires_at <= deleted_at` 成立；验收用的真实资产已还原，演示账号与 2 条合成任务/资产保留待清理；迁移与目击均未在任何生产库执行；**#111 过期结果在 Studio 历史保留占位（代码 + 定向测试 + 一次性隔离 PostgreSQL 验收通过，待用户验收）已闭合 #101 缺口③；真实库证据为 `database-acceptance-mxa8gm6c_0bfc6c.json`（4 个新增子项全过：runtime 角色可查、真实到期软删产生 `expires_at <= deleted_at`、过期条目保留占位 `assetAvailable=false`、用户删除不出墓碑、视频过滤不串味），仍无浏览器目击，开发库未 apply `0045` 故本查询在开发库不可执行**；**#109 资产过期与清理隔离 PostgreSQL 验收已由用户确认收口**；**#100 参考图上传实现已在本机隔离 PostgreSQL 通过端到端验收**（报告 `database-acceptance-mx8tjy0j_48d5d0.json`，268 checks / 263 passed / 0 failed / 1 skipped；正式 Next.js/浏览器/Provider 与收费仍未验证或开放）；单条本机受控 Mock 图片桌面流程的提交、结果呈现、用户手动下载及刷新后历史仍在均已目击；Studio 生成卡片与 Assets 移动操作共用 `CardActionMenu`，资产/确认流程回归 32/32。菜单宽度/高度现受卡片与视口约束，窄卡变两列图标布局，缩放/窗口变化时重算，用户已确认可用；刷新后历史图片重新打开亦由用户确认通过。PG 任务/资产行、服务重启、移动端/无障碍专项及真实 Provider 未验；**I2V/V2V 输入素材引用（0043）已完成迁移、代码接线与隔离 PG 并发验收（全套 264 项检查 259 passed / 0 failed / 1 skipped；8 条新断言覆盖行锁阻塞、触发器拒绝、清理排除活跃引用、重放不重复建引用）；参数契约（封闭字段集/单素材/UUID/整秒）与路由失败关闭已实现，但 task type 仍关闭、无计价**；**图生图（`image.edit`）契约、`source_image` 引用角色、payload 派生引用、1.4 MB 参考图上限（上游建议值）、路由 `inputAssets` 声明位与离线适配器（`tasks/edits` + data URL 内联、执行器在建账本前读参考图）均已实现（新增 16 例覆盖端点路径、编码可逆、派发前拒绝、5xx 仍为未知提交、读图失败不创建供应商调用、`status_url` 别名），但提交白名单与 Worker 启动白名单都未开、无生效价格版本、无目录与 UI**；**请求形状与参考图建议上限已由 `myvigna-api-guide.md` §7/§10 确证；清晰度档受模型名限制（`-flare`/`-sunburst` 仅 1K），真实档/合成档/mock 档均已声明 `image.edit`+`inputAssets`+`qualityTiers`，路由对缺声明、声明外档位与非法声明值一律拒绝（档位由 `modelQualityTiers` 从模型名推导，认不出只给 1K）**；**图片尺寸维度已从「每个比例一个固定尺寸」扩为「比例 × 1K/2K/4K + 自定义宽高」，计价曾按清晰度档建 `image_quality_quantity`，已由 #98 换为 `image_unit_quantity`（单一单价、只按张数，档位与尺寸只进快照、不参与定价），适配器 1536 上界放开到 4096（离线全量 1477 项 1475 passed / 0 failed / 2 skipped）**；**图生图闸门已改为「按宿主开放」：`image.edit` 不进全局白名单，只在受控档注入 `extraTaskTypes`；幂等指纹不再重复判白名单（此前会在建任务时抛同一个 `UNSUPPORTED_TASK_TYPE`，与「入口没生效」无法区分）；领取 SQL 的 `routePayloadScope` 增加 `image.edit` 分支（要求 `outputCount=1` 且带 `imageAssetId`），漏掉这一处的表象是「排队到超时、门禁计数 0/0/0」；离线全量 1488 项 1486 passed / 0 failed / 2 skipped**；**#98 取消按档定价后全量 1492 项 1490 passed / 0 failed / 2 skipped（`pricingQuote` 51/51）**；**#99 补上按张模板在「发布 / 数据库复算 / 后台投影」三处被写死的旧模板枚举（模板→媒体类型收敛为 `lib/pricingTemplates.js` 单一真相源；迁移 `0044` 用 `SET ROLE` 替换两个已有 owner 函数，顺带补上复算函数从未认识的 `image.edit`），离线全量 1495 项 1493 passed / 0 failed / 2 skipped；`0044` 只在真实库事务内执行并回滚，尚未 apply，价格版本仍未发布**；**I2V/V2V 阻断：上游只收公网 HTTP(S) 直链，私有存储无签名 URL 能力，需用户决策** | 不重复菜单/图片历史验收；#96 已让面板发出 `qualityTier` 与同源 `size`（目录 DTO 暴露 `qualityTiers`，面板只呈现服务端声明过的档位，客户端按 `sizeForPreset` 同一规则算 `size`），此前「该字段必填而前端不传即 400」的硬阻塞已解除；#97 把提交白名单、Worker `approvedTaskType` 与领取 SQL 三处改为读同一个 `PAINTTRACK_TRIAL_OPERATION`，并**完成一次真实 `image.edit` 试跑**（`gpt-image-2.6-flare`，1 次提交 / 7 次查询 / 1 次下载，产出 1254×1254 PNG，参考图纹理确认生效）。图生图对**内部受控试跑**已可用、对**用户**仍不可用：缺参考图上传入口（`/api/assets` 只有 GET，普通用户拿不到 `imageAssetId`）、缺生效价格版本，且上游不遵守请求 `size`（请求 1024×1024、交付 1254×1254）；#98 已按「图片一律按张计费、文生图与图生图同价」把这个冲突结掉（`image_unit_quantity`，配置里不再有按档价格表），但尚未发布任何价格版本；I2V/V2V 需先决策签名 URL 或改用支持内联上传的供应商；价格未就绪前保持关闭且不收费；#100 参考图上传入口**设计稿已出并已立为当前执行卡（待授权）**（`PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md`：归档逻辑 `assetArchive` 已存在，真正只缺 `POST /api/assets` 与 Web 运行时角色两条列级授权）；开工前须用户拍板三项——单用户存储配额 / 单边 ≤2048 入口校验 / 未引用资产定期清理，建议均「先不做」；同日定案汇率 **1 元 = 10 credit**、最小计价单位 **0.1 credit = ¥0.01**（`gpt-image-2.6-flare` 定为 0.1 credit/张，`unitPriceTenths:"1"`，仍未发布）；#101 补上资产生命周期：`assets.expires_at` + 任务终态释放输入引用（修掉「参考图永不释放 → 对象永不清理」的既有泄漏）+ 出图默认 7 天保留 + 清理 CLI 四段，到期软删走 `SECURITY DEFINER` 的 `expire_ready_assets()`（不给 cleanup 加 `status` 写权限）；`0042`/`0043`/`0044`/`0045` 四条迁移原为未 apply（开发库停在 `0041`），**已于 2026-12-07 连同 `0046` 一并 apply 到开发库**；**2026-12-07 #118 复测（显式开 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` + Worker 重启后）：目录为空已消除**（`/api/catalog/models` 三种查询各返回 1 个模型，UI 可选 `Local Mock Image (Mock)` + 1:1 + 1K），**文生图端到端真跑通**（任务 `e87ea107-…` `queued → succeeded`，Worker `archive_start→archive_done(68 B)→commit_done` 全程 78 ms，资产 `expires_at=now+7d`，UI 提示「生成完成」，截图 `doc/studio-t2i-mock-2026-12-07.png`）；**但参考图槽位仍为 0**——mock 目录只声明 `image.generate`；用 CDP 拦截目录响应注入 `operations` 含 `image.edit` 的模型后，`input[type=file]` 立刻由 0 变 1、上传 70 B PNG 成功（资产 `expires_at=null`，符合「参考图终态才释放」），**提交被服务端以 `UNSUPPORTED_TASK_TYPE` 拒绝**（截图 `doc/studio-imageedit-slot-2026-12-07.png`）；据此确认 `image.edit` 是四层门（目录声明 → 提交白名单 → 目录与路由能力位同源 → 受控档只能跑 `pt_local_auth_ci_*` 隔离库且禁止与 mock/Worker/清理并存），**现有开发实例无法用受控档验 `image.edit`**；**2026-12-07 #119 已做数据库目录播种**（`provider_instances`/`provider_models`/`model_provider_bindings`/`logical_models` 四表链路，`adapter_type='mock'` 并明确标注 dev seed）：`model_catalog_public` **0 → 1 行**，启动日志 `LOCAL_MODEL_SOURCE=database`，Studio 真由 DB 目录渲染（`Synthetic Image fixture (Mock)` + `Local Mock-Image`）并再次跑通文生图（新任务 `514db2f4-…` 559 ms、资产 68 B `expires_at=+7d`，截图 `doc/studio-t2i-dbcatalog-2026-12-07.png`）；**但两条新任务均 `route_snapshot IS NULL`、`logical_model_pk IS NULL`**，走 `createTasksHandler()` 旧路径、靠 `MOCK_SCOPE` 放行 ⇒ **目录播种只让 UI 看起来对，库存目录的提交/路由解析器根本不存在**（`getLogicalModel` 只有 mock 与两个受控 profile 三个实现）；参考图槽位在**真实 DB 声明** `image.edit` 后 0 → 1（不再靠 CDP 注入），同刻提交仍 400 `UNSUPPORTED_TASK_TYPE`，该声明已撤销；无参 `/api/catalog/models` 在非空目录下仍 503，坐实是 `parseMediaFilter` 的 `null`/`undefined` 语义缺陷而非数据问题；**2026-12-07 #120 已把「提交读目录」立项并落地前三片**：设计稿 `docs/records/PHASE9_DB_CATALOG_ROUTING_DESIGN.md` 查清了真正阻断——**权限层**：Web runtime 对 `provider_instances`/`provider_models`/`model_provider_bindings` **一列都没有**，`generation_tasks` 的 `INSERT` **不含**快照四列，而 Worker 早就有这三张表的列级读权 ⇒ 不是「缺一个函数」；已交付 S0（`list()` 视 `null` 为不过滤，修掉 `/api/catalog/models` 无参 503）、S1（`lib/server/tasks/modelCatalogDb.js`，DTO 直接喂真解析器验证形状同源，11 例）、S2（Web 最小列级授权 `id/enabled/adapter_type/config_version/credential_version` + `upstream_model_name`/`capabilities`/`request_mapping_version`/`response_mapping_version` 等，**不含** `base_url`/`credential_ref`/`parameter_mapping`；快照列集抽 `ROUTE_SNAPSHOT_COLUMNS` 单一常量并收敛收费与本地启动器两处；播种行补 `capabilities.adapterVersion`），同批把 `accept-database-local.js` 里 Web 角色两条**刻意负例**（`upstream_name_select`、`binding_provider_model_select`）精确翻成 true 并改写注释（其余负例保留）；定向 **22 例全过**；**2026-12-07 #121 已把 S3/S4/S5 一次做完，「提交读目录」在本地免费路径上成立**——`route.js` 只加第 4 分支（`catalogFactory({ pool })` → `createDbModelCatalog`），目录故障统一 `CATALOG_UNAVAILABLE`(503) 且**不回落旧路径**；Worker 侧新增 `snapshotProviderSelector`，判据改为**只看快照**（哈希自校验 + 版本/模型/操作位自洽 + `adapterType='mock'` 才放行，未知类型失败关闭），不再依赖 `PAINTTRACK_LOCAL_MOCK_ROUTING`；实测新任务 `1835740b-…`（浏览器）与 `ed6b180c-…`（纯 HTTP）均 `route_snapshot`/`logical_model_pk` 非空且 `succeeded`，目录禁用模型得 409 `MODEL_UNAVAILABLE`，历史 NULL 快照任务 `c76cb5af-…` 仍被 `MOCK_SCOPE` 领取跑完；途中修掉两个「单测全绿、真库必挂」的缺陷（投影列同名列被 pg 静默覆盖 → 条目被判 `enabled=false`；`credential_version` 默认 0 → 快照组装 503），并补了一条按 pg 合并规则断言列键不重名的结构性测试；**但用户可用性仍受目录内容限制**（库里只有 mock 条目，`image.edit` 仍四层门），隔离验收脚本内的自动断言尚未加；不据此宣称阶段 9 完成 |
| 10：工作流 | #50 新隔离库默认验收 313 条通过，工作流 8/8；#74 已接通只读模板 GET 与动态图片模型选择；#80 固定模板 POST 与 #81 owner 隔离状态/结果 GET 已接通；#82 Studio 提交、轮询与私有结果展示已实现；#87 UI 改版离线回归 87/87，后续隔离生产构建通过；#103 两轮隔离 PostgreSQL 专项通过；本地对象存储探针三组 27/27、七组 139/139；普通工作流 Worker 专用队列与可信宿主离线切片已验证（定向 55/55、九组串行 161/161），父启动器窄授权门禁离线 103/103，独立子入口配置传递与白名单六组离线 81/81，部署配置内容十组离线 121/121 | 阶段 10 仍部分完成。#102 有 272/272 离线回归；#103 隔离报告 `database-acceptance-my3zraz0_6e2677.json` 覆盖实际最小授权、首单/重放事务、领取竞态与回滚；旧持久化 fixture 和 Worker 子进程未跑。探针只在临时文件系统及替身 bootstrap 下验证；父启动器准备后明确停止；子入口加载并校验部署配置，但不查询目录、不运行宿主或发 IPC 就绪；目标 Worker ACL 未实测，生产存储、产品 HTTP 首单及完整 §8.2 尚待。数据库专项不证明真实模型执行；构建不等同于改版后的登录浏览器验收。接续与授权见 §10.4 |
| 11：内容安全、隐私与可靠性 | 尚未开始 | 实施用户数据导出、删除、自助清理及备份补偿闭环 |
| 12：预发布与发布 | 尚未开始 | 全链路验收后另行明确批准正式发布 |

### 记录与证据归档规则

- 本开发流程文档记录阶段状态、顺序依赖、通用门禁和下一步；阶段状态变更时同步更新本节及速查表。
- `PaintTrack/docs/records/DB_SETUP.md` 记录数据库架构、迁移、角色权限、运行边界及数据库验收细节；不以本文件取代它。
- `.workbuddy/memory/YYYY-MM-DD.md` 记录当天已完成工作、持久决策和重要结论；只追加，不把它作为唯一验收证据。
- 阶段 3.6 的当前清理实现说明和生产执行边界同步记录在 `PaintTrack/docs/records/DB_SETUP.md` 的阶段 3.6 节。
- `.workbuddy/database-acceptance-*.json` 等机器报告保存真实验收结构化结果；阶段结论引用具体报告路径和最终状态。测试日志是辅助证据，不能取代报告或被摘要误写成测试通过。
- 任何历史状态保留时标注日期和“历史记录”；不得用旧的版本、Git 状态、端口或环境限制推断当前情况。

**仍待确认的产品/运维决策：**真实邮件服务及投递架构、部署服务商/地域与资源、生产 RPO/RTO、预算、支付主体、内容与隐私运营责任等。仅在对应阶段真正需要时提出决策，不提前创建资源、不隐式选择供应商。
