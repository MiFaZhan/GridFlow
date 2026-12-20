<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { feedbackApi } from '@/api/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  selectedIds: number[]
  defaultProjectId?: number | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'converted'): void
}>()

const workspace = useWorkspaceStore()
const submitting = ref(false)

const form = reactive({
  fallbackProjectId: null as number | null,
  sprintId: null as number | null,
  ownerId: null as number | null,
  plannedReleaseHint: '',
  skipAlreadyLinked: true
})

const assignableSprints = computed(() =>
  workspace.sprints.filter((s) => s.status !== 'CLOSED')
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    form.fallbackProjectId = props.defaultProjectId ?? workspace.projects[0]?.id ?? null
    form.sprintId = workspace.activeSprint?.id ?? null
    form.ownerId = null
    form.plannedReleaseHint = ''
    form.skipAlreadyLinked = true
  }
)

async function submit() {
  if (props.selectedIds.length === 0) return
  submitting.value = true
  try {
    const res = await feedbackApi.batchConvertToWorkItems({
      ids: props.selectedIds,
      fallbackProjectId: form.fallbackProjectId,
      sprintId: form.sprintId,
      ownerId: form.ownerId,
      plannedReleaseHint: form.plannedReleaseHint.trim() || undefined,
      skipAlreadyLinked: form.skipAlreadyLinked
    })
    ElMessage.success(
      res.skippedCount > 0
        ? `已批量转入 ${res.createdCount} 条需求（跳过 ${res.skippedCount} 条已关联）`
        : `已批量转入 ${res.createdCount} 条研发需求`
    )
    emit('converted')
    emit('update:modelValue', false)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`批量转入研发排期（已选 ${selectedIds.length} 条）`"
    size="sm"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <p class="text-xs text-slate-500 mt-0 mb-4 leading-relaxed">
      系统将自动按每条反馈所属专题或客户本配置的默认研发项目创建对应的研发需求并建立联动；若个别客户未配置默认项目，则使用下方的兜底项目。
    </p>

    <el-form label-position="top">
      <el-form-item label="排入目标迭代（留空则统一转入产品待办池）">
        <el-select v-model="form.sprintId" clearable filterable placeholder="未排期（转入产品待办池）" class="w-full">
          <el-option v-for="sp in assignableSprints" :key="sp.id" :label="sp.name" :value="sp.id" />
        </el-select>
      </el-form-item>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <el-form-item label="兜底研发项目">
          <el-select v-model="form.fallbackProjectId" clearable filterable placeholder="未配置默认项目时使用" class="w-full">
            <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
        </el-form-item>

        <el-form-item label="统一指定负责人（可选）">
          <el-select v-model="form.ownerId" clearable filterable placeholder="待分配" class="w-full">
            <el-option v-for="u in workspace.users" :key="u.id" :label="u.realName" :value="u.id" />
          </el-select>
        </el-form-item>
      </div>

      <el-form-item label="统一填写对外预计排期提示（可选）">
        <el-input v-model="form.plannedReleaseHint" placeholder="例如：12月下旬版本" />
      </el-form-item>

      <el-checkbox v-model="form.skipAlreadyLinked">自动跳过已关联过研发需求的反馈（防重复建单）</el-checkbox>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="submit">
        确认批量转入
      </el-button>
    </template>
  </AppDrawer>
</template>
