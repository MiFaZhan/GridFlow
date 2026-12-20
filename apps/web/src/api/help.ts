import axios from 'axios'
import type {
  HelpBrokenMdLinkDTO,
  HelpCategoryStatus,
  HelpDocCategoryDTO,
  HelpDocDetailDTO,
  HelpDocPagedResponse,
  HelpDocStatus,
  HelpExportFormat,
  HelpHighlightCandidateDTO,
  HelpMediaUploadResultDTO,
  HelpReleasePagedResponse,
  HelpReleaseStatus,
  HelpReleaseType,
  HelpSettingsDTO,
  HelpSiteDTO,
  HelpSiteStatus,
  HelpVideoPresignDTO,
  PublicHelpDocDetailDTO,
  PublicHelpExportJobDTO,
  PublicHelpPortalDTO,
  PublicHelpReleaseDTO,
  PublicHelpSearchResponseDTO
} from '@proj-manager/shared'
import { apiClient as client } from './client'

// 公开帮助中心专用免鉴权 axios 实例（避免触发管理端 401 跳转 /login）
const publicClient = axios.create({
  baseURL: '/api',
  timeout: 30000
})

const EXPORT_OWNER_KEY = 'pm_help_export_owner_v1'

export function getOrCreateExportOwner(): string {
  try {
    const existing = localStorage.getItem(EXPORT_OWNER_KEY)
    if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    const fresh = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    localStorage.setItem(EXPORT_OWNER_KEY, fresh)
    return fresh
  } catch {
    return '0'.repeat(32)
  }
}

export interface SiteUpsertPayload {
  name: string
  productLine: string
  customerName: string
  slug: string
  description?: string
  isGeneral?: boolean
  status?: HelpSiteStatus
  linkedProjectId?: number | null
  linkedFeedbackBoardId?: number | null
}

export interface CategoryUpsertPayload {
  siteId?: number | null
  parentId?: number | null
  name: string
  slug: string
  sortOrder?: number
  status?: HelpCategoryStatus
  isDefaultOpen?: boolean
}

export interface DocUpsertPayload {
  siteId?: number | null
  categoryId: number
  title: string
  slug: string
  summary?: string
  content?: string
  status?: HelpDocStatus
  sortOrder?: number
  isPinned?: boolean
  internalNote?: string
}

export interface ReleaseUpsertPayload {
  siteId: number
  version?: string
  title?: string
  releaseType?: HelpReleaseType
  releaseDate: string
  status?: HelpReleaseStatus
  summary?: string
  highlights?: string[]
}

