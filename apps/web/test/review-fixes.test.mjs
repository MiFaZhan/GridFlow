import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DraftUploadSessionGuard,
  InlineUploadSessionGuard
} from '../src/utils/upload-session.ts'
import {
  clearPendingCreatedDocState,
  consumePendingCreatedDocState,
  HelpDocSaveTracker,
  peekPendingCreatedDocState,
  serializeHelpDocSnapshot,
  stashPendingCreatedDocState
} from '../src/utils/editor-save-guard.ts'
import { resolveUploadErrorMessage } from '../src/utils/upload-error.ts'
import {
  fetchValidatedPdfBlob,
  hasPdfMagicHeader,
  PdfBlobUrlManager,
  validatePdfBinaryStructure
} from '../src/utils/pdf-preview.ts'

test('P1-2: 行内编辑上传会话守卫隔离切字段、跨行与取消重开后的过期回调', () => {
  const guard = new InlineUploadSessionGuard()

  // 1) 在记录 10 的 internalNote 启动慢上传
  guard.open(10, 'internalNote')
  const internalUploadCtx = guard.beginUpload()
  assert.ok(internalUploadCtx)
  assert.equal(guard.isUploading(), true)
  assert.equal(guard.isCurrent(internalUploadCtx), true)

  // 2) 上传未完成时切换到同行的 customerReply -> 旧回调立即失效
  guard.open(10, 'customerReply')
  assert.equal(guard.isCurrent(internalUploadCtx), false)
  assert.equal(guard.isUploading(), false)

  // 3) 在 customerReply 发起新上传，此时旧 internalNote 上传结束，不能清掉新会话的 uploading 态
  const replyUploadCtx = guard.beginUpload()
  const staleEnd = guard.endUpload(internalUploadCtx)
  assert.equal(staleEnd.stillCurrent, false)
  assert.equal(guard.isUploading(), true)
  assert.equal(guard.isCurrent(replyUploadCtx), true)

  // 4) 切到另一行记录 11 的同字段 customerReply -> 旧行回调同样失效
  guard.open(11, 'customerReply')
  assert.equal(guard.isCurrent(replyUploadCtx), false)

  // 5) 取消后再重新打开同一个单元格 (11, customerReply) -> token 递增，之前未结束上传仍被隔离
  const reopenUploadCtx = guard.beginUpload()
  guard.close()
  guard.open(11, 'customerReply')
  assert.equal(guard.isCurrent(reopenUploadCtx), false)
})

test('P1-3 & P2-4: 草稿行双字段并发上传统一阻断提交，且草稿 token 递增彻底隔离连续新增的延迟回调', () => {
  const guard = new DraftUploadSessionGuard(['description', 'remark'], 1)
  assert.equal(guard.canSubmit(), true)

  // 1) description 与 remark 双字段并发上传
  const descCtx = guard.beginUpload('description')
  const remarkCtx = guard.beginUpload('remark')
  assert.equal(guard.isUploading(), true)
  assert.equal(guard.canSubmit(), false, '上传中必须同时阻断 Enter / Ctrl+Enter / 按钮提交')

  // 2) 仅 description 完成，remark 仍在上传 -> 仍不可提交
  guard.endUpload(descCtx)
  assert.equal(guard.isFieldUploading('description'), false)
  assert.equal(guard.isFieldUploading('remark'), true)
  assert.equal(guard.canSubmit(), false)

  // 3) 模拟重置/连续新增下一条草稿（draftToken 递增到 2）
  guard.syncToken(2)
  assert.equal(guard.isCurrent(remarkCtx), false)
  assert.equal(guard.isUploading(), false)
  assert.equal(guard.canSubmit(), true)

  // 4) 下一条草稿启动新上传时，旧草稿延迟回调结束不得污染新草稿计数
  const draft2Ctx = guard.beginUpload('description')
  const staleEnd = guard.endUpload(remarkCtx)
  assert.equal(staleEnd.stillCurrent, false)
  assert.equal(guard.isCurrent(draft2Ctx), true)
  assert.equal(guard.isFieldUploading('description'), true)
  assert.equal(guard.canSubmit(), false)

  guard.endUpload(draft2Ctx)
  assert.equal(guard.canSubmit(), true)
})

