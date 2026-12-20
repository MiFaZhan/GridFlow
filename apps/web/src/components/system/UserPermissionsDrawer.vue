<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search } from '@element-plus/icons-vue'
import {
  ALL_PERMISSION_CODES,
  PERMISSION_CATALOG,
  type PermissionCode,
  type UserEffectivePermissionsDTO
} from '@proj-manager/shared'
import { userApi } from '@/api'
import AppDrawer from '@/components/common/AppDrawer.vue'

const props = defineProps<{
  modelValue: boolean
  userId: number | null
  userName?: string
  username?: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
}>()

const loading = ref(false)
const detail = ref<UserEffectivePermissionsDTO | null>(null)
const keyword = ref('')
const onlyGranted = ref(true)

const grantedSet = computed(() => new Set<PermissionCode>(detail.value?.permissions ?? []))

const filteredCatalog = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return PERMISSION_CATALOG.map((domain) => {
    const modules = domain.modules
      .map((mod) => {
        const items = mod.items.filter((item) => {
          const granted = grantedSet.value.has(item.code)
          if (onlyGranted.value && !granted) return false
          if (kw) {
            const hay = `${domain.label} ${mod.label} ${item.label} ${item.description} ${item.code}`.toLowerCase()
            if (!hay.includes(kw)) return false
          }
          return true
        })
        return { ...mod, items }
      })
      .filter((mod) => mod.items.length > 0)
    return { ...domain, modules }
  }).filter((d) => d.modules.length > 0)
})

async function loadDetail() {
  if (!props.userId) return
  loading.value = true
  try {
    detail.value = await userApi.getPermissions(props.userId)
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.modelValue, props.userId] as const,
  ([open, uid]) => {
    if (open && uid) {
      keyword.value = ''
      void loadDetail()
    }
  }
)
</script>

<template>
  <AppDrawer
    :model-value="modelValue"
    size="md"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="drawer-head">
        <div>
          <div class="drawer-title">
            生效权限明细 · {{ userName || '成员' }}
            <span v-if="username" class="drawer-sub font-mono-code">{{ username }}</span>
          </div>
          <div class="drawer-desc">
            多角色权限按并集生效；共拥有
            <strong>{{ detail?.permissions.length ?? 0 }}</strong> / {{ ALL_PERMISSION_CODES.length }} 项权限
          </div>
        </div>
      </div>
    </template>

    <div v-loading="loading" class="perm-drawer-body">
      <div v-if="detail" class="role-summary-card">
        <div class="summary-label">当前绑定角色</div>
        <div class="summary-roles">
          <span
            v-for="r in detail.roles"
            :key="r.id"
            class="role-tag"
            :style="{
              color: r.color,
              backgroundColor: `${r.color}14`,
              borderColor: `${r.color}40`
            }"
          >
            <span class="role-dot" :style="{ background: r.color }" />
            {{ r.name }}
            <span v-if="r.isSuperAdmin" class="super-mark">全量</span>
          </span>
          <span v-if="detail.roles.length === 0" class="text-xs text-slate-400">
            暂未分配任何角色（仅可访问个人设置）
          </span>
        </div>
      </div>

      <div class="filter-bar">
        <el-input
          v-model="keyword"
          size="small"
          clearable
          placeholder="搜索权限名称或说明..."
          :prefix-icon="Search"
          class="flex-1"
        />
        <el-switch
          v-model="onlyGranted"
          size="small"
          active-text="仅看已生效"
          inactive-text="全部"
        />
      </div>

      <div v-if="filteredCatalog.length === 0 && !loading" class="empty-tip">
        {{ onlyGranted ? '该成员当前无匹配的已生效权限' : '未找到匹配的权限项' }}
      </div>

      <div v-else class="domain-list">
        <div v-for="domain in filteredCatalog" :key="domain.key" class="domain-block">
          <div class="domain-title">{{ domain.label }}</div>
          <div v-for="mod in domain.modules" :key="mod.key" class="mod-block">
            <div class="mod-title">{{ mod.label }}</div>
            <div class="item-list">
              <div
                v-for="item in mod.items"
                :key="item.code"
                class="perm-row"
                :class="{ 'is-missing': !grantedSet.has(item.code) }"
              >
                <div class="perm-row-main">
                  <div class="perm-row-name">
                    <span class="status-dot" :class="grantedSet.has(item.code) ? 'is-on' : 'is-off'" />
                    <span>{{ item.label }}</span>
                    <span v-if="item.risk === 'high'" class="risk-pill is-high">高敏</span>
                    <span v-else-if="item.risk === 'medium'" class="risk-pill is-medium">中敏</span>
                  </div>
                  <div class="perm-row-desc">{{ item.description }}</div>
                </div>
                <div class="perm-sources">
                  <template v-if="detail?.sources[item.code]?.length">
                    <span
                      v-for="src in detail.sources[item.code]"
                      :key="src.id"
                      class="source-chip"
                      :style="{
                        color: src.color,
                        backgroundColor: `${src.color}14`,
                        borderColor: `${src.color}38`
                      }"
                    >
                      {{ src.name }}
                    </span>
                  </template>
                  <span v-else class="missing-chip">未授予</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </AppDrawer>
</template>

<style scoped>
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.drawer-title {
  font-size: 15px;
  font-weight: 600;
  color: #0f172a;
  display: flex;
  align-items: center;
  gap: 8px;
}
.drawer-sub {
  font-size: 12px;
  font-weight: 400;
  color: #64748b;
}
.drawer-desc {
  margin-top: 3px;
  font-size: 12px;
  color: #64748b;
}
.perm-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.role-summary-card {
  padding: 10px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
}
.summary-label {
  font-size: 11px;
  font-weight: 600;
  color: #64748b;
  margin-bottom: 8px;
}
.summary-roles {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.role-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 500;
}
.role-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
}
.super-mark {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(220, 38, 38, 0.14);
}
.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
}
.empty-tip {
  padding: 36px 16px;
  text-align: center;
  font-size: 12.5px;
  color: #94a3b8;
}
.domain-list {
  display: block;
}
.domain-block {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #fff;
  margin-bottom: 14px;
}
.domain-block:last-child {
  margin-bottom: 0;
}
.domain-title {
  padding: 8px 12px;
  font-size: 12.5px;
  font-weight: 600;
  color: #1e293b;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  border-radius: 8px 8px 0 0;
}
.mod-block {
  padding: 8px 12px;
  border-bottom: 1px solid #f1f5f9;
}
.mod-block:last-child {
  border-bottom: none;
}
.mod-title {
  font-size: 11px;
  font-weight: 600;
  color: #64748b;
  margin-bottom: 6px;
}
.item-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.perm-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 6px;
  background: #fafcff;
  border: 1px solid #eef2f7;
}
.perm-row.is-missing {
  background: #f8fafc;
  opacity: 0.65;
}
.perm-row-main {
  min-width: 0;
  flex: 1;
}
.perm-row-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 500;
  color: #0f172a;
}
.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.status-dot.is-on {
  background: #16a34a;
}
.status-dot.is-off {
  background: #cbd5e1;
}
.perm-row-desc {
  margin-top: 2px;
  padding-left: 12px;
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.45;
}
.risk-pill {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: 4px;
  font-weight: 600;
}
.risk-pill.is-high {
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
.risk-pill.is-medium {
  color: #b45309;
  background: #fffbeb;
  border: 1px solid #fde68a;
}
.perm-sources {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  flex-shrink: 0;
  max-width: 170px;
}
.source-chip {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  white-space: nowrap;
}
.missing-chip {
  font-size: 11px;
  color: #94a3b8;
}
</style>
