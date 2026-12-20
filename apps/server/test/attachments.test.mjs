import assert from 'node:assert/strict'
import { test } from 'node:test'
import ExcelJS from 'exceljs'
import {
  buildAttachmentDownloadUrl,
  buildAttachmentPreviewDataUrl,
  composeRichContent,
  formatRichTextSummary,
  getAttachmentKindMeta,
  MAX_ATTACHMENT_BYTES,
  mergeAttachmentsIntoRichText,
  parseRichContent
} from '@proj-manager/shared'
import {
  buildContentDisposition,
  canInlinePreviewExt,
  resolveSafeProxyMime,
  validateAndDetectAttachment
} from '../src/modules/storage/attachment-validator.ts'
import { parseXlsxPreviewBuffer } from '../src/modules/storage/excel-preview.ts'
import { env } from '../src/config/env.ts'
import { decryptAssetSecret, encryptAssetSecret } from '../src/lib/crypto.ts'
import { HttpError } from '../src/lib/errors.ts'
import { HuaweiObsError } from '../src/modules/storage/huawei-obs.ts'
import { buildSignedFileProxyUrl, decryptObsSecret } from '../src/modules/storage/routes.ts'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'

test('富媒体内容支持纯文本、截图与 Word/PDF/MD 附件混排无损往返且不误伤普通链接', () => {
  const docUrl =
    '/api/storage/obs/file?cid=1&key=proj-manager%2Fattachments%2F202612%2Fdemo.docx&name=%E9%9C%80%E6%B1%82%E8%A7%84%E6%A0%BC.docx&sig=1234567890abcdef12345678'
  const pdfUrl =
    '/api/storage/obs/file?cid=1&key=proj-manager%2Fattachments%2F202612%2Fspec.pdf&name=%E6%8E%A5%E5%8F%A3%E8%AF%B4%E6%98%8E.pdf&sig=abcdef1234567890abcdef12'
  const imgUrl = '/api/storage/obs/image?cid=1&key=proj-manager%2F202612%2Fshot.png&sig=111122223333444455556666'

  const composed = composeRichContent(
    '请参考 [蓝湖原型](https://lanhuapp.com/demo) 及下方附件',
    [{ alt: '报错截图', url: imgUrl }],
    [
      { name: '需求[v2]规格.docx', url: docUrl, ext: 'docx', size: 245760 },
      { name: '接口说明.pdf', url: pdfUrl, ext: 'pdf', size: 102400 }
    ]
  )

  const parsed = parseRichContent(composed)
  assert.equal(parsed.text, '请参考 [蓝湖原型](https://lanhuapp.com/demo) 及下方附件')
  assert.equal(parsed.images.length, 1)
  assert.equal(parsed.images[0].url, imgUrl)
  assert.equal(parsed.attachments.length, 2)
  assert.equal(parsed.attachments[0].name, '需求(v2)规格.docx')
  assert.equal(parsed.attachments[0].ext, 'docx')
  assert.equal(parsed.attachments[0].size, 245760)
  assert.equal(parsed.attachments[1].name, '接口说明.pdf')
  assert.equal(parsed.attachments[1].ext, 'pdf')
  assert.equal(parsed.attachments[1].size, 102400)

  const summary = formatRichTextSummary(composed, 120)
  assert.match(summary, /\[附图1张 · 附件2个\]/)
  assert.doesNotMatch(summary, /\/api\/storage\/obs\//)
})

test('parseRichContent 兼容无 pm-file 标记的代理附件链接并支持去重合并', () => {
  const fileUrl =
    '/api/storage/obs/file?cid=2&key=proj-manager%2Fattachments%2F202612%2Fguide.md&name=guide.md&sig=aaaaaaaaaaaaaaaaaaaaaaaa'
  const parsed = parseRichContent(`说明文字\n[操作手册.md](${fileUrl})`)
  assert.equal(parsed.text, '说明文字')
  assert.equal(parsed.attachments.length, 1)
  assert.equal(parsed.attachments[0].ext, 'md')

  const merged = mergeAttachmentsIntoRichText(`来源客户反馈：客户A #1`, [
    parsed.attachments[0],
    parsed.attachments[0]
  ])
  const parsedMerged = parseRichContent(merged)
  assert.equal(parsedMerged.text, '来源客户反馈：客户A #1')
  assert.equal(parsedMerged.attachments.length, 1)
})

test('附件下载链接与类型元数据映射准确', () => {
  const base = '/api/storage/obs/file?cid=1&key=a.docx&name=a.docx&sig=1234567890abcdef12345678'
  const dl = buildAttachmentDownloadUrl(base)
  assert.equal(dl, `${base}&download=1`)
  assert.equal(buildAttachmentDownloadUrl(dl), dl)

  assert.equal(getAttachmentKindMeta('docx').previewMode, 'docx')
  assert.equal(getAttachmentKindMeta('doc').previewMode, 'none')
  assert.equal(getAttachmentKindMeta('pdf').previewMode, 'pdf')
  assert.equal(getAttachmentKindMeta('md').previewMode, 'markdown')
  assert.equal(getAttachmentKindMeta('csv').previewMode, 'text')
  assert.equal(getAttachmentKindMeta('xlsx').previewMode, 'spreadsheet')
  assert.equal(getAttachmentKindMeta('xls').previewMode, 'none')
  assert.equal(
    buildAttachmentPreviewDataUrl(base),
    '/api/storage/obs/file-preview?cid=1&key=a.docx&name=a.docx&sig=1234567890abcdef12345678'
  )
})

test('后端附件校验器正确校验白名单、文件头魔数、大小与防 XSS 响应头', () => {
  // 合法 PDF
  const pdf = validateAndDetectAttachment(Buffer.from('%PDF-1.7\n1 0 obj\n', 'latin1'), '需求确认书.pdf')
  assert.equal(pdf.ext, 'pdf')
  assert.equal(pdf.mime, 'application/pdf')

  // 合法 DOCX (ZIP header)
  const docx = validateAndDetectAttachment(
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]),
    '门诊叫号_需求规格.docx'
  )
  assert.equal(docx.ext, 'docx')

  // 合法 DOC (OLE2 header 与 RTF 头)
  const docOle = validateAndDetectAttachment(
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]),
    '旧版需求.doc'
  )
  assert.equal(docOle.ext, 'doc')
  const docRtf = validateAndDetectAttachment(Buffer.from('{\\rtf1\\ansi hello}', 'ascii'), '导出的文档.doc')
  assert.equal(docRtf.ext, 'doc')

  // 合法 MD
  const md = validateAndDetectAttachment(Buffer.from('# 需求文档\n- 支持附件预览\n', 'utf8'), '../接口规范.md')
  assert.equal(md.ext, 'md')
  assert.equal(md.safeName, '接口规范.md')

  // 拦截非法高危后缀
  assert.throws(
    () => validateAndDetectAttachment(Buffer.from('<script>alert(1)</script>'), 'evil.html'),
    /仅支持上传/
  )
  assert.throws(
    () => validateAndDetectAttachment(Buffer.from('<svg></svg>'), 'icon.svg'),
    /仅支持上传/
  )

  // 拦截伪造文件头
  assert.throws(
    () => validateAndDetectAttachment(Buffer.from('not a pdf'), 'fake.pdf'),
    /PDF 文件内容校验失败/
  )
  assert.throws(
    () => validateAndDetectAttachment(Buffer.from('plain text'), 'fake.docx'),
    /文件格式校验失败/
  )
  assert.throws(
    () => validateAndDetectAttachment(Buffer.from([0x41, 0x00, 0x42, 0x00]), 'binary.md'),
    /非法二进制内容/
  )

  // 拦截空文件与超大文件
  assert.throws(() => validateAndDetectAttachment(Buffer.alloc(0), 'empty.md'), /为空/)
  assert.throws(
    () => validateAndDetectAttachment(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0x61), 'huge.txt'),
    /20MB/
  )

  // 防 XSS MIME 强制覆盖与 Content-Disposition 中文编码
  assert.equal(resolveSafeProxyMime('md'), 'text/plain; charset=utf-8')
  assert.equal(resolveSafeProxyMime('txt'), 'text/plain; charset=utf-8')
  assert.equal(resolveSafeProxyMime('pdf'), 'application/pdf')
  assert.equal(canInlinePreviewExt('pdf'), true)
  assert.equal(canInlinePreviewExt('md'), true)
  assert.equal(canInlinePreviewExt('docx'), false)

  const disp = buildContentDisposition('门诊叫号规范 v2.docx', false)
  assert.match(disp, /^attachment;/)
  assert.match(disp, /filename\*=UTF-8''/)
  assert.match(disp, /%E9%97%A8%E8%AF%8A/)
})

