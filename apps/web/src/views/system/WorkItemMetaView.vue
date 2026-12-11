<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Plus, Refresh } from '@element-plus/icons-vue'
import type { WorkItemStatusConfig, WorkItemTypeConfig } from '@proj-manager/shared'
import { applyWorkItemMeta } from '@proj-manager/shared'
import { workItemMetaApi } from '@/api'

// Work item meta（工作项类型 / 完成状态，可配）
const metaLoading = ref(false)
const metaSaving = ref(false)
const typeRows = ref<WorkItemTypeConfig[]>([])
const statusRows = ref<WorkItemStatusConfig[]>([])

const NEUTRAL_COLORS = {
  color: '#475569',
  bgColor: '#f8fafc',
  borderColor: '#cbd5e1',
  dotColor: '#64748b'
}

async function loadWorkItemMetaConfig() {
  metaLoading.value = true
  try {
    const config = await workItemMetaApi.get()
    typeRows.value = config.types.map((t) => ({ ...t }))
    statusRows.value = config.statuses.map((st) => ({ ...st }))
  } catch {
    ElMessage.error('读取工作项配置失败')
  } finally {
    metaLoading.value = false
  }
}

function moveRow<T>(rows: T[], index: number, delta: number) {
  const target = index + delta
  if (target < 0 || target >= rows.length) return
  const [row] = rows.splice(index, 1)
  rows.splice(target, 0, row)
}

function addTypeRow() {
  typeRows.value.push({
    code: `TYPE_${String(Date.now()).slice(-5)}`,
    label: `新类型${typeRows.value.length + 1}`,
    ...NEUTRAL_COLORS,
    enabled: true
  })
}

function addStatusRow() {
  statusRows.value.push({
    code: `STATUS_${String(Date.now()).slice(-5)}`,
    label: `新状态${statusRows.value.length + 1}`,
    ...NEUTRAL_COLORS,
    enabled: true,
    closed: false,
    showOnKanban: true
  })
}

async function saveWorkItemMetaConfig() {
  metaSaving.value = true
  try {
    const res = await workItemMetaApi.save({
      types: typeRows.value,
      statuses: statusRows.value
    })
    applyWorkItemMeta(res.config)
    ElMessage.success('配置已保存，页面即将刷新')
    setTimeout(() => window.location.reload(), 600)
  } catch (err: unknown) {
    const message =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message || '保存失败'
    ElMessage.error(message)
  } finally {
    metaSaving.value = false
  }
}

onMounted(() => {
  void loadWorkItemMetaConfig()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">工作项类型与状态</h1>
            <span class="pm-kicker">WORK ITEM TAXONOMY</span>
          </div>
          <p class="page-sub">
            自定义类型与完成状态：可增删、改名、改色、调序；内置语义锚点可改名改色，但不能删除或停用
          </p>
        </div>
        <div class="header-actions">
          <el-button size="small" :icon="Refresh" :loading="metaLoading" @click="loadWorkItemMetaConfig">刷新</el-button>
          <el-button size="small" type="primary" :loading="metaSaving" @click="saveWorkItemMetaConfig">保存配置</el-button>
        </div>
      </div>
    </header>

    <div class="sys-body">
  <div class="pm-card p-4">
    <div class="mb-2 flex items-center justify-between">
      <h3 class="text-sm font-semibold text-slate-700">工作项类型（{{ typeRows.length }}）</h3>
      <el-button size="small" :icon="Plus" @click="addTypeRow">新增类型</el-button>
    </div>
    <el-table v-loading="metaLoading" :data="typeRows" size="small">
      <el-table-column label="标识" width="190">
        <template #default="{ row }">
          <el-input v-model="row.code" size="small" :disabled="row.system" placeholder="如 FEATURE" />
        </template>
      </el-table-column>
      <el-table-column label="名称" min-width="150">
        <template #default="{ row }">
          <el-input v-model="row.label" size="small" maxlength="20" />
        </template>
      </el-table-column>
      <el-table-column label="颜色" width="110" align="center">
        <template #default="{ row }">
          <el-color-picker v-model="row.color" size="small" />
        </template>
      </el-table-column>
      <el-table-column label="启用" width="80" align="center">
        <template #default="{ row }">
          <el-switch v-model="row.enabled" :disabled="row.system" size="small" />
        </template>
      </el-table-column>
      <el-table-column label="顺序" width="110" align="center">
        <template #default="{ $index }">
          <el-button link size="small" :disabled="$index === 0" @click="moveRow(typeRows, $index, -1)">↑</el-button>
          <el-button link size="small" :disabled="$index === typeRows.length - 1" @click="moveRow(typeRows, $index, 1)">↓</el-button>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="80" align="right">
        <template #default="{ row, $index }">
          <el-button link type="danger" size="small" :disabled="row.system" @click="typeRows.splice($index, 1)">
            删除
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>

  <div class="pm-card mt-4 p-4">
    <div class="mb-2 flex items-center justify-between">
      <h3 class="text-sm font-semibold text-slate-700">完成状态（{{ statusRows.length }}）</h3>
      <el-button size="small" :icon="Plus" @click="addStatusRow">新增状态</el-button>
    </div>
    <el-table v-loading="metaLoading" :data="statusRows" size="small">
      <el-table-column label="标识" width="180">
        <template #default="{ row }">
          <el-input v-model="row.code" size="small" :disabled="row.system" placeholder="如 TESTING" />
        </template>
      </el-table-column>
      <el-table-column label="名称" min-width="130">
        <template #default="{ row }">
          <el-input v-model="row.label" size="small" maxlength="20" />
        </template>
      </el-table-column>
      <el-table-column label="颜色" width="100" align="center">
        <template #default="{ row }">
          <el-color-picker v-model="row.color" size="small" />
        </template>
      </el-table-column>
      <el-table-column label="视为完成" width="96" align="center">
        <template #default="{ row }">
          <el-switch v-model="row.closed" size="small" :disabled="row.system" />
        </template>
      </el-table-column>
      <el-table-column label="看板列" width="86" align="center">
        <template #default="{ row }">
          <el-switch v-model="row.showOnKanban" size="small" :disabled="row.code === 'UNSCHEDULED'" />
        </template>
      </el-table-column>
      <el-table-column label="启用" width="80" align="center">
        <template #default="{ row }">
          <el-switch v-model="row.enabled" size="small" :disabled="row.system" />
        </template>
      </el-table-column>
      <el-table-column label="顺序" width="110" align="center">
        <template #default="{ $index }">
          <el-button link size="small" :disabled="$index === 0" @click="moveRow(statusRows, $index, -1)">↑</el-button>
          <el-button link size="small" :disabled="$index === statusRows.length - 1" @click="moveRow(statusRows, $index, 1)">↓</el-button>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="80" align="right">
        <template #default="{ row, $index }">
          <el-button link type="danger" size="small" :disabled="row.system" @click="statusRows.splice($index, 1)">
            删除
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
    </div>
  </div>
</template>

<style scoped>
.sys-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sys-header {
  padding: 12px 20px 10px;
  background: var(--surface-card);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.title-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.page-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.sys-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
</style>
