export interface HelpDocSnapshotFields {
  siteId: number | null
  categoryId: number | null
  title: string
  slug: string
  summary: string
  content: string
  status: string
  sortOrder: number
  isPinned: boolean
  internalNote: string
}

export function serializeHelpDocSnapshot(fields: HelpDocSnapshotFields): string {
  return JSON.stringify({
    siteId: fields.siteId,
    categoryId: fields.categoryId,
    title: fields.title,
    slug: fields.slug,
    summary: fields.summary,
    content: fields.content,
    status: fields.status,
    sortOrder: fields.sortOrder,
    isPinned: fields.isPinned,
    internalNote: fields.internalNote
  })
}

export interface SaveSnapshotToken {
  seq: number
  submittedSnapshot: string
  submittedStatus: string
  targetStatus: string
}

/**
 * 帮助文档编辑器的保存基线追踪器：
 * - 发起保存时固定本次提交快照（而非回调时读取最新表单），避免保存期间的追加输入被误标为已保存；
 * - 仅按请求序号单调推进已保存基线，防止旧请求晚归覆盖新请求基线。
 */
export class HelpDocSaveTracker {
  private savedSnapshot = ''
  private nextSeq = 0
  private appliedSeq = 0

  setBaseline(snapshot: string): void {
    this.savedSnapshot = snapshot
  }

  getBaseline(): string {
    return this.savedSnapshot
  }

  isDirty(currentSnapshot: string): boolean {
    return Boolean(this.savedSnapshot) && currentSnapshot !== this.savedSnapshot
  }

  beginSave(fieldsAtSubmit: HelpDocSnapshotFields, targetStatus: string): SaveSnapshotToken {
    this.nextSeq += 1
    const submittedSnapshot = serializeHelpDocSnapshot({
      ...fieldsAtSubmit,
      status: targetStatus
    })
    return {
      seq: this.nextSeq,
      submittedSnapshot,
      submittedStatus: fieldsAtSubmit.status,
      targetStatus
    }
  }

  completeSave(
    token: SaveSnapshotToken,
    latestFields: HelpDocSnapshotFields
  ): { applied: boolean; shouldUpdateStatus: boolean; nextBaseline: string; stillDirty: boolean } {
    if (token.seq < this.appliedSeq) {
      return {
        applied: false,
        shouldUpdateStatus: false,
        nextBaseline: this.savedSnapshot,
        stillDirty: this.isDirty(serializeHelpDocSnapshot(latestFields))
      }
    }

    this.appliedSeq = token.seq
    this.savedSnapshot = token.submittedSnapshot
    const shouldUpdateStatus = latestFields.status === token.submittedStatus
    const effectiveLatestSnapshot = serializeHelpDocSnapshot({
      ...latestFields,
      status: shouldUpdateStatus ? token.targetStatus : latestFields.status
    })

    return {
      applied: true,
      shouldUpdateStatus,
      nextBaseline: this.savedSnapshot,
      stillDirty: this.isDirty(effectiveLatestSnapshot)
    }
  }
}

export interface PendingCreatedDocHandoff {
  form: HelpDocSnapshotFields
  savedSnapshot: string
  stashedAt?: number
}

const PENDING_HANDOFF_TTL_MS = 5 * 60 * 1000
const pendingCreatedDocStates = new Map<number, PendingCreatedDocHandoff>()

function pruneExpiredPendingStates(now = Date.now()): void {
  for (const [id, entry] of pendingCreatedDocStates.entries()) {
    if (entry.stashedAt !== undefined && now - entry.stashedAt > PENDING_HANDOFF_TTL_MS) {
      pendingCreatedDocStates.delete(id)
    }
  }
}

/**
 * 新建文档保存后跳转编辑页时暂存当前编辑态与已保存基线，
 * 确保即使路由切换触发组件卸载重建，也不会提前清缓存或用服务端旧内容覆盖保存期间的追加输入。
 */
export function stashPendingCreatedDocState(
  docId: number,
  state: PendingCreatedDocHandoff
): void {
  pruneExpiredPendingStates()
  pendingCreatedDocStates.set(docId, {
    form: { ...state.form },
    savedSnapshot: state.savedSnapshot,
    stashedAt: Date.now()
  })
}

export function peekPendingCreatedDocState(docId: number): PendingCreatedDocHandoff | null {
  pruneExpiredPendingStates()
  const found = pendingCreatedDocStates.get(docId) ?? null
  if (!found) return null
  return {
    form: { ...found.form },
    savedSnapshot: found.savedSnapshot,
    stashedAt: found.stashedAt
  }
}

export function consumePendingCreatedDocState(docId: number): PendingCreatedDocHandoff | null {
  pruneExpiredPendingStates()
  const found = pendingCreatedDocStates.get(docId) ?? null
  if (found) {
    pendingCreatedDocStates.delete(docId)
  }
  return found
}

export function clearPendingCreatedDocState(docId: number): void {
  pendingCreatedDocStates.delete(docId)
}
