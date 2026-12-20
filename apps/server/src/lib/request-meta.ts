import type { FastifyRequest } from 'fastify'

/** 客户端 IP：开启 TRUST_PROXY 时 Fastify 会按 X-Forwarded-For 解析 request.ip */
export function clientIp(request: FastifyRequest): string | null {
  const ip = request.ip || ''
  return ip ? ip.replace(/^::ffff:/, '').slice(0, 64) : null
}

export function clientUserAgent(request: FastifyRequest): string | null {
  const ua = request.headers['user-agent']
  return typeof ua === 'string' && ua ? ua.slice(0, 512) : null
}

const SENSITIVE_KEY = /(passcode|accesscode|access_code|webhook|password|passwd|pwd|token|secret|accesskey|access_key|privatekey|private_key|credential|authorization|cookie)/i
// 配置、凭据和批量导入只记录字段名，避免将自由文本、链接和第三方密钥写进日志。
const FIELDS_ONLY =
  /^\/api\/(?:projects(?:\/|$)|feedback\/(?:boards|tencent-docs|import)(?:\/|$)|storage\/obs\/(?:config|test)|yunxiao\/(?:config|binding|users\/)|assets\/(?:cloud-accounts|servers|mini-programs|excel\/import)|demo-portal\/(?:products|security|webhook)(?:\/|$)|auth\/password|users(?:\/|$)|excel\/import)/
const MAX_STRING = 300
const MAX_ARRAY = 20
const MAX_DEPTH = 4
const MAX_SUMMARY = 2000

function isSensitiveKey(key: string) {
  return key.toLowerCase() === 'pat' || SENSITIVE_KEY.test(key)
}

function sanitize(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    if (value.startsWith('data:')) return '[内嵌文件]'
    // 富文本里的 base64 图片体积大且无审计价值
    const compact = value.replace(/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g, '[内嵌图片]')
    return compact.length > MAX_STRING ? `${compact.slice(0, MAX_STRING)}…` : compact
  }
  if (typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[…]'
  if (Array.isArray(value)) {
    const head = value.slice(0, MAX_ARRAY).map((v) => sanitize(v, depth + 1))
    return value.length > MAX_ARRAY ? [...head, `…共 ${value.length} 项`] : head
  }
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSensitiveKey(key) ? (val === null || val === '' ? val : '***') : sanitize(val, depth + 1)
  }
  return out
}

/** 生成操作日志请求摘要：路由参数 + 请求体（或导出类 GET 的查询参数），敏感字段一律替换为 *** */
export function buildRequestSummary(request: FastifyRequest): string | null {
  const parts: Record<string, unknown> = {}
  const params = request.params as Record<string, unknown> | undefined
  if (params && Object.keys(params).length) parts.params = sanitize(params, 0)

  if (request.method === 'GET') {
    const query = request.query as Record<string, unknown> | undefined
    if (query && Object.keys(query).length) parts.query = sanitize(query, 0)
  } else if (request.isMultipart()) {
    parts.body = '[文件上传]'
  } else if (request.body !== undefined && request.body !== null && request.body !== '') {
    if (FIELDS_ONLY.test(request.routeOptions?.url ?? '')) {
      parts.fields = typeof request.body === 'object' ? Object.keys(request.body).slice(0, MAX_ARRAY) : []
    } else {
      parts.body = sanitize(request.body, 0)
    }
  }

  if (!Object.keys(parts).length) return null
  const text = JSON.stringify(parts)
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text
}

/** 从路由参数中取主要操作对象 ID，便于列表展示与检索 */
export function pickTargetId(request: FastifyRequest): string | null {
  const params = (request.params || {}) as Record<string, unknown>
  const raw = params.recordId ?? params.runId ?? params.id ?? params.userId ?? params.pipelineId ?? params.code
  return raw === undefined || raw === null || raw === '' ? null : String(raw).slice(0, 64)
}
