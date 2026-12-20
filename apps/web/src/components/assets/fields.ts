import { assetEnvLabels, assetPanelLabels, assetStatusLabels, type AssetKind } from '@proj-manager/shared'
export interface Field {
  key: string
  label: string
  type?: 'secret' | 'number' | 'date' | 'select' | 'project' | 'cloud' | 'host'
  required?: boolean
  options?: Record<string, string>
  initial?: string | number
}
const project: Field = { key: 'projectId', label: '关联项目', type: 'project' }
const remark: Field = { key: 'remark', label: '备注' }
export const providers = Object.fromEntries(['阿里云', '华为云', '腾讯云', '其他'].map((v) => [v, v]))
export const fields: Record<AssetKind, Field[]> = {
  servers: [
    { key: 'name', label: '服务器别名', required: true },
    { key: 'provider', label: '云厂商', type: 'select', options: providers, required: true },
    { key: 'ip', label: '公网 IP 地址', required: true },
    { key: 'internalIp', label: '内网 IP（优先用于内网 SSH）' },
    { key: 'env', label: '环境', type: 'select', options: assetEnvLabels, initial: 'PROD' },
    { key: 'purpose', label: '用途' },
    { key: 'status', label: '运行状态', type: 'select', options: assetStatusLabels, initial: 'ACTIVE' },
    { key: 'expireAt', label: '到期时间', type: 'date' },
    { key: 'sshPort', label: 'SSH 端口', type: 'number', initial: 22 },
    { key: 'sshAccount', label: 'SSH 账号' },
    { key: 'sshPassword', label: 'SSH 密码', type: 'secret' },
    { key: 'panelType', label: '面板类型', type: 'select', options: assetPanelLabels, initial: 'NONE' },
    { key: 'panelUrl', label: '面板地址' },
    { key: 'panelAccount', label: '面板账号' },
    { key: 'panelPassword', label: '面板密码', type: 'secret' },
    project,
    { key: 'cloudAccountId', label: '关联云账号', type: 'cloud' },
    remark
  ],
  services: [
    { key: 'name', label: '服务名称', required: true },
    { key: 'systemModule', label: '所属系统/模块' },
    { key: 'serverId', label: '已有服务器', type: 'host' },
    { key: 'hostIp', label: '部署服务器 IP', required: true },
    { key: 'port', label: '服务端口', type: 'number', required: true },
    { key: 'redisHost', label: 'Redis 地址' },
    { key: 'redisDb', label: 'Redis 数据库序号', type: 'number' },
    {
      key: 'env',
      label: '环境',
      type: 'select',
      options: { PROD: '生产', TEST: '测试', STAGING: '预发布' },
      initial: 'PROD'
    },
    project,
    remark
  ],
  miniPrograms: [
    { key: 'customerName', label: '客户名称', required: true },
    { key: 'name', label: '小程序名称', required: true },
    { key: 'appId', label: 'AppID', required: true },
    { key: 'appSecret', label: 'AppSecret', type: 'secret' },
    { key: 'adminName', label: '管理员姓名' },
    { key: 'adminContact', label: '管理员手机/微信' },
    { key: 'annualReviewDate', label: '年审到期日', type: 'date' },
    project,
    remark
  ],
  cloudAccounts: [
    { key: 'provider', label: '云厂商', type: 'select', options: providers, required: true },
    { key: 'entityName', label: '实名主体', required: true },
    { key: 'consoleUrl', label: '控制台地址' },
    { key: 'account', label: '登录账号', required: true },
    { key: 'password', label: '登录密码', type: 'secret' },
    { key: 'contact', label: '关联手机/邮箱' },
    remark
  ]
}
