import crypto from 'node:crypto'
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise'
import { env } from '../config/env.js'
import {
  CREATE_MIGRATION_TABLE_SQL,
  DDL_MIGRATIONS,
  MIGRATION_TABLE_NAME,
  type DdlMigration
} from './db-migrations.js'
import {
  SCHEMA_COMMENTS_MIGRATION_DESCRIPTION,
  SCHEMA_COMMENTS_MIGRATION_ID,
  syncDatabaseComments,
  type CommentSyncSummary
} from './db-comments.js'

export interface DbBootstrapSummary {
  skipped: boolean
  database: string
  totalTables: number
  createdTables: string[]
  addedColumns: string[]
  addedIndexes: string[]
  addedForeignKeys: string[]
  updatedTableComments: string[]
  updatedColumnComments: string[]
  executedMigrations: string[]
  baselinedMigrations: string[]
  elapsedMs: number
}

const ADVISORY_LOCK_NAME = 'proj_manager_ddl_bootstrap'
const MAX_CONNECT_ATTEMPTS = 5
const CONNECT_RETRY_DELAY_MS = 2000

let lastBootstrapSummary: DbBootstrapSummary | null = null

export function getLastBootstrapSummary(): DbBootstrapSummary | null {
  return lastBootstrapSummary
}

