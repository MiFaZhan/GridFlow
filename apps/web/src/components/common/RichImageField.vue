<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Close, Download, Loading, Paperclip, Picture, Plus, Refresh, View, WarningFilled } from '@element-plus/icons-vue'
import {
  ATTACHMENT_ACCEPT_ATTR,
  composeRichContent,
  extractFileExt,
  formatFileSize,
  getAttachmentKindMeta,
  IMAGE_ACCEPT_ATTR,
  isAllowedAttachmentFile,
  MAX_ATTACHMENT_BYTES,
  parseRichContent,
  type EmbeddedAttachment,
  type EmbeddedImage,
  type UploadedFileDTO,
  type UploadedImageDTO
} from '@proj-manager/shared'
import { storageApi } from '@/api'
import {
  openAttachmentPreview,
  triggerAttachmentDownload
} from '@/composables/useAttachmentPreview'
import { resolveUploadErrorMessage } from '@/utils/upload-error'

const props = withDefaults(
  defineProps<{
    modelValue: string
    readonly?: boolean
    rows?: number
    placeholder?: string
    emptyText?: string
    uploadEnabled?: boolean
    allowFiles?: boolean
    uploadScope?: 'internal'
    customUpload?: (file: File) => Promise<UploadedImageDTO>
    customFileUpload?: (file: File) => Promise<UploadedFileDTO>
  }>(),
  {
    readonly: false,
    rows: 3,
    placeholder: '请输入内容，支持直接粘贴截图或拖拽 Word / PDF / MD 等附件...',
    emptyText: '暂无内容',
    uploadEnabled: true,
    allowFiles: true
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'uploading-change', uploading: boolean, count: number): void
  (e: 'upload-error', payload: { file: File; kind: 'image' | 'file'; message: string }): void
}>()

interface FailedUploadItem {
  id: number
  kind: 'image' | 'file'
  file: File
  name: string
  reason: string
  retrying: boolean
}

let failedUploadSeq = 1
const imageInputRef = ref<HTMLInputElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const uploadingImagesCount = ref(0)
const uploadingFilesCount = ref(0)
const failedUploads = ref<FailedUploadItem[]>([])
const dragOver = ref(false)

const uploadingCount = computed(() => uploadingImagesCount.value + uploadingFilesCount.value)
const isUploading = computed(() => uploadingCount.value > 0)

watch(
  uploadingCount,
  (count) => {
    emit('uploading-change', count > 0, count)
  },
  { flush: 'sync' }
)

const parsed = computed(() => parseRichContent(props.modelValue))
const textValue = computed(() => parsed.value.text)
const images = computed(() => parsed.value.images)
const attachments = computed(() => parsed.value.attachments)
const previewUrls = computed(() => images.value.map((i) => i.url))
const isEmptyAll = computed(
  () => !textValue.value && images.value.length === 0 && attachments.value.length === 0
)

function updateCombined(
  nextText: string,
  nextImages: EmbeddedImage[],
  nextAttachments: EmbeddedAttachment[]
) {
  emit('update:modelValue', composeRichContent(nextText, nextImages, nextAttachments))
}

function handleTextInput(val: string) {
  updateCombined(val, images.value, attachments.value)
}

function removeImage(index: number) {
  const next = images.value.filter((_, idx) => idx !== index)
  updateCombined(textValue.value, next, attachments.value)
}

function removeAttachment(index: number) {
  const next = attachments.value.filter((_, idx) => idx !== index)
  updateCombined(textValue.value, images.value, next)
}

function recordUploadFailure(kind: 'image' | 'file', file: File, err: unknown) {
  const reason = resolveUploadErrorMessage(err)
  const name = file.name || (kind === 'image' ? '截图' : '附件')
  failedUploads.value = [
    ...failedUploads.value,
    {
      id: failedUploadSeq++,
      kind,
      file,
      name,
      reason,
      retrying: false
    }
  ]
  emit('upload-error', { file, kind, message: reason })
  // 自定义上传通道（如公开反馈页独立 client）无全局拦截器，必须主动弹窗提示
  const usedCustom = kind === 'image' ? Boolean(props.customUpload) : Boolean(props.customFileUpload)
  if (usedCustom) {
    ElMessage.error(`${name} 上传失败：${reason}`)
  }
}

function dismissFailedUpload(id: number) {
  failedUploads.value = failedUploads.value.filter((item) => item.id !== id)
}

function clearFailedUploads() {
  failedUploads.value = []
}

