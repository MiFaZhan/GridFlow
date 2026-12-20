<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import {
  Calendar,
  Cellphone,
  ChatDotRound,
  Collection,
  Connection,
  DataAnalysis,
  DataBoard,
  Document,
  Files,
  FolderOpened,
  Guide,
  HomeFilled,
  Iphone,
  Key,
  Link,
  List,
  Lock,
  Monitor,
  MostlyCloudy,
  Operation,
  Promotion,
  Refresh,
  Search,
  Setting,
  Share,
  Tickets,
  TopRight,
  User
} from '@element-plus/icons-vue'
import {
  formatRichTextSummary,
  getSprintStatusMeta,
  getStatusMeta,
  WORK_ITEM_READ_PERMISSIONS,
  type PermissionCode,
  type WorkItemDTO
} from '@proj-manager/shared'
import { workItemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'toggle-sidebar'): void
}>()

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspaceStore()

const query = ref('')
const activeIdx = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLDivElement | null>(null)

const searchingItems = ref(false)
const matchedItems = ref<WorkItemDTO[]>([])
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

interface CommandEntry {
  id: string
  group: string
  label: string
  sub?: string
  badge?: string
  badgeStyle?: Record<string, string>
  dotColor?: string
  icon?: Component
  keywords: string
  permission?: PermissionCode
  action: () => void | Promise<void>
}

