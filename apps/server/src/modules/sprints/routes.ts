import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  isClosedStatus,
  UNFINISHED_STATUSES,
  type SprintDeleteWorkItemAction,
  type SprintDTO,
  type SprintStatsDTO,
  type SprintStatus,
  type SprintSummaryDTO
} from '@proj-manager/shared'
import { WORK_ITEM_READ_PERMISSIONS } from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { removeSprint } from './remove.js'
import { carryOver, carryOverSchema } from './carry-over.js'
import { formatDateOnly, formatWorkItem, WORK_ITEM_INCLUDE } from '../../lib/formatters.js'

const VALID_SPRINT_STATUSES = new Set<SprintStatus>(['PLANNED', 'ACTIVE', 'CLOSED'])
const SPRINT_STATUS_SORT_WEIGHT: Record<SprintStatus, number> = {
  ACTIVE: 0,
  PLANNED: 1,
  CLOSED: 2
}

const deleteActionSchema = z.enum(['block', 'unschedule', 'delete_items']).default('block')

function parseSprintStatuses(raw?: string): SprintStatus[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is SprintStatus => VALID_SPRINT_STATUSES.has(s as SprintStatus))
}

function emptySprintStats(carriedOut = 0): SprintStatsDTO {
  return {
    total: 0,
    completed: 0,
    released: 0,
    pendingRelease: 0,
    inProgress: 0,
    notStarted: 0,
    carriedOut,
    carriedIn: 0,
    done: 0,
    completionRate: 0,
    releaseRate: 0,
    projectCount: 0,
    ownerCount: 0
  }
}

const createSprintSchema = z.object({
  name: z.string().trim().min(1, '请输入迭代名称').max(100),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '开始日期格式应为 YYYY-MM-DD'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '结束日期格式应为 YYYY-MM-DD'),
  status: z.enum(['PLANNED', 'ACTIVE', 'CLOSED']).default('PLANNED'),
  goal: z.string().trim().max(500).nullable().optional()
})

const updateSprintSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['PLANNED', 'ACTIVE', 'CLOSED']).optional(),
  goal: z.string().trim().max(500).nullable().optional()
})

function suggestNextSprint(source: { name: string; endDate: Date }) {
  const nextStart = dayjs(source.endDate).add(1, 'day')
  const nextEnd = nextStart.add(13, 'day')

  let nextName = `${nextStart.format('YYYY-MM')} Sprint-1`
  const match = source.name.match(/^(\d{4}-\d{2})\s*Sprint-(\d+)$/i)
  if (match) {
    const [, ym, numStr] = match
    const num = Number(numStr)
    if (ym === nextStart.format('YYYY-MM') && num === 1) {
      nextName = `${ym} Sprint-2`
    } else if (nextStart.date() > 14 && ym === nextStart.format('YYYY-MM')) {
      nextName = `${ym} Sprint-${num + 1}`
    } else {
      nextName = `${nextStart.format('YYYY-MM')} Sprint-1`
    }
  } else {
    nextName = `${nextStart.format('YYYY-MM')} Sprint-${nextStart.date() <= 14 ? 1 : 2}`
  }

  return {
    name: nextName,
    startDate: nextStart.format('YYYY-MM-DD'),
    endDate: nextEnd.format('YYYY-MM-DD')
  }
}