async function retryFailedUpload(entry: FailedUploadItem) {
  if (entry.retrying) return
  entry.retrying = true
  try {
    if (entry.kind === 'image') {
      uploadingImagesCount.value += 1
      try {
        const uploaded = props.customUpload
          ? await props.customUpload(entry.file)
          : await storageApi.uploadImage(entry.file, props.uploadScope ? { scope: props.uploadScope } : undefined)
        const alt = entry.file.name ? entry.file.name.replace(/\.[^.]+$/, '') : '截图'
        updateCombined(textValue.value, [...images.value, { alt, url: uploaded.url }], attachments.value)
        dismissFailedUpload(entry.id)
        ElMessage.success(`「${entry.name}」重试上传成功`)
      } catch (err) {
        const reason = resolveUploadErrorMessage(err)
        entry.reason = reason
        emit('upload-error', { file: entry.file, kind: 'image', message: reason })
        if (props.customUpload) {
          ElMessage.error(`${entry.name} 上传失败：${reason}`)
        }
      } finally {
        uploadingImagesCount.value = Math.max(0, uploadingImagesCount.value - 1)
      }
    } else {
      uploadingFilesCount.value += 1
      try {
        const uploaded = props.customFileUpload
          ? await props.customFileUpload(entry.file)
          : await storageApi.uploadFile(entry.file, props.uploadScope ? { scope: props.uploadScope } : undefined)
        updateCombined(textValue.value, images.value, [
          ...attachments.value,
          {
            name: uploaded.name || entry.file.name,
            url: uploaded.url,
            ext: uploaded.ext || extractFileExt(uploaded.name || entry.file.name),
            size: uploaded.size || entry.file.size
          }
        ])
        dismissFailedUpload(entry.id)
        ElMessage.success(`「${entry.name}」重试上传成功`)
      } catch (err) {
        const reason = resolveUploadErrorMessage(err)
        entry.reason = reason
        emit('upload-error', { file: entry.file, kind: 'file', message: reason })
        if (props.customFileUpload) {
          ElMessage.error(`${entry.name} 上传失败：${reason}`)
        }
      } finally {
        uploadingFilesCount.value = Math.max(0, uploadingFilesCount.value - 1)
      }
    }
  } finally {
    entry.retrying = false
  }
}

async function uploadImageFiles(files: File[]) {
  if (!props.uploadEnabled) return
  const imageFiles = files.filter((f) => f.type.startsWith('image/'))
  if (imageFiles.length === 0) return

  uploadingImagesCount.value += imageFiles.length
  let successCount = 0

  for (const file of imageFiles) {
    try {
      const uploaded = props.customUpload
        ? await props.customUpload(file)
        : await storageApi.uploadImage(file, props.uploadScope ? { scope: props.uploadScope } : undefined)
      const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
      updateCombined(textValue.value, [...images.value, { alt, url: uploaded.url }], attachments.value)
      successCount++
    } catch (err) {
      recordUploadFailure('image', file, err)
    } finally {
      uploadingImagesCount.value = Math.max(0, uploadingImagesCount.value - 1)
    }
  }

  if (successCount > 0) {
    ElMessage.success(successCount > 1 ? `已上传 ${successCount} 张截图` : '截图已上传')
  }
}

async function uploadDocumentFiles(files: File[]) {
  if (!props.uploadEnabled || !props.allowFiles || files.length === 0) return

  const validFiles: File[] = []
  const rejectedNames: string[] = []
  const oversizedNames: string[] = []

  for (const file of files) {
    if (!isAllowedAttachmentFile(file.name)) {
      rejectedNames.push(file.name || '未知文件')
      continue
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      oversizedNames.push(file.name)
      continue
    }
    validFiles.push(file)
  }

  if (rejectedNames.length > 0) {
    ElMessage.warning(
      `不支持的附件类型（${rejectedNames.slice(0, 2).join('、')}），仅支持 Word / PDF / MD / TXT / Excel / PPT / ZIP`
    )
  }
  if (oversizedNames.length > 0) {
    ElMessage.warning(`以下附件超过 20MB 上限：${oversizedNames.slice(0, 2).join('、')}`)
  }
  if (validFiles.length === 0) return

  uploadingFilesCount.value += validFiles.length
  let successCount = 0

  for (const file of validFiles) {
    try {
      const uploaded = props.customFileUpload
        ? await props.customFileUpload(file)
        : await storageApi.uploadFile(file, props.uploadScope ? { scope: props.uploadScope } : undefined)
      updateCombined(textValue.value, images.value, [
        ...attachments.value,
        {
          name: uploaded.name || file.name,
          url: uploaded.url,
          ext: uploaded.ext || extractFileExt(uploaded.name || file.name),
          size: uploaded.size || file.size
        }
      ])
      successCount++
    } catch (err) {
      recordUploadFailure('file', file, err)
    } finally {
      uploadingFilesCount.value = Math.max(0, uploadingFilesCount.value - 1)
    }
  }

  if (successCount > 0) {
    ElMessage.success(successCount > 1 ? `已上传 ${successCount} 个附件` : '附件已上传')
  }
}

