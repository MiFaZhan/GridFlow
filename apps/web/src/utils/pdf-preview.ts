const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-

export function findPdfHeaderOffset(buf: ArrayBuffer): number {
  const bytes = new Uint8Array(buf)
  if (bytes.length < PDF_MAGIC.length) return -1
  const scanLimit = Math.min(bytes.length - PDF_MAGIC.length, 1024)
  for (let offset = 0; offset <= scanLimit; offset++) {
    let matched = true
    for (let i = 0; i < PDF_MAGIC.length; i++) {
      if (bytes[offset + i] !== PDF_MAGIC[i]) {
        matched = false
        break
      }
    }
    if (matched) return offset
  }
  return -1
}

export function hasPdfMagicHeader(buf: ArrayBuffer): boolean {
  return findPdfHeaderOffset(buf) >= 0
}

function decodeLatin1Slice(bytes: Uint8Array, start: number, end: number): string {
  const safeStart = Math.max(0, start)
  const safeEnd = Math.min(bytes.length, end)
  if (safeEnd <= safeStart) return ''
  let out = ''
  const chunkSize = 8192
  for (let i = safeStart; i < safeEnd; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(safeEnd, i + chunkSize))
    out += String.fromCharCode(...sub)
  }
  return out
}

function isPdfWhitespace(code: number): boolean {
  return (
    code === 0x00 || // NUL
    code === 0x09 || // HT
    code === 0x0a || // LF
    code === 0x0c || // FF
    code === 0x0d || // CR
    code === 0x20 // SP
  )
}

function skipPdfWhitespaceAndComments(bytes: Uint8Array, start: number, limit: number): number {
  let i = start
  while (i < limit) {
    const b = bytes[i]
    if (isPdfWhitespace(b)) {
      i++
      continue
    }
    if (b === 0x25) {
      // % 注释直到换行
      while (i < limit && bytes[i] !== 0x0a && bytes[i] !== 0x0d) {
        i++
      }
      continue
    }
    break
  }
  return i
}

/**
 * 提取从 startIndex（必须指向 '<<'）开始的成对平衡 PDF 字典（支持嵌套字典、字面字符串 (...)、十六进制串 <...> 与注释）。
 */
function extractBalancedPdfDict(text: string, startIndex: number): { dict: string; endIndex: number } | null {
  if (text[startIndex] !== '<' || text[startIndex + 1] !== '<') return null
  let depth = 0
  let i = startIndex
  const len = text.length

  while (i < len) {
    const ch = text[i]
    if (ch === '%') {
      while (i < len && text[i] !== '\n' && text[i] !== '\r') i++
      continue
    }
    if (ch === '(') {
      let parenDepth = 1
      i++
      while (i < len && parenDepth > 0) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === '(') parenDepth++
        else if (text[i] === ')') parenDepth--
        i++
      }
      continue
    }
    if (ch === '<') {
      if (text[i + 1] === '<') {
        depth++
        i += 2
        continue
      }
      // 十六进制字符串 <...>
      i++
      while (i < len && text[i] !== '>') i++
      if (i < len) i++
      continue
    }
    if (ch === '>' && text[i + 1] === '>') {
      depth--
      i += 2
      if (depth === 0) {
        return { dict: text.slice(startIndex, i), endIndex: i }
      }
      continue
    }
    i++
  }

  return null
}

function documentHasRootReference(bytes: Uint8Array, headerOffset: number, endPos: number): boolean {
  const chunkSize = 256 * 1024
  const overlap = 64
  for (let pos = headerOffset; pos < endPos; pos += chunkSize - overlap) {
    const sliceEnd = Math.min(endPos, pos + chunkSize)
    const text = decodeLatin1Slice(bytes, pos, sliceEnd)
    if (/\/Root\s+\d+\s+\d+\s+R\b/.test(text)) {
      return true
    }
    if (sliceEnd >= endPos) break
  }
  return false
}

function hasValidTrailerRootOrPrev(
  dictText: string,
  bytes: Uint8Array,
  headerOffset: number,
  startXrefAbsPos: number
): boolean {
  if (/\/Root\s+\d+\s+\d+\s+R\b/.test(dictText)) return true
  if (/\/Prev\s+\d+\b/.test(dictText)) {
    return documentHasRootReference(bytes, headerOffset, startXrefAbsPos)
  }
  return false
}

