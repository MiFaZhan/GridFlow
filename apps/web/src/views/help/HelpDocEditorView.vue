<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { isNavigationFailure, onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowLeft,
  Check,
  Document,
  Link,
  Picture,
  Setting,
  VideoCamera,
  View
} from '@element-plus/icons-vue'
import type { HelpDocCategoryDTO, HelpDocListItemDTO, HelpDocStatus, HelpSiteDTO } from '@proj-manager/shared'
import { helpApi } from '@/api/help'
import { useAuthStore } from '@/stores/auth'
import { useMarkdownSplitSync } from '@/composables/useMarkdownSplitSync'
import HelpMarkdownRenderer from '@/components/help/HelpMarkdownRenderer.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'
import { HELP_PREVIEW_STORAGE_KEY, titleToSlug, type HelpPreviewPayload } from '@/utils/help'
import {
  clearPendingCreatedDocState,
  consumePendingCreatedDocState,
  HelpDocSaveTracker,
  serializeHelpDocSnapshot,
  stashPendingCreatedDocState,
  type HelpDocSnapshotFields
} from '@/utils/editor-save-guard'

interface CatTreeSelectNode {
  value: number
  label: string
  disabled?: boolean
  children?: CatTreeSelectNode[]
}

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const canManage = computed(() => auth.can('help:doc:manage'))
const docId = computed(() => {
  const raw = route.params.id
  return raw ? Number(raw) : null
})
const isEditMode = computed(() => Boolean(docId.value))

const loading = ref(false)
const saving = ref(false)
const viewMode = ref<'edit' | 'split' | 'preview'>('split')
const syncScroll = ref(true)
const compactSplitMedia = ref(true)
const propsDrawerOpen = ref(false)

const sites = ref<HelpSiteDTO[]>([])
const categories = ref<HelpDocCategoryDTO[]>([])
const siteDocsForLink = ref<HelpDocListItemDTO[]>([])
const docLinkQuery = ref('')
const docLinkPopoverOpen = ref(false)

const uploadingImage = ref(false)
const uploadingVideo = ref(false)
const videoUploadProgress = ref(0)
const isDragOver = ref(false)

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const previewScrollRef = ref<HTMLDivElement | null>(null)
const imageInputRef = ref<HTMLInputElement | null>(null)
const videoInputRef = ref<HTMLInputElement | null>(null)

