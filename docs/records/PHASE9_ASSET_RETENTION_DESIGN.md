# 资产生命周期：终态释放 + 参考图用后即删 + 出图 7 天保留

> 起因（2026-12-04）：用户问「为什么用户的图不能存在他自己的浏览器、7 天后删；参考图干脆不存」。
> 结论是不能全搬浏览器（见 §1），但其中真问题成立：**参考图被永久保留**、**出图只增不减**。
> 本稿只解决这两条，改动收敛在「引用释放 + 一个过期时间列 + 清理多一段」。

## 1. 为什么不能把字节只存在浏览器

出图是异步的：Worker 领任务 → 上游跑 20–30 秒 → 下载字节 → 收尾（实测 `43e40253-…` 26 秒取回）。
下载发生在**服务端进程**里，此刻与用户浏览器没有连接。字节必须有个「等用户来取」的地方：

| 等待位置 | 可行 | 后果 |
| --- | --- | --- |
| 服务端磁盘（现状） | 是 | 占盘，所以要保留期 |
| 数据库 jsonb | 能写 | 1.2 MB/张进 WAL 与备份，比磁盘更糟 |
| 进程内存 | 否 | Worker 重启 / 任务重试即丢 |
| 用户浏览器 | 否 | 此刻无连接，推不进去 |

所以「服务端一张不留」等于「用户必须恰好在出图那一刻页面开着」，否则图永久丢失而成本已发生。
同理参考图**不能完全不落地**：任务失败可重试要重读同一份字节（`taskExecutor.loadSourceImage`），
字节销毁会把可恢复失败变成终态失败。

本稿采用的替代：**都在服务端，但都有到期时间**。7 天滚动窗口在你 100 张/月的量级下约 28 MB。

## 2. 现状事实（改前实测）

| 事实 | 位置 |
| --- | --- |
| `releaseInputAssets()` 已实现且有单测，但**生产代码零调用点** | `lib/server/tasks/taskInputAssets.js:250`；调用只出现在 `tests/` |
| 因此 `released_at` 永远是 NULL | — |
| 而清理器把「仍有未释放引用」的资产**排除在物理删除之外** | `lib/server/assetPurge.js:66-73` |
| 即：任何被当过参考图的资产，**软删除后也永远不会被清理** | 上面的组合 |
| Worker 已有 `UPDATE(released_at,release_reason)` 授权，一直没用上 | `runtimePermissions.js:150` |
| 清理器只处理 `deleted` 行与 `pending/uploading` 孤儿（6h） | `scripts/asset-cleanup.js` 头注释 |
| `ready` 且被引用的资产**没有任何过期机制** | `assets` 表无 `expires_at` |

第 3、4 条是本次要修的**既有缺陷**，不只是新功能：它让「用户删了自己的图」也删不掉字节。

## 3. 设计

一个机制、两条策略：**`assets.expires_at`，到期即软删，软删后由既有清理器删对象。**

### 3.1 出图结果：7 天

- `assetArchive.archive()` 新增 `expiresAt` 入参，写进 `assets.expires_at`。
- `taskExecutor` 传 `now + assetRetentionMs`，默认 7 天（`DEFAULT_ASSET_RETENTION_MS`）。
- 到期后软删 → 用户侧 404（`requireOwnedAsset*` 过滤 `deleted_at IS NULL`，`authorization.js:46,55`）。

### 3.2 参考图：用后即删（1 小时兜底）

任务进入终态时，在**同一条 SQL** 里做两件事（`lib/server/worker/taskQueue.js` 的四个终态写入点）：

```sql
WITH updated AS (UPDATE generation_tasks SET ... RETURNING id, status),
     released AS (
        UPDATE task_input_assets t
           SET released_at = now(), release_reason = updated.status
          FROM updated
         WHERE t.task_id = updated.id AND t.released_at IS NULL
           AND updated.status IN ('succeeded','failed','cancelled')
     ),
     expiring AS (
        UPDATE assets a SET expires_at = now() + interval '1 hour'
          FROM task_input_assets t
         WHERE t.task_id IN (SELECT id FROM updated) AND a.id = t.asset_id
           AND a.expires_at IS NULL
     )
SELECT * FROM updated
```

- 为什么必须同一条语句：`failTask` 的最终状态由 SQL 里的 `CASE` 决定（可能回 `queued` 重试），
  JS 侧拿不到「是否终态」；用 CTE 让数据库自己判断，且失败回队列时**不会**误释放。
