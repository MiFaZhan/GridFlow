/** 系统管理 · 登录日志 / 操作日志 */

export type LoginFailReason =
  | 'USER_NOT_FOUND'
  | 'WRONG_PASSWORD'
  | 'USER_DISABLED'
  | 'CAPTCHA_FAILED'
  | 'RATE_LIMITED'

export type LoginType = 'PASSWORD' | 'SESSION_RESUME'

export const LOGIN_TYPE_LABELS: Record<LoginType, string> = {
  PASSWORD: '密码登录',
  SESSION_RESUME: '会话续登'
}

export const LOGIN_FAIL_REASON_LABELS: Record<LoginFailReason, string> = {
  USER_NOT_FOUND: '账号不存在',
  WRONG_PASSWORD: '密码错误',
  USER_DISABLED: '账号已停用',
  CAPTCHA_FAILED: '人机验证未通过',
  RATE_LIMITED: '登录频率受限'
}

/** 操作日志模块（服务端路由对照表与前端筛选共用） */
export const OPERATION_LOG_MODULES = [
  '客户反馈',
  '需求',
  '迭代',
  '项目',
  'Excel',
  '资源台账',
  '帮助中心',
  '产品演示',
  '版本发布',
  '云效',
  '成员管理',
  '角色权限',
  '基础管理',
  '个人中心',
  '其他'
] as const

export type OperationLogModule = (typeof OPERATION_LOG_MODULES)[number]

export interface LoginLogDTO {
  id: number
  userId: number | null
  username: string
  realName: string | null
  loginType: LoginType
  success: boolean
  failReason: LoginFailReason | null
  ip: string | null
  userAgent: string | null
  createdAt: string
}

export interface OperationLogDTO {
  id: number
  userId: number | null
  username: string | null
  realName: string | null
  module: string
  action: string
  method: string
  route: string
  targetId: string | null
  summary: string | null
  statusCode: number
  success: boolean
  durationMs: number
  ip: string | null
  userAgent: string | null
  createdAt: string
}

export interface LogPagination {
  page: number
  pageSize: number
  total: number
  totalPages: number
}

export interface LoginLogPagedResponse {
  items: LoginLogDTO[]
  pagination: LogPagination
}

export interface OperationLogPagedResponse {
  items: OperationLogDTO[]
  pagination: LogPagination
}

export interface LoginLogSummaryDTO {
  /** 今日登录/活跃的去重用户数（含密码登录、会话续登与操作记录） */
  todayLoginUsers: number
  /** 今日登录失败次数 */
  todayFailedLogins: number
  /** 近 7 天活跃去重用户数（含密码登录、会话续登与操作记录） */
  activeUsers7d: number
  /** 今日操作次数 */
  todayOperations: number
  /** 日志保留天数 */
  retentionDays: number
}
