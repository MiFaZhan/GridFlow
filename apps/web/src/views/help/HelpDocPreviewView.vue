<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import HelpMarkdownRenderer from '@/components/help/HelpMarkdownRenderer.vue'
import gridflowLogo from '@/assets/gridflow-logo.svg'
import {
  HELP_PREVIEW_STORAGE_KEY,
  extractMarkdownHeadings,
  type HelpPreviewPayload
} from '@/utils/help'

const payload = ref<HelpPreviewPayload | null>(null)

onMounted(() => {
  try {
    const raw = localStorage.getItem(HELP_PREVIEW_STORAGE_KEY)
    if (raw) payload.value = JSON.parse(raw) as HelpPreviewPayload
  } catch {
    payload.value = null
  }
})

const headings = computed(() => (payload.value ? extractMarkdownHeadings(payload.value.content) : []))

function scrollToAnchor(anchor: string) {
  const el = document.getElementById(anchor)
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <div class="preview-page">
    <header class="preview-topbar">
      <div class="preview-brand">
        <img :src="gridflowLogo" alt="GridFlow" class="preview-logo" />
        <strong class="preview-product">{{ payload?.productLine || 'GridFlow 帮助中心' }}</strong>
        <span class="preview-sep">/</span>
        <span class="preview-customer-pill">{{ payload?.customerName || '客户视角' }}</span>
      </div>
      <div class="preview-banner">
        客户视角实时预览 · 当前内容来自编辑器草稿（未发布）
      </div>
    </header>

    <div v-if="!payload" class="preview-empty">
      未找到预览内容，请返回帮助中心编辑器点击「客户视角预览」。
    </div>

    <div v-else class="preview-layout">
      <main class="preview-article">
        <div v-if="payload.categoryPath.length > 0" class="preview-crumb">
          {{ payload.categoryPath.join(' / ') }}
        </div>
        <h1 class="preview-h1">{{ payload.title }}</h1>
        <p v-if="payload.summary" class="preview-summary">{{ payload.summary }}</p>
        <HelpMarkdownRenderer
          :content="payload.content"
          :doc-title="payload.title"
          :share-token="payload.shareToken"
        />
      </main>

      <aside v-if="headings.length > 0" class="preview-toc">
        <div class="preview-toc-title">本页目录</div>
        <nav class="preview-toc-nav">
          <a
            v-for="h in headings"
            :key="h.anchor"
            :href="`#${h.anchor}`"
            class="preview-toc-link"
            :class="{ 'is-h3': h.level === 3 }"
            @click.prevent="scrollToAnchor(h.anchor)"
          >
            {{ h.title }}
          </a>
        </nav>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.preview-page {
  min-height: 100vh;
  background: #ffffff;
  color: var(--text-primary);
}

.preview-topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  height: 52px;
  padding: 0 24px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.preview-brand {
  display: flex;
  align-items: center;
  gap: 8px;
}

.preview-logo {
  width: 24px;
  height: 24px;
  object-fit: contain;
}

.preview-product {
  font-size: 14.5px;
  font-weight: 700;
}

.preview-sep {
  color: var(--border-strong);
}

.preview-customer-pill {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.preview-banner {
  font-size: 12.5px;
  font-weight: 600;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--status-warning-fg);
  border: 1px solid var(--status-warning-border);
}

.preview-empty {
  padding: 80px 24px;
  text-align: center;
  color: var(--text-muted);
}

.preview-layout {
  max-width: 1120px;
  margin: 0 auto;
  padding: 36px 24px 80px;
  display: grid;
  grid-template-columns: minmax(0, 780px) 220px;
  justify-content: center;
  gap: 48px;
}

.preview-crumb {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 8px;
}

.preview-h1 {
  margin: 0 0 12px;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.28;
}

.preview-summary {
  margin: 0 0 20px;
  padding: 10px 14px;
  border-radius: 0 8px 8px 0;
  background: var(--surface-canvas);
  border-left: 3px solid var(--brand-primary);
  font-size: 14px;
  color: var(--text-secondary);
  line-height: 1.65;
}

.preview-toc {
  position: sticky;
  top: 84px;
  align-self: start;
}

.preview-toc-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 10px;
}

.preview-toc-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-left: 1px solid var(--border-subtle);
  padding-left: 12px;
}

.preview-toc-link {
  font-size: 12.5px;
  color: var(--text-secondary);
  text-decoration: none;
  line-height: 1.45;
}

.pub-toc-link:hover,
.preview-toc-link:hover {
  color: var(--brand-primary);
}

.preview-toc-link.is-h3 {
  padding-left: 10px;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
