# 阶段 10 小步骤 3：工作流持久化、权限与隔离 PostgreSQL 设计

- 日期：2026-12-19
- 项目：PaintTrack
- 状态：设计完成并通过用户评审（2026-12-19）；实现与隔离 PostgreSQL 验收由 #50 承接
- 前置：#46《固定内置工作流契约、节点白名单与权限边界》已获用户确认
- 本设计约束：只涵盖服务端固定模板 `input.text → model.image.generate → output.asset`，一个 `image.generate` 子任务；不开放用户自定义图、不引入第二笔工作流计费。
- #47 设计轮未改产品代码、schema、迁移或数据库权限，也未运行测试、构建或 PostgreSQL 验收；#50 后续代码与离线证据见 §9.1–§9.2。

## 1. 结论摘要

1. V1 只新增两类持久化实体：平台模板版本 `workflow_templates` 与用户运行 `workflow_runs`。一个 run 对应且只对应一个现有 `generation_tasks` 行。
2. 不新增 `workflow_node_runs`：V1 的节点与连接由固定服务端模板定义，唯一执行节点和状态由 `generation_tasks` 表达。复制/保存、多个模型节点或可恢复的逐节点执行出现前，不应提前造一套第二状态机。
3. 不新增独立工作流账本、报价、Provider 调用或资产存储。任务仍是幂等、路由快照、执行、未知结果、冻结/结算和失败恢复的唯一事实来源。
4. 运行输入正文不重复保存在 `workflow_runs`。既有任务 payload 已承载执行所需输入；run 只保存规范化请求指纹。这样不再复制 prompt，也不新增一份需要独立到期清理的敏感内容。
5. `workflow_runs.task_id` 与 `owner_id` 以复合外键关联 `generation_tasks(id, owner_id)`；结果资产采用 `output_asset_id + owner_id` 复合外键关联 `assets(id, owner_id)`。资产是否为该任务的实际输出仍须由完成函数在任务结果、资产 owner、状态和类型之间核对，因为现有 `assets` 没有 `source_task_id` 列。
6. Web 与 Worker 不获工作流表的表级 DML，也不直接读取内部模板定义。通过独立 `NOLOGIN`、`NOINHERIT`、无特权的 `workflow_owner` 所持有的窄 `SECURITY DEFINER` 函数完成公开模板投影、服务端取模板、运行创建、owner 范围读取和结果资产关联。函数不得以联表查询拼出用户 DTO；跨实体验证按固定顺序分别读取并校验。
7. `workflow_owner` 是新增角色族，实施时必须同步迁移准备/撤权、本地启动器、隔离验收、清理器角色枚举和 DB_SETUP。遗漏任一接线都不得通过扩大 Web/Worker 权限补洞。
8. 迁移序号不在本设计中预定。当前工作树已有多项未提交迁移与 journal/snapshot 变化；实现卡开始时必须先核对最终迁移基线，再分配编号。

## 2. 当前源码事实与设计边界

本设计只基于当前工作树只读核对；工作树有大量既存修改及未跟踪文件，不代表干净分支或可直接迁移的基线。

- `lib/server/db/schema.js` 当前没有 `workflow_templates`、`workflow_runs`、`workflow_node_runs` 或 workflow 资产关联表。
- `generation_tasks` 已有 `(id, owner_id)` 唯一键、`(owner_id, idempotency_key)` 唯一键、请求指纹、状态约束和任务结果；收费提交会在其事务内写任务并复用既有账务函数。
- `assets` 已有 `(id, owner_id)` 唯一键及软删除/到期生命周期；现有任务结果包含内部结果描述，资产内容仍由 owner 授权读取路径提供。
- `task_input_assets` 已通过两条 `(id, owner_id)` 复合外键保证任务、输入资产同属一个 owner，并以 `RESTRICT` 保留引用历史。这是 workflow 外键设计应沿用的模式。
- `runtimePermissions.js` 将 Web、Worker、cleanup 权限拆开；Web/Worker 现有任务表权限较宽，但本设计不把既有权限宽度当作新 workflow 表的授权理由。
- `migrate.js` 由迁移身份执行 Drizzle 迁移；受限 owner role 通过 `SET` 能力临时授给迁移身份，迁移结束在 `finally` 中撤权并检查角色属性/成员关系。
- `testIsolation.js` 要求隔离目标为 loopback，库名包含独立 `test` 或 `acceptance` 词段，并与运行/迁移目标区分；迁移身份和运行身份不同。
- `scripts/accept-database-local.js` 创建随机 `pt_acceptance_<suffix>` 库及运行、Worker、cleanup、bootstrap、migration 和多个 `NOLOGIN` owner 角色；验收报告写入 `.workbuddy/database-acceptance-<suffix>.json`。脚本不自动清理失败/成功资源。
- `scripts/cleanup-acceptance-databases.js` 只处理该脚本创建的精确隔离命名；新 owner role 必须进入数据库存在时和孤儿角色清理两份白名单。资源清理是独立维护动作，不属于验收收尾。
- `docs/records/DB_SETUP.md` 明确应用启动不执行迁移；已成功应用的增量结构应按兼容方式回退应用，不手工 drop 表或删 journal 作为回滚。

## 3. 持久化实体候选

### 3.1 `workflow_templates`：平台固定模板的不可变版本

建议字段：

| 字段 | 类型/约束候选 | 说明 |
|---|---|---|
| `template_id` | `text NOT NULL` | 稳定平台 ID，例如 `builtin.image.basic`；不含 Provider 或凭据信息 |
| `template_version` | `integer NOT NULL CHECK (> 0)` | 模板语义版本，与定义绑定 |
| `contract_version` | `integer NOT NULL CHECK (> 0)` | 工作流请求/输出契约版本 |
| `display_name` | `text NOT NULL` | 用户可见名称 |
| `public_schema` | `jsonb NOT NULL`，object | 公开输入字段与展示信息，不含内部执行配置 |
| `definition` | `jsonb NOT NULL`，object | 服务端节点、边、参数和执行策略；只供内部执行读取 |
| `definition_hash` | 64 位小写 SHA-256 | 运行时重新计算并比较；对规范化定义求哈希 |
| `catalog_policy_version` | `integer NOT NULL CHECK (> 0)` | 模板依赖的目录/能力策略版本 |
| `pricing_policy_version` | `integer NOT NULL CHECK (> 0)` | 模板依赖的报价策略版本；不是价格金额快照 |
| `status` | `draft / published / disabled` CHECK | 只有 `published` 能创建新 run；disabled 不改历史 run |
| `created_at` | `timestamptz NOT NULL DEFAULT clock_timestamp()` | 版本建立时间 |
| `published_at` | `timestamptz NULL` | 发布时写入；与状态组合约束 |
| `disabled_at` | `timestamptz NULL` | 停用时间；与状态组合约束 |

- 主键：`(template_id, template_version)`。不单独对 `template_id` 唯一，允许多个不可变版本并存。
- CHECK：正版本、定义及公开 schema 为 JSON object、hash 格式正确、状态合法；published 必须有 `published_at`，非 published 不得伪造发布时间；disabled 必须有 `disabled_at`。
- 发布后的 `definition`、`public_schema`、契约版本、目录/价格策略版本及 hash 不允许 UPDATE。需要改语义时插入新版本。停用只改变状态和时间，不改发布定义；disabled 版本不重新启用，需新版本恢复服务。
- 初始 V1 模板通过新增迁移的受控 seed 创建。模板发布/停用 UI、HTTP 写入口及管理员工作流在本卡范围外；后续如引入，需要独立权限和审计设计。
- 普通用户的模板目录由安全投影函数返回 `published` 行的公开字段；内部 `definition` 不随目录 API 返回。运行入口使用单独的内部读取函数取得完整定义，并重新计算 hash。

### 3.2 `workflow_runs`：一次用户运行

建议字段：

| 字段 | 类型/约束候选 | 说明 |
|---|---|---|
| `id` | `uuid PRIMARY KEY DEFAULT gen_random_uuid()` | run ID |
| `owner_id` | `uuid NOT NULL` | 从已验证会话取得，客户端不得指定 |
| `template_id` / `template_version` | `text` / `integer NOT NULL` | 复合 FK 指向精确模板版本 |
| `contract_version` | `integer NOT NULL` | 创建时版本快照 |
| `definition_hash` | 64 位小写 SHA-256 | 创建时的定义快照，必须等于模板版本 hash |
| `catalog_policy_version` / `pricing_policy_version` | `integer NOT NULL CHECK (> 0)` | 模板策略版本快照 |
| `task_id` | `uuid NOT NULL UNIQUE` | 唯一 `image.generate` 子任务；run 与 task 一对一 |
| `idempotency_key_hash` | 64 位小写 SHA-256 | 按请求规范计算的幂等键 hash，不保存原始客户端 key |
| `request_fingerprint` | 64 位小写 SHA-256 | 覆盖模板 ID/version、规范化输入、模型/参数；同 owner 同 key 不同指纹必须冲突 |
| `output_asset_id` | `uuid NULL` | 成功归档后关联唯一私有输出；未完成或没有可用资产时为 NULL |
| `created_at` | `timestamptz NOT NULL DEFAULT clock_timestamp()` | 创建时间 |

约束与唯一性：

- `UNIQUE(owner_id, idempotency_key_hash)`：幂等键归属于 owner；冲突时比较 `request_fingerprint`，同指纹回放原 run，不同指纹返回冲突。
- `UNIQUE(id, owner_id)`：供后续子表使用的复合父键；V1 当前不增加 node 子表。
- `UNIQUE(task_id)`：一个 PaintTrack 任务最多关联一个 workflow run。
- `FOREIGN KEY(template_id, template_version) REFERENCES workflow_templates(template_id, template_version) ON DELETE RESTRICT`。
- `FOREIGN KEY(task_id, owner_id) REFERENCES generation_tasks(id, owner_id) ON DELETE RESTRICT`。父表已存在 `(id, owner_id)` 唯一索引。
- `FOREIGN KEY(output_asset_id, owner_id) REFERENCES assets(id, owner_id) ON DELETE RESTRICT`。NULL 结果允许 run 尚无输出；非 NULL 时数据库保证资产与 run 同 owner。
- hash、版本字段使用 CHECK 限定格式与正值。owner、模板引用、task_id、幂等字段及定义快照在创建后不可改；输出资产只能从 NULL 单向写入已验证的输出 ID，重复写同一 ID 幂等，改绑另一 ID 拒绝。
- **不保存 `status`。** Run 展示状态应从唯一子任务的既有状态、结果及可信的未知提交证据派生，避免 workflow 与 task 状态分叉。`generation_tasks.status` 的合法值只有 `queued/running/succeeded/failed/cancelled`；`unknown` 不是任务状态，而是 `provider_calls.status` 的合法值。现有未知提交会通过任务错误码 `PROVIDER_SUBMISSION_UNKNOWN` 表达，并遵循既有待核查/冻结语义。若 run DTO 要展示该情况，应从现有可信任务/Provider 事实派生，不得把它写成任务状态、伪报为 failed 或另存一份 workflow 状态。
- **不保存 prompt/完整 inputs。** `generation_tasks.payload` 是当前执行输入来源。Run 的 fingerprint 足以判断同键重放，不足以复原用户输入；若未来产品要求历史详情显示输入，须另做数据最小化、保留期、删除和访问投影设计。

