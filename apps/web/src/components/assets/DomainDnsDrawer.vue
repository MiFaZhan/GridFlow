<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  CircleCheck,
  Connection,
  Lock,
  Plus,
  Refresh,
  Search,
  Warning
} from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import {
  DNS_RECORD_LINE_OPTIONS,
  DNS_RECORD_TYPE_LIST,
  type AssetDomainDTO,
  type AssetServerDTO,
  type DnsRecordDTO,
  type DnsRecordProbeResultDTO,
  type DomainNsCheckResultDTO
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useProjectColor } from '@/composables/useProjectColor'
import CopyValue from './CopyValue.vue'
import DnsRecordDialog from './DnsRecordDialog.vue'
import AppDrawer from '@/components/common/AppDrawer.vue'
import { DOMAIN_SOURCE_META, ENV_META, getDnsTypeMeta, getSubjectPalette } from './ui'

const props = defineProps<{
  domain: AssetDomainDTO
}>()

const emit = defineEmits<{
  close: []
  updated: []
}>()

const currentDomain = ref<AssetDomainDTO>(props.domain)
const records = ref<DnsRecordDTO[]>([])
const total = ref(0)
const loading = ref(false)
const loadError = ref('')

const servers = ref<AssetServerDTO[]>([])
const filters = reactive({
  keyword: '',
  type: '' as string,
  status: '' as '' | 'ENABLE' | 'DISABLE'
})

// NS verification state
const nsChecking = ref(false)
const nsResult = ref<DomainNsCheckResultDTO | null>(null)

// Per-record public DNS probe state
const probingId = ref<string | null>(null)
const probeMap = reactive<Record<string, DnsRecordProbeResultDTO>>({})

// Create / edit record dialog
const dialogVisible = ref(false)
const editingRecord = ref<DnsRecordDTO | null>(null)
const mutatingId = ref<string | null>(null)

const auth = useAuthStore()
const { projectColor } = useProjectColor()
const canManageDns = computed(() => auth.can('asset:dns:manage'))

const linkedProjects = computed(() =>
  currentDomain.value.projects?.length
    ? currentDomain.value.projects
    : currentDomain.value.project
      ? [currentDomain.value.project]
      : []
)

const subjectName = computed(() => currentDomain.value.cloudAccount?.entityName || '手工登记')
const subjectPalette = computed(() =>
  getSubjectPalette(currentDomain.value.cloudAccountId, subjectName.value)
)
const isReadOnly = computed(() => currentDomain.value.effectiveReadOnly || !canManageDns.value)
const readOnlyReason = computed(() => {
  if (!canManageDns.value) {
    return '当前账号仅具备域名与解析查看权，如需新增、修改或启停线上 DNS 解析，请联系管理员授予「操作阿里云 DNS 解析」权限'
  }
  if (currentDomain.value.cloudAccount?.apiDnsReadOnly) {
    return `所属主体「${subjectName.value}」已开启主体级 DNS 只读保护锁，如需修改请先由具备云账号管理权限者解锁`
  }
  if (currentDomain.value.isReadOnly) {
    return `当前域名 ${currentDomain.value.domainName} 已开启单域名只读保护锁，如需修改请先由具备域名管理权限者解锁`
  }
  return ''
})

const lineLabelMap = Object.fromEntries(DNS_RECORD_LINE_OPTIONS.map((o) => [o.value, o.label]))

function formatLine(line: string) {
  return lineLabelMap[line] ?? line
}

function formatTtl(ttl: number) {
  if (ttl < 60) return `${ttl} 秒`
  if (ttl < 3600) return `${Math.round(ttl / 60)} 分钟 (${ttl}s)`
  if (ttl < 86400) return `${(ttl / 3600).toFixed(ttl % 3600 === 0 ? 0 : 1)} 小时`
  return `${Math.round(ttl / 86400)} 天`
}

let fetchSeq = 0

