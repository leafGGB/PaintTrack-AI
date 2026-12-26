# 阶段 5.3：Worker 领取、租约、执行、心跳、重试与崩溃恢复

> 2026-11-25 更新：用户本机已成功轮换目标隔离库专属 Worker 密码并验证新身份连接；Worker 未启动、Provider 请求 0。恢复器参数门禁修复及当前阻断详见开发流程 §10.4 最新执行卡。离线定向 26/26、全仓 lint 0 errors/13 warnings、语法检查通过；尚未连接 PG 或发起任何 Provider 请求。
>
> 2026-11-26 补记：新增 `scripts/resume-trial.js` 单命令编排器、`trial:resume` npm 命令及 `tests/resumeTrialOrchestrator.test.js`。语法检查通过，定向测试 5/5 通过，`git diff --check` 通过。测试曾发现并促成修复 Worker 成功退出码误判。ESLint 显式读取仓库配置后因缺少 `next/babel` 依赖失败，故 lint 未验收。未连接 PG、未启动 Worker、未发送 Provider 请求；范围与剩余验证边界以开发流程 §10.4 最新执行卡为准。

> 状态：已完成（2026-11-09），等待用户验收。真实 Provider 仍未接入，本步骤只使用 mock Provider。

## 1. 范围

本步骤把「领取到任务」推进到「供应商调用 + 任务终态」，并补齐崩溃恢复语义：

- 新增执行器 `lib/server/worker/taskExecutor.js`：提交、受理、轮询、终态落库；
- 新增 `lib/server/providers/providerRegistry.js`：Worker 进程的 Provider 选择，未配置即 fail-closed；
- `taskQueue` 增加结果描述符写入与 `terminal` 失败语义；
- `provider_calls` 账本增加「受理但保留租约」「轮询心跳」「退避释放」三个转换；
- 迁移 `0014_generation_task_result.sql`：`generation_tasks.result` 与两条约束。

本步骤**不**做：任务查询/详情/取消接口（5.4）、真实自定义 Provider 接入、结果文件下载与对象存储归档、额度扣减、限流与并发上限。整体后续顺序见 `../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md` 第 10 节。

## 2. 组件与职责

| 组件 | 职责 | 不负责 |
| --- | --- | --- |
| `worker/index.js` | 领取节奏、任务租约心跳、停机、把处理器结果转成 `completeTask`/`failTask` | 供应商协议 |
| `taskExecutor.js` | 单次领取的执行语义：提交、轮询、错误分类、终态事务 | 调度、进程管理、计费 |
| `taskQueue.js` | 任务状态与租约的条件写入（fencing） | 供应商状态 |
| `providerCallLedger.js` | 调用记录状态机与调用租约 | 任务状态 |
| `providerRegistry.js` | 同步仅选择非生产 mock；真实 Provider 通过可信绑定与显式 resolver 构造 | 从环境变量读取 Provider 凭据（已退役） |

## 3. 执行流程

```text
Worker 领取任务（attempts+1，任务租约）
  ↓
按 taskId 找可恢复的调用记录
  ├─ 找到（submitting / unknown / accepted）→ 接管调用租约，继续该轮次
  ├─ 没找到但仍存在未终结调用（租约在别人手上）→ 退避重试，不新建提交
  └─ 都没有 → beginProviderCall(attempt_no = attempts)
  ↓
submit（幂等键 = pt_<taskId>_<attempt_no>）
  ├─ completed → 补登 provider_job_id → 调用 succeeded + 任务 succeeded(result)（同一事务）
  ├─ accepted  → 保持调用租约 → 轮询
  └─ unknown   → 调用停在 unknown，退避后用同一把键重提
  ↓
轮询：每次先续调用租约，再 query
  ├─ succeeded → 同一事务结算调用与任务
  ├─ failed / expired / cancelled → 调用终态，任务失败
  └─ 超过轮询上限 → 调用保留 accepted 但释放租约并退避，任务回队列
```

## 4. 状态映射

| 任务状态 | 允许的调用记录状态 | 说明 |
| --- | --- | --- |
| `queued` | 无记录 / `unknown`（待重提）/ `accepted`（待轮询）/ `failed`（上一轮次） | 领取后一定进入 `running` |
| `running` | `submitting`、`unknown`、`accepted` | 持有任务租约的一方是唯一写入者 |
| `succeeded` | `succeeded` | 两者同一事务提交，不存在中间态 |
| `failed` | `failed`、`cancelled` | 终态失败不回队列 |
| `cancelled` | `cancelled` | 取消入口属 5.4，本步骤不写入 |

任务侧 `attempts` 表示**领取次数**（含恢复重领），调用侧 `attempt_no` 表示**供应商提交轮次**。恢复会复用同一提交轮次，因此两者可能不相等；这一点是有意设计，避免同一次提交被重复发起。

## 5. 失败决策

| `mapProviderError` 结果 | 调用记录 | 任务 | 说明 |
| --- | --- | --- | --- |
| `retry` | `failed`（终态） | 回队列 + 退避 | 下一轮领取会开新提交轮次 |
| `fail` | `failed`（终态） | 立即 `failed`（`terminal`） | 不浪费剩余重试次数 |
| `unknown_submission` | `unknown`（保留幂等键） | 回队列 + 退避 | 恢复时用同一把键重提 |
| 查询可重试失败 | 保留 `accepted`，释放租约并退避 | 回队列 + 退避 | 不丢掉 `provider_job_id` |
| 查询不可重试失败 | `failed`（终态） | 立即 `failed` | — |
| 轮询超限 | 保留 `accepted`，释放租约并退避 | 回队列 + 退避 | 由下一轮领取继续轮询 |

`terminal` 是 `failTask` 的新选项：`true` 时无论剩余重试次数都直接进入 `failed`，并写 `completed_at`。

## 6. 崩溃恢复

| 崩溃点 | 残留状态 | 恢复行为 |
| --- | --- | --- |
| 领取后、提交前 | 任务 `running` + 租约过期；无调用记录 | 租约过期回收 → 再次领取 → 新建调用 |
| 提交途中 | 任务 `running`；调用 `submitting` | 调用租约过期后可接管，用同一把幂等键重提 |
| 提交结果不明 | 调用 `unknown` | 接管后用同一把键重提，供应商去重 |
| 受理后、轮询中 | 调用 `accepted` + `provider_job_id` | 接管后继续轮询，不重新提交 |
| 结算瞬间 | 无残留 | 调用成功与任务成功在同一事务，整体提交或整体回滚 |

**在途保护**：如果任务被重新领取，但该任务仍有未终结的调用且调用租约被上一个 Worker 持有，执行器不会新建提交，而是退避重试。代价是这次领取会消耗一次任务尝试；收益是绝不重复提交。

## 7. Provider 选择

直接 Worker CLI 的 `PAINTTRACK_WORKER_PROVIDER` 契约（2026-11-12 更新）：

| 值 | 行为 |
| --- | --- |
| 未设置 / 空 / `none` | `PROVIDER_NOT_CONFIGURED`，Worker 拒绝启动，任务留在队列 |
| `mock` | 使用内存 mock；`NODE_ENV=production` 时以 `PROVIDER_MODE_FORBIDDEN` 拒绝启动 |
| 所有非 mock | `WORKER_TRUSTED_BOOTSTRAP_REQUIRED`，在 Provider 解析和建池前拒绝 |

兼容同步导出 `resolveWorkerProvider()` 保留 mock、未配置和未知模式的拒绝契约；旧 `myvigna-image` 分支固定返回 `PROVIDER_ENV_CREDENTIAL_RETIRED`，不读取 Provider 名称、凭据、Base URL 或上游模型环境变量，不构造 Adapter。`providerConfig` 两个兼容入口也固定退役，配置旧环境变量无法恢复调用。真实 Provider 通过可信宿主调用 `bootstrapWorker`，显式提供 descriptor、approvedBindings 和 secretResolver；当前生产宿主与正式秘密后端仍未接线，不能直接照旧 env 指引启动。

Worker 拒绝启动是刻意的：先领取再因为"不会调用"把用户任务烧成失败，比不启动更糟。

## 8. 结果描述符

`generation_tasks.result` 只在 `succeeded` 时写入，内容是可审计摘要：

```json
{ "kind": "mock-asset", "mediaType": "image/png", "sizeBytes": null,
  "resultUrl": null, "archive": "not_configured", "provider": "mock-provider" }
```

- 不写入生成内容本身（mock 的 `content` 字段被丢弃，验收有专门断言）；
- `archive: "not_configured"` 明确表示**文件尚未归档**，真实对象存储接入前不得把它读成"结果已落盘"。**2026-11-13 起**：配置了对象存储时归档成功会写 `archive: "ready"`、`assetId` 与 `/api/assets/:id/content`（见第 11 节第 2 条与 `DB_SETUP.md` 阶段 5.5）；未配置存储时仍是 `not_configured`；
- 数据库约束：`(status = 'succeeded') = (result IS NOT NULL)`，且 `result` 必须是 JSON 对象。

## 9. 验证

| 项目 | 结果 |
| --- | --- |
| 执行器单元测试 | `tests/taskExecutor.test.js` 9/9 |
| Worker 契约测试 | `tests/worker.test.js` 新增 3 项（已终结不重复写、失败元数据、默认描述符） |
| Provider 选择测试 | `tests/providerRegistry.test.js` 5/5 |
| 全量 `npm test` | 267 项 / 265 通过 / 0 失败 / 2 跳过 |
| `npm run lint` | 0 error / 11 warning（与基线一致） |
| `drizzle-kit check` | `Everything's fine` |
| 真实 PostgreSQL 隔离验收 | `passed`，79 项检查 / 75 passed / 0 failed |

真实库验收覆盖 6 个执行器场景：同步成功、异步受理、未知提交恢复、可重试失败、终态失败、租约丢失回滚；并新增 `generation_tasks` 结果约束的正负例（成功可写描述符、成功缺结果被拒、CHECK 负例增至 15 项）。

## 10. 验收报告

- 最终报告：`.workbuddy/database-acceptance-mw8oy85s_2ec1e9.json`（`passed`，79 项 / 75 passed / 0 failed）。
- 过程报告保留为缺陷证据：
  - `.workbuddy/database-acceptance-mw8ovf2z_7451be.json`：同步完成未写 `provider_job_id`，触发「成功必须有任务号」约束 → 修正为在同一事务内先 accepted 再 succeeded；
  - `.workbuddy/database-acceptance-mw8oxgje_134684.json`：旧验收探针调用 `completeTask` 未传结果描述符，暴露 5.2 时代调用点未同步。


## 11. 已知限制

1. **真实 Provider 未接入**：只有 mock，`providerRegistry` 明确拒绝未知模式；用户确认的自定义 Provider Adapter 尚未实施，按主路线阶段 4 处理。
2. **结果归档**（原文为"未归档"，现状见下）：本步骤完成时 `archive` 恒为 `not_configured`，没有对象存储写入、下载授权或结果 URL 抓取。**2026-11-13 已由阶段 5.5 与 4.3.1 补齐**：配置对象存储后 Worker 走列级 `pending → ready` 归档并把 `resultUrl` 改写为 `/api/assets/:id/content`，`archive` 变为 `ready`；结果 URL 抓取与 SSRF 门禁见 `PHASE4_4.3.1_RESULT_FETCH_SSRF.md`，权限与授权读取见 `DB_SETUP.md` 阶段 5.5。仍未做：资产生命周期删除、生产对象存储、magic byte 校验。
3. **取消未实现**：供应商侧 `cancelled` 会被记为任务失败（`PROVIDER_CANCELLED`）；用户主动取消走 5.4 的协作取消。
4. **在途保护会消耗一次尝试**：极端情况下（任务租约丢失但调用租约仍在），等待调用租约过期会消耗一次领取尝试。
5. **无并发上限与限流**：单 Worker 串行处理，多 Worker 并发额度、用户级并发上限和供应商成本控制未实现。
6. **轮询在进程内**：没有独立的轮询调度器；进程重启后靠 `accepted` 记录的恢复领取继续。

## 12. 2026-11-23 追加：#170 试跑门禁（仅离线，未接真实上游）

本切片不改变上面 1–11 的日常 Worker 语义，只在显式传入 `trialPolicy` 时启用一条独立策略：

- `lib/server/providers/trialRunPolicy.js`：`createTrialRunPolicy({ permitId, approvedSubmissions, approvedQueries, approvedDownloads })`
  必须先拿到当次许可才能创建；每次 `submit/query/download` 先核销次数再派发；
  任一次失败、结果不明或配额耗尽都会把整轮锁死，剩余次数作废，后续调用在派发前被拒绝。
- 执行器集成：试用模式包装 Provider 与结果抓取器；所有失败统一转为 `terminal=true`、退避 0，任务不会回队列自动重试；
  历史上处于 `submitting/unknown/accepted` 的调用一律拒绝恢复（`TRIAL_HISTORICAL_CALL_FORBIDDEN`），避免因崩溃恢复再次提交。
- 结果不明：保留 `provider_calls.status='unknown'` 与幂等键，不调用 `markProviderCallTerminal(failed)`；任务侧仅以终态停止重试，
  当前 `generation_tasks.status` 没有 `unknown` 值，故任务显示 `failed`（`last_error=PROVIDER_SUBMISSION_UNKNOWN`），需人工对账。
- 查询/下载被门禁拦下时：保留 `accepted` 与 `provider_job_id`，只释放调用租约，不改写为失败。
- `createTrialTaskProcessor`：没有当次许可时直接拒绝构造，处理器不存在，自然不会发起请求。

验证（离线）：`tests/trialRunPolicy.test.js` 6 项 + `tests/taskExecutor.test.js` 新增 5 项，定向 34/34；
全量 1013 项 / 1011 通过 / 2 跳过 / 0 失败；lint 0 错误。未做隔离 PG、正式 Next 路由、浏览器或真实 Provider 验收。

## 13. 2026-11-23 追加：#170 本机凭据通道与 preflight（仍不发请求）

真实试跑的密钥不进仓库/聊天/日志，只经本机文件与 `secretResolver` 注入适配器：

- `lib/server/providers/trialCredentialSource.js`
  - 默认路径 `<home>/.painttrack/trial/myvigna-image.credential`（**仓库之外**）；
    可用 `PAINTTRACK_TRIAL_CREDENTIAL_FILE` 指定任意绝对路径。
  - **仓库目录树内的凭据一律拒绝** `TRIAL_CREDENTIAL_PATH_REJECTED`：不靠 `.gitignore`，
    因为忽略规则挡不住 `git add -f`、打包或备份。
  - 拒绝 `.env` 文件名、相对路径、非普通文件、>4096 字节、含空白或多行、明显占位符；POSIX 下拒绝组/其他可读。
  - `secretResolver(reference)` 仅在 `providerInstanceId/credentialRef/credentialVersion` 与预批准绑定一致时读一次；
    引用不符返回 `SECRET_ACCESS_DENIED` 且不触发文件读取。`describe()` 只回报路径、存在性与字节数。
- `lib/server/providers/trialPreflight.js` + `scripts/trial-image-preflight.js`（`npm run trial:preflight`）
  - 检查顺序：当次许可 → 凭据存在 → 用 `resolveWorkerProviderWithSecrets` 构造一次真实适配器 → 丢弃。
  - 不建库、不提交任务、不发 HTTP；缺 `--submissions` 为 `TRIAL_PERMIT_REQUIRED`，生产环境为 `TRIAL_ENVIRONMENT_REJECTED`。
  - 报告含 `warnings`，列出真实执行仍需的隔离库、存储根、owner 与冲突开关。

验证（离线）：`tests/trialCredentialSource.test.js` 14/14；全量 1027 项 / 1025 通过 / 2 跳过 / 0 失败；
lint 0 错误；实机无凭据 preflight 返回 `SECRET_NOT_FOUND`、仓库内路径返回 `TRIAL_CREDENTIAL_PATH_REJECTED`，
均未产生外部请求。

### 13.1 补记（2026-11-23）：真实模型名与入口一致性

- 首次 `--real-trial` 提交在 5 ms 内 `INVALID_REQUEST`：宿主逻辑模型名为本地别名，而
  `myvignaImageProvider` 入口只放行 `gpt-image-2`，请求未发出（`provider_job_id` 为 null）。
