<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  Box,
  Check,
  Close,
  CopyDocument,
  Delete,
  DocumentCopy,
  Download,
  Edit,
  Expand,
  Filter,
  Fold,
  Grid,
  Link,
  List,
  Loading,
  MoreFilled,
  Paperclip,
  Picture,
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
  ATTACHMENT_ACCEPT_ATTR,
  FEEDBACK_PRIORITY_LIST,
  FEEDBACK_STATUS_LIST,
  FEEDBACK_TYPE_LIST,
  IMAGE_ACCEPT_ATTR,
  MAX_ATTACHMENT_BYTES,
  composeRichContent,
  extractFileExt,
  formatRichTextSummary,
  getAttachmentKindMeta,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  getStatusMeta,
  isAllowedAttachmentFile,
  parseRichContent,
  type CustomerFeedbackBoardDTO,
  type CustomerFeedbackBoardStatsDTO,
  type CustomerFeedbackItemDTO,
  type CustomerReleaseDTO,
  type EmbeddedAttachment,
  type EmbeddedImage,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemDTO,
  type WorkItemPriority
} from '@proj-manager/shared'
import { storageApi, workItemApi } from '@/api'
import { InlineUploadSessionGuard } from '@/utils/upload-session'
import { feedbackApi, type UpdateFeedbackItemPayload } from '@/api/feedback'
import { openAttachmentPreview } from '@/composables/useAttachmentPreview'
import { useDragSelect } from '@/composables/useDragSelect'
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
import FeedbackSharePopover from '@/components/feedback/FeedbackSharePopover.vue'
import FeedbackShareOverviewDialog from '@/components/feedback/FeedbackShareOverviewDialog.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()
const feedbackStore = useFeedbackStore()

// Permissions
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

