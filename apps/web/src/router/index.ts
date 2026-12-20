import { ref } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { ElMessage } from 'element-plus'
import { getPermissionLabel, type PermissionCode } from '@proj-manager/shared'
import { useAuthStore } from '@/stores/auth'
import { abortRouteRequests } from '@/api/client'

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean
    title?: string
    permission?: PermissionCode
  }
}

const routeLoaders = {
  login: () => import('@/views/LoginView.vue'),
  layout: () => import('@/layouts/MainLayout.vue'),
  workbench: () => import('@/views/WorkbenchView.vue'),
  'public-feedback': () => import('@/views/PublicFeedbackView.vue'),
  'customer-feedback': () => import('@/views/CustomerFeedbackView.vue'),
  'assets-servers': () => import('@/views/assets/AssetsServersView.vue'),
  'assets-services': () => import('@/views/assets/AssetsServicesView.vue'),
  'assets-miniprograms': () => import('@/views/assets/AssetsMiniProgramsView.vue'),
  'assets-domains': () => import('@/views/assets/AssetsDomainsView.vue'),
  'assets-cloud-accounts': () => import('@/views/assets/AssetsCloudAccountsView.vue'),
  sprints: () => import('@/views/SprintsView.vue'),
  backlog: () => import('@/views/BacklogView.vue'),
  'sprint-manage': () => import('@/views/SprintManageView.vue'),
  requirements: () => import('@/views/RequirementsView.vue'),
  analytics: () => import('@/views/AnalyticsView.vue'),
  'system-projects': () => import('@/views/system/ProjectsManageView.vue'),
  'system-users': () => import('@/views/system/UsersManageView.vue'),
  'system-roles': () => import('@/views/system/RolesManageView.vue'),
  'system-yunxiao': () => import('@/views/system/YunxiaoConfigView.vue'),
  'system-storage': () => import('@/views/system/StorageConfigView.vue'),
  'system-profile': () => import('@/views/system/ProfileView.vue'),
  'system-login-logs': () => import('@/views/system/LoginLogsView.vue'),
  'system-work-item-meta': () => import('@/views/system/WorkItemMetaView.vue'),
  'system-api-tokens': () => import('@/views/system/ApiTokensView.vue'),
  'code-repos': () => import('@/views/CodeReposView.vue'),
  deployments: () => import('@/views/DeploymentsView.vue'),
  'release-app-updates': () => import('@/views/release/AppReleaseView.vue'),
  'help-docs': () => import('@/views/help/HelpDocsView.vue'),
  'help-doc-editor': () => import('@/views/help/HelpDocEditorView.vue'),
  'help-releases': () => import('@/views/help/HelpReleasesView.vue'),
  'help-sites': () => import('@/views/help/HelpSitesView.vue'),
  'help-preview': () => import('@/views/help/HelpDocPreviewView.vue'),
  'public-help': () => import('@/views/help/PublicHelpCenterView.vue'),
  'demo-portal': () => import('@/views/demo/DemoPortalManageView.vue'),
  'public-demo-portal': () => import('@/views/demo/PublicDemoPortalView.vue')
} as const

type RouteLoaderKey = keyof typeof routeLoaders

const prefetchedRoutes = new Set<string>()

/** 鼠标悬停菜单时提前拉取异步路由 chunk，降低点击切换延迟 */
export function prefetchRoute(name: string) {
  if (prefetchedRoutes.has(name) || !(name in routeLoaders)) return
  prefetchedRoutes.add(name)
  void routeLoaders[name as RouteLoaderKey]().catch(() => {
    prefetchedRoutes.delete(name)
  })
}

