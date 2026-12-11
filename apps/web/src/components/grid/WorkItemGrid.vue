<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowRight,
  Close,
  Delete,
  Document,
  DocumentCopy,
  Loading,
  Picture,
  Plus
} from '@element-plus/icons-vue'
import {
  canDeleteWorkItem,
  canEditWorkItem,
  composeTextWithImages,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  parseEmbeddedImages,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_STATUS_LIST,
  WORK_ITEM_TYPE_LIST,
  type EmbeddedImage,
  type WorkItemDTO,
  type WorkItemPriority,
  type WorkItemStatus,
  type WorkItemType
} from '@proj-manager/shared'
import { storageApi, workItemApi, type CreateWorkItemPayload } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import WorkItemDraftRow, { type DraftModel } from './WorkItemDraftRow.vue'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'
import RichCellContent from '@/components/common/RichCellContent.vue'

export type GroupMode = 'none' | 'project' | 'project-module'

const props = withDefaults(
  defineProps<{
    items: WorkItemDTO[]
    loading?: boolean
    groupMode?: GroupMode
    defaultSprintId?: number | null
    showSprintColumn?: boolean
    readonly?: boolean
    density?: 'comfortable' | 'compact'
  }>(),
  {
    loading: false,
    groupMode: 'project-module',
    defaultSprintId: null,
    showSprintColumn: true,
    readonly: false,
    density: 'comfortable'
  }
)

