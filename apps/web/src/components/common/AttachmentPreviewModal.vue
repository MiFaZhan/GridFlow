<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  CopyDocument,
  Download,
  FullScreen,
  Loading,
  Refresh,
  Search,
  TopRight,
  WarningFilled,
  ZoomIn,
  ZoomOut
} from '@element-plus/icons-vue'
import {
  buildAttachmentPreviewDataUrl,
  formatFileSize,
  getAttachmentKindMeta,
  type AttachmentPreviewMode,
  type SpreadsheetPreviewCellDTO,
  type SpreadsheetPreviewDTO
} from '@proj-manager/shared'
import HelpMarkdownRenderer from '@/components/help/HelpMarkdownRenderer.vue'
import { copyText } from '@/utils/clipboard'
import { fetchValidatedPdfBlob, PdfBlobUrlManager } from '@/utils/pdf-preview'
import { useAttachmentPreviewState } from '@/composables/useAttachmentPreview'

const { previewVisible, activeAttachment, triggerAttachmentDownload } = useAttachmentPreviewState()

const fullscreen = ref(false)
const loading = ref(false)
const errorMsg = ref('')
const textContent = ref('')
const mdViewMode = ref<'rendered' | 'source'>('rendered')
const csvViewMode = ref<'table' | 'source'>('table')
const docxZoom = ref(100)
const docxHostRef = ref<HTMLDivElement | null>(null)
const spreadsheetData = ref<SpreadsheetPreviewDTO | null>(null)
const activeSheetIndex = ref(0)
const sheetSearch = ref('')
const pdfBlobUrl = ref('')
const pdfUrlManager = new PdfBlobUrlManager()

let abortController: AbortController | null = null

function clearPdfBlobUrl() {
  pdfUrlManager.revoke()
  pdfBlobUrl.value = ''
}

const kindMeta = computed(() => getAttachmentKindMeta(activeAttachment.value?.ext))
const previewMode = computed<AttachmentPreviewMode>(() => kindMeta.value.previewMode)
const isCsv = computed(() => (activeAttachment.value?.ext || '').toLowerCase() === 'csv')
const formattedSize = computed(() => formatFileSize(activeAttachment.value?.size))

const activeSheet = computed(() => {
  const sheets = spreadsheetData.value?.sheets ?? []
  return sheets[activeSheetIndex.value] ?? sheets[0] ?? null
})

const normalizedSheetSearch = computed(() => sheetSearch.value.trim().toLowerCase())

const sheetMatchCount = computed(() => {
  const kw = normalizedSheetSearch.value
  const sheet = activeSheet.value
  if (!kw || !sheet) return 0
  let count = 0
  for (const row of sheet.rows) {
    for (const cell of row) {
      if (!cell.skip && cell.v && cell.v.toLowerCase().includes(kw)) {
        count++
      }
    }
  }
  return count
})