const form = reactive({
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

const initialSnapshot = ref('')
const saveTracker = new HelpDocSaveTracker()
function getFormSnapshotFields(): HelpDocSnapshotFields {
  return {
    siteId: form.siteId,
    categoryId: form.categoryId,
    title: form.title,
    slug: form.slug,
    summary: form.summary,
    content: form.content,
    status: form.status,
    sortOrder: form.sortOrder,
    isPinned: form.isPinned,
    internalNote: form.internalNote
  }
}
const currentSnapshot = computed(() => serializeHelpDocSnapshot(getFormSnapshotFields()))
const isDirty = computed(() => Boolean(initialSnapshot.value) && currentSnapshot.value !== initialSnapshot.value)
const skipLeaveGuard = ref(false)

const sitesByProductLine = computed(() => {
  const map = new Map<string, HelpSiteDTO[]>()
  for (const s of sites.value) {
    const arr = map.get(s.productLine) ?? []
    arr.push(s)
    map.set(s.productLine, arr)
  }
  return [...map.entries()]
})

const selectedSiteObj = computed(() =>
  form.siteId !== null ? sites.value.find((s) => s.id === form.siteId) ?? null : null
)

const audienceHint = computed(() => {
  if (form.siteId === null) {
    return '全局文档：发布后，所有产品线与客户站点均可查看（同 slug 时会被产线通用或客户专版覆写）。'
  }
  const s = selectedSiteObj.value
  if (!s) return ''
  if (s.status !== 'ACTIVE') return '当前所选站点已停用，重新启用后客户才能查看。'
  if (s.isGeneral) {
    return s.sharedAudienceNames.length > 0
      ? `产线通用基线：发布后，「${s.productLine}」通用版及 ${s.sharedAudienceNames.join('、')} 等 ${s.sharedAudienceNames.length} 个已启用专版均可查看。`
      : `产线通用基线：发布后，「${s.productLine}」产线所有客户专版将自动继承展示。`
  }
  return `客户专版：发布后，仅「${s.productLine} / ${s.customerName}」可见（同 slug 将优先覆盖通用版文档）。`
})

// 按当前发布范围动态过滤可用栏目树
const categoryTreeOptions = computed<CatTreeSelectNode[]>(() => {
  const target = form.siteId
  const compatible = new Set<number>()
  for (const c of categories.value) {
    if (c.allowedSiteIds.includes(target)) compatible.add(c.id)
  }
  // 保留已保存但作用域不匹配的旧栏目节点（标明提示）
  const keepIds = new Set<number>(compatible)
  if (form.categoryId) keepIds.add(form.categoryId)
  // 把兼容节点的祖先链也加入树中以保持层级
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
    const list = (childrenByParent.get(parentId) ?? []).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    return list.map((c) => {
      const ok = compatible.has(c.id)
      const scopeSuffix = c.customerName ? `（${c.productLine} / ${c.customerName}）` : ''
      const children = build(c.id)
      return {
        value: c.id,
        label: `${c.name}${scopeSuffix}${!ok ? ' [范围不匹配]' : ''}`,
        disabled: !ok,
        children: children.length > 0 ? children : undefined
      }
    })
  }
  return build(null)
})

const categoryScopeMismatch = computed(() => {
  if (!form.categoryId) return false
  const cat = categories.value.find((c) => c.id === form.categoryId)
  if (!cat) return false
  return !cat.allowedSiteIds.includes(form.siteId)
})

const filteredDocsForLink = computed(() => {
  const kw = docLinkQuery.value.trim().toLowerCase()
  return siteDocsForLink.value
    .filter((d) => !kw || d.title.toLowerCase().includes(kw) || d.slug.toLowerCase().includes(kw))
    .slice(0, 15)
})

const docIndexForPreview = computed(() =>
  siteDocsForLink.value.map((d) => ({ slug: d.slug, title: d.title }))
)

async function loadSiteDocsForLink() {
  try {
    const res = await helpApi.listDocs({
      siteId: form.siteId !== null ? String(form.siteId) : 'all',
      includeInherited: form.siteId !== null,
      pageSize: 500
    })
    siteDocsForLink.value = res.items
  } catch {
    // ignore
  }
}

function applyFormSnapshotFields(fields: HelpDocSnapshotFields) {
  form.siteId = fields.siteId
  form.categoryId = fields.categoryId
  form.title = fields.title
  form.slug = fields.slug
  form.summary = fields.summary
  form.content = fields.content
  form.status = fields.status as HelpDocStatus
  form.sortOrder = fields.sortOrder
  form.isPinned = fields.isPinned
  form.internalNote = fields.internalNote
}

async function initPage() {
  loading.value = true
  const currentDocId = docId.value
  // 若来自「新建保存 -> 跳转编辑页」交接，优先立即消费并回填用户最新编辑态与已保存基线，
  // 避免在等待站点/栏目列表异步加载期间丢失交接态或被服务端旧内容回盖。
  const pendingCreated = currentDocId ? consumePendingCreatedDocState(currentDocId) : null
  if (pendingCreated) {
    applyFormSnapshotFields(pendingCreated.form)
    propsDrawerOpen.value = false
    saveTracker.setBaseline(pendingCreated.savedSnapshot)
    initialSnapshot.value = pendingCreated.savedSnapshot
  }

  try {
    const [siteRes, catRes] = await Promise.all([helpApi.listSites(), helpApi.listCategories()])
    sites.value = siteRes.items
    categories.value = catRes.items

    if (currentDocId) {
      if (!pendingCreated) {
        const detail = await helpApi.getDoc(currentDocId)
        if (docId.value !== currentDocId) return
        form.siteId = detail.siteId
        form.categoryId = detail.categoryId
        form.title = detail.title
        form.slug = detail.slug
        form.summary = detail.summary
        form.content = detail.content
        form.status = detail.status
        form.sortOrder = detail.sortOrder
        form.isPinned = detail.isPinned
        form.internalNote = detail.internalNote
        propsDrawerOpen.value = false
        saveTracker.setBaseline(currentSnapshot.value)
        initialSnapshot.value = currentSnapshot.value
      }
    } else {
      const qSiteId = route.query.siteId ? Number(route.query.siteId) : null
      const qCatId = route.query.categoryId ? Number(route.query.categoryId) : null
      form.siteId = qSiteId && Number.isInteger(qSiteId) ? qSiteId : null
      form.categoryId = qCatId && Number.isInteger(qCatId) ? qCatId : null
      form.title = ''
      form.slug = ''
      form.summary = ''
      form.content = ''
      form.status = 'DRAFT'
      form.sortOrder = 0
      form.isPinned = false
      form.internalNote = ''
      propsDrawerOpen.value = !form.categoryId
      saveTracker.setBaseline(currentSnapshot.value)
      initialSnapshot.value = currentSnapshot.value
    }

    await loadSiteDocsForLink()
  } finally {
    loading.value = false
  }
}

watch(docId, (nextId, prevId) => {
  if (nextId === prevId) return
  if (nextId && prevId === null) {
    // 组件实例在新建页 -> 编辑页就地复用时，消费交接态并保留实时表单中的追加编辑，不触发服务端旧数据回盖
    const pendingCreated = consumePendingCreatedDocState(nextId)
    if (pendingCreated) {
      saveTracker.setBaseline(pendingCreated.savedSnapshot)
      initialSnapshot.value = pendingCreated.savedSnapshot
      propsDrawerOpen.value = false
      return
    }
  }
  void initPage()
})

watch(() => form.siteId, () => {
  void loadSiteDocsForLink()
})

function handleBeforeUnload(event: BeforeUnloadEvent) {
  if (isDirty.value) {
    event.preventDefault()
    event.returnValue = ''
  }
}

function handleKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (canManage.value && !saving.value) {
      void saveDocument(form.status)
    }
  }
}

