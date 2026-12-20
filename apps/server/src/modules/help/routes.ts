import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  HELP_READ_PERMISSIONS,
  HELP_RELEASE_DEFAULT_COPY,
  getFeedbackStatusMeta,
  getStatusMeta,
  type HelpBrokenMdLinkDTO,
  type HelpDocCategoryDTO,
  type HelpDocDetailDTO,
  type HelpDocListItemDTO,
  type HelpDocStatus,
  type HelpHighlightCandidateDTO,
  type HelpReleaseDTO,
  type HelpReleaseStatus,
  type HelpReleaseType,
  type HelpSiteDTO,
  type PublicHelpDocDetailDTO,
  type PublicHelpExportJobDTO,
  type PublicHelpPortalDTO,
  type PublicHelpReleaseDTO,
  type PublicHelpSearchDocHitDTO,
  type PublicHelpSearchReleaseHitDTO,
  type PublicHelpSearchResponseDTO
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { HttpError } from '../../lib/errors.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import {
  createHelpVideoPresignedUpload,
  uploadHelpMediaBufferToPrimaryObs
} from '../storage/routes.js'
import { buildHelpMarkdownExport } from './export-md.js'
import { buildHelpPdfExport } from './export-pdf.js'
import {
  HELP_EXPORT_RETENTION_DAYS,
  computeExportJobStatus,
  getExportFilePath,
  kickHelpExportWorker,
  onHelpExportJobUpdate,
  startHelpExportScheduler,
  stopHelpExportScheduler
} from './export-worker.js'
import {
  analyzeSiteCascadeCategories,
  buildPublicDocTree,
  buildSearchSnippet,
  computeCategoryAllowedSiteIds,
  docCategoryMatchesScope,
  estimateReadingMinutes,
  extractBrokenMdLinks,
  extractDocHeadings,
  getGeneralSiteMap,
  getReleaseAudiences,
  getSharedSiteIds,
  matchMdLinkTarget,
  parseHighlightsJson,
  serializeHighlights,
  stripMarkdownForSearch,
  suggestNextReleaseVersion,
  toPublicDocNavTree
} from './scope.js'

const HELP_PUBLIC_BASE_URL_KEY = 'help.public_base_url'

const IMAGE_MAX_BYTES = 20 * 1024 * 1024
const VIDEO_MAX_BYTES = 300 * 1024 * 1024

const IMAGE_EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp'
}

const VIDEO_EXT_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  mov: 'video/quicktime'
}

function helpError(statusCode: number, message: string): HttpError {
  const code =
    statusCode === 404
      ? 'NOT_FOUND'
      : statusCode === 409
        ? 'CONFLICT'
        : statusCode === 410
          ? 'GONE'
          : 'INVALID_INPUT'
  return new HttpError(statusCode, code, message)
}

function generateShareToken(): string {
  return crypto.randomBytes(8).toString('base64url').replace(/[_-]/g, '').slice(0, 10)
}

function parsePositiveIntId(raw: unknown, label = 'ID'): number {
  const num = Number(raw)
  if (!Number.isInteger(num) || num <= 0) {
    throw helpError(400, `无效的${label}`)
  }
  return num
}

function normalizeOwnerId(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : ''
  return /^[0-9a-f]{32}$/i.test(s) ? s.toLowerCase() : null
}

function resolveOwnerFromRequest(request: FastifyRequest): string | null {
  const fromHeader = request.headers['x-help-export-owner']
  const headerVal = Array.isArray(fromHeader) ? fromHeader[0] : fromHeader
  const fromQuery = (request.query as Record<string, unknown> | undefined)?.owner
  return normalizeOwnerId(headerVal) ?? normalizeOwnerId(fromQuery)
}

function parseDateOnly(dateStr: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!m) throw helpError(400, '发布日期格式需为 YYYY-MM-DD')
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
}

function formatDateOnly(date: Date): string {
  return dayjs(date).format('YYYY-MM-DD')
}

function buildCategoryPathMap(
  categories: readonly { id: number; parentId: number | null; name: string }[]
): Map<number, string> {
  const byId = new Map(categories.map((c) => [c.id, c]))
  const pathMap = new Map<number, string>()
  for (const cat of categories) {
    const names: string[] = []
    const visited = new Set<number>()
    let cur: number | null = cat.id
    while (cur !== null) {
      if (visited.has(cur)) break
      visited.add(cur)
      const node = byId.get(cur)
      if (!node) break
      names.unshift(node.name)
      cur = node.parentId
    }
    pathMap.set(cat.id, names.join(' / '))
  }
  return pathMap
}

function collectDescendantCategoryIds(
  rootId: number,
  categories: readonly { id: number; parentId: number | null }[]
): Set<number> {
  const childrenMap = new Map<number, number[]>()
  for (const c of categories) {
    if (c.parentId !== null) {
      const arr = childrenMap.get(c.parentId) ?? []
      arr.push(c.id)
      childrenMap.set(c.parentId, arr)
    }
  }
  const result = new Set<number>()
  const stack = [rootId]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (result.has(cur)) continue
    result.add(cur)
    for (const childId of childrenMap.get(cur) ?? []) {
      stack.push(childId)
    }
  }
  return result
}

function wouldCreateCategoryCycle(
  categoryId: number,
  nextParentId: number | null,
  parentById: ReadonlyMap<number, number | null>
): boolean {
  let cursor = nextParentId
  const visited = new Set<number>([categoryId])
  while (cursor !== null) {
    if (visited.has(cursor)) return true
    visited.add(cursor)
    cursor = parentById.get(cursor) ?? null
  }
  return false
}

// ---- Zod Schemas ----

const helpSettingsSchema = z.object({
  publicBaseUrl: z.string().trim().max(255)
})

const siteCreateSchema = z.object({
  name: z.string().trim().min(1, '请输入站点名称').max(120),
  productLine: z.string().trim().min(1, '请输入或选择产品线').max(80),
  customerName: z.string().trim().min(1, '请输入客户/版本名称').max(120),
  slug: z
    .string()
    .trim()
    .min(1, '请输入站点标识 (slug)')
    .max(120)
    .regex(/^[a-zA-Z0-9._-]+$/, '站点标识仅支持字母、数字、点、横线和下划线'),
  description: z.string().trim().max(2000).optional().default(''),
  isGeneral: z.boolean().optional().default(false),
  status: z.enum(['ACTIVE', 'DISABLED']).optional().default('ACTIVE'),
  linkedProjectId: z.number().int().positive().nullable().optional(),
  linkedFeedbackBoardId: z.number().int().positive().nullable().optional()
})

const sitePatchSchema = siteCreateSchema.partial()

const siteBatchSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请先选择要操作的站点'),
  action: z.enum(['activate', 'disable', 'delete'])
})

const categoryCreateSchema = z.object({
  siteId: z.number().int().positive().nullable().optional().default(null),
  parentId: z.number().int().positive().nullable().optional().default(null),
  name: z.string().trim().min(1, '请输入栏目名称').max(120),
  slug: z
    .string()
    .trim()
    .min(1, '请输入栏目标识 (slug)')
    .max(120)
    .regex(/^[a-zA-Z0-9._-]+$/, '栏目标识仅支持字母、数字、点、横线和下划线'),
  sortOrder: z.number().int().min(0).max(999999).optional().default(0),
  status: z.enum(['ACTIVE', 'DISABLED']).optional().default('ACTIVE'),
  isDefaultOpen: z.boolean().optional().default(true)
})

const categoryPatchSchema = categoryCreateSchema.partial()

const categoryReorderSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.number().int().positive(),
        parentId: z.number().int().positive().nullable(),
        sortOrder: z.number().int().min(0).max(999999)
      })
    )
    .min(1)
})

const docCreateSchema = z.object({
  siteId: z.number().int().positive().nullable().optional().default(null),
  categoryId: z.number().int().positive('请选择所属栏目'),
  title: z.string().trim().min(1, '请输入文档标题').max(200),
  slug: z
    .string()
    .trim()
    .min(1, '请输入文档标识 (slug)')
    .max(160)
    .regex(/^[a-zA-Z0-9._-]+$/, '文档标识仅支持字母、数字、点、横线和下划线'),
  summary: z.string().trim().max(2000).optional().default(''),
  content: z.string().optional().default(''),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional().default('DRAFT'),
  sortOrder: z.number().int().min(0).max(999999).optional().default(0),
  isPinned: z.boolean().optional().default(false),
  internalNote: z.string().trim().max(500).optional().default('')
})

const docPatchSchema = docCreateSchema.partial()

const docBatchSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请先选择要操作的文档'),
  action: z.enum(['publish', 'archive', 'draft', 'delete', 'move_category']),
  categoryId: z.number().int().positive().optional()
})

const releaseCreateSchema = z.object({
  siteId: z.number().int().positive('请选择发布站点'),
  version: z.string().trim().max(80).optional().default(''),
  title: z.string().trim().max(200).optional().default(''),
  releaseType: z.enum(['FEATURE', 'MAJOR', 'MINOR', 'PATCH']).optional().default('FEATURE'),
  releaseDate: z.string().trim().min(1, '请选择发布日期'),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional().default('PUBLISHED'),
  summary: z.string().trim().max(4000).optional().default(''),
  highlights: z.array(z.string().trim().max(500)).optional().default([])
})

const releasePatchSchema = releaseCreateSchema.partial()

const releaseBatchSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, '请先选择要操作的发布日志'),
  action: z.enum(['publish', 'archive', 'delete', 'update_type']),
  releaseType: z.enum(['FEATURE', 'MAJOR', 'MINOR', 'PATCH']).optional()
})

const videoPresignSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(120),
  size: z.number().int().positive().max(VIDEO_MAX_BYTES, '视频文件大小不能超过 300MB'),
  title: z.string().trim().max(120).optional()
})

const exportJobCreateSchema = z.object({
  format: z.enum(['pdf', 'md'])
})

