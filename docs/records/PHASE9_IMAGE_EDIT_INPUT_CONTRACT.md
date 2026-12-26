# 阶段 9 · 图生图（image.edit）输入契约与实施记录

**创建：**2026-12-04
**关联执行卡：**§10.4 #95（初版 #93，其后 #94 取证、#95 目录能力位）
**状态（2026-12-04 基线）：**契约、引用层、尺寸规则、计价模板、离线适配器、目录 operation 与能力位（`inputAssets` / `qualityTiers`）已就位；当时普通提交白名单与 Worker 启动白名单未开、无生效价格版本。

> **状态更新（2026-12-17）：**参考图上传和 Studio `image.edit` 操作已在本机 `--controlled-image` 受控合成宿主中通过用户目击：原生选图、提交与结果归档成功。另新增普通 Mock 显式 `dev:mock:image-edit` 档，门禁、目录、提交与 Worker 接线已完成，参考图相关离线定向回归 133/133 通过；普通 `dev:mock` 默认仍关闭 `image.edit`。普通 Mock 实际启动与 Studio 上传/提交/归档验收按用户要求延期。全局 `SUPPORTED_TASK_TYPES` 仍不含 `image.edit`；显式 Mock 与受控 Worker 输出固定合成 PNG，不代表真实 Provider 或实际编辑效果。受控目击见关联的 `PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md` §18 与 `HANDOFF_2026-12-14.md` §0.9；最新执行状态以总体计划 §10.4 为准。

> 这份文档只讲图生图。图生视频 / 视频转视频在 `PHASE9_VIDEO_TASK_INPUT_CONTRACT_DESIGN.md`，
> 两者共用一套输入素材引用机制（`0043` + `taskInputAssets`），但上游传输方式完全不同，
> 不要互相套用结论。

## 1. 上游事实

| 项目 | 结论 | 依据 |
|---|---|---|
| 参考图接口 | `POST /v1/images/tasks/edits`，**JSON**：`images[].image_url` | §7 样例、§10「通用规则」 |
| 请求体上限 | **20 MB** | myvigna-api-guide §8 原文 |
| 参考图可接受的形态 | 公网直链、`data:image/...;base64,...`、multipart 文件直传（**按模型族**：原生 GPT / Seedream / Gemini 走 JSON，普通 GPT 档才走 multipart） | §7 示例、§10「通用规则」 |
| 参考图**建议**上限 | 单张 ≤1.4 MB、单边 ≤2048；超了「容易 400 或超时」 | §10 注意事项 2 |
| 是否需要公网 | **不需要**。data URL 与 multipart 都由上游直接接收字节 | 同上 |
| 结果保留 | 约 24 小时，实际以回执 `expires_at` 为准 | §8 |
| 幂等 | 每次新生成用新幂等键；网络恢复沿用原键与完全相同请求 | §8 |

这与 I2V/V2V 的关键差异：**图生图不需要公网可达的素材出口**。视频接口只收公网
HTTP(S) 直链，所以 I2V 被「有没有公网实例」卡住；图生图没有这个约束，本地即可闭环。

### 1.1 请求形状（2026-12-04 已确证）

`tasks/edits` 收 **JSON**，参考图放 `images[].image_url`，值可以是公网直链，也可以是
image data URL。依据是仓库内的 `docs/ImplementationPlan/myvigna-api-guide.md`：

- §7 给出原生 GPT 图片档的样例：`Content-Type: application/json` +
  `"images":[{"image_url":"data:image/png;base64,…"}]`；
- §10「通用规则」写明参考图走 `POST /v1/images/edits`、`images[].image_url`
  **（公网直链或 image data URL）**，且 `multipart` 只给「普通 GPT 图片档」用。

所以「JSON 还是 multipart」不是全局答案，而是**按模型族**分的：

| 模型族 | 参考图入参 | 本适配器 |
|---|---|---|
| 普通 GPT 图片 | multipart（`image` 字段可重复） | 未实现 |
| 原生 GPT 图片（`gpt-image-*`） | JSON `images[].image_url` | **已实现** |
| Seedream / Gemini | JSON `images[].image_url`，但无 `quality` 字段、尺寸规则不同 | 未实现 |
| Midjourney / Niji | 专用 `-ref` 别名（自动按带参考图计费） | 未实现 |

