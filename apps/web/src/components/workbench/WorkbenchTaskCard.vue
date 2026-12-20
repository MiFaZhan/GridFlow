<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight, Check, CircleCheck, Loading } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import {
  canEditWorkItem,
  formatRichTextSummary,
  getPriorityMeta,
  getStatusMeta,
  getTypeMeta,
  parseRichContent,
  WORK_ITEM_STATUS_LIST,
  type WorkItemDTO,
  type WorkItemStatus,
  type WorkbenchViewMode,
  type WorkbenchWorkItemsSectionDTO
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import CarryOverBadge from '@/components/common/CarryOverBadge.vue'

type TaskTabKey = 'risk' | 'pending_release' | 'unassigned' | 'mine' | 'created'
type QuickStatusFilter = 'all' | 'active' | 'not_started' | 'pending_release'

const props = defineProps<{
  mode: WorkbenchViewMode
  workItems: WorkbenchWorkItemsSectionDTO
  activeSprintId: number | null
  activeSprintName: string | null
  canViewSprints: boolean
  canViewBacklog: boolean
}>()

const emit = defineEmits<{
  (e: 'open-item', item: WorkItemDTO): void
  (e: 'item-updated', item: WorkItemDTO): void
}>()

const router = useRouter()
const auth = useAuthStore()

const activeTab = ref<TaskTabKey>(props.mode === 'admin' ? 'risk' : 'mine')
const quickFilter = ref<QuickStatusFilter>('all')
const updatingIds = ref<Set<number>>(new Set())

watch(
  () => props.mode,
  (nextMode) => {
    activeTab.value = nextMode === 'admin' ? 'risk' : 'mine'
    quickFilter.value = 'all'
  }
)

interface TabOption {
  key: TaskTabKey
  label: string
  count: number
  tone?: 'danger' | 'warning' | 'primary'
}

const tabs = computed<TabOption[]>(() => {
  const w = props.workItems
  if (props.mode === 'admin') {
    return [
      {
        key: 'risk',
        label: '延期 / P0 关注',
        count: w.teamStats.riskOpenCount,
        tone: w.teamStats.riskOpenCount > 0 ? 'danger' : undefined
      },
      {
        key: 'pending_release',
        label: '待上线',
        count: w.teamStats.pendingReleaseCount,
        tone: w.teamStats.pendingReleaseCount > 0 ? 'warning' : undefined
      },
      {
        key: 'unassigned',
        label: '未分配',
        count: w.teamStats.unassignedOpenCount,
        tone: w.teamStats.unassignedOpenCount > 0 ? 'warning' : undefined
      },
      {
        key: 'mine',
        label: '我负责的',
        count: w.myStats.allOpenTotal,
        tone: 'primary'
      }
    ]
  }
  return [
    {
      key: 'mine',
      label: '我负责的',
      count: w.myStats.allOpenTotal,
      tone: 'primary'
    },
    {
      key: 'pending_release',
      label: '待上线',
      count: w.teamStats.pendingReleaseCount,
      tone: w.teamStats.pendingReleaseCount > 0 ? 'warning' : undefined
    },
    {
      key: 'created',
      label: '我创建的',
      count: w.myStats.createdOpen
    },
    {
      key: 'risk',
      label: '迭代 P0 / 延期',
      count: w.teamStats.riskOpenCount,
      tone: w.teamStats.riskOpenCount > 0 ? 'danger' : undefined
    }
  ]
})

const rawList = computed<WorkItemDTO[]>(() => {
  const w = props.workItems
  switch (activeTab.value) {
    case 'risk':
      return w.riskItems
    case 'pending_release':
      return w.pendingReleaseItems
    case 'unassigned':
      return w.unassignedItems
    case 'created':
      return w.myCreatedItems
    case 'mine':
    default:
      return w.myItems
  }
})

const showQuickFilter = computed(() => activeTab.value === 'mine' && rawList.value.length > 0)

const quickFilterCounts = computed(() => {
  const list = rawList.value
  return {
    all: list.length,
    active: list.filter((i) => i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING').length,
    not_started: list.filter((i) => i.status === 'NOT_STARTED' || i.status === 'UNSCHEDULED').length,
    pending_release: list.filter((i) => i.status === 'PENDING_RELEASE').length
  }
})

const displayList = computed<WorkItemDTO[]>(() => {
  if (!showQuickFilter.value || quickFilter.value === 'all') return rawList.value
  if (quickFilter.value === 'active') {
    return rawList.value.filter((i) => i.status === 'IN_PROGRESS' || i.status === 'INTEGRATING')
  }
  if (quickFilter.value === 'not_started') {
    return rawList.value.filter((i) => i.status === 'NOT_STARTED' || i.status === 'UNSCHEDULED')
  }
  return rawList.value.filter((i) => i.status === 'PENDING_RELEASE')
})

const cardHeading = computed(() =>
  props.mode === 'admin'
    ? {
        title: '全局风险与待办聚焦',
        sub: props.activeSprintName
          ? `聚焦 ${props.activeSprintName} 阻塞项、待发版与未指派需求，点击行可直接在右侧抽屉编辑`
          : '聚焦全团队待推进任务，点击行可在右侧抽屉查看与更新'
      }
    : {
        title: '我的任务执行板',
        sub: props.activeSprintName
          ? `按当前迭代 · P0 · 缺陷 · 延期智能排序，支持行内直接更新状态`
          : '聚焦你名下未完成需求，支持行内快速推进状态'
      }
)

const emptyState = computed(() => {
  switch (activeTab.value) {
    case 'risk':
      return {
        title: '当前无延期或 P0 未完成阻塞项',
        desc: '当前迭代推进节奏平稳，暂无高风险积压。',
        cta: props.canViewSprints ? '查看双周迭代全景' : null,
        action: () => goToViewAll()
      }
    case 'pending_release':
      return {
        title: '暂无待上线需求',
        desc: '开发完成待发版的需求会集中出现在这里，方便统一核对上线。',
        cta: props.canViewSprints ? '前往双周迭代' : null,
        action: () => goToViewAll()
      }
    case 'unassigned':
      return {
        title: '本迭代需求均已指派负责人',
        desc: '所有未完成需求均已落位到具体成员。',
        cta: props.canViewBacklog ? '去产品待办池排期' : null,
        action: () => void router.push('/backlog')
      }
    case 'created':
      return {
        title: '你创建的需求已全部完成',
        desc: '暂无仍在进行中的自建需求。',
        cta: props.canViewBacklog ? '前往产品待办' : null,
        action: () => void router.push('/backlog')
      }
    case 'mine':
    default:
      return {
        title: quickFilter.value === 'all' ? '名下待办已全部清空' : '当前状态筛选下暂无任务',
        desc:
          quickFilter.value === 'all'
            ? '手头未完成任务已清零，可以前往产品待办池认领或协助团队其他需求。'
            : '可以切换「全部」查看名下其他状态的任务。',
        cta:
          quickFilter.value !== 'all'
            ? '显示全部我的任务'
            : props.canViewBacklog
              ? '前往产品待办'
              : null,
        action: () => {
          if (quickFilter.value !== 'all') {
            quickFilter.value = 'all'
          } else {
            void router.push('/backlog')
          }
        }
      }
  }
})

function selectableStatuses(item: WorkItemDTO) {
  return item.sprintId
    ? WORK_ITEM_STATUS_LIST.filter((s) => s.value !== 'UNSCHEDULED')
    : WORK_ITEM_STATUS_LIST
}

function canEdit(item: WorkItemDTO): boolean {
  return canEditWorkItem(item, auth.user)
}

function hasImage(item: WorkItemDTO): boolean {
  return (
    parseRichContent(item.description).images.length > 0 ||
    parseRichContent(item.remark).images.length > 0
  )
}

function getAttachmentCount(item: WorkItemDTO): number {
  return (
    parseRichContent(item.description).attachments.length +
    parseRichContent(item.remark).attachments.length
  )
}

function cleanSummary(desc: string): string {
  return formatRichTextSummary(desc, 100)
}

async function handleStatusChange(item: WorkItemDTO, nextStatus: WorkItemStatus) {
  if (item.status === nextStatus || updatingIds.value.has(item.id)) return
  updatingIds.value.add(item.id)
  try {
    const updated = await workItemApi.update(item.id, { status: nextStatus })
    ElMessage.success(`已将 ${item.code} 更新为「${getStatusMeta(nextStatus).label}」`)
    emit('item-updated', updated)
  } finally {
    updatingIds.value.delete(item.id)
  }
}

function goToViewAll() {
  if (!props.canViewSprints) {
    if (props.canViewBacklog) void router.push('/backlog')
    return
  }
  const query: Record<string, string> = {}
  if (props.activeSprintId) query.sprintId = String(props.activeSprintId)
  if (activeTab.value === 'mine') query.onlyMine = '1'
  else if (activeTab.value === 'pending_release') query.status = 'PENDING_RELEASE'
  else if (activeTab.value === 'unassigned') query.ownerId = 'unassigned'
  else if (activeTab.value === 'risk') {
    if (props.workItems.teamStats.carriedOverOpenCount > 0) query.carriedOver = '1'
    else query.priority = 'P0'
  }
  void router.push({ path: '/sprints', query })
}
</script>

<template>
  <section class="pm-card wb-panel">
    <header class="wb-panel-head">
      <div class="wb-panel-title-wrap">
        <div class="wb-panel-title-row">
          <h2 class="wb-panel-title">{{ cardHeading.title }}</h2>
          <span class="pm-kicker">{{ mode === 'admin' ? 'FOCUS QUEUE' : 'MY EXECUTION' }}</span>
        </div>
        <p class="wb-panel-sub">{{ cardHeading.sub }}</p>
      </div>
      <button
        v-if="canViewSprints || canViewBacklog"
        type="button"
        class="wb-link-btn"
        @click="goToViewAll"
      >
        <span>前往迭代视图</span>
        <el-icon :size="13"><ArrowRight /></el-icon>
      </button>
    </header>

    <div class="wb-tabs-bar" role="tablist">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        role="tab"
        class="wb-tab-btn"
        :class="{ 'is-active': activeTab === tab.key }"
        :aria-selected="activeTab === tab.key"
        @click="activeTab = tab.key"
      >
        <span>{{ tab.label }}</span>
        <span
          class="wb-tab-count font-mono-code"
          :class="[tab.tone ? `is-${tab.tone}` : '', { 'is-zero': tab.count === 0 }]"
        >
          {{ tab.count }}
        </span>
      </button>
    </div>

    <div v-if="showQuickFilter" class="wb-subfilter-bar">
      <button
        type="button"
        class="wb-filter-chip"
        :class="{ 'is-active': quickFilter === 'all' }"
        @click="quickFilter = 'all'"
      >
        全部 <span class="font-mono-code">{{ quickFilterCounts.all }}</span>
      </button>
      <button
        type="button"
        class="wb-filter-chip"
        :class="{ 'is-active': quickFilter === 'active' }"
        @click="quickFilter = 'active'"
      >
        开发/联调中 <span class="font-mono-code">{{ quickFilterCounts.active }}</span>
      </button>
      <button
        type="button"
        class="wb-filter-chip"
        :class="{ 'is-active': quickFilter === 'not_started' }"
        @click="quickFilter = 'not_started'"
      >
        未开始 <span class="font-mono-code">{{ quickFilterCounts.not_started }}</span>
      </button>
      <button
        type="button"
        class="wb-filter-chip"
        :class="{ 'is-active': quickFilter === 'pending_release' }"
        @click="quickFilter = 'pending_release'"
      >
        待上线 <span class="font-mono-code">{{ quickFilterCounts.pending_release }}</span>
      </button>
    </div>

    <div v-if="displayList.length === 0" class="wb-empty">
      <div class="wb-empty-icon">
        <el-icon :size="20"><CircleCheck /></el-icon>
      </div>
      <div class="wb-empty-title">{{ emptyState.title }}</div>
      <p class="wb-empty-desc">{{ emptyState.desc }}</p>
      <button
        v-if="emptyState.cta"
        type="button"
        class="wb-empty-cta"
        @click="emptyState.action()"
      >
        {{ emptyState.cta }}
      </button>
    </div>

    <div v-else class="wb-task-list-wrap">
      <ul class="wb-task-list">
        <li
          v-for="item in displayList"
          :key="item.id"
          class="wb-task-row"
          @click="emit('open-item', item)"
        >
          <div class="wb-task-main">
            <div class="wb-task-top">
              <span
                class="wb-proj-dot"
                :style="{ background: item.project?.color || '#2563eb' }"
              />
              <span class="wb-proj-name">{{ item.project?.name || '未分类项目' }}</span>
              <span v-if="item.moduleName" class="wb-module-tag">{{ item.moduleName }}</span>
              <span
                class="pm-pill compact-pill"
                :style="{
                  color: getTypeMeta(item.type).color,
                  backgroundColor: getTypeMeta(item.type).bgColor,
                  borderColor: getTypeMeta(item.type).borderColor
                }"
              >
                {{ getTypeMeta(item.type).label }}
              </span>
              <span
                class="pm-pill compact-pill font-mono-code"
                :style="{
                  color: getPriorityMeta(item.priority).color,
                  backgroundColor: getPriorityMeta(item.priority).bgColor,
                  borderColor: getPriorityMeta(item.priority).borderColor
                }"
              >
                {{ item.priority }}
              </span>
              <CarryOverBadge v-if="item.carryOverCount > 0" :count="item.carryOverCount" />
              <span v-if="!item.sprintId" class="wb-sprint-chip is-backlog">待办池</span>
              <span
                v-else-if="activeSprintId && item.sprintId !== activeSprintId && item.sprint?.name"
                class="wb-sprint-chip"
              >
                {{ item.sprint.name }}
              </span>
              <span class="wb-code font-mono-code">{{ item.code }}</span>
            </div>

            <div class="wb-task-desc-row">
              <span class="wb-task-desc" :title="cleanSummary(item.description)">{{ cleanSummary(item.description) }}</span>
              <span v-if="hasImage(item)" class="wb-img-tag">含截图</span>
              <span v-if="getAttachmentCount(item) > 0" class="wb-img-tag">
                附件 {{ getAttachmentCount(item) }}
              </span>
            </div>
          </div>

          <div class="wb-task-right" @click.stop>
            <span
              v-if="activeTab !== 'mine'"
              class="wb-owner-chip"
              :class="{ 'is-unassigned': !item.owner }"
              :title="item.owner ? `负责人：${item.owner.realName}` : '尚未指派负责人'"
            >
              {{ item.owner?.realName || '未分配' }}
            </span>

            <el-dropdown
              v-if="canEdit(item)"
              trigger="click"
              placement="bottom-end"
              @command="(cmd: WorkItemStatus) => handleStatusChange(item, cmd)"
            >
              <button
                type="button"
                class="pm-pill is-clickable wb-status-btn"
                :disabled="updatingIds.has(item.id)"
                :style="{
                  color: getStatusMeta(item.status).color,
                  backgroundColor: getStatusMeta(item.status).bgColor,
                  borderColor: getStatusMeta(item.status).borderColor
                }"
                title="点击快速更新状态"
              >
                <el-icon v-if="updatingIds.has(item.id)" class="is-loading" :size="11">
                  <Loading />
                </el-icon>
                <span
                  v-else
                  class="pm-pill-dot"
                  :style="{ background: getStatusMeta(item.status).dotColor }"
                />
                <span>{{ getStatusMeta(item.status).label }}</span>
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item
                    v-for="st in selectableStatuses(item)"
                    :key="st.value"
                    :command="st.value"
                  >
                    <span class="wb-status-opt">
                      <span class="pm-pill-dot" :style="{ background: st.dotColor }" />
                      <span>{{ st.label }}</span>
                      <el-icon
                        v-if="st.value === item.status"
                        :size="12"
                        class="wb-status-check"
                      >
                        <Check />
                      </el-icon>
                    </span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>

            <span
              v-else
              class="pm-pill"
              :style="{
                color: getStatusMeta(item.status).color,
                backgroundColor: getStatusMeta(item.status).bgColor,
                borderColor: getStatusMeta(item.status).borderColor
              }"
            >
              <span
                class="pm-pill-dot"
                :style="{ background: getStatusMeta(item.status).dotColor }"
              />
              <span>{{ getStatusMeta(item.status).label }}</span>
            </span>
          </div>
        </li>
      </ul>

      <footer class="wb-panel-foot">
        <span class="wb-foot-hint">
          展示 <b class="font-mono-code">{{ displayList.length }}</b> 项 · 点击任意行可在右侧抽屉查看或编辑
        </span>
      </footer>
    </div>
  </section>
