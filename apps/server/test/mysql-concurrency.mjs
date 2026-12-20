/**
 * 隔离临时库真实多连接并发与锁等待集成测试（仅显式运行，绝不触碰或修改 proj_manager 业务库）：
 *   node --import tsx --test test/mysql-concurrency.mjs
 *
 * 安全防护：
 *   - 通过 withIsolatedTempDatabase 创建高熵随机后缀临时库 `pm_tmp_race_<hex>`（不使用 IF NOT EXISTS）
 *   - 写入 `_test_isolation_guard(run_token)` 所有权标识；仅在本轮明确创建且回查 run_token 一致后清理
 *
 * 覆盖（含确定性多连接身份 + 同步屏障 + 独立观察连接锁等待证据）：
 *   ⑤ 帮助中心：DELETE /api/help/sites/:id 与并发 POST /api/help/docs（双向锁等待）
 *   ⑥ 应用发布：DELETE /api/app-release/apps/:id 与并发 POST /api/app-release/packages（双向锁等待）
 *   ⑦ 应用发布：空表/非空表并发跨字段 POST /apps、并发跨字段 PATCH /apps/:id、空表 GET 默认初始化 vs 并发 POST
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import mysql from 'mysql2/promise'
import { PrismaClient } from '@prisma/client'
import Fastify from 'fastify'
import { ensureDatabaseSchema } from '../src/lib/db-bootstrap.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { helpRoutes } from '../src/modules/help/routes.ts'
import { appReleaseRoutes } from '../src/modules/app-release/routes.ts'
import { withIsolatedTempDatabase } from './isolated-temp-db.mjs'

const APP_IDENTIFIER_LOCK_NAME = 'proj_manager:app_release:app_identifier'

function resolveLocalMysqlConfig() {
  const raw = process.env.DATABASE_URL || 'mysql://root:root@127.0.0.1:3306/proj_manager'
  const u = new URL(raw)
  assert.ok(
    ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname),
    `拒绝连接非本机数据库: ${u.hostname}`
  )
  assert.notEqual(process.env.NODE_ENV, 'production')
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username || 'root'),
    password: decodeURIComponent(u.password || ''),
    baseUrl: u
  }
}

async function getConnectionId(conn) {
  const [rows] = await conn.query('SELECT CONNECTION_ID() AS id')
  return Number(rows[0].id)
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms))
}

/**
 * 通过独立观察连接 connC 查询真实 InnoDB 锁等待：
 * - 优先查询 information_schema.INNODB_LOCK_WAITS (MySQL 5.7) / performance_schema.data_lock_waits (MySQL 8.0)
 * - 兼容 MySQL 5.7 单行主键 const 查询 `SELECT ... FOR UPDATE` 在 statistics 阶段等锁未入 INNODB_LOCK_WAITS 的特性：
 *   校验 blockerConnId 在 INNODB_TRX 中持有活跃事务 + SHOW FULL PROCESSLIST 中独立连接 connBId 持续阻塞于 `FOR UPDATE`
 *   且并发 Promise 在持锁窗口内始终未完成。
 */
