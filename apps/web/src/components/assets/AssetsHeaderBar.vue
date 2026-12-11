<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDown, Document, Download, Refresh, Upload } from '@element-plus/icons-vue'
import type { AssetPageKind } from '@proj-manager/shared'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { assetApi } from '@/api'
import { ASSET_VIEW_META } from './ui'
import AssetExcelImportDialog from './AssetExcelImportDialog.vue'
import AssetAuditDrawer from './AssetAuditDrawer.vue'

const props = defineProps<{
  kind: AssetPageKind
  loading?: boolean
  warningActive?: boolean
}>()

const emit = defineEmits<{
  refresh: []
  'toggle-warning': []
}>()

const canToggleWarning = computed(
  () =>
    (props.kind === 'servers' || props.kind === 'miniPrograms' || props.kind === 'domains') &&
    (statusPill.value?.tone === 'danger' || statusPill.value?.tone === 'warning')
)

const assets = useAssetsStore()
const auth = useAuthStore()

const importing = ref(false)
const audit = ref(false)
const downloading = ref(false)

const viewMeta = computed(() => ASSET_VIEW_META[props.kind])

const statusPill = computed<{ text: string; tone: 'danger' | 'warning' | 'ok' | 'neutral' } | null>(() => {
  const s = assets.summary
  if (!s) return null

  if (props.kind === 'servers') {
    const { total, active, deprecated, expiredCount, expiringCount } = s.servers
    if (expiredCount > 0) {
      return {
        text: expiringCount > 0 ? `${total} 台 · ${expiredCount} 已过期 / ${expiringCount} 临期` : `${total} 台 · ${expiredCount} 已过期`,
        tone: 'danger'
      }
    }
    if (expiringCount > 0) {
      return { text: `${total} 台 · ${expiringCount} 临期`, tone: 'warning' }
    }
    return {
      text: deprecated > 0 ? `${total} 台 · ${active} 运行中 / ${deprecated} 废弃` : `${total} 台运行中`,
      tone: 'ok'
    }
  }

  if (props.kind === 'services') {
    return { text: `${s.services.total} 个服务 · ${s.services.hostCount} 台宿主机`, tone: 'neutral' }
  }

  if (props.kind === 'miniPrograms') {
    const { total, expiredCount, expiringCount } = s.miniPrograms
    if (expiredCount > 0) {
      return {
        text: expiringCount > 0 ? `${total} 个 · ${expiredCount} 已逾期 / ${expiringCount} 临期` : `${total} 个 · ${expiredCount} 已逾期`,
        tone: 'danger'
      }
    }
    if (expiringCount > 0) {
      return { text: `${total} 个 · ${expiringCount} 个 30 天内到期`, tone: 'warning' }
    }
    return { text: `${total} 个 · 年审全部正常`, tone: 'ok' }
  }

  if (props.kind === 'domains') {
    const { total, accountCount, expiredCount, expiringCount } = s.domains
    const accPart = accountCount > 0 ? ` · ${accountCount} 个主体` : ''
    if (expiredCount > 0) {
      return {
        text:
          expiringCount > 0
            ? `${total} 个域名${accPart} · ${expiredCount} 已过期 / ${expiringCount} 临期`
            : `${total} 个域名${accPart} · ${expiredCount} 已过期`,
        tone: 'danger'
      }
    }
    if (expiringCount > 0) {
      return { text: `${total} 个域名${accPart} · ${expiringCount} 临期`, tone: 'warning' }
    }
    return { text: `${total} 个域名${accPart || ' · 阿里云多主体聚合'}`, tone: total > 0 ? 'ok' : 'neutral' }
  }

  const cloudTotal = s.cloudAccounts?.total
  return cloudTotal != null
    ? { text: `${cloudTotal} 个账号 · AES-256 加密托管`, tone: 'neutral' }
    : { text: 'AES-256 加密托管', tone: 'neutral' }
})

