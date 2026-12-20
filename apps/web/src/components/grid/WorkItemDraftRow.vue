<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, Close, Loading, Paperclip, Picture, Plus } from '@element-plus/icons-vue'
import {
  ATTACHMENT_ACCEPT_ATTR,
  composeRichContent,
  extractFileExt,
  getAttachmentKindMeta,
  IMAGE_ACCEPT_ATTR,
  isAllowedAttachmentFile,
  MAX_ATTACHMENT_BYTES,
  parseRichContent,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type EmbeddedAttachment,
  type EmbeddedImage,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { storageApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { openAttachmentPreview } from '@/composables/useAttachmentPreview'
import { DraftUploadSessionGuard } from '@/utils/upload-session'

export interface DraftModel {
  _draftId?: number
  projectId: number
  moduleName: string
  type: WorkItemType
  description: string
  priority: WorkItemPriority
  ownerId: number | null
  sprintId: number | null
  status: WorkItemStatus
  remark: string
}

const props = defineProps<{
  draft: DraftModel
  draftToken: number
  showSprintColumn: boolean
  saving: boolean
  colSpan: number
}>()

const emit = defineEmits<{
  (e: 'submit', keepOpen: boolean): void
  (e: 'cancel'): void
  (e: 'uploading-change', uploading: boolean): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const rowRef = ref<HTMLTableRowElement | null>(null)
const descInputRef = ref<HTMLInputElement | null>(null)
const descImageRef = ref<HTMLInputElement | null>(null)
const descAttachRef = ref<HTMLInputElement | null>(null)
const remarkImageRef = ref<HTMLInputElement | null>(null)
const remarkAttachRef = ref<HTMLInputElement | null>(null)
type DraftRichField = 'description' | 'remark'
const uploadGuard = new DraftUploadSessionGuard<DraftRichField>(['description', 'remark'], props.draftToken)
const uploadingCounts = reactive<Record<DraftRichField, number>>({
  description: 0,
  remark: 0
})
const dragOverField = ref<DraftRichField | null>(null)
const isAnyUploading = computed(() => uploadingCounts.description > 0 || uploadingCounts.remark > 0)
let isUnmounted = false

function syncUploadingCounts() {
  uploadingCounts.description = uploadGuard.isFieldUploading('description') ? 1 : 0
  uploadingCounts.remark = uploadGuard.isFieldUploading('remark') ? 1 : 0
  emit('uploading-change', uploadingCounts.description > 0 || uploadingCounts.remark > 0)
}

function invalidateUploadSession(nextToken?: number) {
  if (typeof nextToken === 'number' && nextToken !== uploadGuard.getToken()) {
    uploadGuard.syncToken(nextToken)
  } else {
    uploadGuard.advance()
  }
  uploadingCounts.description = 0
  uploadingCounts.remark = 0
  dragOverField.value = null
  emit('uploading-change', false)
}

watch(
  () => props.draftToken,
  (nextToken) => {
    invalidateUploadSession(nextToken)
  }
)

watch(
  () => props.draft,
  () => {
    invalidateUploadSession()
  }
)

onBeforeUnmount(() => {
  isUnmounted = true
  invalidateUploadSession()
})

const canManageAll = computed(() => auth.can('work_item:manage_all'))
const assignableUsers = computed(() =>
  canManageAll.value ? workspace.users : auth.user ? [auth.user] : []
)
const assignableSprints = computed(() =>
  canManageAll.value ? workspace.sprints : workspace.sprints.filter((s) => s.status !== 'CLOSED')
)

const descParsed = computed(() => parseRichContent(props.draft.description))
const remarkParsed = computed(() => parseRichContent(props.draft.remark))

const descText = computed({
  get: () => descParsed.value.text,
  set: (v: string) => {
    props.draft.description = composeRichContent(
      v,
      descParsed.value.images,
      descParsed.value.attachments
    )
  }
})

const remarkText = computed({
  get: () => remarkParsed.value.text,
  set: (v: string) => {
    props.draft.remark = composeRichContent(
      v,
      remarkParsed.value.images,
      remarkParsed.value.attachments
    )
  }
})

function updateFieldMedia(
  field: 'description' | 'remark',
  nextImages: EmbeddedImage[],
  nextAttachments: EmbeddedAttachment[]
) {
  const currentText = field === 'description' ? descParsed.value.text : remarkParsed.value.text
  props.draft[field] = composeRichContent(currentText, nextImages, nextAttachments)
}

function removeFieldImage(field: 'description' | 'remark', idx: number) {
  const cur = field === 'description' ? descParsed.value : remarkParsed.value
  updateFieldMedia(
    field,
    cur.images.filter((_, i) => i !== idx),
    cur.attachments
  )
}

function removeFieldAttachment(field: 'description' | 'remark', idx: number) {
  const cur = field === 'description' ? descParsed.value : remarkParsed.value
  updateFieldMedia(
    field,
    cur.images,
    cur.attachments.filter((_, i) => i !== idx)
  )
}

async function uploadFieldMixedFiles(field: DraftRichField, files: File[]) {
  if (files.length === 0) return

  const imageFiles: File[] = []
  const docFiles: File[] = []
  const rejectedNames: string[] = []
  const oversizedNames: string[] = []

  for (const file of files) {
    if (file.type.startsWith('image/')) {
      imageFiles.push(file)
    } else if (!isAllowedAttachmentFile(file.name)) {
      rejectedNames.push(file.name || '未知文件')
    } else if (file.size > MAX_ATTACHMENT_BYTES) {
      oversizedNames.push(file.name)
    } else {
      docFiles.push(file)
    }
  }

  if (rejectedNames.length > 0) {
    ElMessage.warning(
      `不支持的文件类型（${rejectedNames.slice(0, 2).join('、')}），支持截图及 Word/PDF/MD/TXT/Excel/PPT/ZIP`
    )
  }
  if (oversizedNames.length > 0) {
    ElMessage.warning(`以下附件超过 20MB 上限：${oversizedNames.slice(0, 2).join('、')}`)
  }
  if (imageFiles.length === 0 && docFiles.length === 0) return

  const draftRef = props.draft
  const uploadCtx = uploadGuard.beginUpload(field)
  const isSessionCurrent = () =>
    !isUnmounted && uploadGuard.isCurrent(uploadCtx) && props.draft === draftRef

  syncUploadingCounts()
  let imgOk = 0
  let fileOk = 0

  try {
    for (const file of imageFiles) {
      if (!isSessionCurrent()) break
      try {
        const uploaded = await storageApi.uploadImage(file)
        if (!isSessionCurrent()) break
        const cur = field === 'description' ? descParsed.value : remarkParsed.value
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        updateFieldMedia(field, [...cur.images, { alt, url: uploaded.url }], cur.attachments)
        imgOk++
      } catch {
        // interceptor shows error toast
      }
    }

    for (const file of docFiles) {
      if (!isSessionCurrent()) break
      try {
        const uploaded = await storageApi.uploadFile(file)
        if (!isSessionCurrent()) break
        const cur = field === 'description' ? descParsed.value : remarkParsed.value
        updateFieldMedia(field, cur.images, [
          ...cur.attachments,
          {
            name: uploaded.name || file.name,
            url: uploaded.url,
            ext: uploaded.ext || extractFileExt(uploaded.name || file.name),
            size: uploaded.size || file.size
          }
        ])
        fileOk++
      } catch {
        // interceptor shows error toast
      }
    }

    if (isSessionCurrent()) {
      if (imgOk > 0 && fileOk > 0) {
        ElMessage.success(`已上传 ${imgOk} 张截图、${fileOk} 个附件`)
      } else if (imgOk > 0) {
        ElMessage.success(imgOk > 1 ? `已上传 ${imgOk} 张截图` : '截图已上传')
      } else if (fileOk > 0) {
        ElMessage.success(fileOk > 1 ? `已上传 ${fileOk} 个附件` : '附件已上传')
      }
    }
  } finally {
    uploadGuard.endUpload(uploadCtx)
    if (!isUnmounted && props.draft === draftRef) {
      syncUploadingCounts()
    }
  }
}

function handlePaste(event: ClipboardEvent, field: 'description' | 'remark') {
  const items = event.clipboardData?.items
  if (!items) return
  const files: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file') {
      const f = item.getAsFile()
      if (f && (f.type.startsWith('image/') || isAllowedAttachmentFile(f.name))) {
        files.push(f)
      }
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void uploadFieldMixedFiles(field, files)
  }
}

function handleDrop(event: DragEvent, field: 'description' | 'remark') {
  dragOverField.value = null
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (files.length > 0) {
    void uploadFieldMixedFiles(field, files)
  }
}

function onFileChange(event: Event, field: 'description' | 'remark') {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadFieldMixedFiles(field, files)
  }
}

function requestSubmit(keepOpen: boolean) {
  if (props.saving) return
  if (!uploadGuard.canSubmit()) {
    ElMessage.warning('附件仍在上传中，请稍候完成后再保存')
    return
  }
  emit('submit', keepOpen)
}

function handleKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('cancel')
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    const keepOpen = event.metaKey || event.ctrlKey || event.shiftKey
    requestSubmit(keepOpen)
  }
}

