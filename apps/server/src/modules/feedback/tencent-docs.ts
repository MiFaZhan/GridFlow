import crypto from 'node:crypto'
import type {
  TencentDocsAuthPollDTO,
  TencentDocsAuthStartDTO,
  TencentDocsAuthStatusDTO
} from '@proj-manager/shared'
import { decryptSecret, encryptSecret, maskToken } from '../../lib/crypto.js'
import { prisma } from '../../lib/prisma.js'
import type { RawSheetTable } from './excel.js'

const TENCENT_DOCS_MCP_URL = 'https://docs.qq.com/openapi/mcp'
const TENCENT_DOCS_OAUTH_BASE = 'https://docs.qq.com/scenario/open-claw.html'
const TENCENT_DOCS_TOKEN_POLL_URL = 'https://docs.qq.com/oauth/v2/mcp/token/get'

const SETTING_KEYS = {
  TOKEN_ENC: 'tencent_docs_mcp_token_enc',
  TOKEN_MASK: 'tencent_docs_mcp_token_mask',
  BOUND_AT: 'tencent_docs_mcp_bound_at',
  BOUND_BY: 'tencent_docs_mcp_bound_by'
} as const

const OAUTH_CODE_TTL_MS = 10 * 60 * 1000
const pendingOAuthCodes = new Map<string, number>()

export class TencentDocsError extends Error {
  statusCode: number
  code: string

  constructor(statusCode: number, message: string, code = 'TENCENT_DOCS_API_ERROR') {
    super(message)
    this.name = 'TencentDocsError'
    this.statusCode = statusCode
    this.code = code
  }
}

export interface ParsedTencentDocLink {
  inputUrl: string
  canonicalUrl: string
  urlKind: 'sheet' | 'smartsheet' | 'aio' | 'doc' | 'other'
  fileId: string
  hintTitle: string
}

/**
 * 从单条链接或微信/钉钉转发的多行文本中提取所有去重后的腾讯文档链接。
 * 支持示例：
 *   【腾讯文档】某客户需求问题跟踪矩阵
 *   https://docs.qq.com/sheet/Dxxxxxxxxxxxx?tab=BB08J2
 */
export function extractTencentDocLinks(rawInput: string, maxLinks = 20): ParsedTencentDocLink[] {
  const results: ParsedTencentDocLink[] = []
  const seenFileIds = new Set<string>()
  const lines = rawInput.split(/\r?\n/)
  const urlRegex = /https?:\/\/docs\.qq\.com\/(sheet|smartsheet|aio|doc|form|slide)\/([A-Za-z0-9_-]{8,64})([^\s)）\]】"'<>]*)/gi

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] || ''
    urlRegex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = urlRegex.exec(line)) !== null) {
      const rawKind = (match[1] || '').toLowerCase()
      const fileId = match[2] || ''
      const suffix = match[3] || ''
      if (!fileId || seenFileIds.has(fileId)) continue
      seenFileIds.add(fileId)

      const urlKind: ParsedTencentDocLink['urlKind'] =
        rawKind === 'sheet' || rawKind === 'smartsheet' || rawKind === 'aio' || rawKind === 'doc'
          ? rawKind
          : 'other'
      const inputUrl = `https://docs.qq.com/${rawKind}/${fileId}${suffix}`
      const canonicalUrl = `https://docs.qq.com/${rawKind}/${fileId}`

      // Try to extract an optional hint title from current line prefix or previous line
      let hintTitle = ''
      const beforeInLine = line.slice(0, match.index).trim()
      const candidateLine = beforeInLine || (i > 0 ? (lines[i - 1] || '').trim() : '')
      if (candidateLine && !/^https?:\/\//i.test(candidateLine)) {
        hintTitle = candidateLine
          .replace(/^【腾讯文档】\s*/, '')
          .replace(/^[0-9]+[.)、\s]+/, '')
          .replace(/[:：\s-]+$/, '')
          .trim()
      }

      results.push({
        inputUrl,
        canonicalUrl,
        urlKind,
        fileId,
        hintTitle
      })

      if (results.length >= maxLinks) return results
    }
  }

  return results
}

