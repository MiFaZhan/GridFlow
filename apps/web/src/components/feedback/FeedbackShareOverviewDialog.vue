<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, CopyDocument, Key, Search, Setting, Share, TopRight } from '@element-plus/icons-vue'
import type { CustomerFeedbackBoardDTO } from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  boards: CustomerFeedbackBoardDTO[]
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'board-updated', board: CustomerFeedbackBoardDTO): void
  (e: 'open-board-share-settings', board: CustomerFeedbackBoardDTO): void
}>()

const auth = useAuthStore()
const canManageShare = computed(() => auth.can('feedback:share:manage'))

const keyword = ref('')
const statusFilter = ref<'all' | 'on' | 'off'>('all')
const busyBoardIds = ref<Set<number>>(new Set())
const copiedBoardId = ref<number | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      keyword.value = ''
      statusFilter.value = canManageShare.value ? 'all' : 'on'
    }
  }
)

const activeBoards = computed(() => props.boards.filter((b) => !b.isArchived))

const sharedCount = computed(() => activeBoards.value.filter((b) => b.shareEnabled).length)

const filteredBoards = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return activeBoards.value.filter((b) => {
    if (!canManageShare.value && !b.shareEnabled) return false
    if (statusFilter.value === 'on' && !b.shareEnabled) return false
    if (statusFilter.value === 'off' && b.shareEnabled) return false
    if (!kw) return true
    return b.name.toLowerCase().includes(kw) || b.code.toLowerCase().includes(kw)
  })
})

function isBusy(boardId: number) {
  return busyBoardIds.value.has(boardId)
}

function setBusy(boardId: number, busy: boolean) {
  const next = new Set(busyBoardIds.value)
  if (busy) next.add(boardId)
  else next.delete(boardId)
  busyBoardIds.value = next
}

function getShareUrl(board: CustomerFeedbackBoardDTO) {
  if (!board.shareToken) return ''
  return `${window.location.origin}/share/feedback/${board.shareToken}`
}

async function copyShareLink(board: CustomerFeedbackBoardDTO) {
  const url = getShareUrl(board)
  if (!url) return
  const code = board.sharePasscode?.trim()
  const text = code ? `${board.name} 需求反馈进度：${url}\n访问码：${code}` : url
  try {
    await copyText(text)
    copiedBoardId.value = board.id
    ElMessage.success(code ? `已复制「${board.name}」分享链接与访问码` : `已复制「${board.name}」对外分享链接`)
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedBoardId.value = null
    }, 1600)
  } catch {
    ElMessage.error('复制失败，请手动复制')
  }
}

function openPreview(board: CustomerFeedbackBoardDTO) {
  const url = getShareUrl(board)
  if (!url) return
  window.open(url, '_blank', 'noopener')
}

async function handleToggleShare(board: CustomerFeedbackBoardDTO, nextVal: string | number | boolean) {
  if (!canManageShare.value || isBusy(board.id)) return
  const enabled = Boolean(nextVal)
  setBusy(board.id, true)
  try {
    const updated = await feedbackApi.updateBoard(board.id, {
      shareEnabled: enabled,
      allowPublicSubmit: enabled ? board.allowPublicSubmit : false
    })
    emit('board-updated', updated)
    ElMessage.success(enabled ? `已开启「${board.name}」对外分享` : `已关闭「${board.name}」对外分享`)
  } finally {
    setBusy(board.id, false)
  }
}

async function handleTogglePublicSubmit(board: CustomerFeedbackBoardDTO, nextVal: string | number | boolean) {
  if (!canManageShare.value || isBusy(board.id) || !board.shareEnabled) return
  const allow = Boolean(nextVal)
  setBusy(board.id, true)
  try {
    const updated = await feedbackApi.updateBoard(board.id, {
      allowPublicSubmit: allow
    })
    emit('board-updated', updated)
    ElMessage.success(allow ? `已允许「${board.name}」客户在线提单` : `已关闭「${board.name}」客户在线提单`)
  } finally {
    setBusy(board.id, false)
  }
}

