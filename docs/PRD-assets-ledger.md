# 资源台账（研发中心基础设施与凭据管理）— 可执行 PRD

> **文档状态**：已评审确认，可直接用于研发与 AI 智能体端到端实施  
> **目标项目**：GridFlow · 格流（`proj-manager`）  
> **参考数据源**：离线台账 Excel 模板（`*.xlsx`，仅用于导入到数据库，**严禁提交进 Git 仓库**）  
> **技术栈**：`pnpm` Monorepo ｜ 前端 `Vue 3 + TypeScript + Vite + Element Plus + UnoCSS` ｜ 后端 `Node.js + TypeScript + Fastify + Zod + Prisma` ｜ 数据库 `MySQL 8` ｜ Excel `exceljs`

---

## 0. 执行约束与既有代码复用清单（给实施智能体）

在开始编码前，务必先了解以下工程约束，避免重复造轮子或破坏既有功能：

1. **包结构与构建命令**
   - Monorepo 包：`@proj-manager/shared`（`packages/shared`）、`@proj-manager/server`（`apps/server`）、`@proj-manager/web`（`apps/web`）。
   - 必须通过的校验命令：
     - `pnpm db:generate` && `pnpm db:push`
     - `pnpm typecheck`
     - `pnpm build`
2. **禁止破坏既有加密密钥派生**
   - `apps/server/src/lib/crypto.ts` 当前使用 `env.YUNXIAO_TOKEN_SECRET || "${env.JWT_SECRET}:yunxiao-pat-key-v1"` 加密 `user_yunxiao_bindings.token_encrypted`。
   - **严禁修改现有 `encryptSecret` / `decryptSecret` 的密钥派生逻辑**，否则会破坏已绑定的云效 PAT！
   - 资产凭据请在同一文件中新增独立的 `encryptAssetSecret` / `decryptAssetSecret` / `maskAssetSecret`（使用独立的 `env.ASSET_SECRET_KEY || env.YUNXIAO_TOKEN_SECRET || "${env.JWT_SECRET}:asset-secret-key-v1"`）。
3. **复用既有工程基础设施**
   - 鉴权中间件：`apps/server/src/plugins/auth.ts`（`app.authenticate`、`app.requireAdmin`）。
   - 路由注册入口：`apps/server/src/app.ts`。
   - 公共 DTO 与枚举：`packages/shared/src/index.ts`。
   - 前端 API 封装：`apps/web/src/api/index.ts`（基于 `apiClient`）。
   - 左侧导航与路由：`apps/web/src/layouts/MainLayout.vue`、`apps/web/src/router/index.ts`。
   - 全局工作区数据：`apps/web/src/stores/workspace.ts`（已加载 `projects` 列表，可直接用于项目下拉选择）。
   - 样式规范：`apps/web/src/styles/main.css`（复用 `.pm-card`、`.pm-pill`、`.font-mono-code`、`--surface-*`、`--border-*`、`--brand-*`）。
   - Excel 导入/导出参考实现：`apps/server/src/modules/excel/importer.ts`、`apps/server/src/modules/excel/exporter.ts`、`apps/server/src/modules/excel/routes.ts`。
4. **安全红线**
   - **严禁**把包含真实运维凭据的台账 `.xlsx` 复制进仓库或提交到 Git。
   - **严禁**在控制台日志、接口列表响应、审计日志中输出任何明文密码或明文 `AppSecret`。
   - **严禁**提交 `.env` / `.env.production` 等环境文件。

---

## 1. 业务目标与已确认需求范围

将研发团队离线维护的资源台账 Excel（含 4 类核心资源明细）升级为内置在平台中的 **「资源台账」** 模块，实现：

1. **统一结构化管理**：管理「服务器与面板」「服务与端口」「微信小程序」「云账号」4 类资产，打通 `云账号 → 服务器 → 服务端口` 关联，并可选关联既有 `Project`（项目/客户线）。
2. **端口冲突防撞 & Redis DB 0~15 可视化槽位图**：新增/编辑服务时阻止同主机端口冲突；按 Redis 主机直观展示 `DB 0~15` 占用/共享/空闲状态。
3. **到期自动倒计时预警**：自动计算微信小程序年审倒计时（逾期标红 / 30 天内标黄）和服务器过期倒计时（30 天内标红 / 60 天内标黄），支持小程序「一键完成年审（顺延 1 年）」。
4. **敏感凭据加密存储与访问审计**：SSH 密码、面板密码、小程序 `AppSecret`、云账号密码全部 AES-256-GCM 密文存库，默认脱敏展示，按需解密复制并写入审计日志。
5. **双向 Excel 能力与初始化数据入库**：支持前端上传 `.xlsx` 预览并一键导入（冲突可选「跳过」或「覆盖更新」），支持导出脱敏版/完整版 Excel；**交付前必须将桌面真实台账的 59 条数据无损导入当前运行数据库**。

---

## 2. 源 Excel 结构与清洗解析规范

标准台账模板包含 5 个 Sheet：`总览`、`服务器与面板`、`微信小程序`、`云账号`、`服务与端口`。

### 2.1 `exceljs` 单元格提取避坑规范（必读）

解析上述 4 张明细 Sheet 时，必须实现统一的单元格提取 helper，处理以下 4 类真实情况：