- 为什么 1 小时而不是立即删：给「同一次会话里反悔 / 重试同一张图」留窗口，也让清理器不必同步。
- 释放后 `purged` 仍受 `ACTIVE_TASK_REFERENCE_GUARD` 保护：若这张图还被**另一个未结束任务**引用，不删。

### 3.3 清理分三段（顺序固定）

1. `expireAssets()`：`status='ready' AND expires_at <= now() AND 无活跃引用` → 软删（写 `deleted_at`）。
2. `purgeDeletedAssets({ expiredOnly: true, retentionMs: 0 })`：刚过期的对象立刻删，不等 24h 宽限。
3. `purgeDeletedAssets()`：用户主动软删的，按 24h 宽限删（保持原语义）。
4. 孤儿回收（不变）。

`expiredOnly` 让两段互不重叠：用户删的走宽限，过期的走立即。

## 4. 权限变更（唯一有风险处）

**实际落地：写权限只补给它自己的属主，cleanup 不新增任何写权限。**

| 角色 / 属主 | 新增 | 理由 |
| --- | --- | --- |
| worker | `INSERT(expires_at)`、`UPDATE(expires_at)` | 归档写保留期；终态释放写参考图过期 |
| cleanup | `SELECT(expires_at)` | 过期回收段要按到期时间认领 |
| cleanup | `EXECUTE ON expire_ready_assets(integer)` | 唯一入口，函数自带「未到期不选、有活跃引用不选」 |
| `pt_admin_models_owner_*`（函数属主） | `SELECT(id,owner_id,status,expires_at,deleted_at)`、`UPDATE(status,deleted_at,updated_at)` on assets | 函数以属主身份执行 |

**为什么不直接给 cleanup `UPDATE(status,deleted_at)`**：
`grantCleanupRuntimePermissions` 的注释写着「刻意不含 status」，且
`tests/fixtures/asset-purge-postgres.cjs` 有真实负例——`UPDATE assets SET status='ready'` 必须 42501。
「清理只删二进制、不改状态机」是被测过的边界；为了省一个函数去推翻它，是把可验证的约束换成不可验证的信任。

**代价（如实说明）**：多一个 `SECURITY DEFINER` 函数要维护（属主复核、`search_path` 固定、`REVOKE ALL FROM PUBLIC`），
并且它确实拥有对 `assets` 的窄写权限。但它只做一件事、参数只有一个批量上限、返回两列。

**授予时机**：`GRANT EXECUTE` 由准备脚本按 `to_regprocedure` 存在性决定。迁移未跑时不给，
避免「先授权后迁移」的顺序把准备脚本打成 42883。

## 5. 约束与不变量

- `expires_at` 只对 `ready` 行有意义；软删后保留原值供审计，不参与认领（认领条件带 `status='ready'`）。
- 不新增触发器：`0043` 的「有活跃引用拒绝软删」触发器正好为过期路径提供兜底，
  认领查询自己再排除一次（与 `assetPurge` 同款纵深防御）。
- `task.result` 仍指向 `assetId`；对象过期后该链接 404。**已知缺口**：UI 未提示「结果已过期」，
  等任务中心做保留期文案时一起补。
- 不做「不登录也保留」、不做跨设备同步、不做浏览器端存储。

## 6. 验收

- 单测：`taskQueue` 四个终态写入点都含释放 CTE、且回 `queued` 分支不释放；`assetArchive` 写入 `expiresAt`；
  `expireAssets` 的认领条件（有活跃引用不选中、未到期不选中、已软删不选中）；`expiredOnly` 与默认段互斥。
- 迁移门禁：`databaseLifecycle` 登记 `0045`，断言含 `ADD COLUMN expires_at` 与部分索引。
- 真实库：在开发库事务内执行 0045 后 `ROLLBACK`，复核列与索引存在、`assets` 无整行授权扩张。
- 全量 `npm test` 0 fail。

## 7. 回滚

- 代码回滚即可停用：不调用 `expireAssets` 就不删任何东西。
- 迁移只 `ADD COLUMN` + `CREATE INDEX`，回滚 = 再发一条 `DROP COLUMN`（会连索引一起丢）。
- 已软删的行可由 `purged_at IS NULL` 与 `deleted_at` 反查；对象删除**不可逆**，因此过期宽限至少 1 小时。

