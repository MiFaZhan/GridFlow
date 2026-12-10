import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { createToken, maskToken } from '../../lib/api-tokens.js'

const createSchema = z.object({
  name: z.string().trim().min(1, '请填写令牌用途名称').max(64),
  note: z.string().trim().max(255).optional(),
  expiresInDays: z.number().int().min(1).max(3650).optional()
})

export async function apiTokenRoutes(app: FastifyInstance) {
  /** 列出令牌（只回掩码，明文只在创建时返回一次） */
  app.get('/api/api-tokens', { preHandler: [app.authenticate] }, async (request) => {
    const query = request.query as { userId?: string }
    const isAdmin = request.user.role === 'ADMIN'
    const targetUserId = isAdmin && query.userId ? Number(query.userId) : request.user.id
    if (!Number.isInteger(targetUserId)) return { items: [] }

    const rows = await prisma.apiToken.findMany({
      where: { userId: targetUserId },
      orderBy: [{ revokedAt: 'asc' }, { id: 'desc' }],
      include: { user: { select: { id: true, realName: true, username: true } } }
    })

    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        note: r.note,
        prefix: r.prefix,
        masked: maskToken(r.prefix),
        user: r.user,
        lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString()
      }))
    }
  })

  /** 创建令牌：明文仅此一次返回 */
  app.post('/api/api-tokens', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const body = request.body as { userId?: number } | undefined
    const isAdmin = request.user.role === 'ADMIN'
    const targetUserId = isAdmin && body?.userId ? Number(body.userId) : request.user.id
    if (!Number.isInteger(targetUserId)) return reply.code(400).send({ message: '无效的用户 ID' })

    const expiresAt = parsed.data.expiresInDays
      ? new Date(Date.now() + parsed.data.expiresInDays * 86_400_000)
      : null

    const { token, record } = await createToken(
      targetUserId,
      parsed.data.name,
      parsed.data.note || '',
      expiresAt
    )
    return {
      message: '令牌已创建，请立即复制（不会再次显示）',
      token,
      item: {
        id: record.id,
        name: record.name,
        prefix: record.prefix,
        masked: maskToken(record.prefix),
        expiresAt: expiresAt ? expiresAt.toISOString() : null
      }
    }
  })

  /** 吊销令牌（不可删除，保留审计痕迹） */
  app.delete('/api/api-tokens/:id', { preHandler: [app.authenticate] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效的令牌 ID' })

    const row = await prisma.apiToken.findUnique({ where: { id } })
    if (!row) return reply.code(404).send({ message: '令牌不存在' })
    if (row.userId !== request.user.id && request.user.role !== 'ADMIN') {
      return reply.code(403).send({ message: '只能吊销自己的令牌' })
    }
    if (row.revokedAt) return { message: '该令牌已吊销' }

    await prisma.apiToken.update({ where: { id }, data: { revokedAt: new Date() } })
    return { message: '令牌已吊销' }
  })
}
