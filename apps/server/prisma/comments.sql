-- ============================================================================
-- GridFlow 全库数据表与字段中文注释脚本（MySQL 5.7 / 8.0 兼容）
-- ============================================================================
-- 权威源头：apps/server/src/lib/db-comments.ts（由 pnpm db:comments:generate 自动生成）
-- 自动执行：服务端启动时（AUTO_MIGRATE_DDL=true，默认开启）会自动扫描
--          information_schema 并以无损方式幂等补齐缺失或变更的表/字段注释。
-- 手动同步：推荐运行 `pnpm db:comments`（支持 `--dry-run` 预览），会按目标库
--          实际列定义无损重建 MODIFY COLUMN，不改变现有字符集/默认值/约束。
-- ============================================================================

SET NAMES utf8mb4;

-- ----------------------------------------------------------------------------
-- 用户与权限管理 (RBAC)
-- ----------------------------------------------------------------------------

-- 表：users（用户账号表（系统登录账号与基础身份信息））
ALTER TABLE `users`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `username` VARCHAR(64) NOT NULL COMMENT '登录用户名（全局唯一）',
  MODIFY COLUMN `password_hash` VARCHAR(255) NOT NULL COMMENT 'bcrypt 加密后的登录密码哈希',
  MODIFY COLUMN `real_name` VARCHAR(64) NOT NULL COMMENT '真实姓名（用于界面展示、责任人显示与成员匹配）',
  MODIFY COLUMN `role` ENUM('ADMIN', 'MEMBER') NOT NULL DEFAULT 'MEMBER' COMMENT '兼容旧版的基础角色枚举（ADMIN=管理员, MEMBER=普通成员；实际权限以多角色RBAC表为准）',
  MODIFY COLUMN `is_active` BOOLEAN NOT NULL DEFAULT true COMMENT '账号是否启用（1=启用, 0=停用；停用后拒绝鉴权）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '用户账号表（系统登录账号与基础身份信息）';

-- 表：roles（RBAC 角色定义表（支持多角色与精细化功能权限分配））
ALTER TABLE `roles`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `code` VARCHAR(64) NOT NULL COMMENT '角色唯一编码（如 SUPER_ADMIN / PM / DEV）',
  MODIFY COLUMN `name` VARCHAR(64) NOT NULL COMMENT '角色名称（全局唯一）',
  MODIFY COLUMN `description` VARCHAR(255) NULL COMMENT '角色职责说明',
  MODIFY COLUMN `color` VARCHAR(20) NOT NULL DEFAULT '#2563eb' COMMENT '角色标签展示颜色（十六进制色值，如 #2563eb）',
  MODIFY COLUMN `is_system` BOOLEAN NOT NULL DEFAULT false COMMENT '是否为系统内置角色（1=内置不可删除, 0=自定义角色）',
  MODIFY COLUMN `is_super_admin` BOOLEAN NOT NULL DEFAULT false COMMENT '是否为超级管理员角色（1=拥有全部权限并绕过细粒度校验, 0=按授权项校验）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 100 COMMENT '展示排序号（升序排列）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = 'RBAC 角色定义表（支持多角色与精细化功能权限分配）';

-- 表：api_tokens（API 令牌表（供 MCP / CLI / 脚本以个人身份调用开放接口））
ALTER TABLE `api_tokens`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `user_id` INTEGER NOT NULL COMMENT '令牌归属用户ID（关联 users.id，级联删除）',
  MODIFY COLUMN `name` VARCHAR(64) NOT NULL COMMENT '令牌名称（用户自定义，便于区分用途）',
  MODIFY COLUMN `token_hash` VARCHAR(64) NOT NULL COMMENT '令牌明文的 SHA-256 哈希（明文只在创建时返回一次）',
  MODIFY COLUMN `prefix` VARCHAR(16) NOT NULL COMMENT '令牌前缀（用于列表展示与快速识别）',
  MODIFY COLUMN `note` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '令牌备注说明',
  MODIFY COLUMN `last_used_at` DATETIME(3) NULL COMMENT '最近一次使用时间（用于失效判定与审计）',
  MODIFY COLUMN `expires_at` DATETIME(3) NULL COMMENT '过期时间（NULL 表示长期有效）',
  MODIFY COLUMN `revoked_at` DATETIME(3) NULL COMMENT '吊销时间（NULL 表示未吊销）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  COMMENT = 'API 令牌表（供 MCP / CLI / 脚本以个人身份调用开放接口）';

-- 表：role_permissions（角色与权限码关联表（RBAC 授权明细））
ALTER TABLE `role_permissions`
  MODIFY COLUMN `role_id` INTEGER NOT NULL COMMENT '角色ID（关联 roles.id，级联删除）',
  MODIFY COLUMN `permission_code` VARCHAR(64) NOT NULL COMMENT '权限标识码（对应共享权限注册表，如 work_item:write / sprint:manage）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '授权时间',
  COMMENT = '角色与权限码关联表（RBAC 授权明细）';

-- 表：user_roles（用户与角色绑定表（支持单用户多角色））
ALTER TABLE `user_roles`
  MODIFY COLUMN `user_id` INTEGER NOT NULL COMMENT '用户ID（关联 users.id，级联删除）',
  MODIFY COLUMN `role_id` INTEGER NOT NULL COMMENT '角色ID（关联 roles.id，级联删除）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '绑定时间',
  COMMENT = '用户与角色绑定表（支持单用户多角色）';

-- ----------------------------------------------------------------------------
-- 系统配置与运维审计
-- ----------------------------------------------------------------------------

-- 表：_app_schema_migrations（应用内置数据库结构迁移记录表（服务端启动自动 DDL 自愈追踪））
ALTER TABLE `_app_schema_migrations`
  MODIFY COLUMN `id` VARCHAR(100) NOT NULL COMMENT '迁移版本唯一标识（格式 YYYYMMDD_NNN_description）',
  MODIFY COLUMN `description` VARCHAR(255) NOT NULL COMMENT '迁移变更说明',
  MODIFY COLUMN `checksum` VARCHAR(64) NOT NULL COMMENT '迁移定义内容摘要（SHA-256 前16位）',
  MODIFY COLUMN `executed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最近一次执行或基线确认时间',
  COMMENT = '应用内置数据库结构迁移记录表（服务端启动自动 DDL 自愈追踪）';

-- 表：system_settings（系统键值配置表（存储运行时开关、临时导入幂等回执与第三方授权凭据））
ALTER TABLE `system_settings`
  MODIFY COLUMN `key` VARCHAR(100) NOT NULL COMMENT '配置项主键名（如 help_public_base_url / import_receipt:* 等）',
  MODIFY COLUMN `value` TEXT NOT NULL COMMENT '配置值内容（纯文本或 JSON 序列化字符串）',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '系统键值配置表（存储运行时开关、临时导入幂等回执与第三方授权凭据）';

-- 表：login_logs（系统登录审计日志表（记录密码登录与会话续登结果））
ALTER TABLE `login_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `user_id` INTEGER NULL COMMENT '关联用户ID（关联 users.id；账号不存在时为 NULL）',
  MODIFY COLUMN `username` VARCHAR(64) NOT NULL COMMENT '登录时提交的用户名',
  MODIFY COLUMN `success` BOOLEAN NOT NULL COMMENT '是否登录成功（1=成功, 0=失败）',
  MODIFY COLUMN `fail_reason` VARCHAR(32) NULL COMMENT '登录失败原因码（USER_NOT_FOUND=账号不存在, WRONG_PASSWORD=密码错误, USER_DISABLED=账号已停用, CAPTCHA_FAILED=人机验证未通过, RATE_LIMITED=登录频率受限）',
  MODIFY COLUMN `ip` VARCHAR(64) NULL COMMENT '客户端来源 IP 地址',
  MODIFY COLUMN `user_agent` VARCHAR(512) NULL COMMENT '客户端浏览器 User-Agent 信息',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '登录发生时间',
  MODIFY COLUMN `login_type` VARCHAR(16) NOT NULL DEFAULT 'PASSWORD' COMMENT '登录方式（PASSWORD=密码登录, SESSION_RESUME=会话续登）',
  COMMENT = '系统登录审计日志表（记录密码登录与会话续登结果）';