async function focusAndScroll() {
  await nextTick()
  rowRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  descInputRef.value?.focus()
}

onMounted(() => {
  focusAndScroll()
})

defineExpose({
  focusAndScroll,
  isUploading: () => uploadGuard.isUploading()
})
</script>

<template>
  <tr ref="rowRef" class="draft-row">
    <td class="pm-grid-cell text-center">
      <span class="draft-plus-dot">
        <el-icon :size="11"><Plus /></el-icon>
      </span>
    </td>

    <!-- Project -->
    <td class="pm-grid-cell">
      <select v-model="draft.projectId" class="draft-select" @keydown.esc.prevent="emit('cancel')">
        <option v-for="p in workspace.projects" :key="p.id" :value="p.id">
          {{ p.name }}
        </option>
      </select>
    </td>

    <!-- Module with autocomplete -->
    <td class="pm-grid-cell">
      <input
        v-model="draft.moduleName"
        :list="`draft-mod-list-${draft.projectId}`"
        class="draft-input"
        placeholder="功能模块"
        @keydown="handleKeydown"
      />
      <datalist :id="`draft-mod-list-${draft.projectId}`">
        <option
          v-for="m in workspace.modulesByProject[draft.projectId] || []"
          :key="m"
          :value="m"
        />
      </datalist>
    </td>

    <!-- Auto Code hint -->
    <td class="pm-grid-cell">
      <span class="draft-code-hint font-mono-code">自动编号</span>
    </td>

    <!-- Type -->
    <td class="pm-grid-cell">
      <select v-model="draft.type" class="draft-select" @keydown.esc.prevent="emit('cancel')">
        <option v-for="t in WORK_ITEM_TYPE_LIST" :key="t.value" :value="t.value">
          {{ t.label }}
        </option>
      </select>
    </td>

    <!-- Description + Paste/Upload Screenshots & Attachments -->
    <td class="pm-grid-cell">
      <div
        class="draft-rich-cell"
        :class="{ 'is-drag-over': dragOverField === 'description' }"
        @dragover.prevent="dragOverField = 'description'"
        @dragleave.self="dragOverField = null"
        @drop.prevent="handleDrop($event, 'description')"
      >
        <div class="draft-input-wrap">
          <input
            ref="descInputRef"
            v-model="descText"
            class="draft-input draft-desc-input has-dual-btn"
            placeholder="输入需求描述（支持粘贴截图 / 拖入附件）"
            @keydown="handleKeydown"
            @paste="handlePaste($event, 'description')"
          />
          <div class="draft-inline-btns">
            <button
              type="button"
              class="draft-img-btn"
              :disabled="uploadingCounts.description > 0"
              title="上传描述截图（支持直接粘贴）"
              @click="descImageRef?.click()"
            >
              <el-icon v-if="uploadingCounts.description > 0" :size="13" class="is-loading"><Loading /></el-icon>
              <el-icon v-else :size="13"><Picture /></el-icon>
            </button>
            <button
              type="button"
              class="draft-img-btn"
              :disabled="uploadingCounts.description > 0"
              title="上传文档附件（Word / PDF / MD 等）"
              @click="descAttachRef?.click()"
            >
              <el-icon :size="13"><Paperclip /></el-icon>
            </button>
          </div>
          <input
            ref="descImageRef"
            type="file"
            :accept="IMAGE_ACCEPT_ATTR"
            multiple
            class="hidden"
            @change="onFileChange($event, 'description')"
          />
          <input
            ref="descAttachRef"
            type="file"
            :accept="ATTACHMENT_ACCEPT_ATTR"
            multiple
            class="hidden"
            @change="onFileChange($event, 'description')"
          />
        </div>

        <div v-if="descParsed.images.length > 0" class="draft-thumbs">
          <div v-for="(img, idx) in descParsed.images" :key="`${img.url}-${idx}`" class="draft-thumb">
            <el-image
              :src="img.url"
              :preview-src-list="descParsed.images.map((i) => i.url)"
              :initial-index="idx"
              fit="cover"
              preview-teleported
              hide-on-click-modal
              class="draft-thumb-img"
            />
            <button
              type="button"
              class="draft-thumb-del"
              title="移除截图"
              @click="removeFieldImage('description', idx)"
            >
              <el-icon :size="9"><Close /></el-icon>
            </button>
          </div>
        </div>

        <div v-if="descParsed.attachments.length > 0" class="draft-files">
          <span
            v-for="(att, idx) in descParsed.attachments"
            :key="`${att.url}-${idx}`"
            class="draft-file-chip"
            :title="`点击预览：${att.name}`"
            @click="openAttachmentPreview(att)"
          >
            <span
              class="draft-file-badge font-mono-code"
              :style="{
                color: getAttachmentKindMeta(att.ext).color,
                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                borderColor: getAttachmentKindMeta(att.ext).borderColor
              }"
            >
              {{ getAttachmentKindMeta(att.ext).badge }}
            </span>
            <span class="draft-file-name">{{ att.name }}</span>
            <button
              type="button"
              class="draft-file-del"
              title="移除附件"
              @click.stop="removeFieldAttachment('description', idx)"
            >
              <el-icon :size="9"><Close /></el-icon>
            </button>
          </span>
        </div>
      </div>
    </td>

    <!-- Priority -->
    <td class="pm-grid-cell">
      <select v-model="draft.priority" class="draft-select" @keydown.esc.prevent="emit('cancel')">
        <option v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :value="p.value">
          {{ p.label }}
        </option>
      </select>
    </td>

    <!-- Owner -->
    <td class="pm-grid-cell">
      <select v-model="draft.ownerId" class="draft-select" @keydown.esc.prevent="emit('cancel')">
        <option v-for="u in assignableUsers" :key="u.id" :value="u.id">
          {{ canManageAll ? u.realName : `${u.realName}（本人）` }}
        </option>
        <option :value="null">未分配</option>
      </select>
    </td>

    <!-- Sprint -->
    <td v-if="showSprintColumn" class="pm-grid-cell">
      <select v-model="draft.sprintId" class="draft-select" @keydown.esc.prevent="emit('cancel')">
        <option :value="null">未排期</option>
        <option v-for="s in assignableSprints" :key="s.id" :value="s.id">
          {{ s.name }}
        </option>
      </select>
    </td>

    <!-- Status -->
    <td class="pm-grid-cell">
      <select v-model="draft.status" class="draft-select" @keydown.esc.prevent="emit('cancel')">
        <option v-for="st in WORK_ITEM_STATUS_LIST" :key="st.value" :value="st.value">
          {{ st.label }}
        </option>
      </select>
    </td>

    <!-- Remark + Paste/Upload Screenshots & Attachments -->
    <td class="pm-grid-cell">
      <div
        class="draft-rich-cell"
        :class="{ 'is-drag-over': dragOverField === 'remark' }"
        @dragover.prevent="dragOverField = 'remark'"
        @dragleave.self="dragOverField = null"
        @drop.prevent="handleDrop($event, 'remark')"
      >
        <div class="draft-input-wrap">
          <input
            v-model="remarkText"
            class="draft-input has-dual-btn"
            placeholder="备注 / 拖入附件"
            @keydown="handleKeydown"
            @paste="handlePaste($event, 'remark')"
          />
          <div class="draft-inline-btns">
            <button
              type="button"
              class="draft-img-btn"
              :disabled="uploadingCounts.remark > 0"
              title="上传备注截图（支持直接粘贴）"
              @click="remarkImageRef?.click()"
            >
              <el-icon v-if="uploadingCounts.remark > 0" :size="13" class="is-loading"><Loading /></el-icon>
              <el-icon v-else :size="13"><Picture /></el-icon>
            </button>
            <button
              type="button"
              class="draft-img-btn"
              :disabled="uploadingCounts.remark > 0"
              title="上传文档附件（Word / PDF / MD 等）"
              @click="remarkAttachRef?.click()"
            >
              <el-icon :size="13"><Paperclip /></el-icon>
            </button>
          </div>
          <input
            ref="remarkImageRef"
            type="file"
            :accept="IMAGE_ACCEPT_ATTR"
            multiple
            class="hidden"
            @change="onFileChange($event, 'remark')"
          />
          <input
            ref="remarkAttachRef"
            type="file"
            :accept="ATTACHMENT_ACCEPT_ATTR"
            multiple
            class="hidden"
            @change="onFileChange($event, 'remark')"
          />
        </div>

        <div v-if="remarkParsed.images.length > 0" class="draft-thumbs">
          <div v-for="(img, idx) in remarkParsed.images" :key="`${img.url}-${idx}`" class="draft-thumb">
            <el-image
              :src="img.url"
              :preview-src-list="remarkParsed.images.map((i) => i.url)"
              :initial-index="idx"
              fit="cover"
              preview-teleported
              hide-on-click-modal
              class="draft-thumb-img"
            />
            <button
              type="button"
              class="draft-thumb-del"
              title="移除截图"
              @click="removeFieldImage('remark', idx)"
            >
              <el-icon :size="9"><Close /></el-icon>
            </button>
          </div>
        </div>

        <div v-if="remarkParsed.attachments.length > 0" class="draft-files">
          <span
            v-for="(att, idx) in remarkParsed.attachments"
            :key="`${att.url}-${idx}`"
            class="draft-file-chip"
            :title="`点击预览：${att.name}`"
            @click="openAttachmentPreview(att)"
          >
            <span
              class="draft-file-badge font-mono-code"
              :style="{
                color: getAttachmentKindMeta(att.ext).color,
                backgroundColor: getAttachmentKindMeta(att.ext).bgColor,
                borderColor: getAttachmentKindMeta(att.ext).borderColor
              }"
            >
              {{ getAttachmentKindMeta(att.ext).badge }}
            </span>
            <span class="draft-file-name">{{ att.name }}</span>
            <button
              type="button"
              class="draft-file-del"
              title="移除附件"
              @click.stop="removeFieldAttachment('remark', idx)"
            >
              <el-icon :size="9"><Close /></el-icon>
            </button>
          </span>
        </div>
      </div>
    </td>

    <!-- Clean action placeholder -->
    <td class="pm-grid-cell text-center">
      <span class="text-[11px] text-blue-600 font-medium">新增中</span>
    </td>
  </tr>

  <!-- Dedicated attached action bar row right below the draft row -->
  <tr class="draft-action-row">
    <td :colspan="colSpan">
      <div class="draft-action-bar">
        <div class="flex items-center gap-2">
          <el-button
            size="small"
            type="primary"
            :icon="Check"
            :loading="saving"
            :disabled="isAnyUploading"
            @click="requestSubmit(false)"
          >
            保存
          </el-button>
          <el-button
            size="small"
            type="primary"
            plain
            :icon="Plus"
            :loading="saving"
            :disabled="isAnyUploading"
            @click="requestSubmit(true)"
          >
            保存并继续
          </el-button>
          <el-button size="small" :icon="Close" :disabled="saving" @click="emit('cancel')">
            取消
          </el-button>
        </div>
        <div class="draft-hints">
          <kbd class="pm-kbd">Enter</kbd>
          <span>保存并定位</span>
          <span class="hint-sep">·</span>
          <kbd class="pm-kbd">⌘/Ctrl + Enter</kbd>
          <span>保存并继续下一条</span>
          <span class="hint-sep">·</span>
          <kbd class="pm-kbd">⌘/Ctrl + V</kbd>
          <span>粘贴截图 / 拖入 Word、PDF、MD 附件</span>
          <span class="hint-sep">·</span>
          <kbd class="pm-kbd">Esc</kbd>
          <span>取消</span>
        </div>
      </div>
    </td>
  </tr>
