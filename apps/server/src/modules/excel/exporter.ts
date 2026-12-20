import ExcelJS from 'exceljs'
import dayjs from 'dayjs'
import {
  formatRichTextSummary,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  isClosedStatus,
  parseRichContent,
  type WorkItemStatus
} from '@proj-manager/shared'
import type { WorkItemWithRelations } from '../../lib/formatters.js'

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1E293B' }
}

const STATUS_ARGB: Record<WorkItemStatus, string> = {
  UNSCHEDULED: 'FFF1F5F9',
  NOT_STARTED: 'FFF8FAFC',
  IN_PROGRESS: 'FFDBEAFE',
  INTEGRATING: 'FFEDE9FE',
  COMPLETED: 'FFCCFBF1',
  PENDING_RELEASE: 'FFFEF3C7',
  RELEASED: 'FFDCFCE7'
}

function resolveExportUrl(url: string, publicOrigin?: string): string {
  if (!url) return ''
  if (/^https?:\/\//i.test(url) || !publicOrigin) return url
  return `${publicOrigin.replace(/\/+$/, '')}${url.startsWith('/') ? url : `/${url}`}`
}

function formatExcelRichCell(raw: string | null | undefined, publicOrigin?: string): string {
  const { text, images, attachments } = parseRichContent(raw)
  const lines: string[] = []
  if (text) lines.push(text)
  images.forEach((img, i) => {
    lines.push(`[截图${i + 1}] ${resolveExportUrl(img.url, publicOrigin)}`)
  })
  attachments.forEach((att) => {
    lines.push(`[附件: ${att.name}] ${resolveExportUrl(att.url, publicOrigin)}`)
  })
  return lines.join('\n')
}

export async function buildExcelExportBuffer(
  items: WorkItemWithRelations[],
  sheetTitle: string,
  publicOrigin?: string
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'ProjManager'
  wb.created = new Date()

  const ws = wb.addWorksheet(sheetTitle.slice(0, 31) || '迭代排期', {
    views: [{ state: 'frozen', ySplit: 1 }]
  })

  ws.columns = [
    { header: '项目', key: 'project', width: 14 },
    { header: '功能', key: 'module', width: 16 },
    { header: 'ID', key: 'code', width: 22 },
    { header: '类型', key: 'type', width: 8 },
    { header: '详细描述', key: 'description', width: 52 },
    { header: '优先级', key: 'priority', width: 9 },
    { header: '负责人', key: 'owner', width: 12 },
    { header: '所属迭代', key: 'sprint', width: 18 },
    { header: '完成状态', key: 'status', width: 12 },
    { header: '延期次数', key: 'carryOver', width: 10 },
    { header: '备注', key: 'remark', width: 24 }
  ]

  const headerRow = ws.getRow(1)
  headerRow.height = 26
  headerRow.eachCell((cell) => {
    cell.fill = HEADER_FILL
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  for (const item of items) {
    const row = ws.addRow({
      project: item.project.name,
      module: item.moduleName || '',
      code: item.code,
      type: getTypeMeta(item.type).label,
      description: formatExcelRichCell(item.description, publicOrigin),
      priority: getPriorityMeta(item.priority).label,
      owner: item.owner?.realName || '',
      sprint: item.sprint?.name || '未排期',
      status: getStatusMeta(item.status).label,
      carryOver: item.carryOverCount > 0 ? `延${item.carryOverCount}` : '',
      remark: formatExcelRichCell(item.remark, publicOrigin)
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
      if ([4, 6, 7, 9, 10].includes(colIdx)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      }
    })

    const statusCell = row.getCell(9)
    statusCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: STATUS_ARGB[item.status] || 'FFFFFFFF' }
    }
  }

  const arrayBuffer = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}

export function buildMarkdownReport(
  items: WorkItemWithRelations[],
  options: {
    title: string
    groupBy: 'project' | 'owner'
  }
): string {
  const todayStr = dayjs().format('YYYY-MM-DD')
  const total = items.length
  const released = items.filter((i) => i.status === 'RELEASED').length
  const completed = items.filter((i) => i.status === 'COMPLETED').length
  const pendingRelease = items.filter((i) => i.status === 'PENDING_RELEASE').length
  const inProgress = items.filter((i) => ['IN_PROGRESS', 'INTEGRATING'].includes(i.status)).length
  const notStarted = items.filter((i) => ['NOT_STARTED', 'UNSCHEDULED'].includes(i.status)).length
  const doneRate = total > 0 ? Math.round(((released + completed) / total) * 100) : 0

  const lines: string[] = [
    `# ${options.title}`,
    `> 生成日期：${todayStr} ｜ 共 **${total}** 项 ｜ 已上线 **${released}** ｜ 已完成 **${completed}** ｜ 待上线 **${pendingRelease}** ｜ 开发/联调中 **${inProgress}** ｜ 未开始 **${notStarted}** ｜ 完成率 **${doneRate}%**`,
    ''
  ]

  const grouped = new Map<string, WorkItemWithRelations[]>()
  for (const item of items) {
    const key =
      options.groupBy === 'project'
        ? item.project.name
        : item.owner?.realName || '未分配负责人'
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key)!.push(item)
  }

  let groupIdx = 1
  for (const [groupName, groupItems] of grouped.entries()) {
    const gDone = groupItems.filter((i) => isClosedStatus(i.status)).length
    lines.push(`## ${groupIdx}. ${groupName}（${gDone}/${groupItems.length} 完成）`)

    const buckets: Array<{ label: string; statuses: WorkItemStatus[] }> = [
      { label: '已上线', statuses: ['RELEASED'] },
      { label: '已完成 / 待上线', statuses: ['COMPLETED', 'PENDING_RELEASE'] },
      { label: '开发中 / 联调中', statuses: ['IN_PROGRESS', 'INTEGRATING'] },
      { label: '未开始 / 未排期', statuses: ['NOT_STARTED', 'UNSCHEDULED'] }
    ]

    for (const bucket of buckets) {
      const matched = groupItems.filter((i) => bucket.statuses.includes(i.status))
      if (!matched.length) continue
      lines.push(`- **${bucket.label}**（${matched.length}）`)
      for (const item of matched) {
        const prefix =
          options.groupBy === 'project'
            ? item.moduleName
              ? `[${item.moduleName}] `
              : ''
            : `[${item.project.name}${item.moduleName ? '/' + item.moduleName : ''}] `
        const ownerTag =
          options.groupBy === 'project' && item.owner?.realName ? `（@${item.owner.realName}）` : ''
        const statusTag =
          bucket.statuses.length > 1 ? `【${getStatusMeta(item.status).label}】` : ''
        const carryTag = item.carryOverCount > 0 ? ` [延${item.carryOverCount}]` : ''
        lines.push(`  - ${statusTag}${prefix}${formatRichTextSummary(item.description)}${ownerTag}${carryTag}`)
      }
    }

    lines.push('')
    groupIdx++
  }

  return lines.join('\n').trim()
}
