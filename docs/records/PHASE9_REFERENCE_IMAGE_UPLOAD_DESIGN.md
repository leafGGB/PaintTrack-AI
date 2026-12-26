# 阶段 9 · 参考图上传入口设计稿（#100）

> 2026-12-04。目标：让普通用户能拿到 `imageAssetId`，从而真正用上图生图。
> 这是**写链**（写 `assets` 行 + 写对象存储），按项目规矩先出设计稿，不直接改代码。

## 1. 结论

做一条 `POST /api/assets`（`multipart/form-data`，单文件、只收图片），
**复用已有的 `createAssetArchive`**（它已经把「插 pending 行 → 写对象 → 转 ready」写完了，
连补偿删除都在里面），只需要补三样东西：

1. 一个 HTTP 处理器（现在是纯 `GET`）；
2. **Web 运行时角色的两条列级授权**（这是唯一动数据库权限的地方）；
3. 前端的上传选择器 + `createImageTask` 支持 `imageAssetId`。

## 2. 现状实查（能力有 / 没有，逐项给出处）

| 能力 | 现状 | 出处 |
| --- | --- | --- |
| `POST /api/assets` | **没有**，只有 `GET` | `app/api/assets/route.js:5` |
| 「插行 + 写对象 + 转 ready」 | **已有**，且失败会补偿删对象 | `lib/server/assetArchive.js:22-70` |
| 对象键约定 | `users/<owner>/assets/<id>`，由 `(owner_id,id)` 推导 | `assetArchive.js:42` |
| Web 进程能否写对象 | **能**，内容读取已在用 `fileObjectStore`；前提是启动器注入 `PAINTTRACK_ASSET_STORAGE_ROOT`，且 **Web 与 Worker 指向同一存储根**（否则归档成功、读取 404） | `lib/server/authorizationHttp.js:16-18`、`docs/records/DB_SETUP.md:221` |
| Web 进程读资产元数据 | **能**，`GRANT SELECT ON assets` 是表级 | `runtimePermissions.js:15` |
| Web 进程**插**资产行 | **不能**，运行时角色没有 `INSERT` | `runtimePermissions.js` 全文无该授权 |
| Web 进程写 `storage_key` | **不能**，只授了 `UPDATE(status,updated_at,deleted_at)` | `runtimePermissions.js:18` |
| 孤儿 `pending` 行回收 | **已有**，6 小时老化 + 键按约定推导 | `lib/server/orphanReclaim.js` |
| 内容读取（带归属校验、Range） | **已有** | `authorizationHttp.js:31-72` |
| 上游接受哪些图片类型 | PNG / JPEG / WebP | `myvignaImageProvider.js:41` |
| 前端上传入口 | **没有** | `ImageStudio.jsx` 无文件选择 |
| `createImageTask` 传参考图 | **没有** `imageAssetId` 参数 | `packages/studio/src/taskClient.js:248-258` |

**这说明缺口只有两处**：一个 HTTP 入口、一次权限扩列。归档逻辑不用重写。

## 3. 接口契约

```
POST /api/assets
Content-Type: multipart/form-data
Cookie: 会话
字段：
  file  必填，单文件，≤ 1.4 MB，MIME 必须是 png/jpeg/webp
```

**为什么是 1.4 MB**：`taskInputAssets.js` 的注释引了上游原文「参考图建议单张 ≤1.4 MB、单边 ≤2048」。
上传放行到 2 MB 再让提交时失败，只会让用户白等一次上传，所以在入口就按上游口径卡死。

**为什么用 multipart 而不是预签名直传**：`fileObjectStore` 是本地磁盘实现，没有预签名能力；
1.4 MB 一次性读进内存（< 2 MiB 峰值）完全可以接受。等换 S3 再谈直传。

响应：

```json
201 { "assetId": "<uuid>", "mediaType": "image", "mimeType": "image/png",
      "sizeBytes": 812345, "contentUrl": "/api/assets/<uuid>/content" }
```

