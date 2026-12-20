import crypto from 'node:crypto'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import {
  CREATE_MIGRATION_TABLE_SQL,
  DDL_MIGRATIONS,
  MIGRATION_TABLE_NAME
} from './db-migrations.js'

export interface TableCommentSpec {
  /** 业务分组（用于生成带章节标题的静态 SQL 注释脚本） */
  group: string
  /** 数据表中文注释 */
  tableComment: string
  /** 各字段中文注释（key 为 MySQL 实际列名） */
  columns: Record<string, string>
  /** 是否为可选历史表（仅库中实际存在时补齐注释，不存在则跳过，不要求出现在 schema.prisma） */
  optional?: boolean
}

export interface ColumnSchemaRow {
  tableName: string
  columnName: string
  dataType: string
  columnType: string
  isNullable: string
  columnDefault: string | null
  extra: string
  characterSetName: string | null
  collationName: string | null
  columnComment: string
  generationExpression?: string | null
}

export interface CommentSyncSummary {
  updatedTables: string[]
  updatedColumns: string[]
  skippedTables: number
  executedStatements: number
  checksum: string
  dryRunStatements?: string[]
}

export const SCHEMA_COMMENTS_MIGRATION_ID = '20261215_015_schema_comments'
export const SCHEMA_COMMENTS_MIGRATION_DESCRIPTION =
  '同步全库数据表与字段中文注释（自动幂等维护）'

const NO_DEFAULT_DATA_TYPES = new Set([
  'tinytext',
  'text',
  'mediumtext',
  'longtext',
  'tinyblob',
  'blob',
  'mediumblob',
  'longblob',
  'geometry',
  'json'
])

const NUMERIC_DATA_TYPES = new Set([
  'tinyint',
  'smallint',
  'mediumint',
  'int',
  'integer',
  'bigint',
  'decimal',
  'numeric',
  'float',
  'double',
  'real'
])

/**
 * 权威数据表与字段中文注释字典（覆盖 schema.prisma 全部 34 张业务表 + 迁移记录表 + 可选历史表）。
 * 服务端启动时由 db-bootstrap.ts 自动与 information_schema 比对并幂等补齐；
 * 也可通过 `pnpm db:comments` 手动同步或 `pnpm db:comments:generate` 重新导出静态 SQL 脚本。
 */
