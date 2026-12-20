<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Bell, Plus, Refresh, Search, TopRight } from '@element-plus/icons-vue'
import type { ProjectCategory, ProjectDTO } from '@proj-manager/shared'
import { projectApi } from '@/api'
import { useWorkspaceStore } from '@/stores/workspace'
import AppDrawer from '@/components/common/AppDrawer.vue'

const router = useRouter()
const workspace = useWorkspaceStore()

const PRESET_COLORS = [
  '#2563eb',
  '#0d9488',
  '#7c3aed',
  '#d97706',
  '#059669',
  '#e11d48',
  '#4f46e5',
  '#0891b2',
  '#ea580c',
  '#475569'
]

const projects = ref<ProjectDTO[]>([])
const loading = ref(false)
const saving = ref(false)
const dialogVisible = ref(false)
const editingProjectId = ref<number | null>(null)

const filters = reactive({
  category: '' as '' | ProjectCategory,
  status: '' as '' | 'active' | 'archived',
  keyword: ''
})

const form = reactive({
  name: '',
  category: 'CUSTOMER' as ProjectCategory,
  color: '#2563eb',
  sortOrder: 100,
  dingtalkWebhook: '',
  dingtalkSecret: ''
})

const stats = computed(() => {
  const list = projects.value
  return {
    total: list.length,
    product: list.filter((p) => p.category === 'PRODUCT' && !p.isArchived).length,
    customer: list.filter((p) => p.category === 'CUSTOMER' && !p.isArchived).length,
    archived: list.filter((p) => p.isArchived).length,
    workItems: list.reduce((sum, p) => sum + (p.workItemCount ?? 0), 0),
    dingtalk: list.filter((p) => Boolean(p.dingtalkWebhook)).length
  }
})

const hasActiveFilters = computed(
  () => Boolean(filters.category) || Boolean(filters.status) || Boolean(filters.keyword.trim())
)

function getModules(projectId: number): string[] {
  return workspace.modulesByProject[projectId] || []
}

const filteredProjects = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return projects.value.filter((p) => {
    if (filters.category && p.category !== filters.category) return false
    if (filters.status === 'active' && p.isArchived) return false
    if (filters.status === 'archived' && !p.isArchived) return false
    if (kw) {
      const mods = getModules(p.id).join(' ').toLowerCase()
      const hitName = p.name.toLowerCase().includes(kw)
      const hitMod = mods.includes(kw)
      if (!hitName && !hitMod) return false
    }
    return true
  })
})

function resetFilters() {
  filters.category = ''
  filters.status = ''
  filters.keyword = ''
}

function quickFilter(preset: 'all' | 'product' | 'customer' | 'archived') {
  if (preset === 'all') {
    filters.category = ''
    filters.status = ''
  } else if (preset === 'product') {
    filters.category = 'PRODUCT'
    filters.status = 'active'
  } else if (preset === 'customer') {
    filters.category = 'CUSTOMER'
    filters.status = 'active'
  } else {
    filters.category = ''
    filters.status = 'archived'
  }
}

function isQuickFilterActive(preset: 'all' | 'product' | 'customer' | 'archived'): boolean {
  if (preset === 'all') return !filters.category && !filters.status
  if (preset === 'product') return filters.category === 'PRODUCT' && filters.status === 'active'
  if (preset === 'customer') return filters.category === 'CUSTOMER' && filters.status === 'active'
  return !filters.category && filters.status === 'archived'
}

async function loadProjects() {
  loading.value = true
  try {
    projects.value = await projectApi.list(true)
  } finally {
    loading.value = false
  }
}

async function handleRefresh() {
  await Promise.all([loadProjects(), workspace.refreshProjects()])
}

function openCreateProject() {
  editingProjectId.value = null
  const maxSort = projects.value.reduce((max, item) => Math.max(max, item.sortOrder), 0)
  Object.assign(form, {
    name: '',
    category: 'CUSTOMER' as ProjectCategory,
    color: PRESET_COLORS[projects.value.length % PRESET_COLORS.length],
    sortOrder: maxSort > 0 ? maxSort + 10 : 10,
    dingtalkWebhook: '',
    dingtalkSecret: ''
  })
  dialogVisible.value = true
}

