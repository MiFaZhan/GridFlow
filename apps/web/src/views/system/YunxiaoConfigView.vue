<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  CopyDocument,
  FolderOpened,
  Key,
  Plus,
  Promotion,
  Refresh,
  Search,
  StarFilled,
  TopRight,
  User
} from '@element-plus/icons-vue'
import type {
  UserDTO,
  YunxiaoEnterpriseConfigDTO,
  YunxiaoEnterpriseConfigItemDTO
} from '@proj-manager/shared'
import { userApi, yunxiaoApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const PUBLIC_ENDPOINT = 'https://openapi-rdc.aliyuncs.com'

const configs = ref<YunxiaoEnterpriseConfigItemDTO[]>([])
const loading = ref(false)
const settingPrimaryId = ref<number | null>(null)
const keyword = ref('')

// Create / Edit Dialog
const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
const editingWasPrimary = ref(false)
const saving = ref(false)
const form = reactive({
  name: '',
  apiBaseUrl: PUBLIC_ENDPOINT,
  defaultOrgId: '',
  defaultOrgName: '',
  isPrimary: false,
  remark: ''
})

// Team Binding Drawer
const bindingDrawerVisible = ref(false)
const users = ref<UserDTO[]>([])
const loadingUsers = ref(false)
const memberFilter = ref<'all' | 'unbound' | 'bound'>('all')
const drawerOrgFilter = ref<string>('')

const bindDialogVisible = ref(false)
const bindingTargetUser = ref<UserDTO | null>(null)

const primaryConfig = computed(() => configs.value.find((c) => c.isPrimary) ?? null)

const primaryEnterpriseDTO = computed<YunxiaoEnterpriseConfigDTO>(() => ({
  apiBaseUrl: primaryConfig.value?.apiBaseUrl || PUBLIC_ENDPOINT,
  defaultOrgId: primaryConfig.value?.defaultOrgId || '',
  defaultOrgName: primaryConfig.value?.defaultOrgName || ''
}))

const filteredConfigs = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return configs.value
  return configs.value.filter((c) => {
    const hay = [c.name, c.defaultOrgId, c.defaultOrgName, c.apiBaseUrl, c.remark || '']
      .join(' ')
      .toLowerCase()
    return hay.includes(kw)
  })
})

const activeUsers = computed(() => users.value.filter((u) => u.isActive))
const boundActiveUsers = computed(() => activeUsers.value.filter((u) => Boolean(u.yunxiaoBinding)))
const unboundActiveUsers = computed(() => activeUsers.value.filter((u) => !u.yunxiaoBinding))
const bindingPercent = computed(() => {
  if (activeUsers.value.length === 0) return 0
  return Math.round((boundActiveUsers.value.length / activeUsers.value.length) * 100)
})

const drawerMembers = computed(() => {
  let list =
    memberFilter.value === 'bound'
      ? boundActiveUsers.value
      : memberFilter.value === 'unbound'
        ? unboundActiveUsers.value
        : [...unboundActiveUsers.value, ...boundActiveUsers.value]
  if (drawerOrgFilter.value) {
    list = list.filter((u) => u.yunxiaoBinding?.orgId === drawerOrgFilter.value)
  }
  return list
})

async function loadConfigs() {
  loading.value = true
  try {
    configs.value = await yunxiaoApi.listConfigs()
  } finally {
    loading.value = false
  }
}

async function loadUsers() {
  loadingUsers.value = true
  try {
    users.value = await userApi.list(true)
  } finally {
    loadingUsers.value = false
  }
}

async function handleRefresh() {
  await Promise.all([loadConfigs(), loadUsers()])
}

function getRowClassName({ row }: { row: YunxiaoEnterpriseConfigItemDTO }) {
  return row.isPrimary ? 'is-primary-row' : ''
}

function openCreateDialog() {
  editingId.value = null
  editingWasPrimary.value = false
  Object.assign(form, {
    name: '',
    apiBaseUrl: PUBLIC_ENDPOINT,
    defaultOrgId: '',
    defaultOrgName: '',
    isPrimary: configs.value.length === 0,
    remark: ''
  })
  dialogVisible.value = true
}

function openEditDialog(row: YunxiaoEnterpriseConfigItemDTO) {
  editingId.value = row.id
  editingWasPrimary.value = row.isPrimary
  Object.assign(form, {
    name: row.name,
    apiBaseUrl: row.apiBaseUrl,
    defaultOrgId: row.defaultOrgId,
    defaultOrgName: row.defaultOrgName || '',
    isPrimary: row.isPrimary,
    remark: row.remark || ''
  })
  dialogVisible.value = true
}

