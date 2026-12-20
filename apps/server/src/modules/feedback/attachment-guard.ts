import { composeRichContent, parseRichContent } from '@proj-manager/shared'
import { isInternalAttachmentUrl } from '../storage/routes.js'

const HARD_DELIM_CLASS = String.raw`\s"'<>()[\]{}，。；：！？、（）【】《》“”‘’`
const NEXT_TOKEN_START_RE = new RegExp(
  String.raw`(!?\[)|(\/api\/storage\/obs\/(?:file-preview|file|image)\?[^${HARD_DELIM_CLASS}]+)|(https?:\/\/[^${HARD_DELIM_CLASS}]+)`,
  'gi'
)
const EMBEDDED_URL_START_RE = /https?:\/\/|\/api\/storage\/obs\/(?:file-preview|file|image)\?/gi
const TRAILING_PUNCT_RE = /[.,;:!?)}\]"'，。；：！？、（）【】《》“”‘’]+$/
const TAIL_STOP_RE = /[\s"'<>()[\]{},;:!?#，。；：！？、（）【】《》“”‘’]/
const ASCII_URL_TAIL_CHAR_RE = /[A-Za-z0-9._~%-]/
const MEDIA_DEST_PREFIX_RE = /^(?:https?:\/\/|\/)/i

const TEMP_QUERY_PARAM_RE =
  /^(?:download|sig|signature|expires|accesskeyid|ossaccesskeyid|token|t|ts|v|attname|response-content-disposition|response-content-type|x-obs-.*|x-amz-.*)$/i
const FILE_EXTENSION_SEGMENT_RE = /\.[a-z0-9]{1,10}$/i

function isAsciiChar(ch: string | undefined): boolean {
  return Boolean(ch && ch.charCodeAt(0) <= 0x7f)
}

function isNonAsciiChar(ch: string | undefined): boolean {
  return Boolean(ch && ch.charCodeAt(0) > 0x7f)
}

function splitTrailingPunctuation(raw: string): { core: string; trailing: string } {
  const trimmed = raw.trim()
  const match = TRAILING_PUNCT_RE.exec(trimmed)
  if (!match) return { core: trimmed, trailing: '' }
  return {
    core: trimmed.slice(0, match.index),
    trailing: match[0]
  }
}

function stripTrailingPunctuation(url: string): string {
  return splitTrailingPunctuation(url).core
}

/**
 * 裁剪掉纯文本 query/fragment 末尾粘连的非 ASCII 正文与孤立句尾标点（. :），
 * 但保留中间的正常字符（如内部文件名中的中文后紧跟 .png 或 &sig=...）。
 */
function trimQueryOrFragmentSegment(segment: string): string {
  let end = segment.length
  while (end > 0) {
    let changed = false
    while (end > 0 && segment.charCodeAt(end - 1) > 0x7f) {
      end--
      changed = true
    }
    while (end > 0 && (segment[end - 1] === '.' || segment[end - 1] === ':')) {
      end--
      changed = true
    }
    if (!changed) break
  }
  return segment.slice(0, end)
}

/**
 * 从 ? 或 # 开始消费合法的纯文本 query 与 fragment，
 * 遇到英文分隔标点（, ; ! ? #）即止步，并剥离末尾粘连的非 ASCII 正文与孤立句尾标点。
 * 若 ? 或 # 后无有效内容（如句尾问号 old.png? 或 old.png?谢谢），返回原 start（保留该标点给正文）。
 */
function consumeSafeQueryAndHash(span: string, start: number): number {
  let pos = start

  if (pos < span.length && span[pos] === '?') {
    let qEnd = pos + 1
    while (qEnd < span.length && !/[,;!?#]/.test(span[qEnd])) {
      qEnd++
    }
    const rawQuery = span.slice(pos + 1, qEnd)
    const hasFollowingHash = qEnd < span.length && span[qEnd] === '#' && qEnd + 1 < span.length
    const trimmedQuery = hasFollowingHash ? rawQuery : trimQueryOrFragmentSegment(rawQuery)
    if (trimmedQuery.length === 0) {
      return start
    }
    pos = pos + 1 + trimmedQuery.length
    // 若 query 被裁剪过（后面紧跟的是非 ASCII 正文或孤立标点），不再继续向后消费 #
    if (pos < qEnd) {
      return pos
    }
  }

  if (pos < span.length && span[pos] === '#') {
    let hEnd = pos + 1
    while (hEnd < span.length && !/[,;!?#]/.test(span[hEnd])) {
      hEnd++
    }
    const rawHash = span.slice(pos + 1, hEnd)
    const trimmedHash = trimQueryOrFragmentSegment(rawHash)
    if (trimmedHash.length > 0) {
      pos = pos + 1 + trimmedHash.length
    }
  }

  return pos
}

/**
 * 若纯文本 span 内部在分隔标点（, ; ! :）或非 ASCII 字符之后又紧跟了另一个独立 URL，
 * 将 span 截断在该内嵌 URL 起始之前，确保多个逗号/分号拼接的 URL 可被逐一独立处理。
 * 注意：类似 ?redirect=https://... 前面是 '='，不在此截断。
 */
function clipBeforeEmbeddedUrl(span: string): string {
  EMBEDDED_URL_START_RE.lastIndex = 1
  let m: RegExpExecArray | null
  while ((m = EMBEDDED_URL_START_RE.exec(span)) !== null) {
    const idx = m.index
    if (idx <= 0) continue
    const prev = span[idx - 1]
    if (/[,;!:]/.test(prev) || isNonAsciiChar(prev)) {
      return span.slice(0, idx)
    }
  }
  return span
}

function normalizeDecodedPathname(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg)
      } catch {
        return seg
      }
    })
    .join('/')
}