- 用户确认真实模型为 `gpt-image-2.6-flare` 后，`myvignaImageProvider` 改为显式白名单
  `APPROVED_MODELS`，并新增「逻辑模型必须与上游模型同名」校验：这一层不做 ID 映射，
  错配在入口即拒绝，避免「任务写 A、实际请求打 B」的静默漂移。
- `providerRegistry` 的 `upstreamModel === 'gpt-image-2'` 硬编码改为白名单校验；
  `trialPreflight` 的 descriptor 改为取 `localImageTrialProfile.realDescriptor`，删除重复常量。
- 验证（离线）：定向 48/48；全量 1028 项 / 1026 通过 / 2 跳过 / 0 失败；lint 0 错误；
  preflight `ok:true`、`upstreamModel: gpt-image-2.6-flare`、`adapter.built:true`，未发请求。

### 13.2 补记（2026-11-23）：模型改为配置驱动

- 适配器不再维护模型白名单：`upstreamModel` 由可信绑定传入，只做名字形态校验，缺省即构造失败。
- 未批准的模型名现在归为 `PROVIDER_BINDING_DENIED`（绑定不匹配），形态非法才是 `PROVIDER_CONFIG_INVALID`。
- 试跑档按 `PAINTTRACK_TRIAL_MODEL` 现算 descriptor/catalog（缺省 `gpt-image-2.6-flare`），
  启动器把同一模型名注入 Next 与 Worker，避免目录与实际请求分叉。
- 验证（离线）：定向 79/79、`workerSecretBootstrap` 18/18；全量 1029 项 / 1027 通过 / 2 跳过 / 0 失败；
  lint 0 错误；preflight 在缺省/改名/非法名三种情况下分别为 2.6、2.5、`TRIAL_MODEL_INVALID`，均未发请求。

### 13.3 补记（2026-11-23）：试跑计数的可审计留痕

真实试跑两次之后暴露一个记录缺口：`trialPolicy.snapshot()` 只活在 Worker 进程内存里，
进程一退出就再也说不出"这次到底用了几次查询"，持久层 `provider_calls` 每任务只有一行，
只能按耗时估算。补一条最小留痕：

- `trialRunPolicy.js` 新增 `trialPolicySnapshotLine(phase, policy)` 与 `TRIAL_POLICY_SNAPSHOT_PREFIX`，
  产出**单行** `TRIAL_POLICY_SNAPSHOT {"phase","permitId","limits","used","stopped"}`。
  字段固定为这五项，凭据、端点、请求内容没有入口可以混进来。
- `scripts/local-real-image-worker.js` 在策略构造后打 `phase=start`，在 `bootstrapWorker` 的 `finally` 打
  `phase=stop`；写日志本身失败不影响任务（不改变任务结果、不重试）。
- 定级：这是**计数诊断**，不是审计账本，也不是"远端幂等"证据；进程被强杀（无 finally）时该行会缺失。

验证：

- 离线：新增 3 项单测（字段集合固定、停止后带 `stopped`、缺 phase 直接拒绝），
  `tests/trialRunPolicy.test.js` 9/9；全量 `npm test` **1032 项 / 1030 通过 / 2 跳过 / 0 失败**；
  三个改动文件 eslint 0 错误。
- 本机实跑（`--real-trial`，未提交任何任务，**0 次外部请求**）：
  启动得到 `TRIAL_POLICY_SNAPSHOT {"phase":"start",…,"limits":{"submit":1,"query":20,"download":1},"used":{"submit":0,"query":0,"download":0},"stopped":null}`；
  终止 Next 子进程触发受控宿主停机后得到对应的 `"phase":"stop"` 行，计数仍为 0/0/0。
  日志中无 `myvigna`/`imgtask`/`Bearer` 痕迹，确认未触达上游。
- 边界：`taskkill` 直接杀 Worker（无 finally）时不会留下 stop 行；后续若要强审计，
  需改为持久化计数而非终端日志。

### 13.4 补记（2026-11-24 09:06）：计数口径改为「逐 HTTP 派发」

§12/§13 的门禁最初把**一次逻辑 `submit/query/download` 当作一次消耗**。这个口径在真实链路里站不住：

- `myvignaImageProvider.query()` 在任务结束时先 GET 任务状态，拿到 `success/succeeded` 后**再 GET `/result`**；
  一次逻辑查询派发两个 HTTP 请求。
- 结果抓取 `downloadResult()` 是 `for` 循环，遇到 3xx 就把 `target` 换成 `Location` 继续下一跳；
  `DEFAULT_MAX_REDIRECTS = 3`，最坏情况一次逻辑下载会派发 4 个请求。

按方法调用数计数会**系统性少记**，等于给"不超许可次数"开了一个没说出口的口子。修正后的口径：

- 计数点下沉到 HTTP 派发前，由 Provider / 结果抓取器调用注入的 `beforeRequest`，门禁在该回调里核销次数：
  - `submit`：`POST /v1/images/tasks` 发出前核销 1 次 `submit`；
  - `query`：状态 GET 前核销 1 次 `query`；若该次查询进入终态并取 `/result`，**再核销 1 次**（单次逻辑查询最多 2 次）；
  - `download`：`requestOnce()` 每一跳核销 1 次 `download`，**重定向的每一跳单独计**。
- 能力判定改为显式声明 + fail-closed：`trialPolicy.wrapProvider()` 要求 `provider.requestDispatchHooks === true`，
  `wrapResultFetcher()` 对抓取器同样要求；未声明直接抛 `TypeError` 拒绝启动，**不再退回按方法调用数计数的备用路径**
  （旧的 `charge()` 已删除）。
- 根因修复：`providerInvocationGate` 的包装对象原先只复制 `name/version/capabilities`，能力标记在真实
  Worker 链路里被吃掉，试跑根本无法启动。现**仅在底层 `adapter.requestDispatchHooks === true` 时透传**该标记，
  不替未知 Provider 补能力。`trialPolicy.wrapProvider()` 自己返回的包装对象不带该标记——它只供执行器消费，
  能力来源始终是最底层适配器，不做二次声明。

验证（离线，**0 次真实上游请求**，未读凭据、未启 `--real-trial`）：

- 定向：`trialRunPolicy` / `providerInvocationGate` / `myvignaImageProvider` / `taskExecutor` /
  `workerSecretBootstrap` 合计 **78 项全通过**。新增用例覆盖：能力标记经调用门禁透传、未声明能力的 Provider 被拒绝、
  `beforeRequest` 在每次模拟派发前触发、完整链路
  `bootstrapWorker → providerInvocationGate → createTrialTaskProcessor → trialPolicy` 下 hook 能抵达适配器、
  以及结果不明时 `provider_calls.status=unknown` 仍被保留而非改写成失败。
- 全量：`npm test` **1037 项 / 1035 通过 / 2 跳过 / 0 失败**（2 项跳过为需 `TEST_DATABASE_URL` 的 PostgreSQL
  集成与 win32 下的 `killTree`）；`npm run lint` **0 错误 / 13 警告**，警告全部落在既有文件
  （`AccountCenter.js`、`StandaloneShell.js` 及两个子包页面），与本切片无关。

边界与不追溯项：

- 这是**派发前核销**：请求一旦交给 `fetch` / `http.request` 即视为消耗，随后网络失败也不退还。
  这是刻意的——授权前提是"宁可少用，不可超用"，退款语义需要供应商侧凭据才能证明，本地补不了。
- 历史第 3 次成功出图（`trial-2026-11-23-3`，任务 `0bad9483…83f6`）发生在旧口径下，其**实际 HTTP 查询数无法事后精确复核**，
  不补造计数。该轮结论仍只按 `provider_calls` 单行 `succeeded`、`recovery_attempts=0` 与资产归档证据成立，
  不因本次口径修正而升级为"已证明未超限"。
- 计数与快照仍在 Worker 进程内存中，`TRIAL_POLICY_SNAPSHOT` 是终端诊断行，不是审计账本；
  进程被强杀时该行缺失。落库仍是独立待办。

### 13.5 补记（2026-11-24 09:15）：计数落库为 `trial_dispatch_log`

§13.4 修好了"记几次"，但记录仍然只活在进程内存里。§13.3 的快照行解决的是"终端能看见"，
解决不了"事后能对账"——进程一退出就只剩一行 JSON，而且强杀时连这行都没有。本次补上持久层。

**表结构**（`drizzle/0033_trial_dispatch_log.sql`）：

- `trial_dispatch_log(id uuid pk, permit_id text, operation text, sequence int, dispatched_at timestamptz)`；
- `CHECK`：`permit_id` 长度 1–128、`operation ∈ {submit,query,download}`、`sequence > 0`；
- `UNIQUE (permit_id, operation, sequence)`：这既是并发保护，也是**许可一次性**的实现——
  同一个 `permitId` 在新进程里从 `sequence=1` 重新计数会撞唯一约束并抛
  `TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT`，等于拒绝把上一轮的许可带到下一轮继续用。

**命名刻意避开 ledger**：初版表名叫 `trial_dispatch_ledger`，直接被
`creditFoundation.test.js` 的账务隔离门禁拦下——该门禁用 `credit_|ledger|EXECUTE` 判断
"Worker 是否碰到账务"。这条断言是对的：`ledger` 在本仓库专指 `credit_ledger_events`。
把试跑日志塞进这个词，等于自己给账务边界开一个歧义口子。故改为 `trial_dispatch_log`
（模块 `trialDispatchLog.js`、错误码 `TRIAL_DISPATCH_LOG_*`），门禁一个字没动。

**写入时机（fail-closed）**：

- `createTrialRunPolicy({ ..., dispatchLog })`：给了持久层就必须写成功才派发；
  不给则退回纯内存计数，仅供离线测试。
- 每次派发：先 `authorize()` 同步核销内存次数（挡住超限），再 `await dispatchLog.record(...)`；
  写失败 → `recordStop()` 锁死整轮 → 抛错 → 请求根本不发出。
- 顺序不可颠倒：先发后记会留下"发出去了但账上没有"的请求，那正是要对账的东西。
- `beforeRequest` 因此变成异步契约：`myvignaImageProvider` 三处派发点与
  `resultFetcher.requestOnce()` 都改为 `await beforeRequest?.()`。`requestOnce` 同时改为
  async 入口（先 await 钩子，再建立请求），保证下载的每一跳都是"记账→请求"。
- 记账失败按**已消耗**处理，不退还次数；历史许可不因失败而"看起来没用过"。

**权限**：`grantWorkerRuntimePermissions` 只追加 `GRANT INSERT ON trial_dispatch_log`。
不给 SELECT/UPDATE/DELETE —— Worker 不需要读回，也不能改写或抹掉已有计数。
迁移创建表时 `gen_random_uuid()` 作主键，避免额外授予 sequence 权限。

**接线位置**：账本需要执行器的连接池，所以 `trialPolicy` 从 `run()` 开头移到
`createTaskProcessor` 回调里构造（`options.pool` 此时才存在），`phase=start` 快照也随之移到该处；
`phase=stop` 仍在 `finally`。`bootstrapWorker` 因凭据/绑定失败而未走到回调时，不会再打印一条
"start 了但其实没跑"的假快照。

**轮询上限同步调整**：最后一次查询会同时 GET `/result`、多消耗一次 `query`，
故 `poll.maxAttempts` 由 `approvedQueries` 改为 `Math.max(1, approvedQueries - 1)`。
真实上限仍由门禁在派发前兜住，这只是避免"轮询步数"与"许可次数"错配。

**验证（离线，0 次外部请求、0 次数据库连接）**：

- 新增 `tests/trialDispatchLog.test.js` 6 项：写入参数与表名、`rowCount=0` 判冲突、
  驱动异常折算为稳定错误码且不携带原始消息、参数非法不产生 SQL、无池构造失败。
- `tests/trialRunPolicy.test.js` 增 5 项：逐次记账与序号递增（含 permitId 去空白）、
  写失败时**适配器零调用**且整轮锁死、序号冲突不换号重试、**派发必须等记账完成**（异步顺序回归）、
  抓取器两跳各记一行。
- `tests/myvignaImageProvider.test.js` 增 1 项：异步钩子未完成前请求不得到达服务端
  （本地回环 mock server 观测，不触达上游）。
- `tests/taskExecutor.test.js` 增 1 项：`bootstrapWorker → providerInvocationGate →
  createTrialTaskProcessor → trialPolicy` 全链路下账本写失败 → 任务以
  `TRIAL_DISPATCH_LOG_UNAVAILABLE` 终止、适配器零调用、`used.submit=1`。
- 护栏同步：`databaseLifecycle.test.js` 的 `expectedExtensions` 登记
  `'0033_trial_dispatch_log': 0`（该迁移只有 CREATE TABLE + CREATE UNIQUE INDEX，无安全扩展）。
- 汇总：定向 **73/73**；全量 `npm test` **1050 项 / 1048 通过 / 2 跳过 / 0 失败**；
  `npm run lint` **0 错误 / 13 警告**（均为既有文件）；`drizzle-kit check` 通过，
  `drizzle-kit generate` 追加探测返回 `No schema changes`。

**未验证（不得由上述离线结果推导）**：

- 迁移**尚未在真实 PostgreSQL 上应用**：本次未连接任何数据库，`0033` 只经过 drizzle 生成器
  与门禁比对，未做真实 `CREATE TABLE` 执行、回滚或权限实测。
- Worker 角色的 `GRANT INSERT ON trial_dispatch_log` 尚未在隔离库里验证生效；
  也没有做过"越权 SELECT/UPDATE 应被 42501 拒绝"的负例。
- 账本与 `provider_calls` 的交叉对账（同一任务的派发行数 vs 调用状态）没有跑过真实数据。
- 落库后查询次数虽可事后复核，但**历史 `trial-2026-11-23-3` 仍然没有日志行**，缺口不追溯。

> 上面前两条已被 §13.6 的真实隔离库验收取代；第三条仍未验证。

### 13.6 补记（2026-11-24 09:23）：在隔离 PostgreSQL 上应用 0033，实证权限负例与门禁协同

**环境与命令**：本机 `loopback:5433`，管理身份为 `postgres`（该实例对本机采用 trust 认证，
连接串不含口令）；由项目脚本自建隔离库 `pt_acceptance_mwu0ezzj_0686bf` 与 5 个一次性角色，
角色口令为运行时随机生成、不落盘不打印。命令：

```
LOCAL_DATABASE_ADMIN_URL='postgresql://postgres@127.0.0.1:5433/postgres' npm run test:db:local
```

**结果**：`status: passed`，172 项检查中 167 passed、1 skipped、4 项 `running` 为过程标记
（脚本用"开始"行配对"结束"行）。耗时 53 秒。skip 项为 `admin-mfa-postgres`，需显式设置
`RUN_ADMIN_MFA_PG_ACCEPTANCE=1`，与本批次无关。

**0033 迁移本身（真实执行，不是生成器比对）**：

- `重复迁移和 journal/hash` 通过 → `__drizzle_migrations` 中第 33 条的 hash 与
  `created_at` 均与 `_journal.json` 对应条目一致，重复执行迁移不追加重复行。
- `全部迁移表列/主键/CHECK/索引与最新snapshot` 通过 → 真实 `trial_dispatch_log` 的列集合、
  类型、可空性、默认值、CHECK 名与唯一索引名与 `0033_snapshot.json` 逐项一致。

**权限实证（本轮新增断言，非事后声称）**：用与真实 Worker 同权限的临时探针角色验证：

| 动作 | 期望 | 实测 |
|---|---|---|
| `INSERT INTO trial_dispatch_log` | 允许 | 成功 |
| `SELECT` | 拒绝 | `42501` |
| `UPDATE` | 拒绝 | `42501` |
| `DELETE` | 拒绝 | `42501` |
| 重复 `(permit,'submit',1)` | 拒绝 | `23505` |
| `operation='upload'` | 拒绝 | `23514` |
| `sequence=0` | 拒绝 | `23514` |
| `permit_id=''` | 拒绝 | `23514` |
| `dispatched_at` 默认值 | 自动填充 | 非空时间戳 |

**模块与策略协同（在真实库上跑一次性探针，探针脚本留在 `.workbuddy/`，未入库）**：

- `trialDispatchLog.record()`：首次写入成功；重复同一 `(permit, operation, sequence)` 抛
  `TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT`；同序号换 operation 允许（唯一键含 operation）；
  非法 operation 在发 SQL 前被 `TypeError` 拒绝。
