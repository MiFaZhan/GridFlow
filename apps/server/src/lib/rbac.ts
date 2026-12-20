import type { Prisma } from '@prisma/client'
import {
  ALL_PERMISSION_CODES,
  PRESET_ROLE_TEMPLATES,
  isValidPermissionCode,
  type PermissionCode,
  type RoleSummaryDTO,
  type UserEffectivePermissionsDTO
} from '@proj-manager/shared'
import { prisma } from './prisma.js'

const RBAC_PRESETS_SEEDED_KEY = 'rbac.presets_seeded'
const RBAC_FEEDBACK_GRANULARITY_V1_KEY = 'rbac.migration.feedback_granularity_v1'
const RBAC_HELP_CENTER_V1_KEY = 'rbac.migration.help_center_v1'
const RBAC_APP_RELEASE_V1_KEY = 'rbac.migration.app_release_v1'
const CACHE_TTL_MS = 30_000

export interface ResolvedUserAuth {
  id: number
  username: string
  realName: string
  role: 'ADMIN' | 'MEMBER'
  isActive: boolean
  isSuperAdmin: boolean
  roles: RoleSummaryDTO[]
  permissions: PermissionCode[]
}

interface CacheEntry {
  expiresAt: number
  data: ResolvedUserAuth
}

const userAuthCache = new Map<number, CacheEntry>()

export function invalidateRbacCache(userId?: number) {
  if (typeof userId === 'number') {
    userAuthCache.delete(userId)
  } else {
    userAuthCache.clear()
  }
}

export const USER_ROLES_INCLUDE = {
  userRoles: {
    include: {
      role: {
        select: {
          id: true,
          code: true,
          name: true,
          color: true,
          isSystem: true,
          isSuperAdmin: true,
          sortOrder: true
        }
      }
    }
  }
} as const

export function sortRoleSummaries<T extends { sortOrder?: number; id: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100) || a.id - b.id)
}

export function extractRoleSummaries(
  userRoles?: Array<{
    role: RoleSummaryDTO & { sortOrder?: number }
  }> | null
): RoleSummaryDTO[] {
  if (!userRoles || userRoles.length === 0) return []
  return sortRoleSummaries(userRoles.map((ur) => ur.role)).map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    color: r.color,
    isSystem: r.isSystem,
    isSuperAdmin: r.isSuperAdmin
  }))
}

/**
 * 服务启动时幂等初始化 RBAC 角色与权限，并将历史未绑定角色的用户平滑迁移到对应内置角色。
 */
