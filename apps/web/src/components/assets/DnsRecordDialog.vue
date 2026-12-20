<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { isAxiosError } from 'axios'
import {
  DNS_RECORD_LINE_OPTIONS,
  DNS_RECORD_TYPE_LIST,
  DNS_TTL_OPTIONS,
  type AssetDomainDTO,
  type AssetServerDTO,
  type DnsRecordDTO,
  type DnsRecordType
} from '@proj-manager/shared'
import { assetApi } from '@/api'
import { ENV_META, getSubjectPalette } from './ui'
import AppDialog from '@/components/common/AppDialog.vue'

const props = defineProps<{
  domain: AssetDomainDTO
  record?: DnsRecordDTO | null
  servers: AssetServerDTO[]
}>()

const emit = defineEmits<{
  close: []
  saved: []
}>()

const isEdit = computed(() => Boolean(props.record))
const subjectName = computed(() => props.domain.cloudAccount?.entityName || '未绑定主体')
const subjectPalette = computed(() => getSubjectPalette(props.domain.cloudAccountId, subjectName.value))

const form = reactive({
  rr: props.record?.rr ?? '',
  type: (props.record?.type ?? 'A') as DnsRecordType,
  value: props.record?.value ?? '',
  ttl: props.record?.ttl ?? 600,
  line: props.record?.line ?? 'default',
  priority: props.record?.priority ?? 10,
  remark: props.record?.remark ?? ''
})

const selectedServerId = ref<number | undefined>(
  props.record?.type === 'A'
    ? props.servers.find((s) => s.ip === props.record?.value)?.id
    : undefined
)

const saving = ref(false)
const error = ref('')

const normalizedRr = computed(() => {
  let rr = form.rr.trim()
  if (!rr) return ''
  const lowerDomain = props.domain.domainName.toLowerCase()
  const lowerRr = rr.toLowerCase().replace(/\.+$/, '')
  if (lowerRr === lowerDomain) return '@'
  if (lowerRr.endsWith(`.${lowerDomain}`)) {
    rr = rr.slice(0, rr.length - props.domain.domainName.length - 1).replace(/\.+$/, '')
  }
  return rr
})

const previewFqdn = computed(() => {
  if (!normalizedRr.value) return `<主机记录>.${props.domain.domainName}`
  return normalizedRr.value === '@'
    ? props.domain.domainName
    : `${normalizedRr.value}.${props.domain.domainName}`
})

const valuePlaceholder = computed(() => {
  switch (form.type) {
    case 'A':
      return '输入 IPv4 地址（或从上方服务器台账快选）'
    case 'AAAA':
      return '输入 IPv6 地址，例如 2408:4001::1'
    case 'CNAME':
      return '输入目标域名，例如 cdn.example.com'
    case 'TXT':
      return '输入文本值，例如微信/SSL 验证字符串'
    case 'MX':
      return '输入邮件服务器域名，例如 mxn.mxhichina.com'
    case 'NS':
      return '输入域名服务器地址'
    case 'SRV':
      return '格式：优先级 权重 端口 目标地址'
    case 'CAA':
      return '例如：0 issue "letsencrypt.org"'
    default:
      return '输入完整跳转目标 URL，例如 https://example.com'
  }
})

function handleSelectServer(serverId: number | undefined) {
  if (!serverId) return
  const srv = props.servers.find((s) => s.id === serverId)
  if (!srv) return
  form.value = srv.ip
  if (!form.remark.trim()) {
    form.remark = `${srv.name}（${ENV_META[srv.env].label}）`
  }
}

function applyQuickRr(val: string) {
  form.rr = val
}

function isHighRiskEdit(): boolean {
  if (!isEdit.value || !props.record) return false
  const rrChanged = normalizedRr.value !== props.record.rr
  const typeChanged = form.type !== props.record.type
  const valueChanged = form.value.trim() !== props.record.value
  const criticalRr = ['@', '*', 'www'].includes(props.record.rr) || ['@', '*', 'www'].includes(normalizedRr.value)
  const criticalType = props.record.type === 'MX' || form.type === 'MX'
  return rrChanged || typeChanged || valueChanged || criticalRr || criticalType
}

