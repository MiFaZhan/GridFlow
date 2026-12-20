<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Check,
  CircleCheck,
  CircleClose,
  Connection,
  CopyDocument,
  Lock,
  Plus,
  Refresh,
  Search,
  StarFilled
} from '@element-plus/icons-vue'
import type {
  HuaweiObsAccessMode,
  HuaweiObsAcl,
  HuaweiObsTestResultDTO,
  StorageObsConfigItemDTO
} from '@proj-manager/shared'
import { storageApi } from '@/api'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'

const HUAWEI_OBS_ENDPOINTS = [
  { label: '华北-北京四 (cn-north-4)', value: 'obs.cn-north-4.myhuaweicloud.com' },
  { label: '华北-北京一 (cn-north-1)', value: 'obs.cn-north-1.myhuaweicloud.com' },
  { label: '华东-上海一 (cn-east-3)', value: 'obs.cn-east-3.myhuaweicloud.com' },
  { label: '华东-上海二 (cn-east-2)', value: 'obs.cn-east-2.myhuaweicloud.com' },
  { label: '华南-广州 (cn-south-1)', value: 'obs.cn-south-1.myhuaweicloud.com' },
  { label: '西南-贵阳一 (cn-southwest-2)', value: 'obs.cn-southwest-2.myhuaweicloud.com' },
  { label: '华北-乌兰察布一 (cn-north-9)', value: 'obs.cn-north-9.myhuaweicloud.com' }
]

const configs = ref<StorageObsConfigItemDTO[]>([])
const loading = ref(false)
const settingPrimaryId = ref<number | null>(null)
const testingRowId = ref<number | null>(null)

const filters = reactive({
  status: '' as '' | 'enabled' | 'disabled',
  accessMode: '' as '' | HuaweiObsAccessMode,
  keyword: ''
})

// Add / Edit Dialog
const dialogVisible = ref(false)
const editingItem = ref<StorageObsConfigItemDTO | null>(null)
const saving = ref(false)
const dialogTesting = ref(false)
const dialogTestResult = ref<HuaweiObsTestResultDTO | null>(null)

const form = reactive({
  name: '',
  provider: '华为云 OBS',
  enabled: true,
  isPrimary: false,
  endpoint: 'obs.cn-north-4.myhuaweicloud.com',
  bucket: '',
  pathPrefix: 'gridflow/work-items',
  customDomain: '',
  acl: 'none' as HuaweiObsAcl,
  accessMode: 'public' as HuaweiObsAccessMode,
  accessKeyId: '',
  secretAccessKey: '',
  clearKeys: false,
  remark: ''
})

const primaryConfig = computed(() => configs.value.find((c) => c.isPrimary) ?? null)
const primaryReady = computed(() =>
  Boolean(
    primaryConfig.value &&
      primaryConfig.value.enabled &&
      primaryConfig.value.endpoint &&
      primaryConfig.value.bucket &&
      primaryConfig.value.hasAccessKey
  )
)

const stats = computed(() => {
  const list = configs.value
  return {
    total: list.length,
    enabled: list.filter((c) => c.enabled).length,
    disabled: list.filter((c) => !c.enabled).length,
    publicMode: list.filter((c) => c.accessMode === 'public').length,
    proxyMode: list.filter((c) => c.accessMode === 'proxy').length
  }
})

const hasActiveFilters = computed(
  () => Boolean(filters.status) || Boolean(filters.accessMode) || Boolean(filters.keyword.trim())
)

