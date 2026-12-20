<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, CopyDocument, RefreshLeft, TopRight } from '@element-plus/icons-vue'
import {
  canEditWorkItem,
  canReturnWorkItemToFeedback,
  getFeedbackStatusMeta,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  isWorkItemInClosedSprint,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type ReturnWorkItemsToFeedbackResult,
  type WorkItemDTO,
  type WorkItemLogDTO,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { workItemApi, type CreateWorkItemPayload } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useFeedbackStore } from '@/stores/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'
import RichImageField from '@/components/common/RichImageField.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    item: WorkItemDTO | null
    readonly?: boolean
  }>(),
  { readonly: false }
)

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'updated', item: WorkItemDTO): void
  (e: 'returned-to-feedback', result: ReturnWorkItemsToFeedbackResult): void
}>()

const router = useRouter()
const auth = useAuthStore()
const feedbackStore = useFeedbackStore()
const workspace = useWorkspaceStore()

function jumpToCustomerFeedback(boardId: number, feedbackId: number) {
  emit('update:modelValue', false)
  void router.push({
    path: '/customer-feedback',
    query: { boardId: String(boardId), feedbackId: String(feedbackId) }
  })
}

const canManageAll = computed(() => auth.can('work_item:manage_all'))
const effectiveReadonly = computed(
  () => props.readonly || !props.item || !canEditWorkItem(props.item, auth.user)
)
const canEditOwner = computed(() => {
  if (effectiveReadonly.value || !props.item) return false
  if (canManageAll.value) return true
  return props.item.createdById === auth.user?.id
})
const canReturnToFeedback = computed(
  () => !props.readonly && Boolean(props.item && canReturnWorkItemToFeedback(props.item, auth.user))
)
const assignableSprints = computed(() =>
  canManageAll.value ? workspace.sprints : workspace.sprints.filter((s) => s.status !== 'CLOSED')
)
const assignableUsers = computed(() =>
  canManageAll.value ? workspace.users : auth.user ? [auth.user] : []
)
const moduleSuggestions = computed(() =>
  props.item ? workspace.modulesByProject[props.item.projectId] || [] : []
)

const readonlyReason = computed(() => {
  if (props.readonly || !props.item) return ''
  if (canEditWorkItem(props.item, auth.user)) return ''
  if (!auth.canAny(['work_item:write', 'work_item:manage_all'])) {
    return '当前账号仅具备查看权限，不可编辑需求'
  }
  if (isWorkItemInClosedSprint(props.item)) {
    return '所在迭代已归档，当前仅具备「全局需求管理」权限者可修改'
  }
  return '他人负责的需求，当前仅支持查看详情与变更记录'
})

const loadingLogs = ref(false)
const logs = ref<WorkItemLogDTO[]>([])
const carryOvers = ref<
  Array<{
    id: number
    fromSprintName: string
    toSprintName: string
    statusAtCarry: WorkItemStatus
    operatorName: string
    carriedAt: string
  }>
>([])

const editDesc = ref('')
const editRemark = ref('')
const editModule = ref('')
const saving = ref(false)
const patchingMeta = ref(false)
const returningToFeedback = ref(false)
const copiedCode = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const isDirty = computed(() => {
  if (!props.item || effectiveReadonly.value) return false
  return (
    editDesc.value.trim() !== (props.item.description || '').trim() ||
    editRemark.value.trim() !== (props.item.remark || '').trim()
  )
})

const FIELD_LABELS: Record<string, string> = {
  projectId: '所属项目',
  project: '所属项目',
  moduleName: '功能模块',
  type: '需求类型',
  description: '详细描述',
  priority: '优先级',
  ownerId: '负责人',
  owner: '负责人',
  sprintId: '所属迭代',
  sprint: '所属迭代',
  status: '完成状态',
  remark: '补充备注'
}

function formatFieldLabel(name: string) {
  return FIELD_LABELS[name] || name
}

async function refreshLogs(itemId: number) {
  loadingLogs.value = true
  try {
    const res = await workItemApi.logs(itemId)
    logs.value = res.logs
    carryOvers.value = res.carryOvers
  } finally {
    loadingLogs.value = false
  }
}

watch(
  () => [props.modelValue, props.item?.id] as const,
  async ([open, id]) => {
    if (!open || !id || !props.item) return
    editDesc.value = props.item.description
    editRemark.value = props.item.remark || ''
    editModule.value = props.item.moduleName || ''
    await refreshLogs(id)
  }
)

