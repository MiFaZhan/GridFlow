import type { DemoCompanyProfileDTO, DemoSubLink, DemoValuePoint } from '@proj-manager/shared'
import { env } from '../../config/env.js'
import { prisma as defaultPrisma } from '../../lib/prisma.js'
import { hashDemoAccessCode } from './crypto.js'

export const DEMO_SETTING_KEYS = {
  COMPANY_PROFILE: 'demo.company_profile',
  ACCESS_CODE_HASH: 'demo.access_code_hash',
  ALERT_WEBHOOK_URL: 'demo.alert_webhook_url'
} as const

export const DEFAULT_DEMO_COMPANY_PROFILE: DemoCompanyProfileDTO = {
  name: 'GridFlow · 格流研发协作',
  bio: '面向中小型研发与交付团队的表格优先项目协同与交付平台，覆盖需求规划、迭代跟踪、客户反馈、帮助中心、演示门户与移动应用发布全链路。',
  qualifications: ['开源协作', '全栈 TypeScript', '私有化部署', '多端交付'],
  metrics: [
    { value: '10', suffix: '+', label: '核心协作模块' },
    { value: '100', suffix: '%', label: '私有化可控' },
    { value: '24', suffix: 'h', label: '自动化探活' },
    { value: '1', suffix: '', label: '单容器极简部署' }
  ],
  clients: '支持在后台「演示门户 → 企业资料」中自定义典型客户与合作案例。',
  address: '请在后台「企业资料」中配置联系地址',
  hotline: '',
  helpUrl: '',
  brochureUrl: ''
}

interface DefaultProductSeed {
  code: string
  theme: 'light' | 'tint'
  indexLabel: string
  audience: string
  productName: string
  thesis: string
  valuePoints: DemoValuePoint[]
  pcUrl: string
  pcEntryUrl: string
  subLinks: DemoSubLink[]
  tenantName: string
  miniappName: string
  miniappDesc: string
  sortOrder: number
}

const DEFAULT_DEMO_PRODUCTS: DefaultProductSeed[] = [
  {
    code: 'core-app',
    theme: 'light',
    indexLabel: '01 · CORE PRODUCT',
    audience: '面向企业业务团队 · 管理员 · 决策层',
    productName: '核心业务管理平台（演示示例）',
    thesis: '支持自定义产品介绍、核心价值点、子系统入口与配套移动端二维码，点击后台即可随时修改。',
    valuePoints: [
      { head: '高效协同', sub: '多角色权限与业务流转闭环，开箱即用' },
      { head: '全程可溯', sub: '完整审计日志与状态联动，合规透明' },
      { head: '数据洞察', sub: '多维指标看板与实时监控大屏' }
    ],
    pcUrl: 'https://demo.example.com',
    pcEntryUrl: 'https://demo.example.com/login',
    subLinks: [
      { label: '数据大屏', url: 'https://demo.example.com/dashboard' },
      { label: '文档中心', url: 'https://demo.example.com/docs' }
    ],
    tenantName: '示例演示租户',
    miniappName: '配套移动端小程序',
    miniappDesc: '支持移动端扫码体验与现场作业协同',
    sortOrder: 10
  },
  {
    code: 'ops-suite',
    theme: 'tint',
    indexLabel: '02 · SERVICE SUITE',
    audience: '面向交付运维团队 · 服务商',
    productName: '交付与运维服务工作台（演示示例）',
    thesis: '覆盖工单履约、资产台账与客户服务全链路，可根据实际产品线自由增删改。',
    valuePoints: [
      { head: '履约可控', sub: 'SLA 时效预警与任务进度实时跟踪' },
      { head: '台账清晰', sub: '资源、域名、账号统一托管与加密存储' },
      { head: '多端联动', sub: 'PC 端与移动端无缝协同交付' }
    ],
    pcUrl: 'https://ops-demo.example.com',
    pcEntryUrl: 'https://ops-demo.example.com/login',
    subLinks: [
      { label: '运维看板', url: 'https://ops-demo.example.com/monitor' },
      { label: '服务台', url: 'https://ops-demo.example.com/tickets' }
    ],
    tenantName: '示例服务商',
    miniappName: '外勤协作小程序',
    miniappDesc: '移动接单、现场拍照回传与电子签收',
    sortOrder: 20
  }
]

/**
 * 幂等初始化产品演示门户默认配置：
 * - 仅在 demo_portal_products 表为空时写入两条默认产品线
 * - 仅在 SystemSetting 缺少对应键时补齐默认公司资料与初始访问口令
 * - 绝不覆盖已有线上配置
 */
