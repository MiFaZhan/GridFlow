import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  ASSET_DOMAIN_SOURCE_LIST,
  ASSET_DOMAIN_SYNC_STATUS_LIST,
  DNS_RECORD_TYPE_LIST,
  type AliyunSyncAccountResultDTO,
  type AliyunSyncSummaryDTO,
  type AssetDomainAccountSummaryDTO,
  type DnsRecordDTO
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { decryptAssetSecret, encryptAssetSecret, maskAssetSecret } from '../../lib/crypto.js'
import { dateString, fail } from './schema.js'
import {
  domainDTO,
  domainInclude,
  domainProjectsInclude,
  isWarning,
  parseDnsServers,
  recordAssetAudit
} from './formatters.js'
import {
  ALIYUN_MIN_RAM_POLICY_JSON,
  AliyunApiError,
  addAlidnsRecord,
  deleteAlidnsRecord,
  getAlidnsRecordInfo,
  listAlidnsDomains,
  listAlidnsRecords,
  listRegisteredDomains,
  setAlidnsRecordStatus,
  testAliyunCredentials,
  updateAlidnsRecord,
  type AlidnsRecordItem,
  type AliyunCredentials
} from './aliyun-client.js'
import { checkDomainNs, probeDnsRecord } from './dns-probe.js'

const idParam = (params: unknown) => z.object({ id: z.coerce.number().int().positive() }).parse(params).id
const idQuery = z.coerce.number().int().positive().optional()
const keywordSchema = z.string().trim().max(191).optional()

const apiConfigSchema = z.object({
  apiEnabled: z.boolean(),
  apiAccessKeyId: z.string().trim().max(128).nullish(),
  apiAccessKeySecret: z.string().trim().max(256).nullish(),
  clearApiKey: z.boolean().optional(),
  apiDnsReadOnly: z.boolean().optional()
})

const testApiSchema = z.object({
  accessKeyId: z.string().trim().max(128).optional(),
  accessKeySecret: z.string().trim().max(256).optional()
})

const manualDomainCreateSchema = z.object({
  domainName: z
    .string()
    .trim()
    .min(3)
    .max(191)
    .transform((s) => s.toLowerCase().replace(/\.+$/, '')),
  cloudAccountId: z.number().int().positive().nullish(),
  projectId: z.number().int().positive().nullish(),
  projectIds: z.array(z.number().int().positive()).max(100).optional(),
  expireAt: dateString.nullish(),
  isReadOnly: z.boolean().default(false),
  remark: z.string().max(8000).nullish()
})

const domainPatchSchema = z.object({
  cloudAccountId: z.number().int().positive().nullish(),
  projectId: z.number().int().positive().nullish(),
  projectIds: z.array(z.number().int().positive()).max(100).optional(),
  expireAt: dateString.nullish(),
  isReadOnly: z.boolean().optional(),
  remark: z.string().max(8000).nullish()
})

export function resolveDomainProjectIdsInput(input: {
  projectId?: number | null
  projectIds?: number[]
}): number[] | undefined {
  if (input.projectIds !== undefined) {
    return [...new Set(input.projectIds)]
  }
  if (input.projectId !== undefined) {
    return input.projectId ? [input.projectId] : []
  }
  return undefined
}

async function validateDomainProjects(tx: Prisma.TransactionClient, projectIds: number[]) {
  if (projectIds.length === 0) return []
  const rows = await tx.project.findMany({
    where: { id: { in: projectIds } },
    select: { id: true, name: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
  })
  if (rows.length !== projectIds.length) {
    fail(400, '所选关联项目不存在或已被删除，请刷新页面后重试')
  }
  return rows
}

function sameIdSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  const sa = [...a].sort((x, y) => x - y)
  const sb = [...b].sort((x, y) => x - y)
  return sa.every((v, i) => v === sb[i])
}

const dnsRecordInputSchema = z.object({
  rr: z.string().trim().min(1, '请填写主机记录').max(128),
  type: z.enum(DNS_RECORD_TYPE_LIST),
  value: z.string().trim().min(1, '请填写记录值').max(2048),
  ttl: z.coerce.number().int().min(1).max(86400).default(600),
  line: z.string().trim().min(1).max(64).default('default'),
  priority: z.coerce.number().int().min(1).max(50).nullish(),
  remark: z.string().trim().max(255).nullish()
})

const dnsStatusSchema = z.object({
  status: z.enum(['ENABLE', 'DISABLE'])
})

const probeRecordSchema = z.object({
  rr: z.string().trim().min(1).max(128),
  type: z.string().trim().min(1).max(32),
  value: z.string().trim().min(1).max(2048),
  priority: z.coerce.number().int().min(1).max(50).nullish()
})

function maskAccessKeyId(akId: string): string {
  const s = akId.trim()
  if (s.length <= 8) return `${s.slice(0, 2)}****${s.slice(-2)}`
  return `${s.slice(0, 6)}****${s.slice(-4)}`
}

function normalizeRr(rawRr: string, domainName: string): string {
  let rr = rawRr.trim()
  const lowerDomain = domainName.toLowerCase()
  const lowerRr = rr.toLowerCase().replace(/\.+$/, '')
  if (lowerRr === lowerDomain) return '@'
  if (lowerRr.endsWith(`.${lowerDomain}`)) {
    rr = rr.slice(0, rr.length - domainName.length - 1).replace(/\.+$/, '')
  }
  return rr || '@'
}

