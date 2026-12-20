import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { resolveLoginCaptchaEnabled } from '../src/config/env.ts'
import {
  CAPTCHA_CANVAS_HEIGHT,
  CAPTCHA_CANVAS_WIDTH,
  CAPTCHA_PUZZLE_SIZE,
  SliderCaptchaService
} from '../src/lib/slider-captcha.ts'
import { LoginRateLimiter } from '../src/lib/login-rate-limit.ts'
import { authRoutes } from '../src/modules/auth/routes.ts'
import { registerAuthPlugin } from '../src/plugins/auth.ts'
import { registerErrorHandler } from '../src/lib/errors.ts'

function buildHumanTrail(targetX, durationMs = 680) {
  const steps = 14
  const trail = []
  for (let i = 0; i <= steps; i++) {
    const ratio = i / steps
    // 缓入缓出曲线 + 轻微纵轴抖动
    const eased = 1 - Math.pow(1 - ratio, 2.2)
    const x = i === steps ? targetX : Math.round(targetX * eased * 10) / 10
    const y = i === 0 ? 0 : Math.round(Math.sin(i * 0.9) * 3.2 * 10) / 10
    const t = Math.round(durationMs * ratio + (i > 0 && i < steps ? (i % 3) * 7 : 0))
    trail.push({ x, y, t: Math.min(durationMs, t) })
  }
  trail[trail.length - 1].t = durationMs
  return trail
}

function decodePngHeader(dataUrl) {
  assert.ok(dataUrl.startsWith('data:image/png;base64,'))
  const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
  // PNG 魔数 89 50 4E 47 0D 0A 1A 0A
  assert.deepEqual(
    [...buf.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10]
  )
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR')
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length
  }
}

test('生产环境强制开启登录验证码，即使显式配置 false 也不可关闭；非生产环境可自由切换', () => {
  assert.deepEqual(resolveLoginCaptchaEnabled('production', undefined), {
    enabled: true,
    forcedByProduction: true,
    ignoredDisableFlag: false
  })
  assert.deepEqual(resolveLoginCaptchaEnabled('production', 'false'), {
    enabled: true,
    forcedByProduction: true,
    ignoredDisableFlag: true
  })
  assert.deepEqual(resolveLoginCaptchaEnabled('production', '0'), {
    enabled: true,
    forcedByProduction: true,
    ignoredDisableFlag: true
  })
  assert.deepEqual(resolveLoginCaptchaEnabled('development', undefined), {
    enabled: true,
    forcedByProduction: false,
    ignoredDisableFlag: false
  })
  assert.deepEqual(resolveLoginCaptchaEnabled('development', 'false'), {
    enabled: false,
    forcedByProduction: false,
    ignoredDisableFlag: false
  })
  assert.deepEqual(resolveLoginCaptchaEnabled('development', '0'), {
    enabled: false,
    forcedByProduction: false,
    ignoredDisableFlag: false
  })
})

