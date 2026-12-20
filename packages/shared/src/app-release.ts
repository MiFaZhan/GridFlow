/** 应用版本与热更新（App Release / OTA）共享类型与展示元数据 */

export type AppReleaseAppStatus = 'ACTIVE' | 'DISABLED'

export type AppReleasePlatform = 'ALL' | 'ANDROID' | 'IOS' | 'HARMONY'

export type AppReleasePackageType = 'WGT' | 'APK' | 'IPA' | 'HAP' | 'STORE'

export type AppReleasePackageStatus = 'DRAFT' | 'PUBLISHED' | 'DISABLED' | 'ROLLED_BACK' | 'ARCHIVED'

export const APP_RELEASE_PACKAGE_LIFECYCLE_OPERATOR = 'admin' as const

export function canOperateAppReleasePackageLifecycle(username?: string | null): boolean {
  return (username?.trim().toLowerCase() ?? '') === APP_RELEASE_PACKAGE_LIFECYCLE_OPERATOR
}

export type AppReleaseRolloutReason = 'WHITELIST' | 'FULL' | 'GRAY' | 'NONE'

export interface AppReleaseEnumMeta<T extends string> {
  value: T
  label: string
  shortLabel: string
  color: string
  bgColor: string
  borderColor: string
}

export const APP_RELEASE_PLATFORM_LIST: AppReleaseEnumMeta<AppReleasePlatform>[] = [
  {
    value: 'ALL',
    label: '全端通用 (WGT)',
    shortLabel: '全端',
    color: '#2563eb',
    bgColor: '#eff6ff',
    borderColor: '#bfdbfe'
  },
  {
    value: 'ANDROID',
    label: 'Android',
    shortLabel: 'Android',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#bbf7d0'
  },
  {
    value: 'IOS',
    label: 'iOS',
    shortLabel: 'iOS',
    color: '#334155',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1'
  },
  {
    value: 'HARMONY',
    label: 'HarmonyOS',
    shortLabel: '鸿蒙',
    color: '#7c3aed',
    bgColor: '#f5f3ff',
    borderColor: '#ddd6fe'
  }
]

export const APP_RELEASE_PACKAGE_TYPE_LIST: AppReleaseEnumMeta<AppReleasePackageType>[] = [
  {
    value: 'WGT',
    label: 'WGT 热更新包',
    shortLabel: 'WGT',
    color: '#7c3aed',
    bgColor: '#f5f3ff',
    borderColor: '#ddd6fe'
  },
  {
    value: 'APK',
    label: 'Android 整包 (APK)',
    shortLabel: 'APK',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#bbf7d0'
  },
  {
    value: 'IPA',
    label: 'iOS 整包 / 商店 (IPA)',
    shortLabel: 'IPA',
    color: '#0369a1',
    bgColor: '#f0f9ff',
    borderColor: '#bae6fd'
  },
  {
    value: 'HAP',
    label: '鸿蒙整包 (HAP)',
    shortLabel: 'HAP',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fde68a'
  },
  {
    value: 'STORE',
    label: '应用市场跳转 (Store)',
    shortLabel: '应用市场',
    color: '#0f766e',
    bgColor: '#f0fdfa',
    borderColor: '#99f6e4'
  }
]

export const APP_RELEASE_PACKAGE_STATUS_LIST: AppReleaseEnumMeta<AppReleasePackageStatus>[] = [
  {
    value: 'DRAFT',
    label: '草稿',
    shortLabel: '草稿',
    color: '#475569',
    bgColor: '#f1f5f9',
    borderColor: '#cbd5e1'
  },
  {
    value: 'PUBLISHED',
    label: '已发布',
    shortLabel: '已发布',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#86efac'
  },
  {
    value: 'DISABLED',
    label: '已停用',
    shortLabel: '已停用',
    color: '#dc2626',
    bgColor: '#fef2f2',
    borderColor: '#fecaca'
  },
  {
    value: 'ROLLED_BACK',
    label: '已回滚',
    shortLabel: '已回滚',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fcd34d'
  },
  {
    value: 'ARCHIVED',
    label: '已归档',
    shortLabel: '已归档',
    color: '#64748b',
    bgColor: '#f8fafc',
    borderColor: '#e2e8f0'
  }
]

