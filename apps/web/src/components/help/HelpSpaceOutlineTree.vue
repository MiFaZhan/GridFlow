<script setup lang="ts">
import { computed } from 'vue'
import {
  ArrowRight,
  CopyDocument,
  Delete,
  DocumentCopy,
  Edit,
  FolderAdd,
  MoreFilled,
  Plus,
  View
} from '@element-plus/icons-vue'
import type { HelpDocCategoryDTO, HelpDocListItemDTO } from '@proj-manager/shared'

defineOptions({ name: 'HelpSpaceOutlineTree' })

export interface SpaceOutlineNode {
  category: HelpDocCategoryDTO
  docs: HelpDocListItemDTO[]
  children: SpaceOutlineNode[]
}

const props = defineProps<{
  nodes: SpaceOutlineNode[]
  activeDocId: number | null
  currentSiteId: number | null
  expandedMap: Record<number, boolean>
  canManage: boolean
  depth?: number
}>()

const emit = defineEmits<{
  (e: 'select-doc', doc: HelpDocListItemDTO): void
  (e: 'edit-doc', doc: HelpDocListItemDTO): void
  (e: 'override-doc', doc: HelpDocListItemDTO): void
  (e: 'toggle-publish-doc', doc: HelpDocListItemDTO): void
  (e: 'copy-doc-link', doc: HelpDocListItemDTO): void
  (e: 'delete-doc', doc: HelpDocListItemDTO): void
  (e: 'toggle-cat', catId: number): void
  (e: 'create-doc-in-cat', catId: number): void
  (e: 'create-subcat', parentId: number): void
  (e: 'edit-cat', cat: HelpDocCategoryDTO): void
  (e: 'delete-cat', cat: HelpDocCategoryDTO): void
}>()

const currentDepth = computed(() => props.depth ?? 0)

function isExpanded(node: SpaceOutlineNode): boolean {
  const val = props.expandedMap[node.category.id]
  if (val !== undefined) return val
  return node.category.isDefaultOpen
}

function countAllDocs(node: SpaceOutlineNode): number {
  return node.docs.length + node.children.reduce((sum, ch) => sum + countAllDocs(ch), 0)
}

/** 单篇同名叶栏目直接扁平展示，消除「产品简介 → 产品简介」套娃 */
function isSingleSameTitle(node: SpaceOutlineNode): boolean {
  return (
    node.children.length === 0 &&
    node.docs.length === 1 &&
    node.docs[0].title.trim().toLowerCase() === node.category.name.trim().toLowerCase()
  )
}

function isInheritedDoc(doc: HelpDocListItemDTO): boolean {
  if (props.currentSiteId === null) return false
  return doc.siteId !== props.currentSiteId
}
</script>

