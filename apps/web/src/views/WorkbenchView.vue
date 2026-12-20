<script setup lang="ts">
import { computed, onMounted, ref, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import {
  ArrowRight,
  Calendar,
  Cellphone,
  ChatDotRound,
  Collection,
  Connection,
  DataAnalysis,
  Document,
  FolderOpened,
  Key,
  Link,
  List,
  Management,
  Monitor,
  Operation,
  Promotion,
  Refresh,
  Setting,
  User
} from '@element-plus/icons-vue'
import {
  resolveDefaultWorkbenchMode,
  type WorkItemDTO,
  type WorkbenchOverviewDTO,
  type WorkbenchViewMode
} from '@proj-manager/shared'
import { workbenchApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useAssetsStore } from '@/stores/assets'
import { useFeedbackStore } from '@/stores/feedback'
import { useWorkspaceStore } from '@/stores/workspace'
import WorkItemDrawer from '@/components/grid/WorkItemDrawer.vue'
import ReportExportModal from '@/components/excel/ReportExportModal.vue'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import WorkbenchTaskCard from '@/components/workbench/WorkbenchTaskCard.vue'
import WorkbenchMemberLoadCard from '@/components/workbench/WorkbenchMemberLoadCard.vue'
import WorkbenchFeedbackCard from '@/components/workbench/WorkbenchFeedbackCard.vue'
import WorkbenchProjectProgressCard from '@/components/workbench/WorkbenchProjectProgressCard.vue'
import WorkbenchRadarCard from '@/components/workbench/WorkbenchRadarCard.vue'
import WorkbenchActivityCard from '@/components/workbench/WorkbenchActivityCard.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()
const assetsStore = useAssetsStore()
const feedbackStore = useFeedbackStore()

const loading = ref(false)
const refreshing = ref(false)
const data = ref<WorkbenchOverviewDTO | null>(null)

const drawerVisible = ref(false)
const activeItem = ref<WorkItemDTO | null>(null)
const exportVisible = ref(false)
const bindDialogVisible = ref(false)

function modeStorageKey() {
  return `pm_workbench_mode:${auth.user?.id ?? 'anon'}`
}

const canUseAdminView = computed(
  () => auth.isAdmin && (data.value?.capabilities.canUseAdminView ?? true)
)

const preferredMode = ref<WorkbenchViewMode>(resolveDefaultWorkbenchMode(auth.user))
const viewMode = computed<WorkbenchViewMode>(() =>
  canUseAdminView.value ? preferredMode.value : 'member'
)

function initViewMode() {
  if (!canUseAdminView.value) {
    preferredMode.value = 'member'
    return
  }
  try {
    const saved = localStorage.getItem(modeStorageKey())
    if (saved === 'admin' || saved === 'member') {
      preferredMode.value = saved
      return
    }
  } catch {
    // ignore storage errors
  }
  preferredMode.value = 'admin'
}

function switchViewMode(mode: WorkbenchViewMode) {
  if (mode === 'admin' && !canUseAdminView.value) return
  preferredMode.value = mode
  try {
    localStorage.setItem(modeStorageKey(), mode)
  } catch {
    // ignore storage errors
  }
}

watch(
  () => [auth.user?.id, canUseAdminView.value],
  () => {
    initViewMode()
  },
  { immediate: true }
)

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

const greeting = computed(() => {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 9) return '早上好'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
})

const todayLabel = computed(() => {
  const now = dayjs()
  return `${now.format('YYYY年M月D日')} · ${WEEKDAYS[now.day()]}`
})

const sprintDaysText = computed(() => {
  const s = data.value?.sprint
  if (!s) return ''
  if (s.status === 'CLOSED') return '已归档'
  if (s.status === 'PLANNED') return `${s.startDate} 启动`
  if (s.daysRemaining < 0) return `已超期 ${Math.abs(s.daysRemaining)} 天`
  if (s.daysRemaining === 0) return '今日截止'
  return `剩余 ${s.daysRemaining} 天`
})

const headlineSummary = computed(() => {
  const d = data.value
  if (!d) return '正在汇总工作台实时态势…'

  const parts: string[] = []
  if (viewMode.value === 'admin') {
    if (d.sprint) {
      parts.push(
        `当前「${d.sprint.name}」${sprintDaysText.value}，整体交付率 ${d.sprint.completionRate}%（${d.sprint.completed + d.sprint.released}/${d.sprint.total}）`
      )
    }
    if (d.workItems && d.workItems.teamStats.riskOpenCount > 0) {
      parts.push(`${d.workItems.teamStats.riskOpenCount} 项延期/P0 待推进`)
    }
    if (d.feedback) {
      const fbTotal = d.feedback.pendingCount + d.feedback.confirmedUnlinkedCount
      if (fbTotal > 0) {
        parts.push(`${d.feedback.pendingCount} 条反馈待确认、${d.feedback.confirmedUnlinkedCount} 条待转排期`)
      }
    }
    if (d.assets && d.assets.totalWarningCount > 0) {
      parts.push(`${d.assets.totalWarningCount} 项资产到期预警`)
    }
    if (parts.length === 0) {
      return '当前迭代、客户反馈与资源台账整体运行平稳，暂无紧迫告警。'
    }
    return `${parts.join(' · ')}。`
  }

  // 研发视角摘要
  if (d.sprint) {
    parts.push(`当前「${d.sprint.name}」${sprintDaysText.value}`)
  }
  if (d.workItems) {
    const my = d.workItems.myStats
    if (my.allOpenTotal > 0) {
      const tags: string[] = []
      if (my.p0Open > 0) tags.push(`${my.p0Open} 项 P0`)
      if (my.bugOpen > 0) tags.push(`${my.bugOpen} 项缺陷`)
      if (my.carriedOverOpen > 0) tags.push(`${my.carriedOverOpen} 项延期`)
      parts.push(
        `你名下有 ${my.allOpenTotal} 项未完成${tags.length ? `（含 ${tags.join('、')}）` : ''}`
      )
    } else {
      parts.push('你名下未完成任务已清空，可前往产品待办池认领')
    }
    if (my.activePendingRelease > 0) {
      parts.push(`${my.activePendingRelease} 项待上线`)
    }
  }
  if (d.devops && !d.devops.bound) {
    parts.push('尚未绑定云效 PAT')
  }
  return parts.length > 0 ? `${parts.join(' · ')}。` : '欢迎回到研发项目管理工作台。'
})

