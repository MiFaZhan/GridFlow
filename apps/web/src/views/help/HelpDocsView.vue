<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  CopyDocument,
  Delete,
  Document,
  DocumentCopy,
  Download,
  Edit,
  Expand,
  Fold,
  FolderAdd,
  Grid,
  Link,
  MoreFilled,
  Picture,
  Plus,
  Refresh,
  Search,
  Setting,
  TopRight,
  VideoCamera,
  View,
  Warning
} from '@element-plus/icons-vue'
import {
  getHelpDocStatusMeta,
  type HelpBrokenMdLinkDTO,
  type HelpCategoryStatus,
  type HelpDocCategoryDTO,
  type HelpDocDetailDTO,
  type HelpDocListItemDTO,
  type HelpDocStatus,
  type HelpExportFormat,
  type HelpSiteDTO,
  type PublicHelpExportJobDTO
} from '@proj-manager/shared'
import { helpApi, publicHelpApi } from '@/api/help'
import { useAuthStore } from '@/stores/auth'
import { useMarkdownSplitSync } from '@/composables/useMarkdownSplitSync'
import HelpMarkdownRenderer from '@/components/help/HelpMarkdownRenderer.vue'
import HelpSpaceOutlineTree, { type SpaceOutlineNode } from '@/components/help/HelpSpaceOutlineTree.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'
import { copyText } from '@/utils/clipboard'
import {
  HELP_PREVIEW_STORAGE_KEY,
  buildPublicHelpUrl,
  extractMarkdownHeadings,
  titleToSlug,
  type HelpPreviewPayload
} from '@/utils/help'

interface CatTreeSelectNode {
  value: number
  label: string
  disabled?: boolean
  children?: CatTreeSelectNode[]
}

const LAST_SPACE_KEY = 'pm_help_last_space_v2'

const route = useRoute()
const auth = useAuthStore()
const canManage = computed(() => auth.can('help:doc:manage'))

// ---- 空间（知识库）与基础数据 ----
const loadingSpace = ref(false)
const sites = ref<HelpSiteDTO[]>([])
const categories = ref<HelpDocCategoryDTO[]>([])
const spaceDocs = ref<HelpDocListItemDTO[]>([])
const publicBaseUrl = ref('')

const activeSpace = ref<string>(localStorage.getItem(LAST_SPACE_KEY) || '')
const spacePopoverOpen = ref(false)
const spaceSearch = ref('')
const includeInherited = ref(true)
const railCollapsed = ref(false)
const railWasCollapsedBeforeEdit = ref(false)
const outlineKeyword = ref('')
const outlineStatus = ref<'all' | HelpDocStatus>('all')
const expandedMap = reactive<Record<number, boolean>>({})

// 主画布模式：'reader' | 'editor' | 'batch'
const canvasMode = ref<'reader' | 'editor' | 'batch'>('reader')

// 当前选中阅读的文档详情 & 滚动锚点
const loadingDoc = ref(false)
const activeDoc = ref<HelpDocDetailDTO | null>(null)
const readerScrollRef = ref<HTMLDivElement | null>(null)
const activeTocAnchor = ref('')

// ---- 后台快捷导出抽屉（复用公开端导出任务与 SSE） ----
const exportDrawerOpen = ref(false)
const exportJobs = ref<PublicHelpExportJobDTO[]>([])
const exportRetentionDays = ref(7)
const creatingExport = ref<HelpExportFormat | null>(null)
let exportEventSource: EventSource | null = null
let exportPollTimer: number | null = null

// ---- 原地编辑器状态 ----
const editorSaving = ref(false)
const editorView = ref<'edit' | 'split' | 'preview'>('split')
const syncScroll = ref(true)
const compactSplitMedia = ref(true)
const propsDrawerOpen = ref(false)
const editingDocId = ref<number | null>(null)
const docLinkPopoverOpen = ref(false)
const docLinkQuery = ref('')
const uploadingImage = ref(false)
const uploadingVideo = ref(false)
const videoUploadProgress = ref(0)
const isDragOver = ref(false)

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const previewScrollRef = ref<HTMLDivElement | null>(null)
const imageInputRef = ref<HTMLInputElement | null>(null)
const videoInputRef = ref<HTMLInputElement | null>(null)

const editorForm = reactive({
  siteId: null as number | null,
  categoryId: null as number | null,
  title: '',
  slug: '',
  summary: '',
  content: '',
  status: 'DRAFT' as HelpDocStatus,
  sortOrder: 0,
  isPinned: false,
  internalNote: ''
})
const editorInitialSnapshot = ref('')

const editorCurrentSnapshot = computed(() => JSON.stringify(editorForm))
const isEditorDirty = computed(
  () =>
    canvasMode.value === 'editor' &&
    Boolean(editorInitialSnapshot.value) &&
    editorCurrentSnapshot.value !== editorInitialSnapshot.value
)

// ---- 批量管理模式状态 ----
const batchSelectedIds = ref<number[]>([])
const batchTargetCatId = ref<number | null>(null)
const batchKeyword = ref('')

// ---- 栏目编辑弹窗 ----
const catDialogOpen = ref(false)
const catSubmitting = ref(false)
const editingCatId = ref<number | null>(null)
const catForm = reactive({
  name: '',
  slug: '',
  parentId: null as number | null,
  siteId: null as number | null,
  sortOrder: 0,
  status: 'ACTIVE' as HelpCategoryStatus,
  isDefaultOpen: true
})

// ---- 断链巡检弹窗 ----
const brokenDialogOpen = ref(false)
const brokenLoading = ref(false)
const brokenFixing = ref(false)
const brokenLinks = ref<HelpBrokenMdLinkDTO[]>([])

// ---- 派生计算 ----
const sitesByProductLine = computed(() => {
  const map = new Map<string, HelpSiteDTO[]>()
  for (const s of sites.value) {
    const arr = map.get(s.productLine) ?? []
    arr.push(s)
    map.set(s.productLine, arr)
  }
  return [...map.entries()]
})

const filteredSpacesByLine = computed(() => {
  const kw = spaceSearch.value.trim().toLowerCase()
  if (!kw) return sitesByProductLine.value
  return sitesByProductLine.value
    .map(
      ([line, list]) =>
        [
          line,
          list.filter((s) => `${s.productLine} ${s.customerName} ${s.name}`.toLowerCase().includes(kw))
        ] as [string, HelpSiteDTO[]]
    )
    .filter(([, list]) => list.length > 0)
})

const currentSiteObj = computed(() =>
  activeSpace.value && activeSpace.value !== 'global'
    ? sites.value.find((s) => String(s.id) === activeSpace.value) ?? null
    : null
)

const isCustomCustomerSite = computed(() => Boolean(currentSiteObj.value && !currentSiteObj.value.isGeneral))

const spaceTargetSiteId = computed<number | null>(() =>
  activeSpace.value === 'global' ? null : currentSiteObj.value?.id ?? null
)

const spaceCategories = computed(() => {
  const target = spaceTargetSiteId.value
  return categories.value.filter((c) => c.allowedSiteIds.includes(target) || c.siteId === target)
})

const filteredSpaceDocs = computed(() => {
  const kw = outlineKeyword.value.trim().toLowerCase()
  return spaceDocs.value.filter((d) => {
    if (outlineStatus.value !== 'all' && d.status !== outlineStatus.value) return false
    if (!kw) return true
    return `${d.title} ${d.slug} ${d.summary}`.toLowerCase().includes(kw)
  })
})

const spaceDocStats = computed(() => ({
  total: spaceDocs.value.length,
  published: spaceDocs.value.filter((d) => d.status === 'PUBLISHED').length,
  draft: spaceDocs.value.filter((d) => d.status === 'DRAFT').length,
  archived: spaceDocs.value.filter((d) => d.status === 'ARCHIVED').length
}))

