<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, CircleCheck, CircleClose, Key, Plus, Refresh } from '@element-plus/icons-vue'
import type {
  HuaweiObsAccessMode,
  HuaweiObsAcl,
  HuaweiObsConfigDTO,
  HuaweiObsTestResultDTO,
  ProjectCategory,
  ProjectDTO,
  UserDTO,
  UserRole,
  WorkItemStatusConfig,
  WorkItemTypeConfig,
  YunxiaoEnterpriseConfigDTO
} from '@proj-manager/shared'
import { applyWorkItemMeta } from '@proj-manager/shared'
import { apiTokenApi, authApi, projectApi, storageApi, userApi, workItemMetaApi, yunxiaoApi } from '@/api'
import type { ApiTokenDTO } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'

const auth = useAuthStore()
const workspace = useWorkspaceStore()

const activeTab = ref(auth.isAdmin ? 'projects' : 'profile')

// Projects
const projects = ref<ProjectDTO[]>([])
const loadingProjects = ref(false)
const projectDialogVisible = ref(false)
const editingProjectId = ref<number | null>(null)
const projectForm = reactive({
  name: '',
  category: 'CUSTOMER' as ProjectCategory,
  color: '#2563eb',
  sortOrder: 100,
  dingtalkWebhook: '',
  dingtalkSecret: ''
})

// Users
const users = ref<UserDTO[]>([])
const loadingUsers = ref(false)
const userDialogVisible = ref(false)
const editingUserId = ref<number | null>(null)
const userForm = reactive({
  username: '',
  realName: '',
  password: '',
  role: 'MEMBER' as UserRole,
  kind: 'HUMAN' as 'HUMAN' | 'AGENT'
})

// API 令牌（MCP / CLI / Agent 用）
const tokens = ref<ApiTokenDTO[]>([])
const loadingTokens = ref(false)
const tokenDialogVisible = ref(false)
const tokenForm = reactive({ name: '', expiresInDays: 90 })
const newTokenPlain = ref('')

async function loadTokens() {
  loadingTokens.value = true
  try {
    tokens.value = await apiTokenApi.list()
  } catch {
    ElMessage.error('读取令牌失败')
  } finally {
    loadingTokens.value = false
  }
}

function openCreateToken() {
  tokenForm.name = ''
  tokenForm.expiresInDays = 90
  newTokenPlain.value = ''
  tokenDialogVisible.value = true
}

async function createToken() {
  if (!tokenForm.name.trim()) {
    ElMessage.warning('请填写令牌用途')
    return
  }
  try {
    const res = await apiTokenApi.create({
      name: tokenForm.name.trim(),
      expiresInDays: tokenForm.expiresInDays || undefined
    })
    newTokenPlain.value = res.token
    await loadTokens()
    ElMessage.success('令牌已创建，请立即复制')
  } catch (err: unknown) {
    ElMessage.error((err as { response?: { data?: { message?: string } } })?.response?.data?.message || '创建失败')
  }
}

async function copyToken() {
  try {
    await navigator.clipboard.writeText(newTokenPlain.value)
    ElMessage.success('已复制到剪贴板')
  } catch {
    ElMessage.warning('复制失败，请手动选中复制')
  }
}

