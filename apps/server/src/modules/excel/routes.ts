import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import dayjs from 'dayjs'
import { z } from 'zod'
import { WORK_ITEM_STATUS_LIST } from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { resolveInitialMemberPassword } from '../../config/env.js'
import { assignDefaultMemberRole } from '../../lib/rbac.js'
import { generateUniqueWorkItemCode } from '../../lib/code-gen.js'
import { WORK_ITEM_INCLUDE } from '../../lib/formatters.js'
import { parseExcelBuffer } from './importer.js'
import { buildExcelExportBuffer, buildMarkdownReport } from './exporter.js'
import type { Prisma } from '@prisma/client'

const commitImportSchema = z.object({
  conflictStrategy: z.enum(['skip', 'overwrite']).default('skip'),
  autoCreateMembers: z.boolean().default(true),
  activeSprintKey: z.string().nullable().optional(),
  sprints: z.array(
    z.object({
      sheetKey: z.string(),
      name: z.string().trim().min(1),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      status: z.enum(['PLANNED', 'ACTIVE', 'CLOSED']).optional()
    })
  ),
  members: z.array(
    z.object({
      realName: z.string().trim().min(1),
      username: z.string().trim().min(2)
    })
  ),
  items: z.array(
    z.object({
      code: z.string().trim().optional().default(''),
      projectName: z.string().trim().min(1),
      moduleName: z.string().trim().default(''),
      type: z.enum(['REQ', 'BUG', 'RESEARCH', 'OTHER']),
      description: z.string().trim().min(1),
      priority: z.enum(['P0', 'P1', 'P2']),
      ownerName: z.string().nullable().optional(),
      sprintSheetKey: z.string().nullable().optional(),
      status: z
        .string()
        .trim()
        .refine((v) => WORK_ITEM_STATUS_LIST.some((st) => st.value === v), { message: '无效的完成状态' }),
      remark: z.string().nullable().optional()
    })
  )
})

const exportReportSchema = z.object({
  sprintId: z.union([z.number().int(), z.literal('unscheduled'), z.literal('all')]).optional(),
  projectIds: z.array(z.number().int()).optional(),
  groupBy: z.enum(['project', 'owner']).default('project'),
  range: z.enum(['today', 'week', 'all']).default('all'),
  title: z.string().trim().optional()
})

const PROJECT_COLORS = [
  '#2563eb',
  '#0d9488',
  '#7c3aed',
  '#d97706',
  '#059669',
  '#e11d48',
  '#4f46e5',
  '#0891b2',
  '#ea580c'
]

