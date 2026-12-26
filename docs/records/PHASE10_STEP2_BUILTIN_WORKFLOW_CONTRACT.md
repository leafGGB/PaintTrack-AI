# 阶段 10 小步骤 2：固定内置工作流契约、节点白名单与权限边界

- 日期：2026-12-19
- 项目：PaintTrack
- 状态：设计完成，等待用户确认；未进入实现
- 前置：阶段 10 第 1 项 `Vibe-Workflow` 许可、协议、执行器、文件传递和维护边界只读核查已完成
- 依据：`docs/records/PHASE1_STEP1_CAPABILITY_MATRIX.md`、`docs/records/PHASE1_STEP2_VIBE_WORKFLOW_REVIEW.md`、`docs/records/PHASE1_STEP3_ARCHITECTURE_THREAT_MODEL.md`、阶段 4 多 Provider 路由契约、阶段 5 任务契约、阶段 6 额度设计和阶段 9 当前 Web 门禁
- 本轮原则：只形成契约和准入门禁；不修改产品代码，不新增数据库迁移，不运行 workflow，不调用 Provider，不触发收费、生产或云资源操作

## 1. 目标与收敛结论

阶段 10 的路线是先交付平台内置流程，再逐步开放用户复制、保存和拖拽编辑。本小步骤只完成第一层设计：定义一个可以被 PaintTrack 服务端验证和执行的固定内置工作流契约。

本轮的收敛结论：

1. 首个内置模板采用单个可计费图片生成节点，避免在现有账务能力之外发明“工作流总账”。
2. 模板定义由 PaintTrack 服务端持有，用户只能填写模板声明的输入，不能提交节点图、Provider、Base URL、上游模型名或执行代码。
3. 模板执行复用现有 `chargedSubmission`、逻辑模型目录、路由快照、Worker、资产归档和历史读取机制。
4. 首个模板只允许 `image.generate`。`image.edit` 仍受受控宿主门禁限制，`video.generate` 等待阶段 9 视频取消、正式计价和相应执行门禁收口后再做模板化。
5. 首个模板只有一个供应商调用节点，因此一次运行只有一个计费事实来源：子任务本身。多节点工作流必须先设计工作流级冻结、结算、失败释放和未知结果对账，不能把多个独立任务随意拼成“工作流扣费”。
6. Vibe-Workflow 的画布和节点 UI 可以作为后续展示层参考，但本契约的服务端定义、校验、权限和执行事实均属于 PaintTrack。

## 2. 本步骤不包含的内容

本步骤不实现以下能力：

- 用户拖拽创建或修改节点；
- 用户复制、保存、发布或回滚工作流；
- 任意 API、任意 URL、任意 JavaScript/Python 代码节点；
- 循环、递归、动态分支、动态节点生成或表达式执行器；
- `image.edit`、I2V、V2V、音频、视频合成和跨媒体工作流模板；
- 工作流数据库表、迁移、后台管理 UI 或新的 HTTP API；
- 真实 Provider 调用、真实凭据、生产账务或云对象存储；
- 以 Vibe-Workflow 的 FastAPI 透明代理或浏览器轮询作为 PaintTrack 执行后端。

## 3. 契约版本与权威性

### 3.1 版本字段

每个内置模板必须包含以下服务端权威字段：

| 字段 | 约束 |
|---|---|
| `templateId` | PaintTrack 稳定标识，不能包含 Provider 名称、Base URL 或凭据信息 |
| `templateVersion` | 正整数；任何会改变输入、节点、参数、路由策略或输出语义的修改都必须递增 |
| `contractVersion` | 工作流契约主版本；不兼容变化递增主版本 |
| `status` | `draft`、`published`、`disabled`；只有 `published` 模板可被普通用户运行 |
| `definitionHash` | 对服务端规范化定义做 SHA-256；运行时保存并校验 |
| `catalogPolicyVersion` | 记录模板依赖的逻辑模型目录/能力契约版本 |
| `pricingPolicyVersion` | 记录模板使用的报价策略版本；不允许从客户端传入 |