export async function sprintRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  app.get('/api/sprints', { preHandler: [app.authenticate] }, async (request) => {
    const q = request.query as {
      keyword?: string
      status?: string
      statuses?: string
      year?: string
      sortBy?: string
      sortDir?: string
      page?: string
      pageSize?: string
      includeSummary?: string
    }

    const allSprints = await prisma.sprint.findMany({
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }]
    })

    const yearSet = new Set<string>()
    for (const s of allSprints) {
      const sy = formatDateOnly(s.startDate).slice(0, 4)
      const ey = formatDateOnly(s.endDate).slice(0, 4)
      if (sy) yearSet.add(sy)
      if (ey) yearSet.add(ey)
    }
    const years = Array.from(yearSet).sort((a, b) => b.localeCompare(a))

    const filterStatuses = parseSprintStatuses(q.statuses || q.status)
    const statusSet = new Set<SprintStatus>(filterStatuses)
    const kw = q.keyword?.trim().toLowerCase() || ''
    const filterYear = q.year && /^\d{4}$/.test(q.year) ? q.year : ''

    const matchedSprints = allSprints.filter((s) => {
      if (statusSet.size > 0 && !statusSet.has(s.status)) return false
      if (filterYear) {
        const startStr = formatDateOnly(s.startDate)
        const endStr = formatDateOnly(s.endDate)
        if (!startStr.startsWith(filterYear) && !endStr.startsWith(filterYear)) return false
      }
      if (kw) {
        const nameHit = s.name.toLowerCase().includes(kw)
        const goalHit = (s.goal || '').toLowerCase().includes(kw)
        if (!nameHit && !goalHit) return false
      }
      return true
    })

    const matchedIds = matchedSprints.map((s) => s.id)
    const statsMap = new Map<number, SprintStatsDTO>()
    const projectSets = new Map<number, Set<number>>()
    const ownerSets = new Map<number, Set<number>>()

    if (matchedIds.length > 0) {
      const [workItems, carriedCounts] = await Promise.all([
        prisma.workItem.findMany({
          where: { sprintId: { in: matchedIds } },
          select: {
            sprintId: true,
            status: true,
            projectId: true,
            ownerId: true,
            carryOverCount: true
          }
        }),
        prisma.sprintCarryOverRecord.groupBy({
          by: ['fromSprintId'],
          where: { fromSprintId: { in: matchedIds } },
          _count: { _all: true }
        })
      ])

      const carriedMap = new Map<number, number>()
      for (const row of carriedCounts) {
        carriedMap.set(row.fromSprintId, row._count._all)
      }

      for (const id of matchedIds) {
        statsMap.set(id, emptySprintStats(carriedMap.get(id) ?? 0))
        projectSets.set(id, new Set())
        ownerSets.set(id, new Set())
      }

      for (const item of workItems) {
        if (!item.sprintId) continue
        const stat = statsMap.get(item.sprintId)
        if (!stat) continue
        stat.total += 1
        if (item.status === 'RELEASED') stat.released += 1
        else if (isClosedStatus(item.status)) stat.completed += 1
        else if (item.status === 'PENDING_RELEASE') stat.pendingRelease += 1
        else if (item.status === 'IN_PROGRESS' || item.status === 'INTEGRATING') stat.inProgress += 1
        else stat.notStarted += 1

        if (item.carryOverCount > 0) stat.carriedIn += 1
        projectSets.get(item.sprintId)?.add(item.projectId)
        if (item.ownerId !== null) ownerSets.get(item.sprintId)?.add(item.ownerId)
      }

      for (const id of matchedIds) {
        const stat = statsMap.get(id)!
        stat.done = stat.completed + stat.released
        stat.completionRate = stat.total > 0 ? Math.round((stat.done / stat.total) * 100) : 0
        stat.releaseRate = stat.total > 0 ? Math.round((stat.released / stat.total) * 100) : 0
        stat.projectCount = projectSets.get(id)?.size ?? 0
        stat.ownerCount = ownerSets.get(id)?.size ?? 0
      }
    }

    const enriched: SprintDTO[] = matchedSprints.map((s) => ({
      id: s.id,
      name: s.name,
      startDate: formatDateOnly(s.startDate),
      endDate: formatDateOnly(s.endDate),
      status: s.status,
      goal: s.goal,
      closedAt: s.closedAt ? s.closedAt.toISOString() : null,
      createdAt: s.createdAt.toISOString(),
      stats: statsMap.get(s.id) ?? emptySprintStats()
    }))

    const sortBy = q.sortBy || 'startDate'
    const dir = q.sortDir === 'asc' ? 1 : -1

    enriched.sort((a, b) => {
      let cmp = 0
      if (sortBy === 'name') {
        cmp = a.name.localeCompare(b.name, 'zh-CN') * dir
      } else if (sortBy === 'status') {
        cmp = (SPRINT_STATUS_SORT_WEIGHT[a.status] - SPRINT_STATUS_SORT_WEIGHT[b.status]) * dir
      } else if (sortBy === 'total') {
        cmp = ((a.stats?.total ?? 0) - (b.stats?.total ?? 0)) * dir
      } else if (sortBy === 'completionRate') {
        cmp = ((a.stats?.completionRate ?? 0) - (b.stats?.completionRate ?? 0)) * dir
      } else if (sortBy === 'createdAt') {
        cmp = a.createdAt.localeCompare(b.createdAt) * dir
      } else {
        cmp = a.startDate.localeCompare(b.startDate) * dir
      }
      if (cmp !== 0) return cmp
      return b.startDate.localeCompare(a.startDate) || b.id - a.id
    })

    const isPaged =
      q.page !== undefined || q.pageSize !== undefined || q.includeSummary === 'true'

    if (!isPaged) {
      return { items: enriched }
    }

    const summary: SprintSummaryDTO = {
      totalSprints: enriched.length,
      plannedSprints: 0,
      activeSprints: 0,
      closedSprints: 0,
      totalItems: 0,
      releasedItems: 0,
      completedItems: 0,
      pendingReleaseItems: 0,
      inProgressItems: 0,
      notStartedItems: 0,
      carriedOutItems: 0,
      completionRate: 0,
      releaseRate: 0
    }

    for (const sp of enriched) {
      if (sp.status === 'PLANNED') summary.plannedSprints += 1
      else if (sp.status === 'ACTIVE') summary.activeSprints += 1
      else if (sp.status === 'CLOSED') summary.closedSprints += 1

      const st = sp.stats
      if (st) {
        summary.totalItems += st.total
        summary.releasedItems += st.released
        summary.completedItems += st.completed
        summary.pendingReleaseItems += st.pendingRelease
        summary.inProgressItems += st.inProgress
        summary.notStartedItems += st.notStarted
        summary.carriedOutItems += st.carriedOut
      }
    }

    const totalDone = summary.releasedItems + summary.completedItems
    summary.completionRate =
      summary.totalItems > 0 ? Math.round((totalDone / summary.totalItems) * 100) : 0
    summary.releaseRate =
      summary.totalItems > 0 ? Math.round((summary.releasedItems / summary.totalItems) * 100) : 0

    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 10))
    const total = enriched.length
    const totalPages = Math.max(1, Math.ceil(total / pageSize))
    const page = Math.min(totalPages, Math.max(1, Number(q.page) || 1))
    const start = (page - 1) * pageSize
    const pagedItems = enriched.slice(start, start + pageSize)

    return {
      items: pagedItems,
      pagination: {
        page,
        pageSize,
        total,
        totalPages
      },
      summary,
      facets: {
        years
      }
    }
  })

  app.post('/api/sprints', { preHandler: [app.requirePermission('sprint:manage')] }, async (request, reply) => {
    const parsed = createSprintSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    if (parsed.data.endDate < parsed.data.startDate) {
      return reply.code(400).send({ message: '结束日期不能早于开始日期' })
    }

    const exists = await prisma.sprint.findUnique({ where: { name: parsed.data.name } })
    if (exists) {
      return reply.code(409).send({ message: `迭代「${parsed.data.name}」已存在` })
    }

    const sprint = await prisma.sprint.create({
      data: {
        name: parsed.data.name,
        startDate: new Date(parsed.data.startDate),
        endDate: new Date(parsed.data.endDate),
        status: parsed.data.status,
        goal: parsed.data.goal || null,
        closedAt: parsed.data.status === 'CLOSED' ? new Date() : null
      }
    })

    return reply.code(201).send({
      sprint: {
        id: sprint.id,
        name: sprint.name,
        startDate: formatDateOnly(sprint.startDate),
        endDate: formatDateOnly(sprint.endDate),
        status: sprint.status,
        goal: sprint.goal,
        closedAt: sprint.closedAt ? sprint.closedAt.toISOString() : null,
        createdAt: sprint.createdAt.toISOString()
      }
    })
  })

  app.patch('/api/sprints/:id', { preHandler: [app.requirePermission('sprint:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效迭代 ID' })

    const parsed = updateSprintSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.sprint.findUnique({ where: { id } })
    if (!existing) {
      return reply.code(404).send({ message: '迭代不存在' })
    }

    const nextStartDate = parsed.data.startDate ?? formatDateOnly(existing.startDate)
    const nextEndDate = parsed.data.endDate ?? formatDateOnly(existing.endDate)
    if (nextEndDate < nextStartDate) {
      return reply.code(400).send({ message: '结束日期不能早于开始日期' })
    }

    if (parsed.data.name) {
      const dup = await prisma.sprint.findFirst({
        where: { name: parsed.data.name, id: { not: id } }
      })
      if (dup) return reply.code(409).send({ message: `迭代名称「${parsed.data.name}」已存在` })
    }

    const nextClosedAt =
      parsed.data.status !== undefined
        ? parsed.data.status === 'CLOSED'
          ? existing.status === 'CLOSED'
            ? (existing.closedAt ?? new Date())
            : new Date()
          : null
        : undefined

    const sprint = await prisma.sprint.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.startDate !== undefined ? { startDate: new Date(parsed.data.startDate) } : {}),
        ...(parsed.data.endDate !== undefined ? { endDate: new Date(parsed.data.endDate) } : {}),
        ...(parsed.data.goal !== undefined ? { goal: parsed.data.goal || null } : {}),
        ...(parsed.data.status !== undefined
          ? {
              status: parsed.data.status,
              closedAt: nextClosedAt
            }
          : {})
      }
    })

    return {
      sprint: {
        id: sprint.id,
        name: sprint.name,
        startDate: formatDateOnly(sprint.startDate),
        endDate: formatDateOnly(sprint.endDate),
        status: sprint.status,
        goal: sprint.goal,
        closedAt: sprint.closedAt ? sprint.closedAt.toISOString() : null,
        createdAt: sprint.createdAt.toISOString()
      }
    }
  })

  app.delete('/api/sprints/:id', { preHandler: [app.requirePermission('sprint:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效迭代 ID' })

    const rawAction = (request.query as { workItemAction?: string }).workItemAction
    const parsedAction = deleteActionSchema.safeParse(rawAction)
    if (!parsedAction.success) {
      return reply.code(400).send({ message: '无效的关联需求处理方式' })
    }
    const workItemAction: SprintDeleteWorkItemAction = parsedAction.data

    const { sprint, itemCount } = await prisma.$transaction(tx =>
      removeSprint(tx, id, workItemAction, request.user)
    )

    const message =
      itemCount === 0
        ? `迭代「${sprint.name}」已删除`
        : workItemAction === 'delete_items'
          ? `迭代「${sprint.name}」及旗下 ${itemCount} 条需求已删除`
          : `迭代「${sprint.name}」已删除，${itemCount} 条需求已退回产品待办`

    return {
      message,
      affectedWorkItems: itemCount,
      workItemAction
    }
  })

  app.get(
    '/api/sprints/:id/carry-over-preview',
    { preHandler: [app.requirePermission('sprint:manage')] },
    async (request, reply) => {
      const id = Number((request.params as { id: string }).id)
      if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效迭代 ID' })

      const sprint = await prisma.sprint.findUnique({ where: { id } })
      if (!sprint) return reply.code(404).send({ message: '迭代不存在' })

      const unfinishedItems = await prisma.workItem.findMany({
        where: {
          sprintId: id,
          status: { in: UNFINISHED_STATUSES }
        },
        include: WORK_ITEM_INCLUDE,
        orderBy: [{ project: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }]
      })

      const candidateSprints = await prisma.sprint.findMany({
        where: {
          id: { not: id },
          status: { in: ['PLANNED', 'ACTIVE'] }
        },
        orderBy: [{ startDate: 'asc' }]
      })

      return {
        sourceSprint: {
          id: sprint.id,
          name: sprint.name,
          startDate: formatDateOnly(sprint.startDate),
          endDate: formatDateOnly(sprint.endDate),
          status: sprint.status
        },
        unfinishedItems: unfinishedItems.map(formatWorkItem),
        candidateSprints: candidateSprints.map((s) => ({
          id: s.id,
          name: s.name,
          startDate: formatDateOnly(s.startDate),
          endDate: formatDateOnly(s.endDate),
          status: s.status
        })),
        suggestedNextSprint: suggestNextSprint(sprint)
      }
    }
  )

  app.post(
    '/api/sprints/:id/carry-over',
    { preHandler: [app.requirePermission('sprint:manage')] },
    async (request, reply) => {
      const sourceSprintId = Number((request.params as { id: string }).id)
      if (!Number.isInteger(sourceSprintId)) return reply.code(400).send({ message: '无效迭代 ID' })

      const parsed = carryOverSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      return prisma.$transaction(tx => carryOver(tx, sourceSprintId, parsed.data, request.user.id))
    }
  )

  app.get(
    '/api/sprints/:id/carry-over-records',
    { preHandler: [app.requireAnyPermission(WORK_ITEM_READ_PERMISSIONS, '项目管理')] },
    async (request, reply) => {
      const id = Number((request.params as { id: string }).id)
      if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效迭代 ID' })

      const records = await prisma.sprintCarryOverRecord.findMany({
        where: { fromSprintId: id },
        include: {
          workItem: {
            select: {
              id: true,
              code: true,
              description: true,
              project: { select: { name: true } }
            }
          },
          fromSprint: { select: { name: true } },
          toSprint: { select: { name: true } },
          operator: { select: { realName: true } }
        },
        orderBy: { carriedAt: 'desc' }
      })

      return {
        items: records.map((r) => ({
          id: r.id,
          workItemId: r.workItemId,
          workItemCode: r.workItem.code,
          workItemDescription: r.workItem.description,
          projectName: r.workItem.project.name,
          fromSprintId: r.fromSprintId,
          fromSprintName: r.fromSprint.name,
          toSprintId: r.toSprintId,
          toSprintName: r.toSprint.name,
          statusAtCarry: r.statusAtCarry,
          operatorName: r.operator?.realName || '系统',
          carriedAt: r.carriedAt.toISOString()
        }))
      }
    }
  )
}
