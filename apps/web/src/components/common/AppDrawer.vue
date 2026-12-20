<script setup lang="ts">
import { computed, useSlots } from 'vue'

export type AppDrawerSize = 'sm' | 'md' | 'lg' | 'xl'
export type AppDrawerMode = 'detail' | 'form'

const DRAWER_SIZE_MAP: Record<AppDrawerSize, string> = {
  sm: 'min(560px, 94vw)',
  md: 'min(760px, 94vw)',
  lg: 'min(980px, 95vw)',
  xl: 'min(1180px, 95vw)'
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title?: string
    subtitle?: string
    size?: AppDrawerSize | (string & {})
    direction?: 'rtl' | 'ltr' | 'ttb' | 'btt'
    mode?: AppDrawerMode
    closeOnClickModal?: boolean
    closeOnPressEscape?: boolean
    showClose?: boolean
    destroyOnClose?: boolean
    appendToBody?: boolean
    lockScroll?: boolean
    beforeClose?: (done: (cancel?: boolean) => void) => void
    noPadding?: boolean
    theme?: 'light' | 'dark'
    drawerClass?: string
    zIndex?: number
  }>(),
  {
    size: 'md',
    direction: 'rtl',
    mode: 'detail',
    closeOnClickModal: true,
    closeOnPressEscape: true,
    showClose: true,
    destroyOnClose: true,
    appendToBody: true,
    lockScroll: false,
    noPadding: false,
    theme: 'light'
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  open: []
  opened: []
  close: []
  closed: []
}>()

const slots = useSlots()

const resolvedSize = computed(() =>
  props.size in DRAWER_SIZE_MAP
    ? DRAWER_SIZE_MAP[props.size as AppDrawerSize]
    : props.size
)

const mergedDrawerClass = computed(() => {
  const classes = ['pm-app-drawer']
  if (props.noPadding) classes.push('pm-app-drawer--no-padding')
  if (props.theme === 'dark') classes.push('pm-app-drawer--dark')
  if (props.drawerClass) classes.push(props.drawerClass)
  return classes.join(' ')
})
</script>

<template>
  <el-drawer
    :model-value="modelValue"
    :size="resolvedSize"
    :direction="direction"
    :close-on-click-modal="closeOnClickModal"
    :close-on-press-escape="closeOnPressEscape"
    :show-close="showClose"
    :destroy-on-close="destroyOnClose"
    :append-to-body="appendToBody"
    :lock-scroll="lockScroll"
    :before-close="beforeClose"
    :z-index="zIndex"
    :class="mergedDrawerClass"
    modal-class="pm-overlay-backdrop"
    @update:model-value="emit('update:modelValue', $event)"
    @open="emit('open')"
    @opened="emit('opened')"
    @close="emit('close')"
    @closed="emit('closed')"
  >
    <template #header="headerSlotProps">
      <slot v-if="slots.header" name="header" v-bind="headerSlotProps" />
      <div v-else class="pm-drawer-header">
        <div class="pm-drawer-header-main">
          <h3 :id="headerSlotProps.titleId" class="pm-drawer-title">
            {{ title }}
          </h3>
          <p v-if="subtitle" class="pm-drawer-subtitle">{{ subtitle }}</p>
        </div>
        <div v-if="slots['header-extra']" class="pm-drawer-header-extra">
          <slot name="header-extra" />
        </div>
      </div>
    </template>

    <slot />

    <template v-if="slots.footer" #footer>
      <slot name="footer" />
    </template>
  </el-drawer>
</template>