// 构建左侧「栏目 + 旗下文档」一体大纲树（防御性兜底：若文档归属了旧/非标准栏目也纳入树中避免静默消失）
const outlineTree = computed<SpaceOutlineNode[]>(() => {
  const byId = new Map(categories.value.map((c) => [c.id, c]))
  const keepCatIds = new Set(spaceCategories.value.map((c) => c.id))
  for (const d of filteredSpaceDocs.value) {
    if (!keepCatIds.has(d.categoryId) && byId.has(d.categoryId)) {
      let cur: number | null = d.categoryId
      while (cur !== null && !keepCatIds.has(cur) && byId.has(cur)) {
        keepCatIds.add(cur)
        cur = byId.get(cur)?.parentId ?? null
      }
    }
  }
  const cats = categories.value
    .filter((c) => keepCatIds.has(c.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
  const catIds = new Set(cats.map((c) => c.id))
  const docsByCat = new Map<number, HelpDocListItemDTO[]>()

  for (const d of filteredSpaceDocs.value) {
    const arr = docsByCat.get(d.categoryId) ?? []
    arr.push(d)
    docsByCat.set(d.categoryId, arr)
  }

  const childrenByParent = new Map<number | null, HelpDocCategoryDTO[]>()
  for (const c of cats) {
    const p = c.parentId !== null && catIds.has(c.parentId) ? c.parentId : null
    const arr = childrenByParent.get(p) ?? []
    arr.push(c)
    childrenByParent.set(p, arr)
  }

  const hasFilter = Boolean(outlineKeyword.value.trim()) || outlineStatus.value !== 'all'

  const build = (parentId: number | null): SpaceOutlineNode[] => {
    const list = childrenByParent.get(parentId) ?? []
    const out: SpaceOutlineNode[] = []
    for (const c of list) {
      const children = build(c.id)
      const docs = docsByCat.get(c.id) ?? []
      if (hasFilter && docs.length === 0 && children.length === 0) continue
      out.push({ category: c, docs, children })
    }
    return out
  }

  return build(null)
})

// 展平大纲顺序用于底部的「上一篇 / 下一篇」翻页
const flatOutlineDocs = computed<HelpDocListItemDTO[]>(() => {
  const out: HelpDocListItemDTO[] = []
  const walk = (nodes: SpaceOutlineNode[]) => {
    for (const n of nodes) {
      out.push(...n.docs)
      walk(n.children)
    }
  }
  walk(outlineTree.value)
  return out
})

const adjacentDocs = computed(() => {
  if (!activeDoc.value) return { prev: null as HelpDocListItemDTO | null, next: null as HelpDocListItemDTO | null }
  const idx = flatOutlineDocs.value.findIndex((d) => d.id === activeDoc.value!.id)
  if (idx < 0) return { prev: null, next: null }
  return {
    prev: idx > 0 ? flatOutlineDocs.value[idx - 1] : null,
    next: idx < flatOutlineDocs.value.length - 1 ? flatOutlineDocs.value[idx + 1] : null
  }
})

// 统计当前大纲所有非单篇扁平的栏目 id，用于一键全部展开/收起
const collapsibleCatIds = computed<number[]>(() => {
  const ids: number[] = []
  const walk = (nodes: SpaceOutlineNode[]) => {
    for (const n of nodes) {
      const singleSame =
        n.children.length === 0 &&
        n.docs.length === 1 &&
        n.docs[0].title.trim().toLowerCase() === n.category.name.trim().toLowerCase()
      if (!singleSame) ids.push(n.category.id)
      walk(n.children)
    }
  }
  walk(outlineTree.value)
  return ids
})

const allCatsExpanded = computed(() => {
  if (collapsibleCatIds.value.length === 0) return true
  return collapsibleCatIds.value.every((id) => expandedMap[id] !== false)
})

const activeDocHeadings = computed(() =>
  activeDoc.value ? extractMarkdownHeadings(activeDoc.value.content) : []
)

const activeDocReadingMinutes = computed(() => {
  if (!activeDoc.value) return 1
  const text = (activeDoc.value.content || '').replace(/```[\s\S]*?```/g, '').replace(/[#>*`_\-[\]()!]/g, '')
  const cnChars = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const words = (text.match(/[a-zA-Z0-9]+/g) ?? []).length
  return Math.max(1, Math.ceil((cnChars + words) / 380))
})

const docIndexForLinks = computed(() =>
  spaceDocs.value.map((d) => ({ slug: d.slug, title: d.title }))
)

const activeDocIsInherited = computed(() => {
  if (!activeDoc.value || !currentSiteObj.value) return false
  return activeDoc.value.siteId !== currentSiteObj.value.id
})

const activeDocScopeLabel = computed(() => {
  if (!activeDoc.value) return ''
  if (activeDoc.value.siteId === null) return '全局通用'
  const srcSite = sites.value.find((s) => s.id === activeDoc.value!.siteId)
  if (!srcSite) return activeDoc.value.siteName || '站点文档'
  return srcSite.isGeneral ? `${srcSite.productLine}通用基线` : `${srcSite.customerName}专版`
})

const editorScopeSummary = computed(() => {
  if (editorForm.siteId === null) return '全局文档'
  const s = sites.value.find((x) => x.id === editorForm.siteId)
  return s ? `${s.productLine} · ${s.customerName}` : '站点文档'
})

const editorCategoryName = computed(() => {
  if (!editorForm.categoryId) return '未选栏目'
  return categories.value.find((c) => c.id === editorForm.categoryId)?.name || '已选栏目'
})

const hasPendingExports = computed(() =>
  exportJobs.value.some((j) => j.status === 'queued' || j.status === 'running')
)

const editorCategoryTreeOptions = computed<CatTreeSelectNode[]>(() => {
  const target = editorForm.siteId
  const compatible = new Set<number>()
  for (const c of categories.value) {
    if (c.allowedSiteIds.includes(target)) compatible.add(c.id)
  }
  const keepIds = new Set<number>(compatible)
  if (editorForm.categoryId) keepIds.add(editorForm.categoryId)
  const byId = new Map(categories.value.map((c) => [c.id, c]))
  for (const id of [...keepIds]) {
    let cur = byId.get(id)?.parentId ?? null
    while (cur !== null && !keepIds.has(cur)) {
      keepIds.add(cur)
      cur = byId.get(cur)?.parentId ?? null
    }
  }
  const childrenByParent = new Map<number | null, HelpDocCategoryDTO[]>()
  for (const c of categories.value) {
    if (!keepIds.has(c.id)) continue
    const arr = childrenByParent.get(c.parentId) ?? []
    arr.push(c)
    childrenByParent.set(c.parentId, arr)
  }
  const build = (parentId: number | null): CatTreeSelectNode[] => {
    return (childrenByParent.get(parentId) ?? [])
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
      .map((c) => {
        const ok = compatible.has(c.id)
        const children = build(c.id)
        return {
          value: c.id,
          label: `${c.name}${c.customerName ? `（${c.customerName}）` : ''}${!ok ? ' [范围不匹配]' : ''}`,
          disabled: !ok,
          children: children.length > 0 ? children : undefined
        }
      })
  }
  return build(null)
})

const editorAudienceHint = computed(() => {
  if (editorForm.siteId === null) {
    return '全局文档：发布后所有产线客户均可见（同 slug 时会被通用版或专版覆写）。'
  }
  const s = sites.value.find((x) => x.id === editorForm.siteId)
  if (!s) return ''
  if (s.status !== 'ACTIVE') return '当前所选站点已停用，重新启用后客户才可查看。'
  if (s.isGeneral) {
    return s.sharedAudienceNames.length > 0
      ? `产线通用基线：同步面向 ${s.sharedAudienceNames.join('、')} 等 ${s.sharedAudienceNames.length} 个客户专版。`
      : `产线通用基线：同产线客户专版将自动继承。`
  }
  return `客户专版：仅「${s.productLine} / ${s.customerName}」可见（同 slug 优先覆盖通用版）。`
})

const filteredDocsForInsert = computed(() => {
  const kw = docLinkQuery.value.trim().toLowerCase()
  return spaceDocs.value
    .filter((d) => !kw || d.title.toLowerCase().includes(kw) || d.slug.toLowerCase().includes(kw))
    .slice(0, 15)
})

const batchOwnDocs = computed(() => {
  const kw = batchKeyword.value.trim().toLowerCase()
  return spaceDocs.value.filter((d) => {
    const owned = activeSpace.value === 'global' ? d.siteId === null : d.siteId === currentSiteObj.value?.id
    if (!owned) return false
    if (!kw) return true
    return `${d.title} ${d.slug} ${d.categoryPath}`.toLowerCase().includes(kw)
  })
})

const batchSelectedRows = computed(() =>
  batchOwnDocs.value.filter((d) => batchSelectedIds.value.includes(d.id))
)

const batchAllowedCategories = computed(() => {
  if (batchSelectedRows.value.length === 0) return []
  const scopes = [...new Set(batchSelectedRows.value.map((r) => r.siteId))]
  return categories.value.filter(
    (c) => c.status === 'ACTIVE' && scopes.every((sid) => c.allowedSiteIds.includes(sid))
  )
})

const fixableBrokenCount = computed(() => brokenLinks.value.filter((i) => i.matchedTargetSlug).length)

// ---- 展开控制 ----
function expandCategoryAncestors(categoryId: number) {
  const byId = new Map(categories.value.map((c) => [c.id, c]))
  let cur: number | null = categoryId
  while (cur !== null && byId.has(cur)) {
    expandedMap[cur] = true
    cur = byId.get(cur)?.parentId ?? null
  }
}

function toggleAllCats() {
  const next = !allCatsExpanded.value
  for (const id of collapsibleCatIds.value) {
    expandedMap[id] = next
  }
}

function handleToggleCat(catId: number) {
  const cur = expandedMap[catId]
  const cat = categories.value.find((c) => c.id === catId)
  const effective = cur !== undefined ? cur : (cat?.isDefaultOpen ?? true)
  expandedMap[catId] = !effective
}

// ---- 数据加载 ----
async function loadBaseMeta() {
  const [siteRes, catRes, settingsRes] = await Promise.all([
    helpApi.listSites(),
    helpApi.listCategories(),
    helpApi.getSettings()
  ])
  sites.value = siteRes.items
  categories.value = catRes.items
  publicBaseUrl.value = settingsRes.publicBaseUrl || ''

  const qSite = typeof route.query.siteId === 'string' ? route.query.siteId : ''
  if (qSite && (qSite === 'global' || sites.value.some((s) => String(s.id) === qSite))) {
    activeSpace.value = qSite
  } else if (
    !activeSpace.value ||
    (activeSpace.value !== 'global' && !sites.value.some((s) => String(s.id) === activeSpace.value))
  ) {
    const sorted = [...sites.value].sort(
      (a, b) => b.publishedDocCount - a.publishedDocCount || (b.isGeneral ? 1 : 0) - (a.isGeneral ? 1 : 0)
    )
    activeSpace.value = sorted[0] ? String(sorted[0].id) : 'global'
  }
}

async function loadSpaceDocs(autoSelectFirst = true) {
  if (!activeSpace.value) return
  loadingSpace.value = true
  try {
    localStorage.setItem(LAST_SPACE_KEY, activeSpace.value)
    const res = await helpApi.listDocs({
      siteId: activeSpace.value,
      includeInherited: activeSpace.value !== 'global' && includeInherited.value,
      page: 1,
      pageSize: 500
    })
    spaceDocs.value = res.items
    batchSelectedIds.value = []

    const curId = activeDoc.value?.id
    if (curId && spaceDocs.value.some((d) => d.id === curId)) {
      await openDocReader(curId, false)
    } else if (autoSelectFirst && flatOutlineDocs.value.length > 0 && canvasMode.value === 'reader') {
      await openDocReader(flatOutlineDocs.value[0].id, false)
    } else if (spaceDocs.value.length === 0) {
      activeDoc.value = null
    }
  } finally {
    loadingSpace.value = false
  }
}

async function openDocReader(docId: number, checkDirty = true) {
  if (checkDirty && isEditorDirty.value) {
    const ok = await confirmDiscardEditor()
    if (!ok) return
  }
  if (canvasMode.value === 'editor') {
    railCollapsed.value = railWasCollapsedBeforeEdit.value
  }
  canvasMode.value = 'reader'
  loadingDoc.value = true
  try {
    const detail = await helpApi.getDoc(docId)
    activeDoc.value = detail
    expandCategoryAncestors(detail.categoryId)
    activeTocAnchor.value = extractMarkdownHeadings(detail.content)[0]?.anchor || ''
    await nextTick()
    if (readerScrollRef.value) readerScrollRef.value.scrollTop = 0
  } finally {
    loadingDoc.value = false
  }
}

function handleReaderScroll() {
  const scroller = readerScrollRef.value
  if (!scroller || activeDocHeadings.value.length === 0) return
  const topOffset = scroller.getBoundingClientRect().top + 96
  let current = activeDocHeadings.value[0].anchor
  for (const h of activeDocHeadings.value) {
    const el = document.getElementById(h.anchor)
    if (el && el.getBoundingClientRect().top <= topOffset) {
      current = h.anchor
    }
  }
  activeTocAnchor.value = current
}

function scrollToTocAnchor(anchor: string) {
  const el = document.getElementById(anchor)
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    activeTocAnchor.value = anchor
  }
}

async function confirmDiscardEditor(): Promise<boolean> {
  try {
    await ElMessageBox.confirm('当前文档有未保存的修改，切换将放弃未保存内容。', '放弃未保存修改？', {
      type: 'warning',
      confirmButtonText: '放弃并切换',
      cancelButtonText: '继续编辑'
    })
    return true
  } catch {
    return false
  }
}

async function selectSpace(nextSpace: string) {
  spacePopoverOpen.value = false
  spaceSearch.value = ''
  if (nextSpace === activeSpace.value) return
  if (isEditorDirty.value) {
    const ok = await confirmDiscardEditor()
    if (!ok) return
  }
  activeSpace.value = nextSpace
  outlineKeyword.value = ''
  outlineStatus.value = 'all'
  activeDoc.value = null
  if (canvasMode.value === 'editor') {
    canvasMode.value = 'reader'
    railCollapsed.value = railWasCollapsedBeforeEdit.value
  }
  stopExportStream()
  exportJobs.value = []
  await loadSpaceDocs(true)
}

function handleNavigateInternalSlug(slug: string) {
  const target = spaceDocs.value.find((d) => d.slug.toLowerCase() === slug.toLowerCase())
  if (target) {
    void openDocReader(target.id)
  } else {
    ElMessage.info(`当前知识库中未找到标识为「${slug}」的文档`)
  }
}

// ---- 进入原地编辑器（新建 / 编辑 / 覆写定制） ----
function enterEditorChrome() {
  if (canvasMode.value !== 'editor') {
    railWasCollapsedBeforeEdit.value = railCollapsed.value
    // 宽屏下自动收起目录栏，让双栏写作区获得舒展空间
    if (window.innerWidth < 1680) {
      railCollapsed.value = true
    }
  }
  canvasMode.value = 'editor'
  propsDrawerOpen.value = false
}

function startCreateDoc(presetCategoryId?: number) {
  const firstActiveCat =
    presetCategoryId ??
    spaceCategories.value.find((c) => c.status === 'ACTIVE' && c.allowedSiteIds.includes(spaceTargetSiteId.value))?.id ??
    null
  editingDocId.value = null
  editorForm.siteId = spaceTargetSiteId.value
  editorForm.categoryId = firstActiveCat
  editorForm.title = ''
  editorForm.slug = ''
  editorForm.summary = ''
  editorForm.content = ''
  editorForm.status = 'DRAFT'
  editorForm.sortOrder = 0
  editorForm.isPinned = false
  editorForm.internalNote = ''
  editorInitialSnapshot.value = JSON.stringify(editorForm)
  editorView.value = 'split'
  enterEditorChrome()
}

function populateEditorFromDetail(d: HelpDocDetailDTO) {
  editingDocId.value = d.id
  editorForm.siteId = d.siteId
  editorForm.categoryId = d.categoryId
  editorForm.title = d.title
  editorForm.slug = d.slug
  editorForm.summary = d.summary
  editorForm.content = d.content
  editorForm.status = d.status
  editorForm.sortOrder = d.sortOrder
  editorForm.isPinned = d.isPinned
  editorForm.internalNote = d.internalNote
  editorInitialSnapshot.value = JSON.stringify(editorForm)
  enterEditorChrome()
}

function startEditCurrentDoc() {
  if (!activeDoc.value) return
  populateEditorFromDetail(activeDoc.value)
}

async function startEditDocById(doc: HelpDocListItemDTO) {
  if (isEditorDirty.value) {
    const ok = await confirmDiscardEditor()
    if (!ok) return
  }
  const detail = await helpApi.getDoc(doc.id)
  activeDoc.value = detail
  populateEditorFromDetail(detail)
}

async function startOverrideDocById(doc: HelpDocListItemDTO) {
  if (!currentSiteObj.value) return
  if (isEditorDirty.value) {
    const ok = await confirmDiscardEditor()
    if (!ok) return
  }
  const detail = await helpApi.getDoc(doc.id)
  activeDoc.value = detail
  startOverrideForCurrentSite()
}

function startOverrideForCurrentSite() {
  if (!activeDoc.value || !currentSiteObj.value) return
  const d = activeDoc.value
  editingDocId.value = null
  editorForm.siteId = currentSiteObj.value.id
  editorForm.categoryId = d.categoryId
  editorForm.title = d.title
  editorForm.slug = d.slug
  editorForm.summary = d.summary
  editorForm.content = d.content
  editorForm.status = 'DRAFT'
  editorForm.sortOrder = d.sortOrder
  editorForm.isPinned = d.isPinned
  editorForm.internalNote = `基于「${d.siteName || '通用版'}」覆写定制`
  editorInitialSnapshot.value = JSON.stringify(editorForm)
  enterEditorChrome()
  ElMessage.info(`已创建「${currentSiteObj.value.customerName}」专属覆写草稿，保存发布后将覆盖通用版`)
}

async function exitEditor() {
  if (isEditorDirty.value) {
    const ok = await confirmDiscardEditor()
    if (!ok) return
  }
  canvasMode.value = 'reader'
  railCollapsed.value = railWasCollapsedBeforeEdit.value
}

async function saveEditorDoc(targetStatus: HelpDocStatus) {
  if (!editorForm.title.trim()) {
    ElMessage.warning('请先输入文档标题')
    return
  }
  if (!editorForm.slug.trim()) {
    editorForm.slug = titleToSlug(editorForm.title) || `doc-${Date.now()}`
  }
  if (!editorForm.categoryId) {
    propsDrawerOpen.value = true
    ElMessage.warning('请在文档属性中选择所属栏目')
    return
  }

  editorSaving.value = true
  try {
    const payload = {
      siteId: editorForm.siteId,
      categoryId: editorForm.categoryId,
      title: editorForm.title.trim(),
      slug: editorForm.slug.trim(),
      summary: editorForm.summary.trim(),
      content: editorForm.content,
      status: targetStatus,
      sortOrder: Number(editorForm.sortOrder) || 0,
      isPinned: editorForm.isPinned,
      internalNote: editorForm.internalNote.trim()
    }
    let savedId = editingDocId.value
    if (savedId) {
      await helpApi.updateDoc(savedId, payload)
    } else {
      const created = await helpApi.createDoc(payload)
      savedId = created.id
      editingDocId.value = savedId
    }
    editorForm.status = targetStatus
    editorInitialSnapshot.value = JSON.stringify(editorForm)
    ElMessage.success(targetStatus === 'PUBLISHED' ? '文档已发布' : '草稿已保存')

    await loadSpaceDocs(false)
    if (savedId) {
      activeDoc.value = await helpApi.getDoc(savedId)
      expandCategoryAncestors(activeDoc.value.categoryId)
      canvasMode.value = 'reader'
      railCollapsed.value = railWasCollapsedBeforeEdit.value
    }
  } finally {
    editorSaving.value = false
  }
}

// ---- 文档快捷操作（阅读态 + 侧栏树通用） ----
async function togglePublishDoc(target: { id: number; status: HelpDocStatus }) {
  if (target.status === 'PUBLISHED') {
    await helpApi.archiveDoc(target.id)
    ElMessage.success('文档已归档隐藏')
  } else {
    await helpApi.publishDoc(target.id)
    ElMessage.success('文档已发布上线')
  }
  await loadSpaceDocs(false)
  if (activeDoc.value?.id === target.id) {
    activeDoc.value = await helpApi.getDoc(target.id)
  }
}

async function deleteDocTarget(target: { id: number; title: string }) {
  await ElMessageBox.confirm(`确定永久删除文档「${target.title}」？此操作不可撤销。`, '删除文档', {
    type: 'warning',
    confirmButtonText: '确认删除',
    cancelButtonText: '取消',
    confirmButtonClass: 'el-button--danger'
  })
  await helpApi.deleteDoc(target.id)
  ElMessage.success('文档已删除')
  if (activeDoc.value?.id === target.id) activeDoc.value = null
  await loadSpaceDocs(true)
}

async function copyDocUrl(target: { slug: string; shareToken?: string | null }) {
  const token = currentSiteObj.value?.shareToken || target.shareToken
  if (!token) {
    ElMessage.info('请先切换到具体的客户站点空间再复制阅读链接')
    return
  }
  const url = buildPublicHelpUrl(publicBaseUrl.value, token, `/docs/${encodeURIComponent(target.slug)}`)
  await copyText(url)
  ElMessage.success('已复制客户文档阅读链接')
}

async function copySlugText(slug: string) {
  await copyText(slug)
  ElMessage.success(`已复制文档标识：${slug}`)
}

function openSitePublicPortal() {
  if (!currentSiteObj.value) return
  const suffix = activeDoc.value ? `/docs/${encodeURIComponent(activeDoc.value.slug)}` : ''
  window.open(`/r/${encodeURIComponent(currentSiteObj.value.shareToken)}${suffix}`, '_blank', 'noopener')
}

function openCustomerPreview(fromEditor = false) {
  const site = currentSiteObj.value
  const src = fromEditor
    ? {
        title: editorForm.title.trim() || '未命名文档',
        summary: editorForm.summary.trim(),
        content: editorForm.content,
        categoryPath: [editorCategoryName.value].filter((x) => x !== '未选栏目')
      }
    : {
        title: activeDoc.value?.title || '未命名文档',
        summary: activeDoc.value?.summary || '',
        content: activeDoc.value?.content || '',
        categoryPath: activeDoc.value ? activeDoc.value.categoryPath.split(' / ') : []
      }
  const payload: HelpPreviewPayload = {
    ...src,
    siteName: site?.name || '帮助中心',
    productLine: site?.productLine || 'GridFlow 帮助中心',
    customerName: site?.customerName || '所有客户',
    shareToken: site?.shareToken
  }
  localStorage.setItem(HELP_PREVIEW_STORAGE_KEY, JSON.stringify(payload))
  window.open('/help-preview', '_blank', 'noopener')
}

// ---- 后台直接触发整本 PDF / Markdown 导出 + SSE ----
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
  const token = currentSiteObj.value?.shareToken
  if (!token || exportPollTimer || !hasPendingExports.value) return
  exportPollTimer = window.setTimeout(async () => {
    exportPollTimer = null
    if (!hasPendingExports.value) return
    try {
      const res = await publicHelpApi.listExportJobs(token)
      exportJobs.value = res.items
      if (hasPendingExports.value) scheduleExportPoll()
    } catch {
      scheduleExportPoll()
    }
  }, 3000)
}

function startExportStream() {
  const token = currentSiteObj.value?.shareToken
  if (!token || !hasPendingExports.value) {
    stopExportStream()
    return
  }
  if (exportEventSource && exportEventSource.readyState !== EventSource.CLOSED) return
  stopExportStream()
  try {
    const es = new EventSource(publicHelpApi.getExportStreamUrl(token))
    exportEventSource = es
    es.addEventListener('jobs', (evt: MessageEvent) => {
      try {
        const data = JSON.parse(evt.data) as { items?: PublicHelpExportJobDTO[] }
        if (Array.isArray(data.items)) exportJobs.value = data.items
      } catch {
        // ignore
      }
    })
    es.addEventListener('done', () => stopExportStream())
    es.onerror = () => {
      es.close()
      exportEventSource = null
      if (hasPendingExports.value) scheduleExportPoll()
    }
  } catch {
    scheduleExportPoll()
  }
}

async function openExportDrawer() {
  const token = currentSiteObj.value?.shareToken
  if (!token) {
    ElMessage.info('请先切换到具体的客户站点空间再导出手册')
    return
  }
  exportDrawerOpen.value = true
  try {
    const res = await publicHelpApi.listExportJobs(token)
    exportJobs.value = res.items
    exportRetentionDays.value = res.retentionDays
    if (hasPendingExports.value) startExportStream()
  } catch {
    // ignore
  }
}

async function triggerSpaceExport(format: HelpExportFormat) {
  const token = currentSiteObj.value?.shareToken
  if (!token) {
    ElMessage.info('请先切换到具体的客户站点空间再导出手册')
    return
  }
  if (currentSiteObj.value?.status !== 'ACTIVE') {
    ElMessage.warning('当前站点已停用，启用后才可导出手册')
    return
  }
  creatingExport.value = format
  try {
    const res = await publicHelpApi.createExportJob(token, format)
    exportJobs.value = res.items
    exportRetentionDays.value = res.retentionDays
    exportDrawerOpen.value = true
    startExportStream()
    ElMessage.success(`已发起 ${format === 'pdf' ? 'PDF' : 'Markdown'} 整本手册导出，正在生成...`)
  } finally {
    creatingExport.value = null
  }
}

function downloadExportJob(job: PublicHelpExportJobDTO) {
  const token = currentSiteObj.value?.shareToken
  if (!token) return
  window.location.assign(publicHelpApi.getExportDownloadUrl(token, job.id))
}

function exportStatusLabel(status: PublicHelpExportJobDTO['status']): string {
  return (
    { queued: '排队中', running: '生成中', ready: '可下载', failed: '失败', expired: '已过期' }[status] ?? status
  )
}

function handleShareExportCommand(cmd: string) {
  if (cmd === 'portal') openSitePublicPortal()
  else if (cmd === 'preview') openCustomerPreview(false)
  else if (cmd === 'copy' && activeDoc.value) void copyDocUrl(activeDoc.value)
  else if (cmd === 'export-pdf') void triggerSpaceExport('pdf')
  else if (cmd === 'export-md') void triggerSpaceExport('md')
  else if (cmd === 'export-jobs') void openExportDrawer()
}

// ---- 源码行号精准双向滚动同步 + 光标水平对齐 + 双击预览反跳源码 ----
const {
  onEditorScroll: handleEditorScroll,
  onPreviewScroll: handlePreviewScroll,
  onEditorCursorActivity,
  jumpToSourceLine
} = useMarkdownSplitSync({
  textareaRef,
  previewScrollRef,
  content: computed(() => editorForm.content),
  enabled: computed(() => canvasMode.value === 'editor' && editorView.value === 'split' && syncScroll.value)
})

function wrapSelection(prefix: string, suffix = '', placeholder = '') {
  const ta = textareaRef.value
  if (!ta) return
  const start = ta.selectionStart ?? 0
  const end = ta.selectionEnd ?? 0
  const selected = editorForm.content.slice(start, end) || placeholder
  editorForm.content = `${editorForm.content.slice(0, start)}${prefix}${selected}${suffix}${editorForm.content.slice(end)}`
  window.requestAnimationFrame(() => {
    ta.focus()
    ta.setSelectionRange(start + prefix.length, start + prefix.length + selected.length)
  })
}

function insertBlock(snippet: string) {
  const ta = textareaRef.value
  if (!ta) {
    editorForm.content = editorForm.content ? `${editorForm.content}\n\n${snippet}` : snippet
    return
  }
  const start = ta.selectionStart ?? editorForm.content.length
  const end = ta.selectionEnd ?? editorForm.content.length
  const before = editorForm.content.slice(0, start)
  const after = editorForm.content.slice(end)
  const lead = before && !before.endsWith('\n') ? '\n\n' : before && !before.endsWith('\n\n') ? '\n' : ''
  const trail = after && !after.startsWith('\n') ? '\n\n' : ''
  editorForm.content = `${before}${lead}${snippet}${trail}${after}`
  const cursor = (before + lead + snippet).length
  window.requestAnimationFrame(() => {
    ta.focus()
    ta.setSelectionRange(cursor, cursor)
  })
}

function insertInternalLink(doc: HelpDocListItemDTO) {
  wrapSelection(`[${doc.title}](doc:${doc.slug})`, '', '')
  docLinkPopoverOpen.value = false
}

async function doUploadImage(file: File) {
  uploadingImage.value = true
  try {
    const res = await helpApi.uploadImage(file)
    insertBlock(res.markdown)
    ElMessage.success('图片已上传并插入正文')
  } finally {
    uploadingImage.value = false
  }
}

async function doUploadVideo(file: File) {
  uploadingVideo.value = true
  videoUploadProgress.value = 0
  try {
    const res = await helpApi.uploadVideo(file, (p) => {
      videoUploadProgress.value = p
    })
    insertBlock(res.markdown)
    ElMessage.success('视频已上传并插入正文')
  } finally {
    uploadingVideo.value = false
    videoUploadProgress.value = 0
  }
}

function onImageFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]
  input.value = ''
  if (f) void doUploadImage(f)
}

function onVideoFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]
  input.value = ''
  if (f) void doUploadVideo(f)
}

function handlePaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items
  if (!items) return
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile()
      if (f) {
        e.preventDefault()
        void doUploadImage(f)
        return
      }
    }
  }
}

function handleDrop(e: DragEvent) {
  isDragOver.value = false
  const f = e.dataTransfer?.files?.[0]
  if (!f) return
  if (f.type.startsWith('image/')) {
    e.preventDefault()
    void doUploadImage(f)
  } else if (f.type.startsWith('video/')) {
    e.preventDefault()
    void doUploadVideo(f)
  }
}

// ---- 栏目增删改 ----
function openCreateCat(parentId: number | null = null) {
  editingCatId.value = null
  catForm.name = ''
  catForm.slug = ''
  catForm.parentId = parentId
  catForm.siteId = spaceTargetSiteId.value
  catForm.sortOrder = 0
  catForm.status = 'ACTIVE'
  catForm.isDefaultOpen = true
  catDialogOpen.value = true
}

function openEditCat(cat: HelpDocCategoryDTO) {
  editingCatId.value = cat.id
  catForm.name = cat.name
  catForm.slug = cat.slug
  catForm.parentId = cat.parentId
  catForm.siteId = cat.siteId
  catForm.sortOrder = cat.sortOrder
  catForm.status = cat.status
  catForm.isDefaultOpen = cat.isDefaultOpen
  catDialogOpen.value = true
}

