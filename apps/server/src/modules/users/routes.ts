import { randomInt } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { hasAnyPermission } from '@proj-manager/shared'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { formatUser } from '../../lib/formatters.js'
import { nameToFullPinyinUsername } from '../../lib/pinyin.js'
import {
  countActiveSuperAdminsExcluding,
  getDefaultMemberRoleId,
  getSuperAdminRoleId,
  getUserEffectivePermissions,
  invalidateRbacCache,
  syncLegacyUserRoleColumn,
  USER_ROLES_INCLUDE
} from '../../lib/rbac.js'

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
  role: z.enum(['ADMIN', 'MEMBER']).optional(),
  roleIds: z.array(z.coerce.number().int().positive()).optional()
})

const updateUserSchema = z.object({
  username: usernameRule.optional(),
  realName: z.string().trim().min(1).max(64).optional(),
  role: z.enum(['ADMIN', 'MEMBER']).optional(),
  roleIds: z.array(z.coerce.number().int().positive()).optional(),
  isActive: z.boolean().optional()
})

const resetPasswordSchema = z.object({
  password: z.string().min(6, '新密码至少 6 位').optional()
})

const PWD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const PWD_LOWER = 'abcdefghijkmnpqrstuvwxyz'
const PWD_DIGITS = '23456789'
const PWD_ALL = PWD_UPPER + PWD_LOWER + PWD_DIGITS

