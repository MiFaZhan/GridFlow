<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  Delete,
  Edit,
  Finished,
  Plus,
  Refresh,
  Search,
  TopRight,
  WarningFilled
} from '@element-plus/icons-vue'
import {
  getSprintStatusMeta,
  SPRINT_STATUS_LIST,
  type SprintDeleteWorkItemAction,
  type SprintDTO,
  type SprintStatus,
  type SprintSummaryDTO
} from '@proj-manager/shared'
import { sprintApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import SprintModal from '@/components/sprint/SprintModal.vue'
import CarryOverModal from '@/components/sprint/CarryOverModal.vue'
import AppDialog from '@/components/common/AppDialog.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const loading = ref(false)
const items = ref<SprintDTO[]>([])
const updatingStatusId = ref<number | null>(null)

const pagination = reactive({
  page: 1,
  pageSize: 10,
  total: 0,
  totalPages: 1
})

const summary = ref<SprintSummaryDTO>({
  totalSprints: 0,
  plannedSprints: 0,
  activeSprints: 0,
  closedSprints: 0,
  totalItems: 0,
  releasedItems: 0,
  completedItems: 0,
  pendingReleaseItems: 0,
  inProgressItems: 0,
  notStartedItems: 0,
  carriedOutItems: 0,
  completionRate: 0,
  releaseRate: 0
})

const years = ref<string[]>([])

const filters = reactive({
  year: '',
  statuses: [] as SprintStatus[],
  keyword: '',
  sortBy: 'startDate' as 'startDate' | 'name' | 'status' | 'total' | 'completionRate',
  sortDir: 'desc' as 'asc' | 'desc'
})

// Modals
const sprintModalVisible = ref(false)
const editingSprint = ref<SprintDTO | null>(null)
const carryOverVisible = ref(false)
const carryOverSprintId = ref<number | null>(null)

// Delete dialog for sprints containing work items
const deleteDialogVisible = ref(false)
const deletingSprint = ref<SprintDTO | null>(null)
const deleteAction = ref<Exclude<SprintDeleteWorkItemAction, 'block'>>('unschedule')
const confirmDeleteItemsChecked = ref(false)
const deleting = ref(false)

const hasActiveFilters = computed(
  () => Boolean(filters.year) || filters.statuses.length > 0 || Boolean(filters.keyword.trim())
)

const canConfirmDeleteDialog = computed(() => {
  if (!deletingSprint.value || deleting.value) return false
  if (deleteAction.value === 'delete_items') {
    return confirmDeleteItemsChecked.value
  }
  return true
})

async function loadData() {
  loading.value = true
  try {
    const res = await sprintApi.listPaged({
      year: filters.year || undefined,
      statuses: filters.statuses,
      keyword: filters.keyword,
      sortBy: filters.sortBy,
      sortDir: filters.sortDir,
      page: pagination.page,
      pageSize: pagination.pageSize
    })
    items.value = res.items
    pagination.page = res.pagination.page
    pagination.pageSize = res.pagination.pageSize
    pagination.total = res.pagination.total
    pagination.totalPages = res.pagination.totalPages
    summary.value = res.summary
    years.value = res.facets.years
  } finally {
    loading.value = false
  }
}

watch(deleteAction, (next) => {
  if (next !== 'delete_items') {
    confirmDeleteItemsChecked.value = false
  }
})

let timer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [
    filters.year,
    filters.statuses.join(','),
    filters.keyword,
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
  if (!workspace.loaded) {
    await workspace.refreshAll()
  }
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
  filters.statuses = []
  filters.keyword = ''
}

function setStatusFilter(status: SprintStatus | null) {
  filters.statuses = status ? [status] : []
}

function isStatusSummaryActive(status: SprintStatus | null) {
  return status ? filters.statuses.length === 1 && filters.statuses[0] === status : filters.statuses.length === 0
}

function getDurationDays(sp: SprintDTO): number {
  const diff = dayjs(sp.endDate).diff(dayjs(sp.startDate), 'day') + 1
  return diff > 0 ? diff : 1
}

function getScheduleHint(sp: SprintDTO): { text: string; tone: 'blue' | 'amber' | 'red' | 'muted' } | null {
  if (sp.status === 'CLOSED') {
    if (sp.closedAt) {
      return { text: `归档于 ${dayjs(sp.closedAt).format('YYYY-MM-DD')}`, tone: 'muted' }
    }
    return null
  }

  const today = dayjs().startOf('day')
  const start = dayjs(sp.startDate).startOf('day')
  const end = dayjs(sp.endDate).startOf('day')

  if (today.isBefore(start)) {
    const days = start.diff(today, 'day')
    return { text: `${days} 天后开始`, tone: 'muted' }
  }
  if (today.isAfter(end)) {
    const overdue = today.diff(end, 'day')
    return sp.status === 'ACTIVE'
      ? { text: `已超期 ${overdue} 天`, tone: 'red' }
      : { text: `已过期 ${overdue} 天`, tone: 'amber' }
  }
  const remain = end.diff(today, 'day')
  if (remain === 0) {
    return { text: '今日截止', tone: 'amber' }
  }
  return { text: `剩余 ${remain} 天`, tone: 'blue' }
}

function getReleasedWidth(sp: SprintDTO): number {
  const total = sp.stats?.total ?? 0
  if (total <= 0) return 0
  return Math.round(((sp.stats?.released ?? 0) / total) * 100)
}

function getCompletedOnlyWidth(sp: SprintDTO): number {
  const total = sp.stats?.total ?? 0
  if (total <= 0) return 0
  return Math.round(((sp.stats?.completed ?? 0) / total) * 100)
}

function goToSprintBoard(sp: SprintDTO) {
  router.push({ name: 'sprints', query: { sprintId: String(sp.id) } })
}

function openCreateSprint() {
  editingSprint.value = null
  sprintModalVisible.value = true
}

function openEditSprint(sp: SprintDTO) {
  editingSprint.value = sp
  sprintModalVisible.value = true
}

function openCarryOver(sp: SprintDTO) {
  carryOverSprintId.value = sp.id
  carryOverVisible.value = true
}

const canManageSprint = computed(() => auth.can('sprint:manage'))

async function handleStatusChange(sp: SprintDTO, nextStatus: SprintStatus) {
  if (!canManageSprint.value || sp.status === nextStatus || updatingStatusId.value === sp.id) return
  updatingStatusId.value = sp.id
  try {
    await sprintApi.update(sp.id, { status: nextStatus })
    ElMessage.success(
      `迭代「${sp.name}」状态已更新为「${getSprintStatusMeta(nextStatus).label}」`
    )
    await Promise.all([loadData(), workspace.refreshSprints()])
  } finally {
    updatingStatusId.value = null
  }
}

async function handleSprintSaved() {
  await Promise.all([loadData(), workspace.refreshSprints()])
}

async function handleCarryOverCompleted() {
  await Promise.all([loadData(), workspace.refreshSprints()])
}

async function handleDeleteClick(sp: SprintDTO) {
  if (!canManageSprint.value) return
  const itemCount = sp.stats?.total ?? 0

  if (itemCount === 0) {
    const carriedCount = sp.stats?.carriedOut ?? 0
    const extraTip =
      carriedCount > 0 ? `（同时将清理关联的 ${carriedCount} 条历史结转记录）` : ''
    try {
      await ElMessageBox.confirm(
        `确定要永久删除空迭代「${sp.name}」吗？${extraTip}`,
        '删除迭代',
        {
          type: 'warning',
          confirmButtonText: '确认删除',
          cancelButtonText: '取消',
          confirmButtonClass: 'el-button--danger'
        }
      )
    } catch {
      return
    }

    const res = await sprintApi.remove(sp.id, 'block')
    ElMessage.success(res.message || '迭代已删除')
    await Promise.all([loadData(), workspace.refreshSprints()])
    return
  }

  deletingSprint.value = sp
  deleteAction.value = 'unschedule'
  confirmDeleteItemsChecked.value = false
  deleteDialogVisible.value = true
}

async function confirmDeleteWithItems() {
  if (!deletingSprint.value || !canConfirmDeleteDialog.value) return
  deleting.value = true
  try {
    const res = await sprintApi.remove(deletingSprint.value.id, deleteAction.value)
    ElMessage.success(res.message || '迭代已删除')
    deleteDialogVisible.value = false
    deletingSprint.value = null
    await Promise.all([loadData(), workspace.refreshSprints()])
  } finally {
    deleting.value = false
  }
}

async function handleManualRefresh() {
  await Promise.all([loadData(), workspace.refreshSprints()])
}
</script>

<template>
  <div class="manage-page">
    <!-- Top Header & Aggregate Summary -->
    <header class="manage-header">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2.5">
            <h1 class="text-lg font-bold m-0 text-slate-900">迭代管理</h1>
            <span class="role-badge">
              {{ canManageSprint ? '状态流转 · 编辑更新 · 安全删除' : '统计概览 · 只读' }}
            </span>
            <span class="manage-kicker">SPRINT CONTROL</span>
          </div>
          <p class="text-xs text-slate-500 mt-1 mb-0">
            统一管理所有双周迭代的状态与周期，查看各迭代需求分布与交付完成率；点击迭代名称可直达对应双周看板
          </p>
        </div>

        <div class="flex items-center gap-2 flex-wrap">
          <el-button size="small" :icon="Refresh" :loading="loading" @click="handleManualRefresh">
            刷新
          </el-button>
          <el-button
            v-if="canManageSprint"
            size="small"
            type="primary"
            :icon="Plus"
            @click="openCreateSprint"
          >
            新建迭代
          </el-button>
        </div>
      </div>

      <!-- Filtered Summary Strip -->
      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-button"
          :class="{ 'is-active': isStatusSummaryActive(null) }"
          :aria-pressed="isStatusSummaryActive(null)"
          @click="setStatusFilter(null)"
        >
          <span class="sum-label">迭代总数</span>
          <span class="sum-val font-mono-code text-slate-900">{{ summary.totalSprints }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-button"
          :class="{ 'is-active': isStatusSummaryActive('ACTIVE') }"
          :aria-pressed="isStatusSummaryActive('ACTIVE')"
          @click="setStatusFilter('ACTIVE')"
        >
          <span class="sum-label">进行中</span>
          <span class="sum-val font-mono-code text-blue-600">{{ summary.activeSprints }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-button"
          :class="{ 'is-active': isStatusSummaryActive('PLANNED') }"
          :aria-pressed="isStatusSummaryActive('PLANNED')"
          @click="setStatusFilter('PLANNED')"
        >
          <span class="sum-label">规划中</span>
          <span class="sum-val font-mono-code text-slate-600">{{ summary.plannedSprints }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-button"
          :class="{ 'is-active': isStatusSummaryActive('CLOSED') }"
          :aria-pressed="isStatusSummaryActive('CLOSED')"
          @click="setStatusFilter('CLOSED')"
        >
          <span class="sum-label">已归档</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ summary.closedSprints }}</span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">累计需求</span>
          <span class="sum-val font-mono-code text-slate-900">{{ summary.totalItems }}</span>
        </div>
        <div class="sum-chip">
          <span class="sum-label">已上线</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ summary.releasedItems }}</span>
          <span class="sum-sub font-mono-code">({{ summary.releaseRate }}%)</span>
        </div>
        <div class="sum-chip">
          <span class="sum-label">已完成</span>
          <span class="sum-val font-mono-code text-teal-700">{{ summary.completedItems }}</span>
        </div>
        <div class="sum-chip">
          <span class="sum-label">待上线</span>
          <span class="sum-val font-mono-code text-amber-600">{{ summary.pendingReleaseItems }}</span>
        </div>
        <div class="sum-chip">
          <span class="sum-label">开发/联调</span>
          <span class="sum-val font-mono-code text-blue-600">{{ summary.inProgressItems }}</span>
        </div>
        <div v-if="summary.carriedOutItems > 0" class="sum-chip">
          <span class="sum-label">历史结转出</span>
          <span class="sum-val font-mono-code text-orange-600">{{ summary.carriedOutItems }}</span>
        </div>

        <div class="sum-progress">
          <span class="text-xs text-slate-500">整体交付完成率</span>
          <div class="sum-bar">
            <div class="sum-bar-fill" :style="{ width: `${summary.completionRate}%` }" />
          </div>
          <span class="text-xs font-bold font-mono-code text-slate-800">
            {{ summary.completionRate }}%
          </span>
        </div>
      </div>
    </header>

    <!-- Main Body -->
    <div class="manage-body">
      <!-- Filter Toolbar -->
      <div class="filter-bar">
        <el-select v-model="filters.year" size="small" clearable placeholder="全部年份" class="w-28">
          <el-option v-for="y in years" :key="y" :label="`${y} 年`" :value="y" />
        </el-select>

        <el-select
          v-model="filters.statuses"
          size="small"
          multiple
          collapse-tags
          clearable
          placeholder="迭代状态"
          class="w-36"
        >
          <el-option
            v-for="st in SPRINT_STATUS_LIST"
            :key="st.value"
            :label="st.label"
            :value="st.value"
          >
            <span class="inline-flex items-center gap-1.5">
              <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
              <span>{{ st.label }}</span>
            </span>
          </el-option>
        </el-select>

        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索迭代名称 / 迭代目标..."
          class="w-60"
        />

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">
          重置筛选
        </el-button>
      </div>

      <!-- Paginated Sprint List Table -->
      <div class="ledger-card">
        <div v-if="loading && items.length === 0" class="p-6">
          <el-skeleton :rows="8" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <table
            class="pm-grid-table pm-table-sticky-left pm-table-sticky-right"
            :style="{ minWidth: canManageSprint ? '1438px' : '1324px' }"
          >
            <colgroup>
              <col style="width: 240px" />
              <col style="width: 196px" />
              <col style="width: 112px" />
              <col style="width: 114px" />
              <col style="width: 68px" />
              <col style="width: 68px" />
              <col style="width: 68px" />
              <col style="width: 78px" />
              <col style="width: 68px" />
              <col style="width: 68px" />
              <col style="width: 148px" />
              <col :style="{ width: canManageSprint ? '210px' : '96px' }" />
            </colgroup>

            <thead>
              <tr>
                <th class="sortable-th" @click="toggleSort('name')">
                  迭代名称 / 目标 <span class="sort-icon">{{ sortIndicator('name') }}</span>
                </th>
                <th class="sortable-th" @click="toggleSort('startDate')">
                  迭代周期 <span class="sort-icon">{{ sortIndicator('startDate') }}</span>
                </th>
                <th class="sortable-th" @click="toggleSort('status')">
                  状态 <span class="sort-icon">{{ sortIndicator('status') }}</span>
                </th>
                <th class="sortable-th" @click="toggleSort('total')">
                  需求规模 <span class="sort-icon">{{ sortIndicator('total') }}</span>
                </th>
                <th class="num-th">已上线</th>
                <th class="num-th">已完成</th>
                <th class="num-th">待上线</th>
                <th class="num-th">开发/联调</th>
                <th class="num-th">未开始</th>
                <th class="num-th">结转出</th>
                <th class="sortable-th" @click="toggleSort('completionRate')">
                  交付完成率 <span class="sort-icon">{{ sortIndicator('completionRate') }}</span>
                </th>
                <th>操作</th>
              </tr>
            </thead>

            <tbody>
              <tr v-if="items.length === 0">
                <td colspan="12" class="empty-td">
                  <div class="text-sm font-medium text-slate-600">
                    {{ hasActiveFilters ? '当前筛选条件下没有匹配的迭代' : '暂无双周迭代记录' }}
                  </div>
                  <div class="mt-2 flex items-center justify-center gap-2">
                    <el-button
                      v-if="hasActiveFilters"
                      size="small"
                      link
                      type="primary"
                      @click="clearFilters"
                    >
                      重置筛选条件
                    </el-button>
                    <el-button
                      v-else-if="canManageSprint"
                      size="small"
                      type="primary"
                      :icon="Plus"
                      @click="openCreateSprint"
                    >
                      新建第一个迭代
                    </el-button>
                  </div>
                </td>
              </tr>

              <tr v-for="sp in items" :key="sp.id" class="pm-grid-row" :class="'sprint-row-' + sp.status.toLowerCase()">
                <!-- Name & Goal -->
                <td class="pm-grid-cell">
                  <div class="name-cell">
                    <button
                      type="button"
                      class="sprint-name-link"
                      title="点击进入该双周迭代看板"
                      @click="goToSprintBoard(sp)"
                    >
                      <span class="truncate">{{ sp.name }}</span>
                      <span v-if="sp.status === 'ACTIVE'" class="current-badge">当前</span>
                      <el-icon :size="12" class="link-arrow"><TopRight /></el-icon>
                    </button>
                    <div
                      v-if="sp.goal"
                      class="sprint-goal"
                      :title="sp.goal"
                    >
                      {{ sp.goal }}
                    </div>
                  </div>
                </td>

                <!-- Period & Duration -->
                <td class="pm-grid-cell">
                  <div class="period-main font-mono-code">{{ sp.startDate }} ~ {{ sp.endDate }}</div>
                  <div class="period-sub">
                    <span>共 {{ getDurationDays(sp) }} 天</span>
                    <template v-if="getScheduleHint(sp)">
                      <span class="dot-sep">·</span>
                      <span
                        :class="{
                          'text-blue-600 font-medium': getScheduleHint(sp)?.tone === 'blue',
                          'text-amber-600 font-medium': getScheduleHint(sp)?.tone === 'amber',
                          'text-red-600 font-medium': getScheduleHint(sp)?.tone === 'red',
                          'text-slate-400': getScheduleHint(sp)?.tone === 'muted'
                        }"
                      >
                        {{ getScheduleHint(sp)?.text }}
                      </span>
                    </template>
                  </div>
                </td>

                <!-- Status (Inline switchable for Admin) -->
                <td class="pm-grid-cell">
                  <el-dropdown
                    v-if="canManageSprint"
                    trigger="click"
                    :disabled="updatingStatusId === sp.id"
                    @command="(cmd: SprintStatus) => handleStatusChange(sp, cmd)"
                  >
                    <span
                      class="pm-pill is-clickable status-trigger"
                      :class="{ 'is-updating': updatingStatusId === sp.id }"
                      :style="{
                        color: getSprintStatusMeta(sp.status).color,
                        backgroundColor: getSprintStatusMeta(sp.status).bgColor,
                        borderColor: getSprintStatusMeta(sp.status).borderColor
                      }"
                      title="点击快捷切换迭代状态"
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{ background: getSprintStatusMeta(sp.status).dotColor }"
                      />
                      <span>{{ getSprintStatusMeta(sp.status).label }}</span>
                      <el-icon :size="11" class="opacity-70"><ArrowDown /></el-icon>
                    </span>

                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item
                          v-for="st in SPRINT_STATUS_LIST"
                          :key="st.value"
                          :command="st.value"
                          :disabled="sp.status === st.value"
                        >
                          <div class="flex items-center justify-between gap-4 min-w-[96px]">
                            <span class="inline-flex items-center gap-1.5">
                              <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                              <span>{{ st.label }}</span>
                            </span>
                            <span
                              v-if="sp.status === st.value"
                              class="text-[11px] text-slate-400"
                            >
                              当前
                            </span>
                          </div>
                        </el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>

                  <span
                    v-else
                    class="pm-pill"
                    :style="{
                      color: getSprintStatusMeta(sp.status).color,
                      backgroundColor: getSprintStatusMeta(sp.status).bgColor,
                      borderColor: getSprintStatusMeta(sp.status).borderColor
                    }"
                  >
                    <span
                      class="pm-pill-dot"
                      :style="{ background: getSprintStatusMeta(sp.status).dotColor }"
                    />
                    {{ getSprintStatusMeta(sp.status).label }}
                  </span>
                </td>

                <!-- Total & Scope -->
                <td class="pm-grid-cell">
                  <div class="font-mono-code font-bold text-slate-800 text-[13.5px]">
                    {{ sp.stats?.total ?? 0 }}
                    <span class="text-[11px] font-normal text-slate-400">项</span>
                  </div>
                  <div v-if="(sp.stats?.total ?? 0) > 0" class="text-[11px] text-slate-400 mt-0.5">
                    {{ sp.stats?.projectCount ?? 0 }} 项目 · {{ sp.stats?.ownerCount ?? 0 }} 人
                  </div>
                  <div v-else class="text-[11px] text-slate-300 mt-0.5">暂无排期</div>
                </td>

                <!-- Released -->
                <td class="pm-grid-cell num-td">
                  <span
                    class="font-mono-code font-semibold"
                    :class="(sp.stats?.released ?? 0) > 0 ? 'text-emerald-700' : 'text-slate-300'"
                  >
                    {{ sp.stats?.released ?? 0 }}
                  </span>
                </td>

                <!-- Completed -->
                <td class="pm-grid-cell num-td">
                  <span
                    class="font-mono-code font-semibold"
                    :class="(sp.stats?.completed ?? 0) > 0 ? 'text-teal-700' : 'text-slate-300'"
                  >
                    {{ sp.stats?.completed ?? 0 }}
                  </span>
                </td>

                <!-- Pending Release -->
                <td class="pm-grid-cell num-td">
                  <span
                    class="font-mono-code font-semibold"
                    :class="(sp.stats?.pendingRelease ?? 0) > 0 ? 'text-amber-600' : 'text-slate-300'"
                  >
                    {{ sp.stats?.pendingRelease ?? 0 }}
                  </span>
                </td>

                <!-- In Progress / Integrating -->
                <td class="pm-grid-cell num-td">
                  <span
                    class="font-mono-code font-semibold"
                    :class="(sp.stats?.inProgress ?? 0) > 0 ? 'text-blue-600' : 'text-slate-300'"
                  >
                    {{ sp.stats?.inProgress ?? 0 }}
                  </span>
                </td>

                <!-- Not Started -->
                <td class="pm-grid-cell num-td">
                  <span
                    class="font-mono-code"
                    :class="(sp.stats?.notStarted ?? 0) > 0 ? 'text-slate-600' : 'text-slate-300'"
                  >
                    {{ sp.stats?.notStarted ?? 0 }}
                  </span>
                </td>

                <!-- Carried Out -->
                <td class="pm-grid-cell num-td">
                  <span
                    v-if="(sp.stats?.carriedOut ?? 0) > 0"
                    class="carry-count-badge font-mono-code"
                    title="该迭代曾结转出到后续迭代的需求数"
                  >
                    {{ sp.stats?.carriedOut }}
                  </span>
                  <span v-else class="text-slate-300 text-xs">—</span>
                </td>

                <!-- Completion Rate Progress -->
                <td class="pm-grid-cell">
                  <div v-if="(sp.stats?.total ?? 0) > 0" class="rate-cell">
                    <div class="rate-top">
                      <span class="font-mono-code font-bold text-xs text-slate-800">
                        {{ sp.stats?.completionRate ?? 0 }}%
                      </span>
                      <span class="font-mono-code text-[11px] text-slate-400">
                        {{ sp.stats?.done ?? 0 }}/{{ sp.stats?.total ?? 0 }}
                      </span>
                    </div>
                    <div class="rate-bar" :title="`已上线 ${sp.stats?.released ?? 0} · 已完成 ${sp.stats?.completed ?? 0}`">
                      <div
                        class="rate-bar-released"
                        :style="{ width: `${getReleasedWidth(sp)}%` }"
                      />
                      <div
                        class="rate-bar-completed"
                        :style="{ width: `${getCompletedOnlyWidth(sp)}%` }"
                      />
                    </div>
                  </div>
                  <span v-else class="text-xs text-slate-300">—</span>
                </td>

                <!-- Actions -->
                <td class="pm-grid-cell">
                  <div class="action-group">
                    <el-button size="small" link type="primary" @click="goToSprintBoard(sp)">
                      看板
                    </el-button>
                    <template v-if="canManageSprint">
                      <el-button size="small" link :icon="Edit" @click="openEditSprint(sp)">
                        编辑
                      </el-button>
                      <el-button
                        v-if="sp.status !== 'CLOSED'"
                        size="small"
                        link
                        type="warning"
                        :icon="Finished"
                        @click="openCarryOver(sp)"
                      >
                        结转
                      </el-button>
                      <el-button
                        size="small"
                        link
                        type="danger"
                        :icon="Delete"
                        @click="handleDeleteClick(sp)"
                      >
                        删除
                      </el-button>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Pagination Footer -->
        <div class="ledger-footer">
          <span class="text-xs text-slate-500">
            <template v-if="canManageSprint">点击状态标签可快捷切换状态 · </template>
            共 <strong class="font-mono-code text-slate-800">{{ pagination.total }}</strong> 个迭代
          </span>
          <el-pagination
            :current-page="pagination.page"
            :page-size="pagination.pageSize"
            :page-sizes="[10, 20, 50, 100]"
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

    <!-- Create / Edit Sprint Modal -->
    <SprintModal
      v-model="sprintModalVisible"
      :editing-sprint="editingSprint"
      :latest-sprint="workspace.sprints[0] || null"
      @saved="handleSprintSaved"
    />

    <!-- Carry-Over Modal -->
    <CarryOverModal
      v-model="carryOverVisible"
      :sprint-id="carryOverSprintId"
      @completed="handleCarryOverCompleted"
    />

    <!-- Safe Delete Sprint Dialog (for sprints with work items) -->
    <AppDialog
      v-model="deleteDialogVisible"
      title="删除迭代确认"
      size="sm"
      mode="confirm"
    >
      <div v-if="deletingSprint" class="space-y-4">
        <div class="delete-target-box">
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-slate-900">{{ deletingSprint.name }}</span>
            <span
              class="pm-pill"
              :style="{
                color: getSprintStatusMeta(deletingSprint.status).color,
                backgroundColor: getSprintStatusMeta(deletingSprint.status).bgColor,
                borderColor: getSprintStatusMeta(deletingSprint.status).borderColor
              }"
            >
              {{ getSprintStatusMeta(deletingSprint.status).label }}
            </span>
          </div>
          <div class="text-xs text-slate-500 mt-1 font-mono-code">
            {{ deletingSprint.startDate }} ~ {{ deletingSprint.endDate }}
          </div>
          <div class="delete-warn-line">
            <el-icon class="text-amber-600 flex-shrink-0" :size="15"><WarningFilled /></el-icon>
            <span>
              该迭代下当前关联
              <strong class="font-mono-code text-slate-900">{{ deletingSprint.stats?.total ?? 0 }}</strong>
              条需求
              <template v-if="(deletingSprint.stats?.carriedOut ?? 0) > 0">
                ，以及
                <strong class="font-mono-code text-slate-900">{{ deletingSprint.stats?.carriedOut }}</strong>
                条历史结转记录（删除迭代时结转记录将一并清理）
              </template>
              。请选择关联需求的处理方式：
            </span>
          </div>
        </div>

        <el-radio-group v-model="deleteAction" class="delete-option-group">
          <div
            class="delete-option-card"
            :class="{ 'is-selected': deleteAction === 'unschedule' }"
            @click="
              deleteAction = 'unschedule';
              confirmDeleteItemsChecked = false
            "
          >
            <el-radio value="unschedule" class="!mr-0" @click.stop>
              <span class="font-semibold text-slate-800">仅删除迭代，将需求退回「产品待办」（推荐）</span>
            </el-radio>
            <p class="delete-option-desc">
              保留全部 {{ deletingSprint.stats?.total ?? 0 }} 条需求并清空所属迭代，原「未开始」状态自动转为「未排期」，方便重新排入其他迭代。
            </p>
          </div>

          <div
            class="delete-option-card is-danger"
            :class="{ 'is-selected': deleteAction === 'delete_items' }"
            @click="deleteAction = 'delete_items'"
          >
            <el-radio value="delete_items" class="!mr-0" @click.stop>
              <span class="font-semibold text-red-700">删除迭代，并永久删除旗下全部需求</span>
            </el-radio>
            <p class="delete-option-desc">
              将永久清除该迭代下的 {{ deletingSprint.stats?.total ?? 0 }} 条需求及其所有变更日志，此操作不可撤销（适合清理误导入的脏迭代）。
            </p>
          </div>
        </el-radio-group>

        <div v-if="deleteAction === 'delete_items'" class="danger-confirm-box">
          <el-checkbox v-model="confirmDeleteItemsChecked">
            <span class="text-xs text-red-700 font-medium">
              我已确认永久删除「{{ deletingSprint.name }}」下的全部
              {{ deletingSprint.stats?.total ?? 0 }} 条需求且不可恢复
            </span>
          </el-checkbox>
        </div>
      </div>

      <template #footer>
        <el-button :disabled="deleting" @click="deleteDialogVisible = false">取消</el-button>
        <el-button
          type="danger"
          :loading="deleting"
          :disabled="!canConfirmDeleteDialog"
          @click="confirmDeleteWithItems"
        >
          {{ deleteAction === 'delete_items' ? '确认永久删除' : '删除迭代并退回需求' }}
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.manage-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.manage-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.role-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: oklch(0.95 0.01 250);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.manage-kicker {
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

.sum-chip-button {
  padding: 2px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--surface-card);
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.sum-chip-button:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  transform: translateY(-0.5px);
}

