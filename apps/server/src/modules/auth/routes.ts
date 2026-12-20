import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import type { LoginConfigDTO, LoginFailReason } from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { prisma } from '../../lib/prisma.js'
import { markUserLoggedInToday } from '../../lib/login-session.js'
import { formatUser } from '../../lib/formatters.js'
import { invalidateRbacCache, resolveUserAuth, USER_ROLES_INCLUDE } from '../../lib/rbac.js'
import { clientIp, clientUserAgent } from '../../lib/request-meta.js'
import {
  CAPTCHA_CANVAS_WIDTH,
  SliderCaptchaService,
  sliderCaptchaService
} from '../../lib/slider-captcha.js'
import {
  formatRetryWaitLabel,
  LoginRateLimiter,
  loginRateLimiter
} from '../../lib/login-rate-limit.js'
import { OBS_INTERNAL_AUTH_COOKIE } from '../storage/routes.js'

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码'),
  captchaToken: z.string().trim().min(1).max(256).optional()
})

const captchaVerifySchema = z.object({
  captchaId: z.string().trim().min(1, '验证码标识无效').max(128),
  x: z.number().finite().min(0).max(CAPTCHA_CANVAS_WIDTH),
  durationMs: z.number().finite().min(0).max(120_000),
  trail: z
    .array(
      z.object({
        x: z.number().finite().min(-20).max(CAPTCHA_CANVAS_WIDTH + 20),
        y: z.number().finite().min(-500).max(500),
        t: z.number().finite().min(0).max(120_000)
      })
    )
    .max(240)
})

const changePasswordSchema = z.object({
  oldPassword: z.string().min(1, '请输入原密码'),
  newPassword: z.string().min(6, '新密码长度不能少于 6 位')
})

const updateProfileSchema = z.object({
  realName: z.string().trim().min(1, '姓名不能为空').max(64)
})

export interface AuthRoutesOptions {
  captchaEnabled?: boolean
  captchaService?: SliderCaptchaService
  rateLimiter?: LoginRateLimiter
  /** 仅用于单测覆盖登录日志落库，避免无库单测触发 Prisma */
  writeLoginLog?: (entry: {
    userId: number | null
    username: string
    success: boolean
    failReason: LoginFailReason | null
    ip: string | null
    userAgent: string | null
  }) => Promise<void>
}

