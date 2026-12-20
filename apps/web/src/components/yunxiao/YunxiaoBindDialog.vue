<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, Key, Link } from '@element-plus/icons-vue'
import type {
  YunxiaoBindingSummaryDTO,
  YunxiaoEnterpriseConfigDTO,
  YunxiaoOrganizationDTO,
  YunxiaoUserProfileDTO
} from '@proj-manager/shared'
import { yunxiaoApi } from '@/api'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  targetUser?: {
    id: number
    realName: string
    username: string
    yunxiaoBinding?: YunxiaoBindingSummaryDTO | null
  } | null
  existingBinding?: YunxiaoBindingSummaryDTO | null
  enterpriseConfig?: YunxiaoEnterpriseConfigDTO | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'saved', binding: YunxiaoBindingSummaryDTO): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const currentBinding = computed(() => props.targetUser?.yunxiaoBinding ?? props.existingBinding ?? null)
const dialogTitle = computed(() => {
  if (props.targetUser) {
    return `为「${props.targetUser.realName}」绑定云效账号`
  }
  return currentBinding.value ? '更新云效账号绑定' : '绑定云效账号（PAT）'
})

const form = reactive({
  token: '',
  orgId: '',
  orgName: ''
})

const verifying = ref(false)
const saving = ref(false)
const verifiedProfile = ref<YunxiaoUserProfileDTO | null>(null)
const organizations = ref<YunxiaoOrganizationDTO[]>([])
const defaultOrgId = ref('')
const defaultOrgName = ref('')

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    verifiedProfile.value = null
    organizations.value = []
    form.token = ''

    let cfg = props.enterpriseConfig || null
    if (!cfg) {
      try {
        const res = await yunxiaoApi.getConfig()
        cfg = res.config
      } catch {
        cfg = null
      }
    }

    defaultOrgId.value = cfg?.defaultOrgId || ''
    defaultOrgName.value = cfg?.defaultOrgName || ''

    form.orgId = currentBinding.value?.orgId || defaultOrgId.value
    form.orgName = currentBinding.value?.orgName || defaultOrgName.value
  }
)

async function handleVerify() {
  if (!form.token.trim()) {
    ElMessage.warning('请先粘贴云效个人访问令牌（PAT）')
    return
  }
  verifying.value = true
  try {
    const res = await yunxiaoApi.verifyBinding(form.token.trim())
    verifiedProfile.value = res.profile
    organizations.value = res.organizations

    if (res.organizations.length > 0) {
      const preferred =
        res.organizations.find((o) => o.organizationId === form.orgId) ||
        res.organizations.find((o) => o.organizationId === defaultOrgId.value) ||
        res.organizations[0]
      if (preferred) {
        form.orgId = preferred.organizationId
        form.orgName = preferred.organizationName
      }
    }
    ElMessage.success(`令牌验证通过：${res.profile.name || res.profile.username}`)
  } finally {
    verifying.value = false
  }
}

watch(
  () => form.token,
  () => {
    if (verifiedProfile.value || organizations.value.length > 0) {
      verifiedProfile.value = null
      organizations.value = []
    }
  }
)

watch(
  () => form.orgId,
  (val) => {
    const trimmed = val.trim()
    const matched = organizations.value.find((o) => o.organizationId === trimmed)
    if (matched) {
      form.orgName = matched.organizationName
    } else if (trimmed === currentBinding.value?.orgId) {
      form.orgName = currentBinding.value.orgName || ''
    } else if (trimmed === defaultOrgId.value) {
      form.orgName = defaultOrgName.value
    } else {
      form.orgName = ''
    }
  }
)

function handleOrgChange(val: string) {
  const matched = organizations.value.find((o) => o.organizationId === val)
  form.orgName = matched ? matched.organizationName : ''
}

