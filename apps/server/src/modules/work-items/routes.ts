import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  CLOSED_STATUS_CODES,
  canAssignWorkItemOwner,
  canDeleteWorkItem,
  canEditWorkItem,
  canManageAllWorkItems,
  formatRichTextSummary,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  isClosedStatus,
  isWorkItemInClosedSprint,
  WORK_ITEM_READ_PERMISSIONS,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { HttpError } from '../../lib/errors.js'
import { createWorkItems, deleteWorkItems, returnWorkItemsToFeedback } from './service.js'
import { formatWorkItem, WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { syncFeedbackStatusesByWorkItems } from '../feedback/sync.js'
import { lockSprints } from '../sprints/locks.js'
import type { Prisma } from '@prisma/client'

const priorityEnum = z.enum(['P0', 'P1', 'P2'])
// 类型与状态是运行时可配置的，这里改成按共享枚举表动态校验（表内容由 applyWorkItemMeta 原地刷新）
const typeEnum = z
  .string()
  .trim()
  .refine((v) => WORK_ITEM_TYPE_LIST.some((t) => t.value === v), { message: '无效的工作项类型' })
const statusEnum = z
  .string()
  .trim()
  .refine((v) => WORK_ITEM_STATUS_LIST.some((st) => st.value === v), { message: '无效的完成状态' })

const createWorkItemSchema = z.object({
  projectId: z.number().int().positive('请选择项目'),
  moduleName: z.string().trim().max(100).default(''),
  type: typeEnum.default('REQ'),
  description: z.string().trim().min(1, '请输入详细描述'),
  priority: priorityEnum.default('P1'),
  ownerId: z.number().int().positive().nullable().optional(),
  sprintId: z.number().int().positive().nullable().optional(),
  status: statusEnum.optional(),
  remark: z.string().trim().nullable().optional()
})

const batchCreateSchema = z.object({
  items: z.array(createWorkItemSchema).min(1, '至少添加一条需求').max(200, '单次最多批量创建 200 条')
})

const updateWorkItemSchema = z.object({
  projectId: z.number().int().positive().optional(),
  moduleName: z.string().trim().max(100).optional(),
  type: typeEnum.optional(),
  description: z.string().trim().min(1, '详细描述不能为空').optional(),
  priority: priorityEnum.optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  sprintId: z.number().int().positive().nullable().optional(),
  status: statusEnum.optional(),
  remark: z.string().trim().nullable().optional(),
  sortOrder: z.number().int().optional()
})

const batchUpdateSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要修改的需求'),
  data: z.object({
    projectId: z.number().int().positive().optional(),
    priority: priorityEnum.optional(),
    ownerId: z.number().int().positive().nullable().optional(),
    sprintId: z.number().int().positive().nullable().optional(),
    status: statusEnum.optional()
  })
})

const batchDeleteSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要删除的需求')
})

const returnToFeedbackSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要退回客户反馈池的需求')
})

const reorderSchema = z.object({
  items: z.array(
    z.object({
      id: z.number().int().positive(),
      sortOrder: z.number().int()
    })
  )
})

function parseCsvInts(raw?: string): number[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
}

function parseCsvStrings(raw?: string): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

async function lockAndCheckSprints(
  tx: Prisma.TransactionClient,
  options: {
    sourceSprintIds: Array<number | null | undefined>
    targetSprintId?: number | null
    manageAll: boolean
    sourceClosedMessage: (closedCount: number) => string
    targetActionLabel?: string
  }
) {
  const sourceIds = [...new Set(options.sourceSprintIds.filter((id): id is number => typeof id === 'number' && id > 0))]
  const allIds = options.targetSprintId ? [...new Set([...sourceIds, options.targetSprintId])] : sourceIds
  if (allIds.length === 0) return new Map<number, { id: number; name: string; status: 'PLANNED' | 'ACTIVE' | 'CLOSED' }>()

  const locked = await lockSprints(tx, allIds)
  const byId = new Map(locked.map((s) => [s.id, s]))

  if (options.targetSprintId) {
    const target = byId.get(options.targetSprintId)
    if (!target) {
      throw new HttpError(404, 'SPRINT_NOT_FOUND', '目标迭代不存在')
    }
    if (!options.manageAll && target.status === 'CLOSED') {
      throw new HttpError(
        403,
        'SPRINT_CLOSED',
        `迭代「${target.name}」已归档，无「全局需求管理」权限不可${options.targetActionLabel || '将需求排入该迭代'}`
      )
    }
  }

  if (!options.manageAll && sourceIds.length > 0) {
    const closedCount = options.sourceSprintIds.filter((id) => id && byId.get(id)?.status === 'CLOSED').length
    if (closedCount > 0) {
      throw new HttpError(403, 'SPRINT_CLOSED', options.sourceClosedMessage(closedCount))
    }
  }

  return byId
}

