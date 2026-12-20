import { nextTick, onBeforeUnmount, watch, type ComputedRef, type Ref } from 'vue'

interface SyncAnchor {
  line: number
  leftY: number
  rightY: number
}

interface LineMetrics {
  content: string
  width: number
  tops: number[]
  heights: number[]
}

export interface UseMarkdownSplitSyncOptions {
  textareaRef: Ref<HTMLTextAreaElement | null>
  previewScrollRef: Ref<HTMLElement | null>
  content: Ref<string> | ComputedRef<string>
  enabled: Ref<boolean> | ComputedRef<boolean>
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val))
}

/**
 * 基于源码行号锚点（Line-Mapped Sync）的 Markdown 双栏精准对齐：
 * 1. 使用离屏镜像层测量 textarea 含中文折行后的每一行真实像素 Y 坐标；
 * 2. 读取右侧预览中 markdown-it 注入的 [data-source-line] / [data-source-line-end] 渲染块位置；
 * 3. 构建单调递增的分段线性锚点表，彻底消除图片/视频篇幅落差造成的百分比错位；
 * 4. 点击/输入光标时自动把右侧对应渲染块对齐到与左侧光标同一水平线，并施加轻量左边缘高亮；
 * 5. 监听图片/视频加载与容器尺寸变化自动重算锚点。
 */