**不回传 `storageKey`、`checksum`、`metadata`**：内容 URL 走已有的带归属校验的内容路由，
存储键是内部实现细节，泄漏它等于给出「猜对象路径」的入口。

错误码（沿用 `RegistrationError`，与既有资产接口同一套语义）：

| 码 | 状态 | 触发 |
| --- | --- | --- |
| `UNAUTHORIZED` | 401 | 无会话（`requireUser` 既有行为） |
| `ORIGIN_NOT_ALLOWED` | 403 | `checkOrigin(..., true)` 失败（写操作必须同源） |
| `METHOD_NOT_ALLOWED` | 405 | 非 `POST` |
| `ASSET_UPLOAD_INVALID` | 400 | 缺 `file` 字段 / 空文件 / 非 multipart |
| `ASSET_TYPE_UNSUPPORTED` | 415 | 魔数不是 png/jpeg/webp（**不看 `Content-Type`**） |
| `ASSET_TOO_LARGE` | 413 | `Content-Length` 或实际字节 > 1.4 MB |
| `RATE_LIMITED` | 429 | 单用户 60 秒内超过 20 次 |
| `ASSET_STORAGE_UNAVAILABLE` | 503 | 未配置 `PAINTTRACK_ASSET_STORAGE_ROOT` |

## 4. 服务端流程

```
checkOrigin(mutation=true)
→ requireUser（管理员额外要求 MFA，与资产列表现有行为一致，见 `assetsHttp.js:19`）
→ Content-Length 预检（快速拒绝明显超限）
→ request.formData() → file 字段
→ 读 bytes（再核一次长度，不信 Content-Length）
→ 魔数校验（PNG 89 50 4E 47 / JPEG FF D8 FF / WebP RIFF+WEBP）
→ 限流（bucket = `asset-upload:<userId>`，复用 auth_rate_limits）
→ createAssetArchive({ pool, objectStore }).archive({ ownerId: user.id, mediaType: 'image', ... })
→ 201
```

三个必须写死的点：

1. **`ownerId` 只来自会话**，绝不接受请求体里的 owner。这是整个接口唯一的越权面。
2. **类型判定只看魔数**。`Content-Type` 与文件名都由客户端提供，改一个字就能绕过；
   而魔数错了，后面 Worker 读出来喂给上游也会 400，等于把错误推迟到花钱的那一步。
3. **不接收 SVG**。SVG 是脚本载体，即使 `nosniff` + 私有下载，也不值得为一个用不上的格式开口子。

归档失败时的补偿：`assetArchive` 已经保证「对象写失败就删对象、行状态转 ready 失败也删对象」，
所以处理器只需要把异常映射成 `ASSET_STORAGE_UNAVAILABLE`，不留半成品。

## 5. 权限变更（唯一有风险的部分）

在 `grantWebRuntimePermissions` 里补两条，**只补这两条**：

```sql
GRANT INSERT(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at) ON assets TO "<web>";
GRANT UPDATE(status,storage_key,checksum_sha256,updated_at) ON assets TO "<web>";
```

> **2026-12-04 订正（#101 之后发现）：**原稿的 INSERT 列清单漏了 `expires_at`。`assetArchive.archive()` 的 INSERT **显式列出该列**（`INSERT INTO assets (…,status,expires_at) VALUES (…,'pending',$6)`），而 PostgreSQL 的列级 INSERT 权限按**语句里出现的列**判定——即使值是 `NULL`，没有该列权限照样 **42501**。这与 0043 验收时抓出的「`contract_version` 缺列」是同一类坑：替身测试和离线单测都发现不了。**授权要包含 `expires_at`，但调用方仍必须传 `null`**（理由见 §14）。
>
> UPDATE 侧不需要 `expires_at`：`archive()` 的 `UPDATE` 只写 `status` / `storage_key` / `checksum_sha256` / `updated_at`，四处就够。

