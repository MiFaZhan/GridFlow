<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Refresh, Search } from '@element-plus/icons-vue'
import dayjs from 'dayjs'
import {
  LOGIN_FAIL_REASON_LABELS,
  LOGIN_TYPE_LABELS,
  OPERATION_LOG_MODULES,
  type LoginLogDTO,
  type LoginLogSummaryDTO,
  type LoginType,
  type LogPagination,
  type OperationLogDTO
} from '@proj-manager/shared'
import { systemLogApi } from '@/api'
import { useWorkspaceStore } from '@/stores/workspace'
import AppDrawer from '@/components/common/AppDrawer.vue'

type TabKey = 'login' | 'operation'

const route = useRoute()
const router = useRouter()
const ws = useWorkspaceStore()

const activeTab = ref<TabKey>(route.query.tab === 'operation' ? 'operation' : 'login')

const summary = ref<LoginLogSummaryDTO | null>(null)

const emptyPagination = (): LogPagination => ({ page: 1, pageSize: 20, total: 0, totalPages: 1 })

/* ---------------- 登录记录 ---------------- */
const loginFilters = reactive({
  userId: null as number | null,
  loginType: null as LoginType | null,
  success: null as boolean | null,
  range: null as [string, string] | null,
  keyword: ''
})
const loginRows = ref<LoginLogDTO[]>([])
const loginPage = ref<LogPagination>(emptyPagination())
const loginLoading = ref(false)
let loginReq = 0

async function loadLogin(page = loginPage.value.page) {
  const req = ++loginReq
  loginLoading.value = true
  try {
    const res = await systemLogApi.loginLogs({
      page,
      pageSize: loginPage.value.pageSize,
      userId: loginFilters.userId,
      loginType: loginFilters.loginType,
      success: loginFilters.success,
      start: loginFilters.range?.[0],
      end: loginFilters.range?.[1],
      keyword: loginFilters.keyword
    })
    if (req !== loginReq) return
    loginRows.value = res.items
    loginPage.value = res.pagination
  } finally {
    if (req === loginReq) loginLoading.value = false
  }
}

/* ---------------- 操作记录 ---------------- */
const opFilters = reactive({
  userId: (Number(route.query.userId) || null) as number | null,
  module: null as string | null,
  success: null as boolean | null,
  range: null as [string, string] | null,
  keyword: ''
})
const opRows = ref<OperationLogDTO[]>([])
const opPage = ref<LogPagination>(emptyPagination())
const opLoading = ref(false)
let opReq = 0

async function loadOperation(page = opPage.value.page) {
  const req = ++opReq
  opLoading.value = true
  try {
    const res = await systemLogApi.operationLogs({
      page,
      pageSize: opPage.value.pageSize,
      userId: opFilters.userId,
      module: opFilters.module,
      success: opFilters.success,
      start: opFilters.range?.[0],
      end: opFilters.range?.[1],
      keyword: opFilters.keyword
    })
    if (req !== opReq) return
    opRows.value = res.items
    opPage.value = res.pagination
  } finally {
    if (req === opReq) opLoading.value = false
  }
}

/* ---------------- 联动 ---------------- */
let keywordTimer: number | undefined
function debounce(fn: () => void) {
  window.clearTimeout(keywordTimer)
  keywordTimer = window.setTimeout(fn, 300)
}

watch(
  () => [loginFilters.userId, loginFilters.loginType, loginFilters.success, loginFilters.range],
  () => loadLogin(1)
)
watch(
  () => loginFilters.keyword,
  () => debounce(() => loadLogin(1))
)
watch(
  () => [opFilters.userId, opFilters.module, opFilters.success, opFilters.range],
  () => loadOperation(1)
)
watch(
  () => opFilters.keyword,
  () => debounce(() => loadOperation(1))
)

watch(activeTab, (tab) => {
  router.replace({ query: { ...route.query, tab } })
})

const hasLoginFilters = computed(
  () =>
    loginFilters.userId !== null ||
    loginFilters.loginType !== null ||
    loginFilters.success !== null ||
    Boolean(loginFilters.range) ||
    Boolean(loginFilters.keyword.trim())
)

