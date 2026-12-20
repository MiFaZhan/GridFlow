import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { z } from 'zod'
import { buildRequestSummary } from '../src/lib/request-meta.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'
import {
  deriveFeedbackStatusFromWorkItems,
  syncFeedbackStatusById
} from '../src/modules/feedback/sync.ts'
import { workItemRoutes } from '../src/modules/work-items/routes.ts'
import { feedbackRoutes } from '../src/modules/feedback/routes.ts'
import { generateTemporaryPassword, userRoutes } from '../src/modules/users/routes.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { HttpError, registerErrorHandler } from '../src/lib/errors.ts'
import { markUserLoggedInToday } from '../src/lib/login-session.ts'
import {
  buildImportReceiptKey,
  IMPORT_RECEIPT_PREFIX,
  LEGACY_EXCEL_IMPORT_PREFIX,
  runWithImportReceipt
} from '../src/lib/idempotency.ts'
import { purgeExpiredLogs } from '../src/lib/log-retention.ts'
import { domainDTO } from '../src/modules/assets/formatters.ts'
import { registerDomainRoutes, resolveDomainProjectIdsInput } from '../src/modules/assets/domains-routes.ts'

test('日志摘要递归隐藏访问码、Webhook 与令牌，配置只记录修改字段', () => {
  const meta = { method: 'PATCH', isMultipart: () => false }
  const secrets = { sharePasscode: 'mock-value', dingtalkWebhook: 'mock-value', token: 'mock-value' }
  const entry = buildRequestSummary({ ...meta, body: { items: [secrets], status: 'ACTIVE' } })
  assert.doesNotMatch(entry, /mock-value/)
  assert.match(entry, /ACTIVE/)
  const config = buildRequestSummary({
    ...meta, params: { id: '7' }, routeOptions: { url: '/api/feedback/boards/:id' },
    body: { ...secrets, name: 'mock-name' }
  })
  assert.doesNotMatch(config, /mock-value|mock-name/)
  assert.match(config, /sharePasscode/)
  assert.match(config, /"7"/)

  for (const url of [
    '/api/storage/obs/test',
    '/api/feedback/import/tencent-docs/commit',
    '/api/assets/excel/import/commit',
    '/api/assets/servers/:id/logs/credential'
  ]) {
    const out = buildRequestSummary({
      method: 'POST',
      isMultipart: () => false,
      routeOptions: { url },
      body: { accessKeyId: 'AK-RAW-VALUE', boards: [{ content: 'secret-doc' }], sshPassword: 'pw' }
    })
    assert.doesNotMatch(out, /AK-RAW-VALUE|secret-doc|pw/)
    assert.match(out, /"fields"/)
  }

  assert.deepEqual(resolveOperationMeta('PUT', '/api/assets/servers/:id/logs/credential'), {
    module: '资源台账',
    action: '保存服务器个人 SSH 凭据'
  })
  assert.deepEqual(resolveOperationMeta('POST', '/api/assets/servers/:id/logs/tail'), {
    module: '资源台账',
    action: '查看服务器在线日志'
  })
})

test('反馈状态保留无关联、已排期、待上线和自动发布规则', () => {
  const derive = (status, sprintId = null, release = false) =>
    deriveFeedbackStatusFromWorkItems([{ status, sprintId }], release)
  assert.equal(deriveFeedbackStatusFromWorkItems([], true), null)
  assert.equal(derive('UNSCHEDULED'), 'CONFIRMED')
  assert.equal(derive('NOT_STARTED', 1), 'SCHEDULED')
  assert.equal(derive('PENDING_RELEASE'), 'COMPLETED')
  assert.equal(derive('RELEASED'), 'COMPLETED')
  assert.equal(derive('RELEASED', 1, true), 'RELEASED')
})

test('鉴权区分令牌失效、停用、权限不足、数据库故障与未知异常', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  markUserLoggedInToday(2)
  await registerAuthPlugin(app, async id => {
    if (id <= 2) return { id, roles: [], permissions: [], isActive: id === 2, username: 'demo' }
    const err = new Error('private-message')
    if (id === 3) err.code = 'P2024'
    throw err
  })
  app.get('/check', { preHandler: app.requirePermission('sprint:manage') }, async () => ({ ok: true }))
  const check = id => app.inject({
    url: '/check',
    headers: { authorization: 'Bearer ' + (id ? app.jwt.sign({ id }) : 'invalid') }
  })
  for (const [id, status] of [[0, 401], [1, 401], [2, 403], [3, 503], [4, 500]]) {
    const response = await check(id)
    assert.equal(response.statusCode, status)
    assert.doesNotMatch(response.body, /private-message/)
    if (status >= 500) {
      assert.ok(response.json().requestId)
      assert.ok(response.json().code)
    }
  }
})