export async function authRoutes(app: FastifyInstance, options: AuthRoutesOptions = {}) {
  const captchaEnabled = options.captchaEnabled ?? env.LOGIN_CAPTCHA_ENABLED
  const captchaService = options.captchaService ?? sliderCaptchaService
  const rateLimiter = options.rateLimiter ?? loginRateLimiter

  app.get('/api/auth/login-config', async (_request, reply): Promise<LoginConfigDTO> => {
    reply.header('Cache-Control', 'no-store')
    return {
      captchaEnabled,
      captchaMode: 'slider'
    }
  })

  app.post('/api/auth/captcha/challenge', async (request, reply) => {
    const ip = clientIp(request)
    const quota = rateLimiter.consumeIpQuota('captcha_challenge', ip)
    if (!quota.allowed) {
      reply.header('Retry-After', String(quota.retryAfterSec))
      return reply.code(429).send({
        code: 'RATE_LIMITED',
        message: `获取验证码过于频繁，请 ${formatRetryWaitLabel(quota.retryAfterSec)}后再试`
      })
    }

    reply.header('Cache-Control', 'no-store')
    return captchaService.createChallenge()
  })

  app.post('/api/auth/captcha/verify', async (request, reply) => {
    const ip = clientIp(request)
    const quota = rateLimiter.consumeIpQuota('captcha_verify', ip)
    if (!quota.allowed) {
      reply.header('Retry-After', String(quota.retryAfterSec))
      return reply.code(429).send({
        code: 'RATE_LIMITED',
        message: `验证请求过于频繁，请 ${formatRetryWaitLabel(quota.retryAfterSec)}后再试`
      })
    }

    const parsed = captchaVerifySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'CAPTCHA_INVALID',
        message: parsed.error.issues[0]?.message || '验证参数有误，请重新拖动滑块'
      })
    }

    const outcome = captchaService.verifyChallenge(parsed.data)
    reply.header('Cache-Control', 'no-store')
    if (!outcome.ok) {
      return reply.code(400).send({
        code: outcome.code,
        message: outcome.message
      })
    }

    return outcome.result
  })

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const { username, password, captchaToken } = parsed.data
    const ip = clientIp(request)
    const userAgent = clientUserAgent(request)

    const writeLoginLog = (success: boolean, userId: number | null, failReason: LoginFailReason | null) => {
      if (options.writeLoginLog) {
        return options
          .writeLoginLog({
            userId,
            username: username.slice(0, 64),
            success,
            failReason,
            ip,
            userAgent
          })
          .catch((err: unknown) => request.log.error({ err }, '写入登录日志失败'))
      }
      return prisma.loginLog
        .create({
          data: {
            userId,
            username: username.slice(0, 64),
            loginType: 'PASSWORD',
            success,
            failReason,
            ip,
            userAgent
          }
        })
        .catch((err: unknown) => request.log.error({ err }, '写入登录日志失败'))
    }

    // 1. 单 IP 登录频率限制（前置拦截，避免高频撞库消耗数据库与 bcrypt 算力）
    const ipQuota = rateLimiter.consumeIpQuota('login', ip)
    if (!ipQuota.allowed) {
      await writeLoginLog(false, null, 'RATE_LIMITED')
      reply.header('Retry-After', String(ipQuota.retryAfterSec))
      return reply.code(429).send({
        code: 'RATE_LIMITED',
        message: `登录尝试过于频繁，请 ${formatRetryWaitLabel(ipQuota.retryAfterSec)}后再试`
      })
    }

    // 2. 同账号连续密码失败冷却锁定检查
    const lockout = rateLimiter.checkAccountLockout(username)
    if (lockout.locked) {
      await writeLoginLog(false, null, 'RATE_LIMITED')
      reply.header('Retry-After', String(lockout.retryAfterSec))
      return reply.code(429).send({
        code: 'ACCOUNT_LOCKED',
        message: `连续登录失败次数过多，请 ${formatRetryWaitLabel(lockout.retryAfterSec)}后再试`
      })
    }

    // 3. 服务端人机验证票据强校验（在查库与密码校验之前原子消费，防绕过、防重放）
    if (captchaEnabled) {
      if (!captchaToken) {
        await writeLoginLog(false, null, 'CAPTCHA_FAILED')
        return reply.code(400).send({
          code: 'CAPTCHA_REQUIRED',
          message: '请先完成安全滑块验证'
        })
      }
      if (!captchaService.consumePassToken(captchaToken)) {
        await writeLoginLog(false, null, 'CAPTCHA_FAILED')
        return reply.code(400).send({
          code: 'CAPTCHA_INVALID',
          message: '安全验证已失效，请重新拖动滑块验证'
        })
      }
    }

    const user = await prisma.user.findUnique({
      where: { username },
      include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
    })
    if (!user) {
      const fail = rateLimiter.recordAccountFailure(username)
      await writeLoginLog(false, null, 'USER_NOT_FOUND')
      if (fail.locked) {
        reply.header('Retry-After', String(fail.retryAfterSec))
        return reply.code(429).send({
          code: 'ACCOUNT_LOCKED',
          message: `连续登录失败次数过多，请 ${formatRetryWaitLabel(fail.retryAfterSec)}后再试`
        })
      }
      return reply.code(401).send({ message: '账号或密码不正确' })
    }
    if (!user.isActive) {
      await writeLoginLog(false, user.id, 'USER_DISABLED')
      return reply.code(403).send({ message: '该账号已被停用，请联系管理员' })
    }

    const valid = await bcrypt.compare(password, user.passwordHash)
    if (!valid) {
      const fail = rateLimiter.recordAccountFailure(username)
      await writeLoginLog(false, user.id, 'WRONG_PASSWORD')
      if (fail.locked) {
        reply.header('Retry-After', String(fail.retryAfterSec))
        return reply.code(429).send({
          code: 'ACCOUNT_LOCKED',
          message: `连续登录失败次数过多，请 ${formatRetryWaitLabel(fail.retryAfterSec)}后再试`
        })
      }
      return reply.code(401).send({ message: '账号或密码不正确' })
    }

    rateLimiter.clearAccountFailures(username)

    const resolvedAuth = await resolveUserAuth(user.id, true)
    const token = app.jwt.sign({
      id: user.id,
      username: user.username,
      realName: user.realName,
      role: resolvedAuth?.role ?? user.role
    })

    await writeLoginLog(true, user.id, null)
    markUserLoggedInToday(user.id)
    const isSecure = request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https'
    reply.header(
      'Set-Cookie',
      `${OBS_INTERNAL_AUTH_COOKIE}=${encodeURIComponent(token)}; Path=/api/storage/obs; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}`
    )
    return {
      token,
      user: formatUser(user, {
        roles: resolvedAuth?.roles,
        isSuperAdmin: resolvedAuth?.isSuperAdmin,
        permissions: resolvedAuth?.permissions
      })
    }
  })

  app.post('/api/auth/logout', async (request, reply) => {
    const isSecure = request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https'
    reply.header(
      'Set-Cookie',
      `${OBS_INTERNAL_AUTH_COOKIE}=; Path=/api/storage/obs; Max-Age=0; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}`
    )
    return { ok: true }
  })

  app.get('/api/auth/me', { preHandler: [app.authenticate] }, async (request, reply) => {
    const rawAuth = request.headers.authorization || ''
    if (rawAuth.startsWith('Bearer ')) {
      const bearerToken = rawAuth.slice(7).trim()
      if (bearerToken) {
        const isSecure = request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https'
        reply.header(
          'Set-Cookie',
          `${OBS_INTERNAL_AUTH_COOKIE}=${encodeURIComponent(bearerToken)}; Path=/api/storage/obs; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}`
        )
      }
    }
    const [user, resolvedAuth] = await Promise.all([
      prisma.user.findUniqueOrThrow({
        where: { id: request.user.id },
        include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
      }),
      resolveUserAuth(request.user.id, true)
    ])
    return {
      user: formatUser(user, {
        roles: resolvedAuth?.roles,
        isSuperAdmin: resolvedAuth?.isSuperAdmin,
        permissions: resolvedAuth?.permissions
      })
    }
  })

  app.put('/api/auth/password', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = changePasswordSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { id: request.user.id } })
    const valid = await bcrypt.compare(parsed.data.oldPassword, user.passwordHash)
    if (!valid) {
      return reply.code(400).send({ message: '原密码不正确' })
    }

    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 10)
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash }
    })

    return { message: '密码已修改' }
  })

  app.put('/api/auth/profile', { preHandler: [app.authenticate] }, async (request, reply) => {
    const parsed = updateProfileSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ message: parsed.error.issues[0]?.message || '参数有误' })
    }

    const user = await prisma.user.update({
      where: { id: request.user.id },
      data: { realName: parsed.data.realName },
      include: { yunxiaoBinding: true, ...USER_ROLES_INCLUDE }
    })
    invalidateRbacCache(request.user.id)
    const resolvedAuth = await resolveUserAuth(request.user.id, true)

    return {
      user: formatUser(user, {
        roles: resolvedAuth?.roles,
        isSuperAdmin: resolvedAuth?.isSuperAdmin,
        permissions: resolvedAuth?.permissions
      })
    }
  })
}