async function submitCatForm() {
  if (!catForm.name.trim() || !catForm.slug.trim()) {
    ElMessage.warning('请输入栏目名称与标识')
    return
  }
  catSubmitting.value = true
  try {
    const payload = {
      name: catForm.name.trim(),
      slug: catForm.slug.trim(),
      parentId: catForm.parentId,
      siteId: catForm.siteId,
      sortOrder: Number(catForm.sortOrder) || 0,
      status: catForm.status,
      isDefaultOpen: catForm.isDefaultOpen
    }
    if (editingCatId.value) {
      await helpApi.updateCategory(editingCatId.value, payload)
      ElMessage.success('栏目已更新')
    } else {
      await helpApi.createCategory(payload)
      ElMessage.success('栏目已创建')
    }
    catDialogOpen.value = false
    await loadBaseMeta()
  } finally {
    catSubmitting.value = false
  }
}

async function deleteCat(cat: HelpDocCategoryDTO) {
  await ElMessageBox.confirm(`确定删除栏目「${cat.name}」？（若栏目下仍有子栏目或文档将拦截删除）`, '删除栏目', {
    type: 'warning',
    confirmButtonText: '确认删除',
    cancelButtonText: '取消'
  })
  await helpApi.deleteCategory(cat.id)
  ElMessage.success('栏目已删除')
  await Promise.all([loadBaseMeta(), loadSpaceDocs(false)])
}

// ---- 批处理模式 ----
function toggleBatchAll(checked: boolean) {
  batchSelectedIds.value = checked ? batchOwnDocs.value.map((d) => d.id) : []
}

function toggleBatchOne(id: number) {
  const idx = batchSelectedIds.value.indexOf(id)
  if (idx >= 0) batchSelectedIds.value.splice(idx, 1)
  else batchSelectedIds.value.push(id)
}

async function runBatchAction(action: 'publish' | 'archive' | 'delete' | 'move_category') {
  if (batchSelectedIds.value.length === 0) return
  if (action === 'move_category' && !batchTargetCatId.value) {
    ElMessage.warning('请选择目标栏目')
    return
  }
  const names = { publish: '发布', archive: '归档', delete: '删除', move_category: '迁移栏目' }
  await ElMessageBox.confirm(
    `确定对选中的 ${batchSelectedIds.value.length} 篇文档执行「${names[action]}」？`,
    '批量操作',
    { type: action === 'delete' ? 'warning' : 'info', confirmButtonText: '确认', cancelButtonText: '取消' }
  )
  const res = await helpApi.batchDocs(batchSelectedIds.value, action, batchTargetCatId.value ?? undefined)
  ElMessage.success(`已处理 ${res.affected} 篇文档`)
  batchTargetCatId.value = null
  await loadSpaceDocs(false)
}

// ---- 断链巡检 ----
async function openBrokenLinksDialog() {
  brokenDialogOpen.value = true
  brokenLoading.value = true
  try {
    const res = await helpApi.scanBrokenLinks()
    brokenLinks.value = res.items
  } finally {
    brokenLoading.value = false
  }
}

async function runFixBrokenLinks() {
  brokenFixing.value = true
  try {
    const res = await helpApi.fixBrokenLinks()
    ElMessage.success(`已修复 ${res.fixedDocs} 篇文档中的 ${res.fixedLinks} 处历史链接`)
    await openBrokenLinksDialog()
    if (activeDoc.value) activeDoc.value = await helpApi.getDoc(activeDoc.value.id)
  } finally {
    brokenFixing.value = false
  }
}

async function jumpToBrokenDoc(item: HelpBrokenMdLinkDTO) {
  brokenDialogOpen.value = false
  if (isEditorDirty.value) {
    const ok = await confirmDiscardEditor()
    if (!ok) return
  }
  const detail = await helpApi.getDoc(item.docId)
  const targetSpace = detail.siteId !== null ? String(detail.siteId) : 'global'
  if (targetSpace !== activeSpace.value) {
    activeSpace.value = targetSpace
    await loadSpaceDocs(false)
  }
  activeDoc.value = detail
  populateEditorFromDetail(detail)
}

// ---- 快捷键与离开守卫 ----
function handleBeforeUnload(e: BeforeUnloadEvent) {
  if (isEditorDirty.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (canvasMode.value === 'editor' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    if (canManage.value && !editorSaving.value) {
      void saveEditorDoc(editorForm.status)
    }
    return
  }
  // 阅读态按 E 快速进入编辑（非输入焦点时）
  if (
    canvasMode.value === 'reader' &&
    canManage.value &&
    activeDoc.value &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    e.key.toLowerCase() === 'e'
  ) {
    const tag = (e.target as HTMLElement | null)?.tagName
    if (tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
    if ((e.target as HTMLElement | null)?.isContentEditable) return
    e.preventDefault()
    startEditCurrentDoc()
  }
}

onBeforeRouteLeave(async () => {
  if (!isEditorDirty.value) return true
  return await confirmDiscardEditor()
})

watch(
  () => route.query.siteId,
  (next) => {
    if (typeof next === 'string' && next && next !== activeSpace.value) {
      activeSpace.value = next
      void loadSpaceDocs(true)
    }
  }
)

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('beforeunload', handleBeforeUnload)
  await loadBaseMeta()
  await loadSpaceDocs(true)
})

onBeforeUnmount(() => {
  stopExportStream()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('beforeunload', handleBeforeUnload)
})
</script>

