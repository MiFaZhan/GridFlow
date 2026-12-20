import assert from 'node:assert/strict'
import { test } from 'node:test'
import zlib from 'node:zlib'
import Fastify from 'fastify'
import {
  computeDeviceBucket,
  evaluateAppUpdateCheck,
  parseWhitelistDevices,
  serializeWhitelistDevices
} from '../src/modules/app-release/checker.ts'
import { extractWgtManifestMeta } from '../src/modules/app-release/wgt-manifest.ts'
import {
  evaluateHospitalAppUpdate,
  hospitalLatestQuerySchema,
  isHospitalCompatiblePackage
} from '../src/modules/app-release/hospital-compat.ts'
import { appReleaseRoutes } from '../src/modules/app-release/routes.ts'
import {
  ALL_PERMISSION_CODES,
  canOperateAppReleasePackageLifecycle,
  expandPermissionDependencies
} from '@proj-manager/shared'
import { resolveOperationMeta } from '../src/modules/system/operation-catalog.ts'

function makePkg(overrides = {}) {
  return {
    id: 1,
    platform: 'ALL',
    packageType: 'WGT',
    channel: 'prod',
    versionName: '1.1.0',
    versionCode: 10100,
    minNativeVersionCode: null,
    downloadUrl: 'https://obs.example.com/demo-1.1.0.wgt',
    fileName: 'demo-1.1.0.wgt',
    fileSize: 2048000,
    checksumSha256: 'a'.repeat(64),
    checksumMd5: 'b'.repeat(32),
    forceUpdate: false,
    silentUpdate: true,
    rolloutPercent: 100,
    whitelistDevicesJson: '[]',
    releaseNotes: '修复若干问题',
    status: 'PUBLISHED',
    publishedAt: new Date('2026-12-16T08:00:00.000Z'),
    ...overrides
  }
}

test('parseWhitelistDevices / serializeWhitelistDevices 去重与容错', () => {
  assert.deepEqual(parseWhitelistDevices('["dev-1", " dev-2 ", "dev-1", ""]'), ['dev-1', 'dev-2'])
  assert.deepEqual(parseWhitelistDevices('not-json'), [])
  assert.equal(serializeWhitelistDevices(['a', ' a ', 'b', '']), '["a","b"]')
})

test('基础版本比对：仅返回高于当前 versionCode 且已发布的版本', () => {
  const packages = [
    makePkg({ id: 1, versionCode: 10100, versionName: '1.1.0', status: 'PUBLISHED' }),
    makePkg({ id: 2, versionCode: 10200, versionName: '1.2.0', status: 'DRAFT' }),
    makePkg({ id: 3, versionCode: 10300, versionName: '1.3.0', status: 'ROLLED_BACK' })
  ]

  const res = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'device-001',
    packages
  })

  assert.equal(res.hasUpdate, true)
  assert.equal(res.latest?.versionCode, 10100)
  assert.equal(res.rolloutReason, 'FULL')

  const alreadyLatest = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10100,
    nativeVersionCode: 10100,
    deviceId: 'device-001',
    packages
  })
  assert.equal(alreadyLatest.hasUpdate, false)
  assert.equal(alreadyLatest.latest, null)
})

test('灰度分桶与白名单：rolloutPercent=0 仅白名单命中，灰度按设备稳定分桶', () => {
  const pkg = makePkg({
    id: 42,
    versionCode: 10500,
    versionName: '1.5.0',
    rolloutPercent: 0,
    whitelistDevicesJson: JSON.stringify(['qa-iphone-01'])
  })

  const whitelistRes = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'IOS',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'qa-iphone-01',
    packages: [pkg]
  })
  assert.equal(whitelistRes.hasUpdate, true)
  assert.equal(whitelistRes.rolloutReason, 'WHITELIST')

  const normalRes = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'IOS',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'normal-user-99',
    packages: [pkg]
  })
  assert.equal(normalRes.hasUpdate, false)

  // 确定性分桶验证
  const bucket = computeDeviceBucket('gridflow-app', 42, 'gray-device-a')
  assert.equal(bucket, computeDeviceBucket('gridflow-app', 42, 'gray-device-a'))
  const grayPkg = makePkg({ id: 42, versionCode: 10500, rolloutPercent: bucket + 1 })
  const grayHit = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'gray-device-a',
    packages: [grayPkg]
  })
  assert.equal(grayHit.hasUpdate, true)
  assert.equal(grayHit.rolloutReason, 'GRAY')
})

test('WGT 最低宿主版本校验：老基座跳过不兼容 WGT 并降级匹配 APK 整包', () => {
  const packages = [
    makePkg({
      id: 10,
      platform: 'ALL',
      packageType: 'WGT',
      versionCode: 20100,
      versionName: '2.1.0',
      minNativeVersionCode: 20000
    }),
    makePkg({
      id: 9,
      platform: 'ANDROID',
      packageType: 'APK',
      versionCode: 20000,
      versionName: '2.0.0',
      forceUpdate: true
    })
  ]

  const oldShellRes = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10500,
    nativeVersionCode: 10000,
    deviceId: 'android-old',
    packages
  })
  assert.equal(oldShellRes.hasUpdate, true)
  assert.equal(oldShellRes.latest?.packageType, 'APK')
  assert.equal(oldShellRes.latest?.versionCode, 20000)
  assert.equal(oldShellRes.nativeUpgradeRequired, true)
  assert.equal(oldShellRes.latest?.forceUpdate, true)
  assert.equal(oldShellRes.latest?.silentUpdate, false)

  const newShellRes = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 20000,
    nativeVersionCode: 20000,
    deviceId: 'android-new',
    packages
  })
  assert.equal(newShellRes.hasUpdate, true)
  assert.equal(newShellRes.latest?.packageType, 'WGT')
  assert.equal(newShellRes.latest?.versionCode, 20100)
})

test('跨版本升级聚合中间版本的 forceUpdate 强制标志', () => {
  const packages = [
    makePkg({ id: 1, versionCode: 10100, versionName: '1.1.0', forceUpdate: true, silentUpdate: false }),
    makePkg({ id: 2, versionCode: 10200, versionName: '1.2.0', forceUpdate: false, silentUpdate: true })
  ]

  const res = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'dev-x',
    packages
  })

  assert.equal(res.hasUpdate, true)
  assert.equal(res.latest?.versionCode, 10200)
  assert.equal(res.latest?.forceUpdate, true)
  assert.equal(res.latest?.silentUpdate, false)
})

test('版本发布权限码依赖链与操作日志目录登记完整', () => {
  assert.ok(ALL_PERMISSION_CODES.includes('release:app:view'))
  assert.ok(ALL_PERMISSION_CODES.includes('release:app:manage'))
  assert.deepEqual(expandPermissionDependencies(['release:app:manage']), [
    'release:app:view',
    'release:app:manage'
  ])
  assert.deepEqual(resolveOperationMeta('POST', '/api/app-release/packages/:id/publish'), {
    module: '版本发布',
    action: '发布应用版本包'
  })
  assert.deepEqual(resolveOperationMeta('POST', '/api/app-release/packages/:id/rollback'), {
    module: '版本发布',
    action: '回滚应用版本包'
  })
})

function buildSingleFileZip(fileName, content, method = 8) {
  const nameBuf = Buffer.from(fileName, 'utf8')
  const rawBuf = Buffer.from(content, 'utf8')
  const dataBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf

  const localHeader = Buffer.alloc(30 + nameBuf.length)
  localHeader.writeUInt32LE(0x04034b50, 0)
  localHeader.writeUInt16LE(20, 4)
  localHeader.writeUInt16LE(method, 8)
  localHeader.writeUInt32LE(dataBuf.length, 18)
  localHeader.writeUInt32LE(rawBuf.length, 22)
  localHeader.writeUInt16LE(nameBuf.length, 26)
  nameBuf.copy(localHeader, 30)

  const cdOffset = localHeader.length + dataBuf.length
  const cdHeader = Buffer.alloc(46 + nameBuf.length)
  cdHeader.writeUInt32LE(0x02014b50, 0)
  cdHeader.writeUInt16LE(20, 4)
  cdHeader.writeUInt16LE(20, 6)
  cdHeader.writeUInt16LE(method, 10)
  cdHeader.writeUInt32LE(dataBuf.length, 20)
  cdHeader.writeUInt32LE(rawBuf.length, 24)
  cdHeader.writeUInt16LE(nameBuf.length, 28)
  cdHeader.writeUInt32LE(0, 42)
  nameBuf.copy(cdHeader, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cdHeader.length, 12)
  eocd.writeUInt32LE(cdOffset, 16)

  return Buffer.concat([localHeader, dataBuf, cdHeader, eocd])
}

test('老宿主跳过不兼容 WGT 并降级命中应用市场 STORE 更新', () => {
  const packages = [
    makePkg({
      id: 2,
      platform: 'ANDROID',
      packageType: 'WGT',
      versionName: '1.2.1',
      versionCode: 121,
      minNativeVersionCode: 120,
      silentUpdate: true
    }),
    makePkg({
      id: 3,
      platform: 'ANDROID',
      packageType: 'STORE',
      versionName: '1.2.0',
      versionCode: 120,
      minNativeVersionCode: null,
      forceUpdate: true,
      silentUpdate: false,
      downloadUrl: 'https://appgallery.huawei.com/app/C123456',
      fileSize: 0,
      checksumSha256: null,
      releaseNotes: '请前往应用市场升级主包'
    })
  ]

  const res = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 101,
    nativeVersionCode: 101,
    deviceId: 'android-001',
    packages
  })
  assert.equal(res.hasUpdate, true)
  assert.equal(res.nativeUpgradeRequired, true)
  assert.equal(res.latest?.packageType, 'STORE')
  assert.equal(res.latest?.downloadUrl, 'https://appgallery.huawei.com/app/C123456')
  assert.equal(res.latest?.forceUpdate, true)
  assert.equal(res.latest?.silentUpdate, false)
})

test('WGT manifest.json 解析器支持 Deflate/Stored 压缩与带注释 JSON，损坏文件安全返回 null', () => {
  const manifestText = `\uFEFF// UniApp manifest
{
  "id": "__UNI__DEMO001",
  "name": "智能化设备管理",
  "version": {
    "name": "1.0.2",
    "code": "102"
  }
}`
  const deflateZip = buildSingleFileZip('manifest.json', manifestText, 8)
  assert.deepEqual(extractWgtManifestMeta(deflateZip), {
    uniAppId: '__UNI__DEMO001',
    appName: '智能化设备管理',
    versionName: '1.0.2',
    versionCode: 102
  })

  const storedZip = buildSingleFileZip('./manifest.json', manifestText, 0)
  assert.equal(extractWgtManifestMeta(storedZip)?.versionCode, 102)

  assert.equal(extractWgtManifestMeta(Buffer.from('not-a-zip')), null)
})