export function extractTencentDocFileId(url: string | null | undefined): string | null {
  if (!url) return null
  const links = extractTencentDocLinks(url, 1)
  return links[0]?.fileId ?? null
}

// ==================== Token Storage & OAuth ====================

export async function getTencentDocsAuthStatus(): Promise<TencentDocsAuthStatusDTO> {
  const rows = await prisma.systemSetting.findMany({
    where: {
      key: {
        in: [SETTING_KEYS.TOKEN_ENC, SETTING_KEYS.TOKEN_MASK, SETTING_KEYS.BOUND_AT, SETTING_KEYS.BOUND_BY]
      }
    }
  })
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const enc = map.get(SETTING_KEYS.TOKEN_ENC)
  if (enc) {
    return {
      configured: true,
      source: 'db',
      tokenMask: map.get(SETTING_KEYS.TOKEN_MASK) || '****',
      boundAt: map.get(SETTING_KEYS.BOUND_AT) || null,
      boundBy: map.get(SETTING_KEYS.BOUND_BY) || null
    }
  }

  const envToken = (process.env.TENCENT_DOCS_TOKEN || '').trim()
  if (envToken) {
    return {
      configured: true,
      source: 'env',
      tokenMask: maskToken(envToken),
      boundAt: null,
      boundBy: '环境变量'
    }
  }

  return {
    configured: false,
    source: 'none',
    tokenMask: null,
    boundAt: null,
    boundBy: null
  }
}

export async function resolveTencentDocsToken(): Promise<string> {
  const row = await prisma.systemSetting.findUnique({ where: { key: SETTING_KEYS.TOKEN_ENC } })
  if (row?.value) {
    try {
      const plain = decryptSecret(row.value).trim()
      if (plain) return plain
    } catch {
      throw new TencentDocsError(
        422,
        '已保存的腾讯文档授权凭证解密失败（可能系统密钥已变更），请重新授权腾讯文档',
        'TENCENT_DOCS_AUTH_EXPIRED'
      )
    }
  }

  const envToken = (process.env.TENCENT_DOCS_TOKEN || '').trim()
  if (envToken) return envToken

  throw new TencentDocsError(
    422,
    '尚未授权腾讯文档访问权限，请先点击「一键授权腾讯文档」完成微信/QQ扫码授权',
    'TENCENT_DOCS_NOT_CONFIGURED'
  )
}

export async function saveTencentDocsToken(plainToken: string, boundBy: string): Promise<TencentDocsAuthStatusDTO> {
  const token = plainToken.trim()
  const nowIso = new Date().toISOString()
  const masked = maskToken(token)
  const enc = encryptSecret(token)

  await prisma.$transaction([
    prisma.systemSetting.upsert({
      where: { key: SETTING_KEYS.TOKEN_ENC },
      create: { key: SETTING_KEYS.TOKEN_ENC, value: enc },
      update: { value: enc }
    }),
    prisma.systemSetting.upsert({
      where: { key: SETTING_KEYS.TOKEN_MASK },
      create: { key: SETTING_KEYS.TOKEN_MASK, value: masked },
      update: { value: masked }
    }),
    prisma.systemSetting.upsert({
      where: { key: SETTING_KEYS.BOUND_AT },
      create: { key: SETTING_KEYS.BOUND_AT, value: nowIso },
      update: { value: nowIso }
    }),
    prisma.systemSetting.upsert({
      where: { key: SETTING_KEYS.BOUND_BY },
      create: { key: SETTING_KEYS.BOUND_BY, value: boundBy },
      update: { value: boundBy }
    })
  ])

  return {
    configured: true,
    source: 'db',
    tokenMask: masked,
    boundAt: nowIso,
    boundBy
  }
}

