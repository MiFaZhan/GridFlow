import crypto from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { StorageObsConfig } from '@prisma/client'
import dayjs from 'dayjs'
import { z } from 'zod'
import {
  ATTACHMENT_UPLOAD_PERMISSIONS,
  extractFileExt,
  IMAGE_UPLOAD_PERMISSIONS,
  isAllowedAttachmentExt,
  type AppReleasePackageType,
  type HuaweiObsAccessMode,
  type HuaweiObsAcl,
  type HuaweiObsConfigDTO,
  type HuaweiObsTestResultDTO,
  type StorageObsConfigItemDTO,
  type UploadedAppPackageDTO,
  type UploadedFileDTO,
  type UploadedImageDTO
} from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { decryptAssetSecret, encryptAssetSecret, maskAssetSecret } from '../../lib/crypto.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import {
  buildContentDisposition,
  canInlinePreviewExt,
  resolveSafeProxyMime,
  validateAndDetectAttachment
} from './attachment-validator.js'
import { extractWgtManifestMeta } from '../app-release/wgt-manifest.js'
import { parseXlsxPreviewBuffer } from './excel-preview.js'
import {
  buildObsPresignedPutUrl,
  buildObsPublicUrl,
  getObsObject as defaultGetObsObject,
  HuaweiObsError,
  normalizeObsEndpoint,
  normalizeObsPrefix,
  putObsObject as defaultPutObsObject,
  testHuaweiObsConnection,
  type HuaweiObsRuntimeConfig
} from './huawei-obs.js'

const LEGACY_OBS_KEYS = {
  ENABLED: 'storage_obs_enabled',
  ENDPOINT: 'storage_obs_endpoint',
  BUCKET: 'storage_obs_bucket',
  PATH_PREFIX: 'storage_obs_path_prefix',
  CUSTOM_DOMAIN: 'storage_obs_custom_domain',
  ACL: 'storage_obs_acl',
  ACCESS_MODE: 'storage_obs_access_mode',
  AK_ENC: 'storage_obs_ak_enc',
  AK_MASK: 'storage_obs_ak_mask',
  SK_ENC: 'storage_obs_sk_enc',
  SK_MASK: 'storage_obs_sk_mask'
} as const

const ALL_LEGACY_OBS_KEYS = Object.values(LEGACY_OBS_KEYS)
const DEFAULT_PATH_PREFIX = 'gridflow/work-items'
const DEFAULT_PROVIDER = '华为云 OBS'
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

const updateLegacyConfigSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string().trim().max(255).default(''),
  bucket: z.string().trim().max(128).default(''),
  pathPrefix: z.string().trim().max(180).optional().default(DEFAULT_PATH_PREFIX),
  customDomain: z.string().trim().max(255).optional().default(''),
  acl: z.enum(['none', 'public-read']).optional().default('none'),
  accessMode: z.enum(['public', 'proxy']).optional().default('public'),
  accessKeyId: z.string().trim().max(128).nullish(),
  secretAccessKey: z.string().trim().max(256).nullish(),
  clearKeys: z.boolean().optional()
})

const createObsConfigSchema = z.object({
  name: z.string().trim().min(1, '请输入配置名称').max(100),
  provider: z.string().trim().min(1).max(32).optional().default(DEFAULT_PROVIDER),
  enabled: z.boolean().optional().default(true),
  isPrimary: z.boolean().optional(),
  endpoint: z.string().trim().max(255).default(''),
  bucket: z.string().trim().max(128).default(''),
  pathPrefix: z.string().trim().max(180).optional().default(DEFAULT_PATH_PREFIX),
  customDomain: z.string().trim().max(255).optional().default(''),
  acl: z.enum(['none', 'public-read']).optional().default('none'),
  accessMode: z.enum(['public', 'proxy']).optional().default('public'),
  accessKeyId: z.string().trim().max(128).nullish(),
  secretAccessKey: z.string().trim().max(256).nullish(),
  clearKeys: z.boolean().optional(),
  remark: z.string().trim().max(1000).nullish()
})

const patchObsConfigSchema = createObsConfigSchema.partial()

const testConfigSchema = z.object({
  configId: z.number().int().positive().optional(),
  endpoint: z.string().trim().max(255).optional(),
  bucket: z.string().trim().max(128).optional(),
  pathPrefix: z.string().trim().max(180).optional(),
  customDomain: z.string().trim().max(255).optional(),
  acl: z.enum(['none', 'public-read']).optional(),
  accessKeyId: z.string().trim().max(128).optional(),
  secretAccessKey: z.string().trim().max(256).optional()
})

function maskAk(ak: string): string {
  const s = ak.trim()
  if (s.length <= 8) return `${s.slice(0, 2)}****${s.slice(-2)}`
  return `${s.slice(0, 5)}****${s.slice(-4)}`
}

function getProxySigningKey(): Buffer {
  const raw = env.ASSET_SECRET_KEY || env.YUNXIAO_TOKEN_SECRET || `${env.JWT_SECRET}:obs-proxy-v1`
  return crypto.createHash('sha256').update(raw, 'utf8').digest()
}

function signProxyKey(objectKey: string, configId?: number): string {
  const payload = configId !== undefined ? `${configId}:${objectKey}` : objectKey
  return crypto.createHmac('sha256', getProxySigningKey()).update(payload, 'utf8').digest('hex').slice(0, 24)
}

