<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowDown,
  Box,
  Calendar,
  Cellphone,
  ChatDotRound,
  Coin,
  Collection,
  Connection,
  DataAnalysis,
  DataBoard,
  Document,
  Expand,
  Files,
  Fold,
  FolderOpened,
  Guide,
  HomeFilled,
  Iphone,
  Key,
  Link,
  List,
  Lock,
  Management,
  Menu,
  Monitor,
  MostlyCloudy,
  Notebook,
  Operation,
  Promotion,
  Search,
  Setting,
  Share,
  SwitchButton,
  Tickets,
  Tools,
  TopRight,
  UploadFilled,
  User
} from '@element-plus/icons-vue'
import { ASSET_READ_PERMISSIONS, type PermissionCode } from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAssetsStore } from '@/stores/assets'
import { useFeedbackStore } from '@/stores/feedback'
import { navigatingTo, prefetchRoute } from '@/router'
import CommandPalette from '@/components/common/CommandPalette.vue'
import gridflowLogo from '@/assets/gridflow-logo.svg'

interface NavChild {
  name: string
  path: string
  label: string
  icon: Component
  permission?: PermissionCode
  external?: boolean
}

interface NavGroup {
  key: 'project' | 'devops' | 'release' | 'assets' | 'help' | 'demo' | 'system'
  label: string
  icon: Component
  showYunxiaoStatus?: boolean
  children: NavChild[]
}

const auth = useAuthStore()
const workspace = useWorkspaceStore()
const route = useRoute()
const router = useRouter()

const SIDEBAR_COLLAPSED_KEY = 'pm_sidebar_collapsed'
const SIDEBAR_GROUPS_KEY = 'pm_sidebar_groups'

function readSavedGroups(): Record<NavGroup['key'], boolean> {
  const defaults: Record<NavGroup['key'], boolean> = {
    project: true,
    devops: true,
    release: true,
    assets: true,
    help: true,
    demo: true,
    system: true
  }
  try {
    const raw = localStorage.getItem(SIDEBAR_GROUPS_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<Record<NavGroup['key'], boolean>>
    return {
      project: typeof parsed.project === 'boolean' ? parsed.project : true,
      devops: typeof parsed.devops === 'boolean' ? parsed.devops : true,
      release: typeof parsed.release === 'boolean' ? parsed.release : true,
      assets: typeof parsed.assets === 'boolean' ? parsed.assets : true,
      help: typeof parsed.help === 'boolean' ? parsed.help : true,
      demo: typeof parsed.demo === 'boolean' ? parsed.demo : true,
      system: typeof parsed.system === 'boolean' ? parsed.system : true
    }
  } catch {
    return defaults
  }
}

const savedCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY)
const collapsed = ref(
  savedCollapsed !== null ? savedCollapsed === '1' : window.innerWidth < 1080
)
const userPopoverOpen = ref(false)
const commandPaletteOpen = ref(false)

watch(collapsed, (val) => {
  localStorage.setItem(SIDEBAR_COLLAPSED_KEY, val ? '1' : '0')
  userPopoverOpen.value = false
})

