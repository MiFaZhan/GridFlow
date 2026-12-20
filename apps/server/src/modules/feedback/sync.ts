import type { Prisma } from '@prisma/client'
import {
  getFeedbackStatusMeta,
  type FeedbackStatus,
  type WorkItemStatus
} from '@proj-manager/shared'

type DbClient = Prisma.TransactionClient

interface LinkedWorkItemState {
  status: WorkItemStatus
  sprintId: number | null
}

/**
 * 根据关联的研发需求集合，推导客户反馈应当处于的进展状态。
 */
export function deriveFeedbackStatusFromWorkItems(
  workItems: LinkedWorkItemState[],
  autoReleaseOnWorkItemsDone: boolean
): FeedbackStatus | null {
  if (workItems.length === 0) return null

  const allReleased = workItems.every((w) => w.status === 'RELEASED')
  if (allReleased) {
    return autoReleaseOnWorkItemsDone ? 'RELEASED' : 'COMPLETED'
  }

  const allCompletedOrReleased = workItems.every((w) =>
    w.status === 'COMPLETED' || w.status === 'PENDING_RELEASE' || w.status === 'RELEASED'
  )
  if (allCompletedOrReleased) {
    return 'COMPLETED'
  }

  const anyInProgress = workItems.some((w) =>
    w.status === 'IN_PROGRESS' ||
    w.status === 'INTEGRATING' ||
    w.status === 'COMPLETED' ||
    w.status === 'PENDING_RELEASE' ||
    w.status === 'RELEASED'
  )
  if (anyInProgress) {
    return 'IN_PROGRESS'
  }

  const anyScheduled = workItems.some((w) => w.sprintId !== null || w.status === 'NOT_STARTED')
  if (anyScheduled) {
    return 'SCHEDULED'
  }

  return 'CONFIRMED'
}

/**
 * 同步单条客户反馈的状态（当绑定/解绑需求或关联需求状态/排期变更时调用）。
 */
export async function syncFeedbackStatusById(
  tx: DbClient,
  feedbackId: number,
  operatorId: number | null,
  operatorLabel: string,
  reason = '关联研发需求进展联动'
): Promise<boolean> {
  const feedback = await tx.customerFeedbackItem.findUnique({
    where: { id: feedbackId },
    select: {
      id: true,
      status: true,
      autoSyncStatus: true,
      closedAt: true,
      board: { select: { autoReleaseOnWorkItemsDone: true } },
      workItemLinks: {
        select: {
          workItem: { select: { status: true, sprintId: true } }
        }
      }
    }
  })

  if (!feedback || !feedback.autoSyncStatus) return false
  // 人工置为终态（已上线 / 暂缓 / 不处理）时不再被自动覆写
  if (feedback.status === 'DEFERRED' || feedback.status === 'REJECTED' || feedback.status === 'RELEASED') {
    return false
  }

  const linkedStates = feedback.workItemLinks.map((l) => l.workItem)
  let nextStatus = deriveFeedbackStatusFromWorkItems(
    linkedStates,
    feedback.board.autoReleaseOnWorkItemsDone
  )
  // 当最后一条关联研发需求被删除或解绑后，若仍停留在研发推进态，自动回退为「已确认」避免卡死
  if (
    nextStatus === null &&
    linkedStates.length === 0 &&
    (feedback.status === 'SCHEDULED' || feedback.status === 'IN_PROGRESS' || feedback.status === 'COMPLETED')
  ) {
    nextStatus = 'CONFIRMED'
  }
  if (!nextStatus || nextStatus === feedback.status) return false

  await tx.customerFeedbackItem.update({
    where: { id: feedback.id },
    data: {
      status: nextStatus,
      closedAt: nextStatus === 'RELEASED' ? new Date() : feedback.closedAt
    }
  })

  await tx.customerFeedbackLog.create({
    data: {
      feedbackId: feedback.id,
      operatorId,
      operatorLabel: operatorLabel || '系统自动联动',
      action: 'AUTO_SYNC_STATUS',
      fieldName: '反馈状态',
      oldValue: getFeedbackStatusMeta(feedback.status).label,
      newValue: `${getFeedbackStatusMeta(nextStatus).label}（${reason}）`
    }
  })

  return true
}

/**
 * 当一条或多条研发需求发生状态/排期变更后，自动同步所有关联的客户反馈状态。
 */
export async function syncFeedbackStatusesByWorkItems(
  tx: DbClient,
  workItemIds: number[],
  operatorId: number | null,
  operatorLabel: string
): Promise<number> {
  const ids = await feedbackIdsForWorkItems(tx, workItemIds)
  return syncFeedbackByIds(tx, ids, operatorId, operatorLabel)
}

export async function feedbackIdsForWorkItems(tx: DbClient, workItemIds: number[]) {
  if (workItemIds.length === 0) return []
  const links = await tx.feedbackWorkItemLink.findMany({
    where: { workItemId: { in: workItemIds } },
    select: { feedbackId: true },
    distinct: ['feedbackId']
  })
  return links.map(link => link.feedbackId).sort((a, b) => a - b)
}

export async function syncFeedbackByIds(
  tx: DbClient,
  feedbackIds: number[],
  operatorId: number | null,
  operatorLabel: string,
  reason?: string
) {
  let updatedCount = 0
  for (const id of feedbackIds) {
    const changed = await syncFeedbackStatusById(tx, id, operatorId, operatorLabel, reason)
    if (changed) updatedCount++
  }
  return updatedCount
}