function verifyProxySignature(objectKey: string, sig: string, configId?: number): boolean {
  const expected = signProxyKey(objectKey, configId)
  if (sig.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'))
}

function signFileProxyKey(objectKey: string, filename: string, configId?: number): string {
  const payload =
    configId !== undefined ? `file:${configId}:${objectKey}:${filename}` : `file:${objectKey}:${filename}`
  return crypto.createHmac('sha256', getProxySigningKey()).update(payload, 'utf8').digest('hex').slice(0, 24)
}

function verifyFileProxySignature(
  objectKey: string,
  filename: string,
  sig: string,
  configId?: number
): boolean {
  const expected = signFileProxyKey(objectKey, filename, configId)
  if (sig.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'))
}

function toObsItemDTO(row: StorageObsConfig): StorageObsConfigItemDTO {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider || DEFAULT_PROVIDER,
    enabled: row.enabled,
    isPrimary: row.isPrimary,
    endpoint: row.endpoint,
    bucket: row.bucket,
    pathPrefix: row.pathPrefix || DEFAULT_PATH_PREFIX,
    customDomain: row.customDomain || '',
    acl: (row.acl === 'public-read' ? 'public-read' : 'none') as HuaweiObsAcl,
    accessMode: (row.accessMode === 'proxy' ? 'proxy' : 'public') as HuaweiObsAccessMode,
    hasAccessKey: Boolean(row.accessKeyIdEnc && row.secretKeyEnc),
    accessKeyIdMask: row.accessKeyIdMask || null,
    secretKeyMask: row.secretKeyMask || null,
    lastTestAt: row.lastTestAt ? row.lastTestAt.toISOString() : null,
    lastTestOk: row.lastTestOk ?? null,
    lastTestMessage: row.lastTestMessage || null,
    remark: row.remark || null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

function toEmptyLegacyDTO(): HuaweiObsConfigDTO {
  return {
    enabled: false,
    endpoint: '',
    bucket: '',
    pathPrefix: DEFAULT_PATH_PREFIX,
    customDomain: '',
    acl: 'none',
    accessMode: 'public',
    hasAccessKey: false,
    accessKeyIdMask: null,
    secretKeyMask: null
  }
}

function toLegacyDTO(row: StorageObsConfig | null): HuaweiObsConfigDTO {
  if (!row) return toEmptyLegacyDTO()
  const item = toObsItemDTO(row)
  return {
    enabled: item.enabled,
    endpoint: item.endpoint,
    bucket: item.bucket,
    pathPrefix: item.pathPrefix,
    customDomain: item.customDomain,
    acl: item.acl,
    accessMode: item.accessMode,
    hasAccessKey: item.hasAccessKey,
    accessKeyIdMask: item.accessKeyIdMask,
    secretKeyMask: item.secretKeyMask
  }
}

function encodeQueryParamRFC3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

export function decryptObsSecret(cipherText: string): string {
  try {
    return decryptAssetSecret(cipherText)
  } catch {
    throw new HuaweiObsError(
      422,
      '华为云 OBS 密钥解密失败（可能因服务器加密密钥 ASSET_SECRET_KEY / YUNXIAO_TOKEN_SECRET / JWT_SECRET 与历史配置不一致导致），请核对环境变量或前往「系统管理 → 对象存储」重新保存 AK/SK',
      'OBS_SECRET_DECRYPT_FAILED'
    )
  }
}

export const INTERNAL_STORAGE_SUBDIR = 'internal-notes'
export const OBS_INTERNAL_AUTH_COOKIE = 'pm_obs_token'

export function isInternalStorageKey(key: string | null | undefined): boolean {
  if (!key) return false
  return /(?:^|\/)internal-notes(?:\/|$)/i.test(key.trim())
}

export function isInternalAttachmentUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed, 'http://local.invalid')
    if (
      parsed.pathname === '/api/storage/obs/file' ||
      parsed.pathname === '/api/storage/obs/file-preview' ||
      parsed.pathname === '/api/storage/obs/image'
    ) {
      return isInternalStorageKey(parsed.searchParams.get('key'))
    }
    return isInternalStorageKey(parsed.pathname)
  } catch {
    return isInternalStorageKey(trimmed)
  }
}

export function buildSignedImageProxyUrl(configId: number, key: string): string {
  const sig = signProxyKey(key, configId)
  return `/api/storage/obs/image?cid=${configId}&key=${encodeQueryParamRFC3986(key)}&sig=${sig}`
}

export function buildSignedFileProxyUrl(configId: number, key: string, safeName: string): string {
  const sig = signFileProxyKey(key, safeName, configId)
  return `/api/storage/obs/file?cid=${configId}&key=${encodeQueryParamRFC3986(key)}&name=${encodeQueryParamRFC3986(safeName)}&sig=${sig}`
}

function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  const prefix = `${name}=`
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      const val = trimmed.slice(prefix.length).trim()
      return val ? decodeURIComponent(val) : null
    }
  }
  return null
}

function resolveRuntimeConfig(row: StorageObsConfig): HuaweiObsRuntimeConfig {
  if (!row.accessKeyIdEnc || !row.secretKeyEnc) {
    throw new HuaweiObsError(
      422,
      '华为云 OBS 尚未配置 Access Key，请联系管理员前往「系统管理 → 对象存储」配置',
      'OBS_NOT_CONFIGURED'
    )
  }
  return {
    endpoint: row.endpoint,
    bucket: row.bucket,
    accessKeyId: decryptObsSecret(row.accessKeyIdEnc),
    secretAccessKey: decryptObsSecret(row.secretKeyEnc),
    pathPrefix: row.pathPrefix || DEFAULT_PATH_PREFIX,
    customDomain: row.customDomain || '',
    acl: (row.acl === 'public-read' ? 'public-read' : 'none') as HuaweiObsAcl
  }
}

let obsMigratePromise: Promise<void> | null = null

async function ensureMigratedObsConfigs(prismaClient = defaultPrisma): Promise<void> {
  if (prismaClient !== defaultPrisma) return
  if (!obsMigratePromise) {
    obsMigratePromise = (async () => {
      const count = await prismaClient.storageObsConfig.count()
      if (count > 0) return

      const rows = await prismaClient.systemSetting.findMany({
        where: { key: { in: ALL_LEGACY_OBS_KEYS } }
      })
      if (rows.length === 0) return

      const map = new Map(rows.map((r) => [r.key, r.value]))
      const endpoint = (map.get(LEGACY_OBS_KEYS.ENDPOINT) || '').trim()
      const bucket = (map.get(LEGACY_OBS_KEYS.BUCKET) || '').trim()
      const akEnc = map.get(LEGACY_OBS_KEYS.AK_ENC) || null
      const skEnc = map.get(LEGACY_OBS_KEYS.SK_ENC) || null

      if (!endpoint && !bucket && !akEnc) return

      await prismaClient.storageObsConfig.create({
        data: {
          name: bucket ? `华为云 OBS · ${bucket}` : '默认 OBS 配置',
          provider: DEFAULT_PROVIDER,
          enabled: map.get(LEGACY_OBS_KEYS.ENABLED) === 'true',
          isPrimary: true,
          endpoint,
          bucket,
          pathPrefix: map.get(LEGACY_OBS_KEYS.PATH_PREFIX) || DEFAULT_PATH_PREFIX,
          customDomain: map.get(LEGACY_OBS_KEYS.CUSTOM_DOMAIN) || '',
          acl: map.get(LEGACY_OBS_KEYS.ACL) === 'public-read' ? 'public-read' : 'none',
          accessMode: map.get(LEGACY_OBS_KEYS.ACCESS_MODE) === 'proxy' ? 'proxy' : 'public',
          accessKeyIdEnc: akEnc,
          accessKeyIdMask: map.get(LEGACY_OBS_KEYS.AK_MASK) || null,
          secretKeyEnc: skEnc,
          secretKeyMask: map.get(LEGACY_OBS_KEYS.SK_MASK) || null,
          remark: '由历史基础配置自动迁移'
        }
      })
    })().catch((err) => {
      obsMigratePromise = null
      throw err
    })
  }
  await obsMigratePromise
}

async function getPrimaryObsRecord(prismaClient = defaultPrisma): Promise<StorageObsConfig | null> {
  await ensureMigratedObsConfigs(prismaClient)
  return prismaClient.storageObsConfig.findFirst({
    where: { isPrimary: true },
    orderBy: { id: 'asc' }
  })
}

function isRecordComplete(row: {
  endpoint: string
  bucket: string
  accessKeyIdEnc: string | null
  secretKeyEnc: string | null
}): boolean {
  return Boolean(row.endpoint.trim() && row.bucket.trim() && row.accessKeyIdEnc && row.secretKeyEnc)
}

function detectImageType(buffer: Buffer): { ext: string; mime: string } | null {
  if (buffer.length < 12) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' }
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' }
  }
  // GIF: GIF87a / GIF89a
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { ext: 'gif', mime: 'image/gif' }
  }
  // WEBP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' }
  }
  // BMP: 42 4D
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return { ext: 'bmp', mime: 'image/bmp' }
  }
  return null
}