## 8. 施工顺序

1. `schema.js` 加列 → 生成 `0045` 快照与 SQL → journal → 棘轮；
2. 授权（先证明负例仍 42501）；
3. `assetArchive` / `taskExecutor` 写过期时间；
4. `taskQueue` 四条释放 CTE；
5. `expireAssets` + `expiredOnly` + CLI 三段；
6. 测试与文档。

## 9. 实施结果（2026-12-04）

**代码**
- `drizzle/0045_asset_expiry_retention.sql`：`ALTER TABLE assets ADD COLUMN expires_at` + 部分索引
  `assets_expiry_pending_idx (expires_at) WHERE status='ready' AND expires_at IS NOT NULL`
  + `expire_ready_assets(integer)`（`SECURITY DEFINER`、固定 `search_path`、`REVOKE ALL FROM PUBLIC`、
  属主 `pt_admin_models_owner_*` 并由迁移复核 `CREATE` 已收回）。安全扩展 4 条，已进 `databaseLifecycle` 棘轮。
- `lib/server/worker/taskQueue.js`：`TERMINAL_RELEASE_CTE` 被 `completeTask` / `failTask` /
  `abandonTask` / `cancelClaimedTask` 四处共用（**不是抄四份**）。
- `lib/server/assetArchive.js`：`expiresAt` 入参进 `INSERT`，回传登记值。
- `lib/server/worker/taskExecutor.js`：`DEFAULT_ASSET_RETENTION_MS = 7 天`，`assetRetentionMs: null` 表示不登记。
- `lib/server/assetExpiry.js`（新）+ `lib/server/assetPurge.js` 的 `expiredOnly` + CLI 四段。
- `lib/server/db/runtimePermissions.js`：worker 两处 `expires_at`；cleanup `SELECT(expires_at)` 与
  按 `to_regprocedure` 存在性授予 `EXECUTE`。

**验证**
- 全量 `npm test`：**1504 / 1502 passed / 0 failed / 2 skipped**（较 #99 新增 9 项）。
- `eslint` 定向：0 error。
- 真实库（`pt_local_auth_000000000000`，开发库尚未 apply 0043，故在同一事务里先建 0043 再跑 0045，最后 `ROLLBACK`）：
  列与索引存在；`prosecdef=true`；属主 `pt_admin_models_owner_76b516a2cfbd2013`；
  `has_function_privilege('public',…,'EXECUTE')=false`；属主 `has_schema_privilege('public','CREATE')=false`；
  行为——过期行被软删（`status='deleted'`、`deleted_at` 非空），未到期行保持 `ready`；`p_limit=0` 报 **22023**
  （函数内 `RAISE` 会中止事务，负例必须包 `SAVEPOINT`）。

**没做到的（如实）**
- `0043` / `0044` / `0045` **三条都还没 apply**；清理四段从未在真实库跑过一轮。
  > **2026-12-04 16:20 只读核对更正：**开发库 `pt_local_auth_000000000000` 的 `public.__drizzle_migrations` 只有 41 行、最后一条是 `0041`，按文件哈希逐条比对，未应用的是**四条：`0042` / `0043` / `0044` / `0045`**。上面那句「三条」漏了 `0042`（阶段 8 的 unknown 核查备注），本行保留原文以留痕。
- 没有端到端「出图 → 7 天后被清掉」的证据（那需要真的等 7 天，或改时钟跑一次受控清理）。
- 参考图上传入口仍未实现，因此「用后即删」目前只对运维夹具写入的素材生效。

## 10. 本机清理运维评估（2026-12-05）