const hasBoardMoreMenu = computed(
  () =>
    canSubmit.value ||
    canImport.value ||
    canExport.value ||
    canManageReleases.value ||
    canManageBoards.value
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

function canEditDraftFields(item: CustomerFeedbackItemDTO) {
  if (canReview.value) return true
  if (!canSubmit.value) return false
  return item.createdById === auth.user?.id && item.status === 'PENDING'
}

// Persistent UI Preferences
const RAIL_COLLAPSED_KEY = 'pm_fb_rail_collapsed'
const DENSITY_KEY = 'pm_fb_density'

const savedRailCollapsed = localStorage.getItem(RAIL_COLLAPSED_KEY)
const railCollapsed = ref(
  savedRailCollapsed !== null ? savedRailCollapsed === '1' : window.innerWidth < 1180
)
watch(railCollapsed, (v) => localStorage.setItem(RAIL_COLLAPSED_KEY, v ? '1' : '0'))

const density = ref<'compact' | 'comfortable'>(
  localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'
)
watch(density, (v) => localStorage.setItem(DENSITY_KEY, v))

// Boards & Mode State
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

// Overview mode: 'list' (triage table) vs 'boards' (customer overview cards)
const overviewViewMode = ref<'list' | 'boards'>('list')

// Single-board tab state ('items' vs 'releases') & section filter
const boardViewTab = ref<'items' | 'releases'>('items')
const selectedSectionId = ref<number | 'all'>('all')
const boardFacets = ref<{ modules: string[]; reporters: string[] }>({ modules: [], reporters: [] })

// Unified status quick-filter tab for BOTH overview list mode and single-board mode
type StatusTab =
  | 'pending'
  | 'unlinked_confirmed'
  | 'active'
  | 'completed'
  | 'released'
  | 'deferred'
  | 'rejected'
  | 'all'
const statusTab = ref<StatusTab>('pending')

// Filter popover & active dropdown row tracking
const filterPopoverOpen = ref(false)
const activeRowMenuId = ref<number | null>(null)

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
const isIndeterminate = computed(
  () => selectedIds.value.length > 0 && !allSelected.value
)

// On-demand inline quick-add bar (Single Board Mode)
const quickAddOpen = ref(false)
const quickAddContentRef = ref<HTMLInputElement | null>(null)
const quickAddAttachInputRef = ref<HTMLInputElement | null>(null)
const quickAdd = reactive({
  reporterName: '',
  moduleName: '',
  type: 'REQ' as FeedbackType,
  priority: 'P1' as WorkItemPriority,
  content: ''
})
const quickAddImages = ref<EmbeddedImage[]>([])
const quickAddAttachments = ref<EmbeddedAttachment[]>([])
const quickAddUploading = ref(false)
const quickAdding = ref(false)

function openQuickAdd() {
  if (!currentBoard.value) return
  if (boardViewTab.value !== 'items') boardViewTab.value = 'items'
  quickAddOpen.value = true
  void nextTick(() => {
    quickAddContentRef.value?.focus()
  })
}

function closeQuickAdd() {
  quickAddOpen.value = false
}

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
const shareOverviewVisible = ref(false)

const workItemDrawerVisible = ref(false)
const activeWorkItem = ref<WorkItemDTO | null>(null)

const currentBoard = computed(
  () => boards.value.find((b) => b.id === selectedBoardId.value) ?? null
)

const activeBoardsCount = computed(() => boards.value.filter((b) => !b.isArchived).length)
const sharedBoardCount = computed(
  () => boards.value.filter((b) => !b.isArchived && b.shareEnabled).length
)

const activeBoardStats = computed(() =>
  currentBoard.value ? currentBoard.value.stats : globalStats.value
)

// 4 harmonized macro progress segments (calm & scannable)
const macroProgressSegments = computed(() => {
  const s = activeBoardStats.value
  return [
    {
      key: 'done',
      label: '已闭环',
      count: s.released + s.completed,
      color: '#16a34a',
      statuses: ['RELEASED', 'COMPLETED'] as FeedbackStatus[]
    },
    {
      key: 'progress',
      label: '推进中',
      count: s.confirmed + s.scheduled + s.inProgress,
      color: '#2563eb',
      statuses: ['CONFIRMED', 'SCHEDULED', 'IN_PROGRESS'] as FeedbackStatus[]
    },
    {
      key: 'pending',
      label: '待确认',
      count: s.pending,
      color: '#f59e0b',
      statuses: ['PENDING'] as FeedbackStatus[]
    },
    {
      key: 'shelved',
      label: '搁置',
      count: s.deferred + s.rejected,
      color: '#cbd5e1',
      statuses: ['DEFERRED', 'REJECTED'] as FeedbackStatus[]
    }
  ].filter((seg) => seg.count > 0)
})

// Detailed 8-status breakdown shown on hover popover
const detailedStatusBreakdown = computed(() => {
  const s = activeBoardStats.value
  const counts: Record<FeedbackStatus, number> = {
    PENDING: s.pending,
    CONFIRMED: s.confirmed,
    SCHEDULED: s.scheduled,
    IN_PROGRESS: s.inProgress,
    COMPLETED: s.completed,
    RELEASED: s.released,
    DEFERRED: s.deferred,
    REJECTED: s.rejected
  }
  return FEEDBACK_STATUS_LIST.map((meta) => ({
    ...meta,
    count: counts[meta.value]
  })).filter((row) => row.count > 0)
})

const advancedFilterCount = computed(
  () =>
    (selectedBoardId.value === null ? filters.boardIds.length : 0) +
    filters.statuses.length +
    filters.types.length +
    filters.priorities.length +
    (filters.onlyUnlinked ? 1 : 0)
)

const hasActiveFilters = computed(
  () => Boolean(filters.keyword.trim()) || advancedFilterCount.value > 0
)

interface FilterChip {
  key: string
  label: string
  clear: () => void
}

const activeFilterChips = computed<FilterChip[]>(() => {
  const chips: FilterChip[] = []
  if (filters.keyword.trim()) {
    chips.push({
      key: 'kw',
      label: `关键词：${filters.keyword.trim()}`,
      clear: () => (filters.keyword = '')
    })
  }
  if (selectedBoardId.value === null) {
    for (const id of filters.boardIds) {
      const name = boards.value.find((b) => b.id === id)?.name ?? `#${id}`
      chips.push({
        key: `board-${id}`,
        label: `客户：${name}`,
        clear: () => (filters.boardIds = filters.boardIds.filter((v) => v !== id))
      })
    }
  }
  for (const st of filters.statuses) {
    chips.push({
      key: `st-${st}`,
      label: `状态：${getFeedbackStatusMeta(st).label}`,
      clear: () => (filters.statuses = filters.statuses.filter((v) => v !== st))
    })
  }
  for (const t of filters.types) {
    chips.push({
      key: `type-${t}`,
      label: `类型：${getFeedbackTypeMeta(t).label}`,
      clear: () => (filters.types = filters.types.filter((v) => v !== t))
    })
  }
  for (const p of filters.priorities) {
    chips.push({
      key: `pri-${p}`,
      label: `优先级：${getFeedbackPriorityMeta(p).label}`,
      clear: () => (filters.priorities = filters.priorities.filter((v) => v !== p))
    })
  }
  if (filters.onlyUnlinked) {
    chips.push({
      key: 'unlinked',
      label: '仅未转研发',
      clear: () => (filters.onlyUnlinked = false)
    })
  }
  return chips
})

interface StatusTabOption {
  key: StatusTab
  label: string
  count: number
  dotColor?: string
  warn?: boolean
}

const statusTabOptions = computed<StatusTabOption[]>(() => {
  const s = activeBoardStats.value
  return [
    { key: 'pending', label: '待确认', count: s.pending, dotColor: '#f59e0b', warn: true },
    { key: 'unlinked_confirmed', label: '待排期', count: s.confirmed, dotColor: '#2563eb' },
    { key: 'active', label: '处理中', count: s.scheduled + s.inProgress, dotColor: '#0284c7' },
    { key: 'completed', label: '待发版', count: s.completed, dotColor: '#0d9488' },
    { key: 'released', label: '已上线', count: s.released, dotColor: '#16a34a' },
    { key: 'deferred', label: '暂缓', count: s.deferred, dotColor: '#94a3b8' },
    { key: 'rejected', label: '不处理', count: s.rejected, dotColor: '#94a3b8' },
    { key: 'all', label: '全部', count: s.total }
  ]
})

const activeStatusTabLabel = computed(
  () => statusTabOptions.value.find((t) => t.key === statusTab.value)?.label ?? '全部'
)

function resolveStatusTabFilter(tab: StatusTab): {
  statuses: FeedbackStatus[]
  onlyUnlinked: boolean
} {
  switch (tab) {
    case 'pending':
      return { statuses: ['PENDING'], onlyUnlinked: false }
    case 'unlinked_confirmed':
      return { statuses: ['CONFIRMED'], onlyUnlinked: false }
    case 'active':
      return { statuses: ['SCHEDULED', 'IN_PROGRESS'], onlyUnlinked: false }
    case 'completed':
      return { statuses: ['COMPLETED'], onlyUnlinked: false }
    case 'released':
      return { statuses: ['RELEASED'], onlyUnlinked: false }
    case 'deferred':
      return { statuses: ['DEFERRED'], onlyUnlinked: false }
    case 'rejected':
      return { statuses: ['REJECTED'], onlyUnlinked: false }
    case 'all':
    default:
      return { statuses: [], onlyUnlinked: false }
  }
}

function matchStatusesToTab(statuses: FeedbackStatus[]): StatusTab | null {
  if (statuses.length === 1) {
    if (statuses[0] === 'PENDING') return 'pending'
    if (statuses[0] === 'CONFIRMED') return 'unlinked_confirmed'
    if (statuses[0] === 'COMPLETED') return 'completed'
    if (statuses[0] === 'RELEASED') return 'released'
    if (statuses[0] === 'DEFERRED') return 'deferred'
    if (statuses[0] === 'REJECTED') return 'rejected'
  }
  if (
    statuses.length === 2 &&
    statuses.includes('SCHEDULED') &&
    statuses.includes('IN_PROGRESS')
  ) {
    return 'active'
  }
  return null
}

function isSegmentActive(statuses: FeedbackStatus[]) {
  if (filters.statuses.length > 0) {
    return (
      filters.statuses.length === statuses.length &&
      statuses.every((s) => filters.statuses.includes(s))
    )
  }
  const matched = matchStatusesToTab(statuses)
  return matched !== null && statusTab.value === matched
}

function toggleSegment(statuses: FeedbackStatus[]) {
  if (!selectedBoardId.value) {
    overviewViewMode.value = 'list'
  } else if (boardViewTab.value !== 'items') {
    boardViewTab.value = 'items'
  }
  const matched = matchStatusesToTab(statuses)
  if (matched) {
    filters.statuses = []
    filters.onlyUnlinked = false
    statusTab.value = statusTab.value === matched ? 'all' : matched
    pagination.page = 1
    void loadItems()
    return
  }
  statusTab.value = 'all'
  filters.statuses = isSegmentActive(statuses) ? [] : [...statuses]
}

const currentYearPrefix = `${dayjs().format('YYYY')}-`
function formatShortDate(dateStr: string) {
  if (!dateStr) return ''
  return dateStr.startsWith(currentYearPrefix) ? dateStr.slice(5) : dateStr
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

    if (filters.statuses.length === 0) {
      const fromTab = resolveStatusTabFilter(statusTab.value)
      effectiveStatuses = fromTab.statuses
      if (fromTab.onlyUnlinked) effectiveOnlyUnlinked = true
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

    if (res.items.length === 0 && res.pagination.total > 0 && pagination.page > res.pagination.totalPages) {
      const nextPage = Math.max(1, res.pagination.totalPages)
      if (nextPage < pagination.page) {
        pagination.page = nextPage
        await loadItems()
        return
      }
    }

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
  cancelInlineEdit()
  closeRowPicker()
  selectedBoardId.value = boardId
  selectedSectionId.value = 'all'
  boardViewTab.value = 'items'
  statusTab.value = 'pending'
  quickAddOpen.value = false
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

function selectStatusTab(tab: StatusTab) {
  cancelInlineEdit()
  closeRowPicker()
  statusTab.value = tab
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

function clearAdvancedFilters() {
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

const VALID_STATUS_TABS: ReadonlySet<StatusTab> = new Set([
  'pending',
  'unlinked_confirmed',
  'active',
  'completed',
  'released',
  'deferred',
  'rejected',
  'all'
])

async function handleRouteQueryDeepLink() {
  const qBoardId = Number(route.query.boardId)
  const qFeedbackId = Number(route.query.feedbackId)
  const rawTab = Array.isArray(route.query.statusTab) ? route.query.statusTab[0] : route.query.statusTab
  const qStatusTab = typeof rawTab === 'string' && VALID_STATUS_TABS.has(rawTab as StatusTab) ? (rawTab as StatusTab) : null

  if (Number.isInteger(qBoardId) && qBoardId > 0 && boards.value.some((b) => b.id === qBoardId)) {
    selectedBoardId.value = qBoardId
    boardViewTab.value = 'items'
    selectedSectionId.value = 'all'
    statusTab.value =
      qStatusTab ?? (Number.isInteger(qFeedbackId) && qFeedbackId > 0 ? 'all' : 'pending')
    await Promise.all([loadBoardFacets(qBoardId), loadReleases(qBoardId), loadItems()])
    if (Number.isInteger(qFeedbackId) && qFeedbackId > 0) {
      const found = items.value.find((i) => i.id === qFeedbackId)
      if (found) {
        activeFeedback.value = found
        drawerVisible.value = true
      }
    }
    void router.replace({ query: {} })
  } else if (qStatusTab) {
    statusTab.value = qStatusTab
    await loadItems()
    void router.replace({ query: {} })
  }
}

onMounted(async () => {
  window.addEventListener('mousedown', handlePickerOutsideMousedown)
  window.addEventListener('keydown', handlePickerKeydown)
  if (!workspace.loaded) await workspace.refreshAll()
  await loadBoards()
  if (route.query.boardId || route.query.statusTab) {
    await handleRouteQueryDeepLink()
  } else {
    await loadItems()
  }
})

onBeforeUnmount(() => {
  inlineUploadGuard.close()
  if (filterTimer) clearTimeout(filterTimer)
  window.removeEventListener('mousedown', handlePickerOutsideMousedown)
  window.removeEventListener('keydown', handlePickerKeydown)
})

// Board dialogs & commands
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

function handleBoardHeaderCommand(cmd: string) {
  if (!currentBoard.value) return
  if (cmd === 'paste') pasteVisible.value = true
  else if (cmd === 'import') importVisible.value = true
  else if (cmd === 'export-customer') void handleExport('customer')
  else if (cmd === 'export-internal') void handleExport('internal')
  else if (cmd === 'release') openCreateRelease()
  else if (cmd === 'sections') openEditBoard(currentBoard.value, 'sections')
  else if (cmd === 'settings') openEditBoard(currentBoard.value, 'basic')
}

function handleBoardShareUpdated(updated: CustomerFeedbackBoardDTO) {
  const idx = boards.value.findIndex((b) => b.id === updated.id)
  if (idx >= 0) {
    boards.value[idx] = {
      ...boards.value[idx],
      shareEnabled: updated.shareEnabled,
      shareToken: updated.shareToken,
      sharePasscode: updated.sharePasscode,
      hasSharePasscode: updated.hasSharePasscode,
      allowPublicSubmit: updated.allowPublicSubmit,
      updatedAt: updated.updatedAt
    }
  }
}

async function handleBoardSaved(boardId?: number) {
  await loadBoards()
  if (boardId && !selectedBoardId.value && !boardDialogTarget.value) {
    selectBoard(boardId)
  } else if (selectedBoardId.value) {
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
async function uploadQuickAddFiles(files: File[]) {
  if (files.length === 0) return
  const imageFiles: File[] = []
  const docFiles: File[] = []
  const rejectedNames: string[] = []
  const oversizedNames: string[] = []

  for (const file of files) {
    if (file.type.startsWith('image/')) {
      imageFiles.push(file)
    } else if (!isAllowedAttachmentFile(file.name)) {
      rejectedNames.push(file.name || '未知文件')
    } else if (file.size > MAX_ATTACHMENT_BYTES) {
      oversizedNames.push(file.name)
    } else {
      docFiles.push(file)
    }
  }

  if (rejectedNames.length > 0) {
    ElMessage.warning(
      `不支持的文件类型（${rejectedNames.slice(0, 2).join('、')}），支持截图及 Word/PDF/MD/TXT/Excel/PPT/ZIP`
    )
  }
  if (oversizedNames.length > 0) {
    ElMessage.warning(`以下附件超过 20MB 上限：${oversizedNames.slice(0, 2).join('、')}`)
  }
  if (imageFiles.length === 0 && docFiles.length === 0) return

  quickAddUploading.value = true
  let imgOk = 0
  let fileOk = 0
  try {
    for (const file of imageFiles) {
      try {
        const uploaded = await storageApi.uploadImage(file)
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        quickAddImages.value = [...quickAddImages.value, { alt, url: uploaded.url }]
        imgOk++
      } catch {
        // interceptor shows toast
      }
    }
    for (const file of docFiles) {
      try {
        const uploaded = await storageApi.uploadFile(file)
        quickAddAttachments.value = [
          ...quickAddAttachments.value,
          {
            name: uploaded.name || file.name,
            url: uploaded.url,
            ext: uploaded.ext || extractFileExt(uploaded.name || file.name),
            size: uploaded.size || file.size
          }
        ]
        fileOk++
      } catch {
        // interceptor shows toast
      }
    }
    if (imgOk > 0 && fileOk > 0) {
      ElMessage.success(`已上传 ${imgOk} 张截图、${fileOk} 个附件`)
    } else if (imgOk > 0) {
      ElMessage.success(imgOk > 1 ? `已上传 ${imgOk} 张截图` : '截图已上传')
    } else if (fileOk > 0) {
      ElMessage.success(fileOk > 1 ? `已上传 ${fileOk} 个附件` : '附件已上传')
    }
  } finally {
    quickAddUploading.value = false
  }
}

function handleQuickAddPaste(event: ClipboardEvent) {
  const clipItems = event.clipboardData?.items
  if (!clipItems) return
  const files: File[] = []
  for (const clipItem of Array.from(clipItems)) {
    if (clipItem.kind === 'file') {
      const f = clipItem.getAsFile()
      if (f && (f.type.startsWith('image/') || isAllowedAttachmentFile(f.name))) {
        files.push(f)
      }
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadQuickAddFiles(files)
  }
}

function handleQuickAddFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadQuickAddFiles(files)
  }
}

function removeQuickAddImage(idx: number) {
  quickAddImages.value = quickAddImages.value.filter((_, i) => i !== idx)
}

function removeQuickAddAttachment(idx: number) {
  quickAddAttachments.value = quickAddAttachments.value.filter((_, i) => i !== idx)
}

async function handleQuickAdd() {
  if (!selectedBoardId.value) return
  const composedContent = composeRichContent(
    quickAdd.content,
    quickAddImages.value,
    quickAddAttachments.value
  )
  if (!composedContent) {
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
      content: composedContent,
      reportedAt: dayjs().format('YYYY-MM-DD')
    })
    quickAdd.content = ''
    quickAddImages.value = []
    quickAddAttachments.value = []
    ElMessage.success('已新增客户反馈')
    await Promise.all([loadItems(), loadBoards(), loadBoardFacets(selectedBoardId.value)])
    void nextTick(() => quickAddContentRef.value?.focus())
  } finally {
    quickAdding.value = false
  }
}

function getInternalNoteAttachmentCount(note: string | null | undefined): number {
  if (!note) return 0
  return parseRichContent(note).attachments.length
}

// Inline single item update
async function quickPatchItem(
  item: CustomerFeedbackItemDTO,
  patch: UpdateFeedbackItemPayload,
  toast?: string
) {
  const updated = await feedbackApi.updateItem(item.id, patch)
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) items.value[idx] = updated
  if (activeFeedback.value?.id === updated.id) activeFeedback.value = updated
  if (toast) ElMessage.success(toast)
  void loadBoards()
}

// ==================== Inline Cell Editing (Single-Click Edit) ====================
type InlineEditableField = 'content' | 'moduleName' | 'reporterName' | 'customerReply' | 'internalNote'

const editingCell = ref<{ id: number; field: InlineEditableField } | null>(null)
const editingValue = ref('')
const editingImages = ref<EmbeddedImage[]>([])
const editingAttachments = ref<EmbeddedAttachment[]>([])
const inlineUploading = ref(false)
const inlineDragOver = ref(false)
const suppressInlineBlur = ref(false)
const inlineUploadGuard = new InlineUploadSessionGuard<InlineEditableField>()
const inlineEditorRef = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const inlineFileInputRef = ref<HTMLInputElement | null>(null)
const inlineAttachmentInputRef = ref<HTMLInputElement | null>(null)

function isRichInlineField(field: InlineEditableField): boolean {
  return field === 'content' || field === 'customerReply' || field === 'internalNote'
}

function isEditingCell(id: number, field: InlineEditableField): boolean {
  return editingCell.value?.id === id && editingCell.value?.field === field
}

function canInlineEditField(item: CustomerFeedbackItemDTO, field: InlineEditableField): boolean {
  if (field === 'customerReply') return canReview.value
  if (field === 'internalNote') return canSubmit.value
  return canEditDraftFields(item)
}

function getBoardSections(boardId: number) {
  return boards.value.find((b) => b.id === boardId)?.sections ?? []
}

async function startInlineEdit(item: CustomerFeedbackItemDTO, field: InlineEditableField) {
  if (!canInlineEditField(item, field)) return
  if (window.getSelection()?.toString().trim()) return
  if (isEditingCell(item.id, field)) return
  closeRowPicker()

  inlineUploadGuard.open(item.id, field)
  editingCell.value = { id: item.id, field }
  inlineUploading.value = false
  inlineDragOver.value = false
  suppressInlineBlur.value = false
  const rawVal = (item[field] ?? '') as string
  if (isRichInlineField(field)) {
    const parsed = parseRichContent(rawVal)
    editingValue.value = parsed.text
    editingImages.value = [...parsed.images]
    editingAttachments.value = [...parsed.attachments]
  } else {
    editingValue.value = rawVal
    editingImages.value = []
    editingAttachments.value = []
  }

  await nextTick()
  const el = Array.isArray(inlineEditorRef.value) ? inlineEditorRef.value[0] : inlineEditorRef.value
  el?.focus()
  if (el && 'select' in el && (field === 'moduleName' || field === 'reporterName')) {
    el.select()
  }
}

function cancelInlineEdit() {
  inlineUploadGuard.close()
  editingCell.value = null
  editingValue.value = ''
  editingImages.value = []
  editingAttachments.value = []
  inlineUploading.value = false
  inlineDragOver.value = false
  suppressInlineBlur.value = false
}

function handleInlineBlur(item: CustomerFeedbackItemDTO, field: InlineEditableField) {
  if (suppressInlineBlur.value || inlineUploading.value) return
  void commitInlineEdit(item, field)
}

function triggerInlineInput(inputEl: HTMLInputElement | null) {
  const sessionCtx = inlineUploadGuard.getActive()
  if (!sessionCtx) return
  suppressInlineBlur.value = true
  inputEl?.click()
  const restore = () => {
    window.removeEventListener('focus', restore)
    setTimeout(() => {
      if (inlineUploadGuard.isCurrent(sessionCtx) && !inlineUploadGuard.isUploading()) {
        suppressInlineBlur.value = false
        const el = Array.isArray(inlineEditorRef.value) ? inlineEditorRef.value[0] : inlineEditorRef.value
        el?.focus()
      }
    }, 250)
  }
  window.addEventListener('focus', restore)
}

function triggerInlineImageUpload() {
  triggerInlineInput(inlineFileInputRef.value)
}

function triggerInlineAttachmentUpload() {
  triggerInlineInput(inlineAttachmentInputRef.value)
}

async function uploadInlineFiles(files: File[]) {
  if (files.length === 0) return

  const imageFiles: File[] = []
  const docFiles: File[] = []
  const rejectedNames: string[] = []
  const oversizedNames: string[] = []

  for (const file of files) {
    if (file.type.startsWith('image/')) {
      imageFiles.push(file)
    } else if (!isAllowedAttachmentFile(file.name)) {
      rejectedNames.push(file.name || '未知文件')
    } else if (file.size > MAX_ATTACHMENT_BYTES) {
      oversizedNames.push(file.name)
    } else {
      docFiles.push(file)
    }
  }

  if (rejectedNames.length > 0) {
    ElMessage.warning(
      `不支持的文件类型（${rejectedNames.slice(0, 2).join('、')}），支持截图及 Word/PDF/MD/TXT/Excel/PPT/ZIP`
    )
  }
  if (oversizedNames.length > 0) {
    ElMessage.warning(`以下附件超过 20MB 上限：${oversizedNames.slice(0, 2).join('、')}`)
  }
  if (imageFiles.length === 0 && docFiles.length === 0) {
    suppressInlineBlur.value = false
    return
  }

  const uploadCtx = inlineUploadGuard.beginUpload()
  if (!uploadCtx) {
    suppressInlineBlur.value = false
    return
  }

  inlineUploading.value = true
  suppressInlineBlur.value = true
  let imgOk = 0
  let fileOk = 0
  const uploadScope = uploadCtx.field === 'internalNote' ? { scope: 'internal' as const } : undefined
  try {
    for (const file of imageFiles) {
      if (!inlineUploadGuard.isCurrent(uploadCtx)) break
      try {
        const uploaded = await storageApi.uploadImage(file, uploadScope)
        if (!inlineUploadGuard.isCurrent(uploadCtx)) break
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        editingImages.value = [...editingImages.value, { alt, url: uploaded.url }]
        imgOk++
      } catch {
        // axios interceptor shows error toast
      }
    }
    for (const file of docFiles) {
      if (!inlineUploadGuard.isCurrent(uploadCtx)) break
      try {
        const uploaded = await storageApi.uploadFile(file, uploadScope)
        if (!inlineUploadGuard.isCurrent(uploadCtx)) break
        editingAttachments.value = [
          ...editingAttachments.value,
          {
            name: uploaded.name || file.name,
            url: uploaded.url,
            ext: uploaded.ext || extractFileExt(uploaded.name || file.name),
            size: uploaded.size || file.size
          }
        ]
        fileOk++
      } catch {
        // axios interceptor shows error toast
      }
    }
    if (inlineUploadGuard.isCurrent(uploadCtx)) {
      if (imgOk > 0 && fileOk > 0) {
        ElMessage.success(`已上传 ${imgOk} 张截图、${fileOk} 个附件`)
      } else if (imgOk > 0) {
        ElMessage.success(imgOk > 1 ? `已上传 ${imgOk} 张截图` : '截图已上传')
      } else if (fileOk > 0) {
        ElMessage.success(fileOk > 1 ? `已上传 ${fileOk} 个附件` : '附件已上传')
      }
    }
  } finally {
    const { stillCurrent, remaining } = inlineUploadGuard.endUpload(uploadCtx)
    if (stillCurrent && remaining === 0) {
      inlineUploading.value = false
      suppressInlineBlur.value = false
      await nextTick()
      if (inlineUploadGuard.isCurrent(uploadCtx)) {
        const el = Array.isArray(inlineEditorRef.value) ? inlineEditorRef.value[0] : inlineEditorRef.value
        el?.focus()
      }
    }
  }
}

function handleInlinePaste(event: ClipboardEvent) {
  const clipItems = event.clipboardData?.items
  if (!clipItems) return
  const files: File[] = []
  for (const clipItem of Array.from(clipItems)) {
    if (clipItem.kind === 'file') {
      const f = clipItem.getAsFile()
      if (f && (f.type.startsWith('image/') || isAllowedAttachmentFile(f.name))) {
        files.push(f)
      }
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadInlineFiles(files)
  }
}

function handleInlineDrop(event: DragEvent) {
  inlineDragOver.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (files.length > 0) {
    void uploadInlineFiles(files)
  }
}

function handleInlineFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadInlineFiles(files)
  } else {
    suppressInlineBlur.value = false
  }
}

function removeInlineImage(idx: number) {
  editingImages.value = editingImages.value.filter((_, i) => i !== idx)
}

function removeInlineAttachment(idx: number) {
  editingAttachments.value = editingAttachments.value.filter((_, i) => i !== idx)
}

function onInlineSingleLineEnter(
  event: KeyboardEvent,
  item: CustomerFeedbackItemDTO,
  field: 'moduleName' | 'reporterName'
) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void commitInlineEdit(item, field)
}

async function commitInlineEdit(item: CustomerFeedbackItemDTO, field: InlineEditableField) {
  if (!isEditingCell(item.id, field)) return
  if (inlineUploading.value || inlineUploadGuard.isUploading()) {
    ElMessage.warning('附件仍在上传中，请稍候完成后再保存')
    return
  }
  const nextVal = isRichInlineField(field)
    ? composeRichContent(editingValue.value, editingImages.value, editingAttachments.value)
    : editingValue.value.trim()
  const prevVal = ((item[field] ?? '') as string).trim()
  cancelInlineEdit()

  if (field === 'content' && !nextVal) {
    ElMessage.warning('反馈内容不能为空')
    return
  }
  if (nextVal === prevVal) return

  const patch: UpdateFeedbackItemPayload =
    field === 'customerReply' || field === 'internalNote'
      ? { [field]: nextVal || null }
      : { [field]: nextVal }

  await quickPatchItem(item, patch)
  if ((field === 'moduleName' || field === 'reporterName') && selectedBoardId.value) {
    void loadBoardFacets(selectedBoardId.value)
  }
}

async function handleChangeSection(item: CustomerFeedbackItemDTO, sectionId: number | null) {
  if ((item.sectionId ?? null) === sectionId) return
  await quickPatchItem(item, { sectionId })
}

// ==================== Single Shared Floating Row Menu (Zero per-row el-dropdowns!) ====================
type RowPickerField = 'section' | 'priority' | 'type' | 'status' | 'more'

const activePicker = ref<{
  item: CustomerFeedbackItemDTO
  field: RowPickerField
  top: number
  left: number
} | null>(null)

function closeRowPicker() {
  activePicker.value = null
  activeRowMenuId.value = null
}

function openRowPicker(
  event: MouseEvent,
  item: CustomerFeedbackItemDTO,
  field: RowPickerField,
  alignRight = false
) {
  if (activePicker.value?.item.id === item.id && activePicker.value.field === field) {
    closeRowPicker()
    return
  }
  const trigger = event.currentTarget as HTMLElement | null
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  const estWidth = field === 'more' ? 178 : field === 'section' ? 188 : 152
  const estHeight = field === 'status' ? 276 : field === 'more' ? 216 : 168
  const rawLeft = alignRight ? rect.right - estWidth : rect.left
  const left = Math.max(8, Math.min(rawLeft, window.innerWidth - estWidth - 8))
  const fitsBelow = rect.bottom + 4 + estHeight <= window.innerHeight - 8
  const top = fitsBelow
    ? rect.bottom + 4
    : Math.max(8, rect.top - estHeight - 4)

  activePicker.value = { item, field, top, left }
  activeRowMenuId.value = field === 'more' ? item.id : null
}

function handlePickerOutsideMousedown(event: MouseEvent) {
  if (!activePicker.value) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('.fb-float-menu') || target?.closest('[data-picker-trigger]')) return
  closeRowPicker()
}

function handlePickerKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && activePicker.value) {
    closeRowPicker()
  }
}

function pickSection(sectionId: number | null) {
  const item = activePicker.value?.item
  closeRowPicker()
  if (item) void handleChangeSection(item, sectionId)
}

function pickPriority(priority: WorkItemPriority) {
  const item = activePicker.value?.item
  closeRowPicker()
  if (item && item.priority !== priority) void quickPatchItem(item, { priority })
}

function pickType(type: FeedbackType) {
  const item = activePicker.value?.item
  closeRowPicker()
  if (item && item.type !== type) void quickPatchItem(item, { type })
}

function pickStatus(status: FeedbackStatus) {
  const item = activePicker.value?.item
  closeRowPicker()
  if (item && item.status !== status) {
    void quickPatchItem(item, { status }, `状态已切为「${getFeedbackStatusMeta(status).label}」`)
  }
}

function pickRowMoreCommand(cmd: string) {
  const item = activePicker.value?.item
  closeRowPicker()
  if (item) handleRowMoreCommand(item, cmd)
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

function handleRowMoreCommand(item: CustomerFeedbackItemDTO, cmd: string) {
  if (cmd === 'confirm') {
    void quickPatchItem(item, { status: 'CONFIRMED' }, `已确认 ${item.displayCode}`)
  } else if (cmd === 'convert') {
    openConvertModal(item, 'create')
  } else if (cmd === 'link') {
    openConvertModal(item, 'link')
  } else if (cmd === 'defer') {
    void quickPatchItem(item, { status: 'DEFERRED' }, `已将 ${item.displayCode} 移入暂缓池`)
  } else if (cmd === 'reject') {
    void promptQuickReject(item)
  } else if (cmd === 'delete') {
    void handleDeleteItem(item)
  } else if (cmd === 'detail') {
    openFeedbackDrawer(item)
  }
}

function hasRowMoreMenu(item: CustomerFeedbackItemDTO): boolean {
  return (
    canConvert.value ||
    (canReview.value && item.status !== 'RELEASED') ||
    canDeleteRowItem(item)
  )
}

// Selection & Bulk Actions (supports click-drag up/down & Shift range select)
const dragSelect = useDragSelect<number>({
  selectedIds,
  getOrderedIds: () => items.value.map((i) => i.id)
})

function toggleSelectAll() {
  dragSelect.resetAnchor()
  selectedIds.value = allSelected.value ? [] : items.value.map((i) => i.id)
}

const batchLoading = ref(false)
const selectedItems = computed(() => items.value.filter((i) => selectedSet.value.has(i.id)))
const uniformSelectedStatus = computed<FeedbackStatus | null>(() => {
  if (selectedItems.value.length === 0) return null
  const first = selectedItems.value[0].status
  return selectedItems.value.every((i) => i.status === first) ? first : null
})

function handleBatchStatusCommand(status: FeedbackStatus) {
  void batchSetStatus(status)
}

async function batchSetStatus(status: FeedbackStatus) {
  if (selectedIds.value.length === 0 || batchLoading.value) return
  const label = getFeedbackStatusMeta(status).label
  if (uniformSelectedStatus.value === status) {
    ElMessage.info(`所选反馈均已处于「${label}」状态`)
    return
  }

  const ids = [...selectedIds.value]
  batchLoading.value = true
  try {
    const res = await feedbackApi.batchUpdateItems(ids, { status })
    const changed = res.updatedCount ?? ids.length
    if (changed === 0) {
      ElMessage.info(`所选反馈均已处于「${label}」状态`)
    } else if (changed < ids.length) {
      ElMessage.success(
        `已将 ${changed} 条反馈状态修改为「${label}」（${ids.length - changed} 条原本已是该状态）`
      )
    } else {
      ElMessage.success(`已将 ${changed} 条反馈状态修改为「${label}」`)
    }
    await Promise.all([loadItems(), loadBoards()])
  } finally {
    batchLoading.value = false
  }
}

async function batchDelete() {
  if (selectedIds.value.length === 0 || batchLoading.value) return
  const ids = [...selectedIds.value]
  try {
    await ElMessageBox.confirm(
      `确定永久删除选中的 ${ids.length} 条客户反馈吗？`,
      '批量删除',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch {
    return
  }
  batchLoading.value = true
  try {
    const res = await feedbackApi.batchDeleteItems(ids)
    ElMessage.success(`已删除 ${res.deletedCount} 条反馈`)
    await Promise.all([loadItems(), loadBoards()])
  } finally {
    batchLoading.value = false
  }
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
  await Promise.all([loadItems(), loadBoards()])
}

async function handleWorkItemReturnedToFeedback() {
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
    <!-- Left Customer Board Rail (Collapsible) -->
    <aside v-show="!railCollapsed" class="fb-rail">
      <div class="rail-head">
        <span class="rail-title">客户反馈本</span>
        <div class="flex items-center gap-0.5">
          <button
            type="button"
            class="rail-icon-btn"
            title="刷新"
            @click="loadBoards(); loadItems()"
          >
            <el-icon :size="13"><Refresh /></el-icon>
          </button>
          <button
            type="button"
            class="rail-icon-btn"
            title="收起侧栏以扩展表格视野"
            @click="railCollapsed = true"
          >
            <el-icon :size="14"><Fold /></el-icon>
          </button>
        </div>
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
          :class="{
            'is-active': selectedBoardId === b.id,
            'is-archived': b.isArchived,
            'has-actions': hasRailBoardActions,
            'has-share-action': canManageShare
          }"
          @click="selectBoard(b.id)"
        >
          <span class="pm-pill-dot shrink-0" :style="{ background: b.color }" />
          <div class="rail-item-meta">
            <span class="rail-item-name">{{ b.name }}</span>
            <button
              v-if="b.shareEnabled"
              type="button"
              class="rail-share-ico"
              title="已开启对外分享 · 点击一键复制链接"
              @click.stop="copyBoardShareUrl(b)"
            >
              <el-icon :size="11"><Share /></el-icon>
            </button>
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
              v-if="canManageShare"
              type="button"
              class="rail-gear"
              :class="b.shareEnabled ? 'is-share-on' : 'is-share'"
              :title="b.shareEnabled ? '对外分享设置（已开启）' : '对外分享设置'"
              @click.stop="openEditBoard(b, 'share')"
            >
              <el-icon :size="12"><Share /></el-icon>
            </button>
            <button
              v-if="canManageBoards"
              type="button"
              class="rail-gear"
              title="产线设置"
              @click.stop="openEditBoard(b, 'basic')"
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
        <el-button
          v-if="canManageBoards"
          size="small"
          plain
          :icon="Plus"
          class="w-full"
          @click="openCreateBoard"
        >
          新建客户反馈本
        </el-button>
        <label v-if="canViewArchivedBoards" class="rail-archive-toggle">
          <input v-model="includeArchived" type="checkbox" />
          <span>显示已归档反馈本</span>
        </label>
      </div>
    </aside>

    <!-- Right Main Workspace -->
    <div class="fb-main">
      <!-- Minimal Header (Layer 1) -->
      <header class="fb-header">
        <div class="fb-header-row">
          <div class="fb-title-group">
            <el-tooltip v-if="railCollapsed" content="展开客户反馈本列表" placement="bottom" :show-after="150">
              <button type="button" class="rail-expand-btn" @click="railCollapsed = false">
                <el-icon :size="15"><Expand /></el-icon>
              </button>
            </el-tooltip>

            <template v-if="currentBoard">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: currentBoard.color }" />
              <h1 class="fb-title">{{ currentBoard.name }}</h1>
              <span class="code-tag font-mono-code">{{ currentBoard.code }}</span>
              <span v-if="currentBoard.isArchived" class="meta-text-tag is-warn">已归档</span>
              <span v-if="currentBoard.defaultProject" class="meta-subtle-text">
                {{ currentBoard.defaultProject.name }}
              </span>
              <button
                v-if="currentBoard.shareEnabled"
                type="button"
                class="meta-share-pill"
                title="点击复制客户分享链接"
                @click="copyBoardShareUrl(currentBoard)"
              >
                <el-icon :size="11"><Share /></el-icon>
                <span>共享中{{ currentBoard.allowPublicSubmit ? ' · 可提单' : '' }}</span>
              </button>
              <a
                v-if="currentBoard.externalDocUrl"
                :href="currentBoard.externalDocUrl"
                target="_blank"
                rel="noopener"
                class="meta-doc-link"
                title="打开关联的原始在线文档"
              >
                原文档 <el-icon :size="11"><TopRight /></el-icon>
              </a>
            </template>

            <template v-else>
              <h1 class="fb-title">客户反馈</h1>
              <div class="segmented-switch" role="tablist" aria-label="总览视图切换">
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': overviewViewMode === 'list' }"
                  @click="overviewViewMode = 'list'"
                >
                  <el-icon :size="13"><List /></el-icon>
                  <span>分拣列表</span>
                </button>
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': overviewViewMode === 'boards' }"
                  @click="overviewViewMode = 'boards'"
                >
                  <el-icon :size="13"><Grid /></el-icon>
                  <span>客户概览</span>
                  <span class="seg-count font-mono-code">{{ boards.length }}</span>
                </button>
              </div>
            </template>
          </div>

          <!-- Right Actions (1 Primary CTA + View Segmented + Overflow Menu) -->
          <div class="fb-header-actions">
            <template v-if="currentBoard">
              <div class="segmented-switch" role="tablist" aria-label="产线视图切换">
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': boardViewTab === 'items' }"
                  @click="boardViewTab = 'items'"
                >
                  <el-icon :size="13"><List /></el-icon>
                  <span>反馈清单</span>
                </button>
                <button
                  type="button"
                  class="seg-opt"
                  :class="{ 'is-active': boardViewTab === 'releases' }"
                  @click="boardViewTab = 'releases'; loadReleases(currentBoard.id)"
                >
                  <el-icon :size="13"><Tickets /></el-icon>
                  <span>版本发布</span>
                  <span v-if="currentBoard.releaseCount > 0" class="seg-count font-mono-code">
                    {{ currentBoard.releaseCount }}
                  </span>
                </button>
              </div>

              <FeedbackSharePopover
                v-if="canManageShare || currentBoard.shareEnabled"
                :board="currentBoard"
                @updated="handleBoardShareUpdated"
              />

              <el-button
                v-if="boardViewTab === 'items' && canSubmit"
                size="small"
                type="primary"
                :icon="Plus"
                @click="quickAddOpen ? closeQuickAdd() : openQuickAdd()"
              >
                {{ quickAddOpen ? '收起录入' : '登记反馈' }}
              </el-button>
              <el-button
                v-else-if="boardViewTab === 'releases' && canManageReleases"
                size="small"
                type="primary"
                :icon="Promotion"
                @click="openCreateRelease"
              >
                发布版本
              </el-button>

              <el-dropdown
                v-if="hasBoardMoreMenu"
                trigger="click"
                placement="bottom-end"
                @command="handleBoardHeaderCommand"
              >
                <el-button size="small" :icon="MoreFilled" title="更多操作" />
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="canSubmit" command="paste" :icon="DocumentCopy">
                      粘贴批量建行
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canImport" command="import" :icon="Upload">
                      腾讯文档 / Excel 导入同步
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canExport" command="export-customer" :icon="Download" :divided="canSubmit || canImport">
                      导出客户同步版 (.xlsx)
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canExport && canExportInternal" command="export-internal" :icon="Download">
                      导出内部完整版 (.xlsx)
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="canManageReleases"
                      command="release"
                      :icon="Promotion"
                      :divided="canSubmit || canImport || canExport"
                    >
                      发布新版本记录
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="canManageBoards"
                      command="sections"
                      :icon="Tickets"
                      :divided="!canManageReleases && (canSubmit || canImport || canExport)"
                    >
                      管理业务专题
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManageBoards" command="settings" :icon="Setting">
                      产线设置 / 归档 / 删除
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>

            <template v-else>
              <button
                v-if="activeBoardsCount > 0 && (canManageShare || sharedBoardCount > 0)"
                type="button"
                class="overview-share-btn"
                :class="{ 'is-active': sharedBoardCount > 0 }"
                title="集中管理各客户产线对外分享开关与链接"
                @click="shareOverviewVisible = true"
              >
                <el-icon :size="13"><Share /></el-icon>
                <span>对外分享</span>
                <span class="overview-share-count font-mono-code">
                  {{ sharedBoardCount }}/{{ activeBoardsCount }}
                </span>
              </button>
              <el-button v-if="canImport" size="small" plain :icon="Link" @click="tencentBatchVisible = true">
                腾讯文档导入
              </el-button>
              <el-button v-if="canManageBoards" size="small" type="primary" :icon="Plus" @click="openCreateBoard">
                新建客户本
              </el-button>
            </template>
          </div>
        </div>

        <!-- Subtle 4-Segment Micro Progress Strip (Hover reveals exact 8-state breakdown) -->
        <div class="fb-micro-strip">
          <el-popover placement="bottom-start" :width="260" trigger="hover" :show-after="120">
            <template #reference>
              <div class="micro-bar-wrap">
                <div class="micro-bar">
                  <button
                    v-for="seg in macroProgressSegments"
                    :key="seg.key"
                    type="button"
                    class="micro-seg"
                    :class="{ 'is-active': isSegmentActive(seg.statuses) }"
                    :style="{ flexGrow: seg.count, background: seg.color }"
                    @click="toggleSegment(seg.statuses)"
                  />
                </div>
              </div>
            </template>
            <div class="space-y-2">
              <div class="flex items-center justify-between text-xs font-semibold text-slate-700 pb-1 border-b border-slate-100">
                <span>状态分布明细（点击可筛选）</span>
                <span class="font-mono-code text-slate-500">共 {{ activeBoardStats.total }}</span>
              </div>
              <div v-if="detailedStatusBreakdown.length === 0" class="text-xs text-slate-400 py-1">
                暂无反馈记录
              </div>
              <div v-else class="grid grid-cols-2 gap-1.5">
                <button
                  v-for="row in detailedStatusBreakdown"
                  :key="row.value"
                  type="button"
                  class="breakdown-btn"
                  :class="{ 'is-active': isSegmentActive([row.value]) }"
                  @click="toggleSegment([row.value])"
                >
                  <span class="pm-pill-dot" :style="{ background: row.dotColor }" />
                  <span class="flex-1 text-left">{{ row.label }}</span>
                  <b class="font-mono-code">{{ row.count }}</b>
                </button>
              </div>
            </div>
          </el-popover>

          <div class="micro-metrics">
            <span>总计 <b class="font-mono-code text-slate-800">{{ activeBoardStats.total }}</b></span>
            <span class="metric-sep">·</span>
            <button
              type="button"
              class="metric-link"
              :class="{ 'is-warn': activeBoardStats.pending > 0 }"
              @click="toggleSegment(['PENDING'])"
            >
              待确认 <b class="font-mono-code">{{ activeBoardStats.pending }}</b>
            </button>
            <span class="metric-sep">·</span>
            <span>推进中 <b class="font-mono-code text-slate-700">{{ activeBoardStats.confirmed + activeBoardStats.scheduled + activeBoardStats.inProgress }}</b></span>
            <span class="metric-sep">·</span>
            <span>解决率 <b class="font-mono-code text-emerald-700">{{ activeBoardStats.resolutionRate }}%</b></span>
          </div>
        </div>
      </header>

      <!-- VIEW 1: Overview Customer Health Cards Grid -->
      <div v-if="!currentBoard && overviewViewMode === 'boards'" class="fb-body">
        <div v-if="loadingBoards && boards.length === 0" class="p-6">
          <el-skeleton :rows="6" animated />
        </div>
        <div v-else-if="boards.length === 0" class="pm-card p-12 text-center space-y-3">
          <div class="text-sm font-semibold text-slate-700">暂无客户反馈本</div>
          <p class="text-xs text-slate-400 m-0">可直接粘贴腾讯文档链接一键智能建本导入，或手动创建客户产线反馈本。</p>
          <div class="flex items-center justify-center gap-2 pt-1">
            <el-button v-if="canImport && canManageBoards" size="small" type="primary" :icon="Link" @click="tencentBatchVisible = true">
              腾讯文档一键导入
            </el-button>
            <el-button v-if="canManageBoards" size="small" plain :icon="Plus" @click="openCreateBoard">
              新建客户反馈本
            </el-button>
          </div>
        </div>
        <div v-else class="flex-1 overflow-y-auto pr-1">
          <div class="health-grid">
            <div
              v-for="b in boards"
              :key="b.id"
              class="health-card"
              :class="{ 'is-archived': b.isArchived }"
              @click="selectBoard(b.id)"
            >
              <div class="flex items-center justify-between gap-2 mb-3">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ background: b.color }" />
                  <span class="text-sm font-bold text-slate-800 truncate">{{ b.name }}</span>
                  <span class="text-[11px] font-mono-code text-slate-400">{{ b.code }}</span>
                </div>
                <div class="flex items-center gap-1 shrink-0" @click.stop>
                  <template v-if="b.shareEnabled">
                    <button
                      type="button"
                      class="card-share-chip"
                      :title="b.sharePasscode ? '一键复制分享链接与访问码' : '一键复制对外分享链接'"
                      @click="copyBoardShareUrl(b)"
                    >
                      <el-icon :size="11"><CopyDocument /></el-icon>
                      <span>复制链接</span>
                    </button>
                    <button
                      v-if="canManageShare"
                      type="button"
                      class="card-share-btn"
                      title="管理对外分享设置"
                      @click="openEditBoard(b, 'share')"
                    >
                      <el-icon :size="12"><Share /></el-icon>
                    </button>
                  </template>
                  <button
                    v-else-if="canManageShare"
                    type="button"
                    class="card-share-setup"
                    title="开启对外分享"
                    @click="openEditBoard(b, 'share')"
                  >
                    <el-icon :size="11"><Share /></el-icon>
                    <span>对外分享</span>
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-4 gap-2 text-center mb-3">
                <div class="hc-metric">
                  <div class="hc-val font-mono-code" :class="b.stats.pending > 0 ? 'text-amber-600' : 'text-slate-400'">
                    {{ b.stats.pending }}
                  </div>
                  <div class="hc-lbl">待确认</div>
                </div>
                <div class="hc-metric">
                  <div class="hc-val font-mono-code" :class="b.stats.confirmed > 0 ? 'text-blue-600' : 'text-slate-400'">
                    {{ b.stats.confirmed }}
                  </div>
                  <div class="hc-lbl">待排期</div>
                </div>
                <div class="hc-metric">
                  <div class="hc-val font-mono-code text-slate-700">
                    {{ b.stats.scheduled + b.stats.inProgress }}
                  </div>
                  <div class="hc-lbl">推进中</div>
                </div>
                <div class="hc-metric">
                  <div class="hc-val font-mono-code text-emerald-700">
                    {{ b.stats.released + b.stats.completed }}
                  </div>
                  <div class="hc-lbl">已闭环</div>
                </div>
              </div>

              <div class="flex items-center gap-2 mb-2">
                <div class="hc-bar">
                  <div class="hc-bar-fill" :style="{ width: `${b.stats.resolutionRate}%`, background: b.color }" />
                </div>
                <span class="text-[11px] font-mono-code text-slate-500">{{ b.stats.resolutionRate }}%</span>
              </div>

              <div class="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-100">
                <span class="truncate">{{ b.defaultProject?.name || '未绑定默认项目' }}</span>
                <span class="font-mono-code shrink-0">共 {{ b.stats.total }} 项 · {{ b.releaseCount }} 版本</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- VIEW 2: Single-Board Releases -->
      <div v-else-if="currentBoard && boardViewTab === 'releases'" class="fb-body">
        <div class="flex items-center justify-between gap-2">
          <div class="text-xs text-slate-500">
            共 <b class="text-slate-800">{{ releases.length }}</b> 个发布版本；
            当前有 <b class="text-teal-700 font-mono-code">{{ currentBoard.stats.completed }}</b> 条「已完成」反馈等待归入新版本
          </div>
        </div>

        <div v-loading="loadingReleases" class="flex-1 overflow-y-auto space-y-3 pr-1">
          <div v-if="releases.length === 0" class="pm-card p-10 text-center space-y-2">
            <div class="text-sm font-semibold text-slate-700">暂无版本发布记录</div>
            <p class="text-xs text-slate-400 m-0">
              点击右上角「发布版本」，系统会自动勾出该客户已完成的反馈并生成版本说明，客户分享页将同步展示。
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

      <!-- VIEW 3: Unified Clean Triage & Board Feedback Table (Layer 2 + Main Canvas) -->
      <template v-else>
        <!-- Unified Prominent Status Filter Toolbar (Shared by Overview & Single Board) -->
        <div class="fb-toolbar">
          <!-- Left: Prominent 1-Click Status Filter Pills -->
          <div class="toolbar-tabs" role="tablist" aria-label="按反馈状态筛选">
            <button
              v-for="tab in statusTabOptions"
              :key="tab.key"
              type="button"
              role="tab"
              class="tab-pill"
              :class="{
                'is-active': statusTab === tab.key && filters.statuses.length === 0,
                'is-warn-tab': tab.warn
              }"
              :aria-selected="statusTab === tab.key && filters.statuses.length === 0"
              @click="selectStatusTab(tab.key)"
            >
              <span
                v-if="tab.dotColor"
                class="tab-status-dot"
                :style="{ background: tab.dotColor }"
              />
              <span>{{ tab.label }}</span>
              <span
                v-if="tab.warn && tab.count > 0"
                class="tab-warn-badge font-mono-code"
              >
                {{ tab.count }}
              </span>
              <span v-else class="tab-cnt font-mono-code">{{ tab.count }}</span>
            </button>
          </div>

          <!-- Right: Compact Search + Filter Popover + Density -->
          <div class="toolbar-controls">
            <el-input
              v-model="filters.keyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="搜索反馈 / 编号 / 提出人..."
              class="fb-search-input"
            />

            <el-popover
              v-model:visible="filterPopoverOpen"
              placement="bottom-end"
              :width="300"
              trigger="click"
            >
              <template #reference>
                <button
                  type="button"
                  class="toolbar-btn"
                  :class="{ 'is-active': advancedFilterCount > 0 }"
                >
                  <el-icon :size="13"><Filter /></el-icon>
                  <span>筛选</span>
                  <span v-if="advancedFilterCount > 0" class="filter-count font-mono-code">
                    {{ advancedFilterCount }}
                  </span>
                </button>
              </template>

              <div class="space-y-3 p-1">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-700">筛选条件</span>
                  <button
                    v-if="advancedFilterCount > 0"
                    type="button"
                    class="text-xs text-blue-600 hover:underline bg-transparent border-0 cursor-pointer p-0"
                    @click="clearAdvancedFilters"
                  >
                    清空
                  </button>
                </div>

                <div v-if="!currentBoard" class="space-y-1">
                  <div class="text-[11px] text-slate-500">客户产线</div>
                  <el-select
                    v-model="filters.boardIds"
                    size="small"
                    multiple
                    collapse-tags
                    clearable
                    filterable
                    placeholder="全部客户"
                    class="w-full"
                    :teleported="false"
                  >
                    <el-option v-for="b in boards" :key="b.id" :label="b.name" :value="b.id" />
                  </el-select>
                </div>

                <div class="space-y-1">
                  <div class="text-[11px] text-slate-500">反馈状态</div>
                  <el-select
                    v-model="filters.statuses"
                    size="small"
                    multiple
                    collapse-tags
                    clearable
                    placeholder="不限状态"
                    class="w-full"
                    :teleported="false"
                  >
                    <el-option v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value" />
                  </el-select>
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <div class="space-y-1">
                    <div class="text-[11px] text-slate-500">类型</div>
                    <el-select
                      v-model="filters.types"
                      size="small"
                      multiple
                      collapse-tags
                      clearable
                      placeholder="不限"
                      class="w-full"
                      :teleported="false"
                    >
                      <el-option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
                    </el-select>
                  </div>
                  <div class="space-y-1">
                    <div class="text-[11px] text-slate-500">优先级</div>
                    <el-select
                      v-model="filters.priorities"
                      size="small"
                      multiple
                      collapse-tags
                      clearable
                      placeholder="不限"
                      class="w-full"
                      :teleported="false"
                    >
                      <el-option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
                    </el-select>
                  </div>
                </div>

                <div class="pt-1 border-t border-slate-100">
                  <el-checkbox v-model="filters.onlyUnlinked" size="small">仅查看尚未转入研发的需求</el-checkbox>
                </div>
              </div>
            </el-popover>

            <button
              type="button"
              class="toolbar-btn"
              :title="density === 'compact' ? '当前：紧凑行高（点击切换舒适）' : '当前：舒适行高（点击切换紧凑）'"
              @click="density = density === 'compact' ? 'comfortable' : 'compact'"
            >
              <span>{{ density === 'compact' ? '紧凑' : '舒适' }}</span>
            </button>

            <span class="toolbar-total font-mono-code">{{ pagination.total }} 条</span>
          </div>
        </div>

        <!-- Secondary Slim Section Bar (Only shown for customer boards that have custom sections) -->
        <div v-if="currentBoard && currentBoard.sections.length > 0" class="fb-section-bar">
          <span class="section-bar-label">业务专题</span>
          <div class="section-bar-pills">
            <button
              type="button"
              class="section-pill"
              :class="{ 'is-active': selectedSectionId === 'all' }"
              @click="selectedSectionId = 'all'"
            >
              <span>全部专题</span>
              <span class="section-pill-cnt font-mono-code">{{ currentBoard.stats.total }}</span>
            </button>
            <button
              v-for="sec in currentBoard.sections"
              :key="sec.id"
              type="button"
              class="section-pill"
              :class="{ 'is-active': selectedSectionId === sec.id }"
              @click="selectedSectionId = sec.id"
            >
              <span>{{ sec.name }}</span>
              <span class="section-pill-cnt font-mono-code">{{ sec.itemCount ?? 0 }}</span>
              <span
                v-if="(sec.pendingCount ?? 0) > 0"
                class="tab-warn-dot"
                :title="`待确认 ${sec.pendingCount} 条`"
              />
            </button>
            <button
              v-if="canManageBoards"
              type="button"
              class="tab-add-btn"
              title="管理专题页签"
              @click="openEditBoard(currentBoard, 'sections')"
            >
              + 管理专题
            </button>
          </div>
        </div>

        <div class="fb-body">
          <!-- Active Filter Chips Strip (Only when filters applied) -->
          <div v-if="activeFilterChips.length > 0" class="filter-chips-bar">
            <span
              v-for="chip in activeFilterChips"
              :key="chip.key"
              class="filter-chip"
            >
              <span>{{ chip.label }}</span>
              <button type="button" class="chip-close" @click="chip.clear()">
                <el-icon :size="10"><Close /></el-icon>
              </button>
            </span>
            <button type="button" class="chips-clear-btn" @click="clearFilters">
              清空筛选
            </button>
          </div>

          <!-- On-Demand Inline Quick Add Bar (Single Board Mode) -->
          <div v-if="currentBoard && canSubmit && quickAddOpen" class="quick-add-wrap">
            <div class="quick-add-bar">
              <input
                v-model="quickAdd.reporterName"
                list="qa-reporters"
                class="qa-input w-24"
                placeholder="提出人"
                @keydown.esc="closeQuickAdd"
              />
              <datalist id="qa-reporters">
                <option v-for="r in boardFacets.reporters" :key="r" :value="r" />
              </datalist>
              <input
                v-model="quickAdd.moduleName"
                list="qa-modules"
                class="qa-input w-28"
                placeholder="模块(可选)"
                @keydown.esc="closeQuickAdd"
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
                ref="quickAddContentRef"
                v-model="quickAdd.content"
                class="qa-input flex-1 min-w-[180px]"
                placeholder="输入客户需求或问题描述（可粘贴截图 / 点击右侧挂附件），Enter 保存..."
                :disabled="quickAdding"
                @paste="handleQuickAddPaste"
                @keydown.enter.prevent="handleQuickAdd"
                @keydown.esc="closeQuickAdd"
              />
              <button
                type="button"
                class="qa-attach-btn"
                :disabled="quickAddUploading || quickAdding"
                title="上传截图或 Word / PDF / MD 等文档附件"
                @click="quickAddAttachInputRef?.click()"
              >
                <el-icon v-if="quickAddUploading" :size="13" class="is-loading"><Loading /></el-icon>
                <el-icon v-else :size="13"><Paperclip /></el-icon>
                <span>附件</span>
              </button>
              <input
                ref="quickAddAttachInputRef"
                type="file"
                :accept="`${IMAGE_ACCEPT_ATTR},${ATTACHMENT_ACCEPT_ATTR}`"
                multiple
                class="hidden"
                @change="handleQuickAddFileChange"
              />
              <el-button
                size="small"
                type="primary"
                :loading="quickAdding"
                :disabled="quickAddUploading"
                @click="handleQuickAdd"
              >
                保存
              </el-button>
              <button type="button" class="qa-close-btn" title="收起 (Esc)" @click="closeQuickAdd">
                <el-icon :size="13"><Close /></el-icon>
              </button>
            </div>
            <div v-if="quickAddImages.length > 0 || quickAddAttachments.length > 0" class="qa-media-strip">
              <div v-for="(img, idx) in quickAddImages" :key="`${img.url}-${idx}`" class="inline-thumb">
                <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                <button
                  type="button"
                  class="inline-thumb-del"
                  title="移除截图"
                  @click="removeQuickAddImage(idx)"
                >
                  <el-icon :size="9"><Close /></el-icon>
                </button>
              </div>
              <span
                v-for="(att, idx) in quickAddAttachments"
                :key="`${att.url}-${idx}`"
                class="inline-file-chip"
                :title="`点击预览：${att.name}`"
                @click="openAttachmentPreview(att)"
              >
                <span
                  class="inline-file-badge font-mono-code"
                  :style="{
                    color: getAttachmentKindMeta(att.ext).color,
                    backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                    borderColor: getAttachmentKindMeta(att.ext).borderColor
                  }"
                >
                  {{ getAttachmentKindMeta(att.ext).badge }}
                </span>
                <span class="inline-file-name">{{ att.name }}</span>
                <button
                  type="button"
                  class="inline-file-del"
                  title="移除附件"
                  @click.stop="removeQuickAddAttachment(idx)"
                >
                  <el-icon :size="9"><Close /></el-icon>
                </button>
              </span>
            </div>
          </div>

          <!-- Clean Scannable Table Card (Inline-Editable + Dedicated Customer Line Column) -->
          <div class="table-card">
            <input
              ref="inlineFileInputRef"
              type="file"
              :accept="IMAGE_ACCEPT_ATTR"
              multiple
              class="hidden"
              @change="handleInlineFileChange"
            />
            <input
              ref="inlineAttachmentInputRef"
              type="file"
              :accept="ATTACHMENT_ACCEPT_ATTR"
              multiple
              class="hidden"
              @change="handleInlineFileChange"
            />
            <datalist id="inline-fb-modules">
              <option v-for="m in boardFacets.modules" :key="m" :value="m" />
            </datalist>
            <datalist id="inline-fb-reporters">
              <option v-for="r in boardFacets.reporters" :key="r" :value="r" />
            </datalist>

            <div v-if="loadingItems && items.length === 0" class="p-6">
              <el-skeleton :rows="8" animated />
            </div>

            <div v-else class="table-scroll" :class="{ 'is-dimmed': loadingItems }" @scroll.passive="activePicker && closeRowPicker()">
              <table class="fb-table" :class="`is-${density}`">
                <colgroup>
                  <col v-if="canBatchOperate" style="width: 34px" />
                  <col :style="{ width: currentBoard ? '136px' : '152px' }" />
                  <col />
                  <col style="width: 98px" />
                  <col style="width: 146px" />
                  <col style="width: 184px" />
                  <col style="width: 142px" />
                </colgroup>

                <thead>
                  <tr>
                    <th v-if="canBatchOperate" class="text-center">
                      <input
                        type="checkbox"
                        class="row-checkbox"
                        :checked="allSelected"
                        :indeterminate="isIndeterminate"
                        title="全选当前页反馈"
                        @change="toggleSelectAll"
                      />
                    </th>
                    <th>{{ currentBoard ? '专题 / 模块' : '客户产线' }}</th>
                    <th>反馈内容</th>
                    <th>状态</th>
                    <th>研发联动</th>
                    <th>答复 / 备注</th>
                    <th>操作</th>
                  </tr>
                </thead>

                <tbody>
                  <tr v-if="items.length === 0">
                    <td :colspan="canBatchOperate ? 7 : 6" class="empty-td">
                      <div class="text-sm font-medium text-slate-600">
                        {{
                          !currentBoard && boards.length === 0
                            ? '暂无客户反馈数据，可直接粘贴腾讯文档链接一键分析并建本导入'
                            : statusTab !== 'all' && filters.statuses.length === 0 && activeBoardStats.total > 0
                              ? `当前「${activeStatusTabLabel}」暂无反馈（共有 ${activeBoardStats.total} 条历史反馈）`
                              : '当前视角下暂无客户反馈'
                        }}
                      </div>
                      <div class="mt-2.5 flex items-center justify-center gap-2 flex-wrap">
                        <el-button
                          v-if="statusTab !== 'all' && filters.statuses.length === 0 && activeBoardStats.total > 0"
                          size="small"
                          type="primary"
                          plain
                          @click="selectStatusTab('all')"
                        >
                          查看全部反馈 ({{ activeBoardStats.total }})
                        </el-button>
                        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="clearFilters">
                          清空筛选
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
                        <el-button
                          v-if="currentBoard && canSubmit"
                          size="small"
                          type="primary"
                          plain
                          :icon="Plus"
                          @click="openQuickAdd"
                        >
                          登记第一条反馈
                        </el-button>
                        <el-button
                          v-if="currentBoard && canImport"
                          size="small"
                          plain
                          :icon="Upload"
                          @click="importVisible = true"
                        >
                          腾讯文档 / Excel 导入
                        </el-button>
                      </div>
                    </td>
                  </tr>

                  <tr
                    v-for="item in items"
                    :key="item.id"
                    :data-drag-select-id="canBatchOperate ? item.id : undefined"
                    class="fb-row"
                    :class="{
                      'is-selected': selectedSet.has(item.id),
                      'is-menu-open': activeRowMenuId === item.id,
                      'is-editing': editingCell?.id === item.id,
                      'is-p0': item.priority === 'P0',
                      'is-p1': item.priority === 'P1',
                      'is-muted': item.status === 'REJECTED' || item.status === 'DEFERRED'
                    }"
                    @mousedown="canBatchOperate && dragSelect.onRowBodyMouseDown(item.id, $event)"
                  >
                    <!-- 1. Selection Checkbox (Click & drag up/down to multi-select) -->
                    <td
                      v-if="canBatchOperate"
                      class="fb-cell cell-check"
                      @mousedown.stop="dragSelect.onRowMouseDown(item.id, $event)"
                    >
                      <input
                        type="checkbox"
                        class="row-checkbox"
                        :checked="selectedSet.has(item.id)"
                        title="点击勾选，按住上下拖动可连选（也支持 Shift 区间多选）"
                        @click.stop.prevent
                        @keydown.space.prevent="dragSelect.toggleSingle(item.id)"
                      />
                    </td>

                    <!-- 2. Dedicated Customer Product Line / Section & Module Column -->
                    <td class="fb-cell cell-board">
                      <template v-if="!currentBoard">
                        <button
                          type="button"
                          class="board-cell-link"
                          :title="`进入「${item.boardName}」产线视图`"
                          @click="selectBoard(item.boardId)"
                        >
                          <span class="board-cell-dot" :style="{ background: item.boardColor }" />
                          <span class="truncate">{{ item.boardName }}</span>
                        </button>

                        <div class="board-sub-row">
                          <button
                            v-if="canReview && getBoardSections(item.boardId).length > 0"
                            type="button"
                            data-picker-trigger
                            class="section-inline-trigger"
                            :class="{ 'is-empty': !item.sectionName }"
                            title="点击切换专题"
                            @click.stop="openRowPicker($event, item, 'section')"
                          >
                            {{ item.sectionName || '专题' }}
                          </button>
                          <span v-else-if="item.sectionName" class="section-static-text truncate">
                            {{ item.sectionName }}
                          </span>

                          <span
                            v-if="
                              (item.sectionName || (canReview && getBoardSections(item.boardId).length > 0)) &&
                              (item.moduleName || isEditingCell(item.id, 'moduleName'))
                            "
                            class="board-sub-sep"
                          >
                            /
                          </span>

                          <input
                            v-if="isEditingCell(item.id, 'moduleName')"
                            ref="inlineEditorRef"
                            v-model="editingValue"
                            list="inline-fb-modules"
                            class="inline-mini-input"
                            placeholder="模块名"
                            @blur="handleInlineBlur(item, 'moduleName')"
                            @keydown.enter="onInlineSingleLineEnter($event, item, 'moduleName')"
                            @keydown.esc.prevent="cancelInlineEdit"
                          />
                          <button
                            v-else-if="canEditDraftFields(item)"
                            type="button"
                            class="module-inline-trigger"
                            :class="{ 'is-empty': !item.moduleName }"
                            title="点击直接编辑模块"
                            @click="startInlineEdit(item, 'moduleName')"
                          >
                            {{ item.moduleName || '+ 模块' }}
                          </button>
                          <span v-else-if="item.moduleName" class="section-static-text truncate">
                            {{ item.moduleName }}
                          </span>
                        </div>
                      </template>

                      <template v-else>
                        <div v-if="currentBoard.sections.length > 0" class="board-sec-primary">
                          <button
                            v-if="canReview"
                            type="button"
                            data-picker-trigger
                            class="section-primary-trigger"
                            :class="{ 'is-empty': !item.sectionName }"
                            title="点击切换专题"
                            @click.stop="openRowPicker($event, item, 'section')"
                          >
                            <span class="truncate">{{ item.sectionName || '未分专题' }}</span>
                          </button>
                          <span v-else class="section-primary-static truncate">
                            {{ item.sectionName || '未分专题' }}
                          </span>
                        </div>

                        <div :class="currentBoard.sections.length > 0 ? 'board-sub-row' : 'board-sec-primary'">
                          <input
                            v-if="isEditingCell(item.id, 'moduleName')"
                            ref="inlineEditorRef"
                            v-model="editingValue"
                            list="inline-fb-modules"
                            class="inline-mini-input"
                            placeholder="输入模块名..."
                            @blur="handleInlineBlur(item, 'moduleName')"
                            @keydown.enter="onInlineSingleLineEnter($event, item, 'moduleName')"
                            @keydown.esc.prevent="cancelInlineEdit"
                          />
                          <button
                            v-else-if="canEditDraftFields(item)"
                            type="button"
                            class="module-inline-trigger"
                            :class="{
                              'is-empty': !item.moduleName,
                              'is-primary': currentBoard.sections.length === 0
                            }"
                            title="点击直接编辑模块"
                            @click="startInlineEdit(item, 'moduleName')"
                          >
                            {{ item.moduleName || '+ 填写模块' }}
                          </button>
                          <span v-else class="section-static-text truncate">
                            {{ item.moduleName || '—' }}
                          </span>
                        </div>
                      </template>
                    </td>

                    <!-- 3. Core Wide Content (Click to Edit Inline) + Calm Metadata Subline -->
                    <td class="fb-cell cell-main">
                      <div
                        v-if="isEditingCell(item.id, 'content')"
                        class="inline-rich-editor"
                        :class="{ 'is-drag-over': inlineDragOver }"
                        @dragover.prevent="inlineDragOver = true"
                        @dragleave.self="inlineDragOver = false"
                        @drop.prevent="handleInlineDrop"
                      >
                        <textarea
                          ref="inlineEditorRef"
                          v-model="editingValue"
                          rows="3"
                          class="inline-textarea"
                          placeholder="输入客户需求或问题描述，支持粘贴截图或拖入 Word / PDF / MD 附件..."
                          @blur="handleInlineBlur(item, 'content')"
                          @paste="handleInlinePaste"
                          @keydown.meta.enter.prevent="commitInlineEdit(item, 'content')"
                          @keydown.ctrl.enter.prevent="commitInlineEdit(item, 'content')"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <div v-if="editingAttachments.length > 0" class="inline-files-bar" @mousedown.prevent>
                          <span
                            v-for="(att, idx) in editingAttachments"
                            :key="`${att.url}-${idx}`"
                            class="inline-file-chip"
                            :title="`点击预览：${att.name}`"
                            @click="openAttachmentPreview(att)"
                          >
                            <span
                              class="inline-file-badge font-mono-code"
                              :style="{
                                color: getAttachmentKindMeta(att.ext).color,
                                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                                borderColor: getAttachmentKindMeta(att.ext).borderColor
                              }"
                            >
                              {{ getAttachmentKindMeta(att.ext).badge }}
                            </span>
                            <span class="inline-file-name">{{ att.name }}</span>
                            <button
                              type="button"
                              class="inline-file-del"
                              title="移除附件"
                              @click.stop="removeInlineAttachment(idx)"
                            >
                              <el-icon :size="9"><Close /></el-icon>
                            </button>
                          </span>
                        </div>
                        <div class="inline-rich-bar" @mousedown.prevent>
                          <div class="inline-thumbs">
                            <div
                              v-for="(img, idx) in editingImages"
                              :key="`${img.url}-${idx}`"
                              class="inline-thumb"
                            >
                              <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                              <button
                                type="button"
                                class="inline-thumb-del"
                                title="移除截图"
                                @click="removeInlineImage(idx)"
                              >
                                <el-icon :size="9"><Close /></el-icon>
                              </button>
                            </div>
                          </div>
                          <div class="inline-rich-actions">
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              @click="triggerInlineImageUpload"
                            >
                              <el-icon v-if="inlineUploading" :size="11" class="is-loading"><Loading /></el-icon>
                              <el-icon v-else :size="11"><Picture /></el-icon>
                              <span>{{ inlineUploading ? '上传中' : '截图' }}</span>
                            </button>
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传 Word / PDF / MD 等附件"
                              @click="triggerInlineAttachmentUpload"
                            >
                              <el-icon :size="11"><Paperclip /></el-icon>
                              <span>附件</span>
                            </button>
                            <button type="button" class="inline-cancel-btn" @click="cancelInlineEdit">取消</button>
                            <button
                              type="button"
                              class="inline-save-btn"
                              :disabled="inlineUploading"
                              title="⌘/Ctrl + Enter 保存"
                              @click="commitInlineEdit(item, 'content')"
                            >
                              保存 ⌘↵
                            </button>
                          </div>
                        </div>
                      </div>

                      <div
                        v-else
                        class="main-body"
                        :class="{ 'is-editable': canEditDraftFields(item) }"
                        :title="canEditDraftFields(item) ? '点击直接行内编辑' : undefined"
                        @click="canEditDraftFields(item) ? startInlineEdit(item, 'content') : openFeedbackDrawer(item)"
                      >
                        <RichCellContent
                          :content="item.content"
                          :max-lines="density === 'compact' ? 2 : 3"
                          :compact="density === 'compact'"
                        />
                        <span v-if="canEditDraftFields(item)" class="edit-hint-ico" aria-hidden="true">
                          <el-icon :size="11"><Edit /></el-icon>
                        </span>
                      </div>

                      <div class="meta-line">
                        <button
                          type="button"
                          class="meta-code-btn font-mono-code"
                          title="打开详情抽屉"
                          @click="openFeedbackDrawer(item)"
                        >
                          {{ item.displayCode }}
                        </button>

                        <!-- Inline Priority Trigger (Shared Floating Menu) -->
                        <button
                          v-if="canReview"
                          type="button"
                          data-picker-trigger
                          class="meta-inline-trigger"
                          :class="{
                            'is-p0-text': item.priority === 'P0',
                            'is-p1-text': item.priority === 'P1'
                          }"
                          title="点击调整优先级"
                          @click.stop="openRowPicker($event, item, 'priority')"
                        >
                          {{ item.priority }}
                        </button>
                        <span v-else-if="item.priority === 'P0'" class="meta-p0-static">P0</span>

                        <span class="meta-dot">·</span>

                        <!-- Inline Type Trigger (Shared Floating Menu) -->
                        <button
                          v-if="canEditDraftFields(item)"
                          type="button"
                          data-picker-trigger
                          class="meta-inline-trigger"
                          :class="{ 'is-bug-text': item.type === 'BUG' }"
                          title="点击调整反馈类型"
                          @click.stop="openRowPicker($event, item, 'type')"
                        >
                          {{ getFeedbackTypeMeta(item.type).label }}
                        </button>
                        <span v-else :class="{ 'is-bug-text': item.type === 'BUG' }">
                          {{ getFeedbackTypeMeta(item.type).label }}
                        </span>

                        <!-- Inline Editable Reporter & Short Date -->
                        <span class="meta-dot">·</span>
                        <input
                          v-if="isEditingCell(item.id, 'reporterName')"
                          ref="inlineEditorRef"
                          v-model="editingValue"
                          list="inline-fb-reporters"
                          class="inline-reporter-input"
                          placeholder="提出人"
                          @blur="handleInlineBlur(item, 'reporterName')"
                          @keydown.enter="onInlineSingleLineEnter($event, item, 'reporterName')"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <button
                          v-else-if="canEditDraftFields(item)"
                          type="button"
                          class="meta-inline-trigger"
                          title="点击编辑提出人"
                          @click="startInlineEdit(item, 'reporterName')"
                        >
                          {{ item.reporterName || '填写提出人' }}
                        </button>
                        <span v-else class="meta-reporter">{{ item.reporterName || '客户' }}</span>
                        <span v-if="item.reportedAt" class="font-mono-code meta-date">
                          {{ formatShortDate(item.reportedAt) }}
                        </span>

                        <!-- Source or Release Version -->
                        <span v-if="item.source === 'PUBLIC_FORM'" class="meta-source-tag">客户提单</span>
                        <span v-else-if="item.releaseVersion" class="meta-version-tag font-mono-code">
                          {{ item.releaseVersion }}
                        </span>
                      </div>
                    </td>

                    <!-- 4. Status (The SINGLE Color Focal Pill per Row — Shared Floating Menu) -->
                    <td class="fb-cell cell-status">
                      <button
                        v-if="canReview"
                        type="button"
                        data-picker-trigger
                        class="status-pill is-clickable"
                        :style="{
                          color: getFeedbackStatusMeta(item.status).color,
                          backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                          borderColor: getFeedbackStatusMeta(item.status).borderColor
                        }"
                        title="点击切换反馈状态"
                        @click.stop="openRowPicker($event, item, 'status')"
                      >
                        <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                        <span>{{ getFeedbackStatusMeta(item.status).label }}</span>
                      </button>
                      <span
                        v-else
                        class="status-pill"
                        :style="{
                          color: getFeedbackStatusMeta(item.status).color,
                          backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                          borderColor: getFeedbackStatusMeta(item.status).borderColor
                        }"
                      >
                        <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                        <span>{{ getFeedbackStatusMeta(item.status).label }}</span>
                      </span>
                    </td>

                    <!-- 5. Linked R&D WorkItems -->
                    <td class="fb-cell cell-rd">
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
                          <span class="truncate flex-1">{{ wi.sprintName || '产品待办' }}</span>
                          <span class="wi-state shrink-0">{{ getStatusMeta(wi.status).label }}</span>
                        </button>
                        <button
                          v-if="item.linkedWorkItems.length > 2"
                          type="button"
                          class="wi-more-link"
                          @click="openFeedbackDrawer(item)"
                        >
                          +{{ item.linkedWorkItems.length - 2 }} 项研发任务
                        </button>
                      </div>
                      <div v-else class="rd-empty-slot">
                        <span v-if="item.plannedReleaseHint" class="rd-hint truncate" :title="item.plannedReleaseHint">
                          预计 {{ item.plannedReleaseHint }}
                        </span>
                        <button
                          v-else-if="canConvert && item.status !== 'REJECTED'"
                          type="button"
                          class="convert-inline-btn"
                          @click="openConvertModal(item, 'create')"
                        >
                          + 转入研发
                        </button>
                        <span v-else class="rd-dash-static">—</span>
                      </div>
                    </td>

                    <!-- 6. Inline-Editable Customer Reply & Internal Note -->
                    <td class="fb-cell cell-reply">
                      <!-- Customer Reply -->
                      <div
                        v-if="isEditingCell(item.id, 'customerReply')"
                        class="inline-rich-editor"
                        :class="{ 'is-drag-over': inlineDragOver }"
                        @dragover.prevent="inlineDragOver = true"
                        @dragleave.self="inlineDragOver = false"
                        @drop.prevent="handleInlineDrop"
                      >
                        <div class="inline-field-tag">对外答复（客户可见）</div>
                        <textarea
                          ref="inlineEditorRef"
                          v-model="editingValue"
                          rows="2"
                          class="inline-textarea is-sm"
                          placeholder="输入给客户的答复，支持粘贴截图或拖入附件..."
                          @blur="handleInlineBlur(item, 'customerReply')"
                          @paste="handleInlinePaste"
                          @keydown.meta.enter.prevent="commitInlineEdit(item, 'customerReply')"
                          @keydown.ctrl.enter.prevent="commitInlineEdit(item, 'customerReply')"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <div v-if="editingAttachments.length > 0" class="inline-files-bar" @mousedown.prevent>
                          <span
                            v-for="(att, idx) in editingAttachments"
                            :key="`${att.url}-${idx}`"
                            class="inline-file-chip"
                            :title="`点击预览：${att.name}`"
                            @click="openAttachmentPreview(att)"
                          >
                            <span
                              class="inline-file-badge font-mono-code"
                              :style="{
                                color: getAttachmentKindMeta(att.ext).color,
                                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                                borderColor: getAttachmentKindMeta(att.ext).borderColor
                              }"
                            >
                              {{ getAttachmentKindMeta(att.ext).badge }}
                            </span>
                            <span class="inline-file-name">{{ att.name }}</span>
                            <button
                              type="button"
                              class="inline-file-del"
                              title="移除附件"
                              @click.stop="removeInlineAttachment(idx)"
                            >
                              <el-icon :size="9"><Close /></el-icon>
                            </button>
                          </span>
                        </div>
                        <div class="inline-rich-bar" @mousedown.prevent>
                          <div class="inline-thumbs">
                            <div
                              v-for="(img, idx) in editingImages"
                              :key="`${img.url}-${idx}`"
                              class="inline-thumb"
                            >
                              <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                              <button
                                type="button"
                                class="inline-thumb-del"
                                title="移除截图"
                                @click="removeInlineImage(idx)"
                              >
                                <el-icon :size="9"><Close /></el-icon>
                              </button>
                            </div>
                          </div>
                          <div class="inline-rich-actions">
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传截图"
                              @click="triggerInlineImageUpload"
                            >
                              <el-icon v-if="inlineUploading" :size="11" class="is-loading"><Loading /></el-icon>
                              <el-icon v-else :size="11"><Picture /></el-icon>
                            </button>
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传文档附件"
                              @click="triggerInlineAttachmentUpload"
                            >
                              <el-icon :size="11"><Paperclip /></el-icon>
                            </button>
                            <button type="button" class="inline-cancel-btn" @click="cancelInlineEdit">取消</button>
                            <button
                              type="button"
                              class="inline-save-btn"
                              :disabled="inlineUploading"
                              @click="commitInlineEdit(item, 'customerReply')"
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </div>
                      <div
                        v-else
                        class="reply-box"
                        :class="{ 'is-editable': canReview }"
                        :title="canReview ? '点击直接编辑对外答复' : undefined"
                        @click="canReview && startInlineEdit(item, 'customerReply')"
                      >
                        <RichCellContent
                          v-if="item.customerReply"
                          :content="item.customerReply"
                          compact
                          :max-lines="2"
                          :max-thumbs="2"
                          :max-files="2"
                        />
                        <span v-else-if="canReview" class="reply-placeholder">点击填写答复...</span>
                        <span v-else class="rd-dash-static">—</span>
                      </div>

                      <!-- Internal Note -->
                      <div
                        v-if="isEditingCell(item.id, 'internalNote')"
                        class="inline-rich-editor mt-1.5"
                        :class="{ 'is-drag-over': inlineDragOver }"
                        @dragover.prevent="inlineDragOver = true"
                        @dragleave.self="inlineDragOver = false"
                        @drop.prevent="handleInlineDrop"
                      >
                        <div class="inline-field-tag is-note">内部备注（仅团队可见）</div>
                        <textarea
                          ref="inlineEditorRef"
                          v-model="editingValue"
                          rows="2"
                          class="inline-textarea is-sm"
                          placeholder="输入内部评估/研发备注，支持粘贴截图或拖入文档附件..."
                          @blur="handleInlineBlur(item, 'internalNote')"
                          @paste="handleInlinePaste"
                          @keydown.meta.enter.prevent="commitInlineEdit(item, 'internalNote')"
                          @keydown.ctrl.enter.prevent="commitInlineEdit(item, 'internalNote')"
                          @keydown.esc.prevent="cancelInlineEdit"
                        />
                        <div v-if="editingAttachments.length > 0" class="inline-files-bar" @mousedown.prevent>
                          <span
                            v-for="(att, idx) in editingAttachments"
                            :key="`${att.url}-${idx}`"
                            class="inline-file-chip"
                            :title="`点击预览：${att.name}`"
                            @click="openAttachmentPreview(att)"
                          >
                            <span
                              class="inline-file-badge font-mono-code"
                              :style="{
                                color: getAttachmentKindMeta(att.ext).color,
                                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                                borderColor: getAttachmentKindMeta(att.ext).borderColor
                              }"
                            >
                              {{ getAttachmentKindMeta(att.ext).badge }}
                            </span>
                            <span class="inline-file-name">{{ att.name }}</span>
                            <button
                              type="button"
                              class="inline-file-del"
                              title="移除附件"
                              @click.stop="removeInlineAttachment(idx)"
                            >
                              <el-icon :size="9"><Close /></el-icon>
                            </button>
                          </span>
                        </div>
                        <div class="inline-rich-bar" @mousedown.prevent>
                          <div class="inline-thumbs">
                            <div
                              v-for="(img, idx) in editingImages"
                              :key="`${img.url}-${idx}`"
                              class="inline-thumb"
                            >
                              <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                              <button
                                type="button"
                                class="inline-thumb-del"
                                title="移除截图"
                                @click="removeInlineImage(idx)"
                              >
                                <el-icon :size="9"><Close /></el-icon>
                              </button>
                            </div>
                          </div>
                          <div class="inline-rich-actions">
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传截图"
                              @click="triggerInlineImageUpload"
                            >
                              <el-icon v-if="inlineUploading" :size="11" class="is-loading"><Loading /></el-icon>
                              <el-icon v-else :size="11"><Picture /></el-icon>
                            </button>
                            <button
                              type="button"
                              class="inline-upload-btn"
                              :disabled="inlineUploading"
                              title="上传文档附件"
                              @click="triggerInlineAttachmentUpload"
                            >
                              <el-icon :size="11"><Paperclip /></el-icon>
                            </button>
                            <button type="button" class="inline-cancel-btn" @click="cancelInlineEdit">取消</button>
                            <button
                              type="button"
                              class="inline-save-btn"
                              :disabled="inlineUploading"
                              @click="commitInlineEdit(item, 'internalNote')"
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </div>
                      <div v-else-if="item.internalNote || canSubmit" class="note-row">
                        <button
                          v-if="item.internalNote"
                          type="button"
                          class="note-indicator"
                          :title="`${formatRichTextSummary(item.internalNote, 240)}${canSubmit ? '\n（点击直接编辑）' : ''}`"
                          @click="canSubmit ? startInlineEdit(item, 'internalNote') : openFeedbackDrawer(item)"
                        >
                          <span>内部备注</span>
                          <span
                            v-if="getInternalNoteAttachmentCount(item.internalNote) > 0"
                            class="note-attach-badge"
                          >
                            <el-icon :size="10"><Paperclip /></el-icon>
                            {{ getInternalNoteAttachmentCount(item.internalNote) }}
                          </span>
                        </button>
                        <button
                          v-else-if="canSubmit"
                          type="button"
                          class="note-add-trigger"
                          @click="startInlineEdit(item, 'internalNote')"
                        >
                          + 内部备注
                        </button>
                      </div>
                    </td>

                    <!-- 7. Always-Visible Calm Compact Operations -->
                    <td class="fb-cell cell-ops">
                      <div class="row-ops">
                        <button
                          v-if="canReview && item.status === 'PENDING'"
                          type="button"
                          class="op-btn is-confirm"
                          @click="quickPatchItem(item, { status: 'CONFIRMED' }, `已确认 ${item.displayCode}`)"
                        >
                          确认
                        </button>
                        <button
                          v-else-if="canConvert && item.linkedWorkItems.length === 0 && item.status !== 'REJECTED' && item.status !== 'RELEASED'"
                          type="button"
                          class="op-btn is-convert"
                          @click="openConvertModal(item, 'create')"
                        >
                          转研发
                        </button>

                        <button
                          type="button"
                          class="op-btn"
                          @click="openFeedbackDrawer(item)"
                        >
                          详情
                        </button>

                        <button
                          v-if="hasRowMoreMenu(item)"
                          type="button"
                          data-picker-trigger
                          class="op-more-btn"
                          :class="{ 'is-open': activeRowMenuId === item.id }"
                          title="更多操作"
                          @click.stop="openRowPicker($event, item, 'more', true)"
                        >
                          <el-icon :size="13"><MoreFilled /></el-icon>
                        </button>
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
              <span class="text-xs font-semibold text-white">已选 {{ selectedIds.length }} 条</span>
              <div class="batch-sep" />
              <el-dropdown
                v-if="canReview"
                trigger="click"
                placement="top-start"
                :disabled="batchLoading"
                @command="handleBatchStatusCommand"
              >
                <el-button size="small" class="batch-status-btn" :loading="batchLoading">
                  <span>批量修改状态</span>
                  <el-icon v-if="!batchLoading" class="ml-1" :size="12"><ArrowDown /></el-icon>
                </el-button>
                <template #dropdown>
                  <el-dropdown-menu class="batch-status-menu">
                    <el-dropdown-item
                      v-for="st in FEEDBACK_STATUS_LIST"
                      :key="st.value"
                      :command="st.value"
                      :divided="st.value === 'DEFERRED'"
                      :disabled="uniformSelectedStatus === st.value"
                    >
                      <span class="batch-status-opt">
                        <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                        <span class="flex-1">{{ st.label }}</span>
                        <span v-if="uniformSelectedStatus === st.value" class="batch-status-cur">当前</span>
                      </span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <el-button
                v-if="canConvert"
                size="small"
                type="primary"
                :disabled="batchLoading"
                @click="batchConvertVisible = true"
              >
                批量转研发
              </el-button>
              <el-button
                v-if="canDeleteFeedback"
                size="small"
                type="danger"
                plain
                :loading="batchLoading"
                @click="batchDelete"
              >
                删除
              </el-button>
              <el-button
                size="small"
                link
                style="color: #cbd5e1"
                :disabled="batchLoading"
                @click="selectedIds = []"
              >
                取消
              </el-button>
            </div>
          </Transition>
        </div>
      </template>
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
      @work-item-returned="handleWorkItemReturnedToFeedback"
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

    <FeedbackShareOverviewDialog
      v-model="shareOverviewVisible"
      :boards="boards"
      @board-updated="handleBoardShareUpdated"
      @open-board-share-settings="(board) => openEditBoard(board, 'share')"
    />

    <WorkItemDrawer
      v-model="workItemDrawerVisible"
      :item="activeWorkItem"
      @updated="handleWorkItemUpdated"
      @returned-to-feedback="handleWorkItemReturnedToFeedback"
    />

    <!-- Single Shared Floating Menu (Replaces ~300 per-row Popper instances!) -->
    <Teleport to="body">
      <div
        v-if="activePicker"
        class="fb-float-menu"
        :style="{ top: `${activePicker.top}px`, left: `${activePicker.left}px` }"
        @mousedown.stop
      >
        <template v-if="activePicker.field === 'section'">
          <button
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': !activePicker.item.sectionId }"
            @click="pickSection(null)"
          >
            不归属专题
          </button>
          <button
            v-for="sec in getBoardSections(activePicker.item.boardId)"
            :key="sec.id"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.sectionId === sec.id }"
            @click="pickSection(sec.id)"
          >
            {{ sec.name }}
          </button>
        </template>

        <template v-else-if="activePicker.field === 'priority'">
          <button
            v-for="p in FEEDBACK_PRIORITY_LIST"
            :key="p.value"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.priority === p.value }"
            @click="pickPriority(p.value)"
          >
            <span class="pm-pill-dot" :style="{ background: p.color }" />
            <span>{{ p.label }}</span>
          </button>
        </template>

        <template v-else-if="activePicker.field === 'type'">
          <button
            v-for="t in FEEDBACK_TYPE_LIST"
            :key="t.value"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.type === t.value }"
            @click="pickType(t.value)"
          >
            {{ t.label }}
          </button>
        </template>

        <template v-else-if="activePicker.field === 'status'">
          <button
            v-for="st in FEEDBACK_STATUS_LIST"
            :key="st.value"
            type="button"
            class="fb-menu-opt"
            :class="{ 'is-active': activePicker.item.status === st.value }"
            @click="pickStatus(st.value)"
          >
            <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
            <span>{{ st.label }}</span>
          </button>
        </template>

        <template v-else-if="activePicker.field === 'more'">
          <button
            v-if="canReview && activePicker.item.status === 'PENDING'"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('confirm')"
          >
            <el-icon :size="13"><Check /></el-icon>
            <span>确认反馈</span>
          </button>
          <button
            v-if="canConvert"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('convert')"
          >
            <el-icon :size="13"><Plus /></el-icon>
            <span>拆分转入研发需求</span>
          </button>
          <button
            v-if="canConvert"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('link')"
          >
            <el-icon :size="13"><Link /></el-icon>
            <span>关联已有研发需求</span>
          </button>
          <div
            v-if="canReview && activePicker.item.status !== 'RELEASED' && (canConvert || activePicker.item.status === 'PENDING')"
            class="fb-menu-sep"
          />
          <button
            v-if="canReview && activePicker.item.status !== 'DEFERRED' && activePicker.item.status !== 'RELEASED'"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('defer')"
          >
            <span>移入暂缓池</span>
          </button>
          <button
            v-if="canReview && activePicker.item.status !== 'REJECTED' && activePicker.item.status !== 'RELEASED'"
            type="button"
            class="fb-menu-opt"
            @click="pickRowMoreCommand('reject')"
          >
            <el-icon :size="13"><Close /></el-icon>
            <span>标记不处理并答复</span>
          </button>
          <div v-if="canDeleteRowItem(activePicker.item)" class="fb-menu-sep" />
          <button
            v-if="canDeleteRowItem(activePicker.item)"
            type="button"
            class="fb-menu-opt is-danger"
            @click="pickRowMoreCommand('delete')"
          >
            <el-icon :size="13"><Delete /></el-icon>
            <span>删除该反馈</span>
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.fb-page {
  height: 100%;
  display: flex;
  overflow: hidden;
  background: var(--surface-canvas);
}

