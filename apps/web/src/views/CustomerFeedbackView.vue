<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  Close,
  CopyDocument,
  Delete,
  DocumentCopy,
  Download,
  Edit,
  Link,
  Plus,
  Promotion,
  Refresh,
  RefreshLeft,
  Search,
  Setting,
  Share,
  Tickets,
  TopRight,
  Upload
} from '@element-plus/icons-vue'
import {
  FEEDBACK_PRIORITY_LIST,
  FEEDBACK_STATUS_LIST,
  FEEDBACK_TYPE_LIST,
  formatRichTextSummary,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  getStatusMeta,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackBoardStatsDTO,
  type CustomerFeedbackItemDTO,
  type CustomerReleaseDTO,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemDTO,
  type WorkItemPriority
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { useFeedbackStore } from '@/stores/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import RichCellContent from '@/components/common/RichCellContent.vue'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import FeedbackBoardDialog from '@/components/feedback/FeedbackBoardDialog.vue'
import FeedbackDrawer from '@/components/feedback/FeedbackDrawer.vue'
import FeedbackConvertModal from '@/components/feedback/FeedbackConvertModal.vue'
import FeedbackBatchConvertModal from '@/components/feedback/FeedbackBatchConvertModal.vue'
import FeedbackImportModal from '@/components/feedback/FeedbackImportModal.vue'
import FeedbackTencentBatchImportModal from '@/components/feedback/FeedbackTencentBatchImportModal.vue'
import FeedbackPasteModal from '@/components/feedback/FeedbackPasteModal.vue'
import FeedbackReleaseModal from '@/components/feedback/FeedbackReleaseModal.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()
const feedbackStore = useFeedbackStore()

const canSubmit = computed(() => auth.canAny(['feedback:submit', 'feedback:review']))
const canSelfSubmit = computed(() => auth.can('feedback:submit'))
const canReview = computed(() => auth.can('feedback:review'))
const canConvert = computed(() => auth.can('feedback:convert'))
const canDeleteFeedback = computed(() => auth.can('feedback:delete'))
const canManageBoards = computed(() => auth.can('feedback:board:manage'))
const canDeleteBoards = computed(() => auth.can('feedback:board:delete'))
const canManageShare = computed(() => auth.can('feedback:share:manage'))
const canManageReleases = computed(() => auth.can('feedback:release:manage'))
const canImport = computed(() => auth.can('feedback:import'))
const canExport = computed(() => auth.can('feedback:export'))
const canExportInternal = computed(() => auth.can('feedback:export_internal'))
const canViewArchivedBoards = computed(() => canManageBoards.value || canDeleteBoards.value)
const canBatchOperate = computed(
  () => canReview.value || canConvert.value || canDeleteFeedback.value
)
const hasRailBoardActions = computed(
  () => canManageBoards.value || canManageShare.value || canDeleteBoards.value
)
const hasRailFoot = computed(
  () => canManageBoards.value || canImport.value || canViewArchivedBoards.value
)

function canDeleteRowItem(item: CustomerFeedbackItemDTO) {
  if (canDeleteFeedback.value) return true
  if (!canSelfSubmit.value) return false
  return (
    item.createdById === auth.user?.id &&
    item.status === 'PENDING' &&
    item.linkedWorkItems.length === 0
  )
}

// Boards state
const boards = ref<CustomerFeedbackBoardDTO[]>([])
const globalStats = ref<CustomerFeedbackBoardStatsDTO>({
  total: 0,
  pending: 0,
  confirmed: 0,
  confirmedUnlinked: 0,
  scheduled: 0,
  inProgress: 0,
  completed: 0,
  released: 0,
  deferred: 0,
  rejected: 0,
  resolutionRate: 0
})
const loadingBoards = ref(false)
const includeArchived = ref(false)
const selectedBoardId = ref<number | null>(null)
const showHealthCards = ref(true)

// Single-board tab state ('items' vs 'releases') & section filter
const boardViewTab = ref<'items' | 'releases'>('items')
const selectedSectionId = ref<number | 'all'>('all')
const boardFacets = ref<{ modules: string[]; reporters: string[] }>({ modules: [], reporters: [] })

// Triage quick tab for overview mode
type TriageTab = 'pending' | 'unlinked_confirmed' | 'active' | 'completed' | 'deferred' | 'all'
const overviewTab = ref<TriageTab>('pending')

// Items state
const items = ref<CustomerFeedbackItemDTO[]>([])
const loadingItems = ref(false)
const pagination = reactive({ page: 1, pageSize: 50, total: 0, totalPages: 1 })
const listSummary = ref<CustomerFeedbackBoardStatsDTO>({
  total: 0,
  pending: 0,
  confirmed: 0,
  confirmedUnlinked: 0,
  scheduled: 0,
  inProgress: 0,
  completed: 0,
  released: 0,
  deferred: 0,
  rejected: 0,
  resolutionRate: 0
})

const filters = reactive({
  keyword: '',
  boardIds: [] as number[],
  statuses: [] as FeedbackStatus[],
  types: [] as FeedbackType[],
  priorities: [] as WorkItemPriority[],
  onlyUnlinked: false
})

// Releases state
const releases = ref<CustomerReleaseDTO[]>([])
const loadingReleases = ref(false)

// Selection for bulk ops
const selectedIds = ref<number[]>([])
const selectedSet = computed(() => new Set(selectedIds.value))
const allSelected = computed(
  () => items.value.length > 0 && items.value.every((i) => selectedSet.value.has(i.id))
)

// Inline quick-add form (single board mode)
const quickAdd = reactive({
  reporterName: '',
  moduleName: '',
  type: 'REQ' as FeedbackType,
  priority: 'P1' as WorkItemPriority,
  content: ''
})
const quickAdding = ref(false)

// Dialogs & Drawers
const boardDialogVisible = ref(false)
const boardDialogTarget = ref<CustomerFeedbackBoardDTO | null>(null)
const boardDialogTab = ref<'basic' | 'sections' | 'share'>('basic')

const drawerVisible = ref(false)
const activeFeedback = ref<CustomerFeedbackItemDTO | null>(null)

const convertVisible = ref(false)
const convertTarget = ref<CustomerFeedbackItemDTO | null>(null)
const convertTab = ref<'create' | 'link'>('create')

const batchConvertVisible = ref(false)
const importVisible = ref(false)
const tencentBatchVisible = ref(false)
const pasteVisible = ref(false)

const releaseModalVisible = ref(false)
const editingRelease = ref<CustomerReleaseDTO | null>(null)

// Linked WorkItem Drawer
const workItemDrawerVisible = ref(false)
const activeWorkItem = ref<WorkItemDTO | null>(null)

const currentBoard = computed(
  () => boards.value.find((b) => b.id === selectedBoardId.value) ?? null
)

const activeBoardStats = computed(() =>
  currentBoard.value ? currentBoard.value.stats : globalStats.value
)

const boardPulseSegments = computed(() => {
  const s = activeBoardStats.value
  return [
    { key: 'released', label: '已上线', count: s.released, color: '#16a34a', statuses: ['RELEASED'] as FeedbackStatus[] },
    { key: 'completed', label: '已完成', count: s.completed, color: '#0d9488', statuses: ['COMPLETED'] as FeedbackStatus[] },
    { key: 'progress', label: '处理中', count: s.inProgress, color: '#0284c7', statuses: ['IN_PROGRESS'] as FeedbackStatus[] },
    { key: 'scheduled', label: '已排期', count: s.scheduled, color: '#4f46e5', statuses: ['SCHEDULED'] as FeedbackStatus[] },
    { key: 'confirmed', label: '已确认', count: s.confirmed, color: '#2563eb', statuses: ['CONFIRMED'] as FeedbackStatus[] },
    { key: 'pending', label: '待确认', count: s.pending, color: '#f59e0b', statuses: ['PENDING'] as FeedbackStatus[] },
    { key: 'deferred', label: '暂缓', count: s.deferred, color: '#94a3b8', statuses: ['DEFERRED'] as FeedbackStatus[] },
    { key: 'rejected', label: '不处理', count: s.rejected, color: '#cbd5e1', statuses: ['REJECTED'] as FeedbackStatus[] }
  ].filter((seg) => seg.count > 0)
})

const hasActiveFilters = computed(
  () =>
    Boolean(filters.keyword.trim()) ||
    filters.boardIds.length > 0 ||
    filters.statuses.length > 0 ||
    filters.types.length > 0 ||
    filters.priorities.length > 0 ||
    filters.onlyUnlinked
)

function isSegmentActive(statuses: FeedbackStatus[]) {
  return (
    filters.statuses.length === statuses.length &&
    statuses.every((s) => filters.statuses.includes(s))
  )
}

function toggleSegment(statuses: FeedbackStatus[]) {
  if (!selectedBoardId.value) {
    overviewTab.value = 'all'
  }
  filters.statuses = isSegmentActive(statuses) ? [] : [...statuses]
}

async function loadBoards() {
  loadingBoards.value = true
  try {
    const res = await feedbackApi.listBoards(canViewArchivedBoards.value && includeArchived.value)
    boards.value = res.items
    globalStats.value = res.globalStats
    if (selectedBoardId.value && !boards.value.some((b) => b.id === selectedBoardId.value)) {
      selectedBoardId.value = null
    }
    void feedbackStore.refreshSummary()
  } finally {
    loadingBoards.value = false
  }
}

async function loadBoardFacets(boardId: number) {
  try {
    boardFacets.value = await feedbackApi.boardFacets(boardId)
  } catch {
    boardFacets.value = { modules: [], reporters: [] }
  }
}

async function loadReleases(boardId: number) {
  loadingReleases.value = true
  try {
    releases.value = await feedbackApi.listReleases(boardId)
  } finally {
    loadingReleases.value = false
  }
}

async function loadItems() {
  loadingItems.value = true
  try {
    let effectiveStatuses = [...filters.statuses]
    let effectiveOnlyUnlinked = filters.onlyUnlinked

    if (selectedBoardId.value === null && filters.statuses.length === 0) {
      if (overviewTab.value === 'pending') effectiveStatuses = ['PENDING']
      else if (overviewTab.value === 'unlinked_confirmed') {
        effectiveStatuses = ['CONFIRMED']
        effectiveOnlyUnlinked = true
      } else if (overviewTab.value === 'active') {
        effectiveStatuses = ['SCHEDULED', 'IN_PROGRESS']
      } else if (overviewTab.value === 'completed') {
        effectiveStatuses = ['COMPLETED']
      } else if (overviewTab.value === 'deferred') {
        effectiveStatuses = ['DEFERRED']
      }
    }

    const res = await feedbackApi.listItems({
      boardId: selectedBoardId.value ?? undefined,
      boardIds: selectedBoardId.value === null ? filters.boardIds : undefined,
      sectionId:
        selectedBoardId.value !== null && selectedSectionId.value !== 'all'
          ? selectedSectionId.value
          : undefined,
      statuses: effectiveStatuses.length ? effectiveStatuses : undefined,
      types: filters.types.length ? filters.types : undefined,
      priorities: filters.priorities.length ? filters.priorities : undefined,
      onlyUnlinked: effectiveOnlyUnlinked || undefined,
      keyword: filters.keyword.trim() || undefined,
      page: pagination.page,
      pageSize: pagination.pageSize
    })

    items.value = res.items
    pagination.total = res.pagination.total
    pagination.totalPages = res.pagination.totalPages
    listSummary.value = res.summary
    selectedIds.value = []

    if (activeFeedback.value) {
      const refreshed = res.items.find((i) => i.id === activeFeedback.value!.id)
      if (refreshed) activeFeedback.value = refreshed
    }
  } finally {
    loadingItems.value = false
  }
}

function selectBoard(boardId: number | null) {
  selectedBoardId.value = boardId
  selectedSectionId.value = 'all'
  boardViewTab.value = 'items'
  pagination.page = 1
  selectedIds.value = []
  filters.statuses = []
  filters.onlyUnlinked = false
  if (boardId !== null) {
    filters.boardIds = []
    void loadBoardFacets(boardId)
    void loadReleases(boardId)
  }
  void loadItems()
}

function selectOverviewTab(tab: TriageTab) {
  overviewTab.value = tab
  filters.statuses = []
  filters.onlyUnlinked = false
  pagination.page = 1
  void loadItems()
}

function clearFilters() {
  filters.keyword = ''
  filters.boardIds = []
  filters.statuses = []
  filters.types = []
  filters.priorities = []
  filters.onlyUnlinked = false
}

let filterTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [
    filters.keyword,
    filters.boardIds.join(','),
    filters.statuses.join(','),
    filters.types.join(','),
    filters.priorities.join(','),
    filters.onlyUnlinked,
    selectedSectionId.value
  ],
  () => {
    pagination.page = 1
    if (filterTimer) clearTimeout(filterTimer)
    filterTimer = setTimeout(() => {
      if (boardViewTab.value === 'items') void loadItems()
    }, 150)
  }
)

