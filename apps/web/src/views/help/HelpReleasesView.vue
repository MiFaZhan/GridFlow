<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowUp,
  Delete,
  List,
  MagicStick,
  Plus,
  Refresh,
  Search,
  Tickets,
  TopRight
} from '@element-plus/icons-vue'
import {
  HELP_RELEASE_DEFAULT_COPY,
  HELP_RELEASE_TYPE_LIST,
  getHelpDocStatusMeta,
  getHelpReleaseTypeMeta,
  type CustomerFeedbackBoardDTO,
  type HelpHighlightCandidateDTO,
  type HelpReleaseDTO,
  type HelpReleaseStatus,
  type HelpReleaseType,
  type HelpSiteDTO
} from '@proj-manager/shared'
import { helpApi } from '@/api/help'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import { buildPublicHelpUrl } from '@/utils/help'
import AppDrawer from '@/components/common/AppDrawer.vue'
import AppDialog from '@/components/common/AppDialog.vue'

const route = useRoute()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const canManage = computed(() => auth.can('help:release:manage'))

const loading = ref(false)
const initialLoaded = ref(false)
const sites = ref<HelpSiteDTO[]>([])
const productLines = ref<string[]>([])
const publicBaseUrl = ref('')
const feedbackBoards = ref<CustomerFeedbackBoardDTO[]>([])

const releases = ref<HelpReleaseDTO[]>([])
const pagination = reactive({ page: 1, pageSize: 20, total: 0, totalPages: 1 })
const stats = reactive({
  activeSites: 0,
  totalReleases: 0,
  publishedReleases: 0,
  draftReleases: 0
})

const viewMode = ref<'table' | 'timeline'>('table')
const filters = reactive({
  productLine: '',
  siteId: '',
  status: '' as '' | HelpReleaseStatus,
  releaseType: '' as '' | HelpReleaseType,
  keyword: ''
})

const selectedIds = ref<number[]>([])
const batchTargetType = ref<HelpReleaseType>('MINOR')

// 新增 / 编辑右侧抽屉
const drawerOpen = ref(false)
const drawerSubmitting = ref(false)
const editingId = ref<number | null>(null)
const userEditedVersion = ref(false)
const pasteDraftText = ref('')
const showPasteBox = ref(false)

const form = reactive({
  siteId: null as number | null,
  version: '',
  title: '',
  releaseType: 'FEATURE' as HelpReleaseType,
  releaseDate: dayjs().format('YYYY-MM-DD'),
  status: 'PUBLISHED' as HelpReleaseStatus,
  summary: '',
  highlights: [''] as string[]
})

// 引入研发需求 / 客户反馈要点弹窗
const importDialogOpen = ref(false)
const importLoading = ref(false)
const importProjectId = ref<number | null>(null)
const importBoardId = ref<number | null>(null)
const importDays = ref(30)
const importSourceFilter = ref<'ALL' | 'WORK_ITEM' | 'FEEDBACK'>('ALL')
const importCandidates = ref<HelpHighlightCandidateDTO[]>([])
const importChecked = ref<string[]>([])

const importSourceCounts = computed(() => {
  let workItem = 0
  let feedback = 0
  for (const item of importCandidates.value) {
    if (item.source === 'WORK_ITEM') workItem++
    else feedback++
  }
  return { all: importCandidates.value.length, workItem, feedback }
})

const visibleImportCandidates = computed(() => {
  if (importSourceFilter.value === 'ALL') return importCandidates.value
  return importCandidates.value.filter((item) => item.source === importSourceFilter.value)
})

const allVisibleImportChecked = computed(
  () =>
    visibleImportCandidates.value.length > 0 &&
    visibleImportCandidates.value.every((item) => importChecked.value.includes(candidateKey(item)))
)

const filteredSitesForSelect = computed(() => {
  if (!filters.productLine) return sites.value
  return sites.value.filter((s) => s.productLine === filters.productLine)
})

const selectedSiteObj = computed(() => sites.value.find((s) => s.id === form.siteId) ?? null)

const hasActiveFilters = computed(() =>
  Boolean(filters.productLine || filters.siteId || filters.status || filters.releaseType || filters.keyword.trim())
)

const allSelected = computed(
  () => releases.value.length > 0 && releases.value.every((r) => selectedIds.value.includes(r.id))
)

const groupedByMonth = computed(() => {
  const map = new Map<string, HelpReleaseDTO[]>()
  for (const r of releases.value) {
    const monthKey = r.releaseDate.slice(0, 7) || '未知月份'
    const arr = map.get(monthKey) ?? []
    arr.push(r)
    map.set(monthKey, arr)
  }
  return [...map.entries()]
})

async function loadMeta() {
  const [siteRes, settingsRes] = await Promise.all([helpApi.listSites(), helpApi.getSettings()])
  sites.value = siteRes.items
  productLines.value = siteRes.productLines
  publicBaseUrl.value = settingsRes.publicBaseUrl || ''

  if (typeof route.query.siteId === 'string' && route.query.siteId) {
    filters.siteId = route.query.siteId
  }

  if (auth.can('feedback:view')) {
    try {
      const fbRes = await feedbackApi.listBoards(false)
      feedbackBoards.value = fbRes.items
    } catch {
      // ignore
    }
  }
}

