<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import {
  ArrowDown,
  Check,
  Collection,
  CopyDocument,
  Expand,
  Fold,
  Folder,
  FolderOpened,
  Key,
  Link,
  Refresh,
  Search,
  View
} from '@element-plus/icons-vue'
import type {
  YunxiaoBranchDTO,
  YunxiaoChangeRequestDTO,
  YunxiaoCodeGroupDTO,
  YunxiaoCommitDTO,
  YunxiaoEnterpriseConfigDTO,
  YunxiaoRepoDTO
} from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import { isRequestCanceled } from '@/api/client'
import { copyText as writeClipboardText } from '@/utils/clipboard'
import { useAuthStore } from '@/stores/auth'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import YunxiaoUnboundState from '@/components/yunxiao/YunxiaoUnboundState.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

interface GroupTreeNode {
  group: YunxiaoCodeGroupDTO
  level: number
  children: GroupTreeNode[]
}

interface FlatTreeRow {
  group: YunxiaoCodeGroupDTO
  level: number
  hasChildren: boolean
  expanded: boolean
}

const GROUP_PALETTES = [
  { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  { bg: '#f0fdfa', color: '#0f766e', border: '#99f6e4' },
  { bg: '#eef2ff', color: '#4338ca', border: '#c7d2fe' },
  { bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' },
  { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
  { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  { bg: '#fff1f2', color: '#be123c', border: '#fecdd3' },
  { bg: '#f0f9ff', color: '#0369a1', border: '#bae6fd' }
] as const

function getGroupBadgeStyle(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  }
  return GROUP_PALETTES[hash % GROUP_PALETTES.length]
}

function getGroupInitial(name: string) {
  const cleaned = name.trim()
  if (!cleaned) return 'G'
  return cleaned.slice(0, 1).toUpperCase()
}

const auth = useAuthStore()

const enterpriseConfig = ref<YunxiaoEnterpriseConfigDTO | null>(null)
const bindDialogVisible = ref(false)
const bound = computed(() => Boolean(auth.user?.yunxiaoBinding))

// Code Groups Sidebar
const groupPanelOpen = ref(true)
const codeGroups = ref<YunxiaoCodeGroupDTO[]>([])
const loadingGroups = ref(false)
const groupSearch = ref('')
const selectedGroupKey = ref<'all' | '__root__' | string>('all')
const includeSubgroups = ref(true)
const collapsedTreeIds = reactive<Record<string, boolean>>({})
const allReposCount = ref<number | null>(null)
const hasRootRepos = ref(false)

const selectedGroupObj = computed<YunxiaoCodeGroupDTO | null>(() => {
  if (selectedGroupKey.value === 'all' || selectedGroupKey.value === '__root__') return null
  return codeGroups.value.find((g) => g.id === selectedGroupKey.value) || null
})

function getGroupRelativePath(g: YunxiaoCodeGroupDTO): string {
  const orgId = auth.user?.yunxiaoBinding?.orgId || ''
  const segs = g.pathWithNamespace
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segs.length > 1 && (segs[0] === orgId || /^[a-f0-9]{24}$/i.test(segs[0]))) {
    return segs.slice(1).join('/')
  }
  return segs.join('/')
}

// Build clean parent-child tree from parentId or pathWithNamespace prefix
const visibleTreeRows = computed<FlatTreeRow[]>(() => {
  const kw = groupSearch.value.trim().toLowerCase()
  const list = codeGroups.value

  if (kw) {
    return list
      .filter(
        (g) =>
          g.name.toLowerCase().includes(kw) ||
          g.displayPath.toLowerCase().includes(kw) ||
          g.pathWithNamespace.toLowerCase().includes(kw)
      )
      .map((g) => ({
        group: g,
        level: 0,
        hasChildren: false,
        expanded: false
      }))
  }

  const byId = new Map<string, GroupTreeNode>()
  const byPath = new Map<string, GroupTreeNode>()
  for (const g of list) {
    const node: GroupTreeNode = { group: g, level: 0, children: [] }
    byId.set(g.id, node)
    byPath.set(g.pathWithNamespace, node)
  }

  const roots: GroupTreeNode[] = []
  for (const g of list) {
    const node = byId.get(g.id)!
    let parent: GroupTreeNode | undefined
    if (g.parentId && byId.has(g.parentId) && g.parentId !== g.id) {
      parent = byId.get(g.parentId)
    } else if (g.pathWithNamespace.includes('/')) {
      const parentPath = g.pathWithNamespace.slice(0, g.pathWithNamespace.lastIndexOf('/'))
      parent = byPath.get(parentPath)
    }
    if (parent && parent !== node) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }

  const sortNodes = (nodes: GroupTreeNode[]) => {
    nodes.sort((a, b) => a.group.name.localeCompare(b.group.name, 'zh-CN'))
    for (const n of nodes) sortNodes(n.children)
  }
  sortNodes(roots)

  const out: FlatTreeRow[] = []
  const walk = (nodes: GroupTreeNode[], level: number) => {
    for (const node of nodes) {
      const hasChildren = node.children.length > 0
      const expanded = !collapsedTreeIds[node.group.id]
      out.push({
        group: node.group,
        level,
        hasChildren,
        expanded
      })
      if (hasChildren && expanded) {
        walk(node.children, level + 1)
      }
    }
  }
  walk(roots, 0)
  return out
})

const hasAnyNestedGroup = computed(() => visibleTreeRows.value.some((r) => r.hasChildren))

function toggleTreeNode(groupId: string) {
  collapsedTreeIds[groupId] = !collapsedTreeIds[groupId]
}

const filters = reactive({
  search: '',
  orderBy: 'last_activity_at',
  archivedMode: 'active' as 'active' | 'all' | 'archived',
  viewMode: 'grouped' as 'grouped' | 'flat',
  page: 1,
  perPage: 50
})

const repos = ref<YunxiaoRepoDTO[]>([])
const total = ref(0)
const loading = ref(false)
const loadError = ref('')
const collapsedRepoGroups = reactive<Record<string, boolean>>({})

const groupedRepos = computed(() => {
  const map = new Map<
    string,
    {
      groupKey: string
      groupName: string
      groupPath: string
      namespaceId: string | null
      items: YunxiaoRepoDTO[]
    }
  >()

  for (const repo of repos.value) {
    const key = repo.groupPath || '__root__'
    const existing = map.get(key)
    if (existing) {
      existing.items.push(repo)
    } else {
      map.set(key, {
        groupKey: key,
        groupName: repo.groupName || '未分组',
        groupPath: repo.groupPath,
        namespaceId: repo.namespaceId,
        items: [repo]
      })
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.groupKey === '__root__') return 1
    if (b.groupKey === '__root__') return -1
    return a.groupName.localeCompare(b.groupName, 'zh-CN')
  })
})

// Detail Drawer
const drawerVisible = ref(false)
const activeRepo = ref<YunxiaoRepoDTO | null>(null)
const detailTab = ref<'branches' | 'commits' | 'mrs'>('branches')

const branches = ref<YunxiaoBranchDTO[]>([])
const loadingBranches = ref(false)
const branchSearch = ref('')

const commits = ref<YunxiaoCommitDTO[]>([])
const loadingCommits = ref(false)
const selectedBranch = ref('')

const mrs = ref<YunxiaoChangeRequestDTO[]>([])
const loadingMrs = ref(false)
const mrState = ref<'all' | 'opened' | 'merged' | 'closed'>('all')

let searchTimer: number | null = null

async function loadConfig() {
  try {
    const res = await yunxiaoApi.getConfig()
    enterpriseConfig.value = res.config
  } catch {
    // ignore
  }
}

async function loadCodeGroups() {
  if (!bound.value) return
  loadingGroups.value = true
  try {
    const res = await yunxiaoApi.listCodeGroups()
    codeGroups.value = res.items
  } catch {
    codeGroups.value = []
  } finally {
    loadingGroups.value = false
  }
}

let repoLoadSeq = 0

async function loadRepos() {
  if (!bound.value) return
  const seq = ++repoLoadSeq
  loading.value = true
  loadError.value = ''
  try {
    const archived =
      filters.archivedMode === 'active'
        ? false
        : filters.archivedMode === 'archived'
          ? true
          : undefined

    let groupId: string | undefined
    let groupPath: string | undefined
    if (selectedGroupKey.value === '__root__') {
      groupId = '__root__'
    } else if (selectedGroupObj.value) {
      if (!selectedGroupObj.value.derived && /^\d+$/.test(selectedGroupObj.value.id)) {
        groupId = selectedGroupObj.value.id
      }
      groupPath = getGroupRelativePath(selectedGroupObj.value)
    }

    const res = await yunxiaoApi.listRepos({
      groupId,
      groupPath,
      includeSubgroups: includeSubgroups.value,
      search: filters.search.trim() || undefined,
      archived,
      orderBy: filters.orderBy,
      sort: filters.orderBy === 'name' || filters.orderBy === 'path' ? 'asc' : 'desc',
      page: filters.page,
      perPage: filters.perPage
    })
    if (seq !== repoLoadSeq) return
    repos.value = res.items
    total.value = res.total

    if (selectedGroupKey.value === 'all' && !filters.search.trim() && filters.archivedMode === 'active') {
      allReposCount.value = res.total
      if (res.items.some((r) => !r.groupPath)) {
        hasRootRepos.value = true
      }
    }
  } catch (err: unknown) {
    if (isRequestCanceled(err) || seq !== repoLoadSeq) return
    const axiosErr = err as { response?: { data?: { message?: string } } }
    loadError.value = axiosErr.response?.data?.message || '加载代码库列表失败，请检查云效 PAT 权限'
  } finally {
    if (seq === repoLoadSeq) {
      loading.value = false
    }
  }
}

async function refreshAll() {
  await Promise.all([loadCodeGroups(), loadRepos()])
}

function selectGroup(key: 'all' | '__root__' | string) {
  selectedGroupKey.value = key
  filters.page = 1
  loadRepos()
}

function selectGroupFromRepo(repo: YunxiaoRepoDTO) {
  if (!repo.groupPath) {
    hasRootRepos.value = true
    selectGroup('__root__')
    return
  }
  const matched =
    codeGroups.value.find((g) => repo.namespaceId && g.id === repo.namespaceId) ||
    codeGroups.value.find((g) => getGroupRelativePath(g) === repo.groupPath)
  if (matched) {
    selectGroup(matched.id)
  }
}

function toggleRepoGroupCollapse(groupKey: string) {
  collapsedRepoGroups[groupKey] = !collapsedRepoGroups[groupKey]
}

function handleSearchInput() {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    filters.page = 1
    loadRepos()
  }, 300)
}