.sum-chip-button.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.sum-chip-button.is-active .sum-label {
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

.manage-body {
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

.num-th {
  text-align: center !important;
}

.num-td {
  text-align: center;
}

.name-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.sprint-name-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
  transition: color 120ms var(--ease-out-expo);
}

.sprint-name-link:hover {
  color: var(--brand-primary);
}

.link-arrow {
  opacity: 0;
  flex-shrink: 0;
  color: var(--brand-primary);
  transition: opacity 120ms ease;
}

.sprint-name-link:hover .link-arrow {
  opacity: 1;
}

.sprint-goal {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.period-main {
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}

.period-sub {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-muted);
}

.dot-sep {
  opacity: 0.5;
}

.status-trigger.is-updating {
  opacity: 0.55;
  pointer-events: none;
}

.carry-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  color: #c2410c;
  background: #fff7ed;
  border: 1px solid #fed7aa;
}

.rate-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.rate-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.rate-bar {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: oklch(0.93 0.01 250);
  overflow: hidden;
  display: flex;
}

.rate-bar-released {
  height: 100%;
  background: #16a34a;
  transition: width 240ms var(--ease-out-expo);
}

.rate-bar-completed {
  height: 100%;
  background: #0d9488;
  transition: width 240ms var(--ease-out-expo);
}