test('P2-1: 帮助文档保存期间追加输入保持脏状态，且新建跳转编辑态不覆盖追加内容', () => {
  const baseFields = {
    siteId: 1,
    categoryId: 10,
    title: '操作指南',
    slug: 'guide',
    summary: '',
    content: '第一段',
    status: 'DRAFT',
    sortOrder: 0,
    isPinned: false,
    internalNote: ''
  }

  const tracker = new HelpDocSaveTracker()
  tracker.setBaseline(serializeHelpDocSnapshot(baseFields))
  assert.equal(tracker.isDirty(serializeHelpDocSnapshot(baseFields)), false)

  // 1) 发起保存，期间用户继续追加输入
  const editedDuringSave = { ...baseFields, content: '第一段\n第二段（保存期间输入）' }
  const saveToken = tracker.beginSave(baseFields, 'PUBLISHED')

  // 保存完成时表单已变为 editedDuringSave：基线仅更新为提交快照，isDirty 仍为 true
  const outcome = tracker.completeSave(saveToken, editedDuringSave)
  assert.equal(outcome.applied, true)
  assert.equal(outcome.shouldUpdateStatus, true)
  assert.equal(outcome.stillDirty, true)
  assert.equal(
    tracker.isDirty(serializeHelpDocSnapshot({ ...editedDuringSave, status: 'PUBLISHED' })),
    true
  )

  // 2) 若保存期间无追加编辑，保存完成后 isDirty 变为 false
  const saveToken2 = tracker.beginSave({ ...editedDuringSave, status: 'PUBLISHED' }, 'PUBLISHED')
  const outcome2 = tracker.completeSave(saveToken2, { ...editedDuringSave, status: 'PUBLISHED' })
  assert.equal(outcome2.stillDirty, false)

  // 3) 乱序旧保存请求晚归不得回退已保存基线
  const staleOutcome = tracker.completeSave(saveToken, { ...editedDuringSave, status: 'PUBLISHED' })
  assert.equal(staleOutcome.applied, false)
  assert.equal(staleOutcome.stillDirty, false)

  // 4) 新建文档跳转编辑态交接：peek 不清除、消费一次后保留保存期间追加内容与旧基线，且二次消费为空
  stashPendingCreatedDocState(999, {
    form: { ...editedDuringSave, status: 'PUBLISHED' },
    savedSnapshot: saveToken.submittedSnapshot
  })
  const peeked = peekPendingCreatedDocState(999)
  assert.ok(peeked)
  assert.equal(peeked.form.content, '第一段\n第二段（保存期间输入）')
  const consumed = consumePendingCreatedDocState(999)
  assert.ok(consumed)
  assert.equal(consumed.form.content, '第一段\n第二段（保存期间输入）')
  assert.notEqual(serializeHelpDocSnapshot(consumed.form), consumed.savedSnapshot)
  assert.equal(consumePendingCreatedDocState(999), null)
  clearPendingCreatedDocState(999)
})

test('P2-3: 公开反馈附件上传错误提取覆盖 429 限流、服务端中文消息、超时与网络异常', () => {
  assert.equal(
    resolveUploadErrorMessage({ response: { status: 429, data: { message: '上传过于频繁，请 1 分钟后再试' } } }),
    '上传过于频繁，请 1 分钟后再试'
  )
  assert.equal(
    resolveUploadErrorMessage({ response: { status: 429 } }),
    '上传过于频繁，请稍后再试'
  )
  assert.equal(
    resolveUploadErrorMessage({ response: { status: 413 } }),
    '文件体积超出服务端限制，请压缩后重试'
  )
  assert.equal(
    resolveUploadErrorMessage({ code: 'ECONNABORTED', message: 'timeout of 60000ms exceeded' }),
    '上传超时，请检查网络或减小文件后重试'
  )
  assert.equal(
    resolveUploadErrorMessage({ code: 'ERR_NETWORK', message: 'Network Error', request: {} }),
    '网络连接异常，上传失败，请稍后重试'
  )
  assert.equal(
    resolveUploadErrorMessage({ response: { status: 502 } }),
    '服务暂时不可用（HTTP 502），请稍后重试'
  )
})

