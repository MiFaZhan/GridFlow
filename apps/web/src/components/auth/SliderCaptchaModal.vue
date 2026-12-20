<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Check, Close, RefreshRight, WarningFilled } from '@element-plus/icons-vue'
import type { SliderCaptchaChallengeDTO, SliderCaptchaTrailPoint } from '@proj-manager/shared'
import { authApi } from '@/api'

const props = defineProps<{
  visible: boolean
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'verified', captchaToken: string): void
}>()

type StageState = 'loading' | 'ready' | 'dragging' | 'verifying' | 'success' | 'failed' | 'load_error'

const stageState = ref<StageState>('loading')
const challenge = ref<SliderCaptchaChallengeDTO | null>(null)
const statusText = ref('')
const shaking = ref(false)

const trackRef = ref<HTMLElement | null>(null)
const thumbRef = ref<HTMLElement | null>(null)

const currentX = ref(0)
const isDragging = ref(false)
const activePointerId = ref<number | null>(null)

let dragStartClientX = 0
let dragStartClientY = 0
let dragStartTime = 0
let maxThumbTravel = 1
let lastSampleTime = 0
let trail: SliderCaptchaTrailPoint[] = []
let requestSeq = 0
let resetTimer: number | null = null
let successTimer: number | null = null
let expiryTimer: number | null = null

const THUMB_SIZE = 44

const maxLogicalX = computed(() => {
  if (!challenge.value) return 256
  return Math.max(1, challenge.value.width - challenge.value.puzzleWidth)
})

const progressRatio = computed(() => {
  if (!challenge.value) return 0
  return Math.max(0, Math.min(1, currentX.value / maxLogicalX.value))
})

const puzzleStyle = computed(() => {
  const c = challenge.value
  if (!c) return {}
  return {
    left: `${(currentX.value / c.width) * 100}%`,
    top: `${(c.puzzleY / c.height) * 100}%`,
    width: `${(c.puzzleWidth / c.width) * 100}%`,
    height: `${(c.puzzleHeight / c.height) * 100}%`
  }
})

const thumbOffsetStyle = computed(() => {
  const ratio = progressRatio.value
  return {
    left: `calc(${ratio} * (100% - ${THUMB_SIZE}px))`
  }
})

const fillStyle = computed(() => {
  const ratio = progressRatio.value
  return {
    width: `calc(${ratio} * (100% - ${THUMB_SIZE}px) + ${THUMB_SIZE}px)`
  }
})

const trackHint = computed(() => {
  if (stageState.value === 'loading') return '正在加载安全拼图…'
  if (stageState.value === 'verifying') return '正在校验…'
  if (stageState.value === 'success') return '安全验证已通过'
  if (stageState.value === 'failed') return '验证未通过，正在刷新…'
  if (stageState.value === 'load_error') return '加载失败，请点击右上角刷新'
  return '向右拖动滑块完成拼图'
})

const canInteract = computed(
  () => stageState.value === 'ready' || stageState.value === 'dragging'
)

function clearTimers() {
  if (resetTimer !== null) {
    window.clearTimeout(resetTimer)
    resetTimer = null
  }
  if (successTimer !== null) {
    window.clearTimeout(successTimer)
    successTimer = null
  }
  if (expiryTimer !== null) {
    window.clearTimeout(expiryTimer)
    expiryTimer = null
  }
}

function resetDragState() {
  isDragging.value = false
  activePointerId.value = null
  currentX.value = 0
  trail = []
  dragStartTime = 0
  lastSampleTime = 0
}

function measureTrackTravel(): number {
  const trackEl = trackRef.value
  if (!trackEl) return 260
  return Math.max(1, trackEl.clientWidth - THUMB_SIZE)
}

async function fetchChallenge() {
  clearTimers()
  resetDragState()
  shaking.value = false
  statusText.value = ''
  stageState.value = 'loading'
  const seq = ++requestSeq

  try {
    const data = await authApi.captchaChallenge()
    if (seq !== requestSeq || !props.visible) return
    challenge.value = data
    stageState.value = 'ready'

    // 到期前自动刷新，避免用户停留在弹窗过久提交过期挑战
    const ttlMs = Math.max(15_000, (data.expiresInSec - 3) * 1000)
    expiryTimer = window.setTimeout(() => {
      if (props.visible && stageState.value === 'ready') {
        statusText.value = '验证码已过期，已自动刷新'
        void fetchChallenge()
      }
    }, ttlMs)

    await nextTick()
    thumbRef.value?.focus({ preventScroll: true })
  } catch (err: unknown) {
    if (seq !== requestSeq || !props.visible) return
    const e = err as { response?: { data?: { message?: string } } }
    challenge.value = null
    stageState.value = 'load_error'
    statusText.value = e.response?.data?.message || '获取验证码失败，请重试'
  }
}

