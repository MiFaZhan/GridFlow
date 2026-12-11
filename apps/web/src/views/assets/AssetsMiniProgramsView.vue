<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { AssetMiniProgramDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useProjectColor } from '@/composables/useProjectColor'
import AssetList from '@/components/assets/AssetList.vue'
import CopyValue from '@/components/assets/CopyValue.vue'
import SecretCell from '@/components/assets/SecretCell.vue'
import ExpiryBadge from '@/components/assets/ExpiryBadge.vue'

const assets = useAssetsStore()
const { projectColor } = useProjectColor()

const current = ref<AssetMiniProgramDTO>()
const nextDate = ref('')
const busy = ref(false)

function openReview(row: AssetMiniProgramDTO) {
  current.value = row
  const today = new Date()
  const original = row.annualReviewDate ? new Date(`${row.annualReviewDate}T00:00:00`) : today
  const base = original > today ? new Date(original) : new Date(today)
  const month = base.getMonth()
  base.setFullYear(base.getFullYear() + 1)
  if (base.getMonth() !== month) base.setDate(0)
  nextDate.value = [
    base.getFullYear(),
    String(base.getMonth() + 1).padStart(2, '0'),
    String(base.getDate()).padStart(2, '0')
  ].join('-')
}

async function confirmReview() {
  if (!current.value) return
  if (!nextDate.value) {
    ElMessage.warning('请选择下次年审到期日')
    return
  }
  busy.value = true
  try {
    await assetApi.completeReview(current.value.id, nextDate.value)
    ElMessage.success(`「${current.value.name}」年审已顺延至 ${nextDate.value}`)
    await assets.changed()
    current.value = undefined
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AssetList
    kind="miniPrograms"
    footer-hint="列表自动按年审紧急程度置顶排序（已逾期红标 / 30天内临期黄标）· 管理员可点击「完成年审」一键顺延一年"
  >
    <template #table="{ rows, edit, remove, canEdit, hasActiveFilters, resetFilters }">
      <table
        class="pm-grid-table pm-table-sticky-left"
        :class="{ 'pm-table-sticky-right': canEdit }"
        :style="{ minWidth: canEdit ? '1160px' : '992px' }"
      >
        <colgroup>
          <col style="width: 142px" />
          <col style="width: 196px" />
          <col style="width: 196px" />
          <col style="width: 168px" />
          <col style="width: 146px" />
          <col style="width: 144px" />
          <col v-if="canEdit" style="width: 168px" />
        </colgroup>

        <thead>
          <tr>
            <th>客户 / 项目</th>
            <th>小程序名称</th>
            <th>AppID</th>
            <th>AppSecret</th>
            <th>管理员 / 联系方式</th>
            <th>年审到期日</th>
            <th v-if="canEdit" style="text-align: right">操作</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="rows.length === 0">
            <td :colspan="canEdit ? 7 : 6" class="asset-empty-td">
              <div class="text-sm font-medium text-slate-600">
                {{ hasActiveFilters ? '当前筛选条件下没有匹配的小程序' : '暂无微信小程序记录' }}
              </div>
              <div class="mt-2">
                <el-button v-if="hasActiveFilters" size="small" link type="primary" @click="resetFilters">
                  重置筛选条件
                </el-button>
                <el-button v-else-if="canEdit" size="small" type="primary" @click="edit()">
                  新增第一个小程序
                </el-button>
              </div>
            </td>
          </tr>

          <tr v-for="row in rows" :key="row.id" class="pm-grid-row">
            <!-- Customer & Project -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="asset-primary-text">{{ row.customerName }}</span>
                <span v-if="row.project" class="asset-project-chip">
                  <span class="asset-project-dot" :style="{ background: projectColor(row.project.id) }" />
                  <span>{{ row.project.name }}</span>
                </span>
              </div>
            </td>

            <!-- Mini Program Name -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="mp-name">{{ row.name }}</span>
                <span v-if="row.remark" class="asset-secondary-text truncate" :title="row.remark">
                  {{ row.remark }}
                </span>
              </div>
            </td>

            <!-- AppID -->
            <td class="pm-grid-cell">
              <CopyValue :value="row.appId" />
            </td>

            <!-- AppSecret -->
            <td class="pm-grid-cell">
              <SecretCell
                :key="`mp-${row.id}`"
                kind="miniPrograms"
                :id="row.id"
                field="appSecret"
                :mask="row.appSecretMask"
              />
            </td>

            <!-- Admin & Contact -->
            <td class="pm-grid-cell">
              <div class="asset-cell-stack">
                <span class="text-xs font-medium text-slate-800">{{ row.adminName || '—' }}</span>
                <CopyValue v-if="row.adminContact" :value="row.adminContact" subtle />
              </div>
            </td>

            <!-- Annual Review -->
            <td class="pm-grid-cell">
              <ExpiryBadge
                review
                :state="row.reviewUrgency"
                :days="row.daysToReview"
                :date="row.annualReviewDate"
              />
            </td>

            <!-- Actions -->
            <td v-if="canEdit" class="pm-grid-cell" style="text-align: right">
              <div class="asset-action-group">
                <el-button link type="success" size="small" @click="openReview(row)">完成年审</el-button>
                <el-button link type="primary" size="small" @click="edit(row)">编辑</el-button>
                <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </AssetList>

  <!-- Complete Annual Review Dialog -->
  <el-dialog
    :model-value="Boolean(current)"
    title="登记本次微信年审完成"
    width="min(430px, 94vw)"
    :close-on-click-modal="false"
    align-center
    @closed="current = undefined"
  >
    <div v-if="current" class="review-dialog-body">
      <div class="review-target-card">
        <div class="review-target-name">{{ current.name }}</div>
        <div class="review-target-meta">
          <span>客户：{{ current.customerName }}</span>
          <span class="mx-1.5 text-slate-300">|</span>
          <span>
            当前到期日：<strong class="font-mono-code text-slate-700">{{ current.annualReviewDate || '未设置' }}</strong>
          </span>
        </div>
      </div>

      <el-form label-position="top">
        <el-form-item label="下次年审到期日（默认自动顺延一年）" required>
          <el-date-picker
            v-model="nextDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择下次年审到期日"
            class="w-full"
          />
        </el-form-item>
      </el-form>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <el-button @click="current = undefined">取消</el-button>
        <el-button type="primary" :loading="busy" :disabled="!nextDate" @click="confirmReview">确认完成年审</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.mp-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.4;
}

.review-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.review-target-card {
  padding: 12px 14px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.985 0.005 250);
}

.review-target-name {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
}

.review-target-meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
