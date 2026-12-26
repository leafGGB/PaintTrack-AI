# 图片按张计价接线（设计稿）

> 起因：#98 把图片计价模板换成 `image_unit_quantity`，但只改了 `pricingQuote.js`。
> 其余消费点仍写死旧模板枚举，导致**按张版本一版都发不出去**，数据库侧复算也会直接报错。
> 本稿只做「让按张模板在发布、复算、后台投影三条链上被认得」，不发布任何价格版本。

## 1. 问题清单（2026-12-04 实查）

| # | 位置 | 现在的行为 | 正确行为 |
|---|---|---|---|
| 1 | `lib/server/tasks/pricingPersistence.js:56` | `(media_type==='image') !== (templateType==='image_resolution_quantity')` 恒真 → `TEMPLATE_MISMATCH` | 按模板族判断媒体类型 |
| 2 | `drizzle/0030_charged_task_submission.sql:55` | 复算只认 `image.generate` + 旧模板 | 认 `image.generate`/`image.edit` + 两种图片模板 |
| 3 | `drizzle/0037_admin_pricing_version_projection.sql:27,30` | 模板白名单只有两个旧值 → `tier_summary` 返 NULL | 认 `image_unit_quantity`，返回 `{unitPriceTenths, maxOutputCount}` |
| 4 | `lib/adminPricingData.js:73`、`lib/adminPricingReadData.js:37`、`lib/server/adminPricingProjectionRead.js:65` | 只解析旧模板，遇到新模板判 `CONTRACT_INVALID`/`ADMIN_PRICING_DATA_INVALID` | 解析新模板的 `tierSummary` |
| 5 | `components/AdminPricing.js:75` | 只渲染旧模板文案 | 渲染「按张 · N credit/张 · 最多 M 张」 |

## 2. 权限方案（本稿唯一有风险的部分）

### 2.1 为什么不能直接 `CREATE OR REPLACE`

`credit_expected_task_price` 的 owner 是 `pt_ledger_owner_<md5(db)[:16]>`，
`admin_pricing_tier_summary` 的 owner 是 `pt_admin_pricing_owner_<md5(db)[:16]>`。
迁移身份**不是**这两个角色，`CREATE OR REPLACE` 会 42501。
`DROP` 同样要求 owner，且会连 ACL 一起丢，不可取。

### 2.2 既有机制已经允许 `SET ROLE`

`lib/server/db/migrate.js:157–165` 在迁移事务前执行：

```sql
GRANT <owner> TO <migration_user> WITH INHERIT FALSE, SET TRUE
```

`SET TRUE` 就是为 `SET ROLE` 准备的，`finally` 里立即 `REVOKE`。
所以迁移期间迁移身份**可以** `SET ROLE` 到这几个 owner——这也是 0030/0037 的 DO 块
能用 `pg_has_role(current_user, owner_name, 'MEMBER'/'SET')` 做前置检查的原因。

### 2.3 迁移里的写法

`drizzle-orm` 的 migrator 把整个迁移文件放在一个事务里执行，因此：

```sql
DO $replace$
DECLARE
    owner_name text := 'pt_ledger_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='LEDGER_OWNER_SET_FORBIDDEN';
    END IF;
    EXECUTE pg_catalog.format('SET ROLE %I', owner_name);
    EXECUTE $def$ CREATE OR REPLACE FUNCTION … $def$;
    RESET ROLE;
    IF (SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc
         WHERE oid = 'public.credit_expected_task_price(uuid,uuid)'::pg_catalog.regprocedure) <> owner_name THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='PRICING_FUNCTION_OWNER_CHANGED';
    END IF;
END
$replace$;
```

要点：
- 用 `SET ROLE`（不是 `SET LOCAL`），并在块内 `RESET ROLE`，避免污染同一迁移事务里后续语句的权限。
- 替换后立刻用 `pg_get_userbyid(proowner)` 复核属主没变——`CREATE OR REPLACE` 不会改 owner，但这条断言把「有人改成新建函数」这种偏差挡在迁移期。
- 两个函数分两个 DO 块，各自校验自己的 owner，不共用变量。
- 只 `CREATE OR REPLACE`，不 `DROP`，函数 ACL（`REVOKE ALL FROM PUBLIC` + 运行角色 EXECUTE 由注册流程授予）原样保留。