export const APP_RELEASE_DEFAULT_CHANNELS = ['prod', 'beta', 'staging'] as const

export function getAppReleasePlatformMeta(value: AppReleasePlatform) {
  return APP_RELEASE_PLATFORM_LIST.find((item) => item.value === value) ?? APP_RELEASE_PLATFORM_LIST[0]
}

export function getAppReleasePackageTypeMeta(value: AppReleasePackageType) {
  return APP_RELEASE_PACKAGE_TYPE_LIST.find((item) => item.value === value) ?? APP_RELEASE_PACKAGE_TYPE_LIST[0]
}

export function getAppReleasePackageStatusMeta(value: AppReleasePackageStatus) {
  return (
    APP_RELEASE_PACKAGE_STATUS_LIST.find((item) => item.value === value) ??
    APP_RELEASE_PACKAGE_STATUS_LIST[0]
  )
}

export interface AppReleaseAppDTO {
  id: number
  appKey: string
  uniAppId: string | null
  packageName: string | null
  name: string
  description: string
  projectId: number | null
  project: { id: number; name: string; color: string } | null
  status: AppReleaseAppStatus
  remark: string | null
  packageCount: number
  publishedCount: number
  totalDownloads: number
  latestPublished: {
    id: number
    versionName: string
    versionCode: number
    platform: AppReleasePlatform
    packageType: AppReleasePackageType
    channel: string
    rolloutPercent: number
    publishedAt: string | null
  } | null
  createdAt: string
  updatedAt: string
}

export interface AppReleasePackageDTO {
  id: number
  appId: number
  appKey?: string
  appName?: string
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel: string
  versionName: string
  versionCode: number
  minNativeVersionCode: number | null
  downloadUrl: string
  fileKey: string | null
  fileName: string | null
  fileSize: number
  checksumSha256: string | null
  checksumMd5: string | null
  forceUpdate: boolean
  silentUpdate: boolean
  rolloutPercent: number
  whitelistDevices: string[]
  releaseNotes: string
  status: AppReleasePackageStatus
  downloadCount: number
  publishedAt: string | null
  publishedByName: string | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
}

export interface AppReleaseAppUpsertPayload {
  appKey: string
  uniAppId?: string | null
  packageName?: string | null
  name: string
  description?: string
  projectId?: number | null
  status?: AppReleaseAppStatus
  remark?: string | null
}

export interface AppReleasePackageUpsertPayload {
  appId: number
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel?: string
  versionName: string
  versionCode: number
  minNativeVersionCode?: number | null
  downloadUrl: string
  fileKey?: string | null
  fileName?: string | null
  fileSize?: number
  checksumSha256?: string | null
  checksumMd5?: string | null
  forceUpdate?: boolean
  silentUpdate?: boolean
  rolloutPercent?: number
  whitelistDevices?: string[]
  releaseNotes?: string
  publishImmediately?: boolean
}

export interface UploadedAppPackageDTO {
  url: string
  key: string
  fileName: string
  fileSize: number
  packageType: AppReleasePackageType
  checksumSha256: string
  checksumMd5: string
  detectedVersionName?: string | null
  detectedVersionCode?: number | null
  detectedUniAppId?: string | null
  detectedAppName?: string | null
}

export interface AppReleaseHighlightCandidateDTO {
  source: 'WORK_ITEM' | 'HELP_RELEASE'
  id: number
  code: string
  title: string
  subLabel: string
  updatedAt: string
}

export interface PublicAppUpdateCheckResultDTO {
  hasUpdate: boolean
  appKey: string
  uniAppId?: string | null
  packageName?: string | null
  appName: string
  platform: Exclude<AppReleasePlatform, 'ALL'>
  channel: string
  currentVersionCode: number
  nativeVersionCode: number | null
  rolloutReason: AppReleaseRolloutReason
  nativeUpgradeRequired: boolean
  latest: {
    id: number
    versionName: string
    versionCode: number
    platform: AppReleasePlatform
    packageType: AppReleasePackageType
    channel: string
    downloadUrl: string
    fileName: string | null
    fileSize: number
    checksumSha256: string | null
    checksumMd5: string | null
    forceUpdate: boolean
    silentUpdate: boolean
    minNativeVersionCode: number | null
    releaseNotes: string
    publishedAt: string | null
  } | null
}
