<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Key, Lock, Refresh, TopRight } from '@element-plus/icons-vue'
import dayjs from 'dayjs'
import type { AssetCloudAccountDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import AssetList from '@/components/assets/AssetList.vue'
import CloudAccountApiDialog from '@/components/assets/CloudAccountApiDialog.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import { extractHostLabel, getProviderMeta } from '@/components/assets/ui'

const router = useRouter()
const assets = useAssetsStore()
const auth = useAuthStore()

const apiConfigAccount = ref<AssetCloudAccountDTO | null>(null)
const syncingAccountId = ref<number | null>(null)

async function syncAccount(row: AssetCloudAccountDTO) {
  if (syncingAccountId.value) return
  syncingAccountId.value = row.id
  try {
    const res = await assetApi.syncDomains(row.id)
    const detail = res.accounts[0]
    if (detail?.ok) {
      ElMessage.success(
        `主体「${row.entityName}」同步完成：新增 ${detail.created}、更新 ${detail.updated}${detail.removed ? `、移除 ${detail.removed}` : ''}`
      )
    } else {
      ElMessage.error(detail?.error || `主体「${row.entityName}」同步失败`)
    }
    await assets.changed()
  } finally {
    syncingAccountId.value = null
  }
}

function jumpToDomains(cloudAccountId: number) {
  router.push({ name: 'assets-domains', query: { cloudAccountId: String(cloudAccountId) } })
}
</script>

<template>
  <AssetList
    kind="cloudAccounts"
    footer-hint="最高密级资产 · 仅管理员可见，所有控制台密码采用 AES-256-GCM 加密存储并全程审计访问"
  >
    <template #table="{ rows, edit, remove, canEdit, hasActiveFilters, resetFilters }">
      <table
        class="pm-grid-table pm-table-sticky-left"
        :class="{ 'pm-table-sticky-right': canEdit }"
        :style="{ minWidth: canEdit ? '1320px' : '1224px' }"
      >
        <colgroup>
          <col style="width: 90px" />
          <col style="width: 196px" />
          <col style="width: 168px" />
          <col style="width: 204px" />
          <col style="width: 150px" />
          <col style="width: 212px" />
          <col style="width: 136px" />
          <col style="width: 68px" />
          <col v-if="canEdit" style="width: 96px" />
        </colgroup>

        <thead>
          <tr>
            <th>云厂商</th>
            <th>实名主体 / 备注</th>
            <th>控制台入口</th>
            <th>登录账号</th>
            <th>登录密码</th>
            <th>阿里云 OpenAPI / 域名</th>
            <th>关联手机 / 邮箱</th>
            <th style="text-align: center">主机</th>
            <th v-if="canEdit" style="text-align: right">操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td :colspan="canEdit ? 9 : 8" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的云账号' : '暂无云账号记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit()">新增第一个云账号</el-button>
              </div>
            </td>
          </tr>

          <tr v-for="row in rows" :key="row.id" class="pm-grid-row">
            <!-- Provider -->
            <td class="pm-grid-cell">
              <span
                class="pm-pill compact-pill"
                :style="{
                  color: getProviderMeta(row.provider).color,
                  backgroundColor: getProviderMeta(row.provider).bg,
                  borderColor: getProviderMeta(row.provider).border
                }"
              >
                <span class="pm-pill-dot" :style="{ background: getProviderMeta(row.provider).dot }" />
                <span>{{ row.provider }}</span>
              </span>
            </td>

            <!-- Entity Name & Remark -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="asset-primary-text">{{ row.entityName }}</span>
                <span v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                  {{ row.remark }}
                </span>
              </div>
            </td>

            <!-- Console Entry -->
            <td class="pm-grid-cell">
              <div v-if="row.consoleUrl" class="asset-cell-stack">
                <a
                  :href="row.consoleUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="console-link"
                  :title="row.consoleUrl"
                >
                  <span>打开控制台</span>
                  <el-icon :size="11"><TopRight /></el-icon>
                </a>
                <span class="console-host font-mono-code truncate" :title="row.consoleUrl">
                  {{ extractHostLabel(row.consoleUrl) }}
                </span>
              </div>
              <span v-else class="asset-secondary-text">—</span>
            </td>

            <!-- Account -->
            <td class="pm-grid-cell">
              <CopyValue :value="row.account" />
            </td>

            <!-- Password -->
            <td class="pm-grid-cell">
              <SecretCell
                :key="`cloud-${row.id}`"
                kind="cloudAccounts"
                :id="row.id"
                field="password"
                :mask="row.passwordMask"
              />
            </td>

            <!-- Aliyun OpenAPI & Domains -->
            <td class="pm-grid-cell">
              <div v-if="row.provider === '阿里云'" class="asset-cell-stack">
                <div class="asset-cell-row">
                  <span
                    class="pm-pill compact-pill"
                    :style="
                      row.apiEnabled
                        ? row.apiLastSyncStatus === 'FAILED'
                          ? { color: '#b91c1c', backgroundColor: '#fef2f2', borderColor: '#fecaca' }
                          : { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                        : { color: '#64748b', backgroundColor: '#f8fafc', borderColor: '#e2e8f0' }
                    "
                  >
                    <span
                      class="pm-pill-dot"
                      :style="{
                        background: row.apiEnabled
                          ? row.apiLastSyncStatus === 'FAILED'
                            ? '#dc2626'
                            : '#16a34a'
                          : '#94a3b8'
                      }"
                    />
                    <span>{{
                      row.apiEnabled
                        ? row.apiLastSyncStatus === 'FAILED'
                          ? '同步异常'
                          : 'API 已启用'
                        : '未启用'
                    }}</span>
                  </span>
                  <span v-if="row.apiDnsReadOnly" class="lock-pill" title="主体级 DNS 只读保护锁已开启">
                    <el-icon :size="11"><Lock /></el-icon>
                    <span>只读锁</span>
                  </span>
                  <button
                    v-if="row.domainCount > 0 && auth.can('asset:domain:view')"
                    type="button"
                    class="domain-count-link font-mono-code"
                    title="点击查看该主体下的域名列表"
                    @click="jumpToDomains(row.id)"
                  >
                    {{ row.domainCount }} 域名
                  </button>
                </div>
                <div v-if="canEdit || auth.can('asset:domain:manage')" class="api-cell-actions">
                  <el-button
                    v-if="canEdit"
                    link
                    type="primary"
                    size="small"
                    :icon="Key"
                    @click="apiConfigAccount = row"
                  >
                    {{ row.hasApiKey ? '配置 API' : '接入 API' }}
                  </el-button>
                  <el-button
                    v-if="row.apiEnabled && auth.can('asset:domain:manage')"
                    link
                    type="primary"
                    size="small"
                    :icon="Refresh"
                    :loading="syncingAccountId === row.id"
                    @click="syncAccount(row)"
                  >
                    同步域名
                  </el-button>
                </div>
                <div
                  v-if="row.apiLastSyncError"
                  class="text-[11px] text-amber-700 truncate"
                  style="max-width: 196px"
                  :title="row.apiLastSyncError"
                >
                  {{ row.apiLastSyncError }}
                </div>
                <div v-else-if="row.apiLastSyncAt" class="asset-secondary-text">
                  上次同步：{{ dayjs(row.apiLastSyncAt).format('MM-DD HH:mm') }}
                </div>
              </div>
              <span v-else class="asset-secondary-text">暂仅支持阿里云</span>
            </td>

            <!-- Contact -->
            <td class="pm-grid-cell">
              <CopyValue v-if="row.contact" :value="row.contact" subtle />
              <span v-else class="asset-secondary-text">—</span>
            </td>

            <!-- Server Count -->
            <td class="pm-grid-cell" style="text-align: center">
              <span
                class="host-count-badge font-mono-code"
                :class="{ 'has-hosts': row.serverCount > 0 }"
              >
                {{ row.serverCount }}
              </span>
            </td>

            <!-- Actions -->
            <td v-if="canEdit" class="pm-grid-cell" style="text-align: right">
              <div class="asset-action-group">
                <el-button link type="primary" size="small" @click="edit(row)">编辑</el-button>
                <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </AssetList>

  <CloudAccountApiDialog
    v-if="apiConfigAccount"
    :account="apiConfigAccount"
    @close="apiConfigAccount = null"
  />
</template>

<style scoped>
.compact-pill {
  padding: 1px 7px;
  font-size: 11.5px;
  line-height: 17px;
}

.console-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  align-self: flex-start;
  padding: 1px 8px;
  height: 21px;
  border-radius: 5px;
  border: 1px solid oklch(0.84 0.08 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-size: 11.5px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  transition: filter 120ms ease;
}

.console-link:hover {
  filter: brightness(0.95);
}

.console-host {
  font-size: 11px;
  color: var(--text-muted);
  max-width: 162px;
}

.host-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  background: oklch(0.97 0.006 250);
  border: 1px solid var(--border-subtle);
}

.host-count-badge.has-hosts {
  color: var(--brand-primary);
  background: var(--brand-soft);
  border-color: oklch(0.82 0.08 258);
}

.lock-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
  height: 18px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: #b45309;
  background: #fffbeb;
  border: 1px solid #fde68a;
}

.domain-count-link {
  border: 1px solid oklch(0.84 0.08 258);
  background: var(--brand-soft);
  color: var(--brand-primary);
  border-radius: 999px;
  padding: 0 7px;
  height: 18px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.domain-count-link:hover {
  filter: brightness(0.95);
}

.api-cell-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.api-cell-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