function validateClassicXrefTable(
  bytes: Uint8Array,
  targetPos: number,
  startXrefAbsPos: number,
  headerOffset: number
): boolean {
  const headToken = decodeLatin1Slice(bytes, targetPos, Math.min(startXrefAbsPos, targetPos + 6))
  if (!/^xref[\x00\t\n\f\r ]/.test(headToken)) return false

  const tableStart = targetPos + 4
  const trailerSearchStart = Math.max(tableStart, startXrefAbsPos - 65536)
  const trailerRegion = decodeLatin1Slice(bytes, trailerSearchStart, startXrefAbsPos)

  const trailerRe = /(?:^|[\x00\t\n\f\r ])trailer[\x00\t\n\f\r ]*(?:%[^\r\n]*[\r\n]+[\x00\t\n\f\r ]*)*(?=<<)/g
  let lastTrailerMatch: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = trailerRe.exec(trailerRegion)) !== null) {
    lastTrailerMatch = m
  }
  if (!lastTrailerMatch) return false

  const trailerDictRelStart = lastTrailerMatch.index + lastTrailerMatch[0].length
  const parsedTrailer = extractBalancedPdfDict(trailerRegion, trailerDictRelStart)
  if (!parsedTrailer) return false

  if (!/\/Size\s+\d+\b/.test(parsedTrailer.dict)) return false
  if (!hasValidTrailerRootOrPrev(parsedTrailer.dict, bytes, headerOffset, startXrefAbsPos)) return false

  const trailerWordRelPos = trailerRegion.indexOf('trailer', lastTrailerMatch.index)
  const trailerAbsPos = trailerSearchStart + trailerWordRelPos
  if (trailerAbsPos <= tableStart) return false

  // 校验 xref 分节头与条目格式（支持单节/多节及大表前段采样）
  const tableByteLen = trailerAbsPos - tableStart
  const sampleLimit = 8192
  const isFullTableInSample = tableByteLen <= sampleLimit
  const tableText = decodeLatin1Slice(bytes, tableStart, tableStart + Math.min(tableByteLen, sampleLimit))

  let cursor = 0
  let subsectionCount = 0
  const skipWsAndCommentsInStr = () => {
    while (cursor < tableText.length) {
      const ch = tableText[cursor]
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
        cursor++
      } else if (ch === '%') {
        while (cursor < tableText.length && tableText[cursor] !== '\n' && tableText[cursor] !== '\r') {
          cursor++
        }
      } else {
        break
      }
    }
  }

  while (cursor < tableText.length) {
    skipWsAndCommentsInStr()
    if (cursor >= tableText.length) break

    const subMatch = /^(\d+)[ \t]+(\d+)(?:[ \t]*(?:\r\n|\n|\r)|[ \t]+|$)/.exec(tableText.slice(cursor))
    if (!subMatch) return false
    subsectionCount++
    const entryCount = Number(subMatch[2])
    cursor += subMatch[0].length

    const checksTarget = isFullTableInSample ? entryCount : Math.min(entryCount, 16)
    let verifiedEntries = 0
    while (verifiedEntries < checksTarget) {
      skipWsAndCommentsInStr()
      if (cursor >= tableText.length) {
        return !isFullTableInSample && verifiedEntries > 0
      }
      const entryMatch = /^\d{10}[ \t]+\d{5}[ \t]+[nf](?:[ \t]*(?:\r\n|\n|\r)|[ \t]*$)/.exec(
        tableText.slice(cursor)
      )
      if (!entryMatch) return false
      cursor += entryMatch[0].length
      verifiedEntries++
    }

    if (!isFullTableInSample && entryCount > checksTarget) {
      // 大型 xref 表已校验首个分节头与前 16 条合法条目 + 尾部完整 trailer
      break
    }
  }

  return subsectionCount >= 1
}