function columnIndexToLetter(index: number): string {
  let n = index + 1
  let result = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

function isSheetCellMatched(cell: SpreadsheetPreviewCellDTO): boolean {
  const kw = normalizedSheetSearch.value
  if (!kw || cell.skip || !cell.v) return false
  return cell.v.toLowerCase().includes(kw)
}

function buildCellInlineStyle(cell: SpreadsheetPreviewCellDTO): Record<string, string> | undefined {
  const style: Record<string, string> = {}
  if (cell.bold) style.fontWeight = '600'
  if (cell.align) style.textAlign = cell.align
  if (cell.bg) style.backgroundColor = cell.bg
  if (cell.fg) style.color = cell.fg
  return Object.keys(style).length > 0 ? style : undefined
}

async function copyCellValue(value: string) {
  if (!value) return
  try {
    await copyText(value)
    ElMessage.success('已复制单元格内容')
  } catch {
    // ignore clipboard error
  }
}

const parsedCsvRows = computed<string[][]>(() => {
  if (!isCsv.value || !textContent.value) return []
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const src = textContent.value.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.slice(0, 500)
})

function decodeTextBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

function abortPending() {
  if (abortController) {
    abortController.abort()
    abortController = null
  }
}

async function loadPreviewContent() {
  abortPending()
  clearPdfBlobUrl()
  errorMsg.value = ''
  textContent.value = ''
  spreadsheetData.value = null
  activeSheetIndex.value = 0
  sheetSearch.value = ''
  if (docxHostRef.value) {
    docxHostRef.value.innerHTML = ''
  }

  const att = activeAttachment.value
  if (!att || !previewVisible.value) return

  const mode = kindMeta.value.previewMode
  if (mode === 'none') {
    loading.value = false
    return
  }

  loading.value = true
  const controller = new AbortController()
  abortController = controller

  try {
    const authToken = typeof localStorage !== 'undefined' ? localStorage.getItem('pm_token') : null
    const buildApiFetchHeaders = (targetUrl: string): Record<string, string> | undefined =>
      targetUrl.startsWith('/api/') && authToken ? { Authorization: `Bearer ${authToken}` } : undefined

    if (mode === 'pdf') {
      const pdfBlob = await fetchValidatedPdfBlob(att.url, {
        signal: controller.signal,
        authToken
      })
      if (controller.signal.aborted) return
      pdfBlobUrl.value = pdfUrlManager.replace(pdfBlob)
      return
    }

    if (mode === 'spreadsheet') {
      const previewUrl = buildAttachmentPreviewDataUrl(att.url)
      const res = await fetch(previewUrl, {
        signal: controller.signal,
        credentials: 'same-origin',
        headers: buildApiFetchHeaders(previewUrl)
      })
      if (!res.ok) {
        let detail = `表格预览加载失败（HTTP ${res.status}）`
        try {
          const json = (await res.json()) as { message?: string }
          if (json?.message) detail = json.message
        } catch {
          // ignore non-JSON error body
        }
        throw new Error(detail)
      }
      const data = (await res.json()) as SpreadsheetPreviewDTO
      if (controller.signal.aborted) return
      spreadsheetData.value = data
      activeSheetIndex.value = 0
      return
    }

    const res = await fetch(att.url, {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: buildApiFetchHeaders(att.url)
    })
    if (!res.ok) {
      let detail = `加载失败（HTTP ${res.status}）`
      try {
        const json = (await res.json()) as { message?: string }
        if (json?.message) detail = json.message
      } catch {
        // ignore non-JSON error body
      }
      throw new Error(detail)
    }

    const buf = await res.arrayBuffer()
    if (controller.signal.aborted) return

    if (mode === 'markdown' || mode === 'text') {
      textContent.value = decodeTextBuffer(buf)
    } else if (mode === 'docx') {
      const { renderAsync } = await import('docx-preview')
      if (controller.signal.aborted) return
      loading.value = false
      await nextTick()
      const host = docxHostRef.value
      if (!host) return
      host.innerHTML = ''
      await renderAsync(buf, host, undefined, {
        className: 'pm-docx',
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        useBase64URL: true
      })
    }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return
    errorMsg.value = err instanceof Error ? err.message : '附件预览加载失败，请下载原文件查看'
  } finally {
    if (abortController === controller) {
      loading.value = false
    }
  }
}

watch(
  () => [previewVisible.value, activeAttachment.value?.url] as const,
  ([open]) => {
    if (!open) {
      abortPending()
      clearPdfBlobUrl()
      fullscreen.value = false
      return
    }
    mdViewMode.value = 'rendered'
    csvViewMode.value = 'table'
    docxZoom.value = 100
    void loadPreviewContent()
  }
)

onBeforeUnmount(() => {
  abortPending()
  clearPdfBlobUrl()
})

function handleDownload() {
  if (!activeAttachment.value) return
  triggerAttachmentDownload(activeAttachment.value)
}

function openInNewTab() {
  if (!activeAttachment.value?.url) return
  window.open(activeAttachment.value.url, '_blank', 'noopener,noreferrer')
}

async function copyAllText() {
  if (!textContent.value) return
  try {
    await copyText(textContent.value)
    ElMessage.success('已复制全文内容')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function adjustZoom(delta: number) {
  docxZoom.value = Math.min(150, Math.max(70, docxZoom.value + delta))
}
</script>

<template>
  <el-dialog
    v-model="previewVisible"
    :fullscreen="fullscreen"
    :width="fullscreen ? '100vw' : 'min(1080px, 95vw)'"
    top="4vh"
    class="pm-attachment-preview-dialog"
    modal-class="pm-overlay-backdrop"
    append-to-body
    destroy-on-close
  >
    <template #header>
      <div v-if="activeAttachment" class="preview-header">
        <div class="preview-title-group">
          <span
            class="preview-ext-badge font-mono-code"
            :style="{
              color: kindMeta.color,
              backgroundColor: kindMeta.bgColor,
              borderColor: kindMeta.borderColor
            }"
          >
            {{ kindMeta.badge }}
          </span>
          <div class="min-w-0">
            <div class="preview-filename" :title="activeAttachment.name">
              {{ activeAttachment.name }}
            </div>
            <div class="preview-meta">
              <span>{{ kindMeta.label }}</span>
              <span v-if="formattedSize" class="font-mono-code">· {{ formattedSize }}</span>
              <span
                v-if="previewMode === 'spreadsheet' && activeSheet && !loading && !errorMsg"
                class="font-mono-code"
              >
                · {{ activeSheet.rows.length }} 行 × {{ activeSheet.colCount }} 列
              </span>
            </div>
          </div>
        </div>

        <div class="preview-toolbar">
          <!-- Spreadsheet in-sheet search -->
          <div
            v-if="previewMode === 'spreadsheet' && activeSheet && activeSheet.rows.length > 0 && !errorMsg"
            class="sheet-search-box"
          >
            <el-input
              v-model="sheetSearch"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="表内高亮查找..."
              class="w-40"
            />
            <span v-if="normalizedSheetSearch" class="sheet-match-pill font-mono-code">
              {{ sheetMatchCount }} 处
            </span>
          </div>

          <!-- Markdown mode switcher -->
          <el-radio-group
            v-if="previewMode === 'markdown' && !errorMsg"
            v-model="mdViewMode"
            size="small"
          >
            <el-radio-button value="rendered">排版预览</el-radio-button>
            <el-radio-button value="source">源码</el-radio-button>
          </el-radio-group>

          <!-- CSV mode switcher -->
          <el-radio-group
            v-if="previewMode === 'text' && isCsv && !errorMsg"
            v-model="csvViewMode"
            size="small"
          >
            <el-radio-button value="table">表格</el-radio-button>
            <el-radio-button value="source">原文</el-radio-button>
          </el-radio-group>

          <!-- Docx zoom controls -->
          <div v-if="previewMode === 'docx' && !errorMsg" class="zoom-controls">
            <button type="button" class="tool-icon-btn" title="缩小" @click="adjustZoom(-10)">
              <el-icon :size="13"><ZoomOut /></el-icon>
            </button>
            <button type="button" class="zoom-label font-mono-code" title="重置为 100%" @click="docxZoom = 100">
              {{ docxZoom }}%
            </button>
            <button type="button" class="tool-icon-btn" title="放大" @click="adjustZoom(10)">
              <el-icon :size="13"><ZoomIn /></el-icon>
            </button>
          </div>

          <el-button
            v-if="(previewMode === 'markdown' || previewMode === 'text') && textContent && !errorMsg"
            size="small"
            :icon="CopyDocument"
            @click="copyAllText"
          >
            复制全文
          </el-button>

          <el-button
            v-if="previewMode === 'pdf' && !loading"
            size="small"
            :icon="Refresh"
            @click="loadPreviewContent"
          >
            重新加载
          </el-button>

          <el-button
            v-if="previewMode === 'pdf'"
            size="small"
            :icon="TopRight"
            @click="openInNewTab"
          >
            新窗口打开
          </el-button>

          <el-button type="primary" size="small" :icon="Download" @click="handleDownload">
            下载原文件
          </el-button>

          <button
            type="button"
            class="tool-icon-btn"
            :title="fullscreen ? '退出全屏' : '全屏查看'"
            @click="fullscreen = !fullscreen"
          >
            <el-icon :size="14"><FullScreen /></el-icon>
          </button>
        </div>
      </div>
    </template>

    <div v-if="activeAttachment" class="preview-stage" :class="{ 'is-fullscreen': fullscreen }">
      <!-- Loading -->
      <div v-if="loading" class="preview-state">
        <el-icon :size="26" class="is-loading text-blue-600"><Loading /></el-icon>
        <div class="text-sm font-medium text-slate-700 mt-2">正在加载附件预览...</div>
        <div class="text-xs text-slate-400 mt-1">{{ activeAttachment.name }}</div>
      </div>

      <!-- Error fallback -->
      <div v-else-if="errorMsg" class="preview-state">
        <el-icon :size="30" class="text-amber-500"><WarningFilled /></el-icon>
        <div class="text-sm font-semibold text-slate-800 mt-2">在线预览加载失败</div>
        <div class="text-xs text-slate-500 mt-1 max-w-md text-center">{{ errorMsg }}</div>
        <div class="flex items-center gap-2 mt-4">
          <el-button size="small" :icon="Refresh" @click="loadPreviewContent">重试预览</el-button>
          <el-button type="primary" size="small" :icon="Download" @click="handleDownload">
            下载原文件查看
          </el-button>
        </div>
      </div>

      <!-- PDF Preview -->
      <iframe
        v-else-if="previewMode === 'pdf' && pdfBlobUrl"
        :src="pdfBlobUrl"
        :title="activeAttachment.name"
        class="pdf-frame"
      />

      <!-- Markdown Preview -->
      <div v-else-if="previewMode === 'markdown'" class="doc-scroll-body">
        <div v-if="mdViewMode === 'rendered'" class="md-paper">
          <HelpMarkdownRenderer :content="textContent" empty-hint="该 Markdown 文档内容为空" />
        </div>
        <pre v-else class="raw-source-code"><code>{{ textContent }}</code></pre>
      </div>

      <!-- Text / CSV Preview -->
      <div v-else-if="previewMode === 'text'" class="doc-scroll-body">
        <div v-if="isCsv && csvViewMode === 'table' && parsedCsvRows.length > 0" class="csv-wrap">
          <table class="csv-table">
            <thead>
              <tr>
                <th v-for="(cell, idx) in parsedCsvRows[0]" :key="idx">{{ cell }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, rIdx) in parsedCsvRows.slice(1)" :key="rIdx">
                <td v-for="(cell, cIdx) in r" :key="cIdx">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <pre v-else class="raw-source-code"><code>{{ textContent }}</code></pre>
      </div>

      <!-- DOCX Preview -->
      <div v-else-if="previewMode === 'docx'" class="docx-scroll-body">
        <div
          class="docx-zoom-stage"
          :style="{
            transform: `scale(${docxZoom / 100})`,
            transformOrigin: 'top center'
          }"
        >
          <div ref="docxHostRef" class="docx-host" />
        </div>
      </div>

      <!-- XLSX Spreadsheet Preview -->
      <div v-else-if="previewMode === 'spreadsheet'" class="sheet-preview-shell">
        <div v-if="spreadsheetData && spreadsheetData.sheets.length > 0" class="sheet-tabs-bar">
          <div class="sheet-tabs-scroll">
            <button
              v-for="(s, idx) in spreadsheetData.sheets"
              :key="`${s.name}-${idx}`"
              type="button"
              class="sheet-tab-btn"
              :class="{ 'is-active': idx === activeSheetIndex }"
              @click="activeSheetIndex = idx"
            >
              <span>{{ s.name }}</span>
              <span class="sheet-tab-count font-mono-code">{{ s.rows.length }}</span>
            </button>
          </div>
          <span class="sheet-tip-hint">双击单元格可复制内容</span>
        </div>

        <div
          v-if="activeSheet && (activeSheet.truncatedRows || activeSheet.truncatedCols)"
          class="sheet-truncate-banner"
        >
          当前工作表共 {{ activeSheet.totalRows }} 行 × {{ activeSheet.totalCols }} 列，在线预览仅展示前
          {{ activeSheet.rows.length }} 行 × {{ activeSheet.colCount }} 列；如需查看完整内容请下载原文件。
        </div>

        <div v-if="!activeSheet || activeSheet.rows.length === 0" class="preview-state">
          <div class="text-sm font-medium text-slate-600">当前工作表暂无数据内容</div>
          <div class="text-xs text-slate-400 mt-1">可切换其他工作表页签或下载原文件查看</div>
        </div>

        <div v-else class="sheet-grid-scroll">
          <table class="xlsx-table">
            <colgroup>
              <col style="width: 44px" />
              <col
                v-for="(w, cIdx) in activeSheet.colWidths"
                :key="cIdx"
                :style="{ width: `${w}px`, minWidth: `${w}px` }"
              />
            </colgroup>
            <thead>
              <tr>
                <th class="xlsx-corner-th">#</th>
                <th v-for="cIdx in activeSheet.colCount" :key="cIdx" class="xlsx-col-th font-mono-code">
                  {{ columnIndexToLetter(cIdx - 1) }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, rIdx) in activeSheet.rows" :key="rIdx">
                <th class="xlsx-row-th font-mono-code">{{ rIdx + 1 }}</th>
                <template v-for="(cell, cIdx) in row" :key="cIdx">
                  <td
                    v-if="!cell.skip"
                    :rowspan="cell.rs"
                    :colspan="cell.cs"
                    class="xlsx-td"
                    :class="{ 'is-match': isSheetCellMatched(cell) }"
                    :style="buildCellInlineStyle(cell)"
                    @dblclick="copyCellValue(cell.v)"
                  >
                    {{ cell.v }}
                  </td>
                </template>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Non-previewable formats (doc/xls/ppt/pptx/zip) -->
      <div v-else class="preview-state">
        <div
          class="fallback-badge font-mono-code"
          :style="{
            color: kindMeta.color,
            backgroundColor: kindMeta.bgColor,
            borderColor: kindMeta.borderColor
          }"
        >
          {{ kindMeta.badge }}
        </div>
        <div class="text-base font-semibold text-slate-800 mt-3 max-w-lg text-center break-all">
          {{ activeAttachment.name }}
        </div>
        <div class="text-xs text-slate-500 mt-1.5">
          {{ kindMeta.label }}<span v-if="formattedSize"> · {{ formattedSize }}</span>
        </div>
        <p class="text-xs text-slate-400 mt-2 mb-4 text-center max-w-md leading-relaxed">
          {{
            activeAttachment.ext === 'doc'
              ? '旧版 Word 97-2003 (.doc) 暂不支持浏览器免下载渲染，建议直接下载后使用 Word / WPS 打开（.docx 格式支持直接在线预览）。'
              : activeAttachment.ext === 'xls'
                ? '旧版 Excel 97-2003 (.xls) 暂不支持浏览器免下载预览，请下载后打开（.xlsx 格式支持多 Sheet 在线预览）。'
                : '该格式暂不支持浏览器直接免下载预览，请点击下方按钮下载到本地打开。'
          }}
        </p>
        <el-button type="primary" :icon="Download" @click="handleDownload">
          下载原文件
        </el-button>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-right: 26px;
}

