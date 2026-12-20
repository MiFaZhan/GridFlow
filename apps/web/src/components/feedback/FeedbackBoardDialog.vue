<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument, Delete, Link, Plus, Refresh, TopRight } from '@element-plus/icons-vue'
import type { CustomerFeedbackBoardDTO } from '@proj-manager/shared'
import { feedbackApi, type UpdateFeedbackBoardPayload } from '@/api/feedback'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { copyText } from '@/utils/clipboard'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  board: CustomerFeedbackBoardDTO | null
  initialTab?: 'basic' | 'sections' | 'share'
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'saved', boardId?: number): void
  (e: 'deleted', boardId: number): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()

const canManageBoards = computed(() => auth.can('feedback:board:manage'))
const canDeleteBoards = computed(() => auth.can('feedback:board:delete'))
const canManageShare = computed(() => auth.can('feedback:share:manage'))

const PRESET_COLORS = [
  '#2563eb',
  '#0d9488',
  '#7c3aed',
  '#d97706',
  '#059669',
  '#e11d48',
  '#4f46e5',
  '#0891b2',
  '#ea580c',
  '#475569'
]

const activeTab = ref<'basic' | 'sections' | 'share'>('basic')
const saving = ref(false)
const archiving = ref(false)
const deleting = ref(false)
const resettingToken = ref(false)
const currentShareToken = ref<string | null>(null)

const form = reactive({
  name: '',
  code: '',
  defaultProjectId: null as number | null,
  ownerId: null as number | null,
  color: '#2563eb',
  externalDocUrl: '',
  autoReleaseOnWorkItemsDone: true,
  shareEnabled: false,
  sharePasscode: '',
  allowPublicSubmit: false,
  sortOrder: 100
})

// For creating a new board with initial sections
const draftSections = ref<Array<{ name: string; defaultProjectId: number | null }>>([])

// For editing existing board's sections directly
const newSectionName = ref('')
const newSectionProjectId = ref<number | null>(null)
const sectionBusy = ref(false)

const isEditing = computed(() => Boolean(props.board))
const canSaveDialog = computed(() =>
  isEditing.value ? canManageBoards.value || canManageShare.value : canManageBoards.value
)
const dialogTitle = computed(() => {
  if (!isEditing.value) return '新建客户反馈本'
  if (!canManageBoards.value && canManageShare.value) {
    return `对外客户分享设置 · ${props.board?.name}`
  }
  return `客户反馈本设置 · ${props.board?.name}`
})

const shareUrl = computed(() => {
  if (!currentShareToken.value) return ''
  return `${window.location.origin}/share/feedback/${currentShareToken.value}`
})

watch(
  () => [props.modelValue, props.board, props.initialTab] as const,
  ([open, board, initTab]) => {
    if (!open) return
    if (board) {
      if (initTab === 'share' && canManageShare.value) {
        activeTab.value = 'share'
      } else if (initTab === 'sections' && canManageBoards.value) {
        activeTab.value = 'sections'
      } else if (canManageBoards.value) {
        activeTab.value = initTab === 'share' && !canManageShare.value ? 'basic' : initTab || 'basic'
      } else if (canManageShare.value) {
        activeTab.value = 'share'
      } else {
        activeTab.value = 'basic'
      }
      Object.assign(form, {
        name: board.name,
        code: board.code,
        defaultProjectId: board.defaultProjectId,
        ownerId: board.ownerId,
        color: board.color || '#2563eb',
        externalDocUrl: board.externalDocUrl || '',
        autoReleaseOnWorkItemsDone: board.autoReleaseOnWorkItemsDone,
        shareEnabled: board.shareEnabled,
        sharePasscode: board.sharePasscode || '',
        allowPublicSubmit: board.allowPublicSubmit,
        sortOrder: board.sortOrder
      })
      currentShareToken.value = board.shareToken
      draftSections.value = []
    } else {
      activeTab.value = 'basic'
      Object.assign(form, {
        name: '',
        code: '',
        defaultProjectId: null,
        ownerId: null,
        color: PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)],
        externalDocUrl: '',
        autoReleaseOnWorkItemsDone: true,
        shareEnabled: false,
        sharePasscode: '',
        allowPublicSubmit: false,
        sortOrder: 100
      })
      currentShareToken.value = null
      draftSections.value = []
    }
    newSectionName.value = ''
    newSectionProjectId.value = null
  }
)

function addDraftSection() {
  draftSections.value.push({ name: '', defaultProjectId: form.defaultProjectId })
}

function removeDraftSection(idx: number) {
  draftSections.value.splice(idx, 1)
}