export async function isPrimaryObsReady(): Promise<boolean> {
  const primary = await getPrimaryObsRecord()
  return Boolean(primary && primary.enabled && isRecordComplete(primary))
}

export async function uploadImageBufferToPrimaryObs(
  buffer: Buffer,
  filename: string,
  subDir?: string,
  options?: {
    forceProxy?: boolean
    isInternal?: boolean
    prisma?: typeof defaultPrisma
    putObsObject?: typeof defaultPutObsObject
  }
): Promise<UploadedImageDTO> {
  const prismaClient = options?.prisma ?? defaultPrisma
  const putObs = options?.putObsObject ?? defaultPutObsObject
  const primary = await getPrimaryObsRecord(prismaClient)
  if (!primary || !primary.enabled || !isRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请联系管理员前往「系统管理 → 对象存储」配置后再上传截图',
      'OBS_NOT_CONFIGURED'
    )
  }

  if (buffer.length === 0) {
    throw new HuaweiObsError(400, '图片内容为空，请重新选择', 'EMPTY_IMAGE')
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new HuaweiObsError(400, '单张图片大小不能超过 10MB', 'IMAGE_TOO_LARGE')
  }

  const detected = detectImageType(buffer)
  if (!detected) {
    throw new HuaweiObsError(
      400,
      '仅支持上传 PNG、JPG、GIF、WEBP、BMP 格式的截图或图片',
      'UNSUPPORTED_IMAGE_TYPE'
    )
  }

  const runtimeCfg = resolveRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const prefix = subDir ? `${basePrefix}/${subDir.replace(/^\/+|\/+$/g, '')}` : basePrefix
  const now = dayjs()
  const key = `${prefix}/${now.format('YYYYMM')}/${now.format('YYYYMMDD-HHmmss')}-${crypto.randomBytes(4).toString('hex')}.${detected.ext}`
  const isInternal = Boolean(options?.isInternal) || isInternalStorageKey(key)

  await putObs(runtimeCfg, {
    key,
    body: buffer,
    contentType: detected.mime,
    ...(isInternal ? { acl: 'private' as const } : {})
  })

  const useProxy = Boolean(options?.forceProxy) || primary.accessMode === 'proxy' || isInternal
  const url = useProxy
    ? buildSignedImageProxyUrl(primary.id, key)
    : buildObsPublicUrl(runtimeCfg, key)

  return {
    url,
    key,
    name: filename || `screenshot.${detected.ext}`,
    size: buffer.length,
    contentType: detected.mime
  }
}

export async function uploadAttachmentBufferToPrimaryObs(
  buffer: Buffer,
  filename: string,
  subDir = 'attachments',
  options?: {
    isInternal?: boolean
    prisma?: typeof defaultPrisma
    putObsObject?: typeof defaultPutObsObject
  }
): Promise<UploadedFileDTO> {
  const prismaClient = options?.prisma ?? defaultPrisma
  const putObs = options?.putObsObject ?? defaultPutObsObject
  const primary = await getPrimaryObsRecord(prismaClient)
  if (!primary || !primary.enabled || !isRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请联系管理员前往「系统管理 → 对象存储」配置后再上传附件',
      'OBS_NOT_CONFIGURED'
    )
  }

  const validated = validateAndDetectAttachment(buffer, filename)
  const runtimeCfg = resolveRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const cleanSubDir = subDir.replace(/^\/+|\/+$/g, '')
  const prefix = cleanSubDir ? `${basePrefix}/${cleanSubDir}` : `${basePrefix}/attachments`
  const now = dayjs()
  const key = `${prefix}/${now.format('YYYYMM')}/${now.format('YYYYMMDD-HHmmss')}-${crypto.randomBytes(4).toString('hex')}.${validated.ext}`
  const isInternal = Boolean(options?.isInternal) || isInternalStorageKey(key)

  await putObs(runtimeCfg, {
    key,
    body: buffer,
    contentType: validated.mime,
    timeoutMs: 60_000,
    ...(isInternal ? { acl: 'private' as const } : {})
  })

  // 统一走签名代理读取/下载：免除 OBS CORS 配置门槛（docx/md 在线预览同源拉取），并在下载时精准还原原始中文文件名
  const url = buildSignedFileProxyUrl(primary.id, key, validated.safeName)

  return {
    url,
    key,
    name: validated.safeName,
    ext: validated.ext,
    size: buffer.length,
    contentType: validated.mime
  }
}

export async function uploadHelpMediaBufferToPrimaryObs(input: {
  buffer: Buffer
  ext: string
  contentType: string
  mediaType: 'images' | 'videos'
  filename: string
  maxBytes: number
}): Promise<{ url: string; key: string; filename: string; size: number; contentType: string }> {
  const primary = await getPrimaryObsRecord()
  if (!primary || !primary.enabled || !isRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请联系管理员前往「系统管理 → 对象存储」配置后再上传媒体文件',
      'OBS_NOT_CONFIGURED'
    )
  }

  if (input.buffer.length === 0) {
    throw new HuaweiObsError(400, '上传文件内容为空，请重新选择', 'EMPTY_MEDIA')
  }
  if (input.buffer.length > input.maxBytes) {
    throw new HuaweiObsError(
      413,
      `文件大小不能超过 ${Math.floor(input.maxBytes / 1024 / 1024)}MB`,
      'MEDIA_TOO_LARGE'
    )
  }

  const runtimeCfg = resolveRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const now = dayjs()
  const safeStem =
    input.filename
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 48) || input.mediaType
  const storedName = `${now.format('YYYYMMDDHHmmss')}-${crypto.randomBytes(6).toString('hex')}-${safeStem}.${input.ext}`
  const key = `${basePrefix}/help/${input.mediaType}/${now.format('YYYY/MM/DD')}/${storedName}`

  await defaultPutObsObject(runtimeCfg, {
    key,
    body: input.buffer,
    contentType: input.contentType,
    timeoutMs: input.mediaType === 'videos' ? 120_000 : 30_000
  })

  const url =
    primary.accessMode === 'proxy'
      ? `/api/storage/obs/image?cid=${primary.id}&key=${encodeQueryParamRFC3986(key)}&sig=${signProxyKey(key, primary.id)}`
      : buildObsPublicUrl(runtimeCfg, key)

  return {
    url,
    key,
    filename: storedName,
    size: input.buffer.length,
    contentType: input.contentType
  }
}