/**
 * 将附件/媒体 URL 规范化为一组可比对身份：
 * - /api/storage/obs/* 代理链接按 obs:<cid>:<key> 规范化（覆盖 /file、/file-preview、/image 及 &download=1 变体）
 * - 外部 https?:// 链接同时记录完整规范化 URL（小写 host、解码路径）与去除临时签名/下载参数后的 origin + pathname（仅针对具体文件路径，不含纯根路径 /）
 */
export function normalizeMediaIdentities(rawUrl: string): string[] {
  const cleaned = stripTrailingPunctuation(rawUrl)
  if (!cleaned) return []
  try {
    const parsed = new URL(cleaned, 'http://local.invalid')
    if (
      parsed.pathname === '/api/storage/obs/file' ||
      parsed.pathname === '/api/storage/obs/file-preview' ||
      parsed.pathname === '/api/storage/obs/image'
    ) {
      const key = (parsed.searchParams.get('key') || '').trim()
      if (key) {
        const cid = (parsed.searchParams.get('cid') || '').trim()
        return [`obs:${cid}:${key.toLowerCase()}`]
      }
    }

    const normalizedPath = normalizeDecodedPathname(parsed.pathname)
    if (parsed.origin === 'http://local.invalid') {
      return [`${normalizedPath}${parsed.search}`]
    }

    const origin = parsed.origin.toLowerCase()
    const identities = new Set<string>()
    identities.add(`${origin}${normalizedPath}${parsed.search}`)

    const isConcretePath = normalizedPath.length > 1 && !normalizedPath.endsWith('/')
    if (isConcretePath) {
      const retainedParams = new URLSearchParams()
      for (const [k, v] of parsed.searchParams.entries()) {
        if (!TEMP_QUERY_PARAM_RE.test(k)) {
          retainedParams.append(k, v)
        }
      }
      const retainedSearch = retainedParams.toString()
      if (retainedSearch) {
        identities.add(`${origin}${normalizedPath}?${retainedSearch}`)
      }
      const lastSegment = normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1)
      if (!retainedSearch || FILE_EXTENSION_SEGMENT_RE.test(lastSegment)) {
        identities.add(`${origin}${normalizedPath}`)
      }
    }

    return [...identities]
  } catch {
    return [cleaned.toLowerCase()]
  }
}

export function normalizeMediaIdentity(rawUrl: string): string {
  return normalizeMediaIdentities(rawUrl)[0] ?? ''
}

function matchesInternalIds(rawUrl: string, internalIds: ReadonlySet<string>): boolean {
  if (internalIds.size === 0) return false
  for (const id of normalizeMediaIdentities(rawUrl)) {
    if (internalIds.has(id)) return true
  }
  return false
}

function isForbiddenUrl(rawUrl: string, internalIds: ReadonlySet<string>): boolean {
  const cleaned = stripTrailingPunctuation(rawUrl)
  if (!cleaned) return false
  if (isInternalAttachmentUrl(cleaned)) return true
  return matchesInternalIds(cleaned, internalIds)
}

