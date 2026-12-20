<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, ArrowRight, Link, MagicStick, TopRight } from '@element-plus/icons-vue'
import {
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  type CustomerFeedbackBoardDTO,
  type TencentDocsAuthStatusDTO,
  type TencentDocsBatchAnalyzeDocDTO,
  type TencentDocsBatchCommitBoardInput
} from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import TencentDocsAuthBar from './TencentDocsAuthBar.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

interface EditableBatchDoc {
  raw: TencentDocsBatchAnalyzeDocDTO
  checked: boolean
  mode: 'create' | 'append'
  targetBoardId: number | null
  boardName: string
  defaultProjectId: number | null
  autoReleaseOnWorkItemsDone: boolean
  selectedSections: string[]
  expanded: boolean
}

const props = defineProps<{
  modelValue: boolean
  existingBoards: CustomerFeedbackBoardDTO[]
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'imported'): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const canManageBoards = computed(() => auth.can('feedback:board:manage'))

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

const step = ref<1 | 2>(1)
const rawLinksText = ref('')
const analyzing = ref(false)
const committing = ref(false)
const tencentConfigured = ref(false)
const conflictStrategy = ref<'skip' | 'overwrite'>('skip')
const authBarRef = ref<InstanceType<typeof TencentDocsAuthBar> | null>(null)
const editableDocs = ref<EditableBatchDoc[]>([])
const batchImportId = ref<string | undefined>(undefined)

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      step.value = 1
      rawLinksText.value = ''
      editableDocs.value = []
      batchImportId.value = undefined
      conflictStrategy.value = 'skip'
    } else {
      authBarRef.value?.stopPolling()
    }
  }
)

const detectedLinkCount = computed(() => {
  const regex = /https?:\/\/docs\.qq\.com\/(sheet|smartsheet|aio|doc|form|slide)\/([A-Za-z0-9_-]{8,64})/gi
  const ids = new Set<string>()
  let m: RegExpExecArray | null
  while ((m = regex.exec(rawLinksText.value)) !== null) {
    if (m[2]) ids.add(m[2])
  }
  return ids.size
})

function docFilteredItems(doc: EditableBatchDoc) {
  const preview = doc.raw.preview
  if (!preview) return []
  if (preview.sections.length === 0) return preview.items
  const allowed = new Set(doc.selectedSections)
  return preview.items.filter((i) => !i.sectionName || allowed.has(i.sectionName))
}

const selectedDocs = computed(() =>
  editableDocs.value.filter((d) => d.checked && !d.raw.error && d.raw.preview)
)

const totalSelectedItems = computed(() =>
  selectedDocs.value.reduce((sum, d) => sum + docFilteredItems(d).length, 0)
)

const totalSelectedNewItems = computed(() =>
  selectedDocs.value.reduce(
    (sum, d) => sum + docFilteredItems(d).filter((i) => !i.isDuplicate).length,
    0
  )
)

const totalSelectedReleases = computed(() =>
  selectedDocs.value.reduce((sum, d) => sum + (d.raw.preview?.releases.length ?? 0), 0)
)

function handleAuthStatusChange(status: TencentDocsAuthStatusDTO) {
  tencentConfigured.value = status.configured
}

async function handleAnalyze() {
  if (detectedLinkCount.value === 0) {
    ElMessage.warning('未识别到腾讯文档链接，请粘贴包含 https://docs.qq.com/sheet/... 的内容')
    return
  }
  analyzing.value = true
  try {
    const res = await feedbackApi.analyzeTencentDocsBatch({ text: rawLinksText.value })
    batchImportId.value = res.importId
    editableDocs.value = res.docs.map((doc) => {
      const canCreateNew = canManageBoards.value
      const mode: 'create' | 'append' = doc.matchedBoard || !canCreateNew ? 'append' : 'create'
      const targetBoardId =
        doc.matchedBoard?.id ?? (mode === 'append' ? (props.existingBoards[0]?.id ?? null) : null)
      const hasValidTarget = mode === 'create' || targetBoardId !== null
      return {
        raw: doc,
        checked: Boolean(
          !doc.error &&
            doc.preview &&
            hasValidTarget &&
            (doc.preview.items.length > 0 || doc.preview.releases.length > 0)
        ),
        mode,
        targetBoardId,
        boardName: doc.suggestedBoardName || doc.docTitle,
        defaultProjectId: null,
        autoReleaseOnWorkItemsDone: !/医院/.test(doc.suggestedBoardName || doc.docTitle),
        selectedSections: doc.preview?.sections.map((s) => s.name) ?? [],
        expanded: res.docs.length === 1
      }
    })
    step.value = 2
  } catch (err: unknown) {
    const code = (err as { response?: { data?: { code?: string; message?: string } } })?.response?.data?.code
    const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message
    if (code === 'TENCENT_DOCS_AUTH_EXPIRED' || code === 'TENCENT_DOCS_NOT_CONFIGURED') {
      authBarRef.value?.markExpired(msg)
    }
  } finally {
    analyzing.value = false
  }
}