<template>
  <ul class="outline-list" :class="{ 'is-nested': currentDepth > 0 }">
    <li v-for="node in nodes" :key="node.category.id" class="outline-branch">
      <!-- 单篇同名扁平直显 -->
      <div
        v-if="isSingleSameTitle(node)"
        class="outline-doc-row is-flat-cat"
        :class="{ 'is-active': activeDocId === node.docs[0].id }"
        @click="emit('select-doc', node.docs[0])"
        @dblclick="canManage && emit('edit-doc', node.docs[0])"
      >
        <span class="outline-doc-title" :title="node.docs[0].title">{{ node.docs[0].title }}</span>

        <span class="outline-row-meta">
          <span v-if="node.docs[0].status === 'DRAFT'" class="outline-status-dot is-draft" title="草稿" />
          <span v-else-if="node.docs[0].status === 'ARCHIVED'" class="outline-status-dot is-archived" title="已归档" />
          <span v-if="isInheritedDoc(node.docs[0])" class="outline-inherit-tag" title="继承自通用基线">通用</span>
        </span>

        <div class="outline-row-actions" @click.stop>
          <el-dropdown trigger="click" placement="bottom-end">
            <button type="button" class="outline-ico-btn" title="文档与栏目操作">
              <el-icon :size="12"><MoreFilled /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-if="canManage" @click="emit('edit-doc', node.docs[0])">
                  <el-icon><Edit /></el-icon>
                  <span>编辑文档</span>
                </el-dropdown-item>
                <el-dropdown-item v-if="canManage && isInheritedDoc(node.docs[0])" @click="emit('override-doc', node.docs[0])">
                  <el-icon><DocumentCopy /></el-icon>
                  <span>覆写为本专版</span>
                </el-dropdown-item>
                <el-dropdown-item v-if="canManage" @click="emit('toggle-publish-doc', node.docs[0])">
                  <el-icon><View /></el-icon>
                  <span>{{ node.docs[0].status === 'PUBLISHED' ? '归档隐藏' : '立即发布' }}</span>
                </el-dropdown-item>
                <el-dropdown-item @click="emit('copy-doc-link', node.docs[0])">
                  <el-icon><CopyDocument /></el-icon>
                  <span>复制直达链接</span>
                </el-dropdown-item>
                <el-dropdown-item v-if="canManage" divided @click="emit('create-doc-in-cat', node.category.id)">
                  <el-icon><Plus /></el-icon>
                  <span>在此栏目新建文档</span>
                </el-dropdown-item>
                <el-dropdown-item v-if="canManage" @click="emit('edit-cat', node.category)">
                  <el-icon><FolderAdd /></el-icon>
                  <span>编辑所属栏目</span>
                </el-dropdown-item>
                <el-dropdown-item
                  v-if="canManage && !isInheritedDoc(node.docs[0])"
                  divided
                  @click="emit('delete-doc', node.docs[0])"
                >
                  <span style="color: var(--status-danger-fg)">
                    <el-icon><Delete /></el-icon> 删除文档
                  </span>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <!-- 标准可折叠栏目 -->
      <template v-else>
        <div
          class="outline-cat-row"
          :class="{
            'is-root': currentDepth === 0,
            'is-disabled': node.category.status === 'DISABLED'
          }"
          @click="emit('toggle-cat', node.category.id)"
        >
          <el-icon :size="11" class="outline-chevron" :class="{ 'is-open': isExpanded(node) }">
            <ArrowRight />
          </el-icon>
          <span class="outline-cat-name" :title="node.category.name">{{ node.category.name }}</span>
          <span class="outline-cat-count font-mono-code">{{ countAllDocs(node) }}</span>

          <div v-if="canManage" class="outline-cat-actions" @click.stop>
            <el-tooltip content="在此栏目新建文档" placement="top" :show-after="250">
              <button
                type="button"
                class="outline-ico-btn"
                @click="emit('create-doc-in-cat', node.category.id)"
              >
                <el-icon :size="12"><Plus /></el-icon>
              </button>
            </el-tooltip>

            <el-dropdown trigger="click" placement="bottom-end">
              <button type="button" class="outline-ico-btn" title="栏目操作">
                <el-icon :size="12"><MoreFilled /></el-icon>
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item @click="emit('create-doc-in-cat', node.category.id)">
                    <el-icon><Plus /></el-icon>
                    <span>新建文档</span>
                  </el-dropdown-item>
                  <el-dropdown-item @click="emit('create-subcat', node.category.id)">
                    <el-icon><FolderAdd /></el-icon>
                    <span>新建子栏目</span>
                  </el-dropdown-item>
                  <el-dropdown-item @click="emit('edit-cat', node.category)">
                    <el-icon><Edit /></el-icon>
                    <span>编辑栏目</span>
                  </el-dropdown-item>
                  <el-dropdown-item divided @click="emit('delete-cat', node.category)">
                    <span style="color: var(--status-danger-fg)">
                      <el-icon><Delete /></el-icon> 删除栏目
                    </span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>

        <div v-show="isExpanded(node)" class="outline-children">
          <div
            v-for="doc in node.docs"
            :key="doc.id"
            class="outline-doc-row"
            :class="{ 'is-active': activeDocId === doc.id }"
            @click="emit('select-doc', doc)"
            @dblclick="canManage && emit('edit-doc', doc)"
          >
            <span class="outline-doc-title" :title="doc.title">{{ doc.title }}</span>

            <span class="outline-row-meta">
              <span v-if="doc.status === 'DRAFT'" class="outline-status-dot is-draft" title="草稿" />
              <span v-else-if="doc.status === 'ARCHIVED'" class="outline-status-dot is-archived" title="已归档" />
              <span v-if="isInheritedDoc(doc)" class="outline-inherit-tag" title="继承自产线通用基线">通用</span>
            </span>

            <div class="outline-row-actions" @click.stop>
              <el-dropdown trigger="click" placement="bottom-end">
                <button type="button" class="outline-ico-btn" title="文档操作">
                  <el-icon :size="12"><MoreFilled /></el-icon>
                </button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="canManage" @click="emit('edit-doc', doc)">
                      <el-icon><Edit /></el-icon>
                      <span>编辑文档</span>
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManage && isInheritedDoc(doc)" @click="emit('override-doc', doc)">
                      <el-icon><DocumentCopy /></el-icon>
                      <span>覆写为本专版</span>
                    </el-dropdown-item>
                    <el-dropdown-item v-if="canManage" @click="emit('toggle-publish-doc', doc)">
                      <el-icon><View /></el-icon>
                      <span>{{ doc.status === 'PUBLISHED' ? '归档隐藏' : '立即发布' }}</span>
                    </el-dropdown-item>
                    <el-dropdown-item @click="emit('copy-doc-link', doc)">
                      <el-icon><CopyDocument /></el-icon>
                      <span>复制直达链接</span>
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="canManage && !isInheritedDoc(doc)"
                      divided
                      @click="emit('delete-doc', doc)"
                    >
                      <span style="color: var(--status-danger-fg)">
                        <el-icon><Delete /></el-icon> 删除文档
                      </span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
          </div>

          <HelpSpaceOutlineTree
            v-if="node.children.length > 0"
            :nodes="node.children"
            :active-doc-id="activeDocId"
            :current-site-id="currentSiteId"
            :expanded-map="expandedMap"
            :can-manage="canManage"
            :depth="currentDepth + 1"
            @select-doc="(d) => emit('select-doc', d)"
            @edit-doc="(d) => emit('edit-doc', d)"
            @override-doc="(d) => emit('override-doc', d)"
            @toggle-publish-doc="(d) => emit('toggle-publish-doc', d)"
            @copy-doc-link="(d) => emit('copy-doc-link', d)"
            @delete-doc="(d) => emit('delete-doc', d)"
            @toggle-cat="(id) => emit('toggle-cat', id)"
            @create-doc-in-cat="(id) => emit('create-doc-in-cat', id)"
            @create-subcat="(id) => emit('create-subcat', id)"
            @edit-cat="(c) => emit('edit-cat', c)"
            @delete-cat="(c) => emit('delete-cat', c)"
          />
        </div>
      </template>
    </li>
  </ul>