onMounted(() => {
  void initPage()
  window.addEventListener('beforeunload', handleBeforeUnload)
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload)
  window.removeEventListener('keydown', handleKeydown)
})

onBeforeRouteLeave(async () => {
  if (skipLeaveGuard.value || !isDirty.value) return true
  try {
    await ElMessageBox.confirm('当前文档有未保存的修改，离开后修改将丢失。', '确认离开编辑页？', {
      type: 'warning',
      confirmButtonText: '放弃修改并离开',
      cancelButtonText: '继续编辑'
    })
    return true
  } catch {
    return false
  }
})

function autoGenerateSlug() {
  const s = titleToSlug(form.title)
  if (s) form.slug = s
  else ElMessage.info('请先输入文档标题')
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
  content: computed(() => form.content),
  enabled: computed(() => viewMode.value === 'split' && syncScroll.value)
})

// ---- Markdown 快捷插入工具 ----
function wrapSelection(prefix: string, suffix = '', placeholder = '') {
  const ta = textareaRef.value
  if (!ta) return
  const start = ta.selectionStart ?? 0
  const end = ta.selectionEnd ?? 0
  const selected = form.content.slice(start, end) || placeholder
  const before = form.content.slice(0, start)
  const after = form.content.slice(end)
  form.content = `${before}${prefix}${selected}${suffix}${after}`
  window.requestAnimationFrame(() => {
    ta.focus()
    const nextStart = start + prefix.length
    ta.setSelectionRange(nextStart, nextStart + selected.length)
  })
}

function insertBlock(snippet: string) {
  const ta = textareaRef.value
  if (!ta) {
    form.content = form.content ? `${form.content}\n\n${snippet}` : snippet
    return
  }
  const start = ta.selectionStart ?? form.content.length
  const end = ta.selectionEnd ?? form.content.length
  const before = form.content.slice(0, start)
  const after = form.content.slice(end)
  const lead = before && !before.endsWith('\n') ? '\n\n' : before && !before.endsWith('\n\n') ? '\n' : ''
  const trail = after && !after.startsWith('\n') ? '\n\n' : ''
  form.content = `${before}${lead}${snippet}${trail}${after}`
  const cursor = (before + lead + snippet).length
  window.requestAnimationFrame(() => {
    ta.focus()
    ta.setSelectionRange(cursor, cursor)
  })
}

