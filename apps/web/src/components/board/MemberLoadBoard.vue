<script setup lang="ts">
import { computed } from 'vue'
import { Paperclip, Picture } from '@element-plus/icons-vue'
import { getStatusMeta, parseRichContent, type WorkItemDTO } from '@proj-manager/shared'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'

const props = defineProps<{
  items: WorkItemDTO[]
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'open-detail', item: WorkItemDTO): void
}>()

interface MemberColumn {
  key: string
  ownerName: string
  total: number
  done: number
  released: number
  completedOnly: number
  pendingRelease: number
  inProgress: number
  notStarted: number
  rate: number
  items: WorkItemDTO[]
}

const memberColumns = computed<MemberColumn[]>(() => {
  const map = new Map<string, MemberColumn>()

  for (const item of props.items) {
    const key = item.ownerId ? String(item.ownerId) : 'unassigned'
    const name = item.owner?.realName || '未分配'
    if (!map.has(key)) {
      map.set(key, {
        key,
        ownerName: name,
        total: 0,
        done: 0,
        released: 0,
        completedOnly: 0,
        pendingRelease: 0,
        inProgress: 0,
        notStarted: 0,
        rate: 0,
        items: []
      })
    }
    const col = map.get(key)!
    col.items.push(item)
    col.total++
    if (item.status === 'RELEASED') {
      col.released++
      col.done++
    } else if (item.status === 'COMPLETED') {
      col.completedOnly++
      col.done++
    } else if (item.status === 'PENDING_RELEASE') {
      col.pendingRelease++
    } else if (item.status === 'IN_PROGRESS' || item.status === 'INTEGRATING') {
      col.inProgress++
    } else {
      col.notStarted++
    }
  }

  return Array.from(map.values())
    .map((c) => ({ ...c, rate: c.total > 0 ? Math.round((c.done / c.total) * 100) : 0 }))
    .sort((a, b) => {
      if (a.key === 'unassigned') return 1
      if (b.key === 'unassigned') return -1
      return b.total - a.total
    })
})
function getRowMediaSummary(item: WorkItemDTO) {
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
  <div class="member-board">
    <div v-if="loading && items.length === 0" class="p-6">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else-if="memberColumns.length === 0" class="p-12 text-center text-slate-400 text-sm">
      当前筛选条件下暂无任务
    </div>

    <div v-else class="member-grid">
      <section v-for="member in memberColumns" :key="member.key" class="member-card">
        <header class="member-head">
          <div class="flex items-center gap-2.5">
            <div class="member-avatar">{{ member.ownerName.slice(0, 1) }}</div>
            <div>
              <div class="font-semibold text-sm text-slate-800">{{ member.ownerName }}</div>
              <div class="text-xs text-slate-400 font-mono-code">
                共 {{ member.total }} 项 · 完成 {{ member.done }} ({{ member.rate }}%)
              </div>
            </div>
          </div>
          <div class="flex items-center flex-wrap justify-end gap-1.5 text-[11px]">
            <span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">
              上线 {{ member.released }}
            </span>
            <span
              v-if="member.pendingRelease > 0"
              class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-medium"
            >
              待上线 {{ member.pendingRelease }}
            </span>
            <span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium">
              进行 {{ member.inProgress }}
            </span>
            <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
              待办 {{ member.notStarted }}
            </span>
          </div>
        </header>

        <div
          class="member-progress"
          :title="`已上线 ${member.released} · 已完成 ${member.completedOnly} · 待上线 ${member.pendingRelease} · 进行中 ${member.inProgress} · 待办 ${member.notStarted}`"
        >
          <span
            v-if="member.released > 0"
            class="member-progress-seg"
            :style="{ flexGrow: member.released, background: '#16a34a' }"
          />
          <span
            v-if="member.completedOnly > 0"
            class="member-progress-seg"
            :style="{ flexGrow: member.completedOnly, background: '#0d9488' }"
          />
          <span
            v-if="member.pendingRelease > 0"
            class="member-progress-seg"
            :style="{ flexGrow: member.pendingRelease, background: '#d97706' }"
          />
          <span
            v-if="member.inProgress > 0"
            class="member-progress-seg"
            :style="{ flexGrow: member.inProgress, background: '#2563eb' }"
          />
          <span
            v-if="member.notStarted > 0"
            class="member-progress-seg"
            :style="{ flexGrow: member.notStarted, background: 'transparent' }"
          />
        </div>

        <div class="member-list">
          <div
            v-for="item in member.items"
            :key="item.id"
            class="member-task-row"
            @click="emit('open-detail', item)"
          >
            <span
              class="pm-pill flex-shrink-0"
              style="padding: 1px 6px; font-size: 11px"
              :style="{
                color: getStatusMeta(item.status).color,
                backgroundColor: getStatusMeta(item.status).bgColor,
                borderColor: getStatusMeta(item.status).borderColor
              }"
            >
              {{ getStatusMeta(item.status).label }}
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-1.5">
                <div class="text-xs text-slate-400 truncate">
                  {{ item.project?.name }}{{ item.moduleName ? ` / ${item.moduleName}` : '' }}
                </div>
                <CarryOverBadge v-if="item.carryOverCount > 0" :count="item.carryOverCount" compact />
              </div>
              <div class="text-xs text-slate-800 line-clamp-2 leading-relaxed">
                {{ getRowMediaSummary(item).title }}
              </div>
              <div
                v-if="getRowMediaSummary(item).imageCount > 0 || getRowMediaSummary(item).attachmentCount > 0"
                class="mt-1 flex items-center flex-wrap gap-2 text-[10.5px] text-slate-500"
              >
                <span v-if="getRowMediaSummary(item).imageCount > 0" class="inline-flex items-center gap-1">
                  <el-icon :size="11"><Picture /></el-icon>
                  <span>{{ getRowMediaSummary(item).imageCount }} 张截图</span>
                </span>
                <span v-if="getRowMediaSummary(item).attachmentCount > 0" class="inline-flex items-center gap-1 text-indigo-600">
                  <el-icon :size="11"><Paperclip /></el-icon>
                  <span>{{ getRowMediaSummary(item).attachmentCount }} 个附件</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.member-board {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 16px;
}

.member-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 14px;
}

.member-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  max-height: 460px;
  overflow: hidden;
}

.member-head {
  padding: 12px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.member-avatar {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: oklch(0.92 0.04 255);
  color: var(--brand-primary);
  font-weight: 700;
  font-size: 14px;
  display: grid;
  place-items: center;
}

.member-progress {
  display: flex;
  height: 4px;
  background: oklch(0.94 0.008 250);
  overflow: hidden;
}

.member-progress-seg {
  height: 100%;
  flex-basis: 0;
  transition: flex-grow 260ms var(--ease-out-expo);
}

.member-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.member-task-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo);
}

.member-task-row:hover {
  background: var(--surface-hover);
}
</style>