**绑定约束**：当前适配器只实现 JSON 这一支，只能绑定原生 GPT 图片档。换族必须先改
`buildEditRequestBody` 与 `quality` 字段的处理，不能只换模型名。

## 2. 已实现（#87）

| 层 | 内容 |
|---|---|
| 参数契约 | `taskSubmission.IMAGE_EDIT_KEYS`：`logicalModelId`、`prompt`、`aspectRatio`、`qualityTier`、`size`、`outputCount`、`imageAssetId`，**字段集合封闭**（多一键即拒） |
| 输出参数 | 与文生图共用 `validateImageOutputParams`：`aspectRatio` ∈ auto / 5 个 preset / custom，`qualityTier` ∈ `1k`/`2k`/`4k`，`size` 必须与模式自洽（#88 扩维） |
| 引用角色 | `TASK_TYPE_INPUT_ROLES['image.edit'] = ['source_image']`；`TASK_TYPE_ASSET_KEY['image.edit'] = 'imageAssetId'` |
| 引用派生 | `inputAssetsFromPayload` 是引用的唯一来源；`taskService.submit` 拒绝外部 `inputAssets`（`TASK_INPUTS_NOT_ACCEPTED`） |
| 体积上限 | `MAX_SOURCE_IMAGE_BYTES = 1.4 MB`：提交侧看 `assets.size_bytes`，Worker 侧 `assertSourceImageBytes` 按真实字节复核 |
| 路由 | `image.edit` 必须有可信 route snapshot；并要求 `providerModel.capabilities.inputAssets` 含 `source_image` |
| 适配器 | `myvignaImageProvider.submit` 按 `taskType` 分流：`image.edit` → `POST /v1/images/tasks/edits`，参考图以 data URL 内联（#93） |
| 数据库 | 复用 `0043_task_input_assets`（主键 `task_id + input_role`，`source_image` 角色已支持），**无新迁移** |

### 2.1 为什么是 1.4 MB

取的是上游自己对参考图的建议值：`myvigna-api-guide.md` §10 注意事项第 2 条——
「参考图建议单张 ≤1.4 MB、单边 ≤2048；过大的图先压缩，否则容易 400 或超时」。

曾经的 8 MiB 是**另一个口径**的产物：按请求体上限 20 MB 减去 base64 的 4/3 膨胀倒推。
那个推导本身没错（8 MiB 确实进得去），但它回答的是「请求体装不装得下」，而决定成败的是
「上游对参考图的建议上限」。两者混用会得到「我们的门禁放行、上游直接 400」——数字对、判据错。

该限制**只作用于「作为参考图提交」**，不改资产库自身的存储上限：用户存高清原图是合理需求。
**已知产品缺口**：目前没有客户端压缩，超过 1.4 MB 的原图会被挡住，得用户自己先压。

### 2.2 为什么拒绝外部 `inputAssets`

原 HTTP 层只传 `payload`，`inputAssets` 恒为 `undefined`，引用链在真实路径上从未接通。
补上时若允许调用方另传一份，就会出现「引用 B、意图 A」：B 被锁住并阻止删除，Worker 却按
`payload.imageAssetId` 指到的 A 构造请求——两边对不上，还都自认为正确。让 payload 成为唯一
事实来源后，幂等指纹、引用行、执行意图三者天然对齐。

### 2.3 尺寸规则（#88）

上游图片接口接受任意 `宽x高`，UI 上的「比例 + 清晰度」只是折算成具体尺寸的便捷入口。
因此尺寸不是 15 个固定值的枚举，而是三条路径：

| `aspectRatio` | `size` 的来源 | 校验 |
|---|---|---|
| `auto` | 固定 `1024x1024`，实际尺寸由上游决定 | 必须等于 `AUTO_SIZE` |
| 5 个 preset（`1:1`/`16:9`/`9:16`/`4:3`/`3:4`） | `sizeForPreset(比例, 档位)`：长边定档 1024/2048/4096，短边按比例对齐 16 | 必须等于算出的值 |
| `custom` | 调用方直接给 | 整数、256–4096、总像素 ≤ 4096²；**不强制 16 对齐** |

