import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { pinyin } from 'pinyin-pro'
import type { PublicHelpDocHeadingDTO } from '@proj-manager/shared'

export function titleToSlug(raw: string): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  const py = pinyin(trimmed, {
    toneType: 'none',
    type: 'string',
    separator: '-',
    nonZh: 'consecutive',
    v: true
  })
  return py
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

export function buildPublicHelpUrl(publicBaseUrl: string, shareToken: string, subPath = ''): string {
  const base = (publicBaseUrl || '').trim().replace(/\/+$/, '') || window.location.origin
  const cleanSub = subPath ? (subPath.startsWith('/') ? subPath : `/${subPath}`) : ''
  return `${base}/r/${encodeURIComponent(shareToken)}${cleanSub}`
}

export function slugifyAnchor(rawTitle: string): string {
  const cleaned = (rawTitle || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
    .replace(/[^\w\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
  return cleaned || 'section'
}

export function extractMarkdownHeadings(content: string): PublicHelpDocHeadingDTO[] {
  const headings: PublicHelpDocHeadingDTO[] = []
  const used = new Map<string, number>()
  const lines = (content || '').replace(/\r\n/g, '\n').split('\n')
  let inFence = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = line.match(/^(#{2,3})\s+(.+?)\s*#*$/)
    if (!m) continue
    const level = m[1].length as 2 | 3
    const title = m[2].trim()
    const base = slugifyAnchor(title)
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    const anchor = count === 0 ? base : `${base}-${count + 1}`
    headings.push({ level, title, anchor })
  }
  return headings
}

function normalizeMatchKey(raw: string): string {
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // ignore malformed URI sequence
  }
  return decoded
    .replace(/#.*$/, '')
    .replace(/\.md$/i, '')
    .split('/')
    .pop()!
    .replace(/^\d+[-_.\s]+/, '')
    .replace(/[\s_-]+/g, '')
    .toLowerCase()
}

function resolveDocIndexSlug(
  rawHref: string,
  docIndex?: ReadonlyArray<{ slug: string; title: string }>
): string | null {
  if (!docIndex || docIndex.length === 0) return null
  const key = normalizeMatchKey(rawHref)
  if (!key) return null
  for (const d of docIndex) {
    if (normalizeMatchKey(d.title) === key || normalizeMatchKey(d.slug) === key) {
      return d.slug
    }
  }
  for (const d of docIndex) {
    const tk = normalizeMatchKey(d.title)
    if (tk && (tk.includes(key) || key.includes(tk))) {
      return d.slug
    }
  }
  return null
}

function escapeHtmlAttr(val: string): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function createMarkdownEngine(options: {
  shareToken?: string
  docIndex?: ReadonlyArray<{ slug: string; title: string }>
  annotateSourceLines?: boolean
}) {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
    typographer: false
  })

  const applySourceLineAttrs = (token: { map?: [number, number] | null; attrSet: (name: string, value: string) => void }) => {
    if (!options.annotateSourceLines || !token.map) return
    token.attrSet('data-source-line', String(token.map[0]))
    token.attrSet('data-source-line-end', String(token.map[1]))
  }

  const formatSourceLineAttrStr = (map?: [number, number] | null): string => {
    if (!options.annotateSourceLines || !map) return ''
    return ` data-source-line="${map[0]}" data-source-line-end="${map[1]}"`
  }

  // 给 H2/H3 注入稳定去重锚点 ID，同时将正文中残留的 H1 降级为 H2 以保证整页单一主 H1
  const usedAnchors = new Map<string, number>()
  const defaultHeadingOpen =
    md.renderer.rules.heading_open ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts))
  const defaultHeadingClose =
    md.renderer.rules.heading_close ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts))

  md.renderer.rules.heading_open = (tokens, idx, opts, env, self) => {
    const token = tokens[idx]
    applySourceLineAttrs(token)
    if (token.tag === 'h1') {
      token.tag = 'h2'
      token.attrJoin('class', 'help-md-demoted-h1')
    }
    if (token.tag === 'h2' || token.tag === 'h3') {
      const inline = tokens[idx + 1]
      const rawTitle = inline?.content || ''
      const base = slugifyAnchor(rawTitle)
      const count = usedAnchors.get(base) ?? 0
      usedAnchors.set(base, count + 1)
      const anchor = count === 0 ? base : `${base}-${count + 1}`
      token.attrSet('id', anchor)
    }
    return defaultHeadingOpen(tokens, idx, opts, env, self)
  }

  md.renderer.rules.heading_close = (tokens, idx, opts, env, self) => {
    const token = tokens[idx]
    if (token.tag === 'h1') {
      token.tag = 'h2'
    }
    return defaultHeadingClose(tokens, idx, opts, env, self)
  }

  // 为所有常规块级节点注入精准源码行号（仅编辑器双栏预览开启）
  if (options.annotateSourceLines) {
    for (const ruleName of [
      'paragraph_open',
      'blockquote_open',
      'list_item_open',
      'tr_open',
      'hr',
      'code_block'
    ] as const) {
      const prevRule =
        md.renderer.rules[ruleName] ||
        ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts))
      md.renderer.rules[ruleName] = (tokens, idx, opts, env, self) => {
        applySourceLineAttrs(tokens[idx])
        return prevRule(tokens, idx, opts, env, self)
      }
    }
  }

  // 给表格包裹横向滚动容器
  md.renderer.rules.table_open = (tokens, idx) =>
    `<div class="help-md-table-wrap"${formatSourceLineAttrStr(tokens[idx].map)}><table>`
  md.renderer.rules.table_close = () => '</table></div>'

  // 代码块带语言标记与复制按钮
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]
    const lang = (token.info || '').trim().split(/\s+/)[0] || ''
    const escaped = md.utils.escapeHtml(token.content)
    const langTag = lang ? `<span class="help-code-lang">${md.utils.escapeHtml(lang)}</span>` : '<span></span>'
    return (
      `<div class="help-code-block"${formatSourceLineAttrStr(token.map)}>` +
      `<div class="help-code-head">${langTag}<button type="button" class="help-code-copy" data-copy-code>复制代码</button></div>` +
      `<pre><code>${escaped}</code></pre>` +
      `</div>`
    )
  }

  // 链接：处理 doc:<slug> 站内文档链、历史 .md 相对断链兜底解析、外部链接新标签打开
  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts))

  md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
    const token = tokens[idx]
    const href = String(token.attrGet('href') || '')

    if (href.startsWith('doc:')) {
      const rest = href.slice(4)
      const [slugPart, hashPart] = rest.split('#')
      const hash = hashPart ? `#${hashPart}` : ''
      if (options.shareToken) {
        token.attrSet('href', `/r/${encodeURIComponent(options.shareToken)}/docs/${encodeURIComponent(slugPart)}${hash}`)
        token.attrSet('data-internal-doc-slug', slugPart)
        if (hashPart) token.attrSet('data-internal-doc-hash', hashPart)
      } else {
        token.attrSet('href', `#doc:${slugPart}`)
        token.attrSet('data-internal-doc-slug', slugPart)
      }
      return defaultLinkOpen(tokens, idx, opts, env, self)
    }

    if (!/^https?:\/\//i.test(href) && !href.startsWith('#') && /\.md(?:#.*)?$/i.test(href)) {
      const matchedSlug = resolveDocIndexSlug(href, options.docIndex)
      if (matchedSlug) {
        const hashPart = href.includes('#') ? href.slice(href.indexOf('#') + 1) : ''
        const hash = hashPart ? `#${hashPart}` : ''
        if (options.shareToken) {
          token.attrSet('href', `/r/${encodeURIComponent(options.shareToken)}/docs/${encodeURIComponent(matchedSlug)}${hash}`)
        } else {
          token.attrSet('href', `#doc:${matchedSlug}`)
        }
        token.attrSet('data-internal-doc-slug', matchedSlug)
        if (hashPart) token.attrSet('data-internal-doc-hash', hashPart)
        return defaultLinkOpen(tokens, idx, opts, env, self)
      }
    }

    if (/^https?:\/\//i.test(href)) {
      token.attrSet('target', '_blank')
      token.attrSet('rel', 'noopener noreferrer')
    }
    return defaultLinkOpen(tokens, idx, opts, env, self)
  }

  // 图片：增加懒加载与灯箱预览钩子
  const defaultImage =
    md.renderer.rules.image ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts))

  md.renderer.rules.image = (tokens, idx, opts, env, self) => {
    const token = tokens[idx]
    token.attrSet('loading', 'lazy')
    token.attrSet('data-help-lightbox', '1')
    return defaultImage(tokens, idx, opts, env, self)
  }

  return md
}

