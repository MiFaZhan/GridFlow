import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import dayjs from 'dayjs'
import PDFDocument from 'pdfkit'
import { env } from '../../config/env.js'
import type { ResolvedPublicDoc, ResolvedPublicTreeNode } from './scope.js'

interface MdBlock {
  type: 'h1' | 'h2' | 'h3' | 'h4' | 'p' | 'code' | 'quote' | 'ul' | 'ol' | 'hr' | 'img' | 'video' | 'table'
  text?: string
  items?: string[]
  alt?: string
  src?: string
  title?: string
  header?: string[]
  rows?: string[][]
}

function cleanFilenamePart(value: string): string {
  const cleaned = (value || '')
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'document'
}

interface FontkitFontLike {
  postscriptName?: string
  fullName?: string
  hasGlyphForCodePoint?: (cp: number) => boolean
  fonts?: FontkitFontLike[]
}

interface FontkitModule {
  openSync(filePath: string): FontkitFontLike
}

interface ResolvedChineseFontSpec {
  regularPath: string
  regularFamily?: string
  boldPath: string
  boldFamily?: string
  displayName: string
}

let cachedFontkit: FontkitModule | null | undefined
let cachedFontSpec: ResolvedChineseFontSpec | null | undefined

function loadFontkit(): FontkitModule | null {
  if (cachedFontkit !== undefined) return cachedFontkit
  try {
    const serverReq = createRequire(import.meta.url)
    const pdfkitReq = createRequire(serverReq.resolve('pdfkit'))
    cachedFontkit = pdfkitReq('fontkit') as FontkitModule
  } catch {
    cachedFontkit = null
  }
  return cachedFontkit
}

function supportsBasicChinese(font: FontkitFontLike): boolean {
  if (typeof font.hasGlyphForCodePoint !== 'function') return true
  // '中'(0x4E2D) + '文'(0x6587) + '（'(0xFF08)
  return (
    font.hasGlyphForCodePoint(0x4e2d) &&
    font.hasGlyphForCodePoint(0x6587) &&
    font.hasGlyphForCodePoint(0xff08)
  )
}

function scoreSubfont(psName: string, wantBold: boolean): number {
  if (!psName || psName.startsWith('.')) return -1000
  let score = 0
  // Prefer Simplified Chinese faces over TC / HK / JP / KR
  if (/(?:^|[-_])(SC|CN|GB)(?:[-_]|$)|CJKsc|SansGB|PingFangSC|STHeitiSC|Songti-SC/i.test(psName)) score += 60
  if (/(?:^|[-_])(TC|HK|JP|KR)(?:[-_]|$)|CJKtc|CJKjp|CJKkr/i.test(psName)) score -= 40

  const isBold = /(Bold|Semibold|W6|W7|W8|Heavy|Black|Medium)/i.test(psName)
  const isRegular = /(Regular|W3|W4|Light|Normal|Book)/i.test(psName)
  const isHeavy = /(Black|Heavy|ExtraBold|W8|W9)/i.test(psName)

  if (wantBold) {
    if (/(Bold|Semibold|W6)/i.test(psName)) score += 50
    else if (/Medium/i.test(psName)) score += 35
    else if (isBold) score += 20
    else score -= 30
    if (isHeavy) score -= 15
  } else {
    if (/(Regular|W3)/i.test(psName)) score += 50
    else if (/(Light|W4|Normal)/i.test(psName)) score += 35
    else if (isRegular) score += 25
    else if (isBold) score -= 40
  }

  return score
}