export function useMarkdownSplitSync(options: UseMarkdownSplitSyncOptions) {
  let mirrorEl: HTMLDivElement | null = null
  let cachedMetrics: LineMetrics | null = null
  let cachedAnchors: SyncAnchor[] | null = null
  let activeHighlightEl: HTMLElement | null = null
  let lastCursorLine: number | null = null

  let suppressPreviewUntil = 0
  let suppressEditorUntil = 0
  let rafId: number | null = null
  let mediaResyncTimer: number | null = null

  let resizeObserver: ResizeObserver | null = null
  let boundPreviewEl: HTMLElement | null = null
  let boundPreviewInnerEl: Element | null = null
  let boundTextareaEl: HTMLTextAreaElement | null = null

  function ensureMirror(): HTMLDivElement {
    if (!mirrorEl) {
      mirrorEl = document.createElement('div')
      mirrorEl.setAttribute('aria-hidden', 'true')
      mirrorEl.style.position = 'fixed'
      mirrorEl.style.top = '-99999px'
      mirrorEl.style.left = '-99999px'
      mirrorEl.style.visibility = 'hidden'
      mirrorEl.style.pointerEvents = 'none'
      mirrorEl.style.zIndex = '-1'
      mirrorEl.style.whiteSpace = 'pre-wrap'
      mirrorEl.style.wordWrap = 'break-word'
      mirrorEl.style.overflowWrap = 'break-word'
      document.body.appendChild(mirrorEl)
    }
    return mirrorEl
  }

  function getLineMetrics(ta: HTMLTextAreaElement): LineMetrics {
    const raw = (options.content.value || '').replace(/\r\n/g, '\n')
    const width = ta.clientWidth
    if (cachedMetrics && cachedMetrics.content === raw && cachedMetrics.width === width) {
      return cachedMetrics
    }

    const mirror = ensureMirror()
    const cs = window.getComputedStyle(ta)
    mirror.style.boxSizing = 'border-box'
    mirror.style.width = `${width}px`
    mirror.style.paddingTop = cs.paddingTop
    mirror.style.paddingRight = cs.paddingRight
    mirror.style.paddingBottom = cs.paddingBottom
    mirror.style.paddingLeft = cs.paddingLeft
    mirror.style.fontFamily = cs.fontFamily
    mirror.style.fontSize = cs.fontSize
    mirror.style.fontWeight = cs.fontWeight
    mirror.style.lineHeight = cs.lineHeight
    mirror.style.letterSpacing = cs.letterSpacing
    mirror.style.tabSize = cs.tabSize

    const lines = raw.split('\n')
    const frag = document.createDocumentFragment()
    const rowEls: HTMLDivElement[] = new Array(lines.length)
    for (let i = 0; i < lines.length; i++) {
      const div = document.createElement('div')
      div.textContent = lines[i] || '\u200b'
      rowEls[i] = div
      frag.appendChild(div)
    }
    mirror.replaceChildren(frag)

    const tops: number[] = new Array(lines.length)
    const heights: number[] = new Array(lines.length)
    for (let i = 0; i < rowEls.length; i++) {
      tops[i] = rowEls[i].offsetTop
      heights[i] = rowEls[i].offsetHeight
    }

    cachedMetrics = { content: raw, width, tops, heights }
    return cachedMetrics
  }

  function getBlockOffsetInPreview(el: HTMLElement, previewEl: HTMLElement): { top: number; height: number } {
    const previewRect = previewEl.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    return {
      top: elRect.top - previewRect.top + previewEl.scrollTop,
      height: elRect.height
    }
  }

  function getAnchors(ta: HTMLTextAreaElement, previewEl: HTMLElement): SyncAnchor[] {
    if (cachedAnchors) return cachedAnchors

    const metrics = getLineMetrics(ta)
    const totalLines = metrics.tops.length
    const maxLeftY = Math.max(ta.scrollHeight, 1)
    const maxRightY = Math.max(previewEl.scrollHeight, 1)

    const nodes = Array.from(previewEl.querySelectorAll<HTMLElement>('[data-source-line]'))
    const byLine = new Map<number, { start: number; end: number; top: number; height: number }>()

    for (const el of nodes) {
      const start = Number(el.dataset.sourceLine)
      if (!Number.isInteger(start) || start < 0 || start >= totalLines) continue
      const endRaw = Number(el.dataset.sourceLineEnd)
      const end = Number.isInteger(endRaw) && endRaw > start ? Math.min(endRaw, totalLines) : start + 1
      const { top, height } = getBlockOffsetInPreview(el, previewEl)
      if (!byLine.has(start)) {
        byLine.set(start, { start, end, top, height })
      }
    }

    const sortedBlocks = [...byLine.values()].sort((a, b) => a.start - b.start)
    const anchors: SyncAnchor[] = [{ line: 0, leftY: 0, rightY: 0 }]

    for (let i = 0; i < sortedBlocks.length; i++) {
      const b = sortedBlocks[i]
      const leftStart = metrics.tops[b.start] ?? 0
      const prev = anchors[anchors.length - 1]
      if (leftStart >= prev.leftY && b.top >= prev.rightY) {
        if (leftStart > prev.leftY || b.top > prev.rightY) {
          anchors.push({ line: b.start, leftY: leftStart, rightY: b.top })
        }
      }

      // 对于图片、视频、代码块、长段落等高渲染块，额外补一个「块底边界锚点」：
      // 左侧仅跨过 1 行链接时，右侧平滑滑过整张图/整段视频并精准落在下一块顶部
      const endLineIdx = Math.min(b.end - 1, totalLines - 1)
      const leftEnd = (metrics.tops[endLineIdx] ?? leftStart) + (metrics.heights[endLineIdx] ?? 22)
      const rightEnd = b.top + b.height
      const nextBlock = sortedBlocks[i + 1]
      const curPrev = anchors[anchors.length - 1]
      if (
        b.height > 48 &&
        leftEnd > curPrev.leftY &&
        rightEnd > curPrev.rightY &&
        (!nextBlock || (b.end <= nextBlock.start && rightEnd <= nextBlock.top + 4))
      ) {
        anchors.push({ line: b.end, leftY: leftEnd, rightY: rightEnd })
      }
    }

    const last = anchors[anchors.length - 1]
    if (maxLeftY > last.leftY || maxRightY > last.rightY) {
      anchors.push({
        line: totalLines,
        leftY: Math.max(maxLeftY, last.leftY),
        rightY: Math.max(maxRightY, last.rightY)
      })
    }

    cachedAnchors = anchors
    return anchors
  }

  function invalidateAnchors() {
    cachedAnchors = null
  }

  function invalidateAll() {
    cachedMetrics = null
    cachedAnchors = null
  }

  function interpolateLeftToRight(anchors: SyncAnchor[], leftY: number): number {
    if (anchors.length <= 1) return 0
    if (leftY <= anchors[0].leftY) return anchors[0].rightY
    const last = anchors[anchors.length - 1]
    if (leftY >= last.leftY) return last.rightY

    let lo = 0
    let hi = anchors.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (anchors[mid].leftY <= leftY) lo = mid
      else hi = mid
    }
    const a = anchors[lo]
    const b = anchors[hi]
    const span = b.leftY - a.leftY
    if (span <= 0.5) return a.rightY
    const t = clamp((leftY - a.leftY) / span, 0, 1)
    return a.rightY + t * (b.rightY - a.rightY)
  }

  function interpolateRightToLeft(anchors: SyncAnchor[], rightY: number): number {
    if (anchors.length <= 1) return 0
    if (rightY <= anchors[0].rightY) return anchors[0].leftY
    const last = anchors[anchors.length - 1]
    if (rightY >= last.rightY) return last.leftY

    let lo = 0
    let hi = anchors.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (anchors[mid].rightY <= rightY) lo = mid
      else hi = mid
    }
    const a = anchors[lo]
    const b = anchors[hi]
    const span = b.rightY - a.rightY
    if (span <= 0.5) return a.leftY
    const t = clamp((rightY - a.rightY) / span, 0, 1)
    return a.leftY + t * (b.leftY - a.leftY)
  }

  function onEditorScroll() {
    if (!options.enabled.value) return
    if (performance.now() < suppressEditorUntil) return
    const ta = options.textareaRef.value
    const pv = options.previewScrollRef.value
    if (!ta || !pv) return

    const maxLeft = ta.scrollHeight - ta.clientHeight
    const maxRight = pv.scrollHeight - pv.clientHeight
    if (maxLeft <= 0 || maxRight <= 0) return

    suppressPreviewUntil = performance.now() + 140
    if (ta.scrollTop <= 1) {
      pv.scrollTop = 0
      return
    }
    if (ta.scrollTop >= maxLeft - 2) {
      pv.scrollTop = maxRight
      return
    }

    const anchors = getAnchors(ta, pv)
    // 在视口上方 ~20% 视线焦点处对齐（顶部自然过渡到 0）
    const focal = Math.min(ta.scrollTop, Math.round(ta.clientHeight * 0.22), 110)
    const targetRightRef = interpolateLeftToRight(anchors, ta.scrollTop + focal)
    pv.scrollTop = clamp(targetRightRef - focal, 0, maxRight)
  }

  function onPreviewScroll() {
    if (!options.enabled.value) return
    if (performance.now() < suppressPreviewUntil) return
    const ta = options.textareaRef.value
    const pv = options.previewScrollRef.value
    if (!ta || !pv) return

    const maxLeft = ta.scrollHeight - ta.clientHeight
    const maxRight = pv.scrollHeight - pv.clientHeight
    if (maxLeft <= 0 || maxRight <= 0) return

    suppressEditorUntil = performance.now() + 140
    if (pv.scrollTop <= 1) {
      ta.scrollTop = 0
      return
    }
    if (pv.scrollTop >= maxRight - 2) {
      ta.scrollTop = maxLeft
      return
    }

    const anchors = getAnchors(ta, pv)
    const focal = Math.min(pv.scrollTop, Math.round(pv.clientHeight * 0.22), 110)
    const targetLeftRef = interpolateRightToLeft(anchors, pv.scrollTop + focal)
    ta.scrollTop = clamp(targetLeftRef - focal, 0, maxLeft)
  }

  function findBestPreviewElementForLine(previewEl: HTMLElement, line: number): HTMLElement | null {
    const nodes = Array.from(previewEl.querySelectorAll<HTMLElement>('[data-source-line]'))
    let best: HTMLElement | null = null
    let bestStart = -1
    let bestSpan = Number.POSITIVE_INFINITY

    for (const el of nodes) {
      const start = Number(el.dataset.sourceLine)
      if (!Number.isInteger(start) || start > line) continue
      const endRaw = Number(el.dataset.sourceLineEnd)
      const end = Number.isInteger(endRaw) && endRaw > start ? endRaw : start + 1
      const contains = line >= start && line < end
      const span = end - start

      if (contains) {
        if (start > bestStart || (start === bestStart && span <= bestSpan)) {
          best = el
          bestStart = start
          bestSpan = span
        }
      } else if (best === null || (bestStart < start && bestSpan === Number.POSITIVE_INFINITY)) {
        best = el
        bestStart = start
      }
    }

    return best
  }

  function setActiveHighlight(el: HTMLElement | null) {
    if (activeHighlightEl === el) return
    activeHighlightEl?.classList.remove('help-md-active-line')
    activeHighlightEl = el
    activeHighlightEl?.classList.add('help-md-active-line')
  }

  function getCursorLine(ta: HTMLTextAreaElement): number {
    const pos = ta.selectionStart ?? 0
    const before = (options.content.value || '').slice(0, pos).replace(/\r\n/g, '\n')
    let count = 0
    for (let i = 0; i < before.length; i++) {
      if (before.charCodeAt(i) === 10) count++
    }
    return count
  }

  /** 将右侧预览精准水平对齐到左侧当前光标所在行，并高亮对应预览块 */
  function syncToCursor(smooth = false) {
    if (rafId !== null) window.cancelAnimationFrame(rafId)
    rafId = window.requestAnimationFrame(() => {
      rafId = null
      const ta = options.textareaRef.value
      const pv = options.previewScrollRef.value
      if (!ta || !pv) return

      const line = getCursorLine(ta)
      lastCursorLine = line

      const matched = findBestPreviewElementForLine(pv, line)
      setActiveHighlight(matched)

      if (!options.enabled.value || !matched) return

      const maxRight = pv.scrollHeight - pv.clientHeight
      if (maxRight <= 0) return

      const metrics = getLineMetrics(ta)
      const lineTop = metrics.tops[Math.min(line, metrics.tops.length - 1)] ?? 0
      // 左侧光标所在行距离编辑视口顶部的像素偏移（限制在合理视口范围内）
      const cursorViewportOffset = clamp(lineTop - ta.scrollTop, 28, Math.max(48, pv.clientHeight - 96))

      const start = Number(matched.dataset.sourceLine)
      const endRaw = Number(matched.dataset.sourceLineEnd)
      const end = Number.isInteger(endRaw) && endRaw > start ? endRaw : start + 1
      const { top: blockTop, height: blockHeight } = getBlockOffsetInPreview(matched, pv)

      let targetBlockY = blockTop
      if (end - start > 1 && line > start && line < end) {
        const frac = (line - start) / (end - start)
        targetBlockY = blockTop + frac * blockHeight
      }

      const targetScrollTop = clamp(targetBlockY - cursorViewportOffset, 0, maxRight)
      if (Math.abs(targetScrollTop - pv.scrollTop) < 12) return

      suppressPreviewUntil = performance.now() + (smooth ? 380 : 140)
      if (smooth) {
        pv.scrollTo({ top: targetScrollTop, behavior: 'smooth' })
      } else {
        pv.scrollTop = targetScrollTop
      }
    })
  }

  /** 双击右侧预览块时，左侧编辑器平滑定位并聚焦到对应源码行 */
  function jumpToSourceLine(line: number) {
    const ta = options.textareaRef.value
    const pv = options.previewScrollRef.value
    if (!ta) return
    const raw = (options.content.value || '').replace(/\r\n/g, '\n')
    const lines = raw.split('\n')
    const clampedLine = clamp(line, 0, Math.max(0, lines.length - 1))

    let charOffset = 0
    for (let i = 0; i < clampedLine; i++) {
      charOffset += lines[i].length + 1
    }

    const metrics = getLineMetrics(ta)
    const lineTop = metrics.tops[clampedLine] ?? 0
    const maxLeft = Math.max(0, ta.scrollHeight - ta.clientHeight)
    const targetLeftScroll = clamp(lineTop - Math.round(ta.clientHeight * 0.25), 0, maxLeft)

    suppressEditorUntil = performance.now() + 360
    ta.focus()
    ta.setSelectionRange(charOffset, charOffset)
    ta.scrollTo({ top: targetLeftScroll, behavior: 'smooth' })

    if (pv) {
      const matched = findBestPreviewElementForLine(pv, clampedLine)
      setActiveHighlight(matched)
    }
  }

  function handleMediaLoaded() {
    invalidateAnchors()
    if (!options.enabled.value) return
    // 若刚刚由右侧预览主动滚动过，不抢回焦点
    if (performance.now() < suppressEditorUntil) return
    if (mediaResyncTimer) window.clearTimeout(mediaResyncTimer)
    mediaResyncTimer = window.setTimeout(() => {
      mediaResyncTimer = null
      if (!options.enabled.value) return
      if (lastCursorLine !== null && document.activeElement === options.textareaRef.value) {
        syncToCursor(false)
      } else {
        onEditorScroll()
      }
    }, 80)
  }

  function bindObservers() {
    const pv = options.previewScrollRef.value
    const ta = options.textareaRef.value

    if (boundPreviewEl && boundPreviewEl !== pv) {
      boundPreviewEl.removeEventListener('load', handleMediaLoaded, true)
      boundPreviewEl.removeEventListener('loadedmetadata', handleMediaLoaded, true)
      resizeObserver?.unobserve(boundPreviewEl)
      boundPreviewEl = null
    }
    if (boundPreviewInnerEl && boundPreviewInnerEl !== pv?.firstElementChild) {
      resizeObserver?.unobserve(boundPreviewInnerEl)
      boundPreviewInnerEl = null
    }
    if (boundTextareaEl && boundTextareaEl !== ta) {
      resizeObserver?.unobserve(boundTextareaEl)
      boundTextareaEl = null
    }

    if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        invalidateAll()
      })
    }

    if (pv && boundPreviewEl !== pv) {
      pv.addEventListener('load', handleMediaLoaded, true)
      pv.addEventListener('loadedmetadata', handleMediaLoaded, true)
      resizeObserver?.observe(pv)
      boundPreviewEl = pv
    }
    if (pv?.firstElementChild && boundPreviewInnerEl !== pv.firstElementChild) {
      resizeObserver?.observe(pv.firstElementChild)
      boundPreviewInnerEl = pv.firstElementChild
    }
    if (ta && boundTextareaEl !== ta) {
      resizeObserver?.observe(ta)
      boundTextareaEl = ta
    }
  }

  watch(
    () => [options.textareaRef.value, options.previewScrollRef.value],
    () => {
      invalidateAll()
      bindObservers()
    },
    { immediate: true }
  )

  watch(
    () => options.content.value,
    async () => {
      invalidateAll()
      await nextTick()
      if (options.enabled.value && document.activeElement === options.textareaRef.value) {
        syncToCursor(false)
      }
    }
  )

  watch(
    () => options.enabled.value,
    async (on) => {
      invalidateAnchors()
      if (on) {
        await nextTick()
        bindObservers()
        if (lastCursorLine !== null) syncToCursor(false)
        else onEditorScroll()
      }
    }
  )

  onBeforeUnmount(() => {
    if (rafId !== null) window.cancelAnimationFrame(rafId)
    if (mediaResyncTimer !== null) window.clearTimeout(mediaResyncTimer)
    if (boundPreviewEl) {
      boundPreviewEl.removeEventListener('load', handleMediaLoaded, true)
      boundPreviewEl.removeEventListener('loadedmetadata', handleMediaLoaded, true)
    }
    resizeObserver?.disconnect()
    resizeObserver = null
    activeHighlightEl?.classList.remove('help-md-active-line')
    activeHighlightEl = null
    if (mirrorEl) {
      mirrorEl.remove()
      mirrorEl = null
    }
  })

  return {
    onEditorScroll,
    onPreviewScroll,
    onEditorCursorActivity: (smooth = false) => syncToCursor(smooth),
    jumpToSourceLine,
    invalidateAnchors
  }
}