function openEditProject(p: ProjectDTO) {
  editingProjectId.value = p.id
  Object.assign(form, {
    name: p.name,
    category: p.category,
    color: p.color || '#2563eb',
    sortOrder: p.sortOrder,
    dingtalkWebhook: p.dingtalkWebhook || '',
    dingtalkSecret: p.dingtalkSecret || ''
  })
  dialogVisible.value = true
}

async function saveProject() {
  const name = form.name.trim()
  if (!name) {
    ElMessage.warning('请输入项目或客户线名称')
    return
  }
  const webhook = form.dingtalkWebhook.trim()
  if (webhook && !/^https?:\/\/\S+/i.test(webhook)) {
    ElMessage.warning('钉钉群 Webhook 需以 http:// 或 https:// 开头')
    return
  }

  saving.value = true
  try {
    const payload = {
      name,
      category: form.category,
      color: form.color || '#2563eb',
      sortOrder: form.sortOrder,
      dingtalkWebhook: webhook || null,
      dingtalkSecret: form.dingtalkSecret.trim() || null
    }
    if (editingProjectId.value) {
      await projectApi.update(editingProjectId.value, payload)
      ElMessage.success(`已更新项目「${name}」`)
    } else {
      await projectApi.create(payload)
      ElMessage.success(`已创建项目「${name}」`)
    }
    dialogVisible.value = false
    await Promise.all([loadProjects(), workspace.refreshProjects()])
  } finally {
    saving.value = false
  }
}