依据：`createAssetArchive` 实际用到的列，一条不多。对照 Worker 侧已有的同款授权
（`runtimePermissions.js:139-141`）——**那套授权本来就是为归档路径准备的，只是从来没在 Web 进程用过**。

**为什么不加 `DELETE`**：物理清理属 cleanup 角色；Web 只做软删（已有 `UPDATE(...,deleted_at)`）。
**为什么不加 `owner_id` 的 UPDATE**：能改 owner 就是能把资产送给别人或从别人那里抢来。

**风险**：Web 角色从此可以插资产行。代码层强制 `owner_id` 来自会话，但**数据库层无法验证这一点**
（触发器只能校验「键格式与 owner/id 一致」，那需要另写一条迁移）。本稿的取舍：

- 首版不加触发器，靠「单一入口 + 审计日志 + 负例测试」约束；
- 若将来出现第二个写 assets 的入口，必须先补「键必须等于 `users/<owner>/assets/<id>`」的约束，
  否则两处入口会各自演化出不同的键格式，孤儿回收的推导前提就破了。

授权是**持久性变更**，不在迁移里，而由准备脚本 apply：`scripts/local-registration.js:522`、
`scripts/accept-database-local.js:393`。回滚需要显式 `REVOKE`，不能靠重跑脚本。

## 6. 前端改动

1. `packages/studio/src/assetClient.js`（新）：`uploadAsset(file)` → `POST /api/assets`。
   只做三件事：FormData 组装、状态码→中文提示、返回 `assetId`。不做自动压缩（压缩需要 canvas，且会改像素）。
2. `ImageStudio.jsx`：图生图模式下出现「参考图」槽位（点击/拖拽），上传后显示缩略图（用 `contentUrl`）
   与「移除」。上传失败要显示具体原因（超限/格式），不能只显示「失败」。
3. `taskClient.js`：`createImageTask` 增加可选 `imageAssetId`；传了就是 `taskType: 'image.edit'`。
   **必须同时把 `image.edit` 的类型白名单打通**——前端能发不代表服务端收（#97 已经踩过四次闸门）。

## 7. 安全与滥用

| 风险 | 处理 |
| --- | --- |
| 越权读他人资产 | 内容路由已有 `owner_id` 校验；上传只写自己的 |
| 伪造类型 / 双扩展名 | 只认魔数；不落地原始文件名 |
| SVG / HTML 注入 | 只收 3 种位图格式，内容以 `nosniff` + `private, no-store` 下发（已有） |
| 存储无限写入 | 1.4 MB × 限流 20 次/分钟；**总量配额未做**（见 §12，且配额只挡上传、挡不住出图） |
| 大包体 DoS | 先看 `Content-Length`，读完再核一次；单请求上限硬编码 1.4 MB |
| 上传后不提交任务（垃圾行） | 行是 `ready`，不算孤儿；由用户软删 + cleanup 回收，或将来做「未引用资产 7 天清理」 |

## 8. 生命周期（与既有机制对齐）

- 正常：`pending` → 写对象 → `ready`（`archive()` 内部完成）。
- 进程在「写完对象、未转 ready」之间被杀：行是 `pending` 且 `storage_key IS NULL`
  （约束强制），对象键可由 `(owner, id)` 推导 → `orphanReclaim` 6 小时后删对象并写 `abandoned_at`。
- 用户软删：`status='deleted'` + `deleted_at`，**对象不动**，由 `assetPurge`/`asset-cleanup` 清。
- 被任务引用时软删：0043 触发器拒绝（`ASSET_HAS_ACTIVE_TASK_REFERENCE`）。

**一处需要同步的事实**：`orphanReclaim.js` 的头注释写着「当前没有交互式上传通道，
`pending` 行全部由归档路径在数秒内创建并转成 `ready`」。本功能上线后这句话不再成立——
上传通道仍是「单请求、秒级」，6 小时窗口依然安全，但**那句注释必须改**，
否则下一个读代码的人会以为窗口可以随便调。

## 9. 验收

