<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Clock,
  CopyDocument,
  Document,
  Download,
  Menu,
  Search,
  Tickets
} from '@element-plus/icons-vue'
import {
  HELP_RELEASE_TYPE_LIST,
  getHelpReleaseTypeMeta,
  type HelpExportFormat,
  type HelpReleaseType,
  type PublicHelpCategoryNodeDTO,
  type PublicHelpDocDetailDTO,
  type PublicHelpExportJobDTO,
  type PublicHelpPortalDTO,
  type PublicHelpReleaseDTO
} from '@proj-manager/shared'
import { publicHelpApi } from '@/api/help'
import HelpMarkdownRenderer from '@/components/help/HelpMarkdownRenderer.vue'
import PublicDocTreeNav from '@/components/help/PublicDocTreeNav.vue'
import PublicHelpSearchModal from '@/components/help/PublicHelpSearchModal.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'
import { copyText } from '@/utils/clipboard'
import gridflowLogo from '@/assets/gridflow-logo.svg'

const route = useRoute()
const router = useRouter()

const token = computed(() => String(route.params.token || ''))
const routeSlug = computed(() => String(route.params.slug || ''))
const pageMode = computed<'doc' | 'changelog' | 'exports'>(() => {
  if (route.name === 'public-help-changelog') return 'changelog'
  if (route.name === 'public-help-exports') return 'exports'
  return 'doc'
})

const portalLoading = ref(true)
const portalError = ref('')
const portal = ref<PublicHelpPortalDTO | null>(null)

const docLoading = ref(false)
const currentDoc = ref<PublicHelpDocDetailDTO | null>(null)

const changelogLoading = ref(false)
const releases = ref<PublicHelpReleaseDTO[]>([])
const changelogType = ref<'ALL' | HelpReleaseType>('ALL')
const changelogKeyword = ref('')

// 目录树展开状态
const expandedMap = reactive<Record<number, boolean>>({})
const mobileNavOpen = ref(false)
const searchModalOpen = ref(false)

// ScrollSpy 当前高亮锚点
const activeAnchor = ref('')
const mainScrollRef = ref<HTMLElement | null>(null)

// 导出任务抽屉与 SSE 实时进度
const exportDrawerOpen = ref(false)
const exportJobs = ref<PublicHelpExportJobDTO[]>([])
const exportRetentionDays = ref(7)
const creatingExport = ref<HelpExportFormat | null>(null)
let exportEventSource: EventSource | null = null
let exportPollTimer: number | null = null

const hasPendingExports = computed(() =>
  exportJobs.value.some((j) => j.status === 'queued' || j.status === 'running')
)

const filteredReleases = computed(() => {
  const kw = changelogKeyword.value.trim().toLowerCase()
  return releases.value.filter((r) => {
    if (changelogType.value !== 'ALL' && r.releaseType !== changelogType.value) return false
    if (!kw) return true
    return `${r.version} ${r.title} ${r.summary} ${r.highlights.join(' ')}`.toLowerCase().includes(kw)
  })
})

function collectCategoryIds(nodes: PublicHelpCategoryNodeDTO[], out: number[] = []): number[] {
  for (const n of nodes) {
    out.push(n.id)
    collectCategoryIds(n.children, out)
  }
  return out
}

function expandPathToSlug(nodes: PublicHelpCategoryNodeDTO[], slug: string): boolean {
  const lower = slug.toLowerCase()
  for (const n of nodes) {
    const direct = n.docs.some((d) => d.slug.toLowerCase() === lower)
    const nested = expandPathToSlug(n.children, slug)
    if (direct || nested) {
      expandedMap[n.id] = true
      return true
    }
  }
  return false
}

function initExpandedState(tree: PublicHelpCategoryNodeDTO[]) {
  const walk = (nodes: PublicHelpCategoryNodeDTO[]) => {
    for (const n of nodes) {
      if (expandedMap[n.id] === undefined) {
        expandedMap[n.id] = n.isDefaultOpen
      }
      walk(n.children)
    }
  }
  walk(tree)
  if (routeSlug.value) {
    expandPathToSlug(tree, routeSlug.value)
  }
}

function toggleAllCategories(expand: boolean) {
  if (!portal.value) return
  for (const id of collectCategoryIds(portal.value.docTree)) {
    expandedMap[id] = expand
  }
}

function handleToggleCategory(id: number) {
  expandedMap[id] = !(expandedMap[id] ?? true)
}

async function loadPortal() {
  if (!token.value) return
  portalLoading.value = true
  portalError.value = ''
  try {
    const data = await publicHelpApi.fetchPortal(token.value)
    portal.value = data
    initExpandedState(data.docTree)
    updateDocumentTitle()

    // 若访问根入口 /r/:token 且有文档，自动重定向到首篇文档
    if (route.name === 'public-help-root' && data.firstDocSlug) {
      await router.replace({
        name: 'public-help-doc',
        params: { token: token.value, slug: data.firstDocSlug }
      })
      return
    }

    if (pageMode.value === 'doc' && routeSlug.value) {
      await loadDoc(routeSlug.value)
    } else if (pageMode.value === 'changelog') {
      await loadChangelog()
    } else if (pageMode.value === 'exports') {
      await loadExportJobs()
    }
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '该帮助中心链接无效或已停用'
    portalError.value = msg
  } finally {
    portalLoading.value = false
  }
}