interface KpiCardItem {
  key: string
  label: string
  value: string
  unit?: string
  note: string
  accent: 'brand' | 'success' | 'warning' | 'danger' | 'indigo' | 'slate'
  progress?: {
    primaryPct: number
    secondaryPct?: number
    primaryColor: string
    secondaryColor?: string
  }
  clickable: boolean
  onClick: () => void
}

function mostUrgentAssetPath(): string {
  const alerts = data.value?.assets?.alerts ?? []
  if (alerts.length > 0) return alerts[0].routePath
  if (auth.can('asset:server:view')) return '/assets/servers'
  if (auth.can('asset:domain:view')) return '/assets/domains'
  if (auth.can('asset:miniprogram:view')) return '/assets/miniprograms'
  if (auth.can('asset:service:view')) return '/assets/services'
  return '/assets/cloud-accounts'
}

const kpiCards = computed<KpiCardItem[]>(() => {
  const d = data.value
  if (!d) return []
  const cards: KpiCardItem[] = []
  const sprint = d.sprint
  const wi = d.workItems
  const fb = d.feedback
  const as = d.assets
  const dv = d.devops

  if (viewMode.value === 'admin') {
    // 1. 当前迭代推进
    if (d.capabilities.canViewSprints && sprint) {
      const releasedPct = sprint.total > 0 ? Math.round((sprint.released / sprint.total) * 100) : 0
      const completedPct = sprint.total > 0 ? Math.round((sprint.completed / sprint.total) * 100) : 0
      cards.push({
        key: 'admin-sprint',
        label: '当前迭代交付率',
        value: String(sprint.completionRate),
        unit: '%',
        note: `${sprint.name} · ${sprintDaysText.value}（${sprint.released + sprint.completed}/${sprint.total}）`,
        accent: sprint.daysRemaining < 0 && sprint.completionRate < 100 ? 'danger' : 'brand',
        progress: {
          primaryPct: releasedPct,
          secondaryPct: completedPct,
          primaryColor: '#16a34a',
          secondaryColor: '#0d9488'
        },
        clickable: true,
        onClick: () =>
          void router.push({ path: '/sprints', query: { sprintId: String(sprint.id) } })
      })
    }

    // 2. 风险与阻塞聚焦
    if (wi) {
      const risk = wi.teamStats.riskOpenCount
      const hasRisk = risk > 0 || wi.teamStats.unassignedOpenCount > 0
      cards.push({
        key: 'admin-risk',
        label: '延期 / P0 阻塞',
        value: String(risk),
        unit: '项',
        note: `延期 ${wi.teamStats.carriedOverOpenCount} · P0 未完 ${wi.teamStats.p0OpenCount} · 未分配 ${wi.teamStats.unassignedOpenCount}`,
        accent: risk > 0 ? 'danger' : hasRisk ? 'warning' : 'success',
        clickable: d.capabilities.canViewSprints,
        onClick: () => {
          if (!d.capabilities.canViewSprints) return
          const query: Record<string, string> = {}
          if (sprint) query.sprintId = String(sprint.id)
          if (wi.teamStats.carriedOverOpenCount > 0) query.carriedOver = '1'
          else if (wi.teamStats.p0OpenCount > 0) query.priority = 'P0'
          else if (wi.teamStats.unassignedOpenCount > 0) query.ownerId = 'unassigned'
          void router.push({ path: '/sprints', query })
        }
      })
    }

    // 3. 待上线清单
    if (wi) {
      cards.push({
        key: 'admin-release',
        label: '待上线需求',
        value: String(wi.teamStats.pendingReleaseCount),
        unit: '项',
        note: sprint
          ? `已上线 ${sprint.released} 项 · 上线率 ${sprint.releaseRate}%`
          : '等待安排发版上线',
        accent: wi.teamStats.pendingReleaseCount > 0 ? 'warning' : 'indigo',
        clickable: d.capabilities.canViewSprints,
        onClick: () => {
          if (!d.capabilities.canViewSprints) return
          const query: Record<string, string> = { status: 'PENDING_RELEASE' }
          if (sprint) query.sprintId = String(sprint.id)
          void router.push({ path: '/sprints', query })
        }
      })
    }

    // 4. 客户反馈池
    if (fb) {
      const primaryVal = fb.pendingCount > 0 ? fb.pendingCount : fb.confirmedUnlinkedCount
      const primaryLabel = fb.pendingCount > 0 ? '客户反馈待确认' : '反馈待转排期'
      cards.push({
        key: 'admin-feedback',
        label: primaryLabel,
        value: String(primaryVal),
        unit: '条',
        note: `待确认 ${fb.pendingCount} · 待排期 ${fb.confirmedUnlinkedCount} · 产线 ${fb.totalBoards}`,
        accent: fb.pendingCount > 0 ? 'warning' : fb.confirmedUnlinkedCount > 0 ? 'indigo' : 'success',
        clickable: true,
        onClick: () =>
          void router.push({
            path: '/customer-feedback',
            query: { statusTab: fb.pendingCount > 0 ? 'pending' : 'unlinked_confirmed' }
          })
      })
    }

    // 5. 资源台账到期预警
    if (as) {
      const sWarn = as.summary.servers.expiringCount + as.summary.servers.expiredCount
      const dWarn = as.summary.domains.expiringCount + as.summary.domains.expiredCount
      const mWarn = as.summary.miniPrograms.expiringCount + as.summary.miniPrograms.expiredCount
      cards.push({
        key: 'admin-assets',
        label: '资源到期预警',
        value: as.totalWarningCount > 0 ? String(as.totalWarningCount) : '健康',
        unit: as.totalWarningCount > 0 ? '项' : undefined,
        note:
          as.totalWarningCount > 0
            ? `服务器 ${sWarn} · 域名 ${dWarn} · 小程序 ${mWarn}`
            : `服务器 ${as.summary.servers.active} · 域名 ${as.summary.domains.active} · 小程序 ${as.summary.miniPrograms.total}`,
        accent:
          as.totalExpiredCount > 0 ? 'danger' : as.totalWarningCount > 0 ? 'warning' : 'success',
        clickable: true,
        onClick: () => void router.push(mostUrgentAssetPath())
      })
    }
  } else {
    // 研发执行视角 KPI
    // 1. 我负责的未完成
    if (wi) {
      const my = wi.myStats
      cards.push({
        key: 'dev-my-open',
        label: '我负责的未完成',
        value: String(my.allOpenTotal),
        unit: '项',
        note: `P0 ${my.p0Open} · 缺陷 ${my.bugOpen} · 延期 ${my.carriedOverOpen}`,
        accent: my.p0Open > 0 || my.carriedOverOpen > 0 ? 'danger' : my.allOpenTotal > 0 ? 'brand' : 'success',
        clickable: d.capabilities.canViewSprints,
        onClick: () => {
          if (!d.capabilities.canViewSprints) return
          const query: Record<string, string> = { onlyMine: '1' }
          if (sprint) query.sprintId = String(sprint.id)
          void router.push({ path: '/sprints', query })
        }
      })

      // 2. 本迭代我已完成
      cards.push({
        key: 'dev-my-done',
        label: '本迭代我已完成',
        value: String(my.activeDone),
        unit: my.activeTotal > 0 ? `/ ${my.activeTotal}` : '项',
        note: `完成率 ${my.activeCompletionRate}% · 已上线 ${my.activeReleased} · 待上线 ${my.activePendingRelease}`,
        accent: 'success',
        progress:
          my.activeTotal > 0
            ? {
                primaryPct: Math.round((my.activeReleased / my.activeTotal) * 100),
                secondaryPct: Math.round(
                  ((my.activeDone - my.activeReleased) / my.activeTotal) * 100
                ),
                primaryColor: '#16a34a',
                secondaryColor: '#0d9488'
              }
            : undefined,
        clickable: d.capabilities.canViewSprints,
        onClick: () => {
          if (!d.capabilities.canViewSprints) return
          const query: Record<string, string> = { onlyMine: '1' }
          if (sprint) query.sprintId = String(sprint.id)
          void router.push({ path: '/sprints', query })
        }
      })
    }

    // 3. 当前迭代节奏
    if (d.capabilities.canViewSprints && sprint) {
      cards.push({
        key: 'dev-sprint',
        label: '当前迭代节奏',
        value:
          sprint.status === 'ACTIVE'
            ? sprint.daysRemaining < 0
              ? `超${Math.abs(sprint.daysRemaining)}`
              : String(sprint.daysRemaining)
            : `${sprint.completionRate}%`,
        unit: sprint.status === 'ACTIVE' ? '天' : undefined,
        note: `${sprint.name} · 团队完成率 ${sprint.completionRate}%`,
        accent: sprint.daysRemaining <= 2 && sprint.status === 'ACTIVE' ? 'warning' : 'indigo',
        progress: {
          primaryPct: sprint.completionRate,
          primaryColor: '#2563eb'
        },
        clickable: true,
        onClick: () =>
          void router.push({ path: '/sprints', query: { sprintId: String(sprint.id) } })
      })
    }

    // 4. 研发交付与云效状态
    if (dv) {
      cards.push({
        key: 'dev-yunxiao',
        label: '云效研发交付',
        value: dv.bound ? '已连接' : '待绑定',
        note: dv.bound
          ? `${dv.orgName || dv.yunxiaoName || dv.orgId}${wi ? ` · 待上线 ${wi.teamStats.pendingReleaseCount} 项` : ''}`
          : '点击绑定个人 PAT，直通代码库与部署',
        accent: dv.bound ? 'success' : 'warning',
        clickable: true,
        onClick: () => {
          if (!dv.bound) {
            bindDialogVisible.value = true
          } else if (dv.canViewDeploy) {
            void router.push('/deployments')
          } else if (dv.canViewRepos) {
            void router.push('/code-repos')
          }
        }
      })
    } else if (fb) {
      cards.push({
        key: 'dev-feedback',
        label: '客户反馈动态',
        value: String(fb.pendingCount),
        unit: '待确认',
        note: `进行中 ${fb.inProgressCount} 条 · 覆盖 ${fb.totalBoards} 条产线`,
        accent: fb.pendingCount > 0 ? 'warning' : 'slate',
        clickable: true,
        onClick: () => void router.push('/customer-feedback')
      })
    }
  }

  return cards
})