/* ==================== Left Rail ==================== */
.fb-rail {
  width: 212px;
  flex-shrink: 0;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rail-head {
  height: 48px;
  padding: 0 10px 0 14px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.rail-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.rail-icon-btn,
.rail-expand-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.rail-icon-btn:hover,
.rail-expand-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.rail-expand-btn {
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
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
  margin: 6px 6px;
}

.rail-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: none;
  border-radius: 7px;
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
  opacity: 0.55;
}

.rail-all-dot {
  width: 7px;
  height: 7px;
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
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 4px;
  padding: 0;
  background: transparent;
  color: #16a34a;
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  opacity: 0.85;
  cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease, transform 120ms ease;
}
.rail-share-ico:hover {
  opacity: 1;
  background: #dcfce7;
  color: #15803d;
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
.rail-item.has-actions:hover .rail-count,
.rail-item.has-share-action:hover .rail-share-ico {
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
.rail-gear.is-share:hover {
  background: #eff6ff;
  color: var(--brand-primary);
}
.rail-gear.is-share-on {
  color: #16a34a;
}
.rail-gear.is-share-on:hover {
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

/* ==================== Main Area & Minimal Header ==================== */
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
  gap: 9px;
  flex-shrink: 0;
}

.fb-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.fb-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.fb-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary);
  letter-spacing: -0.015em;
}

.code-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.meta-text-tag.is-warn {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  font-weight: 600;
}

.meta-subtle-text {
  font-size: 12px;
  color: var(--text-muted);
}

.meta-share-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.meta-share-pill:hover {
  background: #dcfce7;
}

.meta-doc-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
  text-decoration: none;
}
.meta-doc-link:hover {
  color: var(--brand-primary);
}

