import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { WORK_ITEM_STATUS_LIST } from '@proj-manager/shared'
import type { Prisma, PrismaClient } from '@prisma/client'
import type { JwtPayload } from '../../plugins/auth.js'
import { HttpError } from '../../lib/errors.js'
import { allocateWorkItemCodes } from '../../lib/code-gen.js'
import { runWithImportReceipt } from '../../lib/idempotency.js'
import { assignDefaultMemberRole, invalidateRbacCache } from '../../lib/rbac.js'
import { projectSortAllocator } from '../work-items/service.js'
import { syncFeedbackStatusesByWorkItems } from '../feedback/sync.js'

export const commitImportSchema = z.object({
  importId: z.string().uuid().optional(),
  conflictStrategy: z.enum(['skip', 'overwrite']).default('skip'),
  autoCreateMembers: z.boolean().default(true),
  activeSprintKey: z.string().nullable().optional(),
  sprints: z.array(
    z.object({
      sheetKey: z.string().min(1),
      name: z.string().trim().min(1).max(100),
      startDate: z.string().date(),
      endDate: z.string().date(),
      status: z.enum(['PLANNED', 'ACTIVE', 'CLOSED']).optional()
    })
  ),
  members: z.array(
    z.object({
      realName: z.string().trim().min(1).max(64),
      username: z.string().trim().min(2).max(64)
    })
  ),
  items: z.array(
    z.object({
      code: z.string().trim().max(64).optional().default(''),
      projectName: z.string().trim().min(1).max(100),
      moduleName: z.string().trim().max(100).default(''),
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

type ScheduleImport = z.infer<typeof commitImportSchema>

export async function commitScheduleImport(db: PrismaClient, payload: ScheduleImport, user: JwtPayload) {
  const sheets = new Set(payload.sprints.map(s => s.sheetKey))
  if (sheets.size !== payload.sprints.length || payload.sprints.some(s => s.startDate > s.endDate)) {
    throw new HttpError(400, 'INVALID_SPRINTS', '请检查重复的迭代映射和迭代起止日期')
  }
  if (payload.items.some(row => row.sprintSheetKey && !sheets.has(row.sprintSheetKey))) {
    throw new HttpError(400, 'INVALID_SHEET', '部分需求缺少迭代映射，请重新预览')
  }
  // 新成员须经管理员设置密码后登录，不再使用可预测的公共初始密码。
  const initialHash = payload.autoCreateMembers && payload.members.length
    ? await bcrypt.hash(randomBytes(32).toString('hex'), 10)
    : ''
  // 旧版客户端可不传 importId。新版同一次预览的重试通过行锁回执幂等复用，防止并发或重试重复生成无编号行。
  const summary = await db.$transaction(
    async (tx) =>
      runWithImportReceipt(tx, {
        scope: 'excel',
        userId: user.id,
        importId: payload.importId,
        payload,
        run: () => writeSchedule(tx, payload, user, initialHash)
      }),
    { timeout: 60000 }
  )
  if (summary.createdMembers > 0) {
    invalidateRbacCache()
  }
  return { summary }
}

async function writeSchedule(
  tx: Prisma.TransactionClient, payload: ScheduleImport, user: JwtPayload, initialHash: string
) {
  const summary = {
    createdProjects: 0,
    createdMembers: 0,
    createdSprints: 0,
    createdItems: 0,
    updatedItems: 0,
    skippedItems: 0
  }

  // 按项目、成员、迭代、需求的顺序落库，关联和变更日志共用同一事务。
  const projectMap = new Map<string, number>()
  const existingProjects = await tx.project.findMany({ select: { id: true, name: true, sortOrder: true } })
  for (const p of existingProjects) projectMap.set(p.name, p.id)

  let sortSeed = existingProjects.reduce((m, p) => Math.max(m, p.sortOrder), 0)
  const uniqueProjectNames = Array.from(new Set(payload.items.map((i) => i.projectName)))
  for (const name of uniqueProjectNames) {
    if (projectMap.has(name)) continue
    sortSeed += 10
    const created = await tx.project.create({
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

  const userByRealName = new Map<string, number>()
  const existingUsers = await tx.user.findMany({ select: { id: true, realName: true, username: true } })
  const existingUsernames = new Set(existingUsers.map((u) => u.username.toLowerCase()))
  for (const u of existingUsers) userByRealName.set(u.realName, u.id)

  if (payload.autoCreateMembers) {
    for (const m of payload.members) {
      if (userByRealName.has(m.realName)) continue
      const base = m.username.replace(/[^a-zA-Z0-9._-]/g, '') || 'member'
      let username = base
      let suffix = 1
      while (existingUsernames.has(username.toLowerCase())) {
        const ending = '_' + suffix++
        username = base.slice(0, 64 - ending.length) + ending
      }
      const created = await tx.user.create({
        data: {
          username,
          realName: m.realName,
          passwordHash: initialHash,
          role: 'MEMBER',
          isActive: true
        }
      })
      await assignDefaultMemberRole(tx, created.id)
      existingUsernames.add(created.username.toLowerCase())
      userByRealName.set(created.realName, created.id)
      summary.createdMembers++
    }
  }

  const sprintMap = new Map<string, number>()
  for (const s of payload.sprints) {
    const found = await tx.sprint.findUnique({ where: { name: s.name } })
    if (found) {
      sprintMap.set(s.sheetKey, found.id)
    } else {
      const status = s.status ?? (payload.activeSprintKey === s.sheetKey ? 'ACTIVE' : 'PLANNED')
      const created = await tx.sprint.create({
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

  const incomingCodes = payload.items.map((r) => r.code).filter(Boolean)
  const existingItemsList = incomingCodes.length
    ? await tx.workItem.findMany({
        where: { code: { in: incomingCodes } },
        select: { id: true, code: true }
      })
    : []
  const existingByCode = new Map(existingItemsList.map((e) => [e.code, e.id]))

  const generated = await allocateWorkItemCodes(
    tx, payload.items.filter(row => !row.code).map(row => row.type), incomingCodes
  )
  let cursor = 0
  const nextSort = await projectSortAllocator(tx, uniqueProjectNames.map(name => projectMap.get(name)!))
  const overwritten = new Set<number>()
  const pendingLogs: Prisma.WorkItemLogCreateManyInput[] = []

  for (const row of payload.items) {
    const projectId = projectMap.get(row.projectName)!
    const ownerId = row.ownerName ? (userByRealName.get(row.ownerName) ?? null) : null
    const sprintId = row.sprintSheetKey ? (sprintMap.get(row.sprintSheetKey) ?? null) : null
    const code = row.code || generated[cursor++]

    const existingId = existingByCode.get(code)
    if (existingId) {
      if (payload.conflictStrategy === 'skip') {
        summary.skippedItems++
        continue
      }
      await tx.workItem.update({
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
        operatorId: user.id,
        action: 'IMPORT_OVERWRITE',
        newValue: `从 Excel 覆盖更新（状态：${row.status}）`
      })
      overwritten.add(existingId)
      summary.updatedItems++
    } else {
      const created = await tx.workItem.create({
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
          sortOrder: nextSort(projectId),
          createdById: user.id
        }
      })
      existingByCode.set(created.code, created.id)
      pendingLogs.push({
        workItemId: created.id,
        operatorId: user.id,
        action: 'IMPORT',
        newValue: '从 Excel 导入'
      })
      summary.createdItems++
    }
  }

  if (pendingLogs.length > 0) {
    await tx.workItemLog.createMany({ data: pendingLogs })
  }

  await syncFeedbackStatusesByWorkItems(tx, [...overwritten], user.id, user.realName)
  return summary
}
