import dayjs from 'dayjs'
import type {
  AssetAuditTargetType,
  AssetDomain,
  AssetMiniProgram,
  AssetServer,
  Prisma
} from '@prisma/client'
import type { AssetDomainDTO, AssetUrgency, RedisHostDTO } from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'

export const project = { select: { id: true, name: true } } as const
export const serverInclude = {
  project,
  cloudAccount: { select: { id: true, account: true, entityName: true } },
  _count: { select: { services: true } }
} as const
export const serviceInclude = {
  project,
  server: { select: { id: true, name: true, ip: true, purpose: true } }
} as const
export const cloudInclude = { _count: { select: { servers: true, domains: true } } } as const
export const domainProjectsInclude = {
  select: { project },
  orderBy: [{ project: { sortOrder: 'asc' } }, { projectId: 'asc' }] as Prisma.AssetDomainProjectOrderByWithRelationInput[]
}
export const domainInclude = {
  project,
  domainProjects: domainProjectsInclude,
  cloudAccount: {
    select: {
      id: true,
      entityName: true,
      provider: true,
      apiEnabled: true,
      apiDnsReadOnly: true
    }
  }
} satisfies Prisma.AssetDomainInclude
export const iso = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null
function days(date: Date | null) {
  return date ? dayjs(iso(date)).diff(dayjs().startOf('day'), 'day') : null
}
export function serverExpiry(row: Pick<AssetServer, 'expireAt' | 'status'>) {
  const daysToExpire = row.status === 'DEPRECATED' ? null : days(row.expireAt)
  let expireUrgency: AssetUrgency = 'NONE'
  if (daysToExpire !== null) {
    expireUrgency =
      daysToExpire < 0 ? 'EXPIRED' : daysToExpire <= 30 ? 'URGENT' : daysToExpire <= 60 ? 'WARNING' : 'NORMAL'
  }
  return { daysToExpire, expireUrgency }
}
export function miniExpiry(row: Pick<AssetMiniProgram, 'annualReviewDate'>) {
  const daysToReview = days(row.annualReviewDate)
  const reviewUrgency: AssetUrgency =
    daysToReview === null ? 'NONE' : daysToReview < 0 ? 'EXPIRED' : daysToReview <= 30 ? 'EXPIRING' : 'NORMAL'
  return { daysToReview, reviewUrgency }
}
export function domainExpiry(row: Pick<AssetDomain, 'expireAt' | 'syncStatus'>) {
  const daysToExpire = row.syncStatus === 'REMOVED' ? null : days(row.expireAt)
  let expireUrgency: AssetUrgency = 'NONE'
  if (daysToExpire !== null) {
    expireUrgency =
      daysToExpire < 0 ? 'EXPIRED' : daysToExpire <= 30 ? 'URGENT' : daysToExpire <= 60 ? 'WARNING' : 'NORMAL'
  }
  return { daysToExpire, expireUrgency }
}
export function parseDnsServers(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : []
  } catch {
    return []
  }
}
export function domainDTO(
  row: Prisma.AssetDomainGetPayload<{ include: typeof domainInclude }>,
  multiDomainSet: Set<string> = new Set()
): AssetDomainDTO {
  const { dnsServersJson, domainProjects, ...rest } = row
  const projects =
    domainProjects.length > 0
      ? domainProjects.map((dp) => dp.project)
      : row.project
        ? [row.project]
        : []
  const projectIds = projects.map((p) => p.id)
  const primaryProject = projects[0] ?? null
  const effectiveReadOnly = Boolean(row.isReadOnly || row.cloudAccount?.apiDnsReadOnly)
  const canManageRecords = Boolean(
    row.cloudAccountId &&
      row.cloudAccount?.apiEnabled &&
      row.syncStatus === 'ACTIVE' &&
      (row.source === 'BOTH' || row.source === 'ALIDNS_ONLY')
  )
  return {
    ...rest,
    projectId: primaryProject?.id ?? null,
    project: primaryProject,
    projectIds,
    projects,
    dnsServers: parseDnsServers(dnsServersJson),
    registerAt: iso(row.registerAt),
    expireAt: iso(row.expireAt),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    effectiveReadOnly,
    canManageRecords,
    isMultiAccount: multiDomainSet.has(row.domainName.toLowerCase()),
    ...domainExpiry(row)
  }
}
export const isWarning = (urgency: AssetUrgency) =>
  ['EXPIRED', 'URGENT', 'WARNING', 'EXPIRING'].includes(urgency)
