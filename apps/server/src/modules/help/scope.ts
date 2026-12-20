import type {
  HelpCategoryStatus,
  HelpDocStatus,
  HelpSiteStatus,
  PublicHelpCategoryNodeDTO,
  PublicHelpDocHeadingDTO
} from '@proj-manager/shared'

export interface ScopeSiteLike {
  id: number
  name: string
  productLine: string
  customerName: string
  isGeneral: boolean
  status: HelpSiteStatus
}

export interface ScopeCategoryLike {
  id: number
  siteId: number | null
  parentId: number | null
  name: string
  slug: string
  sortOrder: number
  status: HelpCategoryStatus
  isDefaultOpen: boolean
}

export interface CategoryHierarchyNode {
  id: number
  siteId: number | null
  parentId: number | null
  name?: string
}

/**
 * 计算删除指定站点集合时，按数据库外键 CASCADE 会被级联删除的全部栏目 ID（含多级嵌套子栏目），
 * 以及其中归属其他站点或全局的外部子栏目。
 */
export function analyzeSiteCascadeCategories<T extends CategoryHierarchyNode>(
  categories: readonly T[],
  deletingSiteIds: ReadonlySet<number>
): {
  cascadeCategoryIds: Set<number>
  externalCategories: T[]
} {
  const childrenByParent = new Map<number, T[]>()
  for (const cat of categories) {
    if (cat.parentId !== null) {
      const list = childrenByParent.get(cat.parentId) ?? []
      list.push(cat)
      childrenByParent.set(cat.parentId, list)
    }
  }

  const cascadeCategoryIds = new Set<number>()
  const queue: T[] = []

  for (const cat of categories) {
    if (cat.siteId !== null && deletingSiteIds.has(cat.siteId)) {
      if (!cascadeCategoryIds.has(cat.id)) {
        cascadeCategoryIds.add(cat.id)
        queue.push(cat)
      }
    }
  }

  let head = 0
  while (head < queue.length) {
    const cur = queue[head++]
    const children = childrenByParent.get(cur.id) ?? []
    for (const child of children) {
      if (!cascadeCategoryIds.has(child.id)) {
        cascadeCategoryIds.add(child.id)
        queue.push(child)
      }
    }
  }

  const externalCategories = categories.filter(
    (cat) => cascadeCategoryIds.has(cat.id) && (cat.siteId === null || !deletingSiteIds.has(cat.siteId))
  )

  return { cascadeCategoryIds, externalCategories }
}

export interface ScopeDocLike {
  id: number
  siteId: number | null
  categoryId: number
  title: string
  slug: string
  summary: string
  content: string
  status: HelpDocStatus
  sortOrder: number
  isPinned: boolean
  updatedAt: Date
}

export interface ResolvedPublicDoc extends ScopeDocLike {
  sourceScope: 'SITE' | 'GENERAL' | 'GLOBAL'
  categoryPath: string[]
}

export interface ResolvedPublicTreeNode {
  id: number
  name: string
  slug: string
  isDefaultOpen: boolean
  docs: ResolvedPublicDoc[]
  children: ResolvedPublicTreeNode[]
}

/**
 * 找出每个产品线（忽略大小写）对应的已启用通用基线站点 ID。
 * 优先取显式 isGeneral = true 的最早站点，兜底兼容历史 customerName === '通用版'。
 */
export function getGeneralSiteMap(sites: readonly ScopeSiteLike[]): Map<string, number> {
  const map = new Map<string, number>()
  const sorted = [...sites].sort((a, b) => a.id - b.id)

  for (const s of sorted) {
    if (s.status !== 'ACTIVE' || !s.isGeneral) continue
    const key = s.productLine.trim().toLowerCase()
    if (!map.has(key)) map.set(key, s.id)
  }
  for (const s of sorted) {
    if (s.status !== 'ACTIVE' || s.customerName.trim() !== '通用版') continue
    const key = s.productLine.trim().toLowerCase()
    if (!map.has(key)) map.set(key, s.id)
  }
  return map
}

/**
 * 返回某客户站点可见的站点 ID 列表：[自身ID] 或 [自身ID, 同产线通用基线ID]
 */
export function getSharedSiteIds(
  site: Pick<ScopeSiteLike, 'id' | 'productLine' | 'customerName' | 'isGeneral'>,
  generalMap: ReadonlyMap<string, number>
): number[] {
  if (site.isGeneral || site.customerName.trim() === '通用版') {
    return [site.id]
  }
  const generalId = generalMap.get(site.productLine.trim().toLowerCase())
  if (generalId !== undefined && generalId !== site.id) {
    return [site.id, generalId]
  }
  return [site.id]
}