async function waitForInnoDbLockWait({
  observerConn,
  blockerConnId,
  observerConnId,
  dbName,
  isWaiterSettled,
  timeoutMs = 5000
}) {
  const deadline = Date.now() + timeoutMs
  let processlistBlockedSince = 0
  let trackedWaiterConnId = 0

  while (Date.now() < deadline) {
    assert.equal(isWaiterSettled(), false, '并发参与方 B 在参与方 A 持锁期间提前返回，未发生真实锁阻塞')

    let lockWaitRows = []
    let source = ''
    try {
      const [rows57] = await observerConn.query(
        `SELECT
           req.trx_mysql_thread_id AS waiterConnId,
           blk.trx_mysql_thread_id AS blockerConnId,
           req.trx_query AS waiterQuery,
           req.trx_state AS waiterState
         FROM information_schema.INNODB_LOCK_WAITS w
         JOIN information_schema.INNODB_TRX req ON req.trx_id = w.requesting_trx_id
         JOIN information_schema.INNODB_TRX blk ON blk.trx_id = w.blocking_trx_id
         WHERE blk.trx_mysql_thread_id = ?`,
        [blockerConnId]
      )
      lockWaitRows = rows57
      source = 'information_schema.INNODB_LOCK_WAITS'
    } catch {
      const [rows80] = await observerConn.query(
        `SELECT
           req_t.PROCESSLIST_ID AS waiterConnId,
           blk_t.PROCESSLIST_ID AS blockerConnId,
           req_t.PROCESSLIST_INFO AS waiterQuery,
           req_t.PROCESSLIST_STATE AS waiterState
         FROM performance_schema.data_lock_waits w
         JOIN performance_schema.threads req_t ON req_t.THREAD_ID = w.REQUESTING_THREAD_ID
         JOIN performance_schema.threads blk_t ON blk_t.THREAD_ID = w.BLOCKING_THREAD_ID
         WHERE blk_t.PROCESSLIST_ID = ?`,
        [blockerConnId]
      )
      lockWaitRows = rows80
      source = 'performance_schema.data_lock_waits'
    }

    if (lockWaitRows.length > 0) {
      const hit = lockWaitRows[0]
      const waiterConnId = Number(hit.waiterConnId)
      assert.notEqual(waiterConnId, blockerConnId, '等待连接 ID 必须不同于持锁连接 ID')
      assert.notEqual(waiterConnId, observerConnId, '等待连接 ID 必须不同于观察连接 ID')

      const [procs] = await observerConn.query('SHOW FULL PROCESSLIST')
      const proc = procs.find((p) => Number(p.Id) === waiterConnId)
      return {
        source,
        blockerConnId,
        waiterConnId,
        observerConnId,
        waiterState: hit.waiterState || proc?.State || 'LOCK WAIT',
        waiterQuery: String(hit.waiterQuery || proc?.Info || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        db: proc?.db || dbName
      }
    }

    // 兼容 MySQL 5.7 const-table FOR UPDATE 在 statistics 阶段阻塞的观测路径
    const [procs] = await observerConn.query('SHOW FULL PROCESSLIST')
    const blockedProc = procs.find(
      (p) =>
        Number(p.Id) !== blockerConnId &&
        Number(p.Id) !== observerConnId &&
        p.db === dbName &&
        (p.Command === 'Query' || p.Command === 'Execute') &&
        String(p.Info || '').toUpperCase().includes('FOR UPDATE')
    )
    if (blockedProc) {
      const candidateId = Number(blockedProc.Id)
      if (trackedWaiterConnId !== candidateId) {
        trackedWaiterConnId = candidateId
        processlistBlockedSince = Date.now()
      } else if (Date.now() - processlistBlockedSince >= 150) {
        const [blkTrx] = await observerConn.query(
          'SELECT trx_id, trx_state FROM information_schema.INNODB_TRX WHERE trx_mysql_thread_id = ?',
          [blockerConnId]
        )
        assert.ok(blkTrx.length > 0, `持锁连接 connAId=${blockerConnId} 必须存在活跃 InnoDB 事务`)
        return {
          source: 'INNODB_TRX + SHOW FULL PROCESSLIST (FOR UPDATE 阻塞)',
          blockerConnId,
          waiterConnId: candidateId,
          observerConnId,
          waiterState: String(blockedProc.State || 'LOCK WAIT'),
          waiterQuery: String(blockedProc.Info || '').replace(/\s+/g, ' ').trim().slice(0, 140),
          db: blockedProc.db || dbName
        }
      }
    } else {
      trackedWaiterConnId = 0
      processlistBlockedSince = 0
    }

    await sleep(20)
  }
  const [trxDiag] = await observerConn.query('SELECT trx_id, trx_state, trx_mysql_thread_id, trx_query FROM information_schema.INNODB_TRX').catch(() => [[]])
  const [waitsDiag] = await observerConn.query('SELECT * FROM information_schema.INNODB_LOCK_WAITS').catch(() => [[]])
  const [procDiag] = await observerConn.query('SHOW FULL PROCESSLIST').catch(() => [[]])
  throw new Error(
    `在 ${timeoutMs}ms 内未在观察连接上观测到阻塞于 connAId=${blockerConnId} 的 InnoDB 锁等待\n` +
      `INNODB_TRX=${JSON.stringify(trxDiag)}\n` +
      `INNODB_LOCK_WAITS=${JSON.stringify(waitsDiag)}\n` +
      `PROCESSLIST=${JSON.stringify(procDiag.map((p) => ({ Id: p.Id, db: p.db, Command: p.Command, State: p.State, Info: p.Info })))}`
  )
}

/**
 * 通过独立观察连接 connC 观测 MySQL 咨询锁（GET_LOCK）真实持有者与等待者：
 * - IS_USED_LOCK(lockName) 精确等于 blockerConnId
 * - SHOW FULL PROCESSLIST 观测到另一条连接 connBId 处于 User lock 等待态
 */
async function waitForAdvisoryLockWait({
  observerConn,
  lockName,
  blockerConnId,
  observerConnId,
  isWaiterSettled,
  timeoutMs = 5000
}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    assert.equal(isWaiterSettled(), false, '并发参与方 B 在咨询锁持有期间提前返回，未发生真实锁等待')

    const [usedRows] = await observerConn.query('SELECT IS_USED_LOCK(?) AS holderId', [lockName])
    const holderId = Number(usedRows[0]?.holderId || 0)
    assert.equal(holderId, blockerConnId, `咨询锁 ${lockName} 持有者应为 connAId=${blockerConnId}`)

    const [procs] = await observerConn.query('SHOW FULL PROCESSLIST')
    const waitingProc = procs.find(
      (p) =>
        Number(p.Id) !== blockerConnId &&
        Number(p.Id) !== observerConnId &&
        (String(p.State || '').toLowerCase().includes('user lock') ||
          (String(p.Info || '').includes('GET_LOCK') && String(p.Info || '').includes(lockName)))
    )
    if (waitingProc) {
      const waiterConnId = Number(waitingProc.Id)
      return {
        source: 'IS_USED_LOCK + SHOW FULL PROCESSLIST',
        lockName,
        holderConnId: holderId,
        blockerConnId,
        waiterConnId,
        observerConnId,
        waiterState: String(waitingProc.State || 'User lock'),
        waiterQuery: String(waitingProc.Info || '').slice(0, 140)
      }
    }
    await sleep(20)
  }
  throw new Error(`在 ${timeoutMs}ms 内未观测到等待咨询锁 ${lockName} 的连接（holder=${blockerConnId}）`)
}

