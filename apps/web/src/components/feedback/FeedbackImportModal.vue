<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Link, MagicStick, TopRight, UploadFilled } from '@element-plus/icons-vue'
import {
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  type FeedbackImportPreviewResponse,
  type TencentDocsAuthStatusDTO
} from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import TencentDocsAuthBar from './TencentDocsAuthBar.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  boardId: number | null
  boardName: string
  externalDocUrl?: string | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'imported'): void
}>()

const auth = useAuthStore()
const canBindDocUrl = computed(() => auth.can('feedback:board:manage') || !props.externalDocUrl)

const COLUMN_LABEL_MAP: Record<string, string> = {
  module: '模块',
  reporter: '提出人',
  content: '描述',
  reportedAt: '日期',
  status: '状态',
  priority: '优先级',
  type: '类型',
  plannedReleaseHint: '排期',
  customerReply: '对外说明',
  internalNote: '研发备注',
  version: '版本号',
  releasedAt: '发布时间',
  summary: '发布内容'
}

const sourceTab = ref<'tencent_doc' | 'excel'>('tencent_doc')
const step = ref<1 | 2>(1)
const uploading = ref(false)
const committing = ref(false)
const docUrlInput = ref('')
const bindDocUrl = ref(true)
const tencentConfigured = ref(false)
const authBarRef = ref<InstanceType<typeof TencentDocsAuthBar> | null>(null)

const preview = ref<FeedbackImportPreviewResponse | null>(null)
const selectedSections = ref<string[]>([])
const conflictStrategy = ref<'skip' | 'overwrite'>('skip')

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      step.value = 1
      sourceTab.value = 'tencent_doc'
      preview.value = null
      selectedSections.value = []
      conflictStrategy.value = 'skip'
      docUrlInput.value = props.externalDocUrl || ''
      bindDocUrl.value = canBindDocUrl.value
    } else {
      authBarRef.value?.stopPolling()
    }
  }
)

const filteredPreviewItems = computed(() => {
  if (!preview.value) return []
  if (preview.value.sections.length === 0) return preview.value.items
  const allowed = new Set(selectedSections.value)
  return preview.value.items.filter((i) => !i.sectionName || allowed.has(i.sectionName))
})

const filteredDuplicateCount = computed(
  () => filteredPreviewItems.value.filter((i) => i.isDuplicate).length
)

function handleAuthStatusChange(status: TencentDocsAuthStatusDTO) {
  tencentConfigured.value = status.configured
}

function initPreviewSelection(res: FeedbackImportPreviewResponse) {
  preview.value = res
  selectedSections.value = res.sections.map((s) => s.name)
  step.value = 2
}

async function handleAnalyzeTencentDoc() {
  if (!props.boardId) return
  const raw = docUrlInput.value.trim()
  if (!raw) {
    ElMessage.warning('请粘贴腾讯文档在线表格链接')
    return
  }
  uploading.value = true
  try {
    const res = await feedbackApi.previewTencentDocImport(props.boardId, raw)
    initPreviewSelection(res)
  } catch (err: unknown) {
    const code = (err as { response?: { data?: { code?: string; message?: string } } })?.response?.data?.code
    const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message
    if (code === 'TENCENT_DOCS_AUTH_EXPIRED' || code === 'TENCENT_DOCS_NOT_CONFIGURED') {
      authBarRef.value?.markExpired(msg)
    }
  } finally {
    uploading.value = false
  }
}

async function handleFileSelect(uploadFile: { raw?: File }) {
  if (!props.boardId || !uploadFile.raw) return
  uploading.value = true
  try {
    const res = await feedbackApi.previewImport(props.boardId, uploadFile.raw)
    initPreviewSelection(res)
  } finally {
    uploading.value = false
  }
}

