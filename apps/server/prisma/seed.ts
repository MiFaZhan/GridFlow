import crypto from 'node:crypto'
import 'dotenv/config'
import bcrypt from 'bcryptjs'
import { PrismaClient, ProjectCategory, UserRole } from '@prisma/client'
import { PRESET_ROLE_TEMPLATES } from '@proj-manager/shared'

const prisma = new PrismaClient()

const DEFAULT_PROJECTS: Array<{ name: string; category: ProjectCategory; color: string }> = [
  { name: '核心产品平台', category: 'PRODUCT', color: '#2563eb' },
  { name: '移动端工作站', category: 'PRODUCT', color: '#0d9488' },
  { name: '开放接口网关', category: 'PRODUCT', color: '#7c3aed' },
  { name: '数据分析中心', category: 'PRODUCT', color: '#0891b2' },
  { name: '基础设施建设', category: 'CUSTOMER', color: '#d97706' }
]

async function main() {
  const configuredPassword = process.env.DEFAULT_ADMIN_PASSWORD?.trim()
  const adminPassword = configuredPassword || crypto.randomBytes(12).toString('base64url')
  const adminRealName = process.env.DEFAULT_ADMIN_NAME?.trim() || '系统管理员'
  const passwordHash = await bcrypt.hash(adminPassword, 10)

  const existingAdmin = await prisma.user.findUnique({ where: { username: 'admin' } })
  const admin = await prisma.user.upsert({
    where: { username: 'admin' },
    update: {},
    create: {
      username: 'admin',
      passwordHash,
      realName: adminRealName,
      role: UserRole.ADMIN,
      isActive: true
    }
  })

  if (!existingAdmin) {
    console.log(`Seeded admin user: ${admin.username} (${admin.realName})`)
    if (!configuredPassword) {
      console.log(`Generated initial admin password (save now): ${adminPassword}`)
    }
  } else {
    console.log(`Admin user already exists: ${admin.username} (${admin.realName})`)
  }

  let superAdminRoleId: number | null = null
  for (const tpl of PRESET_ROLE_TEMPLATES) {
    const existing = await prisma.role.findUnique({ where: { code: tpl.code } })
    const role =
      existing ??
      (await prisma.role.create({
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
        }
      }))
    if (tpl.isSuperAdmin) superAdminRoleId = role.id
  }
  await prisma.systemSetting.upsert({
    where: { key: 'rbac.presets_seeded' },
    update: { value: '1' },
    create: { key: 'rbac.presets_seeded', value: '1' }
  })
  if (superAdminRoleId) {
    await prisma.userRoleBinding.upsert({
      where: { userId_roleId: { userId: admin.id, roleId: superAdminRoleId } },
      update: {},
      create: { userId: admin.id, roleId: superAdminRoleId }
    })
  }
  console.log(`Seeded ${PRESET_ROLE_TEMPLATES.length} preset RBAC roles.`)

  for (let i = 0; i < DEFAULT_PROJECTS.length; i++) {
    const p = DEFAULT_PROJECTS[i]
    await prisma.project.upsert({
      where: { name: p.name },
      update: {},
      create: {
        name: p.name,
        category: p.category,
        color: p.color,
        sortOrder: (i + 1) * 10
      }
    })
  }

  console.log(`Seeded ${DEFAULT_PROJECTS.length} default projects.`)
}

main()
  .catch((err) => {
    console.error('Seed failed:', err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
