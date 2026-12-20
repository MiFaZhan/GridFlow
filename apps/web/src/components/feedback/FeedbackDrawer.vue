<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, CopyDocument, Delete, Link, Plus, RefreshLeft } from '@element-plus/icons-vue'
import {
  FEEDBACK_PRIORITY_LIST,
  FEEDBACK_SOURCE_LABELS,
  FEEDBACK_STATUS_LIST,
  FEEDBACK_TYPE_LIST,
  formatRichTextSummary,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  getStatusMeta,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackItemDTO,
  type CustomerFeedbackLogDTO,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemPriority
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { feedbackApi, type UpdateFeedbackItemPayload } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'
import RichImageField from '@/components/common/RichImageField.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  item: CustomerFeedbackItemDTO | null
  board: CustomerFeedbackBoardDTO | null
  moduleSuggestions?: string[]
  reporterSuggestions?: string[]
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'updated', item: CustomerFeedbackItemDTO): void
  (e: 'deleted', itemId: number): void
  (e: 'open-convert', item: CustomerFeedbackItemDTO, tab: 'create' | 'link'): void
  (e: 'open-work-item', workItemId: number): void
  (e: 'work-item-returned'): void
}>()

const auth = useAuthStore()

const canReview = computed(() => auth.can('feedback:review'))
const canSubmit = computed(() => auth.canAny(['feedback:submit', 'feedback:review']))
const canSelfSubmit = computed(() => auth.can('feedback:submit'))
const canConvert = computed(() => auth.can('feedback:convert'))
const canReturnLinkedWorkItem = computed(
  () =>
    auth.can('work_item:manage_all') ||
    (canConvert.value && auth.can('work_item:write'))
)
const canDeleteAny = computed(() => auth.can('feedback:delete'))
const canEditDraftFields = computed(() => {
  if (!props.item) return false
  if (canReview.value) return true
  if (!canSubmit.value) return false
  return props.item.createdById === auth.user?.id && props.item.status === 'PENDING'
})
const canDeleteItem = computed(() => {
  if (!props.item) return false
  if (canDeleteAny.value) return true
  if (!canSelfSubmit.value) return false
  return (
    props.item.createdById === auth.user?.id &&
    props.item.status === 'PENDING' &&
    props.item.linkedWorkItems.length === 0
  )
})

const loadingLogs = ref(false)
const logs = ref<CustomerFeedbackLogDTO[]>([])
const patchingMeta = ref(false)
const savingText = ref(false)
const deletingItem = ref(false)
const unlinkingId = ref<number | null>(null)
const returningWorkItemId = ref<number | null>(null)
const copiedCode = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const editContent = ref('')
const editCustomerReply = ref('')
const editInternalNote = ref('')
const editModule = ref('')
const editReporter = ref('')
const editPlannedHint = ref('')

const isDirty = computed(() => {
  if (!props.item) return false
  const contentDirty =
    canEditDraftFields.value && editContent.value.trim() !== (props.item.content || '').trim()
  const replyDirty =
    canReview.value && editCustomerReply.value.trim() !== (props.item.customerReply || '').trim()
  const noteDirty =
    canSubmit.value && editInternalNote.value.trim() !== (props.item.internalNote || '').trim()
  return contentDirty || replyDirty || noteDirty
})

async function refreshLogs(id: number) {
  loadingLogs.value = true
  try {
    logs.value = await feedbackApi.itemLogs(id)
  } finally {
    loadingLogs.value = false
  }
}

watch(
  () => [props.modelValue, props.item?.id] as const,
  async ([open, id]) => {
    if (!open || !id || !props.item) return
    editContent.value = props.item.content
    editCustomerReply.value = props.item.customerReply || ''
    editInternalNote.value = props.item.internalNote || ''
    editModule.value = props.item.moduleName || ''
    editReporter.value = props.item.reporterName || ''
    editPlannedHint.value = props.item.plannedReleaseHint || ''
    await refreshLogs(id)
  }
)

watch(
  () => props.item,
  (next) => {
    if (!next || !props.modelValue) return
    editModule.value = next.moduleName || ''
    editReporter.value = next.reporterName || ''
    editPlannedHint.value = next.plannedReleaseHint || ''
  }
)

