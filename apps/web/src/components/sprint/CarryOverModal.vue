<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { getStatusMeta, type SprintDTO, type WorkItemDTO } from '@proj-manager/shared'
import { sprintApi } from '@/api'
import { useDragSelect } from '@/composables/useDragSelect'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  sprintId: number | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'completed', targetSprintId: number | null): void
}>()

const loading = ref(false)
const submitting = ref(false)
const sourceSprint = ref<SprintDTO | null>(null)
const unfinishedItems = ref<WorkItemDTO[]>([])
const candidateSprints = ref<SprintDTO[]>([])
const selectedIds = ref<number[]>([])
const selectedSet = computed(() => new Set(selectedIds.value))
const allSelected = computed(
  () =>
    unfinishedItems.value.length > 0 &&
    unfinishedItems.value.every((i) => selectedSet.value.has(i.id))
)
const isIndeterminate = computed(() => selectedIds.value.length > 0 && !allSelected.value)

const dragSelect = useDragSelect<number>({
  selectedIds,
  getOrderedIds: () => unfinishedItems.value.map((i) => i.id)
})

function toggleSelectAll() {
  dragSelect.resetAnchor()
  selectedIds.value = allSelected.value ? [] : unfinishedItems.value.map((i) => i.id)
}

function rowClassName({ row }: { row: WorkItemDTO }) {
  return selectedSet.value.has(row.id) ? 'is-selected' : ''
}

const targetMode = ref<'existing' | 'new'>('new')
const targetSprintId = ref<number | undefined>(undefined)
const activateTarget = ref(true)
const closeSource = ref(true)

const newSprintForm = reactive({
  name: '',
  startDate: '',
  endDate: '',
  goal: ''
})

let previewSeq = 0

async function loadPreview(sid: number) {
  const seq = ++previewSeq
  sourceSprint.value = null
  selectedIds.value = []
  unfinishedItems.value = []
  closeSource.value = true
  loading.value = true
  try {
    const data = await sprintApi.carryOverPreview(sid)
    if (seq !== previewSeq) return
    sourceSprint.value = data.sourceSprint
    unfinishedItems.value = data.unfinishedItems
    candidateSprints.value = data.candidateSprints
    selectedIds.value = data.unfinishedItems.map((i) => i.id)
    Object.assign(newSprintForm, { ...data.suggestedNextSprint, goal: '' })

    if (data.candidateSprints.length > 0) {
      targetMode.value = 'existing'
      targetSprintId.value = data.candidateSprints[0].id
    } else {
      targetMode.value = 'new'
      targetSprintId.value = undefined
    }
    dragSelect.resetAnchor()
  } finally {
    if (seq === previewSeq) loading.value = false
  }
}

watch(
  () => [props.modelValue, props.sprintId] as const,
  async ([open, sid]) => {
    if (!open || !sid) return
    await loadPreview(sid)
  }
)

