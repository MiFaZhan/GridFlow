import crypto from 'node:crypto'
import { formatRichTextSummary, getFeedbackPriorityMeta, getFeedbackTypeMeta, type FeedbackType, type WorkItemPriority } from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'

function signDingTalkWebhook(webhook: string, secret: string): string {
  const timestamp = Date.now()
  const stringToSign = `${timestamp}\n${secret}`
  const sign = crypto
    .createHmac('sha256', secret)
    .update(stringToSign, 'utf8')
    .digest('base64')
  const sep = webhook.includes('?') ? '&' : '?'
  return `${webhook}${sep}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`
}

export async function notifyDingTalkPublicFeedback(params: {
  boardName: string
  displayCode: string
  sectionName: string | null
  moduleName: string
  reporterName: string
  type: FeedbackType
  priority: WorkItemPriority
  content: string
  projectId: number | null
}): Promise<void> {
  if (!params.projectId) return

  try {
    const project = await prisma.project.findUnique({
      where: { id: params.projectId },
      select: { name: true, dingtalkWebhook: true, dingtalkSecret: true }
    })
    const webhook = project?.dingtalkWebhook?.trim()
    if (!webhook) return

    const targetUrl = project?.dingtalkSecret?.trim()
      ? signDingTalkWebhook(webhook, project.dingtalkSecret.trim())
      : webhook

    const typeLabel = getFeedbackTypeMeta(params.type).label
    const prioLabel = getFeedbackPriorityMeta(params.priority).shortLabel
    const summary = formatRichTextSummary(params.content, 200)
    const location = [params.sectionName, params.moduleName].filter(Boolean).join(' / ')

    const markdownText = [
      `### 【客户新反馈】${params.boardName} · ${params.displayCode}`,
      `- **提出人**：${params.reporterName || '客户'}`,
      ...(location ? [`- **专题/模块**：${location}`] : []),
      `- **类型 / 优先级**：${typeLabel} / ${prioLabel}`,
      `- **反馈内容**：${summary}`,
      `> 已自动进入 GridFlow 客户反馈「待确认」池，请及时评估排期。`
    ].join('\n')

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    try {
      await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            title: `客户新反馈：${params.boardName} ${params.displayCode}`,
            text: markdownText
          }
        }),
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    // 通知失败不影响主提单流程
    console.warn('[Feedback DingTalk Notify] 推送失败:', err instanceof Error ? err.message : String(err))
  }
}