interface QuickLinkItem {
  key: string
  label: string
  sub: string
  icon: Component
  path: string
  tone?: 'danger' | 'warning' | 'success'
}

const quickLinks = computed<QuickLinkItem[]>(() => {
  const d = data.value
  const links: QuickLinkItem[] = []

  const addIf = (
    cond: boolean,
    item: QuickLinkItem
  ) => {
    if (cond) links.push(item)
  }

  if (viewMode.value === 'admin') {
    addIf(auth.can('project:sprints:view'), {
      key: 'sprints',
      label: '双周迭代',
      sub: d?.sprint ? `${d.sprint.completionRate}% · ${d.sprint.total} 项` : '排期与看板',
      icon: Calendar,
      path: '/sprints'
    })
    addIf(auth.can('feedback:view'), {
      key: 'feedback',
      label: '客户反馈',
      sub: d?.feedback
        ? `${d.feedback.pendingCount} 待确认 · ${d.feedback.totalBoards} 产线`
        : '客户需求跟踪',
      icon: ChatDotRound,
      path: '/customer-feedback',
      tone: (d?.feedback?.pendingCount ?? 0) > 0 ? 'warning' : undefined
    })
    addIf(auth.can('project:backlog:view'), {
      key: 'backlog',
      label: '产品待办',
      sub: d?.workItems ? `未排期 ${d.workItems.backlogCount} 项` : '需求池管理',
      icon: Collection,
      path: '/backlog'
    })
    addIf(auth.can('project:sprint_manage:view'), {
      key: 'sprint-manage',
      label: '迭代管理',
      sub: '新建 / 结转 / 归档',
      icon: Operation,
      path: '/sprint-manage'
    })
    addIf(auth.can('project:analytics:view'), {
      key: 'analytics',
      label: '迭代统计',
      sub: '负荷与跨期趋势',
      icon: DataAnalysis,
      path: '/analytics'
    })
    addIf(auth.can('devops:deploy:view'), {
      key: 'deployments',
      label: '服务部署',
      sub: d?.devops?.bound ? '云效 Flow 已连' : '待绑定云效',
      icon: Promotion,
      path: '/deployments',
      tone: d?.devops?.bound ? 'success' : 'warning'
    })
    addIf(auth.can('asset:server:view'), {
      key: 'servers',
      label: '服务器台账',
      sub: d?.assets
        ? `${d.assets.summary.servers.active} 运行中${d.assets.summary.servers.expiredCount + d.assets.summary.servers.expiringCount > 0 ? ` · ${d.assets.summary.servers.expiredCount + d.assets.summary.servers.expiringCount} 预警` : ''}`
        : '主机与面板',
      icon: Monitor,
      path: '/assets/servers',
      tone:
        (d?.assets?.summary.servers.expiredCount ?? 0) > 0
          ? 'danger'
          : (d?.assets?.summary.servers.expiringCount ?? 0) > 0
            ? 'warning'
            : undefined
    })
    addIf(auth.can('asset:domain:view'), {
      key: 'domains',
      label: '域名与解析',
      sub: d?.assets ? `${d.assets.summary.domains.active} 有效域名` : '多主体 DNS',
      icon: Link,
      path: '/assets/domains',
      tone:
        (d?.assets?.summary.domains.expiredCount ?? 0) > 0
          ? 'danger'
          : (d?.assets?.summary.domains.expiringCount ?? 0) > 0
            ? 'warning'
            : undefined
    })
    addIf(auth.can('system:user:view'), {
      key: 'users',
      label: '团队成员',
      sub: `${workspace.users.length || '—'} 位启用成员`,
      icon: User,
      path: '/system/users'
    })
  } else {
    addIf(auth.can('project:sprints:view'), {
      key: 'sprints',
      label: '双周迭代',
      sub: d?.workItems ? `我 ${d.workItems.myStats.activeOpen} 项未完` : '排期表格与看板',
      icon: Calendar,
      path: '/sprints'
    })
    addIf(auth.can('project:backlog:view'), {
      key: 'backlog',
      label: '产品待办',
      sub: d?.workItems ? `待办池 ${d.workItems.backlogCount} 项` : '需求池认领',
      icon: Collection,
      path: '/backlog'
    })
    addIf(auth.can('project:requirements:view'), {
      key: 'requirements',
      label: '需求列表',
      sub: '全量历史检索',
      icon: List,
      path: '/requirements'
    })
    addIf(auth.can('feedback:view'), {
      key: 'feedback',
      label: '客户反馈',
      sub: d?.feedback ? `${d.feedback.pendingCount} 待确认` : '查看客户原声',
      icon: ChatDotRound,
      path: '/customer-feedback'
    })
    addIf(auth.can('project:analytics:view'), {
      key: 'analytics',
      label: '迭代统计',
      sub: '交付趋势图表',
      icon: DataAnalysis,
      path: '/analytics'
    })
    addIf(auth.can('asset:miniprogram:view'), {
      key: 'miniprograms',
      label: '微信小程序',
      sub: d?.assets ? `${d.assets.summary.miniPrograms.total} 个主体` : 'AppID 与年审',
      icon: Cellphone,
      path: '/assets/miniprograms'
    })
    addIf(true, {
      key: 'profile',
      label: '个人设置',
      sub: '资料 / 密码 / PAT',
      icon: Setting,
      path: '/system/profile'
    })
  }

  return links.slice(0, 8)
})

