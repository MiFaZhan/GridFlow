<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Check,
  CopyDocument,
  Delete,
  Edit,
  Lock,
  Plus,
  Refresh,
  RefreshLeft,
  Search,
  User,
  View
} from '@element-plus/icons-vue'
import {
  ALL_PERMISSION_CODES,
  PERMISSION_CATALOG,
  expandPermissionDependencies,
  getPermissionLabel,
  getPresetRoleTemplate,
  removePermissionWithDependents,
  type PermissionCode,
  type PermissionDomainGroup,
  type RoleDTO,
  type RoleMemberDTO,
  type UserDTO
} from '@proj-manager/shared'
import { roleApi, userApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import UserPermissionsDrawer from '@/components/system/UserPermissionsDrawer.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'
import AppDialog from '@/components/common/AppDialog.vue'

const auth = useAuthStore()

const PRESET_COLORS = [
  '#dc2626',
  '#2563eb',
  '#7c3aed',
  '#0d9488',
  '#059669',
  '#d97706',
  '#ea580c',
  '#e11d48',
  '#0284c7',
  '#64748b'
]

const roles = ref<RoleDTO[]>([])
const loadingRoles = ref(false)
const roleKeyword = ref('')
const selectedRoleId = ref<number | null>(null)
const activeTab = ref<'permissions' | 'members'>('permissions')

// Permission editor state
const draftPermissions = ref<PermissionCode[]>([])
const permKeyword = ref('')
const permFilter = ref<'all' | 'checked' | 'high'>('all')
const savingPerms = ref(false)

// Role members state
const members = ref<RoleMemberDTO[]>([])
const loadingMembers = ref(false)
const memberKeyword = ref('')
const allUsers = ref<UserDTO[]>([])
const addMemberDialogVisible = ref(false)
const addingMemberIds = ref<number[]>([])
const addingMembers = ref(false)

// Role create / edit / copy dialog
const roleDialogVisible = ref(false)
const editingRoleId = ref<number | null>(null)
const savingRole = ref(false)
const roleForm = reactive({
  name: '',
  code: '',
  description: '',
  color: '#2563eb',
  sortOrder: 100,
  copyFromRoleId: null as number | null
})

// Effective permissions drawer
const permDrawerOpen = ref(false)
const permDrawerUser = ref<{ id: number; realName: string; username: string } | null>(null)

const filteredRoles = computed(() => {
  const kw = roleKeyword.value.trim().toLowerCase()
  if (!kw) return roles.value
  return roles.value.filter((r) =>
    `${r.name} ${r.code} ${r.description || ''}`.toLowerCase().includes(kw)
  )
})

const selectedRole = computed(
  () => roles.value.find((r) => r.id === selectedRoleId.value) ?? null
)

const isSelectedSuperAdmin = computed(() => Boolean(selectedRole.value?.isSuperAdmin))
const canEditSelectedRoleInfo = computed(
  () => Boolean(selectedRole.value) && (!selectedRole.value?.isSuperAdmin || auth.isSuperAdmin)
)
const canEditSelectedMembers = computed(
  () => Boolean(selectedRole.value) && (!selectedRole.value?.isSuperAdmin || auth.isSuperAdmin)
)
const hasPresetTemplate = computed(() =>
  selectedRole.value && !selectedRole.value.isSuperAdmin
    ? Boolean(getPresetRoleTemplate(selectedRole.value.code))
    : false
)

const draftSet = computed(() => new Set<PermissionCode>(draftPermissions.value))

const savedSet = computed(
  () => new Set<PermissionCode>(selectedRole.value?.permissions ?? [])
)

const permDiff = computed(() => {
  if (!selectedRole.value || selectedRole.value.isSuperAdmin) {
    return { added: 0, removed: 0, dirty: false }
  }
  let added = 0
  let removed = 0
  for (const code of ALL_PERMISSION_CODES) {
    const inDraft = draftSet.value.has(code)
    const inSaved = savedSet.value.has(code)
    if (inDraft && !inSaved) added++
    if (!inDraft && inSaved) removed++
  }
  return { added, removed, dirty: added > 0 || removed > 0 }
})

const filteredCatalog = computed(() => {
  const kw = permKeyword.value.trim().toLowerCase()
  return PERMISSION_CATALOG.map((domain) => {
    const modules = domain.modules
      .map((mod) => {
        const items = mod.items.filter((item) => {
          if (permFilter.value === 'checked' && !draftSet.value.has(item.code)) return false
          if (permFilter.value === 'high' && item.risk !== 'high') return false
          if (kw) {
            const hay = `${domain.label} ${mod.label} ${item.label} ${item.description} ${item.code}`.toLowerCase()
            if (!hay.includes(kw)) return false
          }
          return true
        })
        return { ...mod, items }
      })
      .filter((mod) => mod.items.length > 0)
    return { ...domain, modules }
  }).filter((d) => d.modules.length > 0)
})

const filteredMembers = computed(() => {
  const kw = memberKeyword.value.trim().toLowerCase()
  if (!kw) return members.value
  return members.value.filter((m) =>
    `${m.realName} ${m.username}`.toLowerCase().includes(kw)
  )
})

const addableUsers = computed(() => {
  const inRoleIds = new Set(members.value.map((m) => m.id))
  return allUsers.value.filter((u) => !inRoleIds.has(u.id))
})

function domainAllCodes(domain: PermissionDomainGroup): PermissionCode[] {
  return domain.modules.flatMap((m) => m.items.map((i) => i.code))
}

function domainSelectedCount(domain: PermissionDomainGroup): number {
  const codes = domainAllCodes(domain)
  return codes.filter((c) => draftSet.value.has(c)).length
}

function isDomainAllChecked(domain: PermissionDomainGroup): boolean {
  const codes = domainAllCodes(domain)
  return codes.length > 0 && codes.every((c) => draftSet.value.has(c))
}

function isDomainIndeterminate(domain: PermissionDomainGroup): boolean {
  const count = domainSelectedCount(domain)
  const total = domainAllCodes(domain).length
  return count > 0 && count < total
}

function togglePermission(code: PermissionCode, checked: boolean) {
  if (isSelectedSuperAdmin.value) return
  if (checked) {
    draftPermissions.value = expandPermissionDependencies([...draftPermissions.value, code])
  } else {
    draftPermissions.value = removePermissionWithDependents(draftPermissions.value, code)
  }
}

function toggleDomain(domain: PermissionDomainGroup, checked: boolean) {
  if (isSelectedSuperAdmin.value) return
  const codes = domainAllCodes(domain)
  if (checked) {
    draftPermissions.value = expandPermissionDependencies([...draftPermissions.value, ...codes])
  } else {
    let next = [...draftPermissions.value]
    for (const c of codes) {
      next = removePermissionWithDependents(next, c)
    }
    draftPermissions.value = next
  }
}

function selectAllPermissions() {
  if (isSelectedSuperAdmin.value) return
  draftPermissions.value = [...ALL_PERMISSION_CODES]
}

function selectViewOnlyPermissions() {
  if (isSelectedSuperAdmin.value) return
  const pageCodes = PERMISSION_CATALOG.flatMap((d) =>
    d.modules.flatMap((m) => m.items.filter((i) => i.kind === 'page' && i.risk === 'normal').map((i) => i.code))
  )
  draftPermissions.value = expandPermissionDependencies(pageCodes)
}

function clearAllPermissions() {
  if (isSelectedSuperAdmin.value) return
  draftPermissions.value = []
}

function discardDraft() {
  if (!selectedRole.value) return
  draftPermissions.value = [...selectedRole.value.permissions]
}

async function selectRole(role: RoleDTO) {
  if (role.id === selectedRoleId.value) return
  if (permDiff.value.dirty) {
    try {
      await ElMessageBox.confirm(
        `当前角色「${selectedRole.value?.name}」有未保存的权限修改，切换角色将放弃未保存更改，是否继续？`,
        '未保存提示',
        { confirmButtonText: '放弃并切换', cancelButtonText: '留下继续编辑', type: 'warning' }
      )
    } catch {
      return
    }
  }
  selectedRoleId.value = role.id
}

async function loadRoles(keepSelection = true) {
  loadingRoles.value = true
  try {
    const list = await roleApi.list()
    roles.value = list
    if (!keepSelection || !list.some((r) => r.id === selectedRoleId.value)) {
      // 默认优先选中第一个可自由配置权限的角色（如研发成员），避免一进页就落在只读的超级管理员上
      const firstEditable = list.find((r) => !r.isSuperAdmin)
      selectedRoleId.value = firstEditable?.id ?? list[0]?.id ?? null
    }
    if (selectedRole.value) {
      draftPermissions.value = [...selectedRole.value.permissions]
    }
  } finally {
    loadingRoles.value = false
  }
}

async function loadMembers() {
  if (!selectedRoleId.value) {
    members.value = []
    return
  }
  loadingMembers.value = true
  try {
    members.value = await roleApi.listMembers(selectedRoleId.value)
  } finally {
    loadingMembers.value = false
  }
}

watch(
  selectedRoleId,
  (id) => {
    const target = roles.value.find((r) => r.id === id)
    draftPermissions.value = target ? [...target.permissions] : []
    permKeyword.value = ''
    permFilter.value = 'all'
    if (id && activeTab.value === 'members') {
      void loadMembers()
    }
  },
  { immediate: true }
)

watch(activeTab, (tab) => {
  if (tab === 'members' && selectedRoleId.value) {
    void loadMembers()
  }
})

async function savePermissions() {
  if (!selectedRole.value || selectedRole.value.isSuperAdmin) return
  savingPerms.value = true
  try {
    const updated = await roleApi.updatePermissions(selectedRole.value.id, draftPermissions.value)
    const idx = roles.value.findIndex((r) => r.id === updated.id)
    if (idx >= 0) roles.value[idx] = updated
    draftPermissions.value = [...updated.permissions]
    ElMessage.success(`已保存「${updated.name}」的功能权限（共 ${updated.permissions.length} 项），即时生效`)
    await auth.fetchMe()
  } finally {
    savingPerms.value = false
  }
}

async function handleResetDefault() {
  if (!selectedRole.value) return
  try {
    await ElMessageBox.confirm(
      `确定将「${selectedRole.value.name}」的权限恢复为系统预置默认配置吗？`,
      '恢复默认权限',
      { confirmButtonText: '确认恢复', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  savingPerms.value = true
  try {
    const updated = await roleApi.resetDefault(selectedRole.value.id)
    const idx = roles.value.findIndex((r) => r.id === updated.id)
    if (idx >= 0) roles.value[idx] = updated
    draftPermissions.value = [...updated.permissions]
    ElMessage.success(`已恢复「${updated.name}」的默认权限配置`)
    await auth.fetchMe()
  } finally {
    savingPerms.value = false
  }
}

function openCreateRole(copyFrom?: RoleDTO) {
  editingRoleId.value = null
  Object.assign(roleForm, {
    name: copyFrom ? `${copyFrom.name}（副本）` : '',
    code: '',
    description: copyFrom?.description || '',
    color: copyFrom?.color || '#2563eb',
    sortOrder: (roles.value.reduce((m, r) => Math.max(m, r.sortOrder), 0) || 100) + 10,
    copyFromRoleId: copyFrom?.id ?? null
  })
  roleDialogVisible.value = true
}

function openEditRole(role: RoleDTO) {
  editingRoleId.value = role.id
  Object.assign(roleForm, {
    name: role.name,
    code: role.code,
    description: role.description || '',
    color: role.color,
    sortOrder: role.sortOrder,
    copyFromRoleId: null
  })
  roleDialogVisible.value = true
}

async function submitRoleForm() {
  const name = roleForm.name.trim()
  if (!name) {
    ElMessage.warning('请输入角色名称')
    return
  }
  savingRole.value = true
  try {
    if (editingRoleId.value) {
      const updated = await roleApi.update(editingRoleId.value, {
        name,
        description: roleForm.description.trim() || null,
        color: roleForm.color,
        sortOrder: roleForm.sortOrder
      })
      const idx = roles.value.findIndex((r) => r.id === updated.id)
      if (idx >= 0) roles.value[idx] = updated
      ElMessage.success('角色信息已更新')
    } else {
      const created = await roleApi.create({
        name,
        code: roleForm.code.trim() ? roleForm.code.trim().toUpperCase() : undefined,
        description: roleForm.description.trim() || null,
        color: roleForm.color,
        sortOrder: roleForm.sortOrder,
        copyFromRoleId: roleForm.copyFromRoleId
      })
      roles.value.push(created)
      selectedRoleId.value = created.id
      draftPermissions.value = [...created.permissions]
      activeTab.value = 'permissions'
      ElMessage.success(`角色「${created.name}」已创建`)
    }
    roleDialogVisible.value = false
    await auth.fetchMe()
  } finally {
    savingRole.value = false
  }
}

async function handleDeleteRole(role: RoleDTO) {
  if (role.isSystem || role.isSuperAdmin) {
    ElMessage.warning('系统内置角色不可删除')
    return
  }
  if (role.userCount > 0) {
    ElMessage.warning(`「${role.name}」当前仍有 ${role.userCount} 位成员，请先移出成员后再删除`)
    return
  }
  try {
    await ElMessageBox.confirm(`确定永久删除自定义角色「${role.name}」吗？`, '删除角色', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }
  await roleApi.remove(role.id)
  ElMessage.success(`角色「${role.name}」已删除`)
  roles.value = roles.value.filter((r) => r.id !== role.id)
  if (selectedRoleId.value === role.id) {
    selectedRoleId.value = roles.value[0]?.id ?? null
  }
}

async function openAddMembersDialog() {
  if (!selectedRole.value) return
  if (allUsers.value.length === 0) {
    allUsers.value = await userApi.list(true)
  }
  addingMemberIds.value = []
  addMemberDialogVisible.value = true
}

async function confirmAddMembers() {
  if (!selectedRole.value || addingMemberIds.value.length === 0) {
    ElMessage.warning('请至少选择一名成员')
    return
  }
  addingMembers.value = true
  try {
    await roleApi.addMembers(selectedRole.value.id, addingMemberIds.value)
    ElMessage.success(`已为「${selectedRole.value.name}」添加 ${addingMemberIds.value.length} 位成员`)
    addMemberDialogVisible.value = false
    await Promise.all([loadRoles(true), loadMembers(), auth.fetchMe()])
  } finally {
    addingMembers.value = false
  }
}

async function handleRemoveMember(m: RoleMemberDTO) {
  if (!selectedRole.value) return
  try {
    await ElMessageBox.confirm(
      `确定将成员「${m.realName}」移出「${selectedRole.value.name}」角色吗？`,
      '移出角色成员',
      { confirmButtonText: '确认移出', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }
  await roleApi.removeMember(selectedRole.value.id, m.id)
  ElMessage.success(`已将「${m.realName}」移出该角色`)
  await Promise.all([loadRoles(true), loadMembers(), auth.fetchMe()])
}

function openUserPermDrawer(m: RoleMemberDTO) {
  permDrawerUser.value = { id: m.id, realName: m.realName, username: m.username }
  permDrawerOpen.value = true
}

onMounted(async () => {
  await loadRoles(false)
})
</script>

<template>
  <div class="roles-page">
    <!-- Top Bar -->
    <div class="page-topbar">
      <div class="topbar-left">
        <div class="page-title">
          <el-icon class="text-blue-600"><Lock /></el-icon>
          <span>角色与权限</span>
        </div>
        <span class="page-sub">支持多角色并集授权 · 按菜单、操作与敏感凭据灵活配置 · 修改即时生效</span>
      </div>
      <div class="topbar-actions">
        <el-button size="small" :icon="Refresh" :loading="loadingRoles" @click="loadRoles(true)">
          刷新
        </el-button>
        <el-button size="small" type="primary" :icon="Plus" @click="openCreateRole()">
          新建角色
        </el-button>
      </div>
    </div>

    <!-- Split Workspace -->
    <div class="roles-workspace" v-loading="loadingRoles && roles.length === 0">
      <!-- Left: Roles Rail -->
      <aside class="roles-rail">
        <div class="rail-search">
          <el-input
            v-model="roleKeyword"
            size="small"
            clearable
            placeholder="搜索角色名称或编码..."
            :prefix-icon="Search"
          />
        </div>

        <div class="rail-list">
          <div
            v-for="r in filteredRoles"
            :key="r.id"
            class="role-card"
            :class="{ 'is-active': r.id === selectedRoleId }"
            @click="selectRole(r)"
          >
            <div class="role-card-head">
              <div class="role-card-title">
                <span class="role-dot" :style="{ background: r.color }" />
                <span class="role-name">{{ r.name }}</span>
                <span v-if="r.isSuperAdmin" class="mini-tag is-super">超管</span>
                <span v-else-if="r.isSystem" class="mini-tag is-sys">内置</span>
              </div>
              <div class="role-card-actions" @click.stop>
                <el-tooltip content="复制此角色权限新建" placement="top">
                  <button type="button" class="icon-btn" @click="openCreateRole(r)">
                    <el-icon :size="13"><CopyDocument /></el-icon>
                  </button>
                </el-tooltip>
                <el-tooltip
                  v-if="!r.isSuperAdmin || auth.isSuperAdmin"
                  content="编辑角色信息"
                  placement="top"
                >
                  <button type="button" class="icon-btn" @click="openEditRole(r)">
                    <el-icon :size="13"><Edit /></el-icon>
                  </button>
                </el-tooltip>
                <el-tooltip
                  v-if="!r.isSystem && !r.isSuperAdmin"
                  :content="r.userCount > 0 ? '请先移出该角色下成员再删除' : '删除角色'"
                  placement="top"
                >
                  <button
                    type="button"
                    class="icon-btn is-danger"
                    :disabled="r.userCount > 0"
                    @click="handleDeleteRole(r)"
                  >
                    <el-icon :size="13"><Delete /></el-icon>
                  </button>
                </el-tooltip>
              </div>
            </div>
            <div class="role-card-meta">
              <span>{{ r.isSuperAdmin ? '全部权限' : `${r.permissions.length} 项权限` }}</span>
              <span>·</span>
              <span>{{ r.userCount }} 位成员</span>
            </div>
          </div>

          <div v-if="filteredRoles.length === 0" class="rail-empty">未找到匹配角色</div>
        </div>
      </aside>

      <!-- Right: Detail Panel -->
      <main class="role-detail">
        <div v-if="!selectedRole" class="detail-empty">请从左侧选择一个角色进行配置</div>

        <template v-else>
          <!-- Role Header -->
          <div class="detail-head">
            <div class="detail-head-info">
              <div class="detail-head-title">
                <span class="role-dot-lg" :style="{ background: selectedRole.color }" />
                <span class="detail-name">{{ selectedRole.name }}</span>
                <span class="detail-code font-mono-code">{{ selectedRole.code }}</span>
                <span v-if="selectedRole.isSuperAdmin" class="mini-tag is-super">系统最高权限</span>
                <span v-else-if="selectedRole.isSystem" class="mini-tag is-sys">系统内置</span>
              </div>
              <div class="detail-desc">
                {{ selectedRole.description || '暂无角色说明，可点击右侧编辑补充适用场景' }}
              </div>
            </div>

            <div class="detail-head-actions">
              <el-button size="small" :icon="CopyDocument" @click="openCreateRole(selectedRole)">
                复制角色
              </el-button>
              <el-button
                v-if="canEditSelectedRoleInfo"
                size="small"
                :icon="Edit"
                @click="openEditRole(selectedRole)"
              >
                编辑信息
              </el-button>
              <el-button
                v-if="hasPresetTemplate"
                size="small"
                :icon="RefreshLeft"
                :loading="savingPerms"
                @click="handleResetDefault"
              >
                恢复默认权限
              </el-button>
            </div>
          </div>

          <!-- Sub-tabs -->
          <div class="detail-tabs">
            <button
              type="button"
              class="detail-tab"
              :class="{ 'is-active': activeTab === 'permissions' }"
              @click="activeTab = 'permissions'"
            >
              <el-icon :size="14"><Lock /></el-icon>
              <span>功能权限</span>
              <span class="tab-badge">
                {{ isSelectedSuperAdmin ? ALL_PERMISSION_CODES.length : draftPermissions.length }}/{{ ALL_PERMISSION_CODES.length }}
              </span>
            </button>
            <button
              type="button"
              class="detail-tab"
              :class="{ 'is-active': activeTab === 'members' }"
              @click="activeTab = 'members'"
            >
              <el-icon :size="14"><User /></el-icon>
              <span>角色成员</span>
              <span class="tab-badge">{{ selectedRole.userCount }}</span>
            </button>
          </div>

          <!-- Tab 1: Permissions Tree -->
          <div v-if="activeTab === 'permissions'" class="perm-pane">
            <div v-if="isSelectedSuperAdmin" class="super-banner">
              <el-icon><Lock /></el-icon>
              <span>
                「{{ selectedRole.name }}」为系统内置超级管理员角色，自动锁定拥有全部功能权限（含后续版本新增模块），无需手动勾选。如需细分权限，请编辑其他角色或新建自定义角色。
              </span>
            </div>

            <!-- Toolbar -->
            <div class="perm-toolbar">
              <div class="perm-toolbar-left">
                <el-input
                  v-model="permKeyword"
                  size="small"
                  clearable
                  placeholder="搜索权限点名称、说明或编码..."
                  :prefix-icon="Search"
                  class="w-60"
                />
                <el-radio-group v-model="permFilter" size="small">
                  <el-radio-button value="all">全部</el-radio-button>
                  <el-radio-button value="checked">已勾选</el-radio-button>
                  <el-radio-button value="high">高敏权限</el-radio-button>
                </el-radio-group>
              </div>

              <div v-if="!isSelectedSuperAdmin" class="perm-toolbar-right">
                <el-button size="small" text @click="selectViewOnlyPermissions">仅查看权限</el-button>
                <el-button size="small" text @click="selectAllPermissions">全选</el-button>
                <el-button size="small" text @click="clearAllPermissions">清空</el-button>
                <span v-if="permDiff.dirty" class="diff-chip">
                  <span v-if="permDiff.added > 0" class="text-emerald-600">+{{ permDiff.added }}</span>
                  <span v-if="permDiff.added > 0 && permDiff.removed > 0"> / </span>
                  <span v-if="permDiff.removed > 0" class="text-rose-600">-{{ permDiff.removed }}</span>
                  未保存
                </span>
                <el-button v-if="permDiff.dirty" size="small" @click="discardDraft">放弃更改</el-button>
                <el-button
                  size="small"
                  type="primary"
                  :icon="Check"
                  :disabled="!permDiff.dirty"
                  :loading="savingPerms"
                  @click="savePermissions"
                >
                  保存权限配置
                </el-button>
              </div>
            </div>

            <!-- Permission Domain Cards -->
            <div class="perm-scroll">
              <div v-if="filteredCatalog.length === 0" class="perm-empty">
                当前筛选条件下没有匹配的权限项
              </div>

              <section
                v-for="domain in filteredCatalog"
                :key="domain.key"
                class="domain-card"
              >
                <header class="domain-card-head">
                  <div class="domain-head-left">
                    <el-checkbox
                      :model-value="isSelectedSuperAdmin ? true : isDomainAllChecked(domain)"
                      :indeterminate="!isSelectedSuperAdmin && isDomainIndeterminate(domain)"
                      :disabled="isSelectedSuperAdmin"
                      @change="(val: unknown) => toggleDomain(domain, Boolean(val))"
                    >
                      <span class="domain-label">{{ domain.label }}</span>
                    </el-checkbox>
                    <span class="domain-desc">{{ domain.description }}</span>
                  </div>
                  <span class="domain-count">
                    已选 {{ isSelectedSuperAdmin ? domainAllCodes(domain).length : domainSelectedCount(domain) }} /
                    {{ domainAllCodes(domain).length }}
                  </span>
                </header>

                <div class="domain-modules">
                  <div v-for="mod in domain.modules" :key="mod.key" class="module-row">
                    <div class="module-name">{{ mod.label }}</div>
                    <div class="perm-grid">
                      <div
                        v-for="item in mod.items"
                        :key="item.code"
                        role="checkbox"
                        :aria-checked="isSelectedSuperAdmin || draftSet.has(item.code)"
                        :aria-disabled="isSelectedSuperAdmin"
                        :tabindex="isSelectedSuperAdmin ? -1 : 0"
                        class="perm-item"
                        :class="{
                          'is-checked': isSelectedSuperAdmin || draftSet.has(item.code),
                          'is-disabled': isSelectedSuperAdmin,
                          'is-high-risk': item.risk === 'high'
                        }"
                        @click="togglePermission(item.code, !draftSet.has(item.code))"
                        @keydown.space.prevent="togglePermission(item.code, !draftSet.has(item.code))"
                        @keydown.enter.prevent="togglePermission(item.code, !draftSet.has(item.code))"
                      >
                        <div class="perm-item-top">
                          <span
                            class="perm-check-box"
                            :class="{
                              'is-checked': isSelectedSuperAdmin || draftSet.has(item.code),
                              'is-disabled': isSelectedSuperAdmin,
                              'is-high-risk': item.risk === 'high'
                            }"
                          >
                            <el-icon
                              v-if="isSelectedSuperAdmin || draftSet.has(item.code)"
                              :size="11"
                            >
                              <Check />
                            </el-icon>
                          </span>
                          <span class="perm-item-label">{{ item.label }}</span>
                          <span v-if="item.kind === 'page'" class="kind-pill is-page">页面</span>
                          <span v-if="item.risk === 'high'" class="risk-pill is-high">高敏</span>
                          <span v-else-if="item.risk === 'medium'" class="risk-pill is-medium">中敏</span>
                        </div>
                        <div class="perm-item-desc">{{ item.description }}</div>
                        <div v-if="item.dependsOn?.length" class="perm-item-dep">
                          依赖：{{ item.dependsOn.map(getPermissionLabel).join('、') }}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>

          <!-- Tab 2: Role Members -->
          <div v-else class="members-pane">
            <div class="members-toolbar">
              <el-input
                v-model="memberKeyword"
                size="small"
                clearable
                placeholder="搜索成员姓名或账号..."
                :prefix-icon="Search"
                class="w-60"
              />
              <el-tooltip
                v-if="!canEditSelectedMembers"
                content="仅超级管理员可调整超级管理员角色成员"
                placement="top"
              >
                <span>
                  <el-button size="small" type="primary" :icon="Plus" disabled>
                    添加成员到此角色
                  </el-button>
                </span>
              </el-tooltip>
              <el-button
                v-else
                size="small"
                type="primary"
                :icon="Plus"
                @click="openAddMembersDialog"
              >
                添加成员到此角色
              </el-button>
            </div>

            <div class="members-table-wrap" v-loading="loadingMembers">
              <table class="pm-grid-table w-full">
                <thead>
                  <tr>
                    <th style="width: 180px">成员</th>
                    <th style="width: 140px">账号</th>
                    <th style="width: 90px">状态</th>
                    <th>所拥有的全部角色</th>
                    <th style="width: 170px">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-if="filteredMembers.length === 0">
                    <td colspan="5" class="members-empty">
                      {{ memberKeyword ? '未找到匹配成员' : '该角色暂未绑定成员，可点击右上角添加' }}
                    </td>
                  </tr>
                  <tr v-for="m in filteredMembers" :key="m.id">
                    <td class="pm-grid-cell">
                      <div class="flex items-center gap-2">
                        <span class="member-avatar">{{ m.realName.slice(0, 1) }}</span>
                        <span class="font-medium text-slate-800">{{ m.realName }}</span>
                        <span v-if="m.id === auth.user?.id" class="self-pill">我</span>
                      </div>
                    </td>
                    <td class="pm-grid-cell font-mono-code text-xs text-slate-600">
                      {{ m.username }}
                    </td>
                    <td class="pm-grid-cell">
                      <span
                        class="status-pill"
                        :class="m.isActive ? 'is-active' : 'is-inactive'"
                      >
                        {{ m.isActive ? '启用' : '停用' }}
                      </span>
                    </td>
                    <td class="pm-grid-cell">
                      <div class="flex flex-wrap gap-1.5">
                        <span
                          v-for="r in m.roles"
                          :key="r.id"
                          class="role-badge-sm"
                          :style="{
                            color: r.color,
                            backgroundColor: `${r.color}14`,
                            borderColor: `${r.color}38`
                          }"
                        >
                          <span class="role-dot-xs" :style="{ background: r.color }" />
                          {{ r.name }}
                        </span>
                      </div>
                    </td>
                    <td class="pm-grid-cell">
                      <div class="asset-action-group">
                        <el-button link type="primary" size="small" :icon="View" @click="openUserPermDrawer(m)">
                          生效权限
                        </el-button>
                        <el-button
                          v-if="canEditSelectedMembers"
                          link
                          type="danger"
                          size="small"
                          :disabled="selectedRole.isSuperAdmin && m.id === auth.user?.id"
                          @click="handleRemoveMember(m)"
                        >
                          移出
                        </el-button>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>
      </main>
    </div>

    <!-- Create / Edit Role Drawer -->
    <AppDrawer
      v-model="roleDialogVisible"
      :title="editingRoleId ? '编辑角色信息' : '新建角色'"
      size="sm"
      mode="form"
    >
      <el-form label-position="top" @submit.prevent="submitRoleForm">
        <el-form-item label="角色名称" required>
          <el-input v-model="roleForm.name" maxlength="64" placeholder="例如：测试工程师、实施顾问、客户经理" />
        </el-form-item>

        <el-form-item v-if="!editingRoleId" label="基于已有角色复制权限（可选）">
          <el-select
            v-model="roleForm.copyFromRoleId"
            clearable
            placeholder="不复制（创建空白角色后再按需勾选）"
            class="w-full"
          >
            <el-option
              v-for="r in roles"
              :key="r.id"
              :label="`${r.name}（${r.isSuperAdmin ? '全部权限' : `${r.permissions.length} 项权限`}）`"
              :value="r.id"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="角色说明">
          <el-input
            v-model="roleForm.description"
            type="textarea"
            :rows="2"
            maxlength="255"
            placeholder="简述该角色的适用岗位与职责边界"
          />
        </el-form-item>

        <div class="grid grid-cols-2 gap-3">
          <el-form-item label="标识色">
            <div class="color-swatches">
              <button
                v-for="c in PRESET_COLORS"
                :key="c"
                type="button"
                class="color-swatch"
                :class="{ 'is-active': roleForm.color === c }"
                :style="{ background: c }"
                @click="roleForm.color = c"
              />
            </div>
          </el-form-item>

          <el-form-item label="展示排序（越小越靠前）">
            <el-input-number v-model="roleForm.sortOrder" :min="0" :max="9999" :step="10" class="w-full" />
          </el-form-item>
        </div>

        <el-form-item v-if="!editingRoleId" label="角色编码（选填，留空自动生成）">
          <el-input
            v-model="roleForm.code"
            maxlength="64"
            placeholder="例如：QA_ENGINEER（大写字母、数字、下划线）"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="roleDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingRole" @click="submitRoleForm">
          {{ editingRoleId ? '保存修改' : '确认创建' }}
        </el-button>
      </template>
    </AppDrawer>

    <!-- Add Members to Role Dialog -->
    <AppDialog
      v-model="addMemberDialogVisible"
      :title="`添加成员到「${selectedRole?.name || ''}」`"
      size="xs"
      mode="form"
    >
      <div v-if="addableUsers.length === 0" class="py-6 text-center text-xs text-slate-400">
        所有团队成员都已在该角色中
      </div>
      <el-form v-else label-position="top">
        <el-form-item label="选择要加入该角色的成员（支持多选搜索）">
          <el-select
            v-model="addingMemberIds"
            multiple
            filterable
            collapse-tags
            collapse-tags-tooltip
            placeholder="搜索并选择成员..."
            class="w-full"
          >
            <el-option
              v-for="u in addableUsers"
              :key="u.id"
              :label="`${u.realName} (${u.username})${u.isActive ? '' : ' [已停用]'}`"
              :value="u.id"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addMemberDialogVisible = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="addingMemberIds.length === 0"
          :loading="addingMembers"
          @click="confirmAddMembers"
        >
          确认添加（{{ addingMemberIds.length }}）
        </el-button>
      </template>
    </AppDialog>

    <!-- User Effective Permissions Drawer -->
    <UserPermissionsDrawer
      v-model="permDrawerOpen"
      :user-id="permDrawerUser?.id ?? null"
      :user-name="permDrawerUser?.realName"
      :username="permDrawerUser?.username"
    />
  </div>
</template>

<style scoped>
.roles-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #f8fafc;
  overflow: hidden;
}
.page-topbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  background: #fff;
  border-bottom: 1px solid #e2e8f0;
}
.topbar-left {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.page-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 15px;
  font-weight: 600;
  color: #0f172a;
}
.page-sub {
  font-size: 12px;
  color: #64748b;
}
.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.roles-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

/* Left rail */
.roles-rail {
  width: 256px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-right: 1px solid #e2e8f0;
  min-height: 0;
}
.rail-search {
  flex-shrink: 0;
  padding: 10px 12px;
  border-bottom: 1px solid #f1f5f9;
}
.rail-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
}
.role-card {
  margin-bottom: 6px;
  padding: 10px 11px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: #fff;
  cursor: pointer;
  transition: all 0.14s ease;
}
.role-card:last-child {
  margin-bottom: 0;
}
.role-card:hover {
  background: #f8fafc;
  border-color: #e2e8f0;
}
.role-card.is-active {
  background: #eff6ff;
  border-color: #bfdbfe;
}
.role-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.role-card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.role-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}
.role-name {
  font-size: 13px;
  font-weight: 600;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-tag {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  font-weight: 600;
  flex-shrink: 0;
}
.mini-tag.is-super {
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
.mini-tag.is-sys {
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
}
.role-card-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.role-card:hover .role-card-actions,
.role-card.is-active .role-card-actions {
  opacity: 1;
}
.icon-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: #64748b;
  border-radius: 4px;
  cursor: pointer;
}
.icon-btn:hover:not(:disabled) {
  background: #e2e8f0;
  color: #0f172a;
}
.icon-btn.is-danger:hover:not(:disabled) {
  background: #fee2e2;
  color: #dc2626;
}
.icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.role-card-meta {
  margin-top: 5px;
  padding-left: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #64748b;
}
.rail-empty {
  padding: 32px 12px;
  text-align: center;
  font-size: 12px;
  color: #94a3b8;
}

/* Right detail */
.role-detail {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.detail-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  font-size: 13px;
}
.detail-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 20px 10px;
  background: #fff;
  border-bottom: 1px solid #f1f5f9;
}
.detail-head-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.role-dot-lg {
  width: 10px;
  height: 10px;
  border-radius: 999px;
}
.detail-name {
  font-size: 16px;
  font-weight: 600;
  color: #0f172a;
}
.detail-code {
  font-size: 11.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: #475569;
}
.detail-desc {
  margin-top: 4px;
  font-size: 12px;
  color: #64748b;
}
.detail-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.detail-tabs {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 20px;
  background: #fff;
  border-bottom: 1px solid #e2e8f0;
}
.detail-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
}
.detail-tab:hover {
  color: #0f172a;
}
.detail-tab.is-active {
  color: #2563eb;
  border-bottom-color: #2563eb;
}
.tab-badge {
  font-size: 11px;
  padding: 0 6px;
  line-height: 18px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
}
.detail-tab.is-active .tab-badge {
  background: #dbeafe;
  color: #1d4ed8;
}