### 3.3 不新增的表

- `workflow_node_runs`：V1 固定三个静态节点、单个执行节点、无分支/循环/并行。任务状态和结果是唯一运行状态；逐节点表会重复且可能漂移。
- 独立 `workflow_run_assets`：V1 只有一个任务输出。建议用 `workflow_runs.output_asset_id` 表达结果，并以复合 FK 锁住 owner。任务结果仍是“该资产由此任务产出”的业务证据；创建/完成函数必须核对任务结果中的 asset ID 与资产行 owner、`ready` 状态、媒体类型。当前 `assets` 无 `source_task_id`，不声称该来源关系已被数据库 FK 单独证明。若未来多输出/多资产，另开设计引入关联表及强来源约束。
- `workflow_audit_events`：用户运行不是模板管理操作；本切片使用既有脱敏应用日志和既有任务/账务证据，不复制 prompt/secret。管理员模板发布/停用尚无入口，启用前必须另定持久审计方式；不得把既有 Provider 配置审计表当通用 workflow 审计表。

## 4. 一致性、幂等与事务边界

### 4.1 创建运行

- 幂等身份：`owner_id + hash(Idempotency-Key)`；请求指纹按 #46 规则覆盖规范化模板版本与输入。普通任务与 workflow 共享现有 `generation_tasks` owner/key 唯一性；命中另一类请求但无法匹配既有 workflow run 时，必须冲突，不能把普通任务“收编”为 workflow，也不能再造一笔任务。
- 同 key 同 fingerprint：返回原 run、原 task 与原计价/状态。不得因模板后来 disabled、目录价格更新或 Provider 暂时不可用重新创建任务。
- 同 key 不同 fingerprint：固定冲突错误；不得覆盖 run、改指向或再次冻结。
- 首次运行：服务端取 owner 与模板版本，校验 published、定义 hash、输入白名单、目录/参数/报价条件；构造规范化 `image.generate` 请求。任务、报价/冻结、run 记录必须处于同一数据库事务边界，并使用同一个已解析 owner 和 idempotency fingerprint。
- 现有 `chargedSubmission` 自己持有建单/计费事务。实现时只能通过可信内部扩展点在同一事务中写 workflow run，或将这段事务协调重构为一个仍复用现有计费原语的内部服务；禁止先提交 task 再补 run、先写 run 再异步收费，或另建一条绕过 `chargedSubmission` 的收费路径。
- 事务提交结果未知时，返回既有未知提交语义；客户端用同一幂等键查询/回放。不得自动生成新 key、重提 Provider 或重复冻结。

### 4.2 完成与资产关联

- 任务 Worker 仍负责执行、Provider 调用、归档、资产生命周期、结算和状态转换。
- 只有任务明确 `succeeded` 且其持久结果指向指定 asset ID，资产同 owner、`ready`、未删除且 `media_type='image'` 时，才能把 `output_asset_id` 从 NULL 写入该 ID。
- 结果关联应与任务成功终态的最终数据库提交同事务提交。若现有 Worker 完成路径无法在同一事务写入，实施卡必须先设计可重放的内部 outbox/恢复协议；不得让接口把“任务成功但 run 资产关联丢失”误报成完整成功。
- 资产后续过期/软删除后，外键保留引用行；读接口依据既有资产服务返回不可用状态，不返回 storage key 或供应商 URL。到期清理只更新 assets 生命周期，不删除 run/task 证据。
- 被拒绝的资产关联、task/run FK、对象存储或结算回滚应使同一事务整体回滚；已经写入对象存储但数据库事务失败的对象由既有孤儿回收语义处理。

## 5. 状态、索引与删除生命周期

### 5.1 最小索引

- `workflow_templates` 主键 `(template_id, template_version)` 已覆盖按模板最新版本读取；如真实查询需要按状态列目录，再加窄索引 `(status, template_id, template_version DESC)`。先以查询计划/数据量证明需要，不预建 GIN。
- `workflow_runs` 唯一索引 `(owner_id, idempotency_key_hash)` 支持幂等。
- `workflow_runs` 唯一 `task_id` 支持 task→run 一对一定位及 FK；PostgreSQL 唯一约束自带索引。
- 用户历史列表增加 `(owner_id, created_at DESC, id DESC)`；按该键做游标分页，不加对 `request_fingerprint`、prompt 或 JSON 的索引。
- `output_asset_id` 的 FK 由 assets 主键/owner 唯一索引验证；若后续需要按资产反查 run 再单独加索引。

### 5.2 删除与保留

- 所有 FK 候选使用 `ON DELETE RESTRICT`，不对 run、task、template 或 asset 做级联硬删除。该约束保留幂等、账务/任务和资产追溯依据。
- 工作流 API 不实现硬删除。用户注销、导出、账户删除与 run/task/asset 留存冲突属于阶段 11 的独立数据治理决策；在该策略完成前不能以 ON DELETE CASCADE 省事。
- `assets` 继续沿用现有软删除和到期清理；run 保留输出 ID 和任务关联，资产不可读时按资产服务语义显示不可用。
- 模板新版本追加，不覆写旧版本；停用阻止新 run，不改写或取消已创建任务。
- 当前用户级运行保留期未定义。本设计不擅自增加 TTL/清理 job；实施前由阶段 11 数据保留政策决定，且清理须同时保住任务幂等与财务证据。

## 6. 权限与投影矩阵

`workflow_owner` 命名候选：`pt_workflow_owner_<database-md5-16hex>`；必须与其他 owner role 一样检查 `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`，且不得有任何持久成员关系。命名最终形态待实现评审。

| 身份 | 允许能力 | 明确拒绝 |
|---|---|---|
| 普通用户（经 Web runtime） | 认证后读取 published 模板安全 DTO；创建自己的 run；读取自己的 run 摘要/关联 task 与结果；访问资产仍走既有 owner 内容路由 | 直接 SELECT/INSERT/UPDATE/DELETE workflow 表；读取 draft/disabled 内部定义；指定 owner、task、route snapshot、Provider 或 asset；跨 owner 查询；工作流层写账本/调用 Provider |
| Web runtime DB role | 仅 `EXECUTE`：published 模板 DTO 投影、内部 published 模板读取、run 创建与 owner 过滤读取；既有任务提交/收费权限不扩大 | workflow 表的直接 SELECT/INSERT/UPDATE/DELETE；模板写函数；Worker 资产关联函数；其他 owner 的业务访问 |
| Worker DB role | 仅 `EXECUTE workflow_run_attach_output(...)`，将已成功任务的真实资产关联到其 run；其他执行权限沿用现有 Worker 清单 | workflow 表直接 DML/SELECT；创建模板/run；写入非任务结果资产；改 owner/template/task/idempotency |
| migration DB role | 对通过目标校验的库应用新迁移；在迁移锁内短暂 `SET ROLE workflow_owner` 创建对象/seed/授权，`finally` 撤权并核验 | 运行用户请求、常驻拥有 owner membership、执行 workflow run、调用 Provider/收费 |
| `workflow_owner` NOLOGIN owner | 作为受控 `SECURITY DEFINER` 函数与 workflow 表的 owner；函数只做白名单读/写。必要的既有表权限限制为验证 task/asset 所需列 | LOGIN、继承、superuser/createrole/createdb/bypassrls；直接运行服务；接收 Web/Worker 常驻成员关系 |
| 管理员 Web 会话 | 当前无模板管理入口；此版本不赋予模板写权限。未来发布/停用需另卡、显式授权和不可抵赖审计 | 不能因 admin 角色跳过 owner 过滤，也不能经 HTTP 任意改模板定义/版本 |
| cleanup role | 无 workflow 权限；只继续清理 assets | 不读写 workflow 记录、不删除 run/task/template |

### 6.1 SECURITY DEFINER 函数候选

全部函数固定 `search_path = pg_catalog`，并对 PaintTrack 表/函数使用显式 `public.` 限定；不要把可由非受信角色创建对象的 schema 放进 SECURITY DEFINER 的解析路径。参数化并返回显式列，不返回 `SETOF` 整行或任意 JSON；撤销默认 `PUBLIC EXECUTE` 后按角色授最小执行权。函数 owner 使用上述 `workflow_owner`，而不是复用 ledger/admin_models owner。

1. `workflow_templates_public_read(...)`：只读 published 模板的公开字段，不返回 `definition`、内部参数映射或凭据引用。
2. `workflow_template_for_execution(template_id, template_version)`：只返回当前仍 published 的精确服务端定义；只授 Web runtime 执行权，调用方不得把返回值透传给浏览器。
3. `workflow_run_create(...)`：在调用者已经持有的任务/收费事务内，校验精确 published 模板版本、hash、owner/task 一致性和请求 hash 后插入 run；拒绝客户端任意给 task/owner 的通用写路径。
4. `workflow_runs_read(owner_id, run_id/cursor)`：窄字段投影且强制 `owner_id` 条件，不 join generation_tasks/assets；Web 再调用既有 task/asset owner 查询取得状态和内容。
5. `workflow_run_attach_output(owner_id, run_id, task_id, asset_id)`：只授权 Worker；分步读取并验证 run/task/asset 的 owner、任务终态/结果、asset ready/image 状态，重复同一 ID 幂等，任何不匹配均拒绝。

这些函数只提供数据库层最小投影/受控 mutation；HTTP 层仍必须使用已认证 session owner，不接受客户端自报 owner。普通管理员不获得函数 owner 或迁移身份。

## 7. 迁移前检查与回滚/兼容条件

### 7.1 前置条件

1. 用户完成本设计评审，另开实现/迁移卡并明确授权；本卡不构成数据库操作许可。
2. 记录开工时 `git status --short`，核对所有既存 migration、schema、journal、snapshot 和权限文件差异。当前工作树有多项未提交迁移及 `_journal.json` 修改，不能直接照历史最高编号推断新序号。
3. 明确 migration target、runtime、Worker、migration 与 local admin 的目标库/身份；沿用 `assertMigrationIdentity` / `testIsolation`，禁止把开发/生产库当验收目标。
4. 有价值目标先备份；本设计阶段不连库，不提供真实目标执行命令。
5. 迁移只新增 schema 和首个固定模板 seed；不改写历史 SQL，不改既有表数据/余额/任务，不给现有 runtime/Worker 扩表级 DML。
6. 在 schema、migration SQL、journal、snapshot 生成/校验后，确认所有 FK 与唯一索引使用不冲突名称；函数所有者、默认 PUBLIC 权限、`search_path`、`SECURITY DEFINER` 执行者和列级 grants 都有正反例。
7. 若模板 owner role 被采用，以下实现接线必须同一切片完成：`migrate.js` 的受限角色准备/属性校验/临时授予与撤权；本地启动器角色推导；隔离验收的建角色/报告；验收 cleanup 的库内与孤儿 owner 名单；`runtimePermissions.js` 函数授权；`DB_SETUP.md` 和总体计划记录。
8. 用户资产结果关联须能与 Worker 的 task terminal/result 提交保持事务一致；不能做到时先补可恢复 outbox 设计，不降级为状态双写。

