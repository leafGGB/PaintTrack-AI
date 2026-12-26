# 阶段 9：I2V / V2V 任务输入契约设计稿

- 日期：2026-12-03
- 状态：**产品决策已确认；生命周期方案落为 `0043_task_input_assets` 并在一次性隔离 PostgreSQL 通过并发验收（264 checks / 259 passed / 0 failed）；参数契约与路由失败关闭已实现；I2V/V2V 任务类型仍关闭，且新增阻断：上游要求参考素材为公网 HTTP(S) 直链（见 §6.1），私有存储无签名 URL 能力**
- 关联路线：`../ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md` 阶段 9、§10.4 当前执行卡
- 关联技术基线：`PHASE4_MULTI_PROVIDER_ROUTING_CONTRACT.md`、`../ImplementationPlan/myvigna-api-guide.md`、阶段 6 计费设计
- 范围：定义如何在 PaintTrack 任务队列中安全表达图生视频（I2V）与视频转视频（V2V）输入；不代表 API、迁移、Provider 或收费能力已经存在。

## 1. 摘要

当前任务提交只开放 `image.generate` 与 `video.generate`。路由器虽已枚举 `video.generate_from_image` 和 `video.edit`，提交白名单、参数校验、报价字段集合及视频 Provider 请求都没有把这两类 operation 贯通。模型目录中出现 operation 名不等于产品能力已经可用。

建议分别采用独立任务类型 `video.generate_from_image`（I2V）和 `video.edit`（V2V），请求只引用当前用户在 PaintTrack 资产存储中的 `assetId`，不接受公网 URL、data URL、存储 key、Provider ID、上游模型名或路由快照。由服务端在任务创建和 Worker 读取阶段按任务 owner 重新确认资源，按经过验证的模型/Provider operation profile 生成请求。

用户已确认以下保守首版规则。该确认仅锁定产品契约，不代表已批准数据库迁移、生产任务写链、收费、真实 Provider 请求或发布；在生命周期保护与计价/可信媒体能力闭环前，不应修改 `SUPPORTED_TASK_TYPES`、启用目录 operation 或开放 UI：

1. I2V 首版固定一个必需起始图片；不同时引入结束帧、图集、音频或可变数量参考图。
2. V2V 首版固定一个必需源视频；不同时引入 mask、音频轨、多个源视频或时间段编辑。
3. I2V 与 V2V 的 prompt 首版都必填。若 V2V 要求“仅上传视频、不填提示词”，需单独确定空 prompt 的 API、前端和 Provider 语义。
4. 输入引用使用 PaintTrack 私有资产 ID；只接受 ready 且媒体类型正确、由当前账号拥有的归档资产。
5. 已被任务接受的输入在任务终态前必须可由 Worker 读取；用户删除资产的交互与物理清理需先确定一致规则。
6. 模型能力、输入限制和计价维度均由服务端批准的版本化配置声明，不从上游名称、客户端字段或单一供应商文档推断。

## 2. 当前实现事实

- `lib/server/tasks/taskSubmission.js` 的公开 task type 白名单仍是 `image.generate`、`video.generate`。**2026-12-04 新增：**`VIDEO_INPUT_OPERATIONS` 为两个新类型定义了封闭字段集参数契约（`logicalModelId` + `prompt` + `durationMs` + 单一 `imageAssetId`/`videoAssetId`，多一个键即拒绝，时长必须整秒），`validateVideoInputPayload` 由 `validatePayload` 调用；但类型不在白名单，所以该 validator 目前不可经 HTTP 到达。
- `lib/server/tasks/modelRouteResolver.js` 的 operation 映射包含 `video.generate_from_image`、`video.edit`。**2026-12-04 修复失败开放：**原实现 `if (operation !== 'video.generate') return;` 会对 `image.edit` / I2V / V2V 静默跳过全部参数校验，现改为 `MODEL_PARAMETERS_UNSUPPORTED` 拒绝；路由快照仍只记录 operation 与媒体类型，不记录输入引用或输入契约版本。
- `lib/server/tasks/pricingQuote.js` 仅为 image.generate / video.generate 接受精确 payload key 集合；视频报价按配置处理 `durationMs` 与 `fps`。该 quote service 自身未接 HTTP，也不代表任务、报价和 reservation 的生产协调链已经存在。
- `lib/server/providers/myvignaVideoProvider.js` 的已实现请求只发送 model、prompt、seconds、size、aspect_ratio，不读取参考媒体。
- `lib/server/authorization.js` 有 `requireOwnedAssetContent`，按资产 ID、会话 owner、未删除状态和 ready 状态读取归档资源；`assets` 记录有 media_type、mime_type、size_bytes、storage_key、status 等，但没有可信视频时长列。此函数是用户 HTTP 内容读取边界，不能不加审查地直接当作 Worker 内部资产读取 API。
- `docs/ImplementationPlan/myvigna-api-guide.md` 记录部分 MyVigna 分组/模型支持 `video_url` / `reference_videos`、`image_url` / `images`，并记录各模型输入数量和计费差异。它是一个 Provider、特定分组/模型的协议资料，不能泛化为其他 Provider 或本地 asset URL 可被上游访问。同章还明确要求**参考图必须是公网 HTTP(S) 直链、私有存储需生成 ≥30 分钟签名链接**——这是当前架构没有的能力，见 §6.1。