async function toggleArchive(p: ProjectDTO) {
  const nextArchived = !p.isArchived
  if (nextArchived) {
    try {
      await ElMessageBox.confirm(
        `归档后「${p.name}」将不再出现在新增需求的下拉列表中，已有历史需求不受影响。确定归档吗？`,
        '归档项目',
        { type: 'warning', confirmButtonText: '确认归档', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
  }
  await projectApi.update(p.id, { isArchived: nextArchived })
  ElMessage.success(nextArchived ? `项目「${p.name}」已归档` : `项目「${p.name}」已恢复启用`)
  await Promise.all([loadProjects(), workspace.refreshProjects()])
}

async function removeProject(p: ProjectDTO) {
  try {
    await ElMessageBox.confirm(
      `确定永久删除项目「${p.name}」吗？此操作不可撤销。`,
      '删除项目',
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
  await projectApi.remove(p.id)
  ElMessage.success(`已删除项目「${p.name}」`)
  await Promise.all([loadProjects(), workspace.refreshProjects()])
}

function jumpToRequirements(p: ProjectDTO) {
  router.push({ name: 'requirements', query: { projectId: String(p.id) } })
}

function getRowClassName({ row }: { row: ProjectDTO }) {
  return row.isArchived ? 'is-archived-row' : ''
}

onMounted(async () => {
  if (!workspace.loaded) void workspace.refreshAll()
  await loadProjects()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">项目与客户线</h1>
            <span class="pm-kicker">PROJECT REGISTRY</span>
          </div>
          <p class="page-sub">
            维护标准产品与客户产线字典、标识色、排期展示顺序及钉钉群机器人通知配置
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="Refresh" :loading="loading" @click="handleRefresh">
            刷新
          </el-button>
          <el-button size="small" type="primary" :icon="Plus" @click="openCreateProject">
            新建项目
          </el-button>
        </div>
      </div>

      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('all') }"
          :aria-pressed="isQuickFilterActive('all')"
          @click="quickFilter('all')"
        >
          <span class="sum-label">全部项目</span>
          <span class="sum-val font-mono-code text-slate-900">{{ stats.total }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('product') }"
          :aria-pressed="isQuickFilterActive('product')"
          @click="quickFilter('product')"
        >
          <span class="sum-label">标准产品</span>
          <span class="sum-val font-mono-code text-blue-600">{{ stats.product }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('customer') }"
          :aria-pressed="isQuickFilterActive('customer')"
          @click="quickFilter('customer')"
        >
          <span class="sum-label">客户产线</span>
          <span class="sum-val font-mono-code text-amber-600">{{ stats.customer }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('archived') }"
          :aria-pressed="isQuickFilterActive('archived')"
          @click="quickFilter('archived')"
        >
          <span class="sum-label">已归档</span>
          <span class="sum-val font-mono-code text-slate-500">{{ stats.archived }}</span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">累计关联需求</span>
          <span class="sum-val font-mono-code text-slate-900">{{ stats.workItems }}</span>
          <span class="sum-unit">条</span>
        </div>

        <div class="sum-chip">
          <span class="sum-label">已配钉钉群</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ stats.dingtalk }}</span>
          <span class="sum-unit">个</span>
        </div>
      </div>
    </header>

    <div class="sys-body">
      <div class="filter-bar">
        <el-select v-model="filters.category" size="small" clearable placeholder="全部类型" class="w-32">
          <el-option label="标准产品" value="PRODUCT" />
          <el-option label="客户产线" value="CUSTOMER" />
        </el-select>

        <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" class="w-28">
          <el-option label="启用中" value="active" />
          <el-option label="已归档" value="archived" />
        </el-select>

        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索项目名称 / 功能模块..."
          class="w-64"
        />

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <span class="filter-count font-mono-code">
          显示 {{ filteredProjects.length }} / 共 {{ projects.length }} 项
        </span>
      </div>

      <div class="table-card">
        <div v-if="loading && projects.length === 0" class="p-6">
          <el-skeleton :rows="7" animated />
        </div>

        <el-table
          v-else
          :data="filteredProjects"
          size="small"
          height="100%"
          :class="{ 'is-dimmed': loading }"
          :row-class-name="getRowClassName"
        >
          <template #empty>
            <div class="py-10 text-center">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下暂无匹配的项目或客户线' : '尚未创建项目或客户线' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else size="small" type="primary" :icon="Plus" @click="openCreateProject">
                  新建第一个项目
                </el-button>
              </div>
            </div>
          </template>

          <el-table-column label="项目 / 客户线" min-width="260">
            <template #default="{ row }">
              <div class="proj-cell">
                <div class="proj-main-line">
                  <span class="proj-dot" :style="{ background: row.color }" />
                  <span class="proj-name">{{ row.name }}</span>
                  <span class="font-mono-code text-[11px] text-slate-400">{{ row.color }}</span>
                </div>
                <div v-if="getModules(row.id).length > 0" class="proj-modules">
                  <span
                    v-for="mod in getModules(row.id).slice(0, 3)"
                    :key="mod"
                    class="mod-chip"
                  >
                    {{ mod }}
                  </span>
                  <span v-if="getModules(row.id).length > 3" class="mod-more font-mono-code">
                    +{{ getModules(row.id).length - 3 }}
                  </span>
                </div>
                <div v-else class="text-[11px] text-slate-400">暂无已登记的功能模块</div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="分类" width="116">
            <template #default="{ row }">
              <span
                class="pm-pill compact-pill"
                :style="
                  row.category === 'PRODUCT'
                    ? { color: '#1d4ed8', backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }
                    : { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
                "
              >
                <span
                  class="pm-pill-dot"
                  :style="{ background: row.category === 'PRODUCT' ? '#2563eb' : '#d97706' }"
                />
                {{ row.category === 'PRODUCT' ? '标准产品' : '客户产线' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="关联需求" width="112" align="right">
            <template #default="{ row }">
              <button
                v-if="(row.workItemCount ?? 0) > 0"
                type="button"
                class="req-count-link font-mono-code"
                title="点击在需求列表中查看该项目需求"
                @click="jumpToRequirements(row)"
              >
                <span>{{ row.workItemCount }}</span>
                <el-icon :size="11"><TopRight /></el-icon>
              </button>
              <span v-else class="font-mono-code text-xs text-slate-300">0</span>
            </template>
          </el-table-column>

          <el-table-column label="钉钉通知" width="164">
            <template #default="{ row }">
              <div v-if="row.dingtalkWebhook" class="flex items-center gap-1.5 flex-wrap">
                <span
                  class="pm-pill compact-pill"
                  :style="{ color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }"
                >
                  <el-icon :size="11"><Bell /></el-icon>
                  <span>已配置</span>
                </span>
                <span v-if="row.dingtalkSecret" class="text-[11px] text-slate-500">已加签</span>
              </div>
              <span v-else class="text-xs text-slate-400">未配置</span>
            </template>
          </el-table-column>

          <el-table-column label="排序权重" width="96" align="center">
            <template #default="{ row }">
              <span class="sort-badge font-mono-code">{{ row.sortOrder }}</span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="96">
            <template #default="{ row }">
              <span
                class="pm-pill compact-pill"
                :style="
                  row.isArchived
                    ? { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                    : { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                "
              >
                <span
                  class="pm-pill-dot"
                  :style="{ background: row.isArchived ? '#94a3b8' : '#16a34a' }"
                />
                {{ row.isArchived ? '已归档' : '启用中' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="196" fixed="right">
            <template #default="{ row }">
              <div class="action-group">
                <el-button size="small" link type="primary" @click="openEditProject(row)">编辑</el-button>
                <el-button
                  size="small"
                  link
                  :type="row.isArchived ? 'success' : 'warning'"
                  @click="toggleArchive(row)"
                >
                  {{ row.isArchived ? '恢复' : '归档' }}
                </el-button>
                <el-tooltip
                  v-if="(row.workItemCount ?? 0) > 0"
                  :content="`该项目下还有 ${row.workItemCount} 条需求记录，请先归档而不是直接删除`"
                  placement="top"
                >
                  <span>
                    <el-button size="small" link type="danger" disabled>删除</el-button>
                  </span>
                </el-tooltip>
                <el-button v-else size="small" link type="danger" @click="removeProject(row)">
                  删除
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- Create / Edit Project Drawer -->
    <AppDrawer
      v-model="dialogVisible"
      :title="editingProjectId ? '编辑项目 / 客户线' : '新建项目 / 客户线'"
      size="sm"
      mode="form"
    >
      <div class="preview-banner">
        <span class="preview-label">排期看板展示预览</span>
        <div class="preview-chip">
          <span class="preview-dot" :style="{ background: form.color || '#2563eb' }" />
          <span class="preview-name">{{ form.name.trim() || '未命名项目' }}</span>
          <span
            class="pm-pill compact-pill"
            :style="
              form.category === 'PRODUCT'
                ? { color: '#1d4ed8', backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }
                : { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
            "
          >
            {{ form.category === 'PRODUCT' ? '标准产品' : '客户产线' }}
          </span>
        </div>
      </div>

      <el-form label-position="top" class="mt-4">
        <el-form-item label="项目 / 客户线名称" required>
          <el-input
            v-model="form.name"
            maxlength="100"
            placeholder="例如：核心产品平台、开放接口网关"
          />
        </el-form-item>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <el-form-item label="项目分类">
            <div class="category-picker">
              <button
                type="button"
                class="category-option"
                :class="{ 'is-selected': form.category === 'PRODUCT' }"
                @click="form.category = 'PRODUCT'"
              >
                <span class="cat-title">标准产品</span>
                <span class="cat-desc">通用核心产品</span>
              </button>
              <button
                type="button"
                class="category-option"
                :class="{ 'is-selected': form.category === 'CUSTOMER' }"
                @click="form.category = 'CUSTOMER'"
              >
                <span class="cat-title">客户产线</span>
                <span class="cat-desc">客户定制交付</span>
              </button>
            </div>
          </el-form-item>

          <el-form-item label="排序权重（越小越靠前）">
            <el-input-number v-model="form.sortOrder" :min="0" :step="10" class="w-full" />
            <div class="text-[11px] text-slate-400 mt-1">决定双周迭代分组与下拉框展示顺序</div>
          </el-form-item>
        </div>

        <el-form-item label="标识色">
          <div class="color-row">
            <div class="flex items-center gap-2 flex-wrap">
              <button
                v-for="c in PRESET_COLORS"
                :key="c"
                type="button"
                class="color-swatch"
                :class="{ 'is-selected': form.color.toLowerCase() === c.toLowerCase() }"
                :style="{ background: c }"
                :aria-label="`选择标识色 ${c}`"
                :aria-pressed="form.color.toLowerCase() === c.toLowerCase()"
                @click="form.color = c"
              />
            </div>
            <div class="custom-color-box">
              <el-color-picker v-model="form.color" size="small" />
              <span class="font-mono-code text-xs text-slate-500">{{ form.color }}</span>
            </div>
          </div>
        </el-form-item>

        <div class="form-divider">钉钉群机器人通知（可选）</div>

        <el-form-item label="钉钉群 Webhook 地址">
          <el-input
            v-model="form.dingtalkWebhook"
            class="font-mono-code"
            placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
          />
        </el-form-item>

        <el-form-item label="加签密钥 Secret（若机器人开启加签安全设置）">
          <el-input
            v-model="form.dingtalkSecret"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="SECxxxxxxxxxxxxxxxx（可选）"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveProject">
          {{ editingProjectId ? '保存更改' : '创建项目' }}
        </el-button>
      </template>
    </AppDrawer>
  </div>
</template>

<style scoped>
.sys-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sys-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.title-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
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
  transition:
    border-color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.sum-chip-btn:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  transform: translateY(-0.5px);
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

.sum-unit {
  font-size: 11px;
  color: var(--text-muted);
}

.sum-sep {
  width: 1px;
  height: 14px;
  background: var(--border-default);
}

.sys-body {
  flex: 1;
  min-height: 0;
  padding: 12px 20px 16px;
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

.filter-count {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--text-muted);
}

.table-card {
  flex: 1;
  min-height: 0;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
}

.table-card :deep(.is-archived-row) {
  opacity: 0.68;
}

.is-dimmed {
  opacity: 0.58;
  transition: opacity 150ms var(--ease-out-expo);
}

.proj-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 0;
}

.proj-main-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.proj-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 0 2px oklch(0.96 0.01 250);
}

.proj-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.proj-modules {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.mod-chip {
  font-size: 11px;
  color: var(--text-secondary);
  background: oklch(0.965 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 0 6px;
  line-height: 18px;
}

.mod-more {
  font-size: 11px;
  color: var(--text-muted);
}

.req-count-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid transparent;
  background: transparent;
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--brand-primary);
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo), border-color 120ms var(--ease-out-expo);
}

.req-count-link:hover {
  background: var(--brand-soft);
  border-color: oklch(0.86 0.05 255);
}

.sort-badge {
  display: inline-block;
  min-width: 32px;
  padding: 1px 6px;
  border-radius: 5px;
  background: oklch(0.965 0.006 250);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.action-group {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
}

.action-group :deep(.el-button.is-link) {
  padding-inline: 0;
  border-inline-width: 0;
}

.action-group :deep(.el-button + .el-button) {
  margin-left: 0;
}

/* Dialog Preview & Controls */
.preview-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: oklch(0.975 0.008 250);
  border: 1px solid var(--border-subtle);
}

.preview-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.preview-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.preview-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.preview-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.category-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.category-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: border-color 120ms var(--ease-out-expo), background-color 120ms var(--ease-out-expo);
}

.category-option:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.category-option.is-selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.cat-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.cat-desc {
  font-size: 11px;
  color: var(--text-muted);
}

.color-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  width: 100%;
}

.custom-color-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.color-swatch {
  position: relative;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 120ms var(--ease-out-expo), box-shadow 120ms var(--ease-out-expo);
}

.color-swatch:hover {
  transform: scale(1.08);
}

.color-swatch.is-selected {
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 4px var(--text-primary);
}

.color-swatch.is-selected::after {
  content: '';
  position: absolute;
  inset: 6px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.9);
}

.form-divider {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding-top: 12px;
  margin: 4px 0 12px;
  border-top: 1px dashed var(--border-default);
}
</style>