function handleFilterChange() {
  filters.page = 1
  loadRepos()
}

function handlePageChange(page: number) {
  filters.page = page
  loadRepos()
}

function visibilityLabel(visibility: string | null | undefined) {
  const v = (visibility || '').toLowerCase()
  if (v === 'private') return '私有'
  if (v === 'internal') return '内部'
  if (v === 'public') return '公开'
  return visibility || '私有'
}

const showGroupedHeaders = computed(
  () => selectedGroupKey.value === 'all' || groupedRepos.value.length > 1
)

const CLONE_PROTO_KEY = 'pm_code_clone_protocol'
const cloneProtocol = ref<'https' | 'ssh'>(
  typeof window !== 'undefined' && window.localStorage.getItem(CLONE_PROTO_KEY) === 'ssh'
    ? 'ssh'
    : 'https'
)
const copiedFeedbackKey = ref('')
let copiedFeedbackTimer: number | null = null

function setCloneProtocol(proto: 'https' | 'ssh') {
  cloneProtocol.value = proto
  try {
    window.localStorage.setItem(CLONE_PROTO_KEY, proto)
  } catch {
    // ignore storage errors
  }
}

function resolveCloneProtocol(repo: YunxiaoRepoDTO): 'https' | 'ssh' {
  if (cloneProtocol.value === 'ssh' && repo.sshUrlToRepo) return 'ssh'
  if (repo.httpUrlToRepo) return 'https'
  if (repo.sshUrlToRepo) return 'ssh'
  return 'https'
}

function activeCloneUrl(repo: YunxiaoRepoDTO): string {
  return resolveCloneProtocol(repo) === 'ssh' ? repo.sshUrlToRepo || '' : repo.httpUrlToRepo || ''
}

async function copyText(text: string | null | undefined, label: string, feedbackKey?: string) {
  if (!text) return
  try {
    await writeClipboardText(text)
    if (feedbackKey) {
      copiedFeedbackKey.value = feedbackKey
      if (copiedFeedbackTimer) window.clearTimeout(copiedFeedbackTimer)
      copiedFeedbackTimer = window.setTimeout(() => {
        if (copiedFeedbackKey.value === feedbackKey) copiedFeedbackKey.value = ''
      }, 1500)
    }
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.warning('复制失败，请手动复制')
  }
}

async function openRepoDetail(repo: YunxiaoRepoDTO) {
  activeRepo.value = repo
  detailTab.value = 'branches'
  branchSearch.value = ''
  selectedBranch.value = repo.defaultBranch || ''
  mrState.value = 'all'
  branches.value = []
  commits.value = []
  mrs.value = []
  drawerVisible.value = true
  await loadBranches()
}

