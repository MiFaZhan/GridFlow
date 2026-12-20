import crypto from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  canManageAllWorkItems,
  feedbackTypeToWorkItemType,
  formatFeedbackDisplayCode,
  formatRichTextSummary,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  hasPermission,
  mergeAttachmentsIntoRichText,
  parseRichContent,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackBoardStatsDTO,
  type CustomerFeedbackItemDTO,
  type CustomerReleaseDTO,
  type FeedbackStatus,
  type FeedbackType,
  type PublicCustomerReleaseDTO,
  type PublicFeedbackBoardDTO,
  type PublicFeedbackItemDTO,
  type TencentDocsBatchAnalyzeDocDTO,
  type TencentDocsBatchAnalyzeResponse,
  type TencentDocsBatchCommitResponse,
  type TencentDocsBatchCommitResultItemDTO,
  type WorkItemPriority,
  type WorkItemStatus
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { allocateWorkItemCodes } from '../../lib/code-gen.js'
import { formatDateOnly, formatWorkItem, WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { nameToFullPinyinUsername } from '../../lib/pinyin.js'
import { clientIp } from '../../lib/request-meta.js'
import { HuaweiObsError } from '../storage/huawei-obs.js'
import {
  isPrimaryObsReady,
  uploadAttachmentBufferToPrimaryObs,
  uploadImageBufferToPrimaryObs
} from '../storage/routes.js'
import { notifyDingTalkPublicFeedback } from './dingtalk.js'
import {
  analyzeFeedbackSheets,
  buildFeedbackContentFingerprint,
  buildFeedbackExcelExportBuffer,
  deriveBoardNameFromDocTitle,
  parseFeedbackExcelBuffer
} from './excel.js'
import { HttpError } from '../../lib/errors.js'
import { runWithImportReceipt } from '../../lib/idempotency.js'
import { lockSprints } from '../sprints/locks.js'
import { projectSortAllocator } from '../work-items/service.js'
import { assertFeedbackReferences, loadReleaseItems } from './ownership.js'
import { findLeakedInternalAttachments, sanitizePublicCustomerReply } from './attachment-guard.js'
import { syncFeedbackStatusById } from './sync.js'
import {
  clearTencentDocsToken,
  extractTencentDocFileId,
  extractTencentDocLinks,
  fetchTencentDocTables,
  getTencentDocsAuthStatus,
  pollTencentDocsOAuth,
  resolveTencentDocsToken,
  saveTencentDocsToken,
  startTencentDocsOAuth,
  TencentDocsError,
  verifyTencentDocsToken
} from './tencent-docs.js'

const feedbackTypeEnum = z.enum(['REQ', 'BUG', 'OPT', 'CONSULT'])
const feedbackPriorityEnum = z.enum(['P0', 'P1', 'P2'])
const feedbackStatusEnum = z.enum([
  'PENDING',
  'CONFIRMED',
  'SCHEDULED',
  'IN_PROGRESS',
  'COMPLETED',
  'RELEASED',
  'DEFERRED',
  'REJECTED'
])
const workItemTypeEnum = z.enum(['REQ', 'BUG', 'RESEARCH', 'OTHER'])

const createBoardSchema = z.object({
  name: z.string().trim().min(1, '请输入客户/反馈本名称').max(100),
  code: z.string().trim().max(32).optional(),
  defaultProjectId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  color: z.string().trim().min(4).max(20).default('#2563eb'),
  externalDocUrl: z.string().trim().max(512).nullable().optional(),
  autoReleaseOnWorkItemsDone: z.boolean().default(true),
  shareEnabled: z.boolean().default(false),
  sharePasscode: z.string().trim().max(32).nullable().optional(),
  allowPublicSubmit: z.boolean().default(false),
  sortOrder: z.number().int().optional(),
  sections: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        defaultProjectId: z.number().int().positive().nullable().optional()
      })
    )
    .max(20)
    .optional()
})

const updateBoardSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  code: z.string().trim().min(1).max(32).optional(),
  defaultProjectId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  color: z.string().trim().min(4).max(20).optional(),
  externalDocUrl: z.string().trim().max(512).nullable().optional(),
  autoReleaseOnWorkItemsDone: z.boolean().optional(),
  shareEnabled: z.boolean().optional(),
  sharePasscode: z.string().trim().max(32).nullable().optional(),
  allowPublicSubmit: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  isArchived: z.boolean().optional()
})

const createSectionSchema = z.object({
  name: z.string().trim().min(1, '请输入专题名称').max(100),
  defaultProjectId: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().optional()
})

const updateSectionSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  defaultProjectId: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().optional()
})

const createFeedbackItemSchema = z.object({
  boardId: z.number().int().positive('请选择客户反馈本'),
  sectionId: z.number().int().positive().nullable().optional(),
  moduleName: z.string().trim().max(100).default(''),
  reporterName: z.string().trim().max(64).default(''),
  reporterContact: z.string().trim().max(128).nullable().optional(),
  reportedAt: z.string().trim().optional(),
  type: feedbackTypeEnum.default('REQ'),
  content: z.string().trim().min(1, '请输入需求/问题描述'),
  priority: feedbackPriorityEnum.default('P1'),
  status: feedbackStatusEnum.optional(),
  plannedReleaseHint: z.string().trim().max(120).nullable().optional(),
  estimatedDays: z.number().min(0).max(999).nullable().optional(),
  customerReply: z.string().trim().nullable().optional(),
  internalNote: z.string().trim().nullable().optional()
})

const batchCreateFeedbackSchema = z.object({
  boardId: z.number().int().positive('请选择客户反馈本'),
  sectionId: z.number().int().positive().nullable().optional(),
  items: z
    .array(
      z.object({
        moduleName: z.string().trim().max(100).default(''),
        reporterName: z.string().trim().max(64).default(''),
        reportedAt: z.string().trim().optional(),
        type: feedbackTypeEnum.default('REQ'),
        content: z.string().trim().min(1),
        priority: feedbackPriorityEnum.default('P1'),
        status: feedbackStatusEnum.optional(),
        customerReply: z.string().trim().nullable().optional(),
        internalNote: z.string().trim().nullable().optional()
      })
    )
    .min(1, '至少添加一条反馈')
    .max(200, '单次最多批量创建 200 条')
})

const updateFeedbackItemSchema = z.object({
  sectionId: z.number().int().positive().nullable().optional(),
  moduleName: z.string().trim().max(100).optional(),
  reporterName: z.string().trim().max(64).optional(),
  reporterContact: z.string().trim().max(128).nullable().optional(),
  reportedAt: z.string().trim().optional(),
  type: feedbackTypeEnum.optional(),
  content: z.string().trim().min(1, '需求/问题描述不能为空').optional(),
  priority: feedbackPriorityEnum.optional(),
  status: feedbackStatusEnum.optional(),
  autoSyncStatus: z.boolean().optional(),
  plannedReleaseHint: z.string().trim().max(120).nullable().optional(),
  estimatedDays: z.number().min(0).max(999).nullable().optional(),
  customerReply: z.string().trim().nullable().optional(),
  internalNote: z.string().trim().nullable().optional(),
  releaseId: z.number().int().positive().nullable().optional()
})

const batchUpdateFeedbackSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要操作的反馈'),
  data: z
    .object({
      sectionId: z.number().int().positive().nullable().optional(),
      priority: feedbackPriorityEnum.optional(),
      type: feedbackTypeEnum.optional(),
      status: feedbackStatusEnum.optional(),
      plannedReleaseHint: z.string().trim().max(120).nullable().optional(),
      customerReply: z.string().trim().nullable().optional()
    })
    .refine((d) => Object.values(d).some((v) => v !== undefined), '请至少指定一个要修改的字段')
})

const convertFeedbackSchema = z.object({
  plannedReleaseHint: z.string().trim().max(120).nullable().optional(),
  tasks: z
    .array(
      z.object({
        projectId: z.number().int().positive('请选择目标研发项目'),
        moduleName: z.string().trim().max(100).default(''),
        type: workItemTypeEnum.default('REQ'),
        description: z.string().trim().min(1, '请输入研发需求描述'),
        priority: feedbackPriorityEnum.default('P1'),
        ownerId: z.number().int().positive().nullable().optional(),
        sprintId: z.number().int().positive().nullable().optional(),
        remark: z.string().trim().nullable().optional()
      })
    )
    .min(1, '至少创建一条研发需求')
    .max(20, '单次最多拆分为 20 条研发需求')
})

const batchConvertSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请选择要转入研发的反馈'),
  fallbackProjectId: z.number().int().positive().nullable().optional(),
  sprintId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  plannedReleaseHint: z.string().trim().max(120).nullable().optional(),
  skipAlreadyLinked: z.boolean().default(true)
})

const linkWorkItemSchema = z.object({
  workItemId: z.number().int().positive('请选择要关联的研发需求')
})

const createReleaseSchema = z.object({
  version: z.string().trim().min(1, '请输入发布版本号').max(64),
  releasedAt: z.string().trim().optional(),
  summary: z.string().trim().min(1, '请输入发布内容说明'),
  feedbackItemIds: z.array(z.number().int().positive()).default([])
})

const updateReleaseSchema = z.object({
  version: z.string().trim().min(1).max(64).optional(),
  releasedAt: z.string().trim().optional(),
  summary: z.string().trim().min(1).optional(),
  feedbackItemIds: z.array(z.number().int().positive()).optional()
})

const importItemSchema = z.object({
  sectionName: z.string().trim().max(100),
  moduleName: z.string().trim().max(100).default(''),
  reporterName: z.string().trim().max(64).default(''),
  content: z.string().trim().min(1),
  reportedAt: z.string().trim(),
  type: feedbackTypeEnum.default('REQ'),
  priority: feedbackPriorityEnum.default('P1'),
  status: feedbackStatusEnum.default('PENDING'),
  plannedReleaseHint: z.string().trim().max(120).nullable().optional(),
  customerReply: z.string().trim().nullable().optional(),
  internalNote: z.string().trim().nullable().optional()
})

const importReleaseSchema = z.object({
  version: z.string().trim().min(1).max(64),
  releasedAt: z.string().trim(),
  summary: z.string().trim().min(1)
})

const importCommitSchema = z.object({
  importId: z.string().uuid().optional(),
  conflictStrategy: z.enum(['skip', 'overwrite']).default('skip'),
  externalDocUrl: z.string().trim().max(512).nullable().optional(),
  items: z.array(importItemSchema),
  releases: z.array(importReleaseSchema).default([])
})

const tencentDocPollSchema = z.object({
  code: z.string().trim().min(8).max(64)
})

const tencentDocSaveTokenSchema = z.object({
  token: z.string().trim().min(12, '请输入完整的腾讯文档 Token').max(512)
})

const tencentDocPreviewSchema = z.object({
  url: z.string().trim().max(1000).optional()
})

const tencentDocsBatchAnalyzeSchema = z.object({
  text: z.string().max(20000).optional(),
  urls: z.array(z.string().trim().max(1000)).max(20).optional()
})

const tencentDocsBatchCommitSchema = z.object({
  importId: z.string().uuid().optional(),
  boards: z
    .array(
      z.object({
        mode: z.enum(['create', 'append']),
        boardId: z.number().int().positive().nullable().optional(),
        boardName: z.string().trim().max(100).optional(),
        defaultProjectId: z.number().int().positive().nullable().optional(),
        autoReleaseOnWorkItemsDone: z.boolean().optional(),
        externalDocUrl: z.string().trim().max(512).nullable().optional(),
        conflictStrategy: z.enum(['skip', 'overwrite']).default('skip'),
        items: z.array(importItemSchema),
        releases: z.array(importReleaseSchema).default([])
      })
    )
    .min(1, '请至少选择一个客户文档进行导入')
    .max(20, '单次最多批量导入 20 份文档')
})

const publicSubmitSchema = z.object({
  sectionId: z.number().int().positive().nullable().optional(),
  moduleName: z.string().trim().max(100).default(''),
  reporterName: z.string().trim().min(1, '请填写您的姓名或科室').max(64),
  reporterContact: z.string().trim().max(128).nullable().optional(),
  type: feedbackTypeEnum.default('REQ'),
  priority: feedbackPriorityEnum.default('P1'),
  content: z.string().trim().min(2, '请详细描述您的问题或建议').max(8000)
})

const FEEDBACK_ITEM_INCLUDE = {
  board: { select: { id: true, name: true, code: true, color: true } },
  section: { select: { id: true, boardId: true, name: true } },
  release: { select: { id: true, boardId: true, version: true } },
  createdBy: { select: { id: true, realName: true } },
  workItemLinks: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      workItem: {
        select: {
          id: true,
          code: true,
          projectId: true,
          project: { select: { name: true, color: true } },
          moduleName: true,
          type: true,
          description: true,
          priority: true,
          status: true,
          sprintId: true,
          sprint: { select: { name: true } },
          ownerId: true,
          owner: { select: { realName: true } }
        }
      }
    }
  }
} satisfies Prisma.CustomerFeedbackItemInclude

type FeedbackItemWithRel = Prisma.CustomerFeedbackItemGetPayload<{
  include: typeof FEEDBACK_ITEM_INCLUDE
}>