async function handleSave() {
  error.value = ''
  const rr = normalizedRr.value
  const value = form.value.trim()
  if (!rr) {
    error.value = '请填写主机记录（主域名请填 @）'
    return
  }
  if (!value) {
    error.value = '请填写记录值'
    return
  }

  if (isEdit.value && props.record && isHighRiskEdit()) {
    const oldFqdn = props.record.fullDomain
    const oldBrief = `${props.record.type}  ${props.record.value}  (TTL ${props.record.ttl})`
    const newBrief = `${form.type}  ${value}  (TTL ${form.ttl})`
    try {
      await ElMessageBox.confirm(
        `所属主体：【${subjectName.value}】\n目标域名：${oldFqdn}${oldFqdn !== previewFqdn.value ? ` → ${previewFqdn.value}` : ''}\n\n变更前：${oldBrief}\n变更后：${newBrief}\n\n修改后将实时提交到阿里云云解析，确认继续吗？`,
        '确认修改 DNS 解析记录',
        {
          type: 'warning',
          confirmButtonText: '确认提交到阿里云',
          cancelButtonText: '取消',
          customStyle: { whiteSpace: 'pre-line' }
        }
      )
    } catch {
      return
    }
  }

  saving.value = true
  try {
    const payload = {
      rr,
      type: form.type,
      value,
      ttl: Number(form.ttl) || 600,
      line: form.line || 'default',
      priority: form.type === 'MX' ? Number(form.priority) || 10 : null,
      remark: form.remark.trim()
    }

    if (isEdit.value && props.record) {
      const res = await assetApi.updateDnsRecord(props.domain.id, props.record.recordId, payload)
      if (res.unchanged) {
        ElMessage.info('解析记录未发生变化')
      } else if (res.remarkWarning) {
        ElMessage.warning(`解析记录已更新，但备注写入提示：${res.remarkWarning}`)
      } else {
        ElMessage.success(`解析记录 ${previewFqdn.value} 已同步更新至阿里云`)
      }
    } else {
      const res = await assetApi.createDnsRecord(props.domain.id, payload)
      if (res.remarkWarning) {
        ElMessage.warning(`解析记录已新增，但备注写入提示：${res.remarkWarning}`)
      } else {
        ElMessage.success(`解析记录 ${previewFqdn.value} 已新增至阿里云`)
      }
    }
    emit('saved')
    emit('close')
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '提交阿里云解析失败' : '提交阿里云解析失败'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDialog
    :model-value="true"
    :title="isEdit ? '修改阿里云解析记录' : '新增阿里云解析记录'"
    size="sm"
    mode="form"
    @closed="emit('close')"
  >
    <!-- Prominent Subject Guard Banner -->
    <div
      class="subject-guard"
      :style="{
        backgroundColor: subjectPalette.bg,
        borderColor: subjectPalette.border,
        color: subjectPalette.color
      }"
    >
      <span class="guard-dot" :style="{ background: subjectPalette.dot }" />
      <span>当前操作主体：<strong>{{ subjectName }}</strong></span>
      <span class="guard-sep">·</span>
      <span class="font-mono-code font-semibold">{{ domain.domainName }}</span>
    </div>

    <el-form label-position="top" class="dns-form" @submit.prevent="handleSave">
      <div class="form-row-2">
        <el-form-item label="记录类型" required>
          <el-select v-model="form.type" class="w-full" @change="form.type !== 'A' && (selectedServerId = undefined)">
            <el-option v-for="t in DNS_RECORD_TYPE_LIST" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>

        <el-form-item label="主机记录 (RR)" required>
          <el-input
            v-model="form.rr"
            placeholder="例如 api、www、@、*"
            autocomplete="off"
          />
          <div class="rr-helper">
            <div class="quick-rrs">
              <button type="button" class="rr-chip" :class="{ 'is-active': normalizedRr === '@' }" @click="applyQuickRr('@')">@ 主域</button>
              <button type="button" class="rr-chip" :class="{ 'is-active': normalizedRr === 'www' }" @click="applyQuickRr('www')">www</button>
              <button type="button" class="rr-chip" :class="{ 'is-active': normalizedRr === '*' }" @click="applyQuickRr('*')">* 泛解析</button>
            </div>
            <span
              class="fqdn-preview font-mono-code truncate"
              :class="{ 'is-empty': !normalizedRr }"
              :title="previewFqdn"
            >
              → {{ previewFqdn }}
            </span>
          </div>
        </el-form-item>
      </div>

      <!-- Quick Server Selector for A record -->
      <el-form-item v-if="form.type === 'A' && servers.length > 0" label="从服务器台账快选 IP（可选）">
        <el-select
          v-model="selectedServerId"
          clearable
          filterable
          placeholder="选择已有服务器自动填入 IP 与备注，也可直接在下方手填任意 IP"
          class="w-full"
          @change="handleSelectServer"
        >
          <el-option
            v-for="s in servers"
            :key="s.id"
            :value="s.id"
            :label="`${s.ip}  ·  ${s.name}（${ENV_META[s.env].label}）`"
          />
        </el-select>
      </el-form-item>

      <el-form-item label="记录值" required>
        <el-input
          v-model="form.value"
          :type="form.type === 'TXT' ? 'textarea' : 'text'"
          :rows="2"
          :placeholder="valuePlaceholder"
          autocomplete="off"
          @input="selectedServerId = undefined"
        />
      </el-form-item>

      <div class="form-row-3">
        <el-form-item label="解析线路">
          <el-select v-model="form.line" filterable allow-create default-first-option class="w-full">
            <el-option
              v-for="opt in DNS_RECORD_LINE_OPTIONS"
              :key="opt.value"
              :label="opt.label"
              :value="opt.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="TTL（生存时间）">
          <el-select v-model="form.ttl" filterable allow-create default-first-option class="w-full">
            <el-option
              v-for="opt in DNS_TTL_OPTIONS"
              :key="opt.value"
              :label="opt.label"
              :value="opt.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item v-if="form.type === 'MX'" label="MX 优先级 (1~50)" required>
          <el-input-number
            v-model="form.priority"
            :min="1"
            :max="50"
            :precision="0"
            controls-position="right"
            class="w-full"
          />
        </el-form-item>
      </div>

      <el-form-item label="备注（同步写入阿里云记录备注）">
        <el-input
          v-model="form.remark"
          placeholder="例如：核心业务生产网关 / 域名归属校验"
          maxlength="255"
          show-word-limit
        />
      </el-form-item>
    </el-form>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="mt-2" />

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="emit('close')">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">
          {{ isEdit ? '保存并同步阿里云' : '新增解析记录' }}
        </el-button>
      </div>
    </template>
  </AppDialog>
</template>

<style scoped>
.subject-guard {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 12px;
  margin-bottom: 14px;
  border-radius: 8px;
  border: 1px solid transparent;
  font-size: 12.5px;
}

.guard-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.guard-sep {
  opacity: 0.45;
}

.dns-form :deep(.el-form-item) {
  margin-bottom: 12px;
}

.dns-form :deep(.el-form-item__label) {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding-bottom: 4px;
}

.form-row-2 {
  display: grid;
  grid-template-columns: 160px minmax(0, 1fr);
  gap: 0 14px;
}

.form-row-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 0 12px;
}

.rr-helper {
  width: 100%;
  margin-top: 5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.quick-rrs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.rr-chip {
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  cursor: pointer;
  line-height: 1.4;
}

.rr-chip:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

.rr-chip.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.fqdn-preview {
  font-size: 11.5px;
  color: var(--brand-primary);
  max-width: 240px;
}

.fqdn-preview.is-empty {
  color: var(--text-muted);
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