## 3. 数据库侧改动（迁移 `0044_image_unit_pricing_wiring.sql`）

### 3.1 `credit_expected_task_price`

新增分支，且**同时补上 `image.edit`**（0030 写于 #97 之前，从来就不认识图生图）：

```sql
IF task_row.task_type IN ('image.generate','image.edit') AND config->>'templateType'='image_unit_quantity' THEN
    output_count := (payload->>'outputCount')::numeric;
    IF jsonb_typeof(config->'unitPriceTenths') IS DISTINCT FROM 'string'
       OR (config->>'unitPriceTenths') COLLATE "C" !~ '^(0|[1-9][0-9]*)$'
       OR length(config->>'unitPriceTenths') > 18
       OR jsonb_typeof(config->'maxOutputCount') IS DISTINCT FROM 'number'
       OR output_count <> 1 OR output_count > (config->>'maxOutputCount')::numeric THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID';
    END IF;
    numerator := (config->>'unitPriceTenths')::numeric * output_count;
    denominator := 1;
ELSIF task_row.task_type IN ('image.generate','image.edit') AND config->>'templateType'='image_resolution_quantity' THEN
    … 原有逻辑原样保留 …
ELSIF task_row.task_type='video.generate' AND config->>'templateType'='video_duration_fps' THEN
    … 原样 …
ELSE RAISE …
```

`unitPriceTenths` 的校验与 JS 侧 `decimal()` 逐条对齐（字符串、无前导零、≤18 位、非负整数），
避免「JS 拒了 DB 收了」这类两份规则漂移。

### 3.2 `admin_pricing_tier_summary`

```sql
IF template = 'image_unit_quantity' AND p_media = 'image' THEN
    IF jsonb_typeof(p_config->'maxOutputCount') IS DISTINCT FROM 'number'
       OR jsonb_typeof(p_config->'unitPriceTenths') IS DISTINCT FROM 'string' THEN
        RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
    END IF;
    max_count := (p_config->>'maxOutputCount')::numeric;
    IF max_count <> trunc(max_count) OR max_count NOT BETWEEN 1 AND 9007199254740990
       OR (p_config->>'unitPriceTenths') COLLATE "C" !~ '^(0|[1-9][0-9]*)$' THEN
        RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
    END IF;
    RETURN jsonb_build_object('unitPriceTenths', p_config->>'unitPriceTenths', 'maxOutputCount', max_count);
END IF;
```

模板白名单同步改成三个值，否则该分支永远走不到。

## 4. JS 侧改动

### 4.1 唯一真相源 `lib/pricingTemplates.js`

模板 → 媒体类型的对应关系只能有一份：

```js
const IMAGE_TEMPLATES = Object.freeze(['image_resolution_quantity', 'image_unit_quantity']);
const VIDEO_TEMPLATES = Object.freeze(['video_duration_fps']);
function templateMedia(templateType) { … 'image' | 'video' | null … }
```

`pricingPersistence.js`、三个后台适配器、组件展示全部从这里取。
新增模板只改这一个文件——这次的漏改正是「同一个枚举抄了七份」。

### 4.2 各消费点

- `pricingPersistence.js`：`templateMedia(config.templateType) !== model.media_type` → `TEMPLATE_MISMATCH`。
  未知模板已经在 `validateConfig` 阶段被拒，这里只做媒体类型一致性。
- `lib/adminPricingData.js`：新增 `image_unit_quantity` 分支，`config` 带 `{ maxOutputCount, unitPriceTenths }`，
  仍要求 `model.type === 'image'`，其余 unknown 模板继续 `CONTRACT_INVALID`。
- `lib/adminPricingReadData.js` / `lib/server/adminPricingProjectionRead.js`：`tierSummary` 新增
  `{ unitPriceTenths, maxOutputCount }` 形状，与 SQL 返回值一一对应。