function balancedCols(count: number, maxCols = 4): number {
  if (count <= 1) return 1
  if (count <= maxCols) return count
  const rows = Math.ceil(count / maxCols)
  return Math.ceil(count / rows)
}

const kpiGridCols = computed(() => Math.max(1, kpiCards.value.length))
const kpiMediumCols = computed(() => balancedCols(kpiCards.value.length, 3))
const quickGridCols = computed(() => balancedCols(quickLinks.value.length, 4))

const hasAssetQuickBar = computed(
  () =>
    auth.can('asset:server:view') ||
    auth.can('asset:service:view') ||
    auth.can('asset:domain:view')
)

const isAssetOnlyUser = computed(
  () => Boolean(data.value && !data.value.capabilities.canViewWorkItems && !data.value.capabilities.canViewFeedback)
)

const showDevRadar = computed(() => {
  const d = data.value
  if (!d) return false
  const hasSprintAlert =
    d.sprint &&
    d.sprint.status === 'ACTIVE' &&
    d.sprint.daysRemaining <= 3 &&
    d.sprint.total - (d.sprint.released + d.sprint.completed) > 0
  return Boolean(hasSprintAlert || (d.assets && d.assets.totalWarningCount > 0))
})

const hasActivityCard = computed(() =>
  Boolean(data.value && (data.value.capabilities.canViewWorkItems || data.value.capabilities.canViewFeedback))
)

const showAdminRadar = computed(() =>
  Boolean(data.value && (data.value.sprint || data.value.assets || data.value.devops))
)
const hasAdminHeroBand = computed(() => Boolean(data.value?.workItems || showAdminRadar.value))
const hasAdminProgressBand = computed(() =>
  Boolean(
    data.value?.workItems &&
      (data.value.workItems.memberLoads.length > 0 || data.value.workItems.projectProgress.length > 0)
  )
)
const hasAdminStreamBand = computed(() => Boolean(data.value?.feedback || hasActivityCard.value))

const showMemberRadar = computed(() => Boolean(showDevRadar.value || isAssetOnlyUser.value))
const hasMemberHeroBand = computed(() => Boolean(data.value?.workItems || showMemberRadar.value))
const showMemberFeedback = computed(() =>
  Boolean(data.value?.feedback && (data.value.feedback.attentionItems.length > 0 || !data.value.workItems))
)
const hasMemberStreamBand = computed(() => Boolean(showMemberFeedback.value || hasActivityCard.value))