const assets = useAssetsStore()
const feedbackStore = useFeedbackStore()
const navGroups = computed<NavGroup[]>(() => {
  const allGroups: NavGroup[] = [
    {
      key: 'project',
      label: '项目管理',
      icon: Management,
      children: [
        { name: 'customer-feedback', path: '/customer-feedback', label: '客户反馈', icon: ChatDotRound, permission: 'feedback:view' },
        { name: 'sprints', path: '/sprints', label: '双周迭代', icon: Calendar, permission: 'project:sprints:view' },
        { name: 'backlog', path: '/backlog', label: '产品待办', icon: Collection, permission: 'project:backlog:view' },
        { name: 'sprint-manage', path: '/sprint-manage', label: '迭代管理', icon: Operation, permission: 'project:sprint_manage:view' },
        { name: 'requirements', path: '/requirements', label: '需求列表', icon: List, permission: 'project:requirements:view' },
        { name: 'analytics', path: '/analytics', label: '迭代统计', icon: DataAnalysis, permission: 'project:analytics:view' }
      ]
    },
    {
      key: 'devops',
      label: '研发交付',
      icon: Box,
      showYunxiaoStatus: true,
      children: [
        { name: 'code-repos', path: '/code-repos', label: '代码管理', icon: FolderOpened, permission: 'devops:repo:view' },
        { name: 'deployments', path: '/deployments', label: '服务部署', icon: Promotion, permission: 'devops:deploy:view' }
      ]
    },
    {
      key: 'release',
      label: '版本发布',
      icon: UploadFilled,
      children: [
        {
          name: 'release-app-updates',
          path: '/release/app-updates',
          label: '应用热更新',
          icon: Iphone,
          permission: 'release:app:view'
        }
      ]
    },
    {
      key: 'assets',
      label: '资源台账',
      icon: Coin,
      children: [
        { name: 'assets-servers', path: '/assets/servers', label: '服务器与面板', icon: Monitor, permission: 'asset:server:view' },
        { name: 'assets-services', path: '/assets/services', label: '服务与端口', icon: Connection, permission: 'asset:service:view' },
        { name: 'assets-miniprograms', path: '/assets/miniprograms', label: '微信小程序', icon: Cellphone, permission: 'asset:miniprogram:view' },
        { name: 'assets-domains', path: '/assets/domains', label: '域名与解析', icon: Link, permission: 'asset:domain:view' },
        { name: 'assets-cloud-accounts', path: '/assets/cloud-accounts', label: '云账号', icon: Key, permission: 'asset:cloud_account:view' }
      ]
    },
    {
      key: 'help',
      label: '帮助中心',
      icon: Notebook,
      children: [
        { name: 'help-docs', path: '/help/docs', label: '文档中心', icon: Document, permission: 'help:doc:view' },
        { name: 'help-releases', path: '/help/releases', label: '发布日志', icon: Tickets, permission: 'help:release:view' },
        { name: 'help-sites', path: '/help/sites', label: '客户站点', icon: Guide, permission: 'help:site:view' }
      ]
    },
    {
      key: 'demo',
      label: '产品演示',
      icon: DataBoard,
      children: [
        { name: 'demo-portal', path: '/demo-portal', label: '演示门户配置', icon: Setting, permission: 'demo:portal:view' },
        { name: 'public-demo-portal', path: '/demo', label: '打开演示门户', icon: TopRight, permission: 'demo:portal:view', external: true }
      ]
    },
    {
      key: 'system',
      label: '系统管理',
      icon: Tools,
      children: [
        { name: 'system-projects', path: '/system/projects', label: '项目与客户线', icon: Files, permission: 'system:project:manage' },
        { name: 'system-users', path: '/system/users', label: '团队成员', icon: User, permission: 'system:user:view' },
        { name: 'system-roles', path: '/system/roles', label: '角色与权限', icon: Lock, permission: 'system:role:manage' },
        { name: 'system-yunxiao', path: '/system/yunxiao', label: '云效企业配置', icon: Share, permission: 'system:yunxiao:manage' },
        { name: 'system-storage', path: '/system/storage', label: '对象存储', icon: MostlyCloudy, permission: 'system:storage:manage' },
        { name: 'system-work-item-meta', path: '/system/work-item-meta', label: '工作项类型与状态', icon: Menu, permission: 'system:project:manage' },
        { name: 'system-login-logs', path: '/system/login-logs', label: '登录日志', icon: Tickets, permission: 'system:log:view' },
        { name: 'system-api-tokens', path: '/system/api-tokens', label: 'API 令牌', icon: Key },
        { name: 'system-profile', path: '/system/profile', label: '个人设置', icon: Setting }
      ]
    }
  ]

  return allGroups
    .map((g) => ({
      ...g,
      children: g.children.filter((item) => !item.permission || auth.can(item.permission))
    }))
    .filter((g) => g.children.length > 0)
})