/* Permissions pane */
.perm-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.super-banner {
  flex-shrink: 0;
  margin: 12px 20px 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.perm-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 20px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
}
.perm-toolbar-left,
.perm-toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.diff-chip {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #92400e;
  font-weight: 500;
}
.perm-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px 32px;
}
.perm-empty {
  padding: 48px 16px;
  text-align: center;
  color: #94a3b8;
  font-size: 13px;
}
.domain-card {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  margin-bottom: 14px;
}
.domain-card:last-child {
  margin-bottom: 0;
}
.domain-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  border-radius: 10px 10px 0 0;
}
.domain-head-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.domain-label {
  font-size: 13.5px;
  font-weight: 600;
  color: #0f172a;
}
.domain-desc {
  font-size: 12px;
  color: #64748b;
}
.domain-count {
  font-size: 11.5px;
  font-weight: 500;
  color: #475569;
  white-space: nowrap;
}
.domain-modules {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.module-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.module-name {
  font-size: 11.5px;
  font-weight: 600;
  color: #64748b;
}
.perm-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 8px;
}
.perm-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #e2e8f0;
  background: #fff;
  cursor: pointer;
  user-select: none;
  transition: border-color 0.13s ease, background-color 0.13s ease, box-shadow 0.13s ease;
}
.perm-item:hover:not(.is-disabled) {
  border-color: #93c5fd;
  background: #f8fbff;
}
.perm-item:focus-visible {
  outline: 2px solid #3b82f6;
  outline-offset: 1px;
}
.perm-item.is-checked {
  border-color: #93c5fd;
  background: #eff6ff;
}
.perm-item.is-checked.is-high-risk {
  border-color: #fca5a5;
  background: #fff5f5;
}
.perm-item.is-disabled {
  cursor: not-allowed;
  opacity: 0.78;
}
.perm-item-top {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.perm-check-box {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  border: 1.5px solid #cbd5e1;
  background: #fff;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.12s ease;
}
.perm-check-box.is-checked {
  background: #2563eb;
  border-color: #2563eb;
}
.perm-check-box.is-checked.is-high-risk {
  background: #dc2626;
  border-color: #dc2626;
}
.perm-check-box.is-disabled {
  opacity: 0.6;
}
.perm-item-label {
  font-size: 12.5px;
  font-weight: 600;
  color: #0f172a;
}
.kind-pill {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  font-weight: 500;
}
.kind-pill.is-page {
  color: #0369a1;
  background: #e0f2fe;
}
.risk-pill {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  font-weight: 600;
}
.risk-pill.is-high {
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
.risk-pill.is-medium {
  color: #b45309;
  background: #fffbeb;
  border: 1px solid #fde68a;
}
.perm-item-desc {
  padding-left: 20px;
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.45;
}
.perm-item-dep {
  padding-left: 20px;
  font-size: 11px;
  color: #94a3b8;
}

/* Members pane */
.members-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.members-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 20px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
}
.members-table-wrap {
  flex: 1;
  overflow: auto;
  padding: 14px 20px 24px;
}
.members-table-wrap table {
  min-width: 680px;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  border-collapse: separate;
  border-spacing: 0;
  overflow: hidden;
}
.members-table-wrap th {
  padding: 9px 12px;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  text-align: left;
}
.members-table-wrap td {
  padding: 10px 12px;
  border-bottom: 1px solid #f1f5f9;
  font-size: 12.5px;
}
.members-table-wrap tr:last-child td {
  border-bottom: none;
}
.members-empty {
  padding: 36px 12px !important;
  text-align: center;
  color: #94a3b8;
}
.member-avatar {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
}
.self-pill {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 4px;
  background: #dbeafe;
  color: #1d4ed8;
  font-weight: 600;
}
.status-pill {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  font-weight: 500;
  white-space: nowrap;
}
.status-pill.is-active {
  color: #15803d;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
}
.status-pill.is-inactive {
  color: #64748b;
  background: #f1f5f9;
  border: 1px solid #cbd5e1;
}
.role-badge-sm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}
.role-dot-xs {
  width: 5px;
  height: 5px;
  border-radius: 999px;
}

.color-swatches {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.color-swatch {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.12s ease;
}
.color-swatch:hover {
  transform: scale(1.1);
}
.color-swatch.is-active {
  border-color: #0f172a;
  box-shadow: 0 0 0 2px #fff inset;
}
</style>
