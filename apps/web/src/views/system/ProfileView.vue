<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Check,
  CopyDocument,
  FolderOpened,
  Key,
  Link,
  Lock,
  Promotion,
  Refresh
} from '@element-plus/icons-vue'
import type { YunxiaoEnterpriseConfigDTO } from '@proj-manager/shared'
import { authApi, yunxiaoApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import YunxiaoBindDialog from '@/components/yunxiao/YunxiaoBindDialog.vue'
import UserPermissionsDrawer from '@/components/system/UserPermissionsDrawer.vue'

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()
const myPermsOpen = ref(false)

// Profile
const profileForm = reactive({
  realName: auth.user?.realName || ''
})
const savingProfile = ref(false)

watch(
  () => auth.user?.realName,
  (next) => {
    if (next && !savingProfile.value && !profileForm.realName) {
      profileForm.realName = next
    }
  }
)

const isProfileDirty = computed(
  () => profileForm.realName.trim() !== (auth.user?.realName || '')
)

// Password
const pwdForm = reactive({
  oldPassword: '',
  newPassword: '',
  confirmPassword: ''
})
const savingPwd = ref(false)

const pwdChecks = computed(() => ({
  minLen: pwdForm.newPassword.length >= 6,
  diffOld: Boolean(pwdForm.newPassword) && pwdForm.newPassword !== pwdForm.oldPassword,
  matched: Boolean(pwdForm.confirmPassword) && pwdForm.newPassword === pwdForm.confirmPassword
}))

// Yunxiao
const yunxiaoConfig = reactive<YunxiaoEnterpriseConfigDTO>({
  apiBaseUrl: 'https://openapi-rdc.aliyuncs.com',
  defaultOrgId: '',
  defaultOrgName: ''
})
const bindDialogVisible = ref(false)
const reverifyingYunxiao = ref(false)

async function loadYunxiaoConfig() {
  try {
    const res = await yunxiaoApi.getConfig()
    Object.assign(yunxiaoConfig, res.config)
  } catch {
    // ignore if unavailable
  }
}

async function handleCopyUsername() {
  if (!auth.user?.username) return
  try {
    await copyText(auth.user.username)
    ElMessage.success('已复制登录账号')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function handleSaveProfile() {
  const realName = profileForm.realName.trim()
  if (!realName) {
    ElMessage.warning('显示姓名不能为空')
    return
  }
  savingProfile.value = true
  try {
    await authApi.updateProfile({ realName })
    await auth.fetchMe()
    profileForm.realName = auth.user?.realName || realName
    await workspace.refreshUsers()
    ElMessage.success('个人资料已更新')
  } finally {
    savingProfile.value = false
  }
}

async function handleChangePassword() {
  if (!pwdForm.oldPassword || !pwdForm.newPassword) {
    ElMessage.warning('请填写当前密码和新密码')
    return
  }
  if (pwdForm.newPassword.length < 6) {
    ElMessage.warning('新密码长度至少需要 6 位字符')
    return
  }
  if (pwdForm.newPassword === pwdForm.oldPassword) {
    ElMessage.warning('新密码不能与当前密码相同')
    return
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    ElMessage.warning('两次输入的新密码不一致，请重新核对')
    return
  }
  savingPwd.value = true
  try {
    await authApi.changePassword({
      oldPassword: pwdForm.oldPassword,
      newPassword: pwdForm.newPassword
    })
    Object.assign(pwdForm, { oldPassword: '', newPassword: '', confirmPassword: '' })
    ElMessage.success('登录密码已更新')
  } finally {
    savingPwd.value = false
  }
}

async function handleYunxiaoBound() {
  await auth.fetchMe()
  await workspace.refreshUsers()
}

async function handleReverifyYunxiao() {
  reverifyingYunxiao.value = true
  try {
    const res = await yunxiaoApi.reverifyBinding()
    await auth.fetchMe()
    ElMessage.success(
      `令牌校验有效：${res.binding.yunxiaoName || res.binding.yunxiaoUsername || res.binding.orgId}`
    )
  } finally {
    reverifyingYunxiao.value = false
  }
}

async function handleUnbindYunxiao() {
  try {
    await ElMessageBox.confirm(
      '解除绑定后，「代码管理」与「服务部署」将需要重新输入 PAT 令牌才能访问。确定解绑吗？',
      '解除云效绑定',
      {
        type: 'warning',
        confirmButtonText: '解除绑定',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return
  }
  await yunxiaoApi.unbind()
  await auth.fetchMe()
  ElMessage.success('已解除云效账号绑定')
}

function formatDateTime(iso: string | null | undefined, fmt = 'YYYY-MM-DD HH:mm') {
  if (!iso) return '—'
  return dayjs(iso).format(fmt)
}

onMounted(() => {
  profileForm.realName = auth.user?.realName || ''
  void loadYunxiaoConfig()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">个人设置</h1>
            <span class="pm-kicker">PERSONAL ACCOUNT</span>
          </div>
          <p class="page-sub">
            管理个人显示资料、账号安全密码与阿里云效个人访问令牌（PAT）绑定
          </p>
        </div>
      </div>
    </header>

    <div class="sys-scroll-body">
      <div class="profile-wrap">
        <!-- Identity Overview Card -->
        <section class="pm-card identity-card">
          <div class="identity-left">
            <div class="identity-avatar">
              {{ (auth.user?.realName || 'U').slice(0, 1) }}
            </div>
            <div class="min-w-0">
              <div class="identity-name-row">
                <h2 class="identity-name">{{ auth.user?.realName || '当前用户' }}</h2>
                <span
                  v-for="r in auth.roles"
                  :key="r.id"
                  class="pm-pill compact-pill"
                  :style="{
                    color: r.color,
                    backgroundColor: `${r.color}14`,
                    borderColor: `${r.color}3d`
                  }"
                >
                  <span class="pm-pill-dot" :style="{ background: r.color }" />
                  {{ r.name }}
                </span>
                <el-button
                  size="small"
                  link
                  type="primary"
                  @click="myPermsOpen = true"
                >
                  查看我的权限
                </el-button>
              </div>
              <div class="identity-meta">
                <button
                  type="button"
                  class="username-btn font-mono-code"
                  title="点击复制登录账号"
                  @click="handleCopyUsername"
                >
                  <span>@{{ auth.user?.username || '-' }}</span>
                  <el-icon :size="11"><CopyDocument /></el-icon>
                </button>
                <span class="meta-dot">·</span>
                <span>加入于 {{ formatDateTime(auth.user?.createdAt, 'YYYY-MM-DD') }}</span>
              </div>
            </div>
          </div>

          <div class="identity-right">
            <div class="status-item">
              <span class="status-label">账号状态</span>
              <span class="pm-pill compact-pill" style="color: #15803d; background: #f0fdf4; border-color: #bbf7d0">
                <span class="pm-pill-dot" style="background: #16a34a" />
                启用中
              </span>
            </div>
            <div class="status-item">
              <span class="status-label">云效交付权限</span>
              <span
                class="pm-pill compact-pill"
                :style="
                  auth.user?.yunxiaoBinding
                    ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                    : { color: '#b45309', backgroundColor: '#fffbeb', borderColor: '#fde68a' }
                "
              >
                <span
                  class="pm-pill-dot"
                  :style="{ background: auth.user?.yunxiaoBinding ? '#16a34a' : '#d97706' }"
                />
                {{ auth.user?.yunxiaoBinding ? '已绑定 PAT' : '未绑定' }}
              </span>
            </div>
          </div>
        </section>

        <!-- Main 2-column content -->
        <div class="profile-grid">
          <!-- Left: Profile & Password -->
          <div class="profile-col">
            <section class="pm-card section-card">
              <div class="section-head">
                <div>
                  <h3 class="section-title">基本信息</h3>
                  <p class="section-desc">显示姓名将同步展示在需求负责人、操作日志及看板成员列表中。</p>
                </div>
              </div>

              <el-form label-position="top" class="mt-4">
                <el-form-item label="登录账号">
                  <div class="flex gap-2 w-full">
                    <el-input :model-value="auth.user?.username" class="font-mono-code" disabled />
                    <el-button :icon="CopyDocument" title="复制登录账号" @click="handleCopyUsername" />
                  </div>
                  <div class="field-hint">登录账号由系统管理员统一维护，不可自行更改。</div>
                </el-form-item>

                <el-form-item label="显示姓名" required>
                  <el-input
                    v-model="profileForm.realName"
                    maxlength="64"
                    placeholder="请输入您的真实姓名"
                  />
                </el-form-item>

                <div class="flex items-center gap-3">
                  <el-button
                    type="primary"
                    :loading="savingProfile"
                    :disabled="!isProfileDirty || !profileForm.realName.trim()"
                    @click="handleSaveProfile"
                  >
                    保存个人资料
                  </el-button>
                  <span v-if="!isProfileDirty" class="text-xs text-slate-400">当前无未保存修改</span>
                </div>
              </el-form>
            </section>

            <section class="pm-card section-card">
              <div class="section-head">
                <div>
                  <h3 class="section-title flex items-center gap-1.5">
                    <el-icon :size="15" class="text-slate-500"><Lock /></el-icon>
                    <span>修改登录密码</span>
                  </h3>
                  <p class="section-desc">建议定期更新密码，并避免与外部系统密码重复。</p>
                </div>
              </div>

              <el-form label-position="top" class="mt-4">
                <el-form-item label="当前密码" required>
                  <el-input
                    v-model="pwdForm.oldPassword"
                    type="password"
                    show-password
                    autocomplete="current-password"
                    placeholder="请输入当前登录密码"
                  />
                </el-form-item>

                <el-form-item label="新密码" required>
                  <el-input
                    v-model="pwdForm.newPassword"
                    type="password"
                    show-password
                    autocomplete="new-password"
                    placeholder="请输入至少 6 位的新密码"
                  />
                </el-form-item>

                <el-form-item label="确认新密码" required>
                  <el-input
                    v-model="pwdForm.confirmPassword"
                    type="password"
                    show-password
                    autocomplete="new-password"
                    placeholder="请再次输入新密码"
                    @keyup.enter="handleChangePassword"
                  />
                </el-form-item>

                <div v-if="pwdForm.newPassword || pwdForm.confirmPassword" class="pwd-rules mb-4">
                  <span class="pwd-rule" :class="{ 'is-ok': pwdChecks.minLen }">
                    <el-icon :size="11"><Check /></el-icon>
                    至少 6 位字符
                  </span>
                  <span class="pwd-rule" :class="{ 'is-ok': pwdChecks.diffOld }">
                    <el-icon :size="11"><Check /></el-icon>
                    与当前密码不同
                  </span>
                  <span class="pwd-rule" :class="{ 'is-ok': pwdChecks.matched }">
                    <el-icon :size="11"><Check /></el-icon>
                    两次输入一致
                  </span>
                </div>

                <el-button type="primary" :loading="savingPwd" @click="handleChangePassword">
                  更新登录密码
                </el-button>
              </el-form>
            </section>
          </div>

          <!-- Right: Yunxiao PAT Binding -->
          <div class="profile-col">
            <section class="pm-card section-card">
              <div class="section-head">
                <div>
                  <h3 class="section-title flex items-center gap-2">
                    <span>云效账号绑定（Codeup / Flow）</span>
                    <span
                      class="pm-pill compact-pill"
                      :style="
                        auth.user?.yunxiaoBinding
                          ? { color: '#15803d', backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }
                          : { color: '#64748b', backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }
                      "
                    >
                      {{ auth.user?.yunxiaoBinding ? '已绑定' : '未绑定' }}
                    </span>
                  </h3>
                  <p class="section-desc">
                    绑定阿里云 RAM 子账号对应的云效个人访问令牌（PAT），即可在本工作台使用个人权限浏览代码仓库并触发服务部署。
                  </p>
                </div>
              </div>

              <!-- Bound State -->
              <template v-if="auth.user?.yunxiaoBinding">
                <div class="binding-grid mt-4">
                  <div class="binding-cell">
                    <div class="binding-label">云效成员身份</div>
                    <div class="binding-value flex items-center gap-1.5">
                      <el-icon class="text-emerald-600"><Check /></el-icon>
                      <span>{{ auth.user.yunxiaoBinding.yunxiaoName || '—' }}</span>
                      <span
                        v-if="auth.user.yunxiaoBinding.yunxiaoUsername"
                        class="font-mono-code text-xs text-slate-500"
                      >
                        ({{ auth.user.yunxiaoBinding.yunxiaoUsername }})
                      </span>
                    </div>
                  </div>

                  <div class="binding-cell">
                    <div class="binding-label">绑定企业组织</div>
                    <div class="binding-value">
                      <div>{{ auth.user.yunxiaoBinding.orgName || '企业组织' }}</div>
                      <div class="font-mono-code text-[11px] text-slate-500 mt-0.5">
                        {{ auth.user.yunxiaoBinding.orgId }}
                      </div>
                    </div>
                  </div>

                  <div class="binding-cell">
                    <div class="binding-label">个人访问令牌（AES-256 加密）</div>
                    <div class="binding-value font-mono-code text-xs">
                      {{ auth.user.yunxiaoBinding.tokenMask }}
                    </div>
                  </div>

                  <div class="binding-cell">
                    <div class="binding-label">最近校验时间</div>
                    <div class="binding-value font-mono-code text-xs text-slate-600">
                      {{ formatDateTime(auth.user.yunxiaoBinding.lastVerifiedAt) }}
                    </div>
                  </div>
                </div>

                <div class="binding-actions mt-4">
                  <el-button
                    :icon="Refresh"
                    :loading="reverifyingYunxiao"
                    @click="handleReverifyYunxiao"
                  >
                    重新校验令牌
                  </el-button>
                  <el-button type="primary" :icon="Key" @click="bindDialogVisible = true">
                    更换令牌 / 组织
                  </el-button>
                  <el-button type="danger" plain @click="handleUnbindYunxiao">
                    解除绑定
                  </el-button>
                </div>

                <div
                  v-if="auth.can('devops:repo:view') || auth.can('devops:deploy:view')"
                  class="quick-links mt-5"
                >
                  <span class="text-xs text-slate-500">快捷进入已授权模块：</span>
                  <div class="flex items-center gap-2 flex-wrap mt-2">
                    <el-button
                      v-if="auth.can('devops:repo:view')"
                      size="small"
                      :icon="FolderOpened"
                      @click="router.push('/code-repos')"
                    >
                      代码管理（Codeup）
                    </el-button>
                    <el-button
                      v-if="auth.can('devops:deploy:view')"
                      size="small"
                      :icon="Promotion"
                      @click="router.push('/deployments')"
                    >
                      服务部署（Flow）
                    </el-button>
                  </div>
                </div>
              </template>

              <!-- Unbound State -->
              <template v-else>
                <div class="unbound-guide mt-4">
                  <div class="guide-title">如何完成个人云效接入？</div>
                  <ol class="guide-steps">
                    <li>使用公司分配的阿里云 RAM 子账号登录云效，进入右上角「个人设置 → 个人访问令牌 → 新建令牌」。</li>
                    <li>
                      建议勾选权限：
                      <span class="scope-tag">组织管理（只读）</span>
                      <span class="scope-tag">Codeup 代码管理</span>
                      <span class="scope-tag">Flow 流水线</span>
                    </li>
                    <li>点击下方按钮粘贴令牌并验证，系统将加密保存您的凭据。</li>
                  </ol>

                  <div v-if="yunxiaoConfig.defaultOrgId" class="default-org-note">
                    <span class="text-slate-500">企业默认组织已配置：</span>
                    <strong>{{ yunxiaoConfig.defaultOrgName || '默认企业组织' }}</strong>
                    <span class="font-mono-code text-[11px] text-slate-500 ml-1">
                      ({{ yunxiaoConfig.defaultOrgId }})
                    </span>
                  </div>
                </div>

                <div class="mt-4 flex items-center gap-3 flex-wrap">
                  <el-button type="primary" :icon="Key" @click="bindDialogVisible = true">
                    立即绑定云效 PAT
                  </el-button>
                  <a
                    href="https://account-devops.aliyun.com/settings/personalAccessToken"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="ext-link"
                  >
                    <el-icon :size="13"><Link /></el-icon>
                    <span>去阿里云效生成令牌</span>
                  </a>
                </div>
              </template>
            </section>
          </div>
        </div>
      </div>
    </div>

    <YunxiaoBindDialog
      v-model="bindDialogVisible"
      :existing-binding="auth.user?.yunxiaoBinding"
      :enterprise-config="yunxiaoConfig"
      @saved="handleYunxiaoBound"
    />

    <UserPermissionsDrawer
      v-model="myPermsOpen"
      :user-id="auth.user?.id ?? null"
      :user-name="auth.user?.realName"
      :username="auth.user?.username"
    />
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
  flex-shrink: 0;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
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
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.sys-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 28px;
}

.profile-wrap {
  max-width: 1120px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.identity-card {
  padding: 18px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.identity-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.identity-avatar {
  width: 48px;
  height: 48px;
  border-radius: 14px;
  background: linear-gradient(135deg, #2563eb, #0d9488);
  color: #ffffff;
  font-size: 20px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  box-shadow: 0 4px 12px oklch(0.54 0.21 258 / 0.22);
}

.identity-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.identity-name {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
}

.identity-meta {
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
}

.username-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: color 120ms var(--ease-out-expo);
}

.username-btn:hover {
  color: var(--brand-primary);
}

.meta-dot {
  color: var(--border-strong);
}

.identity-right {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-wrap: wrap;
}

.status-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.status-label {
  font-size: 11px;
  color: var(--text-muted);
}

.profile-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 900px) {
  .profile-grid {
    grid-template-columns: 1fr;
  }
}

.profile-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.section-card {
  padding: 20px;
}

.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.section-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.01em;
}

.section-desc {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
}

.field-hint {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.pwd-rules {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.pwd-rule {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
  transition: color 120ms var(--ease-out-expo);
}

.pwd-rule.is-ok {
  color: #15803d;
  font-weight: 500;
}

.binding-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

@media (max-width: 560px) {
  .binding-grid {
    grid-template-columns: 1fr;
  }
}

.binding-cell {
  padding: 11px 12px;
  border-radius: 9px;
  background: oklch(0.98 0.005 250);
  border: 1px solid var(--border-subtle);
}

.binding-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 4px;
}

.binding-value {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  word-break: break-all;
}

.binding-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.binding-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.quick-links {
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
}

.quick-links :deep(.el-button + .el-button) {
  margin-left: 0;
}

.unbound-guide {
  padding: 14px 16px;
  border-radius: 10px;
  background: oklch(0.978 0.006 250);
  border: 1px solid var(--border-subtle);
}

.guide-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 8px;
}

.guide-steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.scope-tag {
  display: inline-block;
  padding: 0 6px;
  margin-right: 4px;
  border-radius: 4px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1d4ed8;
  font-size: 11px;
}

.default-org-note {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--border-default);
  font-size: 12px;
  color: var(--text-primary);
}

.ext-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--brand-primary);
  text-decoration: none;
}

.ext-link:hover {
  text-decoration: underline;
}
</style>
