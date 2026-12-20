<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Lock, Plus, Refresh, Search, Tickets } from '@element-plus/icons-vue'
import {
  FEEDBACK_PRIORITY_LIST,
  FEEDBACK_STATUS_LIST,
  FEEDBACK_TYPE_LIST,
  formatRichTextSummary,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  type FeedbackStatus,
  type FeedbackType,
  type PublicCustomerReleaseDTO,
  type PublicFeedbackBoardDTO,
  type PublicFeedbackItemDTO,
  type WorkItemPriority
} from '@proj-manager/shared'
import { publicFeedbackApi } from '@/api/feedback'
import RichCellContent from '@/components/common/RichCellContent.vue'
import RichImageField from '@/components/common/RichImageField.vue'
import gridflowLogo from '@/assets/gridflow-logo.svg'
import AppDrawer from '@/components/common/AppDrawer.vue'

const route = useRoute()
const token = computed(() => String(route.params.token || ''))
const passcodeStorageKey = computed(() => `gf_pub_passcode_${token.value}`)

const loading = ref(true)
const errorMsg = ref('')
const requiresPasscode = ref(false)
const lockedBoardName = ref('')
const lockedBoardColor = ref('#2563eb')
const passcodeInput = ref('')
const activePasscode = ref('')
const verifying = ref(false)

const board = ref<PublicFeedbackBoardDTO | null>(null)
const items = ref<PublicFeedbackItemDTO[]>([])
const releases = ref<PublicCustomerReleaseDTO[]>([])

const activeTab = ref<'items' | 'releases'>('items')
const selectedSectionId = ref<number | 'all'>('all')
const statusFilter = ref<FeedbackStatus | ''>('')
const keyword = ref('')

// Detail modal
const detailVisible = ref(false)
const detailItem = ref<PublicFeedbackItemDTO | null>(null)

// Submit modal
const submitVisible = ref(false)
const submitting = ref(false)
const uploadingAttachmentCount = ref(0)
const isAttachmentUploading = computed(() => uploadingAttachmentCount.value > 0)
const submitRichFieldRef = ref<InstanceType<typeof RichImageField> | null>(null)
const submitForm = reactive({
  sectionId: null as number | null,
  moduleName: '',
  reporterName: localStorage.getItem('gf_pub_reporter_name') || '',
  reporterContact: localStorage.getItem('gf_pub_reporter_contact') || '',
  type: 'REQ' as FeedbackType,
  priority: 'P1' as WorkItemPriority,
  content: ''
})

async function loadPortal(passcode?: string) {
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await publicFeedbackApi.fetchPortal(token.value, passcode)
    if (res.requiresPasscode) {
      requiresPasscode.value = true
      lockedBoardName.value = res.boardName || '客户需求反馈'
      lockedBoardColor.value = res.boardColor || '#2563eb'
      board.value = null
      return
    }
    requiresPasscode.value = false
    board.value = res.board ?? null
    items.value = res.items ?? []
    releases.value = res.releases ?? []
    if (
      selectedSectionId.value !== 'all' &&
      !board.value?.sections.some((s) => s.id === selectedSectionId.value)
    ) {
      selectedSectionId.value = 'all'
    }
    if (board.value) {
      document.title = `${board.value.name} · 需求反馈与版本进度`
    }
  } catch (err: unknown) {
    const respMsg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '加载失败，请确认分享链接是否有效'
    errorMsg.value = respMsg
  } finally {
    loading.value = false
  }
}

async function handleVerifyPasscode() {
  const code = passcodeInput.value.trim()
  if (!code) {
    ElMessage.warning('请输入访问码')
    return
  }
  verifying.value = true
  try {
    await publicFeedbackApi.verifyPasscode(token.value, code)
    activePasscode.value = code
    sessionStorage.setItem(passcodeStorageKey.value, code)
    await loadPortal(code)
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '访问码不正确'
    ElMessage.error(msg)
  } finally {
    verifying.value = false
  }
}

interface StatusKpiChip {
  status: FeedbackStatus | ''
  label: string
  count: number
  countClass: string
}