async function loadReleases(resetPage = false) {
  if (resetPage) pagination.page = 1
  loading.value = true
  try {
    const res = await helpApi.listReleases({
      productLine: filters.productLine || undefined,
      siteId: filters.siteId || 'all',
      status: filters.status || 'all',
      releaseType: filters.releaseType || 'all',
      q: filters.keyword.trim() || undefined,
      page: pagination.page,
      pageSize: pagination.pageSize
    })
    releases.value = res.items
    Object.assign(pagination, res.pagination)
    Object.assign(stats, res.stats)
    selectedIds.value = []
    initialLoaded.value = true
  } finally {
    loading.value = false
  }
}

let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [filters.productLine, filters.siteId, filters.status, filters.releaseType, filters.keyword],
  () => {
    if (!initialLoaded.value) return
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      void loadReleases(true)
    }, 140)
  }
)

onMounted(async () => {
  await loadMeta()
  await loadReleases()
})

function setStatusChip(st: '' | HelpReleaseStatus) {
  filters.status = filters.status === st ? '' : st
}

function resetFilters() {
  filters.productLine = ''
  filters.siteId = ''
  filters.status = ''
  filters.releaseType = ''
  filters.keyword = ''
}

function toggleSelectAll(checked: boolean) {
  selectedIds.value = checked ? releases.value.map((r) => r.id) : []
}

function toggleSelectOne(id: number) {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(id)
}

async function copyChangelogLink(row: HelpReleaseDTO) {
  await copyText(buildPublicHelpUrl(publicBaseUrl.value, row.shareToken, '/changelog'))
  ElMessage.success(`已复制「${row.productLine} / ${row.customerName}」更新日志链接`)
}

function openCustomerChangelog(row: HelpReleaseDTO) {
  window.open(`/r/${encodeURIComponent(row.shareToken)}/changelog`, '_blank', 'noopener')
}

async function refreshSuggestedVersion() {
  if (editingId.value || userEditedVersion.value || !form.siteId || !form.releaseDate) return
  try {
    const res = await helpApi.suggestVersion(form.siteId, form.releaseDate)
    if (!userEditedVersion.value && res.version) form.version = res.version
  } catch {
    // ignore
  }
}

watch(
  () => [form.siteId, form.releaseDate],
  () => {
    if (drawerOpen.value && !editingId.value) void refreshSuggestedVersion()
  }
)

function applyDefaultCopy() {
  const tpl = HELP_RELEASE_DEFAULT_COPY[form.releaseType]
  form.title = tpl.title
  form.summary = tpl.summary
}

function openCreateDrawer() {
  editingId.value = null
  userEditedVersion.value = false
  showPasteBox.value = false
  pasteDraftText.value = ''

  const defaultSite =
    (filters.siteId ? sites.value.find((s) => String(s.id) === filters.siteId) : null) ||
    filteredSitesForSelect.value[0] ||
    sites.value[0] ||
    null

  form.siteId = defaultSite?.id ?? null
  form.version = ''
  form.releaseType = 'FEATURE'
  form.releaseDate = dayjs().format('YYYY-MM-DD')
  form.status = 'PUBLISHED'
  form.title = ''
  form.summary = ''
  form.highlights = ['']
  drawerOpen.value = true
  void refreshSuggestedVersion()
}

function openEditDrawer(row: HelpReleaseDTO) {
  editingId.value = row.id
  userEditedVersion.value = true
  showPasteBox.value = false
  pasteDraftText.value = ''
  form.siteId = row.siteId
  form.version = row.version
  form.releaseType = row.releaseType
  form.releaseDate = row.releaseDate
  form.status = row.status
  form.title = row.title
  form.summary = row.summary
  form.highlights = row.highlights.length > 0 ? [...row.highlights] : ['']
  drawerOpen.value = true
}

function addHighlightRow() {
  form.highlights.push('')
}

function removeHighlightRow(idx: number) {
  form.highlights.splice(idx, 1)
  if (form.highlights.length === 0) form.highlights.push('')
}

function moveHighlight(idx: number, delta: -1 | 1) {
  const next = idx + delta
  if (next < 0 || next >= form.highlights.length) return
  const arr = [...form.highlights]
  const [item] = arr.splice(idx, 1)
  arr.splice(next, 0, item)
  form.highlights = arr
}

function applyPastedHighlights() {
  const lines = pasteDraftText.value
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.、)\s]+/, '').trim())
    .filter(Boolean)
  if (lines.length === 0) {
    ElMessage.warning('请输入要拆分的多行要点内容')
    return
  }
  const existing = form.highlights.map((s) => s.trim()).filter(Boolean)
  form.highlights = [...existing, ...lines]
  pasteDraftText.value = ''
  showPasteBox.value = false
  ElMessage.success(`已追加 ${lines.length} 条要点`)
}

let importLoadSeq = 0