- `components/AdminPricing.js`：渲染「图片 · 按张 {x} credit/张 · 最多 {n} 张」。

## 5. 不做什么

- 不发布价格版本（缺上游每模型单价）。
- 不开 `PAINTTRACK_CHARGED_SUBMISSION`。
- 不改 `image.edit` 的受控宿主注入方式。
- 不改视频侧任何东西（仍冻结）。
- 不动旧模板 `image_resolution_quantity` 的任何行为。

## 6. 验收

| 项 | 期望 |
|---|---|
| `tests/pricingPersistence.test.js` | 新增：按张配置可发布；视频模板挂图片模型被拒；未知模板仍被拒 |
| `tests/pricingQuote.test.js` | 现有 51 例不变 |
| `tests/adminPricingApi.test.js` / `adminPricingProjection` 相关 | 新增按张 `tierSummary` 解析与非法值拒绝 |
| 全量 `npm test` | 0 fail（基线 1492/1490/2 skipped） |
| 真实隔离库 `npm run test:db:local` | 迁移 0044 可执行；按张版本的 `credit_expected_task_price` 与 JS 报价逐值一致 |
| 迁移幂等 | 重复执行 0044 不报错（`CREATE OR REPLACE` + 属主复核） |

## 7. 风险与回滚

- **风险**：`SET ROLE` 未被允许 → 迁移在第一个 DO 块就 42501 失败，此时未做任何修改，事务回滚，库保持原状。
- **风险**：`CREATE OR REPLACE` 后 ACL 变化 → `CREATE OR REPLACE` 保留原 ACL；验收里核对
  `proacl` 仍无 `PUBLIC`，运行角色 EXECUTE 不变。
- **回滚**：迁移只替换函数体，回滚 = 再发一条恢复旧函数体的迁移（005x）。不 `DROP`，不动表。

## 8. 实施结果（2026-12-04）

- 交付：`lib/pricingTemplates.js`（新）；`pricingPersistence.js`、`adminPricingData.js`、`adminPricingReadData.js`、
  `adminPricingProjectionRead.js`、`components/AdminPricing.js` 改为引用它；`drizzle/0044_image_unit_pricing_wiring.sql`（新）
  + `drizzle/meta/0044_snapshot.json` + journal 条目。
- **实施中发现的额外阻断（第 2.3 节没预见到）**：`CREATE OR REPLACE` 要求**执行身份**对 public schema 有 CREATE，
  而 owner 是 `NOINHERIT` 且迁移后 schema CREATE 被收回，`SET ROLE` 之后立刻 **42501「对模式 public 权限不够」**。
  修法与 0030/0037 建函数一致：`GRANT USAGE, CREATE` → `SET ROLE` → 替换 → `REVOKE CREATE` → `has_schema_privilege` 复核。
- 验收：定价四文件 **98/98**；`databaseLifecycle` **15/15**（棘轮登记 `0044:2` + 专项门禁：2 个 `CREATE OR REPLACE`、
  2 组 `SET ROLE` 前置检查、2 处 schema CREATE 授予/收回、2 处属主复核、模板白名单三项、2 处 `image.edit`）；
  全量 **1495 / 1493 pass / 0 fail / 2 skipped**；eslint 定向 0 error。
- **真实库验证方式与边界**：在业务库 `pt_local_auth_000000000000` 的事务里执行整个 0044，检查后 `ROLLBACK`——
  属主保持原 owner、`admin_pricing_tier_summary({maxOutputCount:3,unitPriceTenths:"12"})` 原样返回、
  `"1.5"` 被拒 **22000**、`has_function_privilege('public', …, 'EXECUTE')` 为 **false**。
  **`0044` 尚未 apply**，`__drizzle_migrations` 里没有这条记录。
- 未覆盖：真实扣费端到端（需先发布价格版本）、后台页面浏览器目击、`npm run test:db:local` 全量隔离验收（未跑）。

## 9. 成本基线与发布前置（2026-12-04 实查）

