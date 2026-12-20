<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  CopyDocument,
  Delete,
  Document,
  Link,
  Plus,
  Refresh,
  RefreshRight,
  Search,
  Setting,
  TopRight
} from '@element-plus/icons-vue'
import {
  getHelpSiteStatusMeta,
  type CustomerFeedbackBoardDTO,
  type HelpSiteDTO,
  type HelpSiteStatus
} from '@proj-manager/shared'
import { helpApi } from '@/api/help'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import { buildPublicHelpUrl, titleToSlug } from '@/utils/help'
import AppDrawer from '@/components/common/AppDrawer.vue'
import AppDialog from '@/components/common/AppDialog.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const canManage = computed(() => auth.can('help:site:manage'))

const loading = ref(false)
const initialLoaded = ref(false)
const allSites = ref<HelpSiteDTO[]>([])
const productLines = ref<string[]>([])
const feedbackBoards = ref<CustomerFeedbackBoardDTO[]>([])
const publicBaseUrl = ref('')

const filters = reactive({
  productLine: '',
  status: '' as '' | HelpSiteStatus | 'GENERAL',
  keyword: ''
})

const selectedIds = ref<number[]>([])

// 公开域名配置弹窗
const domainDialogOpen = ref(false)
const domainSaving = ref(false)
const domainInput = ref('')

// 新增 / 编辑站点弹窗
const formDialogOpen = ref(false)
const formSubmitting = ref(false)
const editingId = ref<number | null>(null)
const form = reactive({
  name: '',
  productLine: '',
  customerName: '',
  slug: '',
  description: '',
  isGeneral: false,
  status: 'ACTIVE' as HelpSiteStatus,
  linkedProjectId: null as number | null,
  linkedFeedbackBoardId: null as number | null
})

const summary = computed(() => ({
  total: allSites.value.length,
  active: allSites.value.filter((s) => s.status === 'ACTIVE').length,
  disabled: allSites.value.filter((s) => s.status === 'DISABLED').length,
  general: allSites.value.filter((s) => s.isGeneral).length,
  lines: new Set(allSites.value.map((s) => s.productLine)).size
}))