function inspectFontFile(filePath: string): ResolvedChineseFontSpec | null {
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null
  } catch {
    return null
  }

  const fk = loadFontkit()
  const isCollection = /\.(ttc|dfont)$/i.test(filePath)

  if (!fk) {
    // Without fontkit inspection, only single-face TTF/OTF files are safe in pdfkit
    if (isCollection) return null
    return {
      regularPath: filePath,
      boldPath: filePath,
      displayName: path.basename(filePath)
    }
  }

  try {
    const opened = fk.openSync(filePath)
    if (Array.isArray(opened.fonts) && opened.fonts.length > 0) {
      const usable = opened.fonts.filter((f) => f.postscriptName && !f.postscriptName.startsWith('.') && supportsBasicChinese(f))
      if (usable.length === 0) return null

      const sortedRegular = [...usable].sort(
        (a, b) => scoreSubfont(b.postscriptName || '', false) - scoreSubfont(a.postscriptName || '', false)
      )
      const sortedBold = [...usable].sort(
        (a, b) => scoreSubfont(b.postscriptName || '', true) - scoreSubfont(a.postscriptName || '', true)
      )

      const regularFace = sortedRegular[0]
      const boldFace = sortedBold[0] ?? regularFace

      return {
        regularPath: filePath,
        regularFamily: regularFace.postscriptName,
        boldPath: filePath,
        boldFamily: boldFace.postscriptName,
        displayName: `${path.basename(filePath)} (${regularFace.postscriptName})`
      }
    }

    if (!supportsBasicChinese(opened)) return null
    return {
      regularPath: filePath,
      boldPath: filePath,
      displayName: opened.postscriptName || path.basename(filePath)
    }
  } catch {
    return null
  }
}

function scanFontDirectory(rootDir: string, matcher: RegExp, maxDirs = 400): string[] {
  const found: string[] = []
  try {
    if (!fs.existsSync(rootDir)) return found
    const stack = [rootDir]
    let visited = 0
    while (stack.length > 0 && visited < maxDirs) {
      const dir = stack.pop()!
      visited++
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isFile() && /\.(ttf|otf|ttc)$/i.test(e.name) && matcher.test(e.name)) {
          found.push(full)
        } else if (e.isDirectory() && !e.name.startsWith('.')) {
          stack.push(full)
        }
      }
    }
  } catch {
    // ignore
  }
  return found
}

export function resolveChineseFontSpec(): ResolvedChineseFontSpec | null {
  if (cachedFontSpec !== undefined) return cachedFontSpec

  const candidates: string[] = [
    env.HELP_PDF_FONT_PATH,
    path.resolve(process.cwd(), 'fonts/NotoSansSC-Regular.ttf'),
    path.resolve(process.cwd(), 'fonts/SourceHanSansSC-Regular.otf'),
    path.resolve(process.cwd(), 'fonts/FangSong_GB2312.ttf'),
    path.resolve(process.cwd(), 'apps/server/fonts/NotoSansSC-Regular.ttf'),
    path.resolve(process.cwd(), 'apps/server/fonts/FangSong_GB2312.ttf'),
    // macOS: prefer crisp horizontal-punctuation Chinese faces (Songti.ttc has vertical CJK brackets in pdfkit)
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/STHeiti Light.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
    '/System/Library/Fonts/Supplemental/STFANGSO.ttf',
    '/Library/Fonts/STFANGSO.ttf',
    // Linux / Alpine / Debian / Ubuntu / CentOS
    '/usr/share/fonts/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/noto/NotoSerifCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    '/usr/share/fonts/wqy-zenhei/wqy-zenhei.ttc',
    '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
    '/usr/share/fonts/truetype/msttcorefonts/simfang.ttf',
    '/usr/share/fonts/truetype/msttcorefonts/SIMFANG.TTF',
    // Last fallback on macOS
    '/System/Library/Fonts/Supplemental/Songti.ttc'
  ].filter(Boolean)

  for (const p of candidates) {
    const spec = inspectFontFile(p)
    if (spec) {
      // Pair STHeiti Light with STHeiti Medium as bold face when available
      if (p === '/System/Library/Fonts/STHeiti Light.ttc') {
        const med = inspectFontFile('/System/Library/Fonts/STHeiti Medium.ttc')
        if (med) {
          spec.boldPath = med.regularPath
          spec.boldFamily = med.regularFamily
        }
      } else if (/Regular\.(ttc|ttf|otf)$/i.test(p)) {
        const boldSibling = p.replace(/Regular(\.(?:ttc|ttf|otf))$/i, 'Bold$1')
        const boldSpec = inspectFontFile(boldSibling)
        if (boldSpec) {
          spec.boldPath = boldSpec.boldPath
          spec.boldFamily = boldSpec.boldFamily
        }
      }
      cachedFontSpec = spec
      return spec
    }
  }

  // Dynamic fallback scans for non-standard Linux font paths or macOS downloadable AssetsV2
  const dynamicPaths = [
    ...scanFontDirectory('/usr/share/fonts', /(noto.*cjk|sourcehan|wqy|wenquanyi|droidsansfallback|simhei|simsun|fangsong)/i),
    ...scanFontDirectory('/System/Library/AssetsV2', /(pingfang|hiragino|stfangso|stheiti)/i)
  ]
  for (const p of dynamicPaths) {
    const spec = inspectFontFile(p)
    if (spec) {
      cachedFontSpec = spec
      return spec
    }
  }

  cachedFontSpec = null
  return null
}