const navEntries = computed<CommandEntry[]>(() => {
  const allNavs: CommandEntry[] = [
    { id: 'nav-workbench', group: '页面导航', label: '工作台', sub: '首页 · 管理全局与个人研发双视角概览', icon: HomeFilled, keywords: 'workbench home dashboard 工作台 首页 概览 看板 待办', action: () => void router.push('/workbench') },
    { id: 'nav-customer-feedback', group: '页面导航', label: '客户反馈', sub: '项目管理 · 各客户产线独立反馈跟踪与评估排期', icon: ChatDotRound, keywords: 'feedback 客户 反馈 评估 排期 分享 腾讯文档', permission: 'feedback:view', action: () => void router.push('/customer-feedback') },
    { id: 'nav-sprints', group: '页面导航', label: '双周迭代', sub: '项目管理 · 表格 / 看板 / 成员负载', icon: Calendar, keywords: 'sprints 迭代 看板 排期', permission: 'project:sprints:view', action: () => void router.push('/sprints') },
    { id: 'nav-backlog', group: '页面导航', label: '产品待办', sub: '项目管理 · 未排期需求池', icon: Collection, keywords: 'backlog 待办 需求池', permission: 'project:backlog:view', action: () => void router.push('/backlog') },
    { id: 'nav-sprint-manage', group: '页面导航', label: '迭代管理', sub: '项目管理 · 全部双周迭代台账', icon: Operation, keywords: 'sprint manage 迭代管理 归档', permission: 'project:sprint_manage:view', action: () => void router.push('/sprint-manage') },
    { id: 'nav-requirements', group: '页面导航', label: '需求列表', sub: '项目管理 · 全量历史需求总台账', icon: List, keywords: 'requirements 需求 台账 历史', permission: 'project:requirements:view', action: () => void router.push('/requirements') },
    { id: 'nav-analytics', group: '页面导航', label: '迭代统计', sub: '项目管理 · 完成率与成员负载图表', icon: DataAnalysis, keywords: 'analytics 统计 图表 负载 趋势', permission: 'project:analytics:view', action: () => void router.push('/analytics') },
    { id: 'nav-code-repos', group: '页面导航', label: '代码管理', sub: '研发交付 · 云效 Codeup 仓库 / 分支 / MR', icon: FolderOpened, keywords: 'code repos git codeup 代码 仓库 分支 mr', permission: 'devops:repo:view', action: () => void router.push('/code-repos') },
    { id: 'nav-deployments', group: '页面导航', label: '服务部署', sub: '研发交付 · 云效 Flow 流水线与日志', icon: Promotion, keywords: 'deployments flow pipeline 部署 发版 流水线 日志', permission: 'devops:deploy:view', action: () => void router.push('/deployments') },
    { id: 'nav-release-app-updates', group: '页面导航', label: '应用热更新', sub: '版本发布 · APP WGT 热更新 / 整包 / 应用市场 / 灰度与回滚', icon: Iphone, keywords: 'release app ota wgt apk ipa store 版本 发布 热更新 灰度 回滚', permission: 'release:app:view', action: () => void router.push('/release/app-updates') },
    { id: 'nav-servers', group: '页面导航', label: '服务器与面板', sub: '资源台账 · 主机 IP / SSH / 面板凭据', icon: Monitor, keywords: 'servers 主机 服务器 ssh 面板 1panel 宝塔', permission: 'asset:server:view', action: () => void router.push('/assets/servers') },
    { id: 'nav-services', group: '页面导航', label: '服务与端口', sub: '资源台账 · 端口分布与 Redis 槽位图', icon: Connection, keywords: 'services 端口 服务 redis 槽位', permission: 'asset:service:view', action: () => void router.push('/assets/services') },
    { id: 'nav-miniprograms', group: '页面导航', label: '微信小程序', sub: '资源台账 · AppID / 密钥 / 年审提醒', icon: Cellphone, keywords: 'miniprograms 小程序 微信 年审 appid', permission: 'asset:miniprogram:view', action: () => void router.push('/assets/miniprograms') },
    { id: 'nav-domains', group: '页面导航', label: '域名与解析', sub: '资源台账 · 阿里云多主体 DNS 管理', icon: Link, keywords: 'domains dns 域名 解析 阿里云', permission: 'asset:domain:view', action: () => void router.push('/assets/domains') },
    {
      id: 'nav-cloud-accounts',
      group: '页面导航',
      label: '云账号',
      sub: '资源台账 · 控制台凭据与 OpenAPI 接入',
      icon: Key,
      keywords: 'cloud accounts 云账号 ram aliyun 阿里云 华为云',
      permission: 'asset:cloud_account:view',
      action: () => void router.push('/assets/cloud-accounts')
    },
    {
      id: 'nav-help-docs',
      group: '页面导航',
      label: '文档中心',
      sub: '帮助中心 · 多级栏目树与沉浸式 Markdown 文档管理',
      icon: Document,
      keywords: 'help docs 文档中心 帮助文档 栏目 手册 markdown',
      permission: 'help:doc:view',
      action: () => void router.push('/help/docs')
    },
    {
      id: 'nav-help-releases',
      group: '页面导航',
      label: '发布日志',
      sub: '帮助中心 · 产线通用版与客户专版版本更新日志',
      icon: Tickets,
      keywords: 'help releases changelog 发布日志 更新日志 版本',
      permission: 'help:release:view',
      action: () => void router.push('/help/releases')
    },
    {
      id: 'nav-help-sites',
      group: '页面导航',
      label: '客户站点',
      sub: '帮助中心 · 客户入口、专属访问链接与公开域名',
      icon: Guide,
      keywords: 'help sites links 客户站点 客户链接 帮助中心 专属链接',
      permission: 'help:site:view',
      action: () => void router.push('/help/sites')
    },
    {
      id: 'nav-demo-portal',
      group: '页面导航',
      label: '演示门户配置',
      sub: '产品演示 · 维护演示入口、加密演示凭据、小程序码与探活',
      icon: DataBoard,
      keywords: 'demo portal 产品演示 演示门户 账号 密码 二维码 探活',
      permission: 'demo:portal:view',
      action: () => void router.push('/demo-portal')
    },
    {
      id: 'nav-demo-portal-open',
      group: '页面导航',
      label: '打开产品演示门户',
      sub: '产品演示 · 在新标签页打开对外公开产品演示入口 (/demo)',
      icon: TopRight,
      keywords: 'demo open 打开 产品演示 公开门户 投屏',
      permission: 'demo:portal:view',
      action: () => {
        window.open('/demo', '_blank', 'noopener')
      }
    },
    {
      id: 'nav-system-projects',
      group: '页面导航',
      label: '项目与客户线',
      sub: '系统管理 · 标准产品 / 客户产线字典与钉钉通知',
      icon: Files,
      keywords: 'projects 项目 客户线 产线 字典 标识色 钉钉 webhook',
      permission: 'system:project:manage',
      action: () => void router.push('/system/projects')
    },
    {
      id: 'nav-system-users',
      group: '页面导航',
      label: '团队成员',
      sub: '系统管理 · 成员账号、多角色分配与云效绑定',
      icon: User,
      keywords: 'users members 团队 成员 账号 角色 权限 密码 重置',
      permission: 'system:user:view',
      action: () => void router.push('/system/users')
    },
    {
      id: 'nav-system-roles',
      group: '页面导航',
      label: '角色与权限',
      sub: '系统管理 · 自定义角色、功能权限树与角色成员授权',
      icon: Lock,
      keywords: 'roles rbac permissions 角色 权限 授权 功能 配置',
      permission: 'system:role:manage',
      action: () => void router.push('/system/roles')
    },
    {
      id: 'nav-system-yunxiao',
      group: '页面导航',
      label: '云效企业配置',
      sub: '系统管理 · 多套云效组织与 OpenAPI 配置、主配置切换',
      icon: Share,
      keywords: 'yunxiao devops codeup flow 云效 企业 配置 组织 openapi 主配置',
      permission: 'system:yunxiao:manage',
      action: () => void router.push('/system/yunxiao')
    },
    {
      id: 'nav-system-storage',
      group: '页面导航',
      label: '对象存储 (OBS)',
      sub: '系统管理 · 多套华为云 OBS 存储桶管理、主配置切换与连通测试',
      icon: MostlyCloudy,
      keywords: 'obs storage 华为云 对象存储 图片 截图 bucket ak sk 主配置',
      permission: 'system:storage:manage',
      action: () => void router.push('/system/storage')
    },
    {
      id: 'nav-login-logs',
      group: '页面导航',
      label: '登录日志',
      sub: '系统管理 · 登录记录与全站操作审计',
      icon: Tickets,
      keywords: 'logs audit 登录日志 操作审计',
      permission: 'system:log:view',
      action: () => void router.push('/system/login-logs')
    },
    {
      id: 'nav-system-profile',
      group: '页面导航',
      label: '个人设置',
      sub: '系统管理 · 个人资料、登录密码与云效 PAT 绑定',
      icon: Setting,
      keywords: 'profile settings 个人 设置 资料 密码 安全 云效 pat 令牌',
      action: () => void router.push('/system/profile')
    }
  ]

  return allNavs.filter((item) => !item.permission || auth.can(item.permission))
})