test('导入幂等执行器通过 INSERT IGNORE + FOR UPDATE 复用回执并拦截篡改载荷', async () => {
  const store = new Map()
  const mockTx = {
    async $executeRaw(_strings, key) {
      if (!store.has(key)) store.set(key, '')
      return 1
    },
    async $queryRaw(_strings, key) {
      return store.has(key) ? [{ value: store.get(key) }] : []
    },
    systemSetting: {
      async update({ where, data }) {
        store.set(where.key, data.value)
        return { key: where.key, value: data.value }
      }
    }
  }

  let runCount = 0
  const payload = { items: [{ code: 'REQ-1' }] }
  const first = await runWithImportReceipt(mockTx, {
    scope: 'excel',
    userId: 7,
    importId: 'batch-1',
    payload,
    run: async () => ({ createdItems: ++runCount })
  })
  assert.deepEqual(first, { createdItems: 1 })
  assert.equal(runCount, 1)

  const replay = await runWithImportReceipt(mockTx, {
    scope: 'excel',
    userId: 7,
    importId: 'batch-1',
    payload,
    run: async () => ({ createdItems: ++runCount })
  })
  assert.deepEqual(replay, { createdItems: 1 })
  assert.equal(runCount, 1)

  await assert.rejects(
    () =>
      runWithImportReceipt(mockTx, {
        scope: 'excel',
        userId: 7,
        importId: 'batch-1',
        payload: { items: [{ code: 'REQ-2' }] },
        run: async () => ({ createdItems: ++runCount })
      }),
    err => err instanceof HttpError && err.statusCode === 409 && err.code === 'IMPORT_CHANGED'
  )
  assert.equal(runCount, 1)

  const bypass = await runWithImportReceipt(mockTx, {
    scope: 'excel',
    userId: 7,
    importId: null,
    payload,
    run: async () => ({ createdItems: ++runCount })
  })
  assert.deepEqual(bypass, { createdItems: 2 })
  assert.ok(store.has(buildImportReceiptKey('excel', 7, 'batch-1')))
})

test('日志清理任务同时清理过期登录/操作日志与新旧前缀导入幂等回执', async () => {
  const captured = {}
  const mockDb = {
    loginLog: {
      async deleteMany(args) {
        captured.login = args
        return { count: 2 }
      }
    },
    operationLog: {
      async deleteMany(args) {
        captured.operation = args
        return { count: 5 }
      }
    },
    systemSetting: {
      async deleteMany(args) {
        captured.receipt = args
        return { count: 3 }
      }
    }
  }

  const res = await purgeExpiredLogs(90, mockDb, 7)
  assert.equal(res.login, 2)
  assert.equal(res.operation, 5)
  assert.equal(res.importReceipts, 3)
  assert.deepEqual(captured.receipt.where.OR, [
    { key: { startsWith: IMPORT_RECEIPT_PREFIX } },
    { key: { startsWith: LEGACY_EXCEL_IMPORT_PREFIX } }
  ])
  assert.ok(captured.receipt.where.updatedAt.lt instanceof Date)
})