## 3. 任务 API 建议

外层请求仍沿用既有 envelope：

```json
{
  "taskType": "video.generate_from_image",
  "payload": {
    "logicalModelId": "approved-logical-model-id",
    "prompt": "描述视频内容与运动",
    "imageAssetId": "11111111-1111-4111-8111-111111111111",
    "durationMs": 4000
  }
}
```

```json
{
  "taskType": "video.edit",
  "payload": {
    "logicalModelId": "approved-logical-model-id",
    "prompt": "描述对源视频要做的变化",
    "videoAssetId": "22222222-2222-4222-8222-222222222222",
    "durationMs": 4000
  }
}
```

以上字段形状是推荐草案，不是当前 API。`fps`、比例、分辨率和其他可选项只有在 logical model parameter schema 与 verified provider capability 同时声明、并已纳入计价/适配器映射时才可添加。客户端不能提交 `ownerId`、价格、quote/version、provider/binding/credential 信息、原始 URL、base64、storage key 或 route snapshot。

### 3.1 严格按 task type 校验

新增 task type 时，应让每类 payload 有精确字段白名单，而不是继续依赖通用 JSON 限制：

- I2V：`logicalModelId`、`prompt`、`imageAssetId`、经批准的 `durationMs` 与参数。
- V2V：`logicalModelId`、`prompt`、`videoAssetId`、经批准的 `durationMs` 与参数。
- 拒绝不认识的 key、交叉媒体字段（I2V 带 `videoAssetId`）、空值、重复引用、无效 UUID、非整数/越界参数和 provider/routing 特权字段。
- 幂等 fingerprint 继续包含 taskType 与规范化 payload。相同 key 的引用 ID、prompt 或参数不同必须产生冲突；不得在重放时重新解析为另一资源或另一 operation。
- 资源归属错误与资源不存在统一映射为不可枚举的 public error，例如 `REFERENCE_ASSET_UNAVAILABLE`；详细的 owner、存储键和对象状态不得回给客户端。

### 3.2 资源归属与读取

- 从已认证会话取得 owner；对每个 assetId 查询 `id + owner_id + deleted_at IS NULL + status='ready'`，并校验 `media_type`、MIME、长度及该 operation 已批准的限制。
- 任务提交阶段验证输入资源；Worker dispatch 前再按 `task.owner_id + assetId` 解析同一私有资产。不能信任浏览器给的 URL、内容类型或文件元数据，也不能让 Provider 直接决定 PaintTrack 的资产归属。
- 不把 `/api/assets/:id/content` 直接当成 Provider 可访问 URL。若上游只能拉取公网 URL，须单独设计服务端安全的临时传输机制：有期限、单资源、不可列举、不可转向内部地址、无会话 Cookie/Provider 凭据泄漏，并能确定失效与审计。没有满足条件的机制时，该 binding 不可用于输入媒体操作。
- 需要定义提交后软删除、队列等待、恢复处理及物理清理的关系。推荐保留已接受任务所引用的确切输入，直到任务终态或明确终止；物理清理不得在仍有活跃任务引用时删除字节。可实现为任务输入引用记录/受控 pin，也可选择提交后禁止删除/清理；必须有事务竞争测试，不能只靠 UI 隐藏删除按钮。
- 现有资产表未记录可信视频时长。若供应商计价或请求需源视频时长，必须由可信上传/媒体探测链产生并验证元数据；不得使用浏览器自行上报时长作计费权威。媒体探测工具及维护成本需评估，不默认引入常驻服务。

