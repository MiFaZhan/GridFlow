import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { DemoPortalProduct } from '@prisma/client'
import { z } from 'zod'
import type {
  DemoAuditLogDTO,
  DemoHealthLogDTO,
  DemoPortalBootstrapDTO,
  DemoPortalProductDTO,
  DemoPortalTheme,
  PublicDemoPortalResponse,
  PublicDemoProductDTO
} from '@proj-manager/shared'
import { decryptAssetSecret, encryptAssetSecret } from '../../lib/crypto.js'
import { HttpError } from '../../lib/errors.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { clientIp, clientUserAgent } from '../../lib/request-meta.js'
import { uploadDemoAssetToPrimaryObs } from '../storage/routes.js'
import {
  DEMO_SETTING_KEYS,
  parseCompanyProfile,
  parseSubLinks,
  parseValuePoints
} from './bootstrap.js'
import {
  DEMO_UNLOCK_COOKIE,
  DEMO_UNLOCK_TTL_SEC,
  hashDemoAccessCode,
  parseCookieHeader,
  serializeDemoCookie,
  signDemoUnlockToken,
  verifyDemoAccessCode,
  verifyDemoUnlockToken
} from './crypto.js'
import {
  getDemoHealthSnapshotWithFallback,
  runDemoHealthCheckCycle,
  sendDemoWebhookTest
} from './health.js'

const UNLOCK_RATE_LIMIT_MAX = 8
const UNLOCK_RATE_WINDOW_MS = 60_000
const unlockIpHits = new Map<string, number[]>()

function checkUnlockRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const key = ip || 'unknown'
  const cutoff = now - UNLOCK_RATE_WINDOW_MS
  const active = (unlockIpHits.get(key) || []).filter((ts) => ts > cutoff)
  if (active.length >= UNLOCK_RATE_LIMIT_MAX) {
    unlockIpHits.set(key, active)
    const retryAfterSec = Math.max(1, Math.ceil((active[0] + UNLOCK_RATE_WINDOW_MS - now) / 1000))
    return { allowed: false, retryAfterSec }
  }
  if (unlockIpHits.size >= 5000 && !unlockIpHits.has(key)) {
    const oldestKey = unlockIpHits.keys().next().value
    if (oldestKey !== undefined) unlockIpHits.delete(oldestKey)
  }
  active.push(now)
  unlockIpHits.set(key, active)
  return { allowed: true, retryAfterSec: 0 }
}

/** 仅供单测重置限流状态 */
export function resetDemoUnlockRateLimit(): void {
  unlockIpHits.clear()
}

function isHttpsRequest(req: FastifyRequest): boolean {
  const proto = req.headers['x-forwarded-proto']
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') {
    return true
  }
  return req.protocol === 'https'
}

function safeDecryptDemoPassword(cipherText: string): string {
  if (!cipherText) return ''
  try {
    return decryptAssetSecret(cipherText)
  } catch {
    return ''
  }
}

function setNoIndexHeaders(reply: FastifyReply): void {
  reply.header('X-Robots-Tag', 'noindex, nofollow')
  reply.header('Cache-Control', 'no-store')
}

async function writeDemoAuditLog(
  prisma: typeof defaultPrisma,
  action: string,
  req: FastifyRequest,
  detail: string
): Promise<void> {
  try {
    await prisma.demoPortalAuditLog.create({
      data: {
        action: action.slice(0, 32),
        clientIp: (clientIp(req) || '').slice(0, 64),
        userAgent: (clientUserAgent(req) || '').slice(0, 255),
        detail: detail.slice(0, 255)
      }
    })
  } catch (err) {
    req.log.error({ err, action }, '写入产品演示门户审计日志失败')
  }
}

const valuePointSchema = z.object({
  head: z.string().trim().max(40),
  sub: z.string().trim().max(160)
})

const subLinkSchema = z.object({
  label: z.string().trim().max(40),
  url: z.string().trim().max(512)
})

const productCodeSchema = z
  .string()
  .trim()
  .min(1, '产品编码不能为空')
  .max(32, '产品编码不能超过 32 个字符')
  .regex(/^[a-zA-Z0-9_-]+$/, '产品编码仅支持字母、数字、下划线与短横线')