.preview-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.preview-ext-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 34px;
  padding: 0 7px;
  border-radius: 8px;
  border: 1px solid;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}

.preview-filename {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 1px;
}

.preview-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.sheet-search-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sheet-match-pill {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  border: 1px solid #fcd34d;
  white-space: nowrap;
}

.zoom-controls {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
}

.zoom-label {
  border: none;
  background: transparent;
  padding: 0 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: pointer;
}

.tool-icon-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
}

.tool-icon-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.preview-stage {
  height: 76vh;
  background: #f1f5f9;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.preview-stage.is-fullscreen {
  height: calc(100vh - 104px);
}

.preview-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 24px;
  background: #f8fafc;
}

.fallback-badge {
  width: 60px;
  height: 60px;
  border-radius: 14px;
  border: 1px solid;
  display: grid;
  place-items: center;
  font-size: 18px;
  font-weight: 700;
}

.pdf-frame {
  width: 100%;
  height: 100%;
  border: none;
  background: #525659;
}

.doc-scroll-body {
  flex: 1;
  overflow: auto;
  padding: 20px 24px;
}

.md-paper {
  max-width: 860px;
  margin: 0 auto;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 24px 32px;
  box-shadow: 0 2px 12px rgba(15, 23, 42, 0.05);
}

.raw-source-code {
  max-width: 920px;
  margin: 0 auto;
  padding: 18px 22px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: #1e293b;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.csv-wrap {
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  overflow: auto;
}

