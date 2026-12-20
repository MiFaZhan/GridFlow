import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import {
  canUseAdminWorkbench,
  MEMBER_DEFAULT_PERMISSIONS,
  OPS_DEFAULT_PERMISSIONS,
  PM_DEFAULT_PERMISSIONS,
  resolveDefaultWorkbenchMode,
  VIEWER_DEFAULT_PERMISSIONS
} from '@proj-manager/shared'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { markUserLoggedInToday } from '../src/lib/login-session.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import {
  sortAssetAlerts,
  sortMyWorkItems,
  sortRiskWorkItems,
  workbenchRoutes
} from '../src/modules/workbench/routes.ts'

test('工作台管理员视角仅对管理员开放，研发视角对管理员与非管理员均开放，且排序正确', async t => {
  assert.equal(canUseAdminWorkbench({ isSuperAdmin: true, permissions: [] }), true)
  assert.equal(resolveDefaultWorkbenchMode({ isSuperAdmin: true, permissions: [] }), 'admin')

  // 非管理员（即使具备 PM / OPS / 研发 / 访客等业务权限）均不可进入管理员视角，统一落研发视角
  for (const perms of [
    PM_DEFAULT_PERMISSIONS,
    OPS_DEFAULT_PERMISSIONS,
    MEMBER_DEFAULT_PERMISSIONS,
    VIEWER_DEFAULT_PERMISSIONS
  ]) {
    assert.equal(canUseAdminWorkbench({ isSuperAdmin: false, permissions: perms }), false)
    assert.equal(resolveDefaultWorkbenchMode({ isSuperAdmin: false, permissions: perms }), 'member')
  }

  const baseItem = (id, overrides = {}) => ({
    id,
    code: `REQ-${id}`,
    projectId: 1,
    moduleName: '',
    type: 'REQ',
    description: `item-${id}`,
    priority: 'P1',
    ownerId: 1,
    sprintId: 10,
    status: 'NOT_STARTED',
    carryOverCount: 0,
    remark: null,
    sortOrder: id,
    releaseVersion: null,
    releasedAt: null,
    createdById: 1,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  })

  const sortedMine = sortMyWorkItems(
    [
      baseItem(1, { sprintId: null, priority: 'P0', type: 'BUG' }),
      baseItem(2, { sprintId: 10, priority: 'P1', status: 'NOT_STARTED' }),
      baseItem(3, { sprintId: 10, priority: 'P0', type: 'REQ', status: 'IN_PROGRESS' }),
      baseItem(4, { sprintId: 10, priority: 'P0', type: 'BUG', status: 'NOT_STARTED' }),
      baseItem(5, { sprintId: 10, priority: 'P1', carryOverCount: 2, status: 'IN_PROGRESS' })
    ],
    10
  )
  assert.deepEqual(sortedMine.map(i => i.id), [4, 3, 5, 2, 1])

  const sortedRisk = sortRiskWorkItems([
    baseItem(1, { priority: 'P1', carryOverCount: 1 }),
    baseItem(2, { priority: 'P1', carryOverCount: 3 }),
    baseItem(3, { priority: 'P0', carryOverCount: 0 })
  ])
  assert.deepEqual(sortedRisk.map(i => i.id), [3, 2, 1])

  const sortedAlerts = sortAssetAlerts([
    { kind: 'domain', id: 1, title: 'b.com', subtitle: '', expireAt: null, daysLeft: 18, urgency: 'URGENT', routePath: '/assets/domains' },
    { kind: 'server', id: 2, title: 'srv-a', subtitle: '', expireAt: null, daysLeft: -3, urgency: 'EXPIRED', routePath: '/assets/servers' },
    { kind: 'miniProgram', id: 3, title: 'mini-c', subtitle: '', expireAt: null, daysLeft: 5, urgency: 'EXPIRING', routePath: '/assets/miniprograms' }
  ])
  assert.deepEqual(sortedAlerts.map(a => a.id), [2, 3, 1])

  // 未授权用户无法访问 /api/workbench/overview，无业务权限登录用户返回空模块集合
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  markUserLoggedInToday(99)
  await registerAuthPlugin(app, async () => ({
    id: 99,
    username: 'minimal',
    realName: '最小权限用户',
    role: 'MEMBER',
    isSuperAdmin: false,
    isActive: true,
    roles: [],
    permissions: []
  }))
  await workbenchRoutes(app)

  const unauth = await app.inject({ method: 'GET', url: '/api/workbench/overview' })
  assert.equal(unauth.statusCode, 401)

  const token = app.jwt.sign({ id: 99 })
  const minimal = await app.inject({
    method: 'GET',
    url: '/api/workbench/overview',
    headers: { authorization: `Bearer ${token}` }
  })
  assert.equal(minimal.statusCode, 200)
  const body = minimal.json()
  assert.equal(body.capabilities.canUseAdminView, false)
  assert.equal(body.capabilities.defaultMode, 'member')
  assert.equal(body.sprint, null)
  assert.equal(body.workItems, null)
  assert.equal(body.feedback, null)
  assert.equal(body.assets, null)
  assert.equal(body.devops, null)
  assert.deepEqual(body.activities, [])
})