async function loadBranches() {
  if (!activeRepo.value) return
  loadingBranches.value = true
  try {
    branches.value = await yunxiaoApi.listBranches(activeRepo.value.id, {
      search: branchSearch.value.trim() || undefined,
      perPage: 100
    })
    if (!selectedBranch.value && branches.value.length > 0) {
      const def = branches.value.find((b) => b.defaultBranch) || branches.value[0]
      selectedBranch.value = def.name
    }
  } finally {
    loadingBranches.value = false
  }
}

async function loadCommits() {
  if (!activeRepo.value) return
  loadingCommits.value = true
  try {
    commits.value = await yunxiaoApi.listCommits(activeRepo.value.id, {
      refName: selectedBranch.value || undefined,
      perPage: 30
    })
  } finally {
    loadingCommits.value = false
  }
}

async function loadMrs() {
  if (!activeRepo.value) return
  loadingMrs.value = true
  try {
    mrs.value = await yunxiaoApi.listChangeRequests(activeRepo.value.id, {
      state: mrState.value,
      perPage: 20
    })
  } finally {
    loadingMrs.value = false
  }
}

function jumpToBranchCommits(branchName: string) {
  selectedBranch.value = branchName
  if (detailTab.value === 'commits') {
    loadCommits()
  } else {
    detailTab.value = 'commits'
  }
}

watch(detailTab, (tab) => {
  if (!activeRepo.value) return
  if (tab === 'branches' && branches.value.length === 0) {
    loadBranches()
  } else if (tab === 'commits') {
    loadCommits()
  } else if (tab === 'mrs') {
    loadMrs()
  }
})

async function handleBoundSaved() {
  await auth.fetchMe()
  selectedGroupKey.value = 'all'
  filters.page = 1
  await refreshAll()
}

function formatTime(val: string | null | undefined) {
  if (!val) return '-'
  return dayjs(val).format('YYYY-MM-DD HH:mm')
}

function mrStateMeta(state: string) {
  const s = state.toLowerCase()
  if (s === 'opened' || s === 'open' || s === 'reopened') return { label: '开启中', type: 'primary' as const }
  if (s === 'merged') return { label: '已合并', type: 'success' as const }
  if (s === 'closed') return { label: '已关闭', type: 'info' as const }
  return { label: state, type: 'info' as const }
}

onMounted(async () => {
  await loadConfig()
  if (bound.value) {
    await refreshAll()
  }
})

onBeforeUnmount(() => {
  if (searchTimer) {
    window.clearTimeout(searchTimer)
    searchTimer = null
  }
  if (copiedFeedbackTimer) {
    window.clearTimeout(copiedFeedbackTimer)
    copiedFeedbackTimer = null
  }
})
</script>

