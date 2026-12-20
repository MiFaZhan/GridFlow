<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { SPRINT_STATUS_LIST, type SprintDTO, type SprintStatus } from '@proj-manager/shared'
import { sprintApi } from '@/api'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  editingSprint?: SprintDTO | null
  latestSprint?: SprintDTO | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'saved', sprint: SprintDTO): void
}>()

const saving = ref(false)
const form = reactive({
  name: '',
  startDate: '',
  endDate: '',
  status: 'ACTIVE' as SprintStatus,
  goal: ''
})

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    if (props.editingSprint) {
      form.name = props.editingSprint.name
      form.startDate = props.editingSprint.startDate
      form.endDate = props.editingSprint.endDate
      form.status = props.editingSprint.status
      form.goal = props.editingSprint.goal || ''
    } else {
      const baseStart = props.latestSprint
        ? dayjs(props.latestSprint.endDate).add(1, 'day')
        : dayjs().startOf('month')
      const baseEnd = baseStart.add(13, 'day')
      const sprintIdx = baseStart.date() <= 14 ? 1 : 2
      form.name = `${baseStart.format('YYYY-MM')} Sprint-${sprintIdx}`
      form.startDate = baseStart.format('YYYY-MM-DD')
      form.endDate = baseEnd.format('YYYY-MM-DD')
      form.status = props.latestSprint ? 'PLANNED' : 'ACTIVE'
      form.goal = ''
    }
  }
)

async function handleSave() {
  if (!form.name.trim()) {
    ElMessage.warning('请输入迭代名称')
    return
  }
  if (!form.startDate || !form.endDate) {
    ElMessage.warning('请选择迭代起止日期')
    return
  }
  if (form.endDate < form.startDate) {
    ElMessage.warning('结束日期不能早于开始日期')
    return
  }
  saving.value = true
  try {
    const saved = props.editingSprint
      ? await sprintApi.update(props.editingSprint.id, {
          name: form.name.trim(),
          startDate: form.startDate,
          endDate: form.endDate,
          status: form.status,
          goal: form.goal.trim() || null
        })
      : await sprintApi.create({
          name: form.name.trim(),
          startDate: form.startDate,
          endDate: form.endDate,
          status: form.status,
          goal: form.goal.trim() || null
        })
    ElMessage.success(props.editingSprint ? '迭代信息已更新' : '新迭代已创建')
    emit('update:modelValue', false)
    emit('saved', saved)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="editingSprint ? '编辑迭代' : '新建双周迭代'"
    size="sm"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-form label-position="top">
      <el-form-item label="迭代名称" required>
        <el-input v-model="form.name" placeholder="例如：2026-12 Sprint-2" />
      </el-form-item>

      <div class="grid grid-cols-2 gap-4">
        <el-form-item label="开始日期" required>
          <el-date-picker
            v-model="form.startDate"
            type="date"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="结束日期" required>
          <el-date-picker
            v-model="form.endDate"
            type="date"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>
      </div>

      <el-form-item label="迭代状态">
        <el-select v-model="form.status" class="w-full">
          <el-option
            v-for="st in SPRINT_STATUS_LIST"
            :key="st.value"
            :label="st.label"
            :value="st.value"
          />
        </el-select>
      </el-form-item>

      <el-form-item label="迭代目标（可选）">
        <el-input
          v-model="form.goal"
          type="textarea"
          :rows="2"
          placeholder="记录本双周核心交付里程碑，如：开放接口网关 v2.0 联调上线 + 数据分析大屏验收"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" @click="handleSave">
        {{ editingSprint ? '保存更改' : '创建迭代' }}
      </el-button>
    </template>
  </AppDrawer>
</template>