function formatFeedbackItem(item: FeedbackItemWithRel): CustomerFeedbackItemDTO {
  return {
    id: item.id,
    boardId: item.boardId,
    boardName: item.board.name,
    boardCode: item.board.code,
    boardColor: item.board.color,
    sectionId: item.section?.boardId === item.boardId ? item.section.id : null,
    sectionName: item.section?.boardId === item.boardId ? item.section.name : null,
    seqNo: item.seqNo,
    displayCode: formatFeedbackDisplayCode(item.board.code, item.seqNo),
    moduleName: item.moduleName,
    reporterName: item.reporterName,
    reporterContact: item.reporterContact,
    reportedAt: formatDateOnly(item.reportedAt),
    type: item.type,
    content: item.content,
    priority: item.priority,
    status: item.status,
    autoSyncStatus: item.autoSyncStatus,
    plannedReleaseHint: item.plannedReleaseHint,
    estimatedDays: item.estimatedDays !== null ? Number(item.estimatedDays) : null,
    customerReply: item.customerReply,
    internalNote: item.internalNote,
    releaseId: item.release?.boardId === item.boardId ? item.release.id : null,
    releaseVersion: item.release?.boardId === item.boardId ? item.release.version : null,
    source: item.source,
    closedAt: item.closedAt ? item.closedAt.toISOString() : null,
    sortOrder: item.sortOrder,
    createdById: item.createdById,
    createdByName: item.createdBy?.realName ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    linkedWorkItems: item.workItemLinks.map((l) => ({
      linkId: l.id,
      workItemId: l.workItem.id,
      code: l.workItem.code,
      projectId: l.workItem.projectId,
      projectName: l.workItem.project.name,
      projectColor: l.workItem.project.color,
      moduleName: l.workItem.moduleName,
      type: l.workItem.type,
      description: l.workItem.description,
      priority: l.workItem.priority,
      status: l.workItem.status,
      sprintId: l.workItem.sprintId,
      sprintName: l.workItem.sprint?.name ?? null,
      ownerId: l.workItem.ownerId,
      ownerName: l.workItem.owner?.realName ?? null
    }))
  }
}

function toPublicFeedbackItem(item: FeedbackItemWithRel): PublicFeedbackItemDTO {
  return {
    id: item.id,
    seqNo: item.seqNo,
    displayCode: formatFeedbackDisplayCode(item.board.code, item.seqNo),
    sectionId: item.section?.boardId === item.boardId ? item.section.id : null,
    sectionName: item.section?.boardId === item.boardId ? item.section.name : null,
    moduleName: item.moduleName,
    reporterName: item.reporterName,
    reportedAt: formatDateOnly(item.reportedAt),
    type: item.type,
    content: item.content,
    priority: item.priority,
    status: item.status,
    plannedReleaseHint: item.plannedReleaseHint,
    customerReply: sanitizePublicCustomerReply(item.customerReply, item.internalNote),
    releaseId: item.release?.boardId === item.boardId ? item.release.id : null,
    releaseVersion: item.release?.boardId === item.boardId ? item.release.version : null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString()
  }
}

function computeStats(
  rows: Array<{ status: FeedbackStatus; linkCount: number }>
): CustomerFeedbackBoardStatsDTO {
  const stats: CustomerFeedbackBoardStatsDTO = {
    total: rows.length,
    pending: 0,
    confirmed: 0,
    confirmedUnlinked: 0,
    scheduled: 0,
    inProgress: 0,
    completed: 0,
    released: 0,
    deferred: 0,
    rejected: 0,
    resolutionRate: 0
  }

  for (const r of rows) {
    switch (r.status) {
      case 'PENDING':
        stats.pending++
        break
      case 'CONFIRMED':
        stats.confirmed++
        if (r.linkCount === 0) stats.confirmedUnlinked++
        break
      case 'SCHEDULED':
        stats.scheduled++
        break
      case 'IN_PROGRESS':
        stats.inProgress++
        break
      case 'COMPLETED':
        stats.completed++
        break
      case 'RELEASED':
        stats.released++
        break
      case 'DEFERRED':
        stats.deferred++
        break
      case 'REJECTED':
        stats.rejected++
        break
    }
  }

  const effectiveDenominator = stats.total - stats.rejected
  const resolved = stats.released + stats.completed
  stats.resolutionRate =
    effectiveDenominator > 0 ? Math.round((resolved / effectiveDenominator) * 100) : 0

  return stats
}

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

function toDateObj(raw?: string): Date {
  if (raw && /^\d{4}-\d{2}-\d{2}/.test(raw.trim())) {
    const d = dayjs(raw.trim().slice(0, 10))
    if (d.isValid()) return new Date(`${d.format('YYYY-MM-DD')}T00:00:00.000Z`)
  }
  const today = dayjs().format('YYYY-MM-DD')
  return new Date(`${today}T00:00:00.000Z`)
}

function generateShareToken(): string {
  return crypto.randomBytes(16).toString('hex')
}

function safeEqualPasscode(expected: string, actual: string): boolean {
  const a = crypto.createHash('sha256').update(expected, 'utf8').digest()
  const b = crypto.createHash('sha256').update(actual, 'utf8').digest()
  return crypto.timingSafeEqual(a, b)
}

function suggestBoardCode(name: string): string {
  const pinyin = nameToFullPinyinUsername(name, 1)
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
  const base = (pinyin || 'CUST').slice(0, 8)
  return base
}

async function ensureUniqueBoardCode(
  db: Prisma.TransactionClient | typeof defaultPrisma,
  rawCode: string,
  excludeId?: number
): Promise<string> {
  const clean = rawCode.replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase().slice(0, 24) || 'CUST'
  let candidate = clean
  for (let i = 1; i <= 50; i++) {
    const exists = await db.customerFeedbackBoard.findFirst({
      where: { code: candidate, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true }
    })
    if (!exists) return candidate
    candidate = `${clean.slice(0, 20)}${i}`
  }
  return `${clean.slice(0, 16)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`
}

// Per-IP sliding window rate limiter for public endpoints
const publicRateBuckets = new Map<string, number[]>()

function checkPublicRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now()
  const cutoff = now - windowMs
  const existing = (publicRateBuckets.get(key) ?? []).filter((t) => t > cutoff)
  if (existing.length >= maxRequests) {
    publicRateBuckets.set(key, existing)
    return false
  }
  existing.push(now)
  publicRateBuckets.set(key, existing)

  // Opportunistic cleanup to keep map small
  if (publicRateBuckets.size > 500) {
    for (const [k, list] of publicRateBuckets.entries()) {
      const alive = list.filter((t) => t > cutoff)
      if (alive.length === 0) publicRateBuckets.delete(k)
      else publicRateBuckets.set(k, alive)
    }
  }
  return true
}

