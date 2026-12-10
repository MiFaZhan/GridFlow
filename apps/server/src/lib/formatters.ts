import dayjs from 'dayjs'
import type { Prisma } from '@prisma/client'

export function formatDateOnly(d: Date | string | null | undefined): string {
  if (!d) return ''
  return dayjs(d).format('YYYY-MM-DD')
}

export function formatYunxiaoBinding(
  b:
    | {
        orgId: string
        orgName: string | null
        yunxiaoUserId: string | null
        yunxiaoUsername: string | null
        yunxiaoName: string | null
        yunxiaoEmail: string | null
        tokenMask: string
        lastVerifiedAt: Date | null
        updatedAt: Date
      }
    | null
    | undefined
) {
  if (!b) return null
  return {
    orgId: b.orgId,
    orgName: b.orgName,
    yunxiaoUserId: b.yunxiaoUserId,
    yunxiaoUsername: b.yunxiaoUsername,
    yunxiaoName: b.yunxiaoName,
    yunxiaoEmail: b.yunxiaoEmail,
    tokenMask: b.tokenMask,
    lastVerifiedAt: b.lastVerifiedAt ? b.lastVerifiedAt.toISOString() : null,
    updatedAt: b.updatedAt.toISOString()
  }
}

export function formatUser(u: {
  id: number
  username: string
  realName: string
  role: string
  kind?: string
  isActive: boolean
  createdAt: Date
  yunxiaoBinding?: {
    orgId: string
    orgName: string | null
    yunxiaoUserId: string | null
    yunxiaoUsername: string | null
    yunxiaoName: string | null
    yunxiaoEmail: string | null
    tokenMask: string
    lastVerifiedAt: Date | null
    updatedAt: Date
  } | null
}) {
  return {
    id: u.id,
    username: u.username,
    realName: u.realName,
    role: u.role,
    kind: u.kind === 'AGENT' ? 'AGENT' : 'HUMAN',
    isActive: u.isActive,
    createdAt: u.createdAt.toISOString(),
    yunxiaoBinding: formatYunxiaoBinding(u.yunxiaoBinding)
  }
}

export const WORK_ITEM_INCLUDE = {
  project: { select: { id: true, name: true, color: true, category: true } },
  owner: { select: { id: true, realName: true, username: true } },
  sprint: { select: { id: true, name: true, status: true } }
} satisfies Prisma.WorkItemInclude

export type WorkItemWithRelations = Prisma.WorkItemGetPayload<{
  include: typeof WORK_ITEM_INCLUDE
}>

export function formatWorkItem(item: WorkItemWithRelations) {
  return {
    id: item.id,
    code: item.code,
    projectId: item.projectId,
    project: item.project,
    moduleName: item.moduleName,
    type: item.type,
    description: item.description,
    priority: item.priority,
    ownerId: item.ownerId,
    owner: item.owner,
    sprintId: item.sprintId,
    sprint: item.sprint,
    status: item.status,
    carryOverCount: item.carryOverCount,
    remark: item.remark,
    sortOrder: item.sortOrder,
    releaseVersion: item.releaseVersion,
    releasedAt: item.releasedAt ? item.releasedAt.toISOString() : null,
    createdById: item.createdById,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString()
  }
}