const emit = defineEmits<{
  (e: 'refresh'): void
  (e: 'item-updated', item: WorkItemDTO): void
  (e: 'item-created', item: WorkItemDTO): void
  (e: 'item-deleted', ids: number[]): void
  (e: 'open-detail', item: WorkItemDTO): void
  (e: 'open-paste'): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const gridScrollRef = ref<HTMLDivElement | null>(null)

// Highlight newly created row
const highlightedRowId = ref<number | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null

function flashRow(itemId: number, scrollToCenter = true) {
  highlightedRowId.value = itemId
  if (highlightTimer) clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => {
    if (highlightedRowId.value === itemId) highlightedRowId.value = null
  }, 2400)

  if (scrollToCenter) {
    nextTick(() => {
      const rowEl = gridScrollRef.value?.querySelector<HTMLElement>(`tr[data-item-id="${itemId}"]`)
      rowEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }
}

// Per-row data permissions (mirrors backend rules)
const canManageAll = computed(() => auth.can('work_item:manage_all'))

function canEditItem(item: WorkItemDTO) {
  return !props.readonly && canEditWorkItem(item, auth.user)
}

function canEditOwner(item: WorkItemDTO) {
  if (!canEditItem(item)) return false
  if (canManageAll.value) return true
  return item.createdById === auth.user?.id
}

function canDeleteItem(item: WorkItemDTO) {
  return !props.readonly && canDeleteWorkItem(item, auth.user)
}

const assignableSprints = computed(() =>
  canManageAll.value ? workspace.sprints : workspace.sprints.filter((s) => s.status !== 'CLOSED')
)

// Selection (restricted to rows the current user can edit)
const selectedIds = ref<number[]>([])
const selectedSet = computed(() => new Set(selectedIds.value))
const editableItems = computed(() => props.items.filter((i) => canEditItem(i)))
const allSelected = computed(
  () =>
    editableItems.value.length > 0 &&
    editableItems.value.every((i) => selectedSet.value.has(i.id))
)
const isIndeterminate = computed(
  () => selectedIds.value.length > 0 && !allSelected.value
)
const canBatchDelete = computed(() => {
  if (!selectedIds.value.length) return false
  const byId = new Map(props.items.map((i) => [i.id, i]))
  return selectedIds.value.every((id) => {
    const it = byId.get(id)
    return it ? canDeleteItem(it) : false
  })
})

watch(
  () => [props.items, props.readonly, auth.user?.id, auth.permissions] as const,
  () => {
    const valid = new Set(editableItems.value.map((i) => i.id))
    selectedIds.value = selectedIds.value.filter((id) => valid.has(id))
  }
)

function toggleSelectAll() {
  if (props.readonly || editableItems.value.length === 0) return
  lastToggledId.value = null
  selectedIds.value = allSelected.value ? [] : editableItems.value.map((i) => i.id)
}

const lastToggledId = ref<number | null>(null)

function toggleSelectRow(item: WorkItemDTO, event?: Event) {
  if (!canEditItem(item)) return
  const mouseEvt = event as MouseEvent | undefined
  const isShift = Boolean(mouseEvt?.shiftKey)

  if (isShift && lastToggledId.value !== null && lastToggledId.value !== item.id) {
    const visibleEditableIds = displayRows.value
      .filter((r): r is Extract<RenderRow, { kind: 'item' }> => r.kind === 'item' && canEditItem(r.item))
      .map((r) => r.item.id)
    const startIdx = visibleEditableIds.indexOf(lastToggledId.value)
    const endIdx = visibleEditableIds.indexOf(item.id)
    if (startIdx >= 0 && endIdx >= 0) {
      const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx]
      const rangeIds = visibleEditableIds.slice(lo, hi + 1)
      const next = new Set(selectedIds.value)
      for (const id of rangeIds) next.add(id)
      selectedIds.value = Array.from(next)
      lastToggledId.value = item.id
      return
    }
  }

  const idx = selectedIds.value.indexOf(item.id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(item.id)
  lastToggledId.value = item.id
}

// Collapsible groups
const collapsedGroups = ref<Set<string>>(new Set())
function toggleGroup(key: string) {
  const next = new Set(collapsedGroups.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  collapsedGroups.value = next
}

const allProjectGroupKeys = computed(() =>
  displayRows.value
    .filter((r): r is Extract<RenderRow, { kind: 'project-header' }> => r.kind === 'project-header')
    .map((r) => r.key)
)

const allGroupsCollapsed = computed(
  () =>
    allProjectGroupKeys.value.length > 0 &&
    allProjectGroupKeys.value.every((key) => collapsedGroups.value.has(key))
)

function toggleAllGroups() {
  if (allGroupsCollapsed.value) {
    collapsedGroups.value = new Set()
  } else {
    collapsedGroups.value = new Set(allProjectGroupKeys.value)
  }
}

function ensureGroupsExpandedFor(projectId: number, moduleName?: string) {
  const next = new Set(collapsedGroups.value)
  const pKey = `p-${projectId}`
  next.delete(pKey)
  const mod = moduleName?.trim() || '未分模块'
  next.delete(`${pKey}-m-${mod}`)
  collapsedGroups.value = next
}

// Unified flat render list (zero duplicated templates!)
type RenderRow =
  | {
      kind: 'project-header'
      key: string
      projectId: number
      projectName: string
      color: string
      done: number
      total: number
    }
  | {
      kind: 'module-header'
      key: string
      projectId: number
      moduleName: string
      count: number
    }
  | {
      kind: 'item'
      key: string
      item: WorkItemDTO
    }
  | {
      kind: 'draft'
      key: string
      targetKey: string
    }

const activeDraftTarget = ref<string | null>(null)

const displayRows = computed<RenderRow[]>(() => {
  const rows: RenderRow[] = []

  if (activeDraftTarget.value === 'top') {
    rows.push({ kind: 'draft', key: 'draft-top', targetKey: 'top' })
  }

  if (props.groupMode === 'none') {
    for (const item of props.items) {
      rows.push({ kind: 'item', key: `item-${item.id}`, item })
    }
  } else {
    const map = new Map<
      number,
      {
        key: string
        projectId: number
        projectName: string
        color: string
        done: number
        total: number
        items: WorkItemDTO[]
      }
    >()

    for (const item of props.items) {
      if (!map.has(item.projectId)) {
        map.set(item.projectId, {
          key: `p-${item.projectId}`,
          projectId: item.projectId,
          projectName: item.project?.name || '未分类',
          color: item.project?.color || '#2563eb',
          done: 0,
          total: 0,
          items: []
        })
      }
      const g = map.get(item.projectId)!
      g.items.push(item)
      g.total++
      if (item.status === 'COMPLETED' || item.status === 'RELEASED') g.done++
    }

    for (const g of map.values()) {
      rows.push({
        kind: 'project-header',
        key: g.key,
        projectId: g.projectId,
        projectName: g.projectName,
        color: g.color,
        done: g.done,
        total: g.total
      })

      if (activeDraftTarget.value === g.key) {
        rows.push({ kind: 'draft', key: `draft-${g.key}`, targetKey: g.key })
      }

      if (collapsedGroups.value.has(g.key)) continue

      if (props.groupMode === 'project-module') {
        const modMap = new Map<string, WorkItemDTO[]>()
        for (const item of g.items) {
          const mod = item.moduleName?.trim() || '未分模块'
          if (!modMap.has(mod)) modMap.set(mod, [])
          modMap.get(mod)!.push(item)
        }
        for (const [moduleName, modItems] of modMap.entries()) {
          const subKey = `${g.key}-m-${moduleName}`
          rows.push({
            kind: 'module-header',
            key: subKey,
            projectId: g.projectId,
            moduleName,
            count: modItems.length
          })
          if (!collapsedGroups.value.has(subKey)) {
            for (const item of modItems) {
              rows.push({ kind: 'item', key: `item-${item.id}`, item })
            }
            if (activeDraftTarget.value === subKey) {
              rows.push({ kind: 'draft', key: `draft-${subKey}`, targetKey: subKey })
            }
          }
        }
      } else {
        for (const item of g.items) {
          rows.push({ kind: 'item', key: `item-${item.id}`, item })
        }
      }
    }
  }

  if (activeDraftTarget.value === 'bottom') {
    rows.push({ kind: 'draft', key: 'draft-bottom', targetKey: 'bottom' })
  }

  return rows
})

// Single shared lightweight floating cell picker (replaces 2,400+ Popper instances!)
type PickerKind = 'project' | 'type' | 'priority' | 'owner' | 'sprint' | 'status'

interface PickerOption {
  value: string | number | null
  label: string
  dotColor?: string
  active?: boolean
}

const pickerState = reactive<{
  open: boolean
  kind: PickerKind | null
  item: WorkItemDTO | null
  top: number
  left: number
  search: string
}>({
  open: false,
  kind: null,
  item: null,
  top: 0,
  left: 0,
  search: ''
})

const pickerElRef = ref<HTMLDivElement | null>(null)
const pickerSearchRef = ref<HTMLInputElement | null>(null)
const pickerHighlightIdx = ref(0)

const pickerOptions = computed<PickerOption[]>(() => {
  const item = pickerState.item
  if (!item || !pickerState.kind) return []

  let list: PickerOption[] = []
  switch (pickerState.kind) {
    case 'project':
      list = workspace.projects.map((p) => ({
        value: p.id,
        label: p.name,
        dotColor: p.color,
        active: item.projectId === p.id
      }))
      break
    case 'type':
      list = WORK_ITEM_TYPE_LIST.map((t) => ({
        value: t.value,
        label: t.label,
        dotColor: t.dotColor,
        active: item.type === t.value
      }))
      break
    case 'priority':
      list = WORK_ITEM_PRIORITY_LIST.map((p) => ({
        value: p.value,
        label: p.label,
        dotColor: p.dotColor,
        active: item.priority === p.value
      }))
      break
    case 'owner':
      if (canManageAll.value) {
        list = [
          { value: null, label: '未分配', active: item.ownerId === null },
          ...workspace.users.map((u) => ({
            value: u.id,
            label: u.realName,
            active: item.ownerId === u.id
          }))
        ]
      } else {
        list = [
          { value: null, label: '未分配', active: item.ownerId === null },
          ...(auth.user
            ? [
                {
                  value: auth.user.id,
                  label: `${auth.user.realName}（本人）`,
                  active: item.ownerId === auth.user.id
                }
              ]
            : [])
        ]
      }
      break
    case 'sprint':
      list = [
        { value: null, label: '未排期（退回产品待办）', active: item.sprintId === null },
        ...assignableSprints.value.map((s) => ({
          value: s.id,
          label: s.name,
          active: item.sprintId === s.id
        }))
      ]
      break
    case 'status':
      list = WORK_ITEM_STATUS_LIST.map((st) => ({
        value: st.value,
        label: st.label,
        dotColor: st.dotColor,
        active: item.status === st.value
      }))
      break
  }

  const kw = pickerState.search.trim().toLowerCase()
  if (!kw) return list
  return list.filter((o) => o.label.toLowerCase().includes(kw))
})

const showPickerSearch = computed(
  () =>
    pickerState.kind === 'project' ||
    (pickerState.kind === 'owner' && canManageAll.value) ||
    pickerState.kind === 'sprint'
)

function closePicker() {
  pickerState.open = false
  pickerState.kind = null
  pickerState.item = null
  pickerState.search = ''
  pickerHighlightIdx.value = 0
}

watch(
  () => pickerState.search,
  () => {
    pickerHighlightIdx.value = 0
  }
)

function scrollHighlightedPickerOption() {
  nextTick(() => {
    const el = pickerElRef.value?.querySelector<HTMLElement>('.picker-opt.is-highlighted')
    el?.scrollIntoView({ block: 'nearest' })
  })
}

async function openPicker(event: MouseEvent, item: WorkItemDTO, kind: PickerKind) {
  if (!canEditItem(item)) return
  if (kind === 'owner' && !canEditOwner(item)) return
  event.stopPropagation()

  if (pickerState.open && pickerState.item?.id === item.id && pickerState.kind === kind) {
    closePicker()
    return
  }

  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  const menuHeight = kind === 'project' || kind === 'sprint' ? 280 : 220
  const menuWidth = kind === 'sprint' ? 210 : 168

  const openUpward = window.innerHeight - rect.bottom < menuHeight + 16
  const top = openUpward
    ? Math.max(8, rect.top - Math.min(menuHeight, 260) - 4)
    : rect.bottom + 4
  const left = Math.min(rect.left, window.innerWidth - menuWidth - 12)

  pickerState.open = true
  pickerState.kind = kind
  pickerState.item = item
  pickerState.top = top
  pickerState.left = Math.max(8, left)
  pickerState.search = ''

  await nextTick()
  const activeIndex = pickerOptions.value.findIndex((o) => o.active)
  pickerHighlightIdx.value = activeIndex >= 0 ? activeIndex : 0
  if (showPickerSearch.value) {
    pickerSearchRef.value?.focus()
  }
  scrollHighlightedPickerOption()
}

async function selectPickerOption(opt: PickerOption) {
  const item = pickerState.item
  const kind = pickerState.kind
  closePicker()
  if (!item || !kind) return

  if (kind === 'project' && typeof opt.value === 'number' && opt.value !== item.projectId) {
    await patchField(item, { projectId: opt.value })
  } else if (kind === 'type' && typeof opt.value === 'string' && opt.value !== item.type) {
    await patchField(item, { type: opt.value as WorkItemType })
  } else if (kind === 'priority' && typeof opt.value === 'string' && opt.value !== item.priority) {
    await patchField(item, { priority: opt.value as WorkItemPriority })
  } else if (kind === 'owner' && opt.value !== item.ownerId) {
    await patchField(item, { ownerId: opt.value as number | null })
  } else if (kind === 'sprint' && opt.value !== item.sprintId) {
    await patchField(item, { sprintId: opt.value as number | null })
  } else if (kind === 'status' && typeof opt.value === 'string' && opt.value !== item.status) {
    await patchField(item, { status: opt.value as WorkItemStatus })
  }
}

function handleGlobalPointerDown(event: MouseEvent) {
  if (!pickerState.open) return
  if (pickerElRef.value?.contains(event.target as Node)) return
  closePicker()
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (pickerState.open) {
    const opts = pickerOptions.value
    if (event.key === 'Escape') {
      event.preventDefault()
      closePicker()
      return
    }
    if (event.key === 'ArrowDown' && opts.length > 0) {
      event.preventDefault()
      pickerHighlightIdx.value = (pickerHighlightIdx.value + 1) % opts.length
      scrollHighlightedPickerOption()
      return
    }
    if (event.key === 'ArrowUp' && opts.length > 0) {
      event.preventDefault()
      pickerHighlightIdx.value = (pickerHighlightIdx.value - 1 + opts.length) % opts.length
      scrollHighlightedPickerOption()
      return
    }
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && opts.length > 0) {
      event.preventDefault()
      const chosen = opts[pickerHighlightIdx.value] ?? opts[0]
      if (chosen) void selectPickerOption(chosen)
      return
    }
    return
  }

  if (event.key === 'Escape' && !editingCell.value && !activeDraftTarget.value && selectedIds.value.length > 0) {
    selectedIds.value = []
  }
}

onMounted(() => {
  document.addEventListener('mousedown', handleGlobalPointerDown)
  document.addEventListener('keydown', handleGlobalKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', handleGlobalPointerDown)
  document.removeEventListener('keydown', handleGlobalKeydown)
})

// Active inline text editing cell (with IME composition guard & screenshot paste/upload)
const editingCell = ref<{ id: number; field: 'moduleName' | 'description' | 'remark' } | null>(null)
const editingValue = ref('')
const editingImages = ref<EmbeddedImage[]>([])
const inlineUploading = ref(false)
const suppressInlineBlur = ref(false)
const editInputRef = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
const inlineFileInputRef = ref<HTMLInputElement | null>(null)

function isEditing(id: number, field: 'moduleName' | 'description' | 'remark') {
  return editingCell.value?.id === id && editingCell.value?.field === field
}

async function startEdit(item: WorkItemDTO, field: 'moduleName' | 'description' | 'remark') {
  if (!canEditItem(item)) return
  closePicker()
  editingCell.value = { id: item.id, field }
  const rawVal = (item[field] ?? '') as string
  if (field === 'description' || field === 'remark') {
    const parsed = parseEmbeddedImages(rawVal)
    editingValue.value = parsed.text
    editingImages.value = [...parsed.images]
  } else {
    editingValue.value = rawVal
    editingImages.value = []
  }
  await nextTick()
  const el = Array.isArray(editInputRef.value) ? editInputRef.value[0] : editInputRef.value
  el?.focus()
  if (el && 'select' in el && field === 'moduleName') {
    el.select()
  }
}

function cancelEdit() {
  editingCell.value = null
  editingValue.value = ''
  editingImages.value = []
  inlineUploading.value = false
  suppressInlineBlur.value = false
}

function handleInlineBlur(item: WorkItemDTO, field: 'moduleName' | 'description' | 'remark') {
  if (suppressInlineBlur.value || inlineUploading.value) return
  void commitTextEdit(item, field)
}

function triggerInlineImageUpload() {
  suppressInlineBlur.value = true
  inlineFileInputRef.value?.click()
  const restore = () => {
    window.removeEventListener('focus', restore)
    setTimeout(() => {
      if (!inlineUploading.value) {
        suppressInlineBlur.value = false
        const el = Array.isArray(editInputRef.value) ? editInputRef.value[0] : editInputRef.value
        el?.focus()
      }
    }, 250)
  }
  window.addEventListener('focus', restore)
}

async function uploadInlineFiles(files: File[]) {
  const imageFiles = files.filter((f) => f.type.startsWith('image/'))
  if (imageFiles.length === 0) return
  inlineUploading.value = true
  suppressInlineBlur.value = true
  let okCount = 0
  try {
    for (const file of imageFiles) {
      try {
        const uploaded = await storageApi.uploadImage(file)
        const alt = file.name ? file.name.replace(/\.[^.]+$/, '') : '截图'
        editingImages.value = [...editingImages.value, { alt, url: uploaded.url }]
        okCount++
      } catch {
        // interceptor shows toast
      }
    }
    if (okCount > 0) {
      ElMessage.success(okCount > 1 ? `已上传 ${okCount} 张截图` : '截图已上传')
    }
  } finally {
    inlineUploading.value = false
    suppressInlineBlur.value = false
    await nextTick()
    const el = Array.isArray(editInputRef.value) ? editInputRef.value[0] : editInputRef.value
    el?.focus()
  }
}

function handleInlinePaste(event: ClipboardEvent) {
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
    void uploadInlineFiles(files)
  }
}

function handleInlineFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) {
    void uploadInlineFiles(files)
  } else {
    suppressInlineBlur.value = false
  }
}