锚点是实测值：`16:9 + 2k = 2048x1152`。上游 UI 对 `4:3 + 1K` 显示 `1152x864`，而长边定档
算出 `1024x768`——差异来自上游按短边基准取整，该规则既非接口约束也无法用有限数据点反推，
所以不复制；需要那个具体值时走 `custom`。

`size` 始终显式存在于 payload：幂等指纹按收到的 payload 计算，若服务端事后补齐，重放会匹配不上。

### 2.4 计价模板（#90 建立，**#98 已改为按张**）

最初的 `image_quality_quantity`（以 `qualityTier` 为查价键、`per_unit` 单价 × 张数）
**已废弃并从代码移除**：上游对图片按张收费、档位不改变上游成本，且实测不遵守 `size`，
按档定价等于卖一个交付不了的承诺。

现在的模板是 `image_unit_quantity`：配置只有 `maxOutputCount` 与**单一** `unitPriceTenths`，
`qualityTier` 与 `size` 仍写进报价快照（取证「这一单请求了多大」），但**不参与查价**。
换成新模板而不是「三档填同一个价」，是因为后者会留着 `qualities[]` 这个形状——
下一个人改掉其中一个单价就会悄悄变回按档定价，而且没有任何校验能挡住它。

旧模板 `image_resolution_quantity` 按 `size` 精确查表，保留不动以兼容历史配置；
新模型应用新模板，否则自定义尺寸会落到 `RESOLUTION_UNMAPPED`。

**缺口（2026-12-04 查到，同日 #99 已修复；下表留作记录）：** 按张模板一度只在报价侧生效，其余消费点仍写死旧模板枚举。

| 位置 | 现状 | 触发后果 |
|---|---|---|
| `lib/server/tasks/pricingPersistence.js:56` | 一致性判断写成 `templateType === 'image_resolution_quantity'` | 发 `image_unit_quantity` 版本必 `TEMPLATE_MISMATCH`，**一版都发不出去** |
| `drizzle/0030_charged_task_submission.sql:55` | 数据库独立复算只走旧模板分支 | 按张版本落到 `ELSE RAISE`，`CREDIT_CHARGE_INVALID`（23514） |
| `drizzle/0037_admin_pricing_version_projection.sql:27,30` | 模板白名单只有两个旧值 | `admin_pricing_tier_summary` 返 NULL → 后台把该版本显示成「不支持的模板」 |
| `lib/adminPricingData.js:73`、`lib/adminPricingReadData.js:37`、`lib/server/adminPricingProjectionRead.js:65`、`components/AdminPricing.js:75` | 同上，只认旧模板 | 投影里一出现按张版本即 `ADMIN_PRICING_DATA_INVALID` |

没炸的原因是**从未发布过按张版本**，且 `PAINTTRACK_CHARGED_SUBMISSION` 默认关闭（关闭时走免费提交，
完全不查价）。**修复见 `docs/records/PHASE9_IMAGE_UNIT_PRICING_WIRING.md` 与迁移 `0044`**：
模板→媒体类型收敛到 `lib/pricingTemplates.js`，两个已有 owner 函数以 `SET ROLE` + 临时 schema CREATE 替换
（本项目第一条替换型迁移，不 `DROP`、不改属主与 ACL），并顺带补上复算函数从未认识的 `image.edit`。
`0044` 目前只在真实库事务内验证并回滚，**尚未 apply**。

### 2.5 清晰度档受模型档位限制（#95 已实现并强制）

`qualityTier`（1k/2k/4k）不是我们能随意承诺的能力，它由**模型名**决定。上游 §10 的档位表：

| 档位（模型名写法） | 支持的分辨率 |
|---|---|
| `gpt-image-2.5` / `-flare` / `-sunburst`（无后缀） | **仅 1K，无超分** |
| 同族加 `（4k）` 后缀 | 支持 1/2/4K |
| 同族加 `（稳定）` 后缀 | 支持 1/2/4K |
| 同族加 `（原生高质量/中质量/原生）` 后缀 | 支持 1/2/4K |

拿 `gpt-image-2.6-flare` 提交 `2048x2048`，是在向上游要它给不出的东西。

**现在的处理方式（不是"开放前再补"，已经落地）：**

