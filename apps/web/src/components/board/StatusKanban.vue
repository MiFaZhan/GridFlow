<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Paperclip, Picture } from '@element-plus/icons-vue'
import {
  canEditWorkItem,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  KANBAN_STATUS_ORDER,
  parseRichContent,
  type WorkItemDTO,
  type WorkItemStatus
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'

const props = withDefaults(
  defineProps<{
    items: WorkItemDTO[]
    loading?: boolean
    readonly?: boolean
  }>(),
  { loading: false, readonly: false }
)

const auth = useAuthStore()

function canDragItem(item: WorkItemDTO) {
  return !props.readonly && canEditWorkItem(item, auth.user)
}

const emit = defineEmits<{
  (e: 'item-updated', item: WorkItemDTO): void
  (e: 'open-detail', item: WorkItemDTO): void
}>()

const draggingItem = ref<WorkItemDTO | null>(null)
const dragOverStatus = ref<WorkItemStatus | null>(null)
const optimisticStatus = ref<Record<number, WorkItemStatus>>({})

function effectiveStatus(item: WorkItemDTO): WorkItemStatus {
  return optimisticStatus.value[item.id] ?? item.status
}

const columns = computed(() =>
  KANBAN_STATUS_ORDER.map((status) => ({
    status,
    meta: getStatusMeta(status),
    items: props.items.filter((i) => effectiveStatus(i) === status)
  }))
)

function onDragStart(item: WorkItemDTO, event: DragEvent) {
  if (!canDragItem(item)) {
    event.preventDefault()
    return
  }
  draggingItem.value = item
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(item.id))
  }
}

function onDragEnd() {
  draggingItem.value = null
  dragOverStatus.value = null
}

function onDragLeave(colStatus: WorkItemStatus, event: DragEvent) {
  const container = event.currentTarget as HTMLElement | null
  const nextTarget = event.relatedTarget as Node | null
  if (container && nextTarget && container.contains(nextTarget)) return
  if (dragOverStatus.value === colStatus) {
    dragOverStatus.value = null
  }
}

async function onDrop(targetStatus: WorkItemStatus) {
  const item = draggingItem.value
  dragOverStatus.value = null
  draggingItem.value = null
  if (!item || !canDragItem(item) || effectiveStatus(item) === targetStatus) return

  // 乐观更新：松手立即迁入目标列，避免网络往返期间弹回原列再瞬移
  optimisticStatus.value = { ...optimisticStatus.value, [item.id]: targetStatus }
  try {
    const updated = await workItemApi.update(item.id, { status: targetStatus })
    const next = { ...optimisticStatus.value }
    delete next[item.id]
    optimisticStatus.value = next
    emit('item-updated', updated)
    ElMessage.success(`已移至「${getStatusMeta(targetStatus).label}」`)
  } catch {
    const next = { ...optimisticStatus.value }
    delete next[item.id]
    optimisticStatus.value = next
    // error toast handled by interceptor
  }
}
function getCardMediaSummary(item: WorkItemDTO) {
  const desc = parseRichContent(item.description)
  const remark = parseRichContent(item.remark)
  return {
    title:
      desc.text ||
      (desc.attachments.length > 0
        ? `[附件：${desc.attachments[0].name}]`
        : desc.images.length > 0
          ? '[图片需求]'
          : ''),
    imageCount: desc.images.length + remark.images.length,
    attachmentCount: desc.attachments.length + remark.attachments.length
  }
}
</script>