async function handleSave() {
  const name = form.name.trim()
  const defaultOrgId = form.defaultOrgId.trim()
  const apiBaseUrl = form.apiBaseUrl.trim().replace(/\/+$/, '')
  const defaultOrgName = form.defaultOrgName.trim()
  const remark = form.remark.trim()

  if (!name) {
    ElMessage.warning('请填写配置名称，便于在多套配置中区分')
    return
  }
  if (!defaultOrgId || defaultOrgId.length < 4) {
    ElMessage.warning('请填写完整的云效组织 ID')
    return
  }
  if (!apiBaseUrl || !/^https?:\/\/[^/\s]+/i.test(apiBaseUrl)) {
    ElMessage.warning('请填写有效的 OpenAPI 接入点域名（需以 https:// 或 http:// 开头）')
    return
  }

  saving.value = true
  try {
    if (editingId.value) {
      await yunxiaoApi.updateConfigItem(editingId.value, {
        name,
        apiBaseUrl,
        defaultOrgId,
        defaultOrgName,
        isPrimary: editingWasPrimary.value ? undefined : form.isPrimary,
        remark: remark || null
      })
      ElMessage.success(`已更新配置「${name}」`)
    } else {
      await yunxiaoApi.createConfig({
        name,
        apiBaseUrl,
        defaultOrgId,
        defaultOrgName,
        isPrimary: form.isPrimary,
        remark: remark || null
      })
      ElMessage.success(`已新增配置「${name}」${form.isPrimary ? '并设为主配置' : ''}`)
    }
    dialogVisible.value = false
    await loadConfigs()
  } finally {
    saving.value = false
  }
}

