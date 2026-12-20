import type { AppReleasePackageType } from '@proj-manager/shared'

const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001f\u007f]/
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const DEEP_LINK_PREFIX_RE = /^[a-z][a-z0-9+.-]*:\/\//i

const STORE_DEEP_LINK_SCHEMES = new Set([
  'market:',
  'itms-apps:',
  'hap:',
  'appmarket:',
  'mimarket:',
  'oppomarket:',
  'vivomarket:',
  'hicloud:'
])

function isValidIpv4(hostname: string): boolean {
  if (!IPV4_RE.test(hostname)) return false
  return hostname.split('.').every((part) => {
    const n = Number(part)
    return Number.isInteger(n) && n >= 0 && n <= 255
  })
}

function isValidHttpHostname(hostname: string): boolean {
  if (!hostname) return false
  if (CONTROL_OR_WHITESPACE_RE.test(hostname)) return false
  if (hostname === 'localhost') return true
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.length > 2
  }
  if (isValidIpv4(hostname)) return true
  if (hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) {
    return false
  }
  const labels = hostname.split('.')
  if (labels.length < 2) return false
  return labels.every((label) => DOMAIN_LABEL_RE.test(label))
}

export function isValidStrictHttpUrl(raw: string, requireHttps = false): boolean {
  const val = raw.trim()
  if (!val || CONTROL_OR_WHITESPACE_RE.test(val)) return false
  let parsed: URL
  try {
    parsed = new URL(val)
  } catch {
    return false
  }
  const proto = parsed.protocol.toLowerCase()
  if (requireHttps) {
    if (proto !== 'https:') return false
  } else if (proto !== 'https:' && proto !== 'http:') {
    return false
  }
  return isValidHttpHostname(parsed.hostname)
}

export function isValidStrictHttpsUrl(raw: string): boolean {
  return isValidStrictHttpUrl(raw, true)
}

export function isValidObsProxyDownloadUrl(raw: string): boolean {
  const val = raw.trim()
  if (!val || CONTROL_OR_WHITESPACE_RE.test(val)) return false
  if (!val.startsWith('/api/storage/obs/')) return false
  if (val.length <= '/api/storage/obs/'.length) return false
  if (val.includes('..') || val.includes('\\')) return false
  try {
    const parsed = new URL(val, 'http://local.invalid')
    return parsed.pathname.startsWith('/api/storage/obs/')
  } catch {
    return false
  }
}

function isValidStoreDeepLink(raw: string, allowedSchemes: ReadonlySet<string>): boolean {
  const val = raw.trim()
  if (!val || CONTROL_OR_WHITESPACE_RE.test(val)) return false
  if (!DEEP_LINK_PREFIX_RE.test(val)) return false
  let parsed: URL
  try {
    parsed = new URL(val)
  } catch {
    return false
  }
  const proto = parsed.protocol.toLowerCase()
  if (!allowedSchemes.has(proto)) return false
  const hasHost = Boolean(parsed.hostname && !CONTROL_OR_WHITESPACE_RE.test(parsed.hostname))
  const hasPath = Boolean(parsed.pathname && parsed.pathname !== '/')
  return hasHost || hasPath
}

export function isValidPackageDownloadUrl(
  raw: string,
  packageType?: AppReleasePackageType
): boolean {
  const val = raw.trim()
  if (!val || CONTROL_OR_WHITESPACE_RE.test(val)) return false
  if (isValidObsProxyDownloadUrl(val)) return true
  if (isValidStrictHttpUrl(val, false)) return true

  if (!packageType || packageType === 'STORE') {
    return isValidStoreDeepLink(val, STORE_DEEP_LINK_SCHEMES)
  }
  if (packageType === 'HAP') {
    return isValidStoreDeepLink(val, new Set(['hap:']))
  }
  return false
}

export function validatePackageDownloadUrl(
  packageType: AppReleasePackageType,
  forceUpdate: boolean,
  downloadUrl: string
): string | null {
  const trimmed = downloadUrl.trim()
  if (!trimmed) {
    if (packageType === 'STORE' && !forceUpdate) return null
    return packageType === 'STORE'
      ? '强制应用市场更新请填写有效的应用市场链接（如 https://...）'
      : '请上传安装包或填写下载地址'
  }
  if (!isValidPackageDownloadUrl(trimmed, packageType)) {
    return packageType === 'STORE'
      ? '应用市场链接格式无效，请填写合法的 https://、http:// 或商店深链（market://、itms-apps://、hap:// 等，且不含空白或控制字符）'
      : '下载地址格式无效，请填写合法的 https://、http:// 或 /api/storage/obs/ 地址（不含空白或控制字符）'
  }
  return null
}