</template>

<style scoped>
.draft-row {
  background: oklch(0.965 0.022 255);
}

.draft-row td {
  border-top: 2px solid var(--brand-primary);
  border-bottom: 1px dashed oklch(0.84 0.04 255);
  padding-top: 8px;
  padding-bottom: 8px;
  vertical-align: top;
}

.draft-plus-dot {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--brand-primary);
  color: #ffffff;
  display: inline-grid;
  place-items: center;
  margin-top: 5px;
}

.draft-code-hint {
  display: inline-block;
  margin-top: 4px;
  font-size: 11px;
  color: oklch(0.5 0.08 255);
  background: oklch(0.93 0.03 255);
  padding: 2px 7px;
  border-radius: 5px;
}

.draft-rich-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  border-radius: 6px;
}

.draft-rich-cell.is-drag-over {
  box-shadow: 0 0 0 2px var(--brand-primary);
}

.draft-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.draft-input,
.draft-select {
  width: 100%;
  height: 30px;
  padding: 3px 6px;
  border: 1px solid oklch(0.84 0.03 255);
  border-radius: 6px;
  background: #ffffff;
  font-size: 12.5px;
  font-family: inherit;
  color: var(--text-primary);
  transition: border-color 120ms var(--ease-out-expo), box-shadow 120ms var(--ease-out-expo);
}