### 7.2 兼容和失败处理

- 新表、新函数、新 owner role 全为增量对象；旧应用不读取它们时仍可运行。应用版本回退后保留表、数据、函数、角色和 journal，不执行手工 drop。
- 迁移中失败：先检查 Drizzle journal、事务结果和受限 owner membership；事务回滚应无半套 schema。若 DDL/seed 已提交，则记录现场并以新的前向迁移修正，不改已应用 SQL、不删 journal 行。
- 新应用回滚：关闭 workflow 入口/路由，保留持久化数据和任务关联；旧 Worker/Studio 不应因额外 workflow 表失败。不得删除仍被任务/资产/幂等记录引用的行。
- 无法安全修复时，在另一恢复目标验证备份和兼容性；结构恢复、数据清除、角色清理另开卡。验收失败或中断的数据库、角色、报告照既有策略保留，除非后续获得独立清理授权。

## 8. 隔离 PostgreSQL 验收方案（未来实现卡）

### 8.1 前置与资源

- 只通过现有 `npm run test:db:local` / `scripts/accept-database-local.js` 扩展 fixture；不连接/复用开发库、生产库或历史 acceptance 库。
- 由验收脚本生成随机 `pt_acceptance_<suffix>` 目标，满足 loopback 与独立名称；迁移、Web runtime、Worker、cleanup、bootstrap 身份互异并按现有目标校验。
- 新 workflow owner 以目标数据库哈希派生，确认其所有受限属性、零成员关系；迁移中临时 `SET` 成功且 finally 撤权后成员关系归零。
- 新增独立 fixture（名称候选 `tests/fixtures/workflow-persistence-postgres.cjs`）并由总验收脚本调用；只用合成模板、合成会话/用户、既有本机合成任务和内存资产对象，不接真实 Provider、不收费真实额度、不发网络请求。
- 报告仍写 `.workbuddy/database-acceptance-<suffix>.json`；检查顶层状态与每个 workflow fixture 结果。成功、失败或中断资源均保留，不自动 DROP。

### 8.2 正向用例

1. 空隔离库迁移后，模板/运行表、复合唯一约束、FK、状态/hash CHECK、函数 owner、journal/hash/snapshot 一致。
2. 发布的模板目录只返回 V1 的公开 DTO；内部运行读取可取得定义且服务器计算 hash 匹配；draft/disabled 不可供新建 run。
3. 以同一事务创建唯一 generation task、既有报价/冻结和 workflow run；run/task owner、模板 version/hash/policy 版本一致，`route_snapshot` 仍由现有可信 resolver 生成。
4. 同 owner 同幂等 key 与同 fingerprint 并发提交：仅一个 run/task/quote/reservation，后续回放原 run/task/报价；不重复 Worker 派发。
5. 同 key 不同 fingerprint 冲突；模板在原任务创建后被 disable 或新版本发布，旧 key 回放仍得到原 run，不按新版本新建任务。
6. Worker 在 task 成功并有已归档 ready image 后关联 output asset；复合 FK 通过、同 asset 重放幂等；run 状态从 task 投影一致。
7. 资产软删除/到期后 run/task 保留，输出可用性按既有资产 owner endpoint 显示，不因删除资产内容而删除 workflow/task 事实。
8. 事务在 task/run/charge 任一写入阶段失败时整体回滚，连接被释放；已确认提交未知时只按同 key 查询恢复，不自动重提。

### 8.3 负向与权限用例

1. Web/Worker 对 `workflow_templates`、`workflow_runs` 无直接表级/列级 SELECT、INSERT、UPDATE、DELETE；用 `has_column_privilege(table,column,privilege,role)` 四参数检查，再用真实会话尝试操作并期待 42501。
2. Web 不能执行 Worker-only `workflow_run_attach_output`；Worker 不能执行模板内部读取/run 创建；cleanup 无任何 workflow grants；函数 `PUBLIC EXECUTE` 已撤回。
3. 非认证用户 HTTP 不能列模板内部定义或创建 run；认证用户无法用伪造 owner_id 查询/运行他人数据。
4. 强行建立 run→other-owner task、run→other-owner output asset 的复合 FK 负例必须失败；同 run 重复 task、owner+key 重复行必须被唯一约束拒绝。
5. definition hash 错误、模板版本不存在/disabled、参数越界、额外节点/字段、Provider/base URL/secret 注入、非 image.generate task 均 fail closed。
6. 将其他 asset ID、非 ready、deleted、非 image 资产或不等于 task.result 的 asset 关联到 run 必须拒绝；失败任务不能绑定输出。
7. Web/Worker 不能 UPDATE owner、task、模板版本、幂等 key/hash 或 request fingerprint；发布模板 definition 的 UPDATE/DELETE 被拒绝。
8. 同 owner 并发 race、跨 owner 同 key、同 key 不同指纹、任务插入成功但 workflow 插入失败等竞态分别检查零重复任务/账务/运行记录。
9. 日志、机器报告和 HTTP DTO 不包含 prompt 正文、上游 URL、secret、storage key、连接串或原始幂等 key。

### 8.4 报告、资源与验收判定

- 通过条件：报告顶层 `passed`；迁移与 journal/snapshot 校验通过；owner 函数与实际 ACL 正反例通过；唯一任务/run/idempotency/资产关系正反例通过；无 Provider/收费外部副作用；fixture 无跳过后被误报为通过。
- 失败时保存报告及其随机库/角色用于复盘，不复用为下一轮目标。`cleanup-acceptance-databases.js` 只在另行授权的维护任务中运行；清理器必须显式登记 workflow owner role，检查库和对象依赖后才能处理。
- 验收报告只能证明目标隔离库和 fixture 覆盖范围，不证明开发库/生产库权限、生产迁移、浏览器产品流程、Provider 或收费正确。

## 9. #47 设计评审前决策与实现阻断（历史）

以下属于本设计明确提出的候选，不伪装成现有实现：

1. 是否接受独立 `workflow_owner` 和 5 个固定安全函数边界；若评审选择其他方案，仍须保持 Web/Worker 不获工作流表通用 SELECT/DML，并保留函数正反权限验收。
2. `workflow_templates.public_schema` 与 `definition` 的 JSON 结构/规范化算法，以及 definition hash 的 canonical JSON 实现，需在代码接口设计中定稿。
3. `workflow_runs` 幂等键哈希的编码/规范化方式，须与现有 task 幂等语义无歧义；原始输入不落入 workflow 表。
4. Worker 能否将 output asset 关联纳入 task succeeded/result 的同一事务，是实现前置；若不能，先设计 outbox/reconcile，不能降低一致性要求。
5. 新 owner role 的数据库名派生、角色属性断言、迁移身份临时授权、验收报告与 cleanup 白名单需一起实施；完成前禁止迁移。
6. 当前工作树的 migration 编号、journal/snapshot 基线与校验结果需在实现卡开工时重新确定，不在本设计中锁定 `0052` 或其他序号。
7. 模板管理员发布/停用、持久审计、运行保留期、账户删除/导出均未定义，分别留给后续独立授权步骤；本设计不开放模板写 UI 或用户保存/编辑。

## 9.1 #50 实现决策：JSON 规范化与哈希

#50 首个代码切片已将规范化逻辑收敛到 `lib/server/jsonCanonicalization.js`，固定 `CANONICAL_JSON_VERSION = 1`：

- 接受 `null`、布尔、有限数值、字符串、无洞数组及普通对象；对象键按 JavaScript 默认 UTF-16 字典序递归排序，数组顺序不变，字符串不作 Unicode 正规化，数值按 `JSON.stringify` 的 JSON 表示编码。
- 拒绝 `undefined`、函数、symbol、BigInt、非有限数、循环引用、稀疏数组、数组额外属性、symbol 键、访问器属性及非普通对象；限制最大深度 128、节点 100,000，避免意外输入造成无界递归/遍历。
- 所有摘要为规范化 UTF-8 字节的 SHA-256 小写十六进制。定义摘要计算完整模板 `definition`；工作流请求指纹计算 `{ templateId, templateVersion, inputs, selection }`，其中 `inputs` 与 `selection` 必须先按已发布模板的闭合 schema 规范化；幂等键摘要计算验证后的原始 `Idempotency-Key` UTF-8 字节，不 trim、不做 Unicode 变换，owner 仍单独参与唯一作用域。
- 对现有任务请求指纹和可信路由快照哈希复用同一 canonical JSON 实现；针对已有合法 JSON 的序列化字节必须保持不变，避免既有任务幂等键因代码重构失效。JSON v1 语义一经用于持久化模板，不得静默更改；后续算法变化须走新的契约版本，并保留旧版本读取/校验实现。

以上为 #50 的实现约束，不代表 workflow definition、request fingerprint、幂等键 hash 的具体业务调用已经全部接线；后续代码切片须按本节实现并测试这些调用点。

## 9.2 #50 实现记录：Drizzle 表结构（2026-12-21 复核）

- `lib/server/db/schema.js` 定义并导出 `workflowTemplates`、`workflowRuns`；`schema.cjs` 沿用对同一文件的转发，不维持第二套定义。
- `workflow_templates` 用 `(template_id, template_version)` 作主键，公开 schema 与内部定义分列，限制两者为 JSON 对象，校验版本为正数及定义摘要格式。生命周期 CHECK 校验 `draft`、`published`、`disabled` 的时间组合：停用保留发布时间。**行内 CHECK 不验证跨更新的状态转换**，不能替代已发布定义的不可变边界或禁止停用后重新发布的 SQL 规则。
- `workflow_runs` 用复合外键约束模板版本、任务与输出资产；任务和资产的引用都包含 `owner_id`，复用已有父表复合唯一键，三个外键均 `ON DELETE RESTRICT`。一个任务最多对应一个 run；`(owner_id, idempotency_key_hash)` 唯一，历史索引为 `(owner_id, created_at DESC, id DESC)`。run 不复制任务状态、prompt 正文或原始幂等键；可空输出引用的实际来源仍由后续 Worker 事务校验。
- 定向验证：从仓库根目录运行 `node --test --test-reporter=spec tests/databaseInfrastructure.test.js tests/jsonCanonicalization.test.js tests/taskSubmission.test.js tests/modelRouteResolver.test.js`，**45 通过、0 失败、0 跳过**；其中 4 项为 Drizzle 元数据和渲染表达式断言。既有合法任务指纹与路由快照的兼容性只按用例覆盖记录，不推导真实 PostgreSQL 约束执行。
- 此处只记录 Drizzle 源码与离线证据。迁移 journal 仍止于 `0051_cancel_settlement_boundary`，未登记 `0052` SQL、journal 或 snapshot。此时尚未完成 owner role、窄函数、模板 seed、工作流专用摘要调用、创建/输出事务及隔离夹具；没有连接 PostgreSQL，也未运行迁移检查或真实验收。