-- 表：operation_logs（系统操作审计日志表（自动记录后台写操作与关键接口调用））
ALTER TABLE `operation_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `user_id` INTEGER NULL COMMENT '操作人用户ID（关联 users.id；删除用户后置空）',
  MODIFY COLUMN `module` VARCHAR(32) NOT NULL COMMENT '所属功能模块名称（如 客户反馈 / 需求 / 迭代 / 资源台账 / 帮助中心 / 成员管理等）',
  MODIFY COLUMN `action` VARCHAR(64) NOT NULL COMMENT '具体操作名称（如 新增需求 / 触发流水线部署）',
  MODIFY COLUMN `method` VARCHAR(10) NOT NULL COMMENT 'HTTP 请求方法（POST / PUT / PATCH / DELETE 等）',
  MODIFY COLUMN `route` VARCHAR(191) NOT NULL COMMENT '匹配的后端接口路由模板（如 /api/work-items/:id）',
  MODIFY COLUMN `target_id` VARCHAR(64) NULL COMMENT '被操作业务对象ID（从路径参数提取，可为空）',
  MODIFY COLUMN `summary` TEXT NULL COMMENT '脱敏后的请求摘要 JSON（自动隐藏密码、令牌与密钥字段）',
  MODIFY COLUMN `status_code` INTEGER NOT NULL COMMENT 'HTTP 响应状态码',
  MODIFY COLUMN `duration_ms` INTEGER NOT NULL COMMENT '接口处理耗时（毫秒）',
  MODIFY COLUMN `ip` VARCHAR(64) NULL COMMENT '操作来源客户端 IP 地址',
  MODIFY COLUMN `user_agent` VARCHAR(512) NULL COMMENT '操作来源客户端 User-Agent',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '操作发生时间',
  COMMENT = '系统操作审计日志表（自动记录后台写操作与关键接口调用）';

-- ----------------------------------------------------------------------------
-- 集成配置（云效 / 对象存储）
-- ----------------------------------------------------------------------------

-- 表：yunxiao_enterprise_configs（阿里云效企业组织配置表（支持维护多套组织并切换主配置））
ALTER TABLE `yunxiao_enterprise_configs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '配置名称（便于区分不同企业或环境）',
  MODIFY COLUMN `api_base_url` VARCHAR(255) NOT NULL COMMENT '云效 OpenAPI 服务基础地址（默认 https://openapi-rdc.aliyuncs.com）',
  MODIFY COLUMN `default_org_id` VARCHAR(64) NOT NULL COMMENT '默认阿里云效企业组织 ID（organizationId）',
  MODIFY COLUMN `default_org_name` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '默认阿里云效企业组织名称',
  MODIFY COLUMN `is_primary` BOOLEAN NOT NULL DEFAULT false COMMENT '是否为主配置（1=当前默认生效配置, 0=备用）',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '阿里云效企业组织配置表（支持维护多套组织并切换主配置）';

-- 表：user_yunxiao_bindings（成员个人阿里云效 PAT 账号绑定表（一用户一条绑定记录））
ALTER TABLE `user_yunxiao_bindings`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `user_id` INTEGER NOT NULL COMMENT '系统用户ID（关联 users.id，唯一键，级联删除）',
  MODIFY COLUMN `org_id` VARCHAR(64) NOT NULL COMMENT '绑定的云效企业组织 ID',
  MODIFY COLUMN `org_name` VARCHAR(128) NULL COMMENT '绑定的云效企业组织名称',
  MODIFY COLUMN `yunxiao_user_id` VARCHAR(64) NULL COMMENT '云效平台用户 ID',
  MODIFY COLUMN `yunxiao_username` VARCHAR(128) NULL COMMENT '云效平台登录用户名',
  MODIFY COLUMN `yunxiao_name` VARCHAR(128) NULL COMMENT '云效平台用户显示姓名',
  MODIFY COLUMN `yunxiao_email` VARCHAR(128) NULL COMMENT '云效平台绑定邮箱',
  MODIFY COLUMN `token_encrypted` TEXT NOT NULL COMMENT 'AES-256-GCM 加密后的云效个人访问令牌（PAT）密文',
  MODIFY COLUMN `token_mask` VARCHAR(64) NOT NULL COMMENT '云效 PAT 脱敏展示串（仅保留首尾少量字符）',
  MODIFY COLUMN `last_verified_at` DATETIME(3) NULL COMMENT '最近一次 PAT 连通性校验通过时间',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '绑定创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '成员个人阿里云效 PAT 账号绑定表（一用户一条绑定记录）';