const upsertProductBodySchema = z.object({
  theme: z.enum(['light', 'tint']).optional(),
  indexLabel: z.string().trim().max(64).optional(),
  audience: z.string().trim().max(128).optional().default(''),
  productName: z.string().trim().min(1, '产品名称不能为空').max(100),
  thesis: z.string().trim().max(255).optional().default(''),
  valuePoints: z.array(valuePointSchema).max(6).optional().default([]),
  pcUrl: z.string().trim().min(1, 'PC 演示地址不能为空').max(512),
  pcEntryUrl: z.string().trim().max(512).optional(),
  subLinks: z.array(subLinkSchema).max(12).optional().default([]),
  tenantName: z.string().trim().max(64).optional().default(''),
  demoUsername: z.string().trim().max(64).optional().default(''),
  demoPassword: z.string().max(128).optional(),
  clearPassword: z.boolean().optional(),
  miniappName: z.string().trim().max(100).optional().default(''),
  miniappDesc: z.string().trim().max(255).optional().default(''),
  miniappQrUrl: z.string().trim().max(512).optional().default(''),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isEnabled: z.boolean().optional()
})

const createProductBodySchema = upsertProductBodySchema.extend({
  code: productCodeSchema
})

const companyProfileSchema = z.object({
  name: z.string().trim().min(1, '公司名称不能为空').max(120),
  bio: z.string().trim().max(2000).default(''),
  qualifications: z.array(z.string().trim().max(80)).max(20).default([]),
  metrics: z
    .array(
      z.object({
        value: z.string().trim().max(24),
        suffix: z.string().trim().max(12).optional().default(''),
        label: z.string().trim().max(40)
      })
    )
    .max(8)
    .default([]),
  clients: z.string().trim().max(1000).default(''),
  address: z.string().trim().max(255).default(''),
  hotline: z.string().trim().max(64).default(''),
  helpUrl: z.string().trim().max(512).default(''),
  brochureUrl: z.string().trim().max(512).default('')
})

const securityUpdateSchema = z.object({
  newAccessCode: z.string().trim().max(64).optional(),
  alertWebhookUrl: z.string().trim().max(512).optional()
})

const unlockBodySchema = z.object({
  code: z.string().trim().min(1, '请输入内部访问口令').max(64)
})

const webhookTestBodySchema = z.object({
  webhookUrl: z.string().trim().max(512).optional()
})

function assertHttpUrlIfPresent(url: string, label: string): void {
  if (!url) return
  if (!/^https?:\/\/\S+/i.test(url)) {
    throw new HttpError(400, 'INVALID_URL', `${label}需以 http:// 或 https:// 开头`)
  }
}

