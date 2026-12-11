<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Refresh } from '@element-plus/icons-vue'
import { apiTokenApi } from '@/api'
import type { ApiTokenDTO } from '@/api'

// API 令牌（MCP / CLI / Agent 用）
const tokens = ref<ApiTokenDTO[]>([])
const loadingTokens = ref(false)
const tokenDialogVisible = ref(false)
const tokenForm = reactive({ name: '', expiresInDays: 90 })
const newTokenPlain = ref('')

async function loadTokens() {
  loadingTokens.value = true
  try {
    tokens.value = await apiTokenApi.list()
  } catch {
    ElMessage.error('读取令牌失败')
  } finally {
    loadingTokens.value = false
  }
}

function openCreateToken() {
  tokenForm.name = ''
  tokenForm.expiresInDays = 90
  newTokenPlain.value = ''
  tokenDialogVisible.value = true
}

async function createToken() {
  if (!tokenForm.name.trim()) {
    ElMessage.warning('请填写令牌用途')
    return
  }
  try {
    const res = await apiTokenApi.create({
      name: tokenForm.name.trim(),
      expiresInDays: tokenForm.expiresInDays || undefined
    })
    newTokenPlain.value = res.token
    await loadTokens()
    ElMessage.success('令牌已创建，请立即复制')
  } catch (err: unknown) {
    ElMessage.error((err as { response?: { data?: { message?: string } } })?.response?.data?.message || '创建失败')
  }
}

async function copyToken() {
  try {
    await navigator.clipboard.writeText(newTokenPlain.value)
    ElMessage.success('已复制到剪贴板')
  } catch {
    ElMessage.warning('复制失败，请手动选中复制')
  }
}

async function revokeToken(row: ApiTokenDTO) {
  try {
    await ElMessageBox.confirm(
      `吊销后使用该令牌的 Agent / 脚本会立即失效，确定吊销「${row.name}」？`,
      '吊销令牌',
      { type: 'warning', confirmButtonText: '吊销', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    await apiTokenApi.revoke(row.id)
    await loadTokens()
    ElMessage.success('已吊销')
  } catch (err: unknown) {
    ElMessage.error((err as { response?: { data?: { message?: string } } })?.response?.data?.message || '吊销失败')
  }
}

onMounted(() => {
  void loadTokens()
})
</script>

<template>
  <div class="sys-page">
    <header class="sys-header">
      <div class="header-top">
        <div>
          <div class="title-row">
            <h1 class="page-title">API 令牌</h1>
            <span class="pm-kicker">API TOKENS</span>
          </div>
          <p class="page-sub">
            供 MCP / CLI / Agent 使用的长期凭据。明文只在创建时显示一次；吊销后立即失效
          </p>
        </div>
        <div class="header-actions">
          <el-button size="small" :icon="Refresh" :loading="loadingTokens" @click="loadTokens">刷新</el-button>
          <el-button size="small" type="primary" :icon="Plus" @click="openCreateToken">新建令牌</el-button>
        </div>
      </div>
    </header>

    <div class="sys-body">
  <div class="pm-card overflow-hidden">
    <el-table v-loading="loadingTokens" :data="tokens" size="small" empty-text="还没有令牌">
      <el-table-column prop="name" label="用途" min-width="150" />
      <el-table-column label="令牌" width="190">
        <template #default="{ row }">
          <span class="font-mono-code text-xs">{{ row.masked }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag size="small" :type="row.revokedAt ? 'info' : 'success'" effect="plain">
            {{ row.revokedAt ? '已吊销' : '有效' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="最近使用" width="150">
        <template #default="{ row }">
          <span class="text-xs">{{ row.lastUsedAt ? row.lastUsedAt.replace('T', ' ').slice(0, 16) : '从未' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="过期时间" width="150">
        <template #default="{ row }">
          <span class="text-xs">{{ row.expiresAt ? row.expiresAt.slice(0, 10) : '长期' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="80" align="right">
        <template #default="{ row }">
          <el-button link type="danger" size="small" :disabled="Boolean(row.revokedAt)" @click="revokeToken(row)">
            吊销
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>

  <div class="pm-card mt-4 p-4 text-xs text-slate-600 leading-6">
    <p class="mb-1 font-semibold text-slate-700">怎么用</p>
    <p>MCP 端点：<code>POST /api/mcp</code>，Header <code>Authorization: Bearer &lt;令牌&gt;</code></p>
    <p>CLI：<code>gridflow mine</code> ／ <code>gridflow add --desc "..."</code> ／ <code>gridflow status &lt;id&gt; 待上线</code></p>
    <p>令牌文件默认读取 <code>~/.gridflow/mcp-token.txt</code>，也可用环境变量 <code>GF_TOKEN</code></p>
  </div>
    </div>

<!-- API Token Dialog -->
<el-dialog v-model="tokenDialogVisible" title="新建 API 令牌" width="min(520px, 94vw)" :close-on-click-modal="false">
  <el-form label-position="top">
    <el-form-item label="用途名称" required>
      <el-input v-model="tokenForm.name" placeholder="例如：pi 客户端 / 发布脚本 / 评审 Agent" />
    </el-form-item>
    <el-form-item label="有效期（天，留空为长期）">
      <el-input-number v-model="tokenForm.expiresInDays" :min="1" :max="3650" />
    </el-form-item>
    <el-alert
      v-if="newTokenPlain"
      type="success"
      :closable="false"
      title="令牌已生成，请立即复制（关闭后无法再次查看）"
      show-icon
    >
      <div class="mt-2 flex items-center gap-2">
        <code class="select-all break-all text-xs">{{ newTokenPlain }}</code>
        <el-button size="small" @click="copyToken">复制</el-button>
      </div>
    </el-alert>
  </el-form>
  <template #footer>
    <el-button @click="tokenDialogVisible = false">关闭</el-button>
    <el-button v-if="!newTokenPlain" type="primary" @click="createToken">生成令牌</el-button>
  </template>
</el-dialog>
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
