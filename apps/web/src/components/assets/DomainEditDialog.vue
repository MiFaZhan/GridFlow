<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Lock } from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import type { AssetDomainAccountSummaryDTO, AssetDomainDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { useWorkspaceStore } from '@/stores/workspace'
import { useProjectColor } from '@/composables/useProjectColor'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  domain?: AssetDomainDTO | null
  accounts: AssetDomainAccountSummaryDTO[]
}>()

const emit = defineEmits<{
  close: []
  saved: []
}>()

const assets = useAssetsStore()
const workspace = useWorkspaceStore()
const { projectColor } = useProjectColor()

const isEdit = computed(() => Boolean(props.domain))
const isManual = computed(() => !props.domain || props.domain.source === 'MANUAL')

const initialProjectIds = props.domain?.projectIds?.length
  ? [...props.domain.projectIds]
  : props.domain?.projectId
    ? [props.domain.projectId]
    : []

const projectOptions = computed(() => {
  const map = new Map<number, { id: number; name: string }>()
  for (const p of workspace.projects) {
    map.set(p.id, { id: p.id, name: p.name })
  }
  const existingProjects = props.domain?.projects?.length
    ? props.domain.projects
    : props.domain?.project
      ? [props.domain.project]
      : []
  for (const p of existingProjects) {
    if (!map.has(p.id)) {
      map.set(p.id, { id: p.id, name: p.name })
    }
  }
  return [...map.values()]
})

const form = reactive({
  domainName: props.domain?.domainName ?? '',
  cloudAccountId: props.domain?.cloudAccountId ?? (null as number | null),
  projectIds: initialProjectIds,
  expireAt: props.domain?.expireAt ?? (null as string | null),
  isReadOnly: props.domain?.isReadOnly ?? false,
  remark: props.domain?.remark ?? ''
})

const saving = ref(false)
const error = ref('')

async function handleSave() {
  error.value = ''
  if (!isEdit.value) {
    const clean = form.domainName.trim().toLowerCase().replace(/\.+$/, '')
    if (!clean || !clean.includes('.')) {
      error.value = '请填写合法的主域名（例如 example.com）'
      return
    }
  }

  saving.value = true
  try {
    if (isEdit.value && props.domain) {
      await assetApi.updateDomain(props.domain.id, {
        ...(isManual.value ? { cloudAccountId: form.cloudAccountId } : {}),
        projectIds: form.projectIds,
        expireAt: form.expireAt || null,
        isReadOnly: form.isReadOnly,
        remark: form.remark.trim() || null
      })
      ElMessage.success('域名信息已更新')
    } else {
      await assetApi.createDomain({
        domainName: form.domainName.trim(),
        cloudAccountId: form.cloudAccountId,
        projectIds: form.projectIds,
        expireAt: form.expireAt || null,
        isReadOnly: form.isReadOnly,
        remark: form.remark.trim() || null
      })
      ElMessage.success('域名已登记')
    }
    await assets.changed()
    emit('saved')
    emit('close')
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '保存失败' : '保存失败'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="true"
    :title="isEdit ? `编辑域名 · ${domain?.domainName}` : '手工登记域名'"
    size="sm"
    mode="form"
    @closed="emit('close')"
  >
    <el-form label-position="top" class="domain-form" @submit.prevent="handleSave">
      <el-form-item v-if="!isEdit" label="主域名" required>
        <el-input
          v-model="form.domainName"
          placeholder="例如 example.com（不含 http:// 或子域前缀）"
          autocomplete="off"
        />
      </el-form-item>

      <div class="form-grid">
        <el-form-item label="所属阿里云主体">
          <el-select
            v-model="form.cloudAccountId"
            clearable
            filterable
            :disabled="!isManual"
            placeholder="不选则归类为「手工登记」"
            class="w-full"
          >
            <el-option
              v-for="acc in accounts"
              :key="acc.id"
              :value="acc.id"
              :label="`${acc.entityName}${acc.apiEnabled ? ' (API)' : ''}`"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="域名到期时间">
          <el-date-picker
            v-model="form.expireAt"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="未自动同步时可手工补录"
            class="w-full"
          />
        </el-form-item>

        <el-form-item label="关联项目（可多选）" class="form-span-2">
          <el-select
            v-model="form.projectIds"
            multiple
            clearable
            filterable
            placeholder="可选，支持同时绑定多个项目或客户线"
            class="w-full"
          >
            <el-option v-for="p in projectOptions" :key="p.id" :label="p.name" :value="p.id">
              <span class="project-option-item">
                <span class="asset-project-dot" :style="{ background: projectColor(p.id) }" />
                <span>{{ p.name }}</span>
              </span>
            </el-option>
          </el-select>
        </el-form-item>

        <el-form-item label="单域名防误改保护" class="form-span-2">
          <div class="readonly-switch">
            <el-switch v-model="form.isReadOnly" />
            <span class="readonly-label">
              <el-icon :size="13" class="text-amber-600"><Lock /></el-icon>
              <span>{{ form.isReadOnly ? '已开启只读保护锁' : '允许研发修改解析' }}</span>
            </span>
          </div>
        </el-form-item>
      </div>

      <el-form-item label="用途 / 备注">
        <el-input
          v-model="form.remark"
          type="textarea"
          :rows="2"
          placeholder="例如：主业务生产域名 / 独立主体购买"
        />
      </el-form-item>
    </el-form>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="mt-2" />

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="emit('close')">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">
          {{ isEdit ? '保存修改' : '确认登记' }}
        </el-button>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.domain-form :deep(.el-form-item) {
  margin-bottom: 12px;
}

.domain-form :deep(.el-form-item__label) {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding-bottom: 4px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 14px;
}

.form-span-2 {
  grid-column: 1 / -1;
}

.project-option-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.readonly-switch {
  height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.readonly-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 560px) {
  .form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
