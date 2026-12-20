import axios from 'axios'
import type {
  CustomerFeedbackBoardDTO,
  CustomerFeedbackBoardStatsDTO,
  CustomerFeedbackItemDTO,
  CustomerFeedbackLogDTO,
  CustomerFeedbackPagedResponse,
  CustomerFeedbackSectionDTO,
  CustomerReleaseDTO,
  FeedbackImportPreviewResponse,
  FeedbackSource,
  FeedbackStatus,
  FeedbackType,
  PublicFeedbackItemDTO,
  PublicFeedbackPortalResponse,
  TencentDocsAuthPollDTO,
  TencentDocsAuthStartDTO,
  TencentDocsAuthStatusDTO,
  TencentDocsBatchAnalyzeResponse,
  TencentDocsBatchCommitBoardInput,
  TencentDocsBatchCommitResponse,
  UploadedFileDTO,
  UploadedImageDTO,
  WorkItemDTO,
  WorkItemPriority,
  WorkItemType
} from '@proj-manager/shared'
import { apiClient } from './client'

export interface FeedbackItemQueryParams {
  boardId?: number
  boardIds?: number[]
  sectionId?: number | 'none'
  statuses?: FeedbackStatus[]
  types?: FeedbackType[]
  priorities?: WorkItemPriority[]
  reporter?: string
  moduleName?: string
  keyword?: string
  onlyUnlinked?: boolean
  source?: FeedbackSource
  releaseId?: number | 'none'
  sortBy?: 'default' | 'seqNo' | 'reportedAt' | 'priority' | 'status' | 'updatedAt'
  sortDir?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}

export interface CreateFeedbackBoardPayload {
  name: string
  code?: string
  defaultProjectId?: number | null
  ownerId?: number | null
  color?: string
  externalDocUrl?: string | null
  autoReleaseOnWorkItemsDone?: boolean
  shareEnabled?: boolean
  sharePasscode?: string | null
  allowPublicSubmit?: boolean
  sortOrder?: number
  sections?: Array<{ name: string; defaultProjectId?: number | null }>
}

export interface UpdateFeedbackBoardPayload extends Partial<Omit<CreateFeedbackBoardPayload, 'sections'>> {
  isArchived?: boolean
}

export interface CreateFeedbackItemPayload {
  boardId: number
  sectionId?: number | null
  moduleName?: string
  reporterName?: string
  reporterContact?: string | null
  reportedAt?: string
  type?: FeedbackType
  content: string
  priority?: WorkItemPriority
  status?: FeedbackStatus
  plannedReleaseHint?: string | null
  estimatedDays?: number | null
  customerReply?: string | null
  internalNote?: string | null
}

export interface UpdateFeedbackItemPayload {
  sectionId?: number | null
  moduleName?: string
  reporterName?: string
  reporterContact?: string | null
  reportedAt?: string
  type?: FeedbackType
  content?: string
  priority?: WorkItemPriority
  status?: FeedbackStatus
  autoSyncStatus?: boolean
  plannedReleaseHint?: string | null
  estimatedDays?: number | null
  customerReply?: string | null
  internalNote?: string | null
  releaseId?: number | null
}

export interface ConvertTaskPayload {
  projectId: number
  moduleName?: string
  type: WorkItemType
  description: string
  priority: WorkItemPriority
  ownerId?: number | null
  sprintId?: number | null
  remark?: string | null
}

