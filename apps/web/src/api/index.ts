import type {
  CarryOverRecordDTO,
  HuaweiObsAccessMode,
  HuaweiObsAcl,
  HuaweiObsConfigDTO,
  HuaweiObsConfigUpdatePayload,
  HuaweiObsTestResultDTO,
  LoginConfigDTO,
  LoginLogPagedResponse,
  LoginLogSummaryDTO,
  LoginType,
  OperationLogPagedResponse,
  PermissionCode,
  ProjectCategory,
  ProjectDTO,
  ReturnWorkItemsToFeedbackResult,
  RoleDTO,
  RoleMemberDTO,
  SliderCaptchaChallengeDTO,
  SliderCaptchaVerifyPayload,
  SliderCaptchaVerifyResultDTO,
  SprintDeleteWorkItemAction,
  SprintDTO,
  SprintPagedResponse,
  SprintStatus,
  StorageObsConfigItemDTO,
  StorageObsConfigUpsertPayload,
  UploadedFileDTO,
  UploadedImageDTO,
  UserDTO,
  UserEffectivePermissionsDTO,
  UserRole,
  WorkItemDTO,
  WorkItemLogDTO,
  WorkItemMetaConfig,
  WorkItemPriority,
  WorkItemStatus,
  WorkItemType,
  WorkbenchOverviewDTO,
  YunxiaoBindingSummaryDTO,
  YunxiaoBranchDTO,
  YunxiaoChangeRequestDTO,
  YunxiaoCodeGroupDTO,
  YunxiaoCommitDTO,
  YunxiaoEnterpriseConfigDTO,
  YunxiaoEnterpriseConfigItemDTO,
  YunxiaoEnterpriseConfigUpsertPayload,
  YunxiaoOrganizationDTO,
  YunxiaoPipelineDetailDTO,
  YunxiaoPipelineDTO,
  YunxiaoPipelineGroupDTO,
  YunxiaoPipelineJobLogDTO,
  YunxiaoPipelineRunDetailDTO,
  YunxiaoPipelineRunSummaryDTO,
  YunxiaoRepoDTO,
  YunxiaoUserProfileDTO
} from '@proj-manager/shared'
import { apiClient } from './client'

// Auth
export const authApi = {
  async loginConfig() {
    const { data } = await apiClient.get<LoginConfigDTO>('/auth/login-config', {
      silentError: true
    })
    return data
  },
  async captchaChallenge() {
    const { data } = await apiClient.post<SliderCaptchaChallengeDTO>(
      '/auth/captcha/challenge',
      {},
      { silentError: true }
    )
    return data
  },
  async captchaVerify(payload: SliderCaptchaVerifyPayload) {
    const { data } = await apiClient.post<SliderCaptchaVerifyResultDTO>(
      '/auth/captcha/verify',
      payload,
      { silentError: true }
    )
    return data
  },
  async login(payload: { username: string; password: string; captchaToken?: string }) {
    const { data } = await apiClient.post<{ token: string; user: UserDTO }>(
      '/auth/login',
      payload,
      { silentError: true }
    )
    return data
  },
  async logout() {
    await apiClient.post('/auth/logout').catch(() => {})
  },
  async me() {
    const { data } = await apiClient.get<{ user: UserDTO }>('/auth/me')
    return data.user
  },
  async changePassword(payload: { oldPassword: string; newPassword: string }) {
    const { data } = await apiClient.put<{ message: string }>('/auth/password', payload)
    return data
  },
  async updateProfile(payload: { realName: string }) {
    const { data } = await apiClient.put<{ user: UserDTO }>('/auth/profile', payload)
    return data.user
  }
}

// Users
export const userApi = {
  async list(includeInactive = false) {
    const { data } = await apiClient.get<{ items: UserDTO[] }>('/users', {
      params: { includeInactive }
    })
    return data.items
  },
  async suggestUsername(realName: string) {
    const { data } = await apiClient.get<{ username: string }>('/users/suggest-username', {
      params: { realName }
    })
    return data.username
  },
  async create(payload: {
    username?: string
    realName: string
    password?: string
    role?: UserRole
    roleIds?: number[]
  }) {
    const { data } = await apiClient.post<{ user: UserDTO; initialPassword: string }>(
      '/users',
      payload
    )
    return data
  },
  async update(
    id: number,
    payload: {
      username?: string
      realName?: string
      role?: UserRole
      roleIds?: number[]
      isActive?: boolean
    }
  ) {
    const { data } = await apiClient.patch<{ user: UserDTO }>(`/users/${id}`, payload)
    return data.user
  },
  async getPermissions(id: number) {
    const { data } = await apiClient.get<UserEffectivePermissionsDTO>(`/users/${id}/permissions`)
    return data
  },
  async resetPassword(id: number, password?: string) {
    const { data } = await apiClient.post<{ message: string; newPassword: string }>(
      `/users/${id}/reset-password`,
      password ? { password } : {}
    )
    return data
  }
}