### 3.3 输入引用生命周期的事务设计（0043 已实现 schema，尚未执行/接线）

当前只确认产品方向，本节是供下一阶段评审的技术方案，不代表迁移已获批准或已落库。

**验收状态（2026-12-04）：**上述机制已在**一次性隔离 PostgreSQL** 上跑通：`scripts/accept-database-local.js` 全套 264 项检查 259 passed / 0 failed / 1 skipped，新增 fixture `tests/fixtures/task-input-assets-postgres.cjs` 的 8 条断言逐条通过——写入事务持有 `FOR SHARE` 期间软删除阻塞、提交后被触发器以 `P0001` 拒绝；幂等重放不重复建引用且素材已删除仍返回原任务；释放后软删除恢复可用；Worker 能读到 `contract_version`/`storage_key` 且跨账号返回 `null`；cleanup 的 `NOT EXISTS` 在列级授权下可执行、被引用对象未被物理删除。验收还抓出并修复了 Worker 缺 `contract_version` 列级 SELECT 的真实缺陷。**隔离库之外仍未执行该迁移**：开发库/生产库没有这张表，运行角色也没有授权，`TASK_TYPE_INPUT_ROLES` 仍为空表，因此带素材提交一律 409。下面的事务与锁设计现已是被验证过的行为，不是待验证方案。

**推荐数据模型：任务级引用表，而非资产单一 pin/count。**新增一张表达“任务需要哪个资产”的关系表；建议至少包含 `task_id`、`asset_id`、`input_role`、`created_at`、`released_at`。每个任务/角色只能有一条引用，I2V/V2V 首版每个任务恰好一个输入角色。若需要以数据库约束 owner 一致，应先核对并补齐父表可用的复合唯一键，再以复合外键约束 `(task_id, owner_id)` 与 `(asset_id, owner_id)`；不能仅信任 payload JSON 内的 ID。引用行保留为审计/恢复事实，释放以事务内 `released_at`（或等效不可逆状态）标记，不级联删除历史任务或资产。派生 `ref_count` 不作正确性来源。

**提交事务。**校验 envelope 后，在最终创建任务的同一数据库事务中：按 asset UUID 字典序去重排序；对每个资产执行 owner、`status='ready'`、未删除、媒体类型等条件查询并显式取得 `FOR SHARE` 行锁；锁定后再次校验；插入任务与输入引用记录后提交。幂等重放先识别原任务，不重复创建引用；相同幂等键但请求指纹不同仍拒绝。带收费协调的创建路径也必须把引用插入放入创建任务的同一原子事务，不能只改非收费 submit 路径。

**软删除事务。**软删除先对目标资产行取得与提交流程冲突的更新锁，再在同一事务内检查未释放的引用及对应任务生命周期。存在仍需保留的引用时拒绝删除（首版建议返回明确、不可泄露引用任务细节的 `ASSET_IN_USE`）；没有引用时才写 `ready -> deleted`。用户在运行任务期间提出删除，应让 UI/API 明确告知该资产仍被任务引用，不要暗中先标 deleted 导致 Worker 禁读。无引用时更新 `deleted_at/status` 后再提交。

**竞态证明与锁顺序。**所有涉及多输入的事务都按 asset ID 升序取得资产行锁，避免锁序反转。提交的 `FOR SHARE` 与软删除的更新行锁冲突：提交先锁时，删除等待并在提交后看见有效引用而拒绝；删除先更新时，提交等待并在 `READ COMMITTED` 下对更新后的行重新判定，因状态已不是 ready 而拒绝。只给提交加锁而不改删除路径不构成保护。purge 只处理已删除资产，新的引用只接受 ready；purge 认领查询仍必须在锁定资产行后排除有效引用，并保持“短事务认领、提交后删除对象存储”的现有模式。引用释放与 purge 竞争时，未提交释放仍视为有效引用并跳过本轮清理；后续 sweep 再处理。