async function handleCommit() {
  if (committing.value) return
  const picked = selectedDocs.value
  if (picked.length === 0) {
    ElMessage.warning('请至少勾选一份解析成功的腾讯文档')
    return
  }

  const payloads: TencentDocsBatchCommitBoardInput[] = []
  const newNames = new Set<string>()
  for (const doc of picked) {
    if (doc.mode === 'create') {
      if (!canManageBoards.value) {
        ElMessage.warning('当前账号无「维护客户产线与专题」权限，仅可追加写入已有客户反馈本')
        return
      }
      const name = doc.boardName.trim()
      if (!name) {
        ElMessage.warning(`请为文档「${doc.raw.docTitle}」填写客户反馈本名称`)
        return
      }
      if (newNames.has(name.toLowerCase())) {
        ElMessage.warning(`待新建的客户反馈本名称「${name}」重复，请调整后再导入`)
        return
      }
      newNames.add(name.toLowerCase())
    } else if (!doc.targetBoardId) {
      ElMessage.warning(`请为文档「${doc.raw.docTitle}」选择要追加的目标反馈本`)
      return
    }

    const items = docFilteredItems(doc)
    const releases = doc.raw.preview?.releases ?? []
    if (items.length === 0 && releases.length === 0) continue

    payloads.push({
      mode: doc.mode,
      boardId: doc.mode === 'append' ? doc.targetBoardId : null,
      boardName: doc.mode === 'create' ? doc.boardName.trim() : undefined,
      defaultProjectId: doc.mode === 'create' ? doc.defaultProjectId : undefined,
      autoReleaseOnWorkItemsDone: doc.mode === 'create' ? doc.autoReleaseOnWorkItemsDone : undefined,
      externalDocUrl: doc.raw.canonicalUrl,
      conflictStrategy: conflictStrategy.value,
      items: items.map((i) => ({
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
      releases: releases.map((r) => ({
        version: r.version,
        releasedAt: r.releasedAt,
        summary: r.summary
      }))
    })
  }

  if (payloads.length === 0) {
    ElMessage.warning('勾选的文档下暂无可导入的反馈或版本记录')
    return
  }

  committing.value = true
  try {
    const res = await feedbackApi.commitTencentDocsBatch(payloads, batchImportId.value)
    const parts: string[] = []
    if (res.totalBoardsCreated > 0) parts.push(`新建 ${res.totalBoardsCreated} 个客户反馈本`)
    if (res.totalBoardsUpdated > 0) parts.push(`同步 ${res.totalBoardsUpdated} 个已有本`)
    parts.push(`新增 ${res.totalItemsCreated} 条反馈`)
    if (res.totalItemsUpdated > 0) parts.push(`覆盖更新 ${res.totalItemsUpdated} 条`)
    if (res.totalItemsSkipped > 0) parts.push(`跳过重复 ${res.totalItemsSkipped} 条`)
    if (res.totalReleasesCreated > 0) parts.push(`新增 ${res.totalReleasesCreated} 条发版记录`)

    ElMessage.success(`批量导入完成：${parts.join('，')}`)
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
    :title="
      canManageBoards
        ? '腾讯文档链接一键智能导入（支持多链接批量建本）'
        : '腾讯文档链接一键智能导入（追加同步至已有客户本）'
    "
    size="xl"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <!-- Step 1: Auth + Paste Links -->
    <div
      v-if="step === 1"
      v-loading="analyzing"
      element-loading-text="正在直连腾讯文档并并发分析所有子表，请稍候..."
      class="space-y-3"
    >
      <TencentDocsAuthBar ref="authBarRef" @status-change="handleAuthStatusChange" />

      <div>
        <div class="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
          <label class="text-xs font-semibold text-slate-700">
            粘贴 1 条或多条腾讯文档链接（支持直接粘贴微信/钉钉群里的多条分享文本，单次最多 20 份）
          </label>
          <span
            class="text-xs font-mono-code px-2 py-0.5 rounded-full"
            :class="detectedLinkCount > 0 ? 'bg-blue-50 text-blue-700 font-semibold' : 'bg-slate-100 text-slate-400'"
          >
            已识别 {{ detectedLinkCount }} 个链接
          </span>
        </div>

        <el-input
          v-model="rawLinksText"
          type="textarea"
          :rows="9"
          placeholder="直接粘贴一条或多条腾讯文档链接即可，无需手动整理格式，例如：&#10;&#10;【腾讯文档】某客户需求问题跟踪矩阵&#10;https://docs.qq.com/sheet/Dxxxxxxxxxxxx?tab=BB08J2&#10;&#10;【腾讯文档】某项目使用反馈跟进&#10;https://docs.qq.com/sheet/Dyyyyyyyyyyyy?tab=BB08J2"
        />
      </div>

      <div class="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed space-y-1">
        <div class="font-semibold text-slate-800">系统将自动完成以下分析：</div>
        <div>1. 直接从腾讯文档拉取每份在线表格 / 智能表格的真实标题与全部可见子表（无需手动导出 Excel）。</div>
        <div>2. 自动推导客户反馈本名称，若系统中已存在同名本或已绑定同链接则自动匹配为「增量同步」，避免重复建本。</div>
        <div>3. 自动区分业务专题页签与「版本发布记录」页签、展开合并单元格、清洗脏日期与状态同义词，确认前可逐本微调。</div>
      </div>
    </div>

    <!-- Step 2: Review & Batch Commit -->
    <div v-else class="space-y-3">
      <div class="flex items-center justify-between gap-3 flex-wrap bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs">
        <div class="flex items-center gap-4 flex-wrap">
          <span>
            共解析 <b class="font-mono-code text-slate-900">{{ editableDocs.length }}</b> 份文档
          </span>
          <span>
            已勾选 <b class="font-mono-code text-blue-700">{{ selectedDocs.length }}</b> 份
          </span>
          <span>
            待写入 <b class="font-mono-code text-slate-900">{{ totalSelectedItems }}</b> 条反馈
            <span class="text-emerald-700">（含新增 {{ totalSelectedNewItems }} 条）</span>
          </span>
          <span v-if="totalSelectedReleases > 0">
            发版记录 <b class="font-mono-code text-emerald-700">{{ totalSelectedReleases }}</b> 条
          </span>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-slate-500">重复条目策略：</span>
          <el-radio-group v-model="conflictStrategy" size="small">
            <el-radio-button value="skip">跳过已存在</el-radio-button>
            <el-radio-button value="overwrite">覆盖更新</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <div
        v-if="!canManageBoards"
        class="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900"
      >
        当前账号未授予「维护客户产线与专题」权限，仅可将解析结果追加同步到已有客户反馈本（无法自动新建产线）。
      </div>

      <div class="space-y-2.5">
        <div
          v-for="doc in editableDocs"
          :key="doc.raw.fileId"
          class="doc-card"
          :class="{
            'is-error': Boolean(doc.raw.error),
            'is-unchecked': !doc.raw.error && !doc.checked
          }"
        >
          <!-- Error doc card -->
          <div v-if="doc.raw.error" class="space-y-1">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[10.5px] font-semibold shrink-0">
                  解析失败
                </span>
                <span class="text-xs font-semibold text-slate-800 truncate">{{ doc.raw.docTitle }}</span>
              </div>
              <a
                :href="doc.raw.inputUrl"
                target="_blank"
                rel="noopener"
                class="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-0.5 shrink-0"
              >
                打开原链接 <el-icon :size="11"><TopRight /></el-icon>
              </a>
            </div>
            <div class="text-xs text-red-700">{{ doc.raw.error }}</div>
          </div>

          <!-- Success doc card -->
          <div v-else-if="doc.raw.preview" class="space-y-2.5">
            <div class="flex items-start justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2 flex-wrap min-w-0">
                <el-checkbox v-model="doc.checked" />
                <span class="text-xs font-semibold text-slate-500 shrink-0">源文档：</span>
                <span class="text-xs font-bold text-slate-900 truncate max-w-[260px]" :title="doc.raw.docTitle">
                  {{ doc.raw.docTitle }}
                </span>
                <span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10.5px] shrink-0">
                  {{ doc.raw.docType === 'smartsheet' ? '智能表格' : '在线表格' }}
                </span>
                <a
                  :href="doc.raw.canonicalUrl"
                  target="_blank"
                  rel="noopener"
                  class="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-0.5 shrink-0"
                >
                  <el-icon :size="11"><Link /></el-icon> 查看
                </a>
              </div>

              <div class="flex items-center gap-2 text-[11px] shrink-0">
                <span class="font-mono-code text-slate-700">
                  反馈 <b>{{ docFilteredItems(doc).length }}</b> 条
                </span>
                <span class="font-mono-code text-emerald-700">
                  新增 <b>{{ docFilteredItems(doc).filter((i) => !i.isDuplicate).length }}</b>
                </span>
                <span
                  v-if="docFilteredItems(doc).some((i) => i.isDuplicate)"
                  class="font-mono-code text-amber-600"
                >
                  重复 <b>{{ docFilteredItems(doc).filter((i) => i.isDuplicate).length }}</b>
                </span>
                <span v-if="doc.raw.preview.releases.length > 0" class="font-mono-code text-teal-700">
                  发版 <b>{{ doc.raw.preview.releases.length }}</b>
                </span>
                <el-button size="small" link type="primary" @click="doc.expanded = !doc.expanded">
                  <el-icon class="mr-0.5">
                    <ArrowDown v-if="doc.expanded" />
                    <ArrowRight v-else />
                  </el-icon>
                  {{ doc.expanded ? '收起明细' : '查看明细' }}
                </el-button>
              </div>
            </div>

            <!-- Target board config -->
            <div class="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-slate-50/90 border border-slate-200/80 rounded-lg px-2.5 py-2">
              <div class="md:col-span-3">
                <el-radio-group v-model="doc.mode" size="small">
                  <el-radio-button value="create" :disabled="!canManageBoards">新建客户本</el-radio-button>
                  <el-radio-button value="append" :disabled="existingBoards.length === 0">追加已有本</el-radio-button>
                </el-radio-group>
              </div>

              <template v-if="doc.mode === 'create'">
                <div class="md:col-span-4 flex items-center gap-1.5">
                  <span class="text-[11px] text-slate-500 shrink-0">客户名</span>
                  <el-input v-model="doc.boardName" size="small" maxlength="80" placeholder="客户反馈本名称" />
                </div>
                <div class="md:col-span-3">
                  <el-select
                    v-model="doc.defaultProjectId"
                    size="small"
                    clearable
                    filterable
                    placeholder="默认研发项目(可选)"
                    class="w-full"
                  >
                    <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
                  </el-select>
                </div>
                <div class="md:col-span-2 flex items-center justify-end gap-1.5">
                  <el-tooltip
                    content="开启：关联研发需求全上线时反馈自动已上线（SaaS）；关闭：停在「已完成」待发版本（私有化部署）"
                    placement="top"
                  >
                    <span class="text-[11px] text-slate-500 cursor-help">自动上线</span>
                  </el-tooltip>
                  <el-switch v-model="doc.autoReleaseOnWorkItemsDone" size="small" />
                </div>
              </template>

              <template v-else>
                <div class="md:col-span-9 flex items-center gap-2">
                  <span class="text-[11px] text-slate-500 shrink-0">写入目标</span>
                  <el-select
                    v-model="doc.targetBoardId"
                    size="small"
                    filterable
                    placeholder="选择已有客户反馈本"
                    class="w-60"
                  >
                    <el-option
                      v-for="b in existingBoards"
                      :key="b.id"
                      :label="`${b.name} (${b.code})`"
                      :value="b.id"
                    />
                  </el-select>
                  <span v-if="doc.raw.matchedBoard" class="text-[11px] text-emerald-700">
                    已按链接/名称自动匹配，将按内容去重增量写入
                  </span>
                </div>
              </template>
            </div>

            <!-- Sections checkboxes -->
            <div v-if="doc.raw.preview.sections.length > 0" class="flex items-center gap-1.5 flex-wrap text-xs">
              <span class="text-[11px] text-slate-500">专题页签：</span>
              <el-checkbox-group v-model="doc.selectedSections" size="small">
                <el-checkbox
                  v-for="s in doc.raw.preview.sections"
                  :key="s.name"
                  :value="s.name"
                  border
                  class="!mr-1 !h-6 !px-2 !bg-white"
                >
                  {{ s.name }} ({{ s.itemCount }})
                </el-checkbox>
              </el-checkbox-group>
            </div>

            <!-- Warnings -->
            <div
              v-if="doc.raw.preview.warnings.length > 0"
              class="bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 text-[11px] text-amber-900 space-y-0.5"
            >
              <div v-for="(w, i) in doc.raw.preview.warnings" :key="i">• {{ w }}</div>
            </div>

            <!-- Expanded detail -->
            <div v-if="doc.expanded" class="space-y-2 pt-1 border-t border-slate-100">
              <div
                v-if="doc.raw.preview.sheetAnalyses && doc.raw.preview.sheetAnalyses.length > 0"
                class="text-[11px] text-slate-600 space-y-1 bg-slate-50 rounded px-2.5 py-2"
              >
                <div
                  v-for="sa in doc.raw.preview.sheetAnalyses"
                  :key="sa.sheetName"
                  class="flex items-center gap-1.5 flex-wrap"
                >
                  <span class="font-semibold text-slate-700">「{{ sa.sheetName }}」</span>
                  <span class="text-slate-400">
                    {{ sa.kind === 'feedback' ? `反馈 ${sa.itemCount}条` : sa.kind === 'release' ? `发版 ${sa.itemCount}条` : '跳过' }}
                  </span>
                  <span v-if="Object.keys(sa.columns).length > 0" class="text-slate-500">
                    · {{
                      Object.entries(sa.columns)
                        .map(([k, v]) => `${COLUMN_LABEL_MAP[k] || k}(${v})`)
                        .join(' / ')
                    }}
                  </span>
                </div>
              </div>

              <el-table :data="docFilteredItems(doc).slice(0, 40)" size="small" max-height="320" border>
                <el-table-column label="专题" prop="sectionName" width="110" show-overflow-tooltip />
                <el-table-column label="模块" prop="moduleName" width="90" show-overflow-tooltip />
                <el-table-column label="提出人" prop="reporterName" width="80" show-overflow-tooltip />
                <el-table-column label="需求/问题描述" prop="content" min-width="240" show-overflow-tooltip />
                <el-table-column label="日期" prop="reportedAt" width="94" />
                <el-table-column label="类型" width="56" align="center">
                  <template #default="{ row }">{{ getFeedbackTypeMeta(row.type).label }}</template>
                </el-table-column>
                <el-table-column label="优先级" width="56" align="center">
                  <template #default="{ row }">{{ getFeedbackPriorityMeta(row.priority).shortLabel }}</template>
                </el-table-column>
                <el-table-column label="状态" width="76" align="center">
                  <template #default="{ row }">
                    <span
                      class="px-1.5 py-0.5 rounded text-[10.5px]"
                      :style="{
                        color: getFeedbackStatusMeta(row.status).color,
                        backgroundColor: getFeedbackStatusMeta(row.status).bgColor
                      }"
                    >
                      {{ getFeedbackStatusMeta(row.status).label }}
                    </span>
                  </template>
                </el-table-column>
                <el-table-column label="校验" width="56" align="center">
                  <template #default="{ row }">
                    <span v-if="row.isDuplicate" class="text-amber-600 text-[10.5px]">重复</span>
                    <span v-else class="text-emerald-600 text-[10.5px]">新增</span>
                  </template>
                </el-table-column>
              </el-table>
              <div v-if="docFilteredItems(doc).length > 40" class="text-[11px] text-slate-400 text-right">
                仅预览前 40 条，确认后将导入全部 {{ docFilteredItems(doc).length }} 条
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button v-if="step === 2" @click="step = 1">重新粘贴链接</el-button>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button
        v-if="step === 1"
        type="primary"
        :icon="MagicStick"
        :loading="analyzing"
        :disabled="!tencentConfigured || detectedLinkCount === 0"
        @click="handleAnalyze"
      >
        批量拉取并智能分析{{ detectedLinkCount > 0 ? ` (${detectedLinkCount})` : '' }}
      </el-button>
      <el-button
        v-else
        type="primary"
        :loading="committing"
        :disabled="selectedDocs.length === 0 || (totalSelectedItems === 0 && totalSelectedReleases === 0)"
        @click="handleCommit"
      >
        一键确认导入 ({{ selectedDocs.length }} 份文档 · {{ totalSelectedItems }} 条)
      </el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.doc-card {
  padding: 12px 14px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  transition: opacity 150ms ease, border-color 150ms ease;
}
.doc-card.is-error {
  background: #fef2f2;
  border-color: #fecaca;
}
.doc-card.is-unchecked {
  opacity: 0.6;
}
</style>