## 9.3 #50 实现记录：workflow owner 迁移准备（2026-12-21）

- `lib/server/db/migrate.js` 新增 `workflowOwnerRole(database)`，按数据库名 UTF-8 MD5 前 16 位生成 `pt_workflow_owner_<16 位小写十六进制>`；新增 `prepareWorkflowOwner(client, database)`，创建或校验 `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` 角色。
- 准入复用既有属性探针，并检查该 owner 在 `pg_auth_members` 中既不是 granted role 也不是 member；发现任一属性开启或任何成员关系都拒绝，不尝试修复既有角色。迁移流程在 advisory lock 后准备该 owner，向本次 migration login 临时授予 `INHERIT FALSE, SET TRUE`；标记 GRANT 尝试后即使 GRANT 报错也进入 `finally` 撤权，并复验 owner 零成员关系。owner 不进入 Drizzle/migration/应用连接串。
- `creditFoundation.test.js` 覆盖角色名、严格属性与成员准入、迁移锁内 GRANT 顺序、每轮撤权、GRANT 失败和撤权失败。复跑 **42/42 通过**。验收脚本的 proposed/created 清单与 cleanup 的库内角色及孤儿 owner 名单已登记 workflow owner；`acceptanceCleanup.test.js` **12/12 通过**，覆盖派生名、精确角色序列、依赖拦截及现存库保护。
- 与 `databaseLifecycle.test.js` 合跑共 57 项，56 通过、1 失败、0 跳过。唯一失败是最新 schema 相比仍止于 0051 的 journal 缺少 workflow 两表迁移，正是未登记 migration 前的预期差异证据；不能记成迁移或 PostgreSQL 测试通过。后续登记 migration 前必须先让窄函数及相关角色接线就绪并重核基线。
- 本轮未修改 `runtimePermissions.js`，未创建任何角色或成员关系、未写 DDL 文件、未连接 PostgreSQL；已修改本地验收器和 cleanup 的角色 registry。验收/清理名单完成后，下一小步为工作流窄函数及必要调用方权限，接续顺序由总体计划 §10.4 规定。

## 9.4 #50 实现记录：窄函数与最小权限源码切片（2026-12-21）

> 历史快照：下文关于 allowlist、625 锁与标记尚未接线的描述已由 §9.5–9.6 取代。授权代码的实际顺序为先取迁移同键锁、再核对既有成员关系，不以下文顺序为准。

- `drizzle/0052_workflow_functions.sql` 是未登记迁移草稿：创建模板生命周期守卫、published 模板公开投影/内部定义读取、run 创建/owner 分页读取、Worker 输出关联五类固定函数；固定 `SECURITY DEFINER SET search_path = pg_catalog`、显式 `public.` 引用并撤销 PUBLIC 权限。工作流表由派生 `workflow_owner` 持有；其父表权限限于核对任务原始键/JSON 标记/状态/结果及资产 owner/类型/状态/软删除列，不授父表 UPDATE。
- run 创建函数验证原始幂等键格式并在数据库内重算 UTF-8 SHA-256，与传入 hash 绑定；仅接受精确六键 `_workflow` JSONB 标记，比较 JSON 值及类型，并核对同 owner 的 `image.generate` 任务。首次创建要求 task 仍 queued 且没有结果；回放使用 run 保存的 definition hash，不要求模板仍 published，并验证传入的原 task ID、请求 fingerprint、模板版本和 task 标记一致。
- `runtimePermissions.js` 增加 Web 四函数、Worker 输出关联一函数的 EXECUTE 授权。每个运行角色的授权在一个事务内执行：核对 owner 没有任何成员关系、取得与迁移器相同 advisory lock、临时授 migration login `SET`、切换 owner 授权、复核 `has_function_privilege`、撤销成员并核对零关系；失败时回滚并重置角色。cleanup 不获得 workflow 函数权限。
- `creditFoundation.test.js` 增加函数签名/权限边界、安装缺失/不完整、错误角色、预存 owner membership、中途 EXECUTE grant 失败和撤权失败用例。定向运行 `node --check lib/server/db/runtimePermissions.js` 与 `node --test tests/creditFoundation.test.js tests/localRegistrationLauncher.test.js tests/acceptanceCleanup.test.js tests/databaseInfrastructure.test.js`：**96 项通过、0 失败、0 跳过**。另用官方 PostgreSQL 16 文档核对 SHA-256/UTF-8 内置函数与 `SET ROLE` 说明；该核对和模拟测试均不代替真实 SQL 执行。
- **未验证及阻断。** 当前迁移 journal 仍止于 `0051_cancel_settlement_boundary`；未登记 `0052`、未生成 workflow snapshot、未运行迁移检查、未连库。未证明 SQL 在 PostgreSQL 中实际可创建/调用、真实 role ACL/并发锁行为、JSONB 负例或输出与软删除竞态。**此处原“模板 seed 尚未实现”的状态已由 §9.5/当前实现记录接续取代：**当前存在未登记的动态目录 V1 seed 草稿，源码/离线一致性见 §9.5；其余真实 PostgreSQL、ACL、Worker 输出事务和独立 fixture 门禁仍未通过。创建函数当前需要事务调用方先提供 task ID；与现有收费 625 锁的顺序尚未统一，也没有可信 `_workflow` 写入路径。
- 当前工作树全局 `git diff --check` 被既存 `tests/catalogHttp.test.js:197` 尾随空格挡住；本轮没有修改该文件。开发库/生产库、数据库/角色、Worker/任务、Provider、真实收费、云资源和公开 API/UI 均未触及。**历史接续记录：**当时建议的固定 V1 seed、definition/request/idempotency 摘要接线与回放原 task ID 事务内接口，已由本稿 §9.5 的后续离线切片接续；当前唯一 seed 阻断是正式逻辑模型 allowlist 未获批准。0052 仍不得登记，直到后续事务接线和 fixture 满足迁移门禁。

## 9.5 #50 实现记录：V1 模板、摘要和收费提交回放（2026-12-21）

- 新增 `lib/server/tasks/workflowTemplateV1.js` 与 `tests/workflowTemplateV1.test.js`。构造器生成固定 `builtin.image.basic` V1：`input.text → model.image.generate → output.asset`，闭合输入/选择 schema，单个 `image.generate`、`outputCount=1`。版本、契约、目录策略和价格策略版本均为 1；definition 与公开 schema 都按 canonical JSON v1 计算/校验摘要。应用户纠正，模板定义采用 `current_enabled_catalog` 策略，从现有后台逻辑模型目录选当前启用、图片类型且支持 `image.generate` 的模型，不要求用户提供 ID，不把模型 ID 写死在前端或模板 seed。
- `normalizeWorkflowRequest()` 校验闭合字段，补齐省略的默认比例/清晰度，显式 `null` 因与公开 schema 的字符串类型不符而拒绝；对 `{templateId, templateVersion, inputs, selection}` 求专用请求指纹。原始幂等键通过格式校验后直接对 UTF-8 字节求 SHA-256。`createWorkflowTemplateStore()` 调用公开目录和精确版本内部投影函数，显式映射公开 DTO 并在执行读取时重算 definition/public schema 摘要；目前只证明源码接线，尚无迁移 seed 或真实 PostgreSQL 行。
- `chargedSubmission.js` 增加仅内部调用的 `submitWorkflow()`，当前未接 HTTP 路由。它先按 owner/key 的既有 625 advisory lock 检查 task；命中时要求专用请求指纹匹配，调用八参 `workflow_run_create(..., p_replay_only=true)` 取回原 run，再通过既有 verified 收费函数读取原报价。首次路径把 task INSERT、收费/冻结调用和 `workflow_run_create(..., false)` 放在同一个已借出的 `client` 事务中。初始 pool 预查询之后若模板/路由准备失败，会再取同一锁检查是否有并发提交的 run，避免把原目录错误返回给已成功的同键请求。
- `0052_workflow_functions.sql` 的函数签名、PUBLIC 撤权与 `runtimePermissions.js` / `creditFoundation.test.js` 的八参声明保持同步；SQL 草稿在 shared 625 lock 下提供 replay-only 失败关闭，缺 run 时禁止回放路径插入。测试覆盖模板闭合与摘要、投影 DTO 不泄漏 definition、null 负例、首次调用顺序/marker、原 run/task/报价重放、不读取当前模板/目录/价格、普通与 workflow 双向同键冲突、run 缺失不补挂、预查询后并发回放、run 创建错误回滚。语法检查通过；`workflowTemplateV1.test.js`、`chargedSubmission.test.js`、`creditFoundation.test.js`、`databaseInfrastructure.test.js` 共 **81 项通过、0 失败、0 跳过**。
- **仍未通过的门禁。** 用户纠正了模型来源：可选模型应来自后台配置驱动的现有逻辑模型目录，前端读取可用目录，目录为空时呈现空态；不应要求用户手工列模型 ID。源码与未登记 `0052_workflow_functions.sql` seed 均采用动态目录策略，不含具体模型 ID。动态目录/seed 五组定向离线回归 **92/92**；测试实际解析 seed 中的 `public_schema` 与 `definition`，分别和运行时模板做深比较，并确认 definition SHA-256 一致。另覆盖目录空结果与未配置模型在实时路由阶段被拒绝且不建单/收费。代码检查显示现有 `credit_expected_task_price` 只读取图片 payload 的 `outputCount`/`size`，对额外 `_workflow` 字段无显式依赖；这不是 verified 收费 SQL 在真实数据库中与新 payload 兼容或事务原子性的证明。`0052` 未登记，journal/snapshot 未动，未运行迁移检查或真实 PG；Worker runId/成功结果/输出资产同事务关联、软删除并发 fixture 和任何 workflow HTTP/UI 入口仍未完成。
- 下一步按总体计划 §10.4 先复核 verified 收费函数与真实 SQL 兼容性，再接 Worker 同事务输出关联和 fixture；事务及 fixture 达到门禁后才登记迁移和生成 snapshot。无需用户提供逻辑模型 ID。

## 9.6 #50 实现记录：#62 首次提交与 verified 收费源码复核（2026-12-22）

