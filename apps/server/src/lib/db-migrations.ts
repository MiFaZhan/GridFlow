export interface DdlTableSpec {
  name: string
  createSql: string
  /** Key columns verified on every startup; definitionSql is used for ALTER TABLE ADD COLUMN self-healing */
  columns: Array<{ name: string; definitionSql: string }>
}

export interface DdlColumnSpec {
  table: string
  column: string
  definitionSql: string
}

export interface DdlIndexSpec {
  table: string
  indexName: string
  createSql: string
}

export interface DdlForeignKeySpec {
  table: string
  referencedTable: string
  constraintName: string
  addSql: string
}

export interface DdlColumnModifySpec {
  table: string
  column: string
  /** If information_schema.COLUMNS.COLUMN_TYPE does not include this substring, modifySql will run */
  requiredTypeToken: string
  modifySql: string
}

export interface DdlMigration {
  id: string
  description: string
  tables?: DdlTableSpec[]
  columns?: DdlColumnSpec[]
  columnModifications?: DdlColumnModifySpec[]
  indexes?: DdlIndexSpec[]
  foreignKeys?: DdlForeignKeySpec[]
  /** One-time idempotent data backfill SQL statements executed before recording this migration */
  postMigrateSql?: string[]
}

export const MIGRATION_TABLE_NAME = '_app_schema_migrations'

export const CREATE_MIGRATION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS \`_app_schema_migrations\` (
  \`id\` VARCHAR(100) NOT NULL,
  \`description\` VARCHAR(255) NOT NULL,
  \`checksum\` VARCHAR(64) NOT NULL,
  \`executed_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
`.trim()

/**
 * 权威版本化 DDL 注册表（与 apps/server/prisma/schema.prisma 保持严格一致）。
 * 后续若在 schema.prisma 中新增表、字段、索引或外键，只需在数组末尾追加新迁移项，
 * 服务端启动时会自动检测库表完整性并幂等补齐缺失结构。
 */