<template>
  <div class="yunxiao-page">
    <header class="page-header">
      <div>
        <div class="flex items-center gap-2.5">
          <h1 class="page-title">代码管理</h1>
          <el-tag v-if="bound" size="small" type="success" effect="light">
            云效 Codeup ·
            {{ auth.user?.yunxiaoBinding?.yunxiaoName || auth.user?.yunxiaoBinding?.yunxiaoUsername || '已绑定' }}
          </el-tag>
          <el-tag v-else size="small" type="info" effect="plain">未绑定云效</el-tag>
        </div>
        <p class="page-sub">
          <template v-if="bound">
            组织：{{ auth.user?.yunxiaoBinding?.orgName || '企业组织' }}
            （<span class="font-mono-code">{{ auth.user?.yunxiaoBinding?.orgId }}</span>）· 按代码组分类浏览代码库、分支、提交与 MR
          </template>
          <template v-else>
            直连阿里云效 Codeup OpenAPI，查看团队代码组、代码库、分支、提交记录与合并请求
          </template>
        </p>
      </div>
      <div class="flex items-center gap-2">
        <el-button
          v-if="bound"
          :icon="groupPanelOpen ? Fold : Expand"
          plain
          @click="groupPanelOpen = !groupPanelOpen"
        >
          {{ groupPanelOpen ? '隐藏代码组' : '显示代码组' }}
        </el-button>
        <el-button v-if="bound" :icon="Refresh" :loading="loading || loadingGroups" @click="refreshAll">
          刷新
        </el-button>
        <el-button :icon="Key" @click="bindDialogVisible = true">
          {{ bound ? '云效绑定' : '绑定云效' }}
        </el-button>
        <a
          href="https://codeup.aliyun.com/"
          target="_blank"
          rel="noopener noreferrer"
          class="el-button is-plain"
          style="text-decoration: none"
        >
          <el-icon class="mr-1"><Link /></el-icon>
          云效 Codeup
        </a>
      </div>
    </header>

    <YunxiaoUnboundState
      v-if="!bound"
      module-title="代码管理"
      description="绑定您的阿里云 RAM 子账号个人访问令牌（PAT）后，即可在本系统以您本人的云效权限按代码组浏览代码库、分支、提交与合并请求，无需重复登录。"
      :default-org-id="enterpriseConfig?.defaultOrgId"
      @open-bind="bindDialogVisible = true"
    />

    <div v-else class="workspace-split">
      <!-- Left Docked Code Group Tree Sidebar -->
      <aside v-show="groupPanelOpen" class="group-rail">
        <div class="rail-search-wrap">
          <div class="rail-search-box">
            <el-icon :size="14" class="rail-search-icon"><Search /></el-icon>
            <input
              v-model="groupSearch"
              type="text"
              class="rail-search-input"
              placeholder="快速定位代码组..."
            />
            <button
              v-if="groupSearch"
              type="button"
              class="rail-search-clear"
              title="清除"
              @click="groupSearch = ''"
            >
              ×
            </button>
          </div>
        </div>

        <div class="rail-section-quick">
          <button
            type="button"
            class="rail-row is-overview"
            :class="{ 'is-active': selectedGroupKey === 'all' }"
            @click="selectGroup('all')"
          >
            <span class="rail-overview-icon">
              <el-icon :size="14"><Collection /></el-icon>
            </span>
            <span class="rail-row-title">全部代码库</span>
            <span v-if="allReposCount !== null" class="rail-badge">{{ allReposCount }}</span>
          </button>

          <button
            v-if="hasRootRepos || selectedGroupKey === '__root__'"
            type="button"
            class="rail-row"
            :class="{ 'is-active': selectedGroupKey === '__root__' }"
            @click="selectGroup('__root__')"
          >
            <span class="rail-sub-icon">
              <el-icon :size="14"><Folder /></el-icon>
            </span>
            <span class="rail-row-title">未分组代码库</span>
          </button>
        </div>

        <div class="rail-section-head">
          <span class="rail-section-title">代码组目录</span>
          <div class="flex items-center gap-1.5">
            <span class="rail-section-count">{{ codeGroups.length }}</span>
            <button
              type="button"
              class="rail-icon-btn"
              title="刷新代码组"
              @click="loadCodeGroups"
            >
              <el-icon :size="13" :class="{ 'is-spin': loadingGroups }"><Refresh /></el-icon>
            </button>
          </div>
        </div>

        <div v-loading="loadingGroups" class="rail-tree-scroll">
          <div v-if="!loadingGroups && visibleTreeRows.length === 0" class="rail-empty">
            {{ groupSearch ? '没有匹配的代码组' : '当前组织暂无代码组' }}
          </div>

          <div
            v-for="row in visibleTreeRows"
            :key="row.group.id"
            class="rail-tree-item"
            :style="{ '--depth': row.level }"
          >
            <span v-if="row.level > 0" class="tree-guide-line" aria-hidden="true" />
            <button
              type="button"
              class="rail-row"
              :class="{
                'is-active': selectedGroupKey === row.group.id,
                'is-child': row.level > 0
              }"
              :style="{
                paddingLeft: `${10 + row.level * 16}px`
              }"
              :title="
                row.group.description
                  ? `${row.group.displayPath} — ${row.group.description}`
                  : row.group.displayPath
              "
              @click="selectGroup(row.group.id)"
            >
              <span
                v-if="hasAnyNestedGroup"
                class="tree-caret-slot"
                :class="{ 'is-clickable': row.hasChildren }"
                @click.stop="row.hasChildren && toggleTreeNode(row.group.id)"
              >
                <el-icon
                  v-if="row.hasChildren"
                  :size="11"
                  class="tree-caret"
                  :class="{ 'is-collapsed': !row.expanded }"
                >
                  <ArrowDown />
                </el-icon>
              </span>

              <span
                v-if="row.level === 0"
                class="group-avatar"
                :style="{
                  background: getGroupBadgeStyle(row.group.name).bg,
                  color: getGroupBadgeStyle(row.group.name).color,
                  borderColor: getGroupBadgeStyle(row.group.name).border
                }"
              >
                {{ getGroupInitial(row.group.name) }}
              </span>
              <span v-else class="rail-sub-icon">
                <el-icon :size="14">
                  <FolderOpened v-if="selectedGroupKey === row.group.id" />
                  <Folder v-else />
                </el-icon>
              </span>

              <span class="rail-row-text">
                <span class="rail-row-title">{{ row.group.name }}</span>
                <span v-if="groupSearch && row.group.displayPath !== row.group.name" class="rail-row-sub">
                  {{ row.group.displayPath }}
                </span>
              </span>

              <span
                v-if="row.group.repoCount !== undefined && row.group.repoCount > 0"
                class="rail-badge"
              >
                {{ row.group.repoCount }}
              </span>
            </button>
          </div>
        </div>
      </aside>

      <!-- Right Repository Pane -->
      <section class="content-pane">
        <div class="toolbar-row">
          <div class="flex items-center gap-2 flex-wrap">
            <el-tag
              v-if="selectedGroupObj || selectedGroupKey === '__root__'"
              type="primary"
              effect="light"
              closable
              @close="selectGroup('all')"
            >
              代码组：{{ selectedGroupObj ? selectedGroupObj.displayPath : '未分组代码库' }}
            </el-tag>

            <el-checkbox
              v-if="selectedGroupObj"
              v-model="includeSubgroups"
              size="small"
              @change="handleFilterChange"
            >
              包含子组
            </el-checkbox>

            <el-input
              v-model="filters.search"
              size="small"
              placeholder="搜索代码库名称或路径..."
              clearable
              style="width: 224px"
              :prefix-icon="Search"
              @input="handleSearchInput"
              @clear="handleFilterChange"
            />
            <el-select
              v-if="selectedGroupKey === 'all'"
              v-model="filters.orderBy"
              size="small"
              style="width: 132px"
              @change="handleFilterChange"
            >
              <el-option label="按最近活跃" value="last_activity_at" />
              <el-option label="按创建时间" value="created_at" />
              <el-option label="按仓库名称" value="name" />
              <el-option label="按路径排序" value="path" />
            </el-select>
            <el-radio-group v-model="filters.archivedMode" size="small" @change="handleFilterChange">
              <el-radio-button value="active">活跃库</el-radio-button>
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="archived">已归档</el-radio-button>
            </el-radio-group>
          </div>

          <div class="flex items-center gap-2.5">
            <el-radio-group v-model="filters.viewMode" size="small">
              <el-radio-button value="grouped">按组分类</el-radio-button>
              <el-radio-button value="flat">平铺列表</el-radio-button>
            </el-radio-group>
            <span class="text-xs text-slate-500 whitespace-nowrap font-mono-code">共 {{ total }} 个</span>
          </div>
        </div>

        <el-alert
          v-if="loadError"
          :title="loadError"
          type="warning"
          show-icon
          :closable="false"
          class="mb-3"
        >
          <template #default>
            <div class="flex items-center gap-2 mt-1">
              <el-button size="small" type="primary" @click="bindDialogVisible = true">更新云效 PAT 令牌</el-button>
              <el-button size="small" @click="loadRepos">重试加载</el-button>
            </div>
          </template>
        </el-alert>

        <!-- Unified Single-Header Grouped Table (eliminates duplicate table headers & card-in-card nesting) -->
        <div v-if="filters.viewMode === 'grouped'" class="pm-card repo-ledger-card">
          <div v-if="loading && repos.length === 0" class="p-6">
            <el-skeleton :rows="8" animated />
          </div>

          <div v-else class="repo-ledger-scroll" :class="{ 'is-dimmed': loading }">
            <table class="pm-grid-table pm-table-sticky-right" style="min-width: 820px">
              <colgroup>
                <col style="width: 380px" />
                <col style="width: 112px" />
                <col style="width: 142px" />
                <col style="width: 186px" />
              </colgroup>
              <thead>
                <tr>
                  <th>代码库</th>
                  <th>克隆地址</th>
                  <th>最近活跃</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!loading && groupedRepos.length === 0">
                  <td colspan="4" class="asset-empty-td">
                    <el-empty description="暂无匹配的代码库" :image-size="68" />
                  </td>
                </tr>

                <template v-for="grp in groupedRepos" :key="grp.groupKey">
                  <tr v-if="showGroupedHeaders" class="pm-group-header repo-group-row">
                    <td colspan="4">
                      <div class="repo-group-head-inline" @click="toggleRepoGroupCollapse(grp.groupKey)">
                        <div class="flex items-center gap-2 min-w-0">
                          <el-icon
                            :size="13"
                            class="collapse-chevron"
                            :class="{ 'is-closed': collapsedRepoGroups[grp.groupKey] }"
                          >
                            <ArrowDown />
                          </el-icon>
                          <span
                            class="group-avatar"
                            :style="{
                              background: getGroupBadgeStyle(grp.groupName).bg,
                              color: getGroupBadgeStyle(grp.groupName).color,
                              borderColor: getGroupBadgeStyle(grp.groupName).border
                            }"
                          >
                            {{ getGroupInitial(grp.groupName) }}
                          </span>
                          <span class="font-semibold text-[13px] text-slate-800 truncate">{{ grp.groupName }}</span>
                          <span class="count-pill">{{ grp.items.length }}</span>
                          <span v-if="grp.groupPath" class="font-mono-code text-[11.5px] text-slate-400 truncate hidden md:inline">
                            {{ grp.groupPath }}
                          </span>
                        </div>
                        <el-button
                          v-if="selectedGroupKey === 'all' && grp.items[0]"
                          link
                          type="primary"
                          size="small"
                          @click.stop="selectGroupFromRepo(grp.items[0])"
                        >
                          仅看此组
                        </el-button>
                      </div>
                    </td>
                  </tr>

                  <template v-if="!showGroupedHeaders || !collapsedRepoGroups[grp.groupKey]">
                    <tr
                      v-for="row in grp.items"
                      :key="row.id"
                      class="pm-grid-row"
                      @dblclick="openRepoDetail(row)"
                    >
                      <td class="pm-grid-cell">
                        <div class="py-0.5 min-w-0">
                          <div class="flex items-center gap-2 flex-wrap">
                            <button type="button" class="repo-name-btn" @click="openRepoDetail(row)">
                              {{ row.name }}
                            </button>
                            <el-tag
                              size="small"
                              :type="row.visibility === 'private' ? 'info' : 'success'"
                              effect="plain"
                            >
                              {{ visibilityLabel(row.visibility) }}
                            </el-tag>
                            <span
                              v-if="row.defaultBranch"
                              class="default-branch-pill font-mono-code"
                              title="默认分支"
                            >
                              {{ row.defaultBranch }}
                            </span>
                            <el-tag v-if="row.archived" size="small" type="warning">已归档</el-tag>
                          </div>
                          <div class="font-mono-code text-xs text-slate-400 mt-0.5 truncate" :title="row.pathWithNamespace">
                            {{ row.pathWithNamespace }}
                          </div>
                          <div v-if="row.description" class="text-xs text-slate-500 mt-0.5 truncate" :title="row.description">
                            {{ row.description }}
                          </div>
                        </div>
                      </td>

                      <td class="pm-grid-cell">
                        <el-popover
                          v-if="row.httpUrlToRepo || row.sshUrlToRepo"
                          trigger="click"
                          placement="bottom-end"
                          :width="368"
                        >
                          <template #reference>
                            <el-button size="small" plain :icon="CopyDocument" @click.stop>
                              克隆
                            </el-button>
                          </template>
                          <div class="clone-pop-body">
                            <div class="clone-pop-head">
                              <span class="clone-pop-title">克隆代码库</span>
                              <div class="clone-proto-switch">
                                <button
                                  type="button"
                                  class="clone-proto-btn"
                                  :class="{ 'is-active': resolveCloneProtocol(row) === 'https' }"
                                  :disabled="!row.httpUrlToRepo"
                                  @click="setCloneProtocol('https')"
                                >
                                  HTTPS
                                </button>
                                <button
                                  type="button"
                                  class="clone-proto-btn"
                                  :class="{ 'is-active': resolveCloneProtocol(row) === 'ssh' }"
                                  :disabled="!row.sshUrlToRepo"
                                  @click="setCloneProtocol('ssh')"
                                >
                                  SSH
                                </button>
                              </div>
                            </div>
                            <div class="clone-url-box font-mono-code" :title="activeCloneUrl(row)">
                              {{ activeCloneUrl(row) }}
                            </div>
                            <div class="clone-pop-actions">
                              <el-button
                                size="small"
                                :type="copiedFeedbackKey === `url-${row.id}` ? 'success' : 'default'"
                                :icon="copiedFeedbackKey === `url-${row.id}` ? Check : CopyDocument"
                                @click="
                                  copyText(
                                    activeCloneUrl(row),
                                    `${resolveCloneProtocol(row).toUpperCase()} 地址`,
                                    `url-${row.id}`
                                  )
                                "
                              >
                                {{ copiedFeedbackKey === `url-${row.id}` ? '已复制地址' : '复制地址' }}
                              </el-button>
                              <el-button
                                size="small"
                                :type="copiedFeedbackKey === `cmd-${row.id}` ? 'success' : 'primary'"
                                plain
                                :icon="copiedFeedbackKey === `cmd-${row.id}` ? Check : CopyDocument"
                                @click="
                                  copyText(
                                    `git clone ${activeCloneUrl(row)}`,
                                    'git clone 命令',
                                    `cmd-${row.id}`
                                  )
                                "
                              >
                                {{ copiedFeedbackKey === `cmd-${row.id}` ? '已复制命令' : '复制 git clone' }}
                              </el-button>
                            </div>
                          </div>
                        </el-popover>
                        <span v-else class="text-xs text-slate-400">—</span>
                      </td>

                      <td class="pm-grid-cell">
                        <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.lastActivityAt) }}</span>
                      </td>

                      <td class="pm-grid-cell">
                        <div class="asset-action-group">
                          <el-button link size="small" type="primary" :icon="View" @click="openRepoDetail(row)">
                            分支 / 提交 / MR
                          </el-button>
                          <a
                            :href="row.webUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="el-button el-button--primary el-button--small is-link"
                            style="text-decoration: none"
                          >
                            云效
                          </a>
                        </div>
                      </td>
                    </tr>
                  </template>
                </template>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Flat Table View -->
        <div v-else class="pm-card overflow-hidden flex-1 flex flex-col min-h-0">
          <div v-if="loading && repos.length === 0" class="p-6">
            <el-skeleton :rows="8" animated />
          </div>
          <el-table
            v-else
            :data="repos"
            size="small"
            height="100%"
            :class="{ 'is-dimmed': loading }"
            empty-text="暂无匹配的代码库"
            @row-dblclick="openRepoDetail"
          >
            <el-table-column label="代码库" min-width="250">
              <template #default="{ row }">
                <div class="py-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <button type="button" class="repo-name-btn" @click="openRepoDetail(row)">
                      {{ row.name }}
                    </button>
                    <el-tag size="small" :type="row.visibility === 'private' ? 'info' : 'success'" effect="plain">
                      {{ visibilityLabel(row.visibility) }}
                    </el-tag>
                    <span
                      v-if="row.defaultBranch"
                      class="default-branch-pill font-mono-code"
                      title="默认分支"
                    >
                      {{ row.defaultBranch }}
                    </span>
                    <el-tag v-if="row.archived" size="small" type="warning">已归档</el-tag>
                  </div>
                  <div class="font-mono-code text-xs text-slate-400 mt-0.5 truncate">
                    {{ row.pathWithNamespace }}
                  </div>
                  <div v-if="row.description" class="text-xs text-slate-500 mt-1 line-clamp-1">
                    {{ row.description }}
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="所属代码组" width="180">
              <template #default="{ row }">
                <button
                  type="button"
                  class="group-badge-btn"
                  :title="`点击筛选代码组：${row.groupName}`"
                  @click="selectGroupFromRepo(row)"
                >
                  <span
                    class="group-dot"
                    :style="{ background: getGroupBadgeStyle(row.groupName).color }"
                  />
                  <span class="truncate">{{ row.groupName }}</span>
                </button>
              </template>
            </el-table-column>

            <el-table-column label="克隆地址" width="112">
              <template #default="{ row }">
                <el-popover
                  v-if="row.httpUrlToRepo || row.sshUrlToRepo"
                  trigger="click"
                  placement="bottom-end"
                  :width="368"
                >
                  <template #reference>
                    <el-button size="small" plain :icon="CopyDocument" @click.stop>克隆</el-button>
                  </template>
                  <div class="clone-pop-body">
                    <div class="clone-pop-head">
                      <span class="clone-pop-title">克隆代码库</span>
                      <div class="clone-proto-switch">
                        <button
                          type="button"
                          class="clone-proto-btn"
                          :class="{ 'is-active': resolveCloneProtocol(row) === 'https' }"
                          :disabled="!row.httpUrlToRepo"
                          @click="setCloneProtocol('https')"
                        >
                          HTTPS
                        </button>
                        <button
                          type="button"
                          class="clone-proto-btn"
                          :class="{ 'is-active': resolveCloneProtocol(row) === 'ssh' }"
                          :disabled="!row.sshUrlToRepo"
                          @click="setCloneProtocol('ssh')"
                        >
                          SSH
                        </button>
                      </div>
                    </div>
                    <div class="clone-url-box font-mono-code" :title="activeCloneUrl(row)">
                      {{ activeCloneUrl(row) }}
                    </div>
                    <div class="clone-pop-actions">
                      <el-button
                        size="small"
                        :type="copiedFeedbackKey === `flat-url-${row.id}` ? 'success' : 'default'"
                        :icon="copiedFeedbackKey === `flat-url-${row.id}` ? Check : CopyDocument"
                        @click="
                          copyText(
                            activeCloneUrl(row),
                            `${resolveCloneProtocol(row).toUpperCase()} 地址`,
                            `flat-url-${row.id}`
                          )
                        "
                      >
                        {{ copiedFeedbackKey === `flat-url-${row.id}` ? '已复制地址' : '复制地址' }}
                      </el-button>
                      <el-button
                        size="small"
                        :type="copiedFeedbackKey === `flat-cmd-${row.id}` ? 'success' : 'primary'"
                        plain
                        :icon="copiedFeedbackKey === `flat-cmd-${row.id}` ? Check : CopyDocument"
                        @click="
                          copyText(
                            `git clone ${activeCloneUrl(row)}`,
                            'git clone 命令',
                            `flat-cmd-${row.id}`
                          )
                        "
                      >
                        {{ copiedFeedbackKey === `flat-cmd-${row.id}` ? '已复制命令' : '复制 git clone' }}
                      </el-button>
                    </div>
                  </div>
                </el-popover>
                <span v-else class="text-xs text-slate-400">—</span>
              </template>
            </el-table-column>

            <el-table-column label="最近活跃" width="142">
              <template #default="{ row }">
                <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.lastActivityAt) }}</span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="200">
              <template #default="{ row }">
                <div class="asset-action-group">
                  <el-button link size="small" type="primary" :icon="View" @click="openRepoDetail(row)">
                    分支 / 提交 / MR
                  </el-button>
                  <a
                    :href="row.webUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="el-button el-button--primary el-button--small is-link"
                    style="text-decoration: none"
                  >
                    云效
                  </a>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <div v-if="total > filters.perPage" class="pagination-row">
          <el-pagination
            background
            layout="total, prev, pager, next"
            :current-page="filters.page"
            :page-size="filters.perPage"
            :total="total"
            @current-change="handlePageChange"
          />
        </div>
      </section>
    </div>

    <!-- Repo Detail Drawer -->
    <AppDrawer
      v-model="drawerVisible"
      size="lg"
      :title="activeRepo?.name || '代码库详情'"
    >
      <template v-if="activeRepo">
        <div class="drawer-repo-meta">
          <div class="min-w-0">
            <div class="flex items-center gap-2 mb-1 flex-wrap">
              <el-tag size="small" type="primary" effect="plain">{{ activeRepo.groupName }}</el-tag>
              <span
                v-if="activeRepo.defaultBranch"
                class="default-branch-pill font-mono-code"
                title="默认分支"
              >
                {{ activeRepo.defaultBranch }}
              </span>
              <span class="font-mono-code text-xs text-slate-500 truncate">
                {{ activeRepo.pathWithNamespace }}
              </span>
            </div>
            <div v-if="activeRepo.description" class="text-xs text-slate-600">
              {{ activeRepo.description }}
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <el-popover
              v-if="activeRepo.httpUrlToRepo || activeRepo.sshUrlToRepo"
              trigger="click"
              placement="bottom-end"
              :width="368"
            >
              <template #reference>
                <el-button size="small" :icon="CopyDocument">克隆</el-button>
              </template>
              <div class="clone-pop-body">
                <div class="clone-pop-head">
                  <span class="clone-pop-title">克隆代码库</span>
                  <div class="clone-proto-switch">
                    <button
                      type="button"
                      class="clone-proto-btn"
                      :class="{ 'is-active': resolveCloneProtocol(activeRepo) === 'https' }"
                      :disabled="!activeRepo.httpUrlToRepo"
                      @click="setCloneProtocol('https')"
                    >
                      HTTPS
                    </button>
                    <button
                      type="button"
                      class="clone-proto-btn"
                      :class="{ 'is-active': resolveCloneProtocol(activeRepo) === 'ssh' }"
                      :disabled="!activeRepo.sshUrlToRepo"
                      @click="setCloneProtocol('ssh')"
                    >
                      SSH
                    </button>
                  </div>
                </div>
                <div class="clone-url-box font-mono-code" :title="activeCloneUrl(activeRepo)">
                  {{ activeCloneUrl(activeRepo) }}
                </div>
                <div class="clone-pop-actions">
                  <el-button
                    size="small"
                    :type="copiedFeedbackKey === `drawer-url-${activeRepo.id}` ? 'success' : 'default'"
                    :icon="copiedFeedbackKey === `drawer-url-${activeRepo.id}` ? Check : CopyDocument"
                    @click="
                      copyText(
                        activeCloneUrl(activeRepo),
                        `${resolveCloneProtocol(activeRepo).toUpperCase()} 地址`,
                        `drawer-url-${activeRepo.id}`
                      )
                    "
                  >
                    {{ copiedFeedbackKey === `drawer-url-${activeRepo.id}` ? '已复制地址' : '复制地址' }}
                  </el-button>
                  <el-button
                    size="small"
                    :type="copiedFeedbackKey === `drawer-cmd-${activeRepo.id}` ? 'success' : 'primary'"
                    plain
                    :icon="copiedFeedbackKey === `drawer-cmd-${activeRepo.id}` ? Check : CopyDocument"
                    @click="
                      copyText(
                        `git clone ${activeCloneUrl(activeRepo)}`,
                        'git clone 命令',
                        `drawer-cmd-${activeRepo.id}`
                      )
                    "
                  >
                    {{ copiedFeedbackKey === `drawer-cmd-${activeRepo.id}` ? '已复制命令' : '复制 git clone' }}
                  </el-button>
                </div>
              </div>
            </el-popover>
            <a
              :href="activeRepo.webUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="el-button el-button--small el-button--primary is-plain"
              style="text-decoration: none"
            >
              <el-icon class="mr-1"><Link /></el-icon>
              在云效打开
            </a>
          </div>
        </div>

        <el-tabs v-model="detailTab" class="mt-3">
          <el-tab-pane label="分支" name="branches">
            <div class="flex items-center justify-between gap-2 mb-3">
              <el-input
                v-model="branchSearch"
                placeholder="搜索分支名..."
                clearable
                size="small"
                style="width: 240px"
                @keyup.enter="loadBranches"
                @clear="loadBranches"
              />
              <el-button size="small" :icon="Refresh" :loading="loadingBranches" @click="loadBranches">
                刷新分支
              </el-button>
            </div>

            <el-table v-loading="loadingBranches" :data="branches" size="small" empty-text="暂无分支">
              <el-table-column label="分支名称" min-width="200">
                <template #default="{ row }">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-mono-code font-medium text-slate-800">{{ row.name }}</span>
                    <button
                      type="button"
                      class="branch-copy-btn"
                      :class="{ 'is-copied': copiedFeedbackKey === `br-${row.name}` }"
                      title="复制分支名"
                      @click.stop="copyText(row.name, '分支名', `br-${row.name}`)"
                    >
                      <el-icon :size="11">
                        <Check v-if="copiedFeedbackKey === `br-${row.name}`" />
                        <CopyDocument v-else />
                      </el-icon>
                    </button>
                    <el-tag v-if="row.defaultBranch" size="small" type="primary" effect="light">默认</el-tag>
                    <el-tag v-if="row.protected" size="small" type="warning" effect="plain">保护</el-tag>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="最新提交" min-width="230">
                <template #default="{ row }">
                  <div v-if="row.commit" class="text-xs">
                    <div class="text-slate-700 truncate" :title="row.commit.title">{{ row.commit.title }}</div>
                    <div class="text-slate-400 mt-0.5">
                      <span class="font-mono-code">{{ row.commit.shortId }}</span>
                      · {{ row.commit.authorName }} · {{ formatTime(row.commit.committedDate || row.commit.authoredDate) }}
                    </div>
                  </div>
                  <span v-else class="text-xs text-slate-400">-</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="146">
                <template #default="{ row }">
                  <div class="asset-action-group">
                    <el-button link type="primary" size="small" @click="jumpToBranchCommits(row.name)">
                      查看提交
                    </el-button>
                    <a
                      v-if="row.webUrl"
                      :href="row.webUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="el-button el-button--small el-button--primary is-link"
                      style="text-decoration: none"
                    >
                      云效
                    </a>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <el-tab-pane label="提交记录" name="commits">
            <div class="flex items-center justify-between gap-2 mb-3">
              <div class="flex items-center gap-2">
                <span class="text-xs text-slate-500">切换分支：</span>
                <el-select
                  v-model="selectedBranch"
                  size="small"
                  filterable
                  allow-create
                  placeholder="选择分支"
                  style="width: 220px"
                  @change="loadCommits"
                >
                  <el-option v-for="b in branches" :key="b.name" :label="b.name" :value="b.name" />
                </el-select>
              </div>
              <el-button size="small" :icon="Refresh" :loading="loadingCommits" @click="loadCommits">
                刷新提交
              </el-button>
            </div>

            <div v-loading="loadingCommits" class="commit-list">
              <el-empty v-if="!loadingCommits && commits.length === 0" description="暂无提交记录" :image-size="64" />
              <div v-for="c in commits" :key="c.id" class="commit-item">
                <div class="min-w-0 flex-1">
                  <div class="text-sm font-medium text-slate-800 break-words">{{ c.title }}</div>
                  <div class="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                    <span>{{ c.authorName }}</span>
                    <span>·</span>
                    <span class="font-mono-code">{{ formatTime(c.committedDate || c.authoredDate) }}</span>
                    <template v-if="c.stats">
                      <span class="text-emerald-600 font-mono-code">+{{ c.stats.additions }}</span>
                      <span class="text-rose-600 font-mono-code">-{{ c.stats.deletions }}</span>
                    </template>
                  </div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <el-button
                    size="small"
                    plain
                    class="font-mono-code"
                    @click="copyText(c.id, 'Commit SHA')"
                  >
                    {{ c.shortId }}
                  </el-button>
                  <a
                    v-if="c.webUrl"
                    :href="c.webUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="el-button el-button--small el-button--primary is-link"
                    style="text-decoration: none"
                  >
                    查看
                  </a>
                </div>
              </div>
            </div>
          </el-tab-pane>

          <el-tab-pane label="合并请求 (MR)" name="mrs">
            <div class="flex items-center justify-between gap-2 mb-3">
              <el-radio-group v-model="mrState" size="small" @change="loadMrs">
                <el-radio-button value="all">全部</el-radio-button>
                <el-radio-button value="opened">开启中</el-radio-button>
                <el-radio-button value="merged">已合并</el-radio-button>
                <el-radio-button value="closed">已关闭</el-radio-button>
              </el-radio-group>
              <el-button size="small" :icon="Refresh" :loading="loadingMrs" @click="loadMrs">
                刷新 MR
              </el-button>
            </div>

            <el-table v-loading="loadingMrs" :data="mrs" size="small" empty-text="暂无合并请求">
              <el-table-column label="标题与分支" min-width="280">
                <template #default="{ row }">
                  <div>
                    <div class="font-medium text-slate-800">
                      <span v-if="row.localId" class="font-mono-code text-slate-400 mr-1">!{{ row.localId }}</span>
                      {{ row.title }}
                    </div>
                    <div class="mr-branch-row">
                      <span class="mr-branch-pill font-mono-code">{{ row.sourceBranch }}</span>
                      <span class="mr-branch-arrow">→</span>
                      <span class="mr-branch-pill font-mono-code">{{ row.targetBranch }}</span>
                      <span
                        v-if="row.ahead != null || row.behind != null"
                        class="mr-delta-badge font-mono-code"
                        title="源分支相对目标分支领先 / 落后提交数"
                      >
                        <span v-if="row.ahead != null" class="text-emerald-600">+{{ row.ahead }}</span>
                        <span v-if="row.ahead != null && row.behind != null" class="text-slate-300 mx-0.5">/</span>
                        <span v-if="row.behind != null" class="text-amber-600">-{{ row.behind }}</span>
                      </span>
                    </div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="90">
                <template #default="{ row }">
                  <el-tag size="small" :type="mrStateMeta(row.state).type" effect="light">
                    {{ mrStateMeta(row.state).label }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="发起人" width="110">
                <template #default="{ row }">
                  <span class="text-xs text-slate-600">{{ row.authorName || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="更新时间" width="135">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-500">{{ formatTime(row.updatedAt || row.createdAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="76">
                <template #default="{ row }">
                  <div class="asset-action-group">
                    <a
                      v-if="row.webUrl"
                      :href="row.webUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="el-button el-button--small el-button--primary is-link"
                      style="text-decoration: none"
                    >
                      评审
                    </a>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </template>
    </AppDrawer>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :existing-binding="auth.user?.yunxiaoBinding"
      :enterprise-config="enterpriseConfig"
      @saved="handleBoundSaved"
    />
  </div>
</template>

<style scoped>
.yunxiao-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.page-header {
  padding: 15px 24px 13px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.page-sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

/* Full-bleed split workspace: docked left rail + spacious right canvas */
.workspace-split {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.group-rail {
  width: 264px;
  flex-shrink: 0;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.rail-search-wrap {
  padding: 12px 12px 8px;
}

.rail-search-box {
  position: relative;
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  background: oklch(0.962 0.006 250);
  border: 1px solid transparent;
  transition:
    background-color 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo);
}

.rail-search-box:focus-within {
  background: #ffffff;
  border-color: oklch(0.7 0.14 258);
  box-shadow: 0 0 0 3px oklch(0.6 0.2 258 / 0.1);
}

.rail-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
  margin-right: 7px;
}

.rail-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-primary);
  font-family: inherit;
}

.rail-search-input::placeholder {
  color: var(--text-muted);
}

.rail-search-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.rail-search-clear:hover {
  color: var(--text-primary);
}

.rail-section-quick {
  padding: 2px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-section-head {
  padding: 8px 14px 6px;
  border-top: 1px solid oklch(0.945 0.006 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.rail-section-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.rail-section-count {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.rail-icon-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.rail-icon-btn:hover {
  background: oklch(0.94 0.01 250);
  color: var(--text-primary);
}

.is-spin {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.rail-tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-tree-item {
  position: relative;
}

.tree-guide-line {
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(10px + var(--depth) * 16px - 10px);
  width: 1px;
  background: oklch(0.92 0.008 250);
  pointer-events: none;
}

.rail-row {
  position: relative;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.rail-row.is-child {
  min-height: 33px;
  font-size: 12.5px;
}

.rail-row:hover {
  background: oklch(0.965 0.008 250);
  color: var(--text-primary);
}

.rail-row.is-active {
  background: oklch(0.955 0.025 256);
  color: var(--brand-primary);
  font-weight: 600;
}

.rail-row.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--brand-primary);
}

.tree-caret-slot {
  width: 14px;
  height: 18px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  margin-right: -3px;
  color: var(--text-muted);
  border-radius: 4px;
}

.tree-caret-slot.is-clickable:hover {
  background: oklch(0.9 0.015 250);
  color: var(--text-primary);
}

.tree-caret {
  transition: transform 150ms var(--ease-out-expo);
}

.tree-caret.is-collapsed {
  transform: rotate(-90deg);
}

.rail-overview-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: oklch(0.945 0.012 250);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.rail-row.is-active .rail-overview-icon {
  background: var(--brand-primary);
  color: #ffffff;
}

.group-avatar {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  letter-spacing: -0.02em;
}

.rail-sub-icon {
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-row.is-active .rail-sub-icon {
  color: var(--brand-primary);
}

.rail-row-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.rail-row-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-row-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 1px;
}

.rail-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: oklch(0.95 0.008 250);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.rail-row.is-active .rail-badge {
  background: #ffffff;
  color: var(--brand-primary);
}

.rail-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

.content-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 16px 22px 18px;
  display: flex;
  flex-direction: column;
}

.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: oklch(0.94 0.012 250);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.repo-ledger-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.repo-ledger-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  transition: opacity 150ms var(--ease-out-expo);
}

.repo-ledger-scroll.is-dimmed,
.is-dimmed {
  opacity: 0.58;
}

.repo-group-row td {
  padding: 6px 12px !important;
}

.repo-group-head-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  user-select: none;
}

.collapse-chevron {
  color: var(--text-muted);
  transition: transform 150ms var(--ease-out-expo);
  flex-shrink: 0;
}

.collapse-chevron.is-closed {
  transform: rotate(-90deg);
}

.group-badge-btn {
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.004 250);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 120ms, color 120ms, background-color 120ms;
}

.group-badge-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.group-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.repo-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--brand-primary);
  cursor: pointer;
  text-align: left;
}