test('最后一条关联需求解绑或删除时，推进态反馈自动回退至已确认，终态与关闭联动保持不变', async () => {
  for (const [initialStatus, autoSyncStatus, expectChanged, expectedStatus] of [
    ['SCHEDULED', true, true, 'CONFIRMED'],
    ['IN_PROGRESS', true, true, 'CONFIRMED'],
    ['COMPLETED', true, true, 'CONFIRMED'],
    ['CONFIRMED', true, false, 'CONFIRMED'],
    ['PENDING', true, false, 'PENDING'],
    ['RELEASED', true, false, 'RELEASED'],
    ['DEFERRED', true, false, 'DEFERRED'],
    ['REJECTED', true, false, 'REJECTED'],
    ['IN_PROGRESS', false, false, 'IN_PROGRESS']
  ]) {
    let updatedStatus = initialStatus
    let logCount = 0
    const mockTx = {
      customerFeedbackItem: {
        async findUnique() {
          return {
            id: 10,
            status: initialStatus,
            autoSyncStatus,
            closedAt: null,
            board: { autoReleaseOnWorkItemsDone: true },
            workItemLinks: []
          }
        },
        async update({ data }) {
          updatedStatus = data.status
        }
      },
      customerFeedbackLog: {
        async create() {
          logCount++
        }
      }
    }
    const changed = await syncFeedbackStatusById(mockTx, 10, 1, '测试')
    assert.equal(changed, expectChanged, `${initialStatus}/${autoSyncStatus}`)
    assert.equal(updatedStatus, expectedStatus, `${initialStatus}/${autoSyncStatus}`)
    assert.equal(logCount, expectChanged ? 1 : 0)
  }
})

test('需求更新与删除在事务内按行锁拦截已归档迭代', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  const member = {
    id: 5,
    username: 'dev',
    realName: '研发',
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['work_item:write']
  }
  const auth = async req => {
    req.user = member
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)

  let updateCalled = false
  let deleteCalled = false
  let lockCalls = 0
  const mockTx = {
    async $queryRaw() {
      lockCalls++
      return [{ id: 9, name: '2026-11 Sprint-1', status: 'CLOSED' }]
    },
    workItem: {
      async findUnique() {
        return {
          id: 101,
          ownerId: 5,
          createdById: 5,
          sprintId: 9,
          status: 'IN_PROGRESS',
          sprint: { id: 9, name: '2026-11 Sprint-1', status: 'ACTIVE' }
        }
      },
      async update() {
        updateCalled = true
        throw new Error('should not update')
      },
      async deleteMany() {
        deleteCalled = true
        return { count: 1 }
      }
    }
  }
  const mockDb = {
    $transaction: fn => fn(mockTx)
  }

  await workItemRoutes(app, mockDb)

  const patchRes = await app.inject({
    method: 'PATCH',
    url: '/api/work-items/101',
    payload: { status: 'COMPLETED' }
  })
  assert.equal(patchRes.statusCode, 403)
  assert.equal(patchRes.json().code, 'SPRINT_CLOSED')
  assert.equal(updateCalled, false)

  const delRes = await app.inject({
    method: 'DELETE',
    url: '/api/work-items/101'
  })
  assert.equal(delRes.statusCode, 403)
  assert.equal(delRes.json().code, 'SPRINT_CLOSED')
  assert.equal(deleteCalled, false)
  assert.equal(lockCalls, 2)
})

