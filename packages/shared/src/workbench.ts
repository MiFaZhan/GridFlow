import type { AssetSummary, AssetUrgency } from './assets.js'
import type { FeedbackSource, FeedbackStatus, FeedbackType } from './feedback.js'
import type { SprintStatus, WorkItemDTO, WorkItemPriority } from './index.js'
import {
  isSuperAdminSubject,
  type PermissionSubject
} from './permissions.js'

export type WorkbenchViewMode = 'admin' | 'member'

/**
 * 工作台视角权限判定：
 * - 管理员视角（admin）：仅对超级管理员（isSuperAdmin）开放；
 * - 研发视角（member）：管理员与研发等所有已登录成员均可访问（管理员可在两个视角间切换）。
 */
export function canUseAdminWorkbench(subject: PermissionSubject | null | undefined): boolean {
  return isSuperAdminSubject(subject)
}

export function resolveDefaultWorkbenchMode(
  subject: PermissionSubject | null | undefined
): WorkbenchViewMode {
  return canUseAdminWorkbench(subject) ? 'admin' : 'member'
}

export interface WorkbenchCapabilitiesDTO {
  canUseAdminView: boolean
  defaultMode: WorkbenchViewMode
  canViewWorkItems: boolean
  canViewSprints: boolean
  canViewBacklog: boolean
  canViewAnalytics: boolean
  canViewFeedback: boolean
  canViewDevops: boolean
  canViewAssets: boolean
  canViewServerLogs: boolean
}

export interface WorkbenchSprintSummaryDTO {
  id: number
  name: string
  startDate: string
  endDate: string
  status: SprintStatus
  goal: string | null
  daysRemaining: number
  totalDays: number
  elapsedDays: number
  total: number
  released: number
  completed: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  carriedOver: number
  unassigned: number
  p0Open: number
  completionRate: number
  releaseRate: number
}

export interface WorkbenchMyTaskStatsDTO {
  activeTotal: number
  activeDone: number
  activeReleased: number
  activePendingRelease: number
  activeInProgress: number
  activeNotStarted: number
  activeOpen: number
  activeCompletionRate: number
  allOpenTotal: number
  p0Open: number
  bugOpen: number
  carriedOverOpen: number
  createdOpen: number
}

export interface WorkbenchTeamTaskStatsDTO {
  riskOpenCount: number
  carriedOverOpenCount: number
  p0OpenCount: number
  pendingReleaseCount: number
  unassignedOpenCount: number
}

export interface WorkbenchProjectProgressDTO {
  projectId: number
  projectName: string
  color: string
  total: number
  released: number
  completed: number
  inProgress: number
  pendingRelease: number
  notStarted: number
  done: number
  completionRate: number
  myOpen: number
  myTotal: number
}

export interface WorkbenchMemberLoadDTO {
  ownerId: number | null
  ownerName: string
  total: number
  released: number
  completed: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  carriedOver: number
  openCount: number
}

export interface WorkbenchWorkItemsSectionDTO {
  backlogCount: number
  myStats: WorkbenchMyTaskStatsDTO
  teamStats: WorkbenchTeamTaskStatsDTO
  myItems: WorkItemDTO[]
  myCreatedItems: WorkItemDTO[]
  pendingReleaseItems: WorkItemDTO[]
  riskItems: WorkItemDTO[]
  unassignedItems: WorkItemDTO[]
  projectProgress: WorkbenchProjectProgressDTO[]
  memberLoads: WorkbenchMemberLoadDTO[]
}

export interface WorkbenchFeedbackAttentionItemDTO {
  id: number
  boardId: number
  boardName: string
  boardCode: string
  boardColor: string
  seqNo: number
  displayCode: string
  type: FeedbackType
  priority: WorkItemPriority
  status: FeedbackStatus
  source: FeedbackSource
  reporterName: string
  reportedAt: string
  contentSummary: string
  linkedCount: number
}

export interface WorkbenchFeedbackSectionDTO {
  totalBoards: number
  pendingCount: number
  confirmedUnlinkedCount: number
  inProgressCount: number
  publicFormPendingCount: number
  attentionItems: WorkbenchFeedbackAttentionItemDTO[]
}

export type WorkbenchAssetAlertKind = 'server' | 'domain' | 'miniProgram'

export interface WorkbenchAssetAlertDTO {
  kind: WorkbenchAssetAlertKind
  id: number
  title: string
  subtitle: string
  expireAt: string | null
  daysLeft: number | null
  urgency: AssetUrgency
  routePath: string
}

export interface WorkbenchAssetsSectionDTO {
  summary: AssetSummary
  totalWarningCount: number
  totalExpiredCount: number
  alerts: WorkbenchAssetAlertDTO[]
}

export interface WorkbenchDevopsSectionDTO {
  bound: boolean
  orgId: string | null
  orgName: string | null
  yunxiaoName: string | null
  yunxiaoUsername: string | null
  canViewRepos: boolean
  canViewDeploy: boolean
  canTriggerDeploy: boolean
}

export interface WorkbenchActivityDTO {
  id: string
  domain: 'work_item' | 'feedback'
  operatorName: string
  actionLabel: string
  targetCode: string
  targetTitle: string
  detail: string | null
  color: string
  relatedToMe: boolean
  createdAt: string
  route: {
    path: string
    query?: Record<string, string>
  }
}

export interface WorkbenchOverviewDTO {
  generatedAt: string
  capabilities: WorkbenchCapabilitiesDTO
  sprint: WorkbenchSprintSummaryDTO | null
  workItems: WorkbenchWorkItemsSectionDTO | null
  feedback: WorkbenchFeedbackSectionDTO | null
  assets: WorkbenchAssetsSectionDTO | null
  devops: WorkbenchDevopsSectionDTO | null
  activities: WorkbenchActivityDTO[]
}
