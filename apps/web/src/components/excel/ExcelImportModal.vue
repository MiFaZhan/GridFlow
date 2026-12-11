<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, type UploadRawFile } from 'element-plus'
import { UploadFilled } from '@element-plus/icons-vue'
import {
  getStatusMeta,
  SPRINT_STATUS_LIST,
  type SprintStatus
} from '@proj-manager/shared'
import { excelApi, type ExcelPreviewResponse } from '@/api'
import { useWorkspaceStore } from '@/stores/workspace'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'imported'): void
}>()

const workspace = useWorkspaceStore()

const step = ref<0 | 1 | 2>(0)
const parsing = ref(false)
const committing = ref(false)
const hasCommitted = ref(false)
const preview = ref<ExcelPreviewResponse | null>(null)

const dialogVisible = computed({
  get: () => props.modelValue,
  set: (val: boolean) => {
    emit('update:modelValue', val)
  }
})

const conflictStrategy = ref<'skip' | 'overwrite'>('skip')
const autoCreateMembers = ref(true)

const editableSprints = ref<
  Array<{
    sheetKey: string
    name: string
    startDate: string
    endDate: string
    status: SprintStatus
    itemCount: number
  }>
>([])
const editableMembers = ref<Array<{ realName: string; exists: boolean; username: string }>>([])

function inferDefaultSprintStatus(startDate: string, endDate: string, hasExistingActive: boolean): SprintStatus {
  const today = dayjs().format('YYYY-MM-DD')
  if (endDate && endDate < today) return 'CLOSED'
  if (startDate <= today && endDate >= today && !hasExistingActive) return 'ACTIVE'
  return 'PLANNED'
}

function setAllSprintStatus(status: SprintStatus) {
  for (const sp of editableSprints.value) {
    sp.status = status
  }
}

const commitSummary = ref<{
  createdProjects: number
  createdMembers: number
  createdSprints: number
  createdItems: number
  updatedItems: number
  skippedItems: number
  defaultMemberPassword: string
} | null>(null)

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      step.value = 0
      hasCommitted.value = false
      preview.value = null
      commitSummary.value = null
    }
  }
)

function handleFinishAndClose() {
  dialogVisible.value = false
  if (hasCommitted.value) {
    hasCommitted.value = false
    nextTick(() => emit('imported'))
  }
}

function handleDialogClosed() {
  if (hasCommitted.value) {
    hasCommitted.value = false
    emit('imported')
  }
}

async function handleFileSelect(rawFile: UploadRawFile) {
  parsing.value = true
  try {
    const res = await excelApi.previewImport(rawFile)
    preview.value = res
    const hasExistingActive = workspace.sprints.some((s) => s.status === 'ACTIVE')
    editableSprints.value = res.sprints.map((s) => ({
      sheetKey: s.sheetKey,
      name: s.suggestedName,
      startDate: s.suggestedStartDate,
      endDate: s.suggestedEndDate,
      status: inferDefaultSprintStatus(s.suggestedStartDate, s.suggestedEndDate, hasExistingActive),
      itemCount: s.itemCount
    }))
    editableMembers.value = res.members.map((m) => ({
      realName: m.realName,
      exists: m.exists,
      username: m.suggestedUsername
    }))
    step.value = 1
  } finally {
    parsing.value = false
  }
  return false
}

