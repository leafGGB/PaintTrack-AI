# 阶段 9 · 数据库目录 → 提交路由解析（设计与分片计划）

> 状态：**S0–S5 全部落地**（2026-12-07，#121）。S3/S4 已同轮完成，S5 端到端与回归已跑通；仅剩「把授权正负例固化成隔离验收脚本内的自动断言」未做。本文件是写链变更的唯一设计依据；产品代码改动前先读这里。
> 上游事实来自 #119 实测（执行卡见 `ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md` §10.4）。
> 本文只描述「本地免费路径 + mock 适配器」这一条，**不覆盖收费链路**（`PAINTTRACK_CHARGED_SUBMISSION` 需 `--fresh` 隔离库，另案）。

---

## 1. 问题陈述（#119 实测结论）

#119 把 `model_catalog_public` 从 0 行喂到 1 行后，Studio 能渲染模型、文生图也能跑通，但两条新任务的
`route_snapshot IS NULL`、`logical_model_pk IS NULL`——走了 `app/api/tasks/route.js:47` 的 `createTasksHandler()`。
结论：**目录只驱动了 UI，提交链没有读目录**。

这不是「少写一个函数」那么轻，因为权限层也不支持：

| 角色 | 目录相关授权（`lib/server/db/runtimePermissions.js` 实测） |
|---|---|
| Web runtime（`grantWebRuntimePermissions`，L8–） | `logical_models` **列级** SELECT（L28）；`model_catalog_public` 表级 SELECT（L29）；`generation_tasks` 只有 `INSERT(task_type,payload,max_attempts,available_at,updated_at,owner_id,idempotency_key,request_fingerprint)`（L35）——**不含路由快照四列**；对 `provider_instances`/`provider_models`/`model_provider_bindings` **一列都没有** |
| Worker runtime（`grantWorkerRuntimePermissions`，L137–） | `logical_models` 表级 SELECT（L147）+ 三张 provider 表**列级** SELECT（L162–164）——**已经够读绑定** |
| 收费提交（`grantChargedSubmissionPermissions`，L174–） | 才补 `INSERT(logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash)`（L179） |
| 本地 mock / 受控档（`scripts/local-registration.js` `grantLocalSnapshotInsert`） | 同样只补那四列，**且仅在 mock/受控模式调用** |

⇒ **Web 侧现在结构上写不出路由快照**，也读不到绑定。这是设计必须先解的矛盾，不是实现细节。

---

## 2. 目标 / 非目标

**目标（本设计的验收对象）**

1. 非 mock、非收费的本地提交，**在提交时**解析目录、选出唯一可用主绑定、把路由快照写进任务行。
2. `route_snapshot` 非空且能被 Worker 校验通过，任务照旧跑完（mock 适配器）。
3. 目录/权限/Worker 三处**同源**，任何一处缺失都**失败关闭**，不静默回退旧路径。

**非目标（明确不做，别顺手扩）**

- 收费链路（`PAINTTRACK_CHARGED_SUBMISSION` / 价格版本 / 结算）——需 `--fresh` 隔离库，另案。
- `image.edit` 进全局白名单——仍只在受控宿主 `extraTaskTypes` 注入。
- 真实 Provider 适配器、真实云对象存储、生产库。
- 视频路由（`video.generate_from_image` / `video.edit` 在解析器里仍是失败关闭）。
- 目录写操作（后台启停模型）——不动，唯一写操作还是 `/admin` 的启停。

---

## 3. 关键设计决策

### D1｜解析放在 Web（提交时），不放 Worker（执行时）

Worker 已有读绑定权限，技术上可以「领取后再解析」。否决理由：

- `route_snapshot` 的全部价值是**锁值**：任务一旦创建，目录改动不得改变它的执行目标。执行时解析等于放弃这个保障。
- 幂等指纹覆盖 `taskType + payload`，若执行时才定路由，「同键不同路由」无法被发现。
- 领取 SQL 的 `routePayloadScope` 已按快照判定；不给快照就得继续依赖 `MOCK_SCOPE`（`route_snapshot IS NULL`）这条兜底，等于永远开着后门。

