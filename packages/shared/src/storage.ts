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

export interface UploadedFileDTO {
  url: string
  key: string
  name: string
  ext: string
  size: number
  contentType: string
}

export interface EmbeddedImage {
  alt: string
  url: string
}

export interface EmbeddedAttachment {
  name: string
  url: string
  ext: string
  size?: number
}

export interface ParsedRichContent {
  text: string
  images: EmbeddedImage[]
  attachments: EmbeddedAttachment[]
}

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

export const ALLOWED_ATTACHMENT_EXTS = [
  'doc',
  'docx',
  'pdf',
  'md',
  'markdown',
  'txt',
  'xls',
  'xlsx',
  'csv',
  'ppt',
  'pptx',
  'zip'
] as const

export type AllowedAttachmentExt = (typeof ALLOWED_ATTACHMENT_EXTS)[number]

export const ALLOWED_ATTACHMENT_EXT_SET: ReadonlySet<string> = new Set(ALLOWED_ATTACHMENT_EXTS)

export const ATTACHMENT_ACCEPT_ATTR = ALLOWED_ATTACHMENT_EXTS.map((ext) => `.${ext}`).join(',')

export const IMAGE_ACCEPT_ATTR = 'image/png,image/jpeg,image/webp,image/gif,image/bmp'

export type AttachmentPreviewMode = 'markdown' | 'pdf' | 'docx' | 'spreadsheet' | 'text' | 'none'

export interface SpreadsheetPreviewCellDTO {
  v: string
  rs?: number
  cs?: number
  skip?: boolean
  bold?: boolean
  bg?: string
  fg?: string
  align?: 'left' | 'center' | 'right'
}

export interface SpreadsheetPreviewSheetDTO {
  name: string
  colCount: number
  totalRows: number
  totalCols: number
  truncatedRows: boolean
  truncatedCols: boolean
  colWidths: number[]
  rows: SpreadsheetPreviewCellDTO[][]
}

export interface SpreadsheetPreviewDTO {
  sheets: SpreadsheetPreviewSheetDTO[]
}

export interface AttachmentKindMeta {
  kind: 'word' | 'pdf' | 'markdown' | 'excel' | 'ppt' | 'text' | 'archive' | 'other'
  badge: string
  label: string
  color: string
  bgColor: string
  borderColor: string
  previewMode: AttachmentPreviewMode
}

export function extractFileExt(filename: string | null | undefined): string {
  if (!filename) return ''
  const clean = filename.trim().split('?')[0].split('#')[0]
  const dotIdx = clean.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === clean.length - 1) return ''
  return clean.slice(dotIdx + 1).toLowerCase()
}

export function isAllowedAttachmentExt(ext: string | null | undefined): ext is AllowedAttachmentExt {
  return Boolean(ext && ALLOWED_ATTACHMENT_EXT_SET.has(ext.toLowerCase()))
}

export function isAllowedAttachmentFile(filename: string | null | undefined): boolean {
  return isAllowedAttachmentExt(extractFileExt(filename))
}

