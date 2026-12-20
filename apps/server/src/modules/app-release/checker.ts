import crypto from 'node:crypto'
import type {
  AppReleasePackageStatus,
  AppReleasePackageType,
  AppReleasePlatform,
  AppReleaseRolloutReason,
  PublicAppUpdateCheckResultDTO
} from '@proj-manager/shared'
import { isValidPackageDownloadUrl } from './url-validation.js'

export interface CheckableAppPackage {
  id: number
  platform: AppReleasePlatform
  packageType: AppReleasePackageType
  channel: string
  versionName: string
  versionCode: number
  minNativeVersionCode: number | null
  downloadUrl: string
  fileName: string | null
  fileSize: number
  checksumSha256: string | null
  checksumMd5: string | null
  forceUpdate: boolean
  silentUpdate: boolean
  rolloutPercent: number
  whitelistDevicesJson: string
  releaseNotes: string
  status: AppReleasePackageStatus
  publishedAt: Date | null
}

export interface EvaluateAppUpdateInput {
  appKey: string
  uniAppId?: string | null
  packageName?: string | null
  appName: string
  platform: Exclude<AppReleasePlatform, 'ALL'>
  channel: string
  currentVersionCode: number
  nativeVersionCode: number | null
  deviceId: string | null
  packageTypeFilter?: AppReleasePackageType | null
  packages: readonly CheckableAppPackage[]
}

export function parseWhitelistDevices(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const set = new Set<string>()
    for (const item of parsed) {
      const val = String(item ?? '').trim()
      if (val) set.add(val)
    }
    return [...set]
  } catch {
    return []
  }
}

export function serializeWhitelistDevices(items: readonly string[] | undefined): string {
  if (!items || items.length === 0) return '[]'
  const set = new Set<string>()
  for (const item of items) {
    const val = String(item ?? '').trim()
    if (val) set.add(val)
  }
  return JSON.stringify([...set])
}

/**
 * 确定性灰度哈希分桶 [0, 99]：同一设备对同一版本包永远落入同一分桶，避免刷新抖动。
 */
export function computeDeviceBucket(appKey: string, packageId: number, deviceId: string): number {
  const digest = crypto
    .createHash('sha256')
    .update(`${appKey}:${packageId}:${deviceId.trim()}`, 'utf8')
    .digest()
  return digest.readUInt32BE(0) % 100
}

function resolveRolloutEligibility(
  appKey: string,
  pkg: CheckableAppPackage,
  deviceId: string | null
): AppReleaseRolloutReason | null {
  const normalizedDevice = deviceId?.trim() || ''
  if (normalizedDevice) {
    const whitelist = parseWhitelistDevices(pkg.whitelistDevicesJson)
    if (whitelist.includes(normalizedDevice)) {
      return 'WHITELIST'
    }
  }
  if (pkg.rolloutPercent >= 100) {
    return 'FULL'
  }
  if (pkg.rolloutPercent <= 0) {
    return null
  }
  if (!normalizedDevice) {
    // 未提供 deviceId 时无法做稳定分桶，仅接受全量包
    return null
  }
  const bucket = computeDeviceBucket(appKey, pkg.id, normalizedDevice)
  return bucket < pkg.rolloutPercent ? 'GRAY' : null
}

function isPlatformCompatible(
  pkgPlatform: AppReleasePlatform,
  clientPlatform: Exclude<AppReleasePlatform, 'ALL'>
): boolean {
  return pkgPlatform === 'ALL' || pkgPlatform === clientPlatform
}

function isNativePackageType(pkgType: AppReleasePackageType): boolean {
  return pkgType !== 'WGT'
}

function nativePackageTypePriority(pkgType: AppReleasePackageType): number {
  // 同 versionCode 下：应用市场跳转 STORE 最优先，其余整包（APK/IPA/HAP）次之
  if (pkgType === 'STORE') return 0
  return 1
}

function isValidStoreForceUrl(raw: string): boolean {
  return isValidPackageDownloadUrl(raw, 'STORE')
}

/**
 * 纯函数客户端检查更新匹配引擎（两阶段匹配）：
 * 1) 过滤 status === 'PUBLISHED'、channel 匹配、platform 兼容及 packageTypeFilter 的包，并校验灰度放量与白名单设备资格
 * 2) 第一阶段（更高原生包优先）：优先检查是否存在高于客户端 nativeVersionCode 的原生包（STORE/APK/IPA/HAP 等非 WGT），
 *    同版本号下 STORE 优先于整包；若命中则直接返回最高版本原生包并标记 nativeUpgradeRequired=true，不再下发 WGT
 * 3) 第二阶段（兼容 WGT）：仅当无更高原生包时，再从 versionCode > currentVersionCode 的 WGT 中选取最高版本，
 *    并跳过 minNativeVersionCode > nativeVersionCode 的不兼容 WGT（此时标记 nativeUpgradeRequired=true）
 * 4) 聚合中间版本强制更新标志：在同阶段（原生或兼容 WGT）内，若从客户端当前版本到目标版本之间存在任意命中资格的 forceUpdate=true 包，则强制更新生效
 */
