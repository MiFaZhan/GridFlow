export interface InlineEditSessionContext<F extends string> {
  id: number
  field: F
  token: number
}

/**
 * 行内富文本编辑器的上传会话守卫：
 * - 每次开启/切换/取消编辑单元格都会递增 token 并清空当前会话的在途计数；
 * - 上传回调返回时必须严格匹配 { id, field, token } 才允许回填内容或更新上传态；
 * - 避免内部备注的慢上传回调在切到对外答复、切行或取消重开后污染当前字段。
 */
export class InlineUploadSessionGuard<F extends string> {
  private token = 0
  private active: InlineEditSessionContext<F> | null = null
  private inFlightCount = 0

  open(id: number, field: F): InlineEditSessionContext<F> {
    this.token += 1
    this.inFlightCount = 0
    this.active = { id, field, token: this.token }
    return this.active
  }

  close(): void {
    this.token += 1
    this.active = null
    this.inFlightCount = 0
  }

  getActive(): InlineEditSessionContext<F> | null {
    return this.active
  }

  beginUpload(): InlineEditSessionContext<F> | null {
    if (!this.active) return null
    this.inFlightCount += 1
    return { ...this.active }
  }

  isCurrent(ctx: InlineEditSessionContext<F> | null): boolean {
    if (!ctx || !this.active) return false
    return (
      this.active.token === ctx.token &&
      this.active.id === ctx.id &&
      this.active.field === ctx.field
    )
  }

  endUpload(ctx: InlineEditSessionContext<F> | null): { stillCurrent: boolean; remaining: number } {
    if (!this.isCurrent(ctx)) {
      return { stillCurrent: false, remaining: this.inFlightCount }
    }
    this.inFlightCount = Math.max(0, this.inFlightCount - 1)
    return { stillCurrent: true, remaining: this.inFlightCount }
  }

  isUploading(): boolean {
    return this.inFlightCount > 0
  }

  getInFlightCount(): number {
    return this.inFlightCount
  }
}

export interface DraftUploadContext<F extends string> {
  token: number
  field: F
}

/**
 * 新增草稿行的双字段并发上传与会话隔离守卫：
 * - 按草稿实例 token 隔离连续新增/重置/取消操作，过期的延迟回调一律丢弃；
 * - 按字段独立计数，支持 description / remark 并发上传，任一字段仍在上传时统一阻断提交。
 */
export class DraftUploadSessionGuard<F extends string> {
  private token: number
  private readonly fields: readonly F[]
  private counts: Record<string, number> = {}

  constructor(fields: readonly F[], initialToken = 1) {
    this.fields = fields
    this.token = initialToken
    this.resetCounts()
  }

  private resetCounts(): void {
    const next: Record<string, number> = {}
    for (const field of this.fields) {
      next[field] = 0
    }
    this.counts = next
  }

  getToken(): number {
    return this.token
  }

  syncToken(nextToken: number): void {
    if (nextToken === this.token) return
    this.token = nextToken
    this.resetCounts()
  }

  advance(): number {
    this.token += 1
    this.resetCounts()
    return this.token
  }

  beginUpload(field: F): DraftUploadContext<F> {
    this.counts[field] = (this.counts[field] ?? 0) + 1
    return { token: this.token, field }
  }

  isCurrent(ctx: DraftUploadContext<F> | null): boolean {
    return ctx !== null && ctx.token === this.token
  }

  endUpload(ctx: DraftUploadContext<F> | null): { stillCurrent: boolean; fieldRemaining: number; totalRemaining: number } {
    if (!this.isCurrent(ctx)) {
      return {
        stillCurrent: false,
        fieldRemaining: ctx ? (this.counts[ctx.field] ?? 0) : 0,
        totalRemaining: this.getTotalInFlight()
      }
    }
    const field = ctx!.field
    this.counts[field] = Math.max(0, (this.counts[field] ?? 0) - 1)
    return {
      stillCurrent: true,
      fieldRemaining: this.counts[field],
      totalRemaining: this.getTotalInFlight()
    }
  }

  isFieldUploading(field: F): boolean {
    return (this.counts[field] ?? 0) > 0
  }

  getTotalInFlight(): number {
    let total = 0
    for (const field of this.fields) {
      total += this.counts[field] ?? 0
    }
    return total
  }

  isUploading(): boolean {
    return this.getTotalInFlight() > 0
  }

  canSubmit(): boolean {
    return !this.isUploading()
  }
}