- 策略层：`1 次 submit + 2 次 query` → 日志恰好 3 行（`submit#1`、`query#1`、`query#2`）；
  第 3 次 query 抛 `TRIAL_QUOTA_EXHAUSTED`，适配器调用次数仍为 3、日志仍为 3 行；
  把日志替换为必然失败的实现后，`TRIAL_DISPATCH_LOG_UNAVAILABLE` 抛出且**适配器调用 0 次**。

**口径提醒（本轮实测发现，需写进对账惯例）**：写库失败时内存核销已先发生，快照会显示
`used.submit=1` 而日志 0 行。因此：

- 事后对账的"已派发"依据只能是 `trial_dispatch_log` 行数；
- 内存 `used` 是**保守上界**，不等于已发出请求数，不能倒推上游实际收到几次。

**本轮修掉的两个脚本脆弱点**（都是"脚本没跟上"而非迁移缺陷）：

1. 原断言 `after.rows.length === before0032.length + 1` 假定 `0032` 是 journal 末条，
   新增 0033 后误报 `33 !== 32`；改为与 `journal.entries.length` 比较，后续新增迁移不再需要改这里。
2. Worker 列级权限期望清单缺 `trial_dispatch_log` 的五列 INSERT —— 表级 `GRANT INSERT`
   在 `information_schema.column_privileges` 中会按列展开。已显式登记全部五列。

**仍未验证**：

- `trial_dispatch_log` 与 `provider_calls` 的交叉对账（同一任务派发行数 vs 调用终态）未跑真实数据。
- 真实 Worker 进程（非探针角色）在完整任务生命周期中写日志的端到端表现未复验；本轮验证的是
  权限与模块行为，不是进程内时序。
- 项目未提供迁移回滚路径，`0033` 的回滚未验证（也不建议在无回滚脚本时手工 DROP）。
- 历史 `trial-2026-11-23-3` 仍无日志行，缺口不追溯、不补造。

**遗留资源（需要显式授权才能清理）**：本机已累积 **152 个** `pt_acceptance_*` 库与
**756 个** `pt_*` 角色，来自历史多轮验收（脚本设计为保留证据，`retention` 字段也写明"全部保留"）。
本轮新增的验收库保留作为 0033 的证据；其余清理须单独确认后再执行
（`node scripts/cleanup-acceptance-databases.js --database <名称>` 只接受严格匹配的验收库名）。

**边界**：本轮全程 0 次上游请求——未读取试跑凭据、未启动 `--real-trial`、未调用 `GET /v1/models`。

### 13.7 补记（2026-11-24 09:31）：清理本机遗留验收资源

**授权原意**：用户 09:26 明确「先把遗留资源清掉」，针对 §13.6 报告的本机 `pt_acceptance_*` 库与 `pt_*` 角色堆积。

**清理前后**：

| 指标 | 清理前 | 清理后 |
|---|---|---|
| `pt_acceptance_*` 库 | 152 个 / 1422 MB | **1 个 / 11 MB** |
| `pt_*` 角色 | 756 个 | **67 个** |
| 删除的验收库 | — | 151 个（0 跳过、0 缺失、0 失败） |
| 删除的 owner 角色 | — | 84 个（`pt_ledger_owner_*` / `pt_admin_models_owner_*`） |
| 删除的 cleanup 角色 | — | 78 个（脚本漏项，见下） |

**保留清单（逐一核对，不靠"应该没事"）**：

- `pt_acceptance_mwu0ezzj_0686bf` —— §13.6 的证据库。清理后复验：`trial_dispatch_log` 表存在、`__drizzle_migrations` 33 条，证据可复核。
- `painttrack_dev`、`painttrack_test` —— 业务库，未纳入清理名单。
- 10 个 `pt_local_auth_*` 库，其中 **`pt_local_auth_ci_2b26861f690b` 是 #170 唯一成功出图的隔离库**，一个字都没碰。
- 22 个 owner 角色：按"对应库仍存在"反查保留（库名 md5 派生，不靠人工判断）。
- 40 个 `pt_local_*` 角色与证据库的 5 个角色。

**清理过程中发现的脚本缺陷（已修）**：`scripts/cleanup-acceptance-databases.js` 的
`ROLE_PREFIXES` 只有 bootstrap/worker/runtime/migrate 四类，而验收脚本每轮建 **5** 个角色
（含 `pt_cleanup_<后缀>`）。后果：库删掉了，78 个 cleanup 角色长期残留且无人察觉。
已补齐前缀，并同步 `tests/acceptanceCleanup.test.js` 的 4 处期望（角色清单、absent 计数、
DROP 顺序、受阻计数），该文件 **6/6 通过**。

**未动、需单独决定的部分**：8 个历史 `pt_local_auth_ci_*` 库（约 77 MB）与对应角色。
它们由本地注册/试跑流程创建，不在清理脚本的严格白名单（`pt_acceptance_<后缀>`）内，
删除路径与风险都与验收库不同，本轮不擅自扩大范围。

**回归**：全量 `npm test` **1050 项 / 1048 通过 / 2 跳过 / 0 失败**；`npm run lint`
**0 错误 / 13 警告**（均为既有文件）。清理清单与逐批结果留在
`.workbuddy/cleanup-plan-20261124.json`、`.workbuddy/cleanup-result-20261124.json`（均未入库）。

**边界**：本轮同样是纯本地数据库运维，0 次上游请求、未读试跑凭据。

### 13.8 补记（2026-11-24 09:40）：交叉对账可执行化，先补上缺失的连接键

**原始设想落空的原因**：原计划直接"拿 `trial_dispatch_log` 与 `provider_calls` 对账"。
实际查看两张表后发现**两侧没有任何共同键**——`provider_calls` 没有 permit 字段，
`trial_dispatch_log` 没有 task 字段。所谓交叉对账只能按 permit 聚合成一个总数，
而总数对上不说明任何问题：一次 `query()` 会派发两个 GET，行数与"调用了几次"本来就不是一个量。
因此本轮先补键，再谈对账。

**迁移 `0034_trial_dispatch_task_id.sql`**：给 `trial_dispatch_log` 增加 `task_id uuid`（可空）
与 `trial_dispatch_log_task_idx`。**刻意可空**：`task_id` 只决定这行能否归属到具体任务，
不参与配额判断；若设成 NOT NULL，任何漏传 taskId 的适配器都会让真实请求被拒——
用一个对账字段去卡住派发，收益与代价完全倒挂。代价是可能留下"permit 可查、task 不可归属"的行，
所以对账工具把这类行**单独统计**，不默认合并进任务口径。

**接线**（`beforeRequest(taskId)` 成为能力契约的一部分）：
`myvignaImageProvider` 三处派发点回传 `request.taskId` / 解构出的 `taskId`；
`resultFetcher.requestOnce` 把 `taskId` 一并传给钩子，`fetchResult` 透传；
`taskExecutor` 下载时显式传 `taskId: task.id`；`trialRunPolicy.runDispatch(operation, taskId)` 落到日志。
非 UUID 或缺失一律降级为 NULL 而**不抛错**——`record()` 抛错会被策略层视为记账失败并整轮停机。

**对账模块 `lib/server/providers/trialDispatchReconcile.js`**（纯函数，不碰数据库）判定分级：

| 级别 | 代码 | 含义 |
|---|---|---|
| error | `SEQUENCE_GAP` | 同 permit+operation 的序号不是 1..N 连续。派发逻辑保证"先核销、再记账、失败即停机"，断号只可能来自行被删除或外部改写 |
| warning | `MISSING_DISPATCH` | 有调用记录但零派发：**只代表无法核对，不代表没发过请求** |
| warning | `ORPHAN_DISPATCH` | 有派发但无调用记录，派发去向不明 |
| info | `ACCEPTED_ZERO_QUERY` | 停在 accepted 且零查询，可能是查询前就停机 |
| info | `UNATTRIBUTED` | 派发缺少 task_id，只能做 permit 级计数 |

刻意**不做**的判定：①"是否超发"——许可次数不落库，只有进程内存快照；
②"终态必有查询"——执行器对 `kind='completed'` 直接收尾，零查询是合法路径；
③按时间窗把 NULL task_id 硬塞给某个任务。

**CLI `scripts/reconcile-trial-dispatch.js`**（只读）：连接后立即 `BEGIN READ ONLY`，
写语句会被数据库拒绝，而不是靠"我只写了 SELECT"这句承诺；只允许 loopback:5433（与清理脚本同一白名单）；
`--permit` / `--task` 二选一或并用；`--json` 输出机读结果；error 存在时退出码 1。

工具自带的三个防误读设计：
- **缺表时明确说"无法对账"**，不抛 `relation does not exist` —— 日志上线前的库本来就没有这张表；
- **零行不输出 `consistent`**，而是"无数据，不构成任何核对结论"，避免空结果被读成通过；
- **permit 视图的盲区写在输出里**：`provider_calls` 没有 permit 字段，"有调用却零派发"的任务
  在 permit 视角下根本不出现，必须按 `--task` 逐个核对。

**真实库实测**（均为本机隔离库，0 次上游请求）：

| 场景 | 库 | 结果 |
|---|---|---|
| 历史试跑库（停在 32 条迁移，无日志表） | `pt_local_auth_ci_2b26861f690b` | 输出"无法对账：缺少 trial_dispatch_log"，退出码 1 |
| 已应用 0034、无业务行 | `pt_acceptance_mwu0zah8_8c526d` | "没有任何可对账记录 / 判定：无数据"，退出码 0 |
| 受控探针 3 行连续 | 同上 | `ORPHAN_DISPATCH`(warning) / incomplete，退出码 0 |
| 受控探针删中间行（query 序号 1,3） | 同上 | `SEQUENCE_GAP`(error) / contradictory，退出码 1 |

探针行用 `reconcile-probe-20261124` 命名并在验证后删除（残留 0 行）。**探针不是业务数据**，
它只验证 SQL 分支与判定逻辑，不构成任何"试跑已对账"的结论。

**必须写明的局限（不要从上述结果推导更多）**：

- **末尾截断检测不出来**：实测删掉 `query` 最后一行后，序号变成 `{1}`，1..1 连续，无告警。
  要发现"末尾被截断"必须有外部期望值，而许可次数不落库。这是设计能力边界，不是 bug。
- 历史 `trial-2026-11-23-3` 那一轮**仍然无从对账**：其隔离库停在 0033 之前，
  连 `trial_dispatch_log` 都没有，脚本只能判"无法对账"。缺口不追溯，也不补造假数据。
- permit 视图看不到"有调用零派发"；只有 `--task` 能查这一类。
- 未跑真实 Worker 进程内的写日志时序；未做 `0034` 回滚验证（项目无回滚路径）。

**迁移编号再次撞车（可复现的工具行为，记下来省下次排查）**：`drizzle-kit generate` 在
journal 已有 `0033_` 时仍把新迁移命名为 `0033_trial_dispatch_task_id.sql`，并覆盖
`0033_snapshot.json`。处理顺序：先复制出 `0034_snapshot.json` → 把 `0033_snapshot.json`
回退成不含 task_id 的形态且 `id` 保持原值 → 改名 SQL → journal 只改 `tag`、`idx` 保持连续值 33。
本次还踩了一步：回退 0033 时把 `prevId` 一并复制成了它自己的 id，导致
`are pointing to a parent snapshot ... collision`；`prevId` 必须回填为 `0032_snapshot.json` 的 id。

**回归**：全量 `npm test` **1063 项 / 1061 通过 / 2 跳过 / 0 失败**；`npm run lint`
**0 错误 / 13 警告**（均既有）；`drizzle-kit check` 通过，`generate` 探测返回 `No schema changes`；
隔离库验收 `npm run test:db:local` **172 项 / 167 passed / 1 skipped / 0 failed**（`0034` 已真实应用，
表结构按快照动态比对，`task_id` 列与索引纳入校验；`task_id` 非法 UUID → `22P02`、为空可写入的负例/正例均通过）。

**证据库现状**：本轮新建 `pt_acceptance_mwu0zah8_8c526d`（0034），上轮 0033 证据库
`pt_acceptance_mwu0ezzj_0686bf` 保留未删，两者合计约 22 MB。是否只留一个待定。

**边界**：0 次上游请求；未读试跑凭据；未启动 `--real-trial`；未请求 `GET /v1/models`。

### 13.9 补记（2026-11-24 09:52）：Studio / 浏览器同链路验收（合成适配器，0 次上游请求）

执行卡 ① 要求「先确认不新增上游调用」。排查结论是**可以确认**，依据三条代码事实，不是推断：

1. `scripts/local-controlled-image-worker.js` 的 `secretResolver` 是常量 `async () => 'synthetic-fixture-only'`，
   不构造 `createLocalTrialCredentialSource`，因此**不读凭据文件**；
2. 它的 `adapterFactory` 是 `createSyntheticImageAdapter`（`controlledImageDevelopment.js:59`），
   `submit()` 直接返回内置 base64 PNG 的 `Buffer`，`query()`/`cancel()` 直接抛 `SYNTHETIC_QUERY_FORBIDDEN`/`SYNTHETIC_CANCEL_FORBIDDEN`，
   对象里没有任何 http/fetch 调用；
3. 只有 `--real-trial` 才会置 `PAINTTRACK_LOCAL_REAL_TRIAL=1`（`local-registration.js:129`），
   而 `resolveProfile()` 仅在看到该变量时返回 `mode:'real'`；`--controlled-image` 走的宿主装配里没有试跑策略，
   也没有 `trial_dispatch_log` 写入方。

**实测**：`npm run dev:controlled-image`（本机 `loopback:5433`，自选临时测试密码），新建隔离库
`pt_local_auth_ci_242712a5e69c`，Next 起在 3001、启动器代理在 3000，日志出现
`CONTROLLED_IMAGE_READY http://127.0.0.1:3000/login`。随后用 Node 内置 `fetch` + 会话 cookie
沿启动器代理跑完整链路（等价于浏览器发出的同一组请求）：

| 步骤 | 结果 |
| --- | --- |
| `POST /api/auth/login` | 200，下发 `painttrack_session` |
| `GET /api/auth/me` | 200，`controlled-image@example.test` / `role=user` |
| `GET /api/catalog/models` | 200，1 个模型 `local-controlled-image`，`Cache-Control: no-store` |
| `POST /api/tasks` | 201，`queued` |
| 同 `idempotency-key` 重放 | 200，返回**同一** `taskId` |
| `GET /api/tasks/:id` 轮询 | 终态 `succeeded`，`result.kind=asset`、`archive=ready` |
| `GET /api/tasks?limit=20` | 200，列表含该任务（等价于刷新后恢复） |
| `GET /api/assets/:id/content` | 200，`image/png`，280 字节，PNG magic 正确，`private, no-store` |
| `GET /api/assets?media=all` | 200，含该资产 |
| `GET /studio` / `/zh/studio` / `/login` | 均 200，返回完整 HTML 外壳（约 16–17 KB） |

合计 **13 项 / 13 通过 / 0 失败**。

**库内反证（说明确实没走向上游）**：`provider_calls` 4 行，`provider_job_id` 全部形如
`synthetic-<taskId>`（无任何 `imgtask_` 前缀）；`trial_dispatch_log` **0 行**（试跑门禁未被激活）；
`generation_tasks` 4 行全 `succeeded`；`assets` 4 行全 `ready`。

**口径说明（避免过度声称）**：

- 这一步是 **HTTP 同链路**验收，不是浏览器 UI 验收。`page/*` 只证明路由能渲染出 HTML 外壳，
  不证明选模型、点生成、预览、切账号这些交互可用；那部分 #169 已由用户浏览器确认过，
  本轮代码改动（0033/0034、`beforeRequest(taskId)` 透传）不落在 Studio 组件上，但**不能据此宣布 UI 复验通过**；
- 只验证了单一 fixture 账号，**没有**验证第二账号目录为空、跨账号读取 404；
- 合成资产的 280 字节 PNG 是固定夹具图，与提示词无关，不能作为生成质量证据。

**遗留**：本次新建库 `pt_local_auth_ci_242712a5e69c` 与 `.local-assets/controlled-242712a5e69c` 为证据保留；
宿主进程仍在 3000/3001 上运行，供人工用浏览器复核，复核完即停。0 次上游请求、未读试跑凭据、未请求 `GET /v1/models`。