test('反馈转研发需求校验目标迭代存在与已归档，批量导入单事务原子回滚并支持 importId 幂等', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  const actor = {
    id: 8,
    username: 'pm',
    realName: '产品',
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['feedback:convert', 'feedback:import', 'feedback:board:manage']
  }
  const auth = async req => {
    req.user = actor
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)

  let lockedSprints = [{ id: 12, name: '2026-10 Sprint-1', status: 'CLOSED' }]
  const receipts = new Map()
  let txCount = 0
  let createdBoardNames = []

  const makeTx = () => {
    const draftBoards = []
    return {
      draftBoards,
      async $executeRaw(_strings, key) {
        if (!receipts.has(key)) receipts.set(key, '')
        return 1
      },
      async $queryRaw(strings, param) {
        const sql = strings.join(' ')
        if (sql.includes('FROM sprints')) return lockedSprints
        if (sql.includes('FROM system_settings')) {
          return receipts.has(param) ? [{ value: receipts.get(param) }] : []
        }
        return []
      },
      systemSetting: {
        async update({ where, data }) {
          receipts.set(where.key, data.value)
          return { key: where.key, value: data.value }
        }
      },
      customerFeedbackItem: {
        async findUnique() {
          return { id: 1, seqNo: 1, boardId: 1, status: 'CONFIRMED', reporterName: '张工', board: { name: 'A', code: 'A' } }
        },
        async findMany() {
          return []
        },
        async aggregate() {
          return { _max: { seqNo: 0, sortOrder: 0 } }
        },
        async create({ data }) {
          return { id: 100, ...data }
        }
      },
      customerFeedbackBoard: {
        async count() {
          return createdBoardNames.length + draftBoards.length
        },
        async aggregate() {
          return { _max: { sortOrder: 0 } }
        },
        async findUnique({ where }) {
          if (where.name === '已存在客户') return { id: 99, name: '已存在客户' }
          if (draftBoards.includes(where.name) || createdBoardNames.includes(where.name)) {
            return { id: 98, name: where.name }
          }
          return null
        },
        async findFirst() {
          return null
        },
        async create({ data }) {
          draftBoards.push(data.name)
          return { id: 50 + draftBoards.length, ...data }
        }
      },
      customerFeedbackSection: {
        async findMany() {
          return []
        }
      },
      customerRelease: {
        async findUnique() {
          return null
        }
      }
    }
  }

  const mockDb = {
    async $transaction(fn) {
      txCount++
      const tx = makeTx()
      const res = await fn(tx)
      createdBoardNames.push(...tx.draftBoards)
      return res
    }
  }

  await feedbackRoutes(app, mockDb, async () => false)

  // 1) convert 拦截已归档迭代与不存在迭代
  const closedRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/1/convert',
    payload: { tasks: [{ projectId: 1, description: '转入测试', sprintId: 12 }] }
  })
  assert.equal(closedRes.statusCode, 403)
  assert.equal(closedRes.json().code, 'SPRINT_CLOSED')

  lockedSprints = []
  const missingRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/batch-convert',
    payload: { ids: [1], sprintId: 999 }
  })
  assert.equal(missingRes.statusCode, 404)
  assert.equal(missingRes.json().code, 'SPRINT_NOT_FOUND')

  // 2) 批量导入单事务原子回滚：第 2 个重名失败时第 1 个不得落库
  txCount = 0
  const rollbackRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/import/tencent-docs/commit',
    payload: {
      importId: '11111111-1111-4111-8111-111111111111',
      boards: [
        { mode: 'create', boardName: '新客户甲', conflictStrategy: 'skip', items: [], releases: [] },
        { mode: 'create', boardName: '已存在客户', conflictStrategy: 'skip', items: [], releases: [] }
      ]
    }
  })
  assert.equal(rollbackRes.statusCode, 409)
  assert.equal(rollbackRes.json().code, 'DUPLICATE_BOARD')
  assert.equal(txCount, 1)
  assert.deepEqual(createdBoardNames, [])
  receipts.clear()

  // 3) 批量导入携带 importId 成功并支持幂等重试不重复建本
  const batchPayload = {
    importId: '22222222-2222-4222-8222-222222222222',
    boards: [{ mode: 'create', boardName: '新客户乙', conflictStrategy: 'skip', items: [], releases: [] }]
  }
  const ok1 = await app.inject({
    method: 'POST',
    url: '/api/feedback/import/tencent-docs/commit',
    payload: batchPayload
  })
  assert.equal(ok1.statusCode, 200)
  assert.equal(ok1.json().totalBoardsCreated, 1)
  assert.deepEqual(createdBoardNames, ['新客户乙'])

  const ok2 = await app.inject({
    method: 'POST',
    url: '/api/feedback/import/tencent-docs/commit',
    payload: batchPayload
  })
  assert.equal(ok2.statusCode, 200)
  assert.equal(ok2.json().totalBoardsCreated, 1)
  assert.deepEqual(createdBoardNames, ['新客户乙'])
})