export async function createHelpVideoPresignedUpload(input: {
  ext: string
  contentType: string
  filename: string
}): Promise<{
  mode: 'direct' | 'proxy'
  uploadUrl: string
  publicUrl: string
  objectKey: string
  headers: Record<string, string>
}> {
  const primary = await getPrimaryObsRecord()
  if (!primary || !primary.enabled || !isRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请联系管理员前往「系统管理 → 对象存储」配置后再上传视频',
      'OBS_NOT_CONFIGURED'
    )
  }

  const runtimeCfg = resolveRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const now = dayjs()
  const safeStem =
    input.filename
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 48) || 'video'
  const storedName = `${now.format('YYYYMMDDHHmmss')}-${crypto.randomBytes(6).toString('hex')}-${safeStem}.${input.ext}`
  const key = `${basePrefix}/help/videos/${now.format('YYYY/MM/DD')}/${storedName}`

  const publicUrl =
    primary.accessMode === 'proxy'
      ? `/api/storage/obs/image?cid=${primary.id}&key=${encodeQueryParamRFC3986(key)}&sig=${signProxyKey(key, primary.id)}`
      : buildObsPublicUrl(runtimeCfg, key)

  const presigned = buildObsPresignedPutUrl(runtimeCfg, {
    key,
    contentType: input.contentType,
    expiresInSeconds: 900
  })

  return {
    mode: 'direct',
    uploadUrl: presigned.uploadUrl,
    publicUrl,
    objectKey: key,
    headers: presigned.headers
  }
}

const DEMO_PDF_MAX_BYTES = 20 * 1024 * 1024

function isPdfBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 5 &&
    buffer[0] === 0x25 && // %
    buffer[1] === 0x50 && // P
    buffer[2] === 0x44 && // D
    buffer[3] === 0x46 && // F
    buffer[4] === 0x2d // -
  )
}

export async function uploadDemoAssetToPrimaryObs(
  buffer: Buffer,
  filename: string
): Promise<{ url: string; key: string; filename: string; size: number; contentType: string }> {
  const primary = await getPrimaryObsRecord()
  if (!primary || !primary.enabled || !isRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请联系管理员前往「系统管理 → 对象存储」配置后再上传',
      'OBS_NOT_CONFIGURED'
    )
  }

  if (buffer.length === 0) {
    throw new HuaweiObsError(400, '上传文件内容为空，请重新选择', 'EMPTY_FILE')
  }

  const runtimeCfg = resolveRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const now = dayjs()

  const ext = extractFileExt(filename || '')
  if (ext === 'pdf' || isPdfBuffer(buffer)) {
    if (!isPdfBuffer(buffer)) {
      throw new HuaweiObsError(400, 'PDF 文件内容校验失败，请上传有效的 PDF 文档', 'INVALID_PDF')
    }
    if (buffer.length > DEMO_PDF_MAX_BYTES) {
      throw new HuaweiObsError(400, 'PDF 画册大小不能超过 20MB', 'FILE_TOO_LARGE')
    }
    const safeName = (filename || 'brochure.pdf').replace(/[\\/]/g, '_').slice(0, 120)
    const storedName = `doc-${now.format('YYYYMMDD-HHmmss')}-${crypto.randomBytes(4).toString('hex')}.pdf`
    const key = `${basePrefix}/demo-portal/brochures/${now.format('YYYYMM')}/${storedName}`
    await defaultPutObsObject(runtimeCfg, {
      key,
      body: buffer,
      contentType: 'application/pdf',
      timeoutMs: 60_000
    })
    const url =
      primary.accessMode === 'proxy'
        ? buildSignedFileProxyUrl(primary.id, key, safeName)
        : buildObsPublicUrl(runtimeCfg, key)
    return {
      url,
      key,
      filename: safeName,
      size: buffer.length,
      contentType: 'application/pdf'
    }
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new HuaweiObsError(400, '单张图片大小不能超过 10MB', 'IMAGE_TOO_LARGE')
  }
  const detected = detectImageType(buffer)
  if (!detected || !['png', 'jpg', 'webp'].includes(detected.ext)) {
    throw new HuaweiObsError(
      400,
      '仅支持上传 PNG / JPG / WEBP 小程序码图片或 PDF 产品画册',
      'UNSUPPORTED_DEMO_ASSET'
    )
  }

  const storedName = `qr-${now.format('YYYYMMDD-HHmmss')}-${crypto.randomBytes(4).toString('hex')}.${detected.ext}`
  const key = `${basePrefix}/demo-portal/qr/${now.format('YYYYMM')}/${storedName}`
  await defaultPutObsObject(runtimeCfg, {
    key,
    body: buffer,
    contentType: detected.mime
  })
  const url =
    primary.accessMode === 'proxy'
      ? `/api/storage/obs/image?cid=${primary.id}&key=${encodeQueryParamRFC3986(key)}&sig=${signProxyKey(key, primary.id)}`
      : buildObsPublicUrl(runtimeCfg, key)

  return {
    url,
    key,
    filename: storedName,
    size: buffer.length,
    contentType: detected.mime
  }
}

const APP_PACKAGE_MAX_BYTES = 150 * 1024 * 1024
const APP_PACKAGE_EXT_SET = new Set(['wgt', 'apk', 'ipa', 'hap', 'zip'])

function isZipArchiveBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 && // P
    buffer[1] === 0x4b && // K
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08)
  )
}

function inferPackageTypeFromExt(ext: string): AppReleasePackageType {
  if (ext === 'apk') return 'APK'
  if (ext === 'ipa') return 'IPA'
  if (ext === 'hap') return 'HAP'
  return 'WGT'
}

function resolveAppPackageMime(ext: string): string {
  if (ext === 'apk') return 'application/vnd.android.package-archive'
  return 'application/octet-stream'
}

export async function uploadAppPackageToPrimaryObs(
  buffer: Buffer,
  filename: string,
  appKey: string
): Promise<UploadedAppPackageDTO> {
  const primary = await getPrimaryObsRecord()
  if (!primary || !primary.enabled || !isRecordComplete(primary)) {
    throw new HuaweiObsError(
      422,
      '尚未设置并启用对象存储主配置，请前往「系统管理 → 对象存储」配置 OBS，或直接在表单中填写外部安装包地址',
      'OBS_NOT_CONFIGURED'
    )
  }

  if (buffer.length === 0) {
    throw new HuaweiObsError(400, '安装包内容为空，请重新选择', 'EMPTY_FILE')
  }
  if (buffer.length > APP_PACKAGE_MAX_BYTES) {
    throw new HuaweiObsError(400, '单个版本包大小不能超过 150MB', 'FILE_TOO_LARGE')
  }

  const ext = extractFileExt(filename || '')
  if (!APP_PACKAGE_EXT_SET.has(ext)) {
    throw new HuaweiObsError(
      400,
      '仅支持上传 .wgt / .apk / .ipa / .hap / .zip 格式的应用安装包',
      'UNSUPPORTED_PACKAGE_TYPE'
    )
  }
  if (!isZipArchiveBuffer(buffer)) {
    throw new HuaweiObsError(
      400,
      '安装包格式校验失败（非有效 ZIP 归档头），请确认文件未损坏',
      'INVALID_PACKAGE_ARCHIVE'
    )
  }

  const checksumSha256 = crypto.createHash('sha256').update(buffer).digest('hex')
  const checksumMd5 = crypto.createHash('md5').update(buffer).digest('hex')
  const packageType = inferPackageTypeFromExt(ext)
  const contentType = resolveAppPackageMime(ext)
  const wgtMeta = packageType === 'WGT' ? extractWgtManifestMeta(buffer) : null

  const runtimeCfg = resolveRuntimeConfig(primary)
  const basePrefix = normalizeObsPrefix(runtimeCfg.pathPrefix) || DEFAULT_PATH_PREFIX
  const safeAppKey = (appKey || 'app').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase().slice(0, 48) || 'app'
  const safeName = (filename || `${safeAppKey}.${ext}`).replace(/[\\/]/g, '_').slice(0, 160)
  const now = dayjs()
  const storedName = `${now.format('YYYYMMDD-HHmmss')}-${checksumSha256.slice(0, 8)}.${ext}`
  const key = `${basePrefix}/app-releases/${safeAppKey}/${now.format('YYYYMM')}/${storedName}`

  await defaultPutObsObject(runtimeCfg, {
    key,
    body: buffer,
    contentType,
    timeoutMs: 120_000
  })

  const url =
    primary.accessMode === 'proxy'
      ? buildSignedFileProxyUrl(primary.id, key, safeName)
      : buildObsPublicUrl(runtimeCfg, key)

  return {
    url,
    key,
    fileName: safeName,
    fileSize: buffer.length,
    packageType,
    checksumSha256,
    checksumMd5,
    detectedVersionName: wgtMeta?.versionName ?? null,
    detectedVersionCode: wgtMeta?.versionCode ?? null,
    detectedUniAppId: wgtMeta?.uniAppId ?? null,
    detectedAppName: wgtMeta?.appName ?? null
  }
}