const hasOpFilters = computed(
  () =>
    opFilters.userId !== null ||
    Boolean(opFilters.module) ||
    opFilters.success !== null ||
    Boolean(opFilters.range) ||
    Boolean(opFilters.keyword.trim())
)

function resetLoginFilters() {
  loginFilters.userId = null
  loginFilters.loginType = null
  loginFilters.success = null
  loginFilters.range = null
  loginFilters.keyword = ''
}

function resetOpFilters() {
  opFilters.userId = null
  opFilters.module = ''
  opFilters.success = null
  opFilters.range = null
  opFilters.keyword = ''
}

function focusTodayLogins(onlyFailed = false) {
  const today = dayjs().format('YYYY-MM-DD')
  loginFilters.userId = null
  loginFilters.loginType = null
  loginFilters.keyword = ''
  loginFilters.range = [today, today]
  loginFilters.success = onlyFailed ? false : null
  activeTab.value = 'login'
}

function focusTodayOperations() {
  const today = dayjs().format('YYYY-MM-DD')
  opFilters.userId = null
  opFilters.module = ''
  opFilters.success = null
  opFilters.keyword = ''
  opFilters.range = [today, today]
  activeTab.value = 'operation'
}

/** 在登录记录中点成员 → 切到操作记录并只看此人 */
function viewOperationsOf(row: LoginLogDTO) {
  if (!row.userId) return
  opFilters.userId = row.userId
  activeTab.value = 'operation'
}

async function refreshAll() {
  const [s] = await Promise.all([
    systemLogApi.loginSummary(),
    activeTab.value === 'login' ? loadLogin() : loadOperation()
  ])
  summary.value = s
}

onMounted(async () => {
  if (!ws.loaded) void ws.refreshAll()
  summary.value = await systemLogApi.loginSummary().catch(() => null)
  await Promise.all([loadLogin(1), loadOperation(1)])
})

onBeforeUnmount(() => {
  window.clearTimeout(keywordTimer)
})

/* ---------------- 展示 ---------------- */
const userOptions = computed(() =>
  [...ws.users].sort((a, b) => a.realName.localeCompare(b.realName, 'zh-CN'))
)

const loginTypeOptions = [
  { label: '密码登录', value: 'PASSWORD' as LoginType },
  { label: '会话续登', value: 'SESSION_RESUME' as LoginType }
]

const resultOptions = [
  { label: '成功', value: true },
  { label: '失败', value: false }
]

const dateShortcuts = [
  { text: '今天', value: () => [dayjs().toDate(), dayjs().toDate()] },
  { text: '近 7 天', value: () => [dayjs().subtract(6, 'day').toDate(), dayjs().toDate()] },
  { text: '近 30 天', value: () => [dayjs().subtract(29, 'day').toDate(), dayjs().toDate()] }
]

function formatTime(iso: string) {
  const d = dayjs(iso)
  return d.isSame(dayjs(), 'day') ? `今天 ${d.format('HH:mm:ss')}` : d.format('YYYY-MM-DD HH:mm:ss')
}

/** 轻量 UA 解析，只取浏览器与系统名 */
function describeUserAgent(ua: string | null) {
  if (!ua) return '—'
  const browser =
    (/Edg\/(\d+)/.exec(ua) && `Edge ${/Edg\/(\d+)/.exec(ua)![1]}`) ||
    (/DingTalk/i.test(ua) && '钉钉') ||
    (/wxwork/i.test(ua) && '企业微信') ||
    (/MicroMessenger/i.test(ua) && '微信') ||
    (/Chrome\/(\d+)/.exec(ua) && `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`) ||
    (/Firefox\/(\d+)/.exec(ua) && `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}`) ||
    (/Version\/(\d+).*Safari/.exec(ua) && `Safari ${/Version\/(\d+)/.exec(ua)![1]}`) ||
    (/curl|PostmanRuntime|python|node/i.test(ua) && '脚本/接口工具') ||
    '其他浏览器'
  const os =
    (/Windows NT/.test(ua) && 'Windows') ||
    (/iPhone|iPad/.test(ua) && 'iOS') ||
    (/Android/.test(ua) && 'Android') ||
    (/Mac OS X/.test(ua) && 'macOS') ||
    (/Linux/.test(ua) && 'Linux') ||
    ''
  return os ? `${browser} · ${os}` : browser
}

