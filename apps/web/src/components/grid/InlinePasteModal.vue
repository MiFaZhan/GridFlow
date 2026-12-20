<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  PRIORITY_LABEL_TO_ENUM,
  TYPE_LABEL_TO_ENUM,
  WORK_ITEM_PRIORITY_LIST,
  WORK_ITEM_TYPE_LIST,
  type WorkItemPriority,
  type WorkItemType
} from '@proj-manager/shared'
import { workItemApi, type CreateWorkItemPayload } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  defaultSprintId?: number | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'created', count: number): void
}>()

const auth = useAuthStore()
const workspace = useWorkspaceStore()

const canManageAll = computed(() => auth.can('work_item:manage_all'))
const assignableUsers = computed(() =>
  canManageAll.value ? workspace.users : auth.user ? [auth.user] : []
)

const rawText = ref('')
const submitting = ref(false)
const defaults = reactive({
  projectId: 0,
  moduleName: '',
  type: 'REQ' as WorkItemType,
  priority: 'P1' as WorkItemPriority,
  ownerId: null as number | null,
  sprintId: null as number | null
})

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      defaults.projectId = defaults.projectId || workspace.projects[0]?.id || 0
      defaults.sprintId = props.defaultSprintId ?? null
      if (!canManageAll.value) {
        defaults.ownerId = auth.user?.id ?? null
      }
    }
  }
)

interface ParsedRow {
  projectId: number
  projectName: string
  moduleName: string
  type: WorkItemType
  description: string
  priority: WorkItemPriority
  ownerId: number | null
  ownerName: string
  ignoredOtherOwner: boolean
}

const parsedRows = computed<ParsedRow[]>(() => {
  const lines = rawText.value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const projectByName = new Map(workspace.projects.map((p) => [p.name, p]))
  const userByName = new Map(workspace.users.map((u) => [u.realName, u]))
  const defaultProject = workspace.projects.find((p) => p.id === defaults.projectId)
  const defaultUser =
    workspace.users.find((u) => u.id === defaults.ownerId) ??
    (auth.user && auth.user.id === defaults.ownerId ? auth.user : undefined)

  return lines
    .map((line) => {
      const cols = line.split('\t').map((c) => c.trim())
      let projectId = defaults.projectId
      let projectName = defaultProject?.name || ''
      let moduleName = defaults.moduleName
      let type: WorkItemType = defaults.type
      let description = line
      let priority: WorkItemPriority = defaults.priority
      let ownerId = defaults.ownerId
      let ownerName = defaultUser?.realName || ''
      let ignoredOtherOwner = false

      if (cols.length >= 2) {
        // Smart TSV parsing: detect known project/type/priority/owner columns, longest leftover is description
        const remaining: string[] = []
        for (const col of cols) {
          if (!col) continue
          const cleanedOwner = col.replace(/^@/, '')
          if (projectByName.has(col)) {
            const p = projectByName.get(col)!
            projectId = p.id
            projectName = p.name
          } else if (TYPE_LABEL_TO_ENUM[col]) {
            type = TYPE_LABEL_TO_ENUM[col]
          } else if (PRIORITY_LABEL_TO_ENUM[col.toUpperCase()]) {
            priority = PRIORITY_LABEL_TO_ENUM[col.toUpperCase()]
          } else if (userByName.has(cleanedOwner)) {
            const u = userByName.get(cleanedOwner)!
            if (canManageAll.value || u.id === auth.user?.id) {
              ownerId = u.id
              ownerName = u.realName
            } else {
              ignoredOtherOwner = true
            }
          } else if (/^(REQ|BUG|OTH)-\d{8}-\d+$/i.test(col)) {
            // ignore pasted old generated IDs
          } else {
            remaining.push(col)
          }
        }
        if (remaining.length >= 2) {
          moduleName = remaining[0]
          description = remaining.slice(1).join(' ')
        } else if (remaining.length === 1) {
          description = remaining[0]
        }
      }

      return {
        projectId,
        projectName,
        moduleName,
        type,
        description,
        priority,
        ownerId,
        ownerName,
        ignoredOtherOwner
      }
    })
    .filter((r) => r.description.trim().length > 0)
})