watch(includeArchived, () => {
  void loadBoards()
})

async function handleRouteQueryDeepLink() {
  const qBoardId = Number(route.query.boardId)
  const qFeedbackId = Number(route.query.feedbackId)
  if (Number.isInteger(qBoardId) && qBoardId > 0 && boards.value.some((b) => b.id === qBoardId)) {
    selectedBoardId.value = qBoardId
    boardViewTab.value = 'items'
    selectedSectionId.value = 'all'
    await Promise.all([loadBoardFacets(qBoardId), loadReleases(qBoardId), loadItems()])
    if (Number.isInteger(qFeedbackId) && qFeedbackId > 0) {
      const found = items.value.find((i) => i.id === qFeedbackId)
      if (found) {
        activeFeedback.value = found
        drawerVisible.value = true
      }
    }
    void router.replace({ query: {} })
  }
}

onMounted(async () => {
  if (!workspace.loaded) await workspace.refreshAll()
  await loadBoards()
  if (route.query.boardId) {
    await handleRouteQueryDeepLink()
  } else {
    await loadItems()
  }
})

onBeforeUnmount(() => {
  if (filterTimer) clearTimeout(filterTimer)
})

// Board dialogs
function openCreateBoard() {
  boardDialogTarget.value = null
  boardDialogTab.value = 'basic'
  boardDialogVisible.value = true
}

function openEditBoard(board: CustomerFeedbackBoardDTO, tab: 'basic' | 'sections' | 'share' = 'basic') {
  boardDialogTarget.value = board
  boardDialogTab.value = tab
  boardDialogVisible.value = true
}

async function handleBoardSaved(boardId?: number) {
  await loadBoards()
  if (boardId && !selectedBoardId.value && !boardDialogTarget.value) {
    selectBoard(boardId)
  } else if (selectedBoardId.value) {
    // If the currently open board got archived and archived boards are hidden, fall back to overview
    if (!boards.value.some((b) => b.id === selectedBoardId.value)) {
      selectedBoardId.value = null
      selectedSectionId.value = 'all'
    }
    await loadItems()
  }
}

async function handleBoardDeleted(boardId: number) {
  if (selectedBoardId.value === boardId) {
    selectedBoardId.value = null
    selectedSectionId.value = 'all'
    boardViewTab.value = 'items'
  }
  selectedIds.value = []
  await Promise.all([loadBoards(), loadItems()])
}