// Roles & RBAC Permissions
export const roleApi = {
  async list() {
    const { data } = await apiClient.get<{ items: RoleDTO[] }>('/roles')
    return data.items
  },
  async create(payload: {
    name: string
    code?: string
    description?: string | null
    color?: string
    sortOrder?: number
    copyFromRoleId?: number | null
    permissions?: PermissionCode[]
  }) {
    const { data } = await apiClient.post<{ role: RoleDTO }>('/roles', payload)
    return data.role
  },
  async update(
    id: number,
    payload: {
      name?: string
      description?: string | null
      color?: string
      sortOrder?: number
    }
  ) {
    const { data } = await apiClient.patch<{ role: RoleDTO }>(`/roles/${id}`, payload)
    return data.role
  },
  async updatePermissions(id: number, permissions: PermissionCode[]) {
    const { data } = await apiClient.put<{ role: RoleDTO }>(`/roles/${id}/permissions`, {
      permissions
    })
    return data.role
  },
  async resetDefault(id: number) {
    const { data } = await apiClient.post<{ role: RoleDTO }>(`/roles/${id}/reset-default`)
    return data.role
  },
  async remove(id: number) {
    const { data } = await apiClient.delete<{ message: string }>(`/roles/${id}`)
    return data
  },
  async listMembers(id: number) {
    const { data } = await apiClient.get<{ items: RoleMemberDTO[] }>(`/roles/${id}/members`)
    return data.items
  },
  async addMembers(id: number, userIds: number[]) {
    const { data } = await apiClient.post<{ addedCount: number }>(`/roles/${id}/members`, {
      userIds
    })
    return data
  },
  async removeMember(id: number, userId: number) {
    const { data } = await apiClient.delete<{ message: string }>(`/roles/${id}/members/${userId}`)
    return data
  }
}