/** 正在切换中的目标路由名，用于侧边栏即时高亮与顶部轻量进度条 */
export const navigatingTo = ref<string | null>(null)

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: routeLoaders.login,
      meta: { public: true, title: '登录' }
    },
    {
      path: '/share/feedback/:token',
      name: 'public-feedback',
      component: routeLoaders['public-feedback'],
      meta: { public: true, title: '需求反馈与版本进度' }
    },
    {
      path: '/r/:token',
      name: 'public-help-root',
      component: routeLoaders['public-help'],
      meta: { public: true, title: '帮助中心' }
    },
    {
      path: '/r/:token/docs/:slug',
      name: 'public-help-doc',
      component: routeLoaders['public-help'],
      meta: { public: true, title: '帮助文档' }
    },
    {
      path: '/r/:token/changelog',
      name: 'public-help-changelog',
      component: routeLoaders['public-help'],
      meta: { public: true, title: '更新日志' }
    },
    {
      path: '/r/:token/export-jobs',
      name: 'public-help-exports',
      component: routeLoaders['public-help'],
      meta: { public: true, title: '文档导出任务' }
    },
    {
      path: '/demo',
      name: 'public-demo-portal',
      component: routeLoaders['public-demo-portal'],
      meta: { public: true, title: '产品演示门户' }
    },
    {
      path: '/help-preview',
      name: 'help-preview',
      component: routeLoaders['help-preview'],
      meta: { title: '客户视角预览', permission: 'help:doc:view' }
    },
    {
      path: '/',
      component: routeLoaders.layout,
      redirect: () => {
        const auth = useAuthStore()
        return auth.getLandingPath()
      },
      children: [
        {
          path: 'workbench',
          name: 'workbench',
          component: routeLoaders.workbench,
          meta: { title: '工作台' }
        },
        {
          path: 'customer-feedback',
          name: 'customer-feedback',
          component: routeLoaders['customer-feedback'],
          meta: { title: '客户反馈', permission: 'feedback:view' }
        },
        {
          path: 'assets/servers',
          name: 'assets-servers',
          component: routeLoaders['assets-servers'],
          meta: { title: '服务器与面板', permission: 'asset:server:view' }
        },
        {
          path: 'assets/services',
          name: 'assets-services',
          component: routeLoaders['assets-services'],
          meta: { title: '服务与端口', permission: 'asset:service:view' }
        },
        {
          path: 'assets/miniprograms',
          name: 'assets-miniprograms',
          component: routeLoaders['assets-miniprograms'],
          meta: { title: '微信小程序', permission: 'asset:miniprogram:view' }
        },
        {
          path: 'assets/domains',
          name: 'assets-domains',
          component: routeLoaders['assets-domains'],
          meta: { title: '域名与解析', permission: 'asset:domain:view' }
        },
        {
          path: 'assets/cloud-accounts',
          name: 'assets-cloud-accounts',
          component: routeLoaders['assets-cloud-accounts'],
          meta: { title: '云账号', permission: 'asset:cloud_account:view' }
        },
        {
          path: 'help/docs',
          name: 'help-docs',
          component: routeLoaders['help-docs'],
          meta: { title: '文档中心', permission: 'help:doc:view' }
        },
        {
          path: 'help/docs/new',
          name: 'help-doc-create',
          component: routeLoaders['help-doc-editor'],
          meta: { title: '新建文档', permission: 'help:doc:manage' }
        },
        {
          path: 'help/docs/:id/edit',
          name: 'help-doc-edit',
          component: routeLoaders['help-doc-editor'],
          meta: { title: '编辑文档', permission: 'help:doc:view' }
        },
        {
          path: 'help/releases',
          name: 'help-releases',
          component: routeLoaders['help-releases'],
          meta: { title: '发布日志', permission: 'help:release:view' }
        },
        {
          path: 'help/sites',
          name: 'help-sites',
          component: routeLoaders['help-sites'],
          meta: { title: '客户站点', permission: 'help:site:view' }
        },
        {
          path: 'demo-portal',
          name: 'demo-portal',
          component: routeLoaders['demo-portal'],
          meta: { title: '演示门户配置', permission: 'demo:portal:view' }
        },
        {
          path: 'sprints',
          name: 'sprints',
          component: routeLoaders.sprints,
          meta: { title: '双周迭代', permission: 'project:sprints:view' }
        },
        {
          path: 'backlog',
          name: 'backlog',
          component: routeLoaders.backlog,
          meta: { title: '产品待办', permission: 'project:backlog:view' }
        },
        {
          path: 'sprint-manage',
          name: 'sprint-manage',
          component: routeLoaders['sprint-manage'],
          meta: { title: '迭代管理', permission: 'project:sprint_manage:view' }
        },
        {
          path: 'requirements',
          name: 'requirements',
          component: routeLoaders.requirements,
          meta: { title: '需求列表', permission: 'project:requirements:view' }
        },
        {
          path: 'analytics',
          name: 'analytics',
          component: routeLoaders.analytics,
          meta: { title: '迭代统计', permission: 'project:analytics:view' }
        },
        {
          path: 'settings',
          name: 'settings',
          redirect: (to) => {
            const tab = String(to.query.tab || '')
            const tabMap: Record<string, string> = {
              projects: '/system/projects',
              users: '/system/users',
              roles: '/system/roles',
              yunxiao: '/system/yunxiao',
              obs: '/system/storage',
              profile: '/system/profile'
            }
            const auth = useAuthStore()
            const fallback = auth.can('system:project:manage')
              ? '/system/projects'
              : auth.can('system:user:view')
                ? '/system/users'
                : auth.can('system:role:manage')
                  ? '/system/roles'
                  : '/system/profile'
            const target = (tab && tabMap[tab]) || fallback
            const { tab: _ignored, ...restQuery } = to.query
            return { path: target, query: restQuery }
          }
        },
        {
          path: 'system/projects',
          name: 'system-projects',
          component: routeLoaders['system-projects'],
          meta: { title: '项目与客户线', permission: 'system:project:manage' }
        },
        {
          path: 'system/users',
          name: 'system-users',
          component: routeLoaders['system-users'],
          meta: { title: '团队成员', permission: 'system:user:view' }
        },
        {
          path: 'system/roles',
          name: 'system-roles',
          component: routeLoaders['system-roles'],
          meta: { title: '角色与权限', permission: 'system:role:manage' }
        },
        {
          path: 'system/yunxiao',
          name: 'system-yunxiao',
          component: routeLoaders['system-yunxiao'],
          meta: { title: '云效企业配置', permission: 'system:yunxiao:manage' }
        },
        {
          path: 'system/storage',
          name: 'system-storage',
          component: routeLoaders['system-storage'],
          meta: { title: '对象存储 (OBS)', permission: 'system:storage:manage' }
        },
        {
          path: 'system/profile',
          name: 'system-profile',
          component: routeLoaders['system-profile'],
          meta: { title: '个人设置' }
        },
        {
          path: 'system/login-logs',
          name: 'system-login-logs',
          component: routeLoaders['system-login-logs'],
          meta: { title: '登录日志', permission: 'system:log:view' }
        },
        {
          path: 'system/work-item-meta',
          name: 'system-work-item-meta',
          component: routeLoaders['system-work-item-meta'],
          meta: { title: '工作项类型与状态', permission: 'system:project:manage' }
        },
        {
          path: 'system/api-tokens',
          name: 'system-api-tokens',
          component: routeLoaders['system-api-tokens'],
          meta: { title: 'API 令牌' }
        },
        {
          path: 'code-repos',
          name: 'code-repos',
          component: routeLoaders['code-repos'],
          meta: { title: '代码管理', permission: 'devops:repo:view' }
        },
        {
          path: 'deployments',
          name: 'deployments',
          component: routeLoaders.deployments,
          meta: { title: '服务部署', permission: 'devops:deploy:view' }
        },
        {
          path: 'release/app-updates',
          name: 'release-app-updates',
          component: routeLoaders['release-app-updates'],
          meta: { title: '应用热更新', permission: 'release:app:view' }
        }
      ]
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: () => {
        const auth = useAuthStore()
        return auth.isAuthenticated ? auth.getLandingPath() : '/login'
      }
    }
  ]
})

