import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { env } from '../config/env.js'
import { recordSessionResumeIfNeeded } from '../lib/login-session.js'
import { prisma } from '../lib/prisma.js'
import { resolveTokenUser } from '../lib/api-tokens.js'

export interface JwtPayload {
  id: number
  username: string
  realName: string
  role: 'ADMIN' | 'MEMBER'
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload
    user: JwtPayload
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
    requireAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
  }
}

export async function registerAuthPlugin(app: FastifyInstance) {
  const jwtPlugin = (await import('@fastify/jwt')).default
  await app.register(jwtPlugin, {
    secret: env.JWT_SECRET,
    sign: { expiresIn: env.JWT_EXPIRES_IN }
  })

  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    // 1) API Token（MCP / CLI / 脚本用）：Bearer gf_xxx
    const header = request.headers.authorization || ''
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (bearer.startsWith('gf_')) {
      const principal = await resolveTokenUser(bearer)
      if (!principal) return reply.code(401).send({ message: 'API Token 无效、已吊销或已过期' })
      request.user = {
        id: principal.id,
        username: principal.username,
        realName: principal.realName,
        role: principal.role
      }
      // 标记本次为 token 鉴权，操作日志可区分「人点的」与「Agent 回填的」
      ;(request as FastifyRequest & { viaApiToken?: number }).viaApiToken = principal.tokenId
      return
    }

    // 2) 常规 JWT 会话
    try {
      await request.jwtVerify()
      const dbUser = await prisma.user.findUnique({
        where: { id: request.user.id },
        select: { id: true, username: true, realName: true, role: true, isActive: true }
      })
      if (!dbUser || !dbUser.isActive) {
        return reply.code(401).send({ message: '账号已停用或不存在，请重新登录' })
      }
      request.user = {
        id: dbUser.id,
        username: dbUser.username,
        realName: dbUser.realName,
        role: dbUser.role
      }
      recordSessionResumeIfNeeded(request, dbUser)
    } catch {
      return reply.code(401).send({ message: '登录状态已失效，请重新登录' })
    }
  })

  app.decorate('requireAdmin', async (request: FastifyRequest, reply: FastifyReply) => {
    await app.authenticate(request, reply)
    if (reply.sent) return
    if (request.user.role !== 'ADMIN') {
      return reply.code(403).send({ message: '仅管理员可执行此操作' })
    }
  })
}