async function handleDownload(mode: 'masked' | 'full') {
  if (downloading.value) return
  downloading.value = true
  try {
    await assetApi.download(mode)
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <header class="assets-header">
    <div class="header-top">
      <div class="header-title-block">
        <div class="title-row">
          <h1 class="page-title">{{ viewMeta.title }}</h1>
          <span class="pm-kicker">ASSET LEDGER</span>
          <button
            v-if="statusPill && canToggleWarning"
            type="button"
            class="status-chip status-chip-btn font-mono-code"
            :class="[`tone-${statusPill.tone}`, { 'is-active': warningActive }]"
            :aria-pressed="Boolean(warningActive)"
            :title="warningActive ? '点击取消仅看预警筛选' : '点击一键筛选到期预警项'"
            @click="emit('toggle-warning')"
          >
            <span class="status-chip-dot" />
            <span>{{ statusPill.text }}</span>
          </button>
          <span
            v-else-if="statusPill"
            class="status-chip font-mono-code"
            :class="`tone-${statusPill.tone}`"
          >
            <span
              v-if="statusPill.tone !== 'neutral'"
              class="status-chip-dot"
            />
            <span>{{ statusPill.text }}</span>
          </span>
        </div>
        <p class="page-sub">{{ viewMeta.subtitle }}</p>
      </div>

      <div class="header-actions">
        <slot name="actions" />

        <span class="actions-sep" />

        <el-button
          v-if="auth.can('asset:import') && kind !== 'domains'"
          size="small"
          :icon="Upload"
          @click="importing = true"
        >
          导入 Excel
        </el-button>

        <el-dropdown
          v-if="auth.can('asset:export_full')"
          trigger="click"
          @command="handleDownload"
        >
          <el-button size="small" :icon="Download" :loading="downloading">
            <span>导出</span>
            <el-icon class="ml-1" :size="12"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="masked">导出脱敏版（安全外发）</el-dropdown-item>
              <el-dropdown-item command="full">导出完整备份版（含明文凭据）</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button
          v-else-if="auth.can('asset:export')"
          size="small"
          :icon="Download"
          :loading="downloading"
          @click="handleDownload('masked')"
        >
          导出脱敏版
        </el-button>

        <el-button v-if="auth.can('asset:audit:view')" size="small" :icon="Document" @click="audit = true">
          审计日志
        </el-button>

        <el-button
          size="small"
          :icon="Refresh"
          :loading="loading"
          title="刷新数据"
          aria-label="刷新数据"
          @click="emit('refresh')"
        />
      </div>
    </div>
  </header>

  <AssetExcelImportDialog v-if="importing" @close="importing = false" />
  <AssetAuditDrawer v-if="audit" @close="audit = false" />
</template>

<style scoped>
.assets-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.header-title-block {
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  line-height: 1.4;
}

.status-chip-btn {
  cursor: pointer;
  transition:
    filter 120ms var(--ease-out-expo),
    box-shadow 120ms var(--ease-out-expo),
    transform 120ms var(--ease-out-expo);
}

.status-chip-btn:hover {
  filter: brightness(0.96);
  transform: translateY(-0.5px);
}

.status-chip-btn.is-active {
  box-shadow: 0 0 0 2px oklch(0.6 0.2 250 / 0.28);
}

.status-chip.tone-neutral {
  background: oklch(0.955 0.01 250);
  color: var(--text-secondary);
  border-color: var(--border-subtle);
}

.status-chip.tone-ok {
  background: #f0fdf4;
  color: #15803d;
  border-color: #bbf7d0;
}

.status-chip.tone-warning {
  background: #fffbeb;
  color: #b45309;
  border-color: #fde68a;
}

.status-chip.tone-danger {
  background: #fef2f2;
  color: #b91c1c;
  border-color: #fecaca;
}

.status-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.page-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.header-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.actions-sep {
  width: 1px;
  height: 16px;
  background: var(--border-default);
  margin: 0 2px;
}

.header-actions > .actions-sep:first-child {
  display: none;
}
</style>
