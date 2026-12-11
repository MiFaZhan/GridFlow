<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Key, Link, Loading, Refresh, TopRight } from '@element-plus/icons-vue'
import type { TencentDocsAuthStatusDTO } from '@proj-manager/shared'
import { feedbackApi } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'

const emit = defineEmits<{
  (e: 'status-change', status: TencentDocsAuthStatusDTO): void
}>()

const auth = useAuthStore()
const canManageAuth = computed(() => auth.can('feedback:tencent_docs:auth'))

const loading = ref(false)
const authStatus = ref<TencentDocsAuthStatusDTO>({
  configured: false,
  source: 'none',
  tokenMask: null,
  boundAt: null,
  boundBy: null
})
const expiredBanner = ref('')

// OAuth flow state
const startingAuth = ref(false)
const oauthCode = ref('')
const oauthUrl = ref('')
const polling = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null

// Manual token fallback
const showManualToken = ref(false)
const manualToken = ref('')
const savingToken = ref(false)

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  polling.value = false
}

async function refresh() {
  loading.value = true
  try {
    authStatus.value = await feedbackApi.tencentDocsAuthStatus()
    emit('status-change', authStatus.value)
  } finally {
    loading.value = false
  }
}

function markExpired(message?: string) {
  expiredBanner.value = message || '腾讯文档授权凭证已过期或失效，请重新一键授权'
  authStatus.value = {
    ...authStatus.value,
    configured: false
  }
  emit('status-change', authStatus.value)
}

async function startOAuth() {
  if (!canManageAuth.value) return
  stopPolling()
  startingAuth.value = true
  expiredBanner.value = ''
  try {
    const res = await feedbackApi.startTencentDocsAuth()
    oauthCode.value = res.code
    oauthUrl.value = res.authUrl
    window.open(res.authUrl, '_blank', 'noopener')

    polling.value = true
    pollTimer = setInterval(() => {
      void pollOnce(true)
    }, 2500)
  } finally {
    startingAuth.value = false
  }
}

async function pollOnce(silent = false) {
  if (!oauthCode.value) return
  try {
    const res = await feedbackApi.pollTencentDocsAuth(oauthCode.value)
    if (res.status === 'ready' && res.authStatus) {
      stopPolling()
      oauthCode.value = ''
      oauthUrl.value = ''
      expiredBanner.value = ''
      authStatus.value = res.authStatus
      emit('status-change', res.authStatus)
      ElMessage.success('腾讯文档授权成功，现在可以直接粘贴链接分析导入')
    } else if (res.status === 'expired') {
      stopPolling()
      oauthCode.value = ''
      oauthUrl.value = ''
      if (!silent) ElMessage.warning(res.message || '授权链接已过期，请重新点击授权')
    } else if (res.status === 'error') {
      if (!silent) ElMessage.error(res.message || '授权校验失败')
    } else if (!silent) {
      ElMessage.info(res.message || '尚未检测到授权确认，请先在腾讯文档页面完成扫码确认')
    }
  } catch {
    if (!silent) ElMessage.error('查询授权状态失败，请稍后重试')
  }
}

function cancelOAuth() {
  stopPolling()
  oauthCode.value = ''
  oauthUrl.value = ''
}

async function handleSaveManualToken() {
  if (!canManageAuth.value) return
  const token = manualToken.value.trim()
  if (!token) {
    ElMessage.warning('请粘贴完整的腾讯文档 Token')
    return
  }
  savingToken.value = true
  try {
    const status = await feedbackApi.saveTencentDocsToken(token)
    authStatus.value = status
    expiredBanner.value = ''
    manualToken.value = ''
    showManualToken.value = false
    stopPolling()
    oauthCode.value = ''
    oauthUrl.value = ''
    emit('status-change', status)
    ElMessage.success('腾讯文档 Token 验证通过并已加密保存')
  } finally {
    savingToken.value = false
  }
}