/**
 * 剥离 path 末尾粘连的非 ASCII 正文与孤立句尾标点，但绝不把纯非 ASCII 文件名本身剥空
 * （如 /media/内部图.png谢谢 -> /media/内部图.png，而 /media/内部图 保持原样）。
 */
function stripTrailingNonAsciiTextFromPath(pathUrl: string, hostStart: number): string {
  const lastSlash = pathUrl.lastIndexOf('/')
  const segStart = lastSlash >= hostStart ? lastSlash + 1 : hostStart
  let end = pathUrl.length

  while (end > segStart) {
    let nextEnd = end
    while (nextEnd > segStart && isNonAsciiChar(pathUrl[nextEnd - 1])) {
      nextEnd--
    }
    // 只有剥离后当前路径段仍非空时，才视为尾随正文（避免误剥纯非 ASCII 文件名）
    if (nextEnd < end && nextEnd > segStart) {
      end = nextEnd
    } else if (nextEnd < end) {
      break
    }

    // 剥离末尾孤立标点（. : , ; ! ?）
    let punctEnd = end
    while (punctEnd > segStart && /[.,;:!?]/.test(pathUrl[punctEnd - 1])) {
      punctEnd--
    }
    if (punctEnd < end) {
      end = punctEnd
      continue
    }
    break
  }

  return pathUrl.slice(0, end)
}

/**
 * 从代理 URL span（/api/storage/obs/...?...）中按边界精确提取 URL 部分。
 */
function extractPlainProxyUrl(rawSpan: string): string {
  const clipped = clipBeforeEmbeddedUrl(rawSpan)
  const qIdx = clipped.indexOf('?')
  if (qIdx < 0) return stripTrailingPunctuation(clipped)
  const end = consumeSafeQueryAndHash(clipped, qIdx)
  return clipped.slice(0, end)
}

/**
 * 从纯文本 HTTP(S) URL span 中按通用边界提取最合理的 URL（用于从 internalNote 采集裸链接或判定 /internal-notes/ 路径）。
 * - 遇到 ? / # 时按 query/fragment 安全规则消费，不吞入后续标点与中文正文
 * - 遇到 , ; ! 或路径后的 : 时：若其后紧跟非 ASCII 或不含 /（非合法路径继续段），视为 URL 结束边界
 * - 遇到 . 时：若其后不是 [A-Za-z0-9]（如 old.png.谢谢），视为 URL 结束边界；old.png.bak 则继续保留
 */
function extractPlainHttpUrl(rawSpan: string): string {
  const clipped = clipBeforeEmbeddedUrl(rawSpan)
  const schemeIdx = clipped.indexOf('://')
  if (schemeIdx < 0) return stripTrailingPunctuation(clipped)
  const hostStart = schemeIdx + 3

  let pathEnd = clipped.length
  let suffixEnd = clipped.length
  let hitQueryOrHash = false

  for (let i = hostStart + 1; i < clipped.length; i++) {
    const ch = clipped[i]
    if (ch === '?' || ch === '#') {
      pathEnd = i
      suffixEnd = consumeSafeQueryAndHash(clipped, i)
      hitQueryOrHash = true
      break
    }
    if (ch === ',' || ch === ';' || ch === '!') {
      const after = clipped.slice(i + 1)
      if (after.length === 0 || isNonAsciiChar(after[0]) || !after.includes('/')) {
        pathEnd = i
        suffixEnd = i
        break
      }
    }
    if (ch === ':' && clipped.slice(hostStart, i).includes('/')) {
      const after = clipped.slice(i + 1)
      if (after.length === 0 || isNonAsciiChar(after[0]) || !after.includes('/')) {
        pathEnd = i
        suffixEnd = i
        break
      }
    }
    if (ch === '.' && (i + 1 === clipped.length || !/^[A-Za-z0-9]/.test(clipped[i + 1]))) {
      pathEnd = i
      suffixEnd = i
      break
    }
  }

  if (hitQueryOrHash) {
    if (suffixEnd === pathEnd) {
      return stripTrailingNonAsciiTextFromPath(clipped.slice(0, pathEnd), hostStart)
    }
    return clipped.slice(0, suffixEnd)
  }

  return stripTrailingNonAsciiTextFromPath(clipped.slice(0, pathEnd), hostStart)
}