**Worker 与对象存储。**Worker 不从 payload 直接取 `storage_key` 或 URL。按 `task_id + input_role` 联查引用和资产，验证任务 owner 与资产 owner 一致、引用仍有效、资产有对象存储内容；再通过服务端专用资产读取仓储按内部 key 获取字节。用户会话的 `requireOwnedAssetContent` 不应直接复用为 Worker 授权 API。Worker 对象存储读取失败必须在任何 Provider dispatch 前失败，不得静默退化成无输入任务。

**引用释放与恢复。**`queued`、`running`、运行中的 cancel request、自动重试排队及租约恢复到 queued 均保留引用。排队取消只有在 `cancelled` 与引用释放同一事务提交后才能释放；运行取消必须等 Worker 确认并写入 `cancelled`。成功、不可恢复失败、放弃和终止租约恢复，应在确定任务不可再执行/恢复后与引用释放原子提交。`failed` 当前可由管理员恢复，不能一律视作不可逆；恢复操作必须在同一事务重新确认引用及资产仍可读，否则恢复拒绝。`unknown` 是 Provider 调用状态而非任务状态；任何可能已 dispatch 且待核查的 unknown 输入都应保留，直到幂等重试/上游核对完成且任务确实不可恢复。任务删除策略或长期恢复保留期限需在实现前明确，避免永久占用对象但也不提前破坏恢复。

**必须覆盖的写状态点：**实施时逐一检查 `taskCancellation.cancel`、`taskQueue.recoverExpiredTasks`、`completeTask`、`failTask`、`abandonTask`、`cancelClaimedTask`、`taskResume.requeueTaskForResume` 及 `taskExecutor.finalizeSuccess`；任何会转回 queued 的分支均不释放引用。额度结算不是引用释放机制。若无法原子地在现有多处状态转换中同步引用，应先收敛服务端终态事务入口，再开放输入任务。

**迁移和权限。**预计需要新增递增 Drizzle SQL migration，并同步 `schema.js`、最小化 Web/Worker/cleanup 读取和写入权限、迁移门禁及 isolated PG fixtures。不得回改历史迁移。cleanup 角色应只能查询释放状态/终态投影，不应取得原始输入或 broader asset 读取权限。当前没有执行迁移或授权。

## 4. 模型目录、路由与快照

- operation 分别使用 `video.generate_from_image` 与 `video.edit`；只有 logical model、verified provider model 和 primary binding 三者都声明同一 operation，且媒体类型、版本、参数交集完整时，目录才可展示该模式。
- Studio picker 应消费服务端目录的 operation/mode DTO；静态注册表只能负责展示元数据，不可授权生成。若目录接口只公开 `studioModeIds`，该字段必须由服务端能力事实导出且不能替代服务端提交校验。
- 为新增非整数输入定义版本化参数 schema 子集，至少明确 required/optional、类型、数量限制、媒体 MIME/字节/时长限制和额外字段策略。当前 `acceptsInteger` 仅支持整数 schema，不能假设它已能验证 UUID/引用对象。
- route snapshot 应包含 operation、logical model/catalog version、provider/binding、adapter 与 request/response mapping 版本，以及输入契约/schema 版本或不可变摘要。快照不得包含密钥、公网可访问长期 URL或可变的客户端 metadata。
- 输入资源 ID 与规范化生成参数属于请求 fingerprint。对于重试/恢复，必须沿用任务首次批准的 operation/schema/资产引用；禁止静默按当前目录改路由、改资源或切换不同输入。

## 5. 计价与额度门禁