模板版本不可就地修改。输入 schema、节点参数、模型选择策略、输出语义、资源上限或权限发生变化时，发布新版本；历史运行继续引用原版本。V1 的模型选择策略是读取当前后台逻辑模型目录中启用且支持 `image.generate` 的图片模型，因此管理员增删、启停或更新目录项会在下一次目录读取时反映到选择项，不要求用户提供模型 ID，也不把某个模型 ID 固定写入模板或前端。

### 3.2 权威来源

- 模板定义：PaintTrack 服务端受控模板注册表或后续数据库中的平台模板记录；浏览器传来的节点图不是权威。
- 用户身份：PaintTrack 服务端会话和数据库用户记录。
- 任务状态：`generation_tasks` 和既有 Worker 状态机。
- Provider 路由：任务创建时生成的不可变 `route_snapshot`。
- 资产身份：内部 `asset_id` 和 owner 记录。
- 额度事实：报价快照、冻结/结算/释放账本事件。
- 运行输出：任务归档的内部资产引用，不是 Provider CDN URL。

## 4. V1 内置模板契约

### 4.1 首个模板的范围

首个模板定义为“文本输入 → 图片生成 → 私有资产输出”的固定流程。它是一个安全的内置流程切片，用来验证工作流入口如何接入现有任务链路，不宣称已经提供任意工作流平台。

模板逻辑图：

```text
用户输入 prompt
      |
      v
[ input.text ] ---> [ model.image.generate ] ---> [ output.asset ]
                              |
                       一个 PaintTrack 子任务
                       taskType=image.generate
```

### 4.2 结构示例

下面是设计结构示例，不是可直接执行的运行时 JSON，也不代表已经存在对应的目录模型：

```json
{
  "contractVersion": 1,
  "templateId": "builtin.image.basic",
  "templateVersion": 1,
  "status": "published",
  "definitionHash": "server-computed-sha256",
  "catalogPolicyVersion": 1,
  "pricingPolicyVersion": 1,
  "inputSchema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["prompt"],
    "properties": {
      "prompt": {
        "type": "string",
        "minLength": 1,
        "maxLength": 4096
      },
      "logicalModelId": {
        "type": "string",
        "pattern": "^[a-z0-9][a-z0-9._-]{1,127}$",
        "description": "由当前服务端图片模型目录提供；提交时服务端重新验证"
      },
      "aspectRatio": {
        "type": "string",
        "description": "可选；只能使用模板版本声明的枚举"
      },
      "qualityTier": {
        "type": "string",
        "description": "可选；只能使用模板版本声明的枚举"
      }
    }
  },
  "nodes": [
    {
      "id": "prompt",
      "type": "input.text",
      "outputs": {
        "text": { "type": "text" }
      }
    },
    {
      "id": "generate",
      "type": "model.image.generate",
      "taskType": "image.generate",
      "modelPolicy": {
        "kind": "current_enabled_catalog",
        "mediaType": "image",
        "operation": "image.generate"
      },
      "inputs": {
        "prompt": { "ref": "prompt.text" }
      },
      "parameters": {
        "outputCount": 1
      },
      "outputs": {
        "asset": { "type": "image_asset" }
      }
    },
    {
      "id": "result",
      "type": "output.asset",
      "inputs": {
        "asset": { "ref": "generate.asset" }
      }
    }
  ],
  "edges": [
    { "source": "prompt", "sourcePort": "text", "target": "generate", "targetPort": "prompt" },
    { "source": "generate", "sourcePort": "asset", "target": "result", "targetPort": "asset" }
  ],
  "output": {
    "nodeId": "result",
    "port": "asset",
    "type": "image_asset"
  },
  "limits": {
    "maxNodes": 3,
    "maxEdges": 2,
    "maxProviderCalls": 1,
    "maxOutputAssets": 1,
    "maxRunSeconds": "server-configured",
    "maxInputBytes": "server-configured"
  }
}
```

