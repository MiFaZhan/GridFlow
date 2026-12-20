<script setup lang="ts">
import { computed } from 'vue'
import {
  formatFileSize,
  getAttachmentKindMeta,
  parseRichContent,
  type EmbeddedAttachment
} from '@proj-manager/shared'
import { openAttachmentPreview } from '@/composables/useAttachmentPreview'

const props = withDefaults(
  defineProps<{
    content: string | null | undefined
    emptyText?: string
    compact?: boolean
    maxThumbs?: number
    maxFiles?: number
    maxLines?: number
  }>(),
  {
    emptyText: '—',
    compact: false,
    maxThumbs: 4,
    maxFiles: 2,
    maxLines: undefined
  }
)

const parsed = computed(() => parseRichContent(props.content))
const previewUrls = computed(() => parsed.value.images.map((i) => i.url))
const visibleImages = computed(() => parsed.value.images.slice(0, props.maxThumbs))
const extraImageCount = computed(() => Math.max(0, parsed.value.images.length - props.maxThumbs))

const visibleFiles = computed(() => parsed.value.attachments.slice(0, props.maxFiles))
const hiddenFiles = computed(() => parsed.value.attachments.slice(props.maxFiles))
const extraFileCount = computed(() => hiddenFiles.value.length)
const isEmptyAll = computed(
  () =>
    !parsed.value.text &&
    parsed.value.images.length === 0 &&
    parsed.value.attachments.length === 0
)

function buildFileTitle(att: EmbeddedAttachment): string {
  const size = formatFileSize(att.size)
  return size ? `点击预览：${att.name}（${size}）` : `点击预览：${att.name}`
}
</script>

<template>
  <div class="rich-cell" :class="{ 'is-compact': compact }">
    <div
      v-if="parsed.text"
      class="rich-cell-text"
      :class="{ 'is-clamped': Boolean(maxLines) }"
      :style="maxLines ? { '--rich-max-lines': String(maxLines) } : undefined"
    >
      {{ parsed.text }}
    </div>
    <span v-else-if="isEmptyAll" class="rich-cell-empty">{{ emptyText }}</span>

    <div
      v-if="parsed.images.length > 0"
      class="rich-cell-thumbs"
      :class="{ 'mt-1.5': Boolean(parsed.text) }"
      @click.stop
      @dblclick.stop
    >
      <div
        v-for="(img, idx) in visibleImages"
        :key="`${img.url}-${idx}`"
        class="mini-thumb"
        :title="`点击查看大图 (${idx + 1}/${parsed.images.length})`"
      >
        <el-image
          :src="img.url"
          :preview-src-list="previewUrls"
          :initial-index="idx"
          fit="cover"
          preview-teleported
          hide-on-click-modal
          class="mini-thumb-img"
        />
      </div>
      <span v-if="extraImageCount > 0" class="extra-badge font-mono-code">
        +{{ extraImageCount }}
      </span>
    </div>

    <div
      v-if="parsed.attachments.length > 0"
      class="rich-cell-files"
      :class="{ 'mt-1.5': Boolean(parsed.text || parsed.images.length > 0) }"
      @click.stop
      @dblclick.stop
    >
      <button
        v-for="(att, idx) in visibleFiles"
        :key="`${att.url}-${idx}`"
        type="button"
        class="file-chip"
        :title="buildFileTitle(att)"
        @click.stop="openAttachmentPreview(att)"
      >
        <span
          class="file-chip-badge font-mono-code"
          :style="{
            color: getAttachmentKindMeta(att.ext).color,
            backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
            borderColor: getAttachmentKindMeta(att.ext).borderColor
          }"
        >
          {{ getAttachmentKindMeta(att.ext).badge }}
        </span>
        <span class="file-chip-name">{{ att.name }}</span>
      </button>
      <span
        v-if="extraFileCount > 0"
        class="extra-badge font-mono-code"
        :title="`更多附件：${hiddenFiles.map((f) => f.name).join('、')}`"
      >
        +{{ extraFileCount }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.rich-cell {
  min-width: 0;
}

.rich-cell-text {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.rich-cell-text.is-clamped {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--rich-max-lines, 3);
  overflow: hidden;
}

.rich-cell.is-compact .rich-cell-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.rich-cell-empty {
  color: #cbd5e1;
  font-size: 12px;
}

.rich-cell-thumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.mini-thumb {
  width: 34px;
  height: 34px;
  border-radius: 5px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
  flex-shrink: 0;
  transition: border-color 120ms ease, transform 120ms ease;
}

.rich-cell.is-compact .mini-thumb {
  width: 28px;
  height: 28px;
}

.mini-thumb:hover {
  border-color: var(--brand-primary);
  transform: translateY(-1px);
}

.mini-thumb-img {
  width: 100%;
  height: 100%;
  display: block;
  cursor: zoom-in;
}

.rich-cell-files {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 180px;
  height: 23px;
  padding: 0 7px 0 3px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
}

.rich-cell.is-compact .file-chip {
  max-width: 150px;
  height: 21px;
  font-size: 11px;
}

.file-chip:hover {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.file-chip-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 16px;
  min-width: 20px;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
  flex-shrink: 0;
}

.file-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.extra-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 21px;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11px;
  font-weight: 600;
}
</style>