- 阶段 6 当前确认的视频基础模板为视频时长 + 帧率；具体 provider/模型的价格规则仍须有经批准版本。I2V/V2V 是新增 operation，不能自动沿用 T2V 价格或默认免费。
- quote 校验必须分别接受精确字段集并计算规范化输入。若参考视频时长会改变供应商或用户价格，必须以可信媒体元数据参与 quote snapshot；如果计价规则不支持该维度，应拒绝启用该 operation。
- 图片输入可能影响质量/请求方式，但不应由用户提交一个可篡改的“折扣/价格”字段。所有计费来源、舍入、上限、超额承担者和实际供应商账单差异策略需要被服务端版本化规则覆盖。
- 当前计价模块不是已接好的任务提交收费链，且生产收费默认关闭。任何新增真实 Provider operation 之前，必须先确认用户额度冻结、预 dispatch 释放、已 dispatch 成功/失败/unknown 状态的既有计费语义能覆盖新任务；不得因 API 可入队便开放收费。

## 6. Worker 与 Provider Adapter

- Worker 按批准 task type/route snapshot 选择 adapter operation profile。Provider 只能收到经服务端解析的输入对象及受信配置；绝不能由客户端选择 upstreamModel、endpoint、URL、credential 或 mapping。
- Adapter 负责把 PaintTrack 资产引用转换为该具体上游协议要求的文件/受控 URL/JSON/multipart形状；响应继续通过现有任务状态、结果获取、私有资产归档与 owner 授权流程。
- 一个 Provider 的 I2V 支持不代表其 V2V 或其他模型也支持。每个 operation profile 必须有 fake HTTP 请求/响应 fixture 和能力验证；公开目录不得仅凭模型名称、`/v1/models` 或静态 Studio 列表启用能力。
- submit/query/content 的未知结果继续使用现有 `unknown` 冻结语义：不得因超时盲目重提、自动退款或把未知变为供应商失败。输入下载失败若发生在 dispatch 前，可按未派发失败处理；dispatch 之后状态需根据可验证的 provider 事实裁决。

### 6.1 上游要求公网直链，与私有存储模型冲突（2026-12-04 新增阻断）

`docs/ImplementationPlan/myvigna-api-guide.md` 第 8 章参数要点原文：

> 参考图必须是**公网 HTTP(S) 直链**，不支持本地上传（会报 `Video references require public HTTP(S) URLs`）。私有存储请生成有效期 ≥30 分钟的签名链接。

这条直接推翻本稿 §6 第二句的隐含假设。「Worker 按任务引用读取私有对象」只解决了一半问题：Worker 能读到字节，但**上游不接受字节、也不接受本地上传**；V2V 若走 `video_url` / `reference_videos`，同样只认公网直链。

当前仓库没有任何签名 URL 能力：`lib/server/storage/fileObjectStore.js` 与 `memoryObjectStore.js` 只提供 `putObject` / `getObject` / `deleteObject` / `hasObject`，资产的读取授权是「所有者认证后由服务端读」，不存在对外可访问的短期凭据。

三个候选路径及代价：

| 路径 | 可行性 | 代价 / 风险 |
|---|---|---|
| 签名 URL（≥30 分钟） | 需新建能力 | 一条带凭据性质的 URL 交给第三方；上游日志、转存或泄漏即意味着该素材在窗口内对持有链接者开放。需单资产单任务绑定、不可枚举、可撤销、过期即失效，且窗口下限由上游规定为 30 分钟——与「最小暴露」原则直接冲突 |
| 自建公网中转端点 | 需新建能力 | 等效于签名 URL，另加常驻公网服务、带宽与可用性维护；与个人开发者的 ¥100–200/月预算约束冲突，不默认引入 |
| Base64 / data URL | 仅生图编辑接口支持 | 视频参考明确要求公网直链；视频上限 50 MB，base64 膨胀后不可行 |

**结论：**在「是否允许把用户私有素材以可外部访问 URL 的形式交给第三方」这一产品与合规决定作出前，I2V/V2V 不能进入 fake adapter 之后的真实链路。本地 fake HTTP 验证仍可做（fixture 自己决定字段形状，用于锁定映射与错误语义），但**不得**据此对外宣称可用或已连通。

需要用户决策：

1. 是否接受「生成 ≥30 分钟有效的签名 URL 并交给上游」？若接受，需同时定义：URL 绑定粒度（单资产/单任务/单次 dispatch）、撤销与审计、上游失败重试时是否复用同一 URL、以及 URL 泄漏后的处置。
2. 若不接受，则 MyVigna 该分组模型上的 I2V/V2V 不可行，应改为：仅做 V2V 且上游支持二进制上传的供应商，或把该能力从阶段 9 移出。

