import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const serverDir = path.resolve(__dirname, '..')
const srcRepair = path.resolve(serverDir, 'src/modules/feedback/repair.ts')
const srcPrisma = path.resolve(serverDir, 'src/lib/prisma.ts')
const distRepair = path.resolve(serverDir, 'dist/modules/feedback/repair.js')
const distPrisma = path.resolve(serverDir, 'dist/lib/prisma.js')

const args = new Set(process.argv.slice(2))
const useDist =
  (process.env.NODE_ENV === 'production' && fs.existsSync(distRepair)) || !fs.existsSync(srcRepair)

if (!useDist && process.env.__PM_REPAIR_TSX !== '1') {
  const res = spawnSync(
    process.execPath,
    ['--import', 'tsx', __filename, ...process.argv.slice(2)],
    {
      cwd: serverDir,
      stdio: 'inherit',
      env: { ...process.env, __PM_REPAIR_TSX: '1' }
    }
  )
  if (res.error) throw res.error
  process.exit(res.status ?? 0)
}

const [{ ensureBacklogFeedbackItemsRepaired }, { prisma }] = await Promise.all([
  import(pathToFileURL(useDist ? distRepair : srcRepair).href),
  import(pathToFileURL(useDist ? distPrisma : srcPrisma).href)
])

const dryRun = args.has('--dry-run')
const force = args.has('--force')

try {
  const summary = await ensureBacklogFeedbackItemsRepaired(prisma, {
    dryRun,
    force,
    silent: true
  })

  if (dryRun) {
    console.log(
      `[Feedback Repair][DRY-RUN] 待退回产品待办客户反馈需求：${summary.repairedWorkItemCount} 条（涉及 ${summary.affectedFeedbackIds.length} 条客户反馈）`
    )
    if (summary.reason === 'already_executed_previously') {
      console.log('[Feedback Repair][DRY-RUN] 提示：该库已存在历史修复记录，如需强制再次执行请附加 --force')
    }
    if (summary.repairedWorkItemCodes.length > 0) {
      console.log('[Feedback Repair][DRY-RUN] 待退回编号：' + summary.repairedWorkItemCodes.join('、'))
    }
    if (summary.skippedActiveProgressCount > 0) {
      console.log(
        `[Feedback Repair][DRY-RUN] 跳过进行中/已完成需求 ${summary.skippedActiveProgressCount} 条：` +
          summary.skippedActiveProgressCodes.join('、')
      )
    }
  } else if (summary.skipped) {
    console.log('[Feedback Repair] 该库已完成过历史修复，已幂等跳过（如需重新扫描执行可附加 --force）')
  } else {
    console.log(
      `[Feedback Repair] 执行完成：已退回 ${summary.repairedWorkItemCount} 条产品待办中的客户反馈需求（涉及 ${summary.affectedFeedbackIds.length} 条客户反馈，状态同步 ${summary.syncedFeedbackCount} 条）`
    )
    if (summary.repairedWorkItemCodes.length > 0) {
      console.log('[Feedback Repair] 已退回编号：' + summary.repairedWorkItemCodes.join('、'))
    }
    if (summary.skippedActiveProgressCount > 0) {
      console.log(
        `[Feedback Repair] 跳过进行中/已完成需求 ${summary.skippedActiveProgressCount} 条：` +
          summary.skippedActiveProgressCodes.join('、')
      )
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
