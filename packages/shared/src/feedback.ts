import type { EnumMeta, WorkItemPriority, WorkItemStatus, WorkItemType } from './index.js'

export type FeedbackType = 'REQ' | 'BUG' | 'OPT' | 'CONSULT'

export type FeedbackStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'RELEASED'
  | 'DEFERRED'
  | 'REJECTED'

export type FeedbackSource = 'INTERNAL' | 'IMPORT' | 'PUBLIC_FORM'

export const FEEDBACK_TYPE_LIST: EnumMeta<FeedbackType>[] = [
  {
    value: 'REQ',
    label: '需求',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#bfdbfe',
    dotColor: '#2563eb'
  },
  {
    value: 'BUG',
    label: '缺陷',
    color: '#b91c1c',
    bgColor: '#fef2f2',
    borderColor: '#fecaca',
    dotColor: '#dc2626'
  },
  {
    value: 'OPT',
    label: '优化',
    color: '#0f766e',
    bgColor: '#f0fdfa',
    borderColor: '#99f6e4',
    dotColor: '#0d9488'
  },
  {
    value: 'CONSULT',
    label: '咨询',
    color: '#6d28d9',
    bgColor: '#f5f3ff',
    borderColor: '#ddd6fe',
    dotColor: '#7c3aed'
  }
]

export const FEEDBACK_STATUS_LIST: EnumMeta<FeedbackStatus>[] = [
  {
    value: 'PENDING',
    label: '待确认',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fde68a',
    dotColor: '#f59e0b'
  },
  {
    value: 'CONFIRMED',
    label: '已确认',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#bfdbfe',
    dotColor: '#2563eb'
  },
  {
    value: 'SCHEDULED',
    label: '已排期',
    color: '#4338ca',
    bgColor: '#eef2ff',
    borderColor: '#c7d2fe',
    dotColor: '#4f46e5'
  },
  {
    value: 'IN_PROGRESS',
    label: '处理中',
    color: '#0369a1',
    bgColor: '#f0f9ff',
    borderColor: '#bae6fd',
    dotColor: '#0284c7'
  },
  {
    value: 'COMPLETED',
    label: '已完成',
    color: '#0f766e',
    bgColor: '#f0fdfa',
    borderColor: '#99f6e4',
    dotColor: '#0d9488'
  },
  {
    value: 'RELEASED',
    label: '已上线',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#bbf7d0',
    dotColor: '#16a34a'
  },
  {
    value: 'DEFERRED',
    label: '暂缓处理',
    color: '#64748b',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    dotColor: '#94a3b8'
  },
  {
    value: 'REJECTED',
    label: '不处理',
    color: '#475569',
    bgColor: '#f1f5f9',
    borderColor: '#cbd5e1',
    dotColor: '#64748b'
  }
]

export const FEEDBACK_PRIORITY_LIST: Array<EnumMeta<WorkItemPriority> & { shortLabel: string }> = [
  {
    value: 'P0',
    label: '高 (P0)',
    shortLabel: '高',
    color: '#b91c1c',
    bgColor: '#fef2f2',
    borderColor: '#fca5a5',
    dotColor: '#dc2626'
  },
  {
    value: 'P1',
    label: '中 (P1)',
    shortLabel: '中',
    color: '#c2410c',
    bgColor: '#fff7ed',
    borderColor: '#fdba74',
    dotColor: '#ea580c'
  },
  {
    value: 'P2',
    label: '低 (P2)',
    shortLabel: '低',
    color: '#0369a1',
    bgColor: '#f0f9ff',
    borderColor: '#bae6fd',
    dotColor: '#0284c7'
  }
]

export const FEEDBACK_SOURCE_LABELS: Record<FeedbackSource, string> = {
  INTERNAL: '内部登记',
  IMPORT: '表格导入',
  PUBLIC_FORM: '客户提单'
}

export const FEEDBACK_TERMINAL_STATUSES: FeedbackStatus[] = ['RELEASED', 'DEFERRED', 'REJECTED']

export function getFeedbackTypeMeta(value: FeedbackType): EnumMeta<FeedbackType> {
  return FEEDBACK_TYPE_LIST.find((i) => i.value === value) ?? FEEDBACK_TYPE_LIST[0]
}

export function getFeedbackStatusMeta(value: FeedbackStatus): EnumMeta<FeedbackStatus> {
  return FEEDBACK_STATUS_LIST.find((i) => i.value === value) ?? FEEDBACK_STATUS_LIST[0]
}

export function getFeedbackPriorityMeta(value: WorkItemPriority) {
  return FEEDBACK_PRIORITY_LIST.find((i) => i.value === value) ?? FEEDBACK_PRIORITY_LIST[1]
}

export function feedbackTypeToWorkItemType(type: FeedbackType): WorkItemType {
  if (type === 'BUG') return 'BUG'
  if (type === 'CONSULT') return 'OTHER'
  return 'REQ'
}