<template>
  <div class="kb-page">
    <!-- ==================== 左侧知识库侧栏（284px，与 CustomerFeedbackView 同源） ==================== -->
    <aside v-show="!railCollapsed" class="kb-rail">
      <!-- 空间切换卡片（Notion/飞书风格 Popover） -->
      <div class="kb-rail-head">
        <el-popover
          v-model:visible="spacePopoverOpen"
          placement="bottom-start"
          :width="304"
          trigger="click"
          popper-class="kb-space-popper"
        >
          <template #reference>
            <button type="button" class="kb-space-trigger" title="切换知识库空间">
              <span
                class="kb-space-dot"
                :class="{
                  'is-global': activeSpace === 'global',
                  'is-general': currentSiteObj?.isGeneral
                }"
              />
              <div class="kb-space-meta">
                <span class="kb-space-line">
                  {{ currentSiteObj ? currentSiteObj.productLine : '全局共享' }}
                </span>
                <span class="kb-space-name">
                  {{ currentSiteObj ? currentSiteObj.customerName : '全局通用文档' }}
                </span>
              </div>
              <el-icon :size="12" class="kb-space-arrow"><ArrowDown /></el-icon>
            </button>
          </template>

          <div class="kb-space-menu">
            <el-input
              v-model="spaceSearch"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="筛选产线或客户站点..."
              class="mb-2"
            />
            <div class="kb-space-list">
              <div v-for="[line, lineSites] in filteredSpacesByLine" :key="line" class="kb-space-group">
                <div class="kb-space-group-label">{{ line }}</div>
                <button
                  v-for="s in lineSites"
                  :key="s.id"
                  type="button"
                  class="kb-space-row"
                  :class="{ 'is-active': activeSpace === String(s.id) }"
                  @click="selectSpace(String(s.id))"
                >
                  <span class="kb-space-row-name">{{ s.customerName }}</span>
                  <span v-if="s.isGeneral" class="kb-space-tag">通用</span>
                  <span class="kb-space-cnt font-mono-code">{{ s.publishedDocCount }}</span>
                  <el-icon v-if="activeSpace === String(s.id)" :size="12" class="text-blue-600 shrink-0">
                    <Check />
                  </el-icon>
                </button>
              </div>

              <div class="kb-space-group is-global-group">
                <div class="kb-space-group-label">跨产线共享</div>
                <button
                  type="button"
                  class="kb-space-row"
                  :class="{ 'is-active': activeSpace === 'global' }"
                  @click="selectSpace('global')"
                >
                  <span class="kb-space-row-name">全局通用文档</span>
                  <el-icon v-if="activeSpace === 'global'" :size="12" class="text-blue-600 shrink-0">
                    <Check />
                  </el-icon>
                </button>
              </div>
            </div>
          </div>
        </el-popover>

        <el-tooltip content="收起目录栏" placement="right" :show-after="250">
          <button type="button" class="rail-icon-btn" @click="railCollapsed = true">
            <el-icon :size="14"><Fold /></el-icon>
          </button>
        </el-tooltip>
      </div>

      <!-- 搜索 + 精简状态切换 -->
      <div class="kb-rail-search">
        <el-input
          v-model="outlineKeyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索当前空间文档..."
        />

        <div class="kb-rail-filter-row">
          <div class="kb-status-seg">
            <button
              type="button"
              class="kb-seg-chip"
              :class="{ 'is-active': outlineStatus === 'all' }"
              @click="outlineStatus = 'all'"
            >
              全部
              <span class="font-mono-code opacity-70">{{ spaceDocStats.total }}</span>
            </button>
            <button
              type="button"
              class="kb-seg-chip"
              :class="{ 'is-active': outlineStatus === 'DRAFT' }"
              @click="outlineStatus = 'DRAFT'"
            >
              草稿
              <span v-if="spaceDocStats.draft > 0" class="font-mono-code text-amber-600">{{ spaceDocStats.draft }}</span>
            </button>
            <button
              type="button"
              class="kb-seg-chip"
              :class="{ 'is-active': outlineStatus === 'ARCHIVED' }"
              @click="outlineStatus = 'ARCHIVED'"
            >
              归档
              <span v-if="spaceDocStats.archived > 0" class="font-mono-code opacity-70">{{ spaceDocStats.archived }}</span>
            </button>
          </div>

          <button
            v-if="isCustomCustomerSite"
            type="button"
            class="kb-inherit-chip"
            :class="{ 'is-on': includeInherited }"
            title="是否同时展示从本产线通用基线继承的文档"
            @click="includeInherited = !includeInherited; loadSpaceDocs(false)"
          >
            {{ includeInherited ? '含通用' : '仅专版' }}
          </button>
        </div>
      </div>

      <!-- 目录大纲微工具条 -->
      <div class="kb-outline-head">
        <span class="kb-outline-label">目录大纲</span>
        <div class="kb-outline-tools">
          <button
            v-if="collapsibleCatIds.length > 0"
            type="button"
            class="kb-outline-text-btn"
            @click="toggleAllCats"
          >
            {{ allCatsExpanded ? '全部收起' : '全部展开' }}
          </button>
          <el-tooltip v-if="canManage" content="新建顶级栏目" placement="top" :show-after="200">
            <button type="button" class="rail-icon-btn is-xs" @click="openCreateCat(null)">
              <el-icon :size="13"><FolderAdd /></el-icon>
            </button>
          </el-tooltip>
        </div>
      </div>

      <!-- 精简无冗余图标的一体化目录树 -->
      <div v-loading="loadingSpace" class="kb-rail-tree">
        <HelpSpaceOutlineTree
          v-if="outlineTree.length > 0"
          :nodes="outlineTree"
          :active-doc-id="canvasMode === 'reader' ? (activeDoc?.id ?? null) : editingDocId"
          :current-site-id="spaceTargetSiteId"
          :expanded-map="expandedMap"
          :can-manage="canManage"
          @select-doc="(d) => openDocReader(d.id)"
          @edit-doc="startEditDocById"
          @override-doc="startOverrideDocById"
          @toggle-publish-doc="togglePublishDoc"
          @copy-doc-link="copyDocUrl"
          @delete-doc="deleteDocTarget"
          @toggle-cat="handleToggleCat"
          @create-doc-in-cat="(cid) => startCreateDoc(cid)"
          @create-subcat="(pid) => openCreateCat(pid)"
          @edit-cat="openEditCat"
          @delete-cat="deleteCat"
        />
        <div v-else class="kb-rail-empty">
          {{ outlineKeyword || outlineStatus !== 'all' ? '未找到匹配文档' : '当前空间暂无文档' }}
        </div>
      </div>

      <!-- 极简单行底栏 -->
      <div class="kb-rail-foot">
        <el-button
          v-if="canManage"
          size="small"
          type="primary"
          :icon="Plus"
          class="flex-1"
          @click="startCreateDoc()"
        >
          新建文档
        </el-button>
        <el-tooltip :content="canvasMode === 'batch' ? '返回文档阅读' : '批量管理表格'" placement="top">
          <el-button
            size="small"
            :type="canvasMode === 'batch' ? 'primary' : 'default'"
            :plain="canvasMode === 'batch'"
            :icon="Grid"
            @click="canvasMode = canvasMode === 'batch' ? 'reader' : 'batch'"
          />
        </el-tooltip>
        <el-tooltip content="历史 .md 相对断链巡检" placement="top">
          <el-button size="small" :icon="Link" @click="openBrokenLinksDialog" />
        </el-tooltip>
      </div>
    </aside>

    <!-- ==================== 右侧主工作区 ==================== -->
    <div class="kb-main">
      <!-- ==================== 模式 A：画布白纸阅读 + 悬浮本页目录 TOC ==================== -->
      <template v-if="canvasMode === 'reader'">
        <header class="kb-topbar">
          <div class="kb-topbar-left min-w-0">
            <el-tooltip v-if="railCollapsed" content="展开目录栏" placement="bottom">
              <button type="button" class="rail-icon-btn" @click="railCollapsed = false">
                <el-icon :size="15"><Expand /></el-icon>
              </button>
            </el-tooltip>

            <div class="kb-breadcrumb">
              <span class="kb-crumb-space">
                {{ currentSiteObj ? `${currentSiteObj.productLine} · ${currentSiteObj.customerName}` : '全局通用文档' }}
              </span>
              <template v-if="activeDoc">
                <span class="kb-crumb-sep">/</span>
                <span class="kb-crumb-cat">{{ activeDoc.categoryPath }}</span>
              </template>
            </div>

            <span
              v-if="activeDoc"
              class="pm-pill compact-pill shrink-0"
              :style="{
                color: getHelpDocStatusMeta(activeDoc.status).color,
                backgroundColor: getHelpDocStatusMeta(activeDoc.status).bgColor,
                borderColor: getHelpDocStatusMeta(activeDoc.status).borderColor
              }"
            >
              <span class="pm-pill-dot" :style="{ background: getHelpDocStatusMeta(activeDoc.status).dotColor }" />
              {{ getHelpDocStatusMeta(activeDoc.status).label }}
            </span>
          </div>

          <div class="kb-topbar-right shrink-0">
            <el-button
              v-if="activeDoc && canManage && activeDocIsInherited"
              size="small"
              type="primary"
              plain
              :icon="DocumentCopy"
              @click="startOverrideForCurrentSite"
            >
              覆写定制
            </el-button>

            <el-dropdown trigger="click" placement="bottom-end" @command="handleShareExportCommand">
              <el-button size="small">
                <el-icon class="mr-1"><Download /></el-icon>
                <span>预览与导出</span>
                <span v-if="hasPendingExports" class="kb-export-dot" />
                <el-icon class="ml-1"><ArrowDown /></el-icon>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item
                    v-if="currentSiteObj && currentSiteObj.status === 'ACTIVE'"
                    command="portal"
                  >
                    <el-icon><TopRight /></el-icon>
                    <span>打开客户帮助门户</span>
                  </el-dropdown-item>
                  <el-dropdown-item v-if="activeDoc" command="preview">
                    <el-icon><View /></el-icon>
                    <span>客户视角实时预览</span>
                  </el-dropdown-item>
                  <el-dropdown-item v-if="activeDoc" command="copy">
                    <el-icon><CopyDocument /></el-icon>
                    <span>复制客户直达链接</span>
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="currentSiteObj && currentSiteObj.status === 'ACTIVE'"
                    divided
                    command="export-pdf"
                    :disabled="creatingExport !== null"
                  >
                    <el-icon><Download /></el-icon>
                    <span>导出整本 PDF 手册</span>
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="currentSiteObj && currentSiteObj.status === 'ACTIVE'"
                    command="export-md"
                    :disabled="creatingExport !== null"
                  >
                    <el-icon><Document /></el-icon>
                    <span>导出整本 Markdown</span>
                  </el-dropdown-item>
                  <el-dropdown-item v-if="currentSiteObj" command="export-jobs">
                    <el-icon><Refresh /></el-icon>
                    <span>查看导出任务记录{{ hasPendingExports ? '（生成中）' : '' }}</span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>

            <el-tooltip v-if="activeDoc && canManage" content="快捷编辑（快捷键 E）" placement="bottom" :show-after="350">
              <el-button size="small" type="primary" :icon="Edit" @click="startEditCurrentDoc">
                编辑
              </el-button>
            </el-tooltip>

            <el-dropdown v-if="activeDoc && canManage" trigger="click" placement="bottom-end">
              <el-button size="small" :icon="MoreFilled" />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item @click="togglePublishDoc(activeDoc)">
                    <el-icon><View /></el-icon>
                    <span>{{ activeDoc.status === 'PUBLISHED' ? '归档隐藏' : '立即发布' }}</span>
                  </el-dropdown-item>
                  <el-dropdown-item
                    v-if="!activeDocIsInherited"
                    divided
                    @click="deleteDocTarget(activeDoc)"
                  >
                    <span style="color: var(--status-danger-fg)">
                      <el-icon><Delete /></el-icon> 删除文档
                    </span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </header>

        <!-- 画布滚动层：柔和底色 + 居中白纸文档 + 右侧本页目录 -->
        <div
          ref="readerScrollRef"
          v-loading="loadingDoc"
          class="kb-reader-scroll"
          @scroll="handleReaderScroll"
        >
          <div
            v-if="activeDoc"
            class="kb-reader-layout"
            :class="{ 'has-toc': activeDocHeadings.length > 0 }"
          >
            <article class="kb-doc-sheet">
              <div v-if="activeDocIsInherited && currentSiteObj" class="kb-inherit-banner">
                <span>
                  继承自「<strong>{{ activeDoc.siteName || '全局文档' }}</strong>」，对「{{ currentSiteObj.customerName }}」自动可见
                </span>
                <el-button
                  v-if="canManage"
                  link
                  type="primary"
                  size="small"
                  @click="startOverrideForCurrentSite"
                >
                  创建专版覆写 →
                </el-button>
              </div>

              <header class="kb-doc-header">
                <h1 class="kb-article-title">{{ activeDoc.title }}</h1>

                <div class="kb-article-meta">
                  <span class="kb-scope-tag">{{ activeDocScopeLabel }}</span>
                  <span>更新于 {{ dayjs(activeDoc.updatedAt).format('YYYY-MM-DD HH:mm') }}</span>
                  <span v-if="activeDoc.updatedByName">· {{ activeDoc.updatedByName }}</span>
                  <span>· 约 {{ activeDocReadingMinutes }} 分钟</span>
                  <button
                    type="button"
                    class="kb-slug-chip font-mono-code"
                    title="点击复制文档标识"
                    @click="copySlugText(activeDoc.slug)"
                  >
                    /{{ activeDoc.slug }}
                  </button>
                  <span v-if="activeDoc.isPinned" class="kb-meta-pill">置顶</span>
                </div>
              </header>

              <p v-if="activeDoc.summary" class="kb-article-summary">{{ activeDoc.summary }}</p>

              <div v-if="activeDoc.internalNote" class="kb-internal-note">
                <span class="kb-internal-note-label">内部备注</span>
                <span>{{ activeDoc.internalNote }}</span>
              </div>

              <HelpMarkdownRenderer
                :content="activeDoc.content"
                :doc-title="activeDoc.title"
                :share-token="currentSiteObj?.shareToken"
                :doc-index="docIndexForLinks"
                @navigate-doc="handleNavigateInternalSlug"
              />

              <!-- 上一篇 / 下一篇 翻页 -->
              <footer v-if="adjacentDocs.prev || adjacentDocs.next" class="kb-doc-pager">
                <button
                  v-if="adjacentDocs.prev"
                  type="button"
                  class="kb-pager-card"
                  @click="openDocReader(adjacentDocs.prev.id)"
                >
                  <span class="kb-pager-dir">
                    <el-icon :size="11"><ArrowLeft /></el-icon> 上一篇
                  </span>
                  <strong class="kb-pager-title">{{ adjacentDocs.prev.title }}</strong>
                </button>
                <div v-else />

                <button
                  v-if="adjacentDocs.next"
                  type="button"
                  class="kb-pager-card is-next"
                  @click="openDocReader(adjacentDocs.next.id)"
                >
                  <span class="kb-pager-dir">
                    下一篇 <el-icon :size="11"><ArrowRight /></el-icon>
                  </span>
                  <strong class="kb-pager-title">{{ adjacentDocs.next.title }}</strong>
                </button>
              </footer>
            </article>

            <!-- 右侧本页目录 TOC（ScrollSpy） -->
            <aside v-if="activeDocHeadings.length > 0" class="kb-toc-aside">
              <div class="kb-toc-sticky">
                <div class="kb-toc-title">本页目录</div>
                <nav class="kb-toc-nav">
                  <a
                    v-for="h in activeDocHeadings"
                    :key="h.anchor"
                    :href="`#${h.anchor}`"
                    class="kb-toc-link"
                    :class="{
                      'is-h3': h.level === 3,
                      'is-active': activeTocAnchor === h.anchor
                    }"
                    @click.prevent="scrollToTocAnchor(h.anchor)"
                  >
                    {{ h.title }}
                  </a>
                </nav>
              </div>
            </aside>
          </div>

          <div v-else class="kb-empty-state">
            <div class="kb-empty-icon">
              <el-icon :size="26"><Document /></el-icon>
            </div>
            <h2>{{ currentSiteObj ? currentSiteObj.name : '全局通用文档空间' }}</h2>
            <p>
              {{
                spaceDocs.length > 0
                  ? '从左侧目录大纲选择任意文档开始阅读，双击或按 E 快速编辑'
                  : '当前知识库空间还没有文档，点击下方按钮创建第一篇帮助文档'
              }}
            </p>
            <el-button v-if="canManage" size="small" type="primary" :icon="Plus" @click="startCreateDoc()">
              新建第一篇文档
            </el-button>
          </div>
        </div>
      </template>

      <!-- ==================== 模式 B：舒展无干扰原地编辑器 ==================== -->
      <template v-else-if="canvasMode === 'editor'">
        <header class="kb-topbar">
          <div class="kb-topbar-left min-w-0">
            <el-tooltip v-if="railCollapsed" content="展开目录栏" placement="bottom">
              <button type="button" class="rail-icon-btn" @click="railCollapsed = false">
                <el-icon :size="15"><Expand /></el-icon>
              </button>
            </el-tooltip>

            <el-button size="small" text :icon="ArrowLeft" @click="exitEditor">返回阅读</el-button>
            <div class="kb-vsep" />

            <button
              type="button"
              class="kb-editor-meta-pill"
              title="点击修改发布范围、所属栏目与标识"
              @click="propsDrawerOpen = true"
            >
              <span>{{ editorScopeSummary }}</span>
              <span class="opacity-40">/</span>
              <span :class="{ 'text-amber-600': !editorForm.categoryId }">{{ editorCategoryName }}</span>
            </button>

            <span v-if="isEditorDirty" class="kb-dirty-pill">未保存</span>
            <span v-else-if="editingDocId" class="kb-saved-hint">已同步</span>
          </div>

          <div class="kb-topbar-right shrink-0">
            <div class="kb-seg-group">
              <button
                type="button"
                class="kb-seg-btn"
                :class="{ 'is-active': editorView === 'edit' }"
                @click="editorView = 'edit'"
              >
                写作
              </button>
              <button
                type="button"
                class="kb-seg-btn"
                :class="{ 'is-active': editorView === 'split' }"
                @click="editorView = 'split'"
              >
                双栏
              </button>
              <button
                type="button"
                class="kb-seg-btn"
                :class="{ 'is-active': editorView === 'preview' }"
                @click="editorView = 'preview'"
              >
                预览
              </button>
            </div>

            <el-button size="small" :icon="Setting" @click="propsDrawerOpen = true">属性</el-button>
            <el-tooltip content="新窗口打开客户视角预览" placement="bottom">
              <el-button size="small" :icon="View" @click="openCustomerPreview(true)" />
            </el-tooltip>
            <el-button size="small" :loading="editorSaving" @click="saveEditorDoc('DRAFT')">存草稿</el-button>
            <el-button size="small" type="primary" :icon="Check" :loading="editorSaving" @click="saveEditorDoc('PUBLISHED')">
              发布
            </el-button>
          </div>
        </header>

        <!-- 吸顶精简 Markdown 工具条 -->
        <div v-if="editorView !== 'preview'" class="kb-md-bar">
          <div class="kb-md-group">
            <button type="button" class="kb-tb-btn" title="二级标题" @click="wrapSelection('## ', '', '二级标题')">H2</button>
            <button type="button" class="kb-tb-btn" title="三级标题" @click="wrapSelection('### ', '', '三级标题')">H3</button>
            <button type="button" class="kb-tb-btn" title="加粗" @click="wrapSelection('**', '**', '加粗')"><b>B</b></button>
            <button type="button" class="kb-tb-btn" title="斜体" @click="wrapSelection('*', '*', '斜体')"><i>I</i></button>
            <button type="button" class="kb-tb-btn" title="行内代码" @click="wrapSelection('`', '`', 'code')">`code`</button>
          </div>

          <div class="kb-vsep" />

          <div class="kb-md-group">
            <button type="button" class="kb-tb-btn" @click="insertBlock('- 列表项 1\n- 列表项 2')">列表</button>
            <button type="button" class="kb-tb-btn" @click="insertBlock('> 提示内容')">引用</button>
            <button type="button" class="kb-tb-btn" @click="insertBlock('```\n代码内容\n```')">代码块</button>
            <button
              type="button"
              class="kb-tb-btn"
              @click="insertBlock('| 列名 | 说明 |\n| --- | --- |\n| 示例 | 内容 |')"
            >
              表格
            </button>
          </div>

          <div class="kb-vsep" />

          <div class="kb-md-group">
            <el-popover v-model:visible="docLinkPopoverOpen" placement="bottom-start" :width="300" trigger="click">
              <template #reference>
                <button type="button" class="kb-tb-btn">
                  <el-icon :size="12"><Link /></el-icon>
                  <span>站内文档</span>
                </button>
              </template>
              <el-input v-model="docLinkQuery" size="small" placeholder="搜索本站文档..." clearable class="mb-2" />
              <div class="kb-link-list">
                <button
                  v-for="item in filteredDocsForInsert"
                  :key="item.id"
                  type="button"
                  class="kb-link-opt"
                  @click="insertInternalLink(item)"
                >
                  <span class="truncate">{{ item.title }}</span>
                  <code class="font-mono-code text-[11px] text-slate-400">{{ item.slug }}</code>
                </button>
              </div>
            </el-popover>

            <button
              type="button"
              class="kb-tb-btn"
              :disabled="uploadingImage"
              @click="imageInputRef?.click()"
            >
              <el-icon :size="12"><Picture /></el-icon>
              <span>{{ uploadingImage ? '上传中...' : '图片' }}</span>
            </button>

            <button
              type="button"
              class="kb-tb-btn"
              :disabled="uploadingVideo"
              @click="videoInputRef?.click()"
            >
              <el-icon :size="12"><VideoCamera /></el-icon>
              <span>{{ uploadingVideo ? `${videoUploadProgress}%` : '视频' }}</span>
            </button>
          </div>

          <input ref="imageInputRef" type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden @change="onImageFileChange" />
          <input ref="videoInputRef" type="file" accept="video/mp4,video/webm,video/ogg,video/quicktime" hidden @change="onVideoFileChange" />

          <div class="kb-md-bar-right">
            <span class="text-[11px] text-slate-400 hidden xl:inline">按行精准对齐 · 双击右侧块定位源码 · ⌘S 保存</span>
            <el-checkbox v-if="editorView === 'split'" v-model="compactSplitMedia" size="small">图/视频限高</el-checkbox>
            <el-checkbox v-if="editorView === 'split'" v-model="syncScroll" size="small">精准同步</el-checkbox>
          </div>
        </div>

        <!-- 舒展双栏滚动写作区 -->
        <div class="kb-editor-grid" :class="`is-${editorView}`">
          <div
            v-show="editorView !== 'preview'"
            class="kb-editor-left"
            :class="{ 'is-drag-over': isDragOver }"
            @dragover.prevent="isDragOver = true"
            @dragleave="isDragOver = false"
            @drop="handleDrop"
          >
            <!-- 内嵌式标题与摘要头（告别顶部挤成一行） -->
            <div class="kb-editor-dochead">
              <input
                v-model="editorForm.title"
                type="text"
                class="kb-inline-title-input"
                placeholder="请输入文档标题..."
              />
              <input
                v-model="editorForm.summary"
                type="text"
                class="kb-inline-summary-input"
                placeholder="补充一句话摘要（可选，将展示在文章顶部与客户全文检索结果中）..."
              />
            </div>

            <textarea
              ref="textareaRef"
              v-model="editorForm.content"
              class="kb-textarea"
              placeholder="使用 Markdown 撰写操作手册...&#10;&#10;支持直接粘贴截图（Ctrl/Cmd+V）或拖入图片/视频上传至 OBS。"
              @scroll="handleEditorScroll"
              @click="onEditorCursorActivity(true)"
              @keyup="onEditorCursorActivity(false)"
              @focus="onEditorCursorActivity(false)"
              @paste="handlePaste"
            />
          </div>

          <div
            v-show="editorView !== 'edit'"
            ref="previewScrollRef"
            class="kb-editor-right"
            @scroll="handlePreviewScroll"
          >
            <div class="kb-preview-sheet">
              <h1 class="kb-article-title">{{ editorForm.title || '未命名文档' }}</h1>
              <p v-if="editorForm.summary" class="kb-article-summary">{{ editorForm.summary }}</p>
              <HelpMarkdownRenderer
                :content="editorForm.content"
                :doc-title="editorForm.title"
                :share-token="currentSiteObj?.shareToken"
                :doc-index="docIndexForLinks"
                :annotate-source-lines="true"
                :compact-media="editorView === 'split' && compactSplitMedia"
                empty-hint="在左侧输入 Markdown 即可实时预览客户阅读效果"
                @dblclick-source-line="jumpToSourceLine"
              />
            </div>
          </div>
        </div>
      </template>

      <!-- ==================== 模式 C：按需切入的原生批处理表格视图 ==================== -->
      <template v-else>
        <header class="kb-topbar">
          <div class="kb-topbar-left">
            <el-button size="small" text :icon="ArrowLeft" @click="canvasMode = 'reader'">返回知识库阅读</el-button>
            <div class="kb-vsep" />
            <span class="text-sm font-bold text-slate-900">
              批量文档管理 · {{ currentSiteObj ? `${currentSiteObj.productLine} / ${currentSiteObj.customerName}` : '全局文档' }}
            </span>
          </div>
          <div class="kb-topbar-right">
            <el-input
              v-model="batchKeyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="筛选本空间自有文档..."
              style="width: 210px"
            />
            <el-button size="small" :icon="Refresh" @click="loadSpaceDocs(false)">刷新</el-button>
          </div>
        </header>

        <div class="kb-batch-body">
          <div class="kb-batch-toolbar">
            <span class="text-xs text-slate-500">
              本空间自有文档 <strong class="font-mono-code text-slate-800">{{ batchOwnDocs.length }}</strong> 篇
              <template v-if="batchSelectedIds.length > 0">
                · 已选 <strong class="font-mono-code text-blue-600">{{ batchSelectedIds.length }}</strong> 篇
              </template>
            </span>

            <div v-if="canManage && batchSelectedIds.length > 0" class="flex items-center gap-2 ml-auto">
              <el-button size="small" @click="runBatchAction('publish')">批量发布</el-button>
              <el-button size="small" @click="runBatchAction('archive')">批量归档</el-button>
              <el-select
                v-model="batchTargetCatId"
                size="small"
                placeholder="移至目标栏目"
                style="width: 155px"
                :disabled="batchAllowedCategories.length === 0"
              >
                <el-option
                  v-for="c in batchAllowedCategories"
                  :key="c.id"
                  :label="`${c.parentId ? '↳ ' : ''}${c.name}`"
                  :value="c.id"
                />
              </el-select>
              <el-button size="small" :disabled="!batchTargetCatId" @click="runBatchAction('move_category')">
                移动
              </el-button>
              <el-button size="small" type="danger" plain @click="runBatchAction('delete')">批量删除</el-button>
            </div>
          </div>

          <div class="ledger-card">
            <div class="ledger-scroll">
              <table class="pm-grid-table">
                <thead>
                  <tr>
                    <th style="width: 38px">
                      <input
                        type="checkbox"
                        :checked="batchOwnDocs.length > 0 && batchSelectedIds.length === batchOwnDocs.length"
                        @change="toggleBatchAll(($event.target as HTMLInputElement).checked)"
                      />
                    </th>
                    <th style="width: 32%">文档标题</th>
                    <th style="width: 24%">所属栏目</th>
                    <th style="width: 12%">状态</th>
                    <th style="width: 16%">更新时间</th>
                    <th style="width: 16%">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in batchOwnDocs"
                    :key="row.id"
                    class="pm-grid-row"
                    :class="{ 'is-selected': batchSelectedIds.includes(row.id) }"
                  >
                    <td class="pm-grid-cell">
                      <input
                        type="checkbox"
                        :checked="batchSelectedIds.includes(row.id)"
                        @change="toggleBatchOne(row.id)"
                      />
                    </td>
                    <td class="pm-grid-cell">
                      <div class="asset-cell-stack">
                        <button type="button" class="kb-table-link" @click="openDocReader(row.id)">
                          {{ row.title }}
                        </button>
                        <span class="asset-secondary-text font-mono-code">/{{ row.slug }}</span>
                      </div>
                    </td>
                    <td class="pm-grid-cell">
                      <span class="text-xs text-slate-600">{{ row.categoryPath }}</span>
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
                      <span class="font-mono-code text-xs text-slate-500">
                        {{ dayjs(row.updatedAt).format('YYYY-MM-DD HH:mm') }}
                      </span>
                    </td>
                    <td class="pm-grid-cell">
                      <div class="asset-action-group">
                        <el-button link type="primary" size="small" @click="openDocReader(row.id)">阅读</el-button>
                        <el-button
                          v-if="canManage"
                          link
                          type="primary"
                          size="small"
                          @click="startEditDocById(row)"
                        >
                          编辑
                        </el-button>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="batchOwnDocs.length === 0">
                    <td colspan="6" class="asset-empty-td text-xs text-slate-400">当前空间暂无自有文档</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 右侧抽屉：文档属性配置 -->
    <AppDrawer v-model="propsDrawerOpen" title="文档属性设置" size="sm" :destroy-on-close="false">
      <el-form label-position="top" size="small">
        <el-form-item label="发布范围">
          <el-select v-model="editorForm.siteId" filterable style="width: 100%">
            <el-option :value="null" label="所有客户（全局文档）" />
            <el-option-group v-for="[line, lineSites] in sitesByProductLine" :key="line" :label="line">
              <el-option
                v-for="s in lineSites"
                :key="s.id"
                :label="`${s.customerName}${s.isGeneral ? ' · 产线通用' : ''}`"
                :value="s.id"
              />
            </el-option-group>
          </el-select>
          <div class="text-[11.5px] text-slate-500 mt-1.5 leading-relaxed">{{ editorAudienceHint }}</div>
        </el-form-item>

        <el-form-item label="所属栏目" required>
          <el-tree-select
            v-model="editorForm.categoryId"
            :data="editorCategoryTreeOptions"
            check-strictly
            default-expand-all
            filterable
            style="width: 100%"
          />
        </el-form-item>

        <el-form-item label="文档标识 (slug)" required>
          <el-input v-model="editorForm.slug" placeholder="例如：quickstart">
            <template #append>
              <el-button @click="editorForm.slug = titleToSlug(editorForm.title)">拼音生成</el-button>
            </template>
          </el-input>
        </el-form-item>

        <el-form-item label="文档摘要">
          <el-input v-model="editorForm.summary" type="textarea" :rows="3" placeholder="展示在文章标题下方与全文搜索结果中" />
        </el-form-item>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="排序值（越小越靠前）">
            <el-input-number v-model="editorForm.sortOrder" :min="0" :max="99999" style="width: 100%" />
          </el-form-item>
          <el-form-item label="置顶显示">
            <el-switch v-model="editorForm.isPinned" active-text="置顶" />
          </el-form-item>
        </div>

        <el-form-item label="内部备注（仅后台可见）">
          <el-input v-model="editorForm.internalNote" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
    </AppDrawer>

    <!-- 右侧抽屉：整本手册导出进度与下载 -->
    <AppDrawer
      v-model="exportDrawerOpen"
      :title="`${currentSiteObj ? currentSiteObj.name : '帮助中心'} · 手册导出`"
      size="sm"
    >
      <div class="kb-export-drawer">
        <p class="text-xs text-slate-500 m-0 leading-relaxed">
          将当前站点全部已发布文档打包为带封面与目录的整本手册，文件自动保留 {{ exportRetentionDays }} 天。
        </p>

        <div class="flex items-center gap-2">
          <el-button
            size="small"
            type="primary"
            :icon="Download"
            :loading="creatingExport === 'pdf'"
            @click="triggerSpaceExport('pdf')"
          >
            导出整本 PDF
          </el-button>
          <el-button
            size="small"
            :loading="creatingExport === 'md'"
            @click="triggerSpaceExport('md')"
          >
            导出 Markdown
          </el-button>
        </div>

        <div v-if="exportJobs.length === 0" class="kb-export-empty">
          暂无导出记录，点击上方按钮即可开始生成。
        </div>

        <div v-else class="kb-export-list">
          <div v-for="job in exportJobs" :key="job.id" class="kb-export-item">
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <span>{{ job.format === 'pdf' ? 'PDF 整本手册' : 'Markdown 源码合集' }}</span>
                <span class="kb-job-pill" :class="`is-${job.status}`">{{ exportStatusLabel(job.status) }}</span>
              </div>
              <div class="text-[11px] text-slate-400 mt-0.5 font-mono-code">
                {{ dayjs(job.createdAt).format('YYYY-MM-DD HH:mm') }}
              </div>
              <el-progress
                v-if="job.status === 'running' || job.status === 'queued'"
                :percentage="job.progress"
                :stroke-width="5"
                class="mt-2"
              />
              <div v-if="job.errorMessage" class="text-[11px] text-red-600 mt-1">{{ job.errorMessage }}</div>
            </div>
            <div class="shrink-0">
              <el-button v-if="job.status === 'ready'" size="small" type="primary" @click="downloadExportJob(job)">
                下载
              </el-button>
              <el-button
                v-else-if="job.status === 'failed' || job.status === 'expired'"
                size="small"
                @click="triggerSpaceExport(job.format)"
              >
                重试
              </el-button>
            </div>
          </div>
        </div>
      </div>
    </AppDrawer>

    <!-- 栏目新增 / 编辑抽屉 -->
    <AppDrawer v-model="catDialogOpen" :title="editingCatId ? '编辑栏目' : '新建栏目'" size="sm" mode="form">
      <el-form label-position="top" size="small">
        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="栏目名称" required>
            <el-input v-model="catForm.name" placeholder="例如：快速开始" />
          </el-form-item>
          <el-form-item label="标识 (slug)" required>
            <el-input v-model="catForm.slug" placeholder="quickstart">
              <template #append>
                <el-button @click="catForm.slug = titleToSlug(catForm.name)">生成</el-button>
              </template>
            </el-input>
          </el-form-item>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="所属作用域">
            <el-select v-model="catForm.siteId" style="width: 100%">
              <el-option :value="null" label="全局（全部客户可用）" />
              <el-option-group v-for="[line, lineSites] in sitesByProductLine" :key="line" :label="line">
                <el-option v-for="s in lineSites" :key="s.id" :label="s.customerName" :value="s.id" />
              </el-option-group>
            </el-select>
          </el-form-item>
          <el-form-item label="上级栏目">
            <el-select v-model="catForm.parentId" clearable style="width: 100%">
              <el-option :value="null" label="无（顶级栏目）" />
              <el-option
                v-for="c in spaceCategories.filter((x) => x.id !== editingCatId)"
                :key="c.id"
                :label="`${c.parentId ? '↳ ' : ''}${c.name}`"
                :value="c.id"
              />
            </el-select>
          </el-form-item>
        </div>

        <div class="grid grid-cols-3 gap-3">
          <el-form-item label="排序值">
            <el-input-number v-model="catForm.sortOrder" :min="0" :max="99999" style="width: 100%" />
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="catForm.status" style="width: 100%">
              <el-option label="启用" value="ACTIVE" />
              <el-option label="停用" value="DISABLED" />
            </el-select>
          </el-form-item>
          <el-form-item label="默认展开">
            <el-switch v-model="catForm.isDefaultOpen" />
          </el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button size="small" @click="catDialogOpen = false">取消</el-button>
        <el-button size="small" type="primary" :loading="catSubmitting" @click="submitCatForm">保存</el-button>
      </template>
    </AppDrawer>

    <!-- 历史 .md 相对断链巡检抽屉 -->
    <AppDrawer v-model="brokenDialogOpen" title="历史 .md 相对链接巡检" size="lg">
      <div class="kb-broken-tip">
        <el-icon><Warning /></el-icon>
        <span>
          扫描历史迁移文档中类似 <code>04-用户管理.md</code> 的相对链接。客户门户阅读时已内置自动解析跳转，也可在此一键批量重写为规范 <code>doc:slug</code>。
        </span>
      </div>
      <el-table v-loading="brokenLoading" :data="brokenLinks" max-height="520" size="small">
        <el-table-column label="文档" prop="docTitle" min-width="150" />
        <el-table-column label="范围" prop="siteLabel" width="135" />
        <el-table-column label="原链接" min-width="190">
          <template #default="{ row }">
            <code class="font-mono-code text-[11.5px]">{{ row.rawLink }}</code>
          </template>
        </el-table-column>
        <el-table-column label="匹配目标" min-width="150">
          <template #default="{ row }">
            <span v-if="row.matchedTargetSlug" class="text-emerald-700 font-medium">
              → {{ row.matchedTargetTitle }}
            </span>
            <span v-else class="text-amber-700">需手动处理</span>
          </template>
        </el-table-column>
        <el-table-column v-if="canManage" label="操作" width="76" align="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="jumpToBrokenDoc(row)">定位编辑</el-button>
          </template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button size="small" @click="brokenDialogOpen = false">关闭</el-button>
        <el-button
          v-if="canManage && fixableBrokenCount > 0"
          size="small"
          type="primary"
          :loading="brokenFixing"
          @click="runFixBrokenLinks"
        >
          一键修复 {{ fixableBrokenCount }} 处
        </el-button>
      </template>
    </AppDrawer>
  </div>