const openGroups = reactive<Record<NavGroup['key'], boolean>>(readSavedGroups())

watch(
  openGroups,
  (val) => {
    try {
      localStorage.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(val))
    } catch {
      // ignore storage quota errors
    }
  },
  { deep: true }
)

const activeRouteName = computed(() => {
  const raw = navigatingTo.value || String(route.name || '')
  if (raw === 'help-doc-create' || raw === 'help-doc-edit') return 'help-docs'
  return raw
})
const isNavigating = computed(() => Boolean(navigatingTo.value && navigatingTo.value !== route.name))

function isGroupActive(group: NavGroup): boolean {
  return group.children.some((item) => item.name === activeRouteName.value)
}

function warning(name: string) {
  if (name === 'customer-feedback') {
    const pending = feedbackStore.summary?.pendingCount ?? 0
    return pending > 0 ? { count: pending, danger: false, title: `${pending} 条客户反馈待确认` } : null
  }
  const summary = assets.summary
  const counts =
    name === 'assets-servers'
      ? summary?.servers
      : name === 'assets-miniprograms'
        ? summary?.miniPrograms
        : name === 'assets-domains'
          ? summary?.domains
          : null
  return (
    counts && {
      count: counts.expiringCount + counts.expiredCount,
      danger: counts.expiredCount > 0,
      title: `${counts.expiringCount + counts.expiredCount} 项到期预警`
    }
  )
}

function toggleGroup(key: NavGroup['key']) {
  openGroups[key] = !openGroups[key]
}

watch(
  () => route.name,
  (activeName) => {
    for (const group of navGroups.value) {
      if (group.children.some((item) => item.name === activeName)) {
        openGroups[group.key] = true
      }
    }
  },
  { immediate: true }
)

function handleSidebarShortcut(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
  if (event.key.toLowerCase() !== 'b') return
  const target = event.target as HTMLElement | null
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return
  }
  event.preventDefault()
  collapsed.value = !collapsed.value
}

onMounted(async () => {
  window.addEventListener('keydown', handleSidebarShortcut)
  try {
    await auth.fetchMe()
    const tasks: Array<Promise<unknown>> = [workspace.refreshAll()]
    if (auth.canAny(ASSET_READ_PERMISSIONS)) {
      tasks.push(assets.refreshSummary())
    }
    if (auth.can('feedback:view')) {
      tasks.push(feedbackStore.refreshSummary())
    }
    await Promise.all(tasks)
  } catch {
    // handled by interceptor
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleSidebarShortcut)
})

function goToProfile() {
  userPopoverOpen.value = false
  router.push('/system/profile')
}

function handleLogout() {
  userPopoverOpen.value = false
  auth.logout()
  router.replace('/login')
}
</script>