### 9.1 唯一真实成本数

| 事实 | 值 | 来源 |
| --- | --- | --- |
| 模型 / 操作 | `gpt-image-2.6-flare` / `image.edit`（1 张参考图） | 任务 `43e40253-…` |
| 交付尺寸 | 1254×1254（请求 1024×1024，上游不遵守 `size`） | 落盘文件 |
| 上游实际扣费 | **0.003** | 用户查上游后台 |
| 币种 | **人民币**（2026-12-04 用户确认后台以元计价），即 ¥0.003/张 | 用户确认 |

### 9.2 网格效应：这个价位上「倍率」不是可调参数

账本最小单位是 **1 原子单位 = 0.1 credit**，非零最低 1 个单位（阶段 6.2 已定的产品规则）。
换算式随汇率而变：`unitPriceTenths = ceil(成本元 ÷ (0.1 × 汇率) × 1.25)`；
**2026-12-04 起汇率 = 1 元 = 10 credit（1 credit = ¥0.1）**，即 `ceil(成本 × 125)`：

| 上游成本（元/张） | ×125（tenths） | ceil | 定价 | 折合人民币 | 倍率 |
| --- | --- | --- | --- | --- | --- |
| 0.003 | 0.375 | 1 | 0.1 credit/张 | ¥0.01 | 3.33× |
| 0.008 | 1.00 | 1 | 0.1 credit/张 | ¥0.01 | 1.25× |
| 0.0216（= $0.003） | 2.7 | 3 | 0.3 credit/张 | ¥0.03 | 1.39× |
| 0.016 | 2.00 | 2 | 0.2 credit/张 | ¥0.02 | 1.25× |
| 0.50 | 62.5 | 63 | 6.3 credit/张 | ¥0.63 | 1.26× |

**结论：≤ 0.008 元/张 的模型只能定价 1 个原子单位（¥0.01）。**在这个区间里「倍率」不是参数，
是格子本身——0.003 与 0.008 收同一个价。超出 0.008 之后倍率才重新变成可调的。

（**历史注**：本节初稿按当时假设的 `1 credit = ¥1` 计算，得出「≤0.08 元只能收 1 个单位、33 倍」。
汇率改定后全表缩小 10 倍，33 倍同时变成 3.33 倍；原文数字不再成立，保留此注以免后人误引。）

汇率越低，网格的绝对金额越小、可表达的价位越细，但积分面额越大（¥10 = 100 credit）。
这次的选择（1 元 = 10 credit）恰好把图片单价放在 3.33 倍，属于「覆盖成本 + 小赚」。

### 9.3 发布前置：三条缺一条都发不出去（逐条实查）

1. **`0044` 尚未 apply。**开发库 `credit_expected_task_price` 的函数定义里仍无 `image_unit_quantity`
   （`pg_get_functiondef` 直查），所以按张模板在 DB 侧会落到 `ELSE` 分支。
2. **开发库里没有这个模型。**`public.logical_models` 只有 `local-mock-image`、`local-mock-video`
   两个合成夹具（`catalog_version = 1`，`pricing_versions` 计数为 **0**）。要发布
   `gpt-image-2.6-flare` 的价格，先得有一条该模型的目录行——那是**新增模型的写链**，须先出设计稿。
3. **发布身份未配置。**`pricingPublishCli.assertPublishEnvironment` 要求
   `LEDGER_DATABASE_URL`（或 `PUBLISH_DATABASE_URL`）与 `DATABASE_URL` 指向**同一业务库**且身份不同；
   当前 `.env.backup_before_local_20261112_155305` 里只有 `DATABASE_URL`（指向 `painttrack_dev`）、
   `TEST_DATABASE_URL`、`LOCAL_DATABASE_ADMIN_URL`。直接在现状下运行发布，只会得到
   `PUBLISH_DATABASE_URL_REQUIRED`；把 `DATABASE_URL` 换成业务库才可能继续，否则是**发到别的库**。

### 9.4 建议（自用阶段）