### 4.3 输入规范

V1 输入必须满足：

- 顶层是 JSON object，`additionalProperties=false`；
- `prompt` 必填、非空、长度上限由模板版本固定；首版设计上限为 4096 个字符；
- 模型选择项来自现有服务端逻辑模型目录（`/api/catalog/models?media=image`），仅展示当前目录返回且 `operations` 包含 `image.generate` 的模型；模型 ID、显示名称和 Provider 展示名都从响应读取，不在前端写死；
- 目录成功返回空数组时显示无可用模型的空态并禁用提交；读取尚未完成时不提供可提交的默认模型；目录请求失败显示读取失败状态，不伪装成空目录；
- 客户端提交所选 `logicalModelId`，服务端仍通过可信目录/路由解析器重新检查模型存在、启用、操作能力及主路由；不能提交 Provider 实例、上游模型名或路由快照；
- `aspectRatio`、`qualityTier`、`size` 等参数必须由模板 schema 显式声明，并交给现有图片参数和价格校验；没有模板声明的参数直接拒绝；
- `outputCount` 由模板固定为 1，用户不能提高数量；
- 禁止 URL、data URL、base64 媒体、对象存储 key、Authorization、secret、Provider 字段和任意 JSON 片段作为隐式输入；
- 输入先做结构、长度、枚举和资源上限检查，再进入任务创建和报价流程。

V1 不接受输入图片。后续若启用 `input.image`，必须同时通过上传 session、资产 owner、媒体类型、字节大小、生命周期引用和 Provider 能力验证；不能因为 Vibe-Workflow 的 `UploadNode` 能上传就直接开放。

### 4.4 输出规范

模板只返回 PaintTrack 资产引用和状态，不返回供应商长期 URL：

```json
{
  "runId": "painttrack-workflow-run-uuid",
  "status": "succeeded",
  "outputs": [
    {
      "name": "asset",
      "type": "image_asset",
      "assetId": "painttrack-asset-uuid",
      "assetAvailable": true
    }
  ],
  "templateId": "builtin.image.basic",
  "templateVersion": 1
}
```

- `assetId` 必须由服务端任务结果归档产生，并通过现有 owner 读取路径访问；
- `resultUrl` 只能是当前 PaintTrack 受控内容路由生成的短时访问结果，不能写入模板定义作为永久地址；
- 资产过期、删除或不可用时返回明确的 `assetAvailable=false` 或既有资产错误语义，不伪装成 Provider 失败；
- prompt、参考素材字节、Provider key、Authorization、上游 request ID 和内部 storage key 不进入用户输出。

## 5. 节点白名单

### 5.1 V1 已批准节点

| 节点类型 | 作用 | 允许的输入/输出 | 执行权限 |
|---|---|---|---|
| `input.text` | 接收用户声明的文本字段 | 输出 `text` | 只能读取本次运行输入 |
| `model.image.generate` | 调用受服务端目录允许的图片生成任务 | 输入 `text` 与模板参数；输出 `image_asset` | 只能通过 PaintTrack 任务/Worker/路由/额度链路执行 |
| `output.asset` | 暴露已归档的内部资产引用 | 输入 `image_asset` | 只能返回本次运行产生且属于 owner 的资产 |

### 5.2 设计上可扩展但本轮不启用

| 节点类型 | 暂缓原因 |
|---|---|
| `input.image` | 需要完整上传 session、资产锁定、字节校验和上游素材外传策略；当前图生图仍是受控宿主能力 |
| `model.video.generate` | 阶段 9 视频取消入口、正式视频计价和完整发布门禁尚未收口 |
| `output.video_asset` | 依赖视频模板与视频资产生命周期闭环 |
| `local.inference` | Electron 本地推理必须保持本地不扣点、云端与本地数据流分离，不能混入当前云端模板执行器 |

