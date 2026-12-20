import { z } from 'zod'
import type { AppReleasePlatform } from '@proj-manager/shared'
import { evaluateAppUpdateCheck, type CheckableAppPackage } from './checker.js'
import { isValidStrictHttpsUrl } from './url-validation.js'

const SHA256_PATTERN = /^[a-f0-9]{64}$/i
const clientPlatformEnum = z.enum(['ANDROID', 'IOS', 'HARMONY'])

export type HospitalAppUpdateType = 'wgt' | 'apk' | 'store'

export interface HospitalAppUpdateInfo {
  hasUpdate: boolean
  updateType?: HospitalAppUpdateType
  versionName?: string
  versionCode?: string
  minNativeVersionCode?: string
  forceUpdate?: boolean
  silentUpdate?: boolean
  packageUrl?: string
  packageSize?: number
  sha256?: string
  storeUrl?: string
  packageName?: string
  releaseNotes?: string
}

export interface HospitalApiEnvelope<T> {
  code: number
  msg: string
  data: T
}

export const hospitalLatestQuerySchema = z.object({
  platform: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(clientPlatformEnum),
  appId: z.string().trim().min(1, '缺少 appId 参数').max(64),
  nativeVersionName: z.string().trim().max(64).optional(),
  nativeVersionCode: z.coerce.number().int().min(0, 'nativeVersionCode 必须为非负整数').max(2_147_483_647),
  resourceVersionName: z.string().trim().max(64).optional(),
  resourceVersionCode: z.coerce
    .number()
    .int()
    .min(0, 'resourceVersionCode 必须为非负整数')
    .max(2_147_483_647),
  channel: z.string().trim().max(32).optional().default('prod')
})

export type HospitalLatestQuery = z.infer<typeof hospitalLatestQuerySchema>

export interface EvaluateHospitalAppUpdateInput {
  appKey: string
  uniAppId?: string | null
  packageName?: string | null
  appName: string
  platform: Exclude<AppReleasePlatform, 'ALL'>
  channel: string
  nativeVersionCode: number
  resourceVersionCode: number
  packages: readonly CheckableAppPackage[]
}

function getPackageUrlExtension(url: string): string {
  return url.split(/[?#]/, 1)[0].toLowerCase().split('.').pop() || ''
}

/**
 * 校验版本包是否满足 hospital-app 客户端的严格更新策略（app-update-policy.ts）：
 * - 仅支持 WGT / APK / STORE
 * - WGT / APK 必须为 HTTPS 直链、扩展名与类型一致、fileSize > 0 且含 64 位 SHA-256
 * - 强制更新的 STORE 必须提供 HTTPS storeUrl
 */
export function isHospitalCompatiblePackage(pkg: CheckableAppPackage): boolean {
  const url = pkg.downloadUrl.trim()
  if (pkg.packageType === 'WGT' || pkg.packageType === 'APK') {
    const expectedExt = pkg.packageType === 'WGT' ? 'wgt' : 'apk'
    if (!isValidStrictHttpsUrl(url)) return false
    if (getPackageUrlExtension(url) !== expectedExt) return false
    if (!Number.isSafeInteger(pkg.fileSize) || pkg.fileSize <= 0) return false
    const sha256 = (pkg.checksumSha256 ?? '').trim()
    if (!SHA256_PATTERN.test(sha256)) return false
    return true
  }
  if (pkg.packageType === 'STORE') {
    if (pkg.forceUpdate && !isValidStrictHttpsUrl(url)) return false
    return true
  }
  return false
}

/**
 * 纯函数 hospital-app 兼容更新匹配器：
 * 复用 evaluateAppUpdateCheck 的两阶段匹配（优先更高原生包 STORE/APK，再查兼容 WGT）、渠道、平台、最低基座降级与跨版本强制更新聚合能力，
 * 并输出符合 hospital-app `AppUpdateInfo` 协议的数据结构。
 */
export function evaluateHospitalAppUpdate(
  input: EvaluateHospitalAppUpdateInput
): HospitalAppUpdateInfo {
  let candidates = input.packages.filter(isHospitalCompatiblePackage)
  const currentVersionCode = Math.max(input.resourceVersionCode, input.nativeVersionCode)

  while (candidates.length > 0) {
    const result = evaluateAppUpdateCheck({
      appKey: input.appKey,
      uniAppId: input.uniAppId ?? null,
      packageName: input.packageName ?? null,
      appName: input.appName,
      platform: input.platform,
      channel: input.channel,
      currentVersionCode,
      nativeVersionCode: input.nativeVersionCode,
      deviceId: null,
      packages: candidates
    })

    if (!result.hasUpdate || !result.latest) {
      return { hasUpdate: false }
    }

    const latest = result.latest
    const isStore = latest.packageType === 'STORE'
    const normalizedUrl = latest.downloadUrl.trim()
    const storeUrl = isStore && isValidStrictHttpsUrl(normalizedUrl) ? normalizedUrl : ''

    // 若因跨版本聚合导致可选 STORE 升级为强制更新、但缺少 HTTPS 兜底链接，跳过该 STORE 继续回退匹配
    if (isStore && latest.forceUpdate && !storeUrl) {
      candidates = candidates.filter((pkg) => pkg.id !== latest.id)
      continue
    }

    const updateType = latest.packageType.toLowerCase() as HospitalAppUpdateType
    const minNativeVersionCode =
      latest.packageType === 'WGT'
        ? String(latest.minNativeVersionCode ?? (input.nativeVersionCode >= 1 ? 1 : 0))
        : latest.packageType === 'STORE'
          ? String(latest.minNativeVersionCode ?? latest.versionCode)
          : String(latest.versionCode)

    return {
      hasUpdate: true,
      updateType,
      versionName: latest.versionName,
      versionCode: String(latest.versionCode),
      minNativeVersionCode,
      forceUpdate: latest.forceUpdate,
      silentUpdate: latest.silentUpdate,
      packageUrl: isStore ? '' : normalizedUrl,
      packageSize: isStore ? 0 : latest.fileSize,
      sha256: isStore ? '' : (latest.checksumSha256 ?? '').trim().toLowerCase(),
      storeUrl,
      packageName: result.packageName ?? '',
      releaseNotes: latest.releaseNotes ?? ''
    }
  }

  return { hasUpdate: false }
}
