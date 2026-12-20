<template>
  <svg :width="size" :height="size" viewBox="0 0 120 120" fill="none" :aria-label="label">
    <rect width="120" height="120" fill="#FFFFFF" />
    <rect x="8" y="8" width="32" height="32" rx="2" stroke="#0B1220" stroke-width="6" />
    <rect x="18" y="18" width="12" height="12" fill="#1C499E" />
    <rect x="80" y="8" width="32" height="32" rx="2" stroke="#0B1220" stroke-width="6" />
    <rect x="90" y="18" width="12" height="12" fill="#1C499E" />
    <rect x="8" y="80" width="32" height="32" rx="2" stroke="#0B1220" stroke-width="6" />
    <rect x="18" y="90" width="12" height="12" fill="#1C499E" />
    <rect x="52" y="10" width="12" height="10" fill="#0B1220" />
    <rect x="52" y="28" width="16" height="10" fill="#0B1220" />
    <rect x="10" y="52" width="16" height="10" fill="#0B1220" />
    <rect x="34" y="52" width="10" height="16" fill="#0B1220" />
    <rect x="78" y="52" width="16" height="12" fill="#0B1220" />
    <rect x="98" y="52" width="14" height="14" fill="#0B1220" />
    <rect x="52" y="78" width="14" height="12" fill="#0B1220" />
    <rect x="78" y="78" width="14" height="14" fill="#0B1220" />
    <rect x="98" y="98" width="14" height="14" fill="#1C499E" />
    <rect x="52" y="98" width="18" height="12" fill="#0B1220" />
    <rect x="44" y="44" width="32" height="32" rx="4" fill="#FFFFFF" stroke="#1C499E" stroke-width="2" />
    <text x="60" y="64" text-anchor="middle" font-size="11" font-weight="700" fill="#1C499E">
      {{ tag }}
    </text>
  </svg>
</template>

<script setup lang="ts">
defineProps<{
  size: number
  tag: string
  label?: string
}>()
</script>