function buildFullDomain(rr: string, domainName: string): string {
  if (!rr || rr === '@') return domainName
  return `${rr}.${domainName}`
}

function validateDnsValue(type: string, value: string, priority?: number | null) {
  if (type === 'A') {
    const res = z.string().ip({ version: 'v4' }).safeParse(value)
    if (!res.success) fail(400, 'A 记录的值必须是合法的 IPv4 地址（例如 203.0.113.10）')
  } else if (type === 'AAAA') {
    const res = z.string().ip({ version: 'v6' }).safeParse(value)
    if (!res.success) fail(400, 'AAAA 记录的值必须是合法的 IPv6 地址')
  } else if (type === 'MX') {
    if (priority != null && (priority < 1 || priority > 50)) {
      fail(400, 'MX 记录优先级需在 1 ~ 50 之间')
    }
  }
}

function extractAccountCreds(account: {
  id: number
  provider: string
  entityName: string
  apiEnabled: boolean
  apiAccessKeyIdEnc: string | null
  apiAccessKeySecEnc: string | null
}): AliyunCredentials {
  if (account.provider !== '阿里云') {
    fail(400, `当前云账号「${account.entityName}」属于 ${account.provider}，暂仅支持阿里云域名与解析`)
  }
  if (!account.apiAccessKeyIdEnc || !account.apiAccessKeySecEnc) {
    fail(422, `主体「${account.entityName}」尚未配置阿里云 RAM AccessKey，请先在云账号管理中配置`)
  }
  return {
    accessKeyId: decryptAssetSecret(account.apiAccessKeyIdEnc),
    accessKeySecret: decryptAssetSecret(account.apiAccessKeySecEnc)
  }
}

async function resolveManagedDomain(domainId: number, forWrite: boolean, db: typeof prisma = prisma) {
  const domain = await db.assetDomain.findUnique({
    where: { id: domainId },
    include: {
      project: { select: { id: true, name: true } },
      domainProjects: domainProjectsInclude,
      cloudAccount: true
    }
  })
  if (!domain) fail(404, '域名记录不存在')
  if (!domain.cloudAccount) {
    fail(422, `域名 ${domain.domainName} 为手工登记项，未绑定阿里云主体账号，无法在线操作解析`)
  }
  if (!domain.cloudAccount.apiEnabled) {
    fail(422, `主体「${domain.cloudAccount.entityName}」未启用阿里云 OpenAPI，请先由管理员启用`)
  }
  if (domain.source === 'MANUAL' || domain.source === 'DOMAIN_ONLY') {
    fail(422, `域名 ${domain.domainName} 当前仅登记/仅注册，尚未托管在主体「${domain.cloudAccount.entityName}」的阿里云云解析中`)
  }
  if (domain.syncStatus === 'REMOVED') {
    fail(422, `域名 ${domain.domainName} 上次同步时已从该主体阿里云移除，请先重新同步确认归属`)
  }
  if (forWrite) {
    if (domain.cloudAccount.apiDnsReadOnly) {
      fail(403, `主体「${domain.cloudAccount.entityName}」已开启 DNS 只读保护锁，如需修改请先由管理员解锁`)
    }
    if (domain.isReadOnly) {
      fail(403, `域名 ${domain.domainName} 已开启单域名只读保护锁，如需修改请先由管理员解锁`)
    }
  }
  const creds = extractAccountCreds(domain.cloudAccount)
  return { domain, cloudAccount: domain.cloudAccount, creds }
}

