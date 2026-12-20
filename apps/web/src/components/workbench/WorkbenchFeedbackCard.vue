<script setup lang="ts">
import { useRouter } from 'vue-router'
import { ArrowRight, CircleCheck } from '@element-plus/icons-vue'
import {
  FEEDBACK_SOURCE_LABELS,
  getFeedbackPriorityMeta,
  getFeedbackStatusMeta,
  getFeedbackTypeMeta,
  type WorkbenchFeedbackAttentionItemDTO,
  type WorkbenchFeedbackSectionDTO
} from '@proj-manager/shared'

defineProps<{
  feedback: WorkbenchFeedbackSectionDTO
  compact?: boolean
}>()

const router = useRouter()

function openItem(item: WorkbenchFeedbackAttentionItemDTO) {
  void router.push({
    path: '/customer-feedback',
    query: {
      boardId: String(item.boardId),
      feedbackId: String(item.id)
    }
  })
}

function goToTab(tab: 'pending' | 'unlinked_confirmed') {
  void router.push({
    path: '/customer-feedback',
    query: { statusTab: tab }
  })
}
</script>

<template>
  <section class="pm-card wb-panel">
    <header class="wb-panel-head">
      <div>
        <div class="wb-panel-title-row">
          <h2 class="wb-panel-title">客户反馈待处理</h2>
          <span class="pm-kicker">CUSTOMER VOICE</span>
        </div>
        <div class="wb-fb-stats">
          <button type="button" class="wb-fb-stat-pill is-pending" @click="goToTab('pending')">
            待确认 <b class="font-mono-code">{{ feedback.pendingCount }}</b>
          </button>
          <button
            type="button"
            class="wb-fb-stat-pill is-confirmed"
            @click="goToTab('unlinked_confirmed')"
          >
            已确认待排期 <b class="font-mono-code">{{ feedback.confirmedUnlinkedCount }}</b>
          </button>
          <span v-if="feedback.publicFormPendingCount > 0" class="wb-fb-stat-pill is-public">
            客户在线提单 <b class="font-mono-code">{{ feedback.publicFormPendingCount }}</b>
          </span>
        </div>
      </div>

      <button type="button" class="wb-link-btn" @click="router.push('/customer-feedback')">
        <span>全部产线</span>
        <el-icon :size="13"><ArrowRight /></el-icon>
      </button>
    </header>

    <div v-if="feedback.attentionItems.length === 0" class="wb-fb-empty">
      <el-icon :size="16" class="wb-fb-empty-ico"><CircleCheck /></el-icon>
      <span>全部 {{ feedback.totalBoards }} 条客户产线均无待确认或待转研发反馈</span>
    </div>

    <template v-else>
      <ul class="wb-fb-list">
        <li
          v-for="item in compact ? feedback.attentionItems.slice(0, 4) : feedback.attentionItems"
          :key="item.id"
          class="wb-fb-row"
          @click="openItem(item)"
        >
          <div class="wb-fb-main">
            <div class="wb-fb-meta">
              <span class="wb-board-dot" :style="{ background: item.boardColor }" />
              <span class="wb-board-name">{{ item.boardName }}</span>
              <span class="wb-fb-code font-mono-code">{{ item.displayCode }}</span>
              <span
                class="pm-pill compact-pill"
                :style="{
                  color: getFeedbackTypeMeta(item.type).color,
                  backgroundColor: getFeedbackTypeMeta(item.type).bgColor,
                  borderColor: getFeedbackTypeMeta(item.type).borderColor
                }"
              >
                {{ getFeedbackTypeMeta(item.type).label }}
              </span>
              <span
                v-if="item.priority === 'P0'"
                class="pm-pill compact-pill font-mono-code"
                :style="{
                  color: getFeedbackPriorityMeta(item.priority).color,
                  backgroundColor: getFeedbackPriorityMeta(item.priority).bgColor,
                  borderColor: getFeedbackPriorityMeta(item.priority).borderColor
                }"
              >
                P0
              </span>
              <span v-if="item.source === 'PUBLIC_FORM'" class="wb-source-badge">
                {{ FEEDBACK_SOURCE_LABELS[item.source] }}
              </span>
            </div>
            <div class="wb-fb-content" :title="item.contentSummary">{{ item.contentSummary }}</div>
          </div>

          <div class="wb-fb-side">
            <span
              class="pm-pill compact-pill"
              :style="{
                color: getFeedbackStatusMeta(item.status).color,
                backgroundColor: getFeedbackStatusMeta(item.status).bgColor,
                borderColor: getFeedbackStatusMeta(item.status).borderColor
              }"
            >
              {{ item.status === 'CONFIRMED' ? '待排期' : getFeedbackStatusMeta(item.status).label }}
            </span>
            <span class="wb-fb-date font-mono-code">
              {{ item.reporterName ? `${item.reporterName} · ` : '' }}{{ item.reportedAt.slice(5) }}
            </span>
          </div>
        </li>
      </ul>

      <footer class="wb-fb-foot">
        <span>
          展示优先级最高 <b class="font-mono-code">{{ compact ? Math.min(4, feedback.attentionItems.length) : feedback.attentionItems.length }}</b> 条 · 覆盖 <b class="font-mono-code">{{ feedback.totalBoards }}</b> 条客户产线
        </span>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.wb-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.wb-panel-head {
  padding: 15px 18px 11px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.wb-panel-title-row {
  display: flex;
  align-items: baseline;
  gap: 9px;
}

.wb-panel-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.wb-fb-stats {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wb-fb-stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  transition: filter 120ms var(--ease-out-expo);
}

.wb-fb-stat-pill:hover {
  filter: brightness(0.95);
}

.wb-fb-stat-pill.is-pending {
  background: var(--status-warning-bg);
  border-color: var(--status-warning-border);
  color: var(--status-warning-fg);
}

.wb-fb-stat-pill.is-confirmed {
  background: var(--status-info-bg);
  border-color: var(--status-info-border);
  color: var(--status-info-fg);
}

.wb-fb-stat-pill.is-public {
  background: #fdf2f8;
  border-color: #fbcfe8;
  color: #be185d;
  cursor: default;
}

.wb-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  color: var(--brand-primary);
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  padding: 4px 6px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}

.wb-link-btn:hover {
  background: var(--brand-soft);
}

.wb-fb-empty {
  flex: 1 1 auto;
  padding: 28px 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.wb-fb-empty-ico {
  color: var(--status-success-fg);
}

.wb-fb-list {
  list-style: none;
  margin: 0;
  padding: 0;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.wb-fb-foot {
  flex-shrink: 0;
  padding: 7px 18px;
  border-top: 1px solid var(--border-subtle);
  background: oklch(0.99 0.003 250);
  font-size: 11px;
  color: var(--text-muted);
}

.wb-fb-foot b {
  color: var(--text-secondary);
  font-weight: 600;
}

.wb-fb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: background-color 110ms var(--ease-out-expo);
}

.wb-fb-row:last-child {
  border-bottom: none;
}

.wb-fb-row:hover {
  background: var(--surface-hover);
}

.wb-fb-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wb-fb-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wb-board-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.wb-board-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.wb-fb-code {
  font-size: 11px;
  color: var(--text-muted);
}

.wb-source-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  border-radius: 4px;
  line-height: 16px;
  background: #fdf2f8;
  color: #be185d;
  border: 1px solid #fbcfe8;
}

.wb-fb-content {
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-fb-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.wb-fb-date {
  font-size: 11px;
  color: var(--text-muted);
}
</style>
