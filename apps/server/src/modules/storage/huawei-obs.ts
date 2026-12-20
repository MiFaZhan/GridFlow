import crypto from 'node:crypto'
import type { HuaweiObsAcl, HuaweiObsTestResultDTO } from '@proj-manager/shared'
import { HttpError } from '../../lib/errors.js'

export interface HuaweiObsRuntimeConfig {
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  pathPrefix: string
  customDomain: string
  acl: HuaweiObsAcl
}

export class HuaweiObsError extends HttpError {
  constructor(statusCode: number, message: string, code = 'HUAWEI_OBS_ERROR') {
    super(statusCode, code, message)
    this.name = 'HuaweiObsError'
  }
}

export function normalizeObsEndpoint(rawEndpoint: string, bucket = ''): string {
  let host = rawEndpoint
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase()
  const cleanBucket = bucket.trim().toLowerCase()
  if (cleanBucket && host.startsWith(`${cleanBucket}.`)) {
    host = host.slice(cleanBucket.length + 1)
  }
  return host
}

export function normalizeObsPrefix(rawPrefix: string | null | undefined): string {
  return (rawPrefix ?? '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
}

function encodeObsKey(key: string): string {
  return key
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    )
    .join('/')
}

function extractXmlTag(xml: string, tag: string): string | null {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'))
  return match ? match[1].trim() : null
}

function mapObsError(httpStatus: number, xmlBody: string, fallbackAction: string): HuaweiObsError {
  const code = extractXmlTag(xmlBody, 'Code') || `HTTP_${httpStatus}`
  const msg = extractXmlTag(xmlBody, 'Message') || ''
  const suffix = msg ? `（${msg}）` : ''

  if (code === 'InvalidAccessKeyId') {
    return new HuaweiObsError(422, `华为云 Access Key ID (AK) 不存在或已禁用${suffix}`, code)
  }
  if (code === 'SignatureDoesNotMatch') {
    return new HuaweiObsError(422, `华为云 Secret Access Key (SK) 校验失败，请核对密钥${suffix}`, code)
  }
  if (code === 'NoSuchBucket' || (httpStatus === 404 && fallbackAction === 'HEAD_BUCKET')) {
    return new HuaweiObsError(
      422,
      `指定的 OBS 桶（Bucket）不存在，请检查桶名与区域 Endpoint 是否一致${suffix}`,
      'NoSuchBucket'
    )
  }
  if (code === 'AccessDenied' || httpStatus === 403) {
    return new HuaweiObsError(
      422,
      `当前华为云账号缺少该 OBS 桶的操作权限（或对象 ACL 不允许设置 public-read）${suffix}`,
      'AccessDenied'
    )
  }
  if (code === 'PermanentRedirect' || httpStatus === 301) {
    return new HuaweiObsError(
      422,
      `OBS 桶与 Endpoint 所属区域不匹配，请核对桶所在区域的 Endpoint（如 obs.cn-north-4.myhuaweicloud.com）`,
      'PermanentRedirect'
    )
  }
  if (httpStatus === 404) {
    return new HuaweiObsError(404, `OBS 对象不存在${suffix}`, 'NoSuchKey')
  }
  const status = httpStatus === 401 ? 422 : httpStatus >= 400 && httpStatus < 500 ? 400 : 502
  return new HuaweiObsError(status, `华为云 OBS 请求失败（HTTP ${httpStatus}）${suffix}`, code)
}