### 6.2 分辨率维度在 payload 与计价模板里都不存在（2026-12-04 新增）

用户给出的上游视频参数面板与价目表：视频可选**时长 / 比例 / 清晰度（480p、720p、1080p）**，且清晰度是
**模型级可选集**（A 模型只能 480p，B 模型可选 720p/1080p）。计费口径为「分辨率 × 时长」：
480p 0.5/秒、720p 0.7/秒。

现状两层都不支持：

| 层 | 现状 | 后果 |
|---|---|---|
| 提交 payload | `video.generate` 只有 `logicalModelId`/`prompt`/`durationMs`（`fps` 可选），**无分辨率字段** | 用户无法指定档位，实际档位由上游默认决定 |
| 计价模板 | `video_duration_fps` 只有 `durationBands` + `fpsRates`，**无分辨率维度** | 480p 与 720p 同时长算出同一个价 |

若上游默认出 720p（0.7/秒）而按单档 0.5/秒收，每单少收 28.6%；反向设置则对 480p 用户多收 40%。
**视频链路当前未打通（无适配器、task type 关闭），所以不产生错价**；但解冻前必须先补，否则一上线就错。

### 6.3 上游真实参数形状（2026-12-04 据 `myvigna-api-guide.md` §9/§11 补）

§6.2 原本只能凭用户描述推断。指南给出了确切字段，与我们的契约**三处不一致**：

```json
POST /v1/videos
{"model":"…","prompt":"…","seconds":5,"size":"720p","aspect_ratio":"16:9"}
```

| 项 | 上游 | PaintTrack 现状 |
|---|---|---|
| 时长 | `seconds`（整数秒） | `durationMs`（毫秒）——需换算，不是改名 |
| 分辨率 | `size`，值是**字符串枚举**（`480p`/`720p`/`768p`/`1080p`/`2k`） | **无字段** |
| 比例 | `aspect_ratio` | **无字段** |
| 帧率 | 示例中**没有** `fps` | payload 有可选 `fps`，计价模板还有 `fpsRates` |

分辨率不是全局枚举，而是**按模型族**的：

- `minimax-h3-*`：`size` 取枚举，**不支持写 `1920x1080`**，且 `minimax-h3-f` 只支持 480p/768p/1080p、**不支持 720p**；
- `wan3-*`：**必须用 `size`**，传 `resolution` 会报 `plugin_usage_invalid`；
- `rh-h3-video` / `sd-rh-h3`：用 `usage.size` 传**比例**（`16:9`），不是分辨率；
- `sd-*` / `seedance-*`：常见 `720p`，按模型说明。

结论与 §6.2 一致，但依据从「用户描述」升级为「上游文档」：`resolution` 必须来自**模型能力声明**，
不能做成全局枚举；参数名甚至可能是 `size` 还是 `usage.size`，这属于模型族 profile，不能统一拍平。

### 6.4 计费有两种模式，模板必须能表达（2026-12-04 新增）

指南 §11 把视频模型分成两类，价差极大：

| 模式 | 计价 | 例 |
|---|---|---|
| 按秒 | 单价 × 实际时长，**分辨率分档** | `sd-2.0`：480p ¥0.575/秒、720p ¥0.92、1080p ¥2.07、4K ¥4.6 |
| 按条 | **固定总价**，与时长无关 | `sd2.0-fast-933-线路1` ¥3.6/次、`wan3-720p-20s` ¥3.45/次 |

两个必须注意的边角：

1. **并非所有模型都分档**：`sd-fast`、`sd2.5-pro` 单一价；`sd2.5-多尺寸301010-线路1` 480P/720P/1080P **同价**。
   所以配置要允许「单一价」与「按档价」两种形态，不能强制每档填一个数。
2. **seedance 带参考视频时计费时长 = 生成时长 + 参考视频总时长**（§11.1 注）。V2V 的计价输入因此
   包含参考视频时长，而我们的 payload 契约里没有这个维度——解冻 V2V 前必须一并补。