async function loadDoc(slug: string) {
  if (!token.value || !slug) return
  docLoading.value = true
  try {
    const detail = await publicHelpApi.fetchDoc(token.value, slug)
    currentDoc.value = detail
    if (portal.value) expandPathToSlug(portal.value.docTree, slug)
    activeAnchor.value = detail.headings[0]?.anchor || ''
    updateDocumentTitle()
    await nextTick()
    if (route.hash) {
      const targetId = decodeURIComponent(route.hash.slice(1))
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else {
      window.scrollTo({ top: 0 })
    }
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '未找到该篇文档'
    ElMessage.warning(msg)
    currentDoc.value = null
  } finally {
    docLoading.value = false
  }
}

async function loadChangelog() {
  if (!token.value) return
  changelogLoading.value = true
  try {
    const res = await publicHelpApi.fetchChangelog(token.value)
    releases.value = res.items
    updateDocumentTitle()
    await nextTick()
    if (route.hash) {
      document.getElementById(route.hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  } finally {
    changelogLoading.value = false
  }
}

function updateDocumentTitle() {
  if (!portal.value) return
  const s = portal.value.site
  if (pageMode.value === 'changelog') {
    document.title = `更新日志 · ${s.productLine} (${s.customerName})`
  } else if (pageMode.value === 'exports') {
    document.title = `导出任务 · ${s.productLine} (${s.customerName})`
  } else if (currentDoc.value) {
    document.title = `${currentDoc.value.title} · ${s.productLine} (${s.customerName})`
  } else {
    document.title = `${s.productLine} 帮助中心 · ${s.customerName}`
  }
}

// ---- 导出任务 + SSE 实时进度 + 轮询兜底 ----
function stopExportStream() {
  if (exportEventSource) {
    exportEventSource.close()
    exportEventSource = null
  }
  if (exportPollTimer) {
    window.clearTimeout(exportPollTimer)
    exportPollTimer = null
  }
}

function scheduleExportPoll() {
  if (exportPollTimer || !hasPendingExports.value) return
  exportPollTimer = window.setTimeout(async () => {
    exportPollTimer = null
    if (!token.value || !hasPendingExports.value) return
    try {
      const res = await publicHelpApi.listExportJobs(token.value)
      exportJobs.value = res.items
      if (hasPendingExports.value) scheduleExportPoll()
    } catch {
      scheduleExportPoll()
    }
  }, 3000)
}

function startExportStream() {
  if (!token.value || !hasPendingExports.value) {
    stopExportStream()
    return
  }
  if (exportEventSource && exportEventSource.readyState !== EventSource.CLOSED) {
    return
  }
  stopExportStream()
  try {
    const es = new EventSource(publicHelpApi.getExportStreamUrl(token.value))
    exportEventSource = es
    es.addEventListener('jobs', (evt: MessageEvent) => {
      try {
        const payload = JSON.parse(evt.data) as { items?: PublicHelpExportJobDTO[] }
        if (Array.isArray(payload.items)) {
          exportJobs.value = payload.items
        }
      } catch {
        // ignore parse error
      }
    })
    es.addEventListener('done', () => {
      stopExportStream()
    })
    es.onerror = () => {
      es.close()
      exportEventSource = null
      if (hasPendingExports.value) scheduleExportPoll()
    }
  } catch {
    scheduleExportPoll()
  }
}

async function loadExportJobs() {
  if (!token.value) return
  try {
    const res = await publicHelpApi.listExportJobs(token.value)
    exportJobs.value = res.items
    exportRetentionDays.value = res.retentionDays
    if (hasPendingExports.value) startExportStream()
  } catch {
    // ignore
  }
}

async function triggerExport(format: HelpExportFormat) {
  if (!token.value) return
  creatingExport.value = format
  try {
    const res = await publicHelpApi.createExportJob(token.value, format)
    exportJobs.value = res.items
    exportRetentionDays.value = res.retentionDays
    if (pageMode.value !== 'exports') {
      exportDrawerOpen.value = true
    }
    startExportStream()
    ElMessage.success(`已发起 ${format === 'pdf' ? 'PDF' : 'Markdown'} 整本手册导出，正在生成...`)
  } finally {
    creatingExport.value = null
  }
}

function handleExportCommand(cmd: string) {
  if (cmd === 'pdf' || cmd === 'md') {
    void triggerExport(cmd)
  } else if (cmd === 'jobs') {
    exportDrawerOpen.value = true
    void loadExportJobs()
  }
}

function downloadExportJob(job: PublicHelpExportJobDTO) {
  const url = publicHelpApi.getExportDownloadUrl(token.value, job.id)
  window.location.assign(url)
}

function exportStatusLabel(status: PublicHelpExportJobDTO['status']): string {
  return (
    {
      queued: '排队中',
      running: '生成中',
      ready: '可下载',
      failed: '生成失败',
      expired: '已过期'
    }[status] ?? status
  )
}

// ---- 导航交互 ----
function goDoc(slug: string, hash?: string) {
  mobileNavOpen.value = false
  void router.push({
    name: 'public-help-doc',
    params: { token: token.value, slug },
    hash: hash ? `#${hash}` : undefined
  })
}

function goDocsTab() {
  mobileNavOpen.value = false
  const slug = currentDoc.value?.slug || portal.value?.firstDocSlug
  if (slug) {
    goDoc(slug)
  } else {
    void router.push({ name: 'public-help-root', params: { token: token.value } })
  }
}

function goChangelogTab(releaseId?: number) {
  mobileNavOpen.value = false
  void router.push({
    name: 'public-help-changelog',
    params: { token: token.value },
    hash: releaseId ? `#release-${releaseId}` : undefined
  })
}

function scrollToAnchor(anchor: string) {
  const el = document.getElementById(anchor)
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    activeAnchor.value = anchor
  }
}

async function copyCurrentUrl() {
  await copyText(window.location.href)
  ElMessage.success('当前页面链接已复制')
}

function handleWindowScroll() {
  if (pageMode.value === 'doc' && currentDoc.value?.headings.length) {
    let current = currentDoc.value.headings[0].anchor
    for (const h of currentDoc.value.headings) {
      const el = document.getElementById(h.anchor)
      if (el && el.getBoundingClientRect().top <= 110) {
        current = h.anchor
      }
    }
    activeAnchor.value = current
  } else if (pageMode.value === 'changelog' && filteredReleases.value.length) {
    let current = `release-${filteredReleases.value[0].id}`
    for (const r of filteredReleases.value) {
      const id = `release-${r.id}`
      const el = document.getElementById(id)
      if (el && el.getBoundingClientRect().top <= 120) {
        current = id
      }
    }
    activeAnchor.value = current
  }
}

function handleGlobalShortcut(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    searchModalOpen.value = true
  }
}

watch(token, () => {
  stopExportStream()
  void loadPortal()
})

watch(
  () => [route.name, route.params.slug],
  () => {
    if (!portal.value) return
    if (pageMode.value === 'doc' && routeSlug.value) {
      void loadDoc(routeSlug.value)
    } else if (pageMode.value === 'changelog') {
      void loadChangelog()
    } else if (pageMode.value === 'exports') {
      void loadExportJobs()
    }
  }
)

onMounted(() => {
  void loadPortal()
  void loadExportJobs()
  window.addEventListener('scroll', handleWindowScroll, { passive: true })
  window.addEventListener('keydown', handleGlobalShortcut)
})

onBeforeUnmount(() => {
  stopExportStream()
  window.removeEventListener('scroll', handleWindowScroll)
  window.removeEventListener('keydown', handleGlobalShortcut)
})
</script>

<template>
  <div class="pub-root">
    <!-- 56px 吸顶现代玻璃拟态顶栏 -->
    <header class="pub-header">
      <div class="pub-header-inner">
        <div class="pub-header-left">
          <button
            v-if="portal"
            type="button"
            class="pub-mobile-menu-btn"
            aria-label="打开文档目录"
            @click="mobileNavOpen = true"
          >
            <el-icon :size="18"><Menu /></el-icon>
          </button>

          <button type="button" class="pub-brand" @click="goDocsTab">
            <img :src="gridflowLogo" alt="GridFlow" class="pub-brand-logo" />
            <span class="pub-brand-product">{{ portal?.site.productLine || '帮助中心' }}</span>
            <span v-if="portal?.site.customerName" class="pub-brand-sep">/</span>
            <span v-if="portal?.site.customerName" class="pub-customer-badge">
              {{ portal.site.customerName }}
            </span>
          </button>

          <!-- 顶栏一级主 Tab：帮助文档 | 更新日志（告别沉底 2480px） -->
          <nav v-if="portal" class="pub-main-tabs" aria-label="帮助中心视图切换">
            <button
              type="button"
              class="pub-main-tab"
              :class="{ 'is-active': pageMode === 'doc' }"
              @click="goDocsTab"
            >
              <el-icon :size="14"><Document /></el-icon>
              <span>帮助文档</span>
            </button>
            <button
              type="button"
              class="pub-main-tab"
              :class="{ 'is-active': pageMode === 'changelog' }"
              @click="goChangelogTab()"
            >
              <el-icon :size="14"><Tickets /></el-icon>
              <span>更新日志</span>
            </button>
          </nav>
        </div>

        <div v-if="portal" class="pub-header-right">
          <button type="button" class="pub-search-trigger" @click="searchModalOpen = true">
            <el-icon :size="14"><Search /></el-icon>
            <span class="pub-search-placeholder">搜索文档与日志...</span>
            <kbd class="pub-search-kbd">⌘K</kbd>
          </button>

          <button type="button" class="pub-mobile-search-btn" aria-label="搜索" @click="searchModalOpen = true">
            <el-icon :size="17"><Search /></el-icon>
          </button>

          <el-dropdown trigger="click" @command="handleExportCommand">
            <button type="button" class="pub-export-btn">
              <el-icon :size="14"><Download /></el-icon>
              <span class="pub-export-text">导出手册</span>
              <span v-if="hasPendingExports" class="pub-pending-dot" />
              <el-icon :size="12" class="pub-export-arrow"><ArrowDown /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="pdf" :disabled="creatingExport !== null">
                  导出整本 PDF（带封面目录）
                </el-dropdown-item>
                <el-dropdown-item command="md" :disabled="creatingExport !== null">
                  导出整本 Markdown
                </el-dropdown-item>
                <el-dropdown-item divided command="jobs">
                  查看导出记录{{ hasPendingExports ? '（生成中...）' : '' }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>

          <el-tooltip content="复制当前页面链接" placement="bottom">
            <button type="button" class="pub-icon-btn" aria-label="复制链接" @click="copyCurrentUrl">
              <el-icon :size="15"><CopyDocument /></el-icon>
            </button>
          </el-tooltip>
        </div>
      </div>
    </header>

    <!-- 加载 / 错误态 -->
    <div v-if="portalLoading" class="pub-state-page">
      <div class="pub-state-card">正在加载帮助中心...</div>
    </div>

    <div v-else-if="portalError" class="pub-state-page">
      <div class="pub-state-card is-error">
        <h2>无法访问帮助中心</h2>
        <p>{{ portalError }}</p>
      </div>
    </div>

    <!-- 主三栏文档布局 -->
    <div v-else-if="portal" class="pub-shell">
      <!-- 桌面常驻左侧目录栏 -->
      <aside class="pub-sidebar">
        <div class="pub-sidebar-head">
          <span class="pub-sidebar-title">文档目录</span>
          <div class="pub-sidebar-tools">
            <button type="button" class="pub-mini-btn" @click="toggleAllCategories(true)">展开</button>
            <button type="button" class="pub-mini-btn" @click="toggleAllCategories(false)">收起</button>
          </div>
        </div>

        <nav class="pub-sidebar-nav" aria-label="文档目录">
          <PublicDocTreeNav
            v-if="portal.docTree.length > 0"
            :nodes="portal.docTree"
            :active-slug="pageMode === 'doc' ? (currentDoc?.slug || routeSlug) : ''"
            :expanded-map="expandedMap"
            @select-doc="(slug) => goDoc(slug)"
            @toggle-node="handleToggleCategory"
          />
          <div v-else class="pub-nav-empty">暂无已发布文档</div>
        </nav>

        <div class="pub-sidebar-foot">
          <button
            type="button"
            class="pub-foot-link"
            :class="{ 'is-active': pageMode === 'changelog' }"
            @click="goChangelogTab()"
          >
            <el-icon :size="14"><Tickets /></el-icon>
            <span>查看版本更新日志</span>
          </button>
        </div>
      </aside>

      <!-- 中间正文内容区 -->
      <main ref="mainScrollRef" class="pub-main">
        <!-- 1) 文档阅读视图 -->
        <template v-if="pageMode === 'doc'">
          <div v-if="docLoading" class="pub-article-loading">正在加载文档内容...</div>

          <article v-else-if="currentDoc" class="pub-article">
            <div v-if="currentDoc.categoryPath.length > 0" class="pub-breadcrumb">
              {{ currentDoc.categoryPath.join(' / ') }}
            </div>

            <h1 class="pub-article-title">{{ currentDoc.title }}</h1>

            <p v-if="currentDoc.summary" class="pub-article-summary">{{ currentDoc.summary }}</p>

            <div class="pub-article-meta">
              <span>
                <el-icon :size="13"><Clock /></el-icon>
                最后更新：{{ dayjs(currentDoc.updatedAt).format('YYYY-MM-DD HH:mm') }}
              </span>
              <span>预计阅读 {{ currentDoc.readingMinutes }} 分钟</span>
              <span v-if="currentDoc.sourceScope === 'SITE'" class="pub-meta-tag">专属文档</span>
            </div>

            <HelpMarkdownRenderer
              :content="currentDoc.content"
              :doc-title="currentDoc.title"
              :share-token="token"
              :doc-index="portal.docIndex"
              @navigate-doc="goDoc"
            />

            <footer class="pub-pager">
              <button
                v-if="currentDoc.prevDoc"
                type="button"
                class="pub-pager-card"
                @click="goDoc(currentDoc.prevDoc.slug)"
              >
                <span class="pub-pager-dir">
                  <el-icon :size="12"><ArrowLeft /></el-icon> 上一篇
                </span>
                <strong class="pub-pager-name">{{ currentDoc.prevDoc.title }}</strong>
              </button>
              <div v-else />

              <button
                v-if="currentDoc.nextDoc"
                type="button"
                class="pub-pager-card is-next"
                @click="goDoc(currentDoc.nextDoc.slug)"
              >
                <span class="pub-pager-dir">
                  下一篇 <el-icon :size="12"><ArrowRight /></el-icon>
                </span>
                <strong class="pub-pager-name">{{ currentDoc.nextDoc.title }}</strong>
              </button>
            </footer>
          </article>

          <div v-else class="pub-empty-article">
            <h2>欢迎使用 {{ portal.site.name }} 帮助中心</h2>
            <p>{{ portal.site.description || '当前站点暂未发布帮助文档，可前往查看版本更新日志。' }}</p>
            <el-button type="primary" @click="goChangelogTab()">查看版本更新日志</el-button>
          </div>
        </template>

        <!-- 2) 更新日志时间轴视图 -->
        <template v-else-if="pageMode === 'changelog'">
          <section class="pub-changelog">
            <div class="pub-changelog-head">
              <div class="pub-breadcrumb">RELEASE NOTES</div>
              <h1 class="pub-article-title">{{ portal.site.name }} 更新日志</h1>
              <p v-if="portal.site.description" class="pub-changelog-sub">{{ portal.site.description }}</p>
            </div>

            <div class="pub-changelog-toolbar">
              <div class="pub-type-pills">
                <button
                  type="button"
                  class="pub-type-pill"
                  :class="{ 'is-active': changelogType === 'ALL' }"
                  @click="changelogType = 'ALL'"
                >
                  全部版本
                </button>
                <button
                  v-for="t in HELP_RELEASE_TYPE_LIST"
                  :key="t.value"
                  type="button"
                  class="pub-type-pill"
                  :class="{ 'is-active': changelogType === t.value }"
                  @click="changelogType = t.value"
                >
                  {{ t.label }}
                </button>
              </div>
              <el-input
                v-model="changelogKeyword"
                placeholder="筛选版本号或更新要点..."
                clearable
                style="width: 220px"
                size="small"
              >
                <template #prefix>
                  <el-icon><Search /></el-icon>
                </template>
              </el-input>
            </div>

            <div v-if="changelogLoading" class="pub-article-loading">正在加载更新日志...</div>

            <div v-else-if="filteredReleases.length === 0" class="pub-empty-article">
              <p>暂无符合条件的版本发布记录</p>
            </div>

            <div v-else class="pub-timeline">
              <section
                v-for="(rel, rIdx) in filteredReleases"
                :id="`release-${rel.id}`"
                :key="rel.id"
                class="pub-release-card"
                :class="{ 'is-latest': rIdx === 0 }"
              >
                <span class="pub-tl-dot" aria-hidden="true" />
                <div class="pub-release-head">
                  <div class="pub-release-badges">
                    <span class="pub-release-ver font-mono-code">{{ rel.version }}</span>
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
                    <span v-if="rIdx === 0" class="pub-latest-tag">最新版本</span>
                    <span v-if="rel.isInherited" class="pub-meta-tag">产线通用升级</span>
                  </div>
                  <time class="pub-release-date font-mono-code">{{ rel.releaseDate }}</time>
                </div>

                <h2 class="pub-release-title">{{ rel.title }}</h2>
                <p v-if="rel.summary" class="pub-release-summary">{{ rel.summary }}</p>

                <ul v-if="rel.highlights.length > 0" class="pub-release-points">
                  <li v-for="(pt, idx) in rel.highlights" :key="idx">{{ pt }}</li>
                </ul>
              </section>
            </div>
          </section>
        </template>

        <!-- 3) 独立导出任务页兼容 (/r/:token/export-jobs) -->
        <template v-else>
          <section class="pub-exports-page">
            <div class="pub-breadcrumb">DOCUMENT EXPORTS</div>
            <h1 class="pub-article-title">文档导出任务</h1>
            <p class="pub-changelog-sub">
              导出任务将在后台打包本站点全部已发布文档，生成完成后文件保留 {{ exportRetentionDays }} 天。
            </p>

            <div class="pub-export-launch-row">
              <el-button type="primary" :loading="creatingExport === 'pdf'" @click="triggerExport('pdf')">
                <el-icon><Download /></el-icon>
                <span>立即导出 PDF 手册</span>
              </el-button>
              <el-button :loading="creatingExport === 'md'" @click="triggerExport('md')">
                导出 Markdown 源码
              </el-button>
            </div>

            <div v-if="exportJobs.length === 0" class="pub-export-empty-card">
              <p>当前浏览器还没有发起过导出任务，点击上方按钮即可生成整本帮助手册。</p>
            </div>

            <div v-else class="pub-export-job-list">
              <div v-for="job in exportJobs" :key="job.id" class="pub-export-job-card">
                <div class="pub-job-info">
                  <div class="pub-job-top">
                    <strong>{{ job.format === 'pdf' ? 'PDF 整本手册' : 'Markdown 源码合集' }}</strong>
                    <span class="pub-job-status" :class="`is-${job.status}`">{{ exportStatusLabel(job.status) }}</span>
                  </div>
                  <small>创建于 {{ dayjs(job.createdAt).format('YYYY-MM-DD HH:mm') }}</small>
                  <el-progress
                    v-if="job.status === 'running' || job.status === 'queued'"
                    :percentage="job.progress"
                    :stroke-width="6"
                    style="margin-top: 8px; max-width: 280px"
                  />
                  <small v-if="job.errorMessage" style="color: var(--status-danger-fg)">
                    {{ job.errorMessage }}
                  </small>
                </div>
                <div class="pub-job-actions">
                  <el-button v-if="job.status === 'ready'" type="primary" size="small" @click="downloadExportJob(job)">
                    下载文件
                  </el-button>
                  <el-button
                    v-else-if="job.status === 'failed' || job.status === 'expired'"
                    size="small"
                    @click="triggerExport(job.format)"
                  >
                    重新导出
                  </el-button>
                </div>
              </div>
            </div>
          </section>
        </template>
      </main>

      <!-- 右侧本页目录 TOC（ScrollSpy） -->
      <aside
        v-if="(pageMode === 'doc' && currentDoc && currentDoc.headings.length > 0) || (pageMode === 'changelog' && filteredReleases.length > 0)"
        class="pub-toc"
      >
        <div class="pub-toc-title">{{ pageMode === 'doc' ? '本页目录' : '版本导航' }}</div>
        <nav v-if="pageMode === 'doc' && currentDoc" class="pub-toc-list">
          <a
            v-for="h in currentDoc.headings"
            :key="h.anchor"
            :href="`#${h.anchor}`"
            class="pub-toc-link"
            :class="{ 'is-h3': h.level === 3, 'is-active': activeAnchor === h.anchor }"
            @click.prevent="scrollToAnchor(h.anchor)"
          >
            {{ h.title }}
          </a>
        </nav>
        <nav v-else-if="pageMode === 'changelog'" class="pub-toc-list">
          <a
            v-for="r in filteredReleases"
            :key="r.id"
            :href="`#release-${r.id}`"
            class="pub-toc-link"
            :class="{ 'is-active': activeAnchor === `release-${r.id}` }"
            @click.prevent="scrollToAnchor(`release-${r.id}`)"
          >
            <span class="font-mono-code">{{ r.version }}</span> · {{ r.releaseDate }}
          </a>
        </nav>
      </aside>
    </div>

    <!-- 移动端侧滑抽屉目录 -->
    <el-drawer
      v-model="mobileNavOpen"
      direction="ltr"
      size="290px"
      modal-class="pm-overlay-backdrop"
      :title="portal ? `${portal.site.productLine} · 目录` : '文档目录'"
    >
      <div v-if="portal" class="pub-mobile-drawer-body">
        <div class="pub-mobile-tabs">
          <button
            type="button"
            class="pub-main-tab"
            :class="{ 'is-active': pageMode === 'doc' }"
            @click="goDocsTab"
          >
            帮助文档
          </button>
          <button
            type="button"
            class="pub-main-tab"
            :class="{ 'is-active': pageMode === 'changelog' }"
            @click="goChangelogTab()"
          >
            更新日志
          </button>
        </div>

        <PublicDocTreeNav
          :nodes="portal.docTree"
          :active-slug="pageMode === 'doc' ? (currentDoc?.slug || routeSlug) : ''"
          :expanded-map="expandedMap"
          @select-doc="(slug) => goDoc(slug)"
          @toggle-node="handleToggleCategory"
        />
      </div>
    </el-drawer>

    <!-- 导出任务右侧抽屉（不打断阅读上下文） -->
    <AppDrawer v-model="exportDrawerOpen" title="帮助手册导出任务" size="sm" lock-scroll>
      <div class="pub-export-drawer">
        <p class="pub-changelog-sub" style="margin-top: 0">
          整本手册后台打包生成，进度实时刷新，文件保留 {{ exportRetentionDays }} 天。
        </p>

        <div class="pub-export-launch-row">
          <el-button type="primary" :loading="creatingExport === 'pdf'" @click="triggerExport('pdf')">
            导出 PDF
          </el-button>
          <el-button :loading="creatingExport === 'md'" @click="triggerExport('md')">
            导出 Markdown
          </el-button>
        </div>

        <div v-if="exportJobs.length === 0" class="pub-export-empty-card">
          暂无导出记录，点击上方按钮即可生成整本帮助手册。
        </div>

        <div v-else class="pub-export-job-list">
          <div v-for="job in exportJobs" :key="job.id" class="pub-export-job-card">
            <div class="pub-job-info">
              <div class="pub-job-top">
                <strong>{{ job.format === 'pdf' ? 'PDF 整本手册' : 'Markdown 合集' }}</strong>
                <span class="pub-job-status" :class="`is-${job.status}`">{{ exportStatusLabel(job.status) }}</span>
              </div>
              <small>{{ dayjs(job.createdAt).format('YYYY-MM-DD HH:mm') }}</small>
              <el-progress
                v-if="job.status === 'running' || job.status === 'queued'"
                :percentage="job.progress"
                :stroke-width="6"
                style="margin-top: 8px"
              />
              <small v-if="job.errorMessage" style="color: var(--status-danger-fg)">
                {{ job.errorMessage }}
              </small>
            </div>
            <div class="pub-job-actions">
              <el-button v-if="job.status === 'ready'" type="primary" size="small" @click="downloadExportJob(job)">
                下载
              </el-button>
              <el-button
                v-else-if="job.status === 'failed' || job.status === 'expired'"
                size="small"
                @click="triggerExport(job.format)"
              >
                重试
              </el-button>
            </div>
          </div>
        </div>
      </div>
    </AppDrawer>

    <!-- ⌘K 全局全文搜索弹窗 -->
    <PublicHelpSearchModal
      v-model="searchModalOpen"
      :share-token="token"
      @select-doc="goDoc"
      @select-release="goChangelogTab"
    />
  </div>
