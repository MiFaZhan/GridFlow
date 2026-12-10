import {
  applyWorkItemMeta,
  DEFAULT_WORK_ITEM_STATUSES,
  DEFAULT_WORK_ITEM_TYPES,
  normalizeWorkItemMeta,
  type WorkItemMetaConfig,
  type WorkItemStatusConfig,
  type WorkItemTypeConfig
} from '@proj-manager/shared'
import { prisma } from './prisma.js'

const TYPES_KEY = 'work_item_types'
const STATUSES_KEY = 'work_item_statuses'

let current: WorkItemMetaConfig = {
  types: DEFAULT_WORK_ITEM_TYPES,
  statuses: DEFAULT_WORK_ITEM_STATUSES
}

function parseRows<T>(raw: string | undefined, fallback: T[]): T[] {
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.length ? (parsed as T[]) : fallback
  } catch {
    return fallback
  }
}

/**
 * 读取 system_settings 里的工作项类型/状态配置并应用到共享枚举表。
 * 没有配置记录时回落到内置默认值（与旧版本行为完全一致）。
 */
export async function loadWorkItemMeta(): Promise<WorkItemMetaConfig> {
  let types = DEFAULT_WORK_ITEM_TYPES
  let statuses = DEFAULT_WORK_ITEM_STATUSES
  try {
    const rows = await prisma.systemSetting.findMany({
      where: { key: { in: [TYPES_KEY, STATUSES_KEY] } }
    })
    const byKey = new Map(rows.map((r) => [r.key, r.value]))
    types = parseRows<WorkItemTypeConfig>(byKey.get(TYPES_KEY), DEFAULT_WORK_ITEM_TYPES)
    statuses = parseRows<WorkItemStatusConfig>(byKey.get(STATUSES_KEY), DEFAULT_WORK_ITEM_STATUSES)
  } catch (err) {
    console.warn(
      `[work-item-meta] 读取配置失败，回落到内置默认值：${err instanceof Error ? err.message : err}`
    )
  }

  current = { types, statuses }
  applyWorkItemMeta(current)
  return current
}

export function getWorkItemMeta(): WorkItemMetaConfig {
  return current
}

/** 保存配置：规范化 → 落库 → 立即应用到内存（无需重启） */
export async function saveWorkItemMeta(
  input: WorkItemMetaConfig
): Promise<{ ok: boolean; message?: string; data?: WorkItemMetaConfig }> {
  const normalized = normalizeWorkItemMeta(input)
  if (!normalized.ok || !normalized.data) return { ok: false, message: normalized.message }

  const data = normalized.data
  await prisma.$transaction([
    prisma.systemSetting.upsert({
      where: { key: TYPES_KEY },
      create: { key: TYPES_KEY, value: JSON.stringify(data.types) },
      update: { value: JSON.stringify(data.types) }
    }),
    prisma.systemSetting.upsert({
      where: { key: STATUSES_KEY },
      create: { key: STATUSES_KEY, value: JSON.stringify(data.statuses) },
      update: { value: JSON.stringify(data.statuses) }
    })
  ])

  current = data
  applyWorkItemMeta(data)
  return { ok: true, data }
}

/** 某个 code 是否仍被工作项引用（删除/停用前提示用） */
export async function countWorkItemsByMeta(code: string, field: 'type' | 'status'): Promise<number> {
  return prisma.workItem.count({ where: field === 'type' ? { type: code } : { status: code } })
}
