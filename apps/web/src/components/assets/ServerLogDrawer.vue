<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Delete,
  Document,
  Download,
  FolderOpened,
  Key,
  Lock,
  Monitor,
  Refresh,
  Search,
  VideoPause,
  VideoPlay
} from '@element-plus/icons-vue'
import type {
  AssetServerDTO,
  ServerLogDirDTO,
  ServerLogSourceType,
  ServerLogSourcesDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { ENV_META } from './ui'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  server: AssetServerDTO | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const MAX_DISPLAY_LINES = 3000

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const discovering = ref(false)
const discoverError = ref('')
const sources = ref<ServerLogSourcesDTO | null>(null)

// Personal SSH credential prompt state
const showCredentialForm = ref(false)
const credentialPromptHint = ref('')
const credentialSaveError = ref('')
const savingCredential = ref(false)
const clearingCredential = ref(false)
const credentialForm = reactive({
  sshAccount: 'root',
  sshPassword: ''
})

const sourceType = ref<ServerLogSourceType>('DOCKER')
const selectedContainer = ref('')
const selectedDirPath = ref('')
const selectedFilePath = ref('')

const lineLimit = ref(200)
const keyword = ref('')
const loadingLog = ref(false)
const logError = ref('')
const logLines = ref<string[]>([])
const truncated = ref(false)
const lastUpdatedAt = ref('')

const streaming = ref(false)
const streamState = ref<'idle' | 'connecting' | 'connected' | 'closed' | 'error'>('idle')
const autoScroll = ref(true)
const wrapLines = ref(false)

const terminalRef = ref<HTMLDivElement | null>(null)
let streamController: AbortController | null = null
let pendingTailBuffer = ''

const activeDir = computed<ServerLogDirDTO | null>(() => {
  if (!sources.value) return null
  return sources.value.logDirs.find((d) => d.dirPath === selectedDirPath.value) ?? null
})

const activeTarget = computed(() => {
  return sourceType.value === 'DOCKER' ? selectedContainer.value : selectedFilePath.value
})

function extractErrorInfo(err: unknown): { message: string; code?: string } {
  const resData = (err as { response?: { data?: { message?: string; code?: string } } })?.response?.data
  if (resData?.message) {
    return { message: resData.message, code: resData.code }
  }
  return { message: err instanceof Error ? err.message : '操作失败' }
}

function openCredentialPrompt(hint: string) {
  stopStream()
  credentialPromptHint.value = hint
  credentialSaveError.value = ''
  credentialForm.sshAccount = sources.value?.sshAccount || props.server?.sshAccount?.trim() || 'root'
  credentialForm.sshPassword = ''
  showCredentialForm.value = true
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function classifyLine(line: string): string {
  if (/\b(ERROR|FATAL|SEVERE)\b|Exception\b|Caused by:/i.test(line)) return 'log-line-error'
  if (/\bWARN(ING)?\b/.test(line)) return 'log-line-warn'
  if (/\bDEBUG\b/.test(line)) return 'log-line-debug'
  return ''
}

function renderLineHtml(line: string): string {
  const escaped = escapeHtml(line)
  const kw = keyword.value.trim()
  if (!kw) return escaped
  const re = new RegExp(`(${escapeRegExp(escapeHtml(kw))})`, 'gi')
  return escaped.replace(re, '<mark class="log-mark">$1</mark>')
}

function scrollToBottom() {
  if (!autoScroll.value) return
  nextTick(() => {
    const el = terminalRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function stopStream() {
  if (streamController) {
    streamController.abort()
    streamController = null
  }
  streaming.value = false
  if (streamState.value === 'connected' || streamState.value === 'connecting') {
    streamState.value = 'idle'
  }
}

function appendChunk(chunk: string) {
  const combined = pendingTailBuffer + chunk
  const parts = combined.split(/\r?\n/)
  pendingTailBuffer = parts.pop() ?? ''
  if (parts.length > 0) {
    logLines.value.push(...parts)
    if (logLines.value.length > MAX_DISPLAY_LINES) {
      logLines.value.splice(0, logLines.value.length - MAX_DISPLAY_LINES)
    }
    lastUpdatedAt.value = new Date().toLocaleTimeString()
    scrollToBottom()
  }
}

async function handleSaveCredential() {
  if (!props.server) return
  const account = credentialForm.sshAccount.trim()
  if (!account) {
    credentialSaveError.value = '请输入 SSH 账号'
    return
  }
  if (!credentialForm.sshPassword) {
    credentialSaveError.value = '请输入 SSH 密码'
    return
  }
  savingCredential.value = true
  credentialSaveError.value = ''
  try {
    await assetApi.savePersonalSshCredential(props.server.id, {
      sshAccount: account,
      sshPassword: credentialForm.sshPassword
    })
    credentialForm.sshPassword = ''
    showCredentialForm.value = false
    ElMessage.success('SSH 凭据校验通过并已加密保存，下次将自动登录')
    await discoverSources()
  } catch (err) {
    const { message } = extractErrorInfo(err)
    credentialSaveError.value = message
  } finally {
    savingCredential.value = false
  }
}

async function handleClearPersonalCredential() {
  if (!props.server) return
  try {
    await ElMessageBox.confirm(
      `确认清除您在「${props.server.name}」上保存的个人 SSH 密码吗？清除后将回退到管理员托管凭据（如有）。`,
      '清除个人 SSH 凭据',
      {
        type: 'warning',
        confirmButtonText: '确认清除',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }
  clearingCredential.value = true
  try {
    await assetApi.deletePersonalSshCredential(props.server.id)
    ElMessage.success('已清除个人 SSH 凭据')
    await discoverSources()
  } finally {
    clearingCredential.value = false
  }
}

async function fetchTail() {
  if (!props.server || !activeTarget.value) return
  stopStream()
  loadingLog.value = true
  logError.value = ''
  truncated.value = false
  pendingTailBuffer = ''
  try {
    const res = await assetApi.fetchServerLogTail(props.server.id, {
      sourceType: sourceType.value,
      target: activeTarget.value,
      lines: lineLimit.value,
      keyword: keyword.value.trim() || undefined
    })
    logLines.value = res.content ? res.content.split(/\r?\n/) : []
    if (logLines.value.length > 0 && logLines.value[logLines.value.length - 1] === '') {
      logLines.value.pop()
    }
    truncated.value = res.truncated
    lastUpdatedAt.value = new Date(res.fetchedAt).toLocaleTimeString()
    scrollToBottom()
  } catch (err) {
    const { message, code } = extractErrorInfo(err)
    if (code === 'SSH_CREDENTIAL_REQUIRED' || code === 'SSH_AUTH_FAILED') {
      openCredentialPrompt(message)
    } else {
      logError.value = message
    }
  } finally {
    loadingLog.value = false
  }
}

function startStream() {
  if (!props.server || !activeTarget.value) return
  stopStream()
  logError.value = ''
  logLines.value = []
  pendingTailBuffer = ''
  streaming.value = true
  streamState.value = 'connecting'

  streamController = assetApi.streamServerLogs(
    props.server.id,
    {
      sourceType: sourceType.value,
      target: activeTarget.value,
      lines: Math.min(lineLimit.value, 1000),
      keyword: keyword.value.trim() || undefined
    },
    {
      onChunk: (chunk) => {
        if (streamState.value !== 'connected') streamState.value = 'connected'
        appendChunk(chunk)
      },
      onStatus: (state, message) => {
        if (state === 'connected') {
          streamState.value = 'connected'
        } else if (state === 'timeout' || state === 'closed') {
          streamState.value = 'closed'
          streaming.value = false
          if (message) ElMessage.info(message)
        }
      },
      onError: (message, code) => {
        streamState.value = 'error'
        streaming.value = false
        if (code === 'SSH_CREDENTIAL_REQUIRED' || code === 'SSH_AUTH_FAILED') {
          openCredentialPrompt(message)
        } else {
          logError.value = message
        }
      }
    }
  )
}

function toggleStream() {
  if (streaming.value) {
    stopStream()
  } else {
    startStream()
  }
}

function selectContainer(name: string) {
  sourceType.value = 'DOCKER'
  selectedContainer.value = name
  void (streaming.value ? startStream() : fetchTail())
}

function selectLogDir(dir: ServerLogDirDTO) {
  sourceType.value = 'FILE'
  selectedDirPath.value = dir.dirPath
  selectedFilePath.value = dir.defaultFilePath ?? dir.files[0]?.path ?? ''
  void (streaming.value ? startStream() : fetchTail())
}

function handleFileChange() {
  sourceType.value = 'FILE'
  void (streaming.value ? startStream() : fetchTail())
}

function handleReload() {
  if (!activeTarget.value) return
  if (streaming.value) {
    startStream()
  } else {
    void fetchTail()
  }
}

function clearLogs() {
  logLines.value = []
  pendingTailBuffer = ''
}

function downloadLogs() {
  if (!logLines.value.length) {
    ElMessage.warning('当前没有可下载的日志内容')
    return
  }
  const blob = new Blob([logLines.value.join('\n')], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  const safeTarget = (activeTarget.value || 'server').replace(/[^a-zA-Z0-9_.-]+/g, '_')
  link.href = url
  link.download = `${props.server?.ip ?? 'server'}-${safeTarget}.log`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function discoverSources() {
  if (!props.server) return
  stopStream()
  discovering.value = true
  discoverError.value = ''
  logError.value = ''
  showCredentialForm.value = false
  sources.value = null
  logLines.value = []

  try {
    const res = await assetApi.listServerLogSources(props.server.id)
    sources.value = res

    const appContainer =
      res.containers.find((c) => c.running && !/redis|mysql|nginx|openresty|mongo/i.test(c.name)) ??
      res.containers.find((c) => c.running)

    if (appContainer) {
      sourceType.value = 'DOCKER'
      selectedContainer.value = appContainer.name
      if (res.logDirs.length > 0) {
        selectedDirPath.value = res.logDirs[0].dirPath
        selectedFilePath.value = res.logDirs[0].defaultFilePath ?? res.logDirs[0].files[0]?.path ?? ''
      }
      await fetchTail()
    } else if (res.logDirs.length > 0) {
      sourceType.value = 'FILE'
      selectedDirPath.value = res.logDirs[0].dirPath
      selectedFilePath.value = res.logDirs[0].defaultFilePath ?? res.logDirs[0].files[0]?.path ?? ''
      await fetchTail()
    } else if (res.containers.length > 0) {
      sourceType.value = 'DOCKER'
      selectedContainer.value = res.containers[0].name
      await fetchTail()
    }
  } catch (err) {
    const { message, code } = extractErrorInfo(err)
    if (code === 'SSH_CREDENTIAL_REQUIRED' || code === 'SSH_AUTH_FAILED') {
      openCredentialPrompt(message)
    } else {
      discoverError.value = message
    }
  } finally {
    discovering.value = false
  }
}

watch(
  () => [props.modelValue, props.server?.id] as const,
  ([open, serverId]) => {
    if (open && serverId) {
      keyword.value = ''
      showCredentialForm.value = false
      void discoverSources()
    } else if (!open) {
      stopStream()
    }
  }
)

onBeforeUnmount(() => {
  stopStream()
})
</script>

<template>
  <AppDrawer
    v-model="visible"
    size="xl"
    :destroy-on-close="false"
    drawer-class="server-log-drawer"
    @closed="stopStream"
  >
    <template #header>
      <div v-if="server" class="log-drawer-head">
        <div class="log-drawer-title-row">
          <el-icon :size="16" class="text-blue-600"><Monitor /></el-icon>
          <span class="log-drawer-title">{{ server.name }} · 运行日志</span>
          <span
            class="pm-pill compact-pill"
            :style="{
              color: ENV_META[server.env].color,
              backgroundColor: ENV_META[server.env].bg,
              borderColor: ENV_META[server.env].border
            }"
          >
            <span class="pm-pill-dot" :style="{ background: ENV_META[server.env].dot }" />
            <span>{{ ENV_META[server.env].label }}</span>
          </span>
          <span class="font-mono-code text-xs text-slate-500">
            {{ sources ? sources.sshHost : server.ip }}:{{ server.sshPort }}
          </span>
          <span
            v-if="sources?.usedInternalIp"
            class="cred-pill is-internal"
          >
            内网直连
          </span>
          <span
            v-if="sources"
            class="cred-pill"
            :class="sources.credentialSource === 'PERSONAL' ? 'is-personal' : 'is-server'"
          >
            <el-icon :size="11"><Key /></el-icon>
            <span>
              {{ sources.credentialSource === 'PERSONAL' ? '我的凭据' : '管理员托管' }} · {{ sources.sshAccount }}
            </span>
          </span>
        </div>
        <div class="log-drawer-head-actions">
          <el-button
            v-if="sources"
            size="small"
            plain
            :icon="Key"
            @click="openCredentialPrompt('录入新的个人 SSH 凭据后将优先使用您的个人凭据连接')"
          >
            更换凭据
          </el-button>
          <el-button
            v-if="sources?.credentialSource === 'PERSONAL'"
            size="small"
            plain
            type="warning"
            :loading="clearingCredential"
            @click="handleClearPersonalCredential"
          >
            清除我的凭据
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="discovering" @click="discoverSources">
            重新探测
          </el-button>
        </div>
      </div>
    </template>

    <div class="log-drawer-body">
      <!-- Personal SSH credential prompt -->
      <div v-if="showCredentialForm" class="cred-card">
        <div class="cred-card-head">
          <div class="cred-card-icon">
            <el-icon :size="18"><Lock /></el-icon>
          </div>
          <div>
            <div class="cred-card-title">录入 SSH 登录凭据</div>
            <div class="cred-card-desc">{{ credentialPromptHint }}</div>
          </div>
        </div>

        <el-alert
          v-if="credentialSaveError"
          type="error"
          :closable="false"
          show-icon
          :title="credentialSaveError"
          class="mb-3"
        />

        <el-form label-position="top" class="cred-form" @submit.prevent="handleSaveCredential">
          <div class="cred-form-grid">
            <el-form-item label="SSH 账号">
              <el-input
                v-model="credentialForm.sshAccount"
                placeholder="例如 root"
                autocomplete="username"
              />
            </el-form-item>
            <el-form-item label="SSH 密码">
              <el-input
                v-model="credentialForm.sshPassword"
                type="password"
                show-password
                placeholder="输入该服务器的 SSH 密码"
                autocomplete="current-password"
                @keyup.enter="handleSaveCredential"
              />
            </el-form-item>
          </div>
          <div class="cred-form-footer">
            <span class="cred-security-tip">
              密码将先校验连通性，再经 AES-256-GCM 加密仅保存在您的个人账号下；若后续改密失效，重新录入即可。
            </span>
            <div class="cred-form-actions">
              <el-button v-if="sources" size="small" @click="showCredentialForm = false">取消</el-button>
              <el-button
                type="primary"
                size="small"
                :loading="savingCredential"
                @click="handleSaveCredential"
              >
                验证并保存，立即查看日志
              </el-button>
            </div>
          </div>
        </el-form>
      </div>

      <el-alert
        v-if="discoverError"
        type="error"
        :closable="false"
        show-icon
        :title="discoverError"
        class="mb-3"
      />

      <div v-if="discovering" class="log-discovering">
        <el-skeleton :rows="4" animated />
      </div>

      <template v-else-if="sources && !showCredentialForm">
        <!-- Source picker -->
        <div class="source-panel">
          <div v-if="sources.containers.length > 0" class="source-group">
            <span class="source-group-label">
              <el-icon :size="13"><Document /></el-icon>
              Docker 容器
            </span>
            <div class="source-chips">
              <button
                v-for="c in sources.containers"
                :key="c.name"
                type="button"
                class="source-chip"
                :class="{
                  'is-active': sourceType === 'DOCKER' && selectedContainer === c.name,
                  'is-stopped': !c.running
                }"
                :title="`${c.image} · ${c.status}${c.ports ? ' · ' + c.ports : ''}`"
                @click="selectContainer(c.name)"
              >
                <span class="chip-dot" :class="c.running ? 'bg-emerald-500' : 'bg-slate-400'" />
                <span class="font-mono-code">{{ c.name }}</span>
              </button>
            </div>
          </div>

          <div v-if="sources.logDirs.length > 0" class="source-group">
            <span class="source-group-label">
              <el-icon :size="13"><FolderOpened /></el-icon>
              宿主机日志
            </span>
            <div class="source-chips">
              <button
                v-for="d in sources.logDirs"
                :key="d.dirPath"
                type="button"
                class="source-chip"
                :class="{ 'is-active': sourceType === 'FILE' && selectedDirPath === d.dirPath }"
                :title="d.dirPath"
                @click="selectLogDir(d)"
              >
                <span class="font-mono-code">{{ d.label }}</span>
                <span v-if="d.ports.length > 0" class="chip-port font-mono-code">
                  :{{ d.ports.join(',') }}
                </span>
              </button>
            </div>
          </div>

          <div v-if="sourceType === 'FILE' && activeDir" class="file-picker-row">
            <span class="file-picker-label font-mono-code">{{ activeDir.dirPath }}/</span>
            <el-select
              v-model="selectedFilePath"
              size="small"
              style="width: 340px"
              @change="handleFileChange"
            >
              <el-option
                v-for="f in activeDir.files"
                :key="f.path"
                :label="`${f.name} (${formatBytes(f.size)})`"
                :value="f.path"
              >
                <div class="file-option">
                  <span class="font-mono-code text-xs">{{ f.name }}</span>
                  <span class="file-option-meta font-mono-code">
                    {{ formatBytes(f.size) }} · {{ formatTime(f.mtime) }}
                  </span>
                </div>
              </el-option>
            </el-select>
          </div>

          <div
            v-if="sources.containers.length === 0 && sources.logDirs.length === 0"
            class="text-xs text-slate-500 py-2"
          >
            未在该服务器探测到运行中的 Docker 容器或常见日志目录（`/data/java-project/*/logs`、`/root/logs`、`/www/wwwlogs`）。
          </div>
        </div>

        <!-- Toolbar -->
        <div class="log-toolbar">
          <div class="log-toolbar-left">
            <el-button
              size="small"
              :type="streaming ? 'danger' : 'success'"
              :plain="!streaming"
              :icon="streaming ? VideoPause : VideoPlay"
              :disabled="!activeTarget"
              @click="toggleStream"
            >
              {{ streaming ? '停止实时跟踪' : '开启实时跟踪' }}
            </el-button>

            <el-select v-model="lineLimit" size="small" style="width: 106px" @change="handleReload">
              <el-option :value="100" label="最近 100 行" />
              <el-option :value="200" label="最近 200 行" />
              <el-option :value="500" label="最近 500 行" />
              <el-option :value="1000" label="最近 1000 行" />
            </el-select>

            <el-input
              v-model="keyword"
              size="small"
              clearable
              placeholder="关键字过滤（回车查询）"
              style="width: 220px"
              @keyup.enter="handleReload"
              @clear="handleReload"
            >
              <template #prefix>
                <el-icon><Search /></el-icon>
              </template>
            </el-input>

            <el-button
              size="small"
              :icon="Refresh"
              :loading="loadingLog"
              :disabled="!activeTarget"
              @click="handleReload"
            >
              刷新
            </el-button>
          </div>

          <div class="log-toolbar-right">
            <el-checkbox v-model="autoScroll" size="small">自动滚底</el-checkbox>
            <el-checkbox v-model="wrapLines" size="small">自动换行</el-checkbox>
            <el-button size="small" link :icon="Delete" @click="clearLogs">清屏</el-button>
            <el-button size="small" link type="primary" :icon="Download" @click="downloadLogs">下载</el-button>
          </div>
        </div>

        <el-alert
          v-if="logError"
          type="error"
          :closable="false"
          show-icon
          :title="logError"
          class="mb-2"
        />

        <!-- Terminal Output -->
        <div
          ref="terminalRef"
          v-loading="loadingLog"
          element-loading-background="rgba(15, 23, 42, 0.72)"
          class="log-terminal"
          :class="{ 'is-wrap': wrapLines }"
        >
          <div v-if="!loadingLog && logLines.length === 0" class="log-empty">
            {{ activeTarget ? '暂无匹配的日志输出' : '请选择上方日志源查看运行日志' }}
          </div>
          <div
            v-for="(line, idx) in logLines"
            :key="idx"
            class="log-line"
            :class="classifyLine(line)"
          >
            <span class="log-line-no">{{ idx + 1 }}</span>
            <span class="log-line-text" v-html="renderLineHtml(line)" />
          </div>
        </div>

        <!-- Status Footer -->
        <div class="log-footer">
          <div class="log-footer-left">
            <span v-if="streaming" class="stream-badge is-live">
              <span class="stream-pulse" />
              {{ streamState === 'connecting' ? '正在建立实时流...' : '实时跟踪中' }}
            </span>
            <span v-else class="stream-badge">快照模式</span>
            <span v-if="activeTarget" class="font-mono-code text-slate-600 truncate">
              {{ sourceType === 'DOCKER' ? 'docker logs' : 'tail' }} · {{ activeTarget }}
            </span>
          </div>
          <div class="log-footer-right font-mono-code">
            <span>{{ logLines.length }} 行</span>
            <span v-if="truncated" class="text-amber-600">（已截断，仅展示前 1.5MB）</span>
            <span v-if="lastUpdatedAt">更新于 {{ lastUpdatedAt }}</span>
          </div>
        </div>
      </template>
    </div>
  </AppDrawer>
</template>

<style scoped>
.log-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding-right: 8px;
  flex-wrap: wrap;
}

.log-drawer-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.log-drawer-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.log-drawer-title {
  font-size: 15px;
  font-weight: 600;
  color: #0f172a;
}

.cred-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 500;
}

.cred-pill.is-personal {
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
}

.cred-pill.is-server {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #e2e8f0;
}

.cred-pill.is-internal {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}

.log-drawer-body {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.cred-card {
  padding: 18px 20px;
  margin-bottom: 12px;
  border: 1px solid #dbeafe;
  border-radius: 10px;
  background: linear-gradient(180deg, #f8fbff 0%, #ffffff 100%);
}

.cred-card-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 14px;
}

.cred-card-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: #dbeafe;
  color: #1d4ed8;
  flex-shrink: 0;
}

.cred-card-title {
  font-size: 14px;
  font-weight: 600;
  color: #0f172a;
}

.cred-card-desc {
  margin-top: 2px;
  font-size: 12px;
  color: #475569;
}

.cred-form-grid {
  display: grid;
  grid-template-columns: 200px 1fr;
  gap: 12px;
}

.cred-form-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.cred-security-tip {
  font-size: 12px;
  color: #64748b;
}

.cred-form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.log-discovering {
  padding: 16px 4px;
}

.source-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #f8fafc;
}

.source-group {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.source-group-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  width: 86px;
  padding-top: 4px;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
}

.source-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
}

.source-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.source-chip:hover {
  border-color: #3b82f6;
  color: #1d4ed8;
}

.source-chip.is-active {
  border-color: #2563eb;
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 600;
}

.source-chip.is-stopped {
  opacity: 0.68;
}

.chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex-shrink: 0;
}

.chip-port {
  font-size: 11px;
  color: #64748b;
}

.file-picker-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed #e2e8f0;
  flex-wrap: wrap;
}

.file-picker-label {
  font-size: 12px;
  color: #64748b;
}

.file-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.file-option-meta {
  font-size: 11px;
  color: #94a3b8;
}

.log-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.log-toolbar-left,
.log-toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.log-terminal {
  flex: 1;
  min-height: 360px;
  overflow: auto;
  padding: 10px 0;
  border-radius: 8px;
  background: #0f172a;
  color: #e2e8f0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
}

.log-empty {
  padding: 48px 16px;
  text-align: center;
  color: #64748b;
}

.log-line {
  display: flex;
  align-items: flex-start;
  padding: 0 12px;
  white-space: pre;
}

.log-terminal.is-wrap .log-line {
  white-space: pre-wrap;
  word-break: break-all;
}

.log-line:hover {
  background: rgba(148, 163, 184, 0.08);
}

.log-line-no {
  flex-shrink: 0;
  width: 44px;
  padding-right: 12px;
  text-align: right;
  color: #475569;
  user-select: none;
}

.log-line-text {
  flex: 1;
  min-width: 0;
}

.log-line-error {
  color: #fca5a5;
  background: rgba(239, 68, 68, 0.08);
}

.log-line-warn {
  color: #fcd34d;
}

.log-line-debug {
  color: #94a3b8;
}

.log-terminal :deep(.log-mark) {
  padding: 0 2px;
  border-radius: 2px;
  background: #fde047;
  color: #0f172a;
}

.log-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 8px;
  font-size: 12px;
  color: #64748b;
}

.log-footer-left,
.log-footer-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.stream-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 9999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  flex-shrink: 0;
}

.stream-badge.is-live {
  background: #ecfdf5;
  color: #047857;
}

.stream-pulse {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: #10b981;
  animation: pulse-dot 1.4s infinite;
}

@keyframes pulse-dot {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
</style>