export function evaluateAppUpdateCheck(input: EvaluateAppUpdateInput): PublicAppUpdateCheckResultDTO {
  const normalizedChannel = input.channel.trim() || 'prod'
  const effectiveNative = input.nativeVersionCode
  const nativeThreshold = effectiveNative ?? input.currentVersionCode

  const basePublished = input.packages.filter((pkg) => {
    if (pkg.status !== 'PUBLISHED') return false
    if (pkg.channel !== normalizedChannel) return false
    if (!isPlatformCompatible(pkg.platform, input.platform)) return false
    if (input.packageTypeFilter && pkg.packageType !== input.packageTypeFilter) return false
    // 直接标记为强制更新却缺少有效跳转链接的 STORE 包不可执行，提前过滤避免卡死客户端或污染强制聚合
    if (pkg.packageType === 'STORE' && pkg.forceUpdate && !isValidStoreForceUrl(pkg.downloadUrl)) {
      return false
    }
    return true
  })

  const collectEligible = (list: CheckableAppPackage[]) => {
    const result: Array<{ pkg: CheckableAppPackage; reason: AppReleaseRolloutReason }> = []
    for (const pkg of list) {
      const reason = resolveRolloutEligibility(input.appKey, pkg, input.deviceId)
      if (reason) {
        result.push({ pkg, reason })
      }
    }
    return result
  }

  // 第一阶段：优先检查高于客户端原生基座版本的原生包（STORE / APK / IPA / HAP）
  const higherNative = basePublished
    .filter((pkg) => isNativePackageType(pkg.packageType) && pkg.versionCode > nativeThreshold)
    .sort((a, b) => {
      if (b.versionCode !== a.versionCode) return b.versionCode - a.versionCode
      return nativePackageTypePriority(a.packageType) - nativePackageTypePriority(b.packageType) || b.id - a.id
    })

  const eligibleNative = collectEligible(higherNative)

  let nativeUpgradeRequired = false
  let chosen: { pkg: CheckableAppPackage; reason: AppReleaseRolloutReason } | null = null
  let aggregatedForceUpdate = false

  if (eligibleNative.length > 0) {
    // 若因跨版本聚合导致无链接的可选 STORE 包升级为强制更新，跳过该不可执行的 STORE 并继续回退匹配
    for (const candidate of eligibleNative) {
      const candidateForce = eligibleNative.some(
        ({ pkg }) => pkg.versionCode <= candidate.pkg.versionCode && pkg.forceUpdate
      )
      if (
        candidate.pkg.packageType === 'STORE' &&
        candidateForce &&
        !isValidStoreForceUrl(candidate.pkg.downloadUrl)
      ) {
        continue
      }
      chosen = candidate
      nativeUpgradeRequired = true
      aggregatedForceUpdate = candidateForce
      break
    }
  }

  if (!chosen) {
    // 第二阶段：当前基座已无更高可用原生版本，再检查兼容的 WGT 热更新包
    const higherWgt = basePublished
      .filter((pkg) => pkg.packageType === 'WGT' && pkg.versionCode > input.currentVersionCode)
      .sort((a, b) => {
        if (b.versionCode !== a.versionCode) return b.versionCode - a.versionCode
        return b.id - a.id
      })

    const eligibleWgt = collectEligible(higherWgt)
    const isCompatibleWgt = (pkg: CheckableAppPackage) =>
      !(
        pkg.minNativeVersionCode !== null &&
        effectiveNative !== null &&
        effectiveNative < pkg.minNativeVersionCode
      )

    for (const entry of eligibleWgt) {
      if (!isCompatibleWgt(entry.pkg)) {
        nativeUpgradeRequired = true
        continue
      }
      chosen = entry
      break
    }

    if (chosen) {
      aggregatedForceUpdate = eligibleWgt.some(
        ({ pkg }) =>
          pkg.versionCode <= chosen!.pkg.versionCode &&
          pkg.forceUpdate &&
          isCompatibleWgt(pkg)
      )
    }
  }

  if (!chosen) {
    return {
      hasUpdate: false,
      appKey: input.appKey,
      uniAppId: input.uniAppId ?? null,
      packageName: input.packageName ?? null,
      appName: input.appName,
      platform: input.platform,
      channel: normalizedChannel,
      currentVersionCode: input.currentVersionCode,
      nativeVersionCode: effectiveNative,
      rolloutReason: 'NONE',
      nativeUpgradeRequired,
      latest: null
    }
  }

  const target = chosen.pkg
  return {
    hasUpdate: true,
    appKey: input.appKey,
    uniAppId: input.uniAppId ?? null,
    packageName: input.packageName ?? null,
    appName: input.appName,
    platform: input.platform,
    channel: normalizedChannel,
    currentVersionCode: input.currentVersionCode,
    nativeVersionCode: effectiveNative,
    rolloutReason: chosen.reason,
    nativeUpgradeRequired,
    latest: {
      id: target.id,
      versionName: target.versionName,
      versionCode: target.versionCode,
      platform: target.platform,
      packageType: target.packageType,
      channel: target.channel,
      downloadUrl: target.downloadUrl,
      fileName: target.fileName,
      fileSize: target.fileSize,
      checksumSha256: target.checksumSha256,
      checksumMd5: target.checksumMd5,
      forceUpdate: aggregatedForceUpdate,
      silentUpdate: target.packageType === 'WGT' && !aggregatedForceUpdate ? target.silentUpdate : false,
      minNativeVersionCode: target.minNativeVersionCode,
      releaseNotes: target.releaseNotes,
      publishedAt: target.publishedAt ? target.publishedAt.toISOString() : null
    }
  }
}
