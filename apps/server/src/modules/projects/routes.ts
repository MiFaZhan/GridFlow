import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { hasPermission } from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'

const createProjectSchema = z.object({
  name: z.string().trim().min(1, '请输入项目名称').max(100),
  category: z.enum(['PRODUCT', 'CUSTOMER']).default('CUSTOMER'),
  color: z.string().trim().min(4).max(20).default('#2563eb'),
  sortOrder: z.number().int().optional(),
  dingtalkWebhook: z.string().trim().max(512).nullable().optional(),
  dingtalkSecret: z.string().trim().max(255).nullable().optional()
})

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  category: z.enum(['PRODUCT', 'CUSTOMER']).optional(),
  color: z.string().trim().min(4).max(20).optional(),
  sortOrder: z.number().int().optional(),
  isArchived: z.boolean().optional(),
  dingtalkWebhook: z.string().trim().max(512).nullable().optional(),
  dingtalkSecret: z.string().trim().max(255).nullable().optional()
})

export async function projectRoutes(app: FastifyInstance) {
  app.get('/api/projects', { preHandler: [app.authenticate] }, async (request) => {
    const query = request.query as { includeArchived?: string }
    const canManage = hasPermission(request.user, 'system:project:manage')
    const includeArchived = query.includeArchived === 'true' && canManage
    const projects = await prisma.project.findMany({
      where: includeArchived ? undefined : { isArchived: false },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: { _count: { select: { workItems: true } } }
    })

    return {
      items: projects.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        color: p.color,
        sortOrder: p.sortOrder,
        isArchived: p.isArchived,
        dingtalkWebhook: canManage ? p.dingtalkWebhook : null,
        dingtalkSecret: canManage ? p.dingtalkSecret : null,
        workItemCount: p._count.workItems
      }))
    }
  })

  app.get('/api/projects/modules', { preHandler: [app.authenticate] }, async () => {
    const rows = await prisma.workItem.findMany({
      where: { moduleName: { not: '' } },
      select: { projectId: true, moduleName: true },
      distinct: ['projectId', 'moduleName'],
      orderBy: { moduleName: 'asc' }
    })

    const map: Record<number, string[]> = {}
    for (const row of rows) {
      if (!map[row.projectId]) map[row.projectId] = []
      map[row.projectId].push(row.moduleName)
    }
    return { modulesByProject: map }
  })

  app.post('/api/projects', { preHandler: [app.requirePermission('system:project:manage')] }, async (request, reply) => {
    const parsed = createProjectSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const exists = await prisma.project.findUnique({ where: { name: parsed.data.name } })
    if (exists) {
      return reply.code(409).send({ message: `项目「${parsed.data.name}」已存在` })
    }

    const maxSort = await prisma.project.aggregate({ _max: { sortOrder: true } })
    const project = await prisma.project.create({
      data: {
        name: parsed.data.name,
        category: parsed.data.category,
        color: parsed.data.color,
        sortOrder: parsed.data.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 10,
        dingtalkWebhook: parsed.data.dingtalkWebhook || null,
        dingtalkSecret: parsed.data.dingtalkSecret || null
      }
    })

    return reply.code(201).send({ project })
  })

  app.patch('/api/projects/:id', { preHandler: [app.requirePermission('system:project:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效项目 ID' })

    const parsed = updateProjectSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    if (parsed.data.name) {
      const dup = await prisma.project.findFirst({
        where: { name: parsed.data.name, id: { not: id } }
      })
      if (dup) {
        return reply.code(409).send({ message: `项目名称「${parsed.data.name}」已被使用` })
      }
    }

    const project = await prisma.project.update({
      where: { id },
      data: parsed.data
    })
    return { project }
  })

  app.delete('/api/projects/:id', { preHandler: [app.requirePermission('system:project:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效项目 ID' })

    const count = await prisma.workItem.count({ where: { projectId: id } })
    if (count > 0) {
      return reply.code(400).send({
        message: `该项目下还有 ${count} 条需求记录，请改为「归档」而不是直接删除`
      })
    }

    await prisma.project.delete({ where: { id } })
    return { message: '项目已删除' }
  })
}