/**
 * 渲染帮助文档 Markdown 为安全 HTML。
 * 支持：
 * - 智能去除与文章 title 同名的首行 `# H1`（避免双 H1）
 * - `@[video:标题](url)` 自定义视频播放器语法
 * - GFM 表格、代码块复制、图片灯箱、历史 `.md` 相对链接智能兜底跳转
 */
export function renderHelpMarkdown(
  rawContent: string,
  options: {
    docTitle?: string
    shareToken?: string
    docIndex?: ReadonlyArray<{ slug: string; title: string }>
    annotateSourceLines?: boolean
  } = {}
): string {
  const normalized = (rawContent || '').replace(/\r\n/g, '\n')
  if (!normalized.trim()) return ''

  // 严格保持原始行号不漂移：智能去重首行同名 H1 时用空行占位而非 splice 删除
  const lines = normalized.split('\n')
  if (options.docTitle) {
    const firstNonEmpty = lines.findIndex((l) => l.trim().length > 0)
    if (firstNonEmpty >= 0) {
      const m = /^#\s+(.+?)\s*#*$/.exec(lines[firstNonEmpty].trim())
      if (m && m[1].trim().toLowerCase() === options.docTitle.trim().toLowerCase()) {
        lines[firstNonEmpty] = ''
      }
    }
  }

  // 原地替换自定义视频语法（不插入额外换行，确保后续所有块的源码行号 100% 精准）
  const videos: Array<{ title: string; url: string; line: number }> = []
  const withPlaceholders = lines
    .map((lineText, lineIdx) =>
      lineText.replace(
        /@\[video(?::([^\]]+))?\]\(([^)\s]+)\)/g,
        (_, rawTitle: string | undefined, rawUrl: string) => {
          const url = (rawUrl || '').trim()
          if (!/^(https?:\/\/|\/)/i.test(url)) return ''
          const idx = videos.length
          videos.push({ title: (rawTitle || '').trim(), url, line: lineIdx })
          return `HELPVIDEOPLACEHOLDER${idx}END`
        }
      )
    )
    .join('\n')

  const md = createMarkdownEngine(options)
  let rendered = md.render(withPlaceholders)

  const buildVideoFigure = (v: { title: string; url: string; line: number }, attrs = '') => {
    const lineAttrs =
      attrs ||
      (options.annotateSourceLines ? ` data-source-line="${v.line}" data-source-line-end="${v.line + 1}"` : '')
    const caption = v.title ? `<figcaption>${escapeHtmlAttr(v.title)}</figcaption>` : ''
    return `<figure class="help-md-video"${lineAttrs}><video controls preload="metadata" playsinline src="${escapeHtmlAttr(v.url)}"></video>${caption}</figure>`
  }

  rendered = rendered.replace(
    /<p([^>]*)>\s*HELPVIDEOPLACEHOLDER(\d+)END\s*<\/p>/g,
    (_, pAttrs: string, idxStr: string) => {
      const v = videos[Number(idxStr)]
      return v ? buildVideoFigure(v, pAttrs) : ''
    }
  )

  rendered = rendered.replace(/HELPVIDEOPLACEHOLDER(\d+)END/g, (_, idxStr: string) => {
    const v = videos[Number(idxStr)]
    return v ? buildVideoFigure(v) : ''
  })

  return DOMPurify.sanitize(rendered, {
    ADD_TAGS: ['video', 'figure', 'figcaption', 'button'],
    ADD_ATTR: [
      'controls',
      'preload',
      'playsinline',
      'target',
      'rel',
      'loading',
      'data-copy-code',
      'data-help-lightbox',
      'data-internal-doc-slug',
      'data-internal-doc-hash',
      'data-source-line',
      'data-source-line-end'
    ]
  })
}

export const HELP_PREVIEW_STORAGE_KEY = 'pm_help_doc_preview_payload_v1'

export interface HelpPreviewPayload {
  title: string
  summary: string
  content: string
  siteName: string
  productLine: string
  customerName: string
  categoryPath: string[]
  shareToken?: string
}
