<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowUp,
  Bottom,
  Collection,
  CopyDocument,
  Delete,
  Document,
  Download,
  Expand,
  Fold,
  Folder,
  FullScreen,
  Key,
  Link,
  List,
  Plus,
  Refresh,
  Search,
  VideoPause,
  VideoPlay
} from '@element-plus/icons-vue'
import type {
  YunxiaoEnterpriseConfigDTO,
  YunxiaoPipelineSourceDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineGroupDTO,
  YunxiaoPipelineJobDTO,
  YunxiaoPipelineJobLogDTO,
  YunxiaoPipelineRunDetailDTO,
  YunxiaoPipelineRunSummaryDTO
} from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import { isRequestCanceled } from '@/api/client'
import { listPipelineBranches } from '@/api/pipelineBranches'
import { copyText } from '@/utils/clipboard'
import { useAuthStore } from '@/stores/auth'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import YunxiaoUnboundState from '@/components/yunxiao/YunxiaoUnboundState.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'

const auth = useAuthStore()

const enterpriseConfig = ref<YunxiaoEnterpriseConfigDTO | null>(null)
const bindDialogVisible = ref(false)
const bound = computed(() => Boolean(auth.user?.yunxiaoBinding))
const canTriggerDeploy = computed(() => auth.can('devops:deploy:trigger'))

// Pipeline Groups Sidebar
const groupPanelOpen = ref(true)
const pipelineGroups = ref<YunxiaoPipelineGroupDTO[]>([])
const loadingGroups = ref(false)
const groupsError = ref('')
const groupSearch = ref('')
const selectedGroupId = ref<'all' | number>('all')
const allPipelinesCount = ref<number | null>(null)