1. **公式单元格**（`序号` 列为 `=IF(B3="","",ROW()-1)`）：直接忽略 `序号` 列；其他单元格若为 `{ formula, result }` 取 `result`。
2. **超链接单元格（重要！）**：
   - `服务器与面板` 的 `面板地址` 列（J 列）、`云账号` 的 `控制台地址` 列（C 列）和 `账号` 列（D 列，如 `mailto:ops@example-uid.onaliyun.com`）在 Excel 中为 Hyperlink 对象 `{ text, hyperlink }`！
   - **提取规则**：
     - 对 URL 字段（`面板地址`、`控制台地址`）：优先取 `obj.hyperlink || obj.text`（若 `hyperlink` 以 `http://` 或 `https://` 开头）。
     - 对非 URL 文本字段（尤其是云账号 `账号` 列）：优先取 `obj.text`；若 `obj.hyperlink` 以 `mailto:` 开头，**绝对不要保留 `mailto:` 前缀**！
3. **纯数字手机号/账号**：如 `13146860212`、`18910698588` 读取为 `number`，统一转为无小数点字符串 `String(Math.trunc(v))`。
4. **占位空值归一化**：单元格值为 `/`、`-`、`无`、空字符串时，统一清洗为 `null`。

### 2.2 四张明细表字段映射与真实数据特征

#### 表 1：`服务器与面板`（12 条）
- 原表列：`序号(A) | 服务器名称(B) | IP 地址(C) | 服务器账号(D) | 服务器密码(E) | 环境(F) | 用途(G) | 服务器过期时间(H) | 面板类型(I) | 面板地址(J) | 面板账号(K) | 面板密码(L)`
- 枚举校验：环境 = `生产, 测试, 预发布, 灰度`；面板类型 = `1Panel, 宝塔, 无`。
- **清洗与补全规则**：
  - 原表 B 列「服务器名称」当前全部填写的是云厂商（`华为云` 6 条 / `阿里云` 6 条）。导入时：
    - `provider` = B 列原文（`华为云` / `阿里云` 等）；
    - `name`（服务器别名）= 若 B 列仅为云厂商词（`华为云/阿里云/腾讯云`），自动用 `G 列用途` 提炼可读名称（截断 ≤40 字，例如 `核心产品生产环境`、`数据分析生产环境`、`移动端测试环境`），避免多台机器重名；若未来导入的 Excel 中 B 列已包含非厂商具体名，则直接作为 `name`。
  - `status`：用途包含 `废弃`（如 `198.51.100.16` 废弃测试服务器）自动设为 `DEPRECATED`，否则 `ACTIVE`。
  - `expireAt`：无固定到期日的机器（如 `203.0.113.64`）若为 `/`，清洗为 `null`；其余日期按 `YYYY-MM-DD` 存储。
  - `serverPassword` / `panelPassword`：当前全为空，若有值则用 `encryptAssetSecret` 加密存储。
  - **去重主键**：`ip`（唯一）。

#### 表 2：`服务与端口`（24 条）
- 原表列：`序号(A) | 服务名称(B) | 所属系统/模块(C) | 生产服务器 IP(D) | 服务端口号(E) | Redis 数据库序号(F) | Redis 地址(G) | 环境(H)`
- 枚举校验：环境 = `生产, 测试, 预发布`。
- **清洗与关联规则**：
  - 忽略 A 列序号（自动按行顺延，不依赖表内手工序号）。
  - D 列实际含生产/测试/预发布主机 IP，系统内命名为 `部署服务器 IP (hostIp)`。
  - **自动关联服务器**：导入入库顺序必须是 **先云账号 → 再服务器 → 再服务与端口**；入库服务时按 `hostIp` 精确匹配 `asset_servers.ip`，自动回填 `serverId`（例如 `203.0.113.10`、`203.0.113.11`、`203.0.113.12`、`198.51.100.20`、`198.51.100.21` 均可自动匹配到服务器）。
  - `redisDb`：解析为非负整数（如 `0`~`15`），注意 `0` 是有效库号不能当 falsy 丢弃；值为 `/` 时存 `null`。
  - `redisHost`：值为 `/` 时存 `null`。
  - **Redis 共享允许**：同一集群下多个服务允许共享同一 Redis 实例与 DB 槽位（例如多个微服务共享 `203.0.113.12` DB `2`），**属于合法业务共享，严禁对 `(redisHost, redisDb)` 加唯一约束**。
  - **去重主键**：`(hostIp, port)` 复合唯一（同宿主机端口不能冲突）。

#### 表 3：`微信小程序`（17 条）
- 原表列：`序号(A) | 客户名称(B) | 小程序名称(C) | AppID(D) | AppSecret(E) | 管理员姓名(F) | 管理员手机/微信(G) | 年审时间(H) | 年审状态(I)`
- **清洗规则**：
  - `appSecret`：若导入表格包含明文 `AppSecret`（如 `wx0000000000000001` 等），入库时立即通过 AES-256-GCM 加密存 `appSecretEncrypted` 并生成 `appSecretMask`。
  - `annualReviewDate`：原表 H 列即为**下次年审到期日**（已核对原表条件格式规则为 `< TODAY()` 标红、`TODAY() ~ TODAY()+30` 标黄）。系统前端与接口统一按该日期与当前日期动态计算实时倒计时与状态，原表 I 列手工状态不再作为权威值。
  - **去重主键**：`appId`（唯一）。