单元（不连库）：
- 魔数表：三种合法 + SVG + 文本 + 空文件；
- 边界：1.4 MB 通过、1.4 MB + 1 字节拒绝；`Content-Length` 撒谎（声明小、实际大）也拒绝；
- 无会话 401、跨源 403、非 POST 405；
- `ownerId` 取自会话：请求体里塞 `ownerId` 不生效。

隔离库（真实 PG）：
- Web 角色 `INSERT` assets 成功、`UPDATE(storage_key,...)` 成功；
- **负例仍在**：`DELETE` 42501、`UPDATE(owner_id)` 42501、`INSERT` 带 `storage_key` 42501；
- 归档后 `assets` 行 `status='ready'` 且键等于约定值。

端到端（受控宿主，合成档，零成本）：
- 上传 → 提交 `image.edit` → Worker 领取 → `loadSourceImage` 读到字节 → 归档结果。
  **不需要真实 provider 许可**，合成适配器能跑完这条链（#97 已验证过同一条路径）。

门禁：`databaseLifecycle.test.js` 的授权棘轮要同步（新增两条 grant）。

## 10. 不做什么

- 不做分片/断点续传/预签名直传（本地磁盘无此能力）。
- 不做缩略图（`thumbnail_storage_key` 保持 NULL）。
- 不做图片压缩/裁剪/EXIF 清理（要 canvas，且改变像素等于改变用户意图）。
- 不做视频/音频/文档上传（先把图生图跑通）。
- 不改 `assetArchive` 的语义（Worker 归档模型产出仍走它）。
- 不做「单边 ≤2048」的像素校验（见 §12）。

## 11. 风险与回滚

| 风险 | 应对 |
| --- | --- |
| 权限扩大后 Web 可插任意 owner 的资产行 | 单一入口 + 审计；若出现第二入口必须先加键格式约束 |
| `pending` 行堆积 | 已有 6h 孤儿回收；上传是秒级，窗口安全 |
| 上传成功但用户不提交任务 | 行留着，占存储；由限流 + 将来配额控制 |
| 与收费链的耦合 | **无**：上传不碰报价、不冻结额度。`PAINTTRACK_CHARGED_SUBMISSION` 仍是独立开关 |

回滚：删掉 `POST` 导出即可让入口消失；权限需要显式 `REVOKE` 两条（不自动回滚）。
已上传的资产不受影响（内容路由与清理流程都不依赖上传入口）。

## 12. 待确认（写代码前要先定）

1. **单用户存储总量配额**（2026-12-04 复查后改口，见下）：
   - **先澄清作用域**：这里的「磁盘」指**服务端本地磁盘**——跑 Web/Worker 那台机器的文件系统
     （本地为仓库下 `.local-assets/`，经 `PAINTTRACK_ASSET_STORAGE_ROOT` 指定），
     **不是用户浏览器本地盘**（上传后浏览器不留副本），**也不是云对象存储**（S3/OSS 未接入，
     `DB_SETUP.md:332` 明确写了）。
   - **原判断有误**：上传配额挡不住磁盘被占满。生成的图**写进同一个存储根**
     （`taskExecutor.js:908-910` 与内容读取同源），所以让盘变大的是**出图**而不是上传——
     一个用户上传 10 张、出图 10000 张，上传配额一次都不会触发。
     真正的磁盘增长约束是「任务数 × 出图大小」，属任务侧限流，不在本入口。
   - 上传侧能挡的只是「单账号把参考图堆满盘」这一种：1.4 MB × 上限 ≈ 可容纳张数。
   - **建议：自用阶段不做配额**（单用户 + 出图本就无上限，加了也只是数字好看）。
     记成已知缺口；等开放注册时，配额与「每账号每日任务数上限」必须一起做，单独做前者没有意义。
2. **单边 ≤2048 要不要在入口校验**：解析 PNG IHDR / JPEG SOF / WebP VPX 需要写个小解析器（约 60 行），
   不解析就只能在上游拒绝时才发现。建议**先不做**，把它记成已知缺口。
