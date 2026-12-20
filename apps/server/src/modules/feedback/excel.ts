import ExcelJS from 'exceljs'
import dayjs from 'dayjs'
import {
  formatFeedbackDisplayCode,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  parseRichContent,
  type FeedbackImportPreviewItemDTO,
  type FeedbackImportPreviewReleaseDTO,
  type FeedbackImportPreviewResponse,
  type FeedbackImportSheetAnalysisDTO,
  type FeedbackStatus,
  type FeedbackType,
  type WorkItemPriority
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'

export interface RawSheetTable {
  name: string
  /** 0-based 二维单元格文本矩阵（合并单元格已预先展开） */
  rows: string[][]
  /** 当前工作表是否存在合并单元格（决定是否启用模块/提出人向下继承） */
  hasMerges: boolean
}

function extractCellText(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return ''
  let val: unknown = cell.value
  if (val === null || val === undefined) return ''

  if (val instanceof Date) {
    return dayjs(val).format('YYYY-MM-DD')
  }

  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if ('formula' in obj) {
      if (typeof obj.result === 'string' || typeof obj.result === 'number') {
        val = obj.result
      } else if (obj.result instanceof Date) {
        return dayjs(obj.result).format('YYYY-MM-DD')
      } else {
        return ''
      }
    } else if ('result' in obj) {
      val = obj.result
    } else if ('richText' in obj && Array.isArray(obj.richText)) {
      val = obj.richText.map((r: { text?: string }) => r.text || '').join('')
    } else if ('text' in obj && typeof obj.text === 'string') {
      val = obj.text
    } else if ('error' in obj) {
      return ''
    }
  }

  if (val === null || val === undefined) return ''
  if (val instanceof Date) return dayjs(val).format('YYYY-MM-DD')
  if (typeof val === 'object' && 'error' in (val as Record<string, unknown>)) return ''

  return String(val).trim()
}

function buildExcelMergeLookup(ws: ExcelJS.Worksheet): Map<string, string> {
  const lookup = new Map<string, string>()
  const merges = (ws.model as { merges?: string[] }).merges || []
  for (const rangeStr of merges) {
    const [startAddr, endAddr] = rangeStr.split(':')
    if (!startAddr || !endAddr) continue
    const startCell = ws.getCell(startAddr)
    const endCell = ws.getCell(endAddr)
    const masterVal = extractCellText(startCell)
    const r1 = Number(startCell.row)
    const c1 = Number(startCell.col)
    const r2 = Number(endCell.row)
    const c2 = Number(endCell.col)
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        lookup.set(`${r}:${c}`, masterVal)
      }
    }
  }
  return lookup
}

function excelWorksheetToRawTable(ws: ExcelJS.Worksheet): RawSheetTable {
  const mergeLookup = buildExcelMergeLookup(ws)
  const rowCount = ws.rowCount
  const colCount = Math.max(ws.columnCount, ws.actualColumnCount, 1)
  const rows: string[][] = []

  for (let r = 1; r <= rowCount; r++) {
    const rowVals: string[] = []
    let lastNonEmpty = -1
    for (let c = 1; c <= colCount; c++) {
      const merged = mergeLookup.get(`${r}:${c}`)
      const text = merged !== undefined && merged !== '' ? merged : extractCellText(ws.getCell(r, c))
      rowVals.push(text)
      if (text) lastNonEmpty = c - 1
    }
    rows.push(lastNonEmpty >= 0 ? rowVals.slice(0, lastNonEmpty + 1) : [])
  }

  return {
    name: ws.name.trim(),
    rows,
    hasMerges: mergeLookup.size > 0
  }
}

/**
 * 根据文档标题自动推导简洁的客户反馈本名称，例如：
 * "某某需求问题跟踪矩阵" -> "某某"
 * "某某信息化软件试用反馈" -> "某某"
 */