export const DDL_MIGRATIONS: DdlMigration[] = [
  {
    id: '20261207_001_core_tables',
    description: '初始化核心项目管理表（用户、项目、迭代、需求、操作日志、结转记录）',
    tables: [
      {
        name: 'users',
        createSql: `
CREATE TABLE IF NOT EXISTS \`users\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`username\` VARCHAR(64) NOT NULL,
  \`password_hash\` VARCHAR(255) NOT NULL,
  \`real_name\` VARCHAR(64) NOT NULL,
  \`role\` ENUM('ADMIN', 'MEMBER') NOT NULL DEFAULT 'MEMBER',
  \`is_active\` BOOLEAN NOT NULL DEFAULT true,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`users_username_key\`(\`username\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'username', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'password_hash', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'real_name', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'role', definitionSql: "ENUM('ADMIN', 'MEMBER') NOT NULL DEFAULT 'MEMBER'" },
          { name: 'is_active', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'projects',
        createSql: `
CREATE TABLE IF NOT EXISTS \`projects\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL,
  \`category\` ENUM('PRODUCT', 'CUSTOMER') NOT NULL DEFAULT 'CUSTOMER',
  \`color\` VARCHAR(20) NOT NULL DEFAULT '#2563eb',
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`is_archived\` BOOLEAN NOT NULL DEFAULT false,
  \`dingtalk_webhook\` VARCHAR(512) NULL,
  \`dingtalk_secret\` VARCHAR(255) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`projects_name_key\`(\`name\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'category', definitionSql: "ENUM('PRODUCT', 'CUSTOMER') NOT NULL DEFAULT 'CUSTOMER'" },
          { name: 'color', definitionSql: "VARCHAR(20) NOT NULL DEFAULT '#2563eb'" },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'is_archived', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'dingtalk_webhook', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'dingtalk_secret', definitionSql: 'VARCHAR(255) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'sprints',
        createSql: `
CREATE TABLE IF NOT EXISTS \`sprints\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL,
  \`start_date\` DATE NOT NULL,
  \`end_date\` DATE NOT NULL,
  \`status\` ENUM('PLANNED', 'ACTIVE', 'CLOSED') NOT NULL DEFAULT 'PLANNED',
  \`goal\` VARCHAR(500) NULL,
  \`closed_at\` DATETIME(3) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`sprints_name_key\`(\`name\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'start_date', definitionSql: "DATE NOT NULL DEFAULT '2026-01-01'" },
          { name: 'end_date', definitionSql: "DATE NOT NULL DEFAULT '2026-01-14'" },
          { name: 'status', definitionSql: "ENUM('PLANNED', 'ACTIVE', 'CLOSED') NOT NULL DEFAULT 'PLANNED'" },
          { name: 'goal', definitionSql: 'VARCHAR(500) NULL' },
          { name: 'closed_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'work_items',
        createSql: `
CREATE TABLE IF NOT EXISTS \`work_items\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`code\` VARCHAR(64) NOT NULL,
  \`project_id\` INTEGER NOT NULL,
  \`module_name\` VARCHAR(100) NOT NULL DEFAULT '',
  \`type\` ENUM('REQ', 'BUG', 'RESEARCH', 'OTHER') NOT NULL DEFAULT 'REQ',
  \`description\` TEXT NOT NULL,
  \`priority\` ENUM('P0', 'P1', 'P2') NOT NULL DEFAULT 'P1',
  \`owner_id\` INTEGER NULL,
  \`sprint_id\` INTEGER NULL,
  \`status\` ENUM('UNSCHEDULED', 'NOT_STARTED', 'IN_PROGRESS', 'INTEGRATING', 'COMPLETED', 'PENDING_RELEASE', 'RELEASED') NOT NULL DEFAULT 'UNSCHEDULED',
  \`carry_over_count\` INTEGER NOT NULL DEFAULT 0,
  \`remark\` TEXT NULL,
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`release_version\` VARCHAR(64) NULL,
  \`released_at\` DATETIME(3) NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`work_items_code_key\`(\`code\`),
  INDEX \`work_items_project_id_idx\`(\`project_id\`),
  INDEX \`work_items_sprint_id_idx\`(\`sprint_id\`),
  INDEX \`work_items_owner_id_idx\`(\`owner_id\`),
  INDEX \`work_items_status_idx\`(\`status\`),
  INDEX \`work_items_sort_order_idx\`(\`sort_order\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'code', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'project_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'module_name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'type', definitionSql: "ENUM('REQ', 'BUG', 'RESEARCH', 'OTHER') NOT NULL DEFAULT 'REQ'" },
          { name: 'description', definitionSql: 'TEXT NOT NULL' },
          { name: 'priority', definitionSql: "ENUM('P0', 'P1', 'P2') NOT NULL DEFAULT 'P1'" },
          { name: 'owner_id', definitionSql: 'INTEGER NULL' },
          { name: 'sprint_id', definitionSql: 'INTEGER NULL' },
          {
            name: 'status',
            definitionSql:
              "ENUM('UNSCHEDULED', 'NOT_STARTED', 'IN_PROGRESS', 'INTEGRATING', 'COMPLETED', 'PENDING_RELEASE', 'RELEASED') NOT NULL DEFAULT 'UNSCHEDULED'"
          },
          { name: 'carry_over_count', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'release_version', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'released_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'work_item_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`work_item_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`work_item_id\` INTEGER NOT NULL,
  \`operator_id\` INTEGER NULL,
  \`action\` VARCHAR(64) NOT NULL,
  \`field_name\` VARCHAR(64) NULL,
  \`old_value\` TEXT NULL,
  \`new_value\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`work_item_logs_work_item_id_created_at_idx\`(\`work_item_id\`, \`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'work_item_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'operator_id', definitionSql: 'INTEGER NULL' },
          { name: 'action', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'field_name', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'old_value', definitionSql: 'TEXT NULL' },
          { name: 'new_value', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'sprint_carry_over_records',
        createSql: `
CREATE TABLE IF NOT EXISTS \`sprint_carry_over_records\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`work_item_id\` INTEGER NOT NULL,
  \`from_sprint_id\` INTEGER NOT NULL,
  \`to_sprint_id\` INTEGER NOT NULL,
  \`status_at_carry\` ENUM('UNSCHEDULED', 'NOT_STARTED', 'IN_PROGRESS', 'INTEGRATING', 'COMPLETED', 'PENDING_RELEASE', 'RELEASED') NOT NULL,
  \`operator_id\` INTEGER NULL,
  \`carried_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`sprint_carry_over_records_from_sprint_id_idx\`(\`from_sprint_id\`),
  INDEX \`sprint_carry_over_records_to_sprint_id_idx\`(\`to_sprint_id\`),
  INDEX \`sprint_carry_over_records_work_item_id_idx\`(\`work_item_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'work_item_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'from_sprint_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'to_sprint_id', definitionSql: 'INTEGER NOT NULL' },
          {
            name: 'status_at_carry',
            definitionSql:
              "ENUM('UNSCHEDULED', 'NOT_STARTED', 'IN_PROGRESS', 'INTEGRATING', 'COMPLETED', 'PENDING_RELEASE', 'RELEASED') NOT NULL DEFAULT 'NOT_STARTED'"
          },
          { name: 'operator_id', definitionSql: 'INTEGER NULL' },
          { name: 'carried_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'work_items',
        referencedTable: 'projects',
        constraintName: 'work_items_project_id_fkey',
        addSql:
          'ALTER TABLE `work_items` ADD CONSTRAINT `work_items_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE'
      },
      {
        table: 'work_items',
        referencedTable: 'users',
        constraintName: 'work_items_owner_id_fkey',
        addSql:
          'ALTER TABLE `work_items` ADD CONSTRAINT `work_items_owner_id_fkey` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'work_items',
        referencedTable: 'sprints',
        constraintName: 'work_items_sprint_id_fkey',
        addSql:
          'ALTER TABLE `work_items` ADD CONSTRAINT `work_items_sprint_id_fkey` FOREIGN KEY (`sprint_id`) REFERENCES `sprints`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'work_items',
        referencedTable: 'users',
        constraintName: 'work_items_created_by_id_fkey',
        addSql:
          'ALTER TABLE `work_items` ADD CONSTRAINT `work_items_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'work_item_logs',
        referencedTable: 'work_items',
        constraintName: 'work_item_logs_work_item_id_fkey',
        addSql:
          'ALTER TABLE `work_item_logs` ADD CONSTRAINT `work_item_logs_work_item_id_fkey` FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'work_item_logs',
        referencedTable: 'users',
        constraintName: 'work_item_logs_operator_id_fkey',
        addSql:
          'ALTER TABLE `work_item_logs` ADD CONSTRAINT `work_item_logs_operator_id_fkey` FOREIGN KEY (`operator_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'sprint_carry_over_records',
        referencedTable: 'work_items',
        constraintName: 'sprint_carry_over_records_work_item_id_fkey',
        addSql:
          'ALTER TABLE `sprint_carry_over_records` ADD CONSTRAINT `sprint_carry_over_records_work_item_id_fkey` FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'sprint_carry_over_records',
        referencedTable: 'sprints',
        constraintName: 'sprint_carry_over_records_from_sprint_id_fkey',
        addSql:
          'ALTER TABLE `sprint_carry_over_records` ADD CONSTRAINT `sprint_carry_over_records_from_sprint_id_fkey` FOREIGN KEY (`from_sprint_id`) REFERENCES `sprints`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'sprint_carry_over_records',
        referencedTable: 'sprints',
        constraintName: 'sprint_carry_over_records_to_sprint_id_fkey',
        addSql:
          'ALTER TABLE `sprint_carry_over_records` ADD CONSTRAINT `sprint_carry_over_records_to_sprint_id_fkey` FOREIGN KEY (`to_sprint_id`) REFERENCES `sprints`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'sprint_carry_over_records',
        referencedTable: 'users',
        constraintName: 'sprint_carry_over_records_operator_id_fkey',
        addSql:
          'ALTER TABLE `sprint_carry_over_records` ADD CONSTRAINT `sprint_carry_over_records_operator_id_fkey` FOREIGN KEY (`operator_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261207_002_yunxiao_tables',
    description: '初始化系统配置与阿里云效账号绑定表',
    tables: [
      {
        name: 'system_settings',
        createSql: `
CREATE TABLE IF NOT EXISTS \`system_settings\` (
  \`key\` VARCHAR(100) NOT NULL,
  \`value\` TEXT NOT NULL,
  \`updated_at\` DATETIME(3) NOT NULL,

  PRIMARY KEY (\`key\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'key', definitionSql: 'VARCHAR(100) NOT NULL' },
          { name: 'value', definitionSql: 'TEXT NOT NULL' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'user_yunxiao_bindings',
        createSql: `
CREATE TABLE IF NOT EXISTS \`user_yunxiao_bindings\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`user_id\` INTEGER NOT NULL,
  \`org_id\` VARCHAR(64) NOT NULL,
  \`org_name\` VARCHAR(128) NULL,
  \`yunxiao_user_id\` VARCHAR(64) NULL,
  \`yunxiao_username\` VARCHAR(128) NULL,
  \`yunxiao_name\` VARCHAR(128) NULL,
  \`yunxiao_email\` VARCHAR(128) NULL,
  \`token_encrypted\` TEXT NOT NULL,
  \`token_mask\` VARCHAR(64) NOT NULL,
  \`last_verified_at\` DATETIME(3) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`user_yunxiao_bindings_user_id_key\`(\`user_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'user_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'org_id', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'org_name', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'yunxiao_user_id', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'yunxiao_username', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'yunxiao_name', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'yunxiao_email', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'token_encrypted', definitionSql: 'TEXT NOT NULL' },
          { name: 'token_mask', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'last_verified_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'user_yunxiao_bindings',
        referencedTable: 'users',
        constraintName: 'user_yunxiao_bindings_user_id_fkey',
        addSql:
          'ALTER TABLE `user_yunxiao_bindings` ADD CONSTRAINT `user_yunxiao_bindings_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261208_003_asset_ledger_tables',
    description: '新增资源台账模块 5 张表（云账号、服务器与面板、服务与端口、微信小程序、资产审计日志）',
    tables: [
      {
        name: 'asset_cloud_accounts',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_cloud_accounts\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`provider\` VARCHAR(32) NOT NULL,
  \`entity_name\` VARCHAR(128) NOT NULL,
  \`console_url\` VARCHAR(512) NULL,
  \`account\` VARCHAR(128) NOT NULL,
  \`password_encrypted\` TEXT NULL,
  \`password_mask\` VARCHAR(64) NULL,
  \`contact\` VARCHAR(128) NULL,
  \`remark\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  INDEX \`asset_cloud_accounts_provider_idx\`(\`provider\`),
  UNIQUE INDEX \`asset_cloud_accounts_provider_account_key\`(\`provider\`, \`account\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'provider', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'entity_name', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'console_url', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'account', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'password_encrypted', definitionSql: 'TEXT NULL' },
          { name: 'password_mask', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'contact', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'asset_servers',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_servers\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL,
  \`provider\` VARCHAR(32) NOT NULL,
  \`ip\` VARCHAR(64) NOT NULL,
  \`env\` ENUM('PROD', 'STAGING', 'TEST', 'GRAY') NOT NULL DEFAULT 'PROD',
  \`purpose\` VARCHAR(255) NOT NULL DEFAULT '',
  \`status\` ENUM('ACTIVE', 'DEPRECATED') NOT NULL DEFAULT 'ACTIVE',
  \`expire_at\` DATE NULL,
  \`ssh_port\` INTEGER NOT NULL DEFAULT 22,
  \`ssh_account\` VARCHAR(64) NULL,
  \`ssh_password_encrypted\` TEXT NULL,
  \`ssh_password_mask\` VARCHAR(64) NULL,
  \`panel_type\` ENUM('ONE_PANEL', 'BT', 'NONE') NOT NULL DEFAULT 'NONE',
  \`panel_url\` VARCHAR(512) NULL,
  \`panel_account\` VARCHAR(64) NULL,
  \`panel_password_encrypted\` TEXT NULL,
  \`panel_password_mask\` VARCHAR(64) NULL,
  \`project_id\` INTEGER NULL,
  \`cloud_account_id\` INTEGER NULL,
  \`remark\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`asset_servers_ip_key\`(\`ip\`),
  INDEX \`asset_servers_env_idx\`(\`env\`),
  INDEX \`asset_servers_status_idx\`(\`status\`),
  INDEX \`asset_servers_expire_at_idx\`(\`expire_at\`),
  INDEX \`asset_servers_project_id_idx\`(\`project_id\`),
  INDEX \`asset_servers_cloud_account_id_idx\`(\`cloud_account_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'provider', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'ip', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'env', definitionSql: "ENUM('PROD', 'STAGING', 'TEST', 'GRAY') NOT NULL DEFAULT 'PROD'" },
          { name: 'purpose', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'status', definitionSql: "ENUM('ACTIVE', 'DEPRECATED') NOT NULL DEFAULT 'ACTIVE'" },
          { name: 'expire_at', definitionSql: 'DATE NULL' },
          { name: 'ssh_port', definitionSql: 'INTEGER NOT NULL DEFAULT 22' },
          { name: 'ssh_account', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'ssh_password_encrypted', definitionSql: 'TEXT NULL' },
          { name: 'ssh_password_mask', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'panel_type', definitionSql: "ENUM('ONE_PANEL', 'BT', 'NONE') NOT NULL DEFAULT 'NONE'" },
          { name: 'panel_url', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'panel_account', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'panel_password_encrypted', definitionSql: 'TEXT NULL' },
          { name: 'panel_password_mask', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'project_id', definitionSql: 'INTEGER NULL' },
          { name: 'cloud_account_id', definitionSql: 'INTEGER NULL' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'asset_services',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_services\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(128) NOT NULL,
  \`system_module\` VARCHAR(128) NOT NULL DEFAULT '',
  \`server_id\` INTEGER NULL,
  \`host_ip\` VARCHAR(64) NOT NULL,
  \`port\` INTEGER NOT NULL,
  \`redis_host\` VARCHAR(64) NULL,
  \`redis_db\` INTEGER NULL,
  \`env\` ENUM('PROD', 'STAGING', 'TEST', 'GRAY') NOT NULL DEFAULT 'PROD',
  \`project_id\` INTEGER NULL,
  \`remark\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  INDEX \`asset_services_server_id_idx\`(\`server_id\`),
  INDEX \`asset_services_redis_host_redis_db_idx\`(\`redis_host\`, \`redis_db\`),
  INDEX \`asset_services_env_idx\`(\`env\`),
  INDEX \`asset_services_project_id_idx\`(\`project_id\`),
  UNIQUE INDEX \`asset_services_host_ip_port_key\`(\`host_ip\`, \`port\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'system_module', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'server_id', definitionSql: 'INTEGER NULL' },
          { name: 'host_ip', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'port', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'redis_host', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'redis_db', definitionSql: 'INTEGER NULL' },
          { name: 'env', definitionSql: "ENUM('PROD', 'STAGING', 'TEST', 'GRAY') NOT NULL DEFAULT 'PROD'" },
          { name: 'project_id', definitionSql: 'INTEGER NULL' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'asset_mini_programs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_mini_programs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`customer_name\` VARCHAR(128) NOT NULL,
  \`name\` VARCHAR(128) NOT NULL,
  \`app_id\` VARCHAR(64) NOT NULL,
  \`app_secret_encrypted\` TEXT NULL,
  \`app_secret_mask\` VARCHAR(64) NULL,
  \`admin_name\` VARCHAR(64) NULL,
  \`admin_contact\` VARCHAR(128) NULL,
  \`annual_review_date\` DATE NULL,
  \`project_id\` INTEGER NULL,
  \`remark\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  UNIQUE INDEX \`asset_mini_programs_app_id_key\`(\`app_id\`),
  INDEX \`asset_mini_programs_annual_review_date_idx\`(\`annual_review_date\`),
  INDEX \`asset_mini_programs_project_id_idx\`(\`project_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'customer_name', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'name', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'app_id', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'app_secret_encrypted', definitionSql: 'TEXT NULL' },
          { name: 'app_secret_mask', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'admin_name', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'admin_contact', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'annual_review_date', definitionSql: 'DATE NULL' },
          { name: 'project_id', definitionSql: 'INTEGER NULL' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'asset_audit_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_audit_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`operator_id\` INTEGER NULL,
  \`target_type\` ENUM('SERVER', 'SERVICE', 'MINI_PROGRAM', 'CLOUD_ACCOUNT', 'LEDGER') NOT NULL,
  \`target_id\` INTEGER NULL,
  \`target_label\` VARCHAR(191) NOT NULL,
  \`action\` VARCHAR(64) NOT NULL,
  \`detail\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`asset_audit_logs_target_type_created_at_idx\`(\`target_type\`, \`created_at\`),
  INDEX \`asset_audit_logs_operator_id_created_at_idx\`(\`operator_id\`, \`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'operator_id', definitionSql: 'INTEGER NULL' },
          {
            name: 'target_type',
            definitionSql:
              "ENUM('SERVER', 'SERVICE', 'MINI_PROGRAM', 'CLOUD_ACCOUNT', 'LEDGER') NOT NULL DEFAULT 'LEDGER'"
          },
          { name: 'target_id', definitionSql: 'INTEGER NULL' },
          { name: 'target_label', definitionSql: "VARCHAR(191) NOT NULL DEFAULT ''" },
          { name: 'action', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'detail', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'asset_servers',
        referencedTable: 'projects',
        constraintName: 'asset_servers_project_id_fkey',
        addSql:
          'ALTER TABLE `asset_servers` ADD CONSTRAINT `asset_servers_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'asset_servers',
        referencedTable: 'asset_cloud_accounts',
        constraintName: 'asset_servers_cloud_account_id_fkey',
        addSql:
          'ALTER TABLE `asset_servers` ADD CONSTRAINT `asset_servers_cloud_account_id_fkey` FOREIGN KEY (`cloud_account_id`) REFERENCES `asset_cloud_accounts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'asset_services',
        referencedTable: 'asset_servers',
        constraintName: 'asset_services_server_id_fkey',
        addSql:
          'ALTER TABLE `asset_services` ADD CONSTRAINT `asset_services_server_id_fkey` FOREIGN KEY (`server_id`) REFERENCES `asset_servers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'asset_services',
        referencedTable: 'projects',
        constraintName: 'asset_services_project_id_fkey',
        addSql:
          'ALTER TABLE `asset_services` ADD CONSTRAINT `asset_services_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'asset_mini_programs',
        referencedTable: 'projects',
        constraintName: 'asset_mini_programs_project_id_fkey',
        addSql:
          'ALTER TABLE `asset_mini_programs` ADD CONSTRAINT `asset_mini_programs_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'asset_audit_logs',
        referencedTable: 'users',
        constraintName: 'asset_audit_logs_operator_id_fkey',
        addSql:
          'ALTER TABLE `asset_audit_logs` ADD CONSTRAINT `asset_audit_logs_operator_id_fkey` FOREIGN KEY (`operator_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261208_004_aliyun_domain_dns',
    description: '新增多主体阿里云域名台账表、云账号 OpenAPI 凭据字段及审计枚举扩展',
    tables: [
      {
        name: 'asset_domains',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_domains\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`cloud_account_id\` INTEGER NULL,
  \`provider\` VARCHAR(32) NOT NULL DEFAULT '阿里云',
  \`domain_name\` VARCHAR(191) NOT NULL,
  \`punycode\` VARCHAR(191) NULL,
  \`source\` ENUM('BOTH', 'ALIDNS_ONLY', 'DOMAIN_ONLY', 'MANUAL') NOT NULL DEFAULT 'MANUAL',
  \`sync_status\` ENUM('ACTIVE', 'REMOVED') NOT NULL DEFAULT 'ACTIVE',
  \`alidns_domain_id\` VARCHAR(64) NULL,
  \`domain_instance_id\` VARCHAR(64) NULL,
  \`dns_servers_json\` TEXT NULL,
  \`record_count\` INTEGER NOT NULL DEFAULT 0,
  \`version_code\` VARCHAR(64) NULL,
  \`register_at\` DATE NULL,
  \`expire_at\` DATE NULL,
  \`domain_status\` VARCHAR(64) NULL,
  \`is_read_only\` BOOLEAN NOT NULL DEFAULT false,
  \`project_id\` INTEGER NULL,
  \`remark\` TEXT NULL,
  \`last_synced_at\` DATETIME(3) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL,

  INDEX \`asset_domains_domain_name_idx\`(\`domain_name\`),
  INDEX \`asset_domains_expire_at_idx\`(\`expire_at\`),
  INDEX \`asset_domains_project_id_idx\`(\`project_id\`),
  INDEX \`asset_domains_sync_status_idx\`(\`sync_status\`),
  UNIQUE INDEX \`asset_domains_cloud_account_id_domain_name_key\`(\`cloud_account_id\`, \`domain_name\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'cloud_account_id', definitionSql: 'INTEGER NULL' },
          { name: 'provider', definitionSql: "VARCHAR(32) NOT NULL DEFAULT '阿里云'" },
          { name: 'domain_name', definitionSql: "VARCHAR(191) NOT NULL DEFAULT ''" },
          { name: 'punycode', definitionSql: 'VARCHAR(191) NULL' },
          { name: 'source', definitionSql: "ENUM('BOTH', 'ALIDNS_ONLY', 'DOMAIN_ONLY', 'MANUAL') NOT NULL DEFAULT 'MANUAL'" },
          { name: 'sync_status', definitionSql: "ENUM('ACTIVE', 'REMOVED') NOT NULL DEFAULT 'ACTIVE'" },
          { name: 'alidns_domain_id', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'domain_instance_id', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'dns_servers_json', definitionSql: 'TEXT NULL' },
          { name: 'record_count', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'version_code', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'register_at', definitionSql: 'DATE NULL' },
          { name: 'expire_at', definitionSql: 'DATE NULL' },
          { name: 'domain_status', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'is_read_only', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'project_id', definitionSql: 'INTEGER NULL' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'last_synced_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    columns: [
      { table: 'asset_cloud_accounts', column: 'api_enabled', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
      { table: 'asset_cloud_accounts', column: 'api_access_key_id_enc', definitionSql: 'TEXT NULL' },
      { table: 'asset_cloud_accounts', column: 'api_access_key_id_mask', definitionSql: 'VARCHAR(64) NULL' },
      { table: 'asset_cloud_accounts', column: 'api_access_key_sec_enc', definitionSql: 'TEXT NULL' },
      { table: 'asset_cloud_accounts', column: 'api_access_key_sec_mask', definitionSql: 'VARCHAR(64) NULL' },
      { table: 'asset_cloud_accounts', column: 'api_dns_read_only', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
      { table: 'asset_cloud_accounts', column: 'api_last_sync_at', definitionSql: 'DATETIME(3) NULL' },
      { table: 'asset_cloud_accounts', column: 'api_last_sync_status', definitionSql: 'VARCHAR(32) NULL' },
      { table: 'asset_cloud_accounts', column: 'api_last_sync_error', definitionSql: 'TEXT NULL' }
    ],
    columnModifications: [
      {
        table: 'asset_audit_logs',
        column: 'target_type',
        requiredTypeToken: "'DNS_RECORD'",
        modifySql:
          "ALTER TABLE `asset_audit_logs` MODIFY COLUMN `target_type` ENUM('SERVER', 'SERVICE', 'MINI_PROGRAM', 'CLOUD_ACCOUNT', 'DOMAIN', 'DNS_RECORD', 'LEDGER') NOT NULL"
      }
    ],
    foreignKeys: [
      {
        table: 'asset_domains',
        referencedTable: 'asset_cloud_accounts',
        constraintName: 'asset_domains_cloud_account_id_fkey',
        addSql:
          'ALTER TABLE `asset_domains` ADD CONSTRAINT `asset_domains_cloud_account_id_fkey` FOREIGN KEY (`cloud_account_id`) REFERENCES `asset_cloud_accounts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'asset_domains',
        referencedTable: 'projects',
        constraintName: 'asset_domains_project_id_fkey',
        addSql:
          'ALTER TABLE `asset_domains` ADD CONSTRAINT `asset_domains_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261208_006_login_operation_logs',
    description: '新增登录日志与操作日志表（系统管理 · 登录日志）',
    tables: [
      {
        name: 'login_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`login_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`user_id\` INTEGER NULL,
  \`username\` VARCHAR(64) NOT NULL,
  \`success\` BOOLEAN NOT NULL,
  \`fail_reason\` VARCHAR(32) NULL,
  \`ip\` VARCHAR(64) NULL,
  \`user_agent\` VARCHAR(512) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`login_logs_created_at_idx\`(\`created_at\`),
  INDEX \`login_logs_user_id_created_at_idx\`(\`user_id\`, \`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'user_id', definitionSql: 'INTEGER NULL' },
          { name: 'username', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'success', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'fail_reason', definitionSql: 'VARCHAR(32) NULL' },
          { name: 'ip', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'user_agent', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'operation_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`operation_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`user_id\` INTEGER NULL,
  \`module\` VARCHAR(32) NOT NULL,
  \`action\` VARCHAR(64) NOT NULL,
  \`method\` VARCHAR(10) NOT NULL,
  \`route\` VARCHAR(191) NOT NULL,
  \`target_id\` VARCHAR(64) NULL,
  \`summary\` TEXT NULL,
  \`status_code\` INTEGER NOT NULL,
  \`duration_ms\` INTEGER NOT NULL,
  \`ip\` VARCHAR(64) NULL,
  \`user_agent\` VARCHAR(512) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`operation_logs_created_at_idx\`(\`created_at\`),
  INDEX \`operation_logs_user_id_created_at_idx\`(\`user_id\`, \`created_at\`),
  INDEX \`operation_logs_module_created_at_idx\`(\`module\`, \`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'user_id', definitionSql: 'INTEGER NULL' },
          { name: 'module', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'action', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'method', definitionSql: "VARCHAR(10) NOT NULL DEFAULT ''" },
          { name: 'route', definitionSql: "VARCHAR(191) NOT NULL DEFAULT ''" },
          { name: 'target_id', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'summary', definitionSql: 'TEXT NULL' },
          { name: 'status_code', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'duration_ms', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'ip', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'user_agent', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'login_logs',
        referencedTable: 'users',
        constraintName: 'login_logs_user_id_fkey',
        addSql:
          'ALTER TABLE `login_logs` ADD CONSTRAINT `login_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'operation_logs',
        referencedTable: 'users',
        constraintName: 'operation_logs_user_id_fkey',
        addSql:
          'ALTER TABLE `operation_logs` ADD CONSTRAINT `operation_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261209_007_login_log_type',
    description: '登录日志表新增登录方式字段（区分密码登录与会话续登）',
    columns: [
      {
        table: 'login_logs',
        column: 'login_type',
        definitionSql: "VARCHAR(16) NOT NULL DEFAULT 'PASSWORD'"
      }
    ]
  },
  {
    id: '20261210_008_multi_yunxiao_obs_configs',
    description: '新增多套云效企业配置表与多套对象存储(OBS)配置表，支持设置主配置',
    tables: [
      {
        name: 'yunxiao_enterprise_configs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`yunxiao_enterprise_configs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL,
  \`api_base_url\` VARCHAR(255) NOT NULL,
  \`default_org_id\` VARCHAR(64) NOT NULL,
  \`default_org_name\` VARCHAR(128) NOT NULL DEFAULT '',
  \`is_primary\` BOOLEAN NOT NULL DEFAULT false,
  \`remark\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`yunxiao_enterprise_configs_is_primary_idx\`(\`is_primary\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'api_base_url', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'default_org_id', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'default_org_name', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'is_primary', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'storage_obs_configs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`storage_obs_configs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL,
  \`provider\` VARCHAR(32) NOT NULL DEFAULT '华为云 OBS',
  \`enabled\` BOOLEAN NOT NULL DEFAULT true,
  \`is_primary\` BOOLEAN NOT NULL DEFAULT false,
  \`endpoint\` VARCHAR(255) NOT NULL,
  \`bucket\` VARCHAR(128) NOT NULL,
  \`path_prefix\` VARCHAR(180) NOT NULL DEFAULT 'gridflow/work-items',
  \`custom_domain\` VARCHAR(255) NOT NULL DEFAULT '',
  \`acl\` VARCHAR(32) NOT NULL DEFAULT 'none',
  \`access_mode\` VARCHAR(16) NOT NULL DEFAULT 'public',
  \`access_key_id_enc\` TEXT NULL,
  \`access_key_id_mask\` VARCHAR(64) NULL,
  \`secret_key_enc\` TEXT NULL,
  \`secret_key_mask\` VARCHAR(64) NULL,
  \`last_test_at\` DATETIME(3) NULL,
  \`last_test_ok\` BOOLEAN NULL,
  \`last_test_message\` TEXT NULL,
  \`remark\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`storage_obs_configs_is_primary_idx\`(\`is_primary\`),
  INDEX \`storage_obs_configs_enabled_idx\`(\`enabled\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'provider', definitionSql: "VARCHAR(32) NOT NULL DEFAULT '华为云 OBS'" },
          { name: 'enabled', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'is_primary', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'endpoint', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'bucket', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'path_prefix', definitionSql: "VARCHAR(180) NOT NULL DEFAULT 'gridflow/work-items'" },
          { name: 'custom_domain', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'acl', definitionSql: "VARCHAR(32) NOT NULL DEFAULT 'none'" },
          { name: 'access_mode', definitionSql: "VARCHAR(16) NOT NULL DEFAULT 'public'" },
          { name: 'access_key_id_enc', definitionSql: 'TEXT NULL' },
          { name: 'access_key_id_mask', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'secret_key_enc', definitionSql: 'TEXT NULL' },
          { name: 'secret_key_mask', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'last_test_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'last_test_ok', definitionSql: 'BOOLEAN NULL' },
          { name: 'last_test_message', definitionSql: 'TEXT NULL' },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ]
  },
  {
    id: '20261210_009_customer_feedback_module',
    description: '新增客户反馈与需求评估排期模块表（客户反馈本、专题、反馈条目、反馈-需求关联、版本发布记录、变更日志）',
    tables: [
      {
        name: 'customer_feedback_boards',
        createSql: `
CREATE TABLE IF NOT EXISTS \`customer_feedback_boards\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(100) NOT NULL,
  \`code\` VARCHAR(32) NOT NULL,
  \`default_project_id\` INTEGER NULL,
  \`owner_id\` INTEGER NULL,
  \`color\` VARCHAR(20) NOT NULL DEFAULT '#2563eb',
  \`external_doc_url\` VARCHAR(512) NULL,
  \`auto_release_on_work_items_done\` BOOLEAN NOT NULL DEFAULT true,
  \`share_enabled\` BOOLEAN NOT NULL DEFAULT false,
  \`share_token\` VARCHAR(64) NULL,
  \`share_passcode\` VARCHAR(32) NULL,
  \`allow_public_submit\` BOOLEAN NOT NULL DEFAULT false,
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`is_archived\` BOOLEAN NOT NULL DEFAULT false,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`customer_feedback_boards_name_key\`(\`name\`),
  UNIQUE INDEX \`customer_feedback_boards_code_key\`(\`code\`),
  UNIQUE INDEX \`customer_feedback_boards_share_token_key\`(\`share_token\`),
  INDEX \`customer_feedback_boards_default_project_id_idx\`(\`default_project_id\`),
  INDEX \`customer_feedback_boards_owner_id_idx\`(\`owner_id\`),
  INDEX \`customer_feedback_boards_is_archived_sort_order_idx\`(\`is_archived\`, \`sort_order\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'code', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'default_project_id', definitionSql: 'INTEGER NULL' },
          { name: 'owner_id', definitionSql: 'INTEGER NULL' },
          { name: 'color', definitionSql: "VARCHAR(20) NOT NULL DEFAULT '#2563eb'" },
          { name: 'external_doc_url', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'auto_release_on_work_items_done', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'share_enabled', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'share_token', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'share_passcode', definitionSql: 'VARCHAR(32) NULL' },
          { name: 'allow_public_submit', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'is_archived', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'customer_feedback_sections',
        createSql: `
CREATE TABLE IF NOT EXISTS \`customer_feedback_sections\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`board_id\` INTEGER NOT NULL,
  \`name\` VARCHAR(100) NOT NULL,
  \`default_project_id\` INTEGER NULL,
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`customer_feedback_sections_board_id_name_key\`(\`board_id\`, \`name\`),
  INDEX \`customer_feedback_sections_board_id_sort_order_idx\`(\`board_id\`, \`sort_order\`),
  INDEX \`customer_feedback_sections_default_project_id_idx\`(\`default_project_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'board_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'default_project_id', definitionSql: 'INTEGER NULL' },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'customer_releases',
        createSql: `
CREATE TABLE IF NOT EXISTS \`customer_releases\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`board_id\` INTEGER NOT NULL,
  \`version\` VARCHAR(64) NOT NULL,
  \`released_at\` DATE NOT NULL,
  \`summary\` TEXT NOT NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`customer_releases_board_id_version_key\`(\`board_id\`, \`version\`),
  INDEX \`customer_releases_board_id_released_at_idx\`(\`board_id\`, \`released_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'board_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'version', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'released_at', definitionSql: "DATE NOT NULL DEFAULT '2026-01-01'" },
          { name: 'summary', definitionSql: 'TEXT NOT NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'customer_feedback_items',
        createSql: `
CREATE TABLE IF NOT EXISTS \`customer_feedback_items\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`board_id\` INTEGER NOT NULL,
  \`section_id\` INTEGER NULL,
  \`seq_no\` INTEGER NOT NULL,
  \`module_name\` VARCHAR(100) NOT NULL DEFAULT '',
  \`reporter_name\` VARCHAR(64) NOT NULL DEFAULT '',
  \`reporter_contact\` VARCHAR(128) NULL,
  \`reported_at\` DATE NOT NULL,
  \`type\` ENUM('REQ', 'BUG', 'OPT', 'CONSULT') NOT NULL DEFAULT 'REQ',
  \`content\` TEXT NOT NULL,
  \`priority\` ENUM('P0', 'P1', 'P2') NOT NULL DEFAULT 'P1',
  \`status\` ENUM('PENDING', 'CONFIRMED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'RELEASED', 'DEFERRED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  \`auto_sync_status\` BOOLEAN NOT NULL DEFAULT true,
  \`planned_release_hint\` VARCHAR(120) NULL,
  \`estimated_days\` DECIMAL(6, 1) NULL,
  \`customer_reply\` TEXT NULL,
  \`internal_note\` TEXT NULL,
  \`release_id\` INTEGER NULL,
  \`source\` ENUM('INTERNAL', 'IMPORT', 'PUBLIC_FORM') NOT NULL DEFAULT 'INTERNAL',
  \`closed_at\` DATETIME(3) NULL,
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`customer_feedback_items_board_id_seq_no_key\`(\`board_id\`, \`seq_no\`),
  INDEX \`customer_feedback_items_board_id_status_idx\`(\`board_id\`, \`status\`),
  INDEX \`customer_feedback_items_section_id_idx\`(\`section_id\`),
  INDEX \`customer_feedback_items_status_idx\`(\`status\`),
  INDEX \`customer_feedback_items_release_id_idx\`(\`release_id\`),
  INDEX \`customer_feedback_items_reported_at_idx\`(\`reported_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'board_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'section_id', definitionSql: 'INTEGER NULL' },
          { name: 'seq_no', definitionSql: 'INTEGER NOT NULL DEFAULT 1' },
          { name: 'module_name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'reporter_name', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'reporter_contact', definitionSql: 'VARCHAR(128) NULL' },
          { name: 'reported_at', definitionSql: "DATE NOT NULL DEFAULT '2026-01-01'" },
          { name: 'type', definitionSql: "ENUM('REQ', 'BUG', 'OPT', 'CONSULT') NOT NULL DEFAULT 'REQ'" },
          { name: 'content', definitionSql: 'TEXT NOT NULL' },
          { name: 'priority', definitionSql: "ENUM('P0', 'P1', 'P2') NOT NULL DEFAULT 'P1'" },
          { name: 'status', definitionSql: "ENUM('PENDING', 'CONFIRMED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'RELEASED', 'DEFERRED', 'REJECTED') NOT NULL DEFAULT 'PENDING'" },
          { name: 'auto_sync_status', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'planned_release_hint', definitionSql: 'VARCHAR(120) NULL' },
          { name: 'estimated_days', definitionSql: 'DECIMAL(6, 1) NULL' },
          { name: 'customer_reply', definitionSql: 'TEXT NULL' },
          { name: 'internal_note', definitionSql: 'TEXT NULL' },
          { name: 'release_id', definitionSql: 'INTEGER NULL' },
          { name: 'source', definitionSql: "ENUM('INTERNAL', 'IMPORT', 'PUBLIC_FORM') NOT NULL DEFAULT 'INTERNAL'" },
          { name: 'closed_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'feedback_work_item_links',
        createSql: `
CREATE TABLE IF NOT EXISTS \`feedback_work_item_links\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`feedback_id\` INTEGER NOT NULL,
  \`work_item_id\` INTEGER NOT NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`feedback_work_item_links_feedback_id_work_item_id_key\`(\`feedback_id\`, \`work_item_id\`),
  INDEX \`feedback_work_item_links_work_item_id_idx\`(\`work_item_id\`),
  INDEX \`feedback_work_item_links_feedback_id_idx\`(\`feedback_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'feedback_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'work_item_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'customer_feedback_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`customer_feedback_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`feedback_id\` INTEGER NOT NULL,
  \`operator_id\` INTEGER NULL,
  \`operator_label\` VARCHAR(64) NOT NULL DEFAULT '系统',
  \`action\` VARCHAR(64) NOT NULL,
  \`field_name\` VARCHAR(64) NULL,
  \`old_value\` TEXT NULL,
  \`new_value\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`customer_feedback_logs_feedback_id_created_at_idx\`(\`feedback_id\`, \`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'feedback_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'operator_id', definitionSql: 'INTEGER NULL' },
          { name: 'operator_label', definitionSql: "VARCHAR(64) NOT NULL DEFAULT '系统'" },
          { name: 'action', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'field_name', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'old_value', definitionSql: 'TEXT NULL' },
          { name: 'new_value', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'customer_feedback_boards',
        referencedTable: 'projects',
        constraintName: 'customer_feedback_boards_default_project_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_boards` ADD CONSTRAINT `customer_feedback_boards_default_project_id_fkey` FOREIGN KEY (`default_project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_boards',
        referencedTable: 'users',
        constraintName: 'customer_feedback_boards_owner_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_boards` ADD CONSTRAINT `customer_feedback_boards_owner_id_fkey` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_sections',
        referencedTable: 'customer_feedback_boards',
        constraintName: 'customer_feedback_sections_board_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_sections` ADD CONSTRAINT `customer_feedback_sections_board_id_fkey` FOREIGN KEY (`board_id`) REFERENCES `customer_feedback_boards`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_sections',
        referencedTable: 'projects',
        constraintName: 'customer_feedback_sections_default_project_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_sections` ADD CONSTRAINT `customer_feedback_sections_default_project_id_fkey` FOREIGN KEY (`default_project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_releases',
        referencedTable: 'customer_feedback_boards',
        constraintName: 'customer_releases_board_id_fkey',
        addSql:
          'ALTER TABLE `customer_releases` ADD CONSTRAINT `customer_releases_board_id_fkey` FOREIGN KEY (`board_id`) REFERENCES `customer_feedback_boards`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'customer_releases',
        referencedTable: 'users',
        constraintName: 'customer_releases_created_by_id_fkey',
        addSql:
          'ALTER TABLE `customer_releases` ADD CONSTRAINT `customer_releases_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_items',
        referencedTable: 'customer_feedback_boards',
        constraintName: 'customer_feedback_items_board_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_items` ADD CONSTRAINT `customer_feedback_items_board_id_fkey` FOREIGN KEY (`board_id`) REFERENCES `customer_feedback_boards`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_items',
        referencedTable: 'customer_feedback_sections',
        constraintName: 'customer_feedback_items_section_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_items` ADD CONSTRAINT `customer_feedback_items_section_id_fkey` FOREIGN KEY (`section_id`) REFERENCES `customer_feedback_sections`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_items',
        referencedTable: 'customer_releases',
        constraintName: 'customer_feedback_items_release_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_items` ADD CONSTRAINT `customer_feedback_items_release_id_fkey` FOREIGN KEY (`release_id`) REFERENCES `customer_releases`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_items',
        referencedTable: 'users',
        constraintName: 'customer_feedback_items_created_by_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_items` ADD CONSTRAINT `customer_feedback_items_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'feedback_work_item_links',
        referencedTable: 'customer_feedback_items',
        constraintName: 'feedback_work_item_links_feedback_id_fkey',
        addSql:
          'ALTER TABLE `feedback_work_item_links` ADD CONSTRAINT `feedback_work_item_links_feedback_id_fkey` FOREIGN KEY (`feedback_id`) REFERENCES `customer_feedback_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'feedback_work_item_links',
        referencedTable: 'work_items',
        constraintName: 'feedback_work_item_links_work_item_id_fkey',
        addSql:
          'ALTER TABLE `feedback_work_item_links` ADD CONSTRAINT `feedback_work_item_links_work_item_id_fkey` FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'feedback_work_item_links',
        referencedTable: 'users',
        constraintName: 'feedback_work_item_links_created_by_id_fkey',
        addSql:
          'ALTER TABLE `feedback_work_item_links` ADD CONSTRAINT `feedback_work_item_links_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_logs',
        referencedTable: 'customer_feedback_items',
        constraintName: 'customer_feedback_logs_feedback_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_logs` ADD CONSTRAINT `customer_feedback_logs_feedback_id_fkey` FOREIGN KEY (`feedback_id`) REFERENCES `customer_feedback_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'customer_feedback_logs',
        referencedTable: 'users',
        constraintName: 'customer_feedback_logs_operator_id_fkey',
        addSql:
          'ALTER TABLE `customer_feedback_logs` ADD CONSTRAINT `customer_feedback_logs_operator_id_fkey` FOREIGN KEY (`operator_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261211_010_rbac_roles_and_permissions',
    description: '新增多角色 RBAC 权限管理表（roles、role_permissions、user_roles）',
    tables: [
      {
        name: 'roles',
        createSql: `
CREATE TABLE IF NOT EXISTS \`roles\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`code\` VARCHAR(64) NOT NULL,
  \`name\` VARCHAR(64) NOT NULL,
  \`description\` VARCHAR(255) NULL,
  \`color\` VARCHAR(20) NOT NULL DEFAULT '#2563eb',
  \`is_system\` BOOLEAN NOT NULL DEFAULT false,
  \`is_super_admin\` BOOLEAN NOT NULL DEFAULT false,
  \`sort_order\` INTEGER NOT NULL DEFAULT 100,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`roles_code_key\`(\`code\`),
  UNIQUE INDEX \`roles_name_key\`(\`name\`),
  INDEX \`roles_sort_order_idx\`(\`sort_order\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'code', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'name', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'description', definitionSql: 'VARCHAR(255) NULL' },
          { name: 'color', definitionSql: "VARCHAR(20) NOT NULL DEFAULT '#2563eb'" },
          { name: 'is_system', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'is_super_admin', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 100' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'role_permissions',
        createSql: `
CREATE TABLE IF NOT EXISTS \`role_permissions\` (
  \`role_id\` INTEGER NOT NULL,
  \`permission_code\` VARCHAR(64) NOT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`role_permissions_permission_code_idx\`(\`permission_code\`),
  PRIMARY KEY (\`role_id\`, \`permission_code\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'role_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'permission_code', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'user_roles',
        createSql: `
CREATE TABLE IF NOT EXISTS \`user_roles\` (
  \`user_id\` INTEGER NOT NULL,
  \`role_id\` INTEGER NOT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`user_roles_role_id_idx\`(\`role_id\`),
  PRIMARY KEY (\`user_id\`, \`role_id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'user_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'role_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'role_permissions',
        referencedTable: 'roles',
        constraintName: 'role_permissions_role_id_fkey',
        addSql:
          'ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'user_roles',
        referencedTable: 'users',
        constraintName: 'user_roles_user_id_fkey',
        addSql:
          'ALTER TABLE `user_roles` ADD CONSTRAINT `user_roles_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'user_roles',
        referencedTable: 'roles',
        constraintName: 'user_roles_role_id_fkey',
        addSql:
          'ALTER TABLE `user_roles` ADD CONSTRAINT `user_roles_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261210_009_api_tokens',
    description: '新增 API 令牌表与成员类型（供 MCP / CLI / Agent 使用）',
    tables: [
      {
        name: 'api_tokens',
        createSql: `
CREATE TABLE IF NOT EXISTS \`api_tokens\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`user_id\` INTEGER NOT NULL,
  \`name\` VARCHAR(64) NOT NULL,
  \`token_hash\` VARCHAR(64) NOT NULL,
  \`prefix\` VARCHAR(16) NOT NULL,
  \`note\` VARCHAR(255) NOT NULL DEFAULT '',
  \`last_used_at\` DATETIME(3) NULL,
  \`expires_at\` DATETIME(3) NULL,
  \`revoked_at\` DATETIME(3) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`api_tokens_token_hash_key\`(\`token_hash\`),
  INDEX \`api_tokens_user_id_idx\`(\`user_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'user_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'name', definitionSql: 'VARCHAR(64) NOT NULL' },
          { name: 'token_hash', definitionSql: 'VARCHAR(64) NOT NULL' },
          { name: 'prefix', definitionSql: 'VARCHAR(16) NOT NULL' },
          { name: 'note', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'last_used_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'expires_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'revoked_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'api_tokens',
        referencedTable: 'users',
        constraintName: 'api_tokens_user_id_fkey',
        addSql:
          'ALTER TABLE `api_tokens` ADD CONSTRAINT `api_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261210_008_work_item_meta_configurable',
    description: '工作项类型 / 完成状态改为可配置字符串（枚举不再写死在 DDL 中）',
    columnModifications: [
      {
        table: 'work_items',
        column: 'type',
        requiredTypeToken: 'varchar',
        modifySql: "ALTER TABLE `work_items` MODIFY COLUMN `type` VARCHAR(32) NOT NULL DEFAULT 'REQ'"
      },
      {
        table: 'work_items',
        column: 'status',
        requiredTypeToken: 'varchar',
        modifySql:
          "ALTER TABLE `work_items` MODIFY COLUMN `status` VARCHAR(32) NOT NULL DEFAULT 'UNSCHEDULED'"
      },
      {
        table: 'sprint_carry_over_records',
        column: 'status_at_carry',
        requiredTypeToken: 'varchar',
        modifySql:
          "ALTER TABLE `sprint_carry_over_records` MODIFY COLUMN `status_at_carry` VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED'"
      }
    ]
  },
  {
    id: '20261214_011_user_server_ssh_credentials',
    description: '新增个人服务器 SSH 凭据表（支持个人加密托管与失效重录）',
    tables: [
      {
        name: 'user_server_ssh_credentials',
        createSql: `
CREATE TABLE IF NOT EXISTS \`user_server_ssh_credentials\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`user_id\` INTEGER NOT NULL,
  \`server_id\` INTEGER NOT NULL,
  \`ssh_account\` VARCHAR(64) NOT NULL,
  \`ssh_password_encrypted\` TEXT NOT NULL,
  \`ssh_password_mask\` VARCHAR(64) NOT NULL,
  \`last_verified_at\` DATETIME(3) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`user_server_ssh_credentials_user_id_server_id_key\`(\`user_id\`, \`server_id\`),
  INDEX \`user_server_ssh_credentials_server_id_idx\`(\`server_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'user_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'server_id', definitionSql: 'INTEGER NOT NULL' },
          { name: 'ssh_account', definitionSql: "VARCHAR(64) NOT NULL DEFAULT 'root'" },
          { name: 'ssh_password_encrypted', definitionSql: 'TEXT NOT NULL' },
          { name: 'ssh_password_mask', definitionSql: "VARCHAR(64) NOT NULL DEFAULT '••••••••'" },
          { name: 'last_verified_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          {
            name: 'updated_at',
            definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'
          }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'user_server_ssh_credentials',
        referencedTable: 'users',
        constraintName: 'user_server_ssh_credentials_user_id_fkey',
        addSql:
          'ALTER TABLE `user_server_ssh_credentials` ADD CONSTRAINT `user_server_ssh_credentials_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'user_server_ssh_credentials',
        referencedTable: 'asset_servers',
        constraintName: 'user_server_ssh_credentials_server_id_fkey',
        addSql:
          'ALTER TABLE `user_server_ssh_credentials` ADD CONSTRAINT `user_server_ssh_credentials_server_id_fkey` FOREIGN KEY (`server_id`) REFERENCES `asset_servers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261214_012_asset_server_internal_ip',
    description: '服务器台账新增内网 IP 字段（优先走 VPC 内网 SSH，无需公网放行 22 端口）',
    columns: [
      {
        table: 'asset_servers',
        column: 'internal_ip',
        definitionSql: 'VARCHAR(64) NULL'
      }
    ]
  },
  {
    id: '20261214_013_asset_domain_projects',
    description: '新增域名与项目多对多关联表（asset_domain_projects）并回填历史单项目关联数据',
    tables: [
      {
        name: 'asset_domain_projects',
        createSql: `
CREATE TABLE IF NOT EXISTS \`asset_domain_projects\` (
  \`domain_id\` INTEGER NOT NULL,
  \`project_id\` INTEGER NOT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`asset_domain_projects_project_id_idx\`(\`project_id\`),
  PRIMARY KEY (\`domain_id\`, \`project_id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'domain_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'project_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'asset_domain_projects',
        referencedTable: 'asset_domains',
        constraintName: 'asset_domain_projects_domain_id_fkey',
        addSql:
          'ALTER TABLE `asset_domain_projects` ADD CONSTRAINT `asset_domain_projects_domain_id_fkey` FOREIGN KEY (`domain_id`) REFERENCES `asset_domains`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'asset_domain_projects',
        referencedTable: 'projects',
        constraintName: 'asset_domain_projects_project_id_fkey',
        addSql:
          'ALTER TABLE `asset_domain_projects` ADD CONSTRAINT `asset_domain_projects_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      }
    ],
    postMigrateSql: [
      `INSERT IGNORE INTO \`asset_domain_projects\` (\`domain_id\`, \`project_id\`, \`created_at\`)
SELECT d.\`id\`, d.\`project_id\`, COALESCE(d.\`updated_at\`, d.\`created_at\`, NOW(3))
FROM \`asset_domains\` d
INNER JOIN \`projects\` p ON p.\`id\` = d.\`project_id\`
WHERE d.\`project_id\` IS NOT NULL`
    ]
  },
  {
    id: '20261214_014_help_center_tables',
    description: '新增帮助中心五张业务表（help_sites / help_releases / help_doc_categories / help_docs / help_export_jobs）',
    tables: [
      {
        name: 'help_sites',
        createSql: `
CREATE TABLE IF NOT EXISTS \`help_sites\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(120) NOT NULL,
  \`product_line\` VARCHAR(80) NOT NULL,
  \`customer_name\` VARCHAR(120) NOT NULL,
  \`slug\` VARCHAR(120) NOT NULL,
  \`share_token\` VARCHAR(40) NOT NULL,
  \`description\` TEXT NOT NULL,
  \`is_general\` BOOLEAN NOT NULL DEFAULT false,
  \`status\` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
  \`linked_project_id\` INTEGER NULL,
  \`linked_feedback_board_id\` INTEGER NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`help_sites_slug_key\`(\`slug\`),
  UNIQUE INDEX \`help_sites_share_token_key\`(\`share_token\`),
  INDEX \`help_sites_product_line_idx\`(\`product_line\`),
  INDEX \`help_sites_status_idx\`(\`status\`),
  INDEX \`help_sites_linked_project_id_idx\`(\`linked_project_id\`),
  INDEX \`help_sites_linked_feedback_board_id_idx\`(\`linked_feedback_board_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'name', definitionSql: "VARCHAR(120) NOT NULL DEFAULT ''" },
          { name: 'product_line', definitionSql: "VARCHAR(80) NOT NULL DEFAULT ''" },
          { name: 'customer_name', definitionSql: "VARCHAR(120) NOT NULL DEFAULT ''" },
          { name: 'slug', definitionSql: "VARCHAR(120) NOT NULL DEFAULT ''" },
          { name: 'share_token', definitionSql: "VARCHAR(40) NOT NULL DEFAULT ''" },
          { name: 'description', definitionSql: 'TEXT NOT NULL' },
          { name: 'is_general', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'status', definitionSql: "ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE'" },
          { name: 'linked_project_id', definitionSql: 'INTEGER NULL' },
          { name: 'linked_feedback_board_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'help_releases',
        createSql: `
CREATE TABLE IF NOT EXISTS \`help_releases\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`site_id\` INTEGER NOT NULL,
  \`version\` VARCHAR(80) NOT NULL,
  \`title\` VARCHAR(200) NOT NULL,
  \`release_type\` ENUM('FEATURE', 'MAJOR', 'MINOR', 'PATCH') NOT NULL DEFAULT 'FEATURE',
  \`release_date\` DATE NOT NULL,
  \`status\` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
  \`summary\` TEXT NOT NULL,
  \`highlights_json\` TEXT NOT NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`help_releases_site_id_release_date_idx\`(\`site_id\`, \`release_date\`),
  INDEX \`help_releases_status_idx\`(\`status\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'site_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'version', definitionSql: "VARCHAR(80) NOT NULL DEFAULT ''" },
          { name: 'title', definitionSql: "VARCHAR(200) NOT NULL DEFAULT ''" },
          { name: 'release_type', definitionSql: "ENUM('FEATURE', 'MAJOR', 'MINOR', 'PATCH') NOT NULL DEFAULT 'FEATURE'" },
          { name: 'release_date', definitionSql: "DATE NOT NULL DEFAULT '2026-01-01'" },
          { name: 'status', definitionSql: "ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT'" },
          { name: 'summary', definitionSql: 'TEXT NOT NULL' },
          { name: 'highlights_json', definitionSql: 'TEXT NOT NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'help_doc_categories',
        createSql: `
CREATE TABLE IF NOT EXISTS \`help_doc_categories\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`site_id\` INTEGER NULL,
  \`parent_id\` INTEGER NULL,
  \`name\` VARCHAR(120) NOT NULL,
  \`slug\` VARCHAR(120) NOT NULL,
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`status\` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
  \`is_default_open\` BOOLEAN NOT NULL DEFAULT true,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`help_doc_categories_site_id_idx\`(\`site_id\`),
  INDEX \`help_doc_categories_parent_id_idx\`(\`parent_id\`),
  INDEX \`help_doc_categories_sort_order_idx\`(\`sort_order\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'site_id', definitionSql: 'INTEGER NULL' },
          { name: 'parent_id', definitionSql: 'INTEGER NULL' },
          { name: 'name', definitionSql: "VARCHAR(120) NOT NULL DEFAULT ''" },
          { name: 'slug', definitionSql: "VARCHAR(120) NOT NULL DEFAULT ''" },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'status', definitionSql: "ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE'" },
          { name: 'is_default_open', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'help_docs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`help_docs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`site_id\` INTEGER NULL,
  \`category_id\` INTEGER NOT NULL,
  \`title\` VARCHAR(200) NOT NULL,
  \`slug\` VARCHAR(160) NOT NULL,
  \`summary\` TEXT NOT NULL,
  \`content\` MEDIUMTEXT NOT NULL,
  \`status\` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`is_pinned\` BOOLEAN NOT NULL DEFAULT false,
  \`internal_note\` VARCHAR(500) NOT NULL DEFAULT '',
  \`created_by_id\` INTEGER NULL,
  \`updated_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`help_docs_site_id_slug_idx\`(\`site_id\`, \`slug\`),
  INDEX \`help_docs_category_id_idx\`(\`category_id\`),
  INDEX \`help_docs_status_idx\`(\`status\`),
  INDEX \`help_docs_is_pinned_sort_order_idx\`(\`is_pinned\`, \`sort_order\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'site_id', definitionSql: 'INTEGER NULL' },
          { name: 'category_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'title', definitionSql: "VARCHAR(200) NOT NULL DEFAULT ''" },
          { name: 'slug', definitionSql: "VARCHAR(160) NOT NULL DEFAULT ''" },
          { name: 'summary', definitionSql: 'TEXT NOT NULL' },
          { name: 'content', definitionSql: 'MEDIUMTEXT NOT NULL' },
          { name: 'status', definitionSql: "ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT'" },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'is_pinned', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'internal_note', definitionSql: "VARCHAR(500) NOT NULL DEFAULT ''" },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'updated_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'help_export_jobs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`help_export_jobs\` (
  \`id\` VARCHAR(32) NOT NULL,
  \`site_id\` INTEGER NOT NULL,
  \`access_token\` VARCHAR(40) NOT NULL,
  \`owner\` VARCHAR(32) NOT NULL,
  \`format\` VARCHAR(8) NOT NULL,
  \`status\` VARCHAR(12) NOT NULL DEFAULT 'queued',
  \`progress\` INTEGER NOT NULL DEFAULT 0,
  \`attempts\` INTEGER NOT NULL DEFAULT 0,
  \`filename\` VARCHAR(255) NULL,
  \`error_message\` TEXT NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`finished_at\` DATETIME(3) NULL,

  INDEX \`help_export_jobs_status_created_at_idx\`(\`status\`, \`created_at\`),
  INDEX \`help_export_jobs_site_id_access_token_owner_created_at_idx\`(\`site_id\`, \`access_token\`, \`owner\`, \`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'site_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'access_token', definitionSql: "VARCHAR(40) NOT NULL DEFAULT ''" },
          { name: 'owner', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'format', definitionSql: "VARCHAR(8) NOT NULL DEFAULT 'pdf'" },
          { name: 'status', definitionSql: "VARCHAR(12) NOT NULL DEFAULT 'queued'" },
          { name: 'progress', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'attempts', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'filename', definitionSql: 'VARCHAR(255) NULL' },
          { name: 'error_message', definitionSql: 'TEXT NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'finished_at', definitionSql: 'DATETIME(3) NULL' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'help_sites',
        referencedTable: 'projects',
        constraintName: 'help_sites_linked_project_id_fkey',
        addSql:
          'ALTER TABLE `help_sites` ADD CONSTRAINT `help_sites_linked_project_id_fkey` FOREIGN KEY (`linked_project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'help_sites',
        referencedTable: 'customer_feedback_boards',
        constraintName: 'help_sites_linked_feedback_board_id_fkey',
        addSql:
          'ALTER TABLE `help_sites` ADD CONSTRAINT `help_sites_linked_feedback_board_id_fkey` FOREIGN KEY (`linked_feedback_board_id`) REFERENCES `customer_feedback_boards`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'help_sites',
        referencedTable: 'users',
        constraintName: 'help_sites_created_by_id_fkey',
        addSql:
          'ALTER TABLE `help_sites` ADD CONSTRAINT `help_sites_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'help_releases',
        referencedTable: 'help_sites',
        constraintName: 'help_releases_site_id_fkey',
        addSql:
          'ALTER TABLE `help_releases` ADD CONSTRAINT `help_releases_site_id_fkey` FOREIGN KEY (`site_id`) REFERENCES `help_sites`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'help_releases',
        referencedTable: 'users',
        constraintName: 'help_releases_created_by_id_fkey',
        addSql:
          'ALTER TABLE `help_releases` ADD CONSTRAINT `help_releases_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'help_doc_categories',
        referencedTable: 'help_sites',
        constraintName: 'help_doc_categories_site_id_fkey',
        addSql:
          'ALTER TABLE `help_doc_categories` ADD CONSTRAINT `help_doc_categories_site_id_fkey` FOREIGN KEY (`site_id`) REFERENCES `help_sites`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'help_doc_categories',
        referencedTable: 'help_doc_categories',
        constraintName: 'help_doc_categories_parent_id_fkey',
        addSql:
          'ALTER TABLE `help_doc_categories` ADD CONSTRAINT `help_doc_categories_parent_id_fkey` FOREIGN KEY (`parent_id`) REFERENCES `help_doc_categories`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'help_docs',
        referencedTable: 'help_sites',
        constraintName: 'help_docs_site_id_fkey',
        addSql:
          'ALTER TABLE `help_docs` ADD CONSTRAINT `help_docs_site_id_fkey` FOREIGN KEY (`site_id`) REFERENCES `help_sites`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'help_docs',
        referencedTable: 'help_doc_categories',
        constraintName: 'help_docs_category_id_fkey',
        addSql:
          'ALTER TABLE `help_docs` ADD CONSTRAINT `help_docs_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `help_doc_categories`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'help_docs',
        referencedTable: 'users',
        constraintName: 'help_docs_created_by_id_fkey',
        addSql:
          'ALTER TABLE `help_docs` ADD CONSTRAINT `help_docs_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'help_docs',
        referencedTable: 'users',
        constraintName: 'help_docs_updated_by_id_fkey',
        addSql:
          'ALTER TABLE `help_docs` ADD CONSTRAINT `help_docs_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'help_export_jobs',
        referencedTable: 'help_sites',
        constraintName: 'help_export_jobs_site_id_fkey',
        addSql:
          'ALTER TABLE `help_export_jobs` ADD CONSTRAINT `help_export_jobs_site_id_fkey` FOREIGN KEY (`site_id`) REFERENCES `help_sites`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261216_015_demo_portal_tables',
    description: '新增产品演示门户三张业务表（demo_portal_products / demo_portal_health_logs / demo_portal_audit_logs）',
    tables: [
      {
        name: 'demo_portal_products',
        createSql: `
CREATE TABLE IF NOT EXISTS \`demo_portal_products\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`code\` VARCHAR(32) NOT NULL,
  \`theme\` VARCHAR(16) NOT NULL DEFAULT 'light',
  \`index_label\` VARCHAR(64) NOT NULL DEFAULT '',
  \`audience\` VARCHAR(128) NOT NULL DEFAULT '',
  \`product_name\` VARCHAR(100) NOT NULL,
  \`thesis\` VARCHAR(255) NOT NULL DEFAULT '',
  \`value_points_json\` TEXT NOT NULL,
  \`pc_url\` VARCHAR(512) NOT NULL,
  \`pc_entry_url\` VARCHAR(512) NOT NULL,
  \`sub_links_json\` TEXT NOT NULL,
  \`tenant_name\` VARCHAR(64) NOT NULL DEFAULT '',
  \`demo_username\` VARCHAR(64) NOT NULL DEFAULT '',
  \`demo_password_enc\` VARCHAR(512) NOT NULL DEFAULT '',
  \`miniapp_name\` VARCHAR(100) NOT NULL DEFAULT '',
  \`miniapp_desc\` VARCHAR(255) NOT NULL DEFAULT '',
  \`miniapp_qr_url\` VARCHAR(512) NOT NULL DEFAULT '',
  \`sort_order\` INTEGER NOT NULL DEFAULT 0,
  \`is_enabled\` BOOLEAN NOT NULL DEFAULT true,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`demo_portal_products_code_key\`(\`code\`),
  INDEX \`demo_portal_products_is_enabled_sort_order_idx\`(\`is_enabled\`, \`sort_order\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'code', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'theme', definitionSql: "VARCHAR(16) NOT NULL DEFAULT 'light'" },
          { name: 'index_label', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'audience', definitionSql: "VARCHAR(128) NOT NULL DEFAULT ''" },
          { name: 'product_name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'thesis', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'value_points_json', definitionSql: 'TEXT NOT NULL' },
          { name: 'pc_url', definitionSql: "VARCHAR(512) NOT NULL DEFAULT ''" },
          { name: 'pc_entry_url', definitionSql: "VARCHAR(512) NOT NULL DEFAULT ''" },
          { name: 'sub_links_json', definitionSql: 'TEXT NOT NULL' },
          { name: 'tenant_name', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'demo_username', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'demo_password_enc', definitionSql: "VARCHAR(512) NOT NULL DEFAULT ''" },
          { name: 'miniapp_name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'miniapp_desc', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'miniapp_qr_url', definitionSql: "VARCHAR(512) NOT NULL DEFAULT ''" },
          { name: 'sort_order', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'is_enabled', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'demo_portal_health_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`demo_portal_health_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`product_code\` VARCHAR(32) NOT NULL,
  \`target_url\` VARCHAR(512) NOT NULL,
  \`http_status\` INTEGER NOT NULL DEFAULT 0,
  \`latency_ms\` INTEGER NOT NULL DEFAULT 0,
  \`is_healthy\` BOOLEAN NOT NULL DEFAULT true,
  \`error_msg\` VARCHAR(255) NOT NULL DEFAULT '',
  \`checked_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`demo_portal_health_logs_product_code_checked_at_idx\`(\`product_code\`, \`checked_at\`),
  INDEX \`demo_portal_health_logs_checked_at_idx\`(\`checked_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'product_code', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'target_url', definitionSql: "VARCHAR(512) NOT NULL DEFAULT ''" },
          { name: 'http_status', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'latency_ms', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'is_healthy', definitionSql: 'BOOLEAN NOT NULL DEFAULT true' },
          { name: 'error_msg', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'checked_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'demo_portal_audit_logs',
        createSql: `
CREATE TABLE IF NOT EXISTS \`demo_portal_audit_logs\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`action\` VARCHAR(32) NOT NULL,
  \`client_ip\` VARCHAR(64) NOT NULL DEFAULT '',
  \`user_agent\` VARCHAR(255) NOT NULL DEFAULT '',
  \`detail\` VARCHAR(255) NOT NULL DEFAULT '',
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX \`demo_portal_audit_logs_action_created_at_idx\`(\`action\`, \`created_at\`),
  INDEX \`demo_portal_audit_logs_created_at_idx\`(\`created_at\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'action', definitionSql: "VARCHAR(32) NOT NULL DEFAULT ''" },
          { name: 'client_ip', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'user_agent', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'detail', definitionSql: "VARCHAR(255) NOT NULL DEFAULT ''" },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ]
  },
  {
    id: '20261216_016_app_release_tables',
    description: '新增应用版本热更新两张业务表（app_release_applications / app_release_packages）',
    tables: [
      {
        name: 'app_release_applications',
        createSql: `
CREATE TABLE IF NOT EXISTS \`app_release_applications\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`app_key\` VARCHAR(64) NOT NULL,
  \`name\` VARCHAR(100) NOT NULL,
  \`description\` VARCHAR(500) NOT NULL DEFAULT '',
  \`project_id\` INTEGER NULL,
  \`status\` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
  \`remark\` TEXT NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`app_release_applications_app_key_key\`(\`app_key\`),
  INDEX \`app_release_applications_status_idx\`(\`status\`),
  INDEX \`app_release_applications_project_id_idx\`(\`project_id\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'app_key', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'name', definitionSql: "VARCHAR(100) NOT NULL DEFAULT ''" },
          { name: 'description', definitionSql: "VARCHAR(500) NOT NULL DEFAULT ''" },
          { name: 'project_id', definitionSql: 'INTEGER NULL' },
          { name: 'status', definitionSql: "ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE'" },
          { name: 'remark', definitionSql: 'TEXT NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      },
      {
        name: 'app_release_packages',
        createSql: `
CREATE TABLE IF NOT EXISTS \`app_release_packages\` (
  \`id\` INTEGER NOT NULL AUTO_INCREMENT,
  \`app_id\` INTEGER NOT NULL,
  \`platform\` ENUM('ALL', 'ANDROID', 'IOS', 'HARMONY') NOT NULL DEFAULT 'ALL',
  \`package_type\` ENUM('WGT', 'APK', 'IPA', 'HAP') NOT NULL DEFAULT 'WGT',
  \`channel\` VARCHAR(32) NOT NULL DEFAULT 'prod',
  \`version_name\` VARCHAR(64) NOT NULL,
  \`version_code\` INTEGER NOT NULL,
  \`min_native_version_code\` INTEGER NULL,
  \`download_url\` VARCHAR(1024) NOT NULL,
  \`file_key\` VARCHAR(512) NULL,
  \`file_name\` VARCHAR(255) NULL,
  \`file_size\` INTEGER NOT NULL DEFAULT 0,
  \`checksum_sha256\` VARCHAR(64) NULL,
  \`checksum_md5\` VARCHAR(32) NULL,
  \`force_update\` BOOLEAN NOT NULL DEFAULT false,
  \`silent_update\` BOOLEAN NOT NULL DEFAULT false,
  \`rollout_percent\` INTEGER NOT NULL DEFAULT 100,
  \`whitelist_devices_json\` TEXT NOT NULL,
  \`release_notes\` TEXT NOT NULL,
  \`status\` ENUM('DRAFT', 'PUBLISHED', 'ROLLED_BACK', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
  \`download_count\` INTEGER NOT NULL DEFAULT 0,
  \`published_at\` DATETIME(3) NULL,
  \`published_by_id\` INTEGER NULL,
  \`created_by_id\` INTEGER NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX \`app_release_packages_app_id_platform_package_type_channel_ve_key\`(\`app_id\`, \`platform\`, \`package_type\`, \`channel\`, \`version_code\`),
  INDEX \`app_release_packages_app_id_status_platform_channel_idx\`(\`app_id\`, \`status\`, \`platform\`, \`channel\`),
  INDEX \`app_release_packages_app_id_version_code_idx\`(\`app_id\`, \`version_code\`),
  PRIMARY KEY (\`id\`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
        `.trim(),
        columns: [
          { name: 'id', definitionSql: 'INTEGER NOT NULL AUTO_INCREMENT' },
          { name: 'app_id', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'platform', definitionSql: "ENUM('ALL', 'ANDROID', 'IOS', 'HARMONY') NOT NULL DEFAULT 'ALL'" },
          { name: 'package_type', definitionSql: "ENUM('WGT', 'APK', 'IPA', 'HAP') NOT NULL DEFAULT 'WGT'" },
          { name: 'channel', definitionSql: "VARCHAR(32) NOT NULL DEFAULT 'prod'" },
          { name: 'version_name', definitionSql: "VARCHAR(64) NOT NULL DEFAULT ''" },
          { name: 'version_code', definitionSql: 'INTEGER NOT NULL DEFAULT 1' },
          { name: 'min_native_version_code', definitionSql: 'INTEGER NULL' },
          { name: 'download_url', definitionSql: "VARCHAR(1024) NOT NULL DEFAULT ''" },
          { name: 'file_key', definitionSql: 'VARCHAR(512) NULL' },
          { name: 'file_name', definitionSql: 'VARCHAR(255) NULL' },
          { name: 'file_size', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'checksum_sha256', definitionSql: 'VARCHAR(64) NULL' },
          { name: 'checksum_md5', definitionSql: 'VARCHAR(32) NULL' },
          { name: 'force_update', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'silent_update', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
          { name: 'rollout_percent', definitionSql: 'INTEGER NOT NULL DEFAULT 100' },
          { name: 'whitelist_devices_json', definitionSql: 'TEXT NOT NULL' },
          { name: 'release_notes', definitionSql: 'TEXT NOT NULL' },
          { name: 'status', definitionSql: "ENUM('DRAFT', 'PUBLISHED', 'ROLLED_BACK', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT'" },
          { name: 'download_count', definitionSql: 'INTEGER NOT NULL DEFAULT 0' },
          { name: 'published_at', definitionSql: 'DATETIME(3) NULL' },
          { name: 'published_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_by_id', definitionSql: 'INTEGER NULL' },
          { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' },
          { name: 'updated_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
        ]
      }
    ],
    foreignKeys: [
      {
        table: 'app_release_applications',
        referencedTable: 'projects',
        constraintName: 'app_release_applications_project_id_fkey',
        addSql:
          'ALTER TABLE `app_release_applications` ADD CONSTRAINT `app_release_applications_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'app_release_applications',
        referencedTable: 'users',
        constraintName: 'app_release_applications_created_by_id_fkey',
        addSql:
          'ALTER TABLE `app_release_applications` ADD CONSTRAINT `app_release_applications_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'app_release_packages',
        referencedTable: 'app_release_applications',
        constraintName: 'app_release_packages_app_id_fkey',
        addSql:
          'ALTER TABLE `app_release_packages` ADD CONSTRAINT `app_release_packages_app_id_fkey` FOREIGN KEY (`app_id`) REFERENCES `app_release_applications`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
      },
      {
        table: 'app_release_packages',
        referencedTable: 'users',
        constraintName: 'app_release_packages_published_by_id_fkey',
        addSql:
          'ALTER TABLE `app_release_packages` ADD CONSTRAINT `app_release_packages_published_by_id_fkey` FOREIGN KEY (`published_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      },
      {
        table: 'app_release_packages',
        referencedTable: 'users',
        constraintName: 'app_release_packages_created_by_id_fkey',
        addSql:
          'ALTER TABLE `app_release_packages` ADD CONSTRAINT `app_release_packages_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE'
      }
    ]
  },
  {
    id: '20261216_017_app_release_legacy_compat',
    description: '扩展应用版本热更新表以兼容旧版 UniApp AppID、应用包名及应用市场（STORE）更新类型',
    columns: [
      {
        table: 'app_release_applications',
        column: 'uni_app_id',
        definitionSql: 'VARCHAR(64) NULL AFTER `app_key`'
      },
      {
        table: 'app_release_applications',
        column: 'package_name',
        definitionSql: 'VARCHAR(128) NULL AFTER `uni_app_id`'
      }
    ],
    columnModifications: [
      {
        table: 'app_release_packages',
        column: 'package_type',
        requiredTypeToken: "'STORE'",
        modifySql:
          "ALTER TABLE `app_release_packages` MODIFY COLUMN `package_type` ENUM('WGT', 'APK', 'IPA', 'HAP', 'STORE') NOT NULL DEFAULT 'WGT'"
      }
    ],
    indexes: [
      {
        table: 'app_release_applications',
        indexName: 'app_release_applications_uni_app_id_key',
        createSql:
          'CREATE UNIQUE INDEX `app_release_applications_uni_app_id_key` ON `app_release_applications`(`uni_app_id`)'
      }
    ]
  },
  {
    id: '20261217_018_app_release_package_disabled_status',
    description: '为应用版本包状态新增 DISABLED（已停用）枚举值',
    columnModifications: [
      {
        table: 'app_release_packages',
        column: 'status',
        requiredTypeToken: "'DISABLED'",
        modifySql:
          "ALTER TABLE `app_release_packages` MODIFY COLUMN `status` ENUM('DRAFT', 'PUBLISHED', 'DISABLED', 'ROLLED_BACK', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT'"
      }
    ]
  }
]