function isTableSeparator(line: string): boolean {
  const cells = line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim())
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c))
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim())
}

function stripInlineMarkdown(text: string): string {
  return (text || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
}

function parseMarkdownBlocks(text: string): MdBlock[] {
  const blocks: MdBlock[] = []
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n')
  let i = 0

  while (i < lines.length) {
    const stripped = lines[i].trim()
    if (!stripped) {
      i++
      continue
    }
    if (stripped.startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++
      blocks.push({ type: 'code', text: codeLines.join('\n') })
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(stripped)
    if (heading) {
      blocks.push({ type: `h${heading[1].length}` as MdBlock['type'], text: heading[2].trim() })
      i++
      continue
    }
    if (/^(-{3,}|\*{3,})$/.test(stripped)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }
    if (stripped.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(stripped)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i++
      }
      blocks.push({ type: 'table', header, rows })
      continue
    }
    if (stripped.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>+\s?/, ''))
        i++
      }
      blocks.push({ type: 'quote', text: quoteLines.filter(Boolean).join('\n') })
      continue
    }
    if (/^[-*+]\s+/.test(stripped)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''))
        i++
      }
      blocks.push({ type: 'ul', items })
      continue
    }
    if (/^\d+\.\s+/.test(stripped)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      blocks.push({ type: 'ol', items })
      continue
    }
    const imgMatch = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)$/.exec(stripped)
    if (imgMatch) {
      blocks.push({ type: 'img', alt: imgMatch[1], src: imgMatch[2].trim() })
      i++
      continue
    }
    const videoMatch = /^@\[video(?::([^\]]+))?\]\(([^)]+)\)$/.exec(stripped)
    if (videoMatch) {
      blocks.push({ type: 'video', title: videoMatch[1] || '视频', src: videoMatch[2].trim() })
      i++
      continue
    }

    const paraLines = [stripped]
    i++
    while (i < lines.length) {
      const nxt = lines[i].trim()
      if (
        !nxt ||
        nxt.startsWith('```') ||
        /^#{1,4}\s+/.test(nxt) ||
        /^(-{3,}|\*{3,})$/.test(nxt) ||
        nxt.startsWith('>') ||
        /^[-*+]\s+/.test(nxt) ||
        /^\d+\.\s+/.test(nxt) ||
        /^!\[[^\]]*\]\([^)]+\)$/.test(nxt) ||
        /^@\[video/.test(nxt) ||
        (nxt.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break
      }
      paraLines.push(nxt)
      i++
    }
    blocks.push({ type: 'p', text: paraLines.join(' ') })
  }

  return blocks
}

