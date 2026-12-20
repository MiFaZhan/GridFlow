<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import dayjs from 'dayjs'
import { DataAnalysis, Download, Filter, Search, Upload } from '@element-plus/icons-vue'
import {
  formatRichTextSummary,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { workItemApi, type WorkItemPagedResponse } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import ExcelImportModal from '@/components/excel/ExcelImportModal.vue'
import ReportExportModal from '@/components/excel/ReportExportModal.vue'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'
import RichCellContent from '@/components/common/RichCellContent.vue'

const route = useRoute()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const loading = ref(false)
const items = ref<WorkItemDTO[]>([])
const showBreakdown = ref(false)

const pagination = reactive({
  page: 1,
  pageSize: 50,
  total: 0,
  totalPages: 1
})

const summary = ref<WorkItemPagedResponse['summary']>({
  total: 0,
  released: 0,
  completed: 0,
  pendingRelease: 0,
  inProgress: 0,
  notStarted: 0,
  unscheduled: 0,
  carriedOver: 0,
  completionRate: 0,
  releaseRate: 0,
  byProject: [],
  byOwner: []
})

const facets = ref<WorkItemPagedResponse['facets']>({
  years: [],
  months: []
})

const initialProjectId = Number(route.query.projectId)

const filters = reactive({
  year: '',
  month: '',
  keyword: '',
  projectIds: Number.isInteger(initialProjectId) && initialProjectId > 0 ? [initialProjectId] : ([] as number[]),
  moduleNames: [] as string[],
  types: [] as WorkItemType[],
  priorities: [] as WorkItemPriority[],
  ownerIds: [] as Array<number | 'unassigned'>,
  sprintIds: [] as Array<number | 'unscheduled'>,
  statuses: [] as WorkItemStatus[],
  onlyCarriedOver: false,
  sortBy: 'sprint' as 'default' | 'code' | 'priority' | 'status' | 'project' | 'sprint' | 'updatedAt',
  sortDir: 'desc' as 'asc' | 'desc'
})

const drawerVisible = ref(false)
const activeItem = ref<WorkItemDTO | null>(null)
const importVisible = ref(false)
const exportVisible = ref(false)

// 高级筛选浮层与表格密度（紧凑模式默认开启，持久化到本地）
const moreFiltersOpen = ref(false)
const density = ref<'compact' | 'comfortable'>(
  localStorage.getItem('pm_req_density') === 'comfortable' ? 'comfortable' : 'compact'
)
watch(density, (value) => localStorage.setItem('pm_req_density', value))

const filteredMonths = computed(() => {
  if (!filters.year) return facets.value.months
  return facets.value.months.filter((m) => m.startsWith(`${filters.year}-`))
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

const hasActiveFilters = computed(
  () =>
    Boolean(filters.year) ||
    Boolean(filters.month) ||
    Boolean(filters.keyword) ||
    filters.projectIds.length > 0 ||
    filters.moduleNames.length > 0 ||
    filters.types.length > 0 ||
    filters.priorities.length > 0 ||
    filters.ownerIds.length > 0 ||
    filters.sprintIds.length > 0 ||
    filters.statuses.length > 0 ||
    filters.onlyCarriedOver
)

const advancedFilterCount = computed(
  () =>
    [filters.year, filters.month].filter(Boolean).length +
    filters.moduleNames.length +
    filters.types.length +
    filters.priorities.length +
    filters.ownerIds.length +
    filters.sprintIds.length +
    (filters.onlyCarriedOver ? 1 : 0)
)

interface FilterChip {
  key: string
  label: string
  clear: () => void
}

const filterChips = computed<FilterChip[]>(() => {
  const chips: FilterChip[] = []
  const typeLabel = (value: WorkItemType) => WORK_ITEM_TYPE_LIST.find((i) => i.value === value)?.label ?? value
  const statusLabel = (value: WorkItemStatus) => WORK_ITEM_STATUS_LIST.find((i) => i.value === value)?.label ?? value

  if (filters.keyword) {
    chips.push({ key: 'keyword', label: '关键词：' + filters.keyword, clear: () => (filters.keyword = '') })
  }
  if (filters.year) {
    chips.push({ key: 'year', label: filters.year + ' 年', clear: () => (filters.year = '') })
  }
  if (filters.month) {
    chips.push({ key: 'month', label: filters.month, clear: () => (filters.month = '') })
  }
  for (const id of filters.projectIds) {
    const name = workspace.projects.find((p) => p.id === id)?.name ?? String(id)
    chips.push({
      key: 'project-' + id,
      label: '项目：' + name,
      clear: () => (filters.projectIds = filters.projectIds.filter((v) => v !== id))
    })
  }
  for (const name of filters.moduleNames) {
    chips.push({
      key: 'module-' + name,
      label: '模块：' + (name === '__empty__' ? '未分模块' : name),
      clear: () => (filters.moduleNames = filters.moduleNames.filter((v) => v !== name))
    })
  }
  for (const value of filters.types) {
    chips.push({
      key: 'type-' + value,
      label: '类型：' + typeLabel(value),
      clear: () => (filters.types = filters.types.filter((v) => v !== value))
    })
  }
  for (const value of filters.priorities) {
    chips.push({
      key: 'priority-' + value,
      label: '优先级：' + value,
      clear: () => (filters.priorities = filters.priorities.filter((v) => v !== value))
    })
  }
  for (const value of filters.ownerIds) {
    const name =
      value === 'unassigned'
        ? '未分配'
        : workspace.users.find((u) => u.id === value)?.realName ?? String(value)
    chips.push({
      key: 'owner-' + value,
      label: '负责人：' + name,
      clear: () => (filters.ownerIds = filters.ownerIds.filter((v) => v !== value))
    })
  }
  for (const value of filters.sprintIds) {
    const name =
      value === 'unscheduled'
        ? '未排期'
        : workspace.sprints.find((s) => s.id === value)?.name ?? String(value)
    chips.push({
      key: 'sprint-' + value,
      label: '迭代：' + name,
      clear: () => (filters.sprintIds = filters.sprintIds.filter((v) => v !== value))
    })
  }
  for (const value of filters.statuses) {
    chips.push({
      key: 'status-' + value,
      label: '状态：' + statusLabel(value),
      clear: () => (filters.statuses = filters.statuses.filter((v) => v !== value))
    })
  }
  if (filters.onlyCarriedOver) {
    chips.push({ key: 'carried', label: '仅看延期结转', clear: () => (filters.onlyCarriedOver = false) })
  }
  return chips
})

function clearAdvancedFilters() {
  filters.year = ''
  filters.month = ''
  filters.moduleNames = []
  filters.types = []
  filters.priorities = []
  filters.ownerIds = []
  filters.sprintIds = []
  filters.onlyCarriedOver = false
}

const exportSprintScope = computed<number | 'unscheduled' | 'all'>(() => {
  if (filters.sprintIds.length === 1) return filters.sprintIds[0]
  return 'all'
})

async function loadData() {
  loading.value = true
  try {
    const res = await workItemApi.listPaged({
      year: filters.year || undefined,
      month: filters.month || undefined,
      keyword: filters.keyword,
      projectIds: filters.projectIds,
      moduleNames: filters.moduleNames,
      types: filters.types,
      priorities: filters.priorities,
      ownerIds: filters.ownerIds,
      sprintIds: filters.sprintIds,
      statuses: filters.statuses,
      onlyCarriedOver: filters.onlyCarriedOver,
      sortBy: filters.sortBy,
      sortDir: filters.sortDir,
      page: pagination.page,
      pageSize: pagination.pageSize
    })
    items.value = res.items
    pagination.total = res.pagination.total
    pagination.totalPages = res.pagination.totalPages
    summary.value = res.summary
    facets.value = res.facets
  } finally {
    loading.value = false
  }
}

// Clear month if switching year makes it incompatible
watch(
  () => filters.year,
  (y) => {
    if (y && filters.month && !filters.month.startsWith(`${y}-`)) {
      filters.month = ''
    }
  }
)

let timer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [
    filters.year,
    filters.month,
    filters.keyword,
    filters.projectIds.join(','),
    filters.moduleNames.join(','),
    filters.types.join(','),
    filters.priorities.join(','),
    filters.ownerIds.join(','),
    filters.sprintIds.join(','),
    filters.statuses.join(','),
    filters.onlyCarriedOver,
    filters.sortBy,
    filters.sortDir
  ],
  () => {
    pagination.page = 1
    if (timer) clearTimeout(timer)
    timer = setTimeout(loadData, 120)
  }
)

onMounted(async () => {
  if (!workspace.loaded) await workspace.refreshAll()
  await loadData()
})

onBeforeUnmount(() => {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
})

function handlePageChange(page: number) {
  pagination.page = page
  loadData()
}

function handleSizeChange(size: number) {
  pagination.pageSize = size
  pagination.page = 1
  loadData()
}

function toggleSort(field: typeof filters.sortBy) {
  if (filters.sortBy === field) {
    filters.sortDir = filters.sortDir === 'desc' ? 'asc' : 'desc'
  } else {
    filters.sortBy = field
    filters.sortDir = 'desc'
  }
}

function sortIndicator(field: typeof filters.sortBy) {
  if (filters.sortBy !== field) return '↕'
  return filters.sortDir === 'asc' ? '↑' : '↓'
}

function clearFilters() {
  filters.year = ''
  filters.month = ''
  filters.keyword = ''
  filters.projectIds = []
  filters.moduleNames = []
  filters.types = []
  filters.priorities = []
  filters.ownerIds = []
  filters.sprintIds = []
  filters.statuses = []
  filters.onlyCarriedOver = false
}

function isSummaryStatusActive(statuses: WorkItemStatus[]) {
  return (
    filters.statuses.length === statuses.length &&
    statuses.every((s) => filters.statuses.includes(s))
  )
}

function toggleSummaryStatus(statuses: WorkItemStatus[]) {
  filters.statuses = isSummaryStatusActive(statuses) ? [] : [...statuses]
}

function openDetail(item: WorkItemDTO) {
  if (window.getSelection()?.toString().trim()) return
  activeItem.value = item
  drawerVisible.value = true
}

async function handleImported() {
  await workspace.refreshAll()
  pagination.page = 1
  await loadData()
}

function formatShortTime(iso: string) {
  return dayjs(iso).format('YYYY-MM-DD')
}
</script>

<template>
  <div class="req-page" :class="'density-' + density">
    <!-- Header & Filtered KPI Strip -->
    <header class="req-header">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2.5">
            <h1 class="text-lg font-bold m-0 text-slate-900">需求总台账</h1>
            <span class="readonly-badge">只读查询 · 统计归档</span>
            <span class="req-kicker">REQUIREMENTS LEDGER</span>
          </div>
          <p class="text-xs text-slate-500 mt-1 mb-0">
            跨年跨月全量历史需求检索与统计台账；日常维护与排期请在「双周迭代」或「产品待办」中操作
          </p>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <el-button
            size="small"
            :type="showBreakdown ? 'primary' : 'default'"
            :plain="showBreakdown"
            :icon="DataAnalysis"
            @click="showBreakdown = !showBreakdown"
          >
            {{ showBreakdown ? '收起分布统计' : '查看项目/成员统计' }}
          </el-button>
          <el-button v-if="auth.can('work_item:import')" size="small" :icon="Upload" @click="importVisible = true">
            导入历史 Excel
          </el-button>
          <el-button v-if="auth.can('work_item:export')" size="small" :icon="Download" @click="exportVisible = true">
            导出 / 汇报
          </el-button>
        </div>
      </div>

      <!-- Filtered Aggregate Summary Strip (computes over ALL matched rows, not just current page) -->
      <div class="summary-strip">
        <div class="sum-chip">
          <span class="sum-label">命中总数</span>
          <span class="sum-val font-mono-code text-slate-900">{{ summary.total }}</span>
        </div>
        <div class="sum-sep" />
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isSummaryStatusActive(['RELEASED']) }"
          :aria-pressed="isSummaryStatusActive(['RELEASED'])"
          title="点击筛选：已上线"
          @click="toggleSummaryStatus(['RELEASED'])"
        >
          <span class="sum-label">已上线</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ summary.released }}</span>
          <span class="sum-sub font-mono-code">({{ summary.releaseRate }}%)</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isSummaryStatusActive(['COMPLETED']) }"
          :aria-pressed="isSummaryStatusActive(['COMPLETED'])"
          title="点击筛选：已完成"
          @click="toggleSummaryStatus(['COMPLETED'])"
        >
          <span class="sum-label">已完成</span>
          <span class="sum-val font-mono-code text-teal-700">{{ summary.completed }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isSummaryStatusActive(['PENDING_RELEASE']) }"
          :aria-pressed="isSummaryStatusActive(['PENDING_RELEASE'])"
          title="点击筛选：待上线"
          @click="toggleSummaryStatus(['PENDING_RELEASE'])"
        >
          <span class="sum-label">待上线</span>
          <span class="sum-val font-mono-code text-amber-600">{{ summary.pendingRelease }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isSummaryStatusActive(['IN_PROGRESS', 'INTEGRATING']) }"
          :aria-pressed="isSummaryStatusActive(['IN_PROGRESS', 'INTEGRATING'])"
          title="点击筛选：开发/联调"
          @click="toggleSummaryStatus(['IN_PROGRESS', 'INTEGRATING'])"
        >
          <span class="sum-label">开发/联调</span>
          <span class="sum-val font-mono-code text-blue-600">{{ summary.inProgress }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isSummaryStatusActive(['NOT_STARTED']) }"
          :aria-pressed="isSummaryStatusActive(['NOT_STARTED'])"
          title="点击筛选：未开始"
          @click="toggleSummaryStatus(['NOT_STARTED'])"
        >
          <span class="sum-label">未开始</span>
          <span class="sum-val font-mono-code text-slate-600">{{ summary.notStarted }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isSummaryStatusActive(['UNSCHEDULED']) }"
          :aria-pressed="isSummaryStatusActive(['UNSCHEDULED'])"
          title="点击筛选：未排期"
          @click="toggleSummaryStatus(['UNSCHEDULED'])"
        >
          <span class="sum-label">未排期</span>
          <span class="sum-val font-mono-code text-slate-500">{{ summary.unscheduled }}</span>
        </button>
        <button
          v-if="summary.carriedOver > 0"
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.onlyCarriedOver }"
          :aria-pressed="filters.onlyCarriedOver"
          title="点击切换：仅看结转延期项"
          @click="filters.onlyCarriedOver = !filters.onlyCarriedOver"
        >
          <span class="sum-label">结转延期</span>
          <span class="sum-val font-mono-code text-orange-600">{{ summary.carriedOver }}</span>
        </button>

        <div class="sum-progress">
          <span class="text-xs text-slate-500">交付完成率</span>
          <div class="sum-bar">
            <div class="sum-bar-fill" :style="{ width: `${summary.completionRate}%` }" />
          </div>
          <span class="text-xs font-bold font-mono-code text-slate-800">{{ summary.completionRate }}%</span>
        </div>
      </div>

      <!-- Expandable Project & Owner Distribution Breakdown -->
      <div v-if="showBreakdown" class="breakdown-panel">
        <div class="breakdown-col">
          <div class="breakdown-title">按项目分布（点击快速筛选）</div>
          <div class="breakdown-chips">
            <button
              v-for="p in summary.byProject"
              :key="p.projectId"
              type="button"
              class="dist-chip"
              :class="{ 'is-active': filters.projectIds.includes(p.projectId) }"
              @click="
                filters.projectIds = filters.projectIds.includes(p.projectId)
                  ? filters.projectIds.filter((id) => id !== p.projectId)
                  : [...filters.projectIds, p.projectId]
              "
            >
              <span class="pm-pill-dot" :style="{ background: p.color }" />
              <span>{{ p.name }}</span>
              <span class="font-mono-code text-slate-500">{{ p.done }}/{{ p.total }}</span>
            </button>
          </div>
        </div>

        <div class="breakdown-col">
          <div class="breakdown-title">按成员分布（点击快速筛选）</div>
          <div class="breakdown-chips">
            <button
              v-for="o in summary.byOwner"
              :key="String(o.ownerId)"
              type="button"
              class="dist-chip"
              :class="{
                'is-active': filters.ownerIds.includes(o.ownerId ?? 'unassigned')
              }"
              @click="
                (() => {
                  const key = o.ownerId ?? 'unassigned'
                  filters.ownerIds = filters.ownerIds.includes(key)
                    ? filters.ownerIds.filter((x) => x !== key)
                    : [...filters.ownerIds, key]
                })()
              "
            >
              <span>{{ o.name }}</span>
              <span class="font-mono-code text-slate-500">{{ o.done }}/{{ o.total }}</span>
            </button>
          </div>
        </div>
      </div>
    </header>

    <!-- Main Body -->
    <div class="req-body">
      <!-- Filter Bar: primary filters + advanced popover + density -->
      <div class="filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索编号 / 描述 / 备注..."
          class="filter-search"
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
          :width="500"
          trigger="click"
          popper-class="req-filter-popover"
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
                <span>年份</span>
                <el-select v-model="filters.year" size="small" clearable placeholder="全部年份">
                  <el-option v-for="y in facets.years" :key="y" :label="y + ' 年'" :value="y" />
                </el-select>
              </label>
              <label class="filter-field">
                <span>月份</span>
                <el-select v-model="filters.month" size="small" clearable placeholder="全部月份">
                  <el-option v-for="m in filteredMonths" :key="m" :label="m" :value="m" />
                </el-select>
              </label>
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
                  <el-option v-for="pr in WORK_ITEM_PRIORITY_LIST" :key="pr.value" :label="pr.label" :value="pr.value" />
                </el-select>
              </label>
              <label class="filter-field">
                <span>负责人</span>
                <el-select v-model="filters.ownerIds" size="small" multiple filterable collapse-tags clearable placeholder="全部负责人">
                  <el-option label="未分配" value="unassigned" />
                  <el-option v-for="u in workspace.users" :key="u.id" :label="u.realName" :value="u.id" />
                </el-select>
              </label>
              <label class="filter-field filter-field-wide">
                <span>所属迭代</span>
                <el-select v-model="filters.sprintIds" size="small" multiple filterable collapse-tags clearable placeholder="全部迭代">
                  <el-option label="未排期" value="unscheduled" />
                  <el-option v-for="sp in workspace.sprints" :key="sp.id" :label="sp.name" :value="sp.id" />
                </el-select>
              </label>
            </div>
            <div class="filter-panel-foot">
              <el-checkbox v-model="filters.onlyCarriedOver" size="small">仅看延期结转</el-checkbox>
              <el-button type="primary" size="small" @click="moreFiltersOpen = false">完成</el-button>
            </div>
          </div>
        </el-popover>

        <div class="filter-bar-spacer" />
        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">重置全部</el-button>
        <div class="density-switch" role="group" aria-label="表格密度">
          <button
            type="button"
            :class="{ active: density === 'compact' }"
            :aria-pressed="density === 'compact'"
            @click="density = 'compact'"
          >
            紧凑
          </button>
          <button
            type="button"
            :class="{ active: density === 'comfortable' }"
            :aria-pressed="density === 'comfortable'"
            @click="density = 'comfortable'"
          >
            舒适
          </button>
        </div>
      </div>

      <div v-if="filterChips.length" class="filter-chips">
        <span class="chips-label">筛选条件</span>
        <button
          v-for="chip in filterChips"
          :key="chip.key"
          type="button"
          class="filter-chip"
          @click="chip.clear()"
        >
          {{ chip.label }}<span class="filter-chip-x">×</span>
        </button>
      </div>

      <!-- Read-Only Paginated Ledger Table -->
      <div class="ledger-card">
        <div v-if="loading && items.length === 0" class="p-6">
          <el-skeleton :rows="10" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <table class="pm-grid-table pm-table-sticky-left" style="min-width: 1396px">
            <colgroup>
              <col style="width: 146px" />
              <col style="width: 112px" />
              <col style="width: 112px" />
              <col style="width: 166px" />
              <col style="width: 68px" />
              <col style="width: 300px" />
              <col style="width: 66px" />
              <col style="width: 90px" />
              <col style="width: 100px" />
              <col style="width: 140px" />
              <col style="width: 96px" />
            </colgroup>

            <thead>
              <tr>
                <th class="sortable-th" @click="toggleSort('sprint')">
                  所属迭代 <span class="sort-icon">{{ sortIndicator('sprint') }}</span>
                </th>
                <th class="sortable-th" @click="toggleSort('project')">
                  项目 <span class="sort-icon">{{ sortIndicator('project') }}</span>
                </th>
                <th>功能模块</th>
                <th class="sortable-th" @click="toggleSort('code')">
                  编号 ID <span class="sort-icon">{{ sortIndicator('code') }}</span>
                </th>
                <th>类型</th>
                <th>详细描述</th>
                <th class="sortable-th" @click="toggleSort('priority')">
                  优先级 <span class="sort-icon">{{ sortIndicator('priority') }}</span>
                </th>
                <th>负责人</th>
                <th class="sortable-th" @click="toggleSort('status')">
                  完成状态 <span class="sort-icon">{{ sortIndicator('status') }}</span>
                </th>
                <th>备注</th>
                <th class="sortable-th" @click="toggleSort('updatedAt')">
                  更新日期 <span class="sort-icon">{{ sortIndicator('updatedAt') }}</span>
                </th>
              </tr>
            </thead>

            <tbody>
              <tr v-if="items.length === 0">
                <td colspan="11" class="empty-td">
                  <div class="text-sm font-medium text-slate-600">当前筛选条件下没有匹配的需求记录</div>
                  <el-button v-if="hasActiveFilters" size="small" link type="primary" class="mt-1" @click="clearFilters">
                    重置筛选条件
                  </el-button>
                </td>
              </tr>

              <tr
                v-for="item in items"
                :key="item.id"
                class="pm-grid-row ledger-row"
                @click="openDetail(item)"
              >
                <td class="pm-grid-cell">
                  <span v-if="item.sprint" class="sprint-tag">
                    {{ item.sprint.name }}
                  </span>
                  <span v-else class="text-xs text-slate-400">未排期</span>
                </td>

                <td class="pm-grid-cell">
                  <span class="inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 max-w-full">
                    <span class="pm-pill-dot" :style="{ background: item.project?.color || '#2563eb' }" />
                    <span class="truncate">{{ item.project?.name }}</span>
                  </span>
                </td>

                <td class="pm-grid-cell">
                  <span class="text-xs text-slate-600 block truncate">{{ item.moduleName || '—' }}</span>
                </td>

                <td class="pm-grid-cell">
                  <div class="code-cell">
                    <span class="code-text font-mono-code">{{ item.code }}</span>
                    <CarryOverBadge v-if="item.carryOverCount > 0" :count="item.carryOverCount" />
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <span
                    class="pm-pill"
                    :style="{
                      color: getTypeMeta(item.type).color,
                      backgroundColor: getTypeMeta(item.type).bgColor,
                      borderColor: getTypeMeta(item.type).borderColor
                    }"
                  >
                    {{ getTypeMeta(item.type).label }}
                  </span>
                </td>

                <td class="pm-grid-cell">
                  <div class="desc-cell" :title="formatRichTextSummary(item.description, 300)">
                    <RichCellContent :content="item.description" :max-thumbs="3" :max-files="2" />
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <span
                    class="pm-pill font-mono-code"
                    :style="{
                      color: getPriorityMeta(item.priority).color,
                      backgroundColor: getPriorityMeta(item.priority).bgColor,
                      borderColor: getPriorityMeta(item.priority).borderColor
                    }"
                  >
                    {{ item.priority }}
                  </span>
                </td>

                <td class="pm-grid-cell">
                  <span class="text-xs text-slate-700">{{ item.owner?.realName || '未分配' }}</span>
                </td>

                <td class="pm-grid-cell">
                  <span
                    class="pm-pill"
                    :style="{
                      color: getStatusMeta(item.status).color,
                      backgroundColor: getStatusMeta(item.status).bgColor,
                      borderColor: getStatusMeta(item.status).borderColor
                    }"
                  >
                    <span class="pm-pill-dot" :style="{ background: getStatusMeta(item.status).dotColor }" />
                    {{ getStatusMeta(item.status).label }}
                  </span>
                </td>

                <td class="pm-grid-cell">
                  <div class="desc-cell" :title="formatRichTextSummary(item.remark, 300)">
                    <RichCellContent :content="item.remark" compact :max-thumbs="2" :max-files="2" />
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <span class="font-mono-code text-[11.5px] text-slate-400">
                    {{ formatShortTime(item.updatedAt) }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Pagination Footer -->
        <div class="ledger-footer">
          <span class="text-xs text-slate-500">
            点击任意行可查看完整描述与历史变更轨迹 · 共
            <strong class="font-mono-code text-slate-800">{{ pagination.total }}</strong> 条
          </span>
          <el-pagination
            :current-page="pagination.page"
            :page-size="pagination.pageSize"
            :page-sizes="[20, 50, 100, 200]"
            :total="pagination.total"
            layout="sizes, prev, pager, next, jumper"
            size="small"
            background
            @current-change="handlePageChange"
            @size-change="handleSizeChange"
          />
        </div>
      </div>
    </div>

    <WorkItemDrawer v-model="drawerVisible" :item="activeItem" readonly />
    <ExcelImportModal v-model="importVisible" @imported="handleImported" />
    <ReportExportModal
      v-model="exportVisible"
      :sprint-id="exportSprintScope"
      sprint-label="需求总台账"
      :project-ids="filters.projectIds"
    />
  </div>
</template>

<style scoped>
.req-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.req-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.readonly-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: oklch(0.95 0.01 250);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.req-kicker {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--text-muted);
}