async function uploadMixedFiles(files: File[]) {
  const imageFiles: File[] = []
  const docFiles: File[] = []
  for (const f of files) {
    if (f.type.startsWith('image/')) {
      imageFiles.push(f)
    } else if (props.allowFiles) {
      docFiles.push(f)
    }
  }
  if (imageFiles.length > 0) {
    await uploadImageFiles(imageFiles)
  }
  if (docFiles.length > 0) {
    await uploadDocumentFiles(docFiles)
  }
}

function handlePaste(event: ClipboardEvent) {
  if (props.readonly) return
  const items = event.clipboardData?.items
  if (!items) return
  const files: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file') {
      const f = item.getAsFile()
      if (f && (f.type.startsWith('image/') || (props.allowFiles && isAllowedAttachmentFile(f.name)))) {
        files.push(f)
      }
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadMixedFiles(files)
  }
}

function handleDrop(event: DragEvent) {
  dragOver.value = false
  if (props.readonly) return
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (files.length > 0) {
    void uploadMixedFiles(files)
  }
}

function openImageDialog() {
  if (props.readonly) return
  imageInputRef.value?.click()
}

function openFileDialog() {
  if (props.readonly || !props.allowFiles) return
  fileInputRef.value?.click()
}

function handleImageChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadImageFiles(files)
  }
}

function handleDocFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadDocumentFiles(files)
  }
}

defineExpose({
  isUploading,
  uploadingCount,
  clearFailedUploads
})
</script>