test('hospital-app 兼容层：入参校验与 WGT 静默更新/最低基座兜底', () => {
  const parsed = hospitalLatestQuerySchema.safeParse({
    platform: 'android',
    appId: '__UNI__DEMO001',
    nativeVersionName: '1.0.2',
    nativeVersionCode: '102',
    resourceVersionName: '1.0.2',
    resourceVersionCode: '102'
  })
  assert.equal(parsed.success, true)
  assert.equal(parsed.data.platform, 'ANDROID')
  assert.equal(parsed.data.nativeVersionCode, 102)
  assert.equal(parsed.data.resourceVersionCode, 102)

  const res = evaluateHospitalAppUpdate({
    appKey: 'hospital-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 102,
    resourceVersionCode: 102,
    packages: [
      makePkg({
        id: 201,
        packageType: 'WGT',
        versionName: '1.0.3',
        versionCode: 103,
        minNativeVersionCode: null,
        downloadUrl: 'https://obs.example.com/app/1.0.3.wgt',
        fileSize: 123456,
        checksumSha256: 'c'.repeat(64),
        forceUpdate: false,
        silentUpdate: true,
        releaseNotes: '修复扫码问题'
      })
    ]
  })

  assert.deepEqual(res, {
    hasUpdate: true,
    updateType: 'wgt',
    versionName: '1.0.3',
    versionCode: '103',
    minNativeVersionCode: '1',
    forceUpdate: false,
    silentUpdate: true,
    packageUrl: 'https://obs.example.com/app/1.0.3.wgt',
    packageSize: 123456,
    sha256: 'c'.repeat(64),
    storeUrl: '',
    packageName: 'com.example.app',
    releaseNotes: '修复扫码问题'
  })
})

test('hospital-app 兼容层：跨基座降级到 STORE、可选/强制 storeUrl 与坏包过滤', () => {
  // 1) 不满足 hospital-app 校验的包（相对代理路径、缺 sha256、强制 STORE 缺 https）会被自动过滤
  assert.equal(
    isHospitalCompatiblePackage(
      makePkg({ downloadUrl: '/api/storage/obs/file?cid=1&key=a.wgt', checksumSha256: 'a'.repeat(64) })
    ),
    false
  )
  assert.equal(
    isHospitalCompatiblePackage(
      makePkg({ downloadUrl: 'https://obs.example.com/a.wgt', checksumSha256: null })
    ),
    false
  )
  assert.equal(
    isHospitalCompatiblePackage(
      makePkg({ packageType: 'STORE', forceUpdate: false, downloadUrl: '', fileSize: 0, checksumSha256: null })
    ),
    true
  )
  assert.equal(
    isHospitalCompatiblePackage(
      makePkg({ packageType: 'STORE', forceUpdate: true, downloadUrl: 'market://details?id=com.a', fileSize: 0, checksumSha256: null })
    ),
    false
  )

  // 2) 老基座 102 跳过 minNative=110 的 WGT(111)，自动降级命中可选 STORE(110)，market:// 映射为空 storeUrl
  const storeFallback = evaluateHospitalAppUpdate({
    appKey: 'hospital-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 102,
    resourceVersionCode: 105,
    packages: [
      makePkg({
        id: 301,
        packageType: 'WGT',
        versionName: '1.1.1',
        versionCode: 111,
        minNativeVersionCode: 110,
        downloadUrl: 'https://obs.example.com/1.1.1.wgt',
        fileSize: 512000,
        checksumSha256: 'd'.repeat(64)
      }),
      makePkg({
        id: 302,
        platform: 'ANDROID',
        packageType: 'STORE',
        versionName: '1.1.0',
        versionCode: 110,
        downloadUrl: 'market://details?id=com.example.app',
        fileSize: 0,
        checksumSha256: null,
        forceUpdate: false,
        silentUpdate: false,
        releaseNotes: '请前往应用市场更新'
      })
    ]
  })
  assert.equal(storeFallback.hasUpdate, true)
  assert.equal(storeFallback.updateType, 'store')
  assert.equal(storeFallback.versionCode, '110')
  assert.equal(storeFallback.storeUrl, '')
  assert.equal(storeFallback.packageUrl, '')
  assert.equal(storeFallback.packageName, 'com.example.app')

  // 3) 若中间存在强制更新导致可选无 https storeUrl 的 STORE 被聚合为强制更新，自动跳过该 STORE 回退到 APK
  const aggregatedStoreFallback = evaluateHospitalAppUpdate({
    appKey: 'hospital-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 102,
    resourceVersionCode: 102,
    packages: [
      makePkg({
        id: 401,
        platform: 'ANDROID',
        packageType: 'STORE',
        versionName: '1.2.0',
        versionCode: 120,
        downloadUrl: '',
        fileSize: 0,
        checksumSha256: null,
        forceUpdate: false,
        silentUpdate: false
      }),
      makePkg({
        id: 402,
        platform: 'ANDROID',
        packageType: 'APK',
        versionName: '1.1.5',
        versionCode: 115,
        downloadUrl: 'https://obs.example.com/1.1.5.apk',
        fileSize: 40960000,
        checksumSha256: 'e'.repeat(64),
        forceUpdate: true,
        silentUpdate: false
      })
    ]
  })
  assert.equal(aggregatedStoreFallback.hasUpdate, true)
  assert.equal(aggregatedStoreFallback.updateType, 'apk')
  assert.equal(aggregatedStoreFallback.versionCode, '115')
  assert.equal(aggregatedStoreFallback.forceUpdate, true)
})

test('版本包发布/停用/删除权限与状态流转：仅 admin 可操作，仅停用状态可删除', async () => {
  assert.equal(canOperateAppReleasePackageLifecycle('admin'), true)
  assert.equal(canOperateAppReleasePackageLifecycle('ADMIN'), true)
  assert.equal(canOperateAppReleasePackageLifecycle('member'), false)
  assert.equal(canOperateAppReleasePackageLifecycle(null), false)

  assert.deepEqual(resolveOperationMeta('POST', '/api/app-release/packages/:id/disable'), {
    module: '版本发布',
    action: '停用应用版本包'
  })

  // 已停用包不会被检查更新命中
  const checkRes = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 10000,
    nativeVersionCode: 10000,
    deviceId: 'device-001',
    packages: [makePkg({ id: 99, versionCode: 10900, status: 'DISABLED' })]
  })
  assert.equal(checkRes.hasUpdate, false)

  // 路由级校验：权限与状态机
  let currentUser = { id: 1, username: 'member', realName: '普通成员', role: 'MEMBER' }
  const pkgRow = {
    id: 10,
    appId: 1,
    platform: 'ALL',
    packageType: 'WGT',
    channel: 'prod',
    versionName: '1.0.2',
    versionCode: 102,
    minNativeVersionCode: null,
    downloadUrl: 'https://obs.example.com/1.0.2.wgt',
    fileKey: 'app-releases/1.0.2.wgt',
    fileName: '1.0.2.wgt',
    fileSize: 1024,
    checksumSha256: 'a'.repeat(64),
    checksumMd5: 'b'.repeat(32),
    forceUpdate: false,
    silentUpdate: true,
    rolloutPercent: 100,
    whitelistDevicesJson: '[]',
    releaseNotes: 'test',
    status: 'PUBLISHED',
    downloadCount: 0,
    publishedAt: new Date('2026-12-17T02:00:00.000Z'),
    createdAt: new Date('2026-12-17T02:00:00.000Z'),
    updatedAt: new Date('2026-12-17T02:00:00.000Z'),
    app: { appKey: 'gridflow-app', name: '示例移动应用' },
    publishedBy: { realName: '管理员' },
    createdBy: { realName: '管理员' }
  }
  let deleted = false

  const mockPrisma = {
    appReleasePackage: {
      findUnique: async ({ where }) => (!deleted && where.id === pkgRow.id ? { ...pkgRow } : null),
      update: async ({ where, data }) => {
        assert.equal(where.id, pkgRow.id)
        Object.assign(pkgRow, data)
        return { ...pkgRow }
      },
      delete: async ({ where }) => {
        assert.equal(where.id, pkgRow.id)
        deleted = true
        return { ...pkgRow }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = currentUser
  })
  await appReleaseRoutes(app, mockPrisma)

  try {
    // 非 admin 账号调用发布、停用、删除均被 403 拒绝
    const adminDisable = await app.inject({ method: 'POST', url: '/api/app-release/packages/10/disable' })
    assert.equal(adminDisable.statusCode, 403)
    const adminPublish = await app.inject({ method: 'POST', url: '/api/app-release/packages/10/publish' })
    assert.equal(adminPublish.statusCode, 403)
    const adminDelete = await app.inject({ method: 'DELETE', url: '/api/app-release/packages/10' })
    assert.equal(adminDelete.statusCode, 403)

    // 切换为 admin 账号
    currentUser = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }

    // 已发布状态下不能直接删除（409）
    const delPublished = await app.inject({ method: 'DELETE', url: '/api/app-release/packages/10' })
    assert.equal(delPublished.statusCode, 409)

    // 停用版本包 -> 状态变为 DISABLED
    const disableRes = await app.inject({ method: 'POST', url: '/api/app-release/packages/10/disable' })
    assert.equal(disableRes.statusCode, 200)
    assert.equal(disableRes.json().item.status, 'DISABLED')

    // 重复停用 -> 400
    const disableAgain = await app.inject({ method: 'POST', url: '/api/app-release/packages/10/disable' })
    assert.equal(disableAgain.statusCode, 400)

    // 从停用重新发布 -> 状态变为 PUBLISHED
    const publishRes = await app.inject({ method: 'POST', url: '/api/app-release/packages/10/publish' })
    assert.equal(publishRes.statusCode, 200)
    assert.equal(publishRes.json().item.status, 'PUBLISHED')

    // 再次停用后即可删除 -> 200
    const disableBeforeDel = await app.inject({ method: 'POST', url: '/api/app-release/packages/10/disable' })
    assert.equal(disableBeforeDel.statusCode, 200)
    const delDisabled = await app.inject({ method: 'DELETE', url: '/api/app-release/packages/10' })
    assert.equal(delDisabled.statusCode, 200)
    assert.equal(deleted, true)
  } finally {
    await app.close()
  }
})