1. `modelQualityTiers.qualityTiersForModelName(name)` 按上述规则算出档位集，认不出的名字一律
   只给 `1k`。**保守优先**：多声明比少声明危险——少声明只会让用户在路由阶段收到明确拒绝；
   多声明会把上游不支持的尺寸发出去，要么 400，要么静默降档后照价收费。
2. 目录绑定在 `providerModel.capabilities.qualityTiers` 声明，真实试跑档与合成档都已声明。
3. `modelRouteResolver.assertGenerationParameters` 对 `image.generate` 与 `image.edit`
   **统一强制**：缺声明、空声明、声明里混入契约外档位、档位不在声明内，全部
   `MODEL_PARAMETERS_UNSUPPORTED`。没有"没声明就按默认档放行"的兜底。

一个必须记住的边界：**全角模型名进不了试跑档**。`MODEL_NAME_PATTERN` 只接受
`[A-Za-z0-9._:-]`，而文档里的档位后缀写作 `（4k）`。所以实际可用的是同一模型的 ASCII
写法（`-4k` / `-2k` / `-stable`），推导函数对两种写法都识别，但 `PAINTTRACK_TRIAL_MODEL`
填全角会直接 `PAINTTRACK_TRIAL_MODEL_INVALID`。

## 3. 适配器与参考图取用（#93）

### 3.1 职责划分：适配器不碰数据库

`submit` 收到的 `request` 只多一个 `sourceImage: { bytes, mimeType }`；字节从哪来由**执行器**负责：

| 层 | 做什么 | 不做什么 |
|---|---|---|
| `taskExecutor.loadSourceImage` | 按「任务 → 引用行 → 同 owner 素材」反查 `storage_key`，读对象存储，按真实字节复核上限 | 不解析 HTTP、不拼请求体 |
| `myvignaImageProvider.submit` | 校验 MIME 白名单与体积、编码 data URL、拼 `images[]`、发请求 | 不查库、不认 URL、不认 storage key |

这样拆的两个理由：fake HTTP 才能在不连数据库的前提下覆盖整条提交路径；
`payload.imageAssetId` 在执行期**一个字段都不采信**，归属只由引用行与 owner 决定。

### 3.2 失败分级（这层最容易把病压成同一个码）

| 情形 | 错误码 | 是否重试 |
|---|---|---|
| 没有对象存储 / 引用行不在 / 对象不存在 | `INPUT_ASSET_UNAVAILABLE` | 否（重试一万次也不会变出来） |
| 存储读抛出（权限、磁盘抖动） | `INPUT_ASSET_READ_FAILED` | 是 |
| 真实字节超过 1.4 MB | `INPUT_ASSET_TOO_LARGE` | 否 |
| 适配器侧缺图 / 非法 MIME / 超限 | `INVALID_REQUEST` | 否 |

读图发生在**建账本之前**：读不到就根本没有"已提交"这回事，直接终结任务。
若放在 `beginProviderCall` 之后，就会留下一条 `submitting` 记录，随后被当作未知提交冻结、
需要人工对账——那是自己制造的问题，不是上游造成的。

### 3.3 请求形状（已确证，见 §1.1）

`buildEditRequestBody` 产出「生成请求的全部字段 + `images: [{ image_url: 'data:<mime>;base64,…' }]`」。
选 data URL 的原因是 PaintTrack 没有签名 URL 能力，私有存储里的素材无法公网可达；
而 §1.1 已确认 data URL 与公网直链同样被接受。

即便如此，请求体仍单独抽成导出函数：换模型族（multipart / 无 `quality` / 专用别名）时
改动范围被限制在一个函数内，不牵动契约、引用、计价与执行器。

一个**已验证的相邻细节**：上游结果 JSON 里的 `data[].url` 是外部 CDN 链接，**下载时不要附本站 Key**
（§7）。本仓库的 `resultFetcher` 本来就不携带凭据，与之一致；而 `/tasks/<id>/result` 这类
provider 源站端点仍由适配器带 Bearer 取。两条路径不要混。

### 3.4 能力位与实际行为必须一致

适配器 `capabilities.inputAssets = ['source_image']`。路由层要求目录里的 providerModel 声明同名能力位，
两边都声明才放行。缺这一位的后果很具体：任务说"用这张图"，适配器默默按文生图发出去，
用户拿到的图与参考图无关，而链路里没有任何地方报错。

