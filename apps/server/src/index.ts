import { buildApp } from './app.js'
import { env } from './config/env.js'
import { ensureDatabaseSchema } from './lib/db-bootstrap.js'
import { loadWorkItemMeta } from './lib/work-item-meta.js'
import { prisma } from './lib/prisma.js'
import { ensureRbacInitialized } from './lib/rbac.js'

async function start() {
  try {
    await ensureDatabaseSchema()
    await ensureRbacInitialized()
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
  } catch (err) {
    app.log.error(err)
    await prisma.$disconnect()
    process.exit(1)
  }
}

start()