async function copyCode() {
  if (!props.item?.displayCode) return
  try {
    await copyText(props.item.displayCode)
    copiedCode.value = true
    ElMessage.success(`已复制编号 ${props.item.displayCode}`)
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedCode.value = false
    }, 1500)
  } catch {
    ElMessage.error('复制失败')
  }
}

async function patchMeta(patch: UpdateFeedbackItemPayload, feedbackMsg?: string) {
  if (!props.item || patchingMeta.value) return
  patchingMeta.value = true
  try {
    const updated = await feedbackApi.updateItem(props.item.id, patch)
    emit('updated', updated)
    if (feedbackMsg) ElMessage.success(feedbackMsg)
    await refreshLogs(updated.id)
  } finally {
    patchingMeta.value = false
  }
}

function handleBlurField(field: 'moduleName' | 'reporterName' | 'plannedReleaseHint') {
  if (!props.item) return
  if (field === 'moduleName') {
    const next = editModule.value.trim()
    if (next !== (props.item.moduleName || '').trim()) {
      void patchMeta({ moduleName: next }, '功能模块已更新')
    }
  } else if (field === 'reporterName') {
    const next = editReporter.value.trim()
    if (next !== (props.item.reporterName || '').trim()) {
      void patchMeta({ reporterName: next }, '提出人已更新')
    }
  } else if (field === 'plannedReleaseHint') {
    const next = editPlannedHint.value.trim()
    if (next !== (props.item.plannedReleaseHint || '').trim()) {
      void patchMeta({ plannedReleaseHint: next || null }, '预计排期提示已更新')
    }
  }
}

async function saveTexts() {
  if (!props.item || savingText.value || !isDirty.value) return
  if (canEditDraftFields.value && !editContent.value.trim()) {
    ElMessage.warning('需求/问题描述不能为空')
    return
  }
  savingText.value = true
  try {
    const payload: UpdateFeedbackItemPayload = {
      internalNote: editInternalNote.value.trim() || null
    }
    if (canEditDraftFields.value) {
      payload.content = editContent.value.trim()
    }
    if (canReview.value) {
      payload.customerReply = editCustomerReply.value.trim() || null
    }
    const updated = await feedbackApi.updateItem(props.item.id, payload)
    ElMessage.success('内容已保存')
    emit('updated', updated)
    await refreshLogs(updated.id)
  } finally {
    savingText.value = false
  }
}

async function handleReturnWorkItem(workItemId: number, code: string) {
  if (!props.item || !canReturnLinkedWorkItem.value) return
  try {
    await ElMessageBox.confirm(
      `确定将研发需求 ${code} 退回客户反馈池吗？若该需求由客户反馈转入生成，将一并移出当前迭代/待办池并使本条反馈回到「待排期」。`,
      '退回客户反馈池',
      {
        type: 'warning',
        confirmButtonText: '确认退回',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }
  returningWorkItemId.value = workItemId
  try {
    const res = await workItemApi.returnToFeedback([workItemId])
    ElMessage.success(
      res.deletedWorkItemIds.includes(workItemId)
        ? `已将 ${code} 移出研发排期并退回客户反馈池`
        : `已解除与标准需求 ${code} 的关联并退回待排期`
    )
    emit('work-item-returned')
    await refreshLogs(props.item.id)
  } finally {
    returningWorkItemId.value = null
  }
}

async function handleUnlink(workItemId: number, code: string) {
  if (!props.item || !canConvert.value) return
  try {
    await ElMessageBox.confirm(`确定取消关联研发需求 ${code} 吗？`, '取消关联', {
      type: 'warning',
      confirmButtonText: '确认取消',
      cancelButtonText: '保留'
    })
  } catch {
    return
  }
  unlinkingId.value = workItemId
  try {
    const updated = await feedbackApi.unlinkWorkItem(props.item.id, workItemId)
    emit('updated', updated)
    ElMessage.success(`已取消关联 ${code}`)
    await refreshLogs(updated.id)
  } finally {
    unlinkingId.value = null
  }
}

async function handleDeleteCurrentItem() {
  if (!props.item || deletingItem.value) return
  const target = props.item
  const hint =
    target.linkedWorkItems.length > 0
      ? `确定删除客户反馈 ${target.displayCode} 吗？已关联的 ${target.linkedWorkItems.length} 条研发需求会保留不受影响，但会解除关联。`
      : `确定删除客户反馈 ${target.displayCode} 吗？删除后不可恢复。`
  try {
    await ElMessageBox.confirm(hint, '删除客户反馈', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  deletingItem.value = true
  try {
    await feedbackApi.removeItem(target.id)
    ElMessage.success(`已删除 ${target.displayCode}`)
    emit('deleted', target.id)
    emit('update:modelValue', false)
  } finally {
    deletingItem.value = false
  }
}

async function handleBeforeClose(done: () => void) {
  if (!isDirty.value) {
    done()
    return
  }
  try {
    await ElMessageBox.confirm('当前有未保存的文本改动，确认放弃并关闭吗？', '放弃未保存更改', {
      type: 'warning',
      confirmButtonText: '放弃并关闭',
      cancelButtonText: '继续编辑'
    })
    done()
  } catch {
    // stay open
  }
}

function handleShortcutSave(event: KeyboardEvent) {
  if (!props.modelValue) return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (isDirty.value) void saveTexts()
  }
}

onMounted(() => window.addEventListener('keydown', handleShortcutSave))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleShortcutSave)
  if (copyTimer) clearTimeout(copyTimer)
})