async function fetchRecords() {
  const seq = ++fetchSeq
  loading.value = true
  loadError.value = ''
  try {
    const res = await assetApi.listDnsRecords(currentDomain.value.id, {
      keyword: filters.keyword.trim() || undefined,
      type: filters.type || undefined,
      status: filters.status || undefined,
      page: 1,
      pageSize: 500
    })
    if (seq === fetchSeq) {
      currentDomain.value = res.domain
      records.value = res.items
      total.value = res.total
    }
  } catch (e) {
    if (seq === fetchSeq) {
      loadError.value = isAxiosError(e)
        ? e.response?.data?.message || '拉取阿里云解析记录失败'
        : '拉取阿里云解析记录失败'
    }
  } finally {
    if (seq === fetchSeq) loading.value = false
  }
}

async function runNsCheck(showToast = false) {
  nsChecking.value = true
  try {
    const res = await assetApi.checkDomainNs(currentDomain.value.id, { silentError: !showToast })
    nsResult.value = res
    if (showToast) {
      if (res.status === 'MATCH') ElMessage.success(res.message)
      else if (res.status === 'MISMATCH') ElMessage.warning(res.message)
      else ElMessage.info(res.message)
    }
  } catch {
    // when showToast is true, error toast is already handled by api interceptor
  } finally {
    nsChecking.value = false
  }
}

async function handleProbe(rec: DnsRecordDTO) {
  if (probingId.value) return
  probingId.value = rec.recordId
  try {
    const res = await assetApi.probeDnsRecord(currentDomain.value.id, {
      rr: rec.rr,
      type: rec.type,
      value: rec.value,
      priority: rec.priority
    })
    probeMap[rec.recordId] = res
  } catch {
    // error toast handled by api interceptor
  } finally {
    probingId.value = null
  }
}

function openCreate() {
  editingRecord.value = null
  dialogVisible.value = true
}

function openEdit(rec: DnsRecordDTO) {
  editingRecord.value = rec
  dialogVisible.value = true
}

async function handleToggleStatus(rec: DnsRecordDTO) {
  const nextStatus = rec.status === 'ENABLE' ? 'DISABLE' : 'ENABLE'
  const verb = nextStatus === 'DISABLE' ? '暂停' : '启用'
  try {
    await ElMessageBox.confirm(
      `所属主体：【${subjectName.value}】\n目标域名：${rec.fullDomain}\n记录内容：${rec.type}  ${rec.value}\n\n确认${verb}该条解析记录吗？${nextStatus === 'DISABLE' ? '暂停后公网将不再返回此记录。' : ''}`,
      `${verb}解析记录`,
      {
        type: nextStatus === 'DISABLE' ? 'warning' : 'info',
        confirmButtonText: `确认${verb}`,
        cancelButtonText: '取消',
        customStyle: { whiteSpace: 'pre-line' }
      }
    )
  } catch {
    return
  }

  mutatingId.value = rec.recordId
  try {
    await assetApi.setDnsRecordStatus(currentDomain.value.id, rec.recordId, nextStatus)
    ElMessage.success(`已${verb} ${rec.fullDomain}`)
    await fetchRecords()
    emit('updated')
  } finally {
    mutatingId.value = null
  }
}

async function handleDelete(rec: DnsRecordDTO) {
  try {
    await ElMessageBox.confirm(
      `所属主体：【${subjectName.value}】\n目标域名：${rec.fullDomain}\n记录内容：${rec.type}  ${rec.value}  (TTL ${rec.ttl})\n\n删除操作将立即同步到阿里云云解析且不可撤销（审计日志会保留原记录快照），确认删除吗？`,
      '高危操作：删除解析记录',
      {
        type: 'warning',
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
        customStyle: { whiteSpace: 'pre-line' }
      }
    )
  } catch {
    return
  }

  mutatingId.value = rec.recordId
  try {
    await assetApi.deleteDnsRecord(currentDomain.value.id, rec.recordId)
    delete probeMap[rec.recordId]
    ElMessage.success(`已从阿里云删除 ${rec.fullDomain}`)
    await fetchRecords()
    emit('updated')
  } finally {
    mutatingId.value = null
  }
}