async function handleToggleArchiveBoard(board: CustomerFeedbackBoardDTO) {
  const nextArchived = !board.isArchived
  if (nextArchived) {
    try {
      await ElMessageBox.confirm(
        `归档后「${board.name}」将从左侧默认列表中隐藏，对外分享链接也会暂停访问，历史数据完整保留并可随时恢复。确定归档吗？`,
        '归档客户产线',
        { type: 'warning', confirmButtonText: '确认归档', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
  }
  await feedbackApi.updateBoard(board.id, { isArchived: nextArchived })
  ElMessage.success(nextArchived ? `已归档客户产线「${board.name}」` : `已恢复启用「${board.name}」`)
  await handleBoardSaved(board.id)
}

async function handleDeleteBoard(board: CustomerFeedbackBoardDTO) {
  const itemCount = board.stats.total
  const releaseCount = board.releaseCount
  const detailText =
    itemCount > 0 || releaseCount > 0
      ? `确定彻底删除客户产线「${board.name}」吗？该产线下的 ${itemCount} 条反馈记录与 ${releaseCount} 条版本发布记录将一并清除（已转入研发排期的需求不受影响），此操作不可撤销。如只需停用，建议在设置中选择「归档产线」。`
      : `确定删除客户产线「${board.name}」吗？此操作不可撤销。`

  try {
    await ElMessageBox.confirm(detailText, '删除客户产线', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  await feedbackApi.removeBoard(board.id, true)
  ElMessage.success(`已删除客户产线「${board.name}」`)
  await handleBoardDeleted(board.id)
}

async function handleFeedbackDeleted(itemId: number) {
  if (activeFeedback.value?.id === itemId) activeFeedback.value = null
  selectedIds.value = selectedIds.value.filter((id) => id !== itemId)
  await Promise.all([loadItems(), loadBoards()])
}

async function copyBoardShareUrl(board: CustomerFeedbackBoardDTO) {
  if (!board.shareEnabled || !board.shareToken) {
    if (canManageShare.value) openEditBoard(board, 'share')
    return
  }
  const url = `${window.location.origin}/share/feedback/${board.shareToken}`
  const text = board.sharePasscode
    ? `${board.name} 需求反馈进度：${url}\n访问码：${board.sharePasscode}`
    : url
  try {
    await copyText(text)
    ElMessage.success(board.sharePasscode ? '已复制分享链接与访问码' : '已复制客户分享链接')
  } catch {
    ElMessage.error('复制失败')
  }
}

// Inline quick add
async function handleQuickAdd() {
  if (!selectedBoardId.value) return
  const content = quickAdd.content.trim()
  if (!content) {
    ElMessage.warning('请输入需求或问题描述')
    return
  }
  quickAdding.value = true
  try {
    await feedbackApi.createItem({
      boardId: selectedBoardId.value,
      sectionId: selectedSectionId.value === 'all' ? null : selectedSectionId.value,
      moduleName: quickAdd.moduleName.trim(),
      reporterName: quickAdd.reporterName.trim(),
      type: quickAdd.type,
      priority: quickAdd.priority,
      content,
      reportedAt: dayjs().format('YYYY-MM-DD')
    })
    quickAdd.content = ''
    ElMessage.success('已新增客户反馈')
    await Promise.all([loadItems(), loadBoards(), loadBoardFacets(selectedBoardId.value)])
  } finally {
    quickAdding.value = false
  }
}

// Inline single item update
async function quickPatchItem(
  item: CustomerFeedbackItemDTO,
  patch: { status?: FeedbackStatus; priority?: WorkItemPriority; type?: FeedbackType; customerReply?: string | null },
  toast?: string
) {
  const updated = await feedbackApi.updateItem(item.id, patch)
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeFeedback.value?.id === updated.id) activeFeedback.value = updated
  if (toast) ElMessage.success(toast)
  void loadBoards()
}

async function promptQuickReject(item: CustomerFeedbackItemDTO) {
  try {
    const { value } = await ElMessageBox.prompt(
      '可填写给客户的说明（例如：系统已有配置项支持 / 暂不在本期范围），客户分享页可见：',
      `标记「${item.displayCode}」为不处理`,
      {
        inputPlaceholder: '选填对外答复说明',
        inputValue: item.customerReply || '',
        confirmButtonText: '确认不处理',
        cancelButtonText: '取消'
      }
    )
    await quickPatchItem(
      item,
      { status: 'REJECTED', customerReply: value?.trim() || item.customerReply },
      `已将 ${item.displayCode} 标记为不处理`
    )
  } catch {
    // canceled
  }
}

async function handleDeleteItem(item: CustomerFeedbackItemDTO) {
  try {
    await ElMessageBox.confirm(`确定删除反馈 ${item.displayCode} 吗？此操作不可撤销。`, '删除反馈', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  await feedbackApi.removeItem(item.id)
  ElMessage.success(`已删除 ${item.displayCode}`)
  await Promise.all([loadItems(), loadBoards()])
}

// Selection & Bulk Actions
function toggleSelectAll() {
  selectedIds.value = allSelected.value ? [] : items.value.map((i) => i.id)
}

function toggleSelectRow(id: number) {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(id)
}

async function batchSetStatus(status: FeedbackStatus) {
  if (selectedIds.value.length === 0) return
  const label = getFeedbackStatusMeta(status).label
  await feedbackApi.batchUpdateItems(selectedIds.value, { status })
  ElMessage.success(`已将 ${selectedIds.value.length} 条反馈批量设为「${label}」`)
  await Promise.all([loadItems(), loadBoards()])
}

async function batchDelete() {
  if (selectedIds.value.length === 0) return
  try {
    await ElMessageBox.confirm(
      `确定永久删除选中的 ${selectedIds.value.length} 条客户反馈吗？`,
      '批量删除',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch {
    return
  }
  const res = await feedbackApi.batchDeleteItems(selectedIds.value)
  ElMessage.success(`已删除 ${res.deletedCount} 条反馈`)
  await Promise.all([loadItems(), loadBoards()])
}

// Drawer / Convert / WorkItem linkage
function openFeedbackDrawer(item: CustomerFeedbackItemDTO) {
  if (window.getSelection()?.toString().trim()) return
  activeFeedback.value = item
  drawerVisible.value = true
}

function openConvertModal(item: CustomerFeedbackItemDTO, tab: 'create' | 'link' = 'create') {
  convertTarget.value = item
  convertTab.value = tab
  convertVisible.value = true
}

function getBoardForItem(item: CustomerFeedbackItemDTO | null): CustomerFeedbackBoardDTO | null {
  if (!item) return currentBoard.value
  return boards.value.find((b) => b.id === item.boardId) ?? currentBoard.value
}

async function handleFeedbackUpdated(updated: CustomerFeedbackItemDTO) {
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeFeedback.value?.id === updated.id) activeFeedback.value = updated
  await loadBoards()
}

async function openLinkedWorkItem(workItemId: number) {
  const item = await workItemApi.get(workItemId)
  activeWorkItem.value = item
  workItemDrawerVisible.value = true
}

async function handleWorkItemUpdated(updated: WorkItemDTO) {
  activeWorkItem.value = updated
  // Refresh feedback list & boards to show auto-synced status immediately
  await Promise.all([loadItems(), loadBoards()])
}

// Export & Release actions
async function handleExport(mode: 'customer' | 'internal') {
  if (!selectedBoardId.value) return
  await feedbackApi.downloadExcel(selectedBoardId.value, {
    mode,
    sectionId: selectedSectionId.value === 'all' ? undefined : selectedSectionId.value,
    statuses: filters.statuses.length ? filters.statuses : undefined
  })
  ElMessage.success(mode === 'customer' ? '已开始下载客户同步版 Excel' : '已开始下载内部完整版 Excel')
}

function openCreateRelease() {
  editingRelease.value = null
  releaseModalVisible.value = true
}

function openEditRelease(rel: CustomerReleaseDTO) {
  editingRelease.value = rel
  releaseModalVisible.value = true
}

async function handleDeleteRelease(rel: CustomerReleaseDTO) {
  try {
    await ElMessageBox.confirm(`确定删除版本发布记录「${rel.version}」吗？`, '删除发布记录', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  await feedbackApi.removeRelease(rel.id)
  ElMessage.success(`已删除发布记录 ${rel.version}`)
  if (selectedBoardId.value) {
    await Promise.all([loadReleases(selectedBoardId.value), loadItems(), loadBoards()])
  }
}

async function handleReleaseSaved() {
  if (selectedBoardId.value) {
    await Promise.all([loadReleases(selectedBoardId.value), loadItems(), loadBoards()])
  }
}

async function handleImportedOrPasted() {
  await loadBoards()
  if (selectedBoardId.value) {
    await Promise.all([
      loadBoardFacets(selectedBoardId.value),
      loadReleases(selectedBoardId.value),
      loadItems()
    ])
  } else {
    await loadItems()
  }
}
</script>

<template>
  <div class="fb-page">
    <!-- Left Customer Board Rail -->
    <aside class="fb-rail">
      <div class="rail-head">
        <span class="rail-title">客户产线反馈本</span>
        <button
          type="button"
          class="rail-icon-btn"
          title="刷新"
          @click="loadBoards(); loadItems()"
        >
          <el-icon :size="13"><Refresh /></el-icon>
        </button>
      </div>

      <div class="rail-list">
        <button
          type="button"
          class="rail-item"
          :class="{ 'is-active': selectedBoardId === null }"
          @click="selectBoard(null)"
        >
          <span class="rail-all-dot" />
          <span class="rail-item-name">全部客户总览</span>
          <span v-if="globalStats.pending > 0" class="rail-badge is-warn font-mono-code" title="全局待确认反馈">
            {{ globalStats.pending }}
          </span>
        </button>

        <div class="rail-sep" />

        <div v-if="loadingBoards && boards.length === 0" class="p-3">
          <el-skeleton :rows="5" animated />
        </div>

        <div v-else-if="boards.length === 0" class="px-3 py-6 text-center text-xs text-slate-400">
          暂无客户反馈本
        </div>

        <div
          v-for="b in boards"
          :key="b.id"
          class="rail-item"
          :class="{ 'is-active': selectedBoardId === b.id, 'is-archived': b.isArchived, 'has-actions': hasRailBoardActions }"
          @click="selectBoard(b.id)"
        >
          <span class="pm-pill-dot shrink-0" :style="{ background: b.color }" />
          <div class="rail-item-meta">
            <span class="rail-item-name">{{ b.name }}</span>
            <span v-if="b.shareEnabled" class="rail-share-ico" title="已开启对外分享页">
              <el-icon :size="11"><Share /></el-icon>
            </span>
          </div>
          <span
            v-if="b.stats.pending > 0"
            class="rail-badge is-warn font-mono-code"
            :title="`待确认 ${b.stats.pending} 条`"
          >
            {{ b.stats.pending }}
          </span>
          <span v-else class="rail-count font-mono-code">{{ b.stats.total }}</span>
          <span v-if="hasRailBoardActions" class="rail-actions">
            <button
              v-if="canManageBoards || canManageShare"
              type="button"
              class="rail-gear"
              :title="canManageBoards ? '产线设置 / 分享' : '对外分享设置'"
              @click.stop="openEditBoard(b, canManageBoards ? 'basic' : 'share')"
            >
              <el-icon :size="12"><Setting /></el-icon>
            </button>
            <button
              v-if="canManageBoards"
              type="button"
              class="rail-gear"
              :class="b.isArchived ? 'is-ok' : 'is-warn'"
              :title="b.isArchived ? '恢复启用产线' : '归档产线（保留数据）'"
              @click.stop="handleToggleArchiveBoard(b)"
            >
              <el-icon :size="12">
                <RefreshLeft v-if="b.isArchived" />
                <Box v-else />
              </el-icon>
            </button>
            <button
              v-if="canDeleteBoards"
              type="button"
              class="rail-gear is-danger"
              title="删除客户产线"
              @click.stop="handleDeleteBoard(b)"
            >
              <el-icon :size="12"><Delete /></el-icon>
            </button>
          </span>
        </div>
      </div>

      <div v-if="hasRailFoot" class="rail-foot">
        <el-button v-if="canManageBoards" size="small" type="primary" :icon="Plus" class="w-full" @click="openCreateBoard">
          新建客户反馈本
        </el-button>
        <el-button v-if="canImport" size="small" plain :icon="Link" class="w-full !ml-0" @click="tencentBatchVisible = true">
          腾讯文档一键导入
        </el-button>
        <label v-if="canViewArchivedBoards" class="rail-archive-toggle">
          <input v-model="includeArchived" type="checkbox" />
          <span>显示已归档反馈本</span>
        </label>
      </div>
    </aside>

    <!-- Right Main Workspace -->
    <div class="fb-main">
      <!-- Header -->
      <header class="fb-header">
        <div class="fb-header-top">
          <div class="min-w-0">
            <div class="flex items-center gap-2.5 flex-wrap">
              <template v-if="currentBoard">
                <span class="w-3 h-3 rounded-full shrink-0" :style="{ background: currentBoard.color }" />
                <h1 class="fb-title">{{ currentBoard.name }}</h1>
                <span class="code-chip font-mono-code">{{ currentBoard.code }}</span>
                <span v-if="currentBoard.isArchived" class="meta-chip" style="background: #fef3c7; color: #b45309; border-color: #fde68a">
                  已归档
                </span>
                <span v-if="currentBoard.defaultProject" class="meta-chip">
                  默认项目：{{ currentBoard.defaultProject.name }}
                </span>
                <span
                  v-if="currentBoard.shareEnabled"
                  class="meta-chip is-share cursor-pointer"
                  title="点击复制对外分享链接"
                  @click="copyBoardShareUrl(currentBoard)"
                >
                  <el-icon :size="11"><Share /></el-icon>
                  <span>已公开分享{{ currentBoard.allowPublicSubmit ? ' · 可提单' : '' }}</span>
                </span>
                <a
                  v-if="currentBoard.externalDocUrl"
                  :href="currentBoard.externalDocUrl"
                  target="_blank"
                  rel="noopener"
                  class="meta-chip is-link"
                >
                  原在线文档 <el-icon :size="11"><TopRight /></el-icon>
                </a>
              </template>
              <template v-else>
                <h1 class="fb-title">客户反馈与需求评估</h1>
                <span class="pm-kicker">CUSTOMER FEEDBACK</span>
              </template>
            </div>
            <p class="fb-sub">
              <template v-if="currentBoard">
                独立记录并跟进该客户的需求与问题反馈，评估确认后一键转入产品待办或双周迭代，状态自动联动回流
              </template>
              <template v-else>
                跨客户汇总查看各产线待评估反馈，集中确认、暂缓、驳回或一键批量排入双周迭代
              </template>
            </p>
          </div>

          <div class="flex items-center gap-2 flex-wrap">
            <template v-if="currentBoard">
              <el-button v-if="canSubmit" size="small" :icon="DocumentCopy" @click="pasteVisible = true">
                粘贴建行
              </el-button>
              <el-button v-if="canImport" size="small" :icon="Upload" @click="importVisible = true">
                导入 / 同步
              </el-button>
              <el-dropdown
                v-if="canExport && canExportInternal"
                trigger="click"
                @command="(cmd: 'customer' | 'internal') => handleExport(cmd)"
              >
                <el-button size="small" :icon="Download">
                  导出 <el-icon class="ml-1"><ArrowDown /></el-icon>
                </el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="customer">客户同步版 (.xlsx · 隐藏内部备注)</el-dropdown-item>
                    <el-dropdown-item command="internal">内部完整版 (.xlsx · 含研发备注与排期)</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <el-button
                v-else-if="canExport"
                size="small"
                :icon="Download"
                @click="handleExport('customer')"
              >
                导出客户版
              </el-button>
              <el-button
                v-if="canManageShare"
                size="small"
                :type="currentBoard.shareEnabled ? 'success' : 'default'"
                :plain="currentBoard.shareEnabled"
                :icon="Share"
                @click="openEditBoard(currentBoard, 'share')"
              >
                对外分享
              </el-button>
              <el-button
                v-if="canManageBoards"
                size="small"
                :icon="Setting"
                title="产线设置 / 归档 / 删除"
                @click="openEditBoard(currentBoard, 'basic')"
              >
                产线设置
              </el-button>
              <el-button
                v-if="canManageReleases"
                size="small"
                type="primary"
                :icon="Promotion"
                @click="openCreateRelease"
              >
                发布版本
              </el-button>
            </template>
            <template v-else>
              <el-button
                size="small"
                :icon="showHealthCards ? ArrowUp : ArrowDown"
                @click="showHealthCards = !showHealthCards"
              >
                {{ showHealthCards ? '收起客户概览' : '展开客户概览' }}
              </el-button>
              <el-button v-if="canImport" size="small" type="primary" plain :icon="Link" @click="tencentBatchVisible = true">
                腾讯文档导入
              </el-button>
              <el-button v-if="canManageBoards" size="small" type="primary" :icon="Plus" @click="openCreateBoard">
                新建客户本
              </el-button>
            </template>
          </div>
        </div>

        <!-- Pulse Progress Strip -->
        <div class="fb-pulse">
          <div class="pulse-total">
            <span class="text-[11px] text-slate-400">总计</span>
            <b class="font-mono-code text-lg leading-none">{{ activeBoardStats.total }}</b>
          </div>
          <div class="pulse-bar">
            <button
              v-for="seg in boardPulseSegments"
              :key="seg.key"
              type="button"
              class="pulse-seg"
              :class="{ 'is-active': isSegmentActive(seg.statuses) }"
              :style="{ flexGrow: seg.count, background: seg.color }"
              :title="`点击筛选：${seg.label} (${seg.count})`"
              @click="toggleSegment(seg.statuses)"
            />
          </div>
          <div class="pulse-legend">
            <button
              v-for="seg in boardPulseSegments"
              :key="seg.key"
              type="button"
              class="pulse-legend-btn"
              :class="{ 'is-active': isSegmentActive(seg.statuses) }"
              @click="toggleSegment(seg.statuses)"
            >
              <i :style="{ background: seg.color }" />
              <span>{{ seg.label }}</span>
              <b class="font-mono-code">{{ seg.count }}</b>
            </button>
          </div>
          <div class="text-xs text-slate-500 ml-auto shrink-0">
            解决率 <b class="font-mono-code text-slate-900">{{ activeBoardStats.resolutionRate }}%</b>
          </div>
        </div>
      </header>

      <!-- Overview Customer Cards -->
      <section v-if="!currentBoard && showHealthCards && boards.length > 0" class="health-grid-wrap">
        <div class="health-grid">
          <div
            v-for="b in boards"
            :key="b.id"
            class="health-card"
            @click="selectBoard(b.id)"
          >
            <div class="flex items-center justify-between gap-2 mb-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: b.color }" />
                <span class="text-sm font-bold text-slate-800 truncate">{{ b.name }}</span>
                <span class="text-[10.5px] font-mono-code text-slate-400">{{ b.code }}</span>
              </div>
              <button
                v-if="b.shareEnabled"
                type="button"
                class="card-share-btn"
                title="点击复制对外分享链接"
                @click.stop="copyBoardShareUrl(b)"
              >
                <el-icon :size="12"><CopyDocument /></el-icon>
              </button>
            </div>

            <div class="grid grid-cols-4 gap-1 text-center mb-2">
              <div class="hc-metric">
                <div class="hc-val font-mono-code" :class="b.stats.pending > 0 ? 'text-amber-600' : 'text-slate-400'">
                  {{ b.stats.pending }}
                </div>
                <div class="hc-lbl">待确认</div>
              </div>
              <div class="hc-metric">
                <div class="hc-val font-mono-code" :class="b.stats.confirmedUnlinked > 0 ? 'text-blue-600' : 'text-slate-400'">
                  {{ b.stats.confirmedUnlinked }}
                </div>
                <div class="hc-lbl">待排期</div>
              </div>
              <div class="hc-metric">
                <div class="hc-val font-mono-code text-sky-700">
                  {{ b.stats.scheduled + b.stats.inProgress }}
                </div>
                <div class="hc-lbl">研发中</div>
              </div>
              <div class="hc-metric">
                <div class="hc-val font-mono-code text-emerald-700">
                  {{ b.stats.released + b.stats.completed }}
                </div>
                <div class="hc-lbl">已完成</div>
              </div>
            </div>

            <div class="flex items-center gap-2">
              <div class="hc-bar">
                <div class="hc-bar-fill" :style="{ width: `${b.stats.resolutionRate}%`, background: b.color }" />
              </div>
              <span class="text-[11px] font-mono-code text-slate-500">{{ b.stats.resolutionRate }}%</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Sub-tabs Bar -->
      <div class="subtabs-bar">
        <template v-if="currentBoard">
          <div class="flex items-center gap-1 flex-wrap flex-1 min-w-0">
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': boardViewTab === 'items' && selectedSectionId === 'all' }"
              @click="boardViewTab = 'items'; selectedSectionId = 'all'"
            >
              全部反馈 <span class="subtab-cnt font-mono-code">{{ currentBoard.stats.total }}</span>
            </button>
            <button
              v-for="sec in currentBoard.sections"
              :key="sec.id"
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': boardViewTab === 'items' && selectedSectionId === sec.id }"
              @click="boardViewTab = 'items'; selectedSectionId = sec.id"
            >
              <span>{{ sec.name }}</span>
              <span class="subtab-cnt font-mono-code">{{ sec.itemCount ?? 0 }}</span>
              <span v-if="(sec.pendingCount ?? 0) > 0" class="subtab-pending font-mono-code">
                {{ sec.pendingCount }}
              </span>
            </button>
            <button
              v-if="canManageBoards"
              type="button"
              class="subtab-manage"
              @click="openEditBoard(currentBoard, 'sections')"
            >
              + 专题管理
            </button>
          </div>
          <button
            type="button"
            class="subtab-btn is-release"
            :class="{ 'is-active': boardViewTab === 'releases' }"
            @click="boardViewTab = 'releases'; loadReleases(currentBoard.id)"
          >
            <el-icon :size="13"><Tickets /></el-icon>
            <span>版本发布记录</span>
            <span class="subtab-cnt font-mono-code">{{ currentBoard.releaseCount }}</span>
          </button>
        </template>

        <template v-else>
          <div class="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': overviewTab === 'pending' && filters.statuses.length === 0 }"
              @click="selectOverviewTab('pending')"
            >
              待确认 <span class="subtab-pending font-mono-code">{{ globalStats.pending }}</span>
            </button>
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': overviewTab === 'unlinked_confirmed' && filters.statuses.length === 0 }"
              @click="selectOverviewTab('unlinked_confirmed')"
            >
              已确认待排期 <span class="subtab-cnt font-mono-code">{{ globalStats.confirmedUnlinked }}</span>
            </button>
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': overviewTab === 'active' && filters.statuses.length === 0 }"
              @click="selectOverviewTab('active')"
            >
              已排期 / 处理中 <span class="subtab-cnt font-mono-code">{{ globalStats.scheduled + globalStats.inProgress }}</span>
            </button>
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': overviewTab === 'completed' && filters.statuses.length === 0 }"
              @click="selectOverviewTab('completed')"
            >
              已完成待发版 <span class="subtab-cnt font-mono-code">{{ globalStats.completed }}</span>
            </button>
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': overviewTab === 'deferred' && filters.statuses.length === 0 }"
              @click="selectOverviewTab('deferred')"
            >
              暂缓池 <span class="subtab-cnt font-mono-code">{{ globalStats.deferred }}</span>
            </button>
            <button
              type="button"
              class="subtab-btn"
              :class="{ 'is-active': overviewTab === 'all' && filters.statuses.length === 0 }"
              @click="selectOverviewTab('all')"
            >
              全部反馈 <span class="subtab-cnt font-mono-code">{{ globalStats.total }}</span>
            </button>
          </div>
        </template>
      </div>

      <!-- Body: Feedback Matrix OR Releases -->
      <div v-if="currentBoard && boardViewTab === 'releases'" class="fb-body">
        <div class="flex items-center justify-between gap-2 mb-3">
          <div class="text-xs text-slate-600">
            共 <b>{{ releases.length }}</b> 个发布版本；
            当前有 <b class="text-teal-700 font-mono-code">{{ currentBoard.stats.completed }}</b> 条「已完成」反馈等待归入新版本发布
          </div>
          <el-button v-if="canManageReleases" size="small" type="primary" :icon="Plus" @click="openCreateRelease">
            生成版本发布单
          </el-button>
        </div>

        <div v-loading="loadingReleases" class="flex-1 overflow-y-auto space-y-3 pr-1">
          <div v-if="releases.length === 0" class="pm-card p-10 text-center space-y-2">
            <div class="text-sm font-semibold text-slate-700">暂无版本发布记录</div>
            <p class="text-xs text-slate-400 m-0">
              点击右上角「生成版本发布单」，系统会自动勾出该客户已完成的反馈并生成版本说明，客户分享页将同步展示。
            </p>
          </div>

          <div v-for="rel in releases" :key="rel.id" class="release-card">
            <div class="flex items-center justify-between gap-2 mb-2">
              <div class="flex items-center gap-2.5 flex-wrap">
                <span class="rel-version font-mono-code">{{ rel.version }}</span>
                <span class="text-xs font-mono-code text-slate-500">{{ rel.releasedAt }}</span>
                <span class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  含 {{ rel.itemCount }} 项反馈
                </span>
                <span v-if="rel.createdByName" class="text-[11px] text-slate-400">
                  发布人：{{ rel.createdByName }}
                </span>
              </div>
              <div v-if="canManageReleases" class="flex items-center gap-1">
                <el-button size="small" link type="primary" :icon="Edit" @click="openEditRelease(rel)">
                  编辑
                </el-button>
                <el-button size="small" link type="danger" :icon="Delete" @click="handleDeleteRelease(rel)">
                  删除
                </el-button>
              </div>
            </div>
            <div class="rel-summary">{{ rel.summary }}</div>
            <div v-if="rel.items.length > 0" class="mt-2.5 pt-2.5 border-t border-slate-100 flex flex-wrap gap-1.5">
              <span
                v-for="it in rel.items"
                :key="it.id"
                class="rel-item-chip"
                :title="formatRichTextSummary(it.content, 200)"
              >
                <b class="font-mono-code">{{ it.displayCode }}</b>
                <span class="truncate max-w-[260px]">{{ formatRichTextSummary(it.content, 50) }}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- Feedback Grid Body -->
      <div v-else class="fb-body">
        <!-- Filter Bar -->
        <div class="filter-bar">
          <el-input
            v-model="filters.keyword"
            size="small"
            clearable
            :prefix-icon="Search"
            placeholder="搜索编号 / 描述 / 提出人 / 模块 / 备注..."
            class="w-60"
          />

          <el-select
            v-if="!currentBoard"
            v-model="filters.boardIds"
            size="small"
            multiple
            collapse-tags
            clearable
            filterable
            placeholder="筛选客户"
            class="w-36"
          >
            <el-option v-for="b in boards" :key="b.id" :label="b.name" :value="b.id" />
          </el-select>

          <el-select
            v-model="filters.statuses"
            size="small"
            multiple
            collapse-tags
            clearable
            placeholder="反馈状态"
            class="w-32"
          >
            <el-option v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value" />
          </el-select>

          <el-select
            v-model="filters.priorities"
            size="small"
            multiple
            collapse-tags
            clearable
            placeholder="优先级"
            class="w-28"
          >
            <el-option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>

          <el-select
            v-model="filters.types"
            size="small"
            multiple
            collapse-tags
            clearable
            placeholder="类型"
            class="w-24"
          >
            <el-option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
          </el-select>

          <el-checkbox v-model="filters.onlyUnlinked" size="small" border>仅未转研发</el-checkbox>

          <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">
            重置
          </el-button>

          <span class="ml-auto text-xs text-slate-400 font-mono-code">
            命中 {{ pagination.total }} 条
          </span>
        </div>

        <!-- Inline Quick Add Row (Single Board Mode) -->
        <div v-if="currentBoard && canSubmit" class="quick-add-bar">
          <input
            v-model="quickAdd.reporterName"
            list="qa-reporters"
            class="qa-input w-24"
            placeholder="提出人"
          />
          <datalist id="qa-reporters">
            <option v-for="r in boardFacets.reporters" :key="r" :value="r" />
          </datalist>
          <input
            v-model="quickAdd.moduleName"
            list="qa-modules"
            class="qa-input w-28"
            placeholder="模块(可选)"
          />
          <datalist id="qa-modules">
            <option v-for="m in boardFacets.modules" :key="m" :value="m" />
          </datalist>
          <select v-model="quickAdd.type" class="qa-select w-18">
            <option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
          <select v-model="quickAdd.priority" class="qa-select w-18">
            <option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :value="p.value">{{ p.shortLabel }}</option>
          </select>
          <input
            v-model="quickAdd.content"
            class="qa-input flex-1 min-w-[200px]"
            placeholder="+ 快速登记一条客户需求或问题反馈，按 Enter 直接保存..."
            :disabled="quickAdding"
            @keydown.enter.prevent="handleQuickAdd"
          />
          <el-button
            size="small"
            type="primary"
            :icon="Plus"
            :loading="quickAdding"
            @click="handleQuickAdd"
          >
            新增
          </el-button>
        </div>

        <!-- Table Card -->
        <div class="table-card">
          <div v-if="loadingItems && items.length === 0" class="p-6">
            <el-skeleton :rows="8" animated />
          </div>

          <div v-else class="table-scroll" :class="{ 'is-dimmed': loadingItems }">
            <table class="pm-grid-table" style="min-width: 1280px">
              <colgroup>
                <col v-if="canBatchOperate" style="width: 38px" />
                <col style="width: 112px" />
                <col v-if="!currentBoard" style="width: 112px" />
                <col style="width: 118px" />
                <col style="width: 108px" />
                <col style="width: 340px" />
                <col style="width: 72px" />
                <col style="width: 76px" />
                <col style="width: 108px" />
                <col style="width: 200px" />
                <col style="width: 168px" />
                <col style="width: 118px" />
              </colgroup>

              <thead>
                <tr>
                  <th v-if="canBatchOperate" class="text-center">
                    <input type="checkbox" :checked="allSelected" @change="toggleSelectAll" />
                  </th>
                  <th>编号</th>
                  <th v-if="!currentBoard">客户</th>
                  <th>专题 / 模块</th>
                  <th>提出人 / 日期</th>
                  <th>需求 / 问题描述</th>
                  <th>类型</th>
                  <th>优先级</th>
                  <th>反馈状态</th>
                  <th>关联研发 / 排期</th>
                  <th>对外答复 / 内部备注</th>
                  <th>操作</th>
                </tr>
              </thead>

              <tbody>
                <tr v-if="items.length === 0">
                  <td :colspan="canBatchOperate ? (currentBoard ? 11 : 12) : (currentBoard ? 10 : 11)" class="empty-td">
                    <div class="text-sm font-medium text-slate-600">
                      {{
                        !currentBoard && boards.length === 0
                          ? '暂无客户反馈数据，可直接粘贴腾讯文档链接一键分析并建本导入'
                          : '当前筛选条件下暂无客户反馈'
                      }}
                    </div>
                    <div class="mt-2 flex items-center justify-center gap-2 flex-wrap">
                      <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">
                        重置筛选
                      </el-button>
                      <el-button
                        v-if="!currentBoard && boards.length === 0 && canImport && canManageBoards"
                        size="small"
                        type="primary"
                        :icon="Link"
                        @click="tencentBatchVisible = true"
                      >
                        腾讯文档链接一键导入
                      </el-button>
                      <el-button
                        v-if="!currentBoard && boards.length === 0 && canManageBoards"
                        size="small"
                        plain
                        :icon="Plus"
                        @click="openCreateBoard"
                      >
                        手动新建客户本
                      </el-button>
                      <el-button v-if="currentBoard && canImport" size="small" type="primary" plain :icon="Upload" @click="importVisible = true">
                        腾讯文档 / Excel 导入
                      </el-button>
                    </div>
                  </td>
                </tr>

                <tr
                  v-for="item in items"
                  :key="item.id"
                  class="pm-grid-row fb-row"
                  :class="{ 'is-selected': selectedSet.has(item.id) }"
                  @click="openFeedbackDrawer(item)"
                >
                  <td v-if="canBatchOperate" class="pm-grid-cell text-center" @click.stop>
                    <input
                      type="checkbox"
                      :checked="selectedSet.has(item.id)"
                      @change="toggleSelectRow(item.id)"
                    />
                  </td>

                  <td class="pm-grid-cell">
                    <div class="font-mono-code text-xs font-semibold text-slate-700">{{ item.displayCode }}</div>
                    <div v-if="item.source === 'PUBLIC_FORM'" class="text-[10px] text-blue-600 mt-0.5">客户提单</div>
                    <div v-else-if="item.releaseVersion" class="text-[10px] text-emerald-700 font-mono-code mt-0.5">
                      {{ item.releaseVersion }}
                    </div>
                  </td>

                  <td v-if="!currentBoard" class="pm-grid-cell" @click.stop="selectBoard(item.boardId)">
                    <span class="inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 hover:text-blue-600 cursor-pointer max-w-full">
                      <span class="pm-pill-dot shrink-0" :style="{ background: item.boardColor }" />
                      <span class="truncate">{{ item.boardName }}</span>
                    </span>
                  </td>

                  <td class="pm-grid-cell">
                    <div v-if="item.sectionName" class="text-[11px] font-medium text-slate-700 truncate">
                      {{ item.sectionName }}
                    </div>
                    <div class="text-xs text-slate-500 truncate">{{ item.moduleName || (item.sectionName ? '' : '—') }}</div>
                  </td>

                  <td class="pm-grid-cell">
                    <div class="text-xs font-medium text-slate-700 truncate">{{ item.reporterName || '—' }}</div>
                    <div class="text-[11px] font-mono-code text-slate-400">{{ item.reportedAt }}</div>
                  </td>

                  <td class="pm-grid-cell">
                    <RichCellContent :content="item.content" :max-lines="3" />
                  </td>

                  <td class="pm-grid-cell" @click.stop>
                    <el-dropdown
                      v-if="canReview"
                      trigger="click"
                      @command="(v: FeedbackType) => quickPatchItem(item, { type: v })"
                    >
                      <span
                        class="pm-pill compact-pill cursor-pointer"
                        :style="{
                          color: getFeedbackTypeMeta(item.type).color,
                          backgroundColor: getFeedbackTypeMeta(item.type).bgColor,
                          borderColor: getFeedbackTypeMeta(item.type).borderColor
                        }"
                      >
                        {{ getFeedbackTypeMeta(item.type).label }}
                      </span>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :command="t.value">
                            {{ t.label }}
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                    <span
                      v-else
                      class="pm-pill compact-pill"
                      :style="{
                        color: getFeedbackTypeMeta(item.type).color,
                        backgroundColor: getFeedbackTypeMeta(item.type).bgColor,
                        borderColor: getFeedbackTypeMeta(item.type).borderColor
                      }"
                    >
                      {{ getFeedbackTypeMeta(item.type).label }}
                    </span>
                  </td>

                  <td class="pm-grid-cell" @click.stop>
                    <el-dropdown
                      v-if="canReview"
                      trigger="click"
                      @command="(v: WorkItemPriority) => quickPatchItem(item, { priority: v })"
                    >
                      <span
                        class="pm-pill compact-pill cursor-pointer"
                        :style="{
                          color: getFeedbackPriorityMeta(item.priority).color,
                          backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
                          borderColor: getFeedbackPriorityMeta(item.priority).borderColor
                        }"
                      >
                        {{ getFeedbackPriorityMeta(item.priority).shortLabel }}
                      </span>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :command="p.value">
                            {{ p.label }}
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                    <span
                      v-else
                      class="pm-pill compact-pill"
                      :style="{
                        color: getFeedbackPriorityMeta(item.priority).color,
                        backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
                        borderColor: getFeedbackPriorityMeta(item.priority).borderColor
                      }"
                    >
                      {{ getFeedbackPriorityMeta(item.priority).shortLabel }}
                    </span>
                  </td>

                  <td class="pm-grid-cell" @click.stop>
                    <el-dropdown
                      v-if="canReview"
                      trigger="click"
                      @command="(v: FeedbackStatus) => quickPatchItem(item, { status: v }, `状态已切为「${getFeedbackStatusMeta(v).label}」`)"
                    >
                      <span
                        class="pm-pill compact-pill cursor-pointer"
                        :style="{
                          color: getFeedbackStatusMeta(item.status).color,
                          backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                          borderColor: getFeedbackStatusMeta(item.status).borderColor
                        }"
                      >
                        <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                        {{ getFeedbackStatusMeta(item.status).label }}
                      </span>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :command="st.value">
                            <span class="inline-flex items-center gap-1.5">
                              <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                              <span>{{ st.label }}</span>
                            </span>
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                    <span
                      v-else
                      class="pm-pill compact-pill"
                      :style="{
                        color: getFeedbackStatusMeta(item.status).color,
                        backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                        borderColor: getFeedbackStatusMeta(item.status).borderColor
                      }"
                    >
                      <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                      {{ getFeedbackStatusMeta(item.status).label }}
                    </span>
                  </td>

                  <td class="pm-grid-cell" @click.stop>
                    <div v-if="item.linkedWorkItems.length > 0" class="flex flex-col gap-1">
                      <button
                        v-for="wi in item.linkedWorkItems.slice(0, 2)"
                        :key="wi.workItemId"
                        type="button"
                        class="wi-chip"
                        :title="`${wi.code} · ${wi.projectName} · ${wi.sprintName || '待办池'} · ${getStatusMeta(wi.status).label}`"
                        @click="openLinkedWorkItem(wi.workItemId)"
                      >
                        <span class="pm-pill-dot shrink-0" :style="{ background: getStatusMeta(wi.status).dotColor }" />
                        <span class="font-mono-code truncate">{{ wi.sprintName || wi.projectName }}</span>
                        <span class="text-[10.5px] shrink-0" :style="{ color: getStatusMeta(wi.status).color }">
                          {{ getStatusMeta(wi.status).label }}
                        </span>
                      </button>
                      <span
                        v-if="item.linkedWorkItems.length > 2"
                        class="text-[10.5px] text-slate-400 cursor-pointer"
                        @click="openFeedbackDrawer(item)"
                      >
                        + 还有 {{ item.linkedWorkItems.length - 2 }} 条研发任务
                      </span>
                    </div>
                    <div v-else class="flex items-center gap-1.5">
                      <span v-if="item.plannedReleaseHint" class="text-[11px] text-indigo-600 truncate">
                        预计：{{ item.plannedReleaseHint }}
                      </span>
                      <button
                        v-else-if="canConvert && item.status !== 'REJECTED'"
                        type="button"
                        class="convert-inline-btn"
                        @click="openConvertModal(item, 'create')"
                      >
                        + 转入研发
                      </button>
                      <span v-else class="text-xs text-slate-300">—</span>
                    </div>
                  </td>

                  <td class="pm-grid-cell">
                    <div v-if="item.customerReply" class="text-xs text-slate-700 line-clamp-2">
                      {{ formatRichTextSummary(item.customerReply, 70) }}
                    </div>
                    <div v-if="item.internalNote" class="text-[11px] text-amber-700 bg-amber-50/70 rounded px-1.5 py-0.5 mt-0.5 line-clamp-1">
                      内：{{ formatRichTextSummary(item.internalNote, 50) }}
                    </div>
                    <span v-if="!item.customerReply && !item.internalNote" class="text-xs text-slate-300">—</span>
                  </td>

                  <td class="pm-grid-cell" @click.stop>
                    <div class="flex items-center gap-1 flex-wrap">
                      <el-tooltip v-if="canReview && item.status === 'PENDING'" content="确认需求" placement="top">
                        <button
                          type="button"
                          class="row-op-btn is-ok"
                          @click="quickPatchItem(item, { status: 'CONFIRMED' }, `已确认 ${item.displayCode}`)"
                        >
                          <el-icon :size="12"><Check /></el-icon>
                        </button>
                      </el-tooltip>
                      <el-tooltip v-if="canConvert" content="转入研发 / 关联需求" placement="top">
                        <button
                          type="button"
                          class="row-op-btn is-primary"
                          @click="openConvertModal(item, 'create')"
                        >
                          <el-icon :size="12"><Link /></el-icon>
                        </button>
                      </el-tooltip>
                      <el-tooltip v-if="canReview && item.status !== 'REJECTED' && item.status !== 'RELEASED'" content="标记不处理并答复" placement="top">
                        <button
                          type="button"
                          class="row-op-btn"
                          @click="promptQuickReject(item)"
                        >
                          <el-icon :size="12"><Close /></el-icon>
                        </button>
                      </el-tooltip>
                      <el-tooltip v-if="canDeleteRowItem(item)" content="删除" placement="top">
                        <button
                          type="button"
                          class="row-op-btn is-danger"
                          @click="handleDeleteItem(item)"
                        >
                          <el-icon :size="12"><Delete /></el-icon>
                        </button>
                      </el-tooltip>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- Pagination Footer -->
          <div v-if="pagination.total > pagination.pageSize" class="table-foot">
            <el-pagination
              v-model:current-page="pagination.page"
              v-model:page-size="pagination.pageSize"
              :page-sizes="[30, 50, 100, 200]"
              :total="pagination.total"
              size="small"
              layout="total, sizes, prev, pager, next"
              @current-change="loadItems"
              @size-change="pagination.page = 1; loadItems()"
            />
          </div>
        </div>

        <!-- Floating Batch Bar -->
        <Transition name="batch-slide">
          <div v-if="canBatchOperate && selectedIds.length > 0" class="batch-bar">
            <span class="text-xs font-semibold text-white">已选 {{ selectedIds.length }} 条反馈</span>
            <div class="batch-sep" />
            <el-button v-if="canReview" size="small" type="success" plain @click="batchSetStatus('CONFIRMED')">
              批量确认
            </el-button>
            <el-button v-if="canConvert" size="small" type="primary" @click="batchConvertVisible = true">
              批量转入待办 / 迭代
            </el-button>
            <el-button v-if="canReview" size="small" @click="batchSetStatus('DEFERRED')">暂缓</el-button>
            <el-button v-if="canReview" size="small" @click="batchSetStatus('REJECTED')">不处理</el-button>
            <el-button v-if="canDeleteFeedback" size="small" type="danger" plain @click="batchDelete">删除</el-button>
            <el-button size="small" link style="color: #cbd5e1" @click="selectedIds = []">取消选择</el-button>
          </div>
        </Transition>
      </div>
    </div>

    <!-- Modals & Drawers -->
    <FeedbackBoardDialog
      v-model="boardDialogVisible"
      :board="boardDialogTarget"
      :initial-tab="boardDialogTab"
      @saved="handleBoardSaved"
      @deleted="handleBoardDeleted"
    />

    <FeedbackDrawer
      v-model="drawerVisible"
      :item="activeFeedback"
      :board="getBoardForItem(activeFeedback)"
      :module-suggestions="boardFacets.modules"
      :reporter-suggestions="boardFacets.reporters"
      @updated="handleFeedbackUpdated"
      @deleted="handleFeedbackDeleted"
      @open-convert="openConvertModal"
      @open-work-item="openLinkedWorkItem"
    />

    <FeedbackConvertModal
      v-model="convertVisible"
      :item="convertTarget"
      :board="getBoardForItem(convertTarget)"
      :initial-tab="convertTab"
      @converted="handleFeedbackUpdated"
    />

    <FeedbackBatchConvertModal
      v-model="batchConvertVisible"
      :selected-ids="selectedIds"
      :default-project-id="currentBoard?.defaultProjectId"
      @converted="loadItems(); loadBoards()"
    />

    <FeedbackImportModal
      v-model="importVisible"
      :board-id="currentBoard?.id ?? null"
      :board-name="currentBoard?.name || ''"
      :external-doc-url="currentBoard?.externalDocUrl ?? null"
      @imported="handleImportedOrPasted"
    />

    <FeedbackTencentBatchImportModal
      v-model="tencentBatchVisible"
      :existing-boards="boards"
      @imported="handleImportedOrPasted"
    />

    <FeedbackPasteModal
      v-model="pasteVisible"
      :board="currentBoard"
      :default-section-id="selectedSectionId === 'all' ? null : selectedSectionId"
      @created="handleImportedOrPasted"
    />

    <FeedbackReleaseModal
      v-model="releaseModalVisible"
      :board-id="currentBoard?.id ?? null"
      :board-name="currentBoard?.name || ''"
      :editing-release="editingRelease"
      @saved="handleReleaseSaved"
    />

    <WorkItemDrawer
      v-model="workItemDrawerVisible"
      :item="activeWorkItem"
      @updated="handleWorkItemUpdated"
    />
  </div>
</template>

<style scoped>
.fb-page {
  height: 100%;
  display: flex;
  overflow: hidden;
  background: var(--surface-canvas);
}

/* Left Rail */
.fb-rail {
  width: 220px;
  flex-shrink: 0;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rail-head {
  height: 46px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.rail-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.rail-icon-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.rail-icon-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rail-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-sep {
  height: 1px;
  background: var(--border-subtle);
  margin: 6px 4px;
}

.rail-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 120ms ease, color 120ms ease;
}

.rail-item:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.rail-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.rail-item.is-archived {
  opacity: 0.6;
}

.rail-all-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: linear-gradient(135deg, #2563eb, #0d9488);
  flex-shrink: 0;
}

.rail-item-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
}

.rail-item-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-share-ico {
  color: #16a34a;
  display: inline-flex;
  flex-shrink: 0;
}

.rail-badge {
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.rail-badge.is-warn {
  background: #fef3c7;
  color: #b45309;
  border: 1px solid #fde68a;
}

.rail-count {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-actions {
  display: none;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.rail-item:hover .rail-actions {
  display: inline-flex;
}

.rail-item.has-actions:hover .rail-badge,
.rail-item.has-actions:hover .rail-count {
  display: none;
}

.rail-gear {
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}
.rail-gear:hover {
  background: rgba(15, 23, 42, 0.08);
  color: var(--text-primary);
}
.rail-gear.is-warn:hover {
  background: #fef3c7;
  color: #b45309;
}
.rail-gear.is-ok:hover {
  background: #dcfce7;
  color: #15803d;
}
.rail-gear.is-danger:hover {
  background: #fee2e2;
  color: #dc2626;
}

.rail-foot {
  padding: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-archive-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
}

/* Main Area */
.fb-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.fb-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.fb-header-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.fb-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--text-primary);
}

.fb-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.code-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 5px;
  background: #f1f5f9;
  color: #334155;
  border: 1px solid #e2e8f0;
}

.meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #f8fafc;
  color: #475569;
  border: 1px solid #e2e8f0;
  text-decoration: none;
}

.meta-chip.is-share {
  background: #f0fdf4;
  color: #15803d;
  border-color: #bbf7d0;
}

.meta-chip.is-link:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.fb-pulse {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
}

.pulse-total {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.pulse-bar {
  display: flex;
  flex: 1;
  min-width: 140px;
  height: 8px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--surface-track);
}

.pulse-seg {
  border: none;
  padding: 0;
  height: 100%;
  flex-basis: 0;
  min-width: 3px;
  cursor: pointer;
  transition: opacity 120ms ease;
}
.pulse-seg:hover {
  opacity: 0.85;
}

.pulse-legend {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pulse-legend-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--surface-card);
  color: var(--text-muted);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}
.pulse-legend-btn i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}
.pulse-legend-btn b {
  color: var(--text-primary);
}
.pulse-legend-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