### 5.3 明确禁止节点

以下类型不得进入 V1 模板，也不能由客户端通过伪造类型绕过：

- `api.http`、`apiNode`、任意 HTTP 请求或任意 endpoint；
- `code.javascript`、`code.python`、shell、模板脚本和任意表达式执行；
- 任意 Provider、Base URL、API key、credential 或原始上游模型节点；
- 任意 URL 输入、远程文件抓取、未授权 CDN 地址和对象 storage key；
- 循环、递归、动态分支、动态节点生成、并行 fan-out 和无限重试；
- 直接写数据库、直接写账本、直接读其他用户资产或绕过 PaintTrack 任务 API 的节点；
- 音频、视频合成、压缩包处理和未经内容安全审查的媒体解析节点。

`apiNode`、`concatNode`、`videoNode`、`audioNode` 等 Vibe-Workflow 组件可以作为 UI 研究对象，但存在于上游代码不等于进入 PaintTrack 白名单。

## 6. 引用、类型和图结构规则

### 6.1 引用规则

V1 不执行任意模板表达式。节点引用必须是服务端定义中的静态端口引用：

```text
<node-id>.<declared-port>
```

校验要求：

- source node 和 target node 必须存在；
- source port 必须在 source 节点声明；
- target port 必须在 target 节点声明；
- 类型必须精确匹配，不能把 `text` 当作 `image_asset`；
- 资产引用只能来自当前运行产生或已通过 owner 校验的输入资产；
- 不接受 `{{ ... }}` 任意字符串模板、JavaScript 表达式、路径读取或函数调用；
- 未来若扩展表达式，只能采用版本化、受限 AST，并设最大深度、长度、引用数和执行时间。

### 6.2 图结构规则

- 工作流必须是 DAG；
- V1 模板定义在发布前静态验证，运行时再次验证 definition hash、节点集合、边集合和版本；
- 节点 ID、端口名、节点数量、边数量、输入字符串、输出资产数量和总运行时长均有上限；
- V1 禁止动态增加节点、循环、递归、条件分支和 fan-out；
- 任何结构不匹配都 fail closed，不能降级成“忽略未知节点继续执行”。

## 7. 执行与计费边界

### 7.1 创建运行

建议未来提供受控的 PaintTrack 工作流运行入口，外层请求仅包含：

```json
{
  "templateId": "builtin.image.basic",
  "templateVersion": 1,
  "inputs": {
    "prompt": "用户输入"
  }
}
```

服务端顺序：

1. 从会话取得 owner，拒绝客户端指定 owner；
2. 读取 `published` 模板的服务端定义，校验版本和 definition hash；
3. 按模板 schema 校验 inputs，拒绝额外字段；
4. 校验模板所需的逻辑模型目录、绑定、能力、参数和价格版本；
5. 生成规范化图片任务 payload；
6. 通过现有 `chargedSubmission` 创建唯一的 `image.generate` 子任务，复用 owner 归属、幂等、路由快照、报价和冻结语义；
7. 写入工作流运行与节点运行事实（具体表结构需后续独立 schema 步骤批准）；
8. 返回 PaintTrack `runId` 和子任务的公开状态，不返回 Provider 内部字段。

### 7.2 幂等

工作流运行必须有 owner 作用域的 `Idempotency-Key`。指纹至少覆盖：

- `templateId`；
- `templateVersion`；
- 规范化后的 inputs；
- 模板规定的模型和参数选择。

同一 owner、同一 key、同一指纹返回原运行；同一 key 不同指纹返回冲突；不同 owner 互不影响。子任务继续使用现有任务幂等键和指纹，不能让工作流重试绕过子任务幂等。

### 7.3 计费

V1 只有一个可计费生成节点，因此：

- 额度报价、冻结、结算和释放以现有图片任务为权威；
- 工作流运行本身不再产生第二笔独立扣费；
- 模板不能通过隐藏参数改变图片任务价格；
- 失败、取消、未知结果沿用现有任务/Provider 调用和账务语义；
- 未 dispatch 的系统失败按既有规则处理；已调用后结果未知不得由工作流层擅自释放或重提。