/**
 * 计算每个通用基线站点会影响到的同产线已启用专版客户名列表
 */
export function getReleaseAudiences(sites: readonly ScopeSiteLike[]): Map<number, string[]> {
  const generalMap = getGeneralSiteMap(sites)
  const audiences = new Map<number, string[]>()
  for (const generalId of generalMap.values()) {
    audiences.set(generalId, [])
  }
  for (const s of sites) {
    if (s.status !== 'ACTIVE') continue
    const shared = getSharedSiteIds(s, generalMap)
    for (const inheritedId of shared.slice(1)) {
      const list = audiences.get(inheritedId)
      if (list) list.push(s.customerName)
    }
  }
  return audiences
}

/**
 * 向上回溯栏目链，返回所需的 siteId 集合（含 null）。若链路中存在缺失、停用或环，返回 null。
 */
export function resolveCategoryRequiredSiteIds(
  categoryId: number,
  categoriesById: ReadonlyMap<number, Pick<ScopeCategoryLike, 'id' | 'siteId' | 'parentId' | 'status'>>
): Set<number | null> | null {
  const required = new Set<number | null>()
  const visited = new Set<number>()
  let cursor: number | null = categoryId

  while (cursor !== null) {
    const cat = categoriesById.get(cursor)
    if (!cat || cat.status !== 'ACTIVE' || visited.has(cursor)) {
      return null
    }
    visited.add(cursor)
    required.add(cat.siteId)
    cursor = cat.parentId
  }
  return required
}

/**
 * 预计算每个栏目允许挂入的发布范围（null 表示全局，其余为 site.id）。
 */
export function computeCategoryAllowedSiteIds(
  categories: readonly ScopeCategoryLike[],
  sites: readonly ScopeSiteLike[]
): Map<number, Array<number | null>> {
  const generalMap = getGeneralSiteMap(sites)
  const categoriesById = new Map(categories.map((c) => [c.id, c]))

  const visibleByTarget = new Map<number | null, Set<number | null>>()
  visibleByTarget.set(null, new Set([null]))
  for (const s of sites) {
    const shared = getSharedSiteIds(s, generalMap)
    visibleByTarget.set(s.id, new Set<number | null>([null, ...shared]))
  }

  const result = new Map<number, Array<number | null>>()
  for (const cat of categories) {
    const required = resolveCategoryRequiredSiteIds(cat.id, categoriesById)
    if (!required) {
      result.set(cat.id, [])
      continue
    }
    const allowed: Array<number | null> = []
    for (const [targetSiteId, visibleSet] of visibleByTarget.entries()) {
      let ok = true
      for (const req of required) {
        if (!visibleSet.has(req)) {
          ok = false
          break
        }
      }
      if (ok) allowed.push(targetSiteId)
    }
    result.set(cat.id, allowed)
  }
  return result
}

/**
 * 校验某文档（发布范围 targetSiteId）是否允许挂到某栏目下
 */
export function docCategoryMatchesScope(
  categoryId: number,
  targetSiteId: number | null,
  categories: readonly ScopeCategoryLike[],
  sites: readonly ScopeSiteLike[]
): boolean {
  const categoriesById = new Map(categories.map((c) => [c.id, c]))
  const required = resolveCategoryRequiredSiteIds(categoryId, categoriesById)
  if (!required) return false

  const allowed = new Set<number | null>([null])
  if (targetSiteId !== null) {
    const targetSite = sites.find((s) => s.id === targetSiteId)
    if (!targetSite) return false
    const generalMap = getGeneralSiteMap(sites)
    for (const id of getSharedSiteIds(targetSite, generalMap)) {
      allowed.add(id)
    }
  }
  for (const req of required) {
    if (!allowed.has(req)) return false
  }
  return true
}

/**
 * 构建某客户站点可见的文档栏目树：
 * - 仅包含启用栏目与已发布文档
 * - 同 slug 覆写优先级：当前站点 (0) > 同产线通用基线 (1) > 全局 (2)
 * - 同优先级按 updatedAt desc, id desc 选最新
 * - 组内文档按 isPinned desc, sortOrder asc, updatedAt desc, id desc 排序
 * - 自动裁掉无已发布文档及无有效子栏目的空分支
 */
