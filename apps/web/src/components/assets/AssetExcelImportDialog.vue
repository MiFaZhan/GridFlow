<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleCheck, UploadFilled } from '@element-plus/icons-vue'
import {
  assetTitles,
  type AssetImportResult,
  type AssetKind,
  type AssetPreview
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { fields } from './fields'
import AppDrawer from '@/components/common/AppDrawer.vue'

const emit = defineEmits<{ close: [] }>()

const assets = useAssetsStore()
const step = ref(0)
const preview = ref<AssetPreview>()
const result = ref<AssetImportResult>()
const busy = ref(false)
const strategy = ref<'skip' | 'overwrite'>('skip')
const tab = ref<AssetKind>('servers')

const totalRecognized = computed(() => {
  if (!preview.value) return 0
  return Object.values(preview.value.stats).reduce((sum, s) => sum + s.total, 0)
})

const totalDuplicates = computed(() => {
  if (!preview.value) return 0
  return Object.values(preview.value.stats).reduce((sum, s) => sum + s.duplicates, 0)
})

async function upload(file: { raw?: File }) {
  if (!file.raw || busy.value) return
  busy.value = true
  try {
    preview.value = await assetApi.preview(file.raw)
    step.value = 1
  } finally {
    busy.value = false
  }
}

async function commit() {
  if (!preview.value || busy.value) return
  busy.value = true
  try {
    result.value = await assetApi.commit(preview.value.previewToken, strategy.value)
    step.value = 2
    await assets.changed()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="true"
    title="导入研发中心信息管理台账"
    size="lg"
    mode="form"
    :close-on-click-modal="!busy"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    @closed="emit('close')"
  >
    <div class="import-body">
      <el-steps :active="step" simple finish-status="success" class="import-steps">
        <el-step title="上传台账文件" />
        <el-step title="核对解析明细" />
        <el-step title="完成入库" />
      </el-steps>

      <!-- Step 0: Upload -->
      <div v-if="step === 0" class="upload-stage">
        <el-upload
          v-loading="busy"
          drag
          accept=".xlsx"
          :auto-upload="false"
          :show-file-list="false"
          :on-change="upload"
          class="upload-box"
        >
          <el-icon :size="40" class="upload-icon"><UploadFilled /></el-icon>
          <div class="upload-title">将 .xlsx 台账文件拖到此处，或点击选择</div>
          <div class="upload-desc">
            自动识别 4 张明细表，敏感密码与 AppSecret 将以 AES-256-GCM 加密入库
          </div>
          <div class="sheet-pills">
            <span v-for="(label, k) in assetTitles" :key="k" class="sheet-pill">{{ label }}</span>
          </div>
        </el-upload>
      </div>

      <!-- Step 1: Preview -->
      <div v-if="step === 1 && preview" class="preview-stage">
        <div class="preview-banner">
          <div>
            <div class="banner-file">{{ preview.fileName }}</div>
            <div class="banner-meta">
              共解析 <strong class="font-mono-code">{{ totalRecognized }}</strong> 条记录
              <span class="mx-1.5 text-slate-300">|</span>
              库内已存在 <strong class="font-mono-code text-amber-700">{{ totalDuplicates }}</strong> 条
              <span class="mx-1.5 text-slate-300">|</span>
              预计新增 <strong class="font-mono-code text-emerald-700">{{ totalRecognized - totalDuplicates }}</strong> 条
            </div>
          </div>
        </div>

        <el-alert
          v-for="w in preview.warnings"
          :key="w"
          :title="w"
          type="warning"
          show-icon
          :closable="false"
        />

        <el-tabs v-model="tab" class="preview-tabs">
          <el-tab-pane
            v-for="(title, k) in assetTitles"
            :key="k"
            :name="k"
            :label="`${title} (${preview.stats[k].total})`"
          >
            <div class="tab-stat-line">
              识别 <strong class="font-mono-code">{{ preview.stats[k].total }}</strong> 条，库内重复
              <strong class="font-mono-code">{{ preview.stats[k].duplicates }}</strong> 条（密码与密钥已脱敏预览）
            </div>

            <el-table :data="preview.rows[k]" size="small" border max-height="400">
              <el-table-column label="状态" width="76" align="center">
                <template #default="{ row }">
                  <span
                    class="pm-pill"
                    :style="
                      row.existsInDb
                        ? { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
                        : { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                    "
                  >
                    {{ row.existsInDb ? '已存在' : '新增' }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column
                v-for="f in fields[k].filter((f) =>
                  preview?.rows[k].some((r) => r[f.type === 'secret' ? `${f.key}Mask` : f.key] != null)
                )"
                :key="f.key"
                :label="f.label"
                :prop="f.type === 'secret' ? `${f.key}Mask` : f.key"
                min-width="130"
                show-overflow-tooltip
              />
            </el-table>
          </el-tab-pane>
        </el-tabs>

        <div class="strategy-grid">
          <button
            type="button"
            class="strategy-card"
            :class="{ 'is-selected': strategy === 'skip' }"
            @click="strategy = 'skip'"
          >
            <div class="strategy-title">跳过已存在记录（推荐）</div>
            <div class="strategy-desc">保留数据库现有数据，仅增量写入新增的服务器、服务、小程序与云账号</div>
          </button>
          <button
            type="button"
            class="strategy-card"
            :class="{ 'is-selected': strategy === 'overwrite' }"
            @click="strategy = 'overwrite'"
          >
            <div class="strategy-title">更新覆盖已存在记录</div>
            <div class="strategy-desc">按主键（IP / 宿主机+端口 / AppID / 厂商+账号）用表格内容更新已有记录</div>
          </button>
        </div>
      </div>

      <!-- Step 2: Result -->
      <div v-if="step === 2 && result" class="result-stage">
        <div class="result-head">
          <el-icon :size="24" class="text-emerald-600"><CircleCheck /></el-icon>
          <div>
            <div class="result-title">台账数据导入完成</div>
            <div class="result-sub">已完成加密入库、宿主机关系自动绑定及审计日志登记</div>
          </div>
        </div>

        <div class="result-grid">
          <div v-for="(s, k) in result" :key="k" class="result-card">
            <div class="result-card-title">{{ assetTitles[k] }}</div>
            <div class="result-nums">
              <div class="res-num">
                <span class="res-num-val font-mono-code text-emerald-700">{{ s.created }}</span>
                <span class="res-num-label">新增</span>
              </div>
              <div class="res-num">
                <span class="res-num-val font-mono-code text-blue-600">{{ s.updated }}</span>
                <span class="res-num-label">更新</span>
              </div>
              <div class="res-num">
                <span class="res-num-val font-mono-code text-slate-500">{{ s.skipped }}</span>
                <span class="res-num-label">跳过</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button v-if="step === 0" @click="emit('close')">取消</el-button>
        <el-button v-if="step === 1" :disabled="busy" @click="step = 0">重新选择</el-button>
        <el-button v-if="step === 1" type="primary" :loading="busy" @click="commit">
          确认导入入库
        </el-button>
        <el-button v-if="step === 2" type="primary" @click="emit('close')">完成</el-button>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.import-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.import-steps {
  border-radius: 8px;
}

.upload-stage {
  padding: 4px 0;
}

.upload-box :deep(.el-upload-dragger) {
  padding: 36px 24px;
  border-radius: 10px;
  border-color: var(--border-default);
  background: oklch(0.988 0.004 250);
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.upload-box :deep(.el-upload-dragger:hover) {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.upload-icon {
  color: var(--brand-primary);
  margin-bottom: 10px;
}

.upload-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.upload-desc {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-muted);
}

.sheet-pills {
  margin-top: 16px;
  display: flex;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sheet-pill {
  font-size: 11.5px;
  font-weight: 500;
  padding: 3px 10px;
  border-radius: 999px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.preview-stage {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.preview-banner {
  padding: 10px 14px;
  border-radius: 8px;
  background: oklch(0.98 0.006 250);
  border: 1px solid var(--border-subtle);
}

.banner-file {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.banner-meta {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
}

.tab-stat-line {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 8px;
}

.strategy-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.strategy-card {
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 140ms var(--ease-out-expo),
    background-color 140ms var(--ease-out-expo);
}

.strategy-card:hover {
  border-color: var(--brand-primary);
}

.strategy-card.is-selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
}

.strategy-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.strategy-desc {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.result-stage {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0;
}

.result-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 10px;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
}

.result-title {
  font-size: 14px;
  font-weight: 700;
  color: #14532d;
}

.result-sub {
  font-size: 12px;
  color: #166534;
  margin-top: 2px;
}

.result-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.result-card {
  padding: 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.result-card-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.result-nums {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.res-num {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.res-num-val {
  font-size: 18px;
  font-weight: 700;
}

.res-num-label {
  font-size: 11px;
  color: var(--text-muted);
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 680px) {
  .strategy-grid,
  .result-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