const filteredConfigs = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return configs.value.filter((c) => {
    if (filters.status === 'enabled' && !c.enabled) return false
    if (filters.status === 'disabled' && c.enabled) return false
    if (filters.accessMode && c.accessMode !== filters.accessMode) return false
    if (kw) {
      const hay = [c.name, c.provider, c.bucket, c.endpoint, c.pathPrefix, c.customDomain, c.remark || '']
        .join(' ')
        .toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

const previewUrl = computed(() => {
  const prefix = (form.pathPrefix.trim() || 'gridflow/work-items').replace(/^\/+|\/+$/g, '')
  const key = `${prefix}/202612/screenshot_demo.png`
  if (form.accessMode === 'proxy') {
    return `/api/storage/obs/image?cid=${editingItem.value?.id ?? '{id}'}&key=${encodeURIComponent(key)}&sig=***`
  }
  const custom = form.customDomain.trim().replace(/\/+$/, '')
  if (custom) return `${custom}/${key}`
  const bucket = form.bucket.trim() || '{bucket}'
  const ep = form.endpoint.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || '{endpoint}'
  return `https://${bucket}.${ep}/${key}`
})

function isRowComplete(row: StorageObsConfigItemDTO): boolean {
  return Boolean(row.endpoint && row.bucket && row.hasAccessKey)
}

function resetFilters() {
  filters.status = ''
  filters.accessMode = ''
  filters.keyword = ''
}

type QuickPreset = 'all' | 'enabled' | 'disabled' | 'public' | 'proxy'

function applyQuickFilter(preset: QuickPreset) {
  filters.status = ''
  filters.accessMode = ''
  if (preset === 'enabled') filters.status = 'enabled'
  else if (preset === 'disabled') filters.status = 'disabled'
  else if (preset === 'public') filters.accessMode = 'public'
  else if (preset === 'proxy') filters.accessMode = 'proxy'
}

function isQuickFilterActive(preset: QuickPreset): boolean {
  if (preset === 'all') return !filters.status && !filters.accessMode
  if (preset === 'enabled') return filters.status === 'enabled' && !filters.accessMode
  if (preset === 'disabled') return filters.status === 'disabled' && !filters.accessMode
  if (preset === 'public') return !filters.status && filters.accessMode === 'public'
  return !filters.status && filters.accessMode === 'proxy'
}

function getRowClassName({ row }: { row: StorageObsConfigItemDTO }) {
  if (row.isPrimary) return 'is-primary-row'
  if (!row.enabled) return 'is-disabled-row'
  return ''
}

async function loadConfigs() {
  loading.value = true
  try {
    configs.value = await storageApi.listObsConfigs()
  } finally {
    loading.value = false
  }
}

function openCreateDialog() {
  editingItem.value = null
  dialogTestResult.value = null
  Object.assign(form, {
    name: '',
    provider: '华为云 OBS',
    enabled: true,
    isPrimary: configs.value.length === 0,
    endpoint: 'obs.cn-north-4.myhuaweicloud.com',
    bucket: '',
    pathPrefix: 'gridflow/work-items',
    customDomain: '',
    acl: 'none' as HuaweiObsAcl,
    accessMode: 'public' as HuaweiObsAccessMode,
    accessKeyId: '',
    secretAccessKey: '',
    clearKeys: false,
    remark: ''
  })
  dialogVisible.value = true
}

function openEditDialog(row: StorageObsConfigItemDTO) {
  editingItem.value = row
  dialogTestResult.value = null
  Object.assign(form, {
    name: row.name,
    provider: row.provider || '华为云 OBS',
    enabled: row.enabled,
    isPrimary: row.isPrimary,
    endpoint: row.endpoint || 'obs.cn-north-4.myhuaweicloud.com',
    bucket: row.bucket,
    pathPrefix: row.pathPrefix || 'gridflow/work-items',
    customDomain: row.customDomain || '',
    acl: row.acl,
    accessMode: row.accessMode,
    accessKeyId: '',
    secretAccessKey: '',
    clearKeys: false,
    remark: row.remark || ''
  })
  dialogVisible.value = true
}

async function handleDialogTest() {
  dialogTestResult.value = null
  dialogTesting.value = true
  try {
    dialogTestResult.value = await storageApi.testObsConfig({
      configId: editingItem.value?.id,
      endpoint: form.endpoint.trim(),
      bucket: form.bucket.trim(),
      pathPrefix: form.pathPrefix.trim(),
      customDomain: form.customDomain.trim(),
      acl: form.acl,
      accessKeyId: form.accessKeyId.trim() || undefined,
      secretAccessKey: form.secretAccessKey.trim() || undefined
    })
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '连通测试请求失败，请检查参数配置'
    dialogTestResult.value = { ok: false, bucketReachable: false, writeVerified: false, message: msg }
  } finally {
    dialogTesting.value = false
  }
}

async function handleSave() {
  const name = form.name.trim()
  if (!name) {
    ElMessage.warning('请填写配置名称，便于在多套存储配置中区分')
    return
  }

  saving.value = true
  try {
    const payload = {
      name,
      provider: form.provider.trim() || '华为云 OBS',
      enabled: form.clearKeys ? false : form.enabled,
      isPrimary: editingItem.value?.isPrimary ? undefined : form.isPrimary,
      endpoint: form.endpoint.trim(),
      bucket: form.bucket.trim(),
      pathPrefix: form.pathPrefix.trim() || 'gridflow/work-items',
      customDomain: form.customDomain.trim(),
      acl: form.acl,
      accessMode: form.accessMode,
      accessKeyId: form.accessKeyId.trim() || undefined,
      secretAccessKey: form.secretAccessKey.trim() || undefined,
      clearKeys: form.clearKeys || undefined,
      remark: form.remark.trim() || null
    }

    if (editingItem.value) {
      await storageApi.updateObsConfigItem(editingItem.value.id, payload)
      ElMessage.success(`已更新存储配置「${name}」`)
    } else {
      await storageApi.createObsConfig(payload)
      ElMessage.success(`已新增存储配置「${name}」${form.isPrimary ? '并设为主配置' : ''}`)
    }
    dialogVisible.value = false
    await loadConfigs()
  } finally {
    saving.value = false
  }
}

async function handleRowTest(row: StorageObsConfigItemDTO) {
  if (testingRowId.value) return
  testingRowId.value = row.id
  try {
    const { result } = await storageApi.testObsConfigItem(row.id)
    if (result.ok) {
      ElMessage.success(result.message)
    } else {
      ElMessage.error(result.message)
    }
    await loadConfigs()
  } finally {
    testingRowId.value = null
  }
}

async function handleSetPrimary(row: StorageObsConfigItemDTO) {
  if (row.isPrimary || settingPrimaryId.value) return
  try {
    await ElMessageBox.confirm(
      `确定将「${row.name}」（Bucket：${row.bucket}）设为当前主配置吗？${
        row.enabled ? '' : '（该配置当前为停用状态，设为主配置将自动启用）'
      }切换后新上传的截图与文档附件将写入该存储桶，历史文件仍可按原配置正常访问。`,
      '切换对象存储主配置',
      {
        type: 'info',
        confirmButtonText: '设为主配置',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }

  settingPrimaryId.value = row.id
  try {
    await storageApi.setPrimaryObsConfig(row.id)
    ElMessage.success(`已将「${row.name}」设为当前主配置`)
    await loadConfigs()
  } finally {
    settingPrimaryId.value = null
  }
}

async function handleDelete(row: StorageObsConfigItemDTO) {
  const warnSuffix = row.isPrimary
    ? '这是最后一套存储配置，删除后全站截图与文档附件上传功能将暂停。'
    : row.accessMode === 'proxy'
      ? '若历史需求中有使用该存储桶上传的私有图片或文档附件，删除后将无法再通过代理读取。'
      : '删除后不会清理 OBS 桶中已上传的历史文件对象。'

  try {
    await ElMessageBox.confirm(`确定删除对象存储配置「${row.name}」吗？${warnSuffix}`, '删除存储配置', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  await storageApi.deleteObsConfigItem(row.id)
  ElMessage.success(`已删除存储配置「${row.name}」`)
  await loadConfigs()
}

async function handleCopy(text: string, label: string) {
  try {
    await copyText(text)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function formatTime(iso: string | null | undefined, fmt = 'MM-DD HH:mm') {
  if (!iso) return '—'
  return dayjs(iso).format(fmt)
}

onMounted(() => {
  void loadConfigs()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">对象存储 (OBS)</h1>
            <span class="pm-kicker">OBJECT STORAGE</span>
            <span
              class="pm-pill compact-pill"
              :style="
                primaryReady
                  ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                  : primaryConfig
                    ? { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
                    : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
              "
            >
              <span
                class="pm-pill-dot"
                :style="{
                  background: primaryReady ? '#16a34a' : primaryConfig ? '#d97706' : '#94a3b8'
                }"
              />
              {{
                primaryReady
                  ? `主配置生效中：${primaryConfig?.name}`
                  : primaryConfig
                    ? `主配置未就绪：${primaryConfig.name}`
                    : '尚未设置主配置'
              }}
            </span>
          </div>
          <p class="page-sub">
            支持保存多套华为云 OBS 对象存储配置并指定唯一主配置，新上传截图与文档附件写入主配置，历史文件按来源自动路由；AK/SK 经 AES-256-GCM 加密存库
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="Refresh" :loading="loading" @click="loadConfigs">
            刷新
          </el-button>
          <el-button size="small" type="primary" :icon="Plus" @click="openCreateDialog">
            新增存储配置
          </el-button>
        </div>
      </div>

      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('all') }"
          :aria-pressed="isQuickFilterActive('all')"
          @click="applyQuickFilter('all')"
        >
          <span class="sum-label">全部配置</span>
          <span class="sum-val font-mono-code text-slate-900">{{ stats.total }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('enabled') }"
          :aria-pressed="isQuickFilterActive('enabled')"
          @click="applyQuickFilter('enabled')"
        >
          <span class="sum-label">启用中</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ stats.enabled }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('disabled') }"
          :aria-pressed="isQuickFilterActive('disabled')"
          @click="applyQuickFilter('disabled')"
        >
          <span class="sum-label">已停用</span>
          <span class="sum-val font-mono-code text-slate-500">{{ stats.disabled }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('public') }"
          :aria-pressed="isQuickFilterActive('public')"
          @click="applyQuickFilter('public')"
        >
          <span class="sum-label">公开直链</span>
          <span class="sum-val font-mono-code text-blue-600">{{ stats.publicMode }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('proxy') }"
          :aria-pressed="isQuickFilterActive('proxy')"
          @click="applyQuickFilter('proxy')"
        >
          <span class="sum-label">私有代理</span>
          <span class="sum-val font-mono-code text-teal-700">{{ stats.proxyMode }}</span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">当前主存储桶</span>
          <span v-if="primaryConfig" class="text-xs font-semibold text-blue-700 font-mono-code">
            {{ primaryConfig.bucket || '未填 Bucket' }}
          </span>
          <span v-else class="text-xs text-amber-600 font-medium">未设置</span>
        </div>
      </div>
    </header>

    <div class="sys-body">
      <div class="filter-bar">
        <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" class="w-28">
          <el-option label="启用中" value="enabled" />
          <el-option label="已停用" value="disabled" />
        </el-select>

        <el-select v-model="filters.accessMode" size="small" clearable placeholder="访问策略" class="w-28">
          <el-option label="公开直链" value="public" />
          <el-option label="私有代理" value="proxy" />
        </el-select>

        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索配置名称 / Bucket / Endpoint / 域名..."
          class="w-72"
        />

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <span class="filter-count font-mono-code">
          显示 {{ filteredConfigs.length }} / 共 {{ configs.length }} 套配置
        </span>
      </div>

      <div class="table-card">
        <div v-if="loading && configs.length === 0" class="p-6">
          <el-skeleton :rows="6" animated />
        </div>

        <el-table
          v-else
          :data="filteredConfigs"
          size="small"
          height="100%"
          :class="{ 'is-dimmed': loading }"
          :row-class-name="getRowClassName"
        >
          <template #empty>
            <div class="py-12 text-center">
              <div class="text-sm font-medium text-slate-700">
                {{ hasActiveFilters ? '当前筛选条件下暂无匹配的对象存储配置' : '尚未添加对象存储配置' }}
              </div>
              <p class="text-xs text-slate-400 mt-1 mb-3">
                可保存多套 OBS 存储桶（如生产桶、备份桶、私有安全桶）并指定其中一套为主配置
              </p>
              <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                重置筛选条件
              </el-button>
              <el-button v-else size="small" type="primary" :icon="Plus" @click="openCreateDialog">
                新增第一套 OBS 配置
              </el-button>
            </div>
          </template>

          <el-table-column label="配置名称 / 备注" min-width="220">
            <template #default="{ row }">
              <div class="cell-stack">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="cfg-name">{{ row.name }}</span>
                  <span v-if="row.isPrimary" class="primary-badge">
                    <el-icon :size="11"><StarFilled /></el-icon>
                    <span>主配置</span>
                  </span>
                </div>
                <span class="cell-sub truncate" :title="row.remark || row.provider">
                  {{ row.provider }}<template v-if="row.remark"> · {{ row.remark }}</template>
                </span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="存储桶 / 区域 Endpoint" min-width="250">
            <template #default="{ row }">
              <div class="cell-stack">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="font-mono-code text-[12.5px] font-semibold text-slate-800">
                    {{ row.bucket || '未填写 Bucket' }}
                  </span>
                  <span class="prefix-tag font-mono-code">{{ row.pathPrefix }}</span>
                </div>
                <button
                  v-if="row.endpoint"
                  type="button"
                  class="copy-mono-btn font-mono-code"
                  title="点击复制 Endpoint"
                  @click="handleCopy(row.endpoint, 'Endpoint')"
                >
                  <span class="truncate">{{ row.endpoint }}</span>
                  <el-icon :size="11" class="opacity-65 shrink-0"><CopyDocument /></el-icon>
                </button>
                <span v-else class="text-[11px] text-amber-600">未填写 Endpoint</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="访问策略" width="176">
            <template #default="{ row }">
              <div class="cell-stack">
                <div>
                  <span
                    class="pm-pill compact-pill"
                    :style="
                      row.accessMode === 'proxy'
                        ? { color: '#0f766e', backgroundColor: '#f0fdfa', borderColor: '#99f6e4' }
                        : { color: '#1d4ed8', backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }
                    "
                  >
                    {{ row.accessMode === 'proxy' ? '私有桶代理' : '公开直链' }}
                  </span>
                </div>
                <span
                  v-if="row.accessMode === 'public' && row.customDomain"
                  class="font-mono-code text-[11px] text-slate-500 truncate"
                  :title="row.customDomain"
                >
                  {{ row.customDomain }}
                </span>
                <span v-else class="text-[11px] text-slate-400">
                  {{ row.accessMode === 'proxy' ? '服务端签名中转' : '默认桶域名' }}
                </span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="AK / SK 凭证" width="160">
            <template #default="{ row }">
              <div v-if="row.hasAccessKey" class="cell-stack">
                <span class="sec-inline">
                  <el-icon :size="11"><Lock /></el-icon>
                  <span>已加密托管</span>
                </span>
                <span class="font-mono-code text-[11px] text-slate-500">
                  {{ row.accessKeyIdMask || '****' }}
                </span>
              </div>
              <span
                v-else
                class="pm-pill compact-pill"
                style="color: #b45309; background: #fffbeb; border-color: #fde68a"
              >
                未配置密钥
              </span>
            </template>
          </el-table-column>

          <el-table-column label="最近测试" width="142">
            <template #default="{ row }">
              <div v-if="row.lastTestAt" class="cell-stack">
                <el-tooltip
                  :content="row.lastTestMessage || ''"
                  :disabled="!row.lastTestMessage"
                  placement="top"
                >
                  <span
                    class="pm-pill compact-pill w-fit"
                    :style="
                      row.lastTestOk
                        ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                        : { color: '#b91c1c', backgroundColor: '#fef2f2', borderColor: '#fecaca' }
                    "
                  >
                    <span
                      class="pm-pill-dot"
                      :style="{ background: row.lastTestOk ? '#16a34a' : '#dc2626' }"
                    />
                    {{ row.lastTestOk ? '连通正常' : '测试失败' }}
                  </span>
                </el-tooltip>
                <span class="font-mono-code text-[11px] text-slate-400">
                  {{ formatTime(row.lastTestAt) }}
                </span>
              </div>
              <span v-else class="text-xs text-slate-400">尚未测试</span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <span
                class="pm-pill compact-pill"
                :style="
                  row.enabled
                    ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                    : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                "
              >
                <span
                  class="pm-pill-dot"
                  :style="{ background: row.enabled ? '#16a34a' : '#94a3b8' }"
                />
                {{ row.enabled ? '启用中' : '已停用' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="268" fixed="right">
            <template #default="{ row }">
              <div class="action-group">
                <el-tooltip
                  :disabled="isRowComplete(row)"
                  content="请先编辑补齐 Endpoint、Bucket 与 AK/SK 后再测试"
                  placement="top"
                >
                  <span>
                    <el-button
                      size="small"
                      link
                      type="primary"
                      :loading="testingRowId === row.id"
                      :disabled="!isRowComplete(row)"
                      @click="handleRowTest(row)"
                    >
                      测试
                    </el-button>
                  </span>
                </el-tooltip>

                <template v-if="!row.isPrimary">
                  <el-tooltip
                    :disabled="isRowComplete(row)"
                    content="请先完善 Endpoint、Bucket 与 AK/SK 后再设为主配置"
                    placement="top"
                  >
                    <span>
                      <el-button
                        size="small"
                        link
                        type="primary"
                        :loading="settingPrimaryId === row.id"
                        :disabled="!isRowComplete(row)"
                        @click="handleSetPrimary(row)"
                      >
                        设为主配置
                      </el-button>
                    </span>
                  </el-tooltip>
                </template>
                <span v-else class="active-primary-text">当前主配置</span>

                <el-button size="small" link type="primary" @click="openEditDialog(row)">编辑</el-button>

                <el-tooltip
                  v-if="row.isPrimary && configs.length > 1"
                  content="当前为主配置，请先将其他配置设为主配置后再删除"
                  placement="top"
                >
                  <span>
                    <el-button size="small" link type="danger" disabled>删除</el-button>
                  </span>
                </el-tooltip>
                <el-button v-else size="small" link type="danger" @click="handleDelete(row)">
                  删除
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- Add / Edit OBS Config Drawer -->
    <AppDrawer
      v-model="dialogVisible"
      :title="editingItem ? `编辑对象存储配置 · ${editingItem.name}` : '新增对象存储配置'"
      size="md"
      mode="form"
    >
      <el-form label-position="top" class="obs-config-form">
        <!-- Basic identity -->
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-x-4">
          <el-form-item label="配置名称" required class="sm:col-span-6">
            <el-input
              v-model="form.name"
              maxlength="100"
              placeholder="例如：北京四生产主桶、上海私有安全桶"
            />
          </el-form-item>

          <el-form-item label="存储提供商" class="sm:col-span-3">
            <el-input v-model="form.provider" maxlength="32" placeholder="华为云 OBS" />
          </el-form-item>

          <el-form-item label="启用状态" class="sm:col-span-3">
            <div class="h-8 flex items-center">
              <el-switch
                v-model="form.enabled"
                :disabled="form.clearKeys"
                active-text="启用"
                inactive-text="停用"
              />
            </div>
          </el-form-item>
        </div>

        <div class="form-section-title">存储桶连接参数</div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
          <el-form-item label="区域 Endpoint（接入域名）" required>
            <el-select
              v-model="form.endpoint"
              filterable
              allow-create
              default-first-option
              class="w-full"
              placeholder="选择或输入 obs.cn-north-4.myhuaweicloud.com"
            >
              <el-option
                v-for="ep in HUAWEI_OBS_ENDPOINTS"
                :key="ep.value"
                :label="`${ep.label} · ${ep.value}`"
                :value="ep.value"
              />
            </el-select>
          </el-form-item>

          <el-form-item label="Bucket 桶名称" required>
            <el-input
              v-model="form.bucket"
              class="font-mono-code"
              placeholder="例如：gridflow-assets"
            />
          </el-form-item>

          <el-form-item label="存储目录前缀" class="sm:col-span-2">
            <el-input
              v-model="form.pathPrefix"
              class="font-mono-code"
              placeholder="gridflow/work-items"
            />
          </el-form-item>
        </div>

        <div class="form-section-title flex items-center justify-between">
          <span>访问凭证（AES-256-GCM 加密托管）</span>
          <span v-if="editingItem?.hasAccessKey && !form.clearKeys" class="font-mono-code text-[11px] font-normal text-emerald-700">
            已存 AK {{ editingItem.accessKeyIdMask }} · 留空保持不变
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
          <el-form-item label="华为云 Access Key ID (AK)" :required="form.enabled || form.isPrimary">
            <el-input
              v-model="form.accessKeyId"
              class="font-mono-code"
              autocomplete="off"
              :disabled="form.clearKeys"
              :placeholder="
                editingItem?.accessKeyIdMask
                  ? `已保存（${editingItem.accessKeyIdMask}），留空不变`
                  : '建议使用最小权限 IAM 子账号 AK'
              "
            />
          </el-form-item>

          <el-form-item label="华为云 Secret Access Key (SK)" :required="form.enabled || form.isPrimary">
            <el-input
              v-model="form.secretAccessKey"
              type="password"
              show-password
              autocomplete="new-password"
              :disabled="form.clearKeys"
              :placeholder="
                editingItem?.hasAccessKey ? '已加密保存，留空保持不变' : '请输入华为云 SK'
              "
            />
          </el-form-item>
        </div>

        <div v-if="editingItem?.hasAccessKey" class="mb-3 -mt-1">
          <el-checkbox v-model="form.clearKeys" size="small">
            <span class="text-red-700">清空已保存的 AK/SK 凭证并停用该配置</span>
          </el-checkbox>
        </div>

        <div class="form-section-title">图片访问策略</div>

        <div class="mode-picker mb-3">
          <button
            type="button"
            class="mode-option"
            :class="{ 'is-selected': form.accessMode === 'public' }"
            @click="form.accessMode = 'public'"
          >
            <div class="mode-title">
              <span>公开直链访问</span>
              <span class="mode-tag">推荐 · CDN</span>
            </div>
            <span class="mode-desc">公共读桶或 CDN 域名，浏览器直连加载</span>
          </button>

          <button
            type="button"
            class="mode-option"
            :class="{ 'is-selected': form.accessMode === 'proxy' }"
            @click="form.accessMode = 'proxy'"
          >
            <div class="mode-title">
              <span>私有桶代理访问</span>
              <span class="mode-tag is-sec">高安全</span>
            </div>
            <span class="mode-desc">桶保持私有，经服务端实时签名中转</span>
          </button>
        </div>

        <div v-if="form.accessMode === 'public'" class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
          <el-form-item label="自定义访问域名 / CDN（可选）">
            <el-input
              v-model="form.customDomain"
              class="font-mono-code"
              placeholder="留空默认 https://{bucket}.{endpoint}"
            />
          </el-form-item>

          <el-form-item label="上传对象 ACL">
            <el-select v-model="form.acl" class="w-full">
              <el-option label="继承桶默认权限（推荐）" value="none" />
              <el-option label="上传时附加 public-read" value="public-read" />
            </el-select>
          </el-form-item>
        </div>

        <div class="url-preview-strip mb-4">
          <span class="text-[11px] text-slate-400 shrink-0">示例访问地址</span>
          <code class="font-mono-code text-[11.5px] text-blue-700 url-preview-val">{{ previewUrl }}</code>
        </div>

        <el-form-item label="备注（可选）">
          <el-input
            v-model="form.remark"
            maxlength="500"
            placeholder="例如：用于生产环境截图存储，归属华北主账号"
          />
        </el-form-item>

        <div class="primary-switch-row">
          <div class="min-w-0">
            <div class="text-[13px] font-semibold text-slate-800">设为当前主配置</div>
            <div class="text-[11.5px] text-slate-500 mt-0.5">
              <template v-if="!editingItem && configs.length === 0">
                首个完整配置保存后将自动设为系统主配置。
              </template>
              <template v-else-if="editingItem?.isPrimary">
                当前已为主配置；如需更换，请在列表中将其他配置设为「主配置」。
              </template>
              <template v-else>
                开启后将切换为当前主存储桶，新上传的截图与图片将写入该配置。
              </template>
            </div>
          </div>
          <el-switch
            v-model="form.isPrimary"
            class="shrink-0"
            :disabled="Boolean(editingItem?.isPrimary) || form.clearKeys"
          />
        </div>

        <!-- In-dialog diagnostic result -->
        <div
          v-if="dialogTestResult"
          class="diag-banner mt-4"
          :class="dialogTestResult.ok ? 'is-ok' : 'is-fail'"
        >
          <el-icon :size="16" class="mt-0.5 shrink-0">
            <CircleCheck v-if="dialogTestResult.ok" />
            <CircleClose v-else />
          </el-icon>
          <div class="min-w-0">
            <div class="flex items-center gap-3 flex-wrap mb-1">
              <span class="diag-check" :class="dialogTestResult.bucketReachable ? 'is-pass' : 'is-err'">
                <el-icon :size="11"><Check /></el-icon>
                Bucket 连通性：{{ dialogTestResult.bucketReachable ? '通过' : '失败' }}
              </span>
              <span class="diag-check" :class="dialogTestResult.writeVerified ? 'is-pass' : 'is-err'">
                <el-icon :size="11"><Check /></el-icon>
                写入与清理权限：{{ dialogTestResult.writeVerified ? '通过' : '失败' }}
              </span>
            </div>
            <div>{{ dialogTestResult.message }}</div>
          </div>
        </div>
      </el-form>

      <template #footer>
        <div class="dialog-foot">
          <el-button
            :icon="Connection"
            :loading="dialogTesting"
            :disabled="form.clearKeys"
            @click="handleDialogTest"
          >
            测试连通与写入
          </el-button>
          <div class="flex items-center gap-2 ml-auto">
            <el-button @click="dialogVisible = false">取消</el-button>
            <el-button type="primary" :loading="saving" @click="handleSave">
              {{ editingItem ? '保存更改' : '创建配置' }}
            </el-button>
          </div>
        </div>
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
  align-items: center;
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
  flex-wrap: wrap;
}

.header-actions :deep(.el-button + .el-button) {
  margin-left: 0;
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

.table-card :deep(.is-primary-row > td) {
  background: oklch(0.985 0.012 255);
}

.table-card :deep(.is-primary-row:hover > td) {
  background: oklch(0.972 0.018 255) !important;
}

.table-card :deep(.is-disabled-row) {
  opacity: 0.72;
}

.is-dimmed {
  opacity: 0.58;
  transition: opacity 150ms var(--ease-out-expo);
}

.cell-stack {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 2px 0;
  min-width: 0;
}

.cfg-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.primary-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  color: #1d4ed8;
  background: #dbeafe;
  border: 1px solid #93c5fd;
  line-height: 16px;
}

.cell-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.prefix-tag {
  font-size: 10.5px;
  color: var(--text-secondary);
  background: oklch(0.96 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 0 5px;
  line-height: 17px;
}

.copy-mono-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
  max-width: 100%;
  transition: color 120ms var(--ease-out-expo);
}

.copy-mono-btn:hover {
  color: var(--brand-primary);
}

.sec-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: #15803d;
}

.action-group {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
}

.action-group :deep(.el-button.is-link) {
  padding-inline: 0;
  border-inline-width: 0;
}

.action-group :deep(.el-button + .el-button) {
  margin-left: 0;
}

.active-primary-text {
  font-size: 12px;
  font-weight: 600;
  color: #15803d;
}

/* Dialog layout */
.form-section-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  padding-top: 12px;
  margin: 4px 0 12px;
  border-top: 1px dashed var(--border-default);
}

.mode-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 560px) {
  .mode-picker {
    grid-template-columns: 1fr;
  }
}

.mode-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 140ms var(--ease-out-expo), background-color 140ms var(--ease-out-expo);
}

.mode-option:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.mode-option.is-selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.mode-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.mode-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 6px;
  border-radius: 4px;
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
  line-height: 17px;
}

.mode-tag.is-sec {
  background: #f0fdf4;
  color: #15803d;
  border-color: #bbf7d0;
}

.mode-desc {
  font-size: 11.5px;
  color: var(--text-muted);
}

.url-preview-strip {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
}

.url-preview-val {
  overflow-wrap: anywhere;
  line-height: 1.45;
}

.primary-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border-radius: 10px;
  background: oklch(0.978 0.008 255);
  border: 1px solid var(--border-subtle);
}

.diag-banner {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 12px;
  line-height: 1.5;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.diag-banner.is-ok {
  background: #f0fdf4;
  border-color: #bbf7d0;
  color: #166534;
}

.diag-banner.is-fail {
  background: #fef2f2;
  border-color: #fecaca;
  color: #991b1b;
}

.diag-check {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-weight: 600;
  font-size: 11.5px;
}

.diag-check.is-pass {
  color: #15803d;
}

.diag-check.is-err {
  color: #b91c1c;
}

.dialog-foot {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.obs-config-form :deep(.el-form-item) {
  margin-bottom: 12px;
}
</style>
