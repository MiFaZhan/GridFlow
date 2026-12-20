// 仅显式运行。每个用例都在外层回滚，路由复用外层事务，不执行 DDL 或应用启动钩子。
import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { PrismaClient } from '@prisma/client'
import Fastify from 'fastify'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { sprintRoutes } from '../src/modules/sprints/routes.ts'
import { excelRoutes } from '../src/modules/excel/routes.ts'
import { workItemRoutes } from '../src/modules/work-items/routes.ts'
import { feedbackRoutes } from '../src/modules/feedback/routes.ts'
import { ensureBacklogFeedbackItemsRepaired } from '../src/modules/feedback/repair.ts'
import { registerDomainRoutes } from '../src/modules/assets/domains-routes.ts'

const url = new URL(process.env.DATABASE_URL)
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
assert.equal(url.pathname, '/proj_manager')
assert.notEqual(process.env.NODE_ENV, 'production')
const db = new PrismaClient({ datasourceUrl: url.href })
after(() => db.$disconnect())

function scenario(name, run) {
  test(name, async () => {
    const key = 'qa' + randomUUID().replaceAll('-', '').slice(0, 14)
    const rollback = new Error('rollback test fixtures')
    await db.$transaction(async tx => {
      const engines = await tx.$queryRaw`SELECT ENGINE AS engine FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`
      assert.ok(engines.length && engines.every(r => r.engine === 'InnoDB'))
      const user = await tx.user.create({
        data: { username: key, realName: key, passwordHash: 'test-only', isActive: false }
      })
      const app = Fastify()
      registerErrorHandler(app)
      const auth = async req => { req.user = { ...user, isSuperAdmin: true } }
      app.decorate('authenticate', auth)
      app.decorate('requirePermission', () => auth)
      app.decorate('requireAnyPermission', () => auth)
      const scoped = new Proxy(tx, {
        get(target, prop) {
          if (prop !== '$transaction') return target[prop]
          return fn => fn(tx)
        }
      })
      const request = async (method, path, payload, status = 200) => {
        const res = await app.inject({ method, url: '/api/' + path, payload })
        assert.equal(res.statusCode, status, method + ' ' + path + ' ' + res.statusCode + ' ' + (res.json().code ?? ''))
        return res.json()
      }
      try {
        await sprintRoutes(app, scoped)
        await workItemRoutes(app, scoped)
        await excelRoutes(app, scoped)
        await feedbackRoutes(app, scoped, async () => false)
        await app.register(async sub => registerDomainRoutes(sub, scoped), { prefix: '/api/assets' })
        const { id: projectId } = await tx.project.create({ data: { name: key } })
        const sprint = suffix => tx.sprint.create({ data: {
          name: key + suffix, startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14')
        } })
        const item = (code, data = {}) => tx.workItem.create({ data: {
          projectId, description: key, code: key + code, ...data
        } })
        const board = suffix => tx.customerFeedbackBoard.create({ data: {
          name: key + suffix, code: key + suffix, shareEnabled: true, shareToken: key + suffix
        } })
        const feedback = (boardId, seqNo, data = {}) => tx.customerFeedbackItem.create({ data: {
          boardId, seqNo, reportedAt: new Date(), content: key, ...data
        } })
        await run({ tx, request, key, projectId, sprint, item, board, feedback })
      } finally {
        await app.close()
      }
      throw rollback
    }, { timeout: 30000 }).catch(err => { if (err !== rollback) throw err })
    assert.equal(await db.user.count({ where: { username: key } }), 0)
  })
}

scenario('结转复核最新状态、缺失目标、已归档目标及重复请求', async ({ tx, sprint, item, request }) => {
  const a = await sprint('a'), b = await sprint('b')
  const first = await item('1', { sprintId: a.id, status: 'NOT_STARTED' })
  const second = await item('2', { sprintId: a.id, status: 'NOT_STARTED' })
  const path = 'sprints/' + a.id + '/carry-over'
  const input = { workItemIds: [first.id,second.id], targetSprintId: b.id }
  assert.equal((await request('GET', path + '-preview')).unfinishedItems.length, 2)
  await tx.workItem.update({ where: { id: first.id }, data: { status: 'COMPLETED' } })
  await request('POST', path, input, 409)
  await request('POST', path, { ...input, targetSprintId: 2147483647 }, 404)
  await tx.sprint.update({ where: { id: b.id }, data: { status: 'CLOSED' } })
  await request('POST', path, { ...input, workItemIds: [second.id] }, 409)
  assert.equal((await tx.sprint.findUnique({ where: { id: a.id } })).status, 'PLANNED')
  assert.equal(await tx.sprintCarryOverRecord.count({ where: { fromSprintId: a.id } }), 0)
  await tx.sprint.update({ where: { id: b.id }, data: { status: 'PLANNED' } })
  const selected = { ...input, workItemIds: [second.id] }
  assert.equal((await request('POST', path, selected)).movedCount, 1)
  await request('POST', path, selected, 409)
  const saved = await tx.workItem.findUnique({ where: { id: second.id } })
  assert.equal(saved.sprintId, b.id)
  assert.equal(saved.carryOverCount, 1)
  assert.equal(await tx.sprintCarryOverRecord.count({ where: { fromSprintId: a.id } }), 1)
})