</template>

<style scoped>
.pub-root {
  min-height: 100vh;
  background: #ffffff;
  color: var(--text-primary);
}

.pub-header {
  position: sticky;
  top: 0;
  z-index: 40;
  height: 52px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border-subtle);
}

.pub-header-inner {
  max-width: 1440px;
  height: 100%;
  margin: 0 auto;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.pub-header-left {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}

.pub-mobile-menu-btn,
.pub-mobile-search-btn {
  display: none;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.pub-brand {
  border: none;
  background: transparent;
  padding: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  min-width: 0;
}

.pub-brand-logo {
  width: 24px;
  height: 24px;
  object-fit: contain;
  flex-shrink: 0;
}

.pub-brand-product {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.015em;
  white-space: nowrap;
}

.pub-brand-sep {
  color: var(--border-strong);
  font-weight: 400;
}

.pub-customer-badge {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  white-space: nowrap;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pub-main-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.pub-main-tab {
  border: none;
  background: transparent;
  padding: 4px 11px;
  border-radius: 5px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  transition: all 120ms ease;
}

.pub-main-tab:hover {
  color: var(--text-primary);
}

.pub-main-tab.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.pub-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.pub-search-trigger {
  width: 216px;
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.pub-search-trigger:hover {
  border-color: var(--border-strong);
  background: var(--surface-card);
  color: var(--text-primary);
}

.pub-search-placeholder {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pub-search-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
}

.pub-export-btn {
  height: 32px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  position: relative;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
}

.pub-export-btn:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pub-pending-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #16a34a;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.25);
}

.pub-icon-btn {
  width: 32px;
  height: 32px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease;
}

.pub-icon-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.pub-state-page {
  min-height: calc(100vh - 56px);
  display: grid;
  place-items: center;
  padding: 24px;
}

.pub-state-card {
  max-width: 440px;
  padding: 28px 32px;
  border-radius: 14px;
  border: 1px solid var(--border-subtle);
  text-align: center;
  color: var(--text-secondary);
}

.pub-state-card h2 {
  margin: 0 0 8px;
  font-size: 18px;
  color: var(--text-primary);
}

/* 经典三栏阅读布局 */
.pub-shell {
  max-width: 1440px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: 268px minmax(0, 1fr) 224px;
  align-items: start;
}

.pub-sidebar {
  position: sticky;
  top: 52px;
  height: calc(100vh - 52px);
  border-right: 1px solid var(--border-subtle);
  background: var(--surface-sidebar);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pub-sidebar-head {
  padding: 14px 16px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border-subtle);
}

.pub-sidebar-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.pub-sidebar-tools {
  display: inline-flex;
  gap: 6px;
}

.pub-mini-btn {
  border: none;
  background: transparent;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
}

.pub-mini-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.pub-sidebar-nav {
  flex: 1;
  overflow-y: auto;
  padding: 12px 10px 24px;
}

.pub-nav-empty {
  padding: 20px 10px;
  font-size: 13px;
  color: var(--text-muted);
}

.pub-sidebar-foot {
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
}

.pub-foot-link {
  width: 100%;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}

.pub-foot-link:hover,
.pub-foot-link.is-active {
  border-color: oklch(0.82 0.07 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pub-main {
  min-width: 0;
  padding: 32px 44px 80px;
}

.pub-article,
.pub-changelog,
.pub-exports-page {
  max-width: 780px;
  margin: 0 auto;
}

.pub-article-loading {
  padding: 64px 0;
  text-align: center;
  color: var(--text-muted);
  font-size: 14px;
}

.pub-breadcrumb {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 8px;
  letter-spacing: 0.02em;
}

.pub-article-title {
  margin: 0 0 12px;
  font-size: 26px;
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: -0.025em;
  color: var(--text-primary);
}

.pub-article-summary {
  margin: 0 0 16px;
  padding: 10px 14px;
  border-radius: 0 8px 8px 0;
  background: var(--surface-canvas);
  border-left: 3px solid var(--brand-primary);
  font-size: 14px;
  color: var(--text-secondary);
  line-height: 1.65;
}

.pub-article-meta {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding-bottom: 18px;
  margin-bottom: 22px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-muted);
}

.pub-article-meta > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.pub-meta-tag {
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  background: #f1f5f9;
  color: #475569;
}

.pub-pager {
  margin-top: 44px;
  padding-top: 22px;
  border-top: 1px solid var(--border-subtle);
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.pub-pager-card {
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  border-radius: 10px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.pub-pager-card:hover {
  border-color: var(--brand-primary);
  box-shadow: 0 4px 14px oklch(0.2 0.02 255 / 0.06);
}

.pub-pager-card.is-next {
  text-align: right;
  align-items: flex-end;
}

.pub-pager-dir {
  font-size: 11.5px;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.pub-pager-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.pub-empty-article {
  max-width: 560px;
  margin: 48px auto;
  padding: 36px 28px;
  border-radius: 14px;
  border: 1px dashed var(--border-default);
  text-align: center;
  color: var(--text-secondary);
}

/* Changelog 时间轴 */
.pub-changelog-sub {
  margin: 0 0 18px;
  font-size: 14px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.pub-changelog-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 22px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.pub-type-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pub-type-pill {
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  padding: 4px 11px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}

.pub-type-pill.is-active {
  background: var(--brand-soft);
  border-color: oklch(0.8 0.08 258);
  color: var(--brand-primary);
  font-weight: 600;
}

.pub-timeline {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding-left: 22px;
  border-left: 1px solid var(--border-subtle);
  margin-left: 6px;
}

.pub-release-card {
  position: relative;
  padding: 18px 20px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  scroll-margin-top: 76px;
  transition: border-color 140ms ease;
}

.pub-release-card:hover {
  border-color: var(--border-default);
}

.pub-release-card.is-latest {
  border-color: oklch(0.84 0.06 258);
}

.pub-tl-dot {
  position: absolute;
  left: -28px;
  top: 22px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--surface-card);
  border: 2px solid var(--border-strong);
}

.pub-release-card.is-latest .pub-tl-dot {
  background: var(--brand-primary);
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 3px var(--brand-soft);
}

.pub-latest-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pub-release-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.pub-release-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pub-release-ver {
  font-size: 14px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 6px;
  background: oklch(0.955 0.01 250);
  color: var(--text-primary);
}

.pub-release-date {
  font-size: 12.5px;
  color: var(--text-muted);
}

.pub-release-title {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}

.pub-release-summary {
  margin: 0 0 12px;
  font-size: 14px;
  color: var(--text-secondary);
  line-height: 1.65;
}

.pub-release-points {
  margin: 0;
  padding-left: 20px;
  color: var(--text-primary);
  font-size: 14px;
  line-height: 1.75;
}

.pub-release-points li {
  margin-bottom: 4px;
}

/* 导出任务 */
.pub-export-launch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 18px;
}

.pub-export-empty-card {
  padding: 28px 20px;
  border-radius: 10px;
  border: 1px dashed var(--border-default);
  background: oklch(0.99 0.003 250);
  color: var(--text-muted);
  font-size: 13.5px;
  text-align: center;
}

.pub-export-job-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pub-export-job-card {
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.pub-job-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pub-job-top {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
}

.pub-job-info small {
  font-size: 12px;
  color: var(--text-muted);
}

.pub-job-status {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
}

.pub-job-status.is-queued,
.pub-job-status.is-running {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.pub-job-status.is-ready {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.pub-job-status.is-failed {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.pub-job-status.is-expired {
  background: #f1f5f9;
  color: #64748b;
}

/* 右侧 TOC */
.pub-toc {
  position: sticky;
  top: 52px;
  max-height: calc(100vh - 52px);
  overflow-y: auto;
  padding: 28px 18px 40px 8px;
}

.pub-toc-title {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  margin-bottom: 10px;
  padding-left: 12px;
}

.pub-toc-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  border-left: 1px solid var(--border-subtle);
}

.pub-toc-link {
  padding: 3px 0 3px 12px;
  margin-left: -1px;
  border-left: 2px solid transparent;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-secondary);
  text-decoration: none;
  transition: color 120ms ease, border-color 120ms ease;
}

.pub-toc-link.is-h3 {
  padding-left: 22px;
  font-size: 12px;
  color: var(--text-muted);
}

.pub-toc-link:hover {
  color: var(--text-primary);
}

.pub-toc-link.is-active {
  color: var(--brand-primary);
  font-weight: 600;
  border-left-color: var(--brand-primary);
}

.pub-mobile-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

/* 响应式：平板隐藏右侧 TOC，手机隐藏左侧目录改为汉堡抽屉 + 单行 56px 顶栏 */
@media (max-width: 1200px) {
  .pub-shell {
    grid-template-columns: 256px minmax(0, 1fr);
  }
  .pub-toc {
    display: none;
  }
  .pub-main {
    padding: 28px 28px 64px;
  }
}

@media (max-width: 900px) {
  .pub-header-inner {
    padding: 0 12px;
    gap: 8px;
  }
  .pub-mobile-menu-btn,
  .pub-mobile-search-btn {
    display: grid;
  }
  .pub-main-tabs,
  .pub-search-trigger,
  .pub-brand-sep,
  .pub-customer-badge,
  .pub-export-text,
  .pub-export-arrow {
    display: none;
  }
  .pub-export-btn {
    padding: 0 10px;
  }
  .pub-shell {
    grid-template-columns: minmax(0, 1fr);
  }
  .pub-sidebar {
    display: none;
  }
  .pub-main {
    padding: 20px 16px 56px;
  }
  .pub-article-title {
    font-size: 24px;
  }
  .pub-pager {
    grid-template-columns: 1fr;
  }
}
</style>
