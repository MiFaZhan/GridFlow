<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Delete, Link, Plus, Search } from '@element-plus/icons-vue'
import {
  feedbackTypeToWorkItemType,
  formatRichTextSummary,
  getStatusMeta,
  mergeAttachmentsIntoRichText,
  parseRichContent,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_TYPE_LIST,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackItemDTO,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemType
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { feedbackApi, type ConvertTaskPayload } from '@/api/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import RichCellContent from '@/components/common/RichCellContent.vue'
import RichImageField from '@/components/common/RichImageField.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  item: CustomerFeedbackItemDTO | null
  board: CustomerFeedbackBoardDTO | null
  initialTab?: 'create' | 'link'
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'converted', updated: CustomerFeedbackItemDTO): void
}>()

const workspace = useWorkspaceStore()

const activeTab = ref<'create' | 'link'>('create')
const submitting = ref(false)
const plannedReleaseHint = ref('')

interface DraftTaskRow extends ConvertTaskPayload {
  key: string
}

const tasks = ref<DraftTaskRow[]>([])

// Search existing work items for N:1 linking
const searchKeyword = ref('')
const searchProjectId = ref<number | undefined>(undefined)
const searching = ref(false)
const searchResults = ref<WorkItemDTO[]>([])
const linkingId = ref<number | null>(null)

const assignableSprints = computed(() =>
  workspace.sprints.filter((s) => s.status !== 'CLOSED')
)

function resolveDefaultProjectId(): number {
  const section = props.board?.sections.find((s) => s.id === props.item?.sectionId)
  return (
    section?.defaultProjectId ??
    props.board?.defaultProjectId ??
    workspace.projects[0]?.id ??
    0
  )
}

const inheritedNoteAttachmentCount = computed(
  () => parseRichContent(props.item?.internalNote).attachments.length
)

function buildDefaultTaskRemark(idx: number): string {
  const it = props.item
  if (!it) return ''
  const base = `来源客户反馈：${it.boardName} ${it.displayCode}（提出人：${it.reporterName || '客户'}）`
  if (idx !== 0) return base
  const noteAttachments = parseRichContent(it.internalNote).attachments
  return noteAttachments.length > 0 ? mergeAttachmentsIntoRichText(base, noteAttachments) : base
}

function makeDefaultTask(idx = 0): DraftTaskRow {
  const it = props.item
  return {
    key: `task-${Date.now()}-${idx}`,
    projectId: resolveDefaultProjectId(),
    moduleName: it?.moduleName || it?.sectionName || '',
    type: it ? feedbackTypeToWorkItemType(it.type) : 'REQ',
    description: idx === 0 && it ? it.content : '',
    priority: it?.priority || 'P1',
    ownerId: null,
    sprintId: workspace.activeSprint?.id ?? null,
    remark: buildDefaultTaskRemark(idx)
  }
}

watch(
  () => [props.modelValue, props.item, props.initialTab] as const,
  ([open, item, tab]) => {
    if (!open || !item) return
    activeTab.value = tab || 'create'
    plannedReleaseHint.value = item.plannedReleaseHint || ''
    tasks.value = [makeDefaultTask(0)]
    searchKeyword.value = ''
    searchProjectId.value = resolveDefaultProjectId() || undefined
    searchResults.value = []
    if (activeTab.value === 'link') {
      void runSearch()
    }
  }
)

watch(activeTab, (tab) => {
  if (tab === 'link' && searchResults.value.length === 0) {
    void runSearch()
  }
})

function addSplitTask() {
  tasks.value.push(makeDefaultTask(tasks.value.length))
}

function removeSplitTask(idx: number) {
  if (tasks.value.length <= 1) return
  tasks.value.splice(idx, 1)
}

