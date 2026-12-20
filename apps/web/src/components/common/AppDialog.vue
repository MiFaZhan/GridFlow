<script setup lang="ts">
import { computed, useSlots } from 'vue'

export type AppDialogSize = 'xs' | 'sm'
export type AppDialogMode = 'form' | 'confirm' | 'info'

const DIALOG_SIZE_MAP: Record<AppDialogSize, string> = {
  xs: 'min(440px, 94vw)',
  sm: 'min(580px, 94vw)'
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title?: string
    subtitle?: string
    size?: AppDialogSize
    mode?: AppDialogMode
    closeOnClickModal?: boolean
    closeOnPressEscape?: boolean
    showClose?: boolean
    destroyOnClose?: boolean
    appendToBody?: boolean
    lockScroll?: boolean
    beforeClose?: (done: (cancel?: boolean) => void) => void
    dialogClass?: string
    zIndex?: number
  }>(),
  {
    size: 'xs',
    mode: 'form',
    closeOnClickModal: undefined,
    closeOnPressEscape: true,
    showClose: true,
    destroyOnClose: true,
    appendToBody: true,
    lockScroll: false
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

const resolvedWidth = computed(() => DIALOG_SIZE_MAP[props.size])

const resolvedCloseOnClickModal = computed(() => {
  if (props.closeOnClickModal !== undefined) return props.closeOnClickModal
  return props.mode === 'info'
})

const mergedDialogClass = computed(() => {
  const classes = ['pm-app-dialog']
  if (props.dialogClass) classes.push(props.dialogClass)
  return classes.join(' ')
})
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :width="resolvedWidth"
    align-center
    :close-on-click-modal="resolvedCloseOnClickModal"
    :close-on-press-escape="closeOnPressEscape"
    :show-close="showClose"
    :destroy-on-close="destroyOnClose"
    :append-to-body="appendToBody"
    :lock-scroll="lockScroll"
    :before-close="beforeClose"
    :z-index="zIndex"
    :class="mergedDialogClass"
    modal-class="pm-overlay-backdrop"
    @update:model-value="emit('update:modelValue', $event)"
    @open="emit('open')"
    @opened="emit('opened')"
    @close="emit('close')"
    @closed="emit('closed')"
  >
    <template #header="headerSlotProps">
      <slot v-if="slots.header" name="header" v-bind="headerSlotProps" />
      <div v-else class="pm-dialog-header">
        <div class="pm-dialog-header-main">
          <h3 :id="headerSlotProps.titleId" class="pm-dialog-title">
            {{ title }}
          </h3>
          <p v-if="subtitle" class="pm-dialog-subtitle">{{ subtitle }}</p>
        </div>
        <div v-if="slots['header-extra']" class="pm-dialog-header-extra">
          <slot name="header-extra" />
        </div>
      </div>
    </template>

    <slot />

    <template v-if="slots.footer" #footer>
      <slot name="footer" />
    </template>
  </el-dialog>
</template>