</template>

<style scoped>
.outline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.outline-list.is-nested {
  margin-left: 7px;
  padding-left: 9px;
  border-left: 1px solid var(--border-subtle);
  margin-top: 2px;
}

.outline-branch {
  display: flex;
  flex-direction: column;
}

.outline-cat-row {
  height: 30px;
  padding: 0 6px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  user-select: none;
  transition: background-color 110ms var(--ease-out-expo);
}

.outline-cat-row.is-root {
  margin-top: 6px;
}

.outline-branch:first-child > .outline-cat-row.is-root {
  margin-top: 0;
}

.outline-cat-row:hover {
  background: oklch(0.945 0.008 250);
}

.outline-cat-row.is-disabled {
  opacity: 0.45;
}

.outline-chevron {
  color: var(--text-muted);
  transition: transform 140ms var(--ease-out-expo);
  flex-shrink: 0;
}

.outline-chevron.is-open {
  transform: rotate(90deg);
}

.outline-cat-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.outline-cat-count {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  flex-shrink: 0;
  padding-right: 2px;
}

.outline-cat-actions,
.outline-row-actions {
  display: none;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}

.outline-cat-row:hover .outline-cat-actions {
  display: inline-flex;
}

.outline-cat-row:hover .outline-cat-count {
  display: none;
}

.outline-ico-btn {
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.outline-ico-btn:hover {
  background: oklch(0.89 0.015 250);
  color: var(--text-primary);
}

.outline-children {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-left: 12px;
  margin-top: 1px;
}

.outline-doc-row {
  height: 30px;
  padding: 0 6px 0 10px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  font-size: 13px;
  color: var(--text-secondary);
  transition: background-color 110ms var(--ease-out-expo), color 110ms var(--ease-out-expo);
}

.outline-doc-row.is-flat-cat {
  font-weight: 600;
  color: var(--text-primary);
  padding-left: 8px;
}

.outline-doc-row:hover {
  background: oklch(0.945 0.008 250);
  color: var(--text-primary);
}

.outline-doc-row:hover .outline-row-meta {
  display: none;
}

.outline-doc-row:hover .outline-row-actions {
  display: inline-flex;
}

.outline-doc-row.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
  font-weight: 600;
  box-shadow: inset 2.5px 0 0 var(--brand-primary);
}

.outline-doc-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.outline-row-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.outline-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.outline-status-dot.is-draft {
  background: #d97706;
}

.outline-status-dot.is-archived {
  background: #94a3b8;
}

.outline-inherit-tag {
  font-size: 10px;
  padding: 0 4px;
  line-height: 15px;
  border-radius: 3px;
  color: var(--text-muted);
  background: oklch(0.94 0.006 250);
  flex-shrink: 0;
}
</style>