<template>
  <div class="app-shell">
    <aside class="app-sidebar" :class="{ 'is-collapsed': collapsed }">
      <div class="sidebar-top">
        <div class="logo-row" @click="router.push('/workbench')">
          <img :src="gridflowLogo" alt="GridFlow · 格流" class="logo-img" />
          <div v-if="!collapsed" class="logo-text">
            <div class="logo-name">GridFlow · 格流</div>
          </div>
        </div>
        <button
          type="button"
          class="collapse-btn"
          :title="collapsed ? '展开侧边栏 (⌘/Ctrl+B)' : '收起侧边栏 (⌘/Ctrl+B)'"
          :aria-label="collapsed ? '展开侧边栏' : '收起侧边栏'"
          @click="collapsed = !collapsed"
        >
          <el-icon :size="15">
            <Expand v-if="collapsed" />
            <Fold v-else />
          </el-icon>
        </button>
      </div>

      <div class="sidebar-quick-search">
        <el-tooltip v-if="collapsed" content="快速跳转与搜索 (⌘/Ctrl+K)" placement="right" :show-after="100">
          <button
            type="button"
            class="quick-search-icon-btn"
            aria-label="打开全局快速跳转"
            @click="commandPaletteOpen = true"
          >
            <el-icon :size="15"><Search /></el-icon>
          </button>
        </el-tooltip>
        <button
          v-else
          type="button"
          class="quick-search-bar"
          @click="commandPaletteOpen = true"
        >
          <el-icon :size="13" class="quick-search-ico"><Search /></el-icon>
          <span class="quick-search-text">快速跳转 / 搜需求</span>
          <kbd class="quick-search-kbd">⌘K</kbd>
        </button>
      </div>

      <nav class="sidebar-nav">
        <template v-if="!collapsed">
          <router-link
            to="/workbench"
            class="nav-home-item"
            :class="{ 'is-active': activeRouteName === 'workbench' }"
            @mouseenter="prefetchRoute('workbench')"
            @focus="prefetchRoute('workbench')"
          >
            <el-icon :size="16" class="nav-home-icon"><HomeFilled /></el-icon>
            <span class="nav-label">工作台</span>
          </router-link>
          <div class="nav-home-divider" />
        </template>
        <template v-else>
          <el-tooltip content="工作台 · 首页概览" placement="right" :show-after="100">
            <router-link
              to="/workbench"
              class="nav-item"
              :class="{ 'is-active': activeRouteName === 'workbench' }"
              aria-label="工作台"
              @mouseenter="prefetchRoute('workbench')"
              @focus="prefetchRoute('workbench')"
            >
              <el-icon :size="17" class="nav-icon"><HomeFilled /></el-icon>
            </router-link>
          </el-tooltip>
          <div class="nav-divider" />
        </template>

        <template v-for="(group, gIdx) in navGroups" :key="group.key">
          <div v-if="collapsed && gIdx > 0" class="nav-divider" />

          <div v-if="!collapsed" class="nav-group">
            <button
              type="button"
              class="nav-group-trigger"
              :class="{ 'has-active': isGroupActive(group) }"
              :aria-expanded="openGroups[group.key]"
              @click="toggleGroup(group.key)"
            >
              <el-icon :size="16" class="nav-group-icon"><component :is="group.icon" /></el-icon>
              <span class="nav-group-label">{{ group.label }}</span>
              <span
                v-if="group.showYunxiaoStatus"
                class="yunxiao-dot"
                :class="auth.user?.yunxiaoBinding ? 'is-bound' : 'is-unbound'"
                :title="
                  auth.user?.yunxiaoBinding
                    ? `已绑定云效：${auth.user.yunxiaoBinding.yunxiaoName || auth.user.yunxiaoBinding.orgId}`
                    : '未绑定云效 PAT，点击菜单按向导绑定'
                "
              />
              <el-icon
                :size="13"
                class="nav-group-arrow"
                :class="{ 'is-closed': !openGroups[group.key] }"
              >
                <ArrowDown />
              </el-icon>
            </button>

            <div
              class="nav-sublist-wrap"
              :class="{ 'is-open': openGroups[group.key] }"
              :aria-hidden="!openGroups[group.key]"
            >
              <div class="nav-sublist">
                <template v-for="item in group.children" :key="item.name">
                  <a
                    v-if="item.external"
                    :href="item.path"
                    target="_blank"
                    rel="noopener"
                    class="nav-subitem"
                    :tabindex="openGroups[group.key] ? 0 : -1"
                  >
                    <el-icon :size="15" class="nav-icon"><component :is="item.icon" /></el-icon>
                    <span class="nav-label">{{ item.label }}</span>
                  </a>
                  <router-link
                    v-else
                    :to="item.path"
                    class="nav-subitem"
                    :class="{ 'is-active': activeRouteName === item.name }"
                    :tabindex="openGroups[group.key] ? 0 : -1"
                    @mouseenter="prefetchRoute(item.name)"
                    @focus="prefetchRoute(item.name)"
                  >
                    <el-icon :size="15" class="nav-icon"><component :is="item.icon" /></el-icon>
                    <span class="nav-label">{{ item.label }}</span>
                    <span
                      v-if="warning(item.name)?.count"
                      class="nav-warn-badge font-mono-code"
                      :class="warning(item.name)?.danger ? 'is-danger' : 'is-warning'"
                      :title="warning(item.name)?.title"
                    >
                      {{ warning(item.name)?.count }}
                    </span>
                  </router-link>
                </template>
              </div>
            </div>
          </div>

          <template v-else>
            <el-tooltip
              v-for="item in group.children"
              :key="item.name"
              :content="
                warning(item.name)?.count
                  ? `${group.label} · ${item.label}（${warning(item.name)?.count} 项到期预警）`
                  : `${group.label} · ${item.label}`
              "
              placement="right"
              :show-after="100"
            >
              <a
                v-if="item.external"
                :href="item.path"
                target="_blank"
                rel="noopener"
                class="nav-item"
                :aria-label="`${group.label} · ${item.label}`"
              >
                <el-icon :size="17" class="nav-icon"><component :is="item.icon" /></el-icon>
              </a>
              <router-link
                v-else
                :to="item.path"
                class="nav-item"
                :class="{ 'is-active': activeRouteName === item.name }"
                :aria-label="`${group.label} · ${item.label}`"
                @mouseenter="prefetchRoute(item.name)"
                @focus="prefetchRoute(item.name)"
              >
                <el-icon :size="17" class="nav-icon"><component :is="item.icon" /></el-icon>
                <span
                  v-if="warning(item.name)?.count"
                  class="nav-collapsed-dot"
                  :class="warning(item.name)?.danger ? 'is-danger' : 'is-warning'"
                  aria-hidden="true"
                />
                <span
                  v-else-if="group.showYunxiaoStatus && item.name === 'code-repos'"
                  class="nav-collapsed-dot"
                  :class="auth.user?.yunxiaoBinding ? 'is-bound' : 'is-unbound'"
                  aria-hidden="true"
                />
              </router-link>
            </el-tooltip>
          </template>
        </template>
      </nav>

      <div class="sidebar-bottom">
        <el-popover
          v-if="collapsed"
          v-model:visible="userPopoverOpen"
          placement="right-end"
          :width="208"
          trigger="click"
        >
          <template #reference>
            <button
              type="button"
              class="user-chip user-chip-trigger"
              :title="`${auth.user?.realName || '用户'} · 账号与退出`"
              aria-label="账号与退出菜单"
            >
              <div class="user-avatar">
                {{ (auth.user?.realName || 'U').slice(0, 1) }}
              </div>
            </button>
          </template>
          <div class="collapsed-user-menu">
            <div class="collapsed-user-head">
              <div class="user-avatar">{{ (auth.user?.realName || 'U').slice(0, 1) }}</div>
              <div class="user-meta">
                <div class="user-name">{{ auth.user?.realName || '用户' }}</div>
                <div class="user-role">
                  {{ auth.roleNamesLabel }}
                  <span v-if="auth.user?.username" class="font-mono-code"> · {{ auth.user.username }}</span>
                </div>
              </div>
            </div>
            <div class="collapsed-user-actions">
              <button type="button" class="collapsed-menu-btn" @click="goToProfile">
                <el-icon :size="14"><Setting /></el-icon>
                <span>个人设置</span>
              </button>
              <button type="button" class="collapsed-menu-btn is-danger" @click="handleLogout">
                <el-icon :size="14"><SwitchButton /></el-icon>
                <span>退出登录</span>
              </button>
            </div>
          </div>
        </el-popover>

        <div v-else class="user-chip">
          <button
            type="button"
            class="user-profile-link"
            :title="`${auth.user?.realName} (${auth.user?.username}) · 点击进入个人设置`"
            @click="goToProfile"
          >
            <div class="user-avatar">
              {{ (auth.user?.realName || 'U').slice(0, 1) }}
            </div>
            <div class="user-meta">
              <div class="user-name">{{ auth.user?.realName || '用户' }}</div>
              <div class="user-role" :title="auth.roleNamesLabel">{{ auth.roleNamesLabel }}</div>
            </div>
          </button>
          <el-popconfirm
            title="确定退出当前账号吗？"
            confirm-button-text="退出登录"
            cancel-button-text="取消"
            confirm-button-type="danger"
            width="192"
            @confirm="handleLogout"
          >
            <template #reference>
              <button
                type="button"
                class="logout-btn"
                title="退出登录"
                aria-label="退出登录"
              >
                <el-icon :size="15"><SwitchButton /></el-icon>
              </button>
            </template>
          </el-popconfirm>
        </div>
      </div>
    </aside>

    <main class="app-main">
      <div v-if="isNavigating" class="route-progress-bar" aria-hidden="true" />
      <router-view />
    </main>

    <CommandPalette v-model="commandPaletteOpen" @toggle-sidebar="collapsed = !collapsed" />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
  background: var(--surface-canvas);
}