async function handleSetPrimary(row: YunxiaoEnterpriseConfigItemDTO) {
  if (row.isPrimary || settingPrimaryId.value) return
  try {
    await ElMessageBox.confirm(
      `确定将「${row.name}」（组织 ID：${row.defaultOrgId}）设为当前生效的主配置吗？切换后代码管理、服务部署及成员新绑定 PAT 将使用该配置的 OpenAPI 接入点与默认组织。`,
      '切换云效主配置',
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
    await yunxiaoApi.setPrimaryConfig(row.id)
    ElMessage.success(`已将「${row.name}」设为当前主配置`)
    await loadConfigs()
  } finally {
    settingPrimaryId.value = null
  }
}

async function handleDelete(row: YunxiaoEnterpriseConfigItemDTO) {
  const warnSuffix = row.isPrimary
    ? '这是最后一套配置，删除后系统将回退到环境变量默认配置。'
    : '删除后不影响已在云效侧生成的令牌。'
  try {
    await ElMessageBox.confirm(`确定删除云效企业配置「${row.name}」吗？${warnSuffix}`, '删除配置', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  await yunxiaoApi.deleteConfigItem(row.id)
  ElMessage.success(`已删除配置「${row.name}」`)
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

function openBindingDrawer(orgId = '') {
  drawerOrgFilter.value = orgId
  memberFilter.value = orgId ? 'bound' : 'all'
  bindingDrawerVisible.value = true
}

function openMemberBind(u: UserDTO) {
  bindingTargetUser.value = u
  bindDialogVisible.value = true
}

async function handleMemberBound() {
  await Promise.all([auth.fetchMe(), loadConfigs(), loadUsers(), workspace.refreshUsers()])
}

function formatTime(iso: string) {
  return dayjs(iso).format('YYYY-MM-DD HH:mm')
}

onMounted(() => {
  void handleRefresh()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">云效企业配置</h1>
            <span class="pm-kicker">YUNXIAO CONFIGS</span>
            <span
              class="pm-pill compact-pill"
              :style="
                primaryConfig
                  ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                  : { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
              "
            >
              <span
                class="pm-pill-dot"
                :style="{ background: primaryConfig ? '#16a34a' : '#d97706' }"
              />
              {{ primaryConfig ? `主配置：${primaryConfig.name}` : '尚未设置主配置' }}
            </span>
          </div>
          <p class="page-sub">
            支持保存多套阿里云效企业组织与 OpenAPI 接入配置，并指定唯一主配置支撑「代码管理（Codeup）」与「服务部署（Flow）」
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="User" @click="openBindingDrawer()">
            团队绑定 ({{ boundActiveUsers.length }}/{{ activeUsers.length }})
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="loading" @click="handleRefresh">
            刷新
          </el-button>
          <el-button size="small" type="primary" :icon="Plus" @click="openCreateDialog">
            新增配置
          </el-button>
        </div>
      </div>

      <div class="summary-strip">
        <div class="sum-chip">
          <span class="sum-label">已保存配置</span>
          <span class="sum-val font-mono-code text-slate-900">{{ configs.length }}</span>
          <span class="sum-unit">套</span>
        </div>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">当前主配置组织</span>
          <span v-if="primaryConfig" class="text-xs font-semibold text-blue-700">
            {{ primaryConfig.defaultOrgName || primaryConfig.name }}
            <span class="font-mono-code font-normal text-slate-400 ml-1">{{ primaryConfig.defaultOrgId }}</span>
          </span>
          <span v-else class="text-xs text-amber-600 font-medium">未设置（请新增或指定主配置）</span>
        </div>

        <div class="sum-sep" />

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          title="点击查看在职成员云效 PAT 绑定明细"
          @click="openBindingDrawer()"
        >
          <span class="sum-label">团队 PAT 覆盖</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ bindingPercent }}%</span>
          <span class="sum-unit font-mono-code">({{ boundActiveUsers.length }}/{{ activeUsers.length }})</span>
        </button>

        <div class="ml-auto flex items-center gap-1.5">
          <el-button size="small" link type="primary" :icon="FolderOpened" @click="router.push('/code-repos')">
            代码管理
          </el-button>
          <el-button size="small" link type="primary" :icon="Promotion" @click="router.push('/deployments')">
            服务部署
          </el-button>
        </div>
      </div>
    </header>

    <div class="sys-body">
      <div class="filter-bar">
        <el-input
          v-model="keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索配置名称 / 组织 ID / 接入域名..."
          class="w-72"
        />
        <el-button v-if="keyword.trim()" size="small" link type="primary" @click="keyword = ''">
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
                {{ keyword.trim() ? '当前搜索条件下暂无匹配的云效企业配置' : '尚未添加云效企业配置' }}
              </div>
              <p class="text-xs text-slate-400 mt-1 mb-3">
                可保存多套企业组织或环境配置，并将其中一套设为主配置生效
              </p>
              <el-button v-if="keyword.trim()" size="small" link type="primary" @click="keyword = ''">
                重置搜索条件
              </el-button>
              <el-button v-else size="small" type="primary" :icon="Plus" @click="openCreateDialog">
                新增第一套云效配置
              </el-button>
            </div>
          </template>

          <el-table-column label="配置名称 / 备注" min-width="200">
            <template #default="{ row }">
              <div class="cell-stack">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="cfg-name">{{ row.name }}</span>
                  <span v-if="row.isPrimary" class="primary-badge">
                    <el-icon :size="11"><StarFilled /></el-icon>
                    <span>主配置</span>
                  </span>
                </div>
                <span v-if="row.remark" class="cell-sub truncate" :title="row.remark">
                  {{ row.remark }}
                </span>
                <span v-else class="cell-sub-muted">无备注</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="企业组织" min-width="220">
            <template #default="{ row }">
              <div class="cell-stack">
                <span class="text-[13px] font-medium text-slate-800">
                  {{ row.defaultOrgName || '未填写组织名称' }}
                </span>
                <button
                  type="button"
                  class="copy-mono-btn font-mono-code"
                  title="点击复制组织 ID"
                  @click="handleCopy(row.defaultOrgId, '组织 ID')"
                >
                  <span>{{ row.defaultOrgId }}</span>
                  <el-icon :size="11" class="opacity-65"><CopyDocument /></el-icon>
                </button>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="OpenAPI 接入点" min-width="220">
            <template #default="{ row }">
              <div class="cell-stack">
                <span class="font-mono-code text-xs text-slate-700 truncate" :title="row.apiBaseUrl">
                  {{ row.apiBaseUrl }}
                </span>
                <div>
                  <span
                    class="pm-pill compact-pill"
                    :style="
                      row.apiBaseUrl === PUBLIC_ENDPOINT
                        ? { color: '#1d4ed8', backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }
                        : { color: '#6d28d9', backgroundColor: '#f5f3ff', borderColor: '#ddd6fe' }
                    "
                  >
                    {{ row.apiBaseUrl === PUBLIC_ENDPOINT ? '公有云中心版' : '专属接入网关' }}
                  </span>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="绑定成员" width="110" align="center">
            <template #default="{ row }">
              <button
                v-if="row.boundUserCount > 0"
                type="button"
                class="count-link font-mono-code"
                title="点击查看绑定到该组织的在职成员"
                @click="openBindingDrawer(row.defaultOrgId)"
              >
                <span>{{ row.boundUserCount }} 人</span>
                <el-icon :size="11"><TopRight /></el-icon>
              </button>
              <span v-else class="font-mono-code text-xs text-slate-300">0</span>
            </template>
          </el-table-column>

          <el-table-column label="更新时间" width="156">
            <template #default="{ row }">
              <span class="font-mono-code text-xs text-slate-500">{{ formatTime(row.updatedAt) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="224" fixed="right">
            <template #default="{ row }">
              <div class="action-group">
                <el-button
                  v-if="!row.isPrimary"
                  size="small"
                  link
                  type="primary"
                  :loading="settingPrimaryId === row.id"
                  @click="handleSetPrimary(row)"
                >
                  设为主配置
                </el-button>
                <span v-else class="active-primary-text">当前生效</span>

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

    <!-- Add / Edit Drawer -->
    <AppDrawer
      v-model="dialogVisible"
      :title="editingId ? '编辑云效企业配置' : '新增云效企业配置'"
      size="sm"
      mode="form"
    >
      <el-form label-position="top">
        <el-form-item label="配置名称" required>
          <el-input
            v-model="form.name"
            maxlength="100"
            placeholder="例如：集团生产主组织、子公司交付组织"
          />
        </el-form-item>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
          <el-form-item label="云效组织 ID（Organization ID）" required>
            <el-input
              v-model="form.defaultOrgId"
              class="font-mono-code"
              maxlength="64"
              placeholder="例如：65a1b2c3d4e5f67890123456"
            />
          </el-form-item>

          <el-form-item label="组织显示名称（可选）">
            <el-input
              v-model="form.defaultOrgName"
              maxlength="128"
              placeholder="例如：GridFlow 研发中心"
            />
          </el-form-item>
        </div>

        <el-form-item label="云效 OpenAPI 接入点域名（Endpoint）" required>
          <el-input
            v-model="form.apiBaseUrl"
            class="font-mono-code"
            placeholder="https://openapi-rdc.aliyuncs.com"
          />
          <div class="preset-row">
            <span class="text-[11px] text-slate-400">快捷填入：</span>
            <button
              type="button"
              class="preset-chip font-mono-code"
              :class="{ 'is-active': form.apiBaseUrl.trim() === PUBLIC_ENDPOINT }"
              @click="form.apiBaseUrl = PUBLIC_ENDPOINT"
            >
              公有云中心版 · openapi-rdc.aliyuncs.com
            </button>
          </div>
        </el-form-item>

        <el-form-item label="备注（可选）">
          <el-input
            v-model="form.remark"
            type="textarea"
            :rows="2"
            maxlength="500"
            placeholder="可记录适用团队、主体归属或切换注意事项"
          />
        </el-form-item>

        <div class="primary-switch-row">
          <div class="min-w-0">
            <div class="text-[13px] font-semibold text-slate-800">设为当前主配置</div>
            <div class="text-[11.5px] text-slate-500 mt-0.5">
              <template v-if="!editingId && configs.length === 0">
                这是第一套配置，保存后将自动设为系统主配置。
              </template>
              <template v-else-if="editingWasPrimary">
                当前已为主配置；如需更换，请在列表中将其他配置设为「主配置」。
              </template>
              <template v-else>
                开启后将替换现有主配置，立即用于代码管理、服务部署及成员默认组织预填。
              </template>
            </div>
          </div>
          <el-switch
            v-model="form.isPrimary"
            class="shrink-0"
            :disabled="editingWasPrimary || (!editingId && configs.length === 0)"
          />
        </div>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">
          {{ editingId ? '保存更改' : '创建配置' }}
        </el-button>
      </template>
    </AppDrawer>

    <!-- Team Binding Coverage Drawer -->
    <AppDrawer
      v-model="bindingDrawerVisible"
      title="团队成员云效 PAT 绑定概览"
      size="sm"
    >
      <div class="drawer-body">
        <div class="coverage-box">
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-xs text-slate-500">在职启用成员绑定覆盖率</span>
            <span class="font-mono-code text-lg font-bold text-blue-600">{{ bindingPercent }}%</span>
          </div>
          <div class="coverage-bar mt-2">
            <div class="coverage-bar-fill" :style="{ width: `${bindingPercent}%` }" />
          </div>
          <div class="flex items-center justify-between text-xs text-slate-500 mt-2">
            <span>
              已绑定 <strong class="font-mono-code text-emerald-700">{{ boundActiveUsers.length }}</strong> /
              <strong class="font-mono-code text-slate-700">{{ activeUsers.length }}</strong> 人
            </span>
            <span v-if="unboundActiveUsers.length > 0" class="text-amber-600">
              {{ unboundActiveUsers.length }} 人待绑定
            </span>
            <span v-else-if="activeUsers.length > 0" class="text-emerald-700">全员已接入</span>
          </div>
        </div>

        <div v-if="drawerOrgFilter" class="org-filter-bar">
          <span class="text-xs text-slate-600">
            按组织筛选：<code class="font-mono-code text-blue-700">{{ drawerOrgFilter }}</code>
          </span>
          <el-button size="small" link type="primary" @click="drawerOrgFilter = ''">
            查看全部成员
          </el-button>
        </div>

        <div v-else class="member-tabs">
          <button
            type="button"
            class="m-tab"
            :class="{ 'is-active': memberFilter === 'all' }"
            @click="memberFilter = 'all'"
          >
            全部 ({{ activeUsers.length }})
          </button>
          <button
            type="button"
            class="m-tab"
            :class="{ 'is-active': memberFilter === 'unbound' }"
            @click="memberFilter = 'unbound'"
          >
            待绑定 ({{ unboundActiveUsers.length }})
          </button>
          <button
            type="button"
            class="m-tab"
            :class="{ 'is-active': memberFilter === 'bound' }"
            @click="memberFilter = 'bound'"
          >
            已绑定 ({{ boundActiveUsers.length }})
          </button>
        </div>

        <div v-if="loadingUsers && users.length === 0" class="py-4">
          <el-skeleton :rows="5" animated />
        </div>

        <div v-else-if="drawerMembers.length === 0" class="py-10 text-center text-xs text-slate-400">
          当前筛选下暂无成员
        </div>

        <div v-else class="drawer-member-list">
          <div v-for="u in drawerMembers" :key="u.id" class="member-row">
            <div class="member-row-left">
              <span class="mini-avatar">{{ (u.realName || 'U').slice(0, 1) }}</span>
              <div class="min-w-0">
                <div class="member-row-name">{{ u.realName }}</div>
                <div class="member-row-sub font-mono-code">
                  <template v-if="u.yunxiaoBinding">
                    {{ u.yunxiaoBinding.yunxiaoName || u.yunxiaoBinding.yunxiaoUsername || '已验证' }} ·
                    {{ u.yunxiaoBinding.orgId }}
                  </template>
                  <template v-else>{{ u.username }} · 未绑定 PAT</template>
                </div>
              </div>
            </div>
            <el-button
              size="small"
              link
              :type="u.yunxiaoBinding ? 'info' : 'primary'"
              :icon="Key"
              @click="openMemberBind(u)"
            >
              {{ u.yunxiaoBinding ? '改绑' : '绑定' }}
            </el-button>
          </div>
        </div>
      </div>
    </AppDrawer>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :target-user="bindingTargetUser"
      :existing-binding="bindingTargetUser?.yunxiaoBinding"
      :enterprise-config="primaryEnterpriseDTO"
      @saved="handleMemberBound"
    />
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

.table-card :deep(.is-primary-row > td) {
  background: oklch(0.985 0.012 255);
}

.table-card :deep(.is-primary-row:hover > td) {
  background: oklch(0.972 0.018 255) !important;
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
  color: var(--text-secondary);
}

.cell-sub-muted {
  font-size: 11px;
  color: var(--text-muted);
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
  width: fit-content;
  transition: color 120ms var(--ease-out-expo);
}

.copy-mono-btn:hover {
  color: var(--brand-primary);
}

.count-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  color: var(--brand-primary);
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo), border-color 120ms var(--ease-out-expo);
}

.count-link:hover {
  background: var(--brand-soft);
  border-color: oklch(0.86 0.05 255);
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

/* Dialog controls */
.preset-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}

.preset-chip {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: oklch(0.98 0.005 250);
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color 120ms var(--ease-out-expo), background-color 120ms var(--ease-out-expo);
}

.preset-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.preset-chip.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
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

/* Drawer */
.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.coverage-box {
  padding: 14px;
  border-radius: 10px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
}

.coverage-bar {
  height: 7px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
}

.coverage-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #2563eb, #0d9488);
  transition: width 300ms var(--ease-out-expo);
}

.org-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-radius: 8px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
}

.member-tabs {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: oklch(0.965 0.006 250);
}

.m-tab {
  flex: 1;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  font-family: inherit;
  transition: background-color 120ms var(--ease-out-expo), color 120ms var(--ease-out-expo);
}

.m-tab.is-active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px oklch(0.2 0.02 250 / 0.06);
}

.drawer-member-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.member-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  transition: background-color 120ms var(--ease-out-expo);
}

.member-row:hover {
  background: var(--surface-hover);
}

.member-row-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.mini-avatar {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 12px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.member-row-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.member-row-sub {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
