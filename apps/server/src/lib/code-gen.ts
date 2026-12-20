import crypto from 'node:crypto'
import dayjs from 'dayjs'
import { getCodePrefix, type WorkItemType } from '@proj-manager/shared'
import type { Prisma } from '@prisma/client'
import { HttpError } from './errors.js'

export function buildWorkItemCode(type: WorkItemType, date = new Date()): string {
  const prefix = getCodePrefix(type)
  const datePart = dayjs(date).format('YYYYMMDD')
  const rand = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
  return `${prefix}-${datePart}-${rand}`
}

// 同批次只查一次占用情况，仅重试发生冲突的编号。并发写入仍由唯一索引兜底。
export async function allocateWorkItemCodes(
  tx: Prisma.TransactionClient,
  types: WorkItemType[],
  reserved: string[] = []
): Promise<string[]> {
  const used = new Set(reserved.map(code => code.toUpperCase()))
  const codes: string[] = []
  let pending = types.map((_, i) => i)
  for (let attempt = 0; pending.length && attempt < 15; attempt++) {
    const candidates = new Map<string, number>()
    const retry: number[] = []
    for (const index of pending) {
      const code = buildWorkItemCode(types[index])
      if (used.has(code)) {
        retry.push(index)
        continue
      }
      candidates.set(code, index)
      used.add(code)
    }
    const existing = await tx.workItem.findMany({
      where: { code: { in: [...candidates.keys()] } }, select: { code: true }
    })
    const occupied = new Set(existing.map(item => item.code.toUpperCase()))
    for (const [code, index] of candidates) {
      if (occupied.has(code)) retry.push(index)
      else codes[index] = code
    }
    pending = retry
  }
  if (pending.length) throw new HttpError(409, 'CODE_CONFLICT', '需求编号冲突，请重试')
  return codes
}