#### 表 4：`云账号`（6 条）
- 原表列：`序号(A) | 云厂商(B) | 控制台地址(C) | 账号(D) | 密码(E) | 实名主体(F) | 关联手机/邮箱(G)`
- 枚举校验：云厂商 = `阿里云, 华为云, 腾讯云, 其他`。
- **清洗规则**：
  - D 列有 `mailto:` 超链接，必须取纯账号字符串；E 列若有密码则加密存储；G 列手机号转字符串。
  - **去重主键**：`(provider, account)` 复合唯一。

### 2.3 自动匹配既有 `projects` 与 `cloudAccount` 的可选启发式规则

导入预览阶段可自动尝试推荐关联（若数据库无对应记录则留空，不报错、不自动新建项目）：

- **关联 `Project`（按名称关键词动态匹配现有 `projects` 表）**：
  - 优先精确匹配项目名称，其次按用途/模块描述中包含的已建项目名称自动关联，不硬编码特定业务客户名。
- **关联 `AssetCloudAccount`（可选）**：当用途或备注中显式包含已录入云账号的 `entityName` 时自动关联；其余留空由管理员按需手动绑定。

---

## 3. 信息架构、导航落位与权限矩阵

### 3.1 左侧导航结构（`apps/web/src/layouts/MainLayout.vue`）

在 `研发交付` 与 `系统管理` 之间新增第 4 个可折叠分组 **`资源台账`**（`key: 'assets'`）：

```text
├── 项目管理
│   ├── 双周迭代 (/sprints)
│   ├── 产品待办 (/backlog)
│   ├── 迭代管理 (/sprint-manage)
│   ├── 需求列表 (/requirements)
│   └── 迭代统计 (/analytics)
├── 研发交付
│   ├── 代码管理 (/code-repos)
│   └── 服务部署 (/deployments)
├── 资源台账  ← 新增分组（默认展开）
│   ├── 服务器与面板 (/assets/servers)      [右侧显示服务器临期/过期预警数徽标]
│   ├── 服务与端口   (/assets/services)
│   ├── 微信小程序   (/assets/miniprograms) [右侧显示小程序年审临期/逾期预警数徽标]
│   └── 云账号       (/assets/cloud-accounts) [仅 ADMIN 渲染]
└── 系统管理
    └── 基础管理 (/settings)
```

- **路由守卫**（`apps/web/src/router/index.ts`）：`/assets/cloud-accounts` 配置 `meta: { title: '云账号', requiresAdmin: true }`，非管理员访问直接重定向到 `/assets/servers` 并提示无权限。
- **顶部共享概览条**（`AssetsHeaderBar.vue`，在 4 个子页面顶部统一展示）：
  - 左侧/上方：4 张紧凑可点击统计卡（服务器总数 + 临期/过期数、服务端口总数 + 宿主机数、小程序总数 + 临期/逾期数、云账号总数[仅 ADMIN 展示]），点击卡片直接跳转对应子菜单，当前路由高亮边框。
  - 右侧操作栏：`导入台账 Excel`（仅 ADMIN）、`导出 Excel`（全员可用，ADMIN 可下拉选脱敏版/完整备份版）、`审计日志`（仅 ADMIN）。

### 3.2 角色权限矩阵（前后端双重强制校验）

| 功能 / 模块 | 管理员 (`ADMIN`) | 研发成员 (`MEMBER`) | 后端校验要求 |
| :--- | :---: | :---: | :--- |
| **服务与端口**：查看、筛选、Redis 槽位图 | ✅ | ✅ | `app.authenticate` |
| **服务与端口**：新增 / 编辑 | ✅ | ✅（便于上线新服务自登记） | `app.authenticate` |
| **服务与端口**：删除 | ✅ | ❌ | `app.requireAdmin` |
| **服务器与面板**：查看非敏感信息（IP/用途/面板地址/到期） | ✅ | ✅ | `app.authenticate`（不返回密文/明文） |
| **服务器与面板**：新增 / 编辑 / 删除 / 解密查看与复制密码 | ✅ | ❌ | `app.requireAdmin` |
| **微信小程序**：查看客户/名称/AppID/管理员/年审倒计时 | ✅ | ✅ | `app.authenticate`（不返回密文/明文） |
| **微信小程序**：新增 / 编辑 / 删除 / 完成年审 / 解密 AppSecret | ✅ | ❌ | `app.requireAdmin` |
| **云账号**：全部查看与 CRUD + 解密密码 | ✅ | ❌（菜单隐藏 + 接口 403） | 全部 `app.requireAdmin` |
| **台账 Excel 导入**（预览 & 提交） | ✅ | ❌ | `app.requireAdmin` |
| **台账 Excel 导出** | ✅（可选脱敏版 / 完整版） | ✅（仅脱敏版，且剔除云账号 Sheet） | `app.authenticate` + `full` 模式校验 `ADMIN` |
| **资产审计日志查询** | ✅ | ❌ | `app.requireAdmin` |

---

## 4. 数据库 Schema 设计（`apps/server/prisma/schema.prisma`）

