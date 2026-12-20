import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { HttpError } from './errors.js'

export const IMPORT_RECEIPT_PREFIX = 'import.receipt.'
export const LEGACY_EXCEL_IMPORT_PREFIX = 'excel.import.'
export const IMPORT_RECEIPT_RETENTION_DAYS = 7

export function buildImportReceiptKey(scope: string, userId: number, importId: string): string {
  return `${IMPORT_RECEIPT_PREFIX}${scope}.${userId}.${importId}`
}

export function hashImportPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

interface StoredReceipt<T> {
  digest: string
  result: T
}

/**
 * 基于 MySQL InnoDB 行锁的原子幂等执行器：
 * 1. 先 INSERT IGNORE 占位，避免并发重试因唯一键撞 P2002；
 * 2. 再 SELECT ... FOR UPDATE 做当前读（绕过 REPEATABLE READ 快照）串行化相同 importId；
 * 3. 若已有回执，校验摘要一致后直接复用，摘要不一致则报 409 IMPORT_CHANGED；
 * 4. 若执行失败，外层事务回滚会连同占位行一并撤销，允许安全重试。
 */
export async function runWithImportReceipt<T>(
  tx: Prisma.TransactionClient,
  options: {
    scope: string
    userId: number
    importId?: string | null
    payload: unknown
    run: () => Promise<T>
  }
): Promise<T> {
  const { scope, userId, importId, payload, run } = options
  if (!importId) {
    return run()
  }

  const key = buildImportReceiptKey(scope, userId, importId)
  const digest = hashImportPayload(payload)

  await tx.$executeRaw`
    INSERT IGNORE INTO system_settings (\`key\`, \`value\`, \`updated_at\`)
    VALUES (${key}, '', NOW(3))`

  const rows = await tx.$queryRaw<Array<{ value: string }>>`
    SELECT \`value\` AS value FROM system_settings WHERE \`key\` = ${key} FOR UPDATE`

  const rawValue = rows[0]?.value ?? ''
  if (rawValue) {
    let saved: StoredReceipt<T>
    try {
      saved = JSON.parse(rawValue) as StoredReceipt<T>
    } catch {
      throw new HttpError(409, 'IMPORT_CHANGED', '该批次状态异常，请重新预览后导入')
    }
    if (saved.digest !== digest) {
      throw new HttpError(409, 'IMPORT_CHANGED', '该批次已提交，请重新预览')
    }
    return saved.result
  }

  const result = await run()
  const serialized = JSON.stringify({ digest, result } satisfies StoredReceipt<T>)
  await tx.systemSetting.update({
    where: { key },
    data: { value: serialized }
  })
  return result
}