function signObsRequest(params: {
  method: 'HEAD' | 'GET' | 'PUT' | 'DELETE'
  bucket: string
  encodedKey: string
  accessKeyId: string
  secretAccessKey: string
  contentType?: string
  contentMd5?: string
  obsHeaders?: Record<string, string>
  dateHeader: string
}): string {
  const canonicalObsHeaders = Object.entries(params.obsHeaders ?? {})
    .map(([k, v]) => [k.toLowerCase(), v.trim()] as const)
    .filter(([k]) => k.startsWith('x-obs-'))
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}:${v}\n`)
    .join('')

  const canonicalResource = params.encodedKey
    ? `/${params.bucket}/${params.encodedKey}`
    : `/${params.bucket}/`

  const stringToSign = [
    params.method,
    params.contentMd5 ?? '',
    params.contentType ?? '',
    params.dateHeader,
    `${canonicalObsHeaders}${canonicalResource}`
  ].join('\n')

  const signature = crypto
    .createHmac('sha1', params.secretAccessKey)
    .update(stringToSign, 'utf8')
    .digest('base64')

  return `OBS ${params.accessKeyId}:${signature}`
}

async function obsFetch(
  cfg: HuaweiObsRuntimeConfig,
  options: {
    method: 'HEAD' | 'GET' | 'PUT' | 'DELETE'
    key?: string
    body?: Buffer
    contentType?: string
    obsHeaders?: Record<string, string>
    timeoutMs?: number
    actionName: string
  }
): Promise<Response> {
  const bucket = cfg.bucket.trim()
  const endpoint = normalizeObsEndpoint(cfg.endpoint, bucket)
  const accessKeyId = cfg.accessKeyId.trim()
  const secretAccessKey = cfg.secretAccessKey.trim()

  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new HuaweiObsError(422, '华为云 OBS 配置不完整，请核对 Endpoint、Bucket 与 AK/SK', 'OBS_CONFIG_INCOMPLETE')
  }

  const encodedKey = options.key ? encodeObsKey(options.key) : ''
  const url = `https://${bucket}.${endpoint}/${encodedKey}`
  const dateHeader = new Date().toUTCString()
  const contentType = options.contentType ?? ''
  const contentMd5 = options.body ? crypto.createHash('md5').update(options.body).digest('base64') : ''

  const authorization = signObsRequest({
    method: options.method,
    bucket,
    encodedKey,
    accessKeyId,
    secretAccessKey,
    contentType,
    contentMd5,
    obsHeaders: options.obsHeaders,
    dateHeader
  })

  const headers: Record<string, string> = {
    Date: dateHeader,
    Authorization: authorization,
    ...(options.obsHeaders ?? {})
  }
  if (contentType) headers['Content-Type'] = contentType
  if (contentMd5) headers['Content-MD5'] = contentMd5

  let response: Response
  try {
    response = await fetch(url, {
      method: options.method,
      headers,
      body: options.body ? new Uint8Array(options.body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 20000)
    })
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    throw new HuaweiObsError(
      502,
      isTimeout
        ? `连接华为云 OBS (${bucket}.${endpoint}) 超时，请稍后重试`
        : `无法连接到华为云 OBS (${bucket}.${endpoint})，请检查 Endpoint 拼写与服务器网络`,
      'OBS_NETWORK_ERROR'
    )
  }

  if (!response.ok) {
    const xml = options.method === 'HEAD' ? '' : await response.text().catch(() => '')
    throw mapObsError(response.status, xml, options.actionName)
  }

  return response
}

export function buildObsPublicUrl(cfg: Pick<HuaweiObsRuntimeConfig, 'endpoint' | 'bucket' | 'customDomain'>, key: string): string {
  const encodedKey = encodeObsKey(key)
  const custom = cfg.customDomain.trim().replace(/\/+$/, '')
  if (custom) {
    const base = /^https?:\/\//i.test(custom) ? custom : `https://${custom}`
    return `${base}/${encodedKey}`
  }
  const bucket = cfg.bucket.trim()
  const endpoint = normalizeObsEndpoint(cfg.endpoint, bucket)
  return `https://${bucket}.${endpoint}/${encodedKey}`
}

const INTERNAL_NOTES_KEY_RE = /(?:^|\/)internal-notes(?:\/|$)/i

export async function putObsObject(
  cfg: HuaweiObsRuntimeConfig,
  input: {
    key: string
    body: Buffer
    contentType: string
    timeoutMs?: number
    acl?: HuaweiObsAcl | 'private'
  }
): Promise<void> {
  const obsHeaders: Record<string, string> = {}
  const isInternalKey = INTERNAL_NOTES_KEY_RE.test(input.key.trim())
  const effectiveAcl = isInternalKey ? 'private' : (input.acl ?? cfg.acl)
  if (effectiveAcl === 'private') {
    obsHeaders['x-obs-acl'] = 'private'
  } else if (effectiveAcl === 'public-read') {
    obsHeaders['x-obs-acl'] = 'public-read'
  }
  await obsFetch(cfg, {
    method: 'PUT',
    key: input.key,
    body: input.body,
    contentType: input.contentType,
    obsHeaders,
    timeoutMs: input.timeoutMs,
    actionName: 'PUT_OBJECT'
  })
}