/**
 * 判断紧跟在 ASCII 字符之后的非 ASCII 片段是否属于独立更长 URL 路径/文件名，而非粘连中文正文：
 * 扫描至首个硬分隔符或中英文句子/列表标点（或 ? / #）之间的连续片段 tail 及紧后字符 afterTail：
 * - 若 tail 含 '/'（如 old.png公开版/说明.pdf），属于更长目录名；
 * - 若 tail 含任意 ASCII 路径/文件名/扩展名字符 [A-Za-z0-9._~%-]（如 old.png公开版.pdf、old.png中文-v2.png）；
 * - 若 afterTail 为 '#'，或为 '?' 且后接有效 query 内容（如 old.png公开版?v=1、old.png公开版#p1）。
 * 满足任一条件即判定为独立不同 URL（禁止切分）；仅当 tail 为纯非 ASCII 正文且不接有效 ?/# 时允许切分。
 */
function hasIndependentNonAsciiPathTail(clipped: string, start: number): boolean {
  let end = start
  while (end < clipped.length && !TAIL_STOP_RE.test(clipped[end])) {
    end++
  }
  const tail = clipped.slice(start, end)
  if (tail.includes('/') || ASCII_URL_TAIL_CHAR_RE.test(tail)) {
    return true
  }
  const afterTail = clipped[end]
  if (afterTail === '#') {
    return true
  }
  if (afterTail === '?' && end + 1 < clipped.length && !TAIL_STOP_RE.test(clipped[end + 1])) {
    return true
  }
  return false
}

/**
 * 边界感知的内部附件纯文本 HTTP(S) URL 匹配器：
 * 1. 仅在合法 URL 结束边界切分（绝不在 [A-Za-z0-9_-/] 或 .<alnum> 前切分，严防误伤 old.png2 / old.png.bak / old.png-v2.png / old.png/sub.png）
 * 2. 精确匹配 internalIds 时支持所有紧跟中英文标点、查询参数/片段、无空格中文正文以及非 ASCII 文件名
 * 3. 若未命中 internalIds，再按通用边界检查是否命中 /internal-notes/ 受限路径
 * 4. 命中时仅返回需要剔除的精确 URL 长度，不吞掉后续任何标点与正文；未命中返回 null（原样保留）
 */
function matchForbiddenHttpSpan(rawSpan: string, internalIds: ReadonlySet<string>): string | null {
  const clipped = clipBeforeEmbeddedUrl(rawSpan)
  const schemeIdx = clipped.indexOf('://')
  if (schemeIdx < 0) return null
  const hostStart = schemeIdx + 3

  if (internalIds.size > 0) {
    const candidates: Array<{ fullEnd: number }> = []

    for (let i = hostStart + 1; i <= clipped.length; i++) {
      if (i === clipped.length) {
        candidates.push({ fullEnd: i })
        break
      }
      const ch = clipped[i]
      if (ch === '?' || ch === '#') {
        const fullEnd = consumeSafeQueryAndHash(clipped, i)
        candidates.push({ fullEnd })
        break
      }
      if (ch === ',' || ch === ';' || ch === '!') {
        candidates.push({ fullEnd: i })
        continue
      }
      if (ch === ':' && clipped.slice(hostStart, i).includes('/')) {
        candidates.push({ fullEnd: i })
        continue
      }
      if (ch === '.' && (i + 1 === clipped.length || !/^[A-Za-z0-9]/.test(clipped[i + 1]))) {
        candidates.push({ fullEnd: i })
        continue
      }
      if (
        isNonAsciiChar(ch) &&
        isAsciiChar(clipped[i - 1]) &&
        clipped[i - 1] !== '/' &&
        !hasIndependentNonAsciiPathTail(clipped, i)
      ) {
        candidates.push({ fullEnd: i })
      }
    }

    // 最长有效候选优先（兼容合法路径本身含逗号如 /a,b/secret.png,谢谢，同时跳过末尾带孤立标点的候选，绝不吃掉后续标点）
    for (let idx = candidates.length - 1; idx >= 0; idx--) {
      const candidate = clipped.slice(0, candidates[idx].fullEnd)
      if (!candidate || TRAILING_PUNCT_RE.test(candidate)) continue
      if (matchesInternalIds(candidate, internalIds)) {
        return candidate
      }
    }
  }

  // 兜底检查：路径包含 /internal-notes/ 的外部直链
  const plainUrl = extractPlainHttpUrl(clipped)
  if (plainUrl && isInternalAttachmentUrl(plainUrl)) {
    return plainUrl
  }

  return null
}