export const helpApi = {
  // ---- 设置 ----
  async getSettings(): Promise<HelpSettingsDTO> {
    const { data } = await client.get<HelpSettingsDTO>('/help/settings')
    return data
  },
  async updateSettings(publicBaseUrl: string): Promise<HelpSettingsDTO> {
    const { data } = await client.put<HelpSettingsDTO>('/help/settings', { publicBaseUrl })
    return data
  },

  // ---- 客户站点 ----
  async listSites(params?: {
    productLine?: string
    status?: string
    q?: string
  }): Promise<{ items: HelpSiteDTO[]; productLines: string[] }> {
    const { data } = await client.get<{ items: HelpSiteDTO[]; productLines: string[] }>('/help/sites', { params })
    return data
  },
  async createSite(payload: SiteUpsertPayload) {
    const { data } = await client.post('/help/sites', payload)
    return data
  },
  async updateSite(id: number, payload: Partial<SiteUpsertPayload>) {
    const { data } = await client.patch(`/help/sites/${id}`, payload)
    return data
  },
  async rotateSiteToken(id: number) {
    const { data } = await client.post<{ shareToken: string }>(`/help/sites/${id}/rotate-token`)
    return data
  },
  async deleteSite(id: number) {
    const { data } = await client.delete(`/help/sites/${id}`)
    return data
  },
  async batchSites(ids: number[], action: 'activate' | 'disable' | 'delete') {
    const { data } = await client.post<{ affected: number }>('/help/sites/batch', { ids, action })
    return data
  },

  // ---- 文档栏目 ----
  async listCategories(): Promise<{ items: HelpDocCategoryDTO[] }> {
    const { data } = await client.get<{ items: HelpDocCategoryDTO[] }>('/help/categories')
    return data
  },
  async createCategory(payload: CategoryUpsertPayload) {
    const { data } = await client.post('/help/categories', payload)
    return data
  },
  async updateCategory(id: number, payload: Partial<CategoryUpsertPayload>) {
    const { data } = await client.patch(`/help/categories/${id}`, payload)
    return data
  },
  async reorderCategories(items: Array<{ id: number; parentId: number | null; sortOrder: number }>) {
    const { data } = await client.post<{ ok: boolean; updated: number }>('/help/categories/reorder', { items })
    return data
  },
  async deleteCategory(id: number) {
    const { data } = await client.delete(`/help/categories/${id}`)
    return data
  },

  // ---- 文档管理 ----
  async listDocs(params?: {
    siteId?: string
    productLine?: string
    categoryId?: string
    status?: string
    q?: string
    includeInherited?: boolean
    page?: number
    pageSize?: number
  }): Promise<HelpDocPagedResponse> {
    const { data } = await client.get<HelpDocPagedResponse>('/help/docs', {
      params: {
        ...params,
        includeInherited: params?.includeInherited ? '1' : undefined
      }
    })
    return data
  },
  async getDoc(id: number): Promise<HelpDocDetailDTO> {
    const { data } = await client.get<HelpDocDetailDTO>(`/help/docs/${id}`)
    return data
  },
  async createDoc(payload: DocUpsertPayload) {
    const { data } = await client.post<{ id: number }>('/help/docs', payload)
    return data
  },
  async updateDoc(id: number, payload: Partial<DocUpsertPayload>) {
    const { data } = await client.patch<{ id: number }>(`/help/docs/${id}`, payload)
    return data
  },
  async publishDoc(id: number) {
    const { data } = await client.post(`/help/docs/${id}/publish`)
    return data
  },
  async archiveDoc(id: number) {
    const { data } = await client.post(`/help/docs/${id}/archive`)
    return data
  },
  async deleteDoc(id: number) {
    const { data } = await client.delete(`/help/docs/${id}`)
    return data
  },
  async batchDocs(
    ids: number[],
    action: 'publish' | 'archive' | 'draft' | 'delete' | 'move_category',
    categoryId?: number
  ) {
    const { data } = await client.post<{ affected: number }>('/help/docs/batch', { ids, action, categoryId })
    return data
  },
  async scanBrokenLinks(): Promise<{ items: HelpBrokenMdLinkDTO[]; total: number }> {
    const { data } = await client.get<{ items: HelpBrokenMdLinkDTO[]; total: number }>('/help/docs/broken-links')
    return data
  },
  async fixBrokenLinks(): Promise<{ fixedDocs: number; fixedLinks: number }> {
    const { data } = await client.post<{ fixedDocs: number; fixedLinks: number }>('/help/docs/fix-broken-links')
    return data
  },

  // ---- 媒体上传（图片 / 视频直传 + 降级中转） ----
  async uploadImage(file: File, title?: string): Promise<HelpMediaUploadResultDTO> {
    const fd = new FormData()
    fd.append('file', file, file.name || 'image.png')
    if (title) fd.append('title', title)
    const { data } = await client.post<HelpMediaUploadResultDTO>('/help/media/upload-image', fd, {
      timeout: 60000
    })
    return data
  },
  async uploadVideo(
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ url: string; title: string; markdown: string }> {
    const title = file.name.replace(/\.[^.]+$/, '') || '演示视频'
    // 1) 优先尝试 OBS 预签名 PUT 直传（不经过 Node 服务器内存，大视频更快）
    try {
      const { data: presign } = await client.post<HelpVideoPresignDTO>('/help/media/video-presign', {
        filename: file.name,
        contentType: file.type || 'video/mp4',
        size: file.size,
        title
      })
      if (presign.mode === 'direct' && presign.uploadUrl) {
        await axios.put(presign.uploadUrl, file, {
          headers: presign.headers,
          timeout: 300000,
          onUploadProgress: (evt) => {
            if (evt.total && onProgress) {
              onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)))
            }
          }
        })
        onProgress?.(100)
        return { url: presign.publicUrl, title: presign.title, markdown: presign.markdown }
      }
    } catch {
      // 若 OBS 桶未开放浏览器 PUT CORS，自动降级为后端流式中转上传
    }

    const fd = new FormData()
    fd.append('file', file, file.name || 'video.mp4')
    fd.append('title', title)
    const { data } = await client.post<HelpMediaUploadResultDTO>('/help/media/upload-video', fd, {
      timeout: 300000,
      onUploadProgress: (evt) => {
        if (evt.total && onProgress) {
          onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)))
        }
      }
    })
    onProgress?.(100)
    return { url: data.url, title: data.title, markdown: data.markdown }
  },

  // ---- 发布日志 ----
  async listReleases(params?: {
    productLine?: string
    siteId?: string
    status?: string
    releaseType?: string
    q?: string
    page?: number
    pageSize?: number
  }): Promise<HelpReleasePagedResponse> {
    const { data } = await client.get<HelpReleasePagedResponse>('/help/releases', { params })
    return data
  },
  async suggestVersion(siteId: number, releaseDate: string): Promise<{ version: string }> {
    const { data } = await client.get<{ version: string }>('/help/releases/suggest-version', {
      params: { siteId, releaseDate }
    })
    return data
  },
  async fetchHighlightCandidates(params: {
    siteId?: number
    projectId?: number
    boardId?: number
    days?: number
  }): Promise<{
    items: HelpHighlightCandidateDTO[]
    linkedProjectId: number | null
    linkedFeedbackBoardId: number | null
  }> {
    const { data } = await client.get('/help/releases/highlight-candidates', { params })
    return data
  },
  async createRelease(payload: ReleaseUpsertPayload) {
    const { data } = await client.post('/help/releases', payload)
    return data
  },
  async updateRelease(id: number, payload: Partial<ReleaseUpsertPayload>) {
    const { data } = await client.patch(`/help/releases/${id}`, payload)
    return data
  },
  async deleteRelease(id: number) {
    const { data } = await client.delete(`/help/releases/${id}`)
    return data
  },
  async batchReleases(
    ids: number[],
    action: 'publish' | 'archive' | 'delete' | 'update_type',
    releaseType?: HelpReleaseType
  ) {
    const { data } = await client.post<{ affected: number }>('/help/releases/batch', {
      ids,
      action,
      releaseType
    })
    return data
  }
}