test('成员建号与重置密码留空时生成 12 位高强度随机临时密码，不再回退弱默认密码', async t => {
  const pwd1 = generateTemporaryPassword()
  const pwd2 = generateTemporaryPassword()
  assert.equal(pwd1.length, 12)
  assert.match(pwd1, /[A-Z]/)
  assert.match(pwd1, /[a-z]/)
  assert.match(pwd1, /[2-9]/)
  assert.doesNotMatch(pwd1, /[0O1lI]/)
  assert.notEqual(pwd1, pwd2)

  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  const admin = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['system:user:manage']
  }
  const auth = async req => {
    req.user = admin
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)

  let savedHash = ''
  const mockDb = {
    user: {
      async findUnique({ where }) {
        if (where.id === 10) {
          return { id: 10, username: 'dev1', realName: '研发甲', role: 'MEMBER', isActive: true, userRoles: [] }
        }
        return null
      },
      async update({ data }) {
        savedHash = data.passwordHash
        return { id: 10 }
      }
    },
    role: {
      async findMany() {
        return [{ id: 2, isSuperAdmin: false }]
      }
    },
    async $transaction(fn) {
      return fn({
        user: {
          async create({ data }) {
            return {
              id: 20,
              username: data.username,
              realName: data.realName,
              role: data.role,
              isActive: true,
              createdAt: new Date(),
              yunxiaoBinding: null,
              userRoles: []
            }
          }
        }
      })
    }
  }

  await userRoutes(app, mockDb)

  const createRes = await app.inject({
    method: 'POST',
    url: '/api/users',
    payload: { realName: '测试成员', username: 'testmember', roleIds: [2] }
  })
  assert.equal(createRes.statusCode, 201)
  const initialPassword = createRes.json().initialPassword
  assert.equal(initialPassword.length, 12)
  assert.notEqual(initialPassword, '123456')

  const resetRes = await app.inject({
    method: 'POST',
    url: '/api/users/10/reset-password',
    payload: {}
  })
  assert.equal(resetRes.statusCode, 200)
  const newPassword = resetRes.json().newPassword
  assert.equal(newPassword.length, 12)
  assert.notEqual(newPassword, '123456')
  assert.ok(savedHash.startsWith('$2'))
})

test('全局错误处理器保留 Zod 中文校验文案，无中文时回退字段路径提示', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  app.post('/zod-zh', async req => {
    z.object({ rr: z.string().min(1, '请填写主机记录') }).parse(req.body)
    return { ok: true }
  })
  app.post('/zod-en', async req => {
    z.object({ port: z.number().int().min(1) }).parse(req.body)
    return { ok: true }
  })

  const zhRes = await app.inject({ method: 'POST', url: '/zod-zh', payload: { rr: '' } })
  assert.equal(zhRes.statusCode, 400)
  assert.equal(zhRes.json().code, 'INVALID_INPUT')
  assert.equal(zhRes.json().message, '请填写主机记录')

  const enRes = await app.inject({ method: 'POST', url: '/zod-en', payload: { port: 'bad' } })
  assert.equal(enRes.statusCode, 400)
  assert.equal(enRes.json().code, 'INVALID_INPUT')
  assert.equal(enRes.json().message, '字段格式有误：port')
})