const hasIgnoredOtherOwners = computed(() => parsedRows.value.some((r) => r.ignoredOtherOwner))

async function handleSubmit() {
  if (!parsedRows.value.length) {
    ElMessage.warning('请先粘贴至少一行需求内容')
    return
  }
  if (parsedRows.value.some((r) => !r.projectId)) {
    ElMessage.warning('请先选择默认归属项目')
    return
  }

  submitting.value = true
  try {
    const payload: CreateWorkItemPayload[] = parsedRows.value.map((r) => ({
      projectId: r.projectId,
      moduleName: r.moduleName,
      type: r.type,
      description: r.description,
      priority: r.priority,
      ownerId: r.ownerId,
      sprintId: defaults.sprintId
    }))
    const res = await workItemApi.batchCreate(payload)
    ElMessage.success(`已批量创建 ${res.count} 条需求`)
    rawText.value = ''
    emit('update:modelValue', false)
    emit('created', res.count)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    title="从表格 / 文本批量粘贴建行"
    size="lg"
    mode="form"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="space-y-4">
      <div class="grid grid-cols-2 md:grid-cols-5 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
        <div>
          <div class="text-xs text-slate-500 mb-1">默认项目</div>
          <el-select v-model="defaults.projectId" size="small" filterable class="w-full">
            <el-option v-for="p in workspace.projects" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
        </div>
        <div>
          <div class="text-xs text-slate-500 mb-1">默认模块</div>
          <el-input v-model="defaults.moduleName" size="small" placeholder="可选" />
        </div>
        <div>
          <div class="text-xs text-slate-500 mb-1">默认类型</div>
          <el-select v-model="defaults.type" size="small" class="w-full">
            <el-option v-for="t in WORK_ITEM_TYPE_LIST" :key="t.value" :label="t.label" :value="t.value" />
          </el-select>
        </div>
        <div>
          <div class="text-xs text-slate-500 mb-1">默认负责人</div>
          <el-select v-model="defaults.ownerId" size="small" clearable placeholder="未分配" class="w-full">
            <el-option
              v-for="u in assignableUsers"
              :key="u.id"
              :label="canManageAll ? u.realName : `${u.realName}（本人）`"
              :value="u.id"
            />
          </el-select>
        </div>
        <div>
          <div class="text-xs text-slate-500 mb-1">默认优先级</div>
          <el-select v-model="defaults.priority" size="small" class="w-full">
            <el-option v-for="p in WORK_ITEM_PRIORITY_LIST" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
        </div>
      </div>

      <div>
        <div class="text-xs text-slate-500 mb-1">
          每行一条需求；直接从钉钉表格/Excel 复制多列（Tab 分隔）时，会自动识别项目名、类型、优先级与负责人
        </div>
        <el-input
          v-model="rawText"
          type="textarea"
          :rows="6"
          placeholder="例如：&#10;核心产品平台 支持粘贴截图上传对象存储&#10;开放接口网关	限流治理	需求	增加租户级 QPS 限流规则	P1	@林辰"
        />
      </div>

      <div v-if="hasIgnoredOtherOwners" class="text-xs px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
        普通成员不可替他人建单，粘贴内容中识别到的其他同事姓名已自动调整为当前默认负责人。
      </div>

      <div v-if="parsedRows.length > 0">
        <div class="text-xs font-semibold text-slate-600 mb-1.5">
          实时解析预览（共 {{ parsedRows.length }} 条，系统将自动生成编号）
        </div>
        <div class="max-h-96 overflow-y-auto border border-slate-200 rounded-lg">
          <el-table :data="parsedRows" size="small">
            <el-table-column prop="projectName" label="项目" width="105" />
            <el-table-column prop="moduleName" label="模块" width="95" />
            <el-table-column prop="description" label="详细描述" min-width="220" show-overflow-tooltip />
            <el-table-column prop="priority" label="优先级" width="66" align="center" />
            <el-table-column prop="ownerName" label="负责人" width="84" />
          </el-table>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="submitting" :disabled="parsedRows.length === 0" @click="handleSubmit">
        批量创建 {{ parsedRows.length }} 条
      </el-button>
    </template>
  </AppDrawer>
</template>