async function revokeToken(row: ApiTokenDTO) {
  try {
    await ElMessageBox.confirm(
      `吊销后使用该令牌的 Agent / 脚本会立即失效，确定吊销「${row.name}」？`,
      '吊销令牌',
      { type: 'warning', confirmButtonText: '吊销', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    await apiTokenApi.revoke(row.id)
    await loadTokens()
    ElMessage.success('已吊销')
  } catch (err: unknown) {
    ElMessage.error((err as { response?: { data?: { message?: string } } })?.response?.data?.message || '吊销失败')
  }
}

// Work item meta（工作项类型 / 完成状态，可配）
const metaLoading = ref(false)
const metaSaving = ref(false)
const typeRows = ref<WorkItemTypeConfig[]>([])
const statusRows = ref<WorkItemStatusConfig[]>([])

const NEUTRAL_COLORS = {
  color: '#475569',
  bgColor: '#f8fafc',
  borderColor: '#cbd5e1',
  dotColor: '#64748b'
}

async function loadWorkItemMetaConfig() {
  metaLoading.value = true
  try {
    const config = await workItemMetaApi.get()
    typeRows.value = config.types.map((t) => ({ ...t }))
    statusRows.value = config.statuses.map((st) => ({ ...st }))
  } catch {
    ElMessage.error('读取工作项配置失败')
  } finally {
    metaLoading.value = false
  }
}

function moveRow<T>(rows: T[], index: number, delta: number) {
  const target = index + delta
  if (target < 0 || target >= rows.length) return
  const [row] = rows.splice(index, 1)
  rows.splice(target, 0, row)
}

function addTypeRow() {
  typeRows.value.push({
    code: `TYPE_${String(Date.now()).slice(-5)}`,
    label: `新类型${typeRows.value.length + 1}`,
    ...NEUTRAL_COLORS,
    enabled: true
  })
}

function addStatusRow() {
  statusRows.value.push({
    code: `STATUS_${String(Date.now()).slice(-5)}`,
    label: `新状态${statusRows.value.length + 1}`,
    ...NEUTRAL_COLORS,
    enabled: true,
    closed: false,
    showOnKanban: true
  })
}

async function saveWorkItemMetaConfig() {
  metaSaving.value = true
  try {
    const res = await workItemMetaApi.save({
      types: typeRows.value,
      statuses: statusRows.value
    })
    applyWorkItemMeta(res.config)
    ElMessage.success('配置已保存，页面即将刷新')
    setTimeout(() => window.location.reload(), 600)
  } catch (err: unknown) {
    const message =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message || '保存失败'
    ElMessage.error(message)
  } finally {
    metaSaving.value = false
  }
}

// Profile & Password
const profileForm = reactive({
  realName: auth.user?.realName || ''
})
const pwdForm = reactive({
  oldPassword: '',
  newPassword: '',
  confirmPassword: ''
})
const savingProfile = ref(false)
const savingPwd = ref(false)

// Yunxiao Enterprise Config & Binding
const yunxiaoConfig = reactive<YunxiaoEnterpriseConfigDTO>({
  apiBaseUrl: 'https://openapi-rdc.aliyuncs.com',
  defaultOrgId: '',
  defaultOrgName: ''
})
const loadingYunxiaoConfig = ref(false)
const savingYunxiaoConfig = ref(false)
const reverifyingYunxiao = ref(false)
const yunxiaoBindDialogVisible = ref(false)
const bindingTargetUser = ref<UserDTO | null>(null)

// Huawei OBS Config
const HUAWEI_OBS_ENDPOINTS = [
  { label: '华北-北京四 (cn-north-4)', value: 'obs.cn-north-4.myhuaweicloud.com' },
  { label: '华北-北京一 (cn-north-1)', value: 'obs.cn-north-1.myhuaweicloud.com' },
  { label: '华东-上海一 (cn-east-3)', value: 'obs.cn-east-3.myhuaweicloud.com' },
  { label: '华东-上海二 (cn-east-2)', value: 'obs.cn-east-2.myhuaweicloud.com' },
  { label: '华南-广州 (cn-south-1)', value: 'obs.cn-south-1.myhuaweicloud.com' },
  { label: '西南-贵阳一 (cn-southwest-2)', value: 'obs.cn-southwest-2.myhuaweicloud.com' },
  { label: '华北-乌兰察布一 (cn-north-9)', value: 'obs.cn-north-9.myhuaweicloud.com' }
]
const obsMeta = ref<HuaweiObsConfigDTO | null>(null)
const obsForm = reactive({
  enabled: false,
  endpoint: 'obs.cn-north-4.myhuaweicloud.com',
  bucket: '',
  pathPrefix: 'gridflow/work-items',
  customDomain: '',
  acl: 'none' as HuaweiObsAcl,
  accessMode: 'public' as HuaweiObsAccessMode,
  accessKeyId: '',
  secretAccessKey: '',
  clearKeys: false
})
const loadingObsConfig = ref(false)
const savingObsConfig = ref(false)
const testingObs = ref(false)
const obsTestResult = ref<HuaweiObsTestResultDTO | null>(null)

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

async function loadProjects() {
  loadingProjects.value = true
  try {
    projects.value = await projectApi.list(true)
  } finally {
    loadingProjects.value = false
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

function openCreateProject() {
  editingProjectId.value = null
  Object.assign(projectForm, {
    name: '',
    category: 'CUSTOMER',
    color: PRESET_COLORS[projects.value.length % PRESET_COLORS.length],
    sortOrder: (projects.value.length + 1) * 10,
    dingtalkWebhook: '',
    dingtalkSecret: ''
  })
  projectDialogVisible.value = true
}

function openEditProject(p: ProjectDTO) {
  editingProjectId.value = p.id
  Object.assign(projectForm, {
    name: p.name,
    category: p.category,
    color: p.color,
    sortOrder: p.sortOrder,
    dingtalkWebhook: p.dingtalkWebhook || '',
    dingtalkSecret: p.dingtalkSecret || ''
  })
  projectDialogVisible.value = true
}

async function saveProject() {
  if (!projectForm.name.trim()) {
    ElMessage.warning('请输入项目名称')
    return
  }
  const payload = {
    name: projectForm.name.trim(),
    category: projectForm.category,
    color: projectForm.color,
    sortOrder: projectForm.sortOrder,
    dingtalkWebhook: projectForm.dingtalkWebhook.trim() || null,
    dingtalkSecret: projectForm.dingtalkSecret.trim() || null
  }
  if (editingProjectId.value) {
    await projectApi.update(editingProjectId.value, payload)
    ElMessage.success('项目信息已更新')
  } else {
    await projectApi.create(payload)
    ElMessage.success('项目已创建')
  }
  projectDialogVisible.value = false
  await Promise.all([loadProjects(), workspace.refreshProjects()])
}

async function toggleProjectArchive(p: ProjectDTO) {
  await projectApi.update(p.id, { isArchived: !p.isArchived })
  ElMessage.success(p.isArchived ? '已取消归档' : '项目已归档')
  await Promise.all([loadProjects(), workspace.refreshProjects()])
}

async function removeProject(p: ProjectDTO) {
  await ElMessageBox.confirm(`确定删除项目「${p.name}」吗？`, '删除确认', { type: 'warning' })
  await projectApi.remove(p.id)
  ElMessage.success('项目已删除')
  await Promise.all([loadProjects(), workspace.refreshProjects()])
}

function openCreateUser() {
  editingUserId.value = null
  Object.assign(userForm, {
    username: '',
    realName: '',
    password: '',
    role: 'MEMBER',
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
    role: u.role,
    kind: u.kind || 'HUMAN'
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
  if (!userForm.realName.trim()) {
    ElMessage.warning('请填写成员姓名')
    return
  }
  if (editingUserId.value) {
    if (!userForm.username.trim()) {
      ElMessage.warning('请填写登录账号')
      return
    }
    await userApi.update(editingUserId.value, {
      realName: userForm.realName.trim(),
      username: userForm.username.trim(),
      role: userForm.role,
      kind: userForm.kind
    })
    ElMessage.success('成员信息已更新')
  } else {
    const res = await userApi.create({
      username: userForm.username.trim() || undefined,
      realName: userForm.realName.trim(),
      password: userForm.password || undefined,
      role: userForm.role,
      kind: userForm.kind
    })
    ElMessage.success(
      `已创建成员「${res.user.realName}」，账号：${res.user.username}，初始密码：${res.initialPassword}`
    )
  }
  userDialogVisible.value = false
  await Promise.all([loadUsers(), workspace.refreshUsers()])
}

async function toggleUserRole(u: UserDTO) {
  const nextRole: UserRole = u.role === 'ADMIN' ? 'MEMBER' : 'ADMIN'
  await userApi.update(u.id, { role: nextRole })
  ElMessage.success(`已将 ${u.realName} 设为${nextRole === 'ADMIN' ? '管理员' : '研发成员'}`)
  await Promise.all([loadUsers(), workspace.refreshUsers()])
}

async function toggleUserActive(u: UserDTO) {
  await userApi.update(u.id, { isActive: !u.isActive })
  ElMessage.success(u.isActive ? '账号已停用' : '账号已启用')
  await Promise.all([loadUsers(), workspace.refreshUsers()])
}

async function resetUserPwd(u: UserDTO) {
  await ElMessageBox.confirm(`确定将「${u.realName}」的密码重置为默认密码吗？`, '重置密码', {
    type: 'warning'
  })
  const res = await userApi.resetPassword(u.id)
  ElMessage.success(`已重置密码为：${res.newPassword}`)
}

async function handleSaveProfile() {
  if (!profileForm.realName.trim()) {
    ElMessage.warning('姓名不能为空')
    return
  }
  savingProfile.value = true
  try {
    await authApi.updateProfile({ realName: profileForm.realName.trim() })
    await auth.fetchMe()
    await workspace.refreshUsers()
    ElMessage.success('个人姓名已更新')
  } finally {
    savingProfile.value = false
  }
}

async function handleChangePassword() {
  if (!pwdForm.oldPassword || !pwdForm.newPassword) {
    ElMessage.warning('请填写原密码和新密码')
    return
  }
  if (pwdForm.newPassword.length < 6) {
    ElMessage.warning('新密码至少 6 位')
    return
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    ElMessage.warning('两次输入的新密码不一致')
    return
  }
  savingPwd.value = true
  try {
    await authApi.changePassword({
      oldPassword: pwdForm.oldPassword,
      newPassword: pwdForm.newPassword
    })
    Object.assign(pwdForm, { oldPassword: '', newPassword: '', confirmPassword: '' })
    ElMessage.success('登录密码已更新')
  } finally {
    savingPwd.value = false
  }
}

async function loadYunxiaoConfig() {
  loadingYunxiaoConfig.value = true
  try {
    const res = await yunxiaoApi.getConfig()
    Object.assign(yunxiaoConfig, res.config)
  } finally {
    loadingYunxiaoConfig.value = false
  }
}

async function handleSaveYunxiaoConfig() {
  if (!yunxiaoConfig.defaultOrgId.trim()) {
    ElMessage.warning('请填写默认云效组织 ID')
    return
  }
  if (!yunxiaoConfig.apiBaseUrl.trim()) {
    ElMessage.warning('请填写云效 OpenAPI 接入点域名')
    return
  }
  savingYunxiaoConfig.value = true
  try {
    const saved = await yunxiaoApi.updateConfig({
      apiBaseUrl: yunxiaoConfig.apiBaseUrl.trim(),
      defaultOrgId: yunxiaoConfig.defaultOrgId.trim(),
      defaultOrgName: yunxiaoConfig.defaultOrgName.trim()
    })
    Object.assign(yunxiaoConfig, saved)
    ElMessage.success('云效企业配置已保存')
  } finally {
    savingYunxiaoConfig.value = false
  }
}

function openSelfYunxiaoBind() {
  bindingTargetUser.value = null
  yunxiaoBindDialogVisible.value = true
}

function openMemberYunxiaoBind(u: UserDTO) {
  bindingTargetUser.value = u
  yunxiaoBindDialogVisible.value = true
}

async function handleYunxiaoBound() {
  await auth.fetchMe()
  if (auth.isAdmin) {
    await Promise.all([loadUsers(), workspace.refreshUsers()])
  }
}

async function handleReverifySelfYunxiao() {
  reverifyingYunxiao.value = true
  try {
    const res = await yunxiaoApi.reverifyBinding()
    await auth.fetchMe()
    ElMessage.success(
      `令牌校验有效：${res.binding.yunxiaoName || res.binding.yunxiaoUsername || res.binding.orgId}`
    )
  } finally {
    reverifyingYunxiao.value = false
  }
}

async function handleUnbindSelfYunxiao() {
  await ElMessageBox.confirm(
    '解除绑定后，「代码管理」与「服务部署」将需要重新输入 PAT 令牌才能访问。确定解绑吗？',
    '解除云效绑定',
    { type: 'warning' }
  )
  await yunxiaoApi.unbind()
  await auth.fetchMe()
  if (auth.isAdmin) {
    await loadUsers()
  }
  ElMessage.success('已解除云效账号绑定')
}

async function handleUnbindMemberYunxiao(u: UserDTO) {
  await ElMessageBox.confirm(`确定解除「${u.realName}」的云效账号绑定吗？`, '解除成员云效绑定', {
    type: 'warning'
  })
  await yunxiaoApi.unbindUser(u.id)
  if (u.id === auth.user?.id) {
    await auth.fetchMe()
  }
  await loadUsers()
  ElMessage.success(`已解除「${u.realName}」的云效绑定`)
}

function formatDateTime(iso: string | null | undefined) {
  if (!iso) return '-'
  return dayjs(iso).format('YYYY-MM-DD HH:mm')
}

async function loadObsConfig() {
  if (!auth.isAdmin) return
  loadingObsConfig.value = true
  try {
    const cfg = await storageApi.getObsConfig()
    obsMeta.value = cfg
    Object.assign(obsForm, {
      enabled: cfg.enabled,
      endpoint: cfg.endpoint || 'obs.cn-north-4.myhuaweicloud.com',
      bucket: cfg.bucket,
      pathPrefix: cfg.pathPrefix || 'gridflow/work-items',
      customDomain: cfg.customDomain,
      acl: cfg.acl,
      accessMode: cfg.accessMode,
      accessKeyId: '',
      secretAccessKey: '',
      clearKeys: false
    })
  } finally {
    loadingObsConfig.value = false
  }
}

async function handleTestObs() {
  obsTestResult.value = null
  testingObs.value = true
  try {
    obsTestResult.value = await storageApi.testObsConfig({
      endpoint: obsForm.endpoint.trim(),
      bucket: obsForm.bucket.trim(),
      pathPrefix: obsForm.pathPrefix.trim(),
      customDomain: obsForm.customDomain.trim(),
      acl: obsForm.acl,
      accessKeyId: obsForm.accessKeyId.trim() || undefined,
      secretAccessKey: obsForm.secretAccessKey.trim() || undefined
    })
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '连通测试请求失败'
    obsTestResult.value = { ok: false, bucketReachable: false, writeVerified: false, message: msg }
  } finally {
    testingObs.value = false
  }
}

async function handleSaveObsConfig() {
  savingObsConfig.value = true
  try {
    const saved = await storageApi.updateObsConfig({
      enabled: obsForm.clearKeys ? false : obsForm.enabled,
      endpoint: obsForm.endpoint.trim(),
      bucket: obsForm.bucket.trim(),
      pathPrefix: obsForm.pathPrefix.trim() || 'gridflow/work-items',
      customDomain: obsForm.customDomain.trim(),
      acl: obsForm.acl,
      accessMode: obsForm.accessMode,
      accessKeyId: obsForm.accessKeyId.trim() || undefined,
      secretAccessKey: obsForm.secretAccessKey.trim() || undefined,
      clearKeys: obsForm.clearKeys || undefined
    })
    obsMeta.value = saved
    obsForm.enabled = saved.enabled
    obsForm.endpoint = saved.endpoint
    obsForm.bucket = saved.bucket
    obsForm.pathPrefix = saved.pathPrefix
    obsForm.customDomain = saved.customDomain
    obsForm.acl = saved.acl
    obsForm.accessMode = saved.accessMode
    obsForm.accessKeyId = ''
    obsForm.secretAccessKey = ''
    obsForm.clearKeys = false
    ElMessage.success('华为云 OBS 对象存储配置已保存')
  } finally {
    savingObsConfig.value = false
  }
}

onMounted(() => {
  profileForm.realName = auth.user?.realName || ''
  loadYunxiaoConfig()
  loadTokens()
  if (auth.isAdmin) {
    loadProjects()
    loadUsers()
    loadObsConfig()
    loadWorkItemMetaConfig()
  }
})
</script>

<template>
  <div class="settings-page">
    <header class="page-header">
      <div class="header-title-line">
        <h1 class="page-title">{{ auth.isAdmin ? '基础管理' : '个人设置' }}</h1>
        <span class="pm-kicker">SYSTEM SETTINGS</span>
      </div>
      <p class="page-sub">
        {{
          auth.isAdmin
            ? '维护项目与客户产线字典、团队成员账号、云效与对象存储配置以及个人安全设置'
            : '管理个人资料、登录密码与阿里云效个人访问令牌（PAT）绑定'
        }}
      </p>
    </header>

    <div class="settings-body">
      <el-tabs v-model="activeTab" class="settings-tabs" :class="{ 'is-single-tab': !auth.isAdmin }">
        <el-tab-pane v-if="auth.isAdmin" label="项目与客户线" name="projects">
          <div class="tab-toolbar">
            <span class="text-xs text-slate-500">共 <strong class="font-mono-code text-slate-700">{{ projects.length }}</strong> 个项目/客户线</span>
            <el-button size="small" type="primary" :icon="Plus" @click="openCreateProject">新建项目</el-button>
          </div>

          <div class="pm-card overflow-hidden">
            <div v-if="loadingProjects && projects.length === 0" class="p-6">
              <el-skeleton :rows="6" animated />
            </div>
            <el-table v-else :data="projects" size="small" :class="{ 'is-dimmed': loadingProjects }">
              <el-table-column label="项目名称" min-width="180">
                <template #default="{ row }">
                  <div class="flex items-center gap-2">
                    <span class="w-2.5 h-2.5 rounded-full inline-block" :style="{ background: row.color }" />
                    <span class="font-medium">{{ row.name }}</span>
                    <el-tag v-if="row.isArchived" size="small" type="info">已归档</el-tag>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="分类" width="120">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.category === 'PRODUCT' ? 'primary' : 'warning'" effect="light">
                    {{ row.category === 'PRODUCT' ? '标准产品' : '客户产线' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="workItemCount" label="需求数" width="90" align="center">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-700">{{ row.workItemCount ?? 0 }}</span>
                </template>
              </el-table-column>
              <el-table-column prop="sortOrder" label="排序" width="80" align="center">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-500">{{ row.sortOrder }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="210" align="right">
                <template #default="{ row }">
                  <el-button size="small" link type="primary" @click="openEditProject(row)">编辑</el-button>
                  <el-button size="small" link type="warning" @click="toggleProjectArchive(row)">
                    {{ row.isArchived ? '恢复' : '归档' }}
                  </el-button>
                  <el-button
                    v-if="(row.workItemCount || 0) === 0"
                    size="small"
                    link
                    type="danger"
                    @click="removeProject(row)"
                  >
                    删除
                  </el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </el-tab-pane>

        <el-tab-pane v-if="auth.isAdmin" label="团队成员" name="users">
          <div class="tab-toolbar">
            <span class="text-xs text-slate-500">管理团队成员账号与管理员角色（共 <strong class="font-mono-code text-slate-700">{{ users.length }}</strong> 人）</span>
            <el-button size="small" type="primary" :icon="Plus" @click="openCreateUser">新增成员</el-button>
          </div>

          <div class="pm-card overflow-hidden">
            <div v-if="loadingUsers && users.length === 0" class="p-6">
              <el-skeleton :rows="6" animated />
            </div>
            <el-table v-else :data="users" size="small" :class="{ 'is-dimmed': loadingUsers }">
              <el-table-column prop="realName" label="姓名" width="140" />
              <el-table-column label="类型" width="90">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.kind === 'AGENT' ? 'warning' : 'info'" effect="plain">
                    {{ row.kind === 'AGENT' ? 'Agent' : '人' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="username" label="登录账号" width="160">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs">{{ row.username }}</span>
                </template>
              </el-table-column>
              <el-table-column label="角色" width="120">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.role === 'ADMIN' ? 'danger' : 'info'" effect="light">
                    {{ row.role === 'ADMIN' ? '管理员' : '研发成员' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="100">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.isActive ? 'success' : 'info'">
                    {{ row.isActive ? '启用中' : '已停用' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="云效账号绑定" min-width="210">
                <template #default="{ row }">
                  <div v-if="row.yunxiaoBinding" class="flex items-center gap-2 flex-wrap">
                    <el-tag size="small" type="success" effect="light">已绑定</el-tag>
                    <span class="text-xs text-slate-700 font-medium">
                      {{ row.yunxiaoBinding.yunxiaoName || row.yunxiaoBinding.yunxiaoUsername || '已验证' }}
                    </span>
                    <span class="font-mono-code text-xs text-slate-400">
                      {{ row.yunxiaoBinding.tokenMask }}
                    </span>
                  </div>
                  <el-tag v-else size="small" type="info" effect="plain">未绑定</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="操作" min-width="320" align="right">
                <template #default="{ row }">
                  <el-button link type="primary" @click="openEditUser(row)">编辑</el-button>
                  <el-button link type="primary" @click="openMemberYunxiaoBind(row)">
                    {{ row.yunxiaoBinding ? '改绑云效' : '绑定云效' }}
                  </el-button>
                  <el-button
                    v-if="row.yunxiaoBinding"
                    link
                    type="danger"
                    @click="handleUnbindMemberYunxiao(row)"
                  >
                    解绑
                  </el-button>
                  <el-button
                    link
                    type="primary"
                    :disabled="row.id === auth.user?.id"
                    @click="toggleUserRole(row)"
                  >
                    {{ row.role === 'ADMIN' ? '降为成员' : '设为管理员' }}
                  </el-button>
                  <el-button link type="warning" @click="resetUserPwd(row)">重置密码</el-button>
                  <el-button
                    link
                    :type="row.isActive ? 'danger' : 'success'"
                    :disabled="row.id === auth.user?.id"
                    @click="toggleUserActive(row)"
                  >
                    {{ row.isActive ? '停用' : '启用' }}
                  </el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </el-tab-pane>

        <el-tab-pane v-if="auth.isAdmin" label="工作项类型与状态" name="work-item-meta">
          <div class="tab-toolbar">
            <span class="text-xs text-slate-500">
              类型与完成状态均可自定义（增删、改名、改色、调序）。
              <strong>REQ / BUG</strong> 与 <strong>UNSCHEDULED / NOT_STARTED / COMPLETED / RELEASED</strong>
              是内置语义锚点，可改名改色，但不能删除或停用（统计与结转规则依赖它们）。
            </span>
            <div class="flex items-center gap-2">
              <el-button size="small" :icon="Refresh" @click="loadWorkItemMetaConfig">重新加载</el-button>
              <el-button size="small" type="primary" :loading="metaSaving" @click="saveWorkItemMetaConfig">
                保存配置
              </el-button>
            </div>
          </div>

          <div class="pm-card p-4">
            <div class="mb-2 flex items-center justify-between">
              <h3 class="text-sm font-semibold text-slate-700">工作项类型（{{ typeRows.length }}）</h3>
              <el-button size="small" :icon="Plus" @click="addTypeRow">新增类型</el-button>
            </div>
            <el-table v-loading="metaLoading" :data="typeRows" size="small">
              <el-table-column label="标识" width="190">
                <template #default="{ row }">
                  <el-input v-model="row.code" size="small" :disabled="row.system" placeholder="如 FEATURE" />
                </template>
              </el-table-column>
              <el-table-column label="名称" min-width="150">
                <template #default="{ row }">
                  <el-input v-model="row.label" size="small" maxlength="20" />
                </template>
              </el-table-column>
              <el-table-column label="颜色" width="110" align="center">
                <template #default="{ row }">
                  <el-color-picker v-model="row.color" size="small" />
                </template>
              </el-table-column>
              <el-table-column label="启用" width="80" align="center">
                <template #default="{ row }">
                  <el-switch v-model="row.enabled" :disabled="row.system" size="small" />
                </template>
              </el-table-column>
              <el-table-column label="顺序" width="110" align="center">
                <template #default="{ $index }">
                  <el-button link size="small" :disabled="$index === 0" @click="moveRow(typeRows, $index, -1)">↑</el-button>
                  <el-button link size="small" :disabled="$index === typeRows.length - 1" @click="moveRow(typeRows, $index, 1)">↓</el-button>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="80" align="right">
                <template #default="{ row, $index }">
                  <el-button link type="danger" size="small" :disabled="row.system" @click="typeRows.splice($index, 1)">
                    删除
                  </el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="pm-card mt-4 p-4">
            <div class="mb-2 flex items-center justify-between">
              <h3 class="text-sm font-semibold text-slate-700">完成状态（{{ statusRows.length }}）</h3>
              <el-button size="small" :icon="Plus" @click="addStatusRow">新增状态</el-button>
            </div>
            <el-table v-loading="metaLoading" :data="statusRows" size="small">
              <el-table-column label="标识" width="180">
                <template #default="{ row }">
                  <el-input v-model="row.code" size="small" :disabled="row.system" placeholder="如 TESTING" />
                </template>
              </el-table-column>
              <el-table-column label="名称" min-width="130">
                <template #default="{ row }">
                  <el-input v-model="row.label" size="small" maxlength="20" />
                </template>
              </el-table-column>
              <el-table-column label="颜色" width="100" align="center">
                <template #default="{ row }">
                  <el-color-picker v-model="row.color" size="small" />
                </template>
              </el-table-column>
              <el-table-column label="视为完成" width="96" align="center">
                <template #default="{ row }">
                  <el-switch v-model="row.closed" size="small" :disabled="row.system" />
                </template>
              </el-table-column>
              <el-table-column label="看板列" width="86" align="center">
                <template #default="{ row }">
                  <el-switch v-model="row.showOnKanban" size="small" :disabled="row.code === 'UNSCHEDULED'" />
                </template>
              </el-table-column>
              <el-table-column label="启用" width="80" align="center">
                <template #default="{ row }">
                  <el-switch v-model="row.enabled" size="small" :disabled="row.system" />
                </template>
              </el-table-column>
              <el-table-column label="顺序" width="110" align="center">
                <template #default="{ $index }">
                  <el-button link size="small" :disabled="$index === 0" @click="moveRow(statusRows, $index, -1)">↑</el-button>
                  <el-button link size="small" :disabled="$index === statusRows.length - 1" @click="moveRow(statusRows, $index, 1)">↓</el-button>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="80" align="right">
                <template #default="{ row, $index }">
                  <el-button link type="danger" size="small" :disabled="row.system" @click="statusRows.splice($index, 1)">
                    删除
                  </el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </el-tab-pane>

        <el-tab-pane v-if="auth.isAdmin" label="云效企业配置" name="yunxiao">
          <div class="pm-card p-6 max-w-2xl" v-loading="loadingYunxiaoConfig">
            <h3 class="text-base font-semibold mt-0 mb-1">阿里云效 OpenAPI 公共配置</h3>
            <p class="text-xs text-slate-500 mt-0 mb-5">
              用于「代码管理（Codeup）」和「服务部署（Flow）」原生集成。成员绑定个人访问令牌（PAT）时将默认预填此处配置的组织 ID。
            </p>
            <el-form label-position="top">
              <el-form-item label="云效默认组织 ID（Organization ID）" required>
                <el-input
                  v-model="yunxiaoConfig.defaultOrgId"
                  class="font-mono-code"
                  placeholder="例如：your-yunxiao-org-id"
                />
              </el-form-item>
              <el-form-item label="组织显示名称（可选）">
                <el-input
                  v-model="yunxiaoConfig.defaultOrgName"
                  placeholder="例如：GridFlow 研发中心（留空将在成员验证令牌时自动识别）"
                />
              </el-form-item>
              <el-form-item label="云效 OpenAPI 接入点域名（Endpoint）" required>
                <el-input
                  v-model="yunxiaoConfig.apiBaseUrl"
                  class="font-mono-code"
                  placeholder="https://openapi-rdc.aliyuncs.com"
                />
                <div class="text-xs text-slate-400 mt-1">
                  公有云中心版固定为 <code>https://openapi-rdc.aliyuncs.com</code>；若使用云效 Region 版可改为专属接入域名。
                </div>
              </el-form-item>
              <el-button type="primary" :loading="savingYunxiaoConfig" @click="handleSaveYunxiaoConfig">
                保存企业配置
              </el-button>
            </el-form>
          </div>
        </el-tab-pane>

        <el-tab-pane v-if="auth.isAdmin" label="对象存储 (OBS)" name="obs">
          <div class="pm-card p-6 max-w-2xl" v-loading="loadingObsConfig">
            <div class="flex items-start justify-between gap-4 mb-4">
              <div>
                <h3 class="text-base font-semibold mt-0 mb-1 flex items-center gap-2">
                  <span>华为云 OBS 对象存储配置</span>
                  <el-tag
                    size="small"
                    :type="obsMeta?.enabled && obsMeta?.hasAccessKey ? 'success' : 'info'"
                    effect="light"
                  >
                    {{ obsMeta?.enabled && obsMeta?.hasAccessKey ? '已启用' : '未启用' }}
                  </el-tag>
                </h3>
                <p class="text-xs text-slate-500 m-0">
                  用于双周迭代、产品待办与需求记录中「详细描述」和「备注」的截图粘贴与图片上传。Access Key 采用 AES-256-GCM 加密存库，不会暴露给浏览器。
                </p>
              </div>
              <el-switch
                v-model="obsForm.enabled"
                :disabled="obsForm.clearKeys"
                active-text="启用"
                inactive-text="停用"
              />
            </div>

            <el-form label-position="top">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4">
                <el-form-item label="区域 Endpoint（接入域名）" required>
                  <el-select
                    v-model="obsForm.endpoint"
                    filterable
                    allow-create
                    default-first-option
                    class="w-full"
                    placeholder="选择或输入如 obs.cn-north-4.myhuaweicloud.com"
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
                    v-model="obsForm.bucket"
                    class="font-mono-code"
                    placeholder="例如：gridflow-assets"
                  />
                </el-form-item>

                <el-form-item label="华为云 Access Key ID (AK)" required>
                  <el-input
                    v-model="obsForm.accessKeyId"
                    class="font-mono-code"
                    autocomplete="off"
                    :disabled="obsForm.clearKeys"
                    :placeholder="
                      obsMeta?.accessKeyIdMask
                        ? `已保存（${obsMeta.accessKeyIdMask}），留空保持不变`
                        : '建议使用最小权限 IAM 子账号 AK'
                    "
                  />
                </el-form-item>

                <el-form-item label="华为云 Secret Access Key (SK)" required>
                  <el-input
                    v-model="obsForm.secretAccessKey"
                    type="password"
                    show-password
                    autocomplete="new-password"
                    :disabled="obsForm.clearKeys"
                    :placeholder="
                      obsMeta?.hasAccessKey ? '已加密保存，留空保持不变' : '请输入华为云 SK'
                    "
                  />
                </el-form-item>

                <el-form-item label="存储目录前缀">
                  <el-input
                    v-model="obsForm.pathPrefix"
                    class="font-mono-code"
                    placeholder="gridflow/work-items"
                  />
                </el-form-item>

                <el-form-item label="图片访问方式">
                  <el-select v-model="obsForm.accessMode" class="w-full">
                    <el-option label="公开直链访问（桶公共读 / CDN 推荐）" value="public" />
                    <el-option label="私有桶代理访问（桶保持私有，经服务端签名返回）" value="proxy" />
                  </el-select>
                </el-form-item>
              </div>

              <div v-if="obsForm.accessMode === 'public'" class="grid grid-cols-1 md:grid-cols-2 gap-x-4">
                <el-form-item label="自定义访问域名 / CDN（可选）">
                  <el-input
                    v-model="obsForm.customDomain"
                    class="font-mono-code"
                    placeholder="留空默认 https://{bucket}.{endpoint}"
                  />
                </el-form-item>

                <el-form-item label="上传对象 ACL">
                  <el-select v-model="obsForm.acl" class="w-full">
                    <el-option label="继承桶默认权限（推荐）" value="none" />
                    <el-option label="上传时附加 public-read" value="public-read" />
                  </el-select>
                </el-form-item>
              </div>

              <div v-if="obsMeta?.hasAccessKey" class="mb-3">
                <el-checkbox v-model="obsForm.clearKeys" size="small">
                  清空已保存的 AK/SK 并停用 OBS 上传
                </el-checkbox>
              </div>

              <div
                v-if="obsTestResult"
                class="mb-4 px-3 py-2.5 rounded-lg border text-xs flex items-start gap-2"
                :class="
                  obsTestResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-red-50 border-red-200 text-red-700'
                "
              >
                <el-icon :size="15" class="mt-0.5 shrink-0">
                  <CircleCheck v-if="obsTestResult.ok" />
                  <CircleClose v-else />
                </el-icon>
                <span>{{ obsTestResult.message }}</span>
              </div>

              <div class="flex items-center gap-3">
                <el-button
                  :loading="testingObs"
                  :disabled="obsForm.clearKeys"
                  @click="handleTestObs"
                >
                  测试连通与写入权限
                </el-button>
                <el-button type="primary" :loading="savingObsConfig" @click="handleSaveObsConfig">
                  保存 OBS 配置
                </el-button>
              </div>
            </el-form>
          </div>
        </el-tab-pane>

        <el-tab-pane label="API 令牌" name="api-tokens">
          <div class="tab-toolbar">
            <span class="text-xs text-slate-500">
              供 MCP / CLI / Agent 使用的长期凭据。明文只在创建时显示一次；吊销后立即失效。
            </span>
            <el-button size="small" type="primary" :icon="Plus" @click="openCreateToken">新建令牌</el-button>
          </div>

          <div class="pm-card overflow-hidden">
            <el-table v-loading="loadingTokens" :data="tokens" size="small" empty-text="还没有令牌">
              <el-table-column prop="name" label="用途" min-width="150" />
              <el-table-column label="令牌" width="190">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs">{{ row.masked }}</span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="90">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.revokedAt ? 'info' : 'success'" effect="plain">
                    {{ row.revokedAt ? '已吊销' : '有效' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="最近使用" width="150">
                <template #default="{ row }">
                  <span class="text-xs">{{ row.lastUsedAt ? row.lastUsedAt.replace('T', ' ').slice(0, 16) : '从未' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="过期时间" width="150">
                <template #default="{ row }">
                  <span class="text-xs">{{ row.expiresAt ? row.expiresAt.slice(0, 10) : '长期' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="80" align="right">
                <template #default="{ row }">
                  <el-button link type="danger" size="small" :disabled="Boolean(row.revokedAt)" @click="revokeToken(row)">
                    吊销
                  </el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="pm-card mt-4 p-4 text-xs text-slate-600 leading-6">
            <p class="mb-1 font-semibold text-slate-700">怎么用</p>
            <p>MCP 端点：<code>POST /api/mcp</code>，Header <code>Authorization: Bearer &lt;令牌&gt;</code></p>
            <p>CLI：<code>gridflow mine</code> ／ <code>gridflow add --desc "..."</code> ／ <code>gridflow status &lt;id&gt; 待上线</code></p>
            <p>令牌文件默认读取 <code>~/.gridflow/mcp-token.txt</code>，也可用环境变量 <code>GF_TOKEN</code></p>
          </div>
        </el-tab-pane>

        <el-tab-pane label="个人设置" name="profile">
          <div class="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl">
            <div class="pm-card p-6 md:col-span-2">
              <div class="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <h3 class="text-base font-semibold mb-1 mt-0 flex items-center gap-2">
                    <span>云效账号绑定（Codeup / Flow）</span>
                    <el-tag
                      size="small"
                      :type="auth.user?.yunxiaoBinding ? 'success' : 'info'"
                      effect="light"
                    >
                      {{ auth.user?.yunxiaoBinding ? '已绑定' : '未绑定' }}
                    </el-tag>
                  </h3>
                  <p class="text-xs text-slate-500 m-0">
                    绑定您的阿里云 RAM 子账号对应的云效个人访问令牌（PAT），即可在本工作台直接使用本人权限查看代码库与触发流水线部署。
                  </p>
                </div>
                <div class="flex items-center gap-2">
                  <el-button
                    v-if="auth.user?.yunxiaoBinding"
                    :icon="Refresh"
                    :loading="reverifyingYunxiao"
                    @click="handleReverifySelfYunxiao"
                  >
                    重新校验
                  </el-button>
                  <el-button type="primary" :icon="Key" @click="openSelfYunxiaoBind">
                    {{ auth.user?.yunxiaoBinding ? '更换令牌 / 组织' : '立即绑定云效' }}
                  </el-button>
                  <el-button
                    v-if="auth.user?.yunxiaoBinding"
                    type="danger"
                    plain
                    @click="handleUnbindSelfYunxiao"
                  >
                    解除绑定
                  </el-button>
                </div>
              </div>

              <div v-if="auth.user?.yunxiaoBinding" class="yunxiao-binding-grid mt-4">
                <div class="binding-cell">
                  <div class="binding-label">云效成员身份</div>
                  <div class="binding-value flex items-center gap-1.5">
                    <el-icon class="text-emerald-600"><Check /></el-icon>
                    <span>{{ auth.user.yunxiaoBinding.yunxiaoName || '-' }}</span>
                    <span
                      v-if="auth.user.yunxiaoBinding.yunxiaoUsername"
                      class="font-mono-code text-xs text-slate-500"
                    >
                      ({{ auth.user.yunxiaoBinding.yunxiaoUsername }})
                    </span>
                  </div>
                </div>
                <div class="binding-cell">
                  <div class="binding-label">绑定组织</div>
                  <div class="binding-value">
                    <span>{{ auth.user.yunxiaoBinding.orgName || '企业组织' }}</span>
                    <span class="font-mono-code text-xs text-slate-500 ml-1.5">
                      {{ auth.user.yunxiaoBinding.orgId }}
                    </span>
                  </div>
                </div>
                <div class="binding-cell">
                  <div class="binding-label">个人访问令牌（已加密存储）</div>
                  <div class="binding-value font-mono-code text-xs">
                    {{ auth.user.yunxiaoBinding.tokenMask }}
                  </div>
                </div>
                <div class="binding-cell">
                  <div class="binding-label">最近校验时间</div>
                  <div class="binding-value text-xs text-slate-600">
                    {{ formatDateTime(auth.user.yunxiaoBinding.lastVerifiedAt) }}
                  </div>
                </div>
              </div>
            </div>

            <div class="pm-card p-6">
              <h3 class="text-base font-semibold mb-4 mt-0">基本信息</h3>
              <el-form label-position="top">
                <el-form-item label="登录账号">
                  <el-input :model-value="auth.user?.username" disabled />
                </el-form-item>
                <el-form-item label="显示姓名">
                  <el-input v-model="profileForm.realName" placeholder="请输入姓名" />
                </el-form-item>
                <el-button type="primary" :loading="savingProfile" @click="handleSaveProfile">
                  保存姓名
                </el-button>
              </el-form>
            </div>

            <div class="pm-card p-6">
              <h3 class="text-base font-semibold mb-4 mt-0">修改登录密码</h3>
              <el-form label-position="top">
                <el-form-item label="原密码">
                  <el-input v-model="pwdForm.oldPassword" type="password" show-password />
                </el-form-item>
                <el-form-item label="新密码">
                  <el-input v-model="pwdForm.newPassword" type="password" show-password placeholder="至少 6 位" />
                </el-form-item>
                <el-form-item label="确认新密码">
                  <el-input v-model="pwdForm.confirmPassword" type="password" show-password />
                </el-form-item>
                <el-button type="primary" :loading="savingPwd" @click="handleChangePassword">
                  更新密码
                </el-button>
              </el-form>
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <!-- Project Dialog -->
    <el-dialog
      v-model="projectDialogVisible"
      :title="editingProjectId ? '编辑项目' : '新建项目'"
      width="min(460px, 94vw)"
      :close-on-click-modal="false"
    >
      <el-form label-position="top">
        <el-form-item label="项目 / 客户线名称" required>
          <el-input v-model="projectForm.name" placeholder="例如：核心产品平台、开放接口网关" />
        </el-form-item>
        <div class="grid grid-cols-2 gap-4">
          <el-form-item label="项目分类">
            <el-select v-model="projectForm.category" class="w-full">
              <el-option label="标准产品" value="PRODUCT" />
              <el-option label="客户产线" value="CUSTOMER" />
            </el-select>
          </el-form-item>
          <el-form-item label="排序权重（越小越靠前）">
            <el-input-number v-model="projectForm.sortOrder" :min="0" :step="10" class="w-full" />
          </el-form-item>
        </div>
        <el-form-item label="标识色">
          <div class="flex items-center gap-2 flex-wrap">
            <button
              v-for="c in PRESET_COLORS"
              :key="c"
              type="button"
              class="color-swatch"
              :class="{ 'is-selected': projectForm.color === c }"
              :style="{ background: c }"
              :aria-label="`选择标识色 ${c}`"
              :aria-pressed="projectForm.color === c"
              @click="projectForm.color = c"
            />
          </div>
        </el-form-item>
        <el-form-item label="钉钉群 Webhook（可选）">
          <el-input v-model="projectForm.dingtalkWebhook" placeholder="https://oapi.dingtalk.com/robot/send?..." />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="projectDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="saveProject">保存项目</el-button>
      </template>
    </el-dialog>

    <!-- API Token Dialog -->
    <el-dialog v-model="tokenDialogVisible" title="新建 API 令牌" width="min(520px, 94vw)" :close-on-click-modal="false">
      <el-form label-position="top">
        <el-form-item label="用途名称" required>
          <el-input v-model="tokenForm.name" placeholder="例如：pi 客户端 / 发布脚本 / 评审 Agent" />
        </el-form-item>
        <el-form-item label="有效期（天，留空为长期）">
          <el-input-number v-model="tokenForm.expiresInDays" :min="1" :max="3650" />
        </el-form-item>
        <el-alert
          v-if="newTokenPlain"
          type="success"
          :closable="false"
          title="令牌已生成，请立即复制（关闭后无法再次查看）"
          show-icon
        >
          <div class="mt-2 flex items-center gap-2">
            <code class="select-all break-all text-xs">{{ newTokenPlain }}</code>
            <el-button size="small" @click="copyToken">复制</el-button>
          </div>
        </el-alert>
      </el-form>
      <template #footer>
        <el-button @click="tokenDialogVisible = false">关闭</el-button>
        <el-button v-if="!newTokenPlain" type="primary" @click="createToken">生成令牌</el-button>
      </template>
    </el-dialog>

    <!-- User Dialog -->
    <el-dialog
      v-model="userDialogVisible"
      :title="editingUserId ? '编辑团队成员' : '新增团队成员'"
      width="min(440px, 94vw)"
      :close-on-click-modal="false"
    >
      <el-form label-position="top">
        <el-form-item label="成员姓名" required>
          <el-input
            v-model="userForm.realName"
            placeholder="例如：单小楠（失焦自动生成姓名全拼账号）"
            @blur="autoFillUsernameFromName"
          />
        </el-form-item>
        <el-form-item label="登录账号（姓名全拼）" :required="Boolean(editingUserId)">
          <el-input
            v-model="userForm.username"
            placeholder="留空按姓名自动生成全拼，例如：shanxiaonan"
          />
        </el-form-item>
        <el-form-item label="账号类型">
          <el-radio-group v-model="userForm.kind" :disabled="Boolean(editingUserId)">
            <el-radio-button label="HUMAN">人（可密码登录）</el-radio-button>
            <el-radio-button label="AGENT">Agent（仅 API Token）</el-radio-button>
          </el-radio-group>
          <div v-if="userForm.kind === 'AGENT'" class="text-xs text-slate-500 mt-1">
            Agent 账号不能密码登录，只能通过「API 令牌」页生成的 Token 访问；把它设为任务负责人即可在「我的任务」里查到。
          </div>
        </el-form-item>
        <el-form-item label="角色">
          <el-select v-model="userForm.role" class="w-full" :disabled="editingUserId === auth.user?.id">
            <el-option label="研发成员" value="MEMBER" />
            <el-option label="管理员" value="ADMIN" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="!editingUserId && userForm.kind !== 'AGENT'" label="初始密码（留空则使用默认密码 123456）">
          <el-input v-model="userForm.password" type="password" show-password placeholder="留空默认为 123456" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="userDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="saveUser">
          {{ editingUserId ? '保存修改' : '创建账号' }}
        </el-button>
      </template>
    </el-dialog>

    <YunxiaoBindDialog
      v-model="yunxiaoBindDialogVisible"
      :target-user="bindingTargetUser"
      :existing-binding="bindingTargetUser ? bindingTargetUser.yunxiaoBinding : auth.user?.yunxiaoBinding"
      :enterprise-config="yunxiaoConfig"
      @saved="handleYunxiaoBound"
    />
  </div>
</template>

<style scoped>
.settings-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.page-header {
  padding: 12px 20px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
}

.header-title-line {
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
}

.page-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.settings-body {
  flex: 1;
  overflow-y: auto;
  padding: 14px 20px 28px;
}

.settings-tabs.is-single-tab :deep(.el-tabs__header) {
  display: none;
}

.is-dimmed {
  opacity: 0.58;
  transition: opacity 150ms var(--ease-out-expo);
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

.tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.yunxiao-binding-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
}

.binding-label {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-bottom: 4px;
}

.binding-value {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  word-break: break-all;
}
</style>