watch(
  () => props.item,
  (next) => {
    if (!next || !props.modelValue) return
    editModule.value = next.moduleName || ''
  }
)

async function copyItemCode() {
  if (!props.item?.code) return
  try {
    await copyText(props.item.code)
    copiedCode.value = true
    ElMessage.success(`已复制编号 ${props.item.code}`)
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedCode.value = false
    }, 1500)
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}

async function patchMeta(patch: Partial<CreateWorkItemPayload>, feedback?: string) {
  if (!props.item || effectiveReadonly.value || patchingMeta.value) return
  patchingMeta.value = true
  try {
    const updated = await workItemApi.update(props.item.id, patch)
    emit('updated', updated)
    if (patch.moduleName) {
      workspace.registerModuleSuggestion(updated.projectId, patch.moduleName)
    }
    if (feedback) ElMessage.success(feedback)
    await refreshLogs(updated.id)
  } finally {
    patchingMeta.value = false
  }
}

function handleSprintSelectChange(v: number | '__none__' | '__return_feedback__') {
  if (v === '__return_feedback__') {
    void handleReturnToFeedback()
    return
  }
  void patchMeta({ sprintId: v === '__none__' ? null : v }, '所属迭代已更新')
}

async function handleReturnToFeedback() {
  if (!props.item || !canReturnToFeedback.value || returningToFeedback.value) return
  const target = props.item
  const notes: string[] = []
  if (target.createdFromFeedback) {
    notes.push(
      `确定将「${target.code}」退回客户反馈池吗？将移除本次排期生成的研发需求单，关联客户反馈自动回到「客户反馈 → 待排期」，不再停留在产品待办池。`
    )
  } else {
    notes.push(
      `「${target.code}」为产品标准需求（手动关联客户反馈）。确认解除关联并将客户反馈退回「待排期」吗？原研发需求将保留。`
    )
  }
  if (['IN_PROGRESS', 'INTEGRATING', 'COMPLETED', 'PENDING_RELEASE'].includes(target.status)) {
    notes.push('注意：该需求当前已开始开发或待上线，请确认是否退回。')
  }

  try {
    await ElMessageBox.confirm(notes.join('\n'), '退回客户反馈池', {
      type: 'warning',
      confirmButtonText: '确认退回',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }

  returningToFeedback.value = true
  try {
    const res = await workItemApi.returnToFeedback([target.id])
    const wasDeleted = res.deletedWorkItemIds.includes(target.id)
    ElMessage.success(
      wasDeleted
        ? '已退回客户反馈池，关联客户反馈已回到「待排期」'
        : '已解除客户反馈关联，关联反馈已回到「待排期」'
    )
    if (auth.can('feedback:view')) {
      void feedbackStore.refreshSummary()
    }
    emit('returned-to-feedback', res)
    if (wasDeleted) {
      emit('update:modelValue', false)
    } else {
      const latest = await workItemApi.get(target.id)
      emit('updated', latest)
      await refreshLogs(target.id)
    }
  } finally {
    returningToFeedback.value = false
  }
}

function handleModuleBlur() {
  if (!props.item || effectiveReadonly.value) return
  const next = editModule.value.trim()
  if (next === (props.item.moduleName || '').trim()) return
  void patchMeta({ moduleName: next }, '功能模块已更新')
}

async function saveDetail() {
  if (!props.item || effectiveReadonly.value || saving.value) return
  if (!editDesc.value.trim()) {
    ElMessage.warning('详细描述不能为空')
    return
  }
  saving.value = true
  try {
    const updated = await workItemApi.update(props.item.id, {
      description: editDesc.value.trim(),
      remark: editRemark.value.trim() || null
    })
    ElMessage.success('详情已保存')
    emit('updated', updated)
    await refreshLogs(props.item.id)
  } finally {
    saving.value = false
  }
}

async function handleBeforeClose(done: () => void) {
  if (!isDirty.value) {
    done()
    return
  }
  try {
    await ElMessageBox.confirm('当前有未保存的描述或备注改动，确认放弃修改并关闭吗？', '放弃未保存更改', {
      type: 'warning',
      confirmButtonText: '放弃并关闭',
      cancelButtonText: '继续编辑',
      confirmButtonClass: 'el-button--danger'
    })
    done()
  } catch {
    // keep drawer open
  }
}

function handleShortcutSave(event: KeyboardEvent) {
  if (!props.modelValue || effectiveReadonly.value) return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (isDirty.value) void saveDetail()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleShortcutSave)
})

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
          <span class="drawer-code font-mono-code">{{ item?.code || '需求详情' }}</span>
          <button
            v-if="item?.code"
            type="button"
            class="drawer-copy-btn"
            :class="{ 'is-copied': copiedCode }"
            title="复制需求编号"
            aria-label="复制需求编号"
            @click="copyItemCode"
          >
            <el-icon :size="12">
              <Check v-if="copiedCode" />
              <CopyDocument v-else />
            </el-icon>
          </button>
          <CarryOverBadge v-if="item && item.carryOverCount > 0" :count="item.carryOverCount" size="sm" />
        </div>
        <span v-if="patchingMeta" class="drawer-syncing">同步中...</span>
      </div>
    </template>

    <div v-if="item" class="drawer-body">
      <!-- Editable Property Sheet (or Read-only Summary) -->
      <div v-if="!effectiveReadonly" class="prop-sheet">
        <label class="prop-field">
          <span class="prop-label">完成状态</span>
          <el-select
            :model-value="item.status"
            size="small"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: WorkItemStatus) => patchMeta({ status: v }, `状态已切为「${getStatusMeta(v).label}」`)"
          >
            <el-option v-for="st in WORK_ITEM_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value">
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
            @update:model-value="(v: WorkItemPriority) => patchMeta({ priority: v }, `优先级已改为 ${v}`)"
          >
            <el-option v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value">
              <span class="inline-flex items-center gap-1.5">
                <span class="pm-pill-dot" :style="{ background: p.dotColor }" />
                <span class="font-mono-code">{{ p.label }}</span>
              </span>
            </el-option>
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">需求类型</span>
          <el-select
            :model-value="item.type"
            size="small"
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: WorkItemType) => patchMeta({ type: v }, `类型已改为「${getTypeMeta(v).label}」`)"
          >
            <el-option v-for="t in WORK_ITEM_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value">
              <span class="inline-flex items-center gap-1.5">
                <span class="pm-pill-dot" :style="{ background: t.dotColor }" />
                <span>{{ t.label }}</span>
              </span>
            </el-option>
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">负责人</span>
          <el-select
            :model-value="item.ownerId ?? '__none__'"
            size="small"
            filterable
            class="w-full"
            :disabled="!canEditOwner || patchingMeta"
            :title="!canEditOwner ? '管理员指派的需求不可修改负责人' : undefined"
            @update:model-value="(v: number | '__none__') => patchMeta({ ownerId: v === '__none__' ? null : v }, '负责人已更新')"
          >
            <el-option label="未分配" value="__none__" />
            <el-option
              v-for="u in assignableUsers"
              :key="u.id"
              :label="canManageAll ? u.realName : `${u.realName}（本人）`"
              :value="u.id"
            />
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">所属项目</span>
          <el-select
            :model-value="item.projectId"
            size="small"
            filterable
            class="w-full"
            :disabled="patchingMeta"
            @update:model-value="(v: number) => patchMeta({ projectId: v }, '所属项目已更新')"
          >
            <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id">
              <span class="inline-flex items-center gap-1.5">
                <span class="pm-pill-dot" :style="{ background: p.color }" />
                <span>{{ p.name }}</span>
              </span>
            </el-option>
          </el-select>
        </label>

        <label class="prop-field">
          <span class="prop-label">所属迭代</span>
          <el-select
            :model-value="item.sprintId ?? '__none__'"
            size="small"
            filterable
            class="w-full"
            :disabled="patchingMeta || returningToFeedback"
            @update:model-value="handleSprintSelectChange"
          >
            <el-option
              v-if="canReturnToFeedback"
              label="退回客户反馈池（取消本次排期）"
              value="__return_feedback__"
            />
            <el-option label="未排期（产品待办）" value="__none__" />
            <el-option v-for="sp in assignableSprints" :key="sp.id" :label="sp.name" :value="sp.id" />
          </el-select>
        </label>

        <label class="prop-field prop-field-wide">
          <span class="prop-label">功能模块</span>
          <input
            v-model="editModule"
            :list="`drawer-mod-${item.projectId}`"
            class="drawer-module-input"
            placeholder="输入模块名，失焦或回车自动保存"
            @blur="handleModuleBlur"
            @keydown.enter.prevent="($event.target as HTMLInputElement)?.blur()"
          />
          <datalist :id="`drawer-mod-${item.projectId}`">
            <option v-for="m in moduleSuggestions" :key="m" :value="m" />
          </datalist>
        </label>

        <div class="prop-meta-foot">
          <span>创建于 <b class="font-mono-code">{{ formatTime(item.createdAt) }}</b></span>
          <span>延期结转 <b>{{ item.carryOverCount > 0 ? `${item.carryOverCount} 次` : '无' }}</b></span>
        </div>
      </div>

      <!-- Read-only Overview -->
      <template v-else>
        <div class="flex flex-wrap items-center gap-2">
          <span class="pm-pill" :style="{ background: '#f1f5f9', color: '#0f172a' }">
            <span class="pm-pill-dot" :style="{ background: item.project?.color || '#2563eb' }" />
            {{ item.project?.name }}
          </span>
          <span v-if="item.moduleName" class="pm-pill" style="background: #f8fafc; border-color: #e2e8f0">
            {{ item.moduleName }}
          </span>
          <span
            class="pm-pill"
            :style="{
              color: getTypeMeta(item.type).color,
              backgroundColor: getTypeMeta(item.type).bgColor,
              borderColor: getTypeMeta(item.type).borderColor
            }"
          >
            {{ getTypeMeta(item.type).label }}
          </span>
          <span
            class="pm-pill font-mono-code"
            :style="{
              color: getPriorityMeta(item.priority).color,
              backgroundColor: getPriorityMeta(item.priority).bgColor,
              borderColor: getPriorityMeta(item.priority).borderColor
            }"
          >
            {{ item.priority }}
          </span>
          <span
            class="pm-pill"
            :style="{
              color: getStatusMeta(item.status).color,
              backgroundColor: getStatusMeta(item.status).bgColor,
              borderColor: getStatusMeta(item.status).borderColor
            }"
          >
            {{ getStatusMeta(item.status).label }}
          </span>
        </div>

        <div class="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
          <div>
            <span class="text-slate-400">负责人：</span>
            <span class="font-medium text-slate-700">{{ item.owner?.realName || '未分配' }}</span>
          </div>
          <div>
            <span class="text-slate-400">所属迭代：</span>
            <span class="font-medium text-slate-700">{{ item.sprint?.name || '未排期' }}</span>
          </div>
          <div>
            <span class="text-slate-400">创建时间：</span>
            <span class="text-slate-600 font-mono-code">{{ formatTime(item.createdAt) }}</span>
          </div>
          <div>
            <span class="text-slate-400">延期结转：</span>
            <span class="text-slate-700">{{ item.carryOverCount > 0 ? `${item.carryOverCount} 次` : '无' }}</span>
          </div>
        </div>
      </template>

      <div
        v-if="readonlyReason"
        class="text-xs px-3 py-2 rounded-lg bg-slate-100 border border-slate-200 text-slate-600"
      >
        {{ readonlyReason }}
      </div>

      <div>
        <label class="block text-xs font-semibold text-slate-600 mb-1.5">详细描述</label>
        <RichImageField
          :model-value="effectiveReadonly ? item.description : editDesc"
          :readonly="effectiveReadonly"
          :rows="4"
          placeholder="请输入详细需求描述，支持粘贴截图或拖拽上传 Word / PDF / MD 等附件..."
          empty-text="暂无描述"
          @update:model-value="(v) => (editDesc = v)"
        />
      </div>

      <div>
        <label class="block text-xs font-semibold text-slate-600 mb-1.5">补充备注</label>
        <RichImageField
          :model-value="effectiveReadonly ? item.remark || '' : editRemark"
          :readonly="effectiveReadonly"
          :rows="3"
          placeholder="记录关联文档、接口说明或上线注意事项，支持粘贴截图与上传 Word / PDF / MD 等附件..."
          empty-text="暂无备注"
          @update:model-value="(v) => (editRemark = v)"
        />
      </div>

      <div v-if="!effectiveReadonly" class="flex items-center justify-between gap-2">
        <span class="text-[11.5px] text-slate-400">
          {{ isDirty ? '有未保存的文本更改，可按 ⌘/Ctrl+S 快速保存' : '上方属性修改后自动保存' }}
        </span>
        <el-button type="primary" size="small" :loading="saving" :disabled="!isDirty" @click="saveDetail">
          保存描述与备注
        </el-button>
      </div>

      <!-- Linked Customer Feedback Refs -->
      <div v-if="item.feedbackRefs && item.feedbackRefs.length > 0">
        <div class="flex items-center justify-between gap-2 mb-2">
          <span class="text-xs font-semibold text-slate-600">
            关联客户反馈来源（{{ item.feedbackRefs.length }}）
          </span>
          <el-button
            v-if="canReturnToFeedback"
            size="small"
            type="warning"
            plain
            :icon="RefreshLeft"
            :loading="returningToFeedback"
            @click="handleReturnToFeedback"
          >
            退回客户反馈池
          </el-button>
        </div>
        <div class="space-y-1.5">
          <button
            v-for="fb in item.feedbackRefs"
            :key="fb.id"
            type="button"
            class="fb-ref-card"
            @click="jumpToCustomerFeedback(fb.boardId, fb.id)"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap text-xs">
                <span class="pm-pill-dot" :style="{ background: fb.boardColor }" />
                <span class="font-semibold text-slate-800">{{ fb.boardName }}</span>
                <span class="font-mono-code text-slate-500">{{ fb.displayCode }}</span>
                <span v-if="fb.reporterName" class="text-slate-500">提出人：{{ fb.reporterName }}</span>
                <span
                  class="px-1.5 py-0.2 rounded text-[11px]"
                  :style="{
                    color: getFeedbackStatusMeta(fb.status).color,
                    backgroundColor: getFeedbackStatusMeta(fb.status).bgColor
                  }"
                >
                  {{ getFeedbackStatusMeta(fb.status).label }}
                </span>
              </div>
              <div class="text-xs text-slate-600 truncate mt-1">{{ fb.contentSummary }}</div>
            </div>
            <el-icon :size="13" class="text-slate-400 shrink-0"><TopRight /></el-icon>
          </button>
        </div>
      </div>

      <!-- Carry over history -->
      <div v-if="carryOvers.length > 0">
        <div class="text-xs font-semibold text-slate-600 mb-2">跨迭代结转记录</div>
        <div class="space-y-1.5">
          <div
            v-for="c in carryOvers"
            :key="c.id"
            class="text-xs px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900"
          >
            <strong>{{ c.fromSprintName }}</strong> → <strong>{{ c.toSprintName }}</strong>
            <span class="text-amber-700 ml-2">（当时状态：{{ getStatusMeta(c.statusAtCarry).label }} · {{ c.operatorName }}）</span>
          </div>
        </div>
      </div>

      <!-- Vertical Audit Timeline -->
      <div>
        <div class="text-xs font-semibold text-slate-600 mb-2.5">操作变更轨迹</div>
        <el-skeleton v-if="loadingLogs" :rows="4" animated />
        <div v-else-if="logs.length === 0" class="text-xs text-slate-400">暂无变更日志</div>
        <ol v-else class="audit-timeline">
          <li v-for="log in logs" :key="log.id" class="audit-node">
            <span class="audit-dot" />
            <div class="audit-content">
              <div class="audit-meta">
                <span class="font-medium text-slate-700">{{ log.operatorName }}</span>
                <span class="font-mono-code text-[11px] text-slate-400">{{ formatTime(log.createdAt) }}</span>
              </div>
              <div class="audit-text">
                <template v-if="log.fieldName && log.oldValue !== null">
                  修改 <strong>{{ formatFieldLabel(log.fieldName) }}</strong>：
                  <span class="line-through text-slate-400">{{ log.oldValue }}</span>
                  → <span class="font-medium text-blue-700">{{ log.newValue }}</span>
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
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.drawer-copy-btn:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.drawer-copy-btn.is-copied {
  border-color: var(--status-success-border);
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.drawer-syncing {
  font-size: 11.5px;
  color: var(--brand-primary);
  font-weight: 500;
}

.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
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

.prop-field-wide {
  grid-column: 1 / -1;
}

.prop-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}

.drawer-module-input {
  width: 100%;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
  transition: border-color 120ms var(--ease-out-expo), box-shadow 120ms var(--ease-out-expo);
}

.drawer-module-input:focus {
  border-color: var(--brand-primary);
  box-shadow: var(--focus-ring);
}

.prop-meta-foot {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 8px;
  border-top: 1px dashed var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
}

.prop-meta-foot b {
  font-weight: 600;
  color: var(--text-secondary);
}

.audit-timeline {
  list-style: none;
  margin: 0;
  padding: 0 0 0 14px;
  border-left: 1.5px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 12px;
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
  background: var(--surface-card);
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
  margin-bottom: 2px;
}

.audit-text {
  color: var(--text-secondary);
  word-break: break-word;
}

.fb-ref-card {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid #bfdbfe;
  background: #eff6ff;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.fb-ref-card:hover {
  border-color: var(--brand-primary);
  background: #dbeafe;
}
</style>