function removeInlineImage(idx: number) {
  editingImages.value = editingImages.value.filter((_, i) => i !== idx)
}

function onInlineEnter(
  event: KeyboardEvent,
  item: WorkItemDTO,
  field: 'moduleName' | 'description' | 'remark'
) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  commitTextEdit(item, field)
}

async function commitTextEdit(item: WorkItemDTO, field: 'moduleName' | 'description' | 'remark') {
  if (!isEditing(item.id, field)) return
  const nextVal =
    field === 'description' || field === 'remark'
      ? composeTextWithImages(editingValue.value, editingImages.value)
      : editingValue.value.trim()
  const prevVal = ((item[field] ?? '') as string).trim()
  cancelEdit()

  if (field === 'description' && !nextVal) {
    ElMessage.warning('详细描述不能为空')
    return
  }
  if (nextVal === prevVal) return

  await patchField(item, { [field]: field === 'remark' ? nextVal || null : nextVal })
  if (field === 'moduleName' && nextVal) {
    workspace.registerModuleSuggestion(item.projectId, nextVal)
  }
}

function buildOptimisticItem(item: WorkItemDTO, patch: Partial<CreateWorkItemPayload>): WorkItemDTO {
  const next: WorkItemDTO = { ...item }
  if (patch.type !== undefined) next.type = patch.type
  if (patch.priority !== undefined) next.priority = patch.priority
  if (patch.status !== undefined) next.status = patch.status
  if (patch.moduleName !== undefined) next.moduleName = patch.moduleName
  if (patch.description !== undefined) next.description = patch.description
  if (patch.remark !== undefined) next.remark = patch.remark ?? null
  if (patch.projectId !== undefined) {
    next.projectId = patch.projectId
    const p = workspace.projects.find((x) => x.id === patch.projectId)
    if (p) next.project = { id: p.id, name: p.name, color: p.color, category: p.category }
  }
  if (patch.ownerId !== undefined) {
    next.ownerId = patch.ownerId
    const u = patch.ownerId ? workspace.users.find((x) => x.id === patch.ownerId) : null
    next.owner = u ? { id: u.id, realName: u.realName, username: u.username } : null
  }
  if (patch.sprintId !== undefined) {
    next.sprintId = patch.sprintId
    const s = patch.sprintId ? workspace.sprints.find((x) => x.id === patch.sprintId) : null
    next.sprint = s ? { id: s.id, name: s.name, status: s.status } : null
  }
  return next
}