function validateXrefStreamObject(
  bytes: Uint8Array,
  targetPos: number,
  startXrefAbsPos: number,
  headerOffset: number
): boolean {
  const objHead = decodeLatin1Slice(bytes, targetPos, Math.min(startXrefAbsPos, targetPos + 64))
  const objMatch = /^\d+\s+\d+\s+obj(?=[\x00\t\n\f\r <%(\[\/])/.exec(objHead)
  if (!objMatch) return false

  const afterObjPos = targetPos + objMatch[0].length
  const dictStartAbsPos = skipPdfWhitespaceAndComments(bytes, afterObjPos, startXrefAbsPos)
  if (dictStartAbsPos + 2 > startXrefAbsPos) return false
  if (bytes[dictStartAbsPos] !== 0x3c || bytes[dictStartAbsPos + 1] !== 0x3c) {
    // 非字典对象（如 1 0 obj null endobj）绝非合法 XRef 流
    return false
  }

  const dictSlice = decodeLatin1Slice(
    bytes,
    dictStartAbsPos,
    Math.min(startXrefAbsPos, dictStartAbsPos + 32768)
  )
  const parsedDict = extractBalancedPdfDict(dictSlice, 0)
  if (!parsedDict) return false

  const dict = parsedDict.dict
  if (!/\/Type\s*\/XRef\b/.test(dict)) return false
  if (!/\/Size\s+\d+\b/.test(dict)) return false
  if (!/\/W\s*\[\s*\d+\s+\d+\s+\d+\s*\]/.test(dict)) return false
  if (!hasValidTrailerRootOrPrev(dict, bytes, headerOffset, startXrefAbsPos)) return false

  // 字典闭合 >> 之后必须紧跟同一对象内的 stream ... endstream ... endobj（严禁跨对象匹配）
  const afterDictAbsPos = dictStartAbsPos + parsedDict.endIndex
  const streamKeywordPos = skipPdfWhitespaceAndComments(bytes, afterDictAbsPos, startXrefAbsPos)
  const streamHead = decodeLatin1Slice(bytes, streamKeywordPos, Math.min(startXrefAbsPos, streamKeywordPos + 10))
  const streamMatch = /^stream(?:\r\n|\n|\r)/.exec(streamHead)
  if (!streamMatch) return false

  const streamDataStart = streamKeywordPos + streamMatch[0].length
  const endStreamEndObjRe =
    /endstream[\x00\t\n\f\r ]*(?:%[^\r\n]*[\r\n]+[\x00\t\n\f\r ]*)*endobj(?=$|[\x00\t\n\f\r %])/

  // 优先按直接整数 /Length 快速定位对应 endstream + endobj
  const directLenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(dict)
  if (directLenMatch) {
    const streamLen = Number(directLenMatch[1])
    if (Number.isSafeInteger(streamLen) && streamLen >= 0) {
      const expectedEnd = streamDataStart + streamLen
      if (expectedEnd <= startXrefAbsPos) {
        const probeWindow = decodeLatin1Slice(
          bytes,
          Math.max(streamDataStart, expectedEnd - 16),
          Math.min(startXrefAbsPos, expectedEnd + 256)
        )
        if (endStreamEndObjRe.test(probeWindow)) {
          return true
        }
      }
    }
  }

  // 回退分块扫描当前对象的首个 endstream，确认紧跟同一对象的 endobj
  const chunkSize = 64 * 1024
  const overlap = 128
  for (let pos = streamDataStart; pos < startXrefAbsPos; pos += chunkSize - overlap) {
    const sliceEnd = Math.min(startXrefAbsPos, pos + chunkSize)
    const chunk = decodeLatin1Slice(bytes, pos, sliceEnd)
    const endStreamIdx = chunk.indexOf('endstream')
    if (endStreamIdx >= 0) {
      const tailFromEndStream = decodeLatin1Slice(
        bytes,
        pos + endStreamIdx,
        Math.min(startXrefAbsPos, pos + endStreamIdx + 256)
      )
      return endStreamEndObjRe.test(tailFromEndStream)
    }
    if (sliceEnd >= startXrefAbsPos) break
  }

  return false
}

export interface PdfStructureValidationResult {
  valid: boolean
  reason?: string
}

/**
 * 校验 PDF 二进制完整性与交叉引用结构（兼容 PDF 1.0–2.0、传统 xref + trailer 与 1.5+ /Type /XRef 流、增量更新与线性化文档）：
 * 1) 前 1024 字节内含有效 %PDF-x.y 版本头；
 * 2) 文件尾部 4KB 窗口内含 %%EOF 与 startxref 偏移；
 * 3) startxref 偏移处严格仅接受：
 *    - 形态 A：传统 xref 表（合法分节头与条目）+ 完整 trailer 字典（含 /Size 与 /Root 或增量 /Prev）；
 *    - 形态 B：PDF 1.5+ 交叉引用流对象（同一 obj...endobj 内含 /Type /XRef、/Size、/W [a b c]、/Root 或增量 /Prev 以及 stream...endstream）；
 * 4) 严格拒绝普通间接对象假冒 XRef（如 1 0 obj null endobj）及截断/空壳损坏 PDF。
 */
export function validatePdfBinaryStructure(buf: ArrayBuffer): PdfStructureValidationResult {
  const bytes = new Uint8Array(buf)
  if (bytes.length === 0) {
    return { valid: false, reason: 'PDF 文件内容为空，无法在线预览' }
  }

  const headerOffset = findPdfHeaderOffset(buf)
  if (headerOffset < 0) {
    return { valid: false, reason: '返回的不是有效的 PDF 文件，请下载原文件查看' }
  }

  const headerSample = decodeLatin1Slice(bytes, headerOffset, headerOffset + 16)
  if (!/^%PDF-[12]\.\d/.test(headerSample)) {
    return { valid: false, reason: 'PDF 文件头版本格式无效，文件可能已损坏，请重试或下载原文件查看' }
  }

  if (bytes.length - headerOffset < 32) {
    return { valid: false, reason: 'PDF 文件内容不完整（已截断），请重试或下载原文件查看' }
  }

  // 检查尾部 4KB 窗口中的 %%EOF 与 startxref
  const tailStart = Math.max(headerOffset, bytes.length - 4096)
  const tailText = decodeLatin1Slice(bytes, tailStart, bytes.length)
  const eofIndexInTail = tailText.lastIndexOf('%%EOF')
  if (eofIndexInTail < 0) {
    return { valid: false, reason: 'PDF 文件缺少 %%EOF 结束标记（可能传输中断或文件已损坏），请重试或下载查看' }
  }

  const beforeEof = tailText.slice(0, eofIndexInTail)
  const startXrefMatch = /startxref[\r\n\s]+(\d+)[\r\n\s]*$/.exec(beforeEof)
  if (!startXrefMatch) {
    return { valid: false, reason: 'PDF 文件缺少有效的 startxref 交叉引用索引（文件已损坏），请重试或下载查看' }
  }

  const startXrefPosInTail = beforeEof.lastIndexOf('startxref')
  const startXrefAbsPos = tailStart + startXrefPosInTail
  const xrefOffset = Number(startXrefMatch[1])

  if (!Number.isSafeInteger(xrefOffset) || xrefOffset <= 0) {
    return { valid: false, reason: 'PDF 交叉引用偏移值无效（文件已损坏），请重试或下载查看' }
  }

  // 允许相对 headerOffset 或绝对偏移（兼容前导字节）
  const candidateTargets = [headerOffset + xrefOffset]
  if (headerOffset > 0) candidateTargets.push(xrefOffset)

  let matchedMode: 'none' | 'classic' | 'stream' = 'none'
  let matchedXrefPos = -1
  for (const rawTargetPos of candidateTargets) {
    if (rawTargetPos < headerOffset + 5 || rawTargetPos >= startXrefAbsPos) continue
    const targetPos = skipPdfWhitespaceAndComments(bytes, rawTargetPos, startXrefAbsPos)
    if (targetPos >= startXrefAbsPos) continue

    if (validateClassicXrefTable(bytes, targetPos, startXrefAbsPos, headerOffset)) {
      matchedMode = 'classic'
      matchedXrefPos = targetPos
      break
    }
    if (validateXrefStreamObject(bytes, targetPos, startXrefAbsPos, headerOffset)) {
      matchedMode = 'stream'
      matchedXrefPos = targetPos
      break
    }
  }

  if (matchedMode === 'none') {
    return {
      valid: false,
      reason: 'PDF 交叉引用结构损坏，无法在线预览，请点击重试或下载原文件查看'
    }
  }

  // 对传统 xref 进一步验证正文在 xref 之前存在有效间接对象体（防止伪造头部+空 xref 壳）
  if (matchedMode === 'classic') {
    const bodyEnd = matchedXrefPos > headerOffset ? matchedXrefPos : startXrefAbsPos
    const bodyScanLimit = Math.min(bodyEnd, headerOffset + 256 * 1024)
    const bodyHead = decodeLatin1Slice(bytes, headerOffset, bodyScanLimit)
    const hasObjInHead = /\b\d+\s+\d+\s+obj\b/.test(bodyHead) && /\bendobj\b/.test(bodyHead)
    if (!hasObjInHead) {
      const bodyTailStart = Math.max(headerOffset, bodyEnd - 256 * 1024)
      const bodyTail = decodeLatin1Slice(bytes, bodyTailStart, bodyEnd)
      const hasObjInTail = /\b\d+\s+\d+\s+obj\b/.test(bodyTail) && /\bendobj\b/.test(bodyTail)
      if (!hasObjInTail) {
        return {
          valid: false,
          reason: 'PDF 文件缺少有效文档对象体（内容已损坏），请点击重试或下载原文件查看'
        }
      }
    }
  }

  return { valid: true }
}

function tryExtractJsonMessage(rawText: string): string | null {
  const trimmed = rawText.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as { message?: string; error?: string }
    const msg = (parsed.message || parsed.error || '').trim()
    return msg || null
  } catch {
    return null
  }
}

export interface FetchPdfOptions {
  signal?: AbortSignal
  fetcher?: typeof fetch
  authToken?: string | null
}

/**
 * 校验并加载 PDF 二进制内容为 Blob：
 * - 对同源 /api/ 地址按需附带凭证与 Bearer Token；
 * - 拦截非 2xx、JSON/HTML 错误响应、Content-Length 截断、非 %PDF- 头及损坏的 PDF 结构，抛出可读中文错误；
 * - 严格响应 AbortSignal 取消过时请求。
 */
export async function fetchValidatedPdfBlob(
  url: string,
  options: FetchPdfOptions = {}
): Promise<Blob> {
  const fetcher = options.fetcher ?? fetch
  const headers: Record<string, string> = {}
  const isSameOriginApi = url.startsWith('/api/')
  if (isSameOriginApi && options.authToken) {
    headers.Authorization = `Bearer ${options.authToken}`
  }

  const res = await fetcher(url, {
    signal: options.signal,
    credentials: 'same-origin',
    ...(Object.keys(headers).length > 0 ? { headers } : {})
  })

  if (!res.ok) {
    let detail = `PDF 预览加载失败（HTTP ${res.status}）`
    try {
      const text = await res.text()
      const msg = tryExtractJsonMessage(text)
      if (msg) detail = msg
    } catch {
      // ignore error body read failure
    }
    throw new Error(detail)
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  if (
    contentType.includes('application/json') ||
    contentType.includes('text/html') ||
    contentType.includes('text/plain')
  ) {
    let detail = 'PDF 预览服务返回了异常内容，无法在线预览'
    try {
      const text = await res.text()
      const msg = tryExtractJsonMessage(text)
      if (msg) detail = msg
    } catch {
      // ignore
    }
    throw new Error(detail)
  }

  const buf = await res.arrayBuffer()
  if (options.signal?.aborted) {
    const abortErr = new Error('Aborted')
    abortErr.name = 'AbortError'
    throw abortErr
  }

  // 当服务端提供原始 Content-Length（且未压缩编码）时，校验字节长度防止截断传输静默放行
  const contentEncoding = (res.headers.get('content-encoding') || '').trim().toLowerCase()
  const contentLengthRaw = (res.headers.get('content-length') || '').trim()
  if (!contentEncoding && /^\d+$/.test(contentLengthRaw)) {
    const expectedLength = Number(contentLengthRaw)
    if (Number.isSafeInteger(expectedLength) && expectedLength > 0 && buf.byteLength !== expectedLength) {
      throw new Error('PDF 文件传输不完整（内容被截断），请点击重试或下载原文件查看')
    }
  }

  if (buf.byteLength === 0) {
    throw new Error('PDF 文件内容为空，无法在线预览')
  }

  if (!hasPdfMagicHeader(buf)) {
    const sampleText = new TextDecoder('utf-8').decode(new Uint8Array(buf.slice(0, 4096)))
    const jsonMsg = tryExtractJsonMessage(sampleText)
    throw new Error(jsonMsg || '返回的不是有效的 PDF 文件，请下载原文件查看')
  }

  const structure = validatePdfBinaryStructure(buf)
  if (!structure.valid) {
    throw new Error(structure.reason || 'PDF 文件内容已损坏，无法在线预览，请重试或下载原文件查看')
  }

  return new Blob([buf], { type: 'application/pdf' })
}

export interface BlobUrlApi {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

/**
 * 管理单个 PDF 预览 Blob URL 生命周期，确保切换、重试、关闭和卸载时严格回收内存。
 */
export class PdfBlobUrlManager {
  private currentUrl = ''
  private readonly api: BlobUrlApi

  constructor(api: BlobUrlApi = URL) {
    this.api = api
  }

  getCurrent(): string {
    return this.currentUrl
  }

  replace(blob: Blob): string {
    this.revoke()
    this.currentUrl = this.api.createObjectURL(blob)
    return this.currentUrl
  }

  revoke(): void {
    if (this.currentUrl) {
      this.api.revokeObjectURL(this.currentUrl)
      this.currentUrl = ''
    }
  }
}