async function handleUnbind() {
  if (!canManageAuth.value) return
  try {
    await ElMessageBox.confirm(
      '解绑后无法直接通过腾讯文档链接拉取数据，直到重新授权。确定解除绑定吗？',
      '解除腾讯文档授权',
      { type: 'warning', confirmButtonText: '确认解绑', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await feedbackApi.clearTencentDocsToken()
  await refresh()
  ElMessage.success('已解除腾讯文档授权')
}

onMounted(() => {
  void refresh()
})

onBeforeUnmount(() => {
  stopPolling()
})

defineExpose({
  refresh,
  markExpired,
  stopPolling,
  isConfigured: () => authStatus.value.configured
})
</script>

<template>
  <div v-loading="loading" class="td-auth-card" :class="authStatus.configured ? 'is-ready' : 'is-warn'">
    <!-- Connected state -->
    <div v-if="authStatus.configured && !oauthUrl" class="flex items-center justify-between gap-2 flex-wrap">
      <div class="flex items-center gap-2 min-w-0 flex-wrap">
        <span class="status-dot is-ok" />
        <span class="text-xs font-semibold text-emerald-900">腾讯文档已授权连接</span>
        <span v-if="authStatus.tokenMask" class="text-[11px] font-mono-code text-emerald-700/80 bg-emerald-100/70 px-1.5 py-0.5 rounded">
          {{ authStatus.tokenMask }}
        </span>
        <span v-if="authStatus.boundBy" class="text-[11px] text-slate-500">
          {{ authStatus.boundBy }}
          <template v-if="authStatus.boundAt"> · {{ dayjs(authStatus.boundAt).format('MM-DD HH:mm') }}</template>
        </span>
      </div>
      <div v-if="canManageAuth" class="flex items-center gap-1.5">
        <el-button size="small" link type="primary" :icon="Refresh" :loading="startingAuth" @click="startOAuth">
          重新授权
        </el-button>
        <el-button size="small" link @click="showManualToken = !showManualToken">
          更换 Token
        </el-button>
        <el-button v-if="authStatus.source === 'db'" size="small" link type="danger" @click="handleUnbind">
          解绑
        </el-button>
      </div>
    </div>

    <!-- Waiting for OAuth confirmation -->
    <div v-else-if="oauthUrl" class="space-y-2">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="flex items-center gap-2 text-xs font-semibold text-blue-900">
          <el-icon class="is-loading text-blue-600"><Loading /></el-icon>
          <span>请在新打开的腾讯文档页面使用微信 / QQ 扫码确认授权（5 分钟内有效）</span>
        </div>
        <div class="flex items-center gap-1.5">
          <el-button size="small" type="primary" :icon="Check" @click="pollOnce(false)">
            我已完成授权
          </el-button>
          <el-button size="small" @click="cancelOAuth">取消</el-button>
        </div>
      </div>
      <div class="flex items-center gap-2 text-[11px] text-slate-600 flex-wrap">
        <span>若浏览器拦截了新标签页，请手动点击：</span>
        <a :href="oauthUrl" target="_blank" rel="noopener" class="text-blue-600 hover:underline inline-flex items-center gap-0.5 font-medium">
          打开腾讯文档授权页 <el-icon :size="11"><TopRight /></el-icon>
        </a>
        <span class="text-slate-400">（系统正在自动检测授权结果，授权完成后无需刷新页面）</span>
      </div>
    </div>

    <!-- Disconnected / Expired state -->
    <div v-else class="space-y-2">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-amber-950">
            <span class="status-dot is-warn" />
            <span>
              {{
                expiredBanner ||
                  (canManageAuth
                    ? '首次直连腾讯文档链接需先完成一次账号授权（团队管理员共用，加密存储）'
                    : '尚未配置腾讯文档全局授权，暂无法直连拉取链接')
              }}
            </span>
          </div>
          <div class="text-[11px] text-amber-900/75 mt-0.5">
            {{
              canManageAuth
                ? '授权后可直接粘贴任意有权限查看的腾讯在线表格 / 智能表格链接，无需手动下载 Excel。'
                : '请联系拥有「腾讯文档全局授权配置」权限的管理员完成一次扫码授权（授权后团队共用）；期间仍可使用本地 Excel 导入。'
            }}
          </div>
        </div>
        <div v-if="canManageAuth" class="flex items-center gap-2 shrink-0">
          <el-button size="small" type="primary" :icon="Link" :loading="startingAuth" @click="startOAuth">
            微信 / QQ 一键授权
          </el-button>
          <el-button size="small" plain :icon="Key" @click="showManualToken = !showManualToken">
            手动填 Token
          </el-button>
        </div>
      </div>
    </div>

    <!-- Collapsible Manual Token Input -->
    <div v-if="canManageAuth && showManualToken" class="mt-2.5 pt-2.5 border-t border-slate-200/80 space-y-1.5">
      <div class="flex items-center gap-2">
        <el-input
          v-model="manualToken"
          size="small"
          type="password"
          show-password
          placeholder="粘贴从腾讯文档开放授权页获取的 Token..."
          class="flex-1"
          @keydown.enter.prevent="handleSaveManualToken"
        />
        <el-button size="small" type="primary" :loading="savingToken" @click="handleSaveManualToken">
          验证并保存
        </el-button>
        <el-button size="small" @click="showManualToken = false">收起</el-button>
      </div>
      <div class="text-[11px] text-slate-500">
        获取方式：访问
        <a
          href="https://docs.qq.com/scenario/open-claw.html?nlc=1"
          target="_blank"
          rel="noopener"
          class="text-blue-600 hover:underline"
        >
          腾讯文档 Token 页面
        </a>
        复制 Token 粘贴到上方，系统将实时校验有效性并 AES-256 加密保存。
      </div>
    </div>
  </div>
</template>

<style scoped>
.td-auth-card {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  transition: background-color 150ms ease, border-color 150ms ease;
}
.td-auth-card.is-ready {
  background: #f0fdf4;
  border-color: #bbf7d0;
}
.td-auth-card.is-warn {
  background: #fffbeb;
  border-color: #fde68a;
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}
.status-dot.is-ok {
  background: #16a34a;
  box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.16);
}
.status-dot.is-warn {
  background: #d97706;
  box-shadow: 0 0 0 3px rgba(217, 119, 6, 0.16);
}
</style>