.csv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.csv-table th,
.csv-table td {
  padding: 7px 10px;
  border: 1px solid #e2e8f0;
  text-align: left;
  white-space: pre-wrap;
  word-break: break-word;
}

.csv-table th {
  background: #f8fafc;
  font-weight: 600;
  color: #334155;
  position: sticky;
  top: 0;
}

.docx-scroll-body {
  flex: 1;
  overflow: auto;
  padding: 16px;
  background: #e2e8f0;
}

.docx-zoom-stage {
  min-width: fit-content;
}

.docx-host :deep(.pm-docx-wrapper) {
  background: transparent !important;
  padding: 8px 0 24px !important;
}

.docx-host :deep(section.pm-docx) {
  box-shadow: 0 3px 16px rgba(15, 23, 42, 0.12) !important;
  margin-bottom: 16px !important;
}

/* XLSX Spreadsheet Preview */
.sheet-preview-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #ffffff;
}

.sheet-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 10px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  flex-shrink: 0;
}

.sheet-tabs-scroll {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  min-width: 0;
}

.sheet-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.sheet-tab-btn:hover {
  background: #eef2f6;
  color: #0f172a;
}

.sheet-tab-btn.is-active {
  background: #ffffff;
  border-color: #cbd5e1;
  color: #15803d;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}

.sheet-tab-count {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #64748b;
}

.sheet-tab-btn.is-active .sheet-tab-count {
  background: #dcfce7;
  color: #15803d;
}

.sheet-tip-hint {
  font-size: 11px;
  color: #94a3b8;
  white-space: nowrap;
  flex-shrink: 0;
}

.sheet-truncate-banner {
  padding: 6px 12px;
  background: #fffbeb;
  border-bottom: 1px solid #fde68a;
  color: #b45309;
  font-size: 11.5px;
  flex-shrink: 0;
}

.sheet-grid-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: #ffffff;
}