// Projects
export interface ApiTokenDTO {
  id: number
  name: string
  note: string
  prefix: string
  masked: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

export const apiTokenApi = {
  async list() {
    const { data } = await apiClient.get<{ items: ApiTokenDTO[] }>('/api-tokens')
    return data.items
  },
  async create(payload: { name: string; note?: string; expiresInDays?: number }) {
    const { data } = await apiClient.post<{ token: string; item: ApiTokenDTO }>('/api-tokens', payload)
    return data
  },
  async revoke(id: number) {
    const { data } = await apiClient.delete<{ message: string }>(`/api-tokens/${id}`)
    return data
  }
}

export const workItemMetaApi = {
  async get() {
    const { data } = await apiClient.get<WorkItemMetaConfig>('/work-item-meta')
    return data
  },
  async save(payload: WorkItemMetaConfig) {
    const { data } = await apiClient.put<{ message: string; config: WorkItemMetaConfig }>(
      '/work-item-meta',
      payload
    )
    return data
  },
  async usage(code: string, field: 'type' | 'status') {
    const { data } = await apiClient.get<{ code: string; field: string; count: number }>(
      '/work-item-meta/usage',
      { params: { code, field } }
    )
    return data.count
  }
}

export const projectApi = {
  async list(includeArchived = false) {
    const { data } = await apiClient.get<{ items: ProjectDTO[] }>('/projects', {
      params: { includeArchived }
    })
    return data.items
  },
  async listModules() {
    const { data } = await apiClient.get<{ modulesByProject: Record<number, string[]> }>(
      '/projects/modules'
    )
    return data.modulesByProject
  },
  async create(payload: {
    name: string
    category: ProjectCategory
    color: string
    sortOrder?: number
    dingtalkWebhook?: string | null
    dingtalkSecret?: string | null
  }) {
    const { data } = await apiClient.post<{ project: ProjectDTO }>('/projects', payload)
    return data.project
  },
  async update(
    id: number,
    payload: Partial<{
      name: string
      category: ProjectCategory
      color: string
      sortOrder: number
      isArchived: boolean
      dingtalkWebhook: string | null
      dingtalkSecret: string | null
    }>
  ) {
    const { data } = await apiClient.patch<{ project: ProjectDTO }>(`/projects/${id}`, payload)
    return data.project
  },
  async remove(id: number) {
    await apiClient.delete(`/projects/${id}`)
  }
}

// Sprints
export interface SprintQueryParams {
  keyword?: string
  statuses?: SprintStatus[]
  year?: string
  sortBy?: 'startDate' | 'name' | 'status' | 'total' | 'completionRate' | 'createdAt'
  sortDir?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}

export const sprintApi = {
  async list() {
    const { data } = await apiClient.get<{ items: SprintDTO[] }>('/sprints')
    return data.items
  },
  async listPaged(params: SprintQueryParams = {}) {
    const query: Record<string, string | number | boolean> = {
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 10,
      includeSummary: true
    }
    if (params.keyword?.trim()) query.keyword = params.keyword.trim()
    if (params.statuses?.length) query.statuses = params.statuses.join(',')
    if (params.year) query.year = params.year
    if (params.sortBy) query.sortBy = params.sortBy
    if (params.sortDir) query.sortDir = params.sortDir

    const { data } = await apiClient.get<SprintPagedResponse>('/sprints', { params: query })
    return data
  },
  async create(payload: {
    name: string
    startDate: string
    endDate: string
    status?: SprintStatus
    goal?: string | null
  }) {
    const { data } = await apiClient.post<{ sprint: SprintDTO }>('/sprints', payload)
    return data.sprint
  },
  async update(
    id: number,
    payload: Partial<{
      name: string
      startDate: string
      endDate: string
      status: SprintStatus
      goal: string | null
    }>
  ) {
    const { data } = await apiClient.patch<{ sprint: SprintDTO }>(`/sprints/${id}`, payload)
    return data.sprint
  },
  async remove(id: number, workItemAction?: SprintDeleteWorkItemAction) {
    const { data } = await apiClient.delete<{
      message: string
      affectedWorkItems: number
      workItemAction: SprintDeleteWorkItemAction
    }>(`/sprints/${id}`, {
      params: workItemAction ? { workItemAction } : undefined
    })
    return data
  },
  async carryOverPreview(id: number) {
    const { data } = await apiClient.get<{
      sourceSprint: SprintDTO
      unfinishedItems: WorkItemDTO[]
      candidateSprints: SprintDTO[]
      suggestedNextSprint: { name: string; startDate: string; endDate: string }
    }>(`/sprints/${id}/carry-over-preview`)
    return data
  },
  async executeCarryOver(
    id: number,
    payload: {
      workItemIds: number[]
      targetSprintId?: number
      newSprint?: { name: string; startDate: string; endDate: string; goal?: string }
      activateTarget?: boolean
      closeSource?: boolean
    }
  ) {
    const { data } = await apiClient.post<{ movedCount: number; targetSprint: SprintDTO | null }>(
      `/sprints/${id}/carry-over`,
      payload
    )
    return data
  },
  async carryOverRecords(id: number) {
    const { data } = await apiClient.get<{ items: CarryOverRecordDTO[] }>(
      `/sprints/${id}/carry-over-records`
    )
    return data.items
  }
}

// Work Items
export interface WorkItemQueryParams {
  sprintId?: number | 'unscheduled' | 'scheduled'
  sprintIds?: Array<number | 'unscheduled'>
  backlogTab?: 'all' | 'unscheduled' | 'active' | 'done'
  projectIds?: number[]
  moduleNames?: string[]
  types?: WorkItemType[]
  priorities?: WorkItemPriority[]
  ownerIds?: Array<number | 'unassigned'>
  statuses?: WorkItemStatus[]
  keyword?: string
  onlyCarriedOver?: boolean
  onlyMine?: boolean
  year?: string
  month?: string
  page?: number
  pageSize?: number
  sortBy?: 'default' | 'code' | 'priority' | 'status' | 'project' | 'sprint' | 'updatedAt' | 'createdAt'
  sortDir?: 'asc' | 'desc'
}

export interface WorkItemPagedResponse {
  items: WorkItemDTO[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
  summary: {
    total: number
    released: number
    completed: number
    pendingRelease: number
    inProgress: number
    notStarted: number
    unscheduled: number
    carriedOver: number
    completionRate: number
    releaseRate: number
    byProject: Array<{ projectId: number; name: string; color: string; total: number; done: number }>
    byOwner: Array<{ ownerId: number | null; name: string; total: number; done: number }>
  }
  facets: {
    years: string[]
    months: string[]
  }
}

export interface CreateWorkItemPayload {
  projectId: number
  moduleName?: string
  type?: WorkItemType
  description: string
  priority?: WorkItemPriority
  ownerId?: number | null
  sprintId?: number | null
  status?: WorkItemStatus
  remark?: string | null
}

function serializeWorkItemParams(params: WorkItemQueryParams) {
  const query: Record<string, string | number | boolean> = {}
  if (params.sprintId !== undefined) query.sprintId = params.sprintId
  if (params.sprintIds?.length) query.sprintIds = params.sprintIds.join(',')
  if (params.backlogTab && params.backlogTab !== 'all') query.backlogTab = params.backlogTab
  if (params.projectIds?.length) query.projectIds = params.projectIds.join(',')
  if (params.moduleNames?.length) query.moduleNames = params.moduleNames.join(',')
  if (params.types?.length) query.types = params.types.join(',')
  if (params.priorities?.length) query.priorities = params.priorities.join(',')
  if (params.ownerIds?.length) query.ownerIds = params.ownerIds.join(',')
  if (params.statuses?.length) query.statuses = params.statuses.join(',')
  if (params.keyword?.trim()) query.keyword = params.keyword.trim()
  if (params.onlyCarriedOver) query.onlyCarriedOver = true
  if (params.onlyMine) query.onlyMine = true
  if (params.year) query.year = params.year
  if (params.month) query.month = params.month
  if (params.page !== undefined) query.page = params.page
  if (params.pageSize !== undefined) query.pageSize = params.pageSize
  if (params.sortBy && params.sortBy !== 'default') query.sortBy = params.sortBy
  if (params.sortDir) query.sortDir = params.sortDir
  return query
}

export const workItemApi = {
  async get(id: number) {
    const { data } = await apiClient.get<{ item: WorkItemDTO }>(`/work-items/${id}`)
    return data.item
  },
  async list(params: WorkItemQueryParams = {}) {
    const query = serializeWorkItemParams(params)
    const { data } = await apiClient.get<{ items: WorkItemDTO[] }>('/work-items', { params: query })
    return data.items
  },
  async listPaged(params: WorkItemQueryParams = {}) {
    const query = {
      ...serializeWorkItemParams(params),
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 50,
      includeSummary: true
    }
    const { data } = await apiClient.get<WorkItemPagedResponse>('/work-items', { params: query })
    return data
  },
  async create(payload: CreateWorkItemPayload) {
    const { data } = await apiClient.post<{ item: WorkItemDTO }>('/work-items', payload)
    return data.item
  },
  async batchCreate(items: CreateWorkItemPayload[]) {
    const { data } = await apiClient.post<{ items: WorkItemDTO[]; count: number }>(
      '/work-items/batch-create',
      { items }
    )
    return data
  },
  async update(id: number, payload: Partial<CreateWorkItemPayload> & { sortOrder?: number }) {
    const { data } = await apiClient.patch<{ item: WorkItemDTO }>(`/work-items/${id}`, payload)
    return data.item
  },
  async batchUpdate(
    ids: number[],
    payload: Partial<{
      projectId: number
      priority: WorkItemPriority
      ownerId: number | null
      sprintId: number | null
      status: WorkItemStatus
    }>
  ) {
    const { data } = await apiClient.post<{ items: WorkItemDTO[]; count: number }>(
      '/work-items/batch-update',
      { ids, data: payload }
    )
    return data
  },
  async remove(id: number) {
    await apiClient.delete(`/work-items/${id}`)
  },
  async batchDelete(ids: number[]) {
    const { data } = await apiClient.post<{ deletedCount: number }>('/work-items/batch-delete', {
      ids
    })
    return data
  },
  async returnToFeedback(ids: number[]) {
    const { data } = await apiClient.post<ReturnWorkItemsToFeedbackResult>(
      '/work-items/return-to-feedback',
      { ids }
    )
    return data
  },
  async logs(id: number) {
    const { data } = await apiClient.get<{
      logs: WorkItemLogDTO[]
      carryOvers: Array<{
        id: number
        fromSprintName: string
        toSprintName: string
        statusAtCarry: WorkItemStatus
        operatorName: string
        carriedAt: string
      }>
    }>(`/work-items/${id}/logs`)
    return data
  }
}

// Excel & Reports
export interface ExcelPreviewResponse {
  importId: string
  fileName: string
  detectedMonth: string
  sprints: Array<{
    sheetKey: string
    suggestedName: string
    suggestedStartDate: string
    suggestedEndDate: string
    itemCount: number
  }>
  projects: Array<{ name: string; exists: boolean }>
  members: Array<{ realName: string; exists: boolean; suggestedUsername: string }>
  items: Array<{
    tempKey: string
    code: string
    projectName: string
    moduleName: string
    type: WorkItemType
    description: string
    priority: WorkItemPriority
    ownerName: string | null
    sprintSheetKey: string | null
    status: WorkItemStatus
    remark: string | null
    isDuplicateCode: boolean
    sourceSheets: string[]
  }>
  stats: {
    totalItems: number
    duplicateCount: number
    newProjectCount: number
    newMemberCount: number
    scheduledCount: number
    unscheduledCount: number
  }
  warnings: string[]
}

export const excelApi = {
  async previewImport(file: File) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await apiClient.post<ExcelPreviewResponse>('/excel/import/preview', form, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
    return data
  },
  async commitImport(payload: {
    importId: string
    conflictStrategy: 'skip' | 'overwrite'
    autoCreateMembers: boolean
    activeSprintKey?: string | null
    sprints: Array<{
      sheetKey: string
      name: string
      startDate: string
      endDate: string
      status?: SprintStatus
    }>
    members: Array<{ realName: string; username: string }>
    items: ExcelPreviewResponse['items']
  }) {
    const { data } = await apiClient.post<{
      summary: {
        createdProjects: number
        createdMembers: number
        createdSprints: number
        createdItems: number
        updatedItems: number
        skippedItems: number
      }
    }>('/excel/import/commit', payload)
    return data.summary
  },
  async downloadExcel(params: { sprintId?: number | 'unscheduled'; projectIds?: number[] }) {
    const query: Record<string, string | number> = {}
    if (params.sprintId !== undefined) query.sprintId = params.sprintId
    if (params.projectIds?.length) query.projectIds = params.projectIds.join(',')

    const response = await apiClient.get('/excel/export', {
      params: query,
      responseType: 'blob'
    })
    const disposition = response.headers['content-disposition'] as string | undefined
    const match = disposition?.match(/filename\*=UTF-8''(.+)/i)
    const fileName = match ? decodeURIComponent(match[1]) : '需求排期导出.xlsx'

    const url = URL.createObjectURL(new Blob([response.data]))
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    URL.revokeObjectURL(url)
  },
  async generateReport(payload: {
    sprintId?: number | 'unscheduled' | 'all'
    projectIds?: number[]
    groupBy: 'project' | 'owner'
    range: 'today' | 'week' | 'all'
    title?: string
  }) {
    const { data } = await apiClient.post<{ markdown: string; count: number }>(
      '/excel/export-report',
      payload
    )
    return data
  }
}

// Analytics
export interface AnalyticsOverview {
  selectedSprintId: number | null
  kpi: {
    total: number
    released: number
    completed: number
    pendingRelease: number
    inProgress: number
    notStarted: number
    carriedOver: number
    completionRate: number
    releaseRate: number
  }
  statusDistribution: Array<{ status: WorkItemStatus; label: string; color: string; count: number }>
  projectBreakdown: Array<{
    projectId: number
    projectName: string
    color: string
    total: number
    done: number
    released: number
    inProgress: number
    pending: number
  }>
  memberWorkload: Array<{
    ownerId: number | null
    ownerName: string
    total: number
    released: number
    completed: number
    pendingRelease: number
    inProgress: number
    notStarted: number
  }>
  sprintTrend: Array<{
    sprintId: number
    sprintName: string
    period: string
    planned: number
    done: number
    released: number
    carriedOut: number
  }>
}

export const analyticsApi = {
  async overview(sprintId?: number | 'all') {
    const { data } = await apiClient.get<AnalyticsOverview>('/analytics/overview', {
      params: sprintId ? { sprintId } : undefined
    })
    return data
  }
}

// Yunxiao (Codeup + Flow OpenAPI)
export const yunxiaoApi = {
  async getConfig() {
    const { data } = await apiClient.get<{
      config: YunxiaoEnterpriseConfigDTO
      binding: YunxiaoBindingSummaryDTO | null
    }>('/yunxiao/config')
    return data
  },
  async updateConfig(payload: YunxiaoEnterpriseConfigDTO) {
    const { data } = await apiClient.put<{ config: YunxiaoEnterpriseConfigDTO }>(
      '/yunxiao/config',
      payload
    )
    return data.config
  },
  async listConfigs() {
    const { data } = await apiClient.get<{ items: YunxiaoEnterpriseConfigItemDTO[] }>('/yunxiao/configs')
    return data.items
  },
  async createConfig(payload: YunxiaoEnterpriseConfigUpsertPayload) {
    const { data } = await apiClient.post<{ item: YunxiaoEnterpriseConfigItemDTO }>(
      '/yunxiao/configs',
      payload
    )
    return data.item
  },
  async updateConfigItem(id: number, payload: Partial<YunxiaoEnterpriseConfigUpsertPayload>) {
    const { data } = await apiClient.patch<{ item: YunxiaoEnterpriseConfigItemDTO }>(
      `/yunxiao/configs/${id}`,
      payload
    )
    return data.item
  },
  async setPrimaryConfig(id: number) {
    const { data } = await apiClient.post<{ item: YunxiaoEnterpriseConfigItemDTO }>(
      `/yunxiao/configs/${id}/set-primary`
    )
    return data.item
  },
  async deleteConfigItem(id: number) {
    const { data } = await apiClient.delete<{ message: string }>(`/yunxiao/configs/${id}`)
    return data
  },
  async verifyBinding(token: string) {
    const { data } = await apiClient.post<{
      profile: YunxiaoUserProfileDTO
      organizations: YunxiaoOrganizationDTO[]
    }>('/yunxiao/binding/verify', { token })
    return data
  },
  async reverifyBinding() {
    const { data } = await apiClient.post<{
      binding: YunxiaoBindingSummaryDTO
      profile: YunxiaoUserProfileDTO
      organizations: YunxiaoOrganizationDTO[]
    }>('/yunxiao/binding/reverify')
    return data
  },
  async saveBinding(payload: { token?: string; orgId: string; orgName?: string | null }) {
    const { data } = await apiClient.put<{
      binding: YunxiaoBindingSummaryDTO
      profile: YunxiaoUserProfileDTO
      organizations: YunxiaoOrganizationDTO[]
    }>('/yunxiao/binding', payload)
    return data
  },
  async unbind() {
    const { data } = await apiClient.delete<{ message: string }>('/yunxiao/binding')
    return data
  },
  async saveUserBinding(
    userId: number,
    payload: { token?: string; orgId: string; orgName?: string | null }
  ) {
    const { data } = await apiClient.put<{
      binding: YunxiaoBindingSummaryDTO
      profile: YunxiaoUserProfileDTO
      organizations: YunxiaoOrganizationDTO[]
    }>(`/yunxiao/users/${userId}/binding`, payload)
    return data
  },
  async unbindUser(userId: number) {
    const { data } = await apiClient.delete<{ message: string }>(`/yunxiao/users/${userId}/binding`)
    return data
  },
  async listCodeGroups() {
    const { data } = await apiClient.get<{
      items: YunxiaoCodeGroupDTO[]
      source: 'api' | 'derived'
    }>('/yunxiao/codeup/groups')
    return data
  },
  async listRepos(params: {
    groupId?: string
    groupPath?: string
    includeSubgroups?: boolean
    search?: string
    archived?: boolean
    orderBy?: string
    sort?: string
    page?: number
    perPage?: number
  } = {}) {
    const { data } = await apiClient.get<{
      items: YunxiaoRepoDTO[]
      total: number
      page: number
      perPage: number
    }>('/yunxiao/codeup/repositories', { params })
    return data
  },
  async listBranches(repoId: string, params: { search?: string; page?: number; perPage?: number } = {}) {
    const { data } = await apiClient.get<{ items: YunxiaoBranchDTO[] }>(
      `/yunxiao/codeup/repositories/${encodeURIComponent(repoId)}/branches`,
      { params }
    )
    return data.items
  },
  async listCommits(repoId: string, params: { refName?: string; page?: number; perPage?: number } = {}) {
    const { data } = await apiClient.get<{ items: YunxiaoCommitDTO[] }>(
      `/yunxiao/codeup/repositories/${encodeURIComponent(repoId)}/commits`,
      { params }
    )
    return data.items
  },
  async listChangeRequests(
    repoId: string,
    params: { state?: string; page?: number; perPage?: number } = {}
  ) {
    const { data } = await apiClient.get<{ items: YunxiaoChangeRequestDTO[] }>(
      `/yunxiao/codeup/repositories/${encodeURIComponent(repoId)}/change-requests`,
      { params }
    )
    return data.items
  },
  async listPipelineGroups() {
    const { data } = await apiClient.get<{
      items: YunxiaoPipelineGroupDTO[]
      total: number
    }>('/yunxiao/flow/pipeline-groups')
    return data
  },
  async listPipelines(
    params: {
      groupId?: number | 'all'
      pipelineName?: string
      statusList?: string
      page?: number
      perPage?: number
    } = {},
    options: { silentError?: boolean } = {}
  ) {
    const { data } = await apiClient.get<{
      items: YunxiaoPipelineDTO[]
      total: number
      page: number
      perPage: number
    }>('/yunxiao/flow/pipelines', { params, silentError: options.silentError })
    return data
  },
  async getPipeline(pipelineId: string, options: { silentError?: boolean } = {}) {
    const { data } = await apiClient.get<{ pipeline: YunxiaoPipelineDetailDTO }>(
      `/yunxiao/flow/pipelines/${encodeURIComponent(pipelineId)}`,
      { silentError: options.silentError }
    )
    return data.pipeline
  },
  async listPipelineRuns(
    pipelineId: string,
    params: { page?: number; perPage?: number; status?: string; triggerMode?: number } = {},
    options: { silentError?: boolean } = {}
  ) {
    const { data } = await apiClient.get<{
      items: YunxiaoPipelineRunSummaryDTO[]
      total: number
      page: number
      perPage: number
    }>(`/yunxiao/flow/pipelines/${encodeURIComponent(pipelineId)}/runs`, {
      params,
      silentError: options.silentError
    })
    return data
  },
  async getPipelineRun(
    pipelineId: string,
    runId: string,
    options: { silentError?: boolean } = {}
  ) {
    const { data } = await apiClient.get<{ run: YunxiaoPipelineRunDetailDTO }>(
      `/yunxiao/flow/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`,
      { silentError: options.silentError }
    )
    return data.run
  },
  async triggerPipelineRun(
    pipelineId: string,
    payload: {
      runningBranchs?: Record<string, string>
      runningTags?: Record<string, string>
      branchModeBranchs?: string[]
      envs?: Record<string, string>
      comment?: string
    } = {}
  ) {
    const { data } = await apiClient.post<{ pipelineRunId: string }>(
      `/yunxiao/flow/pipelines/${encodeURIComponent(pipelineId)}/runs`,
      payload
    )
    return data
  },
  async stopPipelineRun(pipelineId: string, runId: string) {
    const { data } = await apiClient.post<{ message: string }>(
      `/yunxiao/flow/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/stop`
    )
    return data
  },
  async getJobLog(
    pipelineId: string,
    runId: string,
    jobId: string,
    params: {
      stepIndex?: number
      buildId?: number
      offset?: number
      limit?: number
      deployOrderId?: number
      machineSn?: string
    } = {},
    options: { silentError?: boolean } = {}
  ) {
    const { data } = await apiClient.get<YunxiaoPipelineJobLogDTO>(
      `/yunxiao/flow/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/jobs/${encodeURIComponent(jobId)}/log`,
      { params, silentError: options.silentError }
    )
    return data
  }
}

// Huawei OBS Object Storage & Image Upload
export const storageApi = {
  async listObsConfigs() {
    const { data } = await apiClient.get<{ items: StorageObsConfigItemDTO[] }>('/storage/obs/configs')
    return data.items
  },
  async createObsConfig(payload: StorageObsConfigUpsertPayload) {
    const { data } = await apiClient.post<{ item: StorageObsConfigItemDTO }>(
      '/storage/obs/configs',
      payload
    )
    return data.item
  },
  async updateObsConfigItem(id: number, payload: Partial<StorageObsConfigUpsertPayload>) {
    const { data } = await apiClient.patch<{ item: StorageObsConfigItemDTO }>(
      `/storage/obs/configs/${id}`,
      payload
    )
    return data.item
  },
  async setPrimaryObsConfig(id: number) {
    const { data } = await apiClient.post<{ item: StorageObsConfigItemDTO }>(
      `/storage/obs/configs/${id}/set-primary`
    )
    return data.item
  },
  async testObsConfigItem(id: number) {
    const { data } = await apiClient.post<{
      result: HuaweiObsTestResultDTO
      item: StorageObsConfigItemDTO
    }>(`/storage/obs/configs/${id}/test`, {}, { timeout: 30000 })
    return data
  },
  async deleteObsConfigItem(id: number) {
    const { data } = await apiClient.delete<{ message: string }>(`/storage/obs/configs/${id}`)
    return data
  },
  async getObsConfig() {
    const { data } = await apiClient.get<{ config: HuaweiObsConfigDTO }>('/storage/obs/config')
    return data.config
  },
  async getObsStatus() {
    const { data } = await apiClient.get<{ enabled: boolean; accessMode: HuaweiObsAccessMode }>(
      '/storage/obs/status'
    )
    return data
  },
  async updateObsConfig(payload: HuaweiObsConfigUpdatePayload) {
    const { data } = await apiClient.put<{ config: HuaweiObsConfigDTO }>('/storage/obs/config', payload)
    return data.config
  },
  async testObsConfig(payload: {
    configId?: number
    endpoint?: string
    bucket?: string
    pathPrefix?: string
    customDomain?: string
    acl?: HuaweiObsAcl
    accessKeyId?: string
    secretAccessKey?: string
  }) {
    const { data } = await apiClient.post<HuaweiObsTestResultDTO>('/storage/obs/test', payload, {
      timeout: 30000
    })
    return data
  },
  async uploadImage(file: File, options?: { scope?: 'internal' }) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await apiClient.post<UploadedImageDTO>('/storage/upload-image', form, {
      params: options?.scope ? { scope: options.scope } : undefined,
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 30000
    })
    return data
  },
  async uploadFile(file: File, options?: { scope?: 'internal' }) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await apiClient.post<UploadedFileDTO>('/storage/upload-file', form, {
      params: options?.scope ? { scope: options.scope } : undefined,
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000
    })
    return data
  }
}