<template>
  <div class="kanban-wrap">
    <div v-if="loading && items.length === 0" class="p-6">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else class="kanban-track">
      <section
        v-for="col in columns"
        :key="col.status"
        class="kanban-col"
        :class="{ 'is-drag-over': dragOverStatus === col.status }"
        @dragover.prevent="dragOverStatus = col.status"
        @dragleave="onDragLeave(col.status, $event)"
        @drop.prevent="onDrop(col.status)"
      >
        <header class="kanban-col-head">
          <div class="flex items-center gap-2">
            <span class="pm-pill-dot" :style="{ background: col.meta.dotColor }" />
            <span class="font-semibold text-sm text-slate-800">{{ col.meta.label }}</span>
          </div>
          <span class="kanban-col-count font-mono-code">{{ col.items.length }}</span>
        </header>

        <div class="kanban-col-body">
          <article
            v-for="item in col.items"
            :key="item.id"
            class="kanban-card"
            :class="{
              'is-readonly': !canDragItem(item),
              'is-dragging': draggingItem?.id === item.id,
              'is-pending': Boolean(optimisticStatus[item.id])
            }"
            :draggable="canDragItem(item)"
            :title="!canDragItem(item) ? '仅可拖拽修改自己负责的需求' : undefined"
            @dragstart="onDragStart(item, $event)"
            @dragend="onDragEnd"
            @click="emit('open-detail', item)"
          >
            <div class="flex items-center justify-between gap-2 mb-1.5">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="w-2 h-2 rounded-full flex-shrink-0" :style="{ background: item.project?.color || '#2563eb' }" />
                <span class="text-xs font-medium text-slate-600 truncate">{{ item.project?.name }}</span>
                <span v-if="item.moduleName" class="text-xs text-slate-400 truncate">/ {{ item.moduleName }}</span>
              </div>
              <span
                class="pm-pill font-mono-code"
                style="padding: 0 5px; font-size: 11px"
                :style="{
                  color: getPriorityMeta(item.priority).color,
                  backgroundColor: getPriorityMeta(item.priority).bgColor
                }"
              >
                {{ item.priority }}
              </span>
            </div>

            <p class="kanban-desc">
              {{ getCardMediaSummary(item).title }}
            </p>
            <div
              v-if="getCardMediaSummary(item).imageCount > 0 || getCardMediaSummary(item).attachmentCount > 0"
              class="mt-1.5 flex items-center flex-wrap gap-1.5"
            >
              <span
                v-if="getCardMediaSummary(item).imageCount > 0"
                class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600"
              >
                <el-icon :size="11"><Picture /></el-icon>
                <span>{{ getCardMediaSummary(item).imageCount }} 张截图</span>
              </span>
              <span
                v-if="getCardMediaSummary(item).attachmentCount > 0"
                class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700"
              >
                <el-icon :size="11"><Paperclip /></el-icon>
                <span>{{ getCardMediaSummary(item).attachmentCount }} 个附件</span>
              </span>
            </div>

            <div class="flex items-center justify-between mt-2.5 pt-2 border-t border-slate-100">
              <div class="flex items-center gap-1.5">
                <span
                  class="text-[11px] px-1.5 py-0.5 rounded font-medium"
                  :style="{
                    color: getTypeMeta(item.type).color,
                    backgroundColor: getTypeMeta(item.type).bgColor
                  }"
                >
                  {{ getTypeMeta(item.type).label }}
                </span>
                <CarryOverBadge v-if="item.carryOverCount > 0" :count="item.carryOverCount" />
              </div>

              <span class="text-xs text-slate-500">
                {{ item.owner?.realName || '未分配' }}
              </span>
            </div>
          </article>

          <div v-if="col.items.length === 0" class="kanban-empty">
            {{ readonly ? '暂无需求' : '拖拽卡片到此列' }}
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.kanban-wrap {
  flex: 1;
  min-height: 0;
  overflow-x: auto;
  overflow-y: hidden;
}

.kanban-track {
  display: flex;
  gap: 12px;
  height: 100%;
  min-width: max-content;
  padding-bottom: 4px;
}

.kanban-col {
  width: 286px;
  flex-shrink: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: oklch(0.968 0.006 250);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  transition: border-color 140ms var(--ease-out-expo), background-color 140ms var(--ease-out-expo);
}

.kanban-col.is-drag-over {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.kanban-col-head {
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border-subtle);
}

.kanban-col-count {
  font-size: 12px;
  padding: 1px 8px;
  border-radius: 999px;
  background: #ffffff;
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.kanban-col-body {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.kanban-card {
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: grab;
  transition:
    transform 120ms var(--ease-out-expo),
    box-shadow 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo);
}

.kanban-card:hover {
  border-color: oklch(0.75 0.08 255);
  box-shadow: 0 4px 12px oklch(0.2 0.02 255 / 0.07);
}

.kanban-card:active {
  cursor: grabbing;
}

.kanban-card.is-readonly,
.kanban-card.is-readonly:active {
  cursor: pointer;
}

.kanban-card.is-dragging {
  opacity: 0.42;
  border-style: dashed;
  border-color: var(--brand-primary);
}

.kanban-card.is-pending {
  opacity: 0.78;
}

.kanban-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.kanban-empty {
  border: 1px dashed var(--border-default);
  border-radius: 8px;
  padding: 20px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