function buildMinimalValidPdfBytes() {
  const header = '%PDF-1.7\n'
  const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
  const obj2 = '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'
  const xrefOffset = header.length + obj1.length + obj2.length
  const xref =
    'xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n' +
    `trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return new TextEncoder().encode(header + obj1 + obj2 + xref)
}

function buildMinimalPdf15XrefStreamBytes() {
  const header = '%PDF-1.5\n'
  const obj1 = '1 0 obj\n<< /Type /Catalog >>\nendobj\n'
  const xrefObjOffset = header.length + obj1.length
  const xrefObj =
    '2 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Root 1 0 R /Length 4 >>\nstream\n0000\nendstream\nendobj\n'
  const tail = `startxref\n${xrefObjOffset}\n%%EOF\n`
  return new TextEncoder().encode(header + obj1 + xrefObj + tail)
}

test('P2-5 & 核实项⑨: PDF 预览校验真实 PDF 与 1.5 XRef 流、拦截截断/损坏/伪造头与 Content-Length 不匹配，并严格回收 Blob URL', async () => {
  const validPdfBytes = buildMinimalValidPdfBytes()
  const validPdf15Bytes = buildMinimalPdf15XrefStreamBytes()
  assert.equal(hasPdfMagicHeader(validPdfBytes.buffer), true)
  assert.equal(validatePdfBinaryStructure(validPdfBytes.buffer).valid, true)
  assert.equal(validatePdfBinaryStructure(validPdf15Bytes.buffer).valid, true)
  assert.equal(hasPdfMagicHeader(new TextEncoder().encode('{"message":"not found"}').buffer), false)

  // 损坏/截断 PDF（有效 %PDF-1.4 头但无 %%EOF / 无有效对象体 / 无效 startxref 偏移）必须判定非法
  const truncatedHeaderOnly = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Length 999 >>\nstream\npartial')
  assert.equal(hasPdfMagicHeader(truncatedHeaderOnly.buffer), true)
  assert.equal(validatePdfBinaryStructure(truncatedHeaderOnly.buffer).valid, false)

  const badOffsetPdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\nstartxref\n999999\n%%EOF\n')
  assert.equal(validatePdfBinaryStructure(badOffsetPdf.buffer).valid, false)

  const noObjectsShellPdf = new TextEncoder().encode('%PDF-1.4\nxref\n0 1\ntrailer\n<<>>\nstartxref\n9\n%%EOF\n')
  assert.equal(validatePdfBinaryStructure(noObjectsShellPdf.buffer).valid, false)

  // 1) 正常 PDF（传统 xref 与 1.5 XRef 流）返回 Blob 且对同源 /api/ 附带 Bearer Token
  let capturedHeaders = null
  const okBlob = await fetchValidatedPdfBlob('/api/storage/obs/sample.pdf', {
    authToken: 'test-jwt',
    fetcher: async (_url, init) => {
      capturedHeaders = init?.headers
      return new Response(validPdfBytes, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(validPdfBytes.byteLength)
        }
      })
    }
  })
  assert.equal(okBlob.type, 'application/pdf')
  assert.equal(okBlob.size, validPdfBytes.byteLength)
  assert.deepEqual(capturedHeaders, { Authorization: 'Bearer test-jwt' })

  const okBlob15 = await fetchValidatedPdfBlob('/api/storage/obs/sample-15.pdf', {
    fetcher: async () =>
      new Response(validPdf15Bytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf' }
      })
  })
  assert.equal(okBlob15.size, validPdf15Bytes.byteLength)

  // 1b) 有效 %PDF-1.4 文件头但截断/损坏 -> 必须抛错进入错误态
  await assert.rejects(
    () =>
      fetchValidatedPdfBlob('/api/storage/obs/corrupt.pdf', {
        fetcher: async () =>
          new Response(truncatedHeaderOnly, {
            status: 200,
            headers: { 'content-type': 'application/pdf' }
          })
      }),
    /%%EOF|损坏|截断/
  )

  // 1c) Content-Length 大于实际接收字节数（传输截断）-> 必须抛错进入错误态
  await assert.rejects(
    () =>
      fetchValidatedPdfBlob('/api/storage/obs/short-transfer.pdf', {
        fetcher: async () =>
          new Response(validPdfBytes, {
            status: 200,
            headers: {
              'content-type': 'application/pdf',
              'content-length': String(validPdfBytes.byteLength + 500)
            }
          })
      }),
    /传输不完整|截断/
  )

  // 2) 外链绝不泄露 Authorization 头
  let extHeaders = null
  await fetchValidatedPdfBlob('https://cdn.example.com/doc.pdf', {
    authToken: 'secret-jwt',
    fetcher: async (_url, init) => {
      extHeaders = init?.headers ?? null
      return new Response(validPdfBytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf' }
      })
    }
  })
  assert.equal(extHeaders, null)

  // 3) 404 JSON 错误抛出服务端提示
  await assert.rejects(
    () =>
      fetchValidatedPdfBlob('/api/storage/obs/missing.pdf', {
        fetcher: async () =>
          new Response(JSON.stringify({ message: '附件不存在或签名已过期' }), {
            status: 404,
            headers: { 'content-type': 'application/json' }
          })
      }),
    /附件不存在或签名已过期/
  )

  // 4) 200 但返回 OBS JSON/HTML 错误体 -> 拦截进入错误态
  await assert.rejects(
    () =>
      fetchValidatedPdfBlob('/api/storage/obs/broken.pdf', {
        fetcher: async () =>
          new Response(JSON.stringify({ message: 'OBS 代理读取失败' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      }),
    /OBS 代理读取失败/
  )

  // 5) 200 application/octet-stream 但不是 %PDF- 内容 -> 拦截
  await assert.rejects(
    () =>
      fetchValidatedPdfBlob('/api/storage/obs/fake.pdf', {
        fetcher: async () =>
          new Response('<html>502 Bad Gateway</html>', {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' }
          })
      }),
    /不是有效的 PDF 文件/
  )

  // 6) Blob URL 生命周期回收：切换、重试、关闭/卸载均 revoke 旧 URL
  const created = []
  const revoked = []
  let seq = 1
  const manager = new PdfBlobUrlManager({
    createObjectURL: () => {
      const url = `blob:pdf-${seq++}`
      created.push(url)
      return url
    },
    revokeObjectURL: (url) => {
      revoked.push(url)
    }
  })
  const u1 = manager.replace(okBlob)
  assert.equal(u1, 'blob:pdf-1')
  const u2 = manager.replace(okBlob)
  assert.equal(u2, 'blob:pdf-2')
  assert.deepEqual(revoked, ['blob:pdf-1'])
  manager.revoke()
  assert.deepEqual(revoked, ['blob:pdf-1', 'blob:pdf-2'])
  assert.equal(manager.getCurrent(), '')
})

test('缺口③回归: 46 字节假交叉引用对象 PDF 与各类假 XRef/损坏表均被拦截，合法传统/1.5流/增量更新 PDF 零误杀', async () => {
  const enc = (s) => new TextEncoder().encode(s)

  // 1) 精确复现测试工程师构造的 46 字节坏体（startxref=9 指向普通 1 0 obj null endobj）
  const crafted46Bytes = enc('%PDF-1.4\n1 0 obj\nnull\nendobj\nstartxref\n9\n%%EOF')
  assert.equal(crafted46Bytes.byteLength, 46, '精确复现 46 字节坏体')
  const res46 = validatePdfBinaryStructure(crafted46Bytes.buffer)
  assert.equal(res46.valid, false, '46 字节假交叉引用对象 PDF 必须被拒绝')
  assert.match(res46.reason || '', /交叉引用/)

  await assert.rejects(
    () =>
      fetchValidatedPdfBlob('/api/storage/obs/crafted-46.pdf', {
        fetcher: async () =>
          new Response(crafted46Bytes, {
            status: 200,
            headers: { 'content-type': 'application/pdf' }
          })
      }),
    /交叉引用|损坏/
  )

  // 2) 各类伪造 XRef 与损坏交叉引用表必须全部被拒绝
  const invalidCases = [
    {
      label: '普通字典对象冒充 XRef',
      body: '%PDF-1.5\n1 0 obj\n<< /Foo /Bar >>\nendobj\nstartxref\n9\n%%EOF\n'
    },
    {
      label: '缺少 /Type /XRef 的流对象',
      body: '%PDF-1.5\n1 0 obj\n<< /Size 3 /W [1 2 1] /Root 1 0 R /Length 4 >>\nstream\n0000\nendstream\nendobj\nstartxref\n9\n%%EOF\n'
    },
    {
      label: '缺少 /W 数组的 XRef 流对象',
      body: '%PDF-1.5\n1 0 obj\n<< /Type /XRef /Size 3 /Root 1 0 R /Length 4 >>\nstream\n0000\nendstream\nendobj\nstartxref\n9\n%%EOF\n'
    },
    {
      label: '缺少 stream...endstream 载荷的假 XRef 字典',
      body: '%PDF-1.5\n1 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Root 1 0 R >>\nendobj\nstartxref\n9\n%%EOF\n'
    },
    {
      label: '缺少 /Root 且无 /Prev 的 XRef 流对象',
      body: '%PDF-1.5\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Length 4 >>\nstream\n0000\nendstream\nendobj\nstartxref\n44\n%%EOF\n'
    },
    {
      label: '跨对象误匹配（startxref 指向普通 obj 1，后续才出现合法 XRef obj 2）',
      body: '%PDF-1.5\n1 0 obj\n<< /Foo /Bar >>\nendobj\n2 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Root 1 0 R /Length 4 >>\nstream\n0000\nendstream\nendobj\nstartxref\n9\n%%EOF\n'
    },
    {
      label: '传统 xref 缺少 trailer',
      body: '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \nstartxref\n44\n%%EOF\n'
    },
    {
      label: '传统 xref trailer 缺少 /Root 且无 /Prev',
      body: '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 >>\nstartxref\n44\n%%EOF\n'
    },
    {
      label: '传统 xref 条目格式损坏',
      body: '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\nxref\n0 1\nnot-a-valid-xref-entry\ntrailer\n<< /Size 1 /Root 1 0 R >>\nstartxref\n44\n%%EOF\n'
    }
  ]

  for (const c of invalidCases) {
    const r = validatePdfBinaryStructure(enc(c.body).buffer)
    assert.equal(r.valid, false, `${c.label} 必须被拒绝`)
  }

  // 3) 合法 PDF（传统 xref 含十六进制 /ID、1.5 XRef 流、经典增量更新 /Prev、1.5 增量 XRef 流 /Prev）全部通过
  const classicWithHexId = (() => {
    const h = '%PDF-1.4\n'
    const o1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
    const o2 = '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'
    const off = h.length + o1.length + o2.length
    const x =
      'xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n' +
      `trailer\n<< /Size 3 /Root 1 0 R /ID [<AABBCC><DDEEFF>]>>\nstartxref\n${off}\n%%EOF\n`
    return enc(h + o1 + o2 + x)
  })()
  assert.equal(validatePdfBinaryStructure(classicWithHexId.buffer).valid, true)

  const incrementalClassic = (() => {
    const h = '%PDF-1.4\n'
    const o1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'
    const o2 = '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'
    const xref1Off = h.length + o1.length + o2.length
    const xref1 =
      'xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n' +
      `trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xref1Off}\n%%EOF\n`
    const o3 = '3 0 obj\n<< /Info (incremental) >>\nendobj\n'
    const xref2Off = xref1Off + xref1.length + o3.length
    const xref2 =
      'xref\n3 1\n0000000240 00000 n \n' +
      `trailer\n<< /Size 4 /Prev ${xref1Off} >>\nstartxref\n${xref2Off}\n%%EOF\n`
    return enc(h + o1 + o2 + xref1 + o3 + xref2)
  })()
  assert.equal(validatePdfBinaryStructure(incrementalClassic.buffer).valid, true)

  const incrementalXrefStream = (() => {
    const h = '%PDF-1.5\n'
    const o1 = '1 0 obj\n<< /Type /Catalog >>\nendobj\n'
    const x1Off = h.length + o1.length
    const x1 =
      '2 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Root 1 0 R /Length 4 >>\nstream\n0000\nendstream\nendobj\n' +
      `startxref\n${x1Off}\n%%EOF\n`
    const x2Off = x1Off + x1.length
    const x2 =
      `3 0 obj\n<< /Type /XRef /Size 4 /W [1 2 1] /Prev ${x1Off} /Length 4 >>\nstream\n0000\nendstream\nendobj\n` +
      `startxref\n${x2Off}\n%%EOF\n`
    return enc(h + o1 + x1 + x2)
  })()
  assert.equal(validatePdfBinaryStructure(incrementalXrefStream.buffer).valid, true)
})