.fb-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.overview-share-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 140ms ease;
}
.overview-share-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: #eff6ff;
}
.overview-share-btn.is-active {
  border-color: #86efac;
  background: #f0fdf4;
  color: #15803d;
}
.overview-share-btn.is-active:hover {
  border-color: #4ade80;
  background: #dcfce7;
}
.overview-share-count {
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  color: inherit;
}
.overview-share-btn.is-active .overview-share-count {
  background: #dcfce7;
  color: #15803d;
}

/* Segmented Switch */
.segmented-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.seg-opt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.seg-opt:hover {
  color: var(--text-primary);
}
.seg-opt.is-active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.seg-count {
  font-size: 10.5px;
  color: var(--text-muted);
}

/* Subtle Micro Progress Strip */
.fb-micro-strip {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.micro-bar-wrap {
  flex: 1;
  min-width: 140px;
  max-width: 360px;
  padding: 4px 0;
  cursor: pointer;
}

.micro-bar {
  display: flex;
  height: 5px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--surface-track);
  gap: 1px;
}

.micro-seg {
  border: none;
  padding: 0;
  height: 100%;
  flex-basis: 0;
  min-width: 4px;
  cursor: pointer;
  transition: opacity 120ms ease;
}
.micro-seg:hover {
  opacity: 0.8;
}