同一条思路的延伸（#95）：`qualityTiers` 也是**声明才放行**。声明位不是文档备注，
是路由阶段的实际门禁。

## 4. 目录与能力位数据（#95）

| 位置 | 声明内容 |
|---|---|
| 真实试跑档 `localImageTrialProfile.buildRealProfile` | `supportedOperations: ['image.generate','image.edit']`；`capabilities: { operations: 同左, inputAssets: ['source_image'], qualityTiers: qualityTiersForModelName(模型名) }` |
| 合成档 `controlledImageDevelopment` | 同上，档位固定 `['1k']`（合成图不受档位影响） |
| mock 档 `localMockCatalog` | 图片档补 `qualityTiers: ['1k']`；启动探针载荷补 `qualityTier` |
| `scripts/local-registration.js` 的目录行 | `supported_operations` 改为直接取 `publicModel.operations`，不再写死 `["image.generate"]` |

**声明能力 ≠ 开放能力。** 三道闸仍关着：`SUPPORTED_TASK_TYPES` 无 `image.edit`、
`worker/index.js` 的 `approvedTaskType` 只接受生图/生视频、无生效价格版本。
声明先就位，是为了让「开放」那一步只改闸门，不必再连带改目录与推导规则。

一个连带修正：Worker 的图片探测载荷原本只有 `{ outputCount: 1 }`，档位校验上线后它连启动
都过不去。现在统一用 `DEFAULT_IMAGE_PROBE_PARAMETERS = { outputCount: 1, qualityTier: '1k' }`，
宿主自检与 Worker 启动探针共用这一份常量（两处各写一遍，改一处忘另一处会变成
「宿主自检通过、Worker 启动失败」这种看起来毫无关联的故障）。要试 4K 的宿主必须
显式用 `probeParameters` 覆盖，`matchesProbePayload` 会把任务参数与探针逐键比对。

### 4.1 目录 DTO 也带档位（#96）

绑定里的 `capabilities.qualityTiers` 决定「路由收不收」，目录 DTO 里的 `qualityTiers`
决定「面板给不给看」。两者必须同源，否则要么面板无处可选，要么给出必然被拒的档位：

| 位置 | 变化 |
|---|---|
| `localImageTrialProfile` | `qualityTiersForModelName` 只算一次，绑定能力位与 `publicModel.qualityTiers` 共用同一数组 |
| `controlledImageDevelopment.publicModel` | 补 `qualityTiers: ['1k']`（合成图不受档位影响） |
| `catalogHttp.localMockImageCatalog` | 图片条目补 `qualityTiers: ['1k']`，与 `localMockCatalog` 的路由声明同值 |

**已知缺口：`model_catalog_public` 视图不含 `qualityTiers`。** 非受控目录路径返回的模型在前端
会被保守降级为「只有 1K」（`normalizeQualityTiers` 对缺失/非法声明一律给 `['1k']`）。
要放开必须扩一次投影（新迁移），本轮不做——少给能力只是没暴露，多给会让用户选中
一个路由必然拒绝、或上游静默降档后照价收费的档位。

## 5. 未实现与历史缺口

> 本节原始清单建立于 2026-12-04。参考图上传已由 #100 实施；受控 `image.edit` Studio 原生选图和提交又于 2026-12-16 由用户目击成功。以下仍未收口的能力需按本节标注的时间与范围判断，不能把历史缺口照搬为当前事实；全局状态与下一步以总体计划 §10.4 为准。

1. **已关闭：参考图上传入口。**`POST /api/assets`、资产归档权限与 Studio 上传组件已按本稿 §15 实现并在隔离 PostgreSQL 专项验收；客户端超限压缩见关联参考图上传设计 §17。2026-12-16 受控宿主中原生选图、上传、`image.edit` 提交及合成结果归档也已由用户目击，见 `PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md` §18。图生图可用范围仍受目录能力与宿主白名单约束，不代表普通 Mock 或生产路径普遍开放。
2. **全局提交白名单仍不含 `image.edit`**（有意为之）。它只可由受控宿主，或 development + 内部守卫 + Mock routing + 显式图生图开关的普通 Mock 档，通过
   `createRoutedTaskHandler({ extraTaskTypes: ['image.edit'] })` 注入；普通 `dev:mock` 默认关闭。
   加进 `SUPPORTED_TASK_TYPES` 会让生产免费提交路径建出永远没人领取的僵尸任务，见 §8.2。