**补记（2026-11-24 15:28）：浏览器人工复核已完成**——用户在真实浏览器里跑通受控合成宿主，逐项回报：
①模型选择器只有 1 项 `Controlled Synthetic Image`；②提交后数秒内到 `succeeded`；③预览出现合成图；
④F5 刷新后任务与图片仍在列表（证明不只是前端内存态，提交→Worker→归档→授权读取在真实页面里成立）；
⑤退出登录后 `http://127.0.0.1:3000/api/tasks` 被拒。本机补验一致：`/api/tasks` = `401`，
`/api/auth/me` = `200` 且正文 `{"user":null}`（该接口按契约用 200 + null 表达未登录，不是漏洞）。
**仍未覆盖**：双账号互不可见——受控宿主按固定夹具 owner 限制提交，开发邮箱注册要求一次性能力头，普通浏览器注册不了第二个号，
该能力仍只有 HTTP 负例（本人 200 / 他人 404 / 管理员跨用户 404）支撑；合成 PNG 与提示词无关，不构成生成质量证据；
受控宿主不含真实供应商，不能替代真实上游轮次。

### 13.10 补记（2026-11-24 10:05）：真实试跑第 4 次尝试在派发前被自家门禁挡住——`ON CONFLICT` 与最小权限对冲

**用户当次许可**：`submit 1 / query 20 / download 1`，permit `trial-2026-11-24-1`。preflight 通过
（`credential.present:true`、51 字节、`adapter.built:true`），宿主起在 `REAL_TRIAL_ACTIVE
model=gpt-image-2.6-flare limits=1/20/1`，策略快照 `used` 全 0。

链路跑完登录、目录（1 个 `gpt-image-2.6-flare`）、提交 201、同幂等键重放 200 且同 `taskId`，
但任务 **4 秒后 `failed`**：

```
generation_tasks.last_error  = TRIAL_DISPATCH_LOG_UNAVAILABLE
provider_calls.status        = failed，provider_job_id = NULL
trial_dispatch_log           = 0 行
```

也就是说：**门禁在记账这一步就失败了，一次上游请求都没发出**（`provider_job_id` 为空是硬证据）。
fail-closed 行为本身是对的；错的是它被一个假的「数据库不可用」触发了。

**根因**：`RECORD_SQL` 用了 `ON CONFLICT (permit_id, operation, sequence) DO NOTHING`，
而 Worker 角色只有表级 `INSERT`。在 PostgreSQL 上这条语句需要比 `INSERT` 更多的表权限，
实测直接 `42501 对表 trial_dispatch_log 权限不够`。裸 `INSERT` 同样的列是成功的：

```sql
-- 成功
begin; set local role "pt_local_worker_ci_...";
insert into trial_dispatch_log (permit_id, task_id, operation, sequence) values ($$probe$$, null, $$submit$$, 1);
rollback;
-- 失败（42501）
begin; set local role "pt_local_worker_ci_...";
insert ... on conflict (permit_id, operation, sequence) do nothing;
rollback;
```

**为什么不改权限**：给 Worker 补 `SELECT` 能把语句救活，但那正好拆掉「Worker 不能读回派发日志」
这条边界，等于为了让验收变绿去放宽权限——本仓库明令禁止。所以改实现：

- `RECORD_SQL` 去掉 `ON CONFLICT`，回到纯 `INSERT`；
- 唯一索引冲突（`23505`）在 `catch` 里折算成 `TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT`，
  其余错误仍是 `UNAVAILABLE`。语义完全不变：同一 `(permit, operation, sequence)` 只写成功一次，
  跨进程复用许可照样会撞约束；只读驱动 `error.code` 做分类，消息与连接串依旧不出去；
- 顺带说明为什么这件事能溜进主线：`tests/trialDispatchLog.test.js` 当初**断言了** SQL 里必须有
  `ON CONFLICT ... DO NOTHING`，而假连接池是超管语义、永远成功——离线测试把一个错误实现固化成了预期。

**验收侧补洞**：`scripts/accept-database-local.js` 原来用手写裸 `INSERT` 验 Worker 写入权限，
与生产 SQL 一旦分叉就是假绿。现在改成在同一 `SET ROLE` 事务里调用 `createTrialDispatchLog({ pool: client })`
写一行、再用同 permit 重放一次断言拿到 `SEQUENCE_CONFLICT`——验的是生产路径，不是手抄的 SQL。

**真实 PG 复核**（隔离库 `pt_local_auth_ci_2ced936fd648`，Worker 角色，用后即清）：

```
write=ok
replay=TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT
rows=1 task=2b5c1f30-9d47-4a61-8c0e-1f7a6d5b3e92
residual=0
```

**回归**：定向 78/78（`trialDispatchLog` / `trialDispatchReconcile` / `trialRunPolicy` /
`providerInvocationGate` / `taskExecutor`）；全量 `npm test` **1064 项 / 1062 通过 / 2 跳过 / 0 失败**；
三个改动文件 `eslint` 0 问题。

**本轮的账要算清**：许可的 1 次 submit 在策略内存里被核销了（`authorize()` 先扣再记账），
但请求没有发出，上游实际计数为 **0**；宿主已停，进程内计数随之消失。因此「1 次提交」在
真实世界仍是未使用状态，但**不能用同一进程继续**——新进程要用新 permitId 重新走一遍。

**未做**：修复后的真实重跑（须用户在新一轮里再给一次当次许可与次数）；本轮没有读凭据内容、
没有请求 `GET /v1/models`、没有放宽任何数据库权限。

### 13.11 补记（2026-11-24 10:16）：真实试跑第 5 次——提交与轮询走通，下载一跳失败

**用户当次许可**：`submit 1 / query 20 / download 1`，permit `trial-2026-11-24-2`。
preflight 通过（凭据 51 字节、适配器可构造、0 请求）；宿主 `REAL_TRIAL_ACTIVE model=gpt-image-2.6-flare
limits=1/20/1`，隔离库 `pt_local_auth_ci_6e191d9aca5e`。

**这次门禁确实放行了，上游真的被调用了**（与第 4 次相反）：

| 环节 | 结果 |
| --- | --- |
| 登录 / 目录 | 200；1 个模型 `gpt-image-2.6-flare` |
| `POST /api/tasks` | 201，任务 `4cbf02f1-e818-4a61-9115-83e2526708cb` |
| 同幂等键重放 | 200，同一个 `taskId`（未产生第二个任务） |
| 上游提交 | 成功，`provider_job_id = imgtask_540193859a5b6316300c1730182dba4da06e00c9` |
| 轮询 | `query` 派发 9 次后拿到 `succeeded` 与结果地址 |
| 结果下载 | `download` 派发 1 次后 **失败** |
| 终态 | 任务 `failed`，`last_error = RESULT_FETCH_FAILED`，`assets = 0` |

**逐 HTTP 派发账（`trial_dispatch_log`，本轮唯一权威计数）**：`submit=1 / query=9 / download=1`，
合计 **11 次**，全部在许可内，无一次越界；宿主停止后总数不再增长（无自动重试）。

**失败定位（有依据，非猜测）**：从提交到任务失败共 38 秒，其中 9 次轮询本身约 36 秒，
因此下载是在 **2 秒内**返回失败的——抓取器超时是 30 秒，可以排除 `RESULT_FETCH_TIMEOUT`
与慢链路；DNS 解析与地址校验发生在派发之前，既然 `download` 已记到 1 跳，说明解析与目标校验都过了。
`trial_dispatch_log` 只有 1 条 `download`，说明没有跟随重定向。

> **纠正（2026-11-24 11:40，见 §13.13）**：这条推论是错的。`downloadResult()` 是**逐跳**派发，
> 「只有 1 条 download」也可能意味着第一跳拿到 3xx、第二跳被下载额度挡在派发前。
> 后续实测确认结果地址**确实有重定向**：一次取回至少要两份下载额度。
剩下的可能集中在：HTTP 非 2xx（如签名地址 403）、内容类型不匹配（`image/` 之外）、连接层错误。

**本次暴露的两个真问题**：

1. **失败原因没落库**。任务只留 `RESULT_FETCH_FAILED`，调用记录也是同一个笼统码，
   于是「网络抖动可以重试」与「403/内容类型不匹配，重试必然再失败」在事后无法区分，
   下一轮许可可能白烧。已修：`taskExecutor.js` 新增 `downloadFailureCode()`，
   只把结果抓取层自己的 `RESULT_FETCH_*` 码（如 `RESULT_FETCH_HTTP_STATUS`）写进
   `provider_calls.last_error_code`；Node 传输层错误码（`ENOTFOUND` 等）仍折算成通用码，
   不把底层细节写成对外契约。任务侧错误码保持 `RESULT_FETCH_FAILED` 不变。
   新增用例：试用模式下 403 抓取失败 → 任务终态停、调用记录 `RESULT_FETCH_HTTP_STATUS`。
2. **已付费作业没有受支持的恢复入口**。调用记录停在 `accepted` 并保留供应商任务号
   （设计意图是"用同一任务号重取结果，不重复计费"），但任务已 `failed`，
   而仓库里没有 requeue/retry 接口，`recoverExpiredTasks` 只回收**租约过期**的任务。
   结果是：**图已经在供应商侧生成并计费，本地却没有任何正规路径把它取回来**。
   这一条是本轮最值得修的缺口，须单独设计（要重新过试跑门禁，不能绕过许可）。

**回归**：`tests/taskExecutor.test.js` 31/31；全量 `npm test` **1065 项 / 1063 通过 / 2 跳过 / 0 失败**；
两个改动文件 eslint 0 问题。

**许可使用情况**：`submit 1/1`（真实发生）、`query 9/20`、`download 1/1`（真实发生且失败）。
本轮许可已用尽，不得顺延；继续验证须用户另给当次许可。

### 13.12 补记（2026-11-24 11:40）：给"已付费但取不回来"的作业做受支持恢复入口

**要解决的事实**：§13.11 那一轮上游已计费（`imgtask_540193859a5b6316300c1730182dba4da06e00c9`），
调用记录停在 `accepted` 并保留任务号，但任务已被写成终态 `failed`。队列只领取 `queued`，
`recoverExpiredTasks` 只回收**租约过期**的任务，仓库里也没有 requeue/retry 接口——
也就是说，这张图在本地没有任何正规路径取回，只能手工改库，而手工改库正是本项目不许做的事。

**先撞上的既有边界**：执行器里有一条明确的试用规则——`TRIAL_HISTORICAL_CALL_FORBIDDEN`
（"试跑永不续接或重提历史调用"）。它不是疏漏，是为"未知提交绝不自动重提"设的护栏。
所以恢复入口不能拆它，只能把它收窄到一个可判定的情形；否则就是拿"救一张图"去换"可能重复计费"。

**收窄后的三个条件（缺一不可）**：

1. 本次许可**点名了具体任务**（`createTrialRunPolicy({ resumeTaskId })`）；不点名等于没开这个口子；
2. 该任务下最近一次调用必须是 `accepted` **且有 `provider_job_id`**——有任务号才谈得上"重取"，
   `submitting`/`unknown` 仍然一律拒绝（那两种状态下上游成没成立都没有答案，续接等于赌二次提交）；
3. 该调用当前无人持有租约、已过退避窗口；任务本身无取消意图、尝试次数未用尽。

**新增/改动**：

| 文件 | 作用 |
| --- | --- |
| `lib/server/worker/taskResume.js`（新） | `requeueTaskForResume()`：在单事务内校验 + 把任务 `failed → queued`，只动 `generation_tasks`，绝不写 `provider_calls`；`commit:false` 走同一条路径后整体回滚（预演与真跑不会分叉） |
| `scripts/resume-trial-task.js`（新） | 运维 CLI：默认预演，`--apply` 才落库；只允许 loopback:5433；不派发任何上游请求 |
| `lib/server/providers/trialRunPolicy.js` | 新增 `resumeTaskId` 与 `allowsAcceptedResume({taskId, call})`；**恢复档允许 0 次提交**（普通档仍强制正数） |
| `lib/server/worker/taskExecutor.js` | 历史调用护栏改为"除非本次许可点名放行"，其余不变 |
| `lib/server/worker/index.js` + `scripts/local-real-image-worker.js` | 新增 `onlyTaskId`：恢复档把领取范围锁死在那一个任务上，避免当次许可被队列里其它任务吃掉 |
| `scripts/local-registration.js` | 把 `PAINTTRACK_TRIAL_RESUME_TASK_ID` 透传给 Worker 子进程 |
| `lib/server/providers/trialPreflight.js` + `scripts/trial-image-preflight.js` | 预检支持 `--resume-task`，使 `0 次提交` 的恢复许可能通过许可校验 |

**真实库预演（不写库）**：隔离库 `pt_local_auth_ci_6e191d9aca5e`，用**最小权限的 Worker 角色**连接：

```
task=4cbf02f1-e818-4a61-9115-83e2526708cb
status=queued            (事务内实际执行了 UPDATE，rowCount=1)
attempts=1
call=8793a530-4417-4795-81e5-238385d6d300
provider_job_id=imgtask_540193859a5b6316300c1730182dba4da06e00c9
previous_task_error=RESULT_FETCH_FAILED
committed=false
```

回滚后复核：任务仍是 `status=failed`、`completed_at` 保留、`trial_dispatch_log` 仍 11 行 ⇒ 预演确实没落库。
这条同时证明了两件事：Worker 角色**有** `generation_tasks` 的 `status/available_at/lease_*/completed_at/last_error`
列级更新权（不需要动管理员账号），以及真实约束（终态一致性、租约一致性）下这条更新是合法的。

负例：`--database-url` 指向 `10.1.2.3:5432` 被拒（`恢复只允许连接本机 loopback:5433 隔离库`）；
`--task nope` 被拒（`--task 必须是 UUID`）。

**零请求预检**：`--permit trial-2026-11-24-3 --submissions 0 --queries 20 --downloads 1 --resume-task <task>`
→ `ok:true`，`limits={submit:0,query:20,download:1}`，仍然 0 次上游请求。

**回归**：`taskResume` 11/11、`trialRunPolicy` 20/20、`taskExecutor` 32/32、`trialCredentialSource` 16/16；
全量 `npm test` **1081 项 / 1079 通过 / 2 跳过 / 0 失败**；改动文件 eslint 0 问题。

**尚未验证（须新许可）**：真的把这张图取回来——需要起 `dev:real-trial` 并带
`PAINTTRACK_TRIAL_RESUME_TASK_ID`，当次许可只需核销**查询与下载**（提交额度为 0）。
若下载再次失败，这次 `provider_calls.last_error_code` 会写明具体抓取原因（§13.11 的修复），
可以据此判断是"改代码"还是"重试即可"。

### 13.13 补记（2026-11-24 11:40）：恢复取图失败一次，但把「为什么取不回来」钉死了

**用户当次许可**：`0 提交 / 10 查询 / 1 下载`（permit `trial-2026-11-24-4`）。目标是把
`imgtask_540193859a5b6316300c1730182dba4da06e00c9` 的结果取回，不重新生成、不重复计费。

**结论先说**：这次仍然没取回图，但**上一轮对失败原因的判断是错的**，本轮用派发账把它纠正了。

#### 13.13.1 上一轮错在哪

§13.11 写过「`trial_dispatch_log` 只有 1 条 download ⇒ 未跟随重定向」。这句话本身对，
但**推论反了**：`downloadResult()` 是**逐跳**调用 `requestOnce()`，每跳各算一次 `beforeRequest`
（`resultFetcher.js:262-273`）。所以「只有 1 条 download」不等于「没有重定向」，
而可能是——**第一跳就拿到了 3xx，第二跳被许可额度挡在派发前**。本轮实测到的正是这种形状。

#### 13.13.2 本轮的派发账（唯一权威计数）

| permit | 行 | 时间 |
| --- | --- | --- |
| `trial-2026-11-24-4` | `query #1` | 11:35:20.704 |
| `trial-2026-11-24-4b` | `query #1` | 11:38:08.357 |
| `trial-2026-11-24-4b` | `query #2` | 11:38:08.570 |
| `trial-2026-11-24-4b` | `download #1` | 11:38:08.647 |

`query #1 → #2` 相隔 213 ms（同一次 `query()` 里的状态 GET + `/result` GET，已知形态）；
`download #1` 之后**再无 download 行**，而内存快照的停止原因是
`TRIAL_QUOTA_EXHAUSTED operation=download`。也就是说第一跳返回了重定向，
第二跳在 `authorize()` 处就被 1 次下载的额度挡住——**一次重定向需要两份下载额度**。

**许可用量**：查询 3 次（3/10，含上一条 permit 的 1 次），下载 1 次（1/1）。
剩余：查询 7 次、下载 **0 次**。本轮到此为止，不再发起任何上游请求。