const statusKpiChips = computed<StatusKpiChip[]>(() => {
  const stats = board.value?.stats
  if (!stats) return []

  const chips: StatusKpiChip[] = [
    { status: '', label: '全部', count: stats.total, countClass: 'text-slate-900' },
    { status: 'PENDING', label: '待确认', count: stats.pending, countClass: 'text-amber-600' },
    { status: 'CONFIRMED', label: '已确认', count: stats.confirmed, countClass: 'text-blue-600' },
    { status: 'SCHEDULED', label: '已排期', count: stats.scheduled, countClass: 'text-indigo-600' },
    { status: 'IN_PROGRESS', label: '处理中', count: stats.inProgress, countClass: 'text-sky-700' },
    { status: 'COMPLETED', label: '已完成', count: stats.completed, countClass: 'text-teal-700' },
    { status: 'RELEASED', label: '已上线', count: stats.released, countClass: 'text-emerald-700' }
  ]

  if (stats.deferred > 0 || statusFilter.value === 'DEFERRED') {
    chips.push({
      status: 'DEFERRED',
      label: '暂缓处理',
      count: stats.deferred,
      countClass: 'text-slate-500'
    })
  }
  if (stats.rejected > 0 || statusFilter.value === 'REJECTED') {
    chips.push({
      status: 'REJECTED',
      label: '不处理',
      count: stats.rejected,
      countClass: 'text-slate-500'
    })
  }

  return chips
})

function isStatusChipActive(status: FeedbackStatus | '') {
  return status === '' ? !statusFilter.value : statusFilter.value === status
}

function selectStatusChip(status: FeedbackStatus | '') {
  const switchingTab = activeTab.value !== 'items'
  activeTab.value = 'items'
  if (!status) {
    statusFilter.value = ''
    return
  }
  statusFilter.value = !switchingTab && statusFilter.value === status ? '' : status
}