async function fetchImageBuffer(src: string): Promise<Buffer | null> {
  if (!/^https?:\/\//i.test(src)) return null
  try {
    const res = await fetch(src, {
      redirect: 'follow',
      signal: AbortSignal.timeout(12_000)
    })
    if (!res.ok) return null
    const ct = (res.headers.get('content-type') || '').toLowerCase()
    // pdfkit natively embeds PNG and JPEG
    if (!ct.includes('png') && !ct.includes('jpeg') && !ct.includes('jpg')) {
      // still check magic bytes below
    }
    const arr = await res.arrayBuffer()
    const buf = Buffer.from(arr)
    if (buf.length < 16 || buf.length > 15 * 1024 * 1024) return null
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
    return isPng || isJpg ? buf : null
  } catch {
    return null
  }
}

function flattenDocs(nodes: readonly ResolvedPublicTreeNode[], out: ResolvedPublicDoc[]) {
  for (const n of nodes) {
    out.push(...n.docs)
    flattenDocs(n.children, out)
  }
}

export async function buildHelpPdfExport(
  site: { productLine: string; customerName: string; name: string },
  docTree: readonly ResolvedPublicTreeNode[],
  reportProgress?: (progress: number) => void
): Promise<{ buffer: Buffer; filename: string }> {
  const allDocs: ResolvedPublicDoc[] = []
  flattenDocs(docTree, allDocs)

  // Pre-collect and prefetch images concurrently (bounded) so PDF rendering stays crisp and async-safe
  const parsedByDocId = new Map<number, MdBlock[]>()
  const imageUrls = new Set<string>()
  for (const d of allDocs) {
    const blocks = parseMarkdownBlocks(d.content || '')
    parsedByDocId.set(d.id, blocks)
    for (const b of blocks) {
      if (b.type === 'img' && b.src && /^https?:\/\//i.test(b.src)) {
        imageUrls.add(b.src)
      }
    }
  }

  reportProgress?.(10)

  const imageCache = new Map<string, Buffer | null>()
  const urlList = [...imageUrls]
  const concurrency = 4
  let fetched = 0
  for (let idx = 0; idx < urlList.length; idx += concurrency) {
    const slice = urlList.slice(idx, idx + concurrency)
    const results = await Promise.all(slice.map(async (u) => [u, await fetchImageBuffer(u)] as const))
    for (const [u, buf] of results) {
      imageCache.set(u, buf)
      fetched++
    }
    if (urlList.length > 0) {
      reportProgress?.(10 + Math.round((fetched / urlList.length) * 40))
    }
  }

  reportProgress?.(52)

  const productName = site.productLine || site.name || '帮助中心'
  const customerName = site.customerName || ''
  const headerText = customerName ? `${productName} / ${customerName} 帮助文档` : `${productName} 帮助文档`

  const fontSpec = resolveChineseFontSpec()
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 48, bottom: 52, left: 46, right: 46 },
    bufferPages: true,
    info: {
      Title: headerText,
      Author: 'GridFlow 帮助中心'
    }
  })

  const chunks: Buffer[] = []
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })

  let regularFontName = 'Helvetica'
  let boldFontName = 'Helvetica-Bold'

  if (fontSpec) {
    try {
      if (fontSpec.regularFamily) {
        doc.registerFont('CN', fontSpec.regularPath, fontSpec.regularFamily)
      } else {
        doc.registerFont('CN', fontSpec.regularPath)
      }
      doc.font('CN')
      regularFontName = 'CN'
      boldFontName = 'CN'

      try {
        if (fontSpec.boldFamily) {
          doc.registerFont('CN-Bold', fontSpec.boldPath, fontSpec.boldFamily)
        } else {
          doc.registerFont('CN-Bold', fontSpec.boldPath)
        }
        doc.font('CN-Bold')
        boldFontName = 'CN-Bold'
      } catch {
        boldFontName = 'CN'
      }
      doc.font(regularFontName)
    } catch (err) {
      console.error('[Help PDF] 中文字体注册失败，将回退默认字体:', fontSpec, err)
      regularFontName = 'Helvetica'
      boldFontName = 'Helvetica-Bold'
      doc.font(regularFontName)
    }
  } else {
    console.warn('[Help PDF] 未找到可用中文字体，请安装中文字体或配置 HELP_PDF_FONT_PATH')
    doc.font(regularFontName)
  }

  const useRegular = () => doc.font(regularFontName)
  const useBold = () => doc.font(boldFontName)

  const pageWidth = doc.page.width
  const pageHeight = doc.page.height
  const contentWidth = pageWidth - doc.page.margins.left - doc.page.margins.right
  const maxY = () => pageHeight - doc.page.margins.bottom

  const ensureSpace = (neededHeight: number) => {
    if (doc.y + neededHeight > maxY()) {
      doc.addPage()
    }
  }

  // ---- Cover Page ----
  doc
    .strokeColor('#2563eb')
    .lineWidth(3)
    .moveTo(doc.page.margins.left, 148)
    .lineTo(doc.page.margins.left + 56, 148)
    .stroke()
  doc.y = 172
  useBold().fillColor('#0f172a').fontSize(26).text(`${productName} 帮助文档`, { align: 'left' })
  if (customerName) {
    doc.moveDown(0.45)
    useRegular().fontSize(14).fillColor('#334155').text(customerName, { align: 'left' })
  }
  doc.moveDown(1.8)
  doc
    .strokeColor('#e2e8f0')
    .lineWidth(0.75)
    .moveTo(doc.page.margins.left, doc.y)
    .lineTo(pageWidth - doc.page.margins.right, doc.y)
    .stroke()
  doc.moveDown(1.1)
  useRegular()
    .fontSize(10.5)
    .fillColor('#64748b')
    .text(`文档总计：共 ${allDocs.length} 篇`)
  doc.moveDown(0.25)
  useRegular()
    .fontSize(10.5)
    .fillColor('#64748b')
    .text(`导出时间：${dayjs().format('YYYY-MM-DD HH:mm')}`)

  // ---- TOC Page ----
  if (allDocs.length > 0) {
    doc.addPage()
    useBold().fillColor('#0f172a').fontSize(16).text('目 录')
    doc.moveDown(0.5)
    doc
      .strokeColor('#cbd5e1')
      .lineWidth(0.75)
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(pageWidth - doc.page.margins.right, doc.y)
      .stroke()
    doc.moveDown(0.6)

    allDocs.forEach((item, index) => {
      ensureSpace(20)
      const pathPrefix = item.categoryPath.length > 0 ? `[${item.categoryPath.join(' / ')}] ` : ''
      useRegular()
        .fontSize(10)
        .fillColor('#1e293b')
        .text(`${index + 1}. ${pathPrefix}${item.title}`, { lineGap: 4 })
    })
  }

  // ---- Body Content ----
  let renderedDocs = 0

  const renderNode = (nodes: readonly ResolvedPublicTreeNode[]) => {
    for (const node of nodes) {
      if (node.docs.length === 0 && node.children.length === 0) continue

      const isSingleSameTitle =
        node.children.length === 0 &&
        node.docs.length === 1 &&
        node.docs[0].title.trim().toLowerCase() === node.name.trim().toLowerCase()

      if (!isSingleSameTitle) {
        ensureSpace(64)
        doc.moveDown(0.45)
        useBold().fillColor('#1d4ed8').fontSize(13.5).text(node.name)
        doc
          .strokeColor('#cbd5e1')
          .lineWidth(0.6)
          .moveTo(doc.page.margins.left, doc.y + 3)
          .lineTo(pageWidth - doc.page.margins.right, doc.y + 3)
          .stroke()
        doc.moveDown(0.65)
      }

      for (const item of node.docs) {
        ensureSpace(72)
        useBold().fillColor('#0f172a').fontSize(15.5).text(item.title)
        if (item.summary) {
          doc.moveDown(0.25)
          useRegular().fillColor('#475569').fontSize(10).text(item.summary, { lineGap: 3.5 })
        }
        doc.moveDown(0.2)
        useRegular()
          .fillColor('#64748b')
          .fontSize(8.5)
          .text(`最后更新：${dayjs(item.updatedAt).format('YYYY-MM-DD HH:mm')}`)
        doc.moveDown(0.55)

        const blocks = parsedByDocId.get(item.id) ?? []
        let skippedFirstDupH1 = false

        for (const block of blocks) {
          if (
            !skippedFirstDupH1 &&
            block.type === 'h1' &&
            (block.text || '').trim().toLowerCase() === item.title.trim().toLowerCase()
          ) {
            skippedFirstDupH1 = true
            continue
          }
          skippedFirstDupH1 = true

          switch (block.type) {
            case 'h1':
            case 'h2':
            case 'h3':
            case 'h4': {
              const size = block.type === 'h1' ? 13.5 : block.type === 'h2' ? 12.5 : block.type === 'h3' ? 11.2 : 10.5
              ensureSpace(32)
              doc.moveDown(0.35)
              useBold().fillColor('#0f172a').fontSize(size).text(stripInlineMarkdown(block.text || ''), { lineGap: 3 })
              doc.moveDown(0.2)
              break
            }
            case 'p': {
              ensureSpace(22)
              useRegular().fillColor('#1e293b').fontSize(10.5).text(stripInlineMarkdown(block.text || ''), { lineGap: 4 })
              doc.moveDown(0.35)
              break
            }
            case 'quote': {
              const text = stripInlineMarkdown(block.text || '')
              useRegular().fontSize(10)
              const estHeight = doc.heightOfString(text, { width: contentWidth - 18 }) + 10
              ensureSpace(Math.min(estHeight, 120))
              const startY = doc.y
              useRegular().fillColor('#334155').fontSize(10).text(text, doc.page.margins.left + 12, startY + 2, {
                width: contentWidth - 18,
                lineGap: 3.5
              })
              const endY = doc.y
              doc
                .strokeColor('#94a3b8')
                .lineWidth(2)
                .moveTo(doc.page.margins.left + 4, startY)
                .lineTo(doc.page.margins.left + 4, endY)
                .stroke()
              doc.x = doc.page.margins.left
              doc.moveDown(0.4)
              break
            }
            case 'ul': {
              for (const li of block.items ?? []) {
                ensureSpace(18)
                useRegular()
                  .fillColor('#1e293b')
                  .fontSize(10.5)
                  .text(`•  ${stripInlineMarkdown(li)}`, doc.page.margins.left + 10, doc.y, {
                    width: contentWidth - 10,
                    lineGap: 3.5
                  })
              }
              doc.x = doc.page.margins.left
              doc.moveDown(0.35)
              break
            }
            case 'ol': {
              ;(block.items ?? []).forEach((li, idx) => {
                ensureSpace(18)
                useRegular()
                  .fillColor('#1e293b')
                  .fontSize(10.5)
                  .text(`${idx + 1}. ${stripInlineMarkdown(li)}`, doc.page.margins.left + 10, doc.y, {
                    width: contentWidth - 10,
                    lineGap: 3.5
                  })
              })
              doc.x = doc.page.margins.left
              doc.moveDown(0.35)
              break
            }
            case 'code': {
              const codeText = block.text || ''
              const lines = codeText.split('\n')
              ensureSpace(34)
              useRegular().fillColor('#1e293b').fontSize(9)
              for (const line of lines) {
                ensureSpace(14)
                doc.text(line || ' ', doc.page.margins.left + 10, doc.y, {
                  width: contentWidth - 20,
                  lineGap: 2
                })
              }
              doc.x = doc.page.margins.left
              doc.moveDown(0.45)
              break
            }
            case 'hr': {
              ensureSpace(14)
              doc.moveDown(0.2)
              doc
                .strokeColor('#e2e8f0')
                .lineWidth(0.5)
                .moveTo(doc.page.margins.left, doc.y)
                .lineTo(pageWidth - doc.page.margins.right, doc.y)
                .stroke()
              doc.moveDown(0.4)
              break
            }
            case 'video': {
              ensureSpace(20)
              useRegular()
                .fillColor('#1d4ed8')
                .fontSize(10)
                .text(`视频：${block.title || '演示视频'}（${block.src || ''}）`, {
                  link: block.src,
                  underline: true,
                  lineGap: 3
                })
              doc.moveDown(0.35)
              break
            }
            case 'img': {
              const buf = block.src ? imageCache.get(block.src) : null
              if (!buf) {
                ensureSpace(18)
                useRegular()
                  .fillColor('#475569')
                  .fontSize(9.5)
                  .text(`[图片：${block.alt || block.src || ''}]`)
                doc.moveDown(0.3)
                break
              }
              try {
                const maxH = Math.min(340, maxY() - doc.page.margins.top - 24)
                const openImg = (doc as unknown as { openImage?: (src: Buffer) => { width: number; height: number } })
                  .openImage?.(buf)
                let scaledH = 180
                if (openImg && openImg.width > 0 && openImg.height > 0) {
                  const scale = Math.min(contentWidth / openImg.width, maxH / openImg.height, 1)
                  scaledH = openImg.height * scale
                }
                ensureSpace(scaledH + 14)
                const imgY = doc.y
                doc.image(buf, doc.page.margins.left, imgY, {
                  fit: [contentWidth, maxH]
                })
                doc.y = imgY + scaledH + 10
              } catch {
                useRegular().fillColor('#475569').fontSize(9.5).text(`[图片：${block.alt || block.src || ''}]`)
                doc.moveDown(0.3)
              }
              break
            }
            case 'table': {
              const header = block.header ?? []
              const rows = block.rows ?? []
              const colCount = Math.max(header.length, ...rows.map((r) => r.length), 1)
              const colW = contentWidth / colCount
              const allRows = [header, ...rows]

              for (let rIdx = 0; rIdx < allRows.length; rIdx++) {
                const cells = Array.from({ length: colCount }, (_, cIdx) =>
                  stripInlineMarkdown(allRows[rIdx][cIdx] ?? '')
                )
                const isHead = rIdx === 0
                ;(isHead ? useBold() : useRegular()).fontSize(9)
                const rowH =
                  Math.max(
                    ...cells.map((c) => doc.heightOfString(c || ' ', { width: colW - 10 })),
                    12
                  ) + 10
                ensureSpace(rowH + 4)
                const yTop = doc.y
                if (isHead) {
                  doc.rect(doc.page.margins.left, yTop, contentWidth, rowH).fill('#f1f5f9')
                }
                for (let cIdx = 0; cIdx < colCount; cIdx++) {
                  const xLeft = doc.page.margins.left + cIdx * colW
                  doc.rect(xLeft, yTop, colW, rowH).strokeColor('#cbd5e1').lineWidth(0.5).stroke()
                  ;(isHead ? useBold() : useRegular())
                    .fillColor('#0f172a')
                    .fontSize(9)
                    .text(cells[cIdx], xLeft + 5, yTop + 5, { width: colW - 10, lineGap: 2 })
                }
                doc.y = yTop + rowH
                doc.x = doc.page.margins.left
              }
              doc.moveDown(0.45)
              break
            }
          }
        }

        renderedDocs++
        if (allDocs.length > 0) {
          reportProgress?.(52 + Math.round((renderedDocs / allDocs.length) * 40))
        }
        doc.moveDown(0.8)
      }

      renderNode(node.children)
    }
  }

  if (allDocs.length > 0) {
    doc.addPage()
    renderNode(docTree)
  } else {
    doc.addPage()
    useRegular().fillColor('#475569').fontSize(11).text('暂无已发布的帮助文档。')
  }

  // ---- Page headers & footers (skip cover page 0) ----
  const range = doc.bufferedPageRange()
  for (let p = 1; p < range.count; p++) {
    doc.switchToPage(p)
    const savedBottom = doc.page.margins.bottom
    doc.page.margins.bottom = 0
    doc
      .strokeColor('#e2e8f0')
      .lineWidth(0.5)
      .moveTo(doc.page.margins.left, pageHeight - 36)
      .lineTo(pageWidth - doc.page.margins.right, pageHeight - 36)
      .stroke()
    useRegular()
      .fillColor('#64748b')
      .fontSize(8)
      .text(headerText, doc.page.margins.left, pageHeight - 30, { lineBreak: false })
    useRegular().text(`第 ${p + 1} 页`, doc.page.margins.left, pageHeight - 30, {
      width: contentWidth,
      align: 'right',
      lineBreak: false
    })
    doc.page.margins.bottom = savedBottom
  }

  doc.end()
  const buffer = await finished
  reportProgress?.(95)

  const filename = `${cleanFilenamePart(productName)}-${cleanFilenamePart(customerName)}-help.pdf`
  return { buffer, filename }
}