#### 13.13.3 顺带暴露并修掉的三个问题

1. **本地门禁中断被写成「上游失败」**。宿主要停时门禁撤销，正在飞的查询抛
   `PROVIDER_GATE_REVOKED`；`mapProviderError` 把它判成不可重试，`settleCallFailure`
   于是把调用写成 `failed`——但上游作业明明还在。这等于把本地动作谎报成供应商结论，
   而且正好毁掉「按同一任务号重取」的唯一线索。
   已在 `handleQueryFailure` 加分支：**有 `provider_job_id` 且错误码属于本地门禁时**，
   走 `deferCall` 保留 `accepted`，不再 `settleCallFailure`。
2. **恢复入口原先只认 `accepted`**，遇到上面这种被误判的 `failed` 就无路可走。现在
   `taskResume` 允许把「本地原因失败」的调用重新开回 `accepted`，判据是错误码白名单：
   `PROVIDER_GATE_{REVOKED,CLOSED,DRAINING,ABORTED}` 与 `RESULT_FETCH_*`；
   上游判死的失败码（如 `PROVIDER_REJECTED`）**一律不开**，否则等于把供应商结论涂成本地抖动。
   重开用乐观并发（`status = 'failed'` 且 `last_error_code` 同时匹配）且**不碰 `provider_job_id`**。
3. **额度中断被记成抓取失败**。下载在第二跳被额度挡住时，抓到的错误是策略错误，
   `downloadFailureCode()` 只认 `RESULT_FETCH_*`，于是落库成笼统的 `RESULT_FETCH_FAILED`，
   让人误判成「网络抖动」。现在这种情形写 `TRIAL_DOWNLOAD_BUDGET_BLOCKED`，一眼能看出
   不是抓取层的问题。

#### 13.13.4 本轮自己的两次失误（记下来，避免复发）

- **观察代码越权**：我给恢复运行器写的监控语句 join 了 `trial_dispatch_log`，
  而 Worker 角色对这张表**只有 INSERT、没有 SELECT**（`SET LOCAL ROLE` 可复现 42501）。
  监控查询抛出后被我的脚本当成运行失败，随即停掉 Worker，于是门禁在查询途中撤销——
  问题 1 就是这么被触发的。已改为只读 `generation_tasks`；「Worker 不能读回派发日志」
  这条边界没有被放宽。
- **角色名推导错**：受控库里 slug 是 `ci_<hex>`，角色叫 `pt_local_worker_ci_<hex>`，
  我按 `pt_local_worker_<hex>` 比对导致合法连接被拒；改为按库名剥 `pt_local_auth_` 得到 `ci_<hex>`，
  资产目录仍用去掉 `ci_` 的 hex。

#### 13.13.5 新入口：`scripts/resume-trial-worker.js`

`dev:real-trial` 在受控模式下强制**新建随机库**（`CONTROLLED_IMAGE_FRESH_TARGET_REQUIRED`），
而恢复必须接上原库里的任务号。没有去改那条护栏，而是新增一个运行器：复用同一个隔离库、
`fork` **同一个** `local-real-image-worker.js`（装配代码只有一份），自己不派发任何请求。
它强制三件事：库名必须是 `pt_local_auth_ci_<12hex>`、地址必须是 loopback:5433、
连接角色必须是该库的 `pt_local_worker_*`。

#### 13.13.6 回归

`taskResume` 15/15（新增「本地原因开回 accepted」「上游判死不开回」「并发改动回滚」）；
`taskExecutor` 34/34（新增「门禁中断保留 accepted」「额度中断写 `TRIAL_DOWNLOAD_BUDGET_BLOCKED`」）；
全量 `npm test` **1088 项 / 1086 通过 / 2 跳过 / 0 失败**；改动文件 eslint 0 问题。

#### 13.13.7 下一步的两个硬约束（都需要用户决定）

1. **下载额度**：结果地址至少一跳重定向，`1 次下载`在结构上不可能完成取回。
   继续需要 `0 提交 / ≤2 查询 / 2 下载`（若第二跳仍重定向则要 3）。
2. **任务尝试次数已用尽**：该任务 `attempts = 3 / max_attempts = 3`，
   而现有恢复入口明确拒绝「尝试次数已用尽」的任务（`RESUME_ATTEMPTS_EXHAUSTED`）。
   要么允许对这一行提高上限（数据变更），要么让恢复入口对「本地原因失败」不占用任务尝试次数——
   后者更符合语义（尝试次数是给上游重试用的预算，不该被本地抓取重试吃掉），但属于规则变更，
   需要明确授权后再动。

本轮 0 次提交、未读凭据内容、未请求 `GET /v1/models`、未放宽任何数据库权限。

### 13.14 补记（2026-11-24 12:30）：第 6 次真实试跑暴露"放弃不留终态"，四个缺陷一次修掉

#### 13.14.1 本轮实际发生的事

许可 `1 提交 / 20 查询 / 2 下载`（我提出 1 次下载在结构上不够，用户改批 2 次），
permit `trial-2026-11-24-5`，新库 `pt_local_auth_ci_1099b921c9b1`，提示词改为「孙悟空大战高达」。

派发账：`submit=1`（`imgtask_3522dfdfcc609fa602ecac733cd94b5ecb544d32`）、`query=11`、`download=2`，
共 14 次，集中在 04:04:16–04:05:05；`assets = 0`。

与第 5 次的关键差别：**两次下载都发出去了**，而且 `provider_calls.last_error_code` 仍是 `null`
——说明 `deferCall` 没被触发，抓取层没有报错。卡点在 `finalizeSuccess` 的落库段。

#### 13.14.2 现象链（这次是可复现的完整链条）

1. 04:05:05 下载完成，进入 `finalizeSuccess`；此后 `provider_calls` / `generation_tasks` 都没有新的业务写入。
2. 04:05–04:07 心跳一直成功（任务租约持续续期），说明这期间**没有长期持有任务行锁**。
3. 04:07:56 之后心跳不再续；04:08:56 租约到期，同一个 Worker 的下一轮领取拿到该任务。
4. 领取后撞上 `TRIAL_HISTORICAL_CALL_FORBIDDEN`（调用记录还是 `accepted` 且带供应商任务号），
   任务落 `failed`、`attempts` 2/3 —— **`last_error` 只剩护栏码，真正的放弃原因被覆盖**。
5. 用 `process._debugProcess` 附加 inspector 取证：暂停栈只有 `processTimers`，
   活跃句柄仅 1 个 `Pipe`、`pending request = 0` ⇒ 事件循环空闲，既没有 socket 也没有 timer 在等。

#### 13.14.3 四个缺陷与修法

| 缺陷 | 修法 |
| --- | --- |
| 执行段没有墙钟上限，卡住只能等心跳失败兜底 | `createWorker` 新增 `executeTimeoutMs`（默认 180s，0 关闭）；到点走正常取消通道 |
| 处理器不响应取消时任务永久停在 `running` | 新增 `taskQueue.abandonTask()`：按租约令牌把任务写成 `failed`，**不要求租约未过期** |
| 放弃走的是主池，而主池往往正是卡住的原因 | `startWorker` 懒建一条 `max=1` 的旁路池，只在放弃时用；正常路径不额外建连接 |
| 取消路径没有任何诊断，护栏码还会覆盖根因 | `localCancelDiagnostic()`（受 `PAINTTRACK_LOCAL_DIAGNOSTICS=1` 控制，脱敏）；`failTask` 新增 `preservePreviousError`，历史调用护栏置位 |

错误码映射刻意只覆盖三种原因：`heartbeat-error → WORKER_HEARTBEAT_LOST`、
`execute-timeout → WORKER_EXECUTE_TIMEOUT`、`stopped → WORKER_STOPPED`。
**`lease-lost` 不在内**：租约已经被别人接管，写入权不属于本 Worker，绝不能覆盖别人的状态。

`abandonTask` 用 `last_error = COALESCE(last_error, $code)`：已经有根因时不覆盖。

#### 13.14.4 真实验证（隔离库，事务内回滚，0 次上游请求）

用 Worker 最小权限角色 `pt_local_worker_ci_1099b921c9b1` 在 `pt_local_auth_ci_1099b921c9b1` 上跑生产模块：

- 目标任务当前是 `failed`：`abandonTask` 返回 `null`，无 `42501` ⇒ 列权限够，且**不会覆盖已终结的任务**；
- 事务内把任务摆回 `running` 并持租约后调用：写入 `status=failed / last_error=WORKER_EXECUTE_TIMEOUT`、
  `lease_token=null`、`lease_expires_at=null`、`completed_at` 补上；
- 同一租约再写一次返回 `null`（幂等，不重复写）；
- 全部 `ROLLBACK`，事后核对任务仍是 `failed / TRIAL_HISTORICAL_CALL_FORBIDDEN / attempts=2`、派发日志仍 14 行。

#### 13.14.5 回归

全量 `npm test`：**1096 / 1094 通过 / 2 跳过 / 0 失败**；改动文件 eslint 0。
新增用例：`abandonTask` 写入/拒绝覆盖/failTask 保留旧错误（`taskQueue.test.js` 4 条）、
处理器卡死落终态/执行超时/租约丢失不写/放弃失败不阻断（`worker.test.js` 4 条）、
护栏错误携带 `preservePreviousError`（`taskExecutor.test.js`）。

#### 13.14.6 尚未解决

- **卡死 172 秒的具体位置仍未定**：心跳正常续期说明不是长期持锁；`pool.connect()` 有 3s 超时，
  也不该挂这么久。本轮只保证"卡住必然留终态 + 有诊断"，没有证明根因。
- 下次复现时优先看 `LOCAL_WORKER_CANCEL`/`LOCAL_TASK_FAILURE` 两行诊断（本轮启动器**已经**给 Worker
  设了 `PAINTTRACK_LOCAL_DIAGNOSTICS=1`，但取消路径此前完全不打印，所以什么都没看到）。
- 该任务 `attempts=2/3`，供应商侧仍持有 `imgtask_3522…`；恢复取图需要**先修完再跑**，且要新一轮许可。

本轮 0 次越权请求、未读凭据内容、未请求 `GET /v1/models`、未放宽任何数据库权限。

### 13.15 补记（2026-11-24 12:40）：付费作业已取回，顺带补上"过期租约挡住恢复"的缺口

#### 13.15.1 许可与用量

用户许可 **0 提交 / 2 查询 / 2 下载**（最初给的是 0/1/2，我说明"终态轮询一次要吃两个查询派发"后改批 2）。
permit `trial-2026-11-24-6`，复用库 `pt_local_auth_ci_1099b921c9b1`，任务 `a3f7200b-…`。

实际：`submit=0`、`query=2/2`、`download=2/2`，**额度正好用满，没有一次多余派发**。

#### 13.15.2 为什么 1 次查询结构上不够

`myvignaImageProvider.query()` 在上游返回终态成功时会**连续发两个 GET**：
先 `GET /v1/images/tasks/{id}` 取状态，再 `GET /v1/images/tasks/{id}/result` 取结果地址，
两次都各自调用 `beforeRequest` 核销一次查询额度。上一轮日志就是这个形状（`query 10` 与 `query 11` 相隔 376ms）。

**规则沉淀**：恢复一个"上游已经成功"的作业，最小额度是 `2 查询 + 2 下载`（下载仍按逐跳）。

#### 13.15.3 新发现的缺陷：过期租约把可恢复的作业判成"正在被别的 Worker 持有"

`requeueTaskForResume` 原先只判断 `call.worker_id !== null` 就抛 `CALL_IN_FLIGHT`。
而第 6 次试跑的任务是被**护栏**判失败的：调用记录停在上一任 Worker 的 `accepted` 上，
`worker_id='worker-4904'`、`lease_token` 都在，但租约在 04:09:56 就过期了。
这条付费作业因此被永久判成"有人在跑"，恢复入口实际上打不开。

修法（`lib/server/worker/taskResume.js`）：

| 点 | 改法 |
| --- | --- |
| 放行条件 | `SELECT` 补 `lease_expires_at`；租约到期后不再视为"被持有" |
| 状态不明 | `lease_expires_at` 为空时仍按"有人持有"拒绝——宁可不恢复，也不抢跑 |
| 清理 | 新增释放语句：清 `worker_id/lease_token/lease_expires_at`、`available_at=now()` |
| 并发安全 | 释放语句自带 `lease_expires_at <= now()` 条件，期间被续租就更新 0 行并回滚 |
| 顺序 | 释放必须在任务回队列**之前**，否则 Worker 认领时会看到"还挂在别人名下" |

`resume-trial-task.js` 增加 `released_lease=<worker>@<时间>` 一行输出，避免读者误以为这条调用一直无人持有。

#### 13.15.4 实跑结果

`RESUME_PLAN → RESUME_WORKER_READY → RESUME_RESULT status=succeeded asset=a56500ae-…`，
全程约 10 秒，`TRIAL_POLICY_SNAPSHOT` 收尾为 `used={submit:0,query:2,download:2}`。

| 项 | 结果 |
| --- | --- |
| 任务 | `succeeded`，`attempts=3/3`（恢复占用了最后一次尝试），`last_error=null` |
| 调用 | `succeeded`，保留 `imgtask_3522dfdf…`，`recovery_attempts=2`，租约已清 |
| 资产 | `a56500ae-dcb9-4dbb-b698-325fca5454f0`，`image/png`，**3 084 796 字节**，`status=ready` |
| 文件 | `.local-assets/controlled-1099b921c9b1/users/…/assets/a56500ae-…`，与库内 size 一致 |
| 校验 | PNG magic `89504e470d0a1a0a`，**1254×1254**，`sha256=681066596d43c65d…` |
| 内容 | 人工看图确认：孙悟空（金甲、紧箍、金箍棒）大战高达（红蓝白机体、盾牌），城市废墟背景 |

#### 13.15.5 关于那 170 秒：仍未定论，但排除了"慢下载"

同一条路径这次 **10 秒内**跑完，同尺寸（约 2.9 MB）结果文件正常取回。
所以上一轮 04:05:06–04:07:56 的空转**不是** CDN 传输慢。
其余推断（事务内锁等待、连接池排队）都没有证据支撑，仍按"未定论"记录。
兜底手段已在 §13.14 就位：`executeTimeoutMs` 墙钟、`abandonTask` 落终态、`LOCAL_WORKER_CANCEL` 诊断。

#### 13.15.6 回归

`tests/taskResume.test.js` 19/19 通过（新增 4 条：过期租约放行并清理、租约有效拒绝、
到期时间未知按持有处理、释放时行被改动则回滚）；改动文件 eslint 0。
本轮 0 次越权请求（提交 0、查询 2/2、下载 2/2 全在许可内），未读凭据内容、未请求 `GET /v1/models`、未放宽任何数据库权限。

### 13.16 补记（2026-11-24 12:48）：交叉对账第一次跑真实样本，立刻抓到工具自身的假告警

#### 13.16.1 触发

恢复取回后，这个库同时具备三样东西：真实派发日志、真实许可编号、真实 `provider_calls` 结局。
此前文档里一直挂着的缺口"交叉对账**尚无真实业务样本**"因此可以关闭。全程只读、0 次上游请求。

#### 13.16.2 第一次跑就暴露缺陷

`--permit trial-2026-11-24-5` 报 `[warning] ORPHAN_DISPATCH: 有 14 行派发但无对应调用记录`，
可那条调用的真实状态是 `succeeded` 且保留着 `imgtask_3522…`。同一任务用 `--task` 跑却完全正常。

根因在 CLI 取数段：`dispatch.rows.map((row) => row.taskId)`。pg 返回的列名是 snake_case `task_id`，
所以拿到的是 `undefined`，`taskIds` 恒为空，`CALLS_SQL` 也就没执行。
`--task` 模式之所以没露馅，是因为下面一行把显式任务号补进了数组，掩盖了这个空数组。

**教训**：这条 ORPHAN 只会在 permit 视图出现，而 permit 视图正是核对"许可次数 vs 实际派发"的入口——
换句话说，工具的核心用途恰好被这个 bug 打瞎，且表现为"看起来有结论"的假告警，不是崩溃。

#### 13.16.3 修法与验证

抽出纯函数 `collectTaskIds(rows, taskId)`（同时修掉 `--task` 补号时序），并导出以便测试。
新增 `tests/reconcileTrialDispatchCli.test.js` 4 条，其中一条专门守住"列名写成 camelCase 必须拿到空数组"。

