export type HuaweiObsAcl = 'none' | 'public-read'
export type HuaweiObsAccessMode = 'public' | 'proxy'

export interface HuaweiObsConfigDTO {
  enabled: boolean
  endpoint: string
  bucket: string
  pathPrefix: string
  customDomain: string
  acl: HuaweiObsAcl
  accessMode: HuaweiObsAccessMode
  hasAccessKey: boolean
  accessKeyIdMask: string | null
  secretKeyMask: string | null
}

export interface StorageObsConfigItemDTO extends HuaweiObsConfigDTO {
  id: number
  name: string
  provider: string
  isPrimary: boolean
  lastTestAt: string | null
  lastTestOk: boolean | null
  lastTestMessage: string | null
  remark: string | null
  createdAt: string
  updatedAt: string
}

export interface StorageObsConfigUpsertPayload {
  name: string
  provider?: string
  enabled?: boolean
  isPrimary?: boolean
  endpoint: string
  bucket: string
  pathPrefix?: string
  customDomain?: string
  acl?: HuaweiObsAcl
  accessMode?: HuaweiObsAccessMode
  accessKeyId?: string | null
  secretAccessKey?: string | null
  clearKeys?: boolean
  remark?: string | null
}

export interface HuaweiObsConfigUpdatePayload {
  enabled: boolean
  endpoint: string
  bucket: string
  pathPrefix?: string
  customDomain?: string
  acl?: HuaweiObsAcl
  accessMode?: HuaweiObsAccessMode
  accessKeyId?: string | null
  secretAccessKey?: string | null
  clearKeys?: boolean
}

export interface HuaweiObsTestResultDTO {
  ok: boolean
  bucketReachable: boolean
  writeVerified: boolean
  message: string
}

export interface UploadedImageDTO {
  url: string
  key: string
  name: string
  size: number
  contentType: string
}

export interface EmbeddedImage {
  alt: string
  url: string
}

const IMAGE_MD_REGEX = /!\[([^\]]*)\]\(((?:https?:\/\/|\/api\/storage\/)[^\s)]+)\)/g

export function parseEmbeddedImages(raw: string | null | undefined): {
  text: string
  images: EmbeddedImage[]
} {
  if (!raw) return { text: '', images: [] }
  const images: EmbeddedImage[] = []
  const cleaned = raw.replace(IMAGE_MD_REGEX, (_match, alt: string, url: string) => {
    images.push({ alt: (alt || '截图').trim() || '截图', url: url.trim() })
    return ''
  })
  const text = cleaned
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { text, images }
}

export function composeTextWithImages(text: string, images: EmbeddedImage[]): string {
  const cleanText = text.trim()
  const validImages = images
    .map((img) => ({
      alt: (img.alt || '截图').replace(/[\[\]\r\n]/g, '').trim() || '截图',
      url: img.url.trim()
    }))
    .filter((img) => Boolean(img.url))

  if (validImages.length === 0) return cleanText
  const imageLines = validImages.map((img) => `![${img.alt}](${img.url})`).join('\n')
  return cleanText ? `${cleanText}\n${imageLines}` : imageLines
}

export function formatRichTextSummary(
  raw: string | null | undefined,
  maxLen?: number
): string {
  const { text, images } = parseEmbeddedImages(raw)
  const imgTag = images.length > 0 ? `[附图${images.length}张]` : ''
  const base = text ? (imgTag ? `${text} ${imgTag}` : text) : imgTag
  if (!maxLen || base.length <= maxLen) return base
  return `${base.slice(0, Math.max(1, maxLen - 1))}…`
}
