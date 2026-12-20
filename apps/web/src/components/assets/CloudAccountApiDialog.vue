<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { CircleCheck, CircleClose, CopyDocument, Key, Lock, Warning } from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import type { AliyunApiTestResultDTO, AssetCloudAccountDTO } from '@proj-manager/shared'
import { assetApi } from '@/api'
import { useAssetsStore } from '@/stores/assets'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  account: AssetCloudAccountDTO
}>()

const emit = defineEmits<{
  close: []
  saved: []
}>()

const assets = useAssetsStore()

const form = reactive({
  apiEnabled: props.account.apiEnabled,
  apiAccessKeyId: '',
  apiAccessKeySecret: '',
  clearApiKey: false,
  apiDnsReadOnly: props.account.apiDnsReadOnly
})

const policyJson = ref('')
const showPolicy = ref(false)
const testing = ref(false)
const saving = ref(false)
const error = ref('')
const testResult = ref<AliyunApiTestResultDTO | null>(null)

onMounted(async () => {
  try {
    policyJson.value = await assetApi.getAliyunPolicy()
  } catch {
    // ignore
  }
})

watch(
  () => [form.apiAccessKeyId, form.apiAccessKeySecret, form.clearApiKey],
  () => {
    if (testResult.value) testResult.value = null
  }
)