async function handleExecute() {
  if (!props.sprintId || loading.value || submitting.value || sourceSprint.value?.id !== props.sprintId) return
  const moving = selectedIds.value.length > 0
  if (!moving && !closeSource.value) return
  if (selectedIds.value.length > 0 && targetMode.value === 'existing' && !targetSprintId.value) {
    ElMessage.warning('请选择目标迭代')
    return
  }
  if (selectedIds.value.length > 0 && targetMode.value === 'new' && !newSprintForm.name.trim()) {
    ElMessage.warning('请填写下一迭代名称')
    return
  }

  submitting.value = true
  try {
    const res = await sprintApi.executeCarryOver(props.sprintId, {
      workItemIds: selectedIds.value,
      targetSprintId: moving && targetMode.value === 'existing' ? targetSprintId.value : undefined,
      newSprint:
        moving && targetMode.value === 'new'
          ? {
              name: newSprintForm.name.trim(),
              startDate: newSprintForm.startDate,
              endDate: newSprintForm.endDate,
              goal: newSprintForm.goal.trim() || undefined
            }
          : undefined,
      activateTarget: activateTarget.value,
      closeSource: closeSource.value
    })
    ElMessage.success(
      res.movedCount > 0
        ? `已将 ${res.movedCount} 条未完成需求结转至「${res.targetSprint?.name}」`
        : '当前迭代已归档结束'
    )
    emit('update:modelValue', false)
    emit('completed', res.targetSprint?.id ?? null)
  } catch (err: unknown) {
    const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code
    if (code === 'SOURCE_CLOSED') {
      emit('update:modelValue', false)
      emit('completed', null)
    } else if (
      props.sprintId &&
      (code === 'ITEMS_CHANGED' || code === 'TARGET_CLOSED' || code === 'TARGET_NOT_FOUND')
    ) {
      await loadPreview(props.sprintId)
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`结束并结转迭代 · ${sourceSprint?.name || ''}`"
    size="lg"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-skeleton v-if="loading" :rows="6" animated />

    <div v-else class="space-y-4">
      <div class="rounded-lg bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs text-blue-900 flex items-center justify-between gap-3">
        <div>
          当前迭代共有 <strong>{{ unfinishedItems.length }}</strong> 条未闭环需求（未开始 / 开发中 / 联调中 / 待上线）。
          未勾选的需求将留在当前迭代。
        </div>
        <el-button
          v-if="sprintId"
          size="small"
          link
          type="primary"
          :icon="Refresh"
          :disabled="loading || submitting"
          @click="loadPreview(sprintId)"
        >
          刷新预览
        </el-button>
      </div>

      <div v-if="unfinishedItems.length > 0">
        <div class="text-xs font-semibold text-slate-600 mb-1.5">
          勾选需要顺延到下一迭代的需求（已选 {{ selectedIds.length }} 条，长按任意行或拖动勾选框上下滑即可连选）
        </div>
        <div
          data-drag-select-root
          class="carry-table-wrap border border-slate-200 rounded-lg overflow-hidden"
          @mousedown="dragSelect.onContainerMouseDown($event)"
        >
          <el-table
            :data="unfinishedItems"
            size="small"
            max-height="380"
            :row-class-name="rowClassName"
          >
            <el-table-column width="42" align="center">
              <template #header>
                <input
                  type="checkbox"
                  class="carry-checkbox"
                  :checked="allSelected"
                  :indeterminate="isIndeterminate"
                  title="全选未完成需求"
                  @change="toggleSelectAll"
                />
              </template>
              <template #default="{ row }">
                <div
                  class="carry-check-hit"
                  :data-drag-select-id="row.id"
                  @mousedown.stop="dragSelect.onRowMouseDown(row.id, $event)"
                >
                  <input
                    type="checkbox"
                    class="carry-checkbox"
                    :checked="selectedSet.has(row.id)"
                    title="点击勾选，按住上下拖动可连选（也支持 Shift 区间多选）"
                    @click.stop.prevent
                    @keydown.space.prevent="dragSelect.toggleSingle(row.id)"
                  />
                </div>
              </template>
            </el-table-column>
            <el-table-column label="项目" width="105">
              <template #default="{ row }">{{ row.project?.name }}</template>
            </el-table-column>
            <el-table-column prop="description" label="详细描述" min-width="240" show-overflow-tooltip />
            <el-table-column label="负责人" width="85">
              <template #default="{ row }">{{ row.owner?.realName || '未分配' }}</template>
            </el-table-column>
            <el-table-column label="状态" width="90">
              <template #default="{ row }">
                <span
                  class="pm-pill"
                  :style="{
                    color: getStatusMeta(row.status).color,
                    backgroundColor: getStatusMeta(row.status).bgColor
                  }"
                >
                  {{ getStatusMeta(row.status).label }}
                </span>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <div v-if="selectedIds.length" class="mt-4 p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
          <div class="flex items-center gap-4">
            <span class="text-xs font-semibold text-slate-700">目标迭代：</span>
            <el-radio-group v-model="targetMode" size="small">
              <el-radio-button value="existing" :disabled="candidateSprints.length === 0">
                结转到已有迭代 ({{ candidateSprints.length }})
              </el-radio-button>
              <el-radio-button value="new">顺手新建下一双周迭代</el-radio-button>
            </el-radio-group>
          </div>

          <div v-if="targetMode === 'existing'">
            <el-select v-model="targetSprintId" class="w-full" placeholder="选择目标迭代">
              <el-option
                v-for="s in candidateSprints"
                :key="s.id"
                :label="`${s.name}（${s.startDate} ~ ${s.endDate}）`"
                :value="s.id"
              />
            </el-select>
          </div>

          <div v-else class="grid grid-cols-3 gap-3">
            <div>
              <div class="text-xs text-slate-500 mb-1">新迭代名称</div>
              <el-input v-model="newSprintForm.name" size="small" />
            </div>
            <div>
              <div class="text-xs text-slate-500 mb-1">开始日期</div>
              <el-date-picker
                v-model="newSprintForm.startDate"
                type="date"
                size="small"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </div>
            <div>
              <div class="text-xs text-slate-500 mb-1">结束日期</div>
              <el-date-picker
                v-model="newSprintForm.endDate"
                type="date"
                size="small"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-6 pt-1">
        <el-checkbox v-model="closeSource">将当前迭代标记为「已归档」</el-checkbox>
        <el-checkbox v-if="selectedIds.length > 0" v-model="activateTarget">
          自动激活目标迭代为「进行中」
        </el-checkbox>
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="loading || !sourceSprint || (!selectedIds.length && !closeSource)"
        @click="handleExecute"
      >
        {{ selectedIds.length ? '确认执行结转' : '仅归档当前迭代' }}
      </el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.carry-check-hit {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 28px;
  cursor: pointer;
  user-select: none;
}

.carry-checkbox {
  width: 14px;
  height: 14px;
  accent-color: var(--brand-primary);
  cursor: pointer;
}

.carry-table-wrap :deep(.el-table__body tr.is-selected > td.el-table__cell) {
  background-color: var(--surface-selected) !important;
}
</style>
