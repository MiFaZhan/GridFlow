import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  APP_RELEASE_PACKAGE_LIFECYCLE_OPERATOR,
  canOperateAppReleasePackageLifecycle,
  formatRichTextSummary,
  getTypeMeta,
  type AppReleaseAppDTO,
  type AppReleaseHighlightCandidateDTO,
  type AppReleasePackageDTO,
  type AppReleasePackageStatus,
  type AppReleasePackageType,
  type AppReleasePlatform
} from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { HuaweiObsError } from '../storage/huawei-obs.js'
import { uploadAppPackageToPrimaryObs } from '../storage/routes.js'
import {
  evaluateAppUpdateCheck,
  parseWhitelistDevices,
  serializeWhitelistDevices
} from './checker.js'
import {
  evaluateHospitalAppUpdate,
  hospitalLatestQuerySchema,
  isHospitalCompatiblePackage
} from './hospital-compat.js'
import { validatePackageDownloadUrl } from './url-validation.js'

const appKeyRegex = /^[a-z0-9][a-z0-9._-]{1,62}$/
const uniAppIdRegex = /^[a-zA-Z0-9_.-]{2,64}$/
const packageNameRegex = /^[a-zA-Z0-9_.-]{2,128}$/
const channelRegex = /^[a-zA-Z0-9._-]{1,32}$/

const platformEnum = z.enum(['ALL', 'ANDROID', 'IOS', 'HARMONY'])
const clientPlatformEnum = z.enum(['ANDROID', 'IOS', 'HARMONY'])
const packageTypeEnum = z.enum(['WGT', 'APK', 'IPA', 'HAP', 'STORE'])
const appStatusEnum = z.enum(['ACTIVE', 'DISABLED'])
const packageStatusEnum = z.enum(['DRAFT', 'PUBLISHED', 'DISABLED', 'ROLLED_BACK', 'ARCHIVED'])

const createAppSchema = z.object({
  appKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(appKeyRegex, '应用标识需为 2-63 位小写字母、数字、点、下划线或连字符'),
  uniAppId: z
    .string()
    .trim()
    .max(64)
    .refine((v) => !v || uniAppIdRegex.test(v), 'UniApp AppID 仅支持字母、数字、点、下划线和连字符')
    .nullable()
    .optional(),
  packageName: z
    .string()
    .trim()
    .max(128)
    .refine((v) => !v || packageNameRegex.test(v), '应用包名仅支持字母、数字、点、下划线和连字符')
    .nullable()
    .optional(),
  name: z.string().trim().min(1, '请输入应用名称').max(100),
  description: z.string().trim().max(500).optional().default(''),
  projectId: z.number().int().positive().nullable().optional(),
  status: appStatusEnum.optional().default('ACTIVE'),
  remark: z.string().trim().max(2000).nullable().optional()
})

const updateAppSchema = createAppSchema.partial()

const APP_IDENTIFIER_LOCK_NAME = 'proj_manager:app_release:app_identifier'

function isPrismaUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002'
}

type AppReleaseDbClient = typeof defaultPrisma

async function runInTx<T>(
  db: AppReleaseDbClient,
  fn: (tx: AppReleaseDbClient) => Promise<T>
): Promise<T> {
  if (typeof db.$transaction === 'function') {
    return db.$transaction((tx) => fn(tx as unknown as AppReleaseDbClient))
  }
  return fn(db)
}

async function withAppIdentifierLock<T>(
  tx: AppReleaseDbClient,
  fn: () => Promise<T>
): Promise<{ locked: true; value: T } | { locked: false }> {
  if (typeof tx.$queryRaw !== 'function') {
    return { locked: true, value: await fn() }
  }
  const rows = await tx.$queryRaw<Array<{ acquired: number | bigint | null }>>`
    SELECT GET_LOCK(${APP_IDENTIFIER_LOCK_NAME}, 10) AS acquired
  `
  if (Number(rows?.[0]?.acquired) !== 1) {
    return { locked: false }
  }
  try {
    return { locked: true, value: await fn() }
  } finally {
    await tx.$queryRaw`SELECT RELEASE_LOCK(${APP_IDENTIFIER_LOCK_NAME})`.catch(() => {})
  }
}

async function loadAppsForIdentifierCheckForUpdate(
  tx: AppReleaseDbClient
): Promise<Array<{ id: number; name: string; appKey: string; uniAppId: string | null }>> {
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw<
      Array<{ id: number; name: string; appKey: string; uniAppId: string | null }>
    >`
      SELECT id, name, app_key AS appKey, uni_app_id AS uniAppId
      FROM app_release_applications
      ORDER BY id
      FOR UPDATE
    `
    return rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      appKey: r.appKey,
      uniAppId: r.uniAppId
    }))
  }
  return tx.appReleaseApplication.findMany({
    select: { id: true, name: true, appKey: true, uniAppId: true }
  })
}

async function lockAppRowForUpdate(
  tx: AppReleaseDbClient,
  appId: number
): Promise<{ id: number; name: string } | null> {
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw<Array<{ id: number; name: string }>>`
      SELECT id, name
      FROM app_release_applications
      WHERE id = ${appId}
      FOR UPDATE
    `
    if (rows.length === 0) return null
    return { id: Number(rows[0].id), name: rows[0].name }
  }
  return tx.appReleaseApplication.findUnique({
    where: { id: appId },
    select: { id: true, name: true }
  })
}

async function countAppPackagesForUpdate(tx: AppReleaseDbClient, appId: number): Promise<number> {
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT id
      FROM app_release_packages
      WHERE app_id = ${appId}
      FOR UPDATE
    `
    return rows.length
  }
  return tx.appReleasePackage.count({ where: { appId } })
}

async function lockPackageRowForUpdate(tx: AppReleaseDbClient, packageId: number): Promise<boolean> {
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT id
      FROM app_release_packages
      WHERE id = ${packageId}
      FOR UPDATE
    `
    return rows.length > 0
  }
  return true
}

function validatePackageMinNativeVersionCode(
  packageType: AppReleasePackageType,
  minNativeVersionCode: number | null | undefined
): string | null {
  if (packageType === 'STORE' && (minNativeVersionCode == null || minNativeVersionCode <= 0)) {
    return '应用市场更新请填写有效的正整数最低宿主版本码'
  }
  return null
}