async function patchField(item: WorkItemDTO, patch: Partial<CreateWorkItemPayload>) {
  // 对同迭代内原地字段变更启用乐观更新（0ms 响应），跨迭代排期仍等待服务端确认后再移出视图
  const isSameSprintPatch = patch.sprintId === undefined
  if (isSameSprintPatch) {
    emit('item-updated', buildOptimisticItem(item, patch))
  }
  try {
    const updated = await workItemApi.update(item.id, patch)
    emit('item-updated', updated)
  } catch {
    if (isSameSprintPatch) {
      emit('item-updated', item)
    }
    emit('refresh')
  }
}

// Inline quick-add draft row
const savingDraft = ref(false)
const draftRowRef = ref<InstanceType<typeof WorkItemDraftRow> | null>(null)

const draft = reactive<DraftModel>({
  projectId: 0,
  moduleName: '',
  type: 'REQ',
  description: '',
  priority: 'P1',
  ownerId: null,
  sprintId: null,
  status: 'NOT_STARTED',
  remark: ''
})

async function openDraftRow(
  targetKey: string,
  preset?: { projectId?: number; moduleName?: string }
) {
  if (props.readonly) return
  closePicker()
  if (preset?.projectId) {
    ensureGroupsExpandedFor(preset.projectId, preset.moduleName)
  }

  activeDraftTarget.value = targetKey
  draft.projectId = preset?.projectId || draft.projectId || workspace.projects[0]?.id || 0
  draft.moduleName = preset?.moduleName === '未分模块' ? '' : preset?.moduleName || ''
  draft.type = 'REQ'
  draft.description = ''
  draft.priority = 'P1'
  draft.ownerId = canManageAll.value ? null : (auth.user?.id ?? null)
  draft.sprintId = props.defaultSprintId ?? null
  draft.status = props.defaultSprintId ? 'NOT_STARTED' : 'UNSCHEDULED'
  draft.remark = ''

  if (targetKey === 'top' && gridScrollRef.value) {
    gridScrollRef.value.scrollTo({ top: 0, behavior: 'smooth' })
  }

  await nextTick()
  const comp = Array.isArray(draftRowRef.value) ? draftRowRef.value[0] : draftRowRef.value
  comp?.focusAndScroll()
}

function closeDraftRow() {
  activeDraftTarget.value = null
}

async function submitDraftRow(keepOpen: boolean) {
  if (savingDraft.value) return
  if (!draft.projectId) {
    ElMessage.warning('请先选择项目')
    return
  }
  if (!draft.description.trim()) {
    ElMessage.warning('请输入需求详细描述')
    return
  }

  savingDraft.value = true
  try {
    const created = await workItemApi.create({
      projectId: draft.projectId,
      moduleName: draft.moduleName.trim(),
      type: draft.type,
      description: draft.description.trim(),
      priority: draft.priority,
      ownerId: draft.ownerId,
      sprintId: draft.sprintId,
      status: draft.status,
      remark: draft.remark.trim() || null
    })

    if (created.moduleName) {
      workspace.registerModuleSuggestion(created.projectId, created.moduleName)
    }

    ensureGroupsExpandedFor(created.projectId, created.moduleName)
    emit('item-created', created)

    if (keepOpen) {
      draft.description = ''
      draft.remark = ''
      ElMessage.success({ message: `已保存 ${created.code}，可继续录入下一条`, duration: 1800 })
      flashRow(created.id, false)
      await nextTick()
      const comp = Array.isArray(draftRowRef.value) ? draftRowRef.value[0] : draftRowRef.value
      comp?.focusAndScroll()
    } else {
      closeDraftRow()
      ElMessage.success({ message: `已新增 ${created.code}`, duration: 2000 })
      await nextTick()
      flashRow(created.id, true)
    }
  } finally {
    savingDraft.value = false
  }
}

// Single delete
async function handleDeleteRow(item: WorkItemDTO) {
  await ElMessageBox.confirm(`确定删除「${item.code}」这条记录吗？`, '删除确认', {
    type: 'warning',
    confirmButtonText: '删除',
    cancelButtonText: '取消'
  })
  await workItemApi.remove(item.id)
  ElMessage.success('已删除')
  emit('item-deleted', [item.id])
}

// Batch operations
const batchLoading = ref(false)

async function applyBatchUpdate(
  patch: Partial<{
    status: WorkItemStatus
    ownerId: number | null
    priority: WorkItemPriority
    sprintId: number | null
  }>,
  successText: string
) {
  if (!selectedIds.value.length) return
  batchLoading.value = true
  try {
    await workItemApi.batchUpdate(selectedIds.value, patch)
    ElMessage.success(`${successText}（共 ${selectedIds.value.length} 条）`)
    selectedIds.value = []
    emit('refresh')
  } finally {
    batchLoading.value = false
  }
}

async function handleBatchDelete() {
  if (!selectedIds.value.length) return
  await ElMessageBox.confirm(
    `确定批量删除已勾选的 ${selectedIds.value.length} 条记录吗？此操作不可恢复。`,
    '批量删除确认',
    { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }
  )
  batchLoading.value = true
  try {
    const ids = [...selectedIds.value]
    await workItemApi.batchDelete(ids)
    ElMessage.success(`已删除 ${ids.length} 条记录`)
    selectedIds.value = []
    emit('item-deleted', ids)
  } finally {
    batchLoading.value = false
  }
}

const colSpanCount = computed(() => (props.showSprintColumn ? 12 : 11))

function moduleSuggestionsFor(projectId: number) {
  return workspace.modulesByProject[projectId] || []
}

defineExpose({
  openTopDraft: () => openDraftRow('top'),
  openBottomDraft: () => openDraftRow('bottom')
})
</script>