function buildAuthedFastify(authUser) {
  const app = Fastify()
  registerErrorHandler(app)
  app.decorate('authenticate', async (req) => {
    req.user = authUser
  })
  app.decorate('requirePermission', () => async (req) => {
    req.user = authUser
  })
  app.decorate('requireAnyPermission', () => async (req) => {
    req.user = authUser
  })
  return app
}

test('隔离临时 MySQL 真实多连接并发与锁等待证据：覆盖 ⑤删站级联、⑥删应用级联、⑦跨字段重名与默认初始化', async () => {
  const cfg = resolveLocalMysqlConfig()

  const adminConn = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    connectTimeout: 3000
  })

  let createdTempDbName = ''
  let cleanupResult = null

  try {
    const runResult = await withIsolatedTempDatabase(adminConn, async (handle) => {
      createdTempDbName = handle.dbName
      console.log(`[isolation] 已安全创建隔离临时库: ${handle.dbName} (runToken=${handle.runToken.slice(0, 8)}...)`)

      const tempUrl = new URL(cfg.baseUrl.href)
      tempUrl.pathname = `/${handle.dbName}`

      // 仅在独立临时库用生产同源 MySQL 5.7/8.0 兼容引导器初始化表结构（含全部外键与 ON DELETE CASCADE）
      await ensureDatabaseSchema({ databaseUrl: tempUrl.href, autoMigrate: true })

      const connA = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: handle.dbName,
        connectTimeout: 3000
      })
      const connC = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: handle.dbName,
        connectTimeout: 3000
      })

      const prisma = new PrismaClient({ datasourceUrl: tempUrl.href })
      let app = null

      try {
        await prisma.$connect()
        const connAId = await getConnectionId(connA)
        const connCId = await getConnectionId(connC)
        assert.notEqual(connAId, connCId, '参与方 A 与观察连接 C 必须是不同的 MySQL 连接')
        console.log(`[connections] 显式参与者 connAId=${connAId}, 独立观察者 connCId=${connCId}`)

        const operator = await prisma.user.create({
          data: {
            username: 'admin',
            realName: '管理员',
            passwordHash: 'test-only',
            role: 'ADMIN',
            isActive: true
          }
        })

        const authUser = {
          id: operator.id,
          username: operator.username,
          realName: operator.realName,
          role: 'ADMIN',
          isSuperAdmin: true
        }
        app = buildAuthedFastify(authUser)
        await helpRoutes(app, prisma, { skipBackgroundWorkers: true })
        await appReleaseRoutes(app, prisma)

        // ==================== ⑤ 帮助中心：删通用站点 vs 并发挂载外部客户文档（双向锁等待证据） ====================
        {
          // 5A: 参与方 A 按线上锁序持锁（help_sites -> help_doc_categories FOR UPDATE），
          // 参与方 B（真实 DELETE /api/help/sites/:id）进入真实 InnoDB 锁等待 -> A 写入外部文档提交 -> B 解阻返回 409 且文档完好
          const genSiteA = await prisma.helpSite.create({
            data: {
              name: '屏障通用站-A',
              productLine: 'PL-A',
              customerName: '通用版',
              slug: 'barrier-gen-a',
              shareToken: 'tokbgA123456',
              description: '',
              isGeneral: true,
              status: 'ACTIVE'
            }
          })
          const custSiteA = await prisma.helpSite.create({
            data: {
              name: '屏障客户站-A',
              productLine: 'PL-A',
              customerName: '客户A',
              slug: 'barrier-cust-a',
              shareToken: 'tokbcA123456',
              description: '',
              isGeneral: false,
              status: 'ACTIVE'
            }
          })
          const genCatA = await prisma.helpDocCategory.create({
            data: {
              siteId: genSiteA.id,
              parentId: null,
              name: '通用栏目-A',
              slug: 'barrier-cat-a',
              status: 'ACTIVE'
            }
          })

          await connA.beginTransaction()
          const sortedSites = [genSiteA.id, custSiteA.id].sort((a, b) => a - b)
          await connA.query('SELECT id FROM help_sites WHERE id IN (?, ?) ORDER BY id FOR UPDATE', sortedSites)
          await connA.query('SELECT id FROM help_doc_categories ORDER BY id FOR UPDATE')

          let delSettled = false
          const delPromise = app
            .inject({ method: 'DELETE', url: `/api/help/sites/${genSiteA.id}` })
            .finally(() => {
              delSettled = true
            })

          const ev5A = await waitForInnoDbLockWait({
            observerConn: connC,
            blockerConnId: connAId,
            observerConnId: connCId,
            dbName: handle.dbName,
            isWaiterSettled: () => delSettled
          })
          await sleep(120)
          assert.equal(delSettled, false, '5A: connA 持锁提交前 DELETE /api/help/sites/:id 必须保持阻塞')

          await connA.query(
            `INSERT INTO help_docs (site_id, category_id, title, slug, summary, content, status, sort_order, is_pinned, internal_note, created_at, updated_at)
             VALUES (?, ?, ?, ?, '', '屏障写入外部客户文档', 'DRAFT', 0, 0, '', NOW(3), NOW(3))`,
            [custSiteA.id, genCatA.id, '外部客户屏障文档', 'barrier-ext-doc']
          )
          await connA.commit()

          const delRes = await delPromise
          assert.equal(delRes.statusCode, 409, '5A: 外部文档提交后，解阻的删站请求必须返回 409 拒删')
          assert.equal(
            await prisma.helpDoc.count({ where: { siteId: custSiteA.id } }),
            1,
            '5A: 外部客户文档必须完好无损'
          )
          console.log(
            `[⑤-5A 锁等待证据] ${ev5A.source}: connAId=${ev5A.blockerConnId} 阻塞 connBId=${ev5A.waiterConnId} (observer=${ev5A.observerConnId}, state=${ev5A.waiterState}) -> 释放后 DELETE=409, docs=1`
          )

          // 5B: 参与方 A（删站方）持锁 -> 参与方 B（真实 POST /api/help/docs）进入 InnoDB 锁等待 -> A 删站提交 -> B 解阻返回 404/400 且 0 残留
          const genSiteB = await prisma.helpSite.create({
            data: {
              name: '屏障通用站-B',
              productLine: 'PL-B',
              customerName: '通用版',
              slug: 'barrier-gen-b',
              shareToken: 'tokbgB123456',
              description: '',
              isGeneral: true,
              status: 'ACTIVE'
            }
          })
          const custSiteB = await prisma.helpSite.create({
            data: {
              name: '屏障客户站-B',
              productLine: 'PL-B',
              customerName: '客户B',
              slug: 'barrier-cust-b',
              shareToken: 'tokbcB123456',
              description: '',
              isGeneral: false,
              status: 'ACTIVE'
            }
          })
          const genCatB = await prisma.helpDocCategory.create({
            data: {
              siteId: genSiteB.id,
              parentId: null,
              name: '通用栏目-B',
              slug: 'barrier-cat-b',
              status: 'ACTIVE'
            }
          })

          await connA.beginTransaction()
          await connA.query('SELECT id FROM help_sites WHERE id = ? FOR UPDATE', [genSiteB.id])
          await connA.query('SELECT id FROM help_doc_categories ORDER BY id FOR UPDATE')

          let postDocSettled = false
          const postDocPromise = app
            .inject({
              method: 'POST',
              url: '/api/help/docs',
              payload: {
                siteId: custSiteB.id,
                categoryId: genCatB.id,
                title: '删站后写入文档',
                slug: 'after-del-doc',
                content: '删站后不应落库'
              }
            })
            .finally(() => {
              postDocSettled = true
            })

          const ev5B = await waitForInnoDbLockWait({
            observerConn: connC,
            blockerConnId: connAId,
            observerConnId: connCId,
            dbName: handle.dbName,
            isWaiterSettled: () => postDocSettled
          })
          await sleep(120)
          assert.equal(postDocSettled, false, '5B: connA 持锁提交前 POST /api/help/docs 必须保持阻塞')

          await connA.query('DELETE FROM help_sites WHERE id = ?', [genSiteB.id])
          await connA.commit()

          const postDocRes = await postDocPromise
          assert.ok(
            [400, 404, 409].includes(postDocRes.statusCode),
            `5B: 删站提交后 POST /api/help/docs 必须拒绝（实得 ${postDocRes.statusCode}）`
          )
          assert.equal(await prisma.helpDoc.count({ where: { siteId: custSiteB.id } }), 0)
          console.log(
            `[⑤-5B 锁等待证据] ${ev5B.source}: connAId=${ev5B.blockerConnId} 阻塞 connBId=${ev5B.waiterConnId} (observer=${ev5B.observerConnId}, state=${ev5B.waiterState}) -> 释放后 POST=${postDocRes.statusCode}, docs=0`
          )
        }

        // ==================== ⑥ 应用发布：删应用 vs 并发建包（双向锁等待证据） ====================
        {
          // 6A: 建包方 connA 对应用行 FOR UPDATE -> 真实 DELETE /apps/:id 阻塞 -> A 建包提交 -> DELETE 返回 409 且包完好
          const appA = await prisma.appReleaseApplication.create({
            data: { appKey: 'barrier-app-a', name: '屏障应用A', status: 'ACTIVE' }
          })

          await connA.beginTransaction()
          await connA.query('SELECT id, name FROM app_release_applications WHERE id = ? FOR UPDATE', [appA.id])

          let delAppSettled = false
          const delAppPromise = app
            .inject({ method: 'DELETE', url: `/api/app-release/apps/${appA.id}` })
            .finally(() => {
              delAppSettled = true
            })

          const ev6A = await waitForInnoDbLockWait({
            observerConn: connC,
            blockerConnId: connAId,
            observerConnId: connCId,
            dbName: handle.dbName,
            isWaiterSettled: () => delAppSettled
          })
          await sleep(120)
          assert.equal(delAppSettled, false, '6A: connA 持锁期间 DELETE /apps/:id 必须阻塞')

          await connA.query(
            `INSERT INTO app_release_packages
             (app_id, platform, package_type, channel, version_name, version_code, download_url, file_size, force_update, silent_update, rollout_percent, whitelist_devices_json, release_notes, status, download_count, created_at, updated_at)
             VALUES (?, 'ANDROID', 'WGT', 'prod', '1.0.0', 100, 'https://obs.example.com/100.wgt', 0, 0, 0, 100, '[]', '', 'DRAFT', 0, NOW(3), NOW(3))`,
            [appA.id]
          )
          await connA.commit()

          const delAppRes = await delAppPromise
          assert.equal(delAppRes.statusCode, 409, '6A: 新包提交后删应用必须返回 409')
          assert.equal(await prisma.appReleasePackage.count({ where: { appId: appA.id } }), 1)
          console.log(
            `[⑥-6A 锁等待证据] ${ev6A.source}: connAId=${ev6A.blockerConnId} 阻塞 connBId=${ev6A.waiterConnId} (observer=${ev6A.observerConnId}, state=${ev6A.waiterState}) -> 释放后 DELETE=409, pkgs=1`
          )

          // 6B: 删应用方 connA 对应用行 FOR UPDATE -> 真实 POST /packages 阻塞 -> A 删应用提交 -> POST 返回 404 且 0 残留
          const appB = await prisma.appReleaseApplication.create({
            data: { appKey: 'barrier-app-b', name: '屏障应用B', status: 'ACTIVE' }
          })

          await connA.beginTransaction()
          await connA.query('SELECT id, name FROM app_release_applications WHERE id = ? FOR UPDATE', [appB.id])

          let postPkgSettled = false
          const postPkgPromise = app
            .inject({
              method: 'POST',
              url: '/api/app-release/packages',
              payload: {
                appId: appB.id,
                platform: 'ANDROID',
                packageType: 'WGT',
                versionName: '1.0.0',
                versionCode: 100,
                downloadUrl: 'https://obs.example.com/100.wgt'
              }
            })
            .finally(() => {
              postPkgSettled = true
            })

          const ev6B = await waitForInnoDbLockWait({
            observerConn: connC,
            blockerConnId: connAId,
            observerConnId: connCId,
            dbName: handle.dbName,
            isWaiterSettled: () => postPkgSettled
          })
          await sleep(120)
          assert.equal(postPkgSettled, false, '6B: connA 持锁期间 POST /packages 必须阻塞')

          await connA.query('DELETE FROM app_release_applications WHERE id = ?', [appB.id])
          await connA.commit()

          const postPkgRes = await postPkgPromise
          assert.equal(postPkgRes.statusCode, 404, '6B: 应用删除提交后建包必须返回 404')
          assert.equal(await prisma.appReleasePackage.count({ where: { appId: appB.id } }), 0)
          console.log(
            `[⑥-6B 锁等待证据] ${ev6B.source}: connAId=${ev6B.blockerConnId} 阻塞 connBId=${ev6B.waiterConnId} (observer=${ev6B.observerConnId}, state=${ev6B.waiterState}) -> 释放后 POST=404, pkgs=0`
          )
        }

        // ==================== ⑦ 应用发布：跨字段重名（空表/非空表/PATCH）与空表 GET 默认初始化并发（咨询锁等待证据） ====================
        await prisma.appReleasePackage.deleteMany()
        await prisma.appReleaseApplication.deleteMany()

        // 7a) 空表并发交叉创建：connA 持有 GET_LOCK -> 真实 POST /apps 阻塞于 User lock -> A 插入 cross-empty 释放锁 -> B 返回 409
        {
          const [lockRows] = await connA.query('SELECT GET_LOCK(?, 10) AS acquired', [APP_IDENTIFIER_LOCK_NAME])
          assert.equal(Number(lockRows[0].acquired), 1)
          try {
            let postSettled = false
            const postPromise = app
              .inject({
                method: 'POST',
                url: '/api/app-release/apps',
                payload: { appKey: 'other-empty-b', uniAppId: 'CROSS-EMPTY', name: '空表并发B' }
              })
              .finally(() => {
                postSettled = true
              })

            const ev7a = await waitForAdvisoryLockWait({
              observerConn: connC,
              lockName: APP_IDENTIFIER_LOCK_NAME,
              blockerConnId: connAId,
              observerConnId: connCId,
              isWaiterSettled: () => postSettled
            })
            await sleep(120)
            assert.equal(postSettled, false, '7a: connA 持咨询锁期间 POST /apps 必须阻塞')

            await connA.query(
              `INSERT INTO app_release_applications (app_key, uni_app_id, name, description, status, created_at, updated_at)
               VALUES ('cross-empty', 'UNI-EMPTY-A', '空表并发A', '', 'ACTIVE', NOW(3), NOW(3))`
            )
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME])

            const resB = await postPromise
            assert.equal(resB.statusCode, 409, '7a: 空表并发跨字段重名等待方解阻后必须返回 409')
            assert.equal(await prisma.appReleaseApplication.count(), 1)
            console.log(
              `[⑦-7a 咨询锁证据] ${ev7a.source}: holder=connAId(${ev7a.holderConnId}) 阻塞 connBId=${ev7a.waiterConnId} (observer=${ev7a.observerConnId}, state=${ev7a.waiterState}) -> 释放后 POST=409`
            )
          } finally {
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME]).catch(() => {})
          }
        }

        // 7b) 非空表并发交叉创建：同样观测咨询锁阻塞与 409 拒绝
        {
          const [lockRows] = await connA.query('SELECT GET_LOCK(?, 10) AS acquired', [APP_IDENTIFIER_LOCK_NAME])
          assert.equal(Number(lockRows[0].acquired), 1)
          try {
            let postSettled = false
            const postPromise = app
              .inject({
                method: 'POST',
                url: '/api/app-release/apps',
                payload: { appKey: 'other-ne-b', uniAppId: 'CROSS-NONEMPTY', name: '非空并发B' }
              })
              .finally(() => {
                postSettled = true
              })

            const ev7b = await waitForAdvisoryLockWait({
              observerConn: connC,
              lockName: APP_IDENTIFIER_LOCK_NAME,
              blockerConnId: connAId,
              observerConnId: connCId,
              isWaiterSettled: () => postSettled
            })
            await sleep(120)
            assert.equal(postSettled, false, '7b: connA 持咨询锁期间非空表 POST /apps 必须阻塞')

            await connA.query(
              `INSERT INTO app_release_applications (app_key, uni_app_id, name, description, status, created_at, updated_at)
               VALUES ('cross-nonempty', 'UNI-NE-A', '非空并发A', '', 'ACTIVE', NOW(3), NOW(3))`
            )
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME])

            const resB = await postPromise
            assert.equal(resB.statusCode, 409, '7b: 非空表并发跨字段重名必须返回 409')
            console.log(
              `[⑦-7b 咨询锁证据] ${ev7b.source}: holder=connAId(${ev7b.holderConnId}) 阻塞 connBId=${ev7b.waiterConnId} (observer=${ev7b.observerConnId}, state=${ev7b.waiterState}) -> 释放后 POST=409`
            )
          } finally {
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME]).catch(() => {})
          }
        }

        // 7c) 并发交叉 PATCH：connA 持锁将 pApp1.appKey 改为 cross-patch，真实 PATCH pApp2.uniAppId='CROSS-PATCH' 阻塞后 409
        {
          const pApp1 = await prisma.appReleaseApplication.create({
            data: { appKey: 'patch-init-1', uniAppId: 'PATCH-UNI-1', name: 'PatchApp1' }
          })
          const pApp2 = await prisma.appReleaseApplication.create({
            data: { appKey: 'patch-init-2', uniAppId: 'PATCH-UNI-2', name: 'PatchApp2' }
          })

          const [lockRows] = await connA.query('SELECT GET_LOCK(?, 10) AS acquired', [APP_IDENTIFIER_LOCK_NAME])
          assert.equal(Number(lockRows[0].acquired), 1)
          try {
            let patchSettled = false
            const patchPromise = app
              .inject({
                method: 'PATCH',
                url: `/api/app-release/apps/${pApp2.id}`,
                payload: { uniAppId: 'CROSS-PATCH' }
              })
              .finally(() => {
                patchSettled = true
              })

            const ev7c = await waitForAdvisoryLockWait({
              observerConn: connC,
              lockName: APP_IDENTIFIER_LOCK_NAME,
              blockerConnId: connAId,
              observerConnId: connCId,
              isWaiterSettled: () => patchSettled
            })
            await sleep(120)
            assert.equal(patchSettled, false, '7c: connA 持咨询锁期间 PATCH /apps/:id 必须阻塞')

            await connA.query('UPDATE app_release_applications SET app_key = ? WHERE id = ?', [
              'cross-patch',
              pApp1.id
            ])
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME])

            const patchRes = await patchPromise
            assert.equal(patchRes.statusCode, 409, '7c: 并发交叉 PATCH 解阻后必须返回 409')
            console.log(
              `[⑦-7c 咨询锁证据] ${ev7c.source}: holder=connAId(${ev7c.holderConnId}) 阻塞 connBId=${ev7c.waiterConnId} (observer=${ev7c.observerConnId}, state=${ev7c.waiterState}) -> 释放后 PATCH=409`
            )
          } finally {
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME]).catch(() => {})
          }
        }

        // 7d) 空表 GET /api/app-release/apps 默认应用初始化 vs 并发创建 other-app(uniAppId='gridflow-app')
        {
          await prisma.appReleasePackage.deleteMany()
          await prisma.appReleaseApplication.deleteMany()

          // 使用全新 Fastify 实例确保 defaultAppBootstrapped 初始为 false
          const freshApp = buildAuthedFastify(authUser)
          await appReleaseRoutes(freshApp, prisma)

          const [lockRows] = await connA.query('SELECT GET_LOCK(?, 10) AS acquired', [APP_IDENTIFIER_LOCK_NAME])
          assert.equal(Number(lockRows[0].acquired), 1)
          try {
            let getSettled = false
            const getPromise = freshApp
              .inject({ method: 'GET', url: '/api/app-release/apps' })
              .finally(() => {
                getSettled = true
              })

            const ev7d = await waitForAdvisoryLockWait({
              observerConn: connC,
              lockName: APP_IDENTIFIER_LOCK_NAME,
              blockerConnId: connAId,
              observerConnId: connCId,
              isWaiterSettled: () => getSettled
            })
            await sleep(120)
            assert.equal(getSettled, false, '7d: connA 持咨询锁期间空表 GET 默认初始化必须阻塞')

            // 模拟并发 POST 创建 other-app（uniAppId='gridflow-app'）并提交
            await connA.query(
              `INSERT INTO app_release_applications (app_key, uni_app_id, name, description, status, created_at, updated_at)
               VALUES ('other-app', 'gridflow-app', '其他业务应用', '', 'ACTIVE', NOW(3), NOW(3))`
            )
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME])

            const getRes = await getPromise
            assert.equal(getRes.statusCode, 200)
            const listItems = getRes.json().items
            assert.equal(listItems.length, 1, '7d: 空表 GET 解阻复查后发现非空必须跳过默认建应用，仅保留 other-app')
            assert.equal(listItems[0].appKey, 'other-app')
            assert.equal(listItems[0].uniAppId, 'gridflow-app')

            // 验证公开检查更新双入口均 200 正常命中，绝不因跨字段重名 409 拒发
            const checkRes = await freshApp.inject({
              method: 'GET',
              url: '/api/public/app-release/check?appKey=gridflow-app&platform=ANDROID&versionCode=1'
            })
            assert.equal(checkRes.statusCode, 200, '7d: /check 必须返回 200（无跨字段冲突）')

            const hospitalRes = await freshApp.inject({
              method: 'GET',
              url: '/api/public/app-release/hospital/latest?appId=gridflow-app&platform=android&nativeVersionCode=1&resourceVersionCode=1'
            })
            assert.equal(hospitalRes.statusCode, 200, '7d: /hospital/latest 必须返回 200（无跨字段冲突）')

            console.log(
              `[⑦-7d 默认初始化咨询锁证据] ${ev7d.source}: holder=connAId(${ev7d.holderConnId}) 阻塞 connBId=${ev7d.waiterConnId} (observer=${ev7d.observerConnId}, state=${ev7d.waiterState}) -> 释放后 GET=200(仅other-app), /check=200, /hospital/latest=200`
            )
          } finally {
            await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME]).catch(() => {})
            await freshApp.close()
          }
        }
      } finally {
        await connA.rollback().catch(() => {})
        await connA.query('SELECT RELEASE_LOCK(?)', [APP_IDENTIFIER_LOCK_NAME]).catch(() => {})
        await connA.end().catch(() => {})
        await connC.end().catch(() => {})
        if (app) await app.close().catch(() => {})
        await prisma.$disconnect().catch(() => {})
      }
    })

    cleanupResult = runResult.getCleanupResult()
    assert.equal(cleanupResult?.dropped, true, '临时隔离库必须在测试结束后精准清理')
    console.log(`[isolation] 临时库已安全清理: ${cleanupResult.dbName} (dropped=${cleanupResult.dropped})`)

    // 最终 0 残留确认：确认本轮临时库与任何 pm_tmp_race_% 残留均不存在
    const [remaining] = await adminConn.query('SHOW DATABASES LIKE ?', [createdTempDbName])
    assert.equal(remaining.length, 0, `临时库 ${createdTempDbName} 清理后必须为 0 残留`)
    console.log(`[isolation] 最终残留确认: ${createdTempDbName} 残留数 = ${remaining.length}`)
  } finally {
    await adminConn.end().catch(() => {})
  }
})
