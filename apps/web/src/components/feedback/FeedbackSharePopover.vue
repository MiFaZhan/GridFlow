<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, CopyDocument, Key, Refresh, Share, TopRight } from '@element-plus/icons-vue'
import type { CustomerFeedbackBoardDTO } from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'

const props = defineProps<{
  board: CustomerFeedbackBoardDTO
}>()

const emit = defineEmits<{
  (e: 'updated', board: CustomerFeedbackBoardDTO): void
}>()

const auth = useAuthStore()
const canManageShare = computed(() => auth.can('feedback:share:manage'))

const popoverVisible = ref(false)
const savingShare = ref(false)
const savingPublicSubmit = ref(false)
const savingPasscode = ref(false)
const resettingToken = ref(false)
const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const passcodeDraft = ref('')

watch(
  () => [popoverVisible.value, props.board.id, props.board.sharePasscode] as const,
  ([open]) => {
    if (open) {
      passcodeDraft.value = props.board.sharePasscode || ''
    }
  },
  { immediate: true }
)

const shareUrl = computed(() => {
  if (!props.board.shareToken) return ''
  return `${window.location.origin}/share/feedback/${props.board.shareToken}`
})

const passcodeDirty = computed(
  () => passcodeDraft.value.trim() !== (props.board.sharePasscode || '').trim()
)

function buildShareCopyText(board: CustomerFeedbackBoardDTO, url: string) {
  const code = board.sharePasscode?.trim()
  return code ? `${board.name} 需求反馈进度：${url}\n访问码：${code}` : url
}