export function deriveBoardNameFromDocTitle(title: string): string {
  const cleaned = title
    .trim()
    .replace(/^【[^】]+】\s*/, '')
    .replace(/\.(xlsx|xls|csv)$/i, '')
    .trim()

  if (!cleaned) return '未命名客户'

  const stripped = cleaned
    .replace(
      /(?:[-_\s·]+)?(?:信息化软件|信息系统|管理平台|管理系统|软件系统)?(?:试用|使用|需求|问题|客户|在线|产品|项目|系统|意见|缺陷)*(?:反馈|需求|问题|跟踪|跟进|矩阵|记录|清单|台账|收集表|汇总表|跟踪表|跟进表|记录表|反馈表|需求表|表)+$/i,
      ''
    )
    .replace(/[-_\s·]+$/, '')
    .trim()

  return (stripped || cleaned).slice(0, 80)
}

/**
 * 兼容各类脏日期格式：
 * 2026/12/10、2026.11.24、2026.11/27、2026-10.19、10 月 12 日、12月10日、
 * Excel 序列号 (46022)、Unix 毫秒/秒级时间戳 (智能表格常用)
 */
export function parseFlexibleDate(raw: string, fallbackYear: number, fallbackDate?: string): string {
  const cleaned = raw.trim().replace(/\s+/g, '')
  if (!cleaned) {
    return fallbackDate || dayjs().format('YYYY-MM-DD')
  }

  // Unix timestamp in milliseconds (13 digits, e.g. SmartSheet date field)
  if (/^1\d{12}$/.test(cleaned)) {
    const d = dayjs(Number(cleaned))
    if (d.isValid() && d.year() >= 2020 && d.year() <= 2035) {
      return d.format('YYYY-MM-DD')
    }
  }

  // Unix timestamp in seconds (10 digits)
  if (/^1\d{9}$/.test(cleaned)) {
    const d = dayjs(Number(cleaned) * 1000)
    if (d.isValid() && d.year() >= 2020 && d.year() <= 2035) {
      return d.format('YYYY-MM-DD')
    }
  }

  // Excel serial date (e.g. 46022 or 46022.5)
  if (/^\d{5}(\.\d+)?$/.test(cleaned)) {
    const serial = Number(cleaned)
    if (serial > 30000 && serial < 70000) {
      const base = dayjs('1899-12-30')
      const d = base.add(Math.floor(serial), 'day')
      if (d.isValid()) return d.format('YYYY-MM-DD')
    }
  }

  // Full date: YYYY[-./年]M[-./月]D
  const fullMatch = cleaned.match(/(20\d{2})[-./年](\d{1,2})[-./月](\d{1,2})日?/)
  if (fullMatch) {
    const y = Number(fullMatch[1])
    const m = Number(fullMatch[2])
    const d = Number(fullMatch[3])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  // Month/Day without year: 10月12日, 12/10, 11.27
  const mdCnMatch = cleaned.match(/^(\d{1,2})月(\d{1,2})日?$/)
  if (mdCnMatch) {
    const m = Number(mdCnMatch[1])
    const d = Number(mdCnMatch[2])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${fallbackYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  const mdSepMatch = cleaned.match(/^(\d{1,2})[-./](\d{1,2})$/)
  if (mdSepMatch) {
    const m = Number(mdSepMatch[1])
    const d = Number(mdSepMatch[2])
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${fallbackYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
  }

  const parsed = dayjs(cleaned)
  if (parsed.isValid() && parsed.year() >= 2020 && parsed.year() <= 2035) {
    return parsed.format('YYYY-MM-DD')
  }

  return fallbackDate || dayjs().format('YYYY-MM-DD')
}

export function normalizeFeedbackStatus(raw: string): FeedbackStatus {
  const s = raw.trim().replace(/\s+/g, '')
  if (!s || s === '待确认' || s === '待评估' || s === '未确认' || s === '新建' || s === '待处理') return 'PENDING'
  if (s.includes('已上线') || s.includes('已发布') || s === '发布' || s === '已交付') return 'RELEASED'
  if (s.includes('已完成') || s === '完成' || s.includes('待上线') || s.includes('待发布') || s.includes('已解决')) {
    return 'COMPLETED'
  }
  if (
    s.includes('处理中') ||
    s.includes('开发中') ||
    s.includes('进行中') ||
    s.includes('联调') ||
    s.includes('测试中') ||
    s.includes('修复中')
  ) {
    return 'IN_PROGRESS'
  }
  if (s.includes('已排期') || s.includes('排期') || s.includes('计划中')) return 'SCHEDULED'
  if (s.includes('已确认') || s === '确认' || s === '已受理') return 'CONFIRMED'
  if (s.includes('暂缓') || s.includes('延后') || s.includes('搁置') || s.includes('后续')) return 'DEFERRED'
  if (
    s.includes('不处理') ||
    s.includes('驳回') ||
    s.includes('拒绝') ||
    s.includes('关闭') ||
    s.includes('取消') ||
    s.includes('无需') ||
    s.includes('无效')
  ) {
    return 'REJECTED'
  }
  return 'PENDING'
}

export function normalizeFeedbackPriority(raw: string): WorkItemPriority {
  const p = raw.trim().toUpperCase()
  if (p === 'P0' || p === '高' || p.includes('紧急') || p.includes('高') || p === 'CRITICAL' || p === 'HIGH') {
    return 'P0'
  }
  if (p === 'P2' || p === '低' || p.includes('低') || p === 'LOW') return 'P2'
  return 'P1'
}

export function normalizeFeedbackType(raw: string): FeedbackType {
  const t = raw.trim().toUpperCase()
  if (t.includes('缺陷') || t.includes('BUG') || t.includes('故障') || t.includes('异常') || t.includes('报错')) {
    return 'BUG'
  }
  if (t.includes('优化') || t.includes('体验') || t.includes('改进') || t.includes('建议')) return 'OPT'
  if (t.includes('咨询') || t.includes('答疑') || t.includes('使用问题') || t.includes('疑问') || t.includes('操作')) {
    return 'CONSULT'
  }
  return 'REQ'
}

export function buildFeedbackContentFingerprint(sectionName: string, content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase()
  return `${sectionName.trim().toLowerCase()}::${normalized}`
}

function isReleaseSheetName(name: string): boolean {
  return /发布|上线|版本|release|changelog/i.test(name)
}

interface DetectedHeaderResult {
  headerRow: number // 0-based
  cols: Record<string, number> // field -> 0-based col index
  colLabels: Record<string, string> // field -> original header cell label
  inferredContent: boolean
}

function classifyHeaderCell(rawLabel: string): string | null {
  const label = rawLabel.replace(/\s+/g, '').toLowerCase()
  if (!label) return null

  if (
    label === '模块' ||
    label === '功能模块' ||
    label === '所属功能' ||
    label === '所属模块' ||
    label === '业务模块' ||
    label === '系统模块' ||
    label === '菜单/模块' ||
    label === '页面/模块' ||
    label === '功能点' ||
    label === '功能' ||
    label === 'module'
  ) {
    return 'module'
  }

  if (
    label === '提出人' ||
    label === '反馈人' ||
    label === '提交人' ||
    label === '提报人' ||
    label === '报告人' ||
    label === '客户联系人' ||
    label === '反馈人员' ||
    label === '对接人' ||
    label === 'reporter'
  ) {
    return 'reporter'
  }

  if (
    label.includes('需求/问题') ||
    label.includes('问题/需求') ||
    label.includes('问题描述') ||
    label.includes('需求描述') ||
    label.includes('反馈内容') ||
    label.includes('反馈描述') ||
    label.includes('具体描述') ||
    label.includes('需求详情') ||
    label.includes('问题详情') ||
    label.includes('问题现象') ||
    label.includes('事项描述') ||
    label === '需求内容' ||
    label === '问题内容' ||
    label === '描述' ||
    label === '内容' ||
    label === 'description' ||
    label === 'content'
  ) {
    return 'content'
  }

  if (
    label.includes('提交日期') ||
    label.includes('反馈日期') ||
    label.includes('提出日期') ||
    label.includes('提报日期') ||
    label.includes('提交时间') ||
    label.includes('反馈时间') ||
    label.includes('提出时间') ||
    label.includes('创建日期') ||
    label === '日期' ||
    label === '时间' ||
    label === 'date'
  ) {
    return 'reportedAt'
  }

  if (
    label.includes('预计排期') ||
    label.includes('计划排期') ||
    label.includes('计划上线') ||
    label.includes('预计上线') ||
    label.includes('目标版本') ||
    label.includes('计划版本') ||
    label === '排期'
  ) {
    return 'plannedReleaseHint'
  }

  if (
    label.includes('当前状态') ||
    label.includes('处理状态') ||
    label.includes('解决状态') ||
    label.includes('完成情况') ||
    label.includes('处理进度') ||
    label === '状态' ||
    label === '进度' ||
    label === 'status'
  ) {
    return 'status'
  }

  if (
    label === '优先级' ||
    label === '紧急程度' ||
    label === '重要程度' ||
    label === '严重程度' ||
    label === '级别' ||
    label === 'priority'
  ) {
    return 'priority'
  }

  if (
    label === '类型' ||
    label === '反馈类型' ||
    label === '问题类型' ||
    label === '需求类型' ||
    label === '分类' ||
    label === 'type'
  ) {
    return 'type'
  }

  if (
    label.includes('研发备注') ||
    label.includes('内部备注') ||
    label.includes('开发备注') ||
    label.includes('技术备注') ||
    label.includes('内部评估')
  ) {
    return 'internalNote'
  }

  if (
    label === '备注' ||
    label.includes('回复') ||
    label.includes('处理说明') ||
    label.includes('进展说明') ||
    label.includes('对外说明') ||
    label.includes('答复') ||
    label.includes('解决方案') ||
    label.includes('处理结果') ||
    label.includes('说明') ||
    label === 'remark'
  ) {
    return 'customerReply'
  }

  return null
}

function findFeedbackHeaderIndexes(rows: string[][]): DetectedHeaderResult | null {
  const maxScan = Math.min(8, rows.length)
  let bestCandidate: {
    rowIdx: number
    cols: Record<string, number>
    colLabels: Record<string, string>
    score: number
  } | null = null

  for (let r = 0; r < maxScan; r++) {
    const row = rows[r] || []
    if (row.length === 0) continue

    const cols: Record<string, number> = {}
    const colLabels: Record<string, string> = {}

    for (let c = 0; c < row.length; c++) {
      const rawLabel = (row[c] || '').trim()
      if (!rawLabel) continue
      const field = classifyHeaderCell(rawLabel)
      if (!field) continue
      // Don't overwrite already-matched primary columns with duplicate/secondary columns
      if (cols[field] === undefined) {
        cols[field] = c
        colLabels[field] = rawLabel
      }
    }

    if (cols.content !== undefined) {
      return { headerRow: r, cols, colLabels, inferredContent: false }
    }

    // Track best partial match (e.g., has status/reporter/date but content column has an unusual name)
    const matchedCount = Object.keys(cols).length
    if (matchedCount >= 2 && (!bestCandidate || matchedCount > bestCandidate.score)) {
      bestCandidate = { rowIdx: r, cols, colLabels, score: matchedCount }
    }
  }

  // Heuristic fallback: if we found a header row with ≥ 2 known metadata columns, infer content column
  if (bestCandidate) {
    const headerRow = rows[bestCandidate.rowIdx] || []
    const usedCols = new Set(Object.values(bestCandidate.cols))

    // 1) Look for looser keyword header among unused columns
    for (let c = 0; c < headerRow.length; c++) {
      if (usedCols.has(c)) continue
      const rawLabel = (headerRow[c] || '').trim()
      const label = rawLabel.replace(/\s+/g, '').toLowerCase()
      if (
        label &&
        /需求|问题|建议|事项|bug|反馈|标题|名称|功能|详情|内容|描述/i.test(label) &&
        !/编号|序号|id|日期|时间|状态|人/.test(label)
      ) {
        return {
          headerRow: bestCandidate.rowIdx,
          cols: { ...bestCandidate.cols, content: c },
          colLabels: { ...bestCandidate.colLabels, content: rawLabel },
          inferredContent: true
        }
      }
    }

    // 2) Score unused columns by average text length across the next 30 rows
    let bestCol = -1
    let bestAvgLen = 0
    for (let c = 0; c < headerRow.length; c++) {
      if (usedCols.has(c)) continue
      let sumLen = 0
      let nonEmpty = 0
      const limit = Math.min(rows.length, bestCandidate.rowIdx + 31)
      for (let r = bestCandidate.rowIdx + 1; r < limit; r++) {
        const val = (rows[r]?.[c] || '').trim()
        if (val) {
          sumLen += val.length
          nonEmpty++
        }
      }
      if (nonEmpty >= 1) {
        const avg = sumLen / nonEmpty
        if (avg > bestAvgLen && avg >= 4) {
          bestAvgLen = avg
          bestCol = c
        }
      }
    }

    if (bestCol >= 0) {
      const label = (headerRow[bestCol] || '').trim() || `第 ${bestCol + 1} 列`
      return {
        headerRow: bestCandidate.rowIdx,
        cols: { ...bestCandidate.cols, content: bestCol },
        colLabels: { ...bestCandidate.colLabels, content: label },
        inferredContent: true
      }
    }
  }

  return null
}

function findReleaseHeaderIndexes(rows: string[][]): {
  headerRow: number
  cols: Record<string, number>
  colLabels: Record<string, string>
} | null {
  const maxScan = Math.min(6, rows.length)
  for (let r = 0; r < maxScan; r++) {
    const row = rows[r] || []
    const cols: Record<string, number> = {}
    const colLabels: Record<string, string> = {}
    for (let c = 0; c < row.length; c++) {
      const rawLabel = (row[c] || '').trim()
      const label = rawLabel.replace(/\s+/g, '').toLowerCase()
      if (!label) continue
      if (label.includes('版本') && cols.version === undefined) {
        cols.version = c
        colLabels.version = rawLabel
      } else if ((label.includes('时间') || label.includes('日期')) && cols.releasedAt === undefined) {
        cols.releasedAt = c
        colLabels.releasedAt = rawLabel
      } else if (
        (label.includes('内容') || label.includes('说明') || label.includes('摘要')) &&
        cols.summary === undefined
      ) {
        cols.summary = c
        colLabels.summary = rawLabel
      }
    }
    if (cols.version !== undefined || cols.summary !== undefined) {
      return { headerRow: r, cols, colLabels }
    }
  }
  return null
}

function isTableCompletelyEmpty(rows: string[][]): boolean {
  for (const row of rows) {
    for (const cell of row) {
      if (cell && cell.trim()) return false
    }
  }
  return true
}

export async function analyzeFeedbackSheets(
  tables: RawSheetTable[],
  options: {
    fileName: string
    boardId?: number | null
    sourceType?: 'excel' | 'tencent_doc'
    docTitle?: string
    docUrl?: string
    docType?: string
  }
): Promise<FeedbackImportPreviewResponse> {
  const existingSectionNames = new Set<string>()
  const existingFingerprints = new Set<string>()
  const existingVersions = new Set<string>()

  if (options.boardId) {
    const [existingSections, existingItems, existingReleases] = await Promise.all([
      prisma.customerFeedbackSection.findMany({
        where: { boardId: options.boardId },
        select: { id: true, name: true }
      }),
      prisma.customerFeedbackItem.findMany({
        where: { boardId: options.boardId },
        select: {
          content: true,
          section: { select: { name: true } }
        }
      }),
      prisma.customerRelease.findMany({
        where: { boardId: options.boardId },
        select: { version: true }
      })
    ])

    for (const s of existingSections) existingSectionNames.add(s.name)
    for (const i of existingItems) {
      existingFingerprints.add(buildFeedbackContentFingerprint(i.section?.name || '', i.content))
    }
    for (const r of existingReleases) existingVersions.add(r.version.trim().toLowerCase())
  }

  const sectionCounts = new Map<string, number>()
  const parsedItems: FeedbackImportPreviewItemDTO[] = []
  const parsedReleases: FeedbackImportPreviewReleaseDTO[] = []
  const sheetAnalyses: FeedbackImportSheetAnalysisDTO[] = []
  const warnings: string[] = []
  const seenInUpload = new Set<string>()
  const defaultYear = dayjs().year()

  for (const table of tables) {
    const sheetName = table.name.trim()
    if (!sheetName) continue

    if (isTableCompletelyEmpty(table.rows)) {
      sheetAnalyses.push({
        sheetName,
        kind: 'skipped',
        headerRow: null,
        itemCount: 0,
        columns: {},
        note: '空工作表，已忽略'
      })
      continue
    }

    if (isReleaseSheetName(sheetName)) {
      const relHeader = findReleaseHeaderIndexes(table.rows)
      if (!relHeader) {
        sheetAnalyses.push({
          sheetName,
          kind: 'skipped',
          headerRow: null,
          itemCount: 0,
          columns: {},
          note: '未识别到版本发布表头'
        })
        continue
      }

      let relCount = 0
      for (let r = relHeader.headerRow + 1; r < table.rows.length; r++) {
        const row = table.rows[r] || []
        const version = relHeader.cols.version !== undefined ? (row[relHeader.cols.version] || '').trim() : ''
        const summary = relHeader.cols.summary !== undefined ? (row[relHeader.cols.summary] || '').trim() : ''
        const rawDate = relHeader.cols.releasedAt !== undefined ? (row[relHeader.cols.releasedAt] || '').trim() : ''
        if (!version && !summary) continue
        const normalizedVersion = version || `V-${parsedReleases.length + 1}`
        const releasedAt = parseFlexibleDate(rawDate, defaultYear)
        parsedReleases.push({
          tempKey: `REL::${sheetName}::${r + 1}`,
          version: normalizedVersion,
          releasedAt,
          summary: summary || normalizedVersion,
          isDuplicate: existingVersions.has(normalizedVersion.toLowerCase())
        })
        relCount++
      }

      sheetAnalyses.push({
        sheetName,
        kind: 'release',
        headerRow: relHeader.headerRow + 1,
        itemCount: relCount,
        columns: relHeader.colLabels,
        note: relCount === 0 ? '暂无发布记录行' : undefined
      })
      continue
    }

    const fbHeader = findFeedbackHeaderIndexes(table.rows)
    if (!fbHeader) {
      warnings.push(`跳过工作表「${sheetName}」：未识别到「需求/问题描述」列`)
      sheetAnalyses.push({
        sheetName,
        kind: 'skipped',
        headerRow: null,
        itemCount: 0,
        columns: {},
        note: '未识别到「需求/问题描述」列'
      })
      continue
    }

    if (fbHeader.inferredContent) {
      warnings.push(
        `工作表「${sheetName}」未匹配到标准「需求/问题描述」表头，已智能推断「${fbHeader.colLabels.content}」列为描述内容，请在下方预览确认`
      )
    }

    let lastModule = ''
    let lastReporter = ''
    let contextYear = defaultYear
    let lastValidDate = dayjs().format('YYYY-MM-DD')
    let countForSheet = 0

    for (let r = fbHeader.headerRow + 1; r < table.rows.length; r++) {
      const row = table.rows[r] || []
      const content = (row[fbHeader.cols.content] || '').trim()
      const rawModule = fbHeader.cols.module !== undefined ? (row[fbHeader.cols.module] || '').trim() : ''
      const rawReporter = fbHeader.cols.reporter !== undefined ? (row[fbHeader.cols.reporter] || '').trim() : ''

      if (!content) {
        if (rawModule) lastModule = rawModule
        if (rawReporter) lastReporter = rawReporter
        continue
      }

      if (rawModule) lastModule = rawModule
      if (rawReporter) lastReporter = rawReporter

      const moduleName = rawModule || (table.hasMerges ? lastModule : '')
      const reporterName = rawReporter || (table.hasMerges ? lastReporter : '')

      const rawDate = fbHeader.cols.reportedAt !== undefined ? (row[fbHeader.cols.reportedAt] || '').trim() : ''
      const yearHint = rawDate.match(/(20\d{2})/)
      if (yearHint) contextYear = Number(yearHint[1])
      const reportedAt = parseFlexibleDate(rawDate, contextYear, lastValidDate)
      if (rawDate) {
        lastValidDate = reportedAt
        const parsedYear = Number(reportedAt.slice(0, 4))
        if (parsedYear >= 2020 && parsedYear <= 2035) contextYear = parsedYear
      }

      const rawStatus = fbHeader.cols.status !== undefined ? (row[fbHeader.cols.status] || '').trim() : ''
      const rawPriority = fbHeader.cols.priority !== undefined ? (row[fbHeader.cols.priority] || '').trim() : ''
      const rawType = fbHeader.cols.type !== undefined ? (row[fbHeader.cols.type] || '').trim() : ''
      const plannedReleaseHint =
        fbHeader.cols.plannedReleaseHint !== undefined
          ? (row[fbHeader.cols.plannedReleaseHint] || '').trim() || null
          : null
      const customerReply =
        fbHeader.cols.customerReply !== undefined ? (row[fbHeader.cols.customerReply] || '').trim() || null : null
      const internalNote =
        fbHeader.cols.internalNote !== undefined ? (row[fbHeader.cols.internalNote] || '').trim() || null : null

      const fp = buildFeedbackContentFingerprint(sheetName, content)
      const isDuplicate = existingFingerprints.has(fp) || seenInUpload.has(fp)
      seenInUpload.add(fp)

      parsedItems.push({
        tempKey: `FB::${sheetName}::${r + 1}`,
        sectionName: sheetName,
        moduleName,
        reporterName,
        content,
        reportedAt,
        type: normalizeFeedbackType(rawType),
        priority: normalizeFeedbackPriority(rawPriority),
        status: normalizeFeedbackStatus(rawStatus),
        plannedReleaseHint,
        customerReply,
        internalNote,
        isDuplicate
      })
      countForSheet++
    }

    sheetAnalyses.push({
      sheetName,
      kind: 'feedback',
      headerRow: fbHeader.headerRow + 1,
      itemCount: countForSheet,
      columns: fbHeader.colLabels,
      note: fbHeader.inferredContent ? `已推断「${fbHeader.colLabels.content}」为描述列` : undefined
    })

    if (countForSheet > 0) {
      sectionCounts.set(sheetName, (sectionCounts.get(sheetName) ?? 0) + countForSheet)
    }
  }

  const sections = Array.from(sectionCounts.entries()).map(([name, itemCount]) => ({
    name,
    exists: existingSectionNames.has(name),
    itemCount
  }))

  return {
    fileName: options.fileName,
    sourceType: options.sourceType ?? 'excel',
    docTitle: options.docTitle,
    docUrl: options.docUrl,
    docType: options.docType,
    sheetAnalyses,
    sections,
    items: parsedItems,
    releases: parsedReleases,
    stats: {
      totalItems: parsedItems.length,
      duplicateItems: parsedItems.filter((i) => i.isDuplicate).length,
      totalReleases: parsedReleases.length,
      duplicateReleases: parsedReleases.filter((r) => r.isDuplicate).length,
      newSectionCount: sections.filter((s) => !s.exists).length
    },
    warnings
  }
}

export async function parseFeedbackExcelBuffer(
  buffer: Buffer,
  fileName: string,
  boardId: number
): Promise<FeedbackImportPreviewResponse> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer as unknown as ArrayBuffer)
  const tables = wb.worksheets.map(excelWorksheetToRawTable)
  return analyzeFeedbackSheets(tables, {
    fileName,
    boardId,
    sourceType: 'excel'
  })
}

// ==================== Excel Exporter ====================

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1E293B' }
}

const FEEDBACK_STATUS_ARGB: Record<FeedbackStatus, string> = {
  PENDING: 'FFFEF3C7',
  CONFIRMED: 'FFDBEAFE',
  SCHEDULED: 'FFE0E7FF',
  IN_PROGRESS: 'FFE0F2FE',
  COMPLETED: 'FFCCFBF1',
  RELEASED: 'FFDCFCE7',
  DEFERRED: 'FFF1F5F9',
  REJECTED: 'FFE2E8F0'
}

function resolveExportMediaUrl(url: string, publicOrigin?: string): string {
  if (!url) return ''
  if (/^https?:\/\//i.test(url) || !publicOrigin) return url
  return `${publicOrigin.replace(/\/+$/, '')}${url.startsWith('/') ? url : `/${url}`}`
}

function formatRichCell(raw: string | null | undefined, publicOrigin?: string): string {
  const { text, images, attachments } = parseRichContent(raw)
  const lines: string[] = []
  if (text) lines.push(text)
  images.forEach((img, idx) => {
    lines.push(`[截图${idx + 1}] ${resolveExportMediaUrl(img.url, publicOrigin)}`)
  })
  attachments.forEach((att) => {
    lines.push(`[附件: ${att.name}] ${resolveExportMediaUrl(att.url, publicOrigin)}`)
  })
  return lines.join('\n')
}

export async function buildFeedbackExcelExportBuffer(params: {
  boardName: string
  boardCode: string
  includeInternal: boolean
  publicOrigin?: string
  items: Array<{
    seqNo: number
    sectionName: string | null
    moduleName: string
    reporterName: string
    reportedAt: string
    type: FeedbackType
    content: string
    priority: WorkItemPriority
    status: FeedbackStatus
    plannedReleaseHint: string | null
    customerReply: string | null
    internalNote: string | null
    releaseVersion: string | null
    linkedSummary?: string
  }>
  releases: Array<{
    version: string
    releasedAt: string
    summary: string
    itemCount: number
  }>
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'GridFlow'
  wb.created = new Date()

  const ws = wb.addWorksheet('需求反馈跟进', {
    views: [{ state: 'frozen', ySplit: 1 }]
  })

  const columns: Partial<ExcelJS.Column>[] = [
    { header: '编号', key: 'code', width: 13 },
    { header: '专题/分类', key: 'section', width: 16 },
    { header: '模块', key: 'module', width: 14 },
    { header: '提出人', key: 'reporter', width: 12 },
    { header: '需求/问题描述', key: 'content', width: 52 },
    { header: '提交日期', key: 'reportedAt', width: 13 },
    { header: '类型', key: 'type', width: 9 },
    { header: '优先级', key: 'priority', width: 9 },
    { header: '当前状态', key: 'status', width: 12 },
    { header: '预计排期', key: 'plannedReleaseHint', width: 14 },
    { header: '上线版本', key: 'releaseVersion', width: 12 },
    { header: '备注/处理说明', key: 'customerReply', width: 28 }
  ]

  if (params.includeInternal) {
    columns.push(
      { header: '关联研发排期', key: 'linkedSummary', width: 24 },
      { header: '内部研发备注', key: 'internalNote', width: 28 }
    )
  }

  ws.columns = columns

  const headerRow = ws.getRow(1)
  headerRow.height = 26
  headerRow.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const item of params.items) {
    const row = ws.addRow({
      code: formatFeedbackDisplayCode(params.boardCode, item.seqNo),
      section: item.sectionName || '',
      module: item.moduleName || '',
      reporter: item.reporterName || '',
      content: formatRichCell(item.content, params.publicOrigin),
      reportedAt: item.reportedAt,
      type: getFeedbackTypeMeta(item.type).label,
      priority: getFeedbackPriorityMeta(item.priority).shortLabel,
      status: getFeedbackStatusMeta(item.status).label,
      plannedReleaseHint: item.plannedReleaseHint || '',
      releaseVersion: item.releaseVersion || '',
      customerReply: formatRichCell(item.customerReply, params.publicOrigin),
      ...(params.includeInternal
        ? {
            linkedSummary: item.linkedSummary || '',
            internalNote: formatRichCell(item.internalNote, params.publicOrigin)
          }
        : {})
    })

    row.alignment = { vertical: 'middle', wrapText: true }
    row.eachCell((cell, colIdx) => {
      cell.font = { name: 'Microsoft YaHei', size: 10 }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      }
      if ([1, 6, 7, 8, 9, 11].includes(colIdx)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      }
    })

    const statusCell = row.getCell(9)
    statusCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: FEEDBACK_STATUS_ARGB[item.status] || 'FFFFFFFF' }
    }
  }

  // Sheet 2: 版本发布记录
  const relWs = wb.addWorksheet('版本发布记录', {
    views: [{ state: 'frozen', ySplit: 1 }]
  })
  relWs.columns = [
    { header: '发布版本号', key: 'version', width: 16 },
    { header: '发布时间', key: 'releasedAt', width: 14 },
    { header: '包含需求数', key: 'itemCount', width: 12 },
    { header: '发布内容', key: 'summary', width: 64 }
  ]
  const relHead = relWs.getRow(1)
  relHead.height = 26
  relHead.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const rel of params.releases) {
    const row = relWs.addRow({
      version: rel.version,
      releasedAt: rel.releasedAt,
      itemCount: rel.itemCount,
      summary: rel.summary
    })
    row.alignment = { vertical: 'middle', wrapText: true }
    row.eachCell((cell, colIdx) => {
      cell.font = { name: 'Microsoft YaHei', size: 10 }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      }
      if ([1, 2, 3].includes(colIdx)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      }
    })
  }

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}
