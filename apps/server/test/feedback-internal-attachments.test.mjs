import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import multipart from '@fastify/multipart'
import ExcelJS from 'exceljs'
import { encryptAssetSecret } from '../src/lib/crypto.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { putObsObject } from '../src/modules/storage/huawei-obs.ts'
import {
  buildSignedFileProxyUrl,
  buildSignedImageProxyUrl,
  OBS_INTERNAL_AUTH_COOKIE,
  storageRoutes
} from '../src/modules/storage/routes.ts'
import { feedbackRoutes } from '../src/modules/feedback/routes.ts'
import {
  findLeakedInternalAttachments,
  sanitizePublicCustomerReply
} from '../src/modules/feedback/attachment-guard.ts'

test('核实项④-1: 内部备注附件代理路由强制鉴权（未登录 401，Bearer/Cookie 200），公开/客户答复附件不受影响', async () => {
  const obsRecord = {
    id: 1,
    name: 'Test OBS',
    provider: '华为云 OBS',
    enabled: true,
    isPrimary: true,
    endpoint: 'obs.cn-north-4.myhuaweicloud.com',
    bucket: 'test-bucket',
    pathPrefix: 'proj-manager/work-items',
    customDomain: '',
    acl: 'none',
    accessMode: 'proxy',
    accessKeyIdEnc: encryptAssetSecret('TEST_AK_123456'),
    accessKeyIdMask: 'TEST_****56',
    secretKeyEnc: encryptAssetSecret('TEST_SK_SECRET_999'),
    secretKeyMask: 'TE****99',
    lastTestAt: null,
    lastTestOk: null,
    lastTestMessage: null,
    remark: null,
    createdAt: new Date(),
    updatedAt: new Date()
  }

  const mockPrisma = {
    storageObsConfig: {
      findUnique: async ({ where }) => (where.id === 1 ? obsRecord : null),
      findFirst: async () => obsRecord,
      findMany: async () => [obsRecord]
    }
  }

  const fakeObsFiles = new Map([
    [
      'proj-manager/work-items/internal-notes/attachments/202612/secret.pdf',
      { buffer: Buffer.from('%PDF-1.7\nsecret-internal\n%%EOF'), contentType: 'application/pdf', etag: '"e1"' }
    ],
    [
      'proj-manager/work-items/internal-notes/images/202612/secret.png',
      { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), contentType: 'image/png', etag: '"e2"' }
    ],
    [
      'proj-manager/work-items/attachments/202612/public-guide.pdf',
      { buffer: Buffer.from('%PDF-1.7\npublic-reply\n%%EOF'), contentType: 'application/pdf', etag: '"e3"' }
    ],
    [
      'proj-manager/work-items/customer-feedback/kh/attachments/202612/customer.pdf',
      { buffer: Buffer.from('%PDF-1.7\ncustomer-upload\n%%EOF'), contentType: 'application/pdf', etag: '"e4"' }
    ]
  ])

  const app = Fastify()
  registerErrorHandler(app)
  await registerAuthPlugin(app, async (userId) =>
    userId === 1
      ? {
          id: 1,
          username: 'reviewer',
          realName: '评审员',
          role: 'ADMIN',
          isActive: true,
          isSuperAdmin: true,
          roles: [],
          permissions: ['feedback:view', 'feedback:review']
        }
      : null
  )
  await storageRoutes(app, {
    prisma: mockPrisma,
    getObsObject: async (_cfg, key) => {
      const hit = fakeObsFiles.get(key)
      if (!hit) throw new Error(`missing key ${key}`)
      return hit
    }
  })

  try {
    const internalPdfUrl = buildSignedFileProxyUrl(
      1,
      'proj-manager/work-items/internal-notes/attachments/202612/secret.pdf',
      '内部评估机密.pdf'
    )
    const internalImgUrl = buildSignedImageProxyUrl(
      1,
      'proj-manager/work-items/internal-notes/images/202612/secret.png'
    )
    const publicReplyPdfUrl = buildSignedFileProxyUrl(
      1,
      'proj-manager/work-items/attachments/202612/public-guide.pdf',
      '操作指引.pdf'
    )
    const customerSubmittedPdfUrl = buildSignedFileProxyUrl(
      1,
      'proj-manager/work-items/customer-feedback/kh/attachments/202612/customer.pdf',
      '客户报错日志.pdf'
    )

    // 1) 未登录外部客户拿到内部附件有效签名 URL，直接 GET 必须返回 401
    const unauthFile = await app.inject({ method: 'GET', url: internalPdfUrl })
    assert.equal(unauthFile.statusCode, 401)

    const unauthImg = await app.inject({ method: 'GET', url: internalImgUrl })
    assert.equal(unauthImg.statusCode, 401)

    // 2) 已登录内部人员携带 Bearer JWT 可正常访问，且禁止公共缓存
    const validJwt = app.jwt.sign({ id: 1, username: 'reviewer', realName: '评审员', role: 'ADMIN' })
    const authFile = await app.inject({
      method: 'GET',
      url: internalPdfUrl,
      headers: { authorization: `Bearer ${validJwt}` }
    })
    assert.equal(authFile.statusCode, 200)
    assert.equal(authFile.headers['cache-control'], 'private, no-store')
    assert.ok(authFile.body.includes('secret-internal'))

    // 3) 已登录浏览器携带 HttpOnly Cookie 也可正常查看内部截图
    const cookieImg = await app.inject({
      method: 'GET',
      url: internalImgUrl,
      headers: { cookie: `${OBS_INTERNAL_AUTH_COOKIE}=${encodeURIComponent(validJwt)}` }
    })
    assert.equal(cookieImg.statusCode, 200)
    assert.equal(cookieImg.headers['cache-control'], 'private, no-store')

    // 4) 对外答复附件与客户自提交附件无需登录即可正常查看/下载（200）
    const publicReplyRes = await app.inject({ method: 'GET', url: publicReplyPdfUrl })
    assert.equal(publicReplyRes.statusCode, 200)
    assert.ok(publicReplyRes.body.includes('public-reply'))

    const customerRes = await app.inject({ method: 'GET', url: customerSubmittedPdfUrl })
    assert.equal(customerRes.statusCode, 200)
    assert.ok(customerRes.body.includes('customer-upload'))
  } finally {
    await app.close()
  }
})

