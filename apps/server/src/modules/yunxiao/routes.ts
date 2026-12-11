import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import type {
  YunxiaoEnterpriseConfigDTO,
  YunxiaoEnterpriseConfigItemDTO
} from '@proj-manager/shared'
import type { YunxiaoEnterpriseConfig } from '@prisma/client'
import { env } from '../../config/env.js'
import { decryptSecret, encryptSecret, maskToken } from '../../lib/crypto.js'
import { formatYunxiaoBinding } from '../../lib/formatters.js'
import { prisma } from '../../lib/prisma.js'
import {
  createYunxiaoPipelineRun,
  getYunxiaoCurrentUser,
  getYunxiaoPipeline,
  getYunxiaoPipelineJobLog,
  getYunxiaoPipelineMemberNames,
  getYunxiaoPipelineRun,
  listYunxiaoBranches,
  listYunxiaoChangeRequests,
  listYunxiaoCodeGroups,
  listYunxiaoCommits,
  listYunxiaoOrganizationMemberNames,
  listYunxiaoOrganizations,
  listYunxiaoPipelineGroups,
  listYunxiaoPipelineRuns,
  listYunxiaoPipelines,
  listYunxiaoRepos,
  stopYunxiaoPipelineRun,
  YunxiaoApiError
} from './client.js'

const SETTING_KEYS = {
  API_BASE_URL: 'yunxiao_api_base_url',
  DEFAULT_ORG_ID: 'yunxiao_default_org_id',
  DEFAULT_ORG_NAME: 'yunxiao_default_org_name'
} as const

const updateConfigSchema = z.object({
  apiBaseUrl: z
    .string()
    .trim()
    .url('请输入合法的 https:// OpenAPI 接入点域名')
    .refine((u) => u.startsWith('https://') || u.startsWith('http://'), '域名需以 http:// 或 https:// 开头'),
  defaultOrgId: z.string().trim().min(4, '请输入云效组织 ID').max(64),
  defaultOrgName: z.string().trim().max(128).optional().default('')
})

const createYunxiaoConfigSchema = z.object({
  name: z.string().trim().min(1, '请输入配置名称').max(100),
  apiBaseUrl: z
    .string()
    .trim()
    .url('请输入合法的 https:// OpenAPI 接入点域名')
    .refine((u) => u.startsWith('https://') || u.startsWith('http://'), '域名需以 http:// 或 https:// 开头'),
  defaultOrgId: z.string().trim().min(4, '请输入云效组织 ID').max(64),
  defaultOrgName: z.string().trim().max(128).optional().default(''),
  isPrimary: z.boolean().optional(),
  remark: z.string().trim().max(1000).nullish()
})

const patchYunxiaoConfigSchema = createYunxiaoConfigSchema.partial()

const verifyBindingSchema = z.object({
  token: z.string().trim().min(8, '请输入完整的云效个人访问令牌（PAT）').max(512)
})

const saveBindingSchema = z.object({
  token: z.string().trim().min(8, '请输入完整的云效个人访问令牌（PAT）').max(512).optional(),
  orgId: z.string().trim().min(4, '请输入或选择云效组织 ID').max(64),
  orgName: z.string().trim().max(128).optional().nullable()
})

const triggerPipelineSchema = z.object({
  runningBranchs: z.record(z.string(), z.string()).optional(),
  runningTags: z.record(z.string(), z.string()).optional(),
  branchModeBranchs: z.array(z.string()).optional(),
  envs: z.record(z.string(), z.string()).optional(),
  comment: z.string().max(300).optional()
})

let yunxiaoMigratePromise: Promise<void> | null = null