export async function ensureRbacInitialized(): Promise<void> {
  const presetsSetting = await prisma.systemSetting.findUnique({
    where: { key: RBAC_PRESETS_SEEDED_KEY }
  })
  const needOptionalPresets = !presetsSetting

  const existingRoles = await prisma.role.findMany({
    select: { id: true, code: true, isSuperAdmin: true }
  })
  const existingByCode = new Map(existingRoles.map((r) => [r.code, r]))

  for (const tpl of PRESET_ROLE_TEMPLATES) {
    // 系统核心内置角色（SUPER_ADMIN / MEMBER）始终保证存在；可选参考模板仅在首次初始化时创建
    if (!tpl.isSystem && !needOptionalPresets) continue
    if (existingByCode.has(tpl.code)) continue

    const created = await prisma.role.create({
      data: {
        code: tpl.code,
        name: tpl.name,
        description: tpl.description,
        color: tpl.color,
        isSystem: tpl.isSystem,
        isSuperAdmin: tpl.isSuperAdmin,
        sortOrder: tpl.sortOrder,
        permissions:
          tpl.isSuperAdmin || tpl.permissions.length === 0
            ? undefined
            : {
                createMany: {
                  data: tpl.permissions.map((permissionCode) => ({ permissionCode })),
                  skipDuplicates: true
                }
              }
      },
      select: { id: true, code: true, isSuperAdmin: true }
    })
    existingByCode.set(created.code, created)
  }

  if (needOptionalPresets) {
    await prisma.systemSetting.upsert({
      where: { key: RBAC_PRESETS_SEEDED_KEY },
      update: { value: '1' },
      create: { key: RBAC_PRESETS_SEEDED_KEY, value: '1' }
    })
  }

  // 一次性幂等升级：将客户反馈旧粗粒度权限平滑继承到细化子权限，避免生产存量角色掉权
  const fbMigrated = await prisma.systemSetting.findUnique({
    where: { key: RBAC_FEEDBACK_GRANULARITY_V1_KEY }
  })
  if (!fbMigrated) {
    const rolesWithPerms = await prisma.role.findMany({
      where: { isSuperAdmin: false },
      select: {
        id: true,
        code: true,
        permissions: { select: { permissionCode: true } }
      }
    })
    const additions: Array<{ roleId: number; permissionCode: PermissionCode }> = []

    for (const r of rolesWithPerms) {
      const owned = new Set(r.permissions.map((p) => p.permissionCode))
      const grant = (code: PermissionCode) => {
        if (!owned.has(code)) {
          owned.add(code)
          additions.push({ roleId: r.id, permissionCode: code })
        }
      }

      if (owned.has('feedback:review')) {
        grant('feedback:convert')
        grant('feedback:delete')
      }
      if (owned.has('feedback:board:manage')) {
        grant('feedback:share:manage')
        grant('feedback:release:manage')
        grant('feedback:import')
        // 自定义非 PM 角色如原先拥有完整反馈本管理权，保留高危子权限避免突然失权
        if (r.code !== 'PM') {
          grant('feedback:board:delete')
          grant('feedback:tencent_docs:auth')
        }
      }
      if (
        owned.has('feedback:export') &&
        r.code !== 'VIEWER' &&
        (owned.has('feedback:submit') || owned.has('feedback:review'))
      ) {
        grant('feedback:export_internal')
      }
    }

    if (additions.length > 0) {
      await prisma.rolePermission.createMany({
        data: additions,
        skipDuplicates: true
      })
      console.log(`[RBAC] 客户反馈权限细化迁移完成，为存量角色平滑补齐 ${additions.length} 条子权限`)
    }
    await prisma.systemSetting.upsert({
      where: { key: RBAC_FEEDBACK_GRANULARITY_V1_KEY },
      update: { value: '1' },
      create: { key: RBAC_FEEDBACK_GRANULARITY_V1_KEY, value: '1' }
    })
  }

  // 一次性幂等升级：为存量预置角色补齐帮助中心默认权限
  const helpMigrated = await prisma.systemSetting.findUnique({
    where: { key: RBAC_HELP_CENTER_V1_KEY }
  })
  if (!helpMigrated) {
    const rolesWithPerms = await prisma.role.findMany({
      where: { isSuperAdmin: false, code: { in: ['PM', 'MEMBER', 'VIEWER'] } },
      select: {
        id: true,
        code: true,
        permissions: { select: { permissionCode: true } }
      }
    })
    const additions: Array<{ roleId: number; permissionCode: PermissionCode }> = []
    for (const r of rolesWithPerms) {
      const owned = new Set(r.permissions.map((p) => p.permissionCode))
      const defaults: PermissionCode[] =
        r.code === 'PM'
          ? [
              'help:doc:view',
              'help:doc:manage',
              'help:release:view',
              'help:release:manage',
              'help:site:view',
              'help:site:manage'
            ]
          : r.code === 'MEMBER'
            ? ['help:doc:view', 'help:doc:manage', 'help:release:view', 'help:release:manage', 'help:site:view']
            : ['help:doc:view', 'help:release:view', 'help:site:view']
      for (const code of defaults) {
        if (!owned.has(code)) {
          additions.push({ roleId: r.id, permissionCode: code })
        }
      }
    }
    if (additions.length > 0) {
      await prisma.rolePermission.createMany({
        data: additions,
        skipDuplicates: true
      })
      console.log(`[RBAC] 帮助中心权限迁移完成，为存量预置角色补齐 ${additions.length} 条权限`)
    }
    await prisma.systemSetting.upsert({
      where: { key: RBAC_HELP_CENTER_V1_KEY },
      update: { value: '1' },
      create: { key: RBAC_HELP_CENTER_V1_KEY, value: '1' }
    })
  }

  // 一次性幂等升级：为存量预置角色补齐应用版本热更新默认权限
  const appReleaseMigrated = await prisma.systemSetting.findUnique({
    where: { key: RBAC_APP_RELEASE_V1_KEY }
  })
  if (!appReleaseMigrated) {
    const rolesWithPerms = await prisma.role.findMany({
      where: { isSuperAdmin: false, code: { in: ['PM', 'OPS', 'MEMBER'] } },
      select: {
        id: true,
        code: true,
        permissions: { select: { permissionCode: true } }
      }
    })
    const additions: Array<{ roleId: number; permissionCode: PermissionCode }> = []
    for (const r of rolesWithPerms) {
      const owned = new Set(r.permissions.map((p) => p.permissionCode))
      const defaults: PermissionCode[] =
        r.code === 'PM' || r.code === 'OPS'
          ? ['release:app:view', 'release:app:manage']
          : ['release:app:view']
      for (const code of defaults) {
        if (!owned.has(code)) {
          additions.push({ roleId: r.id, permissionCode: code })
        }
      }
    }
    if (additions.length > 0) {
      await prisma.rolePermission.createMany({
        data: additions,
        skipDuplicates: true
      })
      console.log(`[RBAC] 应用热更新权限迁移完成，为存量预置角色补齐 ${additions.length} 条权限`)
    }
    await prisma.systemSetting.upsert({
      where: { key: RBAC_APP_RELEASE_V1_KEY },
      update: { value: '1' },
      create: { key: RBAC_APP_RELEASE_V1_KEY, value: '1' }
    })
  }

  const superAdminRole =
    existingByCode.get('SUPER_ADMIN') ??
    (await prisma.role.findFirst({ where: { isSuperAdmin: true }, select: { id: true, code: true, isSuperAdmin: true } }))
  const memberRole =
    existingByCode.get('MEMBER') ??
    (await prisma.role.findFirst({ where: { code: 'MEMBER' }, select: { id: true, code: true, isSuperAdmin: true } }))

  if (!superAdminRole || !memberRole) return

  // 将所有尚未配置 user_roles 的历史用户按原 users.role 平滑补齐绑定
  const usersWithoutRoles = await prisma.user.findMany({
    where: { userRoles: { none: {} } },
    select: { id: true, role: true }
  })

  if (usersWithoutRoles.length > 0) {
    await prisma.userRoleBinding.createMany({
      data: usersWithoutRoles.map((u) => ({
        userId: u.id,
        roleId: u.role === 'ADMIN' ? superAdminRole.id : memberRole.id
      })),
      skipDuplicates: true
    })
    console.log(`[RBAC] 已为 ${usersWithoutRoles.length} 位历史用户自动迁移角色绑定`)
  }

  invalidateRbacCache()
}