**不发价格版本。**`PAINTTRACK_CHARGED_SUBMISSION` 关闭时提交不查价、不写报价，
「覆盖成本」在自用阶段等于「控制住上游充值额度」。0.003/张 的规模下，图片成本相对托管月费
（¥100–200/月）可以忽略——真正的支出是托管与时间，不是图片。等出现第二个要付钱的人，
再一次性做「模型入库 + 0044 apply + 价格版本」这三件事。

## 10. 「能不能把 0.003 定成 0.008」（2026-12-04）

**结论：用户已定为 1 元 = 10 credit；0.008 元换算成 0.08 credit，仍不在格点上，实际落地价是 0.1 credit = 0.01 元。**

两条既有约束决定了这件事，**与定价策略无关，是结构约束**：

1. **价格网格**：账本只有整数 `credit_tenths`，最小 1 个单位 = **0.1 credit**（阶段 6.2 §4.1 已定）。
   能表达的最小价格 = `0.1 credit × 汇率`，且只能是它的**整数倍**。
2. **一单只能 1 张**：`taskSubmission` 对 `outputCount !== 1` 直接 `UNSUPPORTED_OUTPUT_COUNT`（409），
   所以也无法用「一单 10 张」把单张价格折下来。打包售卖当前做不到。

### 10.1 已定的汇率与它带来的网格

**1 元 = 10 credit（1 credit = ¥0.1）→ 网格 = 0.1 credit = ¥0.01。**
「0.008 元 = 0.08 credit」这个换算是**对的**，但 `0.08 credit` 落在两个原子单位之间，
账本存不进去；`service` 侧 `ceil` 到 1 个单位 → **0.1 credit = ¥0.01**。

| 锚定 | 网格（0.1 credit） | 0.008 元/张 的落地 | 备注 |
| --- | --- | --- | --- |
| 1 credit = ¥1 | ¥0.10 | 设不出，0.008 元 = 0.008 credit | 已弃用 |
| **1 元 = 10 credit（已定）** | **¥0.01** | **0.1 credit = ¥0.01**（比 0.008 高 25%） | 0.008 元 = 0.08 credit = **0.8 个原子单位**，只能向上取整 |
| 1 元 = 12.5 credit（1 credit = ¥0.08） | ¥0.008 | 0.1 credit 正好 = 0.008 | 汇率不整：¥10 = 125 credit，0.69 元 = 8.625 credit |
| 1 credit = ¥0.01（积分＝分） | ¥0.001 | 0.8 credit = 8 个原子单位 | 能表达，但全站数字放大 100 倍 |

若坚持要**精确** 0.008，唯一办法是把汇率做成 1 元 = 12.5 credit（1 credit = ¥0.08）。
代价是 `0.69 元` 的视频变成 8.625 credit、`¥10` 充值变 125 credit，两处都不是整数。
**0.008 与 0.01 只差 2 厘，不值得为一个更丑的汇率付这笔账**，所以按 0.01 走。

#### 为什么「取整」不是可以商量的一步

`0.08 credit` 存不进去，是三层硬约束叠出来的，不是某个人随手写的规则：

| 层 | 事实 | 出处 |
| --- | --- | --- |
| 产品规则 | 最小单位固定 0.1 credit，非零最低 1 个单位 | 阶段 6.2 §4.1 第 2 条（2026-11-13 用户确认） |
| 数据库 | `credit_tenths` 是整数列，`CHECK … BETWEEN 1 AND … AND = trunc(...)`；`unit_version = 'credit_tenths_v1'` | `drizzle/0024_credit_ledger_foundation.sql:42,54` |
| 报价 | `atoms = numerator/denominator + (余数 ? 1 : 0)`，且 `roundingModeVersion` 只接受 `ceil_to_atom_v1` | `lib/server/tasks/pricingQuote.js:325,187` |

**为什么不能用小数**：账本事件是 append-only + 不可变触发器，事后要靠重算事件流校验余额。
金额一旦是浮点，`0.1 + 0.2` 这类漂移会让「重算对不上」，而且无法给出精确的对账凭证。
所以金额必须是整数个最小单位——`0.08 credit` 不是整数个 0.1 credit，就只能向上取到 1 个。