scenario('日期倒置不创建迭代，空选仅归档，不能激活目标', async ({ tx, key, sprint, item, request }) => {
  const a = await sprint('a'), b = await sprint('b')
  const path = 'sprints/' + a.id + '/carry-over'
  const work = await item('1', { sprintId: a.id, status: 'NOT_STARTED' })
  await request('POST', path, {
    workItemIds: [work.id], newSprint: { name: key, startDate: '2026-12-02', endDate: '2026-12-01' }
  }, 400)
  const res = await request('POST', path, { workItemIds: [], targetSprintId: b.id })
  assert.equal(res.targetSprint, null)
  assert.equal((await tx.sprint.findUnique({ where: { id: b.id } })).status, 'PLANNED')
  assert.equal((await tx.sprint.findUnique({ where: { id: a.id } })).status, 'CLOSED')
})

scenario('批量创建保持输入顺序和变更日志', async ({ tx, projectId, request }) => {
  const row = { projectId, description: '一' }
  const path = 'work-items/batch-create'
  const { items } = await request('POST', path, { items: [row, { ...row, description: '二' }] }, 201)
  assert.deepEqual(items.map(i => i.description), ['一', '二'])
  assert.equal(items[1].sortOrder - items[0].sortOrder, 10)
  assert.equal(await tx.workItemLog.count({ where: { workItemId: { in: items.map(i => i.id) } } }), 2)
})

scenario('排期导入失败回滚项目、成员和迭代，重试无编号行不重复建单', async ({ tx, key, request }) => {
  const projectName = key + 'project', username = key + 'member'
  const row = { projectName, type: 'REQ', description: key, status: 'NOT_STARTED', priority: 'P1',
    ownerName: username, sprintSheetKey: 'a' }
  const payload = {
    members: [{ realName: username, username }],
    sprints: [{ sheetKey: 'a', name: key, startDate: '2026-10-01', endDate: '2026-10-12' }],
    items: [row], importId: randomUUID()
  }
  const path = 'excel/import/commit'
  await request('POST', path, { ...payload, items: [row, { ...row, sprintSheetKey: 'missing' }] }, 400)
  assert.equal(await tx.project.count({ where: { name: projectName } }), 0)
  assert.equal(await tx.user.count({ where: { username } }), 0)
  assert.equal(await tx.sprint.count({ where: { name: key } }), 0)
  const res = await request('POST', path, payload)
  assert.equal(res.summary.createdItems, 1)
  assert.equal(res.summary.createdMembers, 1)
  assert.ok(!('defaultMemberPassword' in res.summary))
  await request('POST', path, payload)
  await request('POST', path, { ...payload, conflictStrategy: 'overwrite' }, 409)
  assert.equal(await tx.workItem.count({ where: { project: { name: projectName } } }), 1)
  assert.equal(await tx.userRoleBinding.count({ where: { user: { username } } }), 1)
})