3. **未引用资产是否定期清理**：上传后从不提交任务的 `ready` 行会永久占空间。
   建议先不做，等有真实用户再看。

## 13. 实施顺序（若批准）

1. 权限两条 + 反向负例测试（先证明 42501 → 有权限）；
2. `lib/server/assetUploadHttp.js` + `POST` 导出 + 单测；
3. `assetClient.js` + `ImageStudio` 参考图槽位；
4. `createImageTask` 传 `imageAssetId` + 打通 `image.edit` 的四个闸门（复用 #97 的受控注入，不改白名单）；
5. 合成档端到端；
6. 文档：本稿补「实施结果」、§10.4 卡片、`orphanReclaim` 头注释。

## 14. 历史状态补注（2026-12-04，实施前快照）

> 本节记录开工前的设计状态与实施注意事项；代码状态和验收结果以 §15 为准。

- **当时本稿作为实施基线，代码未写。**它从「历史设计稿」重新成为 §10.4 的当前执行卡（#100），开工按 §13 顺序。
- **#101 之后多出两条硬约束，实施时必须复核：**
  1. **上传不得写 `expires_at`。**`assetArchive.archive({ expiresAt })` 缺省就是 `null`，保持原样即可。顺手传 7 天会让「传了但从没提交任务」的参考图被 7 天规则清掉——这类行本该由用户软删、或将来「未引用资产清理」处理，不该混进出图保留期。
  2. **「用后即删」依赖 0043 的引用行。**#101 只在任务终态释放 `task_input_assets` 引用时写 1 小时过期；没有 apply 0043 的库上，上传的参考图会一直是 `ready` 且 `expires_at IS NULL`，**永不自动清理**。所以端到端必须跑在含 0043 的库里（一次性隔离库），不能拿开发库当证据。
- **授权清单因 0045 变了（§5 已订正）：**Web 的 `INSERT` 必须含 `expires_at`——`assetArchive` 的 INSERT 显式点名该列，列级权限按语句里出现的列判定，缺了就 42501（值是不是 `NULL` 无关）。但**调用方必须传 `null`**：给上传行登记保留期会让「传了但从没提交任务」的参考图被 7 天规则清掉，这类行本该由用户软删、或将来「未引用资产清理」处理。`UPDATE` 侧不需要 `expires_at`。
- **`UPDATE` 的四处列不用动**：仍是 `status` / `storage_key` / `checksum_sha256` / `updated_at`。**不要**因为「顺手」把 `owner_id` 或 `deleted_at` 加进去。
- **§12 三项仍待拍板**（单用户存储配额 / 单边 ≤2048 入口校验 / 未引用资产定期清理），建议均「先不做」。第①项须用户明确同意「自用阶段不做并记成已知缺口」。
- 已确认的相邻事实：`app/api/assets/route.js` 至今只导出 `GET`；`grantWebRuntimePermissions` 至今没有 `INSERT`，`assets` 上的 `UPDATE` 仍只有 `(status,updated_at,deleted_at)`。这两处是本卡唯一要动的持久性变更。

## 15. 实施与隔离验收结果（2026-12-04）