const sprintEntries = computed<CommandEntry[]>(() => {
  if (!auth.can('project:sprints:view')) return []
  return workspace.sprints.slice(0, 8).map((sp) => {
    const meta = getSprintStatusMeta(sp.status)
    return {
      id: `sprint-${sp.id}`,
      group: '切换双周迭代',
      label: sp.name,
      sub: `${sp.startDate} ~ ${sp.endDate}${sp.goal ? ` · ${sp.goal}` : ''}`,
      badge: meta.label,
      badgeStyle: { color: meta.color, backgroundColor: meta.bgColor, borderColor: meta.borderColor },
      icon: Calendar,
      keywords: `${sp.name} ${sp.goal || ''} ${meta.label} sprint 迭代`,
      action: () => void router.push({ path: '/sprints', query: { sprintId: String(sp.id) } })
    }
  })
})

const quickActionEntries = computed<CommandEntry[]>(() => [
  {
    id: 'act-toggle-sidebar',
    group: '快捷动作',
    label: '切换侧边栏展开 / 收起',
    sub: '快捷键 ⌘/Ctrl + B',
    icon: Operation,
    keywords: 'sidebar 侧边栏 折叠 收起 展开',
    action: () => emit('toggle-sidebar')
  },
  {
    id: 'act-refresh-ws',
    group: '快捷动作',
    label: '刷新工作台基础缓存',
    sub: '重新拉取项目、成员与迭代列表',
    icon: Refresh,
    keywords: 'refresh 刷新 缓存 同步',
    action: async () => {
      await workspace.refreshAll()
    }
  }
])