3. **计价落地**：模板已按 #98 定为 `image_unit_quantity`（按张、单一单价），但**没有生效的价格版本**，
   报价服务也未接成生产协调链。
4. **上游不遵守 `size`**：请求 `1024x1024`，实测交付 **1254×1254**（§8.3）。
   #98 已据此放弃按档定价（改按张），所以这条不再威胁价格口径；但「面板写着 4K、实际交付多大」
   仍然由上游决定，UI 不得承诺具体输出尺寸。
5. **`qualityTier` 不影响上游 `quality` 字段**：适配器 `normalizeInput` 固定发 `quality: 'high'`，
   档位只改 `size`。若上游认 `quality`，这是漏接；若不认，按档计价就只能靠尺寸约定。
6. **UI 目击范围（2026-12-16 更新）**：受控 `--controlled-image` 宿主中的原生选图、`image.edit` 提交与结果归档已由用户目击，输出为固定合成 PNG。该证据不等于真实 Provider 编辑效果，也不覆盖普通 Mock/生产配置下的图生图可用性；尚未覆盖的界面和模式仍需按总体计划 §10.4 单独验收。
7. **后台可见的清晰度档**：`qualityTiers` / `inputAssets` 挂在 `provider_models.capabilities` 上，
   runtime 无权读，要展示必须扩 `admin_model_bindings_read` 这类 `SECURITY DEFINER` 投影（一次新迁移）。

## 6. 待验证

1. **清晰度能到哪一档，取决于绑定的模型名**：`-flare`/`-sunburst` 仅 1K（§2.5）。
   要 2K/4K 必须换成带超分后缀的完整模型名，且必须是 ASCII 写法。本轮真实试跑用默认的
   `gpt-image-2.6-flare`（1K），**没有验证 2K/4K**——换档前先确认模型名，别把「模型不支持」
   误判成「适配器算错尺寸」。
2. **其它模型族的请求形状未实测**：`-ref`（MJ）、无 `quality` 字段（Seedream/Grok/Gemini）、
   multipart（普通 GPT 档）都还只是文档结论。换族必须改 `buildEditRequestBody`，改完先用
   fake HTTP 用例确认形状，再花许可。
3. **档位推导规则的上游依据**：`qualityTiersForModelName` 是按 §10 的表反推的，没有逐个模型核对过。
   它是保守方向（认不出就给 1k），错了会挡住能力而不是放行错价；换模型时请顺手核对一次。
4. **参考图单边 ≤2048 尚未在代码里校验**：现在只有体积上限。本轮用的是 512×512，
   所以还没被这条建议值考验过；若真实调用因边长被拒，加一个只读文件头（PNG/JPEG 都只需前若干字节）
   的宽高解析即可。
5. **data URL 的实际上限**：1.4 MB 是上游对参考图的**建议**上限，不是 data URL 的硬上限
   （请求体 20 MB）。本轮 80 473 字节顺利通过，**更大参考图（接近 1.4 MB）未测**。
6. **计价口径已定（图片侧已落地，视频侧未落地）**：图片按张计费，文生图与图生图同价。
   #98 之后计价模板是 `image_unit_quantity`：配置只有 `maxOutputCount` 与一个 `unitPriceTenths`，
   **不存在按清晰度档的价格表**——档位与尺寸仍写进报价快照（取证「这一单请求了多大」），但不参与查价。
   原因有两条：上游对图片按张收费、档位不改变成本；且上游不遵守 `size`（请求 1024 交付 1254），
   按尺寸定价等于卖一个交付不了的承诺。视频按「分辨率 × 时长」（480p 0.5/秒、720p 0.7/秒），
   分辨率维度目前**在 payload 与计价模板里都不存在**，解冻前必须补，详见视频契约设计稿。

## 7. 验收