async function handleConvert() {
  if (!props.item) return
  for (let i = 0; i < tasks.value.length; i++) {
    const t = tasks.value[i]
    if (!t.projectId) {
      ElMessage.warning(`第 ${i + 1} 条研发任务请选择目标项目`)
      return
    }
    if (!t.description.trim()) {
      ElMessage.warning(`第 ${i + 1} 条研发任务请填写详细描述`)
      return
    }
  }

  submitting.value = true
  try {
    const res = await feedbackApi.convertToWorkItems(props.item.id, {
      plannedReleaseHint: plannedReleaseHint.value.trim() || null,
      tasks: tasks.value.map((t) => ({
        projectId: t.projectId,
        moduleName: t.moduleName?.trim() || '',
        type: t.type as WorkItemType,
        description: t.description.trim(),
        priority: t.priority as WorkItemPriority,
        ownerId: t.ownerId ?? null,
        sprintId: t.sprintId ?? null,
        remark: t.remark?.trim() || null
      }))
    })
    ElMessage.success(`已成功创建并关联 ${res.workItems.length} 条研发需求`)
    emit('converted', res.feedback)
    emit('update:modelValue', false)
  } finally {
    submitting.value = false
  }
}

async function runSearch() {
  searching.value = true
  try {
    const res = await workItemApi.listPaged({
      keyword: searchKeyword.value.trim() || undefined,
      projectIds: searchProjectId.value ? [searchProjectId.value] : undefined,
      page: 1,
      pageSize: 20,
      sortBy: 'updatedAt',
      sortDir: 'desc'
    })
    searchResults.value = res.items
  } finally {
    searching.value = false
  }
}

const alreadyLinkedIds = computed(
  () => new Set((props.item?.linkedWorkItems ?? []).map((w) => w.workItemId))
)

