<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Connection, CopyDocument, Document, Edit, Monitor, Plus, TopRight } from '@element-plus/icons-vue'
import type {
  AssetEnv,
  AssetPanelType,
  AssetServerDTO,
  AssetServerStatus,
  AssetServiceDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { copyText } from '@/utils/clipboard'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetEditDialog from '@/components/assets/AssetEditDialog.vue'
import AssetList from '@/components/assets/AssetList.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import ExpiryBadge from '@/components/assets/ExpiryBadge.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import ServerLogDrawer from '@/components/assets/ServerLogDrawer.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'
import { ENV_META, PANEL_META, SERVER_STATUS_META, getProviderMeta } from '@/components/assets/ui'

const router = useRouter()
const auth = useAuthStore()
const assets = useAssetsStore()
const { projectColor } = useProjectColor()

const drawerVisible = ref(false)
const activeServer = ref<AssetServerDTO | null>(null)
const logDrawerVisible = ref(false)
const logServer = ref<AssetServerDTO | null>(null)
const detail = ref<Awaited<ReturnType<typeof assetApi.detail>>>()
const loadingDetail = ref(false)
const editingService = shallowRef<Record<string, unknown> | null>(null)
const editingServer = shallowRef<Record<string, unknown> | null>(null)
const copiedSshId = ref<number | null>(null)
let detailReqSeq = 0
let sshCopyTimer: ReturnType<typeof setTimeout> | undefined

const displayServer = computed(() => detail.value?.server ?? activeServer.value)

onBeforeUnmount(() => {
  if (sshCopyTimer) clearTimeout(sshCopyTimer)
})

function buildSshCommand(s: Pick<AssetServerDTO, 'sshAccount' | 'ip' | 'sshPort'>) {
  const user = s.sshAccount?.trim() || 'root'
  const portPart = s.sshPort && s.sshPort !== 22 ? ` -p ${s.sshPort}` : ''
  return `ssh ${user}@${s.ip}${portPart}`
}

async function copySshCommand(s: AssetServerDTO) {
  const cmd = buildSshCommand(s)
  try {
    await copyText(cmd)
    copiedSshId.value = s.id
    ElMessage.success(`已复制 SSH 命令：${cmd}`)
    if (sshCopyTimer) clearTimeout(sshCopyTimer)
    sshCopyTimer = setTimeout(() => {
      if (copiedSshId.value === s.id) copiedSshId.value = null
    }, 1500)
  } catch {
    ElMessage.error('浏览器未允许访问剪贴板')
  }
}

async function loadDetail(serverId: number) {
  const seq = ++detailReqSeq
  loadingDetail.value = true
  try {
    const res = await assetApi.detail(serverId)
    if (seq !== detailReqSeq) return
    detail.value = res
    activeServer.value = res.server
  } finally {
    if (seq === detailReqSeq) loadingDetail.value = false
  }
}

async function openDetail(row: AssetServerDTO) {
  activeServer.value = row
  detail.value = undefined
  drawerVisible.value = true
  await loadDetail(row.id)
}

function handleDrawerClosed() {
  detailReqSeq++
  activeServer.value = null
  detail.value = undefined
}

function openEditServer(s: AssetServerDTO) {
  editingServer.value = { ...(s as unknown as Record<string, unknown>) }
}

function openServerLogs(s: AssetServerDTO) {
  logServer.value = s
  logDrawerVisible.value = true
}

watch(
  () => assets.revision,
  async () => {
    const id = detail.value?.server.id ?? activeServer.value?.id
    if (drawerVisible.value && id) {
      await loadDetail(id)
    }
  }
)

function openCreateService() {
  const s = displayServer.value
  if (!s) return
  editingService.value = {
    serverId: s.id,
    hostIp: s.ip,
    env: s.env === 'GRAY' ? 'PROD' : s.env,
    projectId: s.projectId ?? undefined
  }
}

function openEditService(svc: AssetServiceDTO) {
  editingService.value = { ...(svc as unknown as Record<string, unknown>) }
}

async function removeService(svc: AssetServiceDTO) {
  try {
    await ElMessageBox.confirm(`确认删除服务「${svc.name}」（端口 ${svc.port}）吗？`, '删除部署服务', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }
  await assetApi.remove('services', svc.id)
  ElMessage.success('部署服务已删除')
  await assets.changed()
}

function jumpToServicesLedger(hostIp: string) {
  drawerVisible.value = false
  router.push({ name: 'assets-services', query: { hostIp } })
}
</script>

<template>
  <AssetList
    kind="servers"
    footer-hint="点击服务器名称或「部署服务」数量可查看并维护宿主机上的服务与端口 · 密码经 AES-256 加密托管"
  >
    <template #table="{ rows, edit, remove, canEdit, hasActiveFilters, resetFilters }">
      <table
        class="pm-grid-table pm-table-sticky-left pm-table-sticky-right"
        :style="{ minWidth: canEdit ? '1090px' : '1020px' }"
      >
        <colgroup>
          <col style="width: 180px" />
          <col style="width: 184px" />
          <col style="width: 138px" />
          <col style="width: 192px" />
          <col style="width: 176px" />
          <col style="width: 82px" />
          <col :style="{ width: canEdit ? '138px' : '74px' }" />
        </colgroup>

        <thead>
          <tr>
            <th>服务器 / 归属</th>
            <th>IP 地址 / 环境</th>
            <th>到期时间</th>
            <th>SSH 凭据</th>
            <th>运维面板</th>
            <th style="text-align: center">部署服务</th>
            <th>操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td colspan="7" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的服务器' : '暂无服务器记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit()">
                  新增第一台服务器
                </el-button>
              </div>
            </td>
          </tr>

          <tr
            v-for="row in rows"
            :key="row.id"
            class="pm-grid-row"
            :class="{ 'asset-row-muted': row.status === 'DEPRECATED' }"
          >
            <!-- Server Identity -->
            <td class="pm-grid-cell server-identity">
              <div class="asset-cell-stack">
                <div class="asset-cell-row">
                  <button
                    type="button"
                    class="server-name-btn"
                    title="点击查看服务器详情与部署服务"
                    @click="openDetail(row)"
                  >
                    {{ row.name }}
                  </button>
                </div>
                <div class="asset-cell-row">
                  <span
                    class="vendor-tag"
                    :style="{
                      color: getProviderMeta(row.provider).color,
                      backgroundColor: getProviderMeta(row.provider).bg,
                      borderColor: getProviderMeta(row.provider).border
                    }"
                  >
                    {{ row.provider }}
                  </span>
                  <span v-if="row.project" class="asset-project-chip">
                    <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                    <span>{{ row.project.name }}</span>
                  </span>
                </div>
                <div
                  v-if="row.purpose && row.purpose.trim() !== row.name.trim()"
                  class="asset-secondary-text truncate"
                  :title="row.purpose"
                >
                  {{ row.purpose }}
                </div>
              </div>
            </td>

            <!-- IP & Env & Status -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <CopyValue :value="row.ip" />
                <div v-if="row.internalIp" class="asset-cell-row">
                  <span class="text-[10px] px-1 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                    内网
                  </span>
                  <CopyValue :value="row.internalIp" subtle />
                </div>
                <div class="asset-cell-row">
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
                  <span
                    class="status-text"
                    :style="{ color: SERVER_STATUS_META[row.status as AssetServerStatus].color }"
                  >
                    <span
                      class="status-dot"
                      :style="{ background: SERVER_STATUS_META[row.status as AssetServerStatus].dot }"
                    />
                    <span>{{ SERVER_STATUS_META[row.status as AssetServerStatus].label }}</span>
                  </span>
                </div>
              </div>
            </td>

            <!-- Expiry -->
            <td class="pm-grid-cell">
              <ExpiryBadge :state="row.expireUrgency" :days="row.daysToExpire" :date="row.expireAt" />
            </td>

            <!-- SSH -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <div class="ssh-line font-mono-code">
                  <CopyValue v-if="row.sshAccount" :value="row.sshAccount" subtle />
                  <span v-else class="text-slate-400">—</span>
                  <span class="ssh-port">:{{ row.sshPort }}</span>
                  <button
                    type="button"
                    class="ssh-cmd-btn"
                    :class="{ 'is-copied': copiedSshId === row.id }"
                    :title="`复制命令：${buildSshCommand(row)}`"
                    @click.stop="copySshCommand(row)"
                  >
                    <el-icon :size="11">
                      <Check v-if="copiedSshId === row.id" />
                      <CopyDocument v-else />
                    </el-icon>
                    <span>ssh</span>
                  </button>
                </div>
                <SecretCell
                  :key="`ssh-${row.id}`"
                  kind="servers"
                  :id="row.id"
                  field="sshPassword"
                  :mask="row.sshPasswordMask"
                />
              </div>
            </td>

            <!-- Panel -->
            <td class="pm-grid-cell">
              <div v-if="row.panelType === 'NONE' && !row.panelUrl" class="asset-secondary-text">—</div>
              <div v-else class="asset-cell-stack">
                <div class="asset-cell-row">
                  <a
                    v-if="row.panelUrl"
                    :href="row.panelUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="panel-link"
                    :style="{
                      color: PANEL_META[row.panelType as AssetPanelType].color,
                      backgroundColor: PANEL_META[row.panelType as AssetPanelType].bg,
                      borderColor: PANEL_META[row.panelType as AssetPanelType].border
                    }"
                    :title="row.panelUrl"
                  >
                    <span>{{ PANEL_META[row.panelType as AssetPanelType].label }}</span>
                    <el-icon :size="11"><TopRight /></el-icon>
                  </a>
                  <span
                    v-else
                    class="vendor-tag"
                    :style="{
                      color: PANEL_META[row.panelType as AssetPanelType].color,
                      backgroundColor: PANEL_META[row.panelType as AssetPanelType].bg,
                      borderColor: PANEL_META[row.panelType as AssetPanelType].border
                    }"
                  >
                    {{ PANEL_META[row.panelType as AssetPanelType].label }}
                  </span>
                  <CopyValue v-if="row.panelAccount" :value="row.panelAccount" subtle />
                </div>
                <SecretCell
                  :key="`panel-${row.id}`"
                  kind="servers"
                  :id="row.id"
                  field="panelPassword"
                  :mask="row.panelPasswordMask"
                />
              </div>
            </td>

            <!-- Service Count -->
            <td class="pm-grid-cell" style="text-align: center">
              <button
                type="button"
                class="svc-count-btn font-mono-code"
                :class="{ 'has-services': row.serviceCount > 0 }"
                :title="
                  row.serviceCount > 0
                    ? `点击查看或维护 ${row.ip} 上部署的 ${row.serviceCount} 个服务`
                    : `点击为 ${row.ip} 登记部署服务`
                "
                @click="openDetail(row)"
              >
                {{ row.serviceCount }}
              </button>
            </td>

            <!-- Actions -->
            <td class="pm-grid-cell">
              <div class="asset-action-group">
                <el-button
                  v-if="auth.can('asset:server:logs') && row.status !== 'DEPRECATED'"
                  link
                  type="primary"
                  size="small"
                  @click="openServerLogs(row)"
                >
                  日志
                </el-button>
                <el-button v-if="canEdit" link type="primary" size="small" @click="edit(row)">编辑</el-button>
                <el-button v-if="canEdit" link type="danger" size="small" @click="remove(row)">删除</el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </AssetList>

  <!-- Server Detail Drawer -->
  <AppDrawer
    v-model="drawerVisible"
    size="lg"
    :destroy-on-close="false"
    @closed="handleDrawerClosed"
  >
    <template #header>
      <div v-if="displayServer" class="drawer-head-wrap">
        <div class="drawer-head">
          <div class="drawer-title-row">
            <el-icon :size="16" class="text-blue-600"><Monitor /></el-icon>
            <span class="drawer-title">{{ displayServer.name }}</span>
            <span
              class="pm-pill compact-pill"
              :style="{
                color: ENV_META[displayServer.env].color,
                backgroundColor: ENV_META[displayServer.env].bg,
                borderColor: ENV_META[displayServer.env].border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: ENV_META[displayServer.env].dot }" />
              <span>{{ ENV_META[displayServer.env].label }}</span>
            </span>
            <span
              class="vendor-tag"
              :style="{
                color: getProviderMeta(displayServer.provider).color,
                backgroundColor: getProviderMeta(displayServer.provider).bg,
                borderColor: getProviderMeta(displayServer.provider).border
              }"
            >
              {{ displayServer.provider }}
            </span>
          </div>
          <div class="drawer-sub">
            <CopyValue :value="displayServer.ip" subtle click-to-copy />
            <span v-if="displayServer.purpose" class="drawer-sub-sep">·</span>
            <span v-if="displayServer.purpose">{{ displayServer.purpose }}</span>
          </div>
        </div>
        <div class="drawer-head-actions">
          <el-button
            v-if="auth.can('asset:server:logs') && displayServer.status !== 'DEPRECATED'"
            size="small"
            type="success"
            plain
            :icon="Document"
            @click="openServerLogs(displayServer)"
          >
            查看日志
          </el-button>
          <el-button
            size="small"
            plain
            :type="copiedSshId === displayServer.id ? 'success' : 'default'"
            :icon="copiedSshId === displayServer.id ? Check : CopyDocument"
            :title="buildSshCommand(displayServer)"
            @click="copySshCommand(displayServer)"
          >
            {{ copiedSshId === displayServer.id ? '已复制 SSH' : '复制 SSH 命令' }}
          </el-button>
          <el-button
            v-if="auth.can('asset:server:manage')"
            size="small"
            type="primary"
            plain
            :icon="Edit"
            @click="openEditServer(displayServer)"
          >
            编辑主机
          </el-button>
        </div>
      </div>
    </template>

    <div v-if="displayServer" class="detail-body">
      <!-- Structured Info Grid -->
      <div class="detail-grid">
        <div class="detail-cell">
          <div class="detail-label">SSH 登录凭据</div>
          <div class="detail-val-stack">
            <div class="ssh-line font-mono-code">
              <CopyValue v-if="displayServer.sshAccount" :value="displayServer.sshAccount" subtle />
              <span v-else class="text-slate-400">—</span>
              <span class="ssh-port">:{{ displayServer.sshPort }}</span>
            </div>
            <SecretCell
              :key="`detail-ssh-${displayServer.id}`"
              kind="servers"
              :id="displayServer.id"
              field="sshPassword"
              :mask="displayServer.sshPasswordMask"
            />
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">运维面板入口</div>
          <div class="detail-val-stack">
            <div class="asset-cell-row">
              <a
                v-if="displayServer.panelUrl"
                :href="displayServer.panelUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="panel-link"
                :style="{
                  color: PANEL_META[displayServer.panelType].color,
                  backgroundColor: PANEL_META[displayServer.panelType].bg,
                  borderColor: PANEL_META[displayServer.panelType].border
                }"
              >
                <span>打开 {{ PANEL_META[displayServer.panelType].label }}</span>
                <el-icon :size="11"><TopRight /></el-icon>
              </a>
              <span v-else class="text-xs text-slate-400">无面板</span>
              <CopyValue v-if="displayServer.panelAccount" :value="displayServer.panelAccount" subtle />
            </div>
            <SecretCell
              v-if="displayServer.panelType !== 'NONE' || displayServer.panelUrl"
              :key="`detail-panel-${displayServer.id}`"
              kind="servers"
              :id="displayServer.id"
              field="panelPassword"
              :mask="displayServer.panelPasswordMask"
            />
          </div>
        </div>

        <div class="detail-cell">
          <div class="detail-label">服务器到期状态</div>
          <ExpiryBadge
            :state="displayServer.expireUrgency"
            :days="displayServer.daysToExpire"
            :date="displayServer.expireAt"
          />
        </div>

        <div class="detail-cell">
          <div class="detail-label">归属项目 / 云账号</div>
          <div class="detail-val-stack">
            <span v-if="displayServer.project" class="asset-project-chip">
              <span
                class="asset-project-dot"
                :style="{ background: projectColor(displayServer.project.id) }"
              />
              <span class="font-medium text-slate-800">{{ displayServer.project.name }}</span>
            </span>
            <span v-else class="text-xs text-slate-400">未关联项目</span>
            <span v-if="displayServer.cloudAccount" class="text-xs text-slate-500">
              云账号：{{ displayServer.cloudAccount.entityName }}
              <span class="font-mono-code text-slate-400">({{ displayServer.cloudAccount.account }})</span>
            </span>
          </div>
        </div>
      </div>

      <!-- Deployed Services Section -->
      <div class="detail-services">
        <div class="detail-sec-head">
          <div class="detail-sec-title">
            <el-icon :size="15" class="text-slate-500"><Connection /></el-icon>
            <span>宿主机已部署服务</span>
            <span class="detail-sec-count font-mono-code">
              {{ detail ? detail.services.length : displayServer.serviceCount }}
            </span>
          </div>
          <div class="detail-sec-actions">
            <el-button
              v-if="auth.can('asset:service:view')"
              size="small"
              link
              type="primary"
              @click="jumpToServicesLedger(displayServer.ip)"
            >
              <span>在服务台账中查看</span>
              <el-icon class="ml-0.5" :size="12"><TopRight /></el-icon>
            </el-button>
            <el-button
              v-if="auth.can('asset:service:manage')"
              size="small"
              type="primary"
              :icon="Plus"
              @click="openCreateService"
            >
              新增服务
            </el-button>
          </div>
        </div>

        <div v-if="loadingDetail && !detail" class="detail-table-wrap p-4">
          <el-skeleton :rows="4" animated />
        </div>

        <div v-else-if="detail" class="detail-table-wrap">
          <table class="pm-grid-table" style="min-width: 672px">
            <colgroup>
              <col style="width: 164px" />
              <col style="width: 140px" />
              <col style="width: 72px" />
              <col style="width: 100px" />
              <col style="width: 96px" />
              <col style="width: 100px" />
            </colgroup>
            <thead>
              <tr>
                <th>服务名称</th>
                <th>所属模块</th>
                <th>环境</th>
                <th>服务端口</th>
                <th>Redis 库</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="detail.services.length === 0">
                <td colspan="6" class="asset-empty-td" style="padding: 36px 16px">
                  <div class="text-xs text-slate-500">该服务器暂未登记后端服务端口</div>
                  <div v-if="auth.can('asset:service:manage')" class="mt-2.5">
                    <el-button size="small" type="primary" :icon="Plus" @click="openCreateService">
                      为当前主机登记服务
                    </el-button>
                  </div>
                </td>
              </tr>
              <tr v-for="svc in detail.services" :key="svc.id" class="pm-grid-row">
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span class="text-xs font-semibold text-slate-800">{{ svc.name }}</span>
                    <span v-if="svc.remark" class="asset-secondary-text truncate" :title="svc.remark">
                      {{ svc.remark }}
                    </span>
                  </div>
                </td>
                <td class="pm-grid-cell">
                  <span class="text-xs text-slate-600">{{ svc.systemModule || '—' }}</span>
                </td>
                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: ENV_META[svc.env].color,
                      backgroundColor: ENV_META[svc.env].bg,
                      borderColor: ENV_META[svc.env].border
                    }"
                  >
                    {{ ENV_META[svc.env].label }}
                  </span>
                </td>
                <td class="pm-grid-cell">
                  <CopyValue :value="svc.port" prefix=":" />
                </td>
                <td class="pm-grid-cell">
                  <span
                    v-if="svc.redisDb != null"
                    class="redis-db-pill font-mono-code"
                    :title="svc.redisHost ? `Redis 主机：${svc.redisHost}` : undefined"
                  >
                    DB {{ svc.redisDb }}
                  </span>
                  <span v-else class="text-xs text-slate-400">—</span>
                </td>
                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button
                      v-if="auth.can('asset:service:manage')"
                      link
                      type="primary"
                      size="small"
                      @click="openEditService(svc)"
                    >
                      编辑
                    </el-button>
                    <el-button
                      v-if="auth.can('asset:service:delete')"
                      link
                      type="danger"
                      size="small"
                      @click="removeService(svc)"
                    >
                      删除
                    </el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </AppDrawer>

  <AssetEditDialog
    v-if="editingService"
    kind="services"
    :initial="editingService"
    @close="editingService = null"
  />
  <AssetEditDialog
    v-if="editingServer"
    kind="servers"
    :initial="editingServer"
    @close="editingServer = null"
  />
  <ServerLogDrawer v-model="logDrawerVisible" :server="logServer" />