test('核实项④-2: 反馈写入层拦截内部附件混入 customerReply，且公开查询接口二次兜底脱敏同时保留正当对外附件', async () => {
  const internalScopedPdfUrl = buildSignedFileProxyUrl(
    1,
    'proj-manager/work-items/internal-notes/attachments/202612/cost-sheet.pdf',
    '内部成本核算.pdf'
  )
  const legacyInternalPdfUrl = buildSignedFileProxyUrl(
    1,
    'proj-manager/work-items/attachments/202612/legacy-internal-eval.pdf',
    '历史内部评估.pdf'
  )
  const publicReplyPdfUrl = buildSignedFileProxyUrl(
    1,
    'proj-manager/work-items/attachments/202612/customer-manual.pdf',
    '客户操作指引.pdf'
  )

  // 纯函数校验：即使通过 &download=1 或纯文本粘贴，也能准确识别并剥离内部链接
  assert.equal(
    findLeakedInternalAttachments(
      `请查看 [文件](${internalScopedPdfUrl}&download=1 "pm-file|100")`,
      [null]
    ).length,
    1
  )
  assert.equal(
    findLeakedInternalAttachments(
      `直接粘贴 ${legacyInternalPdfUrl}&download=1`,
      [`内部方案\n[历史内部评估.pdf](${legacyInternalPdfUrl} "pm-file|500")`]
    ).length,
    1
  )
  const sanitized = sanitizePublicCustomerReply(
    `您好，请参考指引\n[内部成本核算.pdf](${internalScopedPdfUrl} "pm-file|100")\n[客户操作指引.pdf](${publicReplyPdfUrl} "pm-file|200")`,
    `内部备注\n[内部成本核算.pdf](${internalScopedPdfUrl} "pm-file|100")`
  )
  assert.ok(sanitized?.includes('您好，请参考指引'))
  assert.ok(sanitized?.includes(publicReplyPdfUrl))
  assert.equal(sanitized?.includes(internalScopedPdfUrl), false)

  const shareToken = 'a'.repeat(32)
  const board = {
    id: 1,
    name: '测试客户',
    code: 'CSYY',
    color: '#2563eb',
    shareEnabled: true,
    shareToken,
    sharePasscode: null,
    allowPublicSubmit: true,
    isArchived: false,
    sections: []
  }

  const items = [
    {
      id: 101,
      boardId: 1,
      sectionId: null,
      seqNo: 1,
      moduleName: '设备台账',
      reporterName: '张老师',
      reporterContact: null,
      reportedAt: new Date('2026-12-17T00:00:00.000Z'),
      type: 'REQ',
      content: '请提供导出说明',
      priority: 'P1',
      status: 'CONFIRMED',
      autoSyncStatus: true,
      plannedReleaseHint: null,
      estimatedDays: null,
      // 模拟历史脏数据：customerReply 里同时含正当对外附件 + 历史泄漏的内部备注附件 + 内部受限路径附件
      customerReply: [
        '已处理，请查看客户操作指引',
        `[客户操作指引.pdf](${publicReplyPdfUrl} "pm-file|200")`,
        `[历史内部评估.pdf](${legacyInternalPdfUrl} "pm-file|500")`,
        `[内部成本核算.pdf](${internalScopedPdfUrl} "pm-file|100")`
      ].join('\n'),
      internalNote: `研发内部评估\n[历史内部评估.pdf](${legacyInternalPdfUrl} "pm-file|500")`,
      releaseId: null,
      source: 'INTERNAL',
      closedAt: null,
      sortOrder: 10,
      createdById: 1,
      createdAt: new Date('2026-12-17T01:00:00.000Z'),
      updatedAt: new Date('2026-12-17T01:00:00.000Z'),
      board: { id: 1, name: '测试客户', code: 'CSKH', color: '#2563eb' },
      section: null,
      release: null,
      createdBy: { id: 1, realName: '管理员' },
      workItemLinks: []
    }
  ]

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    customerFeedbackBoard: {
      findFirst: async ({ where }) => (where.shareToken === shareToken ? board : null),
      findUnique: async ({ where }) => (where.id === 1 ? board : null)
    },
    customerFeedbackItem: {
      findUnique: async ({ where }) => items.find((i) => i.id === where.id) ?? null,
      findMany: async () => items,
      update: async ({ where, data }) => {
        const target = items.find((i) => i.id === where.id)
        Object.assign(target, data, { updatedAt: new Date() })
        return { ...target }
      }
    },
    customerRelease: {
      findMany: async () => []
    },
    customerFeedbackLog: {
      createMany: async () => ({ count: 0 })
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  const reviewerUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['feedback:view', 'feedback:submit', 'feedback:review']
  }
  app.decorate('requirePermission', () => async (request) => {
    request.user = reviewerUser
  })
  app.decorate('requireAnyPermission', () => async (request) => {
    request.user = reviewerUser
  })
  await feedbackRoutes(app, mockPrisma, async () => true)

  try {
    // 1) GET /api/public/feedback/:token 二次兜底脱敏：绝不暴露任何内部附件 URL，正当对外附件完好保留
    const pubRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubRes.statusCode, 200)
    const pubItem = pubRes.json().items[0]
    assert.equal('internalNote' in pubItem, false)
    assert.ok(pubItem.customerReply.includes('已处理，请查看客户操作指引'))
    assert.ok(pubItem.customerReply.includes(publicReplyPdfUrl), '正当对外答复附件必须完整保留')
    assert.equal(pubItem.customerReply.includes(legacyInternalPdfUrl), false, '不得暴露 internalNote 中的附件链接')
    assert.equal(pubItem.customerReply.includes(internalScopedPdfUrl), false, '不得暴露 internal-notes 受限路径链接')

    // 2) PATCH /api/feedback/items/101 将 internal-notes 附件写入 customerReply -> 400 拦截
    const patchInternalScoped = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/101',
      payload: {
        customerReply: `给客户看 [机密](${internalScopedPdfUrl} "pm-file|100")`
      }
    })
    assert.equal(patchInternalScoped.statusCode, 400)
    assert.equal(patchInternalScoped.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')

    // 3) PATCH /api/feedback/items/101 将属于 internalNote 的历史附件粘贴进 customerReply -> 400 拦截
    const patchFromNote = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/101',
      payload: {
        customerReply: `误粘内部附件 ${legacyInternalPdfUrl}&download=1`
      }
    })
    assert.equal(patchFromNote.statusCode, 400)
    assert.equal(patchFromNote.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')

    // 4) PATCH /api/feedback/items/101 写入正当对外答复与对外附件 -> 200 成功
    const patchLegit = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/101',
      payload: {
        customerReply: `已完成，请查收 [客户操作指引.pdf](${publicReplyPdfUrl} "pm-file|200")`
      }
    })
    assert.equal(patchLegit.statusCode, 200)
    assert.ok(patchLegit.json().item.customerReply.includes(publicReplyPdfUrl))
  } finally {
    await app.close()
  }
})