async function copyShareLink() {
  if (!shareUrl.value) return
  try {
    await copyText(buildShareCopyText(props.board, shareUrl.value))
    copied.value = true
    ElMessage.success(props.board.sharePasscode ? '已复制分享链接与访问码' : '已复制对外分享链接')
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1600)
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function openPreview() {
  if (!shareUrl.value) return
  window.open(shareUrl.value, '_blank', 'noopener')
}

async function handleToggleShare(nextVal: string | number | boolean) {
  if (!canManageShare.value || savingShare.value) return
  const enabled = Boolean(nextVal)
  savingShare.value = true
  try {
    const updated = await feedbackApi.updateBoard(props.board.id, {
      shareEnabled: enabled,
      allowPublicSubmit: enabled ? props.board.allowPublicSubmit : false
    })
    emit('updated', updated)
    ElMessage.success(enabled ? `已开启「${props.board.name}」对外分享` : `已关闭「${props.board.name}」对外分享`)
  } finally {
    savingShare.value = false
  }
}

async function handleTogglePublicSubmit(nextVal: string | number | boolean) {
  if (!canManageShare.value || savingPublicSubmit.value || !props.board.shareEnabled) return
  const allow = Boolean(nextVal)
  savingPublicSubmit.value = true
  try {
    const updated = await feedbackApi.updateBoard(props.board.id, {
      allowPublicSubmit: allow
    })
    emit('updated', updated)
    ElMessage.success(allow ? '已允许客户在线提交新反馈' : '已关闭客户在线提单')
  } finally {
    savingPublicSubmit.value = false
  }
}

async function savePasscode(nextValue?: string) {
  if (!canManageShare.value || savingPasscode.value) return
  const trimmed = (nextValue ?? passcodeDraft.value).trim()
  if (trimmed === (props.board.sharePasscode || '').trim()) return
  savingPasscode.value = true
  try {
    const updated = await feedbackApi.updateBoard(props.board.id, {
      sharePasscode: trimmed || null
    })
    passcodeDraft.value = updated.sharePasscode || ''
    emit('updated', updated)
    ElMessage.success(trimmed ? `访问码已设为 ${trimmed}` : '已取消访问码保护')
  } finally {
    savingPasscode.value = false
  }
}

function generateRandomPasscode() {
  const code = String(Math.floor(1000 + Math.random() * 9000))
  passcodeDraft.value = code
  void savePasscode(code)
}

async function handleResetToken() {
  if (!canManageShare.value || resettingToken.value) return
  try {
    await ElMessageBox.confirm(
      '重置后旧的分享链接将立即失效，客户需使用新链接访问。确定重置吗？',
      '重置分享链接',
      { type: 'warning', confirmButtonText: '确认重置', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  resettingToken.value = true
  try {
    const token = await feedbackApi.resetShareToken(props.board.id)
    emit('updated', {
      ...props.board,
      shareEnabled: true,
      shareToken: token
    })
    ElMessage.success('已生成新的分享链接')
  } finally {
    resettingToken.value = false
  }
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
  <el-popover
    v-model:visible="popoverVisible"
    placement="bottom-end"
    :width="408"
    trigger="click"
    popper-class="fb-share-popper"
  >
    <template #reference>
      <button
        type="button"
        class="share-trigger-btn"
        :class="{ 'is-active': board.shareEnabled }"
        :title="board.shareEnabled ? '对外分享已开启 · 点击管理或复制链接' : '开启与配置对外客户分享'"
      >
        <span v-if="board.shareEnabled" class="share-live-dot" />
        <el-icon :size="13"><Share /></el-icon>
        <span>对外分享</span>
      </button>
    </template>

    <div class="share-pop-body">
      <!-- Popover Header -->
      <div class="share-pop-head">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: board.color }" />
          <span class="text-xs font-bold text-slate-800 truncate">{{ board.name }}</span>
          <span
            class="share-status-chip"
            :class="board.shareEnabled ? 'is-on' : 'is-off'"
          >
            {{ board.shareEnabled ? '共享中' : '未开启' }}
          </span>
        </div>
        <button
          v-if="board.shareEnabled && shareUrl"
          type="button"
          class="share-preview-link"
          title="在新标签页预览客户看到的分享页面"
          @click="openPreview"
        >
          预览客户页 <el-icon :size="11"><TopRight /></el-icon>
        </button>
      </div>

      <!-- Main Enable Toggle (Only for share managers) -->
      <div v-if="canManageShare" class="share-switch-row">
        <div class="min-w-0">
          <div class="text-xs font-semibold text-slate-800">开启免登录对外分享页</div>
          <div class="text-[11px] text-slate-500 mt-0.5 leading-snug">
            客户可实时查看进度与发版记录，自动隐藏内部备注与研发负责人
          </div>
        </div>
        <el-switch
          :model-value="board.shareEnabled"
          :loading="savingShare"
          @change="handleToggleShare"
        />
      </div>

      <!-- Active Share Details -->
      <template v-if="board.shareEnabled">
        <div class="share-url-card">
          <div class="flex items-center justify-between gap-2 mb-1.5">
            <span class="text-[11px] font-semibold text-slate-600">客户专属分享链接</span>
            <button
              v-if="canManageShare"
              type="button"
              class="share-reset-btn"
              :disabled="resettingToken"
              title="重新生成随机链接，旧链接立即失效"
              @click="handleResetToken"
            >
              <el-icon :size="11" :class="{ 'is-loading': resettingToken }"><Refresh /></el-icon>
              <span>重置链接</span>
            </button>
          </div>
          <div class="flex items-center gap-1.5">
            <el-input :model-value="shareUrl" readonly size="small" class="font-mono-code flex-1" />
            <el-button
              size="small"
              type="primary"
              :icon="copied ? Check : CopyDocument"
              @click="copyShareLink"
            >
              {{ copied ? '已复制' : '复制' }}
            </el-button>
          </div>
          <div v-if="board.sharePasscode" class="text-[11px] text-emerald-700 mt-1.5 flex items-center gap-1">
            <el-icon :size="11"><Key /></el-icon>
            <span>已设访问码 <b class="font-mono-code">{{ board.sharePasscode }}</b>（点击复制将一并带出）</span>
          </div>
        </div>

        <!-- Passcode + Public Submit controls (Share managers only) -->
        <template v-if="canManageShare">
          <div class="space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="text-[11.5px] font-medium text-slate-700">访问码保护（可选）</span>
              <button
                type="button"
                class="text-[11px] text-blue-600 hover:underline bg-transparent border-0 cursor-pointer p-0"
                :disabled="savingPasscode"
                @click="generateRandomPasscode"
              >
                随机 4 位码
              </button>
            </div>
            <div class="flex items-center gap-1.5">
              <el-input
                v-model="passcodeDraft"
                size="small"
                maxlength="16"
                clearable
                placeholder="留空表示凭链接直接查看"
                class="flex-1"
                @keydown.enter.prevent="savePasscode()"
                @clear="savePasscode('')"
              />
              <el-button
                size="small"
                :type="passcodeDirty ? 'primary' : 'default'"
                :disabled="!passcodeDirty"
                :loading="savingPasscode"
                @click="savePasscode()"
              >
                保存
              </el-button>
            </div>
          </div>

          <div class="share-switch-row is-compact">
            <div class="min-w-0">
              <div class="text-xs font-medium text-slate-800">允许客户在分享页在线提单</div>
              <div class="text-[11px] text-slate-500 mt-0.5">
                提交后自动进入「待确认」池，支持截图上传
              </div>
            </div>
            <el-switch
              size="small"
              :model-value="board.allowPublicSubmit"
              :loading="savingPublicSubmit"
              @change="handleTogglePublicSubmit"
            />
          </div>
        </template>
      </template>

      <!-- Closed Hint -->
      <div v-else class="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2.5 leading-relaxed">
        开启上方开关后，将立即生成免登录专属链接，可直接复制发到客户微信/钉钉群同步需求进度。
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
.share-trigger-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 140ms ease;
  white-space: nowrap;
}
.share-trigger-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: #eff6ff;
}
.share-trigger-btn.is-active {
  border-color: #86efac;
  background: #f0fdf4;
  color: #15803d;
  font-weight: 600;
}
.share-trigger-btn.is-active:hover {
  border-color: #4ade80;
  background: #dcfce7;
  color: #166534;
}

.share-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #16a34a;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.22);
  flex-shrink: 0;
}

.share-pop-body {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.share-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.share-status-chip {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.share-status-chip.is-on {
  background: #dcfce7;
  color: #15803d;
}
.share-status-chip.is-off {
  background: #f1f5f9;
  color: #64748b;
}

.share-preview-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11.5px;
  color: var(--brand-primary);
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
}
.share-preview-link:hover {
  text-decoration: underline;
}

.share-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 9px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}
.share-switch-row.is-compact {
  padding: 8px 11px;
}

.share-url-card {
  padding: 10px 11px;
  border-radius: 9px;
  background: #f0f9ff;
  border: 1px solid #bae6fd;
}

.share-reset-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: #64748b;
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 0;
}
.share-reset-btn:hover {
  color: #0f172a;
}
.share-reset-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