async function handleCommit() {
  if (!props.boardId || !preview.value || committing.value) return
  const itemsToCommit = filteredPreviewItems.value
  committing.value = true
  try {
    const summary = await feedbackApi.commitImport(props.boardId, {
      importId: preview.value.importId,
      conflictStrategy: conflictStrategy.value,
      externalDocUrl:
        preview.value.sourceType === 'tencent_doc' &&
        canBindDocUrl.value &&
        bindDocUrl.value &&
        preview.value.docUrl
          ? preview.value.docUrl
          : undefined,
      items: itemsToCommit.map((i) => ({
        sectionName: i.sectionName,
        moduleName: i.moduleName,
        reporterName: i.reporterName,
        content: i.content,
        reportedAt: i.reportedAt,
        type: i.type,
        priority: i.priority,
        status: i.status,
        plannedReleaseHint: i.plannedReleaseHint ?? null,
        customerReply: i.customerReply,
        internalNote: i.internalNote
      })),
      releases: preview.value.releases.map((r) => ({
        version: r.version,
        releasedAt: r.releasedAt,
        summary: r.summary
      }))
    })
    ElMessage.success(
      `导入完成：新增 ${summary.createdItems} 条反馈、更新 ${summary.updatedItems} 条、跳过 ${summary.skippedItems} 条，发布记录新增 ${summary.createdReleases} 条`
    )
    emit('imported')
    emit('update:modelValue', false)
  } finally {
    committing.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`导入 / 同步客户反馈 · ${boardName}`"
    size="lg"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="step === 1" class="space-y-3">
      <el-tabs v-model="sourceTab">
        <el-tab-pane label="腾讯文档链接直连（推荐）" name="tencent_doc">
          <div v-loading="uploading" element-loading-text="正在连接腾讯文档并智能解析子表结构..." class="space-y-3 pt-1">
            <TencentDocsAuthBar ref="authBarRef" @status-change="handleAuthStatusChange" />

            <div>
              <div class="flex items-center justify-between mb-1.5">
                <label class="text-xs font-semibold text-slate-700">
                  腾讯文档链接（支持直接粘贴微信/钉钉转发文本，自动提取链接）
                </label>
                <span v-if="externalDocUrl" class="text-[11px] text-blue-600">
                  已自动带出当前反馈本绑定的文档链接
                </span>
              </div>
              <el-input
                v-model="docUrlInput"
                type="textarea"
                :rows="3"
                placeholder="粘贴腾讯在线表格或智能表格链接，例如：&#10;https://docs.qq.com/sheet/Dxxxxxxxxxxxx?tab=BB08J2"
              />
            </div>

            <div class="flex items-center justify-between gap-2 flex-wrap bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] text-slate-600">
              <span>
                支持自动读取全部可见子表、展开合并单元格、智能识别表头字段与脏日期格式，并按内容指纹自动查重。
              </span>
              <el-button
                type="primary"
                :icon="MagicStick"
                :loading="uploading"
                :disabled="!tencentConfigured || !docUrlInput.trim()"
                @click="handleAnalyzeTencentDoc"
              >
                拉取并智能分析
              </el-button>
            </div>
          </div>
        </el-tab-pane>

        <el-tab-pane label="上传 Excel (.xlsx)" name="excel">
          <div v-loading="uploading" class="py-3">
            <el-upload
              drag
              :auto-upload="false"
              :show-file-list="false"
              accept=".xlsx,.xls"
              @change="handleFileSelect"
            >
              <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
              <div class="el-upload__text">
                将本地或导出的 <strong>.xlsx</strong> 拖到此处，或 <em>点击上传</em>
              </div>
              <template #tip>
                <div class="el-upload__tip text-slate-500 mt-2 leading-relaxed">
                  自动识别多 Sheet（业务专题自动建页签、「版本发布记录/发布上线记录」自动归入发版记录）、自动展开合并单元格、智能清洗各类日期格式（如 <code>2026.11/27</code>、<code>10 月 12 日</code>）及状态同义词。
                </div>
              </template>
            </el-upload>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <div v-else-if="preview" class="space-y-3">
      <!-- Source doc info banner -->
      <div
        v-if="preview.sourceType === 'tencent_doc'"
        class="flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-lg bg-blue-50/80 border border-blue-200 text-xs"
      >
        <div class="flex items-center gap-2 min-w-0">
          <el-icon class="text-blue-600 shrink-0"><Link /></el-icon>
          <span class="font-semibold text-slate-800 truncate">{{ preview.docTitle || preview.fileName }}</span>
          <span class="px-1.5 py-0.5 rounded bg-white border border-blue-200 text-[10.5px] text-blue-700 shrink-0">
            {{ preview.docType === 'smartsheet' ? '智能表格' : '在线表格' }}
          </span>
          <a
            v-if="preview.docUrl"
            :href="preview.docUrl"
            target="_blank"
            rel="noopener"
            class="text-blue-600 hover:underline inline-flex items-center gap-0.5 shrink-0"
          >
            原文档 <el-icon :size="11"><TopRight /></el-icon>
          </a>
        </div>
        <el-checkbox v-if="canBindDocUrl" v-model="bindDocUrl" size="small">
          将此链接设为当前反馈本的默认同步文档
        </el-checkbox>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div class="stat-box">
          <div class="stat-lbl">待导入反馈条数</div>
          <div class="stat-num font-mono-code text-slate-900">{{ filteredPreviewItems.length }}</div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">疑似重复条目</div>
          <div class="stat-num font-mono-code text-amber-600">{{ filteredDuplicateCount }}</div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">已勾选专题页签</div>
          <div class="stat-num font-mono-code text-blue-600">
            {{ selectedSections.length }} / {{ preview.sections.length }}
          </div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">版本发布记录</div>
          <div class="stat-num font-mono-code text-emerald-700">{{ preview.stats.totalReleases }}</div>
        </div>
      </div>

      <div
        v-if="preview.warnings.length > 0"
        class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900 space-y-0.5"
      >
        <div v-for="(w, i) in preview.warnings" :key="i">• {{ w }}</div>
      </div>

      <!-- Sections selector + Conflict strategy -->
      <div class="flex items-center justify-between flex-wrap gap-2 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200 text-xs">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-slate-600 font-medium">勾选导入专题：</span>
          <el-checkbox-group v-model="selectedSections" size="small">
            <el-checkbox
              v-for="s in preview.sections"
              :key="s.name"
              :value="s.name"
              border
              class="!mr-1.5 !bg-white"
            >
              {{ s.name }} ({{ s.itemCount }}){{ s.exists ? '' : ' · 新' }}
            </el-checkbox>
          </el-checkbox-group>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-slate-600">重复策略：</span>
          <el-radio-group v-model="conflictStrategy" size="small">
            <el-radio-button value="skip">跳过已存在</el-radio-button>
            <el-radio-button value="overwrite">覆盖更新</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <!-- Sheet column-mapping transparency -->
      <div
        v-if="preview.sheetAnalyses && preview.sheetAnalyses.length > 0"
        class="px-3 py-2 rounded-lg bg-slate-50/70 border border-slate-200/80 text-[11px] text-slate-600 space-y-1"
      >
        <div class="font-semibold text-slate-700">智能结构分析结果：</div>
        <div
          v-for="sa in preview.sheetAnalyses"
          :key="sa.sheetName"
          class="flex items-center gap-1.5 flex-wrap"
        >
          <span class="font-medium text-slate-800">「{{ sa.sheetName }}」</span>
          <span
            class="px-1.5 py-0.2 rounded text-[10px]"
            :class="
              sa.kind === 'feedback'
                ? 'bg-blue-50 text-blue-700'
                : sa.kind === 'release'
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-slate-200/70 text-slate-500'
            "
          >
            {{ sa.kind === 'feedback' ? `反馈表 · ${sa.itemCount}条` : sa.kind === 'release' ? `发版表 · ${sa.itemCount}条` : '已跳过' }}
          </span>
          <span v-if="Object.keys(sa.columns).length > 0" class="text-slate-500">
            识别列：{{
              Object.entries(sa.columns)
                .map(([k, v]) => `${COLUMN_LABEL_MAP[k] || k}(${v})`)
                .join(' · ')
            }}
          </span>
          <span v-if="sa.note" class="text-amber-700">（{{ sa.note }}）</span>
        </div>
      </div>

      <el-table :data="filteredPreviewItems.slice(0, 60)" size="small" max-height="420" border>
        <el-table-column label="专题" prop="sectionName" width="118" show-overflow-tooltip />
        <el-table-column label="模块" prop="moduleName" width="94" show-overflow-tooltip />
        <el-table-column label="提出人" prop="reporterName" width="84" show-overflow-tooltip />
        <el-table-column label="需求/问题描述" prop="content" min-width="240" show-overflow-tooltip />
        <el-table-column label="日期" prop="reportedAt" width="96" />
        <el-table-column label="类型" width="62" align="center">
          <template #default="{ row }">{{ getFeedbackTypeMeta(row.type).label }}</template>
        </el-table-column>
        <el-table-column label="优先级" width="60" align="center">
          <template #default="{ row }">{{ getFeedbackPriorityMeta(row.priority).shortLabel }}</template>
        </el-table-column>
        <el-table-column label="状态" width="80" align="center">
          <template #default="{ row }">
            <span
              class="px-1.5 py-0.5 rounded text-[11px]"
              :style="{
                color: getFeedbackStatusMeta(row.status).color,
                backgroundColor: getFeedbackStatusMeta(row.status).bgColor
              }"
            >
              {{ getFeedbackStatusMeta(row.status).label }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="校验" width="62" align="center">
          <template #default="{ row }">
            <span v-if="row.isDuplicate" class="text-amber-600 text-[11px]">重复</span>
            <span v-else class="text-emerald-600 text-[11px]">新增</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="filteredPreviewItems.length > 60" class="text-[11px] text-slate-400 text-right">
        仅预览前 60 条，确认导入将写入全部 {{ filteredPreviewItems.length }} 条记录
      </div>
    </div>

    <template #footer>
      <el-button v-if="step === 2" @click="step = 1">返回重选</el-button>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        v-if="step === 2"
        type="primary"
        :loading="committing"
        :disabled="!preview || (filteredPreviewItems.length === 0 && preview.releases.length === 0)"
        @click="handleCommit"
      >
        确认导入入库
      </el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.stat-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}
.stat-lbl {
  font-size: 11px;
  color: var(--text-muted);
}
.stat-num {
  font-size: 19px;
  font-weight: 700;
  margin-top: 2px;
}
</style>