未来多节点工作流必须先设计父运行级 reservation、节点级消费分配、部分成功、重试、未知结果、取消竞态和对账语义，未完成前不开放多 Provider 节点或并行节点。

### 7.4 任务和结果状态

V1 工作流运行状态由唯一子任务映射：

- `queued`：子任务已创建，等待 Worker；
- `running`：子任务已被 Worker 领取或正在执行；
- `succeeded`：结果已归档并可按 owner 读取；
- `failed`：任务进入明确失败终态；
- `cancelled`：现有取消语义已确认；
- 供应商提交未知时不创造新的“看起来失败”的工作流终态，继续复用现有任务恢复和调用账本事实。

取消工作流只表示向子任务发起现有取消请求；不能承诺上游 Provider 已停止、退款或额度已释放。

## 8. 权限、所有者与版本治理

### 8.1 模板权限

- 内置模板属于平台，不属于普通用户；
- 普通认证用户只能读取已发布模板的公开 schema、显示名和可用状态；
- 只有受控管理员流程可以发布、停用或创建新模板版本；
- 模板管理写操作必须单独设计权限、审计和版本回滚，不能复用用户运行接口；
- 模板不可通过 URL、query 或 payload 读取草稿、禁用版本或其他内部配置。

### 8.2 运行权限

- 运行、查询、取消和读取输出必须以会话 owner 为边界；
- 输入资产必须是同一 owner、`ready`、未删除且媒体类型匹配的资产；
- 子任务、节点运行、运行输出和资产之间必须保持 owner 一致性；
- 管理员只通过既有后台授权投影读取必要的运营信息，不能因后台角色获得任意用户资产内容；
- 日志与审计记录只保留必要的模板/版本/状态/耗时/错误分类/账务引用，不记录完整 prompt、媒体字节、secret 或临时 URL。

### 8.3 版本治理

- 发布新版本不改变历史运行；
- 禁用模板只阻止新运行，不强行改写已创建任务；
- 逻辑模型、Provider binding、参数 schema 或价格变化时，模板必须记录新的目录/价格策略版本；
- 模板依赖的逻辑模型不可用时，模板进入不可运行状态并返回明确错误，不静默切换到其他模型或 Provider；
- 未知提交状态禁止因模板不可用而换 Provider 重提。

## 9. 候选数据模型（不批准本轮迁移）

当前 `lib/server/db/schema.js` 没有工作流持久化表。本轮只提出逻辑实体，后续必须单独设计 schema、权限、迁移和隔离 PostgreSQL 验收：

| 实体 | 关键字段 | 约束 |
|---|---|---|
| `workflow_templates` | `template_id`、`template_version`、`contract_version`、`definition`、`definition_hash`、`status`、目录/价格策略版本 | 平台所有；版本不可变；发布状态受控 |
| `workflow_runs` | `id`、`owner_id`、模板引用、输入规范化快照、输入指纹、状态、幂等键、definition hash | owner 作用域幂等；不保存供应商凭据；输入字段按隐私策略保存 |
| `workflow_node_runs` | `run_id`、`node_id`、节点版本、状态、子任务 ID、输出资产 ID、错误分类、时间戳 | node ID 必须来自模板；子任务和资产 owner 一致 |
| `workflow_run_assets` | `run_id`、`node_id`、`asset_id`、角色、释放时间 | 复用资产生命周期与输入引用边界 |
| `workflow_audit_events` | actor、run/template/node 引用、动作、状态摘要、幂等信息 | 固定字段白名单；不写 prompt、secret、媒体字节 |

V1 单节点运行可以在工作流记录和现有 `generation_tasks` 之间建立一对一关联。没有必要先扩展成复杂的 DAG 调度表；多节点调度必须在独立设计中重新评估。