const workItemEntries = computed<CommandEntry[]>(() =>
  matchedItems.value.map((item) => {
    const st = getStatusMeta(item.status)
    return {
      id: `item-${item.id}`,
      group: '匹配的需求记录',
      label: formatRichTextSummary(item.description, 100) || '[媒体需求]',
      sub: `${item.code} · ${item.project?.name || ''}${item.moduleName ? ` / ${item.moduleName}` : ''}${item.sprint?.name ? ` · ${item.sprint.name}` : ' · 未排期'}`,
      badge: st.label,
      badgeStyle: { color: st.color, backgroundColor: st.bgColor, borderColor: st.borderColor },
      dotColor: item.project?.color || '#2563eb',
      keywords: `${item.code} ${item.description}`,
      action: () => {
        if (item.sprintId) {
          void router.push({ path: '/sprints', query: { sprintId: String(item.sprintId) } })
        } else {
          void router.push('/backlog')
        }
      }
    }
  })
)

const filteredEntries = computed<CommandEntry[]>(() => {
  const kw = query.value.trim().toLowerCase()
  const base = [...navEntries.value, ...sprintEntries.value, ...quickActionEntries.value]
  if (!kw) {
    return [...navEntries.value.slice(0, 7), ...sprintEntries.value.slice(0, 4), ...quickActionEntries.value]
  }
  const tokens = kw.split(/\s+/).filter(Boolean)
  const matchedBase = base.filter((entry) => {
    const hay = `${entry.label} ${entry.sub || ''} ${entry.keywords}`.toLowerCase()
    return tokens.every((t) => hay.includes(t))
  })
  return [...workItemEntries.value, ...matchedBase]
})

const groupedEntries = computed(() => {
  const groups: Array<{ name: string; items: Array<CommandEntry & { flatIndex: number }> }> = []
  const map = new Map<string, Array<CommandEntry & { flatIndex: number }>>()
  filteredEntries.value.forEach((entry, flatIndex) => {
    if (!map.has(entry.group)) {
      const arr: Array<CommandEntry & { flatIndex: number }> = []
      map.set(entry.group, arr)
      groups.push({ name: entry.group, items: arr })
    }
    map.get(entry.group)!.push({ ...entry, flatIndex })
  })
  return groups
})

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      query.value = ''
      matchedItems.value = []
      activeIdx.value = 0
      await nextTick()
      inputRef.value?.focus()
    } else if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
  }
)

watch(query, (val) => {
  activeIdx.value = 0
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
  const trimmed = val.trim()
  if (trimmed.length < 2 || !auth.canAny(WORK_ITEM_READ_PERMISSIONS)) {
    matchedItems.value = []
    searchingItems.value = false
    return
  }
  searchingItems.value = true
  const seq = ++searchSeq
  searchTimer = setTimeout(async () => {
    try {
      const res = await workItemApi.list({ keyword: trimmed })
      if (seq === searchSeq) {
        matchedItems.value = res.slice(0, 6)
      }
    } catch {
      if (seq === searchSeq) matchedItems.value = []
    } finally {
      if (seq === searchSeq) searchingItems.value = false
    }
  }, 220)
})

watch(filteredEntries, (list) => {
  if (activeIdx.value >= list.length) {
    activeIdx.value = Math.max(0, list.length - 1)
  }
})

function close() {
  emit('update:modelValue', false)
}

function runEntry(entry: CommandEntry | undefined) {
  if (!entry) return
  close()
  void entry.action()
}

function scrollActiveIntoView() {
  nextTick(() => {
    const el = listRef.value?.querySelector<HTMLElement>('.cmd-item.is-active')
    el?.scrollIntoView({ block: 'nearest' })
  })
}

function onInputKeydown(event: KeyboardEvent) {
  const len = filteredEntries.value.length
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (!len) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIdx.value = (activeIdx.value + 1) % len
    scrollActiveIntoView()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIdx.value = (activeIdx.value - 1 + len) % len
    scrollActiveIntoView()
  } else if (event.key === 'Enter') {
    if (event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    runEntry(filteredEntries.value[activeIdx.value])
  }
}

function onGlobalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    emit('update:modelValue', !props.modelValue)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="cmd-fade">
      <div v-if="modelValue" class="cmd-backdrop" @mousedown.self="close">
        <div class="cmd-dialog" role="dialog" aria-modal="true" aria-label="全局快速跳转与搜索">
          <div class="cmd-input-row">
            <el-icon :size="16" class="cmd-search-icon"><Search /></el-icon>
            <input
              ref="inputRef"
              v-model="query"
              type="text"
              class="cmd-input"
              placeholder="跳转页面、切换双周迭代，或输入编号/关键词检索需求..."
              @keydown="onInputKeydown"
            />
            <span v-if="searchingItems" class="cmd-searching">检索中...</span>
            <kbd class="cmd-esc">ESC</kbd>
          </div>

          <div ref="listRef" class="cmd-list">
            <div v-if="groupedEntries.length === 0" class="cmd-empty">
              未找到匹配「{{ query }}」的页面、迭代或需求
            </div>

            <div v-for="grp in groupedEntries" :key="grp.name" class="cmd-group">
              <div class="cmd-group-title">{{ grp.name }}</div>
              <button
                v-for="item in grp.items"
                :key="item.id"
                type="button"
                class="cmd-item"
                :class="{ 'is-active': activeIdx === item.flatIndex }"
                @mouseenter="activeIdx = item.flatIndex"
                @click="runEntry(item)"
              >
                <span v-if="item.dotColor" class="cmd-item-dot" :style="{ background: item.dotColor }" />
                <el-icon v-else-if="item.icon" :size="15" class="cmd-item-icon">
                  <component :is="item.icon" />
                </el-icon>
                <div class="cmd-item-main">
                  <div class="cmd-item-label">{{ item.label }}</div>
                  <div v-if="item.sub" class="cmd-item-sub">{{ item.sub }}</div>
                </div>
                <span v-if="item.badge" class="pm-pill compact-pill" :style="item.badgeStyle">
                  {{ item.badge }}
                </span>
              </button>
            </div>
          </div>

          <footer class="cmd-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
            <span><kbd>↵</kbd> 打开</span>
            <span><kbd>ESC</kbd> 关闭</span>
            <span class="ml-auto">快捷键 <kbd>⌘K</kbd></span>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.cmd-backdrop {
  position: fixed;
  inset: 0;
  z-index: 3200;
  background: oklch(0.18 0.025 255 / 0.36);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: min(14vh, 110px) 16px 24px;
}

.cmd-dialog {
  width: min(600px, 100%);
  background: var(--surface-card);
  border: 1px solid var(--border-default);
  border-radius: 14px;
  box-shadow:
    0 24px 60px oklch(0.16 0.03 255 / 0.24),
    0 4px 12px oklch(0.16 0.03 255 / 0.08);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.cmd-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.cmd-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.cmd-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14.5px;
  font-family: inherit;
  color: var(--text-primary);
}

.cmd-input::placeholder {
  color: var(--text-muted);
}

.cmd-searching {
  font-size: 11px;
  color: var(--brand-primary);
  flex-shrink: 0;
}

.cmd-esc {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
  flex-shrink: 0;
}

.cmd-list {
  max-height: min(56vh, 420px);
  overflow-y: auto;
  padding: 8px;
}

.cmd-empty {
  padding: 36px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.cmd-group + .cmd-group {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.cmd-group-title {
  padding: 2px 10px 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}

.cmd-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 100ms var(--ease-out-expo);
}

.cmd-item.is-active {
  background: var(--brand-soft);
}

.cmd-item-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.cmd-item.is-active .cmd-item-icon {
  color: var(--brand-primary);
}

.cmd-item-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  margin: 0 3.5px;
}

.cmd-item-main {
  flex: 1;
  min-width: 0;
}

.cmd-item-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmd-item.is-active .cmd-item-label {
  color: var(--brand-primary);
}

.cmd-item-sub {
  margin-top: 1px;
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmd-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.985 0.005 250);
  font-size: 11px;
  color: var(--text-muted);
}

.cmd-foot kbd {
  display: inline-block;
  margin-right: 3px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--text-secondary);
}

.cmd-fade-enter-active,
.cmd-fade-leave-active {
  transition: opacity 150ms var(--ease-out-expo);
}

.cmd-fade-enter-active .cmd-dialog,
.cmd-fade-leave-active .cmd-dialog {
  transition: transform 160ms var(--ease-out-expo), opacity 150ms var(--ease-out-expo);
}

.cmd-fade-enter-from,
.cmd-fade-leave-to {
  opacity: 0;
}

.cmd-fade-enter-from .cmd-dialog,
.cmd-fade-leave-to .cmd-dialog {
  opacity: 0;
  transform: translateY(-8px) scale(0.98);
}
</style>
