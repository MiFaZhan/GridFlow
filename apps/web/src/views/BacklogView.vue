<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { DocumentCopy, Download, Filter, Plus, Search, Upload } from '@element-plus/icons-vue'
import {
  getPriorityMeta,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type ReturnWorkItemsToFeedbackResult,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import WorkItemGrid, { type GroupMode } from '@/components/grid/WorkItemGrid.vue'
import InlinePasteModal from '@/components/grid/InlinePasteModal.vue'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import ExcelImportModal from '@/components/excel/ExcelImportModal.vue'
import ReportExportModal from '@/components/excel/ReportExportModal.vue'

const auth = useAuthStore()
const workspace = useWorkspaceStore()

const groupMode = ref<GroupMode>('project')
const items = ref<WorkItemDTO[]>([])
const loading = ref(false)

const moreFiltersOpen = ref(false)
const density = ref<'compact' | 'comfortable'>(
  localStorage.getItem('pm_backlog_density') === 'comfortable' ? 'comfortable' : 'compact'
)
watch(density, (value) => localStorage.setItem('pm_backlog_density', value))

const filters = reactive({
  keyword: '',
  projectIds: [] as number[],
  moduleNames: [] as string[],
  types: [] as WorkItemType[],
  priorities: [] as WorkItemPriority[],
  ownerIds: [] as Array<number | 'unassigned'>,
  statuses: [] as WorkItemStatus[]
})

const gridRef = ref<InstanceType<typeof WorkItemGrid> | null>(null)
const pasteVisible = ref(false)
const drawerVisible = ref(false)
const activeItem = ref<WorkItemDTO | null>(null)
const importVisible = ref(false)
const exportVisible = ref(false)

const priorityStats = computed(() => ({
  total: items.value.length,
  p0: items.value.filter((i) => i.priority === 'P0').length,
  p1: items.value.filter((i) => i.priority === 'P1').length,
  p2: items.value.filter((i) => i.priority === 'P2').length
}))

const prioritySegments = computed(() =>
  (['P0', 'P1', 'P2'] as WorkItemPriority[])
    .map((key) => ({
      key,
      label: key,
      count: key === 'P0' ? priorityStats.value.p0 : key === 'P1' ? priorityStats.value.p1 : priorityStats.value.p2,
      color: getPriorityMeta(key).dotColor
    }))
    .filter((segment) => segment.count > 0)
)

function isPrioritySegmentActive(priority: WorkItemPriority) {
  return filters.priorities.length === 1 && filters.priorities[0] === priority
}

function togglePrioritySegment(priority: WorkItemPriority) {
  filters.priorities = isPrioritySegmentActive(priority) ? [] : [priority]
}

const advancedFilterCount = computed(
  () => filters.moduleNames.length + filters.types.length + filters.ownerIds.length + filters.statuses.length
)

interface BacklogFilterChip {
  key: string
  label: string
  clear: () => void
}

const filterChips = computed<BacklogFilterChip[]>(() => {
  const chips: BacklogFilterChip[] = []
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
  return chips
})

function clearAdvancedFilters() {
  filters.moduleNames = []
  filters.types = []
  filters.ownerIds = []
  filters.statuses = []
}

const availableModules = computed<string[]>(() => {
  const modSet = new Set<string>()
  const targetProjectIds = filters.projectIds.length
    ? filters.projectIds
    : Object.keys(workspace.modulesByProject).map(Number)

  for (const pid of targetProjectIds) {
    const mods = workspace.modulesByProject[pid] || []
    for (const m of mods) modSet.add(m)
  }
  return Array.from(modSet).sort((a, b) => a.localeCompare(b, 'zh-CN'))
})

const hasActiveFilters = computed(
  () =>
    Boolean(filters.keyword) ||
    filters.projectIds.length > 0 ||
    filters.moduleNames.length > 0 ||
    filters.types.length > 0 ||
    filters.priorities.length > 0 ||
    filters.ownerIds.length > 0 ||
    filters.statuses.length > 0
)

let loadSeq = 0

async function loadItems() {
  const seq = ++loadSeq
  loading.value = true
  try {
    const result = await workItemApi.list({
      sprintId: 'unscheduled',
      keyword: filters.keyword,
      projectIds: filters.projectIds,
      moduleNames: filters.moduleNames,
      types: filters.types,
      priorities: filters.priorities,
      ownerIds: filters.ownerIds,
      statuses: filters.statuses
    })
    if (seq === loadSeq) {
      items.value = result
    }
  } finally {
    if (seq === loadSeq) {
      loading.value = false
    }
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [
    filters.keyword,
    filters.projectIds.join(','),
    filters.moduleNames.join(','),
    filters.types.join(','),
    filters.priorities.join(','),
    filters.ownerIds.join(','),
    filters.statuses.join(',')
  ],
  () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(loadItems, 240)
  }
)

onMounted(async () => {
  if (!workspace.loaded) await workspace.refreshAll()
  await loadItems()
})

onBeforeUnmount(() => {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
})

function handleItemUpdated(updated: WorkItemDTO) {
  if (updated.sprintId !== null) {
    items.value = items.value.filter((i) => i.id !== updated.id)
    if (activeItem.value?.id === updated.id) drawerVisible.value = false
    ElMessage.success(`已排入「${updated.sprint?.name || '目标迭代'}」并移出待办池`)
    workspace.refreshSprints()
    return
  }
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeItem.value?.id === updated.id) activeItem.value = updated
}

