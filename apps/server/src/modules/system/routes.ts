import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import type {
  LoginFailReason,
  LoginLogDTO,
  LoginLogPagedResponse,
  LoginLogSummaryDTO,
  LoginType,
  OperationLogDTO,
  OperationLogPagedResponse
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { prisma } from '../../lib/prisma.js'

const dateStr = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .optional()

const baseQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  userId: z.coerce.number().int().positive().optional(),
  keyword: z.string().trim().max(64).optional(),
  success: z.enum(['true', 'false']).optional(),
  start: dateStr,
  end: dateStr
})

const loginLogQuery = baseQuery.extend({
  loginType: z.enum(['PASSWORD', 'SESSION_RESUME']).optional()
})

const operationQuery = baseQuery.extend({
  module: z.string().trim().max(32).optional()
})

function createdAtRange(start?: string, end?: string): Prisma.DateTimeFilter | undefined {
  if (!start && !end) return undefined
  return {
    ...(start ? { gte: dayjs(start).startOf('day').toDate() } : {}),
    ...(end ? { lte: dayjs(end).endOf('day').toDate() } : {})
  }
}

function pagination(page: number, pageSize: number, total: number) {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }
}

const userSelect = { select: { username: true, realName: true } } as const

export async function systemRoutes(app: FastifyInstance) {
  app.get('/api/system/login-logs', { preHandler: [app.requirePermission('system:log:view')] }, async (request, reply) => {
    const parsed = loginLogQuery.safeParse(request.query)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '查询参数有误' })
    }
    const q = parsed.data
    const where: Prisma.LoginLogWhereInput = {
      userId: q.userId,
      loginType: q.loginType,
      success: q.success === undefined ? undefined : q.success === 'true',
      createdAt: createdAtRange(q.start, q.end),
      ...(q.keyword
        ? { OR: [{ username: { contains: q.keyword } }, { user: { realName: { contains: q.keyword } } }, { ip: { contains: q.keyword } }] }
        : {})
    }
    const [total, rows] = await Promise.all([
      prisma.loginLog.count({ where }),
      prisma.loginLog.findMany({
        where,
        include: { user: userSelect },
        orderBy: { id: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize
      })
    ])
    const items: LoginLogDTO[] = rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      username: r.username,
      realName: r.user?.realName ?? null,
      loginType: (r.loginType === 'SESSION_RESUME' ? 'SESSION_RESUME' : 'PASSWORD') as LoginType,
      success: r.success,
      failReason: (r.failReason as LoginFailReason | null) ?? null,
      ip: r.ip,
      userAgent: r.userAgent,
      createdAt: r.createdAt.toISOString()
    }))
    const res: LoginLogPagedResponse = { items, pagination: pagination(q.page, q.pageSize, total) }
    return res
  })

  app.get('/api/system/login-logs/summary', { preHandler: [app.requirePermission('system:log:view')] }, async () => {
    const todayStart = dayjs().startOf('day').toDate()
    const weekStart = dayjs().subtract(6, 'day').startOf('day').toDate()
    const [todayLoginUsers, todayOpUsers, todayFailed, weekLoginUsers, weekOpUsers, todayOps] = await Promise.all([
      prisma.loginLog.groupBy({ by: ['userId'], where: { success: true, createdAt: { gte: todayStart }, userId: { not: null } } }),
      prisma.operationLog.groupBy({ by: ['userId'], where: { createdAt: { gte: todayStart }, userId: { not: null } } }),
      prisma.loginLog.count({ where: { success: false, createdAt: { gte: todayStart } } }),
      prisma.loginLog.groupBy({ by: ['userId'], where: { success: true, createdAt: { gte: weekStart }, userId: { not: null } } }),
      prisma.operationLog.groupBy({ by: ['userId'], where: { createdAt: { gte: weekStart }, userId: { not: null } } }),
      prisma.operationLog.count({ where: { createdAt: { gte: todayStart } } })
    ])
    const todayActiveSet = new Set<number>()
    for (const r of todayLoginUsers) if (r.userId !== null) todayActiveSet.add(r.userId)
    for (const r of todayOpUsers) if (r.userId !== null) todayActiveSet.add(r.userId)
    const weekActiveSet = new Set<number>()
    for (const r of weekLoginUsers) if (r.userId !== null) weekActiveSet.add(r.userId)
    for (const r of weekOpUsers) if (r.userId !== null) weekActiveSet.add(r.userId)
    const summary: LoginLogSummaryDTO = {
      todayLoginUsers: todayActiveSet.size,
      todayFailedLogins: todayFailed,
      activeUsers7d: weekActiveSet.size,
      todayOperations: todayOps,
      retentionDays: env.LOG_RETENTION_DAYS
    }
    return summary
  })

  app.get('/api/system/operation-logs', { preHandler: [app.requirePermission('system:log:view')] }, async (request, reply) => {
    const parsed = operationQuery.safeParse(request.query)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '查询参数有误' })
    }
    const q = parsed.data
    const where: Prisma.OperationLogWhereInput = {
      userId: q.userId,
      module: q.module || undefined,
      statusCode: q.success === undefined ? undefined : q.success === 'true' ? { lt: 400 } : { gte: 400 },
      createdAt: createdAtRange(q.start, q.end),
      ...(q.keyword
        ? {
            OR: [
              { action: { contains: q.keyword } },
              { route: { contains: q.keyword } },
              { targetId: q.keyword },
              { ip: { contains: q.keyword } }
            ]
          }
        : {})
    }
    const [total, rows] = await Promise.all([
      prisma.operationLog.count({ where }),
      prisma.operationLog.findMany({
        where,
        include: { user: userSelect },
        orderBy: { id: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize
      })
    ])
    const items: OperationLogDTO[] = rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      username: r.user?.username ?? null,
      realName: r.user?.realName ?? null,
      module: r.module,
      action: r.action,
      method: r.method,
      route: r.route,
      targetId: r.targetId,
      summary: r.summary,
      statusCode: r.statusCode,
      success: r.statusCode < 400,
      durationMs: r.durationMs,
      ip: r.ip,
      userAgent: r.userAgent,
      createdAt: r.createdAt.toISOString()
    }))
    const res: OperationLogPagedResponse = { items, pagination: pagination(q.page, q.pageSize, total) }
    return res
  })
}