全部新增表采用 `asset_` 前缀，与现有表零侵入解耦。在 `schema.prisma` 中补充以下枚举、模型及双向关联：

### 4.1 既有模型补充反向关系

- 在 `Project` 模型补充：
  ```prisma
  assetServers      AssetServer[]
  assetServices     AssetService[]
  assetMiniPrograms AssetMiniProgram[]
  ```
- 在 `User` 模型补充：
  ```prisma
  assetAuditLogs    AssetAuditLog[]
  ```

### 4.2 新增枚举与模型

```prisma
enum AssetEnv {
  PROD
  STAGING
  TEST
  GRAY
}

enum AssetServerStatus {
  ACTIVE
  DEPRECATED
}

enum AssetPanelType {
  ONE_PANEL
  BT
  NONE
}

enum AssetAuditTargetType {
  SERVER
  SERVICE
  MINI_PROGRAM
  CLOUD_ACCOUNT
  LEDGER
}

model AssetCloudAccount {
  id                Int      @id @default(autoincrement())
  provider          String   @db.VarChar(32)
  entityName        String   @map("entity_name") @db.VarChar(128)
  consoleUrl        String?  @map("console_url") @db.VarChar(512)
  account           String   @db.VarChar(128)
  passwordEncrypted String?  @map("password_encrypted") @db.Text
  passwordMask      String?  @map("password_mask") @db.VarChar(64)
  contact           String?  @db.VarChar(128)
  remark            String?  @db.Text
  createdAt         DateTime @default(now()) @map("created_at")
  updatedAt         DateTime @updatedAt @map("updated_at")

  servers AssetServer[]

  @@unique([provider, account])
  @@index([provider])
  @@map("asset_cloud_accounts")
}

model AssetServer {
  id                     Int               @id @default(autoincrement())
  name                   String            @db.VarChar(100)
  provider               String            @db.VarChar(32)
  ip                     String            @unique @db.VarChar(64)
  env                    AssetEnv          @default(PROD)
  purpose                String            @default("") @db.VarChar(255)
  status                 AssetServerStatus @default(ACTIVE)
  expireAt               DateTime?         @map("expire_at") @db.Date
  sshPort                Int               @default(22) @map("ssh_port")
  sshAccount             String?           @map("ssh_account") @db.VarChar(64)
  sshPasswordEncrypted   String?           @map("ssh_password_encrypted") @db.Text
  sshPasswordMask        String?           @map("ssh_password_mask") @db.VarChar(64)
  panelType              AssetPanelType    @default(NONE) @map("panel_type")
  panelUrl               String?           @map("panel_url") @db.VarChar(512)
  panelAccount           String?           @map("panel_account") @db.VarChar(64)
  panelPasswordEncrypted String?           @map("panel_password_encrypted") @db.Text
  panelPasswordMask      String?           @map("panel_password_mask") @db.VarChar(64)
  projectId              Int?              @map("project_id")
  cloudAccountId         Int?              @map("cloud_account_id")
  remark                 String?           @db.Text
  createdAt              DateTime          @default(now()) @map("created_at")
  updatedAt              DateTime          @updatedAt @map("updated_at")

  project      Project?           @relation(fields: [projectId], references: [id], onDelete: SetNull)
  cloudAccount AssetCloudAccount? @relation(fields: [cloudAccountId], references: [id], onDelete: SetNull)
  services     AssetService[]

  @@index([env])
  @@index([status])
  @@index([expireAt])
  @@index([projectId])
  @@index([cloudAccountId])
  @@map("asset_servers")
}

model AssetService {
  id           Int      @id @default(autoincrement())
  name         String   @db.VarChar(128)
  systemModule String   @default("") @map("system_module") @db.VarChar(128)
  serverId     Int?     @map("server_id")
  hostIp       String   @map("host_ip") @db.VarChar(64)
  port         Int
  redisHost    String?  @map("redis_host") @db.VarChar(64)
  redisDb      Int?     @map("redis_db")
  env          AssetEnv @default(PROD)
  projectId    Int?     @map("project_id")
  remark       String?  @db.Text
  createdAt    DateTime @default(now()) @map("created_at")
  updatedAt    DateTime @updatedAt @map("updated_at")

  server  AssetServer? @relation(fields: [serverId], references: [id], onDelete: SetNull)
  project Project?     @relation(fields: [projectId], references: [id], onDelete: SetNull)

  @@unique([hostIp, port])
  @@index([serverId])
  @@index([redisHost, redisDb])
  @@index([env])
  @@index([projectId])
  @@map("asset_services")
}

model AssetMiniProgram {
  id                 Int       @id @default(autoincrement())
  customerName       String    @map("customer_name") @db.VarChar(128)
  name               String    @db.VarChar(128)
  appId              String    @unique @map("app_id") @db.VarChar(64)
  appSecretEncrypted String?   @map("app_secret_encrypted") @db.Text
  appSecretMask      String?   @map("app_secret_mask") @db.VarChar(64)
  adminName          String?   @map("admin_name") @db.VarChar(64)
  adminContact       String?   @map("admin_contact") @db.VarChar(128)
  annualReviewDate   DateTime? @map("annual_review_date") @db.Date
  projectId          Int?      @map("project_id")
  remark             String?   @db.Text
  createdAt          DateTime  @default(now()) @map("created_at")
  updatedAt          DateTime  @updatedAt @map("updated_at")

  project Project? @relation(fields: [projectId], references: [id], onDelete: SetNull)

  @@index([annualReviewDate])
  @@index([projectId])
  @@map("asset_mini_programs")
}

model AssetAuditLog {
  id          Int                  @id @default(autoincrement())
  operatorId  Int?                 @map("operator_id")
  targetType  AssetAuditTargetType @map("target_type")
  targetId    Int?                 @map("target_id")
  targetLabel String               @map("target_label") @db.VarChar(191)
  action      String               @db.VarChar(64)
  detail      String?              @db.Text
  createdAt   DateTime             @default(now()) @map("created_at")

  operator User? @relation(fields: [operatorId], references: [id], onDelete: SetNull)

  @@index([targetType, createdAt])
  @@index([operatorId, createdAt])
  @@map("asset_audit_logs")
}
```

