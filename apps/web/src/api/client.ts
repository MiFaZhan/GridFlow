import axios from 'axios'
import { ElMessage } from 'element-plus'

declare module 'axios' {
  export interface AxiosRequestConfig {
    /** 静默错误：抑制全局拦截器自动弹出的 Error Toast（用于后台轮询或已有内联错误态的弹窗） */
    silentError?: boolean
  }
}

export const apiClient = axios.create({
  baseURL: '/api',
  timeout: 30000
})

/**
 * 路由级请求取消控制器：切换菜单时自动中止上一页面的在途 GET 请求，
 * 避免慢接口（如云效 OpenAPI / 大列表）占满浏览器同源 HTTP/1.1 并发连接，阻塞新路由 chunk 加载。
 */
let routeAbortController = new AbortController()

const GLOBAL_GET_PATHS = new Set([
  '/auth/me',
  '/projects',
  '/projects/modules',
  '/users',
  '/sprints',
  '/assets/summary',
  '/feedback/summary'
])

export function abortRouteRequests() {
  routeAbortController.abort()
  routeAbortController = new AbortController()
}

export function isRequestCanceled(error: unknown): boolean {
  return axios.isCancel(error) || (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ERR_CANCELED')
}

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('pm_token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }

  const method = (config.method || 'get').toLowerCase()
  const pathname = (config.url || '').split('?')[0]
  if (method === 'get' && !config.signal && !GLOBAL_GET_PATHS.has(pathname)) {
    config.signal = routeAbortController.signal
  }

  return config
})

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (isRequestCanceled(error)) {
      return Promise.reject(error)
    }

    const status = error.response?.status
    const payload = error.response?.data as { message?: string; code?: string; requestId?: string } | undefined
    const message = payload?.message || error.message || '请求失败，请稍后重试'
    const requestId = payload?.requestId

    if (status && status >= 500 && requestId) {
      console.error('[API Error]', {
        status,
        code: payload?.code,
        requestId,
        url: error.config?.url
      })
    }

    if (
      status === 401 &&
      !window.location.pathname.startsWith('/login') &&
      !window.location.pathname.startsWith('/share/') &&
      !window.location.pathname.startsWith('/r/') &&
      window.location.pathname !== '/demo' &&
      !window.location.pathname.startsWith('/demo/')
    ) {
      localStorage.removeItem('pm_token')
      localStorage.removeItem('pm_user')
      ElMessage.warning(message)
      window.location.href = '/login'
    } else if (status !== 401 && !error.config?.silentError) {
      const displayMsg =
        status && status >= 500 && requestId ? `${message}（追踪号：${requestId}）` : message
      ElMessage.error(displayMsg)
    }

    return Promise.reject(error)
  }
)
