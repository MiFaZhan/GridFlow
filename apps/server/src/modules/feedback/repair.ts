import type { Prisma } from '@prisma/client'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { syncFeedbackByIds } from './sync.js'

export const BACKLOG_FEEDBACK_REPAIR_KEY = 'data_repair.20261216_return_backlog_feedback_items'

export interface BacklogFeedbackRepairOptions {
  dryRun?: boolean
  force?: boolean
  silent?: boolean
}

export interface BacklogFeedbackRepairSummary {
  skipped: boolean
  dryRun: boolean
  reason?: string
  repairedWorkItemCount: number
  repairedWorkItemCodes: string[]
  affectedFeedbackIds: number[]
  syncedFeedbackCount: number
  skippedActiveProgressCount: number
  skippedActiveProgressCodes: string[]
  executedAt: string
}

type RepairDbClient = Pick<typeof defaultPrisma, '$transaction' | 'systemSetting' | 'workItem'>

const CANDIDATE_STATUSES = ['UNSCHEDULED', 'NOT_STARTED'] as const

function buildCandidateWhere(): Prisma.WorkItemWhereInput {
  return {
    sprintId: null,
    status: { in: [...CANDIDATE_STATUSES] },
    feedbackLinks: { some: {} },
    logs: { some: { action: 'CREATE_FROM_FEEDBACK' } }
  }
}

function buildSkippedActiveWhere(): Prisma.WorkItemWhereInput {
  return {
    sprintId: null,
    status: { notIn: [...CANDIDATE_STATUSES] },
    feedbackLinks: { some: {} },
    logs: { some: { action: 'CREATE_FROM_FEEDBACK' } }
  }
}

/**
 * 一次性幂等启动修复：
 * 将历史上由客户反馈转入研发、但目前停留在产品待办池（sprintId = null 且未开始开发）的研发需求
 * 退回至客户反馈池（移除误入产品待办池的研发单、解除关联、记录审计日志并同步客户反馈状态回到「已确认待排期」）。
 *
 * 安全边界：
 * - 仅处理由客户反馈转化生成（存在 CREATE_FROM_FEEDBACK 日志）且仍关联客户反馈的需求，绝不误删产品内部需求或手动关联的标准需求；
 * - 仅处理未排期/未开始（UNSCHEDULED / NOT_STARTED）状态，已进入开发/联调/完成/上线态的需求保持不动并输出提示；
 * - 通过 system_settings + InnoDB FOR UPDATE 行锁保证多实例并发与后续重启严格幂等，仅执行一次。
 */