### D2｜给 Web 补**最小列级**授权，不给表级

Web 只拿解析必需、且不涉密的列（完整清单见 §5.2）。**不给** `credential_ref`、`parameter_mapping`、`created_by/updated_by`、`base_url`。
`base_url` 尤其不给：路由快照只需要 `adapterType`，把上游地址暴露给 Web 进程没有任何收益。

### D3｜`adapterVersion` 从 `capabilities.adapterVersion` 取，缺则拒绝

`provider_models` 表**没有** `adapter_version` 列，而解析器 `createRouteSnapshot` 要求它是非空 opaque 值
（`modelRouteResolver.js:105`）。两条路：

- ~~硬编码 `'1'`~~ —— 快照里的「适配器版本」会变成一句谎话，换适配器时没人会记得改这里。
- **采用**：从 `provider_models.capabilities.adapterVersion` 读；缺失 → 条目组装后由解析器抛
  `MODEL_ROUTE_INVALID`(503)，即「目录配置不完整」。**宁可提交时 503，也不要写一条假版本进快照。**

⚠️ 落地连带：现有播种行的 `capabilities` 只有 `{operations, qualityTiers}`，S3 启用前必须补 `adapterVersion`（同 S2 一并改 `db-backup/seed-catalog-mock.js`），否则接线当天就是 503。

### D4｜失败关闭，不回落 legacy

目录查不到模型 → `MODEL_UNAVAILABLE`(409)；无可用主绑定 → `MODEL_ROUTE_UNAVAILABLE`(409)；
目录本身查不动（连接/权限 42501）→ **`CATALOG_UNAVAILABLE`(503)**，**不得**悄悄退回 `createTasksHandler()`。
理由与 `PAINTTRACK_CHARGED_SUBMISSION` 分支同款注释（`route.js:43`）：静默回退等于绕过路由/计费的前置判定。

### D5｜分支优先级（`app/api/tasks/route.js`）

```
1. PAINTTRACK_LOCAL_CONTROLLED_IMAGE  → 受控档（现状，不动）
2. PAINTTRACK_LOCAL_MOCK_ROUTING=1    → 内存合成目录（现状，不动）
3. PAINTTRACK_CHARGED_SUBMISSION=1    → 503 CHARGED_SUBMISSION_UNAVAILABLE（现状，不动）
4. 其余（本次新增）                   → createRoutedTaskHandler({ catalog: createDbModelCatalog({ pool }) })
```

保留 4 之外的所有分支原样，是为了让「本地免费路径」成为**唯一被改动的东西**，回滚只需撤这一处。

### D6｜Worker 侧必须同批改（否则「能提交、跑不了」）

`lib/server/worker/index.js:714` 现在只在 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` 时注入
`createLocalMockProviderSelector`；无 mock 时 `providerSelector` 为 `undefined`，`taskExecutor` 对
`adapterType='mock'` 的快照**没有选择器可校验收敛**。S3 之后新任务都带快照，领取/执行会立刻在这里翻车。

做法：把「按 `route_snapshot.adapterType` 选适配器」抽成 Worker 的通用逻辑——
`mock` → 仓库内 mock provider（`PAINTTRACK_WORKER_PROVIDER=mock` 已由启动器固定），
其它 `adapterType` → 现状失败关闭（`PROVIDER_NOT_CONFIGURED`/`WORKER_TRUSTED_BOOTSTRAP_REQUIRED`）。
**不新增适配器注册表**，只把已有的 mock 分支从「看环境变量」改成「看快照」。

---

## 4. 数据流（S3 之后）

```
Studio 提交 {taskType, payload}
  └─ route.js 分支 4
      └─ createRoutedTaskHandler({ catalog: createDbModelCatalog({ pool }) })
          ├─ validateCreateTaskRequest（白名单：仅 image.generate/video.generate）
          ├─ resolver.resolve({taskType, payload})
          │   ├─ catalog.getLogicalModel(logicalModelId)  ← 单次 SQL，四表 join
          │   ├─ 唯一可用主绑定（enabled + is_primary + verified + 能力位含 operation）
          │   └─ createRouteSnapshot → {logicalModelPk, routeSnapshot, version, hash}
          └─ INSERT generation_tasks(..., logical_model_pk, route_snapshot, route_snapshot_version, route_snapshot_hash)