test('域名支持关联多个项目：DTO 映射、入参归一化与增改接口校验', async t => {
  assert.deepEqual(resolveDomainProjectIdsInput({ projectIds: [3, 1, 3] }), [3, 1])
  assert.deepEqual(resolveDomainProjectIdsInput({ projectIds: [] }), [])
  assert.deepEqual(resolveDomainProjectIdsInput({ projectId: 5 }), [5])
  assert.deepEqual(resolveDomainProjectIdsInput({ projectId: null }), [])
  assert.equal(resolveDomainProjectIdsInput({}), undefined)

  const baseRow = {
    id: 10,
    cloudAccountId: null,
    provider: '阿里云',
    domainName: 'shared.example.com',
    punycode: null,
    source: 'MANUAL',
    syncStatus: 'ACTIVE',
    alidnsDomainId: null,
    domainInstanceId: null,
    dnsServersJson: null,
    recordCount: 0,
    versionCode: null,
    registerAt: null,
    expireAt: null,
    domainStatus: null,
    isReadOnly: false,
    projectId: null,
    remark: null,
    lastSyncedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    cloudAccount: null,
    project: null,
    domainProjects: [
      { project: { id: 1, name: '核心平台' } },
      { project: { id: 2, name: '移动端' } }
    ]
  }
  const multiDto = domainDTO(baseRow)
  assert.deepEqual(multiDto.projectIds, [1, 2])
  assert.deepEqual(multiDto.projects, [
    { id: 1, name: '核心平台' },
    { id: 2, name: '移动端' }
  ])
  assert.equal(multiDto.projectId, 1)
  assert.deepEqual(multiDto.project, { id: 1, name: '核心平台' })

  const legacyFallbackDto = domainDTO({
    ...baseRow,
    projectId: 7,
    project: { id: 7, name: '旧项目' },
    domainProjects: []
  })
  assert.deepEqual(legacyFallbackDto.projectIds, [7])
  assert.deepEqual(legacyFallbackDto.projects, [{ id: 7, name: '旧项目' }])

  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  const admin = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['asset:domain:view', 'asset:domain:manage']
  }
  const auth = async req => {
    req.user = admin
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)

  const projectsById = new Map([
    [1, { id: 1, name: '核心平台' }],
    [2, { id: 2, name: '移动端' }],
    [3, { id: 3, name: '开放接口' }]
  ])
  let lastCreateData = null
  let lastUpdateData = null
  const auditLogs = []

  const mockTx = {
    project: {
      async findMany({ where }) {
        return where.id.in.filter(id => projectsById.has(id)).map(id => projectsById.get(id))
      }
    },
    assetDomain: {
      async findFirst() {
        return null
      },
      async findUniqueOrThrow() {
        return {
          id: 10,
          domainName: 'shared.example.com',
          source: 'MANUAL',
          isReadOnly: false,
          projectId: 1,
          domainProjects: [{ projectId: 1 }, { projectId: 2 }]
        }
      },
      async create({ data }) {
        lastCreateData = data
        return { id: 10, domainName: data.domainName }
      },
      async update({ data }) {
        lastUpdateData = data
        return { id: 10, domainName: 'shared.example.com' }
      }
    },
    assetAuditLog: {
      async create({ data }) {
        auditLogs.push(data)
      }
    }
  }
  const mockDb = {
    $transaction: fn => fn(mockTx)
  }

  registerDomainRoutes(app, mockDb)

  const createRes = await app.inject({
    method: 'POST',
    url: '/domains',
    payload: { domainName: 'shared.example.com', projectIds: [2, 1, 2] }
  })
  assert.equal(createRes.statusCode, 200)
  assert.equal(lastCreateData.projectId, 2)
  assert.deepEqual(lastCreateData.domainProjects.create, [{ projectId: 2 }, { projectId: 1 }])
  assert.match(auditLogs.at(-1).detail, /移动端、核心平台|核心平台、移动端/)

  const invalidRes = await app.inject({
    method: 'POST',
    url: '/domains',
    payload: { domainName: 'bad.example.com', projectIds: [1, 999] }
  })
  assert.equal(invalidRes.statusCode, 400)

  const patchRes = await app.inject({
    method: 'PATCH',
    url: '/domains/10',
    payload: { projectIds: [1, 3] }
  })
  assert.equal(patchRes.statusCode, 200)
  assert.deepEqual(lastUpdateData.domainProjects, {
    deleteMany: {},
    create: [{ projectId: 1 }, { projectId: 3 }]
  })
  assert.match(auditLogs.at(-1).detail, /更新关联项目：核心平台、开放接口/)

  const clearRes = await app.inject({
    method: 'PATCH',
    url: '/domains/10',
    payload: { projectIds: [] }
  })
  assert.equal(clearRes.statusCode, 200)
  assert.deepEqual(lastUpdateData.project, { disconnect: true })
  assert.deepEqual(lastUpdateData.domainProjects, { deleteMany: {}, create: [] })
  assert.match(auditLogs.at(-1).detail, /清空关联项目/)

  lastUpdateData = null
  const remarkOnlyRes = await app.inject({
    method: 'PATCH',
    url: '/domains/10',
    payload: { remark: '仅更新备注' }
  })
  assert.equal(remarkOnlyRes.statusCode, 200)
  assert.equal('domainProjects' in lastUpdateData, false)
})

