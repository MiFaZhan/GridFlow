<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, Close, Loading, Picture, Plus } from '@element-plus/icons-vue'
import {
  composeTextWithImages,
  parseEmbeddedImages,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type EmbeddedImage,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { storageApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'

export interface DraftModel {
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
  showSprintColumn: boolean
  saving: boolean
  colSpan: number
}>()

const emit = defineEmits<{
  (e: 'submit', keepOpen: boolean): void
  (e: 'cancel'): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const rowRef = ref<HTMLTableRowElement | null>(null)
const descInputRef = ref<HTMLInputElement | null>(null)
const descFileRef = ref<HTMLInputElement | null>(null)
const remarkFileRef = ref<HTMLInputElement | null>(null)
const uploadingField = ref<'description' | 'remark' | null>(null)

const canManageAll = computed(() => auth.can('work_item:manage_all'))
const assignableUsers = computed(() =>
  canManageAll.value ? workspace.users : auth.user ? [auth.user] : []
)
const assignableSprints = computed(() =>
  canManageAll.value ? workspace.sprints : workspace.sprints.filter((s) => s.status !== 'CLOSED')
)

const descParsed = computed(() => parseEmbeddedImages(props.draft.description))
const remarkParsed = computed(() => parseEmbeddedImages(props.draft.remark))

const descText = computed({
  get: () => descParsed.value.text,
  set: (v: string) => {
    props.draft.description = composeTextWithImages(v, descParsed.value.images)
  }
})

const remarkText = computed({
  get: () => remarkParsed.value.text,
  set: (v: string) => {
    props.draft.remark = composeTextWithImages(v, remarkParsed.value.images)
  }
})

function updateFieldImages(field: 'description' | 'remark', nextImages: EmbeddedImage[]) {
  const currentText = field === 'description' ? descParsed.value.text : remarkParsed.value.text
  props.draft[field] = composeTextWithImages(currentText, nextImages)
}

function removeFieldImage(field: 'description' | 'remark', idx: number) {
  const list = field === 'description' ? descParsed.value.images : remarkParsed.value.images
  updateFieldImages(
    field,
    list.filter((_, i) => i !== idx)
  )
}

async function uploadFieldFiles(field: 'description' | 'remark', files: File[]) {
  const imageFiles = files.filter((f) => f.type.startsWith('image/'))
  if (imageFiles.length === 0) return

  uploadingField.value = field
  let nextImages = [...(field === 'description' ? descParsed.value.images : remarkParsed.value.images)]
  let okCount = 0

  try {
    for (const file of imageFiles) {
      try {
        const uploaded = await storageApi.uploadImage(file)
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        nextImages = [...nextImages, { alt, url: uploaded.url }]
        updateFieldImages(field, nextImages)
        okCount++
      } catch {
        // interceptor shows error toast
      }
    }
    if (okCount > 0) {
      ElMessage.success(okCount > 1 ? `已上传 ${okCount} 张截图` : '截图已上传')
    }
  } finally {
    uploadingField.value = null
  }
}

function handlePaste(event: ClipboardEvent, field: 'description' | 'remark') {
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
    void uploadFieldFiles(field, files)
  }
}

function onFileChange(event: Event, field: 'description' | 'remark') {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadFieldFiles(field, files)
  }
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
    emit('submit', keepOpen)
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

defineExpose({ focusAndScroll })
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

    <!-- Description + Paste/Upload Screenshots -->
    <td class="pm-grid-cell">
      <div class="draft-rich-cell">
        <div class="draft-input-wrap">
          <input
            ref="descInputRef"
            v-model="descText"
            class="draft-input draft-desc-input has-img-btn"
            placeholder="输入需求描述（支持直接 ⌘/Ctrl+V 粘贴截图）"
            @keydown="handleKeydown"
            @paste="handlePaste($event, 'description')"
          />
          <button
            type="button"
            class="draft-img-btn"
            :disabled="uploadingField === 'description'"
            title="上传描述截图（也支持直接粘贴）"
            @click="descFileRef?.click()"
          >
            <el-icon v-if="uploadingField === 'description'" :size="13" class="is-loading"><Loading /></el-icon>
            <el-icon v-else :size="13"><Picture /></el-icon>
          </button>
          <input
            ref="descFileRef"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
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

    <!-- Remark + Paste/Upload Screenshots -->
    <td class="pm-grid-cell">
      <div class="draft-rich-cell">
        <div class="draft-input-wrap">
          <input
            v-model="remarkText"
            class="draft-input has-img-btn"
            placeholder="备注 / 粘贴截图"
            @keydown="handleKeydown"
            @paste="handlePaste($event, 'remark')"
          />
          <button
            type="button"
            class="draft-img-btn"
            :disabled="uploadingField === 'remark'"
            title="上传备注截图（也支持直接粘贴）"
            @click="remarkFileRef?.click()"
          >
            <el-icon v-if="uploadingField === 'remark'" :size="13" class="is-loading"><Loading /></el-icon>
            <el-icon v-else :size="13"><Picture /></el-icon>
          </button>
          <input
            ref="remarkFileRef"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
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
            :disabled="uploadingField !== null"
            @click="emit('submit', false)"
          >
            保存
          </el-button>
          <el-button
            size="small"
            type="primary"
            plain
            :icon="Plus"
            :loading="saving"
            :disabled="uploadingField !== null"
            @click="emit('submit', true)"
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
          <span>描述/备注直接粘贴截图</span>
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

.draft-input.has-img-btn {
  padding-right: 28px;
}

.draft-img-btn {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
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