export const feedbackApi = {
  async summary() {
    const { data } = await apiClient.get<{
      totalBoards: number
      pendingCount: number
      confirmedUnlinkedCount: number
    }>('/feedback/summary')
    return data
  },

  async listBoards(includeArchived = false) {
    const { data } = await apiClient.get<{
      items: CustomerFeedbackBoardDTO[]
      globalStats: CustomerFeedbackBoardStatsDTO
    }>('/feedback/boards', { params: { includeArchived } })
    return data
  },

  async createBoard(payload: CreateFeedbackBoardPayload) {
    const { data } = await apiClient.post<{ board: CustomerFeedbackBoardDTO }>(
      '/feedback/boards',
      payload
    )
    return data.board
  },

  async updateBoard(id: number, payload: UpdateFeedbackBoardPayload) {
    const { data } = await apiClient.patch<{ board: CustomerFeedbackBoardDTO }>(
      `/feedback/boards/${id}`,
      payload
    )
    return data.board
  },

  async resetShareToken(id: number) {
    const { data } = await apiClient.post<{ shareToken: string }>(
      `/feedback/boards/${id}/reset-share-token`
    )
    return data.shareToken
  },

  async removeBoard(id: number, force = false) {
    await apiClient.delete(`/feedback/boards/${id}`, {
      params: force ? { force: 'true' } : undefined
    })
  },

  async createSection(
    boardId: number,
    payload: { name: string; defaultProjectId?: number | null; sortOrder?: number }
  ) {
    const { data } = await apiClient.post<{ section: CustomerFeedbackSectionDTO }>(
      `/feedback/boards/${boardId}/sections`,
      payload
    )
    return data.section
  },

  async updateSection(
    id: number,
    payload: { name?: string; defaultProjectId?: number | null; sortOrder?: number }
  ) {
    const { data } = await apiClient.patch<{ section: CustomerFeedbackSectionDTO }>(
      `/feedback/sections/${id}`,
      payload
    )
    return data.section
  },

  async removeSection(id: number) {
    await apiClient.delete(`/feedback/sections/${id}`)
  },

  async boardFacets(boardId: number) {
    const { data } = await apiClient.get<{ modules: string[]; reporters: string[] }>(
      `/feedback/boards/${boardId}/facets`
    )
    return data
  },

  async listItems(params: FeedbackItemQueryParams = {}) {
    const query: Record<string, string | number | boolean> = {}
    if (params.boardId !== undefined) query.boardId = params.boardId
    if (params.boardIds?.length) query.boardIds = params.boardIds.join(',')
    if (params.sectionId !== undefined) query.sectionId = params.sectionId
    if (params.statuses?.length) query.statuses = params.statuses.join(',')
    if (params.types?.length) query.types = params.types.join(',')
    if (params.priorities?.length) query.priorities = params.priorities.join(',')
    if (params.reporter?.trim()) query.reporter = params.reporter.trim()
    if (params.moduleName?.trim()) query.moduleName = params.moduleName.trim()
    if (params.keyword?.trim()) query.keyword = params.keyword.trim()
    if (params.onlyUnlinked) query.onlyUnlinked = true
    if (params.source) query.source = params.source
    if (params.releaseId !== undefined) query.releaseId = params.releaseId
    if (params.sortBy && params.sortBy !== 'default') query.sortBy = params.sortBy
    if (params.sortDir) query.sortDir = params.sortDir
    if (params.page !== undefined) query.page = params.page
    if (params.pageSize !== undefined) query.pageSize = params.pageSize

    const { data } = await apiClient.get<CustomerFeedbackPagedResponse>('/feedback/items', {
      params: query
    })
    return data
  },

  async createItem(payload: CreateFeedbackItemPayload) {
    const { data } = await apiClient.post<{ item: CustomerFeedbackItemDTO }>(
      '/feedback/items',
      payload
    )
    return data.item
  },

  async batchCreateItems(payload: {
    boardId: number
    sectionId?: number | null
    items: Array<Omit<CreateFeedbackItemPayload, 'boardId' | 'sectionId'>>
  }) {
    const { data } = await apiClient.post<{ items: CustomerFeedbackItemDTO[]; count: number }>(
      '/feedback/items/batch-create',
      payload
    )
    return data
  },

  async updateItem(id: number, payload: UpdateFeedbackItemPayload) {
    const { data } = await apiClient.patch<{ item: CustomerFeedbackItemDTO }>(
      `/feedback/items/${id}`,
      payload
    )
    return data.item
  },

  async batchUpdateItems(
    ids: number[],
    dataPayload: Partial<{
      sectionId: number | null
      priority: WorkItemPriority
      type: FeedbackType
      status: FeedbackStatus
      plannedReleaseHint: string | null
      customerReply: string | null
    }>
  ) {
    const { data } = await apiClient.post<{
      items: CustomerFeedbackItemDTO[]
      count: number
      updatedCount?: number
    }>(
      '/feedback/items/batch-update',
      { ids, data: dataPayload }
    )
    return data
  },

  async removeItem(id: number) {
    await apiClient.delete(`/feedback/items/${id}`)
  },

  async batchDeleteItems(ids: number[]) {
    const { data } = await apiClient.post<{ deletedCount: number }>('/feedback/items/batch-delete', {
      ids
    })
    return data
  },

  async itemLogs(id: number) {
    const { data } = await apiClient.get<{ logs: CustomerFeedbackLogDTO[] }>(
      `/feedback/items/${id}/logs`
    )
    return data.logs
  },

  async convertToWorkItems(
    id: number,
    payload: { plannedReleaseHint?: string | null; tasks: ConvertTaskPayload[] }
  ) {
    const { data } = await apiClient.post<{
      feedback: CustomerFeedbackItemDTO
      workItems: WorkItemDTO[]
    }>(`/feedback/items/${id}/convert`, payload)
    return data
  },

  async batchConvertToWorkItems(payload: {
    ids: number[]
    fallbackProjectId?: number | null
    sprintId?: number | null
    ownerId?: number | null
    plannedReleaseHint?: string | null
    skipAlreadyLinked?: boolean
  }) {
    const { data } = await apiClient.post<{ createdCount: number; skippedCount: number }>(
      '/feedback/items/batch-convert',
      payload
    )
    return data
  },

  async linkWorkItem(feedbackId: number, workItemId: number) {
    const { data } = await apiClient.post<{ item: CustomerFeedbackItemDTO }>(
      `/feedback/items/${feedbackId}/links`,
      { workItemId }
    )
    return data.item
  },

  async unlinkWorkItem(feedbackId: number, workItemId: number) {
    const { data } = await apiClient.delete<{ item: CustomerFeedbackItemDTO }>(
      `/feedback/items/${feedbackId}/links/${workItemId}`
    )
    return data.item
  },

  async listReleases(boardId: number) {
    const { data } = await apiClient.get<{ items: CustomerReleaseDTO[] }>(
      `/feedback/boards/${boardId}/releases`
    )
    return data.items
  },

  async createRelease(
    boardId: number,
    payload: { version: string; releasedAt?: string; summary: string; feedbackItemIds: number[] }
  ) {
    const { data } = await apiClient.post<{ release: CustomerReleaseDTO }>(
      `/feedback/boards/${boardId}/releases`,
      payload
    )
    return data.release
  },

  async updateRelease(
    id: number,
    payload: {
      version?: string
      releasedAt?: string
      summary?: string
      feedbackItemIds?: number[]
    }
  ) {
    const { data } = await apiClient.patch<{ release: CustomerReleaseDTO }>(
      `/feedback/releases/${id}`,
      payload
    )
    return data.release
  },

  async removeRelease(id: number) {
    await apiClient.delete(`/feedback/releases/${id}`)
  },

  async tencentDocsAuthStatus() {
    const { data } = await apiClient.get<{ authStatus: TencentDocsAuthStatusDTO }>(
      '/feedback/tencent-docs/auth/status'
    )
    return data.authStatus
  },

  async startTencentDocsAuth() {
    const { data } = await apiClient.post<TencentDocsAuthStartDTO>('/feedback/tencent-docs/auth/start')
    return data
  },

  async pollTencentDocsAuth(code: string) {
    const { data } = await apiClient.post<TencentDocsAuthPollDTO>(
      '/feedback/tencent-docs/auth/poll',
      { code },
      { silentError: true }
    )
    return data
  },

  async saveTencentDocsToken(token: string) {
    const { data } = await apiClient.put<{ authStatus: TencentDocsAuthStatusDTO }>(
      '/feedback/tencent-docs/auth/token',
      { token }
    )
    return data.authStatus
  },

  async clearTencentDocsToken() {
    await apiClient.delete('/feedback/tencent-docs/auth/token')
  },

  async previewTencentDocImport(boardId: number, url?: string) {
    const { data } = await apiClient.post<FeedbackImportPreviewResponse>(
      `/feedback/boards/${boardId}/import/tencent-doc/preview`,
      { url: url?.trim() || undefined },
      { timeout: 120000 }
    )
    return data
  },

  async analyzeTencentDocsBatch(payload: { text?: string; urls?: string[] }) {
    const { data } = await apiClient.post<TencentDocsBatchAnalyzeResponse>(
      '/feedback/import/tencent-docs/analyze',
      payload,
      { timeout: 120000 }
    )
    return data
  },

  async commitTencentDocsBatch(boards: TencentDocsBatchCommitBoardInput[], importId?: string) {
    const { data } = await apiClient.post<TencentDocsBatchCommitResponse>(
      '/feedback/import/tencent-docs/commit',
      { importId, boards },
      { timeout: 120000 }
    )
    return data
  },

  async previewImport(boardId: number, file: File) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await apiClient.post<FeedbackImportPreviewResponse>(
      `/feedback/boards/${boardId}/import/preview`,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 }
    )
    return data
  },

  async commitImport(
    boardId: number,
    payload: {
      importId?: string
      conflictStrategy: 'skip' | 'overwrite'
      externalDocUrl?: string | null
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
  ) {
    const { data } = await apiClient.post<{
      summary: {
        createdSections: number
        createdItems: number
        updatedItems: number
        skippedItems: number
        createdReleases: number
        skippedReleases: number
      }
    }>(`/feedback/boards/${boardId}/import/commit`, payload, { timeout: 120000 })
    return data.summary
  },

  async downloadExcel(
    boardId: number,
    params: { mode?: 'customer' | 'internal'; sectionId?: number; statuses?: FeedbackStatus[] } = {}
  ) {
    const query: Record<string, string | number> = {}
    if (params.mode) query.mode = params.mode
    if (params.sectionId) query.sectionId = params.sectionId
    if (params.statuses?.length) query.statuses = params.statuses.join(',')

    const response = await apiClient.get(`/feedback/boards/${boardId}/export`, {
      params: query,
      responseType: 'blob'
    })
    const disposition = response.headers['content-disposition'] as string | undefined
    const match = disposition?.match(/filename\*=UTF-8''(.+)/i)
    const fileName = match ? decodeURIComponent(match[1]) : '客户需求反馈.xlsx'

    const url = URL.createObjectURL(new Blob([response.data]))
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    URL.revokeObjectURL(url)
  }
}