**要真正按 0.008 元收，只有两条路**：
1. **改汇率**（1 元 = 12.5 credit，1 credit = ¥0.08）：零迁移、零代码，`0.008 元 = 0.1 credit` 精确命中。
   代价是人民币金额变成 3 位小数（厘），界面不能只显示两位。
2. **改原子单位**（例如 `credit_centi`，0.01 credit）：要把 `unit_version` 换版本、迁移所有账本表与投影、
   改 `credit_expected_task_price`、改后台展示精度。**历史事件不可 UPDATE**（不可变触发器），
   所以旧单位的事件只能共存、不能换算——这是本项目风险最高的一类改动。

**2 厘钱不值得动账本**：1000 张的差价是 2 元。若真在意成本线，把上游实际扣费按月对账更有效。

### 10.2 顺带的定价后果

- **图片 0.1 credit/张 = ¥0.01/张**：相对成本 0.003 是 3.33 倍，落在「覆盖成本 + 小赚」里。
  上游成本 ≤ ¥0.008 只能收 1 个单位；`(0.008, 0.016]` 收 2 个单位（¥0.02），依此类推。
- **视频 0.69 元 = 6.9 credit = 69 个原子单位**：整数，网格完全够用。视频侧不受这次换率的影响。
- 今后所有价目表都以 **credit** 为单位写，人民币只作展示换算（`¥ = credit × 0.1`）。

### 10.3 仍未解决的问题（不是汇率能救的）

`0.01 元/张` 意味着 100 张才 1 元，单笔支付通道（0.6%、按分计）与退款对账的成本远大于这个金额，
所以真实售卖单位必然是「额度包」而不是「张」。而额度包需要 `outputCount > 1`，当前会被 409 拒——
那是产品能力缺口。

**决策状态：汇率已定（1 元 = 10 credit）；价格版本仍未发布**（按 §9.3 缺模型与 0044）。

## 11. 定价落表（2026-12-04 用户确认）

用户确认：**0.1 credit 就是最终最小计价单位**，理由是「0.01 元是全模型里最便宜的一档」。
因此**不再**为 0.008 元去改汇率或改账本原子单位——最小单位到此收口。

### 11.1 唯一已知模型的落价

| 模型 | 上游成本 | 定价 | 折人民币 | 倍率 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `gpt-image-2.6-flare` | ¥0.003（币种已确认） | **0.1 credit/张** | ¥0.01 | 3.33× | `unitPriceTenths: "1"`，最小计价格子 |

其余模型在拿到上游实际扣费后按同一规则算：`unitPriceTenths = ceil(成本元 × 125)`，下限 1。
**不要**为了「价格好看」反向凑数——`ceil` 的结果就是唯一合法值。

### 11.2 将来发布时用的配置（当前**不发布**）

```json
{
  "modelId": "gpt-image-2.6-flare",
  "modelVersion": 1,
  "pricingVersion": "image-unit-2026-12-04",
  "enabled": true,
  "templateType": "image_unit_quantity",
  "maxOutputCount": 1,
  "unitPriceTenths": "1",
  "currencyUnit": "credit_tenths",
  "precisionVersion": "integer_rational_ms_v1",
  "roundingMode": "ceil_to_atom",
  "roundingModeVersion": "ceil_to_atom_v1"
}
```

三点提醒：`unitPriceTenths` 是**整数十分之一 credit**（填 `"1"` 不是 `"0.1"`）；
`modelVersion` 必须等于该模型当时的 `catalog_version`；`pricingVersion` 命名后不可与不同内容复用。

### 11.3 发布仍卡在 §9.3 那三条

①`0044` 未 apply；②开发库没有 `gpt-image-2.6-flare` 的目录行（只有两个合成夹具）；
③没有 `LEDGER_DATABASE_URL`，且 `DATABASE_URL` 指向空的 `painttrack_dev`。
**自用阶段按 §9.4 不发布**；这份配置先留档，等真要收钱时直接拿来用。