.micro-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.metric-sep {
  color: var(--border-strong);
}

.metric-link {
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.metric-link:hover {
  color: var(--brand-primary);
}
.metric-link.is-warn b {
  color: #b45309;
}

.breakdown-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 7px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--surface-canvas);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
}
.breakdown-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.breakdown-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

/* ==================== Unified Layer 2 Toolbar ==================== */
.fb-toolbar {
  padding: 8px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: oklch(0.99 0.003 250);
}

.toolbar-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.toolbar-tabs::-webkit-scrollbar {
  display: none;
}

.tab-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}
.tab-pill:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.tab-pill.is-active {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(37, 99, 235, 0.08);
}
.tab-pill.is-active .tab-cnt {
  color: #2563eb;
  font-weight: 600;
}
.tab-pill.is-warn-tab.is-active {
  background: #fffbeb;
  border-color: #fcd34d;
  color: #b45309;
  box-shadow: 0 1px 2px rgba(217, 119, 6, 0.1);
}
.tab-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.tab-cnt {
  font-size: 11px;
  color: var(--text-muted);
}

.fb-section-bar {
  padding: 5px 20px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: #ffffff;
}
.section-bar-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.section-bar-pills {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.section-bar-pills::-webkit-scrollbar {
  display: none;
}
.section-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 23px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: all 120ms ease;
}
.section-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.section-pill.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}
.section-pill-cnt {
  font-size: 10.5px;
  color: var(--text-muted);
}
.section-pill.is-active .section-pill-cnt {
  color: var(--brand-primary);
}
.tab-warn-badge {
  font-size: 10.5px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  font-weight: 700;
}
.tab-warn-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #f59e0b;
}
.tab-add-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  padding: 4px 7px;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
}
.tab-add-btn:hover {
  color: var(--brand-primary);
}