export async function clearTencentDocsToken(): Promise<void> {
  await prisma.systemSetting.deleteMany({
    where: {
      key: {
        in: [SETTING_KEYS.TOKEN_ENC, SETTING_KEYS.TOKEN_MASK, SETTING_KEYS.BOUND_AT, SETTING_KEYS.BOUND_BY]
      }
    }
  })
}

function prunePendingCodes() {
  const now = Date.now()
  for (const [code, expiresAt] of pendingOAuthCodes.entries()) {
    if (expiresAt <= now) pendingOAuthCodes.delete(code)
  }
}

export function startTencentDocsOAuth(): TencentDocsAuthStartDTO {
  prunePendingCodes()
  const code = crypto.randomBytes(8).toString('hex')
  pendingOAuthCodes.set(code, Date.now() + OAUTH_CODE_TTL_MS)
  const authUrl = `${TENCENT_DOCS_OAUTH_BASE}?nlc=1&authType=1&code=${code}&mcp_source=desktop`
  return {
    code,
    authUrl,
    expiresInSeconds: 300
  }
}

export async function pollTencentDocsOAuth(code: string, boundBy: string): Promise<TencentDocsAuthPollDTO> {
  prunePendingCodes()
  if (!/^[a-f0-9]{16}$/i.test(code) || !pendingOAuthCodes.has(code)) {
    return {
      status: 'expired',
      message: '授权会话已过期，请重新点击「一键授权腾讯文档」生成新链接'
    }
  }

  let res: Response
  try {
    res = await fetch(`${TENCENT_DOCS_TOKEN_POLL_URL}?code=${encodeURIComponent(code)}`, {
      method: 'GET',
      signal: AbortSignal.timeout(15000)
    })
  } catch {
    return { status: 'error', message: '连接腾讯文档授权服务超时，请稍后重试' }
  }

  if (!res.ok) {
    return { status: 'error', message: `腾讯文档授权查询失败 (HTTP ${res.status})` }
  }

  let payload: Record<string, unknown> = {}
  try {
    payload = (await res.json()) as Record<string, unknown>
  } catch {
    return { status: 'error', message: '腾讯文档授权响应格式异常' }
  }

  const data = (payload.data && typeof payload.data === 'object'
    ? (payload.data as Record<string, unknown>)
    : {}) as Record<string, unknown>
  const token = typeof data.token === 'string' ? data.token.trim() : ''

  if (token) {
    pendingOAuthCodes.delete(code)
    const authStatus = await saveTencentDocsToken(token, boundBy)
    return { status: 'ready', authStatus }
  }

  const ret = Number(payload.ret)
  if (ret === 11510) {
    return { status: 'pending', message: '等待在腾讯文档页面完成扫码确认...' }
  }
  if (data.expired === true) {
    pendingOAuthCodes.delete(code)
    return { status: 'expired', message: '授权链接已过期，请重新发起授权' }
  }
  if (ret === 400006) {
    pendingOAuthCodes.delete(code)
    return { status: 'expired', message: '授权凭证无效，请重新发起授权' }
  }
  if (ret === 400007) {
    return { status: 'error', message: '当前腾讯文档账号权限受限（可能需要开通 VIP）' }
  }

  return { status: 'pending', message: '等待完成授权确认...' }
}

export async function verifyTencentDocsToken(token: string): Promise<void> {
  const trimmed = token.trim()
  if (trimmed.length < 12) {
    throw new TencentDocsError(400, '腾讯文档 Token 长度不足，请检查是否完整复制', 'TENCENT_DOCS_TOKEN_INVALID')
  }

  let res: Response
  try {
    res = await fetch(TENCENT_DOCS_MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: trimmed
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'proj-manager', version: '1.0.0' }
        }
      }),
      signal: AbortSignal.timeout(15000)
    })
  } catch {
    throw new TencentDocsError(502, '无法连接腾讯文档开放接口，请检查服务器外网连通性', 'TENCENT_DOCS_NETWORK_ERROR')
  }

  if (res.status === 401 || res.status === 403) {
    throw new TencentDocsError(422, '腾讯文档 Token 无效或已过期，请重新获取或一键扫码授权', 'TENCENT_DOCS_AUTH_EXPIRED')
  }
  if (!res.ok) {
    throw new TencentDocsError(502, `腾讯文档接口校验失败 (HTTP ${res.status})`, 'TENCENT_DOCS_API_ERROR')
  }
}

