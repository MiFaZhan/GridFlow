<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import type { WorkbenchActivityDTO, WorkbenchViewMode } from '@proj-manager/shared'

const props = defineProps<{
  mode: WorkbenchViewMode
  activities: WorkbenchActivityDTO[]
}>()

const router = useRouter()
const scope = ref<'all' | 'mine'>(props.mode === 'member' ? 'mine' : 'all')

watch(
  () => props.mode,
  (nextMode) => {
    scope.value = nextMode === 'member' ? 'mine' : 'all'
  }
)

const filteredActivities = computed(() => {
  const base =
    scope.value === 'mine'
      ? props.activities.filter((a) => a.relatedToMe)
      : props.activities
  return base.slice(0, 15)
})

const mineCount = computed(() => props.activities.filter((a) => a.relatedToMe).length)

function formatRelative(iso: string): string {
  const target = dayjs(iso)
  const diffSec = Math.max(0, dayjs().diff(target, 'second'))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = dayjs().startOf('day').diff(target.startOf('day'), 'day')
  if (diffDay === 1) return `昨天 ${target.format('HH:mm')}`
  if (diffDay < 7) return `${diffDay} 天前`
  return target.format('MM-DD HH:mm')
}

function go(item: WorkbenchActivityDTO) {
  void router.push(item.route)
}
</script>

<template>
  <section class="pm-card wb-act">
    <header class="wb-act-head">
      <div>
        <h2 class="wb-act-title">近期动态</h2>
      </div>
      <div class="wb-act-seg" role="tablist">
        <button
          type="button"
          class="wb-act-seg-btn"
          :class="{ 'is-active': scope === 'all' }"
          @click="scope = 'all'"
        >
          全部
        </button>
        <button
          type="button"
          class="wb-act-seg-btn"
          :class="{ 'is-active': scope === 'mine' }"
          @click="scope = 'mine'"
        >
          与我相关
          <span v-if="mineCount > 0" class="font-mono-code">{{ mineCount }}</span>
        </button>
      </div>
    </header>

    <div v-if="filteredActivities.length === 0" class="wb-act-empty">
      {{ scope === 'mine' ? '近期暂无与你直接相关的变更记录' : '近期暂无项目或反馈变更记录' }}
    </div>

    <template v-else>
      <ul class="wb-act-list">
        <li
          v-for="item in filteredActivities"
          :key="item.id"
          class="wb-act-row"
          @click="go(item)"
        >
          <span class="wb-act-dot" :style="{ background: item.color }" />
          <div class="wb-act-body">
            <div class="wb-act-line">
              <strong class="wb-act-op">{{ item.operatorName }}</strong>
              <span class="wb-act-verb">{{ item.actionLabel }}</span>
              <span class="wb-act-time font-mono-code">{{ formatRelative(item.createdAt) }}</span>
            </div>
            <div class="wb-act-target">
              <span class="wb-act-code font-mono-code">{{ item.targetCode }}</span>
              <span class="wb-act-text" :title="item.targetTitle">{{ item.targetTitle }}</span>
            </div>
            <div v-if="item.detail" class="wb-act-detail" :title="item.detail">
              {{ item.detail }}
            </div>
          </div>
        </li>
      </ul>

      <footer class="wb-act-foot">
        <span>
          展示最近 <b class="font-mono-code">{{ filteredActivities.length }}</b> 条 · 点击直达对应详情
        </span>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.wb-act {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.wb-act-head {
  padding: 13px 16px 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.wb-act-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}

.wb-act-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
}

.wb-act-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 120ms var(--ease-out-expo);
}

.wb-act-seg-btn.is-active {
  background: var(--surface-card);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px oklch(0.2 0.02 255 / 0.08);
}

.wb-act-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.wb-act-list {
  list-style: none;
  margin: 0;
  padding: 8px 10px 10px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 独立占满整行时升级为双列紧凑动态流，消除大宽屏拉伸空旷感 */
@container (min-width: 760px) {
  .wb-act-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: 12px;
    row-gap: 4px;
    align-content: start;
  }
}

.wb-act-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 110ms var(--ease-out-expo);
}

.wb-act-row:hover {
  background: var(--surface-hover);
}

.wb-act-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-top: 5px;
  flex-shrink: 0;
}

.wb-act-body {
  flex: 1;
  min-width: 0;
}

.wb-act-line {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 12px;
  line-height: 1.35;
}

.wb-act-op {
  font-weight: 600;
  color: var(--text-primary);
  flex-shrink: 0;
}

.wb-act-verb {
  color: var(--text-secondary);
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-act-time {
  font-size: 10.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.wb-act-target {
  margin-top: 3px;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.wb-act-code {
  font-size: 10.5px;
  color: var(--text-muted);
  background: var(--surface-hover);
  padding: 0 5px;
  border-radius: 4px;
  line-height: 17px;
  flex-shrink: 0;
}

.wb-act-text {
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-act-detail {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-act-foot {
  flex-shrink: 0;
  padding: 7px 16px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.99 0.003 250);
  font-size: 11px;
  color: var(--text-muted);
}

.wb-act-foot b {
  color: var(--text-secondary);
  font-weight: 600;
}
</style>