test('客户反馈批量修改状态支持全部状态、维护 closedAt 并跳过无变化项日志', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  const reviewer = {
    id: 11,
    username: 'pm',
    realName: '产品经理',
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['feedback:review']
  }
  const auth = async req => {
    req.user = reviewer
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)

  const now = new Date('2026-12-14T10:00:00.000Z')
  const makeRow = (id, status, closedAt = null) => ({
    id,
    boardId: 1,
    board: { id: 1, name: '测试客户', code: 'TEST', color: '#2563eb' },
    sectionId: null,
    section: null,
    seqNo: id,
    moduleName: '核心模块',
    reporterName: '王老师',
    reporterContact: null,
    reportedAt: now,
    type: 'REQ',
    content: `反馈 ${id}`,
    priority: 'P1',
    status,
    autoSyncStatus: true,
    plannedReleaseHint: null,
    estimatedDays: null,
    customerReply: null,
    internalNote: null,
    releaseId: null,
    release: null,
    source: 'INTERNAL',
    closedAt,
    sortOrder: id,
    createdById: 11,
    createdBy: { id: 11, realName: '产品经理' },
    createdAt: now,
    updatedAt: now,
    workItemLinks: []
  })

  const store = new Map([
    [1, makeRow(1, 'PENDING', null)],
    [2, makeRow(2, 'IN_PROGRESS', null)],
    [3, makeRow(3, 'RELEASED', new Date('2026-12-10T00:00:00.000Z'))]
  ])
  const updateCalls = []
  const createdLogs = []

  const tx = {
    customerFeedbackItem: {
      async findMany({ where }) {
        return where.id.in.map(id => store.get(id)).filter(Boolean)
      },
      async update({ where, data }) {
        updateCalls.push({ id: where.id, data })
        const prev = store.get(where.id)
        const next = { ...prev, ...data, updatedAt: new Date() }
        store.set(where.id, next)
        return next
      }
    },
    customerFeedbackLog: {
      async createMany({ data }) {
        createdLogs.push(...data)
        return { count: data.length }
      }
    }
  }
  const mockDb = {
    $transaction: fn => fn(tx)
  }

  await feedbackRoutes(app, mockDb, async () => false)

  // 1) 空 data 返回 400
  const emptyRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/batch-update',
    payload: { ids: [1, 2], data: {} }
  })
  assert.equal(emptyRes.statusCode, 400)

  // 2) 批量切换为 IN_PROGRESS：跳过原本已是 IN_PROGRESS 的 #2，清空原已上线 #3 的 closedAt
  const progressRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/batch-update',
    payload: { ids: [1, 2, 3], data: { status: 'IN_PROGRESS' } }
  })
  assert.equal(progressRes.statusCode, 200)
  const progressBody = progressRes.json()
  assert.equal(progressBody.count, 3)
  assert.equal(progressBody.updatedCount, 2)
  assert.deepEqual(updateCalls.map(c => c.id), [1, 3])
  assert.equal(store.get(3).closedAt, null)
  assert.equal(createdLogs.length, 2)
  assert.deepEqual(
    createdLogs.map(l => [l.feedbackId, l.oldValue, l.newValue]),
    [
      [1, '待确认', '处理中'],
      [3, '已上线', '处理中']
    ]
  )

  // 3) 批量切换为 RELEASED：自动写入 closedAt
  updateCalls.length = 0
  createdLogs.length = 0
  const releaseRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/batch-update',
    payload: { ids: [1, 2], data: { status: 'RELEASED' } }
  })
  assert.equal(releaseRes.statusCode, 200)
  assert.equal(releaseRes.json().updatedCount, 2)
  assert.ok(store.get(1).closedAt instanceof Date)
  assert.ok(store.get(2).closedAt instanceof Date)
  assert.equal(createdLogs.length, 2)
})