// ==================== MCP JSON-RPC Client ====================

function parseMcpJsonOrSse(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim()
  if (!trimmed) return {}
  try {
    return JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    // Fallback for SSE format: "data: {...}"
    const lines = trimmed.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim() || ''
      if (line.startsWith('data:')) {
        const jsonStr = line.slice(5).trim()
        if (jsonStr && jsonStr !== '[DONE]') {
          try {
            return JSON.parse(jsonStr) as Record<string, unknown>
          } catch {
            // keep trying
          }
        }
      }
    }
    return {}
  }
}

async function callTencentDocsMcpTool<T = Record<string, unknown>>(
  token: string,
  toolName: string,
  args: Record<string, unknown>,
  timeoutMs = 25000
): Promise<T> {
  let res: Response
  try {
    res = await fetch(TENCENT_DOCS_MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: token
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args
        }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch {
    throw new TencentDocsError(502, '请求腾讯文档接口超时，请稍后重试', 'TENCENT_DOCS_NETWORK_ERROR')
  }

  const rawText = await res.text()
  if (res.status === 401) {
    throw new TencentDocsError(
      422,
      '腾讯文档授权 Token 已失效或过期，请重新扫码授权后再导入',
      'TENCENT_DOCS_AUTH_EXPIRED'
    )
  }

  const envelope = parseMcpJsonOrSse(rawText)
  if (!res.ok) {
    const desc =
      typeof envelope.error_description === 'string'
        ? envelope.error_description
        : typeof envelope.message === 'string'
          ? envelope.message
          : `HTTP ${res.status}`
    throw new TencentDocsError(502, `腾讯文档接口调用失败：${desc}`, 'TENCENT_DOCS_API_ERROR')
  }

  if (envelope.error && typeof envelope.error === 'object') {
    const errObj = envelope.error as { code?: number; message?: string }
    const msg = errObj.message || '腾讯文档接口返回错误'
    if (errObj.code === 400006 || /token|auth/i.test(msg)) {
      throw new TencentDocsError(422, '腾讯文档授权已过期，请重新扫码授权', 'TENCENT_DOCS_AUTH_EXPIRED')
    }
    if (errObj.code === 400007) {
      throw new TencentDocsError(422, '当前腾讯文档账号权限不足（需要 VIP 权限）', 'TENCENT_DOCS_VIP_REQUIRED')
    }
    throw new TencentDocsError(422, `腾讯文档返回错误：${msg}`, 'TENCENT_DOCS_API_ERROR')
  }

  const result = (envelope.result && typeof envelope.result === 'object'
    ? (envelope.result as Record<string, unknown>)
    : {}) as Record<string, unknown>

  let parsed: Record<string, unknown> = {}
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    parsed = result.structuredContent as Record<string, unknown>
  } else if (Array.isArray(result.content)) {
    const textPart = result.content.find(
      (c): c is { type?: string; text?: string } =>
        Boolean(c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string')
    )
    if (textPart?.text) {
      try {
        parsed = JSON.parse(textPart.text) as Record<string, unknown>
      } catch {
        if (result.isError) {
          throw new TencentDocsError(422, textPart.text.slice(0, 200), 'TENCENT_DOCS_API_ERROR')
        }
        parsed = { text: textPart.text }
      }
    }
  }

  const bizErr = typeof parsed.error === 'string' ? parsed.error.trim() : ''
  if (bizErr) {
    if (/400006|invalid.?token|unauthorized/i.test(bizErr)) {
      throw new TencentDocsError(422, '腾讯文档授权已失效，请重新授权', 'TENCENT_DOCS_AUTH_EXPIRED')
    }
    if (/400007|vip/i.test(bizErr)) {
      throw new TencentDocsError(422, '当前腾讯文档账号权限不足（需要 VIP 权限）', 'TENCENT_DOCS_VIP_REQUIRED')
    }
    if (/permission|privilege|denied|无权|权限|not.?found|不存在/i.test(bizErr)) {
      throw new TencentDocsError(
        422,
        `无权读取该腾讯文档（请确认已授权账号拥有查看权限，或开启“获得链接的人可查看”）：${bizErr}`,
        'TENCENT_DOCS_ACCESS_DENIED'
      )
    }
    throw new TencentDocsError(422, `读取腾讯文档失败：${bizErr}`, 'TENCENT_DOCS_API_ERROR')
  }

  if (result.isError) {
    const errMsg =
      typeof parsed.message === 'string'
        ? parsed.message
        : typeof parsed.text === 'string'
          ? parsed.text
          : '读取腾讯文档失败'
    if (/permission|privilege|denied|无权|权限|not.?found|不存在/i.test(errMsg)) {
      throw new TencentDocsError(
        422,
        `无权读取该腾讯文档（请确认已授权账号有访问权限）：${errMsg}`,
        'TENCENT_DOCS_ACCESS_DENIED'
      )
    }
    throw new TencentDocsError(422, errMsg, 'TENCENT_DOCS_API_ERROR')
  }

  return parsed as T
}

// ==================== Sheet & SmartSheet Readers ====================

interface McpFileInfo {
  title?: string
  type?: string
  url?: string
  owner_name?: string
}

interface McpSheetMeta {
  sheet_id: string
  sheet_name: string
  sheet_type?: string
  hidden?: boolean
  row_count?: number
  col_count?: number
}

interface McpCellItem {
  row: number
  col: number
  value_type?: string
  string_value?: string
  number_value?: number
  bool_value?: boolean
  formula?: string
  rich_string?: Array<{ text?: string; string_value?: string }>
}

function colLettersToZeroIndex(letters: string): number {
  let idx = 0
  const upper = letters.toUpperCase()
  for (let i = 0; i < upper.length; i++) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64)
  }
  return idx - 1
}