export function formatFeedbackDisplayCode(boardCode: string, seqNo: number): string {
  const prefix = boardCode.trim().toUpperCase()
  const num = String(seqNo).padStart(3, '0')
  return prefix ? `${prefix}-${num}` : `#${seqNo}`
}

// ==================== DTOs ====================

export interface WorkItemFeedbackRefDTO {
  id: number
  boardId: number
  boardName: string
  boardCode: string
  boardColor: string
  seqNo: number
  displayCode: string
  reporterName: string
  status: FeedbackStatus
  contentSummary: string
}

export interface CustomerFeedbackSectionDTO {
  id: number
  boardId: number
  name: string
  defaultProjectId: number | null
  defaultProject?: { id: number; name: string; color: string } | null
  sortOrder: number
  itemCount?: number
  pendingCount?: number
}

export interface CustomerFeedbackBoardStatsDTO {
  total: number
  pending: number
  confirmed: number
  confirmedUnlinked: number
  scheduled: number
  inProgress: number
  completed: number
  released: number
  deferred: number
  rejected: number
  resolutionRate: number
}

export interface CustomerFeedbackBoardDTO {
  id: number
  name: string
  code: string
  defaultProjectId: number | null
  defaultProject?: { id: number; name: string; color: string } | null
  ownerId: number | null
  owner?: { id: number; realName: string; username: string } | null
  color: string
  externalDocUrl: string | null
  autoReleaseOnWorkItemsDone: boolean
  shareEnabled: boolean
  shareToken: string | null
  hasSharePasscode: boolean
  /** 仅管理员可见，用于复制给客户 */
  sharePasscode?: string | null
  allowPublicSubmit: boolean
  sortOrder: number
  isArchived: boolean
  createdAt: string
  updatedAt: string
  sections: CustomerFeedbackSectionDTO[]
  stats: CustomerFeedbackBoardStatsDTO
  releaseCount: number
}

export interface FeedbackLinkedWorkItemDTO {
  linkId: number
  workItemId: number
  code: string
  projectId: number
  projectName: string
  projectColor: string
  moduleName: string
  type: WorkItemType
  description: string
  priority: WorkItemPriority
  status: WorkItemStatus
  sprintId: number | null
  sprintName: string | null
  ownerId: number | null
  ownerName: string | null
}

export interface CustomerFeedbackItemDTO {
  id: number
  boardId: number
  boardName: string
  boardCode: string
  boardColor: string
  sectionId: number | null
  sectionName: string | null
  seqNo: number
  displayCode: string
  moduleName: string
  reporterName: string
  reporterContact: string | null
  reportedAt: string
  type: FeedbackType
  content: string
  priority: WorkItemPriority
  status: FeedbackStatus
  autoSyncStatus: boolean
  plannedReleaseHint: string | null
  estimatedDays: number | null
  customerReply: string | null
  internalNote: string | null
  releaseId: number | null
  releaseVersion: string | null
  source: FeedbackSource
  closedAt: string | null
  sortOrder: number
  createdById: number | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
  linkedWorkItems: FeedbackLinkedWorkItemDTO[]
}

export interface CustomerFeedbackSummaryDTO {
  total: number
  pending: number
  confirmed: number
  confirmedUnlinked: number
  scheduled: number
  inProgress: number
  completed: number
  released: number
  deferred: number
  rejected: number
  resolutionRate: number
}

