import {
  extractFileExt,
  isAllowedAttachmentExt,
  MAX_ATTACHMENT_BYTES,
  sanitizeAttachmentDisplayName,
  type AllowedAttachmentExt
} from '@proj-manager/shared'
import { HuaweiObsError } from './huawei-obs.js'

const EXT_MIME_MAP: Record<AllowedAttachmentExt, string> = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip'
}

const ZIP_EXTS = new Set<AllowedAttachmentExt>(['docx', 'xlsx', 'pptx', 'zip'])
const OLE2_EXTS = new Set<AllowedAttachmentExt>(['doc', 'xls', 'ppt'])
const TEXT_EXTS = new Set<AllowedAttachmentExt>(['md', 'markdown', 'txt', 'csv'])

export interface ValidatedAttachment {
  ext: AllowedAttachmentExt
  mime: string
  safeName: string
}

function isZipMagic(buffer: Buffer): boolean {
  if (buffer.length < 4) return false
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  )
}

function isOle2Magic(buffer: Buffer): boolean {
  if (buffer.length < 8) return false
  return (
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  )
}

function isRtfMagic(buffer: Buffer): boolean {
  if (buffer.length < 5) return false
  return buffer.subarray(0, 5).toString('ascii') === '{\\rtf'
}

function isPdfMagic(buffer: Buffer): boolean {
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1')
  return head.includes('%PDF-')
}

function isLikelyTextBuffer(buffer: Buffer): boolean {
  // 允许 UTF-16 BOM
  if (
    buffer.length >= 2 &&
    ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))
  ) {
    return true
  }
  const sampleLen = Math.min(buffer.length, 8192)
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0x00) return false
  }
  return true
}

export function normalizeAttachmentFilename(rawFilename: string): string {
  const base = (rawFilename || '').split(/[\\/]/).pop() || ''
  const noCtrl = base.replace(/[\x00-\x1f\x7f]/g, '').trim()
  const safe = sanitizeAttachmentDisplayName(noCtrl, '')
  if (!safe) return ''
  if (safe.length <= 180) return safe
  const ext = extractFileExt(safe)
  if (!ext) return safe.slice(0, 180)
  const suffix = `.${ext}`
  return `${safe.slice(0, Math.max(1, 180 - suffix.length))}${suffix}`
}

export function validateAndDetectAttachment(
  buffer: Buffer,
  rawFilename: string
): ValidatedAttachment {
  const safeName = normalizeAttachmentFilename(rawFilename)
  const ext = extractFileExt(safeName)

  if (!isAllowedAttachmentExt(ext)) {
    throw new HuaweiObsError(
      400,
      '仅支持上传 Word(.doc/.docx)、PDF(.pdf)、Markdown(.md)、TXT、Excel(.xls/.xlsx/.csv)、PPT(.ppt/.pptx) 或 ZIP 附件',
      'UNSUPPORTED_FILE_TYPE'
    )
  }

  if (buffer.length === 0) {
    throw new HuaweiObsError(400, '附件内容为空，请重新选择', 'EMPTY_FILE')
  }

  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new HuaweiObsError(
      413,
      `单个附件大小不能超过 ${Math.floor(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB`,
      'FILE_TOO_LARGE'
    )
  }

  if (ext === 'pdf' && !isPdfMagic(buffer)) {
    throw new HuaweiObsError(400, 'PDF 文件内容校验失败，请确认文件未损坏且为有效 PDF', 'INVALID_FILE_CONTENT')
  }

  if (ZIP_EXTS.has(ext) && !isZipMagic(buffer)) {
    throw new HuaweiObsError(
      400,
      `.${ext} 文件格式校验失败，请确认文件未损坏且未被篡改后缀`,
      'INVALID_FILE_CONTENT'
    )
  }

  if (OLE2_EXTS.has(ext)) {
    const ok = isOle2Magic(buffer) || isZipMagic(buffer) || (ext === 'doc' && isRtfMagic(buffer))
    if (!ok) {
      throw new HuaweiObsError(
        400,
        `.${ext} 文件格式校验失败，请确认是有效的 Office 文档`,
        'INVALID_FILE_CONTENT'
      )
    }
  }

  if (TEXT_EXTS.has(ext) && !isLikelyTextBuffer(buffer)) {
    throw new HuaweiObsError(
      400,
      `.${ext} 文件包含非法二进制内容，请上传纯文本或 Markdown 文件`,
      'INVALID_FILE_CONTENT'
    )
  }

  return {
    ext,
    mime: EXT_MIME_MAP[ext],
    safeName
  }
}

export function resolveSafeProxyMime(ext: AllowedAttachmentExt): string {
  // 文本类强制使用 text/plain; charset=utf-8，彻底避免任何浏览器 MIME 嗅探成 HTML 导致 XSS
  if (TEXT_EXTS.has(ext)) {
    return 'text/plain; charset=utf-8'
  }
  return EXT_MIME_MAP[ext]
}

export function canInlinePreviewExt(ext: AllowedAttachmentExt): boolean {
  return ext === 'pdf' || TEXT_EXTS.has(ext)
}

export function buildContentDisposition(filename: string, inline: boolean): string {
  const safe = normalizeAttachmentFilename(filename) || 'attachment'
  const asciiFallback = safe
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;]/g, '_')
    .trim() || 'attachment'
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  const type = inline ? 'inline' : 'attachment'
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
}