.toolbar-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.fb-search-input {
  width: 210px;
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.toolbar-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.toolbar-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.filter-count {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--brand-primary);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.toolbar-total {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-left: 2px;
  white-space: nowrap;
}

/* ==================== Body & Filter Chips ==================== */
.fb-body {
  flex: 1;
  min-height: 0;
  padding: 12px 20px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.filter-chips-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex-shrink: 0;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 500;
}

.chip-close {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.7;
  padding: 0;
  display: inline-flex;
  cursor: pointer;
}
.chip-close:hover {
  opacity: 1;
}

.chips-clear-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0 4px;
}
.chips-clear-btn:hover {
  color: var(--text-primary);
}

/* On-demand Quick Add Bar */
.quick-add-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--surface-card);
  border: 1px solid var(--brand-primary);
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.08);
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
.qa-close-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.qa-close-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* ==================== Clean 6-Column Scannable Table ==================== */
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

.fb-table {
  width: 100%;
  min-width: 920px;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}

.fb-table thead th {
  position: sticky;
  top: 0;
  z-index: 4;
  height: 36px;
  padding: 0 10px;
  background: #fafafa;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  text-align: left;
  white-space: nowrap;
}

.fb-row {
  transition: background-color 110ms ease;
}
.fb-row:hover {
  background: oklch(0.985 0.005 250);
}
.fb-row.is-selected {
  background: var(--surface-selected);
}
.fb-row.is-editing {
  background: #ffffff;
}
.fb-row.is-muted .main-body {
  opacity: 0.58;
}