export async function helpRoutes(
  app: FastifyInstance,
  prisma = defaultPrisma,
  options?: { skipBackgroundWorkers?: boolean }
) {
  if (!options?.skipBackgroundWorkers) {
    app.addHook('onReady', async () => {
      startHelpExportScheduler()
      kickHelpExportWorker()
    })
    app.addHook('onClose', async () => {
      stopHelpExportScheduler()
    })
  }

  type HelpDbClient = typeof prisma

  async function runHelpTx<T>(fn: (tx: HelpDbClient) => Promise<T>): Promise<T> {
    if (typeof prisma.$transaction === 'function') {
      return prisma.$transaction((tx) => fn(tx as unknown as HelpDbClient))
    }
    return fn(prisma)
  }

  async function lockHelpSitesForUpdate(
    tx: HelpDbClient,
    siteIds: readonly number[]
  ): Promise<Set<number>> {
    const uniqueIds = [...new Set(siteIds.filter((n) => Number.isInteger(n) && n > 0))].sort(
      (a, b) => a - b
    )
    if (uniqueIds.length === 0) return new Set()
    if (typeof tx.$queryRaw === 'function') {
      const rows = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT id
        FROM help_sites
        WHERE id IN (${Prisma.join(uniqueIds)})
        ORDER BY id
        FOR UPDATE
      `
      return new Set(rows.map((r) => Number(r.id)))
    }
    const rows = await tx.helpSite.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true }
    })
    return new Set(rows.map((r) => r.id))
  }

  async function lockAllHelpCategoriesForUpdate(tx: HelpDbClient) {
    if (typeof tx.$queryRaw === 'function') {
      const rows = await tx.$queryRaw<
        Array<{
          id: number
          siteId: number | null
          parentId: number | null
          name: string
          slug: string
          sortOrder: number
          status: 'ACTIVE' | 'DISABLED'
          isDefaultOpen: number | boolean
        }>
      >`
        SELECT
          id,
          site_id AS siteId,
          parent_id AS parentId,
          name,
          slug,
          sort_order AS sortOrder,
          status,
          is_default_open AS isDefaultOpen
        FROM help_doc_categories
        ORDER BY id
        FOR UPDATE
      `
      return rows.map((r) => ({
        id: Number(r.id),
        siteId: r.siteId === null ? null : Number(r.siteId),
        parentId: r.parentId === null ? null : Number(r.parentId),
        name: r.name,
        slug: r.slug,
        sortOrder: Number(r.sortOrder),
        status: r.status,
        isDefaultOpen: Boolean(r.isDefaultOpen)
      }))
    }
    return tx.helpDocCategory.findMany({
      select: {
        id: true,
        siteId: true,
        parentId: true,
        name: true,
        slug: true,
        sortOrder: true,
        status: true,
        isDefaultOpen: true
      }
    })
  }

  function collectAncestorSiteIds(
    categoryIds: ReadonlyArray<number | null | undefined>,
    categories: ReadonlyArray<{ id: number; siteId: number | null; parentId: number | null }>
  ): number[] {
    const byId = new Map(categories.map((c) => [c.id, c]))
    const result = new Set<number>()
    for (const startId of categoryIds) {
      let cur = startId ?? null
      const visited = new Set<number>()
      while (cur !== null && !visited.has(cur)) {
        visited.add(cur)
        const node = byId.get(cur)
        if (!node) break
        if (node.siteId !== null) result.add(node.siteId)
        cur = node.parentId
      }
    }
    return [...result]
  }

  /**
   * 写入文档/栏目时严格按 `help_sites (ORDER BY id) -> help_doc_categories (ORDER BY id)` 顺序加排他锁，
   * 与删站事务形成统一锁序，彻底消除删站检查与并发挂载文档/子栏目之间的级联误删窗口（兼容 MySQL 5.7 & 8.0）。
   */
  async function lockHelpScopeForWrite(
    tx: HelpDbClient,
    targetSiteIds: ReadonlyArray<number | null | undefined>,
    targetCategoryIds: ReadonlyArray<number | null | undefined>
  ) {
    const initialCats =
      targetCategoryIds.some((cid) => cid != null)
        ? await tx.helpDocCategory.findMany({
            select: { id: true, siteId: true, parentId: true }
          })
        : []
    const candidateSiteIds = new Set<number>()
    for (const sid of targetSiteIds) {
      if (sid != null && Number.isInteger(sid) && sid > 0) candidateSiteIds.add(sid)
    }
    for (const sid of collectAncestorSiteIds(targetCategoryIds, initialCats)) {
      candidateSiteIds.add(sid)
    }

    const lockedSiteIds = await lockHelpSitesForUpdate(tx, [...candidateSiteIds])
    const lockedCategories = await lockAllHelpCategoriesForUpdate(tx)

    // 校验锁定后栏目祖先链是否并发迁移到未锁定的新站点（绝不逆序回锁，防止死锁）
    const postLockAncestorSites = collectAncestorSiteIds(targetCategoryIds, lockedCategories)
    for (const sid of postLockAncestorSites) {
      if (!candidateSiteIds.has(sid)) {
        throw helpError(409, '目标栏目的站点归属已发生并发变更，请刷新后重试')
      }
    }

    const allSites = await tx.helpSite.findMany()
    return { lockedSiteIds, lockedCategories, allSites }
  }

  async function assertSitesSafeToDelete(tx: HelpDbClient, targetSiteIds: readonly number[]) {
    if (targetSiteIds.length === 0) return
    const deleteSiteIdSet = new Set(targetSiteIds)
    const allCategories = await lockAllHelpCategoriesForUpdate(tx)
    const { cascadeCategoryIds, externalCategories } = analyzeSiteCascadeCategories(
      allCategories,
      deleteSiteIdSet
    )

    if (cascadeCategoryIds.size > 0) {
      const sortedCascadeCatIds = [...cascadeCategoryIds].sort((a, b) => a - b)
      const sortedDeleteSiteIds = [...deleteSiteIdSet].sort((a, b) => a - b)
      let externalDocCount = 0
      let sampleDocs: Array<{
        id: number
        title: string
        siteId: number | null
        site: { name: string; customerName: string } | null
      }> = []

      if (typeof tx.$queryRaw === 'function') {
        const lockedExternalDocs = await tx.$queryRaw<Array<{ id: number }>>`
          SELECT id
          FROM help_docs
          WHERE category_id IN (${Prisma.join(sortedCascadeCatIds)})
            AND (site_id IS NULL OR site_id NOT IN (${Prisma.join(sortedDeleteSiteIds)}))
          ORDER BY id
          FOR UPDATE
        `
        externalDocCount = lockedExternalDocs.length
        if (externalDocCount > 0) {
          sampleDocs = await tx.helpDoc.findMany({
            where: { id: { in: lockedExternalDocs.slice(0, 3).map((d) => Number(d.id)) } },
            select: {
              id: true,
              title: true,
              siteId: true,
              site: { select: { name: true, customerName: true } }
            },
            orderBy: { id: 'asc' }
          })
        }
      } else {
        const externalDocWhere = {
          categoryId: { in: sortedCascadeCatIds },
          OR: [{ siteId: null }, { siteId: { notIn: sortedDeleteSiteIds } }]
        }
        ;[externalDocCount, sampleDocs] = await Promise.all([
          tx.helpDoc.count({ where: externalDocWhere }),
          tx.helpDoc.findMany({
            where: externalDocWhere,
            select: {
              id: true,
              title: true,
              siteId: true,
              site: { select: { name: true, customerName: true } }
            },
            take: 3,
            orderBy: { id: 'asc' }
          })
        ])
      }

      if (externalDocCount > 0) {
        const sampleText = sampleDocs
          .map((doc) => {
            const ownerLabel = doc.site?.customerName || doc.site?.name || '全局'
            return `「${doc.title}」(${ownerLabel})`
          })
          .join('、')
        throw helpError(
          409,
          `无法删除所选站点：其栏目树下仍挂载着 ${externalDocCount} 篇其他站点/全局文档（如 ${sampleText}），直接删除会触发级联误删，请先迁移相关文档所属栏目后再删除`
        )
      }

      if (externalCategories.length > 0) {
        const sampleNames = externalCategories
          .slice(0, 3)
          .map((c) => `「${c.name}」`)
          .join('、')
        throw helpError(
          409,
          `无法删除所选站点：其栏目树下仍挂载着 ${externalCategories.length} 个其他站点/全局子栏目（如 ${sampleNames}），直接删除会触发级联误删，请先迁移相关子栏目后再删除`
        )
      }
    }
  }

  // ============================================================
  // 1. 基础设置（帮助中心独立公开域名）
  // ============================================================

  app.get(
    '/api/help/settings',
    { preHandler: [app.requireAnyPermission(HELP_READ_PERMISSIONS)] },
    async () => {
      const row = await prisma.systemSetting.findUnique({
        where: { key: HELP_PUBLIC_BASE_URL_KEY }
      })
      const publicBaseUrl = (row?.value ?? env.HELP_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '')
      return { publicBaseUrl }
    }
  )

  app.put(
    '/api/help/settings',
    { preHandler: [app.requirePermission('help:site:manage')] },
    async (request) => {
      const parsed = helpSettingsSchema.parse(request.body)
      const cleaned = parsed.publicBaseUrl.trim().replace(/\/+$/, '')
      if (cleaned && !/^https?:\/\/[^/\s]+/i.test(cleaned)) {
        throw helpError(400, '公开访问域名需以 https:// 或 http:// 开头')
      }
      await prisma.systemSetting.upsert({
        where: { key: HELP_PUBLIC_BASE_URL_KEY },
        update: { value: cleaned },
        create: { key: HELP_PUBLIC_BASE_URL_KEY, value: cleaned }
      })
      return { publicBaseUrl: cleaned }
    }
  )

  // ============================================================
  // 2. 客户站点管理（/api/help/sites）
  // ============================================================

  app.get(
    '/api/help/sites',
    { preHandler: [app.requireAnyPermission(HELP_READ_PERMISSIONS)] },
    async (request) => {
      const qObj = (request.query as Record<string, string | undefined>) ?? {}
      const productLineFilter = (qObj.productLine || '').trim()
      const statusFilter = (qObj.status || '').trim()
      const keyword = (qObj.q || '').trim().toLowerCase()

      const [allSites, allReleases, docCounts] = await Promise.all([
        prisma.helpSite.findMany({
          include: {
            linkedProject: { select: { id: true, name: true } },
            linkedFeedbackBoard: { select: { id: true, name: true } }
          },
          orderBy: [{ productLine: 'asc' }, { isGeneral: 'desc' }, { customerName: 'asc' }, { id: 'asc' }]
        }),
        prisma.helpRelease.findMany({
          select: {
            id: true,
            siteId: true,
            version: true,
            title: true,
            releaseDate: true,
            status: true,
            summary: true,
            highlightsJson: true
          },
          orderBy: [{ releaseDate: 'desc' }, { id: 'desc' }]
        }),
        prisma.helpDoc.groupBy({
          by: ['siteId', 'status'],
          _count: { _all: true }
        })
      ])

      const generalMap = getGeneralSiteMap(allSites)
      const audiencesMap = getReleaseAudiences(allSites)
      const productLines = [...new Set(allSites.map((s) => s.productLine))].sort((a, b) => a.localeCompare(b, 'zh-CN'))

      const docCountBySite = new Map<number, { total: number; published: number }>()
      for (const row of docCounts) {
        if (row.siteId === null) continue
        const entry = docCountBySite.get(row.siteId) ?? { total: 0, published: 0 }
        entry.total += row._count._all
        if (row.status === 'PUBLISHED') entry.published += row._count._all
        docCountBySite.set(row.siteId, entry)
      }

      const releasesBySite = new Map<number, typeof allReleases>()
      for (const r of allReleases) {
        const list = releasesBySite.get(r.siteId) ?? []
        list.push(r)
        releasesBySite.set(r.siteId, list)
      }

      const items: HelpSiteDTO[] = allSites
        .filter((s) => {
          if (productLineFilter && s.productLine !== productLineFilter) return false
          if (statusFilter && statusFilter !== 'all' && s.status !== statusFilter) return false
          if (keyword) {
            const siteRels = releasesBySite.get(s.id) ?? []
            const hay = [
              s.name,
              s.productLine,
              s.customerName,
              s.slug,
              s.shareToken,
              s.description,
              ...siteRels.map((r) => `${r.version} ${r.title}`)
            ]
              .join(' ')
              .toLowerCase()
            if (!hay.includes(keyword)) return false
          }
          return true
        })
        .map((s) => {
          const sharedIds = getSharedSiteIds(s, generalMap)
          const ownReleases = releasesBySite.get(s.id) ?? []
          const visiblePublished = allReleases.filter(
            (r) => r.status === 'PUBLISHED' && sharedIds.includes(r.siteId)
          )
          const latest = visiblePublished[0] ?? null
          const counts = docCountBySite.get(s.id) ?? { total: 0, published: 0 }

          return {
            id: s.id,
            name: s.name,
            productLine: s.productLine,
            customerName: s.customerName,
            slug: s.slug,
            shareToken: s.shareToken,
            description: s.description,
            isGeneral: s.isGeneral,
            status: s.status,
            linkedProjectId: s.linkedProjectId,
            linkedProjectName: s.linkedProject?.name ?? null,
            linkedFeedbackBoardId: s.linkedFeedbackBoardId,
            linkedFeedbackBoardName: s.linkedFeedbackBoard?.name ?? null,
            docCount: counts.total,
            publishedDocCount: counts.published,
            releaseCount: ownReleases.length,
            latestRelease: latest
              ? {
                  id: latest.id,
                  version: latest.version,
                  title: latest.title,
                  releaseDate: formatDateOnly(latest.releaseDate),
                  isInherited: latest.siteId !== s.id
                }
              : null,
            sharedAudienceNames: audiencesMap.get(s.id) ?? [],
            createdAt: s.createdAt.toISOString(),
            updatedAt: s.updatedAt.toISOString()
          }
        })

      return { items, productLines }
    }
  )

  app.post(
    '/api/help/sites',
    { preHandler: [app.requirePermission('help:site:manage')] },
    async (request, reply) => {
      const data = siteCreateSchema.parse(request.body)
      const existsSlug = await prisma.helpSite.findUnique({ where: { slug: data.slug } })
      if (existsSlug) {
        throw helpError(409, `站点标识「${data.slug}」已存在，请换一个标识`)
      }

      let shareToken = generateShareToken()
      for (let i = 0; i < 5; i++) {
        const dup = await prisma.helpSite.findUnique({ where: { shareToken } })
        if (!dup) break
        shareToken = generateShareToken()
      }

      const created = await prisma.helpSite.create({
        data: {
          name: data.name,
          productLine: data.productLine,
          customerName: data.customerName,
          slug: data.slug,
          shareToken,
          description: data.description ?? '',
          isGeneral: Boolean(data.isGeneral),
          status: data.status ?? 'ACTIVE',
          linkedProjectId: data.linkedProjectId ?? null,
          linkedFeedbackBoardId: data.linkedFeedbackBoardId ?? null,
          createdById: request.user!.id
        }
      })
      return reply.code(201).send(created)
    }
  )

  app.patch(
    '/api/help/sites/:id',
    { preHandler: [app.requirePermission('help:site:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '站点 ID')
      const data = sitePatchSchema.parse(request.body)
      const existing = await prisma.helpSite.findUnique({ where: { id } })
      if (!existing) throw helpError(404, '客户站点不存在')

      if (data.slug && data.slug !== existing.slug) {
        const dup = await prisma.helpSite.findUnique({ where: { slug: data.slug } })
        if (dup) throw helpError(409, `站点标识「${data.slug}」已存在`)
      }

      return prisma.helpSite.update({
        where: { id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.productLine !== undefined ? { productLine: data.productLine } : {}),
          ...(data.customerName !== undefined ? { customerName: data.customerName } : {}),
          ...(data.slug !== undefined ? { slug: data.slug } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.isGeneral !== undefined ? { isGeneral: data.isGeneral } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.linkedProjectId !== undefined ? { linkedProjectId: data.linkedProjectId } : {}),
          ...(data.linkedFeedbackBoardId !== undefined
            ? { linkedFeedbackBoardId: data.linkedFeedbackBoardId }
            : {})
        }
      })
    }
  )

  app.post(
    '/api/help/sites/:id/rotate-token',
    { preHandler: [app.requirePermission('help:site:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '站点 ID')
      const existing = await prisma.helpSite.findUnique({ where: { id } })
      if (!existing) throw helpError(404, '客户站点不存在')

      let shareToken = generateShareToken()
      for (let i = 0; i < 5; i++) {
        const dup = await prisma.helpSite.findUnique({ where: { shareToken } })
        if (!dup) break
        shareToken = generateShareToken()
      }

      return prisma.helpSite.update({
        where: { id },
        data: { shareToken }
      })
    }
  )

  app.delete(
    '/api/help/sites/:id',
    { preHandler: [app.requirePermission('help:site:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '站点 ID')
      await runHelpTx(async (tx) => {
        const lockedIds = await lockHelpSitesForUpdate(tx, [id])
        if (!lockedIds.has(id)) throw helpError(404, '客户站点不存在')
        await assertSitesSafeToDelete(tx, [id])
        await tx.helpSite.delete({ where: { id } })
      })
      return { ok: true, id }
    }
  )

  app.post(
    '/api/help/sites/batch',
    { preHandler: [app.requirePermission('help:site:manage')] },
    async (request) => {
      const { ids, action } = siteBatchSchema.parse(request.body)
      const uniqueIds = [...new Set(ids)].sort((a, b) => a - b)
      if (action === 'delete') {
        const affected = await runHelpTx(async (tx) => {
          const lockedIds = await lockHelpSitesForUpdate(tx, uniqueIds)
          const existingIds = uniqueIds.filter((id) => lockedIds.has(id))
          if (existingIds.length === 0) return 0
          await assertSitesSafeToDelete(tx, existingIds)
          const res = await tx.helpSite.deleteMany({ where: { id: { in: existingIds } } })
          return res.count
        })
        return { affected }
      }
      const nextStatus = action === 'activate' ? 'ACTIVE' : 'DISABLED'
      const res = await prisma.helpSite.updateMany({
        where: { id: { in: uniqueIds } },
        data: { status: nextStatus }
      })
      return { affected: res.count }
    }
  )

  // ============================================================
  // 3. 文档栏目树管理（/api/help/categories）
  // ============================================================

  app.get(
    '/api/help/categories',
    { preHandler: [app.requirePermission('help:doc:view')] },
    async () => {
      const [categories, sites, docCounts] = await Promise.all([
        prisma.helpDocCategory.findMany({
          include: {
            site: { select: { id: true, name: true, productLine: true, customerName: true } }
          },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
        }),
        prisma.helpSite.findMany(),
        prisma.helpDoc.groupBy({
          by: ['categoryId'],
          _count: { _all: true }
        })
      ])

      const allowedMap = computeCategoryAllowedSiteIds(categories, sites)
      const countMap = new Map(docCounts.map((r) => [r.categoryId, r._count._all]))

      const items: HelpDocCategoryDTO[] = categories.map((c) => ({
        id: c.id,
        siteId: c.siteId,
        parentId: c.parentId,
        name: c.name,
        slug: c.slug,
        sortOrder: c.sortOrder,
        status: c.status,
        isDefaultOpen: c.isDefaultOpen,
        siteName: c.site?.name ?? null,
        productLine: c.site?.productLine ?? null,
        customerName: c.site?.customerName ?? null,
        docCount: countMap.get(c.id) ?? 0,
        allowedSiteIds: allowedMap.get(c.id) ?? [],
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString()
      }))

      return { items }
    }
  )

  app.post(
    '/api/help/categories',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request, reply) => {
      const data = categoryCreateSchema.parse(request.body)
      const created = await runHelpTx(async (tx) => {
        const { lockedSiteIds, lockedCategories } = await lockHelpScopeForWrite(
          tx,
          [data.siteId],
          [data.parentId]
        )
        if (data.parentId !== null && !lockedCategories.some((c) => c.id === data.parentId)) {
          throw helpError(400, '指定的上级栏目不存在')
        }
        if (data.siteId !== null && !lockedSiteIds.has(data.siteId)) {
          throw helpError(400, '指定的所属站点不存在')
        }
        return tx.helpDocCategory.create({
          data: {
            siteId: data.siteId,
            parentId: data.parentId,
            name: data.name,
            slug: data.slug,
            sortOrder: data.sortOrder,
            status: data.status,
            isDefaultOpen: data.isDefaultOpen
          }
        })
      })
      return reply.code(201).send(created)
    }
  )

  app.patch(
    '/api/help/categories/:id',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '栏目 ID')
      const data = categoryPatchSchema.parse(request.body)
      return runHelpTx(async (tx) => {
        const { lockedSiteIds, lockedCategories } = await lockHelpScopeForWrite(
          tx,
          [data.siteId],
          [id, data.parentId]
        )
        const existing = lockedCategories.find((c) => c.id === id)
        if (!existing) throw helpError(404, '栏目不存在')

        if (data.siteId !== undefined && data.siteId !== null && !lockedSiteIds.has(data.siteId)) {
          throw helpError(400, '指定的所属站点不存在')
        }
        if (data.parentId !== undefined && data.parentId !== null) {
          if (!lockedCategories.some((c) => c.id === data.parentId)) {
            throw helpError(400, '指定的上级栏目不存在')
          }
          const parentMap = new Map(lockedCategories.map((c) => [c.id, c.parentId]))
          if (wouldCreateCategoryCycle(id, data.parentId, parentMap)) {
            throw helpError(400, '不能将栏目移动到自身或其子栏目下')
          }
        }

        return tx.helpDocCategory.update({
          where: { id },
          data: {
            ...(data.siteId !== undefined ? { siteId: data.siteId } : {}),
            ...(data.parentId !== undefined ? { parentId: data.parentId } : {}),
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(data.slug !== undefined ? { slug: data.slug } : {}),
            ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
            ...(data.status !== undefined ? { status: data.status } : {}),
            ...(data.isDefaultOpen !== undefined ? { isDefaultOpen: data.isDefaultOpen } : {})
          }
        })
      })
    }
  )

  app.post(
    '/api/help/categories/reorder',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const { items } = categoryReorderSchema.parse(request.body)
      await runHelpTx(async (tx) => {
        const { lockedCategories } = await lockHelpScopeForWrite(
          tx,
          [],
          items.flatMap((it) => [it.id, it.parentId])
        )
        const parentMap = new Map(lockedCategories.map((c) => [c.id, c.parentId]))

        for (const item of items) {
          if (!parentMap.has(item.id)) throw helpError(400, `栏目 #${item.id} 不存在`)
          if (item.parentId !== null && !parentMap.has(item.parentId)) {
            throw helpError(400, `上级栏目 #${item.parentId} 不存在`)
          }
          parentMap.set(item.id, item.parentId)
        }
        for (const item of items) {
          if (wouldCreateCategoryCycle(item.id, item.parentId, parentMap)) {
            throw helpError(400, '拖拽后的栏目层级存在循环引用，已取消保存')
          }
        }

        for (const item of items) {
          await tx.helpDocCategory.update({
            where: { id: item.id },
            data: { parentId: item.parentId, sortOrder: item.sortOrder }
          })
        }
      })
      return { ok: true, updated: items.length }
    }
  )

  app.delete(
    '/api/help/categories/:id',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '栏目 ID')
      const [childCount, docCount] = await Promise.all([
        prisma.helpDocCategory.count({ where: { parentId: id } }),
        prisma.helpDoc.count({ where: { categoryId: id } })
      ])
      if (childCount > 0 || docCount > 0) {
        throw helpError(409, '该栏目下仍有子栏目或文档，请先移出后再删除')
      }
      await prisma.helpDocCategory.delete({ where: { id } })
      return { ok: true, id }
    }
  )

  // ============================================================
  // 4. 文档管理（/api/help/docs）
  // ============================================================

  app.get(
    '/api/help/docs',
    { preHandler: [app.requirePermission('help:doc:view')] },
    async (request) => {
      const qObj = (request.query as Record<string, string | undefined>) ?? {}
      const siteIdRaw = (qObj.siteId || 'all').trim()
      const productLine = (qObj.productLine || '').trim()
      const categoryIdRaw = (qObj.categoryId || 'all').trim()
      const statusFilter = (qObj.status || 'all').trim()
      const keyword = (qObj.q || '').trim().toLowerCase()
      const includeInherited = qObj.includeInherited === '1' || qObj.includeInherited === 'true'
      const page = Math.max(1, Number(qObj.page) || 1)
      const pageSize = Math.min(500, Math.max(5, Number(qObj.pageSize) || 20))

      const [allSites, allCategories, allDocs] = await Promise.all([
        prisma.helpSite.findMany(),
        prisma.helpDocCategory.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
        prisma.helpDoc.findMany({
          select: {
            id: true,
            siteId: true,
            categoryId: true,
            title: true,
            slug: true,
            summary: true,
            status: true,
            sortOrder: true,
            isPinned: true,
            internalNote: true,
            createdAt: true,
            updatedAt: true,
            site: {
              select: {
                id: true,
                name: true,
                productLine: true,
                customerName: true,
                shareToken: true,
                status: true,
                isGeneral: true
              }
            },
            category: { select: { id: true, name: true } },
            createdBy: { select: { realName: true } },
            updatedBy: { select: { realName: true } }
          },
          orderBy: [{ isPinned: 'desc' }, { sortOrder: 'asc' }, { updatedAt: 'desc' }, { id: 'desc' }]
        })
      ])

      const generalMap = getGeneralSiteMap(allSites)
      const generalSiteIdSet = new Set(generalMap.values())
      const catPathMap = buildCategoryPathMap(allCategories)

      let categoryFilterSet: Set<number> | null = null
      if (categoryIdRaw && categoryIdRaw !== 'all') {
        const cid = Number(categoryIdRaw)
        if (Number.isInteger(cid) && cid > 0) {
          categoryFilterSet = collectDescendantCategoryIds(cid, allCategories)
        }
      }

      let sourceScopeByDocId: Map<number, 'SITE' | 'GENERAL' | 'GLOBAL'> | null = null
      let filtered = allDocs

      // 当选定了某个具体站点且开启「模拟客户最终可见」时，按继承覆写规则计算最终文档集
      if (includeInherited && siteIdRaw !== 'all' && siteIdRaw !== 'global') {
        const targetSiteId = Number(siteIdRaw)
        const targetSite = allSites.find((s) => s.id === targetSiteId)
        if (targetSite) {
          const sharedIds = getSharedSiteIds(targetSite, generalMap)
          const visibleSet = new Set<number | null>([null, ...sharedIds])
          const candidates = allDocs.filter((d) => visibleSet.has(d.siteId))
          const bestBySlug = new Map<
            string,
            { doc: (typeof allDocs)[number]; priority: number; source: 'SITE' | 'GENERAL' | 'GLOBAL' }
          >()
          for (const d of candidates) {
            if (statusFilter !== 'all' && d.status !== statusFilter) continue
            const priority = d.siteId === targetSite.id ? 0 : d.siteId !== null ? 1 : 2
            const source: 'SITE' | 'GENERAL' | 'GLOBAL' =
              priority === 0 ? 'SITE' : priority === 1 ? 'GENERAL' : 'GLOBAL'
            const key = d.slug.trim().toLowerCase()
            const cur = bestBySlug.get(key)
            if (!cur || priority < cur.priority) {
              bestBySlug.set(key, { doc: d, priority, source })
            }
          }
          sourceScopeByDocId = new Map()
          filtered = [...bestBySlug.values()].map((entry) => {
            sourceScopeByDocId!.set(entry.doc.id, entry.source)
            return entry.doc
          })
        }
      } else {
        if (siteIdRaw === 'global') {
          filtered = filtered.filter((d) => d.siteId === null)
        } else if (siteIdRaw !== 'all') {
          const sid = Number(siteIdRaw)
          if (Number.isInteger(sid) && sid > 0) {
            filtered = filtered.filter((d) => d.siteId === sid)
          }
        } else if (productLine) {
          if (productLine === '__global__') {
            filtered = filtered.filter((d) => d.siteId === null)
          } else {
            filtered = filtered.filter((d) => d.site?.productLine === productLine)
          }
        }
      }

      if (categoryFilterSet) {
        filtered = filtered.filter((d) => categoryFilterSet!.has(d.categoryId))
      }

      // 在状态过滤前统计当前范围下各状态数量
      const stats = {
        total: filtered.length,
        published: filtered.filter((d) => d.status === 'PUBLISHED').length,
        draft: filtered.filter((d) => d.status === 'DRAFT').length,
        archived: filtered.filter((d) => d.status === 'ARCHIVED').length
      }

      if (!includeInherited && statusFilter !== 'all') {
        filtered = filtered.filter((d) => d.status === statusFilter)
      }

      if (keyword) {
        filtered = filtered.filter((d) => {
          const hay = `${d.title} ${d.slug} ${d.summary} ${d.category?.name ?? ''} ${d.internalNote}`.toLowerCase()
          return hay.includes(keyword)
        })
      }

      const total = filtered.length
      const totalPages = Math.max(1, Math.ceil(total / pageSize))
      const safePage = Math.min(page, totalPages)
      const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize)

      const items: HelpDocListItemDTO[] = slice.map((d) => ({
        id: d.id,
        siteId: d.siteId,
        categoryId: d.categoryId,
        categoryName: d.category?.name ?? '—',
        categoryPath: catPathMap.get(d.categoryId) ?? d.category?.name ?? '—',
        title: d.title,
        slug: d.slug,
        summary: d.summary,
        status: d.status,
        sortOrder: d.sortOrder,
        isPinned: d.isPinned,
        internalNote: d.internalNote,
        siteName: d.site?.name ?? null,
        productLine: d.site?.productLine ?? null,
        customerName: d.site?.customerName ?? null,
        shareToken: d.site?.shareToken ?? null,
        siteStatus: d.site?.status ?? null,
        isGeneralSite: d.siteId !== null && (Boolean(d.site?.isGeneral) || generalSiteIdSet.has(d.siteId)),
        sourceScope: sourceScopeByDocId?.get(d.id),
        createdByName: d.createdBy?.realName ?? null,
        updatedByName: d.updatedBy?.realName ?? null,
        createdAt: d.createdAt.toISOString(),
        updatedAt: d.updatedAt.toISOString()
      }))

      return {
        items,
        pagination: { page: safePage, pageSize, total, totalPages },
        stats
      }
    }
  )

  app.get(
    '/api/help/docs/broken-links',
    { preHandler: [app.requirePermission('help:doc:view')] },
    async () => {
      const [sites, docs] = await Promise.all([
        prisma.helpSite.findMany(),
        prisma.helpDoc.findMany({
          select: { id: true, siteId: true, title: true, slug: true, content: true, status: true }
        })
      ])
      const generalMap = getGeneralSiteMap(sites)
      const siteById = new Map(sites.map((s) => [s.id, s]))

      const items: HelpBrokenMdLinkDTO[] = []
      for (const doc of docs) {
        const rawLinks = extractBrokenMdLinks(doc.content)
        if (rawLinks.length === 0) continue

        const site = doc.siteId ? siteById.get(doc.siteId) : null
        const visibleIds = site ? new Set<number | null>([null, ...getSharedSiteIds(site, generalMap)]) : new Set<number | null>([null])
        const candidates = docs
          .filter((c) => visibleIds.has(c.siteId))
          .map((c) => ({ slug: c.slug, title: c.title }))

        for (const rawLink of rawLinks) {
          const matched = matchMdLinkTarget(rawLink, candidates)
          items.push({
            docId: doc.id,
            docTitle: doc.title,
            docSlug: doc.slug,
            siteId: doc.siteId,
            siteLabel: site ? `${site.productLine} / ${site.customerName}` : '所有客户',
            rawLink,
            matchedTargetSlug: matched?.slug ?? null,
            matchedTargetTitle: matched?.title ?? null
          })
        }
      }
      return { items, total: items.length }
    }
  )

  app.post(
    '/api/help/docs/fix-broken-links',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const [sites, docs] = await Promise.all([
        prisma.helpSite.findMany(),
        prisma.helpDoc.findMany({
          select: { id: true, siteId: true, title: true, slug: true, content: true }
        })
      ])
      const generalMap = getGeneralSiteMap(sites)
      const siteById = new Map(sites.map((s) => [s.id, s]))

      let fixedDocs = 0
      let fixedLinks = 0

      for (const doc of docs) {
        const rawLinks = extractBrokenMdLinks(doc.content)
        if (rawLinks.length === 0) continue

        const site = doc.siteId ? siteById.get(doc.siteId) : null
        const visibleIds = site ? new Set<number | null>([null, ...getSharedSiteIds(site, generalMap)]) : new Set<number | null>([null])
        const candidates = docs
          .filter((c) => visibleIds.has(c.siteId))
          .map((c) => ({ slug: c.slug, title: c.title }))

        let updatedContent = doc.content
        let changedCount = 0

        updatedContent = updatedContent.replace(
          /(?<!!)\[([^\]]+)\]\(([^)\s]+?\.md(?:#[^)\s]*)?)\)/gi,
          (full, label: string, href: string) => {
            if (/^https?:\/\//i.test(href)) return full
            const matched = matchMdLinkTarget(href, candidates)
            if (!matched) return full
            const hashPart = href.includes('#') ? href.slice(href.indexOf('#')) : ''
            changedCount++
            return `[${label}](doc:${matched.slug}${hashPart})`
          }
        )

        if (changedCount > 0) {
          await prisma.helpDoc.update({
            where: { id: doc.id },
            data: { content: updatedContent, updatedById: request.user!.id }
          })
          fixedDocs++
          fixedLinks += changedCount
        }
      }

      return { fixedDocs, fixedLinks }
    }
  )

  app.get(
    '/api/help/docs/:id',
    { preHandler: [app.requirePermission('help:doc:view')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '文档 ID')
      const [doc, allCategories] = await Promise.all([
        prisma.helpDoc.findUnique({
          where: { id },
          include: {
            site: {
              select: {
                id: true,
                name: true,
                productLine: true,
                customerName: true,
                shareToken: true,
                status: true,
                isGeneral: true
              }
            },
            category: { select: { id: true, name: true } },
            createdBy: { select: { realName: true } },
            updatedBy: { select: { realName: true } }
          }
        }),
        prisma.helpDocCategory.findMany({ select: { id: true, parentId: true, name: true } })
      ])
      if (!doc) throw helpError(404, '文档不存在')

      const catPathMap = buildCategoryPathMap(allCategories)
      const dto: HelpDocDetailDTO = {
        id: doc.id,
        siteId: doc.siteId,
        categoryId: doc.categoryId,
        categoryName: doc.category.name,
        categoryPath: catPathMap.get(doc.categoryId) ?? doc.category.name,
        title: doc.title,
        slug: doc.slug,
        summary: doc.summary,
        content: doc.content,
        status: doc.status,
        sortOrder: doc.sortOrder,
        isPinned: doc.isPinned,
        internalNote: doc.internalNote,
        siteName: doc.site?.name ?? null,
        productLine: doc.site?.productLine ?? null,
        customerName: doc.site?.customerName ?? null,
        shareToken: doc.site?.shareToken ?? null,
        siteStatus: doc.site?.status ?? null,
        isGeneralSite: Boolean(doc.site?.isGeneral),
        createdByName: doc.createdBy?.realName ?? null,
        updatedByName: doc.updatedBy?.realName ?? null,
        createdAt: doc.createdAt.toISOString(),
        updatedAt: doc.updatedAt.toISOString()
      }
      return dto
    }
  )

  app.post(
    '/api/help/docs',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request, reply) => {
      const data = docCreateSchema.parse(request.body)
      const created = await runHelpTx(async (tx) => {
        const { lockedSiteIds, lockedCategories, allSites } = await lockHelpScopeForWrite(
          tx,
          [data.siteId],
          [data.categoryId]
        )

        if (data.siteId !== null && !lockedSiteIds.has(data.siteId)) {
          throw helpError(404, '目标站点不存在或已被删除')
        }

        if (!docCategoryMatchesScope(data.categoryId, data.siteId, lockedCategories, allSites)) {
          throw helpError(400, '当前所选栏目与文档发布范围不匹配（或栏目已停用），请重新选择栏目')
        }

        const dup = await tx.helpDoc.findFirst({
          where: { slug: data.slug, siteId: data.siteId }
        })
        if (dup) {
          throw helpError(409, `当前发布范围下已存在标识为「${data.slug}」的文档`)
        }

        return tx.helpDoc.create({
          data: {
            siteId: data.siteId,
            categoryId: data.categoryId,
            title: data.title,
            slug: data.slug,
            summary: data.summary,
            content: data.content,
            status: data.status,
            sortOrder: data.sortOrder,
            isPinned: data.isPinned,
            internalNote: data.internalNote,
            createdById: request.user!.id,
            updatedById: request.user!.id
          }
        })
      })
      return reply.code(201).send(created)
    }
  )

  app.patch(
    '/api/help/docs/:id',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '文档 ID')
      const data = docPatchSchema.parse(request.body)
      return runHelpTx(async (tx) => {
        const current = await tx.helpDoc.findUnique({ where: { id } })
        if (!current) throw helpError(404, '文档不存在')

        const nextSiteId = data.siteId !== undefined ? data.siteId : current.siteId
        const nextCategoryId = data.categoryId !== undefined ? data.categoryId : current.categoryId
        const nextSlug = data.slug !== undefined ? data.slug : current.slug
        const nextStatus: HelpDocStatus = data.status ?? current.status

        const unchangedScope = nextSiteId === current.siteId && nextCategoryId === current.categoryId
        const newlyPublished = nextStatus === 'PUBLISHED' && current.status !== 'PUBLISHED'

        if (!unchangedScope || newlyPublished) {
          const { lockedSiteIds, lockedCategories, allSites } = await lockHelpScopeForWrite(
            tx,
            [current.siteId, nextSiteId],
            [current.categoryId, nextCategoryId]
          )
          if (nextSiteId !== null && !lockedSiteIds.has(nextSiteId)) {
            throw helpError(404, '目标站点不存在或已被删除')
          }
          if (!docCategoryMatchesScope(nextCategoryId, nextSiteId, lockedCategories, allSites)) {
            throw helpError(400, '当前所选栏目与文档发布范围不匹配（或栏目已停用），请重新选择栏目')
          }
        }

        if (nextSlug !== current.slug || nextSiteId !== current.siteId) {
          const dup = await tx.helpDoc.findFirst({
            where: { slug: nextSlug, siteId: nextSiteId, id: { not: id } }
          })
          if (dup) {
            throw helpError(409, `当前发布范围下已存在标识为「${nextSlug}」的文档`)
          }
        }

        return tx.helpDoc.update({
          where: { id },
          data: {
            ...(data.siteId !== undefined ? { siteId: data.siteId } : {}),
            ...(data.categoryId !== undefined ? { categoryId: data.categoryId } : {}),
            ...(data.title !== undefined ? { title: data.title } : {}),
            ...(data.slug !== undefined ? { slug: data.slug } : {}),
            ...(data.summary !== undefined ? { summary: data.summary } : {}),
            ...(data.content !== undefined ? { content: data.content } : {}),
            ...(data.status !== undefined ? { status: data.status } : {}),
            ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
            ...(data.isPinned !== undefined ? { isPinned: data.isPinned } : {}),
            ...(data.internalNote !== undefined ? { internalNote: data.internalNote } : {}),
            updatedById: request.user!.id
          }
        })
      })
    }
  )

  app.post(
    '/api/help/docs/:id/publish',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '文档 ID')
      const doc = await prisma.helpDoc.findUnique({ where: { id } })
      if (!doc) throw helpError(404, '文档不存在')

      if (doc.status !== 'PUBLISHED') {
        const [allCategories, allSites] = await Promise.all([
          prisma.helpDocCategory.findMany(),
          prisma.helpSite.findMany()
        ])
        if (!docCategoryMatchesScope(doc.categoryId, doc.siteId, allCategories, allSites)) {
          throw helpError(400, '当前栏目与文档发布范围不匹配，请编辑文档并选择可用栏目后再发布')
        }
      }
      return prisma.helpDoc.update({
        where: { id },
        data: { status: 'PUBLISHED', updatedById: request.user!.id }
      })
    }
  )

  app.post(
    '/api/help/docs/:id/archive',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '文档 ID')
      const doc = await prisma.helpDoc.findUnique({ where: { id } })
      if (!doc) throw helpError(404, '文档不存在')
      return prisma.helpDoc.update({
        where: { id },
        data: { status: 'ARCHIVED', updatedById: request.user!.id }
      })
    }
  )

  app.delete(
    '/api/help/docs/:id',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '文档 ID')
      const doc = await prisma.helpDoc.findUnique({ where: { id } })
      if (!doc) throw helpError(404, '文档不存在')
      await prisma.helpDoc.delete({ where: { id } })
      return { ok: true, id }
    }
  )

  app.post(
    '/api/help/docs/batch',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const { ids, action, categoryId } = docBatchSchema.parse(request.body)
      const uniqueIds = [...new Set(ids)]

      const rows = await prisma.helpDoc.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true, siteId: true, categoryId: true, status: true }
      })
      if (rows.length !== uniqueIds.length) {
        throw helpError(409, '部分文档已不存在，请刷新列表后重试')
      }

      if (action === 'delete') {
        const res = await prisma.helpDoc.deleteMany({ where: { id: { in: uniqueIds } } })
        return { affected: res.count }
      }

      if (action === 'move_category') {
        if (!categoryId) throw helpError(400, '请选择目标栏目')
        const affected = await runHelpTx(async (tx) => {
          const freshRows = await tx.helpDoc.findMany({
            where: { id: { in: uniqueIds } },
            select: { id: true, siteId: true, categoryId: true, status: true }
          })
          if (freshRows.length !== uniqueIds.length) {
            throw helpError(409, '部分文档已不存在，请刷新列表后重试')
          }
          const { lockedCategories, allSites } = await lockHelpScopeForWrite(
            tx,
            freshRows.map((r) => r.siteId),
            [categoryId]
          )
          for (const row of freshRows) {
            if (!docCategoryMatchesScope(categoryId, row.siteId, lockedCategories, allSites)) {
              throw helpError(400, '目标栏目不可用或与部分选中文档的发布范围不匹配，整批操作已取消')
            }
          }
          const res = await tx.helpDoc.updateMany({
            where: { id: { in: uniqueIds } },
            data: { categoryId, updatedById: request.user!.id }
          })
          return res.count
        })
        return { affected }
      }

      if (action === 'publish') {
        const [allCategories, allSites] = await Promise.all([
          prisma.helpDocCategory.findMany(),
          prisma.helpSite.findMany()
        ])
        for (const row of rows) {
          if (
            row.status !== 'PUBLISHED' &&
            !docCategoryMatchesScope(row.categoryId, row.siteId, allCategories, allSites)
          ) {
            throw helpError(400, '部分文档的所属栏目与发布范围不匹配，请修正后再发布')
          }
        }
      }

      const nextStatus: HelpDocStatus =
        action === 'publish' ? 'PUBLISHED' : action === 'archive' ? 'ARCHIVED' : 'DRAFT'
      const res = await prisma.helpDoc.updateMany({
        where: { id: { in: uniqueIds } },
        data: { status: nextStatus, updatedById: request.user!.id }
      })
      return { affected: res.count }
    }
  )

  // ============================================================
  // 5. 帮助中心富媒体上传（复用主 OBS 配置）
  // ============================================================

  app.post(
    '/api/help/media/upload-image',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const file = await request.file({ limits: { fileSize: IMAGE_MAX_BYTES } })
      if (!file) throw helpError(400, '请选择要上传的图片文件')

      const filename = file.filename || 'image.png'
      const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : ''
      const mime = IMAGE_EXT_MIME[ext]
      if (!mime) {
        throw helpError(400, '仅支持 jpg、jpeg、png、gif、webp 格式图片')
      }

      const buffer = await file.toBuffer()
      const uploaded = await uploadHelpMediaBufferToPrimaryObs({
        buffer,
        ext: ext === 'jpeg' ? 'jpg' : ext,
        contentType: mime,
        mediaType: 'images',
        filename,
        maxBytes: IMAGE_MAX_BYTES
      })

      const titleField = file.fields?.title
      const customTitle =
        titleField && 'value' in titleField && typeof titleField.value === 'string'
          ? titleField.value.trim()
          : ''
      const title = customTitle || filename.replace(/\.[^.]+$/, '') || '图片'

      return {
        ...uploaded,
        title,
        markdown: `![${title}](${uploaded.url})`
      }
    }
  )

  app.post(
    '/api/help/media/video-presign',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const data = videoPresignSchema.parse(request.body)
      const ext = data.filename.includes('.') ? data.filename.split('.').pop()!.toLowerCase() : ''
      const mime = VIDEO_EXT_MIME[ext]
      if (!mime) {
        throw helpError(400, '仅支持 mp4、webm、ogv、ogg、mov 格式视频')
      }

      const presigned = await createHelpVideoPresignedUpload({
        ext,
        contentType: data.contentType || mime,
        filename: data.filename
      })
      const title = data.title?.trim() || data.filename.replace(/\.[^.]+$/, '') || '演示视频'

      return {
        ...presigned,
        title,
        markdown: `@[video:${title}](${presigned.publicUrl})`
      }
    }
  )

  app.post(
    '/api/help/media/upload-video',
    { preHandler: [app.requirePermission('help:doc:manage')] },
    async (request) => {
      const file = await request.file({ limits: { fileSize: VIDEO_MAX_BYTES } })
      if (!file) throw helpError(400, '请选择要上传的视频文件')

      const filename = file.filename || 'video.mp4'
      const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : ''
      const mime = VIDEO_EXT_MIME[ext]
      if (!mime) {
        throw helpError(400, '仅支持 mp4、webm、ogv、ogg、mov 格式视频')
      }

      const buffer = await file.toBuffer()
      const uploaded = await uploadHelpMediaBufferToPrimaryObs({
        buffer,
        ext,
        contentType: mime,
        mediaType: 'videos',
        filename,
        maxBytes: VIDEO_MAX_BYTES
      })

      const titleField = file.fields?.title
      const customTitle =
        titleField && 'value' in titleField && typeof titleField.value === 'string'
          ? titleField.value.trim()
          : ''
      const title = customTitle || filename.replace(/\.[^.]+$/, '') || '演示视频'

      return {
        ...uploaded,
        title,
        markdown: `@[video:${title}](${uploaded.url})`
      }
    }
  )

  // ============================================================
  // 6. 发布日志管理（/api/help/releases）
  // ============================================================

  app.get(
    '/api/help/releases',
    { preHandler: [app.requirePermission('help:release:view')] },
    async (request) => {
      const qObj = (request.query as Record<string, string | undefined>) ?? {}
      const productLine = (qObj.productLine || '').trim()
      const siteIdRaw = (qObj.siteId || 'all').trim()
      const statusFilter = (qObj.status || 'all').trim()
      const typeFilter = (qObj.releaseType || 'all').trim()
      const keyword = (qObj.q || '').trim().toLowerCase()
      const page = Math.max(1, Number(qObj.page) || 1)
      const pageSize = Math.min(500, Math.max(5, Number(qObj.pageSize) || 20))

      const [allSites, allReleases] = await Promise.all([
        prisma.helpSite.findMany(),
        prisma.helpRelease.findMany({
          include: {
            site: true,
            createdBy: { select: { realName: true } }
          },
          orderBy: [{ releaseDate: 'desc' }, { id: 'desc' }]
        })
      ])

      const audiencesMap = getReleaseAudiences(allSites)
      const stats = {
        activeSites: allSites.filter((s) => s.status === 'ACTIVE').length,
        totalReleases: allReleases.length,
        publishedReleases: allReleases.filter((r) => r.status === 'PUBLISHED').length,
        draftReleases: allReleases.filter((r) => r.status === 'DRAFT').length
      }

      let filtered = allReleases
      if (productLine) {
        filtered = filtered.filter((r) => r.site.productLine === productLine)
      }
      if (siteIdRaw !== 'all') {
        const sid = Number(siteIdRaw)
        if (Number.isInteger(sid) && sid > 0) {
          filtered = filtered.filter((r) => r.siteId === sid)
        }
      }
      if (statusFilter !== 'all') {
        filtered = filtered.filter((r) => r.status === statusFilter)
      }
      if (typeFilter !== 'all') {
        filtered = filtered.filter((r) => r.releaseType === typeFilter)
      }
      if (keyword) {
        filtered = filtered.filter((r) => {
          const hay = `${r.version} ${r.title} ${r.summary} ${r.highlightsJson} ${r.site.name} ${r.site.customerName}`.toLowerCase()
          return hay.includes(keyword)
        })
      }

      const total = filtered.length
      const totalPages = Math.max(1, Math.ceil(total / pageSize))
      const safePage = Math.min(page, totalPages)
      const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize)

      const items: HelpReleaseDTO[] = slice.map((r) => ({
        id: r.id,
        siteId: r.siteId,
        siteName: r.site.name,
        productLine: r.site.productLine,
        customerName: r.site.customerName,
        shareToken: r.site.shareToken,
        siteStatus: r.site.status,
        isGeneralSite: r.site.isGeneral,
        sharedAudienceNames: audiencesMap.get(r.siteId) ?? [],
        version: r.version,
        title: r.title,
        releaseType: r.releaseType,
        releaseDate: formatDateOnly(r.releaseDate),
        status: r.status,
        summary: r.summary,
        highlights: parseHighlightsJson(r.highlightsJson),
        createdByName: r.createdBy?.realName ?? null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString()
      }))

      return {
        items,
        pagination: { page: safePage, pageSize, total, totalPages },
        stats
      }
    }
  )

  app.get(
    '/api/help/releases/suggest-version',
    { preHandler: [app.requirePermission('help:release:view')] },
    async (request) => {
      const qObj = (request.query as Record<string, string | undefined>) ?? {}
      const siteId = parsePositiveIntId(qObj.siteId, '站点 ID')
      const releaseDate = qObj.releaseDate || dayjs().format('YYYY-MM-DD')
      const site = await prisma.helpSite.findUnique({ where: { id: siteId } })
      if (!site) throw helpError(404, '站点不存在')

      const rows = await prisma.helpRelease.findMany({
        where: { siteId },
        select: { version: true }
      })
      const version = suggestNextReleaseVersion(
        site.productLine,
        releaseDate,
        rows.map((r) => r.version)
      )
      return { version }
    }
  )

  app.get(
    '/api/help/releases/highlight-candidates',
    { preHandler: [app.requirePermission('help:release:manage')] },
    async (request) => {
      const qObj = (request.query as Record<string, string | undefined>) ?? {}
      const siteId = qObj.siteId ? parsePositiveIntId(qObj.siteId, '站点 ID') : null
      let projectId = qObj.projectId ? Number(qObj.projectId) : null
      let boardId = qObj.boardId ? Number(qObj.boardId) : null
      const days = Math.min(180, Math.max(7, Number(qObj.days) || 30))

      if (siteId) {
        const site = await prisma.helpSite.findUnique({ where: { id: siteId } })
        if (site) {
          if (!projectId) projectId = site.linkedProjectId
          if (!boardId) boardId = site.linkedFeedbackBoardId
        }
      }

      const since = dayjs().subtract(days, 'day').toDate()
      const candidates: HelpHighlightCandidateDTO[] = []

      if (projectId && Number.isInteger(projectId)) {
        const workItems = await prisma.workItem.findMany({
          where: {
            projectId,
            status: { in: ['COMPLETED', 'PENDING_RELEASE', 'RELEASED'] },
            updatedAt: { gte: since }
          },
          orderBy: { updatedAt: 'desc' },
          take: 40
        })
        for (const item of workItems) {
          const cleanDesc = item.description.replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/\s+/g, ' ').trim()
          if (!cleanDesc) continue
          candidates.push({
            source: 'WORK_ITEM',
            id: item.id,
            code: item.code,
            moduleName: item.moduleName || '功能迭代',
            text: item.moduleName ? `【${item.moduleName}】${cleanDesc}` : cleanDesc,
            statusLabel: getStatusMeta(item.status).label,
            updatedAt: item.updatedAt.toISOString()
          })
        }
      }

      if (boardId && Number.isInteger(boardId)) {
        const fbItems = await prisma.customerFeedbackItem.findMany({
          where: {
            boardId,
            status: { in: ['COMPLETED', 'RELEASED'] },
            updatedAt: { gte: since }
          },
          orderBy: { updatedAt: 'desc' },
          take: 40
        })
        for (const item of fbItems) {
          const cleanText = item.content.replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/\s+/g, ' ').trim()
          if (!cleanText) continue
          candidates.push({
            source: 'FEEDBACK',
            id: item.id,
            code: `#${item.seqNo}`,
            moduleName: item.moduleName || '客户反馈',
            text: item.moduleName ? `【${item.moduleName}】${cleanText}` : cleanText,
            statusLabel: getFeedbackStatusMeta(item.status).label,
            updatedAt: item.updatedAt.toISOString()
          })
        }
      }

      return { items: candidates, linkedProjectId: projectId, linkedFeedbackBoardId: boardId }
    }
  )

  app.post(
    '/api/help/releases',
    { preHandler: [app.requirePermission('help:release:manage')] },
    async (request, reply) => {
      const data = releaseCreateSchema.parse(request.body)
      const site = await prisma.helpSite.findUnique({ where: { id: data.siteId } })
      if (!site) throw helpError(404, '目标发布站点不存在')

      const releaseDate = parseDateOnly(data.releaseDate)
      let version = data.version.trim()
      if (!version) {
        const rows = await prisma.helpRelease.findMany({
          where: { siteId: data.siteId },
          select: { version: true }
        })
        version = suggestNextReleaseVersion(
          site.productLine,
          data.releaseDate,
          rows.map((r) => r.version)
        )
      }

      const defaultCopy = HELP_RELEASE_DEFAULT_COPY[data.releaseType]
      const title = data.title.trim() || defaultCopy.title
      const summary = data.summary.trim() || defaultCopy.summary

      const created = await prisma.helpRelease.create({
        data: {
          siteId: data.siteId,
          version,
          title,
          releaseType: data.releaseType,
          releaseDate,
          status: data.status,
          summary,
          highlightsJson: serializeHighlights(data.highlights),
          createdById: request.user!.id
        }
      })
      return reply.code(201).send(created)
    }
  )

  app.patch(
    '/api/help/releases/:id',
    { preHandler: [app.requirePermission('help:release:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '发布日志 ID')
      const data = releasePatchSchema.parse(request.body)
      const existing = await prisma.helpRelease.findUnique({ where: { id } })
      if (!existing) throw helpError(404, '发布日志不存在')

      const nextType: HelpReleaseType = data.releaseType ?? existing.releaseType
      const defaultCopy = HELP_RELEASE_DEFAULT_COPY[nextType]

      return prisma.helpRelease.update({
        where: { id },
        data: {
          ...(data.siteId !== undefined ? { siteId: data.siteId } : {}),
          ...(data.version !== undefined && data.version.trim() ? { version: data.version.trim() } : {}),
          ...(data.title !== undefined ? { title: data.title.trim() || defaultCopy.title } : {}),
          ...(data.releaseType !== undefined ? { releaseType: data.releaseType } : {}),
          ...(data.releaseDate !== undefined ? { releaseDate: parseDateOnly(data.releaseDate) } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.summary !== undefined ? { summary: data.summary.trim() || defaultCopy.summary } : {}),
          ...(data.highlights !== undefined ? { highlightsJson: serializeHighlights(data.highlights) } : {})
        }
      })
    }
  )

  app.delete(
    '/api/help/releases/:id',
    { preHandler: [app.requirePermission('help:release:manage')] },
    async (request) => {
      const id = parsePositiveIntId((request.params as { id: string }).id, '发布日志 ID')
      const existing = await prisma.helpRelease.findUnique({ where: { id } })
      if (!existing) throw helpError(404, '发布日志不存在')
      await prisma.helpRelease.delete({ where: { id } })
      return { ok: true, id }
    }
  )

  app.post(
    '/api/help/releases/batch',
    { preHandler: [app.requirePermission('help:release:manage')] },
    async (request) => {
      const { ids, action, releaseType } = releaseBatchSchema.parse(request.body)
      const uniqueIds = [...new Set(ids)]
      if (action === 'delete') {
        const res = await prisma.helpRelease.deleteMany({ where: { id: { in: uniqueIds } } })
        return { affected: res.count }
      }
      if (action === 'update_type') {
        if (!releaseType) throw helpError(400, '请选择目标更新类型')
        const res = await prisma.helpRelease.updateMany({
          where: { id: { in: uniqueIds } },
          data: { releaseType }
        })
        return { affected: res.count }
      }
      const nextStatus: HelpReleaseStatus = action === 'publish' ? 'PUBLISHED' : 'ARCHIVED'
      const res = await prisma.helpRelease.updateMany({
        where: { id: { in: uniqueIds } },
        data: { status: nextStatus }
      })
      return { affected: res.count }
    }
  )

  // ============================================================
  // 7. 客户公开帮助中心（免登录 /api/public/help/:token/...）
  // ============================================================

  async function resolveActivePublicSite(token: string) {
    const clean = (token || '').trim()
    if (!clean) throw helpError(404, '帮助中心链接无效')
    const site = await prisma.helpSite.findFirst({
      where: { shareToken: clean, status: 'ACTIVE' }
    })
    if (!site) throw helpError(404, '该帮助中心链接不存在或已停用')
    return site
  }

  async function loadPublicSiteBundle(site: Awaited<ReturnType<typeof resolveActivePublicSite>>) {
    const [allSites, allCategories, allDocs] = await Promise.all([
      prisma.helpSite.findMany(),
      prisma.helpDocCategory.findMany(),
      prisma.helpDoc.findMany({ where: { status: 'PUBLISHED' } })
    ])
    const generalMap = getGeneralSiteMap(allSites)
    const sharedSiteIds = getSharedSiteIds(site, generalMap)
    const { tree, flatDocs } = buildPublicDocTree(site.id, sharedSiteIds, allCategories, allDocs)
    return { sharedSiteIds, tree, flatDocs }
  }

  app.get('/api/public/help/:token/portal', async (request) => {
    const token = (request.params as { token: string }).token
    const site = await resolveActivePublicSite(token)
    const [{ sharedSiteIds, tree, flatDocs }, releaseCount] = await Promise.all([
      loadPublicSiteBundle(site),
      prisma.helpRelease.count({
        where: {
          status: 'PUBLISHED',
          site: {
            OR: [{ id: site.id }, { productLine: site.productLine, isGeneral: true, status: 'ACTIVE' }]
          }
        }
      })
    ])
    void sharedSiteIds

    const payload: PublicHelpPortalDTO = {
      site: {
        id: site.id,
        name: site.name,
        productLine: site.productLine,
        customerName: site.customerName,
        slug: site.slug,
        shareToken: site.shareToken,
        description: site.description,
        isGeneral: site.isGeneral,
        hasChangelog: releaseCount > 0
      },
      docTree: toPublicDocNavTree(tree),
      firstDocSlug: flatDocs[0]?.slug ?? null,
      docIndex: flatDocs.map((d) => ({ slug: d.slug, title: d.title }))
    }
    return payload
  })

  app.get('/api/public/help/:token/docs/:slug', async (request) => {
    const { token, slug } = request.params as { token: string; slug: string }
    const site = await resolveActivePublicSite(token)
    const { flatDocs } = await loadPublicSiteBundle(site)

    const idx = flatDocs.findIndex((d) => d.slug.toLowerCase() === slug.trim().toLowerCase())
    if (idx < 0) throw helpError(404, '未找到该篇帮助文档')

    const current = flatDocs[idx]
    const prev = idx > 0 ? flatDocs[idx - 1] : null
    const next = idx < flatDocs.length - 1 ? flatDocs[idx + 1] : null

    const detail: PublicHelpDocDetailDTO = {
      id: current.id,
      title: current.title,
      slug: current.slug,
      summary: current.summary,
      content: current.content,
      categoryPath: current.categoryPath,
      sourceScope: current.sourceScope,
      updatedAt: current.updatedAt.toISOString(),
      readingMinutes: estimateReadingMinutes(current.content),
      headings: extractDocHeadings(current.content),
      prevDoc: prev ? { slug: prev.slug, title: prev.title } : null,
      nextDoc: next ? { slug: next.slug, title: next.title } : null
    }
    return detail
  })

  app.get('/api/public/help/:token/changelog', async (request) => {
    const { token } = request.params as { token: string }
    const qObj = (request.query as Record<string, string | undefined>) ?? {}
    const typeFilter = (qObj.type || 'all').trim().toUpperCase()
    const keyword = (qObj.q || '').trim().toLowerCase()

    const site = await resolveActivePublicSite(token)
    const allSites = await prisma.helpSite.findMany()
    const sharedSiteIds = getSharedSiteIds(site, getGeneralSiteMap(allSites))

    const rows = await prisma.helpRelease.findMany({
      where: {
        siteId: { in: sharedSiteIds },
        status: 'PUBLISHED',
        ...(typeFilter !== 'ALL' && ['FEATURE', 'MAJOR', 'MINOR', 'PATCH'].includes(typeFilter)
          ? { releaseType: typeFilter as HelpReleaseType }
          : {})
      },
      orderBy: [{ releaseDate: 'desc' }, { id: 'desc' }]
    })

    const items: PublicHelpReleaseDTO[] = rows
      .filter((r) => {
        if (!keyword) return true
        const hay = `${r.version} ${r.title} ${r.summary} ${r.highlightsJson}`.toLowerCase()
        return hay.includes(keyword)
      })
      .map((r) => ({
        id: r.id,
        version: r.version,
        title: r.title,
        releaseType: r.releaseType,
        releaseDate: formatDateOnly(r.releaseDate),
        summary: r.summary,
        highlights: parseHighlightsJson(r.highlightsJson),
        isInherited: r.siteId !== site.id
      }))

    return { items }
  })

  app.get('/api/public/help/:token/search', async (request) => {
    const { token } = request.params as { token: string }
    const q = (((request.query as Record<string, string | undefined>)?.q) || '').trim()
    const site = await resolveActivePublicSite(token)
    if (!q) {
      const empty: PublicHelpSearchResponseDTO = { query: '', docs: [], releases: [] }
      return empty
    }

    const qLower = q.toLowerCase()
    const { sharedSiteIds, flatDocs } = await loadPublicSiteBundle(site)

    const docHits: Array<PublicHelpSearchDocHitDTO & { _score: number }> = []
    for (const d of flatDocs) {
      const titleMatch = d.title.toLowerCase().includes(qLower)
      const headings = extractDocHeadings(d.content)
      const matchedHeading = headings.find((h) => h.title.toLowerCase().includes(qLower))
      const plainBody = stripMarkdownForSearch(d.content)
      const summaryMatch = d.summary.toLowerCase().includes(qLower)
      const bodyMatch = plainBody.toLowerCase().includes(qLower)

      if (!titleMatch && !matchedHeading && !summaryMatch && !bodyMatch) continue

      let matchedIn: 'title' | 'heading' | 'content' = 'content'
      let score = 1
      let snippet = buildSearchSnippet(plainBody || d.summary, q)

      if (titleMatch) {
        matchedIn = 'title'
        score = 10
        snippet = d.summary || buildSearchSnippet(plainBody, q)
      } else if (matchedHeading) {
        matchedIn = 'heading'
        score = 6
        snippet = `${matchedHeading.title} · ${buildSearchSnippet(plainBody, q, 80)}`
      } else if (summaryMatch) {
        score = 4
        snippet = buildSearchSnippet(d.summary, q)
      }

      docHits.push({
        slug: d.slug,
        title: d.title,
        categoryPath: d.categoryPath.join(' / '),
        snippet,
        matchedIn,
        headingAnchor: matchedHeading?.anchor,
        _score: score
      })
    }

    docHits.sort((a, b) => b._score - a._score)

    const releaseRows = await prisma.helpRelease.findMany({
      where: { siteId: { in: sharedSiteIds }, status: 'PUBLISHED' },
      orderBy: [{ releaseDate: 'desc' }, { id: 'desc' }]
    })

    const releaseHits: PublicHelpSearchReleaseHitDTO[] = []
    for (const r of releaseRows) {
      const highlights = parseHighlightsJson(r.highlightsJson)
      const combined = `${r.version} ${r.title} ${r.summary} ${highlights.join(' ')}`
      if (!combined.toLowerCase().includes(qLower)) continue
      releaseHits.push({
        id: r.id,
        version: r.version,
        title: r.title,
        releaseType: r.releaseType,
        releaseDate: formatDateOnly(r.releaseDate),
        snippet: buildSearchSnippet(highlights.join('；') || r.summary, q)
      })
    }

    const res: PublicHelpSearchResponseDTO = {
      query: q,
      docs: docHits.slice(0, 20).map(({ _score: _, ...item }) => item),
      releases: releaseHits.slice(0, 10)
    }
    return res
  })

  // ---- 公开文档异步导出队列（POST / GET / SSE / Download） ----

  async function listOwnerExportJobs(
    siteId: number,
    shareToken: string,
    owner: string
  ): Promise<PublicHelpExportJobDTO[]> {
    const rows = await prisma.helpExportJob.findMany({
      where: { siteId, accessToken: shareToken, owner },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 30
    })
    return rows.map((r) => ({
      id: r.id,
      format: (r.format === 'md' ? 'md' : 'pdf') as 'pdf' | 'md',
      status: computeExportJobStatus(r),
      progress: r.progress,
      filename: r.filename,
      errorMessage: r.errorMessage,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null
    }))
  }

  app.get('/api/public/help/:token/export-jobs', async (request, reply) => {
    const { token } = request.params as { token: string }
    const site = await resolveActivePublicSite(token)
    const owner = resolveOwnerFromRequest(request)
    reply.header('Cache-Control', 'private, no-store')
    if (!owner) {
      return { items: [], retentionDays: HELP_EXPORT_RETENTION_DAYS }
    }
    const items = await listOwnerExportJobs(site.id, site.shareToken, owner)
    if (items.some((j) => j.status === 'queued' || j.status === 'running')) {
      kickHelpExportWorker()
    }
    return { items, retentionDays: HELP_EXPORT_RETENTION_DAYS }
  })

  app.post('/api/public/help/:token/export-jobs', async (request, reply) => {
    const { token } = request.params as { token: string }
    const site = await resolveActivePublicSite(token)
    const { format } = exportJobCreateSchema.parse(request.body)
    const owner = resolveOwnerFromRequest(request) ?? crypto.randomBytes(16).toString('hex')

    const existing = await prisma.helpExportJob.findFirst({
      where: {
        siteId: site.id,
        accessToken: site.shareToken,
        owner,
        format,
        status: { in: ['queued', 'running'] }
      }
    })

    let jobId = existing?.id
    if (!jobId) {
      jobId = crypto.randomBytes(16).toString('hex')
      await prisma.helpExportJob.create({
        data: {
          id: jobId,
          siteId: site.id,
          accessToken: site.shareToken,
          owner,
          format,
          status: 'queued',
          progress: 0
        }
      })
    }

    kickHelpExportWorker()
    const items = await listOwnerExportJobs(site.id, site.shareToken, owner)
    reply.header('Cache-Control', 'private, no-store')
    return reply.code(202).send({
      owner,
      jobId,
      items,
      retentionDays: HELP_EXPORT_RETENTION_DAYS
    })
  })

  app.get('/api/public/help/:token/export-jobs/stream', async (request, reply: FastifyReply) => {
    const { token } = request.params as { token: string }
    const site = await resolveActivePublicSite(token)
    const owner = resolveOwnerFromRequest(request)
    if (!owner) {
      throw helpError(400, '缺少有效的导出会话标识')
    }

    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })

    let closed = false
    let lastSerialized = ''

    const sendSnapshot = async () => {
      if (closed) return
      try {
        const items = await listOwnerExportJobs(site.id, site.shareToken, owner)
        const serialized = JSON.stringify({ items })
        if (serialized !== lastSerialized) {
          lastSerialized = serialized
          raw.write(`event: jobs\ndata: ${serialized}\n\n`)
        }
        if (!items.some((j) => j.status === 'queued' || j.status === 'running')) {
          raw.write(`event: done\ndata: {}\n\n`)
          cleanup()
        }
      } catch {
        cleanup()
      }
    }

    const eventKey = `${site.id}:${site.shareToken}:${owner}`
    const unsubscribe = onHelpExportJobUpdate(eventKey, () => {
      void sendSnapshot()
    })
    const heartbeat = setInterval(() => {
      if (closed) return
      raw.write(': ping\n\n')
      void sendSnapshot()
    }, 2500)

    const cleanup = () => {
      if (closed) return
      closed = true
      unsubscribe()
      clearInterval(heartbeat)
      try {
        raw.end()
      } catch {
        // ignore
      }
    }

    request.raw.on('close', cleanup)
    kickHelpExportWorker()
    await sendSnapshot()
  })

  app.get('/api/public/help/:token/export-jobs/:jobId/download', async (request, reply) => {
    const { token, jobId } = request.params as { token: string; jobId: string }
    const owner = resolveOwnerFromRequest(request)
    if (!owner || !/^[0-9a-f]{32}$/i.test(jobId)) {
      throw helpError(404, '导出任务不存在')
    }
    const site = await resolveActivePublicSite(token)
    const job = await prisma.helpExportJob.findFirst({
      where: {
        id: jobId.toLowerCase(),
        siteId: site.id,
        accessToken: site.shareToken,
        owner
      }
    })
    if (!job || job.status !== 'ready') {
      throw helpError(404, '导出文件尚未就绪或不存在')
    }
    if (computeExportJobStatus(job) === 'expired') {
      throw helpError(410, '该导出文件已超过 7 天保留期，请重新发起导出')
    }

    const filePath = getExportFilePath(job.id)
    let buffer: Buffer
    try {
      buffer = await fs.readFile(filePath)
    } catch {
      throw helpError(410, '导出文件已清理，请重新发起导出')
    }

    const filename = job.filename || `help-export.${job.format === 'md' ? 'md' : 'pdf'}`
    const mime = job.format === 'md' ? 'text/markdown; charset=utf-8' : 'application/pdf'
    reply.header('Content-Type', mime)
    reply.header(
      'Content-Disposition',
      `attachment; filename="export.${job.format === 'md' ? 'md' : 'pdf'}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    )
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(buffer)
  })

  // 兼容同步下载接口
  app.get('/api/public/help/:token/export.md', async (request, reply) => {
    const { token } = request.params as { token: string }
    const site = await resolveActivePublicSite(token)
    const { tree } = await loadPublicSiteBundle(site)
    const { buffer, filename } = buildHelpMarkdownExport(site, tree)
    reply.header('Content-Type', 'text/markdown; charset=utf-8')
    reply.header(
      'Content-Disposition',
      `attachment; filename="export.md"; filename*=UTF-8''${encodeURIComponent(filename)}`
    )
    return reply.send(buffer)
  })

  app.get('/api/public/help/:token/export.pdf', async (request, reply) => {
    const { token } = request.params as { token: string }
    const site = await resolveActivePublicSite(token)
    const { tree } = await loadPublicSiteBundle(site)
    const { buffer, filename } = await buildHelpPdfExport(site, tree)
    reply.header('Content-Type', 'application/pdf')
    reply.header(
      'Content-Disposition',
      `attachment; filename="export.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`
    )
    return reply.send(buffer)
  })
}