function insertTableTemplate() {
  insertBlock('| 列名一 | 列名二 | 说明 |\n| --- | --- | --- |\n| 示例内容 | 示例值 | 补充说明 |')
}

function insertInternalDocLink(doc: HelpDocListItemDTO) {
  wrapSelection(`[${doc.title}](doc:${doc.slug})`, '', '')
  docLinkPopoverOpen.value = false
}

// ---- 图片 & 视频上传（按钮 + 粘贴 + 拖拽） ----
async function doUploadImage(file: File) {
  if (!canManage.value) return
  uploadingImage.value = true
  try {
    const res = await helpApi.uploadImage(file)
    insertBlock(res.markdown)
    ElMessage.success(`图片「${file.name}」已上传至 OBS 并插入正文`)
  } finally {
    uploadingImage.value = false
  }
}

async function doUploadVideo(file: File) {
  if (!canManage.value) return
  uploadingVideo.value = true
  videoUploadProgress.value = 0
  try {
    const res = await helpApi.uploadVideo(file, (p) => {
      videoUploadProgress.value = p
    })
    insertBlock(res.markdown)
    ElMessage.success(`视频「${file.name}」已上传并插入正文`)
  } finally {
    uploadingVideo.value = false
    videoUploadProgress.value = 0
  }
}

function onImageFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void doUploadImage(file)
}

function onVideoFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void doUploadVideo(file)
}

function handlePaste(event: ClipboardEvent) {
  if (!canManage.value) return
  const items = event.clipboardData?.items
  if (!items) return
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file) {
        event.preventDefault()
        void doUploadImage(file)
        return
      }
    }
  }
}

function handleDrop(event: DragEvent) {
  isDragOver.value = false
  if (!canManage.value) return
  const file = event.dataTransfer?.files?.[0]
  if (!file) return
  if (file.type.startsWith('image/')) {
    event.preventDefault()
    void doUploadImage(file)
  } else if (file.type.startsWith('video/')) {
    event.preventDefault()
    void doUploadVideo(file)
  }
}

function openCustomerPreview() {
  const site = selectedSiteObj.value
  const cat = categories.value.find((c) => c.id === form.categoryId)
  const payload: HelpPreviewPayload = {
    title: form.title.trim() || '未命名文档',
    summary: form.summary.trim(),
    content: form.content,
    siteName: site?.name || '帮助中心',
    productLine: site?.productLine || 'GridFlow 帮助中心',
    customerName: site?.customerName || '所有客户（预览）',
    categoryPath: cat ? [cat.name] : [],
    shareToken: site?.shareToken
  }
  localStorage.setItem(HELP_PREVIEW_STORAGE_KEY, JSON.stringify(payload))
  window.open('/help-preview', '_blank', 'noopener')
}