export function buildPublicDocTree(
  currentSiteId: number,
  sharedSiteIds: readonly number[],
  allCategories: readonly ScopeCategoryLike[],
  allDocs: readonly ScopeDocLike[]
): { tree: ResolvedPublicTreeNode[]; flatDocs: ResolvedPublicDoc[] } {
  const visibleSiteSet = new Set<number | null>([null, ...sharedSiteIds])

  const activeCategories = allCategories
    .filter((c) => c.status === 'ACTIVE' && visibleSiteSet.has(c.siteId))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)

  const categoriesById = new Map(activeCategories.map((c) => [c.id, c]))
  const reachableCategoryIds = new Set<number>()
  for (const cat of activeCategories) {
    const req = resolveCategoryRequiredSiteIds(cat.id, categoriesById)
    if (req) {
      let ok = true
      for (const r of req) {
        if (!visibleSiteSet.has(r)) {
          ok = false
          break
        }
      }
      if (ok) reachableCategoryIds.add(cat.id)
    }
  }

  const getCategoryPath = (categoryId: number): string[] => {
    const names: string[] = []
    const visited = new Set<number>()
    let cur: number | null = categoryId
    while (cur !== null) {
      if (visited.has(cur)) break
      visited.add(cur)
      const cat = categoriesById.get(cur)
      if (!cat) break
      names.unshift(cat.name)
      cur = cat.parentId
    }
    return names
  }

  const candidateDocs = allDocs
    .filter(
      (d) =>
        d.status === 'PUBLISHED' &&
        reachableCategoryIds.has(d.categoryId) &&
        visibleSiteSet.has(d.siteId)
    )
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id)

  const bestBySlug = new Map<string, { doc: ScopeDocLike; priority: number; sourceScope: 'SITE' | 'GENERAL' | 'GLOBAL' }>()

  for (const doc of candidateDocs) {
    const priority = doc.siteId === currentSiteId ? 0 : doc.siteId !== null ? 1 : 2
    const sourceScope: 'SITE' | 'GENERAL' | 'GLOBAL' =
      priority === 0 ? 'SITE' : priority === 1 ? 'GENERAL' : 'GLOBAL'
    const key = doc.slug.trim().toLowerCase()
    const existing = bestBySlug.get(key)
    if (!existing || priority < existing.priority) {
      bestBySlug.set(key, { doc, priority, sourceScope })
    }
  }

  const resolvedDocs: ResolvedPublicDoc[] = [...bestBySlug.values()]
    .map(({ doc, sourceScope }) => ({
      ...doc,
      sourceScope,
      categoryPath: getCategoryPath(doc.categoryId)
    }))
    .sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
      const diff = b.updatedAt.getTime() - a.updatedAt.getTime()
      return diff !== 0 ? diff : b.id - a.id
    })

  const docsByCat = new Map<number, ResolvedPublicDoc[]>()
  for (const doc of resolvedDocs) {
    const arr = docsByCat.get(doc.categoryId) ?? []
    arr.push(doc)
    docsByCat.set(doc.categoryId, arr)
  }

  const buildBranch = (parentId: number | null): ResolvedPublicTreeNode[] => {
    const nodes: ResolvedPublicTreeNode[] = []
    for (const cat of activeCategories) {
      if (cat.parentId !== parentId) continue
      if (!reachableCategoryIds.has(cat.id)) continue
      const children = buildBranch(cat.id)
      const docs = docsByCat.get(cat.id) ?? []
      if (docs.length === 0 && children.length === 0) continue
      nodes.push({
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        isDefaultOpen: cat.isDefaultOpen,
        docs,
        children
      })
    }
    return nodes
  }

  const tree = buildBranch(null)
  const flatDocs: ResolvedPublicDoc[] = []
  const flatten = (nodes: readonly ResolvedPublicTreeNode[]) => {
    for (const node of nodes) {
      flatDocs.push(...node.docs)
      flatten(node.children)
    }
  }
  flatten(tree)

  return { tree, flatDocs }
}

export function toPublicDocNavTree(nodes: readonly ResolvedPublicTreeNode[]): PublicHelpCategoryNodeDTO[] {
  return nodes.map((n) => ({
    id: n.id,
    name: n.name,
    slug: n.slug,
    isDefaultOpen: n.isDefaultOpen,
    docs: n.docs.map((d) => ({
      id: d.id,
      title: d.title,
      slug: d.slug,
      summary: d.summary,
      isPinned: d.isPinned,
      sortOrder: d.sortOrder,
      sourceScope: d.sourceScope,
      updatedAt: d.updatedAt.toISOString()
    })),
    children: toPublicDocNavTree(n.children)
  }))
}

