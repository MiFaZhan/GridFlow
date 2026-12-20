<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import type { CustomerFeedbackBoardDTO, FeedbackType, WorkItemPriority } from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  board: CustomerFeedbackBoardDTO | null
  defaultSectionId?: number | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'created'): void
}>()

const rawText = ref('')
const sectionId = ref<number | null>(null)
const defaultReporter = ref('')
const defaultType = ref<FeedbackType>('REQ')
const defaultPriority = ref<WorkItemPriority>('P1')
const submitting = ref(false)

watch(
  () => [props.modelValue, props.defaultSectionId] as const,
  ([open, secId]) => {
    if (!open) return
    rawText.value = ''
    sectionId.value = secId ?? null
    defaultReporter.value = ''
    defaultType.value = 'REQ'
    defaultPriority.value = 'P1'
  }
)

const parsedRows = computed(() => {
  const lines = rawText.value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  return lines.map((line) => {
    const cols = line.split('\t').map((c) => c.trim())
    if (cols.length >= 3) {
      // Assume: 提出人 \t 问题描述 \t 日期/备注 或 模块 \t 提出人 \t 问题描述
      const looksDate = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}/.test(cols[2])
      if (looksDate) {
        return {
          reporterName: cols[0] || defaultReporter.value,
          moduleName: '',
          content: cols[1],
          reportedAt: cols[2].replace(/[./]/g, '-'),
          customerReply: cols[5] || cols[3] || null
        }
      }
      return {
        moduleName: cols[0],
        reporterName: cols[1] || defaultReporter.value,
        content: cols[2],
        reportedAt: dayjs().format('YYYY-MM-DD'),
        customerReply: cols[3] || null
      }
    }
    if (cols.length === 2) {
      return {
        reporterName: cols[0] || defaultReporter.value,
        moduleName: '',
        content: cols[1],
        reportedAt: dayjs().format('YYYY-MM-DD'),
        customerReply: null
      }
    }
    return {
      reporterName: defaultReporter.value,
      moduleName: '',
      content: cols[0],
      reportedAt: dayjs().format('YYYY-MM-DD'),
      customerReply: null
    }
  }).filter((r) => Boolean(r.content))
})

async function submit() {
  if (!props.board || parsedRows.value.length === 0) {
    ElMessage.warning('请粘贴至少一条客户反馈内容')
    return
  }
  submitting.value = true
  try {
    const res = await feedbackApi.batchCreateItems({
      boardId: props.board.id,
      sectionId: sectionId.value,
      items: parsedRows.value.map((r) => ({
        moduleName: r.moduleName,
        reporterName: r.reporterName,
        reportedAt: r.reportedAt,
        type: defaultType.value,
        priority: defaultPriority.value,
        content: r.content,
        customerReply: r.customerReply
      }))
    })
    ElMessage.success(`已批量录入 ${res.count} 条客户反馈`)
    emit('created')
    emit('update:modelValue', false)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`批量粘贴反馈 · ${board?.name || ''}`"
    size="md"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="space-y-3">
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <el-select
          v-if="board && board.sections.length > 0"
          v-model="sectionId"
          size="small"
          clearable
          placeholder="所属专题（可选）"
        >
          <el-option v-for="s in board.sections" :key="s.id" :label="s.name" :value="s.id" />
        </el-select>
        <el-input v-model="defaultReporter" size="small" placeholder="默认提出人（可选）" />
        <el-select v-model="defaultType" size="small">
          <el-option label="默认：需求" value="REQ" />
          <el-option label="默认：缺陷" value="BUG" />
          <el-option label="默认：优化" value="OPT" />
          <el-option label="默认：咨询" value="CONSULT" />
        </el-select>
        <el-select v-model="defaultPriority" size="small">
          <el-option label="默认：高 (P0)" value="P0" />
          <el-option label="默认：中 (P1)" value="P1" />
          <el-option label="默认：低 (P2)" value="P2" />
        </el-select>
      </div>

      <el-input
        v-model="rawText"
        type="textarea"
        :rows="10"
        placeholder="直接从微信群、钉钉或腾讯文档复制多行粘贴到此处：&#10;- 单列纯文本：每行一条反馈&#10;- 2列（Tab分隔）：提出人 [Tab] 需求/问题描述&#10;- 3列（Tab分隔）：模块 [Tab] 提出人 [Tab] 需求/问题描述"
      />

      <div v-if="parsedRows.length > 0" class="text-xs text-slate-600">
        已识别 <strong class="font-mono-code text-blue-700">{{ parsedRows.length }}</strong> 条反馈，预览前 5 条：
        <div class="mt-1.5 border border-slate-200 rounded-lg divide-y divide-slate-100 bg-slate-50">
          <div v-for="(r, idx) in parsedRows.slice(0, 5)" :key="idx" class="px-2.5 py-1.5 flex items-center gap-2">
            <span class="font-mono-code text-slate-400">{{ idx + 1 }}.</span>
            <span v-if="r.moduleName" class="px-1.5 py-0.2 rounded bg-white border border-slate-200 text-[11px]">{{ r.moduleName }}</span>
            <span v-if="r.reporterName" class="text-slate-500">{{ r.reporterName }}</span>
            <span class="truncate text-slate-800 flex-1">{{ r.content }}</span>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="submitting" :disabled="parsedRows.length === 0" @click="submit">
        一键生成 ({{ parsedRows.length }})
      </el-button>
    </template>
  </AppDrawer>
</template>