async function handleCommit() {
  if (!preview.value) return
  committing.value = true
  try {
    const summary = await excelApi.commitImport({
      conflictStrategy: conflictStrategy.value,
      autoCreateMembers: autoCreateMembers.value,
      sprints: editableSprints.value.map((s) => ({
        sheetKey: s.sheetKey,
        name: s.name.trim(),
        startDate: s.startDate,
        endDate: s.endDate,
        status: s.status
      })),
      members: editableMembers.value
        .filter((m) => !m.exists)
        .map((m) => ({ realName: m.realName, username: m.username.trim() })),
      items: preview.value.items
    })
    commitSummary.value = summary
    hasCommitted.value = true
    step.value = 2
    ElMessage.success(`成功导入 ${summary.createdItems} 条需求`)
  } finally {
    committing.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="dialogVisible"
    title="历史 Excel 排期表一键导入"
    width="min(860px, 94vw)"
    :close-on-click-modal="false"
    @closed="handleDialogClosed"
  >
    <el-steps :active="step" finish-status="success" simple class="mb-5">
      <el-step title="上传 .xlsx 文件" />
      <el-step title="校验解析结果与映射" />
      <el-step title="入库完成" />
    </el-steps>

    <!-- Step 0: Upload -->
    <div v-if="step === 0" v-loading="parsing" element-loading-text="正在解析合并单元格与跨表数据...">
      <el-upload
        drag
        :auto-upload="true"
        :show-file-list="false"
        accept=".xlsx"
        :before-upload="handleFileSelect"
      >
        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
        <div class="el-upload__text">
          将 <em>2026-12迭代计划排期.xlsx</em> 拖到此处，或 <em>点击选择文件</em>
        </div>
        <template #tip>
          <div class="el-upload__tip text-center">
            自动展开「项目 / 功能」合并单元格，按 ID 合并「产品待办事项」与「sprint-*」工作表并自动清洗 @负责人
          </div>
        </template>
      </el-upload>
    </div>

    <!-- Step 1: Preview -->
    <div v-else-if="step === 1 && preview" class="space-y-4">
      <div class="grid grid-cols-2 md:grid-cols-5 gap-2.5">
        <div class="stat-mini">
          <div class="stat-mini-label">解析需求总数</div>
          <div class="stat-mini-val font-mono-code">{{ preview.stats.totalItems }}</div>
        </div>
        <div class="stat-mini">
          <div class="stat-mini-label">已排入迭代</div>
          <div class="stat-mini-val font-mono-code text-blue-600">{{ preview.stats.scheduledCount }}</div>
        </div>
        <div class="stat-mini">
          <div class="stat-mini-label">待办池未排期</div>
          <div class="stat-mini-val font-mono-code text-slate-600">{{ preview.stats.unscheduledCount }}</div>
        </div>
        <div class="stat-mini">
          <div class="stat-mini-label">待新建成员</div>
          <div class="stat-mini-val font-mono-code text-emerald-600">{{ preview.stats.newMemberCount }}</div>
        </div>
        <div class="stat-mini">
          <div class="stat-mini-label">库中已存在编号</div>
          <div class="stat-mini-val font-mono-code text-amber-600">{{ preview.stats.duplicateCount }}</div>
        </div>
      </div>

      <el-alert
        v-if="preview.warnings.length"
        type="warning"
        :closable="false"
        :title="preview.warnings.join('；')"
      />

      <!-- Sprint mapping -->
      <div v-if="editableSprints.length > 0" class="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
        <div class="flex items-center justify-between gap-2 mb-2">
          <span class="text-xs font-semibold text-slate-700">
            迭代工作表映射（支持直接设为「已归档 / 规划中 / 进行中」，导入历史数据无需设为当前迭代）
          </span>
          <div class="flex items-center gap-2">
            <el-button size="small" link type="primary" @click="setAllSprintStatus('CLOSED')">
              全部设为已归档
            </el-button>
            <el-button size="small" link type="info" @click="setAllSprintStatus('PLANNED')">
              全部设为规划中
            </el-button>
          </div>
        </div>
        <div class="space-y-2">
          <div
            v-for="sp in editableSprints"
            :key="sp.sheetKey"
            class="grid grid-cols-12 gap-2 items-center"
          >
            <div class="col-span-2 text-xs font-mono-code text-slate-500">
              {{ sp.sheetKey }} ({{ sp.itemCount }}条)
            </div>
            <div class="col-span-3">
              <el-input v-model="sp.name" size="small" placeholder="迭代名称" />
            </div>
            <div class="col-span-2">
              <el-date-picker
                v-model="sp.startDate"
                type="date"
                size="small"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </div>
            <div class="col-span-2">
              <el-date-picker
                v-model="sp.endDate"
                type="date"
                size="small"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </div>
            <div class="col-span-3">
              <el-select v-model="sp.status" size="small" class="w-full">
                <el-option
                  v-for="st in SPRINT_STATUS_LIST"
                  :key="st.value"
                  :label="st.label"
                  :value="st.value"
                >
                  <span class="pm-pill-dot mr-2 inline-block" :style="{ background: st.dotColor }" />
                  {{ st.label }}
                </el-option>
              </el-select>
            </div>
          </div>
        </div>
      </div>

      <!-- New members -->
      <div
        v-if="editableMembers.some((m) => !m.exists)"
        class="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2"
      >
        <div class="flex items-center justify-between">
          <span class="text-xs font-semibold text-slate-700">
            识别到 {{ editableMembers.filter((m) => !m.exists).length }} 位尚未建号的团队成员
          </span>
          <el-checkbox v-model="autoCreateMembers" size="small">
            导入时自动为其创建账号（自动生成初始密码，导入完成后展示）
          </el-checkbox>
        </div>
        <div v-if="autoCreateMembers" class="grid grid-cols-2 md:grid-cols-4 gap-2">
          <div
            v-for="m in editableMembers.filter((x) => !x.exists)"
            :key="m.realName"
            class="flex items-center gap-1.5 bg-white px-2 py-1.5 rounded border border-slate-200"
          >
            <span class="text-xs font-medium text-slate-700 whitespace-nowrap">{{ m.realName }}</span>
            <el-input v-model="m.username" size="small" placeholder="登录账号" />
          </div>
        </div>
      </div>

      <!-- Conflict strategy -->
      <div v-if="preview.stats.duplicateCount > 0" class="flex items-center gap-3 text-xs">
        <span class="font-semibold text-slate-700">重复编号处理策略：</span>
        <el-radio-group v-model="conflictStrategy" size="small">
          <el-radio-button value="skip">跳过已存在条目（推荐）</el-radio-button>
          <el-radio-button value="overwrite">用表格数据覆盖更新</el-radio-button>
        </el-radio-group>
      </div>

      <!-- Preview Table -->
      <div class="border border-slate-200 rounded-lg overflow-hidden">
        <el-table :data="preview.items.slice(0, 50)" size="small" max-height="240">
          <el-table-column prop="projectName" label="项目" width="95" />
          <el-table-column prop="moduleName" label="模块" width="95" />
          <el-table-column prop="code" label="编号" width="155">
            <template #default="{ row }">
              <span class="font-mono-code text-xs">{{ row.code || '自动生成' }}</span>
              <el-tag v-if="row.isDuplicateCode" size="small" type="warning" class="ml-1">已存在</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="description" label="详细描述" min-width="200" show-overflow-tooltip />
          <el-table-column prop="ownerName" label="负责人" width="78" />
          <el-table-column label="状态" width="84">
            <template #default="{ row }">
              <span
                class="pm-pill"
                style="padding: 0 6px; font-size: 11px"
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
        <div v-if="preview.items.length > 50" class="px-3 py-1.5 bg-slate-50 text-xs text-slate-500">
          仅展示前 50 条预览，提交后将导入全部 {{ preview.items.length }} 条记录
        </div>
      </div>
    </div>

    <!-- Step 2: Summary -->
    <div v-else-if="step === 2 && commitSummary" class="py-6 text-center space-y-3">
      <div class="text-lg font-bold text-emerald-700">历史排期数据已成功入库</div>
      <div class="text-sm text-slate-600">
        新建需求 <strong>{{ commitSummary.createdItems }}</strong> 条 ·
        更新 <strong>{{ commitSummary.updatedItems }}</strong> 条 ·
        跳过 <strong>{{ commitSummary.skippedItems }}</strong> 条 ·
        新建迭代 <strong>{{ commitSummary.createdSprints }}</strong> 个 ·
        新建项目 <strong>{{ commitSummary.createdProjects }}</strong> 个 ·
        新建成员账号 <strong>{{ commitSummary.createdMembers }}</strong> 个
      </div>
      <p v-if="commitSummary.createdMembers > 0" class="text-xs text-slate-500">
        新建成员的初始登录密码为 <code class="font-mono-code bg-slate-100 px-1.5 py-0.5 rounded">{{ commitSummary.defaultMemberPassword }}</code>，可在「系统管理 → 团队成员」中查看账号或重置密码。
      </p>
    </div>

    <template #footer>
      <template v-if="step === 0">
        <el-button @click="emit('update:modelValue', false)">关闭</el-button>
      </template>
      <template v-else-if="step === 1">
        <el-button @click="step = 0">重新选择文件</el-button>
        <el-button type="primary" :loading="committing" @click="handleCommit">
          确认导入 {{ preview?.stats.totalItems || 0 }} 条数据
        </el-button>
      </template>
      <template v-else>
        <el-button type="primary" @click="handleFinishAndClose">完成并查看数据</el-button>
      </template>
    </template>
  </el-dialog>
</template>

<style scoped>
.stat-mini {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  padding: 8px 12px;
}
.stat-mini-label {
  font-size: 11px;
  color: var(--text-muted);
}
.stat-mini-val {
  font-size: 20px;
  font-weight: 700;
  margin-top: 2px;
}
</style>