function parseMergedCellRange(rangeStr: string): { r1: number; c1: number; r2: number; c2: number } | null {
  // Format: "SheetID$A1:B2" or "A1:B2"
  const addrPart = rangeStr.includes('$') ? rangeStr.slice(rangeStr.lastIndexOf('$') + 1) : rangeStr
  const match = addrPart.trim().match(/^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/)
  if (!match) return null
  const c1 = colLettersToZeroIndex(match[1])
  const r1 = Number(match[2]) - 1
  const c2 = colLettersToZeroIndex(match[3])
  const r2 = Number(match[4]) - 1
  if (r1 < 0 || c1 < 0 || r2 < r1 || c2 < c1) return null
  return { r1, c1, r2, c2 }
}

function extractMcpCellText(cell: McpCellItem): string {
  const vt = (cell.value_type || '').toUpperCase()
  if (!vt || vt === 'ERROR') return ''

  if (vt === 'STRING' || vt === 'TIME_STRING') {
    return (cell.string_value || '').trim()
  }

  if (vt === 'RICH_STRING') {
    if (Array.isArray(cell.rich_string) && cell.rich_string.length > 0) {
      return cell.rich_string
        .map((seg) => seg.text || seg.string_value || '')
        .join('')
        .trim()
    }
    return (cell.string_value || '').trim()
  }

  if (vt === 'NUMBER') {
    if (cell.number_value === undefined || cell.number_value === null || Number.isNaN(cell.number_value)) {
      return ''
    }
    return String(cell.number_value)
  }

  if (vt === 'BOOL') {
    return cell.bool_value ? '是' : '否'
  }

  if (vt === 'FORMULA') {
    if (cell.string_value && cell.string_value.trim()) return cell.string_value.trim()
    if (cell.number_value !== undefined && cell.number_value !== null && cell.number_value !== 0) {
      return String(cell.number_value)
    }
    return ''
  }

  return (cell.string_value || '').trim()
}

