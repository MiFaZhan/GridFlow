<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Connection,
  CopyDocument,
  Delete,
  Download,
  Edit,
  Iphone,
  Loading,
  Plus,
  Promotion,
  Refresh,
  RefreshLeft,
  Search,
  Tickets,
  UploadFilled
} from '@element-plus/icons-vue'
import {
  APP_RELEASE_DEFAULT_CHANNELS,
  APP_RELEASE_PACKAGE_STATUS_LIST,
  APP_RELEASE_PACKAGE_TYPE_LIST,
  APP_RELEASE_PLATFORM_LIST,
  canOperateAppReleasePackageLifecycle,
  formatFileSize,
  getAppReleasePackageStatusMeta,
  getAppReleasePackageTypeMeta,
  getAppReleasePlatformMeta,
  type AppReleaseAppDTO,
  type AppReleaseHighlightCandidateDTO,
  type AppReleasePackageDTO,
  type AppReleasePackageStatus,
  type AppReleasePackageType,
  type AppReleasePlatform
} from '@proj-manager/shared'
import { appReleaseApi } from '@/api/app-release'
import { isRequestCanceled } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import AppDialog from '@/components/common/AppDialog.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const auth = useAuthStore()
const workspace = useWorkspaceStore()

const canManage = computed(() => auth.can('release:app:manage'))
const canOperatePackageLifecycle = computed(
  () => canManage.value && canOperateAppReleasePackageLifecycle(auth.user?.username)
)

// ==================== Applications State ====================
const appsLoading = ref(false)
const apps = ref<AppReleaseAppDTO[]>([])
const selectedAppId = ref<number | null>(null)

const activeApp = computed(
  () => apps.value.find((a) => a.id === selectedAppId.value) ?? apps.value[0] ?? null
)

// ==================== Packages State ====================
const packagesLoading = ref(false)
const packages = ref<AppReleasePackageDTO[]>([])
const availableChannels = ref<string[]>([...APP_RELEASE_DEFAULT_CHANNELS])

const filters = reactive<{
  platform: AppReleasePlatform | ''
  packageType: AppReleasePackageType | ''
  channel: string
  status: AppReleasePackageStatus | ''
  keyword: string
}>({
  platform: '',
  packageType: '',
  channel: '',
  status: '',
  keyword: ''
})

// ==================== App Form Dialog ====================
const appDialogVisible = ref(false)
const appSubmitting = ref(false)
const editingAppId = ref<number | null>(null)
const appForm = reactive<{
  appKey: string
  uniAppId: string
  packageName: string
  name: string
  description: string
  projectId: number | null
  status: 'ACTIVE' | 'DISABLED'
  remark: string
}>({
  appKey: '',
  uniAppId: '',
  packageName: '',
  name: '',
  description: '',
  projectId: null,
  status: 'ACTIVE',
  remark: ''
})

// ==================== Package Form Drawer ====================
const pkgDrawerVisible = ref(false)
const pkgSubmitting = ref(false)
const pkgUploading = ref(false)
const editingPkgId = ref<number | null>(null)
const pkgFileInputRef = ref<HTMLInputElement | null>(null)

const pkgForm = reactive<{
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel: string
  versionName: string
  versionCode: number
  minNativeVersionCode: number | null
  downloadUrl: string
  fileKey: string | null
  fileName: string | null
  fileSize: number
  checksumSha256: string
  checksumMd5: string
  forceUpdate: boolean
  silentUpdate: boolean
  rolloutPercent: number
  whitelistText: string
  releaseNotes: string
  publishImmediately: boolean
}>({
  platform: 'ALL',
  packageType: 'WGT',
  channel: 'prod',
  versionName: '',
  versionCode: 10000,
  minNativeVersionCode: null,
  downloadUrl: '',
  fileKey: null,
  fileName: null,
  fileSize: 0,
  checksumSha256: '',
  checksumMd5: '',
  forceUpdate: false,
  silentUpdate: false,
  rolloutPercent: 100,
  whitelistText: '',
  releaseNotes: '',
  publishImmediately: true
})

// Highlight candidates picker
const highlightPopoverOpen = ref(false)
const highlightLoading = ref(false)
const highlightCandidates = ref<AppReleaseHighlightCandidateDTO[]>([])

// ==================== Quick Rollout Dialog ====================
const rolloutDialogVisible = ref(false)
const rolloutSaving = ref(false)
const rolloutTargetPkg = ref<AppReleasePackageDTO | null>(null)
const rolloutForm = reactive({
  rolloutPercent: 100,
  whitelistText: '',
  forceUpdate: false,
  silentUpdate: false
})

// ==================== SDK Integration Guide Drawer ====================
const guideDrawerVisible = ref(false)

// ==================== Computed ====================
const channelOptions = computed(() => {
  const set = new Set<string>([...APP_RELEASE_DEFAULT_CHANNELS, ...availableChannels.value])
  return [...set]
})

const checkApiOrigin = computed(() =>
  typeof window !== 'undefined' ? window.location.origin : ''
)

const curlExample = computed(() => {
  const key = activeApp.value?.appKey || 'gridflow-app'
  const latestCode = activeApp.value?.latestPublished?.versionCode ?? 101
  const channel = activeApp.value?.latestPublished?.channel || 'prod'
  const qs = new URLSearchParams({
    appKey: key,
    platform: 'ANDROID',
    channel,
    versionCode: String(Math.max(0, latestCode - 1)),
    nativeVersionCode: String(latestCode),
    deviceId: 'test-device-001'
  })
  return `curl -s "${checkApiOrigin.value}/api/public/app-release/check?${qs.toString()}"`
})

const uniappSnippet = computed(() => {
  const key = activeApp.value?.appKey || 'gridflow-app'
  return `// UniApp / 客户端检查热更新示例（免登录公开接口，支持灰度放量与白名单）
const res = await uni.request({
  url: '${checkApiOrigin.value}/api/public/app-release/check',
  data: {
    appKey: '${key}',
    platform: uni.getSystemInfoSync().platform === 'ios' ? 'IOS' : 'ANDROID',
    channel: 'prod',
    versionCode: currentWgtVersionCode,
    nativeVersionCode: currentNativeVersionCode,
    deviceId: uni.getSystemInfoSync().deviceId
  }
})
if (res.data?.hasUpdate && res.data.latest) {
  const { downloadUrl, packageType, forceUpdate, silentUpdate, id } = res.data.latest
  // 下载并校验 SHA-256，安装完成后上报下载计数：
  // POST ${checkApiOrigin.value}/api/public/app-release/report-download  { packageId: id }
}`
})

// ==================== Data Fetching ====================
async function loadApps(preserveSelection = true) {
  appsLoading.value = true
  try {
    const list = await appReleaseApi.listApps()
    apps.value = list
    if (!preserveSelection || !list.some((a) => a.id === selectedAppId.value)) {
      selectedAppId.value = list[0]?.id ?? null
    }
  } catch (err) {
    if (!isRequestCanceled(err)) console.error(err)
  } finally {
    appsLoading.value = false
  }
}