-- 表：storage_obs_configs（对象存储（华为云 OBS 等）多套配置表（用于截图与帮助中心媒体上传））
ALTER TABLE `storage_obs_configs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '配置名称',
  MODIFY COLUMN `provider` VARCHAR(32) NOT NULL DEFAULT '华为云 OBS' COMMENT '对象存储厂商名称（默认 华为云 OBS）',
  MODIFY COLUMN `enabled` BOOLEAN NOT NULL DEFAULT true COMMENT '是否启用该配置（1=启用, 0=停用）',
  MODIFY COLUMN `is_primary` BOOLEAN NOT NULL DEFAULT false COMMENT '是否为主存储配置（1=默认上传目标, 0=备用）',
  MODIFY COLUMN `endpoint` VARCHAR(255) NOT NULL COMMENT 'OBS 区域接入域名（Endpoint，如 obs.cn-north-4.myhuaweicloud.com）',
  MODIFY COLUMN `bucket` VARCHAR(128) NOT NULL COMMENT '对象存储桶名称（Bucket）',
  MODIFY COLUMN `path_prefix` VARCHAR(180) NOT NULL DEFAULT 'gridflow/work-items' COMMENT '对象键默认目录前缀（如 gridflow/work-items）',
  MODIFY COLUMN `custom_domain` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '自定义访问/CDN 加速域名（为空时使用 OBS 默认桶域名）',
  MODIFY COLUMN `acl` VARCHAR(32) NOT NULL DEFAULT 'none' COMMENT '上传对象的访问控制策略（none=跟随桶策略, public-read=公共读）',
  MODIFY COLUMN `access_mode` VARCHAR(16) NOT NULL DEFAULT 'public' COMMENT '文件访问模式（public=直链公开访问, proxy=经服务端代理访问）',
  MODIFY COLUMN `access_key_id_enc` TEXT NULL COMMENT 'AES-256-GCM 加密后的 Access Key ID (AK) 密文',
  MODIFY COLUMN `access_key_id_mask` VARCHAR(64) NULL COMMENT 'Access Key ID 脱敏展示串',
  MODIFY COLUMN `secret_key_enc` TEXT NULL COMMENT 'AES-256-GCM 加密后的 Secret Access Key (SK) 密文',
  MODIFY COLUMN `secret_key_mask` VARCHAR(64) NULL COMMENT 'Secret Access Key 脱敏展示串',
  MODIFY COLUMN `last_test_at` DATETIME(3) NULL COMMENT '最近一次连通性测试时间',
  MODIFY COLUMN `last_test_ok` BOOLEAN NULL COMMENT '最近一次连通性测试是否成功（1=成功, 0=失败）',
  MODIFY COLUMN `last_test_message` TEXT NULL COMMENT '最近一次连通性测试结果摘要或报错信息',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '对象存储（华为云 OBS 等）多套配置表（用于截图与帮助中心媒体上传）';

-- ----------------------------------------------------------------------------
-- 研发项目管理与迭代排期
-- ----------------------------------------------------------------------------

-- 表：projects（项目主数据表（自研产品线或客户交付项目，用于归类需求、资产与帮助站点））
ALTER TABLE `projects`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '项目名称（全局唯一）',
  MODIFY COLUMN `category` ENUM('PRODUCT', 'CUSTOMER') NOT NULL DEFAULT 'CUSTOMER' COMMENT '项目类型（PRODUCT=自研产品线, CUSTOMER=客户交付项目）',
  MODIFY COLUMN `color` VARCHAR(20) NOT NULL DEFAULT '#2563eb' COMMENT '项目标识颜色（十六进制色值，如 #2563eb）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '展示排序号（升序排列）',
  MODIFY COLUMN `is_archived` BOOLEAN NOT NULL DEFAULT false COMMENT '是否已归档（1=已归档隐藏, 0=活跃）',
  MODIFY COLUMN `dingtalk_webhook` VARCHAR(512) NULL COMMENT '钉钉群机器人 Webhook 推送地址（可选）',
  MODIFY COLUMN `dingtalk_secret` VARCHAR(255) NULL COMMENT '钉钉群机器人加签密钥（可选）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '项目主数据表（自研产品线或客户交付项目，用于归类需求、资产与帮助站点）';

-- 表：sprints（研发迭代周期表（用于双周/月度排期计划与归档统计））
ALTER TABLE `sprints`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '迭代名称（全局唯一，如 2026-12 Sprint-1）',
  MODIFY COLUMN `start_date` DATE NOT NULL COMMENT '迭代开始日期',
  MODIFY COLUMN `end_date` DATE NOT NULL COMMENT '迭代结束日期',
  MODIFY COLUMN `status` ENUM('PLANNED', 'ACTIVE', 'CLOSED') NOT NULL DEFAULT 'PLANNED' COMMENT '迭代状态（PLANNED=规划中, ACTIVE=进行中, CLOSED=已归档锁定）',
  MODIFY COLUMN `goal` VARCHAR(500) NULL COMMENT '本期迭代目标与核心交付说明',
  MODIFY COLUMN `closed_at` DATETIME(3) NULL COMMENT '迭代归档关闭时间',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '研发迭代周期表（用于双周/月度排期计划与归档统计）';

-- 表：work_items（研发需求与任务明细表（项目管理核心工作项，支持待办池与迭代排期））
ALTER TABLE `work_items`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `code` VARCHAR(64) NOT NULL COMMENT '工作项全局唯一编号（格式 REQ/BUG/OTH-YYYYMMDD-XXXXXX）',
  MODIFY COLUMN `project_id` INTEGER NOT NULL COMMENT '所属项目ID（关联 projects.id）',
  MODIFY COLUMN `module_name` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '功能模块名称（用于列表分组展示，默认空串）',
  MODIFY COLUMN `type` VARCHAR(32) NOT NULL DEFAULT 'REQ' COMMENT '工作项类型（REQ=需求, BUG=缺陷, RESEARCH=调研, OTHER=其他）',
  MODIFY COLUMN `description` TEXT NOT NULL COMMENT '需求或问题描述详情（支持内嵌 Markdown 截图链接）',
  MODIFY COLUMN `priority` ENUM('P0', 'P1', 'P2') NOT NULL DEFAULT 'P1' COMMENT '优先级（P0=最高/紧急, P1=中/重要, P2=低/一般）',
  MODIFY COLUMN `owner_id` INTEGER NULL COMMENT '负责人用户ID（关联 users.id；未指派时为 NULL）',
  MODIFY COLUMN `sprint_id` INTEGER NULL COMMENT '所属迭代ID（关联 sprints.id；NULL 表示位于产品待办池未排期）',
  MODIFY COLUMN `status` VARCHAR(32) NOT NULL DEFAULT 'UNSCHEDULED' COMMENT '当前流转状态（UNSCHEDULED=未排期, NOT_STARTED=未开始, IN_PROGRESS=开发中, INTEGRATING=联调中, COMPLETED=已完成, PENDING_RELEASE=待上线, RELEASED=已上线）',
  MODIFY COLUMN `carry_over_count` INTEGER NOT NULL DEFAULT 0 COMMENT '跨迭代累计延期结转次数',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '补充备注（支持内嵌 Markdown 截图链接）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '项目内列表排序号（升序排列，步长10）',
  MODIFY COLUMN `release_version` VARCHAR(64) NULL COMMENT '实际发版/上线版本号（可选）',
  MODIFY COLUMN `released_at` DATETIME(3) NULL COMMENT '标记已上线的时间',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（关联 users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '研发需求与任务明细表（项目管理核心工作项，支持待办池与迭代排期）';

-- 表：work_item_logs（研发工作项变更审计日志表（记录创建、字段修改、状态流转与结转轨迹））
ALTER TABLE `work_item_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `work_item_id` INTEGER NOT NULL COMMENT '关联工作项ID（关联 work_items.id，级联删除）',
  MODIFY COLUMN `operator_id` INTEGER NULL COMMENT '操作人用户ID（关联 users.id）',
  MODIFY COLUMN `action` VARCHAR(64) NOT NULL COMMENT '操作类型（如 CREATE / BATCH_CREATE / UPDATE / CARRY_OVER / IMPORT 等）',
  MODIFY COLUMN `field_name` VARCHAR(64) NULL COMMENT '变更字段名（批量创建或非单字段操作时为 NULL）',
  MODIFY COLUMN `old_value` TEXT NULL COMMENT '变更前旧值（文本化记录）',
  MODIFY COLUMN `new_value` TEXT NULL COMMENT '变更后新值或操作摘要（文本化记录）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '变更记录时间',
  COMMENT = '研发工作项变更审计日志表（记录创建、字段修改、状态流转与结转轨迹）';