/** 生成 12 位高强度易辨识随机临时密码（不含 0/O/1/l/I 等易混字符，必含大小写与数字） */
export function generateTemporaryPassword(length = 12): string {
  const chars = [
    PWD_UPPER[randomInt(PWD_UPPER.length)],
    PWD_LOWER[randomInt(PWD_LOWER.length)],
    PWD_DIGITS[randomInt(PWD_DIGITS.length)]
  ]
  while (chars.length < Math.max(8, length)) {
    chars.push(PWD_ALL[randomInt(PWD_ALL.length)])
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

export async function userRoutes(app: FastifyInstance, prisma = defaultPrisma) {
  const canManageUsers = { preHandler: [app.requirePermission('system:user:manage')] }

  app.get('/api/users', { preHandler: [app.authenticate] }, async (request) => {
    const query = request.query as { includeInactive?: string }
    const canViewAll = hasAnyPermission(request.user, ['system:user:view', 'system:role:manage'])
    const includeInactive = query.includeInactive === 'true' && canViewAll
    const users = await prisma.user.findMany({
      where: includeInactive ? undefined : { isActive: true },
      include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE },
      orderBy: [{ role: 'asc' }, { id: 'asc' }]
    })
    return { items: users.map((u) => formatUser(u)) }
  })

  app.get('/api/users/:id/permissions', { preHandler: [app.authenticate] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效用户 ID' })

    const isSelf = id === request.user.id
    if (!isSelf && !hasAnyPermission(request.user, ['system:user:view', 'system:role:manage'])) {
      return reply.code(403).send({ message: '当前账号无权查看他人权限明细' })
    }

    const detail = await getUserEffectivePermissions(id)
    if (!detail) return reply.code(404).send({ message: '成员不存在' })
    return detail
  })

  app.get('/api/users/suggest-username', canManageUsers, async (request) => {
    const q = request.query as { realName?: string }
    const base = nameToFullPinyinUsername(q.realName || '')
    return { username: base }
  })

  app.post('/api/users', canManageUsers, async (request, reply) => {
    const parsed = createUserSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const username = parsed.data.username?.trim() || nameToFullPinyinUsername(parsed.data.realName)
    const existing = await prisma.user.findUnique({ where: { username } })
    if (existing) {
      return reply.code(409).send({ message: `账号「${username}」已存在` })
    }

    let targetRoleIds: number[] = []
    if (parsed.data.roleIds && parsed.data.roleIds.length > 0) {
      targetRoleIds = Array.from(new Set(parsed.data.roleIds))
    } else if (parsed.data.role === 'ADMIN') {
      const superId = await getSuperAdminRoleId()
      if (superId) targetRoleIds = [superId]
    } else if (!parsed.data.roleIds) {
      const memberId = await getDefaultMemberRoleId()
      if (memberId) targetRoleIds = [memberId]
    }

    const roles =
      targetRoleIds.length > 0
        ? await prisma.role.findMany({
            where: { id: { in: targetRoleIds } },
            select: { id: true, isSuperAdmin: true }
          })
        : []
    if (roles.length !== targetRoleIds.length) {
      return reply.code(400).send({ message: '包含不存在的角色 ID' })
    }

    const includesSuperAdmin = roles.some((r) => r.isSuperAdmin)
    if (includesSuperAdmin && !request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可为新成员分配超级管理员角色' })
    }

    const rawPassword = parsed.data.password || generateTemporaryPassword()
    const passwordHash = await bcrypt.hash(rawPassword, 10)
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          username,
          realName: parsed.data.realName,
          role: includesSuperAdmin ? 'ADMIN' : 'MEMBER',
          passwordHash,
          userRoles:
            targetRoleIds.length > 0
              ? {
                  createMany: {
                    data: targetRoleIds.map((roleId) => ({ roleId })),
                    skipDuplicates: true
                  }
                }
              : undefined
        },
        include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
      })
      return created
    })

    invalidateRbacCache(user.id)
    return reply.code(201).send({ user: formatUser(user), initialPassword: rawPassword })
  })

  app.patch('/api/users/:id', canManageUsers, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效用户 ID' })

    const parsed = updateUserSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.user.findUnique({
      where: { id },
      include: { ...USER_ROLES_INCLUDE }
    })
    if (!existing) return reply.code(404).send({ message: '成员不存在' })

    const existingIsSuperAdmin = existing.userRoles.some((ur) => ur.role.isSuperAdmin)
    if (existingIsSuperAdmin && !request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可修改超级管理员账号信息' })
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
      return reply.code(400).send({ message: '不能停用当前登录的账号' })
    }

    // 解析目标角色集合（优先使用 roleIds，其次向后兼容 legacy role 字段）
    let nextRoleIds: number[] | undefined
    if (parsed.data.roleIds !== undefined) {
      nextRoleIds = Array.from(new Set(parsed.data.roleIds))
    } else if (parsed.data.role !== undefined) {
      const targetRoleId =
        parsed.data.role === 'ADMIN' ? await getSuperAdminRoleId() : await getDefaultMemberRoleId()
      nextRoleIds = targetRoleId ? [targetRoleId] : []
    }

    let nextIsSuperAdmin = existingIsSuperAdmin
    if (nextRoleIds !== undefined) {
      const targetRoles =
        nextRoleIds.length > 0
          ? await prisma.role.findMany({
              where: { id: { in: nextRoleIds } },
              include: { permissions: { select: { permissionCode: true } } }
            })
          : []
      if (targetRoles.length !== nextRoleIds.length) {
        return reply.code(400).send({ message: '包含不存在的角色 ID' })
      }

      nextIsSuperAdmin = targetRoles.some((r) => r.isSuperAdmin)
      if (nextIsSuperAdmin !== existingIsSuperAdmin && !request.user.isSuperAdmin) {
        return reply.code(403).send({ message: '仅超级管理员可分配或撤销超级管理员角色' })
      }

      if (id === request.user.id && existingIsSuperAdmin && !nextIsSuperAdmin) {
        return reply.code(400).send({ message: '不能降级当前登录账号的超级管理员角色' })
      }

      if (id === request.user.id && !request.user.isSuperAdmin) {
        const stillHasUserManage =
          nextIsSuperAdmin ||
          targetRoles.some((r) =>
            r.permissions.some((p) => p.permissionCode === 'system:user:manage')
          )
        if (!stillHasUserManage) {
          return reply
            .code(400)
            .send({ message: '不能移除当前账号自身唯一拥有的「管理团队成员」权限' })
        }
      }
    }

    const willDeactivateSuperAdmin =
      existingIsSuperAdmin &&
      existing.isActive &&
      (parsed.data.isActive === false || !nextIsSuperAdmin)
    if (willDeactivateSuperAdmin) {
      const remaining = await countActiveSuperAdminsExcluding(prisma, [id])
      if (remaining <= 0) {
        return reply.code(400).send({ message: '系统至少需要保留一名启用状态的超级管理员' })
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          ...(parsed.data.username !== undefined ? { username: parsed.data.username } : {}),
          ...(parsed.data.realName !== undefined ? { realName: parsed.data.realName } : {}),
          ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {})
        }
      })

      if (nextRoleIds !== undefined) {
        await tx.userRoleBinding.deleteMany({ where: { userId: id } })
        if (nextRoleIds.length > 0) {
          await tx.userRoleBinding.createMany({
            data: nextRoleIds.map((roleId) => ({ userId: id, roleId })),
            skipDuplicates: true
          })
        }
        await syncLegacyUserRoleColumn(tx, id)
      }

      return tx.user.findUniqueOrThrow({
        where: { id },
        include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
      })
    })

    invalidateRbacCache(id)
    return { user: formatUser(updated) }
  })

  app.post('/api/users/:id/reset-password', canManageUsers, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效用户 ID' })

    const parsed = resetPasswordSchema.safeParse(request.body || {})
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const target = await prisma.user.findUnique({
      where: { id },
      include: { ...USER_ROLES_INCLUDE }
    })
    if (!target) return reply.code(404).send({ message: '成员不存在' })
    if (target.userRoles.some((ur) => ur.role.isSuperAdmin) && !request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可重置超级管理员密码' })
    }

    const nextPwd = parsed.data.password || generateTemporaryPassword()
    const passwordHash = await bcrypt.hash(nextPwd, 10)
    await prisma.user.update({ where: { id }, data: { passwordHash } })
    return { message: '密码已重置', newPassword: nextPwd }
  })
}