async function handleAddSection() {
  if (!props.board) return
  const name = newSectionName.value.trim()
  if (!name) {
    ElMessage.warning('请输入专题名称')
    return
  }
  sectionBusy.value = true
  try {
    await feedbackApi.createSection(props.board.id, {
      name,
      defaultProjectId: newSectionProjectId.value
    })
    newSectionName.value = ''
    newSectionProjectId.value = null
    ElMessage.success(`已添加专题「${name}」`)
    emit('saved', props.board.id)
  } finally {
    sectionBusy.value = false
  }
}

async function handleUpdateSectionProject(sectionId: number, defaultProjectId: number | null) {
  if (!props.board) return
  sectionBusy.value = true
  try {
    await feedbackApi.updateSection(sectionId, { defaultProjectId })
    ElMessage.success('专题默认研发项目已更新')
    emit('saved', props.board.id)
  } finally {
    sectionBusy.value = false
  }
}

async function handleDeleteSection(sectionId: number, sectionName: string) {
  if (!props.board) return
  try {
    await ElMessageBox.confirm(
      `确定删除专题「${sectionName}」吗？该专题下的反馈记录不会被删除，将保留在当前客户反馈本中。`,
      '删除专题',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  sectionBusy.value = true
  try {
    await feedbackApi.removeSection(sectionId)
    ElMessage.success(`已删除专题「${sectionName}」`)
    emit('saved', props.board.id)
  } finally {
    sectionBusy.value = false
  }
}

function openSharePreview() {
  if (!shareUrl.value) return
  window.open(shareUrl.value, '_blank', 'noopener')
}

function generateRandomPasscode() {
  form.sharePasscode = String(Math.floor(1000 + Math.random() * 9000))
}

async function copyShareLink() {
  if (!shareUrl.value) return
  const text = form.sharePasscode.trim()
    ? `${form.name} 需求反馈进度：${shareUrl.value}\n访问码：${form.sharePasscode.trim()}`
    : shareUrl.value
  try {
    await copyText(text)
    ElMessage.success(form.sharePasscode.trim() ? '已复制分享链接与访问码' : '已复制对外分享链接')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function handleResetToken() {
  if (!props.board) return
  try {
    await ElMessageBox.confirm(
      '重置后旧的分享链接将立即失效，客户需使用新链接访问。确定重置吗？',
      '重置分享链接',
      { type: 'warning', confirmButtonText: '确认重置', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  resettingToken.value = true
  try {
    const token = await feedbackApi.resetShareToken(props.board.id)
    currentShareToken.value = token
    form.shareEnabled = true
    ElMessage.success('已生成新的分享链接')
    emit('saved', props.board.id)
  } finally {
    resettingToken.value = false
  }
}

async function handleToggleArchive() {
  if (!props.board) return
  const nextArchived = !props.board.isArchived
  if (nextArchived) {
    try {
      await ElMessageBox.confirm(
        `归档后「${props.board.name}」将从左侧默认列表中隐藏，对外分享链接也会暂停访问，历史数据完整保留并可随时恢复。确定归档吗？`,
        '归档客户产线',
        { type: 'warning', confirmButtonText: '确认归档', cancelButtonText: '取消' }
      )
    } catch {
      return
    }
  }
  archiving.value = true
  try {
    await feedbackApi.updateBoard(props.board.id, { isArchived: nextArchived })
    ElMessage.success(nextArchived ? `已归档客户产线「${props.board.name}」` : `已恢复启用「${props.board.name}」`)
    emit('saved', props.board.id)
    emit('update:modelValue', false)
  } finally {
    archiving.value = false
  }
}

async function handleDeleteBoard() {
  if (!props.board) return
  const itemCount = props.board.stats.total
  const releaseCount = props.board.releaseCount
  const detailText =
    itemCount > 0 || releaseCount > 0
      ? `确定彻底删除客户产线「${props.board.name}」吗？该产线下的 ${itemCount} 条反馈记录与 ${releaseCount} 条版本发布记录将一并清除（已转入研发排期的需求不受影响），此操作不可撤销。如只需停用，建议改为「归档」。`
      : `确定删除客户产线「${props.board.name}」吗？此操作不可撤销。`

  try {
    await ElMessageBox.confirm(detailText, '删除客户产线', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger'
    })
  } catch {
    return
  }

  deleting.value = true
  try {
    const deletedId = props.board.id
    await feedbackApi.removeBoard(deletedId, true)
    ElMessage.success(`已删除客户产线「${props.board.name}」`)
    emit('deleted', deletedId)
    emit('update:modelValue', false)
  } finally {
    deleting.value = false
  }
}

async function save() {
  if (!canSaveDialog.value) return

  const name = form.name.trim()
  const externalDocUrl = form.externalDocUrl.trim()

  if (!props.board || canManageBoards.value) {
    if (!name) {
      ElMessage.warning('请输入客户/反馈本名称')
      return
    }
    if (externalDocUrl && !/^https?:\/\/\S+/i.test(externalDocUrl)) {
      ElMessage.warning('原在线文档链接需以 http:// 或 https:// 开头')
      return
    }
  }

  saving.value = true
  try {
    if (props.board) {
      const payload: UpdateFeedbackBoardPayload = {}
      if (canManageBoards.value) {
        Object.assign(payload, {
          name,
          code: form.code.trim() || undefined,
          defaultProjectId: form.defaultProjectId,
          ownerId: form.ownerId,
          color: form.color,
          externalDocUrl: externalDocUrl || null,
          autoReleaseOnWorkItemsDone: form.autoReleaseOnWorkItemsDone,
          sortOrder: form.sortOrder
        })
      }
      if (canManageShare.value) {
        Object.assign(payload, {
          shareEnabled: form.shareEnabled,
          sharePasscode: form.sharePasscode.trim() || null,
          allowPublicSubmit: form.shareEnabled ? form.allowPublicSubmit : false
        })
      }
      const updated = await feedbackApi.updateBoard(props.board.id, payload)
      currentShareToken.value = updated.shareToken
      ElMessage.success(
        canManageBoards.value
          ? `已更新「${name}」设置`
          : `已更新「${props.board.name}」对外分享设置`
      )
      emit('saved', props.board.id)
      emit('update:modelValue', false)
    } else {
      const validSections = draftSections.value
        .map((s) => ({ name: s.name.trim(), defaultProjectId: s.defaultProjectId }))
        .filter((s) => Boolean(s.name))
      const created = await feedbackApi.createBoard({
        name,
        code: form.code.trim() || undefined,
        defaultProjectId: form.defaultProjectId,
        ownerId: form.ownerId,
        color: form.color,
        externalDocUrl: externalDocUrl || null,
        autoReleaseOnWorkItemsDone: form.autoReleaseOnWorkItemsDone,
        ...(canManageShare.value
          ? {
              shareEnabled: form.shareEnabled,
              sharePasscode: form.sharePasscode.trim() || null,
              allowPublicSubmit: form.shareEnabled ? form.allowPublicSubmit : false
            }
          : {}),
        sortOrder: form.sortOrder,
        sections: validSections
      })
      ElMessage.success(`已创建客户反馈本「${created.name}」`)
      emit('saved', created.id)
      emit('update:modelValue', false)
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    :title="dialogTitle"
    size="md"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-tabs v-model="activeTab">
      <el-tab-pane v-if="canManageBoards" label="基础信息" name="basic">
        <el-form label-position="top" class="mt-1">
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <el-form-item label="客户 / 反馈本名称" required class="sm:col-span-2">
              <el-input v-model="form.name" maxlength="100" placeholder="例如：华东示范医院、星辰制造 ERP、智慧园区" />
            </el-form-item>
            <el-form-item label="编号简码（可选）">
              <el-input
                v-model="form.code"
                maxlength="24"
                class="font-mono-code"
                placeholder="留空自动生成，如 KS"
              />
            </el-form-item>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <el-form-item label="默认关联研发项目（转迭代时自动带出）">
              <el-select v-model="form.defaultProjectId" clearable filterable placeholder="不绑定（转入时手选）" class="w-full">
                <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id">
                  <span class="inline-flex items-center gap-1.5">
                    <span class="pm-pill-dot" :style="{ background: p.color }" />
                    <span>{{ p.name }}</span>
                  </span>
                </el-option>
              </el-select>
            </el-form-item>

            <el-form-item label="客户对接负责人">
              <el-select v-model="form.ownerId" clearable filterable placeholder="选择内部对接人" class="w-full">
                <el-option v-for="u in workspace.users" :key="u.id" :label="u.realName" :value="u.id" />
              </el-select>
            </el-form-item>
          </div>

          <el-form-item label="标识色">
            <div class="flex items-center justify-between gap-3 flex-wrap">
              <div class="flex items-center gap-2 flex-wrap">
                <button
                  v-for="c in PRESET_COLORS"
                  :key="c"
                  type="button"
                  class="swatch-btn"
                  :class="{ 'is-active': form.color.toLowerCase() === c.toLowerCase() }"
                  :style="{ background: c }"
                  @click="form.color = c"
                />
              </div>
              <div class="flex items-center gap-2">
                <el-color-picker v-model="form.color" size="small" />
                <span class="font-mono-code text-xs text-slate-500">{{ form.color }}</span>
              </div>
            </div>
          </el-form-item>

          <el-form-item label="原腾讯文档 / 外部跟踪表链接（可选，方便过渡期对照）">
            <el-input
              v-model="form.externalDocUrl"
              placeholder="https://docs.qq.com/sheet/..."
              :prefix-icon="Link"
            />
          </el-form-item>

          <div class="switch-card">
            <div class="flex items-center justify-between gap-3">
              <div>
                <div class="text-xs font-semibold text-slate-800">
                  关联研发需求全部「已上线」时，自动标记客户反馈为「已上线」
                </div>
                <div class="text-[11px] text-slate-500 mt-0.5">
                  SaaS 客户建议开启；私有化部署客户（如医院现场升级）建议关闭，停留在「已完成」待出版本发布单后批量上线。
                </div>
              </div>
              <el-switch v-model="form.autoReleaseOnWorkItemsDone" />
            </div>
          </div>

          <div v-if="!isEditing" class="mt-4">
            <div class="flex items-center justify-between mb-2">
              <span class="text-xs font-semibold text-slate-700">初始专题页签（可选，如 医院端 / ERP）</span>
              <el-button size="small" link type="primary" :icon="Plus" @click="addDraftSection">
                添加专题
              </el-button>
            </div>
            <div v-if="draftSections.length === 0" class="text-xs text-slate-400">
              不添加专题时，所有反馈直接平铺在主表内；后续随时可新增专题或通过导入 Excel 自动建专题。
            </div>
            <div v-else class="space-y-2">
              <div v-for="(sec, idx) in draftSections" :key="idx" class="flex items-center gap-2">
                <el-input v-model="sec.name" size="small" placeholder="专题名称，如 ERP需求反馈" class="flex-1" />
                <el-select
                  v-model="sec.defaultProjectId"
                  size="small"
                  clearable
                  filterable
                  placeholder="默认项目(可选)"
                  class="w-40"
                >
                  <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
                </el-select>
                <el-button size="small" link type="danger" :icon="Delete" @click="removeDraftSection(idx)" />
              </div>
            </div>
          </div>
        </el-form>
      </el-tab-pane>

      <el-tab-pane v-if="isEditing && canManageBoards" label="专题页签管理" name="sections">
        <div class="space-y-3">
          <p class="text-xs text-slate-500 m-0">
            同一客户若涉及多条产品线或业务模块（如「客户端」「管理后台」或多个业务专题），可为每个专题单独指定默认的研发项目。
          </p>

          <div class="flex items-center gap-2">
            <el-input
              v-model="newSectionName"
              size="small"
              placeholder="输入新专题名称..."
              class="flex-1"
              @keydown.enter.prevent="handleAddSection"
            />
            <el-select
              v-model="newSectionProjectId"
              size="small"
              clearable
              filterable
              placeholder="绑定默认项目（可选）"
              class="w-44"
            >
              <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
            </el-select>
            <el-button size="small" type="primary" :loading="sectionBusy" :icon="Plus" @click="handleAddSection">
              添加
            </el-button>
          </div>

          <div v-if="!board?.sections.length" class="py-6 text-center text-xs text-slate-400 bg-slate-50 rounded-lg border border-slate-200">
            当前暂无自定义专题，所有反馈展示在「全部」视图中
          </div>

          <div v-else class="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
            <div
              v-for="sec in board.sections"
              :key="sec.id"
              class="flex items-center justify-between gap-3 px-3 py-2.5 bg-white"
            >
              <div class="min-w-0">
                <div class="text-xs font-semibold text-slate-800 truncate">{{ sec.name }}</div>
                <div class="text-[11px] text-slate-400 font-mono-code">
                  共 {{ sec.itemCount ?? 0 }} 条 · 待确认 {{ sec.pendingCount ?? 0 }} 条
                </div>
              </div>
              <div class="flex items-center gap-2">
                <el-select
                  :model-value="sec.defaultProjectId"
                  size="small"
                  clearable
                  filterable
                  placeholder="继承反馈本默认项目"
                  class="w-44"
                  :disabled="sectionBusy"
                  @update:model-value="(v: number | null | undefined) => handleUpdateSectionProject(sec.id, v ?? null)"
                >
                  <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
                </el-select>
                <el-button
                  size="small"
                  link
                  type="danger"
                  :icon="Delete"
                  :disabled="sectionBusy"
                  @click="handleDeleteSection(sec.id, sec.name)"
                />
              </div>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane v-if="canManageShare" label="对外客户分享" name="share">
        <div class="space-y-4">
          <div class="switch-card">
            <div class="flex items-center justify-between gap-3">
              <div>
                <div class="text-xs font-semibold text-slate-800">开启免登录对外分享页</div>
                <div class="text-[11px] text-slate-500 mt-0.5">
                  客户通过专属链接查看本客户的需求反馈进度与版本发布记录，自动隐藏内部评估备注、研发负责人与迭代名。
                </div>
              </div>
              <el-switch v-model="form.shareEnabled" />
            </div>
          </div>

          <template v-if="form.shareEnabled">
            <div v-if="shareUrl" class="share-link-box">
              <div class="flex items-center justify-between mb-1.5">
                <span class="text-[11px] font-semibold text-slate-600">客户专属分享链接</span>
                <button
                  type="button"
                  class="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-0.5 bg-transparent border-0 cursor-pointer p-0"
                  @click="openSharePreview"
                >
                  新窗口预览 <el-icon :size="11"><TopRight /></el-icon>
                </button>
              </div>
              <div class="flex items-center gap-2">
                <el-input :model-value="shareUrl" readonly size="small" class="font-mono-code" />
                <el-button size="small" type="primary" :icon="CopyDocument" @click="copyShareLink">
                  复制
                </el-button>
                <el-button
                  v-if="isEditing"
                  size="small"
                  :icon="Refresh"
                  :loading="resettingToken"
                  title="重新生成随机链接，旧链接立即失效"
                  @click="handleResetToken"
                >
                  重置
                </el-button>
              </div>
            </div>
            <div v-else class="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
              点击下方「保存」后将自动生成高熵随机分享链接。
            </div>

            <el-form label-position="top">
              <el-form-item label="访问码保护（可选，留空表示凭链接直接查看）">
                <div class="flex items-center gap-2 w-full">
                  <el-input
                    v-model="form.sharePasscode"
                    maxlength="16"
                    clearable
                    placeholder="建议设 4~6 位数字或字母，如 8826"
                    class="flex-1"
                  />
                  <el-button size="small" plain @click="generateRandomPasscode">
                    随机生成
                  </el-button>
                </div>
              </el-form-item>
            </el-form>

            <div class="switch-card">
              <div class="flex items-center justify-between gap-3">
                <div>
                  <div class="text-xs font-semibold text-slate-800">允许客户在分享页在线提交新反馈</div>
                  <div class="text-[11px] text-slate-500 mt-0.5">
                    开启后，客户可直接填写问题并上传截图，提交后自动进入「待确认」池；若关联项目配了钉钉群 Webhook 将自动推送提醒。
                  </div>
                </div>
                <el-switch v-model="form.allowPublicSubmit" />
              </div>
            </div>
          </template>
        </div>
      </el-tab-pane>
    </el-tabs>

    <template #footer>
      <div class="flex items-center justify-between gap-2 w-full">
        <div v-if="isEditing && board && (canManageBoards || canDeleteBoards)" class="flex items-center gap-2">
          <el-button v-if="canManageBoards" size="small" :loading="archiving" @click="handleToggleArchive">
            {{ board.isArchived ? '恢复启用' : '归档产线' }}
          </el-button>
          <el-button
            v-if="canDeleteBoards"
            size="small"
            type="danger"
            plain
            :icon="Delete"
            :loading="deleting"
            @click="handleDeleteBoard"
          >
            删除产线
          </el-button>
        </div>
        <div v-else />
        <div class="flex items-center gap-2">
          <el-button @click="emit('update:modelValue', false)">取消</el-button>
          <el-button v-if="canSaveDialog" type="primary" :loading="saving" @click="save">
            {{ isEditing ? '保存设置' : '创建反馈本' }}
          </el-button>
        </div>
      </div>
    </template>
  </AppDrawer>
</template>

<style scoped>
.swatch-btn {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 120ms ease;
}
.swatch-btn:hover {
  transform: scale(1.1);
}
.swatch-btn.is-active {
  border-color: #0f172a;
  box-shadow: 0 0 0 2px #ffffff inset;
}
.switch-card {
  padding: 12px 14px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid var(--border-subtle);
}
.share-link-box {
  padding: 12px 14px;
  border-radius: 10px;
  background: #f0f9ff;
  border: 1px solid #bae6fd;
}
</style>
