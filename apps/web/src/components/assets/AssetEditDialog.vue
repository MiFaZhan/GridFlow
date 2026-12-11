<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { isAxiosError } from 'axios'
import type { AssetCloudAccountDTO, AssetKind, AssetServerDTO } from '@proj-manager/shared'
import { assetTitles } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAssetsStore } from '@/stores/assets'
import { useAuthStore } from '@/stores/auth'
import { fields, type Field } from './fields'

const props = defineProps<{
  kind: AssetKind
  initial: Record<string, unknown>
}>()

const emit = defineEmits<{ close: [] }>()

const workspace = useWorkspaceStore()
const assets = useAssetsStore()
const auth = useAuthStore()

const form = reactive<Record<string, string | number | null | undefined>>({})
const servers = ref<AssetServerDTO[]>([])
const clouds = ref<AssetCloudAccountDTO[]>([])
const busy = ref(false)
const error = ref('')

const id = typeof props.initial.id === 'number' ? props.initial.id : undefined
const clear = reactive<Record<string, boolean>>({})

for (const f of fields[props.kind]) {
  const v = props.initial[f.key]
  form[f.key] = typeof v === 'string' || typeof v === 'number' ? v : f.initial
}

interface FieldSection {
  title?: string
  items: Field[]
}

const sections = computed<FieldSection[]>(() => {
  const list = fields[props.kind]
  if (props.kind !== 'servers') {
    return [{ items: list }]
  }
  const byKey = new Map(list.map((f) => [f.key, f]))
  const pick = (keys: string[]) => keys.map((k) => byKey.get(k)).filter((f): f is Field => Boolean(f))
  return [
    { title: '基础信息', items: pick(['name', 'provider', 'ip', 'env', 'status', 'expireAt', 'purpose']) },
    { title: 'SSH 登录凭据', items: pick(['sshAccount', 'sshPort', 'sshPassword']) },
    { title: '运维面板配置', items: pick(['panelType', 'panelUrl', 'panelAccount', 'panelPassword']) },
    {
      title: '归属关联与备注',
      items: pick(
        auth.can('asset:cloud_account:view') ? ['projectId', 'cloudAccountId', 'remark'] : ['projectId', 'remark']
      )
    }
  ]
})

onMounted(async () => {
  if (props.kind === 'services' && auth.canAny(['asset:server:view', 'asset:service:manage'])) {
    servers.value = await assetApi.list('servers').catch(() => [])
  }
  if (props.kind === 'servers' && auth.can('asset:cloud_account:view')) {
    clouds.value = await assetApi.list('cloudAccounts').catch(() => [])
  }
})

function selectHost(serverId: number | null | undefined) {
  if (!serverId) return
  const s = servers.value.find((item) => item.id === serverId)
  if (s) form.hostIp = s.ip
}

function isFullSpan(field: Field): boolean {
  return field.key === 'remark' || field.key === 'purpose' || field.key === 'consoleUrl'
}