export const DB_SCHEMA_COMMENTS: Record<string, TableCommentSpec> = {
  // ============================================================
  // 1. 用户与权限管理 (RBAC)
  // ============================================================
  users: {
    group: '用户与权限管理 (RBAC)',
    tableComment: '用户账号表（系统登录账号与基础身份信息）',
    columns: {
      id: '主键ID',
      username: '登录用户名（全局唯一）',
      password_hash: 'bcrypt 加密后的登录密码哈希',
      real_name: '真实姓名（用于界面展示、责任人显示与成员匹配）',
      role: '兼容旧版的基础角色枚举（ADMIN=管理员, MEMBER=普通成员；实际权限以多角色RBAC表为准）',
      is_active: '账号是否启用（1=启用, 0=停用；停用后拒绝鉴权）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  roles: {
    group: '用户与权限管理 (RBAC)',
    tableComment: 'RBAC 角色定义表（支持多角色与精细化功能权限分配）',
    columns: {
      id: '主键ID',
      code: '角色唯一编码（如 SUPER_ADMIN / PM / DEV）',
      name: '角色名称（全局唯一）',
      description: '角色职责说明',
      color: '角色标签展示颜色（十六进制色值，如 #2563eb）',
      is_system: '是否为系统内置角色（1=内置不可删除, 0=自定义角色）',
      is_super_admin: '是否为超级管理员角色（1=拥有全部权限并绕过细粒度校验, 0=按授权项校验）',
      sort_order: '展示排序号（升序排列）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  api_tokens: {
    group: '用户与权限管理 (RBAC)',
    tableComment: 'API 令牌表（供 MCP / CLI / 脚本以个人身份调用开放接口）',
    columns: {
      id: '主键ID',
      user_id: '令牌归属用户ID（关联 users.id，级联删除）',
      name: '令牌名称（用户自定义，便于区分用途）',
      token_hash: '令牌明文的 SHA-256 哈希（明文只在创建时返回一次）',
      prefix: '令牌前缀（用于列表展示与快速识别）',
      note: '令牌备注说明',
      last_used_at: '最近一次使用时间（用于失效判定与审计）',
      expires_at: '过期时间（NULL 表示长期有效）',
      revoked_at: '吊销时间（NULL 表示未吊销）',
      created_at: '创建时间'
    }
  },
  role_permissions: {
    group: '用户与权限管理 (RBAC)',
    tableComment: '角色与权限码关联表（RBAC 授权明细）',
    columns: {
      role_id: '角色ID（关联 roles.id，级联删除）',
      permission_code: '权限标识码（对应共享权限注册表，如 work_item:write / sprint:manage）',
      created_at: '授权时间'
    }
  },
  user_roles: {
    group: '用户与权限管理 (RBAC)',
    tableComment: '用户与角色绑定表（支持单用户多角色）',
    columns: {
      user_id: '用户ID（关联 users.id，级联删除）',
      role_id: '角色ID（关联 roles.id，级联删除）',
      created_at: '绑定时间'
    }
  },

  // ============================================================
  // 2. 系统配置与运维审计
  // ============================================================
  _app_schema_migrations: {
    group: '系统配置与运维审计',
    tableComment: '应用内置数据库结构迁移记录表（服务端启动自动 DDL 自愈追踪）',
    columns: {
      id: '迁移版本唯一标识（格式 YYYYMMDD_NNN_description）',
      description: '迁移变更说明',
      checksum: '迁移定义内容摘要（SHA-256 前16位）',
      executed_at: '最近一次执行或基线确认时间'
    }
  },
  system_settings: {
    group: '系统配置与运维审计',
    tableComment: '系统键值配置表（存储运行时开关、临时导入幂等回执与第三方授权凭据）',
    columns: {
      key: '配置项主键名（如 help_public_base_url / import_receipt:* 等）',
      value: '配置值内容（纯文本或 JSON 序列化字符串）',
      updated_at: '最后更新时间'
    }
  },
  login_logs: {
    group: '系统配置与运维审计',
    tableComment: '系统登录审计日志表（记录密码登录与会话续登结果）',
    columns: {
      id: '主键ID',
      user_id: '关联用户ID（关联 users.id；账号不存在时为 NULL）',
      username: '登录时提交的用户名',
      login_type: '登录方式（PASSWORD=密码登录, SESSION_RESUME=会话续登）',
      success: '是否登录成功（1=成功, 0=失败）',
      fail_reason:
        '登录失败原因码（USER_NOT_FOUND=账号不存在, WRONG_PASSWORD=密码错误, USER_DISABLED=账号已停用, CAPTCHA_FAILED=人机验证未通过, RATE_LIMITED=登录频率受限）',
      ip: '客户端来源 IP 地址',
      user_agent: '客户端浏览器 User-Agent 信息',
      created_at: '登录发生时间'
    }
  },
  operation_logs: {
    group: '系统配置与运维审计',
    tableComment: '系统操作审计日志表（自动记录后台写操作与关键接口调用）',
    columns: {
      id: '主键ID',
      user_id: '操作人用户ID（关联 users.id；删除用户后置空）',
      module: '所属功能模块名称（如 客户反馈 / 需求 / 迭代 / 资源台账 / 帮助中心 / 成员管理等）',
      action: '具体操作名称（如 新增需求 / 触发流水线部署）',
      method: 'HTTP 请求方法（POST / PUT / PATCH / DELETE 等）',
      route: '匹配的后端接口路由模板（如 /api/work-items/:id）',
      target_id: '被操作业务对象ID（从路径参数提取，可为空）',
      summary: '脱敏后的请求摘要 JSON（自动隐藏密码、令牌与密钥字段）',
      status_code: 'HTTP 响应状态码',
      duration_ms: '接口处理耗时（毫秒）',
      ip: '操作来源客户端 IP 地址',
      user_agent: '操作来源客户端 User-Agent',
      created_at: '操作发生时间'
    }
  },

  // ============================================================
  // 3. 集成配置（云效 / 对象存储）
  // ============================================================
  yunxiao_enterprise_configs: {
    group: '集成配置（云效 / 对象存储）',
    tableComment: '阿里云效企业组织配置表（支持维护多套组织并切换主配置）',
    columns: {
      id: '主键ID',
      name: '配置名称（便于区分不同企业或环境）',
      api_base_url: '云效 OpenAPI 服务基础地址（默认 https://openapi-rdc.aliyuncs.com）',
      default_org_id: '默认阿里云效企业组织 ID（organizationId）',
      default_org_name: '默认阿里云效企业组织名称',
      is_primary: '是否为主配置（1=当前默认生效配置, 0=备用）',
      remark: '备注说明',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  user_yunxiao_bindings: {
    group: '集成配置（云效 / 对象存储）',
    tableComment: '成员个人阿里云效 PAT 账号绑定表（一用户一条绑定记录）',
    columns: {
      id: '主键ID',
      user_id: '系统用户ID（关联 users.id，唯一键，级联删除）',
      org_id: '绑定的云效企业组织 ID',
      org_name: '绑定的云效企业组织名称',
      yunxiao_user_id: '云效平台用户 ID',
      yunxiao_username: '云效平台登录用户名',
      yunxiao_name: '云效平台用户显示姓名',
      yunxiao_email: '云效平台绑定邮箱',
      token_encrypted: 'AES-256-GCM 加密后的云效个人访问令牌（PAT）密文',
      token_mask: '云效 PAT 脱敏展示串（仅保留首尾少量字符）',
      last_verified_at: '最近一次 PAT 连通性校验通过时间',
      created_at: '绑定创建时间',
      updated_at: '最后更新时间'
    }
  },
  storage_obs_configs: {
    group: '集成配置（云效 / 对象存储）',
    tableComment: '对象存储（华为云 OBS 等）多套配置表（用于截图与帮助中心媒体上传）',
    columns: {
      id: '主键ID',
      name: '配置名称',
      provider: '对象存储厂商名称（默认 华为云 OBS）',
      enabled: '是否启用该配置（1=启用, 0=停用）',
      is_primary: '是否为主存储配置（1=默认上传目标, 0=备用）',
      endpoint: 'OBS 区域接入域名（Endpoint，如 obs.cn-north-4.myhuaweicloud.com）',
      bucket: '对象存储桶名称（Bucket）',
      path_prefix: '对象键默认目录前缀（如 gridflow/work-items）',
      custom_domain: '自定义访问/CDN 加速域名（为空时使用 OBS 默认桶域名）',
      acl: '上传对象的访问控制策略（none=跟随桶策略, public-read=公共读）',
      access_mode: '文件访问模式（public=直链公开访问, proxy=经服务端代理访问）',
      access_key_id_enc: 'AES-256-GCM 加密后的 Access Key ID (AK) 密文',
      access_key_id_mask: 'Access Key ID 脱敏展示串',
      secret_key_enc: 'AES-256-GCM 加密后的 Secret Access Key (SK) 密文',
      secret_key_mask: 'Secret Access Key 脱敏展示串',
      last_test_at: '最近一次连通性测试时间',
      last_test_ok: '最近一次连通性测试是否成功（1=成功, 0=失败）',
      last_test_message: '最近一次连通性测试结果摘要或报错信息',
      remark: '备注说明',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  yunxiao_run_operators: {
    group: '集成配置（云效 / 对象存储）',
    tableComment: '云效流水线运行操作人姓名缓存表（历史辅助表）',
    optional: true,
    columns: {
      org_id: '云效企业组织 ID',
      pipeline_id: '云效流水线 ID',
      run_id: '流水线运行实例 ID',
      name: '解析后的触发/操作人姓名'
    }
  },

  // ============================================================
  // 4. 研发项目管理与迭代排期
  // ============================================================
  projects: {
    group: '研发项目管理与迭代排期',
    tableComment: '项目主数据表（自研产品线或客户交付项目，用于归类需求、资产与帮助站点）',
    columns: {
      id: '主键ID',
      name: '项目名称（全局唯一）',
      category: '项目类型（PRODUCT=自研产品线, CUSTOMER=客户交付项目）',
      color: '项目标识颜色（十六进制色值，如 #2563eb）',
      sort_order: '展示排序号（升序排列）',
      is_archived: '是否已归档（1=已归档隐藏, 0=活跃）',
      dingtalk_webhook: '钉钉群机器人 Webhook 推送地址（可选）',
      dingtalk_secret: '钉钉群机器人加签密钥（可选）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  sprints: {
    group: '研发项目管理与迭代排期',
    tableComment: '研发迭代周期表（用于双周/月度排期计划与归档统计）',
    columns: {
      id: '主键ID',
      name: '迭代名称（全局唯一，如 2026-12 Sprint-1）',
      start_date: '迭代开始日期',
      end_date: '迭代结束日期',
      status: '迭代状态（PLANNED=规划中, ACTIVE=进行中, CLOSED=已归档锁定）',
      goal: '本期迭代目标与核心交付说明',
      closed_at: '迭代归档关闭时间',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  work_items: {
    group: '研发项目管理与迭代排期',
    tableComment: '研发需求与任务明细表（项目管理核心工作项，支持待办池与迭代排期）',
    columns: {
      id: '主键ID',
      code: '工作项全局唯一编号（格式 REQ/BUG/OTH-YYYYMMDD-XXXXXX）',
      project_id: '所属项目ID（关联 projects.id）',
      module_name: '功能模块名称（用于列表分组展示，默认空串）',
      type: '工作项类型（REQ=需求, BUG=缺陷, RESEARCH=调研, OTHER=其他）',
      description: '需求或问题描述详情（支持内嵌 Markdown 截图链接）',
      priority: '优先级（P0=最高/紧急, P1=中/重要, P2=低/一般）',
      owner_id: '负责人用户ID（关联 users.id；未指派时为 NULL）',
      sprint_id: '所属迭代ID（关联 sprints.id；NULL 表示位于产品待办池未排期）',
      status:
        '当前流转状态（UNSCHEDULED=未排期, NOT_STARTED=未开始, IN_PROGRESS=开发中, INTEGRATING=联调中, COMPLETED=已完成, PENDING_RELEASE=待上线, RELEASED=已上线）',
      carry_over_count: '跨迭代累计延期结转次数',
      remark: '补充备注（支持内嵌 Markdown 截图链接）',
      sort_order: '项目内列表排序号（升序排列，步长10）',
      release_version: '实际发版/上线版本号（可选）',
      released_at: '标记已上线的时间',
      created_by_id: '创建人用户ID（关联 users.id）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  work_item_logs: {
    group: '研发项目管理与迭代排期',
    tableComment: '研发工作项变更审计日志表（记录创建、字段修改、状态流转与结转轨迹）',
    columns: {
      id: '主键ID',
      work_item_id: '关联工作项ID（关联 work_items.id，级联删除）',
      operator_id: '操作人用户ID（关联 users.id）',
      action: '操作类型（如 CREATE / BATCH_CREATE / UPDATE / CARRY_OVER / IMPORT 等）',
      field_name: '变更字段名（批量创建或非单字段操作时为 NULL）',
      old_value: '变更前旧值（文本化记录）',
      new_value: '变更后新值或操作摘要（文本化记录）',
      created_at: '变更记录时间'
    }
  },
  sprint_carry_over_records: {
    group: '研发项目管理与迭代排期',
    tableComment: '迭代未完成需求结转快照记录表（留存跨期结转历史用于效能统计）',
    columns: {
      id: '主键ID',
      work_item_id: '被结转的工作项ID（关联 work_items.id，级联删除）',
      from_sprint_id: '源迭代ID（关联 sprints.id，级联删除）',
      to_sprint_id: '目标迭代ID（关联 sprints.id，级联删除）',
      status_at_carry: '结转发生瞬间的工作项状态快照（枚举同 work_items.status）',
      operator_id: '执行结转的操作人用户ID（关联 users.id）',
      carried_at: '结转执行时间'
    }
  },

  // ============================================================
  // 5. 资源台账管理
  // ============================================================
  asset_cloud_accounts: {
    group: '资源台账管理',
    tableComment: '资源台账-云厂商账号表（管理多主体云控制台账号与 OpenAPI 同步凭据）',
    columns: {
      id: '主键ID',
      provider: '云服务商名称（如 阿里云 / 华为云 / 腾讯云）',
      entity_name: '账号归属主体名称（公司主体或客户名称）',
      console_url: '云厂商控制台登录地址',
      account: '云平台登录账号（与 provider 联合唯一）',
      password_encrypted: 'AES-256-GCM 加密后的控制台登录密码密文',
      password_mask: '控制台登录密码脱敏展示串',
      contact: '账号联系人或归属负责人信息',
      api_enabled: '是否启用云厂商 OpenAPI 自动同步（1=启用, 0=关闭）',
      api_access_key_id_enc: 'AES-256-GCM 加密后的 OpenAPI AccessKey ID 密文',
      api_access_key_id_mask: 'OpenAPI AccessKey ID 脱敏展示串',
      api_access_key_sec_enc: 'AES-256-GCM 加密后的 OpenAPI AccessKey Secret 密文',
      api_access_key_sec_mask: 'OpenAPI AccessKey Secret 脱敏展示串',
      api_dns_read_only: '该账号下云解析 DNS 是否全局设为只读保护（1=仅查看禁止修改解析, 0=允许读写）',
      api_last_sync_at: '最近一次 OpenAPI 域名同步时间',
      api_last_sync_status: '最近一次 OpenAPI 同步状态（如 SUCCESS / PARTIAL / FAILED）',
      api_last_sync_error: '最近一次 OpenAPI 同步失败的错误详情',
      remark: '备注说明',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  asset_domains: {
    group: '资源台账管理',
    tableComment: '资源台账-域名与解析台账表（支持阿里云多账号同步及手工登记）',
    columns: {
      id: '主键ID',
      cloud_account_id: '所属云账号ID（关联 asset_cloud_accounts.id；手工登记可为 NULL）',
      provider: '域名注册或解析服务商（默认 阿里云）',
      domain_name: '域名名称（小写规范化，与 cloud_account_id 联合唯一）',
      punycode: '中文/国际化域名的 Punycode 编码',
      source:
        '域名数据来源（BOTH=注册+解析均同步, ALIDNS_ONLY=仅解析托管, DOMAIN_ONLY=仅注册域名, MANUAL=手工登记）',
      sync_status: '云端同步状态（ACTIVE=云端有效/在册, REMOVED=上次同步发现已在云端移除）',
      alidns_domain_id: '阿里云云解析 DNS 侧的 DomainId',
      domain_instance_id: '阿里云域名注册侧的实例 ID（InstanceId）',
      dns_servers_json: '期望权威 DNS 服务器列表（JSON 字符串数组）',
      record_count: '该域名下的 DNS 解析记录条数',
      version_code: '云解析套餐版本名称或编码（如 免费版 / 个人版 / 企业标准版）',
      register_at: '域名注册日期',
      expire_at: '域名到期日期（用于临期续费告警）',
      domain_status: '域名注册状态（如 正常 / 急需续费 / 赎回期等）',
      is_read_only: '单域名解析只读保护开关（1=禁止通过平台增删改DNS记录, 0=允许）',
      project_id: '兼容旧版的主关联项目ID（关联 projects.id；多项目关联见 asset_domain_projects）',
      remark: '备注说明',
      last_synced_at: '最近一次从云端同步元数据时间',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  asset_domain_projects: {
    group: '资源台账管理',
    tableComment: '域名与项目多对多关联表（支持单域名服务多个项目）',
    columns: {
      domain_id: '域名台账ID（关联 asset_domains.id，级联删除）',
      project_id: '关联项目ID（关联 projects.id，级联删除）',
      created_at: '关联建立时间'
    }
  },
  asset_servers: {
    group: '资源台账管理',
    tableComment: '资源台账-服务器与运维面板表（管理主机公内网IP、到期日、SSH 与面板凭据）',
    columns: {
      id: '主键ID',
      name: '服务器名称或别名',
      provider: '所属云厂商或机房名称（如 阿里云 / 华为云 / 本地机房）',
      ip: '服务器公网或主访问 IP 地址（全局唯一）',
      internal_ip: '服务器 VPC 内网 IP 地址（在线日志 SSH 连接时优先走内网）',
      env: '运行环境（PROD=生产, STAGING=预发布, TEST=测试, GRAY=灰度）',
      purpose: '服务器用途说明（承载的核心业务与中间件描述）',
      status: '服务器生命周期状态（ACTIVE=运行中, DEPRECATED=已废弃）',
      expire_at: '服务器到期续费日期（用于临期提醒）',
      ssh_port: 'SSH 连接端口号（默认 22）',
      ssh_account: '默认 SSH 登录用户名（如 root）',
      ssh_password_encrypted: 'AES-256-GCM 加密后的默认 SSH 登录密码密文',
      ssh_password_mask: '默认 SSH 密码脱敏展示串',
      panel_type: '运维面板类型（ONE_PANEL=1Panel, BT=宝塔面板, NONE=无面板）',
      panel_url: '运维面板访问地址',
      panel_account: '运维面板登录账号',
      panel_password_encrypted: 'AES-256-GCM 加密后的运维面板登录密码密文',
      panel_password_mask: '运维面板密码脱敏展示串',
      project_id: '归属项目ID（关联 projects.id）',
      cloud_account_id: '归属云账号ID（关联 asset_cloud_accounts.id）',
      remark: '备注说明',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  user_server_ssh_credentials: {
    group: '资源台账管理',
    tableComment: '成员个人服务器 SSH 凭据托管表（查看在线日志时优先使用个人加密凭据）',
    columns: {
      id: '主键ID',
      user_id: '系统用户ID（关联 users.id，与 server_id 联合唯一，级联删除）',
      server_id: '服务器台账ID（关联 asset_servers.id，级联删除）',
      ssh_account: '个人 SSH 登录用户名',
      ssh_password_encrypted: 'AES-256-GCM 加密后的个人 SSH 密码密文',
      ssh_password_mask: '个人 SSH 密码脱敏展示串',
      last_verified_at: '最近一次 SSH 登录认证成功时间',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  asset_services: {
    group: '资源台账管理',
    tableComment: '资源台账-部署服务与端口/Redis 分配表（防范宿主机端口与 Redis DB 槽位冲突）',
    columns: {
      id: '主键ID',
      name: '服务或应用名称',
      system_module: '所属系统或业务模块名',
      server_id: '所在服务器ID（关联 asset_servers.id）',
      host_ip: '部署宿主机 IP 地址（与 port 联合唯一）',
      port: '服务监听端口号',
      redis_host: '所连接的 Redis 实例地址（用于槽位矩阵防冲突）',
      redis_db: '所占用的 Redis 数据库编号（如 0~15，可为空）',
      env: '运行环境（PROD=生产, STAGING=预发布, TEST=测试, GRAY=灰度）',
      project_id: '归属项目ID（关联 projects.id）',
      remark: '备注说明',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  asset_mini_programs: {
    group: '资源台账管理',
    tableComment: '资源台账-微信小程序资产表（管理 AppID/Secret 密文与年审到期日）',
    columns: {
      id: '主键ID',
      customer_name: '所属客户或主体名称',
      name: '微信小程序名称',
      app_id: '微信小程序 AppID（全局唯一）',
      app_secret_encrypted: 'AES-256-GCM 加密后的小程序 AppSecret 密文',
      app_secret_mask: '小程序 AppSecret 脱敏展示串',
      admin_name: '小程序管理员姓名',
      admin_contact: '小程序管理员联系方式（电话/微信）',
      annual_review_date: '微信认证/年审到期日期（用于临期提醒）',
      project_id: '归属项目ID（关联 projects.id）',
      remark: '备注说明',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  asset_audit_logs: {
    group: '资源台账管理',
    tableComment: '资源台账敏感操作审计日志表（记录密文查看、凭据变更、DNS 解析操作与导入导出）',
    columns: {
      id: '主键ID',
      operator_id: '操作人用户ID（关联 users.id）',
      target_type:
        '审计对象类型（SERVER=服务器, SERVICE=服务, MINI_PROGRAM=小程序, CLOUD_ACCOUNT=云账号, DOMAIN=域名, DNS_RECORD=解析记录, LEDGER=台账批量操作）',
      target_id: '审计对象主键ID（批量或无单对象时为 NULL）',
      target_label: '审计对象可读名称标识（如服务器IP、域名或小程序名称）',
      action: '具体审计动作（如 VIEW_SECRET / CREATE / UPDATE / DELETE / SYNC / DNS_ADD 等）',
      detail: '操作变更详情描述',
      created_at: '审计记录时间'
    }
  },

  // ============================================================
  // 6. 客户反馈与需求协同
  // ============================================================
  customer_feedback_boards: {
    group: '客户反馈与需求协同',
    tableComment: '客户反馈本主表（按客户维度组织需求反馈收集与对外公开分享门户）',
    columns: {
      id: '主键ID',
      name: '客户反馈本名称（全局唯一，通常为客户名称）',
      code: '反馈本短编码（全局唯一，大写前缀，用于拼接展示编号如 DEMO-001）',
      default_project_id: '默认关联研发项目ID（关联 projects.id，转研发需求时预填）',
      owner_id: '反馈本负责人用户ID（关联 users.id）',
      color: '反馈本主题标签颜色（十六进制色值）',
      external_doc_url: '关联的外部在线文档地址（如历史腾讯文档链接）',
      auto_release_on_work_items_done:
        '关联研发需求全部上线时是否自动将反馈置为已上线（1=自动置为RELEASED, 0=仅置为COMPLETED）',
      share_enabled: '是否开启对外公开分享门户（1=开启, 0=关闭）',
      share_token: '公开分享访问令牌（全局唯一，用于构造公开门户 URL）',
      share_passcode: '公开分享门户访问口令（可选，为空表示免密访问）',
      allow_public_submit: '是否允许客户在公开门户自助提交新反馈（1=允许, 0=仅查看）',
      sort_order: '展示排序号（升序排列）',
      is_archived: '是否已归档（1=已归档, 0=活跃）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  customer_feedback_sections: {
    group: '客户反馈与需求协同',
    tableComment: '客户反馈本专题/分组表（对应表格 Sheet 或业务子系统分类）',
    columns: {
      id: '主键ID',
      board_id: '所属反馈本ID（关联 customer_feedback_boards.id，级联删除）',
      name: '专题名称（同一反馈本内唯一）',
      default_project_id: '该专题转研发需求时的默认关联项目ID（关联 projects.id，优先于反馈本默认项目）',
      sort_order: '展示排序号（升序排列）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  customer_releases: {
    group: '客户反馈与需求协同',
    tableComment: '客户反馈发版记录表（面向客户交付的阶段性版本发布说明）',
    columns: {
      id: '主键ID',
      board_id: '所属反馈本ID（关联 customer_feedback_boards.id，级联删除）',
      version: '发布版本号（同一反馈本内唯一，如 v1.2.0）',
      released_at: '实际发布日期',
      summary: '本次版本更新说明与交付摘要',
      created_by_id: '创建人用户ID（关联 users.id）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  customer_feedback_items: {
    group: '客户反馈与需求协同',
    tableComment: '客户反馈条目明细表（全流程跟踪客户需求、缺陷、优化与咨询）',
    columns: {
      id: '主键ID',
      board_id: '所属反馈本ID（关联 customer_feedback_boards.id，级联删除）',
      section_id: '所属专题分组ID（关联 customer_feedback_sections.id；可为空）',
      seq_no: '反馈本内递增序号（与 board_id 联合唯一，结合 board.code 组成展示编号）',
      module_name: '涉及的功能模块名称',
      reporter_name: '客户提报人姓名',
      reporter_contact: '提报人联系方式（电话/微信/邮箱，可选，公开门户不暴露）',
      reported_at: '客户提出反馈的日期',
      type: '反馈类型（REQ=需求, BUG=缺陷, OPT=优化, CONSULT=咨询）',
      content: '客户反馈具体描述内容（支持内嵌 Markdown 截图）',
      priority: '评估优先级（P0=高, P1=中, P2=低）',
      status:
        '处理状态（PENDING=待确认, CONFIRMED=已确认, SCHEDULED=已排期, IN_PROGRESS=处理中, COMPLETED=已完成, RELEASED=已上线, DEFERRED=暂缓处理, REJECTED=不处理）',
      auto_sync_status: '是否根据关联研发需求进展自动联动更新状态（1=自动联动, 0=仅人工维护）',
      planned_release_hint: '计划发布时间或版本提示（对外展示给客户，如 12月底版本）',
      estimated_days: '内部评估预估工作量（人天，保留1位小数）',
      customer_reply: '面向客户公开展示的官方答复与处理说明',
      internal_note: '仅内部研发/产品可见的评估备注（公开门户严格隐藏）',
      release_id: '归属的客户发版记录ID（关联 customer_releases.id）',
      source: '反馈录入来源（INTERNAL=内部登记, IMPORT=表格/腾讯文档导入, PUBLIC_FORM=客户门户提单）',
      closed_at: '进入终态（已上线/暂缓/不处理）的关闭时间',
      sort_order: '列表排序号（升序排列）',
      created_by_id: '录入人用户ID（关联 users.id；客户公开提单时为 NULL）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  feedback_work_item_links: {
    group: '客户反馈与需求协同',
    tableComment: '客户反馈与研发工作项多对多关联表（打通客户侧反馈与研发迭代排期）',
    columns: {
      id: '主键ID',
      feedback_id: '客户反馈条目ID（关联 customer_feedback_items.id，级联删除）',
      work_item_id: '研发工作项ID（关联 work_items.id，级联删除）',
      created_by_id: '建立关联的操作人用户ID（关联 users.id）',
      created_at: '关联建立时间'
    }
  },
  customer_feedback_logs: {
    group: '客户反馈与需求协同',
    tableComment: '客户反馈变更追踪日志表（记录状态流转、自动联动与字段变更）',
    columns: {
      id: '主键ID',
      feedback_id: '关联客户反馈条目ID（关联 customer_feedback_items.id，级联删除）',
      operator_id: '操作人用户ID（关联 users.id；系统自动联动或公开提单时为 NULL）',
      operator_label: '操作人展示名称（真实姓名、客户名或「系统」）',
      action: '操作类型（如 CREATE / UPDATE / STATUS_CHANGE / AUTO_SYNC_STATUS / LINK_WORK_ITEM 等）',
      field_name: '变更字段名（可为空）',
      old_value: '变更前旧值',
      new_value: '变更后新值或操作摘要',
      created_at: '日志记录时间'
    }
  },

  // ============================================================
  // 7. 帮助中心与客户公开门户
  // ============================================================
  help_sites: {
    group: '帮助中心与客户公开门户',
    tableComment: '帮助中心-客户站点与产线基线配置表（管理各客户独立门户与产线通用基线）',
    columns: {
      id: '主键ID',
      name: '帮助站点名称（展示于门户标题与后台台账）',
      product_line: '所属产品线名称（同产线客户专版可继承该产线通用基线文档与发布日志）',
      customer_name: '客户名称（产线通用基线通常命名为「通用版」）',
      slug: '站点 URL 友好标识（全局唯一）',
      share_token: '客户公开帮助中心访问令牌（全局唯一，用于公开门户路径）',
      description: '站点简介与门户首屏描述文案',
      is_general: '是否为所属产品线的通用基线站点（1=通用基线, 0=客户专版）',
      status: '站点状态（ACTIVE=启用公开访问, DISABLED=停用）',
      linked_project_id: '关联的研发项目ID（关联 projects.id，便于汇总更新亮点）',
      linked_feedback_board_id: '关联的客户反馈本ID（关联 customer_feedback_boards.id，便于提炼发版亮点）',
      created_by_id: '创建人用户ID（关联 users.id）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  help_releases: {
    group: '帮助中心与客户公开门户',
    tableComment: '帮助中心-版本发布日志表（面向客户公开展示的产品更新公告）',
    columns: {
      id: '主键ID',
      site_id: '所属帮助站点ID（关联 help_sites.id，级联删除）',
      version: '版本号（如 v2.3.0 / 2026.12.14）',
      title: '发布日志标题',
      release_type: '发布类型（FEATURE=功能发布, MAJOR=重大版本, MINOR=功能优化, PATCH=问题修复）',
      release_date: '版本发布日期',
      status: '发布状态（DRAFT=草稿仅内部可见, PUBLISHED=已发布公开可见, ARCHIVED=已归档）',
      summary: '版本发布概述说明',
      highlights_json: '本次版本核心更新亮点列表（JSON 字符串数组）',
      created_by_id: '创建人用户ID（关联 users.id）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  help_doc_categories: {
    group: '帮助中心与客户公开门户',
    tableComment: '帮助中心-文档栏目树表（支持多级父子目录与全局/站内作用域）',
    columns: {
      id: '主键ID',
      site_id: '所属帮助站点ID（关联 help_sites.id；NULL 表示全局共享栏目，对所有站点可见）',
      parent_id: '父级栏目ID（自关联 help_doc_categories.id；NULL 表示顶级目录，级联删除）',
      name: '栏目名称',
      slug: '栏目路径标识（URL 友好短码）',
      sort_order: '同级栏目展示排序号（升序排列）',
      status: '栏目状态（ACTIVE=启用展示, DISABLED=停用隐藏）',
      is_default_open: '客户端侧边栏导航默认是否展开（1=默认展开, 0=默认折叠）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  help_docs: {
    group: '帮助中心与客户公开门户',
    tableComment: '帮助中心-帮助文档内容表（支持全局、产线通用基线与客户专版三级继承覆写）',
    columns: {
      id: '主键ID',
      site_id: '所属帮助站点ID（关联 help_sites.id；NULL 表示全局通用文档）',
      category_id: '所属文档栏目ID（关联 help_doc_categories.id，级联删除）',
      title: '文档标题',
      slug: '文档 URL 路径标识（同站内配合栏目定位，专版同 slug 可覆写通用文档）',
      summary: '文档内容摘要（用于列表卡片与搜索结果展示）',
      content: '文档正文内容（Markdown 富文本，MEDIUMTEXT）',
      status: '文档发布状态（DRAFT=草稿, PUBLISHED=已发布, ARCHIVED=已归档）',
      sort_order: '栏目内展示排序号（升序排列）',
      is_pinned: '是否置顶展示（1=置顶优先展示, 0=普通）',
      internal_note: '仅内部维护人员可见的备注（客户公开门户不返回）',
      created_by_id: '创建人用户ID（关联 users.id）',
      updated_by_id: '最后编辑人用户ID（关联 users.id）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  help_export_jobs: {
    group: '帮助中心与客户公开门户',
    tableComment: '帮助中心-整站文档异步导出任务表（支持客户门户导出 PDF / Markdown 手册）',
    columns: {
      id: '导出任务唯一ID（32位随机十六进制字符串）',
      site_id: '导出的帮助站点ID（关联 help_sites.id，级联删除）',
      access_token: '创建任务时对应的站点公开分享令牌快照（用于鉴权校验）',
      owner: '客户端访客会话标识（32位随机十六进制 Cookie 串，用于隔离不同访客的导出记录）',
      format: '导出文件格式（pdf=PDF手册, md=Markdown文档）',
      status:
        '任务执行状态（queued=排队中, running=生成中, ready=已完成可下载, failed=执行失败, expired=缓存已过期）',
      progress: '任务处理进度百分比（0~100）',
      attempts: '已尝试执行次数（用于异常重试上限控制）',
      filename: '生成的下载文件名（如 站点名_帮助文档_20261215.pdf）',
      error_message: '导出失败时的错误详情信息',
      created_at: '任务创建时间',
      finished_at: '任务完成或失败结束时间'
    }
  },
  demo_portal_products: {
    group: '产品演示门户',
    tableComment: '产品演示门户-产品线与演示环境配置表（存储PC入口、价值点、AES加密演示凭据与小程序体验码）',
    columns: {
      id: '主键ID',
      code: '产品唯一编码（如 hospital / erp）',
      theme: '门户卡片视觉主题（light=纯瓷白, tint=浅云灰）',
      index_label: '卡片角标序号（如 01 · HOSPITAL LINE）',
      audience: '目标客户与受众群体说明',
      product_name: '产品全称',
      thesis: '一句话核心定位阐述',
      value_points_json: '核心价值点数组 JSON（[{head, sub}]）',
      pc_url: 'PC 演示展示地址（兼作定时探活目标 URL）',
      pc_entry_url: 'PC 一键打开跳转入口地址',
      sub_links_json: '亮点子入口数组 JSON（[{label, url}]）',
      tenant_name: '默认演示租户名称',
      demo_username: '默认演示登录账号',
      demo_password_enc: 'AES-256-GCM 加密后的演示登录密码（iv:tag:cipher）',
      miniapp_name: '配套微信小程序名称',
      miniapp_desc: '微信小程序一句话功能简介',
      miniapp_qr_url: '微信小程序码图片访问地址（华为云 OBS）',
      sort_order: '门户展示排序号（升序排列）',
      is_enabled: '是否启用并在公开门户展示（1=启用, 0=停用）',
      created_at: '创建时间',
      updated_at: '最后更新时间'
    }
  },
  demo_portal_health_logs: {
    group: '产品演示门户',
    tableComment: '产品演示门户-演示环境定时探活日志表（保留近30天）',
    columns: {
      id: '主键ID',
      product_code: '关联演示产品编码（demo_portal_products.code）',
      target_url: '本次探活检测的目标 URL',
      http_status: 'HTTP 响应状态码（0表示超时或网络不可达）',
      latency_ms: '响应耗时（毫秒）',
      is_healthy: '探测是否健康（1=正常, 0=异常）',
      error_msg: '探测异常原因摘要',
      checked_at: '探测执行时间'
    }
  },
  demo_portal_audit_logs: {
    group: '产品演示门户',
    tableComment: '产品演示门户-公开门户口令解锁安全审计日志表',
    columns: {
      id: '主键ID',
      action: '安全事件动作（UNLOCK / UNLOCK_FAIL / LOCK 等）',
      client_ip: '客户端来源 IP 地址',
      user_agent: '客户端浏览器 User-Agent',
      detail: '操作摘要信息（禁止记录明文密码或口令）',
      created_at: '事件发生时间'
    }
  },
  app_release_applications: {
    group: '应用版本与热更新',
    tableComment: '应用版本发布-客户端应用注册表（管理多端 APP 与关联研发项目）',
    columns: {
      id: '主键ID',
      app_key: '应用唯一标识（客户端检查更新接口入参，如 gridflow-app）',
      uni_app_id: 'UniApp 应用标识（兼容旧版客户端检查更新入参 appId，如 __UNI__DEMO001）',
      package_name: '客户端应用包名 / Bundle ID（如 com.example.app，用于应用市场跳转）',
      name: '应用展示名称（如 示例APP）',
      description: '应用简介与使用场景说明',
      project_id: '关联研发项目ID（projects.id，用于引入需求发版要点）',
      status: '应用状态（ACTIVE=启用, DISABLED=停用）',
      remark: '内部备注信息',
      created_by_id: '创建人用户ID（users.id）',
      created_at: '创建时间',
      updated_at: '更新时间'
    }
  },
  app_release_packages: {
    group: '应用版本与热更新',
    tableComment: '应用版本发布-热更新与整包版本台账表（支持 WGT/APK/IPA/HAP/STORE、灰度放量与回滚）',
    columns: {
      id: '主键ID',
      app_id: '所属应用ID（app_release_applications.id）',
      platform: '适用平台（ALL=全端通用WGT, ANDROID, IOS, HARMONY）',
      package_type: '包体类型（WGT=热更新包, APK=安卓整包, IPA=iOS整包/商店, HAP=鸿蒙整包, STORE=应用市场跳转）',
      channel: '发布渠道标识（如 prod、beta、staging）',
      version_name: '展示版本号（如 1.2.3）',
      version_code: '递增数字版本码（用于客户端精准比对升级）',
      min_native_version_code: '最低兼容宿主原生版本码（低于该值时热更新不生效）',
      download_url: '版本包下载地址（OBS 直链/签名代理地址或应用商店链接）',
      file_key: '对象存储文件键（OBS Object Key）',
      file_name: '原始安装包文件名',
      file_size: '安装包文件大小（字节）',
      checksum_sha256: '安装包 SHA-256 校验摘要（防篡改校验）',
      checksum_md5: '安装包 MD5 校验摘要（兼容老客户端校验）',
      force_update: '是否强制更新（1=强制更新, 0=可选更新）',
      silent_update: '是否静默后台热更新（1=静默更新, 0=弹窗提示）',
      rollout_percent: '灰度放量百分比（0-100，按设备ID确定性哈希分桶）',
      whitelist_devices_json: '灰度测试白名单设备ID列表（JSON字符串数组）',
      release_notes: '本次版本更新说明（面向客户端更新弹窗展示）',
      status: '版本发布状态（DRAFT=草稿, PUBLISHED=已发布, DISABLED=已停用, ROLLED_BACK=已回滚, ARCHIVED=已归档）',
      download_count: '命中下载/上报统计次数',
      published_at: '正式发布时间',
      published_by_id: '发布人用户ID（users.id）',
      created_by_id: '创建人用户ID（users.id）',
      created_at: '创建时间',
      updated_at: '更新时间'
    }
  }
}

export function escapeId(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``
}

export function escapeSqlLiteral(value: string): string {
  return `'${value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "''")
    .replace(/\0/g, '\\0')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}'`
}

export function computeSchemaCommentsChecksum(): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(DB_SCHEMA_COMMENTS), 'utf8')
    .digest('hex')
    .slice(0, 16)
}

/**
 * 基于 information_schema.COLUMNS 的真实列定义无损构建 MySQL `MODIFY COLUMN ... COMMENT ...` 子句。
 * 兼容 MySQL 5.7 与 MySQL 8.0（自动过滤 DEFAULT_GENERATED、保留字符集/排序规则/AUTO_INCREMENT/ON UPDATE）。
 */
export function buildColumnModifyClause(
  col: ColumnSchemaRow,
  targetComment: string
): string | null {
  // 跳过生成列（VIRTUAL / STORED GENERATED），避免误破坏生成表达式
  if (col.generationExpression && col.generationExpression.trim().length > 0) {
    return null
  }
  if (/\b(?:virtual|stored)\s+generated\b/i.test(col.extra || '')) {
    return null
  }

  const parts: string[] = [col.columnType]

  if (col.characterSetName) {
    parts.push(`CHARACTER SET ${col.characterSetName}`)
    if (col.collationName) {
      parts.push(`COLLATE ${col.collationName}`)
    }
  }

  const isNullable = col.isNullable.toUpperCase() === 'YES'
  parts.push(isNullable ? 'NULL' : 'NOT NULL')

  const dataType = col.dataType.toLowerCase()
  const extra = col.extra || ''

  if (col.columnDefault !== null && !NO_DEFAULT_DATA_TYPES.has(dataType)) {
    const rawDefault = col.columnDefault
    if (/^current_timestamp(?:\(\d+\))?$/i.test(rawDefault)) {
      parts.push(`DEFAULT ${rawDefault.toUpperCase()}`)
    } else if (/\bDEFAULT_GENERATED\b/i.test(extra)) {
      const expr = rawDefault.trim()
      parts.push(expr.startsWith('(') && expr.endsWith(')') ? `DEFAULT ${expr}` : `DEFAULT (${expr})`)
    } else if (NUMERIC_DATA_TYPES.has(dataType) && /^-?\d+(?:\.\d+)?$/.test(rawDefault)) {
      parts.push(`DEFAULT ${rawDefault}`)
    } else {
      parts.push(`DEFAULT ${escapeSqlLiteral(rawDefault)}`)
    }
  }

  if (/\bauto_increment\b/i.test(extra)) {
    parts.push('AUTO_INCREMENT')
  }

  const onUpdateMatch = extra.match(/on\s+update\s+current_timestamp(?:\(\d+\))?/i)
  if (onUpdateMatch) {
    parts.push(onUpdateMatch[0].replace(/\s+/g, ' ').toUpperCase())
  }

  parts.push(`COMMENT ${escapeSqlLiteral(targetComment)}`)

  return `MODIFY COLUMN ${escapeId(col.columnName)} ${parts.join(' ')}`
}

/**
 * 对比单张表当前注释与目标注释字典，生成合并后的单条 ALTER TABLE 语句；
 * 若表注释与所有受管列注释均已一致，则返回 null（幂等零开销）。
 */
export function buildTableCommentAlterPlan(
  tableName: string,
  currentTableComment: string,
  currentColumns: readonly ColumnSchemaRow[],
  spec: TableCommentSpec
): {
  sql: string | null
  tableCommentChanged: boolean
  changedColumns: string[]
} {
  const clauses: string[] = []
  const changedColumns: string[] = []

  for (const col of currentColumns) {
    const target = spec.columns[col.columnName] ?? spec.columns[col.columnName.toLowerCase()]
    if (!target) continue
    if ((col.columnComment ?? '') === target) continue

    const modifyClause = buildColumnModifyClause(col, target)
    if (modifyClause) {
      clauses.push(modifyClause)
      changedColumns.push(col.columnName)
    }
  }

  const tableCommentChanged = (currentTableComment ?? '') !== spec.tableComment
  if (tableCommentChanged) {
    clauses.push(`COMMENT = ${escapeSqlLiteral(spec.tableComment)}`)
  }

  if (clauses.length === 0) {
    return { sql: null, tableCommentChanged: false, changedColumns: [] }
  }

  return {
    sql: `ALTER TABLE ${escapeId(tableName)}\n  ${clauses.join(',\n  ')}`,
    tableCommentChanged,
    changedColumns
  }
}

/**
 * 扫描目标数据库 information_schema，幂等补齐全部缺失或已更新的表注释与字段注释。
 */
export async function syncDatabaseComments(
  conn: Connection,
  database: string,
  options?: { dryRun?: boolean }
): Promise<CommentSyncSummary> {
  const dryRun = options?.dryRun ?? false
  const checksum = computeSchemaCommentsChecksum()

  const [tableRows] = await conn.query<RowDataPacket[]>(
    `SELECT TABLE_NAME AS tableName, TABLE_COMMENT AS tableComment
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'`,
    [database]
  )

  const tableMap = new Map<string, { actualName: string; comment: string }>()
  for (const row of tableRows) {
    const actualName = String(row.tableName)
    tableMap.set(actualName.toLowerCase(), {
      actualName,
      comment: String(row.tableComment ?? '')
    })
  }

  const [colRows] = await conn.query<RowDataPacket[]>(
    `SELECT
       TABLE_NAME AS tableName,
       COLUMN_NAME AS columnName,
       DATA_TYPE AS dataType,
       COLUMN_TYPE AS columnType,
       IS_NULLABLE AS isNullable,
       COLUMN_DEFAULT AS columnDefault,
       EXTRA AS extra,
       CHARACTER_SET_NAME AS characterSetName,
       COLLATION_NAME AS collationName,
       COLUMN_COMMENT AS columnComment,
       GENERATION_EXPRESSION AS generationExpression
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ?
     ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    [database]
  )

  const columnsByTable = new Map<string, ColumnSchemaRow[]>()
  for (const row of colRows) {
    const key = String(row.tableName).toLowerCase()
    const list = columnsByTable.get(key) ?? []
    list.push({
      tableName: String(row.tableName),
      columnName: String(row.columnName),
      dataType: String(row.dataType ?? ''),
      columnType: String(row.columnType ?? ''),
      isNullable: String(row.isNullable ?? 'YES'),
      columnDefault: row.columnDefault === null || row.columnDefault === undefined ? null : String(row.columnDefault),
      extra: String(row.extra ?? ''),
      characterSetName:
        row.characterSetName === null || row.characterSetName === undefined ? null : String(row.characterSetName),
      collationName:
        row.collationName === null || row.collationName === undefined ? null : String(row.collationName),
      columnComment: String(row.columnComment ?? ''),
      generationExpression:
        row.generationExpression === null || row.generationExpression === undefined
          ? null
          : String(row.generationExpression)
    })
    columnsByTable.set(key, list)
  }

  const updatedTables: string[] = []
  const updatedColumns: string[] = []
  const dryRunStatements: string[] = []
  let skippedTables = 0
  let executedStatements = 0

  for (const [specTableName, spec] of Object.entries(DB_SCHEMA_COMMENTS)) {
    const tableKey = specTableName.toLowerCase()
    const tableInfo = tableMap.get(tableKey)
    if (!tableInfo) {
      continue
    }

    const tableCols = columnsByTable.get(tableKey) ?? []
    const plan = buildTableCommentAlterPlan(tableInfo.actualName, tableInfo.comment, tableCols, spec)

    if (!plan.sql) {
      skippedTables++
      continue
    }

    if (dryRun) {
      dryRunStatements.push(`${plan.sql};`)
    } else {
      await conn.query(plan.sql)
    }

    executedStatements++
    if (plan.tableCommentChanged) {
      updatedTables.push(tableInfo.actualName)
    }
    for (const colName of plan.changedColumns) {
      updatedColumns.push(`${tableInfo.actualName}.${colName}`)
    }
  }

  return {
    updatedTables,
    updatedColumns,
    skippedTables,
    executedStatements,
    checksum,
    ...(dryRun ? { dryRunStatements } : {})
  }
}

/**
 * 从 DDL_MIGRATIONS 与 CREATE_MIGRATION_TABLE_SQL 解析每张受管表的规范列定义，
 * 用于生成与代码单源一致的静态 SQL 注释脚本（apps/server/prisma/comments.sql）。
 */
function parseCreateTableColumns(createSql: string): Array<{ name: string; definitionSql: string }> {
  const result: Array<{ name: string; definitionSql: string }> = []
  for (const rawLine of createSql.split('\n')) {
    const line = rawLine.trim()
    if (!line.startsWith('`')) continue
    const match = line.match(/^`([^`]+)`\s+(.+?)(?:,)?$/)
    if (!match) continue
    const [, name, definitionSql] = match
    result.push({ name, definitionSql: definitionSql.trim() })
  }
  return result
}

function collectCanonicalTableColumns(): Map<string, Array<{ name: string; definitionSql: string }>> {
  const tables = new Map<string, Array<{ name: string; definitionSql: string }>>()

  tables.set(MIGRATION_TABLE_NAME, parseCreateTableColumns(CREATE_MIGRATION_TABLE_SQL))

  for (const migration of DDL_MIGRATIONS) {
    for (const table of migration.tables ?? []) {
      const parsed = parseCreateTableColumns(table.createSql)
      tables.set(table.name, parsed)
    }
    for (const colSpec of migration.columns ?? []) {
      const cols = tables.get(colSpec.table)
      if (!cols) continue
      const existing = cols.find((c) => c.name === colSpec.column)
      if (existing) {
        existing.definitionSql = colSpec.definitionSql
      } else {
        cols.push({ name: colSpec.column, definitionSql: colSpec.definitionSql })
      }
    }
    for (const modSpec of migration.columnModifications ?? []) {
      const cols = tables.get(modSpec.table)
      if (!cols) continue
      const match = modSpec.modifySql.match(/MODIFY\s+COLUMN\s+`[^`]+`\s+(.+)$/i)
      if (!match) continue
      const existing = cols.find((c) => c.name === modSpec.column)
      if (existing) {
        existing.definitionSql = match[1].trim()
      }
    }
  }

  return tables
}

/**
 * 生成规范可读的独立 MySQL 注释脚本（供 DBA 审阅或手工执行）。
 * 权威源头为 DB_SCHEMA_COMMENTS + DDL_MIGRATIONS，通过 `pnpm db:comments:generate` 写入 apps/server/prisma/comments.sql。
 */
export function generateStaticCommentsSql(): string {
  const canonicalColumns = collectCanonicalTableColumns()
  const lines: string[] = [
    '-- ============================================================================',
    '-- GridFlow 全库数据表与字段中文注释脚本（MySQL 5.7 / 8.0 兼容）',
    '-- ============================================================================',
    '-- 权威源头：apps/server/src/lib/db-comments.ts（由 pnpm db:comments:generate 自动生成）',
    '-- 自动执行：服务端启动时（AUTO_MIGRATE_DDL=true，默认开启）会自动扫描',
    '--          information_schema 并以无损方式幂等补齐缺失或变更的表/字段注释。',
    '-- 手动同步：推荐运行 `pnpm db:comments`（支持 `--dry-run` 预览），会按目标库',
    '--          实际列定义无损重建 MODIFY COLUMN，不改变现有字符集/默认值/约束。',
    '-- ============================================================================',
    '',
    'SET NAMES utf8mb4;',
    ''
  ]

  let currentGroup = ''
  for (const [tableName, spec] of Object.entries(DB_SCHEMA_COMMENTS)) {
    if (spec.optional) continue

    const cols = canonicalColumns.get(tableName)
    if (!cols) {
      throw new Error(`无法在 DDL_MIGRATIONS 中找到表 \`${tableName}\` 的规范列定义`)
    }

    if (spec.group !== currentGroup) {
      currentGroup = spec.group
      lines.push('-- ----------------------------------------------------------------------------')
      lines.push(`-- ${currentGroup}`)
      lines.push('-- ----------------------------------------------------------------------------')
      lines.push('')
    }

    const clauses: string[] = []
    for (const col of cols) {
      const comment = spec.columns[col.name]
      if (!comment) {
        throw new Error(`表 \`${tableName}\` 字段 \`${col.name}\` 缺少注释定义`)
      }
      clauses.push(
        `MODIFY COLUMN ${escapeId(col.name)} ${col.definitionSql} COMMENT ${escapeSqlLiteral(comment)}`
      )
    }
    clauses.push(`COMMENT = ${escapeSqlLiteral(spec.tableComment)}`)

    lines.push(`-- 表：${tableName}（${spec.tableComment}）`)
    lines.push(`ALTER TABLE ${escapeId(tableName)}`)
    lines.push(`  ${clauses.join(',\n  ')};`)
    lines.push('')
  }

  return `${lines.join('\n').trimEnd()}\n`
}