test('滑块验证码生成真栅格 PNG，支持容差校验、行为拦截与一次性消费防重放', () => {
  let clock = 1_700_000_000_000
  const service = new SliderCaptchaService({ now: () => clock })

  // 1. 生成合法的 PNG 底图与拼图块，且返回载荷中不包含 targetX
  const challenge = service.createChallenge({ targetX: 168, puzzleY: 42 })
  assert.equal(challenge.width, CAPTCHA_CANVAS_WIDTH)
  assert.equal(challenge.height, CAPTCHA_CANVAS_HEIGHT)
  assert.equal(challenge.puzzleWidth, CAPTCHA_PUZZLE_SIZE)
  assert.equal(challenge.puzzleHeight, CAPTCHA_PUZZLE_SIZE)
  assert.equal(challenge.puzzleY, 42)
  assert.equal('targetX' in challenge, false)

  const bgMeta = decodePngHeader(challenge.backgroundImage)
  const puzzleMeta = decodePngHeader(challenge.puzzleImage)
  assert.equal(bgMeta.width, CAPTCHA_CANVAS_WIDTH)
  assert.equal(bgMeta.height, CAPTCHA_CANVAS_HEIGHT)
  assert.equal(puzzleMeta.width, CAPTCHA_PUZZLE_SIZE)
  assert.equal(puzzleMeta.height, CAPTCHA_PUZZLE_SIZE)
  assert.ok(bgMeta.bytes > 2000)
  assert.ok(puzzleMeta.bytes > 400)

  // 2. 容差范围内 + 正常人类轨迹校验通过，且签发的一次性 token 只能消费一次
  const ok = service.verifyChallenge({
    captchaId: challenge.captchaId,
    x: 171, // 与 168 相差 3px，在 ±5px 容差内
    durationMs: 720,
    trail: buildHumanTrail(171, 720)
  })
  assert.equal(ok.ok, true)
  if (!ok.ok) return
  assert.ok(ok.result.captchaToken.length >= 24)
  assert.equal(service.consumePassToken(ok.result.captchaToken), true)
  // 二次消费立即失败（防重放）
  assert.equal(service.consumePassToken(ok.result.captchaToken), false)
  // 同一个 captchaId 不可重复校验
  const replay = service.verifyChallenge({
    captchaId: challenge.captchaId,
    x: 168,
    durationMs: 700,
    trail: buildHumanTrail(168, 700)
  })
  assert.equal(replay.ok, false)
  if (!replay.ok) assert.equal(replay.code, 'CAPTCHA_EXPIRED')

  // 3. 坐标偏离超出容差 → 拒绝，且原挑战作废
  const c2 = service.createChallenge({ targetX: 150, puzzleY: 36 })
  const mismatch = service.verifyChallenge({
    captchaId: c2.captchaId,
    x: 162,
    durationMs: 640,
    trail: buildHumanTrail(162, 640)
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.equal(mismatch.code, 'CAPTCHA_MISMATCH')
  const retrySame = service.verifyChallenge({
    captchaId: c2.captchaId,
    x: 150,
    durationMs: 640,
    trail: buildHumanTrail(150, 640)
  })
  assert.equal(retrySame.ok, false)
  if (!retrySame.ok) assert.equal(retrySame.code, 'CAPTCHA_EXPIRED')

  // 4. 瞬移脚本与匀速直线脚本均被行为风控拦截
  const c3 = service.createChallenge({ targetX: 160, puzzleY: 36 })
  const teleport = service.verifyChallenge({
    captchaId: c3.captchaId,
    x: 160,
    durationMs: 50,
    trail: buildHumanTrail(160, 50)
  })
  assert.equal(teleport.ok, false)
  if (!teleport.ok) assert.equal(teleport.code, 'CAPTCHA_BEHAVIOR_INVALID')

  const c4 = service.createChallenge({ targetX: 160, puzzleY: 36 })
  const linearBotTrail = Array.from({ length: 11 }, (_, i) => ({
    x: i * 16,
    y: 0,
    t: i * 50
  }))
  const linearBot = service.verifyChallenge({
    captchaId: c4.captchaId,
    x: 160,
    durationMs: 500,
    trail: linearBotTrail
  })
  assert.equal(linearBot.ok, false)
  if (!linearBot.ok) assert.equal(linearBot.code, 'CAPTCHA_BEHAVIOR_INVALID')

  // 5. 过期挑战与过期票据自动失效
  const c5 = service.createChallenge({ targetX: 180, puzzleY: 40 })
  clock += 125_000
  const expired = service.verifyChallenge({
    captchaId: c5.captchaId,
    x: 180,
    durationMs: 650,
    trail: buildHumanTrail(180, 650)
  })
  assert.equal(expired.ok, false)
  if (!expired.ok) assert.equal(expired.code, 'CAPTCHA_EXPIRED')
})

test('登录防暴破限流器：账号连续失败 5 次触发 15 分钟锁定，成功登录后清零，单 IP 超限返回重试等待时间', () => {
  let clock = 1_700_000_000_000
  const limiter = new LoginRateLimiter({
    now: () => clock,
    maxAttempts: 5,
    windowMs: 15 * 60_000,
    lockoutDurationMs: 15 * 60_000,
    ipLimits: { login: 3, captcha_challenge: 2, captcha_verify: 2 }
  })

  // 账号连续错 4 次未锁定，第 5 次锁定
  for (let i = 1; i <= 4; i++) {
    const res = limiter.recordAccountFailure('Admin')
    assert.equal(res.locked, false)
    assert.equal(res.remainingAttempts, 5 - i)
  }
  const fifth = limiter.recordAccountFailure('admin')
  assert.equal(fifth.locked, true)
  assert.equal(fifth.retryAfterSec, 900)
  assert.equal(limiter.checkAccountLockout('ADMIN').locked, true)

  // 15 分钟后自动解封
  clock += 15 * 60_000 + 1000
  assert.equal(limiter.checkAccountLockout('admin').locked, false)

  // 成功登录清空计数
  limiter.recordAccountFailure('zhangsan')
  limiter.recordAccountFailure('zhangsan')
  limiter.clearAccountFailures('zhangsan')
  const fresh = limiter.recordAccountFailure('zhangsan')
  assert.equal(fresh.remainingAttempts, 4)

  // 单 IP 滑动窗口限流
  assert.equal(limiter.consumeIpQuota('login', '1.2.3.4').allowed, true)
  assert.equal(limiter.consumeIpQuota('login', '1.2.3.4').allowed, true)
  assert.equal(limiter.consumeIpQuota('login', '1.2.3.4').allowed, true)
  const blocked = limiter.consumeIpQuota('login', '1.2.3.4')
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.retryAfterSec >= 1)

  // 其他 IP 不受影响
  assert.equal(limiter.consumeIpQuota('login', '5.6.7.8').allowed, true)
})

test('Auth 路由契约：开启验证码时前置拦截无票据/伪造票据并记录 CAPTCHA_FAILED，且支持 IP 限流与登录配置下发', async (t) => {
  const app = Fastify()
  t.after(() => app.close())
  registerErrorHandler(app)
  await registerAuthPlugin(app)

  const captchaService = new SliderCaptchaService()
  const rateLimiter = new LoginRateLimiter({
    ipLimits: { captcha_challenge: 2, captcha_verify: 5, login: 3 }
  })
  const logs = []

  await authRoutes(app, {
    captchaEnabled: true,
    captchaService,
    rateLimiter,
    writeLoginLog: async (entry) => {
      logs.push(entry)
    }
  })

  // 1. 下发登录配置
  const cfgRes = await app.inject({ method: 'GET', url: '/api/auth/login-config' })
  assert.equal(cfgRes.statusCode, 200)
  assert.deepEqual(cfgRes.json(), { captchaEnabled: true, captchaMode: 'slider' })

  // 2. 绕过前端直接调 /api/auth/login（无 captchaToken）被前置拦截且记日志
  const noTokenRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'wrong' }
  })
  assert.equal(noTokenRes.statusCode, 400)
  assert.equal(noTokenRes.json().code, 'CAPTCHA_REQUIRED')
  assert.equal(logs[0]?.failReason, 'CAPTCHA_FAILED')

  // 3. 伪造 captchaToken 被前置拦截
  const badTokenRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'wrong', captchaToken: 'forged-token' }
  })
  assert.equal(badTokenRes.statusCode, 400)
  assert.equal(badTokenRes.json().code, 'CAPTCHA_INVALID')
  assert.equal(logs[1]?.failReason, 'CAPTCHA_FAILED')

  // 4. 登录 IP 限流第 4 次触发 429 并记录 RATE_LIMITED
  await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'wrong' }
  })
  const limitedRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'wrong' }
  })
  assert.equal(limitedRes.statusCode, 429)
  assert.equal(limitedRes.json().code, 'RATE_LIMITED')
  assert.equal(logs[3]?.failReason, 'RATE_LIMITED')

  // 5. 挑战接口生成与限流
  const ch1 = await app.inject({ method: 'POST', url: '/api/auth/captcha/challenge', payload: {} })
  assert.equal(ch1.statusCode, 200)
  const ch1Json = ch1.json()
  assert.ok(ch1Json.captchaId)
  assert.ok(ch1Json.backgroundImage.startsWith('data:image/png;base64,'))

  const ch2 = await app.inject({ method: 'POST', url: '/api/auth/captcha/challenge', payload: {} })
  assert.equal(ch2.statusCode, 200)

  const ch3 = await app.inject({ method: 'POST', url: '/api/auth/captcha/challenge', payload: {} })
  assert.equal(ch3.statusCode, 429)
})
