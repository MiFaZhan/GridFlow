<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, CopyDocument, Hide, Loading, Lock, View } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import type { AssetKind } from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'
import { assetApi } from '@/api'
import { copyText } from '@/utils/clipboard'

const REVEAL_SECONDS = 10

const props = defineProps<{
  kind: AssetKind
  id: number
  field: string
  mask: string | null
}>()

const auth = useAuthStore()
const value = ref('')
const remaining = ref(0)
const busyAction = ref<'VIEW' | 'COPY' | null>(null)
const copied = ref(false)

const busy = computed(() => busyAction.value !== null)
const countdownPct = computed(() => Math.max(0, Math.min(100, (remaining.value / REVEAL_SECONDS) * 100)))

let interval: ReturnType<typeof setInterval> | undefined
let copyTimer: ReturnType<typeof setTimeout> | undefined
let active = true

function hide() {
  if (interval) {
    clearInterval(interval)
    interval = undefined
  }
  remaining.value = 0
  value.value = ''
}

function handleVisibilityChange() {
  if (document.hidden && value.value) {
    hide()
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onBeforeUnmount(() => {
  active = false
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  hide()
  if (copyTimer) clearTimeout(copyTimer)
})

async function copyRevealedValue() {
  if (!value.value) return
  try {
    await copyText(value.value)
    copied.value = true
    ElMessage.success('已复制凭据明文，请注意安全保管')
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1600)
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}

async function reveal(action: 'VIEW' | 'COPY') {
  if (busy.value) return
  busyAction.value = action
  try {
    const plain = await assetApi.reveal(props.kind, props.id, props.field, action)
    if (!active) return
    if (action === 'COPY') {
      try {
        await copyText(plain)
        copied.value = true
        ElMessage.success('已解密并复制凭据，请注意安全保管')
        if (copyTimer) clearTimeout(copyTimer)
        copyTimer = setTimeout(() => {
          copied.value = false
        }, 1600)
      } catch {
        ElMessage.error('浏览器未允许访问剪贴板')
      }
    } else {
      hide()
      value.value = plain
      remaining.value = REVEAL_SECONDS
      interval = setInterval(() => {
        if (--remaining.value <= 0) hide()
      }, 1000)
    }
  } finally {
    busyAction.value = null
  }
}
</script>

<template>
  <span v-if="!mask" class="secret-empty">未录入</span>

  <span
    v-else-if="!auth.can('asset:secret:reveal')"
    class="secret-locked"
    title="凭据已加密存储，需具备「查看/复制加密凭据明文」权限方可查看"
  >
    <el-icon :size="11"><Lock /></el-icon>
    <span class="font-mono-code">••••••••</span>
  </span>

  <el-popover
    v-else
    :visible="Boolean(value)"
    placement="top-start"
    :width="304"
    popper-class="secret-reveal-popper"
  >
    <template #reference>
      <span class="secret-chip" :class="{ 'is-revealed': Boolean(value) }">
        <span class="secret-text font-mono-code" :title="value ? '明文已在上方浮层展示' : '已加密存储，点击右侧复制或查看'">
          {{ mask }}
        </span>
        <span v-if="remaining" class="secret-timer font-mono-code">{{ remaining }}s</span>
        <span class="secret-actions">
          <button
            type="button"
            class="secret-icon-btn is-primary-act"
            :class="{ 'is-copied': copied }"
            :disabled="busy"
            title="解密并复制凭据（不展示明文）"
            aria-label="解密并复制凭据"
            @click.stop="reveal('COPY')"
          >
            <el-icon :size="13" :class="{ 'is-loading': busyAction === 'COPY' }">
              <Loading v-if="busyAction === 'COPY'" />
              <Check v-else-if="copied" />
              <CopyDocument v-else />
            </el-icon>
          </button>
          <button
            type="button"
            class="secret-icon-btn is-reveal-act"
            :class="{ 'is-active': Boolean(value) }"
            :disabled="busy"
            :title="value ? '立即隐藏明文' : '浮层查看明文（10 秒自动隐藏）'"
            :aria-label="value ? '立即隐藏明文' : '查看明文'"
            @click.stop="value ? hide() : reveal('VIEW')"
          >
            <el-icon :size="13" :class="{ 'is-loading': busyAction === 'VIEW' }">
              <Loading v-if="busyAction === 'VIEW'" />
              <Hide v-else-if="value" />
              <View v-else />
            </el-icon>
          </button>
        </span>
      </span>
    </template>

    <div class="secret-popover-body" @click.stop>
      <div class="secret-popover-head">
        <span class="secret-popover-title">已解密明文（切页自动隐藏）</span>
        <span class="secret-timer font-mono-code">{{ remaining }}s</span>
      </div>
      <div class="secret-plain-box font-mono-code">{{ value }}</div>
      <div class="secret-progress">
        <div class="secret-progress-fill" :style="{ width: `${countdownPct}%` }" />
      </div>
      <div class="secret-popover-foot">
        <button type="button" class="secret-pop-btn is-copy" @click="copyRevealedValue">
          <el-icon :size="12"><Check v-if="copied" /><CopyDocument v-else /></el-icon>
          <span>{{ copied ? '已复制' : '复制明文' }}</span>
        </button>
        <button type="button" class="secret-pop-btn" @click="hide">
          <el-icon :size="12"><Hide /></el-icon>
          <span>立即隐藏</span>
        </button>
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
.secret-empty {
  font-size: 11.5px;
  color: var(--text-muted);
  opacity: 0.72;
}

.secret-locked {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  background: oklch(0.965 0.006 250);
  border: 1px solid var(--border-subtle);
}

.secret-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 1px 4px 1px 7px;
  border-radius: 6px;
  background: oklch(0.97 0.006 250);
  border: 1px solid var(--border-subtle);
  transition:
    background-color 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo);
}

.secret-chip.is-revealed {
  background: #fffbeb;
  border-color: #fcd34d;
}

.secret-text {
  font-size: 11.5px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.secret-timer {
  font-size: 10.5px;
  font-weight: 600;
  color: #b45309;
  padding: 0 5px;
  border-radius: 4px;
  background: #fef3c7;
  flex-shrink: 0;
}

.secret-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.secret-icon-btn {
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.secret-icon-btn.is-primary-act {
  color: var(--text-primary);
}

.secret-icon-btn.is-reveal-act {
  color: var(--text-muted);
}

.secret-icon-btn.is-active {
  background: #fef3c7;
  color: #b45309;
}

.secret-icon-btn:hover:not(:disabled) {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.secret-icon-btn.is-copied {
  color: #16a34a;
  background: #f0fdf4;
}

.secret-icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.secret-popover-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.secret-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.secret-popover-title {
  font-size: 11.5px;
  font-weight: 600;
  color: #92400e;
}

.secret-plain-box {
  padding: 8px 10px;
  border-radius: 7px;
  background: #fffbeb;
  border: 1px solid #fcd34d;
  color: #78350f;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  word-break: break-all;
  user-select: all;
  max-height: 120px;
  overflow-y: auto;
}

.secret-progress {
  height: 3px;
  border-radius: 999px;
  background: #fef3c7;
  overflow: hidden;
}

.secret-progress-fill {
  height: 100%;
  background: #d97706;
  transition: width 950ms linear;
}

.secret-popover-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.secret-pop-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo);
}

.secret-pop-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.secret-pop-btn.is-copy {
  border-color: oklch(0.84 0.08 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.secret-pop-btn.is-copy:hover {
  filter: brightness(0.96);
}
</style>