function closeModal() {
  if (stageState.value === 'verifying' || stageState.value === 'success') return
  emit('update:visible', false)
}

function recordTrailPoint(x: number, y: number, t: number, force = false) {
  if (!force && trail.length >= 160) return
  if (!force && t - lastSampleTime < 12) return
  lastSampleTime = t
  trail.push({
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    t: Math.max(0, Math.round(t))
  })
}

function handlePointerDown(event: PointerEvent) {
  if (!canInteract.value || !challenge.value) return
  if (event.button !== 0 && event.pointerType === 'mouse') return

  event.preventDefault()
  maxThumbTravel = measureTrackTravel()
  isDragging.value = true
  activePointerId.value = event.pointerId
  stageState.value = 'dragging'
  statusText.value = ''

  dragStartClientX = event.clientX
  dragStartClientY = event.clientY
  dragStartTime = performance.now()
  lastSampleTime = -100
  currentX.value = 0
  trail = []
  recordTrailPoint(0, 0, 0, true)

  const target = event.currentTarget as HTMLElement | null
  target?.setPointerCapture?.(event.pointerId)
  window.addEventListener('pointermove', handlePointerMove, { passive: false })
  window.addEventListener('pointerup', handlePointerUp)
  window.addEventListener('pointercancel', handlePointerCancel)
}

function detachPointerListeners() {
  window.removeEventListener('pointermove', handlePointerMove)
  window.removeEventListener('pointerup', handlePointerUp)
  window.removeEventListener('pointercancel', handlePointerCancel)
}

function handlePointerMove(event: PointerEvent) {
  if (!isDragging.value || activePointerId.value !== event.pointerId || !challenge.value) return
  event.preventDefault()

  const rawDx = event.clientX - dragStartClientX
  const clampedThumbDx = Math.max(0, Math.min(maxThumbTravel, rawDx))
  const logicalX = (clampedThumbDx / maxThumbTravel) * maxLogicalX.value
  currentX.value = logicalX

  const elapsed = performance.now() - dragStartTime
  recordTrailPoint(logicalX, event.clientY - dragStartClientY, elapsed)
}

function handlePointerCancel(event: PointerEvent) {
  if (!isDragging.value || activePointerId.value !== event.pointerId) return
  detachPointerListeners()
  resetDragState()
  if (challenge.value) stageState.value = 'ready'
}

function handlePointerUp(event: PointerEvent) {
  if (!isDragging.value || activePointerId.value !== event.pointerId || !challenge.value) return
  detachPointerListeners()

  const finalX = currentX.value
  const durationMs = Math.round(performance.now() - dragStartTime)
  recordTrailPoint(finalX, event.clientY - dragStartClientY, durationMs, true)

  isDragging.value = false
  activePointerId.value = null

  // 轻微误触未实质拖动时直接复位，不消耗挑战次数
  if (finalX < 8) {
    currentX.value = 0
    trail = []
    stageState.value = 'ready'
    return
  }

  void submitVerify(finalX, durationMs)
}

/** 键盘无障碍支持：左右方向键微调，Enter 提交 */
function handleThumbKeydown(event: KeyboardEvent) {
  if (!canInteract.value || !challenge.value) return

  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    event.preventDefault()
    const step = event.shiftKey ? 12 : 4
    if (dragStartTime === 0) {
      dragStartTime = performance.now()
      trail = [{ x: 0, y: 0, t: 0 }]
      stageState.value = 'dragging'
    }
    const delta = event.key === 'ArrowRight' ? step : -step
    const nextX = Math.max(0, Math.min(maxLogicalX.value, currentX.value + delta))
    currentX.value = nextX
    const elapsed = Math.round(performance.now() - dragStartTime)
    recordTrailPoint(nextX, 0, elapsed, true)
  } else if (event.key === 'Enter' && currentX.value >= 8) {
    event.preventDefault()
    const durationMs = Math.max(220, Math.round(performance.now() - dragStartTime))
    recordTrailPoint(currentX.value, 0, durationMs, true)
    void submitVerify(currentX.value, durationMs)
  }
}

