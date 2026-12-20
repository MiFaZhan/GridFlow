<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Document, Search, Tickets } from '@element-plus/icons-vue'
import {
  getHelpReleaseTypeMeta,
  type PublicHelpSearchDocHitDTO,
  type PublicHelpSearchReleaseHitDTO
} from '@proj-manager/shared'
import { publicHelpApi } from '@/api/help'

const props = defineProps<{
  modelValue: boolean
  shareToken: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  (e: 'select-doc', slug: string, anchor?: string): void
  (e: 'select-release', releaseId: number): void
}>()

const inputRef = ref<HTMLInputElement | null>(null)
const query = ref('')
const loading = ref(false)
const docHits = ref<PublicHelpSearchDocHitDTO[]>([])
const releaseHits = ref<PublicHelpSearchReleaseHitDTO[]>([])
const activeIndex = ref(0)

let debounceTimer: number | null = null
let seq = 0

type FlatEntry =
  | { kind: 'doc'; item: PublicHelpSearchDocHitDTO }
  | { kind: 'release'; item: PublicHelpSearchReleaseHitDTO }

const flatEntries = computed<FlatEntry[]>(() => [
  ...docHits.value.map((item) => ({ kind: 'doc' as const, item })),
  ...releaseHits.value.map((item) => ({ kind: 'release' as const, item }))
])

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      activeIndex.value = 0
      await nextTick()
      inputRef.value?.focus()
      inputRef.value?.select()
    }
  }
)

watch(query, (val) => {
  if (debounceTimer) window.clearTimeout(debounceTimer)
  const trimmed = val.trim()
  if (!trimmed) {
    docHits.value = []
    releaseHits.value = []
    loading.value = false
    return
  }
  loading.value = true
  debounceTimer = window.setTimeout(async () => {
    const mySeq = ++seq
    try {
      const res = await publicHelpApi.search(props.shareToken, trimmed)
      if (mySeq !== seq) return
      docHits.value = res.docs
      releaseHits.value = res.releases
      activeIndex.value = 0
    } finally {
      if (mySeq === seq) loading.value = false
    }
  }, 180)
})

function close() {
  emit('update:modelValue', false)
}