.app-sidebar {
  width: 228px;
  flex-shrink: 0;
  background: var(--surface-sidebar);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  transition: width 180ms var(--ease-out-expo);
  user-select: none;
}

.app-sidebar.is-collapsed {
  width: 64px;
}

.sidebar-top {
  height: 56px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border-subtle);
}

.logo-row {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  min-width: 0;
}

.logo-img {
  width: 26px;
  height: 26px;
  object-fit: contain;
  flex-shrink: 0;
}

.logo-name {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.collapse-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo);
}

.collapse-btn:hover {
  background: oklch(0.92 0.01 250);
  color: var(--text-primary);
}

.sidebar-quick-search {
  padding: 10px 8px 2px;
}

.quick-search-bar {
  width: 100%;
  height: 32px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo),
    box-shadow 120ms var(--ease-out-expo);
}

.quick-search-bar:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
  box-shadow: 0 1px 3px oklch(0.2 0.02 255 / 0.05);
}

.quick-search-ico {
  flex-shrink: 0;
}

.quick-search-text {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.quick-search-kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-hover);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.quick-search-icon-btn {
  width: 100%;
  height: 34px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition:
    border-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo),
    background-color 120ms var(--ease-out-expo);
}

.quick-search-icon-btn:hover {
  border-color: var(--brand-primary);
  color: var(--brand-primary);
  background: var(--brand-soft);
}

