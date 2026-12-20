import type { FastifyInstance } from 'fastify'
import dayjs from 'dayjs'
import { env } from '../config/env.js'
import {
  IMPORT_RECEIPT_PREFIX,
  IMPORT_RECEIPT_RETENTION_DAYS,
  LEGACY_EXCEL_IMPORT_PREFIX
} from './idempotency.js'
import { prisma as defaultPrisma } from './prisma.js'
import { purgeExpiredHelpExports } from '../modules/help/export-worker.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** 清理超过保留期限的登录日志、操作日志以及导入幂等回执 */
export async function purgeExpiredLogs(
  retentionDays = env.LOG_RETENTION_DAYS,
  db = defaultPrisma,
  receiptRetentionDays = IMPORT_RECEIPT_RETENTION_DAYS
) {
  const cutoff = dayjs().subtract(retentionDays, 'day').startOf('day').toDate()
  const receiptCutoff = dayjs().subtract(receiptRetentionDays, 'day').startOf('day').toDate()
  const demoHealthCutoff = dayjs().subtract(30, 'day').startOf('day').toDate()
  const [login, operation, importReceipts, demoHealthLogs] = await Promise.all([
    db.loginLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.operationLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.systemSetting.deleteMany({
      where: {
        updatedAt: { lt: receiptCutoff },
        OR: [
          { key: { startsWith: IMPORT_RECEIPT_PREFIX } },
          { key: { startsWith: LEGACY_EXCEL_IMPORT_PREFIX } }
        ]
      }
    }),
    db.demoPortalHealthLog
      ? db.demoPortalHealthLog.deleteMany({ where: { checkedAt: { lt: demoHealthCutoff } } })
      : Promise.resolve({ count: 0 })
  ])
  return {
    login: login.count,
    operation: operation.count,
    importReceipts: importReceipts.count,
    demoHealthLogs: demoHealthLogs.count,
    cutoff,
    receiptCutoff
  }
}

/** 服务就绪后清理一次，此后每 24 小时清理一次 */
export function registerLogRetention(app: FastifyInstance) {
  let timer: NodeJS.Timeout | null = null

  const run = async () => {
    try {
      const res = await purgeExpiredLogs()
      const expiredExports = await purgeExpiredHelpExports()
      if (res.login || res.operation || res.importReceipts || expiredExports) {
        app.log.info(
          { ...res, expiredExports },
          `已清理超过 ${env.LOG_RETENTION_DAYS} 天的登录/操作日志、导入回执与过期帮助导出文件`
        )
      }
    } catch (err) {
      app.log.error({ err }, '清理过期登录/操作日志失败')
    }
  }

  app.addHook('onReady', async () => {
    void run()
    timer = setInterval(() => void run(), DAY_MS)
    timer.unref()
  })
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer)
  })
}