function formatTime(iso: string) {
  return dayjs(iso).format('YYYY-MM-DD HH:mm')
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    size="md"
    :destroy-on-close="false"
    :before-close="handleBeforeClose"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="drawer-head">
        <div class="drawer-head-left">
          <span
            v-if="item"
            class="pm-pill-dot"
            :style="{ background: item.boardColor }"
          />
          <span class="drawer-code font-mono-code">{{ item?.displayCode || '反馈详情' }}</span>
          <button
            v-if="item"
            type="button"
            class="drawer-copy-btn"
            :class="{ 'is-copied': copiedCode }"
            title="复制编号"
            @click="copyCode"
          >
            <el-icon :size="12">
              <Check v-if="copiedCode" />
              <CopyDocument v-else />
            </el-icon>
          </button>
          <span v-if="item" class="source-tag">{{ FEEDBACK_SOURCE_LABELS[item.source] }}</span>
          <span v-if="item?.releaseVersion" class="release-tag font-mono-code">
            已发 {{ item.releaseVersion }}
          </span>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span v-if="patchingMeta" class="text-xs text-blue-600">同步中...</span>
          <el-button
            v-if="item && canDeleteItem"
            size="small"
            link
            type="danger"
            :icon="Delete"
            :loading="deletingItem"
            @click="handleDeleteCurrentItem"
          >
            删除
          </el-button>
        </div>
      </div>
    </template>

    <div v-if="item" class="drawer-body">
      <!-- Editable Property Sheet (Admin) / Summary (Member) -->
      <div v-if="canReview" class="prop-sheet">
        <label class="prop-field">
          <span class="prop-label">反馈状态</span>
          <el-select
            :model-value="item.status"
            size="small"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: FeedbackStatus) => patchMeta({ status: v }, `状态已切为「${getFeedbackStatusMeta(v).label}」`)"
          >
            <el-option v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value">
              <span class="inline-flex items-center gap-1.5">
                <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                <span>{{ st.label }}</span>
              </span>
            </el-option>
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">优先级</span>
          <el-select
            :model-value="item.priority"
            size="small"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: WorkItemPriority) => patchMeta({ priority: v }, `优先级已改为「${getFeedbackPriorityMeta(v).label}」`)"
          >
            <el-option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value">
              <span class="inline-flex items-center gap-1.5">
                <span class="pm-pill-dot" :style="{ background: p.dotColor }" />
                <span>{{ p.label }}</span>
              </span>
            </el-option>
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">反馈类型</span>
          <el-select
            :model-value="item.type"
            size="small"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: FeedbackType) => patchMeta({ type: v }, `类型已改为「${getFeedbackTypeMeta(v).label}」`)"
          >
            <el-option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">提交日期</span>
          <el-date-picker
            :model-value="item.reportedAt"
            type="date"
            size="small"
            value-format="YYYY-MM-DD"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: string) => v && patchMeta({ reportedAt: v }, '提交日期已更新')"
          />
        </label>

        <label v-if="board && board.sections.length > 0" class="prop-field">
          <span class="prop-label">所属专题</span>
          <el-select
            :model-value="item.sectionId ?? '__none__'"
            size="small"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: number | '__none__') => patchMeta({ sectionId: v === '__none__' ? null : v }, '专题已更新')"
          >
            <el-option label="未分专题" value="__none__" />
            <el-option v-for="sec in board.sections" :key="sec.id" :label="sec.name" :value="sec.id" />
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">功能模块</span>
          <input
            v-model="editModule"
            list="fb-drawer-modules"
            class="drawer-input"
            placeholder="失焦自动保存"
            @blur="handleBlurField('moduleName')"
            @keydown.enter.prevent="($event.target as HTMLInputElement)?.blur()"
          />
          <datalist id="fb-drawer-modules">
            <option v-for="m in moduleSuggestions || []" :key="m" :value="m" />
          </datalist>
        </label>

        <label class="prop-field">
          <span class="prop-label">客户提出人</span>
          <input
            v-model="editReporter"
            list="fb-drawer-reporters"
            class="drawer-input"
            placeholder="提出人姓名/科室"
            @blur="handleBlurField('reporterName')"
            @keydown.enter.prevent="($event.target as HTMLInputElement)?.blur()"
          />
          <datalist id="fb-drawer-reporters">
            <option v-for="r in reporterSuggestions || []" :key="r" :value="r" />
          </datalist>
        </label>

        <label class="prop-field">
          <span class="prop-label">预计排期提示（客户可见）</span>
          <input
            v-model="editPlannedHint"
            class="drawer-input"
            placeholder="例如：12月下旬版本"
            @blur="handleBlurField('plannedReleaseHint')"
            @keydown.enter.prevent="($event.target as HTMLInputElement)?.blur()"
          />
        </label>

        <label class="prop-field">
          <span class="prop-label">预估工作量（人天，仅内部）</span>
          <el-input-number
            :model-value="item.estimatedDays ?? undefined"
            :min="0"
            :max="999"
            :step="0.5"
            :precision="1"
            size="small"
            controls-position="right"
            placeholder="可选"
            class="w-full"
            @change="(v: number | undefined) => patchMeta({ estimatedDays: v ?? null }, '预估工作量已更新')"
          />
        </label>

        <div class="prop-meta-foot">
          <span>客户：<b>{{ item.boardName }}</b></span>
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              :checked="item.autoSyncStatus"
              @change="patchMeta({ autoSyncStatus: !item.autoSyncStatus }, !item.autoSyncStatus ? '已开启研发状态自动联动' : '已关闭研发状态自动联动')"
            />
            <span>随关联研发需求自动联动状态</span>
          </label>
        </div>
      </div>

      <!-- Member Read-Only Header Summary -->
      <div v-else class="member-meta-card">
        <div class="flex flex-wrap items-center gap-2 mb-2">
          <span class="pm-pill" style="background: #fff; border-color: #e2e8f0">
            <span class="pm-pill-dot" :style="{ background: item.boardColor }" />
            {{ item.boardName }}
          </span>
          <span v-if="item.sectionName" class="pm-pill" style="background: #fff">{{ item.sectionName }}</span>
          <span
            class="pm-pill"
            :style="{
              color: getFeedbackStatusMeta(item.status).color,
              backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
              borderColor: getFeedbackStatusMeta(item.status).borderColor
            }"
          >
            {{ getFeedbackStatusMeta(item.status).label }}
          </span>
          <span
            class="pm-pill"
            :style="{
              color: getFeedbackPriorityMeta(item.priority).color,
              backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
              borderColor: getFeedbackPriorityMeta(item.priority).borderColor
            }"
          >
            {{ getFeedbackPriorityMeta(item.priority).label }}
          </span>
        </div>
        <div class="grid grid-cols-2 gap-2 text-xs text-slate-600">
          <div>提出人：<b>{{ item.reporterName || '—' }}</b></div>
          <div>提交日期：<b class="font-mono-code">{{ item.reportedAt }}</b></div>
          <div>功能模块：<b>{{ item.moduleName || '—' }}</b></div>
          <div>预计排期：<b>{{ item.plannedReleaseHint || '—' }}</b></div>
        </div>
      </div>

      <!-- Linked WorkItems Section -->
      <div class="link-section">
        <div class="flex items-center justify-between gap-2 mb-2">
          <span class="text-xs font-semibold text-slate-700">
            关联研发需求与排期（{{ item.linkedWorkItems.length }}）
          </span>
          <div v-if="canConvert" class="flex items-center gap-1.5">
            <el-button
              size="small"
              type="primary"
              plain
              :icon="Plus"
              @click="emit('open-convert', item, 'create')"
            >
              转入研发 / 拆分
            </el-button>
            <el-button
              size="small"
              plain
              :icon="Link"
              @click="emit('open-convert', item, 'link')"
            >
              关联已有
            </el-button>
          </div>
        </div>

        <div v-if="item.linkedWorkItems.length === 0" class="empty-link-box">
          尚未关联研发需求；评估通过后点击「转入研发 / 拆分」即可一键进入产品待办或双周迭代。
        </div>

        <div v-else class="space-y-1.5">
          <div
            v-for="wi in item.linkedWorkItems"
            :key="wi.workItemId"
            class="linked-wi-card"
            @click="emit('open-work-item', wi.workItemId)"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap text-xs">
                <span class="pm-pill-dot" :style="{ background: wi.projectColor }" />
                <span class="font-mono-code font-semibold text-slate-800">{{ wi.code }}</span>
                <span class="text-slate-500">{{ wi.projectName }}</span>
                <span v-if="wi.sprintName" class="px-1.5 py-0.2 text-[11px] rounded bg-blue-50 text-blue-700">
                  {{ wi.sprintName }}
                </span>
                <span v-else class="text-[11px] text-slate-400">待办池</span>
                <span
                  class="px-1.5 py-0.2 text-[11px] rounded"
                  :style="{
                    color: getStatusMeta(wi.status).color,
                    backgroundColor: getStatusMeta(wi.status).bgColor
                  }"
                >
                  {{ getStatusMeta(wi.status).label }}
                </span>
                <span v-if="wi.ownerName" class="text-[11px] text-slate-500">@{{ wi.ownerName }}</span>
              </div>
              <div class="text-xs text-slate-600 truncate mt-1">{{ formatRichTextSummary(wi.description, 140) }}</div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <el-button
                v-if="canReturnLinkedWorkItem && wi.status !== 'RELEASED'"
                size="small"
                link
                type="warning"
                :icon="RefreshLeft"
                :loading="returningWorkItemId === wi.workItemId"
                title="退回客户反馈池（移出迭代/待办池）"
                @click.stop="handleReturnWorkItem(wi.workItemId, wi.code)"
              >
                退回反馈池
              </el-button>
              <el-button
                v-if="canConvert"
                size="small"
                link
                type="danger"
                :icon="Delete"
                :loading="unlinkingId === wi.workItemId"
                title="仅取消关联（保留研发需求）"
                @click.stop="handleUnlink(wi.workItemId, wi.code)"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- Content -->
      <div>
        <div class="flex items-center justify-between mb-1.5">
          <label class="text-xs font-semibold text-slate-700">需求 / 问题描述</label>
          <span class="vis-badge is-public">客户可见</span>
        </div>
        <RichImageField
          :model-value="canEditDraftFields ? editContent : item.content"
          :readonly="!canEditDraftFields"
          :rows="4"
          placeholder="请输入客户原始需求或问题描述，支持粘贴截图或上传 Word / PDF / MD 等附件..."
          @update:model-value="(v) => (editContent = v)"
        />
      </div>

      <!-- Customer Reply -->
      <div>
        <div class="flex items-center justify-between mb-1.5">
          <label class="text-xs font-semibold text-slate-700">对外答复 / 处理说明</label>
          <span class="vis-badge is-public">客户分享页可见</span>
        </div>
        <RichImageField
          :model-value="canReview ? editCustomerReply : item.customerReply || ''"
          :readonly="!canReview"
          :rows="3"
          placeholder="写给客户的回复、已有功能指引或上线说明，支持附带截图与文档附件..."
          empty-text="暂无对外答复"
          @update:model-value="(v) => (editCustomerReply = v)"
        />
      </div>

      <!-- Internal Note -->
      <div>
        <div class="flex items-center justify-between mb-1.5">
          <label class="text-xs font-semibold text-slate-700">内部评估 / 研发备注</label>
          <span class="vis-badge is-private">仅内部可见 · 对外严格隐藏</span>
        </div>
        <RichImageField
          :model-value="canSubmit ? editInternalNote : item.internalNote || ''"
          :readonly="!canSubmit"
          :rows="3"
          upload-scope="internal"
          placeholder="记录技术评估、工作量判断、方案文档等，支持粘贴截图或拖拽 Word / PDF / MD 附件（客户不可见）..."
          empty-text="暂无内部备注"
          @update:model-value="(v) => (editInternalNote = v)"
        />
      </div>

      <div v-if="canSubmit || canReview" class="flex items-center justify-between gap-2">
        <span class="text-[11.5px] text-slate-400">
          {{ isDirty ? '有未保存的文本更改，可按 ⌘/Ctrl+S 快速保存' : '上方属性修改后自动保存' }}
        </span>
        <el-button type="primary" size="small" :loading="savingText" :disabled="!isDirty" @click="saveTexts">
          保存内容与备注
        </el-button>
      </div>

      <!-- Audit Timeline -->
      <div>
        <div class="text-xs font-semibold text-slate-600 mb-2.5">操作与联动轨迹</div>
        <el-skeleton v-if="loadingLogs" :rows="3" animated />
        <div v-else-if="logs.length === 0" class="text-xs text-slate-400">暂无变更记录</div>
        <ol v-else class="audit-timeline">
          <li v-for="log in logs" :key="log.id" class="audit-node">
            <span class="audit-dot" />
            <div class="audit-content">
              <div class="audit-meta">
                <span class="font-medium text-slate-700">{{ log.operatorLabel }}</span>
                <span class="font-mono-code text-[11px] text-slate-400">{{ formatTime(log.createdAt) }}</span>
              </div>
              <div class="audit-text">
                <template v-if="log.fieldName && log.oldValue !== null">
                  修改 <strong>{{ log.fieldName }}</strong>：
                  <span class="line-through text-slate-400">{{ log.oldValue }}</span>
                  → <span class="font-medium text-blue-700">{{ log.newValue }}</span>
                </template>
                <template v-else-if="log.fieldName">
                  <strong>{{ log.fieldName }}</strong>：{{ log.newValue || '-' }}
                </template>
                <template v-else>
                  {{ log.action }}：{{ log.newValue || '-' }}
                </template>
              </div>
            </div>
          </li>
        </ol>
      </div>
    </div>
  </AppDrawer>