<template>
  <!-- Readonly View -->
  <div v-if="readonly" class="rich-readonly">
    <div v-if="textValue" class="rich-readonly-text">{{ textValue }}</div>
    <div v-else-if="isEmptyAll" class="rich-empty">{{ emptyText }}</div>

    <div v-if="images.length > 0" class="rich-gallery" :class="{ 'mt-2.5': Boolean(textValue) }">
      <div v-for="(img, idx) in images" :key="`${img.url}-${idx}`" class="thumb-card">
        <el-image
          :src="img.url"
          :preview-src-list="previewUrls"
          :initial-index="idx"
          fit="cover"
          preview-teleported
          hide-on-click-modal
          class="thumb-img"
        />
      </div>
    </div>

    <div
      v-if="attachments.length > 0"
      class="file-list"
      :class="{ 'mt-2.5': Boolean(textValue || images.length > 0) }"
    >
      <div
        v-for="(att, idx) in attachments"
        :key="`${att.url}-${idx}`"
        class="file-card"
        @click="openAttachmentPreview(att)"
      >
        <span
          class="file-ext-badge font-mono-code"
          :style="{
            color: getAttachmentKindMeta(att.ext).color,
            backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
            borderColor: getAttachmentKindMeta(att.ext).borderColor
          }"
        >
          {{ getAttachmentKindMeta(att.ext).badge }}
        </span>
        <div class="file-card-info">
          <div class="file-card-name" :title="att.name">{{ att.name }}</div>
          <div class="file-card-meta">
            <span>{{ getAttachmentKindMeta(att.ext).label }}</span>
            <span v-if="att.size" class="font-mono-code">· {{ formatFileSize(att.size) }}</span>
          </div>
        </div>
        <div class="file-card-actions" @click.stop>
          <button
            type="button"
            class="file-act-btn"
            title="在线预览"
            @click="openAttachmentPreview(att)"
          >
            <el-icon :size="13"><View /></el-icon>
          </button>
          <button
            type="button"
            class="file-act-btn"
            title="下载原文件"
            @click="triggerAttachmentDownload(att)"
          >
            <el-icon :size="13"><Download /></el-icon>
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Editable View -->
  <div
    v-else
    class="rich-editor"
    :class="{ 'is-drag-over': dragOver }"
    @dragover.prevent="dragOver = true"
    @dragleave.self="dragOver = false"
    @drop.prevent="handleDrop"
  >
    <el-input
      :model-value="textValue"
      type="textarea"
      :rows="rows"
      :placeholder="placeholder"
      @update:model-value="handleTextInput"
      @paste="handlePaste"
    />

    <div v-if="uploadEnabled || images.length > 0 || attachments.length > 0" class="rich-attachments">
      <!-- Image gallery -->
      <div v-if="uploadEnabled || images.length > 0" class="rich-gallery">
        <div v-for="(img, idx) in images" :key="`${img.url}-${idx}`" class="thumb-card">
          <el-image
            :src="img.url"
            :preview-src-list="previewUrls"
            :initial-index="idx"
            fit="cover"
            preview-teleported
            hide-on-click-modal
            class="thumb-img"
          />
          <button
            type="button"
            class="thumb-remove"
            title="移除截图"
            @click="removeImage(idx)"
          >
            <el-icon :size="11"><Close /></el-icon>
          </button>
        </div>

        <button
          v-if="uploadEnabled"
          type="button"
          class="upload-tile"
          :disabled="uploadingImagesCount > 0"
          title="点击上传本地图片，或直接在文本框内 Ctrl/Cmd+V 粘贴截图"
          @click="openImageDialog"
        >
          <el-icon v-if="uploadingImagesCount > 0" :size="16" class="is-loading"><Loading /></el-icon>
          <el-icon v-else :size="16"><Plus /></el-icon>
          <span>{{ uploadingImagesCount > 0 ? '上传中' : '上传截图' }}</span>
        </button>

        <button
          v-if="uploadEnabled && allowFiles"
          type="button"
          class="upload-tile is-file-tile"
          :disabled="uploadingFilesCount > 0"
          title="上传 Word / PDF / Markdown / TXT / Excel / PPT / ZIP 附件（单文件 ≤ 20MB）"
          @click="openFileDialog"
        >
          <el-icon v-if="uploadingFilesCount > 0" :size="16" class="is-loading"><Loading /></el-icon>
          <el-icon v-else :size="16"><Paperclip /></el-icon>
          <span>{{ uploadingFilesCount > 0 ? '上传中' : '上传附件' }}</span>
        </button>
      </div>

      <!-- Uploaded document attachments -->
      <div v-if="attachments.length > 0" class="file-list">
        <div
          v-for="(att, idx) in attachments"
          :key="`${att.url}-${idx}`"
          class="file-card"
          @click="openAttachmentPreview(att)"
        >
          <span
            class="file-ext-badge font-mono-code"
            :style="{
              color: getAttachmentKindMeta(att.ext).color,
              backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
              borderColor: getAttachmentKindMeta(att.ext).borderColor
            }"
          >
            {{ getAttachmentKindMeta(att.ext).badge }}
          </span>
          <div class="file-card-info">
            <div class="file-card-name" :title="att.name">{{ att.name }}</div>
            <div class="file-card-meta">
              <span>{{ getAttachmentKindMeta(att.ext).label }}</span>
              <span v-if="att.size" class="font-mono-code">· {{ formatFileSize(att.size) }}</span>
            </div>
          </div>
          <div class="file-card-actions" @click.stop>
            <button
              type="button"
              class="file-act-btn"
              title="在线预览"
              @click="openAttachmentPreview(att)"
            >
              <el-icon :size="13"><View /></el-icon>
            </button>
            <button
              type="button"
              class="file-act-btn"
              title="下载原文件"
              @click="triggerAttachmentDownload(att)"
            >
              <el-icon :size="13"><Download /></el-icon>
            </button>
            <button
              type="button"
              class="file-act-btn is-danger"
              title="移除附件"
              @click="removeAttachment(idx)"
            >
              <el-icon :size="13"><Close /></el-icon>
            </button>
          </div>
        </div>
      </div>

      <!-- Failed uploads with per-file retry & dismiss -->
      <div v-if="failedUploads.length > 0" class="failed-upload-list">
        <div v-for="entry in failedUploads" :key="entry.id" class="failed-upload-item">
          <el-icon :size="14" class="failed-upload-icon"><WarningFilled /></el-icon>
          <div class="failed-upload-body">
            <div class="failed-upload-name" :title="entry.name">{{ entry.name }}</div>
            <div class="failed-upload-reason">{{ entry.reason }}</div>
          </div>
          <div class="failed-upload-actions">
            <button
              type="button"
              class="failed-act-btn is-retry"
              :disabled="entry.retrying"
              @click="retryFailedUpload(entry)"
            >
              <el-icon :size="12" :class="{ 'is-loading': entry.retrying }"><Refresh /></el-icon>
              <span>{{ entry.retrying ? '重试中' : '重试' }}</span>
            </button>
            <button
              type="button"
              class="failed-act-btn"
              title="移除失败记录"
              :disabled="entry.retrying"
              @click="dismissFailedUpload(entry.id)"
            >
              <el-icon :size="12"><Close /></el-icon>
            </button>
          </div>
        </div>
      </div>

      <div v-if="uploadEnabled" class="upload-hint">
        <el-icon :size="12"><Picture /></el-icon>
        <span v-if="allowFiles">
          支持 <kbd>⌘/Ctrl+V</kbd> 粘贴截图，或拖拽/上传 Word、PDF、MD、Excel、PPT、ZIP（≤20MB）
        </span>
        <span v-else>
          支持直接在框内 <kbd>⌘/Ctrl+V</kbd> 粘贴截图、拖拽或点击上传
        </span>
      </div>
    </div>

    <input
      ref="imageInputRef"
      type="file"
      :accept="IMAGE_ACCEPT_ATTR"
      multiple
      class="hidden"
      @change="handleImageChange"
    />
    <input
      v-if="allowFiles"
      ref="fileInputRef"
      type="file"
      :accept="ATTACHMENT_ACCEPT_ATTR"
      multiple
      class="hidden"
      @change="handleDocFileChange"
    />
  </div>
