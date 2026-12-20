import ExcelJS from 'exceljs'
import dayjs from 'dayjs'
import type {
  SpreadsheetPreviewCellDTO,
  SpreadsheetPreviewDTO,
  SpreadsheetPreviewSheetDTO
} from '@proj-manager/shared'
import { HuaweiObsError } from './huawei-obs.js'

const MAX_PREVIEW_SHEETS = 30
const MAX_PREVIEW_ROWS = 1500
const MAX_PREVIEW_COLS = 80

function formatDateValue(d: Date): string {
  const dj = dayjs(d)
  if (!dj.isValid()) return ''
  const hasTime = d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0
  return hasTime ? dj.format('YYYY-MM-DD HH:mm') : dj.format('YYYY-MM-DD')
}

function extractCellDisplayText(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return ''
  let val: unknown = cell.value
  if (val === null || val === undefined) return ''

  if (val instanceof Date) {
    return formatDateValue(val)
  }

  if (typeof val === 'boolean') {
    return val ? 'TRUE' : 'FALSE'
  }

  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if ('formula' in obj || 'sharedFormula' in obj) {
      val = obj.result
    } else if ('richText' in obj && Array.isArray(obj.richText)) {
      val = obj.richText.map((r: { text?: string }) => r.text || '').join('')
    } else if ('hyperlink' in obj) {
      val = typeof obj.text === 'string' && obj.text.trim() ? obj.text : obj.hyperlink
    } else if ('text' in obj && typeof obj.text === 'string') {
      val = obj.text
    } else if ('error' in obj) {
      return typeof obj.error === 'string' ? obj.error : ''
    }
  }

  if (val === null || val === undefined) return ''
  if (val instanceof Date) return formatDateValue(val)
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE'
  if (typeof val === 'object') {
    const nested = val as Record<string, unknown>
    if ('error' in nested) return typeof nested.error === 'string' ? nested.error : ''
    if ('richText' in nested && Array.isArray(nested.richText)) {
      return nested.richText.map((r: { text?: string }) => r.text || '').join('').trim()
    }
    if ('text' in nested && typeof nested.text === 'string') return nested.text.trim()
    return ''
  }

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return ''
    return String(val)
  }

  return String(val).trim()
}

function parseArgbToHex(argb: unknown): string | null {
  if (typeof argb !== 'string') return null
  const clean = argb.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{8}$/.test(clean)) {
    const alpha = clean.slice(0, 2).toUpperCase()
    if (alpha === '00') return null
    return `#${clean.slice(2).toUpperCase()}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`
  }
  return null
}

function relativeLuminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255
}

interface MergeRange {
  r1: number
  c1: number
  r2: number
  c2: number
}

function extractMerges(ws: ExcelJS.Worksheet): MergeRange[] {
  const ranges: MergeRange[] = []
  const rawMerges = (ws.model as { merges?: string[] }).merges || []
  for (const rangeStr of rawMerges) {
    const [startAddr, endAddr] = rangeStr.split(':')
    if (!startAddr || !endAddr) continue
    const startCell = ws.getCell(startAddr)
    const endCell = ws.getCell(endAddr)
    const r1 = Number(startCell.row)
    const c1 = Number(startCell.col)
    const r2 = Number(endCell.row)
    const c2 = Number(endCell.col)
    if (r1 > 0 && c1 > 0 && r2 >= r1 && c2 >= c1) {
      ranges.push({ r1, c1, r2, c2 })
    }
  }
  return ranges
}

