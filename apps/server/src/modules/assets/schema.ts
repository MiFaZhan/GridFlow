import { z } from 'zod'
import { ASSET_ENV_LIST, ASSET_PANEL_TYPE_LIST, ASSET_SERVER_STATUS_LIST } from '@proj-manager/shared'
import { encryptAssetSecret, maskAssetSecret } from '../../lib/crypto.js'

const required = (n: number) => z.string().trim().min(1).max(n)
const optional = (n: number) => z.string().max(n).nullish()
const secret = optional(4096)
const url = z
  .string()
  .max(512)
  .url()
  .regex(/^https?:\/\//i)
  .nullish()
const reference = z.number().int().positive().nullish()
export const dateString = z.string().date()
const date = dateString.nullish().transform((s) => (s ? new Date(s) : s))
const port = z.number().int().min(1).max(65535)
const ip = z.string().ip()
const remark = optional(8000)
export const cloudSchema = z.object({
  provider: z.enum(['阿里云', '华为云', '腾讯云', '其他']),
  entityName: required(128),
  account: required(128),
  consoleUrl: url,
  password: secret,
  contact: optional(128),
  remark
})
export const serverSchema = z.object({
  name: required(100),
  ip,
  internalIp: z
    .string()
    .trim()
    .ip()
    .or(z.literal(''))
    .nullish()
    .transform((v) => (v ? v : null)),
  provider: required(32),
  env: z.enum(ASSET_ENV_LIST).default('PROD'),
  purpose: z.string().max(255).default(''),
  status: z.enum(ASSET_SERVER_STATUS_LIST).default('ACTIVE'),
  expireAt: date,
  sshPort: port.default(22),
  sshAccount: optional(64),
  sshPassword: secret,
  panelType: z.enum(ASSET_PANEL_TYPE_LIST).default('NONE'),
  panelUrl: url,
  panelAccount: optional(64),
  panelPassword: secret,
  projectId: reference,
  cloudAccountId: reference,
  remark
})
export const serviceSchema = z.object({
  name: required(128),
  systemModule: z.string().max(128).default(''),
  hostIp: ip.optional(),
  serverId: reference,
  port,
  env: z.enum(['PROD', 'TEST', 'STAGING']).default('PROD'),
  redisHost: optional(64),
  redisDb: z.number().int().nonnegative().max(2147483647).nullish(),
  projectId: reference,
  remark
})
export const miniSchema = z.object({
  name: required(128),
  customerName: required(128),
  appId: required(64),
  appSecret: secret,
  adminName: optional(64),
  adminContact: optional(128),
  annualReviewDate: date,
  projectId: reference,
  remark
})

export function secretFields<K extends string>(key: K, value: string | null | undefined) {
  return (
    value === undefined
      ? {}
      : {
          [key + 'Encrypted']: value ? encryptAssetSecret(value) : null,
          [key + 'Mask']: value ? maskAssetSecret(value) : null
        }
  ) as Partial<Record<`${K}Encrypted` | `${K}Mask`, string | null>>
}
export function serverData<T extends Partial<z.infer<typeof serverSchema>>>({
  sshPassword,
  panelPassword,
  ...rest
}: T) {
  return {
    ...rest,
    ...secretFields('sshPassword', sshPassword),
    ...secretFields('panelPassword', panelPassword)
  }
}
export function miniData<T extends Partial<z.infer<typeof miniSchema>>>({ appSecret, ...rest }: T) {
  return { ...rest, ...secretFields('appSecret', appSecret) }
}
export function cloudData<T extends Partial<z.infer<typeof cloudSchema>>>({ password, ...rest }: T) {
  return { ...rest, ...secretFields('password', password) }
}
export function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