-- 表：sprint_carry_over_records（迭代未完成需求结转快照记录表（留存跨期结转历史用于效能统计））
ALTER TABLE `sprint_carry_over_records`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `work_item_id` INTEGER NOT NULL COMMENT '被结转的工作项ID（关联 work_items.id，级联删除）',
  MODIFY COLUMN `from_sprint_id` INTEGER NOT NULL COMMENT '源迭代ID（关联 sprints.id，级联删除）',
  MODIFY COLUMN `to_sprint_id` INTEGER NOT NULL COMMENT '目标迭代ID（关联 sprints.id，级联删除）',
  MODIFY COLUMN `status_at_carry` VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED' COMMENT '结转发生瞬间的工作项状态快照（枚举同 work_items.status）',
  MODIFY COLUMN `operator_id` INTEGER NULL COMMENT '执行结转的操作人用户ID（关联 users.id）',
  MODIFY COLUMN `carried_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '结转执行时间',
  COMMENT = '迭代未完成需求结转快照记录表（留存跨期结转历史用于效能统计）';

-- ----------------------------------------------------------------------------
-- 资源台账管理
-- ----------------------------------------------------------------------------

-- 表：asset_cloud_accounts（资源台账-云厂商账号表（管理多主体云控制台账号与 OpenAPI 同步凭据））
ALTER TABLE `asset_cloud_accounts`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `provider` VARCHAR(32) NOT NULL COMMENT '云服务商名称（如 阿里云 / 华为云 / 腾讯云）',
  MODIFY COLUMN `entity_name` VARCHAR(128) NOT NULL COMMENT '账号归属主体名称（公司主体或客户名称）',
  MODIFY COLUMN `console_url` VARCHAR(512) NULL COMMENT '云厂商控制台登录地址',
  MODIFY COLUMN `account` VARCHAR(128) NOT NULL COMMENT '云平台登录账号（与 provider 联合唯一）',
  MODIFY COLUMN `password_encrypted` TEXT NULL COMMENT 'AES-256-GCM 加密后的控制台登录密码密文',
  MODIFY COLUMN `password_mask` VARCHAR(64) NULL COMMENT '控制台登录密码脱敏展示串',
  MODIFY COLUMN `contact` VARCHAR(128) NULL COMMENT '账号联系人或归属负责人信息',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  MODIFY COLUMN `api_enabled` BOOLEAN NOT NULL DEFAULT false COMMENT '是否启用云厂商 OpenAPI 自动同步（1=启用, 0=关闭）',
  MODIFY COLUMN `api_access_key_id_enc` TEXT NULL COMMENT 'AES-256-GCM 加密后的 OpenAPI AccessKey ID 密文',
  MODIFY COLUMN `api_access_key_id_mask` VARCHAR(64) NULL COMMENT 'OpenAPI AccessKey ID 脱敏展示串',
  MODIFY COLUMN `api_access_key_sec_enc` TEXT NULL COMMENT 'AES-256-GCM 加密后的 OpenAPI AccessKey Secret 密文',
  MODIFY COLUMN `api_access_key_sec_mask` VARCHAR(64) NULL COMMENT 'OpenAPI AccessKey Secret 脱敏展示串',
  MODIFY COLUMN `api_dns_read_only` BOOLEAN NOT NULL DEFAULT false COMMENT '该账号下云解析 DNS 是否全局设为只读保护（1=仅查看禁止修改解析, 0=允许读写）',
  MODIFY COLUMN `api_last_sync_at` DATETIME(3) NULL COMMENT '最近一次 OpenAPI 域名同步时间',
  MODIFY COLUMN `api_last_sync_status` VARCHAR(32) NULL COMMENT '最近一次 OpenAPI 同步状态（如 SUCCESS / PARTIAL / FAILED）',
  MODIFY COLUMN `api_last_sync_error` TEXT NULL COMMENT '最近一次 OpenAPI 同步失败的错误详情',
  COMMENT = '资源台账-云厂商账号表（管理多主体云控制台账号与 OpenAPI 同步凭据）';

-- 表：asset_domains（资源台账-域名与解析台账表（支持阿里云多账号同步及手工登记））
ALTER TABLE `asset_domains`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `cloud_account_id` INTEGER NULL COMMENT '所属云账号ID（关联 asset_cloud_accounts.id；手工登记可为 NULL）',
  MODIFY COLUMN `provider` VARCHAR(32) NOT NULL DEFAULT '阿里云' COMMENT '域名注册或解析服务商（默认 阿里云）',
  MODIFY COLUMN `domain_name` VARCHAR(191) NOT NULL COMMENT '域名名称（小写规范化，与 cloud_account_id 联合唯一）',
  MODIFY COLUMN `punycode` VARCHAR(191) NULL COMMENT '中文/国际化域名的 Punycode 编码',
  MODIFY COLUMN `source` ENUM('BOTH', 'ALIDNS_ONLY', 'DOMAIN_ONLY', 'MANUAL') NOT NULL DEFAULT 'MANUAL' COMMENT '域名数据来源（BOTH=注册+解析均同步, ALIDNS_ONLY=仅解析托管, DOMAIN_ONLY=仅注册域名, MANUAL=手工登记）',
  MODIFY COLUMN `sync_status` ENUM('ACTIVE', 'REMOVED') NOT NULL DEFAULT 'ACTIVE' COMMENT '云端同步状态（ACTIVE=云端有效/在册, REMOVED=上次同步发现已在云端移除）',
  MODIFY COLUMN `alidns_domain_id` VARCHAR(64) NULL COMMENT '阿里云云解析 DNS 侧的 DomainId',
  MODIFY COLUMN `domain_instance_id` VARCHAR(64) NULL COMMENT '阿里云域名注册侧的实例 ID（InstanceId）',
  MODIFY COLUMN `dns_servers_json` TEXT NULL COMMENT '期望权威 DNS 服务器列表（JSON 字符串数组）',
  MODIFY COLUMN `record_count` INTEGER NOT NULL DEFAULT 0 COMMENT '该域名下的 DNS 解析记录条数',
  MODIFY COLUMN `version_code` VARCHAR(64) NULL COMMENT '云解析套餐版本名称或编码（如 免费版 / 个人版 / 企业标准版）',
  MODIFY COLUMN `register_at` DATE NULL COMMENT '域名注册日期',
  MODIFY COLUMN `expire_at` DATE NULL COMMENT '域名到期日期（用于临期续费告警）',
  MODIFY COLUMN `domain_status` VARCHAR(64) NULL COMMENT '域名注册状态（如 正常 / 急需续费 / 赎回期等）',
  MODIFY COLUMN `is_read_only` BOOLEAN NOT NULL DEFAULT false COMMENT '单域名解析只读保护开关（1=禁止通过平台增删改DNS记录, 0=允许）',
  MODIFY COLUMN `project_id` INTEGER NULL COMMENT '兼容旧版的主关联项目ID（关联 projects.id；多项目关联见 asset_domain_projects）',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `last_synced_at` DATETIME(3) NULL COMMENT '最近一次从云端同步元数据时间',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '资源台账-域名与解析台账表（支持阿里云多账号同步及手工登记）';

-- 表：asset_domain_projects（域名与项目多对多关联表（支持单域名服务多个项目））
ALTER TABLE `asset_domain_projects`
  MODIFY COLUMN `domain_id` INTEGER NOT NULL COMMENT '域名台账ID（关联 asset_domains.id，级联删除）',
  MODIFY COLUMN `project_id` INTEGER NOT NULL COMMENT '关联项目ID（关联 projects.id，级联删除）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '关联建立时间',
  COMMENT = '域名与项目多对多关联表（支持单域名服务多个项目）';

-- 表：asset_servers（资源台账-服务器与运维面板表（管理主机公内网IP、到期日、SSH 与面板凭据））
ALTER TABLE `asset_servers`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '服务器名称或别名',
  MODIFY COLUMN `provider` VARCHAR(32) NOT NULL COMMENT '所属云厂商或机房名称（如 阿里云 / 华为云 / 本地机房）',
  MODIFY COLUMN `ip` VARCHAR(64) NOT NULL COMMENT '服务器公网或主访问 IP 地址（全局唯一）',
  MODIFY COLUMN `env` ENUM('PROD', 'STAGING', 'TEST', 'GRAY') NOT NULL DEFAULT 'PROD' COMMENT '运行环境（PROD=生产, STAGING=预发布, TEST=测试, GRAY=灰度）',
  MODIFY COLUMN `purpose` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '服务器用途说明（承载的核心业务与中间件描述）',
  MODIFY COLUMN `status` ENUM('ACTIVE', 'DEPRECATED') NOT NULL DEFAULT 'ACTIVE' COMMENT '服务器生命周期状态（ACTIVE=运行中, DEPRECATED=已废弃）',
  MODIFY COLUMN `expire_at` DATE NULL COMMENT '服务器到期续费日期（用于临期提醒）',
  MODIFY COLUMN `ssh_port` INTEGER NOT NULL DEFAULT 22 COMMENT 'SSH 连接端口号（默认 22）',
  MODIFY COLUMN `ssh_account` VARCHAR(64) NULL COMMENT '默认 SSH 登录用户名（如 root）',
  MODIFY COLUMN `ssh_password_encrypted` TEXT NULL COMMENT 'AES-256-GCM 加密后的默认 SSH 登录密码密文',
  MODIFY COLUMN `ssh_password_mask` VARCHAR(64) NULL COMMENT '默认 SSH 密码脱敏展示串',
  MODIFY COLUMN `panel_type` ENUM('ONE_PANEL', 'BT', 'NONE') NOT NULL DEFAULT 'NONE' COMMENT '运维面板类型（ONE_PANEL=1Panel, BT=宝塔面板, NONE=无面板）',
  MODIFY COLUMN `panel_url` VARCHAR(512) NULL COMMENT '运维面板访问地址',
  MODIFY COLUMN `panel_account` VARCHAR(64) NULL COMMENT '运维面板登录账号',
  MODIFY COLUMN `panel_password_encrypted` TEXT NULL COMMENT 'AES-256-GCM 加密后的运维面板登录密码密文',
  MODIFY COLUMN `panel_password_mask` VARCHAR(64) NULL COMMENT '运维面板密码脱敏展示串',
  MODIFY COLUMN `project_id` INTEGER NULL COMMENT '归属项目ID（关联 projects.id）',
  MODIFY COLUMN `cloud_account_id` INTEGER NULL COMMENT '归属云账号ID（关联 asset_cloud_accounts.id）',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  MODIFY COLUMN `internal_ip` VARCHAR(64) NULL COMMENT '服务器 VPC 内网 IP 地址（在线日志 SSH 连接时优先走内网）',
  COMMENT = '资源台账-服务器与运维面板表（管理主机公内网IP、到期日、SSH 与面板凭据）';

-- 表：user_server_ssh_credentials（成员个人服务器 SSH 凭据托管表（查看在线日志时优先使用个人加密凭据））
ALTER TABLE `user_server_ssh_credentials`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `user_id` INTEGER NOT NULL COMMENT '系统用户ID（关联 users.id，与 server_id 联合唯一，级联删除）',
  MODIFY COLUMN `server_id` INTEGER NOT NULL COMMENT '服务器台账ID（关联 asset_servers.id，级联删除）',
  MODIFY COLUMN `ssh_account` VARCHAR(64) NOT NULL COMMENT '个人 SSH 登录用户名',
  MODIFY COLUMN `ssh_password_encrypted` TEXT NOT NULL COMMENT 'AES-256-GCM 加密后的个人 SSH 密码密文',
  MODIFY COLUMN `ssh_password_mask` VARCHAR(64) NOT NULL COMMENT '个人 SSH 密码脱敏展示串',
  MODIFY COLUMN `last_verified_at` DATETIME(3) NULL COMMENT '最近一次 SSH 登录认证成功时间',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '成员个人服务器 SSH 凭据托管表（查看在线日志时优先使用个人加密凭据）';

-- 表：asset_services（资源台账-部署服务与端口/Redis 分配表（防范宿主机端口与 Redis DB 槽位冲突））
ALTER TABLE `asset_services`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(128) NOT NULL COMMENT '服务或应用名称',
  MODIFY COLUMN `system_module` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '所属系统或业务模块名',
  MODIFY COLUMN `server_id` INTEGER NULL COMMENT '所在服务器ID（关联 asset_servers.id）',
  MODIFY COLUMN `host_ip` VARCHAR(64) NOT NULL COMMENT '部署宿主机 IP 地址（与 port 联合唯一）',
  MODIFY COLUMN `port` INTEGER NOT NULL COMMENT '服务监听端口号',
  MODIFY COLUMN `redis_host` VARCHAR(64) NULL COMMENT '所连接的 Redis 实例地址（用于槽位矩阵防冲突）',
  MODIFY COLUMN `redis_db` INTEGER NULL COMMENT '所占用的 Redis 数据库编号（如 0~15，可为空）',
  MODIFY COLUMN `env` ENUM('PROD', 'STAGING', 'TEST', 'GRAY') NOT NULL DEFAULT 'PROD' COMMENT '运行环境（PROD=生产, STAGING=预发布, TEST=测试, GRAY=灰度）',
  MODIFY COLUMN `project_id` INTEGER NULL COMMENT '归属项目ID（关联 projects.id）',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '资源台账-部署服务与端口/Redis 分配表（防范宿主机端口与 Redis DB 槽位冲突）';

-- 表：asset_mini_programs（资源台账-微信小程序资产表（管理 AppID/Secret 密文与年审到期日））
ALTER TABLE `asset_mini_programs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `customer_name` VARCHAR(128) NOT NULL COMMENT '所属客户或主体名称',
  MODIFY COLUMN `name` VARCHAR(128) NOT NULL COMMENT '微信小程序名称',
  MODIFY COLUMN `app_id` VARCHAR(64) NOT NULL COMMENT '微信小程序 AppID（全局唯一）',
  MODIFY COLUMN `app_secret_encrypted` TEXT NULL COMMENT 'AES-256-GCM 加密后的小程序 AppSecret 密文',
  MODIFY COLUMN `app_secret_mask` VARCHAR(64) NULL COMMENT '小程序 AppSecret 脱敏展示串',
  MODIFY COLUMN `admin_name` VARCHAR(64) NULL COMMENT '小程序管理员姓名',
  MODIFY COLUMN `admin_contact` VARCHAR(128) NULL COMMENT '小程序管理员联系方式（电话/微信）',
  MODIFY COLUMN `annual_review_date` DATE NULL COMMENT '微信认证/年审到期日期（用于临期提醒）',
  MODIFY COLUMN `project_id` INTEGER NULL COMMENT '归属项目ID（关联 projects.id）',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '备注说明',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL COMMENT '最后更新时间',
  COMMENT = '资源台账-微信小程序资产表（管理 AppID/Secret 密文与年审到期日）';