async function saveDocument(targetStatus?: HelpDocStatus) {
  if (!form.title.trim()) {
    ElMessage.warning('请输入文档标题')
    return
  }
  if (!form.slug.trim()) {
    autoGenerateSlug()
  }
  if (!form.slug.trim()) {
    ElMessage.warning('请填写文档标识 (slug)')
    propsDrawerOpen.value = true
    return
  }
  if (!form.categoryId) {
    ElMessage.warning('请选择所属栏目')
    propsDrawerOpen.value = true
    return
  }

  const nextStatus = targetStatus ?? form.status
  if (nextStatus === 'PUBLISHED' && categoryScopeMismatch.value) {
    ElMessage.warning('当前所选栏目与文档发布范围不匹配，请先在文档属性中更换可用栏目')
    propsDrawerOpen.value = true
    return
  }

  saving.value = true
  try {
    const fieldsAtSubmit = getFormSnapshotFields()
    const saveToken = saveTracker.beginSave(fieldsAtSubmit, nextStatus)
    const payload = {
      siteId: fieldsAtSubmit.siteId,
      categoryId: fieldsAtSubmit.categoryId!,
      title: fieldsAtSubmit.title.trim(),
      slug: fieldsAtSubmit.slug.trim(),
      summary: fieldsAtSubmit.summary.trim(),
      content: fieldsAtSubmit.content,
      status: nextStatus,
      sortOrder: Number(fieldsAtSubmit.sortOrder) || 0,
      isPinned: fieldsAtSubmit.isPinned,
      internalNote: fieldsAtSubmit.internalNote.trim()
    }

    if (docId.value) {
      await helpApi.updateDoc(docId.value, payload)
      const outcome = saveTracker.completeSave(saveToken, getFormSnapshotFields())
      if (outcome.applied) {
        if (outcome.shouldUpdateStatus) {
          form.status = nextStatus
        }
        initialSnapshot.value = outcome.nextBaseline
      }
      ElMessage.success(nextStatus === 'PUBLISHED' ? '文档已保存并发布' : '文档已保存')
    } else {
      const created = await helpApi.createDoc(payload)
      const outcome = saveTracker.completeSave(saveToken, getFormSnapshotFields())
      if (outcome.applied) {
        if (outcome.shouldUpdateStatus) {
          form.status = nextStatus
        }
        initialSnapshot.value = outcome.nextBaseline
      }
      stashPendingCreatedDocState(created.id, {
        form: getFormSnapshotFields(),
        savedSnapshot: initialSnapshot.value
      })
      skipLeaveGuard.value = true
      ElMessage.success(nextStatus === 'PUBLISHED' ? '文档已创建并发布' : '草稿已创建')
      try {
        const navResult = await router.replace({
          name: 'help-doc-edit',
          params: { id: String(created.id) }
        })
        // 仅在路由跳转被取消/失败时清理暂存，成功跳转时留待目标编辑页真正消费后再删除
        if (isNavigationFailure(navResult)) {
          clearPendingCreatedDocState(created.id)
        }
      } catch (err) {
        clearPendingCreatedDocState(created.id)
        throw err
      } finally {
        skipLeaveGuard.value = false
      }
    }
  } finally {
    saving.value = false
  }
}

function goBack() {
  void router.push({
    path: '/help/docs',
    query: form.siteId !== null ? { siteId: String(form.siteId) } : undefined
  })
}
</script>