export async function getDefaultMemberRoleId(
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number | null> {
  const role = await db.role.findUnique({ where: { code: 'MEMBER' }, select: { id: true } })
  return role?.id ?? null
}

export async function getSuperAdminRoleId(
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number | null> {
  const role = await db.role.findFirst({ where: { isSuperAdmin: true }, select: { id: true } })
  return role?.id ?? null
}

export async function assignDefaultMemberRole(
  db: Prisma.TransactionClient | typeof prisma,
  userId: number
): Promise<void> {
  const memberRoleId = await getDefaultMemberRoleId(db)
  if (!memberRoleId) throw new Error('默认成员角色未初始化')
  await db.userRoleBinding.upsert({
    where: { userId_roleId: { userId, roleId: memberRoleId } },
    update: {},
    create: { userId, roleId: memberRoleId }
  })
}

export async function syncLegacyUserRoleColumn(
  db: Prisma.TransactionClient | typeof prisma,
  userId: number
): Promise<'ADMIN' | 'MEMBER'> {
  const superAdminBinding = await db.userRoleBinding.findFirst({
    where: { userId, role: { isSuperAdmin: true } },
    select: { roleId: true }
  })
  const nextLegacyRole: 'ADMIN' | 'MEMBER' = superAdminBinding ? 'ADMIN' : 'MEMBER'
  await db.user.update({
    where: { id: userId },
    data: { role: nextLegacyRole }
  })
  return nextLegacyRole
}

export async function countActiveSuperAdminsExcluding(
  db: Prisma.TransactionClient | typeof prisma,
  excludedUserIds: number[]
): Promise<number> {
  return db.user.count({
    where: {
      isActive: true,
      ...(excludedUserIds.length > 0 ? { id: { notIn: excludedUserIds } } : {}),
      userRoles: {
        some: {
          role: { isSuperAdmin: true }
        }
      }
    }
  })
}

export async function resolveUserAuth(userId: number, bypassCache = false): Promise<ResolvedUserAuth | null> {
  const now = Date.now()
  if (!bypassCache) {
    const cached = userAuthCache.get(userId)
    if (cached && cached.expiresAt > now) {
      return cached.data
    }
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      realName: true,
      role: true,
      isActive: true,
      userRoles: {
        include: {
          role: {
            select: {
              id: true,
              code: true,
              name: true,
              color: true,
              isSystem: true,
              isSuperAdmin: true,
              sortOrder: true,
              permissions: {
                select: { permissionCode: true }
              }
            }
          }
        }
      }
    }
  })

  if (!dbUser) {
    userAuthCache.delete(userId)
    return null
  }

  const sortedRoles = sortRoleSummaries(dbUser.userRoles.map((ur) => ur.role))
  const isSuperAdmin = sortedRoles.some((r) => r.isSuperAdmin)
  const roles: RoleSummaryDTO[] = sortedRoles.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    color: r.color,
    isSystem: r.isSystem,
    isSuperAdmin: r.isSuperAdmin
  }))

  let permissions: PermissionCode[]
  if (isSuperAdmin) {
    permissions = [...ALL_PERMISSION_CODES]
  } else {
    const permSet = new Set<PermissionCode>()
    for (const r of sortedRoles) {
      for (const p of r.permissions) {
        if (isValidPermissionCode(p.permissionCode)) {
          permSet.add(p.permissionCode)
        }
      }
    }
    permissions = ALL_PERMISSION_CODES.filter((c) => permSet.has(c))
  }

  const resolved: ResolvedUserAuth = {
    id: dbUser.id,
    username: dbUser.username,
    realName: dbUser.realName,
    role: isSuperAdmin ? 'ADMIN' : 'MEMBER',
    isActive: dbUser.isActive,
    isSuperAdmin,
    roles,
    permissions
  }

  userAuthCache.set(userId, {
    expiresAt: now + CACHE_TTL_MS,
    data: resolved
  })
  return resolved
}