function parseMysqlUrl(databaseUrl: string): {
  host: string
  port: number
  user: string
  password: string
  database: string
} {
  let parsed: URL
  try {
    parsed = new URL(databaseUrl)
  } catch {
    throw new Error('DATABASE_URL 格式无效，无法解析 MySQL 连接参数')
  }
  if (!parsed.protocol.startsWith('mysql')) {
    throw new Error(`不支持的数据库协议：${parsed.protocol}，当前仅支持 MySQL`)
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
  if (!database) {
    throw new Error('DATABASE_URL 缺少目标数据库名称')
  }
  return {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database
  }
}

function migrationChecksum(m: DdlMigration): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(m), 'utf8')
    .digest('hex')
    .slice(0, 16)
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function connectWithRetry(databaseUrl: string): Promise<{ conn: Connection; database: string }> {
  const cfg = parseMysqlUrl(databaseUrl)
  let lastError: unknown

  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt++) {
    try {
      const conn = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: cfg.database,
        charset: 'utf8mb4',
        connectTimeout: 10000,
        multipleStatements: false
      })
      return { conn, database: cfg.database }
    } catch (err) {
      lastError = err
      const msg = err instanceof Error ? err.message : String(err)
      if (attempt < MAX_CONNECT_ATTEMPTS) {
        console.warn(
          `[DB Bootstrap] MySQL 连接尝试 ${attempt}/${MAX_CONNECT_ATTEMPTS} 失败（${msg}），${CONNECT_RETRY_DELAY_MS / 1000}s 后重试...`
        )
        await sleep(CONNECT_RETRY_DELAY_MS)
      }
    }
  }

  throw new Error(
    `[DB Bootstrap] 无法连接 MySQL 数据库（重试 ${MAX_CONNECT_ATTEMPTS} 次均失败）：${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  )
}

async function inspectSchema(conn: Connection, database: string) {
  const [tableRows] = await conn.query<RowDataPacket[]>(
    'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
    [database]
  )
  const existingTables = new Set(tableRows.map((r) => String(r.name).toLowerCase()))

  const [colRows] = await conn.query<RowDataPacket[]>(
    'SELECT TABLE_NAME AS tableName, COLUMN_NAME AS colName, COLUMN_TYPE AS colType FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?',
    [database]
  )
  const existingColumns = new Set(
    colRows.map((r) => `${String(r.tableName).toLowerCase()}.${String(r.colName).toLowerCase()}`)
  )
  const existingColumnTypes = new Map(
    colRows.map((r) => [
      `${String(r.tableName).toLowerCase()}.${String(r.colName).toLowerCase()}`,
      String(r.colType ?? '')
    ])
  )

  const [idxRows] = await conn.query<RowDataPacket[]>(
    'SELECT TABLE_NAME AS tableName, INDEX_NAME AS idxName FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?',
    [database]
  )
  const existingIndexes = new Set(
    idxRows.map((r) => `${String(r.tableName).toLowerCase()}.${String(r.idxName).toLowerCase()}`)
  )

  const [fkRows] = await conn.query<RowDataPacket[]>(
    "SELECT TABLE_NAME AS tableName, CONSTRAINT_NAME AS fkName FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'",
    [database]
  )
  const existingForeignKeys = new Set(
    fkRows.map((r) => `${String(r.tableName).toLowerCase()}.${String(r.fkName).toLowerCase()}`)
  )

  return { existingTables, existingColumns, existingColumnTypes, existingIndexes, existingForeignKeys }
}

function escapeId(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``
}

/**
 * 服务端启动前自动检测数据库表结构完整性，并在缺失表/列/索引/外键时幂等执行对应 DDL。
 */
export async function ensureDatabaseSchema(options?: {
  databaseUrl?: string
  autoMigrate?: boolean
}): Promise<DbBootstrapSummary> {
  const startedAt = Date.now()
  const databaseUrl = options?.databaseUrl ?? env.DATABASE_URL
  const autoMigrate = options?.autoMigrate ?? env.AUTO_MIGRATE_DDL

  if (!databaseUrl) {
    throw new Error('[DB Bootstrap] 未配置 DATABASE_URL，无法检测或初始化数据库表结构')
  }

  const allManagedTables = DDL_MIGRATIONS.flatMap((m) => m.tables ?? [])

  if (!autoMigrate) {
    const summary: DbBootstrapSummary = {
      skipped: true,
      database: parseMysqlUrl(databaseUrl).database,
      totalTables: allManagedTables.length,
      createdTables: [],
      addedColumns: [],
      addedIndexes: [],
      addedForeignKeys: [],
      updatedTableComments: [],
      updatedColumnComments: [],
      executedMigrations: [],
      baselinedMigrations: [],
      elapsedMs: Date.now() - startedAt
    }
    lastBootstrapSummary = summary
    console.log('[DB Bootstrap] 已通过 AUTO_MIGRATE_DDL=false 跳过启动自动 DDL 检测')
    return summary
  }

  const { conn, database } = await connectWithRetry(databaseUrl)
  let lockAcquired = false

  try {
    // 1. 获取 MySQL 会话级分布锁，避免多实例/重启并发执行 DDL
    const [lockRows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, 30) AS acquired', [
      ADVISORY_LOCK_NAME
    ])
    lockAcquired = Number(lockRows[0]?.acquired) === 1
    if (!lockAcquired) {
      throw new Error('[DB Bootstrap] 获取数据库迁移锁超时（30s），请检查是否有其他实例正在执行 DDL')
    }

    // 2. 确保迁移版本记录表存在
    await conn.query(CREATE_MIGRATION_TABLE_SQL)

    const [recordedRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, checksum FROM ${escapeId(MIGRATION_TABLE_NAME)}`
    )
    const recordedMigrations = new Map(
      recordedRows.map((r) => [String(r.id), String(r.checksum ?? '')])
    )

    // 3. 扫描当前库中已存在的表、字段、索引与外键
    const { existingTables, existingColumns, existingColumnTypes, existingIndexes, existingForeignKeys } =
      await inspectSchema(conn, database)

    const createdTables: string[] = []
    const addedColumns: string[] = []
    const addedIndexes: string[] = []
    const addedForeignKeys: string[] = []
    const executedMigrations: string[] = []
    const baselinedMigrations: string[] = []

    // 4. 逐个版本检测：若缺失表/字段/索引/外键则补齐执行 DDL；若结构已完整但无记录则自动补录基线
    for (const migration of DDL_MIGRATIONS) {
      let migrationAppliedChanges = false

      // 4.1 缺失表 & 既有表缺失列
      for (const table of migration.tables ?? []) {
        const tableKey = table.name.toLowerCase()
        if (!existingTables.has(tableKey)) {
          console.log(`[DB Bootstrap] 检测到缺失表 \`${table.name}\`（${migration.id}），正在创建...`)
          await conn.query(table.createSql)
          existingTables.add(tableKey)
          for (const col of table.columns) {
            existingColumns.add(`${tableKey}.${col.name.toLowerCase()}`)
          }
          createdTables.push(table.name)
          migrationAppliedChanges = true
        } else {
          for (const col of table.columns) {
            const colKey = `${tableKey}.${col.name.toLowerCase()}`
            if (!existingColumns.has(colKey)) {
              console.log(
                `[DB Bootstrap] 检测到表 \`${table.name}\` 缺失字段 \`${col.name}\`（${migration.id}），正在补齐...`
              )
              await conn.query(
                `ALTER TABLE ${escapeId(table.name)} ADD COLUMN ${escapeId(col.name)} ${col.definitionSql}`
              )
              existingColumns.add(colKey)
              addedColumns.push(`${table.name}.${col.name}`)
              migrationAppliedChanges = true
            }
          }
        }
      }

      // 4.2 独立增量列迁移（预留后续版本扩展）
      for (const colSpec of migration.columns ?? []) {
        const tableKey = colSpec.table.toLowerCase()
        const colKey = `${tableKey}.${colSpec.column.toLowerCase()}`
        if (existingTables.has(tableKey) && !existingColumns.has(colKey)) {
          console.log(
            `[DB Bootstrap] 检测到表 \`${colSpec.table}\` 缺失增量字段 \`${colSpec.column}\`（${migration.id}），正在补齐...`
          )
          await conn.query(
            `ALTER TABLE ${escapeId(colSpec.table)} ADD COLUMN ${escapeId(colSpec.column)} ${colSpec.definitionSql}`
          )
          existingColumns.add(colKey)
          addedColumns.push(`${colSpec.table}.${colSpec.column}`)
          migrationAppliedChanges = true
        }
      }

      // 4.2.5 列定义升级（例如 ENUM 新增成员）
      for (const modSpec of migration.columnModifications ?? []) {
        const tableKey = modSpec.table.toLowerCase()
        const colKey = `${tableKey}.${modSpec.column.toLowerCase()}`
        const currentType = existingColumnTypes.get(colKey) ?? ''
        if (existingColumns.has(colKey) && !currentType.includes(modSpec.requiredTypeToken)) {
          console.log(
            `[DB Bootstrap] 检测到表 \`${modSpec.table}\` 字段 \`${modSpec.column}\` 需要升级定义（${migration.id}），正在执行...`
          )
          await conn.query(modSpec.modifySql)
          existingColumnTypes.set(colKey, `${currentType} ${modSpec.requiredTypeToken}`)
          migrationAppliedChanges = true
        }
      }

      // 4.3 独立增量索引迁移
      for (const idxSpec of migration.indexes ?? []) {
        const tableKey = idxSpec.table.toLowerCase()
        const idxKey = `${tableKey}.${idxSpec.indexName.toLowerCase()}`
        if (existingTables.has(tableKey) && !existingIndexes.has(idxKey)) {
          console.log(
            `[DB Bootstrap] 检测到表 \`${idxSpec.table}\` 缺失索引 \`${idxSpec.indexName}\`（${migration.id}），正在创建...`
          )
          await conn.query(idxSpec.createSql)
          existingIndexes.add(idxKey)
          addedIndexes.push(`${idxSpec.table}.${idxSpec.indexName}`)
          migrationAppliedChanges = true
        }
      }

      // 4.4 外键约束补齐
      for (const fk of migration.foreignKeys ?? []) {
        const tableKey = fk.table.toLowerCase()
        const refKey = fk.referencedTable.toLowerCase()
        const fkKey = `${tableKey}.${fk.constraintName.toLowerCase()}`
        if (existingTables.has(tableKey) && existingTables.has(refKey) && !existingForeignKeys.has(fkKey)) {
          await conn.query(fk.addSql)
          existingForeignKeys.add(fkKey)
          addedForeignKeys.push(`${fk.table}.${fk.constraintName}`)
          migrationAppliedChanges = true
        }
      }

      // 4.4.5 一次性幂等数据回填 SQL（仅在当前迁移尚未记录时执行）
      if (migration.postMigrateSql?.length && !recordedMigrations.has(migration.id)) {
        for (const sql of migration.postMigrateSql) {
          await conn.query(sql)
        }
        migrationAppliedChanges = true
      }

      // 4.5 更新迁移记录表
      const checksum = migrationChecksum(migration)
      if (migrationAppliedChanges) {
        await conn.query(
          `INSERT INTO ${escapeId(MIGRATION_TABLE_NAME)} (\`id\`, \`description\`, \`checksum\`, \`executed_at\`)
           VALUES (?, ?, ?, NOW(3))
           ON DUPLICATE KEY UPDATE \`description\` = VALUES(\`description\`), \`checksum\` = VALUES(\`checksum\`), \`executed_at\` = NOW(3)`,
          [migration.id, migration.description, checksum]
        )
        recordedMigrations.set(migration.id, checksum)
        executedMigrations.push(migration.id)
      } else if (!recordedMigrations.has(migration.id)) {
        await conn.query(
          `INSERT IGNORE INTO ${escapeId(MIGRATION_TABLE_NAME)} (\`id\`, \`description\`, \`checksum\`, \`executed_at\`)
           VALUES (?, ?, ?, NOW(3))`,
          [migration.id, `${migration.description}（基线确认）`, checksum]
        )
        recordedMigrations.set(migration.id, checksum)
        baselinedMigrations.push(migration.id)
      }
    }

    // 5. 最终完整性复核
    const finalState = await inspectSchema(conn, database)
    const missingTables = allManagedTables
      .map((t) => t.name)
      .filter((name) => !finalState.existingTables.has(name.toLowerCase()))
    const missingColumns = allManagedTables.flatMap((t) =>
      t.columns
        .map((c) => `${t.name}.${c.name}`)
        .filter((full) => !finalState.existingColumns.has(full.toLowerCase()))
    )

    if (missingTables.length > 0 || missingColumns.length > 0) {
      throw new Error(
        `[DB Bootstrap] 自动执行 DDL 后表结构仍不完整，请检查 MySQL 账号 DDL 权限。缺失表：${
          missingTables.join(', ') || '无'
        }；缺失字段：${missingColumns.join(', ') || '无'}`
      )
    }

    // 6. 自动检查并幂等补齐数据表与字段中文注释（基于 information_schema 无损同步）
    const commentSync = await syncDatabaseComments(conn, database)
    const prevCommentChecksum = recordedMigrations.get(SCHEMA_COMMENTS_MIGRATION_ID)
    if (commentSync.executedStatements > 0) {
      await conn.query(
        `INSERT INTO ${escapeId(MIGRATION_TABLE_NAME)} (\`id\`, \`description\`, \`checksum\`, \`executed_at\`)
         VALUES (?, ?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE \`description\` = VALUES(\`description\`), \`checksum\` = VALUES(\`checksum\`), \`executed_at\` = NOW(3)`,
        [SCHEMA_COMMENTS_MIGRATION_ID, SCHEMA_COMMENTS_MIGRATION_DESCRIPTION, commentSync.checksum]
      )
      recordedMigrations.set(SCHEMA_COMMENTS_MIGRATION_ID, commentSync.checksum)
      executedMigrations.push(SCHEMA_COMMENTS_MIGRATION_ID)
    } else if (prevCommentChecksum !== commentSync.checksum) {
      await conn.query(
        `INSERT INTO ${escapeId(MIGRATION_TABLE_NAME)} (\`id\`, \`description\`, \`checksum\`, \`executed_at\`)
         VALUES (?, ?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE \`description\` = VALUES(\`description\`), \`checksum\` = VALUES(\`checksum\`), \`executed_at\` = NOW(3)`,
        [
          SCHEMA_COMMENTS_MIGRATION_ID,
          `${SCHEMA_COMMENTS_MIGRATION_DESCRIPTION}（基线确认）`,
          commentSync.checksum
        ]
      )
      recordedMigrations.set(SCHEMA_COMMENTS_MIGRATION_ID, commentSync.checksum)
      baselinedMigrations.push(SCHEMA_COMMENTS_MIGRATION_ID)
    }

    const summary: DbBootstrapSummary = {
      skipped: false,
      database,
      totalTables: allManagedTables.length,
      createdTables,
      addedColumns,
      addedIndexes,
      addedForeignKeys,
      updatedTableComments: commentSync.updatedTables,
      updatedColumnComments: commentSync.updatedColumns,
      executedMigrations,
      baselinedMigrations,
      elapsedMs: Date.now() - startedAt
    }
    lastBootstrapSummary = summary

    const hasStructureChanges =
      createdTables.length > 0 ||
      addedColumns.length > 0 ||
      addedIndexes.length > 0 ||
      addedForeignKeys.length > 0
    const hasCommentChanges =
      commentSync.updatedTables.length > 0 || commentSync.updatedColumns.length > 0

    if (hasStructureChanges || hasCommentChanges) {
      const parts: string[] = []
      if (createdTables.length > 0) {
        parts.push(`新建表 ${createdTables.length} 张 [${createdTables.join(', ')}]`)
      }
      if (addedColumns.length > 0) parts.push(`补齐字段 ${addedColumns.length} 个`)
      if (addedIndexes.length > 0) parts.push(`补齐索引 ${addedIndexes.length} 个`)
      if (addedForeignKeys.length > 0) parts.push(`补齐外键 ${addedForeignKeys.length} 个`)
      if (commentSync.updatedTables.length > 0) {
        parts.push(`补齐表注释 ${commentSync.updatedTables.length} 张`)
      }
      if (commentSync.updatedColumns.length > 0) {
        parts.push(`补齐字段注释 ${commentSync.updatedColumns.length} 个`)
      }
      console.log(`[DB Bootstrap] 数据库结构与注释自动补齐完成（${summary.elapsedMs}ms）：${parts.join('，')}`)
    } else if (baselinedMigrations.length > 0) {
      console.log(
        `[DB Bootstrap] 数据库表结构与注释校验通过（${allManagedTables.length}/${allManagedTables.length} 张表完整，已自动补录 ${baselinedMigrations.length} 条迁移基线，耗时 ${summary.elapsedMs}ms）`
      )
    } else {
      console.log(
        `[DB Bootstrap] 数据库表结构与注释校验通过（${allManagedTables.length}/${allManagedTables.length} 张表完整，耗时 ${summary.elapsedMs}ms）`
      )
    }

    return summary
  } finally {
    if (lockAcquired) {
      try {
        await conn.query('SELECT RELEASE_LOCK(?)', [ADVISORY_LOCK_NAME])
      } catch {
        // ignore release error before disconnect
      }
    }
    await conn.end()
  }
}