router.beforeEach(async (to, from) => {
  const auth = useAuthStore()
  if (!to.meta.public && !auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  if (to.name === 'login' && auth.isAuthenticated) {
    try {
      await auth.ensureAuthLoaded()
    } catch {
      return
    }
    return auth.getLandingPath()
  }

  if (!to.meta.public && auth.isAuthenticated) {
    if (!auth.meLoaded || auth.user?.permissions === undefined) {
      try {
        await auth.ensureAuthLoaded()
      } catch {
        return
      }
    }

    if (to.meta.permission && !auth.can(to.meta.permission)) {
      const targetName = String(to.meta.title || getPermissionLabel(to.meta.permission))
      ElMessage.warning(`当前账号无权访问「${targetName}」`)
      const fallback = auth.getLandingPath()
      if (fallback !== to.path) {
        return { path: fallback }
      }
      return { name: 'system-profile' }
    }
  }

  if (to.path !== from.path) {
    abortRouteRequests()
    navigatingTo.value = typeof to.name === 'string' ? to.name : null
  }
})

const APP_TITLE = '研发项目管理工作台'

router.afterEach((to) => {
  navigatingTo.value = null
  const pageTitle = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = pageTitle ? `${pageTitle} · ${APP_TITLE}` : APP_TITLE
})

router.onError((error, to) => {
  navigatingTo.value = null
  const msg = error instanceof Error ? error.message : String(error || '')
  const isChunkError =
    /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk|error loading dynamically imported module/i.test(
      msg
    )

  if (isChunkError && to?.fullPath) {
    const reloadKey = `pm_chunk_reload:${to.fullPath}`
    if (!sessionStorage.getItem(reloadKey)) {
      sessionStorage.setItem(reloadKey, '1')
      ElMessage.info('系统已发布新版本，正在刷新页面...')
      window.location.assign(to.fullPath)
      return
    }
    sessionStorage.removeItem(reloadKey)
    ElMessage.error('页面资源加载失败，请手动刷新浏览器后重试')
    return
  }

  ElMessage.error('页面切换失败，请重试')
})

export default router