async function readRegularSheetDocument(token: string, fileId: string): Promise<RawSheetTable[]> {
  const infoRes = await callTencentDocsMcpTool<{ sheets?: McpSheetMeta[] }>(token, 'sheet.get_sheet_info', {
    file_id: fileId
  })

  const visibleSheets = (infoRes.sheets || []).filter((s) => !s.hidden && s.sheet_id)
  const tables: RawSheetTable[] = []

  for (const sheet of visibleSheets) {
    const maxRows = Math.min(Math.max(sheet.row_count || 200, 1), 3000)
    const maxCols = Math.min(Math.max(sheet.col_count || 26, 1), 40)
    const rowsPerChunk = Math.max(40, Math.floor(16000 / maxCols))

    // Fetch merged cells metadata first (safe even if sheet has none)
    let mergedRanges: Array<{ r1: number; c1: number; r2: number; c2: number }> = []
    try {
      const mergeRes = await callTencentDocsMcpTool<{ merged_cells?: string[] }>(token, 'sheet.get_merged_cells', {
        file_id: fileId,
        sheet_id: sheet.sheet_id,
        start_row: 0,
        start_col: 0,
        end_row: maxRows - 1,
        end_col: maxCols - 1
      })
      mergedRanges = (mergeRes.merged_cells || [])
        .map(parseMergedCellRange)
        .filter((x): x is { r1: number; c1: number; r2: number; c2: number } => Boolean(x))
    } catch {
      mergedRanges = []
    }

    const rowMap = new Map<number, string[]>()
    let maxPopulatedRow = -1
    let consecutiveEmptyChunks = 0

    for (let startRow = 0; startRow < maxRows; startRow += rowsPerChunk) {
      const endRow = Math.min(maxRows - 1, startRow + rowsPerChunk - 1)
      const cellRes = await callTencentDocsMcpTool<{ cells?: McpCellItem[] }>(token, 'sheet.get_cell_data', {
        file_id: fileId,
        sheet_id: sheet.sheet_id,
        start_row: startRow,
        start_col: 0,
        end_row: endRow,
        end_col: maxCols - 1,
        return_csv: false
      })

      let nonEmptyInChunk = 0
      for (const cell of cellRes.cells || []) {
        const text = extractMcpCellText(cell)
        if (!text) continue
        nonEmptyInChunk++
        let rowArr = rowMap.get(cell.row)
        if (!rowArr) {
          rowArr = []
          rowMap.set(cell.row, rowArr)
        }
        rowArr[cell.col] = text
        if (cell.row > maxPopulatedRow) maxPopulatedRow = cell.row
      }

      if (nonEmptyInChunk === 0) {
        consecutiveEmptyChunks++
        // If we already passed the first chunk and saw no data (or saw data earlier and hit an empty chunk), stop scanning empty tail
        if (maxPopulatedRow >= 0 || consecutiveEmptyChunks >= 2) break
      } else {
        consecutiveEmptyChunks = 0
      }
    }

    // Expand merged cells across populated region
    let hasMerges = false
    for (const m of mergedRanges) {
      const masterVal = (rowMap.get(m.r1)?.[m.c1] || '').trim()
      if (!masterVal) continue
      hasMerges = true
      const effectiveR2 = Math.min(m.r2, Math.max(maxPopulatedRow, m.r2))
      for (let r = m.r1; r <= effectiveR2; r++) {
        let rowArr = rowMap.get(r)
        if (!rowArr) {
          rowArr = []
          rowMap.set(r, rowArr)
        }
        for (let c = m.c1; c <= m.c2; c++) {
          if (!rowArr[c]) rowArr[c] = masterVal
        }
        if (r > maxPopulatedRow) maxPopulatedRow = r
      }
    }

    const rows: string[][] = []
    for (let r = 0; r <= maxPopulatedRow; r++) {
      const arr = rowMap.get(r)
      if (!arr) {
        rows.push([])
      } else {
        const normalized: string[] = []
        for (let c = 0; c < arr.length; c++) {
          normalized.push(arr[c] || '')
        }
        rows.push(normalized)
      }
    }

    tables.push({
      name: (sheet.sheet_name || sheet.sheet_id).trim(),
      rows,
      hasMerges
    })
  }

  return tables
}