- **CLI 单次模式：**`node scripts/asset-cleanup.js --dry-run` 默认只执行一轮只读候选查询，不软删数据库行、不删除对象、不更新清理进度；但仍须连接 PostgreSQL，并查询 `assets.expires_at`、`task_input_assets` 等结构。当前开发库记录停在 `0041`，因此在开发库上运行前必须先评估并授权未应用的 `0042`–`0045` 迁移；`--dry-run` 不会绕过结构依赖。
- **运行身份与目录：**必须提供 cleanup 角色连接 `PAINTTRACK_CLEANUP_DATABASE_URL`，以及与 Web/Worker 完全一致的私有对象根 `PAINTTRACK_ASSET_STORAGE_ROOT`。CLI 对象键有 owner 前缀校验，错误日志只写固定错误码；不能用管理员、Web 或 Worker 连接替代 cleanup 身份。
- **现有本机开关：**`PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 会由 `local-registration.js` 拉起受限 cleanup 子进程，随本机宿主停止；默认关闭。默认间隔 60 秒、用户主动软删除宽限期 0 小时、pending/uploading 孤儿窗口 6 小时。宽限期 0 意味着用户主动删除对象可能在下一轮立刻不可恢复，与设计的 24 小时软删宽限不同；启用前必须显式设置 `PAINTTRACK_LOCAL_ASSET_CLEANUP_RETENTION_HOURS=24`。该宿主模式依赖应用持续运行，不适合作为可靠的独立定时服务。
- **常驻间隔限制：**CLI 的 `--interval` 用 `setInterval` 触发异步清理而不等待上一轮结束；若一轮超过间隔，下一轮可能并发启动。数据库认领使用 `SKIP LOCKED`，对象删除幂等，但不应把短间隔轮询当作调度器保证。
- **建议（个人本机）：**先在目标库与对象根确认后单次执行 dry-run，检查候选 ID/数量；真正开始自动清理前，优先采用 Windows 任务计划程序每日执行单次 CLI（设计 retention=24h，batch 默认 50，orphans 默认 6h），失败由退出码 1 告警/人工复查，避免常驻轮询。仅在数据库结构、cleanup 角色凭据安全注入、对象根一致和一次真实 dry-run 通过后，另行授权一次受控真实清理；生产部署与云对象存储仍不在本地方案范围。
- **~~当前阻断~~（2026-12-05 当时状态，已被 2026-12-07 取代）：**开发库未 apply `0042`–`0045`，本轮未连接该库、未执行 CLI、未配置计划任务、未删除对象。下一步如要验证本机正式数据，需用户明确授权对开发库按顺序 apply 这四条迁移；迁移前另做只读状态/哈希核验并按 DB_SETUP 备份要求完成备份。

### 10.1 首次 dry-run 实测（2026-12-07，#114）

阻塞点不是"能不能跑"，而是**cleanup 身份拿不到**：启动器每轮 `crypto.randomBytes(32)` 现生成 `pt_local_cleanup_*` 口令并 `ALTER ROLE`，不落盘，所以外部 `node scripts/asset-cleanup.js` 永远缺 `PAINTTRACK_CLEANUP_DATABASE_URL`。本轮用仓库外夹具 `db-backup/cleanup-dry-run.js` 现生成口令、拼 URL、喂给**真 CLI 子进程**，口令只在内存里。

- **身份实测：**`current_user=pt_local_cleanup_000000000000`、`is_super=false`、`assets` 可读 20 行；`UPDATE assets SET status='ready' WHERE false` → **42501**（证明这个身份没有被 admin 的超级用户权限掩盖，也就证明 §4 的授权边界在真库成立）。
- **「预览不写库」的判据：**dry-run 前后取 `assets` 全表指纹（行数 + 按 id 排序拼接 `status/deleted_at/purged_at/expires_at/purge_attempts` 的 md5），前后**完全一致**（`rows=20`、`digest=52fa9a66bbfcf8aedebe9a4e7ac79c4e`）。这是"只读"第一次由数据本身证明，而不是靠读代码声称。
- **四段全部到达：**到期软删 0 / 过期回收 2（演示夹具）/ 宽限段 3（开发库历史用户删除行）/ 孤儿回收 0。
- **顺带修掉一个真缺陷：**`asset-cleanup.js` 的 `await client.connect()` 借出的池连接**从未 `release()`**，而池是 `max: 1`。后续每条 `pool.query` 都拿不到连接，3 秒后 `connectionTimeoutMillis` 抛一个无 SQLSTATE 的普通 `Error`，CLI 只回显 `code:"Error"`，看起来像连不上库。**该缺陷此前 14 项单测全部通过**——因为 fake client 的 `connect()` 返回 `this`（没有 `release`），而 fake 的 `query` 永远可用，正好绕过"借出未归还"。现已在探活后立即 `release()`，并把 fake 改成返回独立 `{ release }` 借出物 + 断言 `state.released`。
- **演示夹具的副作用：**`demo-expiry/<id>` 不符合 `users/<owner>/assets|thumbnails/…` 键族，`keyBelongsToOwner` 判 `verify:key_owner_mismatch`，CLI 因此 `exit 1`。这是 §5 纵深防御的正常表现，但意味着**演示数据不清理，真跑退出码永远不可信**。
- **仍未验证：**~~真实物理删除（`unlink` 与 `purged_at` 写回）在开发库从未发生——本轮全是 `--dry-run`~~ → **2026-12-07 已由 §10.2 补齐**；`--interval` 常驻模式未验；生产库未触碰。"出图 → 7 天 → 真被清掉"的**时间维度**依然未证。

### 10.2 首次真实清理（2026-12-07，#115）

顺序是硬的：**先备份 → 再清演示数据 → 最后真跑**。

- **为什么必须先清演示数据：**`demo-expiry/<id>` 不符合 `users/<owner>/assets|thumbnails/…` 键族，`keyBelongsToOwner` 判 `verify:key_owner_mismatch`，CLI 每次 `exit 1`。只要那两行在，退出码就不能用来告警，「真跑清理」这件事本身就不可信任。
- **备份（不可逆动作的前置门禁）：**`db-backup/out/assets-backup-20261207T100804/`，保留原键结构 + `MANIFEST.sha256`。`0719cab8-…` **68 B**（`a38a4ff7…`）、`9cec1555-…` **6 031 646 B**（`7e6ee210…`），共 5.8 MB；清理后 `sha256sum -c` 两份均 OK。
- **演示数据清理：**事务内按外键依赖删 `auth_sessions 2 → task_input_assets 0 → generation_tasks 2 → assets 2 → users 1`；删前先断言该账号没有账本/报价行（账本行不可删，语句级触发器会 42501），有则整轮回滚。
- **真跑：**四段 `到期 0 / 过期回收 0 / 宽限段 claimed 3 purged 3 / 孤儿 0`；`postCheck = deleted_rows 3, purged 3, with_error 0, attempts 3`。行终态 `status=deleted`、`purged_at` 有值、`purge_attempts=1`、`last_purge_error=NULL`。
- **对象物理消失（不是"代码应该会删"）：**三个键 `ls` 全部 GONE。其中 `527f4df2-…` 的对象**清理前就已不存在**，CLI 照样把该行标 purged —— 实测了「`deleteObject` 对 ENOENT 返回 false 视为幂等成功」。
- **幂等复验：**紧接第二轮 `--apply`，四段全部 `claimed=0`、`pending=0`、退出码 0 —— 队列真空，不是"删了但没记账"。
- **没有误伤：**同目录另有 5 个文件（2 个 6 MB 级、3 个 68 B），核对后**全部有对应行且 `status='ready'`**，是有效活跃资产；cleanup 按行处理、不扫描多余文件，确实没碰。清理后以 runtime 角色跑 `listStudioHistory()` 复核 `admin12@wms.com`：**8 条、不可用 0、全部可预览**，与 #113 验收后一致。
- **仍未验证：**①**时间维度**——本次是手工把 `expires_at` 拨到过去再触发，不是真等了 7 天；②~~**常驻模式与计划任务都未部署，本机现在没有任何东西会自动清理**，不跑 CLI 对象仍只增不减~~ → 2026-12-07 **#116 已把常驻打开并实测**（见 §10.3），但**没有做开机自启/计划任务**，启动器停则清理停且不会自己回来；③生产库与真实云对象存储未验（`deleteObject` 只实测了本地文件实现）；④本轮处理的是「用户早已主动删除」的 3 行，最温和的场景；「到期自动回收」段本轮 `claimed=0`，没有新造到期数据覆盖该段。

### 10.3 常驻清理首次运行（2026-12-07，#116）

一段话：把开关打开，让它在没人管的情况下自己删，并实测一次真实的 `unlink`。

- **为什么不走外部命令 + 计划任务：**cleanup 口令每轮由启动器 `randomBytes(32)` 现生成并 `ALTER ROLE`，不落盘，外部进程永远拿不到连接串（§10.1 的夹具就是为了绕这个）。但启动器自己有托管入口：`PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 时 `spawn` CLI，并用 `createCleanupEnvironment(cleanupUrl, …)` **直接把当轮口令**塞进子进程环境。"身份拿不到"只对外部命令成立，走启动器路径根本不是问题。该开关读启动器自己的 `process.env`，不经 `copySystemEnvironment` 白名单，命令行前缀即生效。
- **重入先查清再开：**`setInterval(tick)` 里 `tick()` 即发即弃，上一轮没完就会起下一轮。三段领取 SQL 都有 `FOR UPDATE SKIP LOCKED`（`assetPurge.js:142`、`orphanReclaim.js:130`、`0045:58`），所以**不会重复删同一行**，最坏是多占一个连接；积压上千行时需重新评估。
- **重启前置门禁：**停启动器会把执行中的任务卡成 `unknown` 冻结态。重启前查过 `generation_tasks` 18 行**全部 `succeeded`**、无 `running`/`submitting`，`assets` 待清理 0 行。
- **一个会骗人的观测口径：**`asset_cleanup_start` 只在**进入间隔循环之前**打印一次，后续每轮只有 `asset_expiry` / `asset_cleanup_expired` / `asset_cleanup` / `asset_orphan_reclaim`。按 `start` 计数会得出「常驻没生效」的**错误结论**，要数 `asset_cleanup`。
- **实测：**首轮 `02:14:38.768Z`，后续 `02:15:38.939Z` / `02:17:38.836Z` / `02:18:38.835Z` / `02:19:38.842Z` —— 间隔 60.16 / 60.00 / 60.00 秒。6 轮内 `asset_cleanup_error=0`、`failedCount>0` 轮次 0。
- **常驻路径上的真实删除（这次对象是自己造的）：**造一条 `status='deleted'` 资产，`storage_key` 走合规键族 `users/<owner>/assets/<uuid>`，内容是 `randomBytes(1024)`。`deleted_at=02:16:46.668Z` → 下一轮 `02:17:38.836Z` 认领（`claimed=1, purgedCount=1, failedCount=0`）→ 文件 **GONE** → `purged_at=02:17:38.844Z`、`purge_attempts=1`、`last_purge_error=NULL`。**软删到物理消失 52 秒，纯自然周期。**
- **痕迹：**探针行已删（`assets` 回 18、`pending=0`），owner 目录剩 6 个真实文件；一次性夹具 `db-backup/seed-resident-purge-probe.js` 已删。
- **仍未验证：**①**这不是部署**——清理进程挂在会话里起的启动器下面，启动器停/机器重启就没了，开机自启、计划任务、服务化都没做；②保留期仍是 `0` 小时（启动器默认），语义是**用户一删立即物理销毁、无后悔窗口**，是配置默认而非策略决定；③时间维度未验（到期都是手工拨 `expires_at`）；④生产库与真实云存储未验；⑤「到期自动回收」段常驻下 `claimed=0`；⑥6 轮无异常只说明没有明显泄漏，未做长时观察与内存/连接仪表。

