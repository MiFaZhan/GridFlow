<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Close, Loading, Picture, Plus } from '@element-plus/icons-vue'
import {
  composeTextWithImages,
  parseEmbeddedImages,
  type EmbeddedImage,
  type UploadedImageDTO
} from '@proj-manager/shared'
import { storageApi } from '@/api'

const props = withDefaults(
  defineProps<{
    modelValue: string
    readonly?: boolean
    rows?: number
    placeholder?: string
    emptyText?: string
    uploadEnabled?: boolean
    customUpload?: (file: File) => Promise<UploadedImageDTO>
  }>(),
  {
    readonly: false,
    rows: 3,
    placeholder: '请输入内容，支持直接粘贴或拖拽截图...',
    emptyText: '暂无内容',
    uploadEnabled: true
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const fileInputRef = ref<HTMLInputElement | null>(null)
const uploadingCount = ref(0)
const dragOver = ref(false)

const parsed = computed(() => parseEmbeddedImages(props.modelValue))
const textValue = computed(() => parsed.value.text)
const images = computed(() => parsed.value.images)
const previewUrls = computed(() => images.value.map((i) => i.url))

function updateCombined(nextText: string, nextImages: EmbeddedImage[]) {
  emit('update:modelValue', composeTextWithImages(nextText, nextImages))
}

function handleTextInput(val: string) {
  updateCombined(val, images.value)
}

function removeImage(index: number) {
  const next = images.value.filter((_, idx) => idx !== index)
  updateCombined(textValue.value, next)
}

async function uploadFiles(files: File[]) {
  if (!props.uploadEnabled) return
  const imageFiles = files.filter((f) => f.type.startsWith('image/'))
  if (imageFiles.length === 0) return

  let nextImages = [...images.value]
  uploadingCount.value += imageFiles.length
  let successCount = 0

  for (const file of imageFiles) {
    try {
      const uploaded = props.customUpload
        ? await props.customUpload(file)
        : await storageApi.uploadImage(file)
      const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
      nextImages = [...nextImages, { alt, url: uploaded.url }]
      updateCombined(textValue.value, nextImages)
      successCount++
    } catch {
      // error toast handled by axios interceptor
    } finally {
      uploadingCount.value = Math.max(0, uploadingCount.value - 1)
    }
  }

  if (successCount > 0) {
    ElMessage.success(successCount > 1 ? `已上传 ${successCount} 张截图` : '截图已上传')
  }
}

function handlePaste(event: ClipboardEvent) {
  if (props.readonly) return
  const items = event.clipboardData?.items
  if (!items) return
  const files: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile()
      if (f) files.push(f)
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadFiles(files)
  }
}

function handleDrop(event: DragEvent) {
  dragOver.value = false
  if (props.readonly) return
  const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
    f.type.startsWith('image/')
  )
  if (files.length > 0) {
    void uploadFiles(files)
  }
}

function openFileDialog() {
  if (props.readonly) return
  fileInputRef.value?.click()
}

function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadFiles(files)
  }
}
</script>

<template>
  <!-- Readonly View -->
  <div v-if="readonly" class="rich-readonly">
    <div v-if="textValue" class="rich-readonly-text">{{ textValue }}</div>
    <div v-else-if="images.length === 0" class="rich-empty">{{ emptyText }}</div>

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

    <div v-if="uploadEnabled || images.length > 0" class="rich-attachments">
      <div class="rich-gallery">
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
          :disabled="uploadingCount > 0"
          title="点击上传本地图片，或直接在文本框内 Ctrl/Cmd+V 粘贴截图"
          @click="openFileDialog"
        >
          <el-icon v-if="uploadingCount > 0" :size="16" class="is-loading"><Loading /></el-icon>
          <el-icon v-else :size="16"><Plus /></el-icon>
          <span>{{ uploadingCount > 0 ? '上传中' : '上传截图' }}</span>
        </button>
      </div>

      <div v-if="uploadEnabled" class="upload-hint">
        <el-icon :size="12"><Picture /></el-icon>
        <span>支持直接在框内 <kbd>⌘/Ctrl+V</kbd> 粘贴截图、拖拽或点击上传</span>
      </div>
    </div>

    <input
      ref="fileInputRef"
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
      multiple
      class="hidden"
      @change="handleFileChange"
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
  gap: 6px;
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