-- 表：asset_audit_logs（资源台账敏感操作审计日志表（记录密文查看、凭据变更、DNS 解析操作与导入导出））
ALTER TABLE `asset_audit_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `operator_id` INTEGER NULL COMMENT '操作人用户ID（关联 users.id）',
  MODIFY COLUMN `target_type` ENUM('SERVER', 'SERVICE', 'MINI_PROGRAM', 'CLOUD_ACCOUNT', 'DOMAIN', 'DNS_RECORD', 'LEDGER') NOT NULL COMMENT '审计对象类型（SERVER=服务器, SERVICE=服务, MINI_PROGRAM=小程序, CLOUD_ACCOUNT=云账号, DOMAIN=域名, DNS_RECORD=解析记录, LEDGER=台账批量操作）',
  MODIFY COLUMN `target_id` INTEGER NULL COMMENT '审计对象主键ID（批量或无单对象时为 NULL）',
  MODIFY COLUMN `target_label` VARCHAR(191) NOT NULL COMMENT '审计对象可读名称标识（如服务器IP、域名或小程序名称）',
  MODIFY COLUMN `action` VARCHAR(64) NOT NULL COMMENT '具体审计动作（如 VIEW_SECRET / CREATE / UPDATE / DELETE / SYNC / DNS_ADD 等）',
  MODIFY COLUMN `detail` TEXT NULL COMMENT '操作变更详情描述',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '审计记录时间',
  COMMENT = '资源台账敏感操作审计日志表（记录密文查看、凭据变更、DNS 解析操作与导入导出）';

-- ----------------------------------------------------------------------------
-- 客户反馈与需求协同
-- ----------------------------------------------------------------------------

-- 表：customer_feedback_boards（客户反馈本主表（按客户维度组织需求反馈收集与对外公开分享门户））
ALTER TABLE `customer_feedback_boards`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '客户反馈本名称（全局唯一，通常为客户名称）',
  MODIFY COLUMN `code` VARCHAR(32) NOT NULL COMMENT '反馈本短编码（全局唯一，大写前缀，用于拼接展示编号如 DEMO-001）',
  MODIFY COLUMN `default_project_id` INTEGER NULL COMMENT '默认关联研发项目ID（关联 projects.id，转研发需求时预填）',
  MODIFY COLUMN `owner_id` INTEGER NULL COMMENT '反馈本负责人用户ID（关联 users.id）',
  MODIFY COLUMN `color` VARCHAR(20) NOT NULL DEFAULT '#2563eb' COMMENT '反馈本主题标签颜色（十六进制色值）',
  MODIFY COLUMN `external_doc_url` VARCHAR(512) NULL COMMENT '关联的外部在线文档地址（如历史腾讯文档链接）',
  MODIFY COLUMN `auto_release_on_work_items_done` BOOLEAN NOT NULL DEFAULT true COMMENT '关联研发需求全部上线时是否自动将反馈置为已上线（1=自动置为RELEASED, 0=仅置为COMPLETED）',
  MODIFY COLUMN `share_enabled` BOOLEAN NOT NULL DEFAULT false COMMENT '是否开启对外公开分享门户（1=开启, 0=关闭）',
  MODIFY COLUMN `share_token` VARCHAR(64) NULL COMMENT '公开分享访问令牌（全局唯一，用于构造公开门户 URL）',
  MODIFY COLUMN `share_passcode` VARCHAR(32) NULL COMMENT '公开分享门户访问口令（可选，为空表示免密访问）',
  MODIFY COLUMN `allow_public_submit` BOOLEAN NOT NULL DEFAULT false COMMENT '是否允许客户在公开门户自助提交新反馈（1=允许, 0=仅查看）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '展示排序号（升序排列）',
  MODIFY COLUMN `is_archived` BOOLEAN NOT NULL DEFAULT false COMMENT '是否已归档（1=已归档, 0=活跃）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '客户反馈本主表（按客户维度组织需求反馈收集与对外公开分享门户）';

-- 表：customer_feedback_sections（客户反馈本专题/分组表（对应表格 Sheet 或业务子系统分类））
ALTER TABLE `customer_feedback_sections`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `board_id` INTEGER NOT NULL COMMENT '所属反馈本ID（关联 customer_feedback_boards.id，级联删除）',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '专题名称（同一反馈本内唯一）',
  MODIFY COLUMN `default_project_id` INTEGER NULL COMMENT '该专题转研发需求时的默认关联项目ID（关联 projects.id，优先于反馈本默认项目）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '展示排序号（升序排列）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '客户反馈本专题/分组表（对应表格 Sheet 或业务子系统分类）';

-- 表：customer_releases（客户反馈发版记录表（面向客户交付的阶段性版本发布说明））
ALTER TABLE `customer_releases`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `board_id` INTEGER NOT NULL COMMENT '所属反馈本ID（关联 customer_feedback_boards.id，级联删除）',
  MODIFY COLUMN `version` VARCHAR(64) NOT NULL COMMENT '发布版本号（同一反馈本内唯一，如 v1.2.0）',
  MODIFY COLUMN `released_at` DATE NOT NULL COMMENT '实际发布日期',
  MODIFY COLUMN `summary` TEXT NOT NULL COMMENT '本次版本更新说明与交付摘要',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（关联 users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '客户反馈发版记录表（面向客户交付的阶段性版本发布说明）';

-- 表：customer_feedback_items（客户反馈条目明细表（全流程跟踪客户需求、缺陷、优化与咨询））
ALTER TABLE `customer_feedback_items`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `board_id` INTEGER NOT NULL COMMENT '所属反馈本ID（关联 customer_feedback_boards.id，级联删除）',
  MODIFY COLUMN `section_id` INTEGER NULL COMMENT '所属专题分组ID（关联 customer_feedback_sections.id；可为空）',
  MODIFY COLUMN `seq_no` INTEGER NOT NULL COMMENT '反馈本内递增序号（与 board_id 联合唯一，结合 board.code 组成展示编号）',
  MODIFY COLUMN `module_name` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '涉及的功能模块名称',
  MODIFY COLUMN `reporter_name` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '客户提报人姓名',
  MODIFY COLUMN `reporter_contact` VARCHAR(128) NULL COMMENT '提报人联系方式（电话/微信/邮箱，可选，公开门户不暴露）',
  MODIFY COLUMN `reported_at` DATE NOT NULL COMMENT '客户提出反馈的日期',
  MODIFY COLUMN `type` ENUM('REQ', 'BUG', 'OPT', 'CONSULT') NOT NULL DEFAULT 'REQ' COMMENT '反馈类型（REQ=需求, BUG=缺陷, OPT=优化, CONSULT=咨询）',
  MODIFY COLUMN `content` TEXT NOT NULL COMMENT '客户反馈具体描述内容（支持内嵌 Markdown 截图）',
  MODIFY COLUMN `priority` ENUM('P0', 'P1', 'P2') NOT NULL DEFAULT 'P1' COMMENT '评估优先级（P0=高, P1=中, P2=低）',
  MODIFY COLUMN `status` ENUM('PENDING', 'CONFIRMED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'RELEASED', 'DEFERRED', 'REJECTED') NOT NULL DEFAULT 'PENDING' COMMENT '处理状态（PENDING=待确认, CONFIRMED=已确认, SCHEDULED=已排期, IN_PROGRESS=处理中, COMPLETED=已完成, RELEASED=已上线, DEFERRED=暂缓处理, REJECTED=不处理）',
  MODIFY COLUMN `auto_sync_status` BOOLEAN NOT NULL DEFAULT true COMMENT '是否根据关联研发需求进展自动联动更新状态（1=自动联动, 0=仅人工维护）',
  MODIFY COLUMN `planned_release_hint` VARCHAR(120) NULL COMMENT '计划发布时间或版本提示（对外展示给客户，如 12月底版本）',
  MODIFY COLUMN `estimated_days` DECIMAL(6, 1) NULL COMMENT '内部评估预估工作量（人天，保留1位小数）',
  MODIFY COLUMN `customer_reply` TEXT NULL COMMENT '面向客户公开展示的官方答复与处理说明',
  MODIFY COLUMN `internal_note` TEXT NULL COMMENT '仅内部研发/产品可见的评估备注（公开门户严格隐藏）',
  MODIFY COLUMN `release_id` INTEGER NULL COMMENT '归属的客户发版记录ID（关联 customer_releases.id）',
  MODIFY COLUMN `source` ENUM('INTERNAL', 'IMPORT', 'PUBLIC_FORM') NOT NULL DEFAULT 'INTERNAL' COMMENT '反馈录入来源（INTERNAL=内部登记, IMPORT=表格/腾讯文档导入, PUBLIC_FORM=客户门户提单）',
  MODIFY COLUMN `closed_at` DATETIME(3) NULL COMMENT '进入终态（已上线/暂缓/不处理）的关闭时间',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '列表排序号（升序排列）',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '录入人用户ID（关联 users.id；客户公开提单时为 NULL）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '客户反馈条目明细表（全流程跟踪客户需求、缺陷、优化与咨询）';

-- 表：feedback_work_item_links（客户反馈与研发工作项多对多关联表（打通客户侧反馈与研发迭代排期））
ALTER TABLE `feedback_work_item_links`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `feedback_id` INTEGER NOT NULL COMMENT '客户反馈条目ID（关联 customer_feedback_items.id，级联删除）',
  MODIFY COLUMN `work_item_id` INTEGER NOT NULL COMMENT '研发工作项ID（关联 work_items.id，级联删除）',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '建立关联的操作人用户ID（关联 users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '关联建立时间',
  COMMENT = '客户反馈与研发工作项多对多关联表（打通客户侧反馈与研发迭代排期）';

-- 表：customer_feedback_logs（客户反馈变更追踪日志表（记录状态流转、自动联动与字段变更））
ALTER TABLE `customer_feedback_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `feedback_id` INTEGER NOT NULL COMMENT '关联客户反馈条目ID（关联 customer_feedback_items.id，级联删除）',
  MODIFY COLUMN `operator_id` INTEGER NULL COMMENT '操作人用户ID（关联 users.id；系统自动联动或公开提单时为 NULL）',
  MODIFY COLUMN `operator_label` VARCHAR(64) NOT NULL DEFAULT '系统' COMMENT '操作人展示名称（真实姓名、客户名或「系统」）',
  MODIFY COLUMN `action` VARCHAR(64) NOT NULL COMMENT '操作类型（如 CREATE / UPDATE / STATUS_CHANGE / AUTO_SYNC_STATUS / LINK_WORK_ITEM 等）',
  MODIFY COLUMN `field_name` VARCHAR(64) NULL COMMENT '变更字段名（可为空）',
  MODIFY COLUMN `old_value` TEXT NULL COMMENT '变更前旧值',
  MODIFY COLUMN `new_value` TEXT NULL COMMENT '变更后新值或操作摘要',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '日志记录时间',
  COMMENT = '客户反馈变更追踪日志表（记录状态流转、自动联动与字段变更）';