- `node --test tests/catalogImageCapabilities.test.js` → **6/6**（档位推导、真实档/合成档声明、
  缺声明即拒绝、换模型名即换档、全角名字被 `MODEL_NAME_PATTERN` 拒、目录 DTO 与绑定能力位同源）
- `node --test tests/modelRouteResolver.test.js` → **14/14**（新增 3 例：未声明/声明外档位/声明值非法）
- `node --test tests/imagePayload.test.js` → **9/9**（尺寸矩阵、自定义边界、**前端 `imageGeometry` 与服务端逐值一致**）
- `node --test tests/studioTaskClient.test.js` → **55/55**（payload 含 `qualityTier` 且 `16:9+2K → 2048x1152`、
  8 类非法尺寸在 fetch 前拒绝、目录档位缺失/非法降级 1K、UI 交互选 custom 提交 `800x600`、越界禁用生成）
- `node --test tests/imageEditPayload.test.js` → **10/10**
- `node --test tests/imageEditAdapter.test.js` → **10/10**（edits 端点、data URL 可逆、派发前拒绝、5xx 仍为未知提交、`status_url` 别名与指向他人任务时拒绝）
- `node --test tests/taskSourceImage.test.js` → **6/6**（引用反查、三种失败分级、读图早于建账本、字节确实交给适配器）
- `node --test tests/taskSubmission.test.js` → **14/14**（含尺寸模式三选一、档位必填、指纹覆盖尺寸）
- `node --test tests/pricingQuote.test.js` → **51/51**（#98 新增 4 例：档位与尺寸不改价、
  自定义与预设同价、配置拒绝含残留 `qualities[]` 与旧模板名、`image.edit` 同价且默认被拒）
- `node --test tests/acceptanceCleanup.test.js` → **11/11**
- `node --test tests/controlledTrialProfile.test.js` → **4/4**（缺省生图、`image.edit` 生效、
  未识别值直接拒绝、视频档忽略图片开关、两档互斥）
- `node --test tests/taskApi.test.js` → **29/29**（新增：默认宿主提交 `image.edit` 得
  `UNSUPPORTED_TASK_TYPE`；注入 `extraTaskTypes` 后得 201）
- `node --test tests/taskQueue.test.js`（`routePayloadScope` 断言含 `WHEN 'image.edit'` 分支
  与 `payload ? 'imageAssetId'`）
- 全量 `node --test tests/*.test.js` → **1492 tests / 1490 pass / 0 fail / 2 skipped**
- `npx eslint` 对 12 个改动/新增文件 → 0 error；`git diff --check` → 0

**能力闸门仍由断言钉住**：`SUPPORTED_TASK_TYPES` 不含 `image.edit`，合法 payload 经
`validateCreateTaskRequest` 仍得 `UNSUPPORTED_TASK_TYPE`；注入 `extraTaskTypes` 后必须 201。
只加白名单、忘了 Worker 领取条件时，队列断言会红。

**注意：本节的「未调用 Provider」已不再成立**——#97 做过一次经许可的真实调用，证据见 §8.3。

## 8. 真实试跑记录（#97，2026-12-04）

### 8.1 顺序：先用零成本档排掉闸门，再花许可

真实档一次提交就成功，是因为前面用**合成档**（`--controlled-image` + `PAINTTRACK_TRIAL_OPERATION=image.edit`）
把同一条 HTTP 路径跑通了：任务 `d7ae90a9-a10b-44b3-8290-3dbb3ea2d6f2` succeeded、`archive=ready`。
合成适配器不读参考图，但它证明了提交白名单、目录路由、Worker 领取、引用行写入、
`loadSourceImage` 读字节、归档这六段都通——剩下要验的就只有「上游收不收」这一件，正好可以用一次许可回答。

### 8.2 三道门，外加一道藏在幂等指纹里的门

设计上的闸是三道：提交白名单、Worker `approvedTaskType`、领取 SQL 的 `routePayloadScope`
（`ELSE false` 意味着前两道开了也没人领）。实际调试时发现第四道：

`requestFingerprint` 内部原本又调了一次 `validateCreateTaskRequest`，于是入口放行之后，
建任务时仍抛同一个 `UNSUPPORTED_TASK_TYPE`。**这个错误的误导性极强**：
日志显示 `operation=image.edit`、白名单确实注入了，错误码却和「入口没生效」完全一样。
修法是让指纹只做「规范化内容 → 哈希」，严格性交给 `validatePayload`（既有类型的指纹值不变）。

