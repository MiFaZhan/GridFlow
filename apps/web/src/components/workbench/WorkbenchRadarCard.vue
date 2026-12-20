<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import {
  Cellphone,
  CircleCheck,
  Clock,
  Key,
  Link,
  Monitor,
  WarningFilled
} from '@element-plus/icons-vue'
import type {
  WorkbenchAssetAlertDTO,
  WorkbenchAssetsSectionDTO,
  WorkbenchDevopsSectionDTO,
  WorkbenchSprintSummaryDTO
} from '@proj-manager/shared'
import { getUrgencyMeta } from '@/components/assets/ui'

const props = defineProps<{
  sprint: WorkbenchSprintSummaryDTO | null
  assets: WorkbenchAssetsSectionDTO | null
  devops: WorkbenchDevopsSectionDTO | null
  canViewSprints: boolean
  compact?: boolean
}>()

const emit = defineEmits<{
  (e: 'bind-yunxiao'): void
}>()

const router = useRouter()

const sprintAlert = computed(() => {
  const s = props.sprint
  if (!s || s.status !== 'ACTIVE') return null
  const openCount = s.total - (s.released + s.completed)
  if (openCount <= 0) return null
  if (s.daysRemaining < 0) {
    return {
      danger: true,
      title: `「${s.name}」已超期 ${Math.abs(s.daysRemaining)} 天`,
      desc: `仍有 ${openCount} 项未完成，建议及时安排迭代结转或归档`
    }
  }
  if (s.daysRemaining <= 3) {
    return {
      danger: s.daysRemaining === 0,
      title:
        s.daysRemaining === 0
          ? `「${s.name}」今日截止`
          : `「${s.name}」距截止仅剩 ${s.daysRemaining} 天`,
      desc: `还有 ${openCount} 项未完成（含 ${s.pendingRelease} 项待上线）`
    }
  }
  return null
})

const assetAlerts = computed(() => {
  return props.assets?.alerts ?? []
})

const assetOverviewItems = computed(() => {
  const s = props.assets?.summary
  if (!s) return []
  return [
    {
      key: 'servers',
      label: '服务器',
      value: `${s.servers.active}`,
      sub: s.servers.expiredCount + s.servers.expiringCount > 0 ? `${s.servers.expiredCount + s.servers.expiringCount} 预警` : '运行正常',
      warn: s.servers.expiredCount + s.servers.expiringCount > 0,
      path: '/assets/servers'
    },
    {
      key: 'domains',
      label: '有效域名',
      value: `${s.domains.active}`,
      sub: s.domains.expiredCount + s.domains.expiringCount > 0 ? `${s.domains.expiredCount + s.domains.expiringCount} 预警` : '解析正常',
      warn: s.domains.expiredCount + s.domains.expiringCount > 0,
      path: '/assets/domains'
    },
    {
      key: 'minis',
      label: '微信小程序',
      value: `${s.miniPrograms.total}`,
      sub: s.miniPrograms.expiredCount + s.miniPrograms.expiringCount > 0 ? `${s.miniPrograms.expiredCount + s.miniPrograms.expiringCount} 预警` : '年审正常',
      warn: s.miniPrograms.expiredCount + s.miniPrograms.expiringCount > 0,
      path: '/assets/miniprograms'
    },
    {
      key: 'services',
      label: '托管服务',
      value: `${s.services.total}`,
      sub: `${s.services.hostCount} 台主机`,
      warn: false,
      path: '/assets/services'
    }
  ]
})

const showYunxiaoReminder = computed(() => Boolean(props.devops && !props.devops.bound))

const totalSignals = computed(
  () => (sprintAlert.value ? 1 : 0) + (props.assets?.totalWarningCount ?? 0) + (showYunxiaoReminder.value ? 1 : 0)
)

function kindIcon(kind: WorkbenchAssetAlertDTO['kind']) {
  if (kind === 'server') return Monitor
  if (kind === 'domain') return Link
  return Cellphone
}

function kindLabel(kind: WorkbenchAssetAlertDTO['kind']) {
  if (kind === 'server') return '服务器'
  if (kind === 'domain') return '域名'
  return '小程序年审'
}