async function loadOverview(silent = false) {
  if (silent) {
    refreshing.value = true
  } else {
    loading.value = true
  }
  try {
    data.value = await workbenchApi.overview()
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

function handleOpenItem(item: WorkItemDTO) {
  activeItem.value = item
  drawerVisible.value = true
}

function handleItemUpdated(updated: WorkItemDTO) {
  if (activeItem.value?.id === updated.id) {
    activeItem.value = updated
  }
  void loadOverview(true)
  void workspace.refreshSprints()
}

function handleItemReturnedToFeedback() {
  void loadOverview(true)
  void workspace.refreshSprints()
  if (auth.can('feedback:view')) void feedbackStore.refreshSummary()
}

async function handleYunxiaoSaved() {
  await auth.fetchMe()
  await loadOverview(true)
}

async function handleManualRefresh() {
  const tasks: Array<Promise<unknown>> = [loadOverview(true), workspace.refreshAll()]
  if (auth.can('feedback:view')) tasks.push(feedbackStore.refreshSummary())
  if (data.value?.capabilities.canViewAssets) tasks.push(assetsStore.refreshSummary())
  await Promise.all(tasks)
}

onMounted(async () => {
  if (!workspace.loaded) {
    void workspace.refreshAll()
  }
  await loadOverview(false)
})
</script>

<template>
  <div class="wb-page">
    <!-- 顶部迎宾与快捷操作条 -->
    <header class="wb-header">
      <div class="wb-hero-left">
        <div class="wb-greeting-row">
          <h1 class="wb-greeting">
            {{ greeting }}，{{ auth.user?.realName || auth.user?.username || '成员' }}
          </h1>
          <span class="wb-date-chip font-mono-code">{{ todayLabel }}</span>
          <span class="wb-role-chip">{{ auth.roleNamesLabel }}</span>
        </div>
        <p class="wb-summary">{{ headlineSummary }}</p>
      </div>

      <div class="wb-hero-actions">
        <!-- 管理员 / 研发双视角切换器 -->
        <div
          v-if="canUseAdminView"
          class="wb-mode-switch"
          role="tablist"
          aria-label="切换工作台视角"
        >
          <button
            type="button"
            role="tab"
            class="wb-mode-btn"
            :class="{ 'is-active': viewMode === 'admin' }"
            :aria-selected="viewMode === 'admin'"
            @click="switchViewMode('admin')"
          >
            <el-icon :size="13"><Management /></el-icon>
            <span>管理员视角</span>
          </button>
          <button
            type="button"
            role="tab"
            class="wb-mode-btn"
            :class="{ 'is-active': viewMode === 'member' }"
            :aria-selected="viewMode === 'member'"
            @click="switchViewMode('member')"
          >
            <el-icon :size="13"><User /></el-icon>
            <span>研发视角</span>
          </button>
        </div>

        <el-button
          v-if="auth.can('project:backlog:view')"
          type="primary"
          size="small"
          :icon="Collection"
          @click="router.push('/backlog')"
        >
          产品待办
          <span
            v-if="data?.workItems && data.workItems.backlogCount > 0"
            class="wb-btn-badge font-mono-code"
          >
            {{ data.workItems.backlogCount }}
          </span>
        </el-button>

        <el-button
          v-if="auth.can('work_item:export')"
          size="small"
          :icon="Document"
          @click="exportVisible = true"
        >
          日报 / 周报
        </el-button>

        <el-tooltip content="刷新工作台数据" placement="bottom" :show-after="200">
          <button
            type="button"
            class="wb-icon-btn"
            :class="{ 'is-spinning': refreshing }"
            aria-label="刷新工作台"
            @click="handleManualRefresh"
          >
            <el-icon :size="15"><Refresh /></el-icon>
          </button>
        </el-tooltip>
      </div>
    </header>

    <!-- 主内容滚动区 -->
    <div class="wb-body" :class="{ 'is-refreshing': refreshing && Boolean(data) }">
      <!-- 首屏骨架屏 -->
      <template v-if="loading && !data">
        <div class="wb-kpi-grid" style="--kpi-cols: 4; --kpi-md-cols: 2">
          <div v-for="n in 4" :key="`sk-kpi-${n}`" class="pm-card wb-kpi-card">
            <el-skeleton animated :rows="2" />
          </div>
        </div>
        <div class="pm-card p-4">
          <el-skeleton animated :rows="2" />
        </div>
        <div class="wb-band wb-band--hero">
          <div class="pm-card p-5"><el-skeleton animated :rows="7" /></div>
          <div class="pm-card p-5"><el-skeleton animated :rows="6" /></div>
        </div>
      </template>

      <template v-else-if="data">
        <!-- KPI 行动指标带 -->
        <section
          v-if="kpiCards.length > 0"
          class="wb-kpi-grid"
          :style="{ '--kpi-cols': kpiGridCols, '--kpi-md-cols': kpiMediumCols }"
        >
          <button
            v-for="card in kpiCards"
            :key="card.key"
            type="button"
            class="pm-card wb-kpi-card"
            :class="[`is-${card.accent}`, { 'is-clickable': card.clickable }]"
            :disabled="!card.clickable"
            @click="card.onClick()"
          >
            <div class="wb-kpi-top">
              <span class="wb-kpi-label">{{ card.label }}</span>
              <el-icon v-if="card.clickable" :size="12" class="wb-kpi-arrow"><ArrowRight /></el-icon>
            </div>
            <div class="wb-kpi-val-row">
              <strong class="wb-kpi-value font-mono-code">{{ card.value }}</strong>
              <span v-if="card.unit" class="wb-kpi-unit font-mono-code">{{ card.unit }}</span>
            </div>
            <div v-if="card.progress" class="wb-kpi-progress">
              <span
                class="wb-kpi-bar"
                :style="{
                  width: `${Math.min(100, card.progress.primaryPct)}%`,
                  background: card.progress.primaryColor
                }"
              />
              <span
                v-if="card.progress.secondaryPct"
                class="wb-kpi-bar"
                :style="{
                  width: `${Math.min(100 - card.progress.primaryPct, card.progress.secondaryPct)}%`,
                  background: card.progress.secondaryColor
                }"
              />
            </div>
            <span class="wb-kpi-note" :title="card.note">{{ card.note }}</span>
          </button>
        </section>

        <!-- 顶部前置快捷工作台区：个人研发视角合并「研发交付快轨 + 常用入口」，管理视角直出紧凑「常用入口」 -->
        <section
          v-if="quickLinks.length > 0 || (viewMode === 'member' && (data.devops || hasAssetQuickBar))"
          class="pm-card wb-top-dock"
        >
          <!-- 个人研发视角：研发交付快轨（代码库 / 部署 / 运维排查） -->
          <div
            v-if="viewMode === 'member' && (data.devops || hasAssetQuickBar)"
            class="wb-dev-strip"
            :class="{ 'has-divider': quickLinks.length > 0 }"
          >
            <div class="wb-dev-strip-head">
              <h2 class="wb-side-title">研发交付快轨</h2>
              <span
                v-if="data.devops"
                class="wb-conn-dot"
                :class="data.devops.bound ? 'is-ok' : 'is-warn'"
              >
                {{ data.devops.bound ? '云效已连' : '待绑定 PAT' }}
              </span>
            </div>

            <div class="wb-dev-strip-actions">
              <template v-if="data.devops">
                <div v-if="!data.devops.bound" class="wb-unbind-inline">
                  <span class="wb-unbind-inline-copy">
                    绑定个人云效 PAT，直通 Codeup 代码库与 Flow 一键部署
                  </span>
                  <el-button
                    type="primary"
                    size="small"
                    :icon="Key"
                    @click="bindDialogVisible = true"
                  >
                    立即绑定
                  </el-button>
                </div>

                <template v-else>
                  <button
                    v-if="data.devops.canViewRepos"
                    type="button"
                    class="wb-devops-pill"
                    @click="router.push('/code-repos')"
                  >
                    <span class="wb-devops-ico is-repo">
                      <el-icon :size="14"><FolderOpened /></el-icon>
                    </span>
                    <span class="wb-devops-copy">
                      <strong>代码管理</strong>
                      <span>Codeup 仓库 / MR</span>
                    </span>
                  </button>

                  <button
                    v-if="data.devops.canViewDeploy"
                    type="button"
                    class="wb-devops-pill"
                    @click="router.push('/deployments')"
                  >
                    <span class="wb-devops-ico is-deploy">
                      <el-icon :size="14"><Promotion /></el-icon>
                    </span>
                    <span class="wb-devops-copy">
                      <strong>服务部署</strong>
                      <span>{{ data.devops.orgName || 'Flow 流水线与日志' }}</span>
                    </span>
                  </button>
                </template>
              </template>

              <span
                v-if="data.devops && hasAssetQuickBar"
                class="wb-dev-sep"
                aria-hidden="true"
              />

              <div v-if="hasAssetQuickBar" class="wb-ops-chips">
                <button
                  v-if="auth.can('asset:server:view')"
                  type="button"
                  class="wb-ops-chip"
                  @click="router.push('/assets/servers')"
                >
                  <el-icon :size="13"><Monitor /></el-icon>
                  <span>{{ data.capabilities.canViewServerLogs ? '服务器 / 在线日志' : '服务器与面板' }}</span>
                </button>
                <button
                  v-if="auth.can('asset:service:view')"
                  type="button"
                  class="wb-ops-chip"
                  @click="router.push('/assets/services')"
                >
                  <el-icon :size="13"><Connection /></el-icon>
                  <span>服务与端口</span>
                </button>
                <button
                  v-if="auth.can('asset:domain:view')"
                  type="button"
                  class="wb-ops-chip"
                  @click="router.push('/assets/domains')"
                >
                  <el-icon :size="13"><Link /></el-icon>
                  <span>域名解析</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 常用入口（前置直达，均衡满行排布，任意权限数量均无孤立空位） -->
          <div v-if="quickLinks.length > 0" class="wb-quick-section">
            <header class="wb-quick-head">
              <div class="wb-quick-head-left">
                <h2 class="wb-quick-title">常用入口</h2>
                <span class="pm-kicker">SHORTCUTS</span>
              </div>
            </header>
            <div class="wb-quick-grid" :style="{ '--quick-cols': quickGridCols }">
              <button
                v-for="item in quickLinks"
                :key="item.key"
                type="button"
                class="wb-quick-tile"
                @click="router.push(item.path)"
              >
                <span class="wb-quick-ico" :class="item.tone ? `is-${item.tone}` : ''">
                  <el-icon :size="14"><component :is="item.icon" /></el-icon>
                </span>
                <span class="wb-quick-meta">
                  <span class="wb-quick-label">{{ item.label }}</span>
                  <span class="wb-quick-sub" :title="item.sub">{{ item.sub }}</span>
                </span>
              </button>
            </div>
          </div>
        </section>

        <!-- ==================== 管理全局视角（分带同行等高布局） ==================== -->
        <template v-if="viewMode === 'admin'">
          <!-- 第一带：全局风险/待办聚焦 + 风险与预警雷达 -->
          <div v-if="hasAdminHeroBand" class="wb-band wb-band--hero">
            <WorkbenchTaskCard
              v-if="data.workItems"
              mode="admin"
              :work-items="data.workItems"
              :active-sprint-id="data.sprint?.id ?? null"
              :active-sprint-name="data.sprint?.name ?? null"
              :can-view-sprints="data.capabilities.canViewSprints"
              :can-view-backlog="data.capabilities.canViewBacklog"
              @open-item="handleOpenItem"
              @item-updated="handleItemUpdated"
            />

            <WorkbenchRadarCard
              v-if="showAdminRadar"
              :sprint="data.sprint"
              :assets="data.assets"
              :devops="data.devops"
              :can-view-sprints="data.capabilities.canViewSprints"
              @bind-yunxiao="bindDialogVisible = true"
            />
          </div>

          <!-- 第二带：团队成员任务负荷 + 项目与产线进度（同高对称） -->
          <div v-if="hasAdminProgressBand" class="wb-band wb-band--split">
            <WorkbenchMemberLoadCard
              v-if="data.workItems && data.workItems.memberLoads.length > 0"
              :loads="data.workItems.memberLoads"
              :active-sprint-id="data.sprint?.id ?? null"
              :active-sprint-name="data.sprint?.name ?? null"
              :can-view-sprints="data.capabilities.canViewSprints"
              :can-view-analytics="data.capabilities.canViewAnalytics"
            />

            <WorkbenchProjectProgressCard
              v-if="data.workItems && data.workItems.projectProgress.length > 0"
              mode="admin"
              :projects="data.workItems.projectProgress"
              :active-sprint-id="data.sprint?.id ?? null"
              :active-sprint-name="data.sprint?.name ?? null"
              :can-view-sprints="data.capabilities.canViewSprints"
              :can-view-requirements="auth.can('project:requirements:view')"
            />
          </div>

          <!-- 第三带：客户反馈待处理 + 近期动态（同高内部滚动） -->
          <div v-if="hasAdminStreamBand" class="wb-band wb-band--stream">
            <WorkbenchFeedbackCard
              v-if="data.feedback"
              :feedback="data.feedback"
            />

            <WorkbenchActivityCard
              v-if="hasActivityCard"
              mode="admin"
              :activities="data.activities"
            />
          </div>
        </template>

        <!-- ==================== 个人研发视角（分带同行等高布局） ==================== -->
        <template v-else>
          <!-- 第一带：我的任务执行板 + 风险与预警雷达（无预警时左侧自动全宽） -->
          <div v-if="hasMemberHeroBand" class="wb-band wb-band--hero">
            <WorkbenchTaskCard
              v-if="data.workItems"
              mode="member"
              :work-items="data.workItems"
              :active-sprint-id="data.sprint?.id ?? null"
              :active-sprint-name="data.sprint?.name ?? null"
              :can-view-sprints="data.capabilities.canViewSprints"
              :can-view-backlog="data.capabilities.canViewBacklog"
              @open-item="handleOpenItem"
              @item-updated="handleItemUpdated"
            />

            <WorkbenchRadarCard
              v-if="showMemberRadar"
              :sprint="data.sprint"
              :assets="data.assets"
              :devops="isAssetOnlyUser ? data.devops : null"
              :can-view-sprints="data.capabilities.canViewSprints"
              compact
              @bind-yunxiao="bindDialogVisible = true"
            />
          </div>

          <!-- 第二带：参与项目推进概览（全宽自适应多列，消除奇数项空洞） -->
          <WorkbenchProjectProgressCard
            v-if="data.workItems && data.workItems.projectProgress.length > 0"
            mode="member"
            :projects="data.workItems.projectProgress"
            :active-sprint-id="data.sprint?.id ?? null"
            :active-sprint-name="data.sprint?.name ?? null"
            :can-view-sprints="data.capabilities.canViewSprints"
            :can-view-requirements="auth.can('project:requirements:view')"
          />

          <!-- 第三带：客户反馈待处理 + 近期动态（同高内部滚动，无反馈时动态自动双列全宽） -->
          <div v-if="hasMemberStreamBand" class="wb-band wb-band--stream">
            <WorkbenchFeedbackCard
              v-if="showMemberFeedback"
              :feedback="data.feedback!"
            />

            <WorkbenchActivityCard
              v-if="hasActivityCard"
              mode="member"
              :activities="data.activities"
            />
          </div>
        </template>

        <!-- 极简账号无业务模块权限时的温和提示 -->
        <section
          v-if="!data.workItems && !data.feedback && !data.assets && !data.devops"
          class="pm-card wb-minimal-card"
        >
          <h3>当前账号暂未分配业务模块权限</h3>
          <p>你可以先在个人设置中修改密码或绑定云效账号，或联系管理员开通对应模块访问权。</p>
          <el-button type="primary" size="small" @click="router.push('/system/profile')">
            前往个人设置
          </el-button>
        </section>
      </template>
    </div>

    <!-- 原地复用的抽屉与弹窗 -->
    <WorkItemDrawer
      v-model="drawerVisible"
      :item="activeItem"
      @updated="handleItemUpdated"
      @returned-to-feedback="handleItemReturnedToFeedback"
    />

    <ReportExportModal
      v-model="exportVisible"
      :sprint-id="data?.sprint?.id ?? 'all'"
      :sprint-label="data?.sprint?.name || '全部需求'"
    />

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :existing-binding="auth.user?.yunxiaoBinding ?? null"
      @saved="handleYunxiaoSaved"
    />
  </div>
