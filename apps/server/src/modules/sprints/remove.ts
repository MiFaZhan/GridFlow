import type { Prisma, WorkItem } from '@prisma/client'
import type { SprintDeleteWorkItemAction } from '@proj-manager/shared'
import type { JwtPayload } from '../../plugins/auth.js'
import { HttpError } from '../../lib/errors.js'
import { syncFeedbackStatusesByWorkItems } from '../feedback/sync.js'
import { deleteWorkItems } from '../work-items/service.js'
import { lockSprints } from './locks.js'

export async function removeSprint(
  tx: Prisma.TransactionClient, id: number, action: SprintDeleteWorkItemAction, user: JwtPayload
) {
  const [sprint] = await lockSprints(tx, [id])
  if (!sprint) throw new HttpError(404, 'SPRINT_NOT_FOUND', '迭代不存在')
  const items = await tx.$queryRaw<Pick<WorkItem, 'id' | 'status'>[]>`
    SELECT id, status FROM work_items WHERE sprint_id = ${id} ORDER BY id FOR UPDATE`
  const ids = items.map(item => item.id)
  if (ids.length && action === 'block') {
    throw new HttpError(400, 'SPRINT_NOT_EMPTY',
      `该迭代下仍有 ${ids.length} 条需求，请先将需求退回待办、结转或选择连同需求一并删除`)
  }
  if (ids.length && action === 'unschedule') {
    await tx.workItem.updateMany({
      where: { sprintId: id, status: 'NOT_STARTED' },
      data: { sprintId: null, status: 'UNSCHEDULED' }
    })
    await tx.workItem.updateMany({ where: { sprintId: id }, data: { sprintId: null } })
    await tx.workItemLog.createMany({
      data: ids.map(workItemId => ({
        workItemId, operatorId: user.id, action: 'SCHEDULE', fieldName: '所属迭代',
        oldValue: sprint.name, newValue: '未排期（迭代已删除）'
      }))
    })
    await syncFeedbackStatusesByWorkItems(tx, ids, user.id, user.realName)
  } else if (ids.length && action === 'delete_items') {
    await deleteWorkItems(tx, ids, user)
  }
  await tx.sprint.delete({ where: { id } })
  return { sprint, itemCount: ids.length }
}
