<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { copyText } from '@/utils/clipboard'
import { renderHelpMarkdown } from '@/utils/help'

const props = defineProps<{
  content: string
  docTitle?: string
  shareToken?: string
  docIndex?: ReadonlyArray<{ slug: string; title: string }>
  emptyHint?: string
  annotateSourceLines?: boolean
  compactMedia?: boolean
}>()

const emit = defineEmits<{
  (e: 'navigate-doc', slug: string, hash?: string): void
  (e: 'dblclick-source-line', line: number): void
}>()

const lightboxSrc = ref<string | null>(null)
const lightboxAlt = ref('')

const renderedHtml = computed(() =>
  renderHelpMarkdown(props.content, {
    docTitle: props.docTitle,
    shareToken: props.shareToken,
    docIndex: props.docIndex,
    annotateSourceLines: props.annotateSourceLines
  })
)

function handleDblClick(event: MouseEvent) {
  if (!props.annotateSourceLines) return
  const target = event.target as HTMLElement | null
  if (!target || target.closest('img, video, button, a')) return
  const block = target.closest<HTMLElement>('[data-source-line]')
  if (!block) return
  const line = Number(block.dataset.sourceLine)
  if (Number.isInteger(line) && line >= 0) {
    emit('dblclick-source-line', line)
  }
}

async function handleClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (!target) return

  // 1) 代码块复制按钮
  const copyBtn = target.closest<HTMLButtonElement>('[data-copy-code]')
  if (copyBtn) {
    const codeEl = copyBtn.closest('.help-code-block')?.querySelector('pre code')
    if (codeEl?.textContent) {
      await copyText(codeEl.textContent)
      const prev = copyBtn.textContent
      copyBtn.textContent = '已复制'
      copyBtn.classList.add('is-copied')
      window.setTimeout(() => {
        copyBtn.textContent = prev || '复制代码'
        copyBtn.classList.remove('is-copied')
      }, 1600)
    } else {
      ElMessage.info('代码块为空')
    }
    return
  }

  // 2) 图片灯箱放大
  const img = target.closest<HTMLImageElement>('img[data-help-lightbox]')
  if (img && img.src) {
    lightboxSrc.value = img.src
    lightboxAlt.value = img.alt || ''
    return
  }

  // 3) 站内文档链接 SPA 无刷新跳转
  const link = target.closest<HTMLAnchorElement>('a[data-internal-doc-slug]')
  if (link) {
    const slug = link.dataset.internalDocSlug
    if (slug) {
      event.preventDefault()
      emit('navigate-doc', slug, link.dataset.internalDocHash)
    }
  }
}
</script>

<template>
  <div
    class="help-md-root"
    :class="{ 'is-compact-media': compactMedia }"
    @click="handleClick"
    @dblclick="handleDblClick"
  >
    <div v-if="renderedHtml" class="help-md-prose" v-html="renderedHtml" />
    <div v-else class="help-md-empty">{{ emptyHint || '暂无正文内容' }}</div>

    <teleport to="body">
      <div
        v-if="lightboxSrc"
        class="help-lightbox-overlay"
        role="dialog"
        aria-modal="true"
        @click="lightboxSrc = null"
      >
        <div class="help-lightbox-stage" @click.stop>
          <img :src="lightboxSrc" :alt="lightboxAlt" class="help-lightbox-img" />
          <div v-if="lightboxAlt" class="help-lightbox-caption">{{ lightboxAlt }}</div>
          <button type="button" class="help-lightbox-close" aria-label="关闭大图" @click="lightboxSrc = null">
            ×
          </button>
        </div>
      </div>
    </teleport>
  </div>
</template>

<style scoped>
.help-md-root {
  width: 100%;
  min-width: 0;
}

.help-md-empty {
  color: var(--text-muted);
  font-size: 13.5px;
  padding: 24px 0;
}

.help-md-prose {
  color: var(--text-primary);
  font-size: 14.5px;
  line-height: 1.78;
  word-break: break-word;
}

.help-md-prose :deep(h1) {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: -0.02em;
  margin: 24px 0 12px;
  color: var(--text-primary);
}

.help-md-prose :deep(h2) {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.4;
  letter-spacing: -0.015em;
  margin: 28px 0 12px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--border-subtle);
  scroll-margin-top: 72px;
  color: var(--text-primary);
}

.help-md-prose :deep(h2:first-child),
.help-md-prose :deep(.help-md-demoted-h1:first-child) {
  margin-top: 4px;
}

.help-md-prose :deep(h3) {
  font-size: 15.5px;
  font-weight: 650;
  line-height: 1.45;
  margin: 20px 0 9px;
  scroll-margin-top: 72px;
  color: var(--text-primary);
}

.help-md-prose :deep(h4) {
  font-size: 14.5px;
  font-weight: 650;
  margin: 18px 0 8px;
  color: var(--text-primary);
}

.help-md-prose :deep(p) {
  margin: 0 0 14px;
}

.help-md-prose :deep(ul),
.help-md-prose :deep(ol) {
  margin: 0 0 14px;
  padding-left: 22px;
}

.help-md-prose :deep(li) {
  margin-bottom: 6px;
}

.help-md-prose :deep(li > p) {
  margin-bottom: 6px;
}

