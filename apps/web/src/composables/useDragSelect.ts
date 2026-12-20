import { onBeforeUnmount, readonly, ref, type Ref } from 'vue'

export interface UseDragSelectOptions<T extends string | number = number> {
  /** 当前已勾选的 ID 列表（响应式数组） */
  selectedIds: Ref<T[]>
  /** 返回当前界面按视觉顺序排列、允许被勾选的 ID 列表 */
  getOrderedIds: () => T[]
  /** 可选：判断单条 ID 是否允许勾选 */
  canSelect?: (id: T) => boolean
  /** 可选：当选区更新后回调 */
  onChange?: (nextIds: T[]) => void
  /** 可选：在数据行非勾选框区域长按触发连选的延迟（默认 180ms） */
  longPressDelayMs?: number
}

interface RowMetric<T> {
  idx: number
  id: T
  rowEl: HTMLElement
  checkboxEl: HTMLInputElement | null
  top: number
  bottom: number
}

const EDGE_ZONE_PX = 36
const DEFAULT_LONG_PRESS_MS = 180
const LONG_PRESS_MOVE_TOLERANCE_PX = 6
const CHECKBOX_DRAG_THRESHOLD_PX = 3

const INTERACTIVE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'option',
  'button',
  'a',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[data-no-drag-select]',
  '.el-dropdown',
  '.el-select',
  '.el-input',
  '.el-button',
  '.el-checkbox',
  '.el-switch',
  '.inline-rich-editor',
  '.mini-thumb',
  '.el-image'
].join(', ')

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest(INTERACTIVE_SELECTOR))
}

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur)
    const overflowY = style.overflowY
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 2
    ) {
      return cur
    }
    cur = cur.parentElement
  }
  return null
}

function findScopeRoot(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null
  return (
    el.closest<HTMLElement>('[data-drag-select-root]') ??
    el.closest<HTMLElement>('table') ??
    findScrollableAncestor(el)
  )
}

function resolveRowHighlightEl(el: HTMLElement): HTMLElement {
  return el.closest('tr') ?? el.closest<HTMLElement>('[data-drag-select-id]') ?? el
}

function swallowNextClick() {
  const handler = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    window.removeEventListener('click', handler, true)
  }
  window.addEventListener('click', handler, true)
  window.setTimeout(() => {
    window.removeEventListener('click', handler, true)
  }, 0)
}

/**
 * 零回流 120fps 批量滑动连选引擎：
 * - 拖动开始时一次性采样各行纵坐标，拖动过程中纯内存二分查找（零 getBoundingClientRect / elementFromPoint）
 * - 拖动过程中直接按增量（仅变更的 1~2 行）更新 DOM 选中态，松手后一次性同步 Vue 响应式数组
 * - 启用单节点透明遮罩阻断底层 hover / tooltip 重排风暴，并彻底避免 `body *` 全局样式失效
 * - 同时支持：勾选框 0ms 即滑连选、任意数据行长按 (180ms) 或垂直跨行滑选、Shift 区间多选、边缘自动滚动
 */