export function getAttachmentKindMeta(extRaw: string | null | undefined): AttachmentKindMeta {
  const ext = (extRaw || '').toLowerCase()
  if (ext === 'docx') {
    return {
      kind: 'word',
      badge: 'W',
      label: 'Word 文档',
      color: '#1d4ed8',
      bgColor: '#eff6ff',
      borderColor: '#bfdbfe',
      previewMode: 'docx'
    }
  }
  if (ext === 'doc') {
    return {
      kind: 'word',
      badge: 'W',
      label: 'Word 97-2003',
      color: '#1d4ed8',
      bgColor: '#eff6ff',
      borderColor: '#bfdbfe',
      previewMode: 'none'
    }
  }
  if (ext === 'pdf') {
    return {
      kind: 'pdf',
      badge: 'PDF',
      label: 'PDF 文档',
      color: '#b91c1c',
      bgColor: '#fef2f2',
      borderColor: '#fecaca',
      previewMode: 'pdf'
    }
  }
  if (ext === 'md' || ext === 'markdown') {
    return {
      kind: 'markdown',
      badge: 'MD',
      label: 'Markdown 文档',
      color: '#4338ca',
      bgColor: '#eef2ff',
      borderColor: '#c7d2fe',
      previewMode: 'markdown'
    }
  }
  if (ext === 'xlsx') {
    return {
      kind: 'excel',
      badge: 'X',
      label: 'Excel 表格',
      color: '#15803d',
      bgColor: '#f0fdf4',
      borderColor: '#bbf7d0',
      previewMode: 'spreadsheet'
    }
  }
  if (ext === 'xls') {
    return {
      kind: 'excel',
      badge: 'X',
      label: 'Excel 97-2003',
      color: '#15803d',
      bgColor: '#f0fdf4',
      borderColor: '#bbf7d0',
      previewMode: 'none'
    }
  }
  if (ext === 'csv') {
    return {
      kind: 'excel',
      badge: 'CSV',
      label: 'CSV 表格',
      color: '#15803d',
      bgColor: '#f0fdf4',
      borderColor: '#bbf7d0',
      previewMode: 'text'
    }
  }
  if (ext === 'ppt' || ext === 'pptx') {
    return {
      kind: 'ppt',
      badge: 'P',
      label: 'PPT 演示',
      color: '#c2410c',
      bgColor: '#fff7ed',
      borderColor: '#fed7aa',
      previewMode: 'none'
    }
  }
  if (ext === 'txt') {
    return {
      kind: 'text',
      badge: 'TXT',
      label: '纯文本文档',
      color: '#334155',
      bgColor: '#f1f5f9',
      borderColor: '#cbd5e1',
      previewMode: 'text'
    }
  }
  if (ext === 'zip') {
    return {
      kind: 'archive',
      badge: 'ZIP',
      label: 'ZIP 压缩包',
      color: '#6d28d9',
      bgColor: '#f5f3ff',
      borderColor: '#ddd6fe',
      previewMode: 'none'
    }
  }
  return {
    kind: 'other',
    badge: ext ? ext.slice(0, 4).toUpperCase() : 'FILE',
    label: '附件文件',
    color: '#475569',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    previewMode: 'none'
  }
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, '')} KB`
  }
  const mb = bytes / (1024 * 1024)
  return `${mb.toFixed(mb >= 10 ? 1 : 2).replace(/\.?0+$/, '')} MB`
}

export function buildAttachmentDownloadUrl(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (!trimmed.startsWith('/api/storage/obs/file') && !trimmed.includes('/api/storage/obs/file?')) {
    return trimmed
  }
  if (/[?&]download=1(?:&|$)/.test(trimmed)) return trimmed
  const sep = trimmed.includes('?') ? '&' : '?'
  return `${trimmed}${sep}download=1`
}

export function buildAttachmentPreviewDataUrl(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  return trimmed.replace('/api/storage/obs/file?', '/api/storage/obs/file-preview?')
}

const IMAGE_MD_REGEX = /!\[([^\]]*)\]\(((?:https?:\/\/|\/api\/storage\/)[^\s)]+)\)/g
const ATTACHMENT_MD_TAGGED_REGEX =
  /(?<!!)\[([^\]]+)\]\(((?:https?:\/\/|\/api\/storage\/)[^\s)]+)\s+"pm-file(?:\|(\d+))?"\)/g
const ATTACHMENT_MD_PROXY_REGEX = /(?<!!)\[([^\]]+)\]\((\/api\/storage\/obs\/file\?[^\s)]+)\)/g

function inferAttachmentExt(name: string, url: string): string {
  const byName = extractFileExt(name)
  if (byName) return byName
  try {
    const u = new URL(url, 'http://local.invalid')
    const qName = u.searchParams.get('name')
    const byQueryName = extractFileExt(qName)
    if (byQueryName) return byQueryName
    const qKey = u.searchParams.get('key')
    const byQueryKey = extractFileExt(qKey)
    if (byQueryKey) return byQueryKey
    return extractFileExt(u.pathname)
  } catch {
    return extractFileExt(url)
  }
}

export function sanitizeAttachmentDisplayName(name: string | null | undefined, fallback = '附件'): string {
  const cleaned = (name || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/"/g, "'")
    .trim()
  return cleaned || fallback
}

export function parseRichContent(raw: string | null | undefined): ParsedRichContent {
  if (!raw) return { text: '', images: [], attachments: [] }
  const images: EmbeddedImage[] = []
  const attachments: EmbeddedAttachment[] = []

  const withoutImages = raw.replace(IMAGE_MD_REGEX, (_match, alt: string, url: string) => {
    images.push({ alt: (alt || '截图').trim() || '截图', url: url.trim() })
    return ''
  })

  const withoutTaggedFiles = withoutImages.replace(
    ATTACHMENT_MD_TAGGED_REGEX,
    (_match, name: string, url: string, sizeStr?: string) => {
      const cleanName = sanitizeAttachmentDisplayName(name)
      const cleanUrl = url.trim()
      const parsedSize = sizeStr ? Number(sizeStr) : undefined
      attachments.push({
        name: cleanName,
        url: cleanUrl,
        ext: inferAttachmentExt(cleanName, cleanUrl),
        size: parsedSize && Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : undefined
      })
      return ''
    }
  )

  const withoutProxyFiles = withoutTaggedFiles.replace(
    ATTACHMENT_MD_PROXY_REGEX,
    (_match, name: string, url: string) => {
      const cleanName = sanitizeAttachmentDisplayName(name)
      const cleanUrl = url.trim()
      attachments.push({
        name: cleanName,
        url: cleanUrl,
        ext: inferAttachmentExt(cleanName, cleanUrl)
      })
      return ''
    }
  )

  const text = withoutProxyFiles
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { text, images, attachments }
}

function sanitizeMarkdownUrl(url: string): string {
  return url.trim().replace(/\(/g, '%28').replace(/\)/g, '%29')
}

export function composeRichContent(
  text: string,
  images: EmbeddedImage[] = [],
  attachments: EmbeddedAttachment[] = []
): string {
  const cleanText = text.trim()
  const validImages = images
    .map((img) => ({
      alt: (img.alt || '截图').replace(/[\[\]\r\n]/g, '').trim() || '截图',
      url: sanitizeMarkdownUrl(img.url)
    }))
    .filter((img) => Boolean(img.url))

  const validAttachments = attachments
    .map((att) => ({
      name: sanitizeAttachmentDisplayName(att.name),
      url: sanitizeMarkdownUrl(att.url),
      size: att.size && Number.isFinite(att.size) && att.size > 0 ? Math.round(att.size) : undefined
    }))
    .filter((att) => Boolean(att.url))

  const parts: string[] = []
  if (cleanText) parts.push(cleanText)
  if (validImages.length > 0) {
    parts.push(validImages.map((img) => `![${img.alt}](${img.url})`).join('\n'))
  }
  if (validAttachments.length > 0) {
    parts.push(
      validAttachments
        .map((att) =>
          att.size ? `[${att.name}](${att.url} "pm-file|${att.size}")` : `[${att.name}](${att.url} "pm-file")`
        )
        .join('\n')
    )
  }
  return parts.join('\n')
}

export function mergeAttachmentsIntoRichText(
  raw: string | null | undefined,
  extraAttachments: EmbeddedAttachment[],
  extraImages: EmbeddedImage[] = []
): string {
  const parsed = parseRichContent(raw)
  const existingFileUrls = new Set(parsed.attachments.map((a) => a.url))
  const mergedAttachments = [...parsed.attachments]
  for (const att of extraAttachments) {
    if (att.url && !existingFileUrls.has(att.url)) {
      existingFileUrls.add(att.url)
      mergedAttachments.push(att)
    }
  }
  const existingImgUrls = new Set(parsed.images.map((i) => i.url))
  const mergedImages = [...parsed.images]
  for (const img of extraImages) {
    if (img.url && !existingImgUrls.has(img.url)) {
      existingImgUrls.add(img.url)
      mergedImages.push(img)
    }
  }
  return composeRichContent(parsed.text, mergedImages, mergedAttachments)
}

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
  return composeRichContent(text, images, [])
}

export function formatRichTextSummary(
  raw: string | null | undefined,
  maxLen?: number
): string {
  const { text, images, attachments } = parseRichContent(raw)
  const badges: string[] = []
  if (images.length > 0) badges.push(`附图${images.length}张`)
  if (attachments.length > 0) badges.push(`附件${attachments.length}个`)
  const mediaTag = badges.length > 0 ? `[${badges.join(' · ')}]` : ''
  const base = text ? (mediaTag ? `${text} ${mediaTag}` : text) : mediaTag
  if (!maxLen || base.length <= maxLen) return base
  return `${base.slice(0, Math.max(1, maxLen - 1))}…`
}