async function handleRecordSaved() {
  await fetchRecords()
  emit('updated')
}

watch(
  () => [filters.keyword, filters.type, filters.status],
  (_v, _o, onCleanup) => {
    const timer = setTimeout(() => {
      fetchRecords()
    }, 180)
    onCleanup(() => clearTimeout(timer))
  }
)

onMounted(async () => {
  void runNsCheck(false)
  const tasks: Array<Promise<unknown>> = [fetchRecords()]
  if (auth.can('asset:server:view')) {
    tasks.push(
      assetApi
        .list('servers')
        .then((list) => {
          servers.value = list.filter((s) => s.status !== 'DEPRECATED')
        })
        .catch(() => {})
    )
  }
  await Promise.all(tasks)
})
</script>

<template>
  <AppDrawer
    :model-value="true"
    size="xl"
    drawer-class="dns-wide-drawer"
    @closed="emit('close')"
  >
    <template #header>
      <div class="drawer-head">
        <div class="head-left">
          <div class="head-title-row">
            <span
              class="pm-pill subject-badge"
              :style="{
                color: subjectPalette.color,
                backgroundColor: subjectPalette.bg,
                borderColor: subjectPalette.border
              }"
            >
              <span class="pm-pill-dot" :style="{ background: subjectPalette.dot }" />
              <span>主体：{{ subjectName }}</span>
            </span>

            <span class="domain-title font-mono-code">{{ currentDomain.domainName }}</span>

            <span
              class="pm-pill compact-pill"
              :style="{
                color: DOMAIN_SOURCE_META[currentDomain.source].color,
                backgroundColor: DOMAIN_SOURCE_META[currentDomain.source].bg,
                borderColor: DOMAIN_SOURCE_META[currentDomain.source].border
              }"
            >
              {{ DOMAIN_SOURCE_META[currentDomain.source].label }}
            </span>

            <span v-if="isReadOnly" class="lock-badge">
              <el-icon :size="12"><Lock /></el-icon>
              <span>只读锁定</span>
            </span>

            <span v-if="currentDomain.isMultiAccount" class="multi-badge">
              <el-icon :size="12"><Warning /></el-icon>
              <span>跨主体同名</span>
            </span>
          </div>

          <div class="head-sub-row">
            <span>阿里云实时解析管理 · 共 <strong class="font-mono-code">{{ total }}</strong> 条记录</span>
            <span v-if="currentDomain.versionCode" class="sep">·</span>
            <span v-if="currentDomain.versionCode">{{ currentDomain.versionCode }}</span>
            <span v-if="linkedProjects.length > 0" class="sep">·</span>
            <span v-if="linkedProjects.length > 0" class="drawer-projects">
              <span>关联项目：</span>
              <span v-for="proj in linkedProjects" :key="proj.id" class="drawer-project-chip">
                <span class="asset-project-dot" :style="{ background: projectColor(proj.id) }" />
                <span>{{ proj.name }}</span>
              </span>
            </span>
            <span v-if="nsResult" class="sep">·</span>
            <span
              v-if="nsResult"
              class="ns-inline-chip"
              :class="`is-${nsResult.status.toLowerCase()}`"
              :title="`公网 NS：${nsResult.actualNs.join(', ') || '无'} | 阿里云分配：${nsResult.expectedNs.join(', ') || '未知'}`"
            >
              <el-icon :size="12">
                <CircleCheck v-if="nsResult.status === 'MATCH'" />
                <Warning v-else />
              </el-icon>
              <span>{{
                nsResult.status === 'MATCH'
                  ? '公网 NS 生效中'
                  : nsResult.status === 'MISMATCH'
                    ? '公网 NS 未指向此主体'
                    : nsResult.status === 'UNCONFIGURED'
                      ? 'NS 未比对'
                      : 'NS 校验异常'
              }}</span>
            </span>
          </div>
        </div>

        <div class="head-actions">
          <el-button size="small" :icon="Connection" :loading="nsChecking" @click="runNsCheck(true)">
            NS 归属校验
          </el-button>
          <el-button size="small" :icon="Refresh" :loading="loading" @click="fetchRecords">
            刷新实时记录
          </el-button>
          <el-button
            size="small"
            type="primary"
            :icon="Plus"
            :disabled="isReadOnly || !currentDomain.canManageRecords"
            @click="openCreate"
          >
            新增解析记录
          </el-button>
        </div>
      </div>
    </template>

    <div class="drawer-body">
      <!-- NS Mismatch Warning Banner -->
      <div v-if="nsResult && nsResult.status === 'MISMATCH'" class="banner-warn">
        <el-icon :size="16" class="shrink-0 mt-0.5"><Warning /></el-icon>
        <div class="banner-content">
          <div class="banner-title">注意：当前域名公网实际 NS 未指向主体「{{ subjectName }}」，在此修改解析可能不会生效！</div>
          <div class="banner-detail font-mono-code">
            <span>阿里云分配 NS：{{ nsResult.expectedNs.join(' , ') }}</span>
            <span class="mx-2">|</span>
            <span>当前公网实际 NS：{{ nsResult.actualNs.join(' , ') || '未查到' }}</span>
          </div>
        </div>
      </div>

      <!-- Read-only Lock Banner -->
      <div v-if="isReadOnly" class="banner-lock">
        <el-icon :size="15" class="shrink-0"><Lock /></el-icon>
        <span>{{ readOnlyReason }}</span>
      </div>

      <!-- Filter Bar -->
      <div class="records-filter">
        <el-input
          v-model="filters.keyword"
          size="small"
          clearable
          :prefix-icon="Search"
          placeholder="搜索主机记录 (RR)、记录值..."
          style="width: 240px"
        />

        <el-select v-model="filters.type" size="small" clearable placeholder="全部类型" style="width: 120px">
          <el-option v-for="t in DNS_RECORD_TYPE_LIST" :key="t" :label="t" :value="t" />
        </el-select>

        <el-select v-model="filters.status" size="small" clearable placeholder="全部状态" style="width: 112px">
          <el-option label="已启用" value="ENABLE" />
          <el-option label="已暂停" value="DISABLE" />
        </el-select>

        <span class="records-count font-mono-code">
          展示 {{ records.length }} / {{ total }} 条
        </span>
      </div>

      <!-- Error State -->
      <el-alert v-if="loadError" :title="loadError" type="error" show-icon :closable="false" />

      <!-- Records Table -->
      <div class="records-table-card">
        <div v-if="loading && records.length === 0" class="p-6">
          <el-skeleton :rows="8" animated />
        </div>

        <div v-else class="records-scroll" :class="{ 'is-dimmed': loading }">
          <table class="pm-grid-table pm-table-sticky-left pm-table-sticky-right" style="min-width: 1104px">
            <colgroup>
              <col style="width: 210px" />
              <col style="width: 82px" />
              <col style="width: 250px" />
              <col style="width: 146px" />
              <col style="width: 82px" />
              <col style="width: 138px" />
              <col style="width: 196px" />
            </colgroup>
            <thead>
              <tr>
                <th>主机记录 / 完整域名</th>
                <th>类型</th>
                <th>记录值 / 匹配服务器</th>
                <th>线路 / TTL</th>
                <th>状态</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="records.length === 0">
                <td colspan="7" class="asset-empty-td">
                  <div class="text-sm text-slate-500">
                    {{
                      filters.keyword || filters.type || filters.status
                        ? '当前筛选条件下暂无匹配的解析记录'
                        : '该域名在阿里云云解析中暂无解析记录'
                    }}
                  </div>
                </td>
              </tr>

              <tr
                v-for="rec in records"
                :key="rec.recordId"
                class="pm-grid-row"
                :class="{ 'is-paused': rec.status === 'DISABLE' }"
              >
                <!-- RR & Full Domain -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <div class="rr-line font-mono-code">{{ rec.rr }}</div>
                    <CopyValue :value="rec.fullDomain" subtle />
                  </div>
                </td>

                <!-- Type -->
                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill font-mono-code"
                    :style="{
                      color: getDnsTypeMeta(rec.type).color,
                      backgroundColor: getDnsTypeMeta(rec.type).bg,
                      borderColor: getDnsTypeMeta(rec.type).border
                    }"
                  >
                    {{ getDnsTypeMeta(rec.type).label }}
                  </span>
                </td>

                <!-- Value & Matched Server & Probe Feedback -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <CopyValue :value="rec.value" />
                    <div v-if="rec.matchedServer" class="matched-server-row">
                      <span
                        class="srv-env-tag"
                        :style="{
                          color: ENV_META[rec.matchedServer.env].color,
                          backgroundColor: ENV_META[rec.matchedServer.env].bg,
                          borderColor: ENV_META[rec.matchedServer.env].border
                        }"
                      >
                        {{ ENV_META[rec.matchedServer.env].label }}
                      </span>
                      <span class="srv-name truncate" :title="rec.matchedServer.purpose">
                        {{ rec.matchedServer.name }}
                      </span>
                    </div>

                    <!-- Inline Probe Result -->
                    <div
                      v-if="probeMap[rec.recordId]"
                      class="probe-inline"
                      :class="`probe-${probeMap[rec.recordId].status.toLowerCase()}`"
                      :title="probeMap[rec.recordId].message"
                    >
                      <span class="probe-status">
                        {{
                          probeMap[rec.recordId].status === 'MATCHED'
                            ? '公网已生效'
                            : probeMap[rec.recordId].status === 'MISMATCH'
                              ? '公网值不一致'
                              : probeMap[rec.recordId].status === 'NOT_FOUND'
                                ? '公网暂未查到'
                                : probeMap[rec.recordId].status === 'UNSUPPORTED'
                                  ? '需浏览器验证'
                                  : '探活异常'
                        }}
                      </span>
                      <span v-if="probeMap[rec.recordId].actualValues.length" class="font-mono-code truncate">
                        → {{ probeMap[rec.recordId].actualValues.join(', ') }}
                      </span>
                      <span class="probe-ms font-mono-code">{{ probeMap[rec.recordId].latencyMs }}ms</span>
                    </div>
                  </div>
                </td>

                <!-- Line & TTL & Priority -->
                <td class="pm-grid-cell">
                  <div class="asset-cell-stack">
                    <span class="text-xs text-slate-700">{{ formatLine(rec.line) }}</span>
                    <span class="asset-secondary-text font-mono-code">
                      {{ formatTtl(rec.ttl) }}
                      <template v-if="rec.type === 'MX' && rec.priority != null"> · MX {{ rec.priority }}</template>
                    </span>
                  </div>
                </td>

                <!-- Status -->
                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="
                      rec.status === 'ENABLE'
                        ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                        : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                    "
                  >
                    <span
                      class="pm-pill-dot"
                      :style="{ background: rec.status === 'ENABLE' ? '#16a34a' : '#94a3b8' }"
                    />
                    <span>{{ rec.status === 'ENABLE' ? '启用' : '暂停' }}</span>
                  </span>
                </td>

                <!-- Remark -->
                <td class="pm-grid-cell">
                  <span v-if="rec.remark" class="text-xs text-slate-600 break-words">{{ rec.remark }}</span>
                  <span v-else class="asset-secondary-text">—</span>
                </td>

                <!-- Actions -->
                <td class="pm-grid-cell">
                  <div class="asset-action-group">
                    <el-button
                      link
                      type="primary"
                      size="small"
                      :loading="probingId === rec.recordId"
                      title="通过阿里云公共 DNS 实时检测该记录公网生效情况"
                      @click="handleProbe(rec)"
                    >
                      探活
                    </el-button>
                    <el-button
                      link
                      type="primary"
                      size="small"
                      :disabled="isReadOnly || rec.locked"
                      @click="openEdit(rec)"
                    >
                      编辑
                    </el-button>
                    <el-button
                      link
                      :type="rec.status === 'ENABLE' ? 'warning' : 'success'"
                      size="small"
                      :disabled="isReadOnly || rec.locked"
                      :loading="mutatingId === rec.recordId"
                      @click="handleToggleStatus(rec)"
                    >
                      {{ rec.status === 'ENABLE' ? '暂停' : '启用' }}
                    </el-button>
                    <el-button
                      link
                      type="danger"
                      size="small"
                      :disabled="isReadOnly || rec.locked"
                      :loading="mutatingId === rec.recordId"
                      @click="handleDelete(rec)"
                    >
                      删除
                    </el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="records-footer">
          <span>所有解析增删改及启停操作均实时提交至阿里云并自动写入审计日志（含变更前后快照）</span>
          <span class="font-mono-code">主体：{{ subjectName }}</span>
        </footer>
      </div>
    </div>

    <DnsRecordDialog
      v-if="dialogVisible"
      :domain="currentDomain"
      :record="editingRecord"
      :servers="servers"
      @close="dialogVisible = false"
      @saved="handleRecordSaved"
    />
  </AppDrawer>