export async function workItemRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const canReadWorkItems = {
    preHandler: [app.requireAnyPermission(WORK_ITEM_READ_PERMISSIONS, '需求查看')]
  }
  const canWriteWorkItems = {
    preHandler: [app.requireAnyPermission(['work_item:write', 'work_item:manage_all'], '维护需求')]
  }

  app.get('/api/work-items', canReadWorkItems, async (request) => {
    const q = request.query as {
      sprintId?: string
      sprintIds?: string
      projectIds?: string
      moduleNames?: string
      types?: string
      priorities?: string
      ownerIds?: string
      statuses?: string
      moduleName?: string
      keyword?: string
      onlyCarriedOver?: string
      onlyMine?: string
      backlogTab?: string
      year?: string
      month?: string
      page?: string
      pageSize?: string
      sortBy?: string
      sortDir?: string
      includeSummary?: string
    }

    const andConditions: Prisma.WorkItemWhereInput[] = []

    if (q.sprintId === 'unscheduled') {
      andConditions.push({ sprintId: null })
    } else if (q.sprintId === 'scheduled') {
      andConditions.push({ sprintId: { not: null } })
    } else if (q.sprintId && Number.isInteger(Number(q.sprintId))) {
      andConditions.push({ sprintId: Number(q.sprintId) })
    }

    if (q.sprintIds) {
      const tokens = parseCsvStrings(q.sprintIds)
      const includeUnscheduled = tokens.includes('unscheduled')
      const numericSprintIds = tokens
        .filter((t) => t !== 'unscheduled')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0)

      if (includeUnscheduled && numericSprintIds.length) {
        andConditions.push({ OR: [{ sprintId: null }, { sprintId: { in: numericSprintIds } }] })
      } else if (includeUnscheduled) {
        andConditions.push({ sprintId: null })
      } else if (numericSprintIds.length) {
        andConditions.push({ sprintId: { in: numericSprintIds } })
      }
    }

    if (q.backlogTab === 'unscheduled') {
      andConditions.push({ sprintId: null })
    } else if (q.backlogTab === 'active') {
      andConditions.push({ sprintId: { not: null }, status: { notIn: CLOSED_STATUS_CODES } })
    } else if (q.backlogTab === 'done') {
      andConditions.push({ status: { in: CLOSED_STATUS_CODES } })
    }

    const projectIds = parseCsvInts(q.projectIds)
    if (projectIds.length) andConditions.push({ projectId: { in: projectIds } })

    if (q.moduleNames) {
      const rawMods = parseCsvStrings(q.moduleNames)
      const includeEmpty = rawMods.includes('__empty__')
      const namedMods = rawMods.filter((m) => m !== '__empty__')
      if (includeEmpty && namedMods.length) {
        andConditions.push({ OR: [{ moduleName: '' }, { moduleName: { in: namedMods } }] })
      } else if (includeEmpty) {
        andConditions.push({ moduleName: '' })
      } else if (namedMods.length) {
        andConditions.push({ moduleName: { in: namedMods } })
      }
    } else if (q.moduleName?.trim()) {
      andConditions.push({ moduleName: { contains: q.moduleName.trim() } })
    }

    const types = parseCsvStrings(q.types) as WorkItemType[]
    if (types.length) andConditions.push({ type: { in: types } })

    const priorities = parseCsvStrings(q.priorities) as WorkItemPriority[]
    if (priorities.length) andConditions.push({ priority: { in: priorities } })

    if (q.onlyMine === 'true') {
      andConditions.push({ ownerId: request.user.id })
    } else if (q.ownerIds) {
      const tokens = parseCsvStrings(q.ownerIds)
      const includeUnassigned = tokens.includes('unassigned')
      const numericOwnerIds = tokens
        .filter((t) => t !== 'unassigned')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0)

      if (includeUnassigned && numericOwnerIds.length) {
        andConditions.push({ OR: [{ ownerId: null }, { ownerId: { in: numericOwnerIds } }] })
      } else if (includeUnassigned) {
        andConditions.push({ ownerId: null })
      } else if (numericOwnerIds.length) {
        andConditions.push({ ownerId: { in: numericOwnerIds } })
      }
    }

    const statuses = parseCsvStrings(q.statuses) as WorkItemStatus[]
    if (statuses.length) {
      andConditions.push({ status: { in: statuses } })
    }

    if (q.onlyCarriedOver === 'true') {
      andConditions.push({ carryOverCount: { gt: 0 } })
    }

    if (q.keyword?.trim()) {
      const kw = q.keyword.trim()
      andConditions.push({
        OR: [
          { code: { contains: kw } },
          { description: { contains: kw } },
          { moduleName: { contains: kw } },
          { remark: { contains: kw } }
        ]
      })
    }

    if (q.month && /^\d{4}-\d{2}$/.test(q.month)) {
      const mStart = dayjs(`${q.month}-01`).startOf('month').toDate()
      const mEnd = dayjs(`${q.month}-01`).endOf('month').toDate()
      const ymCompact = q.month.replace('-', '')
      andConditions.push({
        OR: [
          { sprint: { startDate: { gte: mStart, lte: mEnd } } },
          {
            AND: [
              { sprintId: null },
              {
                OR: [
                  { code: { contains: `-${ymCompact}` } },
                  {
                    AND: [
                      { NOT: { code: { contains: '-20' } } },
                      { createdAt: { gte: mStart, lte: mEnd } }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      })
    } else if (q.year && /^\d{4}$/.test(q.year)) {
      const yStart = dayjs(`${q.year}-01-01`).startOf('year').toDate()
      const yEnd = dayjs(`${q.year}-12-31`).endOf('year').toDate()
      andConditions.push({
        OR: [
          { sprint: { startDate: { gte: yStart, lte: yEnd } } },
          {
            AND: [
              { sprintId: null },
              {
                OR: [
                  { code: { contains: `-${q.year}` } },
                  {
                    AND: [
                      { NOT: { code: { contains: '-20' } } },
                      { createdAt: { gte: yStart, lte: yEnd } }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      })
    }

    const where: Prisma.WorkItemWhereInput = andConditions.length ? { AND: andConditions } : {}

    const dir: Prisma.SortOrder = q.sortDir === 'asc' ? 'asc' : 'desc'
    let orderBy: Prisma.WorkItemOrderByWithRelationInput[] = [
      { project: { sortOrder: 'asc' } },
      { sortOrder: 'asc' },
      { id: 'asc' }
    ]
    switch (q.sortBy) {
      case 'code':
        orderBy = [{ code: dir }, { id: dir }]
        break
      case 'priority':
        orderBy = [{ priority: dir }, { id: 'desc' }]
        break
      case 'status':
        orderBy = [{ status: dir }, { id: 'desc' }]
        break
      case 'project':
        orderBy = [{ project: { sortOrder: dir } }, { moduleName: 'asc' }, { id: 'desc' }]
        break
      case 'sprint':
        orderBy = [{ sprint: { startDate: dir } }, { project: { sortOrder: 'asc' } }, { id: 'desc' }]
        break
      case 'updatedAt':
        orderBy = [{ updatedAt: dir }, { id: dir }]
        break
      case 'createdAt':
        orderBy = [{ createdAt: dir }, { id: dir }]
        break
    }

    const usePagination = q.page !== undefined || q.pageSize !== undefined || q.includeSummary === 'true'

    if (!usePagination) {
      const items = await prisma.workItem.findMany({
        where,
        include: WORK_ITEM_INCLUDE,
        orderBy
      })
      return { items: items.map(formatWorkItem) }
    }

    const page = Math.max(1, Number(q.page) || 1)
    const pageSize = Math.min(200, Math.max(10, Number(q.pageSize) || 50))

    const [items, filteredRows, allSprints, unscheduledCodes] = await Promise.all([
      prisma.workItem.findMany({
        where,
        include: WORK_ITEM_INCLUDE,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      prisma.workItem.findMany({
        where,
        select: {
          status: true,
          carryOverCount: true,
          projectId: true,
          project: { select: { name: true, color: true } },
          ownerId: true,
          owner: { select: { realName: true } }
        }
      }),
      prisma.sprint.findMany({
        select: { startDate: true },
        orderBy: { startDate: 'desc' }
      }),
      prisma.workItem.findMany({
        where: { sprintId: null },
        select: { code: true, createdAt: true }
      })
    ])

    const total = filteredRows.length
    let released = 0
    let completed = 0
    let pendingRelease = 0
    let inProgress = 0
    let notStarted = 0
    let unscheduled = 0
    let carriedOver = 0

    const byProjectMap = new Map<number, { projectId: number; name: string; color: string; total: number; done: number }>()
    const byOwnerMap = new Map<string, { ownerId: number | null; name: string; total: number; done: number }>()

    for (const r of filteredRows) {
      if (r.status === 'RELEASED') released++
      else if (isClosedStatus(r.status)) completed++
      else if (r.status === 'PENDING_RELEASE') pendingRelease++
      else if (r.status === 'IN_PROGRESS' || r.status === 'INTEGRATING') inProgress++
      else if (r.status === 'NOT_STARTED') notStarted++
      else if (r.status === 'UNSCHEDULED') unscheduled++

      if (r.carryOverCount > 0) carriedOver++

      const isDone = isClosedStatus(r.status)
      if (!byProjectMap.has(r.projectId)) {
        byProjectMap.set(r.projectId, {
          projectId: r.projectId,
          name: r.project.name,
          color: r.project.color,
          total: 0,
          done: 0
        })
      }
      const pm = byProjectMap.get(r.projectId)!
      pm.total++
      if (isDone) pm.done++

      const oKey = r.ownerId ? String(r.ownerId) : 'unassigned'
      if (!byOwnerMap.has(oKey)) {
        byOwnerMap.set(oKey, {
          ownerId: r.ownerId,
          name: r.owner?.realName || '未分配',
          total: 0,
          done: 0
        })
      }
      const om = byOwnerMap.get(oKey)!
      om.total++
      if (isDone) om.done++
    }

    const monthSet = new Set<string>()
    for (const s of allSprints) {
      monthSet.add(dayjs(s.startDate).format('YYYY-MM'))
    }
    for (const u of unscheduledCodes) {
      const m = u.code.match(/-(20\d{2})(\d{2})\d{2}-/)
      if (m) monthSet.add(`${m[1]}-${m[2]}`)
      else monthSet.add(dayjs(u.createdAt).format('YYYY-MM'))
    }
    const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a))
    const years = Array.from(new Set(months.map((m) => m.slice(0, 4)))).sort((a, b) =>
      b.localeCompare(a)
    )

    const doneTotal = released + completed
    return {
      items: items.map(formatWorkItem),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
      },
      summary: {
        total,
        released,
        completed,
        pendingRelease,
        inProgress,
        notStarted,
        unscheduled,
        carriedOver,
        completionRate: total > 0 ? Math.round((doneTotal / total) * 100) : 0,
        releaseRate: total > 0 ? Math.round((released / total) * 100) : 0,
        byProject: Array.from(byProjectMap.values()).sort((a, b) => b.total - a.total),
        byOwner: Array.from(byOwnerMap.values()).sort((a, b) => b.total - a.total)
      },
      facets: {
        years,
        months
      }
    }
  })

  app.get('/api/work-items/:id', canReadWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })
    const item = await prisma.workItem.findUnique({
      where: { id },
      include: WORK_ITEM_INCLUDE
    })
    if (!item) return reply.code(404).send({ message: '需求不存在' })
    return { item: formatWorkItem(item) }
  })

  app.post('/api/work-items', canWriteWorkItems, async (request, reply) => {
    const parsed = createWorkItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const [item] = await prisma.$transaction(tx => createWorkItems(tx, [parsed.data], request.user, 'CREATE'))
    return reply.code(201).send({ item: formatWorkItem(item) })
  })

  app.post(
    '/api/work-items/batch-create',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = batchCreateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const rows = await prisma.$transaction(tx => createWorkItems(tx, parsed.data.items, request.user, 'BATCH_CREATE'))
      const createdItems = rows.map(formatWorkItem)
      return reply.code(201).send({ items: createdItems, count: createdItems.length })
    }
  )

  app.patch('/api/work-items/:id', canWriteWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })

    const parsed = updateWorkItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const manageAll = canManageAllWorkItems(request.user)

    const updated = await prisma.$transaction(async (tx) => {
      const preRead = await tx.workItem.findUnique({
        where: { id },
        select: { id: true, sprintId: true }
      })
      if (!preRead) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      const lockedSprints = await lockAndCheckSprints(tx, {
        sourceSprintIds: [preRead.sprintId],
        targetSprintId: parsed.data.sprintId ?? null,
        manageAll,
        sourceClosedMessage: () => '该需求所在迭代已归档，无「全局需求管理」权限不可修改',
        targetActionLabel: '将需求排入该迭代'
      })

      const existing = await tx.workItem.findUnique({
        where: { id },
        include: WORK_ITEM_INCLUDE
      })
      if (!existing) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      const effectiveSprintStatus = existing.sprintId
        ? (lockedSprints.get(existing.sprintId)?.status ?? existing.sprint?.status ?? null)
        : null
      const permTarget = {
        ownerId: existing.ownerId,
        createdById: existing.createdById,
        sprintStatus: effectiveSprintStatus
      }
      const patch = { ...parsed.data }

      if (!manageAll) {
        if (isWorkItemInClosedSprint(permTarget)) {
          throw new HttpError(403, 'SPRINT_CLOSED', '该需求所在迭代已归档，无「全局需求管理」权限不可修改')
        }
        if (!canEditWorkItem(permTarget, request.user)) {
          throw new HttpError(403, 'FORBIDDEN', '当前仅可修改自己负责（或本人创建且未分配）的需求')
        }
        if (
          patch.ownerId !== undefined &&
          !canAssignWorkItemOwner(permTarget, request.user, patch.ownerId)
        ) {
          throw new HttpError(
            403,
            'FORBIDDEN',
            patch.ownerId === null
              ? '他人指派的需求不可自行取消负责人，如需调整请联系管理者'
              : '当前账号无「全局需求管理」权限，不可将需求转派给他人'
          )
        }
      }

      // Smart sprint <-> status linkage when status isn't explicitly overridden
      if (patch.sprintId !== undefined && patch.status === undefined) {
        if (patch.sprintId !== null && existing.status === 'UNSCHEDULED') {
          patch.status = 'NOT_STARTED'
        } else if (patch.sprintId === null && existing.status === 'NOT_STARTED') {
          patch.status = 'UNSCHEDULED'
        }
      }

      const next = await tx.workItem.update({
        where: { id },
        data: patch,
        include: WORK_ITEM_INCLUDE
      })

      const logs: Prisma.WorkItemLogCreateManyInput[] = []
      const pushLog = (action: string, fieldName: string, oldVal: string | null, newVal: string | null) => {
        if ((oldVal ?? '') === (newVal ?? '')) return
        logs.push({
          workItemId: id,
          operatorId: request.user.id,
          action,
          fieldName,
          oldValue: oldVal,
          newValue: newVal
        })
      }

      if (patch.status !== undefined) {
        pushLog(
          'UPDATE_STATUS',
          '状态',
          getStatusMeta(existing.status).label,
          getStatusMeta(next.status).label
        )
      }
      if (patch.ownerId !== undefined) {
        pushLog('ASSIGN', '负责人', existing.owner?.realName || '未分配', next.owner?.realName || '未分配')
      }
      if (patch.sprintId !== undefined) {
        pushLog('SCHEDULE', '所属迭代', existing.sprint?.name || '未排期', next.sprint?.name || '未排期')
      }
      if (patch.priority !== undefined) {
        pushLog(
          'UPDATE',
          '优先级',
          getPriorityMeta(existing.priority).label,
          getPriorityMeta(next.priority).label
        )
      }
      if (patch.type !== undefined) {
        pushLog('UPDATE', '类型', getTypeMeta(existing.type).label, getTypeMeta(next.type).label)
      }
      if (patch.projectId !== undefined) {
        pushLog('UPDATE', '项目', existing.project.name, next.project.name)
      }
      if (patch.moduleName !== undefined) {
        pushLog('UPDATE', '功能模块', existing.moduleName || '-', next.moduleName || '-')
      }
      if (patch.description !== undefined) {
        pushLog(
          'UPDATE',
          '详细描述',
          formatRichTextSummary(existing.description, 120),
          formatRichTextSummary(next.description, 120)
        )
      }
      if (patch.remark !== undefined) {
        pushLog(
          'UPDATE',
          '备注',
          formatRichTextSummary(existing.remark, 120) || '-',
          formatRichTextSummary(next.remark, 120) || '-'
        )
      }

      if (logs.length > 0) {
        await tx.workItemLog.createMany({ data: logs })
      }

      if (patch.status !== undefined || patch.sprintId !== undefined) {
        const changed = await syncFeedbackStatusesByWorkItems(tx, [id], request.user.id, request.user.realName)
        if (changed) return tx.workItem.findUniqueOrThrow({ where: { id }, include: WORK_ITEM_INCLUDE })
      }

      return next
    })

    return { item: formatWorkItem(updated) }
  })

  app.post(
    '/api/work-items/batch-update',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = batchUpdateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const { ids, data } = parsed.data
      const manageAll = canManageAllWorkItems(request.user)

      const updated = await prisma.$transaction(async (tx) => {
        const preItems = await tx.workItem.findMany({
          where: { id: { in: ids } },
          select: { id: true, sprintId: true }
        })

        const lockedSprints = await lockAndCheckSprints(tx, {
          sourceSprintIds: preItems.map((i) => i.sprintId),
          targetSprintId: data.sprintId ?? null,
          manageAll,
          sourceClosedMessage: (n) => `所选需求中有 ${n} 条位于已归档迭代，无「全局需求管理」权限不可批量修改`,
          targetActionLabel: '将需求批量排入该迭代'
        })

        const existingItems = await tx.workItem.findMany({
          where: { id: { in: ids } },
          include: WORK_ITEM_INCLUDE
        })

        if (!manageAll) {
          const withStatus = existingItems.map((i) => ({
            ownerId: i.ownerId,
            createdById: i.createdById,
            sprintStatus: i.sprintId ? (lockedSprints.get(i.sprintId)?.status ?? i.sprint?.status ?? null) : null
          }))
          const inClosed = withStatus.filter((i) => isWorkItemInClosedSprint(i))
          if (inClosed.length > 0) {
            throw new HttpError(
              403,
              'SPRINT_CLOSED',
              `所选需求中有 ${inClosed.length} 条位于已归档迭代，无「全局需求管理」权限不可批量修改`
            )
          }

          const forbidden = withStatus.filter((i) => !canEditWorkItem(i, request.user))
          if (forbidden.length > 0) {
            throw new HttpError(
              403,
              'FORBIDDEN',
              `所选需求中有 ${forbidden.length} 条非本人负责（或本人创建且未分配），无权批量修改`
            )
          }

          if (data.ownerId !== undefined) {
            const forbiddenOwner = withStatus.filter(
              (i) => !canAssignWorkItemOwner(i, request.user, data.ownerId!)
            )
            if (forbiddenOwner.length > 0) {
              throw new HttpError(
                403,
                'FORBIDDEN',
                data.ownerId === null
                  ? '所选需求包含他人指派项，不可批量取消负责人'
                  : '当前账号无「全局需求管理」权限，不可批量将需求指派给他人'
              )
            }
          }
        }

        const results = []
        for (const item of existingItems) {
          const itemPatch: Prisma.WorkItemUncheckedUpdateInput = { ...data }
          if (data.sprintId !== undefined && data.status === undefined) {
            if (data.sprintId !== null && item.status === 'UNSCHEDULED') {
              itemPatch.status = 'NOT_STARTED'
            } else if (data.sprintId === null && item.status === 'NOT_STARTED') {
              itemPatch.status = 'UNSCHEDULED'
            }
          }

          const next = await tx.workItem.update({
            where: { id: item.id },
            data: itemPatch,
            include: WORK_ITEM_INCLUDE
          })

          await tx.workItemLog.create({
            data: {
              workItemId: item.id,
              operatorId: request.user.id,
              action: 'BATCH_UPDATE',
              fieldName: Object.keys(data).join(','),
              newValue: JSON.stringify(data)
            }
          })

          results.push(formatWorkItem(next))
        }
        if (data.status !== undefined || data.sprintId !== undefined) {
          const changed = await syncFeedbackStatusesByWorkItems(
            tx,
            existingItems.map((i) => i.id),
            request.user.id,
            request.user.realName
          )
          if (changed) {
            const refreshed = await tx.workItem.findMany({ where: { id: { in: ids } }, include: WORK_ITEM_INCLUDE })
            const byId = new Map(refreshed.map(row => [row.id, row]))
            return results.map(row => {
              const latest = byId.get(row.id)
              return latest ? formatWorkItem(latest) : row
            })
          }
        }
        return results
      })

      return { items: updated, count: updated.length }
    }
  )

  app.post('/api/work-items/reorder', canWriteWorkItems, async (request, reply) => {
    const parsed = reorderSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: '排序参数有误' })
    }

    const manageAll = canManageAllWorkItems(request.user)
    await prisma.$transaction(async (tx) => {
      if (!manageAll && parsed.data.items.length > 0) {
        const ids = parsed.data.items.map((it) => it.id)
        const preItems = await tx.workItem.findMany({
          where: { id: { in: ids } },
          select: { id: true, sprintId: true }
        })
        const lockedSprints = await lockAndCheckSprints(tx, {
          sourceSprintIds: preItems.map((i) => i.sprintId),
          manageAll,
          sourceClosedMessage: () => '包含已归档迭代的需求，无权调整排序'
        })
        const targetItems = await tx.workItem.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            ownerId: true,
            createdById: true,
            sprintId: true,
            sprint: { select: { status: true } }
          }
        })

        const withStatus = targetItems.map((i) => ({
          ownerId: i.ownerId,
          createdById: i.createdById,
          sprintStatus: i.sprintId ? (lockedSprints.get(i.sprintId)?.status ?? i.sprint?.status ?? null) : null
        }))
        if (withStatus.some((i) => isWorkItemInClosedSprint(i))) {
          throw new HttpError(403, 'SPRINT_CLOSED', '包含已归档迭代的需求，无权调整排序')
        }
        if (withStatus.some((i) => !canEditWorkItem(i, request.user))) {
          throw new HttpError(403, 'FORBIDDEN', '包含非本人负责的需求，无权调整排序')
        }
      }

      for (const it of parsed.data.items) {
        await tx.workItem.update({ where: { id: it.id }, data: { sortOrder: it.sortOrder } })
      }
    })
    return { message: '排序已保存' }
  })

  app.delete('/api/work-items/:id', canWriteWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })

    const manageAll = canManageAllWorkItems(request.user)
    await prisma.$transaction(async (tx) => {
      const preRead = await tx.workItem.findUnique({
        where: { id },
        select: { id: true, sprintId: true }
      })
      if (!preRead) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      const lockedSprints = await lockAndCheckSprints(tx, {
        sourceSprintIds: [preRead.sprintId],
        manageAll,
        sourceClosedMessage: () => '该需求所在迭代已归档，无「全局需求管理」权限不可删除'
      })

      const item = await tx.workItem.findUnique({
        where: { id },
        select: {
          id: true,
          ownerId: true,
          createdById: true,
          sprintId: true,
          sprint: { select: { status: true } }
        }
      })
      if (!item) throw new HttpError(404, 'NOT_FOUND', '需求不存在')

      if (!manageAll) {
        const permTarget = {
          ownerId: item.ownerId,
          createdById: item.createdById,
          sprintStatus: item.sprintId ? (lockedSprints.get(item.sprintId)?.status ?? item.sprint?.status ?? null) : null
        }
        if (isWorkItemInClosedSprint(permTarget)) {
          throw new HttpError(403, 'SPRINT_CLOSED', '该需求所在迭代已归档，无「全局需求管理」权限不可删除')
        }
        if (!canDeleteWorkItem(permTarget, request.user)) {
          throw new HttpError(
            403,
            'FORBIDDEN',
            '当前仅可删除本人创建且未指派给他人的需求，其他需求请联系管理者'
          )
        }
      }

      await deleteWorkItems(tx, [id], request.user)
    })
    return { message: '需求已删除' }
  })

  app.post(
    '/api/work-items/batch-delete',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = batchDeleteSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const manageAll = canManageAllWorkItems(request.user)
      const res = await prisma.$transaction(async (tx) => {
        const preItems = await tx.workItem.findMany({
          where: { id: { in: parsed.data.ids } },
          select: { id: true, sprintId: true }
        })
        const lockedSprints = await lockAndCheckSprints(tx, {
          sourceSprintIds: preItems.map((i) => i.sprintId),
          manageAll,
          sourceClosedMessage: (n) => `所选需求中有 ${n} 条位于已归档迭代，无权批量删除`
        })

        const items = await tx.workItem.findMany({
          where: { id: { in: parsed.data.ids } },
          select: {
            id: true,
            ownerId: true,
            createdById: true,
            sprintId: true,
            sprint: { select: { status: true } }
          }
        })
        if (!manageAll) {
          const withStatus = items.map((i) => ({
            ownerId: i.ownerId,
            createdById: i.createdById,
            sprintStatus: i.sprintId ? (lockedSprints.get(i.sprintId)?.status ?? i.sprint?.status ?? null) : null
          }))
          const inClosed = withStatus.filter((i) => isWorkItemInClosedSprint(i))
          if (inClosed.length > 0) {
            throw new HttpError(
              403,
              'SPRINT_CLOSED',
              `所选需求中有 ${inClosed.length} 条位于已归档迭代，无权批量删除`
            )
          }
          const forbidden = withStatus.filter((i) => !canDeleteWorkItem(i, request.user))
          if (forbidden.length > 0) {
            throw new HttpError(
              403,
              'FORBIDDEN',
              `所选需求中有 ${forbidden.length} 条非本人创建或已指派给他人，无权批量删除`
            )
          }
        }

        return deleteWorkItems(tx, items.map(item => item.id), request.user)
      })
      return { deletedCount: res.count }
    }
  )

  app.post(
    '/api/work-items/return-to-feedback',
    canWriteWorkItems,
    async (request, reply) => {
      const parsed = returnToFeedbackSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const result = await prisma.$transaction((tx) =>
        returnWorkItemsToFeedback(tx, parsed.data.ids, request.user)
      )
      return result
    }
  )

  app.get('/api/work-items/:id/logs', canReadWorkItems, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效需求 ID' })

    const [logs, carryOvers] = await Promise.all([
      prisma.workItemLog.findMany({
        where: { workItemId: id },
        include: { operator: { select: { realName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      prisma.sprintCarryOverRecord.findMany({
        where: { workItemId: id },
        include: {
          fromSprint: { select: { name: true } },
          toSprint: { select: { name: true } },
          operator: { select: { realName: true } }
        },
        orderBy: { carriedAt: 'desc' }
      })
    ])

    return {
      logs: logs.map((l) => ({
        id: l.id,
        workItemId: l.workItemId,
        operatorId: l.operatorId,
        operatorName: l.operator?.realName || '系统',
        action: l.action,
        fieldName: l.fieldName,
        oldValue: l.oldValue,
        newValue: l.newValue,
        createdAt: l.createdAt.toISOString()
      })),
      carryOvers: carryOvers.map((c) => ({
        id: c.id,
        fromSprintName: c.fromSprint.name,
        toSprintName: c.toSprint.name,
        statusAtCarry: c.statusAtCarry,
        operatorName: c.operator?.realName || '系统',
        carriedAt: c.carriedAt.toISOString()
      }))
    }
  })
}