const METHOD_LABEL: Record<string, string> = { POST: '提交', PUT: '保存', PATCH: '修改', DELETE: '删除', GET: '读取' }

/* ---------------- 操作详情抽屉 ---------------- */
const detail = ref<OperationLogDTO | null>(null)
const detailVisible = ref(false)
function openDetail(row: OperationLogDTO) {
  detail.value = row
  detailVisible.value = true
}
const detailSummary = computed(() => {
  const raw = detail.value?.summary
  if (!raw) return ''
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
})
</script>

<template>
  <div class="log-page">
    <header class="log-header">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-baseline gap-2.5 flex-wrap">
            <h1 class="text-lg font-bold m-0 text-slate-900">登录日志</h1>
            <span class="pm-kicker">AUDIT LOGS</span>
          </div>
          <p class="text-xs text-slate-500 mt-1 mb-0">
            查看成员登录情况与在平台内的操作记录<template v-if="summary">，日志保留 {{ summary.retentionDays }} 天</template>
          </p>
        </div>
        <el-button size="small" :icon="Refresh" :loading="loginLoading || opLoading" @click="refreshAll">
          刷新
        </el-button>
      </div>

      <div class="summary-strip" :class="{ 'is-placeholder': !summary }">
        <template v-if="summary">
          <button
            type="button"
            class="sum-chip sum-chip-btn"
            title="点击查看今日登录记录（含密码登录与会话续登）"
            @click="focusTodayLogins(false)"
          >
            <span class="sum-label">今日登录</span>
            <span class="sum-val font-mono-code text-slate-900">{{ summary.todayLoginUsers }}</span>
            <span class="sum-unit">人</span>
          </button>
          <button
            type="button"
            class="sum-chip sum-chip-btn"
            :class="{ 'is-alert': summary.todayFailedLogins > 0 }"
            title="点击筛出今日登录失败记录"
            @click="focusTodayLogins(true)"
          >
            <span class="sum-label">今日登录失败</span>
            <span
              class="sum-val font-mono-code"
              :class="summary.todayFailedLogins > 0 ? 'text-red-600' : 'text-slate-900'"
            >
              {{ summary.todayFailedLogins }}
            </span>
            <span class="sum-unit">次</span>
          </button>
          <div class="sum-chip" title="近 7 天有密码登录、会话续登或业务操作记录的去重成员数">
            <span class="sum-label">近 7 天活跃</span>
            <span class="sum-val font-mono-code text-slate-900">{{ summary.activeUsers7d }}</span>
            <span class="sum-unit">人</span>
          </div>
          <div class="sum-sep" />
          <button
            type="button"
            class="sum-chip sum-chip-btn"
            title="点击切换到今日操作记录"
            @click="focusTodayOperations"
          >
            <span class="sum-label">今日操作</span>
            <span class="sum-val font-mono-code text-slate-900">{{ summary.todayOperations }}</span>
            <span class="sum-unit">次</span>
          </button>
        </template>
        <div v-else class="summary-skeleton">
          <el-skeleton-item v-for="n in 4" :key="n" variant="text" style="width: 96px; height: 18px" />
        </div>
      </div>
    </header>

    <div class="log-body">
      <el-tabs v-model="activeTab" class="log-tabs">
        <!-- 登录记录 -->
        <el-tab-pane label="登录记录" name="login">
          <div class="filter-bar">
            <el-select v-model="loginFilters.userId" size="small" clearable filterable placeholder="全部成员" class="w-36">
              <el-option v-for="u in userOptions" :key="u.id" :label="u.realName" :value="u.id" />
            </el-select>
            <el-select v-model="loginFilters.loginType" size="small" clearable placeholder="登录方式" class="w-28">
              <el-option v-for="t in loginTypeOptions" :key="t.value" :label="t.label" :value="t.value" />
            </el-select>
            <el-select v-model="loginFilters.success" size="small" clearable placeholder="登录结果" class="w-28">
              <el-option v-for="o in resultOptions" :key="String(o.value)" :label="o.label" :value="o.value" />
            </el-select>
            <el-date-picker
              v-model="loginFilters.range"
              type="daterange"
              size="small"
              value-format="YYYY-MM-DD"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              :shortcuts="dateShortcuts"
              class="date-range"
            />
            <el-input
              v-model="loginFilters.keyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="搜索账号 / 姓名 / IP"
              class="w-56"
            />
            <el-button v-if="hasLoginFilters" size="small" link type="primary" @click="resetLoginFilters">
              重置筛选
            </el-button>
          </div>

          <div class="table-card">
            <div v-if="loginLoading && loginRows.length === 0" class="p-6">
              <el-skeleton :rows="8" animated />
            </div>
            <el-table v-else :data="loginRows" size="small" height="100%" :class="{ 'is-dimmed': loginLoading }">
              <template #empty>
                <div class="py-8 text-center">
                  <div class="text-xs text-slate-500">
                    {{ hasLoginFilters ? '当前筛选条件下暂无匹配的登录记录' : '暂无登录记录' }}
                  </div>
                  <el-button v-if="hasLoginFilters" size="small" link type="primary" class="mt-1.5" @click="resetLoginFilters">
                    重置筛选条件
                  </el-button>
                </div>
              </template>
              <el-table-column label="登录时间" width="170">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.createdAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="成员" min-width="170">
                <template #default="{ row }">
                  <button
                    v-if="row.userId"
                    type="button"
                    class="member-link"
                    title="查看此成员的操作记录"
                    @click="viewOperationsOf(row)"
                  >
                    {{ row.realName || row.username }}
                  </button>
                  <span v-else class="text-slate-700">{{ row.username }}</span>
                  <span class="font-mono-code text-xs text-slate-400 ml-1.5">{{ row.username }}</span>
                </template>
              </el-table-column>
              <el-table-column label="方式" width="104">
                <template #default="{ row }">
                  <span
                    class="type-tag"
                    :class="row.loginType === 'SESSION_RESUME' ? 'is-resume' : 'is-password'"
                    :title="row.loginType === 'SESSION_RESUME' ? 'Token 有效期内当日首次访问自动补记' : undefined"
                  >
                    {{ LOGIN_TYPE_LABELS[row.loginType as LoginType] || '密码登录' }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="结果" width="90">
                <template #default="{ row }">
                  <span class="result-tag" :class="row.success ? 'is-ok' : 'is-fail'">
                    {{ row.success ? '成功' : '失败' }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="失败原因" width="120">
                <template #default="{ row }">
                  <span v-if="row.failReason" class="text-xs text-red-700">{{ LOGIN_FAIL_REASON_LABELS[row.failReason as keyof typeof LOGIN_FAIL_REASON_LABELS] }}</span>
                  <span v-else class="text-slate-300">—</span>
                </template>
              </el-table-column>
              <el-table-column label="IP" width="150">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-600">{{ row.ip || '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="浏览器 / 系统" min-width="170">
                <template #default="{ row }">
                  <el-tooltip :content="row.userAgent || ''" :disabled="!row.userAgent" placement="top" :show-after="220">
                    <span class="text-xs text-slate-600 block truncate">{{ describeUserAgent(row.userAgent) }}</span>
                  </el-tooltip>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="pager">
            <span class="text-xs text-slate-500">共 {{ loginPage.total }} 条</span>
            <el-pagination
              :current-page="loginPage.page"
              :page-size="loginPage.pageSize"
              :page-sizes="[20, 50, 100]"
              :total="loginPage.total"
              layout="sizes, prev, pager, next"
              size="small"
              background
              @current-change="(p: number) => loadLogin(p)"
              @size-change="(s: number) => { loginPage.pageSize = s; loadLogin(1) }"
            />
          </div>
        </el-tab-pane>

        <!-- 操作记录 -->
        <el-tab-pane label="操作记录" name="operation">
          <div class="filter-bar">
            <el-select v-model="opFilters.userId" size="small" clearable filterable placeholder="全部成员" class="w-36">
              <el-option v-for="u in userOptions" :key="u.id" :label="u.realName" :value="u.id" />
            </el-select>
            <el-select v-model="opFilters.module" size="small" clearable placeholder="全部模块" class="w-32">
              <el-option v-for="m in OPERATION_LOG_MODULES" :key="m" :label="m" :value="m" />
            </el-select>
            <el-select v-model="opFilters.success" size="small" clearable placeholder="执行结果" class="w-28">
              <el-option v-for="o in resultOptions" :key="String(o.value)" :label="o.label" :value="o.value" />
            </el-select>
            <el-date-picker
              v-model="opFilters.range"
              type="daterange"
              size="small"
              value-format="YYYY-MM-DD"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              :shortcuts="dateShortcuts"
              class="date-range"
            />
            <el-input
              v-model="opFilters.keyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="搜索动作 / 接口 / 对象 ID / IP"
              class="w-60"
            />
            <el-button v-if="hasOpFilters" size="small" link type="primary" @click="resetOpFilters">
              重置筛选
            </el-button>
          </div>

          <div class="table-card">
            <div v-if="opLoading && opRows.length === 0" class="p-6">
              <el-skeleton :rows="8" animated />
            </div>
            <el-table
              v-else
              :data="opRows"
              size="small"
              height="100%"
              :class="{ 'is-dimmed': opLoading }"
              row-class-name="op-row"
              @row-click="openDetail"
            >
              <template #empty>
                <div class="py-8 text-center">
                  <div class="text-xs text-slate-500">
                    {{ hasOpFilters ? '当前筛选条件下暂无匹配的操作记录' : '暂无操作记录' }}
                  </div>
                  <el-button v-if="hasOpFilters" size="small" link type="primary" class="mt-1.5" @click="resetOpFilters">
                    重置筛选条件
                  </el-button>
                </div>
              </template>
              <el-table-column label="操作时间" width="170">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.createdAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作人" width="110" show-overflow-tooltip>
                <template #default="{ row }">{{ row.realName || row.username || '已删除成员' }}</template>
              </el-table-column>
              <el-table-column label="模块" width="96">
                <template #default="{ row }">
                  <span class="module-tag">{{ row.module }}</span>
                </template>
              </el-table-column>
              <el-table-column label="动作" min-width="170" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="text-slate-800">{{ row.action }}</span>
                </template>
              </el-table-column>
              <el-table-column label="对象" width="110" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-500">{{ row.targetId ? `#${row.targetId}` : '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="结果" width="96">
                <template #default="{ row }">
                  <span class="result-tag" :class="row.success ? 'is-ok' : 'is-fail'" :title="`HTTP ${row.statusCode}`">
                    {{ row.success ? '成功' : `失败 ${row.statusCode}` }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="耗时" width="84" align="right">
                <template #default="{ row }">
                  <span
                    class="font-mono-code text-xs"
                    :class="
                      row.durationMs >= 3000
                        ? 'text-red-600 font-semibold'
                        : row.durationMs >= 1000
                          ? 'text-amber-600 font-semibold'
                          : 'text-slate-500'
                    "
                  >
                    {{ row.durationMs }}ms
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="IP" width="140">
                <template #default="{ row }">
                  <span class="font-mono-code text-xs text-slate-600">{{ row.ip || '—' }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="pager">
            <span class="text-xs text-slate-500">共 {{ opPage.total }} 条 · 点击任意行查看请求详情</span>
            <el-pagination
              :current-page="opPage.page"
              :page-size="opPage.pageSize"
              :page-sizes="[20, 50, 100]"
              :total="opPage.total"
              layout="sizes, prev, pager, next"
              size="small"
              background
              @current-change="(p: number) => loadOperation(p)"
              @size-change="(s: number) => { opPage.pageSize = s; loadOperation(1) }"
            />
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <AppDrawer v-model="detailVisible" title="操作详情" size="sm">
      <template v-if="detail">
        <dl class="detail-list">
          <dt>操作时间</dt>
          <dd class="font-mono-code">{{ dayjs(detail.createdAt).format('YYYY-MM-DD HH:mm:ss') }}</dd>
          <dt>操作人</dt>
          <dd>
            {{ detail.realName || '已删除成员' }}
            <span v-if="detail.username" class="font-mono-code text-slate-400 ml-1">{{ detail.username }}</span>
          </dd>
          <dt>动作</dt>
          <dd>{{ detail.module }} / {{ detail.action }}</dd>
          <dt>接口</dt>
          <dd class="font-mono-code">
            <span class="method-tag">{{ detail.method }}</span>
            {{ detail.route }}
            <span class="text-slate-400 ml-1">（{{ METHOD_LABEL[detail.method] || detail.method }}）</span>
          </dd>
          <dt>结果</dt>
          <dd>
            <span class="result-tag" :class="detail.success ? 'is-ok' : 'is-fail'">
              {{ detail.success ? '成功' : '失败' }}
            </span>
            <span class="font-mono-code text-slate-500 ml-2">HTTP {{ detail.statusCode }} · {{ detail.durationMs }}ms</span>
          </dd>
          <dt>来源</dt>
          <dd>
            <span class="font-mono-code">{{ detail.ip || '—' }}</span>
            <span class="text-slate-500 ml-2">{{ describeUserAgent(detail.userAgent) }}</span>
          </dd>
        </dl>
        <div class="detail-section-title">请求内容</div>
        <p class="text-xs text-slate-500 mt-0 mb-2">密码、令牌、密钥等敏感字段已替换为 ***</p>
        <pre v-if="detailSummary" class="summary-pre">{{ detailSummary }}</pre>
        <p v-else class="text-xs text-slate-400">本次请求没有参数</p>
      </template>
    </AppDrawer>
  </div>
</template>

<style scoped>
.log-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.log-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.summary-strip {
  min-height: 28px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.summary-skeleton {
  display: flex;
  align-items: center;
  gap: 16px;
}

.sum-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.sum-chip-btn {
  padding: 2px 8px;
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

.sum-chip-btn.is-alert {
  border-color: var(--status-danger-border);
  background: var(--status-danger-bg);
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

.log-body {
  flex: 1;
  min-height: 0;
  padding: 4px 16px 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.log-tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.log-tabs :deep(.el-tabs__content) {
  flex: 1;
  min-height: 0;
}

.log-tabs :deep(.el-tab-pane) {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

/* 日期选择器根节点不带 scoped 属性，需 :deep；且需高于 Element Plus 自带的宽度与 flex-grow */
.filter-bar :deep(.date-range.el-date-editor) {
  width: 260px;
  flex: none;
}

.table-card {
  flex: 1;
  min-height: 0;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
}

.table-card :deep(.op-row) {
  cursor: pointer;
}

.is-dimmed {
  opacity: 0.58;
  transition: opacity 150ms var(--ease-out-expo);
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.member-link {
  border: 0;
  padding: 0;
  background: transparent;
  font: inherit;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
}

.member-link:hover {
  color: var(--brand-primary);
  text-decoration: underline;
}

.result-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.result-tag.is-ok {
  color: #0f766e;
  background: #f0fdfa;
  border-color: #99f6e4;
}

.result-tag.is-fail {
  color: #b91c1c;
  background: #fef2f2;
  border-color: #fecaca;
}

.type-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.type-tag.is-password {
  color: #1d4ed8;
  background: #eff6ff;
  border-color: #bfdbfe;
}

.type-tag.is-resume {
  color: #475569;
  background: #f8fafc;
  border-color: #cbd5e1;
}

.module-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  background: oklch(0.96 0.01 250);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.method-tag {
  display: inline-block;
  padding: 0 5px;
  margin-right: 4px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11px;
  font-weight: 700;
}

.detail-list {
  display: grid;
  grid-template-columns: 72px 1fr;
  gap: 10px 12px;
  margin: 0 0 20px;
  font-size: 13px;
}

.detail-list dt {
  color: var(--text-muted);
}

.detail-list dd {
  margin: 0;
  color: var(--text-primary);
  word-break: break-all;
}

.detail-section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 4px;
}

.summary-pre {
  margin: 0;
  padding: 12px;
  max-height: 50vh;
  overflow: auto;
  background: oklch(0.975 0.005 250);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