.summary-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.sum-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.sum-chip-btn {
  padding: 2px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--surface-card);
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.sum-chip-btn:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  transform: translateY(-0.5px);
}

.sum-chip-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.sum-chip-btn.is-active .sum-label {
  color: var(--brand-primary);
  font-weight: 600;
}

.sum-label {
  font-size: 12px;
  color: var(--text-muted);
}

.sum-val {
  font-size: 15px;
  font-weight: 700;
}

.sum-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.sum-sep {
  width: 1px;
  height: 14px;
  background: var(--border-default);
}

.sum-progress {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.sum-bar {
  width: 100px;
  height: 7px;
  border-radius: 999px;
  background: oklch(0.93 0.01 250);
  overflow: hidden;
}

.sum-bar-fill {
  height: 100%;
  background: var(--brand-primary);
  border-radius: 999px;
  transition: width 240ms var(--ease-out-expo);
}

.breakdown-panel {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: oklch(0.978 0.005 250);
  border: 1px solid var(--border-subtle);
}

.breakdown-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 6px;
}

.breakdown-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dist-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color 120ms var(--ease-out-expo), background-color 120ms var(--ease-out-expo);
}

.dist-chip:hover {
  border-color: var(--brand-primary);
}

.dist-chip.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.req-body {
  flex: 1;
  min-height: 0;
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.filter-search {
  width: 260px;
}

.filter-project {
  width: 132px;
}

.filter-status {
  width: 132px;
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

.filter-bar-spacer {
  flex: 1;
  min-width: 8px;
}

.filter-total {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}

.filter-total b {
  color: var(--text-primary);
  font-size: 13px;
  margin: 0 2px;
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

.filter-field-wide {
  grid-column: 1 / -1;
}

.filter-panel-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 12px;
  margin-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

/* 紧凑密度：为 401 条量级的总台账保留更多可见行 */
.req-page.density-compact .ledger-row .pm-grid-cell {
  padding: 4px 8px;
}

.req-page.density-compact .pm-grid-table thead th {
  padding: 6px 8px;
  font-size: 11px;
}

.req-page.density-compact .ledger-row :deep(.rich-cell-text) {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.35;
}

.req-page.density-compact .ledger-row :deep(.rich-cell.is-compact .rich-cell-text) {
  -webkit-line-clamp: 1;
}

.req-page.density-compact .ledger-row .pm-pill {
  padding: 1px 7px;
  font-size: 11px;
  line-height: 16px;
}

.req-page.density-compact .ledger-row .code-text {
  font-size: 11px;
}

.req-page.density-compact .ledger-row .sprint-tag {
  padding: 1px 6px;
  font-size: 11px;
}

.desc-cell {
  min-width: 0;
}

.ledger-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
}

.ledger-scroll {
  flex: 1;
  overflow: auto;
  transition: opacity 120ms ease;
}

.ledger-scroll.is-dimmed {
  opacity: 0.55;
}

.sortable-th {
  cursor: pointer;
}

.sortable-th:hover {
  color: var(--brand-primary);
}

.sort-icon {
  font-size: 11px;
  opacity: 0.65;
  margin-left: 2px;
}

.ledger-row {
  cursor: pointer;
}

.sprint-tag {
  display: inline-block;
  font-size: 12px;
  padding: 2px 7px;
  border-radius: 6px;
  background: oklch(0.955 0.018 255);
  color: oklch(0.42 0.14 258);
  white-space: nowrap;
}

.desc-clamp {
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.code-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.code-text {
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--text-secondary);
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.empty-td {
  padding: 56px 24px;
  text-align: center;
}

.ledger-footer {
  padding: 10px 16px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
</style>