async function loadPackages() {
  if (!selectedAppId.value) {
    packages.value = []
    return
  }
  packagesLoading.value = true
  try {
    const res = await appReleaseApi.listPackages({
      appId: selectedAppId.value,
      platform: filters.platform,
      packageType: filters.packageType,
      channel: filters.channel,
      status: filters.status,
      keyword: filters.keyword
    })
    packages.value = res.items
    if (res.channels.length > 0) {
      availableChannels.value = res.channels
    }
  } catch (err) {
    if (!isRequestCanceled(err)) console.error(err)
  } finally {
    packagesLoading.value = false
  }
}

async function refreshAll() {
  await loadApps(true)
  await loadPackages()
}

let keywordTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [filters.platform, filters.packageType, filters.channel, filters.status],
  () => {
    void loadPackages()
  }
)
watch(
  () => filters.keyword,
  () => {
    if (keywordTimer) clearTimeout(keywordTimer)
    keywordTimer = setTimeout(() => void loadPackages(), 260)
  }
)
watch(selectedAppId, () => {
  void loadPackages()
})

let hydratingPkgForm = false

watch(
  () => pkgForm.packageType,
  (val, oldVal) => {
    if (val !== 'WGT') {
      pkgForm.silentUpdate = false
    }
    if (hydratingPkgForm) return
    if (val === 'STORE') {
      pkgForm.fileKey = null
      pkgForm.fileName = null
      pkgForm.fileSize = 0
      pkgForm.checksumSha256 = ''
      pkgForm.checksumMd5 = ''
      pkgForm.minNativeVersionCode = pkgForm.versionCode > 0 ? pkgForm.versionCode : null
    } else if (oldVal === 'STORE' && val === 'WGT' && pkgForm.minNativeVersionCode === pkgForm.versionCode) {
      pkgForm.minNativeVersionCode = null
    }
  }
)

watch(
  () => pkgForm.versionCode,
  (val, oldVal) => {
    if (hydratingPkgForm || pkgForm.packageType !== 'STORE') return
    if (pkgForm.minNativeVersionCode == null || pkgForm.minNativeVersionCode === oldVal) {
      pkgForm.minNativeVersionCode = val > 0 ? val : null
    }
  }
)

watch(
  () => pkgForm.forceUpdate,
  (val) => {
    if (val) pkgForm.silentUpdate = false
  }
)

watch(
  () => rolloutForm.forceUpdate,
  (val) => {
    if (val) rolloutForm.silentUpdate = false
  }
)

onMounted(async () => {
  if (!workspace.loaded) {
    void workspace.refreshAll().catch(() => {})
  }
  await loadApps(false)
})

// ==================== App CRUD ====================
function openCreateApp() {
  editingAppId.value = null
  appForm.appKey = ''
  appForm.uniAppId = ''
  appForm.packageName = ''
  appForm.name = ''
  appForm.description = ''
  appForm.projectId = null
  appForm.status = 'ACTIVE'
  appForm.remark = ''
  appDialogVisible.value = true
}

function openEditApp(app: AppReleaseAppDTO) {
  editingAppId.value = app.id
  appForm.appKey = app.appKey
  appForm.uniAppId = app.uniAppId || ''
  appForm.packageName = app.packageName || ''
  appForm.name = app.name
  appForm.description = app.description
  appForm.projectId = app.projectId
  appForm.status = app.status
  appForm.remark = app.remark || ''
  appDialogVisible.value = true
}

async function submitAppForm() {
  if (!appForm.name.trim() || !appForm.appKey.trim()) {
    ElMessage.warning('请填写应用名称与应用标识 (appKey)')
    return
  }
  appSubmitting.value = true
  try {
    const payload = {
      appKey: appForm.appKey.trim().toLowerCase(),
      uniAppId: appForm.uniAppId.trim() || null,
      packageName: appForm.packageName.trim() || null,
      name: appForm.name.trim(),
      description: appForm.description.trim(),
      projectId: appForm.projectId,
      status: appForm.status,
      remark: appForm.remark.trim() || null
    }
    if (editingAppId.value) {
      await appReleaseApi.updateApp(editingAppId.value, payload)
      ElMessage.success('应用配置已更新')
    } else {
      const created = await appReleaseApi.createApp(payload)
      selectedAppId.value = created.id
      ElMessage.success(`应用「${created.name}」已创建`)
    }
    appDialogVisible.value = false
    await loadApps(true)
  } finally {
    appSubmitting.value = false
  }
}