const filteredItems = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return items.value.filter((it) => {
    if (selectedSectionId.value !== 'all' && it.sectionId !== selectedSectionId.value) return false
    if (statusFilter.value && it.status !== statusFilter.value) return false
    if (kw) {
      const hay = `${it.displayCode} ${it.sectionName || ''} ${it.moduleName} ${it.reporterName} ${it.content} ${it.customerReply || ''}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

function openDetail(item: PublicFeedbackItemDTO) {
  detailItem.value = item
  detailVisible.value = true
}

function openSubmitModal() {
  submitForm.sectionId =
    selectedSectionId.value !== 'all'
      ? selectedSectionId.value
      : board.value?.sections[0]?.id ?? null
  submitForm.moduleName = ''
  submitForm.type = 'REQ'
  submitForm.priority = 'P1'
  submitForm.content = ''
  uploadingAttachmentCount.value = 0
  submitRichFieldRef.value?.clearFailedUploads()
  submitVisible.value = true
}

function handleRichUploadingChange(_uploading: boolean, count: number) {
  uploadingAttachmentCount.value = count
}

function uploadPublicImage(file: File) {
  return publicFeedbackApi.uploadImage(token.value, file, activePasscode.value || undefined)
}

function uploadPublicFile(file: File) {
  return publicFeedbackApi.uploadFile(token.value, file, activePasscode.value || undefined)
}

async function handlePublicSubmit() {
  if (isAttachmentUploading.value || submitRichFieldRef.value?.isUploading) {
    ElMessage.warning('附件仍在上传中，请稍候完成后再提交')
    return
  }
  if (!submitForm.reporterName.trim()) {
    ElMessage.warning('请填写您的姓名或科室')
    return
  }
  if (submitForm.content.trim().length < 2) {
    ElMessage.warning('请详细描述您的需求或问题')
    return
  }
  submitting.value = true
  try {
    const created = await publicFeedbackApi.submitFeedback(
      token.value,
      {
        sectionId: submitForm.sectionId,
        moduleName: submitForm.moduleName.trim(),
        reporterName: submitForm.reporterName.trim(),
        reporterContact: submitForm.reporterContact.trim() || null,
        type: submitForm.type,
        priority: submitForm.priority,
        content: submitForm.content.trim()
      },
      activePasscode.value || undefined
    )
    localStorage.setItem('gf_pub_reporter_name', submitForm.reporterName.trim())
    if (submitForm.reporterContact.trim()) {
      localStorage.setItem('gf_pub_reporter_contact', submitForm.reporterContact.trim())
    }
    ElMessage.success(`反馈已提交（编号 ${created.displayCode}），团队将尽快评估跟进`)
    submitVisible.value = false
    await loadPortal(activePasscode.value || undefined)
  } catch (err: unknown) {
    const msg =
      (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
      '提交失败，请稍后重试'
    ElMessage.error(msg)
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  const saved = sessionStorage.getItem(passcodeStorageKey.value) || ''
  activePasscode.value = saved
  void loadPortal(saved || undefined)
})
</script>

<template>
  <div class="pub-shell">
    <!-- Loading -->
    <div v-if="loading && !board && !requiresPasscode" class="pub-center">
      <div class="pub-card max-w-md w-full p-8">
        <el-skeleton :rows="4" animated />
      </div>
    </div>

    <!-- Error / Closed -->
    <div v-else-if="errorMsg" class="pub-center">
      <div class="pub-card max-w-md w-full p-8 text-center space-y-3">
        <img :src="gridflowLogo" alt="GridFlow" class="w-10 h-10 mx-auto" />
        <h2 class="text-base font-bold text-slate-800 m-0">无法访问该分享页</h2>
        <p class="text-xs text-slate-500 m-0 leading-relaxed">{{ errorMsg }}</p>
      </div>
    </div>

    <!-- Passcode Gate -->
    <div v-else-if="requiresPasscode" class="pub-center">
      <div class="pub-card max-w-sm w-full p-7 space-y-4">
        <div class="flex items-center gap-2.5">
          <span class="w-3 h-3 rounded-full" :style="{ background: lockedBoardColor }" />
          <h1 class="text-base font-bold text-slate-900 m-0">{{ lockedBoardName }}</h1>
        </div>
        <p class="text-xs text-slate-500 m-0">
          该需求反馈与版本进度页已开启访问码保护，请输入项目对接人提供的访问码继续查看。
        </p>
        <el-input
          v-model="passcodeInput"
          :prefix-icon="Lock"
          placeholder="请输入访问码"
          show-password
          @keydown.enter.prevent="handleVerifyPasscode"
        />
        <el-button
          type="primary"
          class="w-full"
          :loading="verifying"
          @click="handleVerifyPasscode"
        >
          验证并查看进度
        </el-button>
      </div>
    </div>

    <!-- Portal Content -->
    <div v-else-if="board" class="pub-container">
      <header class="pub-header">
        <div class="pub-accent" :style="{ background: board.color }" />
        <div class="pub-header-inner">
          <div class="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <div class="flex items-center gap-2.5 flex-wrap">
                <img :src="gridflowLogo" alt="GridFlow" class="w-6 h-6" />
                <h1 class="text-xl font-bold text-slate-900 m-0">{{ board.name }} · 需求反馈跟进</h1>
                <span class="pub-code font-mono-code">{{ board.code }}</span>
              </div>
              <p class="text-xs text-slate-500 mt-1 mb-0">
                实时同步需求评估状态、处理说明与版本发布记录
              </p>
            </div>

            <div class="flex items-center gap-2">
              <el-button size="small" :icon="Refresh" :loading="loading" @click="loadPortal(activePasscode || undefined)">
                刷新
              </el-button>
              <el-button
                v-if="board.allowPublicSubmit"
                size="small"
                type="primary"
                :icon="Plus"
                @click="openSubmitModal"
              >
                提交新反馈
              </el-button>
            </div>
          </div>

          <div class="pub-kpi-strip">
            <button
              v-for="chip in statusKpiChips"
              :key="chip.status || 'ALL'"
              type="button"
              class="kpi-chip"
              :class="{ 'is-active': isStatusChipActive(chip.status) }"
              @click="selectStatusChip(chip.status)"
            >
              <span>{{ chip.label }}</span>
              <b class="font-mono-code" :class="chip.countClass">{{ chip.count }}</b>
            </button>

            <div class="ml-auto flex items-center gap-2 text-xs text-slate-500">
              <span>完成率</span>
              <div class="w-24 h-2 rounded-full bg-slate-200 overflow-hidden">
                <div class="h-full rounded-full" :style="{ width: `${board.stats.resolutionRate}%`, background: board.color }" />
              </div>
              <b class="font-mono-code text-slate-900">{{ board.stats.resolutionRate }}%</b>
            </div>
          </div>
        </div>
      </header>

      <!-- Tabs & Filters -->
      <div class="pub-toolbar">
        <div class="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            class="pub-tab"
            :class="{ 'is-active': activeTab === 'items' }"
            @click="activeTab = 'items'"
          >
            需求反馈清单 <span class="font-mono-code text-slate-400">({{ items.length }})</span>
          </button>
          <button
            type="button"
            class="pub-tab"
            :class="{ 'is-active': activeTab === 'releases' }"
            @click="activeTab = 'releases'"
          >
            <el-icon :size="13"><Tickets /></el-icon>
            <span>版本发布记录</span>
            <span class="font-mono-code text-slate-400">({{ releases.length }})</span>
          </button>
        </div>

        <div v-if="activeTab === 'items'" class="flex items-center gap-2 flex-wrap">
          <el-select
            v-if="board.sections.length > 0"
            v-model="selectedSectionId"
            size="small"
            class="w-36"
          >
            <el-option label="全部专题" value="all" />
            <el-option v-for="s in board.sections" :key="s.id" :label="s.name" :value="s.id" />
          </el-select>

          <el-select
            v-model="statusFilter"
            size="small"
            clearable
            value-on-clear=""
            placeholder="全部状态"
            class="w-28"
          >
            <el-option v-for="st in FEEDBACK_STATUS_LIST" :key="st.value" :label="st.label" :value="st.value" />
          </el-select>

          <el-input
            v-model="keyword"
            size="small"
            clearable
            :prefix-icon="Search"
            placeholder="搜索编号 / 描述 / 提出人..."
            class="w-56"
          />
        </div>
      </div>

      <!-- Feedback Table -->
      <div v-if="activeTab === 'items'" class="pub-table-card">
        <div class="overflow-x-auto">
          <table class="pm-grid-table" style="min-width: 980px">
            <colgroup>
              <col style="width: 102px" />
              <col style="width: 120px" />
              <col style="width: 106px" />
              <col style="width: 340px" />
              <col style="width: 72px" />
              <col style="width: 72px" />
              <col style="width: 104px" />
              <col style="width: 118px" />
              <col style="width: 190px" />
            </colgroup>
            <thead>
              <tr>
                <th>编号</th>
                <th>专题 / 模块</th>
                <th>提出人 / 日期</th>
                <th>需求 / 问题描述</th>
                <th>类型</th>
                <th>优先级</th>
                <th>当前状态</th>
                <th>排期 / 版本</th>
                <th>处理说明</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="filteredItems.length === 0">
                <td colspan="9" class="py-12 text-center text-xs text-slate-400">
                  当前条件下暂无反馈记录
                </td>
              </tr>
              <tr
                v-for="item in filteredItems"
                :key="item.id"
                class="pm-grid-row cursor-pointer"
                @click="openDetail(item)"
              >
                <td class="pm-grid-cell font-mono-code text-xs font-semibold text-slate-700">
                  {{ item.displayCode }}
                </td>
                <td class="pm-grid-cell">
                  <div v-if="item.sectionName" class="text-[11px] font-medium text-slate-700 truncate">
                    {{ item.sectionName }}
                  </div>
                  <div class="text-xs text-slate-500 truncate">{{ item.moduleName || (item.sectionName ? '' : '—') }}</div>
                </td>
                <td class="pm-grid-cell">
                  <div class="text-xs font-medium text-slate-700 truncate">{{ item.reporterName || '—' }}</div>
                  <div class="text-[11px] font-mono-code text-slate-400">{{ item.reportedAt }}</div>
                </td>
                <td class="pm-grid-cell">
                  <RichCellContent :content="item.content" :max-lines="3" />
                </td>
                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getFeedbackTypeMeta(item.type).color,
                      backgroundColor: getFeedbackTypeMeta(item.type).bgColor,
                      borderColor: getFeedbackTypeMeta(item.type).borderColor
                    }"
                  >
                    {{ getFeedbackTypeMeta(item.type).label }}
                  </span>
                </td>
                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getFeedbackPriorityMeta(item.priority).color,
                      backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
                      borderColor: getFeedbackPriorityMeta(item.priority).borderColor
                    }"
                  >
                    {{ getFeedbackPriorityMeta(item.priority).shortLabel }}
                  </span>
                </td>
                <td class="pm-grid-cell">
                  <span
                    class="pm-pill compact-pill"
                    :style="{
                      color: getFeedbackStatusMeta(item.status).color,
                      backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                      borderColor: getFeedbackStatusMeta(item.status).borderColor
                    }"
                  >
                    <span class="pm-pill-dot" :style="{ background: getFeedbackStatusMeta(item.status).dotColor }" />
                    {{ getFeedbackStatusMeta(item.status).label }}
                  </span>
                </td>
                <td class="pm-grid-cell">
                  <span v-if="item.releaseVersion" class="text-xs font-mono-code px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                    {{ item.releaseVersion }}
                  </span>
                  <span v-else-if="item.plannedReleaseHint" class="text-xs text-indigo-600">
                    {{ item.plannedReleaseHint }}
                  </span>
                  <span v-else class="text-xs text-slate-300">—</span>
                </td>
                <td class="pm-grid-cell">
                  <RichCellContent
                    v-if="item.customerReply"
                    :content="item.customerReply"
                    compact
                    :max-lines="2"
                    :max-thumbs="2"
                    :max-files="2"
                  />
                  <span v-else class="text-xs text-slate-300">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Release Notes Tab -->
      <div v-else class="space-y-3">
        <div v-if="releases.length === 0" class="pub-card p-10 text-center text-xs text-slate-400">
          暂无版本发布记录
        </div>
        <div v-for="rel in releases" :key="rel.id" class="pub-card p-5 space-y-2.5">
          <div class="flex items-center gap-2.5 flex-wrap">
            <span class="text-sm font-bold font-mono-code px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200">
              {{ rel.version }}
            </span>
            <span class="text-xs font-mono-code text-slate-500">{{ rel.releasedAt }}</span>
            <span v-if="rel.itemCount > 0" class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
              包含 {{ rel.itemCount }} 项更新
            </span>
          </div>
          <div class="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">{{ rel.summary }}</div>
          <div v-if="rel.items.length > 0" class="pt-2.5 border-t border-slate-100 flex flex-wrap gap-1.5">
            <span
              v-for="it in rel.items"
              :key="it.id"
              class="text-xs px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-600"
            >
              <b class="font-mono-code mr-1">{{ it.displayCode }}</b>{{ formatRichTextSummary(it.content, 48) }}
            </span>
          </div>
        </div>
      </div>

      <footer class="pub-footer">
        由 GridFlow · 格流 提供实时进度同步
      </footer>
    </div>

    <!-- Read-only Detail Drawer -->
    <AppDrawer
      v-model="detailVisible"
      :title="`反馈详情 · ${detailItem?.displayCode || ''}`"
      size="md"
      lock-scroll
    >
      <div v-if="detailItem" class="space-y-4">
        <div class="flex flex-wrap items-center gap-2">
          <span
            class="pm-pill"
            :style="{
              color: getFeedbackStatusMeta(detailItem.status).color,
              backgroundColor: getFeedbackStatusMeta(detailItem.status).bgColor,
              borderColor: getFeedbackStatusMeta(detailItem.status).borderColor
            }"
          >
            {{ getFeedbackStatusMeta(detailItem.status).label }}
          </span>
          <span class="pm-pill" style="background: #f8fafc">
            {{ getFeedbackTypeMeta(detailItem.type).label }}
          </span>
          <span class="pm-pill" style="background: #f8fafc">
            优先级：{{ getFeedbackPriorityMeta(detailItem.priority).shortLabel }}
          </span>
          <span v-if="detailItem.releaseVersion" class="pm-pill font-mono-code" style="background: #f0fdf4; color: #15803d; border-color: #bbf7d0">
            上线版本：{{ detailItem.releaseVersion }}
          </span>
        </div>

        <div class="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
          <div>提出人：<b>{{ detailItem.reporterName || '—' }}</b></div>
          <div>提交日期：<b class="font-mono-code">{{ detailItem.reportedAt }}</b></div>
          <div>专题/模块：<b>{{ [detailItem.sectionName, detailItem.moduleName].filter(Boolean).join(' / ') || '—' }}</b></div>
          <div>预计排期：<b>{{ detailItem.plannedReleaseHint || '—' }}</b></div>
        </div>

        <div>
          <div class="text-xs font-semibold text-slate-600 mb-1.5">需求 / 问题描述</div>
          <RichImageField :model-value="detailItem.content" readonly />
        </div>

        <div v-if="detailItem.customerReply">
          <div class="text-xs font-semibold text-slate-600 mb-1.5">处理说明 / 回复</div>
          <RichImageField :model-value="detailItem.customerReply" readonly />
        </div>
      </div>
    </AppDrawer>

    <!-- Public Submit Drawer -->
    <AppDrawer
      v-model="submitVisible"
      :title="`提交新反馈 · ${board?.name || ''}`"
      size="md"
      mode="form"
      lock-scroll
    >
      <el-form label-position="top">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <el-form-item label="您的姓名 / 科室" required>
            <el-input v-model="submitForm.reporterName" maxlength="64" placeholder="例如：医工科张工" />
          </el-form-item>
          <el-form-item label="联系方式（可选，仅项目团队可见）">
            <el-input v-model="submitForm.reporterContact" maxlength="128" placeholder="手机号或微信号（选填）" />
          </el-form-item>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <el-form-item v-if="board && board.sections.length > 0" label="所属专题">
            <el-select v-model="submitForm.sectionId" clearable placeholder="选择专题" class="w-full">
              <el-option v-for="s in board.sections" :key="s.id" :label="s.name" :value="s.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="功能模块（可选）">
            <el-input v-model="submitForm.moduleName" maxlength="100" placeholder="如：采购管理 / 小程序" />
          </el-form-item>
          <el-form-item label="反馈类型">
            <el-select v-model="submitForm.type" class="w-full">
              <el-option v-for="t in FEEDBACK_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="期望优先级">
            <el-select v-model="submitForm.priority" class="w-full">
              <el-option v-for="p in FEEDBACK_PRIORITY_LIST" :key="p.value" :label="p.shortLabel" :value="p.value" />
            </el-select>
          </el-form-item>
        </div>

        <el-form-item label="需求 / 问题描述" required>
          <RichImageField
            ref="submitRichFieldRef"
            v-model="submitForm.content"
            :rows="5"
            :upload-enabled="Boolean(board?.imageUploadEnabled)"
            :custom-upload="uploadPublicImage"
            :custom-file-upload="uploadPublicFile"
            placeholder="请尽量写清操作路径、期望效果或报错现象；支持粘贴截图或上传 Word / PDF / MD 等附件..."
            @uploading-change="handleRichUploadingChange"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="submitVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="submitting || isAttachmentUploading"
          @click="handlePublicSubmit"
        >
          {{ isAttachmentUploading ? '附件上传中...' : '提交反馈' }}
        </el-button>
      </template>
    </AppDrawer>
  </div>
</template>

<style scoped>
.pub-shell {
  min-height: 100vh;
  background: var(--surface-canvas);
  padding: 20px 16px 36px;
}

.pub-center {
  min-height: calc(100vh - 60px);
  display: grid;
  place-items: center;
}

.pub-container {
  max-width: 1220px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pub-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
}

.pub-header {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
}

.pub-accent {
  height: 4px;
  width: 100%;
}

.pub-header-inner {
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pub-code {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #e2e8f0;
}

.pub-kpi-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.kpi-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #f8fafc;
  color: var(--text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}
.kpi-chip:hover {
  border-color: var(--border-strong);
}
.kpi-chip.is-active {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pub-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.pub-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}
.pub-tab.is-active {
  background: var(--surface-card);
  border-color: var(--border-default);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
}

.pub-table-card {
  background: var(--surface-card);
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
}

.pub-footer {
  text-align: center;
  font-size: 11.5px;
  color: var(--text-muted);
  padding-top: 8px;
}
</style>