async function openImportCandidatesDialog() {
  const site = selectedSiteObj.value
  importProjectId.value = site?.linkedProjectId ?? null
  importBoardId.value = site?.linkedFeedbackBoardId ?? null
  importSourceFilter.value = 'ALL'
  importChecked.value = []
  importDialogOpen.value = true
  await loadImportCandidates(true)
}

async function loadImportCandidates(useSiteFallback = false) {
  const seq = ++importLoadSeq
  if (!useSiteFallback && !importProjectId.value && !importBoardId.value) {
    importCandidates.value = []
    importChecked.value = []
    importLoading.value = false
    return
  }

  importLoading.value = true
  try {
    const res = await helpApi.fetchHighlightCandidates({
      siteId: useSiteFallback && !importProjectId.value && !importBoardId.value ? form.siteId ?? undefined : undefined,
      projectId: importProjectId.value ?? undefined,
      boardId: importBoardId.value ?? undefined,
      days: importDays.value
    })
    if (seq !== importLoadSeq) return
    importCandidates.value = res.items
    if (useSiteFallback) {
      if (!importProjectId.value && res.linkedProjectId) importProjectId.value = res.linkedProjectId
      if (!importBoardId.value && res.linkedFeedbackBoardId) importBoardId.value = res.linkedFeedbackBoardId
    }
    const validKeys = new Set(res.items.map((item) => candidateKey(item)))
    importChecked.value = importChecked.value.filter((key) => validKeys.has(key))
  } finally {
    if (seq === importLoadSeq) importLoading.value = false
  }
}

function candidateKey(item: HelpHighlightCandidateDTO) {
  return `${item.source}:${item.id}`
}

function isCandidateChecked(item: HelpHighlightCandidateDTO) {
  return importChecked.value.includes(candidateKey(item))
}

function toggleCandidate(item: HelpHighlightCandidateDTO) {
  const key = candidateKey(item)
  const idx = importChecked.value.indexOf(key)
  if (idx >= 0) importChecked.value.splice(idx, 1)
  else importChecked.value.push(key)
}

function toggleSelectAllVisibleCandidates() {
  const keys = visibleImportCandidates.value.map((item) => candidateKey(item))
  if (keys.length === 0) return
  if (allVisibleImportChecked.value) {
    const keySet = new Set(keys)
    importChecked.value = importChecked.value.filter((key) => !keySet.has(key))
  } else {
    const merged = new Set([...importChecked.value, ...keys])
    importChecked.value = [...merged]
  }
}

function confirmImportCandidates() {
  const chosen = importCandidates.value.filter((c) => importChecked.value.includes(candidateKey(c)))
  if (chosen.length === 0) return
  const existing = form.highlights.map((s) => s.trim()).filter(Boolean)
  form.highlights = [...existing, ...chosen.map((c) => c.text)]
  importDialogOpen.value = false
  ElMessage.success(`已引入 ${chosen.length} 条更新要点`)
}

async function submitRelease(targetStatus: HelpReleaseStatus) {
  if (!form.siteId || !form.releaseDate) {
    ElMessage.warning('请选择目标站点与发布日期')
    return
  }
  const site = selectedSiteObj.value
  if (targetStatus === 'PUBLISHED' && site) {
    let audienceMsg = `发布后，仅「${site.productLine} / ${site.customerName}」客户可见。`
    if (site.status !== 'ACTIVE') {
      audienceMsg = '当前站点已停用，重新启用后客户才能查看。'
    } else if (site.isGeneral) {
      audienceMsg =
        site.sharedAudienceNames.length > 0
          ? `面向「${site.productLine}」通用基线发布，将自动同步给 ${site.sharedAudienceNames.join('、')} 等 ${site.sharedAudienceNames.length} 个客户专版。`
          : `面向「${site.productLine}」通用基线发布，后续同产线专版将自动继承。`
    }
    await ElMessageBox.confirm(audienceMsg, `确认发布 ${form.version || '(自动版本号)'}`, {
      type: 'info',
      confirmButtonText: '确认发布',
      cancelButtonText: '取消'
    })
  }

  drawerSubmitting.value = true
  try {
    const payload = {
      siteId: form.siteId,
      version: form.version.trim(),
      title: form.title.trim(),
      releaseType: form.releaseType,
      releaseDate: form.releaseDate,
      status: targetStatus,
      summary: form.summary.trim(),
      highlights: form.highlights.map((s) => s.trim()).filter(Boolean)
    }
    if (editingId.value) {
      await helpApi.updateRelease(editingId.value, payload)
      ElMessage.success('发布日志已更新')
    } else {
      await helpApi.createRelease(payload)
      ElMessage.success(targetStatus === 'PUBLISHED' ? '版本日志已发布' : '草稿已保存')
    }
    drawerOpen.value = false
    await loadReleases()
  } finally {
    drawerSubmitting.value = false
  }
}