async function submitVerify(finalX: number, durationMs: number) {
  if (!challenge.value) return
  stageState.value = 'verifying'
  const currentChallengeId = challenge.value.captchaId
  const payloadTrail = trail.slice(0, 200)

  try {
    const res = await authApi.captchaVerify({
      captchaId: currentChallengeId,
      x: Math.round(finalX * 10) / 10,
      durationMs,
      trail: payloadTrail
    })
    stageState.value = 'success'
    const secLabel = (Math.max(100, durationMs) / 1000).toFixed(1)
    statusText.value = `验证通过（耗时 ${secLabel}s），正在登录…`
    clearTimers()
    successTimer = window.setTimeout(() => {
      emit('verified', res.captchaToken)
    }, 360)
  } catch (err: unknown) {
    const e = err as { response?: { status?: number; data?: { message?: string } } }
    stageState.value = 'failed'
    statusText.value = e.response?.data?.message || '拼图未对齐，请重试'
    shaking.value = true
    window.setTimeout(() => {
      shaking.value = false
    }, 420)

    // 频率受限时不再自动刷接口；普通校验失败后自动换一张新拼图
    if (e.response?.status !== 429) {
      resetTimer = window.setTimeout(() => {
        if (props.visible) void fetchChallenge()
      }, 780)
    } else {
      resetTimer = window.setTimeout(() => {
        if (props.visible) {
          resetDragState()
          stageState.value = 'load_error'
        }
      }, 900)
    }
  }
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.visible) {
    closeModal()
  }
}

