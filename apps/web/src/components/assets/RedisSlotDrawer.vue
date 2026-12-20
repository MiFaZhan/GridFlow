<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Monitor, Plus } from '@element-plus/icons-vue'
import type { RedisHostDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { ENV_META } from './ui'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  initialHost?: string
}>()

const emit = defineEmits<{
  close: []
  selectFree: [host: string, db: number]
}>()

const hosts = ref<RedisHostDTO[]>([])
const selected = ref('')
const loading = ref(true)

const host = computed(() => hosts.value.find((h) => h.redisHost === selected.value))

const occupancyPct = computed(() => {
  if (!host.value || host.value.slots.length === 0) return 0
  return Math.round((host.value.usedDbCount / host.value.slots.length) * 100)
})

const freeCount = computed(() => {
  if (!host.value) return 0
  return host.value.slots.filter((s) => s.status === 'FREE').length
})

const sharedCount = computed(() => {
  if (!host.value) return 0
  return host.value.slots.filter((s) => s.status === 'SHARED').length
})

onMounted(async () => {
  loading.value = true
  try {
    hosts.value = await assetApi.redisMap()
    if (props.initialHost && hosts.value.some((h) => h.redisHost === props.initialHost)) {
      selected.value = props.initialHost
    } else {
      selected.value = hosts.value[0]?.redisHost ?? ''
    }
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <AppDrawer
    :model-value="true"
    size="lg"
    drawer-class="redis-drawer"
    @closed="emit('close')"
  >
    <template #header>
      <div class="drawer-head">
        <div>
          <div class="drawer-title">Redis 数据库槽位全景</div>
          <div class="drawer-sub">按 Redis 主机查看 DB 0~15 占用与共享分布；点击任意空闲槽位可快速新建服务</div>
        </div>
      </div>
    </template>

    <div v-if="loading" class="p-4">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else-if="hosts.length === 0" class="py-12">
      <el-empty description="暂无已配置 Redis 的服务记录" />
    </div>

    <div v-else class="redis-body">
      <!-- Host Switcher Strip -->
      <div class="host-tabs">
        <button
          v-for="h in hosts"
          :key="h.redisHost"
          type="button"
          class="host-tab"
          :class="{ 'is-active': h.redisHost === selected }"
          @click="selected = h.redisHost"
        >
          <div class="host-tab-top">
            <span class="host-ip font-mono-code">
              <el-icon :size="13"><Monitor /></el-icon>
              <span>{{ h.redisHost }}</span>
            </span>
            <span
              class="host-ratio font-mono-code"
              :class="{ 'is-hot': h.usedDbCount >= 13 }"
            >
              {{ h.usedDbCount }}/{{ h.slots.length }}
            </span>
          </div>
          <div class="host-tab-name">{{ h.serverName || '独立 Redis 主机' }}</div>
        </button>
      </div>

      <!-- Occupancy Summary & Legend -->
      <div v-if="host" class="summary-bar">
        <div class="summary-left">
          <div class="summary-metrics">
            <span class="metric-item">
              已占用 <strong class="font-mono-code text-slate-900">{{ host.usedDbCount }}</strong> / {{ host.slots.length }}
            </span>
            <span class="metric-sep" />
            <span class="metric-item">
              空闲 <strong class="font-mono-code text-emerald-700">{{ freeCount }}</strong> 个
            </span>
            <span class="metric-sep" />
            <span class="metric-item">
              关联服务 <strong class="font-mono-code text-slate-900">{{ host.serviceCount }}</strong> 个
            </span>
            <template v-if="sharedCount > 0">
              <span class="metric-sep" />
              <span class="metric-item">
                多服务共享 <strong class="font-mono-code text-amber-700">{{ sharedCount }}</strong> 槽
              </span>
            </template>
          </div>
          <div class="occupancy-bar">
            <div
              class="occupancy-fill"
              :class="{ 'is-high': occupancyPct >= 80 }"
              :style="{ width: `${occupancyPct}%` }"
            />
          </div>
        </div>

        <div class="legend">
          <span class="legend-item">
            <span class="legend-swatch swatch-free" />
            空闲（点击新建）
          </span>
          <span class="legend-item">
            <span class="legend-swatch swatch-single" />
            单服务占用
          </span>
          <span class="legend-item">
            <span class="legend-swatch swatch-shared" />
            多服务共享
          </span>
        </div>
      </div>

      <!-- 4x4 Slot Matrix -->
      <div v-if="host" class="slots-grid">
        <component
          :is="slot.status === 'FREE' ? 'button' : 'div'"
          v-for="slot in host.slots"
          :key="slot.db"
          :type="slot.status === 'FREE' ? 'button' : undefined"
          class="slot-card"
          :class="`is-${slot.status.toLowerCase()}`"
          @click="slot.status === 'FREE' && emit('selectFree', host!.redisHost, slot.db)"
        >
          <div class="slot-head">
            <span class="slot-db font-mono-code">DB {{ slot.db }}</span>
            <span class="slot-state">
              {{
                slot.status === 'FREE'
                  ? '空闲'
                  : slot.status === 'SHARED'
                    ? `共享 ×${slot.services.length}`
                    : '已占用'
              }}
            </span>
          </div>

          <div v-if="slot.status === 'FREE'" class="slot-free-cta">
            <el-icon :size="14"><Plus /></el-icon>
            <span>使用此库新建服务</span>
          </div>

          <div v-else class="slot-services">
            <div v-for="svc in slot.services" :key="svc.id" class="svc-row">
              <div class="svc-name" :title="svc.name">{{ svc.name }}</div>
              <div class="svc-meta">
                <span class="svc-port font-mono-code">:{{ svc.port }}</span>
                <span
                  class="svc-env"
                  :style="{
                    color: ENV_META[svc.env].color,
                    backgroundColor: ENV_META[svc.env].bg,
                    borderColor: ENV_META[svc.env].border
                  }"
                >
                  {{ ENV_META[svc.env].label }}
                </span>
              </div>
            </div>
          </div>
        </component>
      </div>
    </div>
  </AppDrawer>
</template>

<style scoped>
.drawer-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.drawer-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.drawer-sub {
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 400;
}

.redis-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.host-tabs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
  gap: 8px;
}

.host-tab {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.005 250);
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.host-tab:hover {
  border-color: var(--border-strong);
  background: #ffffff;
}

.host-tab.is-active {
  background: var(--brand-soft);
  border-color: oklch(0.75 0.12 258);
}

.host-tab-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.host-ip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.host-tab.is-active .host-ip {
  color: var(--brand-primary);
}

.host-ratio {
  font-size: 11px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.host-ratio.is-hot {
  color: #b91c1c;
  background: #fef2f2;
  border-color: #fecaca;
}

.host-tab-name {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.summary-bar {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.summary-left {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 240px;
  flex: 1;
}

.summary-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

.metric-sep {
  width: 1px;
  height: 11px;
  background: var(--border-default);
}

.occupancy-bar {
  height: 6px;
  border-radius: 999px;
  background: oklch(0.92 0.01 250);
  overflow: hidden;
  max-width: 320px;
}

.occupancy-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--brand-primary);
  transition: width 240ms var(--ease-out-expo);
}

.occupancy-fill.is-high {
  background: #dc2626;
}

.legend {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.legend-swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}

.swatch-free {
  background: #ecfdf5;
  border: 1px dashed #10b981;
}

.swatch-single {
  background: #eff6ff;
  border: 1px solid #93c5fd;
}

.swatch-shared {
  background: #fffbeb;
  border: 1px solid #fbbf24;
}

.slots-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.slot-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 108px;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid transparent;
  text-align: left;
  transition:
    transform 140ms var(--ease-out-expo),
    box-shadow 140ms var(--ease-out-expo),
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.slot-card.is-single {
  background: #f8fbff;
  border-color: #dbeafe;
}

.slot-card.is-shared {
  background: #fffdf5;
  border-color: #fde68a;
}

.slot-card.is-free {
  background: #f5fdf9;
  border: 1px dashed #6ee7b7;
  cursor: pointer;
}

.slot-card.is-free:hover {
  background: #ecfdf5;
  border-color: #10b981;
  transform: translateY(-1px);
  box-shadow: 0 4px 12px oklch(0.6 0.14 160 / 0.12);
}

.slot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.slot-db {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
  padding: 1px 6px;
  border-radius: 5px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
}

.slot-state {
  font-size: 11px;
  font-weight: 600;
}

.slot-card.is-single .slot-state {
  color: #1d4ed8;
}

.slot-card.is-shared .slot-state {
  color: #b45309;
}

.slot-card.is-free .slot-state {
  color: #059669;
}

.slot-free-cta {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: #047857;
  opacity: 0.78;
}

.slot-card.is-free:hover .slot-free-cta {
  opacity: 1;
}

.slot-services {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.svc-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-top: 6px;
  border-top: 1px solid oklch(0.92 0.01 250 / 0.8);
}

.svc-row:first-child {
  padding-top: 0;
  border-top: none;
}

.svc-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  word-break: break-word;
}

.svc-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
}

.svc-port {
  font-size: 11px;
  color: var(--text-secondary);
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 0 5px;
  line-height: 17px;
}

.svc-env {
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 0 5px;
  line-height: 17px;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .slots-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
