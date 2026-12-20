import type {
  AppReleaseAppDTO,
  AppReleaseAppUpsertPayload,
  AppReleaseHighlightCandidateDTO,
  AppReleasePackageDTO,
  AppReleasePackageStatus,
  AppReleasePackageType,
  AppReleasePackageUpsertPayload,
  AppReleasePlatform,
  UploadedAppPackageDTO
} from '@proj-manager/shared'
import { apiClient } from './client'

export interface ListAppPackagesParams {
  appId?: number
  platform?: AppReleasePlatform | ''
  packageType?: AppReleasePackageType | ''
  channel?: string
  status?: AppReleasePackageStatus | ''
  keyword?: string
}

export const appReleaseApi = {
  listApps: () =>
    apiClient.get<{ items: AppReleaseAppDTO[] }>('/app-release/apps').then((r) => r.data.items),

  createApp: (payload: AppReleaseAppUpsertPayload) =>
    apiClient
      .post<{ item: AppReleaseAppDTO }>('/app-release/apps', payload)
      .then((r) => r.data.item),

  updateApp: (id: number, payload: Partial<AppReleaseAppUpsertPayload>) =>
    apiClient
      .patch<{ item: AppReleaseAppDTO }>(`/app-release/apps/${id}`, payload)
      .then((r) => r.data.item),

  deleteApp: (id: number) =>
    apiClient.delete<{ message: string }>(`/app-release/apps/${id}`).then((r) => r.data),

  listPackages: (params: ListAppPackagesParams = {}) => {
    const cleanParams: Record<string, string | number> = {}
    if (params.appId) cleanParams.appId = params.appId
    if (params.platform) cleanParams.platform = params.platform
    if (params.packageType) cleanParams.packageType = params.packageType
    if (params.channel) cleanParams.channel = params.channel
    if (params.status) cleanParams.status = params.status
    if (params.keyword?.trim()) cleanParams.keyword = params.keyword.trim()
    return apiClient
      .get<{ items: AppReleasePackageDTO[]; channels: string[] }>('/app-release/packages', {
        params: cleanParams
      })
      .then((r) => r.data)
  },

  createPackage: (payload: AppReleasePackageUpsertPayload) =>
    apiClient
      .post<{ item: AppReleasePackageDTO }>('/app-release/packages', payload)
      .then((r) => r.data.item),

  updatePackage: (
    id: number,
    payload: Partial<Omit<AppReleasePackageUpsertPayload, 'appId' | 'publishImmediately'>>
  ) =>
    apiClient
      .patch<{ item: AppReleasePackageDTO }>(`/app-release/packages/${id}`, payload)
      .then((r) => r.data.item),

  publishPackage: (id: number) =>
    apiClient
      .post<{ item: AppReleasePackageDTO }>(`/app-release/packages/${id}/publish`, {})
      .then((r) => r.data.item),

  disablePackage: (id: number) =>
    apiClient
      .post<{ item: AppReleasePackageDTO }>(`/app-release/packages/${id}/disable`, {})
      .then((r) => r.data.item),

  rollbackPackage: (id: number) =>
    apiClient
      .post<{
        item: AppReleasePackageDTO
        fallbackVersion: { id: number; versionName: string; versionCode: number } | null
      }>(`/app-release/packages/${id}/rollback`, {})
      .then((r) => r.data),

  archivePackage: (id: number) =>
    apiClient
      .post<{ item: AppReleasePackageDTO }>(`/app-release/packages/${id}/archive`, {})
      .then((r) => r.data.item),

  deletePackage: (id: number) =>
    apiClient.delete<{ message: string }>(`/app-release/packages/${id}`).then((r) => r.data),

  uploadPackage: (file: File, appKey: string) => {
    const fd = new FormData()
    fd.append('file', file)
    return apiClient
      .post<UploadedAppPackageDTO>('/app-release/upload-package', fd, {
        params: { appKey },
        timeout: 180_000
      })
      .then((r) => r.data)
  },

  listHighlightCandidates: (appId: number) =>
    apiClient
      .get<{ items: AppReleaseHighlightCandidateDTO[] }>(
        `/app-release/apps/${appId}/highlight-candidates`
      )
      .then((r) => r.data.items)
}
