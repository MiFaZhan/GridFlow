<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight } from '@element-plus/icons-vue'
import type { WorkbenchProjectProgressDTO, WorkbenchViewMode } from '@proj-manager/shared'

const props = defineProps<{
  mode: WorkbenchViewMode
  projects: WorkbenchProjectProgressDTO[]
  activeSprintId: number | null
  activeSprintName: string | null
  canViewSprints: boolean
  canViewRequirements: boolean
}>()

const router = useRouter()

const displayProjects = computed(() => {
  if (props.mode === 'member') {
    const mine = props.projects.filter((p) => p.myTotal > 0)
    const others = props.projects.filter((p) => p.myTotal === 0)
    return [...mine, ...others].slice(0, 6)
  }
  return props.projects.slice(0, 10)
})

const balancedGridCols = computed(() => {
  const count = displayProjects.value.length
  if (count <= 1) return 1
  if (count <= 4) return count
  const rows = Math.ceil(count / 4)
  return Math.ceil(count / rows)
})

function goToProject(projectId: number) {
  if (props.canViewSprints) {
    const query: Record<string, string> = { projectId: String(projectId) }
    if (props.activeSprintId) query.sprintId = String(props.activeSprintId)
    void router.push({ path: '/sprints', query })
  } else if (props.canViewRequirements) {
    void router.push({ path: '/requirements', query: { projectId: String(projectId) } })
  }
}
</script>

<template>
  <section class="pm-card wb-panel">
    <header class="wb-panel-head">
      <div>
        <div class="wb-panel-title-row">
          <h2 class="wb-panel-title">
            {{ mode === 'admin' ? '当前迭代 · 项目与产线进度' : '参与项目推进概览' }}
          </h2>
          <span class="pm-kicker">PROJECT PROGRESS</span>
        </div>
        <p class="wb-panel-sub">
          {{ activeSprintName ? `${activeSprintName} · 点击项目行可快速筛选对应排期` : '按项目聚合本迭代交付进度' }}
        </p>
      </div>

      <button
        v-if="canViewSprints"
        type="button"
        class="wb-link-btn"
        @click="router.push('/sprints')"
      >
        <span>查看迭代</span>
        <el-icon :size="13"><ArrowRight /></el-icon>
      </button>
    </header>

    <div v-if="displayProjects.length === 0" class="wb-simple-empty">
      当前迭代暂无项目排期数据
    </div>

    <div v-else class="wb-proj-scroll">
      <div class="wb-proj-grid" :style="{ '--proj-cols': balancedGridCols }">
        <button
          v-for="p in displayProjects"
          :key="p.projectId"
          type="button"
          class="wb-proj-item"
          :disabled="!canViewSprints && !canViewRequirements"
          @click="goToProject(p.projectId)"
        >
          <div class="wb-proj-top">
            <span class="wb-proj-dot" :style="{ background: p.color }" />
            <span class="wb-proj-name" :title="p.projectName">{{ p.projectName }}</span>
            <span v-if="mode === 'member' && p.myOpen > 0" class="wb-my-badge font-mono-code">
              我 {{ p.myOpen }} 待办
            </span>
            <span class="wb-proj-rate font-mono-code">{{ p.completionRate }}%</span>
          </div>

          <div class="wb-proj-bar">
            <span
              v-if="p.released > 0"
              class="wb-seg"
              :style="{ width: `${(p.released / p.total) * 100}%`, background: '#16a34a' }"
            />
            <span
              v-if="p.completed > 0"
              class="wb-seg"
              :style="{ width: `${(p.completed / p.total) * 100}%`, background: '#0d9488' }"
            />
            <span
              v-if="p.pendingRelease > 0"
              class="wb-seg"
              :style="{ width: `${(p.pendingRelease / p.total) * 100}%`, background: '#d97706' }"
            />
            <span
              v-if="p.inProgress > 0"
              class="wb-seg"
              :style="{ width: `${(p.inProgress / p.total) * 100}%`, background: '#2563eb' }"
            />
          </div>

          <div class="wb-proj-meta font-mono-code">
            <span>完成 {{ p.done }}/{{ p.total }}</span>
            <span v-if="p.inProgress > 0">进行中 {{ p.inProgress }}</span>
            <span v-if="p.pendingRelease > 0" class="is-pending">待上线 {{ p.pendingRelease }}</span>
          </div>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wb-panel {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.wb-panel-head {
  padding: 15px 18px 11px;
  border-bottom: 1px solid var(--border-subtle);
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

.wb-proj-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 14px;
}

.wb-proj-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.wb-proj-item {
  flex: 1 1 calc((100% - var(--proj-cols, 3) * 10px) / var(--proj-cols, 3));
  min-width: 220px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.992 0.003 250);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.wb-proj-item:hover:not(:disabled) {
  border-color: var(--border-strong);
  background: var(--surface-card);
  transform: translateY(-1px);
}

.wb-proj-item:disabled {
  cursor: default;
}

.wb-proj-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wb-proj-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.wb-proj-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}

.wb-my-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  border-radius: 4px;
  line-height: 17px;
  background: var(--brand-soft);
  color: var(--brand-primary);
  flex-shrink: 0;
}

.wb-proj-rate {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
  flex-shrink: 0;
}

.wb-proj-bar {
  margin-top: 8px;
  height: 6px;
  border-radius: 999px;
  background: var(--surface-track);
  overflow: hidden;
  display: flex;
  gap: 1px;
}

.wb-seg {
  height: 100%;
  min-width: 2px;
}

.wb-proj-meta {
  margin-top: 7px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--text-muted);
}

.wb-proj-meta .is-pending {
  color: var(--status-warning-fg);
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

/* 半宽双栏卡片场景下退回单列紧凑列表，与左侧成员负荷列表对齐且彻底消除奇数空洞 */
@container (max-width: 719px) {
  .wb-proj-scroll {
    padding: 8px 10px 10px;
  }

  .wb-proj-grid {
    flex-direction: column;
    flex-wrap: nowrap;
    gap: 6px;
  }

  .wb-proj-item {
    flex: none;
    width: 100%;
    min-width: 0;
    padding: 9px 11px;
  }

  .wb-proj-item:hover:not(:disabled) {
    transform: none;
  }

  .wb-proj-bar {
    margin-top: 6px;
  }

  .wb-proj-meta {
    margin-top: 5px;
  }
}
</style>
