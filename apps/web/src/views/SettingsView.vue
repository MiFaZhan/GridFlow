<script setup lang="ts">
import { onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

onMounted(() => {
  const tab = String(route.query.tab || '')
  const tabMap: Record<string, string> = {
    projects: '/system/projects',
    users: '/system/users',
    yunxiao: '/system/yunxiao',
    obs: '/system/storage',
    profile: '/system/profile'
  }
  const target =
    (tab && tabMap[tab]) ||
    (auth.can('system:project:manage')
      ? '/system/projects'
      : auth.can('system:user:view')
        ? '/system/users'
        : auth.can('system:role:manage')
          ? '/system/roles'
          : '/system/profile')
  void router.replace(target)
})
</script>

<template>
  <div class="p-6 text-xs text-slate-400">正在跳转至对应系统管理页面...</div>
</template>