export async function ensureDemoPortalInitialized(db = defaultPrisma): Promise<void> {
  const existingCount = await db.demoPortalProduct.count()
  if (existingCount === 0) {
    for (const item of DEFAULT_DEMO_PRODUCTS) {
      await db.demoPortalProduct.upsert({
        where: { code: item.code },
        update: {},
        create: {
          code: item.code,
          theme: item.theme,
          indexLabel: item.indexLabel,
          audience: item.audience,
          productName: item.productName,
          thesis: item.thesis,
          valuePointsJson: JSON.stringify(item.valuePoints),
          pcUrl: item.pcUrl,
          pcEntryUrl: item.pcEntryUrl,
          subLinksJson: JSON.stringify(item.subLinks),
          tenantName: item.tenantName,
          demoUsername: '',
          demoPasswordEnc: '',
          miniappName: item.miniappName,
          miniappDesc: item.miniappDesc,
          miniappQrUrl: '',
          sortOrder: item.sortOrder,
          isEnabled: true
        }
      })
    }
  }

  const companySetting = await db.systemSetting.findUnique({
    where: { key: DEMO_SETTING_KEYS.COMPANY_PROFILE }
  })
  if (!companySetting) {
    await db.systemSetting.create({
      data: {
        key: DEMO_SETTING_KEYS.COMPANY_PROFILE,
        value: JSON.stringify(DEFAULT_DEMO_COMPANY_PROFILE)
      }
    })
  }

  if (env.DEMO_INIT_ACCESS_CODE) {
    const codeSetting = await db.systemSetting.findUnique({
      where: { key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH }
    })
    if (!codeSetting || !codeSetting.value.trim()) {
      await db.systemSetting.upsert({
        where: { key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH },
        update: { value: hashDemoAccessCode(env.DEMO_INIT_ACCESS_CODE) },
        create: {
          key: DEMO_SETTING_KEYS.ACCESS_CODE_HASH,
          value: hashDemoAccessCode(env.DEMO_INIT_ACCESS_CODE)
        }
      })
    }
  }
}

export function parseCompanyProfile(raw: string | null | undefined): DemoCompanyProfileDTO {
  if (!raw) return { ...DEFAULT_DEMO_COMPANY_PROFILE }
  try {
    const parsed = JSON.parse(raw) as Partial<DemoCompanyProfileDTO>
    return {
      name: typeof parsed.name === 'string' ? parsed.name : DEFAULT_DEMO_COMPANY_PROFILE.name,
      bio: typeof parsed.bio === 'string' ? parsed.bio : DEFAULT_DEMO_COMPANY_PROFILE.bio,
      qualifications: Array.isArray(parsed.qualifications)
        ? parsed.qualifications.map((s) => String(s ?? '').trim()).filter(Boolean)
        : [...DEFAULT_DEMO_COMPANY_PROFILE.qualifications],
      metrics: Array.isArray(parsed.metrics)
        ? parsed.metrics.map((m) => ({
            value: String(m?.value ?? '').trim(),
            suffix: typeof m?.suffix === 'string' ? m.suffix : '',
            label: String(m?.label ?? '').trim()
          }))
        : [...DEFAULT_DEMO_COMPANY_PROFILE.metrics],
      clients: typeof parsed.clients === 'string' ? parsed.clients : DEFAULT_DEMO_COMPANY_PROFILE.clients,
      address: typeof parsed.address === 'string' ? parsed.address : DEFAULT_DEMO_COMPANY_PROFILE.address,
      hotline: typeof parsed.hotline === 'string' ? parsed.hotline : DEFAULT_DEMO_COMPANY_PROFILE.hotline,
      helpUrl: typeof parsed.helpUrl === 'string' ? parsed.helpUrl : DEFAULT_DEMO_COMPANY_PROFILE.helpUrl,
      brochureUrl: typeof parsed.brochureUrl === 'string' ? parsed.brochureUrl : ''
    }
  } catch {
    return { ...DEFAULT_DEMO_COMPANY_PROFILE }
  }
}

export function parseValuePoints(raw: string | null | undefined): DemoValuePoint[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => ({
        head: String(item?.head ?? '').trim(),
        sub: String(item?.sub ?? '').trim()
      }))
      .filter((item) => item.head || item.sub)
  } catch {
    return []
  }
}

export function parseSubLinks(raw: string | null | undefined): DemoSubLink[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => ({
        label: String(item?.label ?? '').trim(),
        url: String(item?.url ?? '').trim()
      }))
      .filter((item) => item.label || item.url)
  } catch {
    return []
  }
}