export const publicHelpApi = {
  async fetchPortal(token: string): Promise<PublicHelpPortalDTO> {
    const { data } = await publicClient.get<PublicHelpPortalDTO>(`/public/help/${encodeURIComponent(token)}/portal`)
    return data
  },
  async fetchDoc(token: string, slug: string): Promise<PublicHelpDocDetailDTO> {
    const { data } = await publicClient.get<PublicHelpDocDetailDTO>(
      `/public/help/${encodeURIComponent(token)}/docs/${encodeURIComponent(slug)}`
    )
    return data
  },
  async fetchChangelog(
    token: string,
    params?: { type?: string; q?: string }
  ): Promise<{ items: PublicHelpReleaseDTO[] }> {
    const { data } = await publicClient.get<{ items: PublicHelpReleaseDTO[] }>(
      `/public/help/${encodeURIComponent(token)}/changelog`,
      { params }
    )
    return data
  },
  async search(token: string, q: string): Promise<PublicHelpSearchResponseDTO> {
    const { data } = await publicClient.get<PublicHelpSearchResponseDTO>(
      `/public/help/${encodeURIComponent(token)}/search`,
      { params: { q } }
    )
    return data
  },
  async listExportJobs(token: string): Promise<{ items: PublicHelpExportJobDTO[]; retentionDays: number }> {
    const owner = getOrCreateExportOwner()
    const { data } = await publicClient.get<{ items: PublicHelpExportJobDTO[]; retentionDays: number }>(
      `/public/help/${encodeURIComponent(token)}/export-jobs`,
      { headers: { 'x-help-export-owner': owner } }
    )
    return data
  },
  async createExportJob(
    token: string,
    format: HelpExportFormat
  ): Promise<{ owner: string; jobId: string; items: PublicHelpExportJobDTO[]; retentionDays: number }> {
    const owner = getOrCreateExportOwner()
    const { data } = await publicClient.post(
      `/public/help/${encodeURIComponent(token)}/export-jobs`,
      { format },
      { headers: { 'x-help-export-owner': owner } }
    )
    return data
  },
  getExportStreamUrl(token: string): string {
    const owner = getOrCreateExportOwner()
    return `/api/public/help/${encodeURIComponent(token)}/export-jobs/stream?owner=${encodeURIComponent(owner)}`
  },
  getExportDownloadUrl(token: string, jobId: string): string {
    const owner = getOrCreateExportOwner()
    return `/api/public/help/${encodeURIComponent(token)}/export-jobs/${encodeURIComponent(jobId)}/download?owner=${encodeURIComponent(owner)}`
  }
}