async function handleDelete(row: HelpReleaseDTO) {
  await ElMessageBox.confirm(
    `确定删除 ${row.productLine} / ${row.customerName} 的 ${row.version} 版本日志？此操作不可撤销。`,
    '删除版本日志',
    { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
  )
  await helpApi.deleteRelease(row.id)
  ElMessage.success('版本日志已删除')
  await loadReleases()
}

async function handleBatch(action: 'publish' | 'archive' | 'delete' | 'update_type') {
  if (selectedIds.value.length === 0) return
  await ElMessageBox.confirm(`确定对所选 ${selectedIds.value.length} 条版本日志执行批量操作？`, '批量操作', {
    type: 'warning',
    confirmButtonText: '确认',
    cancelButtonText: '取消'
  })
  const res = await helpApi.batchReleases(
    selectedIds.value,
    action,
    action === 'update_type' ? batchTargetType.value : undefined
  )
  ElMessage.success(`已处理 ${res.affected} 条版本日志`)
  await loadReleases()
}
</script>

<template>
  <div class="sys-page">
    <!-- 平台原生白色全宽顶栏 + summary-strip -->
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">发布日志</h1>
            <span class="pm-kicker">RELEASE NOTES</span>
          </div>
          <p class="page-sub">
            按产线与客户维护对外版本更新记录，通用基线发版自动同步至同产线所有已启用客户门户
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="Refresh" :loading="loading" @click="loadReleases(false)">
            刷新
          </el-button>
          <el-button v-if="canManage" size="small" type="primary" :icon="Plus" @click="openCreateDrawer">
            新增版本
          </el-button>
        </div>
      </div>

      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === '' }"
          @click="filters.status = ''"
        >
          <span class="sum-label">全部版本</span>
          <span class="sum-val font-mono-code text-slate-900">{{ stats.totalReleases }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === 'PUBLISHED' }"
          @click="setStatusChip('PUBLISHED')"
        >
          <span class="sum-label">已发布</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ stats.publishedReleases }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === 'DRAFT' }"
          @click="setStatusChip('DRAFT')"
        >
          <span class="sum-label">草稿</span>
          <span class="sum-val font-mono-code text-amber-700">{{ stats.draftReleases }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === 'ARCHIVED' }"
          @click="setStatusChip('ARCHIVED')"
        >
          <span class="sum-label">已归档</span>
          <span class="sum-val font-mono-code text-slate-500">
            {{ Math.max(0, stats.totalReleases - stats.publishedReleases - stats.draftReleases) }}
          </span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">活跃客户站点</span>
          <span class="sum-val font-mono-code text-blue-600">{{ stats.activeSites }}</span>
        </div>
      </div>
    </header>

    <!-- 主体：单行筛选条 + 原生卡片 -->
    <div class="sys-body">
      <div class="filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索版本号、标题、摘要或要点..."
          style="width: 248px"
        />

        <el-select
          v-model="filters.productLine"
          size="small"
          clearable
          placeholder="全部产线"
          style="width: 150px"
          @change="filters.siteId = ''"
        >
          <el-option v-for="line in productLines" :key="line" :label="line" :value="line" />
        </el-select>

        <el-select v-model="filters.siteId" size="small" clearable filterable placeholder="全部客户站点" style="width: 185px">
          <el-option
            v-for="s in filteredSitesForSelect"
            :key="s.id"
            :label="`${s.productLine} / ${s.customerName}`"
            :value="String(s.id)"
          />
        </el-select>

        <el-select v-model="filters.releaseType" size="small" clearable placeholder="更新类型" style="width: 112px">
          <el-option v-for="t in HELP_RELEASE_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
        </el-select>

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <div v-if="canManage && selectedIds.length > 0" class="batch-inline-bar">
          <span class="text-xs font-semibold text-blue-600">已选 {{ selectedIds.length }}</span>
          <el-select v-model="batchTargetType" size="small" style="width: 96px">
            <el-option v-for="t in HELP_RELEASE_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
          </el-select>
          <el-button size="small" @click="handleBatch('update_type')">改类型</el-button>
          <el-button size="small" @click="handleBatch('publish')">发布</el-button>
          <el-button size="small" @click="handleBatch('archive')">归档</el-button>
          <el-button size="small" type="danger" plain @click="handleBatch('delete')">删除</el-button>
        </div>

        <div class="ml-auto flex items-center gap-2">
          <div class="view-seg-group">
            <button
              type="button"
              class="view-seg-btn"
              :class="{ 'is-active': viewMode === 'table' }"
              @click="viewMode = 'table'"
            >
              <el-icon :size="12"><List /></el-icon>
              <span>台账</span>
            </button>
            <button
              type="button"
              class="view-seg-btn"
              :class="{ 'is-active': viewMode === 'timeline' }"
              @click="viewMode = 'timeline'"
            >
              <el-icon :size="12"><Tickets /></el-icon>
              <span>时间轴</span>
            </button>
          </div>
        </div>
      </div>

      <div class="ledger-card">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="7" animated />
        </div>

        <!-- 视图 1：原生紧凑 .pm-grid-table 台账表 -->
        <div v-else-if="viewMode === 'table'" class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <table class="pm-grid-table">
            <thead>
              <tr>
                <th v-if="canManage" style="width: 38px">
                  <input
                    type="checkbox"
                    :checked="allSelected"
                    @change="toggleSelectAll(($event.target as HTMLInputElement).checked)"
                  />
                </th>
                <th style="width: 11%">版本号</th>
                <th style="width: 32%">版本标题与更新要点</th>
                <th style="width: 18%">发布站点</th>
                <th style="width: 11%">发布日期</th>
                <th style="width: 9%">状态</th>
                <th style="width: 19%">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in releases"
                :key="row.id"
                class="pm-grid-row"
                :class="{ 'is-selected': selectedIds.includes(row.id) }"
              >
                <td v-if="canManage" class="pm-grid-cell">
                  <input
                    type="checkbox"
                    :checked="selectedIds.includes(row.id)"
                    @change="toggleSelectOne(row.id)"
                  />
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span class="ver-mono font-mono-code">{{ row.version }}</span>
                    <span
                      class="type-sub"
                      :style="{ color: getHelpReleaseTypeMeta(row.releaseType).color }"
                    >
                      {{ getHelpReleaseTypeMeta(row.releaseType).label }}
                    </span>
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <button
                      type="button"
                      class="rel-title-link"
                      @click="canManage ? openEditDrawer(row) : openCustomerChangelog(row)"
                    >
                      {{ row.title }}
                    </button>
                    <div class="asset-secondary-text truncate" :title="row.highlights[0] || row.summary">
                      <template v-if="row.highlights.length > 0">
                        {{ row.highlights.length }} 条要点 · {{ row.highlights[0] }}
                      </template>
                      <template v-else>{{ row.summary }}</template>
                    </div>
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <div class="asset-cell-row">
                      <span class="text-xs font-medium text-slate-800">{{ row.productLine }} / {{ row.customerName }}</span>
                      <span v-if="row.isGeneralSite" class="general-chip">通用</span>
                    </div>
                    <span v-if="row.isGeneralSite && row.sharedAudienceNames.length > 0" class="asset-secondary-text">
                      同步 {{ row.sharedAudienceNames.length }} 专版
                    </span>
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <span class="font-mono-code text-xs text-slate-600">{{ row.releaseDate }}</span>
                </td>

                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getHelpDocStatusMeta(row.status).color,
                      backgroundColor: getHelpDocStatusMeta(row.status).bgColor,
                      borderColor: getHelpDocStatusMeta(row.status).borderColor
                    }"
                  >
                    <span class="pm-pill-dot" :style="{ background: getHelpDocStatusMeta(row.status).dotColor }" />
                    {{ getHelpDocStatusMeta(row.status).label }}
                  </span>
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button v-if="canManage" link type="primary" size="small" @click="openEditDrawer(row)">
                      编辑
                    </el-button>
                    <el-button
                      v-if="row.siteStatus === 'ACTIVE' && row.status === 'PUBLISHED'"
                      link
                      type="primary"
                      size="small"
                      @click="openCustomerChangelog(row)"
                    >
                      客户页
                    </el-button>
                    <el-button
                      v-if="row.siteStatus === 'ACTIVE'"
                      link
                      type="primary"
                      size="small"
                      @click="copyChangelogLink(row)"
                    >
                      复制链接
                    </el-button>
                    <el-button v-if="canManage" link type="danger" size="small" @click="handleDelete(row)">
                      删除
                    </el-button>
                  </div>
                </td>
              </tr>

              <tr v-if="releases.length === 0">
                <td :colspan="canManage ? 7 : 6" class="asset-empty-td text-xs text-slate-400">
                  暂无符合条件的发布日志
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- 视图 2：按月聚合的时间轴视图 -->
        <div v-else class="ledger-scroll timeline-wrap">
          <div v-if="groupedByMonth.length === 0" class="asset-empty-td text-xs text-slate-400">
            暂无符合条件的发布日志
          </div>
          <div v-for="[month, list] in groupedByMonth" :key="month" class="tl-month-group">
            <div class="tl-month-label font-mono-code">{{ month }}</div>
            <div class="tl-cards">
              <div v-for="rel in list" :key="rel.id" class="tl-card">
                <div class="tl-card-head">
                  <span class="ver-mono font-mono-code">{{ rel.version }}</span>
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getHelpReleaseTypeMeta(rel.releaseType).color,
                      backgroundColor: getHelpReleaseTypeMeta(rel.releaseType).bgColor,
                      borderColor: getHelpReleaseTypeMeta(rel.releaseType).borderColor
                    }"
                  >
                    {{ getHelpReleaseTypeMeta(rel.releaseType).label }}
                  </span>
                  <span class="text-xs text-slate-500">{{ rel.productLine }} / {{ rel.customerName }}</span>
                  <span class="font-mono-code text-xs text-slate-400 ml-auto">{{ rel.releaseDate }}</span>
                  <el-button v-if="canManage" link type="primary" size="small" @click="openEditDrawer(rel)">
                    编辑
                  </el-button>
                  <el-button
                    v-if="rel.siteStatus === 'ACTIVE' && rel.status === 'PUBLISHED'"
                    link
                    type="primary"
                    size="small"
                    :icon="TopRight"
                    @click="openCustomerChangelog(rel)"
                  />
                </div>
                <div class="tl-card-title">{{ rel.title }}</div>
                <ul v-if="rel.highlights.length > 0" class="tl-points">
                  <li v-for="(pt, idx) in rel.highlights" :key="idx">{{ pt }}</li>
                </ul>
                <p v-else-if="rel.summary" class="text-xs text-slate-500 m-0">{{ rel.summary }}</p>
              </div>
            </div>
          </div>
        </div>

        <footer class="ledger-footer">
          <span class="footer-hint">共 {{ pagination.total }} 条版本记录</span>
          <el-pagination
            v-model:current-page="pagination.page"
            v-model:page-size="pagination.pageSize"
            :page-sizes="[10, 20, 50, 100]"
            :total="pagination.total"
            layout="sizes, prev, pager, next"
            background
            small
            @current-change="loadReleases(false)"
            @size-change="loadReleases(true)"
          />
        </footer>
      </div>
    </div>

    <!-- 新增 / 编辑发布日志抽屉 -->
    <AppDrawer
      v-model="drawerOpen"
      :title="editingId ? '编辑版本发布日志' : '新增版本发布日志'"
      size="md"
      mode="form"
    >
      <el-form label-position="top" size="small">
        <el-form-item label="目标发布站点" required>
          <el-select v-model="form.siteId" filterable style="width: 100%">
            <el-option
              v-for="s in sites"
              :key="s.id"
              :label="`${s.productLine} / ${s.customerName}${s.isGeneral ? '（通用基线）' : ''}`"
              :value="s.id"
            />
          </el-select>
          <div v-if="selectedSiteObj" class="audience-hint-box">
            <template v-if="selectedSiteObj.status !== 'ACTIVE'">
              该站点已停用，重新启用后客户才能访问。
            </template>
            <template v-else-if="selectedSiteObj.isGeneral">
              产线通用基线发版将自动同步给：
              <strong>
                {{
                  selectedSiteObj.sharedAudienceNames.length > 0
                    ? selectedSiteObj.sharedAudienceNames.join('、')
                    : '同产线所有后续专版'
                }}
              </strong>
            </template>
            <template v-else>
              仅对「{{ selectedSiteObj.productLine }} / {{ selectedSiteObj.customerName }}」专版可见。
            </template>
          </div>
        </el-form-item>

        <div class="grid grid-cols-3 gap-3">
          <el-form-item label="版本号" required>
            <el-input v-model="form.version" placeholder="v1.12.1" @input="userEditedVersion = true" />
          </el-form-item>
          <el-form-item label="更新类型">
            <el-select v-model="form.releaseType" style="width: 100%">
              <el-option v-for="t in HELP_RELEASE_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="发布日期" required>
            <el-date-picker v-model="form.releaseDate" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
          </el-form-item>
        </div>

        <el-form-item>
          <template #label>
            <div class="w-full flex items-center justify-between">
              <span>版本标题</span>
              <el-button link type="primary" size="small" @click="applyDefaultCopy">套用推荐文案</el-button>
            </div>
          </template>
          <el-input v-model="form.title" placeholder="例如：设备巡检与工单闭环升级" />
        </el-form-item>

        <el-form-item label="版本摘要">
          <el-input v-model="form.summary" type="textarea" :rows="2" placeholder="简述本次版本核心更新方向" />
        </el-form-item>

        <el-form-item>
          <template #label>
            <div class="w-full flex items-center justify-between">
              <span>更新要点</span>
              <div class="flex items-center gap-2">
                <el-button link type="primary" size="small" @click="showPasteBox = !showPasteBox">
                  多行粘贴拆分
                </el-button>
                <el-button link type="primary" size="small" :icon="MagicStick" @click="openImportCandidatesDialog">
                  从需求/反馈引入
                </el-button>
              </div>
            </div>
          </template>

          <div v-if="showPasteBox" class="paste-box">
            <el-input v-model="pasteDraftText" type="textarea" :rows="3" placeholder="每行一条更新要点..." />
            <div class="flex justify-end gap-2 mt-2">
              <el-button size="small" @click="showPasteBox = false">取消</el-button>
              <el-button size="small" type="primary" @click="applyPastedHighlights">拆分追加</el-button>
            </div>
          </div>

          <div class="w-full flex flex-col gap-2">
            <div v-for="(_, idx) in form.highlights" :key="idx" class="flex items-center gap-1.5">
              <span class="w-5 text-right text-[11px] text-slate-400 font-mono-code">{{ idx + 1 }}</span>
              <el-input v-model="form.highlights[idx]" placeholder="输入一条亮点，回车新增下一条" @keyup.enter="addHighlightRow" />
              <el-button link size="small" :disabled="idx === 0" @click="moveHighlight(idx, -1)">
                <el-icon><ArrowUp /></el-icon>
              </el-button>
              <el-button link size="small" :disabled="idx === form.highlights.length - 1" @click="moveHighlight(idx, 1)">
                <el-icon><ArrowDown /></el-icon>
              </el-button>
              <el-button link type="danger" size="small" @click="removeHighlightRow(idx)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
            <el-button size="small" plain :icon="Plus" style="align-self: flex-start" @click="addHighlightRow">
              添加要点
            </el-button>
          </div>
        </el-form-item>
      </el-form>

      <template #footer>
        <div class="flex items-center justify-between w-full">
          <el-button size="small" @click="drawerOpen = false">取消</el-button>
          <div class="flex items-center gap-2">
            <el-button size="small" :loading="drawerSubmitting" @click="submitRelease('DRAFT')">存草稿</el-button>
            <el-button
              v-if="editingId && form.status === 'PUBLISHED'"
              size="small"
              :loading="drawerSubmitting"
              @click="submitRelease('ARCHIVED')"
            >
              归档
            </el-button>
            <el-button size="small" type="primary" :loading="drawerSubmitting" @click="submitRelease('PUBLISHED')">
              {{ editingId ? '保存并发布' : '立即发布' }}
            </el-button>
          </div>
        </div>
      </template>
    </AppDrawer>

    <!-- 从研发需求 / 客户反馈引入要点弹窗（抽屉内二级操作） -->
    <AppDialog v-model="importDialogOpen" title="从已完成研发需求 / 客户反馈引入更新要点" size="sm" mode="form">
      <div class="cand-filter-grid">
        <div class="cand-filter-field">
          <span class="cand-filter-label">研发项目</span>
          <el-select
            v-model="importProjectId"
            size="small"
            clearable
            filterable
            placeholder="不限研发项目"
            class="w-full"
            @change="loadImportCandidates(false)"
          >
            <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
        </div>
        <div class="cand-filter-field">
          <span class="cand-filter-label">客户反馈本</span>
          <el-select
            v-model="importBoardId"
            size="small"
            clearable
            filterable
            placeholder="不限客户反馈本"
            class="w-full"
            @change="loadImportCandidates(false)"
          >
            <el-option v-for="b in feedbackBoards" :key="b.id" :label="b.name" :value="b.id" />
          </el-select>
        </div>
        <div class="cand-filter-field">
          <span class="cand-filter-label">时间范围</span>
          <el-select v-model="importDays" size="small" class="w-full" @change="loadImportCandidates(false)">
            <el-option label="近 14 天" :value="14" />
            <el-option label="近 30 天" :value="30" />
            <el-option label="近 60 天" :value="60" />
            <el-option label="近 90 天" :value="90" />
          </el-select>
        </div>
      </div>

      <div class="cand-toolbar">
        <div class="cand-source-tabs">
          <button
            type="button"
            class="cand-source-tab"
            :class="{ 'is-active': importSourceFilter === 'ALL' }"
            @click="importSourceFilter = 'ALL'"
          >
            全部
            <span class="font-mono-code">{{ importSourceCounts.all }}</span>
          </button>
          <button
            type="button"
            class="cand-source-tab"
            :class="{ 'is-active': importSourceFilter === 'WORK_ITEM' }"
            @click="importSourceFilter = 'WORK_ITEM'"
          >
            研发需求
            <span class="font-mono-code">{{ importSourceCounts.workItem }}</span>
          </button>
          <button
            type="button"
            class="cand-source-tab"
            :class="{ 'is-active': importSourceFilter === 'FEEDBACK' }"
            @click="importSourceFilter = 'FEEDBACK'"
          >
            客户反馈
            <span class="font-mono-code">{{ importSourceCounts.feedback }}</span>
          </button>
        </div>

        <div class="flex items-center gap-2">
          <el-button
            v-if="visibleImportCandidates.length > 0"
            link
            type="primary"
            size="small"
            @click="toggleSelectAllVisibleCandidates"
          >
            {{ allVisibleImportChecked ? '取消全选' : '全选当前' }}
          </el-button>
          <el-button
            v-if="importChecked.length > 0"
            link
            type="info"
            size="small"
            @click="importChecked = []"
          >
            清空已选
          </el-button>
        </div>
      </div>

      <div v-loading="importLoading" class="cand-list">
        <div v-if="!importProjectId && !importBoardId" class="cand-empty">
          请在上方选择至少一个研发项目或客户反馈本，系统将自动拉取近期已完成/已上线条目
        </div>
        <div v-else-if="visibleImportCandidates.length === 0" class="cand-empty">
          {{
            importCandidates.length === 0
              ? `近 ${importDays} 天内暂无可引入的已完成 / 已上线条目，可尝试扩大时间范围`
              : '当前来源筛选下暂无条目，可切换查看「全部」'
          }}
        </div>
        <div v-else class="cand-list-items">
          <div
            v-for="item in visibleImportCandidates"
            :key="candidateKey(item)"
            role="checkbox"
            :aria-checked="isCandidateChecked(item)"
            tabindex="0"
            class="cand-row"
            :class="{ 'is-checked': isCandidateChecked(item) }"
            @click="toggleCandidate(item)"
            @keydown.space.prevent="toggleCandidate(item)"
            @keydown.enter.prevent="toggleCandidate(item)"
          >
            <el-checkbox
              :model-value="isCandidateChecked(item)"
              class="cand-checkbox"
              :tabindex="-1"
              aria-hidden="true"
            />
            <div class="cand-content">
              <div class="cand-meta">
                <span class="cand-tag" :class="item.source === 'WORK_ITEM' ? 'is-req' : 'is-fb'">
                  {{ item.source === 'WORK_ITEM' ? '研发需求' : '客户反馈' }}
                </span>
                <code class="cand-code font-mono-code">{{ item.code }}</code>
                <span class="cand-status">{{ item.statusLabel }}</span>
                <span v-if="item.updatedAt" class="cand-date font-mono-code">
                  {{ dayjs(item.updatedAt).format('MM-DD') }}
                </span>
              </div>
              <div class="cand-text">{{ item.text }}</div>
            </div>
          </div>
        </div>
      </div>

      <template #footer>
        <el-button size="small" @click="importDialogOpen = false">取消</el-button>
        <el-button size="small" type="primary" :disabled="importChecked.length === 0" @click="confirmImportCandidates">
          引入所选 {{ importChecked.length }} 条
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.sys-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