export interface StorageRoutesDeps {
  prisma?: typeof defaultPrisma
  getObsObject?: typeof defaultGetObsObject
  putObsObject?: typeof defaultPutObsObject
}

export async function storageRoutes(app: FastifyInstance, deps: StorageRoutesDeps = {}) {
  const prisma = deps.prisma ?? defaultPrisma
  const getObsObject = deps.getObsObject ?? defaultGetObsObject
  const putObsObject = deps.putObsObject ?? defaultPutObsObject

  async function requireInternalObsAuth(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    if (!request.headers.authorization) {
      const cookieToken = readCookieValue(request.headers.cookie, OBS_INTERNAL_AUTH_COOKIE)
      if (cookieToken) {
        request.headers.authorization = `Bearer ${cookieToken}`
      }
    }
    await app.authenticate(request, reply)
    return !reply.sent
  }

  // ================= Multi-Config Management (Admin) =================

  // 1) 获取全部 OBS 存储配置列表
  app.get('/api/storage/obs/configs', { preHandler: [app.requirePermission('system:storage:manage')] }, async () => {
    await ensureMigratedObsConfigs()
    const rows = await prisma.storageObsConfig.findMany({
      orderBy: [{ isPrimary: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }]
    })
    return { items: rows.map(toObsItemDTO) }
  })

  // 2) 新增 OBS 存储配置
  app.post('/api/storage/obs/configs', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const parsed = createObsConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || 'OBS 配置参数有误' })
    }
    await ensureMigratedObsConfigs()
    const d = parsed.data

    const bucket = d.bucket.trim()
    const endpoint = normalizeObsEndpoint(d.endpoint, bucket)
    const pathPrefix = normalizeObsPrefix(d.pathPrefix) || DEFAULT_PATH_PREFIX
    const customDomain = d.customDomain.trim().replace(/\/+$/, '')

    if (customDomain && !/^https?:\/\/[^/\s]+/i.test(customDomain)) {
      return reply.code(400).send({ message: '自定义访问域名需以 https:// 或 http:// 开头' })
    }

    const akRaw = d.accessKeyId?.trim() || ''
    const skRaw = d.secretAccessKey?.trim() || ''
    const accessKeyIdEnc = akRaw ? encryptAssetSecret(akRaw) : null
    const accessKeyIdMask = akRaw ? maskAk(akRaw) : null
    const secretKeyEnc = skRaw ? encryptAssetSecret(skRaw) : null
    const secretKeyMask = skRaw ? maskAssetSecret(skRaw) : null

    const hasKeys = Boolean(accessKeyIdEnc && secretKeyEnc)
    const enabled = Boolean(d.enabled)
    const wantsPrimary = Boolean(d.isPrimary)

    if (enabled || wantsPrimary) {
      if (!endpoint) return reply.code(400).send({ message: '启用或设为主配置前请填写区域 Endpoint' })
      if (!bucket) return reply.code(400).send({ message: '启用或设为主配置前请填写 Bucket 桶名称' })
      if (!hasKeys) {
        return reply.code(400).send({ message: '启用或设为主配置前请填写完整的 Access Key ID 与 Secret Access Key' })
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      const existingCount = await tx.storageObsConfig.count()
      const canAutoPrimary = existingCount === 0 && Boolean(endpoint && bucket && hasKeys)
      const isPrimary = wantsPrimary || canAutoPrimary
      if (isPrimary) {
        await tx.storageObsConfig.updateMany({
          where: { isPrimary: true },
          data: { isPrimary: false }
        })
      }
      return tx.storageObsConfig.create({
        data: {
          name: d.name,
          provider: d.provider || DEFAULT_PROVIDER,
          enabled: isPrimary ? true : enabled,
          isPrimary,
          endpoint,
          bucket,
          pathPrefix,
          customDomain,
          acl: d.acl,
          accessMode: d.accessMode,
          accessKeyIdEnc,
          accessKeyIdMask,
          secretKeyEnc,
          secretKeyMask,
          remark: d.remark?.trim() || null
        }
      })
    })

    return reply.code(201).send({ item: toObsItemDTO(created) })
  })

  // 3) 更新 OBS 存储配置
  app.patch('/api/storage/obs/configs/:id', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const parsed = patchObsConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || 'OBS 配置参数有误' })
    }

    const existing = await prisma.storageObsConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '对象存储配置不存在' })

    const d = parsed.data
    if (existing.isPrimary && d.isPrimary === false) {
      return reply.code(400).send({ message: '请直接在列表中将其他配置设为「主配置」，不可直接取消当前主配置' })
    }

    const nextBucket = d.bucket !== undefined ? d.bucket.trim() : existing.bucket
    const nextEndpoint =
      d.endpoint !== undefined ? normalizeObsEndpoint(d.endpoint, nextBucket) : existing.endpoint
    const nextPathPrefix =
      d.pathPrefix !== undefined ? normalizeObsPrefix(d.pathPrefix) || DEFAULT_PATH_PREFIX : existing.pathPrefix
    const nextCustomDomain =
      d.customDomain !== undefined ? d.customDomain.trim().replace(/\/+$/, '') : existing.customDomain

    if (nextCustomDomain && !/^https?:\/\/[^/\s]+/i.test(nextCustomDomain)) {
      return reply.code(400).send({ message: '自定义访问域名需以 https:// 或 http:// 开头' })
    }

    let nextAkEnc = existing.accessKeyIdEnc
    let nextAkMask = existing.accessKeyIdMask
    let nextSkEnc = existing.secretKeyEnc
    let nextSkMask = existing.secretKeyMask

    if (d.clearKeys) {
      nextAkEnc = null
      nextAkMask = null
      nextSkEnc = null
      nextSkMask = null
    } else {
      if (d.accessKeyId?.trim()) {
        nextAkEnc = encryptAssetSecret(d.accessKeyId.trim())
        nextAkMask = maskAk(d.accessKeyId.trim())
      }
      if (d.secretAccessKey?.trim()) {
        nextSkEnc = encryptAssetSecret(d.secretAccessKey.trim())
        nextSkMask = maskAssetSecret(d.secretAccessKey.trim())
      }
    }

    const nextIsPrimary = d.isPrimary !== undefined ? d.isPrimary : existing.isPrimary
    const nextEnabled = d.clearKeys ? false : d.enabled !== undefined ? d.enabled : existing.enabled
    const hasKeys = Boolean(nextAkEnc && nextSkEnc)

    if (nextEnabled) {
      if (!nextEndpoint) return reply.code(400).send({ message: '启用 OBS 前请填写区域 Endpoint' })
      if (!nextBucket) return reply.code(400).send({ message: '启用 OBS 前请填写 Bucket 桶名称' })
      if (!hasKeys) {
        return reply.code(400).send({ message: '启用 OBS 前请填写华为云 Access Key ID 与 Secret Access Key' })
      }
    }

    if (nextIsPrimary && !existing.isPrimary) {
      if (!nextEndpoint || !nextBucket || !hasKeys) {
        return reply.code(400).send({ message: '设为主配置前请先填写完整的 Endpoint、Bucket 与 AK/SK' })
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (nextIsPrimary && !existing.isPrimary) {
        await tx.storageObsConfig.updateMany({
          where: { isPrimary: true },
          data: { isPrimary: false }
        })
      }
      return tx.storageObsConfig.update({
        where: { id },
        data: {
          ...(d.name !== undefined ? { name: d.name } : {}),
          ...(d.provider !== undefined ? { provider: d.provider } : {}),
          enabled: nextIsPrimary && !existing.isPrimary ? true : nextEnabled,
          isPrimary: nextIsPrimary,
          endpoint: nextEndpoint,
          bucket: nextBucket,
          pathPrefix: nextPathPrefix,
          customDomain: nextCustomDomain,
          ...(d.acl !== undefined ? { acl: d.acl } : {}),
          ...(d.accessMode !== undefined ? { accessMode: d.accessMode } : {}),
          accessKeyIdEnc: nextAkEnc,
          accessKeyIdMask: nextAkMask,
          secretKeyEnc: nextSkEnc,
          secretKeyMask: nextSkMask,
          ...(d.remark !== undefined ? { remark: d.remark?.trim() || null } : {})
        }
      })
    })

    return { item: toObsItemDTO(updated) }
  })

  // 4) 设为主配置（原子切换，自动校验完整性并启用）
  app.post('/api/storage/obs/configs/:id/set-primary', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const existing = await prisma.storageObsConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '对象存储配置不存在' })

    if (!isRecordComplete(existing)) {
      return reply.code(400).send({
        message: '该配置缺少 Endpoint、Bucket 或 AK/SK，请先点击「编辑」完善参数后再设为主配置'
      })
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.storageObsConfig.updateMany({
        where: { isPrimary: true },
        data: { isPrimary: false }
      })
      return tx.storageObsConfig.update({
        where: { id },
        data: { isPrimary: true, enabled: true }
      })
    })

    return { item: toObsItemDTO(updated) }
  })

  // 5) 测试指定已保存配置的连通性与写入权限，并记录最近测试状态
  app.post('/api/storage/obs/configs/:id/test', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const existing = await prisma.storageObsConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '对象存储配置不存在' })

    if (!isRecordComplete(existing)) {
      return reply.code(400).send({
        message: '该配置参数不完整（缺少 Endpoint、Bucket 或 AK/SK），请先编辑补齐后再测试'
      })
    }

    let result: HuaweiObsTestResultDTO
    try {
      result = await testHuaweiObsConnection(resolveRuntimeConfig(existing))
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        result = {
          ok: false,
          bucketReachable: false,
          writeVerified: false,
          message: err.message
        }
      } else {
        throw err
      }
    }
    const updated = await prisma.storageObsConfig.update({
      where: { id },
      data: {
        lastTestAt: new Date(),
        lastTestOk: result.ok,
        lastTestMessage: result.message
      }
    })

    return { result, item: toObsItemDTO(updated) }
  })

  // 6) 删除指定 OBS 配置
  app.delete('/api/storage/obs/configs/:id', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    if (!Number.isInteger(id)) return reply.code(400).send({ message: '无效配置 ID' })

    const existing = await prisma.storageObsConfig.findUnique({ where: { id } })
    if (!existing) return reply.code(404).send({ message: '对象存储配置不存在' })

    const totalCount = await prisma.storageObsConfig.count()
    if (existing.isPrimary && totalCount > 1) {
      return reply.code(400).send({ message: '该配置当前为主配置，请先将其他配置设为主配置后再删除' })
    }

    await prisma.storageObsConfig.delete({ where: { id } })
    return { message: '对象存储配置已删除' }
  })

  // ================= Legacy Compatible & Runtime Endpoints =================

  // 获取当前主配置（兼容旧调用）
  app.get('/api/storage/obs/config', { preHandler: [app.requirePermission('system:storage:manage')] }, async () => {
    const primary = await getPrimaryObsRecord()
    return { config: toLegacyDTO(primary) }
  })

  // 查询主配置 OBS 是否已启用（全员可用，仅返回布尔与访问模式，绝不露凭据）
  app.get('/api/storage/obs/status', { preHandler: [app.authenticate] }, async () => {
    const primary = await getPrimaryObsRecord()
    const ready = Boolean(primary && primary.enabled && isRecordComplete(primary))
    return {
      enabled: ready,
      accessMode: (primary?.accessMode === 'proxy' ? 'proxy' : 'public') as HuaweiObsAccessMode
    }
  })

  // 保存当前主配置（兼容旧调用）
  app.put('/api/storage/obs/config', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const parsed = updateLegacyConfigSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || 'OBS 配置参数有误' })
    }
    const d = parsed.data
    const primary = await getPrimaryObsRecord()

    const bucket = d.bucket.trim()
    const endpoint = normalizeObsEndpoint(d.endpoint, bucket)
    const pathPrefix = normalizeObsPrefix(d.pathPrefix) || DEFAULT_PATH_PREFIX
    const customDomain = d.customDomain.trim().replace(/\/+$/, '')

    if (customDomain && !/^https?:\/\/[^/\s]+/i.test(customDomain)) {
      return reply.code(400).send({ message: '自定义访问域名需以 https:// 或 http:// 开头' })
    }

    let nextAkEnc = primary?.accessKeyIdEnc ?? null
    let nextAkMask = primary?.accessKeyIdMask ?? null
    let nextSkEnc = primary?.secretKeyEnc ?? null
    let nextSkMask = primary?.secretKeyMask ?? null

    if (d.clearKeys) {
      nextAkEnc = null
      nextAkMask = null
      nextSkEnc = null
      nextSkMask = null
    } else {
      if (d.accessKeyId?.trim()) {
        nextAkEnc = encryptAssetSecret(d.accessKeyId.trim())
        nextAkMask = maskAk(d.accessKeyId.trim())
      }
      if (d.secretAccessKey?.trim()) {
        nextSkEnc = encryptAssetSecret(d.secretAccessKey.trim())
        nextSkMask = maskAssetSecret(d.secretAccessKey.trim())
      }
    }

    const enabled = d.clearKeys ? false : d.enabled
    if (enabled) {
      if (!endpoint) return reply.code(400).send({ message: '启用 OBS 前请填写区域 Endpoint' })
      if (!bucket) return reply.code(400).send({ message: '启用 OBS 前请填写 Bucket 桶名称' })
      if (!nextAkEnc || !nextSkEnc) {
        return reply.code(400).send({ message: '启用 OBS 前请填写华为云 Access Key ID 与 Secret Access Key' })
      }
    }

    const saved = primary
      ? await prisma.storageObsConfig.update({
          where: { id: primary.id },
          data: {
            enabled,
            endpoint,
            bucket,
            pathPrefix,
            customDomain,
            acl: d.acl,
            accessMode: d.accessMode,
            accessKeyIdEnc: nextAkEnc,
            accessKeyIdMask: nextAkMask,
            secretKeyEnc: nextSkEnc,
            secretKeyMask: nextSkMask
          }
        })
      : await prisma.storageObsConfig.create({
          data: {
            name: bucket ? `华为云 OBS · ${bucket}` : '默认 OBS 配置',
            provider: DEFAULT_PROVIDER,
            enabled,
            isPrimary: true,
            endpoint,
            bucket,
            pathPrefix,
            customDomain,
            acl: d.acl,
            accessMode: d.accessMode,
            accessKeyIdEnc: nextAkEnc,
            accessKeyIdMask: nextAkMask,
            secretKeyEnc: nextSkEnc,
            secretKeyMask: nextSkMask
          }
        })

    return { config: toLegacyDTO(saved) }
  })

  // 表单内实时测试华为云 OBS 连通性与写入权限（支持按 configId 复用已加密密钥）
  app.post('/api/storage/obs/test', { preHandler: [app.requirePermission('system:storage:manage')] }, async (request, reply) => {
    const parsed = testConfigSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      return reply.code(400).send({ message: '测试参数有误' })
    }
    const body = parsed.data
    const refRecord = body.configId
      ? await prisma.storageObsConfig.findUnique({ where: { id: body.configId } })
      : await getPrimaryObsRecord()

    const bucket = (body.bucket ?? refRecord?.bucket ?? '').trim()
    const endpoint = normalizeObsEndpoint(body.endpoint ?? refRecord?.endpoint ?? '', bucket)
    let accessKeyId: string
    let secretAccessKey: string
    try {
      accessKeyId =
        body.accessKeyId?.trim() || (refRecord?.accessKeyIdEnc ? decryptObsSecret(refRecord.accessKeyIdEnc) : '')
      secretAccessKey =
        body.secretAccessKey?.trim() || (refRecord?.secretKeyEnc ? decryptObsSecret(refRecord.secretKeyEnc) : '')
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return {
          ok: false,
          bucketReachable: false,
          writeVerified: false,
          message: err.message
        }
      }
      throw err
    }

    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      return reply
        .code(400)
        .send({ message: '请填写完整的 Endpoint、Bucket、Access Key ID 与 Secret Access Key 后再测试' })
    }

    const result = await testHuaweiObsConnection({
      endpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      pathPrefix: normalizeObsPrefix(body.pathPrefix ?? refRecord?.pathPrefix) || DEFAULT_PATH_PREFIX,
      customDomain: (body.customDomain ?? refRecord?.customDomain ?? '').trim(),
      acl: (body.acl ?? (refRecord?.acl === 'public-read' ? 'public-read' : 'none')) as HuaweiObsAcl
    })
    return result
  })

  // 上传截图/图片到当前主配置 OBS（需具备任一内容编辑权限，防止只读角色越权上传）
  app.post(
    '/api/storage/upload-image',
    { preHandler: [app.requireAnyPermission(IMAGE_UPLOAD_PERMISSIONS, '内容编辑与图片上传')] },
    async (request, reply) => {
    const file = await request.file()
    if (!file) {
      return reply.code(400).send({ message: '请选择要上传的图片文件' })
    }
    let buffer: Buffer
    try {
      buffer = await file.toBuffer()
    } catch (err) {
      if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
        return reply.code(413).send({ code: 'IMAGE_TOO_LARGE', message: '单张图片大小不能超过 10MB' })
      }
      throw err
    }
    try {
      const scope = String((request.query as { scope?: string } | undefined)?.scope || '')
        .trim()
        .toLowerCase()
      const isInternal = scope === 'internal'
      const result = await uploadImageBufferToPrimaryObs(
        buffer,
        file.filename || '',
        isInternal ? `${INTERNAL_STORAGE_SUBDIR}/images` : undefined,
        {
          forceProxy: isInternal,
          isInternal,
          prisma,
          putObsObject
        }
      )
      return reply.code(201).send(result)
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })

  // 上传文档附件到当前主配置 OBS（需具备任一内容编辑权限）
  app.post(
    '/api/storage/upload-file',
    { preHandler: [app.requireAnyPermission(ATTACHMENT_UPLOAD_PERMISSIONS, '内容编辑与附件上传')] },
    async (request, reply) => {
      const file = await request.file()
      if (!file) {
        return reply.code(400).send({ message: '请选择要上传的附件文件' })
      }
      let buffer: Buffer
      try {
        buffer = await file.toBuffer()
      } catch (err) {
        if ((err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
          return reply.code(413).send({ code: 'FILE_TOO_LARGE', message: '单个附件大小不能超过 20MB' })
        }
        throw err
      }
      try {
        const scope = String((request.query as { scope?: string } | undefined)?.scope || '')
          .trim()
          .toLowerCase()
        const isInternal = scope === 'internal'
        const subDir = isInternal ? `${INTERNAL_STORAGE_SUBDIR}/attachments` : 'attachments'
        const result = await uploadAttachmentBufferToPrimaryObs(buffer, file.filename || '', subDir, {
          isInternal,
          prisma,
          putObsObject
        })
        return reply.code(201).send(result)
      } catch (err) {
        if (err instanceof HuaweiObsError) {
          return reply.code(err.statusCode).send({ code: err.code, message: err.message })
        }
        throw err
      }
    }
  )

  // 签名代理读取/下载文档附件（支持在线预览与还原原中文文件名下载）
  app.get('/api/storage/obs/file', async (request, reply) => {
    const parsed = z
      .object({
        cid: z.coerce.number().int().positive().optional(),
        key: z.string().min(1).max(512),
        name: z.string().min(1).max(200),
        sig: z.string().min(16).max(64),
        download: z.enum(['0', '1']).optional()
      })
      .safeParse(request.query)

    if (!parsed.success) {
      return reply.code(400).send({ message: '附件参数无效' })
    }

    const { cid, key, name, sig, download } = parsed.data
    const keyExt = extractFileExt(key)
    const isAppPkg = APP_PACKAGE_EXT_SET.has(keyExt)
    const isAttachment = isAllowedAttachmentExt(keyExt)
    if (key.includes('..') || (!isAttachment && !isAppPkg)) {
      return reply.code(400).send({ message: '非法的附件路径或格式' })
    }
    if (!verifyFileProxySignature(key, name, sig, cid)) {
      return reply.code(403).send({ message: '附件访问签名无效' })
    }

    const isInternalKey = isInternalStorageKey(key)
    if (isInternalKey) {
      const authed = await requireInternalObsAuth(request, reply)
      if (!authed) return
    }

    await ensureMigratedObsConfigs(prisma)

    let targetRecord: StorageObsConfig | null = null
    if (cid !== undefined) {
      targetRecord = await prisma.storageObsConfig.findUnique({ where: { id: cid } })
    } else {
      targetRecord = await getPrimaryObsRecord(prisma)
    }

    if (!targetRecord || !isRecordComplete(targetRecord)) {
      return reply.code(404).send({ message: '对应的 OBS 存储配置不存在或未配置密钥' })
    }

    const inline = !isAppPkg && isAttachment && download !== '1' && canInlinePreviewExt(keyExt)
    const contentType = isAppPkg
      ? resolveAppPackageMime(keyExt)
      : isAttachment
        ? resolveSafeProxyMime(keyExt)
        : 'application/octet-stream'
    const disposition = buildContentDisposition(name, inline)

    const sendFile = (obj: { buffer: Buffer; etag: string | null }) => {
      reply.header('Content-Type', contentType)
      reply.header('Content-Disposition', disposition)
      reply.header('X-Content-Type-Options', 'nosniff')
      reply.header(
        'Cache-Control',
        isInternalKey ? 'private, no-store' : 'public, max-age=86400, immutable'
      )
      if (obj.etag) reply.header('ETag', obj.etag)
      return reply.send(obj.buffer)
    }

    try {
      const obj = await getObsObject(resolveRuntimeConfig(targetRecord), key, { timeoutMs: 60_000 })
      return sendFile(obj)
    } catch (err) {
      if (cid === undefined && err instanceof HuaweiObsError && err.statusCode === 404) {
        const others = await prisma.storageObsConfig.findMany({
          where: { id: { not: targetRecord.id } },
          orderBy: { id: 'asc' }
        })
        for (const candidate of others) {
          if (!isRecordComplete(candidate)) continue
          try {
            const fallbackObj = await getObsObject(resolveRuntimeConfig(candidate), key, { timeoutMs: 60_000 })
            return sendFile(fallbackObj)
          } catch {
            // continue trying next candidate
          }
        }
      }
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })

  // 签名代理结构化预览 .xlsx 电子表格（复用同一套签名，免下载多 Sheet 在线渲染）
  app.get('/api/storage/obs/file-preview', async (request, reply) => {
    const parsed = z
      .object({
        cid: z.coerce.number().int().positive().optional(),
        key: z.string().min(1).max(512),
        name: z.string().min(1).max(200),
        sig: z.string().min(16).max(64)
      })
      .safeParse(request.query)

    if (!parsed.success) {
      return reply.code(400).send({ message: '附件预览参数无效' })
    }

    const { cid, key, name, sig } = parsed.data
    const keyExt = extractFileExt(key)
    if (key.includes('..') || keyExt !== 'xlsx') {
      return reply.code(400).send({ message: '当前仅支持对 .xlsx 电子表格进行结构化在线预览' })
    }
    if (!verifyFileProxySignature(key, name, sig, cid)) {
      return reply.code(403).send({ message: '附件访问签名无效' })
    }

    const isInternalKey = isInternalStorageKey(key)
    if (isInternalKey) {
      const authed = await requireInternalObsAuth(request, reply)
      if (!authed) return
    }

    await ensureMigratedObsConfigs(prisma)

    const targetRecord =
      cid !== undefined
        ? await prisma.storageObsConfig.findUnique({ where: { id: cid } })
        : await getPrimaryObsRecord(prisma)

    if (!targetRecord || !isRecordComplete(targetRecord)) {
      return reply.code(404).send({ message: '对应的 OBS 存储配置不存在或未配置密钥' })
    }

    try {
      const obj = await getObsObject(resolveRuntimeConfig(targetRecord), key, { timeoutMs: 60_000 })
      const preview = await parseXlsxPreviewBuffer(obj.buffer)
      reply.header('Cache-Control', isInternalKey ? 'private, no-store' : 'public, max-age=3600')
      return preview
    } catch (err) {
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ code: err.code, message: err.message })
      }
      throw err
    }
  })

  // 私有桶签名代理读取图片（支持 cid 多配置路由与旧链接平滑兼容）
  app.get('/api/storage/obs/image', async (request, reply) => {
    const parsed = z
      .object({
        cid: z.coerce.number().int().positive().optional(),
        key: z.string().min(1).max(512),
        sig: z.string().min(16).max(64)
      })
      .safeParse(request.query)

    if (!parsed.success) {
      return reply.code(400).send({ message: '图片参数无效' })
    }

    const { cid, key, sig } = parsed.data
    if (key.includes('..') || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(key)) {
      return reply.code(400).send({ message: '非法的图片路径' })
    }
    if (!verifyProxySignature(key, sig, cid)) {
      return reply.code(403).send({ message: '图片访问签名无效' })
    }

    const isInternalKey = isInternalStorageKey(key)
    if (isInternalKey) {
      const authed = await requireInternalObsAuth(request, reply)
      if (!authed) return
    }

    await ensureMigratedObsConfigs(prisma)

    let targetRecord: StorageObsConfig | null = null
    if (cid !== undefined) {
      targetRecord = await prisma.storageObsConfig.findUnique({ where: { id: cid } })
    } else {
      targetRecord = await getPrimaryObsRecord(prisma)
    }

    if (!targetRecord || !isRecordComplete(targetRecord)) {
      return reply.code(404).send({ message: '对应的 OBS 存储配置不存在或未配置密钥' })
    }

    try {
      const obj = await getObsObject(resolveRuntimeConfig(targetRecord), key)
      reply.header('Content-Type', obj.contentType)
      reply.header(
        'Cache-Control',
        isInternalKey ? 'private, no-store' : 'public, max-age=86400, immutable'
      )
      if (obj.etag) reply.header('ETag', obj.etag)
      return reply.send(obj.buffer)
    } catch (err) {
      // Legacy URL without cid: if primary returned 404 after primary switch, fall back to other configured buckets
      if (cid === undefined && err instanceof HuaweiObsError && err.statusCode === 404) {
        const others = await prisma.storageObsConfig.findMany({
          where: { id: { not: targetRecord.id } },
          orderBy: { id: 'asc' }
        })
        for (const candidate of others) {
          if (!isRecordComplete(candidate)) continue
          try {
            const fallbackObj = await getObsObject(resolveRuntimeConfig(candidate), key)
            reply.header('Content-Type', fallbackObj.contentType)
            reply.header(
              'Cache-Control',
              isInternalKey ? 'private, no-store' : 'public, max-age=86400, immutable'
            )
            if (fallbackObj.etag) reply.header('ETag', fallbackObj.etag)
            return reply.send(fallbackObj.buffer)
          } catch {
            // continue trying next candidate
          }
        }
      }
      if (err instanceof HuaweiObsError) {
        return reply.code(err.statusCode).send({ message: err.message })
      }
      throw err
    }
  })
}