function alertBadge(alert: WorkbenchAssetAlertDTO) {
  return getUrgencyMeta(alert.urgency, alert.daysLeft, alert.expireAt, alert.kind === 'miniProgram')
}
</script>

<template>
  <section class="pm-card wb-radar">
    <header class="wb-radar-head">
      <div class="wb-radar-title-row">
        <h2 class="wb-radar-title">风险与预警雷达</h2>
        <span
          class="wb-radar-badge font-mono-code"
          :class="
            (assets?.totalExpiredCount ?? 0) > 0 || sprintAlert?.danger
              ? 'is-danger'
              : totalSignals > 0
                ? 'is-warning'
                : 'is-ok'
          "
        >
          {{ totalSignals > 0 ? `${totalSignals} 项关注` : '健康' }}
        </span>
      </div>
      <span class="pm-kicker">ALERTS &amp; RADAR</span>
    </header>

    <div v-if="totalSignals === 0" class="wb-radar-ok-wrap">
      <div class="wb-radar-ok">
        <span class="wb-ok-badge">
          <el-icon :size="18" class="wb-ok-ico"><CircleCheck /></el-icon>
        </span>
        <div class="wb-ok-title">运行平稳，暂无紧迫告警</div>
        <div class="wb-ok-desc">迭代节点与已授权资源台账均处于健康状态</div>
      </div>

      <div v-if="assetOverviewItems.length > 0" class="wb-radar-stats">
        <button
          v-for="stat in assetOverviewItems"
          :key="stat.key"
          type="button"
          class="wb-radar-stat"
          @click="router.push(stat.path)"
        >
          <span class="wb-radar-stat-label">{{ stat.label }}</span>
          <strong class="wb-radar-stat-val font-mono-code">{{ stat.value }}</strong>
          <span class="wb-radar-stat-sub">{{ stat.sub }}</span>
        </button>
      </div>
    </div>

    <template v-else>
      <div class="wb-radar-body">
        <!-- 迭代临期提醒 -->
        <button
          v-if="sprintAlert"
          type="button"
          class="wb-signal-banner"
          :class="sprintAlert.danger ? 'is-danger' : 'is-warning'"
          @click="canViewSprints && router.push('/sprints')"
        >
          <el-icon :size="15" class="wb-signal-ico"><Clock /></el-icon>
          <div class="wb-signal-copy">
            <div class="wb-signal-title">{{ sprintAlert.title }}</div>
            <div class="wb-signal-desc">{{ sprintAlert.desc }}</div>
          </div>
        </button>

        <!-- 云效未绑定提醒 -->
        <button
          v-if="showYunxiaoReminder"
          type="button"
          class="wb-signal-banner is-info"
          @click="emit('bind-yunxiao')"
        >
          <el-icon :size="15" class="wb-signal-ico"><Key /></el-icon>
          <div class="wb-signal-copy">
            <div class="wb-signal-title">尚未绑定云效个人 PAT</div>
            <div class="wb-signal-desc">点击立即绑定，解锁代码仓库浏览与一键部署流水线</div>
          </div>
        </button>

        <!-- 资产到期列表 -->
        <ul v-if="assetAlerts.length > 0" class="wb-alert-list">
          <li
            v-for="alert in assetAlerts"
            :key="`${alert.kind}-${alert.id}`"
            class="wb-alert-row"
            @click="router.push(alert.routePath)"
          >
            <span class="wb-alert-ico" :class="{ 'is-expired': alert.urgency === 'EXPIRED' }">
              <el-icon :size="14"><component :is="kindIcon(alert.kind)" /></el-icon>
            </span>
            <div class="wb-alert-main">
              <div class="wb-alert-title" :title="alert.title">{{ alert.title }}</div>
              <div class="wb-alert-sub">
                <span>{{ kindLabel(alert.kind) }}</span>
                <span v-if="alert.subtitle" class="font-mono-code">· {{ alert.subtitle }}</span>
              </div>
            </div>
            <span
              class="pm-pill compact-pill font-mono-code wb-alert-pill"
              :style="{
                color: alertBadge(alert).color,
                backgroundColor: alertBadge(alert).bg,
                borderColor: alertBadge(alert).border
              }"
            >
              {{ alertBadge(alert).label }}
            </span>
          </li>
        </ul>
      </div>

      <footer v-if="assets || sprint" class="wb-radar-foot">
        <template v-if="assets && assets.totalWarningCount > assetAlerts.length">
          <el-icon :size="12" class="wb-foot-warn-ico"><WarningFilled /></el-icon>
          <span>共 {{ assets.totalWarningCount }} 项资产预警（展示最紧迫 {{ assetAlerts.length }} 项）</span>
        </template>
        <template v-else-if="assets">
          <span class="font-mono-code">
            服务器 {{ assets.summary.servers.active }} · 域名 {{ assets.summary.domains.active }} · 小程序 {{ assets.summary.miniPrograms.total }}
          </span>
        </template>
        <template v-else-if="sprint">
          <span class="font-mono-code">
            {{ sprint.name }} · 已完成 {{ sprint.completed + sprint.released }}/{{ sprint.total }}（{{ sprint.completionRate }}%）
          </span>
        </template>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.wb-radar {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.wb-radar-head {
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.wb-radar-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.wb-radar-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}

.wb-radar-badge {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
}

.wb-radar-badge.is-ok {
  background: var(--status-success-bg);
  color: var(--status-success-fg);
}

.wb-radar-badge.is-warning {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
}

.wb-radar-badge.is-danger {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.wb-radar-ok-wrap {
  flex: 1 1 auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14px;
}

.wb-radar-ok {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 5px;
}

.wb-ok-badge {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--status-success-bg);
  display: grid;
  place-items: center;
  margin-bottom: 2px;
}

.wb-ok-ico {
  color: var(--status-success-fg);
  flex-shrink: 0;
}

.wb-ok-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.wb-ok-desc {
  font-size: 11.5px;
  color: var(--text-muted);
}

.wb-radar-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.wb-radar-stat {
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.992 0.003 250);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: all 120ms var(--ease-out-expo);
}