export async function ensureBacklogFeedbackItemsRepaired(
  db: RepairDbClient = defaultPrisma,
  options: BacklogFeedbackRepairOptions = {}
): Promise<BacklogFeedbackRepairSummary> {
  const dryRun = options.dryRun ?? false
  const force = options.force ?? false
  const silent = options.silent ?? false
  const nowIso = new Date().toISOString()

  if (dryRun) {
    const [existing, candidates, skippedActive] = await Promise.all([
      db.systemSetting.findUnique({ where: { key: BACKLOG_FEEDBACK_REPAIR_KEY } }),
      db.workItem.findMany({
        where: buildCandidateWhere(),
        select: {
          id: true,
          code: true,
          feedbackLinks: { select: { feedbackId: true } }
        },
        orderBy: { id: 'asc' }
      }),
      db.workItem.findMany({
        where: buildSkippedActiveWhere(),
        select: { id: true, code: true },
        orderBy: { id: 'asc' }
      })
    ])

    const affectedFeedbackIds = Array.from(
      new Set(candidates.flatMap((item) => item.feedbackLinks.map((l) => l.feedbackId)))
    ).sort((a, b) => a - b)

    return {
      skipped: false,
      dryRun: true,
      reason: existing?.value?.trim() ? 'already_executed_previously' : undefined,
      repairedWorkItemCount: candidates.length,
      repairedWorkItemCodes: candidates.map((c) => c.code),
      affectedFeedbackIds,
      syncedFeedbackCount: 0,
      skippedActiveProgressCount: skippedActive.length,
      skippedActiveProgressCodes: skippedActive.map((s) => s.code),
      executedAt: nowIso
    }
  }

  if (!force) {
    const existing = await db.systemSetting.findUnique({
      where: { key: BACKLOG_FEEDBACK_REPAIR_KEY }
    })
    if (existing?.value?.trim()) {
      return {
        skipped: true,
        dryRun: false,
        reason: 'already_executed',
        repairedWorkItemCount: 0,
        repairedWorkItemCodes: [],
        affectedFeedbackIds: [],
        syncedFeedbackCount: 0,
        skippedActiveProgressCount: 0,
        skippedActiveProgressCodes: [],
        executedAt: nowIso
      }
    }
  }

  const summary = await db.$transaction(async (tx) => {
    const rawTx = tx as Prisma.TransactionClient & {
      $executeRaw?: Prisma.TransactionClient['$executeRaw']
      $queryRaw?: Prisma.TransactionClient['$queryRaw']
    }

    if (typeof rawTx.$executeRaw === 'function' && typeof rawTx.$queryRaw === 'function') {
      await rawTx.$executeRaw`
        INSERT IGNORE INTO system_settings (\`key\`, \`value\`, \`updated_at\`)
        VALUES (${BACKLOG_FEEDBACK_REPAIR_KEY}, '', NOW(3))`

      const rows = await rawTx.$queryRaw<Array<{ value: string }>>`
        SELECT \`value\` AS value FROM system_settings WHERE \`key\` = ${BACKLOG_FEEDBACK_REPAIR_KEY} FOR UPDATE`

      if (!force && rows[0]?.value?.trim()) {
        return {
          skipped: true,
          dryRun: false,
          reason: 'already_executed',
          repairedWorkItemCount: 0,
          repairedWorkItemCodes: [],
          affectedFeedbackIds: [],
          syncedFeedbackCount: 0,
          skippedActiveProgressCount: 0,
          skippedActiveProgressCodes: [],
          executedAt: nowIso
        } satisfies BacklogFeedbackRepairSummary
      }
    } else if (!force) {
      const existing = await tx.systemSetting.findUnique({
        where: { key: BACKLOG_FEEDBACK_REPAIR_KEY }
      })
      if (existing?.value?.trim()) {
        return {
          skipped: true,
          dryRun: false,
          reason: 'already_executed',
          repairedWorkItemCount: 0,
          repairedWorkItemCodes: [],
          affectedFeedbackIds: [],
          syncedFeedbackCount: 0,
          skippedActiveProgressCount: 0,
          skippedActiveProgressCodes: [],
          executedAt: nowIso
        } satisfies BacklogFeedbackRepairSummary
      }
    }

    const [candidates, skippedActive] = await Promise.all([
      tx.workItem.findMany({
        where: buildCandidateWhere(),
        select: {
          id: true,
          code: true,
          feedbackLinks: { select: { feedbackId: true } }
        },
        orderBy: { id: 'asc' }
      }),
      tx.workItem.findMany({
        where: buildSkippedActiveWhere(),
        select: { id: true, code: true },
        orderBy: { id: 'asc' }
      })
    ])

    const affectedFeedbackIdSet = new Set<number>()
    const feedbackLogs: Prisma.CustomerFeedbackLogCreateManyInput[] = []
    for (const item of candidates) {
      for (const link of item.feedbackLinks) {
        affectedFeedbackIdSet.add(link.feedbackId)
        feedbackLogs.push({
          feedbackId: link.feedbackId,
          operatorId: null,
          operatorLabel: '系统启动修复',
          action: 'RETURN_TO_FEEDBACK_POOL',
          fieldName: '退回客户反馈池',
          oldValue: `产品待办 · ${item.code}`,
          newValue: '历史误入产品待办池的客户反馈需求已自动退回客户反馈池'
        })
      }
    }

    const candidateIds = candidates.map((c) => c.id)
    const repairedWorkItemCodes = candidates.map((c) => c.code)
    const affectedFeedbackIds = Array.from(affectedFeedbackIdSet).sort((a, b) => a - b)
    let syncedFeedbackCount = 0

    if (candidateIds.length > 0) {
      await tx.workItem.deleteMany({ where: { id: { in: candidateIds } } })
      if (feedbackLogs.length > 0) {
        await tx.customerFeedbackLog.createMany({ data: feedbackLogs })
      }
      syncedFeedbackCount = await syncFeedbackByIds(
        tx,
        affectedFeedbackIds,
        null,
        '系统启动修复',
        '历史待办数据自动退回客户反馈池'
      )
    }

    const skippedActiveProgressCodes = skippedActive.map((s) => s.code)
    const receipt = {
      executedAt: nowIso,
      repairedWorkItemCount: candidateIds.length,
      repairedWorkItemCodes: repairedWorkItemCodes.slice(0, 200),
      affectedFeedbackCount: affectedFeedbackIds.length,
      syncedFeedbackCount,
      skippedActiveProgressCount: skippedActive.length,
      skippedActiveProgressCodes: skippedActiveProgressCodes.slice(0, 100)
    }

    await tx.systemSetting.upsert({
      where: { key: BACKLOG_FEEDBACK_REPAIR_KEY },
      update: { value: JSON.stringify(receipt) },
      create: { key: BACKLOG_FEEDBACK_REPAIR_KEY, value: JSON.stringify(receipt) }
    })

    return {
      skipped: false,
      dryRun: false,
      repairedWorkItemCount: candidateIds.length,
      repairedWorkItemCodes,
      affectedFeedbackIds,
      syncedFeedbackCount,
      skippedActiveProgressCount: skippedActive.length,
      skippedActiveProgressCodes,
      executedAt: nowIso
    } satisfies BacklogFeedbackRepairSummary
  })

  if (!silent && !summary.skipped) {
    if (summary.repairedWorkItemCount > 0) {
      const preview = summary.repairedWorkItemCodes.slice(0, 10).join('、')
      const suffix =
        summary.repairedWorkItemCodes.length > 10
          ? ` 等 ${summary.repairedWorkItemCodes.length} 条`
          : ''
      console.log(
        `[Feedback Repair] 启动修复完成：已将 ${summary.repairedWorkItemCount} 条产品待办中的客户反馈需求退回客户反馈池（涉及 ${summary.affectedFeedbackIds.length} 条客户反馈，状态同步 ${summary.syncedFeedbackCount} 条，编号：${preview}${suffix}）`
      )
    } else {
      console.log('[Feedback Repair] 启动巡检完成：产品待办池中无待退回的客户反馈需求（已写入修复基线）')
    }
    if (summary.skippedActiveProgressCount > 0) {
      const preview = summary.skippedActiveProgressCodes.slice(0, 10).join('、')
      console.warn(
        `[Feedback Repair] 跳过 ${summary.skippedActiveProgressCount} 条处于进行中/已完成状态的待办反馈需求（${preview}），如需退回可在「产品待办」页手动执行「退回客户反馈池」`
      )
    }
  }

  return summary
}
