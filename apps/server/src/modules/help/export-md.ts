import dayjs from 'dayjs'
import type { ResolvedPublicTreeNode } from './scope.js'

function cleanFilenamePart(value: string): string {
  const cleaned = (value || '')
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'document'
}

function appendCategory(lines: string[], nodes: readonly ResolvedPublicTreeNode[], level: number) {
  for (const node of nodes) {
    if (node.docs.length === 0 && node.children.length === 0) continue
    const catHeading = '#'.repeat(Math.min(level, 6))
    const docHeading = '#'.repeat(Math.min(level + 1, 6))
    lines.push(`${catHeading} ${node.name || '未命名栏目'}`, '')

    for (const doc of node.docs) {
      lines.push(`${docHeading} ${doc.title || '未命名文档'}`, '')
      const summary = (doc.summary || '').trim()
      if (summary) {
        lines.push(`> ${summary}`, '')
      }
      if (doc.updatedAt) {
        lines.push(`最后更新：${dayjs(doc.updatedAt).format('YYYY-MM-DD HH:mm')}`, '')
      }
      const content = (doc.content || '').trim()
      if (content) {
        lines.push(content, '')
      }
    }
    appendCategory(lines, node.children, level + 1)
  }
}

export function buildHelpMarkdownExport(
  site: { productLine: string; customerName: string; name: string },
  docTree: readonly ResolvedPublicTreeNode[],
  reportProgress?: (progress: number) => void
): { buffer: Buffer; filename: string } {
  const productName = site.productLine || site.name || '帮助中心'
  const customerName = site.customerName || ''
  const lines: string[] = [`# ${productName} 帮助文档`, '']
  if (customerName) {
    lines.push(`> 客户：${customerName}`, '')
  }
  lines.push(`> 导出时间：${dayjs().format('YYYY-MM-DD HH:mm')}`, '')
  appendCategory(lines, docTree, 2)
  reportProgress?.(85)

  const markdown = `${lines.join('\n').trimEnd()}\n`
  const filename = `${cleanFilenamePart(productName)}-${cleanFilenamePart(customerName)}-help.md`
  return {
    buffer: Buffer.from(markdown, 'utf8'),
    filename
  }
}