- **首次提交。** `submitWorkflow()` 先验证普通图片 payload，取得 owner/key 625 锁及模型 626 锁，核对路由中的模型主键和目录版本，再读 `0049` 的价格投影（含 `publication_mode`）并采样数据库时钟。报价使用不含 `_workflow` 的规范化请求；仅在写入任务时附加六字段标记。该 `client` 内按 task INSERT → 八参 verified → `workflow_run_create(..., false)` → COMMIT 执行，失败走 ROLLBACK。`0047` 的模型变更及 `0049` 的即时发布同用 626 模型锁；`0030` 的收费底层另用 629 task 锁，`0025` 报价触发器在同事务内复取 626 并核对价格头与快照。
- **金额与身份。** `0031` verified 首次提交调用由 `0044` 替换的复算函数，按张使用 `outputCount`，历史按分辨率再读 `size`；两个分支不闭合检查任务 JSON 的键集，所以 `_workflow` 不参与金额。`0030` 按 owner/task 读取任务，报价继承任务原始幂等键及工作流指纹，不按普通任务格式重新计算。正价复用 `0026` 的预留，零价按源码只落报价、不建账户或账本事件。`0052` run 函数检查同 owner 的任务、原始 key 和六字段 marker；主流程由 `submitWorkflow()` 将同一指纹写入 task 列与 marker，窄函数对照的是 marker 而非重算任务指纹。源码不需要新增收费重载、扩大权限或放宽校验。
- **回放与角色。** 先持 625 核对原 task 指纹，再用 replay-only 取回原 run，最后仅以 owner/task 两参调用 verified；无报价时缺少首建参数而拒绝，不补扣。Web 的收费授权仍只有现有价格投影和 verified 执行权，不额外给旧收费函数或账务表权限。`workflow_owner` 不参与收费调用；Worker/cleanup 无此账务授权。共享数据库角色不是用户身份，未来公开入口仍必须从已验证会话解析 owner。
- **本轮离线证据。** 只改 `tests/workflowTemplateV1.test.js`：锁与 SQL 调用顺序、legacy/即时按张报价、正价及零价、精确八参绑定与两参回放、verified 拒绝后回滚且不创建 run；保留 run 创建失败回滚用例。单文件 **16/16**；与 `chargedSubmission`、`pricingQuote`、`creditFoundation`、`databaseInfrastructure`、`modelCatalog` 六组定向共 **153 通过、0 失败、0 跳过**，语法检查通过。这里验证 JS 与 SQL 调用契约，数据库响应仍是替身。
- **隔离 PostgreSQL 待证。** 用真实 Web 角色和真实 verified/`0052` 函数验旧分辨率及即时按张的金额、task/quote/run 指纹一致、正价恰好一次冻结与零价无账户/冻结/账本；在 verified 拒绝或收费后建 run 失败时核对任务、报价、预留、账本事件、余额与 run 无残留或变动。并发同键需核对原 task/run/quote、账务零增量，模板停用或价格变动后仍能回放；跨 owner 和 Web/Worker/cleanup 的正反 ACL 也要实测。现有普通收费 fixture 和本轮模拟均不能替代这些检查。`0052` 仍未登记、未运行迁移检查、未连库；本轮停在 Worker 输出同事务关联之前，接续以总体计划 §10.4 为准。

## 9.7 #50 实现记录：#63 Worker 输出同事务（2026-12-22）

- **提交边界。** 同步完成与轮询成功共用 `finalizeSuccess()`：必要时先在事务外下载；同一 `client` 做资产 `pending→ready`、复核 task 与 Provider call 租约、完成 Provider call、写 task `succeeded/result`、关联 run 后才 COMMIT。工作流必须有实际归档图片；无归档配置在派发前拒绝，仅有 Provider 描述符不能通过。`_workflow` 留在持久 task，Submit 传给适配器的执行参数不含该标记。
- **替代 §6.1 第 5 项的四参提案。** 未登记的 `0052` 改为 `workflow_run_attach_output(owner_id, task_id, asset_id)`，在函数内按唯一 task ID 和 owner 锁定 run，核对六字段标记、task 类型与成功结果、同 owner 的 `ready/image` 未删除图片以及归档 metadata 的 `source/taskId`。同一已关联资产重放无写入，改绑拒绝；后续软删不抹去关联。`workflow_owner` 增加 `assets.metadata` 列级只读以核对来源，无父表 UPDATE；Web 四项、Worker 一项、cleanup 零项的 EXECUTE 边界不变，Worker 不直读工作流表。当前首绑资产在同一事务新建并更新，正常路径在提交前不对清理可见；不引入将历史资产补挂为输出的流程。
- **失败语义。** 普通完成 SQL 依据持久 `_workflow` 键排除工作流；通用 Worker 不允许工作流使用无事务的结果兜底。窄函数拒绝或回执不一致会回滚工作流完成点，再由执行器回滚整个成功事务；确定未发出 COMMIT 时清理本次归档对象，COMMIT 结果不明时保留。关联失败保留已受理作业，后续重领沿用原作业，不创建第二次提交。未改收费与结算规则。
- **验收边界。** 九组定向离线 **266 通过、0 失败、0 跳过**（含工作流 17 项），四个服务端 JS 语法检查通过。已覆盖同步/轮询、精确参数与事务顺序、缺 run/错误回执回滚、COMMIT 结果未知保留对象、缺归档、伪结果描述符、普通完成和角色授权断言；不是 PostgreSQL 持久化证据。下一小步补独立 fixture，验证实际 ACL、跨 owner、非本任务/非 ready 图片、同资产重放、改绑拒绝、软删/到期竞争、完整回滚及 §9.6 收费/并发断言；fixture 齐备后才检查并登记迁移。未连库、未启用公开 workflow API/UI、未调用真实 Provider 或收费。

## 9.8 #50 实现记录：#64 独立 PostgreSQL 夹具（2026-12-22）

- **运行边界。** `tests/fixtures/workflow-persistence-postgres.cjs` 是 `scripts/accept-database-local.js` 的默认末项。写入前核对回环 `5433`、新随机 `pt_acceptance_<suffix>` 及 Web/Worker/cleanup/migration 会话身份，不另建连接、不启动 HTTP 或 Worker 常驻宿主。模型现种入真实后台目录；暂用既有收费授权助手，收尾撤回本项新增的授权。合成数据与已停用的 V1 seed 随隔离数据库保留，不清理既有库。
- **提交断言。** 用真实 SQL 检查模板的公开/执行投影、生命周期、owner ACL 与撤权后会话拒绝、跨 owner 和 task/asset 复合 FK。同键并发必须看到第二个后端实际等待第一个的 advisory lock；分别核对同指纹回放与异指纹冲突、历史分辨率价/即时按张正价和零价、原价回放、账本与冻结次数、无账户和提交前回滚、预读取后模板被禁用时的晚期 SQL 拒绝并回滚。旧 key 仍应回放原 run/task/quote。
- **Worker 断言。** 用生产队列、执行器、快照选择器和归档器协调真实会话；只有图片源与对象存储为本机替身。提交前独立会话看不到资产和任何终态，Web 软删返回 `NOT_FOUND`；提交后删除不擦除 run 关联。同资产重放、改绑拒绝、非本任务/未就绪资产拒绝；失败事务不留下成功结果或归档对象，Provider call 保留受理事实。未覆盖七天自然到期或公开工作流 HTTP，会话到 owner 的绑定仍是后续 API 验收项。
- **离线结果。** 十组定向 **280 通过、0 失败、0 跳过**；新增两个离线用例验证模块装载与默认接线、错误目标在写入前拒绝。`0052` 未登记，未运行 `db:migrate:check` 或真实 PostgreSQL 夹具。下一小步只核对并登记迁移与快照，顺序以总体计划 §10.4 为准。

## 9.9 #50 实现记录：#65 迁移登记与离线门禁（2026-12-22）

- 复核实际基线 `0051_cancel_settlement_boundary`（journal `idx=50`）；追加 `0052_workflow_functions`（`idx=51`、版本 7、时间单调递增），由当前 `schema.js` 生成 `0052_snapshot.json` 并接 `0051_snapshot.json`。既有 journal 条目、历史 SQL/快照文件未改；新快照中原有 28 张表的定义原样保留。
- 9 条结构 DDL 与 Drizzle 生成结果一致：2 张表、3 个复合外键、4 个索引；`schema.cjs` 无额外差异。安全/seed 扩展单独按一个 `DO` 块验证：临时 `SET ROLE`、两个父表的列级只读、6 个固定 `search_path` 的函数（含 trigger guard）、PUBLIC 撤权、清除临时 schema CREATE。运行角色授权仍沿用 Web 四项、Worker 一项、cleanup 零项。发布 seed 的 `created_at` 和 `published_at` 使用同一次数据库时钟采样，不依赖两次求值先后；不改定义摘要、版本或动态目录规则。
- `npm run db:migrate:check` 通过；十二组定向离线 **324 通过、0 失败、0 跳过**。生命周期用例验证快照、两份 schema、SQL 和迁移链的一致性，并保留对 `0051` 原取消授权边界的检查。模板测试继续深比较两个 seed JSON 和摘要，并断言同次取时。没有连接 PostgreSQL、应用迁移或执行隔离 fixture；真实 SQL 行为、ACL、锁、收费与输出事务仍以总体计划 §10.4 的隔离报告为准。

## 9.10 #50 验收记录：#66 首轮迁移语法阻断（2026-12-22）

- 默认验收器在新建 `pt_acceptance_mxyah2yf_5479b1`（loopback:5433，PostgreSQL 16.15）运行，无 `ACCEPT_FIXTURES` 筛选。报告 `.workbuddy/database-acceptance-mxyah2yf_5479b1.json` 顶层 `failed`。空库和前序增量检查通过；从 `0049` 前基线补齐剩余迁移时失败，`scripts/accept-database-local.js:352`、SQLSTATE `42601`（输入末尾语法错误）。未走到最新迁移完整性检查、运行角色 ACL 验收或 `workflow-persistence-postgres`，没有任何工作流夹具通过证据。
- 源码首要排查点是 `0052` 的 `workflow_run_create`：PL/pgSQL `IF` 条件中未用括号包裹 `CASE … THEN … END`，其中的 `THEN` 可能被当成外层 `IF` 的结束标记。当前脱敏报告只定位调用点，不显示数据库内部出错位置，不能视为根因已证实。本轮只执行验收及核对报告，未修改 SQL 或放宽门禁；失败库和角色保留，不复用。接续按总体计划 §10.4 定位、修正并在另一全新隔离库复验。

## 9.11 #50 修正记录：#67 PL/pgSQL 条件分界（2026-12-22）

