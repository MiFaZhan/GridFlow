import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  ALL_PERMISSION_CODES,
  expandPermissionDependencies,
  getPresetRoleTemplate,
  isValidPermissionCode,
  type PermissionCode,
  type RoleDTO,
  type RoleMemberDTO
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { nameToFullPinyinUsername } from '../../lib/pinyin.js'
import {
  countActiveSuperAdminsExcluding,
  extractRoleSummaries,
  invalidateRbacCache,
  syncLegacyUserRoleColumn,
  USER_ROLES_INCLUDE
} from '../../lib/rbac.js'

const COLOR_REGEX = /^#[0-9a-fA-F]{6}$/
const CODE_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/

const createRoleSchema = z.object({
  name: z.string().trim().min(1, '请输入角色名称').max(64, '角色名称最多 64 个字符'),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(CODE_REGEX, '角色编码仅支持大写字母开头，包含大写字母、数字和下划线（2~64位）')
    .optional()
    .or(z.literal('')),
  description: z.string().trim().max(255).optional().nullable(),
  color: z.string().trim().regex(COLOR_REGEX, '请选择有效的十六进制颜色').default('#2563eb'),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(100),
  copyFromRoleId: z.coerce.number().int().positive().optional().nullable(),
  permissions: z.array(z.string()).optional()
})

const updateRoleSchema = z.object({
  name: z.string().trim().min(1, '请输入角色名称').max(64).optional(),
  description: z.string().trim().max(255).optional().nullable(),
  color: z.string().trim().regex(COLOR_REGEX, '请选择有效的十六进制颜色').optional(),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional()
})

const updatePermissionsSchema = z.object({
  permissions: z.array(z.string())
})

const modifyMembersSchema = z.object({
  userIds: z.array(z.coerce.number().int().positive()).min(1, '请至少选择一名成员')
})

function formatRole(r: {
  id: number
  code: string
  name: string
  description: string | null
  color: string
  isSystem: boolean
  isSuperAdmin: boolean
  sortOrder: number
  createdAt: Date
  updatedAt: Date
  permissions: Array<{ permissionCode: string }>
  _count: { userRoles: number }
}): RoleDTO {
  const perms: PermissionCode[] = r.isSuperAdmin
    ? [...ALL_PERMISSION_CODES]
    : ALL_PERMISSION_CODES.filter((code) =>
        r.permissions.some((p) => p.permissionCode === code)
      )
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    description: r.description,
    color: r.color,
    isSystem: r.isSystem,
    isSuperAdmin: r.isSuperAdmin,
    sortOrder: r.sortOrder,
    permissions: perms,
    userCount: r._count.userRoles,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString()
  }
}

function generateRoleCode(name: string): string {
  const py = nameToFullPinyinUsername(name)
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
  const prefix = py && /^[A-Z]/.test(py) ? py.slice(0, 40) : `ROLE_${py.slice(0, 32)}`
  const base = prefix.length >= 2 ? prefix : 'CUSTOM_ROLE'
  return `${base}_${Date.now().toString(36).toUpperCase().slice(-4)}`.slice(0, 64)
}

async function willActorLoseRoleManagePermission(
  actorId: number,
  targetRoleId: number,
  nextRolePermissions: PermissionCode[] | null,
  removedFromRole = false
): Promise<boolean> {
  const bindings = await prisma.userRoleBinding.findMany({
    where: { userId: actorId },
    include: {
      role: {
        select: {
          id: true,
          isSuperAdmin: true,
          permissions: { select: { permissionCode: true } }
        }
      }
    }
  })

  for (const b of bindings) {
    if (b.role.id === targetRoleId) {
      if (removedFromRole) continue
      if (nextRolePermissions) {
        if (nextRolePermissions.includes('system:role:manage')) return false
        continue
      }
    }
    if (b.role.isSuperAdmin) return false
    if (b.role.permissions.some((p) => p.permissionCode === 'system:role:manage')) return false
  }
  return true
}