scenario('反馈拒绝跨本专题和版本，公开页过滤已有错链', async ({ tx, key, board, feedback, request }) => {
  const a = await board('a'), b = await board('b')
  const section = await tx.customerFeedbackSection.create({ data: { boardId: b.id, name: key } })
  const version = await tx.customerRelease.create({ data: {
    boardId: b.id, version: key, summary: key, releasedAt: new Date()
  } })
  const fa = await feedback(a.id, 1), fb = await feedback(b.id, 1)
  const base = 'feedback/items'
  await request('POST', base, { boardId: a.id, content: key, sectionId: section.id }, 409)
  await request('POST', base + '/batch-create', { boardId: a.id, items: [{ content: key }], sectionId: section.id }, 409)
  await request('PATCH', base + '/' + fa.id, { releaseId: version.id }, 409)
  await request('POST', base + '/batch-update', { ids: [fb.id, fa.id], data: { sectionId: section.id } }, 409)
  await request('POST', 'feedback/boards/' + b.id + '/releases', {
    version: 'next', summary: key, feedbackItemIds: [fb.id, fa.id]
  }, 409)
  await request('PATCH', 'feedback/releases/' + version.id, { feedbackItemIds: [fa.id] }, 409)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb.id } })).sectionId, null)
  await request('PATCH', base + '/' + fb.id, { sectionId: section.id, releaseId: version.id })
  await tx.customerFeedbackItem.update({ where: { id: fa.id }, data: { sectionId: section.id, releaseId: version.id } })
  const aView = await request('GET', 'public/feedback/' + a.shareToken)
  assert.equal(aView.items[0].sectionName, null)
  assert.equal(aView.items[0].releaseVersion, null)
  const bView = await request('GET', 'public/feedback/' + b.shareToken)
  assert.deepEqual(bView.releases[0].items.map(i => i.id), [fb.id])
  await request('PATCH', base + '/' + fb.id, { sectionId: null, releaseId: null })
})

scenario('单改、批改、迭代退回和导入覆盖同步反馈并返回最新状态', async ({ tx, key, sprint, item, board, feedback, request }) => {
  const a = await sprint('a'), b = await board('b')
  const work = await item('1', { status: 'UNSCHEDULED' })
  const fb = await feedback(b.id, 1, { status: 'CONFIRMED', workItemLinks: { create: { workItemId: work.id } } })
  const status = async () => (await tx.customerFeedbackItem.findUnique({ where: { id: fb.id } })).status
  const single = await request('PATCH', 'work-items/' + work.id, { sprintId: a.id })
  assert.equal(single.item.feedbackRefs[0].status, 'SCHEDULED')
  const batch = await request('POST', 'work-items/batch-update', { ids: [work.id], data: { status: 'IN_PROGRESS' } })
  assert.equal(batch.items[0].feedbackRefs[0].status, 'IN_PROGRESS')
  await request('PATCH', 'work-items/' + work.id, { status: 'NOT_STARTED' })
  await request('DELETE', 'sprints/' + a.id + '?workItemAction=unschedule')
  assert.equal(await status(), 'CONFIRMED')
  const payload = { members: [], sprints: [], items: [{
    code: work.code, projectName: key, type: 'REQ', description: key, status: 'COMPLETED', priority: 'P1'
  }] }
  const skip = await request('POST', 'excel/import/commit', payload)
  assert.equal(skip.summary.skippedItems, 1)
  assert.ok(!('defaultMemberPassword' in skip.summary))
  assert.equal(await status(), 'CONFIRMED')
  await request('POST', 'excel/import/commit', { ...payload, conflictStrategy: 'overwrite' })
  assert.equal(await status(), 'COMPLETED')
  assert.equal(await tx.customerFeedbackLog.count({ where: { feedbackId: fb.id, action: 'AUTO_SYNC_STATUS' } }), 5)
})

scenario('删除需求后按剩余关联重算，保护终态、关闭联动和最后一条解绑', async ({ tx, sprint, item, board, feedback, request }) => {
  const b = await board('b')
  for (const mode of ['single', 'batch', 'sprint']) {
    const a = await sprint(mode)
    const work = await item(mode, { sprintId: a.id, status: 'IN_PROGRESS' })
    const other = await item(mode + '2')
    const links = { create: [{ workItemId: work.id }, { workItemId: other.id }] }
    const cases = [['IN_PROGRESS', true], ['DEFERRED', true], ['REJECTED', true], ['RELEASED', true], ['SCHEDULED', false]]
    const offset = { single: 0, batch: 10, sprint: 20 }[mode]
    const ids = []
    for (const [status, autoSyncStatus] of cases) {
      const row = await feedback(b.id, offset + ids.length + 1, { status, autoSyncStatus, workItemLinks: links })
      ids.push(row.id)
    }
    if (mode === 'single') await request('DELETE', 'work-items/' + work.id)
    if (mode === 'batch') await request('POST', 'work-items/batch-delete', { ids: [work.id] })
    if (mode === 'sprint') await request('DELETE', 'sprints/' + a.id + '?workItemAction=delete_items')
    const rows = await tx.customerFeedbackItem.findMany({ where: { id: { in: ids } }, orderBy: { seqNo: 'asc' } })
    assert.deepEqual(rows.map(i => i.status), ['CONFIRMED', 'DEFERRED', 'REJECTED', 'RELEASED', 'SCHEDULED'])
    await request('DELETE', 'work-items/' + other.id)
    assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: ids[0] } })).status, 'CONFIRMED')
  }
  // 仅关联一条进行中需求时，删除该唯一需求应自动回退至 CONFIRMED
  const soloSprint = await sprint('solo')
  const soloWork = await item('solo', { sprintId: soloSprint.id, status: 'IN_PROGRESS' })
  const soloFb = await feedback(b.id, 99, {
    status: 'IN_PROGRESS',
    autoSyncStatus: true,
    workItemLinks: { create: [{ workItemId: soloWork.id }] }
  })
  await request('DELETE', 'work-items/' + soloWork.id)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: soloFb.id } })).status, 'CONFIRMED')
})