function handleItemCreated(created: WorkItemDTO) {
  if (created.sprintId === null) {
    items.value.push(created)
  } else {
    ElMessage.success(`已创建并直接排入「${created.sprint?.name || '目标迭代'}」`)
  }
  workspace.refreshSprints()
}

function handleItemDeleted(ids: number[]) {
  const set = new Set(ids)
  items.value = items.value.filter((i) => !set.has(i.id))
}

function handleItemReturnedToFeedback(result: ReturnWorkItemsToFeedbackResult) {
  if (result.deletedWorkItemIds.length > 0) {
    const set = new Set(result.deletedWorkItemIds)
    items.value = items.value.filter((i) => !set.has(i.id))
    if (activeItem.value && set.has(activeItem.value.id)) {
      activeItem.value = null
    }
  }
  if (result.unlinkedWorkItemIds.length > 0) {
    void loadItems()
  }
}

async function handleImported() {
  await workspace.refreshAll()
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
}
</script>

<template>
  <div class="backlog-page">
    <header class="backlog-header">
      <div class="backlog-title-row">
        <div class="backlog-title-left">
          <div class="backlog-title-line">
            <h1 class="backlog-title">产品待办</h1>
            <span class="pool-badge">仅展示未排期</span>
            <span class="backlog-kicker">BACKLOG POOL</span>
          </div>
          <p class="backlog-desc">
            集中管理尚未排入迭代的新增与储备需求；行内选好「所属迭代」或勾选批量排期后，将自动进入对应双周迭代
          </p>
        </div>
        <div class="backlog-actions">
          <el-button
            v-if="auth.canAny(['work_item:write', 'work_item:manage_all'])"
            size="small"
            :icon="DocumentCopy"
            @click="pasteVisible = true"
          >
            粘贴建行
          </el-button>
          <el-button v-if="auth.can('work_item:import')" size="small" :icon="Upload" @click="importVisible = true">
            导入 Excel
          </el-button>
          <el-button v-if="auth.can('work_item:export')" size="small" :icon="Download" @click="exportVisible = true">
            导出 / 摘要
          </el-button>
          <el-button
            v-if="auth.canAny(['work_item:write', 'work_item:manage_all'])"
            size="small"
            type="primary"
            :icon="Plus"
            @click="gridRef?.openTopDraft()"
          >
            新增待办
          </el-button>
        </div>
      </div>

      <div class="pool-pulse">
        <div class="pool-total">
          <span class="pool-total-label">{{ hasActiveFilters ? '筛选结果' : '未排期' }}</span>
          <b class="font-mono-code">{{ priorityStats.total }}</b>
          <span class="pool-total-unit">项</span>
        </div>
        <div class="pool-bar" aria-hidden="true">
          <span
            v-for="segment in prioritySegments"
            :key="segment.key"
            class="pool-seg"
            :style="{ flexGrow: segment.count, background: segment.color }"
            :title="segment.label + ' ' + segment.count"
          />
        </div>
        <div class="pool-legend">
          <button
            v-for="segment in prioritySegments"
            :key="segment.key"
            type="button"
            class="pool-legend-item"
            :class="{ 'is-active': isPrioritySegmentActive(segment.key) }"
            :aria-pressed="isPrioritySegmentActive(segment.key)"
            :title="`点击筛选：${segment.label}`"
            @click="togglePrioritySegment(segment.key)"
          >
            <i :style="{ background: segment.color }" />
            {{ segment.label }}
            <b class="font-mono-code">{{ segment.count }}</b>
          </button>
        </div>
        <el-select v-model="groupMode" size="small" class="group-select">
          <el-option label="按项目/模块分组" value="project-module" />
          <el-option label="按项目分组" value="project" />
          <el-option label="平铺表格" value="none" />
        </el-select>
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
    </header>

    <div class="backlog-body">
      <div class="filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索编号 / 描述 / 备注..."
          class="backlog-search"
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
          v-model="filters.priorities"
          size="small"
          multiple
          collapse-tags
          clearable
          placeholder="优先级"
          class="filter-priority"
        >
          <el-option v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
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
                <span>负责人</span>
                <el-select v-model="filters.ownerIds" size="small" multiple filterable collapse-tags clearable placeholder="全部负责人">
                  <el-option label="未分配" value="unassigned" />
                  <el-option v-for="u in workspace.users" :key="u.id" :label="u.realName" :value="u.id" />
                </el-select>
              </label>
              <label class="filter-field">
                <span>完成状态</span>
                <el-select v-model="filters.statuses" size="small" multiple collapse-tags clearable placeholder="全部状态">
                  <el-option v-for="st in WORK_ITEM_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value" />
                </el-select>
              </label>
            </div>
            <div class="filter-panel-foot">
              <span class="text-[11px] text-slate-400">条件即时生效</span>
              <el-button type="primary" size="small" @click="moreFiltersOpen = false">完成</el-button>
            </div>
          </div>
        </el-popover>
        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">重置全部</el-button>
      </div>

      <div v-if="filterChips.length" class="filter-chips">
        <span class="chips-label">筛选条件</span>
        <button v-for="chip in filterChips" :key="chip.key" type="button" class="filter-chip" @click="chip.clear()">
          {{ chip.label }}<span class="filter-chip-x">×</span>
        </button>
      </div>

      <WorkItemGrid
        ref="gridRef"
        :items="items"
        :loading="loading"
        :group-mode="groupMode"
        :default-sprint-id="null"
        :show-sprint-column="true"
        :readonly="!auth.canAny(['work_item:write', 'work_item:manage_all'])"
        :density="density"
        @refresh="loadItems"
        @item-updated="handleItemUpdated"
        @item-created="handleItemCreated"
        @item-deleted="handleItemDeleted"
        @open-detail="openDetail"
        @open-paste="auth.canAny(['work_item:write', 'work_item:manage_all']) && (pasteVisible = true)"
      />
    </div>

    <InlinePasteModal v-model="pasteVisible" :default-sprint-id="null" @created="loadItems" />
    <WorkItemDrawer
      v-model="drawerVisible"
      :item="activeItem"
      :readonly="!auth.canAny(['work_item:write', 'work_item:manage_all'])"
      @updated="handleItemUpdated"
      @returned-to-feedback="handleItemReturnedToFeedback"
    />
    <ExcelImportModal v-model="importVisible" @imported="handleImported" />
    <ReportExportModal
      v-model="exportVisible"
      sprint-id="unscheduled"
      sprint-label="产品待办（未排期）"
      :project-ids="filters.projectIds"
    />
  </div>
