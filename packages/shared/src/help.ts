/**
 * 帮助中心（文档中心 / 发布日志 / 客户站点 / 客户公开门户）共享类型与显示元数据
 */

export type HelpSiteStatus = 'ACTIVE' | 'DISABLED'

export type HelpDocStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'

export type HelpReleaseType = 'FEATURE' | 'MAJOR' | 'MINOR' | 'PATCH'

export type HelpReleaseStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'

export type HelpCategoryStatus = 'ACTIVE' | 'DISABLED'

export type HelpExportFormat = 'pdf' | 'md'

export type HelpExportJobStatus = 'queued' | 'running' | 'ready' | 'failed' | 'expired'

export interface HelpEnumMeta<T extends string> {
  value: T
  label: string
  color: string
  bgColor: string
  borderColor: string
  dotColor: string
}

export const HELP_SITE_STATUS_LIST: HelpEnumMeta<HelpSiteStatus>[] = [
  {
    value: 'ACTIVE',
    label: '启用',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#bbf7d0',
    dotColor: '#16a34a'
  },
  {
    value: 'DISABLED',
    label: '停用',
    color: '#64748b',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    dotColor: '#94a3b8'
  }
]

export const HELP_DOC_STATUS_LIST: HelpEnumMeta<HelpDocStatus>[] = [
  {
    value: 'PUBLISHED',
    label: '已发布',
    color: '#15803d',
    bgColor: '#f0fdf4',
    borderColor: '#bbf7d0',
    dotColor: '#16a34a'
  },
  {
    value: 'DRAFT',
    label: '草稿',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fde68a',
    dotColor: '#d97706'
  },
  {
    value: 'ARCHIVED',
    label: '已归档',
    color: '#64748b',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    dotColor: '#94a3b8'
  }
]

export const HELP_RELEASE_STATUS_LIST: HelpEnumMeta<HelpReleaseStatus>[] = HELP_DOC_STATUS_LIST

export const HELP_RELEASE_TYPE_LIST: HelpEnumMeta<HelpReleaseType>[] = [
  {
    value: 'FEATURE',
    label: '功能发布',
    color: '#1d4ed8',
    bgColor: '#eff6ff',
    borderColor: '#bfdbfe',
    dotColor: '#2563eb'
  },
  {
    value: 'MAJOR',
    label: '重大版本',
    color: '#6d28d9',
    bgColor: '#f5f3ff',
    borderColor: '#ddd6fe',
    dotColor: '#7c3aed'
  },
  {
    value: 'MINOR',
    label: '功能优化',
    color: '#0f766e',
    bgColor: '#f0fdfa',
    borderColor: '#99f6e4',
    dotColor: '#0d9488'
  },
  {
    value: 'PATCH',
    label: '问题修复',
    color: '#b45309',
    bgColor: '#fffbeb',
    borderColor: '#fde68a',
    dotColor: '#d97706'
  }
]

export const HELP_RELEASE_DEFAULT_COPY: Record<HelpReleaseType, { title: string; summary: string }> = {
  FEATURE: {
    title: '功能发布',
    summary: '本次发布带来新的业务功能，帮助客户更高效完成日常工作。'
  },
  MAJOR: {
    title: '重大版本发布',
    summary: '本次发布包含重要能力升级，围绕核心业务流程完成整体增强。'
  },
  MINOR: {
    title: '功能优化发布',
    summary: '本次发布聚焦现有功能体验优化，让操作流程更顺畅、信息展示更清晰。'
  },
  PATCH: {
    title: '问题修复发布',
    summary: '本次发布修复已知问题并提升系统稳定性，建议客户及时更新查看。'
  }
}

export function getHelpSiteStatusMeta(value: HelpSiteStatus): HelpEnumMeta<HelpSiteStatus> {
  return HELP_SITE_STATUS_LIST.find((i) => i.value === value) ?? HELP_SITE_STATUS_LIST[0]
}

export function getHelpDocStatusMeta(value: HelpDocStatus): HelpEnumMeta<HelpDocStatus> {
  return HELP_DOC_STATUS_LIST.find((i) => i.value === value) ?? HELP_DOC_STATUS_LIST[1]
}

export function getHelpReleaseTypeMeta(value: HelpReleaseType): HelpEnumMeta<HelpReleaseType> {
  return HELP_RELEASE_TYPE_LIST.find((i) => i.value === value) ?? HELP_RELEASE_TYPE_LIST[0]
}

// ============================================================
// 管理端 DTO
// ============================================================

export interface HelpSettingsDTO {
  publicBaseUrl: string
}

export interface HelpSiteDTO {
  id: number
  name: string
  productLine: string
  customerName: string
  slug: string
  shareToken: string
  description: string
  isGeneral: boolean
  status: HelpSiteStatus
  linkedProjectId: number | null
  linkedProjectName: string | null
  linkedFeedbackBoardId: number | null
  linkedFeedbackBoardName: string | null
  docCount: number
  publishedDocCount: number
  releaseCount: number
  latestRelease: {
    id: number
    version: string
    title: string
    releaseDate: string
    isInherited: boolean
  } | null
  /** 若为产线通用基线，受影响的同产线已启用专版客户名列表 */
  sharedAudienceNames: string[]
  createdAt: string
  updatedAt: string
}

export interface HelpDocCategoryDTO {
  id: number
  siteId: number | null
  parentId: number | null
  name: string
  slug: string
  sortOrder: number
  status: HelpCategoryStatus
  isDefaultOpen: boolean
  siteName: string | null
  productLine: string | null
  customerName: string | null
  docCount: number
  /** 允许挂入该栏目的 siteId 列表（含 null 表示全局），用于前端作用域过滤 */
  allowedSiteIds: Array<number | null>
  createdAt: string
  updatedAt: string
}

