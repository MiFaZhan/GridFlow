import crypto from 'node:crypto'

export const TEMP_DB_PREFIX = 'pm_tmp_race_'
export const GUARD_TABLE_NAME = '_test_isolation_guard'
export const FORBIDDEN_DB_NAMES = new Set([
  'mysql',
  'information_schema',
  'performance_schema',
  'sys',
  'proj_manager'
])

const SAFE_TEMP_DB_NAME_RE = /^pm_tmp_race_[0-9a-f]{12,32}$/

/**
 * 严格校验隔离临时库名：
 * - 拒绝所有系统库与业务库（mysql / information_schema / performance_schema / sys / proj_manager）；
 * - 仅允许 `pm_tmp_race_` 前缀 + 12~32 位小写十六进制高熵随机后缀。
 */
export function assertSafeTempDbName(dbName) {
  if (typeof dbName !== 'string' || !dbName) {
    throw new Error('拒绝操作空数据库名')
  }
  const lowered = dbName.toLowerCase()
  if (FORBIDDEN_DB_NAMES.has(lowered)) {
    throw new Error(`拒绝操作受保护数据库: ${dbName}`)
  }
  if (!SAFE_TEMP_DB_NAME_RE.test(dbName)) {
    throw new Error(`拒绝操作非 ${TEMP_DB_PREFIX} 规范的临时库名: ${dbName}`)
  }
  return dbName
}

export function generateTempDbName() {
  return `${TEMP_DB_PREFIX}${crypto.randomBytes(6).toString('hex')}`
}

/**
 * 安全创建带所有权校验令牌的隔离临时数据库：
 * 1. 使用 CREATE DATABASE（严禁 IF NOT EXISTS），同名库已存在直接报错；
 * 2. 仅在 CREATE DATABASE 成功后立即写入 `_test_isolation_guard(run_token)` 元数据表，随后标记 `createdByThisRun = true`；
 * 3. cleanup() 清理前必须同时满足：合法临时库名 + `createdByThisRun === true` + 回查 `_test_isolation_guard` 中 `run_token` 完全一致，
 *    否则严禁执行任何 DROP DATABASE。
 */
export async function createSafeTempDatabase(adminConn, options = {}) {
  const dbName = assertSafeTempDbName(options.dbName ?? generateTempDbName())
  const runToken =
    typeof options.runToken === 'string' && options.runToken.trim().length >= 8
      ? options.runToken.trim()
      : crypto.randomBytes(16).toString('hex')

  let createdByThisRun = false
  let cleanedUp = false

  // 严禁使用 IF NOT EXISTS：若同名库已存在必须立刻失败（ER_DB_CREATE_EXISTS），绝不接管或误删已有库
  await adminConn.query(
    `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  )

  await adminConn.query(
    `CREATE TABLE \`${dbName}\`.\`${GUARD_TABLE_NAME}\` (
      run_token VARCHAR(64) NOT NULL PRIMARY KEY,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  )
  await adminConn.query(
    `INSERT INTO \`${dbName}\`.\`${GUARD_TABLE_NAME}\` (run_token) VALUES (?)`,
    [runToken]
  )
  createdByThisRun = true

  async function cleanup() {
    if (cleanedUp) {
      return { dropped: false, reason: 'already_cleaned', dbName }
    }
    assertSafeTempDbName(dbName)
    if (!createdByThisRun) {
      return { dropped: false, reason: 'not_created_by_this_run', dbName }
    }

    let rows
    try {
      ;[rows] = await adminConn.query(
        `SELECT run_token AS runToken FROM \`${dbName}\`.\`${GUARD_TABLE_NAME}\` WHERE run_token = ? LIMIT 1`,
        [runToken]
      )
    } catch {
      return { dropped: false, reason: 'guard_query_failed', dbName }
    }

    const verified =
      Array.isArray(rows) &&
      rows.length === 1 &&
      String(rows[0]?.runToken ?? '') === runToken

    if (!verified) {
      return { dropped: false, reason: 'token_mismatch', dbName }
    }

    await adminConn.query(`DROP DATABASE \`${dbName}\``)
    cleanedUp = true
    return { dropped: true, reason: 'ok', dbName }
  }

  return {
    dbName,
    runToken,
    isCreatedByThisRun: () => createdByThisRun,
    cleanup
  }
}

/**
 * 隔离临时数据库生命周期包装器：
 * 仅当本轮明确完成创建且所有权令牌校验通过时，才在 finally 中精准清理临时库。
 */
export async function withIsolatedTempDatabase(adminConn, fn, options = {}) {
  const dbName = assertSafeTempDbName(options.dbName ?? generateTempDbName())
  let handle = null
  let cleanupResult = { dropped: false, reason: 'not_created_by_this_run', dbName }
  try {
    handle = await createSafeTempDatabase(adminConn, { ...options, dbName })
    const value = await fn(handle)
    return { value, dbName, runToken: handle.runToken, getCleanupResult: () => cleanupResult }
  } finally {
    if (handle && handle.isCreatedByThisRun()) {
      cleanupResult = await handle.cleanup()
    }
  }
}