---

## 5. 业务计算规则与后端 API 契约

### 5.1 到期预警统一计算规则（在后端 `formatters.ts` 实时计算返回）

基于当天自然日 `today = dayjs().startOf('day')` 与目标日期 `date` 计算 `daysRemaining = dayjs(date).startOf('day').diff(today, 'day')`：

1. **微信小程序年审状态（`reviewUrgency`）**：
   - `annualReviewDate === null` → `NONE`（未设置）
   - `daysRemaining < 0` → `EXPIRED`（红标：`已逾期 ${Math.abs(daysRemaining)} 天`）
   - `0 <= daysRemaining <= 30` → `EXPIRING`（橙/黄标：`剩 ${daysRemaining} 天` / 当天为 `今日到期`）
   - `daysRemaining > 30` → `NORMAL`（绿标：`正常`）
2. **服务器过期状态（`expireUrgency`）**：
   - 若 `status === 'DEPRECATED'` 或 `expireAt === null` → `NONE`（不触发续费预警！）
   - `daysRemaining < 0` → `EXPIRED`（红标：`已过期 ${Math.abs(daysRemaining)} 天`）
   - `0 <= daysRemaining <= 30` → `URGENT`（红/橙标：`剩 ${daysRemaining} 天`）
   - `31 <= daysRemaining <= 60` → `WARNING`（黄标：`剩 ${daysRemaining} 天`）
   - `daysRemaining > 60` → `NORMAL`（绿标）

### 5.2 后端目录规划

新建 `apps/server/src/modules/assets/`：
- `routes.ts`：全部 REST 路由与 Zod 校验，并在 `apps/server/src/app.ts` 注册 `await assetRoutes(app)`。
- `formatters.ts`：DTO 序列化、到期状态计算、审计日志写入 helper（`recordAssetAudit(...)`）。
- `importer.ts`：4 Sheet Excel 解析（预览）与事务入库（提交）。
- `exporter.ts`：多 Sheet 规范 Excel 导出（含「总览」Sheet 与 4 张明细 Sheet，支持 `masked` / `full`）。

### 5.3 完整 API 接口列表

#### 1) 总览与预警统计
- `GET /api/assets/summary`（`authenticate`）
  - 返回：`servers: { total, active, deprecated, expiringCount, expiredCount }`、`services: { total, hostCount }`、`miniPrograms: { total, expiringCount, expiredCount }`、`cloudAccounts: { total } | null`（非 `ADMIN` 返回 `null`）。

#### 2) 服务器与面板
- `GET /api/assets/servers`（`authenticate`）
  - Query：`keyword`（匹配名称/IP/用途）、`env`、`provider`、`panelType`、`status`、`projectId`、`onlyWarning`（boolean）
  - 返回：服务器列表（含 `serviceCount`、`project` 摘要、`cloudAccount` 摘要[仅 ADMIN 返回账号名，MEMBER 仅返回 `null` 或实名主体]、`hasSshPassword`、`sshPasswordMask`、`hasPanelPassword`、`panelPasswordMask`、`expireUrgency`、`daysToExpire`）。**不含密文和明文**。
- `GET /api/assets/servers/:id/detail`（`authenticate`）
  - 返回：服务器详情 + 该服务器上部署的 `services` 列表（按端口升序）+ 所属云账号摘要（仅 ADMIN）。
- `POST /api/assets/servers`（`requireAdmin`）
  - 创建服务器；若提交 `sshPassword` / `panelPassword` 非空则加密入库；校验 `ip` 唯一；写审计日志 `CREATE`。
- `PATCH /api/assets/servers/:id`（`requireAdmin`）
  - 更新服务器；对于密码字段采用三态约定：`undefined` = 保持原密码不变，`""` 或 `null` = 清空密码，非空字符串 = 重新加密覆盖；若 IP 变更，同步更新已绑定 `serverId = id` 的 `asset_services.hostIp`；写审计日志 `UPDATE`。
- `DELETE /api/assets/servers/:id`（`requireAdmin`）
  - 删除服务器（`asset_services.serverId` 自动 `SetNull`，不级联删服务）；写审计日志 `DELETE`。