.xlsx-table {
  border-collapse: separate;
  border-spacing: 0;
  width: max-content;
  min-width: 100%;
  font-size: 12.5px;
  line-height: 1.45;
  color: #1e293b;
}

.xlsx-corner-th {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 4;
  background: #f1f5f9;
  border-right: 1px solid #cbd5e1;
  border-bottom: 1px solid #cbd5e1;
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
  height: 26px;
}

.xlsx-col-th {
  position: sticky;
  top: 0;
  z-index: 3;
  background: #f8fafc;
  border-right: 1px solid #e2e8f0;
  border-bottom: 1px solid #cbd5e1;
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
  height: 26px;
  padding: 0 6px;
}

.xlsx-row-th {
  position: sticky;
  left: 0;
  z-index: 2;
  background: #f8fafc;
  border-right: 1px solid #cbd5e1;
  border-bottom: 1px solid #e2e8f0;
  color: #64748b;
  font-size: 11px;
  font-weight: 500;
  text-align: center;
  padding: 4px 6px;
  user-select: none;
}

.xlsx-td {
  border-right: 1px solid #e2e8f0;
  border-bottom: 1px solid #e2e8f0;
  padding: 5px 9px;
  vertical-align: middle;
  white-space: pre-wrap;
  word-break: break-word;
  background: #ffffff;
}

.xlsx-td.is-match {
  background-color: #fef08a !important;
  color: #854d0e !important;
  outline: 1.5px solid #eab308;
  outline-offset: -1.5px;
}
</style>