watch(
  () => props.visible,
  (open) => {
    if (open) {
      window.addEventListener('keydown', handleGlobalKeydown)
      void fetchChallenge()
    } else {
      window.removeEventListener('keydown', handleGlobalKeydown)
      detachPointerListeners()
      clearTimers()
      resetDragState()
      challenge.value = null
      statusText.value = ''
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  detachPointerListeners()
  clearTimers()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="captcha-fade">
      <div
        v-if="visible"
        class="captcha-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="slider-captcha-title"
        @click.self="closeModal"
      >
        <div class="captcha-card" :class="{ 'is-shaking': shaking }">
          <header class="captcha-head">
            <div class="captcha-title-group">
              <div class="captcha-shield" aria-hidden="true">
                <svg viewBox="0 0 20 20" fill="none">
                  <path
                    d="M10 2.5 16 5v4.8c0 3.7-2.5 6.8-6 7.7-3.5-.9-6-4-6-7.7V5l6-2.5Z"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linejoin="round"
                  />
                  <path
                    d="m7.3 10.1 1.9 1.9 3.6-3.8"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </div>
              <div>
                <h2 id="slider-captcha-title" class="captcha-title">安全验证</h2>
                <p class="captcha-sub">拖动下方滑块完成拼图对齐</p>
              </div>
            </div>

            <div class="captcha-actions">
              <button
                type="button"
                class="icon-btn"
                title="换一张拼图"
                aria-label="刷新验证码"
                :disabled="stageState === 'loading' || stageState === 'verifying' || stageState === 'success'"
                @click="fetchChallenge"
              >
                <el-icon :size="16" :class="{ 'is-spinning': stageState === 'loading' }">
                  <RefreshRight />
                </el-icon>
              </button>
              <button
                type="button"
                class="icon-btn"
                title="关闭"
                aria-label="关闭安全验证"
                :disabled="stageState === 'verifying' || stageState === 'success'"
                @click="closeModal"
              >
                <el-icon :size="16"><Close /></el-icon>
              </button>
            </div>
          </header>

          <!-- 拼图画布区 -->
          <div class="canvas-box">
            <div v-if="stageState === 'loading'" class="canvas-skeleton">
              <span class="canvas-spinner" />
              <span>正在生成安全拼图…</span>
            </div>

            <div v-else-if="stageState === 'load_error' || !challenge" class="canvas-error">
              <el-icon :size="20"><WarningFilled /></el-icon>
              <span>{{ statusText || '验证码加载失败' }}</span>
              <button type="button" class="retry-btn" @click="fetchChallenge">重新加载</button>
            </div>

            <template v-else>
              <img
                class="bg-img"
                :src="challenge.backgroundImage"
                alt="安全验证背景图"
                draggable="false"
              />
              <img
                class="puzzle-img"
                :class="{ 'is-snapping': !isDragging && stageState !== 'dragging' }"
                :src="challenge.puzzleImage"
                :style="puzzleStyle"
                alt="可拖动拼图块"
                draggable="false"
              />
            </template>

            <Transition name="ribbon-slide">
              <div
                v-if="statusText && (stageState === 'success' || stageState === 'failed')"
                class="status-ribbon"
                :class="{ 'is-ok': stageState === 'success', 'is-err': stageState === 'failed' }"
                role="status"
              >
                <el-icon v-if="stageState === 'success'" :size="14"><Check /></el-icon>
                <el-icon v-else :size="14"><WarningFilled /></el-icon>
                <span>{{ statusText }}</span>
              </div>
            </Transition>
          </div>

          <!-- 滑动轨道 -->
          <div
            ref="trackRef"
            class="slider-track"
            :class="{
              'is-dragging': stageState === 'dragging',
              'is-verifying': stageState === 'verifying',
              'is-success': stageState === 'success',
              'is-failed': stageState === 'failed',
              'is-disabled': !canInteract
            }"
          >
            <div
              v-if="currentX > 0 || stageState === 'success' || stageState === 'failed'"
              class="slider-fill"
              :class="{ 'is-snapping': !isDragging && stageState !== 'dragging' }"
              :style="fillStyle"
            />

            <span
              class="slider-hint"
              :class="{ 'is-hidden': isDragging || currentX > 16 }"
            >
              {{ trackHint }}
            </span>

            <button
              ref="thumbRef"
              type="button"
              class="slider-thumb"
              :class="{ 'is-snapping': !isDragging && stageState !== 'dragging' }"
              :style="thumbOffsetStyle"
              role="slider"
              aria-label="向右拖动滑块完成拼图"
              :aria-valuemin="0"
              :aria-valuemax="Math.round(maxLogicalX)"
              :aria-valuenow="Math.round(currentX)"
              :disabled="!canInteract"
              @pointerdown="handlePointerDown"
              @keydown="handleThumbKeydown"
            >
              <el-icon v-if="stageState === 'success'" :size="18"><Check /></el-icon>
              <el-icon v-else-if="stageState === 'failed'" :size="18"><Close /></el-icon>
              <span v-else-if="stageState === 'verifying'" class="thumb-spinner" />
              <svg v-else class="thumb-arrows" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M6.5 5.5 11 10l-4.5 4.5M11.5 5.5 16 10l-4.5 4.5"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
          </div>

          <footer class="captcha-foot">
            <span>防暴力破解人机保护</span>
            <span class="font-mono-code">拖动或 ← → 键微调</span>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.captcha-overlay {
  position: fixed;
  inset: 0;
  z-index: 2600;
  display: grid;
  place-items: center;
  padding: 16px;
  background: oklch(0.16 0.02 255 / 0.44);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}

.captcha-card {
  width: 362px;
  max-width: 100%;
  padding: 20px;
  border-radius: 16px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  box-shadow:
    0 24px 56px oklch(0.16 0.03 255 / 0.24),
    0 4px 14px oklch(0.16 0.03 255 / 0.08);
  user-select: none;
}

.captcha-card.is-shaking {
  animation: captcha-shake 0.38s ease;
}

@keyframes captcha-shake {
  0%,
  100% {
    transform: translateX(0);
  }
  20% {
    transform: translateX(-7px);
  }
  40% {
    transform: translateX(6px);
  }
  60% {
    transform: translateX(-4px);
  }
  80% {
    transform: translateX(3px);
  }
}

.captcha-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.captcha-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
}

.captcha-shield {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  background: var(--brand-soft);
  color: var(--brand-primary);
  flex-shrink: 0;
}

.captcha-shield svg {
  width: 19px;
  height: 19px;
}

.captcha-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary);
}

.captcha-sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.captcha-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.icon-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}

.icon-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.is-spinning {
  animation: spin 0.8s linear infinite;
}

/* 拼图画布 */
.canvas-box {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 1;
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-track);
  box-shadow: 0 0 0 1px var(--border-subtle);
  touch-action: none;
}

.bg-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

.puzzle-img {
  position: absolute;
  display: block;
  pointer-events: none;
  filter: drop-shadow(0 3px 6px rgba(15, 23, 42, 0.42));
  will-change: left;
}