async function syncSingleAccount(account: {
  id: number
  provider: string
  entityName: string
  apiEnabled: boolean
  apiAccessKeyIdEnc: string | null
  apiAccessKeySecEnc: string | null
}): Promise<AliyunSyncAccountResultDTO> {
  const warnings: string[] = []
  let creds: AliyunCredentials
  try {
    creds = extractAccountCreds(account)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '凭据读取失败'
    await prisma.assetCloudAccount.update({
      where: { id: account.id },
      data: { apiLastSyncAt: new Date(), apiLastSyncStatus: 'FAILED', apiLastSyncError: msg }
    })
    return {
      cloudAccountId: account.id,
      entityName: account.entityName,
      ok: false,
      alidnsCount: 0,
      domainCount: 0,
      created: 0,
      updated: 0,
      removed: 0,
      warnings,
      error: msg
    }
  }

  const [alidnsRes, regRes] = await Promise.allSettled([
    listAlidnsDomains(creds),
    listRegisteredDomains(creds)
  ])

  const alidnsItems = alidnsRes.status === 'fulfilled' ? alidnsRes.value : null
  const regItems = regRes.status === 'fulfilled' ? regRes.value : null

  if (!alidnsItems && !regItems) {
    const alidnsErr = alidnsRes.status === 'rejected' ? (alidnsRes.reason as Error)?.message : ''
    const regErr = regRes.status === 'rejected' ? (regRes.reason as Error)?.message : ''
    const errorMsg = alidnsErr || regErr || '同步阿里云域名失败'
    await prisma.assetCloudAccount.update({
      where: { id: account.id },
      data: { apiLastSyncAt: new Date(), apiLastSyncStatus: 'FAILED', apiLastSyncError: errorMsg }
    })
    return {
      cloudAccountId: account.id,
      entityName: account.entityName,
      ok: false,
      alidnsCount: 0,
      domainCount: 0,
      created: 0,
      updated: 0,
      removed: 0,
      warnings,
      error: errorMsg
    }
  }

  if (!alidnsItems && alidnsRes.status === 'rejected') {
    warnings.push(`云解析 Alidns 拉取失败：${(alidnsRes.reason as Error)?.message || '无权限'}`)
  }
  if (!regItems && regRes.status === 'rejected') {
    warnings.push(`域名注册列表未同步（不影响解析管理）：${(regRes.reason as Error)?.message || '无权限'}`)
  }

  const alidnsMap = new Map((alidnsItems ?? []).map((d) => [d.domainName.toLowerCase(), d]))
  const regMap = new Map((regItems ?? []).map((d) => [d.domainName.toLowerCase(), d]))
  const allDomainNames = new Set<string>([...alidnsMap.keys(), ...regMap.keys()])

  const now = new Date()
  let created = 0
  let updated = 0
  let removed = 0

  await prisma.$transaction(async (tx) => {
    const existingRows = await tx.assetDomain.findMany({
      where: { cloudAccountId: account.id }
    })
    const existingMap = new Map(existingRows.map((r) => [r.domainName.toLowerCase(), r]))

    for (const domainName of allDomainNames) {
      const dns = alidnsMap.get(domainName)
      const reg = regMap.get(domainName)
      const exist = existingMap.get(domainName)

      const source: 'BOTH' | 'ALIDNS_ONLY' | 'DOMAIN_ONLY' =
        dns && reg
          ? 'BOTH'
          : dns
            ? exist?.source === 'BOTH' && !regItems
              ? 'BOTH'
              : 'ALIDNS_ONLY'
            : exist?.source === 'BOTH' && !alidnsItems
              ? 'BOTH'
              : 'DOMAIN_ONLY'

      const payload = {
        provider: '阿里云',
        punycode: dns?.punycode ?? exist?.punycode ?? null,
        source,
        syncStatus: 'ACTIVE' as const,
        alidnsDomainId: dns?.domainId ?? exist?.alidnsDomainId ?? null,
        domainInstanceId: reg?.instanceId ?? exist?.domainInstanceId ?? null,
        dnsServersJson: dns ? JSON.stringify(dns.dnsServers) : (exist?.dnsServersJson ?? null),
        recordCount: dns ? dns.recordCount : (exist?.recordCount ?? 0),
        versionCode: dns?.versionCode ?? exist?.versionCode ?? null,
        registerAt: reg?.registerAt ? new Date(reg.registerAt) : (exist?.registerAt ?? null),
        expireAt: reg?.expireAt ? new Date(reg.expireAt) : (exist?.expireAt ?? null),
        domainStatus: reg?.domainStatus ?? exist?.domainStatus ?? null,
        remark: exist?.remark ? exist.remark : (dns?.remark ?? reg?.remark ?? null),
        lastSyncedAt: now
      }

      if (exist) {
        await tx.assetDomain.update({ where: { id: exist.id }, data: payload })
        updated++
      } else {
        await tx.assetDomain.create({
          data: {
            cloudAccountId: account.id,
            domainName,
            ...payload
          }
        })
        created++
      }
    }

    // Only soft-mark REMOVED when the corresponding API succeeded cleanly
    for (const exist of existingRows) {
      if (exist.source === 'MANUAL' || exist.syncStatus === 'REMOVED') continue
      const key = exist.domainName.toLowerCase()
      if (allDomainNames.has(key)) continue
      const canConfirmRemoved =
        (exist.source === 'ALIDNS_ONLY' && Boolean(alidnsItems)) ||
        (exist.source === 'DOMAIN_ONLY' && Boolean(regItems)) ||
        (exist.source === 'BOTH' && Boolean(alidnsItems) && Boolean(regItems))
      if (canConfirmRemoved) {
        await tx.assetDomain.update({
          where: { id: exist.id },
          data: { syncStatus: 'REMOVED', lastSyncedAt: now }
        })
        removed++
      }
    }

    await tx.assetCloudAccount.update({
      where: { id: account.id },
      data: {
        apiLastSyncAt: now,
        apiLastSyncStatus: 'SUCCESS',
        apiLastSyncError: warnings.length ? warnings.join('；') : null
      }
    })
  })

  return {
    cloudAccountId: account.id,
    entityName: account.entityName,
    ok: true,
    alidnsCount: alidnsItems?.length ?? 0,
    domainCount: regItems?.length ?? 0,
    created,
    updated,
    removed,
    warnings,
    error: null
  }
}

async function getMultiAccountDomainSet(db: typeof prisma = prisma): Promise<Set<string>> {
  const rows = await db.assetDomain.findMany({
    where: { syncStatus: 'ACTIVE' },
    select: { domainName: true }
  })
  const counts = new Map<string, number>()
  for (const r of rows) {
    const key = r.domainName.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k))
}

