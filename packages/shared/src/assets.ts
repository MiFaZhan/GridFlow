export const ASSET_ENV_LIST = ['PROD', 'STAGING', 'TEST', 'GRAY'] as const
export const ASSET_PANEL_TYPE_LIST = ['ONE_PANEL', 'BT', 'NONE'] as const
export const ASSET_SERVER_STATUS_LIST = ['ACTIVE', 'DEPRECATED'] as const
export const ASSET_DOMAIN_SOURCE_LIST = ['BOTH', 'ALIDNS_ONLY', 'DOMAIN_ONLY', 'MANUAL'] as const
export const ASSET_DOMAIN_SYNC_STATUS_LIST = ['ACTIVE', 'REMOVED'] as const
export const DNS_RECORD_TYPE_LIST = [
  'A',
  'CNAME',
  'AAAA',
  'TXT',
  'MX',
  'NS',
  'SRV',
  'CAA',
  'REDIRECT_URL',
  'FORWARD_URL'
] as const
export const DNS_RECORD_LINE_OPTIONS = [
  { value: 'default', label: '默认' },
  { value: 'telecom', label: '中国电信' },
  { value: 'unicom', label: '中国联通' },
  { value: 'mobile', label: '中国移动' },
  { value: 'edu', label: '中国教育网' },
  { value: 'oversea', label: '境外' },
  { value: 'baidu', label: '百度' },
  { value: 'biying', label: '必应' },
  { value: 'google', label: '谷歌' }
] as const
export const DNS_TTL_OPTIONS = [
  { value: 600, label: '10 分钟 (600s · 免费版默认)' },
  { value: 300, label: '5 分钟 (300s)' },
  { value: 60, label: '1 分钟 (60s · 付费版)' },
  { value: 1800, label: '30 分钟 (1800s)' },
  { value: 3600, label: '1 小时 (3600s)' },
  { value: 43200, label: '12 小时 (43200s)' },
  { value: 86400, label: '1 天 (86400s)' }
] as const
export type AssetEnv = (typeof ASSET_ENV_LIST)[number]
export type AssetPanelType = (typeof ASSET_PANEL_TYPE_LIST)[number]
export type AssetServerStatus = (typeof ASSET_SERVER_STATUS_LIST)[number]
export type AssetDomainSource = (typeof ASSET_DOMAIN_SOURCE_LIST)[number]
export type AssetDomainSyncStatus = (typeof ASSET_DOMAIN_SYNC_STATUS_LIST)[number]
export type DnsRecordType = (typeof DNS_RECORD_TYPE_LIST)[number]
export const assetEnvLabels = { PROD: '生产', STAGING: '预发布', TEST: '测试', GRAY: '灰度' }
export const assetPanelLabels = { ONE_PANEL: '1Panel', BT: '宝塔', NONE: '无' }
export const assetStatusLabels = { ACTIVE: '运行中', DEPRECATED: '已废弃' }
export const assetDomainSourceLabels: Record<AssetDomainSource, string> = {
  BOTH: '注册 + 解析',
  ALIDNS_ONLY: '仅解析托管',
  DOMAIN_ONLY: '仅注册域名',
  MANUAL: '手工登记'
}
export const assetTitles = {
  servers: '服务器与面板',
  services: '服务与端口',
  miniPrograms: '微信小程序',
  cloudAccounts: '云账号'
}
export type AssetKind = keyof typeof assetTitles
export type AssetPageKind = AssetKind | 'domains'
export const assetPaths = {
  servers: 'servers',
  services: 'services',
  miniPrograms: 'mini-programs',
  cloudAccounts: 'cloud-accounts'
}
export type AssetUrgency = 'NONE' | 'EXPIRED' | 'URGENT' | 'WARNING' | 'EXPIRING' | 'NORMAL'
export interface AssetSummary {
  servers: { total: number; active: number; deprecated: number; expiringCount: number; expiredCount: number }
  services: { total: number; hostCount: number }
  miniPrograms: { total: number; expiringCount: number; expiredCount: number }
  domains: { total: number; active: number; expiringCount: number; expiredCount: number; accountCount: number }
  cloudAccounts: { total: number } | null
}
interface AssetBase {
  id: number
  remark: string | null
}
interface ProjectAsset extends AssetBase {
  name: string
  projectId: number | null
  project: { id: number; name: string } | null
}
export interface AssetServerDTO extends ProjectAsset {
  provider: string
  ip: string
  internalIp: string | null
  env: AssetEnv
  purpose: string
  status: AssetServerStatus
  expireAt: string | null
  sshPort: number
  sshAccount: string | null
  panelType: AssetPanelType
  panelUrl: string | null
  panelAccount: string | null
  hasSshPassword: boolean
  hasPanelPassword: boolean
  sshPasswordMask: string | null
  panelPasswordMask: string | null
  expireUrgency: AssetUrgency
  daysToExpire: number | null
  cloudAccountId: number | null
  serviceCount: number
  cloudAccount: { id: number; entityName: string; account: string } | null
}
export interface AssetServiceDTO extends ProjectAsset {
  systemModule: string
  serverId: number | null
  hostIp: string
  port: number
  redisHost: string | null
  redisDb: number | null
  env: AssetEnv
  server: { id: number; name: string; ip: string; purpose: string } | null
}
export interface AssetMiniProgramDTO extends ProjectAsset {
  customerName: string
  appId: string
  hasAppSecret: boolean
  appSecretMask: string | null
  adminName: string | null
  adminContact: string | null
  annualReviewDate: string | null
  reviewUrgency: AssetUrgency
  daysToReview: number | null
}
export interface AssetCloudAccountDTO extends AssetBase {
  provider: string
  entityName: string
  consoleUrl: string | null
  account: string
  hasPassword: boolean
  passwordMask: string | null
  contact: string | null
  serverCount: number
  domainCount: number
  apiEnabled: boolean
  hasApiKey: boolean
  apiAccessKeyIdMask: string | null
  apiAccessKeySecMask: string | null
  apiDnsReadOnly: boolean
  apiLastSyncAt: string | null
  apiLastSyncStatus: string | null
  apiLastSyncError: string | null
}
export interface AssetDomainAccountSummaryDTO {
  id: number
  entityName: string
  provider: string
  apiEnabled: boolean
  apiDnsReadOnly: boolean
  apiLastSyncAt: string | null
  apiLastSyncStatus: string | null
  domainCount: number
}
export interface AssetDomainDTO extends AssetBase {
  cloudAccountId: number | null
  provider: string
  domainName: string
  punycode: string | null
  source: AssetDomainSource
  syncStatus: AssetDomainSyncStatus
  dnsServers: string[]
  recordCount: number
  versionCode: string | null
  registerAt: string | null
  expireAt: string | null
  domainStatus: string | null
  isReadOnly: boolean
  effectiveReadOnly: boolean
  canManageRecords: boolean
  isMultiAccount: boolean
  projectId: number | null
  project: { id: number; name: string } | null
  projectIds: number[]
  projects: { id: number; name: string }[]
  cloudAccount: {
    id: number
    entityName: string
    provider: string
    apiEnabled: boolean
    apiDnsReadOnly: boolean
  } | null
  expireUrgency: AssetUrgency
  daysToExpire: number | null
  lastSyncedAt: string | null
}
export interface DnsRecordDTO {
  recordId: string
  domainName: string
  rr: string
  fullDomain: string
  type: string
  value: string
  ttl: number
  line: string
  priority: number | null
  status: 'ENABLE' | 'DISABLE'
  locked: boolean
  weight: number | null
  remark: string | null
  updateTimestamp: number | null
  matchedServer: { id: number; name: string; ip: string; env: AssetEnv; purpose: string } | null
}
export interface DomainNsCheckResultDTO {
  domainName: string
  status: 'MATCH' | 'MISMATCH' | 'UNCONFIGURED' | 'ERROR'
  expectedNs: string[]
  actualNs: string[]
  resolverUsed: string
  checkedAt: string
  message: string
}
export interface DnsRecordProbeResultDTO {
  fqdn: string
  type: string
  expectedValue: string
  status: 'MATCHED' | 'MISMATCH' | 'NOT_FOUND' | 'UNSUPPORTED' | 'ERROR'
  actualValues: string[]
  resolverUsed: string
  latencyMs: number
  checkedAt: string
  message: string
}
export interface AliyunApiTestResultDTO {
  ok: boolean
  alidns: { ok: boolean; count?: number; message: string }
  domain: { ok: boolean; count?: number; message: string }
}
export interface AliyunSyncAccountResultDTO {
  cloudAccountId: number
  entityName: string
  ok: boolean
  alidnsCount: number
  domainCount: number
  created: number
  updated: number
  removed: number
  warnings: string[]
  error: string | null
}
export interface AliyunSyncSummaryDTO {
  totalAccounts: number
  succeededAccounts: number
  failedAccounts: number
  created: number
  updated: number
  removed: number
  accounts: AliyunSyncAccountResultDTO[]
}
export interface AssetRows {
  servers: AssetServerDTO
  services: AssetServiceDTO
  miniPrograms: AssetMiniProgramDTO
  cloudAccounts: AssetCloudAccountDTO
}
export interface RedisHostDTO {
  redisHost: string
  serverName: string | null
  usedDbCount: number
  serviceCount: number
  slots: {
    db: number
    status: 'FREE' | 'SINGLE' | 'SHARED'
    services: Pick<AssetServiceDTO, 'id' | 'name' | 'hostIp' | 'port' | 'env'>[]
  }[]
}
export interface AssetPreview {
  previewToken: string
  fileName: string
  warnings: string[]
  stats: Record<AssetKind, { total: number; duplicates: number }>
  rows: Record<AssetKind, Record<string, string | number | boolean | null>[]>
}
export type AssetImportResult = Record<AssetKind, { created: number; updated: number; skipped: number }>
export interface AssetAuditDTO {
  id: number
  action: string
  targetType: string
  targetLabel: string
  detail: string | null
  createdAt: string
  operator: { realName: string } | null
}
export type ServerLogSourceType = 'DOCKER' | 'FILE'
export type ServerSshCredentialSource = 'PERSONAL' | 'SERVER' | 'NONE'
export interface ServerSshCredentialStatusDTO {
  source: ServerSshCredentialSource
  hasPersonal: boolean
  personalAccount: string | null
  personalPasswordMask: string | null
  personalLastVerifiedAt: string | null
  hasServerDefault: boolean
  serverAccount: string | null
}
export interface ServerLogContainerDTO {
  name: string
  image: string
  status: string
  ports: string
  running: boolean
}
export interface ServerLogFileDTO {
  name: string
  path: string
  size: number
  mtime: string
}
export interface ServerLogDirDTO {
  label: string
  dirPath: string
  ports: number[]
  files: ServerLogFileDTO[]
  defaultFilePath: string | null
}
export interface ServerLogSourcesDTO {
  server: {
    id: number
    name: string
    ip: string
    env: AssetEnv
  }
  credentialSource: 'PERSONAL' | 'SERVER'
  sshAccount: string
  sshHost: string
  usedInternalIp: boolean
  containers: ServerLogContainerDTO[]
  logDirs: ServerLogDirDTO[]
  discoveredAt: string
}
export interface ServerLogTailResultDTO {
  content: string
  lineCount: number
  truncated: boolean
  fetchedAt: string
}
