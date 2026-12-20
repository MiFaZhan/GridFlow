<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { useRoute } from 'vue-router'
import {
  Download,
  Edit,
  Filter,
  Finished,
  Grid,
  Histogram,
  Plus,
  Search,
  Upload,
  User
} from '@element-plus/icons-vue'
import {
  formatRichTextSummary,
  getSprintStatusMeta,
  getStatusMeta,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type CarryOverRecordDTO,
  type ReturnWorkItemsToFeedbackResult,
  type SprintDTO,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { sprintApi, workItemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import WorkItemGrid, { type GroupMode } from '@/components/grid/WorkItemGrid.vue'
import InlinePasteModal from '@/components/grid/InlinePasteModal.vue'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import StatusKanban from '@/components/board/StatusKanban.vue'
import MemberLoadBoard from '@/components/board/MemberLoadBoard.vue'
import SprintModal from '@/components/sprint/SprintModal.vue'
import CarryOverModal from '@/components/sprint/CarryOverModal.vue'
import ExcelImportModal from '@/components/excel/ExcelImportModal.vue'
import ReportExportModal from '@/components/excel/ReportExportModal.vue'

const route = useRoute()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const selectedSprintId = ref<number | null>(null)
const items = ref<WorkItemDTO[]>([])
const carryOutRecords = ref<CarryOverRecordDTO[]>([])
const showCarryRecords = ref(false)
const loading = ref(false)

const savedViewMode = localStorage.getItem('pm_sprint_view_mode')
const viewMode = ref<'grid' | 'kanban' | 'member'>(
  savedViewMode === 'kanban' || savedViewMode === 'member' ? savedViewMode : 'grid'
)
watch(viewMode, (v) => localStorage.setItem('pm_sprint_view_mode', v))

const savedGroupMode = localStorage.getItem('pm_sprint_group_mode')
const groupMode = ref<GroupMode>(
  savedGroupMode === 'project' || savedGroupMode === 'none' ? savedGroupMode : 'project-module'
)
watch(groupMode, (v) => localStorage.setItem('pm_sprint_group_mode', v))

// 头部工具条：筛选分层与列表密度
const moreFiltersOpen = ref(false)
const density = ref<'compact' | 'comfortable'>(
  localStorage.getItem('pm_sprint_density') === 'comfortable' ? 'comfortable' : 'compact'
)
watch(density, (value) => localStorage.setItem('pm_sprint_density', value))

const filters = reactive({
  keyword: '',
  projectIds: [] as number[],
  moduleNames: [] as string[],
  types: [] as WorkItemType[],
  priorities: [] as WorkItemPriority[],
  ownerIds: [] as Array<number | 'unassigned'>,
  statuses: [] as WorkItemStatus[],
  onlyMine: false,
  onlyCarriedOver: false
})

const availableModules = computed<string[]>(() => {
  const modSet = new Set<string>()
  const targetProjectIds = filters.projectIds.length
    ? filters.projectIds
    : Object.keys(workspace.modulesByProject).map(Number)
  for (const pid of targetProjectIds) {
    for (const m of workspace.modulesByProject[pid] || []) modSet.add(m)
  }
  return Array.from(modSet).sort((a, b) => a.localeCompare(b, 'zh-CN'))
})

// Modals & Drawers
const gridRef = ref<InstanceType<typeof WorkItemGrid> | null>(null)
const pasteVisible = ref(false)
const drawerVisible = ref(false)
const activeItem = ref<WorkItemDTO | null>(null)
const sprintModalVisible = ref(false)
const editingSprint = ref<SprintDTO | null>(null)
const carryOverVisible = ref(false)
const importVisible = ref(false)
const exportVisible = ref(false)

const canManageSprint = computed(() => auth.can('sprint:manage'))
const canManageAllWorkItems = computed(() => auth.can('work_item:manage_all'))
const canWriteWorkItems = computed(() => auth.canAny(['work_item:write', 'work_item:manage_all']))
const canImportWorkItems = computed(() => auth.can('work_item:import'))
const canExportWorkItems = computed(() => auth.can('work_item:export'))

const currentSprint = computed(
  () => workspace.sprints.find((s) => s.id === selectedSprintId.value) ?? null
)
const isSprintReadonly = computed(
  () => !canWriteWorkItems.value || (!canManageAllWorkItems.value && currentSprint.value?.status === 'CLOSED')
)

const kpi = computed(() => {
  const total = items.value.length
  const released = items.value.filter((i) => i.status === 'RELEASED').length
  const completed = items.value.filter((i) => i.status === 'COMPLETED').length
  const pendingRelease = items.value.filter((i) => i.status === 'PENDING_RELEASE').length
  const inProgress = items.value.filter((i) =>
    ['IN_PROGRESS', 'INTEGRATING'].includes(i.status)
  ).length
  const carried = items.value.filter((i) => i.carryOverCount > 0).length
  const doneRate = total > 0 ? Math.round(((released + completed) / total) * 100) : 0
  return { total, released, completed, pendingRelease, inProgress, carried, doneRate }
})
const sprintSegments = computed(() => {
  const total = kpi.value.total || 1
  const notStarted = items.value.filter((i) => ['NOT_STARTED', 'UNSCHEDULED'].includes(i.status)).length
  return [
    { key: 'released', label: '已上线', count: kpi.value.released, color: '#16a34a', statuses: ['RELEASED'] as WorkItemStatus[] },
    { key: 'completed', label: '已完成', count: kpi.value.completed, color: '#0d9488', statuses: ['COMPLETED'] as WorkItemStatus[] },
    { key: 'pending', label: '待上线', count: kpi.value.pendingRelease, color: '#d97706', statuses: ['PENDING_RELEASE'] as WorkItemStatus[] },
    { key: 'progress', label: '开发/联调', count: kpi.value.inProgress, color: '#2563eb', statuses: ['IN_PROGRESS', 'INTEGRATING'] as WorkItemStatus[] },
    { key: 'todo', label: '未开始', count: notStarted, color: '#cbd5e1', statuses: ['NOT_STARTED', 'UNSCHEDULED'] as WorkItemStatus[] }
  ]
    .filter((segment) => segment.count > 0)
    .map((segment) => ({ ...segment, pct: Math.round((segment.count / total) * 100) }))
})

const sprintDaysLeft = computed(() => {
  const sprint = currentSprint.value
  if (!sprint) return null
  if (sprint.status === 'CLOSED') return { text: '已归档', tone: 'muted' }
  const today = dayjs().startOf('day')
  const start = dayjs(sprint.startDate)
  const end = dayjs(sprint.endDate)
  if (sprint.status === 'PLANNED' && today.isBefore(start)) {
    return { text: '距开始 ' + start.diff(today, 'day') + ' 天', tone: 'normal' }
  }
  const days = end.diff(today, 'day')
  if (days < 0) return { text: '已结束 ' + Math.abs(days) + ' 天', tone: 'muted' }
  if (days === 0) return { text: '今天截止', tone: 'warn' }
  return { text: '剩余 ' + days + ' 天', tone: days <= 3 ? 'warn' : 'normal' }
})

function isSegmentActive(segment: { statuses: WorkItemStatus[] }) {
  return (
    segment.statuses.length === filters.statuses.length &&
    segment.statuses.every((status) => filters.statuses.includes(status))
  )
}

function toggleSegmentStatus(segment: { statuses: WorkItemStatus[] }) {
  filters.statuses = isSegmentActive(segment) ? [] : [...segment.statuses]
}

const advancedFilterCount = computed(
  () =>
    filters.moduleNames.length +
    filters.types.length +
    filters.priorities.length +
    filters.ownerIds.length +
    (filters.onlyCarriedOver ? 1 : 0)
)

const hasActiveFilters = computed(
  () =>
    Boolean(filters.keyword) ||
    filters.projectIds.length > 0 ||
    filters.moduleNames.length > 0 ||
    filters.types.length > 0 ||
    filters.priorities.length > 0 ||
    filters.ownerIds.length > 0 ||
    filters.statuses.length > 0 ||
    filters.onlyMine ||
    filters.onlyCarriedOver
)

interface SprintFilterChip {
  key: string
  label: string
  clear: () => void
}

const filterChips = computed<SprintFilterChip[]>(() => {
  const chips: SprintFilterChip[] = []
  if (filters.keyword) chips.push({ key: 'keyword', label: '关键词：' + filters.keyword, clear: () => (filters.keyword = '') })
  for (const id of filters.projectIds) {
    const name = workspace.projects.find((p) => p.id === id)?.name ?? String(id)
    chips.push({ key: 'project-' + id, label: '项目：' + name, clear: () => (filters.projectIds = filters.projectIds.filter((v) => v !== id)) })
  }
  for (const name of filters.moduleNames) {
    chips.push({ key: 'module-' + name, label: '模块：' + (name === '__empty__' ? '未分模块' : name), clear: () => (filters.moduleNames = filters.moduleNames.filter((v) => v !== name)) })
  }
  for (const value of filters.types) {
    const label = WORK_ITEM_TYPE_LIST.find((i) => i.value === value)?.label ?? value
    chips.push({ key: 'type-' + value, label: '类型：' + label, clear: () => (filters.types = filters.types.filter((v) => v !== value)) })
  }
  for (const value of filters.priorities) {
    chips.push({ key: 'priority-' + value, label: '优先级：' + value, clear: () => (filters.priorities = filters.priorities.filter((v) => v !== value)) })
  }
  for (const value of filters.ownerIds) {
    const name = value === 'unassigned' ? '未分配' : workspace.users.find((u) => u.id === value)?.realName ?? String(value)
    chips.push({ key: 'owner-' + value, label: '负责人：' + name, clear: () => (filters.ownerIds = filters.ownerIds.filter((v) => v !== value)) })
  }
  for (const value of filters.statuses) {
    const label = WORK_ITEM_STATUS_LIST.find((i) => i.value === value)?.label ?? value
    chips.push({ key: 'status-' + value, label: '状态：' + label, clear: () => (filters.statuses = filters.statuses.filter((v) => v !== value)) })
  }
  if (filters.onlyMine) chips.push({ key: 'mine', label: '只看我负责', clear: () => (filters.onlyMine = false) })
  if (filters.onlyCarriedOver) chips.push({ key: 'carried', label: '仅延期项', clear: () => (filters.onlyCarriedOver = false) })
  return chips
})

function clearAdvancedFilters() {
  filters.moduleNames = []
  filters.types = []
  filters.priorities = []
  filters.ownerIds = []
  filters.onlyCarriedOver = false
}


async function loadItems() {
  if (!selectedSprintId.value) {
    items.value = []
    carryOutRecords.value = []
    return
  }
  loading.value = true
  try {
    const [list, records] = await Promise.all([
      workItemApi.list({
        sprintId: selectedSprintId.value,
        keyword: filters.keyword,
        projectIds: filters.projectIds,
        moduleNames: filters.moduleNames,
        types: filters.types,
        priorities: filters.priorities,
        ownerIds: filters.ownerIds,
        statuses: filters.statuses,
        onlyMine: filters.onlyMine,
        onlyCarriedOver: filters.onlyCarriedOver
      }),
      sprintApi.carryOverRecords(selectedSprintId.value)
    ])
    items.value = list
    carryOutRecords.value = records
  } finally {
    loading.value = false
  }
}

function getQueryString(key: string): string | null {
  const raw = route.query[key]
  const val = Array.isArray(raw) ? raw[0] : raw
  return typeof val === 'string' && val.trim() ? val.trim() : null
}

function getQuerySprintId(): number | null {
  const raw = getQueryString('sprintId')
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function applyRouteFilterQuery() {
  const onlyMine = getQueryString('onlyMine')
  if (onlyMine === '1' || onlyMine === 'true') {
    filters.onlyMine = true
  }
  const carriedOver = getQueryString('carriedOver')
  if (carriedOver === '1' || carriedOver === 'true') {
    filters.onlyCarriedOver = true
  }
  const status = getQueryString('status')
  if (status && WORK_ITEM_STATUS_LIST.some((s) => s.value === status)) {
    filters.statuses = [status as WorkItemStatus]
  }
  const priority = getQueryString('priority')
  if (priority && WORK_ITEM_PRIORITY_LIST.some((p) => p.value === priority)) {
    filters.priorities = [priority as WorkItemPriority]
  }
  const projectId = Number(getQueryString('projectId'))
  if (Number.isInteger(projectId) && projectId > 0) {
    filters.projectIds = [projectId]
  }
  const ownerId = getQueryString('ownerId')
  if (ownerId === 'unassigned') {
    filters.ownerIds = ['unassigned']
  } else if (ownerId) {
    const parsedOwner = Number(ownerId)
    if (Number.isInteger(parsedOwner) && parsedOwner > 0) {
      filters.ownerIds = [parsedOwner]
    }
  }
}

watch(
  () => workspace.sprints,
  (list) => {
    const queryId = getQuerySprintId()
    if (queryId && list.some((s) => s.id === queryId) && !selectedSprintId.value) {
      selectedSprintId.value = queryId
    } else if (!selectedSprintId.value && list.length > 0) {
      selectedSprintId.value = workspace.activeSprint?.id ?? list[0].id
    } else if (selectedSprintId.value && !list.some((s) => s.id === selectedSprintId.value)) {
      selectedSprintId.value = list[0]?.id ?? null
    }
  },
  { immediate: true }
)

watch(
  () => route.query.sprintId,
  () => {
    const queryId = getQuerySprintId()
    if (queryId && workspace.sprints.some((s) => s.id === queryId)) {
      selectedSprintId.value = queryId
    }
  }
)

let filterTimer: ReturnType<typeof setTimeout> | null = null
let initialReady = false
watch(
  () => [
    selectedSprintId.value,
    filters.keyword,
    filters.projectIds.join(','),
    filters.moduleNames.join(','),
    filters.types.join(','),
    filters.priorities.join(','),
    filters.ownerIds.join(','),
    filters.statuses.join(','),
    filters.onlyMine,
    filters.onlyCarriedOver
  ],
  () => {
    if (!initialReady) return
    if (filterTimer) clearTimeout(filterTimer)
    filterTimer = setTimeout(loadItems, 120)
  }
)

onMounted(async () => {
  applyRouteFilterQuery()
  if (!workspace.loaded) {
    await workspace.refreshAll()
  }
  const queryId = getQuerySprintId()
  if (queryId && workspace.sprints.some((s) => s.id === queryId)) {
    selectedSprintId.value = queryId
  } else if (!selectedSprintId.value && workspace.sprints.length > 0) {
    selectedSprintId.value = workspace.activeSprint?.id ?? workspace.sprints[0].id
  }
  initialReady = true
  await loadItems()
})

onBeforeUnmount(() => {
  if (filterTimer) {
    clearTimeout(filterTimer)
    filterTimer = null
  }
})

function handleItemUpdated(updated: WorkItemDTO) {
  if (updated.sprintId !== selectedSprintId.value) {
    items.value = items.value.filter((i) => i.id !== updated.id)
    workspace.refreshSprints()
    return
  }
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeItem.value?.id === updated.id) activeItem.value = updated
}

function handleItemCreated(created: WorkItemDTO) {
  if (created.sprintId === selectedSprintId.value) {
    items.value.push(created)
  }
  workspace.refreshSprints()
}

function handleItemDeleted(ids: number[]) {
  const idSet = new Set(ids)
  items.value = items.value.filter((i) => !idSet.has(i.id))
  workspace.refreshSprints()
}

function handleItemReturnedToFeedback(result: ReturnWorkItemsToFeedbackResult) {
  if (result.deletedWorkItemIds.length > 0) {
    const idSet = new Set(result.deletedWorkItemIds)
    items.value = items.value.filter((i) => !idSet.has(i.id))
    if (activeItem.value && idSet.has(activeItem.value.id)) {
      activeItem.value = null
    }
  }
  workspace.refreshSprints()
  if (result.unlinkedWorkItemIds.length > 0) {
    void loadItems()
  }
}

function openCreateSprint() {
  editingSprint.value = null
  sprintModalVisible.value = true
}

function openEditSprint() {
  if (!currentSprint.value) return
  editingSprint.value = currentSprint.value
  sprintModalVisible.value = true
}

async function handleSprintSaved(sprint: SprintDTO) {
  await workspace.refreshSprints()
  selectedSprintId.value = sprint.id
  await loadItems()
}

async function handleCarryOverCompleted(targetSprintId: number | null) {
  await workspace.refreshSprints()
  if (targetSprintId) selectedSprintId.value = targetSprintId
  await loadItems()
}

async function handleImported() {
  await workspace.refreshAll()
  if (!selectedSprintId.value && workspace.activeSprint) {
    selectedSprintId.value = workspace.activeSprint.id
  }
  await loadItems()
}

function openDetail(item: WorkItemDTO) {
  activeItem.value = item
  drawerVisible.value = true
}

function clearFilters() {
  filters.keyword = ''
  filters.projectIds = []
  filters.moduleNames = []
  filters.types = []
  filters.priorities = []
  filters.ownerIds = []
  filters.statuses = []
  filters.onlyMine = false
  filters.onlyCarriedOver = false
}
</script>

<template>
  <div class="sprint-page">
    <!-- Sprint Command Header -->
    <header class="sprint-header">
      <div class="sprint-title-row">
        <div class="sprint-title-left">
          <div class="sprint-title-line">
            <h1 class="sprint-title">双周迭代</h1>
            <span class="sprint-kicker">SPRINT WORKSPACE</span>
          </div>
          <div class="sprint-context">
            <el-select
              v-model="selectedSprintId"
              placeholder="请选择双周迭代"
              class="sprint-select"
              size="default"
            >
              <el-option
                v-for="sp in workspace.sprints"
                :key="sp.id"
                :label="sp.name"
                :value="sp.id"
              >
                <div class="flex items-center justify-between gap-3">
                  <span class="font-medium">{{ sp.name }}</span>
                  <span
                    class="text-[11px] px-1.5 py-0.5 rounded"
                    :style="{
                      color: getSprintStatusMeta(sp.status).color,
                      backgroundColor: getSprintStatusMeta(sp.status).bgColor
                    }"
                  >
                    {{ getSprintStatusMeta(sp.status).label }}
                  </span>
                </div>
              </el-option>
            </el-select>

            <template v-if="currentSprint">
              <span
                class="pm-pill"
                :style="{
                  color: getSprintStatusMeta(currentSprint.status).color,
                  backgroundColor: getSprintStatusMeta(currentSprint.status).bgColor,
                  borderColor: getSprintStatusMeta(currentSprint.status).borderColor
                }"
              >
                {{ getSprintStatusMeta(currentSprint.status).label }}
              </span>
              <span class="sprint-date font-mono-code">
                {{ currentSprint.startDate }} ~ {{ currentSprint.endDate }}
              </span>
              <span
                v-if="sprintDaysLeft"
                class="sprint-days"
                :class="'is-' + sprintDaysLeft.tone"
              >
                {{ sprintDaysLeft.text }}
              </span>
              <el-button
                v-if="canManageSprint"
                size="small"
                link
                :icon="Edit"
                @click="openEditSprint"
              >
                编辑
              </el-button>
              <span
                v-if="isSprintReadonly"
                class="sprint-readonly"
              >
                {{
                  !canWriteWorkItems
                    ? '当前账号仅只读查看'
                    : '已归档只读（需「全局需求管理」权限）'
                }}
              </span>
            </template>
          </div>
        </div>

        <div class="sprint-actions">
          <el-button v-if="canManageSprint" size="small" :icon="Plus" @click="openCreateSprint">
            新建迭代
          </el-button>
          <el-button
            v-if="canManageSprint && currentSprint && currentSprint.status !== 'CLOSED'"
            size="small"
            type="warning"
            plain
            :icon="Finished"
            @click="carryOverVisible = true"
          >
            结束并结转
          </el-button>
          <el-button v-if="canImportWorkItems" size="small" :icon="Upload" @click="importVisible = true">
            导入 Excel
          </el-button>
          <el-button
            v-if="currentSprint && canExportWorkItems"
            size="small"
            :icon="Download"
            @click="exportVisible = true"
          >
            导出 / 周报
          </el-button>
        </div>
      </div>

      <!-- Sprint pulse: one bar instead of a row of loose numbers -->
      <div v-if="currentSprint" class="sprint-pulse">
        <div class="pulse-total">
          <span class="pulse-total-label">{{ hasActiveFilters ? '筛选结果' : '总需求' }}</span>
          <b class="font-mono-code">{{ kpi.total }}</b>
        </div>
        <div class="pulse-bar" role="group" aria-label="状态比例筛选条">
          <button
            v-for="segment in sprintSegments"
            :key="segment.key"
            type="button"
            class="pulse-seg"
            :class="{ 'is-active': isSegmentActive(segment) }"
            :style="{ flexGrow: segment.count, background: segment.color }"
            :title="`点击筛选：${segment.label}（${segment.count} 项）`"
            @click="toggleSegmentStatus(segment)"
          />
        </div>
        <div class="pulse-legend">
          <button
            v-for="segment in sprintSegments"
            :key="segment.key"
            type="button"
            class="pulse-legend-item"
            :class="{ 'is-active': isSegmentActive(segment) }"
            :aria-pressed="isSegmentActive(segment)"
            :title="'点击筛选：' + segment.label"
            @click="toggleSegmentStatus(segment)"
          >
            <i :style="{ background: segment.color }" />
            {{ segment.label }}
            <b class="font-mono-code">{{ segment.count }}</b>
          </button>
        </div>
        <div class="pulse-rate">
          <button
            v-if="kpi.carried > 0"
            type="button"
            class="pulse-carry"
            :class="{ 'is-active': filters.onlyCarriedOver }"
            :aria-pressed="filters.onlyCarriedOver"
            title="点击切换：仅看结转延期项"
            @click="filters.onlyCarriedOver = !filters.onlyCarriedOver"
          >
            结转 {{ kpi.carried }}
          </button>
          <span>完成率</span>
          <b class="font-mono-code">{{ kpi.doneRate }}%</b>
        </div>
      </div>

      <button
        v-if="carryOutRecords.length > 0"
        type="button"
        class="carry-history-btn"
        @click="showCarryRecords = !showCarryRecords"
      >
        本迭代曾结转出 {{ carryOutRecords.length }} 项（{{ showCarryRecords ? '收起' : '查看快照' }}）
      </button>

      <!-- Archived Sprint Carry-Out Snapshot -->
      <div v-if="showCarryRecords && carryOutRecords.length > 0" class="carry-snapshot-box">
        <div class="text-xs font-semibold text-amber-900 mb-1.5">
          历史结转快照（本迭代结束时顺延到下一迭代的记录）：
        </div>
        <div class="flex flex-wrap gap-2">
          <div v-for="rec in carryOutRecords" :key="rec.id" class="carry-snapshot-chip">
            <span class="font-mono-code text-[11px] text-amber-700">{{ rec.workItemCode }}</span>
            <span class="text-xs text-slate-700 truncate max-w-xs">{{ formatRichTextSummary(rec.workItemDescription, 80) }}</span>
            <span class="text-[11px] text-amber-800">
              → {{ rec.toSprintName }}（{{ getStatusMeta(rec.statusAtCarry).label }}）
            </span>
          </div>
        </div>
      </div>
    </header>

    <!-- No sprint empty state -->
    <div v-if="!currentSprint && workspace.loaded" class="flex-1 grid place-items-center p-8">
      <div class="pm-card p-8 max-w-md text-center space-y-3">
        <h2 class="text-base font-bold m-0">还没有双周迭代</h2>
        <p class="text-xs text-slate-500 m-0 leading-relaxed">
          你可以直接上传工作区里的 <code class="font-mono-code">2026-12迭代计划排期.xlsx</code> 一键导入历史迭代，或者手动新建第一个双周迭代。
        </p>
        <div class="flex items-center justify-center gap-3 pt-2">
          <el-button v-if="canImportWorkItems" type="primary" :icon="Upload" @click="importVisible = true">
            一键导入历史 Excel
          </el-button>
          <el-button v-if="canManageSprint" :icon="Plus" @click="openCreateSprint">新建迭代</el-button>
        </div>
      </div>
    </div>

    <!-- Main Workspace -->
    <div v-else class="sprint-body">
      <!-- Filter & View Toolbar -->
      <div class="toolbar-row">
        <div class="toolbar-left">
          <el-input
            v-model="filters.keyword"
            size="small"
            clearable
            :prefix-icon="Search"
            placeholder="搜索编号 / 描述 / 模块 / 备注..."
            class="sprint-search"
          />
          <el-select
            v-model="filters.projectIds"
            size="small"
            multiple
            filterable
            collapse-tags
            clearable
            placeholder="项目"
            class="filter-project"
          >
            <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
          <el-select
            v-model="filters.statuses"
            size="small"
            multiple
            collapse-tags
            clearable
            placeholder="完成状态"
            class="filter-status"
          >
            <el-option
              v-for="st in WORK_ITEM_STATUS_LIST"
              :key="st.value"
              :label="st.label"
              :value="st.value"
            />
          </el-select>
          <el-popover
            v-model:visible="moreFiltersOpen"
            placement="bottom-start"
            :width="480"
            trigger="click"
          >
            <template #reference>
              <el-button
                size="small"
                :icon="Filter"
                class="advanced-filter-btn"
                :class="{ 'is-active': advancedFilterCount > 0 }"
              >
                更多筛选
                <span v-if="advancedFilterCount" class="filter-count">{{ advancedFilterCount }}</span>
              </el-button>
            </template>
            <div class="filter-panel">
              <div class="filter-panel-head">
                <span>更多筛选</span>
                <el-button link type="primary" size="small" @click="clearAdvancedFilters">清空</el-button>
              </div>
              <div class="filter-panel-grid">
                <label class="filter-field">
                  <span>功能模块</span>
                  <el-select v-model="filters.moduleNames" size="small" multiple filterable collapse-tags clearable placeholder="全部模块">
                    <el-option label="未分模块" value="__empty__" />
                    <el-option v-for="m in availableModules" :key="m" :label="m" :value="m" />
                  </el-select>
                </label>
                <label class="filter-field">
                  <span>类型</span>
                  <el-select v-model="filters.types" size="small" multiple collapse-tags clearable placeholder="全部类型">
                    <el-option v-for="t in WORK_ITEM_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
                  </el-select>
                </label>
                <label class="filter-field">
                  <span>优先级</span>
                  <el-select v-model="filters.priorities" size="small" multiple collapse-tags clearable placeholder="全部优先级">
                    <el-option v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
                  </el-select>
                </label>
                <label class="filter-field">
                  <span>负责人</span>
                  <el-select v-model="filters.ownerIds" size="small" multiple filterable collapse-tags clearable placeholder="全部负责人">
                    <el-option label="未分配" value="unassigned" />
                    <el-option v-for="u in workspace.users" :key="u.id" :label="u.realName" :value="u.id" />
                  </el-select>
                </label>
              </div>
              <div class="filter-panel-foot">
                <el-checkbox v-model="filters.onlyCarriedOver" size="small">仅看延期项</el-checkbox>
                <el-button type="primary" size="small" @click="moreFiltersOpen = false">完成</el-button>
              </div>
            </div>
          </el-popover>
          <el-checkbox v-model="filters.onlyMine" size="small" border>只看我负责</el-checkbox>
          <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">重置</el-button>
        </div>

        <div class="toolbar-right">
          <el-select
            v-if="viewMode === 'grid'"
            v-model="groupMode"
            size="small"
            class="group-select"
          >
            <el-option label="按项目/模块分组" value="project-module" />
            <el-option label="按项目分组" value="project" />
            <el-option label="平铺表格" value="none" />
          </el-select>

          <el-radio-group v-model="viewMode" size="small" class="view-switch">
            <el-radio-button value="grid">
              <el-icon class="mr-1"><Grid /></el-icon>表格
            </el-radio-button>
            <el-radio-button value="kanban">
              <el-icon class="mr-1"><Histogram /></el-icon>看板
            </el-radio-button>
            <el-radio-button value="member">
              <el-icon class="mr-1"><User /></el-icon>负载
            </el-radio-button>
          </el-radio-group>

          <div v-if="viewMode === 'grid'" class="density-switch" role="group" aria-label="表格密度">
            <button type="button" :class="{ active: density === 'compact' }" @click="density = 'compact'">紧凑</button>
            <button type="button" :class="{ active: density === 'comfortable' }" @click="density = 'comfortable'">舒适</button>
          </div>

          <el-button
            v-if="viewMode === 'grid' && !isSprintReadonly"
            size="small"
            type="primary"
            :icon="Plus"
            @click="gridRef?.openTopDraft()"
          >
            新增一行
          </el-button>
        </div>
      </div>

      <div v-if="filterChips.length" class="filter-chips">
        <span class="chips-label">筛选条件</span>
        <button v-for="chip in filterChips" :key="chip.key" type="button" class="filter-chip" @click="chip.clear()">
          {{ chip.label }}<span class="filter-chip-x">×</span>
        </button>
      </div>

      <!-- Views -->
      <WorkItemGrid
        v-if="viewMode === 'grid'"
        ref="gridRef"
        :items="items"
        :loading="loading"
        :group-mode="groupMode"
        :default-sprint-id="selectedSprintId"
        :show-sprint-column="false"
        :readonly="isSprintReadonly"
        :density="density"
        @refresh="loadItems"
        @item-updated="handleItemUpdated"
        @item-created="handleItemCreated"
        @item-deleted="handleItemDeleted"
        @open-detail="openDetail"
        @open-paste="!isSprintReadonly && (pasteVisible = true)"
      />

      <StatusKanban
        v-else-if="viewMode === 'kanban'"
        :items="items"
        :loading="loading"
        :readonly="isSprintReadonly"
        @item-updated="handleItemUpdated"
        @open-detail="openDetail"
      />

      <MemberLoadBoard
        v-else
        :items="items"
        :loading="loading"
        @open-detail="openDetail"
      />
    </div>

    <!-- Modals & Drawer -->
    <InlinePasteModal
      v-model="pasteVisible"
      :default-sprint-id="selectedSprintId"
      @created="loadItems"
    />
    <WorkItemDrawer
      v-model="drawerVisible"
      :item="activeItem"
      :readonly="isSprintReadonly"
      @updated="handleItemUpdated"
      @returned-to-feedback="handleItemReturnedToFeedback"
    />
    <SprintModal
      v-model="sprintModalVisible"
      :editing-sprint="editingSprint"
      :latest-sprint="workspace.sprints[0] || null"
      @saved="handleSprintSaved"
    />
    <CarryOverModal
      v-model="carryOverVisible"
      :sprint-id="selectedSprintId"
      @completed="handleCarryOverCompleted"
    />
    <ExcelImportModal v-model="importVisible" @imported="handleImported" />
    <ReportExportModal
      v-model="exportVisible"
      :sprint-id="selectedSprintId ?? undefined"
      :sprint-label="currentSprint?.name"
      :project-ids="filters.projectIds"
    />
  </div>