async function handleLinkExisting(workItem: WorkItemDTO) {
  if (!props.item) return
  linkingId.value = workItem.id
  try {
    const updated = await feedbackApi.linkWorkItem(props.item.id, workItem.id)
    ElMessage.success(`已关联研发需求 ${workItem.code}`)
    emit('converted', updated)
  } finally {
    linkingId.value = null
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="`转入研发 / 关联需求 · ${item?.displayCode || ''}`"
    size="lg"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="item" class="origin-quote">
      <div class="flex items-center gap-2 text-xs mb-1">
        <span class="font-semibold text-slate-800">{{ item.boardName }}</span>
        <span class="font-mono-code text-slate-500">{{ item.displayCode }}</span>
        <span v-if="item.reporterName" class="text-slate-500">提出人：{{ item.reporterName }}</span>
        <span v-if="item.sectionName" class="text-slate-500">专题：{{ item.sectionName }}</span>
      </div>
      <div class="mt-1">
        <RichCellContent :content="item.content" :max-lines="3" :max-thumbs="4" :max-files="3" />
      </div>
      <div v-if="inheritedNoteAttachmentCount > 0" class="text-[11px] text-indigo-700 mt-1.5">
        已自动将内部备注中的 {{ inheritedNoteAttachmentCount }} 个附件带入下方研发需求备注，可按需调整。
      </div>
    </div>

    <el-tabs v-model="activeTab" class="mt-3">
      <el-tab-pane label="新建研发需求并排期（支持拆分子任务）" name="create">
        <div class="space-y-3">
          <div class="flex items-center justify-between gap-3 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
            <div class="flex items-center gap-2 flex-1 min-w-0">
              <span class="text-xs text-slate-600 whitespace-nowrap">对外预计排期提示：</span>
              <el-input
                v-model="plannedReleaseHint"
                size="small"
                clearable
                placeholder="例如：12月下旬 / 下期版本（可选，客户分享页可见）"
                class="max-w-xs"
              />
            </div>
            <el-button size="small" type="primary" plain :icon="Plus" @click="addSplitTask">
              拆分子任务
            </el-button>
          </div>

          <div class="space-y-3">
            <div v-for="(task, idx) in tasks" :key="task.key" class="task-card">
              <div class="flex items-center justify-between mb-2">
                <span class="text-xs font-semibold text-slate-700">
                  研发需求 {{ tasks.length > 1 ? `#${idx + 1}` : '' }}
                </span>
                <el-button
                  v-if="tasks.length > 1"
                  size="small"
                  link
                  type="danger"
                  :icon="Delete"
                  @click="removeSplitTask(idx)"
                >
                  移除
                </el-button>
              </div>

              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
                <div>
                  <div class="field-lbl">目标项目 *</div>
                  <el-select v-model="task.projectId" size="small" filterable class="w-full">
                    <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
                  </el-select>
                </div>
                <div>
                  <div class="field-lbl">功能模块</div>
                  <el-input v-model="task.moduleName" size="small" placeholder="可选" />
                </div>
                <div>
                  <div class="field-lbl">类型</div>
                  <el-select v-model="task.type" size="small" class="w-full">
                    <el-option v-for="t in WORK_ITEM_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
                  </el-select>
                </div>
                <div>
                  <div class="field-lbl">优先级</div>
                  <el-select v-model="task.priority" size="small" class="w-full">
                    <el-option v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
                  </el-select>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
                <div>
                  <div class="field-lbl">排入迭代（留空则进入产品待办池）</div>
                  <el-select v-model="task.sprintId" size="small" clearable filterable placeholder="未排期（进产品待办池）" class="w-full">
                    <el-option v-for="sp in assignableSprints" :key="sp.id" :label="sp.name" :value="sp.id" />
                  </el-select>
                </div>
                <div>
                  <div class="field-lbl">研发负责人</div>
                  <el-select v-model="task.ownerId" size="small" clearable filterable placeholder="待分配" class="w-full">
                    <el-option v-for="u in workspace.users" :key="u.id" :label="u.realName" :value="u.id" />
                  </el-select>
                </div>
              </div>

              <div class="space-y-2.5">
                <div>
                  <div class="field-lbl">研发需求描述 *</div>
                  <RichImageField
                    v-model="task.description"
                    :rows="2"
                    placeholder="可直接沿用客户反馈或提炼为清晰的研发实现描述，支持粘贴截图与文档附件..."
                  />
                </div>
                <div>
                  <div class="field-lbl">补充备注（支持截图与 Word / PDF / MD 等附件）</div>
                  <RichImageField
                    :model-value="task.remark || ''"
                    :rows="2"
                    placeholder="补充需求文档、接口规范或上线注意事项..."
                    @update:model-value="(v) => (task.remark = v)"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="关联已有研发需求（多客户共用标准需求）" name="link">
        <div class="space-y-3">
          <div class="flex items-center gap-2">
            <el-select
              v-model="searchProjectId"
              size="small"
              clearable
              filterable
              placeholder="按项目筛选"
              class="w-40"
              @change="runSearch"
            >
              <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
            </el-select>
            <el-input
              v-model="searchKeyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="输入编号、描述关键词搜索已有研发需求..."
              class="flex-1"
              @keydown.enter.prevent="runSearch"
            />
            <el-button size="small" type="primary" :loading="searching" @click="runSearch">搜索</el-button>
          </div>

          <div v-loading="searching" class="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
            <div v-if="searchResults.length === 0" class="py-8 text-center text-xs text-slate-400">
              未搜索到匹配的研发需求
            </div>
            <div
              v-for="wi in searchResults"
              :key="wi.id"
              class="flex items-center justify-between gap-3 px-3 py-2.5 bg-white hover:bg-slate-50"
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 text-xs">
                  <span class="font-mono-code font-semibold text-slate-700">{{ wi.code }}</span>
                  <span class="text-slate-500">{{ wi.project?.name }}</span>
                  <span v-if="wi.sprint" class="px-1.5 py-0.5 text-[11px] rounded bg-blue-50 text-blue-700">
                    {{ wi.sprint.name }}
                  </span>
                  <span v-else class="text-[11px] text-slate-400">产品待办</span>
                  <span
                    class="px-1.5 py-0.5 text-[11px] rounded"
                    :style="{
                      color: getStatusMeta(wi.status).color,
                      backgroundColor: getStatusMeta(wi.status).bgColor
                    }"
                  >
                    {{ getStatusMeta(wi.status).label }}
                  </span>
                </div>
                <div class="text-xs text-slate-700 truncate mt-0.5">
                  {{ formatRichTextSummary(wi.description, 120) }}
                </div>
              </div>
              <el-button
                v-if="alreadyLinkedIds.has(wi.id)"
                size="small"
                disabled
              >
                已关联
              </el-button>
              <el-button
                v-else
                size="small"
                type="primary"
                plain
                :icon="Link"
                :loading="linkingId === wi.id"
                @click="handleLinkExisting(wi)"
              >
                关联
              </el-button>
            </div>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
      <el-button v-if="activeTab === 'create'" type="primary" :loading="submitting" @click="handleConvert">
        确认创建并关联 ({{ tasks.length }})
      </el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.origin-quote {
  padding: 10px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
  border-left: 3px solid var(--brand-primary);
}
.task-card {
  padding: 12px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid var(--border-default);
}
.field-lbl {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 4px;
}
</style>