- **实现范围已完成：**`POST /api/assets` 接受单文件 multipart，按魔数收 PNG/JPEG/WebP，大小上限 1.4 MB，owner 仅取自登录会话；复用 `createAssetArchive()` 的 pending → 写对象 → ready 流程。Studio 已接参考图选择/预览/移除，`createImageTask` 可传 `imageAssetId` 并提交 `image.edit`。
- Web 运行时权限是列级最小授权：`INSERT(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at)` 与 `UPDATE(status,storage_key,checksum_sha256,updated_at)`；没有给 Web `DELETE`、`owner_id` 或任意 `storage_key` 插入权限。隔离库里 Web 归档正例通过，越权列写入仍为 42501。
- **`image.edit` 保持不在全局 `SUPPORTED_TASK_TYPES`。**`createControlledImageHost()` 仅在宿主显式配置 `taskType:'image.edit'` 时为自身 HTTP handler 注入 `extraTaskTypes:['image.edit']`；Worker 的批准类型和领取范围仍由受控宿主显式确定。生产/默认提交路径不因此放开。
- 端到端合成验收报告 `.workbuddy/database-acceptance-mx8tjy0j_48d5d0.json` 顶层 `passed`：268 checks / 263 passed / 0 failed / 1 skipped，另有 4 条 Worker 阶段 `running` 开始记录。受控 HTTP 专项覆盖上传参考图、匿名提交 401、非许可账号 403、授权账号 201、同键重放 200、Worker 读取原始参考字节、成功终态释放引用、结果归档、本人读回及他人 404。实际上传 handler、内容读取 handler 和受控 Worker 使用同一个临时对象存储。
- 生命周期断言：新上传资产 `expires_at IS NULL`；成功终态释放参考图后，到期时间约为释放时刻 + 1 小时；输出资产到期时间约为归档后 + 7 天。该专项只验证字段和时限，不是等待实际到期并运行物理清理的 7 天实测。
- 全量 `npm test`：1531 项 / 1529 passed / 0 failed / 2 skipped。`git diff --check` 与三份变更 JavaScript 文件的 `node --check` 通过。ESLint 未成功：运行时在 `eslint-config-next` parser 解析阶段找不到 `next/babel`，因此不构成通过证据。
- **范围限制：**只在一次性隔离 PostgreSQL 与本机离线流程验证；既有开发库停在 `0041`，本轮未迁移开发库/生产库、未改既有角色、未调用真实 Provider、未发布价格版本或开启收费，也未做正式 Next.js/浏览器目击。存储配额、单边像素校验、未引用 ready 资产定期清理按用户选择暂缓；开发库/生产环境需要单独授权与验收。

## 16. 浏览器目击补注（2026-12-07，#117–#118）

本节只记录「在真实浏览器里看到了什么」，不改变上文任何设计结论。

**默认开发实例（未开 mock 路由）：目录为空，入口无从出现。**普通用户 `role='user'` 登录后 `model_catalog_public` 返回 0 行（`logical_models` 仅 `local-mock-image` / `local-mock-video` 两行，均 `enabled=false`、绑定数 0），Studio 显示「图片模型目录为空，暂无文生图模型。`NO_IMAGE_TASK_MODEL`」，`input[type="file"]` 数量 **0**。截图 `doc/studio-catalog-empty-2026-12-07.png`。