function summarizeRecordSnapshot(r: Pick<AlidnsRecordItem, 'rr' | 'type' | 'value' | 'ttl' | 'line' | 'priority' | 'status' | 'remark'>) {
  return {
    rr: r.rr,
    type: r.type,
    value: r.value,
    ttl: r.ttl,
    line: r.line,
    priority: r.priority,
    status: r.status,
    remark: r.remark
  }
}

export function registerDomainRoutes(app: FastifyInstance, db: typeof prisma = prisma) {
  const canViewDomain = { preHandler: [app.requirePermission('asset:domain:view')] }
  const canManageDomain = { preHandler: [app.requirePermission('asset:domain:manage')] }
  const canManageDns = { preHandler: [app.requirePermission('asset:dns:manage')] }
  const canManageCloud = { preHandler: [app.requirePermission('asset:cloud_account:manage')] }

  // 1) 阿里云最小权限 RAM 策略模板
  app.get('/cloud-accounts/aliyun-policy', canManageCloud, async () => ({
    policyJson: ALIYUN_MIN_RAM_POLICY_JSON
  }))

  // 2) 配置云账号阿里云 OpenAPI 凭据与主体级只读锁
  app.patch('/cloud-accounts/:id/api-config', canManageCloud, async (req) => {
    const id = idParam(req.params)
    const input = apiConfigSchema.parse(req.body)
    return prisma.$transaction(async (tx) => {
      const account = await tx.assetCloudAccount.findUniqueOrThrow({ where: { id } })
      if (input.apiEnabled && account.provider !== '阿里云') {
        fail(400, `当前云账号为 ${account.provider}，目前仅支持阿里云接入域名与解析 OpenAPI`)
      }

      let apiAccessKeyIdEnc = account.apiAccessKeyIdEnc
      let apiAccessKeyIdMask = account.apiAccessKeyIdMask
      let apiAccessKeySecEnc = account.apiAccessKeySecEnc
      let apiAccessKeySecMask = account.apiAccessKeySecMask

      if (input.clearApiKey) {
        apiAccessKeyIdEnc = null
        apiAccessKeyIdMask = null
        apiAccessKeySecEnc = null
        apiAccessKeySecMask = null
      } else {
        if (input.apiAccessKeyId) {
          apiAccessKeyIdEnc = encryptAssetSecret(input.apiAccessKeyId)
          apiAccessKeyIdMask = maskAccessKeyId(input.apiAccessKeyId)
        }
        if (input.apiAccessKeySecret) {
          apiAccessKeySecEnc = encryptAssetSecret(input.apiAccessKeySecret)
          apiAccessKeySecMask = maskAssetSecret(input.apiAccessKeySecret)
        }
      }

      if (input.apiEnabled && (!apiAccessKeyIdEnc || !apiAccessKeySecEnc)) {
        fail(400, '启用阿里云 OpenAPI 前请同时填写 RAM AccessKey ID 和 AccessKey Secret')
      }

      const updated = await tx.assetCloudAccount.update({
        where: { id },
        data: {
          apiEnabled: input.clearApiKey ? false : input.apiEnabled,
          apiAccessKeyIdEnc,
          apiAccessKeyIdMask,
          apiAccessKeySecEnc,
          apiAccessKeySecMask,
          apiDnsReadOnly: input.apiDnsReadOnly ?? account.apiDnsReadOnly,
          ...(input.clearApiKey
            ? { apiLastSyncAt: null, apiLastSyncStatus: null, apiLastSyncError: null }
            : {})
        }
      })

      const detailParts = [
        `启用API=${updated.apiEnabled ? '是' : '否'}`,
        `主体只读锁=${updated.apiDnsReadOnly ? '锁定' : '允许修改'}`
      ]
      if (input.clearApiKey) detailParts.push('已清空 AccessKey')
      else if (input.apiAccessKeyId || input.apiAccessKeySecret) detailParts.push('已更新 AccessKey')

      await recordAssetAudit(
        tx,
        req.user.id,
        'CLOUD_ACCOUNT',
        id,
        account.entityName,
        'CONFIG_API',
        detailParts.join('；')
      )

      return { id: updated.id, apiEnabled: updated.apiEnabled, apiDnsReadOnly: updated.apiDnsReadOnly }
    })
  })

  // 3) 测试云账号阿里云 OpenAPI 连通性与 RAM 权限（仅管理员）
  app.post('/cloud-accounts/:id/test-api', canManageCloud, async (req) => {
    const id = idParam(req.params)
    const body = testApiSchema.parse(req.body ?? {})
    const account = await prisma.assetCloudAccount.findUniqueOrThrow({ where: { id } })
    if (account.provider !== '阿里云') {
      fail(400, '目前仅支持测试阿里云账号 OpenAPI 连通性')
    }

    const accessKeyId =
      body.accessKeyId || (account.apiAccessKeyIdEnc ? decryptAssetSecret(account.apiAccessKeyIdEnc) : '')
    const accessKeySecret =
      body.accessKeySecret ||
      (account.apiAccessKeySecEnc ? decryptAssetSecret(account.apiAccessKeySecEnc) : '')

    if (!accessKeyId || !accessKeySecret) {
      fail(400, '请填写完整的 AccessKey ID 与 AccessKey Secret 后再测试连通性')
    }

    return testAliyunCredentials({ accessKeyId, accessKeySecret })
  })

  // 4) 获取域名所属主体摘要列表（全员可用，严格不含登录账号与密钥）
  app.get('/domains/accounts', canViewDomain, async () => {
    const accounts = await prisma.assetCloudAccount.findMany({
      where: { provider: '阿里云' },
      select: {
        id: true,
        entityName: true,
        provider: true,
        apiEnabled: true,
        apiDnsReadOnly: true,
        apiLastSyncAt: true,
        apiLastSyncStatus: true,
        _count: { select: { domains: true } }
      },
      orderBy: [{ apiEnabled: 'desc' }, { id: 'asc' }]
    })
    const manualCount = await prisma.assetDomain.count({ where: { cloudAccountId: null } })
    const items: AssetDomainAccountSummaryDTO[] = accounts.map((a) => ({
      id: a.id,
      entityName: a.entityName,
      provider: a.provider,
      apiEnabled: a.apiEnabled,
      apiDnsReadOnly: a.apiDnsReadOnly,
      apiLastSyncAt: a.apiLastSyncAt ? a.apiLastSyncAt.toISOString() : null,
      apiLastSyncStatus: a.apiLastSyncStatus,
      domainCount: a._count.domains
    }))
    return { items, manualCount }
  })

  // 5) 域名列表（全员可用）
  app.get('/domains', canViewDomain, async (req) => {
    const q = z
      .object({
        keyword: keywordSchema,
        cloudAccountId: z.union([z.literal('MANUAL'), z.coerce.number().int().positive()]).optional(),
        projectId: idQuery,
        source: z.enum(ASSET_DOMAIN_SOURCE_LIST).optional(),
        syncStatus: z.enum(ASSET_DOMAIN_SYNC_STATUS_LIST).optional(),
        onlyWarning: z.enum(['true', 'false']).optional()
      })
      .parse(req.query)

    const andConditions: Prisma.AssetDomainWhereInput[] = []
    if (q.projectId) {
      andConditions.push({
        OR: [
          { domainProjects: { some: { projectId: q.projectId } } },
          { AND: [{ domainProjects: { none: {} } }, { projectId: q.projectId }] }
        ]
      })
    }
    if (q.keyword) {
      andConditions.push({
        OR: [
          { domainName: { contains: q.keyword } },
          { remark: { contains: q.keyword } },
          { cloudAccount: { entityName: { contains: q.keyword } } },
          { domainProjects: { some: { project: { name: { contains: q.keyword } } } } },
          { project: { name: { contains: q.keyword } } }
        ]
      })
    }

    const [rows, multiSet] = await Promise.all([
      db.assetDomain.findMany({
        where: {
          cloudAccountId:
            q.cloudAccountId === 'MANUAL' ? null : typeof q.cloudAccountId === 'number' ? q.cloudAccountId : undefined,
          source: q.source,
          syncStatus: q.syncStatus,
          ...(andConditions.length > 0 ? { AND: andConditions } : {})
        },
        include: domainInclude,
        orderBy: [{ syncStatus: 'asc' }, { expireAt: 'asc' }, { domainName: 'asc' }]
      }),
      getMultiAccountDomainSet(db)
    ])

    const urgencyRank: Record<string, number> = {
      EXPIRED: 0,
      URGENT: 1,
      WARNING: 2,
      EXPIRING: 2,
      NORMAL: 3,
      NONE: 4
    }

    const items = rows
      .map((r) => domainDTO(r, multiSet))
      .filter((r) => q.onlyWarning !== 'true' || isWarning(r.expireUrgency))
      .sort((a, b) => {
        if (a.syncStatus !== b.syncStatus) return a.syncStatus === 'ACTIVE' ? -1 : 1
        const ua = urgencyRank[a.expireUrgency] ?? 4
        const ub = urgencyRank[b.expireUrgency] ?? 4
        if (ua !== ub) return ua - ub
        if (a.daysToExpire != null && b.daysToExpire != null && a.daysToExpire !== b.daysToExpire) {
          return a.daysToExpire - b.daysToExpire
        }
        return a.domainName.localeCompare(b.domainName)
      })

    return { items }
  })

  // 6) 手工新增域名（仅管理员）
  app.post('/domains', canManageDomain, async (req) => {
    const p = manualDomainCreateSchema.parse(req.body)
    return db.$transaction(async (tx) => {
      if (p.cloudAccountId) {
        const exist = await tx.assetDomain.findUnique({
          where: { cloudAccountId_domainName: { cloudAccountId: p.cloudAccountId, domainName: p.domainName } }
        })
        if (exist) fail(409, `该主体下已存在域名 ${p.domainName}`)
      } else {
        const exist = await tx.assetDomain.findFirst({
          where: { cloudAccountId: null, domainName: p.domainName }
        })
        if (exist) fail(409, `手工登记列表中已存在域名 ${p.domainName}`)
      }

      const projectIds = resolveDomainProjectIdsInput(p) ?? []
      const projects = await validateDomainProjects(tx, projectIds)

      const row = await tx.assetDomain.create({
        data: {
          domainName: p.domainName,
          cloudAccountId: p.cloudAccountId ?? null,
          projectId: projects[0]?.id ?? null,
          expireAt: p.expireAt ? new Date(p.expireAt) : null,
          isReadOnly: p.isReadOnly,
          remark: p.remark ?? null,
          source: 'MANUAL',
          syncStatus: 'ACTIVE',
          provider: '阿里云',
          ...(projects.length > 0
            ? { domainProjects: { create: projects.map((proj) => ({ projectId: proj.id })) } }
            : {})
        }
      })
      const detail =
        projects.length > 0
          ? `手工登记域名；关联项目：${projects.map((proj) => proj.name).join('、')}`
          : '手工登记域名'
      await recordAssetAudit(tx, req.user.id, 'DOMAIN', row.id, row.domainName, 'CREATE', detail)
      return { id: row.id }
    })
  })

  // 7) 编辑域名本地业务属性与单域名只读锁（仅管理员）
  app.patch('/domains/:id', canManageDomain, async (req) => {
    const id = idParam(req.params)
    const p = domainPatchSchema.parse(req.body)
    return db.$transaction(async (tx) => {
      const existing = await tx.assetDomain.findUniqueOrThrow({
        where: { id },
        include: { domainProjects: { select: { projectId: true } } }
      })
      const data: Prisma.AssetDomainUpdateInput = {}
      const nextProjectIds = resolveDomainProjectIdsInput(p)
      let projectAuditNote: string | null = null

      if (nextProjectIds !== undefined) {
        const nextProjects = await validateDomainProjects(tx, nextProjectIds)
        const prevIds =
          existing.domainProjects.length > 0
            ? existing.domainProjects.map((dp) => dp.projectId)
            : existing.projectId
              ? [existing.projectId]
              : []
        const primaryId = nextProjects[0]?.id ?? null
        data.project = primaryId ? { connect: { id: primaryId } } : { disconnect: true }
        data.domainProjects = {
          deleteMany: {},
          create: nextProjects.map((proj) => ({ projectId: proj.id }))
        }
        if (!sameIdSet(prevIds, nextProjects.map((proj) => proj.id))) {
          projectAuditNote =
            nextProjects.length > 0
              ? `更新关联项目：${nextProjects.map((proj) => proj.name).join('、')}`
              : '清空关联项目'
        }
      }

      if (p.remark !== undefined) data.remark = p.remark
      if (p.isReadOnly !== undefined) data.isReadOnly = p.isReadOnly
      if (p.expireAt !== undefined) data.expireAt = p.expireAt ? new Date(p.expireAt) : null
      if (p.cloudAccountId !== undefined && existing.source === 'MANUAL') {
        data.cloudAccount = p.cloudAccountId ? { connect: { id: p.cloudAccountId } } : { disconnect: true }
      }

      const row = await tx.assetDomain.update({ where: { id }, data })
      const notes: string[] = []
      if (p.isReadOnly !== undefined && p.isReadOnly !== existing.isReadOnly) {
        notes.push(`单域名只读锁：${p.isReadOnly ? '已开启' : '已解除'}`)
      }
      if (projectAuditNote) {
        notes.push(projectAuditNote)
      }
      if (p.expireAt !== undefined) {
        notes.push(`到期时间=${p.expireAt || '清空'}`)
      }
      await recordAssetAudit(
        tx,
        req.user.id,
        'DOMAIN',
        id,
        row.domainName,
        'UPDATE',
        notes.join('；') || undefined
      )
      return { id: row.id }
    })
  })

  // 8) 删除域名台账记录（仅管理员，仅删本地台账，不影响阿里云）
  app.delete('/domains/:id', canManageDomain, async (req) => {
    const id = idParam(req.params)
    await db.$transaction(async (tx) => {
      const row = await tx.assetDomain.delete({ where: { id } })
      await recordAssetAudit(
        tx,
        req.user.id,
        'DOMAIN',
        id,
        row.domainName,
        'DELETE',
        '移除本地域名台账记录（不影响阿里云端）'
      )
    })
    return { id }
  })

  // 9) 同步阿里云域名列表（全主体或指定主体，仅管理员）
  app.post('/domains/sync', canManageDomain, async (req) => {
    const body = z.object({ cloudAccountId: z.coerce.number().int().positive().optional() }).parse(req.body ?? {})

    const accounts = await prisma.assetCloudAccount.findMany({
      where: body.cloudAccountId
        ? { id: body.cloudAccountId }
        : { provider: '阿里云', apiEnabled: true },
      orderBy: { id: 'asc' }
    })

    if (accounts.length === 0) {
      fail(
        400,
        body.cloudAccountId
          ? '指定的云账号不存在'
          : '暂无已启用阿里云 OpenAPI 的主体账号，请先在「云账号」页配置至少一个阿里云 RAM AccessKey'
      )
    }

    if (body.cloudAccountId && !accounts[0].apiEnabled) {
      fail(400, `主体「${accounts[0].entityName}」尚未启用阿里云 OpenAPI`)
    }

    const results = await Promise.all(accounts.map((acc) => syncSingleAccount(acc)))

    const summary: AliyunSyncSummaryDTO = {
      totalAccounts: results.length,
      succeededAccounts: results.filter((r) => r.ok).length,
      failedAccounts: results.filter((r) => !r.ok).length,
      created: results.reduce((sum, r) => sum + r.created, 0),
      updated: results.reduce((sum, r) => sum + r.updated, 0),
      removed: results.reduce((sum, r) => sum + r.removed, 0),
      accounts: results
    }

    await recordAssetAudit(
      prisma,
      req.user.id,
      'DOMAIN',
      body.cloudAccountId ?? null,
      body.cloudAccountId ? accounts[0].entityName : `全部阿里云主体（${results.length} 个）`,
      'SYNC',
      `成功 ${summary.succeededAccounts}/${summary.totalAccounts} 个主体；新增 ${summary.created}、更新 ${summary.updated}、云端移除 ${summary.removed}`
    )

    return summary
  })

  // 10) 公网 NS 归属实时校验（全员可用）
  app.post('/domains/:id/check-ns', canViewDomain, async (req) => {
    const id = idParam(req.params)
    const domain = await prisma.assetDomain.findUniqueOrThrow({ where: { id } })
    const expectedNs = parseDnsServers(domain.dnsServersJson)
    return checkDomainNs(domain.domainName, domain.punycode, expectedNs)
  })

  // 11) 单条解析记录公网生效探活（全员可用）
  app.post('/domains/:id/probe-record', canViewDomain, async (req) => {
    const id = idParam(req.params)
    const input = probeRecordSchema.parse(req.body)
    const domain = await prisma.assetDomain.findUniqueOrThrow({ where: { id } })
    return probeDnsRecord({
      domainName: domain.domainName,
      punycode: domain.punycode,
      rr: input.rr,
      type: input.type,
      expectedValue: input.value,
      priority: input.priority
    })
  })

  // 12) 实时查询某域名的阿里云解析记录（全员可用，自动联动服务器 IP）
  app.get('/domains/:id/records', canViewDomain, async (req) => {
    const id = idParam(req.params)
    const q = z
      .object({
        keyword: keywordSchema,
        type: z.enum(DNS_RECORD_TYPE_LIST).optional(),
        status: z.enum(['ENABLE', 'DISABLE']).optional(),
        page: z.coerce.number().int().positive().default(1),
        pageSize: z.coerce.number().int().min(1).max(500).default(100)
      })
      .parse(req.query)

    const { domain, creds } = await resolveManagedDomain(id, false)

    const [recordsRes, servers, multiSet] = await Promise.all([
      listAlidnsRecords(creds, {
        domainName: domain.domainName,
        keyword: q.keyword,
        type: q.type,
        status: q.status,
        page: q.page,
        pageSize: q.pageSize
      }),
      prisma.assetServer.findMany({
        select: { id: true, name: true, ip: true, env: true, purpose: true }
      }),
      getMultiAccountDomainSet()
    ])

    const serverByIp = new Map(servers.map((s) => [s.ip.trim(), s]))
    const items: DnsRecordDTO[] = recordsRes.items.map((r) => ({
      ...r,
      fullDomain: buildFullDomain(r.rr, domain.domainName),
      matchedServer: r.type === 'A' ? (serverByIp.get(r.value.trim()) ?? null) : null
    }))

    // Keep local recordCount fresh when fetching unfiltered list
    if (!q.keyword && !q.type && !q.status && domain.recordCount !== recordsRes.total) {
      await prisma.assetDomain
        .update({ where: { id: domain.id }, data: { recordCount: recordsRes.total } })
        .catch(() => {})
      domain.recordCount = recordsRes.total
    }

    const domainInfo = domainDTO(
      {
        ...domain,
        cloudAccount: domain.cloudAccount
          ? {
              id: domain.cloudAccount.id,
              entityName: domain.cloudAccount.entityName,
              provider: domain.cloudAccount.provider,
              apiEnabled: domain.cloudAccount.apiEnabled,
              apiDnsReadOnly: domain.cloudAccount.apiDnsReadOnly
            }
          : null
      },
      multiSet
    )

    return {
      domain: domainInfo,
      total: recordsRes.total,
      page: recordsRes.page,
      pageSize: recordsRes.pageSize,
      items
    }
  })

  // 13) 新增阿里云解析记录（全员可用，受主体/域名只读锁保护）
  app.post('/domains/:id/records', canManageDns, async (req) => {
    const id = idParam(req.params)
    const raw = dnsRecordInputSchema.parse(req.body)
    const { domain, cloudAccount, creds } = await resolveManagedDomain(id, true)

    const rr = normalizeRr(raw.rr, domain.domainName)
    validateDnsValue(raw.type, raw.value, raw.priority)

    const { recordId, remarkWarning } = await addAlidnsRecord(creds, {
      domainName: domain.domainName,
      rr,
      type: raw.type,
      value: raw.value,
      ttl: raw.ttl,
      line: raw.line,
      priority: raw.type === 'MX' ? (raw.priority ?? 10) : null,
      remark: raw.remark
    })

    await prisma.assetDomain
      .update({ where: { id: domain.id }, data: { recordCount: { increment: 1 } } })
      .catch(() => {})

    const fullDomain = buildFullDomain(rr, domain.domainName)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'DNS_RECORD',
      domain.id,
      `${fullDomain} [${cloudAccount.entityName}]`,
      'DNS_CREATE',
      JSON.stringify({
        subject: cloudAccount.entityName,
        domain: domain.domainName,
        recordId,
        after: {
          rr,
          type: raw.type,
          value: raw.value,
          ttl: raw.ttl,
          line: raw.line,
          priority: raw.type === 'MX' ? (raw.priority ?? 10) : null,
          remark: raw.remark ?? null
        }
      })
    )

    return { recordId, remarkWarning }
  })

  // 14) 修改阿里云解析记录（全员可用，先查旧值并校验归属当前域名）
  app.patch('/domains/:id/records/:recordId', canManageDns, async (req) => {
    const id = idParam(req.params)
    const { recordId } = z.object({ recordId: z.string().trim().min(1).max(64) }).parse(req.params)
    const raw = dnsRecordInputSchema.parse(req.body)
    const { domain, cloudAccount, creds } = await resolveManagedDomain(id, true)

    const rr = normalizeRr(raw.rr, domain.domainName)
    validateDnsValue(raw.type, raw.value, raw.priority)

    const existing = await getAlidnsRecordInfo(creds, recordId)
    if (existing.domainName && existing.domainName !== domain.domainName.toLowerCase()) {
      fail(403, '该解析记录不属于当前域名，已阻止跨域名修改')
    }

    const nextPriority = raw.type === 'MX' ? (raw.priority ?? 10) : null
    const coreUnchanged =
      existing.rr === rr &&
      existing.type === raw.type &&
      existing.value === raw.value &&
      existing.ttl === raw.ttl &&
      existing.line === raw.line &&
      (raw.type !== 'MX' || existing.priority === nextPriority)

    const nextRemark = raw.remark === undefined ? undefined : (raw.remark ?? '').trim()
    const remarkUnchanged = nextRemark === undefined || (existing.remark ?? '') === nextRemark

    if (coreUnchanged && remarkUnchanged) {
      return { recordId, unchanged: true }
    }

    const { remarkWarning } = await updateAlidnsRecord(creds, {
      recordId,
      rr,
      type: raw.type,
      value: raw.value,
      ttl: raw.ttl,
      line: raw.line,
      priority: nextPriority,
      remark: remarkUnchanged ? undefined : nextRemark,
      skipCoreUpdate: coreUnchanged
    })

    const fullDomain = buildFullDomain(rr, domain.domainName)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'DNS_RECORD',
      domain.id,
      `${fullDomain} [${cloudAccount.entityName}]`,
      'DNS_UPDATE',
      JSON.stringify({
        subject: cloudAccount.entityName,
        domain: domain.domainName,
        recordId,
        before: summarizeRecordSnapshot(existing),
        after: {
          rr,
          type: raw.type,
          value: raw.value,
          ttl: raw.ttl,
          line: raw.line,
          priority: nextPriority,
          status: existing.status,
          remark: nextRemark === undefined ? existing.remark : nextRemark || null
        }
      })
    )

    return { recordId, remarkWarning }
  })

  // 15) 启用 / 暂停解析记录（全员可用，受只读锁保护）
  app.patch('/domains/:id/records/:recordId/status', canManageDns, async (req) => {
    const id = idParam(req.params)
    const { recordId } = z.object({ recordId: z.string().trim().min(1).max(64) }).parse(req.params)
    const { status } = dnsStatusSchema.parse(req.body)
    const { domain, cloudAccount, creds } = await resolveManagedDomain(id, true)

    const existing = await getAlidnsRecordInfo(creds, recordId)
    if (existing.domainName && existing.domainName !== domain.domainName.toLowerCase()) {
      fail(403, '该解析记录不属于当前域名，已阻止跨域名操作')
    }

    await setAlidnsRecordStatus(creds, recordId, status)

    const fullDomain = buildFullDomain(existing.rr, domain.domainName)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'DNS_RECORD',
      domain.id,
      `${fullDomain} [${cloudAccount.entityName}]`,
      status === 'ENABLE' ? 'DNS_ENABLE' : 'DNS_DISABLE',
      JSON.stringify({
        subject: cloudAccount.entityName,
        domain: domain.domainName,
        recordId,
        before: summarizeRecordSnapshot(existing),
        after: { ...summarizeRecordSnapshot(existing), status }
      })
    )

    return { recordId, status }
  })

  // 16) 删除阿里云解析记录（全员可用，受只读锁保护）
  app.delete('/domains/:id/records/:recordId', canManageDns, async (req) => {
    const id = idParam(req.params)
    const { recordId } = z.object({ recordId: z.string().trim().min(1).max(64) }).parse(req.params)
    const { domain, cloudAccount, creds } = await resolveManagedDomain(id, true)

    const existing = await getAlidnsRecordInfo(creds, recordId)
    if (existing.domainName && existing.domainName !== domain.domainName.toLowerCase()) {
      fail(403, '该解析记录不属于当前域名，已阻止跨域名删除')
    }

    await deleteAlidnsRecord(creds, recordId)

    await prisma.assetDomain
      .update({
        where: { id: domain.id },
        data: { recordCount: Math.max(0, domain.recordCount - 1) }
      })
      .catch(() => {})

    const fullDomain = buildFullDomain(existing.rr, domain.domainName)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'DNS_RECORD',
      domain.id,
      `${fullDomain} [${cloudAccount.entityName}]`,
      'DNS_DELETE',
      JSON.stringify({
        subject: cloudAccount.entityName,
        domain: domain.domainName,
        recordId,
        before: summarizeRecordSnapshot(existing)
      })
    )

    return { recordId }
  })
}

export { AliyunApiError }
