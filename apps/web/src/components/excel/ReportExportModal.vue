<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { CopyDocument, Download } from '@element-plus/icons-vue'
import { excelApi } from '@/api'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  sprintId?: number | 'unscheduled' | 'all'
  sprintLabel?: string
  projectIds?: number[]
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
}>()

const activeTab = ref<'markdown' | 'excel'>('markdown')
const generating = ref(false)
const downloading = ref(false)
const markdown = ref('')
const itemCount = ref(0)

const form = reactive({
  groupBy: 'project' as 'project' | 'owner',
  range: 'all' as 'today' | 'week' | 'all',
  title: ''
})

async function generateMarkdown() {
  generating.value = true
  try {
    const res = await excelApi.generateReport({
      sprintId: props.sprintId,
      projectIds: props.projectIds,
      groupBy: form.groupBy,
      range: form.range,
      title: form.title.trim() || undefined
    })
    markdown.value = res.markdown
    itemCount.value = res.count
  } finally {
    generating.value = false
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      form.title = ''
      generateMarkdown()
    }
  }
)

async function copyMarkdown() {
  if (!markdown.value) return
  try {
    await copyText(markdown.value)
    ElMessage.success('已复制 Markdown 汇报内容到剪贴板')
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}

async function handleDownloadExcel() {
  downloading.value = true
  try {
    await excelApi.downloadExcel({
      sprintId: props.sprintId === 'all' ? undefined : props.sprintId,
      projectIds: props.projectIds
    })
    ElMessage.success('Excel 导出已开始下载')
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`导出与汇报摘要 · ${sprintLabel || '当前视图'}`"
    size="lg"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-tabs v-model="activeTab">
      <el-tab-pane label="日报 / 周报 Markdown 摘要" name="markdown">
        <div class="space-y-3">
          <div class="flex flex-wrap items-center gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
            <div class="flex items-center gap-2 text-xs">
              <span class="text-slate-500">聚合维度：</span>
              <el-radio-group v-model="form.groupBy" size="small" @change="generateMarkdown">
                <el-radio-button value="project">按项目分组</el-radio-button>
                <el-radio-button value="owner">按负责人分组</el-radio-button>
              </el-radio-group>
            </div>
            <div class="flex items-center gap-2 text-xs">
              <span class="text-slate-500">时间范围：</span>
              <el-radio-group v-model="form.range" size="small" @change="generateMarkdown">
                <el-radio-button value="all">当前范围全量</el-radio-button>
                <el-radio-button value="week">近 7 天变更</el-radio-button>
                <el-radio-button value="today">今日更新</el-radio-button>
              </el-radio-group>
            </div>
            <el-button size="small" type="primary" :icon="CopyDocument" class="ml-auto" @click="copyMarkdown">
              一键复制 Markdown
            </el-button>
          </div>

          <div v-loading="generating">
            <div class="text-xs text-slate-400 mb-1">
              共归纳 {{ itemCount }} 条记录（可直接在线微调后粘贴到钉钉/企微/Obsidian）
            </div>
            <el-input
              v-model="markdown"
              type="textarea"
              :rows="20"
              class="font-mono-code text-xs"
            />
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="导出标准 Excel (.xlsx)" name="excel">
        <div class="py-8 text-center space-y-3">
          <div class="text-sm font-semibold text-slate-800">
            导出「{{ sprintLabel || '当前筛选范围' }}」为标准排期 Excel 表格
          </div>
          <p class="text-xs text-slate-500 max-w-md mx-auto">
            自动按「项目 → 功能模块」排序，含冻结表头、状态色标、延期结转次数与完整备注，方便对外同步或月度归档。
          </p>
          <el-button
            type="primary"
            size="large"
            :icon="Download"
            :loading="downloading"
            @click="handleDownloadExcel"
          >
            立即下载 .xlsx 文件
          </el-button>
        </div>
      </el-tab-pane>
    </el-tabs>
  </AppDrawer>
</template>
