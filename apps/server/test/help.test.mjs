import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import {
  analyzeSiteCascadeCategories,
  buildPublicDocTree,
  computeCategoryAllowedSiteIds,
  docCategoryMatchesScope,
  extractBrokenMdLinks,
  extractDocHeadings,
  getGeneralSiteMap,
  getReleaseAudiences,
  getSharedSiteIds,
  matchMdLinkTarget,
  suggestNextReleaseVersion
} from '../src/modules/help/scope.ts'
import { helpRoutes } from '../src/modules/help/routes.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { buildHelpMarkdownExport } from '../src/modules/help/export-md.ts'
import { buildHelpPdfExport, resolveChineseFontSpec } from '../src/modules/help/export-pdf.ts'

const sampleSites = [
  { id: 1, name: '独立产品', productLine: '独立产品', customerName: '标准客户', isGeneral: false, status: 'ACTIVE' },
  { id: 2, name: '产品线A通用版', productLine: '产品线A', customerName: '通用版', isGeneral: true, status: 'ACTIVE' },
  { id: 3, name: '客户A专版', productLine: '产品线A', customerName: '客户A', isGeneral: false, status: 'ACTIVE' },
  { id: 4, name: '停用客户专版', productLine: '产品线A', customerName: '停用客户', isGeneral: false, status: 'DISABLED' },
  { id: 5, name: 'ERP通用版', productLine: 'ERP', customerName: '通用版', isGeneral: true, status: 'ACTIVE' },
  { id: 6, name: '客户B ERP', productLine: 'ERP', customerName: '客户B', isGeneral: false, status: 'ACTIVE' }
]

test('产线通用基线与受众聚合计算正确', () => {
  const generalMap = getGeneralSiteMap(sampleSites)
  assert.equal(generalMap.get('产品线a'), 2)
  assert.equal(generalMap.get('erp'), 5)
  assert.equal(generalMap.has('独立产品'), false)

  // 通用版自身不重复聚合；专版聚合自身 + 产线通用版
  assert.deepEqual(getSharedSiteIds(sampleSites[1], generalMap), [2])
  assert.deepEqual(getSharedSiteIds(sampleSites[2], generalMap), [3, 2])
  assert.deepEqual(getSharedSiteIds(sampleSites[0], generalMap), [1])

  // 受众名单仅包含已启用的同产线专版
  const audiences = getReleaseAudiences(sampleSites)
  assert.deepEqual(audiences.get(2), ['客户A'])
  assert.deepEqual(audiences.get(5), ['客户B'])
})