真实样本复跑：

| permit | 派发 | 调用 | 判定 |
| --- | --- | --- | --- |
| `trial-2026-11-24-5` | submit 1 / query 11 / download 2 | `#1=succeeded` | consistent，无发现 |
| `trial-2026-11-24-6` | submit 0 / query 2 / download 2 | `#1=succeeded` | consistent，无发现 |

两轮数字与当次许可逐一对应，**这是第一次用真实业务数据验证"派发日志能还原实际请求次数"**。

#### 13.16.4 仍然存在的盲区（不变）

- 末尾被截断的派发无法发现（许可次数不落库，没有外部期望值）；
- permit 视图看不到"有调用却零派发"的任务（`provider_calls` 没有 permit 字段），需按 `--task` 补；
- 不判断"是否超发"。

回归：全量 **1104 / 1102 通过 / 2 跳过 / 0 失败**，改动文件 eslint 0。

### 13.17 补记（2026-11-24 13:05）：把"170 秒"变成可观测，而不是变成一个数字

#### 13.17.1 要解决的问题

第 6 次试跑在下载完成到落库之间空了约 170 秒，事后只能靠租约倒推，查不出卡在哪一句。
用户的反对意见很关键：**"这个要写死吗，万一下次不是 170 秒了怎么办"** ——
把观测值当阈值，下一次（3 秒或 900 秒）必然误判。因此不引入任何"以故障时长命名"的常量。

#### 13.17.2 三件事，三个不同的依据

| 机制 | 作用 | 取值与依据 |
| --- | --- | --- |
| 阶段秒表 `phaseTimer.js` | 记录"到了哪一段" | **无阈值**：只有 `phase/at/deltaMs/totalMs` |
| 执行墙钟 `executeTimeoutMs` | 兜底"处理永不返回" | 默认 `600_000`，依据是**最慢的合法作业**（视频单条按 5 分钟估）+ 余量；环境变量可改 |
| 数据库语句/锁超时 | 兜底"语句永不返回" | `statement_timeout=15s`、`lock_timeout=5s`，依据是**单条业务语句的正常耗时**（毫秒级） |

三者都不引用 170。秒表里也没有任何比较分支——1 毫秒和 1 小时走完全相同的代码路径。

#### 13.17.3 秒表埋在哪些点

`finalizeSuccess` 内：`fetch_start` / `fetch_done`（或 `fetch_failed`）→ `db_checkout_start` / `db_checkout_done`
→ `tx_begin` → `row_lock_start` / `row_lock_done` → `archive_start` / `archive_done` → `commit_start` / `commit_done`。

时钟挂在 `ctx.phaseTimer` 上而不是多传一个参数：提交路径与轮询路径都会走到 `finalizeSuccess`，
多一个形参就多一处漏传的机会（这次实现中确实漏了一次，被测试当场抓住）。
输出受 `PAINTTRACK_LOCAL_DIAGNOSTICS=1` 且非生产环境控制，明细值沿用既有脱敏规则（URL/连接串一律替换）。
`scripts/resume-trial-worker.js` 显式开启该开关——恢复窗口正是最需要看时段的时候。

#### 13.17.4 真实验证（隔离库、只读、0 次上游请求）

用 Worker 最小权限角色 `pt_local_worker_ci_1099b921c9b1`，按 `startWorker` 同样的参数建连接：

- `SHOW statement_timeout` → `15s`，`SHOW lock_timeout` → `1s`（探针把锁超时临时设成 1 秒）——
  证明参数**真的发到了服务器**，不只是写在一个对象里；
- 会话 A 只 `SELECT … FOR UPDATE` 持锁（不写），会话 B 等同一行：
  **1023 ms 后以 `55P03`（锁超时取消语句）失败**，而不是无限等。

这就是对第 6 次事故的直接反制：那次如果是行锁等待，现在会在 5 秒内报 `55P03`，
日志里还能顺着 `pg_stat_activity.wait_event` 看到是谁挡的。

#### 13.17.5 回归与未验证

`tests/phaseTimer.test.js` 7 条（关闭不输出、字段齐全、1ms/170s/1h 同路径、非法阶段名抛错、明细脱敏截断）、
`tests/workerTimeouts.test.js` 5 条（默认值、环境变量覆盖、非法值拒绝启动、`lock_timeout < statement_timeout`、覆盖顺序）、
`taskExecutor` 新增 2 条（注入秒表后事务边界齐全、不注入时行为不变）。

全量 **1118 / 1116 通过 / 2 跳过 / 0 失败**，改动文件 eslint 0。

**未验证**：秒表尚未在真实上游轮次里产生过输出（下一轮真实跑才会看到真实的 `LOCAL_TASK_PHASE` 序列）；
`55P03` 只证明"等锁会被打断"，没有证明第 6 次那次停滞就是等锁。

#### 13.17.6 补记（2026-11-24 15:50）：秒表在真实档**从未生效**——开关根本没进子进程

第 8 次真实轮次（许可 `1/12/2`，permit `trial-2026-11-24-7`，提示词「林黛玉倒拔垂杨柳」，库 `pt_local_auth_ci_b4aae8575fe9`）
启动后终端**一行 `LOCAL_TASK_PHASE` 都没有**，任务却正常出图、`GET /api/assets/746eb792-…/content 200`。
排查结论不是"没打点"，而是**打点被关掉了**：

- `taskExecutor` 的 `createPhaseTimer({ taskId })` 走默认 `enabled = diagnosticsEnabled()`，
  即只看 `process.env.PAINTTRACK_LOCAL_DIAGNOSTICS === '1'` 且非 production；
- 受控档 worker 由 `spawn()` 拉起，env 只由 `copySystemEnvironment()`（系统变量白名单，12 个键）
  + `controlledImageEnvironment()` + 试跑参数拼成，**白名单里没有 `PAINTTRACK_LOCAL_DIAGNOSTICS`**，
  `controlledImageEnvironment()` 也没设它；
- 因此在父终端 `set PAINTTRACK_LOCAL_DIAGNOSTICS=1` 也没用——它进不了子进程。
  于是 `phases` 恒为 noop，`mark()` 全部空转。

这也把第 6 次事故的"什么都没看到"解释清楚了一层：**不只是取消路径当时不打印，而是所有真实档轮次里
这个开关从来没有到达过 Worker**。§13.17 声称"已打点"，实际是**假绿**——单元测试注入的是显式
`enabled: true` 的秒表，覆盖不到"启动器是否真的把开关传下去"。

**修法**：`controlledImageEnvironment()` 显式置 `PAINTTRACK_LOCAL_DIAGNOSTICS: '1'`（与
`createWorkerEnvironment()` 对本地 Worker 的既有做法一致），受控档 Next 与 Worker 同源继承。
新增测试断言两件事：①`{}`/`{real:true}` 两种档位都带该变量；②`diagnosticsEnabled({...env, NODE_ENV:'development'}) === true`
（判定函数才是真正决定打不打的那一环），另断言父进程传 `'0'` 也会被启动器覆盖成 `'1'`。

**口径**：本轮的真实耗时**不可事后补采**——秒表在该进程里根本没运行，额度（`1/12/2`）已按当次许可用掉，
不因"想再看一次"而重跑；下一轮真实调用才会第一次真正产出 `LOCAL_TASK_PHASE`。
回归：`localRegistrationLauncher` 21/21，全量 **1132 / 1130 通过 / 2 跳过 / 0 失败**，改动两文件 eslint 0；0 次额外上游请求。

### 13.18 补记（2026-11-24 13:40）：把"人工恢复"从"自动重试预算"里拆出来（0035）

#### 13.18.1 决策来由

用户问"这个占用次数指的是什么次数"。查代码后确认：`generation_tasks.attempts` 的唯一加一点是
Worker **领取任务**（`taskQueue.js` 的 `attempts = attempts + 1`），不是上游调用次数、也不是失败次数。
而恢复（`failed → queued`）本身不改 attempts，但恢复后必然重新被领取，于是必然又加一。

实证：第 6 次试跑 attempts 走 1（卡死）→ 2（撞护栏）→ 恢复 → 3（取回成功），
**一次与上游无关的本地故障吃掉整个重试预算**。用户选择方案 B（独立 `resume_count`）。

#### 13.18.2 语义（写进代码注释，不只写在文档里）

| 概念 | 定义 |
| --- | --- |
| 自动预算 | `attempts - resume_count`，与 `max_attempts` 比较 |
| 人工恢复 | 每次 `resume_count + 1`，把执行额度上限抬高 1 |
| 恢复上界 | `resume_count <= max_attempts`（数据库 CHECK 兜底），即人工介入最多把额度翻一倍 |

最坏路径：max=3、resume=3 时共 6 次执行，之后 `RESUME_BUDGET_EXHAUSTED` 拒绝，
**不可能变成无限重试**——这条约束不依赖任何进程内的计数器，而是写死在 CHECK 里。

#### 13.18.3 迁移 0035

`0035_resume_count.sql`：加列（`integer NOT NULL DEFAULT 0`）、重建
`generation_tasks_attempt_limit_check`（`attempts <= max_attempts + resume_count`）、
新增 `generation_tasks_resume_count_check`（`>= 0 AND <= max_attempts`）。

**一处需要如实记下的操作失误**：`drizzle-kit generate` 按 journal 下标命名，生成的是
`0034_resume_count.sql`，并且**覆盖了**已有的 `drizzle/meta/0034_snapshot.json`
（即 `0034_trial_dispatch_task_id` 的 snapshot）。处理方式：

1. 把 SQL 改名为 `0035_resume_count.sql`，journal 的 `tag` 同步改为 `0035_resume_count`（idx 34 不变）；
2. 当前 snapshot 内容（含 resume_count）另存为 `0035_snapshot.json`，id/prevId 重新成链；
3. **反向重建** `0034_snapshot.json`：从最新态删掉 `resume_count` 列、删掉 `resume_count_check`、
   把 `attempt_limit_check` 的值还原为旧定义。

被覆盖的是 snapshot 文件本身（不是已应用的迁移），重建后的 0034 snapshot 与
"0033 + task_id 列"的应然状态一致，`databaseLifecycle` 的链校验（prevId 指向前驱、与 schema 生成结果一致）通过。
但原文件的 id 已不可恢复，这一点不该被"测试绿了"掩盖。

#### 13.18.4 代码改动

| 位置 | 改动 |
| --- | --- |
| `taskQueue.recoverExpiredTasks` | 4 处预算判断改为 `attempts - resume_count`（状态、可重试时间、错误码、完成时间） |
| `taskQueue.failTask` | `giveUp` 改为 `attempts - resume_count >= max_attempts` |
| `taskQueue.claimNextTask` | 领取条件加 `attempts - resume_count < max_attempts`（防御：预算已尽的 queued 行不该被领走） |
| `taskResume` | 校验从 `attempts >= max_attempts` 改为 `resume_count >= max_attempts`；UPDATE 加 `resume_count = resume_count + 1`；结论多一个 `resumeCount` |
| `taskResume` 错误码 | `RESUME_ATTEMPTS_EXHAUSTED` → `RESUME_BUDGET_EXHAUSTED`（**旧码不再产生**） |
| `resume-trial-task.js` | 输出多一行 `resume_count=` |

`claimNextTask` 那条防御条件不是装饰：若没有它，预算已尽的 queued 行会被领走，
`attempts + 1` 直接撞 CHECK 上界，表现为"领取时写入报错"而不是"这行本来就不该被领"。

#### 13.18.5 真实证据（隔离库 `pt_local_auth_ci_1099b921c9b1`）

迁移用 `pt_local_migrate_ci_…` 身份经 `migrateDatabase` 应用（不是手灌 SQL）：

```
COLUMN {"data_type":"integer","column_default":"0","is_nullable":"NO"}
CHECK attempt_limit => CHECK ((attempts <= (max_attempts + resume_count)))
CHECK resume_count  => CHECK (((resume_count >= 0) AND (resume_count <= max_attempts)))
```

行为验证（事务内执行、全部回滚，目标行 `attempts=3 / max_attempts=3 / resume_count=0`）：

| 用例 | 结果 |
| --- | --- |
| `attempts = max+1`，`resume_count=0` | **拒绝 23514**（attempt_limit） |
| 先置 `resume_count=1`，再 `attempts = max+1` | **允许** —— 证明恢复确实抬高了一次额度 |
| `resume_count = max+1` | **拒绝 23514**（resume_count_check） |
| 回滚后复查 | 行仍是 `succeeded / 3 / 3 / 0`，未被改动 |

权限验证（以 `pt_local_worker_ci_…` 身份）：

- `resume_count` 的列级权限只有 `SELECT`（表级 SELECT 展开），**没有 UPDATE**；
- 领取查询、`attempts - resume_count >= max_attempts` 表达式、带该表达式的 UPDATE 都执行成功；
- `UPDATE generation_tasks SET resume_count = resume_count + 1` → **42501**。
  Worker 不能给自己加恢复额度，恢复只能由运维身份执行——这与"人工介入"的定义一致。

#### 13.18.6 真实 PG 验收暴露两处过时夹具（已修）

`npm run test:db:local` 第一次跑就失败，两处都不是新缺陷而是夹具落后于实现：

1. **Worker 列级权限清单**：新增 `generation_tasks.resume_count` 后，表级 SELECT 把它展开出来，
   期望清单没列它 → `extra`。补进 `accept-database-local.js` 的期望列。
2. **非协作停止的任务状态**：夹具仍期望任务停在 `running`。但 §13.14 已经改成"放弃必须留终态"，
   所以 uncooperative 现在应当落 `failed / WORKER_STOPPED`。夹具改为按模式分支：
   cooperative 仍期望 `running`（不写终态、随后过期重领 attempts=2），
   uncooperative 期望 `failed` + 租约清空 + `completed_at` 非空。
   末尾全局断言也从"只剩 succeeded"收紧为"无残留租约 + 终态只允许 succeeded/failed +
   唯一的 failed 必须来自 `WORKER_STOPPED`"。

**实际跑了四轮才通过**，每轮各暴露一处夹具落后：

| 轮次 | 失败点 | 原因 |
| --- | --- | --- |
| 1 | 列级权限清单 | 缺 `generation_tasks.resume_count` |
| 2 | 非协作停止期望 `running` | 夹具未跟上 §13.14 的"放弃留终态" |
| 3 | 末尾全局断言 | 仍要求"只剩 succeeded"，与第 2 轮的有意 `failed` 冲突 |
| 4 | `{"status":"passed"}` | — |

第 2 轮那条尤其值得记：§13.14 把"非协作停止"改成落 `failed` 之后，
**真库验收一次都没跑过**，所以这个行为变更长期只有单测背书。

#### 13.18.7 回归

全量 `npm test`：**1121 / 1119 通过 / 2 跳过 / 0 失败**；改动文件 eslint 0。
`taskResume` 20 条（原"拒绝尝试次数已用尽"改为"执行次数已用尽仍允许恢复"+"恢复次数达上限后拒绝"）、
`taskQueue` 21 条（新增"failTask 用预算表达式判断放弃"、"领取跳过预算已尽的行"）、
`databaseLifecycle` 补 0035 的安全扩展登记与 CHECK 条数（13 → 14）。

#### 13.18.8 遗留

- 三次 `test:db:local` 留下 3 个验收库（2 次失败 + 1 次成功）与配套角色，**未清理**，
  等用户决定是否按既有流程删除（删前会先 dump）。
- 旧错误码 `RESUME_ATTEMPTS_EXHAUSTED` 仍出现在本文件 §13.x 与 HANDOFF 的历史记录里，
  那是当时的事实，不回改；以本节为分界。
- 恢复入口目前仍用管理员/迁移身份连接（`--database-url`）。若将来收窄到专用恢复角色，
  需要补 `generation_tasks.resume_count` 的 UPDATE 授权，并同步验收夹具。

### 13.19 补记（2026-11-24 13:40）：验收库清理与"库删了、owner 角色还在"的固疾

**先纠正 13.18.8 的一个数字**：`test:db:local` 留下的不是 3 个验收库，实际是 **5 个**
（`mwu0zah8_8c526d` 上上轮成功、`mwu8i6sp_4d9530` 本轮成功、`mwu8dmcf_ada8c6` /
`mwu8eccn_512bd9` / `mwu8gspf_4b7f78` 三次失败轮）。"3 个"是按"三次运行"记的，跑失败的轮次
也会留下库，所以次数不等于库数。