.sys-header {
  flex-shrink: 0;
  padding: 14px 20px 12px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.header-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.title-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.page-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--text-primary);
}

.page-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.summary-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.sum-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.sum-chip-btn {
  padding: 2px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--surface-card);
  font-family: inherit;
  cursor: pointer;
}

.sum-chip-btn:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.sum-chip-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.sum-label {
  font-size: 12px;
  color: var(--text-muted);
}

.sum-val {
  font-size: 15px;
  font-weight: 700;
}

.sum-sep {
  width: 1px;
  height: 14px;
  background: var(--border-default);
}

.sys-body {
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
  flex-shrink: 0;
}

.batch-inline-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 7px;
  background: var(--brand-soft);
  border: 1px solid oklch(0.85 0.06 258);
}

.view-seg-group {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
}

.view-seg-btn {
  border: none;
  background: transparent;
  padding: 3px 9px;
  border-radius: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.view-seg-btn.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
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
  min-height: 0;
  overflow: auto;
}

.ledger-scroll.is-dimmed {
  opacity: 0.58;
}

.ledger-footer {
  padding: 8px 16px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.footer-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.ver-mono {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.type-sub {
  font-size: 11px;
  font-weight: 500;
}

.rel-title-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}

.rel-title-link:hover {
  color: var(--brand-primary);
}

.general-chip {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
}

/* 时间轴视图 */
.timeline-wrap {
  padding: 18px 24px 32px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.tl-month-group {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.tl-month-label {
  position: sticky;
  top: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
  padding-top: 8px;
}

.tl-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-left: 2px solid var(--border-subtle);
  padding-left: 16px;
}

.tl-card {
  padding: 12px 16px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tl-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tl-card-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.tl-points {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.65;
}

.audience-hint-box {
  margin-top: 6px;
  padding: 7px 10px;
  border-radius: 7px;
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  color: var(--status-info-fg);
  font-size: 12px;
  line-height: 1.5;
}

.paste-box {
  width: 100%;
  margin-bottom: 8px;
  padding: 8px;
  border-radius: 7px;
  background: var(--surface-canvas);
  border: 1px dashed var(--border-strong);
}

.cand-filter-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 112px;
  gap: 10px;
  margin-bottom: 10px;
}

.cand-filter-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.cand-filter-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  line-height: 1.2;
}

.cand-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.cand-source-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.cand-source-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}