- `POST /api/assets/servers/:id/reveal`（`requireAdmin`）
  - Body：`{ field: 'sshPassword' | 'panelPassword', action?: 'VIEW' | 'COPY' }`
  - 返回：`{ value: string }`；强制写 `AssetAuditLog`（`action: 'REVEAL_SECRET' | 'COPY_SECRET'`）。

#### 3) 服务与端口
- `GET /api/assets/services`（`authenticate`）
  - Query：`keyword`（匹配服务名/系统模块/IP/端口）、`env`、`hostIp`、`serverId`、`redisHost`、`projectId`
  - 返回：服务列表（含关联 `server` 摘要、`project` 摘要）。
- `GET /api/assets/services/redis-map`（`authenticate`）
  - 返回按 `redisHost` 分组的槽位全景结构：
    ```ts
    hosts: Array<{
      redisHost: string
      serverName: string | null
      usedDbCount: number
      serviceCount: number
      slots: Array<{
        db: number // 0..15（若存在 >15 的库号动态追加）
        status: 'FREE' | 'SINGLE' | 'SHARED'
        services: Array<{ id: number; name: string; hostIp: string; port: number; env: AssetEnv }>
      }>
    }>
    ```
- `POST /api/assets/services`（`authenticate`，全员可新增）
  - 校验逻辑：
    - 若传 `serverId`，自动用该服务器的 `ip` 覆盖/填充 `hostIp`；若仅传 `hostIp`，尝试自动反查并回填 `serverId`。
    - 检查 `(hostIp, port)` 是否已存在，冲突时返回 `409` 及明确中文提示：`宿主机 ${hostIp} 的端口 ${port} 已被「${exist.name}」占用`。
    - 写审计日志 `CREATE`。
- `PATCH /api/assets/services/:id`（`authenticate`，全员可编辑）
  - 同上做 `(hostIp, port)` 冲突校验（排除自身）；写审计日志 `UPDATE`。
- `DELETE /api/assets/services/:id`（`requireAdmin`）
  - 删除并写审计日志 `DELETE`。

#### 4) 微信小程序
- `GET /api/assets/mini-programs`（`authenticate`）
  - Query：`keyword`（客户/名称/AppID/管理员）、`projectId`、`urgency`（`ALL | EXPIRED | EXPIRING | NORMAL | NONE`）
  - 返回：列表（含 `hasAppSecret`、`appSecretMask`、`reviewUrgency`、`daysToReview`、`project` 摘要）。**默认排序**：已逾期 & 临期项优先置顶（按 `annualReviewDate` 升序，空值在后）。
- `POST /api/assets/mini-programs` / `PATCH /api/assets/mini-programs/:id` / `DELETE /api/assets/mini-programs/:id`（均 `requireAdmin`）
  - `appId` 唯一校验；`appSecret` 三态更新加密存储；写审计日志。
- `POST /api/assets/mini-programs/:id/complete-review`（`requireAdmin`）
  - Body：`{ nextReviewDate?: string }`（若未传，默认基于原 `annualReviewDate` 或今天中较晚者顺延 `+1 年`）。
  - 更新 `annualReviewDate` 并写审计日志 `COMPLETE_REVIEW`（记录原日期 → 新日期）。
- `POST /api/assets/mini-programs/:id/reveal`（`requireAdmin`）
  - Body：`{ action?: 'VIEW' | 'COPY' }`，解密返回 `appSecret` 并写审计日志。

#### 5) 云账号（全接口 `requireAdmin`）
- `GET /api/assets/cloud-accounts`（Query：`keyword`、`provider`；返回含 `serverCount`、`hasPassword`、`passwordMask`）
- `POST /api/assets/cloud-accounts` / `PATCH /api/assets/cloud-accounts/:id` / `DELETE /api/assets/cloud-accounts/:id`
- `POST /api/assets/cloud-accounts/:id/reveal`（Body：`{ action?: 'VIEW' | 'COPY' }`，解密并写审计日志）

#### 6) 台账 Excel 导入导出 & 审计日志
- `POST /api/assets/excel/import/preview`（`requireAdmin`，`multipart` 上传 `.xlsx`）
  - 识别 4 张 Sheet（按表名模糊/精确匹配：`服务器与面板`、`服务与端口`、`微信小程序`、`云账号`，缺失某 Sheet 允许跳过并给 warning）。
  - 比对数据库现有记录，标记每条记录的 `existsInDb: boolean`。
  - 返回 `fileName`、`stats`（4 类总数 & 重复数）、`warnings` 及 4 类解析后的预览明细（注：预览响应中 `appSecret` / 密码**仅返回掩码和 `hasSecret` 或临时加密/会话缓存 Token**——推荐后端用 `encryptAssetSecret` 加密后作为 `secretCipher` 传回预览对象，提交时再直接落库，避免明文在网络和浏览器内存裸奔，或者服务端将解析结果暂存带 15 分钟 TTL 的内存 `Map<previewToken, ParsedLedger>`，commit 时传 `{ previewToken, conflictStrategy }`！**强烈推荐 `previewToken` 方案：最安全、前端请求体极轻、无明文密码泄露风险！**）。
- `POST /api/assets/excel/import/commit`（`requireAdmin`）
  - Body：`{ previewToken: string, conflictStrategy: 'skip' | 'overwrite' }`
  - 顺序事务执行：`云账号 → 服务器与面板 → 服务与端口（自动按 IP 关联 serverId）→ 微信小程序`；自动尝试关联已有 `projects`；写一条 `LEDGER` 类型 `IMPORT` 审计日志；返回 4 类 `created / updated / skipped` 汇总统计。
