import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { LoginFailReason } from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { markUserLoggedInToday } from '../../lib/login-session.js'
import { formatUser } from '../../lib/formatters.js'
import { invalidateRbacCache, resolveUserAuth, USER_ROLES_INCLUDE } from '../../lib/rbac.js'
import { clientIp, clientUserAgent } from '../../lib/request-meta.js'

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码')
})

const changePasswordSchema = z.object({
  oldPassword: z.string().min(1, '请输入原密码'),
  newPassword: z.string().min(6, '新密码长度不能少于 6 位')
})

const updateProfileSchema = z.object({
  realName: z.string().trim().min(1, '姓名不能为空').max(64)
})

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const { username, password } = parsed.data
    const writeLoginLog = (success: boolean, userId: number | null, failReason: LoginFailReason | null) =>
      prisma.loginLog
        .create({
          data: {
            userId,
            username: username.slice(0, 64),
            loginType: 'PASSWORD',
            success,
            failReason,
            ip: clientIp(request),
            userAgent: clientUserAgent(request)
          }
        })
        .catch((err: unknown) => request.log.error({ err }, '写入登录日志失败'))

    const user = await prisma.user.findUnique({
      where: { username },
      include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
    })
    if (!user) {
      await writeLoginLog(false, null, 'USER_NOT_FOUND')
      return reply.code(401).send({ message: '账号或密码不正确' })
    }
    if (!user.isActive) {
      await writeLoginLog(false, user.id, 'USER_DISABLED')
      return reply.code(403).send({ message: '该账号已被停用，请联系管理员' })
    }
    if (user.kind === 'AGENT') {
      await writeLoginLog(false, user.id, 'USER_DISABLED')
      return reply.code(403).send({ message: '这是 Agent 账号，只能通过 API Token 访问，不能密码登录' })
    }

    const valid = await bcrypt.compare(password, user.passwordHash)
    if (!valid) {
      await writeLoginLog(false, user.id, 'WRONG_PASSWORD')
      return reply.code(401).send({ message: '账号或密码不正确' })
    }

    const resolvedAuth = await resolveUserAuth(user.id, true)
    const token = app.jwt.sign({
      id: user.id,
      username: user.username,
      realName: user.realName,
      role: resolvedAuth?.role ?? user.role
    })

    await writeLoginLog(true, user.id, null)
    markUserLoggedInToday(user.id)
    return {
      token,
      user: formatUser(user, {
        roles: resolvedAuth?.roles,
        isSuperAdmin: resolvedAuth?.isSuperAdmin,
        permissions: resolvedAuth?.permissions
      })
    }
  })

  app.get('/api/auth/me', { preHandler: [app.authenticate] }, async (request) => {
    const [user, resolvedAuth] = await Promise.all([
      prisma.user.findUniqueOrThrow({
        where: { id: request.user.id },
        include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
      }),
      resolveUserAuth(request.user.id, true)
    ])
    return {
      user: formatUser(user, {
        roles: resolvedAuth?.roles,
        isSuperAdmin: resolvedAuth?.isSuperAdmin,
        permissions: resolvedAuth?.permissions
      })
    }
  })

  app.put('/api/auth/password', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = changePasswordSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { id: request.user.id } })
    const valid = await bcrypt.compare(parsed.data.oldPassword, user.passwordHash)
    if (!valid) {
      return reply.code(400).send({ message: '原密码不正确' })
    }

    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 10)
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash }
    })

    return { message: '密码已修改' }
  })

  app.put('/api/auth/profile', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = updateProfileSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const user = await prisma.user.update({
      where: { id: request.user.id },
      data: { realName: parsed.data.realName },
      include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
    })
    invalidateRbacCache(request.user.id)
    const resolvedAuth = await resolveUserAuth(request.user.id, true)

    return {
      user: formatUser(user, {
        roles: resolvedAuth?.roles,
        isSuperAdmin: resolvedAuth?.isSuperAdmin,
        permissions: resolvedAuth?.permissions
      })
    }
  })
}