</template>

<style scoped>
.wb-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-canvas);
}

/* ==================== Header ==================== */
.wb-header {
  padding: 14px 22px 13px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.wb-hero-left {
  min-width: 0;
  flex: 1;
}

.wb-greeting-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}

.wb-greeting {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.015em;
  line-height: 1.25;
}

.wb-date-chip {
  font-size: 11px;
  color: var(--text-muted);
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  padding: 1px 8px;
  border-radius: 999px;
  line-height: 19px;
}

.wb-role-chip {
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-primary);
  background: var(--brand-soft);
  padding: 1px 8px;
  border-radius: 999px;
  line-height: 19px;
}

.wb-summary {
  margin: 5px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.wb-hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.wb-mode-switch {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 9px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.wb-mode-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 130ms var(--ease-out-expo);
}

.wb-mode-btn:hover {
  color: var(--text-primary);
}

.wb-mode-btn.is-active {
  background: var(--surface-card);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px oklch(0.2 0.03 255 / 0.1);
}

.wb-btn-badge {
  margin-left: 5px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.22);
  font-size: 10.5px;
  line-height: 16px;
}

.wb-icon-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: all 120ms var(--ease-out-expo);
}

.wb-icon-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
  background: var(--surface-hover);
}

.wb-icon-btn.is-spinning :deep(svg) {
  animation: wb-spin 0.8s linear infinite;
}