function openDetailedSettings(board: CustomerFeedbackBoardDTO) {
  emit('update:modelValue', false)
  emit('open-board-share-settings', board)
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    title="客户对外分享管理"
    size="lg"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="space-y-3">
      <!-- Top Filter & Stats Bar -->
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="flex items-center gap-2 text-xs text-slate-600">
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
            <el-icon :size="12"><Share /></el-icon>
            <span>已开启 {{ sharedCount }} / {{ activeBoards.length }} 个产线</span>
          </span>
          <el-radio-group v-if="canManageShare" v-model="statusFilter" size="small">
            <el-radio-button value="all">全部</el-radio-button>
            <el-radio-button value="on">已开启</el-radio-button>
            <el-radio-button value="off">未开启</el-radio-button>
          </el-radio-group>
        </div>

        <el-input
          v-model="keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索客户产线名称或简码..."
          class="w-56"
        />
      </div>

      <!-- Board Share List -->
      <div v-if="filteredBoards.length === 0" class="py-10 text-center text-xs text-slate-400 bg-slate-50 rounded-lg border border-slate-200">
        {{ activeBoards.length === 0 ? '暂无启用中的客户反馈本' : '当前筛选条件下没有匹配的客户产线' }}
      </div>

      <div v-else class="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
        <div
          v-for="b in filteredBoards"
          :key="b.id"
          class="share-list-row"
          :class="{ 'is-enabled': b.shareEnabled }"
        >
          <!-- Left: Board Identity -->
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: b.color }" />
              <span class="text-xs font-bold text-slate-800 truncate">{{ b.name }}</span>
              <span class="text-[10.5px] font-mono-code px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                {{ b.code }}
              </span>
              <span
                v-if="b.shareEnabled && b.sharePasscode"
                class="inline-flex items-center gap-0.5 text-[10.5px] font-mono-code px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200"
                title="访问码保护已开启"
              >
                <el-icon :size="10"><Key /></el-icon>
                {{ b.sharePasscode }}
              </span>
              <span
                v-else-if="b.shareEnabled"
                class="text-[10.5px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700"
              >
                免访问码
              </span>
            </div>
            <div v-if="b.shareEnabled && b.shareToken" class="text-[11px] font-mono-code text-slate-400 truncate mt-1">
              {{ getShareUrl(b) }}
            </div>
            <div v-else class="text-[11px] text-slate-400 mt-1">
              未开启对外分享 · 开启后即生成客户专属进度页
            </div>
          </div>

          <!-- Right: Controls -->
          <div class="flex items-center gap-2 shrink-0 flex-wrap">
            <template v-if="b.shareEnabled">
              <label
                v-if="canManageShare"
                class="inline-flex items-center gap-1.5 text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-md px-2 py-1"
                title="允许客户在免登录分享页直接提交新需求/问题"
              >
                <span>可提单</span>
                <el-switch
                  size="small"
                  :model-value="b.allowPublicSubmit"
                  :loading="isBusy(b.id)"
                  @change="(v: string | number | boolean) => handleTogglePublicSubmit(b, v)"
                />
              </label>

              <el-button
                size="small"
                type="primary"
                plain
                :icon="copiedBoardId === b.id ? Check : CopyDocument"
                @click="copyShareLink(b)"
              >
                {{ copiedBoardId === b.id ? '已复制' : '复制链接' }}
              </el-button>

              <el-tooltip content="新标签页预览客户分享页" placement="top">
                <el-button size="small" :icon="TopRight" circle @click="openPreview(b)" />
              </el-tooltip>
            </template>

            <el-tooltip v-if="canManageShare" content="配置访问码 / 重置分享链接" placement="top">
              <el-button size="small" :icon="Setting" circle @click="openDetailedSettings(b)" />
            </el-tooltip>

            <el-tooltip
              v-if="canManageShare"
              :content="b.shareEnabled ? '关闭对外分享' : '一键开启对外分享'"
              placement="top"
            >
              <el-switch
                :model-value="b.shareEnabled"
                :loading="isBusy(b.id)"
                @change="(v: string | number | boolean) => handleToggleShare(b, v)"
              />
            </el-tooltip>
          </div>
        </div>
      </div>

      <div class="text-[11.5px] text-slate-400">
        提示：对外分享页实时同步反馈进度与版本发布记录，自动屏蔽内部评估备注、研发负责人与迭代排期等敏感信息。
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.share-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 11px 14px;
  background: #ffffff;
  transition: background-color 120ms ease;
}
.share-list-row:hover {
  background: #f8fafc;
}
.share-list-row.is-enabled {
  background: #fcfffd;
}
.share-list-row.is-enabled:hover {
  background: #f0fdf4;
}
</style>