<template>
  <div class="grid-container" :class="'density-' + density">
    <div v-if="loading && items.length === 0" class="p-6">
      <el-skeleton :rows="8" animated />
    </div>

    <div v-else ref="gridScrollRef" class="grid-scroll" @scroll="closePicker">
      <table
        class="pm-grid-table"
        :style="{ minWidth: showSprintColumn ? '1428px' : '1286px' }"
      >
        <colgroup>
          <col style="width: 36px" />
          <col style="width: 118px" />
          <col style="width: 122px" />
          <col style="width: 166px" />
          <col style="width: 72px" />
          <col style="width: 280px" />
          <col style="width: 68px" />
          <col style="width: 100px" />
          <col v-if="showSprintColumn" style="width: 142px" />
          <col style="width: 108px" />
          <col style="width: 150px" />
          <col style="width: 66px" />
        </colgroup>

        <thead>
          <tr>
            <th class="text-center">
              <input
                type="checkbox"
                class="pm-checkbox"
                :checked="allSelected"
                :indeterminate="isIndeterminate"
                :disabled="readonly || editableItems.length === 0"
                :title="editableItems.length === 0 ? '当前列表暂无可编辑的需求' : '全选我可编辑的需求'"
                @change="toggleSelectAll"
              />
            </th>
            <th>
              <div class="th-project-head">
                <span>项目</span>
                <button
                  v-if="groupMode !== 'none' && allProjectGroupKeys.length > 0"
                  type="button"
                  class="th-collapse-all-btn"
                  :title="allGroupsCollapsed ? '展开全部项目分组' : '折叠全部项目分组'"
                  @click="toggleAllGroups"
                >
                  {{ allGroupsCollapsed ? '展开' : '折叠' }}
                </button>
              </div>
            </th>
            <th>功能模块</th>
            <th>编号 ID</th>
            <th>类型</th>
            <th>详细描述（双击原地编辑）</th>
            <th>优先级</th>
            <th>负责人</th>
            <th v-if="showSprintColumn">所属迭代</th>
            <th>完成状态</th>
            <th>备注</th>
            <th class="text-center">操作</th>
          </tr>
        </thead>

        <tbody>
          <!-- Empty state -->
          <tr v-if="items.length === 0 && !activeDraftTarget">
            <td :colspan="colSpanCount" class="empty-cell">
              <div class="empty-box">
                <p class="empty-title">当前视图还没有需求记录</p>
                <p class="empty-desc">可直接像在线表格一样新增一行，或粘贴多行文本批量录入</p>
                <div v-if="!readonly" class="flex items-center justify-center gap-3 mt-3">
                  <el-button type="primary" :icon="Plus" @click="openDraftRow('top')">
                    新增一行
                  </el-button>
                  <el-button :icon="DocumentCopy" @click="emit('open-paste')">
                    粘贴批量建行
                  </el-button>
                </div>
              </div>
            </td>
          </tr>

          <!-- Unified high-speed row renderer -->
          <template v-for="row in displayRows" :key="row.key">
            <!-- Project group header -->
            <tr v-if="row.kind === 'project-header'" class="pm-group-header">
              <td :colspan="colSpanCount">
                <div class="group-bar">
                  <button type="button" class="group-toggle" @click="toggleGroup(row.key)">
                    <el-icon :size="13">
                      <ArrowRight v-if="collapsedGroups.has(row.key)" />
                      <ArrowDown v-else />
                    </el-icon>
                    <span class="group-dot" :style="{ background: row.color }" />
                    <span>{{ row.projectName }}</span>
                    <span class="group-count">{{ row.done }}/{{ row.total }}</span>
                  </button>
                  <button
                    v-if="!readonly"
                    type="button"
                    class="group-add-btn"
                    @click="openDraftRow(row.key, { projectId: row.projectId })"
                  >
                    <el-icon :size="12"><Plus /></el-icon>
                    <span>在此项目新增</span>
                  </button>
                </div>
              </td>
            </tr>

            <!-- Module sub-group header -->
            <tr v-else-if="row.kind === 'module-header'" class="pm-subgroup-header">
              <td :colspan="colSpanCount">
                <div class="subgroup-bar">
                  <button type="button" class="group-toggle text-xs" @click="toggleGroup(row.key)">
                    <el-icon :size="12">
                      <ArrowRight v-if="collapsedGroups.has(row.key)" />
                      <ArrowDown v-else />
                    </el-icon>
                    <span>{{ row.moduleName }}</span>
                    <span class="group-count">{{ row.count }}</span>
                  </button>
                  <button
                    v-if="!readonly"
                    type="button"
                    class="group-add-btn"
                    @click="
                      openDraftRow(row.key, {
                        projectId: row.projectId,
                        moduleName: row.moduleName
                      })
                    "
                  >
                    <el-icon :size="11"><Plus /></el-icon>
                    <span>加一行</span>
                  </button>
                </div>
              </td>
            </tr>

            <!-- Inline Draft Row -->
            <WorkItemDraftRow
              v-else-if="row.kind === 'draft'"
              ref="draftRowRef"
              :draft="draft"
              :show-sprint-column="showSprintColumn"
              :saving="savingDraft"
              :col-span="colSpanCount"
              @submit="submitDraftRow"
              @cancel="closeDraftRow"
            />

            <!-- Data Row (zero per-row el-dropdowns!) -->
            <tr
              v-else
              :data-item-id="row.item.id"
              class="pm-grid-row"
              :class="{
                'is-selected': selectedSet.has(row.item.id),
                'is-just-created': highlightedRowId === row.item.id,
                'is-readonly-row': !canEditItem(row.item)
              }"
            >
              <td class="pm-grid-cell text-center">
                <input
                  type="checkbox"
                  class="pm-checkbox"
                  :checked="selectedSet.has(row.item.id)"
                  :disabled="!canEditItem(row.item)"
                  :title="
                    !canEditItem(row.item)
                      ? '仅可勾选自己负责或创建的需求进行批量操作'
                      : '勾选（支持按住 Shift 连续区间多选）'
                  "
                  @click.stop="toggleSelectRow(row.item, $event)"
                />
              </td>

              <!-- Project -->
              <td class="pm-grid-cell">
                <button
                  type="button"
                  class="cell-trigger project-tag"
                  :class="{ 'is-clickable': canEditItem(row.item) }"
                  @click="openPicker($event, row.item, 'project')"
                >
                  <span
                    class="pm-pill-dot"
                    :style="{ background: row.item.project?.color || '#2563eb' }"
                  />
                  <span class="truncate">{{ row.item.project?.name }}</span>
                </button>
              </td>

              <!-- Module -->
              <td
                class="pm-grid-cell"
                :class="{
                  'cell-editable': canEditItem(row.item),
                  'is-active': isEditing(row.item.id, 'moduleName')
                }"
                @click="startEdit(row.item, 'moduleName')"
              >
                <template v-if="isEditing(row.item.id, 'moduleName')">
                  <input
                    ref="editInputRef"
                    v-model="editingValue"
                    :list="`mod-list-${row.item.projectId}`"
                    class="inline-input"
                    placeholder="输入模块名"
                    @blur="commitTextEdit(row.item, 'moduleName')"
                    @keydown.enter="onInlineEnter($event, row.item, 'moduleName')"
                    @keydown.esc.prevent="cancelEdit"
                  />
                  <datalist :id="`mod-list-${row.item.projectId}`">
                    <option
                      v-for="m in moduleSuggestionsFor(row.item.projectId)"
                      :key="m"
                      :value="m"
                    />
                  </datalist>
                </template>
                <span v-else class="cell-text" :class="{ 'text-slate-300': !row.item.moduleName }">
                  {{ row.item.moduleName || '—' }}
                </span>
              </td>

              <!-- Code + Carry-over badge -->
              <td class="pm-grid-cell">
                <div class="code-cell">
                  <button
                    type="button"
                    class="code-link font-mono-code"
                    title="查看详情与变更记录"
                    @click="emit('open-detail', row.item)"
                  >
                    {{ row.item.code }}
                  </button>
                  <CarryOverBadge
                    v-if="row.item.carryOverCount > 0"
                    :count="row.item.carryOverCount"
                    clickable
                    @click="emit('open-detail', row.item)"
                  />
                  <button
                    v-if="row.item.feedbackRefs && row.item.feedbackRefs.length > 0"
                    type="button"
                    class="fb-origin-badge font-mono-code"
                    :title="
                      row.item.feedbackRefs
                        .map((f) => `${f.boardName} ${f.displayCode}（${f.reporterName || '客户'}）`)
                        .join('、')
                    "
                    @click="emit('open-detail', row.item)"
                  >
                    客·{{ row.item.feedbackRefs[0].displayCode }}{{ row.item.feedbackRefs.length > 1 ? `+${row.item.feedbackRefs.length - 1}` : '' }}
                  </button>
                </div>
              </td>

              <!-- Type -->
              <td class="pm-grid-cell">
                <button
                  type="button"
                  class="pm-pill"
                  :class="{ 'is-clickable': canEditItem(row.item) }"
                  :style="{
                    color: getTypeMeta(row.item.type).color,
                    backgroundColor: getTypeMeta(row.item.type).bgColor,
                    borderColor: getTypeMeta(row.item.type).borderColor
                  }"
                  @click="openPicker($event, row.item, 'type')"
                >
                  {{ getTypeMeta(row.item.type).label }}
                </button>
              </td>

              <!-- Description -->
              <td
                class="pm-grid-cell"
                :class="{
                  'cell-editable': canEditItem(row.item),
                  'is-active': isEditing(row.item.id, 'description')
                }"
                @dblclick="startEdit(row.item, 'description')"
              >
                <div
                  v-if="isEditing(row.item.id, 'description')"
                  class="inline-rich-editor"
                  @click.stop
                  @dblclick.stop
                >
                  <textarea
                    ref="editInputRef"
                    v-model="editingValue"
                    rows="3"
                    class="inline-textarea"
                    placeholder="输入需求描述，支持 ⌘/Ctrl+V 粘贴截图..."
                    @blur="handleInlineBlur(row.item, 'description')"
                    @paste="handleInlinePaste"
                    @keydown.meta.enter.prevent="commitTextEdit(row.item, 'description')"
                    @keydown.ctrl.enter.prevent="commitTextEdit(row.item, 'description')"
                    @keydown.esc.prevent="cancelEdit"
                  />
                  <div class="inline-rich-bar" @mousedown.prevent>
                    <div class="inline-thumbs">
                      <div
                        v-for="(img, idx) in editingImages"
                        :key="`${img.url}-${idx}`"
                        class="inline-thumb"
                      >
                        <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                        <button
                          type="button"
                          class="inline-thumb-del"
                          title="移除截图"
                          @click="removeInlineImage(idx)"
                        >
                          <el-icon :size="9"><Close /></el-icon>
                        </button>
                      </div>
                    </div>
                    <div class="inline-rich-actions">
                      <button
                        type="button"
                        class="inline-upload-btn"
                        :disabled="inlineUploading"
                        @click="triggerInlineImageUpload"
                      >
                        <el-icon v-if="inlineUploading" :size="12" class="is-loading"><Loading /></el-icon>
                        <el-icon v-else :size="12"><Picture /></el-icon>
                        <span>{{ inlineUploading ? '上传中...' : '上传截图' }}</span>
                      </button>
                      <button type="button" class="inline-cancel-btn" @click="cancelEdit">取消</button>
                      <button
                        type="button"
                        class="inline-save-btn"
                        :disabled="inlineUploading"
                        title="⌘/Ctrl + Enter 保存"
                        @click="commitTextEdit(row.item, 'description')"
                      >
                        保存 ⌘↵
                      </button>
                    </div>
                  </div>
                </div>
                <div v-else class="desc-text">
                  <RichCellContent :content="row.item.description" :max-thumbs="4" />
                </div>
              </td>

              <!-- Priority -->
              <td class="pm-grid-cell">
                <button
                  type="button"
                  class="pm-pill font-mono-code"
                  :class="{ 'is-clickable': canEditItem(row.item) }"
                  :style="{
                    color: getPriorityMeta(row.item.priority).color,
                    backgroundColor: getPriorityMeta(row.item.priority).bgColor,
                    borderColor: getPriorityMeta(row.item.priority).borderColor
                  }"
                  @click="openPicker($event, row.item, 'priority')"
                >
                  {{ row.item.priority }}
                </button>
              </td>

              <!-- Owner -->
              <td class="pm-grid-cell">
                <button
                  type="button"
                  class="cell-trigger owner-pill"
                  :class="{ 'is-clickable': canEditOwner(row.item), 'is-empty': !row.item.owner }"
                  :title="
                    canEditItem(row.item) && !canEditOwner(row.item)
                      ? '管理员指派的需求不可修改负责人，如需转派请联系管理员'
                      : undefined
                  "
                  @click="openPicker($event, row.item, 'owner')"
                >
                  <span v-if="row.item.owner" class="owner-dot">{{
                    row.item.owner.realName.slice(0, 1)
                  }}</span>
                  <span class="truncate">{{ row.item.owner?.realName || '未分配' }}</span>
                </button>
              </td>

              <!-- Sprint -->
              <td v-if="showSprintColumn" class="pm-grid-cell">
                <button
                  type="button"
                  class="cell-trigger sprint-pill"
                  :class="{ 'is-clickable': canEditItem(row.item), 'is-empty': !row.item.sprint }"
                  @click="openPicker($event, row.item, 'sprint')"
                >
                  {{ row.item.sprint?.name || '未排期' }}
                </button>
              </td>

              <!-- Status -->
              <td class="pm-grid-cell">
                <button
                  type="button"
                  class="pm-pill"
                  :class="{ 'is-clickable': canEditItem(row.item) }"
                  :style="{
                    color: getStatusMeta(row.item.status).color,
                    backgroundColor: getStatusMeta(row.item.status).bgColor,
                    borderColor: getStatusMeta(row.item.status).borderColor
                  }"
                  @click="openPicker($event, row.item, 'status')"
                >
                  <span
                    class="pm-pill-dot"
                    :style="{ background: getStatusMeta(row.item.status).dotColor }"
                  />
                  {{ getStatusMeta(row.item.status).label }}
                </button>
              </td>

              <!-- Remark -->
              <td
                class="pm-grid-cell"
                :class="{
                  'cell-editable': canEditItem(row.item),
                  'is-active': isEditing(row.item.id, 'remark')
                }"
                @click="startEdit(row.item, 'remark')"
              >
                <div v-if="isEditing(row.item.id, 'remark')" class="inline-rich-editor" @click.stop>
                  <input
                    ref="editInputRef"
                    v-model="editingValue"
                    class="inline-input"
                    placeholder="补充备注 / 粘贴截图..."
                    @blur="handleInlineBlur(row.item, 'remark')"
                    @paste="handleInlinePaste"
                    @keydown.enter="onInlineEnter($event, row.item, 'remark')"
                    @keydown.esc.prevent="cancelEdit"
                  />
                  <div class="inline-rich-bar" @mousedown.prevent>
                    <div class="inline-thumbs">
                      <div
                        v-for="(img, idx) in editingImages"
                        :key="`${img.url}-${idx}`"
                        class="inline-thumb"
                      >
                        <img :src="img.url" :alt="img.alt" class="inline-thumb-img" />
                        <button
                          type="button"
                          class="inline-thumb-del"
                          title="移除截图"
                          @click="removeInlineImage(idx)"
                        >
                          <el-icon :size="9"><Close /></el-icon>
                        </button>
                      </div>
                    </div>
                    <div class="inline-rich-actions">
                      <button
                        type="button"
                        class="inline-upload-btn"
                        :disabled="inlineUploading"
                        @click="triggerInlineImageUpload"
                      >
                        <el-icon v-if="inlineUploading" :size="12" class="is-loading"><Loading /></el-icon>
                        <el-icon v-else :size="12"><Picture /></el-icon>
                        <span>{{ inlineUploading ? '上传中' : '截图' }}</span>
                      </button>
                      <button type="button" class="inline-cancel-btn" @click="cancelEdit">取消</button>
                      <button
                        type="button"
                        class="inline-save-btn"
                        :disabled="inlineUploading"
                        @click="commitTextEdit(row.item, 'remark')"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
                <div v-else class="remark-text">
                  <RichCellContent :content="row.item.remark" compact :max-thumbs="2" />
                </div>
              </td>

              <!-- Actions -->
              <td class="pm-grid-cell text-center">
                <div class="row-actions">
                  <button
                    type="button"
                    class="icon-action"
                    title="详情与变更记录"
                    @click="emit('open-detail', row.item)"
                  >
                    <el-icon :size="14"><Document /></el-icon>
                  </button>
                  <button
                    v-if="!readonly && canDeleteItem(row.item)"
                    type="button"
                    class="icon-action is-danger"
                    title="删除"
                    @click="handleDeleteRow(row.item)"
                  >
                    <el-icon :size="14"><Delete /></el-icon>
                  </button>
                </div>
              </td>
            </tr>
          </template>

          <!-- Always-accessible bottom quick-add row -->
          <tr v-if="!readonly && items.length > 0 && activeDraftTarget !== 'bottom'" class="quick-add-footer">
            <td :colspan="colSpanCount">
              <div class="group-bar py-1">
                <button type="button" class="quick-add-trigger" @click="openDraftRow('bottom')">
                  <el-icon :size="14"><Plus /></el-icon>
                  <span>新增一行</span>
                </button>
                <button type="button" class="quick-paste-trigger" @click="emit('open-paste')">
                  <el-icon :size="14"><DocumentCopy /></el-icon>
                  <span>从表格/文本粘贴多行</span>
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Shared hidden file input for inline screenshot upload -->
    <input
      ref="inlineFileInputRef"
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
      multiple
      class="hidden"
      @change="handleInlineFileChange"
    />

    <!-- Single Shared Floating Cell Picker (keyboard ↑/↓/↵ + Esc) -->
    <Teleport to="body">
      <Transition name="pm-picker-pop">
        <div
          v-if="pickerState.open"
          ref="pickerElRef"
          class="pm-float-picker"
          :style="{ top: `${pickerState.top}px`, left: `${pickerState.left}px` }"
          @mousedown.stop
        >
          <div v-if="showPickerSearch" class="picker-search-wrap">
            <input
              ref="pickerSearchRef"
              v-model="pickerState.search"
              class="picker-search-input"
              placeholder="输入筛选 · ↑↓ 选择 · ↵ 确认"
            />
          </div>
          <div class="picker-list">
            <button
              v-for="(opt, idx) in pickerOptions"
              :key="String(opt.value)"
              type="button"
              class="picker-opt"
              :class="{ 'is-active': opt.active, 'is-highlighted': pickerHighlightIdx === idx }"
              @mouseenter="pickerHighlightIdx = idx"
              @click="selectPickerOption(opt)"
            >
              <span v-if="opt.dotColor" class="pm-pill-dot" :style="{ background: opt.dotColor }" />
              <span class="truncate">{{ opt.label }}</span>
            </button>
            <div v-if="pickerOptions.length === 0" class="picker-empty">无匹配项</div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Floating Batch Action Bar -->
    <transition name="batch-bar">
      <div v-if="selectedIds.length > 0 && !readonly" class="batch-bar">
        <span class="batch-count">已勾选 <strong>{{ selectedIds.length }}</strong> 条</span>

        <el-dropdown @command="(st: WorkItemStatus) => applyBatchUpdate({ status: st }, '已批量更新状态')">
          <el-button size="small" :loading="batchLoading">批量改状态</el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="st in WORK_ITEM_STATUS_LIST" :key="st.value" :command="st.value">
                <span class="pm-pill-dot mr-2" :style="{ background: st.dotColor }" />
                {{ st.label }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-dropdown
          v-if="canManageAll"
          @command="(uid: number | null) => applyBatchUpdate({ ownerId: uid }, '已批量分配负责人')"
        >
          <el-button size="small" :loading="batchLoading">批量派人</el-button>
          <template #dropdown>
            <el-dropdown-menu class="max-h-72 overflow-y-auto">
              <el-dropdown-item :command="null">设为未分配</el-dropdown-item>
              <el-dropdown-item v-for="u in workspace.users" :key="u.id" :command="u.id">
                {{ u.realName }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-dropdown @command="(p: WorkItemPriority) => applyBatchUpdate({ priority: p }, '已批量修改优先级')">
          <el-button size="small" :loading="batchLoading">改优先级</el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :command="p.value">
                {{ p.label }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-dropdown @command="(sid: number | null) => applyBatchUpdate({ sprintId: sid }, '已批量更新排期')">
          <el-button size="small" type="primary" plain :loading="batchLoading">排入迭代</el-button>
          <template #dropdown>
            <el-dropdown-menu class="max-h-72 overflow-y-auto">
              <el-dropdown-item :command="null">退回产品待办</el-dropdown-item>
              <el-dropdown-item v-for="s in assignableSprints" :key="s.id" :command="s.id">
                {{ s.name }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-button
          size="small"
          type="danger"
          plain
          :loading="batchLoading"
          :disabled="!canBatchDelete"
          :title="
            canBatchDelete ? '批量删除已选需求' : '包含非本人创建的需求，普通成员仅可删除本人创建的需求'
          "
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>

        <button type="button" class="batch-cancel-btn" @click="selectedIds = []">
          取消选择
        </button>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.grid-container {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
}

.grid-scroll {
  flex: 1;
  overflow: auto;
}

.pm-checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--brand-primary);
  cursor: pointer;
}

.pm-checkbox:disabled {
  cursor: not-allowed;
  opacity: 0.35;
}

.pm-grid-row.is-readonly-row {
  background: oklch(0.99 0.002 250);
}

.pm-grid-row.is-readonly-row > td:first-child {
  box-shadow: inset 2px 0 0 var(--border-default);
}

.th-project-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.th-collapse-all-btn {
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-muted);
  border-radius: 4px;
  padding: 0 5px;
  height: 18px;
  font-size: 10.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.th-collapse-all-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.pm-grid-row.is-readonly-row .cell-trigger,
.pm-grid-row.is-readonly-row .pm-pill {
  cursor: default;
}

.cell-trigger {
  border: none;
  background: transparent;
  font-family: inherit;
  text-align: left;
}

/* Smooth arrival highlight for newly created rows */
.pm-grid-row.is-just-created {
  animation: pm-row-flash 2.4s var(--ease-out-expo) forwards;
}

.pm-grid-row.is-just-created td:first-child {
  box-shadow: inset 3px 0 0 #16a34a;
}

@keyframes pm-row-flash {
  0% {
    background-color: oklch(0.93 0.06 150);
  }
  65% {
    background-color: oklch(0.96 0.035 150);
  }
  100% {
    background-color: var(--surface-card);
  }
}

.project-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  padding: 2px 6px;
  border-radius: 6px;
}

.project-tag.is-clickable:hover {
  background: oklch(0.94 0.01 250);
  cursor: pointer;
}

.cell-editable {
  cursor: text;
  transition: background-color 120ms var(--ease-out-expo);
}

.cell-editable:hover:not(.is-active) {
  background: oklch(0.96 0.014 255 / 0.65);
}

.cell-text {
  display: block;
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.desc-text {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.remark-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.remark-text :deep(.rich-cell-text) {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.inline-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
  font-family: inherit;
  color: var(--text-primary);
  padding: 2px 0;
}

.inline-textarea {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
  line-height: 1.5;
  font-family: inherit;
  color: var(--text-primary);
  resize: vertical;
}

.code-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.code-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--text-secondary);
  cursor: pointer;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.code-link:hover {
  color: var(--brand-primary);
  text-decoration: underline;
}

.owner-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px 2px 4px;
  border-radius: 999px;
  background: oklch(0.96 0.008 250);
  color: var(--text-primary);
  font-size: 12px;
  max-width: 100%;
}

.owner-pill.is-empty {
  padding-left: 7px;
  color: var(--text-muted);
  background: transparent;
  border: 1px dashed var(--border-default);
}

.owner-pill.is-clickable:hover {
  background: oklch(0.925 0.015 250);
  cursor: pointer;
}

.owner-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: oklch(0.89 0.04 255);
  color: var(--brand-primary);
  font-size: 10px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.sprint-pill {
  display: inline-block;
  font-size: 12px;
  padding: 2px 7px;
  border-radius: 6px;
  background: oklch(0.955 0.02 255);
  color: oklch(0.42 0.14 258);
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sprint-pill.is-empty {
  background: transparent;
  color: var(--text-muted);
  border: 1px dashed var(--border-default);
}

.sprint-pill.is-clickable:hover {
  filter: brightness(0.95);
  cursor: pointer;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  opacity: 0.45;
  transition: opacity 120ms var(--ease-out-expo);
}

.pm-grid-row:hover .row-actions,
.pm-grid-row:focus-within .row-actions {
  opacity: 1;
}

.icon-action {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.icon-action:hover {
  background: oklch(0.92 0.015 250);
  color: var(--text-primary);
}

.icon-action.is-danger:hover {
  background: #fee2e2;
  color: #dc2626;
}

.group-bar,
.subgroup-bar {
  position: sticky;
  left: 12px;
  width: fit-content;
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.group-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  font-weight: inherit;
  font-size: inherit;
  cursor: pointer;
}

.group-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.group-count {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 999px;
  background: oklch(0.92 0.01 250);
  color: var(--text-secondary);
  font-family: var(--font-mono);
}

.group-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  padding: 2px 8px;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.group-add-btn:hover {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.quick-add-footer td {
  background: oklch(0.99 0.003 250);
  border-top: 1px solid var(--border-subtle);
}

.quick-add-trigger,
.quick-paste-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: transparent;
  font-size: 12.5px;
  font-weight: 500;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.quick-add-trigger {
  color: var(--brand-primary);
}

.quick-add-trigger:hover {
  background: var(--brand-soft);
}

.quick-paste-trigger {
  color: var(--text-secondary);
}

.quick-paste-trigger:hover {
  background: oklch(0.94 0.01 250);
  color: var(--text-primary);
}

.empty-cell {
  padding: 56px 24px;
  text-align: center;
}

.empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.empty-desc {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--text-muted);
}

/* Batch bar */
.batch-bar {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 25;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 12px;
  border: 1px solid oklch(0.32 0.025 255);
  background: oklch(0.2 0.025 255);
  color: #f8fafc;
  box-shadow: 0 12px 30px oklch(0.15 0.03 255 / 0.28);
}

.batch-bar :deep(.el-button:not(.el-button--primary):not(.el-button--danger)) {
  background: oklch(0.28 0.022 255);
  border-color: oklch(0.38 0.025 255);
  color: #f1f5f9;
}

.batch-bar :deep(.el-button:not(.el-button--primary):not(.el-button--danger):hover:not(:disabled)) {
  background: oklch(0.34 0.025 255);
  border-color: oklch(0.46 0.03 255);
  color: #ffffff;
}

.batch-bar :deep(.el-button--primary.is-plain) {
  background: oklch(0.32 0.08 258);
  border-color: oklch(0.48 0.14 258);
  color: #dbeafe;
}

.batch-bar :deep(.el-button--primary.is-plain:hover:not(:disabled)) {
  background: oklch(0.44 0.17 258);
  border-color: oklch(0.56 0.19 258);
  color: #ffffff;
}

.batch-bar :deep(.el-button--danger.is-plain) {
  background: oklch(0.3 0.09 22);
  border-color: oklch(0.46 0.14 22);
  color: #fecaca;
}

.batch-bar :deep(.el-button--danger.is-plain:hover:not(:disabled)) {
  background: oklch(0.48 0.18 22);
  border-color: oklch(0.55 0.2 22);
  color: #ffffff;
}

.batch-bar :deep(.el-button.is-disabled) {
  opacity: 0.45;
}

.batch-cancel-btn {
  border: none;
  background: transparent;
  padding: 4px 8px;
  border-radius: 6px;
  color: oklch(0.84 0.015 250);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.batch-cancel-btn:hover {
  background: oklch(0.3 0.025 255);
  color: #ffffff;
}

.batch-count {
  font-size: 13px;
  margin-right: 4px;
  color: #f8fafc;
}

.batch-bar-enter-active,
.batch-bar-leave-active {
  transition: all 180ms var(--ease-out-expo);
}
.batch-bar-enter-from,
.batch-bar-leave-to {
  opacity: 0;
  transform: translate(-50%, 12px);
}

.inline-rich-editor {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.inline-rich-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.inline-thumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.inline-thumb {
  position: relative;
  width: 28px;
  height: 28px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
}

.inline-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.inline-thumb-del {
  position: absolute;
  top: 0;
  right: 0;
  width: 13px;
  height: 13px;
  border: none;
  border-radius: 0 0 0 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.inline-thumb-del:hover {
  background: #dc2626;
}

.inline-rich-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
}

.inline-cancel-btn,
.inline-save-btn {
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.inline-cancel-btn {
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
}

.inline-cancel-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.inline-save-btn {
  border: 1px solid var(--brand-primary);
  background: var(--brand-primary);
  color: #ffffff;
  font-weight: 600;
}

.inline-save-btn:hover:not(:disabled) {
  background: var(--brand-hover);
}

.inline-save-btn:disabled {
  opacity: 0.55;
  cursor: wait;
}

.inline-upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px dashed var(--border-strong);
  background: #f8fafc;
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}

.inline-upload-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.hidden {
  display: none;
}
</style>

<style>
.pm-float-picker {
  position: fixed;
  z-index: 3000;
  min-width: 152px;
  max-width: 240px;
  background: #ffffff;
  border: 1px solid oklch(0.88 0.012 250);
  border-radius: 10px;
  box-shadow:
    0 12px 28px oklch(0.2 0.03 255 / 0.14),
    0 2px 6px oklch(0.2 0.03 255 / 0.06);
  overflow: hidden;
  font-family: var(--font-sans);
}

.picker-search-wrap {
  padding: 6px;
  border-bottom: 1px solid oklch(0.93 0.008 250);
}

.picker-search-input {
  width: 100%;
  height: 28px;
  padding: 2px 8px;
  border: 1px solid oklch(0.88 0.012 250);
  border-radius: 6px;
  font-size: 12px;
  font-family: inherit;
  outline: none;
}

.picker-search-input:focus {
  border-color: var(--brand-primary);
}

.picker-list {
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
}

.picker-opt {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.picker-opt:hover,
.picker-opt.is-highlighted {
  background: oklch(0.955 0.015 255);
}

.picker-opt.is-active {
  background: oklch(0.94 0.03 255);
  color: var(--brand-primary);
  font-weight: 600;
}

.picker-opt.is-active.is-highlighted {
  background: oklch(0.92 0.045 255);
}

.pm-picker-pop-enter-active,
.pm-picker-pop-leave-active {
  transition:
    opacity 130ms var(--ease-out-expo),
    transform 140ms var(--ease-out-expo);
  transform-origin: top left;
}

.pm-picker-pop-enter-from,
.pm-picker-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.97);
}

.picker-empty {
  padding: 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

/* 紧凑密度：用于双周迭代等高频录入场景，一屏多留 6–8 行 */
.grid-container.density-compact .pm-grid-cell {
  padding: 3px 10px;
}

.grid-container.density-compact .pm-grid-table thead th {
  padding: 6px 10px;
  font-size: 11px;
}

.grid-container.density-compact .desc-text .rich-cell-text {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.35;
}

.grid-container.density-compact .remark-text .rich-cell-text {
  -webkit-line-clamp: 1;
}

.grid-container.density-compact .pm-pill {
  padding: 0 6px;
  font-size: 10.5px;
  line-height: 15px;
}

.grid-container.density-compact .project-tag {
  font-size: 12px;
  padding: 1px 4px;
}

.grid-container.density-compact .pm-group-header td {
  padding: 5px 12px;
}

.grid-container.density-compact .pm-subgroup-header td {
  padding: 3px 12px 3px 28px;
}

.grid-container.density-compact .quick-add-footer {
  padding: 5px 0;
}

.fb-origin-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid #bfdbfe;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 10px;
  line-height: 15px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.fb-origin-badge:hover {
  background: #dbeafe;
}
</style>