.cand-source-tab:hover {
  color: var(--text-primary);
}

.cand-source-tab.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px oklch(0.2 0.02 255 / 0.08);
}

.cand-list {
  max-height: 360px;
  min-height: 140px;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 8px;
  background: oklch(0.99 0.003 250);
}

.cand-empty {
  padding: 36px 16px;
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
}

.cand-list-items {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.cand-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  cursor: pointer;
  user-select: none;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.cand-row:hover {
  border-color: var(--border-default);
  background: var(--surface-hover);
}

.cand-row.is-checked {
  border-color: oklch(0.7 0.14 258);
  background: var(--brand-soft);
}

.cand-checkbox {
  height: auto !important;
  margin-right: 0 !important;
  margin-top: 2px;
  flex-shrink: 0;
  line-height: 1;
  pointer-events: none;
}

.cand-checkbox :deep(.el-checkbox__label) {
  display: none;
}

.cand-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cand-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  line-height: 1.4;
}

.cand-tag {
  display: inline-flex;
  align-items: center;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  padding: 1px 6px;
  border-radius: 4px;
}

.cand-tag.is-req {
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #dbeafe;
}

.cand-tag.is-fb {
  background: #f0fdf4;
  color: #15803d;
  border: 1px solid #dcfce7;
}

.cand-code {
  font-size: 11px;
  color: var(--text-secondary);
}

.cand-status {
  font-size: 11px;
  color: var(--text-muted);
}

.cand-date {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
}

.cand-text {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-primary);
  word-break: break-word;
}

@media (max-width: 600px) {
  .cand-filter-grid {
    grid-template-columns: 1fr;
  }
}
</style>