</template>

<style scoped>
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding-right: 12px;
}
.drawer-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.drawer-code {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
}
.drawer-copy-btn {
  width: 24px;
  height: 24px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--surface-card);
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}
.drawer-copy-btn.is-copied {
  border-color: var(--status-success-border);
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}
.source-tag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
}
.release-tag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #15803d;
}
.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.prop-sheet {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: oklch(0.982 0.005 250);
  border: 1px solid var(--border-subtle);
}
.prop-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.prop-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.drawer-input {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
}
.drawer-input:focus {
  border-color: var(--brand-primary);
  box-shadow: var(--focus-ring);
}
.prop-meta-foot {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
}
.member-meta-card {
  padding: 12px 14px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}
.link-section {
  padding: 12px 14px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}
.empty-link-box {
  font-size: 12px;
  color: var(--text-muted);
  padding: 8px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px dashed var(--border-default);
}
.linked-wi-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.linked-wi-card:hover {
  border-color: var(--brand-primary);
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.08);
}
.vis-badge {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  font-weight: 600;
}
.vis-badge.is-public {
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
}
.vis-badge.is-private {
  background: #fef3c7;
  color: #b45309;
  border: 1px solid #fde68a;
}
.audit-timeline {
  list-style: none;
  margin: 0;
  padding: 0 0 0 14px;
  border-left: 1.5px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.audit-node {
  position: relative;
}
.audit-dot {
  position: absolute;
  left: -19px;
  top: 5px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--brand-primary);
}
.audit-content {
  font-size: 12px;
  line-height: 1.5;
}
.audit-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.audit-text {
  color: var(--text-secondary);
  word-break: break-word;
}
</style>
