<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import {
  formatRichTextSummary,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  type CustomerFeedbackItemDTO,
  type CustomerReleaseDTO
} from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import { useDragSelect } from '@/composables/useDragSelect'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  boardId: number | null
  boardName: string
  editingRelease?: CustomerReleaseDTO | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'saved'): void
}>()

const loading = ref(false)
const saving = ref(false)
const candidateItems = ref<CustomerFeedbackItemDTO[]>([])
const selectedIds = ref<number[]>([])

const form = reactive({
  version: '',
  releasedAt: dayjs().format('YYYY-MM-DD'),
  summary: ''
})

const isEditing = computed(() => Boolean(props.editingRelease))

async function loadCandidates() {
  if (!props.boardId) return
  loading.value = true
  try {
    const res = await feedbackApi.listItems({
      boardId: props.boardId,
      statuses: ['COMPLETED', 'IN_PROGRESS', 'RELEASED'],
      page: 1,
      pageSize: 200
    })
    const editingIds = new Set((props.editingRelease?.items ?? []).map((i) => i.id))
    candidateItems.value = res.items.filter(
      (it) => it.releaseId === null || editingIds.has(it.id)
    )
    if (props.editingRelease) {
      selectedIds.value = Array.from(editingIds)
    } else {
      // Auto-select all COMPLETED items not yet shipped
      selectedIds.value = candidateItems.value
        .filter((it) => it.status === 'COMPLETED' && it.releaseId === null)
        .map((it) => it.id)
      if (!form.summary && selectedIds.value.length > 0) {
        generateSummaryDraft()
      }
    }
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.modelValue, props.boardId, props.editingRelease] as const,
  ([open, boardId, rel]) => {
    if (!open || !boardId) return
    if (rel) {
      form.version = rel.version
      form.releasedAt = rel.releasedAt
      form.summary = rel.summary
    } else {
      form.version = ''
      form.releasedAt = dayjs().format('YYYY-MM-DD')
      form.summary = ''
    }
    void loadCandidates()
  }
)

function generateSummaryDraft() {
  const chosen = candidateItems.value.filter((it) => selectedIds.value.includes(it.id))
  if (chosen.length === 0) {
    ElMessage.info('请先勾选本次随版本上线的反馈条目')
    return
  }
  const lines = chosen.map((it, idx) => {
    const mod = [it.sectionName, it.moduleName].filter(Boolean).join('/')
    const prefix = mod ? `【${mod}】` : ''
    return `${idx + 1}. ${prefix}${formatRichTextSummary(it.content, 100)}`
  })
  form.summary = lines.join('\n')
}

const dragSelect = useDragSelect<number>({
  selectedIds,
  getOrderedIds: () => candidateItems.value.map((i) => i.id)
})

async function submit() {
  if (!props.boardId) return
  if (!form.version.trim()) {
    ElMessage.warning('请输入发布版本号，例如 V1.2.0')
    return
  }
  if (!form.summary.trim()) {
    ElMessage.warning('请填写发布内容说明')
    return
  }

  saving.value = true
  try {
    if (props.editingRelease) {
      await feedbackApi.updateRelease(props.editingRelease.id, {
        version: form.version.trim(),
        releasedAt: form.releasedAt,
        summary: form.summary.trim(),
        feedbackItemIds: selectedIds.value
      })
      ElMessage.success(`已更新版本 ${form.version.trim()}`)
    } else {
      await feedbackApi.createRelease(props.boardId, {
        version: form.version.trim(),
        releasedAt: form.releasedAt,
        summary: form.summary.trim(),
        feedbackItemIds: selectedIds.value
      })
      ElMessage.success(
        selectedIds.value.length > 0
          ? `已发布版本 ${form.version.trim()}，并将 ${selectedIds.value.length} 条反馈标记为「已上线」`
          : `已登记版本发布记录 ${form.version.trim()}`
      )
    }
    emit('saved')
    emit('update:modelValue', false)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`${isEditing ? '编辑版本发布记录' : '生成客户版本发布单'} · ${boardName}`"
    size="md"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-form label-position="top">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <el-form-item label="发布版本号" required>
          <el-input v-model="form.version" placeholder="例如：V1.2.0 或 2026.12.10" />
        </el-form-item>
        <el-form-item label="发布日期" required>
          <el-date-picker
            v-model="form.releasedAt"
            type="date"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>
      </div>

      <el-form-item label="勾选本次随版本上线的反馈（支持按住上下拖动连选，确认发布后自动置为「已上线」）">
        <div
          v-loading="loading"
          data-drag-select-root
          class="w-full max-h-72 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100"
        >
          <div v-if="candidateItems.length === 0" class="py-5 text-center text-xs text-slate-400">
            暂无待关联发版的已完成/处理中反馈（也可直接填写下方发布说明创建纯版本记录）
          </div>
          <div
            v-for="it in candidateItems"
            :key="it.id"
            role="option"
            :aria-selected="selectedIds.includes(it.id)"
            :data-drag-select-id="it.id"
            class="release-pick-row flex items-start gap-2.5 px-3 py-2 cursor-pointer select-none hover:bg-slate-50"
            :class="{ 'is-selected': selectedIds.includes(it.id) }"
            @mousedown="dragSelect.onRowMouseDown(it.id, $event)"
          >
            <input
              type="checkbox"
              class="mt-0.5 cursor-pointer"
              :checked="selectedIds.includes(it.id)"
              title="点击勾选，按住上下拖动可连选（也支持 Shift 区间多选）"
              @click.stop.prevent
              @keydown.space.prevent="dragSelect.toggleSingle(it.id)"
            />
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 text-[11px]">
                <span class="font-mono-code font-semibold text-slate-600">{{ it.displayCode }}</span>
                <span
                  class="px-1.5 py-0.2 rounded"
                  :style="{
                    color: getFeedbackStatusMeta(it.status).color,
                    backgroundColor: getFeedbackStatusMeta(it.status).bgColor
                  }"
                >
                  {{ getFeedbackStatusMeta(it.status).label }}
                </span>
                <span class="text-slate-400">{{ getFeedbackTypeMeta(it.type).label }}</span>
                <span v-if="it.moduleName" class="text-slate-500">{{ it.moduleName }}</span>
              </div>
              <div class="text-xs text-slate-700 truncate mt-0.5">
                {{ formatRichTextSummary(it.content, 120) }}
              </div>
            </div>
          </div>
        </div>
      </el-form-item>

      <el-form-item required>
        <template #label>
          <div class="flex items-center justify-between w-full">
            <span>发布内容摘要（对外展示在客户分享页「版本发布记录」）</span>
            <el-button size="small" link type="primary" @click="generateSummaryDraft">
              根据勾选项自动生成
            </el-button>
          </div>
        </template>
        <el-input
          v-model="form.summary"
          type="textarea"
          :rows="6"
          placeholder="填写本次版本更新的主要功能、问题修复与上线说明..."
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">
        {{ isEditing ? '保存更新' : `确认发布 (${selectedIds.length} 项)` }}
      </el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.release-pick-row.is-selected {
  background: var(--surface-selected);
}
</style>