test('P1-2 & P2-2: 公开反馈接口绝不泄露内部备注与内部附件；转单/拆单显式清空备注不回退恢复内部附件', async t => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  const actor = {
    id: 8,
    username: 'pm',
    realName: '产品',
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['feedback:convert', 'feedback:view']
  }
  const auth = async req => {
    req.user = actor
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)

  const internalAttachmentMd =
    '内部评估记录\n\n[内部排查报告.pdf](/api/storage/obs/internal-secret.pdf "pm-file|1024")'
  const now = new Date('2026-12-17T08:00:00Z')
  const createdWorkItems = []
  let nextWorkItemId = 500

  const feedbackRecord = {
    id: 42,
    boardId: 1,
    sectionId: null,
    seqNo: 7,
    moduleName: '采购管理',
    reporterName: '张工',
    reporterContact: '13800000000',
    reportedAt: now,
    type: 'REQ',
    content: '希望增加导出功能',
    priority: 'P1',
    status: 'CONFIRMED',
    autoSyncStatus: true,
    plannedReleaseHint: null,
    estimatedDays: null,
    customerReply: '已纳入下期排期',
    internalNote: internalAttachmentMd,
    releaseId: null,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
    board: {
      id: 1,
      name: '示例客户反馈表',
      code: 'RJ',
      color: '#2563eb',
      description: '',
      shareToken: 'tok-public-test-123456',
      shareEnabled: true,
      sharePasscode: null,
      allowPublicSubmit: true,
      sections: []
    },
    section: null,
    release: null,
    createdBy: null,
    workItemLinks: []
  }

  const tx = {
    async $queryRaw() {
      return []
    },
    customerFeedbackBoard: {
      async findFirst() {
        return feedbackRecord.board
      }
    },
    customerFeedbackItem: {
      async findUnique() {
        return feedbackRecord
      },
      async findUniqueOrThrow() {
        return feedbackRecord
      },
      async findMany() {
        return [feedbackRecord]
      },
      async update() {
        return feedbackRecord
      }
    },
    customerRelease: {
      async findMany() {
        return []
      }
    },
    workItem: {
      async findMany({ where } = {}) {
        if (where?.id?.in) {
          return createdWorkItems.filter(w => where.id.in.includes(w.id))
        }
        return []
      },
      async groupBy() {
        return []
      },
      async create({ data }) {
        const id = nextWorkItemId++
        const row = {
          id,
          ...data,
          createdAt: now,
          updatedAt: now,
          project: { id: data.projectId, name: '核心平台', color: '#2563eb' },
          owner: null,
          sprint: null,
          createdBy: { id: 8, realName: '产品' },
          feedbackLinks: []
        }
        createdWorkItems.push(row)
        return row
      }
    },
    workItemCodeCounter: {
      async upsert() {
        return { seq: 1 }
      }
    },
    workItemLog: {
      async create() {
        return {}
      }
    },
    feedbackWorkItemLink: {
      async create() {
        return {}
      }
    },
    customerFeedbackLog: {
      async create() {
        return {}
      }
    }
  }
  const mockDb = {
    ...tx,
    $transaction: fn => fn(tx)
  }

  await feedbackRoutes(app, mockDb, async () => false)

  // 1) P1-2: 公开反馈接口只返回对外字段，绝不泄露 internalNote 与内部附件
  const pubRes = await app.inject({
    method: 'GET',
    url: '/api/public/feedback/tok-public-test-123456'
  })
  assert.equal(pubRes.statusCode, 200)
  const pubItem = pubRes.json().items[0]
  assert.equal(pubItem.customerReply, '已纳入下期排期')
  assert.equal('internalNote' in pubItem, false)
  assert.equal(JSON.stringify(pubRes.json()).includes('internal-secret.pdf'), false)
  assert.equal(JSON.stringify(pubRes.json()).includes('内部评估记录'), false)

  // 2) P2-2: 显式传入 remark: null 与 remark: ''（含拆分子任务）均保存为 null，不恢复内部附件
  const clearRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/42/convert',
    payload: {
      tasks: [
        { projectId: 1, description: '主任务-清空备注', remark: null },
        { projectId: 1, description: '子任务-空串清空备注', remark: '' },
        { projectId: 1, description: '子任务-保留自定义纯文本', remark: '仅保留研发说明' }
      ]
    }
  })
  assert.equal(clearRes.statusCode, 201)
  const batch1 = createdWorkItems.slice(0, 3)
  assert.equal(batch1[0].remark, null, '显式传 null 不得回退恢复内部附件')
  assert.equal(batch1[1].remark, null, '显式传空字符串不得回退恢复内部附件')
  assert.equal(batch1[2].remark, '仅保留研发说明')

  // 3) P2-2: 省略 remark 字段（undefined）时，主任务继承默认来源与内部附件，拆分任务仅继承来源基础文案
  const omitRes = await app.inject({
    method: 'POST',
    url: '/api/feedback/items/42/convert',
    payload: {
      tasks: [
        { projectId: 1, description: '主任务-省略备注' },
        { projectId: 1, description: '子任务-省略备注' }
      ]
    }
  })
  assert.equal(omitRes.statusCode, 201)
  const batch2 = createdWorkItems.slice(3, 5)
  assert.ok(batch2[0].remark.includes('internal-secret.pdf'), '省略主任务 remark 时应继承内部备注附件')
  assert.ok(batch2[1].remark.includes('来源客户反馈'), '省略子任务 remark 时应继承来源说明')
  assert.equal(
    batch2[1].remark.includes('internal-secret.pdf'),
    false,
    '省略拆分子任务 remark 时不应重复附加内部附件'
  )
})
