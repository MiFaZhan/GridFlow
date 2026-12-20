<script setup lang="ts">
import { ArrowRight } from '@element-plus/icons-vue'
import type { PublicHelpCategoryNodeDTO } from '@proj-manager/shared'

defineOptions({ name: 'PublicDocTreeNav' })

const props = defineProps<{
  nodes: PublicHelpCategoryNodeDTO[]
  activeSlug: string
  expandedMap: Record<number, boolean>
  depth?: number
}>()

const emit = defineEmits<{
  (e: 'select-doc', slug: string): void
  (e: 'toggle-node', id: number): void
}>()

const currentDepth = props.depth ?? 0

/** 若某分类无子分类且仅有 1 篇与分类同名的文档，消除「产品简介 → 产品简介」套娃 */
function isSingleSameTitleNode(node: PublicHelpCategoryNodeDTO): boolean {
  return (
    node.children.length === 0 &&
    node.docs.length === 1 &&
    node.docs[0].title.trim().toLowerCase() === node.name.trim().toLowerCase()
  )
}

function isExpanded(node: PublicHelpCategoryNodeDTO): boolean {
  if (props.expandedMap[node.id] !== undefined) return props.expandedMap[node.id]
  return node.isDefaultOpen
}
</script>

<template>
  <ul class="pub-tree-list" :class="{ 'is-nested': currentDepth > 0 }">
    <li v-for="node in nodes" :key="node.id" class="pub-tree-branch">
      <!-- 单节点同名扁平直显 -->
      <button
        v-if="isSingleSameTitleNode(node)"
        type="button"
        class="pub-doc-link pub-single-cat"
        :class="{ 'is-active': activeSlug.toLowerCase() === node.docs[0].slug.toLowerCase() }"
        @click="emit('select-doc', node.docs[0].slug)"
      >
        <span class="pub-doc-title">{{ node.docs[0].title }}</span>
      </button>

      <!-- 标准可折叠分类节点 -->
      <template v-else>
        <button
          type="button"
          class="pub-cat-trigger"
          :class="{ 'is-root': currentDepth === 0, 'is-open': isExpanded(node) }"
          :aria-expanded="isExpanded(node)"
          @click="emit('toggle-node', node.id)"
        >
          <span class="pub-cat-name">{{ node.name }}</span>
          <el-icon :size="12" class="pub-cat-chevron" :class="{ 'is-open': isExpanded(node) }">
            <ArrowRight />
          </el-icon>
        </button>

        <div v-show="isExpanded(node)" class="pub-cat-children">
          <button
            v-for="doc in node.docs"
            :key="doc.id"
            type="button"
            class="pub-doc-link"
            :class="{ 'is-active': activeSlug.toLowerCase() === doc.slug.toLowerCase() }"
            @click="emit('select-doc', doc.slug)"
          >
            <span class="pub-doc-title">{{ doc.title }}</span>
            <span v-if="doc.isPinned" class="pub-pin-dot" title="置顶文档" />
          </button>

          <PublicDocTreeNav
            v-if="node.children.length > 0"
            :nodes="node.children"
            :active-slug="activeSlug"
            :expanded-map="expandedMap"
            :depth="currentDepth + 1"
            @select-doc="(slug) => emit('select-doc', slug)"
            @toggle-node="(id) => emit('toggle-node', id)"
          />
        </div>
      </template>
    </li>
  </ul>
</template>

<style scoped>
.pub-tree-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pub-tree-list.is-nested {
  margin-left: 10px;
  padding-left: 10px;
  border-left: 1px solid var(--border-subtle);
  margin-top: 2px;
}

.pub-tree-branch {
  display: flex;
  flex-direction: column;
}

.pub-cat-trigger {
  width: 100%;
  border: none;
  background: transparent;
  padding: 6px 8px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  text-align: left;
  transition: background-color 120ms ease;
}

.pub-cat-trigger.is-root {
  margin-top: 8px;
  font-size: 12.5px;
  letter-spacing: -0.01em;
}

.pub-tree-branch:first-child > .pub-cat-trigger.is-root {
  margin-top: 0;
}

.pub-cat-trigger:hover {
  background: var(--surface-hover);
}

.pub-cat-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pub-cat-chevron {
  color: var(--text-muted);
  transition: transform 160ms ease;
  flex-shrink: 0;
}

.pub-cat-chevron.is-open {
  transform: rotate(90deg);
}

.pub-cat-children {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-left: 6px;
  margin-top: 2px;
}

.pub-doc-link {
  width: 100%;
  border: none;
  background: transparent;
  padding: 6px 10px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  font-size: 13px;
  line-height: 1.4;
  color: var(--text-secondary);
  transition: background-color 120ms ease, color 120ms ease;
}

.pub-doc-link.pub-single-cat {
  font-weight: 600;
  color: var(--text-primary);
}

.pub-doc-link:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.pub-doc-link.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: inset 2px 0 0 var(--brand-primary);
}

.pub-doc-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pub-pin-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #d97706;
  flex-shrink: 0;
}
</style>