export interface HelpDocCategoryTreeNode extends HelpDocCategoryDTO {
  children: HelpDocCategoryTreeNode[]
}

export interface HelpDocListItemDTO {
  id: number
  siteId: number | null
  categoryId: number
  categoryName: string
  categoryPath: string
  title: string
  slug: string
  summary: string
  status: HelpDocStatus
  sortOrder: number
  isPinned: boolean
  internalNote: string
  siteName: string | null
  productLine: string | null
  customerName: string | null
  shareToken: string | null
  siteStatus: HelpSiteStatus | null
  isGeneralSite: boolean
  /** 在「模拟客户最终可见」视图中标记来源与覆写状态 */
  sourceScope?: 'SITE' | 'GENERAL' | 'GLOBAL'
  createdByName: string | null
  updatedByName: string | null
  createdAt: string
  updatedAt: string
}

export interface HelpDocDetailDTO extends HelpDocListItemDTO {
  content: string
}

export interface HelpDocPagedResponse {
  items: HelpDocListItemDTO[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
  stats: {
    total: number
    published: number
    draft: number
    archived: number
  }
}

export interface HelpBrokenMdLinkDTO {
  docId: number
  docTitle: string
  docSlug: string
  siteId: number | null
  siteLabel: string
  rawLink: string
  matchedTargetSlug: string | null
  matchedTargetTitle: string | null
}

export interface HelpReleaseDTO {
  id: number
  siteId: number
  siteName: string
  productLine: string
  customerName: string
  shareToken: string
  siteStatus: HelpSiteStatus
  isGeneralSite: boolean
  sharedAudienceNames: string[]
  version: string
  title: string
  releaseType: HelpReleaseType
  releaseDate: string
  status: HelpReleaseStatus
  summary: string
  highlights: string[]
  createdByName: string | null
  createdAt: string
  updatedAt: string
}

export interface HelpReleasePagedResponse {
  items: HelpReleaseDTO[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
  stats: {
    activeSites: number
    totalReleases: number
    publishedReleases: number
    draftReleases: number
  }
}

export interface HelpHighlightCandidateDTO {
  source: 'WORK_ITEM' | 'FEEDBACK'
  id: number
  code: string
  moduleName: string
  text: string
  statusLabel: string
  updatedAt: string
}

export interface HelpMediaUploadResultDTO {
  url: string
  key: string
  filename: string
  title: string
  size: number
  contentType: string
  markdown: string
}

export interface HelpVideoPresignDTO {
  mode: 'direct' | 'proxy'
  uploadUrl: string
  publicUrl: string
  objectKey: string
  headers: Record<string, string>
  title: string
  markdown: string
}

// ============================================================
// 客户公开帮助中心 DTO
// ============================================================

export interface PublicHelpSiteDTO {
  id: number
  name: string
  productLine: string
  customerName: string
  slug: string
  shareToken: string
  description: string
  isGeneral: boolean
  hasChangelog: boolean
}

export interface PublicHelpDocNavItemDTO {
  id: number
  title: string
  slug: string
  summary: string
  isPinned: boolean
  sortOrder: number
  sourceScope: 'SITE' | 'GENERAL' | 'GLOBAL'
  updatedAt: string
}

export interface PublicHelpCategoryNodeDTO {
  id: number
  name: string
  slug: string
  isDefaultOpen: boolean
  docs: PublicHelpDocNavItemDTO[]
  children: PublicHelpCategoryNodeDTO[]
}

export interface PublicHelpPortalDTO {
  site: PublicHelpSiteDTO
  docTree: PublicHelpCategoryNodeDTO[]
  firstDocSlug: string | null
  /** 同站可见文档索引，用于历史 .md 相对链接的客户端智能跳转兜底 */
  docIndex: Array<{ slug: string; title: string }>
}

export interface PublicHelpDocHeadingDTO {
  level: 2 | 3
  title: string
  anchor: string
}

export interface PublicHelpDocDetailDTO {
  id: number
  title: string
  slug: string
  summary: string
  content: string
  categoryPath: string[]
  sourceScope: 'SITE' | 'GENERAL' | 'GLOBAL'
  updatedAt: string
  readingMinutes: number
  headings: PublicHelpDocHeadingDTO[]
  prevDoc: { slug: string; title: string } | null
  nextDoc: { slug: string; title: string } | null
}

export interface PublicHelpReleaseDTO {
  id: number
  version: string
  title: string
  releaseType: HelpReleaseType
  releaseDate: string
  summary: string
  highlights: string[]
  isInherited: boolean
}

export interface PublicHelpSearchDocHitDTO {
  slug: string
  title: string
  categoryPath: string
  snippet: string
  matchedIn: 'title' | 'heading' | 'content'
  headingAnchor?: string
}

export interface PublicHelpSearchReleaseHitDTO {
  id: number
  version: string
  title: string
  releaseType: HelpReleaseType
  releaseDate: string
  snippet: string
}

export interface PublicHelpSearchResponseDTO {
  query: string
  docs: PublicHelpSearchDocHitDTO[]
  releases: PublicHelpSearchReleaseHitDTO[]
}

export interface PublicHelpExportJobDTO {
  id: string
  format: HelpExportFormat
  status: HelpExportJobStatus
  progress: number
  filename: string | null
  errorMessage: string | null
  createdAt: string
  finishedAt: string | null
}
