import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { canReturnWorkItemToFeedback } from '@proj-manager/shared'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'
import { workItemRoutes } from '../src/modules/work-items/routes.ts'
import {
  BACKLOG_FEEDBACK_REPAIR_KEY,
  ensureBacklogFeedbackItemsRepaired
} from '../src/modules/feedback/repair.ts'

test('canReturnWorkItemToFeedback 权限与状态边界矩阵', () => {
  const superAdmin = { id: 1, role: 'ADMIN', isSuperAdmin: true, permissions: [] }
  const pm = {
    id: 2,
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['work_item:write', 'feedback:convert']
  }
  const creatorDev = {
    id: 3,
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['work_item:write']
  }
  const assigneeDev = {
    id: 4,
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['work_item:write']
  }

  const activeLinked = {
    ownerId: 4,
    createdById: 3,
    status: 'NOT_STARTED',
    sprintStatus: 'ACTIVE',
    feedbackRefs: [{ id: 10 }]
  }
  const closedLinked = { ...activeLinked, sprintStatus: 'CLOSED' }
  const releasedLinked = { ...activeLinked, status: 'RELEASED' }
  const unlinked = { ...activeLinked, feedbackRefs: [] }

  assert.equal(canReturnWorkItemToFeedback(unlinked, superAdmin), false)
  assert.equal(canReturnWorkItemToFeedback(releasedLinked, superAdmin), false)
  assert.equal(canReturnWorkItemToFeedback(activeLinked, superAdmin), true)
  assert.equal(canReturnWorkItemToFeedback(closedLinked, superAdmin), true)

  assert.equal(canReturnWorkItemToFeedback(activeLinked, pm), true)
  assert.equal(canReturnWorkItemToFeedback(closedLinked, pm), false)

  // 他人指派且无 feedback:convert / manage_all 的研发不可退回；自建未分配可退回
  assert.equal(canReturnWorkItemToFeedback(activeLinked, creatorDev), false)
  assert.equal(canReturnWorkItemToFeedback({ ...activeLinked, ownerId: null }, creatorDev), true)
  assert.equal(canReturnWorkItemToFeedback(activeLinked, assigneeDev), false)
})

test('操作日志目录已登记退回客户反馈池接口', () => {
  assert.deepEqual(resolveOperationMeta('POST', '/api/work-items/return-to-feedback'), {
    module: '需求',
    action: '退回客户反馈池'
  })
})