export async function roleRoutes(app: FastifyInstance) {
  const canReadRoles = {
    preHandler: [app.requireAnyPermission(['system:role:manage', 'system:user:view'], '角色与权限')]
  }
  const canManageRoles = { preHandler: [app.requirePermission('system:role:manage')] }

  app.get('/api/roles', canReadRoles, async () => {
    const roles = await prisma.role.findMany({
      include: {
        permissions: { select: { permissionCode: true } },
        _count: { select: { userRoles: true } }
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
    })
    return { items: roles.map(formatRole) }
  })

  app.post('/api/roles', canManageRoles, async (request, reply) => {
    const parsed = createRoleSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }
    const d = parsed.data
    const code = d.code && d.code.length > 0 ? d.code : generateRoleCode(d.name)

    const [dupName, dupCode] = await Promise.all([
      prisma.role.findUnique({ where: { name: d.name } }),
      prisma.role.findUnique({ where: { code } })
    ])
    if (dupName) return reply.code(409).send({ message: `角色名称「${d.name}」已存在` })
    if (dupCode) return reply.code(409).send({ message: `角色编码「${code}」已存在` })

    let initialPerms: PermissionCode[] = []
    if (d.copyFromRoleId) {
      const source = await prisma.role.findUnique({
        where: { id: d.copyFromRoleId },
        include: { permissions: { select: { permissionCode: true } } }
      })
      if (!source) return reply.code(404).send({ message: '参考复制的源角色不存在' })
      initialPerms = source.isSuperAdmin
        ? [...ALL_PERMISSION_CODES]
        : expandPermissionDependencies(
            source.permissions
              .map((p) => p.permissionCode)
              .filter((c): c is PermissionCode => isValidPermissionCode(c))
          )
    } else if (d.permissions) {
      const valid = d.permissions.filter((c): c is PermissionCode => isValidPermissionCode(c))
      initialPerms = expandPermissionDependencies(valid)
    }

    const created = await prisma.role.create({
      data: {
        code,
        name: d.name,
        description: d.description || null,
        color: d.color,
        isSystem: false,
        isSuperAdmin: false,
        sortOrder: d.sortOrder,
        permissions:
          initialPerms.length > 0
            ? {
                createMany: {
                  data: initialPerms.map((permissionCode) => ({ permissionCode })),
                  skipDuplicates: true
                }
              }
            : undefined
      },
      include: {
        permissions: { select: { permissionCode: true } },
        _count: { select: { userRoles: true } }
      }
    })

    return reply.code(201).send({ role: formatRole(created) })
  })

  app.patch('/api/roles/:id', canManageRoles, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效角色 ID' })

    const parsed = updateRoleSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const existing = await prisma.role.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '角色不存在' })

    if (existing.isSuperAdmin && !request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可编辑超级管理员角色信息' })
    }

    if (parsed.data.name && parsed.data.name !== existing.name) {
      const dup = await prisma.role.findFirst({
        where: { name: parsed.data.name, id: { not: id } }
      })
      if (dup) return reply.code(409).send({ message: `角色名称「${parsed.data.name}」已被占用` })
    }

    const updated = await prisma.role.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description || null } : {}),
        ...(parsed.data.color !== undefined ? { color: parsed.data.color } : {}),
        ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {})
      },
      include: {
        permissions: { select: { permissionCode: true } },
        _count: { select: { userRoles: true } }
      }
    })
    invalidateRbacCache()
    return { role: formatRole(updated) }
  })

  app.put('/api/roles/:id/permissions', canManageRoles, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效角色 ID' })

    const parsed = updatePermissionsSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: '权限参数格式有误' })
    }

    const existing = await prisma.role.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '角色不存在' })
    if (existing.isSuperAdmin) {
      return reply.code(400).send({ message: '超级管理员默认锁定全量权限，无需单独配置' })
    }

    const validCodes = parsed.data.permissions.filter((c): c is PermissionCode =>
      isValidPermissionCode(c)
    )
    const normalized = expandPermissionDependencies(validCodes)

    if (!request.user.isSuperAdmin) {
      const wouldLockOut = await willActorLoseRoleManagePermission(
        request.user.id,
        id,
        normalized,
        false
      )
      if (wouldLockOut) {
        return reply
          .code(400)
          .send({ message: '不能移除当前账号自身唯一拥有的「角色与权限管理」权限，避免操作锁定' })
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } })
      if (normalized.length > 0) {
        await tx.rolePermission.createMany({
          data: normalized.map((permissionCode) => ({ roleId: id, permissionCode })),
          skipDuplicates: true
        })
      }
      return tx.role.findUniqueOrThrow({
        where: { id },
        include: {
          permissions: { select: { permissionCode: true } },
          _count: { select: { userRoles: true } }
        }
      })
    })

    invalidateRbacCache()
    return { role: formatRole(updated) }
  })

  app.post('/api/roles/:id/reset-default', canManageRoles, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效角色 ID' })

    const existing = await prisma.role.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '角色不存在' })
    if (existing.isSuperAdmin) {
      return reply.code(400).send({ message: '超级管理员已默认锁定全量权限' })
    }

    const tpl = getPresetRoleTemplate(existing.code)
    if (!tpl) {
      return reply.code(400).send({ message: '自定义角色没有系统默认权限模板' })
    }

    const normalized = expandPermissionDependencies(tpl.permissions)
    if (!request.user.isSuperAdmin) {
      const wouldLockOut = await willActorLoseRoleManagePermission(
        request.user.id,
        id,
        normalized,
        false
      )
      if (wouldLockOut) {
        return reply
          .code(400)
          .send({ message: '恢复默认后当前账号将失去「角色与权限管理」权限，已拒绝本次操作' })
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } })
      if (normalized.length > 0) {
        await tx.rolePermission.createMany({
          data: normalized.map((permissionCode) => ({ roleId: id, permissionCode })),
          skipDuplicates: true
        })
      }
      return tx.role.findUniqueOrThrow({
        where: { id },
        include: {
          permissions: { select: { permissionCode: true } },
          _count: { select: { userRoles: true } }
        }
      })
    })

    invalidateRbacCache()
    return { role: formatRole(updated) }
  })

  app.delete('/api/roles/:id', canManageRoles, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效角色 ID' })

    const existing = await prisma.role.findUnique({
      where: { id },
      include: { _count: { select: { userRoles: true } } }
    })
    if (!existing) return reply.code(404).send({ message: '角色不存在' })
    if (existing.isSystem || existing.isSuperAdmin) {
      return reply.code(400).send({ message: '系统内置角色不可删除' })
    }
    if (existing._count.userRoles > 0) {
      return reply.code(400).send({
        message: `该角色当前仍绑定 ${existing._count.userRoles} 位成员，请先在「角色成员」中移出后再删除`
      })
    }

    await prisma.role.delete({ where: { id } })
    invalidateRbacCache()
    return { message: '角色已删除' }
  })

  app.get('/api/roles/:id/members', canManageRoles, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效角色 ID' })

    const role = await prisma.role.findUnique({ where: { id }, select: { id: true } })
    if (!role) return reply.code(404).send({ message: '角色不存在' })

    const users = await prisma.user.findMany({
      where: { userRoles: { some: { roleId: id } } },
      include: { ...USER_ROLES_INCLUDE },
      orderBy: [{ isActive: 'desc' }, { id: 'asc' }]
    })

    const items: RoleMemberDTO[] = users.map((u) => ({
      id: u.id,
      username: u.username,
      realName: u.realName,
      isActive: u.isActive,
      roles: extractRoleSummaries(u.userRoles)
    }))
    return { items }
  })

  app.post('/api/roles/:id/members', canManageRoles, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效角色 ID' })

    const parsed = modifyMembersSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const role = await prisma.role.findUnique({ where: { id } })
    if (!role) return reply.code(404).send({ message: '角色不存在' })
    if (role.isSuperAdmin && !request.user.isSuperAdmin) {
      return reply.code(403).send({ message: '仅超级管理员可向超级管理员角色添加成员' })
    }

    const uniqueUserIds = Array.from(new Set(parsed.data.userIds))
    const validUsers = await prisma.user.findMany({
      where: { id: { in: uniqueUserIds } },
      select: { id: true }
    })
    if (validUsers.length === 0) {
      return reply.code(404).send({ message: '所选成员不存在' })
    }

    await prisma.$transaction(async (tx) => {
      await tx.userRoleBinding.createMany({
        data: validUsers.map((u) => ({ userId: u.id, roleId: id })),
        skipDuplicates: true
      })
      for (const u of validUsers) {
        await syncLegacyUserRoleColumn(tx, u.id)
      }
    })

    invalidateRbacCache()
    return { addedCount: validUsers.length }
  })

  app.delete('/api/roles/:id/members/:userId', canManageRoles, async (request, reply) => {
    const params = request.params as { id: string; userId: string }
    const roleId = Number(params.id)
    const userId = Number(params.userId)
    if (!Number.isInteger(roleId) || !Number.isInteger(userId)) {
      return reply.code(400).send({ message: '无效参数' })
    }

    const role = await prisma.role.findUnique({ where: { id: roleId } })
    if (!role) return reply.code(404).send({ message: '角色不存在' })

    if (role.isSuperAdmin) {
      if (!request.user.isSuperAdmin) {
        return reply.code(403).send({ message: '仅超级管理员可移出超级管理员角色成员' })
      }
      if (userId === request.user.id) {
        return reply.code(400).send({ message: '不能移出当前登录账号的超级管理员角色' })
      }
      const remaining = await countActiveSuperAdminsExcluding(prisma, [userId])
      if (remaining <= 0) {
        return reply.code(400).send({ message: '系统至少需要保留一名启用状态的超级管理员' })
      }
    } else if (!request.user.isSuperAdmin && userId === request.user.id) {
      const wouldLockOut = await willActorLoseRoleManagePermission(
        request.user.id,
        roleId,
        null,
        true
      )
      if (wouldLockOut) {
        return reply
          .code(400)
          .send({ message: '不能将当前账号移出唯一赋予「角色与权限管理」权限的角色' })
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.userRoleBinding.deleteMany({ where: { userId, roleId } })
      await syncLegacyUserRoleColumn(tx, userId)
    })

    invalidateRbacCache(userId)
    return { message: '已移出该角色成员' }
  })
}