教训：同一张白名单被两处各判一次时，第二处必须能看出来。错误码相同时，加一条启动期可见的
`operation=` 日志比读代码更快定位。

### 8.3 唯一一次真实提交（许可 `trial-2026-12-04-1`）

| 项目 | 值 |
| --- | --- |
| preflight | `ok:true`、`adapter.built:true`、`credential.present:true`（51 字节）、0 次外部请求 |
| 模型 / 操作 | `gpt-image-2.6-flare` / `image.edit`，`qualityTier=1k`、`aspectRatio=1:1` |
| 许可 | submit 1 / query 12 / download 1 |
| 任务 | `43e40253-08b2-49f4-b6de-79669171751b` → `succeeded`，`attempts=1` |
| 上游任务号 | `imgtask_d18073692c636d480e96934d08ad2cd931b81103`（`submit_accepted` 439 ms） |
| 配额实际消耗 | submit 1、query 7、download 1（26 秒后取到结果） |
| 产出 | 1 194 104 字节，PNG（`89504e47`），**1254×1254**，`archive=ready` |
| 落盘 | `doc/trial-image-edit-2026-12-04.png` |

**参考图确实生效，不是文生图伪装成功**：结果完整保留了夹具图的斜向渐变与 32 px 网格纹理，
同时把四周背景替换成纯白。若适配器忽略了 `sourceImage`、按文生图发出去，不可能得到这张图。

### 8.4 上游行为与我们的声明不一致（按事实记）

1. **不遵守 `size`**：请求 `1024x1024`，交付 `1254×1254`。上游显然按自己的档位出图。
2. **`quality` 被写死**：适配器 `normalizeInput` 固定发 `quality: 'high'`，`qualityTier` 只改 `size`。

这两条合起来意味着：现在能保证的是「我们请求了什么」，不是「用户会拿到多大」。按清晰度档计价之前，
必须先定一个口径（例如按「请求档位」计价并在 UI 说明实际尺寸可能不同，或改为按返回尺寸结算）。

### 8.5 配套运维脚本（不是产品能力）

- `scripts/seed-reference-image.js`：写一条 ready 的 `assets` 行 + 对应对象存储键。
  只接受 `pt_local_auth_ci_<12 hex>` 库名；同一张图重复播种会复用同一行。
- `scripts/submit-controlled-task.js`：登录夹具账号 → 构造 payload（尺寸规则直接 require
  服务端 `imagePayload`，不另抄一份）→ 提交 → 轮询落定。`--dry-run` 不发任何请求；
  密码只从 `PAINTTRACK_CONTROLLED_IMAGE_PASSWORD` 读，不接受命令行参数。

两个脚本都只用于本机演练；它们的存在恰恰说明了 §5 第 1 条：**用户侧没有对应入口**。

### 8.6 上游实际扣费（2026-12-04 用户查后台得出）

`gpt-image-2.6-flare` 这一次 `image.edit`（1 张参考图、交付 1254×1254）在上游后台扣了 **0.003**。
这是仓库里唯一一个**真实**图片单价，比任何价目表可靠——它是实际扣费。记录口径：

- **币种已确认为人民币**（2026-12-04 用户确认后台以元计价），所以是 **¥0.003/张**。
- **它只能落在 0.1 credit 的格子上**：账本最小单位是 1 原子单位（0.1 credit）。
  按 2026-12-04 定下的汇率 **1 元 = 10 credit（0.1 credit = ¥0.01）**，换算式是
  `unitPriceTenths = ceil(成本元 × 125)`：`0.003` 得 `ceil(0.375) = 1` → **0.1 credit = ¥0.01/张**。
- 门槛：上游单价 **≤ 0.008 元/张** 时 `ceil` 恒为 1，即只能收 0.1 credit（¥0.01）；
  `(0.008, 0.016]` 收 0.2 credit（¥0.02）。倍率在这个区间里不是可调参数。

含义见 `PHASE9_IMAGE_UNIT_PRICING_WIRING.md` §9（成本基线）、§10（汇率与「0.008 能不能设」）。
