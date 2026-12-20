<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  CircleCheck,
  CircleClose,
  Key,
  Lock,
  Plus,
  Refresh,
  Search,
  Warning
} from '@element-plus/icons-vue'
import {
  assetDomainSourceLabels,
  type AliyunSyncSummaryDTO,
  type AssetDomainAccountSummaryDTO,
  type AssetDomainDTO,
  type DomainNsCheckResultDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetsHeaderBar from '@/components/assets/AssetsHeaderBar.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import DomainDnsDrawer from '@/components/assets/DomainDnsDrawer.vue'
import DomainEditDialog from '@/components/assets/DomainEditDialog.vue'
import ExpiryBadge from '@/components/assets/ExpiryBadge.vue'
import AppDialog from '@/components/common/AppDialog.vue'
import { DOMAIN_SOURCE_META, getSubjectPalette } from '@/components/assets/ui'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const assets = useAssetsStore()
const workspace = useWorkspaceStore()

const accounts = ref<AssetDomainAccountSummaryDTO[]>([])
const manualCount = ref(0)
const rows = ref<AssetDomainDTO[]>([])
const loading = ref(false)
const initialLoaded = ref(false)
const syncing = ref(false)

const activeSubject = ref<'ALL' | 'MANUAL' | number>(initSubjectFromQuery())
const filters = reactive({
  keyword: '',
  projectId: '' as string | number,
  source: '',
  onlyWarning: false
})

// Active DNS drawer & edit dialog
const activeDnsDomain = ref<AssetDomainDTO | null>(null)
const editDialogVisible = ref(false)
const editingDomain = ref<AssetDomainDTO | null>(null)

// Sync summary modal
const syncSummary = ref<AliyunSyncSummaryDTO | null>(null)

// Per-row NS check status
const nsCheckingId = ref<number | null>(null)
const nsResultMap = reactive<Record<number, DomainNsCheckResultDTO>>({})

function initSubjectFromQuery(): 'ALL' | 'MANUAL' | number {
  const q = route.query.cloudAccountId
  if (typeof q === 'string') {
    if (q === 'MANUAL') return 'MANUAL'
    const num = Number(q)
    if (Number.isInteger(num) && num > 0) return num
  }
  return 'ALL'
}

const { projectColor } = useProjectColor()

function orderedDomainProjects(row: AssetDomainDTO) {
  const list = row.projects?.length ? row.projects : row.project ? [row.project] : []
  const selectedId = Number(filters.projectId)
  if (!selectedId || list.length <= 1) return list
  const matched = list.filter((p) => p.id === selectedId)
  if (matched.length === 0) return list
  return [...matched, ...list.filter((p) => p.id !== selectedId)]
}

function visibleDomainProjects(row: AssetDomainDTO) {
  const list = orderedDomainProjects(row)
  return list.length > 4 ? list.slice(0, 3) : list
}

function hiddenDomainProjects(row: AssetDomainDTO) {
  const list = orderedDomainProjects(row)
  return list.length > 4 ? list.slice(3) : []
}

const apiEnabledAccounts = computed(() => accounts.value.filter((a) => a.apiEnabled))
const totalDomainCount = computed(
  () => assets.summary?.domains?.total ?? accounts.value.reduce((n, a) => n + a.domainCount, 0) + manualCount.value
)

const hasActiveFilters = computed(
  () =>
    activeSubject.value !== 'ALL' ||
    Boolean(filters.keyword.trim() || filters.projectId || filters.source || filters.onlyWarning)
)

let seq = 0

async function loadAccounts() {
  try {
    const res = await assetApi.listDomainAccounts()
    accounts.value = res.items
    manualCount.value = res.manualCount
  } catch {
    // ignore
  }
}

async function fetchDomains() {
  const current = ++seq
  loading.value = true
  try {
    const params: Record<string, unknown> = {}
    if (activeSubject.value !== 'ALL') params.cloudAccountId = activeSubject.value
    if (filters.keyword.trim()) params.keyword = filters.keyword.trim()
    if (filters.projectId) params.projectId = filters.projectId
    if (filters.source) params.source = filters.source
    if (filters.onlyWarning) params.onlyWarning = 'true'

    const list = await assetApi.listDomains(params)
    if (current === seq) {
      rows.value = list
      initialLoaded.value = true
    }
  } finally {
    if (current === seq) loading.value = false
  }
}

async function handleRefresh() {
  await Promise.all([loadAccounts(), fetchDomains(), assets.refreshSummary()])
}

function resetFilters() {
  activeSubject.value = 'ALL'
  filters.keyword = ''
  filters.projectId = ''
  filters.source = ''
  filters.onlyWarning = false
}

async function handleSync(cloudAccountId?: number) {
  if (syncing.value) return
  syncing.value = true
  try {
    const res = await assetApi.syncDomains(cloudAccountId)
    syncSummary.value = res
    if (res.failedAccounts === 0) {
      ElMessage.success(
        `同步完成（${res.succeededAccounts} 个主体）：新增 ${res.created}、更新 ${res.updated}${res.removed ? `、云端移除 ${res.removed}` : ''}`
      )
    } else {
      ElMessage.warning(
        `同步完成：${res.succeededAccounts} 个主体成功，${res.failedAccounts} 个主体异常，请查看明细`
      )
    }
    await handleRefresh()
  } catch {
    // error toast handled by interceptor
  } finally {
    syncing.value = false
  }
}

function openCreateDomain() {
  editingDomain.value = null
  editDialogVisible.value = true
}

function openEditDomain(row: AssetDomainDTO) {
  editingDomain.value = row
  editDialogVisible.value = true
}

function openDnsDrawer(row: AssetDomainDTO) {
  if (!row.canManageRecords) {
    if (row.source === 'MANUAL') {
      ElMessage.info('该域名为手工登记项，未接入阿里云云解析 API，暂无法在线管理解析')
    } else if (row.source === 'DOMAIN_ONLY') {
      ElMessage.info('该域名仅在阿里云注册列表中，尚未托管至当前主体阿里云云解析')
    } else if (row.syncStatus === 'REMOVED') {
      ElMessage.warning('该域名上次同步时已从云端移除，请先重新同步确认')
    } else {
      ElMessage.warning('所属主体未启用阿里云 OpenAPI，请先联系管理员在「云账号」页启用')
    }
    return
  }
  activeDnsDomain.value = row
}

async function handleCheckNs(row: AssetDomainDTO) {
  if (nsCheckingId.value) return
  nsCheckingId.value = row.id
  try {
    const res = await assetApi.checkDomainNs(row.id)
    nsResultMap[row.id] = res
    if (res.status === 'MATCH') ElMessage.success(`${row.domainName}：${res.message}`)
    else if (res.status === 'MISMATCH') ElMessage.warning(`${row.domainName}：${res.message}`)
    else ElMessage.info(`${row.domainName}：${res.message}`)
  } catch {
    // error toast handled by interceptor
  } finally {
    nsCheckingId.value = null
  }
}

async function handleDeleteDomain(row: AssetDomainDTO) {
  try {
    await ElMessageBox.confirm(
      `确认从本地台账中移除域名「${row.domainName}」吗？\n（仅删除本系统台账记录，不会影响阿里云上的真实域名与解析）`,
      '移除域名台账',
      {
        type: 'warning',
        confirmButtonText: '确认移除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
        customStyle: { whiteSpace: 'pre-line' }
      }
    )
  } catch {
    return
  }
  await assetApi.deleteDomain(row.id)
  ElMessage.success('已从本地台账移除')
  await Promise.all([loadAccounts(), assets.changed()])
}

watch(
  [activeSubject, () => filters.keyword, () => filters.projectId, () => filters.source, () => filters.onlyWarning, () => assets.revision],
  (_v, _o, onCleanup) => {
    const timer = setTimeout(() => {
      fetchDomains()
    }, 100)
    onCleanup(() => clearTimeout(timer))
  }
)

onMounted(async () => {
  await Promise.all([loadAccounts(), fetchDomains()])
})

onBeforeUnmount(() => {
  seq++
})
</script>

<template>
  <div class="asset-page">
    <AssetsHeaderBar
      kind="domains"
      :loading="loading"
      :warning-active="filters.onlyWarning"
      @refresh="handleRefresh"
      @toggle-warning="filters.onlyWarning = !filters.onlyWarning"
    >
      <template #actions>
        <el-button
          v-if="auth.can('asset:domain:manage')"
          size="small"
          type="primary"
          :icon="Refresh"
          :loading="syncing"
          @click="handleSync(typeof activeSubject === 'number' ? activeSubject : undefined)"
        >
          {{ typeof activeSubject === 'number' ? '同步当前主体' : '一键同步阿里云' }}
        </el-button>
        <el-button v-if="auth.can('asset:domain:manage')" size="small" :icon="Plus" @click="openCreateDomain">
          手工登记域名
        </el-button>
      </template>
    </AssetsHeaderBar>

    <div class="asset-body">
      <!-- Multi-Subject Switcher Strip -->
      <div class="subject-strip">
        <button
          type="button"
          class="subject-pill"
          :class="{ 'is-active': activeSubject === 'ALL' }"
          @click="activeSubject = 'ALL'"
        >
          <span>全部主体</span>
          <span class="pill-cnt font-mono-code">{{ totalDomainCount }}</span>
        </button>

        <button
          v-for="acc in accounts"
          :key="acc.id"
          type="button"
          class="subject-pill"
          :class="{ 'is-active': activeSubject === acc.id }"
          :title="`${acc.entityName}${acc.apiEnabled ? ' · 已接入 OpenAPI' : ' · 未接入 API'}${acc.apiDnsReadOnly ? ' · 主体只读锁' : ''}`"
          @click="activeSubject = acc.id"
        >
          <span
            class="pill-dot"
            :style="{ background: getSubjectPalette(acc.id, acc.entityName).dot }"
          />
          <span class="pill-name">{{ acc.entityName }}</span>
          <el-icon v-if="acc.apiDnsReadOnly" :size="11" class="text-amber-600"><Lock /></el-icon>
          <el-icon v-if="acc.apiLastSyncStatus === 'FAILED'" :size="12" class="text-red-500">
            <Warning />
          </el-icon>
          <span class="pill-cnt font-mono-code">{{ acc.domainCount }}</span>
        </button>

        <button
          v-if="manualCount > 0"
          type="button"
          class="subject-pill"
          :class="{ 'is-active': activeSubject === 'MANUAL' }"
          @click="activeSubject = 'MANUAL'"
        >
          <span class="pill-dot" style="background: #94a3b8" />
          <span>手工登记</span>
          <span class="pill-cnt font-mono-code">{{ manualCount }}</span>
        </button>

        <el-button
          v-if="auth.can('asset:cloud_account:manage')"
          size="small"
          link
          type="primary"
          :icon="Key"
          class="ml-auto"
          @click="router.push('/assets/cloud-accounts')"
        >
          管理主体 API
        </el-button>
      </div>

      <!-- Filter Bar -->
      <div class="asset-filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索域名、所属主体、项目、备注..."
          style="width: 248px"
        />

        <el-select
          v-model="filters.projectId"
          size="small"
          clearable
          filterable
          placeholder="关联项目"
          style="width: 140px"
        >
          <el-option v-for="p in workspace.projects" :key="p.id" :value="p.id" :label="p.name" />
        </el-select>

        <el-select
          v-model="filters.source"
          size="small"
          clearable
          placeholder="托管方式"
          style="width: 126px"
        >
          <el-option v-for="(label, k) in assetDomainSourceLabels" :key="k" :value="k" :label="label" />
        </el-select>

        <button
          type="button"
          class="warn-filter-toggle"
          :class="{ 'is-active': filters.onlyWarning }"
          @click="filters.onlyWarning = !filters.onlyWarning"
        >
          <el-icon :size="13"><Warning /></el-icon>
          <span>仅看临期/过期</span>
        </button>

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <div class="filter-count">
          <template v-if="hasActiveFilters">
            筛选命中 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> /
            <span class="font-mono-code">{{ totalDomainCount }}</span> 个域名
          </template>
          <template v-else>
            共 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> 个域名
          </template>
        </div>
      </div>

      <!-- Domain Table Card -->
      <div class="ledger-card">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="8" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <table
            class="pm-grid-table pm-table-sticky-left pm-table-sticky-right"
            :style="{ minWidth: auth.can('asset:domain:manage') ? '1168px' : '1092px' }"
          >
            <colgroup>
              <col style="width: 236px" />
              <col class="subject-account-column" />
              <col style="width: 132px" />
              <col style="width: 200px" />
              <col style="width: 84px" />
              <col style="width: 144px" />
              <col
                class="domain-actions-column"
                :class="{ 'has-admin-actions': auth.can('asset:domain:manage') }"
              />
            </colgroup>

            <thead>
              <tr>
                <th>主域名 / 备注</th>
                <th>所属阿里云主体</th>
                <th>托管方式</th>
                <th>关联项目</th>
                <th style="text-align: center">解析记录</th>
                <th>到期时间</th>
                <th>操作</th>
              </tr>
            </thead>

            <tbody>
              <tr v-if="rows.length === 0">
                <td colspan="7" class="asset-empty-td">
                  <div class="text-sm font-medium text-slate-600">
                    {{
                      hasActiveFilters
                        ? '当前筛选条件下没有匹配的域名'
                        : apiEnabledAccounts.length > 0
                          ? '已接入阿里云主体，点击右上角「一键同步阿里云」即可拉取全部域名'
                          : '暂未接入阿里云域名，请先在「云账号」页配置各主体 RAM AccessKey，或手工登记域名'
                    }}
                  </div>
                  <div class="mt-3 flex items-center justify-center gap-2">
                    <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                      重置筛选条件
                    </el-button>
                    <template v-else-if="auth.can('asset:domain:manage')">
                      <el-button
                        v-if="apiEnabledAccounts.length > 0"
                        size="small"
                        type="primary"
                        :icon="Refresh"
                        :loading="syncing"
                        @click="handleSync()"
                      >
                        立即同步阿里云域名
                      </el-button>
                      <el-button
                        v-else-if="auth.can('asset:cloud_account:manage')"
                        size="small"
                        type="primary"
                        :icon="Key"
                        @click="router.push('/assets/cloud-accounts')"
                      >
                        去云账号配置阿里云 API
                      </el-button>
                      <el-button size="small" :icon="Plus" @click="openCreateDomain">
                        手工登记域名
                      </el-button>
                    </template>
                  </div>
                </td>
              </tr>

              <tr
                v-for="row in rows"
                :key="row.id"
                class="pm-grid-row"
                :class="{ 'asset-row-muted': row.syncStatus === 'REMOVED' }"
              >
                <!-- Domain Name & Badges & Remark -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <div class="asset-cell-row">
                      <button
                        type="button"
                        class="domain-name-btn font-mono-code"
                        :class="{ 'is-disabled': !row.canManageRecords }"
                        :title="row.canManageRecords ? '点击打开阿里云解析管理大宽抽屉' : '当前域名不支持在线解析管理'"
                        @click="openDnsDrawer(row)"
                      >
                        {{ row.domainName }}
                      </button>
                      <CopyValue :value="row.domainName" icon-only subtle />
                    </div>

                    <div class="asset-cell-row">
                      <span
                        v-if="row.isMultiAccount"
                        class="inline-tag tag-multi"
                        title="该域名同时出现在多个阿里云主体账号中，请务必通过「NS 校验」确认哪个主体正在生效"
                      >
                        <el-icon :size="11"><Warning /></el-icon>
                        <span>多主体并存</span>
                      </span>

                      <span v-if="row.syncStatus === 'REMOVED'" class="inline-tag tag-removed">
                        云端已移除
                      </span>

                      <span
                        v-if="nsResultMap[row.id]"
                        class="inline-tag"
                        :class="
                          nsResultMap[row.id].status === 'MATCH'
                            ? 'tag-ns-ok'
                            : nsResultMap[row.id].status === 'MISMATCH'
                              ? 'tag-ns-warn'
                              : 'tag-removed'
                        "
                        :title="nsResultMap[row.id].message"
                      >
                        {{
                          nsResultMap[row.id].status === 'MATCH'
                            ? 'NS 生效中'
                            : nsResultMap[row.id].status === 'MISMATCH'
                              ? 'NS 未指向此主体'
                              : 'NS 待核对'
                        }}
                      </span>
                    </div>

                    <div v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                      {{ row.remark }}
                    </div>
                  </div>
                </td>

                <!-- Subject / Cloud Account -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <div class="asset-cell-row">
                      <span
                        class="pm-pill compact-pill subject-account-pill"
                        :title="row.cloudAccount?.entityName"
                        :style="{
                          color: getSubjectPalette(row.cloudAccountId, row.cloudAccount?.entityName || '手工登记').color,
                          backgroundColor: getSubjectPalette(row.cloudAccountId, row.cloudAccount?.entityName || '手工登记').bg,
                          borderColor: getSubjectPalette(row.cloudAccountId, row.cloudAccount?.entityName || '手工登记').border
                        }"
                      >
                        <span
                          class="pm-pill-dot"
                          :style="{
                            background: getSubjectPalette(row.cloudAccountId, row.cloudAccount?.entityName || '手工登记').dot
                          }"
                        />
                        <span class="truncate">{{ row.cloudAccount?.entityName || '手工登记' }}</span>
                      </span>
                    </div>
                    <div v-if="row.effectiveReadOnly" class="asset-cell-row">
                      <span class="inline-tag tag-lock">
                        <el-icon :size="10"><Lock /></el-icon>
                        <span>{{ row.cloudAccount?.apiDnsReadOnly ? '主体只读锁' : '域名只读锁' }}</span>
                      </span>
                    </div>
                  </div>
                </td>

                <!-- Source & Version -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span
                      class="pm-pill compact-pill self-start"
                      :style="{
                        color: DOMAIN_SOURCE_META[row.source].color,
                        backgroundColor: DOMAIN_SOURCE_META[row.source].bg,
                        borderColor: DOMAIN_SOURCE_META[row.source].border
                      }"
                    >
                      <span class="pm-pill-dot" :style="{ background: DOMAIN_SOURCE_META[row.source].dot }" />
                      <span>{{ DOMAIN_SOURCE_META[row.source].label }}</span>
                    </span>
                    <span v-if="row.versionCode" class="asset-secondary-text truncate">
                      {{ row.versionCode }}
                    </span>
                  </div>
                </td>

                <!-- Projects -->
                <td class="pm-grid-cell">
                  <div v-if="orderedDomainProjects(row).length > 0" class="domain-project-list">
                    <span
                      v-for="proj in visibleDomainProjects(row)"
                      :key="proj.id"
                      class="domain-project-chip"
                      :class="{ 'is-matched': Number(filters.projectId) === proj.id }"
                      :title="proj.name"
                    >
                      <span class="asset-project-dot" :style="{ background: projectColor(proj.id) }" />
                      <span class="domain-project-name">{{ proj.name }}</span>
                    </span>
                    <el-tooltip
                      v-if="hiddenDomainProjects(row).length > 0"
                      placement="top"
                      :content="orderedDomainProjects(row).map((p) => p.name).join('、')"
                    >
                      <span class="domain-project-more font-mono-code">
                        +{{ hiddenDomainProjects(row).length }}
                      </span>
                    </el-tooltip>
                  </div>
                  <span v-else class="asset-secondary-text">—</span>
                </td>

                <!-- Record Count -->
                <td class="pm-grid-cell" style="text-align: center">
                  <button
                    type="button"
                    class="record-count-btn font-mono-code"
                    :class="{ 'is-clickable': row.canManageRecords, 'has-records': row.recordCount > 0 }"
                    :title="row.canManageRecords ? '点击管理阿里云 DNS 解析记录' : '暂不支持在线管理解析'"
                    @click="openDnsDrawer(row)"
                  >
                    {{ row.recordCount }}
                  </button>
                </td>

                <!-- Expiry -->
                <td class="pm-grid-cell">
                  <ExpiryBadge :state="row.expireUrgency" :days="row.daysToExpire" :date="row.expireAt" />
                </td>

                <!-- Actions -->
                <td class="pm-grid-cell">
                  <div class="asset-action-group domain-actions">
                    <el-button
                      link
                      type="primary"
                      size="small"
                      :disabled="!row.canManageRecords"
                      @click="openDnsDrawer(row)"
                    >
                      解析管理
                    </el-button>
                    <el-button
                      link
                      type="primary"
                      size="small"
                      :loading="nsCheckingId === row.id"
                      title="实时检查公网 NS 是否指向当前阿里云主体"
                      @click="handleCheckNs(row)"
                    >
                      NS校验
                    </el-button>
                    <el-button v-if="auth.can('asset:domain:manage')" link type="primary" size="small" @click="openEditDomain(row)">
                      编辑
                    </el-button>
                    <el-button v-if="auth.can('asset:domain:manage')" link type="danger" size="small" @click="handleDeleteDomain(row)">
                      删除
                    </el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="ledger-footer">
          <span class="footer-hint">
            全员可查看域名并在线维护未锁定的阿里云解析记录 · 点击域名或「解析管理」打开大宽解析抽屉 · 每次解析改动自动留痕审计
          </span>
          <span class="footer-count font-mono-code">
            {{ hasActiveFilters ? `${rows.length} / ${totalDomainCount} 个` : `共 ${rows.length} 个` }}
          </span>
        </footer>
      </div>
    </div>

    <!-- Wide DNS Records Drawer -->
    <DomainDnsDrawer
      v-if="activeDnsDomain"
      :domain="activeDnsDomain"
      @close="activeDnsDomain = null"
      @updated="handleRefresh"
    />

    <!-- Manual Create / Edit Domain Dialog -->
    <DomainEditDialog
      v-if="editDialogVisible"
      :domain="editingDomain"
      :accounts="accounts"
      @close="editDialogVisible = false"
      @saved="handleRefresh"
    />

    <!-- Multi-Account Sync Result Dialog -->
    <AppDialog
      :model-value="Boolean(syncSummary)"
      title="阿里云多主体域名同步结果"
      size="sm"
      mode="info"
      @closed="syncSummary = null"
    >
      <div v-if="syncSummary" class="sync-result-body">
        <div class="sync-overview">
          <span>同步主体：<strong>{{ syncSummary.succeededAccounts }} / {{ syncSummary.totalAccounts }}</strong> 成功</span>
          <span>新增：<strong class="text-emerald-700 font-mono-code">{{ syncSummary.created }}</strong></span>
          <span>更新：<strong class="text-blue-600 font-mono-code">{{ syncSummary.updated }}</strong></span>
          <span>云端移除：<strong class="text-slate-500 font-mono-code">{{ syncSummary.removed }}</strong></span>
        </div>

        <div class="sync-acc-list">
          <div v-for="acc in syncSummary.accounts" :key="acc.cloudAccountId" class="sync-acc-card">
            <div class="sync-acc-head">
              <div class="flex items-center gap-2">
                <el-icon :size="16" :class="acc.ok ? 'text-emerald-600' : 'text-red-500'">
                  <CircleCheck v-if="acc.ok" />
                  <CircleClose v-else />
                </el-icon>
                <span class="font-semibold text-sm text-slate-800">{{ acc.entityName }}</span>
              </div>
              <span v-if="acc.ok" class="text-xs text-slate-500 font-mono-code">
                云解析 {{ acc.alidnsCount }} · 注册域 {{ acc.domainCount }} ｜ +{{ acc.created }} / ~{{ acc.updated }} / -{{ acc.removed }}
              </span>
            </div>
            <div v-if="acc.error" class="sync-err">{{ acc.error }}</div>
            <div v-for="w in acc.warnings" :key="w" class="sync-warn">{{ w }}</div>
          </div>
        </div>
      </div>

      <template #footer>
        <el-button type="primary" @click="syncSummary = null">我知道了</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.asset-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