<template>
  <div v-loading="loading" class="editor-shell">
    <!-- 顶部固定工具栏（48px 与知识库原生栏位对齐） -->
    <header class="editor-topbar">
      <div class="editor-topbar-left">
        <el-button size="small" text @click="goBack">
          <el-icon><ArrowLeft /></el-icon>
          <span>返回知识库</span>
        </el-button>
        <div class="editor-vdivider" />
        <input
          v-model="form.title"
          type="text"
          class="editor-title-input"
          placeholder="输入文档标题..."
          :disabled="!canManage"
        />
        <span v-if="isDirty" class="editor-dirty-dot" title="有未保存修改（⌘/Ctrl+S 快捷保存）">未保存</span>
      </div>

      <div class="editor-topbar-right">
        <div class="editor-mode-switch" role="group" aria-label="视图模式">
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ 'is-active': viewMode === 'edit' }"
            @click="viewMode = 'edit'"
          >
            写作
          </button>
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ 'is-active': viewMode === 'split' }"
            @click="viewMode = 'split'"
          >
            双栏
          </button>
          <button
            type="button"
            class="editor-mode-btn"
            :class="{ 'is-active': viewMode === 'preview' }"
            @click="viewMode = 'preview'"
          >
            预览
          </button>
        </div>

        <el-button
          size="small"
          :type="categoryScopeMismatch || !form.categoryId ? 'warning' : 'default'"
          :plain="categoryScopeMismatch || !form.categoryId"
          @click="propsDrawerOpen = true"
        >
          <el-icon><Setting /></el-icon>
          <span>文档属性</span>
        </el-button>

        <el-button size="small" @click="openCustomerPreview">
          <el-icon><View /></el-icon>
          <span>客户预览</span>
        </el-button>

        <template v-if="canManage">
          <el-button size="small" :loading="saving" @click="saveDocument('DRAFT')">存草稿</el-button>
          <el-button size="small" type="primary" :loading="saving" @click="saveDocument('PUBLISHED')">
            <el-icon><Check /></el-icon>
            <span>{{ isEditMode && form.status === 'PUBLISHED' ? '保存更新' : '发布' }}</span>
          </el-button>
        </template>
      </div>
    </header>

    <!-- 右侧抽屉：文档属性配置（不干扰写作主视野） -->
    <AppDrawer v-model="propsDrawerOpen" title="文档属性设置" size="sm" :destroy-on-close="false">
      <el-form label-position="top" size="small">
        <el-form-item label="发布范围">
          <el-select v-model="form.siteId" filterable :disabled="!canManage" style="width: 100%">
            <el-option :value="null" label="所有客户（全局文档）" />
            <el-option-group v-for="[line, lineSites] in sitesByProductLine" :key="line" :label="line">
              <el-option
                v-for="s in lineSites"
                :key="s.id"
                :label="`${s.customerName}${s.isGeneral ? ' · 产线通用基线' : ''}${s.status !== 'ACTIVE' ? ' [已停用]' : ''}`"
                :value="s.id"
              />
            </el-option-group>
          </el-select>
          <small class="editor-field-hint">{{ audienceHint }}</small>
        </el-form-item>

        <el-form-item label="所属栏目" required>
          <el-tree-select
            v-model="form.categoryId"
            :data="categoryTreeOptions"
            check-strictly
            default-expand-all
            filterable
            placeholder="请选择所属栏目"
            :disabled="!canManage"
            style="width: 100%"
          />
          <small v-if="categoryScopeMismatch" class="editor-field-hint is-warn">
            当前栏目与发布范围不匹配，发布前请重新选择可用栏目。
          </small>
        </el-form-item>

        <el-form-item label="文档标识 (slug)" required>
          <el-input v-model="form.slug" placeholder="例如：quickstart-guide" :disabled="!canManage">
            <template #append>
              <el-button :disabled="!canManage" @click="autoGenerateSlug">拼音生成</el-button>
            </template>
          </el-input>
        </el-form-item>

        <el-form-item label="文档摘要（显示在文章顶部与搜索结果中）">
          <el-input
            v-model="form.summary"
            type="textarea"
            :rows="3"
            placeholder="简明介绍本篇文档涵盖的操作场景与要点..."
            :disabled="!canManage"
          />
        </el-form-item>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="排序值（越小越靠前）">
            <el-input-number v-model="form.sortOrder" :min="0" :max="99999" :disabled="!canManage" style="width: 100%" />
          </el-form-item>
          <el-form-item label="置顶显示">
            <el-switch v-model="form.isPinned" :disabled="!canManage" active-text="置顶" />
          </el-form-item>
        </div>

        <el-form-item label="内部备注（仅后台可见）">
          <el-input
            v-model="form.internalNote"
            type="textarea"
            :rows="2"
            placeholder="记录文档维护人、待补充截图或客户定制背景..."
            :disabled="!canManage"
          />
        </el-form-item>
      </el-form>
    </AppDrawer>

    <!-- 吸顶 Markdown 工具栏（彻底告别上传按钮被甩在最上方） -->
    <div v-if="viewMode !== 'preview'" class="editor-md-toolbar">
      <div class="editor-toolbar-group">
        <button type="button" class="md-tb-btn" title="二级标题" @click="wrapSelection('## ', '', '二级标题')">H2</button>
        <button type="button" class="md-tb-btn" title="三级标题" @click="wrapSelection('### ', '', '三级标题')">H3</button>
        <button type="button" class="md-tb-btn" title="加粗" @click="wrapSelection('**', '**', '加粗文字')"><b>B</b></button>
        <button type="button" class="md-tb-btn" title="斜体" @click="wrapSelection('*', '*', '斜体文字')"><i>I</i></button>
        <button type="button" class="md-tb-btn" title="行内代码" @click="wrapSelection('`', '`', 'code')">`code`</button>
        <button type="button" class="md-tb-btn" title="无序列表" @click="insertBlock('- 列表项 1\n- 列表项 2')">列表</button>
        <button type="button" class="md-tb-btn" title="引用提示" @click="insertBlock('> 提示内容')">引用</button>
        <button type="button" class="md-tb-btn" title="代码块" @click="insertBlock('```\n代码内容\n```')">代码块</button>
        <button type="button" class="md-tb-btn" title="插入表格" @click="insertTableTemplate">表格</button>
      </div>

      <div class="editor-toolbar-sep" />

      <div class="editor-toolbar-group">
        <el-popover v-model:visible="docLinkPopoverOpen" placement="bottom-start" :width="320" trigger="click">
          <template #reference>
            <button type="button" class="md-tb-btn is-accent">
              <el-icon :size="13"><Link /></el-icon>
              <span>插入站内文档</span>
            </button>
          </template>
          <div class="doc-link-picker">
            <el-input v-model="docLinkQuery" size="small" placeholder="搜索同站点文档标题或 slug..." clearable />
            <div class="doc-link-list">
              <button
                v-for="item in filteredDocsForLink"
                :key="item.id"
                type="button"
                class="doc-link-option"
                @click="insertInternalDocLink(item)"
              >
                <el-icon :size="13"><Document /></el-icon>
                <span class="doc-link-opt-title">{{ item.title }}</span>
                <code class="font-mono-code">{{ item.slug }}</code>
              </button>
              <div v-if="filteredDocsForLink.length === 0" class="doc-link-empty">无匹配文档</div>
            </div>
          </div>
        </el-popover>

        <button
          v-if="canManage"
          type="button"
          class="md-tb-btn is-accent"
          :disabled="uploadingImage"
          @click="imageInputRef?.click()"
        >
          <el-icon :size="13"><Picture /></el-icon>
          <span>{{ uploadingImage ? '图片上传中...' : '上传图片' }}</span>
        </button>

        <button
          v-if="canManage"
          type="button"
          class="md-tb-btn is-accent"
          :disabled="uploadingVideo"
          @click="videoInputRef?.click()"
        >
          <el-icon :size="13"><VideoCamera /></el-icon>
          <span>
            {{ uploadingVideo ? `视频上传 ${videoUploadProgress}%` : '上传视频' }}
          </span>
        </button>

        <input
          ref="imageInputRef"
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          hidden
          @change="onImageFileChange"
        />
        <input
          ref="videoInputRef"
          type="file"
          accept="video/mp4,video/webm,video/ogg,video/quicktime"
          hidden
          @change="onVideoFileChange"
        />
      </div>

      <div class="editor-toolbar-right">
        <span class="editor-paste-tip">按行精准对齐 · 双击右侧块定位源码 · 支持粘贴截图上传 OBS</span>
        <el-checkbox v-if="viewMode === 'split'" v-model="compactSplitMedia" size="small">图/视频限高</el-checkbox>
        <el-checkbox v-if="viewMode === 'split'" v-model="syncScroll" size="small">精准同步</el-checkbox>
      </div>
    </div>

    <!-- 独立双栏滚动主区 -->
    <div class="editor-workspace" :class="`mode-${viewMode}`">
      <div
        v-show="viewMode !== 'preview'"
        class="editor-pane-left"
        :class="{ 'is-drag-over': isDragOver }"
        @dragover.prevent="isDragOver = true"
        @dragleave="isDragOver = false"
        @drop="handleDrop"
      >
        <textarea
          ref="textareaRef"
          v-model="form.content"
          class="editor-textarea"
          :disabled="!canManage"
          placeholder="使用 Markdown 编写帮助文档...