interface SmartSheetTableMeta {
  sheet_id: string
  title?: string
  is_visible?: boolean
}

interface SmartSheetFieldValue {
  field?: string
  number_value?: number
  string_value?: string
  bool_value?: boolean
  text_value?: { values?: Array<{ text?: string }> } | Array<{ text?: string }>
  url_value?: { values?: Array<{ text?: string; link?: string }> } | Array<{ text?: string; link?: string }>
  option_value?: { values?: Array<{ text?: string }> } | Array<{ text?: string }>
  auto_number_value?: { value?: string } | string
  reference_value?: { values?: string[] } | string[]
}

interface SmartSheetRecord {
  record_id?: string
  field_values?: SmartSheetFieldValue[]
}

function extractSmartSheetFieldText(fv: SmartSheetFieldValue): string {
  if (fv.text_value) {
    const arr = Array.isArray(fv.text_value) ? fv.text_value : fv.text_value.values || []
    return arr
      .map((x) => x.text || '')
      .join('')
      .trim()
  }
  if (fv.option_value) {
    const arr = Array.isArray(fv.option_value) ? fv.option_value : fv.option_value.values || []
    return arr
      .map((x) => x.text || '')
      .filter(Boolean)
      .join('、')
      .trim()
  }
  if (fv.url_value) {
    const arr = Array.isArray(fv.url_value) ? fv.url_value : fv.url_value.values || []
    return arr
      .map((x) => x.text || x.link || '')
      .filter(Boolean)
      .join(' ')
      .trim()
  }
  if (typeof fv.string_value === 'string' && fv.string_value.trim()) {
    return fv.string_value.trim()
  }
  if (typeof fv.number_value === 'number' && !Number.isNaN(fv.number_value)) {
    return String(fv.number_value)
  }
  if (typeof fv.bool_value === 'boolean') {
    return fv.bool_value ? '是' : '否'
  }
  if (fv.auto_number_value) {
    if (typeof fv.auto_number_value === 'string') return fv.auto_number_value.trim()
    return (fv.auto_number_value.value || '').trim()
  }
  if (fv.reference_value) {
    const arr = Array.isArray(fv.reference_value) ? fv.reference_value : fv.reference_value.values || []
    return arr.filter(Boolean).join('、')
  }
  return ''
}

