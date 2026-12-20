/** 产品演示门户（公开展示与后台配置共用类型） */

export type DemoPortalTheme = 'light' | 'tint'

export interface DemoValuePoint {
  head: string
  sub: string
}

export interface DemoSubLink {
  label: string
  url: string
}

export interface DemoCompanyMetric {
  value: string
  suffix?: string
  label: string
}

export interface DemoCompanyProfileDTO {
  name: string
  bio: string
  qualifications: string[]
  metrics: DemoCompanyMetric[]
  clients: string
  address: string
  hotline: string
  helpUrl: string
  brochureUrl: string
}

export interface DemoHealthStatusDTO {
  code: string
  targetUrl: string
  httpStatus: number
  latencyMs: number
  isHealthy: boolean
  errorMsg: string
  checkedAt: string
}

export interface PublicDemoProductDTO {
  code: string
  theme: DemoPortalTheme
  indexLabel: string
  audience: string
  productName: string
  thesis: string
  valuePoints: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl: string
  subLinks: DemoSubLink[]
  tenantName: string
  miniappName: string
  miniappDesc: string
  miniappQrUrl: string
  health: DemoHealthStatusDTO | null
  credentialsConfigured: boolean
  /** 仅通过内部口令解锁后下发 */
  demoUsername?: string
  /** 仅通过内部口令解锁后下发 */
  demoPassword?: string
}

export interface PublicDemoPortalResponse {
  unlocked: boolean
  company: DemoCompanyProfileDTO
  products: PublicDemoProductDTO[]
}

export interface DemoPortalProductDTO {
  id: number
  code: string
  theme: DemoPortalTheme
  indexLabel: string
  audience: string
  productName: string
  thesis: string
  valuePoints: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl: string
  subLinks: DemoSubLink[]
  tenantName: string
  demoUsername: string
  hasPassword: boolean
  miniappName: string
  miniappDesc: string
  miniappQrUrl: string
  sortOrder: number
  isEnabled: boolean
  createdAt: string
  updatedAt: string
}

export interface DemoHealthLogDTO {
  id: number
  productCode: string
  targetUrl: string
  httpStatus: number
  latencyMs: number
  isHealthy: boolean
  errorMsg: string
  checkedAt: string
}

export interface DemoAuditLogDTO {
  id: number
  action: string
  clientIp: string
  userAgent: string
  detail: string
  createdAt: string
}

export interface DemoPortalBootstrapDTO {
  products: DemoPortalProductDTO[]
  company: DemoCompanyProfileDTO
  security: {
    hasAccessCode: boolean
    alertWebhookUrl: string
  }
  healthSnapshot: Record<string, DemoHealthStatusDTO>
  healthLogs: DemoHealthLogDTO[]
  auditLogs: DemoAuditLogDTO[]
}

export interface DemoPortalProductUpsertPayload {
  code?: string
  theme?: DemoPortalTheme
  indexLabel?: string
  audience?: string
  productName: string
  thesis?: string
  valuePoints?: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl?: string
  subLinks?: DemoSubLink[]
  tenantName?: string
  demoUsername?: string
  demoPassword?: string
  clearPassword?: boolean
  miniappName?: string
  miniappDesc?: string
  miniappQrUrl?: string
  sortOrder?: number
  isEnabled?: boolean
}

export interface DemoPortalSecurityUpdatePayload {
  newAccessCode?: string
  alertWebhookUrl?: string
}