async function copyPolicy() {
  if (!policyJson.value) return
  try {
    await copyText(policyJson.value)
    ElMessage.success('已复制阿里云最小权限 RAM 策略 JSON')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function handleTest() {
  error.value = ''
  testResult.value = null
  testing.value = true
  try {
    testResult.value = await assetApi.testCloudApi(props.account.id, {
      accessKeyId: form.apiAccessKeyId.trim() || undefined,
      accessKeySecret: form.apiAccessKeySecret.trim() || undefined
    })
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '连通性测试失败' : '连通性测试失败'
  } finally {
    testing.value = false
  }
}

async function handleSave() {
  error.value = ''
  if (form.apiEnabled && !form.clearApiKey) {
    const hasId = Boolean(form.apiAccessKeyId.trim() || props.account.hasApiKey)
    const hasSec = Boolean(form.apiAccessKeySecret.trim() || props.account.hasApiKey)
    if (!hasId || !hasSec) {
      error.value = '启用阿里云 OpenAPI 前请同时填写 RAM AccessKey ID 和 AccessKey Secret'
      return
    }
  }

  saving.value = true
  try {
    await assetApi.saveCloudApiConfig(props.account.id, {
      apiEnabled: form.clearApiKey ? false : form.apiEnabled,
      apiAccessKeyId: form.apiAccessKeyId.trim() || undefined,
      apiAccessKeySecret: form.apiAccessKeySecret.trim() || undefined,
      clearApiKey: form.clearApiKey || undefined,
      apiDnsReadOnly: form.apiDnsReadOnly
    })
    ElMessage.success('阿里云 OpenAPI 配置已保存')
    await assets.changed()
    emit('saved')
    emit('close')
  } catch (e) {
    error.value = isAxiosError(e) ? e.response?.data?.message || '保存配置失败' : '保存配置失败'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="true"
    size="md"
    mode="form"
    @closed="emit('close')"
  >
    <template #header>
      <div class="api-dialog-head">
        <div class="head-title-row">
          <el-icon :size="16" class="text-orange-600"><Key /></el-icon>
          <span class="head-title">阿里云 OpenAPI 接入配置</span>
          <span class="subject-tag">{{ account.entityName }}</span>
        </div>
        <div class="head-sub font-mono-code">登录账号：{{ account.account }}</div>
      </div>
    </template>

    <div class="api-dialog-body">
      <div class="security-tip">
        <el-icon :size="15" class="text-amber-600 shrink-0 mt-0.5"><Warning /></el-icon>
        <div>
          <strong>强烈建议使用阿里云 RAM 子账号 AccessKey（禁止使用主账号 AK）</strong>。只需授予云解析 DNS 权限与域名列表只读权限即可，凭据在服务端采用 AES-256-GCM 加密存储且永不下发前端。
        </div>
      </div>

      <el-form label-position="top" class="api-form" @submit.prevent="handleSave">
        <div class="switch-grid">
          <div class="switch-card">
            <div class="switch-meta">
              <div class="switch-title">启用域名与解析 OpenAPI</div>
              <div class="switch-desc">开启后可一键同步该主体下域名列表、到期日，并在线操作云解析 DNS 记录</div>
            </div>
            <el-switch v-model="form.apiEnabled" :disabled="form.clearApiKey" />
          </div>

          <div class="switch-card">
            <div class="switch-meta">
              <div class="switch-title">
                <el-icon :size="13" class="text-amber-600"><Lock /></el-icon>
                <span>主体级 DNS 只读保护锁</span>
              </div>
              <div class="switch-desc">锁定后，该主体名下所有域名均仅允许查看与探活，禁止直接增删改解析（防止误改核心客户生产主体）</div>
            </div>
            <el-switch v-model="form.apiDnsReadOnly" />
          </div>
        </div>

        <div class="ak-grid">
          <el-form-item label="RAM AccessKey ID">
            <el-input
              v-model="form.apiAccessKeyId"
              autocomplete="off"
              :disabled="form.clearApiKey"
              :placeholder="
                account.apiAccessKeyIdMask
                  ? `已配置（${account.apiAccessKeyIdMask}），留空保持不变`
                  : '例如 LTAI5t...'
              "
            />
          </el-form-item>

          <el-form-item label="RAM AccessKey Secret">
            <el-input
              v-model="form.apiAccessKeySecret"
              type="password"
              show-password
              autocomplete="new-password"
              :disabled="form.clearApiKey"
              :placeholder="
                account.hasApiKey ? '已加密保存，留空保持不变' : '请输入 RAM AccessKey Secret'
              "
            />
          </el-form-item>
        </div>

        <div class="ak-tools">
          <el-checkbox v-if="account.hasApiKey" v-model="form.clearApiKey" size="small">
            清空已保存的 AccessKey 并停用 API
          </el-checkbox>
          <span v-else class="text-xs text-slate-400">支持先点击右侧「测试连通与权限」再保存</span>

          <div class="ak-tools-right">
            <el-button size="small" link type="primary" @click="showPolicy = !showPolicy">
              {{ showPolicy ? '收起最小权限策略 JSON' : '查看最小权限 RAM Policy' }}
            </el-button>
            <el-button size="small" :loading="testing" :disabled="form.clearApiKey" @click="handleTest">
              测试连通与权限
            </el-button>
          </div>
        </div>
      </el-form>

      <!-- Test Result -->
      <div v-if="testResult" class="test-result-box">
        <div class="test-row" :class="testResult.alidns.ok ? 'is-ok' : 'is-err'">
          <el-icon :size="15">
            <CircleCheck v-if="testResult.alidns.ok" />
            <CircleClose v-else />
          </el-icon>
          <span>{{ testResult.alidns.message }}</span>
        </div>
        <div class="test-row" :class="testResult.domain.ok ? 'is-ok' : 'is-warn'">
          <el-icon :size="15">
            <CircleCheck v-if="testResult.domain.ok" />
            <Warning v-else />
          </el-icon>
          <span>{{ testResult.domain.message }}</span>
        </div>
      </div>

      <!-- RAM Policy JSON -->
      <div v-if="showPolicy && policyJson" class="policy-box">
        <div class="policy-head">
          <span>阿里云 RAM 自定义权限策略模板（复制后在阿里云 RAM → 权限策略 → 创建权限策略 → 脚本编辑中粘贴）</span>
          <el-button size="small" link type="primary" :icon="CopyDocument" @click="copyPolicy">
            复制 JSON
          </el-button>
        </div>
        <pre class="policy-code font-mono-code">{{ policyJson }}</pre>
      </div>

      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="emit('close')">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">保存配置</el-button>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.api-dialog-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.head-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.head-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.subject-tag {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: 999px;
  background: #fff7ed;
  color: #c2410c;
  border: 1px solid #fed7aa;
}

.head-sub {
  font-size: 12px;
  color: var(--text-muted);
}

.api-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.security-tip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  font-size: 12px;
  color: #92400e;
  line-height: 1.5;
}

.switch-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}

.switch-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.988 0.004 250);
}

.switch-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.switch-title {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.switch-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.ak-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 14px;
}

.ak-grid :deep(.el-form-item) {
  margin-bottom: 10px;
}

.ak-grid :deep(.el-form-item__label) {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  padding-bottom: 4px;
}

.ak-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.ak-tools-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.test-result-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
}

.test-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 12px;
  line-height: 1.45;
}

.test-row.is-ok {
  color: #15803d;
}

.test-row.is-warn {
  color: #b45309;
}

.test-row.is-err {
  color: #b91c1c;
}

.policy-box {
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  overflow: hidden;
}

.policy-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  background: oklch(0.975 0.005 250);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.policy-code {
  margin: 0;
  padding: 10px 12px;
  max-height: 220px;
  overflow: auto;
  font-size: 11.5px;
  line-height: 1.5;
  background: #0f172a;
  color: #e2e8f0;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 640px) {
  .switch-grid,
  .ak-grid {
    grid-template-columns: 1fr;
  }
}
</style>