// Standalone anonymous client for public share portal (never sends pm_token, never redirects to /login)
const publicClient = axios.create({
  baseURL: '/api',
  timeout: 30000
})

export const publicFeedbackApi = {
  async fetchPortal(token: string, passcode?: string) {
    const { data } = await publicClient.get<PublicFeedbackPortalResponse>(
      `/public/feedback/${encodeURIComponent(token)}`,
      {
        headers: passcode ? { 'x-share-passcode': passcode } : undefined
      }
    )
    return data
  },

  async verifyPasscode(token: string, passcode: string) {
    const { data } = await publicClient.post<{ verified: boolean }>(
      `/public/feedback/${encodeURIComponent(token)}/verify`,
      { passcode }
    )
    return data.verified
  },

  async submitFeedback(
    token: string,
    payload: {
      sectionId?: number | null
      moduleName?: string
      reporterName: string
      reporterContact?: string | null
      type: FeedbackType
      priority: WorkItemPriority
      content: string
    },
    passcode?: string
  ) {
    const { data } = await publicClient.post<{ item: PublicFeedbackItemDTO }>(
      `/public/feedback/${encodeURIComponent(token)}/submit`,
      payload,
      {
        headers: passcode ? { 'x-share-passcode': passcode } : undefined
      }
    )
    return data.item
  },

  async uploadImage(token: string, file: File, passcode?: string) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await publicClient.post<UploadedImageDTO>(
      `/public/feedback/${encodeURIComponent(token)}/upload-image`,
      form,
      {
        headers: {
          'Content-Type': 'multipart/form-data',
          ...(passcode ? { 'x-share-passcode': passcode } : {})
        }
      }
    )
    return data
  },

  async uploadFile(token: string, file: File, passcode?: string) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await publicClient.post<UploadedFileDTO>(
      `/public/feedback/${encodeURIComponent(token)}/upload-file`,
      form,
      {
        timeout: 60000,
        headers: {
          'Content-Type': 'multipart/form-data',
          ...(passcode ? { 'x-share-passcode': passcode } : {})
        }
      }
    )
    return data
  }
}