.asset-body {
  flex: 1;
  min-height: 0;
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.subject-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.subject-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo),
    color 140ms var(--ease-out-expo);
}

.subject-pill:hover {
  border-color: var(--brand-primary);
  color: var(--text-primary);
}

.subject-pill.is-active {
  background: var(--brand-soft);
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  font-weight: 600;
}

.pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.pill-name {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill-cnt {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 999px;
  background: oklch(0.955 0.008 250);
  color: var(--text-secondary);
}

.subject-pill.is-active .pill-cnt {
  background: oklch(0.9 0.05 258);
  color: var(--brand-primary);
}

.asset-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.warn-filter-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.warn-filter-toggle:hover,
.warn-filter-toggle.is-active {
  background: #fffbeb;
  border-color: #f59e0b;
  color: #b45309;
  font-weight: 600;
}

.filter-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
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
  container-type: inline-size;
  overflow: auto;
  transition: opacity 140ms ease;
}

.subject-account-column {
  width: clamp(108px, 12cqw, 168px);
}

.domain-actions-column {
  width: clamp(138px, 12cqw, 152px);
}

.domain-actions-column.has-admin-actions {
  width: clamp(204px, 17cqw, 216px);
}

.domain-actions {
  gap: 8px;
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.footer-count {
  font-size: 12px;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.domain-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: color 120ms ease;
}

.domain-name-btn:hover {
  color: var(--brand-primary);
}

.domain-name-btn.is-disabled {
  color: var(--text-secondary);
  cursor: default;
}

.compact-pill {
  padding: 1px 7px;
  font-size: 11.5px;
  line-height: 17px;
}

.subject-account-pill {
  max-width: 100%;
}

.domain-project-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.domain-project-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.004 250);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.45;
}

