import { env } from '../config/env.js'

export type RateLimitScope = 'captcha_challenge' | 'captcha_verify' | 'login'

export interface IpRateCheckResult {
  allowed: boolean
  retryAfterSec: number
}

export interface AccountLockoutCheckResult {
  locked: boolean
  retryAfterSec: number
}

export interface AccountFailureRecordResult {
  locked: boolean
  retryAfterSec: number
  remainingAttempts: number
}

interface AccountFailureState {
  failures: number[]
  lockedUntil: number
}

export interface LoginRateLimiterOptions {
  now?: () => number
  maxAttempts?: number
  windowMs?: number
  lockoutDurationMs?: number
  ipWindowMs?: number
  ipLimits?: Partial<Record<RateLimitScope, number>>
}

const MAX_IP_KEYS = 10_000
const MAX_ACCOUNT_KEYS = 10_000

function normalizeUsername(username: string): string {
  return username.trim().toLowerCase()
}

function normalizeIp(ip: string | null | undefined): string {
  const cleaned = (ip || '').trim()
  return cleaned || 'unknown'
}

export function formatRetryWaitLabel(retryAfterSec: number): string {
  const safeSec = Math.max(1, Math.ceil(retryAfterSec))
  if (safeSec < 60) return `${safeSec} 秒`
  const mins = Math.ceil(safeSec / 60)
  return `${mins} 分钟`
}

export class LoginRateLimiter {
  private readonly ipHits = new Map<string, number[]>()
  private readonly accountStates = new Map<string, AccountFailureState>()
  private readonly now: () => number
  private readonly maxAttempts: number
  private readonly windowMs: number
  private readonly lockoutDurationMs: number
  private readonly ipWindowMs: number
  private readonly ipLimits: Record<RateLimitScope, number>

  constructor(options: LoginRateLimiterOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.maxAttempts = options.maxAttempts ?? env.LOGIN_LOCKOUT_MAX_ATTEMPTS
    this.windowMs = options.windowMs ?? env.LOGIN_LOCKOUT_WINDOW_MINUTES * 60_000
    this.lockoutDurationMs = options.lockoutDurationMs ?? env.LOGIN_LOCKOUT_DURATION_MINUTES * 60_000
    this.ipWindowMs = options.ipWindowMs ?? 60_000
    this.ipLimits = {
      captcha_challenge: options.ipLimits?.captcha_challenge ?? env.CAPTCHA_IP_MAX_PER_MINUTE,
      captcha_verify: options.ipLimits?.captcha_verify ?? env.CAPTCHA_IP_MAX_PER_MINUTE,
      login: options.ipLimits?.login ?? env.LOGIN_IP_MAX_PER_MINUTE
    }
  }

  private enforceCap<T>(map: Map<string, T>, max: number): void {
    while (map.size >= max) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }

  /** 检查并记入一次单 IP 滑动窗口请求 */
  consumeIpQuota(scope: RateLimitScope, ip: string | null | undefined): IpRateCheckResult {
    const ts = this.now()
    const key = `${scope}:${normalizeIp(ip)}`
    const limit = this.ipLimits[scope]
    const cutoff = ts - this.ipWindowMs

    const existing = this.ipHits.get(key)
    const active = existing ? existing.filter((t) => t > cutoff) : []

    if (active.length >= limit) {
      this.ipHits.set(key, active)
      const oldest = active[0]
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.ipWindowMs - ts) / 1000))
      return { allowed: false, retryAfterSec }
    }

    if (!existing) {
      this.enforceCap(this.ipHits, MAX_IP_KEYS)
    }
    active.push(ts)
    this.ipHits.set(key, active)
    return { allowed: true, retryAfterSec: 0 }
  }

  /** 检查账号当前是否处于连续密码错误冷却锁定期 */
  checkAccountLockout(username: string): AccountLockoutCheckResult {
    const key = normalizeUsername(username)
    if (!key) return { locked: false, retryAfterSec: 0 }

    const state = this.accountStates.get(key)
    if (!state) return { locked: false, retryAfterSec: 0 }

    const ts = this.now()
    if (state.lockedUntil > ts) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((state.lockedUntil - ts) / 1000))
      }
    }

    // 锁定期已过，若窗口内也无有效失败记录则清理条目
    const cutoff = ts - this.windowMs
    const recent = state.failures.filter((t) => t > cutoff)
    if (recent.length === 0) {
      this.accountStates.delete(key)
    } else if (state.lockedUntil > 0) {
      // 刚解除锁定，清空旧失败计数重新计次
      this.accountStates.delete(key)
    }

    return { locked: false, retryAfterSec: 0 }
  }

  /** 记录一次密码/账号校验失败，达到阈值则触发冷却锁定 */
  recordAccountFailure(username: string): AccountFailureRecordResult {
    const key = normalizeUsername(username)
    if (!key) {
      return { locked: false, retryAfterSec: 0, remainingAttempts: this.maxAttempts }
    }

    const ts = this.now()
    const cutoff = ts - this.windowMs
    const existing = this.accountStates.get(key)
    const recent = existing && existing.lockedUntil <= ts ? existing.failures.filter((t) => t > cutoff) : []
    recent.push(ts)

    if (!existing) {
      this.enforceCap(this.accountStates, MAX_ACCOUNT_KEYS)
    }

    if (recent.length >= this.maxAttempts) {
      const lockedUntil = ts + this.lockoutDurationMs
      this.accountStates.set(key, {
        failures: [],
        lockedUntil
      })
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil(this.lockoutDurationMs / 1000)),
        remainingAttempts: 0
      }
    }

    this.accountStates.set(key, {
      failures: recent,
      lockedUntil: 0
    })
    return {
      locked: false,
      retryAfterSec: 0,
      remainingAttempts: Math.max(0, this.maxAttempts - recent.length)
    }
  }

  /** 登录成功后清空该账号失败记录 */
  clearAccountFailures(username: string): void {
    const key = normalizeUsername(username)
    if (key) this.accountStates.delete(key)
  }

  /** 仅供测试清理状态 */
  clear(): void {
    this.ipHits.clear()
    this.accountStates.clear()
  }
}

export const loginRateLimiter = new LoginRateLimiter()