## 10. 安全门禁

实现前必须把以下门禁写成可执行的单测、HTTP 负例或隔离 PostgreSQL 验收：

1. 未登录不能读取模板内部定义或创建运行；
2. 客户端提交自定义节点、边、`apiNode`、代码节点、Provider、Base URL、上游模型、secret、URL 或 storage key 时 fail closed；
3. 模板 ID、版本、definition hash 不匹配时拒绝运行；
4. 模板输入额外字段、超长 prompt、非法枚举、非整数参数和 outputCount > 1 时拒绝；
5. 任何跨 owner 的工作流、子任务、节点运行、输入资产和输出资产读取均拒绝；
6. 输入资产必须在提交事务中按 owner、ready、未删除和媒体类型校验并锁定；
7. 任务创建只能通过现有受信路由解析，不能由工作流 payload 注入 Provider 或 route snapshot；
8. 任务执行只能由 Worker 领取，不能由浏览器直接调用 Provider；
9. 账务变化只能来自现有报价/冻结/结算/释放链路，工作流层不得写余额或伪造扣费结果；
10. 模板版本切换不影响旧运行的 definition、route snapshot、pricing snapshot 或输出；
11. 失败、取消、Provider 超时和未知提交不会产生重复任务、重复冻结或静默换线；
12. 节点数量、边数量、输入大小、输出数量、调用次数、运行时长和重试次数有明确上限；
13. 日志、审计、API 响应和资产 URL 不泄露供应商凭据、完整 prompt、内部路径或临时上游 URL；
14. 任何不在 V1 白名单的媒体能力保持不可达，不因目录声明或前端隐藏字段而开启。

## 11. 验收矩阵与后续步骤

| 验收层 | 本设计的要求 | 当前状态 |
|---|---|---|
| 契约 | 模板/版本/输入/输出/节点/边/限制字段明确 | 本轮已形成设计，未实现 |
| 节点白名单 | V1 仅 `input.text`、`model.image.generate`、`output.asset` | 本轮已定义，未实现 |
| 任务接线 | 复用 `chargedSubmission`、任务幂等、路由快照和 Worker | 待独立实现步骤 |
| 额度 | 唯一子任务作为 V1 计费事实来源 | 待独立账务接线验收 |
| 资产 | 只返回内部 `asset_id`，沿用 owner/生命周期 | 待独立工作流资产接线验收 |
| 权限 | 模板平台所有，运行按 owner 隔离，管理员操作单独审计 | 待 schema/API 设计验收 |
| 安全 | 无任意代码、URL、Provider 注入、循环和动态节点 | 待离线/HTTP/PG 负例验收 |
| 浏览器 | 内置模板展示、输入校验、状态、失败、结果读取 | 待产品实现后单独验收 |

后续顺序建议：

1. 用户确认本契约；
2. 单独设计 `workflow_templates`、`workflow_runs`、`workflow_node_runs` 的 schema、权限和迁移条件；
3. 实现服务端固定模板注册/读取和输入校验；
4. 接入单节点 `image.generate` 子任务，先使用隔离 Mock，不调用真实 Provider；
5. 验收幂等、owner 隔离、报价/冻结/失败恢复、资产归档和取消语义；
6. 再决定是否把 `video.generate` 或 `input.image` 纳入新的模板版本；
7. 最后才评估用户复制/保存和拖拽编辑。

## 12. 本轮验收记录

- 只读复核了现有 Vibe-Workflow 工作流组件、PaintTrack 阶段 1/4/5/6/9 设计稿、任务提交与路由代码、输入素材边界和当前阶段门禁。
- 新增本设计稿；未修改产品代码、数据库 schema、迁移、权限或 Provider 配置。
- 未运行测试、构建、浏览器动态验收、workflow、Worker、数据库或真实 Provider。
- 未提交任务、未触发收费、未连接生产或云资源。
- 验收结论：**设计交付完成，等待用户确认；未授权下一步实现。**