export function buildObsPresignedPutUrl(
  cfg: HuaweiObsRuntimeConfig,
  input: { key: string; contentType: string; expiresInSeconds?: number }
): { uploadUrl: string; headers: Record<string, string> } {
  const bucket = cfg.bucket.trim()
  const endpoint = normalizeObsEndpoint(cfg.endpoint, bucket)
  const accessKeyId = cfg.accessKeyId.trim()
  const secretAccessKey = cfg.secretAccessKey.trim()
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new HuaweiObsError(422, '华为云 OBS 配置不完整，请核对 Endpoint、Bucket 与 AK/SK', 'OBS_CONFIG_INCOMPLETE')
  }

  const encodedKey = encodeObsKey(input.key)
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, input.expiresInSeconds ?? 900)
  const headers: Record<string, string> = {
    'Content-Type': input.contentType
  }
  let canonicalObsHeaders = ''
  if (cfg.acl === 'public-read') {
    headers['x-obs-acl'] = 'public-read'
    canonicalObsHeaders = 'x-obs-acl:public-read\n'
  }

  const canonicalResource = `/${bucket}/${encodedKey}`
  const stringToSign = ['PUT', '', input.contentType, String(expires), `${canonicalObsHeaders}${canonicalResource}`].join(
    '\n'
  )
  const signature = crypto
    .createHmac('sha1', secretAccessKey)
    .update(stringToSign, 'utf8')
    .digest('base64')

  const qs = new URLSearchParams({
    AccessKeyId: accessKeyId,
    Expires: String(expires),
    Signature: signature
  })
  return {
    uploadUrl: `https://${bucket}.${endpoint}/${encodedKey}?${qs.toString()}`,
    headers
  }
}

export async function getObsObject(
  cfg: HuaweiObsRuntimeConfig,
  key: string,
  options?: { timeoutMs?: number }
): Promise<{ buffer: Buffer; contentType: string; etag: string | null }> {
  const res = await obsFetch(cfg, {
    method: 'GET',
    key,
    timeoutMs: options?.timeoutMs,
    actionName: 'GET_OBJECT'
  })
  const arr = await res.arrayBuffer()
  return {
    buffer: Buffer.from(arr),
    contentType: res.headers.get('content-type') || 'application/octet-stream',
    etag: res.headers.get('etag')
  }
}

export async function deleteObsObject(cfg: HuaweiObsRuntimeConfig, key: string): Promise<void> {
  await obsFetch(cfg, {
    method: 'DELETE',
    key,
    actionName: 'DELETE_OBJECT'
  })
}

export async function testHuaweiObsConnection(cfg: HuaweiObsRuntimeConfig): Promise<HuaweiObsTestResultDTO> {
  try {
    await obsFetch(cfg, {
      method: 'HEAD',
      actionName: 'HEAD_BUCKET',
      timeoutMs: 12000
    })
  } catch (err) {
    return {
      ok: false,
      bucketReachable: false,
      writeVerified: false,
      message: err instanceof Error ? err.message : '连接华为云 OBS 失败'
    }
  }

  // Probe write + cleanup a tiny temporary object under pathPrefix to verify PUT permission & ACL setting
  const prefix = normalizeObsPrefix(cfg.pathPrefix) || 'gridflow/work-items'
  const probeKey = `${prefix}/.pm-obs-probe-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.txt`
  try {
    await putObsObject(cfg, {
      key: probeKey,
      body: Buffer.from('gridflow-obs-probe', 'utf8'),
      contentType: 'text/plain; charset=utf-8'
    })
    await deleteObsObject(cfg, probeKey).catch(() => {})
    return {
      ok: true,
      bucketReachable: true,
      writeVerified: true,
      message: `华为云 OBS 连通正常：Bucket「${cfg.bucket}」可访问且上传写入权限校验通过`
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '写入测试失败'
    return {
      ok: false,
      bucketReachable: true,
      writeVerified: false,
      message: `Bucket「${cfg.bucket}」可连通，但上传写入探针失败：${msg}`
    }
  }
}
