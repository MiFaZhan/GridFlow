import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  isSuperAdminSubject,
  type PermissionCode,
  type RoleSummaryDTO,
  type UserDTO
} from '@proj-manager/shared'
import { authApi } from '@/api'

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string>(localStorage.getItem('pm_token') || '')
  const user = ref<UserDTO | null>(
    (() => {
      try {
        const raw = localStorage.getItem('pm_user')
        return raw ? (JSON.parse(raw) as UserDTO) : null
      } catch {
        return null
      }
    })()
  )
  const meLoaded = ref(false)
  let pendingMePromise: Promise<void> | null = null

  const isAuthenticated = computed(() => Boolean(token.value))
  const isSuperAdmin = computed(() => isSuperAdminSubject(user.value))
  const isAdmin = isSuperAdmin
  const roles = computed<RoleSummaryDTO[]>(() => user.value?.roles ?? [])
  const permissions = computed<PermissionCode[]>(() => user.value?.permissions ?? [])
  const roleNamesLabel = computed(() => {
    if (roles.value.length > 0) return roles.value.map((r) => r.name).join(' · ')
    if (isSuperAdmin.value) return '超级管理员'
    return '未分配角色'
  })

  function can(code: PermissionCode): boolean {
    return hasPermission(user.value, code)
  }

  function canAny(codes: readonly PermissionCode[]): boolean {
    return hasAnyPermission(user.value, codes)
  }

  function canAll(codes: readonly PermissionCode[]): boolean {
    return hasAllPermissions(user.value, codes)
  }

  function getLandingPath(): string {
    return '/workbench'
  }

  async function login(username: string, password: string, captchaToken?: string) {
    const res = await authApi.login({ username, password, captchaToken })
    token.value = res.token
    user.value = res.user
    meLoaded.value = true
    localStorage.setItem('pm_token', res.token)
    localStorage.setItem('pm_user', JSON.stringify(res.user))
  }

  async function fetchMe() {
    if (!token.value) return
    if (pendingMePromise) return pendingMePromise
    pendingMePromise = (async () => {
      try {
        const me = await authApi.me()
        user.value = me
        meLoaded.value = true
        localStorage.setItem('pm_user', JSON.stringify(me))
      } finally {
        pendingMePromise = null
      }
    })()
    return pendingMePromise
  }

  async function ensureAuthLoaded() {
    if (!token.value) return
    if (meLoaded.value && user.value?.permissions !== undefined) return
    await fetchMe()
  }

  function logout() {
    void authApi.logout()
    token.value = ''
    user.value = null
    meLoaded.value = false
    pendingMePromise = null
    localStorage.removeItem('pm_token')
    localStorage.removeItem('pm_user')
  }

  return {
    token,
    user,
    meLoaded,
    isAuthenticated,
    isSuperAdmin,
    isAdmin,
    roles,
    permissions,
    roleNamesLabel,
    can,
    canAny,
    canAll,
    getLandingPath,
    login,
    fetchMe,
    ensureAuthLoaded,
    logout
  }
})
