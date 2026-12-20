<div align="center">
  <img src="apps/web/src/assets/gridflow-logo.svg" width="80" height="80" alt="GridFlow Logo" />
  <h1>GridFlow · 格流</h1>
  <p><strong>类在线表格体验的轻量级研发项目管理与交付工作台</strong></p>
  <p>
    需求排期 · 看板负载 · 效能统计 · 阿里云效（Codeup / Flow）· 全栈基础设施台账 · 审计底座
  </p>
  <p>
    <img src="https://img.shields.io/badge/Vue-3.5-42b883?style=flat-square" alt="Vue 3" />
    <img src="https://img.shields.io/badge/Fastify-5-000000?style=flat-square" alt="Fastify 5" />
    <img src="https://img.shields.io/badge/Prisma-6-2D3748?style=flat-square" alt="Prisma 6" />
    <img src="https://img.shields.io/badge/License-MIT-2563eb?style=flat-square" alt="MIT License" />
  </p>
</div>

---

**GridFlow · 格流** 专为中小研发团队打造，用**类在线表格（Grid-first）**的极速交互替代脆弱的共享 Excel 与繁琐弹窗，并一站式打通需求迭代排期、阿里云效代码与流水线部署、以及团队服务器/域名/云账号资源台账。

## 核心特性

- **Grid-First 极速工作台**：无弹窗原地新增行（`Enter` 连续录入）、单击下拉秒改状态/负责人/优先级/排期、双击原地改描述、支持从 Excel/文本直接粘贴批量建行、紧凑/舒适双密度秒切、按「项目 → 功能模块」折叠分组、自动生成 `REQ/BUG/OTH-YYYYMMDD-XXXXXX` 编号。
- **趣味眼色互动登录页**：左侧字符角色实时随账号/密码输入反馈目光、掩眼回避与显隐偷看，兼顾安全感与团队温度。
- **三视图与连续双周迭代**：表格 / 状态拖拽看板 / 成员负载视图实时切换；支持未完成需求一键结转下一迭代、延期次数标记与快照留痕。
- **富文本贴图直传（华为云 OBS）**：工作项描述与备注支持 `⌘/Ctrl + V` 粘贴截图或拖拽上传，支持公开直链与私有桶服务端签名代理双模式。
- **四维 ECharts 效能仪表盘 & 汇报导出**：实时透视状态分布、项目进度、成员负荷与近 6 期交付趋势；一键导出规范 `.xlsx` 或按项目/成员聚合的日报/周报 Markdown 摘要。
- **阿里云效原生集成（Codeup / Flow）**：支持企业组织配置与成员个人 PAT AES-256-GCM 加密绑定，在工作台内按分组浏览代码库/分支/提交/MR，支持分支检索一键触发 Flow 部署、实时查看多阶段拓扑与步骤日志。
- **全栈基础设施资源台账**：
  - **服务器与面板**：集中维护主机 IP、到期临期预警、1Panel/宝塔入口与宿主机部署服务反向关联；
  - **服务与端口 & Redis 槽位图**：同宿主机端口自动防冲突校验，可视化 Redis 0~15 槽位占用全景；
  - **多主体阿里云域名 & DNS 实时探活**：一键同步多云账号域名、在线增删改查解析记录，并支持公网权威 NS 校验与实时解析延迟探活；
  - **微信小程序 & 云账号保险箱**：小程序年审到期预警；云凭据与密码采用 **AES-256-GCM** 加密落库，管理员查看/复制全链路写入审计。
- **安全审计 & 单容器自愈部署**：内置登录记录（含密码登录、Token 会话续登、失败拦截）与操作审计日志；服务端启动前自动幂等校验并补齐 MySQL 表结构（`AUTO_MIGRATE_DDL`），单容器托管前后端静态资源与 API。

## 技术栈

- **前端**：Vue 3 + TypeScript + Vite + Element Plus + UnoCSS + Pinia + ECharts
- **后端**：Node.js 22 + Fastify 5 + Prisma 6 + MySQL 8.0 + Zod + JWT
- **共享层**：`packages/shared` 统一枚举、元数据与前后端 DTO 类型

## 快速本地启动

### 1. 环境准备
- Node.js `>= 20`（推荐 22）
- pnpm `>= 10`
- MySQL `5.7+` / `8.0+`（可使用内置 `docker-compose.dev.yml` 一键拉起开发库）

### 2. 配置环境变量与数据库
```bash
# 可选：启动本地 MySQL 8.0 开发容器（默认端口 33066）
docker compose -f docker-compose.dev.yml up -d

# 复制开发环境模板并配置 DATABASE_URL 与强随机 JWT_SECRET
cp .env.development.example apps/server/.env
```

安装依赖、初始化表结构并写入默认管理员与示例项目（若未设置 `DEFAULT_ADMIN_PASSWORD`，`db:seed` 将在终端打印一次性随机初始密码）：
```bash
pnpm install --config.dangerouslyAllowAllBuilds=true
pnpm db:generate
pnpm db:push
pnpm db:comments
pnpm db:seed
```

### 3. 启动前后端开发服务
```bash
pnpm dev
```
- 前端访问：`http://localhost:5173`
- 后端健康检查：`http://localhost:3001/api/health`

## Docker 一键部署（生产环境）

```bash
cp .env.production.example .env.production
# 编辑 .env.production，务必填写强随机 JWT_SECRET、YUNXIAO_TOKEN_SECRET 与真实 DATABASE_URL
vim .env.production

# 构建并启动单容器（同时托管前端静态资源与 /api 接口，默认端口 3001）
docker compose up -d --build

# 仅首次空库初始化默认管理员与示例项目时执行一次
docker compose exec proj-manager pnpm db:seed
```

> 生产环境务必通过 `openssl rand -hex 32` 生成独立的 `JWT_SECRET`、`YUNXIAO_TOKEN_SECRET` 与 `ASSET_SECRET_KEY` 并妥善备份，切勿随意更换，否则已加密存储的凭据将无法解密。
>
> 后续版本更新（含新增数据表、字段、索引、外键或数据表/字段中文注释变更时，容器启动前会自动扫描 `information_schema` 并幂等补齐缺失 DDL 与表/字段注释，无需手动执行 `db:push` 或注释脚本；静态 SQL 注释脚本归档于 `apps/server/prisma/comments.sql`）。

## 安全说明

- 所有示例模板（`.env*.example`）均不含任何真实密钥、密码、公网 IP 或内部组织 ID；真实 `.env*` 已加入 `.gitignore` 与 `.dockerignore`。
- 成员云效 PAT、云账号密钥、服务器密码、微信小程序 `AppSecret` 及华为云 OBS AK/SK 均使用 **AES-256-GCM** 加密存储，列表接口仅返回掩码。
- 生产模式下若未设置 `JWT_SECRET`，服务端将拒绝启动。

## 开源协议

基于 [MIT License](./LICENSE) 开源。