export async function getUserEffectivePermissions(
  userId: number
): Promise<UserEffectivePermissionsDTO | null> {
  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      userRoles: {
        include: {
          role: {
            select: {
              id: true,
              code: true,
              name: true,
              color: true,
              isSystem: true,
              isSuperAdmin: true,
              sortOrder: true,
              permissions: { select: { permissionCode: true } }
            }
          }
        }
      }
    }
  })
  if (!dbUser) return null

  const sortedRoles = sortRoleSummaries(dbUser.userRoles.map((ur) => ur.role))
  const roles: RoleSummaryDTO[] = sortedRoles.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    color: r.color,
    isSystem: r.isSystem,
    isSuperAdmin: r.isSuperAdmin
  }))

  const isSuperAdmin = sortedRoles.some((r) => r.isSuperAdmin)
  const sources: Partial<Record<PermissionCode, RoleSummaryDTO[]>> = {}
  const permSet = new Set<PermissionCode>()

  for (const r of sortedRoles) {
    const summary: RoleSummaryDTO = {
      id: r.id,
      code: r.code,
      name: r.name,
      color: r.color,
      isSystem: r.isSystem,
      isSuperAdmin: r.isSuperAdmin
    }
    const roleCodes: PermissionCode[] = r.isSuperAdmin
      ? [...ALL_PERMISSION_CODES]
      : r.permissions
          .map((p) => p.permissionCode)
          .filter((c): c is PermissionCode => isValidPermissionCode(c))
    for (const code of roleCodes) {
      permSet.add(code)
      if (!sources[code]) sources[code] = []
      sources[code]!.push(summary)
    }
  }

  return {
    userId: dbUser.id,
    isSuperAdmin,
    roles,
    permissions: isSuperAdmin ? [...ALL_PERMISSION_CODES] : ALL_PERMISSION_CODES.filter((c) => permSet.has(c)),
    sources
  }
}