@keyframes wb-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

/* ==================== Body & Grid ==================== */
.wb-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 22px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: opacity 150ms var(--ease-out-expo);
}

.wb-body > * {
  flex-shrink: 0;
}

.wb-body.is-refreshing {
  opacity: 0.72;
}

.wb-kpi-grid {
  display: grid;
  grid-template-columns: repeat(var(--kpi-cols, 4), minmax(0, 1fr));
  gap: 12px;
}

.wb-kpi-card {
  position: relative;
  min-width: 0;
  padding: 14px 16px 13px 18px;
  text-align: left;
  font-family: inherit;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition:
    transform 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    box-shadow 130ms var(--ease-out-expo);
}

.wb-kpi-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 13px;
  bottom: 13px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #94a3b8;
}

.wb-kpi-card.is-brand::before { background: #2563eb; }
.wb-kpi-card.is-success::before { background: #16a34a; }
.wb-kpi-card.is-warning::before { background: #d97706; }
.wb-kpi-card.is-danger::before { background: #dc2626; }
.wb-kpi-card.is-indigo::before { background: #6366f1; }
.wb-kpi-card.is-slate::before { background: #64748b; }

.wb-kpi-card.is-clickable {
  cursor: pointer;
}

.wb-kpi-card.is-clickable:hover {
  transform: translateY(-1px);
  border-color: var(--border-strong);
  box-shadow: 0 6px 18px oklch(0.2 0.03 255 / 0.06);
}

.wb-kpi-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wb-kpi-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-kpi-arrow {
  color: var(--text-muted);
  opacity: 0;
  transform: translateX(-3px);
  transition: all 140ms var(--ease-out-expo);
}

.wb-kpi-card.is-clickable:hover .wb-kpi-arrow {
  opacity: 1;
  transform: translateX(0);
  color: var(--brand-primary);
}

.wb-kpi-val-row {
  display: flex;
  align-items: baseline;
  gap: 4px;
}

.wb-kpi-value {
  font-size: 26px;
  font-weight: 700;
  line-height: 1.18;
  letter-spacing: -0.03em;
  color: var(--text-primary);
}

.wb-kpi-unit {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-muted);
}

.wb-kpi-progress {
  margin-top: 3px;
  height: 5px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
  display: flex;
}

.wb-kpi-bar {
  height: 100%;
  transition: width 260ms var(--ease-out-expo);
}

.wb-kpi-note {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ==================== Banded Equal-Height Workspace ==================== */
.wb-band {
  display: grid;
  gap: 14px;
  align-items: stretch;
}

.wb-band--hero {
  grid-template-columns: minmax(0, 1.6fr) minmax(300px, 1fr);
  --wb-band-max-h: 450px;
}

.wb-band--split {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
  --wb-band-max-h: 390px;
}

.wb-band--stream {
  grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr);
  --wb-band-max-h: 390px;
}

/* 当该行仅渲染单张卡片（例如无预警、无待处理反馈、纯资产角色）时自动占满全宽 */
.wb-band:has(> :only-child) {
  grid-template-columns: minmax(0, 1fr);
}

.wb-band > * {
  min-width: 0;
  min-height: 0;
  max-height: var(--wb-band-max-h);
}

/* ==================== Top Launchpad & Quick Shortcuts Dock ==================== */
.wb-top-dock {
  overflow: hidden;
}

.wb-side-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
}

.wb-conn-dot {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.wb-conn-dot.is-ok {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.wb-conn-dot.is-warn {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.wb-dev-strip {
  padding: 10px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.wb-dev-strip.has-divider {
  border-bottom: 1px solid var(--border-subtle);
  background: oklch(0.992 0.003 250);
}

.wb-dev-strip-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.wb-dev-strip-actions {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

.wb-unbind-inline {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  flex-wrap: wrap;
}

.wb-unbind-inline-copy {
  font-size: 12px;
  color: var(--status-info-fg);
  font-weight: 500;
}

.wb-devops-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 11px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.992 0.003 250);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms var(--ease-out-expo);
}

.wb-devops-pill:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.wb-devops-ico {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.wb-devops-ico.is-repo {
  background: #eff6ff;
  color: #1d4ed8;
}

.wb-devops-ico.is-deploy {
  background: #f0fdf4;
  color: #15803d;
}

.wb-devops-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.wb-devops-copy strong {
  font-size: 12px;
  line-height: 1.2;
  color: var(--text-primary);
}

.wb-devops-copy span {
  font-size: 10.5px;
  line-height: 1.2;
  color: var(--text-muted);
  white-space: nowrap;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-dev-sep {
  width: 1px;
  height: 22px;
  background: var(--border-subtle);
  flex-shrink: 0;
}

.wb-ops-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wb-ops-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 110ms var(--ease-out-expo);
}

.wb-ops-chip:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  color: var(--text-primary);
}

/* Quick Shortcuts Balanced Full-Width Dock */
.wb-quick-section {
  padding: 9px 14px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wb-quick-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
}

.wb-quick-head-left {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.wb-quick-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.wb-quick-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.wb-quick-tile {
  flex: 1 1 calc((100% - var(--quick-cols, 4) * 7px) / var(--quick-cols, 4));
  min-width: 175px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.992 0.003 250);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms var(--ease-out-expo);
}

.wb-quick-tile:hover {
  border-color: var(--border-strong);
  background: var(--surface-card);
  transform: translateY(-1px);
}

.wb-quick-ico {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--surface-hover);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.wb-quick-ico.is-warning {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.wb-quick-ico.is-danger {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.wb-quick-ico.is-success {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.wb-quick-meta {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.wb-quick-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-quick-sub {
  font-size: 10.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-minimal-card {
  padding: 28px 22px;
  text-align: center;
}

.wb-minimal-card h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-primary);
}

.wb-minimal-card p {
  margin: 8px 0 16px;
  font-size: 12.5px;
  color: var(--text-muted);
}

@media (max-width: 1180px) {
  .wb-kpi-grid {
    display: flex;
    flex-wrap: wrap;
  }
  .wb-kpi-card {
    flex: 1 1 calc((100% - var(--kpi-md-cols, 3) * 12px) / var(--kpi-md-cols, 3));
    min-width: 195px;
  }
}

@media (max-width: 1120px) {
  .wb-band--hero,
  .wb-band--split,
  .wb-band--stream {
    grid-template-columns: minmax(0, 1fr);
  }
  .wb-dev-strip-actions {
    justify-content: flex-start;
  }
  .wb-dev-sep {
    display: none;
  }
}

@media (max-width: 720px) {
  .wb-header {
    padding: 12px 14px;
  }
  .wb-body {
    padding: 12px 14px 24px;
  }
  .wb-kpi-card {
    min-width: 145px;
  }
  .wb-quick-tile {
    min-width: 145px;
  }
}
</style>
