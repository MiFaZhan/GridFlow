import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { WorkItemMetaConfig } from '@proj-manager/shared'
import { countWorkItemsByMeta, getWorkItemMeta, saveWorkItemMeta } from '../../lib/work-item-meta.js'

const colorField = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, '颜色需为 #RRGGBB')

const typeRowSchema = z.object({
  code: z.string().trim().min(2).max(32),
  label: z.string().trim().min(1).max(20),
  color: colorField,
  bgColor: colorField,
  borderColor: colorField,
  dotColor: colorField,
  enabled: z.boolean(),
  order: z.number().optional(),
  system: z.boolean().optional()
})

const statusRowSchema = typeRowSchema.extend({
  closed: z.boolean(),
  showOnKanban: z.boolean()
})

export const workItemMetaBodySchema = z.object({
  types: z.array(typeRowSchema).min(1, '至少保留一个类型'),
  statuses: z.array(statusRowSchema).min(1, '至少保留一个状态')
})

const usageQuery = z.object({
  code: z.string().trim().min(1),
  field: z.enum(['type', 'status'])
})

export async function workItemMetaRoutes(app: FastifyInstance) {
  /** 公开只读：前端首屏渲染前就要拿到，且不含任何敏感信息 */
  app.get('/api/work-item-meta', async () => {
    return getWorkItemMeta()
  })

  app.put('/api/work-item-meta', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const parsed = workItemMetaBodySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const result = await saveWorkItemMeta(parsed.data as WorkItemMetaConfig)
    if (!result.ok) return reply.code(400).send({ message: result.message })
    return { message: '工作项配置已保存', config: result.data }
  })

  /** 删除/停用前的引用计数，供前端提示 */
  app.get('/api/work-item-meta/usage', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = usageQuery.safeParse(request.query)
    if (!parsed.success) return reply.code(400).send({ message: '参数有误' })
    const count = await countWorkItemsByMeta(parsed.data.code, parsed.data.field)
    return { code: parsed.data.code, field: parsed.data.field, count }
  })
}