test('操作日志目录已登记附件上传接口', () => {
  assert.deepEqual(resolveOperationMeta('POST', '/api/storage/upload-file'), {
    module: '需求',
    action: '上传附件'
  })
})

test('含括号文件名的签名代理链接不会破坏 Markdown 附件解析往返', () => {
  const validated = validateAndDetectAttachment(
    Buffer.from('%PDF-1.7\n1 0 obj\n', 'latin1'),
    '需求规格说明书(终版)[v2].pdf'
  )
  assert.equal(validated.safeName, '需求规格说明书(终版)(v2).pdf')

  const url = buildSignedFileProxyUrl(1, 'proj-manager/attachments/202612/demo.pdf', validated.safeName)
  assert.doesNotMatch(url, /[()]/)
  assert.match(url, /%28/)
  assert.match(url, /%29/)

  const composed = composeRichContent('请查看附件', [], [
    { name: validated.safeName, url, ext: validated.ext, size: 12345 }
  ])
  const parsed = parseRichContent(composed)
  assert.equal(parsed.text, '请查看附件')
  assert.equal(parsed.attachments.length, 1)
  assert.equal(parsed.attachments[0].name, validated.safeName)
  assert.equal(parsed.attachments[0].url, url)
  assert.equal(parsed.attachments[0].size, 12345)

  // composeRichContent 也会对外部传入含括号的链接兜底编码
  const legacyComposed = composeRichContent('历史链接', [], [
    { name: '测试(1).pdf', url: '/api/storage/obs/file?cid=1&key=a.pdf&name=测试(1).pdf&sig=1234567890abcdef12345678', ext: 'pdf', size: 100 }
  ])
  const legacyParsed = parseRichContent(legacyComposed)
  assert.equal(legacyParsed.attachments.length, 1)
  assert.doesNotMatch(legacyParsed.attachments[0].url, /[()]/)
})