async function save() {
  error.value = ''
  const data: Record<string, unknown> = {}
  for (const f of fields[props.kind]) {
    const v = form[f.key]
    if (f.required && (v == null || String(v).trim() === '')) {
      error.value = `请填写${f.label}`
      return
    }
    if (f.type === 'secret') {
      if (clear[f.key]) data[f.key] = null
      else if (v) data[f.key] = v
    } else if (v != null && v !== '') {
      data[f.key] = v
    } else if (id) {
      data[f.key] = ['purpose', 'systemModule'].includes(f.key) ? '' : null
    }
  }

  busy.value = true
  try {
    await assetApi.save(props.kind, id, data)
    ElMessage.success(id ? '资产信息已更新' : '资产已创建')
    await assets.changed()
    emit('close')
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '保存失败，请检查表单输入' : '保存失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="true"
    :title="`${id ? '编辑' : '新增'}${assetTitles[kind]}`"
    width="min(740px, 94vw)"
    :close-on-click-modal="false"
    align-center
    append-to-body
    destroy-on-close
    @closed="emit('close')"
  >
    <el-form label-position="top" class="edit-form-wrap" @submit.prevent="save">
      <div v-for="(sec, idx) in sections" :key="idx" class="form-section">
        <div v-if="sec.title" class="section-title">{{ sec.title }}</div>
        <div class="section-grid">
          <el-form-item
            v-for="f in sec.items"
            :key="f.key"
            :label="f.label"
            :required="f.required"
            :class="{ 'span-full': isFullSpan(f) }"
          >
            <el-select
              v-if="f.type === 'select'"
              v-model="form[f.key]"
              :filterable="f.key === 'provider'"
              :allow-create="f.key === 'provider'"
              :default-first-option="f.key === 'provider'"
              class="w-full"
            >
              <el-option v-for="(v, k) in f.options" :key="k" :label="v" :value="k" />
            </el-select>

            <el-select
              v-else-if="f.type === 'project'"
              v-model="form[f.key]"
              clearable
              filterable
              placeholder="可选，关联项目或客户线"
              class="w-full"
            >
              <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
            </el-select>

            <el-select
              v-else-if="f.type === 'host'"
              v-model="form[f.key]"
              clearable
              filterable
              placeholder="选择台账已有服务器自动带出 IP"
              class="w-full"
              @change="selectHost"
            >
              <el-option
                v-for="s in servers"
                :key="s.id"
                :label="`${s.ip} · ${s.name}`"
                :value="s.id"
              />
            </el-select>

            <el-select
              v-else-if="f.type === 'cloud'"
              v-model="form[f.key]"
              clearable
              filterable
              placeholder="可选，标注所属云账号"
              class="w-full"
            >
              <el-option
                v-for="c in clouds"
                :key="c.id"
                :label="`${c.provider} · ${c.entityName} (${c.account})`"
                :value="c.id"
              />
            </el-select>

            <el-input-number
              v-else-if="f.type === 'number'"
              :model-value="form[f.key] == null || form[f.key] === '' ? undefined : Number(form[f.key])"
              :precision="0"
              :min="f.key === 'redisDb' ? 0 : 1"
              :max="f.key === 'redisDb' ? 2147483647 : 65535"
              controls-position="right"
              class="w-full"
              @update:model-value="(v: number | undefined) => (form[f.key] = v)"
            />

            <el-date-picker
              v-else-if="f.type === 'date'"
              v-model="form[f.key]"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="选择日期"
              class="w-full"
            />

            <div v-else-if="f.type === 'secret'" class="secret-input-col">
              <el-input
                v-model="form[f.key]"
                type="password"
                show-password
                autocomplete="new-password"
                :disabled="clear[f.key]"
                :placeholder="id ? '留空保持原凭据不变' : '输入凭据（AES-256 加密入库）'"
              />
              <el-checkbox v-if="id" v-model="clear[f.key]" size="small">清空已存凭据</el-checkbox>
            </div>

            <el-input
              v-else-if="f.key === 'remark'"
              v-model="form[f.key]"
              type="textarea"
              :rows="2"
              placeholder="可选备注信息"
            />

            <el-input
              v-else
              v-model="form[f.key]"
              :placeholder="`请输入${f.label}`"
              @input="f.key === 'hostIp' && (form.serverId = null)"
            />
          </el-form-item>
        </div>
      </div>
    </el-form>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="mt-2" />

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="emit('close')">取消</el-button>
        <el-button type="primary" :loading="busy" @click="save">
          {{ id ? '保存修改' : '确认新增' }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.edit-form-wrap {
  max-height: 66vh;
  overflow-y: auto;
  padding-right: 4px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.section-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 16px;
}

.section-grid :deep(.el-form-item) {
  margin-bottom: 12px;
}

.section-grid :deep(.el-form-item__label) {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding-bottom: 4px;
  line-height: 1.3;
}

.span-full {
  grid-column: 1 / -1;
}

.secret-input-col {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 640px) {
  .section-grid {
    grid-template-columns: 1fr;
  }
}
</style>