const GROUP_PALETTES = [
  { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  { bg: '#f0fdfa', color: '#0f766e', border: '#99f6e4' },
  { bg: '#eef2ff', color: '#4338ca', border: '#c7d2fe' },
  { bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' },
  { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
  { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  { bg: '#fff1f2', color: '#be123c', border: '#fecdd3' },
  { bg: '#f0f9ff', color: '#0369a1', border: '#bae6fd' }
] as const

function getGroupBadgeStyle(name: string) {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  }
  return GROUP_PALETTES[hash % GROUP_PALETTES.length]
}

function getGroupInitial(name: string) {
  const cleaned = name.trim()
  return cleaned ? cleaned.slice(0, 1).toUpperCase() : 'P'
}

const pipelineGroupMap = computed(() => {
  const map = new Map<number, string>()
  for (const g of pipelineGroups.value) {
    map.set(g.id, g.name)
  }
  return map
})

const selectedGroupLabel = computed(() => {
  if (selectedGroupId.value === 'all') return '全部流水线'
  if (selectedGroupId.value === 0) return '未分组'
  return pipelineGroupMap.value.get(selectedGroupId.value) || `分组 #${selectedGroupId.value}`
})

const filteredPipelineGroups = computed(() => {
  const kw = groupSearch.value.trim().toLowerCase()
  if (!kw) return pipelineGroups.value
  return pipelineGroups.value.filter((g) => g.name.toLowerCase().includes(kw))
})

const filters = reactive({
  pipelineName: '',
  status: 'ALL' as 'ALL' | 'RUNNING' | 'SUCCESS' | 'FAIL',
  page: 1,
  perPage: 20
})

const pipelines = ref<YunxiaoPipelineDTO[]>([])
const total = ref(0)
const loading = ref(false)
const loadError = ref('')
const autoPollEnabled = ref(true)

// Trigger Dialog
const triggerDialogVisible = ref(false)
const triggerTarget = ref<YunxiaoPipelineDTO | null>(null)
let triggerDetailRequest = 0
const triggerDetailError = ref(false)
const loadingTriggerDetail = ref(false)
const triggering = ref(false)
interface TriggerSource {
  source: YunxiaoPipelineSourceDTO
  mode: 'branch' | 'tag'
  branch: string
  tag: string
  branches: string[]
  loading: boolean
  error: string
}
const triggerSources = ref<TriggerSource[]>([])
const prodTriggerConfirmed = ref(false)
const logWrapEnabled = ref(false)
const logFollowEnabled = ref(true)
const logSearchQuery = ref('')
const logFullscreenVisible = ref(false)
const historyExpanded = ref(true)
const logConsoleRef = ref<HTMLElement | null>(null)
const fullscreenLogConsoleRef = ref<HTMLElement | null>(null)
const nowMs = ref(Date.now())

const PROD_PIPELINE_RE = /(^|[-_\s/])(prod|production)([-_\s/]|$)|生产|正式|线上/i

const isProdPipeline = computed(() => {
  const target = triggerTarget.value
  if (!target) return false
  const groupName = resolvePipelineGroupName(target) || ''
  return PROD_PIPELINE_RE.test(target.name) || PROD_PIPELINE_RE.test(groupName)
})

const isTargetRunning = computed(() => {
  const st = triggerTarget.value?.latestRun?.status
  return st === 'RUNNING' || st === 'WAITING'
})

const triggerDisabledReason = computed(() => {
  if (loadingTriggerDetail.value) return '正在读取流水线代码源配置...'
  if (triggerDetailError.value) return '代码源配置读取失败，请先重试加载'
  for (const src of triggerSources.value) {
    if (src.mode === 'tag') {
      if (!src.tag.trim()) return `请填写「${src.source.name}」的发布 Tag`
    } else {
      if (src.loading) return `正在读取「${src.source.name}」分支列表...`
      if (src.error) return `「${src.source.name}」分支读取失败，请先重试`
      if (!src.branch || !src.branches.includes(src.branch)) {
        return `请为「${src.source.name}」选择有效分支`
      }
    }
  }
  if (isProdPipeline.value && !prodTriggerConfirmed.value) {
    return '请先勾选生产环境部署风险确认框'
  }
  return ''
})

const canConfirmTrigger = computed(() => !triggerDisabledReason.value)
const triggerEnvs = ref<Array<{ key: string; value: string }>>([])
const triggerComment = ref('')

// Run History & Live Detail Drawer
const runsDrawerVisible = ref(false)
const activePipeline = ref<YunxiaoPipelineDTO | null>(null)
const runs = ref<YunxiaoPipelineRunSummaryDTO[]>([])
const loadingRuns = ref(false)
const selectedRunId = ref('')
const runDetail = ref<YunxiaoPipelineRunDetailDTO | null>(null)
const loadingRunDetail = ref(false)
const stoppingRunId = ref('')

// Job Log Panel
const activeJob = ref<YunxiaoPipelineJobDTO | null>(null)
const jobLog = ref<YunxiaoPipelineJobLogDTO | null>(null)
const loadingJobLog = ref(false)
const loadingMoreLog = ref(false)
const jobLogError = ref('')
const selectedStepIndex = ref<number>(0)
const selectedBuildId = ref<number | undefined>(undefined)
const activeMachineSn = ref<string>('')
let jobLogReqSeq = 0

let searchTimer: number | null = null
let listPollTimer: number | null = null
let drawerPollTimer: number | null = null
let clockTimer: number | null = null
let drawerPollBusy = false
let pendingListRequest: symbol | undefined

const hasRunningPipeline = computed(() =>
  pipelines.value.some((p) => p.latestRun?.status === 'RUNNING' || p.latestRun?.status === 'WAITING')
)

const isSelectedRunActive = computed(
  () => runDetail.value?.status === 'RUNNING' || runDetail.value?.status === 'WAITING'
)

const activeRunSummary = computed(
  () => runs.value.find((r) => r.pipelineRunId === selectedRunId.value) ?? null
)

function isJobRunning(status: string | null | undefined) {
  const s = (status || '').toUpperCase()
  return s === 'RUNNING' || s === 'DEPLOYING' || s === 'WAITING' || s === 'INIT' || s === 'PENDING'
}

function isJobFailed(status: string | null | undefined) {
  const s = (status || '').toUpperCase()
  return s === 'FAIL' || s === 'FAILED' || s === 'ERROR'
}

function stageToneClass(status: string | null | undefined) {
  const s = (status || '').toUpperCase()
  if (s === 'SUCCESS' || s === 'FINISH') return 'is-success'
  if (s === 'FAIL' || s === 'FAILED' || s === 'ERROR') return 'is-fail'
  if (s === 'RUNNING' || s === 'DEPLOYING' || s === 'WAITING') return 'is-running'
  return ''
}

function formatSourceRef(src: YunxiaoPipelineSourceDTO) {
  const raw = src.label || src.branch || ''
  return raw.replace(/^refs\/(heads|tags)\//, '')
}

function resolvePipelineGroupName(p: YunxiaoPipelineDTO): string | null {
  if (p.groupName) return p.groupName
  if (p.groupId === 0) return '未分组'
  if (p.groupId !== null && p.groupId !== undefined) {
    return pipelineGroupMap.value.get(p.groupId) || `分组 #${p.groupId}`
  }
  if (selectedGroupId.value !== 'all') {
    return selectedGroupLabel.value
  }
  return null
}

function statusMeta(status: string | null | undefined) {
  const s = (status || '').toUpperCase()
  if (s === 'RUNNING' || s === 'DEPLOYING') {
    return { label: '运行中', color: '#1d4ed8', bg: '#eff6ff', border: '#93c5fd', dot: '#2563eb', pulse: true }
  }
  if (s === 'WAITING' || s === 'INIT' || s === 'PENDING') {
    return { label: '等待中', color: '#b45309', bg: '#fffbeb', border: '#fcd34d', dot: '#d97706', pulse: true }
  }
  if (s === 'SUCCESS' || s === 'FINISH') {
    return { label: '部署成功', color: '#15803d', bg: '#f0fdf4', border: '#86efac', dot: '#16a34a', pulse: false }
  }
  if (s === 'FAIL' || s === 'FAILED' || s === 'ERROR') {
    return { label: '执行失败', color: '#b91c1c', bg: '#fef2f2', border: '#fca5a5', dot: '#dc2626', pulse: false }
  }
  if (s === 'CANCELED' || s === 'CANCELLED' || s === 'STOPPED') {
    return { label: '已终止', color: '#475569', bg: '#f1f5f9', border: '#cbd5e1', dot: '#94a3b8', pulse: false }
  }
  return { label: s || '暂无记录', color: '#64748b', bg: '#f8fafc', border: '#e2e8f0', dot: '#94a3b8', pulse: false }
}

function triggerModeLabel(mode: number | null | undefined) {
  switch (mode) {
    case 1:
      return '人工触发'
    case 2:
      return '定时触发'
    case 3:
      return '代码提交'
    case 4:
      return 'OpenAPI 触发'
    case 5:
      return '流水线触发'
    case 6:
      return 'Webhook'
    default:
      return mode ? `方式 #${mode}` : '未知'
  }
}

function stepStatusDotColor(status: string | null | undefined) {
  const s = (status || '').toUpperCase()
  if (s === 'SUCCESS' || s === 'FINISH') return '#22c55e'
  if (s === 'FAIL' || s === 'FAILED' || s === 'ERROR') return '#ef4444'
  if (s === 'RUNNING' || s === 'DEPLOYING') return '#3b82f6'
  if (s === 'WAITING' || s === 'PENDING' || s === 'INIT') return '#f59e0b'
  return '#94a3b8'
}

function formatTs(ts: number | null | undefined) {
  if (!ts) return '-'
  return dayjs(ts).format('MM-DD HH:mm:ss')
}

function formatDuration(start: number | null | undefined, end: number | null | undefined) {
  if (!start) return '-'
  const endMs = end && end >= start ? end : nowMs.value
  const sec = Math.max(0, Math.floor((endMs - start) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m ${rem}s`
}

// ANSI SGR color & search highlight renderer (HTML-escaped first for XSS safety)
const ANSI_FG_COLORS: Record<number, string> = {
  30: '#64748b',
  31: '#f87171',
  32: '#4ade80',
  33: '#facc15',
  34: '#60a5fa',
  35: '#c084fc',
  36: '#22d3ee',
  37: '#e2e8f0',
  90: '#94a3b8',
  91: '#fca5a5',
  92: '#86efac',
  93: '#fde047',
  94: '#93c5fd',
  95: '#d8b4fe',
  96: '#67e8f9',
  97: '#ffffff'
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function renderAnsiWithHighlight(raw: string, search: string): { html: string; matchCount: number } {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const kw = search.trim()
  const searchRe = kw ? new RegExp(escapeRegExp(kw), 'gi') : null
  let matchCount = 0

  const formatChunk = (chunk: string, fg: string | null, bold: boolean, dim: boolean) => {
    if (!chunk) return ''
    let body = ''
    if (searchRe) {
      let last = 0
      searchRe.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = searchRe.exec(chunk)) !== null) {
        if (m.index > last) {
          body += escapeHtml(chunk.slice(last, m.index))
        }
        body += `<mark class="log-match">${escapeHtml(m[0])}</mark>`
        matchCount++
        last = m.index + m[0].length
        if (m[0].length === 0) break
      }
      if (last < chunk.length) {
        body += escapeHtml(chunk.slice(last))
      }
    } else {
      body = escapeHtml(chunk)
    }

    if (!fg && !bold && !dim) return body
    const styles: string[] = []
    if (fg) styles.push(`color:${fg}`)
    if (bold) styles.push('font-weight:600')
    if (dim) styles.push('opacity:0.72')
    return `<span style="${styles.join(';')}">${body}</span>`
  }

  // Match CSI sequences (\x1b[...<letter>); only apply SGR ('m') and strip others
  // eslint-disable-next-line no-control-regex
  const ansiRe = /\x1b\[([0-9;?]*)([A-Za-z])/g
  let out = ''
  let lastIdx = 0
  let fg: string | null = null
  let bold = false
  let dim = false
  let match: RegExpExecArray | null

  while ((match = ansiRe.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      out += formatChunk(normalized.slice(lastIdx, match.index), fg, bold, dim)
    }
    if (match[2] === 'm') {
      const codes = (match[1] || '0').split(';').map((c) => Number.parseInt(c || '0', 10))
      for (const code of codes) {
        if (code === 0) {
          fg = null
          bold = false
          dim = false
        } else if (code === 1) {
          bold = true
        } else if (code === 2) {
          dim = true
        } else if (code === 22) {
          bold = false
          dim = false
        } else if (code === 39) {
          fg = null
        } else if (ANSI_FG_COLORS[code]) {
          fg = ANSI_FG_COLORS[code]
        }
      }
    }
    lastIdx = match.index + match[0].length
  }

  if (lastIdx < normalized.length) {
    out += formatChunk(normalized.slice(lastIdx), fg, bold, dim)
  }

  return { html: out, matchCount }
}

const logDisplayText = computed(() => {
  if (jobLog.value?.logs) return jobLog.value.logs
  if (loadingJobLog.value) return '正在加载任务日志...'
  return jobLogError.value || jobLog.value?.hint || '暂无日志输出'
})

const renderedLog = computed(() => {
  if (!jobLog.value?.logs) {
    return { html: escapeHtml(logDisplayText.value), matchCount: 0 }
  }
  return renderAnsiWithHighlight(jobLog.value.logs, logSearchQuery.value)
})

function scrollLogToBottom() {
  nextTick(() => {
    for (const el of [logConsoleRef.value, fullscreenLogConsoleRef.value]) {
      if (el) el.scrollTop = el.scrollHeight
    }
  })
}

function handleLogScroll(e: Event) {
  if (!logFollowEnabled.value) return
  const el = e.target as HTMLElement | null
  if (!el) return
  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  if (distanceFromBottom > 48) {
    logFollowEnabled.value = false
  }
}

function toggleLogFollow() {
  logFollowEnabled.value = !logFollowEnabled.value
  if (logFollowEnabled.value) {
    scrollLogToBottom()
  }
}

function downloadLogs() {
  if (!jobLog.value?.logs) return
  const safeName = `${activePipeline.value?.name || 'pipeline'}-run${selectedRunId.value || 'latest'}-${activeJob.value?.name || 'job'}`
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .slice(0, 96)
  const blob = new Blob([jobLog.value.logs], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeName}.log`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

async function loadConfig() {
  try {
    const res = await yunxiaoApi.getConfig()
    enterpriseConfig.value = res.config
  } catch {
    // ignore
  }
}

async function loadPipelineGroups() {
  if (!bound.value) return
  loadingGroups.value = true
  groupsError.value = ''
  try {
    const res = await yunxiaoApi.listPipelineGroups()
    pipelineGroups.value = res.items
  } catch (err: unknown) {
    if (isRequestCanceled(err)) return
    const axiosErr = err as { response?: { data?: { message?: string } } }
    groupsError.value = axiosErr.response?.data?.message || '获取流水线分组失败（请确认 PAT 已勾选流水线分组只读权限）'
  } finally {
    loadingGroups.value = false
  }
}

async function loadPipelines(silent = false) {
  if (!bound.value || (silent && pendingListRequest)) return
  const request = Symbol()
  pendingListRequest = request
  if (!silent) loading.value = true
  loadError.value = ''
  try {
    const res = await yunxiaoApi.listPipelines(
      {
        groupId: selectedGroupId.value,
        pipelineName: filters.pipelineName.trim() || undefined,
        statusList: filters.status === 'ALL' ? undefined : filters.status,
        page: filters.page,
        perPage: filters.perPage
      },
      { silentError: silent }
    )
    if (pendingListRequest !== request) return
    pipelines.value = res.items
    total.value = res.total
    if (selectedGroupId.value === 'all' && !filters.pipelineName.trim() && filters.status === 'ALL') {
      allPipelinesCount.value = res.total
    }
  } catch (err: unknown) {
    if (isRequestCanceled(err)) return
    if (pendingListRequest === request && !silent) {
      const axiosErr = err as { response?: { data?: { message?: string } } }
      loadError.value = axiosErr.response?.data?.message || '加载流水线列表失败，请检查云效 PAT 权限'
    }
  } finally {
    if (pendingListRequest === request) {
      pendingListRequest = undefined
      loading.value = false
    }
  }
}

async function refreshAll() {
  await Promise.all([loadPipelineGroups(), loadPipelines()])
}

function selectPipelineGroup(groupId: 'all' | number) {
  selectedGroupId.value = groupId
  filters.page = 1
  loadPipelines()
}

function handleSearchInput() {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    filters.page = 1
    loadPipelines()
  }, 300)
}

function handleFilterChange() {
  filters.page = 1
  loadPipelines()
}

function handlePageChange(page: number) {
  filters.page = page
  loadPipelines()
}

async function loadSourceBranches(row: TriggerSource) {
  row.loading = true
  row.error = ''
  try {
    const { names, defaultBranch } = await listPipelineBranches(row.source)
    row.branches = names
    const configured = row.source.branch?.replace(/^refs\/heads\//, '')
    row.branch = configured ? (names.includes(configured) ? configured : '') : defaultBranch
    if (!names.length) row.error = '该代码仓库暂无分支'
  } catch (error) {
    row.error = error instanceof Error && !('response' in error)
      ? error.message : '分支读取失败，请检查代码库访问权限后重试'
  } finally {
    row.loading = false
  }
}

async function openTriggerDialog(pipeline: YunxiaoPipelineDTO) {
  const request = ++triggerDetailRequest
  triggerDetailError.value = false
  prodTriggerConfirmed.value = false
  triggerTarget.value = pipeline
  triggerSources.value = []
  triggerEnvs.value = []
  triggerComment.value = ''
  triggerDialogVisible.value = true
  loadingTriggerDetail.value = true

  try {
    const detail = await yunxiaoApi.getPipeline(pipeline.id, { silentError: true })
    if (request !== triggerDetailRequest || !triggerDialogVisible.value) return
    triggerSources.value = detail.sources
      .filter((s) => Boolean(s.repo))
      .map((s) => ({
        source: s,
        mode: 'branch',
        branch: '',
        tag: '',
        branches: [],
        loading: true,
        error: ''
      }))
    triggerSources.value.forEach(row => { void loadSourceBranches(row) })
    triggerEnvs.value = detail.globalParams
      .filter((p) => !p.encrypted)
      .map((p) => ({ key: p.key, value: p.value }))
  } catch {
    if (request === triggerDetailRequest) triggerDetailError.value = true
  } finally {
    if (request === triggerDetailRequest) loadingTriggerDetail.value = false
  }
}

function addEnvRow() {
  triggerEnvs.value.push({ key: '', value: '' })
}

function removeEnvRow(idx: number) {
  triggerEnvs.value.splice(idx, 1)
}

async function handleConfirmTrigger() {
  if (!triggerTarget.value || triggering.value || !canConfirmTrigger.value) return
  triggering.value = true
  try {
    const runningBranchs: Record<string, string> = {}
    const runningTags: Record<string, string> = {}
    for (const s of triggerSources.value) {
      const repo = s.source.repo
      if (!repo) continue
      if (s.mode === 'branch') {
        runningBranchs[repo] = s.branch
      } else if (s.tag.trim()) {
        runningTags[repo] = s.tag.trim()
      }
    }

    const envs: Record<string, string> = {}
    for (const row of triggerEnvs.value) {
      if (row.key.trim()) {
        envs[row.key.trim()] = row.value
      }
    }

    const res = await yunxiaoApi.triggerPipelineRun(triggerTarget.value.id, {
      runningBranchs: Object.keys(runningBranchs).length ? runningBranchs : undefined,
      runningTags: Object.keys(runningTags).length ? runningTags : undefined,
      envs: Object.keys(envs).length ? envs : undefined,
      comment: triggerComment.value.trim() || undefined
    })

    const target = triggerTarget.value
    triggerDialogVisible.value = false
    ElMessage.success(
      res.pipelineRunId
        ? `已触发「${target.name}」运行 #${res.pipelineRunId}`
        : `已触发「${target.name}」运行`
    )
    loadPipelines(true)
    await openRunsDrawer(target, res.pipelineRunId || undefined)
  } finally {
    triggering.value = false
  }
}

async function openRunsDrawer(pipeline: YunxiaoPipelineDTO, preferRunId?: string) {
  activePipeline.value = pipeline
  runs.value = []
  runDetail.value = null
  selectedRunId.value = preferRunId || ''
  historyExpanded.value = true
  resetJobLogState()
  runsDrawerVisible.value = true
  await loadRuns(false, preferRunId)
}

function resetJobLogState() {
  jobLogReqSeq++
  activeJob.value = null
  jobLog.value = null
  loadingJobLog.value = false
  loadingMoreLog.value = false
  jobLogError.value = ''
  selectedStepIndex.value = 0
  selectedBuildId.value = undefined
  activeMachineSn.value = ''
  logSearchQuery.value = ''
  logFollowEnabled.value = true
}

async function loadRuns(silent = false, preferRunId?: string) {
  if (!activePipeline.value) return
  if (!silent) loadingRuns.value = true
  try {
    const res = await yunxiaoApi.listPipelineRuns(
      activePipeline.value.id,
      { page: 1, perPage: 15 },
      { silentError: silent }
    )
    runs.value = res.items
    const nextRunId = preferRunId || selectedRunId.value || res.items[0]?.pipelineRunId || ''
    if (nextRunId) {
      selectedRunId.value = nextRunId
      await loadRunDetail(nextRunId, silent)
    }
  } catch (err: unknown) {
    if (isRequestCanceled(err)) return
  } finally {
    if (!silent) loadingRuns.value = false
  }
}

async function loadRunDetail(runId: string, silent = false) {
  if (!activePipeline.value || !runId) return
  if (!silent) loadingRunDetail.value = true
  try {
    const detail = await yunxiaoApi.getPipelineRun(activePipeline.value.id, runId, {
      silentError: silent
    })
    runDetail.value = detail
    const allJobs = detail.stages.flatMap((s) => s.jobs)
    if (activeJob.value) {
      const synced = allJobs.find((j) => j.id === activeJob.value?.id)
      if (synced) activeJob.value = synced
    } else if (!silent) {
      const autoTarget =
        allJobs.find((j) => isJobFailed(j.status)) || allJobs.find((j) => isJobRunning(j.status))
      if (autoTarget) {
        void openJobLog(autoTarget)
      }
    }
  } catch (err: unknown) {
    if (isRequestCanceled(err)) return
  } finally {
    if (!silent) loadingRunDetail.value = false
  }
}

async function selectRun(run: YunxiaoPipelineRunSummaryDTO) {
  selectedRunId.value = run.pipelineRunId
  resetJobLogState()
  await loadRunDetail(run.pipelineRunId)
}

async function handleStopRun(runId: string) {
  if (!activePipeline.value) return
  try {
    await ElMessageBox.confirm(`确定终止运行实例 #${runId} 吗？`, '终止流水线', {
      type: 'warning',
      confirmButtonText: '确认终止',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  stoppingRunId.value = runId
  try {
    await yunxiaoApi.stopPipelineRun(activePipeline.value.id, runId)
    ElMessage.success(`已终止运行 #${runId}`)
    await Promise.all([loadRuns(true), loadPipelines(true)])
  } catch {
    // error toast handled by interceptor
  } finally {
    stoppingRunId.value = ''
  }
}

async function openJobLog(
  job: YunxiaoPipelineJobDTO,
  opts: {
    stepIndex?: number
    buildId?: number
    machineSn?: string
    keepPrevious?: boolean
    silent?: boolean
  } = {}
) {
  if (!activePipeline.value || !selectedRunId.value) return
  const isSwitchingJob = activeJob.value?.id !== job.id
  const seq = ++jobLogReqSeq
  activeJob.value = job
  if (!opts.silent) jobLogError.value = ''

  if (isSwitchingJob || !opts.keepPrevious) {
    jobLog.value = null
    selectedStepIndex.value = opts.stepIndex ?? 0
    selectedBuildId.value = opts.buildId
    activeMachineSn.value = opts.machineSn ?? ''
    if (isSwitchingJob) logSearchQuery.value = ''
  }

  if (!opts.silent) loadingJobLog.value = true
  try {
    const res = await yunxiaoApi.getJobLog(
      activePipeline.value.id,
      selectedRunId.value,
      job.id,
      {
        stepIndex: opts.stepIndex,
        buildId: opts.buildId,
        deployOrderId: job.deployOrderId ?? undefined,
        machineSn: opts.machineSn,
        limit: 800
      },
      { silentError: opts.silent }
    )
    if (seq !== jobLogReqSeq) return
    jobLog.value = res
    selectedStepIndex.value = res.activeStepIndex
    const matchedStep = res.steps.find((s) => s.stepIndex === res.activeStepIndex)
    selectedBuildId.value = matchedStep?.buildId ?? opts.buildId
    activeMachineSn.value = res.vmDeploy?.activeMachineSn || ''
    if (logFollowEnabled.value) {
      scrollLogToBottom()
    }
  } catch (err: unknown) {
    if (seq !== jobLogReqSeq) return
    if (!opts.silent) {
      jobLog.value = null
      const axiosErr = err as { response?: { data?: { message?: string } }; message?: string }
      jobLogError.value =
        axiosErr.response?.data?.message ||
        axiosErr.message ||
        '加载任务日志失败，请点击右上角「云效完整日志」查看'
    }
  } finally {
    if (seq === jobLogReqSeq && !opts.silent) {
      loadingJobLog.value = false
    }
  }
}

async function switchLogStep(stepIndex: number, buildId?: number | null) {
  if (!activeJob.value) return
  selectedStepIndex.value = stepIndex
  selectedBuildId.value = buildId ?? undefined
  await openJobLog(activeJob.value, {
    stepIndex,
    buildId: buildId ?? undefined,
    keepPrevious: true
  })
}

async function switchDeployMachine(machineSn: string) {
  if (!activeJob.value) return
  activeMachineSn.value = machineSn
  await openJobLog(activeJob.value, {
    machineSn,
    keepPrevious: true
  })
}

async function refreshActiveJobLog(silent = false) {
  if (!activeJob.value || !selectedRunId.value) return
  // Refresh run detail silently first in case job just transitioned or generated deployOrderId
  if (!silent && !activeJob.value.deployOrderId && isSelectedRunActive.value) {
    await loadRunDetail(selectedRunId.value, true)
    const latestJob = runDetail.value?.stages.flatMap((s) => s.jobs).find((j) => j.id === activeJob.value?.id)
    if (latestJob) activeJob.value = latestJob
  }

  if (jobLog.value?.logType === 'vm_deploy') {
    await openJobLog(activeJob.value, {
      machineSn: activeMachineSn.value || undefined,
      keepPrevious: true,
      silent
    })
  } else if (jobLog.value?.logType === 'step' && jobLog.value.steps.length > 0) {
    await openJobLog(activeJob.value, {
      stepIndex: selectedStepIndex.value,
      buildId: selectedBuildId.value,
      keepPrevious: true,
      silent
    })
  } else {
    await openJobLog(activeJob.value, { keepPrevious: silent, silent })
  }
}

async function loadMoreLogs() {
  if (!activePipeline.value || !selectedRunId.value || !activeJob.value || !jobLog.value) return
  if (!jobLog.value.more || jobLog.value.last === null || jobLog.value.last < 0) return
  const seq = jobLogReqSeq
  loadingMoreLog.value = true
  try {
    const res = await yunxiaoApi.getJobLog(activePipeline.value.id, selectedRunId.value, activeJob.value.id, {
      stepIndex: selectedStepIndex.value,
      buildId: selectedBuildId.value,
      offset: jobLog.value.last,
      limit: 800
    })
    if (seq !== jobLogReqSeq || !jobLog.value) return
    jobLog.value = {
      ...jobLog.value,
      logs: jobLog.value.logs ? `${jobLog.value.logs}\n${res.logs}` : res.logs,
      more: res.more,
      last: res.last
    }
  } finally {
    if (seq === jobLogReqSeq) {
      loadingMoreLog.value = false
    }
  }
}

async function copyLogs() {
  if (!jobLog.value?.logs) return
  try {
    await copyText(jobLog.value.logs)
    ElMessage.success('已复制日志内容')
  } catch {
    ElMessage.warning('复制失败')
  }
}

function syncListPoller() {
  if (listPollTimer) {
    window.clearInterval(listPollTimer)
    listPollTimer = null
  }
  if (autoPollEnabled.value && bound.value && hasRunningPipeline.value) {
    listPollTimer = window.setInterval(() => {
      loadPipelines(true)
    }, 6000)
  }
}

function syncDrawerPoller() {
  if (drawerPollTimer) {
    window.clearInterval(drawerPollTimer)
    drawerPollTimer = null
  }
  if (autoPollEnabled.value && runsDrawerVisible.value && isSelectedRunActive.value) {
    drawerPollTimer = window.setInterval(async () => {
      if (drawerPollBusy) return
      drawerPollBusy = true
      try {
        const prevStatus = activeJob.value?.status
        const prevDeployOrderId = activeJob.value?.deployOrderId
        await loadRuns(true)
        if (
          activeJob.value &&
          (logFollowEnabled.value ||
            activeJob.value.status !== prevStatus ||
            activeJob.value.deployOrderId !== prevDeployOrderId)
        ) {
          if (
            isJobRunning(activeJob.value.status) ||
            activeJob.value.status !== prevStatus ||
            activeJob.value.deployOrderId !== prevDeployOrderId
          ) {
            await refreshActiveJobLog(true)
          }
        }
      } finally {
        drawerPollBusy = false
      }
    }, 4000)
  }
}

function syncClockTicker() {
  if (clockTimer) {
    window.clearInterval(clockTimer)
    clockTimer = null
  }
  if (hasRunningPipeline.value || (runsDrawerVisible.value && isSelectedRunActive.value)) {
    nowMs.value = Date.now()
    clockTimer = window.setInterval(() => {
      nowMs.value = Date.now()
    }, 1000)
  }
}

watch([autoPollEnabled, bound, hasRunningPipeline], syncListPoller)
watch([autoPollEnabled, runsDrawerVisible, isSelectedRunActive], syncDrawerPoller)
watch([hasRunningPipeline, runsDrawerVisible, isSelectedRunActive], syncClockTicker, {
  immediate: true
})
watch(logFullscreenVisible, (open) => {
  if (open && logFollowEnabled.value) {
    scrollLogToBottom()
  }
})

async function handleBoundSaved() {
  await auth.fetchMe()
  selectedGroupId.value = 'all'
  filters.page = 1
  await refreshAll()
}

function handlePipelineRowDblClick(row: YunxiaoPipelineDTO) {
  openRunsDrawer(row)
}

function runRowClassName({ row }: { row: YunxiaoPipelineRunSummaryDTO }) {
  return row.pipelineRunId === selectedRunId.value ? 'is-active-run-row' : ''
}

onMounted(async () => {
  await loadConfig()
  if (bound.value) {
    await refreshAll()
  }
})

onUnmounted(() => {
  if (listPollTimer) window.clearInterval(listPollTimer)
  if (drawerPollTimer) window.clearInterval(drawerPollTimer)
  if (clockTimer) window.clearInterval(clockTimer)
  if (searchTimer) window.clearTimeout(searchTimer)
})
</script>

<template>
  <div class="yunxiao-page">
    <header class="page-header">
      <div>
        <div class="flex items-center gap-2.5">
          <h1 class="page-title">服务部署</h1>
          <el-tag v-if="bound" size="small" type="success" effect="light">
            云效 Flow ·
            {{ auth.user?.yunxiaoBinding?.yunxiaoName || auth.user?.yunxiaoBinding?.yunxiaoUsername || '已绑定' }}
          </el-tag>
          <el-tag v-else size="small" type="info" effect="plain">未绑定云效</el-tag>
        </div>
        <p class="page-sub">
          <template v-if="bound">
            组织：{{ auth.user?.yunxiaoBinding?.orgName || '企业组织' }}
            （<span class="font-mono-code">{{ auth.user?.yunxiaoBinding?.orgId }}</span>）· 按流水线组管理发布任务、一键触发部署与实时查看日志
          </template>
          <template v-else>
            直连阿里云效 Flow 流水线 OpenAPI，按流水线分组管理构建部署并实时追踪发布状态
          </template>
        </p>
      </div>
      <div class="flex items-center gap-2.5 flex-wrap">
        <div v-if="bound" class="flex items-center gap-1.5 text-xs text-slate-500 mr-1">
          <span>运行中自动刷新</span>
          <el-switch v-model="autoPollEnabled" size="small" />
        </div>
        <el-button
          v-if="bound"
          :icon="groupPanelOpen ? Fold : Expand"
          plain
          @click="groupPanelOpen = !groupPanelOpen"
        >
          {{ groupPanelOpen ? '隐藏分组' : '显示分组' }}
        </el-button>
        <el-button v-if="bound" :icon="Refresh" :loading="loading || loadingGroups" @click="refreshAll">
          刷新
        </el-button>
        <el-button :icon="Key" @click="bindDialogVisible = true">
          {{ bound ? '云效绑定' : '绑定云效' }}
        </el-button>
        <a
          href="https://flow.aliyun.com/"
          target="_blank"
          rel="noopener noreferrer"
          class="el-button is-plain"
          style="text-decoration: none"
        >
          <el-icon class="mr-1"><Link /></el-icon>
          云效 Flow
        </a>
      </div>
    </header>

    <YunxiaoUnboundState
      v-if="!bound"
      module-title="服务部署"
      description="绑定您的阿里云 RAM 子账号个人访问令牌（PAT）后，即可在本工作台按流水线分组查看云效 Flow 流水线状态、一键触发部署、终止异常构建并查看步骤日志。"
      :default-org-id="enterpriseConfig?.defaultOrgId"
      @open-bind="bindDialogVisible = true"
    />

    <div v-else class="workspace-split">
      <!-- Left Docked Pipeline Group Rail -->
      <aside v-show="groupPanelOpen" class="group-rail">
        <div class="rail-search-wrap">
          <div class="rail-search-box">
            <el-icon :size="14" class="rail-search-icon"><Search /></el-icon>
            <input
              v-model="groupSearch"
              type="text"
              class="rail-search-input"
              placeholder="快速定位流水线组..."
            />
            <button
              v-if="groupSearch"
              type="button"
              class="rail-search-clear"
              title="清除"
              @click="groupSearch = ''"
            >
              ×
            </button>
          </div>
        </div>

        <div class="rail-section-quick">
          <button
            type="button"
            class="rail-row"
            :class="{ 'is-active': selectedGroupId === 'all' }"
            @click="selectPipelineGroup('all')"
          >
            <span class="rail-overview-icon">
              <el-icon :size="14"><Collection /></el-icon>
            </span>
            <span class="rail-row-title">全部流水线</span>
            <span v-if="allPipelinesCount !== null" class="rail-badge">{{ allPipelinesCount }}</span>
          </button>

          <button
            type="button"
            class="rail-row"
            :class="{ 'is-active': selectedGroupId === 0 }"
            @click="selectPipelineGroup(0)"
          >
            <span class="rail-sub-icon">
              <el-icon :size="14"><Folder /></el-icon>
            </span>
            <span class="rail-row-title">未分组</span>
          </button>
        </div>

        <div class="rail-section-head">
          <span class="rail-section-title">流水线分组</span>
          <div class="flex items-center gap-1.5">
            <span class="rail-section-count">{{ pipelineGroups.length }}</span>
            <button
              type="button"
              class="rail-icon-btn"
              title="刷新流水线组"
              @click="loadPipelineGroups"
            >
              <el-icon :size="13" :class="{ 'is-spin': loadingGroups }"><Refresh /></el-icon>
            </button>
          </div>
        </div>

        <div v-loading="loadingGroups" class="rail-tree-scroll">
          <div v-if="groupsError" class="group-err-box">
            <div>{{ groupsError }}</div>
          </div>

          <div v-else-if="!loadingGroups && filteredPipelineGroups.length === 0" class="rail-empty">
            {{ groupSearch ? '没有匹配的流水线组' : '暂无自定义流水线组' }}
          </div>

          <button
            v-for="g in filteredPipelineGroups"
            :key="g.id"
            type="button"
            class="rail-row"
            :class="{ 'is-active': selectedGroupId === g.id }"
            :title="g.name"
            @click="selectPipelineGroup(g.id)"
          >
            <span
              class="group-avatar"
              :style="{
                background: getGroupBadgeStyle(g.name).bg,
                color: getGroupBadgeStyle(g.name).color,
                borderColor: getGroupBadgeStyle(g.name).border
              }"
            >
              {{ getGroupInitial(g.name) }}
            </span>
            <span class="rail-row-title">{{ g.name }}</span>
          </button>
        </div>
      </aside>

      <!-- Right Pipeline Pane -->
      <section class="content-pane">
        <div class="toolbar-row">
          <div class="flex items-center gap-2 flex-wrap">
            <el-tag
              v-if="selectedGroupId !== 'all'"
              type="primary"
              effect="light"
              closable
              @close="selectPipelineGroup('all')"
            >
              流水线组：{{ selectedGroupLabel }}
            </el-tag>

            <el-input
              v-model="filters.pipelineName"
              placeholder="搜索流水线名称..."
              clearable
              style="width: 240px"
              :prefix-icon="Search"
              @input="handleSearchInput"
              @clear="handleFilterChange"
            />
            <el-radio-group v-model="filters.status" @change="handleFilterChange">
              <el-radio-button value="ALL">全部状态</el-radio-button>
              <el-radio-button value="RUNNING">运行中</el-radio-button>
              <el-radio-button value="SUCCESS">成功</el-radio-button>
              <el-radio-button value="FAIL">失败</el-radio-button>
            </el-radio-group>
          </div>
          <div class="text-xs text-slate-500">
            共 {{ total }} 条流水线
            <span v-if="hasRunningPipeline" class="ml-2 text-blue-600 font-medium">· 有任务运行中</span>
          </div>
        </div>

        <el-alert
          v-if="loadError"
          :title="loadError"
          type="warning"
          show-icon
          :closable="false"
          class="mb-3"
        >
          <template #default>
            <div class="flex items-center gap-2 mt-1">
              <el-button size="small" type="primary" @click="bindDialogVisible = true">更新云效 PAT 令牌</el-button>
              <el-button size="small" @click="loadPipelines()">重试加载</el-button>
            </div>
          </template>
        </el-alert>

        <div class="pm-card overflow-hidden flex-1 flex flex-col min-h-0">
          <el-table
            v-loading="loading"
            :data="pipelines"
            size="small"
            height="100%"
            empty-text="该分组下暂无匹配的流水线"
            @row-dblclick="handlePipelineRowDblClick"
          >
            <el-table-column label="流水线名称" min-width="240">
              <template #default="{ row }">
                <div class="py-1">
                  <button type="button" class="pipeline-name-btn" @click="openRunsDrawer(row)">
                    {{ row.name }}
                  </button>
                  <div class="font-mono-code text-xs text-slate-400 mt-0.5">ID: {{ row.id }}</div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="所属流水线组" width="160">
              <template #default="{ row }">
                <button
                  v-if="resolvePipelineGroupName(row)"
                  type="button"
                  class="group-badge-btn"
                  :disabled="row.groupId === null || row.groupId === undefined"
                  @click="row.groupId !== null && row.groupId !== undefined && selectPipelineGroup(row.groupId)"
                >
                  <el-icon :size="13"><Folder /></el-icon>
                  <span class="truncate">{{ resolvePipelineGroupName(row) }}</span>
                </button>
                <span v-else class="text-xs text-slate-400">-</span>
              </template>
            </el-table-column>

            <el-table-column label="最近运行状态" width="130">
              <template #default="{ row }">
                <span
                  class="status-pill"
                  :style="{
                    color: statusMeta(row.latestRun?.status).color,
                    background: statusMeta(row.latestRun?.status).bg,
                    borderColor: statusMeta(row.latestRun?.status).border
                  }"
                >
                  <span
                    class="status-dot"
                    :class="{ 'is-pulse': statusMeta(row.latestRun?.status).pulse }"
                    :style="{ background: statusMeta(row.latestRun?.status).dot }"
                  />
                  {{ statusMeta(row.latestRun?.status).label }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="最近执行信息" min-width="210">
              <template #default="{ row }">
                <div v-if="row.latestRun" class="text-xs text-slate-600">
                  <span class="font-mono-code font-medium text-slate-800">#{{ row.latestRun.pipelineRunId }}</span>
                  <span class="mx-1.5 text-slate-300">|</span>
                  <span>{{ triggerModeLabel(row.latestRun.triggerMode) }}</span>
                  <div class="font-mono-code text-slate-400 mt-0.5">
                    {{ formatTs(row.latestRun.startTime) }} · 耗时
                    {{ formatDuration(row.latestRun.startTime, row.latestRun.endTime) }}
                  </div>
                </div>
                <span v-else class="text-xs text-slate-400">暂无运行记录</span>
              </template>
            </el-table-column>

            <el-table-column label="操作" :width="canTriggerDeploy ? 265 : 185">
              <template #default="{ row }">
                <div class="asset-action-group deploy-action-group">
                  <el-button
                    v-if="canTriggerDeploy"
                    type="primary"
                    size="small"
                    :icon="VideoPlay"
                    @click="openTriggerDialog(row)"
                  >
                    部署运行
                  </el-button>
                  <el-button size="small" :icon="List" @click="openRunsDrawer(row)">运行记录</el-button>
                  <a
                    :href="row.webUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="el-button el-button--small el-button--primary is-link"
                    style="text-decoration: none"
                  >
                    云效
                  </a>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <div v-if="total > filters.perPage" class="pagination-row">
          <el-pagination
            background
            layout="total, prev, pager, next"
            :current-page="filters.page"
            :page-size="filters.perPage"
            :total="total"
            @current-change="handlePageChange"
          />
        </div>
      </section>
    </div>

    <!-- Trigger Pipeline Drawer -->
    <AppDrawer
      v-model="triggerDialogVisible"
      :title="`触发部署 · ${triggerTarget?.name || ''}`"
      size="md"
      mode="form"
    >
      <div v-loading="loadingTriggerDetail">
        <el-alert
          v-if="isTargetRunning"
          type="warning"
          show-icon
          :closable="false"
          class="mb-3"
          title="该流水线当前已有正在运行或排队中的实例，请确认是否需要并发触发新一次部署。"
        />

        <el-alert
          v-if="isProdPipeline"
          type="error"
          show-icon
          :closable="false"
          class="mb-3"
          title="高危提示：当前目标为生产/正式环境流水线，触发后将直接影响线上服务，请仔细核对代码分支与 Tag。"
        />

        <el-form label-position="top">
          <template v-if="triggerSources.length > 0">
            <div class="text-xs font-semibold text-slate-600 mb-2">代码源分支 / Tag 配置</div>
            <div v-for="(src, idx) in triggerSources" :key="idx" class="source-box">
              <div class="text-xs font-medium text-slate-700 truncate mb-2" :title="src.source.repo || undefined">
                {{ src.source.name }}
                <span class="font-mono-code text-slate-400 ml-1">{{ src.source.repo }}</span>
              </div>
              <div class="flex items-center gap-2">
                <el-select v-model="src.mode" size="small" style="width: 100px">
                  <el-option label="分支" value="branch" />
                  <el-option label="Tag" value="tag" />
                </el-select>
                <el-select
                  v-if="src.mode === 'branch'"
                  v-model="src.branch"
                  size="small"
                  class="flex-1 min-w-0"
                  filterable
                  :loading="src.loading"
                  :disabled="src.loading || !!src.error"
                  :placeholder="src.loading ? '正在读取云效分支…' : '搜索并选择分支'"
                  no-match-text="没有匹配的分支"
                >
                  <el-option v-for="name in src.branches" :key="name" :label="name" :value="name" />
                </el-select>
                <el-input
                  v-else
                  v-model="src.tag"
                  size="small"
                  class="font-mono-code"
                  placeholder="必填，例如：v1.0.0"
                />
              </div>
              <div v-if="src.mode === 'branch' && src.error" class="mt-1.5 text-xs text-red-600 flex items-center gap-1" role="alert">
                <span>{{ src.error }}</span>
                <el-button link size="small" type="primary" @click="loadSourceBranches(src)">重试</el-button>
              </div>
              <div v-else-if="src.mode === 'tag' && !src.tag.trim()" class="mt-1.5 text-xs text-amber-700">
                请填写具体 Tag 名称（不可留空）
              </div>
            </div>
          </template>
          <el-alert
            v-else-if="triggerDetailError"
            type="error"
            show-icon
            :closable="false"
            class="mb-3"
          >
            <template #title>
              <span class="text-xs">
                流水线代码源读取失败，请检查云效 PAT 权限后重试。
                <el-button link type="primary" size="small" @click="triggerTarget && openTriggerDialog(triggerTarget)">重新加载</el-button>
              </span>
            </template>
          </el-alert>
          <div v-else-if="!loadingTriggerDetail" class="text-xs text-slate-500 mb-3">
            将按流水线在云效中配置的默认代码源与分支运行。
          </div>

          <div class="mt-4 mb-2 flex items-center justify-between">
            <span class="text-xs font-semibold text-slate-600">运行环境变量（可选）</span>
            <el-button link type="primary" size="small" :icon="Plus" @click="addEnvRow">添加变量</el-button>
          </div>
          <div v-if="triggerEnvs.length > 0" class="flex flex-col gap-2 mb-3">
            <div v-for="(envRow, idx) in triggerEnvs" :key="idx" class="flex items-center gap-2">
              <el-input v-model="envRow.key" size="small" placeholder="KEY" class="font-mono-code" style="width: 40%" />
              <el-input v-model="envRow.value" size="small" placeholder="VALUE" class="font-mono-code" />
              <el-button link type="danger" :icon="Delete" @click="removeEnvRow(idx)" />
            </div>
          </div>

          <el-form-item label="本次发布备注（可选）" class="mt-3 mb-0">
            <el-input
              v-model="triggerComment"
              placeholder="例如：2026-12 Sprint-2 需求发版 / 紧急修复"
              maxlength="200"
              show-word-limit
            />
          </el-form-item>

          <div v-if="isProdPipeline" class="prod-confirm-box mt-3">
            <el-checkbox v-model="prodTriggerConfirmed">
              我已核对目标分支/Tag，确认触发生产流水线「{{ triggerTarget?.name }}」
            </el-checkbox>
          </div>
        </el-form>
      </div>

      <template #footer>
        <el-button @click="triggerDialogVisible = false">取消</el-button>
        <el-tooltip
          :disabled="!triggerDisabledReason"
          :content="triggerDisabledReason"
          placement="top"
        >
          <span class="inline-block">
            <el-button
              :type="isProdPipeline ? 'danger' : 'primary'"
              :icon="VideoPlay"
              :loading="triggering"
              :disabled="!canConfirmTrigger"
              @click="handleConfirmTrigger"
            >
              {{ isProdPipeline ? '确认触发生产部署' : '确认触发部署' }}
            </el-button>
          </span>
        </el-tooltip>
      </template>
    </AppDrawer>

    <!-- Run History & Live Stages/Logs Drawer -->
    <AppDrawer
      v-model="runsDrawerVisible"
      size="lg"
      :title="activePipeline ? `流水线运行记录 · ${activePipeline.name}` : '流水线运行记录'"
    >
      <template v-if="activePipeline">
        <div class="drawer-head-bar">
          <div class="flex items-center gap-2">
            <span class="font-mono-code text-xs text-slate-500">Pipeline #{{ activePipeline.id }}</span>
            <el-tag v-if="isSelectedRunActive && autoPollEnabled" size="small" type="primary" effect="light">
              实时刷新中 (4s)
            </el-tag>
          </div>
          <div class="flex items-center gap-2">
            <el-button
              v-if="canTriggerDeploy"
              type="primary"
              size="small"
              :icon="VideoPlay"
              @click="openTriggerDialog(activePipeline)"
            >
              再次部署
            </el-button>
            <el-button size="small" :icon="Refresh" :loading="loadingRuns" @click="loadRuns(false)">刷新</el-button>
            <a
              :href="runDetail?.webUrl || activePipeline.webUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="el-button el-button--small is-plain"
              style="text-decoration: none"
            >
              <el-icon class="mr-1"><Link /></el-icon>
              在云效查看
            </a>
          </div>
        </div>

        <!-- History Table (Collapsible) -->
        <div class="mt-3">
          <div class="history-section-head">
            <div class="flex items-center gap-2 min-w-0 flex-wrap">
              <span class="text-xs font-semibold text-slate-600">
                最近 15 次运行实例
              </span>
              <template v-if="!historyExpanded && activeRunSummary">
                <span class="font-mono-code text-xs font-semibold text-slate-700">
                  #{{ activeRunSummary.pipelineRunId }}
                </span>
                <span
                  class="status-pill"
                  :style="{
                    color: statusMeta(activeRunSummary.status).color,
                    background: statusMeta(activeRunSummary.status).bg,
                    borderColor: statusMeta(activeRunSummary.status).border
                  }"
                >
                  <span
                    class="status-dot"
                    :class="{ 'is-pulse': statusMeta(activeRunSummary.status).pulse }"
                    :style="{ background: statusMeta(activeRunSummary.status).dot }"
                  />
                  {{ statusMeta(activeRunSummary.status).label }}
                </span>
                <span class="font-mono-code text-xs text-slate-400">
                  {{ formatTs(activeRunSummary.startTime) }} · {{ formatDuration(activeRunSummary.startTime, activeRunSummary.endTime) }}
                </span>
              </template>
              <span v-else-if="historyExpanded" class="text-[11.5px] text-slate-400">
                点击行切换阶段拓扑与日志
              </span>
            </div>
            <button
              type="button"
              class="history-toggle-btn"
              @click="historyExpanded = !historyExpanded"
            >
              <el-icon :size="12">
                <ArrowUp v-if="historyExpanded" />
                <ArrowDown v-else />
              </el-icon>
              <span>{{ historyExpanded ? '收起历史' : `展开历史 (${runs.length})` }}</span>
            </button>
          </div>
          <el-table
            v-if="historyExpanded"
            v-loading="loadingRuns"
            :data="runs"
            size="small"
            max-height="210"
            highlight-current-row
            :row-class-name="runRowClassName"
            empty-text="暂无运行记录"
            @row-click="selectRun"
          >
            <el-table-column label="实例" width="95">
              <template #default="{ row }">
                <span class="font-mono-code font-semibold">#{{ row.pipelineRunId }}</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="120">
              <template #default="{ row }">
                <span
                  class="status-pill"
                  :style="{
                    color: statusMeta(row.status).color,
                    background: statusMeta(row.status).bg,
                    borderColor: statusMeta(row.status).border
                  }"
                >
                  <span
                    class="status-dot"
                    :class="{ 'is-pulse': statusMeta(row.status).pulse }"
                    :style="{ background: statusMeta(row.status).dot }"
                  />
                  {{ statusMeta(row.status).label }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="触发方式" width="115">
              <template #default="{ row }">
                <span class="text-xs text-slate-600">{{ triggerModeLabel(row.triggerMode) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="操作执行人" min-width="125" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.creatorName || '—' }}
              </template>
            </el-table-column>
            <el-table-column label="开始时间" width="135">
              <template #default="{ row }">
                <span class="font-mono-code text-xs text-slate-500">{{ formatTs(row.startTime) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="耗时" width="95">
              <template #default="{ row }">
                <span class="font-mono-code text-xs text-slate-600">
                  {{ formatDuration(row.startTime, row.endTime) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="110">
              <template #default="{ row }">
                <div class="asset-action-group">
                  <el-button
                    v-if="canTriggerDeploy && (row.status === 'RUNNING' || row.status === 'WAITING')"
                    link
                    type="danger"
                    size="small"
                    :icon="VideoPause"
                    :loading="stoppingRunId === row.pipelineRunId"
                    @click.stop="handleStopRun(row.pipelineRunId)"
                  >
                    终止
                  </el-button>
                  <el-button link type="primary" size="small" @click.stop="selectRun(row)">详情</el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <!-- Stage & Job Flow -->
        <div v-loading="loadingRunDetail" class="mt-4">
          <div class="flex items-center justify-between mb-2">
            <div class="text-xs font-semibold text-slate-600">
              阶段执行拓扑
              <span v-if="runDetail" class="font-mono-code font-normal text-slate-400 ml-1">
                (#{{ runDetail.pipelineRunId }})
              </span>
              <span v-if="runDetail" class="font-normal text-slate-500 ml-3">
                执行人：{{ runDetail.creatorName || '—' }}
              </span>
            </div>
            <span class="text-xs text-slate-400">点击任意任务卡片可查看实时步骤日志</span>
          </div>

          <div v-if="runDetail?.sources && runDetail.sources.length > 0" class="run-sources-bar">
            <span
              v-for="src in runDetail.sources"
              :key="src.sign || src.name"
              class="run-source-pill"
              :title="src.repo || src.name"
            >
              <span class="run-source-name">{{ src.name }}</span>
              <span v-if="formatSourceRef(src)" class="run-source-ref font-mono-code">
                {{ formatSourceRef(src) }}
              </span>
            </span>
          </div>

          <el-empty
            v-if="!loadingRunDetail && (!runDetail || runDetail.stages.length === 0)"
            description="暂无阶段详情"
            :image-size="60"
          />

          <div v-else-if="runDetail" class="stages-track">
            <template v-for="(stage, stageIdx) in runDetail.stages" :key="stage.index">
              <div class="stage-col" :class="stageToneClass(stage.status)">
                <div class="stage-head">
                  <span class="truncate font-semibold text-xs text-slate-700" :title="stage.name">
                    {{ stage.name }}
                  </span>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <span v-if="stage.startTime" class="stage-duration font-mono-code">
                      {{ formatDuration(stage.startTime, stage.endTime) }}
                    </span>
                    <span
                      class="status-dot"
                      :class="{ 'is-pulse': statusMeta(stage.status).pulse }"
                      :style="{ background: statusMeta(stage.status).dot }"
                    />
                  </div>
                </div>

                <div class="stage-jobs">
                  <button
                    v-for="job in stage.jobs"
                    :key="job.id"
                    type="button"
                    class="job-card"
                    :class="[
                      stageToneClass(job.status),
                      { 'is-selected': activeJob?.id === job.id }
                    ]"
                    @click="openJobLog(job)"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-xs font-medium text-slate-800 truncate" :title="job.name">
                        {{ job.name }}
                      </span>
                      <span
                        class="status-dot shrink-0"
                        :class="{ 'is-pulse': statusMeta(job.status).pulse }"
                        :style="{ background: statusMeta(job.status).dot }"
                      />
                    </div>
                    <div class="mt-1.5 flex items-center justify-between text-[11px] text-slate-400">
                      <span>{{ statusMeta(job.status).label }}</span>
                      <span class="font-mono-code">{{ formatDuration(job.startTime, job.endTime) }}</span>
                    </div>
                  </button>
                </div>
              </div>

              <div
                v-if="stageIdx < runDetail.stages.length - 1"
                class="stage-connector"
                :class="stageToneClass(stage.status)"
                aria-hidden="true"
              >
                <span class="stage-connector-line" />
                <span class="stage-connector-arrow" />
              </div>
            </template>
          </div>
        </div>

        <!-- Inline Terminal Log Console -->
        <div v-if="activeJob" class="log-panel mt-4">
          <div class="log-panel-head">
            <div class="flex items-center gap-2 min-w-0">
              <el-icon><Document /></el-icon>
              <span class="font-medium text-xs truncate">任务日志 · {{ activeJob.name }}</span>
              <span class="font-mono-code text-[11px] text-slate-400">Job #{{ activeJob.id }}</span>
              <span
                v-if="jobLog?.vmDeploy?.deployOrderId"
                class="font-mono-code text-[11px] text-sky-300"
              >
                · 部署单 #{{ jobLog.vmDeploy.deployOrderId }}
              </span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0 flex-wrap">
              <div class="log-search-box">
                <el-icon :size="12" class="log-search-icon"><Search /></el-icon>
                <input
                  v-model="logSearchQuery"
                  type="text"
                  class="log-search-input"
                  placeholder="搜索日志..."
                  aria-label="搜索任务日志"
                />
                <span v-if="logSearchQuery.trim()" class="log-search-count font-mono-code">
                  {{ renderedLog.matchCount }}
                </span>
                <button
                  v-if="logSearchQuery"
                  type="button"
                  class="log-search-clear"
                  title="清除搜索"
                  @click="logSearchQuery = ''"
                >
                  ×
                </button>
              </div>
              <button
                type="button"
                class="log-head-btn"
                :class="{ 'is-active': logFollowEnabled }"
                :aria-pressed="logFollowEnabled"
                title="自动滚动到底部并随运行刷新追尾"
                @click="toggleLogFollow"
              >
                <el-icon :size="12"><Bottom /></el-icon>
                <span>{{ logFollowEnabled ? '追尾中' : '追尾' }}</span>
              </button>
              <button
                type="button"
                class="log-head-btn"
                :class="{ 'is-active': logWrapEnabled }"
                :aria-pressed="logWrapEnabled"
                @click="logWrapEnabled = !logWrapEnabled"
              >
                {{ logWrapEnabled ? '已折行' : '折行' }}
              </button>
              <button
                type="button"
                class="log-head-btn"
                :disabled="!jobLog?.logs"
                @click="copyLogs"
              >
                <el-icon :size="12"><CopyDocument /></el-icon>
                <span>复制</span>
              </button>
              <button
                type="button"
                class="log-head-btn"
                :disabled="!jobLog?.logs"
                title="下载为 .log 文件"
                @click="downloadLogs"
              >
                <el-icon :size="12"><Download /></el-icon>
                <span>下载</span>
              </button>
              <button
                type="button"
                class="log-head-btn"
                title="全屏查看终端日志"
                @click="logFullscreenVisible = true"
              >
                <el-icon :size="12"><FullScreen /></el-icon>
              </button>
              <button
                type="button"
                class="log-head-btn"
                :disabled="loadingJobLog"
                @click="refreshActiveJobLog(false)"
              >
                <el-icon :size="12" :class="{ 'is-loading': loadingJobLog }"><Refresh /></el-icon>
                <span>刷新</span>
              </button>
              <a
                v-if="runDetail?.webUrl"
                :href="runDetail.webUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="log-ext-link"
              >
                云效完整日志
              </a>
            </div>
          </div>

          <!-- Build Steps Switcher -->
          <div v-if="jobLog?.steps && jobLog.steps.length > 0" class="log-steps-bar">
            <button
              v-for="st in jobLog.steps"
              :key="`${st.buildId ?? ''}-${st.stepIndex}`"
              type="button"
              class="step-chip"
              :class="{
                'is-active':
                  selectedStepIndex === st.stepIndex &&
                  (st.buildId == null || selectedBuildId == null || selectedBuildId === st.buildId)
              }"
              @click="switchLogStep(st.stepIndex, st.buildId)"
            >
              <span class="step-dot" :style="{ background: stepStatusDotColor(st.status) }" />
              <span>{{ st.name }}</span>
            </button>
          </div>

          <!-- VM Deploy Machines Switcher -->
          <div
            v-if="jobLog?.logType === 'vm_deploy' && jobLog.vmDeploy"
            class="log-steps-bar log-vm-bar"
          >
            <span class="vm-meta-badge">
              主机部署 · {{ statusMeta(jobLog.vmDeploy.status).label }}
              <template v-if="jobLog.vmDeploy.totalBatch">
                · 批次 {{ jobLog.vmDeploy.currentBatch ?? 1 }}/{{ jobLog.vmDeploy.totalBatch }}
              </template>
            </span>
            <button
              v-for="machine in jobLog.vmDeploy.machines"
              :key="machine.machineSn"
              type="button"
              class="step-chip"
              :class="{ 'is-active': activeMachineSn === machine.machineSn }"
              :title="`${machine.hostName || machine.machineSn}${machine.ip ? ` (${machine.ip})` : ''} · ${machine.status}`"
              @click="switchDeployMachine(machine.machineSn)"
            >
              <span class="step-dot" :style="{ background: stepStatusDotColor(machine.status) }" />
              <span>{{ machine.hostName || machine.ip || machine.machineSn }}</span>
              <span v-if="machine.hostName && machine.ip" class="step-chip-sub">{{ machine.ip }}</span>
            </button>
          </div>

          <pre
            ref="logConsoleRef"
            v-loading="loadingJobLog"
            element-loading-background="rgba(15, 23, 42, 0.78)"
            class="log-console"
            :class="{ 'is-wrapped': logWrapEnabled }"
            @scroll="handleLogScroll"
            v-html="renderedLog.html"
          />

          <div
            v-if="(jobLog?.more && jobLog.last !== null && jobLog.last >= 0) || jobLog?.vmDeploy?.deployLogPath"
            class="log-panel-foot"
          >
            <span v-if="jobLog?.vmDeploy?.deployLogPath" class="font-mono-code text-[11px] text-slate-400 truncate">
              宿主机日志：{{ jobLog.vmDeploy.deployLogPath }}
            </span>
            <span v-else class="text-[11px] text-slate-400">当前仅展示部分日志，可继续加载后续输出</span>
            <button
              v-if="jobLog?.more && jobLog.last !== null && jobLog.last >= 0"
              type="button"
              class="log-load-more-btn"
              :disabled="loadingMoreLog"
              @click="loadMoreLogs"
            >
              {{ loadingMoreLog ? '加载中...' : '加载更多日志' }}
            </button>
          </div>
        </div>
      </template>
    </AppDrawer>

    <!-- Fullscreen Dark Log Modal -->
    <el-dialog
      v-model="logFullscreenVisible"
      fullscreen
      append-to-body
      :show-close="true"
      class="log-fullscreen-dialog"
      modal-class="pm-overlay-backdrop"
      :title="`终端日志 · ${activePipeline?.name || ''} #${selectedRunId} · ${activeJob?.name || ''}`"
    >
      <div class="log-fullscreen-shell">
        <div class="log-panel-head">
          <div class="flex items-center gap-2 min-w-0">
            <el-icon><Document /></el-icon>
            <span class="font-medium text-xs truncate">{{ activeJob?.name || '任务日志' }}</span>
            <span v-if="activeJob" class="font-mono-code text-[11px] text-slate-400">
              Job #{{ activeJob.id }}
            </span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0 flex-wrap">
            <div class="log-search-box">
              <el-icon :size="12" class="log-search-icon"><Search /></el-icon>
              <input
                v-model="logSearchQuery"
                type="text"
                class="log-search-input"
                placeholder="搜索日志..."
                aria-label="全屏搜索任务日志"
              />
              <span v-if="logSearchQuery.trim()" class="log-search-count font-mono-code">
                {{ renderedLog.matchCount }}
              </span>
              <button
                v-if="logSearchQuery"
                type="button"
                class="log-search-clear"
                title="清除搜索"
                @click="logSearchQuery = ''"
              >
                ×
              </button>
            </div>
            <button
              type="button"
              class="log-head-btn"
              :class="{ 'is-active': logFollowEnabled }"
              :aria-pressed="logFollowEnabled"
              @click="toggleLogFollow"
            >
              <el-icon :size="12"><Bottom /></el-icon>
              <span>{{ logFollowEnabled ? '追尾中' : '追尾' }}</span>
            </button>
            <button
              type="button"
              class="log-head-btn"
              :class="{ 'is-active': logWrapEnabled }"
              :aria-pressed="logWrapEnabled"
              @click="logWrapEnabled = !logWrapEnabled"
            >
              {{ logWrapEnabled ? '已折行' : '折行' }}
            </button>
            <button
              type="button"
              class="log-head-btn"
              :disabled="!jobLog?.logs"
              @click="copyLogs"
            >
              <el-icon :size="12"><CopyDocument /></el-icon>
              <span>复制</span>
            </button>
            <button
              type="button"
              class="log-head-btn"
              :disabled="!jobLog?.logs"
              @click="downloadLogs"
            >
              <el-icon :size="12"><Download /></el-icon>
              <span>下载 .log</span>
            </button>
            <button
              type="button"
              class="log-head-btn"
              :disabled="loadingJobLog"
              @click="refreshActiveJobLog(false)"
            >
              <el-icon :size="12" :class="{ 'is-loading': loadingJobLog }"><Refresh /></el-icon>
              <span>刷新</span>
            </button>
          </div>
        </div>
        <pre
          ref="fullscreenLogConsoleRef"
          v-loading="loadingJobLog"
          element-loading-background="rgba(15, 23, 42, 0.78)"
          class="log-console log-console-full"
          :class="{ 'is-wrapped': logWrapEnabled }"
          @scroll="handleLogScroll"
          v-html="renderedLog.html"
        />
      </div>
    </el-dialog>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :existing-binding="auth.user?.yunxiaoBinding"
      :enterprise-config="enterpriseConfig"
      @saved="handleBoundSaved"
    />
  </div>
</template>

<style scoped>
.yunxiao-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.page-header {
  padding: 16px 24px 13px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-card);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.page-sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.workspace-split {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.group-rail {
  width: 264px;
  flex-shrink: 0;
  background: var(--surface-card);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.rail-search-wrap {
  padding: 12px 12px 8px;
}

.rail-search-box {
  position: relative;
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  background: oklch(0.962 0.006 250);
  border: 1px solid transparent;
  transition:
    background-color 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo);
}

.rail-search-box:focus-within {
  background: #ffffff;
  border-color: oklch(0.7 0.14 258);
  box-shadow: 0 0 0 3px oklch(0.6 0.2 258 / 0.1);
}

.rail-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
  margin-right: 7px;
}

.rail-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  color: var(--text-primary);
  font-family: inherit;
}

.rail-search-input::placeholder {
  color: var(--text-muted);
}

.rail-search-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}

.rail-search-clear:hover {
  color: var(--text-primary);
}

.rail-section-quick {
  padding: 2px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-section-head {
  padding: 8px 14px 6px;
  border-top: 1px solid oklch(0.945 0.006 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.rail-section-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.rail-section-count {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.rail-icon-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.rail-icon-btn:hover {
  background: oklch(0.94 0.01 250);
  color: var(--text-primary);
}

.is-spin {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.rail-tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-row {
  position: relative;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.rail-row:hover {
  background: oklch(0.965 0.008 250);
  color: var(--text-primary);
}

.rail-row.is-active {
  background: oklch(0.955 0.025 256);
  color: var(--brand-primary);
  font-weight: 600;
}

.rail-row.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--brand-primary);
}

.rail-overview-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: oklch(0.945 0.012 250);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.rail-row.is-active .rail-overview-icon {
  background: var(--brand-primary);
  color: #ffffff;
}

.group-avatar {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.rail-sub-icon {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rail-row.is-active .rail-sub-icon {
  color: var(--brand-primary);
}

.rail-row-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rail-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: oklch(0.95 0.008 250);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.rail-row.is-active .rail-badge {
  background: #ffffff;
  color: var(--brand-primary);
}

.rail-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

.group-err-box {
  margin: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #92400e;
  font-size: 12px;
  line-height: 1.5;
}

.content-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 16px 22px 18px;
  display: flex;
  flex-direction: column;
}

.toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.group-badge-btn {
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.98 0.005 250);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 120ms, color 120ms, background-color 120ms;
}

.group-badge-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.group-badge-btn:disabled {
  cursor: default;
}

.pipeline-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--brand-primary);
  cursor: pointer;
  text-align: left;
}

.pipeline-name-btn:hover {
  text-decoration: underline;
}

.deploy-action-group {
  gap: 8px;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}

.status-dot.is-pulse {
  animation: pulse-dot 1.4s ease-in-out infinite;
}

@keyframes pulse-dot {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(1.25);
  }
}

.pagination-row {
  display: flex;
  justify-content: flex-end;
  padding-top: 12px;
}

.source-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
  margin-bottom: 10px;
}

.drawer-head-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}

.history-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.history-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo);
}

.history-toggle-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.run-sources-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.run-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  background: oklch(0.975 0.008 250);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.run-source-name {
  font-weight: 500;
  color: var(--text-primary);
}

.run-source-ref {
  padding: 0 5px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11px;
}

.stages-track {
  display: flex;
  align-items: stretch;
  gap: 0;
  overflow-x: auto;
  padding-bottom: 6px;
}

.stage-col {
  width: 212px;
  flex-shrink: 0;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
  border-top-width: 2.5px;
  border-radius: 10px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.stage-col.is-success {
  border-top-color: #22c55e;
}

.stage-col.is-running {
  border-top-color: #3b82f6;
}

.stage-col.is-fail {
  border-top-color: #ef4444;
}

.stage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.stage-duration {
  font-size: 10.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.stage-connector {
  width: 24px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  color: oklch(0.84 0.012 250);
}

.stage-connector.is-success {
  color: #4ade80;
}

.stage-connector.is-running {
  color: #60a5fa;
}

.stage-connector.is-fail {
  color: #f87171;
}

.stage-connector-line {
  width: 14px;
  height: 2px;
  background: currentColor;
  border-radius: 999px;
}

.stage-connector.is-running .stage-connector-line {
  animation: pulse-dot 1.4s ease-in-out infinite;
}

.stage-connector-arrow {
  width: 0;
  height: 0;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  margin-left: -1px;
}

.stage-jobs {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.job-card {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  border-left-width: 3px;
  background: #ffffff;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    box-shadow 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo);
}

.job-card.is-success {
  border-left-color: #22c55e;
}

.job-card.is-running {
  border-left-color: #3b82f6;
}

.job-card.is-fail {
  border-left-color: #ef4444;
  background: #fff9f9;
}

.job-card:hover {
  border-color: var(--brand-primary);
}

.job-card.is-selected {
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 2px oklch(0.6 0.2 250 / 0.16);
  background: #f8fbff;
}

.log-panel {
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #1e293b;
  background: #0f172a;
  color: #e2e8f0;
}

.log-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  background: #1e293b;
  border-bottom: 1px solid #334155;
  flex-wrap: wrap;
}

.log-search-box {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid #334155;
  background: #0f172a;
  color: #cbd5e1;
  transition: border-color 120ms var(--ease-out-expo);
}

.log-search-box:focus-within {
  border-color: #3b82f6;
}

.log-search-icon {
  color: #64748b;
  flex-shrink: 0;
}

.log-search-input {
  width: 108px;
  border: none;
  outline: none;
  background: transparent;
  color: #e2e8f0;
  font-size: 11.5px;
  font-family: inherit;
}

.log-search-input::placeholder {
  color: #64748b;
}

.log-search-count {
  font-size: 10.5px;
  color: #fde047;
  padding: 0 3px;
}

.log-search-clear {
  border: none;
  background: transparent;
  color: #94a3b8;
  font-size: 13px;
  line-height: 1;
  padding: 0 1px;
  cursor: pointer;
}

.log-search-clear:hover {
  color: #ffffff;
}

.log-steps-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  background: #131c31;
  border-bottom: 1px solid #1e293b;
  overflow-x: auto;
}

.step-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #334155;
  background: #1e293b;
  color: #cbd5e1;
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}

.step-chip:hover {
  border-color: #475569;
  color: #f8fafc;
}

.step-chip.is-active {
  background: #2563eb;
  border-color: #3b82f6;
  color: #ffffff;
}

.step-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.step-chip-sub {
  font-family: var(--font-mono);
  font-size: 10.5px;
  opacity: 0.78;
}

.log-vm-bar {
  flex-wrap: wrap;
}

.vm-meta-badge {
  font-size: 11px;
  color: #94a3b8;
  padding: 2px 8px;
  border-radius: 999px;
  background: #0f172a;
  border: 1px solid #334155;
  white-space: nowrap;
}

.log-panel-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  background: #131c31;
  border-top: 1px solid #1e293b;
}

.prod-confirm-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
}

.prod-confirm-box :deep(.el-checkbox__label) {
  color: #991b1b;
  font-size: 12.5px;
  font-weight: 500;
  white-space: normal;
  line-height: 1.45;
}

.log-head-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid #334155;
  background: #0f172a;
  color: #cbd5e1;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.log-head-btn:hover:not(:disabled) {
  background: #334155;
  border-color: #475569;
  color: #ffffff;
}

.log-head-btn.is-active {
  background: #1d4ed8;
  border-color: #3b82f6;
  color: #ffffff;
}

.log-head-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.log-ext-link {
  margin-left: 4px;
  font-size: 12px;
  color: #7dd3fc;
  text-decoration: none;
}

.log-ext-link:hover {
  color: #bae6fd;
  text-decoration: underline;
}

.log-load-more-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid #3b82f6;
  background: rgba(37, 99, 235, 0.22);
  color: #bfdbfe;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.log-load-more-btn:hover:not(:disabled) {
  background: #2563eb;
  color: #ffffff;
}

.log-load-more-btn:disabled {
  opacity: 0.5;
  cursor: wait;
}

.log-console {
  margin: 0;
  padding: 12px 14px;
  max-height: 340px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
  color: #e2e8f0;
}

.log-console.is-wrapped {
  white-space: pre-wrap;
  word-break: break-word;
}

.log-console :deep(.log-match) {
  background: #eab308;
  color: #0f172a;
  border-radius: 2px;
  padding: 0 1px;
}

.log-fullscreen-shell {
  height: calc(100vh - 86px);
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #1e293b;
  background: #0f172a;
}

.log-console-full {
  flex: 1;
  max-height: none;
  min-height: 0;
}

:deep(.is-active-run-row td) {
  background: #eff6ff !important;
}
</style>

<style>
.log-fullscreen-dialog {
  background: #0b1220 !important;
}

.log-fullscreen-dialog .el-dialog__header {
  padding: 14px 20px 10px;
  border-bottom: 1px solid #1e293b;
  margin-right: 0;
}

.log-fullscreen-dialog .el-dialog__title {
  color: #f1f5f9;
  font-size: 14px;
  font-weight: 600;
}

.log-fullscreen-dialog .el-dialog__headerbtn .el-dialog__close {
  color: #94a3b8;
}

.log-fullscreen-dialog .el-dialog__headerbtn:hover .el-dialog__close {
  color: #ffffff;
}

.log-fullscreen-dialog .el-dialog__body {
  padding: 14px 20px 18px;
}
</style>
