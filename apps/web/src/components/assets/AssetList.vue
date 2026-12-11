<script setup lang="ts" generic="K extends AssetKind">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Search, Warning } from '@element-plus/icons-vue'
import {
  assetEnvLabels,
  assetPanelLabels,
  assetStatusLabels,
  type AssetKind,
  type AssetRows,
  type AssetServiceDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import AssetsHeaderBar from './AssetsHeaderBar.vue'
import AssetEditDialog from './AssetEditDialog.vue'
import { providers } from './fields'
import { ASSET_VIEW_META } from './ui'

const props = defineProps<{
  kind: K
  footerHint?: string
}>()

const workspace = useWorkspaceStore()
const assets = useAssetsStore()
const auth = useAuthStore()
const route = useRoute()

const configs: Record<AssetKind, string[]> = {
  servers: ['env', 'provider', 'panelType', 'projectId', 'status', 'onlyWarning'],
  services: ['env', 'hostIp', 'redisHost', 'projectId'],
  miniPrograms: ['urgency', 'projectId'],
  cloudAccounts: ['provider']
}

function buildInitialFilters(): Record<string, string | number | boolean> {
  const allowed = new Set(['keyword', ...configs[props.kind]])
  const initial: Record<string, string | number | boolean> = {}
  for (const [k, raw] of Object.entries(route.query)) {
    if (!allowed.has(k) || typeof raw !== 'string' || !raw.trim()) continue
    if (k === 'onlyWarning') {
      if (raw === 'true') initial[k] = true
    } else {
      initial[k] = raw.trim()
    }
  }
  return initial
}

const filters = ref<Record<string, string | number | boolean>>(buildInitialFilters())
const rows = shallowRef<AssetRows[K][]>([])
const allHostIps = ref<string[]>([])
const allRedisHosts = ref<string[]>([])
const editing = shallowRef<Record<string, unknown> | null>(null)
const loading = ref(false)
const initialLoaded = ref(false)

const canEdit = computed(() => {
  if (props.kind === 'servers') return auth.can('asset:server:manage')
  if (props.kind === 'services') return auth.can('asset:service:manage')
  if (props.kind === 'miniPrograms') return auth.can('asset:miniprogram:manage')
  return auth.can('asset:cloud_account:manage')
})
const canDelete = computed(() => {
  if (props.kind === 'services') return auth.can('asset:service:delete')
  return canEdit.value
})
const viewMeta = computed(() => ASSET_VIEW_META[props.kind])

const hasActiveFilters = computed(() =>
  Object.values(filters.value).some((v) => v !== '' && v !== undefined && v !== null && v !== false)
)

const options = computed<Record<string, { label: string; width: string; values: Record<string, string> }>>(
  () => ({
    env: {
      label: '全部环境',
      width: '112px',
      values: props.kind === 'services' ? { PROD: '生产', STAGING: '预发布', TEST: '测试' } : assetEnvLabels
    },
    provider: { label: '云厂商', width: '112px', values: providers },
    panelType: { label: '面板类型', width: '116px', values: assetPanelLabels },
    status: { label: '运行状态', width: '116px', values: assetStatusLabels },
    urgency: {
      label: '年审状态',
      width: '132px',
      values: { EXPIRED: '已逾期', EXPIRING: '30天内临期', NORMAL: '正常', NONE: '未设置' }
    },
    projectId: {
      label: '关联项目',
      width: '136px',
      values: Object.fromEntries(workspace.projects.map((p) => [String(p.id), p.name]))
    }
  })
)

const totalCount = computed(() => assets.summary?.[props.kind]?.total ?? rows.value.length)

let sequence = 0

function syncServiceFacets(svcRows: AssetServiceDTO[], merge = false) {
  const hostSet = new Set(merge ? allHostIps.value : [])
  const redisSet = new Set(merge ? allRedisHosts.value : [])
  for (const r of svcRows) {
    if (r.hostIp) hostSet.add(r.hostIp)
    if (r.redisHost) redisSet.add(r.redisHost)
  }
  allHostIps.value = Array.from(hostSet).sort()
  allRedisHosts.value = Array.from(redisSet).sort()
}

let serviceFacetsLoaded = false

async function loadServiceFacetsIfNeeded() {
  if (props.kind !== 'services' || serviceFacetsLoaded) return
  serviceFacetsLoaded = true
  try {
    const all = await assetApi.list('services', {})
    syncServiceFacets(all, false)
  } catch {
    serviceFacetsLoaded = false
  }
}

async function runFetch(current: number) {
  loading.value = true
  try {
    const params = Object.fromEntries(
      Object.entries(filters.value).filter(
        ([, v]) => v !== '' && v !== undefined && v !== null && v !== false
      )
    )
    const result = await assetApi.list(props.kind, params)
    if (current === sequence) {
      rows.value = result
      initialLoaded.value = true
      if (props.kind === 'services') {
        if (Object.keys(params).length === 0) {
          serviceFacetsLoaded = true
          syncServiceFacets(result as unknown as AssetServiceDTO[], false)
        } else {
          syncServiceFacets(result as unknown as AssetServiceDTO[], true)
          void loadServiceFacetsIfNeeded()
        }
      }
    }
  } finally {
    if (current === sequence) loading.value = false
  }
}

async function fetchRows(immediate = false) {
  const current = ++sequence
  if (immediate) {
    await runFetch(current)
    return
  }
  return () => runFetch(current)
}

watch(
  [() => props.kind, filters, () => assets.revision],
  (_v, _old, onCleanup) => {
    const current = ++sequence
    const delay = initialLoaded.value ? 150 : 0
    const timer = setTimeout(() => {
      void runFetch(current)
    }, delay)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true, deep: true }
)

onBeforeUnmount(() => sequence++)

function resetFilters() {
  filters.value = {}
}

async function handleRefresh() {
  await Promise.all([fetchRows(true), assets.refreshSummary()])
}

function edit(row: object = {}) {
  editing.value = { ...(row as Record<string, unknown>) }
}

async function remove(row: { id: number; name?: string; entityName?: string }) {
  try {
    await ElMessageBox.confirm(`确认删除「${row.name || row.entityName}」吗？删除后无法恢复。`, '删除资源', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  await assetApi.remove(props.kind, row.id)
  ElMessage.success('资源已删除')
  await assets.changed()
}
</script>

<template>
  <div class="asset-page">
    <AssetsHeaderBar
      :kind="kind"
      :loading="loading"
      :warning-active="Boolean(filters.onlyWarning)"
      @refresh="handleRefresh"
      @toggle-warning="filters.onlyWarning = !filters.onlyWarning"
    >
      <template #actions>
        <slot name="tools" :edit="edit" />
        <el-button v-if="canEdit" size="small" type="primary" :icon="Plus" @click="edit()">
          {{ viewMeta.createLabel }}
        </el-button>
      </template>
    </AssetsHeaderBar>

    <div class="asset-body">
      <!-- Compact Filter Toolbar -->
      <div class="asset-filter-bar">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          :placeholder="viewMeta.searchPlaceholder"
          class="filter-search"
        />

        <template v-for="k in configs[kind]" :key="k">
          <el-select
            v-if="options[k]"
            v-model="filters[k]"
            size="small"
            :placeholder="options[k].label"
            :style="{ width: options[k].width }"
            filterable
            clearable
          >
            <el-option
              v-for="(label, value) in options[k].values"
              :key="value"
              :value="value"
              :label="label"
            />
          </el-select>

          <button
            v-else-if="k === 'onlyWarning'"
            type="button"
            class="warn-filter-toggle"
            :class="{ 'is-active': Boolean(filters.onlyWarning) }"
            @click="filters.onlyWarning = !filters.onlyWarning"
          >
            <el-icon :size="13"><Warning /></el-icon>
            <span>仅看临期/过期</span>
          </button>

          <el-select
            v-else-if="k === 'hostIp'"
            v-model="filters.hostIp"
            size="small"
            placeholder="宿主机 IP"
            style="width: 148px"
            filterable
            allow-create
            default-first-option
            clearable
          >
            <el-option v-for="ip in allHostIps" :key="ip" :label="ip" :value="ip" />
          </el-select>

          <el-select
            v-else-if="k === 'redisHost'"
            v-model="filters.redisHost"
            size="small"
            placeholder="Redis 主机"
            style="width: 148px"
            filterable
            allow-create
            default-first-option
            clearable
          >
            <el-option v-for="host in allRedisHosts" :key="host" :label="host" :value="host" />
          </el-select>
        </template>

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <div class="filter-count">
          <template v-if="hasActiveFilters">
            筛选命中 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> /
            <span class="font-mono-code">{{ totalCount }}</span> 条
          </template>
          <template v-else>
            共 <strong class="font-mono-code text-slate-800">{{ rows.length }}</strong> 条记录
          </template>
        </div>
      </div>

      <!-- Viewport-Bounded Ledger Table Card -->
      <div class="ledger-card">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="8" animated />
        </div>

        <div v-else class="ledger-scroll" :class="{ 'is-dimmed': loading }">
          <slot
            name="table"
            :rows="rows"
            :edit="edit"
            :remove="remove"
            :can-edit="canEdit"
            :can-delete="canDelete"
            :is-admin="canEdit"
            :has-active-filters="hasActiveFilters"
            :reset-filters="resetFilters"
          />
        </div>

        <footer class="ledger-footer">
          <span class="footer-hint">
            {{ footerHint || '所有敏感密码与密钥均经 AES-256-GCM 加密入库，解密与复制行为自动记录审计日志' }}
          </span>
          <span class="footer-count font-mono-code">
            {{ hasActiveFilters ? `${rows.length} / ${totalCount} 条` : `共 ${rows.length} 条` }}
          </span>
        </footer>
      </div>
    </div>

    <AssetEditDialog v-if="editing" :kind="kind" :initial="editing" @close="editing = null" />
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

.asset-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.filter-search {
  width: 268px;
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
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo),
    color 140ms var(--ease-out-expo);
}

.warn-filter-toggle:hover {
  border-color: #f59e0b;
  color: #b45309;
}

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
  overflow: auto;
  transition: opacity 140ms ease;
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
</style>