async function ensureMigratedYunxiaoConfigs(): Promise<void> {
  if (!yunxiaoMigratePromise) {
    yunxiaoMigratePromise = (async () => {
      const count = await prisma.yunxiaoEnterpriseConfig.count()
      if (count > 0) return

      const rows = await prisma.systemSetting.findMany({
        where: {
          key: {
            in: [SETTING_KEYS.API_BASE_URL, SETTING_KEYS.DEFAULT_ORG_ID, SETTING_KEYS.DEFAULT_ORG_NAME]
          }
        }
      })
      const map = new Map(rows.map((r) => [r.key, r.value]))
      const defaultOrgId = (map.get(SETTING_KEYS.DEFAULT_ORG_ID) || env.YUNXIAO_DEFAULT_ORG_ID || '').trim()
      const apiBaseUrl = (map.get(SETTING_KEYS.API_BASE_URL) || env.YUNXIAO_API_BASE_URL || 'https://openapi-rdc.aliyuncs.com')
        .trim()
        .replace(/\/+$/, '')
      const defaultOrgName = (map.get(SETTING_KEYS.DEFAULT_ORG_NAME) || env.YUNXIAO_DEFAULT_ORG_NAME || '').trim()

      if (defaultOrgId) {
        await prisma.yunxiaoEnterpriseConfig.create({
          data: {
            name: defaultOrgName || '默认企业配置',
            apiBaseUrl,
            defaultOrgId,
            defaultOrgName,
            isPrimary: true,
            remark: '由历史基础配置自动迁移'
          }
        })
      }
    })().catch((err) => {
      yunxiaoMigratePromise = null
      throw err
    })
  }
  await yunxiaoMigratePromise
}