-- ----------------------------------------------------------------------------
-- 帮助中心与客户公开门户
-- ----------------------------------------------------------------------------

-- 表：help_sites（帮助中心-客户站点与产线基线配置表（管理各客户独立门户与产线通用基线））
ALTER TABLE `help_sites`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `name` VARCHAR(120) NOT NULL COMMENT '帮助站点名称（展示于门户标题与后台台账）',
  MODIFY COLUMN `product_line` VARCHAR(80) NOT NULL COMMENT '所属产品线名称（同产线客户专版可继承该产线通用基线文档与发布日志）',
  MODIFY COLUMN `customer_name` VARCHAR(120) NOT NULL COMMENT '客户名称（产线通用基线通常命名为「通用版」）',
  MODIFY COLUMN `slug` VARCHAR(120) NOT NULL COMMENT '站点 URL 友好标识（全局唯一）',
  MODIFY COLUMN `share_token` VARCHAR(40) NOT NULL COMMENT '客户公开帮助中心访问令牌（全局唯一，用于公开门户路径）',
  MODIFY COLUMN `description` TEXT NOT NULL COMMENT '站点简介与门户首屏描述文案',
  MODIFY COLUMN `is_general` BOOLEAN NOT NULL DEFAULT false COMMENT '是否为所属产品线的通用基线站点（1=通用基线, 0=客户专版）',
  MODIFY COLUMN `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE' COMMENT '站点状态（ACTIVE=启用公开访问, DISABLED=停用）',
  MODIFY COLUMN `linked_project_id` INTEGER NULL COMMENT '关联的研发项目ID（关联 projects.id，便于汇总更新亮点）',
  MODIFY COLUMN `linked_feedback_board_id` INTEGER NULL COMMENT '关联的客户反馈本ID（关联 customer_feedback_boards.id，便于提炼发版亮点）',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（关联 users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '帮助中心-客户站点与产线基线配置表（管理各客户独立门户与产线通用基线）';

-- 表：help_releases（帮助中心-版本发布日志表（面向客户公开展示的产品更新公告））
ALTER TABLE `help_releases`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `site_id` INTEGER NOT NULL COMMENT '所属帮助站点ID（关联 help_sites.id，级联删除）',
  MODIFY COLUMN `version` VARCHAR(80) NOT NULL COMMENT '版本号（如 v2.3.0 / 2026.12.14）',
  MODIFY COLUMN `title` VARCHAR(200) NOT NULL COMMENT '发布日志标题',
  MODIFY COLUMN `release_type` ENUM('FEATURE', 'MAJOR', 'MINOR', 'PATCH') NOT NULL DEFAULT 'FEATURE' COMMENT '发布类型（FEATURE=功能发布, MAJOR=重大版本, MINOR=功能优化, PATCH=问题修复）',
  MODIFY COLUMN `release_date` DATE NOT NULL COMMENT '版本发布日期',
  MODIFY COLUMN `status` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT' COMMENT '发布状态（DRAFT=草稿仅内部可见, PUBLISHED=已发布公开可见, ARCHIVED=已归档）',
  MODIFY COLUMN `summary` TEXT NOT NULL COMMENT '版本发布概述说明',
  MODIFY COLUMN `highlights_json` TEXT NOT NULL COMMENT '本次版本核心更新亮点列表（JSON 字符串数组）',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（关联 users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '帮助中心-版本发布日志表（面向客户公开展示的产品更新公告）';

-- 表：help_doc_categories（帮助中心-文档栏目树表（支持多级父子目录与全局/站内作用域））
ALTER TABLE `help_doc_categories`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `site_id` INTEGER NULL COMMENT '所属帮助站点ID（关联 help_sites.id；NULL 表示全局共享栏目，对所有站点可见）',
  MODIFY COLUMN `parent_id` INTEGER NULL COMMENT '父级栏目ID（自关联 help_doc_categories.id；NULL 表示顶级目录，级联删除）',
  MODIFY COLUMN `name` VARCHAR(120) NOT NULL COMMENT '栏目名称',
  MODIFY COLUMN `slug` VARCHAR(120) NOT NULL COMMENT '栏目路径标识（URL 友好短码）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '同级栏目展示排序号（升序排列）',
  MODIFY COLUMN `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE' COMMENT '栏目状态（ACTIVE=启用展示, DISABLED=停用隐藏）',
  MODIFY COLUMN `is_default_open` BOOLEAN NOT NULL DEFAULT true COMMENT '客户端侧边栏导航默认是否展开（1=默认展开, 0=默认折叠）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '帮助中心-文档栏目树表（支持多级父子目录与全局/站内作用域）';