.pm-grid-row.sprint-row-active td:first-child {
  box-shadow:
    inset 3px 0 0 #2563eb,
    inset -1px 0 0 var(--border-subtle),
    4px 0 10px -6px oklch(0.2 0.02 255 / 0.12);
}

.pm-grid-row.sprint-row-planned td:first-child {
  box-shadow:
    inset 3px 0 0 #94a3b8,
    inset -1px 0 0 var(--border-subtle),
    4px 0 10px -6px oklch(0.2 0.02 255 / 0.12);
}

.pm-grid-row.sprint-row-closed td:first-child {
  box-shadow:
    inset 3px 0 0 #86efac,
    inset -1px 0 0 var(--border-subtle),
    4px 0 10px -6px oklch(0.2 0.02 255 / 0.12);
}

.current-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.6;
  border: 1px solid #bfdbfe;
}

.action-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
}

.action-group :deep(.el-button.is-link) {
  padding-inline: 0;
  border-inline-width: 0;
}

.action-group :deep(.el-button + .el-button) {
  margin-left: 0;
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

/* Delete confirmation dialog */
.delete-target-box {
  padding: 12px 14px;
  border-radius: 8px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
}

.delete-warn-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-default);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.delete-option-group {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  width: 100%;
}

.delete-option-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  cursor: pointer;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.delete-option-card:hover {
  border-color: var(--brand-primary);
}

.delete-option-card.is-selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.delete-option-card.is-danger:hover,
.delete-option-card.is-danger.is-selected {
  border-color: #ef4444;
  background: #fef2f2;
}

.delete-option-desc {
  margin: 0 0 0 22px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.danger-confirm-box {
  padding: 8px 12px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
</style>
