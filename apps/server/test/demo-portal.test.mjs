import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import {
  expandPermissionDependencies,
  isValidPermissionCode
} from '../../../packages/shared/dist/index.js'
import { env } from '../src/config/env.ts'
import { encryptAssetSecret } from '../src/lib/crypto.ts'
import {
  DEMO_UNLOCK_COOKIE,
  deriveDemoAccessCodeFingerprint,
  hashDemoAccessCode,
  parseCookieHeader,
  serializeDemoCookie,
  signDemoUnlockToken,
  verifyDemoAccessCode,
  verifyDemoUnlockToken
} from '../src/modules/demo-portal/crypto.ts'
import {
  DEFAULT_DEMO_COMPANY_PROFILE,
  DEMO_SETTING_KEYS,
  parseCompanyProfile,
  parseSubLinks,
  parseValuePoints
} from '../src/modules/demo-portal/bootstrap.ts'
import { demoPortalRoutes, resetDemoUnlockRateLimit } from '../src/modules/demo-portal/routes.ts'
import { buildRequestSummary } from '../src/lib/request-meta.ts'

test('demo-portal scrypt 口令哈希与校验', () => {
  const hash = hashDemoAccessCode('gridflow-demo-2026')
  assert.ok(hash.startsWith('scrypt$'))
  assert.equal(hash.split('$').length, 3)
  assert.equal(verifyDemoAccessCode('gridflow-demo-2026', hash), true)
  assert.equal(verifyDemoAccessCode('wrong-code', hash), false)
  assert.equal(verifyDemoAccessCode('', hash), false)
  assert.equal(verifyDemoAccessCode('gridflow-demo-2026', 'invalid-hash'), false)
})

test('demo-portal 解锁会话 Token 签发、验签、口令指纹绑定与旧格式拦截', () => {
  const hashV1 = hashDemoAccessCode('old-pass-2026')
  const hashV2 = hashDemoAccessCode('new-pass-2026')
  const token = signDemoUnlockToken(hashV1, 3600)
  const payload = verifyDemoUnlockToken(token, hashV1)
  assert.ok(payload)
  assert.equal(payload.scope, 'unlock')
  assert.equal(payload.cv, deriveDemoAccessCodeFingerprint(hashV1))
  assert.ok(payload.exp > payload.iat)

  // 口令变更后，旧 token 必须立即失效
  assert.equal(verifyDemoUnlockToken(token, hashV2), null)

  // 篡改签名必须失败
  const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
  assert.equal(verifyDemoUnlockToken(tampered, hashV1), null)

  // 已过期 token 必须失败
  const expired = signDemoUnlockToken(hashV1, -10)
  assert.equal(verifyDemoUnlockToken(expired, hashV1), null)

  // 缺失 cv 指纹的旧版合法签名 token 也必须被拒绝
  const signingKey = crypto
    .createHash('sha256')
    .update(`${env.JWT_SECRET}:demo-portal-unlock-v1`, 'utf8')
    .digest()
  const now = Math.floor(Date.now() / 1000)
  const legacyBody = Buffer.from(
    JSON.stringify({ scope: 'unlock', iat: now, exp: now + 3600 }),
    'utf8'
  ).toString('base64url')
  const legacySig = crypto.createHmac('sha256', signingKey).update(legacyBody, 'utf8').digest('base64url')
  const legacyToken = `${legacyBody}.${legacySig}`
  assert.equal(verifyDemoUnlockToken(legacyToken, hashV1), null)
})

test('demo-portal Cookie 解析与序列化规范', () => {
  const header = serializeDemoCookie(DEMO_UNLOCK_COOKIE, 'abc.def', {
    maxAge: 604800,
    secure: true
  })
  assert.ok(header.includes(`${DEMO_UNLOCK_COOKIE}=abc.def`))
  assert.ok(header.includes('HttpOnly'))
  assert.ok(header.includes('SameSite=Lax'))
  assert.ok(header.includes('Secure'))
  assert.ok(header.includes('Max-Age=604800'))

  const parsed = parseCookieHeader(`foo=1; ${DEMO_UNLOCK_COOKIE}=abc.def; bar=2`)
  assert.equal(parsed[DEMO_UNLOCK_COOKIE], 'abc.def')
  assert.equal(parsed.foo, '1')
  assert.deepEqual(parseCookieHeader(undefined), {})
})

test('demo-portal JSON 字段解析具备容错能力', () => {
  const fallback = parseCompanyProfile('not-json')
  assert.equal(fallback.name, DEFAULT_DEMO_COMPANY_PROFILE.name)

  const custom = parseCompanyProfile(
    JSON.stringify({ name: '测试公司', qualifications: ['资质A', '  '], brochureUrl: 'https://a/b.pdf' })
  )
  assert.equal(custom.name, '测试公司')
  assert.deepEqual(custom.qualifications, ['资质A'])
  assert.equal(custom.brochureUrl, 'https://a/b.pdf')

  assert.deepEqual(parseValuePoints('bad'), [])
  assert.deepEqual(parseValuePoints(JSON.stringify([{ head: '标题', sub: '说明' }, { head: '', sub: '' }])), [
    { head: '标题', sub: '说明' }
  ])
  assert.deepEqual(parseSubLinks('bad'), [])
})

