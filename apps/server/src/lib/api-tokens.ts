import crypto from 'node:crypto'
import { prisma } from './prisma.js'

/** 令牌前缀，便于在日志/界面里一眼认出这是 GridFlow 的 API Token */
export const TOKEN_PREFIX = 'gf_'

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex')
}

export function generateToken(): { token: string; prefix: string; tokenHash: string } {
  const raw = `${TOKEN_PREFIX}${crypto.randomBytes(24).toString('hex')}`
  return { token: raw, prefix: raw.slice(0, 11), tokenHash: hashToken(raw) }
}

export interface TokenPrincipal {
  id: number
  username: string
  realName: string
  role: 'ADMIN' | 'MEMBER'
  tokenId: number
}

/**
 * 用 `Authorization: Bearer gf_xxx` 解析出身份。
 * 只做「这枚 token 是谁的」这一件事；权限判断仍由各路由既有逻辑负责。
 */
export async function resolveTokenUser(token: string): Promise<TokenPrincipal | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null
  const row = await prisma.apiToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: { select: { id: true, username: true, realName: true, role: true, isActive: true } }
    }
  })
  if (!row) return null
  if (row.revokedAt) return null
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) return null
  if (!row.user.isActive) return null

  // lastUsedAt 每 60 秒最多写一次，避免每次请求都打库
  const stale = !row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000
  if (stale) {
    void prisma.apiToken
      .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined)
  }

  return {
    id: row.user.id,
    username: row.user.username,
    realName: row.user.realName,
    role: row.user.role,
    tokenId: row.id
  }
}

export async function createToken(userId: number, name: string, note = '', expiresAt?: Date | null) {
  const { token, prefix, tokenHash } = generateToken()
  const row = await prisma.apiToken.create({
    data: { userId, name, note, prefix, tokenHash, expiresAt: expiresAt ?? null }
  })
  // 明文只在此刻返回一次
  return { token, record: row }
}

export function maskToken(prefix: string): string {
  return `${prefix}••••••••••••`
}