.repo-name-btn:hover {
  text-decoration: underline;
}

.pagination-row {
  display: flex;
  justify-content: flex-end;
  padding-top: 12px;
}

.drawer-repo-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
}

.commit-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 120px;
}

.commit-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
}

.default-branch-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  background: oklch(0.96 0.008 250);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1;
}

.clone-pop-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.clone-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.clone-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.clone-proto-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 6px;
  background: oklch(0.955 0.008 250);
  border: 1px solid var(--border-subtle);
}

.clone-proto-btn {
  border: none;
  background: transparent;
  padding: 2px 9px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.clone-proto-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.clone-proto-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.clone-url-box {
  padding: 7px 10px;
  border-radius: 7px;
  background: oklch(0.972 0.006 250);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-primary);
  word-break: break-all;
  line-height: 1.45;
  user-select: all;
}

.clone-pop-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.branch-copy-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.branch-copy-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.branch-copy-btn.is-copied {
  background: #f0fdf4;
  color: #16a34a;
}

.mr-branch-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.mr-branch-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  background: oklch(0.965 0.008 250);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.35;
}

.mr-branch-arrow {
  color: var(--text-muted);
  font-size: 11px;
}

.mr-delta-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: oklch(0.975 0.005 250);
  border: 1px solid var(--border-subtle);
  font-size: 10.5px;
}
</style>