Worker 领取
  └─ routePayloadScope 按 route_snapshot 判定（不再依赖 MOCK_SCOPE）
      └─ providerSelector：按 snapshot.adapterType 选适配器
          └─ 失败关闭：校验 task.route_snapshot 与 binding 的 adapterType/upstreamModel 一致（worker/index.js:641 已有）
```

---

## 5. 模块契约

### 5.1 `lib/server/tasks/modelCatalogDb.js`（新增，S1）

```js
createDbModelCatalog({ pool }) -> { async getLogicalModel(logicalModelId): Entry | null }
```

**必须与 `localMockCatalog` 返回同形状**（解析器已按那个形状写；形状不一致不会报错，只会静默落成
`MODEL_ROUTE_INVALID` 或更糟的错误路由）。`Entry`：

| 字段 | 来源 |
|---|---|
| `logicalModelId` / `displayName` / `mediaType` / `supportedOperations` | `logical_models`（`supported_operations` 是 jsonb 数组） |
| `enabled` / `catalogVersion` / `sortOrder` | `logical_models` |
| `parameterSchema` / `parameterSchemaVersion` | `logical_models`（空则不下发，解析器按 `!= null` 才校验） |
| `bindings[].id` / `isPrimary` / `enabled` / `bindingVersion` | `model_provider_bindings` |
| `bindings[].providerInstance`：`id` / `enabled` / `configVersion` / `credentialVersion` / `adapterType` | `provider_instances` |
| `bindings[].providerModel`：`id` / `enabled` / `validationState` / `mediaType` / `capabilities` / `upstreamModelName` / `operationProfile` / `requestMappingVersion` / `responseMappingVersion` | `provider_models` |
| `bindings[].providerModel.adapterVersion` | `provider_models.capabilities ->> 'adapterVersion'`（见 D3） |

约束：`logicalModelId` 用 `$1` 参数化；只返回该模型的行；`bindings` 按 `priority ASC` 排序；
返回前 `structuredClone`，调用方改不到池里的对象；未知 id → `null`（由解析器转 `MODEL_UNAVAILABLE` 409）。

### 5.2 Web 运行时新增授权（S2，`grantWebRuntimePermissions`）

```sql
-- 只读绑定元数据，不含 credential_ref / base_url / parameter_mapping
GRANT SELECT (id,enabled,adapter_type,config_version,credential_version) ON provider_instances TO "<role>";
GRANT SELECT (id,provider_instance_id,upstream_model_name,media_type,operation_profile,capabilities,
              request_mapping_version,response_mapping_version,validation_state,enabled) ON provider_models TO "<role>";
GRANT SELECT (id,logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)
  ON model_provider_bindings TO "<role>";
-- 提交时写路由快照四列（与 grantChargedSubmissionPermissions / grantLocalSnapshotInsert 同列集）
GRANT INSERT (logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash)
  ON generation_tasks TO "<role>";