async function readSmartSheetDocument(token: string, fileId: string): Promise<RawSheetTable[]> {
  const listRes = await callTencentDocsMcpTool<{ sheets?: SmartSheetTableMeta[] }>(token, 'smartsheet.list_tables', {
    file_id: fileId
  })
  const visibleTables = (listRes.sheets || []).filter((s) => s.is_visible !== false && s.sheet_id)
  const tables: RawSheetTable[] = []

  for (const sheet of visibleTables) {
    const allRecords: SmartSheetRecord[] = []
    let offset = 0
    for (let page = 0; page < 20; page++) {
      const recRes = await callTencentDocsMcpTool<{
        records?: SmartSheetRecord[]
        has_more?: boolean
        next?: number
      }>(token, 'smartsheet.list_records', {
        file_id: fileId,
        sheet_id: sheet.sheet_id,
        offset,
        limit: 100
      })
      const batch = recRes.records || []
      allRecords.push(...batch)
      if (!recRes.has_more || batch.length === 0) break
      offset = typeof recRes.next === 'number' && recRes.next > offset ? recRes.next : offset + batch.length
    }

    const fieldOrder: string[] = []
    const fieldIndex = new Map<string, number>()
    for (const rec of allRecords) {
      for (const fv of rec.field_values || []) {
        const title = (fv.field || '').trim()
        if (title && !fieldIndex.has(title)) {
          fieldIndex.set(title, fieldOrder.length)
          fieldOrder.push(title)
        }
      }
    }

    if (fieldOrder.length === 0) {
      tables.push({ name: (sheet.title || sheet.sheet_id).trim(), rows: [], hasMerges: false })
      continue
    }

    const rows: string[][] = [fieldOrder]
    for (const rec of allRecords) {
      const rowArr = new Array<string>(fieldOrder.length).fill('')
      for (const fv of rec.field_values || []) {
        const title = (fv.field || '').trim()
        const idx = fieldIndex.get(title)
        if (idx !== undefined) {
          rowArr[idx] = extractSmartSheetFieldText(fv)
        }
      }
      rows.push(rowArr)
    }

    tables.push({
      name: (sheet.title || sheet.sheet_id).trim(),
      rows,
      hasMerges: false
    })
  }

  return tables
}

export interface FetchedTencentDocument {
  fileId: string
  docTitle: string
  docType: string
  canonicalUrl: string
  tables: RawSheetTable[]
}

export async function fetchTencentDocTables(
  token: string,
  link: ParsedTencentDocLink
): Promise<FetchedTencentDocument> {
  let docTitle = link.hintTitle || ''
  let docType = link.urlKind === 'smartsheet' ? 'smartsheet' : 'sheet'
  let canonicalUrl = link.canonicalUrl

  try {
    const info = await callTencentDocsMcpTool<McpFileInfo>(token, 'manage.query_file_info', {
      file_id: link.fileId
    })
    if (info.title?.trim()) docTitle = info.title.trim()
    if (info.type?.trim()) docType = info.type.trim().toLowerCase()
    if (info.url?.trim()) canonicalUrl = info.url.trim()
  } catch (err) {
    // Re-throw fatal auth/access errors immediately
    if (
      err instanceof TencentDocsError &&
      ['TENCENT_DOCS_AUTH_EXPIRED', 'TENCENT_DOCS_VIP_REQUIRED', 'TENCENT_DOCS_ACCESS_DENIED'].includes(err.code)
    ) {
      throw err
    }
    // Otherwise fall through and try reading sheet directly (some shared links allow sheet read even if query_file_info fails)
  }

  if (docType === 'smartsheet' || link.urlKind === 'smartsheet') {
    const tables = await readSmartSheetDocument(token, link.fileId)
    return {
      fileId: link.fileId,
      docTitle: docTitle || `腾讯智能表格-${link.fileId.slice(0, 8)}`,
      docType: 'smartsheet',
      canonicalUrl,
      tables
    }
  }

  if (docType === 'sheet' || docType === 'tencentsheet' || link.urlKind === 'sheet' || link.urlKind === 'aio') {
    const tables = await readRegularSheetDocument(token, link.fileId)
    return {
      fileId: link.fileId,
      docTitle: docTitle || `腾讯在线表格-${link.fileId.slice(0, 8)}`,
      docType: 'sheet',
      canonicalUrl,
      tables
    }
  }

  throw new TencentDocsError(
    400,
    `该链接对应的文档类型为「${docType}」，暂仅支持腾讯文档在线表格（sheet）与智能表格（smartsheet）`,
    'TENCENT_DOCS_UNSUPPORTED_TYPE'
  )
}