</template>

<style scoped>
.backlog-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.backlog-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pool-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.backlog-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
}

.backlog-title-left {
  min-width: 0;
}

.backlog-title-line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.backlog-title {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  margin: 0;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.backlog-kicker {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--text-muted);
}

.backlog-desc {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.backlog-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pool-pulse {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 16px;
  padding-top: 2px;
}

.pool-total {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  flex-shrink: 0;
}

.pool-total-label {
  font-size: 11px;
  color: var(--text-muted);
}

.pool-total b {
  font-size: 22px;
  line-height: 1;
  letter-spacing: -0.03em;
}

.pool-total-unit {
  font-size: 11px;
  color: var(--text-muted);
}

.pool-bar {
  display: flex;
  flex: 1;
  min-width: 140px;
  height: 8px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--surface-track);
}

.pool-seg {
  height: 100%;
  flex-basis: 0;
  min-width: 2px;
  transition: flex-grow 260ms var(--ease-out-expo);
}

.pool-legend {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.pool-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  padding: 2px 7px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--surface-card);
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.pool-legend-item:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  color: var(--text-primary);
}

.pool-legend-item.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pool-legend-item i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.pool-legend-item b {
  color: var(--text-primary);
  font-size: 11.5px;
}

.backlog-search {
  width: 238px;
}

.filter-project {
  width: 126px;
}

.filter-priority {
  width: 112px;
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
  padding-top: 10px;
  margin-top: 10px;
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
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.density-switch button:hover:not(.active) {
  color: var(--text-primary);
}

.density-switch button.active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

.backlog-body {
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
</style>