export async function excelRoutes(app: FastifyInstance) {
  app.post(
    '/api/excel/import/preview',
    { preHandler: [app.requirePermission('work_item:import')] },
    async (request, reply) => {
      const file = await request.file()
      if (!file) {
        return reply.code(400).send({ message: '请上传 .xlsx 文件' })
      }
      if (!file.filename.toLowerCase().endsWith('.xlsx')) {
        return reply.code(400).send({ message: '仅支持 .xlsx 格式的 Excel 文件' })
      }

      const buffer = await file.toBuffer()
      const preview = await parseExcelBuffer(buffer, file.filename)
      return preview
    }
  )

  app.post(
    '/api/excel/import/commit',
    { preHandler: [app.requirePermission('work_item:import')] },
    async (request, reply) => {
      const parsed = commitImportSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '导入参数有误' })
      }

      const payload = parsed.data
      const initialMemberPassword = resolveInitialMemberPassword()
      const defaultPwdHash = await bcrypt.hash(initialMemberPassword, 10)
      const reservedCodes = new Set<string>()

      const summary = {
        createdProjects: 0,
        createdMembers: 0,
        createdSprints: 0,
        createdItems: 0,
        updatedItems: 0,
        skippedItems: 0,
        defaultMemberPassword: initialMemberPassword
      }

      // 1. Ensure projects
      const projectMap = new Map<string, number>()
      const existingProjects = await prisma.project.findMany()
      for (const p of existingProjects) projectMap.set(p.name, p.id)

      let sortSeed = existingProjects.reduce((m, p) => Math.max(m, p.sortOrder), 0)
      const uniqueProjectNames = Array.from(new Set(payload.items.map((i) => i.projectName)))
      for (const name of uniqueProjectNames) {
        if (projectMap.has(name)) continue
        sortSeed += 10
        const created = await prisma.project.create({
          data: {
            name,
            category: name.includes('ERP') || name.includes('医工') ? 'CUSTOMER' : 'PRODUCT',
            color: PROJECT_COLORS[summary.createdProjects % PROJECT_COLORS.length],
            sortOrder: sortSeed
          }
        })
        projectMap.set(created.name, created.id)
        summary.createdProjects++
      }

      // 2. Ensure members
      const userByRealName = new Map<string, number>()
      const existingUsers = await prisma.user.findMany()
      const existingUsernames = new Set(existingUsers.map((u) => u.username))
      for (const u of existingUsers) userByRealName.set(u.realName, u.id)

      if (payload.autoCreateMembers) {
        for (const m of payload.members) {
          if (userByRealName.has(m.realName)) continue
          let username = m.username.replace(/[^a-zA-Z0-9._-]/g, '') || 'member'
          let suffix = 1
          while (existingUsernames.has(username)) {
            username = `${m.username}_${suffix++}`
          }
          const created = await prisma.user.create({
            data: {
              username,
              realName: m.realName,
              passwordHash: defaultPwdHash,
              role: 'MEMBER',
              isActive: true
            }
          })
          await assignDefaultMemberRole(prisma, created.id)
          existingUsernames.add(created.username)
          userByRealName.set(created.realName, created.id)
          summary.createdMembers++
        }
      }

      // 3. Ensure sprints
      const sprintMap = new Map<string, number>()
      for (const s of payload.sprints) {
        const found = await prisma.sprint.findUnique({ where: { name: s.name } })
        if (found) {
          sprintMap.set(s.sheetKey, found.id)
        } else {
          const status = s.status ?? (payload.activeSprintKey === s.sheetKey ? 'ACTIVE' : 'PLANNED')
          const created = await prisma.sprint.create({
            data: {
              name: s.name,
              startDate: new Date(s.startDate),
              endDate: new Date(s.endDate),
              status,
              closedAt: status === 'CLOSED' ? new Date(s.endDate) : null
            }
          })
          sprintMap.set(s.sheetKey, created.id)
          summary.createdSprints++
        }
      }

      // 4. Upsert items (batch pre-fetch existing codes to avoid N+1 lookups)
      const incomingCodes = payload.items.map((r) => r.code).filter(Boolean)
      const existingItemsList = incomingCodes.length
        ? await prisma.workItem.findMany({
            where: { code: { in: incomingCodes } },
            select: { id: true, code: true }
          })
        : []
      const existingByCode = new Map(existingItemsList.map((e) => [e.code, e.id]))

      let orderCounter = 10
      const pendingLogs: Prisma.WorkItemLogCreateManyInput[] = []

      for (const row of payload.items) {
        const projectId = projectMap.get(row.projectName)!
        const ownerId = row.ownerName ? (userByRealName.get(row.ownerName) ?? null) : null
        const sprintId = row.sprintSheetKey ? (sprintMap.get(row.sprintSheetKey) ?? null) : null
        const code = row.code || (await generateUniqueWorkItemCode(row.type, reservedCodes))

        const existingId = existingByCode.get(code)
        if (existingId) {
          if (payload.conflictStrategy === 'skip') {
            summary.skippedItems++
            continue
          }
          await prisma.workItem.update({
            where: { id: existingId },
            data: {
              projectId,
              moduleName: row.moduleName,
              type: row.type,
              description: row.description,
              priority: row.priority,
              ownerId,
              sprintId,
              status: row.status,
              remark: row.remark || null
            }
          })
          pendingLogs.push({
            workItemId: existingId,
            operatorId: request.user.id,
            action: 'IMPORT_OVERWRITE',
            newValue: `从 Excel 覆盖更新（状态：${row.status}）`
          })
          summary.updatedItems++
        } else {
          const created = await prisma.workItem.create({
            data: {
              code,
              projectId,
              moduleName: row.moduleName,
              type: row.type,
              description: row.description,
              priority: row.priority,
              ownerId,
              sprintId,
              status: row.status,
              remark: row.remark || null,
              sortOrder: orderCounter,
              createdById: request.user.id
            }
          })
          existingByCode.set(created.code, created.id)
          orderCounter += 10
          pendingLogs.push({
            workItemId: created.id,
            operatorId: request.user.id,
            action: 'IMPORT',
            newValue: '从 Excel 导入'
          })
          summary.createdItems++
        }
      }

      if (pendingLogs.length > 0) {
        await prisma.workItemLog.createMany({ data: pendingLogs })
      }

      return { summary }
    }
  )

  app.get('/api/excel/export', { preHandler: [app.requirePermission('work_item:export')] }, async (request, reply) => {
    const q = request.query as {
      sprintId?: string
      projectIds?: string
      statuses?: string
      ownerIds?: string
    }

    const where: Prisma.WorkItemWhereInput = {}
    let sheetTitle = '需求排期导出'

    if (q.sprintId === 'unscheduled') {
      where.sprintId = null
      sheetTitle = '产品待办池'
    } else if (q.sprintId && Number.isInteger(Number(q.sprintId))) {
      const sid = Number(q.sprintId)
      where.sprintId = sid
      const sprint = await prisma.sprint.findUnique({ where: { id: sid } })
      if (sprint) sheetTitle = sprint.name
    }

    if (q.projectIds) {
      const ids = q.projectIds
        .split(',')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0)
      if (ids.length) where.projectId = { in: ids }
    }

    if (q.ownerIds) {
      const ids = q.ownerIds
        .split(',')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0)
      if (ids.length) where.ownerId = { in: ids }
    }

    const items = await prisma.workItem.findMany({
      where,
      include: WORK_ITEM_INCLUDE,
      orderBy: [{ project: { sortOrder: 'asc' } }, { moduleName: 'asc' }, { sortOrder: 'asc' }]
    })

    const buffer = await buildExcelExportBuffer(items, sheetTitle)
    const fileName = encodeURIComponent(`${sheetTitle}-${dayjs().format('YYYYMMDD')}.xlsx`)

    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${fileName}`)
      .send(buffer)
  })

  app.post(
    '/api/excel/export-report',
    { preHandler: [app.requirePermission('work_item:export')] },
    async (request, reply) => {
      const parsed = exportReportSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: '导出参数有误' })
      }

      const { sprintId, projectIds, groupBy, range, title } = parsed.data
      const where: Prisma.WorkItemWhereInput = {}
      let defaultTitle = `${dayjs().format('MMDD')} 研发进度汇报`

      if (sprintId === 'unscheduled') {
        where.sprintId = null
        defaultTitle = '产品待办池进度摘要'
      } else if (typeof sprintId === 'number') {
        where.sprintId = sprintId
        const sprint = await prisma.sprint.findUnique({ where: { id: sprintId } })
        if (sprint) defaultTitle = `${sprint.name} 迭代进度汇报`
      }

      if (projectIds?.length) {
        where.projectId = { in: projectIds }
      }

      if (range === 'today') {
        where.updatedAt = { gte: dayjs().startOf('day').toDate() }
      } else if (range === 'week') {
        where.updatedAt = { gte: dayjs().subtract(7, 'day').startOf('day').toDate() }
      }

      const items = await prisma.workItem.findMany({
        where,
        include: WORK_ITEM_INCLUDE,
        orderBy: [{ project: { sortOrder: 'asc' } }, { moduleName: 'asc' }, { sortOrder: 'asc' }]
      })

      const markdown = buildMarkdownReport(items, {
        title: title || defaultTitle,
        groupBy
      })

      return { markdown, count: items.length }
    }
  )
}
