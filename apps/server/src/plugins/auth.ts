import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  getPermissionLabel,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  type PermissionCode,
  type RoleSummaryDTO
} from '@proj-manager/shared'
import { env } from '../config/env.js'
import { recordSessionResumeIfNeeded } from '../lib/login-session.js'
import { prisma } from '../lib/prisma.js'
import { resolveTokenUser } from '../lib/api-tokens.js'
import { resolveUserAuth } from '../lib/rbac.js'

export interface JwtPayload {
  id: number
  username: string
  realName: string
  role: 'ADMIN' | 'MEMBER'
  isSuperAdmin?: boolean
  roles?: RoleSummaryDTO[]
  permissions?: PermissionCode[]
}

export type PreHandlerFn = (request: FastifyRequest, reply: FastifyReply) => Promise<void>

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: {
      id: number
      username: string
      realName: string
      role: 'ADMIN' | 'MEMBER'
    }
    user: JwtPayload
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: PreHandlerFn
    requireAdmin: PreHandlerFn
    requirePermission: (code: PermissionCode) => PreHandlerFn
    requireAnyPermission: (codes: readonly PermissionCode[], hint?: string) => PreHandlerFn
    requireAllPermissions: (codes: readonly PermissionCode[]) => PreHandlerFn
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
      // Token 也要带上 RBAC 权限，否则 Agent 调受权限保护的接口会被一律拒绝
      const authUser = await resolveUserAuth(principal.id)
      if (!authUser || !authUser.isActive) {
        return reply.code(401).send({ message: '该令牌对应的账号已停用' })
      }
      request.user = {
        id: authUser.id,
        username: authUser.username,
        realName: authUser.realName,
        role: authUser.role,
        isSuperAdmin: authUser.isSuperAdmin,
        roles: authUser.roles,
        permissions: authUser.permissions
      }
      // 标记本次为 token 鉴权，操作日志可区分「人点的」与「Agent 回填的」
      ;(request as FastifyRequest & { viaApiToken?: number }).viaApiToken = principal.tokenId
      return
    }

    // 2) 常规 JWT 会话
    try {
      await request.jwtVerify()
      const authUser = await resolveUserAuth(request.user.id)
      if (!authUser || !authUser.isActive) {
        return reply.code(401).send({ message: '账号已停用或不存在，请重新登录' })
      }
      request.user = {
        id: authUser.id,
        username: authUser.username,
        realName: authUser.realName,
        role: authUser.role,
        isSuperAdmin: authUser.isSuperAdmin,
        roles: authUser.roles,
        permissions: authUser.permissions
      }
      recordSessionResumeIfNeeded(request, { id: authUser.id, username: authUser.username })
    } catch {
      return reply.code(401).send({ message: '登录状态已失效，请重新登录' })
    }
  })

  app.decorate('requireAdmin', async (request: FastifyRequest, reply: FastifyReply) => {
    await app.authenticate(request, reply)
    if (reply.sent) return
    if (!request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可执行此操作' })
    }
  })

  app.decorate('requirePermission', (code: PermissionCode): PreHandlerFn => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await app.authenticate(request, reply)
      if (reply.sent) return
      if (!hasPermission(request.user, code)) {
        return reply
          .code(403)
          .send({ message: `当前账号缺少「${getPermissionLabel(code)}」权限，请联系管理员配置` })
      }
    }
  })

  app.decorate(
    'requireAnyPermission',
    (codes: readonly PermissionCode[], hint?: string): PreHandlerFn => {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        await app.authenticate(request, reply)
        if (reply.sent) return
        if (!hasAnyPermission(request.user, codes)) {
          const label = hint || codes.map(getPermissionLabel).slice(0, 2).join(' / ')
          return reply
            .code(403)
            .send({ message: `当前账号缺少「${label}」访问权限，请联系管理员配置` })
        }
      }
    }
  )

  app.decorate('requireAllPermissions', (codes: readonly PermissionCode[]): PreHandlerFn => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await app.authenticate(request, reply)
      if (reply.sent) return
      if (!hasAllPermissions(request.user, codes)) {
        const missing = codes.filter((c) => !hasPermission(request.user, c)).map(getPermissionLabel)
        return reply
          .code(403)
          .send({ message: `当前账号缺少「${missing.join('、')}」权限，请联系管理员配置` })
      }
    }
  })
}