export function serverDTO(
  row: Prisma.AssetServerGetPayload<{ include: typeof serverInclude }>,
  admin: boolean
) {
  const { sshPasswordEncrypted, panelPasswordEncrypted, cloudAccount, _count, ...data } = row
  return {
    ...data,
    ...serverExpiry(row),
    expireAt: iso(row.expireAt),
    cloudAccount: admin ? cloudAccount : null,
    hasSshPassword: !!sshPasswordEncrypted,
    hasPanelPassword: !!panelPasswordEncrypted,
    serviceCount: _count.services
  }
}
export function miniDTO<T extends AssetMiniProgram>(row: T) {
  const { appSecretEncrypted, ...data } = row
  return {
    ...data,
    ...miniExpiry(row),
    annualReviewDate: iso(row.annualReviewDate),
    hasAppSecret: !!appSecretEncrypted
  }
}
export function cloudDTO(row: Prisma.AssetCloudAccountGetPayload<{ include: typeof cloudInclude }>) {
  const { passwordEncrypted, apiAccessKeyIdEnc, apiAccessKeySecEnc, _count, ...data } = row
  return {
    ...data,
    apiLastSyncAt: row.apiLastSyncAt ? row.apiLastSyncAt.toISOString() : null,
    hasPassword: !!passwordEncrypted,
    hasApiKey: Boolean(apiAccessKeyIdEnc && apiAccessKeySecEnc),
    serverCount: _count.servers,
    domainCount: _count.domains
  }
}
export async function recordAssetAudit(
  db: Prisma.TransactionClient,
  operatorId: number,
  targetType: AssetAuditTargetType,
  targetId: number | null,
  targetLabel: string,
  action: string,
  detail?: string
) {
  await db.assetAuditLog.create({ data: { operatorId, targetType, targetId, targetLabel, action, detail } })
}
export async function redisMap(): Promise<RedisHostDTO[]> {
  const rows = await prisma.assetService.findMany({
    where: { redisHost: { not: null }, redisDb: { not: null } },
    select: { redisHost: true, redisDb: true, id: true, hostIp: true, port: true, env: true, name: true },
    orderBy: { port: 'asc' }
  })
  const servers = await prisma.assetServer.findMany({ select: { name: true, ip: true } })
  const groups = new Map<string, Map<number, RedisHostDTO['slots'][number]['services']>>()
  for (const { redisHost, redisDb, ...service } of rows) {
    if (!redisHost || redisDb === null) continue
    const group = groups.get(redisHost) ?? new Map()
    const services = group.get(redisDb) ?? []
    services.push(service)
    group.set(redisDb, services)
    groups.set(redisHost, group)
  }
  return [...groups].map(([redisHost, group]) => {
    const numbers = new Set([...Array(16).keys(), ...group.keys()])
    const slots = [...numbers]
      .sort((a, b) => a - b)
      .map((db) => {
        const services = group.get(db) ?? []
        const status = services.length > 1 ? 'SHARED' : services.length ? 'SINGLE' : 'FREE'
        return { db, status, services } as RedisHostDTO['slots'][number]
      })
    return {
      redisHost,
      serverName: servers.find((s) => s.ip === redisHost)?.name ?? null,
      slots,
      usedDbCount: group.size,
      serviceCount: slots.reduce((n, s) => n + s.services.length, 0)
    }
  })
}