- `GET /api/assets/excel/export`（`authenticate`）
  - Query：`mode=masked|full`（默认 `masked`；`full` 仅 `ADMIN` 可用，否则 403 且写 `EXPORT_FULL` 审计日志）。
  - 使用 `exceljs` 生成含「总览」+ 各明细 Sheet 的规范 `.xlsx`（表头冻结、列宽自适应、状态配色）；非 `ADMIN` 导出时**不包含「云账号」Sheet**，所有密码和 AppSecret 列输出 `******（已脱敏）` 或空。
- `GET /api/assets/audit-logs`（`requireAdmin`）
  - Query：`targetType`、`action`、`page`、`pageSize`（默认 30），按 `createdAt desc` 分页返回。

---

## 6. 前端页面与核心组件设计

### 6.1 共享 DTO 与 Store
- `packages/shared/src/index.ts`：新增全部 `Asset*` 枚举常量（`ASSET_ENV_LIST`、`ASSET_PANEL_TYPE_LIST`、`ASSET_SERVER_STATUS_LIST` 及配色）与 DTO 接口。
- `apps/web/src/api/index.ts`：新增 `assetApi` 命名空间封装全部上述接口。
- `apps/web/src/stores/assets.ts`：管理 `summary` 状态（供 `MainLayout.vue` 左侧菜单红/黄角标和 `AssetsHeaderBar.vue` 顶部卡片共享，任何增删改/年审/导入后调用 `refreshSummary()` 实时同步）。

### 6.2 通用核心组件（`apps/web/src/components/assets/`）

1. **`AssetsHeaderBar.vue`**：顶部 4 张可点击总览卡片 + 预警徽标 + `导入台账`、`导出台账`、`审计日志` 按钮。
2. **`SecretCell.vue`**：安全凭据单元格组件
   - 无密码时展示灰色 `未录入`。
   - 有密码且为 `MEMBER` 时展示只读 `••••••••`（悬停提示「仅管理员可查看」）。
   - 有密码且为 `ADMIN` 时：
     - 默认展示掩码（如 `56e1****9021` 或 `••••••••`）+ 两个小图标按钮：`复制`（调 `reveal(action='COPY')` 后写入剪贴板并 Toast「已复制，10 秒后请妥善保管」）和 `查看`（调 `reveal(action='VIEW')` 显示明文并倒计时 10 秒自动隐藏）。
3. **`RedisSlotDrawer.vue`**：Redis DB 占用全景抽屉
   - 左侧/顶部按 `redisHost` 切换（展示宿主机名、已占槽位数如 `14 / 16`）。
   - 主体为 `4×4` 网格（`DB 0` ~ `DB 15`）：
     - 空闲（绿色虚线框）：标注「空闲」，点击触发 `@select-free(redisHost, db)` 直接打开「新增服务」弹窗并预填该 Redis 主机与空闲 DB！
     - 单占（蓝色卡片）：展示服务名、端口与环境标签。
     - 共享（琥珀色卡片）：标注 `共享(N)` 并列出所有共用该 DB 的服务名。
4. **`AssetExcelImportDialog.vue`**：3 步导入向导（参考既有 `ExcelImportDialog.vue` 风格）
   - Step 1：拖拽/选择 `.xlsx` 文件，提示适配 `研发中心信息管理台账.xlsx` 4 张明细表结构。
   - Step 2：展示 4 类识别数量、冲突重复数、Warnings，提供 4 个 Tab 预览明细列表（密码/AppSecret 仅显示脱敏状态）及冲突策略单选（`跳过已存在` / `更新覆盖`）。
   - Step 3：提交入库，展示 4 类新增/更新/跳过统计卡片，完成后刷新当前页与侧边栏预警角标。
5. **`AssetAuditDrawer.vue`**：右侧抽屉分页展示资产操作与凭据查看/复制审计轨迹，支持按资产类型和动作筛选，高敏感动作（`REVEAL_SECRET` / `COPY_SECRET` / `EXPORT_FULL`）用醒目色标高亮。

### 6.3 四个业务视图页面（`apps/web/src/views/assets/`）

1. **`AssetsServersView.vue`（`/assets/servers`）**
   - 筛选条：关键词搜索、环境、云厂商、面板类型、关联项目、状态（默认显示全部或可切仅看运行中/仅看临期预警）。
   - 表格列：服务器名称 & 云厂商徽标、IP 地址（一键复制）、环境标签、用途 & 关联项目、运行状态、到期时间 & 倒计时徽标、SSH 账号 & `SecretCell`、面板类型 & 直达链接（新窗口打开）& 面板账号/`SecretCell`、已部署服务数（点击数字打开右侧「服务器详情抽屉」查看其下全部服务与端口！）、操作（编辑/删除，仅 ADMIN）。