test('STORE 包最低宿主版本码校验、持久化与兼容层响应', async () => {
  const packages = [
    {
      id: 50,
      appId: 1,
      platform: 'ANDROID',
      packageType: 'STORE',
      channel: 'prod',
      versionName: '1.5.0',
      versionCode: 150,
      minNativeVersionCode: null,
      downloadUrl: '',
      fileKey: null,
      fileName: null,
      fileSize: 0,
      checksumSha256: null,
      checksumMd5: null,
      forceUpdate: false,
      silentUpdate: false,
      rolloutPercent: 100,
      whitelistDevicesJson: '[]',
      releaseNotes: '历史 STORE 包',
      status: 'PUBLISHED',
      downloadCount: 0,
      publishedAt: new Date('2026-12-17T02:00:00.000Z'),
      createdAt: new Date('2026-12-17T02:00:00.000Z'),
      updatedAt: new Date('2026-12-17T02:00:00.000Z'),
      app: { appKey: 'gridflow-app', name: '示例移动应用' },
      publishedBy: { realName: '管理员' },
      createdBy: { realName: '管理员' }
    }
  ]
  let nextId = 51

  const mockPrisma = {
    appReleaseApplication: {
      findUnique: async ({ where }) => (where.id === 1 ? { id: 1, appKey: 'gridflow-app', name: '示例移动应用' } : null)
    },
    appReleasePackage: {
      findFirst: async ({ where }) =>
        packages.find(
          (p) =>
            (where.id?.not === undefined || p.id !== where.id.not) &&
            p.appId === where.appId &&
            p.platform === where.platform &&
            p.packageType === where.packageType &&
            p.channel === where.channel &&
            p.versionCode === where.versionCode
        ) ?? null,
      findUnique: async ({ where }) => {
        const found = packages.find((p) => p.id === where.id)
        return found ? { ...found } : null
      },
      create: async ({ data }) => {
        const row = {
          id: nextId++,
          ...data,
          downloadCount: 0,
          createdAt: new Date('2026-12-17T03:00:00.000Z'),
          updatedAt: new Date('2026-12-17T03:00:00.000Z'),
          app: { appKey: 'gridflow-app', name: '示例移动应用' },
          publishedBy: data.publishedById ? { realName: '管理员' } : null,
          createdBy: { realName: '管理员' }
        }
        packages.push(row)
        return { ...row }
      },
      update: async ({ where, data }) => {
        const idx = packages.findIndex((p) => p.id === where.id)
        assert.notEqual(idx, -1)
        Object.assign(packages[idx], data, { updatedAt: new Date('2026-12-17T03:10:00.000Z') })
        return { ...packages[idx] }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await appReleaseRoutes(app, mockPrisma)

  try {
    // 1) POST STORE 缺少 minNativeVersionCode -> 400
    const missingMinRes = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages',
      payload: {
        appId: 1,
        platform: 'ANDROID',
        packageType: 'STORE',
        channel: 'prod',
        versionName: '1.6.0',
        versionCode: 160
      }
    })
    assert.equal(missingMinRes.statusCode, 400)

    // 2) POST STORE 传入 minNativeVersionCode -> 201 且持久化
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages',
      payload: {
        appId: 1,
        platform: 'ANDROID',
        packageType: 'STORE',
        channel: 'prod',
        versionName: '1.6.0',
        versionCode: 160,
        minNativeVersionCode: 158
      }
    })
    assert.equal(createRes.statusCode, 201)
    assert.equal(createRes.json().item.minNativeVersionCode, 158)
    const createdId = createRes.json().item.id

    // 3) PATCH STORE 清空 minNativeVersionCode -> 400
    const clearMinRes = await app.inject({
      method: 'PATCH',
      url: `/api/app-release/packages/${createdId}`,
      payload: { minNativeVersionCode: null }
    })
    assert.equal(clearMinRes.statusCode, 400)

    // 4) PATCH STORE 更新 minNativeVersionCode -> 200
    const updateMinRes = await app.inject({
      method: 'PATCH',
      url: `/api/app-release/packages/${createdId}`,
      payload: { minNativeVersionCode: 159 }
    })
    assert.equal(updateMinRes.statusCode, 200)
    assert.equal(updateMinRes.json().item.minNativeVersionCode, 159)

    // 5) 历史 STORE（minNativeVersionCode=null）仅调灰度仍可通过 PATCH -> 200
    const legacyRolloutRes = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/50',
      payload: { rolloutPercent: 50 }
    })
    assert.equal(legacyRolloutRes.statusCode, 200)
    assert.equal(legacyRolloutRes.json().item.rolloutPercent, 50)
    assert.equal(legacyRolloutRes.json().item.minNativeVersionCode, null)
  } finally {
    await app.close()
  }

  // 6) evaluateHospitalAppUpdate：显式设置返回 minNativeVersionCode，为 null 时回退 versionCode
  const withExplicitMin = evaluateHospitalAppUpdate({
    appKey: 'hospital-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 100,
    resourceVersionCode: 100,
    packages: [
      makePkg({
        id: 601,
        platform: 'ANDROID',
        packageType: 'STORE',
        versionName: '1.6.0',
        versionCode: 160,
        minNativeVersionCode: 158,
        downloadUrl: '',
        fileSize: 0,
        checksumSha256: null
      })
    ]
  })
  assert.equal(withExplicitMin.hasUpdate, true)
  assert.equal(withExplicitMin.minNativeVersionCode, '158')

  const withFallbackMin = evaluateHospitalAppUpdate({
    appKey: 'hospital-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 100,
    resourceVersionCode: 100,
    packages: [
      makePkg({
        id: 602,
        platform: 'ANDROID',
        packageType: 'STORE',
        versionName: '1.5.0',
        versionCode: 150,
        minNativeVersionCode: null,
        downloadUrl: '',
        fileSize: 0,
        checksumSha256: null
      })
    ]
  })
  assert.equal(withFallbackMin.hasUpdate, true)
  assert.equal(withFallbackMin.minNativeVersionCode, '150')
})

test('两阶段更新决策：先查更高原生包（STORE/APK），再查兼容 WGT', () => {
  // 1) 1.0.5(STORE) + 1.0.6(WGT, minNativeVersionCode=null)
  const storeAndWgt = [
    makePkg({
      id: 701,
      platform: 'ANDROID',
      packageType: 'STORE',
      versionName: '1.0.5',
      versionCode: 105,
      minNativeVersionCode: 105,
      downloadUrl: '',
      fileSize: 0,
      checksumSha256: null,
      forceUpdate: false,
      silentUpdate: false,
      releaseNotes: '应用市场升级基座'
    }),
    makePkg({
      id: 702,
      platform: 'ALL',
      packageType: 'WGT',
      versionName: '1.0.6',
      versionCode: 106,
      minNativeVersionCode: null,
      downloadUrl: 'https://obs.example.com/1.0.6.wgt',
      fileSize: 2048000,
      checksumSha256: 'f'.repeat(64),
      forceUpdate: false,
      silentUpdate: false,
      releaseNotes: '最新热更新'
    })
  ]

  // 1a) native=101, resource=104：先命中 1.0.5 STORE（而非直接拉取 1.0.6 WGT）
  const checkFrom101 = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 104,
    nativeVersionCode: 101,
    deviceId: 'device-001',
    packages: storeAndWgt
  })
  assert.equal(checkFrom101.hasUpdate, true)
  assert.equal(checkFrom101.nativeUpgradeRequired, true)
  assert.equal(checkFrom101.latest?.packageType, 'STORE')
  assert.equal(checkFrom101.latest?.versionCode, 105)

  const hospitalFrom101 = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 101,
    resourceVersionCode: 104,
    packages: storeAndWgt
  })
  assert.equal(hospitalFrom101.hasUpdate, true)
  assert.equal(hospitalFrom101.updateType, 'store')
  assert.equal(hospitalFrom101.versionCode, '105')

  // 1b) native=101, resource=106（资源版本已高于 1.0.5，但原生基座仍低于 1.0.5）：仍先命中 1.0.5 STORE
  const checkResHigh = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 106,
    nativeVersionCode: 101,
    deviceId: 'device-001',
    packages: storeAndWgt
  })
  assert.equal(checkResHigh.hasUpdate, true)
  assert.equal(checkResHigh.nativeUpgradeRequired, true)
  assert.equal(checkResHigh.latest?.packageType, 'STORE')
  assert.equal(checkResHigh.latest?.versionCode, 105)

  const hospitalResHigh = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 101,
    resourceVersionCode: 106,
    packages: storeAndWgt
  })
  assert.equal(hospitalResHigh.hasUpdate, true)
  assert.equal(hospitalResHigh.updateType, 'store')
  assert.equal(hospitalResHigh.versionCode, '105')

  // 1c) native=105, resource=105（基座已升级到 1.0.5）：此时命中 1.0.6 WGT
  const checkAfterNativeUpgrade = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 105,
    nativeVersionCode: 105,
    deviceId: 'device-001',
    packages: storeAndWgt
  })
  assert.equal(checkAfterNativeUpgrade.hasUpdate, true)
  assert.equal(checkAfterNativeUpgrade.nativeUpgradeRequired, false)
  assert.equal(checkAfterNativeUpgrade.latest?.packageType, 'WGT')
  assert.equal(checkAfterNativeUpgrade.latest?.versionCode, 106)

  const hospitalAfterNativeUpgrade = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 105,
    resourceVersionCode: 105,
    packages: storeAndWgt
  })
  assert.equal(hospitalAfterNativeUpgrade.hasUpdate, true)
  assert.equal(hospitalAfterNativeUpgrade.updateType, 'wgt')
  assert.equal(hospitalAfterNativeUpgrade.versionCode, '106')

  // 2) 1.0.5(APK) + 1.0.6(WGT, minNativeVersionCode=null)：native=104, resource=104 优先返回 1.0.5 APK
  const apkAndWgt = [
    makePkg({
      id: 703,
      platform: 'ANDROID',
      packageType: 'APK',
      versionName: '1.0.5',
      versionCode: 105,
      minNativeVersionCode: 105,
      downloadUrl: 'https://obs.example.com/1.0.5.apk',
      fileSize: 30720000,
      checksumSha256: 'e'.repeat(64),
      forceUpdate: false,
      silentUpdate: false
    }),
    storeAndWgt[1]
  ]
  const apkRes = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 104,
    resourceVersionCode: 104,
    packages: apkAndWgt
  })
  assert.equal(apkRes.hasUpdate, true)
  assert.equal(apkRes.updateType, 'apk')
  assert.equal(apkRes.versionCode, '105')

  // 3) 同版本号同时存在 STORE 与 APK 时优先返回 STORE
  const sameVersionNative = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '智能化设备管理',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 104,
    nativeVersionCode: 104,
    deviceId: 'device-001',
    packages: [apkAndWgt[0], storeAndWgt[0]]
  })
  assert.equal(sameVersionNative.hasUpdate, true)
  assert.equal(sameVersionNative.latest?.packageType, 'STORE')
  assert.equal(sameVersionNative.latest?.versionCode, 105)
})