-- 表：help_docs（帮助中心-帮助文档内容表（支持全局、产线通用基线与客户专版三级继承覆写））
ALTER TABLE `help_docs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `site_id` INTEGER NULL COMMENT '所属帮助站点ID（关联 help_sites.id；NULL 表示全局通用文档）',
  MODIFY COLUMN `category_id` INTEGER NOT NULL COMMENT '所属文档栏目ID（关联 help_doc_categories.id，级联删除）',
  MODIFY COLUMN `title` VARCHAR(200) NOT NULL COMMENT '文档标题',
  MODIFY COLUMN `slug` VARCHAR(160) NOT NULL COMMENT '文档 URL 路径标识（同站内配合栏目定位，专版同 slug 可覆写通用文档）',
  MODIFY COLUMN `summary` TEXT NOT NULL COMMENT '文档内容摘要（用于列表卡片与搜索结果展示）',
  MODIFY COLUMN `content` MEDIUMTEXT NOT NULL COMMENT '文档正文内容（Markdown 富文本，MEDIUMTEXT）',
  MODIFY COLUMN `status` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT' COMMENT '文档发布状态（DRAFT=草稿, PUBLISHED=已发布, ARCHIVED=已归档）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '栏目内展示排序号（升序排列）',
  MODIFY COLUMN `is_pinned` BOOLEAN NOT NULL DEFAULT false COMMENT '是否置顶展示（1=置顶优先展示, 0=普通）',
  MODIFY COLUMN `internal_note` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '仅内部维护人员可见的备注（客户公开门户不返回）',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（关联 users.id）',
  MODIFY COLUMN `updated_by_id` INTEGER NULL COMMENT '最后编辑人用户ID（关联 users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '帮助中心-帮助文档内容表（支持全局、产线通用基线与客户专版三级继承覆写）';

-- 表：help_export_jobs（帮助中心-整站文档异步导出任务表（支持客户门户导出 PDF / Markdown 手册））
ALTER TABLE `help_export_jobs`
  MODIFY COLUMN `id` VARCHAR(32) NOT NULL COMMENT '导出任务唯一ID（32位随机十六进制字符串）',
  MODIFY COLUMN `site_id` INTEGER NOT NULL COMMENT '导出的帮助站点ID（关联 help_sites.id，级联删除）',
  MODIFY COLUMN `access_token` VARCHAR(40) NOT NULL COMMENT '创建任务时对应的站点公开分享令牌快照（用于鉴权校验）',
  MODIFY COLUMN `owner` VARCHAR(32) NOT NULL COMMENT '客户端访客会话标识（32位随机十六进制 Cookie 串，用于隔离不同访客的导出记录）',
  MODIFY COLUMN `format` VARCHAR(8) NOT NULL COMMENT '导出文件格式（pdf=PDF手册, md=Markdown文档）',
  MODIFY COLUMN `status` VARCHAR(12) NOT NULL DEFAULT 'queued' COMMENT '任务执行状态（queued=排队中, running=生成中, ready=已完成可下载, failed=执行失败, expired=缓存已过期）',
  MODIFY COLUMN `progress` INTEGER NOT NULL DEFAULT 0 COMMENT '任务处理进度百分比（0~100）',
  MODIFY COLUMN `attempts` INTEGER NOT NULL DEFAULT 0 COMMENT '已尝试执行次数（用于异常重试上限控制）',
  MODIFY COLUMN `filename` VARCHAR(255) NULL COMMENT '生成的下载文件名（如 站点名_帮助文档_20261215.pdf）',
  MODIFY COLUMN `error_message` TEXT NULL COMMENT '导出失败时的错误详情信息',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '任务创建时间',
  MODIFY COLUMN `finished_at` DATETIME(3) NULL COMMENT '任务完成或失败结束时间',
  COMMENT = '帮助中心-整站文档异步导出任务表（支持客户门户导出 PDF / Markdown 手册）';

-- ----------------------------------------------------------------------------
-- 产品演示门户
-- ----------------------------------------------------------------------------

-- 表：demo_portal_products（产品演示门户-产品线与演示环境配置表（存储PC入口、价值点、AES加密演示凭据与小程序体验码））
ALTER TABLE `demo_portal_products`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `code` VARCHAR(32) NOT NULL COMMENT '产品唯一编码（如 hospital / erp）',
  MODIFY COLUMN `theme` VARCHAR(16) NOT NULL DEFAULT 'light' COMMENT '门户卡片视觉主题（light=纯瓷白, tint=浅云灰）',
  MODIFY COLUMN `index_label` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '卡片角标序号（如 01 · HOSPITAL LINE）',
  MODIFY COLUMN `audience` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '目标客户与受众群体说明',
  MODIFY COLUMN `product_name` VARCHAR(100) NOT NULL COMMENT '产品全称',
  MODIFY COLUMN `thesis` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '一句话核心定位阐述',
  MODIFY COLUMN `value_points_json` TEXT NOT NULL COMMENT '核心价值点数组 JSON（[{head, sub}]）',
  MODIFY COLUMN `pc_url` VARCHAR(512) NOT NULL COMMENT 'PC 演示展示地址（兼作定时探活目标 URL）',
  MODIFY COLUMN `pc_entry_url` VARCHAR(512) NOT NULL COMMENT 'PC 一键打开跳转入口地址',
  MODIFY COLUMN `sub_links_json` TEXT NOT NULL COMMENT '亮点子入口数组 JSON（[{label, url}]）',
  MODIFY COLUMN `tenant_name` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '默认演示租户名称',
  MODIFY COLUMN `demo_username` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '默认演示登录账号',
  MODIFY COLUMN `demo_password_enc` VARCHAR(512) NOT NULL DEFAULT '' COMMENT 'AES-256-GCM 加密后的演示登录密码（iv:tag:cipher）',
  MODIFY COLUMN `miniapp_name` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '配套微信小程序名称',
  MODIFY COLUMN `miniapp_desc` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '微信小程序一句话功能简介',
  MODIFY COLUMN `miniapp_qr_url` VARCHAR(512) NOT NULL DEFAULT '' COMMENT '微信小程序码图片访问地址（华为云 OBS）',
  MODIFY COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0 COMMENT '门户展示排序号（升序排列）',
  MODIFY COLUMN `is_enabled` BOOLEAN NOT NULL DEFAULT true COMMENT '是否启用并在公开门户展示（1=启用, 0=停用）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最后更新时间',
  COMMENT = '产品演示门户-产品线与演示环境配置表（存储PC入口、价值点、AES加密演示凭据与小程序体验码）';

-- 表：demo_portal_health_logs（产品演示门户-演示环境定时探活日志表（保留近30天））
ALTER TABLE `demo_portal_health_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `product_code` VARCHAR(32) NOT NULL COMMENT '关联演示产品编码（demo_portal_products.code）',
  MODIFY COLUMN `target_url` VARCHAR(512) NOT NULL COMMENT '本次探活检测的目标 URL',
  MODIFY COLUMN `http_status` INTEGER NOT NULL DEFAULT 0 COMMENT 'HTTP 响应状态码（0表示超时或网络不可达）',
  MODIFY COLUMN `latency_ms` INTEGER NOT NULL DEFAULT 0 COMMENT '响应耗时（毫秒）',
  MODIFY COLUMN `is_healthy` BOOLEAN NOT NULL DEFAULT true COMMENT '探测是否健康（1=正常, 0=异常）',
  MODIFY COLUMN `error_msg` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '探测异常原因摘要',
  MODIFY COLUMN `checked_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '探测执行时间',
  COMMENT = '产品演示门户-演示环境定时探活日志表（保留近30天）';

-- 表：demo_portal_audit_logs（产品演示门户-公开门户口令解锁安全审计日志表）
ALTER TABLE `demo_portal_audit_logs`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `action` VARCHAR(32) NOT NULL COMMENT '安全事件动作（UNLOCK / UNLOCK_FAIL / LOCK 等）',
  MODIFY COLUMN `client_ip` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '客户端来源 IP 地址',
  MODIFY COLUMN `user_agent` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '客户端浏览器 User-Agent',
  MODIFY COLUMN `detail` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '操作摘要信息（禁止记录明文密码或口令）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '事件发生时间',
  COMMENT = '产品演示门户-公开门户口令解锁安全审计日志表';

-- ----------------------------------------------------------------------------
-- 应用版本与热更新
-- ----------------------------------------------------------------------------

-- 表：app_release_applications（应用版本发布-客户端应用注册表（管理多端 APP 与关联研发项目））
ALTER TABLE `app_release_applications`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `app_key` VARCHAR(64) NOT NULL COMMENT '应用唯一标识（客户端检查更新接口入参，如 gridflow-app）',
  MODIFY COLUMN `name` VARCHAR(100) NOT NULL COMMENT '应用展示名称（如 示例APP）',
  MODIFY COLUMN `description` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '应用简介与使用场景说明',
  MODIFY COLUMN `project_id` INTEGER NULL COMMENT '关联研发项目ID（projects.id，用于引入需求发版要点）',
  MODIFY COLUMN `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE' COMMENT '应用状态（ACTIVE=启用, DISABLED=停用）',
  MODIFY COLUMN `remark` TEXT NULL COMMENT '内部备注信息',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '更新时间',
  MODIFY COLUMN `uni_app_id` VARCHAR(64) NULL AFTER `app_key` COMMENT 'UniApp 应用标识（兼容旧版客户端检查更新入参 appId，如 __UNI__DEMO001）',
  MODIFY COLUMN `package_name` VARCHAR(128) NULL AFTER `uni_app_id` COMMENT '客户端应用包名 / Bundle ID（如 com.example.app，用于应用市场跳转）',
  COMMENT = '应用版本发布-客户端应用注册表（管理多端 APP 与关联研发项目）';