function matchForbiddenProxySpan(rawSpan: string, internalIds: ReadonlySet<string>): string | null {
  const candidate = extractPlainProxyUrl(rawSpan)
  if (!candidate) return null
  return isForbiddenUrl(candidate, internalIds) ? candidate : null
}

interface ParsedMarkdownTitle {
  open: '"' | "'" | '('
  close: '"' | "'" | ')'
  content: string
  wsAfterTitle: string
}

interface ParsedMarkdownLink {
  raw: string
  end: number
  isImage: boolean
  label: string
  dest: string
  destRaw: string
  wsBeforeDest: string
  wsAfterDest: string
  title: ParsedMarkdownTitle | null
}

function unescapeMarkdownTitle(raw: string): string {
  return raw.replace(/\\([\\"'()])/g, '$1')
}

function escapeMarkdownTitle(text: string, open: '"' | "'" | '('): string {
  const escapedBackslashes = text.replace(/\\/g, '\\\\')
  if (open === '"') return escapedBackslashes.replace(/"/g, '\\"')
  if (open === "'") return escapedBackslashes.replace(/'/g, "\\'")
  return escapedBackslashes.replace(/([()])/g, '\\$1')
}

function isBlankLineAfterNewline(text: string, newlineIdx: number): boolean {
  let next = newlineIdx + 1
  while (next < text.length && (text[next] === ' ' || text[next] === '\t' || text[next] === '\r')) {
    next++
  }
  return next < text.length && text[next] === '\n'
}

/**
 * 字符级 Markdown 链接/图片解析器，完整支持：
 * - [label](dest)、![alt](dest)
 * - 双引号/单引号/括号 title（含转义引号 \" / \' / \( / \)）
 * - 尖括号目的地 [label](<dest> "title") 与裸目的地内配对括号
 * - 嵌套方括号（如 [![alt](imgDest)](linkDest)）
 */
function parseMarkdownLinkOrImageAt(text: string, start: number): ParsedMarkdownLink | null {
  const isImage = text[start] === '!'
  const labelOpen = isImage ? start + 1 : start
  if (text[labelOpen] !== '[') return null

  let pos = labelOpen + 1
  let bracketDepth = 1
  while (pos < text.length && bracketDepth > 0) {
    const ch = text[pos]
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 2
      continue
    }
    if (ch === '\n' && isBlankLineAfterNewline(text, pos)) {
      return null
    }
    if (ch === '[') {
      bracketDepth++
    } else if (ch === ']') {
      bracketDepth--
      if (bracketDepth === 0) break
    }
    pos++
  }
  if (bracketDepth !== 0) return null

  const labelClose = pos
  const label = text.slice(labelOpen + 1, labelClose)
  const parenOpen = labelClose + 1
  if (text[parenOpen] !== '(') return null

  pos = parenOpen + 1
  const wsBeforeStart = pos
  let newlineCount = 0
  while (pos < text.length && /[ \t\r\n]/.test(text[pos])) {
    if (text[pos] === '\n') {
      newlineCount++
      if (newlineCount > 1) return null
    }
    pos++
  }
  const wsBeforeDest = text.slice(wsBeforeStart, pos)
  if (pos >= text.length) return null

  let dest = ''
  let destRaw = ''
  if (text[pos] === '<') {
    const destStart = pos
    pos++
    let closed = false
    while (pos < text.length) {
      const ch = text[pos]
      if (ch === '\r' || ch === '\n' || ch === '<') return null
      if (ch === '\\' && pos + 1 < text.length) {
        pos += 2
        continue
      }
      if (ch === '>') {
        pos++
        closed = true
        break
      }
      pos++
    }
    if (!closed) return null
    destRaw = text.slice(destStart, pos)
    dest = destRaw.slice(1, -1).trim()
  } else {
    const destStart = pos
    let parenDepth = 0
    while (pos < text.length) {
      const ch = text[pos]
      if (/[ \t\r\n]/.test(ch)) break
      if (ch === '\\' && pos + 1 < text.length) {
        pos += 2
        continue
      }
      if (ch === '(') {
        parenDepth++
        pos++
        continue
      }
      if (ch === ')') {
        if (parenDepth === 0) break
        parenDepth--
        pos++
        continue
      }
      pos++
    }
    if (parenDepth !== 0) return null
    destRaw = text.slice(destStart, pos)
    dest = destRaw
  }
  if (!dest) return null

  const wsAfterStart = pos
  newlineCount = 0
  while (pos < text.length && /[ \t\r\n]/.test(text[pos])) {
    if (text[pos] === '\n') {
      newlineCount++
      if (newlineCount > 1) return null
    }
    pos++
  }
  const wsAfterDest = text.slice(wsAfterStart, pos)
  if (pos >= text.length) return null

  if (text[pos] === ')') {
    const end = pos + 1
    return {
      raw: text.slice(start, end),
      end,
      isImage,
      label,
      dest,
      destRaw,
      wsBeforeDest,
      wsAfterDest,
      title: null
    }
  }

  if (wsAfterDest.length === 0) return null
  const quoteChar = text[pos]
  if (quoteChar !== '"' && quoteChar !== "'" && quoteChar !== '(') return null

  const titleOpen = quoteChar
  const titleClose: '"' | "'" | ')' = titleOpen === '(' ? ')' : titleOpen
  const titleContentStart = pos + 1
  pos++
  let titleParenDepth = titleOpen === '(' ? 1 : 0
  let titleClosed = false
  while (pos < text.length) {
    const ch = text[pos]
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 2
      continue
    }
    if (ch === '\n' && isBlankLineAfterNewline(text, pos)) {
      return null
    }
    if (titleOpen === '(') {
      if (ch === '(') {
        titleParenDepth++
      } else if (ch === ')') {
        titleParenDepth--
        if (titleParenDepth === 0) {
          titleClosed = true
          break
        }
      }
    } else if (ch === titleClose) {
      titleClosed = true
      break
    }
    pos++
  }
  if (!titleClosed) return null
  const titleContent = text.slice(titleContentStart, pos)
  pos++ // skip titleClose

  const wsAfterTitleStart = pos
  newlineCount = 0
  while (pos < text.length && /[ \t\r\n]/.test(text[pos])) {
    if (text[pos] === '\n') {
      newlineCount++
      if (newlineCount > 1) return null
    }
    pos++
  }
  const wsAfterTitle = text.slice(wsAfterTitleStart, pos)
  if (text[pos] !== ')') return null

  const end = pos + 1
  return {
    raw: text.slice(start, end),
    end,
    isImage,
    label,
    dest,
    destRaw,
    wsBeforeDest,
    wsAfterDest,
    title: {
      open: titleOpen,
      close: titleClose,
      content: titleContent,
      wsAfterTitle
    }
  }
}

function collectMediaUrlsFromText(text: string, push: (url: string) => void): void {
  let cursor = 0
  while (cursor < text.length) {
    NEXT_TOKEN_START_RE.lastIndex = cursor
    const m = NEXT_TOKEN_START_RE.exec(text)
    if (!m) break
    const matchStart = m.index
    if (m[1]) {
      const md = parseMarkdownLinkOrImageAt(text, matchStart)
      if (md) {
        if (md.dest && MEDIA_DEST_PREFIX_RE.test(md.dest)) {
          push(md.dest)
        }
        if (md.label) {
          collectMediaUrlsFromText(md.label, push)
        }
        if (md.title?.content) {
          collectMediaUrlsFromText(unescapeMarkdownTitle(md.title.content), push)
        }
        cursor = md.end
      } else {
        cursor = matchStart + m[1].length
      }
    } else if (m[2]) {
      const clipped = clipBeforeEmbeddedUrl(m[2])
      const url = extractPlainProxyUrl(clipped)
      if (url) push(url)
      cursor = matchStart + Math.max(url.length, clipped.length, 1)
    } else if (m[3]) {
      const clipped = clipBeforeEmbeddedUrl(m[3])
      const url = extractPlainHttpUrl(clipped)
      if (url) push(url)
      cursor = matchStart + Math.max(url.length, clipped.length, 1)
    } else {
      cursor = matchStart + 1
    }
  }
}

export function extractAllMediaUrls(raw: string | null | undefined): string[] {
  if (!raw) return []
  const urls: string[] = []
  const seen = new Set<string>()
  const push = (url: string) => {
    const cleaned = stripTrailingPunctuation(url)
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    urls.push(cleaned)
  }

  const parsed = parseRichContent(raw)
  for (const img of parsed.images) push(img.url)
  for (const att of parsed.attachments) push(att.url)

  collectMediaUrlsFromText(raw, push)

  return urls
}

function buildInternalIdentitySet(internalNoteSources: ReadonlyArray<string | null | undefined>): Set<string> {
  const set = new Set<string>()
  for (const source of internalNoteSources) {
    if (!source) continue
    for (const url of extractAllMediaUrls(source)) {
      for (const id of normalizeMediaIdentities(url)) {
        if (id) set.add(id)
      }
    }
  }
  return set
}

/**
 * 统一文本扫描器：单趟识别 Markdown 链接/图片（完整覆盖目的地、显示文字/alt、可选 title 与嵌套结构）、
 * OBS 代理链接与纯文本 HTTP(S) URL，精确找出被禁止的内部链接（用于拦截校验与公开脱敏共用一套边界判定）。
 */
function scanTextWithForbiddenFilter(
  text: string,
  internalIds: ReadonlySet<string>
): { leaked: string[]; sanitizedText: string } {
  const leaked: string[] = []
  const leakedSeen = new Set<string>()
  const recordLeak = (url: string) => {
    if (!url || leakedSeen.has(url)) return
    leakedSeen.add(url)
    leaked.push(url)
  }

  const out: string[] = []
  let cursor = 0

  while (cursor < text.length) {
    NEXT_TOKEN_START_RE.lastIndex = cursor
    const m = NEXT_TOKEN_START_RE.exec(text)
    if (!m) {
      out.push(text.slice(cursor))
      break
    }

    const matchStart = m.index
    if (matchStart > cursor) {
      out.push(text.slice(cursor, matchStart))
    }

    if (m[1]) {
      const md = parseMarkdownLinkOrImageAt(text, matchStart)
      if (!md) {
        out.push(m[1])
        cursor = matchStart + m[1].length
        continue
      }

      if (isForbiddenUrl(md.dest, internalIds)) {
        recordLeak(stripTrailingPunctuation(md.dest))
        if (md.label) {
          const labelScan = scanTextWithForbiddenFilter(md.label, internalIds)
          for (const url of labelScan.leaked) recordLeak(url)
        }
        if (md.title?.content) {
          const titleScan = scanTextWithForbiddenFilter(unescapeMarkdownTitle(md.title.content), internalIds)
          for (const url of titleScan.leaked) recordLeak(url)
        }
        cursor = md.end
        continue
      }

      // 目的地合法：继续递归扫描 label/alt 与可选 title，防止在文案/替代文字/标题中泄露内部链接
      const labelScan = md.label
        ? scanTextWithForbiddenFilter(md.label, internalIds)
        : { leaked: [], sanitizedText: '' }
      for (const url of labelScan.leaked) recordLeak(url)

      const titleScan = md.title
        ? scanTextWithForbiddenFilter(unescapeMarkdownTitle(md.title.content), internalIds)
        : null
      if (titleScan) {
        for (const url of titleScan.leaked) recordLeak(url)
      }

      const labelChanged = labelScan.leaked.length > 0
      const titleChanged = Boolean(titleScan && titleScan.leaked.length > 0)

      if (!labelChanged && !titleChanged) {
        out.push(md.raw)
      } else {
        const prefix = md.isImage ? '!' : ''
        const nextLabel = labelChanged
          ? labelScan.sanitizedText || (md.isImage ? '' : '查看链接')
          : md.label

        let titlePart = ''
        if (md.title) {
          if (!titleChanged) {
            titlePart = `${md.wsAfterDest}${md.title.open}${md.title.content}${md.title.close}${md.title.wsAfterTitle}`
          } else {
            const cleanTitle = titleScan!.sanitizedText.trim()
            if (cleanTitle) {
              const escapedTitle = escapeMarkdownTitle(cleanTitle, md.title.open)
              const sep = md.wsAfterDest || ' '
              titlePart = `${sep}${md.title.open}${escapedTitle}${md.title.close}${md.title.wsAfterTitle}`
            }
          }
        } else if (md.wsAfterDest) {
          titlePart = md.wsAfterDest
        }

        out.push(`${prefix}[${nextLabel}](${md.wsBeforeDest}${md.destRaw}${titlePart})`)
      }

      cursor = md.end
      continue
    }

    if (m[2]) {
      // OBS 代理 URL
      const rawSpan = m[2]
      const clipped = clipBeforeEmbeddedUrl(rawSpan)
      const matchedForbidden = matchForbiddenProxySpan(clipped, internalIds)
      if (matchedForbidden) {
        recordLeak(matchedForbidden)
        cursor = matchStart + matchedForbidden.length
      } else {
        out.push(clipped)
        cursor = matchStart + clipped.length
      }
      continue
    }

    if (m[3]) {
      // 纯文本 HTTP(S) URL
      const rawSpan = m[3]
      const clipped = clipBeforeEmbeddedUrl(rawSpan)
      const matchedForbidden = matchForbiddenHttpSpan(clipped, internalIds)
      if (matchedForbidden) {
        recordLeak(matchedForbidden)
        cursor = matchStart + matchedForbidden.length
      } else {
        out.push(clipped)
        cursor = matchStart + clipped.length
      }
      continue
    }

    out.push(text[matchStart])
    cursor = matchStart + 1
  }

  const sanitizedText = out
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([，。；：！？.,;:!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { leaked, sanitizedText }
}

/**
 * 检查对外答复中是否混入了内部备注附件或内部受限路径（/internal-notes/）链接
 * （覆盖 Markdown 图片/链接的目的地、显示文字/alt、标题，以及纯文本代理路径/裸外部 URL，支持中英文标点与无空格正文边界）。
 */
export function findLeakedInternalAttachments(
  customerReply: string | null | undefined,
  internalNoteSources: ReadonlyArray<string | null | undefined>
): string[] {
  if (!customerReply) return []
  const internalIds = buildInternalIdentitySet(internalNoteSources)
  const leaked: string[] = []
  const seen = new Set<string>()
  const push = (url: string) => {
    const cleaned = stripTrailingPunctuation(url)
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    leaked.push(cleaned)
  }

  const parsed = parseRichContent(customerReply)
  for (const img of parsed.images) {
    if (isForbiddenUrl(img.url, internalIds)) push(img.url)
    const { leaked: altLeaked } = scanTextWithForbiddenFilter(img.alt, internalIds)
    for (const url of altLeaked) push(url)
  }
  for (const att of parsed.attachments) {
    if (isForbiddenUrl(att.url, internalIds)) push(att.url)
    const { leaked: nameLeaked } = scanTextWithForbiddenFilter(att.name, internalIds)
    for (const url of nameLeaked) push(url)
  }

  const { leaked: textLeaked } = scanTextWithForbiddenFilter(parsed.text, internalIds)
  for (const url of textLeaked) {
    push(url)
  }

  return leaked
}

/**
 * 公开接口与客户导出兜底脱敏：从 customerReply 中剔除任何内部受限附件或与 internalNote 共用的附件/外链
 * （含 Markdown 图片/链接的目的地、显示文字/alt、标题与纯文本 URL），同时完整保留周围正常答复文字、句子标点及合法的对外图片与附件。
 */
export function sanitizePublicCustomerReply(
  customerReply: string | null | undefined,
  internalNote: string | null | undefined
): string | null {
  if (!customerReply) return customerReply ?? null
  const internalIds = buildInternalIdentitySet([internalNote])

  const parsed = parseRichContent(customerReply)
  const safeImages = parsed.images
    .filter((img) => !isForbiddenUrl(img.url, internalIds))
    .map((img) => {
      const { leaked, sanitizedText } = scanTextWithForbiddenFilter(img.alt, internalIds)
      if (leaked.length === 0) return img
      return { ...img, alt: sanitizedText }
    })
  const safeAttachments = parsed.attachments
    .filter((att) => !isForbiddenUrl(att.url, internalIds))
    .map((att) => {
      const { leaked, sanitizedText } = scanTextWithForbiddenFilter(att.name, internalIds)
      if (leaked.length === 0) return att
      return { ...att, name: sanitizedText || '附件' }
    })

  const { sanitizedText } = scanTextWithForbiddenFilter(parsed.text, internalIds)
  const composed = composeRichContent(sanitizedText, safeImages, safeAttachments)
  return composed || null
}