export function useDragSelect<T extends string | number = number>(
  options: UseDragSelectOptions<T>
) {
  const isDragging = ref(false)
  const lastAnchorId = ref<T | null>(null) as Ref<T | null>

  const longPressDelay = options.longPressDelayMs ?? DEFAULT_LONG_PRESS_MS

  // Active drag state
  let dragOrderedIds: T[] = []
  let dragAnchorIdx = -1
  let dragTargetChecked: boolean | null = true
  let dragBaseSet = new Set<T>()
  let dragScopeRoot: HTMLElement | null = null
  let dragScrollContainer: HTMLElement | null = null
  let cachedContainerTop = 0
  let cachedContainerBottom = 0
  let dragHeaderOffset = 0
  let rowMetrics: RowMetric<T>[] = []
  let metricByIdx = new Map<number, RowMetric<T>>()
  let metricsMeasured = false

  let paintedLo = -1
  let paintedHi = -1
  let liveSelectedCount = 0
  let lastAppliedIdx = -1
  let startedFromRowBody = false
  let dragCrossedRow = false
  let dragStartX = 0
  let dragStartY = 0
  let lastClientX = 0
  let lastClientY = 0
  let moveRafId: number | null = null
  let autoScrollRafId: number | null = null
  let anchorSingleMetric: RowMetric<T> | null = null

  // Single-node shield & GPU-positioned live count pill
  let shieldEl: HTMLDivElement | null = null
  let badgeEl: HTMLSpanElement | null = null

  // Pending row-body press state (0 DOM queries during mousemove!)
  let pendingRowPress: {
    id: T
    orderedIds: T[]
    anchorIdx: number
    startX: number
    startY: number
    anchorTop: number
    anchorBottom: number
    scopeRoot: HTMLElement | null
    scrollContainer: HTMLElement | null
    timerId: number | null
  } | null = null

  function writeSelection(nextSet: Set<T>) {
    const nextArr = Array.from(nextSet)
    options.selectedIds.value = nextArr
    options.onChange?.(nextArr)
  }

  function updateBadgePositionAndText(x: number, y: number) {
    if (!badgeEl) return
    badgeEl.style.transform = `translate3d(${Math.round(x + 16)}px, ${Math.round(y - 14)}px, 0)`
    const actionText = dragTargetChecked === false ? '取消勾选' : '已选'
    badgeEl.textContent =
      dragTargetChecked === false
        ? `${actionText} · 剩 ${liveSelectedCount} 项`
        : `${actionText} ${liveSelectedCount} 项`
  }

  function mountDragShield(x: number, y: number) {
    if (shieldEl) return
    const shield = document.createElement('div')
    shield.className = 'pm-drag-shield'
    const badge = document.createElement('span')
    badge.className = 'pm-drag-badge'
    shield.appendChild(badge)
    document.body.appendChild(shield)
    shieldEl = shield
    badgeEl = badge
    updateBadgePositionAndText(x, y)
  }

  function unmountDragShield() {
    if (shieldEl) {
      shieldEl.remove()
      shieldEl = null
      badgeEl = null
    }
  }

  function measureRowMetricsOnce() {
    if (metricsMeasured) return
    metricsMeasured = true
    rowMetrics = []
    metricByIdx.clear()

    if (!dragScopeRoot) return

    let refTop = 0
    if (dragScrollContainer) {
      const cRect = dragScrollContainer.getBoundingClientRect()
      cachedContainerTop = cRect.top
      cachedContainerBottom = cRect.bottom
      refTop = cRect.top - dragScrollContainer.scrollTop
      const thead = dragScrollContainer.querySelector('thead')
      dragHeaderOffset = thead ? thead.getBoundingClientRect().height : 0
    } else {
      cachedContainerTop = 0
      cachedContainerBottom = window.innerHeight
      dragHeaderOffset = 0
    }

    const idxByString = new Map<string, number>()
    for (let i = 0; i < dragOrderedIds.length; i++) {
      idxByString.set(String(dragOrderedIds[i]), i)
    }

    const nodes = dragScopeRoot.querySelectorAll<HTMLElement>('[data-drag-select-id]')
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const rawId = node.dataset.dragSelectId
      if (rawId === undefined) continue
      const idx = idxByString.get(rawId)
      if (idx === undefined) continue
      const rowEl = resolveRowHighlightEl(node)
      const rect = rowEl.getBoundingClientRect()
      if (rect.height <= 0) continue
      const metric: RowMetric<T> = {
        idx,
        id: dragOrderedIds[idx],
        rowEl,
        checkboxEl: rowEl.querySelector<HTMLInputElement>('input[type="checkbox"]'),
        top: rect.top - refTop,
        bottom: rect.bottom - refTop
      }
      rowMetrics.push(metric)
      metricByIdx.set(idx, metric)
    }

    rowMetrics.sort((a, b) => a.top - b.top)
  }

  function findRowIdxByClientY(clientY: number): number {
    const n = rowMetrics.length
    if (n === 0) return -1

    const contentY = dragScrollContainer
      ? clientY - cachedContainerTop + dragScrollContainer.scrollTop
      : clientY

    if (contentY <= rowMetrics[0].bottom) return rowMetrics[0].idx
    if (contentY >= rowMetrics[n - 1].top) return rowMetrics[n - 1].idx

    let lo = 0
    let hi = n - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const m = rowMetrics[mid]
      if (contentY < m.top) {
        hi = mid - 1
      } else if (contentY > m.bottom) {
        lo = mid + 1
      } else {
        return m.idx
      }
    }

    // Pointer fell in a gap (e.g., group header row between rowMetrics[hi] and rowMetrics[lo])
    const upper = rowMetrics[Math.max(0, hi)]
    const lower = rowMetrics[Math.min(n - 1, lo)]
    if (!upper) return lower.idx
    if (!lower) return upper.idx
    return Math.abs(contentY - upper.bottom) <= Math.abs(lower.top - contentY)
      ? upper.idx
      : lower.idx
  }

  function paintSingleRowEl(idx: number, checked: boolean) {
    const metric = metricByIdx.get(idx) ?? (idx === dragAnchorIdx ? anchorSingleMetric : null)
    if (!metric) return
    metric.rowEl.classList.toggle('is-selected', checked)
    if (metric.checkboxEl) {
      metric.checkboxEl.checked = checked
    }
  }

  function applyRangeVisual(targetIdx: number) {
    if (dragAnchorIdx < 0 || targetIdx < 0 || targetIdx >= dragOrderedIds.length) return

    if (targetIdx !== dragAnchorIdx) {
      dragCrossedRow = true
    }

    // Adaptive mode when starting from an already-checked row body
    if (dragTargetChecked === null) {
      if (targetIdx === dragAnchorIdx) return
      const targetId = dragOrderedIds[targetIdx]
      dragTargetChecked = !dragBaseSet.has(targetId)
    }

    if (targetIdx === lastAppliedIdx) return
    lastAppliedIdx = targetIdx

    const nextLo = dragAnchorIdx <= targetIdx ? dragAnchorIdx : targetIdx
    const nextHi = dragAnchorIdx <= targetIdx ? targetIdx : dragAnchorIdx

    if (paintedLo < 0) {
      for (let i = nextLo; i <= nextHi; i++) {
        const id = dragOrderedIds[i]
        const was = dragBaseSet.has(id)
        if (was !== dragTargetChecked) {
          liveSelectedCount += dragTargetChecked ? 1 : -1
        }
        paintSingleRowEl(i, dragTargetChecked)
      }
    } else {
      // Restore rows that left the swept range
      for (let i = paintedLo; i <= paintedHi; i++) {
        if (i >= nextLo && i <= nextHi) continue
        const id = dragOrderedIds[i]
        const baseChecked = dragBaseSet.has(id)
        if (dragTargetChecked !== baseChecked) {
          liveSelectedCount += baseChecked ? 1 : -1
        }
        paintSingleRowEl(i, baseChecked)
      }
      // Paint rows that entered the swept range
      for (let i = nextLo; i <= nextHi; i++) {
        if (i >= paintedLo && i <= paintedHi) continue
        const id = dragOrderedIds[i]
        const baseChecked = dragBaseSet.has(id)
        if (baseChecked !== dragTargetChecked) {
          liveSelectedCount += dragTargetChecked ? 1 : -1
        }
        paintSingleRowEl(i, dragTargetChecked)
      }
    }

    paintedLo = nextLo
    paintedHi = nextHi
    updateBadgePositionAndText(lastClientX, lastClientY)
  }

  function processPointerFrame() {
    moveRafId = null
    if (!isDragging.value) return

    if (!shieldEl) {
      const movedEnough =
        Math.abs(lastClientX - dragStartX) >= CHECKBOX_DRAG_THRESHOLD_PX ||
        Math.abs(lastClientY - dragStartY) >= CHECKBOX_DRAG_THRESHOLD_PX
      if (!movedEnough) return
      measureRowMetricsOnce()
      mountDragShield(lastClientX, lastClientY)
      if (dragScrollContainer && autoScrollRafId === null) {
        autoScrollRafId = window.requestAnimationFrame(autoScrollTick)
      }
    } else {
      updateBadgePositionAndText(lastClientX, lastClientY)
    }

    const idx = findRowIdxByClientY(lastClientY)
    if (idx >= 0) {
      applyRangeVisual(idx)
    }
  }

  function autoScrollTick() {
    if (!isDragging.value || !dragScrollContainer || !shieldEl) {
      autoScrollRafId = null
      return
    }
    const topEdge = cachedContainerTop + dragHeaderOffset + EDGE_ZONE_PX
    const bottomEdge = cachedContainerBottom - EDGE_ZONE_PX
    let delta = 0

    if (lastClientY > bottomEdge) {
      const over = Math.min(EDGE_ZONE_PX * 2, lastClientY - bottomEdge)
      delta = Math.max(4, Math.round((over / EDGE_ZONE_PX) * 12))
    } else if (lastClientY < topEdge) {
      const over = Math.min(EDGE_ZONE_PX * 2, topEdge - lastClientY)
      delta = -Math.max(4, Math.round((over / EDGE_ZONE_PX) * 12))
    }

    if (delta !== 0) {
      const prevTop = dragScrollContainer.scrollTop
      dragScrollContainer.scrollTop = prevTop + delta
      if (dragScrollContainer.scrollTop !== prevTop) {
        const idx = findRowIdxByClientY(lastClientY)
        if (idx >= 0) {
          applyRangeVisual(idx)
        }
      }
    }

    autoScrollRafId = window.requestAnimationFrame(autoScrollTick)
  }

  function onWindowMouseMove(event: MouseEvent) {
    if (!isDragging.value) return
    if ((event.buttons & 1) === 0) {
      stopDrag()
      return
    }
    lastClientX = event.clientX
    lastClientY = event.clientY
    if (moveRafId === null) {
      moveRafId = window.requestAnimationFrame(processPointerFrame)
    }
  }

  function clearPendingRowPress() {
    if (!pendingRowPress) return
    if (pendingRowPress.timerId !== null) {
      window.clearTimeout(pendingRowPress.timerId)
    }
    pendingRowPress = null
    window.removeEventListener('mousemove', onPendingMouseMove)
    window.removeEventListener('mouseup', clearPendingRowPress)
    window.removeEventListener('blur', clearPendingRowPress)
  }

  function activateDrag(params: {
    orderedIds: T[]
    anchorIdx: number
    anchorId: T
    anchorRowEl: HTMLElement | null
    targetChecked: boolean | null
    scopeRoot: HTMLElement | null
    scrollContainer: HTMLElement | null
    clientX: number
    clientY: number
    fromRowBody: boolean
    mountShieldImmediately: boolean
    initialClientY?: number
  }) {
    dragOrderedIds = params.orderedIds
    dragAnchorIdx = params.anchorIdx
    dragTargetChecked = params.targetChecked
    dragBaseSet = new Set<T>(options.selectedIds.value)
    liveSelectedCount = dragBaseSet.size
    dragScopeRoot = params.scopeRoot
    dragScrollContainer = params.scrollContainer
    metricsMeasured = false
    rowMetrics = []
    metricByIdx.clear()
    paintedLo = -1
    paintedHi = -1
    lastAppliedIdx = -1
    startedFromRowBody = params.fromRowBody
    dragCrossedRow = false
    dragStartX = params.clientX
    dragStartY = params.clientY
    lastClientX = params.clientX
    lastClientY = params.clientY
    lastAnchorId.value = params.anchorId

    anchorSingleMetric = params.anchorRowEl
      ? {
          idx: params.anchorIdx,
          id: params.anchorId,
          rowEl: params.anchorRowEl,
          checkboxEl: params.anchorRowEl.querySelector<HTMLInputElement>('input[type="checkbox"]'),
          top: 0,
          bottom: 0
        }
      : null

    if (params.fromRowBody) {
      window.getSelection()?.removeAllRanges()
    }

    isDragging.value = true

    if (params.mountShieldImmediately) {
      measureRowMetricsOnce()
      if (params.initialClientY !== undefined) {
        const hoverIdx = findRowIdxByClientY(params.initialClientY)
        applyRangeVisual(hoverIdx >= 0 ? hoverIdx : params.anchorIdx)
      } else if (params.targetChecked !== null) {
        applyRangeVisual(params.anchorIdx)
      }
      mountDragShield(params.clientX, params.clientY)
      if (dragScrollContainer && autoScrollRafId === null) {
        autoScrollRafId = window.requestAnimationFrame(autoScrollTick)
      }
    } else if (params.targetChecked !== null) {
      // Instant 0ms visual toggle on checkbox click without mounting shield or measuring all rows yet
      applyRangeVisual(params.anchorIdx)
    }

    window.addEventListener('mousemove', onWindowMouseMove, { passive: true })
    window.addEventListener('mouseup', stopDrag)
    window.addEventListener('blur', stopDrag)
  }

  function promotePendingToDrag(clientX: number, clientY: number, useCurrentY: boolean) {
    const p = pendingRowPress
    if (!p) return
    clearPendingRowPress()

    const currentSet = new Set<T>(options.selectedIds.value)
    const wasAnchorChecked = currentSet.has(p.id)
    const targetChecked = wasAnchorChecked ? null : true

    activateDrag({
      orderedIds: p.orderedIds,
      anchorIdx: p.anchorIdx,
      anchorId: p.id,
      anchorRowEl: null,
      targetChecked,
      scopeRoot: p.scopeRoot,
      scrollContainer: p.scrollContainer,
      clientX,
      clientY,
      fromRowBody: true,
      mountShieldImmediately: true,
      initialClientY: useCurrentY ? clientY : undefined
    })
  }

  function onPendingMouseMove(event: MouseEvent) {
    const p = pendingRowPress
    if (!p) return
    if ((event.buttons & 1) === 0) {
      clearPendingRowPress()
      return
    }

    const dx = event.clientX - p.startX
    const dy = event.clientY - p.startY
    const absDx = Math.abs(dx)
    const absDy = Math.abs(dy)

    // Cancel stationary long-press timer when user starts dragging text horizontally within the same row
    if (p.timerId !== null && (absDx > LONG_PRESS_MOVE_TOLERANCE_PX || absDy > LONG_PRESS_MOVE_TOLERANCE_PX)) {
      window.clearTimeout(p.timerId)
      p.timerId = null
    }

    // Pure arithmetic cross-row check (zero DOM reads!)
    if (absDy >= 6 && absDy >= absDx * 0.65) {
      const crossedRow = event.clientY < p.anchorTop || event.clientY > p.anchorBottom
      if (crossedRow) {
        promotePendingToDrag(event.clientX, event.clientY, true)
      }
    }
  }

  function stopDrag() {
    if (!isDragging.value) return

    if (moveRafId !== null) {
      window.cancelAnimationFrame(moveRafId)
      moveRafId = null
    }
    if (autoScrollRafId !== null) {
      window.cancelAnimationFrame(autoScrollRafId)
      autoScrollRafId = null
    }

    window.removeEventListener('mousemove', onWindowMouseMove)
    window.removeEventListener('mouseup', stopDrag)
    window.removeEventListener('blur', stopDrag)
    unmountDragShield()

    const wasRowBody = startedFromRowBody
    const finalSet = new Set<T>(dragBaseSet)

    if (wasRowBody && dragTargetChecked === null && !dragCrossedRow && dragAnchorIdx >= 0) {
      // Long-pressed an already-selected row without sweeping elsewhere -> deselect it
      finalSet.delete(dragOrderedIds[dragAnchorIdx])
    } else if (paintedLo >= 0 && paintedHi >= paintedLo && dragTargetChecked !== null) {
      for (let i = paintedLo; i <= paintedHi; i++) {
        const id = dragOrderedIds[i]
        if (dragTargetChecked) finalSet.add(id)
        else finalSet.delete(id)
      }
    }

    isDragging.value = false
    dragScopeRoot = null
    dragScrollContainer = null
    dragOrderedIds = []
    rowMetrics = []
    metricByIdx.clear()
    metricsMeasured = false
    anchorSingleMetric = null
    paintedLo = -1
    paintedHi = -1
    lastAppliedIdx = -1
    dragTargetChecked = true
    startedFromRowBody = false
    dragCrossedRow = false

    // Single Vue reactive sync after drag completes (zero per-frame VNode churn!)
    writeSelection(finalSet)

    if (wasRowBody) {
      swallowNextClick()
    }
  }

  /**
   * 勾选框单元格 mousedown：0ms 立即生效，按住上下滑动即可连选/反选（并支持 Shift 区间多选）。
   */
  function onRowMouseDown(id: T, event: MouseEvent) {
    if (event.button !== 0) return
    if (options.canSelect && !options.canSelect(id)) return

    clearPendingRowPress()
    event.preventDefault()

    const orderedIds = options.getOrderedIds()
    const clickedIdx = orderedIds.indexOf(id)
    if (clickedIdx < 0) return

    const currentSet = new Set<T>(options.selectedIds.value)

    // Shift + Click contiguous range selection
    if (event.shiftKey && lastAnchorId.value !== null && lastAnchorId.value !== id) {
      const prevIdx = orderedIds.indexOf(lastAnchorId.value)
      if (prevIdx >= 0) {
        const [lo, hi] = prevIdx <= clickedIdx ? [prevIdx, clickedIdx] : [clickedIdx, prevIdx]
        const targetChecked = !currentSet.has(id) || currentSet.has(lastAnchorId.value)
        const next = new Set<T>(currentSet)
        for (let i = lo; i <= hi; i++) {
          if (targetChecked) next.add(orderedIds[i])
          else next.delete(orderedIds[i])
        }
        writeSelection(next)
        lastAnchorId.value = id
        return
      }
    }

    const originEl =
      event.target instanceof HTMLElement
        ? event.target
        : (event.currentTarget as HTMLElement | null)
    const scopeRoot = findScopeRoot(originEl)
    const scrollContainer = findScrollableAncestor(originEl)
    const anchorRowEl = originEl ? resolveRowHighlightEl(originEl) : null

    activateDrag({
      orderedIds,
      anchorIdx: clickedIdx,
      anchorId: id,
      anchorRowEl,
      targetChecked: !currentSet.has(id),
      scopeRoot,
      scrollContainer,
      clientX: event.clientX,
      clientY: event.clientY,
      fromRowBody: false,
      mountShieldImmediately: false
    })
  }

  /**
   * 数据行主体 mousedown（无需点击勾选框）：
   * - 短按：不干扰行内编辑与正常点击
   * - 同行水平划选：不干扰复制文字
   * - 长按 (~180ms) 或 按下直接上下跨行滑动：自动激活 120fps 批量滑动连选
   */
  function onRowBodyMouseDown(id: T, event: MouseEvent) {
    if (event.button !== 0) return
    if (options.canSelect && !options.canSelect(id)) return
    if (isInteractiveTarget(event.target)) return

    clearPendingRowPress()

    const orderedIds = options.getOrderedIds()
    const clickedIdx = orderedIds.indexOf(id)
    if (clickedIdx < 0) return

    // Shift + Click anywhere on row body also performs range select
    if (event.shiftKey && lastAnchorId.value !== null && lastAnchorId.value !== id) {
      const prevIdx = orderedIds.indexOf(lastAnchorId.value)
      if (prevIdx >= 0) {
        event.preventDefault()
        const currentSet = new Set<T>(options.selectedIds.value)
        const [lo, hi] = prevIdx <= clickedIdx ? [prevIdx, clickedIdx] : [clickedIdx, prevIdx]
        const targetChecked = !currentSet.has(id) || currentSet.has(lastAnchorId.value)
        const next = new Set<T>(currentSet)
        for (let i = lo; i <= hi; i++) {
          if (targetChecked) next.add(orderedIds[i])
          else next.delete(orderedIds[i])
        }
        writeSelection(next)
        lastAnchorId.value = id
        swallowNextClick()
        return
      }
    }

    const originEl =
      event.target instanceof HTMLElement
        ? event.target
        : (event.currentTarget as HTMLElement | null)
    const anchorRowEl = originEl ? resolveRowHighlightEl(originEl) : null
    if (!anchorRowEl) return

    const anchorRect = anchorRowEl.getBoundingClientRect()
    const scopeRoot = findScopeRoot(originEl)
    const scrollContainer = findScrollableAncestor(originEl)
    const startX = event.clientX
    const startY = event.clientY

    const timerId = window.setTimeout(() => {
      promotePendingToDrag(startX, startY, false)
    }, longPressDelay)

    pendingRowPress = {
      id,
      orderedIds,
      anchorIdx: clickedIdx,
      startX,
      startY,
      anchorTop: anchorRect.top,
      anchorBottom: anchorRect.bottom,
      scopeRoot,
      scrollContainer,
      timerId
    }

    window.addEventListener('mousemove', onPendingMouseMove, { passive: true })
    window.addEventListener('mouseup', clearPendingRowPress)
    window.addEventListener('blur', clearPendingRowPress)
  }

  /**
   * 适用于 Element Plus <el-table> 等无法直接给 <tr> 绑事件的容器。
   */
  function onContainerMouseDown(event: MouseEvent) {
    if (event.button !== 0) return
    if (isInteractiveTarget(event.target)) return
    const el = event.target instanceof Element ? event.target : null
    if (!el) return
    const rowEl =
      el.closest<HTMLElement>('[data-drag-select-id]') ??
      el.closest('tr')?.querySelector<HTMLElement>('[data-drag-select-id]') ??
      null
    const rawId = rowEl?.dataset.dragSelectId
    if (rawId === undefined) return
    const orderedIds = options.getOrderedIds()
    const matched = orderedIds.find((itemId) => String(itemId) === rawId)
    if (matched === undefined) return
    onRowBodyMouseDown(matched, event)
  }

  /** 兼容保留接口（现由零回流二分查找统一驱动，无需逐行监听 mouseenter） */
  function onRowMouseEnter(_id: T) {
    // intentionally no-op: handled at 120fps via binary search in rAF
  }

  function toggleSingle(id: T) {
    if (options.canSelect && !options.canSelect(id)) return
    const next = new Set<T>(options.selectedIds.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    lastAnchorId.value = id
    writeSelection(next)
  }

  function resetAnchor() {
    lastAnchorId.value = null
  }

  onBeforeUnmount(() => {
    clearPendingRowPress()
    stopDrag()
  })

  return {
    isDragging: readonly(isDragging),
    lastAnchorId: readonly(lastAnchorId),
    onRowMouseDown,
    onRowBodyMouseDown,
    onContainerMouseDown,
    onRowMouseEnter,
    toggleSingle,
    resetAnchor
  }
}