test('缺口①-1 回归: 历史 internalNote 外部链接以纯文本/带参数粘贴到 customerReply 均被 400 拦截并在公开接口与导出脱敏，正常外链零误伤', async () => {
  const oldInternalExtUrl = 'https://obs.example.com/media/old.png'
  const publicOkExtUrl = 'https://obs.example.com/media/public-ok.png'
  const publicProxyImgUrl = buildSignedImageProxyUrl(
    1,
    'proj-manager/work-items/202612/public-ok.png'
  )

  const internalNote = `历史内部截图\n![old](${oldInternalExtUrl})`

  // 1) 纯文本裸链接（带中文句号、带 ?download=1、大小写 host、签名参数）全部被检出
  assert.equal(
    findLeakedInternalAttachments(`请查看 ${oldInternalExtUrl}。`, [internalNote]).length,
    1
  )
  assert.equal(
    findLeakedInternalAttachments(`请查看 ${oldInternalExtUrl}?download=1`, [internalNote]).length,
    1
  )
  assert.equal(
    findLeakedInternalAttachments(
      '请查看 https://OBS.EXAMPLE.COM/media/old.png?Expires=1700000000&Signature=abc123',
      [internalNote]
    ).length,
    1
  )

  // 2) 正常公开外链与公开代理图零误伤
  assert.deepEqual(
    findLeakedInternalAttachments(
      `请参考公开文档 ${publicOkExtUrl} 以及 ![ok](${publicProxyImgUrl})`,
      [internalNote]
    ),
    []
  )

  // 3) 公开脱敏：剔除纯文本泄漏 URL 与 Markdown 块，保留周围文字、句子标点与正常公开链接
  const sanitizedPlain = sanitizePublicCustomerReply(
    `请查看 ${oldInternalExtUrl}。另外参考 ${publicOkExtUrl} 和 ![ok](${publicProxyImgUrl})`,
    internalNote
  )
  assert.ok(sanitizedPlain)
  assert.equal(sanitizedPlain.includes('old.png'), false, '脱敏后绝不可包含 old.png')
  assert.ok(sanitizedPlain.includes('请查看。'), '应保留周围正常文字及句尾标点')
  assert.ok(sanitizedPlain.includes(publicOkExtUrl), '正常公开外链不得被误删')
  assert.ok(sanitizedPlain.includes(publicProxyImgUrl), '正常公开代理图片不得被误删')

  const sanitizedWithQuery = sanitizePublicCustomerReply(
    `补充链接 ${oldInternalExtUrl}?download=1，请知悉`,
    internalNote
  )
  assert.ok(sanitizedWithQuery)
  assert.equal(sanitizedWithQuery.includes('old.png'), false)
  assert.ok(sanitizedWithQuery.includes('请知悉'))

  // 4) 路由级校验：写入拦截 400 + 公开接口脱敏 + 客户同步版导出脱敏
  const shareToken = 'b'.repeat(32)
  const board = {
    id: 2,
    name: '回归测试客户',
    code: 'HGYY',
    color: '#2563eb',
    shareEnabled: true,
    shareToken,
    sharePasscode: null,
    allowPublicSubmit: true,
    isArchived: false,
    sections: []
  }

  const item = {
    id: 201,
    boardId: 2,
    sectionId: null,
    seqNo: 1,
    moduleName: '检验模块',
    reporterName: '李老师',
    reporterContact: null,
    reportedAt: new Date('2026-12-17T00:00:00.000Z'),
    type: 'BUG',
    content: '报表导出核实',
    priority: 'P1',
    status: 'CONFIRMED',
    autoSyncStatus: true,
    plannedReleaseHint: null,
    estimatedDays: null,
    // 历史脏数据：纯文本粘贴了 internalNote 里的外部链接 + 合法公开外链与公开代理图
    customerReply: `请查看 ${oldInternalExtUrl}。合法外链 ${publicOkExtUrl}\n![ok](${publicProxyImgUrl})`,
    internalNote,
    releaseId: null,
    source: 'INTERNAL',
    closedAt: null,
    sortOrder: 10,
    createdById: 1,
    createdAt: new Date('2026-12-17T01:00:00.000Z'),
    updatedAt: new Date('2026-12-17T01:00:00.000Z'),
    board: { id: 2, name: '回归测试客户', code: 'HGKH', color: '#2563eb' },
    section: null,
    release: null,
    createdBy: { id: 1, realName: '管理员' },
    workItemLinks: []
  }

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    customerFeedbackBoard: {
      findFirst: async ({ where }) => (where.shareToken === shareToken ? board : null),
      findUnique: async ({ where }) => (where.id === 2 ? board : null)
    },
    customerFeedbackItem: {
      findUnique: async ({ where }) => (where.id === 201 ? item : null),
      findMany: async () => [item],
      update: async ({ where, data }) => {
        assert.equal(where.id, 201)
        Object.assign(item, data, { updatedAt: new Date() })
        return { ...item }
      }
    },
    customerRelease: {
      findMany: async () => []
    },
    customerFeedbackLog: {
      createMany: async () => ({ count: 0 })
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  const reviewerUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['feedback:view', 'feedback:submit', 'feedback:review']
  }
  app.decorate('requirePermission', () => async (request) => {
    request.user = reviewerUser
  })
  app.decorate('requireAnyPermission', () => async (request) => {
    request.user = reviewerUser
  })
  await feedbackRoutes(app, mockPrisma, async () => true)

  try {
    // 公开列表脱敏
    const pubRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubRes.statusCode, 200)
    const pubReply = pubRes.json().items[0].customerReply
    assert.equal(pubReply.includes('old.png'), false, '公开接口不得包含历史内部外部链接')
    assert.ok(pubReply.includes(publicOkExtUrl), '公开接口必须保留正常外链')
    assert.ok(pubReply.includes(publicProxyImgUrl), '公开接口必须保留正常代理图片')

    // 客户同步版 Excel 导出脱敏
    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/feedback/boards/2/export?mode=customer'
    })
    assert.equal(exportRes.statusCode, 200)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(exportRes.rawPayload)
    const allCellTexts = []
    wb.eachSheet((sheet) => {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          allCellTexts.push(String(cell.text ?? cell.value ?? ''))
        })
      })
    })
    const exportedText = allCellTexts.join('\n')
    assert.equal(exportedText.includes('old.png'), false, '客户同步版导出绝不可包含历史内部外部链接')
    assert.ok(exportedText.includes(publicOkExtUrl), '客户同步版导出应保留合法对外链接')

    // 写入纯文本内部外链 -> 400
    const badPlainPatch = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/201',
      payload: { customerReply: `请查看 ${oldInternalExtUrl}。` }
    })
    assert.equal(badPlainPatch.statusCode, 400)
    assert.equal(badPlainPatch.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')

    // 写入带 ?download=1 的纯文本内部外链 -> 400
    const badQueryPatch = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/201',
      payload: { customerReply: `下载地址：${oldInternalExtUrl}?download=1` }
    })
    assert.equal(badQueryPatch.statusCode, 400)
    assert.equal(badQueryPatch.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')

    // 写入合法公开外链与代理图 -> 200
    const okPatch = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/201',
      payload: {
        customerReply: `请参考公开说明 ${publicOkExtUrl}\n![ok](${publicProxyImgUrl})`
      }
    })
    assert.equal(okPatch.statusCode, 200)
    assert.ok(okPatch.json().item.customerReply.includes(publicOkExtUrl))
    assert.ok(okPatch.json().item.customerReply.includes(publicProxyImgUrl))
  } finally {
    await app.close()
  }
})

function buildMultipartBody(boundary, fieldName, filename, contentType, contentBuffer) {
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8'
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  return Buffer.concat([head, contentBuffer, tail])
}

