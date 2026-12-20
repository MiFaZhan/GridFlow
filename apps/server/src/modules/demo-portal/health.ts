import type { FastifyInstance } from 'fastify'
import type { DemoHealthStatusDTO } from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { DEMO_SETTING_KEYS } from './bootstrap.js'

const latestHealth = new Map<string, DemoHealthStatusDTO>()
const consecutiveFailures = new Map<string, number>()
const lastAlertAt = new Map<string, number>()

const ALERT_COOLDOWN_MS = 30 * 60 * 1000

export function getDemoHealthSnapshot(): Record<string, DemoHealthStatusDTO> {
  const out: Record<string, DemoHealthStatusDTO> = {}
  for (const [k, v] of latestHealth.entries()) {
    out[k] = v
  }
  return out
}

export async function getDemoHealthSnapshotWithFallback(
  productCodes: string[],
  db = defaultPrisma
): Promise<Record<string, DemoHealthStatusDTO>> {
  const out = getDemoHealthSnapshot()
  const missing = productCodes.filter((code) => !out[code])
  if (missing.length === 0) return out

  const rows = await db.demoPortalHealthLog.findMany({
    where: { productCode: { in: missing } },
    orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
    take: missing.length * 4
  })
  for (const row of rows) {
    if (out[row.productCode]) continue
    const item: DemoHealthStatusDTO = {
      code: row.productCode,
      targetUrl: row.targetUrl,
      httpStatus: row.httpStatus,
      latencyMs: row.latencyMs,
      isHealthy: row.isHealthy,
      errorMsg: row.errorMsg,
      checkedAt: row.checkedAt.toISOString()
    }
    out[row.productCode] = item
    latestHealth.set(row.productCode, item)
  }
  return out
}

async function probeUrl(
  url: string
): Promise<{ status: number; latencyMs: number; ok: boolean; err: string }> {
  const start = Date.now()
  try {
    let res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(5000)
    })
    if (res.status === 405 || res.status === 501) {
      res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(5000)
      })
    }
    const latencyMs = Date.now() - start
    const ok = res.status >= 200 && res.status < 400
    return { status: res.status, latencyMs, ok, err: ok ? '' : `HTTP ${res.status}` }
  } catch (e) {
    const latencyMs = Date.now() - start
    const msg = e instanceof Error ? e.message : String(e)
    return { status: 0, latencyMs, ok: false, err: msg.slice(0, 200) }
  }
}

async function postWebhookText(webhookUrl: string, content: string): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      msgtype: 'text',
      text: { content }
    }),
    signal: AbortSignal.timeout(5000)
  })
  if (!res.ok) {
    throw new Error(`Webhook 返回状态码 HTTP ${res.status}`)
  }
}

export async function sendDemoWebhookTest(webhookUrl: string): Promise<void> {
  const text = `【GridFlow 产品演示门户】告警机器人连通性测试成功\n时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`
  await postWebhookText(webhookUrl, text)
}

async function sendAlertIfConfigured(
  productName: string,
  status: DemoHealthStatusDTO,
  db = defaultPrisma
): Promise<void> {
  const setting = await db.systemSetting.findUnique({
    where: { key: DEMO_SETTING_KEYS.ALERT_WEBHOOK_URL }
  })
  const webhook = (setting?.value || '').trim()
  if (!webhook) return

  const now = Date.now()
  const prev = lastAlertAt.get(status.code) || 0
  if (now - prev < ALERT_COOLDOWN_MS) return
  lastAlertAt.set(status.code, now)

  const text = [
    '【GridFlow 演示门户告警】演示环境访问异常',
    `产品：${productName}`,
    `地址：${status.targetUrl}`,
    `状态：${status.httpStatus || '超时/不可达'}`,
    `原因：${status.errorMsg || '未知'}`,
    `时间：${status.checkedAt}`
  ].join('\n')

  try {
    await postWebhookText(webhook, text)
  } catch (err) {
    console.error('[demo-portal] alert webhook delivery failed:', err)
  }
}

export async function runDemoHealthCheckCycle(
  db = defaultPrisma
): Promise<Record<string, DemoHealthStatusDTO>> {
  const products = await db.demoPortalProduct.findMany({
    where: { isEnabled: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { code: true, productName: true, pcUrl: true }
  })

  await Promise.all(
    products.map(async (prod) => {
      const targetUrl = prod.pcUrl.trim()
      if (!targetUrl) return
      const result = await probeUrl(targetUrl)
      const checkedAt = new Date()

      const item: DemoHealthStatusDTO = {
        code: prod.code,
        targetUrl,
        httpStatus: result.status,
        latencyMs: result.latencyMs,
        isHealthy: result.ok,
        errorMsg: result.err,
        checkedAt: checkedAt.toISOString()
      }
      latestHealth.set(prod.code, item)

      try {
        await db.demoPortalHealthLog.create({
          data: {
            productCode: prod.code,
            targetUrl,
            httpStatus: result.status,
            latencyMs: result.latencyMs,
            isHealthy: result.ok,
            errorMsg: result.err,
            checkedAt
          }
        })
      } catch (err) {
        console.error('[demo-portal] failed to insert health log:', err)
      }

      if (result.ok) {
        consecutiveFailures.set(prod.code, 0)
      } else {
        const count = (consecutiveFailures.get(prod.code) || 0) + 1
        consecutiveFailures.set(prod.code, count)
        if (count >= 2) {
          await sendAlertIfConfigured(prod.productName, item, db)
        }
      }
    })
  )

  return getDemoHealthSnapshot()
}

export function registerDemoHealthScheduler(app: FastifyInstance): void {
  if (!env.DEMO_HEALTH_CHECK_ENABLED) return

  let bootTimer: NodeJS.Timeout | null = null
  let intervalTimer: NodeJS.Timeout | null = null

  const runSafely = async () => {
    try {
      await runDemoHealthCheckCycle()
    } catch (err) {
      app.log.error({ err }, '产品演示环境定时探活失败')
    }
  }

  app.addHook('onReady', async () => {
    bootTimer = setTimeout(() => {
      void runSafely()
    }, 3000)
    bootTimer.unref()

    const intervalMs = Math.max(30_000, env.DEMO_HEALTH_CHECK_INTERVAL_MS)
    intervalTimer = setInterval(() => {
      void runSafely()
    }, intervalMs)
    intervalTimer.unref()
  })

  app.addHook('onClose', async () => {
    if (bootTimer) clearTimeout(bootTimer)
    if (intervalTimer) clearInterval(intervalTimer)
  })
}