- 核对 [PostgreSQL PL/pgSQL 解析器源码](https://github.com/postgres/postgres/blob/REL_16_15/src/pl/plpgsql/src/pl_gram.y)：`expr_until_then` 读取到括号深度为 0 的首个 `THEN`；SQL `CASE` 关键字不会增加该深度。因此原 `OR CASE … THEN` 会提前截断外层 `IF` 条件，与 #66 的 `42601` 相符；报告未能标明具体 SQL 位置，首轮错误是否已解除仍待新库证实。
- 修正未成功应用的 `0052_workflow_functions.sql` 中 `workflow_run_create`：仅用括号包住 `CASE … END` 并注明原因，不改 marker 的对象类型、精确六字段、值校验、拒绝错误、事务/回放、seed 或 ACL。没有修改历史 SQL、journal 或 snapshot。`workflowTemplateV1.test.js` 新增源文件断言：旧 SQL **1 项失败**，修正后通过，同时固定无效 marker 拒绝和精确六键约束。
- `npm run db:migrate:check` 与十二组定向离线 **325 通过、0 失败、0 跳过**。未访问数据库；#66 失败资源与报告不变、不复用。按总体计划 §10.4 在另一全新随机回环库复验迁移及 `workflow-persistence-postgres` 全部必需明细。

## 9.12 #50 验收记录：第二轮停在结构核对（2026-12-22）

- 默认验收在新建 `pt_acceptance_mxycb3bb_52d15b`（loopback:5433，PostgreSQL 16.15）运行，未设置 fixture 筛选。报告 `.workbuddy/database-acceptance-mxycb3bb_52d15b.json` 顶层 `failed`（25 项通过、1 项失败、0 项跳过）。已越过 `42601`，迁移、重复执行与 52 条 journal/hash 核对通过；`pg_tables` 表名与快照对比通过后，migration 会话在 `information_schema.columns` 读到 `workflow_templates` 零列，在 `scripts/accept-database-local.js:406` 以 `LOCAL_CHECK_FAILED` 终止。表名已存在，不能把零列误报成缺表。
- 源码显示 `0052` 将两张工作流表转交独立 `workflow_owner`，临时迁移成员关系结束后撤销；`information_schema.columns` 按当前身份的权限过滤。管理员只读查询确认两表各 13 列、属主是 `workflow_owner`。验收器的列探针改查 `pg_catalog`，保留原结构断言，不补表权限。不改迁移、产品代码、授权和业务夹具；真实复验见下节。
- 本次还未执行工作流 ACL、幂等、合成收费、Worker 输出事务或软删除夹具，不能判定通过。未触及既有业务库、真实 Provider 或真实收费；公开 API/UI 保持关闭。

## 9.13 #50 验收记录：第三轮通过结构核对，工作流历史价格播种失败（2026-12-22）

- `scripts/accept-database-local.js` 改用 `pg_catalog` 读列名、类型、可空性及默认值，保留既有 PK、CHECK 与索引断言。`node --check`、`npm run db:migrate:check` 及 `databaseLifecycle` / `workflowTemplateV1` 两组离线 **35/35** 通过。
- 默认复验报告 `.workbuddy/database-acceptance-mxycjwd2_32468b.json` 顶层 `failed`。新库 `pt_acceptance_mxycjwd2_32468b` 的 52 条迁移记录与 30 张表结构核对通过；工作流真实 owner/ACL 和模板投影/生命周期通过。`workflow-persistence-postgres` 在历史价格 INSERT (`tests/fixtures/workflow-persistence-postgres.cjs:172`) 报 `23514`，脱敏报告未给出 CHECK 名。后续正/零价、并发幂等、事务、Worker 与软删除断言未执行。
- 默认验收另有资产集合、后台模型启停 HTTP、本地 Mock 路由共三项 fixture 失败；可选 MFA 与 8 个 opt-in 项跳过。失败资源与报告保留，无任何既有业务库、真实供应商调用或真实收费。当前接续只定位工作流历史报价播种的 CHECK，不顺手修其他 fixture、不改业务约束。最终仍需全新隔离库的默认验收顶层通过。

## 9.14 #50 修正历史价格夹具的预约时间（2026-12-22）

- `0049_pricing_immediate_publication.sql` 的 `pricing_guard_version()` 对 scheduled 插入要求 `effective_from_us > sampled`；原夹具写 `0` 命中 `23514 / PRICING_PUBLISH_INVALID`，不是表 CHECK。
- `tests/fixtures/workflow-persistence-postgres.cjs` 沿用预约发布路径，用 PostgreSQL 时钟生成未来整秒生效点并等待该时间，再提交工作流。旧分辨率档位仍为 7 tenths，随后即时按张 11 tenths、零价和同键原价回放均保留；触发器、表约束、迁移与权限未改。
- 夹具语法、迁移检查及 `workflowTemplateV1` / `databaseLifecycle` / `pricingQuote` 三组离线 93/93 通过，未连接 PostgreSQL；下一步依总体计划 §10.4 在全新回环库复验。

## 9.15 #50 第四轮：工作流专项通过，默认套件未通过（2026-12-22）

- 默认验收报告 `.workbuddy/database-acceptance-mxye6nmq_b9b203.json` 顶层 `failed`。全新随机回环库 `pt_acceptance_mxye6nmq_b9b203` 共 290 项通过，工作流 8/8：owner/ACL、投影与生命周期、历史价格与并发回放、即时正价/冲突与事务回滚、零价/归属/FK、Worker 原子可见性/软删与输出关联重放、轮询与来源失败回滚、停用拒绝新提交但重放原单。
- 无 fixture 筛选，只未启用可选 MFA 和 8 个 opt-in 项。仍失败的是 `assets-collection-postgres:48`（`expiresAt: null`）、`admin-model-toggle-http-postgres:200`（`1 !== 2`）、`local-mock-route-postgres:263`（`23505`）。测试仅使用合成数据，失败资源保留；未改业务代码、权限或迁移。后继顺序见总体计划 §10.4。

## 9.16 #50 资产集合 DTO 夹具专项通过（2026-12-22）

- 阶段 9 的资产列表 DTO 约定 UTC 微秒 `expiresAt` 或 `null`。旧夹具漏字段；仅同步真实 PostgreSQL 夹具与服务端/客户端测试，保留完整 DTO、归属和分页断言。产品代码、迁移和权限未变。
- 四组离线 14/14；新库专项 `.workbuddy/database-acceptance-mxyefwge_3d8873.json` 顶层 `passed`，资产集合排序分页及账号归属/媒体状态过滤 2/2。筛选只执行资产集合，不能用作默认全量证据；后续见总体计划 §10.4。

## 9.17 #50 后台模型启停 HTTP 夹具专项通过（2026-12-22）

- `0048` 后 `expectedVersion` 校验 `availability_version`，启停不改用于路由快照的 `catalog_version`。HTTP handler 原样返回命令结果。此前 `1 !== 2` 是夹具仍沿用 `0038` 的单版本预期；仅修 `tests/fixtures/admin-model-toggle-http-postgres.cjs`。
- 停用结果为 `enabled=false`、`catalogVersion=1`、`availabilityVersion=2`；同键重放保留原回执，审计配置版本 1→1、摘要启停版本 1→2，模型及唯一幂等行均断言两个版本。过期版本、同键异内容、admin+MFA 与直写拒绝仍验收。
- `adminModelToggle`、`adminModelToggleHttp`、`databaseLifecycle` 定向离线 26/26，夹具语法检查通过。全新回环库 `.workbuddy/database-acceptance-mxyevtbu_6a0da0.json` 顶层 `passed`，启停 HTTP 明细 8/8；会话注入，未启动正式 Next 路由或浏览器，46 个未选 fixture 和可选 MFA 未执行。未改产品、迁移或权限；不是默认全量关卡证据，接续见总体计划 §10.4。

## 9.18 #50 本地 Mock 与前序夹具同库验收（2026-12-22）

- `image-price-head-postgres.cjs` 用随机主键占用了 `local-mock-image`，停用不释放 `0016` 的 `logical_models_logical_model_id_unique`，后续 Mock 固定主键插入同名行触发 `23505`。价格头改用独立合成 ID，沿用 Mock 能力，未修改路由目录、唯一索引或业务代码。
- 单跑报告 `database-acceptance-mxyfxsvu_f4cf2c.json` 顶层 `failed`：旧夹具要求 Web 无快照 INSERT；实际 #120 已授四列。`charged-submission-postgres.cjs`、`charged-catalog-api-postgres.cjs` 收尾只撤本轮新增列权限；`local-mock-route-postgres.cjs` 改验恰有四列 INSERT，不再临时授撤权，保留 Web/Worker 逐列 UPDATE 拒绝及精确清理。`localMockRoutePostgresFixture.test.js` 同步断言中途失败亦无 GRANT/REVOKE。未扩大运行角色权限。
- `localMockRoutePostgresFixture`、`localMockCatalog`、`imagePriceHeadRead`、`webCatalogRouteGrants` 共 26/26。新库四夹具按默认先后合跑，`.workbuddy/database-acceptance-mxyg3bga_012a48.json` 顶层 `passed`，103 条通过，Mock 10/10（含受控合成图生图 HTTP、原字节、释放和归档），可选 MFA 与 43 个未选 fixture 不在范围。不是全量验收。

## 9.19 #50 默认隔离验收通过（2026-12-23）

- **中断记录，不作结论。** `database-acceptance-mxzju3wz_ba8d50.json` 停在 `running`，没有 `finishedAt`，对应进程已退出。288 条通过，资产到期报 `53200`，资产回收与 Studio 历史各报 `LOCAL_CHECK_FAILED`，未记录工作流明细。保留原报告、隔离库和角色；不推断后两项或进程退出的根因。
- **完整复验。** `npm run db:migrate:check` 通过。执行 `npm run test:db:local` 对应的 `node scripts/accept-database-local.js`，未设置 `ACCEPT_FIXTURES`，另建 `pt_acceptance_mxznodv9_59ccc9`（loopback:5433）。`.workbuddy/database-acceptance-mxznodv9_59ccc9.json` 顶层 `passed`，313 条通过、0 失败、0 阻断。对照验收器，39 个默认夹具均执行；两条 `skipped` 仅为可选 `admin-mfa-postgres` 和 8 个 opt-in Next/浏览器专项的汇总。4 条 `running` 是 Worker 开始事件，均有后续通过记录；最终确认无遗留连接或事务。
- **复核范围。** 重复迁移、journal/hash、30 表快照、资产集合、启停 HTTP、本地 Mock、到期软删、回收和历史投影均通过。工作流 8/8：实际角色与 ACL、模板投影与生命周期、历史价并发回放、正价冲突和事务回滚、零价与归属约束、Worker 输出原子可见及软删重放、轮询与错误来源回滚、模板停用后拒绝新请求且保留旧键回放。
- **结论。** #50 在隔离库范围内已验收。未改产品代码、迁移或权限，未复用或清理旧库。未验证开发库升级、生产、公开工作流 HTTP/UI、真实 Provider 或真实收费。运行时有 `pg` 关于同一 client 并发查询的弃用警告，不影响本次结论；升级 `pg` 9 前需另行定位。

## 9.20 #74 已发布模板只读列表与 Studio 模型选择（2026-12-23）

- **只读接口。** `app/api/workflows/templates/route.js` 只导出动态 Node GET，`lib/server/workflowTemplatesHttp.js` 复用同源检查、登录会话及管理员 MFA。通过 `createWorkflowTemplateStore().listPublished()` 查询 `0052` 的公开投影，只接受受支持的 V1。没有该行返回空列表；重复行、schema/摘要/策略不一致或查询异常返回脱敏 503。只输出 `templateId`、`templateVersion`、`displayName`、`publicSchema`，禁止缓存，记录 `workflow.templates.read`。未改 SQL、权限或原单数 `/api/workflow` 阻断入口。
- **Studio。** `packages/studio/package.json` 增加 `./BuiltinWorkflowStudio` 导出。`components/StandaloneShell.js` 仅在工作流标签激活时按账号挂载，不加载旧编辑器、不传生成回调，保留 Design Agent 的页头与退出行为。`packages/studio/src/components/BuiltinWorkflowStudio.jsx` 经 `taskClient.js` 先读模板，有模板才读 `/api/catalog/models?media=image`。显式停用、不可用及仅支持编辑的模型不展示。选择不发请求；刷新、离开、换账号丢弃旧选择并中止旧请求。区分空模板、空目录、401、403 和读取失败。运行按钮禁用。
- **回归。** `tests/assetsClient.test.js` 原 15 个缓存面板断言因工作流改为卸载而失败（14 ≠ 15）；改为逐一核对其余 14 个缓存标签，并单独断言工作流按账号和活动标签挂载，保留 17 个独立导出与缓存行为检查。`tests/workflowTemplatesHttp.test.js` 4 项、`tests/builtinWorkflowStudio.test.js` 7 项，连同 `studioTaskClient`、`assetsClient`、`catalogHttp`、`modelCatalog`、`catalogImageCapabilities`、`accountCenter`、`loginRedirect` 共九文件定向 `node --test` **130/130**，0 失败、0 跳过。`npm run build:studio` 样式与 Babel 82 文件通过；仓库根目录定向 ESLint（含 JSX）通过。
- **证据边界。** HTTP handler 用合成数据库；组件执行真实 React 状态与 effect、内存渲染及替身网络，宿主做编译、首屏登录检查渲染与接线断言。未运行完整 Next 构建、已登录浏览器或本接口实库联调，不证明既有库已迁移。未接工作流写入、执行或资产结果入口，未调用真实 Provider 或收费。

## 9.21 #80 固定模板单任务提交写链设计（2026-12-23）

- **状态与范围。** 本节先记录设计，实施结果见本节后续补记。固定模板 `builtin.image.basic@1` 的 `POST /api/workflows/runs` 已实现并通过定向离线回归；不含运行状态查询、结果读取或 Studio 提交接线。未修改数据库或权限，也没有既有数据库/正式 Next/登录浏览器写链证据。
- **设计时实现事实（历史）。** `createChargedSubmissionService({ pool, routeResolver, workflowTemplateStore })` 已有 `submitWorkflow()`；设计时通用 `createChargedTaskHandler()` 尚未注入 template store，且只调用 `service.submit()`。该差距已由本节后续 #80 实现补记闭合。
- **接口契约候选。** 新建 `POST /api/workflows/runs`。请求体仅含 `templateId`、`templateVersion`、闭合的 `inputs`（`prompt`、可选 `aspectRatio` / `qualityTier`）和 `selection.logicalModelId`；`Idempotency-Key` 必填。owner 只从已验证会话取得；不接受客户端 `ownerId`、task ID、`taskType`、route snapshot、Provider 信息、价格、run ID 或重试次数。`normalizeWorkflowRequest()` 补默认值并计算工作流专用 fingerprint，`buildImageTaskPayload()` 生成唯一 `image.generate` 请求。
- **HTTP 准入与收费门。** 复用任务变更请求的 JSON content type/体积上限、同源 Origin、Idempotency-Key 语法、已登录用户和 admin MFA 检查；错误响应 `no-store`、脱敏且只记录固定事件码。新入口必须按 `app/api/tasks/route.js` 现有 charged gate 选择收费提交服务：普通数据库目录分支同时要求收费与 DB catalog 两项授权；受控本地 Mock 只能沿现有精确 internal guard 与 charged Mock 分支装配。收费关闭、目录未授权、目录失败或特殊免费/受控图片分支都必须显式拒绝，绝不能退回 `createRoutedTaskHandler()`、`createTasksHandler()` 或 `createTaskSubmissionService()` 免费写入。
- **首次提交顺序。** ①用 pool 预查询同 owner + 原始幂等键；命中时先进入原键事务重放，避免当前模板/目录故障遮蔽既有结果。②新单调用 `workflowTemplateStore.getForExecution(id,version)`，仅接收仍发布且 definition/public schema 哈希与固定 V1 完全匹配的版本；再由可信 `createDbModelCatalog({ pool })` + `createModelRouteResolver()` 解析所选逻辑模型和 `image.generate` 主绑定，并用 `assertTrustedRoute()` 校验快照。客户端模型列表只是选择提示，不能代替这次复核。③复用既有 `READ COMMITTED` 事务：持 owner/key 的 625 幂等 advisory lock 并再次处理竞态重放；持模型 626 锁复核 enabled、operation、目录版本与 route snapshot 一致；通过 `pricing_versions_for_submission()` 和 PostgreSQL 时钟选择当前生效价、核对 config hash 并生成报价快照。④同一 client 顺序插入带六字段可信 `_workflow` marker 的 `generation_tasks`，调用八参 `credit_charge_task_verified(...)` 写原报价并按既有规则冻结额度，调用 `workflow_run_create(..., p_replay_only=false)` 写唯一 run，核对回执后 COMMIT。任一失败 ROLLBACK；不另建 workflow 账本、价格重算或 Provider 调用。
- **重放顺序。** 同 owner/key 仍使用现有共享 625 锁域。先对比 `generation_tasks.request_fingerprint` 与规范化工作流 fingerprint；不同则 409。相同则以 `workflow_run_create(..., true)` 核对并返回原 run/task，再用两参 `credit_charge_task_verified(owner,task)` 读取原报价/冻结回执。此路径不读取当前模板、目录或价格，不创建 task/run，不重复冻结或重提 Provider。普通任务占用相同 key、run 丢失、workflow marker/模板/owner/task 不一致均失败关闭，禁止把普通任务收编为 run 或补建 run。
- **成功响应与错误语义。** 新建返回 201，重放返回 200 并带 `Idempotency-Replayed`；响应只含既有公开 task DTO、`workflow: { runId, templateId, templateVersion, outputAssetId }` 与本次/原有 `credit: { tenths, quoteId, reserved }`。初次 `outputAssetId` 可为 null。目录空/模型无效为既有 409 模型码，目录不可用和数据库异常按脱敏 503，额度不足 402，模板未发布/不可用及异键重用按现有固定 409/400 码；未知提交依既有 task/Provider unknown 语义保留同一幂等键，不生成新键、不自动重提。提交回执不表示 Worker 已执行或结果资产已可读。
- **权限与输出关联。** Web runtime 只能通过当前 `runtimePermissions.js` 已登记的四个工作流 SECURITY DEFINER 函数执行，包括模板内部读取、run 创建；不得直接读写 `workflow_templates` / `workflow_runs`。`workflow_run_create` 保持由 `pt_workflow_owner_*` 持有、固定 `search_path=pg_catalog`、PUBLIC EXECUTE 已撤销，并在函数中校验 task owner、原始 key hash、模板版本和六键 marker。Worker 专属 `workflow_run_attach_output()` 仍仅在既有 task succeeded/result 与 ready image 资产事务内关联输出；提交 HTTP 不代替这一步。
- **下一实现切片验收门。** 新 handler 测试覆盖同源/认证/MFA、请求闭合 schema、客户端伪造 owner 与执行字段拒绝、收费/目录 gate、空目录和目录故障分流；服务测试沿用现有 `workflowTemplateV1.test.js`、`chargedSubmission.test.js` 对事务顺序、原价重放、并发同键、模板停用后的重放、收费拒绝与 run 创建失败整笔回滚的断言。另须证明所有错误路径零半条 task/run/quote/reservation、无免费回退、无 Provider 调用；至少在隔离 PostgreSQL 验证实际 Web 函数授权和新正式 HTTP 入口，不得把替身 handler 测试升级成实库证据。运行状态/资产 GET 与浏览器闭环不属于该提交切片。
- **本轮证据边界。** 依据为对 `chargedSubmission.js`、`workflowTemplateV1.js`、`taskHttp.js`、`app/api/tasks/route.js`、`modelCatalogDb.js`、`0052_workflow_functions.sql`、`runtimePermissions.js` 和既有阶段记录的只读核对。未运行测试/构建或 PostgreSQL；没有新迁移、授权、真实 Provider/收费、工作流提交或页面接线。既有工作树差异保留原样。下一候选为单独授权实现该 POST handler 与其定向离线门禁。

### #80 实现补记：固定模板 POST 写链（2026-12-23）

- **实现。** 新增 `lib/server/workflowRunsHttp.js` 与 `app/api/workflows/runs/route.js`。POST 先校验同源、请求方法、幂等键、JSON 和闭合 V1 请求，再读取会话 owner；管理员仍须 MFA。默认服务装配服务端模板 store 和动态可信目录，并调用 `submitWorkflow()`。仅返回 task/run/credit DTO，新建 `201`、幂等重放 `200`。
- **门禁。** 收费开关关闭、特殊宿主、收费 Mock 宿主不满足 development/internal guard，或普通收费环境缺数据库目录开关时均失败关闭。目录错误保留固定错误码；不会回落 `createTasksHandler()` 或普通 `service.submit()`。未知错误按固定 503 返回，日志不写入 prompt、幂等键或 SQL 细节。
- **离线验收。** `workflowRunsHttp.test.js` 8/8、`workflowTemplateV1.test.js` 20/20、`chargedSubmission.test.js` 16/16 通过。覆盖正式路由形状、同源/登录/MFA、请求闭合、收费和目录门禁、无普通提交回退、首建事务模拟、模板精确版本读取、动态模型目录、同键原 run/task/报价回放、换内容冲突、目录准备失败后的并发复核，以及 run 创建失败回滚。该证据由 handler/service 替身和源码断言构成，不是 PostgreSQL 实跑。
- **边界与后续。** 未运行全量测试或构建，未操作既有数据库、迁移、权限或 Provider，也未产生真实收费。正式 Next 进程、既有库、登录浏览器写链仍待独立取证。状态/结果只读 API 后续由 #81 单独实现，具体见下方补记与总体计划 §10.4。

### #81 实现补记：工作流状态与结果只读 API（2026-12-23）

- **实现。** 新增 `lib/server/workflowRunQuery.js`、`lib/server/workflowRunDetailHttp.js` 和 `app/api/workflows/runs/[runId]/route.js`。查询服务先调用 `workflow_runs_read(sessionOwner, runId, ...)`，再分别按 `task_id + owner_id` 查询 `generation_tasks`，成功时再按 `output_asset_id + owner_id` 检查当前 ready、未删除、有 storage key 的图片资产；不联表、不暴露 storage key、payload、route snapshot、Provider 或上游 URL。
- **投影语义。** task 保留 `queued/running/succeeded/failed/cancelled` 原状态；结果独立投影 `pending/not_produced/available/unavailable`。只有 run 输出 ID、任务持久结果的 asset ID/本地路径及当前私有资产行一致，才返回 `/api/assets/<id>/content`。`PROVIDER_SUBMISSION_UNKNOWN` 只作为固定错误码，不虚构新任务状态。未知 run 与跨 owner run 经同一窄读取路径返回同一固定 404；查询错误由 HTTP 层脱敏成固定 503。读取结果是查询时快照，最终资产内容仍依赖现有私有内容路由重新校验 owner。
- **HTTP 门禁。** 动态 Node GET 支持 Next Promise `params`，先执行同源、会话 owner 和管理员 MFA 检查；设置 `private, no-store`、`Vary: Cookie`、`Referrer-Policy: no-referrer` 与 request ID。路由不导出写方法。
- **离线验收。** 命令：`node --test "F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack/tests/workflowRunQuery.test.js" "F:/111/QAQ/me/AI Agent/Hub/PaintTrack/PaintTrack/tests/workflowRunDetailHttp.test.js"`；10 通过、0 失败、0 跳过。覆盖 owner 参数与 SQL、公开 DTO 脱敏、队列/终态/未知提交码、输出不匹配/资产不可用、未知 run、HTTP 同源/登录/MFA/方法、统一 404 和底层故障脱敏。证据只到脚本化 pool、会话替身及源码断言；没有真实 PostgreSQL、正式 Next 或浏览器验收，也没有生成机器验收报告。
- **范围与停点。** 未修改 migration、数据库或权限，未启动 Worker/Provider，未发生真实收费、部署或发布。权限能力来自源码复核，不代表任何既有数据库 ACL 实测；没有独立运行完整 `git diff --check` 或构建。#81 代码、定向测试和文档收尾完成。Studio 的提交—查询—结果 UI 闭环由 #82 承接。

### #82 实现补记：Studio 工作流提交与结果展示（2026-12-23）

- **客户端契约。** `packages/studio/src/taskClient.js` 新增 `submitWorkflowRun()` 与 `getWorkflowRunDetail()`。提交只发送 `templateId/templateVersion`、闭合 `inputs.prompt/aspectRatio/qualityTier` 和 `selection.logicalModelId`，使用 `Idempotency-Key`；详情只接受服务端校验过的 run/task/result DTO，并要求可用结果对应本地 `/api/assets/<assetId>/content` 路径。
- **Studio 状态。** `BuiltinWorkflowStudio` 增加提示词输入、后台目录模型选择、提交中/排队/运行/成功/失败/取消/无结果/结果不可用/查询失败状态。提交和轮询都使用 `AbortController`；一次操作固定幂等键，未知提交状态显示核对提示，不自动创建第二笔任务；同一请求重试沿用原幂等键。
- **结果展示。** 只有详情 `result.status=available` 才渲染服务端返回的私有图片路径；不显示 Provider URL、报价或内部错误详情。任务失败、取消、结果未产生和资产暂不可用均保持固定脱敏文案。
- **离线验收。** 初次执行记录为工作流组件/客户端 14/14、既有 `studioTaskClient.test.js` 77/77；2026-12-24 当前工作树复验三个文件合计 85/85，其中工作流组件/客户端 15/15、既有 Studio 任务客户端 70/70。证据为 VM/React/fetch 替身与客户端 DTO 断言，不等同正式 Next、真实 PostgreSQL、Worker/Provider 或登录浏览器证据。
- **范围与停点。** 未启动正式 Next 或 Worker，未连接数据库，未产生真实收费或 Provider 请求，未做浏览器提交、部署或发布。#82 代码、离线测试和文档接线完成；用户复制保存、编辑、真实 Provider、收费和部署仍未开放。
- **2026-12-24 离线复验。** 当前工作树合跑 `builtinWorkflowStudio`、`workflowStudioClient` 和 `studioTaskClient`：85 通过、0 失败、0 跳过；独立运行确认分项为 15/15 和 70/70，取代上条不一致的 14/77 数字，不提升证据层级。停点及授权见总体计划 §10.4。
- **#86 正式 Next 复核（2026-12-24）。** 首轮编译内存耗尽，未生成 `BUILD_ID`；获准重试后，当前工作树独立生产构建通过（静态生成 11/11），核实 `BUILD_ID`、清单及 Studio 和三个工作流 API 的编译文件。随后按用户授权复用该构建，在全新本地 PostgreSQL 与回环 HTTPS 上启动隔离站；普通登录、工作流页面壳、V1 模板与空图片目录均返回 200，匿名模板 401、不存在的运行详情 404。HTTP 烟测时工作流、任务、Provider 调用、冻结和账本均为零。用户随后提供本机浏览器截图，显示内置「基础图片生成 v1」固定模板、提示词区域、无可用文生图模型提示及灰置的运行按钮；浏览器证据仅限可见状态。既有运行详情和私有结果仍未验证，#82 离线证据保持原样。构建与接续记录见总体计划 §10.4。

### #87 实现补记：内置工作流界面布局与刷新状态（2026-12-24）

- **改动范围。** `BuiltinWorkflowStudio.jsx` 将窄提示词栏与独立底部图片改为响应式三栏（提示词、模型/默认设置、结果容器）；空结果区提供说明，成功时在容器内展示私有结果。默认设置只展示现有服务端 V1 契约的 `1:1`、`1k`、一张图片，不承诺具体像素尺寸。运行按钮旁给出可访问关联的禁用原因，覆盖提示词空、模型目录空/读取中/失败、模板刷新/读取失败和终态不可再次运行。
- **刷新行为。** “刷新目录”不再通过 key 重挂载整棵模板列表。同一模板的提示词、模型选择与 run state/轮询保持；刷新中禁用新的提交，刷新成功后重新确认目录。刷新返回空模板或读失败时保留现有内容和任务状态，但阻止新提交；401/403 仍清空数据，避免跨会话保留内容。模板版本/ID变化时按模板 key 正常重建卡片。
- **定向验收。** `builtinWorkflowStudio.test.js` 12/12、`workflowStudioClient.test.js` 5/5、`studioTaskClient.test.js` 70/70；合计 87/87，0 失败、0 跳过。新增测试覆盖响应式布局结构、默认参数和禁用原因、目录刷新保留草稿/选项、刷新失败失败关闭，以及进行中 run 在刷新期间持续轮询并最终展示私有图片。离线证据不等同 #86 已构建版本：#86 生产产物早于 #87，尚无本次改版构建或浏览器视觉复核。项目 ESLint 命令对该 workspace JSX 未提供匹配配置，因此没有声称 lint 通过。
- **边界。** 未改提交 DTO、服务端写链、收费/计价、权限或数据库接口；没有连接数据库、提交任务、启动 Worker/Provider、真实收费、部署或发布。#86 详情正例与私有结果读取仍未验证。

### #87 改版 UI 的正式 Next 构建补记（2026-12-24）

- **构建命令与产物。** 用户明确授权后，在新隔离目录执行 `NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PAINTTRACK_DIST_DIR=.next_verify_3de47c185b72 npm run build`。日志保存为 `.workbuddy/.next_verify_3de47c185b72.log`，不覆盖 #86 的 `.next_verify_a9acfee481ad`。
- **结果。** Next 15.5.28 `Compiled successfully`，静态生成 `11/11`，命令退出 0；非空 `BUILD_ID` 为 `YG5vSMZ7-P7LSCBvRrlkY`。Studio 的 `/studio/[[...slug]]`、`/en/studio/[[...slug]]`、`/zh/studio/[[...slug]]`，以及 `/api/workflows/templates`、`/api/workflows/runs`、`/api/workflows/runs/[runId]` 均出现在路由清单，且对应 server/static 编译文件存在。
- **警告与证据边界。** 构建仅保留既有 `components/AccountCenter.js` 两条 React Hooks warning，没有构建 error。该结果证明 #87 代码已进入正式 Next 产物，不证明登录后的浏览器视觉、真实数据库 ACL、已有 run 详情/私有结果、Worker/Provider 或收费链路。未启动服务、未连接数据库、未提交工作流，也未部署/发布。

### 2026-12-25 补记：真实目录提交回归与明确门禁反馈

- **用户决定与范围。** 用户不再运行 Mock 任务，要求继续项目并保证后续真实模型接入时提交契约正确。本轮不调用真实 Provider、不启 Worker、不产生真实收费、不碰既有业务库或部署资源。
- **真实目录提交回归。** `workflowRunsHttp.test.js` 增加仅替换 PostgreSQL 边界的正式目录夹具：目录投影必须提供启用模型、主绑定、`adapterType`、`adapterVersion`、映射版本、正 `credentialVersion` 和上游模型名；默认 HTTP handler 通过真实 `createDbModelCatalog`、`createModelRouteResolver`、`createChargedSubmissionService` 接线，验证路由快照写入、任务/报价/run 顺序和同幂等键重放。缺 `credentialVersion` 时返回 `MODEL_ROUTE_INVALID`，不写任务/账务/run。
- **Studio 明确拒绝语义。** `BuiltinWorkflowStudio.jsx` 对提交前门禁的固定 503 做单独状态：首次明确拒绝提示「未创建任务」并保留草稿，不提供无效重试；已存在未知请求时若重试再次被门禁拒绝，则保留「先前请求仍未核实」，继续使用原幂等键，不把未知状态误报成已创建或未创建。
- **定向合跑。** `workflowRunsHttp.test.js`、`builtinWorkflowStudio.test.js`、`chargedSubmission.test.js`、`modelCatalogDb.test.js`、`catalogHttp.test.js`、`localMockCatalog.test.js` 合计 **78/78**，0 失败、0 跳过。此为离线边界/SQL 替身与 React/fetch 替身证据，不能替代真实 Provider、Worker、真实价格/额度、登录浏览器成功提交或生产验收。
- **正式产物复建。** 在 PaintTrack 子仓库内以独立目录 `.next_verify_b4e6f8a1c2d9` 重跑 Next 15.5.28 生产构建，退出 0、静态生成 11/11、`BUILD_ID=RquHeK7KfJauHoqhgeewc`；Studio 三页和三个工作流 API 路由在清单中，关键编译文件存在。构建仅保留 `AccountCenter.js` 两条既有 Hooks warning。

## 10. #47 设计轮核查与交付证据（历史）

- 只读检查：`schema.js` 的 assets、generation_tasks、task_input_assets 与全文件导出；`runtimePermissions.js`；`migrate.js`；`testIsolation.js`；隔离验收器与清理器；`DB_SETUP.md` 末尾的迁移恢复说明；#46 工作流契约。
- #47 设计轮交付：本设计稿及总体计划、Onboarding、HANDOFF、当日日志的状态同步。
- #47 设计轮没有新增/应用迁移，没有执行数据库或 PostgreSQL 验收，没有运行测试/构建，没有调用 Provider 或收费。
- #47 设计交付结论（当时评审前状态）：**设计完成，待用户评审；实现与隔离 PG 验收尚未授权。**用户于 2026-12-19 确认“评审通过，开始新执行卡”；#50 后续证据与当前状态分别见本稿 §9.1、§9.2 和总体计划 §10.4。