test('P1-4 & P1-5 & P1-6 & P1-7: app-release 立即发布鉴权、已发布包编辑防越权与竞态、删应用防级联、跨字段重名及确定性公开检查', async () => {
  const apps = [
    {
      id: 1,
      appKey: 'gridflow-app',
      uniAppId: 'HOSP-UNI-111',
      packageName: 'com.example.a',
      name: '应用A',
      description: '',
      projectId: null,
      status: 'ACTIVE',
      remark: null,
      createdAt: new Date('2026-12-17T00:00:00Z'),
      updatedAt: new Date('2026-12-17T00:00:00Z'),
      project: null
    },
    {
      id: 2,
      appKey: 'hosp-app-b',
      uniAppId: 'custom-uni-b',
      packageName: 'com.example.b',
      name: '应用B',
      description: '',
      projectId: null,
      status: 'ACTIVE',
      remark: null,
      createdAt: new Date('2026-12-17T00:00:00Z'),
      updatedAt: new Date('2026-12-17T00:00:00Z'),
      project: null
    }
  ]
  const packages = [
    {
      id: 101,
      appId: 1,
      platform: 'ANDROID',
      packageType: 'WGT',
      channel: 'prod',
      versionName: '1.0.0',
      versionCode: 100,
      minNativeVersionCode: null,
      downloadUrl: 'https://obs.example.com/100.wgt',
      fileKey: null,
      fileName: '100.wgt',
      fileSize: 1024,
      checksumSha256: 'a'.repeat(64),
      checksumMd5: 'b'.repeat(32),
      forceUpdate: false,
      silentUpdate: true,
      rolloutPercent: 100,
      whitelistDevicesJson: '[]',
      releaseNotes: '初始发布',
      status: 'PUBLISHED',
      downloadCount: 0,
      publishedAt: new Date('2026-12-17T01:00:00Z'),
      createdAt: new Date('2026-12-17T01:00:00Z'),
      updatedAt: new Date('2026-12-17T01:00:00Z'),
      app: { appKey: 'gridflow-app', name: '应用A' },
      publishedBy: { realName: '管理员' },
      createdBy: { realName: '管理员' }
    },
    {
      id: 102,
      appId: 2,
      platform: 'ANDROID',
      packageType: 'WGT',
      channel: 'prod',
      versionName: '1.0.0',
      versionCode: 100,
      minNativeVersionCode: null,
      downloadUrl: 'https://obs.example.com/b-100.wgt',
      fileKey: null,
      fileName: 'b-100.wgt',
      fileSize: 1024,
      checksumSha256: 'c'.repeat(64),
      checksumMd5: 'd'.repeat(32),
      forceUpdate: false,
      silentUpdate: true,
      rolloutPercent: 100,
      whitelistDevicesJson: '[]',
      releaseNotes: '草稿包',
      status: 'DRAFT',
      downloadCount: 0,
      publishedAt: null,
      createdAt: new Date('2026-12-17T01:00:00Z'),
      updatedAt: new Date('2026-12-17T01:00:00Z'),
      app: { appKey: '__uni__aaa222', name: '应用B' },
      publishedBy: null,
      createdBy: { realName: '管理员' }
    }
  ]

  let nextAppId = 3
  let nextPkgId = 103
  let currentUser = { id: 1, username: 'member', realName: '普通成员', role: 'MEMBER' }
  let simulateConcurrentPublishOnUpdateMany = false

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    appReleaseApplication: {
      findMany: async ({ where } = {}) => {
        if (!where?.OR) return apps.map((a) => ({ ...a }))
        const filtered = apps.filter((a) =>
          where.OR.some((cond) => {
            if (cond.appKey !== undefined && a.appKey.toLowerCase() === String(cond.appKey).toLowerCase()) {
              return true
            }
            if (
              cond.uniAppId !== undefined &&
              a.uniAppId &&
              a.uniAppId.toLowerCase() === String(cond.uniAppId).toLowerCase()
            ) {
              return true
            }
            return false
          })
        )
        return filtered.map((a) => ({
          ...a,
          packages: packages.filter((p) => p.appId === a.id && p.status === 'PUBLISHED')
        }))
      },
      findUnique: async ({ where }) => apps.find((a) => a.id === where.id) ?? null,
      create: async ({ data }) => {
        const created = {
          id: nextAppId++,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
          project: null
        }
        apps.push(created)
        return { ...created }
      },
      update: async ({ where, data }) => {
        const target = apps.find((a) => a.id === where.id)
        Object.assign(target, data, { updatedAt: new Date() })
        return { ...target }
      },
      delete: async ({ where }) => {
        const idx = apps.findIndex((a) => a.id === where.id)
        if (idx >= 0) apps.splice(idx, 1)
        return { id: where.id }
      }
    },
    appReleasePackage: {
      count: async ({ where }) => packages.filter((p) => p.appId === where.appId).length,
      findUnique: async ({ where }) => {
        const found = packages.find((p) => p.id === where.id)
        return found ? { ...found } : null
      },
      findFirst: async ({ where }) =>
        packages.find(
          (p) =>
            (where.id?.not === undefined || p.id !== where.id.not) &&
            p.appId === where.appId &&
            p.platform === where.platform &&
            p.packageType === where.packageType &&
            p.channel === where.channel &&
            p.versionCode === where.versionCode
        ) ?? null,
      create: async ({ data }) => {
        const appRow = apps.find((a) => a.id === data.appId)
        const created = {
          id: nextPkgId++,
          ...data,
          downloadCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          app: { appKey: appRow.appKey, name: appRow.name },
          publishedBy: data.publishedById ? { realName: currentUser.realName } : null,
          createdBy: { realName: currentUser.realName }
        }
        packages.push(created)
        return { ...created }
      },
      update: async ({ where, data }) => {
        const target = packages.find((p) => p.id === where.id)
        Object.assign(target, data, { updatedAt: new Date() })
        return { ...target }
      },
      updateMany: async ({ where, data }) => {
        if (simulateConcurrentPublishOnUpdateMany) {
          const target = packages.find((p) => p.id === where.id)
          if (target) {
            target.status = 'PUBLISHED'
            target.publishedAt = new Date()
          }
        }
        const matched = packages.filter((p) => {
          if (p.id !== where.id) return false
          if (typeof where.status === 'string' && p.status !== where.status) return false
          if (where.status?.not !== undefined && p.status === where.status.not) return false
          if (where.publishedAt === null && p.publishedAt !== null) return false
          return true
        })
        for (const row of matched) {
          Object.assign(row, data, { updatedAt: new Date() })
        }
        return { count: matched.length }
      },
      deleteMany: async ({ where }) => {
        let count = 0
        for (let i = packages.length - 1; i >= 0; i--) {
          const p = packages[i]
          if (p.id !== where.id) continue
          if (typeof where.status === 'string' && p.status !== where.status) continue
          packages.splice(i, 1)
          count++
        }
        return { count }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = currentUser
  })
  await appReleaseRoutes(app, mockPrisma)

  try {
    // ---- P1-4: publishImmediately 鉴权与 URL 校验 ----
    const beforeCount = packages.length
    const nonLifecycleImmediate = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages',
      payload: {
        appId: 1,
        platform: 'ANDROID',
        packageType: 'WGT',
        channel: 'prod',
        versionName: '1.1.0',
        versionCode: 110,
        downloadUrl: 'https://obs.example.com/110.wgt',
        publishImmediately: true
      }
    })
    assert.equal(nonLifecycleImmediate.statusCode, 403)
    assert.equal(packages.length, beforeCount, '无权限立即发布不得入库')

    // 专人传非法 URL 立即发布 -> 400
    currentUser = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
    const badUrlImmediate = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages',
      payload: {
        appId: 1,
        platform: 'ANDROID',
        packageType: 'STORE',
        channel: 'prod',
        versionName: '1.2.0',
        versionCode: 120,
        minNativeVersionCode: 120,
        forceUpdate: true,
        downloadUrl: '',
        publishImmediately: true
      }
    })
    assert.equal(badUrlImmediate.statusCode, 400)

    // 专人合法立即发布 -> 201 PUBLISHED
    const okImmediate = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages',
      payload: {
        appId: 1,
        platform: 'ANDROID',
        packageType: 'WGT',
        channel: 'prod',
        versionName: '1.1.0',
        versionCode: 110,
        downloadUrl: 'https://obs.example.com/110.wgt',
        publishImmediately: true
      }
    })
    assert.equal(okImmediate.statusCode, 201)
    assert.equal(okImmediate.json().item.status, 'PUBLISHED')

    // ---- P1-5: 普通管理员不可编辑已发布包 + 并发发布状态条件保护 ----
    currentUser = { id: 1, username: 'member', realName: '普通成员', role: 'MEMBER' }
    const adminEditPublished = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/101',
      payload: { downloadUrl: 'https://evil.example.com/fake.wgt', forceUpdate: true }
    })
    assert.equal(adminEditPublished.statusCode, 403)
    assert.equal(packages.find((p) => p.id === 101).downloadUrl, 'https://obs.example.com/100.wgt')

    // 普通管理员编辑草稿包 -> 200
    const adminEditDraft = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/102',
      payload: { releaseNotes: '普通管理员修改草稿说明' }
    })
    assert.equal(adminEditDraft.statusCode, 200)
    assert.equal(adminEditDraft.json().item.releaseNotes, '普通管理员修改草稿说明')

    // 模拟竞态：草稿包在 updateMany 前瞬间被发布 -> 409 拦截
    simulateConcurrentPublishOnUpdateMany = true
    const raceEdit = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/102',
      payload: { releaseNotes: '竞态覆盖' }
    })
    simulateConcurrentPublishOnUpdateMany = false
    assert.equal(raceEdit.statusCode, 409)
    // 恢复 102 为 DISABLED 用于后续删应用测试
    packages.find((p) => p.id === 102).status = 'DISABLED'

    // ---- P1-6: 删除应用必须校验专人权限且任意状态包存在均拒删 ----
    const adminDelApp = await app.inject({ method: 'DELETE', url: '/api/app-release/apps/2' })
    assert.equal(adminDelApp.statusCode, 403)

    currentUser = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
    // 应用 2 下仅有 DISABLED 包（无 PUBLISHED 包） -> 409 拒绝删除且包完好
    const delWithDisabled = await app.inject({ method: 'DELETE', url: '/api/app-release/apps/2' })
    assert.equal(delWithDisabled.statusCode, 409)
    assert.ok(packages.some((p) => p.id === 102))

    // 改为 DRAFT 包 -> 同样 409 拒绝删除
    packages.find((p) => p.id === 102).status = 'DRAFT'
    const delWithDraft = await app.inject({ method: 'DELETE', url: '/api/app-release/apps/2' })
    assert.equal(delWithDraft.statusCode, 409)

    // 应用 1 下有 PUBLISHED 包 -> 409 拒绝删除
    const delWithPublished = await app.inject({ method: 'DELETE', url: '/api/app-release/apps/1' })
    assert.equal(delWithPublished.statusCode, 409)

    // 新建空应用后可正常删除
    const emptyAppRes = await app.inject({
      method: 'POST',
      url: '/api/app-release/apps',
      payload: { appKey: 'empty-temp-app', name: '临时空应用' }
    })
    assert.equal(emptyAppRes.statusCode, 201)
    const emptyAppId = emptyAppRes.json().item.id
    const delEmpty = await app.inject({ method: 'DELETE', url: `/api/app-release/apps/${emptyAppId}` })
    assert.equal(delEmpty.statusCode, 200)

    // ---- P1-7: appKey 与 uniAppId 跨字段重名拦截 + 历史冲突确定性路由 ----
    const crossCreate1 = await app.inject({
      method: 'POST',
      url: '/api/app-release/apps',
      payload: { appKey: 'hosp-uni-111', name: '碰撞应用1' }
    })
    assert.equal(crossCreate1.statusCode, 409)

    const crossCreate2 = await app.inject({
      method: 'POST',
      url: '/api/app-release/apps',
      payload: { appKey: 'unique-key-x', uniAppId: 'GRIDFLOW-APP', name: '碰撞应用2' }
    })
    assert.equal(crossCreate2.statusCode, 409)

    const crossPatch1 = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/apps/2',
      payload: { appKey: 'hosp-uni-111' }
    })
    assert.equal(crossPatch1.statusCode, 409)

    const crossPatch2 = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/apps/2',
      payload: { uniAppId: 'GRIDFLOW-APP' }
    })
    assert.equal(crossPatch2.statusCode, 409)

    // 模拟历史脏数据跨字段冲突：App 10 appKey='shared-key', App 11 uniAppId='SHARED-KEY'
    apps.push(
      {
        id: 10,
        appKey: 'shared-key',
        uniAppId: '__UNI__TEN',
        packageName: 'com.ten',
        name: 'App10',
        description: '',
        projectId: null,
        status: 'ACTIVE',
        remark: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        project: null
      },
      {
        id: 11,
        appKey: 'app-eleven',
        uniAppId: 'SHARED-KEY',
        packageName: 'com.eleven',
        name: 'App11',
        description: '',
        projectId: null,
        status: 'ACTIVE',
        remark: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        project: null
      }
    )
    packages.push(
      makePkg({
        id: 210,
        appId: 10,
        platform: 'ANDROID',
        packageType: 'WGT',
        versionName: '10.0.0',
        versionCode: 200,
        downloadUrl: 'https://obs.example.com/app10.wgt',
        fileSize: 1000,
        checksumSha256: '1'.repeat(64)
      }),
      makePkg({
        id: 211,
        appId: 11,
        platform: 'ANDROID',
        packageType: 'WGT',
        versionName: '11.0.0',
        versionCode: 300,
        downloadUrl: 'https://obs.example.com/app11.wgt',
        fileSize: 1000,
        checksumSha256: '2'.repeat(64)
      })
    )

    // 通用 /check?appKey=shared-key 遇到历史跨字段冲突时必须 Fail-closed 返回 409 且绝不错发包
    const checkRes = await app.inject({
      method: 'GET',
      url: '/api/public/app-release/check?appKey=shared-key&platform=ANDROID&versionCode=100&nativeVersionCode=100'
    })
    assert.equal(checkRes.statusCode, 409)
    assert.equal(checkRes.json().code, 'APP_IDENTIFIER_CONFLICT')

    const altCheckRes = await app.inject({
      method: 'GET',
      url: '/api/public/app-update/check?appKey=shared-key&platform=ANDROID&versionCode=100&nativeVersionCode=100'
    })
    assert.equal(altCheckRes.statusCode, 409)
    assert.equal(altCheckRes.json().code, 'APP_IDENTIFIER_CONFLICT')

    // 兼容 /hospital/latest?appId=SHARED-KEY 同样 Fail-closed 返回 409 且 data.hasUpdate=false，与 /check 行为完全一致
    const hospitalRes = await app.inject({
      method: 'GET',
      url: '/api/public/app-release/hospital/latest?appId=SHARED-KEY&platform=android&nativeVersionCode=100&resourceVersionCode=100'
    })
    assert.equal(hospitalRes.statusCode, 409)
    assert.equal(hospitalRes.json().code, 409)
    assert.equal(hospitalRes.json().data.hasUpdate, false)

    // 无跨字段冲突的正常应用（App 1），两个公开接口均正常返回更新
    const normalCheckRes = await app.inject({
      method: 'GET',
      url: '/api/public/app-release/check?appKey=gridflow-app&platform=ANDROID&versionCode=90&nativeVersionCode=90'
    })
    assert.equal(normalCheckRes.statusCode, 200)
    assert.equal(normalCheckRes.json().hasUpdate, true)
    assert.equal(normalCheckRes.json().appName, '应用A')

    const normalHospitalRes = await app.inject({
      method: 'GET',
      url: '/api/public/app-release/hospital/latest?appId=HOSP-UNI-111&platform=android&nativeVersionCode=90&resourceVersionCode=90'
    })
    assert.equal(normalHospitalRes.statusCode, 200)
    assert.equal(normalHospitalRes.json().code, 0)
    assert.equal(normalHospitalRes.json().data.hasUpdate, true)
  } finally {
    await app.close()
  }
})