function toProductAdminDTO(row: DemoPortalProduct): DemoPortalProductDTO {
  return {
    id: row.id,
    code: row.code,
    theme: (row.theme === 'tint' ? 'tint' : 'light') as DemoPortalTheme,
    indexLabel: row.indexLabel,
    audience: row.audience,
    productName: row.productName,
    thesis: row.thesis,
    valuePoints: parseValuePoints(row.valuePointsJson),
    pcUrl: row.pcUrl,
    pcEntryUrl: row.pcEntryUrl,
    subLinks: parseSubLinks(row.subLinksJson),
    tenantName: row.tenantName,
    demoUsername: row.demoUsername,
    hasPassword: Boolean(row.demoPasswordEnc),
    miniappName: row.miniappName,
    miniappDesc: row.miniappDesc,
    miniappQrUrl: row.miniappQrUrl,
    sortOrder: row.sortOrder,
    isEnabled: row.isEnabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export async function demoPortalRoutes(
  app: FastifyInstance,
  prisma = defaultPrisma,
  deps?: {
    getHealthSnapshot?: typeof getDemoHealthSnapshotWithFallback
  }
): Promise<void> {
  const getHealthSnapshot = deps?.getHealthSnapshot ?? getDemoHealthSnapshotWithFallback
  // =========================================================================
  // 公开接口（免登录访问 /demo，严格防爬与防爆破）
  // =========================================================================

  app.get('/api/public/demo/portal', async (request, reply): Promise<PublicDemoPortalResponse> => {
    setNoIndexHeaders(reply)
    const cookies = parseCookieHeader(request.headers.cookie)
    const rawUnlockCookie = cookies[DEMO_UNLOCK_COOKIE]

    const [rows, companyRow, accessCodeRow] = await Promise.all([
      prisma.demoPortalProduct.findMany({
        where: { isEnabled: true },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
      }),
      prisma.systemSetting.findUnique({ where: { key: DEMO_SETTING_KEYS.COMPANY_PROFILE } }),
      prisma.systemSetting.findUnique({ where: { key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH } })
    ])

    const currentAccessCodeHash = (accessCodeRow?.value || '').trim()
    const unlocked = Boolean(verifyDemoUnlockToken(rawUnlockCookie, currentAccessCodeHash))
    if (rawUnlockCookie && !unlocked) {
      reply.header(
        'Set-Cookie',
        serializeDemoCookie(DEMO_UNLOCK_COOKIE, '', {
          maxAge: 0,
          secure: isHttpsRequest(request)
        })
      )
    }

    const company = parseCompanyProfile(companyRow?.value)
    const healthMap = await getHealthSnapshot(rows.map((r) => r.code))

    const products: PublicDemoProductDTO[] = rows.map((row) => {
      const base: PublicDemoProductDTO = {
        code: row.code,
        theme: (row.theme === 'tint' ? 'tint' : 'light') as DemoPortalTheme,
        indexLabel: row.indexLabel,
        audience: row.audience,
        productName: row.productName,
        thesis: row.thesis,
        valuePoints: parseValuePoints(row.valuePointsJson),
        pcUrl: row.pcUrl,
        pcEntryUrl: row.pcEntryUrl,
        subLinks: parseSubLinks(row.subLinksJson),
        tenantName: row.tenantName,
        miniappName: row.miniappName,
        miniappDesc: row.miniappDesc,
        miniappQrUrl: row.miniappQrUrl,
        health: healthMap[row.code] ?? null,
        credentialsConfigured: Boolean(row.demoUsername || row.demoPasswordEnc)
      }

      if (!unlocked) {
        return base
      }

      return {
        ...base,
        demoUsername: row.demoUsername,
        demoPassword: safeDecryptDemoPassword(row.demoPasswordEnc)
      }
    })

    return {
      unlocked,
      company,
      products
    }
  })

  app.post('/api/public/demo/unlock', async (request, reply) => {
    setNoIndexHeaders(reply)
    const ip = clientIp(request) || 'unknown'
    const rate = checkUnlockRateLimit(ip)
    if (!rate.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(rate.retryAfterSec))
        .send({ message: `尝试次数过多，请 ${rate.retryAfterSec} 秒后再试` })
    }

    const parsed = unlockBodySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '请输入内部访问口令' })
    }

    const setting = await prisma.systemSetting.findUnique({
      where: { key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH }
    })
    const storedHash = (setting?.value || '').trim()
    if (!storedHash) {
      return reply.code(400).send({ message: '管理员尚未配置内部访问口令，请联系研发设置' })
    }

    if (!verifyDemoAccessCode(parsed.data.code, storedHash)) {
      await writeDemoAuditLog(prisma, 'UNLOCK_FAIL', request, '内部访问口令校验失败')
      return reply.code(401).send({ message: '访问口令不正确，请联系研发确认' })
    }

    const token = signDemoUnlockToken(storedHash, DEMO_UNLOCK_TTL_SEC)
    reply.header(
      'Set-Cookie',
      serializeDemoCookie(DEMO_UNLOCK_COOKIE, token, {
        maxAge: DEMO_UNLOCK_TTL_SEC,
        secure: isHttpsRequest(request)
      })
    )
    await writeDemoAuditLog(prisma, 'UNLOCK', request, '内部访问口令解锁成功')
    return { ok: true, unlocked: true }
  })

  app.post('/api/public/demo/lock', async (request, reply) => {
    setNoIndexHeaders(reply)
    reply.header(
      'Set-Cookie',
      serializeDemoCookie(DEMO_UNLOCK_COOKIE, '', {
        maxAge: 0,
        secure: isHttpsRequest(request)
      })
    )
    return { ok: true, unlocked: false }
  })

  // =========================================================================
  // 后台管理接口（接入工作台 JWT + RBAC）
  // =========================================================================

  app.get(
    '/api/demo-portal/bootstrap',
    { preHandler: [app.requirePermission('demo:portal:view')] },
    async (): Promise<DemoPortalBootstrapDTO> => {
      const [products, settings, healthLogs, auditLogs] = await Promise.all([
        prisma.demoPortalProduct.findMany({
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }]
        }),
        prisma.systemSetting.findMany({
          where: {
            key: {
              in: [
                DEMO_SETTING_KEYS.COMPANY_PROFILE,
                DEMO_SETTING_KEYS.ACCESS_CODE_HASH,
                DEMO_SETTING_KEYS.ALERT_WEBHOOK_URL
              ]
            }
          }
        }),
        prisma.demoPortalHealthLog.findMany({
          orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
          take: 30
        }),
        prisma.demoPortalAuditLog.findMany({
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 30
        })
      ])

      const settingMap = new Map(settings.map((s) => [s.key, s.value]))
      const healthSnapshot = await getDemoHealthSnapshotWithFallback(products.map((p) => p.code))

      return {
        products: products.map(toProductAdminDTO),
        company: parseCompanyProfile(settingMap.get(DEMO_SETTING_KEYS.COMPANY_PROFILE)),
        security: {
          hasAccessCode: Boolean((settingMap.get(DEMO_SETTING_KEYS.ACCESS_CODE_HASH) || '').trim()),
          alertWebhookUrl: (settingMap.get(DEMO_SETTING_KEYS.ALERT_WEBHOOK_URL) || '').trim()
        },
        healthSnapshot,
        healthLogs: healthLogs.map(
          (row): DemoHealthLogDTO => ({
            id: row.id,
            productCode: row.productCode,
            targetUrl: row.targetUrl,
            httpStatus: row.httpStatus,
            latencyMs: row.latencyMs,
            isHealthy: row.isHealthy,
            errorMsg: row.errorMsg,
            checkedAt: row.checkedAt.toISOString()
          })
        ),
        auditLogs: auditLogs.map(
          (row): DemoAuditLogDTO => ({
            id: row.id,
            action: row.action,
            clientIp: row.clientIp,
            userAgent: row.userAgent,
            detail: row.detail,
            createdAt: row.createdAt.toISOString()
          })
        )
      }
    }
  )

  app.post(
    '/api/demo-portal/products',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const parsed = createProductBodySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '产品配置参数有误' })
      }
      const d = parsed.data
      const code = d.code.toLowerCase()
      assertHttpUrlIfPresent(d.pcUrl, 'PC 演示地址')
      if (d.pcEntryUrl) assertHttpUrlIfPresent(d.pcEntryUrl, 'PC 跳转入口地址')

      const exists = await prisma.demoPortalProduct.findUnique({ where: { code } })
      if (exists) {
        return reply.code(409).send({ message: `产品编码「${code}」已存在，请更换编码` })
      }

      const maxSort = await prisma.demoPortalProduct.aggregate({ _max: { sortOrder: true } })
      const created = await prisma.demoPortalProduct.create({
        data: {
          code,
          theme: d.theme ?? 'light',
          indexLabel: d.indexLabel || `0${((maxSort._max.sortOrder ?? 0) / 10 + 1).toFixed(0)} · ${code.toUpperCase()}`,
          audience: d.audience,
          productName: d.productName,
          thesis: d.thesis,
          valuePointsJson: JSON.stringify(d.valuePoints),
          pcUrl: d.pcUrl,
          pcEntryUrl: d.pcEntryUrl?.trim() || d.pcUrl,
          subLinksJson: JSON.stringify(d.subLinks),
          tenantName: d.tenantName,
          demoUsername: d.demoUsername,
          demoPasswordEnc: d.demoPassword ? encryptAssetSecret(d.demoPassword) : '',
          miniappName: d.miniappName,
          miniappDesc: d.miniappDesc,
          miniappQrUrl: d.miniappQrUrl,
          sortOrder: d.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 10,
          isEnabled: d.isEnabled ?? true
        }
      })

      return reply.code(201).send({ item: toProductAdminDTO(created) })
    }
  )

  app.put(
    '/api/demo-portal/products/:code',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const code = String((request.params as { code?: string }).code || '').trim()
      if (!code) return reply.code(400).send({ message: '缺少产品编码' })

      const parsed = upsertProductBodySchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '产品配置参数有误' })
      }
      const d = parsed.data
      assertHttpUrlIfPresent(d.pcUrl, 'PC 演示地址')
      if (d.pcEntryUrl) assertHttpUrlIfPresent(d.pcEntryUrl, 'PC 跳转入口地址')

      const existing = await prisma.demoPortalProduct.findUnique({ where: { code } })
      if (!existing) {
        return reply.code(404).send({ message: '未找到指定演示产品线' })
      }

      let nextPasswordEnc = existing.demoPasswordEnc
      if (d.clearPassword) {
        nextPasswordEnc = ''
      } else if (typeof d.demoPassword === 'string' && d.demoPassword.length > 0) {
        nextPasswordEnc = encryptAssetSecret(d.demoPassword)
      }

      const updated = await prisma.demoPortalProduct.update({
        where: { code },
        data: {
          ...(d.theme !== undefined ? { theme: d.theme } : {}),
          ...(d.indexLabel !== undefined ? { indexLabel: d.indexLabel } : {}),
          audience: d.audience,
          productName: d.productName,
          thesis: d.thesis,
          valuePointsJson: JSON.stringify(d.valuePoints),
          pcUrl: d.pcUrl,
          pcEntryUrl: d.pcEntryUrl?.trim() || d.pcUrl,
          subLinksJson: JSON.stringify(d.subLinks),
          tenantName: d.tenantName,
          demoUsername: d.demoUsername,
          demoPasswordEnc: nextPasswordEnc,
          miniappName: d.miniappName,
          miniappDesc: d.miniappDesc,
          miniappQrUrl: d.miniappQrUrl,
          ...(d.sortOrder !== undefined ? { sortOrder: d.sortOrder } : {}),
          ...(d.isEnabled !== undefined ? { isEnabled: d.isEnabled } : {})
        }
      })

      return { ok: true, item: toProductAdminDTO(updated) }
    }
  )

  app.delete(
    '/api/demo-portal/products/:code',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const code = String((request.params as { code?: string }).code || '').trim()
      const existing = await prisma.demoPortalProduct.findUnique({ where: { code } })
      if (!existing) {
        return reply.code(404).send({ message: '未找到指定演示产品线' })
      }
      await prisma.demoPortalProduct.delete({ where: { code } })
      return { ok: true }
    }
  )

  app.put(
    '/api/demo-portal/company',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const parsed = companyProfileSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '公司资料参数有误' })
      }
      const d = parsed.data
      if (d.helpUrl) assertHttpUrlIfPresent(d.helpUrl, '帮助中心链接')

      await prisma.systemSetting.upsert({
        where: { key: DEMO_SETTING_KEYS.COMPANY_PROFILE },
        update: { value: JSON.stringify(d) },
        create: { key: DEMO_SETTING_KEYS.COMPANY_PROFILE, value: JSON.stringify(d) }
      })
      return { ok: true, company: d }
    }
  )

  app.put(
    '/api/demo-portal/security',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const parsed = securityUpdateSchema.safeParse(request.body)
      if (!parsed.success) {
        return reply.code(400).send({ message: parsed.error.issues[0]?.message || '安全配置参数有误' })
      }
      const { newAccessCode, alertWebhookUrl } = parsed.data
      const changed: string[] = []

      if (newAccessCode && newAccessCode.length > 0) {
        if (newAccessCode.length < 4) {
          return reply.code(400).send({ message: '内部访问口令长度至少 4 位' })
        }
        await prisma.systemSetting.upsert({
          where: { key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH },
          update: { value: hashDemoAccessCode(newAccessCode) },
          create: {
            key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH,
            value: hashDemoAccessCode(newAccessCode)
          }
        })
        changed.push('访问口令')
      }

      if (alertWebhookUrl !== undefined) {
        if (alertWebhookUrl) {
          assertHttpUrlIfPresent(alertWebhookUrl, '告警 Webhook 地址')
        }
        await prisma.systemSetting.upsert({
          where: { key: DEMO_SETTING_KEYS.ALERT_WEBHOOK_URL },
          update: { value: alertWebhookUrl },
          create: {
            key: DEMO_SETTING_KEYS.ALERT_WEBHOOK_URL,
            value: alertWebhookUrl
          }
        })
        changed.push('告警 Webhook')
      }

      return { ok: true, changed }
    }
  )

  app.post(
    '/api/demo-portal/upload',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const file = await request.file()
      if (!file) {
        return reply.code(400).send({ message: '未检测到上传文件' })
      }
      const buffer = await file.toBuffer()
      const uploaded = await uploadDemoAssetToPrimaryObs(buffer, file.filename || 'file')
      return {
        ok: true,
        url: uploaded.url,
        filename: uploaded.filename,
        size: uploaded.size,
        contentType: uploaded.contentType
      }
    }
  )

  app.post(
    '/api/demo-portal/health/run',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async () => {
      const snapshot = await runDemoHealthCheckCycle()
      return { ok: true, snapshot }
    }
  )

  app.post(
    '/api/demo-portal/webhook/test',
    { preHandler: [app.requirePermission('demo:portal:manage')] },
    async (request, reply) => {
      const parsed = webhookTestBodySchema.safeParse(request.body || {})
      if (!parsed.success) {
        return reply.code(400).send({ message: 'Webhook 参数无效' })
      }
      let targetUrl = (parsed.data.webhookUrl || '').trim()
      if (!targetUrl) {
        const setting = await prisma.systemSetting.findUnique({
          where: { key: DEMO_SETTING_KEYS.ALERT_WEBHOOK_URL }
        })
        targetUrl = (setting?.value || '').trim()
      }
      if (!targetUrl) {
        return reply.code(400).send({ message: '请先填写并保存告警 Webhook 地址' })
      }
      assertHttpUrlIfPresent(targetUrl, '告警 Webhook 地址')
      try {
        await sendDemoWebhookTest(targetUrl)
        return { ok: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '发送测试告警失败'
        return reply.code(502).send({ message: `测试告警发送失败：${msg}` })
      }
    }
  )
}