-- 表：app_release_packages（应用版本发布-热更新与整包版本台账表（支持 WGT/APK/IPA/HAP/STORE、灰度放量与回滚））
ALTER TABLE `app_release_packages`
  MODIFY COLUMN `id` INTEGER NOT NULL AUTO_INCREMENT COMMENT '主键ID',
  MODIFY COLUMN `app_id` INTEGER NOT NULL COMMENT '所属应用ID（app_release_applications.id）',
  MODIFY COLUMN `platform` ENUM('ALL', 'ANDROID', 'IOS', 'HARMONY') NOT NULL DEFAULT 'ALL' COMMENT '适用平台（ALL=全端通用WGT, ANDROID, IOS, HARMONY）',
  MODIFY COLUMN `package_type` ENUM('WGT', 'APK', 'IPA', 'HAP', 'STORE') NOT NULL DEFAULT 'WGT' COMMENT '包体类型（WGT=热更新包, APK=安卓整包, IPA=iOS整包/商店, HAP=鸿蒙整包, STORE=应用市场跳转）',
  MODIFY COLUMN `channel` VARCHAR(32) NOT NULL DEFAULT 'prod' COMMENT '发布渠道标识（如 prod、beta、staging）',
  MODIFY COLUMN `version_name` VARCHAR(64) NOT NULL COMMENT '展示版本号（如 1.2.3）',
  MODIFY COLUMN `version_code` INTEGER NOT NULL COMMENT '递增数字版本码（用于客户端精准比对升级）',
  MODIFY COLUMN `min_native_version_code` INTEGER NULL COMMENT '最低兼容宿主原生版本码（低于该值时热更新不生效）',
  MODIFY COLUMN `download_url` VARCHAR(1024) NOT NULL COMMENT '版本包下载地址（OBS 直链/签名代理地址或应用商店链接）',
  MODIFY COLUMN `file_key` VARCHAR(512) NULL COMMENT '对象存储文件键（OBS Object Key）',
  MODIFY COLUMN `file_name` VARCHAR(255) NULL COMMENT '原始安装包文件名',
  MODIFY COLUMN `file_size` INTEGER NOT NULL DEFAULT 0 COMMENT '安装包文件大小（字节）',
  MODIFY COLUMN `checksum_sha256` VARCHAR(64) NULL COMMENT '安装包 SHA-256 校验摘要（防篡改校验）',
  MODIFY COLUMN `checksum_md5` VARCHAR(32) NULL COMMENT '安装包 MD5 校验摘要（兼容老客户端校验）',
  MODIFY COLUMN `force_update` BOOLEAN NOT NULL DEFAULT false COMMENT '是否强制更新（1=强制更新, 0=可选更新）',
  MODIFY COLUMN `silent_update` BOOLEAN NOT NULL DEFAULT false COMMENT '是否静默后台热更新（1=静默更新, 0=弹窗提示）',
  MODIFY COLUMN `rollout_percent` INTEGER NOT NULL DEFAULT 100 COMMENT '灰度放量百分比（0-100，按设备ID确定性哈希分桶）',
  MODIFY COLUMN `whitelist_devices_json` TEXT NOT NULL COMMENT '灰度测试白名单设备ID列表（JSON字符串数组）',
  MODIFY COLUMN `release_notes` TEXT NOT NULL COMMENT '本次版本更新说明（面向客户端更新弹窗展示）',
  MODIFY COLUMN `status` ENUM('DRAFT', 'PUBLISHED', 'DISABLED', 'ROLLED_BACK', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT' COMMENT '版本发布状态（DRAFT=草稿, PUBLISHED=已发布, DISABLED=已停用, ROLLED_BACK=已回滚, ARCHIVED=已归档）',
  MODIFY COLUMN `download_count` INTEGER NOT NULL DEFAULT 0 COMMENT '命中下载/上报统计次数',
  MODIFY COLUMN `published_at` DATETIME(3) NULL COMMENT '正式发布时间',
  MODIFY COLUMN `published_by_id` INTEGER NULL COMMENT '发布人用户ID（users.id）',
  MODIFY COLUMN `created_by_id` INTEGER NULL COMMENT '创建人用户ID（users.id）',
  MODIFY COLUMN `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '创建时间',
  MODIFY COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '更新时间',
  COMMENT = '应用版本发布-热更新与整包版本台账表（支持 WGT/APK/IPA/HAP/STORE、灰度放量与回滚）';