## 操作步骤
1. 点击左侧菜单进入功能页
2. 填写关键信息并保存

- 支持直接 Ctrl/Cmd+V 粘贴截图自动上传至 OBS
- 支持插入 GFM 表格、代码块、图片及 @[video:标题](url) 演示视频"
          @scroll="handleEditorScroll"
          @click="onEditorCursorActivity(true)"
          @keyup="onEditorCursorActivity(false)"
          @focus="onEditorCursorActivity(false)"
          @paste="handlePaste"
        />
      </div>

      <div
        v-show="viewMode !== 'edit'"
        ref="previewScrollRef"
        class="editor-pane-right"
        @scroll="handlePreviewScroll"
      >
        <div class="editor-preview-inner">
          <div class="editor-preview-header">
            <h1>{{ form.title || '未命名文档' }}</h1>
            <p v-if="form.summary" class="editor-preview-summary">{{ form.summary }}</p>
          </div>
          <HelpMarkdownRenderer
            :content="form.content"
            :doc-title="form.title"
            :share-token="selectedSiteObj?.shareToken"
            :doc-index="docIndexForPreview"
            :annotate-source-lines="true"
            :compact-media="viewMode === 'split' && compactSplitMedia"
            empty-hint="在左侧输入 Markdown 内容即可实时预览渲染效果"
            @dblclick-source-line="jumpToSourceLine"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.editor-shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

