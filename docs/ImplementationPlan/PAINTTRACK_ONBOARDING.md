# PaintTrack 项目接续指南（新电脑 / 新 AI 会话入口）

> **当前近况（2026-12-25）：**#50 工作流持久化已在新隔离库默认验收通过（313 条、工作流 8/8）；#74 已接通已发布 V1 模板只读 GET 与 Studio 动态图片模型选择；#80 已接通固定模板 `POST /api/workflows/runs`；#81 已接通 owner 隔离状态/结果 GET；#82 已把 Studio 提示词、目录模型、幂等提交、状态轮询和私有图片结果展示接通。#87 收口工作流界面布局、默认设置摘要和不可运行原因；新版生产构建 `.next_verify_b4e6f8a1c2d9` 已通过（Next 15.5.28、静态生成 11/11、`BUILD_ID=RquHeK7KfJauHoqhgeewc`），保留两条既有 React Hooks warning。用户在独立 Mock 目录站确认模型可选并手动点击提交，服务端按预期返回 503 `WORKFLOW_CHARGED_SUBMISSION_DISABLED`，隔离库仍为零任务；随后真实数据库目录提交回归与明确拒绝提示合跑 78/78。当前已新增普通工作流可信 Worker 接线：只批准单模型、单张 `image.generate`/`1k`，复用快照校验、显式秘密解析和私有对象归档，新增回归 3/3；正式工作流 HTTP 10/10、可信 Worker 快照 1/1。仍无真实 Provider、部署 Worker、登录后成功提交或真实收费证据。
>
> **Readiness 离线实现（#104，2026-12-25）：**`0053` 迁移配套（SQL/schema/owner/journal/snapshot）已完成；离线契约 `workflowWorkerReadiness` 5/5、`databaseLifecycle` 15/15、`creditFoundation` 47/47。
>
> **Readiness 隔离 PostgreSQL 专项（#103，2026-12-25）：**`0053` 已在全新随机回环库执行，报告 `.workbuddy/database-acceptance-my2qwyix_f4938c.json` 顶层及三项 readiness 检查均 `passed`。覆盖迁移、owner/ACL、SQL 生命周期与代表性门禁正负例；到期由夹具人工设置，验收 Worker 子进程为 `skipped`。
>
> **Readiness 最小授权（#102 首个切片，2026-12-26）：**已实现显式管理员授权入口，离线定向回归 72/72；没有挂入启动器或应用到数据库。该切片的历史停点已由下条接续。
>
> **Readiness 可信 Worker 生命周期（#102 后续切片，2026-12-26）：**代码已接入显式可信宿主，生命周期 13/13、当时定向离线回归 188/188。未接默认启动器或生产对象存储探针，未在数据库执行新接线。事务门禁由下条接续。
>
> **Readiness 提交/领取事务门禁（#102，2026-12-26）：**首次提交在模型锁内、计价前调用 `admit`，同键重放不依赖当前 readiness 或价格；可信 Worker 带显式 readiness ID/路由 hash，锁定候选后由 `claim_gate` 决定是否写租约。只豁免显式开启且身份匹配的本地合成 Mock 工作流。三组门禁/宿主测试 61/61，十五组离线回归 272/272；旧持久化 fixture 已适配但未运行。该离线停点由下条接续。
>
> **Readiness 实际授权与事务专项（#103，2026-12-26）：**全新回环 PostgreSQL 16.15 报告 `.workbuddy/database-acceptance-my3zraz0_6e2677.json` 顶层及八项专项 `passed`，覆盖实际最小授权、未就绪零写入、就绪首次原子提交、停止后重放零增量、并发单租约与两种事务回滚。四组相邻离线回归 79/79。未启动 Worker 子进程，未碰既有库；数据库专项不证明产品 HTTP 或宿主端到端通过。
>
> **Readiness 本地对象存储探针（2026-12-26）：**已在真实临时目录验证私有对象写入、按键与字节读回、删除和删除后复读；可信宿主测试显式注入同一归档存储，探针失败以 `WORKFLOW_OBJECT_STORE_PROBE_FAILED` 关闭，不进入替身 bootstrap。三组定向 27/27，七组扩展 139/139（0 失败、0 跳过）。普通工作流启动入口、目标运行身份的存储权限、产品 HTTP 首次受理及完整 §8.2 仍待；未调用 Provider、开启收费或部署。接续及授权只看 [总体计划 §10.4](PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)，证据边界见 [readiness 交接](../records/HANDOFF_2026-12-25_WORKFLOW_READINESS_OFFLINE.md)，较早阶段见 [2026-12-19 交接](../records/HANDOFF_2026-12-19.md)。
>
> **普通工作流 Worker 显式启动入口（2026-12-26，离线切片）：**目录 Worker 源码授权已静态核对；精确预期快照和专用领取/回收已接到可信宿主，定向 55/55、九组串行 161/161。父启动器随机全新库窄授权与关连接门禁五组离线 103/103，仍不启动子进程。独立子入口的配置传递和环境白名单六组离线 81/81；随后用合成临时文件验证单逻辑模型、部署版本、精确批准绑定与预期路由，十组离线 121/121。子入口仍不接目录池、不启动宿主或发布 IPC 就绪；目标角色 ACL、真实子进程和产品 HTTP 未验。设计见 [readiness §6.1–6.4](../records/PHASE10_STEP4_WORKER_READINESS_DESIGN.md#workflow-local-launch-design)，状态和授权只看 [总体计划 §10.4](PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。
>
> **阶段 9 摘要：**Web 门禁只读盘点已完成，阶段整体仍部分完成。用户跳过 Video Studio 取消入口；#44 账号历史失败/重试浏览器验收暂缓，不能记为通过或失败。#18 标准 `image.generate`、#30 受控合成 `image.edit` 和 Video Studio 刷新后历史恢复均为用户手动浏览器目击，没有截图/日志/任务 ID，不能推导数据库行、资产哈希或跨宿主持久性。Image Studio 取消入口已有离线回归；普通 Mock 图生图实机验收 #28 仍延期。真实 Provider、收费、生产、云服务、部署与发布仍不在当前执行范围。

> **历史快照（2026-12-15，Sunburst 单次真实 Provider 1K 试跑及上游日志费用匹配已完成）。** `gpt-image-2.5-sunburst` 任务 `0e30f6fa-d5fa-434a-bc2f-b8f4c9cb1bf1` 已成功，派发 `submit/query/download=1/7/1`，归档资产 `3c5430e8-42f4-4ce1-aa88-21cb69c8ee90` 经正式内容路由返回 1,276,654-byte PNG。用户提供的上游日志显示单张总费用 `¥0.005`；日志结果 PNG 与归档资产 SHA-256 相同，强关联本次任务。日志截图未显示 Provider 作业号或独立账户流水号，不证明账户层扣款。资产副本位于 `.workbuddy/painttrack-sunburst-trial-0e30f6fa-d5fa-434a-bc2f-b8f4c9cb1bf1.png`。完整历史记录见 HANDOFF §0.6；不得把单次试跑扩大为生产或其他任务授权。

> **历史快照（2026-12-14，#230 私有图片内容隔离验收通过；已由 #233 接续）。** 报告 `.workbuddy/database-acceptance-mxmrrvrn_863c9e.json` 顶层 `passed`：正式 Next 内容路由对资产所有者返回 `200`，另一普通用户返回 `404 NOT_FOUND`；内容为 `image/png`、68 bytes。验收收尾后任务、报价、冻结预留、账本、Provider 调用、额度账户和资产计数均为零。45 个未选 fixture 与 `admin-mfa-postgres` 按筛选/开关跳过。唯一当前卡与证据范围见总体计划 §10.4。下一候选为 Web 图片取消释放；若需新收费 Mock 提交，须另获单笔授权，#219 的单笔授权已用完。

> **历史快照（2026-12-14，#219 成功图片闭环通过；已由 #230 接续）。** 单项隔离报告 `.workbuddy/database-acceptance-mxmqlx6s_547a15.json` 顶层 `passed`：一次 Mock 图片 POST `201`、Mock 调用 1 次、任务 `succeeded`；同一 Studio 页面未刷新并加载了 68-byte 私有 PNG，资产 `ready`、内容 GET `200`。账本为一笔 `reserve=2` 与一笔 `settle=2` tenths（0.2 credit），可用余额 `20→18` tenths，冻结归零，结算复扫为零。此前零提交预检的 `503` 夹具权限缺陷已修复并通过，报告 `.workbuddy/database-acceptance-mxmqbqnw_99c145.json`。用户本次单笔授权已使用。历史候选为取消释放与跨用户私有图片 `404`，其中跨用户 `404` 已由 #230 验收；当前后续建议只看总体计划 §10.4。
>
> **历史快照（2026-12-11）。** Next 生产模式匿名烟测 12/12 通过。隔离 PostgreSQL 合成普通会话的核心页面只读烟测也通过：图片和视频 Studio、资产空态、账户身份及后台拒绝均有浏览器证据，五个读接口 `200`、后台概览 `403`、任务和账务零增量。接续看总体计划 §10.4。
>
> **历史快照（2026-12-11）。** Next 生产模式构建已通过，静态生成 11/11，产物 `.next_verify_6a2c0e824ad2`。仍需本机生产模式运行烟测，接续见总体计划 §10.4。
>
> **历史快照（2026-12-11）。** 当前工作树全量测试 1613 项：1611 通过、0 失败、2 跳过（PostgreSQL 集成配置与 Windows 进程树用例）。接续单独验证 Next 生产模式构建，见总体计划 §10.4。
>
> **历史快照（2026-12-11，#205）。** Recast 矮屏滚动、素材库切换及 280–1200px 跨断点浏览器复验通过。接续先跑当前工作树全量测试，再单独验证生产模式构建，见总体计划 §10.4。
>
> **历史快照（2026-12-11，#210；其 Recast 缺口已由后续 #205 关闭，剩余项已在 2026-12-19 #43 重分类）。** 当时盘点列出 Recast 矮屏操作与跨断点证据、当前工作树全量测试/生产模式构建及键盘/焦点、失败状态、私有资产、Electron 门禁。#205 后续浏览器记录已验证 Recast 矮屏滚动与 280–1200px 跨断点；其余分类见总体计划 §10.4 当前 #43 矩阵。此条保留历史，不作为当前待办。
>
> **历史快照（2026-12-11，#209）。** B3 并发验收通过。隔离 PostgreSQL 观察到发布与提交分别先持模型锁，提交价与获锁顺序一致。同键重放保留原价和报价，账务零增量。接续见总体计划 §10.4。
>
> **历史快照（2026-12-11，#208）。** B3 单次提交已在正式 Next Studio、合成会话和隔离 PostgreSQL 验收。浏览器显示旧估价 0.2 credit 时单击「生成」，新任务按立即生效的 0.7 credit 保存报价并冻结额度。上一笔任务计价、模型价签及下一笔估价均更新为 0.7 credit。收尾取消任务并释放冻结。并发验收的接续见总体计划 §10.4。
>
> **历史快照（2026-12-11，#207）。** B2 采用一次提交按服务端生效价保存，Studio 自动刷新目录价签与估价，并回显已受理任务计价。定向回归、构建和隔离 PostgreSQL 已通过。
>
> **历史快照（2026-12-10，#200，已由 #201 接续）。** 图片 Studio 价签及只读估价已接线，组件定向测试与构建通过。真实浏览器验收和 B2 变价保护的进度见总体计划 §10.4。
>
> **历史快照（2026-12-10，#199，已由 #200 接续）。** 本机收费 Mock 图片估价与目录价格已通过隔离 Next 和 PostgreSQL 验收。Studio 与业务库接线待后续，见总体计划 §10.4。
>
> **历史快照（2026-12-10，#198，已由 #199 接续）：**本机收费 Mock 图片目录价签和只读估价 HTTP 已接线，八组离线测试 146/146。实际 Next 与 Studio 尚待验证，接续见总体计划 §10.4。
>
> **历史快照（2026-12-10，#197；已由 #198 接续）：**0050 新隔离 PostgreSQL 专项通过；公开读接口、Studio 与业务库部署尚未实施。接续与授权见总体计划 §10.4。
>
> **历史快照（2026-12-10，#195；已由 #197 接续）：**图片窄价格投影 0050 与读取适配器离线 162/162，未连接数据库或接 HTTP/Studio；接续与授权见总体计划 §10.4。
>
> **历史快照（2026-12-10，#194；已由 #195 接续）：**B1 可信价格读取完成源码审查和契约，不代表真实库授权或投影已落地；接续与授权只看总体计划 §10.4 当前执行卡。
>
> **历史快照（2026-12-10，#189；已由 #194 接续）：**B1 图片只读定价核心离线 129/129；目录/数据库读接线、估价 HTTP、Studio 与变价确认均未落地。交接与授权只看总体计划 §10.4 唯一当前执行卡 #189。
>
> **历史快照（2026-12-10，#186；已由 #189 接续）：**S3 Mock 单图已立即发布到 0.2 credit/张，提交后读库已生效；历史两单仍各 0.1，余额及账本不变。随后 #187 给 `123@text.com` 仅发一次 0.2 credit（可用/冻结 2/0 tenths，旧号仍 1/0），A3 已验证唯一新单按 0.2 credit 结算，旧两单仍各 0.1；新账号当前可用/冻结 0/0。唯一当前卡见总体计划 §10.4。
>
> **历史快照（2026-12-10，#179）：**S3 图片模型重新启用（启停 v4、目录 v2）后，`123@text.com` 的唯一一条新键 Mock 单图成功，PNG 已归档，原 v2 价格实扣 0.1 credit；新账号可用/冻结 0/0，旧账号仍 1/0 tenths。未重放、未改价、无真实 Provider。证据及范围见总体计划 §10.4 #179。
>
> **接续设计 #181：**图片模型旁显示费用标准、生成前显示服务端总额、变价须重新确认。契约见收费快照设计 §9；未实施。
>
> **S3 立即调价 A1（#185）已通过；当时 A2 尚未执行。** 预检时价格为 0.1 credit/张、目录 v2/启停 v4，无待生效预约或未结算预留；历史两单均实扣 0.1。只读证据及后续以总体计划 §10.4 为准。
>
> **历史快照（2026-12-10，#173）：**停用时目录为空，单次新键 POST 返回 409 `MODEL_UNAVAILABLE`，任务及账务零增量。
>
> **历史快照（2026-12-10，#174）：**S3 实例中断后已按原配置恢复，复用原真实普通用户会话的目录 HTTP 200、图片 v2；未核实际缓存头或执行停用。唯一当前执行卡见总体计划 §10.4 #174。
>
> **历史快照（2026-12-10，#172）：**S3 服务入口在线；专用库图片模型 v2 启用，具备一条合格的持久 Mock 主绑定、恢复预检通过。真实库/运行角色配合合成会话的目录处理器验证通过，当时尚未验证实际登录后的 HTTP 目录；未实际启停。当前执行卡见总体计划 §10.4 #174。
>
> **历史快照（2026-12-10，#171；已由 #172 接续）：**S3 专用库已应用 0049；Mock 单次收费 `201`、0.1 credit 结算、PNG 归档、同键重放 `200` 零新增扣费均已验证；最终可用/冻结 0/0。立即发布 CLI 已过隔离 PostgreSQL，未在 S3 实际改价。收费 Mock 目录与新单均使用 DB 启停，目录回归 108/108（离线），未连接 S3 或实际启停。**当时以 §10.4 #171 为准；当前授权与下一步看 #172，不自行停用、补额度或改价。**

> **以下旧时点记录均为历史，旧文中的「最新」「当前」及“尚未收费/预约待生效”不再描述现状。**

> **最新 #160（2026-12-09）：**用户继续授权后，立即发布首个纯报价基础切片完成：publicationMode 可选、历史缺省 scheduled 且快照不变；immediate 微秒 published=effective，预约仍整秒。4 文件离线回归 101/101，日志 `.workbuddy/immediate-mode-foundation-20261209.log`。数据库/CLI 发布协议、行模式映射、原子预约取消/审计/幂等均未实现；不能宣称立即发布可用。未连库/迁移/实际改价。唯一当前卡 #160，下一切片数据库发布协议，原 #159 为历史设计。

> **最新入口（2026-12-09，#159）：**立即调价设计完成，唯一当前卡已由 #125 转为 #159。设计见 `docs/records/PHASE9_CHARGED_SUBMISSION_SNAPSHOT_DESIGN.md` §8：立即模式数据库微秒取时、预约模式保留整秒；有预约默认拒绝，明确准确取消清单后同事务取消+发布+审计；同版本重放返回原结果。现有模型禁用只能停新单，不保证停止已受理任务，成本闸门另立小步。当前仅设计，代码/迁移/真实 PG 及实际调价未执行；下一候选为受控 CLI/数据库实现，须另行许可，不再把一条预约价格等待当成全项目阻断。旧 S3 现场/价格保持原样。

> **最新恢复（2026-12-09 17:37，北京时间，#158）：**用户当次授权后，既有专用库通过原启动器 `--mock --worker` 恢复（无 `--fresh`、无资产清理）。日志 `.workbuddy/s2-restore-20261209-1733.log` 确认 Mock/Worker/结算与 Next 就绪；后台任务 `3jaBff` 持续运行。注册入口 200、内部端口 403、未登录任务 GET 401。恢复前后全库任务/Provider 调用/未结清 reservation/冻结账户均 0；测试余额可用 1 tenths、冻结 0，图片启用且两版本 v2。未提交收费 POST/重放/真实 Provider。启动器重新生成角色密码，旧仓库外 runtime 连接不可默认复用。新价格仍待 20:49:13 后只读复核；收费操作各需独立许可。下方服务中断为历史。

**最新中断记录（2026-12-09 16:29，北京时间）：**无凭据路由门禁探针连接 `ECONNREFUSED`；3000/3001 均无监听，探针没有到达应用。历史 resume 日志末尾只见结算心跳，退出原因未知；管理员只读库状态确认活动任务、Provider 调用、未结清预留、冻结均为 0。未重启，需另行当次许可。待价格生效复核 v2 前，先处理服务状态；收费 POST 仍未执行。

> **最新只读复核（2026-12-09 16:18，北京时间）：**#125 已用专用库实际 Web runtime 账号在只读事务中跑通产品目录查询及解析器，图片启用、快照 v2/mock；测试余额可用 1 tenths / 冻结 0，任务、Provider 调用、未结清 reservation、冻结账户均为 0。注册页 200、内部端口 403，Next 任务路由已编译，未登录 GET 401；未执行收费 POST。数据库时钟报价仍选旧 v1，新 v2 预定 20:49:13 生效。生效后先只读复核收费前状态，收费提交与同键重放分别需当次许可。下方“真实 runtime 查询未验”已被取代。

> **最新接续（2026-12-09，#125 Mock 版本修复）：**收费 Mock 已接 `createChargedLocalMockCatalog` 每请求读取目标库固定模型的真实目录版本、启停与操作范围；合成绑定仅 mock，免费合成目录与 Worker 既有不可变快照执行保留。离线相关回归 **170/170**，语法与差异格式通过；日志 `.workbuddy/mock-catalog-version-regression-20261209.log`。原 v1/DB v2 阻断已在代码层修复，尚无新增查询的真实 runtime/PG、Next 热加载或收费 HTTP 证据。本轮未连库、未重启、未迁移/扩权、未改价/余额。S3 测试用户已验证，前次余额 1 tenths/冻结 0；新价原定北京时间 20:49:13 生效。下一候选先做 runtime 查询与服务只读复核，生效后复核收费前门禁；收费提交/同键重放仍需独立当次许可。唯一当前执行卡及授权见总体计划 §10.4；下方各时点状态为历史。

> 最后更新：2026-12-07（#125 **S0/S1 已执行；S2 两次尝试均在角色白名单失败，第二处精确校验已修复，第三次尚未获许可**：第一次因 `pt_local_runtime_charged_accept01` 不匹配通用角色正则而停；第二次越过该校验后，在 `grantAdminModelsProjectionPermission` 因独立的窄投影角色正则失败。已为目标 runtime/worker/cleanup、投影 runtime 与模型启停 migration 角色补精确例外，不放宽成任意 slug。最新定向回归 68/68、两个改动文件 `node --check` 通过、`git diff --check` 通过；第二次修复后的 S1 准入用例 2/2 通过，专用目标库纯函数正反矩阵通过（未连库/启动）。专用库已创建并迁移，public 29 表，账务/任务此前只读核对为 0 行，四角色保留；两次都未启动 Next/Worker、无 HTTP 任务/账务写入。第三次 S2 在本轮获许可后尝试，迁移完成后收费授权阶段报 `42P01 public.generation_tasks 不存在`，未到 Next/Worker。根因为收费授权分支误用维护库 `adminUrl`（数据库 `postgres`）；已改为连接声明的目标库，并在启动器测试中增加错库防回归断言。`localRegistrationLauncher.test.js` 25/25、两个文件 `node --check` 通过。第四次在用户新许可下重试 S2 成功：收费授权标志、Mock 路由、Worker、结算宿主就绪，Next.js ready，`3000/register` 返回 200，`3001/register` 返回内部端口门禁 403；日志 `.workbuddy/s2-fourth-attempt-20261207.log`。服务保持运行；S3 资源准备已部分完成：专用库价格已发布、独立账务身份已建并验证；模型仍禁用，账号和额度未准备，收费提交仍需单独许可。专用库和角色保留。S0 首次盘点时目标库不存在，不把缺表说成账务核对为 0。S1 声明式准入放行，五条负例按预期拒绝。另：`route.js` mock 分支（`:39`）排在双开关分支（`:53`）之前，`PAINTTRACK_LOCAL_MOCK_ROUTING=1` 时 `PAINTTRACK_CHARGED_DB_CATALOG` 不生效；该档 S3 只能证明「收费 + 合成目录」，真实目录收费分支仍只有接线等价证据。前一卡 #124 **数据库目录收费提交：S1–S5 全部落地（启动器仍未实际执行过）**：S1 让收费处理器接受 `catalog`/`catalogFactory` 二选一、数据库目录每请求取池；S2 把入口改为双开关（`PAINTTRACK_CHARGED_SUBMISSION=1` 且 `PAINTTRACK_CHARGED_DB_CATALOG=1`），只开前者返回 503 `CHARGED_DB_CATALOG_DISABLED`，旧码 `CHARGED_SUBMISSION_UNAVAILABLE` 入口不再发出，且仍不回落免费提交（判定在 `lib/server/tasks/chargedRouteGate.js`）；S3 加重放短路——池级只读预查询命中就不解析路由，**目录不可用时也能取回既有任务**，新任务仍 503 `CATALOG_UNAVAILABLE`，预查询失败失败关闭；S4 完成**接线等价**验收（同一环境变量 + 同一判定 + 同一处理器构造，真实 HTTP + 真实数据库目录 + 真实收费事务，覆盖 G1–G8 共 9 项）。证据：离线 76/76；真实隔离 PG `.workbuddy/database-acceptance-mxcug11y_baa889.json`（68 passed / 0 failed / 2 skipped）与 `.workbuddy/database-acceptance-mxcuoczv_6cd283.json`（78 passed / 0 failed / 2 skipped）。**S4 不是字面走 `route.js` 的端到端验收**（路由是 ESM，验收脚本 require 不进来）；**S5 启动器组合改造已落地（用户批准后实施）**：「收费必须 `--fresh`」收窄为「`--fresh` 或显式声明 `PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE` 且与目标库名逐字一致」，并在迁移后、授权与服务启动前只读核对历史未结清冻结（有则 `CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER` 拒绝启动，不自动补账），授权幂等、启动日志打印 `CHARGED_SUBMISSION_ENABLED`。证据：离线 `localRegistrationLauncher` 24/24；真实隔离 PG `.workbuddy/database-acceptance-mxcuwg12_805119.json`（82 passed / 0 failed / 2 skipped，含 3 条 S5 断言）。**但启动器从未实际执行过**——没起 Next/Worker，没在开发库上跑过收费启动；首次受控真跑见当前执行卡 #125。收费入口整体仍默认关闭。真实 Provider、开发库迁移、生产库及真实扣款未验证。）
>
> **S3 当前边界补充（2026-12-07）：**用户已确认验收价 `0.1 credit/张`（`unitPriceTenths: "1"`）及测试账号额度 `credit_tenths=1`，资源准备获准并已部分执行。目标库 `pt_local_auth_charged_accept01` 已发布 `local-mock-image` 价格版本 `s3-charged-accept-v1`（单图上限、每张 1 个 `credit_tenths`）；独立账务登录身份 `pt_local_ledger_admin_charged_accept01` 已建立并验证只可连接目标库、事务内 `SET LOCAL ROLE` 到专用账本 owner，仓库外运行配置已创建。模型仍禁用（`enabled=false`、`catalog_version=1`），用户/邮箱验证/额度尚未完成；没有数据库 Provider binding，合成 Mock 目录使用进程内 synthetic binding，不应先验要求持久 binding。启用模型必须经管理员 MFA 与审计写链；当前无可用管理员会话。测试账号密码文件写入遇到敏感操作审批超时，本轮不得重试或绕过，因此未创建账号。不得把维护库 URL 改写为目标库凭据。正价 HTTP 收费与同键重放仍需独立当次许可；未知提交保留 `unknown`，只按原幂等键查询，不重提。
>
> #121 历史快照：`route.js` 仅新增第 4 分支：`createRoutedTaskHandler({ catalogFactory: ({ pool }) => createDbModelCatalog({ pool }) })`，目录查不动统一 `CATALOG_UNAVAILABLE`(503)、**不回落** `createTasksHandler()`；Worker 新增 `lib/server/worker/snapshotProviderSelector.js`，判据从「看环境变量」改成**只看快照**（哈希自校验 + 版本/模型/操作位自洽 + `adapterType='mock'` 才放行，未知类型失败关闭）。实测：浏览器任务 `1835740b-…` 与纯 HTTP 任务 `ed6b180c-…` 均 `route_snapshot`/`logical_model_pk` 非空且 `succeeded`；目录禁用模型 → 409 `MODEL_UNAVAILABLE`；历史 NULL 快照任务 `c76cb5af-…` 仍被 `MOCK_SCOPE` 领取跑完。**S5 途中抓到两个「单测全绿、真库必挂」的缺陷**：①投影列 `lm.enabled`/`pm.media_type`/`b.id`/`pi.id` 未起别名，pg 按列名合并导致 `lm.enabled` 被 `pi.enabled` 顶掉 → 条目被判 `enabled=false` → 提交 409；②`provider_instances.credential_version` 默认 0，解析器要求正整数 → 快照组装 503。已修并补结构性断言（按 pg 合并规则算列键、断言不重名）。全量 **1564 tests / 1562 pass / 0 fail / 2 skipped**。**仍未做**：`accept-database-local.js` 内的授权自动断言（目前是人工探针）、收费路径回归、真实 Provider 适配器、生产库。此前 #120 **把「提交读目录」立项成设计并落地前三片**。设计稿 `docs/records/PHASE9_DB_CATALOG_ROUTING_DESIGN.md` 查清了真正阻断不是「缺一个函数」而是**权限层**：Web runtime 对 `provider_instances`/`provider_models`/`model_provider_bindings` **一列都没有**、`generation_tasks` 的 `INSERT` **不含**快照四列，而 Worker 早就具备这三张表的列级读权。已交付：**S0** `list()` 视 `null` 为不过滤（修掉 `/api/catalog/models` 无参恒 503）；**S1** 新增 `lib/server/tasks/modelCatalogDb.js`（单条参数化 SQL 四表 LEFT JOIN，`bindings` 按 priority 排序，`adapterVersion` 从 `capabilities` 派生、缺失即失败关闭，DTO 直接喂真解析器验证形状同源）；**S2** `grantWebRuntimePermissions` 补三张 provider 表**列级** READ + 快照四列 INSERT，快照列集抽 `ROUTE_SNAPSHOT_COLUMNS` 单一常量并同批收敛收费路径与本地启动器，播种行补 `capabilities.adapterVersion:"1"`，同批把 `accept-database-local.js` 里 Web 角色两条**刻意负例**（`upstream_name_select`、`binding_provider_model_select`）精确翻成 true、其余负例（`base_url`/`credential_ref`/`parameter_mapping`、三表表级 SELECT）保留。定向 **22 例全过**。**S3（`route.js` 第 4 分支）与 S4（Worker 按 `route_snapshot.adapterType` 选适配器）尚未开工且必须同轮**，否则重演「能提交、跑不了」；隔离验收本轮未跑，与 S3 同批跑一次。**「提交读目录」在系统里目前仍不成立**，别把设计稿+S1 当成能力已交付。此前 #119 **在开发库播种了真实目录链路**——`provider_instances`(`adapter_type='mock'`, slug `local-mock-dev`) → `provider_models`(`verified`/`enabled`) → `model_provider_bindings`(唯一主绑定) → `logical_models`(`local-mock-image` 启用)，`model_catalog_public` **首次从 0 行变 1 行**；不带 `PAINTTRACK_LOCAL_MOCK_ROUTING` 重启，日志 `LOCAL_MODEL_SOURCE=database`，Studio 真由 DB 目录渲染（`Synthetic Image fixture (Mock)` / `Local Mock-Image`）并再次跑通文生图（新任务 `514db2f4-…` `201 → succeeded` **559 ms**、资产 `db5da295-…` 68 B `expires_at=+7d`，截图 `doc/studio-t2i-dbcatalog-2026-12-07.png`）；**但最重要的结论是负面的：这两条新任务 `route_snapshot IS NULL`、`logical_model_pk IS NULL`，走的是 `createTasksHandler()` 旧路径、靠 `MOCK_SCOPE` 放行 ⇒ 目录播种只让 UI 看起来对，从数据库读绑定的路由解析器全仓根本不存在（`getLogicalModel` 只有 mock 与两个受控 profile 三个实现）**；参考图槽位这次由**真实 DB 声明**驱动（`supported_operations` 加 `image.edit` → `input[type=file]` 0 → 1），同刻提交仍 `400 UNSUPPORTED_TASK_TYPE`，该声明已撤销；无参 `/api/catalog/models` 在非空目录下仍 `503`，坐实 `parseMediaFilter` 的 `null`/`undefined` 语义缺陷。本卡产品代码 **0 改动**，只新增仓库外夹具 `db-backup/seed-catalog-mock.js`（`--apply`/`--revert`）等 6 个脚本。此前 #118 **显式开 `PAINTTRACK_LOCAL_MOCK_ROUTING=1` + `PAINTTRACK_LOCAL_WORKER=1` 重启后复测 Studio**：**目录为空已消除**（`/api/catalog/models` 三种查询各返回 1 个模型，UI 可选 `Local Mock Image (Mock)` + `1:1` + `1K`），**文生图端到端真跑通**——任务 `e87ea107-…` `queued → succeeded`，Worker 日志 `archive_start → archive_done(68 B) → commit_done` 全程 78 ms，资产 `expires_at=now+7d`，UI 提示「生成完成」（截图 `doc/studio-t2i-mock-2026-12-07.png`）；**但参考图槽位仍为 0**，因为 mock 目录只声明 `image.generate`；用 CDP 拦截目录响应注入含 `image.edit` 的 `operations` 后，`input[type=file]` **立刻 0 → 1**、上传 70 B PNG 成功（资产 `expires_at=null`，符合「参考图终态才释放」），**提交被服务端 `UNSUPPORTED_TASK_TYPE` 拒绝**（截图 `doc/studio-imageedit-slot-2026-12-07.png`）→ 据此确认 `image.edit` 是**四层门**：目录声明 → 提交白名单 → 目录与路由能力位同源 → 受控档只能跑 `pt_local_auth_ci_*` 隔离库且禁止与 mock/Worker/清理并存，**现有开发实例无法用受控档验 `image.edit`**。本卡产品代码 **0 改动**。此前 #117 **取证普通用户打开 Studio 到底看到什么，结论与假设相反**：不是「图生图白名单没开」这么局部，而是**整个图片目录对普通用户是空的**——runtime 角色查 `model_catalog_public` 返回 **0 行**，根因是开发库 `logical_models` 只有 2 行且 `local-mock-image`/`local-mock-video` **均 `enabled=false`、绑定 0**，视图的「`enabled` + verified 主绑定」条件全不满足；**库里没有任何模型声明 `image.edit`**。页面显示「图片模型目录为空，暂无文生图模型。`NO_IMAGE_TASK_MODEL`」，`input[type="file"]` 数量为 **0**，「参考图/上传/拖拽/图生图」关键词全未命中（截图 `doc/studio-catalog-empty-2026-12-07.png`）。**同时纠正一条过时判断**：「最大产品缺口是没有参考图上传入口」**已作废**——`POST /api/assets`、运行时列级 `INSERT`、前端 `uploadAsset`、`createImageTask({imageAssetId})` 全都在，隔离验收 `database-acceptance-mx8tjy0j_48d5d0.json` 263 passed / 0 failed。**参考图入口不是被藏起来而是无从出现**（由 `supportsImageEdit` ← 目录 `operations.includes('image.edit')` 驱动），所以「图生图只差白名单」的前提不成立，白名单前面还有一座山：目录里得有模型。附带发现**不带 `media` 参数的 `/api/catalog/models` 恒 503**（`parseMediaFilter` 无参返 `null` 表示不过滤，`list()` 只把 `undefined` 当不过滤 → `TypeError` → 归为 `CATALOG_UNAVAILABLE`），前端只调 `?media=image|video` 故 UI 不受影响，**未修只登记**。此前 #116 已把资产清理**接成常驻**：`PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 重启启动器，连续 6 轮间隔严格 60 秒、四段每轮到达、`asset_cleanup_error=0`；并用自造 1 KB 探针实测「软删 → **52 秒**后物理对象 GONE + `purged_at` 写回 + `purge_attempts=1`」，痕迹已清。**但那只是「跑起来了」不是「部署了」**：没有开机自启/计划任务，启动器一停清理就停且不会自己回来；保留期仍是默认 0 小时，语义是**用户一删立即物理销毁、无后悔窗口**。**「7 天保留」仍未成立**：所有到期都是手工把 `expires_at` 拨到过去，生产库与真实云对象存储未触碰。当前任务、授权和实际状态以总体计划 §10.4 当前执行卡为准；PaintTrack 按个人自用、低成本和单人运维约束推进）。
> 用途：任何新机器、新会话、新协作者从这份文档开始。本文**只做导航和现状摘要**，规则与验收细节一律以它指向的原文为准——不在这里复制细则，避免两处口径漂移。

---

## 0. 三十秒定位

> **2026-12-09 版本语义补记：**模型启停与路由配置版本拆分为 `availability_version` / `catalog_version`。首次隔离 PG 因 0048 owner 权限失败，第二次因 Worker 整表 SELECT 权限期望漏列 `availability_version` 失败；两项修复后，报告 `.workbuddy/database-acceptance-mxfk2489_33370d.json` 顶层 `status=passed`。完整迁移、snapshot、权限校验及 `admin-model-toggle-postgres` 的启停幂等/并发/回滚与收费模型锁串行用例通过；36 个非目标 fixture 按筛选跳过，MFA fixture 未启用。两套失败隔离库与角色保留。该证据不包含收费任务提交/重放、Provider 或生产库，收费操作仍需单独许可。当前卡与停止条件见总体计划 §10.4。

> **2026-12-09 S3 资源准备最新快照：**专用实例已按原目标恢复；新测试邮箱 `painttrack-s3-charge-acceptance-20261209-r2@example.test` 已注册验证，受控 CLI 仅发放 1 credit_tenths，可用 1、冻结 0、账本一条 grant，全库任务/Provider 调用/未结清 reservation 均 0。随机凭据仅存仓库外 `.s3-charged-acceptance-user-r2.env`。收费仍未提交：合成 Mock 目录固定 catalogVersion=1 与 DB catalog_version=2 不一致，新价预约北京时间 20:49:13 生效。下一候选为先设计并修复提交/Worker 两侧合成目录版本一致性，保持收费强校验与失败关闭；实际收费仍需独立许可。完整证据和边界见总体计划 §10.4 当前执行卡，以上旧摘要均为历史。
>
> **当前入口：**见[总体计划 §10.4 最新执行卡](PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。部署配置内容已离线验证（121/121）；2026-12-26 同步前串行全量 1,801 通过、0 失败、2 跳过。目录接线和宿主启动仍待；本页归档任务状态和下一步均为历史快照。

> **下面各条按日期倒序归档，正文里的「当前 / 待验收 / 下一步」都是当时时点的措辞，一律作废**（尤其 2026-11-19～11-21 的 #163–#169 单图宿主系列）。需要现状就读本节最后一段「最新进展」或直接跳 §10.4，不要把归档语当成待办。

> **2026-11-21 #169：**新增显式本机入口 `npm run dev:controlled-image`。在已配置 `LOCAL_DATABASE_ADMIN_URL` 的终端，另提供 `PAINTTRACK_CONTROLLED_IMAGE_PASSWORD`（自选至少 12 字符的临时测试密码）；等待 `CONTROLLED_IMAGE_READY`，在日志给出的地址用 `controlled-image@example.test` 登录并测试 **Controlled Synthetic Image**。每次启动新建隔离库，不复用日常 Mock 数据；正式 Next.js 与浏览器实机流程仍待验收，见总体计划 §10.4。

> **2026-11-21 #168 验收更新：**`.workbuddy/database-acceptance-mwq2uyp7_e551f8.json` 顶层与受控单图 HTTP 专项均 `passed`，取代下方待实跑状态。覆盖本机回环 HTTP、真实隔离 PostgreSQL、实际 Worker 单轮、合成 PNG 文件归档及授权读取；不含正式 Next.js、Studio 浏览器或真实供应商，见总体计划 §10.4。

> **2026-11-21 #168：**隔离回环 HTTP 合成单图夹具已接入 `npm run test:db:local`，涵盖登录、提交、Worker 单轮执行、文件归档与授权读取。164 项定向通过，真实隔离库待实跑，见总体计划 §10.4。

> **2026-11-21 #167 验收更新：**隔离 PostgreSQL 报告 `database-acceptance-mwq2h3zo_d08a98.json` 顶层和可信队列专项均 `passed`；快照相同、账号不同仍不能领取。下方 `blocked` 为历史，受控宿主的实际挂载及真实上游仍未验收，见总体计划 §10.4。

> **2026-11-21 #167：**受控单图宿主已接上同一固定目录、单账号提交/领取与私有归档配置，150 项离线通过；账号范围 SQL 待隔离 PostgreSQL 复跑，未挂载正式路由或调用上游。见总体计划 §10.4。

> **2026-11-21 #166 验收更新：**隔离 PostgreSQL 报告 `database-acceptance-mwq1z9qa_2ad4c7.json` 顶层和可信队列领取/租约恢复专项均 `passed`，下方 `blocked` 为历史。真实单图宿主和上游尚未接通，见总体计划 §10.4。

> **2026-11-21 #166：**可信单图 Worker 已接批准快照领取及显式历史版本恢复，149 项离线通过。隔离 PostgreSQL 因当前终端缺管理员连接而 `blocked`，须在已配置终端运行 `npm run test:db:local`，详见总体计划 §10.4。

> **2026-11-21 #165：**合成单图已离线贯通路由 HTTP 处理器、Worker 执行与私有归档；147 项定向通过。未接正式 Next 路由、真实 PostgreSQL 或上游。共享队列按批准路由领取和历史快照恢复仍是下一步，详见总体计划 §10.4。

> **历史快照（2026-11-21 #163，已由后续合成单图验收与总体计划 §10.4 当前执行卡取代）：**当时计划先补合成提交、执行与归档。本条只留历史，不表示 #163 仍是当前任务或授权。

> **2026-11-21 当前停点 #153：**Studio 顶层唯一“资产”入口与默认“全部资产 / 图片 / 视频”筛选已接线；全部资产由服务端统一排序分页，保留本人访问边界。58/58 离线定向、Studio 76 文件构建通过；真实 PG 与登录浏览器待验收。

> **2026-11-21 本人资产集合代码接线：**已新增GET /api/assets、assetsHttp/assetsQuery、assetsClient/useAssets/AssetsStudio及Studio assets入口；本人ready未删除图片/视频分页、预览、复用软删除及账号作用域失效通知连接Studio历史。组合54/54离线通过、Studio76文件构建通过（后续最终检查另记）；无新迁移/授权，不接上传/TaskCenter/真实Provider。尚未取得真实PG专项与用户浏览器验收，Hook/新页面完整交互矩阵仍待补，不标整体完成。

> **2026-11-21 当前施工：**用户明确授权本人资产集合，开发中：新增只读集合GET、Studio唯一资产tab及图片/视频分页预览删除同步。已有单项授权/内容/删除复用，不新建存储或平行任务入口，不接上传/真实Provider/收费。此前“候选未授权/未自动开工”已被本授权取代；未完成测试/浏览器验收前不得标通过。

> **2026-11-21 最新用户验收：**按dev:mock重启后用户反馈“测试完了，没问题”，本地Mock模型列表问题正向复验通过，视频参数视觉此前也已确认；下方“待重启验证/目录仍未闭环”仅历史。非真实Provider/生产证据。下一建议为本人资产集合列表，复用既有图片/视频预览、分页与删除，不新增平行入口；当前仅建议，未自动开工。

> **2026-11-21 模型列表修复入口：**用户已确认参数视觉恢复。当前图片/视频显示空目录，代码核对发现普通dev默认不启用Mock，Mock占位模型在数据库公共目录中刻意禁用；重启遗漏Mock开关会回到无正式模型的空目录。补充显式 `npm run dev:mock`（启动器 `--mock --worker`）以统一Mock准备、Next与Worker，不改变默认关闭、不自动fallback。当前进程实际开关未获确认，根因组合仍待用户重启正向验证；不假定接口已恢复，不开新库/清历史，不输出凭据。

> **2026-11-21 用户样式要求：**视频参数须恢复图片Studio同风格的底部紧凑按钮与弹出面板，撤回常驻四列表单。已移除常驻四列表单并恢复紧凑参数按钮/弹出面板，组件45项与目录联合61/61通过、Studio72文件构建通过；未做浏览器视觉验收。此项仅展示层纠偏，不改变公共参数提交、Mock固定限制或历史隔离，也不证明空目录已恢复。

> **2026-11-21 最新用户反例优先于下方离线修复结论：**用户再次报告图片/视频目录均空、生成按钮不可用，并指出视频参数消失；截图确认“No video models”且输入区缺少诊断。视频参数和输入区目录诊断已补回代码，图片对应输入区诊断和重试已补齐；客户端41/41回归通过，仍非浏览器验收。此前测试通过不证明现场生成已恢复。必须取得同一登录浏览器的 `/api/catalog/models?media=image` 与 `media=video` 响应，区分空目录、认证/权限拒绝与服务失败；不得自动补Mock或放宽认证。历史隔离的用户正向结论保留，生成专项仍未闭环。

> **2026-11-21 当前优先停点 #147：**用户 Chrome/Edge A/B 实测推翻了此前隔离验收的覆盖范围：同账号跨浏览器图片不恢复，切换账号仍显示前账号视频卡片。现已完成服务端 `studio-history` 窄投影及图片/视频统一账号历史 Hook；历史仅取当前会话本人成功且未删除的匹配归档，前端核对 accountId、取消旧请求/拒绝迟到响应，不回退浏览器旧历史；生成/删除后刷新，支持分页与失败重试。已修复并行合并产生的重复声明/DTO形状冲突，定向测试64/64、Studio72文件构建及diff检查通过。**用户随后确认历史隔离/恢复复验“没问题了”；真实 PostgreSQL 专项未补跑**。新增阻断为图片模型列表空及图片/视频生成按钮不可用，生成入口回归已完成前端修复及78/78定向回归、Studio72文件构建、lint零错误/13既有警告：图片清除保留公共logicalModelId；视频模型菜单和提交统一公共目录，旧工作流不再控制公共任务按钮；目录取消迟到保护和失败/空目录重试补齐。仍待用户刷新页面复验生成；未取得用户图片空目录当时的HTTP响应，不断言全部现场成因已确认。不把历史专项通过等同于整个Studio可用。下一步按原反例：Chrome登录B应恢复Edge生成的B两张图且无A视频；切回A恢复A两图一视频。无需清空缓存或迁移不明归属旧记录。真实Provider、收费、生产写和发布仍关闭。

> **当前入口（2026-11-20）：**此前管理员模型目录读取曾失败；完整重启本地启动器并重放准备后，用户确认“可以了，接下来该做什么了”，随后明确“开始下一步”，模型读取已恢复。**#141 Studio 三项运行问题修复已完成并通过真实本地浏览器验收**：公共目录 Mock 模型可见并可生成，账号 A/B 的图片与提示词互不可见；代码定向测试16/16通过，Studio包71文件构建通过。#142 Video Studio 文生视频模型身份统一已完成代码与离线验收：视频目录 Mock 可见，正式文生视频提交使用公共 logicalModelId、durationMs 和 fps；#143 已补齐视频任务轮询和结果 URL 校验，只有可播放结果才进入历史；#144 已让受保护 Mock Provider 使用仓库内 demo.mp4 经资产归档返回授权播放地址；I2V/V2V仍未接入公共任务 API。#122 的代码接线与离线证据保留但不升级：定向86/86；全量939项937通过、2项环境跳过、0失败；lint 0错误/13警告；双前缀模型页HTTP 200、匿名模型API 401。模型筛选、分页等未逐项验收，不把已登录模型HTTP/browser验证或后台验收完成写成已完成。内部目录 API 不依赖外部 Provider；价格读取、所有真实后台写操作、生产收费和发布保持关闭。
>
> **纠正提前完成记录：**上一轮曾写“#122 本切片已完成、已接入真实 transport 和页面只读展示”，但当时代码未接线、5 个测试被 skip；该完成结论已撤回，仅作被取代的历史记录，不能据此宣称实现或验收完成。

> **2026-11-19 历史记录：模型目录窄投影尝试因缺少管理员连接而停止，未交付。**当时环境未提供 `LOCAL_DATABASE_ADMIN_URL`、`DATABASE_URL`、`MIGRATION_DATABASE_URL`；按“缺管理员连接/权限停止”门禁，既有验收入口仅执行缺连接分支，报告 `.workbuddy/database-acceptance-mwn8pbu3_8aa5da.json` 顶层 `status=blocked`、`created=[]`、退出码2，未建立数据库连接、未执行PG夹具。曾新增但未接线的投影owner helper已仅撤回本轮部分，原账本owner/全部既有修改保留；无本轮SQL迁移、角色授权、投影函数或夹具交付，未接真实API/gateway/HTTP transport/UI来源，真实写操作仍关闭。
>
> 本轮仅既有三组离线定向回归：58项、57通过、1失败、0跳过（`.workbuddy/admin-models-projection-block-tests.log`）；失败为 `tests/creditFoundation.test.js:79` 的旧账务全禁断言与既有账户页列级只读授权冲突，本轮未改该权限或放宽测试。七相关文件ESLint通过且零输出（`.workbuddy/admin-models-projection-block-lint.log`）。未跑全量、未启动Next/浏览器，不构成投影/ACL/真实API验收。上一轮“仅设计、未获实现授权”仅授权时点被本条接续，历史证据保留；下一步需在显式安全连接具备后恢复SQL/角色/隔离夹具小步，投影真实PG通过前不接API，不猜密码、不借owner/Worker、不暂存不提交。

PaintTrack 是一个 AI 生成内容平台（图片/视频），fork 自开源项目 `Anil-matcha/Open-Generative-AI`，在其上重建了服务端：多人账户体系、任务队列与 Worker 执行、Provider 适配与调用账本、资产归档与生命周期清理、管理员权限与 MFA。

| 项 | 值 |
|---|---|
| 主仓库 | `github.com/leafGGB/PaintTrack-AI`（你的 fork，默认分支 `main`） |
| 上游作者仓库 | `github.com/Anil-matcha/Open-Generative-AI`（只读） |
| 技术栈 | Next.js 15 + React 19.2.4 + PostgreSQL + Drizzle ORM，Node 22 |
| 工作区包 | `studio` / `workflow-builder` / `ai-agent` / `design-agent`（另有 Electron 打包配置） |
| 本地开发库 | 固定库 `pt_local_auth_000000000000`，端口 **5433** |
| 历史最近全量回归 | **723 项**（721 passed / 0 failed / 2 skipped；2026-11-18）；保留历史结论，不覆盖本轮管理员用户只读切片 |
| 最近后台 UI 定向回归 | **五组68/68 通过**（0 failed / 0 skipped）；主代理最终独立复核日志 `.workbuddy/admin-pages-review.log`，含实际login源码深层admin目的地/MFA保留测试；仓库cwd核心四文件lint通过零输出；原四组60项 `.workbuddy/admin-module-pages-tests-final.log` 及12文件lint作为子集证据保留，不是浏览器/PG/新全量验收；历史31项`.workbuddy/admin-ui-refresh.log`保留 |
| 历史用户只读切片定向 | **39/39 通过**；`.workbuddy/admin-users-final.log`，含另两组账户测试，与 31 项范围不同；当前用户只读真实 PG/浏览器验收仍未完成 |

---

## 1. 现在做到哪里了

> **历史状态快照（2026-11-19，已被 2026-12-01 十模块只读完成状态取代）：**阶段 0–3 已完成。阶段 6.2 的账本、HTTP 收费提交链和独立本地结算宿主均已通过真实隔离 PostgreSQL 验收；账户中心已展示当前用户自己的真实余额与账单流水。当时阶段 8 仅有 `/admin` 壳、汇总接口和用户列表/详情只读代码切片，后台运营模块尚未全部接入。封禁/解封、会话撤销及其他写操作尚未开放。此段保留作历史背景，不代表当前后台状态。

**当前状态（2026-12-02；阶段状态以 2026-12-07 当前执行卡为准）：**阶段 8 的十个模块均已接真实只读；唯一既有后台写操作为逻辑模型启停。阶段 8 首个 unknown 核查备注切片已实现，并通过新隔离 PostgreSQL 及本机 Chrome 管理员 MFA、任务详情审计分页和 `still_unknown` 备注交互验收；`taskActions=false`、`writesAvailable=false` 保持不变。截图视觉复核按用户决定跳过；移动端与无障碍仍未完成。PaintTrack 当前仅本人自用，服务器/托管预算上限约 ¥100–200/月；留存自动化、归档、保全、账户删除批处理和备份删除重放按当前范围暂缓。此前 A 方案及中国大陆范围仅保留为未来可能对外服务的候选，不能视为当前生产政策。收费开关默认关闭，生产可信目录未接入，阶段整体仍不能宣称可生产收费。该段阶段 8 与预算/政策事实截至 2026-12-02；阶段 9 的最新进展见下方 2026-12-07 摘要及总体计划 §10.4 当前执行卡。

> **2026-12-07 #129 最新交接：**S2 第四次启动成功，服务仍运行；S3 资源准备部分完成。目标库 `pt_local_auth_charged_accept01` 已发布 `local-mock-image` 的 `s3-charged-accept-v1` 单图价格（`unitPriceTenths="1"`，每张 `0.1 credit`），已创建并验证独立账务登录身份 `pt_local_ledger_admin_charged_accept01`，仓库外 `.s3-charged-acceptance.env` 保存目标环境配置。模型仍禁用（`enabled=false`、`catalog_version=1`），数据库 Provider binding 数量 0（合成目录使用进程内 synthetic binding，不先验要求持久 binding）；无测试用户、邮箱验证或额度。启用模型只能走管理员 MFA + 事务审计写链，当前没有可用管理员会话。测试账号密码保存遭遇 `SENSITIVE_APPROVAL=TIMED_OUT`，按要求未重试或绕过，所以注册与 `credit_tenths=1` 发放仍未做。没有收费 HTTP 提交、重放或 Provider 调用；正价提交仍需单独当次许可。服务未停止/重启。下一步前置与停止条件见总体计划 §10.4 当前执行卡 #125。
>
> **2026-12-07 #123 最新进展：**阶段 9 收费提交与逻辑模型目录版本锁的一致性切片已通过真实隔离 PostgreSQL 验收。报告 `.workbuddy/database-acceptance-mxcsbdqz_42259e.json`：67 passed / 0 failed；收费先持锁时目录更新确实等待，旧快照拒绝且 task、quote、reservation、reserve ledger event 与余额零残留。`admin-mfa-postgres` 与 35 个非目标 fixture skipped。早期仍显示 `running` 的报告是未完成尝试，不作通过证据且隔离库/角色保留。收费 API 目录分支仍未开放，未触碰开发库/生产库或真实 Provider；后续入口只以总体计划 §10.4 #123 执行卡为准。

| 阶段 | 状态 |
|---|---|
| 0 基线与项目身份 | 已完成 |
| 1 架构与基础设施决策 | 已完成 |
| 2 数据库与服务端基础 | 已完成 |
| 3.1–3.5 认证与管理员初始化 | 已完成（真实隔离 PG 验收通过） |
| 3.6 账户安全收尾 | 基础小步骤完成；真实邮件服务按决定延期 |
| 4 Provider 适配 | 4.7.1–4.7.5、4.3.1 SSRF 门禁已完成；**Secret boundary 未闭环，整体未完成** |
| 5 任务与状态恢复 | 5.1–5.12 全部完成（含资产归档、软删除、对象清理、孤儿回收、全站确认弹窗） |
| 6 账户中心与额度账本 | 6.1 身份 UI 完成；6.2 账本、结算扫描、定价/发放 CLI、HTTP 收费提交、0031 金额复算及独立本地结算宿主均已通过真实隔离 PG 验收；账户中心余额/账单读取已接入；收费默认关闭，支付充值与赠送仍未接线 |
| 7 上传与结果归档 | 部分完成：结果归档、私有读取、参考图交互式上传、清理与孤儿回收已实现；生产对象存储、保留政策及阶段整体收口未完成 |
| 8 管理后台 | 8.1及既有真实总览/用户只读已落地；analytics/models/providers/pricing 的隔离 Mock 保留为历史证据、不进生产路径；**十个模块全部接真实只读**（总览与 users 原本真实，models/providers/pricing/analytics/tasks/billing/audit/settings 八页为 2026-12-01 补齐；audit 经 0040 投影函数、tasks 的上游调用明细经 0041 投影函数按任务懒加载、settings 是运行身份与本地开关自检，并含「本库角色权限矩阵」——直接读 `pg_class.relacl`/`pg_proc.proacl` 展示 13 个关键对象上的全部 `pt_*` 角色授权，按名字推导家族（runtime/worker/cleanup/migrate/ledger/owner），只判四条漂移：对象缺失、PUBLIC 有权限、运行身份直读投影专属表、非属主写账本），`AdminPendingPage` 已无生产路由可达，用户页为精确邮箱搜索与只读详情。唯一后台写操作仍是模型启停（管理员 MFA、必填理由、版本校验、事务内审计）；`/admin/tasks` 对冻结态（`PROVIDER_SUBMISSION_UNKNOWN`）在列表行标注「上游结果未知 · 需人工核对」并页首汇总数量，且可用「核对范围」按 `review=frozen` 跨页筛出（服务端筛选、参与游标指纹），只标注/筛选不给处置入口（人工裁决写链未开放）；unknown 核查备注切片已通过一次本机隔离 Chrome/MFA 交互验收（截图视觉按用户决定跳过）；其他模块浏览器目击、移动端与无障碍审计尚未覆盖。模型读取在完整重启本地启动器并重放准备后恢复；#134 Studio身份统一已被后续任务推进取代，不是当前任务。#122代码/离线86/86及全量939/937/2证据保留，不升级为模型筛选、分页、已登录HTTP/browser或后台验收完成；内部目录API不依赖外部Provider。价格读取、所有真实后台写和生产收费/发布关闭，4.7.4/4.7.5原范围验收保留。
| 9 用户产品流程 | 部分切片已实现：受控合成 `image.edit` Studio 选图、提交、归档及刷新后从历史恢复并打开结果有用户浏览器目击；#18 标准 `image.generate` 与 Video Studio 刷新后历史恢复也按用户报告通过。Video Studio 新报告没有截图、任务 ID 或日志，未独立复核数据库行、资产哈希或跨宿主持久性；#30 固定合成 PNG 不证明真实编辑效果。普通 Mock 实机验收 #28 仍延期；真实 Provider、收费与生产门禁未收口。当前任务见总体计划 §10.4 |
| 10 工作流 | #50 持久化通过新隔离库默认验收（313 条通过、工作流 8/8）；#74 模板只读 GET 与动态图片模型选择已接通（定向离线 130/130、Studio 编译通过）；#80 固定模板 POST/charged service 接线、#81 owner 隔离状态/结果 GET 与 #82 Studio 提交—轮询—私有结果展示均已接通；#82 三个定向测试文件复验 85/85（工作流组件/客户端 15/15，既有 Studio 任务客户端 70/70） | 阶段整体未完成；#82 仍无正式 Next、既有数据库 ACL、Worker/Provider 或登录浏览器证据。#86 隔离生产构建与登录 HTTP 烟测已通过，用户截图确认模板和空目录渲染；已有运行详情正例未验。#103 两轮隔离专项与本地存储探针已验证各自范围；显式入口的专用队列与可信宿主已通过离线回归，启动器仍未接入，目标角色 ACL 和产品路径未验。见 [总体计划 §10.4](PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first) |
| 11 内容安全、隐私与可靠性 | 尚未开始 |
| 12 预发布与发布 | 尚未开始 |

### 阶段 6.2 已确认的规则（不要在实现中暗中改值）

- **最小单位 `0.1 credit`**，账本以整数十分之一 credit 原子单位记账，禁止浮点余额。
- **价格全部由后台管理员动态配置并版本化发布**，代码里不写死任何金额；任务创建时固定不可变报价快照，改价只影响新任务。
- 计价模板：图片 = 「分辨率分档 + 输出数量」；视频 = 「视频时长 + 帧率」。模板只定义结构，档位与系数归管理员。
- 报价计算：定点整数运算，正向费用向上取整到 `0.1 credit`，非零最低 `0.1 credit`，参数异常 `fail closed`（不回退低价）。
- 人民币可充值兑换积分，**积分不可兑换或提现为人民币**；兑换比例暂定，比例未定前充值/换算功能保持关闭。
- 注册赠送**默认关闭**，管理员控制开关与额度，只影响新用户；发放前必须防脚本批量注册与一次性邮箱滥用，且幂等最多发一次。
- 额度语义：确定未 dispatch 的系统失败全额释放；上游明确成功则结算；上游明确失败则释放未结算的冻结；**结果未知持续冻结**，直到可验证结果或受审计对账，不按等待时间自动退款。

### 下一步

只按总体计划 §10.4 唯一当前执行卡中的「接续顺序」选择一小步；未确认前不执行。下方旧候选保留供追溯，不再排程。

> **后台既有只读证据：**用户已确认双前缀下 admin+MFA 的总览及用户列表/详情浏览器正向路径，匿名三个 API 返回脱敏 401；先前综合隔离 PG 不覆盖这三个接口专项及故障路径。
>
> **历史观察（不排程）：**2026-12-03 用户在 `dev:controlled-image` 受控隔离模式完成单条桌面 Studio 图片提交、结果呈现及手动下载目击，并确认刷新后历史仍在。随后按用户要求完成 My Assets 图片/视频卡片对齐：图片方形裁切、视频 16:9 与桌面悬停播放，响应式网格桌面为 5–6 列、间距 12–16px；手机改为右上角 40px 纯图标下载/删除按钮，移除会被裁切的文字菜单。Image Studio 手机历史卡改双列方形缩略图；Video Studio 手机保持单列 16:9、缩小间距。自动化回归 25/25 通过；用户尚未复验改后截图。未改资产 API/权限，不虚构 prompt/model 元数据。阶段 9 整体仍未完成；数据库 task/asset 行、刷新后重新打开、服务重启恢复、移动端真机/无障碍及真实 Provider 仍未验证。下一候选仍为点击刷新后仍在的历史项确认可重新打开；未授权前不重启服务或创建新隔离资源。工作树含大量未提交改动，保持原样。个人自用阶段的审计保留自动化、归档、法律保全、账户删除批处理与备份删除重放暂缓；未来对外提供服务或处理他人数据前再按真实业务复核。用户服务器/托管预算上限约 ¥100–200/月，持续费用或运维负担上升必须先说明并取得确认。其他历史状态与候选以总体计划唯一当前执行卡为准。
>
> **已被取代的历史快照：**此前“0032 代码与夹具已就绪、定向 66 项通过、因终端缺管理员连接未实跑；唯一下一步是新隔离库验 0032，通过前不接 API”属于专项报告出具前的记录。现由 `.workbuddy/database-acceptance-mwoc1hrq_6402d0.json` 的投影专项 passed 与上方 #134 执行状态取代；历史离线数字不作为本轮 API/gateway/UI 通过证据。

#### 历史进展（下方各条的“当前”和“下一步”均为当时状态）

> **推荐供独立审查：**基本目录沿用logical_models现有安全列；绑定用新专用最小只读NOLOGIN owner的窄SECURITY DEFINER函数，Web只获指定签名EXECUTE，仍不能读内部Provider/绑定表，不借Worker/ledger owner/发布CLI或收费专用函数。安全视图/专用服务为备选，不改用户公共视图。价格首版明确NOT_AUTHORIZED/null，不是未配置/免费；未来独立摘要仅版本ID/标识/template/effective/status及非敏感档位结构，绝不复制账务owner。新owner/GRANT/迁移/实现须独立审查和另行批准，**本设计不代表现有Web权限已覆盖，也不是扩权授权**。
>
> **候选API/停止门禁：**GET /api/admin/models每请求admin+MFA/no-store、严格查询/DTO/来源能力、默认20最多50 keyset、有限批量与只读一致快照；真实写false，绑定权限不足/42501/超时整请求503脱敏并停止，不动态降级/混源/fallback。未来须验逐列ACL、owner/函数安全、历史不变、审计留存策略、池复原及性能/PG；现有审计sink不等于持久审计。尚无新route/SQL服务/createAdminModelsGateway/HTTP transport，旧Mock接口不能直接当新DTO。Mock仍可醒目隔离展示，真实summary/users和拒绝不fallback保留。
>
> **本轮证据：**只有四正式文档、外层memory及`.workbuddy/admin-models-projection-design-review.log`；只运行git diff --check/必要文档核验，未跑测试/全量/lint、不连PG、不接真实API、不启动Next/浏览器，无源码/SQL/权限/依赖改动，不暂存不提交、保留全部已有修改。下方81/81与lint零输出是历史证据；上一轮“本轮不设计”范围被本设计授权接续，但权限不足停止不变。下一步仅独立审查推荐与门禁，再另行确定实现，本单步后暂停。

> **2026-11-19 最新核查：模型真实只读 API 因现有 Web 读权限不足停止，未交付实现。**用户授权以“不扩权、权限不足停止”为硬门禁。已核对0016/0017/0025/0030迁移、schema、runtimePermissions及catalog服务/route：Web仅可读logical_models安全列和model_catalog_public；视图只含当前启用且主绑定/上游模型/实例可用的目录，不投影绑定身份/版本/优先级或价格状态，也不是全量管理员目录。Web无内部Provider/绑定表及pricing_versions通用读权；pricing_versions_for_submission仅收费提交显式开关授权，不能挪作后台目录读取。不能把缺权限当未绑定/未配置，不能按当前目录过滤或补写历史绑定。
>
> **本轮实际交付/证据：**仅同步四份文档与外层memory，未新增/api/admin/models、SQL服务、createAdminModelsGateway或API transport；当前adminModelsData仍是read/source适配及Mock内存操作，页面继续醒目Mock本地演示，失败不fallback，真实写未开放。现有七组定向81/81通过（models14/providers18/pricing20/modelCatalog6/catalogHttp10/summary5/users8），日志`.workbuddy/admin-models-permission-block-tests.log`；15相关源码/测试ESLint零输出，`.workbuddy/admin-models-permission-block-lint.log`。这些仅为既有功能离线回归，不是新route/gateway验收。未跑全量、未连PG、未启动Next/浏览器，真实ACL/PG/浏览器未验收；保留全部已有修改、不提交。后续须先另行审查批准安全只读投影/能力及迁移权限门禁，本轮不设计或放宽授权。下方历史Mock交付证据继续保留。

> **2026-11-19 最新：定价版本隔离 Mock 已交付。**`/admin/pricing`、`/zh/admin/pricing`复用`components/AdminPricing.js`；独立`lib/adminPricingMock.js`与`lib/adminPricingData.js`提供每实例内存transport及`createAdminPricingGateway({transport})`。读取/commands均异步、纯DTO、统一`{ok,data,error,meta}`及稳定脱敏码、source/mock/writesAvailable/contractVersion能力，支持AbortSignal、UI序号/卸载迟到保护；UI不直接导入Mock/改数组，真实HTTP transport可注入而无需重写UI，但本步未实现网络接线。无自动fallback，Mock命令不能用作source=api；用户偏好“数据与操作接口独立可替换，UI不绑定mock实现”已写外层长期MEMORY。
>
> **范围：**醒目“演示数据 / Mock，非真实定价”、中文浅色；模型筛选、版本列表/时间轴、当前头/状态/时点/影响范围、图片视频档位单位详情。新增草稿/发布/未生效取消/已生效撤销先预览确认可取消；改价追加、撤销最新头不回退旧版、失败不变更，仅本页内存/刷新恢复、不改历史报价、不收费。固定演示时钟`2026-11-19T08:00:00Z` UTC永不推进/非实时，未来整秒据此校验、不自行计算Unix时间戳。金额tenths字符串/BigInt、表单最多1位小数、无商业默认价；只投影图片per_unit单张和视频per_second，新增仅固定档位统一单价，非所有模板编辑器。
>
> **证据/边界：**十二组 **277/277通过、0失败/0跳过**（新增pricing20、routes69及既有后台/定价契约），`.workbuddy/admin-pricing-tests.log`；八相关文件ESLint零输出，`.workbuddy/admin-pricing-lint.log`。真实summary admin+MFA门禁和原模块不动；无真实API/fetch/写入/持久化/owner凭据/迁移/ACL/依赖改动，远端幂等/审计/step-up仅保留未来安全门禁，未实现。未跑全量、未连PG、未启动Next/浏览器；离线JSX/transport替身不是浏览器/真实ACL或生产验收。四文档、外层当日日志/长期MEMORY同步，全部已有修改保留、不提交，本步后暂停。下方pricing占位/余五模块骨架仅pricing被取代，现四模块隔离Mock、余四模块骨架，历史证据保留。

> **2026-11-19 最新：Provider 与路由隔离 Mock 单步已交付，非真实Provider状态。**`/admin/providers`、`/zh/admin/providers`复用`components/AdminProviders.js`，独立`lib/adminProvidersMock.js`虚构实例/模型/路由及`lib/adminProvidersData.js`可替换read/source读取/安全投影/纯内存操作，目录不硬编码JSX、不依赖models/analytics数据源。中文浅色醒目Mock，实例稳定ID/名称、启停、关联模型、主备路由、优先级、固定健康/验证和最近检查齐备，明确非实时健康。支持搜索/状态/模型组合筛选、详情；启停、1–100整数优先级、主备互换均先预览确认可取消，只改页面内存、刷新恢复；不自动故障转移、不改固定检查状态。
>
> **边界/证据：**真实summary admin+MFA成功才挂载，拒绝/故障不fallback；summary/users和analytics/models原真实或Mock边界不动。无真实API/Provider/网络健康检查/持久化，不读展示Secret/API key/连接信息，不改模型目录/任务/账务/价格、不做定价，无迁移/ACL/权限/依赖变更。八组 **170/170通过、0失败/0跳过**，`.workbuddy/admin-providers-tests.log`；八文件ESLint通过零输出，`.workbuddy/admin-providers-lint.log`。实际JSX离线事件和重新挂载模拟刷新，非浏览器或真实持久化证据；未跑全量、未连PG、未启动Next/浏览器、未接真实Provider，真实ACL/生产未验收。四正式文档和外层日志同步，全部既有修改及历史证据保留、不提交，完成单步后暂停。下方providers占位/余六模块骨架仅providers状态被取代，现analytics/models/providers隔离演示、余五模块仍骨架，真实写API仍关闭。

> **2026-11-19 最新：模型目录隔离 Mock 演示已交付，非真实运营能力。**`/admin/models`、`/zh/admin/models` 复用 `components/AdminModels.js`；独立 `lib/adminModelsMock.js` 虚构目录与 `lib/adminModelsData.js` 读取/投影/校验/内存操作，页面不硬编码列表。中文浅色展示模型名称/稳定ID、image/video能力、启停、档位、Provider绑定和价格配置状态；名称/ID搜索、类型/启停筛选、详情与空态齐备。添加校验稳定ID（2–128位）、名称（1–80字符）、类型及至少一项匹配能力，重复ID拒绝；新增默认禁用且无档位/绑定/价格。添加、启停必须明确仅演示的预览/确认，可取消；只修改本页内存，刷新恢复，不冒充服务器写成功。
>
> **隔离与证据：**AdminShell真实summary admin+MFA成功才挂载，拒绝/DB错误/网络故障仍失败关闭，不fallback。真实summary/users及analytics既有Mock边界不替换；无真实模型API、秘密/路由/价格编辑，不影响任务/账务/定价历史，无迁移/权限/依赖改动。七组 **142/142通过，0失败/0跳过**（adminModels14/adminRoutes49/adminAnalyticsUi9/adminAnalyticsRead39/adminCenter18/summary5/users8），`.workbuddy/admin-models-tests.log`；七文件ESLint通过零输出，`.workbuddy/admin-models-lint.log`。覆盖真实JSX离线事件与重新挂载模拟刷新，不是浏览器或真实持久化验收；未跑全量、未连PG、未启动Next/浏览器，未提交。下方“models占位/其余七模块骨架”仅models状态被取代，analytics/models均为隔离演示，其余六模块仍骨架；真实后台写操作未开放、原历史证据保留。同步四文档与外层日志后暂停，不自动扩展真实接线。

> **2026-11-19 最新：使用分析隔离 Mock UI 已交付。**`/admin/analytics` 和 `/zh/admin/analytics` 不再是未开放占位，展示中文浅色模型任务数横条/当前成功、按 taskCount 排序的用户任务数/实际结算积分、窗口全量与三类未归类。顶部醒目“演示数据 / Mock，非真实运营结果”，各排名/未归类卡与总计标 Mock；固定31天 UTC“演示窗口”与固定 asOf，没有筛选或实时伪数据。独立 `lib/adminAnalyticsMock.js` 沿用服务完整返回结构，`lib/adminAnalyticsData.js` 隔离读取/适配，BigInt 精确除10；含零消费及仅结算用户，不包含真实邮箱/资料，attempt不可用false/null，无实际Provider调用数或收入成本利润。
>
> **用户新约定：**允许明确标识且隔离 mock 支持 UI 开发、后期真实 API 替换；旧“禁止假数据”指不得冒充真实，不禁止显式演示。已接真实 summary/users 等模块不替换；共享 AdminShell 仍要求真实 summary admin+MFA 成功才挂载，DB故障/拒绝继续失败关闭，绝不 fallback 到 mock。单人约定不变，mock 不构成 PG/生产验收。下方“分析 UI 未接/八模块占位/不得用假数据”仅 analytics 与显式 mock 政策被本条取代，历史证据保留；其余七模块仍占位。
>
> **本轮证据：**六组离线定向 **118/118通过，0失败/0跳过**，`.workbuddy/admin-analytics-ui-tests.log`；七个本轮源码/测试文件 ESLint 零输出通过，`.workbuddy/admin-analytics-ui-lint.log`。含组件真实JSX渲染、服务投影/元数据契约对齐、汇总/精度及双前缀展示门禁，非真实SQL执行或浏览器验收。未连库、未跑全量、未启动Next/浏览器；未接真实分析API、未改聚合SQL/权限/迁移/依赖，保留全部既有修改、未提交。本步停止；PG结果/ACL/池复原/性能、真实API及浏览器需后续独立授权验收。

> **2026-11-19 最新：后台只读排名聚合服务已实现，API/UI仍未接。**新增 `lib/server/adminAnalyticsRead.js` 与39项定向测试；工厂注入database/clock/environment，仅 `.read(URLSearchParams)`，不新增鉴权。READ ONLY REPEATABLE READ事务内有限5秒超时、一次DB微秒时钟、单语句CTE分别聚合任务/settle后组合；模型按原PK+快照业务ID结构归类，未归类独立；用户按owner、缺users资料仍保留，返回Top10及全量总计、精确字符串。只读现有Web投影，不读provider_calls/当前目录，不算attempt/收入成本/P95。**用户本轮确认默认连续31天、最大31天，取代旧7天默认值**；UTC `[from,to)`，非法参数在数据库工厂前零SQL，未来to仅时钟/事务语句、不执行排名SQL。阶段6 §4.3.27新增实现记录为准。
>
> **证据与边界：**新增39项+summary 5项+users 8项共 **52/52通过、0失败/0跳过**，`.workbuddy/admin-analytics-read-tests.log`；两新增文件仓库cwd原生ESLint通过零输出（先前外层cwd/ESLint API启动问题不记作代码失败）。SQL编译形状断言与独立关系oracle仍仅离线，未执行SQL引擎；未接API/UI，未连PG、未跑全量、未启动Next/浏览器，无迁移/权限/依赖改动，未提交，保留全部既有修改。真实PG结果/ACL/池复原/性能及未来GET admin+MFA接线仍需独立授权验收。下方“服务未实现/默认7天/下一候选先实现服务”已由本条取代，历史原证据保留，完成后暂停。

> **2026-11-19 当前追加：模型/用户排名实现前源码核查与契约已完成，功能未实现。**见阶段6 §4.3.27独立追加A–F。Web不能读provider_calls，调用写入尚未填模型审计身份列；task领取次数不是attempt，updated_at不是上游耗时。候选首版仅现有Web权限内的模型任务量/本批次当前成功、用户任务量/成功/settle消耗；UTC半开窗口默认连续7天、显式最大31天，任务按创建时间、消费按settle事件时间，历史未归类单列，预聚合防重。attempt能力未开放不能报0；不做收入成本利润。下一建议先独立授权聚合服务＋离线测试，不接API/UI、不迁移/授权；本步仅文档、不连库/启动/重复预检、不要求DB凭据。既有37/37路由预检与68/68复核仅离线，PG/浏览器/Next运行仍待验收。下方旧下一候选由本条接续，历史实现/证据保留。
>
> **历史摘要（2026-11-19；「八模块明确未开放」已于 2026-12-01 十模块全部接真实只读取代，原文保留追溯）：十模块独立页面骨架已实现。**`/admin`、`/zh/admin` 根为总览，`users` 独立列表/详情；八个白名单模块 `models/providers/pricing/analytics/tasks/billing/audit/settings` 经 `[module]` 路由分发，未知模块404。共享 `AdminShell` 提供默认中文浅色布局、真实链接、唯一active及加载/拒绝/错误主状态；汇总成功才挂载子页面，受保护数据仍由每个服务端API的admin+MFA门禁约束。`AdminCenter`仅保留用户只读及原并发分页保护，八模块明确未开放，不加API/迁移/权限/排名/假数据。
>
> **本轮最终证据：**主代理独立复核 `adminRoutes/adminCenter/adminSummaryHttp/adminUsersHttp/loginRedirect` 五组68/68，0失败/0跳过，`.workbuddy/admin-pages-review.log`；仅额外修改 `tests/loginRedirect.test.js`，新增实际执行login源码重定向函数的深层admin目的地/MFA保留测试。仓库cwd下 `AdminShell/AdminCenter/adminRoutes/loginRedirect` lint通过零输出，先前错误cwd尝试不记为代码失败；主代理已读AdminShell及路由，未发现阻断。原四组60/60（新增路由/布局29项）日志 `.workbuddy/admin-module-pages-tests-final.log` 作为子集保留；12文件lint 0 errors/0 warnings，`.workbuddy/admin-module-pages-lint-passed.log` 保留。未跑全量、未连接数据库，真实PG/浏览器/Next运行验收未完成；历史31/39项范围与证据保留。下一步候选为当前只读与独立页面的授权验收，之后另行确定分析/配置只读切片，完成本步后暂停。下方“页面未拆/主状态未统一”和“本轮仅文档”均为已被本条取代的历史快照。
>
> **2026-11-19 历史摘要（已由上方独立页面状态接续）：独立中文运营控制台。**所有管理员调整集中 `/admin`，不放进 Studio 或用户 `/account`；`/admin` 与 `/zh/admin` 默认中文，主控制台采用参考图的浅色左导航、顶部工具区、白色卡片和右侧运营栏。导航包含总览、用户、模型目录、Provider 与路由、定价、使用分析、任务运营、额度与账务、风险与审计、系统设置。当前仅总览真实快照与用户只读接入，其余为规划/空态；页面级路由拆分、真实排名/趋势、日期筛选、健康与审计 API、模型/定价等写操作未实现。不得用假数据补齐界面，也不宣称全部错误/拒绝页已统一浅色。
>
> **实施路线：**统一页面骨架及当前只读 PG/浏览器验收 → 真实 Dashboard、模型调用排名与用户使用量排名 → 模型/Provider/路由/定价只读 → 安全写边界及持久审计先行，再逐项开放模型添加/启停与版本化配置 → 用户/任务/账务处置 → 风险查询与报表。任务数与 attempt 分开，消费取 settle，不把积分视作收入或真实成本；分析读取须核验字段、索引、权限投影。完整决策见总体计划 §10.4、阶段稿 §4.3.27 和当前交接。最近 31 项与历史 39 项范围不同，均不证明当前用户只读真实 PG/浏览器验收；本轮仅补文档，不开工后续模块。
>
> **历史摘要（UI 与路线已由上方 2026-11-19 当前摘要接续；原证据保留）：admin+MFA 用户列表/详情只读 API/UI 及请求保护已实现，39 项定向测试通过。**新增 `lib/server/adminUsersHttp.js` 和 `app/api/admin/users/route.js`、`app/api/admin/users/[id]/route.js`；列表支持精确邮箱搜索、默认 20 条/最大 50 条游标分页，详情返回身份、有效会话数量、BigInt 精确余额及最近 5 条账单。`components/AdminCenter.js` 提供中英界面，接入 `/admin`、`/zh/admin`；请求序号 + `AbortController` 防旧响应覆盖，分页使用已提交筛选并防重复点击，追加失败保留列表和游标。
>
> **证据与未完成边界：**`adminUsersHttp` / `adminCenter` / `adminSummaryHttp` / `accountCredits` / `accountCreditsHttp` 合计 39 项通过（0 失败、0 跳过），日志 `.workbuddy/admin-users-final.log`。UI 仅源码回归，非浏览器运行验收；本轮无显式 PG 连接，真实 PG 未验收。本人 API 隔离不变，未修改 runtime 权限或迁移。封禁/解封、会话撤销、账号状态模型及审计写操作未做；不宣称全量或生产完成。后续候选为显式授权连接后的隔离 PG 验收及浏览器运行验收，细节见总体计划 §10.4、阶段稿 §4.3.27 和当前交接。
>
> **历史入口（日志及 UI 状态已被上方当前摘要取代）：管理员用户列表/详情只读代码切片已实现，定向离线测试通过，真实 PostgreSQL 验收待执行。**新增独立 `GET /api/admin/users` 与 `GET /api/admin/users/:id`，均逐请求执行 admin+MFA 服务端门禁；列表精确邮箱匹配、最多 50 条稳定游标分页，详情复用本人额度账单服务读取投影。runtime 既有 users/session 表读取及 credit 列级 SELECT 已覆盖本切片，未新增授权或迁移；普通 `/api/account/credits` 仍只按当前会话用户读取。测试日志见 `.workbuddy/admin-users-readonly-tests.log`。本轮未提供 `LOCAL_DATABASE_ADMIN_URL`，不宣称真实 PG 验收通过。后台只读之外的封禁/解封、会话撤销、风险事件/审计查询及任何后台写操作仍未开放。收费开关 `PAINTTRACK_CHARGED_SUBMISSION` 仍默认关闭；退出前最终扫描、多实例并发门禁、生产可信目录、支付/充值/自动赠送、部分结算与人工退款仍未完成。
>
> **历史：额度发放CLI已通过真实隔离PG验收（2026-11-17，§4.3.24 / HANDOFF §30）。**新增`scripts/grant-credit.js`（npm脚本`credit:grant`）与`lib/server/tasks/creditGrantCli.js`，提供`grant`/`balance`两个动作；迁移0029让`credit_ledger_events.task_id`可空、把`shape_check`拆成任务族与`grant`族，并新增owner专属`credit_grant(p_user_id,p_credit_tenths,p_source_type,p_source_id)`：发放即开户、单语句加额防溢出、幂等键`grant:<来源>:<来由>`、同来由换金额或换用户报`CREDIT_GRANT_CONFLICT`；未知用户由`credit_accounts`外键裁决（owner不持有`users`读权限）。账本任务归属触发器改用新函数`credit_check_ledger_task_owner`并加`WHEN (NEW.task_id IS NOT NULL)`（迁移身份INHERIT FALSE，既不能替换owner所有也不能授权原函数）。运维身份用`LEDGER_DATABASE_URL`（保留`PUBLISH_DATABASE_URL`兼容），金额上限在连库前拒绝。报告`.workbuddy/database-acceptance-mwk5isye_451074.json`顶层`passed`（149项，仅`admin-mfa-postgres`skipped）。边界：未接HTTP收费入口（已被上一条取代）；注册赠送仍默认关闭，额度只能由运维命令显式发放；无余额/账单UI、免费报价仍拒绝、无支付与退款。
>
> **历史：价格版本发布CLI已通过真实隔离PG验收（2026-11-17，§4.3.23 / HANDOFF §29）。**新增`scripts/publish-pricing.js`与`lib/server/tasks/pricingPublishCli.js`，提供`publish`/`cancel`/`revoke`/`timeline`四个动作；`publish`支持`--dry-run`（只做本地校验，不建立连接），配置走JSON文件，生效时间只接受整秒（ISO 8601或`@秒`）。权限模型沿用`migrateDatabase`既有范式：使用独立管理员身份`PUBLISH_DATABASE_URL`（必须与`DATABASE_URL`同库、本机回环、且与运行/迁移/Worker/cleanup身份不同），连接只在显式事务内`SET LOCAL ROLE`到`pt_ledger_owner_<hash>`，事务结束自动失效；**不GRANT任何角色、不新增长期owner连接、不新增HTTP入口**。事务外语句按`PRICING_SESSION_UNBOUND`拒绝，切角色失败回滚并`42501`。报告`.workbuddy/database-acceptance-mwk4mnjp_dd5288.json`顶层`passed`（140项，仅`admin-mfa-postgres`按开关skipped），夹具验证发布、同参重放、同名异内容`VERSION_CONFLICT`、同秒`23505`、已过时间`EFFECTIVE_TIME_INVALID`、未知模型`NO_ACTIVE_VERSION`、模板不匹配`TEMPLATE_MISMATCH`、未生效取消幂等、取消后禁止撤销、生效后撤销、只读时间轴，以及Worker身份尝试`SET ROLE`被`42501`拒绝、发布结束后管理员会话身份复原、运行/Worker/cleanup仍对定价表零读写。全量698项696通过0失败2跳过；lint零错误11条既有警告。边界：**未接HTTP收费入口、未接结算触发点、无余额/账单UI、无赠送/支付、免费报价仍拒绝**；本入口是运维命令，项目当前仍无`/admin`页面。
>
> **历史：终态结算扫描已通过真实隔离PG验收（2026-11-17，§4.3.22 / HANDOFF §28）。**`0028_credit_settlement_sweep.sql`新增只读函数`credit_pending_settlements(p_limit)`（仅专用`NOLOGIN` ledger owner可执行），列出已终态、已冻结、未裁决的任务，结局由任务状态决定；JS侧`pending()`/`sweep()`逐笔独立事务收敛，重复扫描为空。无新表、无schema变更；冻结表仅补列级只读授权。报告`.workbuddy/database-acceptance-mwk41xpd_af2e80.json`顶层`passed`（132项，仅`admin-mfa-postgres` skipped）；夹具用真实Worker函数产生成功/失败/取消三种终态并自动收敛为一结算两释放。全量690项688通过0失败2跳过，lint零错误11条既有警告。仍未接HTTP与常驻定时器，Worker无账务写权，无部分结算/赠送/支付/收费UI，免费报价仍拒绝；下列0027及更早状态为历史。
>
> **历史：冻结额度终态裁决（settle/release）已通过真实隔离PG验收（2026-11-17，§4.3.21 / HANDOFF §27）。**`0027_credit_settle_release.sql`新增`credit_settlements`与仅限专用`NOLOGIN` ledger owner的`credit_finalize_task(user_id,task_id,outcome)`：成功任务全额结算、失败/取消任务全额释放，其余终态一律拒绝；`credit_reservations`保持不可变，终态只追加，advisory lock + 主键保证一个任务只有一个终态。账本`kind`扩为`reserve|settle|release`，唯一索引改为`(task_id,kind)`。报告`.workbuddy/database-acceptance-mwk3g2tx_90b67a.json`顶层`passed`（131项，仅`admin-mfa-postgres` skipped）；全量684项682通过0失败2跳过，lint零错误11条既有警告。仍未接HTTP/Worker入口，无赠送、支付或收费UI，免费报价仍拒绝；下列0026及更早状态为历史。
>
> **历史：原子任务已强制绑定可信路由快照（2026-11-17，§4.3.20 / HANDOFF §26）。**`createAtomicTaskPricingStore` 构造期必须提供 `routeResolver`，`submit` 不再接受外部 `route`；路由需带 UUID 模型主键、版本号与自洽哈希，并与请求模型/操作一致，事务内再核对锁定模型 id 与 `catalog_version`。任一不满足在事务外拒绝，不写 task/quote/reserve。最新报告`.workbuddy/database-acceptance-mwk3440i_951e83.json`顶层`passed`（130项，仅`admin-mfa-postgres` skipped）；全量677项675通过0失败2跳过，lint零错误11条既有警告。无新迁移、无权限变化；仍未接HTTP、无settle/release/赠送/支付/收费UI。下列0026及更早状态为历史。
>
> **历史：0026 task+quote+reserve 原子链真实隔离PG验收已通过（§4.3.19 / HANDOFF §25）。**最新报告`.workbuddy/database-acceptance-mwk24fug_a38ca5.json`顶层`passed`（130项检查，仅`admin-mfa-postgres`按开关`skipped`）。0020→0026六条追加迁移、0026表列/索引/snapshot、原子冻结夹具（同事务提交、同键重放与异请求冲突、余额不足整体回滚、并发不超额冻结、账本/报价/任务三表一致）均通过；Web/Worker/cleanup/migration仍无法调用账务写路径。真实修复：`credit_reserve_task()`去掉`FOR SHARE`，改用`UPDATE ... WHERE available_tenths>=p RETURNING *`原子扣减；账本事件`RETURNING id`补`SELECT(id)`只读授权。该报告不证明既有业务库升级，也不覆盖HTTP入口、settle/release、赠送、支付或收费链；免费报价（`credit_tenths=0`）当前拒绝，任务暂不强制可信路由快照。下列0025及更早状态为历史。
>
> **历史：0025报价持久化真实隔离PG验收已通过（§4.3.18 / HANDOFF §24）。**最新报告`.workbuddy/database-acceptance-mwj1zu0t_80be75.json`顶层`passed`；0020→0025非空迁移追加、历史快照、0025权限边界，以及报价锁/数据库时钟/并发重放/不可变快照/撤销不回退夹具均通过。`admin-mfa-postgres`本轮`skipped`，因未显式开启。首次失败报告及其新建隔离库/角色保留为修复历史，不复用或自动清理。该报告不证明既有业务库升级，也不覆盖完整task+quote+reserve、settle/release或收费链；Web/Worker/cleanup无新增授权，专用owner与可信JS宿主共同受信。下方待新PG/blocked为历史。

> **当前：可信报价计算与内存快照已实现（§4.3.15、HANDOFF §21）。**新增纯服务端pricingQuote.js及43项测试；全量647项645通过0失败2跳过，lint零错误、11条既有警告。显式配置，无默认金额；BigInt精确运算、最终ceil、生命周期不回退及深冻结/hash已覆盖。尚无价格/quote数据库持久化、锁后实时采样或task+quote+reserve原子事务，不是新PG验收。下一候选为价格版本和quote持久化及事务接线的独立小步，本步交付后暂停。下方“报价待实现”局部被本条取代，历史保留。

> **最新：共用owner准备接线的真实PG隔离复验已通过。**报告database-acceptance-mwitu7md_e8013e.json顶层passed，0024/撤权/账务权限与约束检查通过；admin-mfa-postgres本次skipped。下方待PG状态为历史。未证明现有业务库升级或完整收费可用，下一候选可信报价快照最小代码，之后原子reserve；本次只确认结果。

> **当前：本地启动/迁移owner准备代码接线完成，见§4.3.14。**原0024报告database-acceptance-mwirzzwn_9872fa.json顶层passed；本次共用角色准备与finally撤权尚待新隔离库复验，未操作既有业务库。全量604项602通过0失败2跳过；普通db:migrate现在也需显式LOCAL_DATABASE_ADMIN_URL。下方“普通启动未接线/PG blocked”是历史，不引用旧报告证明新路径通过。下一步仅新隔离库真实验收，账务业务不扩展。

> **当前：§4.3.13基础账本代码已落地、真实PG验收blocked。**本轮已授权并新增0024/schema及未开放内部函数，但无reserve冻结写入口，未应用既有库。普通启动未接专用owner准备，禁止直接用启动器升级业务库；下一步以显式LOCAL_DATABASE_ADMIN_URL做全新隔离PG验收。报告database-acceptance-mwiqwlb1_6f32ed.json顶层blocked、created=[]，不能引用旧报告证明新0024通过。当前全量577项575通过0失败2跳过，下方572/558为历史。账本整体、赠送/支付/收费仍不可用；下方“0024未实现/未授权”已局部被本轮取代。

> **当前入口：参数契约代码切片已获用户明确授权并完成**，见阶段设计稿§4.3.12；模型ID/图片outputCount/视频durationMs与fps显式校验、Studio单图接线和纯视频提交客户端已落地。图片仅支持1张，视频仅mock可信档位，无视频UI/真实Provider。全量572项570通过/0失败/2跳过，非真实PG验收。下方“参数不存在/未授权”为历史；下一候选是账务执行边界选型与逐动作契约，不含0024/账本/支付/收费或权限变更。

> **当前入口（门禁审查后）：**实施/启用门禁与最小能力矩阵已记录在阶段设计稿 §4.3.11。仍未完成账务执行载体、DDL与事务细案，不宣称整体评审通过。下一小步只设计账务执行边界选型及逐动作调用契约；本地mock实现与生产启用门禁分开，不要求先买服务/设真实价格。单人流程及默认关闭赠送不变，参数代码、0024、账本/支付/收费入口仍未授权。下方一致性复核入口作为历史保留。

> **当前入口（2026-11-16 文档一致性复核，取代下方历史待定数量）：**本轮报价、赠送触发/有效期、反滥用、邮箱准入及单人 unknown 参数已确认，规则分别见阶段设计稿 §4.3.4 J/§4.3.6、§4.3.7 G.1、§4.3.8 E.1、§4.3.10。开发运营仅本人，unknown 超过30分钟仅管理员列表高亮，证据不足持续冻结；不建工单/替补/多人审批。具体价格及赠送金额不预设，赠送默认关闭；申诉2/5工作日仍为已确认目标，由本人处理，不引入独立岗位。下一候选为实施前门禁与最小权限方案审查；未完成整体评审、任务计价参数契约扩展或账本/0024实现，均需独立授权。以下旧“三项参数 + 五项取值待定”仅为历史快照，不得据此重复索要已确认决策。

> 2026-11-16 10:04 当前更新（取代下面旧状态）：阶段6设计稿 §4.3.7 已形成风控/申诉草案，参数见G，仍待用户确认、隐私及权限评审；之后独立做上游unknown人工SLA。未实现风控/赠送/账本、未授权0024或开放写入口。

> 2026-11-16 09:51 更新：下段“三项待确认”的历史状态已被本条取代。用户已确认赠送触发、永久有效及无默认金额三项，报价阻断修订见阶段6设计稿 §4.3.6（未实现/验收）。下一候选为反滥用阈值/申诉，之后 unknown 人工 SLA；不据此宣称6.2整体评审通过或授权账本实施。

阶段 6.2 剩余三项参数收口：赠送额度/有效期、反滥用阈值与申诉、上游长期未知的人工处置 SLA。（计价模板落地细节见 `PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` §4.3.3，2026-11-16；价格生效/紧急停价/报价有效期见 §4.3.4，同日；该两节均标明**仍需你拍板的商业取值**，尤其 §4.3.4 §J 的 5 项。§4.3.3 另记录一条硬结论：图片输出数量、视频时长/帧率参数**当前不存在**，账本启用前须先扩参数契约，属独立授权步骤。）收口并通过评审后，**才**另外申请迁移与账本实现授权。

---

## 2. 文档地图

| 想知道什么 | 去哪看 |
|---|---|
| **总体执行顺序、阶段门禁、当前下一步** | `docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md`（权威入口，查看 §10.4 与阶段状态速查） |
| 当前进度摘要（就是本文） | `docs/ImplementationPlan/PAINTTRACK_ONBOARDING.md` |
| 当前交接：改了什么、证据在哪、下一步候选 | `docs/records/HANDOFF_2026-12-14.md`（最新补充见 §0.9；参考图压缩见 §0.8；#18 浏览器待验历史见 §0.7；#233 取消与固定报价记录见后续历史章节）；旧交接按各自日期作历史记录，阶段 5.x / 本地环境仍看 `HANDOFF_2026-11-13.md` |
| 数据库架构、迁移、角色权限、DB 验收细节 | `docs/records/DB_SETUP.md` |
| 阶段 6 账户中心与账本契约 | `docs/records/PHASE6_ACCOUNT_CENTER_PRODUCT_DESIGN.md` |
| 认证/威胁模型/Provider 契约/路由/状态机等阶段设计稿 | `docs/records/PHASE*.md` |
| 阶段 1–4 验收索引 | `docs/records/PHASE1-4_ACCEPTANCE_INDEX.md` |
| Git 分支、提交、子模块工作流 | `GIT_WORKFLOW.md` |
| 每天做了什么、当时的决策 | `.workbuddy/memory/YYYY-MM-DD.md`（只追加） |
| 真实数据库验收的机器报告 | `.workbuddy/database-acceptance-*.json` |
| 子模块版本修正补丁 | `patches/0001~0003`，由 `npm run patch:submodules` 重放 |
| 测试 | `tests/`，`npm test` |

**读法建议**：不要从头读总体计划。先看它的 `10.4 当前状态与下一步` 和文末 `阶段状态速查` 表，再按需回跳对应阶段章节。

---

## 3. 新 AI 会话的启动阅读顺序

按这个顺序读，不要一开始就翻代码：

1. 根目录 `AGENTS.md`（硬约束）
2. 本文档（现状 + 地图）
3. `docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md` 的 §10.4 与阶段状态速查表
4. `docs/records/HANDOFF_2026-12-14.md`（#233 当前交接；阶段 5.x 与本地环境细节回看 `HANDOFF_2026-11-13.md`）
5. 当前要动的那个阶段的 `docs/records/PHASE*.md`
6. 涉及数据库时加读 `docs/records/DB_SETUP.md`

---

## 4. 工作方式约束（必须遵守）

- **单步推进**：一次只做一个可独立验证的小步骤，做完停下等用户确认，不要连着改多个阶段。
- **文档同步**：每步完成后同步更新——总体实施计划、对应阶段设计稿、`HANDOFF_*.md`、`.workbuddy/memory/YYYY-MM-DD.md`。历史状态要保留并标注“已被取代”，不能直接删改历史结论。
- **不夸大完成度**：离线 `node --test` 通过 ≠ 真实 PostgreSQL 验收通过；内存替身 ≠ 真实持久化。真实 DB 结论只能引用 `.workbuddy/database-acceptance-*.json` 的 `status`。
- **不擅自扩大权限**：不得为了“让验收通过”而放宽 Web/Worker/cleanup 的表级或列级授权。
- **不引入未批准的东西**：真实 Provider 凭据、预算、云服务、生产部署平台/地域、支付渠道，都必须先取得用户明确批准。
- **不创建根目录 `.env`**：启动器见到 `.env`、`.env.local`、`.env.development`、`.env.development.local` 会直接拒绝启动（见第 6 节）。
- **写 API 仍关闭**：Provider 配置写 API、真实余额/计费 UI 在对应门禁通过前不得开放。

---

## 5. 新电脑环境搭建

### 5.1 前置

- **Node 22**（本机验证版本 v22.22.2）
- **PostgreSQL**，监听 `127.0.0.1:5433`，需有一个具备 `CREATEDB`/`CREATEROLE` 的 `postgres` 管理连接
- Git

### 5.2 拉代码与安装

```bash
git clone https://github.com/leafGGB/PaintTrack-AI.git
cd PaintTrack-AI
npm run setup
```

`npm run setup` 等价于：拉取并初始化子模块 → 重放子模块补丁 → `npm install` → 构建 4 个工作区包。**用这一条命令，不要手工只跑 `npm install`**，否则子模块版本修正不会应用，启动会报依赖错误。

### 5.3 启动开发环境

```bash
LOCAL_DATABASE_ADMIN_URL="postgresql://postgres:你的密码@127.0.0.1:5433/postgres" npm run dev
```

启动器会：校验管理连接必须是 loopback:5433 且库名为 `postgres` → 建固定库与四个角色 → 跑迁移 → 以独立环境启动 Next、Worker 等进程。

- 密码含特殊字符要百分号编码（`@` → `%40`）。
- 缺少该变量会在探测环境文件和加载 pg 之前就失败（`LOCAL_DATABASE_ADMIN_URL_REQUIRED`），这是 fail-closed 设计，不是 bug。
- 本地合成图片/视频测试：在原启动 CMD 保留已有 `LOCAL_DATABASE_ADMIN_URL` 及历史库设置，停止原服务后执行 `npm run dev:mock`；该命令显式传 `--mock --worker`，统一准备Mock目录与执行Worker。普通 `npm run dev` 仍默认不启用Mock。启动状态应显示 `LOCAL_MODEL_SOURCE=mock` 和 `LOCAL_WORKER=enabled`，缺任一项先核对启动命令；不要用 `--fresh`，不要清历史或把凭据贴到聊天。
- 可选开关（按需加）：`PAINTTRACK_LOCAL_WORKER=1` 起 Worker、`PAINTTRACK_LOCAL_MOCK_ROUTING=1` 用本地 mock 模型路由（保留兼容）、`PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 起资产清理进程、`PAINTTRACK_LOCAL_DATABASE=<库名>` 复用历史库。

### 5.4 不在 Git 里、必须单独带走的东西

| 东西 | 位置 | 不带走的后果 |
|---|---|---|
| 本地数据库内容 | 库 `pt_local_auth_000000000000` | 账号、会话、任务、资产元数据全丢 |
| 四个数据库角色 | `pt_local_{migrate,runtime,worker,cleanup}_000000000000` | 库在但连不上 |
| MFA 加密密钥 | `.local-state/mfa-encryption.key` | 启用过 MFA 就会解不开 TOTP，管理员被锁死 |
| 本地资产文件 | `.local-assets/` | 已归档的图片/视频对象丢失 |
| `node_modules` | 各目录 | 重新 `npm install` 即可，无需带走 |

要迁移旧数据：

```bash
# 旧机器
pg_dump -h 127.0.0.1 -p 5433 -U postgres -Fc pt_local_auth_000000000000 > painttrack_local.dump
# 新机器（先按 5.3 让启动器建好库与角色，再恢复数据）
pg_restore -h 127.0.0.1 -p 5433 -U postgres -d pt_local_auth_000000000000 --no-owner painttrack_local.dump
```

只想继续写代码、不需要旧数据的话，**不用迁移**，直接在新机器注册新账号即可。

### 5.5 清理验收库与孤儿角色

`npm run test:db:local` 每跑一轮会新建一个 `pt_acceptance_<后缀>` 库和 7 个配套角色（5 个后缀角色 + 2 个由库名 md5 派生的 NOLOGIN owner 角色）。库和角色都**默认保留**作为证据，需要清理时逐个点名：

```bash
# 1) 删库 + 该库的 7 个角色。库名必须严格匹配 pt_acceptance_<后缀>，手输角色名无效。
#    有活动连接会跳过该库；先 DROP DATABASE 再 DROP ROLE（owner 角色拥有库内对象）。
LOCAL_DATABASE_ADMIN_URL="postgresql://postgres@127.0.0.1:5433/postgres" \
  node scripts/cleanup-acceptance-databases.js --database pt_acceptance_mwu8i6sp_4d9530

# 2) 只清"库早就删了、owner 角色还在"的孤儿（必须给 16 位小写十六进制哈希）：
LOCAL_DATABASE_ADMIN_URL="postgresql://postgres@127.0.0.1:5433/postgres" \
  node scripts/cleanup-acceptance-databases.js --owner-role 10d245bd1f95dc1d
```

删之前先备份（脚本不备份，删了不可恢复）：

```bash
pg_dump -h 127.0.0.1 -p 5433 -U postgres -Fc pt_acceptance_<后缀> > pt_acceptance_<后缀>.dump
pg_restore --list pt_acceptance_<后缀>.dump | grep -c 'TABLE DATA'   # 确认可读，再删
```

`--owner-role` 有两条硬前置：该哈希不能对应任何现存库（否则整组跳过，标 `kept_in_use_by_live_database`），角色必须 `owns=0` 且无双向成员关系（否则标 `kept_dependencies`）。**不会**碰 `pt_local_auth_*`、`painttrack_dev`、`painttrack_test`——它们不在白名单内。

---

## 6. 常见坑

1. **不要新建根目录 `.env`**
   启动器主动拒绝 `.env`、`.env.local`、`.env.development`、`.env.development.local` 四类文件。需要配置就用命令行内联环境变量（见 5.3）。仓库里的 `.env.example` 只是字段说明，**不是**让你复制成 `.env`。

2. **子模块显示 dirty 是正常的**
   `packages/Open-AI-Design-Agent`、`Open-Poe-AI`、`Vibe-Workflow` 的 `package.json` 改动来自 `patches/` 补丁，是设计预期。这三个子模块指向**上游作者仓库**（你没有写权限），且处于 detached HEAD，不要试图把它们提交推送回去。正确做法是改补丁文件，再跑 `npm run patch:submodules`。

3. **推送报代理错误不一定是凭据失效**
   仓库级配置把 GitHub 指向了 `127.0.0.1:7890`。该代理没启动时 `git push` 会报连接失败，先确认代理是否在跑。

4. **`.local-state/` 不能删**
   删掉等于重新生成 MFA 密钥，库里已加密的 TOTP 密文将永久无法解密（恢复码只存哈希，没有 UI 可以恢复）。`--prune` 也刻意不匹配这个目录。

5. **测试证据要分层看**
   `npm test` 是离线单元/门禁测试；真实数据库结论看 `.workbuddy/database-acceptance-*.json` 里的 `status` 字段。两者不能互相替代。

6. **本地历史库堆积**
   `node scripts/local-registration.js --prune` 默认 dry-run，只列不删；加 `--yes` 才真正删除。固定默认库永远保留。

7. **Windows 换行符会让测试挂 1 项**
   这台机器的 PortableGit 在系统级设置了 `core.autocrlf=true`。`git checkout` / `git clone` 会把 `drizzle/*.sql` 从 LF 转成 CRLF，而 `tests/databaseLifecycle.test.js` 对 `0000_initial.sql`、`0001_generation_tasks.sql`、`0002_assets.sql` 做**原始字节** sha256 校验，于是报「最新 snapshot 与两个 schema 完整一致，历史迁移未被改写」失败，症状是一串 64 位十六进制哈希对不上。
   仓库已用 `.gitattributes`（`*.sql text eol=lf`）钉死 LF 来防复发；若仍然遇到，直接转回 LF：

   ```bash
   for f in drizzle/*.sql; do tr -d '\r' < "$f" > "$f.lftmp" && mv "$f.lftmp" "$f"; done
   ```

   这是环境问题，**不是迁移文件被改坏**，不要去修改哈希常量或测试断言。

---

## 7. 快速自检

接手时跑这几条，确认环境与代码状态：

```bash
git status --short                    # 应只有三个子模块的 M
npm run patch:submodules:check        # 期望「全部子模块补丁已就绪」，exit 0
npm test                              # 当前回归基线 723 项 / 0 failed（资源受限时串行）
npm run db:migrate:check              # Drizzle 迁移一致性
node scripts/local-registration.js --prune   # dry-run 列出历史本地库
```

---

## 8. 一句话交接

> **2026-12-24 当前交接：**#87 工作流 UI 改版定向离线 87/87；新版隔离生产构建已获授权，但因 Windows 提交内存余量不足停在预检。#86 构建与登录只读烟测仅为改版前证据；已有运行详情正例仍未验。唯一当前卡见 [总体计划 §10.4](PAINTTRACK_DEVELOPMENT_PROCESS.md#phase9-web-first)。
>
> **历史交接（2026-12-23，已由上条取代）：**#80 固定模板工作流 POST 写链已通过定向离线回归；#81 新增 owner 隔离运行状态/结果 GET，`workflowRunQuery.test.js` 与 `workflowRunDetailHttp.test.js` 合计 10/10。详情只在 run 输出、任务归档结果和当前可读图片资产一致时给本地内容地址；未知与跨 owner run 统一 404。此证据来自离线替身和源码断言，不含真实 PostgreSQL、正式 Next 或登录浏览器；阶段 10 仍未整体完成，Studio 提交—查询—结果闭环待后续单独接续。

> **历史执行卡 #121（S3+S4+S5：提交真正读目录）：**按设计稿 §7 收尾，**产品代码 4 处改动**：①`lib/server/tasks/taskHttp.js` 的 `createRoutedTaskHandler` 支持 `catalogFactory({ pool })`（固定目录仍复用一个解析器；`catalog`/`catalogFactory` 二选一，都不给立刻 `TypeError`），路由码白名单补 `CATALOG_UNAVAILABLE`；②`app/api/tasks/route.js` 只加第 4 分支接 DB 目录，其余三分支逐字未动（回滚=删这一处）；③`lib/server/tasks/modelCatalogDb.js` 把 `pool.query` 失败包成 `ModelRouteError('CATALOG_UNAVAILABLE', 503)` 并把原错误挂 `cause`——「目录查不动」与「目录里没这个模型」必须分开；④新增 `lib/server/worker/snapshotProviderSelector.js`，`runWorkerCli` 从「`PAINTTRACK_LOCAL_MOCK_ROUTING=1` 才注入」改成**始终注入**，历史 `route_snapshot IS NULL` 任务不经选择器、仍走 `options.provider`。**两个真库才暴露的缺陷**：投影列重名被 pg 静默覆盖（`lm.enabled` ← `pi.enabled`）导致条目 `enabled=false` → 409；`credential_version` 默认 0 → 快照组装 503。已修，并补一条**按 pg 合并规则算列键、断言不重名**的结构性测试（此前 11 例全绿是因为夹具字段照代码手抄）。**证据**：`1835740b-…`（浏览器 201→succeeded）、`ed6b180c-…`（纯 HTTP）、禁用模型 409 `MODEL_UNAVAILABLE`、历史 NULL 任务 `c76cb5af-…` succeeded、`has_column_privilege` 正负例 `GRANTS_OK`、全量 **1564 tests / 1562 pass / 0 fail / 2 skipped**、`TASK_ROUTE_REJECTED` 计数 0。**未做**：`accept-database-local.js` 授权自动断言、收费路径回归、真实 Provider、生产库。

> **2026-12-07 #120（提交读目录：设计 + 前三片）：**先立设计再动手——`docs/records/PHASE9_DB_CATALOG_ROUTING_DESIGN.md`（含 D1–D6 决策、模块契约、权限白名单、S0–S5 顺序与逐片判据、风险与回滚）。**查出的真正阻断是权限层**：`grantWebRuntimePermissions` 对 `provider_instances`/`provider_models`/`model_provider_bindings` **零列**授权、`generation_tasks` 的 `INSERT` **不含** `logical_model_pk/route_snapshot*`；而 `grantWorkerRuntimePermissions` 早已有这三张表的列级 SELECT。**S0**：`lib/server/modelCatalog.js` 的 `list()` 把 `null` 与 `undefined` 同等视为不过滤（修 `/api/catalog/models` 无参 503）。**S1**：新增 `lib/server/tasks/modelCatalogDb.js`——单条参数化 SQL 四表 LEFT JOIN、`bindings` 按 `priority` 排序、`providerModel.adapterVersion` 从 `capabilities.adapterVersion` 派生（缺则解析器抛 `MODEL_ROUTE_INVALID` 503，**不硬编码假版本**）、禁用模型仍返回 `enabled=false`、未绑定返回 `bindings: []`、返回前 `structuredClone`；测试把 DTO 直接喂真解析器断言快照字段（形状同源只由消费者判定）。**S2**：Web 补 `provider_instances(id,enabled,adapter_type,config_version,credential_version)`、`provider_models(id,provider_instance_id,upstream_model_name,media_type,operation_profile,capabilities,request_mapping_version,response_mapping_version,validation_state,enabled)`、`model_provider_bindings(id,logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)` 列级读 + `INSERT(ROUTE_SNAPSHOT_COLUMNS)`；快照列集抽成**单一常量**并同批收敛收费路径与 `scripts/local-registration.js` 的 `grantLocalSnapshotInsert`（此前三处各写一份）；播种行补 `capabilities.adapterVersion="1"`；`accept-database-local.js` 里 Web 两条**刻意负例**精确翻 true 并改写注释，其余负例（`base_url`/`credential_ref`/`parameter_mapping`、三表表级 SELECT）原样保留。**测试**：`modelCatalog` + `modelCatalogDb` **17 例**、`webCatalogRouteGrants` **5 例**（含负例与授权语句条数锁定 21 条）全过。**未开工且必须同轮**：S3 `route.js` 第 4 分支接线 + S4 Worker 按 `route_snapshot.adapterType` 选适配器；**隔离验收本轮未跑**（与 S3 同批跑一次）。⇒ **「提交读目录」在系统里仍不成立，设计稿 + S1 不等于能力已交付。**
>
> **2026-12-07 #119（数据库目录播种）：**把本机 mock 适配器写成一条**真实的目录链路**（`provider_instances` slug `local-mock-dev`、`adapter_type='mock'`、`base_url` 为不可达占位；`provider_models` `verified/enabled`，`capabilities={"operations":["image.generate"],"qualityTiers":["1k"]}`；`model_provider_bindings` 唯一 `is_primary+enabled`；`logical_models.local-mock-image` 置 `enabled=true`），`model_catalog_public` **0 → 1 行**。重启时**不带** `PAINTTRACK_LOCAL_MOCK_ROUTING`（只留 Worker + 常驻清理），启动日志 `LOCAL_MODEL_SOURCE=database`。**事实一**：`/api/catalog/models?media=image` 200 / 1 个模型，`?media=video` 200 / 0 个；Studio 渲染出 `Synthetic Image fixture (Mock)` + `Local Mock-Image` + `1:1`/`1K`/`绘制`/`生成`，`input[type=file]` = 0（目录未声明 `image.edit`）。**事实二**：点「生成」，`POST /api/tasks` 回 201，新任务 `514db2f4-d2e2-4397-89ca-342c8d9fc07e` `queued → succeeded`（`03:12:14.747Z → 03:12:15.306Z`，**559 ms**），`result.provider=mock-provider`，资产 `db5da295-…` 68 B / `expires_at=2026-12-14T03:12:15.291Z`，UI「Image Studio - 生成完成」（截图 `doc/studio-t2i-dbcatalog-2026-12-07.png`）；另用**纯 HTTP 无浏览器**按 `{taskType,payload}` 提交 `image.generate` 也 201 → succeeded（`de539831-…`）。**事实三（最关键）**：两条新任务都是 `route_snapshot IS NULL`、`logical_model_pk IS NULL` ⇒ 走 `createTasksHandler()` 旧路径，不解析绑定、不写快照、不校验模型；Worker 靠 `taskQueue.js:165` 的 `MOCK_SCOPE`（`route_snapshot IS NULL OR adapterType='mock'`）放行。**全仓 `getLogicalModel` 只有 `localMockCatalog`/`localImageTrialProfile`/`localVideoTrialProfile` 三个实现，没有任何 DB 版目录读取器** ⇒ 播种只让 UI 看起来对，产品级「提交 → 路由解析 → 领取」链路尚未存在。**事实四**：把 DB 行 `supported_operations` 改成含 `image.edit`（改库不改代码、不拦响应）→ `input[type=file]` **0 → 1**（`accept=image/png,image/jpeg,image/webp`），同刻提交 `image.edit` 回 **400 `UNSUPPORTED_TASK_TYPE`**，证据层级高于 #118 的 CDP 注入；该声明已 `--off` 撤销（截图 `doc/studio-dbcatalog-imageedit-2026-12-07.png`）。**事实五**：目录非空后无参 `/api/catalog/models` 仍 503，坐实是 `parseMediaFilter` 的 `null`/`undefined` 语义缺陷而非数据问题，仍登记未修。**假绿教训**：首版脚本按「列表里出现 succeeded」判定，把 #118 遗留的 `e87ea107-…` 当成本次结果（被 `tasks_last_25min=0` 揭穿）；且主按钮「绘制」会打开 Sketchpad 浮层、不建任务，真提交按钮是「生成」；判据已改为「只认提交前不存在的 id」+ 挂钩 POST 响应。**数据痕迹未清**：访客账号 +2 任务 +2 资产（各 68 B），全库 `generation_tasks` 21 行 / `assets` 22 行，无 `running`/`submitting` 遗留；目录播种行保留（可 `--revert`）。**未验证**：DB 目录路由解析器（不存在）、受控档 `image.edit` 全链、价格版本与 `0044`、生产库与云存储、跨 7 天自然到期、移动端无障碍。产品代码与测试 **0 改动**。
>
> **2026-12-07 #118：**开 mock 路由 + Worker 后复测 Studio，**#117 的「目录为空」已消除、文生图端到端跑通，但参考图槽位依然不出现**。重启前核过 `generation_tasks` 18 行全 `succeeded`、`assets` 待清理 0（避免造 `unknown` 冻结态），旧进程按子→父顺序停（`10968` cleanup → `35080` worker → `37120` next dev → `34956` 启动器）。启动日志三项同时生效：`LOCAL_MODEL_SOURCE=mock`、`LOCAL_WORKER=enabled`、`LOCAL_ASSET_CLEANUP_ENABLED`。**事实一**：`/api/catalog/models` 三种查询均 200 且各 1 个模型（`?media=image → local-mock-image ops=["image.generate"]`、`?media=video → local-mock-video`、无参 → 1 个，故 #117 的 503 在 mock 分支不出现），UI 从「目录为空」变为可选模型 + `1:1` + `1K` + 「生成」（截图 `doc/studio-catalog-mock-2026-12-07.png`）；**但 `input[type="file"]` 仍 0** —— mock 目录只声明 `image.generate`，`supportsImageEdit` 依旧 false。**事实二**：页面输入提示词点「生成」，任务 `e87ea107-b594-4941-90bb-d725d69c758d` `queued → succeeded`，Worker `LOCAL_TASK_PHASE … archive_start → archive_done(68 bytes) → row_lock_done → commit_done` 共 78 ms，`resultUrl=/api/assets/3d504cad-…/content`，资产 68 B、`expires_at=2026-12-14T02:46:11.729Z`（归档 + 7 天），UI「生成完成 / 您的结果已就绪」（截图 `doc/studio-t2i-mock-2026-12-07.png`）。**事实三（受控实验）**：以 CDP `Fetch.enable` 拦截 `/api/catalog/models`，注入 `operations=["image.generate","image.edit"]` 的合成模型（不改代码、不改库）→ `input[type=file]` 由 **0 → 1**（`accept=image/png,image/jpeg,image/webp`）、出现「＋ 参考图」；`DOM.setFileInputFiles` 上传 70 B PNG 后槽位变缩略图 + 移除按钮，`assets` 新增 `7ff2ea51-…`（70 B、`ready`、**`expires_at=null`**）；点「生成」服务端回 **`UNSUPPORTED_TASK_TYPE`**（`SUPPORTED_TASK_TYPES` 仅两种）（截图 `doc/studio-imageedit-slot-2026-12-07.png`）。**结论**：`image.edit` 是四层门且顺序不可跳——①目录声明 ②提交白名单（仅受控宿主 `extraTaskTypes` 注入）③目录与路由能力位同源 ④受控档只能跑 `pt_local_auth_ci_<12hex>` 库、端口 5433，且 `conflictingEnvironment` 禁止与 mock 路由/Worker/清理并存 ⇒ **现有开发实例验不了受控档的 `image.edit`**。**证据边界**：事实三是客户端分支证明（合成契约响应），不证明服务端会返回该模型，也不证明上游收得下参考图。**数据痕迹未清**：取证账号 `catalog-visitor@example.test` 现有 1 任务 + 2 资产（68 B / 70 B），全库 `assets` 20 行、`generation_tasks` 19 行全 `succeeded`。**未验证**：真实 DB 目录播种后的 UI 形态、隔离 CI 库的 `image.edit` 全链、价格版本与 `0044`、生产库与真实云存储、`GET /api/assets` 无参回 400 `INVALID_MEDIA_FILTER`（探针撞到，未判是否与 #117 的 503 同类）。本卡产品代码与测试 **0 改动**，只新增仓库外夹具 `db-backup/shoot-studio-t2i.js` 与 `shoot-studio-imageedit-slot.js`。
>
> **2026-12-07 #117：**取证「普通用户打开 Studio 看到什么」，**结论推翻了上一步的假设**。原判断是「参考图上传已就绪、只差 `image.edit` 白名单」，实测发现**整个图片目录对普通用户是空的**：runtime 角色查 `model_catalog_public` 返回 **0 行**。不是权限问题（runtime 对该视图有 SELECT），而是视图条件不满足——开发库 `logical_models` 只有 `local-mock-image`（`ops=["image.generate"]`）和 `local-mock-video`（`ops=["video.generate"]`）两行，**都是 `enabled=false`、绑定数 0**，视图要求的「`enabled` + `is_primary` + `verified` + 各层 `enabled`」一条都不满足；**库里没有任何模型声明 `image.edit`**。CDP 以普通用户登录目击一致：`?media=image` / `?media=video` 均 200 但 `modelCount=0`，页面显示「图片模型目录为空，暂无文生图模型。`NO_IMAGE_TASK_MODEL`」，`input[type="file"]` 为 **0**，「参考图/上传/拖拽/图生图」关键词全未命中（截图 `doc/studio-catalog-empty-2026-12-07.png`）。**顺带纠正我自己的过时笔记**：「最大产品缺口是没有参考图上传入口」是假的——`POST /api/assets`（`assetUploadHttp`，含魔数判定/大小上限/限流）、运行时 `GRANT INSERT(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at) ON assets`、前端 `ImageStudio.jsx:1397` 的 `uploadAsset()`、`createImageTask({imageAssetId})` 全都在，隔离验收 `database-acceptance-mx8tjy0j_48d5d0.json` 263 passed / 0 failed。**关键推论：参考图入口不是被藏起来，而是无从出现**——它由 `supportsImageEdit`（= 目录 DTO `operations.includes('image.edit')`，`taskClient.js:200`）驱动，目录为空则没有模型可选、自然没有该入口。所以「图生图只差白名单」的前提不成立，白名单前面还有一座山：**目录里得有模型**。**附带发现一个真缺陷**：不带 `media` 参数的 `/api/catalog/models` **恒 503**（错误码 `CATALOG_UNAVAILABLE`）。根因是语义错位——`parseMediaFilter()` 无参数返回 `null` 表示「不过滤」，而 `createModelCatalogService.list()` 只把 **`undefined`** 当不过滤，于是 `mediaType !== undefined && !MEDIA_TYPES.includes(null)` 成立 → 抛 `TypeError` → 被 handler 的 catch 一律归为 503。离线三组复现：`undefined → OK`、`null → THROW TypeError`、`'image' → OK`。**当前 UI 不受影响**（`taskClient.js:14-15` 只用带 `media` 的路径），但这是对外契约缺陷，会把「参数语义错误」伪装成「数据库不可用」；**本卡不改代码，只登记**，修法涉及 400/503 语义应与「目录播种」一并决策。本卡产品代码与测试 **0 改动**。

> **2026-12-07 #116：**资产清理**接成常驻**（不再是"写好了但没人调用"）。`PAINTTRACK_LOCAL_ASSET_CLEANUP=1` 重启启动器，子进程由 `createCleanupEnvironment(cleanupUrl, …)` 直接拿到当轮口令 —— 所以"口令不落盘导致外部命令接不上"只对计划任务成立，走启动器不是问题。开之前查了三段领取 SQL 都有 `FOR UPDATE SKIP LOCKED`（`assetPurge.js:142` / `orphanReclaim.js:130` / `0045:58`），重入不会重复删同行；又查了 `generation_tasks` 18 行全 `succeeded`，重启不会造 `unknown`。实测 6 轮，间隔 60.16/60.00/60.00 秒，四段每轮到达，`asset_cleanup_error=0`。**关键观测坑：`asset_cleanup_start` 只打印一次**（进循环前），按它计数会误判"常驻没生效"，要数 `asset_cleanup`。端到端用自造探针（`status='deleted'`、键族合规 `users/<owner>/assets/<uuid>`、`randomBytes(1024)`）：`deleted_at=02:16:46.668Z` → `02:17:38.836Z` 认领 `claimed=1 purged=1 failed=0` → 文件 GONE → `purged_at=02:17:38.844Z`、`purge_attempts=1`、`last_purge_error=NULL`，**52 秒**。痕迹已清（探针行删、`assets` 回 18、`pending=0`），产品代码本卡 0 改动。**仍未验证：这不是部署**（无开机自启/计划任务，启动器停则清理停）、保留期仍是默认 0 小时（一删即销毁）、时间维度（到期全靠手工拨）、生产库与真实云对象存储、「到期自动回收」段常驻下 `claimed=0`。

> **2026-12-07 #115：**第一次**真实**清理（非 dry-run）。顺序是硬的：**先备份 → 再清演示数据 → 最后真跑**。备份 `db-backup/out/assets-backup-20261207T100804/`（保留原键结构 + `MANIFEST.sha256`；`0719cab8-…` 68 B / `9cec1555-…` 6 031 646 B，共 5.8 MB，清理后 `sha256sum -c` 两份 OK）。清演示数据：`auth_sessions 2 → task_input_assets 0 → generation_tasks 2 → assets 2 → users 1`，删前断言该账号无账本/报价行（账本行不可删，语句级触发器 42501），有则整轮回滚。真跑：四段 `到期 0 / 过期回收 0 / 宽限段 claimed 3 purged 3 / 孤儿 0`，`postCheck = deleted_rows 3, purged 3, with_error 0`，行终态 `purged_at` 有值、`purge_attempts=1`、`last_purge_error=NULL`。**三个对象键 `ls` 全部 GONE**；其中 `527f4df2-…` 的对象清理前就不存在，CLI 照样标 purged —— 实测了「`deleteObject` 对 ENOENT 返回 false 视为幂等成功」。紧接第二轮 `--apply` 四段全 `claimed=0` → 队列真空。同目录另 5 个文件核实为 `status='ready'` 有效资产未被误删；runtime 角色复核 `admin12@wms.com` 历史 **8 条、可用 8 条**。**仍未验证：时间维度（手工拨 `expires_at`，不是真等 7 天）、常驻模式与计划任务都未部署（本机现在没有任何东西会自动清理）、生产库与真实云对象存储。** 当前任务与授权以总体计划 §10.4 当前执行卡为准。
>
> **2026-12-07 #114：**cleanup CLI 第一次在开发库真跑（`--dry-run`）。此前一直卡在「cleanup 口令不落盘」——启动器每轮 `randomBytes(32)` 现生成并 `ALTER ROLE`。解决方式：仓库外夹具 `db-backup/cleanup-dry-run.js` 用 admin 连接现生成口令、拼 URL、喂给**真 CLI 子进程**，口令只在内存。实测 `current_user=pt_local_cleanup_000000000000`、`is_super=false`、可读 `assets` 20 行；`UPDATE assets SET status='ready' WHERE false` → **42501**（证明没被 admin 超级权限掩盖）。「预览不写库」用数据证明而不是靠读代码：dry-run 前后 `assets` 全表指纹一致（`rows=20`、`digest=52fa9a66…`）。四段全部到达：到期 0 / 过期回收 2（演示夹具）/ 宽限 3（历史用户删除行）/ 孤儿 0。**顺带修掉一个真缺陷**：`scripts/asset-cleanup.js` 的 `await client.connect()` 借出池连接后**从未 `release()`**，池是 `max:1`，于是后续每条 `pool.query` 都拿不到连接，3 秒后 `connectionTimeoutMillis` 抛一个**无 SQLSTATE 的普通 `Error`**，CLI 只能回显 `code:"Error"`（看着像连不上库）。14 项单测全部漏过，因为 `fakeClient.connect()` 返回 `this`（没有 `release`）且 fake 的 `query` 永远可用，正好绕过这一类问题——已改成返回独立 `{ release }` 借出物并断言 `state.released`。定向测试 14/14 + 启动器 23/23 pass，eslint 0 error。**没有任何物理对象被删除**（`unlink` 与 `purged_at` 写回仍未发生），常驻模式与生产库未验；演示资产 `demo-expiry/<id>` 不符合 owner 键族，被判 `verify:key_owner_mismatch` 使 CLI `exit 1`，清理演示数据前退出码不可信。当前任务与授权以总体计划 §10.4 当前执行卡为准。
>
> **2026-12-07 #113：**开发库里造了独立演示账号（`studio-expiry-demo@example.test`，密码用项目 `hashPassword` 生成，未改任何真实账号），把两条资产推到过期后**真实调用** `expire_ready_assets()` 软删，再以 `SET ROLE pt_local_runtime_000000000000` 执行生产查询——结果该条 `assetAvailable=false` 仍在历史、其余 7 条可用、用户主动删除的仍不出现，并首次实测 `expires_at <= deleted_at` 成立。浏览器侧用零依赖 CDP 脚本（`db-backup/shoot-studio-expired.js`）登录后打开 `/studio`，**等 DOM 真的出现「结果已过期」文本**才截图，落盘 `doc/studio-expired-placeholder-2026-12-07.png`：两张卡片显示占位、提示词与模型标签保留、无任何操作入口。验收期间被软删的真实资产已还原（该账号历史 8 条、不可用 0 条）。**仍未运行 cleanup CLI（物理对象一个都没删）、未触碰生产库**；截图上「图片模型目录为空 NO_IMAGE_TASK_MODEL」是开发库未启用图片模型的独立现状，与占位无关。当前任务与授权以总体计划 §10.4 当前执行卡为准。

> **2026-12-07 #112：**固定开发库 `pt_local_auth_000000000000` 已从 `41` 行迁到 `46` 行——`0042`–`0046` 全部 apply（其中 `0046` 超出原 `0042`–`0045` 授权范围，已在开工前告知并获同意）。迁移前用 `pg_dump -Fc` 备份 **242 060 字节**、sha256 `1f755a3d…`，落在仓库外 `Hub\PaintTrack\db-backup\out\`。实测 `assets.expires_at`、`expire_ready_assets()`、`task_input_assets`、`0046` 的 bucket 约束全部就位；13 项**列级**权限探针全过（含「cleanup 不可直接改 `assets.status`」这条负例）。执行方式是用启动器（`node --env-file=… scripts/local-registration.js`，等价 `npm run dev` 且未加 `--fresh`），因为迁移密码每轮由启动器现生成、不落盘，硬编 SQL 会让 drizzle journal 漏记账。**仍未运行 cleanup CLI、仍无浏览器目击、迁移未触及任何生产库**；顺带查清「建任务即预扣」在生产侧尚未接线（`createTask` 不调 `credit_reserve_task`，所以 runtime 没有该 EXECUTE 与现状一致）。当前任务与授权以总体计划 §10.4 当前执行卡为准。

> **2026-12-05 #111：**结果过期后不再从 Studio 画廊静默消失，而是留一条「结果已过期，无法预览或下载」占位（不渲染媒体、不给预览/下载/删除入口）。服务端把可用性投影为 `assetAvailable`，只保留「到期被 cleanup 软删」的行，用户主动删除仍从历史消失。全量 `npm test` 1535 项 1533 passed / 0 failed / 2 skipped；**已补一次性隔离 PostgreSQL 验收并通过**（`tests/fixtures/studio-history-postgres.cjs`，报告 `database-acceptance-mxa8gm6c_0bfc6c.json`，4 个新增子项全过、0 failed：runtime 角色可查、真实到期软删产生 `expires_at <= deleted_at`、过期占位 `assetAvailable=false`、用户删除不出墓碑）；**仍无浏览器目击**，且依赖 `0045` 的 `expires_at`（开发库仍在 `0041`，该查询在开发库不可执行）。开发库迁移仍被审批拦截。当前任务与授权以总体计划 §10.4 当前执行卡为准。

服务端骨架与账本链（0024–0031）已通过真实隔离库验收，HTTP 收费提交的金额由数据库复算；独立本地结算宿主和用户账户余额/账单读取已完成对应验证。**当前不能宣称可对外收费或完整 SaaS 可运营**：`PAINTTRACK_CHARGED_SUBMISSION` 默认关闭，生产可信目录未接入，支付/充值/赠送未完成。阶段 8 的**十个模块已全部接真实只读**（总览、users、models/providers/pricing/analytics/tasks/billing/audit/settings），`AdminPendingPage` 无生产路由可达；唯一既有后台写操作为逻辑模型启停。unknown 核查备注切片已通过隔离 PostgreSQL 与本机 Chrome/MFA 交互验收，截图视觉检查按用户决定跳过；`taskActions=false`、`writesAvailable=false`。个人自用阶段审计留存自动化、归档、法律保全、账户删除批处理与备份删除重放暂缓，详见总体计划 §10.4 与阶段 8 设计稿 §10.2。阶段 9 单条本机受控 Mock 图片桌面流程已目击提交、结果、下载及刷新后历史保留；My Assets 图片/视频卡片已分别对齐 Image Studio/Video Studio 并通过 25 项定向回归。Studio 生成卡片与 Assets 移动操作现已共用 `CardActionMenu`，资产/确认流程定向回归 32/32；菜单宽度收紧至 188px、选项行高 32px；定位与宽高由结果卡片和视口约束，窄卡变两列图标布局，窗口尺寸/缩放变化会重算，用户已确认效果可用。Video Studio 公共任务 API 目前仅支持文生视频；`createVideoTask` 对 I2V/V2V 模式和参考媒体字段在请求前明确拒绝，相关任务客户端回归 52/52。I2V/V2V 输入契约 `docs/records/PHASE9_VIDEO_TASK_INPUT_CONTRACT_DESIGN.md` 的四项产品决策已确认：I2V 单张起始图、V2V 单条源视频、两者 prompt 必填、私有 assetId 引用并在任务终态前保留、单一 Provider/profile 仅做本地 fake HTTP 验证、未定价/无可信媒体元数据前关闭且不收费。当前提交 API 仍拒绝 `video.generate_from_image` 和 `video.edit`；离线回归已补。执行卡 #84 已把这套引用接到代码上（#85 完成隔离库并发验收，#86 补齐参数契约）：`taskInputAssets` 模块负责排序加锁（`ORDER BY id` + `FOR SHARE`）、写引用、终态释放与 Worker 按 `task_id + input_role` 读取；提交只在**确实新建任务**时建立引用（幂等重放不重新校验素材，否则用户删图后重试会拿到「素材不可用」）；软删除把触发器的 `P0001` 沿 drizzle `cause` 链翻译成 `ASSET_IN_USE`/409；清理器的认领与积压统计都排除活跃引用；runtime/worker/cleanup 只拿到列级最小授权。**0043 已在一次性隔离 PostgreSQL 执行并通过并发验收**（全套 264 项检查 259 passed / 0 failed / 1 skipped；8 条断言证明持锁期间软删除阻塞、提交后被触发器 `P0001` 拒绝并翻译为 `ASSET_IN_USE`、清理不物理删除被引用对象、幂等重放不重复建引用；同时抓出并修复 Worker 缺 `contract_version` 列级 SELECT 的真实缺陷）。**开发库/生产库仍未执行 0043、既有角色未获授权**；I2V/V2V 任务类型仍关闭（未声明输入角色，带素材的提交直接 409）。当前卡 #86 已补齐**参数契约**（`VIDEO_INPUT_OPERATIONS`：封闭字段集、单素材、UUID、整秒时长；`tests/videoInputPayload.test.js` 9/9）并把路由参数校验从「对未实现 operation 静默放行」改为 `MODEL_PARAMETERS_UNSUPPORTED` 失败关闭（`image.edit`/I2V/V2V 都覆盖）。**新增实质阻断：**MyVigna 要求参考素材为**公网 HTTP(S) 直链**（私有存储需 ≥30 分钟签名链接），而 `fileObjectStore`/`memoryObjectStore` 只有 put/get/delete，没有任何签名能力——「Worker 读私有对象」只解决一半。需用户决策是否接受该暴露面；不接受则该分组上的 I2V/V2V 不可行。签名 URL 属新增对外暴露面，必须单独授权；计价模板（I2V/V2V 无 `pricingQuote` 支持）同样未就绪，两者闭环前不开放、不收费。**用户已决定图生视频暂缓、先做图生图**——图生图不需要公网出口：上游 `/v1/images/tasks/edits` 接受 base64 data URL 或 multipart 文件直传，请求体上限 20 MB。当前卡 #87 已打通图生图服务端契约与引用：`IMAGE_EDIT_KEYS` 封闭字段集、与文生图共用的输出参数校验、`TASK_TYPE_INPUT_ROLES['image.edit'] = ['source_image']`、引用只从 payload 派生（并拒绝外部另传，修掉「HTTP 层从不传 `inputAssets`、引用链一直空转」的缺口）、参考图 1.4 MB 上限（上游建议值；提交看 `size_bytes`，Worker 按真实字节复核）、路由要求 `capabilities.inputAssets` 含 `source_image` 才放行（防适配器忽略素材、静默降级成文生图）。设计记录见 `docs/records/PHASE9_IMAGE_EDIT_INPUT_CONTRACT.md`，离线回归 297/297。**`image.edit` 仍不在提交白名单、Worker 启动白名单也未开，图生图当前不可用**；图片尺寸维度已扩为「比例 × 1K/2K/4K + 自定义宽高」，计价当时新增按清晰度档的 `image_quality_quantity` 模板（#98 已废弃，改为按张的 `image_unit_quantity`；图片按张计费、文生图与图生图同价已确认），适配器 1536 上界放开到 4096。当前卡 #93 已落地 `tasks/edits` 离线适配器：`submit` 按 `taskType` 分流、参考图以 data URL 内联（请求形状已由上游文档确证：JSON + `images[].image_url`，值可为 data URL；`buildEditRequestBody` 仍是唯一改动点，用于换模型族时改 multipart / 去 `quality`）、缺图/超限/非法 MIME 全部在派发前拒绝、上游 5xx 对 edit 仍是未知提交；参考图字节由执行器 `loadSourceImage` 在建账本之前从对象存储读出（读不到就不创建供应商调用），适配器本身不碰数据库。新增 `tests/imageEditAdapter.test.js` 10/10、`tests/taskSourceImage.test.js` 6/6，并修掉 #87 遗留的 7 条 `acceptanceCleanup` 红；全量 **1469 tests / 1467 pass / 0 fail / 2 skipped**。当前卡 #94 已用「自研 MCP 工具 + 仓库内 `myvigna-api-guide.md`」双向取证，把两处推断改成事实并订正实现：请求形状确证为 JSON + `images[].image_url`（data URL 可用，multipart 只给普通 GPT 图片档，故适配器只能绑原生 GPT 档），参考图上限由 8 MiB 改为上游建议的 1.4 MB（原值是按 20 MB 请求体倒推的口径错误），轮询 URL 同时认 `poll_url` 与 `status_url`。**新暴露的硬约束：清晰度档由模型名决定——`-flare`/`-sunburst` 仅 1K、无超分，2K/4K 必须换带 `（4k）`/`（稳定）`/`（原生…）` 后缀的模型名**，当前卡 #95 已把「目录 operation + 能力位」做成可校验数据：真实档/合成档/mock 档均声明 `image.edit`、`inputAssets:['source_image']` 与 `qualityTiers`，档位由 `modelQualityTiers.qualityTiersForModelName` 按上游 §10 从模型名推导（认不出只给 1K；多声明比少声明危险），路由对缺声明、声明外档位与非法声明值一律 `MODEL_PARAMETERS_UNSUPPORTED`（生图与图生图同一规则）；Worker 图片探测载荷统一带 `qualityTier: '1k'`，宿主自检与启动探针共用一个常量。全量 **1477 tests / 1475 pass / 0 fail / 2 skipped**。当前卡 #96 已把 Studio 图片参数面板接到服务端契约：目录 DTO 暴露 `qualityTiers`（真实档由 `qualityTiersForModelName` 推导、与路由校验同源），面板只呈现声明过的档位并对未支持档位给出禁用与解释，`createImageTask` 必填 `qualityTier` 并按与服务端 `sizeForPreset` 同一规则算 `size`（自定义宽高走 256–4096 校验），此前「字段必填而前端不传即 400」的硬阻塞解除。当前卡 #97 把图生图的三处闸门（提交白名单、Worker `approvedTaskType`、领取 SQL 的 `routePayloadScope`）改为读同一个 `PAINTTRACK_TRIAL_OPERATION`，`image.edit` **不进全局白名单**、只在受控宿主注入 `extraTaskTypes`（否则生产免费路径会建出永远没人领的僵尸任务）；并**完成一次真实 `image.edit` 试跑**：`gpt-image-2.6-flare`、1 次提交 / 7 次查询 / 1 次下载，任务 `43e40253-…` succeeded，产出 `doc/trial-image-edit-2026-12-04.png`（1254×1254 PNG，参考图渐变与网格纹理完整保留、背景被替换为纯白，证明参考图真的生效）。**图生图对内部受控试跑已可用、对用户仍不可用**，原因三条：①仓库没有参考图上传入口（`/api/assets` 只有 GET，只有归档会 `putObject`），普通用户拿不到 `imageAssetId`，本轮素材由 `scripts/seed-reference-image.js` 直接写库+写对象造出；②无生效价格版本；③上游不遵守请求 `size`（请求 1024×1024、交付 1254×1254），且适配器把上游 `quality` 固定为 `'high'`、`qualityTier` 只影响 `size`。当前卡 #98 据此把图片计费口径定为**按张**（用户明确：不再用 1K/2K/4K 分档收费）：`image_quality_quantity` 换成 `image_unit_quantity`，配置里只有一个单价、不存在按档价格表，`qualityTier` 与 `size` 仍进报价快照（取证「这一单请求了多大」）但当不了价格键；报价侧的任务类型白名单同时改为与提交侧同源（此前 `quote` 内部二次校验让图生图报价恒为 `INPUT_INVALID`）。价格版本仍未发布，图生图仍不可对用户收费。阶段 9 整体仍未完成；数据库 task/asset 行的 UI 侧验收、服务重启恢复、移动端与无障碍审计仍未验证，`next build` 与面板浏览器目击也仍缺。后台模型页暂时看不到 `qualityTiers`/`inputAssets`（挂在 `provider_models.capabilities`，runtime 无权读），要展示需扩 `admin_model_bindings_read` 投影，暂不为展示单开迁移。阶段 9 整体仍未完成；数据库 task/asset 行的界面侧验收、服务重启恢复、移动端与无障碍审计仍未验证。最新进展（#99 / #100，2026-12-04）：#99 已把「按张计价」接到发布、数据库复算与后台投影三处（迁移 `0044` 用 `SET ROLE` 替换两个 owner 函数），但 **`0044` 尚未 apply**，只在真实库事务内执行并回滚；汇率与最小计价单位同日定案——**1 元 = 10 credit（0.1 credit = ¥0.01）**，`gpt-image-2.6-flare` 定为 **0.1 credit/张**（`unitPriceTenths:"1"`），价格版本仍未发布。当前卡 #100 是**参考图上传入口设计稿**（`docs/records/PHASE9_REFERENCE_IMAGE_UPLOAD_DESIGN.md`）：归档逻辑 `assetArchive` 已经存在，真正缺的只有 `POST /api/assets` 与 Web 运行时角色两条列级授权，待用户拍板存储配额后开工。#101（2026-12-04）补上资产生命周期：`assets.expires_at` + 任务终态释放输入引用（修掉「`releaseInputAssets` 实现完整却零调用点 → 参考图永不释放 → 对象永不清理」的既有泄漏）+ 出图默认 7 天保留 + 清理 CLI 四段，到期软删走 `SECURITY DEFINER` 的 `expire_ready_assets()`（cleanup 不加 `status` 写权限）；`0042`/`0043`/`0044`/`0045` **四条迁移都还没 apply**（2026-12-04 只读核对：开发库 `public.__drizzle_migrations` 41 行、最后一条 `0041`），清理段从未在真实库跑过一轮。**2026-12-04 收盘：**#101 已实施完成（离线全量 1504 / 1502 passed / 0 failed / 2 skipped；真实库事务内执行 0045 后 `ROLLBACK`），并换卡到 **#100 参考图上传入口（状态：待授权，代码未写）**——它是「图生图对真实用户能不能用」的唯一硬阻塞，开工前需用户拍板设计稿 §12 三项（单用户存储配额 / 单边 ≤2048 入口校验 / 未引用资产定期清理，建议均「先不做」）。用户预算约 ¥100–200/月，所有持续成本/运维负担须先说明并确认。当前任务与下一步只看总体计划 §10.4 当前执行卡。

> **2026-12-04（#99）：** 图片按张模板原先只有报价侧认识——发布必 `TEMPLATE_MISMATCH`、数据库复算必 `CREDIT_CHARGE_INVALID`、后台投影显示「不支持的模板」，而这三处此前全是绿的，因为从未发布过按张版本且收费开关默认关闭。已把模板→媒体类型收敛到 `lib/pricingTemplates.js`，并用迁移 `0044` 以 `SET ROLE` 替换两个已有 owner 函数（本项目第一条替换型迁移；顺带补上复算函数从来就不认识的 `image.edit`）。离线全量 1495 / 1493 pass / 0 fail / 2 skipped；`0044` 只在真实库事务内执行并回滚，**尚未 apply**，价格版本仍未发布。

> **2026-12-04（#100 收尾）：**参考图上传、Studio 上传入口、受控 `image.edit` 提交与 Worker 读取链路已完成；综合一次性隔离 PostgreSQL 验收报告 `.workbuddy/database-acceptance-mx8tjy0j_48d5d0.json` 为 `passed`（268 checks / 263 passed / 0 failed / 1 skipped；4 条 `running` 是 Worker 阶段开始标记），全量离线测试 1531 项 / 1529 passed / 0 failed / 2 skipped。上传资产初始 `expires_at=NULL`，终态后参考图约 1 小时到期，生成结果约 7 天到期；受控图生图专项覆盖上传、幂等重放、Worker 原始字节读取、归档及本人访问边界。开发库未迁移（仍停在 `0041`），生产库、正式 Next.js/浏览器、真实 Provider 和收费均未验证或开放；单用户配额、入口像素校验、未引用上传资产清理仍暂缓。ESLint 因环境缺少 `next/babel` 未能完成；不得将其记为通过。详细当前执行卡以总体计划 §10.4 为准。
