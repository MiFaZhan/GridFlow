import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertSafeTempDbName,
  createSafeTempDatabase,
  GUARD_TABLE_NAME,
  withIsolatedTempDatabase
} from './isolated-temp-db.mjs'

test('隔离临时库安全防护: 显式拒绝系统库、业务库与非 pm_tmp_race_ 命名', async () => {
  const executedSql = []
  const fakeConn = {
    query: async (sql) => {
      executedSql.push(sql)
      return [[]]
    }
  }

  const forbidden = [
    '',
    'proj_manager',
    'mysql',
    'information_schema',
    'performance_schema',
    'sys',
    'proj_manager_test_race_123456',
    'pm_tmp_race_short',
    'pm_tmp_race_0123456789ab; DROP DATABASE proj_manager'
  ]

  for (const name of forbidden) {
    assert.throws(() => assertSafeTempDbName(name), /拒绝操作/)
    await assert.rejects(
      () => withIsolatedTempDatabase(fakeConn, async () => {}, { dbName: name }),
      /拒绝操作/
    )
  }

  assert.equal(executedSql.length, 0, '非法库名在执行任何 SQL 之前就必须被拦截')
})

test('隔离临时库安全防护: 同名库已存在（ER_DB_CREATE_EXISTS）绝不调用 DROP DATABASE', async () => {
  const sqlLog = []
  const fakeConn = {
    query: async (sql) => {
      sqlLog.push(sql)
      if (/^CREATE DATABASE\b/i.test(sql)) {
        assert.equal(/IF NOT EXISTS/i.test(sql), false, 'CREATE DATABASE 严禁使用 IF NOT EXISTS')
        const err = new Error("Can't create database; database exists")
        err.code = 'ER_DB_CREATE_EXISTS'
        throw err
      }
      return [[]]
    }
  }

  await assert.rejects(
    () =>
      withIsolatedTempDatabase(
        fakeConn,
        async () => {
          assert.fail('CREATE DATABASE 失败时不得进入回调')
        },
        { dbName: 'pm_tmp_race_aabbccddeeff' }
      ),
    (err) => err?.code === 'ER_DB_CREATE_EXISTS'
  )

  assert.equal(sqlLog.length, 1)
  assert.equal(
    sqlLog.some((s) => /\bDROP\s+DATABASE\b/i.test(s)),
    false,
    '同名库已存在导致 CREATE DATABASE 失败时，绝不可调用 DROP DATABASE'
  )
})

test('隔离临时库安全防护: CREATE DATABASE 其他异常失败或 guard 写入失败绝不调用 DROP DATABASE', async () => {
  // 1) CREATE DATABASE 报权限/连接错误
  const sqlLog1 = []
  const connErr1 = {
    query: async (sql) => {
      sqlLog1.push(sql)
      throw new Error('ER_DBACCESS_DENIED_ERROR')
    }
  }
  await assert.rejects(
    () =>
      withIsolatedTempDatabase(connErr1, async () => {}, {
        dbName: 'pm_tmp_race_112233445566'
      }),
    /ER_DBACCESS_DENIED_ERROR/
  )
  assert.equal(
    sqlLog1.some((s) => /\bDROP\s+DATABASE\b/i.test(s)),
    false,
    'CREATE DATABASE 异常失败时绝不可调用 DROP DATABASE'
  )

  // 2) CREATE DATABASE 成功但写入 _test_isolation_guard 失败 -> createdByThisRun 仍为 false，绝不调用 DROP DATABASE
  const sqlLog2 = []
  const connErr2 = {
    query: async (sql) => {
      sqlLog2.push(sql)
      if (sql.includes(`INSERT INTO`) && sql.includes(GUARD_TABLE_NAME)) {
        throw new Error('guard insert failed')
      }
      return [[]]
    }
  }
  await assert.rejects(
    () =>
      withIsolatedTempDatabase(connErr2, async () => {}, {
        dbName: 'pm_tmp_race_223344556677'
      }),
    /guard insert failed/
  )
  assert.equal(
    sqlLog2.some((s) => /\bDROP\s+DATABASE\b/i.test(s)),
    false,
    '所有权标识未写入完成时绝不可调用 DROP DATABASE'
  )
})

test('隔离临时库安全防护: runToken 不匹配或 guard 缺失时绝不调用 DROP DATABASE', async () => {
  const sqlLog = []
  let guardRows = [{ runToken: 'other-run-token-9999' }]
  const fakeConn = {
    query: async (sql) => {
      sqlLog.push(sql)
      if (/^SELECT\s+run_token/i.test(sql)) {
        return [guardRows]
      }
      return [[]]
    }
  }

  const handle = await createSafeTempDatabase(fakeConn, {
    dbName: 'pm_tmp_race_334455667788',
    runToken: 'expected-token-1234'
  })
  assert.equal(handle.isCreatedByThisRun(), true)

  // 1) 回查返回其他 runToken -> 拒绝 DROP
  const mismatchRes = await handle.cleanup()
  assert.equal(mismatchRes.dropped, false)
  assert.equal(mismatchRes.reason, 'token_mismatch')

  // 2) 回查为空 -> 拒绝 DROP
  guardRows = []
  const emptyRes = await handle.cleanup()
  assert.equal(emptyRes.dropped, false)
  assert.equal(emptyRes.reason, 'token_mismatch')

  assert.equal(
    sqlLog.some((s) => /\bDROP\s+DATABASE\b/i.test(s)),
    false,
    'runToken 不匹配时绝不可调用 DROP DATABASE'
  )
})

test('隔离临时库安全防护: 本轮创建且 runToken 校验通过时精准清理（含回调异常场景）', async () => {
  const sqlLog = []
  let storedToken = null
  const fakeConn = {
    query: async (sql, params) => {
      sqlLog.push({ sql, params })
      if (/^INSERT INTO\b/i.test(sql) && sql.includes(GUARD_TABLE_NAME)) {
        storedToken = params[0]
      }
      if (/^SELECT\s+run_token/i.test(sql)) {
        return [[storedToken === params[0] ? { runToken: storedToken } : null].filter(Boolean)]
      }
      return [[]]
    }
  }

  let capturedDbName = ''
  await assert.rejects(
    () =>
      withIsolatedTempDatabase(fakeConn, async (handle) => {
        capturedDbName = handle.dbName
        assert.match(handle.dbName, /^pm_tmp_race_[0-9a-f]{12}$/)
        assert.equal(handle.isCreatedByThisRun(), true)
        throw new Error('simulated test failure')
      }),
    /simulated test failure/
  )

  assert.equal(
    sqlLog.some((e) => e.sql.startsWith(`CREATE DATABASE \`${capturedDbName}\``) && !e.sql.includes('IF NOT EXISTS')),
    true
  )
  assert.equal(
    sqlLog.some((e) => e.sql.includes(`SELECT run_token AS runToken FROM \`${capturedDbName}\`.\`${GUARD_TABLE_NAME}\``)),
    true
  )
  const dropCalls = sqlLog.filter((e) => /\bDROP\s+DATABASE\b/i.test(e.sql))
  assert.equal(dropCalls.length, 1, '仅允许在所有权校验通过后执行一次精确 DROP DATABASE')
  assert.equal(dropCalls[0].sql, `DROP DATABASE \`${capturedDbName}\``)
})