function chooseEntry(entry: FlatEntry) {
  close()
  if (entry.kind === 'doc') {
    emit('select-doc', entry.item.slug, entry.item.headingAnchor)
  } else {
    emit('select-release', entry.item.id)
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  const total = flatEntries.value.length
  if (total === 0) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % total
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + total) % total
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const target = flatEntries.value[activeIndex.value]
    if (target) chooseEntry(target)
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function splitHighlight(text: string): Array<{ text: string; hit: boolean }> {
  const q = query.value.trim()
  if (!q || !text) return [{ text, hit: false }]
  const re = new RegExp(`(${escapeRegExp(q)})`, 'ig')
  return text.split(re).filter(Boolean).map((part) => ({
    text: part,
    hit: part.toLowerCase() === q.toLowerCase()
  }))
}
</script>

<template>
  <teleport to="body">
    <div v-if="modelValue" class="pub-search-backdrop" @click="close">
      <div
        class="pub-search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="全局全文搜索"
        @click.stop
        @keydown="handleKeydown"
      >
        <div class="pub-search-head">
          <el-icon :size="17" class="pub-search-icon"><Search /></el-icon>
          <input
            ref="inputRef"
            v-model="query"
            type="search"
            class="pub-search-input"
            placeholder="搜索文档标题、正文关键词、操作流程或更新日志..."
          />
          <kbd class="pub-search-esc" @click="close">ESC</kbd>
        </div>

        <div class="pub-search-body">
          <div v-if="!query.trim()" class="pub-search-state">
            输入关键词即可全文检索本站全部帮助文档与版本更新日志
          </div>
          <div v-else-if="loading" class="pub-search-state">正在全文检索...</div>
          <div v-else-if="flatEntries.length === 0" class="pub-search-state">
            未找到与「{{ query }}」匹配的文档或版本记录
          </div>

          <template v-else>
            <div v-if="docHits.length > 0" class="pub-search-group">
              <div class="pub-search-group-title">帮助文档（{{ docHits.length }}）</div>
              <button
                v-for="(hit, idx) in docHits"
                :key="`${hit.slug}-${idx}`"
                type="button"
                class="pub-search-item"
                :class="{ 'is-active': activeIndex === idx }"
                @mouseenter="activeIndex = idx"
                @click="chooseEntry({ kind: 'doc', item: hit })"
              >
                <el-icon :size="15" class="pub-hit-icon"><Document /></el-icon>
                <div class="pub-hit-content">
                  <div class="pub-hit-top">
                    <span class="pub-hit-title">
                      <template v-for="(seg, sIdx) in splitHighlight(hit.title)" :key="sIdx">
                        <mark v-if="seg.hit" class="pub-hit-mark">{{ seg.text }}</mark>
                        <template v-else>{{ seg.text }}</template>
                      </template>
                    </span>
                    <span v-if="hit.categoryPath" class="pub-hit-crumb">{{ hit.categoryPath }}</span>
                  </div>
                  <div v-if="hit.snippet" class="pub-hit-snippet">
                    <template v-for="(seg, sIdx) in splitHighlight(hit.snippet)" :key="sIdx">
                      <mark v-if="seg.hit" class="pub-hit-mark">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </div>
                </div>
              </button>
            </div>

            <div v-if="releaseHits.length > 0" class="pub-search-group">
              <div class="pub-search-group-title">更新日志（{{ releaseHits.length }}）</div>
              <button
                v-for="(hit, rIdx) in releaseHits"
                :key="hit.id"
                type="button"
                class="pub-search-item"
                :class="{ 'is-active': activeIndex === docHits.length + rIdx }"
                @mouseenter="activeIndex = docHits.length + rIdx"
                @click="chooseEntry({ kind: 'release', item: hit })"
              >
                <el-icon :size="15" class="pub-hit-icon"><Tickets /></el-icon>
                <div class="pub-hit-content">
                  <div class="pub-hit-top">
                    <code class="pub-hit-ver font-mono-code">{{ hit.version }}</code>
                    <span class="pub-hit-title">{{ hit.title }}</span>
                    <span class="pub-hit-crumb">{{ getHelpReleaseTypeMeta(hit.releaseType).label }} · {{ hit.releaseDate }}</span>
                  </div>
                  <div v-if="hit.snippet" class="pub-hit-snippet">
                    <template v-for="(seg, sIdx) in splitHighlight(hit.snippet)" :key="sIdx">
                      <mark v-if="seg.hit" class="pub-hit-mark">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </div>
                </div>
              </button>
            </div>
          </template>
        </div>

        <footer class="pub-search-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> 切换结果</span>
          <span><kbd>Enter</kbd> 直达页面</span>
          <span><kbd>Esc</kbd> 关闭</span>
        </footer>
      </div>
    </div>
  </teleport>
</template>

<style scoped>
.pub-search-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2600;
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(4px);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 10vh 16px 24px;
}

.pub-search-modal {
  width: 100%;
  max-width: 640px;
  max-height: 76vh;
  background: #ffffff;
  border-radius: 14px;
  border: 1px solid var(--border-subtle);
  box-shadow: 0 24px 64px rgba(15, 23, 42, 0.24);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pub-search-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-subtle);
}

.pub-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.pub-search-input {
  flex: 1;
  border: none;
  outline: none;
  font-size: 15px;
  color: var(--text-primary);
  background: transparent;
  font-family: inherit;
}

.pub-search-esc {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
  cursor: pointer;
}

.pub-search-body {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
}

.pub-search-state {
  padding: 36px 16px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13.5px;
}

.pub-search-group {
  margin-bottom: 12px;
}

.pub-search-group:last-child {
  margin-bottom: 0;
}

.pub-search-group-title {
  padding: 4px 10px 6px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.pub-search-item {
  width: 100%;
  border: none;
  background: transparent;
  padding: 10px 12px;
  border-radius: 9px;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
  text-align: left;
  transition: background-color 100ms ease;
}

.pub-search-item.is-active {
  background: var(--brand-soft);
}

.pub-hit-icon {
  margin-top: 2px;
  color: var(--brand-primary);
  flex-shrink: 0;
}

.pub-hit-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pub-hit-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pub-hit-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.pub-hit-ver {
  font-size: 11.5px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 4px;
  background: #eff6ff;
  color: #1d4ed8;
}

.pub-hit-crumb {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-left: auto;
}

.pub-hit-snippet {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.pub-hit-mark {
  background: #fef08a;
  color: #0f172a;
  padding: 0 2px;
  border-radius: 3px;
}

.pub-search-foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 9px 16px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.985 0.004 250);
  font-size: 11.5px;
  color: var(--text-muted);
}

.pub-search-foot kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border-default);
  background: #ffffff;
  color: var(--text-secondary);
}
</style>
