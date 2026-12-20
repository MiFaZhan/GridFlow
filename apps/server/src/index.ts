import { buildApp } from './app.js'
import { env } from './config/env.js'
import { ensureDatabaseSchema } from './lib/db-bootstrap.js'
import { loadWorkItemMeta } from './lib/work-item-meta.js'
import { prisma } from './lib/prisma.js'
import { ensureRbacInitialized } from './lib/rbac.js'
import { ensureDemoPortalInitialized } from './modules/demo-portal/bootstrap.js'
import { ensureBacklogFeedbackItemsRepaired } from './modules/feedback/repair.js'

async function start() {
  try {
    await ensureDatabaseSchema()
    await ensureRbacInitialized()
    await ensureDemoPortalInitialized()
    await ensureBacklogFeedbackItemsRepaired()
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    await prisma.$disconnect()
    process.exit(1)
  }

  await loadWorkItemMeta()

  const app = await buildApp()

  const closeGracefully = async () => {
    await app.close()
    await prisma.$disconnect()
    process.exit(0)
  }

  process.on('SIGINT', closeGracefully)
  process.on('SIGTERM', closeGracefully)

  try {
    await app.listen({ port: env.PORT, host: env.HOST })
    console.log(`ProjManager Server running at http://${env.HOST}:${env.PORT}`)
    if (env.LOGIN_CAPTCHA_IGNORED_DISABLE_FLAG) {
      app.log.warn(
        '检测到生产环境配置了 LOGIN_CAPTCHA_ENABLED=false，出于公网安全策略已强制保持登录滑块验证开启'
      )
    } else if (!env.LOGIN_CAPTCHA_ENABLED) {
      app.log.warn('本地开发环境已通过 LOGIN_CAPTCHA_ENABLED=false 暂时关闭登录滑块验证')
    }
  } catch (err) {
    app.log.error(err)
    await prisma.$disconnect()
    process.exit(1)
  }
}

start()