export async function feedbackRoutes(
  app: FastifyInstance,
  prisma = defaultPrisma,
  checkObsReady = isPrimaryObsReady
) {
  const canViewFeedback = { preHandler: [app.requirePermission('feedback:view')] }
  const canSubmitFeedback = {
    preHandler: [app.requireAnyPermission(['feedback:submit', 'feedback:review'], '客户反馈操作')]
  }
  const canReviewFeedback = { preHandler: [app.requirePermission('feedback:review')] }
  const canConvertFeedback = { preHandler: [app.requirePermission('feedback:convert')] }
  const canDeleteFeedbackItem = { preHandler: [app.requirePermission('feedback:delete')] }
  const canDeleteOrSubmitFeedbackItem = {
    preHandler: [app.requireAnyPermission(['feedback:submit', 'feedback:delete'], '删除客户反馈')]
  }
  const canManageBoards = { preHandler: [app.requirePermission('feedback:board:manage')] }
  const canManageBoardOrShare = {
    preHandler: [app.requireAnyPermission(['feedback:board:manage', 'feedback:share:manage'], '客户产线或对外分享设置')]
  }
  const canDeleteBoards = { preHandler: [app.requirePermission('feedback:board:delete')] }
  const canManageShare = { preHandler: [app.requirePermission('feedback:share:manage')] }
  const canManageReleases = { preHandler: [app.requirePermission('feedback:release:manage')] }
  const canImportFeedback = { preHandler: [app.requirePermission('feedback:import')] }
  const canReadTencentDocsAuth = {
    preHandler: [app.requireAnyPermission(['feedback:import', 'feedback:tencent_docs:auth'], '腾讯文档集成')]
  }
  const canManageTencentDocsAuth = { preHandler: [app.requirePermission('feedback:tencent_docs:auth')] }
  const canExportFeedback = { preHandler: [app.requirePermission('feedback:export')] }

  // ==================== Summary (Sidebar Badge) ====================
  app.get('/api/feedback/summary', canViewFeedback, async () => {
    const [boardsCount, rows] = await Promise.all([
      prisma.customerFeedbackBoard.count({ where: { isArchived: false } }),
      prisma.customerFeedbackItem.findMany({
        where: { board: { isArchived: false }, status: { in: ['PENDING', 'CONFIRMED'] } },
        select: {
          status: true,
          _count: { select: { workItemLinks: true } }
        }
      })
    ])

    let pendingCount = 0
    let confirmedUnlinkedCount = 0
    for (const r of rows) {
      if (r.status === 'PENDING') pendingCount++
      else if (r.status === 'CONFIRMED') confirmedUnlinkedCount++
    }

    return {
      totalBoards: boardsCount,
      pendingCount,
      confirmedUnlinkedCount
    }
  })

  // ==================== Boards ====================
  app.get('/api/feedback/boards', canViewFeedback, async (request) => {
    const q = request.query as { includeArchived?: string }
    const canManageBoard =
      hasPermission(request.user, 'feedback:board:manage') ||
      hasPermission(request.user, 'feedback:board:delete')
    const canManageShareCfg = hasPermission(request.user, 'feedback:share:manage')
    const includeArchived = q.includeArchived === 'true' && canManageBoard

    const [boards, itemRows] = await Promise.all([
      prisma.customerFeedbackBoard.findMany({
        where: includeArchived ? undefined : { isArchived: false },
        orderBy: [{ isArchived: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
        include: {
          defaultProject: { select: { id: true, name: true, color: true } },
          owner: { select: { id: true, realName: true, username: true } },
          sections: {
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
            include: {
              defaultProject: { select: { id: true, name: true, color: true } }
            }
          },
          _count: { select: { releases: true } }
        }
      }),
      prisma.customerFeedbackItem.findMany({
        select: {
          boardId: true,
          sectionId: true,
          status: true,
          _count: { select: { workItemLinks: true } }
        }
      })
    ])

    const itemsByBoard = new Map<number, Array<{ status: FeedbackStatus; linkCount: number }>>()
    const sectionCounts = new Map<number, { total: number; pending: number }>()

    for (const r of itemRows) {
      let arr = itemsByBoard.get(r.boardId)
      if (!arr) {
        arr = []
        itemsByBoard.set(r.boardId, arr)
      }
      arr.push({ status: r.status, linkCount: r._count.workItemLinks })

      if (r.sectionId) {
        const sc = sectionCounts.get(r.sectionId) ?? { total: 0, pending: 0 }
        sc.total++
        if (r.status === 'PENDING') sc.pending++
        sectionCounts.set(r.sectionId, sc)
      }
    }

    const dtoList: CustomerFeedbackBoardDTO[] = boards.map((b) => ({
      id: b.id,
      name: b.name,
      code: b.code,
      defaultProjectId: b.defaultProjectId,
      defaultProject: b.defaultProject,
      ownerId: b.ownerId,
      owner: b.owner,
      color: b.color,
      externalDocUrl: b.externalDocUrl,
      autoReleaseOnWorkItemsDone: b.autoReleaseOnWorkItemsDone,
      shareEnabled: b.shareEnabled,
      shareToken: b.shareToken,
      hasSharePasscode: Boolean(b.sharePasscode),
      ...(canManageShareCfg ? { sharePasscode: b.sharePasscode } : {}),
      allowPublicSubmit: b.allowPublicSubmit,
      sortOrder: b.sortOrder,
      isArchived: b.isArchived,
      createdAt: b.createdAt.toISOString(),
      updatedAt: b.updatedAt.toISOString(),
      sections: b.sections.map((s) => ({
        id: s.id,
        boardId: s.boardId,
        name: s.name,
        defaultProjectId: s.defaultProjectId,
        defaultProject: s.defaultProject,
        sortOrder: s.sortOrder,
        itemCount: sectionCounts.get(s.id)?.total ?? 0,
        pendingCount: sectionCounts.get(s.id)?.pending ?? 0
      })),
      stats: computeStats(itemsByBoard.get(b.id) ?? []),
      releaseCount: b._count.releases
    }))

    const activeBoardIds = new Set(boards.filter((b) => !b.isArchived).map((b) => b.id))
    const globalActiveItems = itemRows
      .filter((r) => activeBoardIds.has(r.boardId))
      .map((r) => ({ status: r.status, linkCount: r._count.workItemLinks }))

    return {
      items: dtoList,
      globalStats: computeStats(globalActiveItems)
    }
  })

  app.post('/api/feedback/boards', canManageBoards, async (request, reply) => {
    const parsed = createBoardSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data

    const dupName = await prisma.customerFeedbackBoard.findUnique({ where: { name: d.name } })
    if (dupName) {
      return reply.code(409).send({ message: `客户反馈本「${d.name}」已存在` })
    }

    if (d.externalDocUrl && !/^https?:\/\/\S+/i.test(d.externalDocUrl)) {
      return reply.code(400).send({ message: '外部文档链接需以 http:// 或 https:// 开头' })
    }

    const canConfigureShare = hasPermission(request.user, 'feedback:share:manage')
    if (!canConfigureShare && (d.shareEnabled || Boolean(d.sharePasscode?.trim()) || d.allowPublicSubmit)) {
      return reply.code(403).send({ message: '当前账号缺少「对外免登录分享配置」权限，无法在创建时开启对外分享' })
    }

    const code = await ensureUniqueBoardCode(prisma, d.code?.trim() || suggestBoardCode(d.name))
    const maxSort = await prisma.customerFeedbackBoard.aggregate({ _max: { sortOrder: true } })
    const shareToken = canConfigureShare && d.shareEnabled ? generateShareToken() : null

    const created = await prisma.customerFeedbackBoard.create({
      data: {
        name: d.name,
        code,
        defaultProjectId: d.defaultProjectId ?? null,
        ownerId: d.ownerId ?? request.user.id,
        color: d.color,
        externalDocUrl: d.externalDocUrl || null,
        autoReleaseOnWorkItemsDone: d.autoReleaseOnWorkItemsDone,
        shareEnabled: d.shareEnabled,
        shareToken,
        sharePasscode: d.sharePasscode?.trim() || null,
        allowPublicSubmit: d.shareEnabled ? d.allowPublicSubmit : false,
        sortOrder: d.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 10,
        ...(d.sections && d.sections.length > 0
          ? {
              sections: {
                create: d.sections.map((s, idx) => ({
                  name: s.name,
                  defaultProjectId: s.defaultProjectId ?? null,
                  sortOrder: (idx + 1) * 10
                }))
              }
            }
          : {})
      },
      include: {
        defaultProject: { select: { id: true, name: true, color: true } },
        owner: { select: { id: true, realName: true, username: true } },
        sections: {
          orderBy: { sortOrder: 'asc' },
          include: { defaultProject: { select: { id: true, name: true, color: true } } }
        }
      }
    })

    const dto: CustomerFeedbackBoardDTO = {
      id: created.id,
      name: created.name,
      code: created.code,
      defaultProjectId: created.defaultProjectId,
      defaultProject: created.defaultProject,
      ownerId: created.ownerId,
      owner: created.owner,
      color: created.color,
      externalDocUrl: created.externalDocUrl,
      autoReleaseOnWorkItemsDone: created.autoReleaseOnWorkItemsDone,
      shareEnabled: created.shareEnabled,
      shareToken: created.shareToken,
      hasSharePasscode: Boolean(created.sharePasscode),
      ...(canConfigureShare ? { sharePasscode: created.sharePasscode } : {}),
      allowPublicSubmit: created.allowPublicSubmit,
      sortOrder: created.sortOrder,
      isArchived: created.isArchived,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
      sections: created.sections.map((s) => ({
        id: s.id,
        boardId: s.boardId,
        name: s.name,
        defaultProjectId: s.defaultProjectId,
        defaultProject: s.defaultProject,
        sortOrder: s.sortOrder,
        itemCount: 0,
        pendingCount: 0
      })),
      stats: computeStats([]),
      releaseCount: 0
    }

    return reply.code(201).send({ board: dto })
  })

  app.patch('/api/feedback/boards/:id', canManageBoardOrShare, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const parsed = updateBoardSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.customerFeedbackBoard.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '客户反馈本不存在' })

    const d = parsed.data
    const hasBoardManage = hasPermission(request.user, 'feedback:board:manage')
    const hasShareManage = hasPermission(request.user, 'feedback:share:manage')

    const touchedBoardField =
      d.name !== undefined ||
      d.code !== undefined ||
      d.defaultProjectId !== undefined ||
      d.ownerId !== undefined ||
      d.color !== undefined ||
      d.externalDocUrl !== undefined ||
      d.autoReleaseOnWorkItemsDone !== undefined ||
      d.sortOrder !== undefined ||
      d.isArchived !== undefined
    if (touchedBoardField && !hasBoardManage) {
      return reply.code(403).send({ message: '当前账号缺少「维护客户产线与专题」权限，无法修改产线基础设置' })
    }

    const touchedShareField =
      d.shareEnabled !== undefined || d.sharePasscode !== undefined || d.allowPublicSubmit !== undefined
    if (touchedShareField && !hasShareManage) {
      return reply.code(403).send({ message: '当前账号缺少「对外免登录分享配置」权限，无法修改分享设置' })
    }

    if (d.name && d.name !== existing.name) {
      const dup = await prisma.customerFeedbackBoard.findFirst({
        where: { name: d.name, id: { not: id } }
      })
      if (dup) return reply.code(409).send({ message: `客户反馈本「${d.name}」已存在` })
    }

    if (d.externalDocUrl && !/^https?:\/\/\S+/i.test(d.externalDocUrl)) {
      return reply.code(400).send({ message: '外部文档链接需以 http:// 或 https:// 开头' })
    }

    let nextCode = existing.code
    if (d.code !== undefined) {
      nextCode = await ensureUniqueBoardCode(prisma, d.code, id)
    }

    const nextShareEnabled = d.shareEnabled !== undefined ? d.shareEnabled : existing.shareEnabled
    const nextShareToken =
      nextShareEnabled && !existing.shareToken ? generateShareToken() : existing.shareToken

    const updated = await prisma.customerFeedbackBoard.update({
      where: { id },
      data: {
        ...(d.name !== undefined ? { name: d.name } : {}),
        code: nextCode,
        ...(d.defaultProjectId !== undefined ? { defaultProjectId: d.defaultProjectId } : {}),
        ...(d.ownerId !== undefined ? { ownerId: d.ownerId } : {}),
        ...(d.color !== undefined ? { color: d.color } : {}),
        ...(d.externalDocUrl !== undefined ? { externalDocUrl: d.externalDocUrl || null } : {}),
        ...(d.autoReleaseOnWorkItemsDone !== undefined
          ? { autoReleaseOnWorkItemsDone: d.autoReleaseOnWorkItemsDone }
          : {}),
        shareEnabled: nextShareEnabled,
        shareToken: nextShareToken,
        ...(d.sharePasscode !== undefined ? { sharePasscode: d.sharePasscode?.trim() || null } : {}),
        ...(d.allowPublicSubmit !== undefined ? { allowPublicSubmit: d.allowPublicSubmit } : {}),
        ...(d.sortOrder !== undefined ? { sortOrder: d.sortOrder } : {}),
        ...(d.isArchived !== undefined ? { isArchived: d.isArchived } : {})
      }
    })

    return {
      board: {
        ...updated,
        sharePasscode: hasShareManage ? updated.sharePasscode : undefined,
        hasSharePasscode: Boolean(updated.sharePasscode),
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString()
      }
    }
  })

  app.post(
    '/api/feedback/boards/:id/reset-share-token',
    canManageShare,
    async (request, reply) => {
      const id = Number((request.params as { id: string }).id)
      if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈本 ID' })

      const existing = await prisma.customerFeedbackBoard.findUnique({ where: { id } })
      if (!existing) return reply.code(404).send({ message: '客户反馈本不存在' })

      const shareToken = generateShareToken()
      const updated = await prisma.customerFeedbackBoard.update({
        where: { id },
        data: { shareToken, shareEnabled: true }
      })
      return { shareToken: updated.shareToken }
    }
  )

  app.delete('/api/feedback/boards/:id', canDeleteBoards, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const existing = await prisma.customerFeedbackBoard.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '客户反馈本不存在' })

    const q = (request.query || {}) as { force?: string }
    const force = q.force === 'true' || q.force === '1'

    const [itemCount, releaseCount] = await Promise.all([
      prisma.customerFeedbackItem.count({ where: { boardId: id } }),
      prisma.customerRelease.count({ where: { boardId: id } })
    ])
    if (!force && (itemCount > 0 || releaseCount > 0)) {
      return reply.code(400).send({
        message: `该客户反馈本下还有 ${itemCount} 条反馈记录与 ${releaseCount} 条发布记录，请确认强制删除或改为「归档」`
      })
    }

    await prisma.customerFeedbackBoard.delete({ where: { id } })
    return {
      message: '客户反馈本已删除',
      deletedItemCount: itemCount,
      deletedReleaseCount: releaseCount
    }
  })

  // ==================== Sections ====================
  app.post('/api/feedback/boards/:id/sections', canManageBoards, async (request, reply) => {
    const boardId = Number((request.params as { id: string }).id)
    if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const parsed = createSectionSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const dup = await prisma.customerFeedbackSection.findUnique({
      where: { boardId_name: { boardId, name: parsed.data.name } }
    })
    if (dup) {
      return reply.code(409).send({ message: `专题「${parsed.data.name}」已存在` })
    }

    const maxSort = await prisma.customerFeedbackSection.aggregate({
      where: { boardId },
      _max: { sortOrder: true }
    })

    const section = await prisma.customerFeedbackSection.create({
      data: {
        boardId,
        name: parsed.data.name,
        defaultProjectId: parsed.data.defaultProjectId ?? null,
        sortOrder: parsed.data.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 10
      },
      include: { defaultProject: { select: { id: true, name: true, color: true } } }
    })

    return reply.code(201).send({
      section: {
        id: section.id,
        boardId: section.boardId,
        name: section.name,
        defaultProjectId: section.defaultProjectId,
        defaultProject: section.defaultProject,
        sortOrder: section.sortOrder,
        itemCount: 0,
        pendingCount: 0
      }
    })
  })

  app.patch('/api/feedback/sections/:id', canManageBoards, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效专题 ID' })

    const parsed = updateSectionSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.customerFeedbackSection.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '专题不存在' })

    if (parsed.data.name && parsed.data.name !== existing.name) {
      const dup = await prisma.customerFeedbackSection.findFirst({
        where: { boardId: existing.boardId, name: parsed.data.name, id: { not: id } }
      })
      if (dup) return reply.code(409).send({ message: `专题「${parsed.data.name}」已存在` })
    }

    const updated = await prisma.customerFeedbackSection.update({
      where: { id },
      data: parsed.data,
      include: { defaultProject: { select: { id: true, name: true, color: true } } }
    })

    return {
      section: {
        id: updated.id,
        boardId: updated.boardId,
        name: updated.name,
        defaultProjectId: updated.defaultProjectId,
        defaultProject: updated.defaultProject,
        sortOrder: updated.sortOrder
      }
    }
  })

  app.delete('/api/feedback/sections/:id', canManageBoards, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效专题 ID' })

    await prisma.customerFeedbackSection.delete({ where: { id } })
    return { message: '专题已删除，原专题下的反馈已保留在当前客户反馈本中' }
  })

  app.get('/api/feedback/boards/:id/facets', canViewFeedback, async (request, reply) => {
    const boardId = Number((request.params as { id: string }).id)
    if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const [modRows, repRows] = await Promise.all([
      prisma.customerFeedbackItem.findMany({
        where: { boardId, moduleName: { not: '' } },
        select: { moduleName: true },
        distinct: ['moduleName'],
        orderBy: { moduleName: 'asc' }
      }),
      prisma.customerFeedbackItem.findMany({
        where: { boardId, reporterName: { not: '' } },
        select: { reporterName: true },
        distinct: ['reporterName'],
        orderBy: { reporterName: 'asc' }
      })
    ])

    return {
      modules: modRows.map((r) => r.moduleName),
      reporters: repRows.map((r) => r.reporterName)
    }
  })

  // ==================== Feedback Items ====================
  app.get('/api/feedback/items', canViewFeedback, async (request) => {
    const q = request.query as {
      boardId?: string
      boardIds?: string
      sectionId?: string
      statuses?: string
      types?: string
      priorities?: string
      reporter?: string
      moduleName?: string
      keyword?: string
      onlyUnlinked?: string
      source?: string
      releaseId?: string
      sortBy?: string
      sortDir?: string
      page?: string
      pageSize?: string
    }

    const andConditions: Prisma.CustomerFeedbackItemWhereInput[] = []

    if (q.boardId && Number.isInteger(Number(q.boardId))) {
      andConditions.push({ boardId: Number(q.boardId) })
    } else if (q.boardIds) {
      const ids = parseCsvInts(q.boardIds)
      if (ids.length) andConditions.push({ boardId: { in: ids } })
    } else {
      andConditions.push({ board: { isArchived: false } })
    }

    if (q.sectionId === 'none') {
      andConditions.push({ sectionId: null })
    } else if (q.sectionId && Number.isInteger(Number(q.sectionId))) {
      andConditions.push({ sectionId: Number(q.sectionId) })
    }

    const statuses = parseCsvStrings(q.statuses) as FeedbackStatus[]
    if (statuses.length) andConditions.push({ status: { in: statuses } })

    const types = parseCsvStrings(q.types) as FeedbackType[]
    if (types.length) andConditions.push({ type: { in: types } })

    const priorities = parseCsvStrings(q.priorities) as WorkItemPriority[]
    if (priorities.length) andConditions.push({ priority: { in: priorities } })

    if (q.reporter?.trim()) {
      andConditions.push({ reporterName: { contains: q.reporter.trim() } })
    }

    if (q.moduleName?.trim()) {
      andConditions.push({ moduleName: { contains: q.moduleName.trim() } })
    }

    if (q.onlyUnlinked === 'true') {
      andConditions.push({ workItemLinks: { none: {} } })
    }

    if (q.source && ['INTERNAL', 'IMPORT', 'PUBLIC_FORM'].includes(q.source)) {
      andConditions.push({ source: q.source as 'INTERNAL' | 'IMPORT' | 'PUBLIC_FORM' })
    }

    if (q.releaseId === 'none') {
      andConditions.push({ releaseId: null })
    } else if (q.releaseId && Number.isInteger(Number(q.releaseId))) {
      andConditions.push({ releaseId: Number(q.releaseId) })
    }

    if (q.keyword?.trim()) {
      const kw = q.keyword.trim()
      const seqNum = kw.match(/^#?(\d+)$/) ? Number(kw.replace('#', '')) : null
      andConditions.push({
        OR: [
          { content: { contains: kw } },
          { reporterName: { contains: kw } },
          { moduleName: { contains: kw } },
          { customerReply: { contains: kw } },
          { internalNote: { contains: kw } },
          { plannedReleaseHint: { contains: kw } },
          ...(seqNum && Number.isInteger(seqNum) ? [{ seqNo: seqNum }] : [])
        ]
      })
    }

    const where: Prisma.CustomerFeedbackItemWhereInput = andConditions.length
      ? { AND: andConditions }
      : {}

    const dir: Prisma.SortOrder = q.sortDir === 'asc' ? 'asc' : 'desc'
    let orderBy: Prisma.CustomerFeedbackItemOrderByWithRelationInput[] = [
      { seqNo: 'desc' },
      { id: 'desc' }
    ]
    switch (q.sortBy) {
      case 'seqNo':
        orderBy = [{ seqNo: dir }, { id: dir }]
        break
      case 'reportedAt':
        orderBy = [{ reportedAt: dir }, { seqNo: dir }]
        break
      case 'priority':
        orderBy = [{ priority: dir }, { reportedAt: 'desc' }, { id: 'desc' }]
        break
      case 'status':
        orderBy = [{ status: dir }, { reportedAt: 'desc' }, { id: 'desc' }]
        break
      case 'updatedAt':
        orderBy = [{ updatedAt: dir }, { id: dir }]
        break
      default:
        // In cross-board overview, newest reported first; in single board, seqNo desc
        orderBy = q.boardId
          ? [{ seqNo: 'desc' }, { id: 'desc' }]
          : [{ reportedAt: 'desc' }, { id: 'desc' }]
        break
    }

    const page = Math.max(1, Number(q.page) || 1)
    const pageSize = Math.min(200, Math.max(10, Number(q.pageSize) || 50))

    const [items, allSummaryRows] = await Promise.all([
      prisma.customerFeedbackItem.findMany({
        where,
        include: FEEDBACK_ITEM_INCLUDE,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      prisma.customerFeedbackItem.findMany({
        where,
        select: {
          status: true,
          _count: { select: { workItemLinks: true } }
        }
      })
    ])

    const total = allSummaryRows.length
    const summary = computeStats(
      allSummaryRows.map((r) => ({ status: r.status, linkCount: r._count.workItemLinks }))
    )

    return {
      items: items.map(formatFeedbackItem),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
      },
      summary
    }
  })

  app.post('/api/feedback/items', canSubmitFeedback, async (request, reply) => {
    const parsed = createFeedbackItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data
    const canReview = hasPermission(request.user, 'feedback:review')

    const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: d.boardId } })
    if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

    if (canReview && d.customerReply) {
      const leaked = findLeakedInternalAttachments(d.customerReply, [d.internalNote])
      if (leaked.length > 0) {
        return reply.code(400).send({
          code: 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY',
          message: '对外答复中不能包含内部备注附件或受限内部链接，请重新上传对外附件后再保存'
        })
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      await assertFeedbackReferences(tx, d.boardId, d)
      const maxAgg = await tx.customerFeedbackItem.aggregate({
        where: { boardId: d.boardId },
        _max: { seqNo: true, sortOrder: true }
      })
      const nextSeq = (maxAgg._max.seqNo ?? 0) + 1
      const status: FeedbackStatus = canReview ? (d.status ?? 'PENDING') : 'PENDING'

      const item = await tx.customerFeedbackItem.create({
        data: {
          boardId: d.boardId,
          sectionId: d.sectionId ?? null,
          seqNo: nextSeq,
          moduleName: d.moduleName,
          reporterName: d.reporterName || request.user.realName,
          reporterContact: d.reporterContact || null,
          reportedAt: toDateObj(d.reportedAt),
          type: d.type,
          content: d.content,
          priority: d.priority,
          status,
          plannedReleaseHint: canReview ? d.plannedReleaseHint || null : null,
          estimatedDays: canReview && d.estimatedDays !== undefined ? d.estimatedDays : null,
          customerReply: canReview ? d.customerReply || null : null,
          internalNote: d.internalNote || null,
          source: 'INTERNAL',
          closedAt: status === 'RELEASED' || status === 'REJECTED' ? new Date() : null,
          sortOrder: (maxAgg._max.sortOrder ?? 0) + 10,
          createdById: request.user.id
        },
        include: FEEDBACK_ITEM_INCLUDE
      })

      await tx.customerFeedbackLog.create({
        data: {
          feedbackId: item.id,
          operatorId: request.user.id,
          operatorLabel: request.user.realName,
          action: 'CREATE',
          newValue: `${board.name} #${item.seqNo} - ${formatRichTextSummary(item.content, 120)}`
        }
      })

      return item
    })

    return reply.code(201).send({ item: formatFeedbackItem(created) })
  })

  app.post('/api/feedback/items/batch-create', canSubmitFeedback, async (request, reply) => {
    const parsed = batchCreateFeedbackSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const { boardId, sectionId, items: rows } = parsed.data
    const canReview = hasPermission(request.user, 'feedback:review')

    const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: boardId } })
    if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

    if (canReview) {
      for (const r of rows) {
        if (r.customerReply && findLeakedInternalAttachments(r.customerReply, [r.internalNote]).length > 0) {
          return reply.code(400).send({
            code: 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY',
            message: '批量创建的对外答复中不能包含内部备注附件或受限内部链接，请调整后重试'
          })
        }
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      await assertFeedbackReferences(tx, boardId, { sectionId })
      const maxAgg = await tx.customerFeedbackItem.aggregate({
        where: { boardId },
        _max: { seqNo: true, sortOrder: true }
      })
      let nextSeq = (maxAgg._max.seqNo ?? 0) + 1
      let nextSort = (maxAgg._max.sortOrder ?? 0) + 10
      const list: FeedbackItemWithRel[] = []

      for (const r of rows) {
        const status: FeedbackStatus = canReview ? (r.status ?? 'PENDING') : 'PENDING'
        const item = await tx.customerFeedbackItem.create({
          data: {
            boardId,
            sectionId: sectionId ?? null,
            seqNo: nextSeq++,
            moduleName: r.moduleName,
            reporterName: r.reporterName || request.user.realName,
            reportedAt: toDateObj(r.reportedAt),
            type: r.type,
            content: r.content,
            priority: r.priority,
            status,
            customerReply: canReview ? r.customerReply || null : null,
            internalNote: r.internalNote || null,
            source: 'INTERNAL',
            closedAt: status === 'RELEASED' || status === 'REJECTED' ? new Date() : null,
            sortOrder: nextSort,
            createdById: request.user.id
          },
          include: FEEDBACK_ITEM_INCLUDE
        })
        nextSort += 10

        await tx.customerFeedbackLog.create({
          data: {
            feedbackId: item.id,
            operatorId: request.user.id,
            operatorLabel: request.user.realName,
            action: 'BATCH_CREATE',
            newValue: formatRichTextSummary(item.content, 120)
          }
        })
        list.push(item)
      }
      return list
    })

    return reply.code(201).send({ items: created.map(formatFeedbackItem), count: created.length })
  })

  app.patch('/api/feedback/items/:id', canSubmitFeedback, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈 ID' })

    const parsed = updateFeedbackItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.customerFeedbackItem.findUnique({
      where: { id },
      include: FEEDBACK_ITEM_INCLUDE
    })
    if (!existing) return reply.code(404).send({ message: '反馈记录不存在' })

    const d = parsed.data
    const canReview = hasPermission(request.user, 'feedback:review')

    // RBAC: 无评审权限时仅可编辑内部备注，或微调本人创建且待确认的草稿
    if (!canReview) {
      const reviewOnlyKeys: Array<keyof typeof d> = [
        'status',
        'customerReply',
        'plannedReleaseHint',
        'estimatedDays',
        'autoSyncStatus',
        'releaseId',
        'priority',
        'sectionId'
      ]
      const touchedReviewField = reviewOnlyKeys.some((k) => d[k] !== undefined)
      if (touchedReviewField) {
        return reply.code(403).send({
          message: '当前账号缺少「反馈评审与对外答复」权限，仅可维护内部研发备注'
        })
      }

      const isSelfPendingDraft = existing.createdById === request.user.id && existing.status === 'PENDING'
      const touchedDraftField =
        d.content !== undefined ||
        d.reporterName !== undefined ||
        d.reporterContact !== undefined ||
        d.reportedAt !== undefined ||
        d.type !== undefined ||
        d.moduleName !== undefined

      if (touchedDraftField && !isSelfPendingDraft) {
        return reply.code(403).send({
          message: '当前仅可修改「内部研发备注」，或修改本人登记且尚未确认的反馈原文'
        })
      }
    }

    const nextCustomerReply = d.customerReply !== undefined ? d.customerReply || null : existing.customerReply
    const nextInternalNote = d.internalNote !== undefined ? d.internalNote || null : existing.internalNote
    if (d.customerReply !== undefined && nextCustomerReply) {
      const leaked = findLeakedInternalAttachments(nextCustomerReply, [
        existing.internalNote,
        nextInternalNote
      ])
      if (leaked.length > 0) {
        return reply.code(400).send({
          code: 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY',
          message: '对外答复中不能包含内部备注附件或受限内部链接，请重新上传对外附件后再保存'
        })
      }
    }

    const updateData: Prisma.CustomerFeedbackItemUncheckedUpdateInput = {}
    if (d.sectionId !== undefined) updateData.sectionId = d.sectionId
    if (d.moduleName !== undefined) updateData.moduleName = d.moduleName
    if (d.reporterName !== undefined) updateData.reporterName = d.reporterName
    if (d.reporterContact !== undefined) updateData.reporterContact = d.reporterContact || null
    if (d.reportedAt !== undefined) updateData.reportedAt = toDateObj(d.reportedAt)
    if (d.type !== undefined) updateData.type = d.type
    if (d.content !== undefined) updateData.content = d.content
    if (d.priority !== undefined) updateData.priority = d.priority
    if (d.autoSyncStatus !== undefined) updateData.autoSyncStatus = d.autoSyncStatus
    if (d.plannedReleaseHint !== undefined) updateData.plannedReleaseHint = d.plannedReleaseHint || null
    if (d.estimatedDays !== undefined) updateData.estimatedDays = d.estimatedDays
    if (d.customerReply !== undefined) updateData.customerReply = d.customerReply || null
    if (d.internalNote !== undefined) updateData.internalNote = d.internalNote || null
    if (d.releaseId !== undefined) updateData.releaseId = d.releaseId
    if (d.status !== undefined) {
      updateData.status = d.status
      if (d.status === 'RELEASED' || d.status === 'REJECTED') {
        updateData.closedAt = existing.closedAt ?? new Date()
      } else {
        updateData.closedAt = null
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await assertFeedbackReferences(tx, existing.boardId, d)
      const next = await tx.customerFeedbackItem.update({
        where: { id, boardId: existing.boardId },
        data: updateData,
        include: FEEDBACK_ITEM_INCLUDE
      })

      const logs: Prisma.CustomerFeedbackLogCreateManyInput[] = []
      const pushLog = (action: string, fieldName: string, oldVal: string | null, newVal: string | null) => {
        if ((oldVal ?? '') === (newVal ?? '')) return
        logs.push({
          feedbackId: id,
          operatorId: request.user.id,
          operatorLabel: request.user.realName,
          action,
          fieldName,
          oldValue: oldVal,
          newValue: newVal
        })
      }

      if (d.status !== undefined) {
        pushLog(
          'UPDATE_STATUS',
          '反馈状态',
          getFeedbackStatusMeta(existing.status).label,
          getFeedbackStatusMeta(next.status).label
        )
      }
      if (d.priority !== undefined) {
        pushLog(
          'UPDATE',
          '优先级',
          getFeedbackPriorityMeta(existing.priority).label,
          getFeedbackPriorityMeta(next.priority).label
        )
      }
      if (d.type !== undefined) {
        pushLog(
          'UPDATE',
          '类型',
          getFeedbackTypeMeta(existing.type).label,
          getFeedbackTypeMeta(next.type).label
        )
      }
      if (d.sectionId !== undefined) {
        pushLog('UPDATE', '专题分类', existing.section?.name || '未分专题', next.section?.name || '未分专题')
      }
      if (d.moduleName !== undefined) {
        pushLog('UPDATE', '功能模块', existing.moduleName || '-', next.moduleName || '-')
      }
      if (d.plannedReleaseHint !== undefined) {
        pushLog('UPDATE', '预计排期', existing.plannedReleaseHint || '-', next.plannedReleaseHint || '-')
      }
      if (d.customerReply !== undefined) {
        pushLog(
          'UPDATE_REPLY',
          '对外答复',
          formatRichTextSummary(existing.customerReply, 120) || '-',
          formatRichTextSummary(next.customerReply, 120) || '-'
        )
      }
      if (d.internalNote !== undefined) {
        pushLog(
          'UPDATE_NOTE',
          '内部评估备注',
          formatRichTextSummary(existing.internalNote, 120) || '-',
          formatRichTextSummary(next.internalNote, 120) || '-'
        )
      }
      if (d.content !== undefined) {
        pushLog(
          'UPDATE',
          '问题描述',
          formatRichTextSummary(existing.content, 120),
          formatRichTextSummary(next.content, 120)
        )
      }

      if (logs.length > 0) {
        await tx.customerFeedbackLog.createMany({ data: logs })
      }
      return next
    })

    return { item: formatFeedbackItem(updated) }
  })

  app.post('/api/feedback/items/batch-update', canReviewFeedback, async (request, reply) => {
    const parsed = batchUpdateFeedbackSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const { ids, data } = parsed.data
    const uniqueIds = Array.from(new Set(ids))
    const { results, updatedCount } = await prisma.$transaction(async (tx) => {
      const existingList = await tx.customerFeedbackItem.findMany({
        where: { id: { in: uniqueIds } },
        include: FEEDBACK_ITEM_INCLUDE
      })
      if (existingList.length !== uniqueIds.length) {
        throw new HttpError(409, 'FEEDBACK_CHANGED', '部分反馈已不存在，请刷新后重试')
      }
      if (data.sectionId != null) {
        const boards = new Set(existingList.map(item => item.boardId))
        if (boards.size !== 1) throw new HttpError(409, 'MIXED_BOARDS', '不同反馈本不能共用一个专题')
        await assertFeedbackReferences(tx, existingList[0].boardId, data)
      }

      if (data.customerReply !== undefined && data.customerReply) {
        for (const item of existingList) {
          if (findLeakedInternalAttachments(data.customerReply, [item.internalNote]).length > 0) {
            throw new HttpError(
              400,
              'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY',
              '批量设置的对外答复中不能包含内部备注附件或受限内部链接，请调整后重试'
            )
          }
        }
      }

      const items: FeedbackItemWithRel[] = []
      const logs: Prisma.CustomerFeedbackLogCreateManyInput[] = []
      let changedCount = 0

      for (const item of existingList) {
        const patch: Prisma.CustomerFeedbackItemUncheckedUpdateInput = {}
        const changedFields: string[] = []

        if (data.sectionId !== undefined && (item.sectionId ?? null) !== data.sectionId) {
          patch.sectionId = data.sectionId
          changedFields.push('sectionId')
        }
        if (data.priority !== undefined && item.priority !== data.priority) {
          patch.priority = data.priority
          changedFields.push('priority')
        }
        if (data.type !== undefined && item.type !== data.type) {
          patch.type = data.type
          changedFields.push('type')
        }
        if (data.plannedReleaseHint !== undefined) {
          const nextHint = data.plannedReleaseHint || null
          if ((item.plannedReleaseHint ?? null) !== nextHint) {
            patch.plannedReleaseHint = nextHint
            changedFields.push('plannedReleaseHint')
          }
        }
        if (data.customerReply !== undefined) {
          const nextReply = data.customerReply || null
          if ((item.customerReply ?? null) !== nextReply) {
            patch.customerReply = nextReply
            changedFields.push('customerReply')
          }
        }
        const statusChanged = data.status !== undefined && item.status !== data.status
        if (statusChanged && data.status !== undefined) {
          patch.status = data.status
          patch.closedAt =
            data.status === 'RELEASED' || data.status === 'REJECTED'
              ? item.closedAt ?? new Date()
              : null
        }

        if (!statusChanged && changedFields.length === 0) {
          items.push(item)
          continue
        }

        const next = await tx.customerFeedbackItem.update({
          where: { id: item.id },
          data: patch,
          include: FEEDBACK_ITEM_INCLUDE
        })
        changedCount += 1

        if (statusChanged && data.status !== undefined) {
          logs.push({
            feedbackId: item.id,
            operatorId: request.user.id,
            operatorLabel: request.user.realName,
            action: 'BATCH_UPDATE',
            fieldName: '反馈状态',
            oldValue: getFeedbackStatusMeta(item.status).label,
            newValue: getFeedbackStatusMeta(data.status).label
          })
        }
        if (changedFields.length > 0) {
          logs.push({
            feedbackId: item.id,
            operatorId: request.user.id,
            operatorLabel: request.user.realName,
            action: 'BATCH_UPDATE',
            fieldName: changedFields.join(','),
            oldValue: null,
            newValue: JSON.stringify(
              Object.fromEntries(changedFields.map((field) => [field, data[field as keyof typeof data]]))
            )
          })
        }
        items.push(next)
      }

      if (logs.length > 0) {
        await tx.customerFeedbackLog.createMany({ data: logs })
      }
      return { results: items, updatedCount: changedCount }
    })

    return { items: results.map(formatFeedbackItem), count: results.length, updatedCount }
  })

  app.delete('/api/feedback/items/:id', canDeleteOrSubmitFeedbackItem, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈 ID' })

    const existing = await prisma.customerFeedbackItem.findUnique({
      where: { id },
      include: { _count: { select: { workItemLinks: true } } }
    })
    if (!existing) return reply.code(404).send({ message: '反馈记录不存在' })

    if (!hasPermission(request.user, 'feedback:delete')) {
      const canSelfDelete =
        existing.createdById === request.user.id &&
        existing.status === 'PENDING' &&
        existing._count.workItemLinks === 0
      if (!canSelfDelete) {
        return reply.code(403).send({ message: '当前仅可删除本人登记且未确认的反馈，删除其他记录需要「删除反馈条目」权限' })
      }
    }

    await prisma.customerFeedbackItem.delete({ where: { id } })
    return { message: '反馈记录已删除' }
  })

  app.post('/api/feedback/items/batch-delete', canDeleteFeedbackItem, async (request, reply) => {
    const parsed = z
      .object({ ids: z.array(z.number().int().positive()).min(1) })
      .safeParse(request.body)
    if (!parsed.success) return reply.code(400).send({ message: '请选择要删除的反馈' })

    const res = await prisma.customerFeedbackItem.deleteMany({
      where: { id: { in: parsed.data.ids } }
    })
    return { deletedCount: res.count }
  })

  app.get('/api/feedback/items/:id/logs', canViewFeedback, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈 ID' })

    const logs = await prisma.customerFeedbackLog.findMany({
      where: { feedbackId: id },
      orderBy: { createdAt: 'desc' },
      take: 100
    })

    return {
      logs: logs.map((l) => ({
        id: l.id,
        feedbackId: l.feedbackId,
        operatorId: l.operatorId,
        operatorLabel: l.operatorLabel,
        action: l.action,
        fieldName: l.fieldName,
        oldValue: l.oldValue,
        newValue: l.newValue,
        createdAt: l.createdAt.toISOString()
      }))
    }
  })

  // ==================== Convert & Link to WorkItems ====================
  app.post('/api/feedback/items/:id/convert', canConvertFeedback, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈 ID' })

    const parsed = convertFeedbackSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const d = parsed.data
    const manageAll = canManageAllWorkItems(request.user)

    const result = await prisma.$transaction(async (tx) => {
      const feedback = await tx.customerFeedbackItem.findUnique({
        where: { id },
        include: { board: { select: { name: true, code: true } } }
      })
      if (!feedback) throw new HttpError(404, 'NOT_FOUND', '反馈记录不存在')

      const sprintIds = [...new Set(d.tasks.flatMap((task) => (task.sprintId ? [task.sprintId] : [])))]
      if (sprintIds.length > 0) {
        const sprints = await lockSprints(tx, sprintIds)
        if (sprints.length !== sprintIds.length) {
          throw new HttpError(404, 'SPRINT_NOT_FOUND', '目标迭代不存在')
        }
        const closed = sprints.find((s) => s.status === 'CLOSED')
        if (!manageAll && closed) {
          throw new HttpError(
            403,
            'SPRINT_CLOSED',
            `迭代「${closed.name}」已归档，无「全局需求管理」权限不可将反馈转入该迭代`
          )
        }
      }

      const displayCode = formatFeedbackDisplayCode(feedback.board.code, feedback.seqNo)
      const codes = await allocateWorkItemCodes(tx, d.tasks.map((task) => task.type))
      const nextSort = await projectSortAllocator(tx, d.tasks.map((task) => task.projectId))
      const createdWorkItems = []
      const feedbackNoteMedia = parseRichContent(feedback.internalNote)
      const defaultFeedbackRemarkBase = `来源客户反馈：${feedback.board.name} ${displayCode}（提出人：${feedback.reporterName || '客户'}）`
      const defaultFeedbackRemark =
        feedbackNoteMedia.attachments.length > 0
          ? mergeAttachmentsIntoRichText(defaultFeedbackRemarkBase, feedbackNoteMedia.attachments)
          : defaultFeedbackRemarkBase

      for (const [index, task] of d.tasks.entries()) {
        const code = codes[index]
        const sprintId = task.sprintId ?? null
        const status: WorkItemStatus = sprintId ? 'NOT_STARTED' : 'UNSCHEDULED'
        // 仅当调用方省略 remark 字段（undefined）时继承默认来源备注与内部附件；
        // 显式传入 null / 空字符串表示用户已手动清空，不再回退恢复内部附件。
        const resolvedRemark =
          task.remark === undefined
            ? index === 0
              ? defaultFeedbackRemark
              : defaultFeedbackRemarkBase
            : task.remark === null || task.remark === ''
              ? null
              : task.remark

        const workItem = await tx.workItem.create({
          data: {
            code,
            projectId: task.projectId,
            moduleName: task.moduleName,
            type: task.type,
            description: task.description,
            priority: task.priority,
            ownerId: task.ownerId ?? null,
            sprintId,
            status,
            remark: resolvedRemark,
            sortOrder: nextSort(task.projectId),
            createdById: request.user.id
          },
          select: { id: true, code: true }
        })

        await tx.workItemLog.create({
          data: {
            workItemId: workItem.id,
            operatorId: request.user.id,
            action: 'CREATE_FROM_FEEDBACK',
            newValue: `由客户反馈 ${feedback.board.name} ${displayCode} 转入`
          }
        })

        await tx.feedbackWorkItemLink.create({
          data: {
            feedbackId: feedback.id,
            workItemId: workItem.id,
            createdById: request.user.id
          }
        })

        createdWorkItems.push(workItem)
      }

      if (d.plannedReleaseHint !== undefined) {
        await tx.customerFeedbackItem.update({
          where: { id: feedback.id },
          data: { plannedReleaseHint: d.plannedReleaseHint || null }
        })
      }

      // If currently DEFERRED/REJECTED, move back to CONFIRMED before auto-syncing so conversion activates it
      if (feedback.status === 'DEFERRED' || feedback.status === 'REJECTED') {
        await tx.customerFeedbackItem.update({
          where: { id: feedback.id },
          data: { status: 'CONFIRMED', closedAt: null }
        })
      }

      await tx.customerFeedbackLog.create({
        data: {
          feedbackId: feedback.id,
          operatorId: request.user.id,
          operatorLabel: request.user.realName,
          action: 'CONVERT_TO_WORK_ITEM',
          fieldName: '关联研发需求',
          newValue: createdWorkItems.map((w) => w.code).join('、')
        }
      })

      await syncFeedbackStatusById(
        tx,
        feedback.id,
        request.user.id,
        request.user.realName,
        '转入研发排期'
      )

      const updatedFeedback = await tx.customerFeedbackItem.findUniqueOrThrow({
        where: { id: feedback.id },
        include: FEEDBACK_ITEM_INCLUDE
      })

      return {
        feedback: formatFeedbackItem(updatedFeedback),
        workItems: (await tx.workItem.findMany({
          where: { id: { in: createdWorkItems.map(w => w.id) } },
          include: WORK_ITEM_INCLUDE,
          orderBy: { id: 'asc' }
        })).map(formatWorkItem)
      }
    })

    return reply.code(201).send(result)
  })

  app.post(
    '/api/feedback/items/batch-convert',
    canConvertFeedback,
    async (request, reply) => {
      const parsed = batchConvertSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }
      const d = parsed.data
      const manageAll = canManageAllWorkItems(request.user)

      const summary = await prisma.$transaction(async (tx) => {
        if (d.sprintId) {
          const sprints = await lockSprints(tx, [d.sprintId])
          if (sprints.length === 0) {
            throw new HttpError(404, 'SPRINT_NOT_FOUND', '目标迭代不存在')
          }
          if (!manageAll && sprints[0].status === 'CLOSED') {
            throw new HttpError(
              403,
              'SPRINT_CLOSED',
              `迭代「${sprints[0].name}」已归档，无「全局需求管理」权限不可批量转入该迭代`
            )
          }
        }

        const feedbackRows = await tx.customerFeedbackItem.findMany({
          where: { id: { in: d.ids } },
          include: {
            board: { select: { name: true, code: true, defaultProjectId: true } },
            section: { select: { name: true, defaultProjectId: true } },
            _count: { select: { workItemLinks: true } }
          },
          orderBy: { id: 'asc' }
        })

        const targets = d.skipAlreadyLinked
          ? feedbackRows.filter((f) => f._count.workItemLinks === 0)
          : feedbackRows

        if (targets.length === 0) {
          throw new HttpError(400, 'EMPTY_TARGETS', '所选反馈均已关联研发需求，无需重复转入')
        }

        const missingProj = targets.find(
          (f) => !(f.section?.defaultProjectId ?? f.board.defaultProjectId ?? d.fallbackProjectId)
        )
        if (missingProj) {
          throw new HttpError(
            400,
            'MISSING_PROJECT',
            `客户「${missingProj.board.name}」未设置默认研发项目，请在弹窗中选择一个兜底研发项目`
          )
        }

        const projectIds = targets.map(
          (fb) => (fb.section?.defaultProjectId ?? fb.board.defaultProjectId ?? d.fallbackProjectId)!
        )
        const codes = await allocateWorkItemCodes(
          tx,
          targets.map((fb) => feedbackTypeToWorkItemType(fb.type))
        )
        const nextSort = await projectSortAllocator(tx, projectIds)
        let count = 0

        for (const [index, fb] of targets.entries()) {
          const projectId = projectIds[index]
          const workType = feedbackTypeToWorkItemType(fb.type)
          const code = codes[index]
          const sprintId = d.sprintId ?? null
          const status: WorkItemStatus = sprintId ? 'NOT_STARTED' : 'UNSCHEDULED'
          const displayCode = formatFeedbackDisplayCode(fb.board.code, fb.seqNo)
          const fbNoteMedia = parseRichContent(fb.internalNote)
          const batchRemarkBase = `来源客户反馈：${fb.board.name} ${displayCode}（提出人：${fb.reporterName || '客户'}）`
          const batchRemark =
            fbNoteMedia.attachments.length > 0
              ? mergeAttachmentsIntoRichText(batchRemarkBase, fbNoteMedia.attachments)
              : batchRemarkBase

          const workItem = await tx.workItem.create({
            data: {
              code,
              projectId,
              moduleName: fb.moduleName || fb.section?.name || '',
              type: workType,
              description: fb.content,
              priority: fb.priority,
              ownerId: d.ownerId ?? null,
              sprintId,
              status,
              remark: batchRemark,
              sortOrder: nextSort(projectId),
              createdById: request.user.id
            }
          })

          await tx.workItemLog.create({
            data: {
              workItemId: workItem.id,
              operatorId: request.user.id,
              action: 'CREATE_FROM_FEEDBACK',
              newValue: `由客户反馈 ${fb.board.name} ${displayCode} 批量转入`
            }
          })

          await tx.feedbackWorkItemLink.create({
            data: {
              feedbackId: fb.id,
              workItemId: workItem.id,
              createdById: request.user.id
            }
          })

          if (d.plannedReleaseHint !== undefined || fb.status === 'DEFERRED' || fb.status === 'REJECTED') {
            await tx.customerFeedbackItem.update({
              where: { id: fb.id },
              data: {
                ...(d.plannedReleaseHint !== undefined
                  ? { plannedReleaseHint: d.plannedReleaseHint || null }
                  : {}),
                ...(fb.status === 'DEFERRED' || fb.status === 'REJECTED'
                  ? { status: 'CONFIRMED', closedAt: null }
                  : {})
              }
            })
          }

          await tx.customerFeedbackLog.create({
            data: {
              feedbackId: fb.id,
              operatorId: request.user.id,
              operatorLabel: request.user.realName,
              action: 'CONVERT_TO_WORK_ITEM',
              fieldName: '关联研发需求',
              newValue: workItem.code
            }
          })

          await syncFeedbackStatusById(
            tx,
            fb.id,
            request.user.id,
            request.user.realName,
            '批量转入研发排期'
          )
          count++
        }
        return {
          createdCount: count,
          skippedCount: feedbackRows.length - targets.length
        }
      })

      return reply.code(201).send(summary)
    }
  )

  app.post('/api/feedback/items/:id/links', canConvertFeedback, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效反馈 ID' })

    const parsed = linkWorkItemSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const [feedback, workItem] = await Promise.all([
      prisma.customerFeedbackItem.findUnique({ where: { id } }),
      prisma.workItem.findUnique({ where: { id: parsed.data.workItemId }, select: { id: true, code: true } })
    ])
    if (!feedback) return reply.code(404).send({ message: '反馈记录不存在' })
    if (!workItem) return reply.code(404).send({ message: '目标研发需求不存在' })

    const exists = await prisma.feedbackWorkItemLink.findUnique({
      where: { feedbackId_workItemId: { feedbackId: id, workItemId: workItem.id } }
    })
    if (exists) {
      return reply.code(409).send({ message: `该反馈已关联研发需求 ${workItem.code}` })
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.feedbackWorkItemLink.create({
        data: {
          feedbackId: id,
          workItemId: workItem.id,
          createdById: request.user.id
        }
      })

      await tx.customerFeedbackLog.create({
        data: {
          feedbackId: id,
          operatorId: request.user.id,
          operatorLabel: request.user.realName,
          action: 'LINK_WORK_ITEM',
          fieldName: '关联研发需求',
          newValue: workItem.code
        }
      })

      await syncFeedbackStatusById(tx, id, request.user.id, request.user.realName, `关联需求 ${workItem.code}`)

      return tx.customerFeedbackItem.findUniqueOrThrow({
        where: { id },
        include: FEEDBACK_ITEM_INCLUDE
      })
    })

    return { item: formatFeedbackItem(updated) }
  })

  app.delete(
    '/api/feedback/items/:id/links/:workItemId',
    canConvertFeedback,
    async (request, reply) => {
      const params = request.params as { id: string; workItemId: string }
      const id = Number(params.id)
      const workItemId = Number(params.workItemId)
      if (!Number.isInteger(id) || !Number.isInteger(workItemId)) {
        return reply.code(400).send({ message: '无效参数' })
      }

      const workItem = await prisma.workItem.findUnique({
        where: { id: workItemId },
        select: { code: true }
      })

      const updated = await prisma.$transaction(async (tx) => {
        const deleted = await tx.feedbackWorkItemLink.deleteMany({
          where: { feedbackId: id, workItemId }
        })

        if (deleted.count > 0) {
          await tx.customerFeedbackLog.create({
            data: {
              feedbackId: id,
              operatorId: request.user.id,
              operatorLabel: request.user.realName,
              action: 'UNLINK_WORK_ITEM',
              fieldName: '取消关联研发需求',
              oldValue: workItem?.code || String(workItemId)
            }
          })

          await syncFeedbackStatusById(tx, id, request.user.id, request.user.realName, '取消关联研发需求')
        }

        return tx.customerFeedbackItem.findUniqueOrThrow({
          where: { id },
          include: FEEDBACK_ITEM_INCLUDE
        })
      })

      return { item: formatFeedbackItem(updated) }
    }
  )

  // ==================== Releases ====================
  app.get('/api/feedback/boards/:id/releases', canViewFeedback, async (request, reply) => {
    const boardId = Number((request.params as { id: string }).id)
    if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const board = await prisma.customerFeedbackBoard.findUnique({
      where: { id: boardId },
      select: { code: true }
    })
    if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

    const releases = await prisma.customerRelease.findMany({
      where: { boardId },
      orderBy: [{ releasedAt: 'desc' }, { id: 'desc' }],
      include: {
        createdBy: { select: { realName: true } },
        items: {
          where: { boardId },
          orderBy: { seqNo: 'asc' },
          select: {
            id: true,
            seqNo: true,
            moduleName: true,
            type: true,
            content: true,
            reporterName: true,
            section: { select: { boardId: true, name: true } }
          }
        }
      }
    })

    const dtoList: CustomerReleaseDTO[] = releases.map((r) => ({
      id: r.id,
      boardId: r.boardId,
      version: r.version,
      releasedAt: formatDateOnly(r.releasedAt),
      summary: r.summary,
      createdById: r.createdById,
      createdByName: r.createdBy?.realName ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      itemCount: r.items.length,
      items: r.items.map((it) => ({
        id: it.id,
        seqNo: it.seqNo,
        displayCode: formatFeedbackDisplayCode(board.code, it.seqNo),
        sectionName: it.section?.boardId === boardId ? it.section.name : null,
        moduleName: it.moduleName,
        type: it.type,
        content: it.content,
        reporterName: it.reporterName
      }))
    }))

    return { items: dtoList }
  })

  app.post('/api/feedback/boards/:id/releases', canManageReleases, async (request, reply) => {
    const boardId = Number((request.params as { id: string }).id)
    if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const parsed = createReleaseSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data

    const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: boardId } })
    if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

    const dup = await prisma.customerRelease.findUnique({
      where: { boardId_version: { boardId, version: d.version } }
    })
    if (dup) return reply.code(409).send({ message: `版本号「${d.version}」已存在` })

    const created = await prisma.$transaction(async (tx) => {
      const targetItems = await loadReleaseItems(tx, boardId, d.feedbackItemIds)
      const rel = await tx.customerRelease.create({
        data: {
          boardId,
          version: d.version,
          releasedAt: toDateObj(d.releasedAt),
          summary: d.summary,
          createdById: request.user.id
        }
      })

      if (d.feedbackItemIds.length > 0) {
        const now = new Date()
        for (const it of targetItems) {
          await tx.customerFeedbackItem.update({
            where: { id: it.id },
            data: {
              releaseId: rel.id,
              status: 'RELEASED',
              closedAt: now
            }
          })
          await tx.customerFeedbackLog.create({
            data: {
              feedbackId: it.id,
              operatorId: request.user.id,
              operatorLabel: request.user.realName,
              action: 'PUBLISH_RELEASE',
              fieldName: '发布上线',
              oldValue: getFeedbackStatusMeta(it.status).label,
              newValue: `已上线（版本 ${rel.version}）`
            }
          })
        }
      }

      return tx.customerRelease.findUniqueOrThrow({
        where: { id: rel.id },
        include: {
          createdBy: { select: { realName: true } },
          items: {
            where: { boardId },
            orderBy: { seqNo: 'asc' },
            select: {
              id: true,
              seqNo: true,
              moduleName: true,
              type: true,
              content: true,
              reporterName: true,
              section: { select: { boardId: true, name: true } }
            }
          }
        }
      })
    })

    const dto: CustomerReleaseDTO = {
      id: created.id,
      boardId: created.boardId,
      version: created.version,
      releasedAt: formatDateOnly(created.releasedAt),
      summary: created.summary,
      createdById: created.createdById,
      createdByName: created.createdBy?.realName ?? null,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
      itemCount: created.items.length,
      items: created.items.map((it) => ({
        id: it.id,
        seqNo: it.seqNo,
        displayCode: formatFeedbackDisplayCode(board.code, it.seqNo),
        sectionName: it.section?.boardId === boardId ? it.section.name : null,
        moduleName: it.moduleName,
        type: it.type,
        content: it.content,
        reporterName: it.reporterName
      }))
    }

    return reply.code(201).send({ release: dto })
  })

  app.patch('/api/feedback/releases/:id', canManageReleases, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效发布记录 ID' })

    const parsed = updateReleaseSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.customerRelease.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本发布记录不存在' })

    const d = parsed.data
    if (d.version && d.version !== existing.version) {
      const dup = await prisma.customerRelease.findFirst({
        where: { boardId: existing.boardId, version: d.version, id: { not: id } }
      })
      if (dup) return reply.code(409).send({ message: `版本号「${d.version}」已存在` })
    }

    const updated = await prisma.$transaction(async (tx) => {
      await loadReleaseItems(tx, existing.boardId, d.feedbackItemIds ?? [])
      const rel = await tx.customerRelease.update({
        where: { id },
        data: {
          ...(d.version !== undefined ? { version: d.version } : {}),
          ...(d.releasedAt !== undefined ? { releasedAt: toDateObj(d.releasedAt) } : {}),
          ...(d.summary !== undefined ? { summary: d.summary } : {})
        }
      })

      if (d.feedbackItemIds !== undefined) {
        await tx.customerFeedbackItem.updateMany({
          where: { boardId: existing.boardId, releaseId: id, id: { notIn: d.feedbackItemIds } },
          data: { releaseId: null }
        })
        if (d.feedbackItemIds.length > 0) {
          await tx.customerFeedbackItem.updateMany({
            where: { boardId: existing.boardId, id: { in: d.feedbackItemIds } },
            data: { releaseId: id, status: 'RELEASED', closedAt: new Date() }
          })
        }
      }

      return rel
    })

    return {
      release: {
        ...updated,
        releasedAt: formatDateOnly(updated.releasedAt),
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString()
      }
    }
  })

  app.delete('/api/feedback/releases/:id', canManageReleases, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效发布记录 ID' })

    await prisma.customerRelease.delete({ where: { id } })
    return { message: '版本发布记录已删除' }
  })

  // ==================== Tencent Docs Auth & Smart URL Import ====================
  const BOARD_PALETTE = [
    '#2563eb',
    '#0d9488',
    '#7c3aed',
    '#d97706',
    '#059669',
    '#e11d48',
    '#4f46e5',
    '#0891b2',
    '#ea580c',
    '#475569'
  ]

  function handleTencentDocsError(err: unknown, reply: FastifyReply) {
    if (err instanceof TencentDocsError) {
      return reply.code(err.statusCode).send({ code: err.code, message: err.message })
    }
    throw err
  }

  async function commitFeedbackImportTx(
    tx: Prisma.TransactionClient,
    boardId: number,
    operatorId: number,
    payload: {
      conflictStrategy: 'skip' | 'overwrite'
      externalDocUrl?: string | null
      items: Array<z.infer<typeof importItemSchema>>
      releases: Array<z.infer<typeof importReleaseSchema>>
    }
  ) {
    const { conflictStrategy, externalDocUrl, items, releases } = payload

    if (externalDocUrl && /^https?:\/\/\S+/i.test(externalDocUrl)) {
      await tx.customerFeedbackBoard.update({
        where: { id: boardId },
        data: { externalDocUrl }
      })
    }

    const existingSections = await tx.customerFeedbackSection.findMany({ where: { boardId } })
    const sectionMap = new Map(existingSections.map((s) => [s.name, s.id]))
    let maxSectionSort = existingSections.reduce((m, s) => Math.max(m, s.sortOrder), 0)

    let createdSections = 0
    const uniqueSectionNames = Array.from(new Set(items.map((i) => i.sectionName.trim()).filter(Boolean)))
    for (const sName of uniqueSectionNames) {
      if (!sectionMap.has(sName)) {
        maxSectionSort += 10
        const createdSec = await tx.customerFeedbackSection.create({
          data: { boardId, name: sName, sortOrder: maxSectionSort }
        })
        sectionMap.set(sName, createdSec.id)
        createdSections++
      }
    }

    const existingItems = await tx.customerFeedbackItem.findMany({
      where: { boardId },
      select: { id: true, content: true, section: { select: { name: true } } }
    })
    const existingItemByFp = new Map<string, number>()
    for (const ex of existingItems) {
      existingItemByFp.set(buildFeedbackContentFingerprint(ex.section?.name || '', ex.content), ex.id)
    }

    const maxAgg = await tx.customerFeedbackItem.aggregate({
      where: { boardId },
      _max: { seqNo: true, sortOrder: true }
    })
    let nextSeq = (maxAgg._max.seqNo ?? 0) + 1
    let nextSort = (maxAgg._max.sortOrder ?? 0) + 10

    let createdItems = 0
    let updatedItems = 0
    let skippedItems = 0

    for (const row of items) {
      const secName = row.sectionName.trim()
      const sectionId = secName ? (sectionMap.get(secName) ?? null) : null
      const fp = buildFeedbackContentFingerprint(secName, row.content)
      const existingId = existingItemByFp.get(fp)

      if (existingId) {
        if (conflictStrategy === 'skip') {
          skippedItems++
          continue
        }
        await tx.customerFeedbackItem.update({
          where: { id: existingId },
          data: {
            sectionId,
            moduleName: row.moduleName,
            reporterName: row.reporterName,
            reportedAt: toDateObj(row.reportedAt),
            type: row.type,
            priority: row.priority,
            status: row.status,
            ...(row.plannedReleaseHint !== undefined ? { plannedReleaseHint: row.plannedReleaseHint || null } : {}),
            customerReply: row.customerReply || null,
            internalNote: row.internalNote || null,
            closedAt: row.status === 'RELEASED' || row.status === 'REJECTED' ? new Date() : null
          }
        })
        updatedItems++
      } else {
        const created = await tx.customerFeedbackItem.create({
          data: {
            boardId,
            sectionId,
            seqNo: nextSeq++,
            moduleName: row.moduleName,
            reporterName: row.reporterName,
            reportedAt: toDateObj(row.reportedAt),
            type: row.type,
            content: row.content,
            priority: row.priority,
            status: row.status,
            plannedReleaseHint: row.plannedReleaseHint || null,
            customerReply: row.customerReply || null,
            internalNote: row.internalNote || null,
            source: 'IMPORT',
            closedAt: row.status === 'RELEASED' || row.status === 'REJECTED' ? new Date() : null,
            sortOrder: nextSort,
            createdById: operatorId
          }
        })
        nextSort += 10
        existingItemByFp.set(fp, created.id)
        createdItems++
      }
    }

    let createdReleases = 0
    let skippedReleases = 0
    for (const rel of releases) {
      const dupRel = await tx.customerRelease.findUnique({
        where: { boardId_version: { boardId, version: rel.version } }
      })
      if (dupRel) {
        if (conflictStrategy === 'overwrite') {
          await tx.customerRelease.update({
            where: { id: dupRel.id },
            data: {
              releasedAt: toDateObj(rel.releasedAt),
              summary: rel.summary
            }
          })
        } else {
          skippedReleases++
        }
      } else {
        await tx.customerRelease.create({
          data: {
            boardId,
            version: rel.version,
            releasedAt: toDateObj(rel.releasedAt),
            summary: rel.summary,
            createdById: operatorId
          }
        })
        createdReleases++
      }
    }

    return {
      createdSections,
      createdItems,
      updatedItems,
      skippedItems,
      createdReleases,
      skippedReleases
    }
  }

  app.get('/api/feedback/tencent-docs/auth/status', canReadTencentDocsAuth, async () => {
    const authStatus = await getTencentDocsAuthStatus()
    return { authStatus }
  })

  app.post('/api/feedback/tencent-docs/auth/start', canManageTencentDocsAuth, async () => {
    return startTencentDocsOAuth()
  })

  app.post('/api/feedback/tencent-docs/auth/poll', canManageTencentDocsAuth, async (request, reply) => {
    const parsed = tencentDocPollSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: '授权会话码无效' })
    }
    return pollTencentDocsOAuth(parsed.data.code, request.user.realName)
  })

  app.put('/api/feedback/tencent-docs/auth/token', canManageTencentDocsAuth, async (request, reply) => {
    const parsed = tencentDocSaveTokenSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      await verifyTencentDocsToken(parsed.data.token)
      const authStatus = await saveTencentDocsToken(parsed.data.token, request.user.realName)
      return { authStatus }
    } catch (err) {
      return handleTencentDocsError(err, reply)
    }
  })

  app.delete('/api/feedback/tencent-docs/auth/token', canManageTencentDocsAuth, async () => {
    await clearTencentDocsToken()
    return { message: '已解除腾讯文档授权绑定' }
  })

  // Single-board preview directly from a Tencent Docs URL
  app.post(
    '/api/feedback/boards/:id/import/tencent-doc/preview',
    canImportFeedback,
    async (request, reply) => {
      const boardId = Number((request.params as { id: string }).id)
      if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

      const parsed = tencentDocPreviewSchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: boardId } })
      if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

      const rawInput = (parsed.data.url || board.externalDocUrl || '').trim()
      const links = extractTencentDocLinks(rawInput, 1)
      if (links.length === 0) {
        return reply.code(400).send({
          message: '请粘贴有效的腾讯文档在线表格链接（如 https://docs.qq.com/sheet/...）'
        })
      }

      try {
        const token = await resolveTencentDocsToken()
        const fetched = await fetchTencentDocTables(token, links[0])
        const preview = await analyzeFeedbackSheets(fetched.tables, {
          fileName: `${fetched.docTitle}.xlsx`,
          boardId,
          sourceType: 'tencent_doc',
          docTitle: fetched.docTitle,
          docUrl: fetched.canonicalUrl,
          docType: fetched.docType
        })
        return { ...preview, importId: crypto.randomUUID() }
      } catch (err) {
        return handleTencentDocsError(err, reply)
      }
    }
  )

  // Batch analyze one or multiple Tencent Docs links (supports raw WeChat/DingTalk share text)
  app.post(
    '/api/feedback/import/tencent-docs/analyze',
    canImportFeedback,
    async (request, reply) => {
      const parsed = tencentDocsBatchAnalyzeSchema.safeParse(request.body ?? {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const combinedText = [parsed.data.text || '', ...(parsed.data.urls || [])].join('\n').trim()
      const links = extractTencentDocLinks(combinedText, 20)
      if (links.length === 0) {
        return reply.code(400).send({
          message: '未识别到腾讯文档链接，请粘贴包含 https://docs.qq.com/sheet/... 的链接或分享文本'
        })
      }

      let token: string
      try {
        token = await resolveTencentDocsToken()
      } catch (err) {
        return handleTencentDocsError(err, reply)
      }

      const existingBoards = await prisma.customerFeedbackBoard.findMany({
        where: { isArchived: false },
        select: { id: true, name: true, code: true, externalDocUrl: true }
      })
      const boardByFileId = new Map<string, { id: number; name: string; code: string }>()
      const boardByNameLower = new Map<string, { id: number; name: string; code: string }>()
      for (const b of existingBoards) {
        boardByNameLower.set(b.name.trim().toLowerCase(), { id: b.id, name: b.name, code: b.code })
        const fid = extractTencentDocFileId(b.externalDocUrl)
        if (fid) boardByFileId.set(fid, { id: b.id, name: b.name, code: b.code })
      }

      const docs: TencentDocsBatchAnalyzeDocDTO[] = new Array(links.length)
      let fatalAuthErr: TencentDocsError | null = null
      let cursor = 0
      const concurrency = Math.min(4, links.length)

      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (true) {
            if (fatalAuthErr) return
            const idx = cursor++
            if (idx >= links.length) return
            const link = links[idx]

            try {
              const fetched = await fetchTencentDocTables(token, link)
              const suggestedBoardName = deriveBoardNameFromDocTitle(fetched.docTitle)
              const matchedBoard =
                boardByFileId.get(link.fileId) ??
                boardByNameLower.get(suggestedBoardName.toLowerCase()) ??
                boardByNameLower.get(fetched.docTitle.toLowerCase()) ??
                null

              const preview = await analyzeFeedbackSheets(fetched.tables, {
                fileName: `${fetched.docTitle}.xlsx`,
                boardId: matchedBoard?.id ?? null,
                sourceType: 'tencent_doc',
                docTitle: fetched.docTitle,
                docUrl: fetched.canonicalUrl,
                docType: fetched.docType
              })

              docs[idx] = {
                inputUrl: link.inputUrl,
                canonicalUrl: fetched.canonicalUrl,
                fileId: link.fileId,
                docTitle: fetched.docTitle,
                docType: fetched.docType,
                suggestedBoardName,
                matchedBoard,
                error: null,
                preview
              }
            } catch (err) {
              if (
                err instanceof TencentDocsError &&
                (err.code === 'TENCENT_DOCS_AUTH_EXPIRED' || err.code === 'TENCENT_DOCS_VIP_REQUIRED')
              ) {
                fatalAuthErr = err
                return
              }
              const fallbackTitle = link.hintTitle || `文档 ${link.fileId.slice(0, 8)}`
              docs[idx] = {
                inputUrl: link.inputUrl,
                canonicalUrl: link.canonicalUrl,
                fileId: link.fileId,
                docTitle: fallbackTitle,
                docType: link.urlKind,
                suggestedBoardName: deriveBoardNameFromDocTitle(fallbackTitle),
                matchedBoard: boardByFileId.get(link.fileId) ?? null,
                error: err instanceof Error ? err.message : '文档抓取失败',
                preview: null
              }
            }
          }
        })
      )

      if (fatalAuthErr) {
        return handleTencentDocsError(fatalAuthErr, reply)
      }

      const validDocs = docs.filter(Boolean)
      const successCount = validDocs.filter((d) => !d.error && d.preview).length
      const response: TencentDocsBatchAnalyzeResponse = {
        importId: crypto.randomUUID(),
        totalUrls: validDocs.length,
        successCount,
        failedCount: validDocs.length - successCount,
        docs: validDocs
      }
      return response
    }
  )

  // Batch commit analyzed Tencent Docs into new or existing boards
  app.post(
    '/api/feedback/import/tencent-docs/commit',
    canImportFeedback,
    async (request, reply) => {
      const parsed = tencentDocsBatchCommitSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '导入参数有误' })
      }

      const hasCreateBoard = parsed.data.boards.some((b) => b.mode === 'create')
      if (hasCreateBoard && !hasPermission(request.user, 'feedback:board:manage')) {
        return reply.code(403).send({
          message: '批量导入时新建客户产线需要「维护客户产线与专题」权限，当前仅支持追加同步到已有产线'
        })
      }

      const response = await prisma.$transaction(
        async (tx) =>
          runWithImportReceipt<TencentDocsBatchCommitResponse>(tx, {
            scope: 'fb-batch',
            userId: request.user.id,
            importId: parsed.data.importId,
            payload: parsed.data,
            run: async () => {
              // 先完成整批目标与重名校验，避免写入前几本后因后续项冲突触发无谓回滚与锁占用
              const appendIds = new Set<number>()
              const createNames = new Set<string>()
              for (const entry of parsed.data.boards) {
                if (entry.mode === 'append') {
                  if (!entry.boardId) {
                    throw new HttpError(400, 'INVALID_BOARD', '追加导入模式下必须指定目标客户反馈本')
                  }
                  appendIds.add(entry.boardId)
                } else {
                  const boardName = (entry.boardName || '').trim()
                  if (!boardName) {
                    throw new HttpError(400, 'INVALID_BOARD_NAME', '新建反馈本时必须填写客户名称')
                  }
                  const lower = boardName.toLowerCase()
                  if (createNames.has(lower)) {
                    throw new HttpError(409, 'DUPLICATE_BOARD', `待新建的客户反馈本名称「${boardName}」重复`)
                  }
                  createNames.add(lower)
                }
              }

              const targetBoardMap = new Map<
                number,
                { id: number; name: string; code: string; externalDocUrl: string | null }
              >()
              if (appendIds.size > 0) {
                const existingTargets = await tx.customerFeedbackBoard.findMany({
                  where: { id: { in: [...appendIds] } },
                  select: { id: true, name: true, code: true, externalDocUrl: true }
                })
                for (const tb of existingTargets) targetBoardMap.set(tb.id, tb)
                for (const bid of appendIds) {
                  if (!targetBoardMap.has(bid)) {
                    throw new HttpError(404, 'BOARD_NOT_FOUND', `目标客户反馈本 #${bid} 不存在`)
                  }
                }
              }

              for (const entry of parsed.data.boards) {
                if (entry.mode !== 'create') continue
                const boardName = (entry.boardName || '').trim()
                const dupBoard = await tx.customerFeedbackBoard.findUnique({ where: { name: boardName } })
                if (dupBoard) {
                  throw new HttpError(
                    409,
                    'DUPLICATE_BOARD',
                    `客户反馈本「${boardName}」已存在，请修改名称或切换为「追加到已有反馈本」`
                  )
                }
              }

              const results: TencentDocsBatchCommitResultItemDTO[] = []
              const existingCount = await tx.customerFeedbackBoard.count()
              let colorOffset = existingCount
              const maxSortAgg = await tx.customerFeedbackBoard.aggregate({ _max: { sortOrder: true } })
              let nextSortOrder = maxSortAgg._max.sortOrder ?? 0

              for (const entry of parsed.data.boards) {
                if (entry.mode === 'append') {
                  const targetBoard = targetBoardMap.get(entry.boardId!)!
                  const summary = await commitFeedbackImportTx(tx, targetBoard.id, request.user.id, {
                    conflictStrategy: entry.conflictStrategy,
                    externalDocUrl: targetBoard.externalDocUrl || entry.externalDocUrl || null,
                    items: entry.items,
                    releases: entry.releases
                  })
                  results.push({
                    boardId: targetBoard.id,
                    boardName: targetBoard.name,
                    boardCode: targetBoard.code,
                    createdBoard: false,
                    ...summary
                  })
                } else {
                  const boardName = (entry.boardName || '').trim()
                  const code = await ensureUniqueBoardCode(tx, suggestBoardCode(boardName))
                  const color = BOARD_PALETTE[colorOffset++ % BOARD_PALETTE.length]
                  nextSortOrder += 10

                  const createdBoard = await tx.customerFeedbackBoard.create({
                    data: {
                      name: boardName,
                      code,
                      defaultProjectId: entry.defaultProjectId ?? null,
                      ownerId: request.user.id,
                      color,
                      externalDocUrl:
                        entry.externalDocUrl && /^https?:\/\/\S+/i.test(entry.externalDocUrl)
                          ? entry.externalDocUrl
                          : null,
                      autoReleaseOnWorkItemsDone: entry.autoReleaseOnWorkItemsDone ?? true,
                      shareEnabled: false,
                      shareToken: null,
                      allowPublicSubmit: false,
                      sortOrder: nextSortOrder
                    }
                  })

                  const summary = await commitFeedbackImportTx(tx, createdBoard.id, request.user.id, {
                    conflictStrategy: entry.conflictStrategy,
                    items: entry.items,
                    releases: entry.releases
                  })

                  results.push({
                    boardId: createdBoard.id,
                    boardName: createdBoard.name,
                    boardCode: createdBoard.code,
                    createdBoard: true,
                    ...summary
                  })
                }
              }

              return {
                totalBoardsCreated: results.filter((r) => r.createdBoard).length,
                totalBoardsUpdated: results.filter((r) => !r.createdBoard).length,
                totalItemsCreated: results.reduce((sum, r) => sum + r.createdItems, 0),
                totalItemsUpdated: results.reduce((sum, r) => sum + r.updatedItems, 0),
                totalItemsSkipped: results.reduce((sum, r) => sum + r.skippedItems, 0),
                totalReleasesCreated: results.reduce((sum, r) => sum + r.createdReleases, 0),
                results
              }
            }
          }),
        { timeout: 60000 }
      )
      return response
    }
  )

  // ==================== Excel Import & Export ====================
  app.post(
    '/api/feedback/boards/:id/import/preview',
    canImportFeedback,
    async (request, reply) => {
      const boardId = Number((request.params as { id: string }).id)
      if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

      const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: boardId } })
      if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

      const file = await request.file()
      if (!file) return reply.code(400).send({ message: '请上传 .xlsx 表格文件' })

      const buffer = await file.toBuffer()
      const preview = await parseFeedbackExcelBuffer(buffer, file.filename || '客户反馈.xlsx', boardId)
      return { ...preview, importId: crypto.randomUUID() }
    }
  )

  app.post(
    '/api/feedback/boards/:id/import/commit',
    canImportFeedback,
    async (request, reply) => {
      const boardId = Number((request.params as { id: string }).id)
      if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

      const parsed = importCommitSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '导入数据格式有误' })
      }

      const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: boardId } })
      if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

      const allowBindDocUrl =
        hasPermission(request.user, 'feedback:board:manage') || !board.externalDocUrl
      const summary = await prisma.$transaction(
        (tx) =>
          runWithImportReceipt(tx, {
            scope: 'fb-board',
            userId: request.user.id,
            importId: parsed.data.importId,
            payload: { boardId, ...parsed.data },
            run: () =>
              commitFeedbackImportTx(tx, boardId, request.user.id, {
                ...parsed.data,
                externalDocUrl: allowBindDocUrl ? parsed.data.externalDocUrl : undefined
              })
          }),
        { timeout: 60000 }
      )

      return { summary }
    }
  )

  app.get('/api/feedback/boards/:id/export', canExportFeedback, async (request, reply) => {
    const boardId = Number((request.params as { id: string }).id)
    if (!Number.isInteger(boardId)) return reply.code(400).send({ message: '无效反馈本 ID' })

    const q = request.query as { mode?: string; sectionId?: string; statuses?: string }
    const includeInternal = q.mode === 'internal'
    if (includeInternal && !hasPermission(request.user, 'feedback:export_internal')) {
      return reply.code(403).send({
        message: '当前账号缺少「导出内部完整版」权限，仅可导出客户同步版'
      })
    }

    const board = await prisma.customerFeedbackBoard.findUnique({ where: { id: boardId } })
    if (!board) return reply.code(404).send({ message: '客户反馈本不存在' })

    const where: Prisma.CustomerFeedbackItemWhereInput = { boardId }
    if (q.sectionId && Number.isInteger(Number(q.sectionId))) {
      where.sectionId = Number(q.sectionId)
    }
    const statuses = parseCsvStrings(q.statuses) as FeedbackStatus[]
    if (statuses.length) where.status = { in: statuses }

    const [items, releases] = await Promise.all([
      prisma.customerFeedbackItem.findMany({
        where,
        include: FEEDBACK_ITEM_INCLUDE,
        orderBy: [{ seqNo: 'asc' }, { id: 'asc' }]
      }),
      prisma.customerRelease.findMany({
        where: { boardId },
        orderBy: [{ releasedAt: 'desc' }, { id: 'desc' }],
        include: { _count: { select: { items: { where: { boardId } } } } }
      })
    ])

    const reqHost = String(request.headers['x-forwarded-host'] || request.headers.host || '').split(',')[0].trim()
    const reqProto = String(request.headers['x-forwarded-proto'] || request.protocol || 'https').split(',')[0].trim()
    const publicOrigin = reqHost ? `${reqProto}://${reqHost}` : ''

    const buffer = await buildFeedbackExcelExportBuffer({
      boardName: board.name,
      boardCode: board.code,
      includeInternal,
      publicOrigin,
      items: items.map((it) => ({
        seqNo: it.seqNo,
        sectionName: it.section?.boardId === boardId ? it.section.name : null,
        moduleName: it.moduleName,
        reporterName: it.reporterName,
        reportedAt: formatDateOnly(it.reportedAt),
        type: it.type,
        content: it.content,
        priority: it.priority,
        status: it.status,
        plannedReleaseHint: it.plannedReleaseHint,
        customerReply: includeInternal
          ? it.customerReply
          : sanitizePublicCustomerReply(it.customerReply, it.internalNote),
        internalNote: it.internalNote,
        releaseVersion: it.release?.boardId === boardId ? it.release.version : null,
        linkedSummary: it.workItemLinks
          .map((l) => `${l.workItem.code}${l.workItem.sprint ? `(${l.workItem.sprint.name})` : ''}`)
          .join(', ')
      })),
      releases: releases.map((r) => ({
        version: r.version,
        releasedAt: formatDateOnly(r.releasedAt),
        summary: r.summary,
        itemCount: r._count.items
      }))
    })

    const suffix = includeInternal ? '内部完整版' : '客户同步版'
    const fileName = `${board.name}-需求反馈跟踪-${suffix}-${dayjs().format('YYYYMMDD')}.xlsx`
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    return reply.send(buffer)
  })

  // ==================== Public Share Portal (No Login) ====================
  async function loadSharedBoard(token: string) {
    if (!token || token.length < 16 || token.length > 64) return null
    return prisma.customerFeedbackBoard.findFirst({
      where: { shareToken: token, shareEnabled: true, isArchived: false },
      include: {
        sections: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }
      }
    })
  }

  function extractPasscodeHeader(request: { headers: Record<string, unknown> }): string {
    const raw = request.headers['x-share-passcode']
    return typeof raw === 'string' ? raw.trim() : ''
  }

  app.get('/api/public/feedback/:token', async (request, reply) => {
    const token = String((request.params as { token: string }).token || '')
    const board = await loadSharedBoard(token)
    if (!board) {
      return reply.code(404).send({ message: '该分享链接已失效或已关闭访问，请联系项目对接人' })
    }

    if (board.sharePasscode) {
      const provided = extractPasscodeHeader(request)
      if (!provided || !safeEqualPasscode(board.sharePasscode, provided)) {
        return {
          requiresPasscode: true,
          boardName: board.name,
          boardColor: board.color
        }
      }
    }

    const [items, releases, obsReady] = await Promise.all([
      prisma.customerFeedbackItem.findMany({
        where: { boardId: board.id },
        include: FEEDBACK_ITEM_INCLUDE,
        orderBy: [{ seqNo: 'desc' }, { id: 'desc' }]
      }),
      prisma.customerRelease.findMany({
        where: { boardId: board.id },
        orderBy: [{ releasedAt: 'desc' }, { id: 'desc' }],
        include: {
          items: {
            where: { boardId: board.id },
            orderBy: { seqNo: 'asc' },
            select: {
              id: true,
              seqNo: true,
              moduleName: true,
              type: true,
              content: true,
              section: { select: { boardId: true, name: true } }
            }
          }
        }
      }),
      checkObsReady()
    ])

    const rawStats = computeStats(items.map((i) => ({ status: i.status, linkCount: i.workItemLinks.length })))

    const publicBoard: PublicFeedbackBoardDTO = {
      name: board.name,
      code: board.code,
      color: board.color,
      allowPublicSubmit: board.allowPublicSubmit,
      imageUploadEnabled: obsReady,
      sections: board.sections.map((s) => ({ id: s.id, name: s.name })),
      stats: {
        total: rawStats.total,
        pending: rawStats.pending,
        confirmed: rawStats.confirmed,
        scheduled: rawStats.scheduled,
        inProgress: rawStats.inProgress,
        completed: rawStats.completed,
        released: rawStats.released,
        deferred: rawStats.deferred,
        rejected: rawStats.rejected,
        resolutionRate: rawStats.resolutionRate
      }
    }

    const publicReleases: PublicCustomerReleaseDTO[] = releases.map((r) => ({
      id: r.id,
      version: r.version,
      releasedAt: formatDateOnly(r.releasedAt),
      summary: r.summary,
      itemCount: r.items.length,
      items: r.items.map((it) => ({
        id: it.id,
        seqNo: it.seqNo,
        displayCode: formatFeedbackDisplayCode(board.code, it.seqNo),
        sectionName: it.section?.boardId === board.id ? it.section.name : null,
        moduleName: it.moduleName,
        type: it.type,
        content: it.content
      }))
    }))

    return {
      requiresPasscode: false,
      board: publicBoard,
      items: items.map(toPublicFeedbackItem),
      releases: publicReleases
    }
  })

  app.post('/api/public/feedback/:token/verify', async (request, reply) => {
    const token = String((request.params as { token: string }).token || '')
    const board = await loadSharedBoard(token)
    if (!board) {
      return reply.code(404).send({ message: '该分享链接已失效或已关闭访问' })
    }

    const ip = clientIp(request) || 'unknown'
    if (!checkPublicRateLimit(`verify:${ip}:${token}`, 20, 10 * 60 * 1000)) {
      return reply.code(429).send({ message: '尝试次数过多，请稍后再试' })
    }

    const parsed = z.object({ passcode: z.string().trim() }).safeParse(request.body)
    const provided = parsed.success ? parsed.data.passcode : ''

    if (board.sharePasscode && !safeEqualPasscode(board.sharePasscode, provided)) {
      return reply.code(403).send({ message: '访问码不正确，请核对后重试' })
    }

    return { verified: true }
  })

  app.post('/api/public/feedback/:token/submit', async (request, reply) => {
    const token = String((request.params as { token: string }).token || '')
    const board = await loadSharedBoard(token)
    if (!board) {
      return reply.code(404).send({ message: '该分享链接已失效或已关闭访问' })
    }
    if (!board.allowPublicSubmit) {
      return reply.code(403).send({ message: '当前跟踪表为只读模式，暂未开放客户在线提交' })
    }
    if (board.sharePasscode) {
      const provided = extractPasscodeHeader(request)
      if (!provided || !safeEqualPasscode(board.sharePasscode, provided)) {
        return reply.code(403).send({ message: '访问码无效，请重新验证' })
      }
    }

    const ip = clientIp(request) || 'unknown'
    if (!checkPublicRateLimit(`submit:${ip}:${token}`, 20, 10 * 60 * 1000)) {
      return reply.code(429).send({ message: '提交过于频繁，请稍后再试' })
    }

    const parsed = publicSubmitSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '请检查填写内容' })
    }
    const d = parsed.data

    let validSectionId: number | null = null
    let targetSection: { id: number; name: string; defaultProjectId: number | null } | null = null
    if (d.sectionId) {
      targetSection = board.sections.find((s) => s.id === d.sectionId) ?? null
      validSectionId = targetSection?.id ?? null
    }

    const created = await prisma.$transaction(async (tx) => {
      const maxAgg = await tx.customerFeedbackItem.aggregate({
        where: { boardId: board.id },
        _max: { seqNo: true, sortOrder: true }
      })
      const nextSeq = (maxAgg._max.seqNo ?? 0) + 1
      const item = await tx.customerFeedbackItem.create({
        data: {
          boardId: board.id,
          sectionId: validSectionId,
          seqNo: nextSeq,
          moduleName: d.moduleName,
          reporterName: d.reporterName,
          reporterContact: d.reporterContact || null,
          reportedAt: toDateObj(),
          type: d.type,
          content: d.content,
          priority: d.priority,
          status: 'PENDING',
          source: 'PUBLIC_FORM',
          sortOrder: (maxAgg._max.sortOrder ?? 0) + 10
        },
        include: FEEDBACK_ITEM_INCLUDE
      })

      await tx.customerFeedbackLog.create({
        data: {
          feedbackId: item.id,
          operatorId: null,
          operatorLabel: `${d.reporterName}（客户提单）`,
          action: 'PUBLIC_SUBMIT',
          newValue: formatRichTextSummary(d.content, 120)
        }
      })

      return item
    })

    // Fire-and-forget DingTalk group notification if default project has a webhook
    void notifyDingTalkPublicFeedback({
      boardName: board.name,
      displayCode: formatFeedbackDisplayCode(board.code, created.seqNo),
      sectionName: targetSection?.name ?? null,
      moduleName: created.moduleName,
      reporterName: created.reporterName,
      type: created.type,
      priority: created.priority,
      content: created.content,
      projectId: targetSection?.defaultProjectId ?? board.defaultProjectId
    })

    return reply.code(201).send({ item: toPublicFeedbackItem(created) })
  })

  app.post('/api/public/feedback/:token/upload-image', async (request, reply) => {
    const token = String((request.params as { token: string }).token || '')
    const board = await loadSharedBoard(token)
    if (!board || !board.allowPublicSubmit) {
      return reply.code(403).send({ message: '当前页面未开放图片上传' })
    }
    if (board.sharePasscode) {
      const provided = extractPasscodeHeader(request)
      if (!provided || !safeEqualPasscode(board.sharePasscode, provided)) {
        return reply.code(403).send({ message: '访问码无效，请重新验证' })
      }
    }

    const ip = clientIp(request) || 'unknown'
    if (!checkPublicRateLimit(`upload:${ip}:${token}`, 30, 10 * 60 * 1000)) {
      return reply.code(429).send({ message: '图片上传过于频繁，请稍后再试' })
    }

    const file = await request.file()
    if (!file) return reply.code(400).send({ message: '请选择要上传的图片' })

    let buffer: Buffer
    try {
      buffer = await file.toBuffer()
    } catch (err) {
      if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({ code: 'IMAGE_TOO_LARGE', message: '单张图片大小不能超过 10MB' })
      }
      throw err
    }
    try {
      const uploaded = await uploadImageBufferToPrimaryObs(
        buffer,
        file.filename || 'customer-upload.png',
        `customer-feedback/${board.code.toLowerCase()}`
      )
      return reply.code(201).send(uploaded)
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })

  app.post('/api/public/feedback/:token/upload-file', async (request, reply) => {
    const token = String((request.params as { token: string }).token || '')
    const board = await loadSharedBoard(token)
    if (!board || !board.allowPublicSubmit) {
      return reply.code(403).send({ message: '当前页面未开放附件上传' })
    }
    if (board.sharePasscode) {
      const provided = extractPasscodeHeader(request)
      if (!provided || !safeEqualPasscode(board.sharePasscode, provided)) {
        return reply.code(403).send({ message: '访问码无效，请重新验证' })
      }
    }

    const ip = clientIp(request) || 'unknown'
    if (!checkPublicRateLimit(`upload-file:${ip}:${token}`, 20, 10 * 60 * 1000)) {
      return reply.code(429).send({ message: '附件上传过于频繁，请稍后再试' })
    }

    const file = await request.file()
    if (!file) return reply.code(400).send({ message: '请选择要上传的附件文件' })

    let buffer: Buffer
    try {
      buffer = await file.toBuffer()
    } catch (err) {
      if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({ code: 'FILE_TOO_LARGE', message: '单个附件大小不能超过 20MB' })
      }
      throw err
    }

    try {
      const uploaded = await uploadAttachmentBufferToPrimaryObs(
        buffer,
        file.filename || '',
        `customer-feedback/${board.code.toLowerCase()}/attachments`
      )
      return reply.code(201).send(uploaded)
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })
}