test('P2-6: 通用检查与 hospital 兼容层统一跳过空链接强制 STORE（含直接强更与跨版本聚合强更）', () => {
  // 场景 1：直接 forceUpdate=true 且空链接的 STORE 102 -> 跳过 102，回退到 101 APK
  const directEmptyForceStore = [
    makePkg({
      id: 801,
      platform: 'ANDROID',
      packageType: 'APK',
      versionName: '1.0.1',
      versionCode: 101,
      downloadUrl: 'https://obs.example.com/1.0.1.apk',
      fileSize: 10_000_000,
      checksumSha256: 'a'.repeat(64),
      forceUpdate: false,
      silentUpdate: false
    }),
    makePkg({
      id: 802,
      platform: 'ANDROID',
      packageType: 'STORE',
      versionName: '1.0.2',
      versionCode: 102,
      minNativeVersionCode: 102,
      downloadUrl: '',
      fileSize: 0,
      checksumSha256: null,
      forceUpdate: true,
      silentUpdate: false
    })
  ]

  const genericDirect = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 100,
    nativeVersionCode: 100,
    deviceId: 'dev-1',
    packages: directEmptyForceStore
  })
  assert.equal(genericDirect.hasUpdate, true)
  assert.equal(genericDirect.latest?.packageType, 'APK')
  assert.equal(genericDirect.latest?.versionCode, 101)
  assert.equal(genericDirect.latest?.forceUpdate, false)

  const hospitalDirect = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 100,
    resourceVersionCode: 100,
    packages: directEmptyForceStore
  })
  assert.equal(hospitalDirect.hasUpdate, true)
  assert.equal(hospitalDirect.updateType, 'apk')
  assert.equal(hospitalDirect.versionCode, '101')
  assert.equal(hospitalDirect.forceUpdate, false)

  // 场景 2：跨版本强更聚合（当前 100，中间强更 101 APK，最新可选空链接 STORE 102）
  const aggregatedEmptyStore = [
    makePkg({
      id: 803,
      platform: 'ANDROID',
      packageType: 'APK',
      versionName: '1.0.1',
      versionCode: 101,
      downloadUrl: 'https://obs.example.com/1.0.1-force.apk',
      fileSize: 10_000_000,
      checksumSha256: 'b'.repeat(64),
      forceUpdate: true,
      silentUpdate: false
    }),
    makePkg({
      id: 804,
      platform: 'ANDROID',
      packageType: 'STORE',
      versionName: '1.0.2',
      versionCode: 102,
      minNativeVersionCode: 102,
      downloadUrl: '',
      fileSize: 0,
      checksumSha256: null,
      forceUpdate: false,
      silentUpdate: false
    })
  ]

  const genericAgg = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 100,
    nativeVersionCode: 100,
    deviceId: 'dev-1',
    packages: aggregatedEmptyStore
  })
  assert.equal(genericAgg.hasUpdate, true)
  assert.equal(genericAgg.latest?.packageType, 'APK')
  assert.equal(genericAgg.latest?.versionCode, 101)
  assert.equal(genericAgg.latest?.forceUpdate, true)
  assert.equal(genericAgg.latest?.downloadUrl, 'https://obs.example.com/1.0.1-force.apk')

  const hospitalAgg = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: '__UNI__DEMO001',
    packageName: 'com.example.app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 100,
    resourceVersionCode: 100,
    packages: aggregatedEmptyStore
  })
  assert.equal(hospitalAgg.hasUpdate, true)
  assert.equal(hospitalAgg.updateType, 'apk')
  assert.equal(hospitalAgg.versionCode, '101')
  assert.equal(hospitalAgg.forceUpdate, true)
})