/**
 * 独立执行一次全库表/字段注释幂等同步（供 `pnpm db:comments` CLI 脚本调用）。
 * 与服务端启动共用同一把 MySQL 分布式锁，并同步刷新 `_app_schema_migrations` 记录。
 */
export async function applyDatabaseComments(options?: {
  databaseUrl?: string
  dryRun?: boolean
}): Promise<CommentSyncSummary & { database: string; elapsedMs: number }> {
  const startedAt = Date.now()
  const databaseUrl = options?.databaseUrl ?? env.DATABASE_URL
  const dryRun = options?.dryRun ?? false

  if (!databaseUrl) {
    throw new Error('[DB Comments] 未配置 DATABASE_URL，无法同步数据库注释')
  }

  const { conn, database } = await connectWithRetry(databaseUrl)
  let lockAcquired = false

  try {
    const [lockRows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, 30) AS acquired', [
      ADVISORY_LOCK_NAME
    ])
    lockAcquired = Number(lockRows[0]?.acquired) === 1
    if (!lockAcquired) {
      throw new Error('[DB Comments] 获取数据库迁移锁超时（30s），请检查是否有其他实例正在执行 DDL')
    }

    const result = await syncDatabaseComments(conn, database, { dryRun })

    if (!dryRun && result.executedStatements > 0) {
      await conn.query(CREATE_MIGRATION_TABLE_SQL)
      await conn.query(
        `INSERT INTO ${escapeId(MIGRATION_TABLE_NAME)} (\`id\`, \`description\`, \`checksum\`, \`executed_at\`)
         VALUES (?, ?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE \`description\` = VALUES(\`description\`), \`checksum\` = VALUES(\`checksum\`), \`executed_at\` = NOW(3)`,
        [SCHEMA_COMMENTS_MIGRATION_ID, SCHEMA_COMMENTS_MIGRATION_DESCRIPTION, result.checksum]
      )
    }

    return {
      ...result,
      database,
      elapsedMs: Date.now() - startedAt
    }
  } finally {
    if (lockAcquired) {
      try {
        await conn.query('SELECT RELEASE_LOCK(?)', [ADVISORY_LOCK_NAME])
      } catch {
        // ignore release error before disconnect
      }
    }
    await conn.end()
  }
}