export interface CustomerFeedbackPagedResponse {
  items: CustomerFeedbackItemDTO[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
  summary: CustomerFeedbackSummaryDTO
}

export interface CustomerReleaseItemBriefDTO {
  id: number
  seqNo: number
  displayCode: string
  sectionName: string | null
  moduleName: string
  type: FeedbackType
  content: string
  reporterName: string
}

export interface CustomerReleaseDTO {
  id: number
  boardId: number
  version: string
  releasedAt: string
  summary: string
  createdById: number | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
  itemCount: number
  items: CustomerReleaseItemBriefDTO[]
}

export interface CustomerFeedbackLogDTO {
  id: number
  feedbackId: number
  operatorId: number | null
  operatorLabel: string
  action: string
  fieldName: string | null
  oldValue: string | null
  newValue: string | null
  createdAt: string
}

// ==================== Public Share Portal DTOs (Strict Allowlist) ====================

export interface PublicFeedbackBoardDTO {
  name: string
  code: string
  color: string
  allowPublicSubmit: boolean
  imageUploadEnabled: boolean
  sections: Array<{ id: number; name: string }>
  stats: {
    total: number
    pending: number
    confirmed: number
    scheduled: number
    inProgress: number
    completed: number
    released: number
    deferred: number
    rejected: number
    resolutionRate: number
  }
}

export interface PublicFeedbackItemDTO {
  id: number
  seqNo: number
  displayCode: string
  sectionId: number | null
  sectionName: string | null
  moduleName: string
  reporterName: string
  reportedAt: string
  type: FeedbackType
  content: string
  priority: WorkItemPriority
  status: FeedbackStatus
  plannedReleaseHint: string | null
  customerReply: string | null
  releaseId: number | null
  releaseVersion: string | null
  createdAt: string
  updatedAt: string
}

export interface PublicCustomerReleaseDTO {
  id: number
  version: string
  releasedAt: string
  summary: string
  itemCount: number
  items: Array<{
    id: number
    seqNo: number
    displayCode: string
    sectionName: string | null
    moduleName: string
    type: FeedbackType
    content: string
  }>
}

export interface PublicFeedbackPortalResponse {
  requiresPasscode: boolean
  boardName?: string
  boardColor?: string
  board?: PublicFeedbackBoardDTO
  items?: PublicFeedbackItemDTO[]
  releases?: PublicCustomerReleaseDTO[]
}

// ==================== Excel & Tencent Docs Import DTOs ====================

export interface TencentDocsAuthStatusDTO {
  configured: boolean
  source: 'db' | 'env' | 'none'
  tokenMask: string | null
  boundAt: string | null
  boundBy: string | null
}

export interface TencentDocsAuthStartDTO {
  code: string
  authUrl: string
  expiresInSeconds: number
}

export interface TencentDocsAuthPollDTO {
  status: 'pending' | 'ready' | 'expired' | 'error'
  message?: string
  authStatus?: TencentDocsAuthStatusDTO
}

export interface FeedbackImportSheetAnalysisDTO {
  sheetName: string
  kind: 'feedback' | 'release' | 'skipped'
  headerRow: number | null
  itemCount: number
  columns: Record<string, string>
  note?: string
}

export interface FeedbackImportPreviewItemDTO {
  tempKey: string
  sectionName: string
  moduleName: string
  reporterName: string
  content: string
  reportedAt: string
  type: FeedbackType
  priority: WorkItemPriority
  status: FeedbackStatus
  plannedReleaseHint?: string | null
  customerReply: string | null
  internalNote: string | null
  isDuplicate: boolean
}

export interface FeedbackImportPreviewReleaseDTO {
  tempKey: string
  version: string
  releasedAt: string
  summary: string
  isDuplicate: boolean
}

export interface FeedbackImportPreviewResponse {
  importId?: string
  fileName: string
  sourceType?: 'excel' | 'tencent_doc'
  docTitle?: string
  docUrl?: string
  docType?: string
  sheetAnalyses?: FeedbackImportSheetAnalysisDTO[]
  sections: Array<{ name: string; exists: boolean; itemCount: number }>
  items: FeedbackImportPreviewItemDTO[]
  releases: FeedbackImportPreviewReleaseDTO[]
  stats: {
    totalItems: number
    duplicateItems: number
    totalReleases: number
    duplicateReleases: number
    newSectionCount: number
  }
  warnings: string[]
}

export interface TencentDocsBatchAnalyzeDocDTO {
  inputUrl: string
  canonicalUrl: string
  fileId: string
  docTitle: string
  docType: string
  suggestedBoardName: string
  matchedBoard: { id: number; name: string; code: string } | null
  error: string | null
  preview: FeedbackImportPreviewResponse | null
}

export interface TencentDocsBatchAnalyzeResponse {
  importId?: string
  totalUrls: number
  successCount: number
  failedCount: number
  docs: TencentDocsBatchAnalyzeDocDTO[]
}

export interface TencentDocsBatchCommitBoardInput {
  mode: 'create' | 'append'
  boardId?: number | null
  boardName?: string
  defaultProjectId?: number | null
  autoReleaseOnWorkItemsDone?: boolean
  externalDocUrl?: string | null
  conflictStrategy: 'skip' | 'overwrite'
  items: Array<{
    sectionName: string
    moduleName: string
    reporterName: string
    content: string
    reportedAt: string
    type: FeedbackType
    priority: WorkItemPriority
    status: FeedbackStatus
    plannedReleaseHint?: string | null
    customerReply?: string | null
    internalNote?: string | null
  }>
  releases: Array<{ version: string; releasedAt: string; summary: string }>
}

export interface TencentDocsBatchCommitResultItemDTO {
  boardId: number
  boardName: string
  boardCode: string
  createdBoard: boolean
  createdSections: number
  createdItems: number
  updatedItems: number
  skippedItems: number
  createdReleases: number
  skippedReleases: number
}

export interface TencentDocsBatchCommitResponse {
  totalBoardsCreated: number
  totalBoardsUpdated: number
  totalItemsCreated: number
  totalItemsUpdated: number
  totalItemsSkipped: number
  totalReleasesCreated: number
  results: TencentDocsBatchCommitResultItemDTO[]
}