.draft-input.has-dual-btn {
  padding-right: 50px;
}

.draft-inline-btns {
  position: absolute;
  right: 3px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 1px;
}

.draft-img-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.draft-img-btn:hover:not(:disabled) {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.draft-thumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.draft-thumb {
  position: relative;
  width: 30px;
  height: 30px;
  border-radius: 5px;
  overflow: hidden;
  border: 1px solid oklch(0.84 0.04 255);
  background: #ffffff;
}

.draft-thumb-img {
  width: 100%;
  height: 100%;
  display: block;
  cursor: zoom-in;
}

.draft-thumb-del {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  border: none;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.draft-thumb-del:hover {
  background: #dc2626;
}

.draft-files {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.draft-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 170px;
  height: 22px;
  padding: 0 3px 0 3px;
  border-radius: 5px;
  border: 1px solid oklch(0.84 0.04 255);
  background: #ffffff;
  font-size: 11px;
  color: var(--text-primary);
  cursor: pointer;
}

.draft-file-chip:hover {
  border-color: var(--brand-primary);
}

.draft-file-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 15px;
  min-width: 18px;
  padding: 0 3px;
  border-radius: 3px;
  border: 1px solid;
  font-size: 9px;
  font-weight: 700;
  flex-shrink: 0;
}

.draft-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.draft-file-del {
  width: 15px;
  height: 15px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
}

.draft-file-del:hover {
  background: #fee2e2;
  color: #dc2626;
}

.draft-select {
  padding: 2px 4px;
  white-space: nowrap;
}

.draft-desc-input {
  border-color: oklch(0.68 0.12 255);
}

.draft-input:focus,
.draft-select:focus {
  outline: none;
  border-color: var(--brand-primary);
  box-shadow: var(--focus-ring);
}

.draft-action-row td {
  background: oklch(0.98 0.012 255);
  border-bottom: 2px solid oklch(0.84 0.05 255);
  padding: 6px 14px;
}

.draft-action-bar {
  position: sticky;
  left: 14px;
  width: fit-content;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.draft-hints {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.pm-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #ffffff;
  border: 1px solid var(--border-default);
  color: var(--text-primary);
  box-shadow: 0 1px 0 var(--border-subtle);
}

.hint-sep {
  color: var(--text-muted);
}

.hidden {
  display: none;
}
</style>
