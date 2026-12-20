import ExcelJS from 'exceljs'
import {
  assetDomainSourceLabels,
  assetEnvLabels,
  assetPanelLabels,
  assetTitles,
  type AssetKind
} from '@proj-manager/shared'
import { decryptAssetSecret } from '../../lib/crypto.js'
import { prisma } from '../../lib/prisma.js'
import { headers, maskedCell } from './importer.js'
import { domainExpiry, domainProjectsInclude, iso, miniExpiry, project, serverExpiry } from './formatters.js'

export async function exportLedger(admin: boolean, full: boolean) {
  const book = new ExcelJS.Workbook()
  const overview = book.addWorksheet('总览')
  overview.addRow(['资源类别', '记录数'])
  const secret = (cipher: string | null) => (cipher ? (full ? decryptAssetSecret(cipher) : maskedCell) : null)
  const [servers, services, minis, domains, clouds] = await prisma.$transaction(async (tx) =>
    Promise.all([
      tx.assetServer.findMany({
        include: { project, cloudAccount: { select: { provider: true, account: true } } }
      }),
      tx.assetService.findMany({ include: { project } }),
      tx.assetMiniProgram.findMany({ include: { project } }),
      tx.assetDomain.findMany({
        include: { project, domainProjects: domainProjectsInclude, cloudAccount: { select: { entityName: true } } },
        orderBy: [{ syncStatus: 'asc' }, { domainName: 'asc' }]
      }),
      admin ? tx.assetCloudAccount.findMany() : []
    ])
  )
  function sheet(kind: AssetKind, count: number) {
    const s = book.addWorksheet(assetTitles[kind])
    s.addRow(headers[kind])
    overview.addRow([assetTitles[kind], count])
    return s
  }
  function color(cell: ExcelJS.Cell, state: string) {
    const colors: Record<string, string> = {
      EXPIRED: 'FFFECACA',
      URGENT: 'FFFECACA',
      EXPIRING: 'FFFEF3C7',
      WARNING: 'FFFEF3C7',
      NORMAL: 'FFDCFCE7'
    }
    if (colors[state]) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors[state] } }
  }
  const ss = sheet('servers', servers.length)
  servers.forEach((s, i) => {
    const row = ss.addRow([
      i + 1,
      s.provider,
      s.ip,
      s.sshAccount,
      secret(s.sshPasswordEncrypted),
      assetEnvLabels[s.env],
      s.purpose,
      iso(s.expireAt),
      assetPanelLabels[s.panelType],
      s.panelUrl,
      s.panelAccount,
      secret(s.panelPasswordEncrypted),
      s.name,
      s.sshPort,
      s.status,
      s.project?.name,
      admin ? s.cloudAccount?.provider : null,
      admin ? s.cloudAccount?.account : null,
      s.remark
    ])
    color(row.getCell(8), serverExpiry(s).expireUrgency)
  })
  const sv = sheet('services', services.length)
  services.forEach((s, i) =>
    sv.addRow([
      i + 1,
      s.name,
      s.systemModule,
      s.hostIp,
      s.port,
      s.redisDb,
      s.redisHost,
      assetEnvLabels[s.env],
      s.project?.name,
      s.remark
    ])
  )
  const ms = sheet('miniPrograms', minis.length)
  const labels: Record<string, string> = {
    EXPIRED: '已逾期',
    EXPIRING: '临期',
    NONE: '未设置',
    NORMAL: '正常'
  }
  minis.forEach((s, i) => {
    const state = miniExpiry(s).reviewUrgency
    const row = ms.addRow([
      i + 1,
      s.customerName,
      s.name,
      s.appId,
      secret(s.appSecretEncrypted),
      s.adminName,
      s.adminContact,
      iso(s.annualReviewDate),
      labels[state],
      s.project?.name,
      s.remark
    ])
    color(row.getCell(9), state)
  })
  if (domains.length > 0) {
    const ds = book.addWorksheet('域名与解析')
    ds.addRow([
      '序号',
      '域名',
      '所属主体',
      '云厂商',
      '托管方式',
      '解析记录数',
      '到期时间',
      '云端状态',
      '只读锁',
      '关联项目',
      '备注'
    ])
    overview.addRow(['域名与解析', domains.length])
    domains.forEach((d, i) => {
      const projectNames =
        d.domainProjects.length > 0
          ? d.domainProjects.map((dp) => dp.project.name)
          : d.project
            ? [d.project.name]
            : []
      const row = ds.addRow([
        i + 1,
        d.domainName,
        d.cloudAccount?.entityName ?? '手工登记',
        d.provider,
        assetDomainSourceLabels[d.source],
        d.recordCount,
        iso(d.expireAt),
        d.syncStatus === 'REMOVED' ? '云端已移除' : d.domainStatus || '正常',
        d.isReadOnly ? '已锁定' : '允许修改',
        projectNames.join('、') || null,
        d.remark
      ])
      color(row.getCell(7), domainExpiry(d).expireUrgency)
    })
  }
  if (admin) {
    const cs = sheet('cloudAccounts', clouds.length)
    clouds.forEach((s, i) =>
      cs.addRow([
        i + 1,
        s.provider,
        s.consoleUrl,
        s.account,
        secret(s.passwordEncrypted),
        s.entityName,
        s.contact,
        s.remark
      ])
    )
  }
  for (const s of book.worksheets) {
    s.views = [{ state: 'frozen', ySplit: 1 }]
    s.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    s.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334E68' } }
    s.columns.forEach((c) => {
      let width = 8
      c.eachCell?.((cell) => {
        width = Math.max(width, cell.text.replace(/[^\x00-\x7F]/g, 'xx').length + 2)
      })
      c.width = Math.min(width, 64)
    })
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}