.sidebar-nav {
  flex: 1;
  padding: 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
}

.nav-home-item {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 36px;
  min-height: 36px;
  flex-shrink: 0;
  padding: 0 10px;
  border-radius: 8px;
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.nav-home-item:not(.is-active):hover {
  background: oklch(0.935 0.012 250);
  color: var(--text-primary);
}

.nav-home-item:not(.is-active):hover .nav-home-icon {
  color: var(--text-primary);
}

.nav-home-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.nav-home-icon {
  flex-shrink: 0;
  color: var(--text-muted);
  transition: color 120ms var(--ease-out-expo);
}

.nav-home-item.is-active .nav-home-icon {
  color: var(--brand-primary);
}

.nav-home-divider {
  height: 1px;
  flex-shrink: 0;
  background: var(--border-subtle);
  margin: 4px 8px;
}

.nav-group {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: 2px;
}

.nav-group-trigger {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 9px;
  cursor: pointer;
  text-align: left;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.nav-group-trigger:hover {
  background: oklch(0.935 0.012 250);
  color: var(--text-primary);
}

.nav-group-trigger.has-active {
  color: var(--text-primary);
}

.nav-group-icon {
  flex-shrink: 0;
  color: var(--text-muted);
}

.nav-group-trigger.has-active .nav-group-icon {
  color: var(--brand-primary);
}

.nav-group-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-group-arrow {
  color: var(--text-muted);
  flex-shrink: 0;
  transition: transform 160ms var(--ease-out-expo);
}

.nav-group-arrow.is-closed {
  transform: rotate(-90deg);
}

.nav-sublist-wrap {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 180ms var(--ease-out-expo),
    opacity 150ms var(--ease-out-expo);
}

.nav-sublist-wrap.is-open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.nav-sublist {
  min-height: 0;
  overflow: hidden;
  margin-left: 17px;
  padding-left: 10px;
  border-left: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-subitem {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 34px;
  padding: 0 10px;
  border-radius: 7px;
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.nav-subitem:hover {
  background: oklch(0.935 0.012 250);
  color: var(--text-primary);
}

.nav-subitem.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
}

.nav-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-warn-badge {
  margin-left: auto;
  min-width: 19px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.nav-warn-badge.is-danger {
  color: #b91c1c;
  background: #fee2e2;
  border: 1px solid #fecaca;
}

.nav-warn-badge.is-warning {
  color: #b45309;
  background: #fef3c7;
  border: 1px solid #fde68a;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 38px;
  min-height: 38px;
  flex-shrink: 0;
  padding: 0;
  border-radius: 8px;
  text-decoration: none;
  color: var(--text-secondary);
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.nav-collapsed-dot {
  position: absolute;
  top: 7px;
  right: 10px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--surface-sidebar);
}

.nav-collapsed-dot.is-danger {
  background: #dc2626;
}

.nav-collapsed-dot.is-warning {
  background: #d97706;
}

.nav-collapsed-dot.is-bound {
  background: #16a34a;
}

.nav-collapsed-dot.is-unbound {
  background: #cbd5e1;
}

.nav-item:hover {
  background: oklch(0.935 0.012 250);
  color: var(--text-primary);
}

.nav-item.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.nav-divider {
  height: 1px;
  flex-shrink: 0;
  background: var(--border-subtle);
  margin: 4px 8px;
}

.yunxiao-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.yunxiao-dot.is-bound {
  background: #16a34a;
  box-shadow: 0 0 0 2px #dcfce7;
}

.yunxiao-dot.is-unbound {
  background: #cbd5e1;
}

.sidebar-bottom {
  padding: 10px 8px;
  border-top: 1px solid var(--border-subtle);
}

.user-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 8px;
}

.user-profile-link {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo);
}

.user-profile-link:hover {
  background: oklch(0.935 0.012 250);
}

.user-chip-trigger {
  width: 100%;
  border: none;
  background: transparent;
  cursor: pointer;
  transition: background-color 120ms var(--ease-out-expo);
}

.user-chip-trigger:hover {
  background: oklch(0.935 0.012 250);
}

.collapsed-user-menu {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.collapsed-user-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.collapsed-user-actions {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.collapsed-menu-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.collapsed-menu-btn:hover {
  background: var(--surface-hover);
}

.collapsed-menu-btn.is-danger {
  color: #dc2626;
}

.collapsed-menu-btn.is-danger:hover {
  background: #fee2e2;
}

.app-sidebar.is-collapsed .user-chip {
  justify-content: center;
  padding: 6px 0;
}

.user-avatar {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: oklch(0.91 0.04 255);
  color: var(--brand-primary);
  font-weight: 700;
  font-size: 13px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.user-meta {
  min-width: 0;
  flex: 1;
}

.user-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-role {
  font-size: 11px;
  color: var(--text-muted);
}

.logout-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.logout-btn:hover {
  background: #fee2e2;
  color: #dc2626;
}

.app-main {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.route-progress-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 60;
  pointer-events: none;
  background: linear-gradient(90deg, transparent 0%, var(--brand-primary) 50%, transparent 100%);
  background-size: 200% 100%;
  animation: route-progress-slide 0.9s linear infinite;
}

@keyframes route-progress-slide {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}
</style>