test('缺陷①回归: 全部包生命周期接口仅专人可操作，普通管理员无法借 archive/rollback/disable 绕过编辑限制', async () => {
  const apps = [
    {
      id: 1,
      appKey: 'gridflow-app',
      uniAppId: 'UNI-1',
      packageName: 'com.example.app',
      name: '示例移动应用',
      description: '',
      projectId: null,
      status: 'ACTIVE',
      remark: null,
      createdAt: new Date('2026-12-17T00:00:00Z'),
      updatedAt: new Date('2026-12-17T00:00:00Z'),
      project: null
    }
  ]
  const basePkg = {
    appId: 1,
    platform: 'ANDROID',
    packageType: 'WGT',
    channel: 'prod',
    minNativeVersionCode: null,
    downloadUrl: 'https://obs.example.com/pkg.wgt',
    fileKey: null,
    fileName: 'pkg.wgt',
    fileSize: 2048,
    checksumSha256: 'a'.repeat(64),
    checksumMd5: 'b'.repeat(32),
    forceUpdate: false,
    silentUpdate: true,
    rolloutPercent: 100,
    whitelistDevicesJson: '[]',
    releaseNotes: 'notes',
    downloadCount: 0,
    createdAt: new Date('2026-12-17T01:00:00Z'),
    updatedAt: new Date('2026-12-17T01:00:00Z'),
    app: { appKey: 'gridflow-app', name: '示例移动应用' },
    publishedBy: { realName: '管理员' },
    createdBy: { realName: '管理员' }
  }
  const packages = [
    { ...basePkg, id: 1, versionName: '1.0.1', versionCode: 101, status: 'PUBLISHED', publishedAt: new Date() },
    { ...basePkg, id: 2, versionName: '1.0.2', versionCode: 102, status: 'ARCHIVED', publishedAt: new Date() },
    { ...basePkg, id: 3, versionName: '1.0.3', versionCode: 103, status: 'DISABLED', publishedAt: new Date() },
    { ...basePkg, id: 4, versionName: '1.0.4', versionCode: 104, status: 'ROLLED_BACK', publishedAt: new Date() },
    { ...basePkg, id: 5, versionName: '1.0.5', versionCode: 105, status: 'DRAFT', publishedAt: new Date() },
    { ...basePkg, id: 6, versionName: '1.0.6', versionCode: 106, status: 'DRAFT', publishedAt: null, publishedBy: null }
  ]

  let currentUser = { id: 1, username: 'member', realName: '普通成员', role: 'MEMBER' }
  let simulateRaceOnUpdateMany = false

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    appReleaseApplication: {
      findUnique: async ({ where }) => apps.find((a) => a.id === where.id) ?? null
    },
    appReleasePackage: {
      findUnique: async ({ where }) => {
        const found = packages.find((p) => p.id === where.id)
        return found ? { ...found } : null
      },
      findFirst: async ({ where }) =>
        packages.find(
          (p) =>
            (where.id?.not === undefined || p.id !== where.id.not) &&
            (where.appId === undefined || p.appId === where.appId) &&
            (where.channel === undefined || p.channel === where.channel) &&
            (where.status === undefined || p.status === where.status) &&
            (where.platform === undefined || p.platform === where.platform) &&
            (where.packageType === undefined || p.packageType === where.packageType) &&
            (where.versionCode === undefined || p.versionCode === where.versionCode)
        ) ?? null,
      update: async ({ where, data }) => {
        const row = packages.find((p) => p.id === where.id)
        Object.assign(row, data, { updatedAt: new Date() })
        return { ...row }
      },
      updateMany: async ({ where, data }) => {
        if (simulateRaceOnUpdateMany) {
          const row = packages.find((p) => p.id === where.id)
          if (row) {
            row.status = 'ARCHIVED'
          }
        }
        const matched = packages.filter((p) => {
          if (p.id !== where.id) return false
          if (typeof where.status === 'string' && p.status !== where.status) return false
          if (where.status?.not !== undefined && p.status === where.status.not) return false
          if (where.publishedAt === null && p.publishedAt !== null) return false
          return true
        })
        for (const row of matched) Object.assign(row, data, { updatedAt: new Date() })
        return { count: matched.length }
      },
      deleteMany: async ({ where }) => {
        let count = 0
        for (let i = packages.length - 1; i >= 0; i--) {
          if (packages[i].id === where.id && (!where.status || packages[i].status === where.status)) {
            packages.splice(i, 1)
            count++
          }
        }
        return { count }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = currentUser
  })
  await appReleaseRoutes(app, mockPrisma)

  try {
    // 1) 普通管理员调用全部 5 个生命周期接口均返回 403
    for (const [method, url] of [
      ['POST', '/api/app-release/packages/1/archive'],
      ['POST', '/api/app-release/packages/1/rollback'],
      ['POST', '/api/app-release/packages/1/disable'],
      ['POST', '/api/app-release/packages/6/publish'],
      ['DELETE', '/api/app-release/packages/3']
    ]) {
      const res = await app.inject({ method, url })
      assert.equal(res.statusCode, 403, `普通管理员调用 ${method} ${url} 必须返回 403`)
    }
    assert.equal(packages.find((p) => p.id === 1).status, 'PUBLISHED', '原已发布包状态不得被归档')

    // 2) 普通管理员对 PUBLISHED / ARCHIVED / DISABLED / ROLLED_BACK / 曾发布过的 DRAFT 调 PATCH 均返回 403
    for (const pkgId of [1, 2, 3, 4, 5]) {
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/app-release/packages/${pkgId}`,
        payload: { releaseNotes: '越权篡改' }
      })
      assert.equal(res.statusCode, 403, `普通管理员 PATCH 包 #${pkgId} 必须返回 403`)
    }

    // 3) 普通管理员编辑未发布过的纯 DRAFT 包 (#6) 返回 200
    const okDraftPatch = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/6',
      payload: { releaseNotes: '合法编辑草稿' }
    })
    assert.equal(okDraftPatch.statusCode, 200)
    assert.equal(okDraftPatch.json().item.releaseNotes, '合法编辑草稿')

    // 4) 并发竞态：草稿包在 updateMany 前被专人归档/发布 -> 非专人 PATCH 返回 409
    simulateRaceOnUpdateMany = true
    const raceRes = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/6',
      payload: { releaseNotes: '竞态写入' }
    })
    simulateRaceOnUpdateMany = false
    assert.equal(raceRes.statusCode, 409)

    // 5) 专人账号全链路操作（编辑已归档包、回滚、归档、停用、删除）全部正常
    currentUser = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
    const opEditArchived = await app.inject({
      method: 'PATCH',
      url: '/api/app-release/packages/2',
      payload: { releaseNotes: '专人补充说明' }
    })
    assert.equal(opEditArchived.statusCode, 200)

    const opRollback = await app.inject({ method: 'POST', url: '/api/app-release/packages/1/rollback' })
    assert.equal(opRollback.statusCode, 200)
    assert.equal(opRollback.json().item.status, 'ROLLED_BACK')

    const opArchive = await app.inject({ method: 'POST', url: '/api/app-release/packages/1/archive' })
    assert.equal(opArchive.statusCode, 200)
    assert.equal(opArchive.json().item.status, 'ARCHIVED')

    const opDisable = await app.inject({ method: 'POST', url: '/api/app-release/packages/1/disable' })
    assert.equal(opDisable.statusCode, 200)
    assert.equal(opDisable.json().item.status, 'DISABLED')

    const opDelete = await app.inject({ method: 'DELETE', url: '/api/app-release/packages/1' })
    assert.equal(opDelete.statusCode, 200)
  } finally {
    await app.close()
  }
})

test('缺陷③回归: POST/PATCH/publish 与检查引擎统一拦截非法 URL（含 https://bad host、控制字符与危险协议）', async () => {
  const packages = [
    {
      id: 1,
      appId: 1,
      platform: 'ANDROID',
      packageType: 'STORE',
      channel: 'prod',
      versionName: '1.0.0',
      versionCode: 100,
      minNativeVersionCode: 100,
      downloadUrl: 'https://bad host',
      fileKey: null,
      fileName: null,
      fileSize: 0,
      checksumSha256: null,
      checksumMd5: null,
      forceUpdate: true,
      silentUpdate: false,
      rolloutPercent: 100,
      whitelistDevicesJson: '[]',
      releaseNotes: '历史坏链接草稿',
      status: 'DRAFT',
      downloadCount: 0,
      publishedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      app: { appKey: 'gridflow-app', name: '示例移动应用' },
      publishedBy: null,
      createdBy: { realName: '管理员' }
    }
  ]
  let nextPkgId = 2

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    appReleaseApplication: {
      findUnique: async ({ where }) => (where.id === 1 ? { id: 1, appKey: 'gridflow-app', name: '示例移动应用' } : null)
    },
    appReleasePackage: {
      findUnique: async ({ where }) => {
        const f = packages.find((p) => p.id === where.id)
        return f ? { ...f } : null
      },
      findFirst: async ({ where }) =>
        packages.find(
          (p) =>
            (where.id?.not === undefined || p.id !== where.id.not) &&
            p.appId === where.appId &&
            p.platform === where.platform &&
            p.packageType === where.packageType &&
            p.channel === where.channel &&
            p.versionCode === where.versionCode
        ) ?? null,
      create: async ({ data }) => {
        const row = {
          id: nextPkgId++,
          ...data,
          downloadCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          app: { appKey: 'gridflow-app', name: '示例移动应用' },
          publishedBy: data.publishedById ? { realName: '管理员' } : null,
          createdBy: { realName: '管理员' }
        }
        packages.push(row)
        return { ...row }
      },
      update: async ({ where, data }) => {
        const row = packages.find((p) => p.id === where.id)
        Object.assign(row, data, { updatedAt: new Date() })
        return { ...row }
      },
      updateMany: async ({ where, data }) => {
        const row = packages.find((p) => p.id === where.id && (!where.status || p.status === where.status))
        if (!row) return { count: 0 }
        Object.assign(row, data, { updatedAt: new Date() })
        return { count: 1 }
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await appReleaseRoutes(app, mockPrisma)

  const invalidUrls = [
    'https://bad host',
    'https://bad\thost/app',
    'https://bad\nhost/app',
    'https://',
    'https://:8080/a.apk',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'file:///etc/passwd',
    'ftp://example.com/app.apk',
    'market://'
  ]

  try {
    // 1) POST /packages: 强更 STORE / 可选 STORE / APK / WGT 对全部非法 URL 均返回 400
    let vc = 200
    for (const badUrl of invalidUrls) {
      const storeForce = await app.inject({
        method: 'POST',
        url: '/api/app-release/packages',
        payload: {
          appId: 1,
          platform: 'ANDROID',
          packageType: 'STORE',
          versionName: `2.0.${vc}`,
          versionCode: vc++,
          minNativeVersionCode: 200,
          forceUpdate: true,
          downloadUrl: badUrl,
          publishImmediately: true
        }
      })
      assert.equal(storeForce.statusCode, 400, `强更 STORE 必须拦截非法 URL: ${JSON.stringify(badUrl)}`)

      const storeOptional = await app.inject({
        method: 'POST',
        url: '/api/app-release/packages',
        payload: {
          appId: 1,
          platform: 'ANDROID',
          packageType: 'STORE',
          versionName: `2.1.${vc}`,
          versionCode: vc++,
          minNativeVersionCode: 200,
          forceUpdate: false,
          downloadUrl: badUrl
        }
      })
      assert.equal(storeOptional.statusCode, 400, `可选 STORE 填非空非法 URL 也必须返回 400: ${JSON.stringify(badUrl)}`)

      const apkRes = await app.inject({
        method: 'POST',
        url: '/api/app-release/packages',
        payload: {
          appId: 1,
          platform: 'ANDROID',
          packageType: 'APK',
          versionName: `2.2.${vc}`,
          versionCode: vc++,
          downloadUrl: badUrl
        }
      })
      assert.equal(apkRes.statusCode, 400, `APK 包必须拦截非法 URL: ${JSON.stringify(badUrl)}`)
    }

    // 2) PATCH /packages/:id 拦截非法 URL
    for (const badUrl of ['https://bad host', 'https://bad\thost', 'javascript:alert(1)']) {
      const patchRes = await app.inject({
        method: 'PATCH',
        url: '/api/app-release/packages/1',
        payload: { downloadUrl: badUrl }
      })
      assert.equal(patchRes.statusCode, 400)
    }

    // 3) POST /packages/:id/publish 拦截历史非法 URL 包发布
    const pubBadRes = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages/1/publish'
    })
    assert.equal(pubBadRes.statusCode, 400)

    // 4) 合法 https:// 与合法商店深链正常通过
    const validUrls = [
      'https://appgallery.huawei.com/app/C123456',
      'market://details?id=com.example.app',
      'itms-apps://itunes.apple.com/cn/app/id123456789',
      'hap://app/com.example.harmony',
      'appmarket://details?id=com.example.app'
    ]
    for (const goodUrl of validUrls) {
      const okRes = await app.inject({
        method: 'POST',
        url: '/api/app-release/packages',
        payload: {
          appId: 1,
          platform: 'ANDROID',
          packageType: 'STORE',
          versionName: `3.0.${vc}`,
          versionCode: vc++,
          minNativeVersionCode: 300,
          forceUpdate: true,
          downloadUrl: goodUrl,
          publishImmediately: true
        }
      })
      assert.equal(okRes.statusCode, 201, `合法商店链接应允许创建并发布: ${goodUrl}`)
    }
  } finally {
    await app.close()
  }

  // 5) checker.ts 与 hospital-compat.ts 对历史库中含 https://bad host 的强更 STORE 均安全跳过并回退
  const badStoreAndValidApk = [
    makePkg({
      id: 901,
      platform: 'ANDROID',
      packageType: 'STORE',
      versionName: '2.0.0',
      versionCode: 200,
      minNativeVersionCode: 200,
      downloadUrl: 'https://bad host',
      fileSize: 0,
      checksumSha256: null,
      forceUpdate: true,
      silentUpdate: false
    }),
    makePkg({
      id: 902,
      platform: 'ANDROID',
      packageType: 'APK',
      versionName: '1.9.0',
      versionCode: 190,
      downloadUrl: 'https://obs.example.com/1.9.0.apk',
      fileSize: 20_000_000,
      checksumSha256: 'd'.repeat(64),
      forceUpdate: false,
      silentUpdate: false
    })
  ]

  const genericFallback = evaluateAppUpdateCheck({
    appKey: 'gridflow-app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    currentVersionCode: 100,
    nativeVersionCode: 100,
    deviceId: 'dev-1',
    packages: badStoreAndValidApk
  })
  assert.equal(genericFallback.hasUpdate, true)
  assert.equal(genericFallback.latest?.versionCode, 190)
  assert.equal(genericFallback.latest?.packageType, 'APK')

  const hospitalFallback = evaluateHospitalAppUpdate({
    appKey: 'gridflow-app',
    uniAppId: 'UNI-1',
    packageName: 'com.example.app',
    appName: '示例移动应用',
    platform: 'ANDROID',
    channel: 'prod',
    nativeVersionCode: 100,
    resourceVersionCode: 100,
    packages: badStoreAndValidApk
  })
  assert.equal(hospitalFallback.hasUpdate, true)
  assert.equal(hospitalFallback.versionCode, '190')
  assert.equal(hospitalFallback.updateType, 'apk')
})