test('缺口①-2 回归: OBS 内部附件上传（scope=internal）强制发送 x-obs-acl: private 绝不继承 public-read，且非内部上传不回归', async () => {
  const capturedObsRequests = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    capturedObsRequests.push({
      url: String(url),
      method: init?.method,
      headers: { ...(init?.headers || {}) }
    })
    return new Response('', { status: 200 })
  }

  // 主配置故意设为 acl='public-read' + accessMode='public'，验证内部上传绝不继承 public-read 也不返回公网直链
  const publicAclObsRecord = {
    id: 9,
    name: 'Public ACL OBS',
    provider: '华为云 OBS',
    enabled: true,
    isPrimary: true,
    endpoint: 'obs.cn-north-4.myhuaweicloud.com',
    bucket: 'public-bucket',
    pathPrefix: 'proj-manager/work-items',
    customDomain: 'https://cdn.example.com',
    acl: 'public-read',
    accessMode: 'public',
    accessKeyIdEnc: encryptAssetSecret('TEST_AK_999999'),
    accessKeyIdMask: 'TEST_****99',
    secretKeyEnc: encryptAssetSecret('TEST_SK_999999'),
    secretKeyMask: 'TE****99',
    lastTestAt: null,
    lastTestOk: null,
    lastTestMessage: null,
    remark: null,
    createdAt: new Date(),
    updatedAt: new Date()
  }

  const mockPrisma = {
    storageObsConfig: {
      findFirst: async () => publicAclObsRecord,
      findUnique: async () => publicAclObsRecord,
      findMany: async () => [publicAclObsRecord]
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  await app.register(multipart)
  const authedUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['feedback:review']
  }
  app.decorate('authenticate', async (req) => {
    req.user = authedUser
  })
  app.decorate('requirePermission', () => async (req) => {
    req.user = authedUser
  })
  app.decorate('requireAnyPermission', () => async (req) => {
    req.user = authedUser
  })
  await storageRoutes(app, { prisma: mockPrisma })

  // 最小合法 PNG 与最小合法 PDF
  const pngBuf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
  ])
  const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')

  try {
    // 1) POST /api/storage/upload-image?scope=internal -> x-obs-acl 必须为 private 且返回受鉴权代理 URL
    const b1 = '----pm-boundary-1'
    const internalImgRes = await app.inject({
      method: 'POST',
      url: '/api/storage/upload-image?scope=internal',
      headers: { 'content-type': `multipart/form-data; boundary=${b1}` },
      payload: buildMultipartBody(b1, 'file', 'secret.png', 'image/png', pngBuf)
    })
    assert.equal(internalImgRes.statusCode, 201)
    const internalImgBody = internalImgRes.json()
    assert.ok(internalImgBody.key.includes('/internal-notes/images/'))
    assert.ok(
      internalImgBody.url.startsWith('/api/storage/obs/image?'),
      '内部图片必须返回代理路径而非公网直链'
    )
    assert.equal(capturedObsRequests.length, 1)
    assert.equal(
      capturedObsRequests[0].headers['x-obs-acl'],
      'private',
      'scope=internal 图片上传到 OBS 必须强制发送 x-obs-acl: private'
    )
    assert.notEqual(capturedObsRequests[0].headers['x-obs-acl'], 'public-read')

    // 2) POST /api/storage/upload-file?scope=internal -> x-obs-acl 必须为 private 且返回受鉴权代理 URL
    const b2 = '----pm-boundary-2'
    const internalFileRes = await app.inject({
      method: 'POST',
      url: '/api/storage/upload-file?scope=internal',
      headers: { 'content-type': `multipart/form-data; boundary=${b2}` },
      payload: buildMultipartBody(b2, 'file', 'internal-plan.pdf', 'application/pdf', pdfBuf)
    })
    assert.equal(internalFileRes.statusCode, 201)
    const internalFileBody = internalFileRes.json()
    assert.ok(internalFileBody.key.includes('/internal-notes/attachments/'))
    assert.ok(internalFileBody.url.startsWith('/api/storage/obs/file?'))
    assert.equal(capturedObsRequests.length, 2)
    assert.equal(
      capturedObsRequests[1].headers['x-obs-acl'],
      'private',
      'scope=internal 附件上传到 OBS 必须强制发送 x-obs-acl: private'
    )

    // 3) 非内部普通图片上传（不带 scope=internal）继续保持既有 public-read ACL 与公网域名行为
    const b3 = '----pm-boundary-3'
    const publicImgRes = await app.inject({
      method: 'POST',
      url: '/api/storage/upload-image',
      headers: { 'content-type': `multipart/form-data; boundary=${b3}` },
      payload: buildMultipartBody(b3, 'file', 'public.png', 'image/png', pngBuf)
    })
    assert.equal(publicImgRes.statusCode, 201)
    const publicImgBody = publicImgRes.json()
    assert.equal(publicImgBody.key.includes('/internal-notes/'), false)
    assert.ok(publicImgBody.url.startsWith('https://cdn.example.com/'))
    assert.equal(capturedObsRequests.length, 3)
    assert.equal(
      capturedObsRequests[2].headers['x-obs-acl'],
      'public-read',
      '非内部普通图片上传在主配置 acl=public-read 时应保持原有行为'
    )

    // 4) 底层 putObsObject 纵深防御：即使未显式传 acl，只要 key 落在 /internal-notes/ 下也强制 private
    await putObsObject(
      {
        endpoint: 'obs.cn-north-4.myhuaweicloud.com',
        bucket: 'public-bucket',
        accessKeyId: 'TEST_AK',
        secretAccessKey: 'TEST_SK',
        pathPrefix: 'proj-manager/work-items',
        customDomain: '',
        acl: 'public-read'
      },
      {
        key: 'proj-manager/work-items/internal-notes/direct-test.png',
        body: pngBuf,
        contentType: 'image/png'
      }
    )
    assert.equal(capturedObsRequests.length, 4)
    assert.equal(capturedObsRequests[3].headers['x-obs-acl'], 'private')
  } finally {
    globalThis.fetch = origFetch
    await app.close()
  }
})

