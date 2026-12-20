<script setup lang="ts">
import { ref, watch } from 'vue'
import dayjs from 'dayjs'
import { assetApi } from '@/api'
import type { AssetAuditDTO } from '@proj-manager/shared'
import { AUDIT_ACTION_META, AUDIT_TARGET_LABELS, getAuditActionMeta } from './ui'
import AppDrawer from '@/components/common/AppDrawer.vue'

const emit = defineEmits<{ close: [] }>()

const target = ref('')
const action = ref('')
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const rows = ref<AssetAuditDTO[]>([])

const actionEntries = Object.entries(AUDIT_ACTION_META)

let sequence = 0

async function fetchAudit() {
  const request = ++sequence
  loading.value = true
  try {
    const result = await assetApi.audit({
      targetType: target.value || undefined,
      action: action.value || undefined,
      page: page.value
    })
    if (request === sequence) {
      rows.value = result.items
      total.value = result.total
    }
  } finally {
    if (request === sequence) loading.value = false
  }
}

watch([target, action], () => {
  if (page.value !== 1) {
    page.value = 1
    return
  }
  void fetchAudit()
})

watch(page, () => {
  void fetchAudit()
}, { immediate: true })

function formatTime(iso: string) {
  return dayjs(iso).format('YYYY-MM-DD HH:mm:ss')
}

const SECRET_FIELD_LABELS: Record<string, string> = {
  sshPassword: 'SSH 登录密码',
  panelPassword: '运维面板密码',
  appSecret: '小程序 AppSecret',
  password: '云账号登录密码'
}

const IMPORT_KIND_LABELS: Record<string, string> = {
  servers: '服务器',
  services: '服务',
  miniPrograms: '小程序',
  cloudAccounts: '云账号'
}

function formatDnsRecordBrief(r?: Record<string, unknown> | null): string {
  if (!r) return ''
  const parts = [`${r.type ?? ''} ${r.value ?? ''}`]
  if (r.ttl) parts.push(`TTL ${r.ttl}`)
  if (r.line && r.line !== 'default') parts.push(`线路 ${r.line}`)
  if (r.priority != null) parts.push(`MX ${r.priority}`)
  if (r.status === 'DISABLE') parts.push('暂停')
  if (r.remark) parts.push(`备注:${r.remark}`)
  return parts.join(' · ')
}

function formatDetail(action: string, detail: string | null): string {
  if (!detail) return '—'
  if (SECRET_FIELD_LABELS[detail]) return `字段：${SECRET_FIELD_LABELS[detail]}`
  if (detail.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(detail) as Record<string, unknown>
      if (action === 'IMPORT') {
        const parts = Object.entries(
          parsed as Record<string, { created?: number; updated?: number; skipped?: number }>
        ).map(([k, v]) => {
          const label = IMPORT_KIND_LABELS[k] || k
          return `${label} 新增${v.created ?? 0}/更新${v.updated ?? 0}/跳过${v.skipped ?? 0}`
        })
        if (parts.length > 0) return parts.join('；')
      }
      if (action.startsWith('DNS_')) {
        const before = parsed.before as Record<string, unknown> | undefined
        const after = parsed.after as Record<string, unknown> | undefined
        if (action === 'DNS_CREATE' && after) return `新增：${formatDnsRecordBrief(after)}`
        if (action === 'DNS_DELETE' && before) return `原记录：${formatDnsRecordBrief(before)}`
        if ((action === 'DNS_ENABLE' || action === 'DNS_DISABLE') && before) {
          return `${formatDnsRecordBrief(before)} → ${action === 'DNS_ENABLE' ? '启用' : '暂停'}`
        }
        if (action === 'DNS_UPDATE' && before && after) {
          return `${formatDnsRecordBrief(before)} → ${formatDnsRecordBrief(after)}`
        }
      }
    } catch {
      // fallback to raw detail
    }
  }
  return detail
}
</script>

<template>
  <AppDrawer
    :model-value="true"
    size="lg"
    drawer-class="audit-drawer"
    @closed="emit('close')"
  >
    <template #header>
      <div class="drawer-head">
        <div class="drawer-title">资产操作与凭据审计日志</div>
        <div class="drawer-sub">全量追踪资产增删改、年审变更及高敏感明文查看/复制/备份导出行为</div>
      </div>
    </template>

    <div class="audit-body">
      <div class="audit-filters">
        <el-select v-model="target" size="small" clearable placeholder="全部资产类型" style="width: 150px">
          <el-option v-for="(label, k) in AUDIT_TARGET_LABELS" :key="k" :value="k" :label="label" />
        </el-select>

        <el-select v-model="action" size="small" clearable placeholder="全部操作动作" style="width: 170px">
          <el-option v-for="[code, meta] in actionEntries" :key="code" :value="code" :label="meta.label" />
        </el-select>

        <span class="audit-total font-mono-code">共 {{ total }} 条轨迹</span>
      </div>

      <div class="audit-table-wrap">
        <div v-if="loading && rows.length === 0" class="p-5">
          <el-skeleton :rows="7" animated />
        </div>

        <table v-else class="pm-grid-table">
          <colgroup>
            <col style="width: 158px" />
            <col style="width: 84px" />
            <col style="width: 108px" />
            <col style="width: 132px" />
            <col style="width: 170px" />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>操作时间</th>
              <th>操作人</th>
              <th>资产类型</th>
              <th>动作</th>
              <th>目标资源</th>
              <th>变更详情</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="rows.length === 0">
              <td colspan="6" class="asset-empty-td">
                <div class="text-sm text-slate-500">当前筛选条件下暂无审计记录</div>
              </td>
            </tr>

            <tr v-for="row in rows" :key="row.id" class="pm-grid-row">
              <td class="pm-grid-cell">
                <span class="font-mono-code text-xs text-slate-600">{{ formatTime(row.createdAt) }}</span>
              </td>
              <td class="pm-grid-cell">
                <span class="text-xs font-medium text-slate-800">{{ row.operator?.realName || '系统' }}</span>
              </td>
              <td class="pm-grid-cell">
                <span class="text-xs text-slate-600">
                  {{ AUDIT_TARGET_LABELS[row.targetType] || row.targetType }}
                </span>
              </td>
              <td class="pm-grid-cell">
                <span
                  class="pm-pill"
                  :style="{
                    color: getAuditActionMeta(row.action).color,
                    backgroundColor: getAuditActionMeta(row.action).bg,
                    borderColor: getAuditActionMeta(row.action).border
                  }"
                >
                  <span
                    class="pm-pill-dot"
                    :style="{ background: getAuditActionMeta(row.action).dot }"
                  />
                  <span>{{ getAuditActionMeta(row.action).label }}</span>
                </span>
              </td>
              <td class="pm-grid-cell">
                <span class="text-xs font-medium text-slate-800 break-all">{{ row.targetLabel }}</span>
              </td>
              <td class="pm-grid-cell">
                <span class="text-xs text-slate-500 break-words leading-relaxed">
                  {{ formatDetail(row.action, row.detail) }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="audit-footer">
        <el-pagination
          v-model:current-page="page"
          background
          small
          :page-size="30"
          :total="total"
          layout="total, prev, pager, next"
        />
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

.audit-body {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.audit-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.audit-total {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-muted);
}

.audit-table-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: var(--surface-card);
}

.audit-footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}
</style>