.domain-project-chip.is-matched {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.domain-project-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.domain-project-more {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.45;
  cursor: default;
}

.inline-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 6px;
  height: 18px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid transparent;
}

.tag-multi {
  background: #fffbeb;
  color: #b45309;
  border-color: #fde68a;
}

.tag-lock {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border-color: var(--status-warning-border);
}

.tag-removed {
  background: #f1f5f9;
  color: #64748b;
  border-color: #cbd5e1;
}

.tag-ns-ok {
  background: #f0fdf4;
  color: #15803d;
  border-color: #bbf7d0;
}

.tag-ns-warn {
  background: #fff7ed;
  color: #c2410c;
  border-color: #fdba74;
}

.record-count-btn {
  min-width: 32px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.97 0.006 250);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  cursor: default;
}

.record-count-btn.is-clickable {
  cursor: pointer;
}

.record-count-btn.is-clickable.has-records {
  background: var(--brand-soft);
  border-color: oklch(0.82 0.08 258);
  color: var(--brand-primary);
}

.record-count-btn.is-clickable:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.sync-result-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sync-overview {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: 8px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
}

.sync-acc-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
}

.sync-acc-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sync-acc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.sync-err {
  font-size: 12px;
  color: #b91c1c;
  background: #fef2f2;
  padding: 6px 8px;
  border-radius: 6px;
}

.sync-warn {
  font-size: 11.5px;
  color: #92400e;
  background: #fffbeb;
  padding: 5px 8px;
  border-radius: 6px;
}
</style>
