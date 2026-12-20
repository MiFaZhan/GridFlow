<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Bell,
  CopyDocument,
  Delete,
  Document,
  Key,
  Link,
  Lock,
  OfficeBuilding,
  Plus,
  Refresh,
  Search,
  TopRight,
  Upload
} from '@element-plus/icons-vue'
import type {
  DemoAuditLogDTO,
  DemoCompanyProfileDTO,
  DemoHealthLogDTO,
  DemoHealthStatusDTO,
  DemoPortalProductDTO,
  DemoPortalTheme,
  DemoSubLink,
  DemoValuePoint
} from '@proj-manager/shared'
import { demoPortalApi } from '@/api/demo-portal'
import { useAuthStore } from '@/stores/auth'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'
import AppDialog from '@/components/common/AppDialog.vue'

const auth = useAuthStore()
const canManage = computed(() => auth.can('demo:portal:manage'))

type ViewTab = 'products' | 'health' | 'audit'
const activeTab = ref<ViewTab>('products')

const loading = ref(false)
const initialLoaded = ref(false)
const runningHealth = ref(false)

const products = ref<DemoPortalProductDTO[]>([])
const company = ref<DemoCompanyProfileDTO>({
  name: '',
  bio: '',
  qualifications: [],
  metrics: [],
  clients: '',
  address: '',
  hotline: '',
  helpUrl: '',
  brochureUrl: ''
})
const hasAccessCode = ref(false)
const alertWebhookUrl = ref('')
const healthSnapshot = ref<Record<string, DemoHealthStatusDTO>>({})
const healthLogs = ref<DemoHealthLogDTO[]>([])
const auditLogs = ref<DemoAuditLogDTO[]>([])

// 筛选条件
const productFilters = reactive({
  status: '' as '' | 'enabled' | 'disabled' | 'healthy' | 'unhealthy',
  theme: '' as '' | DemoPortalTheme,
  keyword: ''
})
const healthFilters = reactive({
  productCode: '',
  status: '' as '' | 'ok' | 'fail'
})
const auditFilters = reactive({
  action: ''
})

// 统计摘要
const summary = computed(() => {
  const list = products.value
  const enabled = list.filter((p) => p.isEnabled)
  let healthy = 0
  let unhealthy = 0
  for (const p of enabled) {
    const h = healthSnapshot.value[p.code]
    if (!h) continue
    if (h.isHealthy) healthy += 1
    else unhealthy += 1
  }
  return {
    total: list.length,
    enabled: enabled.length,
    disabled: list.length - enabled.length,
    healthy,
    unhealthy
  }
})

const overallState = computed<'ok' | 'warn' | 'pending'>(() => {
  if (summary.value.unhealthy > 0) return 'warn'
  if (summary.value.healthy > 0) return 'ok'
  return 'pending'
})

const overallLabel = computed(() => {
  if (overallState.value === 'warn') return `${summary.value.unhealthy} 套环境访问异常`
  if (overallState.value === 'ok') return `${summary.value.healthy} 套演示环境在线`
  return '待执行环境探活'
})

const productNameMap = computed(() => {
  const map: Record<string, string> = {}
  for (const p of products.value) map[p.code] = p.productName
  return map
})

const hasProductFilters = computed(
  () => Boolean(productFilters.status || productFilters.theme || productFilters.keyword.trim())
)