test('第五轮复验回归: 内部附件链接紧邻中英文标点/查询参数/无空格正文均被 400 拦截并在公开接口与 Excel 脱敏，相似前缀与合法外链零误伤', async () => {
  const oldInternalUrl = 'https://obs.example.com/media/old.png'
  const cjkInternalUrl = 'https://obs.example.com/media/内部图.png'
  const legacyProxyInternalUrl = '/api/storage/obs/image?cid=1&key=fb/a.png'
  const internalScopedProxyUrl = '/api/storage/obs/file?cid=1&key=fb/internal-notes/sec.png'
  const publicOkUrl = 'https://obs.example.com/media/public.png'
  const publicCommaPathUrl = 'https://obs.example.com/a,b/public.png'
  const publicHelpUrl = 'https://example.com/help'

  const internalNote = `![old](${oldInternalUrl})`
  const richInternalNote = [
    `![old](${oldInternalUrl})`,
    `![内部图](${cjkInternalUrl})`,
    `![历史代理图](${legacyProxyInternalUrl})`
  ].join('\n')

  // 1) 纯函数矩阵：全覆盖英文标点、中文标点、查询参数/片段、无空格中文正文、代理路径、非 ASCII 文件名
  const leakCases = [
    { input: `请查看 ${oldInternalUrl},谢谢`, expectedKeep: ['请查看', ',谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl},thanks`, expectedKeep: ['请查看', ',thanks'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl};下一条`, expectedKeep: ['请查看', ';下一条'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}:说明`, expectedKeep: ['请查看', ':说明'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}!注意`, expectedKeep: ['请查看', '!注意'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}?`, expectedKeep: ['请查看', '?'], forbiddenToken: 'old.png' },
    { input: `请查看 (${oldInternalUrl})谢谢`, expectedKeep: ['请查看', '谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 [${oldInternalUrl}]说明`, expectedKeep: ['请查看', '说明'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}.谢谢`, expectedKeep: ['请查看', '.谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}，谢谢`, expectedKeep: ['请查看', '，谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}。谢谢`, expectedKeep: ['请查看', '。谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}、谢谢`, expectedKeep: ['请查看', '、谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}；谢谢`, expectedKeep: ['请查看', '；谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}：说明`, expectedKeep: ['请查看', '：说明'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}！`, expectedKeep: ['请查看', '！'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}？`, expectedKeep: ['请查看', '？'], forbiddenToken: 'old.png' },
    { input: `请查看（${oldInternalUrl}）`, expectedKeep: ['请查看', '（', '）'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}?download=1,谢谢`, expectedKeep: ['请查看', ',谢谢'], forbiddenToken: 'old.png' },
    {
      input: `请查看 ${oldInternalUrl}?X-Obs-Signature=abc&Expires=999;next`,
      expectedKeep: ['请查看', ';next'],
      forbiddenToken: 'old.png'
    },
    {
      input: `请查看 ${oldInternalUrl}?X-Obs-Signature=abc&Expires=123,谢谢`,
      expectedKeep: ['请查看', ',谢谢'],
      forbiddenToken: 'old.png'
    },
    { input: `请查看 ${oldInternalUrl}?a=1;next`, expectedKeep: ['请查看', ';next'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}#section,谢谢`, expectedKeep: ['请查看', ',谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}谢谢`, expectedKeep: ['请查看', '谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}请看`, expectedKeep: ['请查看', '请看'], forbiddenToken: 'old.png' },
    { input: `请查看 ${oldInternalUrl}?download=1谢谢`, expectedKeep: ['请查看', '谢谢'], forbiddenToken: 'old.png' },
    { input: `请查看 ${cjkInternalUrl},谢谢`, expectedKeep: ['请查看', ',谢谢'], forbiddenToken: '内部图.png' },
    { input: `请查看 ${cjkInternalUrl}谢谢`, expectedKeep: ['请查看', '谢谢'], forbiddenToken: '内部图.png' },
    {
      input: `请查看 ${internalScopedProxyUrl},谢谢`,
      expectedKeep: ['请查看', ',谢谢'],
      forbiddenToken: 'internal-notes'
    },
    {
      input: `请查看 ${legacyProxyInternalUrl}&download=1,谢谢`,
      expectedKeep: ['请查看', ',谢谢'],
      forbiddenToken: 'fb/a.png'
    }
  ]

  for (const tc of leakCases) {
    const leaked = findLeakedInternalAttachments(tc.input, [richInternalNote])
    assert.ok(leaked.length > 0, `应检出泄漏内部链接: ${tc.input}`)
    const sanitized = sanitizePublicCustomerReply(tc.input, richInternalNote)
    assert.ok(sanitized, `脱敏后应保留周围正文: ${tc.input}`)
    assert.equal(sanitized.includes(tc.forbiddenToken), false, `脱敏后绝不可残留 ${tc.forbiddenToken}: ${sanitized}`)
    for (const keep of tc.expectedKeep) {
      assert.ok(sanitized.includes(keep), `脱敏后应完整保留 "${keep}"，实际结果: "${sanitized}"`)
    }
  }

  // 2) 严格正常对照组（防误伤）：前缀相似的合法公开链接、公开外链+逗号正文、含逗号路径的公开外链
  const safeCases = [
    `请查看 ${oldInternalUrl}2`,
    `请查看 ${oldInternalUrl}.bak`,
    `请查看 ${oldInternalUrl}-v2.png`,
    `请查看 ${oldInternalUrl}_public.png`,
    `请查看 ${oldInternalUrl}/sub.png`,
    `请查看 ${publicOkUrl},谢谢`,
    `请查看 ${publicHelpUrl},欢迎查看`,
    `请查看 ${publicCommaPathUrl}`,
    '请查看 https://cdn.example.com/a,b/public.png'
  ]

  for (const safeText of safeCases) {
    assert.deepEqual(
      findLeakedInternalAttachments(safeText, [richInternalNote]),
      [],
      `正常公开链接绝不能误判为泄漏: ${safeText}`
    )
    assert.equal(
      sanitizePublicCustomerReply(safeText, richInternalNote),
      safeText,
      `正常公开链接绝不能被误删或截断: ${safeText}`
    )
  }

  // 3) 混合文本（同时含泄漏内部链接 `,谢谢` 与合法公开链接，以及逗号直接拼接多 URL）
  const mixedText = `请查看 ${oldInternalUrl},谢谢；另请参考公开说明 ${publicOkUrl},谢谢 以及 ${publicCommaPathUrl}`
  assert.equal(findLeakedInternalAttachments(mixedText, [internalNote]).length, 1)
  const sanitizedMixed = sanitizePublicCustomerReply(mixedText, internalNote)
  assert.ok(sanitizedMixed)
  assert.equal(sanitizedMixed.includes('old.png'), false)
  assert.ok(sanitizedMixed.includes('请查看'))
  assert.ok(sanitizedMixed.includes(',谢谢'))
  assert.ok(sanitizedMixed.includes(`${publicOkUrl},谢谢`))
  assert.ok(sanitizedMixed.includes(publicCommaPathUrl))

  const commaJoinedUrls = `请看 ${publicOkUrl},${oldInternalUrl},谢谢`
  assert.equal(findLeakedInternalAttachments(commaJoinedUrls, [internalNote]).length, 1)
  const sanitizedCommaJoined = sanitizePublicCustomerReply(commaJoinedUrls, internalNote)
  assert.ok(sanitizedCommaJoined)
  assert.equal(sanitizedCommaJoined.includes('old.png'), false)
  assert.ok(sanitizedCommaJoined.includes(publicOkUrl))
  assert.ok(sanitizedCommaJoined.includes(',谢谢'))

  // 4) 路由级端到端回归（沿用真实 Fastify app.inject + ExcelJS 回读校验）
  const shareToken = 'c'.repeat(32)
  const board = {
    id: 2,
    name: '第五轮复验客户',
    code: 'DWL',
    color: '#2563eb',
    shareEnabled: true,
    shareToken,
    sharePasscode: null,
    allowPublicSubmit: true,
    isArchived: false,
    sections: []
  }

  const item = {
    id: 301,
    boardId: 2,
    sectionId: null,
    seqNo: 1,
    moduleName: '统计报表',
    reporterName: '王老师',
    reporterContact: null,
    reportedAt: new Date('2026-12-17T00:00:00.000Z'),
    type: 'BUG',
    content: '复验内部链接紧跟逗号正文泄露场景',
    priority: 'P1',
    status: 'CONFIRMED',
    autoSyncStatus: true,
    plannedReleaseHint: null,
    estimatedDays: null,
    // 精确复现测试工程师场景：历史脏数据中紧跟英文逗号与中文正文
    customerReply: `请查看 ${oldInternalUrl},谢谢`,
    internalNote,
    releaseId: null,
    source: 'INTERNAL',
    closedAt: null,
    sortOrder: 10,
    createdById: 1,
    createdAt: new Date('2026-12-17T01:00:00.000Z'),
    updatedAt: new Date('2026-12-17T01:00:00.000Z'),
    board: { id: 2, name: '第五轮复验客户', code: 'DWL', color: '#2563eb' },
    section: null,
    release: null,
    createdBy: { id: 1, realName: '管理员' },
    workItemLinks: []
  }

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    customerFeedbackBoard: {
      findFirst: async ({ where }) => (where.shareToken === shareToken ? board : null),
      findUnique: async ({ where }) => (where.id === 2 ? board : null)
    },
    customerFeedbackItem: {
      findUnique: async ({ where }) => (where.id === 301 ? item : null),
      findMany: async () => [item],
      update: async ({ where, data }) => {
        assert.equal(where.id, 301)
        Object.assign(item, data, { updatedAt: new Date() })
        return { ...item }
      }
    },
    customerRelease: {
      findMany: async () => []
    },
    customerFeedbackLog: {
      createMany: async () => ({ count: 0 })
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  const reviewerUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['feedback:view', 'feedback:submit', 'feedback:review']
  }
  app.decorate('requirePermission', () => async (request) => {
    request.user = reviewerUser
  })
  app.decorate('requireAnyPermission', () => async (request) => {
    request.user = reviewerUser
  })
  await feedbackRoutes(app, mockPrisma, async () => true)

  const readExportedCellTexts = async () => {
    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/feedback/boards/2/export?mode=customer'
    })
    assert.equal(exportRes.statusCode, 200)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(exportRes.rawPayload)
    const allCellTexts = []
    wb.eachSheet((sheet) => {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          allCellTexts.push(String(cell.text ?? cell.value ?? ''))
        })
      })
    })
    return allCellTexts.join('\n')
  }

  try {
    // 4-1) 精确复现场景：历史脏数据经公开 GET 脱敏（不含 old.png 且保留 请查看 与 ,谢谢）
    const pubDirtyRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubDirtyRes.statusCode, 200)
    const pubDirtyReply = pubDirtyRes.json().items[0].customerReply
    assert.equal(pubDirtyReply.includes('old.png'), false, '公开 GET 不得保留 old.png')
    assert.ok(pubDirtyReply.includes('请查看'), '公开 GET 应保留前缀正文')
    assert.ok(pubDirtyReply.includes(',谢谢'), '公开 GET 应保留紧邻的 ,谢谢')

    // 4-2) 精确复现场景：客户版 Excel 导出经 ExcelJS 实际回读校验
    const exportedDirtyText = await readExportedCellTexts()
    assert.equal(exportedDirtyText.includes('old.png'), false, '客户版 Excel 不得保留 old.png')
    assert.ok(exportedDirtyText.includes('请查看'), '客户版 Excel 应保留前缀正文')
    assert.ok(exportedDirtyText.includes(',谢谢'), '客户版 Excel 应保留紧邻的 ,谢谢')

    // 4-3) 混合历史脏数据（内部泄露链接 `,谢谢` + 正常公开链接 + 含逗号路径公开链接）经公开 GET 与 Excel 导出验证
    item.customerReply = mixedText
    const pubMixedRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubMixedRes.statusCode, 200)
    const pubMixedReply = pubMixedRes.json().items[0].customerReply
    assert.equal(pubMixedReply.includes('old.png'), false)
    assert.ok(pubMixedReply.includes('请查看'))
    assert.ok(pubMixedReply.includes(',谢谢'))
    assert.ok(pubMixedReply.includes(`${publicOkUrl},谢谢`))
    assert.ok(pubMixedReply.includes(publicCommaPathUrl))

    const exportedMixedText = await readExportedCellTexts()
    assert.equal(exportedMixedText.includes('old.png'), false)
    assert.ok(exportedMixedText.includes('请查看'))
    assert.ok(exportedMixedText.includes(',谢谢'))
    assert.ok(exportedMixedText.includes(`${publicOkUrl},谢谢`))
    assert.ok(exportedMixedText.includes(publicCommaPathUrl))

    // 4-4) PATCH 拦截矩阵：精确复现 `,谢谢` 及多种标点/查询参数/无空格中文/代理链接变体均返回 400
    const forbiddenPatchReplies = [
      `请查看 ${oldInternalUrl},谢谢`,
      `请查看 ${oldInternalUrl},thanks`,
      `请查看 ${oldInternalUrl};下一条`,
      `请查看 ${oldInternalUrl}:说明`,
      `请查看 ${oldInternalUrl}?download=1,谢谢`,
      `请查看 ${oldInternalUrl}?X-Obs-Signature=abc&Expires=999;next`,
      `请查看 ${oldInternalUrl}谢谢`,
      `请查看 ${internalScopedProxyUrl},谢谢`
    ]
    for (const badReply of forbiddenPatchReplies) {
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/feedback/items/301',
        payload: { customerReply: badReply }
      })
      assert.equal(res.statusCode, 400, `PATCH 必须拦截泄漏答复: ${badReply}`)
      assert.equal(res.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')
    }

    // 4-5) batch-update 同样走统一边界拦截
    const batchBadRes = await app.inject({
      method: 'POST',
      url: '/api/feedback/items/batch-update',
      payload: {
        ids: [301],
        data: { customerReply: `请查看 ${oldInternalUrl},谢谢` }
      }
    })
    assert.equal(batchBadRes.statusCode, 400)
    assert.equal(batchBadRes.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')

    // 4-6) 正常对照组写入 PATCH 返回 200，并在公开 GET 与客户版 Excel 中完整保留（零误伤）
    const allowedReply = [
      `版本1 ${oldInternalUrl}2`,
      `备份 ${oldInternalUrl}.bak`,
      `新版 ${oldInternalUrl}-v2.png`,
      `子路径 ${oldInternalUrl}/sub.png`,
      `公开图 ${publicOkUrl},谢谢`,
      `含逗号路径 ${publicCommaPathUrl}`
    ].join('\n')

    const okPatchRes = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/301',
      payload: { customerReply: allowedReply }
    })
    assert.equal(okPatchRes.statusCode, 200)
    assert.equal(okPatchRes.json().item.customerReply, allowedReply)

    const pubSafeRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubSafeRes.statusCode, 200)
    assert.equal(pubSafeRes.json().items[0].customerReply, allowedReply)

    const exportedSafeText = await readExportedCellTexts()
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}2`))
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}.bak`))
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}-v2.png`))
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}/sub.png`))
    assert.ok(exportedSafeText.includes(`${publicOkUrl},谢谢`))
    assert.ok(exportedSafeText.includes(publicCommaPathUrl))
  } finally {
    await app.close()
  }
})

test('第六轮复验回归: Markdown 文案/alt/标题内部链接全面拦截脱敏 + 独立中文公开路径零误伤（Fastify + ExcelJS 全链路）', async () => {
  const oldInternalUrl = 'https://obs.example.com/media/old.png'
  const legacyProxyInternalUrl = '/api/storage/obs/file?cid=1&key=public/old.png'
  const internalScopedProxyUrl = '/api/storage/obs/file?cid=1&key=fb/internal-notes/a.png'
  const publicUrl = 'https://example.com/public'
  const publicImgUrl = 'https://example.com/public.png'

  const internalNote = `![old](${oldInternalUrl})`
  const richInternalNote = [internalNote, `[历史代理](${legacyProxyInternalUrl})`].join('\n')

  // 1) Markdown 文案 / alt / 标题 / 嵌套链接 / 转义引号 / 代理路径泄漏纯函数矩阵
  const markdownLeakCases = [
    {
      input: `[请查看 ${oldInternalUrl}](${publicUrl})`,
      expectedExact: `[请查看](${publicUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: ['请查看', publicUrl]
    },
    {
      input: `[下载](${publicUrl} "${oldInternalUrl}")`,
      expectedExact: `[下载](${publicUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: [`[下载](${publicUrl})`]
    },
    {
      input: `[下载](${publicUrl} "说明 ${oldInternalUrl}")`,
      expectedExact: `[下载](${publicUrl} "说明")`,
      forbiddenToken: 'old.png',
      expectedKeep: ['下载', publicUrl, '"说明"']
    },
    {
      input: `[下载](${publicUrl} '说明 ${oldInternalUrl},谢谢')`,
      expectedExact: `[下载](${publicUrl} '说明,谢谢')`,
      forbiddenToken: 'old.png',
      expectedKeep: ['下载', publicUrl, '说明,谢谢']
    },
    {
      input: `[下载](${publicUrl} (${oldInternalUrl}))`,
      expectedExact: `[下载](${publicUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: [`[下载](${publicUrl})`]
    },
    {
      input: `[下载](${publicUrl} (说明 ${oldInternalUrl}))`,
      expectedExact: `[下载](${publicUrl} (说明))`,
      forbiddenToken: 'old.png',
      expectedKeep: ['下载', publicUrl, '(说明)']
    },
    {
      input: `[下载](${publicUrl} "说明 \\"${oldInternalUrl}\\"")`,
      forbiddenToken: 'old.png',
      expectedKeep: ['下载', publicUrl, '说明']
    },
    {
      input: `[请查看 ${oldInternalUrl}](<${publicUrl}> "说明 ${oldInternalUrl}")`,
      expectedExact: `[请查看](<${publicUrl}> "说明")`,
      forbiddenToken: 'old.png',
      expectedKeep: ['请查看', `<${publicUrl}>`, '"说明"']
    },
    {
      input: `[${oldInternalUrl}](${publicUrl})`,
      expectedExact: `[查看链接](${publicUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: [publicUrl]
    },
    {
      input: `![${oldInternalUrl}](${publicImgUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: [publicImgUrl]
    },
    {
      input: `![${oldInternalUrl}](${publicImgUrl} "${oldInternalUrl}")`,
      expectedExact: `![](${publicImgUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: [`![](${publicImgUrl})`]
    },
    {
      input: `![说明 ${oldInternalUrl}](${publicImgUrl} "图 ${oldInternalUrl}")`,
      expectedExact: `![说明](${publicImgUrl} "图")`,
      forbiddenToken: 'old.png',
      expectedKeep: ['说明', publicImgUrl, '"图"']
    },
    {
      input: `[![说明 ${oldInternalUrl}](${publicImgUrl} "图 ${oldInternalUrl}")](${publicUrl})`,
      expectedExact: `[![说明](${publicImgUrl} "图")](${publicUrl})`,
      forbiddenToken: 'old.png',
      expectedKeep: ['说明', publicImgUrl, publicUrl]
    },
    {
      input: `[看图 ${internalScopedProxyUrl}](${publicUrl})`,
      expectedExact: `[看图](${publicUrl})`,
      forbiddenToken: 'internal-notes',
      expectedKeep: ['看图', publicUrl]
    },
    {
      input: `[下载](${publicUrl} "附件 ${internalScopedProxyUrl}")`,
      expectedExact: `[下载](${publicUrl} "附件")`,
      forbiddenToken: 'internal-notes',
      expectedKeep: ['下载', publicUrl, '"附件"']
    },
    {
      input: `[说明 ${oldInternalUrl}](/api/storage/obs/file?cid=1&key=public/guide.pdf)`,
      forbiddenToken: 'old.png',
      expectedKeep: ['说明', '/api/storage/obs/file?cid=1&key=public/guide.pdf']
    }
  ]

  for (const tc of markdownLeakCases) {
    const leaked = findLeakedInternalAttachments(tc.input, [richInternalNote])
    assert.ok(leaked.length > 0, `Markdown 文案/alt/标题泄漏必须被检出: ${tc.input}`)
    const sanitized = sanitizePublicCustomerReply(tc.input, richInternalNote)
    assert.ok(sanitized, `脱敏后应保留合法链接与正文: ${tc.input}`)
    assert.equal(sanitized.includes(tc.forbiddenToken), false, `脱敏后不得残留 ${tc.forbiddenToken}: ${sanitized}`)
    assert.equal(/\s""\)/.test(sanitized), false, `空双引号 title 不得残留: ${sanitized}`)
    if (tc.expectedExact) {
      assert.equal(sanitized, tc.expectedExact, `脱敏输出应精确匹配: ${tc.input}`)
    }
    for (const keep of tc.expectedKeep) {
      assert.ok(sanitized.includes(keep), `脱敏后应保留 "${keep}"，实际: "${sanitized}"`)
    }
  }

  // 2) 独立中文公开路径 + 合法 Markdown 正常对照组（零误伤、零截断）
  const chinesePublicPathCases = [
    `${oldInternalUrl}公开版/说明.pdf`,
    `${oldInternalUrl}公开版.pdf`,
    `${oldInternalUrl}中文目录/a.png`,
    `${oldInternalUrl}中文-v2/指南.docx`,
    `${oldInternalUrl}中文_pub`,
    `${oldInternalUrl}公开版?v=1`,
    `${oldInternalUrl}公开版?download=1`,
    `${oldInternalUrl}公开版#p1`,
    `请查看 ${oldInternalUrl}公开版/说明.pdf,谢谢`,
    '/api/storage/obs/file?cid=1&key=public/old.png公开版/说明.pdf',
    '/api/storage/obs/file?cid=1&key=public/old.png公开版.pdf',
    '/api/storage/obs/file?cid=1&key=public/old.png公开版#p1',
    `[查看公开文档](${publicUrl} "说明文档 https://example.com/guide.pdf")`,
    '![公开图](https://obs.example.com/media/public.png "公开标题")'
  ]

  for (const safeInput of chinesePublicPathCases) {
    assert.deepEqual(
      findLeakedInternalAttachments(safeInput, [richInternalNote]),
      [],
      `独立中文公开路径与合法 Markdown 绝不能误判: ${safeInput}`
    )
    assert.equal(
      sanitizePublicCustomerReply(safeInput, richInternalNote),
      safeInput,
      `独立中文公开路径与合法 Markdown 绝不能被截断或改写: ${safeInput}`
    )
  }

  // 粘连中文正文继续保持精确拦截与脱敏
  const gluedChineseLeakCases = [
    { input: `请查看 ${oldInternalUrl}谢谢`, keep: ['请查看', '谢谢'] },
    { input: `请查看 ${oldInternalUrl}请查收，感谢`, keep: ['请查看', '请查收，感谢'] },
    { input: `请查看 ${oldInternalUrl}?download=1谢谢`, keep: ['请查看', '谢谢'] }
  ]
  for (const tc of gluedChineseLeakCases) {
    assert.ok(findLeakedInternalAttachments(tc.input, [internalNote]).length > 0, `粘连中文正文必须拦截: ${tc.input}`)
    const sanitized = sanitizePublicCustomerReply(tc.input, internalNote)
    assert.ok(sanitized)
    assert.equal(sanitized.includes('old.png'), false)
    for (const k of tc.keep) assert.ok(sanitized.includes(k))
  }

  // 3) 路由级全链路验证：Fastify PATCH + 公开 GET + ExcelJS 回读客户版 Excel
  const shareToken = 'd'.repeat(32)
  const board = {
    id: 3,
    name: '第六轮复验客户',
    code: 'DLIU',
    color: '#2563eb',
    shareEnabled: true,
    shareToken,
    sharePasscode: null,
    allowPublicSubmit: true,
    isArchived: false,
    sections: []
  }

  const item = {
    id: 401,
    boardId: 3,
    sectionId: null,
    seqNo: 1,
    moduleName: '附件保护',
    reporterName: '赵老师',
    reporterContact: null,
    reportedAt: new Date('2026-12-18T00:00:00.000Z'),
    type: 'BUG',
    content: '第六轮回归复验 Markdown 文案/标题漏检与中文公开路径误拦',
    priority: 'P1',
    status: 'CONFIRMED',
    autoSyncStatus: true,
    plannedReleaseHint: null,
    estimatedDays: null,
    customerReply: [
      `[请查看 ${oldInternalUrl}](${publicUrl})`,
      `[下载](${publicUrl} "${oldInternalUrl}")`,
      `[下载](${publicUrl} '说明 ${oldInternalUrl},谢谢')`,
      `![说明 ${oldInternalUrl}](${publicImgUrl} "图 ${oldInternalUrl}")`,
      `[看图 ${internalScopedProxyUrl}](${publicUrl})`
    ].join('\n'),
    internalNote: richInternalNote,
    releaseId: null,
    source: 'INTERNAL',
    closedAt: null,
    sortOrder: 10,
    createdById: 1,
    createdAt: new Date('2026-12-18T00:00:00.000Z'),
    updatedAt: new Date('2026-12-18T00:00:00.000Z'),
    board: { id: 3, name: '第六轮复验客户', code: 'DLIU', color: '#2563eb' },
    section: null,
    release: null,
    createdBy: { id: 1, realName: '管理员' },
    workItemLinks: []
  }

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    customerFeedbackBoard: {
      findFirst: async ({ where }) => (where.shareToken === shareToken ? board : null),
      findUnique: async ({ where }) => (where.id === 3 ? board : null)
    },
    customerFeedbackItem: {
      findUnique: async ({ where }) => (where.id === 401 ? item : null),
      findMany: async () => [item],
      update: async ({ where, data }) => {
        assert.equal(where.id, 401)
        Object.assign(item, data, { updatedAt: new Date() })
        return { ...item }
      }
    },
    customerRelease: {
      findMany: async () => []
    },
    customerFeedbackLog: {
      createMany: async () => ({ count: 0 })
    }
  }

  const app = Fastify()
  registerErrorHandler(app)
  const reviewerUser = {
    id: 1,
    username: 'admin',
    realName: '管理员',
    role: 'ADMIN',
    isSuperAdmin: true,
    permissions: ['feedback:view', 'feedback:submit', 'feedback:review']
  }
  app.decorate('requirePermission', () => async (request) => {
    request.user = reviewerUser
  })
  app.decorate('requireAnyPermission', () => async (request) => {
    request.user = reviewerUser
  })
  await feedbackRoutes(app, mockPrisma, async () => true)

  const readExportedCellTexts = async () => {
    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/feedback/boards/3/export?mode=customer'
    })
    assert.equal(exportRes.statusCode, 200)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(exportRes.rawPayload)
    const allCellTexts = []
    wb.eachSheet((sheet) => {
      sheet.eachRow((row) => {
        row.eachCell((cell) => {
          allCellTexts.push(String(cell.text ?? cell.value ?? ''))
        })
      })
    })
    return allCellTexts.join('\n')
  }

  try {
    // 3-1) 历史脏数据：Markdown 文案/alt/标题含内部 URL -> 公开 GET 与客户版 Excel 彻底剔除并保留合法链接与说明
    const pubDirtyRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubDirtyRes.statusCode, 200)
    const pubDirtyReply = pubDirtyRes.json().items[0].customerReply
    assert.equal(pubDirtyReply.includes('old.png'), false, '公开 GET 不得残留 old.png')
    assert.equal(pubDirtyReply.includes('internal-notes'), false, '公开 GET 不得残留 internal-notes')
    assert.equal(pubDirtyReply.includes('""'), false, '公开 GET 不得残留空 title 引号')
    assert.ok(pubDirtyReply.includes(`[请查看](${publicUrl})`))
    assert.ok(pubDirtyReply.includes(`[下载](${publicUrl})`))
    assert.ok(pubDirtyReply.includes(`[下载](${publicUrl} '说明,谢谢')`))
    assert.ok(pubDirtyReply.includes(`![说明](${publicImgUrl} "图")`))
    assert.ok(pubDirtyReply.includes(`[看图](${publicUrl})`))

    const exportedDirtyText = await readExportedCellTexts()
    assert.equal(exportedDirtyText.includes('old.png'), false, '客户版 Excel 不得残留 old.png')
    assert.equal(exportedDirtyText.includes('internal-notes'), false, '客户版 Excel 不得残留 internal-notes')
    assert.ok(exportedDirtyText.includes(`[请查看](${publicUrl})`))
    assert.ok(exportedDirtyText.includes(`[下载](${publicUrl})`))
    assert.ok(exportedDirtyText.includes(publicImgUrl))

    // 3-2) PATCH 拦截矩阵：Markdown 文案/alt/标题/单引号/括号/代理链接均返回 400
    const forbiddenMarkdownReplies = [
      `[请查看 ${oldInternalUrl}](${publicUrl})`,
      `[下载](${publicUrl} "${oldInternalUrl}")`,
      `[下载](${publicUrl} '说明 ${oldInternalUrl},谢谢')`,
      `[下载](${publicUrl} (${oldInternalUrl}))`,
      `![${oldInternalUrl}](${publicImgUrl})`,
      `![说明 ${oldInternalUrl}](${publicImgUrl} "图 ${oldInternalUrl}")`,
      `[看图 ${internalScopedProxyUrl}](${publicUrl})`
    ]
    for (const badReply of forbiddenMarkdownReplies) {
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/feedback/items/401',
        payload: { customerReply: badReply }
      })
      assert.equal(res.statusCode, 400, `PATCH 必须拦截 Markdown 泄漏: ${badReply}`)
      assert.equal(res.json().code, 'INTERNAL_ATTACHMENT_FORBIDDEN_IN_PUBLIC_REPLY')
    }

    // 3-3) 正常对照组：独立中文公开路径 + 合法 Markdown -> PATCH 200，公开 GET 与 ExcelJS 完整原样保留
    const safeCombinedReply = [
      `${oldInternalUrl}公开版/说明.pdf`,
      `${oldInternalUrl}公开版.pdf`,
      `${oldInternalUrl}中文-v2/指南.docx`,
      `${oldInternalUrl}公开版?download=1`,
      `请查看 ${oldInternalUrl}公开版/说明.pdf,谢谢`,
      `/api/storage/obs/file?cid=1&key=public/old.png公开版/说明.pdf`,
      `[查看公开文档](${publicUrl} "说明文档 https://example.com/guide.pdf")`,
      '![公开图](https://obs.example.com/media/public.png "公开标题")'
    ].join('\n')

    const okPatchRes = await app.inject({
      method: 'PATCH',
      url: '/api/feedback/items/401',
      payload: { customerReply: safeCombinedReply }
    })
    assert.equal(okPatchRes.statusCode, 200, '独立中文公开路径与合法 Markdown 写入必须返回 200')
    assert.equal(okPatchRes.json().item.customerReply, safeCombinedReply)

    const pubSafeRes = await app.inject({ method: 'GET', url: `/api/public/feedback/${shareToken}` })
    assert.equal(pubSafeRes.statusCode, 200)
    assert.equal(pubSafeRes.json().items[0].customerReply, safeCombinedReply)

    const exportedSafeText = await readExportedCellTexts()
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}公开版/说明.pdf`))
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}公开版.pdf`))
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}中文-v2/指南.docx`))
    assert.ok(exportedSafeText.includes(`${oldInternalUrl}公开版?download=1`))
    assert.ok(exportedSafeText.includes(`请查看 ${oldInternalUrl}公开版/说明.pdf,谢谢`))
    assert.ok(exportedSafeText.includes('/api/storage/obs/file?cid=1&key=public/old.png公开版/说明.pdf'))
    assert.ok(exportedSafeText.includes(`[查看公开文档](${publicUrl} "说明文档 https://example.com/guide.pdf")`))
    assert.ok(exportedSafeText.includes('![公开图](https://obs.example.com/media/public.png "公开标题")'))
  } finally {
    await app.close()
  }
})
