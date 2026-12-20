import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import {
  ASSET_READ_PERMISSIONS,
  canUseAdminWorkbench,
  formatFeedbackDisplayCode,
  formatRichTextSummary,
  getFeedbackStatusMeta,
  getStatusMeta,
  hasAnyPermission,
  hasPermission,
  resolveDefaultWorkbenchMode,
  WORK_ITEM_READ_PERMISSIONS,
  type FeedbackStatus,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType,
  type WorkbenchActivityDTO,
  type WorkbenchAssetAlertDTO,
  type WorkbenchAssetsSectionDTO,
  type WorkbenchCapabilitiesDTO,
  type WorkbenchDevopsSectionDTO,
  type WorkbenchFeedbackSectionDTO,
  type WorkbenchMemberLoadDTO,
  type WorkbenchOverviewDTO,
  type WorkbenchProjectProgressDTO,
  type WorkbenchSprintSummaryDTO,
  type WorkbenchWorkItemsSectionDTO
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { formatDateOnly, formatWorkItem, WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { domainExpiry, isWarning, miniExpiry, serverExpiry } from '../assets/formatters.js'

const DONE_STATUS_SET = new Set<WorkItemStatus>(['COMPLETED', 'RELEASED'])

const PRIORITY_RANK: Record<WorkItemPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2
}

const TYPE_RANK: Record<WorkItemType, number> = {
  BUG: 0,
  REQ: 1,
  RESEARCH: 2,
  OTHER: 3
}

const OPEN_STATUS_RANK: Record<WorkItemStatus, number> = {
  IN_PROGRESS: 0,
  INTEGRATING: 1,
  PENDING_RELEASE: 2,
  NOT_STARTED: 3,
  UNSCHEDULED: 4,
  COMPLETED: 5,
  RELEASED: 6
}

const WORK_ITEM_FIELD_LABELS: Record<string, string> = {
  projectId: '所属项目',
  project: '所属项目',
  moduleName: '功能模块',
  type: '需求类型',
  description: '详细描述',
  priority: '优先级',
  ownerId: '负责人',
  owner: '负责人',
  sprintId: '所属迭代',
  sprint: '所属迭代',
  status: '状态',
  remark: '备注'
}

export function sortMyWorkItems(items: WorkItemDTO[], activeSprintId: number | null): WorkItemDTO[] {
  return [...items].sort((a, b) => {
    const aInActive = activeSprintId !== null && a.sprintId === activeSprintId ? 0 : 1
    const bInActive = activeSprintId !== null && b.sprintId === activeSprintId ? 0 : 1
    if (aInActive !== bInActive) return aInActive - bInActive

    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    if (pDiff !== 0) return pDiff

    const tDiff = TYPE_RANK[a.type] - TYPE_RANK[b.type]
    if (tDiff !== 0) return tDiff

    const aCarry = a.carryOverCount > 0 ? 0 : 1
    const bCarry = b.carryOverCount > 0 ? 0 : 1
    if (aCarry !== bCarry) return aCarry - bCarry

    const sDiff = OPEN_STATUS_RANK[a.status] - OPEN_STATUS_RANK[b.status]
    if (sDiff !== 0) return sDiff

    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export function sortRiskWorkItems(items: WorkItemDTO[]): WorkItemDTO[] {
  return [...items].sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    if (pDiff !== 0) return pDiff

    if (a.carryOverCount !== b.carryOverCount) return b.carryOverCount - a.carryOverCount

    const sDiff = OPEN_STATUS_RANK[a.status] - OPEN_STATUS_RANK[b.status]
    if (sDiff !== 0) return sDiff

    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export function sortAssetAlerts(alerts: WorkbenchAssetAlertDTO[]): WorkbenchAssetAlertDTO[] {
  return [...alerts].sort((a, b) => {
    const da = a.daysLeft ?? 99999
    const db = b.daysLeft ?? 99999
    if (da !== db) return da - db
    return a.title.localeCompare(b.title, 'zh-CN')
  })
}

function translateWorkItemValue(fieldName: string | null, raw: string | null): string {
  if (!raw) return ''
  if (fieldName === 'status') {
    const trimmed = raw.trim() as WorkItemStatus
    if (trimmed in OPEN_STATUS_RANK) return getStatusMeta(trimmed).label
  }
  return formatRichTextSummary(raw, 40)
}

function translateFeedbackStatusValue(raw: string | null): string {
  if (!raw) return ''
  const trimmed = raw.trim() as FeedbackStatus
  const valid: FeedbackStatus[] = [
    'PENDING',
    'CONFIRMED',
    'SCHEDULED',
    'IN_PROGRESS',
    'COMPLETED',
    'RELEASED',
    'DEFERRED',
    'REJECTED'
  ]
  if (valid.includes(trimmed)) return getFeedbackStatusMeta(trimmed).label
  return formatRichTextSummary(raw, 40)
}

function describeWorkItemLog(log: {
  action: string
  fieldName: string | null
  oldValue: string | null
  newValue: string | null
}): { actionLabel: string; detail: string | null } {
  switch (log.action) {
    case 'CREATE':
    case 'BATCH_CREATE':
      return { actionLabel: '新建了需求', detail: null }
    case 'CREATE_FROM_FEEDBACK':
      return { actionLabel: '将客户反馈转为研发需求', detail: log.newValue ? formatRichTextSummary(log.newValue, 60) : null }
    case 'UNLINK_FEEDBACK':
      return { actionLabel: '解除了客户反馈关联', detail: log.oldValue ? formatRichTextSummary(log.oldValue, 60) : null }
    case 'CARRY_OVER':
      return {
        actionLabel: '结转了需求',
        detail: log.oldValue && log.newValue ? `${log.oldValue} → ${log.newValue}` : log.newValue
      }
    case 'SCHEDULE':
      return {
        actionLabel: '调整了排期迭代',
        detail: log.oldValue && log.newValue ? `${log.oldValue} → ${log.newValue}` : log.newValue
      }
    case 'IMPORT_CREATE':
      return { actionLabel: '通过排期表导入了需求', detail: null }
    case 'IMPORT_UPDATE':
      return { actionLabel: '通过排期表更新了需求', detail: null }
    default: {
      const fieldLabel = log.fieldName ? WORK_ITEM_FIELD_LABELS[log.fieldName] || log.fieldName : null
      if (log.fieldName === 'status') {
        const oldText = translateWorkItemValue('status', log.oldValue)
        const newText = translateWorkItemValue('status', log.newValue)
        return {
          actionLabel: '更新了需求状态',
          detail: oldText && newText ? `${oldText} → ${newText}` : newText || null
        }
      }
      if (fieldLabel) {
        const oldText = translateWorkItemValue(log.fieldName, log.oldValue)
        const newText = translateWorkItemValue(log.fieldName, log.newValue)
        return {
          actionLabel: `修改了${fieldLabel}`,
          detail: oldText && newText ? `${oldText} → ${newText}` : newText || null
        }
      }
      return {
        actionLabel: '更新了需求',
        detail: log.newValue ? formatRichTextSummary(log.newValue, 50) : null
      }
    }
  }
}

function describeFeedbackLog(log: {
  action: string
  fieldName: string | null
  oldValue: string | null
  newValue: string | null
}): { actionLabel: string; detail: string | null } {
  switch (log.action) {
    case 'PUBLIC_SUBMIT':
      return { actionLabel: '通过分享页提交了客户反馈', detail: null }
    case 'CREATE':
    case 'BATCH_CREATE':
      return { actionLabel: '登记了客户反馈', detail: null }
    case 'CONVERT_TO_WORK_ITEM':
      return { actionLabel: '将反馈转入了研发排期', detail: log.newValue ? formatRichTextSummary(log.newValue, 60) : null }
    case 'LINK_WORK_ITEM':
      return { actionLabel: '关联了研发需求', detail: log.newValue ? formatRichTextSummary(log.newValue, 60) : null }
    case 'RETURN_TO_FEEDBACK_POOL':
      return { actionLabel: '将需求退回了客户反馈池', detail: log.oldValue ? formatRichTextSummary(log.oldValue, 60) : null }
    case 'AUTO_SYNC_STATUS':
      return {
        actionLabel: '自动同步了反馈状态',
        detail:
          log.oldValue && log.newValue
            ? `${translateFeedbackStatusValue(log.oldValue)} → ${translateFeedbackStatusValue(log.newValue)}`
            : translateFeedbackStatusValue(log.newValue) || null
      }
    case 'RELEASE':
    case 'LINK_RELEASE':
      return { actionLabel: '发布了客户版本', detail: log.newValue ? formatRichTextSummary(log.newValue, 60) : null }
    default: {
      const field = log.fieldName || '反馈'
      const oldText = log.fieldName === 'status' || log.fieldName === '反馈状态'
        ? translateFeedbackStatusValue(log.oldValue)
        : formatRichTextSummary(log.oldValue || '', 36)
      const newText = log.fieldName === 'status' || log.fieldName === '反馈状态'
        ? translateFeedbackStatusValue(log.newValue)
        : formatRichTextSummary(log.newValue || '', 36)
      return {
        actionLabel: log.fieldName ? `更新了${field}` : '更新了客户反馈',
        detail: oldText && newText ? `${oldText} → ${newText}` : newText || null
      }
    }
  }
}

export async function workbenchRoutes(app: FastifyInstance) {
  app.get('/api/workbench/overview', { preHandler: [app.authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')

    const user = request.user
    const canUseAdminView = canUseAdminWorkbench(user)
    const canViewWorkItems = hasAnyPermission(user, WORK_ITEM_READ_PERMISSIONS)
    const canViewSprints = hasPermission(user, 'project:sprints:view')
    const canViewBacklog = hasPermission(user, 'project:backlog:view')
    const canViewAnalytics = hasPermission(user, 'project:analytics:view')
    const canViewFeedback = hasPermission(user, 'feedback:view')
    const canViewRepos = hasPermission(user, 'devops:repo:view')
    const canViewDeploy = hasPermission(user, 'devops:deploy:view')
    const canTriggerDeploy = hasPermission(user, 'devops:deploy:trigger')
    const canViewDevops = canViewRepos || canViewDeploy
    const canViewAssets = hasAnyPermission(user, ASSET_READ_PERMISSIONS)
    const canViewServerLogs = hasPermission(user, 'asset:server:logs')

    const capabilities: WorkbenchCapabilitiesDTO = {
      canUseAdminView,
      defaultMode: resolveDefaultWorkbenchMode(user),
      canViewWorkItems,
      canViewSprints,
      canViewBacklog,
      canViewAnalytics,
      canViewFeedback,
      canViewDevops,
      canViewAssets,
      canViewServerLogs
    }

    const [workItemsResult, feedbackResult, assetsResult, devopsResult, activities] = await Promise.all([
      canViewWorkItems ? loadWorkItemsSection(user.id, canUseAdminView) : Promise.resolve({ sprint: null, workItems: null }),
      canViewFeedback ? loadFeedbackSection() : Promise.resolve(null),
      canViewAssets ? loadAssetsSection(user) : Promise.resolve(null),
      canViewDevops
        ? loadDevopsSection(user.id, { canViewRepos, canViewDeploy, canTriggerDeploy })
        : Promise.resolve(null),
      loadActivities(user.id, { canViewWorkItems, canViewFeedback })
    ])

    const payload: WorkbenchOverviewDTO = {
      generatedAt: new Date().toISOString(),
      capabilities,
      sprint: workItemsResult.sprint,
      workItems: workItemsResult.workItems,
      feedback: feedbackResult,
      assets: assetsResult,
      devops: devopsResult,
      activities
    }

    return payload
  })
}

async function loadWorkItemsSection(
  userId: number,
  includeMemberLoads: boolean
): Promise<{
  sprint: WorkbenchSprintSummaryDTO | null
  workItems: WorkbenchWorkItemsSectionDTO
}> {
  const [sprints, backlogCount, myOpenRaw, myCreatedOpenRaw] = await Promise.all([
    prisma.sprint.findMany({
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      take: 10
    }),
    prisma.workItem.count({
      where: { sprintId: null }
    }),
    prisma.workItem.findMany({
      where: {
        ownerId: userId,
        status: { notIn: ['COMPLETED', 'RELEASED'] },
        OR: [{ sprintId: null }, { sprint: { status: { not: 'CLOSED' } } }]
      },
      include: WORK_ITEM_INCLUDE,
      orderBy: [{ updatedAt: 'desc' }],
      take: 60
    }),
    prisma.workItem.findMany({
      where: {
        createdById: userId,
        status: { notIn: ['COMPLETED', 'RELEASED'] },
        OR: [{ sprintId: null }, { sprint: { status: { not: 'CLOSED' } } }]
      },
      include: WORK_ITEM_INCLUDE,
      orderBy: [{ updatedAt: 'desc' }],
      take: 24
    })
  ])

  const targetSprint =
    sprints.find((s) => s.status === 'ACTIVE') ??
    sprints.find((s) => s.status === 'PLANNED') ??
    sprints[0] ??
    null

  const sprintItemsRaw = targetSprint
    ? await prisma.workItem.findMany({
        where: { sprintId: targetSprint.id },
        include: WORK_ITEM_INCLUDE,
        orderBy: [{ sortOrder: 'asc' }, { updatedAt: 'desc' }]
      })
    : []

  const sprintItems = sprintItemsRaw.map(formatWorkItem)
  const activeSprintId = targetSprint?.id ?? null

  // Sprint summary
  let sprintSummary: WorkbenchSprintSummaryDTO | null = null
  if (targetSprint) {
    const startStr = formatDateOnly(targetSprint.startDate)
    const endStr = formatDateOnly(targetSprint.endDate)
    const today = dayjs().startOf('day')
    const startDay = dayjs(startStr)
    const endDay = dayjs(endStr)
    const totalDays = Math.max(1, endDay.diff(startDay, 'day') + 1)
    const daysRemaining = endDay.diff(today, 'day')
    const elapsedDays = Math.min(totalDays, Math.max(0, today.diff(startDay, 'day') + 1))

    const total = sprintItems.length
    const released = sprintItems.filter((i) => i.status === 'RELEASED').length
    const completed = sprintItems.filter((i) => i.status === 'COMPLETED').length
    const pendingRelease = sprintItems.filter((i) => i.status === 'PENDING_RELEASE').length
    const inProgress = sprintItems.filter((i) => i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING').length
    const notStarted = sprintItems.filter((i) => i.status === 'NOT_STARTED' || i.status === 'UNSCHEDULED').length
    const carriedOver = sprintItems.filter((i) => i.carryOverCount > 0 && !DONE_STATUS_SET.has(i.status)).length
    const unassigned = sprintItems.filter((i) => i.ownerId === null && !DONE_STATUS_SET.has(i.status)).length
    const p0Open = sprintItems.filter((i) => i.priority === 'P0' && !DONE_STATUS_SET.has(i.status)).length
    const doneTotal = released + completed

    sprintSummary = {
      id: targetSprint.id,
      name: targetSprint.name,
      startDate: startStr,
      endDate: endStr,
      status: targetSprint.status,
      goal: targetSprint.goal,
      daysRemaining,
      totalDays,
      elapsedDays,
      total,
      released,
      completed,
      pendingRelease,
      inProgress,
      notStarted,
      carriedOver,
      unassigned,
      p0Open,
      completionRate: total > 0 ? Math.round((doneTotal / total) * 100) : 0,
      releaseRate: total > 0 ? Math.round((released / total) * 100) : 0
    }
  }

  // My stats in current sprint + overall open
  const myActiveSprintItems = sprintItems.filter((i) => i.ownerId === userId)
  const myActiveTotal = myActiveSprintItems.length
  const myActiveReleased = myActiveSprintItems.filter((i) => i.status === 'RELEASED').length
  const myActiveCompleted = myActiveSprintItems.filter((i) => i.status === 'COMPLETED').length
  const myActiveDone = myActiveReleased + myActiveCompleted
  const myActivePendingRelease = myActiveSprintItems.filter((i) => i.status === 'PENDING_RELEASE').length
  const myActiveInProgress = myActiveSprintItems.filter(
    (i) => i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING'
  ).length
  const myActiveNotStarted = myActiveSprintItems.filter(
    (i) => i.status === 'NOT_STARTED' || i.status === 'UNSCHEDULED'
  ).length
  const myActiveOpen = myActiveTotal - myActiveDone

  const myOpenFormatted = sortMyWorkItems(myOpenRaw.map(formatWorkItem), activeSprintId)
  const myCreatedFormatted = sortMyWorkItems(myCreatedOpenRaw.map(formatWorkItem), activeSprintId)

  const myStats = {
    activeTotal: myActiveTotal,
    activeDone: myActiveDone,
    activeReleased: myActiveReleased,
    activePendingRelease: myActivePendingRelease,
    activeInProgress: myActiveInProgress,
    activeNotStarted: myActiveNotStarted,
    activeOpen: myActiveOpen,
    activeCompletionRate: myActiveTotal > 0 ? Math.round((myActiveDone / myActiveTotal) * 100) : 0,
    allOpenTotal: myOpenFormatted.length,
    p0Open: myOpenFormatted.filter((i) => i.priority === 'P0').length,
    bugOpen: myOpenFormatted.filter((i) => i.type === 'BUG').length,
    carriedOverOpen: myOpenFormatted.filter((i) => i.carryOverCount > 0).length,
    createdOpen: myCreatedFormatted.length
  }

  // Team lists from current sprint
  const riskItemsAll = sortRiskWorkItems(
    sprintItems.filter((i) => !DONE_STATUS_SET.has(i.status) && (i.priority === 'P0' || i.carryOverCount > 0))
  )
  const pendingReleaseAll = [...sprintItems.filter((i) => i.status === 'PENDING_RELEASE')].sort((a, b) => {
    const aMine = a.ownerId === userId ? 0 : 1
    const bMine = b.ownerId === userId ? 0 : 1
    if (aMine !== bMine) return aMine - bMine
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    if (pDiff !== 0) return pDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
  const unassignedAll = sortRiskWorkItems(
    sprintItems.filter((i) => i.ownerId === null && !DONE_STATUS_SET.has(i.status))
  )

  const teamStats = {
    riskOpenCount: riskItemsAll.length,
    carriedOverOpenCount: sprintItems.filter((i) => i.carryOverCount > 0 && !DONE_STATUS_SET.has(i.status)).length,
    p0OpenCount: sprintItems.filter((i) => i.priority === 'P0' && !DONE_STATUS_SET.has(i.status)).length,
    pendingReleaseCount: pendingReleaseAll.length,
    unassignedOpenCount: unassignedAll.length
  }

  // Project progress in current sprint
  const projectMap = new Map<number, WorkbenchProjectProgressDTO>()
  for (const item of sprintItems) {
    if (!projectMap.has(item.projectId)) {
      projectMap.set(item.projectId, {
        projectId: item.projectId,
        projectName: item.project?.name || `项目 #${item.projectId}`,
        color: item.project?.color || '#2563eb',
        total: 0,
        released: 0,
        completed: 0,
        inProgress: 0,
        pendingRelease: 0,
        notStarted: 0,
        done: 0,
        completionRate: 0,
        myOpen: 0,
        myTotal: 0
      })
    }
    const p = projectMap.get(item.projectId)!
    p.total++
    if (item.status === 'RELEASED') {
      p.released++
      p.done++
    } else if (item.status === 'COMPLETED') {
      p.completed++
      p.done++
    } else if (item.status === 'PENDING_RELEASE') {
      p.pendingRelease++
    } else if (item.status === 'IN_PROGRESS' || item.status === 'INTEGRATING') {
      p.inProgress++
    } else {
      p.notStarted++
    }
    if (item.ownerId === userId) {
      p.myTotal++
      if (!DONE_STATUS_SET.has(item.status)) p.myOpen++
    }
  }
  const projectProgress = Array.from(projectMap.values())
    .map((p) => ({
      ...p,
      completionRate: p.total > 0 ? Math.round((p.done / p.total) * 100) : 0
    }))
    .sort((a, b) => b.total - a.total || a.projectName.localeCompare(b.projectName, 'zh-CN'))
    .slice(0, 10)

  // Member loads (admin view)
  let memberLoads: WorkbenchMemberLoadDTO[] = []
  if (includeMemberLoads) {
    const memberMap = new Map<string, WorkbenchMemberLoadDTO>()
    for (const item of sprintItems) {
      const key = item.ownerId ? String(item.ownerId) : 'unassigned'
      if (!memberMap.has(key)) {
        memberMap.set(key, {
          ownerId: item.ownerId,
          ownerName: item.owner?.realName || '未分配',
          total: 0,
          released: 0,
          completed: 0,
          pendingRelease: 0,
          inProgress: 0,
          notStarted: 0,
          carriedOver: 0,
          openCount: 0
        })
      }
      const m = memberMap.get(key)!
      m.total++
      if (item.status === 'RELEASED') m.released++
      else if (item.status === 'COMPLETED') m.completed++
      else if (item.status === 'PENDING_RELEASE') {
        m.pendingRelease++
        m.openCount++
      } else if (item.status === 'IN_PROGRESS' || item.status === 'INTEGRATING') {
        m.inProgress++
        m.openCount++
      } else {
        m.notStarted++
        m.openCount++
      }
      if (item.carryOverCount > 0 && !DONE_STATUS_SET.has(item.status)) {
        m.carriedOver++
      }
    }
    memberLoads = Array.from(memberMap.values())
      .sort((a, b) => {
        if (a.ownerId === null && b.ownerId !== null) return 1
        if (b.ownerId === null && a.ownerId !== null) return -1
        return b.openCount - a.openCount || b.total - a.total
      })
      .slice(0, 10)
  }

  return {
    sprint: sprintSummary,
    workItems: {
      backlogCount,
      myStats,
      teamStats,
      myItems: myOpenFormatted.slice(0, 20),
      myCreatedItems: myCreatedFormatted.slice(0, 12),
      pendingReleaseItems: pendingReleaseAll.slice(0, 12),
      riskItems: riskItemsAll.slice(0, 15),
      unassignedItems: includeMemberLoads ? unassignedAll.slice(0, 12) : [],
      projectProgress,
      memberLoads
    }
  }
}

async function loadFeedbackSection(): Promise<WorkbenchFeedbackSectionDTO> {
  const [totalBoards, pendingCount, confirmedUnlinkedCount, inProgressCount, publicFormPendingCount, attentionRaw] =
    await Promise.all([
      prisma.customerFeedbackBoard.count({ where: { isArchived: false } }),
      prisma.customerFeedbackItem.count({
        where: { status: 'PENDING', board: { isArchived: false } }
      }),
      prisma.customerFeedbackItem.count({
        where: {
          status: 'CONFIRMED',
          board: { isArchived: false }
        }
      }),
      prisma.customerFeedbackItem.count({
        where: {
          status: { in: ['SCHEDULED', 'IN_PROGRESS'] },
          board: { isArchived: false }
        }
      }),
      prisma.customerFeedbackItem.count({
        where: {
          status: 'PENDING',
          source: 'PUBLIC_FORM',
          board: { isArchived: false }
        }
      }),
      prisma.customerFeedbackItem.findMany({
        where: {
          board: { isArchived: false },
          status: { in: ['PENDING', 'CONFIRMED'] }
        },
        include: {
          board: { select: { id: true, name: true, code: true, color: true } },
          _count: { select: { workItemLinks: true } }
        },
        orderBy: [{ updatedAt: 'desc' }],
        take: 24
      })
    ])

  const sortedAttention = [...attentionRaw]
    .sort((a, b) => {
      // PENDING before CONFIRMED, PUBLIC_FORM first, P0 first, newest first
      const stA = a.status === 'PENDING' ? 0 : 1
      const stB = b.status === 'PENDING' ? 0 : 1
      if (stA !== stB) return stA - stB

      const srcA = a.source === 'PUBLIC_FORM' ? 0 : 1
      const srcB = b.source === 'PUBLIC_FORM' ? 0 : 1
      if (srcA !== srcB) return srcA - srcB

      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      if (pDiff !== 0) return pDiff

      return b.reportedAt.getTime() - a.reportedAt.getTime() || b.id - a.id
    })
    .slice(0, 6)

  return {
    totalBoards,
    pendingCount,
    confirmedUnlinkedCount,
    inProgressCount,
    publicFormPendingCount,
    attentionItems: sortedAttention.map((item) => ({
      id: item.id,
      boardId: item.boardId,
      boardName: item.board.name,
      boardCode: item.board.code,
      boardColor: item.board.color,
      seqNo: item.seqNo,
      displayCode: formatFeedbackDisplayCode(item.board.code, item.seqNo),
      type: item.type,
      priority: item.priority,
      status: item.status,
      source: item.source,
      reporterName: item.reporterName,
      reportedAt: formatDateOnly(item.reportedAt),
      contentSummary: formatRichTextSummary(item.content, 90),
      linkedCount: item._count.workItemLinks
    }))
  }
}

async function loadAssetsSection(
  user: Parameters<typeof hasPermission>[0]
): Promise<WorkbenchAssetsSectionDTO> {
  const canViewServers = hasPermission(user, 'asset:server:view')
  const canViewServices = hasPermission(user, 'asset:service:view')
  const canViewMinis = hasPermission(user, 'asset:miniprogram:view')
  const canViewDomains = hasPermission(user, 'asset:domain:view')
  const canViewClouds = hasPermission(user, 'asset:cloud_account:view')

  const [servers, services, minis, domains, clouds] = await Promise.all([
    canViewServers
      ? prisma.assetServer.findMany({
          select: { id: true, name: true, ip: true, env: true, status: true, expireAt: true }
        })
      : [],
    canViewServices ? prisma.assetService.findMany({ select: { hostIp: true } }) : [],
    canViewMinis
      ? prisma.assetMiniProgram.findMany({
          select: { id: true, name: true, customerName: true, appId: true, annualReviewDate: true }
        })
      : [],
    canViewDomains
      ? prisma.assetDomain.findMany({
          select: {
            id: true,
            domainName: true,
            provider: true,
            syncStatus: true,
            expireAt: true,
            cloudAccountId: true
          }
        })
      : [],
    canViewClouds ? prisma.assetCloudAccount.count() : null
  ])

  const alerts: WorkbenchAssetAlertDTO[] = []

  let serverExpiring = 0
  let serverExpired = 0
  let deprecated = 0
  for (const s of servers) {
    if (s.status === 'DEPRECATED') deprecated++
    const { daysToExpire, expireUrgency } = serverExpiry(s)
    if (expireUrgency === 'EXPIRED') serverExpired++
    else if (expireUrgency === 'URGENT' || expireUrgency === 'WARNING') serverExpiring++
    if (isWarning(expireUrgency)) {
      alerts.push({
        kind: 'server',
        id: s.id,
        title: s.name,
        subtitle: s.ip,
        expireAt: s.expireAt ? formatDateOnly(s.expireAt) : null,
        daysLeft: daysToExpire,
        urgency: expireUrgency,
        routePath: '/assets/servers'
      })
    }
  }

  let miniExpiring = 0
  let miniExpired = 0
  for (const m of minis) {
    const { daysToReview, reviewUrgency } = miniExpiry(m)
    if (reviewUrgency === 'EXPIRED') miniExpired++
    else if (reviewUrgency === 'EXPIRING') miniExpiring++
    if (isWarning(reviewUrgency)) {
      alerts.push({
        kind: 'miniProgram',
        id: m.id,
        title: m.name,
        subtitle: m.customerName || m.appId,
        expireAt: m.annualReviewDate ? formatDateOnly(m.annualReviewDate) : null,
        daysLeft: daysToReview,
        urgency: reviewUrgency,
        routePath: '/assets/miniprograms'
      })
    }
  }

  let domainExpiring = 0
  let domainExpired = 0
  let activeDomains = 0
  const domainAccounts = new Set<number>()
  for (const d of domains) {
    if (d.syncStatus === 'ACTIVE') activeDomains++
    if (d.cloudAccountId != null) domainAccounts.add(d.cloudAccountId)
    const { daysToExpire, expireUrgency } = domainExpiry(d)
    if (expireUrgency === 'EXPIRED') domainExpired++
    else if (expireUrgency === 'URGENT' || expireUrgency === 'WARNING') domainExpiring++
    if (isWarning(expireUrgency)) {
      alerts.push({
        kind: 'domain',
        id: d.id,
        title: d.domainName,
        subtitle: d.provider || '域名到期',
        expireAt: d.expireAt ? formatDateOnly(d.expireAt) : null,
        daysLeft: daysToExpire,
        urgency: expireUrgency,
        routePath: '/assets/domains'
      })
    }
  }

  const totalExpiredCount = serverExpired + miniExpired + domainExpired
  const totalWarningCount = totalExpiredCount + serverExpiring + miniExpiring + domainExpiring

  return {
    summary: {
      servers: {
        total: servers.length,
        active: servers.length - deprecated,
        deprecated,
        expiringCount: serverExpiring,
        expiredCount: serverExpired
      },
      services: {
        total: services.length,
        hostCount: new Set(services.map((s) => s.hostIp)).size
      },
      miniPrograms: {
        total: minis.length,
        expiringCount: miniExpiring,
        expiredCount: miniExpired
      },
      domains: {
        total: domains.length,
        active: activeDomains,
        expiringCount: domainExpiring,
        expiredCount: domainExpired,
        accountCount: domainAccounts.size
      },
      cloudAccounts: clouds === null ? null : { total: clouds }
    },
    totalWarningCount,
    totalExpiredCount,
    alerts: sortAssetAlerts(alerts).slice(0, 10)
  }
}

async function loadDevopsSection(
  userId: number,
  flags: { canViewRepos: boolean; canViewDeploy: boolean; canTriggerDeploy: boolean }
): Promise<WorkbenchDevopsSectionDTO> {
  const binding = await prisma.userYunxiaoBinding.findUnique({
    where: { userId },
    select: {
      orgId: true,
      orgName: true,
      yunxiaoName: true,
      yunxiaoUsername: true
    }
  })

  return {
    bound: Boolean(binding),
    orgId: binding?.orgId ?? null,
    orgName: binding?.orgName ?? null,
    yunxiaoName: binding?.yunxiaoName ?? null,
    yunxiaoUsername: binding?.yunxiaoUsername ?? null,
    canViewRepos: flags.canViewRepos,
    canViewDeploy: flags.canViewDeploy,
    canTriggerDeploy: flags.canTriggerDeploy
  }
}

async function loadActivities(
  userId: number,
  flags: { canViewWorkItems: boolean; canViewFeedback: boolean }
): Promise<WorkbenchActivityDTO[]> {
  const [workItemLogs, feedbackLogs] = await Promise.all([
    flags.canViewWorkItems
      ? prisma.workItemLog.findMany({
          take: 14,
          orderBy: { createdAt: 'desc' },
          include: {
            operator: { select: { id: true, realName: true } },
            workItem: {
              select: {
                id: true,
                code: true,
                description: true,
                ownerId: true,
                createdById: true,
                sprintId: true,
                project: { select: { color: true } }
              }
            }
          }
        })
      : [],
    flags.canViewFeedback
      ? prisma.customerFeedbackLog.findMany({
          take: 10,
          orderBy: { createdAt: 'desc' },
          include: {
            operator: { select: { id: true, realName: true } },
            feedback: {
              select: {
                id: true,
                boardId: true,
                seqNo: true,
                content: true,
                createdById: true,
                board: { select: { name: true, code: true, color: true, ownerId: true } }
              }
            }
          }
        })
      : []
  ])

  const merged: WorkbenchActivityDTO[] = []

  for (const log of workItemLogs) {
    const { actionLabel, detail } = describeWorkItemLog(log)
    const wi = log.workItem
    merged.push({
      id: `wi-${log.id}`,
      domain: 'work_item',
      operatorName: log.operator?.realName || '系统',
      actionLabel,
      targetCode: wi.code,
      targetTitle: formatRichTextSummary(wi.description, 56),
      detail,
      color: wi.project?.color || '#2563eb',
      relatedToMe:
        log.operatorId === userId || wi.ownerId === userId || wi.createdById === userId,
      createdAt: log.createdAt.toISOString(),
      route: wi.sprintId
        ? { path: '/sprints', query: { sprintId: String(wi.sprintId) } }
        : { path: '/backlog' }
    })
  }

  for (const log of feedbackLogs) {
    const { actionLabel, detail } = describeFeedbackLog(log)
    const fb = log.feedback
    merged.push({
      id: `fb-${log.id}`,
      domain: 'feedback',
      operatorName: log.operator?.realName || log.operatorLabel || '系统',
      actionLabel,
      targetCode: formatFeedbackDisplayCode(fb.board.code, fb.seqNo),
      targetTitle: formatRichTextSummary(fb.content, 56),
      detail,
      color: fb.board.color || '#2563eb',
      relatedToMe:
        log.operatorId === userId || fb.createdById === userId || fb.board.ownerId === userId,
      createdAt: log.createdAt.toISOString(),
      route: {
        path: '/customer-feedback',
        query: { boardId: String(fb.boardId), feedbackId: String(fb.id) }
      }
    })
  }

  return merged
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 15)
}