function findAppIdentifierConflict(
  apps: ReadonlyArray<{ id: number; name: string; appKey: string; uniAppId: string | null }>,
  candidate: { appKey?: string; uniAppId?: string | null; excludeId?: number }
): string | null {
  const nextAppKey = candidate.appKey?.trim().toLowerCase() || null
  const nextUniAppId = candidate.uniAppId?.trim().toLowerCase() || null
  for (const other of apps) {
    if (candidate.excludeId !== undefined && other.id === candidate.excludeId) continue
    const otherKey = other.appKey.trim().toLowerCase()
    const otherUni = other.uniAppId?.trim().toLowerCase() || null

    if (nextAppKey) {
      if (otherKey === nextAppKey) {
        return `应用标识「${candidate.appKey}」已被应用「${other.name}」占用`
      }
      if (otherUni && otherUni === nextAppKey) {
        return `应用标识「${candidate.appKey}」与应用「${other.name}」的 UniApp AppID 冲突，请更换`
      }
    }
    if (nextUniAppId) {
      if (otherUni && otherUni === nextUniAppId) {
        return `UniApp AppID「${candidate.uniAppId}」已被应用「${other.name}」占用`
      }
      if (otherKey === nextUniAppId) {
        return `UniApp AppID「${candidate.uniAppId}」与应用「${other.name}」的应用标识冲突，请更换`
      }
    }
  }
  return null
}

type PublicTargetAppResolution<T> =
  | { status: 'ok'; app: T }
  | { status: 'not_found' }
  | { status: 'conflict'; conflictAppIds: number[] }

function resolvePublicTargetApp<
  T extends { id: number; appKey: string; uniAppId: string | null }
>(
  matches: readonly T[],
  rawIdentifier: string,
  logger?: {
    error?: (obj: unknown, msg: string) => void
    warn?: (obj: unknown, msg: string) => void
  }
): PublicTargetAppResolution<T> {
  if (matches.length === 0) return { status: 'not_found' }
  const uniqueById = new Map<number, T>()
  for (const m of matches) {
    uniqueById.set(m.id, m)
  }
  const uniqueApps = [...uniqueById.values()]

  if (uniqueApps.length > 1) {
    const logPayload = {
      identifier: rawIdentifier,
      conflictAppIds: uniqueApps.map((m) => m.id),
      matchedApps: uniqueApps.map((m) => ({ id: m.id, appKey: m.appKey, uniAppId: m.uniAppId }))
    }
    const logMsg = '检测到多个应用的 appKey 与 uniAppId 存在历史跨字段冲突，已安全拒发更新以避免错发包'
    if (logger?.error) logger.error(logPayload, logMsg)
    else logger?.warn?.(logPayload, logMsg)
    return { status: 'conflict', conflictAppIds: uniqueApps.map((m) => m.id) }
  }

  return { status: 'ok', app: uniqueApps[0] }
}

const packageFieldsSchema = z.object({
  appId: z.number().int().positive('请选择所属应用'),
  platform: platformEnum.default('ALL'),
  packageType: packageTypeEnum.default('WGT'),
  channel: z
    .string()
    .trim()
    .regex(channelRegex, '渠道标识仅支持字母、数字、点、下划线和连字符')
    .default('prod'),
  versionName: z.string().trim().min(1, '请输入展示版本号（如 1.2.0）').max(64),
  versionCode: z.number().int().positive('数字版本码必须为正整数').max(2_147_483_647),
  minNativeVersionCode: z.number().int().positive().max(2_147_483_647).nullable().optional(),
  downloadUrl: z.string().trim().max(1024).optional().default(''),
  fileKey: z.string().trim().max(512).nullable().optional(),
  fileName: z.string().trim().max(255).nullable().optional(),
  fileSize: z.number().int().min(0).max(2_147_483_647).optional().default(0),
  checksumSha256: z.string().trim().max(64).nullable().optional(),
  checksumMd5: z.string().trim().max(32).nullable().optional(),
  forceUpdate: z.boolean().optional().default(false),
  silentUpdate: z.boolean().optional().default(false),
  rolloutPercent: z.number().int().min(0).max(100).optional().default(100),
  whitelistDevices: z.array(z.string().trim().min(1).max(128)).max(500).optional().default([]),
  releaseNotes: z.string().trim().max(10_000).optional().default(''),
  publishImmediately: z.boolean().optional().default(false)
})

const createPackageSchema = packageFieldsSchema.superRefine((d, ctx) => {
  const err = validatePackageDownloadUrl(d.packageType, d.forceUpdate, d.downloadUrl)
  if (err) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['downloadUrl'], message: err })
  }
  const minNativeErr = validatePackageMinNativeVersionCode(d.packageType, d.minNativeVersionCode)
  if (minNativeErr) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['minNativeVersionCode'], message: minNativeErr })
  }
})

const updatePackageSchema = packageFieldsSchema
  .omit({ appId: true, publishImmediately: true })
  .partial()

const publicCheckQuerySchema = z.object({
  appKey: z.string().trim().min(1, '缺少 appKey 参数').max(64),
  platform: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(clientPlatformEnum),
  versionCode: z.coerce.number().int().min(0).max(2_147_483_647),
  nativeVersionCode: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  channel: z.string().trim().max(32).optional().default('prod'),
  deviceId: z.string().trim().max(128).optional(),
  packageType: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(packageTypeEnum)
    .optional()
})

const reportDownloadSchema = z.object({
  packageId: z.number().int().positive()
})