</template>

<style scoped>
.drawer-head {
  width: 100%;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-right: 12px;
}

.head-left {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.head-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.subject-badge {
  font-size: 12px;
  font-weight: 700;
  padding: 2px 9px;
}

.domain-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.compact-pill {
  padding: 1px 7px;
  font-size: 11.5px;
  line-height: 17px;
}

.lock-badge,
.multi-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  height: 20px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
}

.lock-badge {
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
}

.multi-badge {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid #fde68a;
}

.head-sub-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 400;
}

.sep {
  opacity: 0.45;
}

.drawer-projects {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.drawer-project-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  height: 19px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 500;
}

.ns-inline-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
}

.ns-inline-chip.is-match {
  background: #f0fdf4;
  color: #15803d;
}

.ns-inline-chip.is-mismatch {
  background: #fff7ed;
  color: #c2410c;
}

.ns-inline-chip.is-unconfigured,
.ns-inline-chip.is-error {
  background: #f1f5f9;
  color: #64748b;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.head-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.drawer-body {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.banner-warn {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 14px;
  border-radius: 8px;
  background: #fff7ed;
  border: 1px solid #fdba74;
  color: #9a3412;
  flex-shrink: 0;
}

.banner-content {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.banner-title {
  font-size: 12.5px;
  font-weight: 700;
}

.banner-detail {
  font-size: 11.5px;
  color: #c2410c;
}

.banner-lock {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  font-size: 12px;
  font-weight: 500;
  flex-shrink: 0;
}

.records-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.records-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-muted);
}

.records-table-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: var(--surface-card);
  overflow: hidden;
}

.records-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  transition: opacity 140ms ease;
}

.records-scroll.is-dimmed {
  opacity: 0.58;
}

.is-paused {
  opacity: 0.58;
}

.is-paused:hover {
  opacity: 0.9;
}

.rr-line {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.matched-server-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}

.srv-env-tag {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 5px;
  height: 17px;
  line-height: 15px;
  border-radius: 4px;
  border: 1px solid transparent;
  flex-shrink: 0;
}

.srv-name {
  font-size: 11.5px;
  color: var(--text-secondary);
  max-width: 190px;
}

.probe-inline {
  margin-top: 3px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 11px;
  max-width: 100%;
}

.probe-matched {
  background: #f0fdf4;
  color: #15803d;
  border: 1px solid #bbf7d0;
}

.probe-mismatch {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid #fde68a;
}

.probe-not_found,
.probe-error {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid #fecaca;
}

.probe-unsupported {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #cbd5e1;
}

.probe-status {
  font-weight: 700;
  flex-shrink: 0;
}

.probe-ms {
  opacity: 0.7;
  flex-shrink: 0;
}

.records-footer {
  padding: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}
</style>
