import { defineStore } from 'pinia'
import { ref } from 'vue'
import { feedbackApi } from '@/api/feedback'

export const useFeedbackStore = defineStore('feedback', () => {
  const summary = ref<{
    totalBoards: number
    pendingCount: number
    confirmedUnlinkedCount: number
  } | null>(null)

  async function refreshSummary() {
    try {
      summary.value = await feedbackApi.summary()
    } catch {
      // ignore badge fetch failures
    }
  }

  return {
    summary,
    refreshSummary
  }
})