.puzzle-img.is-snapping {
  transition: left 220ms var(--ease-out-expo);
}

.canvas-skeleton,
.canvas-error {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-secondary);
  background: linear-gradient(110deg, var(--surface-hover) 25%, var(--surface-track) 50%, var(--surface-hover) 75%);
  background-size: 200% 100%;
  animation: shimmer 1.4s ease infinite;
}

.canvas-error {
  animation: none;
  background: var(--surface-hover);
  color: var(--status-danger-fg);
  padding: 12px;
  text-align: center;
}

.retry-btn {
  margin-top: 2px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.retry-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.canvas-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--border-strong);
  border-top-color: var(--brand-primary);
  border-radius: 50%;
  animation: spin 0.75s linear infinite;
}

.status-ribbon {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  font-size: 12px;
  font-weight: 600;
  color: #ffffff;
}

.status-ribbon.is-ok {
  background: rgba(21, 128, 61, 0.92);
}

.status-ribbon.is-err {
  background: rgba(185, 28, 28, 0.92);
}

/* 滑动轨道 */
.slider-track {
  position: relative;
  height: 44px;
  margin-top: 14px;
  border-radius: 10px;
  background: var(--surface-hover);
  border: 1px solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  touch-action: none;
  transition: border-color 160ms ease, background-color 160ms ease;
}

.slider-track.is-dragging {
  border-color: var(--brand-primary);
}

.slider-track.is-success {
  border-color: var(--status-success-fg);
}

.slider-track.is-failed {
  border-color: var(--status-danger-solid);
}

.slider-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: var(--brand-soft);
  border-right: 1px solid oklch(0.6 0.18 258 / 0.35);
  pointer-events: none;
}

.slider-fill.is-snapping {
  transition: width 220ms var(--ease-out-expo);
}

.slider-track.is-success .slider-fill {
  background: var(--status-success-bg);
  border-right-color: var(--status-success-border);
}

.slider-track.is-failed .slider-fill {
  background: var(--status-danger-bg);
  border-right-color: var(--status-danger-border);
}

.slider-hint {
  position: relative;
  z-index: 1;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary);
  pointer-events: none;
  transition: opacity 140ms ease;
}

.slider-hint.is-hidden {
  opacity: 0;
}

.slider-thumb {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  width: 44px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: #161616;
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: grab;
  box-shadow: 0 3px 10px oklch(0.16 0.02 255 / 0.24);
  transition: background-color 150ms ease, box-shadow 150ms ease;
  touch-action: none;
}

.slider-thumb.is-snapping {
  transition: left 220ms var(--ease-out-expo), background-color 150ms ease;
}

.slider-thumb:hover:not(:disabled) {
  background: #000000;
}

.slider-thumb:active:not(:disabled),
.slider-track.is-dragging .slider-thumb {
  cursor: grabbing;
  background: var(--brand-primary);
  box-shadow: 0 4px 14px oklch(0.54 0.21 258 / 0.36);
}

.slider-track.is-success .slider-thumb {
  background: #16a34a;
  cursor: default;
}

.slider-track.is-failed .slider-thumb {
  background: #dc2626;
  cursor: default;
}

.slider-thumb:disabled {
  cursor: default;
}

.thumb-arrows {
  width: 18px;
  height: 18px;
}

.thumb-spinner {
  width: 15px;
  height: 15px;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #ffffff;
  border-radius: 50%;
  animation: spin 0.75s linear infinite;
}

.captcha-foot {
  margin-top: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-muted);
}

/* 过渡动效 */
.captcha-fade-enter-active,
.captcha-fade-leave-active {
  transition: opacity 180ms ease;
}

.captcha-fade-enter-active .captcha-card,
.captcha-fade-leave-active .captcha-card {
  transition: transform 200ms var(--ease-out-expo), opacity 180ms ease;
}

.captcha-fade-enter-from,
.captcha-fade-leave-to {
  opacity: 0;
}

.captcha-fade-enter-from .captcha-card,
.captcha-fade-leave-to .captcha-card {
  transform: translateY(8px) scale(0.97);
  opacity: 0;
}

.ribbon-slide-enter-active,
.ribbon-slide-leave-active {
  transition: transform 180ms var(--ease-out-expo), opacity 160ms ease;
}

.ribbon-slide-enter-from,
.ribbon-slide-leave-to {
  transform: translateY(100%);
  opacity: 0;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes shimmer {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}
</style>
