<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  CopyDocument,
  Key,
  Lock,
  Plus,
  Refresh,
  Search,
  Tickets,
  View
} from '@element-plus/icons-vue'
import type { RoleDTO, UserDTO, YunxiaoEnterpriseConfigDTO } from '@proj-manager/shared'
import { roleApi, userApi, yunxiaoApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import UserPermissionsDrawer from '@/components/system/UserPermissionsDrawer.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const AVATAR_TONES = [
  { bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' },
  { bg: '#f0fdfa', fg: '#0f766e', border: '#99f6e4' },
  { bg: '#f5f3ff', fg: '#6d28d9', border: '#ddd6fe' },
  { bg: '#fffbeb', fg: '#b45309', border: '#fde68a' },
  { bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' },
  { bg: '#f0fdf4', fg: '#15803d', border: '#bbf7d0' }
]

const users = ref<UserDTO[]>([])
const rolesList = ref<RoleDTO[]>([])
const loading = ref(false)
const savingUser = ref(false)

const canManageUsers = computed(() => auth.can('system:user:manage'))
const canManageRoles = computed(() => auth.can('system:role:manage'))
const canViewLogs = computed(() => auth.can('system:log:view'))

const permDrawerOpen = ref(false)
const permDrawerUser = ref<UserDTO | null>(null)

const yunxiaoConfig = reactive<YunxiaoEnterpriseConfigDTO>({
  apiBaseUrl: 'https://openapi-rdc.aliyuncs.com',
  defaultOrgId: '',
  defaultOrgName: ''
})
const yunxiaoBindDialogVisible = ref(false)
const bindingTargetUser = ref<UserDTO | null>(null)

const filters = reactive({
  roleId: '' as '' | number,
  status: '' as '' | 'active' | 'inactive',
  yunxiao: '' as '' | 'bound' | 'unbound',
  keyword: ''
})

// Create / Edit dialog
const userDialogVisible = ref(false)
const editingUserId = ref<number | null>(null)
const userForm = reactive({
  username: '',
  realName: '',
  password: '',
  roleIds: [] as number[],
  /** AGENT = 给 Agent 用的 API 主体，只能凭 Token 访问，不能密码登录 */
  kind: 'HUMAN' as 'HUMAN' | 'AGENT'
})

// Reset password dialog
const resetDialogVisible = ref(false)
const resetTargetUser = ref<UserDTO | null>(null)
const resetMode = ref<'default' | 'custom'>('default')
const resetCustomPassword = ref('')
const resettingPwd = ref(false)

// Credential feedback dialog (after create or reset)
const credentialDialogVisible = ref(false)
const credentialResult = reactive({
  title: '',
  realName: '',
  username: '',
  password: ''
})

const superAdminRoleId = computed(
  () => rolesList.value.find((r) => r.isSuperAdmin)?.id ?? null
)
const defaultMemberRoleId = computed(
  () => rolesList.value.find((r) => r.code === 'MEMBER')?.id ?? rolesList.value.find((r) => !r.isSuperAdmin)?.id ?? null
)

const stats = computed(() => {
  const list = users.value
  const activeList = list.filter((u) => u.isActive)
  return {
    total: list.length,
    admins: list.filter((u) => u.isSuperAdmin && u.isActive).length,
    members: list.filter((u) => !u.isSuperAdmin && u.isActive).length,
    inactive: list.filter((u) => !u.isActive).length,
    active: activeList.length,
    boundActive: activeList.filter((u) => Boolean(u.yunxiaoBinding)).length,
    unboundActive: activeList.filter((u) => !u.yunxiaoBinding).length
  }
})

const hasActiveFilters = computed(
  () =>
    filters.roleId !== '' ||
    Boolean(filters.status) ||
    Boolean(filters.yunxiao) ||
    Boolean(filters.keyword.trim())
)

const filteredUsers = computed(() => {
  const kw = filters.keyword.trim().toLowerCase()
  return users.value.filter((u) => {
    if (filters.roleId !== '' && !u.roles.some((r) => r.id === filters.roleId)) return false
    if (filters.status === 'active' && !u.isActive) return false
    if (filters.status === 'inactive' && u.isActive) return false
    if (filters.yunxiao === 'bound' && !u.yunxiaoBinding) return false
    if (filters.yunxiao === 'unbound' && u.yunxiaoBinding) return false
    if (kw) {
      const hay = [
        u.realName,
        u.username,
        u.roles.map((r) => r.name).join(' '),
        u.yunxiaoBinding?.yunxiaoName || '',
        u.yunxiaoBinding?.yunxiaoUsername || '',
        u.yunxiaoBinding?.orgName || ''
      ]
        .join(' ')
        .toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

function resetFilters() {
  filters.roleId = ''
  filters.status = ''
  filters.yunxiao = ''
  filters.keyword = ''
}

type QuickPreset = 'all' | 'admins' | 'inactive' | 'bound' | 'unbound'

function applyQuickFilter(preset: QuickPreset) {
  filters.roleId = ''
  filters.status = ''
  filters.yunxiao = ''
  if (preset === 'admins') {
    if (superAdminRoleId.value) filters.roleId = superAdminRoleId.value
    filters.status = 'active'
  } else if (preset === 'inactive') {
    filters.status = 'inactive'
  } else if (preset === 'bound') {
    filters.status = 'active'
    filters.yunxiao = 'bound'
  } else if (preset === 'unbound') {
    filters.status = 'active'
    filters.yunxiao = 'unbound'
  }
}

function isQuickFilterActive(preset: QuickPreset): boolean {
  if (preset === 'all') return filters.roleId === '' && !filters.status && !filters.yunxiao
  if (preset === 'admins')
    return (
      superAdminRoleId.value !== null &&
      filters.roleId === superAdminRoleId.value &&
      filters.status === 'active' &&
      !filters.yunxiao
    )
  if (preset === 'inactive') return filters.roleId === '' && filters.status === 'inactive' && !filters.yunxiao
  if (preset === 'bound') return filters.roleId === '' && filters.status === 'active' && filters.yunxiao === 'bound'
  return filters.roleId === '' && filters.status === 'active' && filters.yunxiao === 'unbound'
}

function canEditTargetUser(u: UserDTO): boolean {
  if (!canManageUsers.value) return false
  if (u.isSuperAdmin && !auth.isSuperAdmin) return false
  return true
}

function openUserPermDrawer(u: UserDTO) {
  permDrawerUser.value = u
  permDrawerOpen.value = true
}

function toggleRoleInForm(r: RoleDTO) {
  if (isRoleOptionDisabled(r)) return
  const idx = userForm.roleIds.indexOf(r.id)
  if (idx >= 0) {
    userForm.roleIds.splice(idx, 1)
  } else {
    userForm.roleIds.push(r.id)
  }
}

function isRoleOptionDisabled(r: RoleDTO): boolean {
  if (r.isSuperAdmin && !auth.isSuperAdmin) return true
  if (editingUserId.value === auth.user?.id && r.isSuperAdmin && userForm.roleIds.includes(r.id)) {
    return true
  }
  return false
}

function getAvatarTone(id: number) {
  return AVATAR_TONES[Math.abs(id) % AVATAR_TONES.length]
}

async function loadUsers() {
  loading.value = true
  try {
    const [list, roles] = await Promise.all([userApi.list(true), roleApi.list()])
    users.value = list
    rolesList.value = roles
  } finally {
    loading.value = false
  }
}

async function loadYunxiaoConfig() {
  try {
    const res = await yunxiaoApi.getConfig()
    Object.assign(yunxiaoConfig, res.config)
  } catch {
    // ignore if unavailable
  }
}

async function handleRefresh() {
  await Promise.all([loadUsers(), workspace.refreshUsers()])
}

async function handleCopy(text: string, label: string) {
  try {
    await copyText(text)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function openCreateUser() {
  editingUserId.value = null
  Object.assign(userForm, {
    username: '',
    realName: '',
    password: '',
    roleIds: defaultMemberRoleId.value ? [defaultMemberRoleId.value] : [],
    kind: 'HUMAN'
  })
  userDialogVisible.value = true
}

function openEditUser(u: UserDTO) {
  editingUserId.value = u.id
  Object.assign(userForm, {
    username: u.username,
    realName: u.realName,
    password: '',
    roleIds: u.roles.map((r) => r.id),
    kind: u.kind === 'AGENT' ? 'AGENT' : 'HUMAN'
  })
  userDialogVisible.value = true
}

async function autoFillUsernameFromName() {
  if (editingUserId.value || !userForm.realName.trim() || userForm.username.trim()) return
  try {
    userForm.username = await userApi.suggestUsername(userForm.realName.trim())
  } catch {
    // ignore suggestion errors
  }
}

async function saveUser() {
  const realName = userForm.realName.trim()
  if (!realName) {
    ElMessage.warning('请填写成员姓名')
    return
  }
  if (editingUserId.value && !userForm.username.trim()) {
    ElMessage.warning('请填写登录账号')
    return
  }
  if (!editingUserId.value && userForm.password && userForm.password.length < 6) {
    ElMessage.warning('初始密码至少需要 6 位字符')
    return
  }

  savingUser.value = true
  try {
    if (editingUserId.value) {
      await userApi.update(editingUserId.value, {
        realName,
        username: userForm.username.trim(),
        roleIds: [...userForm.roleIds],
        kind: userForm.kind
      })
      ElMessage.success(`已更新成员「${realName}」`)
      userDialogVisible.value = false
      if (editingUserId.value === auth.user?.id) {
        await auth.fetchMe()
      }
    } else {
      const res = await userApi.create({
        username: userForm.username.trim() || undefined,
        realName,
        password: userForm.password || undefined,
        roleIds: [...userForm.roleIds],
        kind: userForm.kind
      })
      userDialogVisible.value = false
      Object.assign(credentialResult, {
        title: '成员账号已创建',
        realName: res.user.realName,
        username: res.user.username,
        password: res.initialPassword
      })
      credentialDialogVisible.value = true
    }
    await Promise.all([loadUsers(), workspace.refreshUsers()])
  } finally {
    savingUser.value = false
  }
}

function openResetPasswordDialog(u: UserDTO) {
  if (u.kind === 'AGENT') {
    ElMessage.info('Agent 账号不使用密码登录，无需重置密码')
    return
  }
  resetTargetUser.value = u
  resetMode.value = 'default'
  resetCustomPassword.value = ''
  resetDialogVisible.value = true
}

async function confirmResetPassword() {
  if (!resetTargetUser.value) return
  if (resetMode.value === 'custom' && resetCustomPassword.value.length < 6) {
    ElMessage.warning('自定义新密码至少需要 6 位字符')
    return
  }
  resettingPwd.value = true
  try {
    const target = resetTargetUser.value
    const res = await userApi.resetPassword(
      target.id,
      resetMode.value === 'custom' ? resetCustomPassword.value : undefined
    )
    resetDialogVisible.value = false
    Object.assign(credentialResult, {
      title: '登录密码已重置',
      realName: target.realName,
      username: target.username,
      password: res.newPassword
    })
    credentialDialogVisible.value = true
  } finally {
    resettingPwd.value = false
  }
}

async function copyAllCredentials() {
  const content = `姓名：${credentialResult.realName}\n账号：${credentialResult.username}\n密码：${credentialResult.password}`
  await handleCopy(content, '账号与密码信息')
}

async function toggleUserActive(u: UserDTO) {
  const nextActive = !u.isActive
  if (!nextActive) {
    try {
      await ElMessageBox.confirm(
        `停用后「${u.realName}」将立即无法登录和调用接口，历史需求归属记录保留。确定停用吗？`,
        '停用账号',
        {
          type: 'warning',
          confirmButtonText: '确认停用',
          cancelButtonText: '取消',
          confirmButtonClass: 'el-button--danger'
        }
      )
    } catch {
      return
    }
  }
  await userApi.update(u.id, { isActive: nextActive })
  ElMessage.success(nextActive ? `账号「${u.realName}」已重新启用` : `账号「${u.realName}」已停用`)
  await Promise.all([loadUsers(), workspace.refreshUsers()])
}

function openMemberYunxiaoBind(u: UserDTO) {
  bindingTargetUser.value = u
  yunxiaoBindDialogVisible.value = true
}

async function handleYunxiaoBound() {
  await Promise.all([auth.fetchMe(), loadUsers(), workspace.refreshUsers()])
}

async function handleUnbindMemberYunxiao(u: UserDTO) {
  try {
    await ElMessageBox.confirm(
      `解除后「${u.realName}」将无法在平台访问云效代码库和流水线，需重新绑定 PAT。确定解除吗？`,
      '解除成员云效绑定',
      {
        type: 'warning',
        confirmButtonText: '解除绑定',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  await yunxiaoApi.unbindUser(u.id)
  if (u.id === auth.user?.id) {
    await auth.fetchMe()
  }
  await loadUsers()
  ElMessage.success(`已解除「${u.realName}」的云效绑定`)
}

function viewMemberLogs(u: UserDTO) {
  router.push({ name: 'system-login-logs', query: { tab: 'operation', userId: String(u.id) } })
}

function handleMoreCommand(u: UserDTO, cmd: string) {
  if (cmd === 'perms') openUserPermDrawer(u)
  else if (cmd === 'logs') viewMemberLogs(u)
  else if (cmd === 'reset-pwd') openResetPasswordDialog(u)
  else if (cmd === 'unbind-yunxiao') void handleUnbindMemberYunxiao(u)
  else if (cmd === 'toggle-active') void toggleUserActive(u)
}

function formatDate(iso: string | null | undefined, fmt = 'YYYY-MM-DD') {
  if (!iso) return '—'
  return dayjs(iso).format(fmt)
}

function getRowClassName({ row }: { row: UserDTO }) {
  return !row.isActive ? 'is-inactive-row' : ''
}

onMounted(async () => {
  await Promise.all([loadUsers(), loadYunxiaoConfig()])
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">团队成员</h1>
            <span class="pm-kicker">TEAM DIRECTORY</span>
          </div>
          <p class="page-sub">
            管理团队成员账号、多角色权限分配、账号启停状态及云效 PAT 绑定关系
          </p>
        </div>

        <div class="header-actions">
          <el-button
            v-if="canManageRoles"
            size="small"
            :icon="Lock"
            @click="router.push('/system/roles')"
          >
            角色与权限配置
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="loading" @click="handleRefresh">
            刷新
          </el-button>
          <el-button v-if="canManageUsers" size="small" type="primary" :icon="Plus" @click="openCreateUser">
            新增成员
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
          <span class="sum-label">全部成员</span>
          <span class="sum-val font-mono-code text-slate-900">{{ stats.total }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('admins') }"
          :aria-pressed="isQuickFilterActive('admins')"
          @click="applyQuickFilter('admins')"
        >
          <span class="sum-label">超级管理员</span>
          <span class="sum-val font-mono-code text-red-600">{{ stats.admins }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('inactive') }"
          :aria-pressed="isQuickFilterActive('inactive')"
          @click="applyQuickFilter('inactive')"
        >
          <span class="sum-label">已停用</span>
          <span class="sum-val font-mono-code text-slate-500">{{ stats.inactive }}</span>
        </button>

        <div class="sum-sep" />

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('bound') }"
          :aria-pressed="isQuickFilterActive('bound')"
          @click="applyQuickFilter('bound')"
        >
          <span class="sum-label">已绑定云效</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ stats.boundActive }}</span>
          <span class="sum-unit">/ {{ stats.active }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': isQuickFilterActive('unbound') }"
          :aria-pressed="isQuickFilterActive('unbound')"
          @click="applyQuickFilter('unbound')"
        >
          <span class="sum-label">待绑定云效</span>
          <span
            class="sum-val font-mono-code"
            :class="stats.unboundActive > 0 ? 'text-amber-600' : 'text-slate-500'"
          >
            {{ stats.unboundActive }}
          </span>
        </button>
      </div>
    </header>

    <div class="sys-body">
      <div class="filter-bar">
        <el-select v-model="filters.roleId" size="small" clearable placeholder="全部角色" class="w-36">
          <el-option
            v-for="r in rolesList"
            :key="r.id"
            :label="r.name"
            :value="r.id"
          />
        </el-select>

        <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" class="w-28">
          <el-option label="启用中" value="active" />
          <el-option label="已停用" value="inactive" />
        </el-select>

        <el-select v-model="filters.yunxiao" size="small" clearable placeholder="云效绑定" class="w-28">
          <el-option label="已绑定" value="bound" />
          <el-option label="未绑定" value="unbound" />
        </el-select>

        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索姓名 / 登录账号 / 云效名..."
          class="w-64"
        />

        <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
          重置筛选
        </el-button>

        <span class="filter-count font-mono-code">
          显示 {{ filteredUsers.length }} / 共 {{ users.length }} 人
        </span>
      </div>

      <div class="table-card">
        <div v-if="loading && users.length === 0" class="p-6">
          <el-skeleton :rows="7" animated />
        </div>

        <el-table
          v-else
          :data="filteredUsers"
          size="small"
          height="100%"
          :class="{ 'is-dimmed': loading }"
          :row-class-name="getRowClassName"
        >
          <template #empty>
            <div class="py-10 text-center">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下暂无匹配的成员账号' : '暂无团队成员记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canManageUsers" size="small" type="primary" :icon="Plus" @click="openCreateUser">
                  新增第一位成员
                </el-button>
              </div>
            </div>
          </template>

          <el-table-column label="成员" min-width="220">
            <template #default="{ row }">
              <div class="member-cell">
                <div
                  class="member-avatar"
                  :style="{
                    background: getAvatarTone(row.id).bg,
                    color: getAvatarTone(row.id).fg,
                    borderColor: getAvatarTone(row.id).border
                  }"
                >
                  {{ (row.realName || 'U').slice(0, 1) }}
                </div>
                <div class="member-meta">
                  <div class="member-name-row">
                    <span class="member-name">{{ row.realName }}</span>
                    <span v-if="row.id === auth.user?.id" class="self-tag">当前登录</span>
                  </div>
                  <button
                    type="button"
                    class="username-copy font-mono-code"
                    title="点击复制登录账号"
                    @click="handleCopy(row.username, '登录账号')"
                  >
                    <span>{{ row.username }}</span>
                    <el-icon :size="11" class="copy-ico"><CopyDocument /></el-icon>
                  </button>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="角色" min-width="190">
            <template #default="{ row }">
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-if="row.kind === 'AGENT'"
                  class="pm-pill compact-pill"
                  style="color: #b45309; background: #fffbeb; border-color: #fcd34d"
                >
                  <span class="pm-pill-dot" style="background: #d97706" />
                  Agent
                </span>
                <span
                  v-for="r in row.kind === 'AGENT' ? [] : row.roles"
                  :key="r.id"
                  class="pm-pill compact-pill"
                  :style="{
                    color: r.color,
                    backgroundColor: `${r.color}14`,
                    borderColor: `${r.color}3d`
                  }"
                >
                  <span class="pm-pill-dot" :style="{ background: r.color }" />
                  {{ r.name }}
                </span>
                <span
                  v-if="row.kind !== 'AGENT' && (!row.roles || row.roles.length === 0)"
                  class="pm-pill compact-pill"
                  style="color: #64748b; background: #f8fafc; border-color: #e2e8f0"
                >
                  未分配角色
                </span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="账号状态" width="102">
            <template #default="{ row }">
              <span
                class="pm-pill compact-pill"
                :style="
                  row.isActive
                    ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                    : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                "
              >
                <span
                  class="pm-pill-dot"
                  :style="{ background: row.isActive ? '#16a34a' : '#94a3b8' }"
                />
                {{ row.isActive ? '启用中' : '已停用' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="云效账号绑定" min-width="270">
            <template #default="{ row }">
              <div v-if="row.yunxiaoBinding" class="binding-cell">
                <div class="binding-top">
                  <span
                    class="pm-pill compact-pill"
                    :style="{ color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }"
                  >
                    已绑定
                  </span>
                  <span class="text-xs font-medium text-slate-800">
                    {{ row.yunxiaoBinding.yunxiaoName || row.yunxiaoBinding.yunxiaoUsername || '已验证' }}
                  </span>
                  <span class="font-mono-code text-[11px] text-slate-400">
                    {{ row.yunxiaoBinding.tokenMask }}
                  </span>
                </div>
                <div class="binding-sub">
                  <span>{{ row.yunxiaoBinding.orgName || row.yunxiaoBinding.orgId }}</span>
                  <template v-if="row.yunxiaoBinding.lastVerifiedAt">
                    <span>·</span>
                    <span>校验于 {{ formatDate(row.yunxiaoBinding.lastVerifiedAt, 'MM-DD HH:mm') }}</span>
                  </template>
                </div>
              </div>
              <div v-else class="flex items-center gap-2">
                <span class="pm-pill compact-pill" style="color: #64748b; background: #f8fafc; border-color: #e2e8f0">
                  未绑定
                </span>
                <el-button
                  v-if="canManageUsers"
                  size="small"
                  link
                  type="primary"
                  @click="openMemberYunxiaoBind(row)"
                >
                  协助绑定
                </el-button>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="创建时间" width="120">
            <template #default="{ row }">
              <span class="font-mono-code text-xs text-slate-500">
                {{ formatDate(row.createdAt) }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="230" align="right" fixed="right">
            <template #default="{ row }">
              <div class="action-group">
                <el-button
                  v-if="canEditTargetUser(row)"
                  size="small"
                  link
                  type="primary"
                  @click="openEditUser(row)"
                >
                  编辑
                </el-button>
                <el-button
                  size="small"
                  link
                  type="primary"
                  @click="openUserPermDrawer(row)"
                >
                  权限
                </el-button>
                <el-button
                  v-if="canManageUsers"
                  size="small"
                  link
                  type="primary"
                  @click="openMemberYunxiaoBind(row)"
                >
                  {{ row.yunxiaoBinding ? '改绑云效' : '绑定云效' }}
                </el-button>
                <el-dropdown
                  v-if="canViewLogs || canEditTargetUser(row) || (canManageUsers && row.yunxiaoBinding)"
                  trigger="click"
                  @command="(cmd: string) => handleMoreCommand(row, cmd)"
                >
                  <el-button size="small" link type="info">
                    <span>更多</span>
                    <el-icon :size="11" class="ml-0.5"><ArrowDown /></el-icon>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="perms" :icon="View">
                        查看生效权限
                      </el-dropdown-item>
                      <el-dropdown-item v-if="canViewLogs" command="logs" :icon="Tickets">
                        查看操作日志
                      </el-dropdown-item>
                      <el-dropdown-item v-if="canEditTargetUser(row)" command="reset-pwd" :icon="Key">
                        重置登录密码
                      </el-dropdown-item>
                      <el-dropdown-item
                        v-if="canManageUsers && row.yunxiaoBinding"
                        command="unbind-yunxiao"
                        divided
                      >
                        <span class="text-red-600">解除云效绑定</span>
                      </el-dropdown-item>
                      <el-dropdown-item
                        v-if="canEditTargetUser(row)"
                        command="toggle-active"
                        :divided="!(canManageUsers && row.yunxiaoBinding)"
                        :disabled="row.id === auth.user?.id"
                      >
                        <span :class="row.id === auth.user?.id ? '' : row.isActive ? 'text-red-600' : 'text-emerald-600'">
                          {{ row.isActive ? '停用该账号' : '重新启用账号' }}
                        </span>
                        <span v-if="row.id === auth.user?.id" class="text-[11px] text-slate-400 ml-1">
                          （本人不可停）
                        </span>
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- Create / Edit User Dialog -->
    <el-dialog
      v-model="userDialogVisible"
      :title="editingUserId ? '编辑团队成员' : '新增团队成员'"
      width="min(460px, 94vw)"
      :close-on-click-modal="false"
    >
      <el-form label-position="top">
        <el-form-item label="成员姓名" required>
          <el-input
            v-model="userForm.realName"
            maxlength="64"
            placeholder="例如：林辰（失焦自动生成姓名全拼账号）"
            @blur="autoFillUsernameFromName"
          />
        </el-form-item>

        <el-form-item label="登录账号（英文/拼音）" :required="Boolean(editingUserId)">
          <el-input
            v-model="userForm.username"
            class="font-mono-code"
            maxlength="64"
            placeholder="留空按姓名自动生成全拼，例如：linchen"
          />
          <div class="text-[11px] text-slate-400 mt-1">
            仅支持字母、数字、点、下划线和短横线，至少 2 位
          </div>
        </el-form-item>

        <el-form-item label="账号属性">
          <div class="kind-picker">
            <button
              type="button"
              class="kind-option"
              :class="{ 'is-active': userForm.kind === 'HUMAN' }"
              @click="userForm.kind = 'HUMAN'"
            >
              <span class="kind-title">人类账号</span>
              <span class="kind-desc">可用密码登录，参与排期与负载</span>
            </button>
            <button
              type="button"
              class="kind-option"
              :class="{ 'is-active': userForm.kind === 'AGENT' }"
              @click="userForm.kind = 'AGENT'"
            >
              <span class="kind-title">Agent</span>
              <span class="kind-desc">仅凭 API Token 访问，不能密码登录</span>
            </button>
          </div>
          <div v-if="userForm.kind === 'AGENT'" class="kind-hint">
            请在「API 令牌」页为它生成令牌；把它设为任务负责人后，Agent 即可查询并回填自己的任务。
          </div>
        </el-form-item>

        <el-form-item label="角色权限（支持多选，权限取并集）">
          <div class="role-picker">
            <button
              v-for="r in rolesList"
              :key="r.id"
              type="button"
              class="role-option"
              :class="{ 'is-selected': userForm.roleIds.includes(r.id) }"
              :disabled="isRoleOptionDisabled(r)"
              @click="toggleRoleInForm(r)"
            >
              <span class="role-title flex items-center gap-1.5">
                <span class="inline-block w-2 h-2 rounded-full shrink-0" :style="{ background: r.color }" />
                <span>{{ r.name }}</span>
                <span v-if="r.isSuperAdmin" class="text-[10px] text-red-600 font-normal">全量</span>
              </span>
              <span class="role-desc">
                {{ r.description || `${r.permissions.length} 项权限` }}
              </span>
            </button>
          </div>
          <div class="text-[11px] text-slate-400 mt-1.5 flex items-center justify-between">
            <span>已选 {{ userForm.roleIds.length }} 个角色</span>
            <button
              v-if="canManageRoles"
              type="button"
              class="text-blue-600 hover:underline bg-transparent border-0 cursor-pointer p-0 text-[11px]"
              @click="userDialogVisible = false; router.push('/system/roles')"
            >
              去配置角色权限 →
            </button>
          </div>
        </el-form-item>

        <el-form-item
          v-if="!editingUserId && userForm.kind !== 'AGENT'"
          label="初始密码（留空则使用系统默认密码）"
        >
          <el-input
            v-model="userForm.password"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="留空默认由系统生成或使用默认密码，至少 6 位"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="userDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingUser" @click="saveUser">
          {{ editingUserId ? '保存修改' : '创建成员账号' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- Reset Password Dialog -->
    <el-dialog
      v-model="resetDialogVisible"
      title="重置成员登录密码"
      width="min(420px, 94vw)"
      :close-on-click-modal="false"
    >
      <div v-if="resetTargetUser" class="space-y-4">
        <div class="reset-target-banner">
          <span class="text-xs text-slate-500">目标成员</span>
          <div class="font-semibold text-slate-900 text-sm mt-0.5">
            {{ resetTargetUser.realName }}
            <span class="font-mono-code text-xs text-slate-500 font-normal ml-1">
              ({{ resetTargetUser.username }})
            </span>
          </div>
        </div>

        <el-radio-group v-model="resetMode" class="flex flex-col items-start gap-2">
          <el-radio value="default">重置为系统默认初始密码</el-radio>
          <el-radio value="custom">指定自定义新密码</el-radio>
        </el-radio-group>

        <el-input
          v-if="resetMode === 'custom'"
          v-model="resetCustomPassword"
          type="password"
          show-password
          autocomplete="new-password"
          placeholder="请输入至少 6 位的新密码"
        />
      </div>

      <template #footer>
        <el-button @click="resetDialogVisible = false">取消</el-button>
        <el-button type="warning" :loading="resettingPwd" @click="confirmResetPassword">
          确认重置密码
        </el-button>
      </template>
    </el-dialog>

    <!-- Credential Copy Dialog -->
    <el-dialog
      v-model="credentialDialogVisible"
      :title="credentialResult.title"
      width="min(420px, 94vw)"
    >
      <div class="cred-box">
        <div class="cred-row">
          <span class="cred-label">成员姓名</span>
          <span class="cred-val">{{ credentialResult.realName }}</span>
        </div>
        <div class="cred-row">
          <span class="cred-label">登录账号</span>
          <span class="cred-val font-mono-code">{{ credentialResult.username }}</span>
        </div>
        <div class="cred-row">
          <span class="cred-label">登录密码</span>
          <span class="cred-val font-mono-code text-blue-700 font-bold">{{ credentialResult.password }}</span>
        </div>
      </div>
      <p class="text-xs text-slate-500 mt-3 mb-0">
        请复制并发送给对应成员，提醒其首次登录后前往「系统管理 → 个人设置」及时修改密码。
      </p>
      <template #footer>
        <el-button @click="credentialDialogVisible = false">关闭</el-button>
        <el-button type="primary" :icon="CopyDocument" @click="copyAllCredentials">
          复制账号与密码
        </el-button>
      </template>
    </el-dialog>

    <YunxiaoBindDialog
      v-model="yunxiaoBindDialogVisible"
      :target-user="bindingTargetUser"
      :existing-binding="bindingTargetUser?.yunxiaoBinding"
      :enterprise-config="yunxiaoConfig"
      @saved="handleYunxiaoBound"
    />

    <UserPermissionsDrawer
      v-model="permDrawerOpen"
      :user-id="permDrawerUser?.id ?? null"
      :user-name="permDrawerUser?.realName"
      :username="permDrawerUser?.username"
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

.table-card :deep(.is-inactive-row) {
  opacity: 0.65;
}

.is-dimmed {
  opacity: 0.58;
  transition: opacity 150ms var(--ease-out-expo);
}

.member-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 0;
}

.member-avatar {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.member-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.member-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.member-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.self-tag {
  font-size: 10px;
  font-weight: 600;
  color: var(--brand-primary);
  background: var(--brand-soft);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 16px;
}

.username-copy {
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

.username-copy:hover {
  color: var(--brand-primary);
}

.copy-ico {
  opacity: 0.6;
}

.binding-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.binding-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.binding-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.action-group {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.action-group :deep(.el-button + .el-button) {
  margin-left: 0;
}

.role-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.role-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: border-color 120ms var(--ease-out-expo), background-color 120ms var(--ease-out-expo);
}

.role-option:hover:not(:disabled) {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.role-option.is-selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.role-option:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.role-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.role-desc {
  font-size: 11px;
  color: var(--text-muted);
}

.reset-target-banner {
  padding: 10px 12px;
  border-radius: 8px;
  background: oklch(0.975 0.006 250);
  border: 1px solid var(--border-subtle);
}

.cred-box {
  padding: 12px 14px;
  border-radius: 10px;
  background: oklch(0.975 0.008 250);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cred-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}

.cred-label {
  color: var(--text-muted);
  font-size: 12px;
}

.cred-val {
  color: var(--text-primary);
  font-weight: 600;
}

.kind-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.kind-option {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 9px 12px;
  text-align: left;
  border: 1px solid var(--border-subtle, #e2e8f0);
  border-radius: 8px;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.kind-option:hover {
  border-color: #c7d2fe;
}

.kind-option.is-active {
  border-color: #2563eb;
  background: #eff6ff;
  box-shadow: 0 0 0 3px rgb(37 99 235 / 8%);
}

.kind-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #0f172a);
}

.kind-desc {
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-secondary, #64748b);
}

.kind-hint {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.5;
  color: #b45309;
}
</style>