.editor-topbar {
  height: 48px;
  flex-shrink: 0;
  padding: 0 16px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.editor-topbar-left {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.editor-vdivider {
  width: 1px;
  height: 20px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.editor-title-input {
  flex: 1;
  min-width: 160px;
  border: none;
  outline: none;
  background: transparent;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  font-family: inherit;
}

.editor-title-input::placeholder {
  color: var(--text-muted);
  font-weight: 500;
}

.editor-dirty-dot {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
}

.editor-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.editor-mode-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
}

.editor-mode-btn {
  border: none;
  background: transparent;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
}

.editor-mode-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.editor-field-hint {
  display: block;
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.editor-field-hint.is-warn {
  color: var(--status-danger-fg);
}

.editor-md-toolbar {
  flex-shrink: 0;
  padding: 6px 14px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.editor-toolbar-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.editor-toolbar-sep {
  width: 1px;
  height: 18px;
  background: var(--border-subtle);
}

.md-tb-btn {
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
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

.md-tb-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  border-color: var(--border-subtle);
  color: var(--text-primary);
}

.md-tb-btn.is-accent {
  background: var(--brand-soft);
  color: var(--brand-primary);
  border-color: oklch(0.86 0.05 258);
}

.md-tb-btn.is-accent:hover:not(:disabled) {
  background: oklch(0.92 0.04 258);
}

.md-tb-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.editor-toolbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
}

.editor-paste-tip {
  font-size: 11.5px;
  color: var(--text-muted);
}

/* 核心：固定高度独立双栏滚动容器 */
.editor-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  overflow: hidden;
}

.editor-workspace.mode-split {
  grid-template-columns: 1fr 1fr;
}

.editor-workspace.mode-edit,
.editor-workspace.mode-preview {
  grid-template-columns: 1fr;
}

.editor-pane-left {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  background: #ffffff;
  position: relative;
}

.editor-pane-left.is-drag-over::after {
  content: '松开鼠标即可上传图片/视频到 OBS 并插入正文';
  position: absolute;
  inset: 10px;
  border-radius: 10px;
  border: 2px dashed var(--brand-primary);
  background: oklch(0.96 0.03 258 / 0.92);
  color: var(--brand-primary);
  font-size: 14px;
  font-weight: 600;
  display: grid;
  place-items: center;
  pointer-events: none;
}

.editor-textarea {
  flex: 1;
  width: 100%;
  height: 100%;
  border: none;
  outline: none;
  resize: none;
  padding: 20px 24px 80px;
  overflow-y: auto;
  font-family: var(--font-mono);
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--text-primary);
  background: transparent;
}

.editor-pane-right {
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  background: #ffffff;
  padding: 24px 32px 80px;
}

.editor-preview-inner {
  max-width: 780px;
  margin: 0 auto;
}

.editor-preview-header {
  margin-bottom: 18px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-subtle);
}

.editor-preview-header h1 {
  margin: 0 0 8px;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.editor-preview-summary {
  margin: 0;
  font-size: 14px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.doc-link-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.doc-link-list {
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.doc-link-option {
  border: none;
  background: transparent;
  padding: 6px 8px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  color: var(--text-primary);
  font-size: 12.5px;
}

.doc-link-option:hover {
  background: var(--surface-hover);
}

.doc-link-opt-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-link-option code {
  font-size: 11px;
  color: var(--text-muted);
}

.doc-link-empty {
  padding: 18px 0;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