async function handleDeleteApp(app: AppReleaseAppDTO) {
  if (app.packageCount > 0) {
    ElMessage.warning(`应用「${app.name}」下仍有 ${app.packageCount} 个版本包记录，请先停用并清理全部版本包后再删除`)
    return
  }
  try {
    await ElMessageBox.confirm(
      `确定永久删除应用「${app.name} (${app.appKey})」吗？删除后无法恢复。`,
      '删除应用确认',
      { type: 'warning', confirmButtonText: '确定删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await appReleaseApi.deleteApp(app.id)
  ElMessage.success(`应用「${app.name}」已删除`)
  await loadApps(false)
}

// ==================== Package CRUD ====================
function parseWhitelistTextarea(text: string): string[] {
  return text
    .split(/[\n,，;；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function suggestNextVersion() {
  const maxCode = packages.value.reduce((max, p) => Math.max(max, p.versionCode), 0)
  if (maxCode <= 0) {
    return { versionName: '1.0.0', versionCode: 10000 }
  }
  const latest = packages.value.find((p) => p.versionCode === maxCode)
  let nextName = ''
  if (latest?.versionName) {
    const m = latest.versionName.match(/^(\d+)\.(\d+)\.(\d+)$/)
    if (m) {
      nextName = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`
    }
  }
  return {
    versionName: nextName || `1.0.${packages.value.length + 1}`,
    versionCode: maxCode + 1
  }
}

function openCreatePackage() {
  if (!activeApp.value) {
    ElMessage.warning('请先创建并选择一个应用')
    return
  }
  const suggested = suggestNextVersion()
  hydratingPkgForm = true
  editingPkgId.value = null
  pkgForm.platform = 'ALL'
  pkgForm.packageType = 'WGT'
  pkgForm.channel = filters.channel || 'prod'
  pkgForm.versionName = suggested.versionName
  pkgForm.versionCode = suggested.versionCode
  pkgForm.minNativeVersionCode = null
  pkgForm.downloadUrl = ''
  pkgForm.fileKey = null
  pkgForm.fileName = null
  pkgForm.fileSize = 0
  pkgForm.checksumSha256 = ''
  pkgForm.checksumMd5 = ''
  pkgForm.forceUpdate = false
  pkgForm.silentUpdate = false
  pkgForm.rolloutPercent = 100
  pkgForm.whitelistText = ''
  pkgForm.releaseNotes = ''
  pkgForm.publishImmediately = canOperatePackageLifecycle.value
  pkgDrawerVisible.value = true
  void nextTick(() => {
    hydratingPkgForm = false
  })
}

function canEditPackage(pkg: AppReleasePackageDTO): boolean {
  if (canOperatePackageLifecycle.value) return true
  return pkg.status === 'DRAFT' && !pkg.publishedAt
}

function openEditPackage(pkg: AppReleasePackageDTO) {
  if (!canEditPackage(pkg)) {
    ElMessage.warning('仅发布专人可编辑非草稿或曾发布过的版本包')
    return
  }
  hydratingPkgForm = true
  editingPkgId.value = pkg.id
  pkgForm.platform = pkg.platform
  pkgForm.packageType = pkg.packageType
  pkgForm.channel = pkg.channel
  pkgForm.versionName = pkg.versionName
  pkgForm.versionCode = pkg.versionCode
  pkgForm.minNativeVersionCode =
    pkg.packageType === 'STORE' ? (pkg.minNativeVersionCode ?? pkg.versionCode) : pkg.minNativeVersionCode
  pkgForm.downloadUrl = pkg.downloadUrl
  pkgForm.fileKey = pkg.fileKey
  pkgForm.fileName = pkg.fileName
  pkgForm.fileSize = pkg.fileSize
  pkgForm.checksumSha256 = pkg.checksumSha256 || ''
  pkgForm.checksumMd5 = pkg.checksumMd5 || ''
  pkgForm.forceUpdate = pkg.forceUpdate
  pkgForm.silentUpdate = pkg.silentUpdate
  pkgForm.rolloutPercent = pkg.rolloutPercent
  pkgForm.whitelistText = pkg.whitelistDevices.join('\n')
  pkgForm.releaseNotes = pkg.releaseNotes
  pkgForm.publishImmediately = false
  pkgDrawerVisible.value = true
  void nextTick(() => {
    hydratingPkgForm = false
  })
}

function triggerPackageUpload() {
  if (pkgUploading.value) return
  pkgFileInputRef.value?.click()
}

async function handlePackageFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !activeApp.value) return

  pkgUploading.value = true
  try {
    const uploaded = await appReleaseApi.uploadPackage(file, activeApp.value.appKey)
    pkgForm.downloadUrl = uploaded.url
    pkgForm.fileKey = uploaded.key
    pkgForm.fileName = uploaded.fileName
    pkgForm.fileSize = uploaded.fileSize
    pkgForm.packageType = uploaded.packageType
    pkgForm.checksumSha256 = uploaded.checksumSha256
    pkgForm.checksumMd5 = uploaded.checksumMd5
    if (uploaded.packageType === 'APK') pkgForm.platform = 'ANDROID'
    else if (uploaded.packageType === 'IPA') pkgForm.platform = 'IOS'
    else if (uploaded.packageType === 'HAP') pkgForm.platform = 'HARMONY'
    else if (uploaded.packageType === 'WGT') pkgForm.platform = 'ALL'
    const detectedHints: string[] = []
    if (!editingPkgId.value) {
      if (uploaded.detectedVersionName) {
        pkgForm.versionName = uploaded.detectedVersionName
        detectedHints.push(`v${uploaded.detectedVersionName}`)
      }
      if (uploaded.detectedVersionCode) {
        pkgForm.versionCode = uploaded.detectedVersionCode
        detectedHints.push(`code ${uploaded.detectedVersionCode}`)
      }
    }
    const hintSuffix = detectedHints.length > 0 ? `，自动识别 ${detectedHints.join(' / ')}` : ''
    ElMessage.success(`安装包 ${uploaded.fileName} 已上传至 OBS 并生成校验码${hintSuffix}`)
  } finally {
    pkgUploading.value = false
  }
}

async function loadHighlights() {
  if (!activeApp.value) return
  highlightLoading.value = true
  try {
    highlightCandidates.value = await appReleaseApi.listHighlightCandidates(activeApp.value.id)
  } finally {
    highlightLoading.value = false
  }
}

function appendHighlightCandidate(item: AppReleaseHighlightCandidateDTO) {
  const line = `- ${item.title}`
  pkgForm.releaseNotes = pkgForm.releaseNotes.trim()
    ? `${pkgForm.releaseNotes.trimEnd()}\n${line}`
    : line
  ElMessage.success('已追加到更新说明')
}

async function submitPackageForm() {
  if (!activeApp.value) return
  if (!pkgForm.versionName.trim()) {
    ElMessage.warning('请输入展示版本号（如 1.2.0）')
    return
  }
  if (!pkgForm.versionCode || pkgForm.versionCode <= 0) {
    ElMessage.warning('请输入有效的正整数版本码')
    return
  }
  if (
    pkgForm.packageType === 'STORE' &&
    (!pkgForm.minNativeVersionCode || pkgForm.minNativeVersionCode <= 0)
  ) {
    ElMessage.warning('应用市场更新请填写有效的正整数最低宿主版本码')
    return
  }
  if (!pkgForm.downloadUrl.trim() && (pkgForm.packageType !== 'STORE' || pkgForm.forceUpdate)) {
    ElMessage.warning(
      pkgForm.packageType === 'STORE'
        ? '强制应用市场更新请填写应用市场链接（如 https://...）'
        : '请上传安装包或填写下载地址'
    )
    return
  }

  pkgSubmitting.value = true
  try {
    const common = {
      platform: pkgForm.platform,
      packageType: pkgForm.packageType,
      channel: pkgForm.channel.trim() || 'prod',
      versionName: pkgForm.versionName.trim(),
      versionCode: Number(pkgForm.versionCode),
      minNativeVersionCode:
        (pkgForm.packageType === 'WGT' || pkgForm.packageType === 'STORE') && pkgForm.minNativeVersionCode
          ? Number(pkgForm.minNativeVersionCode)
          : null,
      downloadUrl: pkgForm.downloadUrl.trim(),
      fileKey: pkgForm.fileKey,
      fileName: pkgForm.fileName,
      fileSize: pkgForm.fileSize || 0,
      checksumSha256: pkgForm.checksumSha256.trim() || null,
      checksumMd5: pkgForm.checksumMd5.trim() || null,
      forceUpdate: pkgForm.forceUpdate,
      silentUpdate: pkgForm.packageType === 'WGT' && !pkgForm.forceUpdate ? pkgForm.silentUpdate : false,
      rolloutPercent: pkgForm.rolloutPercent,
      whitelistDevices: parseWhitelistTextarea(pkgForm.whitelistText),
      releaseNotes: pkgForm.releaseNotes.trim()
    }

    if (editingPkgId.value) {
      await appReleaseApi.updatePackage(editingPkgId.value, common)
      ElMessage.success('版本包已更新')
    } else {
      const shouldPublish = canOperatePackageLifecycle.value ? pkgForm.publishImmediately : false
      await appReleaseApi.createPackage({
        appId: activeApp.value.id,
        ...common,
        publishImmediately: shouldPublish
      })
      ElMessage.success(shouldPublish ? '新版本已发布上线' : '版本草稿已创建')
    }
    pkgDrawerVisible.value = false
    await refreshAll()
  } finally {
    pkgSubmitting.value = false
  }
}

async function handlePublish(pkg: AppReleasePackageDTO) {
  try {
    await ElMessageBox.confirm(
      `确定将 ${pkg.versionName} (${pkg.versionCode}) 发布到「${pkg.channel}」渠道吗？当前灰度比例为 ${pkg.rolloutPercent}%。`,
      '发布版本确认',
      { type: 'info', confirmButtonText: '确认发布', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await appReleaseApi.publishPackage(pkg.id)
  ElMessage.success(`版本 ${pkg.versionName} 已发布生效`)
  await refreshAll()
}

async function handleDisable(pkg: AppReleasePackageDTO) {
  try {
    await ElMessageBox.confirm(
      `确定停用版本 ${pkg.versionName} (${pkg.versionCode}) 吗？停用后客户端将不再下发该版本，且停用状态下可执行删除操作。`,
      '停用版本确认',
      { type: 'warning', confirmButtonText: '确认停用', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await appReleaseApi.disablePackage(pkg.id)
  ElMessage.success(`版本 ${pkg.versionName} 已停用`)
  await refreshAll()
}

async function handleRollback(pkg: AppReleasePackageDTO) {
  try {
    await ElMessageBox.confirm(
      `确定回滚版本 ${pkg.versionName} (${pkg.versionCode}) 吗？回滚后客户端检查更新将不再命中该版本，并自动降级到上一个已发布版本。`,
      '一键回滚确认',
      { type: 'warning', confirmButtonText: '立即回滚', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  const res = await appReleaseApi.rollbackPackage(pkg.id)
  if (res.fallbackVersion) {
    ElMessage.success(
      `已回滚 ${pkg.versionName}，当前生效版本已恢复为 ${res.fallbackVersion.versionName} (${res.fallbackVersion.versionCode})`
    )
  } else {
    ElMessage.success(`已回滚 ${pkg.versionName}，当前渠道暂无其他已发布版本`)
  }
  await refreshAll()
}

async function handleArchive(pkg: AppReleasePackageDTO) {
  await appReleaseApi.archivePackage(pkg.id)
  ElMessage.success(`版本 ${pkg.versionName} 已归档`)
  await refreshAll()
}

async function handleDeletePackage(pkg: AppReleasePackageDTO) {
  if (pkg.status !== 'DISABLED') {
    ElMessage.warning('仅停用状态的版本支持删除，请先执行「停用」操作')
    return
  }
  try {
    await ElMessageBox.confirm(
      `确定永久删除已停用的版本 ${pkg.versionName} (${pkg.versionCode}) 吗？删除后无法恢复。`,
      '删除版本确认',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await appReleaseApi.deletePackage(pkg.id)
  ElMessage.success('版本记录已删除')
  await refreshAll()
}

function openQuickRollout(pkg: AppReleasePackageDTO) {
  rolloutTargetPkg.value = pkg
  rolloutForm.rolloutPercent = pkg.rolloutPercent
  rolloutForm.whitelistText = pkg.whitelistDevices.join('\n')
  rolloutForm.forceUpdate = pkg.forceUpdate
  rolloutForm.silentUpdate = pkg.silentUpdate
  rolloutDialogVisible.value = true
}

async function saveQuickRollout() {
  if (!rolloutTargetPkg.value) return
  rolloutSaving.value = true
  try {
    await appReleaseApi.updatePackage(rolloutTargetPkg.value.id, {
      rolloutPercent: rolloutForm.rolloutPercent,
      whitelistDevices: parseWhitelistTextarea(rolloutForm.whitelistText),
      forceUpdate: rolloutForm.forceUpdate,
      silentUpdate: rolloutForm.forceUpdate ? false : rolloutForm.silentUpdate
    })
    ElMessage.success('灰度与更新策略已即时生效')
    rolloutDialogVisible.value = false
    await refreshAll()
  } finally {
    rolloutSaving.value = false
  }
}

// ==================== Integration Guide ====================
function openGuideDrawer() {
  guideDrawerVisible.value = true
}

async function handleCopy(text: string, label: string) {
  if (!text) return
  try {
    await copyText(text)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.error('复制失败')
  }
}

function formatTime(iso: string | null) {
  return iso ? dayjs(iso).format('YYYY-MM-DD HH:mm') : '-'
}
</script>

<template>
  <div class="release-page">
    <!-- 左侧应用列表 -->
    <aside class="app-rail">
      <div class="rail-head">
        <div class="rail-title">
          <el-icon :size="15"><Iphone /></el-icon>
          <span>应用列表</span>
          <span class="rail-count font-mono-code">{{ apps.length }}</span>
        </div>
        <el-button
          v-if="canManage"
          type="primary"
          size="small"
          :icon="Plus"
          plain
          @click="openCreateApp"
        >
          新建
        </el-button>
      </div>

      <div v-loading="appsLoading" class="rail-list">
        <div
          v-for="app in apps"
          :key="app.id"
          class="app-card"
          :class="{ 'is-active': activeApp?.id === app.id, 'is-disabled': app.status === 'DISABLED' }"
          @click="selectedAppId = app.id"
        >
          <div class="app-card-top">
            <div class="app-card-name-row">
              <span class="status-dot" :class="app.status === 'ACTIVE' ? 'is-on' : 'is-off'" />
              <span class="app-card-name">{{ app.name }}</span>
            </div>
            <div v-if="canManage" class="app-card-ops" @click.stop>
              <button type="button" class="icon-mini" title="编辑应用" @click="openEditApp(app)">
                <el-icon :size="13"><Edit /></el-icon>
              </button>
              <button
                v-if="canOperatePackageLifecycle"
                type="button"
                class="icon-mini is-danger"
                :title="app.packageCount > 0 ? '请先清理该应用下的全部版本包后再删除' : '删除应用'"
                @click="handleDeleteApp(app)"
              >
                <el-icon :size="13"><Delete /></el-icon>
              </button>
            </div>
          </div>
          <div class="app-card-key font-mono-code">
            {{ app.appKey }}<template v-if="app.uniAppId"> · {{ app.uniAppId }}</template>
          </div>
          <div class="app-card-meta">
            <span v-if="app.latestPublished" class="latest-pill font-mono-code">
              v{{ app.latestPublished.versionName }} · {{ app.latestPublished.packageType }}
            </span>
            <span v-else class="latest-pill is-empty">暂无已发布版本</span>
            <span class="pkg-count">{{ app.packageCount }} 包</span>
          </div>
        </div>

        <el-empty v-if="!appsLoading && apps.length === 0" description="暂无应用" :image-size="56">
          <el-button v-if="canManage" type="primary" size="small" @click="openCreateApp">
            新建应用
          </el-button>
        </el-empty>
      </div>
    </aside>

    <!-- 右侧版本管理主区 -->
    <section class="release-main">
      <template v-if="activeApp">
        <header class="release-header">
          <div class="header-left">
            <div class="header-title-row">
              <h1 class="header-title">{{ activeApp.name }}</h1>
              <button
                type="button"
                class="key-badge font-mono-code"
                title="点击复制 appKey"
                @click="handleCopy(activeApp.appKey, '应用标识')"
              >
                <span>{{ activeApp.appKey }}</span>
                <el-icon :size="12"><CopyDocument /></el-icon>
              </button>
              <button
                v-if="activeApp.uniAppId"
                type="button"
                class="key-badge font-mono-code"
                title="点击复制 UniApp AppID"
                @click="handleCopy(activeApp.uniAppId, 'UniApp AppID')"
              >
                <span>{{ activeApp.uniAppId }}</span>
                <el-icon :size="12"><CopyDocument /></el-icon>
              </button>
              <button
                v-if="activeApp.packageName"
                type="button"
                class="key-badge font-mono-code"
                title="点击复制应用包名"
                @click="handleCopy(activeApp.packageName, '应用包名')"
              >
                <span>{{ activeApp.packageName }}</span>
                <el-icon :size="12"><CopyDocument /></el-icon>
              </button>
              <span
                v-if="activeApp.project"
                class="project-pill"
                :style="{ '--p-color': activeApp.project.color }"
              >
                <i class="project-dot" />
                {{ activeApp.project.name }}
              </span>
              <el-tag v-if="activeApp.status === 'DISABLED'" type="info" size="small">已停用</el-tag>
            </div>
            <p class="header-desc">
              {{ activeApp.description || '支持 WGT 热更新包与 Android / iOS / 鸿蒙 整包管理、灰度放量与一键回滚' }}
            </p>
          </div>

          <div class="header-actions">
            <el-button :icon="Connection" @click="openGuideDrawer">
              接入文档
            </el-button>
            <el-button
              v-if="canManage"
              type="primary"
              :icon="Plus"
              @click="openCreatePackage"
            >
              发布新版本
            </el-button>
          </div>
        </header>

        <!-- KPI 统计条 -->
        <div class="kpi-strip">
          <div class="kpi-item">
            <span class="kpi-label">当前最新线上版本</span>
            <span class="kpi-value font-mono-code">
              <template v-if="activeApp.latestPublished">
                {{ activeApp.latestPublished.versionName }}
                <small class="kpi-sub">(#{{ activeApp.latestPublished.versionCode }} · {{ activeApp.latestPublished.channel }})</small>
              </template>
              <template v-else>—</template>
            </span>
          </div>
          <div class="kpi-item">
            <span class="kpi-label">线上生效版本数</span>
            <span class="kpi-value font-mono-code is-green">{{ activeApp.publishedCount }}</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-label">历史版本总计</span>
            <span class="kpi-value font-mono-code">{{ activeApp.packageCount }}</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-label">累计上报下载</span>
            <span class="kpi-value font-mono-code">{{ activeApp.totalDownloads }}</span>
          </div>
        </div>

        <!-- 筛选条 -->
        <div class="filter-bar">
          <el-input
            v-model="filters.keyword"
            placeholder="搜索版本号 / 更新说明 / 文件名"
            :prefix-icon="Search"
            clearable
            style="width: 240px"
          />
          <el-select v-model="filters.platform" placeholder="全部平台" clearable style="width: 136px">
            <el-option
              v-for="item in APP_RELEASE_PLATFORM_LIST"
              :key="item.value"
              :label="item.shortLabel"
              :value="item.value"
            />
          </el-select>
          <el-select v-model="filters.packageType" placeholder="全部包类型" clearable style="width: 136px">
            <el-option
              v-for="item in APP_RELEASE_PACKAGE_TYPE_LIST"
              :key="item.value"
              :label="item.shortLabel"
              :value="item.value"
            />
          </el-select>
          <el-select v-model="filters.channel" placeholder="全部渠道" clearable style="width: 120px">
            <el-option v-for="ch in channelOptions" :key="ch" :label="ch" :value="ch" />
          </el-select>
          <el-select v-model="filters.status" placeholder="全部状态" clearable style="width: 120px">
            <el-option
              v-for="st in APP_RELEASE_PACKAGE_STATUS_LIST"
              :key="st.value"
              :label="st.label"
              :value="st.value"
            />
          </el-select>
          <div class="filter-spacer" />
          <el-button :icon="Refresh" :loading="packagesLoading" @click="refreshAll">刷新</el-button>
        </div>

        <!-- 版本包表格 -->
        <div class="table-wrap">
          <el-table
            v-loading="packagesLoading"
            :data="packages"
            border
            height="100%"
            empty-text="当前筛选条件下暂无版本包，点击右上角「发布新版本」上传 WGT 或整包"
          >
            <el-table-column label="版本信息" min-width="180" fixed="left">
              <template #default="{ row }">
                <div class="ver-cell">
                  <div class="ver-line">
                    <span class="ver-name font-mono-code">{{ row.versionName }}</span>
                    <span class="ver-code font-mono-code">code {{ row.versionCode }}</span>
                  </div>
                  <div class="ver-sub">
                    <span class="channel-chip font-mono-code">{{ row.channel }}</span>
                    <span v-if="row.minNativeVersionCode" class="native-req font-mono-code">
                      宿主 ≥ {{ row.minNativeVersionCode }}
                    </span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="平台 / 包类型" width="150">
              <template #default="{ row }">
                <div class="tag-pair">
                  <span
                    class="enum-pill"
                    :style="{
                      color: getAppReleasePlatformMeta(row.platform).color,
                      backgroundColor: getAppReleasePlatformMeta(row.platform).bgColor,
                      borderColor: getAppReleasePlatformMeta(row.platform).borderColor
                    }"
                  >
                    {{ getAppReleasePlatformMeta(row.platform).shortLabel }}
                  </span>
                  <span
                    class="enum-pill font-mono-code"
                    :style="{
                      color: getAppReleasePackageTypeMeta(row.packageType).color,
                      backgroundColor: getAppReleasePackageTypeMeta(row.packageType).bgColor,
                      borderColor: getAppReleasePackageTypeMeta(row.packageType).borderColor
                    }"
                  >
                    {{ getAppReleasePackageTypeMeta(row.packageType).shortLabel }}
                  </span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="状态" width="96">
              <template #default="{ row }">
                <span
                  class="enum-pill"
                  :style="{
                    color: getAppReleasePackageStatusMeta(row.status).color,
                    backgroundColor: getAppReleasePackageStatusMeta(row.status).bgColor,
                    borderColor: getAppReleasePackageStatusMeta(row.status).borderColor
                  }"
                >
                  {{ getAppReleasePackageStatusMeta(row.status).label }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="放量与更新策略" min-width="200">
              <template #default="{ row }">
                <div class="rollout-cell">
                  <div class="rollout-top">
                    <span class="rollout-pct font-mono-code">灰度 {{ row.rolloutPercent }}%</span>
                    <span v-if="row.whitelistDevices.length" class="wl-chip">
                      白名单 {{ row.whitelistDevices.length }}
                    </span>
                    <el-tag v-if="row.forceUpdate" type="danger" size="small" effect="plain">强制</el-tag>
                    <el-tag v-else-if="row.silentUpdate" type="info" size="small" effect="plain">静默</el-tag>
                  </div>
                  <div class="rollout-bar">
                    <div class="rollout-fill" :style="{ width: `${row.rolloutPercent}%` }" />
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="包体与校验" min-width="220">
              <template #default="{ row }">
                <div class="file-cell">
                  <div class="file-top">
                    <a
                      v-if="row.downloadUrl"
                      :href="row.downloadUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="file-link"
                      :title="row.downloadUrl"
                    >
                      <el-icon :size="13"><Download /></el-icon>
                      <span>{{ row.fileName || row.downloadUrl }}</span>
                    </a>
                    <span v-else class="file-size">默认应用市场跳转</span>
                    <span v-if="row.fileSize > 0" class="file-size font-mono-code">
                      {{ formatFileSize(row.fileSize) }}
                    </span>
                  </div>
                  <div v-if="row.checksumSha256" class="hash-row">
                    <span class="hash-text font-mono-code">SHA256: {{ row.checksumSha256.slice(0, 14) }}…</span>
                    <button
                      type="button"
                      class="hash-copy"
                      title="复制完整 SHA-256"
                      @click="handleCopy(row.checksumSha256, 'SHA-256 校验码')"
                    >
                      复制
                    </button>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="更新说明" min-width="220">
              <template #default="{ row }">
                <div class="notes-cell" :title="row.releaseNotes">
                  {{ row.releaseNotes || '—' }}
                </div>
              </template>
            </el-table-column>

            <el-table-column label="发布信息" width="160">
              <template #default="{ row }">
                <div class="meta-cell">
                  <div>{{ formatTime(row.publishedAt || row.createdAt) }}</div>
                  <div class="meta-sub">
                    {{ row.publishedByName || row.createdByName || '系统' }} · 下载 {{ row.downloadCount }}
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column v-if="canManage" label="操作" width="270" fixed="right">
              <template #default="{ row }">
                <div class="row-actions">
                  <el-button
                    v-if="canOperatePackageLifecycle && row.status !== 'PUBLISHED'"
                    type="primary"
                    link
                    size="small"
                    :icon="Promotion"
                    @click="handlePublish(row)"
                  >
                    发布
                  </el-button>
                  <el-button
                    v-if="canOperatePackageLifecycle && row.status !== 'DISABLED'"
                    type="warning"
                    link
                    size="small"
                    @click="handleDisable(row)"
                  >
                    停用
                  </el-button>
                  <el-button
                    v-if="canOperatePackageLifecycle && row.status === 'PUBLISHED'"
                    type="primary"
                    link
                    size="small"
                    @click="openQuickRollout(row)"
                  >
                    调灰度
                  </el-button>
                  <el-button
                    v-if="canOperatePackageLifecycle && row.status === 'PUBLISHED'"
                    type="warning"
                    link
                    size="small"
                    :icon="RefreshLeft"
                    @click="handleRollback(row)"
                  >
                    回滚
                  </el-button>
                  <el-button
                    v-if="canEditPackage(row)"
                    link
                    size="small"
                    @click="openEditPackage(row)"
                  >
                    编辑
                  </el-button>
                  <el-button
                    v-if="canOperatePackageLifecycle && row.status !== 'ARCHIVED'"
                    link
                    size="small"
                    @click="handleArchive(row)"
                  >
                    归档
                  </el-button>
                  <el-tooltip
                    v-if="canOperatePackageLifecycle"
                    content="仅停用状态下可删除"
                    placement="top"
                    :disabled="row.status === 'DISABLED'"
                  >
                    <span class="action-tooltip-wrap">
                      <el-button
                        type="danger"
                        link
                        size="small"
                        :disabled="row.status !== 'DISABLED'"
                        @click="handleDeletePackage(row)"
                      >
                        删除
                      </el-button>
                    </span>
                  </el-tooltip>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </template>

      <div v-else class="empty-main">
        <el-empty description="请选择或创建一个应用以开始管理热更新版本" />
      </div>
    </section>

    <!-- 新建 / 编辑应用弹窗 -->
    <AppDialog
      v-model="appDialogVisible"
      :title="editingAppId ? '编辑应用配置' : '新建应用'"
      subtitle="每个应用通过唯一的 appKey 对外提供检查更新接口"
      size="sm"
    >
      <el-form label-position="top">
        <div class="form-grid-2">
          <el-form-item label="应用名称" required>
            <el-input v-model="appForm.name" placeholder="如：示例移动应用" maxlength="100" />
          </el-form-item>
          <el-form-item label="应用标识 (appKey)" required>
            <el-input
              v-model="appForm.appKey"
              placeholder="如：gridflow-app"
              maxlength="64"
              class="font-mono-code"
            />
          </el-form-item>
        </div>
        <div class="form-grid-2">
          <el-form-item label="UniApp AppID">
            <el-input
              v-model="appForm.uniAppId"
              placeholder="如：__UNI__DEMO001"
              maxlength="64"
              class="font-mono-code"
            />
          </el-form-item>
          <el-form-item label="应用包名 / Bundle ID">
            <el-input
              v-model="appForm.packageName"
              placeholder="如：com.example.app"
              maxlength="128"
              class="font-mono-code"
            />
          </el-form-item>
        </div>
        <div class="form-grid-2">
          <el-form-item label="关联研发项目（用于引入发版要点）">
            <el-select v-model="appForm.projectId" placeholder="可选关联项目" clearable filterable style="width: 100%">
              <el-option
                v-for="p in workspace.projects"
                :key="p.id"
                :label="p.name"
                :value="p.id"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="应用状态">
            <el-radio-group v-model="appForm.status">
              <el-radio-button value="ACTIVE">启用</el-radio-button>
              <el-radio-button value="DISABLED">停用</el-radio-button>
            </el-radio-group>
          </el-form-item>
        </div>
        <el-form-item label="应用简介">
          <el-input
            v-model="appForm.description"
            type="textarea"
            :rows="2"
            placeholder="说明该客户端的用途与端类型"
            maxlength="500"
          />
        </el-form-item>
        <el-form-item label="内部备注">
          <el-input v-model="appForm.remark" type="textarea" :rows="2" placeholder="可选内部备注" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="appDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="appSubmitting" @click="submitAppForm">
          {{ editingAppId ? '保存修改' : '确认创建' }}
        </el-button>
      </template>
    </AppDialog>

    <!-- 新建 / 编辑版本包抽屉 -->
    <AppDrawer
      v-model="pkgDrawerVisible"
      :title="editingPkgId ? '编辑版本包' : `发布新版本 · ${activeApp?.name || ''}`"
      subtitle="支持上传 WGT/APK/IPA/HAP 到华为云 OBS（自动计算 SHA-256 & MD5）或填写外部链接"
      size="70%"
      mode="form"
    >
      <el-form label-position="top">
        <!-- OBS 上传区（应用市场跳转类型无需上传包体） -->
        <div
          v-if="pkgForm.packageType !== 'STORE'"
          class="upload-zone"
          :class="{ 'is-uploading': pkgUploading }"
          role="button"
          :tabindex="pkgUploading ? -1 : 0"
          :aria-disabled="pkgUploading"
          @click="triggerPackageUpload"
          @keydown.enter.prevent="triggerPackageUpload"
          @keydown.space.prevent="triggerPackageUpload"
        >
          <input
            ref="pkgFileInputRef"
            type="file"
            accept=".wgt,.apk,.ipa,.hap,.zip"
            style="display: none"
            @click.stop
            @change="handlePackageFileSelected"
          />
          <div class="upload-zone-info">
            <el-icon :size="20" class="upload-icon" :class="{ 'is-loading': pkgUploading }">
              <Loading v-if="pkgUploading" />
              <UploadFilled v-else />
            </el-icon>
            <div>
              <div class="upload-title">
                {{ pkgUploading ? '正在上传安装包至华为云 OBS...' : '点击上传安装包至华为云 OBS（最大 150MB）' }}
              </div>
              <div class="upload-sub">
                支持 .wgt / .apk / .ipa / .hap，上传后自动识别包类型、解析 WGT 版本号并生成 SHA-256 / MD5 校验值
              </div>
            </div>
          </div>
        </div>

        <el-form-item
          :label="pkgForm.packageType === 'STORE' ? '应用市场跳转链接 (storeUrl)' : '下载地址 (OBS 链接或外链)'"
          :required="pkgForm.packageType !== 'STORE' || pkgForm.forceUpdate"
        >
          <el-input
            v-model="pkgForm.downloadUrl"
            :placeholder="pkgForm.packageType === 'STORE' ? '可选，如 https://appgallery.huawei.com/...（强制更新必填 HTTPS 链接）' : '上传后自动回填，或手工输入 https://...'"
            class="font-mono-code"
          />
          <div v-if="pkgForm.fileName || pkgForm.checksumSha256" class="uploaded-meta font-mono-code">
            <span v-if="pkgForm.fileName">文件：{{ pkgForm.fileName }}</span>
            <span v-if="pkgForm.fileSize > 0">大小：{{ formatFileSize(pkgForm.fileSize) }}</span>
            <span v-if="pkgForm.checksumSha256">SHA256：{{ pkgForm.checksumSha256.slice(0, 16) }}…</span>
          </div>
        </el-form-item>

        <div class="form-grid-3">
          <el-form-item label="包类型" required>
            <el-select v-model="pkgForm.packageType" style="width: 100%">
              <el-option
                v-for="t in APP_RELEASE_PACKAGE_TYPE_LIST"
                :key="t.value"
                :label="t.label"
                :value="t.value"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="适用平台" required>
            <el-select v-model="pkgForm.platform" style="width: 100%">
              <el-option
                v-for="p in APP_RELEASE_PLATFORM_LIST"
                :key="p.value"
                :label="p.label"
                :value="p.value"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="发布渠道" required>
            <el-select
              v-model="pkgForm.channel"
              filterable
              allow-create
              default-first-option
              style="width: 100%"
            >
              <el-option v-for="ch in channelOptions" :key="ch" :label="ch" :value="ch" />
            </el-select>
          </el-form-item>
        </div>

        <div class="form-grid-3">
          <el-form-item label="展示版本号 (versionName)" required>
            <el-input v-model="pkgForm.versionName" placeholder="如：1.2.3" class="font-mono-code" />
          </el-form-item>
          <el-form-item label="数字版本码 (versionCode)" required>
            <el-input-number
              v-model="pkgForm.versionCode"
              :min="1"
              :max="2147483647"
              controls-position="right"
              style="width: 100%"
            />
          </el-form-item>
          <el-form-item
            v-if="pkgForm.packageType === 'WGT' || pkgForm.packageType === 'STORE'"
            :label="pkgForm.packageType === 'STORE' ? '最低宿主版本码' : '最低宿主版本码 (可选)'"
            :required="pkgForm.packageType === 'STORE'"
          >
            <el-input-number
              v-model="pkgForm.minNativeVersionCode"
              :min="1"
              :max="2147483647"
              controls-position="right"
              :placeholder="pkgForm.packageType === 'STORE' ? '默认等于数字版本码' : '不限制'"
              style="width: 100%"
            />
          </el-form-item>
        </div>

        <div class="strategy-box">
          <div class="strategy-row">
            <div class="strategy-switches">
              <el-checkbox v-model="pkgForm.forceUpdate">强制更新（阻塞用户继续使用旧版）</el-checkbox>
              <el-checkbox
                v-if="pkgForm.packageType === 'WGT'"
                v-model="pkgForm.silentUpdate"
                :disabled="pkgForm.forceUpdate"
              >
                静默热更新（后台下载，下次冷启动生效）
              </el-checkbox>
            </div>
          </div>

          <el-form-item :label="`灰度放量比例：${pkgForm.rolloutPercent}%`">
            <div class="rollout-slider-row">
              <el-slider v-model="pkgForm.rolloutPercent" :min="0" :max="100" style="flex: 1" />
              <div class="preset-btns">
                <el-button
                  v-for="pct in [0, 10, 30, 50, 100]"
                  :key="pct"
                  size="small"
                  :type="pkgForm.rolloutPercent === pct ? 'primary' : 'default'"
                  plain
                  @click="pkgForm.rolloutPercent = pct"
                >
                  {{ pct }}%
                </el-button>
              </div>
            </div>
          </el-form-item>

          <el-form-item label="测试白名单设备 ID（每行或逗号分隔，即使灰度 0% 也能优先命中）">
            <el-input
              v-model="pkgForm.whitelistText"
              type="textarea"
              :rows="2"
              placeholder="例如：dev-ios-001, dev-android-002"
              class="font-mono-code"
            />
          </el-form-item>
        </div>

        <el-form-item>
          <template #label>
            <div class="notes-label-row">
              <span>更新说明（客户端弹窗文案）</span>
              <el-popover
                v-model:visible="highlightPopoverOpen"
                placement="bottom-end"
                :width="440"
                trigger="click"
                @show="loadHighlights"
              >
                <template #reference>
                  <el-button type="primary" link size="small" :icon="Tickets">
                    从研发需求引入要点
                  </el-button>
                </template>
                <div v-loading="highlightLoading" class="highlight-picker">
                  <div class="highlight-tip">
                    点击即可追加至更新说明（来源于{{ activeApp?.project ? `「${activeApp.project.name}」` : '全部项目' }}近期已完成/已上线需求）
                  </div>
                  <div class="highlight-list">
                    <button
                      v-for="c in highlightCandidates"
                      :key="`${c.source}-${c.id}`"
                      type="button"
                      class="highlight-item"
                      @click="appendHighlightCandidate(c)"
                    >
                      <div class="highlight-title">{{ c.title }}</div>
                      <div class="highlight-sub">{{ c.code }} · {{ c.subLabel }}</div>
                    </button>
                    <el-empty
                      v-if="!highlightLoading && highlightCandidates.length === 0"
                      description="暂无可引入的已完成需求"
                      :image-size="44"
                    />
                  </div>
                </div>
              </el-popover>
            </div>
          </template>
          <el-input
            v-model="pkgForm.releaseNotes"
            type="textarea"
            :rows="5"
            placeholder="1. 新增 xxx 功能&#10;2. 修复 xxx 已知问题"
          />
        </el-form-item>

        <el-form-item v-if="!editingPkgId">
          <el-checkbox v-model="pkgForm.publishImmediately" :disabled="!canOperatePackageLifecycle">
            {{
              canOperatePackageLifecycle
                ? '创建后立即发布生效（取消勾选则保存为草稿，稍后再发布）'
                : '创建后立即发布生效（仅发布专人可操作，当前将保存为草稿）'
            }}
          </el-checkbox>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="pkgDrawerVisible = false">取消</el-button>
        <el-button type="primary" :loading="pkgSubmitting" @click="submitPackageForm">
          {{
            editingPkgId
              ? '保存修改'
              : canOperatePackageLifecycle && pkgForm.publishImmediately
                ? '确认发布'
                : '保存草稿'
          }}
        </el-button>
      </template>
    </AppDrawer>

    <!-- 快速调整灰度弹窗 -->
    <AppDialog
      v-model="rolloutDialogVisible"
      title="调整线上灰度与更新策略"
      :subtitle="rolloutTargetPkg ? `${rolloutTargetPkg.versionName} (code ${rolloutTargetPkg.versionCode}) · ${rolloutTargetPkg.channel}` : ''"
      size="sm"
    >
      <el-form label-position="top">
        <el-form-item :label="`灰度放量比例：${rolloutForm.rolloutPercent}%`">
          <div class="rollout-slider-row">
            <el-slider v-model="rolloutForm.rolloutPercent" :min="0" :max="100" style="flex: 1" />
            <div class="preset-btns">
              <el-button
                v-for="pct in [0, 10, 30, 50, 100]"
                :key="pct"
                size="small"
                :type="rolloutForm.rolloutPercent === pct ? 'primary' : 'default'"
                plain
                @click="rolloutForm.rolloutPercent = pct"
              >
                {{ pct }}%
              </el-button>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="白名单设备 ID（每行或逗号分隔）">
          <el-input
            v-model="rolloutForm.whitelistText"
            type="textarea"
            :rows="3"
            class="font-mono-code"
          />
        </el-form-item>
        <div class="strategy-switches">
          <el-checkbox v-model="rolloutForm.forceUpdate">强制更新</el-checkbox>
          <el-checkbox v-model="rolloutForm.silentUpdate" :disabled="rolloutForm.forceUpdate">
            静默热更新
          </el-checkbox>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="rolloutDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="rolloutSaving" @click="saveQuickRollout">
          保存并立即生效
        </el-button>
      </template>
    </AppDialog>

    <!-- 客户端接入文档抽屉 -->
    <AppDrawer
      v-model="guideDrawerVisible"
      :title="`客户端接入文档 · ${activeApp?.name || ''}`"
      subtitle="免登录公开检查更新接口说明、cURL 调试命令与 UniApp 接入示例"
      size="lg"
    >
      <div class="guide-section">
        <div class="guide-heading-row">
          <h4 class="guide-heading">1. 公开检查更新接口（cURL 示例）</h4>
          <el-button link type="primary" size="small" @click="handleCopy(curlExample, 'cURL 命令')">
            复制命令
          </el-button>
        </div>
        <pre class="code-block font-mono-code">{{ curlExample }}</pre>
      </div>

      <div class="guide-section">
        <div class="guide-heading-row">
          <h4 class="guide-heading">2. UniApp / 客户端接入示例</h4>
          <el-button link type="primary" size="small" @click="handleCopy(uniappSnippet, '接入代码')">
            复制代码
          </el-button>
        </div>
        <pre class="code-block font-mono-code">{{ uniappSnippet }}</pre>
      </div>
    </AppDrawer>
  </div>
</template>

<style scoped>
.release-page {
  display: flex;
  flex: 1;
  min-height: 0;
  height: 100%;
  background: var(--surface-canvas);
}

.app-rail {
  width: 264px;
  flex-shrink: 0;
  border-right: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.rail-head {
  padding: 14px 14px 12px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rail-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.rail-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.rail-list {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.app-card {
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.app-card:hover {
  border-color: var(--brand-primary);
}

.app-card.is-active {
  border-color: var(--brand-primary);
  background: oklch(0.97 0.015 255);
  box-shadow: 0 1px 4px rgba(37, 99, 235, 0.08);
}

.app-card.is-disabled {
  opacity: 0.65;
}

.app-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.app-card-name-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}

.status-dot.is-on {
  background: #16a34a;
}

.status-dot.is-off {
  background: #94a3b8;
}

.app-card-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.app-card-ops {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 120ms ease;
}

.app-card:hover .app-card-ops,
.app-card.is-active .app-card-ops {
  opacity: 1;
}

.icon-mini {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.icon-mini:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.icon-mini.is-danger:hover {
  background: #fee2e2;
  color: #dc2626;
}

.app-card-key {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.app-card-meta {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.latest-pill {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 5px;
  background: #eff6ff;
  color: #1d4ed8;
}

.latest-pill.is-empty {
  background: var(--surface-hover);
  color: var(--text-muted);
}

.pkg-count {
  font-size: 11px;
  color: var(--text-muted);
}

/* 右侧主区 */
.release-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 16px 20px;
  gap: 12px;
}

.release-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.header-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.header-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}

.key-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  cursor: pointer;
}

.key-badge:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.project-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.project-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--p-color, #2563eb);
}

.header-desc {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.kpi-item {
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.kpi-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.kpi-value {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.kpi-value.is-green {
  color: #15803d;
}

.kpi-sub {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--text-secondary);
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.filter-spacer {
  flex: 1;
}

.table-wrap {
  flex: 1;
  min-height: 0;
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-card);
}

.ver-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ver-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.ver-name {
  font-weight: 700;
  font-size: 13.5px;
  color: var(--text-primary);
}

.ver-code {
  font-size: 11.5px;
  color: var(--text-muted);
}

.ver-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.channel-chip {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface-hover);
  color: var(--text-secondary);
}

.native-req {
  font-size: 11px;
  color: #b45309;
}

.tag-pair {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.enum-pill {
  display: inline-flex;
  align-items: center;
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid transparent;
  line-height: 1.3;
}

.rollout-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.rollout-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rollout-pct {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.wl-chip {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #f5f3ff;
  color: #6d28d9;
}

.rollout-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--surface-hover);
  overflow: hidden;
}

.rollout-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--brand-primary);
}

.file-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.file-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.file-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--brand-primary);
  text-decoration: none;
  font-size: 12.5px;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-link:hover {
  text-decoration: underline;
}

.file-size {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.hash-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.hash-text {
  font-size: 11px;
  color: var(--text-muted);
}

.hash-copy {
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 11px;
  cursor: pointer;
  padding: 0;
}

.notes-cell {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: pre-line;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.meta-cell {
  font-size: 12px;
  color: var(--text-primary);
}

.meta-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.row-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.action-tooltip-wrap {
  display: inline-flex;
  align-items: center;
}

.empty-main {
  flex: 1;
  display: grid;
  place-items: center;
}

/* 表单与抽屉 */
.form-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.form-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.upload-zone {
  margin-bottom: 16px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px dashed var(--brand-primary);
  background: oklch(0.98 0.01 255);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  user-select: none;
  transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
}

.upload-zone:hover:not(.is-uploading) {
  background: oklch(0.96 0.018 255);
  box-shadow: 0 2px 8px oklch(0.55 0.16 255 / 0.1);
}

.upload-zone:focus-visible {
  outline: 2px solid var(--brand-primary);
  outline-offset: 2px;
}

.upload-zone.is-uploading {
  cursor: not-allowed;
  opacity: 0.72;
}

.upload-zone-info {
  display: flex;
  align-items: center;
  gap: 10px;
}

.upload-icon {
  color: var(--brand-primary);
  flex-shrink: 0;
}

.upload-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.upload-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.uploaded-meta {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.strategy-box {
  padding: 14px;
  margin-bottom: 16px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
}

.strategy-switches {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.rollout-slider-row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  flex-wrap: wrap;
}

.preset-btns {
  display: flex;
  gap: 4px;
}

.notes-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.highlight-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.highlight-tip {
  font-size: 11.5px;
  color: var(--text-muted);
}

.highlight-list {
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.highlight-item {
  text-align: left;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
  cursor: pointer;
}

.highlight-item:hover {
  border-color: var(--brand-primary);
  background: #eff6ff;
}

.highlight-title {
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.4;
}

.highlight-sub {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
}

/* 接入文档抽屉 */
.guide-section {
  margin-bottom: 18px;
}

.guide-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.guide-heading {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.code-block {
  margin: 0;
  padding: 12px 14px;
  background: #0f172a;
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
  border-radius: 8px;
}
</style>