</template>

<style scoped>
.sprint-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sprint-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.carry-history-btn {
  align-self: flex-start;
  border: 1px solid #fcd34d;
  background: #fffbeb;
  color: #b45309;
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 10px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo);
}

.carry-history-btn:hover {
  background: #fef3c7;
}

.carry-snapshot-box {
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
  padding: 10px 12px;
}

.carry-snapshot-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 6px;
  background: #ffffff;
  border: 1px solid #fde68a;
}

.sprint-body {
  flex: 1;
  min-height: 0;
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.sprint-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
}

.sprint-title-left {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.sprint-title-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.sprint-title {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  margin: 0;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.sprint-kicker {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--text-muted);
}

.sprint-context {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sprint-select {
  width: 188px;
}

.sprint-date {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.sprint-days {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-secondary);
  white-space: nowrap;
}

.sprint-days.is-warn {
  background: #fffbeb;
  border-color: #fcd34d;
  color: #b45309;
}

.sprint-days.is-muted {
  color: var(--text-muted);
}

.sprint-readonly {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: var(--text-muted);
  border: 1px solid var(--border-subtle);
}

.sprint-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sprint-pulse {
  display: flex;
  align-items: center;
  gap: 16px;
  padding-top: 3px;
  min-width: 0;
}

.pulse-total {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  flex-shrink: 0;
}

.pulse-total-label {
  font-size: 11px;
  color: var(--text-muted);
}

.pulse-total b {
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: var(--text-primary);
  letter-spacing: -0.03em;
}

.pulse-bar {
  display: flex;
  flex: 1;
  min-width: 150px;
  height: 8px;
  border-radius: 999px;
  overflow: hidden;
  background: oklch(0.93 0.01 250);
}

.pulse-seg {
  height: 100%;
  flex-basis: 0;
  min-width: 2px;
  padding: 0;
  border: 0;
  cursor: pointer;
  transition:
    flex-grow 260ms var(--ease-out-expo),
    filter 120ms var(--ease-out-expo);
}

.pulse-seg:hover {
  filter: brightness(0.9);
}

.pulse-seg.is-active {
  filter: brightness(0.88);
  box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.25);
}

.pulse-legend {
  display: flex;
  align-items: center;
  gap: 11px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.pulse-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  padding: 1px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.pulse-legend-item:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.pulse-legend-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pulse-legend-item i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  flex-shrink: 0;
}

.pulse-legend-item b {
  color: var(--text-primary);
  font-size: 11.5px;
}

.pulse-rate {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.pulse-rate b {
  font-size: 20px;
  color: var(--text-primary);
  letter-spacing: -0.02em;
}

.pulse-carry {
  margin-right: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #fff7ed;
  border: 1px solid #fed7aa;
  color: #c2410c;
  font-size: 10.5px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo);
}

.pulse-carry:hover,
.pulse-carry.is-active {
  background: #ffedd5;
  border-color: #fb923c;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.toolbar-left {
  flex: 1;
}

.sprint-search {
  width: 238px;
}

.filter-project,
.filter-status {
  width: 126px;
}

.group-select {
  width: 150px;
}

.advanced-filter-btn.is-active {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.filter-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  margin-left: 5px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--brand-primary);
  color: #fff;
  font-size: 10px;
  line-height: 1;
}

.filter-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 2px;
}

.chips-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-right: 2px;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px 2px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.5;
  cursor: pointer;
  transition: border-color 120ms var(--ease-out-expo), color 120ms var(--ease-out-expo);
}

.filter-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.filter-chip-x {
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1;
}

.filter-panel {
  padding: 2px;
}

.filter-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 0 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.filter-panel-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 14px;
}

.filter-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.filter-field > span {
  font-size: 11px;
  color: var(--text-muted);
}

.filter-panel-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 12px;
  margin-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.density-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--surface-hover);
}

.density-switch button {
  padding: 3px 9px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.4;
  cursor: pointer;
}

.density-switch button.active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

</style>
