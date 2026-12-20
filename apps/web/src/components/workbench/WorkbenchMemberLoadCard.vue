<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight } from '@element-plus/icons-vue'
import type { WorkbenchMemberLoadDTO } from '@proj-manager/shared'

const props = defineProps<{
  loads: WorkbenchMemberLoadDTO[]
  activeSprintId: number | null
  activeSprintName: string | null
  canViewSprints: boolean
  canViewAnalytics: boolean
}>()

const router = useRouter()

const maxTotal = computed(() => Math.max(1, ...props.loads.map((m) => m.total)))

function segWidth(count: number): string {
  if (count <= 0) return '0%'
  return `${Math.max(2, (count / maxTotal.value) * 100)}%`
}

function goToMember(member: WorkbenchMemberLoadDTO) {
  if (!props.canViewSprints) return
  const query: Record<string, string> = {}
  if (props.activeSprintId) query.sprintId = String(props.activeSprintId)
  query.ownerId = member.ownerId !== null ? String(member.ownerId) : 'unassigned'
  void router.push({ path: '/sprints', query })
}
</script>

<template>
  <section class="pm-card wb-panel">
    <header class="wb-panel-head">
      <div>
        <div class="wb-panel-title-row">
          <h2 class="wb-panel-title">团队成员任务负荷</h2>
          <span class="pm-kicker">TEAM WORKLOAD</span>
        </div>
        <p class="wb-panel-sub">
          {{ activeSprintName ? `${activeSprintName} · 按未完成任务量排序，点击成员筛选排期` : '按成员聚合当前迭代任务负荷' }}
        </p>
      </div>

      <button
        v-if="canViewAnalytics"
        type="button"
        class="wb-link-btn"
        @click="router.push('/analytics')"
      >
        <span>详细统计</span>
        <el-icon :size="13"><ArrowRight /></el-icon>
      </button>
    </header>

    <div class="wb-legend">
      <span class="wb-legend-item"><i style="background: #16a34a" />已上线</span>
      <span class="wb-legend-item"><i style="background: #0d9488" />已完成</span>
      <span class="wb-legend-item"><i style="background: #d97706" />待上线</span>
      <span class="wb-legend-item"><i style="background: #2563eb" />开发/联调</span>
      <span class="wb-legend-item"><i style="background: #cbd5e1" />未开始</span>
    </div>

    <div v-if="loads.length === 0" class="wb-simple-empty">
      当前迭代暂无任务分配数据
    </div>

    <ul v-else class="wb-load-list">
      <li
        v-for="m in loads"
        :key="m.ownerId ?? 'unassigned'"
        class="wb-load-row"
        :class="{ 'is-clickable': canViewSprints }"
        :title="`${m.ownerName}：总计 ${m.total}（已上线 ${m.released} · 已完成 ${m.completed} · 待上线 ${m.pendingRelease} · 进行中 ${m.inProgress} · 未开始 ${m.notStarted}）`"
        @click="goToMember(m)"
      >
        <div class="wb-load-user">
          <span class="wb-avatar" :class="{ 'is-unassigned': m.ownerId === null }">
            {{ m.ownerId === null ? '?' : m.ownerName.slice(0, 1) }}
          </span>
          <span class="wb-user-name">{{ m.ownerName }}</span>
        </div>

        <div class="wb-bar-track">
          <div class="wb-bar-stack" :style="{ width: `${Math.max(8, (m.total / maxTotal) * 100)}%` }">
            <span
              v-if="m.released > 0"
              class="wb-seg"
              :style="{ flex: m.released, background: '#16a34a' }"
            />
            <span
              v-if="m.completed > 0"
              class="wb-seg"
              :style="{ flex: m.completed, background: '#0d9488' }"
            />
            <span
              v-if="m.pendingRelease > 0"
              class="wb-seg"
              :style="{ flex: m.pendingRelease, background: '#d97706' }"
            />
            <span
              v-if="m.inProgress > 0"
              class="wb-seg"
              :style="{ flex: m.inProgress, background: '#2563eb' }"
            />
            <span
              v-if="m.notStarted > 0"
              class="wb-seg"
              :style="{ flex: m.notStarted, background: '#cbd5e1' }"
            />
          </div>
          <!-- keep segWidth referenced cleanly if needed -->
          <span class="sr-only">{{ segWidth(m.total) }}</span>
        </div>

        <div class="wb-load-nums font-mono-code">
          <span v-if="m.carriedOver > 0" class="wb-carry-chip" :title="`${m.carriedOver} 项延期未完`">
            延{{ m.carriedOver }}
          </span>
          <span class="wb-open-num" :class="{ 'is-heavy': m.openCount >= 6, 'is-clear': m.openCount === 0 }">
            {{ m.openCount }}
          </span>
          <span class="wb-total-num">/ {{ m.total }}</span>
        </div>
      </li>
    </ul>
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
  padding: 15px 18px 10px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.wb-panel-title-row {
  display: flex;
  align-items: baseline;
  gap: 9px;
}

.wb-panel-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.wb-panel-sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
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
}

.wb-link-btn:hover {
  background: var(--brand-soft);
}

.wb-legend {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 18px 10px;
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.wb-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.wb-legend-item i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
}

.wb-load-list {
  list-style: none;
  margin: 0;
  padding: 6px 10px 10px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wb-load-row {
  display: grid;
  grid-template-columns: 98px minmax(0, 1fr) minmax(94px, auto);
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border-radius: 8px;
  transition: background-color 110ms var(--ease-out-expo);
}

.wb-load-row.is-clickable {
  cursor: pointer;
}

.wb-load-row.is-clickable:hover {
  background: var(--surface-hover);
}

.wb-load-user {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.wb-avatar {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.wb-avatar.is-unassigned {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.wb-user-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-bar-track {
  height: 9px;
  border-radius: 999px;
  background: var(--surface-hover);
  overflow: hidden;
}

.wb-bar-stack {
  height: 100%;
  display: flex;
  border-radius: 999px;
  overflow: hidden;
  gap: 1px;
}

.wb-seg {
  height: 100%;
  min-width: 3px;
}

.wb-load-nums {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  font-size: 12px;
  white-space: nowrap;
}

.wb-carry-chip {
  font-size: 10px;
  font-weight: 600;
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
  padding: 0 4px;
  border-radius: 4px;
  line-height: 16px;
}

.wb-open-num {
  font-weight: 700;
  color: var(--text-primary);
}

.wb-open-num.is-heavy {
  color: var(--status-danger-fg);
}

.wb-open-num.is-clear {
  color: var(--status-success-fg);
}

.wb-total-num {
  color: var(--text-muted);
  font-size: 11px;
}

.wb-simple-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px 18px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
}
</style>