const filteredProducts = computed(() => {
  const kw = productFilters.keyword.trim().toLowerCase()
  return products.value.filter((p) => {
    if (productFilters.status === 'enabled' && !p.isEnabled) return false
    if (productFilters.status === 'disabled' && p.isEnabled) return false
    if (productFilters.status === 'healthy') {
      if (!p.isEnabled || !healthSnapshot.value[p.code]?.isHealthy) return false
    }
    if (productFilters.status === 'unhealthy') {
      if (!p.isEnabled || healthSnapshot.value[p.code]?.isHealthy !== false) return false
    }
    if (productFilters.theme && p.theme !== productFilters.theme) return false
    if (kw) {
      const hay = `${p.productName} ${p.code} ${p.pcUrl} ${p.tenantName} ${p.demoUsername} ${p.miniappName} ${p.audience}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

const filteredHealthLogs = computed(() =>
  healthLogs.value.filter((row) => {
    if (healthFilters.productCode && row.productCode !== healthFilters.productCode) return false
    if (healthFilters.status === 'ok' && !row.isHealthy) return false
    if (healthFilters.status === 'fail' && row.isHealthy) return false
    return true
  })
)

const filteredAuditLogs = computed(() =>
  auditLogs.value.filter((row) => {
    if (auditFilters.action && row.action !== auditFilters.action) return false
    return true
  })
)

function setStatusFilter(val: '' | 'enabled' | 'disabled' | 'healthy' | 'unhealthy') {
  activeTab.value = 'products'
  productFilters.status = productFilters.status === val ? '' : val
}

function resetProductFilters() {
  productFilters.status = ''
  productFilters.theme = ''
  productFilters.keyword = ''
}

// ============================================================================
// 数据加载
// ============================================================================
async function loadBootstrap() {
  loading.value = true
  try {
    const data = await demoPortalApi.bootstrap()
    products.value = data.products
    company.value = data.company
    hasAccessCode.value = data.security.hasAccessCode
    alertWebhookUrl.value = data.security.alertWebhookUrl || ''
    healthSnapshot.value = data.healthSnapshot
    healthLogs.value = data.healthLogs
    auditLogs.value = data.auditLogs
    initialLoaded.value = true
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadBootstrap()
})

// ============================================================================
// 快捷工具动作
// ============================================================================
const publicPortalUrl = computed(() => `${window.location.origin}/demo`)

function openPublicPortal() {
  window.open('/demo', '_blank', 'noopener')
}

async function copyPortalUrl() {
  await copyText(publicPortalUrl.value)
  ElMessage.success(`已复制演示门户地址：${publicPortalUrl.value}`)
}

async function copyValue(val: string, label: string) {
  await copyText(val)
  ElMessage.success(`已复制${label}`)
}

function stripProtocol(url: string) {
  return url.replace(/^https?:\/\//i, '')
}

function formatTime(iso: string | null | undefined, fmt = 'MM-DD HH:mm') {
  if (!iso) return '—'
  return dayjs(iso).format(fmt)
}

function parseUaBrief(ua: string) {
  if (!ua) return '—'
  const browser =
    (/Edg\//.test(ua) && 'Edge') ||
    (/Chrome\//.test(ua) && 'Chrome') ||
    (/Safari\//.test(ua) && !/Chrome\//.test(ua) && 'Safari') ||
    (/Firefox\//.test(ua) && 'Firefox') ||
    '浏览器'
  const os =
    (/Windows/.test(ua) && 'Windows') ||
    (/iPhone|iPad/.test(ua) && 'iOS') ||
    (/Android/.test(ua) && 'Android') ||
    (/Mac OS X/.test(ua) && 'macOS') ||
    (/Linux/.test(ua) && 'Linux') ||
    ''
  return os ? `${browser} · ${os}` : browser
}

async function handleRunHealthCheck() {
  if (!canManage.value) return
  runningHealth.value = true
  try {
    const res = await demoPortalApi.runHealthCheck()
    healthSnapshot.value = res.snapshot
    ElMessage.success('已完成一轮演示环境探活')
    await loadBootstrap()
  } finally {
    runningHealth.value = false
  }
}

// ============================================================================
// 产品线新增 / 编辑抽屉（AppDrawer）
// ============================================================================
const productDrawerOpen = ref(false)
const productDrawerMode = ref<'create' | 'edit'>('edit')
const productSaving = ref(false)
const uploadingQr = ref(false)
const qrFileInputRef = ref<HTMLInputElement | null>(null)

const productForm = reactive({
  code: '',
  theme: 'light' as DemoPortalTheme,
  indexLabel: '',
  audience: '',
  productName: '',
  thesis: '',
  valuePoints: [] as DemoValuePoint[],
  pcUrl: '',
  pcEntryUrl: '',
  subLinks: [] as DemoSubLink[],
  tenantName: '',
  demoUsername: '',
  hasPassword: false,
  newPassword: '',
  clearPassword: false,
  miniappName: '',
  miniappDesc: '',
  miniappQrUrl: '',
  sortOrder: 10,
  isEnabled: true
})

function openCreateProductDrawer() {
  productDrawerMode.value = 'create'
  const maxSort = products.value.reduce((m, p) => Math.max(m, p.sortOrder), 0)
  Object.assign(productForm, {
    code: '',
    theme: (products.value.length % 2 === 1 ? 'tint' : 'light') as DemoPortalTheme,
    indexLabel: `0${products.value.length + 1} · PRODUCT`,
    audience: '',
    productName: '',
    thesis: '',
    valuePoints: [
      { head: '', sub: '' },
      { head: '', sub: '' },
      { head: '', sub: '' }
    ],
    pcUrl: '',
    pcEntryUrl: '',
    subLinks: [],
    tenantName: '',
    demoUsername: '',
    hasPassword: false,
    newPassword: '',
    clearPassword: false,
    miniappName: '',
    miniappDesc: '',
    miniappQrUrl: '',
    sortOrder: maxSort > 0 ? maxSort + 10 : 10,
    isEnabled: true
  })
  productDrawerOpen.value = true
}

function openEditProductDrawer(row: DemoPortalProductDTO) {
  productDrawerMode.value = 'edit'
  Object.assign(productForm, {
    code: row.code,
    theme: row.theme,
    indexLabel: row.indexLabel,
    audience: row.audience,
    productName: row.productName,
    thesis: row.thesis,
    valuePoints: row.valuePoints.map((v) => ({ ...v })),
    pcUrl: row.pcUrl,
    pcEntryUrl: row.pcEntryUrl,
    subLinks: row.subLinks.map((s) => ({ ...s })),
    tenantName: row.tenantName,
    demoUsername: row.demoUsername,
    hasPassword: row.hasPassword,
    newPassword: '',
    clearPassword: false,
    miniappName: row.miniappName,
    miniappDesc: row.miniappDesc,
    miniappQrUrl: row.miniappQrUrl,
    sortOrder: row.sortOrder,
    isEnabled: row.isEnabled
  })
  productDrawerOpen.value = true
}

function addValuePoint() {
  if (productForm.valuePoints.length >= 6) return
  productForm.valuePoints.push({ head: '', sub: '' })
}

function removeValuePoint(idx: number) {
  productForm.valuePoints.splice(idx, 1)
}

function addSubLink() {
  if (productForm.subLinks.length >= 12) return
  productForm.subLinks.push({ label: '', url: '' })
}

function removeSubLink(idx: number) {
  productForm.subLinks.splice(idx, 1)
}

function triggerQrUpload() {
  qrFileInputRef.value?.click()
}

async function onQrFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  uploadingQr.value = true
  try {
    const res = await demoPortalApi.uploadAsset(file)
    productForm.miniappQrUrl = res.url
    ElMessage.success('小程序码已上传到对象存储，点击「保存」生效')
  } finally {
    uploadingQr.value = false
  }
}

async function submitProductDrawer() {
  if (productDrawerMode.value === 'create' && !productForm.code.trim()) {
    ElMessage.warning('请填写产品唯一编码（英文小写，如 core-app / ops-suite）')
    return
  }
  if (!productForm.productName.trim() || !productForm.pcUrl.trim()) {
    ElMessage.warning('产品全称与 PC 演示主地址不能为空')
    return
  }

  const payload = {
    theme: productForm.theme,
    indexLabel: productForm.indexLabel.trim(),
    audience: productForm.audience.trim(),
    productName: productForm.productName.trim(),
    thesis: productForm.thesis.trim(),
    valuePoints: productForm.valuePoints
      .map((v) => ({ head: v.head.trim(), sub: v.sub.trim() }))
      .filter((v) => v.head || v.sub),
    pcUrl: productForm.pcUrl.trim(),
    pcEntryUrl: (productForm.pcEntryUrl || productForm.pcUrl).trim(),
    subLinks: productForm.subLinks
      .map((s) => ({ label: s.label.trim(), url: s.url.trim() }))
      .filter((s) => s.label && s.url),
    tenantName: productForm.tenantName.trim(),
    demoUsername: productForm.demoUsername.trim(),
    demoPassword: productForm.newPassword || undefined,
    clearPassword: productForm.clearPassword || undefined,
    miniappName: productForm.miniappName.trim(),
    miniappDesc: productForm.miniappDesc.trim(),
    miniappQrUrl: productForm.miniappQrUrl.trim(),
    sortOrder: productForm.sortOrder,
    isEnabled: productForm.isEnabled
  }

  productSaving.value = true
  try {
    if (productDrawerMode.value === 'create') {
      await demoPortalApi.createProduct({ ...payload, code: productForm.code.trim() })
      ElMessage.success(`已新增演示产品线「${payload.productName}」`)
    } else {
      await demoPortalApi.updateProduct(productForm.code, payload)
      ElMessage.success('产品演示配置已保存并即时生效')
    }
    productDrawerOpen.value = false
    await loadBootstrap()
  } finally {
    productSaving.value = false
  }
}

async function toggleProductEnabled(row: DemoPortalProductDTO) {
  if (!canManage.value) return
  const nextEnabled = !row.isEnabled
  if (!nextEnabled) {
    try {
      await ElMessageBox.confirm(
        `停用「${row.productName}」后，公开演示门户将暂时隐藏该产品卡片（可随时重新启用）。`,
        '停用演示产品线',
        { type: 'warning', confirmButtonText: '确认停用', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
  }
  await demoPortalApi.updateProduct(row.code, {
    theme: row.theme,
    indexLabel: row.indexLabel,
    audience: row.audience,
    productName: row.productName,
    thesis: row.thesis,
    valuePoints: row.valuePoints,
    pcUrl: row.pcUrl,
    pcEntryUrl: row.pcEntryUrl,
    subLinks: row.subLinks,
    tenantName: row.tenantName,
    demoUsername: row.demoUsername,
    miniappName: row.miniappName,
    miniappDesc: row.miniappDesc,
    miniappQrUrl: row.miniappQrUrl,
    sortOrder: row.sortOrder,
    isEnabled: nextEnabled
  })
  ElMessage.success(nextEnabled ? '已重新启用展示' : '已停用展示')
  await loadBootstrap()
}

async function handleDeleteProduct(row: DemoPortalProductDTO) {
  if (!canManage.value) return
  try {
    await ElMessageBox.confirm(
      `确定删除演示产品线「${row.productName}（${row.code}）」吗？删除后将从公开演示门户彻底移除。`,
      '删除演示产品线',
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
  await demoPortalApi.deleteProduct(row.code)
  ElMessage.success('已删除产品线')
  await loadBootstrap()
}

// ============================================================================
// 公司资料与画册抽屉（AppDrawer）
// ============================================================================
const companyDrawerOpen = ref(false)
const companySaving = ref(false)
const uploadingBrochure = ref(false)
const brochureFileInputRef = ref<HTMLInputElement | null>(null)

const companyForm = reactive<DemoCompanyProfileDTO & { qualificationsText: string }>({
  name: '',
  bio: '',
  qualifications: [],
  qualificationsText: '',
  metrics: [],
  clients: '',
  address: '',
  hotline: '',
  helpUrl: '',
  brochureUrl: ''
})

function openCompanyDrawer() {
  companyForm.name = company.value.name || ''
  companyForm.bio = company.value.bio || ''
  companyForm.qualifications = [...(company.value.qualifications || [])]
  companyForm.qualificationsText = companyForm.qualifications.join('、')
  companyForm.metrics = (company.value.metrics || []).map((m) => ({
    value: m.value || '',
    suffix: m.suffix || '',
    label: m.label || ''
  }))
  companyForm.clients = company.value.clients || ''
  companyForm.address = company.value.address || ''
  companyForm.hotline = company.value.hotline || ''
  companyForm.helpUrl = company.value.helpUrl || ''
  companyForm.brochureUrl = company.value.brochureUrl || ''
  companyDrawerOpen.value = true
}

function addMetricRow() {
  if (companyForm.metrics.length >= 8) return
  companyForm.metrics.push({ value: '', suffix: '', label: '' })
}

function removeMetricRow(idx: number) {
  companyForm.metrics.splice(idx, 1)
}

function triggerBrochureUpload() {
  brochureFileInputRef.value?.click()
}

async function onBrochureFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  uploadingBrochure.value = true
  try {
    const res = await demoPortalApi.uploadAsset(file)
    companyForm.brochureUrl = res.url
    ElMessage.success('产品画册 PDF 已上传到对象存储，点击「保存」生效')
  } finally {
    uploadingBrochure.value = false
  }
}

async function submitCompanyDrawer() {
  if (!companyForm.name.trim()) {
    ElMessage.warning('公司名称不能为空')
    return
  }
  companySaving.value = true
  try {
    const qualifications = companyForm.qualificationsText
      .split(/[、,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    await demoPortalApi.updateCompany({
      name: companyForm.name.trim(),
      bio: companyForm.bio.trim(),
      qualifications,
      metrics: companyForm.metrics
        .map((m) => ({
          value: m.value.trim(),
          suffix: (m.suffix || '').trim(),
          label: m.label.trim()
        }))
        .filter((m) => m.value || m.label),
      clients: companyForm.clients.trim(),
      address: companyForm.address.trim(),
      hotline: companyForm.hotline.trim(),
      helpUrl: companyForm.helpUrl.trim(),
      brochureUrl: companyForm.brochureUrl.trim()
    })
    ElMessage.success('公司资料与宣传册配置已保存')
    companyDrawerOpen.value = false
    await loadBootstrap()
  } finally {
    companySaving.value = false
  }
}

// ============================================================================
// 访问口令与告警 Webhook 弹窗（AppDialog）
// ============================================================================
const securityDialogOpen = ref(false)
const securitySaving = ref(false)
const testingWebhook = ref(false)
const securityForm = reactive({
  newAccessCode: '',
  alertWebhookUrl: ''
})

function openSecurityDialog() {
  securityForm.newAccessCode = ''
  securityForm.alertWebhookUrl = alertWebhookUrl.value
  securityDialogOpen.value = true
}

async function handleTestWebhook() {
  const url = securityForm.alertWebhookUrl.trim()
  if (!url) {
    ElMessage.warning('请先填写钉钉或企业微信 Webhook 地址')
    return
  }
  testingWebhook.value = true
  try {
    await demoPortalApi.testWebhook(url)
    ElMessage.success('测试告警消息已发送，请检查群机器人')
  } finally {
    testingWebhook.value = false
  }
}

async function submitSecurityDialog() {
  securitySaving.value = true
  try {
    const res = await demoPortalApi.updateSecurity({
      newAccessCode: securityForm.newAccessCode.trim() || undefined,
      alertWebhookUrl: securityForm.alertWebhookUrl.trim()
    })
    ElMessage.success(res.changed.length > 0 ? `已更新：${res.changed.join('、')}` : '安全配置已保存')
    securityDialogOpen.value = false
    await loadBootstrap()
  } finally {
    securitySaving.value = false
  }
}

// ============================================================================
// 小程序码预览弹窗（AppDialog）
// ============================================================================
const previewQrProduct = ref<DemoPortalProductDTO | null>(null)
const qrPreviewOpen = computed({
  get: () => Boolean(previewQrProduct.value),
  set: (v: boolean) => {
    if (!v) previewQrProduct.value = null
  }
})
</script>

<template>
  <div class="sys-page">
    <!-- 顶部统一 Header -->
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">演示门户配置</h1>
            <span class="pm-kicker">DEMO PORTAL</span>
            <span
              class="pm-pill compact-pill"
              :style="
                overallState === 'ok'
                  ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                  : overallState === 'warn'
                    ? { color: '#b91c1c', backgroundColor: '#fef2f2', borderColor: '#fecaca' }
                    : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
              "
            >
              <span
                class="pm-pill-dot"
                :style="{
                  background:
                    overallState === 'ok'
                      ? '#16a34a'
                      : overallState === 'warn'
                        ? '#dc2626'
                        : '#94a3b8'
                }"
              />
              {{ overallLabel }}
            </span>
          </div>
          <p class="page-sub">
            管理对外产品演示门户、AES-256-GCM 加密演示账号密码、微信小程序体验码、公司宣传册及 5 分钟定时探活告警
          </p>
        </div>

        <div class="header-actions">
          <el-button size="small" :icon="OfficeBuilding" @click="openCompanyDrawer">
            公司资料
          </el-button>
          <el-button v-if="canManage" size="small" :icon="Key" @click="openSecurityDialog">
            口令与告警
          </el-button>
          <el-button
            v-if="canManage"
            size="small"
            :icon="Bell"
            :loading="runningHealth"
            @click="handleRunHealthCheck"
          >
            立即探活
          </el-button>
          <el-button size="small" :icon="TopRight" @click="openPublicPortal">
            打开门户
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="loading" @click="loadBootstrap">
            刷新
          </el-button>
          <el-button
            v-if="canManage"
            size="small"
            type="primary"
            :icon="Plus"
            @click="openCreateProductDrawer"
          >
            新增产品线
          </el-button>
        </div>
      </div>

      <!-- 统计与门户状态摘要条 -->
      <div class="summary-strip">
        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': activeTab === 'products' && productFilters.status === '' }"
          @click="
            () => {
              activeTab = 'products'
              productFilters.status = ''
            }
          "
        >
          <span class="sum-label">产品线</span>
          <span class="sum-val font-mono-code text-slate-900">{{ summary.total }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': activeTab === 'products' && productFilters.status === 'enabled' }"
          @click="setStatusFilter('enabled')"
        >
          <span class="sum-label">启用中</span>
          <span class="sum-val font-mono-code text-emerald-700">{{ summary.enabled }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': activeTab === 'products' && productFilters.status === 'disabled' }"
          @click="setStatusFilter('disabled')"
        >
          <span class="sum-label">已停用</span>
          <span class="sum-val font-mono-code text-slate-500">{{ summary.disabled }}</span>
        </button>

        <button
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': activeTab === 'products' && productFilters.status === 'healthy' }"
          @click="setStatusFilter('healthy')"
        >
          <span class="sum-label">探活在线</span>
          <span class="sum-val font-mono-code text-blue-600">{{ summary.healthy }}</span>
        </button>

        <button
          v-if="summary.unhealthy > 0"
          type="button"
          class="sum-chip sum-chip-btn"
          :class="{ 'is-active': activeTab === 'products' && productFilters.status === 'unhealthy' }"
          @click="setStatusFilter('unhealthy')"
        >
          <span class="sum-label">访问异常</span>
          <span class="sum-val font-mono-code text-red-600">{{ summary.unhealthy }}</span>
        </button>

        <div class="sum-sep" />

        <div class="sum-chip">
          <span class="sum-label">公开入口</span>
          <code class="token-code font-mono-code">/demo</code>
          <button
            type="button"
            class="mini-ico-btn"
            title="复制公开演示门户链接"
            @click="copyPortalUrl"
          >
            <el-icon :size="12"><CopyDocument /></el-icon>
          </button>
          <button
            type="button"
            class="mini-ico-btn"
            title="新标签打开演示门户"
            @click="openPublicPortal"
          >
            <el-icon :size="12"><TopRight /></el-icon>
          </button>
        </div>

        <div class="sum-sep" />

        <button
          type="button"
          class="sum-inline-link"
          :disabled="!canManage"
          @click="canManage && openSecurityDialog()"
        >
          <span class="sum-label">访问口令</span>
          <span
            class="text-xs font-medium"
            :class="hasAccessCode ? 'text-emerald-700' : 'text-amber-600'"
          >
            {{ hasAccessCode ? '已启用保护' : '未配置' }}
          </span>
        </button>

        <button type="button" class="sum-inline-link" @click="openCompanyDrawer">
          <span class="sum-label">产品画册</span>
          <span
            class="text-xs font-medium"
            :class="company.brochureUrl ? 'text-blue-600' : 'text-slate-400'"
          >
            {{ company.brochureUrl ? '已托管 OBS' : '未上传' }}
          </span>
        </button>
      </div>
    </header>

    <!-- 主体：灰色画布单行视图/筛选条 + 唯一白底台账卡片 -->
    <div class="sys-body">
      <div class="filter-bar">
        <!-- 轻量分段切换器 -->
        <div class="seg-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="seg-tab"
            :class="{ 'is-active': activeTab === 'products' }"
            @click="activeTab = 'products'"
          >
            <span>产品演示台账</span>
            <span class="seg-badge font-mono-code">{{ products.length }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="seg-tab"
            :class="{ 'is-active': activeTab === 'health' }"
            @click="activeTab = 'health'"
          >
            <span>探活记录</span>
            <span class="seg-badge font-mono-code">{{ healthLogs.length }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="seg-tab"
            :class="{ 'is-active': activeTab === 'audit' }"
            @click="activeTab = 'audit'"
          >
            <span>解锁审计</span>
            <span class="seg-badge font-mono-code">{{ auditLogs.length }}</span>
          </button>
        </div>

        <!-- 产品台账筛选 -->
        <template v-if="activeTab === 'products'">
          <el-input
            v-model="productFilters.keyword"
            size="small"
            clearable
            :prefix-icon="Search"
            placeholder="搜索产品名、编码、域名、租户或小程序..."
            style="width: 260px"
          />
          <el-select
            v-model="productFilters.theme"
            size="small"
            clearable
            placeholder="视觉主题"
            style="width: 112px"
          >
            <el-option label="纯瓷白" value="light" />
            <el-option label="浅云灰" value="tint" />
          </el-select>
          <el-button
            v-if="hasProductFilters"
            size="small"
            link
            type="primary"
            @click="resetProductFilters"
          >
            重置筛选
          </el-button>
          <div class="filter-count">
            <template v-if="hasProductFilters">
              命中 <strong class="font-mono-code text-slate-800">{{ filteredProducts.length }}</strong>
              / <span class="font-mono-code">{{ products.length }}</span> 条产品线
            </template>
            <template v-else>
              共 <strong class="font-mono-code text-slate-800">{{ products.length }}</strong> 条产品线
            </template>
          </div>
        </template>

        <!-- 探活日志筛选 -->
        <template v-else-if="activeTab === 'health'">
          <el-select
            v-model="healthFilters.productCode"
            size="small"
            clearable
            placeholder="全部产品线"
            style="width: 180px"
          >
            <el-option
              v-for="p in products"
              :key="p.code"
              :label="`${p.productName} (${p.code})`"
              :value="p.code"
            />
          </el-select>
          <el-select
            v-model="healthFilters.status"
            size="small"
            clearable
            placeholder="探测结果"
            style="width: 112px"
          >
            <el-option label="正常" value="ok" />
            <el-option label="异常" value="fail" />
          </el-select>
          <div class="filter-count">
            最近 <strong class="font-mono-code text-slate-800">{{ filteredHealthLogs.length }}</strong>
            条记录（保留 30 天）
          </div>
        </template>

        <!-- 解锁审计筛选 -->
        <template v-else>
          <el-select
            v-model="auditFilters.action"
            size="small"
            clearable
            placeholder="全部事件"
            style="width: 140px"
          >
            <el-option label="口令解锁成功" value="UNLOCK" />
            <el-option label="口令校验失败" value="UNLOCK_FAIL" />
          </el-select>
          <div class="filter-count">
            最近 <strong class="font-mono-code text-slate-800">{{ filteredAuditLogs.length }}</strong>
            条解锁留痕
          </div>
        </template>
      </div>

      <!-- 白底台账卡片 -->
      <div class="ledger-card">
        <div v-if="!initialLoaded && loading" class="p-6">
          <el-skeleton :rows="6" animated />
        </div>

        <!-- TAB 1: 产品演示台账 -->
        <template v-else-if="activeTab === 'products'">
          <div class="ledger-scroll" :class="{ 'is-dimmed': loading }">
            <table class="pm-grid-table">
              <thead>
                <tr>
                  <th style="width: 24%">产品线 / 定位</th>
                  <th style="width: 21%">PC 演示入口</th>
                  <th style="width: 15%">演示租户与凭据</th>
                  <th style="width: 15%">微信小程序</th>
                  <th style="width: 11%">环境探活</th>
                  <th style="width: 6%">状态</th>
                  <th style="width: 8%">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in filteredProducts"
                  :key="row.code"
                  class="pm-grid-row"
                  :class="{ 'row-muted': !row.isEnabled }"
                >
                  <!-- 产品线 / 定位 -->
                  <td class="pm-grid-cell">
                    <div class="cell-stack">
                      <div class="cell-row">
                        <button
                          type="button"
                          class="row-name-link"
                          @click="openEditProductDrawer(row)"
                        >
                          {{ row.productName }}
                        </button>
                        <span class="code-chip font-mono-code">{{ row.code }}</span>
                        <span
                          class="theme-chip"
                          :class="row.theme === 'tint' ? 'is-tint' : 'is-light'"
                          :title="row.theme === 'tint' ? '浅云灰卡片主题' : '纯瓷白卡片主题'"
                        >
                          {{ row.theme === 'tint' ? '浅云灰' : '纯瓷白' }}
                        </span>
                      </div>
                      <span class="cell-sub truncate" :title="row.thesis || row.audience">
                        {{ row.thesis || row.audience || '未填写一句话定位' }}
                      </span>
                    </div>
                  </td>

                  <!-- PC 演示入口 -->
                  <td class="pm-grid-cell">
                    <div class="cell-stack">
                      <div class="cell-row">
                        <a
                          :href="row.pcEntryUrl || row.pcUrl"
                          target="_blank"
                          rel="noopener"
                          class="url-link font-mono-code truncate"
                          :title="row.pcEntryUrl || row.pcUrl"
                        >
                          {{ stripProtocol(row.pcUrl) }}
                        </a>
                        <button
                          type="button"
                          class="mini-ico-btn"
                          title="复制 PC 演示地址"
                          @click="copyValue(row.pcUrl, ' PC 演示地址')"
                        >
                          <el-icon :size="12"><CopyDocument /></el-icon>
                        </button>
                        <a
                          :href="row.pcEntryUrl || row.pcUrl"
                          target="_blank"
                          rel="noopener"
                          class="mini-ico-btn"
                          title="新标签打开演示系统"
                        >
                          <el-icon :size="12"><TopRight /></el-icon>
                        </a>
                      </div>
                      <div class="cell-sub">
                        <span class="font-mono-code">{{ row.subLinks.length }}</span> 个亮点子入口 ·
                        排序 <span class="font-mono-code">{{ row.sortOrder }}</span>
                      </div>
                    </div>
                  </td>

                  <!-- 演示租户与凭据 -->
                  <td class="pm-grid-cell">
                    <div class="cell-stack">
                      <div class="cell-row">
                        <span class="text-xs font-medium text-slate-800 truncate">
                          {{ row.tenantName || '未填租户' }}
                        </span>
                        <span v-if="row.demoUsername" class="font-mono-code text-[11px] text-slate-500">
                          · {{ row.demoUsername }}
                        </span>
                      </div>
                      <div v-if="row.hasPassword" class="sec-inline">
                        <el-icon :size="11"><Lock /></el-icon>
                        <span>密码已加密托管</span>
                      </div>
                      <span
                        v-else
                        class="pm-pill compact-pill w-fit"
                        style="color: #b45309; background: #fffbeb; border-color: #fde68a"
                      >
                        未设置密码
                      </span>
                    </div>
                  </td>

                  <!-- 微信小程序 -->
                  <td class="pm-grid-cell">
                    <div class="qr-cell">
                      <button
                        v-if="row.miniappQrUrl"
                        type="button"
                        class="qr-thumb"
                        title="点击放大预览小程序码"
                        @click="previewQrProduct = row"
                      >
                        <img :src="row.miniappQrUrl" :alt="row.miniappName" />
                      </button>
                      <div v-else class="qr-thumb is-empty">无码</div>
                      <div class="cell-stack min-w-0">
                        <span class="text-xs font-medium text-slate-800 truncate">
                          {{ row.miniappName || '未配置小程序' }}
                        </span>
                        <span class="cell-sub truncate" :title="row.miniappDesc">
                          {{ row.miniappQrUrl ? '已托管 OBS' : '点击编辑上传体验码' }}
                        </span>
                      </div>
                    </div>
                  </td>

                  <!-- 环境探活 -->
                  <td class="pm-grid-cell">
                    <div v-if="healthSnapshot[row.code]" class="cell-stack">
                      <el-tooltip
                        :content="healthSnapshot[row.code].errorMsg || `HTTP ${healthSnapshot[row.code].httpStatus}`"
                        placement="top"
                      >
                        <span
                          class="pm-pill compact-pill w-fit"
                          :style="
                            healthSnapshot[row.code].isHealthy
                              ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                              : { color: '#b91c1c', backgroundColor: '#fef2f2', borderColor: '#fecaca' }
                          "
                        >
                          <span
                            class="pm-pill-dot"
                            :style="{
                              background: healthSnapshot[row.code].isHealthy ? '#16a34a' : '#dc2626'
                            }"
                          />
                          {{
                            healthSnapshot[row.code].isHealthy
                              ? `在线 · ${healthSnapshot[row.code].latencyMs}ms`
                              : '异常'
                          }}
                        </span>
                      </el-tooltip>
                      <span class="font-mono-code text-[11px] text-slate-400">
                        {{ formatTime(healthSnapshot[row.code].checkedAt) }}
                      </span>
                    </div>
                    <span v-else class="text-xs text-slate-400">待探测</span>
                  </td>

                  <!-- 启用状态 -->
                  <td class="pm-grid-cell">
                    <span
                      class="pm-pill compact-pill"
                      :style="
                        row.isEnabled
                          ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                          : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                      "
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{ background: row.isEnabled ? '#16a34a' : '#94a3b8' }"
                      />
                      {{ row.isEnabled ? '启用' : '停用' }}
                    </span>
                  </td>

                  <!-- 操作 -->
                  <td class="pm-grid-cell">
                    <div class="action-group">
                      <el-button
                        link
                        type="primary"
                        size="small"
                        @click="openEditProductDrawer(row)"
                      >
                        {{ canManage ? '编辑' : '查看' }}
                      </el-button>
                      <el-dropdown v-if="canManage" trigger="click">
                        <el-button link type="info" size="small">更多</el-button>
                        <template #dropdown>
                          <el-dropdown-menu>
                            <el-dropdown-item @click="toggleProductEnabled(row)">
                              {{ row.isEnabled ? '停用展示' : '重新启用' }}
                            </el-dropdown-item>
                            <el-dropdown-item divided @click="handleDeleteProduct(row)">
                              <span style="color: var(--status-danger-fg)">
                                <el-icon><Delete /></el-icon> 删除产品线
                              </span>
                            </el-dropdown-item>
                          </el-dropdown-menu>
                        </template>
                      </el-dropdown>
                    </div>
                  </td>
                </tr>

                <tr v-if="filteredProducts.length === 0">
                  <td colspan="7" class="empty-td">
                    {{ hasProductFilters ? '暂无符合筛选条件的演示产品线' : '暂未添加演示产品线，点击右上角「新增产品线」开始配置' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <footer class="ledger-footer">
            <span class="footer-hint">
              公开演示门户默认隐藏账号密码，内部人员输入口令后 7 天内免重输；修改配置后立即同步至 /demo，无需重启发版
            </span>
            <span class="footer-count font-mono-code">共 {{ filteredProducts.length }} 条产品线</span>
          </footer>
        </template>

        <!-- TAB 2: 探活记录 -->
        <template v-else-if="activeTab === 'health'">
          <div class="ledger-scroll" :class="{ 'is-dimmed': loading }">
            <table class="pm-grid-table">
              <thead>
                <tr>
                  <th style="width: 18%">产品线</th>
                  <th style="width: 32%">探测目标地址</th>
                  <th style="width: 10%">探测状态</th>
                  <th style="width: 12%">HTTP / 耗时</th>
                  <th style="width: 14%">异常信息</th>
                  <th style="width: 14%">探测时间</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in filteredHealthLogs" :key="row.id" class="pm-grid-row">
                  <td class="pm-grid-cell">
                    <div class="cell-row">
                      <span class="text-xs font-medium text-slate-800 truncate">
                        {{ productNameMap[row.productCode] || row.productCode }}
                      </span>
                      <span class="code-chip font-mono-code">{{ row.productCode }}</span>
                    </div>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="font-mono-code text-xs text-slate-600 truncate block" :title="row.targetUrl">
                      {{ row.targetUrl }}
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span
                      class="pm-pill compact-pill"
                      :style="
                        row.isHealthy
                          ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                          : { color: '#b91c1c', backgroundColor: '#fef2f2', borderColor: '#fecaca' }
                      "
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{ background: row.isHealthy ? '#16a34a' : '#dc2626' }"
                      />
                      {{ row.isHealthy ? '正常' : '异常' }}
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="font-mono-code text-xs text-slate-700">
                      {{ row.httpStatus || 'ERR' }} / {{ row.latencyMs }}ms
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="text-xs text-slate-500 truncate block" :title="row.errorMsg">
                      {{ row.errorMsg || '—' }}
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="font-mono-code text-xs text-slate-500">
                      {{ formatTime(row.checkedAt, 'YYYY-MM-DD HH:mm:ss') }}
                    </span>
                  </td>
                </tr>
                <tr v-if="filteredHealthLogs.length === 0">
                  <td colspan="6" class="empty-td">暂无探活记录</td>
                </tr>
              </tbody>
            </table>
          </div>

          <footer class="ledger-footer">
            <span class="footer-hint">
              后台每 5 分钟自动对启用中的演示主地址发起探活；连续 2 次失败将通过配置的钉钉/企微 Webhook 推送告警（30 分钟冷却）
            </span>
            <span class="footer-count font-mono-code">显示 {{ filteredHealthLogs.length }} 条</span>
          </footer>
        </template>

        <!-- TAB 3: 解锁审计 -->
        <template v-else>
          <div class="ledger-scroll" :class="{ 'is-dimmed': loading }">
            <table class="pm-grid-table">
              <thead>
                <tr>
                  <th style="width: 14%">安全事件</th>
                  <th style="width: 15%">客户端 IP</th>
                  <th style="width: 18%">客户端环境</th>
                  <th style="width: 37%">事件摘要</th>
                  <th style="width: 16%">发生时间</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in filteredAuditLogs" :key="row.id" class="pm-grid-row">
                  <td class="pm-grid-cell">
                    <span
                      class="pm-pill compact-pill"
                      :style="
                        row.action === 'UNLOCK'
                          ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                          : row.action === 'UNLOCK_FAIL'
                            ? { color: '#b91c1c', backgroundColor: '#fef2f2', borderColor: '#fecaca' }
                            : { color: '#475569', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                      "
                    >
                      <span
                        class="pm-pill-dot"
                        :style="{
                          background:
                            row.action === 'UNLOCK'
                              ? '#16a34a'
                              : row.action === 'UNLOCK_FAIL'
                                ? '#dc2626'
                                : '#64748b'
                        }"
                      />
                      {{
                        row.action === 'UNLOCK'
                          ? '口令解锁成功'
                          : row.action === 'UNLOCK_FAIL'
                            ? '口令校验失败'
                            : row.action
                      }}
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="font-mono-code text-xs text-slate-700">{{ row.clientIp || '—' }}</span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="text-xs text-slate-600" :title="row.userAgent">
                      {{ parseUaBrief(row.userAgent) }}
                    </span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="text-xs text-slate-700">{{ row.detail || '—' }}</span>
                  </td>
                  <td class="pm-grid-cell">
                    <span class="font-mono-code text-xs text-slate-500">
                      {{ formatTime(row.createdAt, 'YYYY-MM-DD HH:mm:ss') }}
                    </span>
                  </td>
                </tr>
                <tr v-if="filteredAuditLogs.length === 0">
                  <td colspan="5" class="empty-td">暂无口令解锁审计记录</td>
                </tr>
              </tbody>
            </table>
          </div>

          <footer class="ledger-footer">
            <span class="footer-hint">
              后台成员的配置修改留痕已统一接入「系统管理 → 登录日志 → 操作日志」，可按「产品演示」模块检索
            </span>
            <span class="footer-count font-mono-code">显示 {{ filteredAuditLogs.length }} 条</span>
          </footer>
        </template>
      </div>
    </div>

    <!-- ====================================================================== -->
    <!-- 抽屉 1：新增 / 编辑产品线 -->
    <!-- ====================================================================== -->
    <AppDrawer
      v-model="productDrawerOpen"
      :title="productDrawerMode === 'create' ? '新增演示产品线' : `编辑演示产品线 · ${productForm.productName}`"
      :subtitle="
        productDrawerMode === 'create'
          ? '创建后自动展示在 /demo 公开演示门户并纳入 5 分钟定时探活'
          : `产品编码：${productForm.code} · 保存后即时同步至对外门户`
      "
      size="lg"
      mode="form"
    >
      <el-form label-position="top" size="small" :disabled="!canManage">
        <!-- 分区 1：基础信息 -->
        <div class="drawer-section">
          <div class="drawer-section-title">基础展示信息</div>
          <div class="grid grid-cols-3 gap-3">
            <el-form-item label="产品全称" required>
              <el-input v-model="productForm.productName" placeholder="如：医学装备全生命周期管理系统" />
            </el-form-item>
            <el-form-item label="产品唯一编码" required>
              <el-input
                v-model="productForm.code"
                :disabled="productDrawerMode === 'edit'"
                placeholder="英文小写，如：core-app / ops-suite"
              />
            </el-form-item>
            <el-form-item label="角标序号">
              <el-input v-model="productForm.indexLabel" placeholder="如：01 · HOSPITAL LINE" />
            </el-form-item>
          </div>

          <div class="grid grid-cols-3 gap-3">
            <el-form-item label="适用对象">
              <el-input v-model="productForm.audience" placeholder="如：面向业务团队 · 管理员" />
            </el-form-item>
            <el-form-item label="卡片视觉主题">
              <el-radio-group v-model="productForm.theme">
                <el-radio-button value="light">纯瓷白</el-radio-button>
                <el-radio-button value="tint">浅云灰</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <div class="grid grid-cols-2 gap-2">
              <el-form-item label="展示排序">
                <el-input-number
                  v-model="productForm.sortOrder"
                  :min="0"
                  :max="9999"
                  :step="10"
                  controls-position="right"
                  style="width: 100%"
                />
              </el-form-item>
              <el-form-item label="门户状态">
                <el-switch v-model="productForm.isEnabled" active-text="启用" inactive-text="停用" />
              </el-form-item>
            </div>
          </div>

          <el-form-item label="一句话核心定位">
            <el-input v-model="productForm.thesis" placeholder="面向老板与客户的一句话价值概括" />
          </el-form-item>

          <el-form-item class="mb-0">
            <template #label>
              <div class="inline-label-row">
                <span>核心价值点（建议保持 3 条以维持双联齐平）</span>
                <el-button
                  v-if="canManage && productForm.valuePoints.length < 6"
                  link
                  type="primary"
                  size="small"
                  @click="addValuePoint"
                >
                  + 添加价值点
                </el-button>
              </div>
            </template>
            <div class="dynamic-rows">
              <div v-for="(vp, idx) in productForm.valuePoints" :key="idx" class="vp-row">
                <el-input v-model="vp.head" placeholder="4字标题，如：账实相符" />
                <el-input v-model="vp.sub" placeholder="精简价值阐述" />
                <el-button
                  v-if="canManage"
                  :icon="Delete"
                  text
                  type="danger"
                  @click="removeValuePoint(idx)"
                />
              </div>
            </div>
          </el-form-item>
        </div>

        <!-- 分区 2：PC 入口与加密凭据 -->
        <div class="drawer-section">
          <div class="drawer-section-title">PC 演示入口与加密登录凭据</div>
          <div class="grid grid-cols-2 gap-3">
            <el-form-item label="PC 演示主地址（用于展示与定时探活）" required>
              <el-input v-model="productForm.pcUrl" placeholder="https://demo.example.com" />
            </el-form-item>
            <el-form-item label="PC 一键打开跳转入口">
              <el-input v-model="productForm.pcEntryUrl" placeholder="https://demo.example.com/login" />
            </el-form-item>
          </div>

          <el-form-item>
            <template #label>
              <div class="inline-label-row">
                <span>亮点子入口（监管大屏 / AI 问数 / 驾驶舱等）</span>
                <el-button
                  v-if="canManage && productForm.subLinks.length < 12"
                  link
                  type="primary"
                  size="small"
                  @click="addSubLink"
                >
                  + 添加子入口
                </el-button>
              </div>
            </template>
            <div class="dynamic-rows">
              <div v-for="(link, idx) in productForm.subLinks" :key="idx" class="sublink-row">
                <el-input v-model="link.label" placeholder="名称，如：监管大屏" />
                <el-input v-model="link.url" placeholder="完整 URL（https://...）" />
                <el-button
                  v-if="canManage"
                  :icon="Delete"
                  text
                  type="danger"
                  @click="removeSubLink(idx)"
                />
              </div>
            </div>
          </el-form-item>

          <div class="grid grid-cols-3 gap-3">
            <el-form-item label="默认演示租户" class="mb-0">
              <el-input v-model="productForm.tenantName" placeholder="如：示例演示租户" />
            </el-form-item>
            <el-form-item label="默认演示账号" class="mb-0">
              <el-input v-model="productForm.demoUsername" placeholder="如：toubiao / admin" />
            </el-form-item>
            <el-form-item class="mb-0">
              <template #label>
                <div class="inline-label-row">
                  <span>演示密码 (AES-256)</span>
                  <span
                    class="text-[11px] font-medium"
                    :class="
                      productForm.clearPassword
                        ? 'text-red-600'
                        : productForm.hasPassword
                          ? 'text-emerald-700'
                          : 'text-slate-400'
                    "
                  >
                    {{
                      productForm.clearPassword
                        ? '保存后清空'
                        : productForm.hasPassword
                          ? '已加密保存'
                          : '未设置'
                    }}
                  </span>
                </div>
              </template>
              <div class="flex items-center gap-2 w-full">
                <el-input
                  v-model="productForm.newPassword"
                  type="password"
                  show-password
                  :disabled="!canManage || productForm.clearPassword"
                  :placeholder="productForm.hasPassword ? '留空保持原密码' : '输入演示密码'"
                  autocomplete="new-password"
                />
                <el-checkbox
                  v-if="canManage && productForm.hasPassword"
                  v-model="productForm.clearPassword"
                >
                  清空
                </el-checkbox>
              </div>
            </el-form-item>
          </div>
        </div>

        <!-- 分区 3：微信小程序 -->
        <div class="drawer-section mb-0">
          <div class="drawer-section-title">配套微信小程序体验码</div>
          <div class="miniapp-drawer-grid">
            <div class="qr-upload-col">
              <div class="qr-preview-box">
                <img
                  v-if="productForm.miniappQrUrl"
                  :src="productForm.miniappQrUrl"
                  :alt="productForm.miniappName"
                />
                <span v-else class="text-xs text-slate-400 text-center">暂未上传</span>
              </div>
              <div v-if="canManage" class="flex items-center gap-1 mt-2">
                <input
                  ref="qrFileInputRef"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  style="display: none"
                  @change="onQrFileChange"
                />
                <el-button
                  size="small"
                  :icon="Upload"
                  :loading="uploadingQr"
                  @click="triggerQrUpload"
                >
                  上传 OBS
                </el-button>
                <el-button
                  v-if="productForm.miniappQrUrl"
                  size="small"
                  text
                  type="danger"
                  @click="productForm.miniappQrUrl = ''"
                >
                  清除
                </el-button>
              </div>
            </div>

            <div class="min-w-0">
              <div class="grid grid-cols-2 gap-3">
                <el-form-item label="小程序名称">
                  <el-input v-model="productForm.miniappName" placeholder="如：配套微信小程序" />
                </el-form-item>
                <el-form-item label="小程序码 URL（OBS 托管）">
                  <el-input v-model="productForm.miniappQrUrl" placeholder="上传后自动回填" />
                </el-form-item>
              </div>
              <el-form-item label="小程序功能简介" class="mb-0">
                <el-input
                  v-model="productForm.miniappDesc"
                  placeholder="一句话说明小程序核心体验场景"
                />
              </el-form-item>
            </div>
          </div>
        </div>
      </el-form>

      <template #footer>
        <el-button size="small" @click="productDrawerOpen = false">
          {{ canManage ? '取消' : '关闭' }}
        </el-button>
        <el-button
          v-if="canManage"
          size="small"
          type="primary"
          :loading="productSaving"
          @click="submitProductDrawer"
        >
          {{ productDrawerMode === 'create' ? '创建产品线' : '保存配置并生效' }}
        </el-button>
      </template>
    </AppDrawer>

    <!-- ====================================================================== -->
    <!-- 抽屉 2：公司资料与产品画册 -->
    <!-- ====================================================================== -->
    <AppDrawer
      v-model="companyDrawerOpen"
      title="公司资料与产品宣传册"
      subtitle="展示在 /demo 门户底部公司带与顶部 PDF 画册入口"
      size="md"
      mode="form"
    >
      <el-form label-position="top" size="small" :disabled="!canManage">
        <div class="drawer-section">
          <div class="drawer-section-title">企业基础资料</div>
          <div class="grid grid-cols-2 gap-3">
            <el-form-item label="公司全称" required>
              <el-input v-model="companyForm.name" />
            </el-form-item>
            <el-form-item label="咨询热线">
              <el-input v-model="companyForm.hotline" />
            </el-form-item>
          </div>

          <el-form-item label="公司简介">
            <el-input v-model="companyForm.bio" type="textarea" :rows="3" />
          </el-form-item>

          <el-form-item label="资质荣誉（使用顿号「、」或逗号分隔）">
            <el-input v-model="companyForm.qualificationsText" />
          </el-form-item>

          <el-form-item label="部分代表客户" class="mb-0">
            <el-input v-model="companyForm.clients" type="textarea" :rows="2" />
          </el-form-item>
        </div>

        <div class="drawer-section">
          <div class="inline-label-row mb-2.5">
            <span class="drawer-section-title mb-0">核心数据指标（推荐 4 项）</span>
            <el-button
              v-if="canManage && companyForm.metrics.length < 8"
              link
              type="primary"
              size="small"
              @click="addMetricRow"
            >
              + 添加指标
            </el-button>
          </div>
          <div class="dynamic-rows">
            <div v-for="(m, idx) in companyForm.metrics" :key="idx" class="metric-row">
              <el-input v-model="m.value" placeholder="数字，如 15" />
              <el-input v-model="m.suffix" placeholder="后缀，如 +" />
              <el-input v-model="m.label" placeholder="说明，如 核心协作模块" />
              <el-button
                v-if="canManage"
                :icon="Delete"
                text
                type="danger"
                @click="removeMetricRow(idx)"
              />
            </div>
          </div>
        </div>

        <div class="drawer-section mb-0">
          <div class="drawer-section-title">联系方式与宣传画册</div>
          <div class="grid grid-cols-2 gap-3">
            <el-form-item label="公司办公地址">
              <el-input v-model="companyForm.address" />
            </el-form-item>
            <el-form-item label="在线帮助中心链接">
              <el-input v-model="companyForm.helpUrl" placeholder="https://help.example.com/..." />
            </el-form-item>
          </div>

          <el-form-item label="产品宣传册 PDF（华为云 OBS 托管）" class="mb-0">
            <div class="flex items-center gap-2 w-full">
              <el-input v-model="companyForm.brochureUrl" placeholder="上传 PDF 后自动回填 OBS 链接" />
              <input
                ref="brochureFileInputRef"
                type="file"
                accept="application/pdf,.pdf"
                style="display: none"
                @change="onBrochureFileChange"
              />
              <el-button
                v-if="canManage"
                :icon="Upload"
                :loading="uploadingBrochure"
                @click="triggerBrochureUpload"
              >
                上传 PDF
              </el-button>
              <el-button
                v-if="companyForm.brochureUrl"
                tag="a"
                :href="companyForm.brochureUrl"
                target="_blank"
                rel="noopener"
                :icon="Document"
                plain
              >
                预览
              </el-button>
            </div>
          </el-form-item>
        </div>
      </el-form>

      <template #footer>
        <el-button size="small" @click="companyDrawerOpen = false">
          {{ canManage ? '取消' : '关闭' }}
        </el-button>
        <el-button
          v-if="canManage"
          size="small"
          type="primary"
          :loading="companySaving"
          @click="submitCompanyDrawer"
        >
          保存公司资料
        </el-button>
      </template>
    </AppDrawer>

    <!-- ====================================================================== -->
    <!-- 弹窗 1：内部访问口令与探活告警 Webhook -->
    <!-- ====================================================================== -->
    <AppDialog
      v-model="securityDialogOpen"
      title="访问口令与探活告警"
      subtitle="内部人员在 /demo 输入口令解锁查看账密（7 天免重输）；环境连续探活异常时推送群告警"
      size="sm"
      mode="form"
    >
      <el-form label-position="top" size="small">
        <el-form-item>
          <template #label>
            <div class="inline-label-row">
              <span>内部访问口令（至少 4 位）</span>
              <span
                class="text-[11px] font-medium"
                :class="hasAccessCode ? 'text-emerald-700' : 'text-amber-600'"
              >
                {{ hasAccessCode ? '已配置 scrypt 哈希' : '尚未设置' }}
              </span>
            </div>
          </template>
          <el-input
            v-model="securityForm.newAccessCode"
            type="password"
            show-password
            placeholder="留空表示保持当前口令不变"
            autocomplete="new-password"
          />
        </el-form-item>

        <el-form-item label="钉钉 / 企业微信探活异常告警 Webhook" class="mb-0">
          <div class="flex items-center gap-2 w-full">
            <el-input
              v-model="securityForm.alertWebhookUrl"
              clearable
              placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
            >
              <template #prefix>
                <el-icon><Link /></el-icon>
              </template>
            </el-input>
            <el-button
              :loading="testingWebhook"
              :disabled="!securityForm.alertWebhookUrl.trim()"
              @click="handleTestWebhook"
            >
              测试发送
            </el-button>
          </div>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button size="small" @click="securityDialogOpen = false">取消</el-button>
        <el-button size="small" type="primary" :loading="securitySaving" @click="submitSecurityDialog">
          保存设置
        </el-button>
      </template>
    </AppDialog>

    <!-- ====================================================================== -->
    <!-- 弹窗 2：小程序码高清预览 -->
    <!-- ====================================================================== -->
    <AppDialog
      v-model="qrPreviewOpen"
      :title="previewQrProduct?.miniappName || '微信小程序码'"
      :subtitle="previewQrProduct?.productName"
      size="xs"
      mode="info"
    >
      <div v-if="previewQrProduct" class="qr-dialog-body">
        <div class="qr-dialog-stage">
          <img :src="previewQrProduct.miniappQrUrl" :alt="previewQrProduct.miniappName" />
        </div>
        <p class="text-xs text-slate-500 text-center m-0 leading-relaxed">
          {{ previewQrProduct.miniappDesc }}
        </p>
      </div>
    </AppDialog>
  </div>
</template>

<style scoped>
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
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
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
  flex-wrap: wrap;
}

.summary-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.sum-chip {
  display: inline-flex;
  align-items: center;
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
    border-color 120ms ease,
    background-color 120ms ease;
}

.sum-chip-btn:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}

.sum-chip-btn.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.sum-inline-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    border-color 120ms ease;
}

.sum-inline-link:hover:not(:disabled) {
  background: var(--surface-hover);
  border-color: var(--border-subtle);
}

.sum-inline-link:disabled {
  cursor: default;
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

.seg-tabs {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: oklch(0.945 0.008 250);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}

.seg-tab {
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease,
    box-shadow 120ms ease;
}

.seg-tab:hover:not(.is-active) {
  color: var(--text-primary);
}

.seg-tab.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px oklch(0.2 0.02 250 / 0.08);
}

.seg-badge {
  font-size: 11px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 999px;
  background: oklch(0.94 0.008 250);
  color: var(--text-secondary);
}

.seg-tab.is-active .seg-badge {
  background: var(--brand-soft);
  color: var(--brand-primary);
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

.row-muted {
  opacity: 0.62;
}

.cell-stack {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.cell-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cell-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.row-name-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-name-link:hover {
  color: var(--brand-primary);
}

.code-chip {
  font-size: 11px;
  padding: 0 5px;
  line-height: 17px;
  border-radius: 4px;
  background: oklch(0.96 0.006 250);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.theme-chip {
  font-size: 10.5px;
  padding: 0 5px;
  line-height: 17px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.theme-chip.is-light {
  background: #ffffff;
  color: var(--text-secondary);
}

.theme-chip.is-tint {
  background: #f1f5fb;
  color: #1d4ed8;
  border-color: #dbeafe;
}

.token-code {
  font-size: 11.5px;
  color: var(--text-primary);
  background: oklch(0.965 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  padding: 1px 6px;
}

.url-link {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  text-decoration: none;
}

.url-link:hover {
  color: var(--brand-primary);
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
  flex-shrink: 0;
  text-decoration: none;
}

.mini-ico-btn:hover {
  background: var(--surface-hover);
  color: var(--brand-primary);
}

.sec-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: #15803d;
  font-weight: 500;
}

.qr-cell {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.qr-thumb {
  width: 36px;
  height: 36px;
  padding: 2px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
  cursor: pointer;
  transition: border-color 120ms ease;
}

.qr-thumb:hover:not(.is-empty) {
  border-color: var(--brand-primary);
}

.qr-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.qr-thumb.is-empty {
  background: oklch(0.97 0.005 250);
  color: var(--text-muted);
  font-size: 10px;
  cursor: default;
}

.action-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.empty-td {
  padding: 40px 16px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

/* 抽屉内分组卡片（对齐系统其余 AppDrawer 表单风格） */
.drawer-section {
  background: oklch(0.988 0.004 250);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 14px 16px;
  margin-bottom: 14px;
}

.drawer-section-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 12px;
}

.inline-label-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dynamic-rows {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.vp-row {
  display: grid;
  grid-template-columns: 148px 1fr auto;
  gap: 8px;
  align-items: center;
}

.sublink-row {
  display: grid;
  grid-template-columns: 140px 1fr auto;
  gap: 8px;
  align-items: center;
}

.metric-row {
  display: grid;
  grid-template-columns: 96px 76px 1fr auto;
  gap: 8px;
  align-items: center;
}

.miniapp-drawer-grid {
  display: grid;
  grid-template-columns: 118px 1fr;
  gap: 16px;
  align-items: start;
}

.qr-upload-col {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.qr-preview-box {
  width: 104px;
  height: 104px;
  padding: 6px;
  border-radius: 8px;
  border: 1px dashed var(--border-default);
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.qr-preview-box img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.qr-dialog-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 6px 0 4px;
}

.qr-dialog-stage {
  width: 204px;
  height: 204px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
}

.qr-dialog-stage img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
</style>