test('demo-portal 权限码与依赖链注册完整', () => {
  assert.equal(isValidPermissionCode('demo:portal:view'), true)
  assert.equal(isValidPermissionCode('demo:portal:manage'), true)
  const expanded = expandPermissionDependencies(['demo:portal:manage'])
  assert.ok(expanded.includes('demo:portal:view'))
  assert.ok(expanded.includes('demo:portal:manage'))
})

test('操作日志摘要不记录演示密码、口令与 Webhook 明文', () => {
  const fakeReq = {
    method: 'PUT',
    params: { code: 'core-app' },
    routeOptions: { url: '/api/demo-portal/security' },
    isMultipart: () => false,
    body: {
      newAccessCode: 'SuperSecretCode123',
      alertWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=secret'
    }
  }
  const summary = buildRequestSummary(fakeReq)
  assert.ok(summary)
  assert.ok(!summary.includes('SuperSecretCode123'))
  assert.ok(!summary.includes('access_token=secret'))
})

test('P2-7: 管理员修改演示门户访问口令后，旧解锁 Cookie 立即失效且不再泄露凭据', async () => {
  resetDemoUnlockRateLimit()
  const settings = new Map([
    [DEMO_SETTING_KEYS.ACCESS_CODE_HASH, hashDemoAccessCode('old-code-8888')],
    [DEMO_SETTING_KEYS.COMPANY_PROFILE, JSON.stringify(DEFAULT_DEMO_COMPANY_PROFILE)]
  ])
  const encryptedPwd = encryptAssetSecret('DemoPass!2026')
  const products = [
    {
      id: 1,
      code: 'core-app',
      theme: 'light',
      indexLabel: '01',
      audience: '企业',
      productName: '核心平台演示',
      thesis: '简介',
      valuePointsJson: '[]',
      pcUrl: 'https://demo.example.com',
      pcEntryUrl: 'https://demo.example.com/login',
      subLinksJson: '[]',
      tenantName: '演示租户',
      demoUsername: 'demo_admin',
      demoPasswordEnc: encryptedPwd,
      miniappName: '',
      miniappDesc: '',
      miniappQrUrl: '',
      sortOrder: 1,
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ]

  const mockPrisma = {
    demoPortalProduct: {
      findMany: async () => products
    },
    demoPortalAuditLog: {
      create: async () => ({ id: 1 })
    },
    systemSetting: {
      findUnique: async ({ where }) => {
        const val = settings.get(where.key)
        return val !== undefined ? { key: where.key, value: val } : null
      },
      upsert: async ({ where, update, create }) => {
        const nextVal = settings.has(where.key) ? update.value : create.value
        settings.set(where.key, nextVal)
        return { key: where.key, value: nextVal }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (req) => {
    req.user = { id: 1, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await demoPortalRoutes(app, mockPrisma, {
    getHealthSnapshot: async () => ({})
  })

  try {
    // 1) 使用旧口令解锁并获取 Cookie
    const unlockOld = await app.inject({
      method: 'POST',
      url: '/api/public/demo/unlock',
      payload: { code: 'old-code-8888' }
    })
    assert.equal(unlockOld.statusCode, 200)
    const oldSetCookie = String(unlockOld.headers['set-cookie'] || '')
    const oldCookiePair = oldSetCookie.split(';')[0]
    assert.ok(oldCookiePair.startsWith(`${DEMO_UNLOCK_COOKIE}=`))

    // 2) 携带旧 Cookie 可正常读取凭据
    const portalBefore = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: oldCookiePair }
    })
    assert.equal(portalBefore.statusCode, 200)
    assert.equal(portalBefore.json().unlocked, true)
    assert.equal(portalBefore.json().products[0].demoUsername, 'demo_admin')
    assert.equal(portalBefore.json().products[0].demoPassword, 'DemoPass!2026')

    // 3) 管理员修改访问口令
    const updateSec = await app.inject({
      method: 'PUT',
      url: '/api/demo-portal/security',
      payload: { newAccessCode: 'new-code-9999' }
    })
    assert.equal(updateSec.statusCode, 200)

    // 4) 再次携带旧 Cookie 请求公开门户 -> 立即失效、不返回凭据且清理旧 Cookie
    const portalAfterRotate = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: oldCookiePair }
    })
    assert.equal(portalAfterRotate.statusCode, 200)
    assert.equal(portalAfterRotate.json().unlocked, false)
    assert.equal(portalAfterRotate.json().products[0].demoUsername, undefined)
    assert.equal(portalAfterRotate.json().products[0].demoPassword, undefined)
    assert.ok(String(portalAfterRotate.headers['set-cookie'] || '').includes('Max-Age=0'))

    // 5) 使用新口令重新解锁 -> 恢复正常读取凭据
    const unlockNew = await app.inject({
      method: 'POST',
      url: '/api/public/demo/unlock',
      payload: { code: 'new-code-9999' }
    })
    assert.equal(unlockNew.statusCode, 200)
    const newCookiePair = String(unlockNew.headers['set-cookie'] || '').split(';')[0]
    const portalWithNew = await app.inject({
      method: 'GET',
      url: '/api/public/demo/portal',
      headers: { cookie: newCookiePair }
    })
    assert.equal(portalWithNew.statusCode, 200)
    assert.equal(portalWithNew.json().unlocked, true)
    assert.equal(portalWithNew.json().products[0].demoUsername, 'demo_admin')
    assert.equal(portalWithNew.json().products[0].demoPassword, 'DemoPass!2026')
  } finally {
    await app.close()
  }
})