## 11. 过期结果对用户可见性（2026-12-05，#111）

保留期一过，`expire_ready_assets()` 就把资产软删，随后对象被回收。改前这段链路对用户是**完全静默**的：历史列表的资产 JOIN 带 `status='ready' AND deleted_at IS NULL`，条目整体消失；`/api/assets/:id/content` 对已软删资产返回与「不存在/非本人」完全相同的 `NOT_FOUND`；画廊只渲染 `<img>/<video src>`，没有「不可用」的表达位。用户能观察到的唯一现象是「图没了、链接打不开」，与故障无法区分。

- **历史投影：**`listStudioHistory()` 的资产 JOIN 只保留归属与 `media_type`，可用性改为投影列 `asset_available = (a.status='ready' AND a.deleted_at IS NULL)`。DTO 增加布尔字段 `assetAvailable`，Studio 客户端把它纳入严格校验（缺失/字符串/数字一律 `INVALID_STUDIO_HISTORY_RESPONSE`）。
- **保留条件（与可用判据同源）：**`asset_available` 为真，**或** `a.deleted_at IS NOT NULL AND a.expires_at IS NOT NULL AND a.expires_at <= a.deleted_at`。后者的含义是「到期后被 cleanup 软删」——`expire_ready_assets()` 在 `expires_at <= now()` 时立刻软删，所以 `deleted_at` 不会早于 `expires_at`。用户主动删除时 `deleted_at` 早于 `expires_at`，仍按原行为从历史消失：删除意图不该回显成墓碑。
- **已知判据缺陷：**当前没有 `deleted_reason` 列，`expires_at <= deleted_at` 是**推断**而非标记。用户在「资产已过期、cleanup 尚未跑」的窗口里手动删除，该条也会显示为「已过期」。要彻底区分需新增列与迁移，本轮刻意不引入（开发库已有四条未 apply 的迁移）。
- **界面：**两个工作室对 `assetAvailable === false` 渲染 `role="img"` 占位（`aria-label` = `gallery.expiredResult`），且**整体不渲染**桌面操作区与移动端操作——不给过期条目留下任何能打到失效地址的入口。提示词、模型标签等元信息继续显示，用户仍能确认「当时生成的是什么」。
- **结构依赖：**该查询引用 `assets.expires_at`，只能对已 apply `0045` 的库执行。开发库停在 `0041`，其 Studio 历史在图片方向上本就不可用（`0043` 的引用表也不存在）。
- **证据边界：**单测与组件渲染测试（`taskQuery` 9/9、`taskApi` 29/29、`studioTaskClient` 58/58，全量 1535 项 1533 passed / 0 failed / 2 skipped）。**该查询已在一次性隔离 PostgreSQL 真实执行**（`tests/fixtures/studio-history-postgres.cjs`，报告 `database-acceptance-mxa8gm6c_0bfc6c.json` 顶层 `passed`，4 个新增子项全过、0 failed）：查询用 **runtime 角色**执行（顺带证明 Web 角色对 `assets` 的表级 SELECT 足以读 `expires_at`/`deleted_at`，无 42501）；过期软删由真实 `expire_ready_assets()` 触发，实测得到 `expires_at <= deleted_at`；软删后条目保留为占位且 `assetAvailable=false`，提示词仍在；用户主动删除（`expires_at` 在未来）不出现；仍被活跃任务引用的到期资产不被软删、继续可用；`media='video'` 不串入这些图片任务。**仍未验证：**~~浏览器目击（无真实页面截图）；开发库停在 `0041`，该查询在开发库不可执行~~ → **2026-12-07 已补齐**：开发库迁移到 `0046` 后，用真实资产触发 `expire_ready_assets()` 软删，Studio 历史卡片显示「结果已过期，无法预览或下载」占位、提示词与模型标签保留、无预览/下载/删除入口，截图 `doc/studio-expired-placeholder-2026-12-07.png`；`expires_at <= deleted_at` 在开发库实测成立（`expiry_precedes_deletion=true`）。**剩余未验证：**~~cleanup CLI 的物理对象删除从未执行过~~ → 2026-12-07 #115 已完成一次真实清理（对象确认消失、`purged_at` 写回、幂等复验通过），见 §10.2；但**时间维度（真等 7 天）与常驻/计划任务部署仍未验证**。`expires_at <= deleted_at` 仍是推断判据而非标记，「过期后、cleanup 前手动删除」这一分支仍会误判为已过期。
- **未覆盖（2026-12-15 状态更新）：**My Assets 资产卡片现已显示服务端的计划到期时间；字段为空或旧数据库缺少 `0045` 时显示“到期时间未登记”。后端通过 `to_jsonb` 投影兼容缺列；服务端/客户端 JavaScript 语法、Studio JSX 解析与 `git diff --check` 均已通过，但尚未用真实 Next/PostgreSQL 浏览器目击，也未实际执行数据库查询验证缺列兼容。Assets 页仍不列已回收的过期项；`task.result.assetId` 失效后的详情页 404 文案也未改。

### 11.1 Studio 结果链接加载失败提示（2026-12-15）

- 图片与视频历史缩略图、全屏预览现在监听媒体加载失败，并显示通用文案“结果当前无法访问，可能已过期”；这只表达当前媒体无法加载，不将浏览器错误推断为 404、资源不存在、非本人或已过期。
- 历史 DTO 明确返回 `assetAvailable === false` 时继续使用既有“结果已过期，无法预览或下载”占位；其判据与媒体元素 `onError` 分离。浏览器已报错的历史 URL 不再开放预览、下载、删除或视频延长操作。
- 变更仅限 `packages/studio/src/components/ImageStudio.jsx`、`VideoStudio.jsx` 与中英文消息资源；不改资产内容路由、404 隐私语义、权限、迁移或对象状态。
- 静态解析与差异检查状态见总体计划 §10.4 当前卡；本切片未运行自动化测试、真实浏览器、数据库或 Provider 验收。
