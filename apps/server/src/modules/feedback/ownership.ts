import type { Prisma } from '@prisma/client'
import { HttpError } from '../../lib/errors.js'

export async function assertFeedbackReferences(
  tx: Prisma.TransactionClient,
  boardId: number,
  refs: { sectionId?: number | null; releaseId?: number | null }
) {
  if (refs.sectionId != null) {
    const section = await tx.customerFeedbackSection.findFirst({
      where: { id: refs.sectionId, boardId }, select: { id: true }
    })
    if (!section) throw new HttpError(409, 'INVALID_SECTION', '专题不存在或不属于当前反馈本')
  }
  if (refs.releaseId != null) {
    const release = await tx.customerRelease.findFirst({
      where: { id: refs.releaseId, boardId }, select: { id: true }
    })
    if (!release) throw new HttpError(409, 'INVALID_RELEASE', '发布版本不存在或不属于当前反馈本')
  }
}

export async function loadReleaseItems(tx: Prisma.TransactionClient, boardId: number, ids: number[]) {
  if (!ids.length) return []
  const items = await tx.customerFeedbackItem.findMany({
    where: { boardId, id: { in: ids } },
    select: { id: true, status: true }
  })
  if (items.length !== new Set(ids).size) {
    throw new HttpError(409, 'INVALID_RELEASE_ITEMS', '部分反馈已不存在或不属于该版本的反馈本，请刷新后重试')
  }
  return items
}