.fb-cell {
  vertical-align: top;
  padding: 11px 10px;
  border-bottom: 1px solid oklch(0.945 0.006 250);
  position: relative;
}
.fb-table.is-compact .fb-cell {
  padding: 7px 9px;
}
.fb-row:last-child .fb-cell {
  border-bottom: none;
}

/* Subtle Priority Accent Bar on Leftmost Edge of Row */
.fb-row.is-p0 > td:first-child::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #ef4444;
}
.fb-row.is-p1 > td:first-child::before {
  content: '';
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: rgba(245, 158, 11, 0.45);
}

.cell-check {
  text-align: center;
  padding-top: 13px;
  cursor: pointer;
  user-select: none;
}
.fb-table.is-compact .cell-check {
  padding-top: 9px;
}
.row-checkbox {
  width: 14px;
  height: 14px;
  cursor: pointer;
  accent-color: var(--brand-primary);
}

/* Dedicated Customer Product Line / Section-Module Column */
.cell-board {
  padding-right: 8px;
}

.board-cell-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin: -1px -4px;
  border-radius: 5px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 110ms ease, color 110ms ease;
}
.board-cell-link:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.board-cell-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}

.board-sec-primary {
  display: flex;
  align-items: center;
  min-width: 0;
}

.section-primary-trigger {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  border: none;
  background: transparent;
  padding: 1px 5px;
  margin: -1px -5px;
  border-radius: 5px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
  font-family: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
.section-primary-trigger:hover {
  background: var(--surface-hover);
  color: var(--brand-primary);
}
.section-primary-trigger.is-empty {
  color: var(--text-muted);
  font-weight: 400;
}
.section-primary-static {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.board-sub-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px;
  margin-top: 3px;
  min-width: 0;
}
.board-sub-sep {
  font-size: 11px;
  color: var(--border-strong);
  user-select: none;
}

.section-inline-trigger,
.module-inline-trigger {
  max-width: 100%;
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin: 0 -2px;
  border-radius: 4px;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--text-secondary);
  font-family: inherit;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background-color 110ms ease, color 110ms ease, opacity 110ms ease;
}
.section-inline-trigger:hover,
.module-inline-trigger:hover {
  background: oklch(0.95 0.018 255);
  color: var(--brand-primary);
}
.section-inline-trigger.is-empty,
.module-inline-trigger.is-empty {
  color: #94a3b8;
  opacity: 0.55;
}
.fb-row:hover .section-inline-trigger.is-empty,
.fb-row:hover .module-inline-trigger.is-empty {
  opacity: 1;
}
.module-inline-trigger.is-primary {
  font-size: 12.5px;
  color: var(--text-primary);
  font-weight: 500;
}
.module-inline-trigger.is-primary.is-empty {
  font-weight: 400;
  color: #94a3b8;
  opacity: 0.7;
}
.section-static-text {
  font-size: 11.5px;
  color: var(--text-muted);
}

.inline-mini-input {
  width: 100%;
  max-width: 120px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--brand-primary);
  background: #ffffff;
  font-size: 11.5px;
  font-family: inherit;
  color: var(--text-primary);
  outline: none;
  box-shadow: 0 0 0 2px var(--brand-ring);
}

/* Editable Content Area */
.main-body {
  position: relative;
  border-radius: 6px;
  padding: 2px 20px 2px 4px;
  margin: -2px -4px;
  transition: background-color 110ms ease;
}
.main-body.is-editable {
  cursor: text;
}
.main-body.is-editable:hover {
  background: oklch(0.96 0.015 255 / 0.72);
}

.edit-hint-ico {
  position: absolute;
  top: 4px;
  right: 4px;
  color: var(--brand-primary);
  opacity: 0;
  pointer-events: none;
  transition: opacity 110ms ease;
}
.main-body.is-editable:hover .edit-hint-ico {
  opacity: 0.78;
}

/* Inline Rich Editor (Unified with WorkItemGrid) */
.inline-rich-editor {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--brand-primary);
  background: #ffffff;
  box-shadow: 0 0 0 2px var(--brand-ring);
}

.inline-field-tag {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--brand-primary);
  line-height: 1.2;
}
.inline-field-tag.is-note {
  color: #b45309;
}

.inline-textarea {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
  line-height: 1.5;
  font-family: inherit;
  color: var(--text-primary);
  resize: vertical;
  padding: 0;
}
.inline-textarea.is-sm {
  font-size: 12px;
  line-height: 1.45;
}

.inline-rich-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 4px;
  border-top: 1px dashed var(--border-subtle);
}

.inline-thumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.inline-thumb {
  position: relative;
  width: 26px;
  height: 26px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
}
.inline-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.inline-thumb-del {
  position: absolute;
  top: 0;
  right: 0;
  width: 12px;
  height: 12px;
  border: none;
  border-radius: 0 0 0 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.inline-thumb-del:hover {
  background: #dc2626;
}

.inline-rich-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.inline-upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px dashed var(--border-strong);
  background: #f8fafc;
  color: var(--text-secondary);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}
.inline-upload-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.inline-cancel-btn,
.inline-save-btn {
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}
.inline-cancel-btn {
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
}
.inline-cancel-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}
.inline-save-btn {
  border: 1px solid var(--brand-primary);
  background: var(--brand-primary);
  color: #ffffff;
  font-weight: 600;
}
.inline-save-btn:hover:not(:disabled) {
  filter: brightness(0.95);
}

/* Calm Metadata Subline under Content */
.meta-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-muted);
}

.meta-code-btn {
  border: none;
  background: transparent;
  padding: 0 3px;
  margin: 0 -3px;
  border-radius: 4px;
  font-size: 11.5px;
  color: var(--text-secondary);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
.meta-code-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.meta-dot {
  color: var(--border-strong);
  user-select: none;
}

.meta-inline-trigger {
  border: none;
  background: transparent;
  padding: 0 4px;
  margin: 0 -2px;
  border-radius: 4px;
  font: inherit;
  color: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
.meta-inline-trigger:hover {
  background: oklch(0.95 0.016 255);
  color: var(--brand-primary);
}
.meta-inline-trigger.is-p0-text,
.meta-p0-static {
  color: #dc2626;
  font-weight: 700;
}
.meta-inline-trigger.is-p1-text {
  color: #b45309;
  font-weight: 600;
}
.is-bug-text {
  color: #b91c1c;
  font-weight: 500;
}

.inline-reporter-input {
  width: 82px;
  height: 20px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--brand-primary);
  background: #ffffff;
  font-size: 11.5px;
  font-family: inherit;
  color: var(--text-primary);
  outline: none;
}

.meta-reporter {
  color: var(--text-muted);
}
.meta-date {
  color: #94a3b8;
}

.meta-source-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: #eff6ff;
  color: #1d4ed8;
}

.meta-version-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: #f0fdf4;
  color: #15803d;
}

/* Single Focal Status Pill */
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 600;
  font-family: inherit;
  white-space: nowrap;
}
.status-pill.is-clickable {
  cursor: pointer;
  transition: filter 120ms ease;
}
.status-pill.is-clickable:hover {
  filter: brightness(0.95);
}

/* R&D Linkage Cell */
.wi-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: pointer;
  text-align: left;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.wi-chip:hover {
  border-color: var(--brand-primary);
  color: var(--text-primary);
  background: var(--brand-soft);
}
.wi-state {
  font-size: 10.5px;
  color: var(--text-muted);
}

.wi-more-link {
  border: none;
  background: transparent;
  padding: 0 2px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  text-align: left;
}
.wi-more-link:hover {
  color: var(--brand-primary);
}

.rd-empty-slot {
  display: flex;
  align-items: center;
  min-height: 24px;
}
.rd-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.rd-dash-static {
  font-size: 12px;
  color: #cbd5e1;
}
.convert-inline-btn {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px dashed var(--border-default);
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.convert-inline-btn:hover {
  border-style: solid;
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

/* Inline-Editable Reply & Internal Note */
.reply-box {
  border-radius: 6px;
  padding: 2px 5px;
  margin: -2px -5px;
  min-height: 22px;
  transition: background-color 110ms ease;
}
.reply-box.is-editable {
  cursor: text;
}
.reply-box.is-editable:hover {
  background: oklch(0.96 0.015 255 / 0.72);
}

.reply-placeholder {
  font-size: 11.5px;
  color: #cbd5e1;
  transition: color 110ms ease;
}
.reply-box.is-editable:hover .reply-placeholder {
  color: var(--text-muted);
}

.note-row {
  margin-top: 4px;
  display: flex;
  align-items: center;
}

.note-indicator {
  display: inline-flex;
  align-items: center;
  border: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}
.note-indicator:hover {
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.note-add-trigger {
  border: none;
  background: transparent;
  padding: 0 3px;
  margin-left: -3px;
  border-radius: 4px;
  font-size: 10.5px;
  color: #cbd5e1;
  font-family: inherit;
  cursor: pointer;
  transition: color 110ms ease, background-color 110ms ease;
}
.fb-row:hover .note-add-trigger {
  color: #94a3b8;
}
.note-add-trigger:hover {
  color: var(--brand-primary) !important;
  background: var(--brand-soft);
}

/* Always-Visible Calm Compact Row Operations */
.cell-ops {
  text-align: left;
  white-space: nowrap;
}

.row-ops {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 4px;
}

.op-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.op-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
  background: var(--surface-hover);
}
.op-btn.is-confirm {
  border-color: #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
}
.op-btn.is-confirm:hover {
  border-color: #86efac;
  background: #dcfce7;
}
.op-btn.is-convert {
  border-color: #bfdbfe;
  background: #eff6ff;
  color: #1d4ed8;
}
.op-btn.is-convert:hover {
  border-color: #93c5fd;
  background: #dbeafe;
}

.op-more-btn {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}
.op-more-btn:hover,
.op-more-btn.is-open {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  color: var(--text-primary);
}

.hidden {
  display: none;
}

.empty-td {
  padding: 56px 16px;
  text-align: center;
}

.table-foot {
  padding: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  justify-content: flex-end;
  background: #fafafa;
}

/* ==================== Overview Customer Health Grid ==================== */
.health-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}

.health-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}
.health-card:hover {
  border-color: var(--brand-primary);
  box-shadow: 0 6px 18px rgba(37, 99, 235, 0.08);
  transform: translateY(-1px);
}
.health-card.is-archived {
  opacity: 0.65;
}

.card-share-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
  font-size: 11px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.card-share-chip:hover {
  background: #dcfce7;
  border-color: #86efac;
}

.card-share-setup {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-hover);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms ease;
}
.card-share-setup:hover {
  border-color: var(--brand-primary);
  background: #eff6ff;
  color: var(--brand-primary);
}

.card-share-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid #bbf7d0;
  background: #f0fdf4;
  color: #15803d;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.card-share-btn:hover {
  background: #dcfce7;
}

.hc-val {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
}
.hc-lbl {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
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

/* ==================== Releases ==================== */
.release-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.rel-version {
  font-size: 13.5px;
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

/* ==================== Floating Batch Bar ==================== */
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
  background: rgba(255, 255, 255, 0.16);
}
.batch-bar :deep(.batch-status-btn) {
  background: #1e293b;
  border-color: #334155;
  color: #f8fafc;
}
.batch-bar :deep(.batch-status-btn:hover:not(:disabled)) {
  background: #334155;
  border-color: #475569;
  color: #ffffff;
}
.batch-bar :deep(.el-button--danger.is-plain) {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(248, 113, 113, 0.45);
  color: #fecaca;
}
.batch-bar :deep(.el-button--danger.is-plain:hover:not(:disabled)) {
  background: #dc2626;
  border-color: #ef4444;
  color: #ffffff;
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
</style>

<style>
.fb-float-menu {
  position: fixed;
  z-index: 3200;
  min-width: 148px;
  max-width: 220px;
  max-height: 296px;
  overflow-y: auto;
  padding: 5px;
  border-radius: 9px;
  background: #ffffff;
  border: 1px solid oklch(0.89 0.01 250);
  box-shadow:
    0 12px 28px rgba(15, 23, 42, 0.12),
    0 2px 6px rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.fb-menu-opt {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  border: none;
  background: transparent;
  padding: 6px 9px;
  border-radius: 6px;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--text-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 90ms ease, color 90ms ease;
}
.fb-menu-opt:hover {
  background: var(--surface-hover);
}
.fb-menu-opt.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}
.fb-menu-opt.is-danger {
  color: #dc2626;
}
.fb-menu-opt.is-danger:hover {
  background: #fef2f2;
}
.fb-menu-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--border-subtle);
}
.batch-status-menu {
  min-width: 156px;
}
.batch-status-opt {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.batch-status-cur {
  margin-left: auto;
  padding-left: 12px;
  font-size: 11px;
  color: #94a3b8;
}

.quick-add-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.qa-attach-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.qa-attach-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.qa-media-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 4px 2px;
}

.inline-rich-editor.is-drag-over {
  box-shadow: 0 0 0 2px var(--brand-primary);
  border-radius: 6px;
}

.inline-files-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 5px;
}

.inline-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 170px;
  height: 22px;
  padding: 0 3px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  font-size: 11px;
  color: var(--text-primary);
  cursor: pointer;
}

.inline-file-chip:hover {
  border-color: var(--brand-primary);
}

.inline-file-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 15px;
  min-width: 18px;
  padding: 0 3px;
  border-radius: 3px;
  border: 1px solid;
  font-size: 9px;
  font-weight: 700;
  flex-shrink: 0;
}

.inline-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inline-file-del {
  width: 15px;
  height: 15px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.inline-file-del:hover {
  background: #fee2e2;
  color: #dc2626;
}

.note-attach-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 4px;
  color: #4338ca;
  font-family: var(--font-mono);
  font-size: 10.5px;
}
</style>