```

⚠️ 三处重复（charged / local launcher / 本处）是**同一组列**，必须在实现里抽成单一常量或单一函数，
否则下一次改快照列会漏掉一处，表象是「本地能提交、线上 42501」。

### 5.3 HTTP 契约（S0 顺手修）

`/api/catalog/models` 无 `media` 参数：**合法**语义是「不过滤」。

- `parseMediaFilter()`：无参 → `null`（不变，已被 5 处测试锁定）。
- `createModelCatalogService.list()`：把 `null` 与 `undefined` 同等视为不过滤（当前只认 `undefined`，
  于是 `mediaType=null` 撞上 `MEDIA_TYPES.includes(null)` → `TypeError` → 被 catch 归为 503 `CATALOG_UNAVAILABLE`，
  把「参数语义」伪装成「数据库不可用」）。
- 非法/重复 `media` 值：仍由 `catalogHttp` 判 `INVALID_CATALOG_FILTER` **400**（不变）。

---

## 6. 验收判据（每条都要可复查）

| 分片 | 判据 |
|---|---|
| S0 | `?media=` 无参返回 200 且行数 = 全目录；`media=audio` 仍 400；`modelCatalog.test.js` 新增断言通过 |
| S1 | 单测：形状与 `localMockCatalog` 逐字段对齐（含 `adapterVersion` 派生、`priority` 排序、未知 id → null、禁用模型 `enabled=false` 仍返回） |
| S2 | `has_column_privilege` 逐列断言：新增列 **全部 true**，且 `credential_ref`/`base_url`/`parameter_mapping` **全部 false**（负例同等重要） |
| S3 | 端到端：新任务 `route_snapshot IS NOT NULL` + `logical_model_pk IS NOT NULL` + `succeeded`；同一 id 重放同指纹；目录禁用模型后同 payload 得 409 `MODEL_UNAVAILABLE` 而非 500 |
| S4 | Worker 领取日志出现按快照选适配器；把快照 `adapterType` 改成不存在的值 → 失败关闭（不是静默用 mock） |
| S5 | 关掉 `PAINTTRACK_LOCAL_MOCK_ROUTING` 全链复跑一遍；历史 `route_snapshot IS NULL` 任务仍可被 `MOCK_SCOPE` 领取（回归不能砸） |

**证据纪律**：任务类结论必须给**新 id + `created_at`**（#119 踩过「列表里出现 succeeded 就算成功」的假绿）。

---

## 7. 分片顺序（按此施工，不跳步）

| 分片 | 内容 | 改动面 | 可独立回滚 |
|---|---|---|---|
| **S0** | `list()` 视 `null` 为不过滤 + 测试 | `modelCatalog.js`、`tests/modelCatalog.test.js` | 是 |
| **S1** | 新增 `modelCatalogDb.js` + 单测（**不接线**，纯新增文件） | 新文件 + 新测试 | 是（删文件） |
| **S2** | `grantWebRuntimePermissions` 补 §5.2 四组授权；快照列集抽常量；播种行补 `capabilities.adapterVersion` | `runtimePermissions.js`、`db-backup/seed-catalog-mock.js`、权限测试 | 是（revoke） |
| **S3** | `route.js` 分支 4 接线，失败关闭不回落 | `app/api/tasks/route.js` + 路由层测试 | 是（删分支） |
| **S4** | Worker 按快照 `adapterType` 选适配器（mock 分支从「看环境变量」改「看快照」） | `worker/index.js`、`taskExecutor` 调用点 + 测试 | 是 |
| **S5** | 端到端目击 + 回归（含历史 NULL 快照任务 + 目录禁用模型 409） | 只跑夹具，不改代码 | — |

**S3 与 S4 必须同一轮落地**：只做 S3 会出现「提交成功、Worker 选不到适配器」，表象与「入口没生效」完全一样（参见 #119 记录的四道执行门教训）。

---

## 8. 风险与回滚

| 风险 | 影响 | 处理 |
|---|---|---|
| 扩大 Web 权限被当成「小改动」 | 列级越权，`42501` 或反向越权 | §5.2 白名单 + 负例断言；`credential_ref`/`base_url` 必须 false |
| 目录与适配器能力位不同源 | 「面板能选、提交必拒」，且不报错 | 解析器已按 `capabilities.operations` / `qualityTiers` / `inputAssets` 校验，播种与目录声明必须同批改 |
| 旧任务 `route_snapshot IS NULL` | 回归被砸 → 历史任务无法领取 | `MOCK_SCOPE` **保留**（只不再产生新的 NULL），S5 显式回归 |
| 快照 `adapterVersion` 造假 | 排查时误导到错误方向 | D3：缺声明就 503 |
| 三处快照列授权漂移 | 本地通过、线上 42501 | S2 抽单一常量 |

**回滚**：S0/S1 删改动即可；S2 `REVOKE`；S3 删 `route.js` 第 4 分支（旧路径立刻恢复）；S4 把 selector 选择改回读环境变量。**数据库无需迁移**（本设计不新增表/列）。

---

## 10. 落地记录（2026-12-07，#121）

**S3**：`createRoutedTaskHandler` 增加 `catalogFactory({ pool })`；`route.js` 第 4 分支接 `createDbModelCatalog`；目录查询失败包 `CATALOG_UNAVAILABLE`(503)。
**S4**：新增 `lib/server/worker/snapshotProviderSelector.js`，`runWorkerCli` 始终注入；判据改为快照自身。
**S5 实测**（开发库 `pt_local_auth_000000000000`、`LOCAL_MODEL_SOURCE=database`、未开 mock 路由）：

| 判据 | 结果 |
|---|---|
| 浏览器提交 | `1835740b-2b4e-4a46-b606-bcef0b532c14`：201 → `succeeded`，`route_snapshot.adapterType=mock`、`upstreamModelName=local-mock-image`、`adapterVersion=1`、`logical_model_pk` 非空，资产 68 B `+7d` |
| 纯 HTTP 提交 | `ed6b180c-2102-4c3f-9242-38f7ecbc2643`：201，快照非空 |
| 目录禁用模型 | 同 payload → **409 `MODEL_UNAVAILABLE`**（非 500/503），随后恢复 `enabled=true` |
| 历史 NULL 快照 | 自造 `c76cb5af-…` 被 `MOCK_SCOPE` 领取并 `succeeded`（`attempts=1`、仍 `no_route=true`） |
| 未知 `adapterType` | 单测：`WORKER_ADAPTER_UNSUPPORTED`（不静默回落 mock） |
| 授权 | 开发库 `has_column_privilege` 逐列：正例全 true，`base_url`/`credential_ref`/`slug`/`health_state`/`parameter_mapping`/`created_at`/`created_by`/`updated_by` 全 false，三表无表级 INSERT → `GRANTS_OK` |

**落地时新增的两条防御（本设计原文没写，属于实测教训）：**
1. `modelCatalogDb` 的投影列必须避免同名：`lm.enabled`/`pm.media_type`/`b.id`/`pi.id` 会被同名后列覆盖，且**不报错**。已全部加别名，并补「按 pg 合并规则算列键、断言不重名」的结构性测试。
2. `provider_instances.credential_version` 必须为正：默认 0 会让 `createRouteSnapshot` 抛 `MODEL_ROUTE_INVALID`(503)。播种脚本已显式写 1。

---

## 9. 本文未验证的部分

- 真实 Provider 适配器在选择器抽象后的行为（本设计只保证 `mock` 路径）。
- 收费链路的快照写入与报价顺序（另案，需 `--fresh` 隔离库）。
- 目录规模变大后的查询性能（当前单模型单绑定，`logical_models_directory_idx` 未压测）。
- Worker 领取 SQL 的 `routePayloadScope` 在 `image.edit` 分支下的完整回归（仍属受控档）。

## 10. S2 权限隔离验收（2026-12-07）

`accept-database-local.js` 已把 Web 角色授权边界固化为隔离 PostgreSQL 自动断言：

- `generation_tasks` INSERT 列级权限必须**恰好**为建任务八列 + `logical_model_pk/route_snapshot/route_snapshot_version/route_snapshot_hash` 四列；不从 `ROUTE_SNAPSHOT_COLUMNS` 推导期望，避免断言与实现同源漂移。
- 真实 Web runtime 角色成功插入并读回路由快照；对四列的事后 UPDATE 均为 42501。
- `provider_instances`、`provider_models`、`model_provider_bindings` 的列级 SELECT 精确匹配路由元数据白名单；三表均无表级 SELECT。`base_url`、`credential_ref`、`parameter_mapping` 等敏感列以及 `pricing_versions` 读取仍以 42501 拒绝。
- 后台投影 PostgreSQL fixture 原先断言 Web 对三张目录表**完全无列 SELECT**，与 D2 冲突；已精确改为列白名单正例 + 表级/敏感列负例，未删除剩余边界。

验收命令：`node db-backup/run-acceptance.js`（仅从本机备份 env 读取管理员连接，限定 loopback:5433/postgres）。结果 **278 checks / 273 passed / 0 failed / 1 skipped**；唯一 skipped 为需显式 opt-in 的 admin MFA fixture。报告：`.workbuddy/database-acceptance-mxcq8ree_90cb57.json`。验收脚本按设计保留隔离数据库和角色；生产库未连接。

## 11. #18 标准 Web 本地可信合成图片执行记录（2026-12-15）

本节补充独立宿主档 `PAINTTRACK_LOCAL_TRUSTED_IMAGE` 的实测，不改写上文 #121 的本地 Mock 路径证据，也不把宿主批准的合成适配器描述为真实 Provider。

- **隔离环境：**新建数据库 `pt_local_auth_tw_b65da5e38dc7`，专用 Web/Worker 角色及资产目录均使用同一随机后缀；宿主 `RkBtNN`，本地代理 `127.0.0.1:3000`、Next `3001`。Worker 完成数据库 `SELECT 1` 后才报告 ready。验收前数据库中无用户和任务；未操作既有开发库、Sunburst 试跑库或生产库。
- **回归：**`catalogHttp.test.js`、`localTrustedImage.test.js`、`taskApi.test.js`、`localRegistrationLauncher.test.js` 最后代码改动后共 **86 passed / 0 failed / 0 skipped**。仅为四组定向回归，不代表整仓测试。
- **正式 HTTP 正例：**普通账号经正式注册、验证、登录流程建立会话；数据库目录仅向该流程公开批准模型 `local-trusted-image`、`image.generate` 和 `1k` 档，不回显快照或绑定。唯一任务 `5e0eef2b-3468-4586-87cc-62255dc60495` 正式 POST 返回 201，最终 `succeeded`，`attempts=1`，快照版本 1，Worker 选用 `local-trusted-synthetic-image`，产生一条本地合成调用。正式任务详情由另一账号读取为 404。
- **资产：**资产 `3b6c06de-2cf1-4791-b2cd-9a055b740ea2` 的本人正式内容 GET 为 200 `image/png`，68 bytes；PNG 签名有效，SHA-256 `a38a4ff7320a3d8764ac959b264f15e335360d7c1e23a0627dee7f366c95c58f` 与库记录一致。匿名 GET 为 401，另一账号 GET 为 404。
- **失败关闭与恢复：**临时禁用唯一绑定后，标准 POST 返回 409 `MODEL_ROUTE_UNAVAILABLE`；恢复绑定后临时把 Provider 实例 `config_version` 改为 2，标准 POST 返回 503 `LOCAL_TRUSTED_IMAGE_ROUTE_MISMATCH`。两次均无任务/调用增量；收尾只读确认绑定已恢复、配置版本 1、任务数 1、调用数 1、健康接口 200。未在真实库中写入坏快照任务；Worker selector 对不匹配快照的拒绝另由模块测试覆盖。
- **证据边界：**以上是定向回归、隔离 PostgreSQL 与正式 Next HTTP 证据。`/studio/image` 仅确认返回 HTML 200；没有真实浏览器登录后操作模型菜单、点击提交或观察 Studio 结果渲染。因此本节不宣称标准 Studio 浏览器闭环通过。合成 Worker 调用不是外部 Provider 请求、供应商账单或用户积分收费；无真实 Provider、收费、图生图、视频、生产及部署覆盖。
- **接续：**在具备浏览器控制后，只读登录查看上述既有成功任务能否由标准 Studio 历史加载并渲染私有 PNG，不重提任务；该浏览器覆盖完成前，#18 保持有条件通过状态。