scenario('反馈批量导入单事务原子回滚并支持 importId 幂等重试', async ({ tx, key, board, request }) => {
  const existing = await board('dup')
  const newName = key + 'batchNew'
  await request('POST', 'feedback/import/tencent-docs/commit', {
    importId: randomUUID(),
    boards: [
      { mode: 'create', boardName: newName, conflictStrategy: 'skip', items: [], releases: [] },
      { mode: 'create', boardName: existing.name, conflictStrategy: 'skip', items: [], releases: [] }
    ]
  }, 409)
  assert.equal(await tx.customerFeedbackBoard.count({ where: { name: newName } }), 0)

  const okPayload = {
    importId: randomUUID(),
    boards: [{
      mode: 'create',
      boardName: newName,
      conflictStrategy: 'skip',
      items: [{
        sectionName: '默认', moduleName: '模块', reporterName: '客户',
        content: key + '反馈条目', reportedAt: '2026-12-10',
        type: 'REQ', priority: 'P1', status: 'PENDING'
      }],
      releases: []
    }]
  }
  const first = await request('POST', 'feedback/import/tencent-docs/commit', okPayload)
  assert.equal(first.totalBoardsCreated, 1)
  assert.equal(first.totalItemsCreated, 1)
  const replay = await request('POST', 'feedback/import/tencent-docs/commit', okPayload)
  assert.equal(replay.totalBoardsCreated, 1)
  assert.equal(await tx.customerFeedbackBoard.count({ where: { name: newName } }), 1)
})