另外上游是**预扣制**：提交时按「最大时长 × 最高分辨率」预扣，完成后按实际结算（§11.3 第 6 条）。
这与现有 `credit_reservations` / `credit_settlements` 的模型一致，方向不用改；但意味着**分辨率档必须在
提交时确定**——不能"先按 720p 预扣、出片后按 1080p 结算"，否则预扣额会低于真实成本。

建议做法（未实施）：

1. payload 加分辨率字段，取值来自**模型能力声明**（含上游参数名是 `size` 还是 `usage.size`），
   而不只是加一个全局枚举；
2. payload 加 `aspectRatio`；
3. 计价新增 `video_resolution_duration`（按秒 × 分辨率档）与 `video_per_item`（按条固定价）两种模板，
   并为「不分档」模型保留单一价形态；
4. 时长字段与上游对齐时注意单位：`durationMs` → `seconds` 需要整除校验，不能悄悄四舍五入。
3. 能力闸门：请求的 `resolution` 不在该模型声明集合内时失败关闭，不允许「就近取档」。

注意：试跑 CLI（`localVideoTrialProfile` / `resumeTrialWorker`）已能传 `resolution: '480p'`，
说明试跑链路比提交契约更早具备这个概念。补齐时应以试跑参数形状为参照，避免出现两套命名。

## 7. 安全与资源限制

实现前为每个 operation 和 binding 确定服务器端上限：输入个数、单文件/总字节、MIME allowlist、时长/分辨率/帧率、prompt 长度、解析超时、HTTP connect/read timeout、重试与内存预算。没有来自可信协议/适配器验证的数据时保持未启用，不用猜测值。

至少覆盖：跨账号/不存在/已删除/未 ready 资产的统一拒绝；媒体类型不符；畸形或超大文件；伪 MIME/扩展名；解码失败；存储丢失；对外传输禁止重定向与内网目标；短期传输能力的重放/过期；软删除与清理并发；Worker 重启恢复；用户错误响应不泄露资产存在性、storage key 或供应商敏感内容。

## 8. 分阶段实现与验收门禁

所有阶段均需单独授权；本设计稿不包含其实现授权。

1. **产品决策：已确认。**I2V 单张必需起始图、V2V 单条必需源视频、两者 prompt 必填；使用 PaintTrack 私有 assetId；任务终态前保留被引用输入；只对一个具体 Provider/model profile 做本地 fake HTTP 验证；价格规则及可信媒体元数据未就绪前保持关闭且不收费。真实 Provider、生产写入和迁移不在该确认范围内。
2. **无 Provider 的纯契约门禁：已完成（2026-12-04）。**`VIDEO_INPUT_OPERATIONS` + `validateVideoInputPayload` 定义了封闭字段集契约（单素材、UUID、整秒时长、prompt 非空），`tests/videoInputPayload.test.js` 覆盖多键、字段互换、畸形 UUID、空白 prompt、非整秒与超长 prompt；`validateCreateTaskRequest` 仍以 `UNSUPPORTED_TASK_TYPE` 拒绝两个类型，作为能力闸门的硬断言。路由参数校验同步从失败开放改为失败关闭。
3. **资产引用生命周期：已在隔离 PG 验证。**`0043` 提供引用事实表与软删除触发器；`taskInputAssets` 在提交事务内按 assetId 排序加 `FOR SHARE` 后写引用，软删除把 `P0001` 映射为 `ASSET_IN_USE`，清理认领与积压统计排除活跃引用，Worker 按 `task_id + input_role` 读私有对象；runtime/worker/cleanup 只拿列级最小授权。隔离库验收已证明「提交与软删除并发只有一方成功」（持锁期阻塞、提交后被拒）、「清理不删被引用对象」（含已删除但仍带活跃引用的历史行）、「幂等重放不重复建引用」。剩余阻断不是这套机制，而是：既有开发/生产库未执行 0043 与重新授权、task type 未开放、计价与可信媒体元数据未就绪。
4. **报价与可信路由：**为新增 operation 编写精确 quote inputs、能力 schema、快照版本与绑定匹配测试；在交易协调未覆盖前不得把任务接入付费路径。
5. **Fake adapter：可在 §6.1 决策未定时先行。**仅用本地 fake HTTP 验证 I2V/V2V 的 request mapping、超时、未知提交、查询、归档和 owner 内容读取；fixture 自行决定字段形状，不访问真实 Provider。**但 fake 通过不等于链路可用**：真实上游要求公网直链，签名 URL 方案未决策前不得据此开放任何真实路径。
6. **本机合成端到端：**在新隔离资源及经单独授权的环境中验证提交、Worker 执行、结果归档及历史展示。不得复用日常开发库做 fixture，不因本稿预先启动数据库或服务。
7. **真实 Provider 试跑：**必须另行取得当次模型、次数、提交/查询/下载许可与对应凭据范围；按现有 #170 permit/gate 单独执行。本设计稿不授予任何真实请求、模型探测或费用许可。