.help-md-prose :deep(a) {
  color: var(--brand-primary);
  text-decoration: none;
  font-weight: 500;
  border-bottom: 1px solid transparent;
  transition: border-color 120ms ease;
}

.help-md-prose :deep(a:hover) {
  border-bottom-color: var(--brand-primary);
}

.help-md-prose :deep(blockquote) {
  margin: 16px 0;
  padding: 11px 15px;
  border-left: 3px solid var(--brand-primary);
  background: var(--surface-canvas);
  border-radius: 0 8px 8px 0;
  color: var(--text-secondary);
}

.help-md-prose :deep(blockquote > p:last-child) {
  margin-bottom: 0;
}

.help-md-prose :deep(hr) {
  border: none;
  border-top: 1px solid var(--border-subtle);
  margin: 24px 0;
}

.help-md-prose :deep(:not(pre) > code) {
  font-family: var(--font-mono);
  font-size: 12.5px;
  padding: 1.5px 6px;
  border-radius: 5px;
  background: var(--surface-canvas);
  color: var(--brand-primary);
  border: 1px solid var(--border-subtle);
}

.help-md-prose :deep(.help-code-block) {
  margin: 16px 0;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: #0f172a;
}

.help-md-prose :deep(.help-code-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 12px;
  background: #1e293b;
  border-bottom: 1px solid #334155;
}

.help-md-prose :deep(.help-code-lang) {
  font-family: var(--font-mono);
  font-size: 11px;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.help-md-prose :deep(.help-code-copy) {
  border: 1px solid #475569;
  background: transparent;
  color: #cbd5e1;
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 5px;
  cursor: pointer;
  transition: all 120ms ease;
}

.help-md-prose :deep(.help-code-copy:hover) {
  background: #334155;
  color: #ffffff;
}

.help-md-prose :deep(.help-code-copy.is-copied) {
  border-color: #22c55e;
  color: #86efac;
}

.help-md-prose :deep(.help-code-block pre) {
  margin: 0;
  padding: 14px 16px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.65;
  color: #e2e8f0;
}

.help-md-prose :deep(.help-md-table-wrap) {
  width: 100%;
  overflow-x: auto;
  margin: 16px 0;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
}

.help-md-prose :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  line-height: 1.6;
}

.help-md-prose :deep(th) {
  background: var(--surface-sidebar);
  color: var(--text-primary);
  font-weight: 600;
  text-align: left;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.help-md-prose :deep(td) {
  padding: 9px 12px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  vertical-align: top;
}

.help-md-prose :deep(tr:last-child td) {
  border-bottom: none;
}

.help-md-prose :deep(img) {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 16px 0;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  box-shadow: 0 2px 10px oklch(0.2 0.02 255 / 0.06);
  cursor: zoom-in;
  transition: transform 160ms var(--ease-out-expo), box-shadow 160ms ease;
}

.help-md-prose :deep(img:hover) {
  box-shadow: 0 6px 22px oklch(0.2 0.02 255 / 0.12);
}

.help-md-prose :deep(.help-md-video) {
  margin: 18px 0;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: oklch(0.98 0.004 250);
}

.help-md-prose :deep(.help-md-video video) {
  width: 100%;
  max-height: 460px;
  border-radius: 8px;
  background: #0f172a;
  display: block;
}

.help-md-prose :deep(.help-md-video figcaption) {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--text-muted);
  text-align: center;
}

/* 双栏分屏预览模式：适度约束超长截图与视频高度，减少左右篇幅落差（点击图片仍可灯箱看原图） */
.help-md-root.is-compact-media .help-md-prose :deep(img) {
  max-height: 280px;
  width: auto;
  max-width: 100%;
  object-fit: contain;
  margin: 12px 0;
}

.help-md-root.is-compact-media .help-md-prose :deep(.help-md-video) {
  margin: 12px 0;
  padding: 8px;
}

.help-md-root.is-compact-media .help-md-prose :deep(.help-md-video video) {
  max-height: 240px;
}

/* 光标对应预览块柔光指示（左边缘品牌蓝细线 + 极轻底色） */
.help-md-prose :deep(.help-md-active-line) {
  background: oklch(0.968 0.018 258 / 0.58);
  border-radius: 5px;
  box-shadow:
    -3px 0 0 0 var(--brand-primary),
    -7px 0 0 0 oklch(0.968 0.018 258 / 0.58),
    6px 0 0 0 oklch(0.968 0.018 258 / 0.58);
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

.help-md-prose :deep(tr.help-md-active-line) {
  box-shadow: none;
}

.help-md-prose :deep(tr.help-md-active-line td) {
  background: oklch(0.968 0.018 258 / 0.65);
}

.help-lightbox-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  background: rgba(15, 23, 42, 0.82);
  backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: 28px;
  cursor: zoom-out;
}

.help-lightbox-stage {
  position: relative;
  max-width: min(92vw, 1280px);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  cursor: default;
}

.help-lightbox-img {
  max-width: 100%;
  max-height: calc(90vh - 44px);
  border-radius: 10px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  background: #ffffff;
}

.help-lightbox-caption {
  color: #e2e8f0;
  font-size: 13px;
}

.help-lightbox-close {
  position: absolute;
  top: -14px;
  right: -14px;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(15, 23, 42, 0.9);
  color: #ffffff;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  display: grid;
  place-items: center;
}
</style>