test('OBS 密钥解密失败抛出可公开的 422 业务错误而非 500 内部异常', () => {
  assert.throws(
    () => decryptObsSecret('00112233445566778899aabb:00112233445566778899aabbccddeeff:deadbeef'),
    (err) => {
      assert.ok(err instanceof HuaweiObsError)
      assert.ok(err instanceof HttpError)
      assert.equal(err.statusCode, 422)
      assert.equal(err.code, 'OBS_SECRET_DECRYPT_FAILED')
      assert.match(err.message, /OBS 密钥解密失败/)
      return true
    }
  )

  const netErr = new HuaweiObsError(502, '连接华为云 OBS 超时', 'OBS_NETWORK_ERROR')
  assert.ok(netErr instanceof HttpError)
  assert.equal(netErr.statusCode, 502)
})

test('加密凭据解密支持密钥派生链平滑兼容且能拦截畸形密文', () => {
  const prevAssetKey = env.ASSET_SECRET_KEY
  const prevYunxiaoKey = env.YUNXIAO_TOKEN_SECRET
  try {
    env.ASSET_SECRET_KEY = ''
    env.YUNXIAO_TOKEN_SECRET = ''
    const legacyCipher = encryptAssetSecret('legacy-secret-value')

    // 后续显式配置 ASSET_SECRET_KEY 后，新密文使用新主密钥，旧密文仍可通过派生链平滑解密
    env.ASSET_SECRET_KEY = 'explicit-asset-secret-key-for-test'
    const newCipher = encryptAssetSecret('new-secret-value')
    assert.equal(decryptAssetSecret(newCipher), 'new-secret-value')
    assert.equal(decryptAssetSecret(legacyCipher), 'legacy-secret-value')

    // 格式损坏或密钥完全不匹配时抛出异常
    assert.throws(() => decryptAssetSecret('invalid-cipher'), /格式无效/)
  } finally {
    env.ASSET_SECRET_KEY = prevAssetKey
    env.YUNXIAO_TOKEN_SECRET = prevYunxiaoKey
  }
})

test('parseXlsxPreviewBuffer 正确解析多 Sheet、合并单元格、公式结果与表头配色', async () => {
  const wb = new ExcelJS.Workbook()
  const ws1 = wb.addWorksheet('需求清单')
  ws1.columns = [
    { width: 16 },
    { width: 24 },
    { width: 12 }
  ]
  ws1.mergeCells('A1:C1')
  const titleCell = ws1.getCell('A1')
  titleCell.value = '2026 需求总表'
  titleCell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } }
  titleCell.alignment = { horizontal: 'center' }

  ws1.addRow(['模块', '需求内容', '工时'])
  ws1.addRow(['门诊', '支持附件预览', { formula: '1+2', result: 3 }])

  const ws2 = wb.addWorksheet('空表')
  ws2.getCell('A1').value = ''

  const rawBuf = Buffer.from(await wb.xlsx.writeBuffer())
  const preview = await parseXlsxPreviewBuffer(rawBuf)

  assert.equal(preview.sheets.length, 2)
  assert.equal(preview.sheets[0].name, '需求清单')
  assert.equal(preview.sheets[0].colCount, 3)
  assert.equal(preview.sheets[0].rows.length, 3)
  assert.equal(preview.sheets[0].rows[0][0].v, '2026 需求总表')
  assert.equal(preview.sheets[0].rows[0][0].cs, 3)
  assert.equal(preview.sheets[0].rows[0][0].bold, true)
  assert.equal(preview.sheets[0].rows[0][0].bg, '#1E293B')
  assert.equal(preview.sheets[0].rows[0][0].fg, '#FFFFFF')
  assert.equal(preview.sheets[0].rows[0][1].skip, true)
  assert.equal(preview.sheets[0].rows[0][2].skip, true)
  assert.equal(preview.sheets[0].rows[2][2].v, '3')
  assert.equal(preview.sheets[1].name, '空表')
  assert.equal(preview.sheets[1].rows.length, 0)
})