test('POST /api/work-items/return-to-feedback 区分反馈转化单与手动关联标准单，并拦截已上线/无关联/已归档', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)

  let currentUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['work_item:write', 'work_item:manage_all']
  }
  const auth = async (req) => {
    req.user = currentUser
  }
  app.decorate('authenticate', auth)
  app.decorate('requirePermission', () => auth)
  app.decorate('requireAnyPermission', () => auth)

  // In-memory state for transactional verification
  const workItems = new Map([
    [
      101,
      {
        id: 101,
        code: 'REQ-20261216-000001',
        status: 'NOT_STARTED',
        ownerId: 4,
        createdById: 1,
        sprintId: 10,
        sprint: { id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' },
        createdFromFeedback: true
      }
    ],
    [
      102,
      {
        id: 102,
        code: 'REQ-20261216-000002',
        status: 'NOT_STARTED',
        ownerId: 4,
        createdById: 1,
        sprintId: 10,
        sprint: { id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' },
        createdFromFeedback: false
      }
    ],
    [
      103,
      {
        id: 103,
        code: 'REQ-20261216-000003',
        status: 'NOT_STARTED',
        ownerId: 4,
        createdById: 1,
        sprintId: 10,
        sprint: { id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' },
        createdFromFeedback: false
      }
    ],
    [
      104,
      {
        id: 104,
        code: 'REQ-20261216-000004',
        status: 'RELEASED',
        ownerId: 4,
        createdById: 1,
        sprintId: 10,
        sprint: { id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' },
        createdFromFeedback: true
      }
    ],
    [
      105,
      {
        id: 105,
        code: 'REQ-20261216-000005',
        status: 'NOT_STARTED',
        ownerId: 4,
        createdById: 1,
        sprintId: 11,
        sprint: { id: 11, name: '2026-11 Sprint-1', status: 'CLOSED' },
        createdFromFeedback: true
      }
    ]
  ])

  const feedbacks = new Map([
    [201, { id: 201, seqNo: 1, status: 'SCHEDULED', autoSyncStatus: true, closedAt: null, board: { name: '医院A', code: 'YYA', autoReleaseOnWorkItemsDone: true } }],
    [202, { id: 202, seqNo: 2, status: 'SCHEDULED', autoSyncStatus: true, closedAt: null, board: { name: '医院B', code: 'YYB', autoReleaseOnWorkItemsDone: true } }],
    [204, { id: 204, seqNo: 4, status: 'RELEASED', autoSyncStatus: true, closedAt: new Date(), board: { name: '医院A', code: 'YYA', autoReleaseOnWorkItemsDone: true } }],
    [205, { id: 205, seqNo: 5, status: 'SCHEDULED', autoSyncStatus: true, closedAt: null, board: { name: '医院A', code: 'YYA', autoReleaseOnWorkItemsDone: true } }]
  ])

  let links = [
    { feedbackId: 201, workItemId: 101 },
    { feedbackId: 202, workItemId: 102 },
    { feedbackId: 204, workItemId: 104 },
    { feedbackId: 205, workItemId: 105 }
  ]
  const feedbackLogs = []
  const workItemLogs = []

  const mockTx = {
    async $queryRaw() {
      return [
        { id: 10, name: '2026-12 Sprint-2', status: 'ACTIVE' },
        { id: 11, name: '2026-11 Sprint-1', status: 'CLOSED' }
      ]
    },
    workItem: {
      async findMany({ where }) {
        const ids = where?.id?.in ?? []
        return ids
          .map((id) => workItems.get(id))
          .filter(Boolean)
          .map((wi) => ({
            ...wi,
            feedbackLinks: links
              .filter((l) => l.workItemId === wi.id)
              .map((l) => {
                const fb = feedbacks.get(l.feedbackId)
                return {
                  feedbackId: l.feedbackId,
                  feedback: {
                    id: fb.id,
                    seqNo: fb.seqNo,
                    board: { name: fb.board.name, code: fb.board.code }
                  }
                }
              }),
            logs: wi.createdFromFeedback ? [{ id: wi.id * 10 }] : []
          }))
      },
      async deleteMany({ where }) {
        const ids = new Set(where.id.in)
        let count = 0
        for (const id of ids) {
          if (workItems.delete(id)) count++
        }
        links = links.filter((l) => !ids.has(l.workItemId))
        return { count }
      }
    },
    feedbackWorkItemLink: {
      async deleteMany({ where }) {
        const ids = new Set(where.workItemId.in)
        const before = links.length
        links = links.filter((l) => !ids.has(l.workItemId))
        return { count: before - links.length }
      }
    },
    workItemLog: {
      async createMany({ data }) {
        workItemLogs.push(...data)
        return { count: data.length }
      }
    },
    customerFeedbackLog: {
      async createMany({ data }) {
        feedbackLogs.push(...data)
        return { count: data.length }
      },
      async create({ data }) {
        feedbackLogs.push(data)
        return data
      }
    },
    customerFeedbackItem: {
      async findUnique({ where }) {
        const fb = feedbacks.get(where.id)
        if (!fb) return null
        return {
          ...fb,
          workItemLinks: links
            .filter((l) => l.feedbackId === fb.id)
            .map((l) => {
              const wi = workItems.get(l.workItemId)
              return { workItem: { status: wi.status, sprintId: wi.sprintId } }
            })
        }
      },
      async update({ where, data }) {
        const fb = feedbacks.get(where.id)
        fb.status = data.status
        fb.closedAt = data.closedAt
        return fb
      }
    }
  }

  const mockDb = { $transaction: (fn) => fn(mockTx) }
  await workItemRoutes(app, mockDb)

  // 1. 无客户反馈关联 -> 400 NO_FEEDBACK_LINK
  const noLinkRes = await app.inject({
    method: 'POST',
    url: '/api/work-items/return-to-feedback',
    payload: { ids: [103] }
  })
  assert.equal(noLinkRes.statusCode, 400)
  assert.equal(noLinkRes.json().code, 'NO_FEEDBACK_LINK')

  // 2. 已上线需求 -> 400 ITEM_RELEASED
  const releasedRes = await app.inject({
    method: 'POST',
    url: '/api/work-items/return-to-feedback',
    payload: { ids: [104] }
  })
  assert.equal(releasedRes.statusCode, 400)
  assert.equal(releasedRes.json().code, 'ITEM_RELEASED')

  // 3. 普通成员在已归档迭代 -> 403 SPRINT_CLOSED
  currentUser = {
    id: 2,
    username: 'pm',
    realName: '产品',
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['work_item:write', 'feedback:convert']
  }
  const closedRes = await app.inject({
    method: 'POST',
    url: '/api/work-items/return-to-feedback',
    payload: { ids: [105] }
  })
  assert.equal(closedRes.statusCode, 403)
  assert.equal(closedRes.json().code, 'SPRINT_CLOSED')

  // 4. 普通研发无 feedback:convert 且非自建 -> 403 FORBIDDEN
  currentUser = {
    id: 4,
    username: 'dev',
    realName: '研发',
    role: 'MEMBER',
    isSuperAdmin: false,
    permissions: ['work_item:write']
  }
  const forbiddenRes = await app.inject({
    method: 'POST',
    url: '/api/work-items/return-to-feedback',
    payload: { ids: [101] }
  })
  assert.equal(forbiddenRes.statusCode, 403)
  assert.equal(forbiddenRes.json().code, 'FORBIDDEN')

  // 5. 混合批量退回：[101 反馈转化单, 102 标准需求手动关联, 103 普通需求]
  currentUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['work_item:write', 'work_item:manage_all']
  }
  const mixedRes = await app.inject({
    method: 'POST',
    url: '/api/work-items/return-to-feedback',
    payload: { ids: [101, 102, 103] }
  })
  assert.equal(mixedRes.statusCode, 200)
  assert.deepEqual(mixedRes.json(), {
    returnedCount: 2,
    deletedWorkItemIds: [101],
    unlinkedWorkItemIds: [102],
    affectedFeedbackIds: [201, 202],
    skippedCount: 1
  })
  assert.equal(workItems.has(101), false, '反馈转化生成的研发单应被清理，不再残留于产品待办')
  assert.equal(workItems.has(102), true, '标准研发需求应保留，仅解除客户反馈关联')
  assert.equal(workItems.has(103), true, '未关联客户反馈的普通需求应保持不变')
  assert.equal(feedbacks.get(201).status, 'CONFIRMED')
  assert.equal(feedbacks.get(202).status, 'CONFIRMED')
  assert.equal(workItemLogs.filter((l) => l.workItemId === 102 && l.action === 'UNLINK_FEEDBACK').length, 1)
  assert.equal(feedbackLogs.filter((l) => l.action === 'RETURN_TO_FEEDBACK_POOL').length, 2)
  assert.equal(feedbackLogs.filter((l) => l.action === 'AUTO_SYNC_STATUS').length, 2)
})

test('ensureBacklogFeedbackItemsRepaired 支持 dry-run、一次性幂等执行、跳过进行中与非反馈项及 force 重跑', async () => {
  const settings = new Map()
  const workItems = new Map([
    // 1. 应被修复：待办池 + UNSCHEDULED + 反馈转入
    [1, { id: 1, code: 'REQ-001', sprintId: null, status: 'UNSCHEDULED', createdFromFeedback: true }],
    // 2. 应被修复：待办池 + NOT_STARTED + 反馈转入
    [2, { id: 2, code: 'REQ-002', sprintId: null, status: 'NOT_STARTED', createdFromFeedback: true }],
    // 3. 安全跳过：待办池 + IN_PROGRESS + 反馈转入（已有研发进展）
    [3, { id: 3, code: 'REQ-003', sprintId: null, status: 'IN_PROGRESS', createdFromFeedback: true }],
    // 4. 不应触碰：待办池 + 手动关联的标准产品需求（非 CREATE_FROM_FEEDBACK）
    [4, { id: 4, code: 'REQ-004', sprintId: null, status: 'UNSCHEDULED', createdFromFeedback: false }],
    // 5. 不应触碰：仍在迭代中的反馈需求
    [5, { id: 5, code: 'REQ-005', sprintId: 99, status: 'NOT_STARTED', createdFromFeedback: true }],
    // 6. 不应触碰：纯产品待办需求
    [6, { id: 6, code: 'REQ-006', sprintId: null, status: 'UNSCHEDULED', createdFromFeedback: false }]
  ])
  const feedbacks = new Map([
    [11, { id: 11, status: 'CONFIRMED', autoSyncStatus: true, closedAt: null, board: { autoReleaseOnWorkItemsDone: true } }],
    [12, { id: 12, status: 'SCHEDULED', autoSyncStatus: true, closedAt: null, board: { autoReleaseOnWorkItemsDone: true } }],
    [13, { id: 13, status: 'IN_PROGRESS', autoSyncStatus: true, closedAt: null, board: { autoReleaseOnWorkItemsDone: true } }],
    [14, { id: 14, status: 'CONFIRMED', autoSyncStatus: true, closedAt: null, board: { autoReleaseOnWorkItemsDone: true } }],
    [15, { id: 15, status: 'SCHEDULED', autoSyncStatus: true, closedAt: null, board: { autoReleaseOnWorkItemsDone: true } }]
  ])
  let links = [
    { feedbackId: 11, workItemId: 1 },
    { feedbackId: 12, workItemId: 2 },
    { feedbackId: 13, workItemId: 3 },
    { feedbackId: 14, workItemId: 4 },
    { feedbackId: 15, workItemId: 5 }
  ]
  const fbLogs = []

  const matchWorkItems = (where) => {
    return Array.from(workItems.values())
      .filter((wi) => {
        if (where.sprintId === null && wi.sprintId !== null) return false
        if (where.status?.in && !where.status.in.includes(wi.status)) return false
        if (where.status?.notIn && where.status.notIn.includes(wi.status)) return false
        if (where.feedbackLinks?.some && !links.some((l) => l.workItemId === wi.id)) return false
        if (where.logs?.some?.action === 'CREATE_FROM_FEEDBACK' && !wi.createdFromFeedback) return false
        return true
      })
      .map((wi) => ({
        id: wi.id,
        code: wi.code,
        feedbackLinks: links.filter((l) => l.workItemId === wi.id).map((l) => ({ feedbackId: l.feedbackId }))
      }))
  }

  const db = {
    $transaction: (fn) => fn(db),
    systemSetting: {
      async findUnique({ where }) {
        return settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null
      },
      async upsert({ where, update, create }) {
        const val = settings.has(where.key) ? update.value : create.value
        settings.set(where.key, val)
        return { key: where.key, value: val }
      }
    },
    workItem: {
      async findMany({ where }) {
        return matchWorkItems(where)
      },
      async deleteMany({ where }) {
        const ids = new Set(where.id.in)
        let count = 0
        for (const id of ids) {
          if (workItems.delete(id)) count++
        }
        links = links.filter((l) => !ids.has(l.workItemId))
        return { count }
      }
    },
    customerFeedbackLog: {
      async createMany({ data }) {
        fbLogs.push(...data)
        return { count: data.length }
      },
      async create({ data }) {
        fbLogs.push(data)
        return data
      }
    },
    customerFeedbackItem: {
      async findUnique({ where }) {
        const fb = feedbacks.get(where.id)
        if (!fb) return null
        return {
          ...fb,
          workItemLinks: links
            .filter((l) => l.feedbackId === fb.id)
            .map((l) => {
              const wi = workItems.get(l.workItemId)
              return { workItem: { status: wi.status, sprintId: wi.sprintId } }
            })
        }
      },
      async update({ where, data }) {
        const fb = feedbacks.get(where.id)
        fb.status = data.status
        fb.closedAt = data.closedAt
        return fb
      }
    }
  }

  // 1. Dry-run 不落库
  const dry = await ensureBacklogFeedbackItemsRepaired(db, { dryRun: true, silent: true })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.repairedWorkItemCount, 2)
  assert.deepEqual(dry.repairedWorkItemCodes, ['REQ-001', 'REQ-002'])
  assert.deepEqual(dry.skippedActiveProgressCodes, ['REQ-003'])
  assert.equal(workItems.size, 6)
  assert.equal(settings.has(BACKLOG_FEEDBACK_REPAIR_KEY), false)

  // 2. 首次启动修复
  const first = await ensureBacklogFeedbackItemsRepaired(db, { silent: true })
  assert.equal(first.skipped, false)
  assert.equal(first.repairedWorkItemCount, 2)
  assert.deepEqual(first.repairedWorkItemCodes, ['REQ-001', 'REQ-002'])
  assert.deepEqual(first.affectedFeedbackIds, [11, 12])
  assert.equal(first.syncedFeedbackCount, 1, 'fb#12 应由 SCHEDULED 自动回退为 CONFIRMED，fb#11 保持 CONFIRMED')
  assert.equal(first.skippedActiveProgressCount, 1)
  assert.equal(workItems.has(1), false)
  assert.equal(workItems.has(2), false)
  assert.equal(workItems.has(3), true)
  assert.equal(workItems.has(4), true)
  assert.equal(workItems.has(5), true)
  assert.equal(workItems.has(6), true)
  assert.equal(feedbacks.get(11).status, 'CONFIRMED')
  assert.equal(feedbacks.get(12).status, 'CONFIRMED')
  assert.equal(links.some((l) => l.feedbackId === 11 || l.feedbackId === 12), false)
  assert.equal(settings.has(BACKLOG_FEEDBACK_REPAIR_KEY), true)
  assert.equal(fbLogs.filter((l) => l.action === 'RETURN_TO_FEEDBACK_POOL').length, 2)

  // 3. 第二次启动幂等跳过（即便后来人为再放入一条待办反馈也不误删）
  workItems.set(7, { id: 7, code: 'REQ-007', sprintId: null, status: 'UNSCHEDULED', createdFromFeedback: true })
  links.push({ feedbackId: 11, workItemId: 7 })
  const second = await ensureBacklogFeedbackItemsRepaired(db, { silent: true })
  assert.equal(second.skipped, true)
  assert.equal(second.reason, 'already_executed')
  assert.equal(workItems.has(7), true, '后续正常启动跳过一次性修复，避免干扰后续人工放入待办的数据')

  // 4. force: true 可显式重跑
  const forced = await ensureBacklogFeedbackItemsRepaired(db, { force: true, silent: true })
  assert.equal(forced.skipped, false)
  assert.equal(forced.repairedWorkItemCount, 1)
  assert.deepEqual(forced.repairedWorkItemCodes, ['REQ-007'])
  assert.equal(workItems.has(7), false)
})
