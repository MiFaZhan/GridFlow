import crypto from 'node:crypto'
import 'dotenv/config'

export interface LoginCaptchaEnvResolution {
  enabled: boolean
  forcedByProduction: boolean
  ignoredDisableFlag: boolean
}

/**
 * 解析登录人机验证开关：
 * - 生产环境（NODE_ENV=production）强制锁定开启，忽略任何关闭配置，杜绝发版误关导致公网裸奔；
 * - 非生产环境默认开启，可通过 LOGIN_CAPTCHA_ENABLED=false 暂时关闭，便于本地开发与调试。
 */
export function resolveLoginCaptchaEnabled(
  nodeEnv: string | undefined,
  rawFlag: string | undefined
): LoginCaptchaEnvResolution {
  const isProd = (nodeEnv || '').trim().toLowerCase() === 'production'
  const normalized = (rawFlag ?? '').trim().toLowerCase()
  const explicitlyDisabled = normalized === 'false' || normalized === '0' || normalized === 'off'
  if (isProd) {
    return {
      enabled: true,
      forcedByProduction: true,
      ignoredDisableFlag: explicitlyDisabled
    }
  }
  return {
    enabled: !explicitlyDisabled,
    forcedByProduction: false,
    ignoredDisableFlag: false
  }
}

const nodeEnv = process.env.NODE_ENV || 'development'
const loginCaptchaResolution = resolveLoginCaptchaEnabled(nodeEnv, process.env.LOGIN_CAPTCHA_ENABLED)

function resolveJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim()
  if (configured) return configured
  if (nodeEnv === 'production') {
    throw new Error('JWT_SECRET environment variable must be configured in production')
  }
  const ephemeral = crypto.randomBytes(32).toString('hex')
  console.warn('[env] JWT_SECRET not set; generated ephemeral dev secret for this process')
  return ephemeral
}
export const env = {
  PORT: Number(process.env.PORT || 3001),
  HOST: process.env.HOST || '0.0.0.0',
  DATABASE_URL: process.env.DATABASE_URL || '',
  JWT_SECRET: resolveJwtSecret(),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  CORS_ORIGIN:
    process.env.CORS_ORIGIN !== undefined
      ? process.env.CORS_ORIGIN.trim()
      : nodeEnv === 'production'
        ? ''
        : 'http://localhost:5173',
  YUNXIAO_API_BASE_URL: process.env.YUNXIAO_API_BASE_URL || 'https://openapi-rdc.aliyuncs.com',
  YUNXIAO_DEFAULT_ORG_ID: process.env.YUNXIAO_DEFAULT_ORG_ID?.trim() || '',
  YUNXIAO_DEFAULT_ORG_NAME: process.env.YUNXIAO_DEFAULT_ORG_NAME?.trim() || '',
  YUNXIAO_TOKEN_SECRET: process.env.YUNXIAO_TOKEN_SECRET || '',
  ASSET_SECRET_KEY: process.env.ASSET_SECRET_KEY || '',
  AUTO_MIGRATE_DDL: process.env.AUTO_MIGRATE_DDL !== 'false' && process.env.AUTO_MIGRATE_DDL !== '0',
  /** 部署在 Nginx 等反向代理之后时设为 true，日志与登录限流才能从 X-Forwarded-For 取到真实客户端 IP */
  TRUST_PROXY: process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1',
  /** 登录日志与操作日志保留天数 */
  LOG_RETENTION_DAYS: Math.max(1, Number(process.env.LOG_RETENTION_DAYS) || 180),
  /** 登录滑块人机验证开关（NODE_ENV=production 时代码级强制为 true） */
  LOGIN_CAPTCHA_ENABLED: loginCaptchaResolution.enabled,
  LOGIN_CAPTCHA_FORCED_BY_PROD: loginCaptchaResolution.forcedByProduction,
  LOGIN_CAPTCHA_IGNORED_DISABLE_FLAG: loginCaptchaResolution.ignoredDisableFlag,
  /** 防暴破：同账号连续密码错误最大次数（窗口期内达到后触发冷却锁定） */
  LOGIN_LOCKOUT_MAX_ATTEMPTS: Math.max(3, Number(process.env.LOGIN_LOCKOUT_MAX_ATTEMPTS) || 5),
  /** 防暴破：账号失败统计窗口（分钟） */
  LOGIN_LOCKOUT_WINDOW_MINUTES: Math.max(1, Number(process.env.LOGIN_LOCKOUT_WINDOW_MINUTES) || 15),
  /** 防暴破：账号触发锁定后的冷却时长（分钟） */
  LOGIN_LOCKOUT_DURATION_MINUTES: Math.max(1, Number(process.env.LOGIN_LOCKOUT_DURATION_MINUTES) || 15),
  /** 防暴破：单 IP 每分钟最大登录尝试次数 */
  LOGIN_IP_MAX_PER_MINUTE: Math.max(5, Number(process.env.LOGIN_IP_MAX_PER_MINUTE) || 20),
  /** 防暴破：单 IP 每分钟最大验证码拉取/校验次数 */
  CAPTCHA_IP_MAX_PER_MINUTE: Math.max(10, Number(process.env.CAPTCHA_IP_MAX_PER_MINUTE) || 30),
  /** 帮助中心 PDF 导出字体路径（如 NotoSansSC-Regular.ttf），未配置时自动探测本机中文字体 */
  HELP_PDF_FONT_PATH: (process.env.HELP_PDF_FONT_PATH || '').trim(),
  /** 帮助中心导出任务缓存目录（默认位于项目数据目录） */
  HELP_EXPORT_DIR: (process.env.HELP_EXPORT_DIR || '').trim(),
  /** 帮助中心公开访问域名默认兜底（可被系统设置项 help_public_base_url 覆盖） */
  HELP_PUBLIC_BASE_URL: (process.env.HELP_PUBLIC_BASE_URL || '').trim(),
  /** 产品演示门户定时探活开关（默认开启，设为 false/0 可在单测或离线环境关闭） */
  DEMO_HEALTH_CHECK_ENABLED:
    process.env.DEMO_HEALTH_CHECK_ENABLED !== 'false' && process.env.DEMO_HEALTH_CHECK_ENABLED !== '0',
  /** 产品演示门户定时探活间隔（毫秒，默认 5 分钟） */
  DEMO_HEALTH_CHECK_INTERVAL_MS: Math.max(
    30_000,
    Number(process.env.DEMO_HEALTH_CHECK_INTERVAL_MS) || 5 * 60 * 1000
  ),
  /** 产品演示门户初始内部访问口令（仅在数据库未设置口令时用于首次初始化） */
  DEMO_INIT_ACCESS_CODE: (process.env.DEMO_INIT_ACCESS_CODE || '').trim(),
  NODE_ENV: nodeEnv
}