scenario('域名支持关联多个项目、按任意关联项目筛选、清空与删除项目级联保留其余关联', async ({ tx, key, projectId, request }) => {
  const p2 = await tx.project.create({ data: { name: key + 'p2', sortOrder: 20 } })
  const p3 = await tx.project.create({ data: { name: key + 'p3', sortOrder: 30 } })
  const domainName = `${key}.example.com`

  const created = await request('POST', 'assets/domains', {
    domainName,
    projectIds: [projectId, p2.id]
  })
  assert.ok(created.id > 0)

  const byP1 = await request('GET', `assets/domains?projectId=${projectId}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(byP1.items.length, 1)
  assert.deepEqual(byP1.items[0].projectIds, [projectId, p2.id])
  assert.deepEqual(byP1.items[0].projects.map(p => p.id), [projectId, p2.id])

  const byP2 = await request('GET', `assets/domains?projectId=${p2.id}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(byP2.items.length, 1)
  assert.equal(byP2.items[0].id, created.id)

  const byP3 = await request('GET', `assets/domains?projectId=${p3.id}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(byP3.items.length, 0)

  const byProjectKeyword = await request('GET', `assets/domains?keyword=${encodeURIComponent(p2.name)}`)
  assert.ok(byProjectKeyword.items.some(d => d.id === created.id))

  await request('PATCH', `assets/domains/${created.id}`, { projectIds: [p2.id, p3.id] })
  const afterPatchP1 = await request('GET', `assets/domains?projectId=${projectId}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterPatchP1.items.length, 0)
  const afterPatchP3 = await request('GET', `assets/domains?projectId=${p3.id}&keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterPatchP3.items.length, 1)
  assert.deepEqual(afterPatchP3.items[0].projectIds, [p2.id, p3.id])

  // 删除其中一个关联项目后，级联清理该关联并保留剩余项目关联
  await tx.project.delete({ where: { id: p2.id } })
  const afterDeleteP2 = await request('GET', `assets/domains?keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterDeleteP2.items.length, 1)
  assert.deepEqual(afterDeleteP2.items[0].projectIds, [p3.id])
  assert.equal(afterDeleteP2.items[0].projectId, p3.id)

  // 清空关联项目
  await request('PATCH', `assets/domains/${created.id}`, { projectIds: [] })
  const afterClear = await request('GET', `assets/domains?keyword=${encodeURIComponent(domainName)}`)
  assert.equal(afterClear.items.length, 1)
  assert.deepEqual(afterClear.items[0].projectIds, [])
  assert.equal(afterClear.items[0].projectId, null)
  assert.equal(afterClear.items[0].project, null)
})

scenario('客户反馈转入迭代后可退回客户反馈池，且启动修复脚本能安全清理待办池中的历史反馈需求', async ({ tx, key, projectId, sprint, item, board, feedback, request }) => {
  const sp = await sprint('cur')
  const b = await board('fb')
  const fb1 = await feedback(b.id, 1, { status: 'CONFIRMED' })
  const fb2 = await feedback(b.id, 2, { status: 'CONFIRMED' })
  const fb3 = await feedback(b.id, 3, { status: 'CONFIRMED' })

  // 1. 客户反馈转入当前迭代，然后通过退回接口退回客户反馈池
  const converted = await request('POST', `feedback/items/${fb1.id}/convert`, {
    tasks: [{ projectId, type: 'REQ', description: key + 'fb1', priority: 'P1', sprintId: sp.id }]
  }, 201)
  const wi1 = converted.workItems[0]
  assert.equal(wi1.createdFromFeedback, true)
  assert.equal(converted.feedback.status, 'SCHEDULED')

  const returned1 = await request('POST', 'work-items/return-to-feedback', { ids: [wi1.id] })
  assert.deepEqual(returned1.deletedWorkItemIds, [wi1.id])
  assert.deepEqual(returned1.affectedFeedbackIds, [fb1.id])
  assert.equal(await tx.workItem.findUnique({ where: { id: wi1.id } }), null)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb1.id } })).status, 'CONFIRMED')
  assert.equal(await tx.feedbackWorkItemLink.count({ where: { feedbackId: fb1.id } }), 0)

  // 2. 标准产品需求手动关联客户反馈，退回客户反馈池时保留原研发需求仅解除关联
  const stdWork = await item('std', { sprintId: sp.id, status: 'NOT_STARTED' })
  await request('POST', `feedback/items/${fb2.id}/links`, { workItemId: stdWork.id })
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb2.id } })).status, 'SCHEDULED')
  const returned2 = await request('POST', 'work-items/return-to-feedback', { ids: [stdWork.id] })
  assert.deepEqual(returned2.deletedWorkItemIds, [])
  assert.deepEqual(returned2.unlinkedWorkItemIds, [stdWork.id])
  assert.notEqual(await tx.workItem.findUnique({ where: { id: stdWork.id } }), null)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb2.id } })).status, 'CONFIRMED')

  // 3. 模拟生产环境历史脏数据：客户反馈转入迭代后又被退回产品待办池（sprintId=null, UNSCHEDULED）
  const converted3 = await request('POST', `feedback/items/${fb3.id}/convert`, {
    tasks: [{ projectId, type: 'REQ', description: key + 'fb3', priority: 'P1', sprintId: sp.id }]
  }, 201)
  const wi3 = converted3.workItems[0]
  await request('PATCH', `work-items/${wi3.id}`, { sprintId: null })
  assert.equal((await tx.workItem.findUnique({ where: { id: wi3.id } })).status, 'UNSCHEDULED')
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb3.id } })).status, 'CONFIRMED')
  // 纯产品待办不受影响
  const pureBacklog = await item('pure', { sprintId: null, status: 'UNSCHEDULED' })

  const scoped = new Proxy(tx, {
    get(target, prop) {
      if (prop !== '$transaction') return target[prop]
      return fn => fn(tx)
    }
  })
  const repairRes = await ensureBacklogFeedbackItemsRepaired(scoped, { force: true, silent: true })
  assert.ok(repairRes.repairedWorkItemCodes.includes(wi3.code))
  assert.equal(await tx.workItem.findUnique({ where: { id: wi3.id } }), null)
  assert.notEqual(await tx.workItem.findUnique({ where: { id: pureBacklog.id } }), null)
  assert.equal(await tx.feedbackWorkItemLink.count({ where: { feedbackId: fb3.id } }), 0)
  assert.equal((await tx.customerFeedbackItem.findUnique({ where: { id: fb3.id } })).status, 'CONFIRMED')
})