#### 13.19.1 删除（用户 13:36 批准）

| 项 | 结果 |
|---|---|
| 删除的库 | 4 个（43 MB），保留 `mwu8i6sp_4d9530` 作成功样本 |
| 删除的后缀角色 | 20 个（5 类 × 4 库） |
| 删除的 owner 角色 | 8 个（4 对，删前 `pg_shdepend` 确认 owns=0） |
| 备份 | `pg_dump -Fc` → 仓库外 `C:/tmp/painttrack-dbarchive-20261124/`，每个 399 条目 / 25 个 TABLE DATA |

先 dump、再 `pg_restore --list` 复核、最后才 DROP。保留库复验：`assets=22`、
`succeeded 17 / cancelled 7 / failed 3 / queued 2`。

#### 13.19.2 固疾：脚本从来不处理 owner 角色

`pt_ledger_owner_<md5前16>` 与 `pt_admin_models_owner_<md5前16>` 由**库名的 md5** 派生
（`lib/server/db/migrate.js`），不是从随机后缀推导，所以早期的清理脚本压根没覆盖它们。
库一删，这两个 NOLOGIN 角色就成了没有任何引用、也不占权限的僵尸——不会有任何报错，
只会一直堆积。本次实测残留 **18 个（9 对）**，最早的库名连 `.workbuddy` 报告都查不到了。

**修法（不是一次性脚本）**：

- 按库清理时直接调 `ledgerOwnerRole(database)` / `adminModelsOwnerRole(database)` 追加到角色清单，
  排序放在 `DROP DATABASE` 之后（它们拥有库内对象，库还在时 DROP ROLE 必撞 2BP01）。命名规则只有
  一个来源，不在脚本里重写一遍 md5。
- 新增 `--owner-role <hash>` 模式，专门处理"库名已不可考"的孤儿：只接受 16 位小写十六进制哈希，
  并强制两条前置判据 —— ① 该哈希不对应任何现存库（否则说明还在用，整组跳过 `kept_in_use_by_live_database`）；
  ② 角色 `owns=0` 且无双向成员关系（否则 `kept_dependencies` 并标 `partial`）。不猜、不强删。
- 本次真实执行：9 对全部 `cleaned`，18 个角色 `dropped`；`pt_` 角色 61 → 43，
  剩余 7 对 owner 角色与 7 个现存库一一对应，未误伤。

#### 13.19.3 回归

`node --test tests/acceptanceCleanup.test.js` **10/10**（原 6 项，新增 4 项：哈希白名单与 lib 命名一致性、
孤儿清理成功、活库占用跳过、有依赖保留）；`acceptanceCleanup + databaseLifecycle` 合计 **22/22**；
改动两个文件 eslint 0。

#### 13.19.4 未动

- 5 个 `pt_local_auth_ci_*` 库：受控宿主的真实试跑库，`ci_1099b921c9b1` 存着第 6 次试跑 `succeeded`
  的任务与资产，删除等于销毁真实证据，需单独授权。
- 固定库 `pt_local_auth_000000000000`、`painttrack_dev`、`painttrack_test`：不在任何清理白名单内。

### 13.20 补记（2026-11-24 15:58）：Ctrl+C 会杀掉子进程，`phase=stop` 快照从未有机会打印

#### 13.20.1 现象

第 8 次真实轮次（许可 `1/12/2`、permit `trial-2026-11-24-7`、库 `pt_local_auth_ci_b4aae8575fe9`）
出图成功，用户确认画面内容为「林黛玉倒拔垂杨柳」，`GET /api/assets/746eb792-…/content 200`。
但终端里**只有 `TRIAL_POLICY_SNAPSHOT {"phase":"start", used:{0,0,0}}`，没有 `phase=stop`**，
于是"这一轮到底用了几次 submit/query/download"没有任何本地记录。

#### 13.20.2 根因：信号送达范围，而不是收尾代码

- 两个受控 Worker 都由启动器 `spawn(process.execPath, [...], { stdio: ['ignore','inherit','inherit','ipc'] })` 拉起，
  **继承同一个控制台**；Windows 的 Ctrl+C 以 `CTRL_C_EVENT` 送达**同一进程组的所有进程**。
- Worker 只处理了 IPC：`process.on('message', …)` 与 `process.once('disconnect', stop)`，
  **没有接管 SIGINT**。于是子进程按 Node 默认行为当场退出，`bootstrapWorker()` 之后的
  `finally { writePolicySnapshot('stop'); … }` 一行都没跑。
- 父进程那边确实做了体面停止（`send('real-image-stop')` + 8 秒后 `SIGKILL` 兜底），
  但信号早已先把子进程杀掉，IPC 停止消息无人接收。
- 第 8 轮之前所有轮次同样如此，只是当时关注点在阶段秒表，没注意到 `stop` 行缺失。

**为什么不能事后从库里补读**：`trial_dispatch_log` 的行确实在库里，但这个库是 `--fresh` 一次性库，
五个业务角色的口令由 `createLocalSecrets()` 随机生成、**只存在于宿主进程内存**（脚本明确"不打印凭据"），
宿主一停就无法再连。所以"当次许可用了几次"只能靠终端那行快照，缺了就是缺了。

#### 13.20.3 修法

1. `lib/server/worker/stopSignals.js`：`registerStopSignals(target, stop, { signals })`
   把 SIGINT/SIGTERM 转成一次普通"请求停止"，**收到信号时立刻注销自身**——
   第一次 Ctrl+C 走正常收尾，第二次仍回落默认行为强制退出，收尾卡死时不会无法打断；
   返回 `dispose()` 供 `finally` 清理，不在进程上留残留监听。
2. 两个 Worker（`local-controlled-image-worker.js` / `local-real-image-worker.js`）同时接入，
   合成档与真实档不再有行为差异。
3. `trialRunPolicy.withPolicySnapshot(processor, writeSnapshot)`：**每个任务结算时**落一行
   `phase=task-settled` 计数，与 start/stop 共用同一前缀与同一份字段；写入失败被吞掉，
   绝不改写任务结果。这样即使终端被直接关掉、进程被 SIGKILL，`start` 之后仍有可用样本。

#### 13.20.4 回归与口径

新增 `tests/stopSignals.test.js` 5 条（只请求停止不退出、SIGTERM 同路径且只触发一次、
`dispose()` 幂等不留监听、可只接管指定信号、非法入参拒绝）；
`tests/trialRunPolicy.test.js` +4 条（结算即落计数、处理器抛错仍落计数且不吞原始错误、
计数写入失败不影响任务结果、入参校验）。

全量 **1141 / 1139 通过 / 2 跳过 / 0 失败**，改动文件 eslint 0，**0 次上游请求**。

**口径**：第 8 轮的实际用量**不可补采**，不因"想核对次数"重跑；下一轮真实调用才会第一次同时产出
`phase=start` / `phase=task-settled` / `phase=stop` 三类行。

### 13.21 补记（2026-11-24 16:10）：阶段秒表首次在真实上游出数，"170 秒"的本地嫌疑被毫秒级排除

#### 13.21.1 本轮事实

| 项目 | 值 |
|---|---|
| permit / 许可 | `trial-2026-11-24-8`，`1 提交 / 12 查询 / 2 下载` |
| 提示词 | 关公大战奥特曼 |
| 隔离库 | `pt_local_auth_ci_01b70fc660a2`（`--fresh`，一次性） |
| 任务 | `88bc7e2c-ac00-4181-b5de-dd27fad4008d` |
| 结果 | 页面成功；`task-settled` 与 `stop` 两行一致：`used {submit:1, query:9, download:2}`、`stopped:null` |
| 额度 | 提交 1/1、查询 9/12、下载 2/2——逐项在许可内，门禁全程未被触发 |

下载 2 次与"结果地址有重定向、逐跳各核销一次"的既有结论吻合，不是超额。

#### 13.21.2 时间去哪了

`totalMs` 是自处理器开始（路由选定之后）起的累计值，`deltaMs` 是距上一个打点的间隔：

| 打点 | deltaMs | totalMs |
|---|---|---|
| （`fetch_start`，用户未贴出，可由差值反推） | — | ≈37 105 |
| `fetch_done`（2 742 851 字节） | 6 191 | 43 296 |
| `db_checkout_start` | 1 | 43 297 |
| `db_checkout_done` | 0 | 43 297 |
| `tx_begin` | 0 | 43 297 |
| `archive_start`（同字节数） | 0 | 43 297 |
| `archive_done` | 14 | 43 311 |
| `row_lock_start` | 0 | 43 311 |
| `row_lock_done` | 2 | 43 313 |
| `commit_start` | 2 | 43 315 |
| `commit_done` | 1 | 43 316 |

- **本地写库收尾合计约 20 ms**（取连接 1 + 事务 0 + 归档 14 + 行锁 2 + 提交 1）；
- **结果抓取 6 191 ms / 2 742 851 字节 ≈ 443 KB/s**，偏慢但不是异常量级；
- 其余 ≈37.1 s 落在"提交 + 9 次轮询"的上游等待窗口。

#### 13.21.3 对第 6 次那 170 秒的意义

第 6 次的 170 秒此前只能列候选（等锁 / 慢下载 / 归档 / 连接池）。本轮把**本地段的量级问题直接否掉**：

- 五段本地操作加起来 20 ms，与 170 秒相差约四个数量级，**不可能**由"正常状态的本地收尾"产生；
- 慢下载也已被第 7 次（同路径 10 秒跑完）与本轮（2.6 MB / 6.2 s）两次实测压住；
- 剩余候选只剩两个：**上游等待**（生成未完成或适配器退避重试），或**第 6 次当时归档仍在事务内、且持着任务行锁的旧代码路径**——那条路径本轮之前已改掉（先归档再锁行），本轮 20 ms 的本地段正是改后形态。

**口径**：第 6 次当时没有任何阶段明细，上述仍是推断而非定论。按用户与文档约定，本项**就此关闭**，不再为"想坐实"消耗一次真实调用。

#### 13.21.4 顺带验证：Ctrl+C 收尾修复真实生效

按 §13.20 的修法，本轮在任务结算后按 `Ctrl+C`，终端正常打印 `TRIAL_POLICY_SNAPSHOT {"phase":"stop", … used:{submit:1, query:9, download:2}, "stopped":null}`。
这是 `registerStopSignals()` 的首个真实回归证据：信号被转成"请求停止"而不是让子进程当场退出，`finally` 里的收尾得以执行。
`phase=task-settled` 也在任务结算当刻留下了一行同口径计数，构成"结算即落账"的实证。

### 13.22 补记（2026-11-24 16:30）：视频档第一步——真实视频适配器（无上游调用）

#### 13.22.1 为什么先补它

按实施文档 `下一小步` 第 2 项（真实视频档受控试跑）开工。先查清一个前提：**受控视频档在仓库里
根本不存在**——只有 `lib/server/tasks/localImageTrialProfile.js`，适配器层没有任何视频操作，
`video.generate` 只在计价/计费约束（`0030`）里被识别。同时上游指南第 9 章写明视频必须用
**视频分组**的 Key，生图分组的 Key 调 `/v1/videos` 会返回 `503 No available channel`。
因此这一项不是"给个次数就能跑"，而是要先有档位与适配器。

#### 13.22.2 本次交付

新增 `lib/server/providers/myvignaVideoProvider.js`：

- 提交 `POST /v1/videos`，请求体 `{model, prompt, seconds, size, aspect_ratio}`；
  `durationMs` 必须能整除 1000（不把 7.5 秒静默四舍五入成 8 秒），并且落在配置区间内；
  **`fps` 不发送**——上游没有这个字段，帧率由上游模型决定，任务记录里的 fps 只用于计价模板与留痕；
- 轮询 `GET /v1/videos/{id}`；状态白名单来自指南（`queued`/`running`/`in_progress`/`processing`/
  `in_progress`），终态 `succeeded`/`failed`；**未列出的状态按协议违规失败关闭**，不当成"还在跑"；
- 成功后取 `GET /v1/videos/{id}/content`：该端点**需要同一把 Bearer**，而通用 `resultFetcher`
  按设计不携带任何凭据，所以由适配器自己取回字节并作为 `bytes` 返回（上限 50 MB，与
  `resultBoundary` 默认一致）。代价是这一跳在门禁里算一次 `query` 派发，因此**视频轮次的许可形状是
  "N 查询 / 0 下载"**，与生图（结果走 CDN 重定向、按 download 计）不同，这一点必须写进许可；
- 分组/Key 不匹配的 `503` 单独映射为**不可重试**的 `AUTH_CONFIGURATION`：这类错误重试只会重复烧额度。

顺带修掉一个共享缺陷：两个适配器的 `normalizePollAfterMs()` 都用 `Number(response.headers.get('retry-after'))`，
缺头时 `get()` 返回 `null`、`Number(null) === 0`，于是"上游没给建议间隔"被读成"立刻重试"。
改为显式区分"缺失"与"明确给 0"（生图侧原先被执行器的 `clampDelay` 下限掩盖，属潜伏缺陷）。

#### 13.22.3 回归

新增 `tests/myvignaVideoProvider.test.js` 12 条：请求体映射（含 fps 不下发）、时长整秒与区间、
模型同名约束、分组不匹配 503 不可重试且只发一次、成功取 content 且两次派发各记一次账、
非 `video/*` 拒绝、声明长度超限提前拒绝、未知状态失败关闭、`failed` 如实返回、429/5xx 保留可重试、
能力声明与派发钩子、构造参数校验。

全量 **1153 / 1151 通过 / 2 跳过 / 0 失败**，改动三文件 eslint 0，**0 次上游请求**。

#### 13.22.4 还没做的（同一项内的后续步骤）

1. `bootstrapWorker()` 的路由自检目前硬编码 `image.generate` + `outputCount: 1`，视频要改成按 `taskType` 组探测载荷；
2. `modelRouteResolver` 的 video 分支要求 `adapterType === 'mock'`（当年刻意只放行 mock 视频），真实适配器会被 `MODEL_PARAMETERS_UNSUPPORTED` 挡住；
3. 视频试跑档（catalog 条目、参数 schema、`publicModel` 的 `mediaType: video` / `studioModeIds: ['t2v']`）与预检、启动器接线；
4. 需要**视频分组 Key**（放仓库外）与模型名/时长/清晰度/比例，才能进行真实轮次。

### 13.23 补记（2026-11-24 17:00）：视频档第 2–4 步接线完成，预检通过，仍未发真实请求

#### 13.23.1 解开的三处硬编码

| 位置 | 原状 | 改法 |
|---|---|---|
| `bootstrapWorker` 路由自检 / `providerSelector` | 写死 `taskType:'image.generate'` + `payload.outputCount:1`，并显式拒绝任何非 image 的 `workerOptions.taskType` | 按 `approvedTaskType` 组探测载荷；视频的 `durationMs` 由宿主经 `probeParameters` 显式给出，缺则 `WORKER_BOOTSTRAP_CONFIG_INVALID`；任务比对改为"payload 至少含探测参数且值相等"，比原来只看 `outputCount` 更严 |
| `modelRouteResolver` video 分支 | 要求 `binding.providerInstance.adapterType === 'mock'`，真实视频适配器必被 `MODEL_PARAMETERS_UNSUPPORTED` 挡住 | 去掉 adapterType 白名单，安全边界换成"目录 schema 与适配器 `capabilities.parameters` **双方声明同一参数域**"；`fps` 由"必填"改为"带才校验"（上游无此字段，帧率由模型决定），不带时不再强制调用方填一个不起作用的数字 |
| `taskSubmission` video 分支 | 强制 `payload.fps` 为正整数 | 同上改为"带才校验"；`durationMs` 仍必填 |

`adapterType` 是部署分类、不是参数事实，用它当安全闸会把"未验证的部署形态"和"未声明的参数域"混为一谈。改后的边界更贴近本质：**能不能接受这个 payload，由目录与适配器两处声明共同证明，与部署类型无关。**

#### 13.23.2 新增文件与接线