test('栏目作用域校验（含祖先链与停用检测）', () => {
  const categories = [
    { id: 10, siteId: null, parentId: null, name: '全局入门', slug: 'intro', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 11, siteId: 2, parentId: 10, name: '产线通用子栏', slug: 'line-gen', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 12, siteId: 3, parentId: 11, name: '客户A专属子栏', slug: 'cust-a-only', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 13, siteId: null, parentId: 10, name: '已停用栏目', slug: 'off', sortOrder: 2, status: 'DISABLED', isDefaultOpen: true }
  ]

  assert.equal(docCategoryMatchesScope(10, null, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(11, null, categories, sampleSites), false)
  assert.equal(docCategoryMatchesScope(11, 2, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(11, 3, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(11, 6, categories, sampleSites), false)
  assert.equal(docCategoryMatchesScope(12, 3, categories, sampleSites), true)
  assert.equal(docCategoryMatchesScope(12, 2, categories, sampleSites), false)
  assert.equal(docCategoryMatchesScope(13, 3, categories, sampleSites), false)

  const allowed = computeCategoryAllowedSiteIds(categories, sampleSites)
  assert.deepEqual(allowed.get(12), [3])
  assert.deepEqual(allowed.get(13), [])
})

test('公开文档树聚合、同 slug 优先级覆写与空栏目裁剪', () => {
  const categories = [
    { id: 1, siteId: null, parentId: null, name: '入门指南', slug: 'start', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true },
    { id: 2, siteId: null, parentId: null, name: '空栏目', slug: 'empty', sortOrder: 2, status: 'ACTIVE', isDefaultOpen: true }
  ]
  const now = new Date('2026-12-14T10:00:00Z')
  const docs = [
    { id: 101, siteId: null, categoryId: 1, title: '全局简介', slug: 'intro', summary: '', content: 'global', status: 'PUBLISHED', sortOrder: 1, isPinned: false, updatedAt: now },
    { id: 102, siteId: 2, categoryId: 1, title: '产品线A通用简介', slug: 'intro', summary: '', content: 'general', status: 'PUBLISHED', sortOrder: 1, isPinned: false, updatedAt: now },
    { id: 103, siteId: 3, categoryId: 1, title: '客户A专属简介', slug: 'intro', summary: '', content: 'custom-a', status: 'PUBLISHED', sortOrder: 1, isPinned: false, updatedAt: now },
    { id: 104, siteId: 2, categoryId: 1, title: '通用操作手册', slug: 'manual', summary: '', content: 'manual', status: 'PUBLISHED', sortOrder: 2, isPinned: true, updatedAt: now },
    { id: 105, siteId: 3, categoryId: 2, title: '草稿不应展示', slug: 'draft-doc', summary: '', content: 'draft', status: 'DRAFT', sortOrder: 1, isPinned: false, updatedAt: now }
  ]

  const { tree, flatDocs } = buildPublicDocTree(3, [3, 2], categories, docs)
  assert.equal(tree.length, 1, '空栏目与仅含草稿的栏目应被自动裁剪')
  assert.equal(flatDocs.length, 2)
  // 置顶文档排在最前
  assert.equal(flatDocs[0].slug, 'manual')
  assert.equal(flatDocs[0].sourceScope, 'GENERAL')
  // 同 slug 按 专版 > 通用 > 全局 覆写
  assert.equal(flatDocs[1].id, 103)
  assert.equal(flatDocs[1].title, '客户A专属简介')
  assert.equal(flatDocs[1].sourceScope, 'SITE')
})

test('版本号建议、目录锚点提取与历史 .md 相对链接匹配', () => {
  assert.equal(suggestNextReleaseVersion('产品线A', '2026-12-14', ['v1.12.1', 'v1.12.3']), 'v1.12.4')
  assert.equal(suggestNextReleaseVersion('独立产品', '2026-12-14', ['v1.12.1']), 'v1.12.2')
  assert.equal(suggestNextReleaseVersion('ERP', '2026-06-01', []), 'v1.6.1')

  const md = [
    '# 标题',
    '## 第一节',
    '```md',
    '## 代码块内不应提取',
    '```',
    '### 子节',
    '## 第一节'
  ].join('\n')
  const headings = extractDocHeadings(md)
  assert.equal(headings.length, 3)
  assert.equal(headings[0].anchor, '第一节')
  assert.equal(headings[1].level, 3)
  assert.equal(headings[2].anchor, '第一节-2')

  const links = extractBrokenMdLinks('参考 [用户管理](04-用户管理.md) 与 [收款](../财务管理/03-收款管理.md) 以及 [外链](https://example.com/a.md)')
  assert.deepEqual(links, ['04-用户管理.md', '../财务管理/03-收款管理.md'])

  const matched = matchMdLinkTarget('../财务管理/03-收款管理.md', [
    { slug: 'user-mgmt', title: '用户管理' },
    { slug: 'fin-receipt', title: '收款管理' }
  ])
  assert.equal(matched?.slug, 'fin-receipt')
})

test('Markdown 与 PDF 整本导出正常输出有效文件内容', async () => {
  const site = { productLine: '产品线A', customerName: '客户A', name: '客户A专版' }
  const tree = [
    {
      id: 1,
      name: '入门指南',
      slug: 'getting-started',
      isDefaultOpen: true,
      docs: [
        {
          id: 10,
          siteId: 3,
          categoryId: 1,
          title: '产品简介',
          slug: 'intro',
          summary: '快速了解系统核心功能',
          content: '# 产品简介\n\n## 功能概览\n\n- 工作台概览\n- 任务巡检\n\n| 模块 | 说明 |\n| --- | --- |\n| 巡检 | 计划与闭环 |\n',
          status: 'PUBLISHED',
          sortOrder: 1,
          isPinned: false,
          updatedAt: new Date('2026-12-14T08:00:00Z'),
          sourceScope: 'SITE',
          categoryPath: ['入门指南']
        }
      ],
      children: []
    }
  ]

  const mdRes = buildHelpMarkdownExport(site, tree)
  assert.equal(mdRes.filename, '产品线A-客户A-help.md')
  assert.ok(mdRes.buffer.toString('utf8').includes('# 产品线A 帮助文档'))
  assert.ok(mdRes.buffer.toString('utf8').includes('工作台概览'))

  const fontSpec = resolveChineseFontSpec()
  assert.ok(fontSpec, '本机应成功解析出支持简体中文的字体（含 .ttc 子字体）')

  const pdfRes = await buildHelpPdfExport(site, tree)
  assert.equal(pdfRes.filename, '产品线A-客户A-help.pdf')
  assert.equal(pdfRes.buffer.subarray(0, 5).toString('ascii'), '%PDF-')
  assert.ok(pdfRes.buffer.length > 10000, '嵌入中文字体子集后的 PDF 体积应大于 10KB')
  const pdfLatin1 = pdfRes.buffer.toString('latin1')
  assert.ok(pdfLatin1.includes('/Subtype /Type0'), 'PDF 必须嵌入 CID Type0 中文字体而非回退 Helvetica')
  assert.equal(pdfLatin1.includes('/BaseFont /Helvetica'), false, 'PDF 不应回退到无中文字符集的 Helvetica')
})

test('P1-1: 删除通用站点时递归检测多级子栏目下外部客户专属文档，单删与批删均阻断级联误删', async () => {
  const sites = [
    { id: 2, name: '产品线A通用版', customerName: '通用版', isGeneral: true },
    { id: 3, name: '客户A专版', customerName: '客户A', isGeneral: false },
    { id: 9, name: '独立测试站点', customerName: '测试客户', isGeneral: false }
  ]
  const categories = [
    { id: 10, siteId: null, parentId: null, name: '全局根栏' },
    { id: 11, siteId: 2, parentId: 10, name: '产线通用一级栏' },
    { id: 12, siteId: 2, parentId: 11, name: '产线通用二级栏' },
    { id: 13, siteId: 3, parentId: 12, name: '客户A三级子栏' },
    { id: 14, siteId: 9, parentId: 10, name: '测试站点独立栏目' }
  ]
  const docs = [
    { id: 101, siteId: 2, categoryId: 11, title: '通用说明' },
    { id: 102, siteId: 3, categoryId: 12, title: '客户A挂在通用二级栏下的专属文档' },
    { id: 103, siteId: 3, categoryId: 13, title: '客户A三级子栏下的专属文档' },
    { id: 104, siteId: 9, categoryId: 14, title: '测试站点自身文档' }
  ]

  // 1) 纯函数子树分析覆盖多级嵌套栏目与外部子栏目
  const analysis = analyzeSiteCascadeCategories(categories, new Set([2]))
  assert.deepEqual([...analysis.cascadeCategoryIds].sort((a, b) => a - b), [11, 12, 13])
  assert.deepEqual(analysis.externalCategories.map((c) => c.id), [13])

  // 2) 路由事务守卫测试（单删 + 批删）
  const filterExternalDocs = (where) => {
    const catIds = new Set(where.categoryId?.in ?? [])
    const excludedSites = new Set(
      where.OR?.find((c) => c.siteId && typeof c.siteId === 'object' && 'notIn' in c.siteId)?.siteId.notIn ?? []
    )
    const includeNull = where.OR?.some((c) => c.siteId === null) ?? false
    return docs.filter((d) => {
      if (!catIds.has(d.categoryId)) return false
      if (d.siteId === null) return includeNull
      return !excludedSites.has(d.siteId)
    })
  }

  const deletedSiteIds = []
  const txClient = {
    helpSite: {
      findUnique: async ({ where }) => sites.find((s) => s.id === where.id) ?? null,
      findMany: async ({ where }) => sites.filter((s) => (where.id?.in ?? []).includes(s.id)),
      delete: async ({ where }) => {
        deletedSiteIds.push(where.id)
        const idx = sites.findIndex((s) => s.id === where.id)
        if (idx >= 0) sites.splice(idx, 1)
        return { id: where.id }
      },
      deleteMany: async ({ where }) => {
        const ids = where.id?.in ?? []
        let count = 0
        for (const id of ids) {
          const idx = sites.findIndex((s) => s.id === id)
          if (idx >= 0) {
            sites.splice(idx, 1)
            deletedSiteIds.push(id)
            count++
          }
        }
        return { count }
      }
    },
    helpDocCategory: {
      findMany: async () => categories.map((c) => ({ ...c }))
    },
    helpDoc: {
      count: async ({ where }) => filterExternalDocs(where).length,
      findMany: async ({ where, take }) =>
        filterExternalDocs(where)
          .slice(0, take ?? 10)
          .map((d) => ({
            ...d,
            site: sites.find((s) => s.id === d.siteId) ?? null
          }))
    }
  }
  const mockPrisma = {
    $transaction: async (fn) => fn(txClient)
  }

  const app = Fastify()
  registerErrorHandler(app)
  app.decorate('requirePermission', () => async () => {})
  app.decorate('requireAnyPermission', () => async () => {})
  await helpRoutes(app, mockPrisma, { skipBackgroundWorkers: true })

  try {
    // 单删通用站点 2 -> 因多级子树下存在客户A文档（102/103），必须返回 409 且未删除
    const singleDel = await app.inject({ method: 'DELETE', url: '/api/help/sites/2' })
    assert.equal(singleDel.statusCode, 409)
    assert.match(singleDel.json().message, /无法删除所选站点/)
    assert.equal(deletedSiteIds.length, 0)
    assert.ok(docs.some((d) => d.id === 102 && d.siteId === 3))

    // 批删 [2, 9]（不含 3） -> 必须返回 409，且站点 9 与 2 均未被删（事务原子性）
    const batchDelBlocked = await app.inject({
      method: 'POST',
      url: '/api/help/sites/batch',
      payload: { ids: [2, 9], action: 'delete' }
    })
    assert.equal(batchDelBlocked.statusCode, 409)
    assert.equal(deletedSiteIds.length, 0)

    // 单删无外部引用的独立站点 9 -> 200 正常删除
    const safeSingleDel = await app.inject({ method: 'DELETE', url: '/api/help/sites/9' })
    assert.equal(safeSingleDel.statusCode, 200)
    assert.deepEqual(deletedSiteIds, [9])

    // 批删 [2, 3]（同时删除通用站点与引用方站点，无第三方外部文档） -> 200 允许删除
    const safeBatchBoth = await app.inject({
      method: 'POST',
      url: '/api/help/sites/batch',
      payload: { ids: [2, 3], action: 'delete' }
    })
    assert.equal(safeBatchBoth.statusCode, 200)
    assert.equal(safeBatchBoth.json().affected, 2)
  } finally {
    await app.close()
  }
})

test('核实项⑤: 删站与并发创建/挂载外部文档按统一锁序(help_sites -> help_doc_categories -> help_docs)串行化，零级联误删', async () => {
  const sites = [
    { id: 2, name: '产品线A通用版', productLine: '产品线A', customerName: '通用版', isGeneral: true, status: 'ACTIVE' },
    { id: 3, name: '客户A专版', productLine: '产品线A', customerName: '客户A', isGeneral: false, status: 'ACTIVE' }
  ]
  const categories = [
    { id: 11, siteId: 2, parentId: null, name: '产线通用栏目', slug: 'line-gen', sortOrder: 1, status: 'ACTIVE', isDefaultOpen: true }
  ]
  const docs = []
  let nextDocId = 200

  // 简易行锁模拟器：精确模拟 MySQL InnoDB 对 help_sites 行的排他锁串行行为
  const siteLocks = new Map()
  async function acquireSiteLocks(txLockSet, ids) {
    const sorted = [...new Set(ids)].sort((a, b) => a - b)
    for (const id of sorted) {
      if (txLockSet.has(id)) continue
      while (siteLocks.has(id)) {
        await siteLocks.get(id)
      }
      let release
      const p = new Promise((r) => {
        release = r
      })
      siteLocks.set(id, p)
      txLockSet.set(id, () => {
        siteLocks.delete(id)
        release()
      })
    }
  }

  let delayOnceOnSiteLock = true
  const sqlOrderLog = []

  const makeTx = () => {
    const heldSiteLocks = new Map()
    const releaseAll = () => {
      for (const fn of heldSiteLocks.values()) fn()
      heldSiteLocks.clear()
    }
    const tx = {
      $queryRaw: async (strings, ...values) => {
        const sql = strings.join('?').replace(/\s+/g, ' ').trim()
        sqlOrderLog.push(sql)
        if (sql.includes('FROM help_sites') && sql.includes('FOR UPDATE')) {
          const flatIds = values.flatMap((v) => (Array.isArray(v?.values) ? v.values : [v])).map(Number)
          await acquireSiteLocks(heldSiteLocks, flatIds)
          if (delayOnceOnSiteLock) {
            delayOnceOnSiteLock = false
            // 让出事件循环以制造真实并发重叠窗口
            await new Promise((r) => setTimeout(r, 25))
          }
          return sites.filter((s) => flatIds.includes(s.id)).map((s) => ({ id: s.id }))
        }
        if (sql.includes('FROM help_doc_categories') && sql.includes('FOR UPDATE')) {
          return categories.map((c) => ({ ...c }))
        }
        if (sql.includes('FROM help_docs') && sql.includes('FOR UPDATE')) {
          const catIds = new Set(values[0]?.values ?? [])
          const delSites = new Set(values[1]?.values ?? [])
          return docs
            .filter((d) => catIds.has(d.categoryId) && (d.siteId === null || !delSites.has(d.siteId)))
            .map((d) => ({ id: d.id }))
        }
        return []
      },
      helpSite: {
        findMany: async () => sites.map((s) => ({ ...s })),
        delete: async ({ where }) => {
          const idx = sites.findIndex((s) => s.id === where.id)
          if (idx >= 0) sites.splice(idx, 1)
          // 模拟数据库 ON DELETE CASCADE：删除站点时级联删除该站点栏目及栏目下全部文档
          const removedCatIds = new Set()
          for (let i = categories.length - 1; i >= 0; i--) {
            if (categories[i].siteId === where.id) {
              removedCatIds.add(categories[i].id)
              categories.splice(i, 1)
            }
          }
          for (let i = docs.length - 1; i >= 0; i--) {
            if (docs[i].siteId === where.id || removedCatIds.has(docs[i].categoryId)) {
              docs.splice(i, 1)
            }
          }
          return { id: where.id }
        }
      },
      helpDocCategory: {
        findMany: async () => categories.map((c) => ({ ...c }))
      },
      helpDoc: {
        findFirst: async ({ where }) =>
          docs.find((d) => d.slug === where.slug && d.siteId === where.siteId) ?? null,
        findMany: async ({ where }) => {
          const ids = new Set(where.id?.in ?? [])
          return docs
            .filter((d) => ids.has(d.id))
            .map((d) => ({ ...d, site: sites.find((s) => s.id === d.siteId) ?? null }))
        },
        create: async ({ data }) => {
          const row = { id: nextDocId++, ...data }
          docs.push(row)
          return row
        }
      }
    }
    return { tx, releaseAll }
  }

  const mockPrisma = {
    $transaction: async (fn) => {
      const { tx, releaseAll } = makeTx()
      try {
        return await fn(tx)
      } finally {
        releaseAll()
      }
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  app.decorate('requirePermission', () => async (request) => {
    request.user = { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  app.decorate('requireAnyPermission', () => async (request) => {
    request.user = { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await helpRoutes(app, mockPrisma, { skipBackgroundWorkers: true })

  try {
    // 场景 A：并发执行「新增客户A专属文档挂载到通用站点 2 的栏目 11」与「删除通用站点 2」
    const [createRes, deleteRes] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/help/docs',
        payload: {
          siteId: 3,
          categoryId: 11,
          title: '客户A并发新建文档',
          slug: 'cust-a-concurrent-doc',
          content: '重要客户文档'
        }
      }),
      app.inject({
        method: 'DELETE',
        url: '/api/help/sites/2'
      })
    ])

    // 严格满足二选一不变量：绝不可出现「文档 201 成功但随后被删站级联删光」
    if (createRes.statusCode === 201) {
      assert.equal(deleteRes.statusCode, 409, '文档先提交时，删站必须被当前读拦截返回 409')
      assert.equal(docs.length, 1, '已成功创建的外部客户文档必须完好无损')
      assert.equal(sites.some((s) => s.id === 2), true)
    } else {
      assert.equal(deleteRes.statusCode, 200, '删站先提交时，文档写入必须失败且不得静默级联蒸发')
      assert.ok([400, 404].includes(createRes.statusCode))
      assert.equal(docs.length, 0)
    }

    assert.ok(sqlOrderLog.some((s) => s.includes('FROM help_sites') && s.includes('FOR UPDATE')))
    assert.ok(sqlOrderLog.some((s) => s.includes('FROM help_doc_categories') && s.includes('FOR UPDATE')))
  } finally {
    await app.close()
  }
})