/* Health Cards */
.health-grid-wrap {
  padding: 10px 20px 2px;
  flex-shrink: 0;
}

.health-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}

.health-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}

.health-card:hover {
  border-color: var(--brand-primary);
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.08);
  transform: translateY(-1px);
}

.card-share-btn {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.hc-val {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
}
.hc-lbl {
  font-size: 10.5px;
  color: var(--text-muted);
  margin-top: 1px;
}

.hc-bar {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
}
.hc-bar-fill {
  height: 100%;
  border-radius: 999px;
}

/* Sub-tabs */
.subtabs-bar {
  padding: 8px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
}

.subtab-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}
.subtab-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.subtab-btn.is-active {
  background: var(--surface-card);
  border-color: var(--border-default);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}
.subtab-cnt {
  font-size: 11px;
  color: var(--text-muted);
}
.subtab-pending {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  font-weight: 700;
}
.subtab-manage {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  padding: 4px 8px;
  cursor: pointer;
}
.subtab-manage:hover {
  color: var(--brand-primary);
}

/* Main Body */
.fb-body {
  flex: 1;
  min-height: 0;
  padding: 10px 20px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.quick-add-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 9px;
  background: var(--surface-card);
  border: 1px solid var(--border-default);
  flex-shrink: 0;
}

.qa-input,
.qa-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
  color: var(--text-primary);
  font-size: 12px;
  font-family: inherit;
  outline: none;
}
.qa-input:focus,
.qa-select:focus {
  background: #ffffff;
  border-color: var(--brand-primary);
}