export function slugifyAnchor(rawTitle: string): string {
  const cleaned = rawTitle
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

/**
 * 提取 Markdown 中的 H2 / H3 标题作为右侧目录锚点（自动忽略围栏代码块内的内容）
 */
export function extractDocHeadings(content: string): PublicHelpDocHeadingDTO[] {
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

export function estimateReadingMinutes(content: string): number {
  const plain = (content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/@\[video[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/[#>*`~\-|_]/g, ' ')
  const cjk = (plain.match(/[\u4e00-\u9fff]/g) || []).length
  const words = (plain.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length
  const minutes = Math.ceil((cjk + words * 1.5) / 380)
  return Math.max(1, minutes)
}

/**
 * 建议下一个默认版本号：v{major}.{month}.{seq}
 */
export function suggestNextReleaseVersion(
  _productLine: string,
  releaseDateStr: string,
  existingVersions: readonly string[]
): string {
  const major = 1
  const matchDate = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec((releaseDateStr || '').trim())
  const month = matchDate ? Number(matchDate[2]) : new Date().getMonth() + 1
  const pattern = new RegExp(`^v${major}\\.${month}\\.(\\d+)(?:\\D.*)?$`, 'i')

  let maxSeq = 0
  for (const raw of existingVersions) {
    const m = pattern.exec((raw || '').trim())
    if (m) {
      const seq = Number(m[1])
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq
    }
  }
  return `v${major}.${month}.${maxSeq + 1}`
}

export function parseHighlightsJson(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v ?? '').trim()).filter(Boolean)
    }
  } catch {
    // ignore malformed json
  }
  return []
}

export function serializeHighlights(items: readonly string[]): string {
  return JSON.stringify(items.map((s) => s.trim()).filter(Boolean))
}

export function stripMarkdownForSearch(content: string): string {
  return (content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
    .replace(/@\[video(?::([^\]]+))?\]\([^)]+\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*`~_\-|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildSearchSnippet(text: string, query: string, maxLen = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const lower = clean.toLowerCase()
  const qLower = query.trim().toLowerCase()
  const idx = qLower ? lower.indexOf(qLower) : -1
  if (idx < 0) {
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
  }
  const start = Math.max(0, idx - Math.floor(maxLen * 0.35))
  const end = Math.min(clean.length, start + maxLen)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end)}${suffix}`
}

const MD_RELATIVE_LINK_RE = /(?<!!)\[([^\]]+)\]\(([^)\s]+?\.md(?:#[^)\s]*)?)\)/gi

export function extractBrokenMdLinks(content: string): string[] {
  const links: string[] = []
  const text = content || ''
  let m: RegExpExecArray | null
  MD_RELATIVE_LINK_RE.lastIndex = 0
  while ((m = MD_RELATIVE_LINK_RE.exec(text)) !== null) {
    const href = m[2].trim()
    if (/^https?:\/\//i.test(href)) continue
    links.push(href)
  }
  return links
}

function normalizeMatchKey(raw: string): string {
  return decodeURIComponentSafe(raw)
    .replace(/#.*$/, '')
    .replace(/\.md$/i, '')
    .split('/')
    .pop()!
    .replace(/^\d+[-_.\s]+/, '')
    .replace(/[\s_-]+/g, '')
    .toLowerCase()
}

function decodeURIComponentSafe(val: string): string {
  try {
    return decodeURIComponent(val)
  } catch {
    return val
  }
}

export function matchMdLinkTarget(
  rawHref: string,
  candidates: readonly { slug: string; title: string }[]
): { slug: string; title: string } | null {
  const targetKey = normalizeMatchKey(rawHref)
  if (!targetKey) return null

  // 1) 精确匹配规范化后的标题或 slug
  for (const c of candidates) {
    if (normalizeMatchKey(c.title) === targetKey || normalizeMatchKey(c.slug) === targetKey) {
      return c
    }
  }
  // 2) 包含匹配（如 04-用户管理.md ↔ 用户管理与权限）
  for (const c of candidates) {
    const titleKey = normalizeMatchKey(c.title)
    if (titleKey && (titleKey.includes(targetKey) || targetKey.includes(titleKey))) {
      return c
    }
  }
  return null
}