const filteredSites = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return allSites.value.filter((s) => {
    if (filters.productLine && s.productLine !== filters.productLine) return false
    if (filters.status === 'GENERAL' && !s.isGeneral) return false
    if ((filters.status === 'ACTIVE' || filters.status === 'DISABLED') && s.status !== filters.status) return false
    if (kw) {
      const hay = `${s.name} ${s.productLine} ${s.customerName} ${s.slug} ${s.shareToken} ${s.description} ${s.latestRelease?.version ?? ''}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

const hasActiveFilters = computed(() =>
  Boolean(filters.productLine || filters.status || filters.keyword.trim())
)

const allVisibleSelected = computed(
  () =>
    filteredSites.value.length > 0 &&
    filteredSites.value.every((s) => selectedIds.value.includes(s.id))
)

async function loadAll() {
  loading.value = true
  try {
    const [siteRes, settingsRes] = await Promise.all([helpApi.listSites(), helpApi.getSettings()])
    allSites.value = siteRes.items
    productLines.value = siteRes.productLines
    publicBaseUrl.value = settingsRes.publicBaseUrl || ''
    selectedIds.value = []
    initialLoaded.value = true
  } finally {
    loading.value = false
  }
}

async function loadOptionalRefs() {
  if (auth.can('feedback:view')) {
    try {
      const res = await feedbackApi.listBoards(false)
      feedbackBoards.value = res.items
    } catch {
      // ignore
    }
  }
}

onMounted(() => {
  void loadAll()
  void loadOptionalRefs()
})

function setStatusChip(val: '' | HelpSiteStatus | 'GENERAL') {
  filters.status = filters.status === val ? '' : val
}

function resetFilters() {
  filters.productLine = ''
  filters.status = ''
  filters.keyword = ''
}

function toggleSelectAll(checked: boolean) {
  selectedIds.value = checked ? filteredSites.value.map((s) => s.id) : []
}

function toggleSelectOne(id: number) {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(id)
}

function goSiteDocs(site: HelpSiteDTO) {
  void router.push({ path: '/help/docs', query: { siteId: String(site.id) } })
}

function goSiteReleases(site: HelpSiteDTO) {
  void router.push({ path: '/help/releases', query: { siteId: String(site.id) } })
}

async function copyShareUrl(site: HelpSiteDTO) {
  await copyText(buildPublicHelpUrl(publicBaseUrl.value, site.shareToken))
  ElMessage.success(`已复制「${site.productLine} / ${site.customerName}」客户专属链接`)
}

function openPublicSite(site: HelpSiteDTO) {
  window.open(`/r/${encodeURIComponent(site.shareToken)}`, '_blank', 'noopener')
}

function openDomainDialog() {
  domainInput.value = publicBaseUrl.value
  domainDialogOpen.value = true
}

async function saveDomainSettings() {
  domainSaving.value = true
  try {
    const res = await helpApi.updateSettings(domainInput.value.trim())
    publicBaseUrl.value = res.publicBaseUrl
    domainDialogOpen.value = false
    ElMessage.success('帮助中心公开域名已保存')
  } finally {
    domainSaving.value = false
  }
}

function openCreateDialog() {
  editingId.value = null
  form.name = ''
  form.productLine = filters.productLine || ''
  form.customerName = ''
  form.slug = ''
  form.description = ''
  form.isGeneral = false
  form.status = 'ACTIVE'
  form.linkedProjectId = null
  form.linkedFeedbackBoardId = null
  formDialogOpen.value = true
}

function openEditDialog(site: HelpSiteDTO) {
  editingId.value = site.id
  form.name = site.name
  form.productLine = site.productLine
  form.customerName = site.customerName
  form.slug = site.slug
  form.description = site.description
  form.isGeneral = site.isGeneral
  form.status = site.status
  form.linkedProjectId = site.linkedProjectId
  form.linkedFeedbackBoardId = site.linkedFeedbackBoardId
  formDialogOpen.value = true
}

function autoGenerateSlug() {
  const seed = [form.productLine, form.customerName].filter(Boolean).join('-') || form.name
  const next = titleToSlug(seed)
  if (next) form.slug = next
}

async function submitSiteForm() {
  if (!form.name.trim() || !form.productLine.trim() || !form.customerName.trim() || !form.slug.trim()) {
    ElMessage.warning('请完整填写产品线、客户/版本、站点名称与标识 (slug)')
    return
  }
  formSubmitting.value = true
  try {
    const payload = {
      name: form.name.trim(),
      productLine: form.productLine.trim(),
      customerName: form.customerName.trim(),
      slug: form.slug.trim(),
      description: form.description.trim(),
      isGeneral: form.isGeneral,
      status: form.status,
      linkedProjectId: form.linkedProjectId,
      linkedFeedbackBoardId: form.linkedFeedbackBoardId
    }
    if (editingId.value) {
      await helpApi.updateSite(editingId.value, payload)
      ElMessage.success('客户站点已更新')
    } else {
      await helpApi.createSite(payload)
      ElMessage.success('客户站点已创建并生成专属链接')
    }
    formDialogOpen.value = false
    await loadAll()
  } finally {
    formSubmitting.value = false
  }
}

async function toggleSiteStatus(site: HelpSiteDTO) {
  const nextStatus: HelpSiteStatus = site.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
  if (nextStatus === 'DISABLED') {
    await ElMessageBox.confirm(
      `停用「${site.productLine} / ${site.customerName}」后，原客户链接将暂停访问（可随时重新启用）。`,
      '停用客户站点',
      { type: 'warning', confirmButtonText: '确认停用', cancelButtonText: '取消' }
    )
  }
  await helpApi.updateSite(site.id, { status: nextStatus })
  ElMessage.success(nextStatus === 'ACTIVE' ? '站点已启用' : '站点已停用')
  await loadAll()
}

async function handleRotateToken(site: HelpSiteDTO) {
  await ElMessageBox.confirm(
    `重置「${site.productLine} / ${site.customerName}」的专属链接后，旧链接 /r/${site.shareToken} 将立即失效。`,
    '重置专属链接',
    { type: 'warning', confirmButtonText: '确认重置', cancelButtonText: '取消' }
  )
  await helpApi.rotateSiteToken(site.id)
  ElMessage.success('客户专属链接已重新生成')
  await loadAll()
}

async function handleDeleteSite(site: HelpSiteDTO) {
  const extraHint = site.isGeneral
    ? '（若其他客户专版文档或子栏目仍挂载在该通用站点的栏目下，系统将阻止删除，请先迁移相关内容）'
    : ''
  await ElMessageBox.confirm(
    `确定永久删除「${site.productLine} / ${site.customerName}」？该站点自身文档、栏目、发布日志及导出任务将一并清除，操作不可恢复。${extraHint}`,
    '删除客户站点',
    { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
  )
  await helpApi.deleteSite(site.id)
  ElMessage.success('客户站点已删除')
  await loadAll()
}

async function handleBatchAction(action: 'activate' | 'disable' | 'delete') {
  if (selectedIds.value.length === 0) return
  const label = action === 'activate' ? '启用' : action === 'disable' ? '停用' : '删除'
  const detail =
    action === 'delete'
      ? `确定永久删除选中的 ${selectedIds.value.length} 个客户站点？操作不可恢复；若所选站点栏目树下仍挂载其他未选中站点的专属文档或子栏目，系统将拒绝删除。`
      : `确定对选中的 ${selectedIds.value.length} 个客户站点执行「${label}」？`
  await ElMessageBox.confirm(
    detail,
    `批量${label}`,
    {
      type: 'warning',
      confirmButtonText: `确认${label}`,
      cancelButtonText: '取消',
      ...(action === 'delete' ? { confirmButtonClass: 'el-button--danger' } : {})
    }
  )
  const res = await helpApi.batchSites(selectedIds.value, action)
  ElMessage.success(`已批量${label} ${res.affected} 个站点`)
  await loadAll()
}
</script>

<template>
  <div class="sys-page">
    <!-- 平台原生白色全宽顶栏 + 内嵌 summary-strip -->
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">客户站点</h1>
            <span class="pm-kicker">HELP SITES</span>
          </div>
          <p class="page-sub">
            管理各产线通用基线与客户专版帮助入口；点击文档数或版本号可直达对应知识库与发版记录
          </p>
        </div>

        <div class="header-actions">
          <el-button v-if="canManage" size="small" :icon="Setting" @click="openDomainDialog">
            公开域名
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="loading" @click="loadAll">
            刷新
          </el-button>
          <el-button v-if="canManage" size="small" type="primary" :icon="Plus" @click="openCreateDialog">
            新建站点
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
          <span class="sum-label">站点总数</span>
          <span class="sum-val font-mono-code text-slate-900">{{ summary.total }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === 'ACTIVE' }"
          @click="setStatusChip('ACTIVE')"
        >
          <span class="sum-label">启用中</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ summary.active }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === 'DISABLED' }"
          @click="setStatusChip('DISABLED')"
        >
          <span class="sum-label">已停用</span>
          <span class="sum-val font-mono-code text-slate-500">{{ summary.disabled }}</span>
        </button>
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': filters.status === 'GENERAL' }"
          @click="setStatusChip('GENERAL')"
        >
          <span class="sum-label">产线通用基线</span>
          <span class="sum-val font-mono-code text-blue-600">{{ summary.general }}</span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">覆盖产线</span>
          <span class="sum-val font-mono-code text-slate-800">{{ summary.lines }}</span>
        </div>
        <div class="sum-chip">
          <span class="sum-label">对外域名</span>
          <span class="text-xs font-medium text-slate-700 font-mono-code">
            {{ publicBaseUrl || '跟随当前访问域名' }}
          </span>
        </div>
      </div>
    </header>

    <!-- 主体：灰色画布单行筛选条 + 唯一白底台账卡片 -->
    <div class="sys-body">
      <div class="filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索站点名、客户名、slug 或短链..."
          style="width: 268px"
        />

        <el-select
          v-model="filters.productLine"
          size="small"
          clearable
          placeholder="全部产品线"
          style="width: 170px"
        >
          <el-option v-for="line in productLines" :key="line" :label="line" :value="line" />
        </el-select>

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <div v-if="canManage && selectedIds.length > 0" class="batch-inline-bar">
          <span class="text-xs font-semibold text-blue-600">已选 {{ selectedIds.length }} 项</span>
          <el-button size="small" @click="handleBatchAction('activate')">启用</el-button>
          <el-button size="small" @click="handleBatchAction('disable')">停用</el-button>
          <el-button size="small" type="danger" plain @click="handleBatchAction('delete')">删除</el-button>
        </div>

        <div class="filter-count">
          <template v-if="hasActiveFilters">
            命中 <strong class="font-mono-code text-slate-800">{{ filteredSites.length }}</strong> /
            <span class="font-mono-code">{{ allSites.length }}</span> 个站点
          </template>
          <template v-else>
            共 <strong class="font-mono-code text-slate-800">{{ allSites.length }}</strong> 个站点
          </template>
        </div>
      </div>

      <div class="ledger-card">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="7" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <table class="pm-grid-table">
            <thead>
              <tr>
                <th v-if="canManage" style="width: 38px">
                  <input
                    type="checkbox"
                    :checked="allVisibleSelected"
                    @change="toggleSelectAll(($event.target as HTMLInputElement).checked)"
                  />
                </th>
                <th style="width: 26%">客户 / 站点名称</th>
                <th style="width: 13%">产品线</th>
                <th style="width: 17%">专属访问入口</th>
                <th style="width: 18%">内容与最近发版</th>
                <th style="width: 8%">状态</th>
                <th style="width: 18%">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in filteredSites"
                :key="row.id"
                class="pm-grid-row"
                :class="{
                  'is-selected': selectedIds.includes(row.id),
                  'asset-row-muted': row.status === 'DISABLED'
                }"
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
                    <div class="asset-cell-row">
                      <button type="button" class="site-name-link" @click="goSiteDocs(row)">
                        {{ row.customerName }}
                      </button>
                      <span v-if="row.isGeneral" class="general-chip">通用基线</span>
                    </div>
                    <div class="asset-secondary-text truncate" :title="row.name">
                      {{ row.name }}
                      <span v-if="row.isGeneral && row.sharedAudienceNames.length > 0" class="text-blue-600">
                        · 同步 {{ row.sharedAudienceNames.length }} 专版
                      </span>
                    </div>
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <span class="mod-chip">{{ row.productLine }}</span>
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <div class="flex items-center gap-1">
                      <code class="token-code font-mono-code">/r/{{ row.shareToken }}</code>
                      <button
                        type="button"
                        class="mini-ico-btn"
                        :disabled="row.status !== 'ACTIVE'"
                        title="复制完整客户链接"
                        @click="copyShareUrl(row)"
                      >
                        <el-icon :size="12"><CopyDocument /></el-icon>
                      </button>
                      <button
                        type="button"
                        class="mini-ico-btn"
                        :disabled="row.status !== 'ACTIVE'"
                        title="新标签打开客户门户"
                        @click="openPublicSite(row)"
                      >
                        <el-icon :size="12"><TopRight /></el-icon>
                      </button>
                    </div>
                    <span class="asset-secondary-text font-mono-code">{{ row.slug }}</span>
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <div class="flex items-center gap-2">
                      <button type="button" class="metric-link font-mono-code" @click="goSiteDocs(row)">
                        <el-icon :size="11"><Document /></el-icon>
                        <span>{{ row.publishedDocCount }} 篇文档</span>
                      </button>
                      <span class="text-slate-300">·</span>
                      <button
                        v-if="row.latestRelease"
                        type="button"
                        class="metric-link font-mono-code"
                        @click="goSiteReleases(row)"
                      >
                        <span>{{ row.latestRelease.version }}</span>
                      </button>
                      <span v-else class="asset-secondary-text">无发版</span>
                    </div>
                    <div v-if="row.latestRelease" class="asset-secondary-text font-mono-code">
                      {{ row.latestRelease.releaseDate }}
                      <span v-if="row.latestRelease.isInherited">（继承通用版）</span>
                    </div>
                  </div>
                </td>

                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getHelpSiteStatusMeta(row.status).color,
                      backgroundColor: getHelpSiteStatusMeta(row.status).bgColor,
                      borderColor: getHelpSiteStatusMeta(row.status).borderColor
                    }"
                  >
                    <span class="pm-pill-dot" :style="{ background: getHelpSiteStatusMeta(row.status).dotColor }" />
                    {{ getHelpSiteStatusMeta(row.status).label }}
                  </span>
                </td>

                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button link type="primary" size="small" @click="goSiteDocs(row)">文档</el-button>
                    <el-button
                      v-if="row.status === 'ACTIVE'"
                      link
                      type="primary"
                      size="small"
                      @click="copyShareUrl(row)"
                    >
                      复制链接
                    </el-button>
                    <el-button v-if="canManage" link type="primary" size="small" @click="openEditDialog(row)">
                      编辑
                    </el-button>
                    <el-dropdown v-if="canManage" trigger="click">
                      <el-button link type="info" size="small">更多</el-button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item @click="toggleSiteStatus(row)">
                            {{ row.status === 'ACTIVE' ? '停用入口' : '重新启用' }}
                          </el-dropdown-item>
                          <el-dropdown-item @click="handleRotateToken(row)">
                            <el-icon><RefreshRight /></el-icon>
                            <span>重置专属链接</span>
                          </el-dropdown-item>
                          <el-dropdown-item divided @click="handleDeleteSite(row)">
                            <span style="color: var(--status-danger-fg)">
                              <el-icon><Delete /></el-icon> 删除站点
                            </span>
                          </el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>
                </td>
              </tr>

              <tr v-if="filteredSites.length === 0">
                <td :colspan="canManage ? 7 : 6" class="asset-empty-td text-xs text-slate-400">
                  暂无符合条件的客户站点
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="ledger-footer">
          <span class="footer-hint">
            开启「产线通用基线」后，同产线已启用客户专版将自动继承通用文档与发布日志；同 slug 专版文档优先覆盖通用版
          </span>
          <span class="footer-count font-mono-code">共 {{ filteredSites.length }} 个站点</span>
        </footer>
      </div>
    </div>

    <!-- 公开域名配置微弹窗 -->
    <AppDialog v-model="domainDialogOpen" title="帮助中心公开访问域名" size="xs" mode="form">
      <p class="text-xs text-slate-500 leading-relaxed mt-0 mb-3">
        配置独立公开域名（如 <code class="font-mono-code">https://help.example.com</code>）后，复制客户链接时自动拼接该域名，避免暴露内部研发平台地址。留空则默认使用当前访问域名。
      </p>
      <el-input v-model="domainInput" size="small" clearable placeholder="https://help.example.com">
        <template #prefix>
          <el-icon><Link /></el-icon>
        </template>
      </el-input>
      <template #footer>
        <el-button size="small" @click="domainDialogOpen = false">取消</el-button>
        <el-button size="small" type="primary" :loading="domainSaving" @click="saveDomainSettings">保存</el-button>
      </template>
    </AppDialog>

    <!-- 新增 / 编辑客户站点抽屉 -->
    <AppDrawer
      v-model="formDialogOpen"
      :title="editingId ? '编辑客户站点' : '新建客户站点'"
      size="md"
      mode="form"
    >
      <el-form label-position="top" size="small">
        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="产品线（可选已有或直接新建）" required>
            <el-select
              v-model="form.productLine"
              filterable
              allow-create
              default-first-option
              placeholder="如：产品线 A、ERP"
              style="width: 100%"
            >
              <el-option v-for="line in productLines" :key="line" :label="line" :value="line" />
            </el-select>
          </el-form-item>
          <el-form-item label="客户 / 版本名称" required>
            <el-input v-model="form.customerName" placeholder="如：客户 A 或 通用版" />
          </el-form-item>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="站点对外名称" required>
            <el-input v-model="form.name" placeholder="如：客户 A 产品帮助中心" />
          </el-form-item>
          <el-form-item label="唯一标识 (slug)" required>
            <el-input v-model="form.slug" placeholder="product-a-customer">
              <template #append>
                <el-button @click="autoGenerateSlug">生成</el-button>
              </template>
            </el-input>
          </el-form-item>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="产线通用基线">
            <div class="flex items-center gap-2">
              <el-switch v-model="form.isGeneral" />
              <span class="text-[11.5px] text-slate-500">开启后同产线专版自动继承</span>
            </div>
          </el-form-item>
          <el-form-item label="入口状态">
            <el-radio-group v-model="form.status">
              <el-radio-button value="ACTIVE">启用</el-radio-button>
              <el-radio-button value="DISABLED">停用</el-radio-button>
            </el-radio-group>
          </el-form-item>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="关联研发项目（发版引入要点用）">
            <el-select v-model="form.linkedProjectId" clearable filterable placeholder="不关联" style="width: 100%">
              <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="关联客户反馈本（发版引入要点用）">
            <el-select v-model="form.linkedFeedbackBoardId" clearable filterable placeholder="不关联" style="width: 100%">
              <el-option v-for="b in feedbackBoards" :key="b.id" :label="b.name" :value="b.id" />
            </el-select>
          </el-form-item>
        </div>

        <el-form-item label="站点简介">
          <el-input v-model="form.description" type="textarea" :rows="2" placeholder="客户侧帮助中心简介说明" />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button size="small" @click="formDialogOpen = false">取消</el-button>
        <el-button size="small" type="primary" :loading="formSubmitting" @click="submitSiteForm">保存</el-button>
      </template>
    </AppDrawer>
  </div>
</template>

<style scoped>
/* 完全复用 ProjectsManageView & AssetList 原生骨架样式 */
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
  transition: border-color 120ms ease, background-color 120ms ease;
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

.filter-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-muted);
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
  box-shadow: 0 1px 2px oklch(0.2 0.02 250 / 0.03);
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
  gap: 12px;
  flex-shrink: 0;
}

.footer-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.footer-count {
  font-size: 12px;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.site-name-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}

.site-name-link:hover {
  color: var(--brand-primary);
}

.general-chip {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 17px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  border: 1px solid oklch(0.86 0.05 258);
}

.mod-chip {
  display: inline-block;
  font-size: 11.5px;
  color: var(--text-secondary);
  background: oklch(0.965 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  padding: 1px 7px;
}

.token-code {
  font-size: 11.5px;
  color: var(--text-primary);
  background: oklch(0.965 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  padding: 1px 6px;
}

.mini-ico-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.mini-ico-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--brand-primary);
}

.mini-ico-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.metric-link {
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin: -1px -4px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--brand-primary);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;
}

.metric-link:hover {
  background: var(--brand-soft);
}
</style>
