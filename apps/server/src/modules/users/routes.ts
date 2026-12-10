import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { formatUser } from '../../lib/formatters.js'
import { resolveInitialMemberPassword } from '../../config/env.js'
import { nameToFullPinyinUsername } from '../../lib/pinyin.js'

const usernameRule = z
  .string()
  .trim()
  .min(2, '账号至少 2 个字符')
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, '账号仅支持字母、数字、点、下划线和短横线')

const createUserSchema = z.object({
  username: usernameRule.optional().or(z.literal('')),
  realName: z.string().trim().min(1, '请输入成员姓名').max(64),
  password: z.string().min(6, '密码至少 6 位').optional(),
  role: z.enum(['ADMIN', 'MEMBER']).default('MEMBER'),
  /** AGENT = 给 Agent 用的 API 主体，只能凭 Token 访问 */
  kind: z.enum(['HUMAN', 'AGENT']).default('HUMAN')
})

const updateUserSchema = z.object({
  username: usernameRule.optional(),
  realName: z.string().trim().min(1).max(64).optional(),
  role: z.enum(['ADMIN', 'MEMBER']).optional(),
  kind: z.enum(['HUMAN', 'AGENT']).optional(),
  isActive: z.boolean().optional()
})

const resetPasswordSchema = z.object({
  password: z.string().min(6, '新密码至少 6 位').optional()
})

export async function userRoutes(app: FastifyInstance) {
  app.get('/api/users', { preHandler: [app.authenticate] }, async (request) => {
    const query = request.query as { includeInactive?: string }
    const includeInactive = query.includeInactive === 'true' && request.user.role === 'ADMIN'
    const users = await prisma.user.findMany({
      where: includeInactive ? undefined : { isActive: true },
      include: { yunxiaoBinding: true },
      orderBy: [{ role: 'asc' }, { id: 'asc' }]
    })
    return { items: users.map(formatUser) }
  })

  app.get('/api/users/suggest-username', { preHandler: [app.requireAdmin] }, async (request) => {
    const q = request.query as { realName?: string }
    const base = nameToFullPinyinUsername(q.realName || '')
    return { username: base }
  })

  app.post('/api/users', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const parsed = createUserSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const username = parsed.data.username?.trim() || nameToFullPinyinUsername(parsed.data.realName)
    const existing = await prisma.user.findUnique({ where: { username } })
    if (existing) {
      return reply.code(409).send({ message: `账号「${username}」已存在` })
    }

    const rawPassword = parsed.data.password || resolveInitialMemberPassword()
    const passwordHash = await bcrypt.hash(rawPassword, 10)
    const user = await prisma.user.create({
      data: {
        username,
        realName: parsed.data.realName,
        role: parsed.data.role,
        kind: parsed.data.kind,
        passwordHash
      }
    })

    return reply.code(201).send({ user: formatUser(user), initialPassword: rawPassword })
  })

  app.patch('/api/users/:id', { preHandler: [app.requireAdmin] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效用户 ID' })

    const parsed = updateUserSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    if (parsed.data.username) {
      const dup = await prisma.user.findFirst({
        where: { username: parsed.data.username, id: { not: id } }
      })
      if (dup) {
        return reply.code(409).send({ message: `账号「${parsed.data.username}」已被占用` })
      }
    }

    if (id === request.user.id && parsed.data.isActive === false) {
      return reply.code(400).send({ message: '不能停用当前登录的管理员账号' })
    }
    if (id === request.user.id && parsed.data.role === 'MEMBER') {
      return reply.code(400).send({ message: '不能降级当前登录的管理员角色' })
    }

    const user = await prisma.user.update({
      where: { id },
      data: parsed.data,
      include: { yunxiaoBinding: true }
    })
    return { user: formatUser(user) }
  })

  app.post(
    '/api/users/:id/reset-password',
    { preHandler: [app.requireAdmin] },
    async (request, reply) => {
      const id = Number((request.params as { id: string }).id)
      if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效用户 ID' })

      const parsed = resetPasswordSchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
      }

      const nextPwd = parsed.data.password || resolveInitialMemberPassword()
      const passwordHash = await bcrypt.hash(nextPwd, 10)
      await prisma.user.update({ where: { id }, data: { passwordHash } })
      return { message: '密码已重置', newPassword: nextPwd }
    }
  )
}