function formatPackageDTO(row: {
  id: number
  appId: number
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel: string
  versionName: string
  versionCode: number
  minNativeVersionCode: number | null
  downloadUrl: string
  fileKey: string | null
  fileName: string | null
  fileSize: number
  checksumSha256: string | null
  checksumMd5: string | null
  forceUpdate: boolean
  silentUpdate: boolean
  rolloutPercent: number
  whitelistDevicesJson: string
  releaseNotes: string
  status: AppReleasePackageStatus
  downloadCount: number
  publishedAt: Date | null
  createdAt: Date
  updatedAt: Date
  app?: { appKey: string; name: string } | null
  publishedBy?: { realName: string } | null
  createdBy?: { realName: string } | null
}): AppReleasePackageDTO {
  return {
    id: row.id,
    appId: row.appId,
    ...(row.app ? { appKey: row.app.appKey, appName: row.app.name } : {}),
    platform: row.platform,
    packageType: row.packageType,
    channel: row.channel,
    versionName: row.versionName,
    versionCode: row.versionCode,
    minNativeVersionCode: row.minNativeVersionCode,
    downloadUrl: row.downloadUrl,
    fileKey: row.fileKey,
    fileName: row.fileName,
    fileSize: row.fileSize,
    checksumSha256: row.checksumSha256,
    checksumMd5: row.checksumMd5,
    forceUpdate: row.forceUpdate,
    silentUpdate: row.silentUpdate,
    rolloutPercent: row.rolloutPercent,
    whitelistDevices: parseWhitelistDevices(row.whitelistDevicesJson),
    releaseNotes: row.releaseNotes,
    status: row.status,
    downloadCount: row.downloadCount,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    publishedByName: row.publishedBy?.realName ?? null,
    createdByName: row.createdBy?.realName ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export async function appReleaseRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const canView = { preHandler: [app.requirePermission('release:app:view')] }
  const canManage = { preHandler: [app.requirePermission('release:app:manage')] }
  const canOperatePackageLifecycle = {
    preHandler: [
      app.requirePermission('release:app:manage'),
      async (request: FastifyRequest, reply: FastifyReply) => {
        if (!canOperateAppReleasePackageLifecycle(request.user?.username)) {
          return reply.code(403).send({
            message: `仅账号「${APP_RELEASE_PACKAGE_LIFECYCLE_OPERATOR}」可执行版本包的发布/停用/回滚/归档及删除操作`
          })
        }
      }
    ]
  }

  let defaultAppBootstrapped = false
  async function ensureDefaultAppIfEmpty() {
    if (defaultAppBootstrapped) return
    // 快速路径：非空表直接读，无需进入咨询锁与写事务
    const count = await prisma.appReleaseApplication.count()
    if (count > 0) {
      defaultAppBootstrapped = true
      return
    }

    try {
      const txResult = await runInTx(prisma, async (tx) =>
        withAppIdentifierLock(tx, async () => {
          const existingApps = await loadAppsForIdentifierCheckForUpdate(tx)
          if (existingApps.length > 0) {
            return { created: false as const }
          }
          const conflictMsg = findAppIdentifierConflict(existingApps, {
            appKey: 'gridflow-app',
            uniAppId: null
          })
          if (conflictMsg) {
            return { created: false as const }
          }
          await tx.appReleaseApplication.create({
            data: {
              appKey: 'gridflow-app',
              name: '示例移动应用',
              description: '移动端主应用示例（支持 WGT 热更新及 Android/iOS/鸿蒙 整包发布）',
              status: 'ACTIVE'
            }
          })
          return { created: true as const }
        })
      )
      if (txResult.locked) {
        defaultAppBootstrapped = true
      }
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        defaultAppBootstrapped = true
        return
      }
      throw err
    }
  }

  // ==================== Applications ====================

  app.get('/api/app-release/apps', canView, async () => {
    await ensureDefaultAppIfEmpty()

    const apps = await prisma.appReleaseApplication.findMany({
      include: {
        project: { select: { id: true, name: true, color: true } },
        packages: {
          select: {
            id: true,
            status: true,
            versionName: true,
            versionCode: true,
            platform: true,
            packageType: true,
            channel: true,
            rolloutPercent: true,
            downloadCount: true,
            publishedAt: true
          },
          orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
        }
      },
      orderBy: [{ status: 'asc' }, { id: 'asc' }]
    })

    const items: AppReleaseAppDTO[] = apps.map((a) => {
      const published = a.packages.filter((p) => p.status === 'PUBLISHED')
      const latest = published[0] ?? null
      const totalDownloads = a.packages.reduce((acc, p) => acc + p.downloadCount, 0)
      return {
        id: a.id,
        appKey: a.appKey,
        uniAppId: a.uniAppId,
        packageName: a.packageName,
        name: a.name,
        description: a.description,
        projectId: a.projectId,
        project: a.project,
        status: a.status,
        remark: a.remark,
        packageCount: a.packages.length,
        publishedCount: published.length,
        totalDownloads,
        latestPublished: latest
          ? {
              id: latest.id,
              versionName: latest.versionName,
              versionCode: latest.versionCode,
              platform: latest.platform,
              packageType: latest.packageType,
              channel: latest.channel,
              rolloutPercent: latest.rolloutPercent,
              publishedAt: latest.publishedAt ? latest.publishedAt.toISOString() : null
            }
          : null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString()
      }
    })

    return { items }
  })

  app.post('/api/app-release/apps', canManage, async (request, reply) => {
    const parsed = createAppSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data
    const normalizedUniAppId = d.uniAppId?.trim() || null
    const normalizedPackageName = d.packageName?.trim() || null

    try {
      const txResult = await runInTx(prisma, async (tx) =>
        withAppIdentifierLock(tx, async () => {
          const existingApps = await loadAppsForIdentifierCheckForUpdate(tx)
          const conflictMsg = findAppIdentifierConflict(existingApps, {
            appKey: d.appKey,
            uniAppId: normalizedUniAppId
          })
          if (conflictMsg) {
            return { status: 409 as const, message: conflictMsg }
          }
          if (d.projectId) {
            const project = await tx.project.findUnique({ where: { id: d.projectId }, select: { id: true } })
            if (!project) return { status: 404 as const, message: '关联研发项目不存在' }
          }

          const created = await tx.appReleaseApplication.create({
            data: {
              appKey: d.appKey,
              uniAppId: normalizedUniAppId,
              packageName: normalizedPackageName,
              name: d.name,
              description: d.description,
              projectId: d.projectId ?? null,
              status: d.status,
              remark: d.remark?.trim() || null,
              createdById: request.user.id
            },
            include: { project: { select: { id: true, name: true, color: true } } }
          })
          return { status: 201 as const, created }
        })
      )

      if (!txResult.locked) {
        return reply.code(409).send({ message: '应用标识校验锁繁忙，请稍后重试' })
      }
      const outcome = txResult.value
      if (outcome.status !== 201) {
        return reply.code(outcome.status).send({ message: outcome.message })
      }
      const { created } = outcome

      const item: AppReleaseAppDTO = {
        id: created.id,
        appKey: created.appKey,
        uniAppId: created.uniAppId,
        packageName: created.packageName,
        name: created.name,
        description: created.description,
        projectId: created.projectId,
        project: created.project,
        status: created.status,
        remark: created.remark,
        packageCount: 0,
        publishedCount: 0,
        totalDownloads: 0,
        latestPublished: null,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString()
      }
      return reply.code(201).send({ item })
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        return reply.code(409).send({ message: '应用标识或 UniApp AppID 已被其他应用占用，请更换' })
      }
      throw err
    }
  })

  app.patch('/api/app-release/apps/:id', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效应用 ID' })

    const parsed = updateAppSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data
    const nextUniAppId = d.uniAppId !== undefined ? d.uniAppId?.trim() || null : undefined
    const nextPackageName = d.packageName !== undefined ? d.packageName?.trim() || null : undefined
    const touchesIdentifier = d.appKey !== undefined || d.uniAppId !== undefined

    try {
      const txResult = await runInTx(prisma, async (tx) => {
        const executeUpdate = async () => {
          const existing = await tx.appReleaseApplication.findUnique({ where: { id } })
          if (!existing) return { status: 404 as const, message: '应用不存在' }

          const nextAppKey = d.appKey ?? existing.appKey
          const effectiveUniAppId = nextUniAppId !== undefined ? nextUniAppId : existing.uniAppId
          if (touchesIdentifier) {
            const existingApps = await loadAppsForIdentifierCheckForUpdate(tx)
            const conflictMsg = findAppIdentifierConflict(existingApps, {
              appKey: nextAppKey,
              uniAppId: effectiveUniAppId,
              excludeId: id
            })
            if (conflictMsg) {
              return { status: 409 as const, message: conflictMsg }
            }
          }
          if (d.projectId) {
            const project = await tx.project.findUnique({ where: { id: d.projectId }, select: { id: true } })
            if (!project) return { status: 404 as const, message: '关联研发项目不存在' }
          }

          const updated = await tx.appReleaseApplication.update({
            where: { id },
            data: {
              ...(d.appKey !== undefined ? { appKey: d.appKey } : {}),
              ...(nextUniAppId !== undefined ? { uniAppId: nextUniAppId } : {}),
              ...(nextPackageName !== undefined ? { packageName: nextPackageName } : {}),
              ...(d.name !== undefined ? { name: d.name } : {}),
              ...(d.description !== undefined ? { description: d.description } : {}),
              ...(d.projectId !== undefined ? { projectId: d.projectId } : {}),
              ...(d.status !== undefined ? { status: d.status } : {}),
              ...(d.remark !== undefined ? { remark: d.remark?.trim() || null } : {})
            },
            include: { project: { select: { id: true, name: true, color: true } } }
          })
          return { status: 200 as const, updated }
        }

        if (touchesIdentifier) {
          return withAppIdentifierLock(tx, executeUpdate)
        }
        return { locked: true as const, value: await executeUpdate() }
      })

      if (!txResult.locked) {
        return reply.code(409).send({ message: '应用标识校验锁繁忙，请稍后重试' })
      }
      const outcome = txResult.value
      if (outcome.status !== 200) {
        return reply.code(outcome.status).send({ message: outcome.message })
      }
      const { updated } = outcome

      return {
        item: {
          id: updated.id,
          appKey: updated.appKey,
          uniAppId: updated.uniAppId,
          packageName: updated.packageName,
          name: updated.name,
          description: updated.description,
          projectId: updated.projectId,
          project: updated.project,
          status: updated.status,
          remark: updated.remark,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString()
        }
      }
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        return reply.code(409).send({ message: '应用标识或 UniApp AppID 已被其他应用占用，请更换' })
      }
      throw err
    }
  })

  app.delete('/api/app-release/apps/:id', canOperatePackageLifecycle, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效应用 ID' })

    const outcome = await runInTx(prisma, async (tx) => {
      const existing = await lockAppRowForUpdate(tx, id)
      if (!existing) return { status: 404 as const, message: '应用不存在' }

      const totalPackages = await countAppPackagesForUpdate(tx, id)
      if (totalPackages > 0) {
        return {
          status: 409 as const,
          message: `应用「${existing.name}」下仍存在 ${totalPackages} 个版本包记录（含草稿/已发布/已停用/历史包），请先停用并清理全部版本包后再删除应用`
        }
      }

      await tx.appReleaseApplication.delete({ where: { id } })
      return { status: 200 as const, message: `应用「${existing.name}」已删除` }
    })

    if (outcome.status !== 200) {
      return reply.code(outcome.status).send({ message: outcome.message })
    }
    return { message: outcome.message }
  })

  // ==================== Packages ====================

  app.get('/api/app-release/packages', canView, async (request, reply) => {
    const q = request.query as {
      appId?: string
      platform?: string
      packageType?: string
      channel?: string
      status?: string
      keyword?: string
    }

    const appId = q.appId ? Number(q.appId) : undefined
    if (q.appId && (!Number.isInteger(appId) || (appId ?? 0) <= 0)) {
      return reply.code(400).send({ message: '无效应用 ID' })
    }

    const platformParsed = q.platform ? platformEnum.safeParse(q.platform) : null
    const typeParsed = q.packageType ? packageTypeEnum.safeParse(q.packageType) : null
    const statusParsed = q.status ? packageStatusEnum.safeParse(q.status) : null
    const kw = q.keyword?.trim() || ''

    const rows = await prisma.appReleasePackage.findMany({
      where: {
        ...(appId ? { appId } : {}),
        ...(platformParsed?.success ? { platform: platformParsed.data } : {}),
        ...(typeParsed?.success ? { packageType: typeParsed.data } : {}),
        ...(q.channel?.trim() ? { channel: q.channel.trim() } : {}),
        ...(statusParsed?.success ? { status: statusParsed.data } : {}),
        ...(kw
          ? {
              OR: [
                { versionName: { contains: kw } },
                { releaseNotes: { contains: kw } },
                { fileName: { contains: kw } },
                { channel: { contains: kw } }
              ]
            }
          : {})
      },
      include: {
        app: { select: { appKey: true, name: true } },
        publishedBy: { select: { realName: true } },
        createdBy: { select: { realName: true } }
      },
      orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
    })

    const channels = [...new Set(rows.map((r) => r.channel))].sort()
    return {
      items: rows.map(formatPackageDTO),
      channels
    }
  })

  app.post('/api/app-release/packages', canManage, async (request, reply) => {
    const parsed = createPackageSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '版本包参数有误' })
    }
    const d = parsed.data

    if (d.publishImmediately) {
      if (!canOperateAppReleasePackageLifecycle(request.user?.username)) {
        return reply.code(403).send({
          message: `仅账号「${APP_RELEASE_PACKAGE_LIFECYCLE_OPERATOR}」可执行版本包的发布/停用/回滚/归档及删除操作`
        })
      }
      const publishUrlError = validatePackageDownloadUrl(d.packageType, d.forceUpdate, d.downloadUrl)
      if (publishUrlError) {
        return reply.code(400).send({ message: `发布前${publishUrlError}` })
      }
      const publishMinNativeError = validatePackageMinNativeVersionCode(
        d.packageType,
        d.minNativeVersionCode
      )
      if (publishMinNativeError) {
        return reply.code(400).send({ message: publishMinNativeError })
      }
    }

    try {
      const outcome = await runInTx(prisma, async (tx) => {
        const targetApp = await lockAppRowForUpdate(tx, d.appId)
        if (!targetApp) return { status: 404 as const, message: '所属应用不存在' }

        const dup = await tx.appReleasePackage.findFirst({
          where: {
            appId: d.appId,
            platform: d.platform,
            packageType: d.packageType,
            channel: d.channel,
            versionCode: d.versionCode
          },
          select: { id: true, versionName: true }
        })
        if (dup) {
          return {
            status: 409 as const,
            message: `该应用在 ${d.platform} / ${d.packageType} / ${d.channel} 渠道下已存在 versionCode=${d.versionCode}（${dup.versionName}），请递增版本码`
          }
        }

        const now = new Date()
        const created = await tx.appReleasePackage.create({
          data: {
            appId: d.appId,
            platform: d.platform,
            packageType: d.packageType,
            channel: d.channel,
            versionName: d.versionName,
            versionCode: d.versionCode,
            minNativeVersionCode:
              d.packageType === 'WGT' || d.packageType === 'STORE' ? (d.minNativeVersionCode ?? null) : null,
            downloadUrl: d.downloadUrl,
            fileKey: d.fileKey || null,
            fileName: d.fileName || null,
            fileSize: d.fileSize,
            checksumSha256: d.checksumSha256?.toLowerCase() || null,
            checksumMd5: d.checksumMd5?.toLowerCase() || null,
            forceUpdate: d.forceUpdate,
            silentUpdate: d.packageType === 'WGT' && !d.forceUpdate ? d.silentUpdate : false,
            rolloutPercent: d.rolloutPercent,
            whitelistDevicesJson: serializeWhitelistDevices(d.whitelistDevices),
            releaseNotes: d.releaseNotes,
            status: d.publishImmediately ? 'PUBLISHED' : 'DRAFT',
            publishedAt: d.publishImmediately ? now : null,
            publishedById: d.publishImmediately ? request.user.id : null,
            createdById: request.user.id
          },
          include: {
            app: { select: { appKey: true, name: true } },
            publishedBy: { select: { realName: true } },
            createdBy: { select: { realName: true } }
          }
        })
        return { status: 201 as const, created }
      })

      if (outcome.status !== 201) {
        return reply.code(outcome.status).send({ message: outcome.message })
      }
      return reply.code(201).send({ item: formatPackageDTO(outcome.created) })
    } catch (err) {
      if (isPrismaUniqueConstraintError(err)) {
        return reply.code(409).send({
          message: `该应用在 ${d.platform} / ${d.packageType} / ${d.channel} 渠道下已存在 versionCode=${d.versionCode}，请递增版本码`
        })
      }
      throw err
    }
  })

  app.patch('/api/app-release/packages/:id', canManage, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const parsed = updatePackageSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.appReleasePackage.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '版本包不存在' })

    const isLifecycleOperator = canOperateAppReleasePackageLifecycle(request.user?.username)
    if (!isLifecycleOperator && (existing.status !== 'DRAFT' || existing.publishedAt !== null)) {
      return reply.code(403).send({
        message: `仅账号「${APP_RELEASE_PACKAGE_LIFECYCLE_OPERATOR}」可编辑非草稿或曾发布过的版本包，请联系发布专人操作`
      })
    }

    const d = parsed.data
    const nextPlatform = d.platform ?? existing.platform
    const nextPackageType = d.packageType ?? existing.packageType
    const nextChannel = d.channel ?? existing.channel
    const nextVersionCode = d.versionCode ?? existing.versionCode

    if (
      nextPlatform !== existing.platform ||
      nextPackageType !== existing.packageType ||
      nextChannel !== existing.channel ||
      nextVersionCode !== existing.versionCode
    ) {
      const dup = await prisma.appReleasePackage.findFirst({
        where: {
          id: { not: id },
          appId: existing.appId,
          platform: nextPlatform,
          packageType: nextPackageType,
          channel: nextChannel,
          versionCode: nextVersionCode
        },
        select: { id: true }
      })
      if (dup) {
        return reply.code(409).send({
          message: `同渠道与平台下已存在 versionCode=${nextVersionCode} 的版本包`
        })
      }
    }

    const nextForce = d.forceUpdate ?? existing.forceUpdate
    const nextDownloadUrl = d.downloadUrl !== undefined ? d.downloadUrl : existing.downloadUrl
    const downloadUrlError = validatePackageDownloadUrl(nextPackageType, nextForce, nextDownloadUrl)
    if (downloadUrlError) {
      return reply.code(400).send({ message: downloadUrlError })
    }
    const nextMinNativeVersionCode =
      nextPackageType === 'WGT' || nextPackageType === 'STORE'
        ? d.minNativeVersionCode !== undefined
          ? d.minNativeVersionCode
          : existing.minNativeVersionCode
        : null
    if (d.packageType !== undefined || d.minNativeVersionCode !== undefined) {
      const minNativeErr = validatePackageMinNativeVersionCode(nextPackageType, nextMinNativeVersionCode)
      if (minNativeErr) {
        return reply.code(400).send({ message: minNativeErr })
      }
    }
    const nextSilent = nextPackageType === 'WGT' && !nextForce ? (d.silentUpdate ?? existing.silentUpdate) : false

    const updateData = {
      ...(d.platform !== undefined ? { platform: d.platform } : {}),
      ...(d.packageType !== undefined ? { packageType: d.packageType } : {}),
      ...(d.channel !== undefined ? { channel: d.channel } : {}),
      ...(d.versionName !== undefined ? { versionName: d.versionName } : {}),
      ...(d.versionCode !== undefined ? { versionCode: d.versionCode } : {}),
      ...(d.minNativeVersionCode !== undefined || d.packageType !== undefined
        ? { minNativeVersionCode: nextMinNativeVersionCode }
        : {}),
      ...(d.downloadUrl !== undefined ? { downloadUrl: d.downloadUrl } : {}),
      ...(d.fileKey !== undefined ? { fileKey: d.fileKey || null } : {}),
      ...(d.fileName !== undefined ? { fileName: d.fileName || null } : {}),
      ...(d.fileSize !== undefined ? { fileSize: d.fileSize } : {}),
      ...(d.checksumSha256 !== undefined ? { checksumSha256: d.checksumSha256?.toLowerCase() || null } : {}),
      ...(d.checksumMd5 !== undefined ? { checksumMd5: d.checksumMd5?.toLowerCase() || null } : {}),
      forceUpdate: nextForce,
      silentUpdate: nextSilent,
      ...(d.rolloutPercent !== undefined ? { rolloutPercent: d.rolloutPercent } : {}),
      ...(d.whitelistDevices !== undefined
        ? { whitelistDevicesJson: serializeWhitelistDevices(d.whitelistDevices) }
        : {}),
      ...(d.releaseNotes !== undefined ? { releaseNotes: d.releaseNotes } : {})
    }

    const includeRelations = {
      app: { select: { appKey: true, name: true } },
      publishedBy: { select: { realName: true } },
      createdBy: { select: { realName: true } }
    }

    let updated
    if (!isLifecycleOperator) {
      const guarded = await prisma.appReleasePackage.updateMany({
        where: { id, status: 'DRAFT', publishedAt: null },
        data: updateData
      })
      if (guarded.count === 0) {
        return reply.code(409).send({
          message: '该版本包状态已变更（已发布/归档/停用/回滚）或不存在，普通管理员仅可编辑未发布草稿包'
        })
      }
      updated = await prisma.appReleasePackage.findUnique({
        where: { id },
        include: includeRelations
      })
      if (!updated) return reply.code(404).send({ message: '版本包不存在' })
    } else {
      updated = await prisma.appReleasePackage.update({
        where: { id },
        data: updateData,
        include: includeRelations
      })
    }

    return { item: formatPackageDTO(updated) }
  })

  app.post('/api/app-release/packages/:id/publish', canOperatePackageLifecycle, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const includeRelations = {
      app: { select: { appKey: true, name: true } },
      publishedBy: { select: { realName: true } },
      createdBy: { select: { realName: true } }
    }

    const outcome = await runInTx(prisma, async (tx) => {
      await lockPackageRowForUpdate(tx, id)
      const existing = await tx.appReleasePackage.findUnique({ where: { id } })
      if (!existing) return { status: 404 as const, message: '版本包不存在' }
      const publishUrlError = validatePackageDownloadUrl(
        existing.packageType,
        existing.forceUpdate,
        existing.downloadUrl
      )
      if (publishUrlError) {
        return { status: 400 as const, message: `发布前${publishUrlError}` }
      }

      const publishData = {
        status: 'PUBLISHED' as const,
        publishedAt: existing.publishedAt ?? new Date(),
        publishedById: request.user.id
      }
      if (typeof tx.appReleasePackage.updateMany === 'function') {
        const guarded = await tx.appReleasePackage.updateMany({
          where: { id, status: existing.status },
          data: publishData
        })
        if (guarded.count === 0) {
          return { status: 409 as const, message: '版本包状态已发生并发变更，请刷新后重试' }
        }
        const updated = await tx.appReleasePackage.findUnique({
          where: { id },
          include: includeRelations
        })
        if (!updated) return { status: 404 as const, message: '版本包不存在' }
        return { status: 200 as const, updated }
      }
      const updated = await tx.appReleasePackage.update({
        where: { id },
        data: publishData,
        include: includeRelations
      })
      return { status: 200 as const, updated }
    })

    if (outcome.status !== 200) {
      return reply.code(outcome.status).send({ message: outcome.message })
    }
    return { item: formatPackageDTO(outcome.updated) }
  })

  app.post('/api/app-release/packages/:id/disable', canOperatePackageLifecycle, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const includeRelations = {
      app: { select: { appKey: true, name: true } },
      publishedBy: { select: { realName: true } },
      createdBy: { select: { realName: true } }
    }

    const outcome = await runInTx(prisma, async (tx) => {
      await lockPackageRowForUpdate(tx, id)
      const existing = await tx.appReleasePackage.findUnique({ where: { id } })
      if (!existing) return { status: 404 as const, message: '版本包不存在' }
      if (existing.status === 'DISABLED') {
        return { status: 400 as const, message: '当前版本包已处于停用状态' }
      }

      if (typeof tx.appReleasePackage.updateMany === 'function') {
        const guarded = await tx.appReleasePackage.updateMany({
          where: { id, status: { not: 'DISABLED' } },
          data: { status: 'DISABLED' }
        })
        if (guarded.count === 0) {
          return { status: 409 as const, message: '版本包状态已发生并发变更，请刷新后重试' }
        }
        const updated = await tx.appReleasePackage.findUnique({
          where: { id },
          include: includeRelations
        })
        if (!updated) return { status: 404 as const, message: '版本包不存在' }
        return { status: 200 as const, updated }
      }

      const updated = await tx.appReleasePackage.update({
        where: { id },
        data: { status: 'DISABLED' },
        include: includeRelations
      })
      return { status: 200 as const, updated }
    })

    if (outcome.status !== 200) {
      return reply.code(outcome.status).send({ message: outcome.message })
    }
    return { item: formatPackageDTO(outcome.updated) }
  })

  app.post('/api/app-release/packages/:id/rollback', canOperatePackageLifecycle, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const includeRelations = {
      app: { select: { appKey: true, name: true } },
      publishedBy: { select: { realName: true } },
      createdBy: { select: { realName: true } }
    }

    const outcome = await runInTx(prisma, async (tx) => {
      await lockPackageRowForUpdate(tx, id)
      const existing = await tx.appReleasePackage.findUnique({ where: { id } })
      if (!existing) return { status: 404 as const, message: '版本包不存在' }
      if (existing.status !== 'PUBLISHED') {
        return { status: 400 as const, message: '仅已发布状态的版本包支持回滚操作' }
      }

      let rolled
      if (typeof tx.appReleasePackage.updateMany === 'function') {
        const guarded = await tx.appReleasePackage.updateMany({
          where: { id, status: 'PUBLISHED' },
          data: { status: 'ROLLED_BACK' }
        })
        if (guarded.count === 0) {
          return { status: 409 as const, message: '版本包状态已发生并发变更，无法执行回滚' }
        }
        rolled = await tx.appReleasePackage.findUnique({
          where: { id },
          include: includeRelations
        })
        if (!rolled) return { status: 404 as const, message: '版本包不存在' }
      } else {
        rolled = await tx.appReleasePackage.update({
          where: { id },
          data: { status: 'ROLLED_BACK' },
          include: includeRelations
        })
      }

      const prevActive = await tx.appReleasePackage.findFirst({
        where: {
          appId: existing.appId,
          channel: existing.channel,
          status: 'PUBLISHED',
          id: { not: id }
        },
        orderBy: [{ versionCode: 'desc' }, { id: 'desc' }],
        select: { id: true, versionName: true, versionCode: true }
      })

      return { status: 200 as const, rolled, fallback: prevActive }
    })

    if (outcome.status !== 200) {
      return reply.code(outcome.status).send({ message: outcome.message })
    }
    return {
      item: formatPackageDTO(outcome.rolled),
      fallbackVersion: outcome.fallback
    }
  })

  app.post('/api/app-release/packages/:id/archive', canOperatePackageLifecycle, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const includeRelations = {
      app: { select: { appKey: true, name: true } },
      publishedBy: { select: { realName: true } },
      createdBy: { select: { realName: true } }
    }

    const outcome = await runInTx(prisma, async (tx) => {
      await lockPackageRowForUpdate(tx, id)
      const existing = await tx.appReleasePackage.findUnique({ where: { id } })
      if (!existing) return { status: 404 as const, message: '版本包不存在' }
      if (existing.status === 'ARCHIVED') {
        return { status: 400 as const, message: '当前版本包已处于归档状态' }
      }

      if (typeof tx.appReleasePackage.updateMany === 'function') {
        const guarded = await tx.appReleasePackage.updateMany({
          where: { id, status: { not: 'ARCHIVED' } },
          data: { status: 'ARCHIVED' }
        })
        if (guarded.count === 0) {
          return { status: 409 as const, message: '版本包状态已发生并发变更，请刷新后重试' }
        }
        const updated = await tx.appReleasePackage.findUnique({
          where: { id },
          include: includeRelations
        })
        if (!updated) return { status: 404 as const, message: '版本包不存在' }
        return { status: 200 as const, updated }
      }

      const updated = await tx.appReleasePackage.update({
        where: { id },
        data: { status: 'ARCHIVED' },
        include: includeRelations
      })
      return { status: 200 as const, updated }
    })

    if (outcome.status !== 200) {
      return reply.code(outcome.status).send({ message: outcome.message })
    }
    return { item: formatPackageDTO(outcome.updated) }
  })

  app.delete('/api/app-release/packages/:id', canOperatePackageLifecycle, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效版本包 ID' })

    const outcome = await runInTx(prisma, async (tx) => {
      await lockPackageRowForUpdate(tx, id)
      const existing = await tx.appReleasePackage.findUnique({ where: { id } })
      if (!existing) return { status: 404 as const, message: '版本包不存在' }
      if (existing.status !== 'DISABLED') {
        return { status: 409 as const, message: '仅停用状态的版本包支持删除，请先执行「停用」操作' }
      }

      if (typeof tx.appReleasePackage.deleteMany === 'function') {
        const guarded = await tx.appReleasePackage.deleteMany({
          where: { id, status: 'DISABLED' }
        })
        if (guarded.count === 0) {
          return { status: 409 as const, message: '版本包状态已发生并发变更，仅停用状态支持删除' }
        }
      } else {
        await tx.appReleasePackage.delete({ where: { id } })
      }
      return { status: 200 as const, message: `版本 ${existing.versionName} (${existing.versionCode}) 已删除` }
    })

    if (outcome.status !== 200) {
      return reply.code(outcome.status).send({ message: outcome.message })
    }
    return { message: outcome.message }
  })

  // ==================== Upload Package to Huawei OBS ====================

  app.post('/api/app-release/upload-package', canManage, async (request, reply) => {
    const appKeyRaw = String((request.query as { appKey?: string }).appKey || 'gridflow-app')
    const file = await request.file({
      limits: { fileSize: 150 * 1024 * 1024 }
    })
    if (!file) {
      return reply.code(400).send({ message: '请选择要上传的安装包文件（.wgt / .apk / .ipa / .hap）' })
    }

    let buffer: Buffer
    try {
      buffer = await file.toBuffer()
    } catch (err) {
      if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({ code: 'FILE_TOO_LARGE', message: '单个版本包大小不能超过 150MB' })
      }
      throw err
    }

    try {
      const result = await uploadAppPackageToPrimaryObs(buffer, file.filename || '', appKeyRaw)
      return reply.code(201).send(result)
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })

  // ==================== Release Notes Highlight Candidates ====================

  app.get('/api/app-release/apps/:id/highlight-candidates', canView, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效应用 ID' })

    const targetApp = await prisma.appReleaseApplication.findUnique({
      where: { id },
      select: { id: true, projectId: true }
    })
    if (!targetApp) return reply.code(404).send({ message: '应用不存在' })

    const workItems = await prisma.workItem.findMany({
      where: {
        ...(targetApp.projectId ? { projectId: targetApp.projectId } : {}),
        status: { in: ['COMPLETED', 'PENDING_RELEASE', 'RELEASED'] }
      },
      include: {
        project: { select: { name: true } },
        sprint: { select: { name: true } }
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 40
    })

    const items: AppReleaseHighlightCandidateDTO[] = workItems.map((w) => ({
      source: 'WORK_ITEM',
      id: w.id,
      code: w.code,
      title: formatRichTextSummary(w.description, 120),
      subLabel: [
        getTypeMeta(w.type).label,
        w.project.name,
        w.moduleName || null,
        w.sprint?.name || null
      ]
        .filter(Boolean)
        .join(' · '),
      updatedAt: w.updatedAt.toISOString()
    }))

    return { items }
  })

  // ==================== Public Client Update Check API ====================

  const handlePublicCheck = async (
    request: {
      query: unknown
      log?: { error?: (obj: unknown, msg: string) => void; warn?: (obj: unknown, msg: string) => void }
    },
    reply: { code: (n: number) => { send: (body: unknown) => unknown }; header: (k: string, v: string) => void }
  ) => {
    reply.header('Cache-Control', 'no-store')

    const parsed = publicCheckQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_PARAMS',
        message: parsed.error.issues[0]?.message || '检查更新参数有误'
      })
    }

    const q = parsed.data
    const rawKey = q.appKey.trim()
    const matchedApps = await prisma.appReleaseApplication.findMany({
      where: {
        OR: [{ appKey: rawKey.toLowerCase() }, { uniAppId: rawKey }]
      },
      include: {
        packages: {
          where: {
            status: 'PUBLISHED',
            channel: q.channel || 'prod'
          },
          orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
        }
      }
    })
    const resolved = resolvePublicTargetApp(matchedApps, rawKey, request.log)
    if (resolved.status === 'conflict') {
      return reply.code(409).send({
        code: 'APP_IDENTIFIER_CONFLICT',
        message: '应用标识存在历史跨字段冲突，已暂停下发更新，请联系管理员修正应用配置'
      })
    }
    const targetApp = resolved.status === 'ok' ? resolved.app : null

    if (!targetApp || targetApp.status !== 'ACTIVE') {
      return reply.code(404).send({
        code: 'APP_NOT_FOUND',
        message: '应用不存在或已停用'
      })
    }

    return evaluateAppUpdateCheck({
      appKey: targetApp.appKey,
      uniAppId: targetApp.uniAppId,
      packageName: targetApp.packageName,
      appName: targetApp.name,
      platform: q.platform,
      channel: q.channel || 'prod',
      currentVersionCode: q.versionCode,
      nativeVersionCode: q.nativeVersionCode ?? null,
      deviceId: q.deviceId ?? null,
      packageTypeFilter: q.packageType ?? null,
      packages: targetApp.packages
    })
  }

  app.get('/api/public/app-release/check', handlePublicCheck)
  app.get('/api/public/app-update/check', handlePublicCheck)

  const handleHospitalLatest = async (
    request: {
      query: unknown
      log: { error?: (obj: unknown, msg: string) => void; warn: (obj: unknown, msg: string) => void }
    },
    reply: { code: (n: number) => { send: (body: unknown) => unknown }; header: (k: string, v: string) => void }
  ) => {
    reply.header('Cache-Control', 'no-store')

    const parsed = hospitalLatestQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      return reply.code(400).send({
        code: 400,
        msg: parsed.error.issues[0]?.message || '检查更新参数有误',
        data: null
      })
    }

    const q = parsed.data
    const rawAppId = q.appId.trim()
    const channel = q.channel || 'prod'
    const matchedApps = await prisma.appReleaseApplication.findMany({
      where: {
        OR: [{ uniAppId: rawAppId }, { appKey: rawAppId.toLowerCase() }]
      },
      include: {
        packages: {
          where: {
            status: 'PUBLISHED',
            channel
          },
          orderBy: [{ versionCode: 'desc' }, { id: 'desc' }]
        }
      }
    })
    const resolved = resolvePublicTargetApp(matchedApps, rawAppId, request.log)
    if (resolved.status === 'conflict') {
      return reply.code(409).send({
        code: 409,
        msg: '应用标识存在历史跨字段冲突，已暂停下发更新，请联系管理员修正应用配置',
        data: { hasUpdate: false }
      })
    }
    const targetApp = resolved.status === 'ok' ? resolved.app : null

    if (!targetApp || targetApp.status !== 'ACTIVE') {
      return {
        code: 0,
        msg: '',
        data: { hasUpdate: false }
      }
    }

    const incompatibleIds = targetApp.packages
      .filter((pkg) => !isHospitalCompatiblePackage(pkg))
      .map((pkg) => pkg.id)
    if (incompatibleIds.length > 0) {
      request.log.warn?.(
        { appKey: targetApp.appKey, uniAppId: targetApp.uniAppId, incompatibleIds },
        '部分已发布版本包不满足 hospital-app 校验规范，已在兼容接口中跳过'
      )
    }

    const data = evaluateHospitalAppUpdate({
      appKey: targetApp.appKey,
      uniAppId: targetApp.uniAppId,
      packageName: targetApp.packageName,
      appName: targetApp.name,
      platform: q.platform,
      channel,
      nativeVersionCode: q.nativeVersionCode,
      resourceVersionCode: q.resourceVersionCode,
      packages: targetApp.packages
    })

    return {
      code: 0,
      msg: '',
      data
    }
  }

  app.get('/api/public/app-release/hospital/latest', handleHospitalLatest)
  app.get('/app/system/app-version/latest', handleHospitalLatest)

  app.post('/api/public/app-release/report-download', async (request, reply) => {
    const parsed = reportDownloadSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: '无效的版本包 ID' })
    }
    const updated = await prisma.appReleasePackage.updateMany({
      where: { id: parsed.data.packageId, status: 'PUBLISHED' },
      data: { downloadCount: { increment: 1 } }
    })
    return { ok: updated.count > 0 }
  })
}