.table-card {
  flex: 1;
  min-height: 0;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.table-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.table-scroll.is-dimmed {
  opacity: 0.6;
}

.fb-row {
  cursor: pointer;
}

.empty-td {
  padding: 48px 16px;
  text-align: center;
}

.table-foot {
  padding: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  justify-content: flex-end;
  background: #fafafa;
}

.wi-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
  font-size: 11px;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}
.wi-chip:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.convert-inline-btn {
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px dashed var(--border-strong);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.convert-inline-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.row-op-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}
.row-op-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.row-op-btn.is-ok:hover {
  border-color: #86efac;
  background: #f0fdf4;
  color: #15803d;
}
.row-op-btn.is-primary:hover {
  border-color: #93c5fd;
  background: #eff6ff;
  color: #1d4ed8;
}
.row-op-btn.is-danger:hover {
  border-color: #fca5a5;
  background: #fef2f2;
  color: #dc2626;
}

/* Batch Bar */
.batch-bar {
  position: absolute;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 12px;
  background: #0f172a;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.3);
}
.batch-sep {
  width: 1px;
  height: 16px;
  background: #334155;
}
.batch-slide-enter-active,
.batch-slide-leave-active {
  transition: opacity 150ms ease, transform 150ms ease;
}
.batch-slide-enter-from,
.batch-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, 10px);
}

/* Release Cards */
.release-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}
.rel-version {
  font-size: 14px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 6px;
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
}
.rel-summary {
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-primary);
  white-space: pre-wrap;
}
.rel-item-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

@media (max-width: 900px) {
  .fb-rail {
    width: 170px;
  }
}
</style>