function worksheetToPreviewSheet(ws: ExcelJS.Worksheet): SpreadsheetPreviewSheetDTO {
  const merges = extractMerges(ws)
  const rawTotalRows = ws.rowCount
  const rawTotalCols = Math.max(ws.columnCount, ws.actualColumnCount, 0)

  const scanMaxRow = Math.min(rawTotalRows, MAX_PREVIEW_ROWS)
  const scanMaxCol = Math.min(rawTotalCols, MAX_PREVIEW_COLS)

  // 找到有实际内容的有效边界，剔除纯空白尾行与尾列
  let lastContentRow = 0
  let lastContentCol = 0

  for (let r = 1; r <= scanMaxRow; r++) {
    const row = ws.getRow(r)
    if (!row || !row.hasValues) continue
    for (let c = 1; c <= scanMaxCol; c++) {
      const text = extractCellDisplayText(row.getCell(c))
      if (text !== '') {
        if (r > lastContentRow) lastContentRow = r
        if (c > lastContentCol) lastContentCol = c
      }
    }
  }

  // 把含有效内容的合并区域右/下边界也纳入，避免合并表头被裁断
  for (const m of merges) {
    if (m.r1 <= scanMaxRow && m.c1 <= scanMaxCol) {
      const val = extractCellDisplayText(ws.getCell(m.r1, m.c1))
      if (val !== '') {
        const clampedR2 = Math.min(m.r2, scanMaxRow)
        const clampedC2 = Math.min(m.c2, scanMaxCol)
        if (clampedR2 > lastContentRow) lastContentRow = clampedR2
        if (clampedC2 > lastContentCol) lastContentCol = clampedC2
      }
    }
  }

  if (lastContentRow === 0 || lastContentCol === 0) {
    return {
      name: ws.name.trim() || 'Sheet',
      colCount: 0,
      totalRows: 0,
      totalCols: 0,
      truncatedRows: false,
      truncatedCols: false,
      colWidths: [],
      rows: []
    }
  }

  const masterMergeMap = new Map<string, { rs: number; cs: number }>()
  const coveredSet = new Set<string>()

  for (const m of merges) {
    if (m.r1 > lastContentRow || m.c1 > lastContentCol) continue
    const r2 = Math.min(m.r2, lastContentRow)
    const c2 = Math.min(m.c2, lastContentCol)
    const rs = r2 - m.r1 + 1
    const cs = c2 - m.c1 + 1
    if (rs > 1 || cs > 1) {
      masterMergeMap.set(`${m.r1}:${m.c1}`, { rs, cs })
      for (let r = m.r1; r <= r2; r++) {
        for (let c = m.c1; c <= c2; c++) {
          if (r === m.r1 && c === m.c1) continue
          coveredSet.add(`${r}:${c}`)
        }
      }
    }
  }

  const colWidths: number[] = []
  for (let c = 1; c <= lastContentCol; c++) {
    const rawWidth = ws.getColumn(c)?.width
    const px = typeof rawWidth === 'number' && Number.isFinite(rawWidth) ? Math.round(rawWidth * 8.2) : 120
    colWidths.push(Math.min(340, Math.max(76, px)))
  }

  const rows: SpreadsheetPreviewCellDTO[][] = []
  for (let r = 1; r <= lastContentRow; r++) {
    const row = ws.getRow(r)
    const cells: SpreadsheetPreviewCellDTO[] = []
    for (let c = 1; c <= lastContentCol; c++) {
      const key = `${r}:${c}`
      if (coveredSet.has(key)) {
        cells.push({ v: '', skip: true })
        continue
      }
      const cell = row.getCell(c)
      const dto: SpreadsheetPreviewCellDTO = {
        v: extractCellDisplayText(cell)
      }

      const span = masterMergeMap.get(key)
      if (span) {
        if (span.rs > 1) dto.rs = span.rs
        if (span.cs > 1) dto.cs = span.cs
      }

      if (cell.font?.bold) {
        dto.bold = true
      }

      const align = cell.alignment?.horizontal
      if (align === 'center' || align === 'right' || align === 'left') {
        dto.align = align
      }

      const fill = cell.fill
      let bgHex: string | null = null
      if (fill && fill.type === 'pattern' && fill.pattern === 'solid') {
        const parsedBg = parseArgbToHex((fill.fgColor as { argb?: string } | undefined)?.argb)
        if (parsedBg && parsedBg !== '#FFFFFF') {
          bgHex = parsedBg
          dto.bg = parsedBg
        }
      }

      const parsedFg = parseArgbToHex((cell.font?.color as { argb?: string } | undefined)?.argb)
      if (parsedFg) {
        const fgLum = relativeLuminance(parsedFg)
        // 避免浅色文字在未解析出深色底色时出现白底白字
        if (fgLum < 0.82 || (bgHex && relativeLuminance(bgHex) < 0.45)) {
          if (parsedFg !== '#000000') {
            dto.fg = parsedFg
          }
        }
      }

      cells.push(dto)
    }
    rows.push(cells)
  }

  return {
    name: ws.name.trim() || 'Sheet',
    colCount: lastContentCol,
    totalRows: Math.max(rawTotalRows, lastContentRow),
    totalCols: Math.max(rawTotalCols, lastContentCol),
    truncatedRows: rawTotalRows > MAX_PREVIEW_ROWS,
    truncatedCols: rawTotalCols > MAX_PREVIEW_COLS,
    colWidths,
    rows
  }
}

export async function parseXlsxPreviewBuffer(buffer: Buffer): Promise<SpreadsheetPreviewDTO> {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer)
  } catch {
    throw new HuaweiObsError(
      422,
      '无法解析该 Excel 文件（可能已加密或文件已损坏），请直接下载原文件查看',
      'XLSX_PREVIEW_FAILED'
    )
  }

  const sheets = wb.worksheets
    .slice(0, MAX_PREVIEW_SHEETS)
    .map((ws) => worksheetToPreviewSheet(ws))

  return { sheets }
}