</template>

<style scoped>
.kb-page {
  height: 100%;
  display: flex;
  overflow: hidden;
  background: var(--surface-canvas);
}

/* ==================== 左侧知识库目录栏（284px） ==================== */
.kb-rail {
  width: 284px;
  flex-shrink: 0;
  background: var(--surface-sidebar);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.kb-rail-head {
  height: 52px;
  padding: 0 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.kb-space-trigger {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.kb-space-trigger:hover {
  background: var(--surface-card);
  border-color: var(--border-subtle);
}

.kb-space-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--brand-primary);
  flex-shrink: 0;
}

.kb-space-dot.is-general {
  background: #0ea5e9;
}

.kb-space-dot.is-global {
  background: #64748b;
}

.kb-space-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.kb-space-line {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kb-space-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kb-space-arrow {
  color: var(--text-muted);
  flex-shrink: 0;
}

.kb-space-menu {
  display: flex;
  flex-direction: column;
}

.kb-space-list {
  max-height: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.kb-space-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.kb-space-group.is-global-group {
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
}

.kb-space-group-label {
  padding: 2px 8px 3px;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}

.kb-space-row {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 12.5px;
  color: var(--text-secondary);
  text-align: left;
}

.kb-space-row:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.kb-space-row.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.kb-space-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kb-space-tag {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
  flex-shrink: 0;
}

.kb-space-cnt {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-icon-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.rail-icon-btn.is-xs {
  width: 22px;
  height: 22px;
}

.rail-icon-btn:hover {
  background: oklch(0.92 0.01 250);
  color: var(--text-primary);
}

.kb-rail-search {
  padding: 10px 10px 8px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex-shrink: 0;
}

.kb-rail-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.kb-status-seg {
  flex: 1;
  display: inline-flex;
  padding: 2px;
  border-radius: 6px;
  background: oklch(0.945 0.006 250);
  gap: 1px;
}

.kb-seg-chip {
  flex: 1;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
}

.kb-seg-chip:hover {
  color: var(--text-primary);
}

.kb-seg-chip.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.kb-inherit-chip {
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
}

.kb-inherit-chip.is-on {
  border-color: oklch(0.84 0.06 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.kb-outline-head {
  padding: 9px 12px 4px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.kb-outline-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}

.kb-outline-tools {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.kb-outline-text-btn {
  border: none;
  background: transparent;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
}

.kb-outline-text-btn:hover {
  background: oklch(0.93 0.008 250);
  color: var(--text-primary);
}

.kb-rail-tree {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 8px 16px;
}

.kb-rail-empty {
  padding: 32px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.kb-rail-foot {
  padding: 9px 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* ==================== 右侧主工作区 ==================== */
.kb-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

.kb-topbar {
  height: 52px;
  flex-shrink: 0;
  padding: 0 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.kb-topbar-left,
.kb-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.kb-breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  min-width: 0;
  overflow: hidden;
}

.kb-crumb-space {
  color: var(--text-muted);
  font-weight: 500;
  white-space: nowrap;
}

.kb-crumb-sep {
  color: var(--border-strong);
}

.kb-crumb-cat {
  color: var(--text-primary);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kb-vsep {
  width: 1px;
  height: 15px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.kb-export-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #16a34a;
  margin-left: 4px;
}

/* ==================== 模式 A：画布衬底 + 白纸阅读 + 悬浮 TOC ==================== */
.kb-reader-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 28px 64px;
  background: var(--surface-canvas);
}

.kb-reader-layout {
  max-width: 840px;
  margin: 0 auto;
}

.kb-reader-layout.has-toc {
  max-width: 1076px;
  display: grid;
  grid-template-columns: minmax(0, 824px) 204px;
  justify-content: center;
  gap: 28px;
  align-items: start;
}

.kb-doc-sheet {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 34px 44px 40px;
  box-shadow: 0 1px 3px oklch(0.2 0.02 250 / 0.04);
  min-width: 0;
}

.kb-inherit-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 13px;
  margin-bottom: 20px;
  border-radius: 7px;
  background: var(--brand-soft);
  border: 1px solid oklch(0.88 0.04 258);
  font-size: 12px;
  color: var(--text-secondary);
}

.kb-doc-header {
  padding-bottom: 16px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--border-subtle);
}

.kb-article-title {
  margin: 0 0 10px;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.28;
  color: var(--text-primary);
}

.kb-article-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-muted);
}

.kb-scope-tag {
  padding: 1px 7px;
  border-radius: 5px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.kb-slug-chip {
  border: none;
  background: var(--surface-canvas);
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
}

.kb-slug-chip:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.kb-meta-pill {
  padding: 0 6px;
  border-radius: 4px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
  font-size: 11px;
  font-weight: 600;
}

.kb-article-summary {
  margin: 0 0 18px;
  padding: 10px 14px;
  border-radius: 0 7px 7px 0;
  background: var(--surface-canvas);
  border-left: 3px solid var(--brand-primary);
  font-size: 13.5px;
  color: var(--text-secondary);
  line-height: 1.65;
}

.kb-internal-note {
  margin: 0 0 18px;
  padding: 8px 12px;
  border-radius: 7px;
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  font-size: 12px;
  color: var(--status-warning-fg);
  display: flex;
  align-items: baseline;
  gap: 8px;
  line-height: 1.55;
}

.kb-internal-note-label {
  font-weight: 700;
  flex-shrink: 0;
}

/* 上一篇 / 下一篇 */
.kb-doc-pager {
  margin-top: 38px;
  padding-top: 20px;
  border-top: 1px solid var(--border-subtle);
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.kb-pager-card {
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--surface-card);
  padding: 11px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.kb-pager-card:hover {
  border-color: var(--brand-primary);
  background: var(--surface-canvas);
}

.kb-pager-card.is-next {
  text-align: right;
  align-items: flex-end;
}

.kb-pager-dir {
  font-size: 11px;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.kb-pager-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

/* 右侧悬浮本页目录 */
.kb-toc-aside {
  position: sticky;
  top: 4px;
}

.kb-toc-sticky {
  padding: 6px 0 16px;
}

.kb-toc-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  margin-bottom: 8px;
  padding-left: 11px;
}

.kb-toc-nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-left: 1px solid var(--border-subtle);
  max-height: calc(100vh - 180px);
  overflow-y: auto;
}

.kb-toc-link {
  padding: 3px 0 3px 11px;
  margin-left: -1px;
  border-left: 2px solid transparent;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
  text-decoration: none;
  transition: color 120ms ease, border-color 120ms ease;
}

.kb-toc-link.is-h3 {
  padding-left: 20px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.kb-toc-link:hover {
  color: var(--text-primary);
}

.kb-toc-link.is-active {
  color: var(--brand-primary);
  font-weight: 600;
  border-left-color: var(--brand-primary);
}

@media (max-width: 1280px) {
  .kb-reader-layout.has-toc {
    grid-template-columns: minmax(0, 840px);
  }
  .kb-toc-aside {
    display: none;
  }
}

.kb-empty-state {
  max-width: 420px;
  margin: 14vh auto 0;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.kb-empty-icon {
  width: 52px;
  height: 52px;
  border-radius: 12px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
  display: grid;
  place-items: center;
}

.kb-empty-state h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.kb-empty-state p {
  margin: 0 0 6px;
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.6;
}

/* ==================== 模式 B：舒展原地编辑器 ==================== */
.kb-editor-meta-pill {
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  max-width: 320px;
  overflow: hidden;
  white-space: nowrap;
}

.kb-editor-meta-pill:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.kb-dirty-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
  flex-shrink: 0;
}

.kb-saved-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.kb-seg-group {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.kb-seg-btn {
  border: none;
  background: transparent;
  padding: 3px 9px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

.kb-seg-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.kb-md-bar {
  flex-shrink: 0;
  padding: 5px 16px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.kb-md-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.kb-tb-btn {
  height: 25px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.kb-tb-btn:hover:not(:disabled) {
  background: var(--surface-canvas);
  border-color: var(--border-subtle);
  color: var(--text-primary);
}

.kb-tb-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.kb-md-bar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
}

.kb-editor-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  overflow: hidden;
  background: var(--surface-card);
}

.kb-editor-grid.is-split {
  grid-template-columns: 1fr 1fr;
}

.kb-editor-grid.is-edit,
.kb-editor-grid.is-preview {
  grid-template-columns: 1fr;
}

.kb-editor-left {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  background: var(--surface-card);
  position: relative;
}

.kb-editor-left.is-drag-over::after {
  content: '松开鼠标上传图片 / 视频至 OBS';
  position: absolute;
  inset: 12px;
  border-radius: 8px;
  border: 2px dashed var(--brand-primary);
  background: oklch(0.96 0.03 258 / 0.92);
  color: var(--brand-primary);
  font-weight: 600;
  display: grid;
  place-items: center;
  pointer-events: none;
}

.kb-editor-dochead {
  padding: 18px 26px 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.kb-inline-title-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  font-family: inherit;
}

.kb-inline-title-input::placeholder {
  color: var(--text-muted);
  font-weight: 500;
}

.kb-inline-summary-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
  color: var(--text-secondary);
  font-family: inherit;
}

.kb-inline-summary-input::placeholder {
  color: var(--text-muted);
}

.kb-textarea {
  flex: 1;
  width: 100%;
  min-height: 0;
  border: none;
  outline: none;
  resize: none;
  padding: 18px 26px 80px;
  overflow-y: auto;
  font-family: var(--font-mono);
  font-size: 13.5px;
  line-height: 1.78;
  color: var(--text-primary);
}

.kb-editor-right {
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  background: var(--surface-canvas);
  padding: 20px 28px 80px;
}

.kb-preview-sheet {
  max-width: 780px;
  margin: 0 auto;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 28px 36px 40px;
}

.kb-link-list {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.kb-link-opt {
  border: none;
  background: transparent;
  padding: 5px 8px;
  border-radius: 5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
}

.kb-link-opt:hover {
  background: var(--surface-hover);
}

/* ==================== 模式 C：批处理表格 ==================== */
.kb-batch-body {
  flex: 1;
  min-height: 0;
  padding: 12px 16px 14px;
  background: var(--surface-canvas);
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.kb-batch-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
}

.ledger-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
}

.ledger-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.kb-table-link {
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
}

.kb-table-link:hover {
  color: var(--brand-primary);
  text-decoration: underline;
}

/* ==================== 导出抽屉 & 断链弹窗 ==================== */
.kb-export-drawer {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.kb-export-empty {
  padding: 28px 16px;
  border-radius: 8px;
  border: 1px dashed var(--border-default);
  background: var(--surface-canvas);
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

.kb-export-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.kb-export-item {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.kb-job-pill {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
}

.kb-job-pill.is-queued,
.kb-job-pill.is-running {
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.kb-job-pill.is-ready {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.kb-job-pill.is-failed {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.kb-job-pill.is-expired {
  background: var(--surface-canvas);
  color: var(--text-muted);
}

.kb-broken-tip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  margin-bottom: 12px;
  border-radius: 8px;
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  color: var(--status-warning-fg);
  font-size: 12.5px;
  line-height: 1.55;
}
</style>
