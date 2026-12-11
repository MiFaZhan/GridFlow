<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Grid, TopRight } from '@element-plus/icons-vue'
import type { AssetEnv, RedisHostDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetList from '@/components/assets/AssetList.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import RedisSlotDrawer from '@/components/assets/RedisSlotDrawer.vue'
import { ENV_META } from '@/components/assets/ui'

const router = useRouter()
const assets = useAssetsStore()
const { projectColor } = useProjectColor()

const map = ref<RedisHostDTO[]>([])
const drawerOpen = ref(false)
const drawerHost = ref<string | undefined>(undefined)

watch(
  () => assets.revision,
  async () => {
    try {
      map.value = await assetApi.redisMap()
    } catch {
      // keep existing map on transient failure
    }
  },
  { immediate: true }
)

function jumpToServer(hostIp: string) {
  router.push({ name: 'assets-servers', query: { keyword: hostIp } })
}

const sharedSet = computed(
  () =>
    new Set(
      map.value.flatMap((h) =>
        h.slots.filter((s) => s.status === 'SHARED').map((s) => `${h.redisHost}:${s.db}`)
      )
    )
)

function openRedisDrawer(host?: string | null) {
  drawerHost.value = host || undefined
  drawerOpen.value = true
}
</script>

<template>
  <AssetList
    kind="services"
    footer-hint="同宿主机端口自动防冲突校验 · 点击任意 Redis DB 标签可直接打开该主机 0~15 槽位全景图"
  >
    <template #tools="{ edit }">
      <el-button size="small" :icon="Grid" @click="openRedisDrawer()">
        Redis 槽位图
      </el-button>
      <RedisSlotDrawer
        v-if="drawerOpen"
        :initial-host="drawerHost"
        @close="drawerOpen = false"
        @select-free="
          (redisHost, redisDb) => {
            drawerOpen = false
            edit({ redisHost, redisDb })
          }
        "
      />
    </template>

    <template #table="{ rows, edit, remove, canEdit, canDelete, hasActiveFilters, resetFilters }">
      <table
        class="pm-grid-table pm-table-sticky-left"
        :class="{ 'pm-table-sticky-right': canEdit || canDelete }"
        :style="{ minWidth: canEdit || canDelete ? '1066px' : '964px' }"
      >
        <colgroup>
          <col style="width: 196px" />
          <col style="width: 198px" />
          <col style="width: 82px" />
          <col style="width: 188px" />
          <col style="width: 112px" />
          <col style="width: 188px" />
          <col v-if="canEdit || canDelete" style="width: 102px" />
        </colgroup>

        <thead>
          <tr>
            <th>服务名称</th>
            <th>所属系统 / 项目</th>
            <th>环境</th>
            <th>部署宿主机</th>
            <th>服务端口</th>
            <th>Redis 配置</th>
            <th v-if="canEdit || canDelete" style="text-align: right">操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td :colspan="canEdit || canDelete ? 7 : 6" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的服务记录' : '暂无服务与端口记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit()">
                  登记第一个服务
                </el-button>
              </div>
            </td>
          </tr>

          <tr v-for="row in rows" :key="row.id" class="pm-grid-row">
            <!-- Service Name -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="asset-primary-text">{{ row.name }}</span>
                <span v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                  {{ row.remark }}
                </span>
              </div>
            </td>

            <!-- System Module & Project -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="module-text">{{ row.systemModule || '—' }}</span>
                <span v-if="row.project" class="asset-project-chip">
                  <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                  <span>{{ row.project.name }}</span>
                </span>
              </div>
            </td>

            <!-- Env -->
            <td class="pm-grid-cell">
              <span
                class="pm-pill compact-pill"
                :style="{
                  color: ENV_META[row.env as AssetEnv].color,
                  backgroundColor: ENV_META[row.env as AssetEnv].bg,
                  borderColor: ENV_META[row.env as AssetEnv].border
                }"
              >
                <span class="pm-pill-dot" :style="{ background: ENV_META[row.env as AssetEnv].dot }" />
                <span>{{ ENV_META[row.env as AssetEnv].label }}</span>
              </span>
            </td>

            <!-- Host Server -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack" :title="row.server?.purpose || row.hostIp">
                <CopyValue :value="row.hostIp" />
                <button
                  v-if="row.server?.name"
                  type="button"
                  class="server-jump-btn"
                  :title="`在服务器台账中定位 ${row.server.name} (${row.hostIp})`"
                  @click="jumpToServer(row.hostIp)"
                >
                  <span class="truncate">{{ row.server.name }}</span>
                  <el-icon :size="10" class="shrink-0"><TopRight /></el-icon>
                </button>
              </div>
            </td>

            <!-- Port -->
            <td class="pm-grid-cell">
              <span class="port-chip">
                <CopyValue :value="row.port" prefix=":" click-to-copy />
              </span>
            </td>

            <!-- Redis -->
            <td class="pm-grid-cell">
              <span v-if="!row.redisHost && row.redisDb == null" class="asset-secondary-text">—</span>
              <div v-else class="asset-cell-stack">
                <CopyValue v-if="row.redisHost" :value="row.redisHost" subtle />
                <div v-if="row.redisDb != null" class="asset-cell-row">
                  <button
                    v-if="row.redisHost"
                    type="button"
                    class="redis-db-btn font-mono-code"
                    :class="{ 'is-shared': sharedSet.has(`${row.redisHost}:${row.redisDb}`) }"
                    :title="`查看 ${row.redisHost} Redis 槽位图`"
                    @click="openRedisDrawer(row.redisHost)"
                  >
                    DB {{ row.redisDb }}
                  </button>
                  <span
                    v-else
                    class="redis-db-unlinked font-mono-code"
                    title="未关联 Redis 主机地址，无法定位槽位图"
                  >
                    DB {{ row.redisDb }}
                  </span>
                  <span
                    v-if="row.redisHost && sharedSet.has(`${row.redisHost}:${row.redisDb}`)"
                    class="shared-tag"
                    title="多个服务共同使用该 Redis 数据库序号"
                  >
                    共享
                  </span>
                </div>
              </div>
            </td>

            <!-- Actions -->
            <td v-if="canEdit || canDelete" class="pm-grid-cell" style="text-align: right">
              <div class="asset-action-group">
                <el-button v-if="canEdit" link type="primary" size="small" @click="edit(row)">编辑</el-button>
                <el-button v-if="canDelete" link type="danger" size="small" @click="remove(row)">
                  删除
                </el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </AssetList>
</template>

<style scoped>
.module-text {
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.35;
}

.compact-pill {
  padding: 1px 7px;
  font-size: 11.5px;
  line-height: 17px;
}

.port-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px 2px 8px;
  border-radius: 6px;
  background: oklch(0.97 0.008 250);
  border: 1px solid var(--border-subtle);
}

.redis-db-btn {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid #bfdbfe;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 120ms ease;
}

.redis-db-btn.is-shared {
  border-color: #fde68a;
  background: #fffbeb;
  color: #b45309;
}

.redis-db-btn:hover {
  filter: brightness(0.95);
}

.shared-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  background: #fef3c7;
  color: #92400e;
  font-size: 10.5px;
  font-weight: 600;
}

.server-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: color 120ms var(--ease-out-expo);
}

.server-jump-btn:hover {
  color: var(--brand-primary);
}

.redis-db-unlinked {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px dashed var(--border-subtle);
  background: oklch(0.97 0.004 250);
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: not-allowed;
}
</style>