## 9. 关键测试矩阵

| 区域 | 必须证明 |
|---|---|
| Submit validator | 两类 task type 各自严格字段白名单；必需输入、类型、格式、数量、参数和总 payload 上限；未知 URL/Provider 字段拒绝 |
| Idempotency | taskType、assetId、prompt 或规范化参数不同均不复用同一请求；同请求重放不换资源 |
| Asset authorization | 当前 owner + ready + 未删除 + 正确 mediaType；不存在与他人资源对外同码；无法读取/损坏对象不派发 |
| Concurrent lifecycle | 任务接受与软删除/物理清理并发有确定结果；活跃任务的输入在恢复前后仍可访问或明确终止 |
| Model capability | logical model、provider model、binding operation/schema/profile/version 同时匹配；任意缺失均 fail closed |
| Pricing | I2V/V2V 精确输入映射、资源元数据可信来源、版本快照、整数精度/上限；未配置不得 quote |
| Adapter fake HTTP | 正确 endpoint/profile 与输入映射、无客户端 URL/凭据、拒绝 redirect、有限字节/超时、脱敏错误 |
| Worker recovery | 已 dispatch unknown 不重提、不自动退款；任务恢复使用原 route/schema/input snapshot |
| Archive/UI | 成功结果仍由任务 owner 私有归档；历史 DTO 只含授权结果；I2V/V2V 不误显示为 T2V |
| Runtime evidence | 代码/离线、隔离 PostgreSQL、浏览器目击、真实 Provider 分级记录，低层测试不升级为高层通过 |

## 10. 已确认决策与批准边界

用户已确认采用本稿推荐基线：I2V 单张必需起始图片、V2V 单条必需源视频、两者 prompt 必填、仅引用 PaintTrack 私有 assetId；已接受任务在终态前保留其输入引用；首轮仅对一个具体 Provider/model profile 做本地 fake HTTP 验证，不触发真实请求；价格规则或可信媒体元数据未就绪时不开放且不收费。

**当前技术阻断（2026-12-04 更新）：**原有两条阻断中，资产生命周期已解决——`0043` + `taskInputAssets` 已在一次性隔离 PostgreSQL 上验证「提交与软删除并发只有一方成功」「清理不删被引用对象」「重放不重复建引用」。**仍有两类阻断：**

1. **计价未就绪。**`pricingQuote.js` 只接受 image.generate / video.generate 的精确字段集，没有 I2V/V2V 模板；且该报价服务本身尚未接成生产 task/quote/reservation 协调链。按已确认规则，价格规则就绪前不开放、不收费。
2. **上游素材传输方式未决策（新增，见 §6.1）。**MyVigna 要求参考素材为公网 HTTP(S) 直链，私有存储需 ≥30 分钟签名链接；当前存储层没有任何签名能力。在「是否允许把用户私有素材以可外部访问 URL 交给第三方」决策前，真实链路不可推进。

在以上两项闭环前，I2V/V2V 不加入生产任务白名单、不开放目录/UI、不进入计价或 Worker。

**批准边界：**上述确认锁定产品规则，并允许本地、离线、无副作用的契约门禁；不授权数据库迁移、业务数据库写入、生产变更、收费、真实 Provider 请求或发布。任何需要这些动作的后续切片须单独列明授权范围与验收门禁。签名 URL 能力属于新增对外暴露面，**必须单独授权**，不得作为实现细节顺带引入。