2. **`AssetsServicesView.vue`（`/assets/services`）**
   - 工具栏：突出按钮 **「Redis 槽位图」**（打开 `RedisSlotDrawer`）+ **「新增服务」**（全员可见）。
   - 筛选条：关键词、环境、宿主机 IP、Redis 主机、关联项目。
   - 表格列：服务名称、所属系统/模块 & 关联项目、环境、部署服务器/IP（一键复制，悬停显示主机用途）、服务端口（等宽徽标 + 一键复制）、Redis 地址 & `DB N` 徽标（若同 Redis 主机下多服务共享同一 DB，加一个 `共享` 轻标签提示）、操作（全员可编辑，仅 ADMIN 可删除）。
   - 弹窗内选宿主机时提供已有服务器下拉选择（自动带出 IP，也支持手动输入），保存遇端口冲突直接在表单内提示冲突服务名。
3. **`AssetsMiniProgramsView.vue`（`/assets/miniprograms`）**
   - 筛选条：关键词、年审预警状态（全部 / 已逾期 / 30天内临期 / 正常）、关联项目。
   - 表格列：客户名称 & 关联项目、小程序名称、AppID（等宽 + 一键复制）、AppSecret（`SecretCell`）、管理员 & 联系方式、年审到期日 & 实时倒计时状态徽标（逾期红 / 临期黄 / 正常绿）、操作（`完成年审` 快捷按钮 + 编辑/删除，仅 ADMIN）。
   - 点击「完成年审」弹出轻量确认框（默认顺延 1 年，允许微调下次年审日期），确认后立即更新状态并写审计日志。
4. **`AssetsCloudAccountsView.vue`（`/assets/cloud-accounts`，仅 ADMIN）**
   - 筛选条：关键词、云厂商。
   - 表格列：云厂商、实名主体、控制台地址（一键新窗口打开登录页）、登录账号（一键复制）、登录密码（`SecretCell`）、关联手机/邮箱、旗下关联服务器数、备注、操作（编辑/删除）。

---

## 7. 推荐实施步骤（供接手智能体按序执行）

1. **Schema & Shared**：更新 `apps/server/prisma/schema.prisma` 与 `packages/shared/src/index.ts`，执行 `pnpm db:generate && pnpm db:push` 及 `pnpm --filter @proj-manager/shared build`。
2. **Crypto & Env**：在 `apps/server/src/config/env.ts` 新增可选 `ASSET_SECRET_KEY`，在 `apps/server/src/lib/crypto.ts` 新增 `encryptAssetSecret / decryptAssetSecret / maskAssetSecret`（不动原有云效函数）。
3. **Backend Assets Module**：实现 `apps/server/src/modules/assets/{formatters,importer,exporter,routes}.ts` 并在 `apps/server/src/app.ts` 注册。
4. **Frontend Navigation & Store**：更新 `apps/web/src/api/index.ts`、`apps/web/src/stores/assets.ts`、`apps/web/src/router/index.ts`、`apps/web/src/layouts/MainLayout.vue`。
5. **Frontend Views & Components**：实现 `components/assets/*` 5 个组件和 `views/assets/*` 4 个页面。
6. **导入桌面真实台账数据**：
   - 使用已实现的 `importer.ts` 将离线台账 Excel 安全导入当前数据库。
   - 确认 4 表记录数精准为 **服务器 12 / 服务 24 / 小程序 17 / 云账号 6（共 59 条）**，且 24 条服务的 `serverId` 全部关联成功、4 条 AppSecret 已加密存库、控制台 URL 与账号无 `mailto:` 或 `[object Object]` 污染。
7. **全量验证与交付**：
   - 执行 `pnpm typecheck` 与 `pnpm build` 全部通过；
   - 若本地 `3001` 端口服务（`dist/index.js`）正在运行，构建后重启验证接口与页面；
   - 核查 `git status`，确保**不含**任何 `.xlsx` / `.env` / 临时脚本，按中文 Conventional Commits 提交并推送到远端。

---

## 8. 验收标准（Definition of Done）

- [x] **数据完整性**：台账示例 Excel 导入后（服务器、服务、小程序、云账号）完整落库，再次上传同一文件以「跳过」模式导入时 0 报错且不产生重复记录。
- [x] **关系与冲突校验**：点击 `203.0.113.10` 服务器抽屉可看到其下挂服务；打开「Redis 槽位图」选择该主机时准确标出各 DB 槽位空闲/独享/共享状态；同 IP 新增重复端口被 `409` 拦截并报出冲突服务名。
- [x] **到期预警与快捷年审**：微信小程序列表默认将逾期/30 天内临期项置顶并以红/黄倒计时标出；点击「完成年审」后到期日顺延 1 年且状态恢复正常；已标为 `DEPRECATED` 的废弃服务器（如 `198.51.100.16`）不计入服务器到期预警。
- [x] **加密与权限隔离**：数据库 `asset_mini_programs.app_secret_encrypted` 无明文；列表接口绝不返回明文密码；管理员点击复制/查看凭据可在「审计日志」查到 `COPY_SECRET`/`REVEAL_SECRET` 记录；普通成员（`MEMBER`）账号登录时左侧无「云账号」菜单、调云账号及解密接口返回 `403`、导出 Excel 不含云账号且凭据脱敏、可正常查看与新增/编辑「服务与端口」。
- [x] **工程质量**：`pnpm typecheck` 和 `pnpm build` 全绿，变更已干净提交并推送远端（无敏感文件泄露）。
