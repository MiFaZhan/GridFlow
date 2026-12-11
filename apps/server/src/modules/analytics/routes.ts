import type { FastifyInstance } from 'fastify'
import {
  CLOSED_STATUS_CODES,
  isClosedStatus,
  WORK_ITEM_STATUS_LIST,
  type WorkItemStatus
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { formatDateOnly } from '../../lib/formatters.js'
import type { Prisma } from '@prisma/client'

export async function analyticsRoutes(app: FastifyInstance) {
  app.get('/api/analytics/overview', { preHandler: [app.requirePermission('project:analytics:view')] }, async (request) => {
    const q = request.query as { sprintId?: string }
    const where: Prisma.WorkItemWhereInput = {}
    let selectedSprintId: number | null = null

    if (q.sprintId && q.sprintId !== 'all' && Number.isInteger(Number(q.sprintId))) {
      selectedSprintId = Number(q.sprintId)
      where.sprintId = selectedSprintId
    }

    const items = await prisma.workItem.findMany({
      where,
      include: {
        project: { select: { id: true, name: true, color: true, sortOrder: true } },
        owner: { select: { id: true, realName: true } }
      }
    })

    const total = items.length
    const released = items.filter((i) => i.status === 'RELEASED').length
    const completed = items.filter((i) => i.status !== 'RELEASED' && isClosedStatus(i.status)).length
    const pendingRelease = items.filter((i) => i.status === 'PENDING_RELEASE').length
    const inProgress = items.filter((i) => ['IN_PROGRESS', 'INTEGRATING'].includes(i.status)).length
    const notStarted = items.filter((i) => ['NOT_STARTED', 'UNSCHEDULED'].includes(i.status)).length
    const carriedOver = items.filter((i) => i.carryOverCount > 0).length
    const doneTotal = released + completed
    const completionRate = total > 0 ? Math.round((doneTotal / total) * 100) : 0
    const releaseRate = total > 0 ? Math.round((released / total) * 100) : 0

    // Status breakdown
    const statusCounts = new Map<WorkItemStatus, number>()
    for (const i of items) {
      statusCounts.set(i.status, (statusCounts.get(i.status) ?? 0) + 1)
    }
    const statusDistribution = WORK_ITEM_STATUS_LIST.map((m) => ({
      status: m.value,
      label: m.label,
      color: m.dotColor,
      count: statusCounts.get(m.value) ?? 0
    })).filter((s) => s.count > 0)

    // Project progress
    const projectMap = new Map<
      number,
      {
        projectId: number
        projectName: string
        color: string
        sortOrder: number
        total: number
        done: number
        released: number
        inProgress: number
        pending: number
      }
    >()
    for (const i of items) {
      if (!projectMap.has(i.projectId)) {
        projectMap.set(i.projectId, {
          projectId: i.projectId,
          projectName: i.project.name,
          color: i.project.color,
          sortOrder: i.project.sortOrder,
          total: 0,
          done: 0,
          released: 0,
          inProgress: 0,
          pending: 0
        })
      }
      const p = projectMap.get(i.projectId)!
      p.total++
      if (i.status === 'RELEASED') {
        p.released++
        p.done++
      } else if (i.status === 'COMPLETED') {
        p.done++
      } else if (i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING') {
        p.inProgress++
      } else {
        p.pending++
      }
    }
    const projectBreakdown = Array.from(projectMap.values()).sort(
      (a, b) => b.total - a.total || a.sortOrder - b.sortOrder
    )

    // Member workload
    const memberMap = new Map<
      string,
      {
        ownerId: number | null
        ownerName: string
        total: number
        released: number
        completed: number
        pendingRelease: number
        inProgress: number
        notStarted: number
      }
    >()
    for (const i of items) {
      const key = i.ownerId ? String(i.ownerId) : 'unassigned'
      if (!memberMap.has(key)) {
        memberMap.set(key, {
          ownerId: i.ownerId,
          ownerName: i.owner?.realName || '未分配',
          total: 0,
          released: 0,
          completed: 0,
          pendingRelease: 0,
          inProgress: 0,
          notStarted: 0
        })
      }
      const m = memberMap.get(key)!
      m.total++
      if (i.status === 'RELEASED') m.released++
      else if (i.status === 'COMPLETED') m.completed++
      else if (i.status === 'PENDING_RELEASE') m.pendingRelease++
      else if (i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING') m.inProgress++
      else m.notStarted++
    }
    const memberWorkload = Array.from(memberMap.values()).sort((a, b) => b.total - a.total)

    // Multi-sprint velocity trend (last 6 sprints ascending)
    const recentSprints = await prisma.sprint.findMany({
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      take: 6
    })
    const sprintIds = recentSprints.map((s) => s.id)
    const [sprintItemCounts, sprintCarryCounts] = await Promise.all([
      prisma.workItem.groupBy({
        by: ['sprintId', 'status'],
        where: { sprintId: { in: sprintIds } },
        _count: { _all: true }
      }),
      prisma.sprintCarryOverRecord.groupBy({
        by: ['fromSprintId'],
        where: { fromSprintId: { in: sprintIds } },
        _count: { _all: true }
      })
    ])

    const carryOutMap = new Map(sprintCarryCounts.map((c) => [c.fromSprintId, c._count._all]))
    const sprintTrend = recentSprints.reverse().map((s) => {
      const rows = sprintItemCounts.filter((r) => r.sprintId === s.id)
      const currentTotal = rows.reduce((sum, r) => sum + r._count._all, 0)
      const carriedOut = carryOutMap.get(s.id) ?? 0
      const done = rows
        .filter((r) => CLOSED_STATUS_CODES.includes(r.status))
        .reduce((sum, r) => sum + r._count._all, 0)
      const rel = rows
        .filter((r) => r.status === 'RELEASED')
        .reduce((sum, r) => sum + r._count._all, 0)

      return {
        sprintId: s.id,
        sprintName: s.name,
        period: `${formatDateOnly(s.startDate)} ~ ${formatDateOnly(s.endDate)}`,
        planned: currentTotal + carriedOut,
        done,
        released: rel,
        carriedOut
      }
    })

    return {
      selectedSprintId,
      kpi: {
        total,
        released,
        completed,
        pendingRelease,
        inProgress,
        notStarted,
        carriedOver,
        completionRate,
        releaseRate
      },
      statusDistribution,
      projectBreakdown,
      memberWorkload,
      sprintTrend
    }
  })
}