export { assetApi } from './assets'

// System · 登录日志 / 操作日志（仅管理员）
export interface SystemLogQuery {
  page?: number
  pageSize?: number
  userId?: number | null
  keyword?: string
  success?: boolean | null
  start?: string | null
  end?: string | null
}

export interface LoginLogQuery extends SystemLogQuery {
  loginType?: LoginType | null
}

export interface OperationLogQuery extends SystemLogQuery {
  module?: string | null
}

function serializeLogQuery(params: LoginLogQuery & OperationLogQuery) {
  const query: Record<string, string | number> = {
    page: params.page ?? 1,
    pageSize: params.pageSize ?? 20
  }
  if (params.userId) query.userId = params.userId
  if (params.loginType) query.loginType = params.loginType
  if (params.keyword?.trim()) query.keyword = params.keyword.trim()
  if (params.success !== undefined && params.success !== null) query.success = String(params.success)
  if (params.start) query.start = params.start
  if (params.end) query.end = params.end
  if (params.module) query.module = params.module
  return query
}

export const systemLogApi = {
  async loginLogs(params: LoginLogQuery = {}) {
    const { data } = await apiClient.get<LoginLogPagedResponse>('/system/login-logs', {
      params: serializeLogQuery(params)
    })
    return data
  },
  async loginSummary() {
    const { data } = await apiClient.get<LoginLogSummaryDTO>('/system/login-logs/summary')
    return data
  },
  async operationLogs(params: OperationLogQuery = {}) {
    const { data } = await apiClient.get<OperationLogPagedResponse>('/system/operation-logs', {
      params: serializeLogQuery(params)
    })
    return data
  }
}

// Workbench · 首页工作台聚合概览
export const workbenchApi = {
  async overview() {
    const { data } = await apiClient.get<WorkbenchOverviewDTO>('/workbench/overview')
    return data
  }
}