**开 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` + Worker 后：目录恢复，文生图跑通，入口仍不出现。**`/api/catalog/models` 三种查询各返回 1 个模型，UI 可选 `Local Mock Image (Mock)` + `1:1` + `1K`；点「生成」后任务 `queued → succeeded`，Worker `archive_start → archive_done(68 B) → commit_done` 共 78 ms，资产 `expires_at = 归档 + 7 天`，UI 提示「生成完成」。但 `localMockImageCatalog` 只声明 `operations:['image.generate']`，`supportsImageEdit` 为 false，**`input[type="file"]` 仍为 0**。截图 `doc/studio-t2i-mock-2026-12-07.png`。

**槽位本身是通的——用合成目录响应证：**以 CDP 拦截 `/api/catalog/models` 注入 `operations:['image.generate','image.edit']` 的模型（不改代码、不改库）后，`input[type="file"]` 立刻 0 → 1（`accept=image/png,image/jpeg,image/webp`），出现「＋ 参考图」；上传 70 B PNG 后槽位变为缩略图 + 移除按钮，`assets` 新增一行 `status=ready`、**`expires_at=null`**（与 §8「参考图在任务终态才释放」一致）；点「生成」服务端返回 `UNSUPPORTED_TASK_TYPE`。截图 `doc/studio-imageedit-slot-2026-12-07.png`。

**门禁顺序（本卡实测归因）：**①目录必须声明 `image.edit`（mock 目录与 DB 目录都还没有）；②提交白名单（`image.edit` 只能由受控宿主 `extraTaskTypes` 注入）；③目录声明与路由能力位必须同源；④受控档只能跑 `pt_local_auth_ci_<12hex>` 隔离库（端口 5433），且 `conflictingEnvironment` 禁止与 mock 路由 / Worker / 资产清理并存——**所以现有开发实例验不了受控档的 `image.edit`**。

**边界：**合成响应只证明「客户端分支可用」，不证明服务端会返回该模型，也不证明上游收得下参考图（后者仍只能由真实试跑回答，见 §11）。

## 17. 客户端超限参考图自动压缩补充（2026-12-16）

本节补充并取代 §6 与 §10 中“客户端不做任何压缩”的实现约束；服务端上传和任务输入的 1.4 MiB 限制、魔数校验、认证和权限边界保持不变。

- 原图不超过 1.4 MiB 时仍逐字节上传，不重新编码。
- 仅当原图超过 1.4 MiB 时，浏览器尝试解码并转成 WebP；画布启用 alpha，保留透明区域，按 EXIF 方向解码，最长边限制为 2048 px。编码质量由 0.92 逐步降低到 0.38，之后按比例缩放至 0.5，最多十次；任一结果达到服务端上限即停止并上传。
- WebP 是有损重编码，可能改变细节和颜色；如果十次编码后仍超限则拒绝上传。动画图像不会被保留为动画，浏览器/编码器不支持或解码失败时给出明确错误。源文件不写回、不替换，失败时不发上传请求。
- 原始文件大于 24 MiB 时不尝试自动解码，限制浏览器处理的源文件体积；这不能替代像素级解码资源保护，极端高像素压缩图仍受浏览器自身解码限制。
- 本补充仅改变 Studio 客户端处理，不提高服务端 1.4 MiB 上传上限，不改变 `image.edit` 的宿主白名单、数据库权限、Worker 能力、Provider 或计费规则。
- 定向回归：`tests/assetClient.test.js` **11/11 通过**，覆盖小图原样上传、超限压缩文件上传、alpha 画布设置、长边缩放、原文件不变、压缩后仍超限、超大原图早拒绝、请求错误与中止传播。该证据是 Node 离线回归，未做真实浏览器 canvas 编码兼容验收。

## 18. 受控合成图生图 Studio 目击补注（2026-12-16）

- 用户在 `node scripts/local-registration.js --controlled-image` 启动的全新随机隔离实例中，通过 Studio 原生文件选择器选中 PNG，输入提示词并提交 `image.edit`；页面显示“生成完成 / 您的结果已就绪”，结果卡显示提示词及 `Local Controlled-Image` 标签。
- 隔离资产目录 `.local-assets/controlled-d6fedae6f1fe` 中记录参考输入 `33d0f72a-6338-4575-9b9a-c48cdb088121`（185,428 字节）与输出 `ea13577c-76cb-477c-a99c-841fbcd0701e`（280 字节）；资产页面显示归档记录。此次目击补齐客户端选图、上传、提交与结果归档的 UI 流程。
- Worker 输出为固定合成 PNG，不会按提示词修改图片。未调用真实 Provider、未收费、未改业务代码、未运行测试；不代表真实编辑效果、生产能力或 #18 的 `image.generate` 浏览器验收。
- 下次启动会创建新隔离库，不能恢复本实例账号与数据。原建议是在同一实例内刷新 Studio 并重新打开历史结果；该一次性实例现不可复用，后续需要新的受控隔离宿主和单独授权。执行状态与授权仍以总体计划 §10.4 为准。

## 19. 受控图生图闭环只读核对（2026-12-18，#29）

- **代码路径已接通。** Studio (`ImageStudio.jsx` / `taskClient.js`) 把参考图上传为私有资产并随 `image.edit` 传入 `imageAssetId`；HTTP 宿主只在显式受控配置下注入 `image.edit` 白名单；提交服务要求可信路由，从 payload 派生 `source_image` 引用并在事务内锁素材、写任务引用；队列按批准路由/类型领取；Worker 经任务引用和同 owner 关系取字节、校验真实字节大小后再登记新的派发意图并交给适配器；受控合成适配器返回固定 PNG；结果写入私有资产并进入 Studio 历史投影。相关位置：`lib/server/tasks/taskService.js`、`taskInputAssets.js`、`taskHttp.js`、`lib/server/worker/taskQueue.js`、`taskExecutor.js`、`assetArchive.js`、`taskQuery.js`、`packages/studio/src/useStudioHistory.js`。
- **安全边界确认。** `image.edit` 不在全局提交类型白名单；需宿主显式开放和可信路由快照；Worker 按批准类型及路由过滤；素材归属由任务引用关系与 owner 校验，不信任 Worker 执行期 payload 中的素材 ID。读取与字节上限校验发生在首次 Provider 调用意图之前。受控启动器使用全新随机隔离数据库和独立私有资产目录，禁止复用旧实例，也禁止与普通 Mock、收费、结算及清理模式组合。
- **历史证据。** §15 保留 2026-12-04 一次性隔离 PostgreSQL / 受控 HTTP 专项结果（包括上传、拒绝/授权、引用、Worker 读输入、归档与权限边界）；§18 保留 2026-12-16 用户目击（Studio 原生选图、提交、结果及资产归档）。离线查询/客户端测试覆盖 `image.edit` 历史投影与响应映射；本轮未重跑。
- **最小剩余缺口是证据而非已确认代码断点。** 2026-12-16 目击没有记录刷新后从 Studio 历史重新打开 `image.edit`；#18 的用户刷新历史报告属于 `image.generate`，不能代替图生图。此前受控实例已关闭且每次启动都会创建新随机库。若需要补齐该证据，需在新的 `--controlled-image` 隔离实例中另行授权一笔本地合成任务，再刷新并从历史重新打开；本次 #29 未启动服务、未连库、未提交任务、未运行测试或修改业务代码。
- **结论边界。** 固定合成 PNG 只证明输入/执行/归档路径，不证明提示词编辑质量、真实 Provider、真实收费或生产可用性。普通 Mock 图生图现场验收 #28 仍按用户要求延期；任何运行时复验及任务提交需另行授权，执行状态以总体计划 §10.4 当前卡为准。

## 20. 受控合成 image.edit 刷新后历史恢复目击（2026-12-18，#30）

- 用户明确授权在新的 `--controlled-image` 隔离宿主中提交一笔本地合成 `image.edit`，只用于补齐刷新后从 Studio 历史重新打开结果的浏览器证据。
- 启动器创建随机隔离数据库 `pt_local_auth_ci_269d5ae21007` 与独立资产目录 `.local-assets/controlled-269d5ae21007`。本会话启动日志确认 `LOCAL_MODEL_SOURCE=controlled-synthetic-image`、Worker enabled、operation=`image.edit`，本机回环入口 `http://127.0.0.1:3000/login`；未启用真实试跑、普通 Mock、收费、结算或清理模式。
- 用户完成手动浏览器流程后回复「试了，没问题」。按该上下文，记录本次受控合成 `image.edit` 完成、刷新后从 Studio 历史恢复并打开结果的用户目击通过。
- 证据仅为本会话的宿主启动日志与用户浏览器目击；无截图、任务 ID 或浏览器日志，未独立查询数据库行、资产字节/哈希，未验证跨宿主重启恢复。未运行自动化测试、未修改业务代码。服务进程已停止；新隔离数据库与资产目录保留，未执行删除或清理。
- 合成 Worker 返回固定 PNG，不按提示词编辑；本次不证明真实编辑效果或 Provider 能力。无 Provider 派发、无收费、未操作开发库/生产库。普通 Mock 实机验收 #28、真实 Provider、收费、生产及发布仍各自关闭，需另行授权。