test('核实项⑥ & ⑦: 删应用/建包使用应用行 FOR UPDATE 互斥，建改应用使用 GET_LOCK + FOR UPDATE 串行化跨字段校验', async () => {
  const sqlTrace = []
  const apps = [{ id: 1, name: '应用1', appKey: 'app-one', uniAppId: 'UNI-ONE', project: null, createdAt: new Date(), updatedAt: new Date() }]
  const packages = []

  const mockPrisma = {
    $transaction: async (fn) => fn(mockPrisma),
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim()
      sqlTrace.push({ sql, values })
      if (sql.includes('GET_LOCK')) return [{ acquired: 1 }]
      if (sql.includes('RELEASE_LOCK')) return [{ released: 1 }]
      if (sql.includes('FROM app_release_applications') && sql.includes('WHERE id =')) {
        const id = values[0]
        return apps.filter((a) => a.id === id).map((a) => ({ id: a.id, name: a.name }))
      }
      if (sql.includes('FROM app_release_applications') && sql.includes('FOR UPDATE')) {
        return apps.map((a) => ({ id: a.id, name: a.name, appKey: a.appKey, uniAppId: a.uniAppId }))
      }
      if (sql.includes('FROM app_release_packages') && sql.includes('FOR UPDATE')) {
        const appId = values[0]
        return packages.filter((p) => p.appId === appId).map((p) => ({ id: p.id }))
      }
      return []
    },
    appReleaseApplication: {
      findUnique: async ({ where }) => apps.find((a) => a.id === where.id) ?? null,
      create: async ({ data }) => {
        const row = { id: apps.length + 1, ...data, project: null, createdAt: new Date(), updatedAt: new Date() }
        apps.push(row)
        return row
      },
      delete: async ({ where }) => {
        const idx = apps.findIndex((a) => a.id === where.id)
        if (idx >= 0) apps.splice(idx, 1)
        return { id: where.id }
      }
    },
    appReleasePackage: {
      findFirst: async () => null,
      create: async ({ data }) => {
        const row = {
          id: packages.length + 1,
          ...data,
          downloadCount: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          app: { appKey: 'app-one', name: '应用1' },
          publishedBy: null,
          createdBy: { realName: '管理员' }
        }
        packages.push(row)
        return row
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await appReleaseRoutes(app, mockPrisma)

  try {
    // 1) POST /apps 触发 GET_LOCK -> SELECT ... FOR UPDATE -> RELEASE_LOCK
    sqlTrace.length = 0
    const createAppRes = await app.inject({
      method: 'POST',
      url: '/api/app-release/apps',
      payload: { appKey: 'app-two', uniAppId: 'UNI-TWO', name: '应用2' }
    })
    assert.equal(createAppRes.statusCode, 201)
    assert.ok(sqlTrace.some((s) => s.sql.includes('GET_LOCK')))
    assert.ok(sqlTrace.some((s) => s.sql.includes('FROM app_release_applications') && s.sql.includes('FOR UPDATE')))
    assert.ok(sqlTrace.some((s) => s.sql.includes('RELEASE_LOCK')))

    // 2) POST /packages 触发对目标应用行 SELECT ... FOR UPDATE
    sqlTrace.length = 0
    const createPkgRes = await app.inject({
      method: 'POST',
      url: '/api/app-release/packages',
      payload: {
        appId: 1,
        platform: 'ANDROID',
        packageType: 'WGT',
        versionName: '1.0.0',
        versionCode: 100,
        downloadUrl: 'https://obs.example.com/100.wgt'
      }
    })
    assert.equal(createPkgRes.statusCode, 201)
    assert.ok(
      sqlTrace.some(
        (s) => s.sql.includes('FROM app_release_applications') && s.sql.includes('WHERE id =') && s.sql.includes('FOR UPDATE')
      )
    )

    // 3) DELETE /apps/:id 触发应用行 FOR UPDATE + 版本包当前读 FOR UPDATE，发现新包返回 409
    sqlTrace.length = 0
    const delWithPkg = await app.inject({ method: 'DELETE', url: '/api/app-release/apps/1' })
    assert.equal(delWithPkg.statusCode, 409)
    assert.ok(
      sqlTrace.some(
        (s) => s.sql.includes('FROM app_release_applications') && s.sql.includes('FOR UPDATE')
      )
    )
    assert.ok(
      sqlTrace.some(
        (s) => s.sql.includes('FROM app_release_packages') && s.sql.includes('FOR UPDATE')
      )
    )
  } finally {
    await app.close()
  }
})

test('核实项⑥ & ⑦ 并发模拟: 删应用与并发建包互斥无级联蒸发，空表/非空表并发跨字段建改严格单赢 409 拒冲突', async () => {
  const apps = []
  const packages = []
  let nextAppId = 1
  let nextPkgId = 1

  // 模拟 MySQL GET_LOCK 与行级 FOR UPDATE 锁队列
  const namedLocks = new Map()
  const appRowLocks = new Map()
  async function acquireLock(lockMap, key, txHolders) {
    if (txHolders.has(key)) return
    while (lockMap.has(key)) {
      await lockMap.get(key)
    }
    let release
    const p = new Promise((r) => {
      release = r
    })
    lockMap.set(key, p)
    txHolders.set(key, () => {
      lockMap.delete(key)
      release()
    })
  }

  let delayNextLockOnce = true
  const makeTx = () => {
    const heldNamed = new Map()
    const heldRows = new Map()
    const releaseAll = () => {
      for (const fn of heldNamed.values()) fn()
      for (const fn of heldRows.values()) fn()
      heldNamed.clear()
      heldRows.clear()
    }
    const tx = {
      $queryRaw: async (strings, ...values) => {
        const sql = strings.join('?').replace(/\s+/g, ' ').trim()
        if (sql.includes('GET_LOCK')) {
          const lockName = String(values[0])
          await acquireLock(namedLocks, lockName, heldNamed)
          if (delayNextLockOnce) {
            delayNextLockOnce = false
            await new Promise((r) => setTimeout(r, 20))
          }
          return [{ acquired: 1 }]
        }
        if (sql.includes('RELEASE_LOCK')) {
          const lockName = String(values[0])
          const fn = heldNamed.get(lockName)
          if (fn) {
            fn()
            heldNamed.delete(lockName)
          }
          return [{ released: 1 }]
        }
        if (sql.includes('FROM app_release_applications') && sql.includes('WHERE id =')) {
          const id = Number(values[0])
          await acquireLock(appRowLocks, id, heldRows)
          if (delayNextLockOnce) {
            delayNextLockOnce = false
            await new Promise((r) => setTimeout(r, 20))
          }
          return apps.filter((a) => a.id === id).map((a) => ({ id: a.id, name: a.name }))
        }
        if (sql.includes('FROM app_release_applications') && sql.includes('FOR UPDATE')) {
          return apps.map((a) => ({ id: a.id, name: a.name, appKey: a.appKey, uniAppId: a.uniAppId }))
        }
        if (sql.includes('FROM app_release_packages') && sql.includes('FOR UPDATE')) {
          const appId = Number(values[0])
          return packages.filter((p) => p.appId === appId).map((p) => ({ id: p.id }))
        }
        return []
      },
      appReleaseApplication: {
        findUnique: async ({ where }) => apps.find((a) => a.id === where.id) ?? null,
        create: async ({ data }) => {
          const row = { id: nextAppId++, ...data, project: null, createdAt: new Date(), updatedAt: new Date() }
          apps.push(row)
          return { ...row }
        },
        update: async ({ where, data }) => {
          const row = apps.find((a) => a.id === where.id)
          Object.assign(row, data, { updatedAt: new Date() })
          return { ...row }
        },
        delete: async ({ where }) => {
          const idx = apps.findIndex((a) => a.id === where.id)
          if (idx >= 0) apps.splice(idx, 1)
          for (let i = packages.length - 1; i >= 0; i--) {
            if (packages[i].appId === where.id) packages.splice(i, 1)
          }
          return { id: where.id }
        }
      },
      appReleasePackage: {
        findFirst: async ({ where }) =>
          packages.find(
            (p) =>
              p.appId === where.appId &&
              p.platform === where.platform &&
              p.packageType === where.packageType &&
              p.channel === where.channel &&
              p.versionCode === where.versionCode
          ) ?? null,
        create: async ({ data }) => {
          const appRow = apps.find((a) => a.id === data.appId)
          const row = {
            id: nextPkgId++,
            ...data,
            downloadCount: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
            app: { appKey: appRow.appKey, name: appRow.name },
            publishedBy: null,
            createdBy: { realName: '管理员' }
          }
          packages.push(row)
          return { ...row }
        }
      }
    }
    return { tx, releaseAll }
  }

  const mockPrisma = {
    $transaction: async (fn) => {
      const { tx, releaseAll } = makeTx()
      try {
        return await fn(tx)
      } finally {
        releaseAll()
      }
    }
  }

  const app = Fastify()
  app.decorate('requirePermission', () => async (request) => {
    request.user = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await appReleaseRoutes(app, mockPrisma)

  try {
    // 1) 空表并发交叉创建：A(appKey='cross-id') vs B(uniAppId='CROSS-ID')
    delayNextLockOnce = true
    const [rA, rB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/app-release/apps',
        payload: { appKey: 'cross-id', uniAppId: 'UNI-A', name: '应用A' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/app-release/apps',
        payload: { appKey: 'app-b', uniAppId: 'CROSS-ID', name: '应用B' }
      })
    ])
    assert.deepEqual([rA.statusCode, rB.statusCode].sort((a, b) => a - b), [201, 409])
    assert.equal(apps.length, 1, '空表并发跨字段重名只能落库 1 条')

    // 2) 并发删应用 vs 建包：严格二选一，绝无建包 201 随后被级联删除
    const targetAppId = apps[0].id
    delayNextLockOnce = true
    const [delRes, pkgRes] = await Promise.all([
      app.inject({ method: 'DELETE', url: `/api/app-release/apps/${targetAppId}` }),
      app.inject({
        method: 'POST',
        url: '/api/app-release/packages',
        payload: {
          appId: targetAppId,
          platform: 'ANDROID',
          packageType: 'WGT',
          versionName: '1.0.0',
          versionCode: 100,
          downloadUrl: 'https://obs.example.com/100.wgt'
        }
      })
    ])
    if (pkgRes.statusCode === 201) {
      assert.equal(delRes.statusCode, 409)
      assert.equal(packages.filter((p) => p.appId === targetAppId).length, 1)
    } else {
      assert.equal(delRes.statusCode, 200)
      assert.equal(pkgRes.statusCode, 404)
      assert.equal(packages.filter((p) => p.appId === targetAppId).length, 0)
    }
  } finally {
    await app.close()
  }
})

test('缺口② 确定性交错回归: 空表 GET 探查 count=0 后暂停 -> POST other-app(uniAppId=gridflow-app) 201 -> GET 恢复复查跳过默认建应用且双检查入口均 200', async () => {
  const apps = []
  const namedLocks = new Map()

  let getCountObserved
  const getCountObservedPromise = new Promise((r) => {
    getCountObserved = r
  })
  let resumeGetAfterCount
  const resumeGetPromise = new Promise((r) => {
    resumeGetAfterCount = r
  })
  let pauseFirstCount = true

  const buildMockPrisma = (options = {}) => {
    const store = options.apps
    let seq = 1
    const lockMap = options.lockMap
    let delayFirstLock = Boolean(options.delayFirstLock)

    const acquire = async (key, holders) => {
      if (holders.has(key)) return
      while (lockMap.has(key)) {
        await lockMap.get(key)
      }
      let release
      const p = new Promise((r) => {
        release = r
      })
      lockMap.set(key, p)
      holders.set(key, () => {
        lockMap.delete(key)
        release()
      })
    }

    const filterFindMany = (where) => {
      if (!where?.OR) {
        return store.map((a) => ({ ...a, project: null, packages: [] }))
      }
      return store
        .filter((a) =>
          where.OR.some(
            (cond) =>
              (cond.appKey !== undefined && a.appKey.toLowerCase() === String(cond.appKey).toLowerCase()) ||
              (cond.uniAppId !== undefined &&
                a.uniAppId !== null &&
                a.uniAppId.toLowerCase() === String(cond.uniAppId).toLowerCase())
          )
        )
        .map((a) => ({ ...a, project: null, packages: [] }))
    }

    const makeTx = () => {
      const held = new Map()
      const releaseAll = () => {
        for (const fn of held.values()) fn()
        held.clear()
      }
      const tx = {
        $queryRaw: async (strings, ...values) => {
          const sql = strings.join('?').replace(/\s+/g, ' ').trim()
          if (sql.includes('GET_LOCK')) {
            await acquire(String(values[0]), held)
            if (delayFirstLock) {
              delayFirstLock = false
              await new Promise((r) => setTimeout(r, 25))
            }
            return [{ acquired: 1 }]
          }
          if (sql.includes('RELEASE_LOCK')) {
            const fn = held.get(String(values[0]))
            if (fn) {
              fn()
              held.delete(String(values[0]))
            }
            return [{ released: 1 }]
          }
          if (sql.includes('FROM app_release_applications') && sql.includes('FOR UPDATE')) {
            return store.map((a) => ({ id: a.id, name: a.name, appKey: a.appKey, uniAppId: a.uniAppId }))
          }
          return []
        },
        appReleaseApplication: {
          create: async ({ data }) => {
            const row = {
              id: seq++,
              appKey: data.appKey,
              uniAppId: data.uniAppId ?? null,
              packageName: data.packageName ?? null,
              name: data.name,
              description: data.description ?? '',
              projectId: data.projectId ?? null,
              status: data.status ?? 'ACTIVE',
              remark: data.remark ?? null,
              project: null,
              packages: [],
              createdAt: new Date(),
              updatedAt: new Date()
            }
            store.push(row)
            return { ...row }
          }
        }
      }
      return { tx, releaseAll }
    }

    return {
      $transaction: async (fn) => {
        const { tx, releaseAll } = makeTx()
        try {
          return await fn(tx)
        } finally {
          releaseAll()
        }
      },
      appReleaseApplication: {
        count: async () => {
          const c = store.length
          if (options.onCount) await options.onCount(c)
          return c
        },
        findMany: async ({ where } = {}) => filterFindMany(where)
      }
    }
  }

  // 场景 A：空表 GET 看到 count=0 后暂停 -> POST 创建 other-app(uniAppId='gridflow-app') 返回 201 -> GET 恢复进入锁内复查跳过默认初始化
  const mockPrismaA = buildMockPrisma({
    apps,
    lockMap: namedLocks,
    onCount: async (c) => {
      if (pauseFirstCount && c === 0) {
        pauseFirstCount = false
        getCountObserved()
        await resumeGetPromise
      }
    }
  })

  const appA = Fastify()
  appA.decorate('requirePermission', () => async (request) => {
    request.user = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await appReleaseRoutes(appA, mockPrismaA)

  try {
    const getPromise = appA.inject({ method: 'GET', url: '/api/app-release/apps' })
    await getCountObservedPromise

    // 在 GET 暂停于 count=0 之后、加锁之前，并发 POST 创建 uniAppId='gridflow-app'
    const postRes = await appA.inject({
      method: 'POST',
      url: '/api/app-release/apps',
      payload: {
        appKey: 'other-app',
        uniAppId: 'gridflow-app',
        name: '其他应用'
      }
    })
    assert.equal(postRes.statusCode, 201)

    // 恢复 GET：进入 withAppIdentifierLock + FOR UPDATE 复查，发现非空后跳过默认建 gridflow-app
    resumeGetAfterCount()
    const getRes = await getPromise
    assert.equal(getRes.statusCode, 200)
    assert.equal(apps.length, 1, '绝不可再自动创建默认 gridflow-app 造成跨字段重名')
    assert.equal(getRes.json().items.length, 1)
    assert.equal(getRes.json().items[0].appKey, 'other-app')
    assert.equal(getRes.json().items[0].uniAppId, 'gridflow-app')

    // /check 与 /hospital/latest 双入口均正常 200 命中，无 409 冲突
    const checkRes = await appA.inject({
      method: 'GET',
      url: '/api/public/app-release/check?appKey=gridflow-app&platform=ANDROID&versionCode=1'
    })
    assert.equal(checkRes.statusCode, 200)
    assert.equal(checkRes.json().appKey, 'other-app')

    const hospitalRes = await appA.inject({
      method: 'GET',
      url: '/api/public/app-release/hospital/latest?appId=gridflow-app&platform=android&nativeVersionCode=1&resourceVersionCode=1'
    })
    assert.equal(hospitalRes.statusCode, 200)
    assert.equal(hospitalRes.json().code, 0)
  } finally {
    await appA.close()
  }

  // 场景 B：空表下 GET 先持锁进入默认初始化，并发 POST(uniAppId='gridflow-app') 等锁解阻后被 409 拒绝
  const appsB = []
  const locksB = new Map()
  const mockPrismaB = buildMockPrisma({
    apps: appsB,
    lockMap: locksB,
    delayFirstLock: true
  })
  const appB = Fastify()
  appB.decorate('requirePermission', () => async (request) => {
    request.user = { id: 2, username: 'admin', realName: '管理员', role: 'ADMIN' }
  })
  await appReleaseRoutes(appB, mockPrismaB)

  try {
    const [getResB, postResB] = await Promise.all([
      appB.inject({ method: 'GET', url: '/api/app-release/apps' }),
      appB.inject({
        method: 'POST',
        url: '/api/app-release/apps',
        payload: { appKey: 'other-app', uniAppId: 'gridflow-app', name: '其他应用' }
      })
    ])
    assert.equal(getResB.statusCode, 200)
    assert.equal(appsB.length, 1, '空表并发 GET 与 POST 只能落库 1 条记录')
    if (appsB[0].appKey === 'gridflow-app') {
      assert.equal(postResB.statusCode, 409)
    } else {
      assert.equal(postResB.statusCode, 201)
      assert.equal(appsB[0].appKey, 'other-app')
    }
  } finally {
    await appB.close()
  }
})