function formatYunxiaoConfigItem(
  row: YunxiaoEnterpriseConfig,
  boundUserCount = 0
): YunxiaoEnterpriseConfigItemDTO {
  return {
    id: row.id,
    name: row.name,
    apiBaseUrl: row.apiBaseUrl,
    defaultOrgId: row.defaultOrgId,
    defaultOrgName: row.defaultOrgName,
    isPrimary: row.isPrimary,
    remark: row.remark,
    boundUserCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

async function getBoundUserCountMap(): Promise<Map<string, number>> {
  const bindings = await prisma.userYunxiaoBinding.findMany({
    where: { user: { isActive: true } },
    select: { orgId: true }
  })
  const counts = new Map<string, number>()
  for (const b of bindings) {
    counts.set(b.orgId, (counts.get(b.orgId) ?? 0) + 1)
  }
  return counts
}

export async function getEnterpriseConfig(): Promise<YunxiaoEnterpriseConfigDTO> {
  await ensureMigratedYunxiaoConfigs()
  const primary =
    (await prisma.yunxiaoEnterpriseConfig.findFirst({
      where: { isPrimary: true },
      orderBy: { id: 'asc' }
    })) ??
    (await prisma.yunxiaoEnterpriseConfig.findFirst({
      orderBy: { id: 'asc' }
    }))

  if (primary) {
    return {
      apiBaseUrl: primary.apiBaseUrl,
      defaultOrgId: primary.defaultOrgId,
      defaultOrgName: primary.defaultOrgName
    }
  }

  return {
    apiBaseUrl: env.YUNXIAO_API_BASE_URL,
    defaultOrgId: env.YUNXIAO_DEFAULT_ORG_ID,
    defaultOrgName: env.YUNXIAO_DEFAULT_ORG_NAME
  }
}

async function resolveUserContext(userId: number) {
  const [config, binding] = await Promise.all([
    getEnterpriseConfig(),
    prisma.userYunxiaoBinding.findUnique({ where: { userId } })
  ])
  if (!binding) {
    throw new YunxiaoApiError(
      422,
      '您尚未绑定云效账号，请先配置云效个人访问令牌（PAT）',
      'YUNXIAO_NOT_BOUND'
    )
  }
  let token: string
  try {
    token = decryptSecret(binding.tokenEncrypted)
  } catch {
    throw new YunxiaoApiError(
      422,
      '本地存储的云效令牌解密失败（可能系统密钥已变更），请重新绑定 PAT',
      'YUNXIAO_AUTH_FAILED'
    )
  }
  return {
    apiBaseUrl: config.apiBaseUrl,
    orgId: binding.orgId || config.defaultOrgId,
    token,
    binding
  }
}

type YunxiaoUserContext = Awaited<ReturnType<typeof resolveUserContext>>

/**
 * 企业成员姓名缓存：成员变动不频繁，10 分钟内复用；遇到未知账号且缓存超过 1 分钟则提前刷新。
 * 拉取失败（如 PAT 无成员读取权限）也缓存 1 分钟，避免每个请求都重复调用失败接口。
 */
const MEMBER_NAME_TTL_MS = 10 * 60 * 1000
const MEMBER_NAME_MIN_REFRESH_MS = 60 * 1000
const memberNameCache = new Map<string, { fetchedAt: number; names: Map<string, string>; failed: boolean }>()

async function getOrgMemberNames(ctx: YunxiaoUserContext, requiredIds: string[]) {
  const cacheKey = `${ctx.apiBaseUrl}|${ctx.orgId}`
  const cached = memberNameCache.get(cacheKey)
  if (cached) {
    const age = Date.now() - cached.fetchedAt
    const hasUnknown = requiredIds.some((id) => !cached.names.has(id))
    const fresh = cached.failed
      ? age < MEMBER_NAME_MIN_REFRESH_MS
      : age < MEMBER_NAME_TTL_MS && (!hasUnknown || age < MEMBER_NAME_MIN_REFRESH_MS)
    if (fresh) return cached.names
  }
  try {
    const names = await listYunxiaoOrganizationMemberNames(ctx.apiBaseUrl, ctx.token, ctx.orgId)
    memberNameCache.set(cacheKey, { fetchedAt: Date.now(), names, failed: false })
    return names
  } catch (err) {
    if (!(err instanceof YunxiaoApiError)) throw err
    const fallback = cached?.names ?? new Map<string, string>()
    memberNameCache.set(cacheKey, { fetchedAt: Date.now(), names: fallback, failed: true })
    return fallback
  }
}

/**
 * 把流水线运行记录中的 creatorAccountId 解析为成员姓名。
 * 优先企业成员列表（真实姓名）；查不到时依次回退到流水线成员、本系统的云效绑定。
 * 名称解析失败不影响运行记录本身的返回。
 */
async function resolveYunxiaoAccountNames(
  ctx: YunxiaoUserContext,
  pipelineId: string,
  accountIds: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const ids = [...new Set(accountIds.filter((id): id is string => Boolean(id)))]
  const result = new Map<string, string>()
  if (!ids.length) return result

  const orgNames = await getOrgMemberNames(ctx, ids)
  for (const id of ids) {
    const name = orgNames.get(id)
    if (name) result.set(id, name)
  }

  let missing = ids.filter((id) => !result.has(id))
  if (missing.length) {
    const pipelineNames = await getYunxiaoPipelineMemberNames(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId)
      .catch((err: unknown) => {
        if (!(err instanceof YunxiaoApiError)) throw err
        return new Map<string, string>()
      })
    for (const id of missing) {
      const name = pipelineNames.get(id)
      if (name) result.set(id, name)
    }
    missing = missing.filter((id) => !result.has(id))
  }

  if (missing.length) {
    const bindings = await prisma.userYunxiaoBinding.findMany({
      where: { yunxiaoUserId: { in: missing } },
      select: { yunxiaoUserId: true, yunxiaoName: true, yunxiaoUsername: true, user: { select: { realName: true } } },
      orderBy: { lastVerifiedAt: 'desc' }
    })
    for (const binding of bindings) {
      const id = binding.yunxiaoUserId
      const name = binding.user?.realName || binding.yunxiaoName || binding.yunxiaoUsername
      if (id && name && name !== id && !result.has(id)) result.set(id, name)
    }
  }

  return result
}

function handleYunxiaoError(err: unknown, reply: FastifyReply) {
  if (err instanceof YunxiaoApiError) {
    return reply.code(err.statusCode).send({ code: err.code, message: err.message })
  }
  throw err
}

async function verifyAndUpsertBinding(
  targetUserId: number,
  input: { token?: string; orgId: string; orgName?: string | null }
) {
  const config = await getEnterpriseConfig()
  const existing = await prisma.userYunxiaoBinding.findUnique({ where: { userId: targetUserId } })

  let plainToken: string
  if (input.token) {
    plainToken = input.token.trim()
  } else if (existing) {
    plainToken = decryptSecret(existing.tokenEncrypted)
  } else {
    throw new YunxiaoApiError(400, '首次绑定必须填写云效个人访问令牌（PAT）', 'YUNXIAO_TOKEN_REQUIRED')
  }

  const [profile, orgs] = await Promise.all([
    getYunxiaoCurrentUser(config.apiBaseUrl, plainToken),
    listYunxiaoOrganizations(config.apiBaseUrl, plainToken).catch(() => [])
  ])

  const matchedOrg = orgs.find((o) => o.organizationId === input.orgId)
  const resolvedOrgName = input.orgName?.trim() || matchedOrg?.organizationName || existing?.orgName || null

  const saved = await prisma.userYunxiaoBinding.upsert({
    where: { userId: targetUserId },
    create: {
      userId: targetUserId,
      orgId: input.orgId,
      orgName: resolvedOrgName,
      yunxiaoUserId: profile.id || null,
      yunxiaoUsername: profile.username || null,
      yunxiaoName: profile.name || null,
      yunxiaoEmail: profile.email || null,
      tokenEncrypted: encryptSecret(plainToken),
      tokenMask: maskToken(plainToken),
      lastVerifiedAt: new Date()
    },
    update: {
      orgId: input.orgId,
      orgName: resolvedOrgName,
      yunxiaoUserId: profile.id || null,
      yunxiaoUsername: profile.username || null,
      yunxiaoName: profile.name || null,
      yunxiaoEmail: profile.email || null,
      tokenEncrypted: encryptSecret(plainToken),
      tokenMask: maskToken(plainToken),
      lastVerifiedAt: new Date()
    }
  })

  return {
    binding: formatYunxiaoBinding(saved),
    profile,
    organizations: orgs
  }
}

export async function yunxiaoRoutes(app: FastifyInstance) {
  // Enterprise config + current user's binding
  app.get('/api/yunxiao/config', { preHandler: [app.authenticate] }, async (request) => {
    const [config, binding] = await Promise.all([
      getEnterpriseConfig(),
      prisma.userYunxiaoBinding.findUnique({ where: { userId: request.user.id } })
    ])
    return {
      config,
      binding: formatYunxiaoBinding(binding)
    }
  })

  // Legacy singleton update (maps to primary config for backward compatibility)
  app.put('/api/yunxiao/config', { preHandler: [app.requirePermission('system:yunxiao:manage')] }, async (request, reply) => {
    const parsed = updateConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    await ensureMigratedYunxiaoConfigs()
    const { apiBaseUrl, defaultOrgId, defaultOrgName } = parsed.data
    const normalizedBase = apiBaseUrl.replace(/\/+$/, '')

    const primary = await prisma.yunxiaoEnterpriseConfig.findFirst({
      where: { isPrimary: true },
      orderBy: { id: 'asc' }
    })

    if (primary) {
      await prisma.yunxiaoEnterpriseConfig.update({
        where: { id: primary.id },
        data: { apiBaseUrl: normalizedBase, defaultOrgId, defaultOrgName }
      })
    } else {
      await prisma.yunxiaoEnterpriseConfig.create({
        data: {
          name: defaultOrgName || '默认企业配置',
          apiBaseUrl: normalizedBase,
          defaultOrgId,
          defaultOrgName,
          isPrimary: true
        }
      })
    }

    return {
      config: {
        apiBaseUrl: normalizedBase,
        defaultOrgId,
        defaultOrgName
      }
    }
  })

  // Multi-config list (Admin)
  app.get('/api/yunxiao/configs', { preHandler: [app.requirePermission('system:yunxiao:manage')] }, async () => {
    await ensureMigratedYunxiaoConfigs()
    const [rows, countMap] = await Promise.all([
      prisma.yunxiaoEnterpriseConfig.findMany({
        orderBy: [{ isPrimary: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }]
      }),
      getBoundUserCountMap()
    ])
    return {
      items: rows.map((row) => formatYunxiaoConfigItem(row, countMap.get(row.defaultOrgId) ?? 0))
    }
  })

  // Create Yunxiao enterprise config (Admin)
  app.post('/api/yunxiao/configs', { preHandler: [app.requirePermission('system:yunxiao:manage')] }, async (request, reply) => {
    const parsed = createYunxiaoConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '配置参数有误' })
    }

    await ensureMigratedYunxiaoConfigs()
    const d = parsed.data
    const normalizedBase = d.apiBaseUrl.replace(/\/+$/, '')

    const created = await prisma.$transaction(async (tx) => {
      const existingCount = await tx.yunxiaoEnterpriseConfig.count()
      const shouldBePrimary = existingCount === 0 || Boolean(d.isPrimary)
      if (shouldBePrimary) {
        await tx.yunxiaoEnterpriseConfig.updateMany({
          where: { isPrimary: true },
          data: { isPrimary: false }
        })
      }
      return tx.yunxiaoEnterpriseConfig.create({
        data: {
          name: d.name,
          apiBaseUrl: normalizedBase,
          defaultOrgId: d.defaultOrgId,
          defaultOrgName: d.defaultOrgName || '',
          isPrimary: shouldBePrimary,
          remark: d.remark?.trim() || null
        }
      })
    })

    const countMap = await getBoundUserCountMap()
    return reply.code(201).send({
      item: formatYunxiaoConfigItem(created, countMap.get(created.defaultOrgId) ?? 0)
    })
  })

  // Update Yunxiao enterprise config (Admin)
  app.patch('/api/yunxiao/configs/:id', { preHandler: [app.requirePermission('system:yunxiao:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const parsed = patchYunxiaoConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '配置参数有误' })
    }

    const existing = await prisma.yunxiaoEnterpriseConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '云效企业配置不存在' })

    const d = parsed.data
    if (existing.isPrimary && d.isPrimary === false) {
      return reply.code(400).send({ message: '请直接在列表中将其他配置设为「主配置」，不可直接取消当前主配置' })
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (d.isPrimary === true && !existing.isPrimary) {
        await tx.yunxiaoEnterpriseConfig.updateMany({
          where: { isPrimary: true },
          data: { isPrimary: false }
        })
      }
      return tx.yunxiaoEnterpriseConfig.update({
        where: { id },
        data: {
          ...(d.name !== undefined ? { name: d.name } : {}),
          ...(d.apiBaseUrl !== undefined ? { apiBaseUrl: d.apiBaseUrl.replace(/\/+$/, '') } : {}),
          ...(d.defaultOrgId !== undefined ? { defaultOrgId: d.defaultOrgId } : {}),
          ...(d.defaultOrgName !== undefined ? { defaultOrgName: d.defaultOrgName } : {}),
          ...(d.isPrimary !== undefined ? { isPrimary: d.isPrimary } : {}),
          ...(d.remark !== undefined ? { remark: d.remark?.trim() || null } : {})
        }
      })
    })

    const countMap = await getBoundUserCountMap()
    return {
      item: formatYunxiaoConfigItem(updated, countMap.get(updated.defaultOrgId) ?? 0)
    }
  })

  // Set Primary Yunxiao enterprise config (Admin)
  app.post('/api/yunxiao/configs/:id/set-primary', { preHandler: [app.requirePermission('system:yunxiao:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const existing = await prisma.yunxiaoEnterpriseConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '云效企业配置不存在' })

    const updated = await prisma.$transaction(async (tx) => {
      await tx.yunxiaoEnterpriseConfig.updateMany({
        where: { isPrimary: true },
        data: { isPrimary: false }
      })
      return tx.yunxiaoEnterpriseConfig.update({
        where: { id },
        data: { isPrimary: true }
      })
    })

    const countMap = await getBoundUserCountMap()
    return {
      item: formatYunxiaoConfigItem(updated, countMap.get(updated.defaultOrgId) ?? 0)
    }
  })

  // Delete Yunxiao enterprise config (Admin)
  app.delete('/api/yunxiao/configs/:id', { preHandler: [app.requirePermission('system:yunxiao:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const existing = await prisma.yunxiaoEnterpriseConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '云效企业配置不存在' })

    const totalCount = await prisma.yunxiaoEnterpriseConfig.count()
    if (existing.isPrimary && totalCount > 1) {
      return reply.code(400).send({ message: '该配置当前为主配置，请先将其他配置设为主配置后再删除' })
    }

    await prisma.yunxiaoEnterpriseConfig.delete({ where: { id } })
    return { message: '云效企业配置已删除' }
  })

  // Verify PAT before saving
  app.post('/api/yunxiao/binding/verify', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = verifyBindingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      const config = await getEnterpriseConfig()
      const [profile, organizations] = await Promise.all([
        getYunxiaoCurrentUser(config.apiBaseUrl, parsed.data.token),
        listYunxiaoOrganizations(config.apiBaseUrl, parsed.data.token).catch(() => [])
      ])
      return { profile, organizations }
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Re-verify existing stored PAT for current user
  app.post('/api/yunxiao/binding/reverify', { preHandler: [app.authenticate] }, async (request, reply) => {
    try {
      const ctx = await resolveUserContext(request.user.id)
      const res = await verifyAndUpsertBinding(request.user.id, {
        orgId: ctx.orgId,
        orgName: ctx.binding.orgName
      })
      return res
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Bind / update current user's Yunxiao PAT
  app.put('/api/yunxiao/binding', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = saveBindingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      const res = await verifyAndUpsertBinding(request.user.id, parsed.data)
      return res
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Unbind current user
  app.delete('/api/yunxiao/binding', { preHandler: [app.authenticate] }, async (request) => {
    await prisma.userYunxiaoBinding.deleteMany({ where: { userId: request.user.id } })
    return { message: '已解除云效账号绑定' }
  })

  // Admin: bind/update a specific team member's Yunxiao PAT
  app.put('/api/yunxiao/users/:userId/binding', { preHandler: [app.requirePermission('system:user:manage')] }, async (request, reply) => {
    const targetUserId = Number((request.params as { userId: string }).userId)
    if (!Number.isInteger(targetUserId)) {
      return reply.code(400).send({ message: '无效的用户 ID' })
    }
    const targetUser = await prisma.user.findUnique({ where: { id: targetUserId } })
    if (!targetUser) {
      return reply.code(404).send({ message: '目标成员不存在' })
    }
    const parsed = saveBindingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    try {
      const res = await verifyAndUpsertBinding(targetUserId, parsed.data)
      return res
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  // Admin: unbind a specific team member
  app.delete('/api/yunxiao/users/:userId/binding', { preHandler: [app.requirePermission('system:user:manage')] }, async (request, reply) => {
    const targetUserId = Number((request.params as { userId: string }).userId)
    if (!Number.isInteger(targetUserId)) {
      return reply.code(400).send({ message: '无效的用户 ID' })
    }
    await prisma.userYunxiaoBinding.deleteMany({ where: { userId: targetUserId } })
    return { message: '已解除该成员的云效账号绑定' }
  })

  // ================= Codeup Proxy APIs =================

  app.get('/api/yunxiao/codeup/groups', { preHandler: [app.requirePermission('devops:repo:view')] }, async (request, reply) => {
    try {
      const ctx = await resolveUserContext(request.user.id)
      const data = await listYunxiaoCodeGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId)
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get('/api/yunxiao/codeup/repositories', { preHandler: [app.requireAnyPermission(['devops:repo:view', 'devops:deploy:view'], '代码仓库')] }, async (request, reply) => {
    const q = request.query as {
      groupId?: string
      groupPath?: string
      includeSubgroups?: string
      search?: string
      archived?: string
      orderBy?: string
      sort?: string
      page?: string
      perPage?: string
    }
    try {
      const ctx = await resolveUserContext(request.user.id)
      const archived = q.archived === 'true' ? true : q.archived === 'false' ? false : undefined
      const includeSubgroups = q.includeSubgroups === 'false' ? false : true
      const page = Math.max(1, Number(q.page) || 1)
      const perPage = Math.min(100, Math.max(1, Number(q.perPage) || 20))
      const data = await listYunxiaoRepos(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
        groupId: q.groupId?.trim() || undefined,
        groupPath: q.groupPath?.trim() || undefined,
        includeSubgroups,
        search: q.search?.trim() || undefined,
        archived,
        orderBy: q.orderBy || 'last_activity_at',
        sort: q.sort || 'desc',
        page,
        perPage
      })
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get(
    '/api/yunxiao/codeup/repositories/:repoId/branches',
    { preHandler: [app.requireAnyPermission(['devops:repo:view', 'devops:deploy:view'], '代码分支')] },
    async (request, reply) => {
      const { repoId } = request.params as { repoId: string }
      const q = request.query as { search?: string; page?: string; perPage?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoBranches(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
          search: q.search?.trim() || undefined,
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(100, Math.max(1, Number(q.perPage) || 50))
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/codeup/repositories/:repoId/commits',
    { preHandler: [app.requirePermission('devops:repo:view')] },
    async (request, reply) => {
      const { repoId } = request.params as { repoId: string }
      const q = request.query as { refName?: string; page?: string; perPage?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoCommits(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
          refName: q.refName?.trim() || undefined,
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(100, Math.max(1, Number(q.perPage) || 30))
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/codeup/repositories/:repoId/change-requests',
    { preHandler: [app.requirePermission('devops:repo:view')] },
    async (request, reply) => {
      const { repoId } = request.params as { repoId: string }
      const q = request.query as { state?: string; page?: string; perPage?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const items = await listYunxiaoChangeRequests(ctx.apiBaseUrl, ctx.token, ctx.orgId, repoId, {
          state: q.state?.trim() || undefined,
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(50, Math.max(1, Number(q.perPage) || 20))
        })
        return { items }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  // ================= Flow Proxy APIs =================

  app.get('/api/yunxiao/flow/pipeline-groups', { preHandler: [app.requirePermission('devops:deploy:view')] }, async (request, reply) => {
    try {
      const ctx = await resolveUserContext(request.user.id)
      const data = await listYunxiaoPipelineGroups(ctx.apiBaseUrl, ctx.token, ctx.orgId)
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get('/api/yunxiao/flow/pipelines', { preHandler: [app.requirePermission('devops:deploy:view')] }, async (request, reply) => {
    const q = request.query as {
      groupId?: string
      pipelineName?: string
      statusList?: string
      page?: string
      perPage?: string
    }
    try {
      const ctx = await resolveUserContext(request.user.id)
      const page = Math.max(1, Number(q.page) || 1)
      const perPage = Math.min(30, Math.max(1, Number(q.perPage) || 20))
      const parsedGroupId =
        q.groupId !== undefined && q.groupId !== '' && q.groupId !== 'all'
          ? Number(q.groupId)
          : undefined
      const groupId =
        parsedGroupId !== undefined && Number.isInteger(parsedGroupId) ? parsedGroupId : undefined

      const data = await listYunxiaoPipelines(ctx.apiBaseUrl, ctx.token, ctx.orgId, {
        groupId,
        pipelineName: q.pipelineName?.trim() || undefined,
        statusList: q.statusList?.trim() || undefined,
        page,
        perPage,
        includeLatestRun: true
      })
      return data
    } catch (err) {
      return handleYunxiaoError(err, reply)
    }
  })

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const pipeline = await getYunxiaoPipeline(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId)
        return { pipeline }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      const q = request.query as { page?: string; perPage?: string; status?: string; triggerMode?: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const data = await listYunxiaoPipelineRuns(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, {
          page: Math.max(1, Number(q.page) || 1),
          perPage: Math.min(30, Math.max(1, Number(q.perPage) || 15)),
          status: q.status?.trim() || undefined,
          triggerMode: q.triggerMode ? Number(q.triggerMode) : undefined
        })
        if (!data.items.length) return data

        const names = await resolveYunxiaoAccountNames(
          ctx,
          pipelineId,
          data.items.map((r) => r.creatorAccountId)
        )
        for (const run of data.items) {
          run.creatorName = run.creatorAccountId ? names.get(run.creatorAccountId) || null : null
        }
        return data
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const { pipelineId, runId } = request.params as { pipelineId: string; runId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const run = await getYunxiaoPipelineRun(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, runId)
        if (run.creatorAccountId) {
          const names = await resolveYunxiaoAccountNames(ctx, pipelineId, [run.creatorAccountId])
          run.creatorName = names.get(run.creatorAccountId) || null
        }
        return { run }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.post(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs',
    { preHandler: [app.requirePermission('devops:deploy:trigger')] },
    async (request, reply) => {
      const { pipelineId } = request.params as { pipelineId: string }
      const parsed = triggerPipelineSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '运行参数有误' })
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const result = await createYunxiaoPipelineRun(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          pipelineId,
          parsed.data
        )
        return reply.code(201).send(result)
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.post(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/stop',
    { preHandler: [app.requirePermission('devops:deploy:trigger')] },
    async (request, reply) => {
      const { pipelineId, runId } = request.params as { pipelineId: string; runId: string }
      try {
        const ctx = await resolveUserContext(request.user.id)
        await stopYunxiaoPipelineRun(ctx.apiBaseUrl, ctx.token, ctx.orgId, pipelineId, runId)
        return { message: '已发送终止流水线指令' }
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )

  app.get(
    '/api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/jobs/:jobId/log',
    { preHandler: [app.requirePermission('devops:deploy:view')] },
    async (request, reply) => {
      const { pipelineId, runId, jobId } = request.params as {
        pipelineId: string
        runId: string
        jobId: string
      }
      const q = request.query as {
        stepIndex?: string
        buildId?: string
        offset?: string
        limit?: string
        deployOrderId?: string
        machineSn?: string
      }
      const parseOptionalNum = (val?: string): number | undefined => {
        if (val === undefined || val === '') return undefined
        const num = Number(val)
        return Number.isFinite(num) ? num : undefined
      }
      try {
        const ctx = await resolveUserContext(request.user.id)
        const log = await getYunxiaoPipelineJobLog(
          ctx.apiBaseUrl,
          ctx.token,
          ctx.orgId,
          pipelineId,
          runId,
          jobId,
          {
            stepIndex: parseOptionalNum(q.stepIndex),
            buildId: parseOptionalNum(q.buildId),
            offset: parseOptionalNum(q.offset),
            limit: parseOptionalNum(q.limit),
            deployOrderId: parseOptionalNum(q.deployOrderId),
            machineSn: q.machineSn?.trim() || undefined
          }
        )
        return log
      } catch (err) {
        return handleYunxiaoError(err, reply)
      }
    }
  )
}