.wb-radar-stat:hover {
  border-color: var(--border-strong);
  background: var(--surface-card);
}

.wb-radar-stat-label {
  font-size: 11px;
  color: var(--text-muted);
}

.wb-radar-stat-val {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
}

.wb-radar-stat-sub {
  font-size: 10.5px;
  color: var(--status-success-fg);
}

.wb-radar-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wb-signal-banner {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: filter 120ms var(--ease-out-expo);
}

.wb-signal-banner:hover {
  filter: brightness(0.97);
}

.wb-signal-banner.is-danger {
  background: var(--status-danger-bg);
  border-color: var(--status-danger-border);
  color: var(--status-danger-fg);
}

.wb-signal-banner.is-warning {
  background: var(--status-warning-bg);
  border-color: var(--status-warning-border);
  color: var(--status-warning-fg);
}

.wb-signal-banner.is-info {
  background: var(--status-info-bg);
  border-color: var(--status-info-border);
  color: var(--status-info-fg);
}

.wb-signal-ico {
  margin-top: 2px;
  flex-shrink: 0;
}

.wb-signal-copy {
  min-width: 0;
}

.wb-signal-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
}

.wb-signal-desc {
  margin-top: 2px;
  font-size: 11px;
  opacity: 0.88;
  line-height: 1.4;
}

.wb-alert-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.wb-alert-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 110ms var(--ease-out-expo);
}

.wb-alert-row:hover {
  background: var(--surface-hover);
}

.wb-alert-ico {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.wb-alert-ico.is-expired {
  background: var(--status-danger-bg);
  color: var(--status-danger-fg);
}

.wb-alert-main {
  flex: 1;
  min-width: 0;
}

.wb-alert-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-alert-sub {
  margin-top: 1px;
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-alert-pill {
  flex-shrink: 0;
}

.wb-radar-foot {
  flex-shrink: 0;
  padding: 7px 14px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.99 0.003 250);
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.wb-foot-warn-ico {
  color: var(--status-warning-fg);
  flex-shrink: 0;
}
</style>