</template>

<style scoped>
.wb-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.wb-panel-head {
  padding: 15px 18px 11px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.wb-panel-title-wrap {
  min-width: 0;
}

.wb-panel-title-row {
  display: flex;
  align-items: baseline;
  gap: 9px;
  flex-wrap: wrap;
}

.wb-panel-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.wb-panel-sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.wb-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  padding: 4px 6px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 120ms var(--ease-out-expo);
}

.wb-link-btn:hover {
  background: var(--brand-soft);
}

.wb-tabs-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 14px 10px;
  border-bottom: 1px solid var(--border-subtle);
  overflow-x: auto;
  flex-shrink: 0;
}

.wb-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo);
}

.wb-tab-btn:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.wb-tab-btn.is-active {
  background: var(--brand-soft);
  border-color: oklch(0.86 0.05 255);
  color: var(--brand-primary);
  font-weight: 600;
}

.wb-tab-count {
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--surface-track);
  color: var(--text-secondary);
}

.wb-tab-count.is-primary {
  background: oklch(0.92 0.04 255);
  color: var(--brand-primary);
}

.wb-tab-count.is-danger {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.wb-tab-count.is-warning {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.wb-tab-count.is-zero {
  background: var(--surface-hover);
  color: var(--text-muted);
}

.wb-subfilter-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  background: oklch(0.988 0.004 250);
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.wb-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms var(--ease-out-expo);
}

.wb-filter-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.wb-filter-chip.is-active {
  background: var(--text-primary);
  border-color: var(--text-primary);
  color: #ffffff;
}

.wb-task-list-wrap {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.wb-task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.wb-panel-foot {
  flex-shrink: 0;
  padding: 7px 16px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.99 0.003 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wb-foot-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.wb-foot-hint b {
  color: var(--text-secondary);
  font-weight: 600;
}

.wb-task-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: background-color 110ms var(--ease-out-expo);
}

.wb-task-row:last-child {
  border-bottom: none;
}

.wb-task-row:hover {
  background: var(--surface-hover);
}

.wb-task-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.wb-task-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wb-proj-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.wb-proj-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.wb-module-tag {
  font-size: 11px;
  color: var(--text-muted);
  background: var(--surface-hover);
  padding: 1px 6px;
  border-radius: 4px;
}

.wb-sprint-chip {
  font-size: 10.5px;
  color: var(--text-muted);
  border: 1px solid var(--border-subtle);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 17px;
}

.wb-sprint-chip.is-backlog {
  background: var(--surface-hover);
}

.wb-code {
  font-size: 10.5px;
  color: var(--text-muted);
  margin-left: auto;
}

.wb-task-desc-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.wb-task-desc {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-img-tag {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 16px;
}

.wb-task-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.wb-owner-chip {
  font-size: 11.5px;
  color: var(--text-secondary);
  background: var(--surface-hover);
  padding: 2px 8px;
  border-radius: 6px;
  max-width: 80px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-owner-chip.is-unassigned {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
}

.wb-status-btn {
  font-family: inherit;
}

.wb-status-opt {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 96px;
  font-size: 12.5px;
}

.wb-status-check {
  margin-left: auto;
  color: var(--brand-primary);
}

.wb-empty {
  flex: 1 1 auto;
  padding: 28px 20px 30px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.wb-empty-icon {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--status-success-bg);
  color: var(--status-success-fg);
  display: grid;
  place-items: center;
  margin-bottom: 2px;
}

.wb-empty-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.wb-empty-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  max-width: 340px;
}

.wb-empty-cta {
  margin-top: 8px;
  height: 30px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms var(--ease-out-expo);
}

.wb-empty-cta:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}
</style>