async function handleSave() {
  if (!currentBinding.value && !form.token.trim()) {
    ElMessage.warning('首次绑定必须输入云效个人访问令牌（PAT）')
    return
  }
  if (!form.orgId.trim()) {
    ElMessage.warning('请选择或填写云效组织 ID')
    return
  }

  saving.value = true
  try {
    const payload = {
      token: form.token.trim() || undefined,
      orgId: form.orgId.trim(),
      orgName: form.orgName.trim() || null
    }
    const res = props.targetUser
      ? await yunxiaoApi.saveUserBinding(props.targetUser.id, payload)
      : await yunxiaoApi.saveBinding(payload)
    ElMessage.success(
      `已绑定云效账号：${res.binding.yunxiaoName || res.binding.yunxiaoUsername || res.binding.orgId}`
    )
    emit('saved', res.binding)
    visible.value = false
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer v-model="visible" :title="dialogTitle" size="sm" mode="form">
    <div class="bind-guide">
      <div class="bind-guide-head">
        <span class="font-semibold text-slate-800">30 秒获取云效个人访问令牌（PAT）</span>
        <a
          href="https://account-devops.aliyun.com/settings/personalAccessToken"
          target="_blank"
          rel="noopener noreferrer"
          class="guide-link"
        >
          <el-icon :size="13"><Link /></el-icon>
          去云效生成令牌
        </a>
      </div>
      <ol class="bind-steps">
        <li>使用公司分配的阿里云 RAM 子账号登录云效，进入右上角「个人设置 → 个人访问令牌 → 新建令牌」。</li>
        <li>
          建议勾选权限：
          <span class="scope-tag">组织管理（只读）</span>
          <span class="scope-tag">代码管理 Codeup（只读/读写）</span>
          <span class="scope-tag">流水线 Flow（读写）</span>
        </li>
        <li>粘贴生成的 PAT（如 <code>pt-xxxx...</code>），验证后即自动匹配您的云效账号与企业组织，服务端加密存储。</li>
      </ol>
    </div>

    <div v-if="currentBinding" class="current-banner">
      <div class="text-xs text-slate-500">当前已绑定账号</div>
      <div class="mt-1 flex items-center justify-between gap-2 text-sm">
        <span class="font-medium text-slate-800">
          {{ currentBinding.yunxiaoName || currentBinding.yunxiaoUsername || '已验证云效成员' }}
          <span v-if="currentBinding.yunxiaoUsername" class="font-mono-code text-xs text-slate-500 ml-1">
            ({{ currentBinding.yunxiaoUsername }})
          </span>
        </span>
        <span class="font-mono-code text-xs text-slate-500">{{ currentBinding.tokenMask }}</span>
      </div>
    </div>

    <el-form label-position="top" class="mt-4">
      <el-form-item :label="currentBinding ? '新个人访问令牌 PAT（留空则沿用已保存令牌）' : '云效个人访问令牌（PAT）'" :required="!currentBinding">
        <div class="flex gap-2 w-full">
          <el-input
            v-model="form.token"
            type="password"
            show-password
            placeholder="pt-xxxxxxxxxxxxxxxxxxxxxxxx"
            autocomplete="off"
            @keyup.enter="handleVerify"
          >
            <template #prefix>
              <el-icon><Key /></el-icon>
            </template>
          </el-input>
          <el-button :loading="verifying" :disabled="!form.token.trim()" @click="handleVerify">验证令牌</el-button>
        </div>
      </el-form-item>

      <div v-if="verifiedProfile" class="verified-box">
        <el-icon class="text-emerald-600 mt-0.5"><Check /></el-icon>
        <div class="text-xs leading-relaxed">
          <div class="font-semibold text-emerald-800">
            身份验证成功：{{ verifiedProfile.name || verifiedProfile.username }}
            <span v-if="verifiedProfile.username" class="font-mono-code font-normal ml-1">
              ({{ verifiedProfile.username }})
            </span>
          </div>
          <div class="text-emerald-700">
            云效 UserID：<span class="font-mono-code">{{ verifiedProfile.id || '-' }}</span>
            <span v-if="verifiedProfile.email"> · {{ verifiedProfile.email }}</span>
          </div>
        </div>
      </div>

      <el-form-item label="云效企业组织 ID（默认已填充企业组织）" required class="mt-3">
        <el-select
          v-if="organizations.length > 0"
          v-model="form.orgId"
          filterable
          allow-create
          default-first-option
          class="w-full"
          placeholder="选择或输入组织 ID"
          @change="handleOrgChange"
        >
          <el-option
            v-for="org in organizations"
            :key="org.organizationId"
            :label="`${org.organizationName} (${org.organizationId})`"
            :value="org.organizationId"
          />
        </el-select>
        <el-input
          v-else
          v-model="form.orgId"
          placeholder="例如：your-yunxiao-org-id"
          class="font-mono-code"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="handleSave">验证并保存绑定</el-button>
    </template>
  </AppDrawer>
</template>

<style scoped>
.bind-guide {
  background: oklch(0.975 0.008 250);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  padding: 12px 14px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.bind-guide-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.guide-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--brand-primary);
  text-decoration: none;
  font-weight: 500;
}

.guide-link:hover {
  text-decoration: underline;
}

.bind-steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  line-height: 1.55;
}

.scope-tag {
  display: inline-block;
  padding: 1px 6px;
  margin-right: 4px;
  border-radius: 4px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1d4ed8;
  font-size: 11.5px;
}

.current-banner {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}

.verified-box {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  margin-bottom: 8px;
}
</style>