</template>

<style scoped>
.rich-readonly {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 10px 12px;
}

.rich-readonly-text {
  font-size: 13.5px;
  line-height: 1.6;
  color: #1e293b;
  white-space: pre-wrap;
  word-break: break-word;
}

.rich-empty {
  font-size: 12.5px;
  color: #94a3b8;
}

.rich-editor {
  border-radius: 8px;
  transition: box-shadow 140ms ease;
}

.rich-editor.is-drag-over {
  box-shadow: 0 0 0 2px var(--brand-primary);
}

.rich-attachments {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rich-gallery {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.thumb-card {
  position: relative;
  width: 68px;
  height: 68px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  flex-shrink: 0;
}

.thumb-img {
  width: 100%;
  height: 100%;
  display: block;
  cursor: zoom-in;
}

.thumb-remove {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: none;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease;
}

.thumb-card:hover .thumb-remove,
.thumb-card:focus-within .thumb-remove,
.thumb-remove:focus-visible {
  opacity: 1;
}

@media (hover: none) {
  .thumb-remove {
    opacity: 0.92;
  }
}

.thumb-remove:hover {
  background: #dc2626;
}

.upload-tile {
  width: 68px;
  height: 68px;
  border-radius: 8px;
  border: 1px dashed var(--border-strong);
  background: oklch(0.985 0.005 250);
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  cursor: pointer;
  transition:
    border-color 120ms ease,
    background-color 120ms ease,
    color 120ms ease;
}

.upload-tile:hover:not(:disabled) {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.upload-tile:disabled {
  opacity: 0.6;
  cursor: wait;
}

.file-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.file-card {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.file-card:hover {
  border-color: var(--brand-primary);
  background: oklch(0.988 0.008 255);
}

.file-ext-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 28px;
  padding: 0 5px;
  border-radius: 6px;
  border: 1px solid;
  font-size: 10.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.file-card-info {
  min-width: 0;
  flex: 1;
}

.file-card-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-card-meta {
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 1px;
}

.file-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.file-act-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.file-act-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.file-act-btn.is-danger:hover {
  background: #fef2f2;
  color: #dc2626;
}

.failed-upload-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.failed-upload-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 7px;
  background: #fef2f2;
  border: 1px solid #fecaca;
}

.failed-upload-icon {
  color: #dc2626;
  flex-shrink: 0;
}

.failed-upload-body {
  min-width: 0;
  flex: 1;
}

.failed-upload-name {
  font-size: 12px;
  font-weight: 500;
  color: #991b1b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.failed-upload-reason {
  font-size: 11px;
  color: #b91c1c;
  margin-top: 1px;
}

.failed-upload-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.failed-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid #fecaca;
  background: #ffffff;
  color: #991b1b;
  font-size: 11px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.failed-act-btn:hover:not(:disabled) {
  background: #fee2e2;
  border-color: #fca5a5;
}

.failed-act-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.upload-hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.upload-hint kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 0 4px;
  border-radius: 4px;
  background: #ffffff;
  border: 1px solid var(--border-default);
  color: var(--text-secondary);
}

.hidden {
  display: none;
}
</style>