</template>

<style scoped>
.server-identity {
  overflow-wrap: anywhere;
}

.server-name-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  line-height: 1.35;
  transition: color 120ms var(--ease-out-expo);
}

.server-name-btn:hover {
  color: var(--brand-primary);
}

.vendor-tag {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  height: 18px;
  border-radius: 4px;
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}

.compact-pill {
  padding: 1px 7px;
  font-size: 11.5px;
  line-height: 17px;
}

.status-text {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 500;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.ssh-line {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}

.ssh-port {
  color: var(--text-muted);
}

.ssh-cmd-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 18px;
  margin-left: 3px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.975 0.006 250);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 10.5px;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo);
}

.ssh-cmd-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.ssh-cmd-btn.is-copied {
  border-color: #86efac;
  background: #f0fdf4;
  color: #16a34a;
}

.drawer-head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  flex-wrap: wrap;
}

.drawer-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.panel-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  height: 20px;
  border-radius: 5px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  transition: filter 120ms ease;
}

.panel-link:hover {
  filter: brightness(0.95);
}

.panel-acc {
  font-size: 11.5px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 86px;
}

.svc-count-btn {
  min-width: 30px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.97 0.006 250);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.svc-count-btn.has-services {
  background: var(--brand-soft);
  border-color: oklch(0.82 0.08 258);
  color: var(--brand-primary);
}

.svc-count-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

/* Detail Drawer */
.drawer-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.drawer-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.drawer-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.drawer-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.drawer-sub-sep {
  opacity: 0.45;
}

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.detail-cell {
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.detail-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.detail-val-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}

.detail-services {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.detail-sec-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.detail-sec-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.detail-sec-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.detail-sec-count {
  font-size: 11.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.detail-table-wrap {
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface-card);
}

.redis-db-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
}
</style>