- `lib/server/tasks/localVideoTrialProfile.js`：视频试跑档。**刻意不设默认模型/时长/清晰度/比例**，缺失即抛 `VIDEO_TRIAL_MODEL_REQUIRED` / `VIDEO_TRIAL_DURATION_REQUIRED|INVALID` / `VIDEO_TRIAL_RESOLUTION_*` / `VIDEO_TRIAL_ASPECT_RATIO_*`。`durationMs` 必须整千毫秒（上游 `seconds` 是整数），且 schema 与适配器区间都收窄成**单点枚举**，只允许许可里那一个时长。
- `lib/server/tasks/controlledTrialProfile.js`：生图档/视频档互斥分派；两个开关同时开报 `CONTROLLED_TRIAL_PROFILE_AMBIGUOUS`，不猜。
- `scripts/local-real-video-worker.js`：视频 Worker。`PAINTTRACK_TRIAL_DOWNLOADS` 允许 **0**（结果走需鉴权的 content 端点，计 query），这是本档与生图档唯一的口径差异。
- `providerRegistry`：视频绑定比生图多一个随绑定固化的 `video` 参数；`approvedBindings` 比对时对 `video` 做全等比较，**改动清晰度即时视为不同绑定**。未知 `adapterType` 仍拒绝。
- `catalogHttp` / `app/api/tasks` / 启动器 / `npm run dev:real-video` / 预检：全部从"硬编码 image"改为按档位分派，`LOCAL_MODEL_SOURCE` 新增 `controlled-real-video`，终端新增 `REAL_VIDEO_TRIAL_ACTIVE model=… durationMs=… resolution=… aspectRatio=… permit=… limits=…`。

顺带修掉视频适配器 `PENDING_STATES` 的重复项（`'in_progress'` 写了两遍），并把注释改为如实标注"哪些是指南原文、哪些是同义容忍"。

#### 13.23.3 回归与预检

- 全量 **1166 / 1164 通过 / 2 跳过 / 0 失败**；改动文件 eslint 0；`git diff --check` 通过。
- 新增定向测试：`localVideoTrialProfile` 7 条、`providerRegistryVideo` 4 条、启动器视频档 1 条、`modelRouteResolver` 真实适配器正向 1 条、`taskSubmission` fps 可选 1 条。
- 预检实跑（`--submissions 1 --queries 20 --downloads 0`，**不建库、不提交、不访问上游**）返回：
  `ok:true`、`adapter.built:true name=myvigna-video`、`credential.present:true bytes=51`、路径 `../doc/myvigna-video.credential`（在仓库 `PaintTrack/PaintTrack` 之外）。
- **0 次上游请求、未请求 `GET /v1/models`、未读取或打印凭据内容。**

#### 13.23.4 卡在两处非许可前置

1. **模型名待上游确认**：用户给出 `minimax-m3.1-flash`，但指南第 9 章的「视频分组」清单只有 `sd2.5-多尺寸301010-线路1`、`sd2.0-fast-933-线路1`、`seedance-2.5-m1`、`minimax-h3-f`、`sd-2.0`。指南相对滞后是已知现象（第 8/9 轮用的 `gpt-image-2.6-flare` 同样不在指南里却实测可用），因此**不判定该名字错误**，只要求确认它是在「视频分组」下看到的。
2. **时长/清晰度/比例须显式给出**：本档不设默认值。另有一条指南内部矛盾须先说明：§5 的分辨率枚举列了 `720p`，但 §11.1 与 §11.3 都明确写 `minimax-h3-f` **不支持 720p**（报 `invalid_resolution`）。若最终选 h3 系，应避开 720p。

#### 13.23.5 口径

代码与预检就绪**不等于**视频链路已验证。真实轮次仍是唯一能证明"提交 → 轮询 → 带鉴权取内容 → 归档 → 授权读取"的方式，且必须另行取得当次许可；本轮不做任何等价探查。

### 13.24 补记（2026-11-24 17:35）：视频任务永远领不到——可信路由谓词把 `task_type` 写死成图片

#### 13.24.1 现象与反证

视频真实轮次跑了两趟，界面都在「一直在等待」，最后报前端 `TASK_POLL_TIMEOUT`。停止快照给出了决定性反证：

```
TRIAL_POLICY_SNAPSHOT {"phase":"stop","permitId":"trial-2026-11-24-9","limits":{"submit":1,"query":60,"download":0},
                       "used":{"submit":0,"query":0,"download":0},"stopped":null}
```

`used` 全为 0，且从未出现 `phase":"start"`。`createTaskProcessor` 只在领到任务时被调用，
所以这不是「模型慢」也不是「上游失败」，而是**任务根本没被 Worker 领取**：一次上游请求都没发过。

#### 13.24.2 根因

`lib/server/worker/taskQueue.js` 的 `approvedRoutePredicate()` 把任务类型写死在 SQL 里：

```sql
WHERE generation_tasks.task_type = 'image.generate'
  ...
  AND generation_tasks.payload->'outputCount' = '1'::jsonb
```

带可信路由的 Worker（真实试跑必走）一律用这个谓词领取；视频任务既不是 `image.generate`，
`payload` 里也没有 `outputCount`，两个条件同时为假 ⇒ 谓词恒假 ⇒ 任务永远留在 `queued`。
`recoverExpiredTasks()` 共用同一谓词，因此过期租约回收也一并失效。

这也解释了「第二次点击提交也在等」：第二次同样没被领取，同样零消耗。

#### 13.24.3 修复

谓词改成按 `task_type` 分派**载荷形态**，保留「执行器只处理单结果」这个安全前提：

| task_type | 载荷形态要求 |
|---|---|
| `image.generate` | `payload->'outputCount' = 1` |
| `video.generate` | `payload ? 'durationMs'` |
| 其它 | `false`（失败关闭，不放宽） |

`task_type` 的作用域仍由 `claimNextTask` 的 `$2` 参数收窄，谓词只负责「形态 + 路由快照全等」。

#### 13.24.4 顺带核实（避免修完领不到、领到又烧掉额度）

- `lib/server/assetArchive.js` 的 `MIME_BY_MEDIA` 本就含 `video: 'video/mp4'`，归档层无需改动；
- `taskExecutor` 的结果分支按 `result.bytes` 通用处理，视频字节可直接进归档，不走 `resultUrl` 抓取；
- 因此「提交成功 → 归档 → 授权读取」这一段不需要为视频另开分支。

#### 13.24.5 体验修正：排队 ≠ 在跑

`packages/studio/src/taskClient.js` 新增 `queuedStallMs`（默认 45 秒）：任务在 `queued` 停留超过窗口
就抛 `TASK_NOT_DISPATCHED`，而不是等到 15 分钟总超时（`VIDEO_POLL_TIMEOUT_MS`）才报错。
一旦状态变为 `running` 等即重置计时，正常生成不会被误判。两个 Studio 分别用
`errors.taskNotDispatched` 文案展示（zh/en 四份字典均已补齐），提示里明确写「已停止等待、
未消耗生成额度、确认终端出现 `phase:start` 后再试」。

> 45 秒只覆盖「没领取」，不覆盖「领取后卡住」：后者仍由 Worker 的轮询预算与上游超时决定。

#### 13.24.6 验证

- `tests/taskQueue.test.js`：断言可信作用域两处查询都按 `task_type` 分派，且**禁止**再出现写死的 `task_type = 'image.generate'`；
- `tests/studioTaskClient.test.js`：新增 3 例（排队超时报 `TASK_NOT_DISPATCHED`、`running` 不被误判、四条文案齐全）；
- 全量：**1173 / 1171 通过 / 2 跳过 / 0 失败**，ESLint 0。

#### 13.24.7 口径

修复后仍未发生任何上游请求。视频链路是否真正打通，仍要看新一轮真实轮次的
`phase":"start"` → `used.submit:1` → `poll` → 归档结果；许可不顺延，需当次重新取得。

#### 13.25 内容取回被"领取名额"卡死（2026-11-25）

**症状**：恢复 Worker 正常 `READY`，随后十分钟零进展，父进程判 `等待超时，任务未落定`；
停止快照 `used {submit:0, query:0, download:0}`。**零派发是最关键的证据**——不是轮询或 `/content` 又超时，
而是一个任务都没领到。

**诊断**：`status=queued`、`attempts=6`、`resume_count=3`、`max_attempts=3`，调用仍 `accepted`、job ID 完好。
两处相互咬合：

1. `claimNextTask` 的领取条件含 `attempts - resume_count < max_attempts`，本例 `6-3=3` 不满足 → 查询查不到该行；
2. 数据库 CHECK `attempts <= max_attempts + resume_count` 只允许 `6 <= 6`，再领一次即撞约束。

即 `--reclaim-content` 上一轮已把行改回 `queued`，却一步都走不出去。设计上"不占恢复预算"
（不涨 `resume_count`）与"被领取必然 `attempts+1`"在额满时直接冲突：那"最多再被领取一次"并不存在。

**修复**（`lib/server/worker/taskResume.js`）：

- `claimSlotExhausted` + `grantClaimSlot`：内容取回且额满时，UPDATE 附带 `max_attempts + 1`，
  只补这一个领取名额；`resume_count` 仍不动，第二次领取照样撞 CHECK，不会变成无限重试。
- `reclaimZombie`：`queued` 且额满的行同样可走内容取回（按定义永远领不出来，过去只能人工改库）；
  UPDATE 的并发守卫从写死 `'failed'` 改为"读到什么状态就要求什么状态"。
- 已在队列且仍有名额 → 拒绝并提示直接起 Worker。
- CLI 增打 `max_attempts=` 与 `claim_slot=granted(max_attempts 3 -> 4)`。

**验证**：`taskResumeContentReclaim` 8/8、恢复相关 50/50、视频与 Worker 相关 12 文件 191/191、
改动文件 ESLint 0、`git diff --check` 0。本轮无上游请求、无数据库写入。

> 边界：`max_attempts + 1` 仍受人工点名 + 当次许可约束，不是自动重试；补出来的名额只能用于
> 取回一条仍为 `accepted` 的调用，不能用来重新提交。

#### 13.25.1 修复后的取回结果（16:42，已成功）

`--reclaim-content --apply` 把 `max_attempts 3 → 4` 落库，领取查询立即命中 1 行。恢复 Worker 一轮跑通：

```
RESUME_PERMIT_FRESH permit=trial-2026-11-25-6 existing_dispatches=0
REAL_VIDEO_POLL_PLAN budgetMs=120000 attempts=24 requiredQueries=25 approvedQueries=25
REAL_VIDEO_CONTENT_TIMEOUT contentTimeoutMs=170000
RESUME_WORKER_READY → RESUME_STATE status=running
LOCAL_TASK_PHASE archive_start bytes=1969439
TRIAL_POLICY_SNAPSHOT {"phase":"task-settled",...,"used":{"submit":0,"query":2,"download":0}}
RESUME_RESULT status=succeeded asset=e624e9fa-4c86-4221-810a-7cc716fc74f9 error=-
```

核对：任务 `succeeded / attempts=7 / result.archive=ready / sizeBytes=1969439`；调用 `succeeded`；
`trial_dispatch_log` 仅 `query×2`；文件 `.local-assets/controlled-94286b17ca57/users/c55ef833-…/assets/e624e9fa-…`
文件头为 `ftyp isom`（真 MP4），另导出可播副本 `doc/trial-video-2026-11-25.mp4`。

结论：`--reclaim-content` 原先只改状态、不给"领取名额"，在顶到 `attempts <= max_attempts + resume_count`
上限的记录上必然空转；补一个名额后同一条记录两次查询取回，**没有重提、没有二次计费**。
permit `trial-2026-11-25-6` 已用掉 2 次查询，编号不可复用。

#### 13.25.2 取回后的验收与一条结论更正（17:0x）

**HTTP 层（宿主直连隔离库，零上游请求）：**

| 请求 | 结果 |
|---|---|
| `GET /api/tasks/67c5cd88-…` | `status=succeeded`，`result={kind:asset, archive:ready, mediaType:video, sizeBytes:1969439, resultUrl:/api/assets/e624e9fa-…/content}` |
| `GET /api/assets/e624e9fa-…/content` | `200`，`content-type: video/mp4`，**1 969 439 字节**（与 `sizeBytes` 一致） |
| 同上 + `Range: bytes=0-4095` | `206`，4096 字节，`accept-ranges: bytes` |
| 响应头 | `cache-control: private, no-store`；CSP `media-src 'self' data: blob: https:`（不拦同源视频） |

启动方式备忘：启动器 `local-registration.js` 的复用模式**明确拒绝** `pt_local_auth_ci_*` 库名（CI 库一次性设计），
因此验证时是手工起 `next dev` 直连该库（`DATABASE_URL` 用 `pt_local_runtime_ci_…`；本机 `loopback:5433`
为 **trust** 认证，口令可任意，不必改角色密码），并把 `PAINTTRACK_ASSET_STORAGE_ROOT` 指向
`.local-assets/controlled-94286b17ca57`。

**更正一条中途错误结论。** 本轮曾记录"UI 上没有入口可看"，**该判断是错的**。错因：只 grep `TaskCenter`
的引用者就断言"没人用"，没有顺着数据源往上找消费者。实际链路一直完整：

```
GET /api/assets?media=video
  → {items:[{id:e624e9fa-…, mediaType:video, mimeType:video/mp4, sizeBytes:1969439, resultUrl:/api/assets/e624e9fa-…/content}]}
StandaloneShell.js:1006  activeTab === 'assets' → <AssetsStudio />
AssetsStudio → useAssets → assetsClient（读上面这个集合）
列表 <video>；预览层 <video controls autoPlay>
/studio/assets、/zh/studio/assets 均 200
```

`components/TaskCenter.js` 未被任何页面挂载，是 **2026-11-21 的既定决策**（"唯一 Studio 资产入口、
不挂载 TaskCenter"），`tests/loginRedirect.test.js` 有专门门禁守着，**不是缺口**。

**同轮试做与回滚。** 用户基于上述错误结论选择"挂载 TaskCenter"，据此改过 `StandaloneShell.js`（顶栏入口）
与 `TaskCenter.js`（详情区内联 `<video>/<img>` 预览，仅接受 `/api/assets/` 同源路径）。核实资产页已覆盖该入口后
**整份回滚**（`git checkout --`；改动前两文件在工作树中干净），`studioConfirmDialogMigration` + `loginRedirect`
复跑 **15/15**。本轮**未新增任何 UI 代码**。

**结案状态。** 作业取回、落盘、HTTP、页面四条链路均有证据；permit `trial-2026-11-25-6` 已用 2 次查询，
**编号不可复用**。**未验证**：浏览器内目击播放（本机无浏览器自动化）、对象存储版下载。要升级播放证据，
需人点一次 `/zh/studio/assets`。

**方法教训（已写入项目长期约定）：**判断"某功能有没有界面入口"，必须从**数据源（接口路径）往上找消费者**；
只 grep 某个组件的引用者，会把"组件没被挂载"误判成"功能没有入口"。

#### 13.25.3 Video Studio 超时后的回查提示（2026-11-25 17:14）

**范围：**本轮仅改前端体验，不访问真实 Provider，不修改数据库，不新增生成入口，不自动重提。

**问题：**`waitForVideoTask()` 在 `TASK_POLL_TIMEOUT` 时已经把 `taskId` 放到错误对象上，但 `VideoStudio` 原来把它当普通错误字符串显示，并提供含糊的“重试生成”按钮。用户容易把“等待超时”误读成“任务失败”，再次提交同一请求，形成重复作业/重复扣费风险。

**实现：**

- `packages/studio/src/components/VideoStudio.jsx` 增加 `timedOutTaskId` 状态；提交开始时清空，捕获 `TASK_POLL_TIMEOUT` 时保存错误对象上的 `taskId`。
- 超时提示明确说明：任务可能仍在上游处理中，先去资产页查看，**不要重复提交**；展示任务 ID，并提供 `/studio/assets` 或 `/zh/studio/assets` 回查入口。
- 原“重试生成”改为“重新提交生成 / Submit a new generation”，明确这是新提交，不是回查；按钮仍保留，便于用户确认旧任务无结果后主动新建。
- 其他错误（包括 `TASK_NOT_DISPATCHED`）保持原有处理，不改变取消、AbortController 和任务创建逻辑。

**验证：**`tests/studioTaskClient.test.js` **51/51**；`tests/loginRedirect.test.js` + `tests/studioConfirmDialogMigration.test.js` **15/15**；`git diff --check` **0**。ESLint 对目标 JSX 文件提示“File ignored because no matching configuration was supplied”，**0 errors**；该提示是现有 lint 配置覆盖范围问题，不是代码错误。

**边界：**本轮只保留任务 ID并引导到既有资产页，未在 Studio 内增加任务状态查询面板；资产页列表仍是回查结果的唯一入口。尚未做真实浏览器点击验收，未触发任何 Provider 请求。
