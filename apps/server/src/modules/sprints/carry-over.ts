import { Prisma, type Sprint, type WorkItem } from '@prisma/client'
import { UNFINISHED_STATUSES } from '@proj-manager/shared'
import { z } from 'zod'
import { lockSprints } from './locks.js'
import { HttpError } from '../../lib/errors.js'
import { formatDateOnly } from '../../lib/formatters.js'

export const carryOverSchema = z.object({
  workItemIds: z.array(z.number().int().positive()).default([]),
  targetSprintId: z.number().int().positive().optional(),
  newSprint: z.object({
    name: z.string().trim().min(1).max(100),
    startDate: z.string().date('请填写有效的开始日期'),
    endDate: z.string().date('请填写有效的结束日期'),
    goal: z.string().trim().max(500).optional()
  }).optional(),
  activateTarget: z.boolean().default(true),
  closeSource: z.boolean().default(true)
})

export async function carryOver(
  tx: Prisma.TransactionClient,
  sourceId: number,
  input: z.infer<typeof carryOverSchema>,
  operatorId: number
) {
  const { workItemIds, targetSprintId, newSprint, activateTarget, closeSource } = input
  const ids = [...new Set(workItemIds)]
  if (ids.length === 0 && !closeSource) {
    throw new HttpError(400, 'EMPTY_ACTION', '请选择要结转的需求或勾选归档')
  }
  if (ids.length > 0) {
    if (!!targetSprintId === !!newSprint || targetSprintId === sourceId) {
      throw new HttpError(400, 'INVALID_TARGET', '请选择一个不同于当前迭代的目标迭代或新建迭代')
    }
    if (newSprint && newSprint.endDate < newSprint.startDate) {
      throw new HttpError(400, 'INVALID_DATES', '结束日期不能早于开始日期')
    }
  }

  const sprintIds = ids.length && targetSprintId ? [sourceId, targetSprintId] : [sourceId]
  const locked = await lockSprints(tx, sprintIds)
  const source = locked.find(s => s.id === sourceId)
  if (!source) throw new HttpError(404, 'SOURCE_NOT_FOUND', '来源迭代不存在')
  if (source.status === 'CLOSED') throw new HttpError(409, 'SOURCE_CLOSED', '来源迭代已归档，请刷新')

  // 兼容旧客户端空选时仍传目标参数，纯归档不应影响其他迭代。
  if (ids.length === 0) {
    await tx.sprint.update({ where: { id: sourceId }, data: { status: 'CLOSED', closedAt: new Date() } })
    return { movedCount: 0, targetSprint: null }
  }

  if (targetSprintId) {
    const existing = locked.find(s => s.id === targetSprintId)
    if (!existing) throw new HttpError(404, 'TARGET_NOT_FOUND', '目标迭代不存在')
    if (existing.status === 'CLOSED') throw new HttpError(409, 'TARGET_CLOSED', '目标迭代已归档，请重新选择')
  }
  const items = await tx.$queryRaw<Pick<WorkItem, 'id' | 'status'>[]>`
    SELECT id, status FROM work_items
    WHERE sprint_id = ${sourceId} AND id IN (${Prisma.join(ids)})
    ORDER BY id FOR UPDATE`
  if (items.length !== ids.length || items.some(i => !UNFINISHED_STATUSES.includes(i.status))) {
    throw new HttpError(409, 'ITEMS_CHANGED', '部分需求已完成、移出或删除，请重新预览后结转')
  }

  let target: Sprint
  if (newSprint) {
    if (await tx.sprint.findUnique({ where: { name: newSprint.name }, select: { id: true } })) {
      throw new HttpError(409, 'DUPLICATE_SPRINT', '目标迭代名称已存在，请直接选择它或更换名称')
    }
    target = await tx.sprint.create({
      data: {
        name: newSprint.name, goal: newSprint.goal || null,
        startDate: new Date(newSprint.startDate), endDate: new Date(newSprint.endDate),
        status: activateTarget ? 'ACTIVE' : 'PLANNED'
      }
    })
  } else {
    const where = { id: targetSprintId! }
    target = activateTarget
      ? await tx.sprint.update({ where, data: { status: 'ACTIVE', closedAt: null } })
      : await tx.sprint.findUniqueOrThrow({ where })
  }
  const moved = await tx.workItem.updateMany({
    where: { id: { in: ids }, sprintId: sourceId, status: { in: UNFINISHED_STATUSES } },
    data: { sprintId: target.id, carryOverCount: { increment: 1 } }
  })
  if (moved.count !== ids.length) throw new HttpError(409, 'ITEMS_CHANGED', '需求已变更，请重新预览后结转')

  await tx.sprintCarryOverRecord.createMany({
    data: items.map(item => ({
      workItemId: item.id, fromSprintId: sourceId, toSprintId: target.id,
      statusAtCarry: item.status, operatorId
    }))
  })
  await tx.workItemLog.createMany({
    data: ids.map(workItemId => ({
      workItemId, operatorId, action: 'CARRY_OVER', fieldName: 'sprint',
      oldValue: source.name, newValue: target.name
    }))
  })
  if (closeSource) {
    await tx.sprint.update({ where: { id: sourceId }, data: { status: 'CLOSED', closedAt: new Date() } })
  }
  return {
    movedCount: moved.count,
    targetSprint: {
      id: target.id, name: target.name, status: target.status,
      startDate: formatDateOnly(target.startDate), endDate: formatDateOnly(target.endDate)
    }
  }
}
