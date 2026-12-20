import crypto from 'node:crypto'
import { env } from '../config/env.js'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12

function getCandidateKeys(): Buffer[] {
  const candidates = [env.YUNXIAO_TOKEN_SECRET, `${env.JWT_SECRET}:yunxiao-pat-key-v1`].filter(Boolean)
  const seen = new Set<string>()
  const keys: Buffer[] = []
  for (const raw of candidates) {
    if (seen.has(raw)) continue
    seen.add(raw)
    keys.push(crypto.createHash('sha256').update(raw, 'utf8').digest())
  }
  return keys
}

function getKey(): Buffer {
  return getCandidateKeys()[0]
}

export function encryptSecret(plainText: string): string {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv)
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptSecret(cipherText: string): string {
  const parts = cipherText.split(':')
  if (parts.length !== 3) {
    throw new Error('已保存的云效令牌格式无效，请重新绑定')
  }
  const [ivHex, authTagHex, dataHex] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  const data = Buffer.from(dataHex, 'hex')
  if (iv.length !== IV_LENGTH || authTag.length !== 16) {
    throw new Error('已保存的云效令牌格式无效，请重新绑定')
  }
  let lastError: unknown
  for (const key of getCandidateKeys()) {
    try {
      const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
      decipher.setAuthTag(authTag)
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()])
      return decrypted.toString('utf8')
    } catch (err) {
      lastError = err
    }
  }
  throw lastError instanceof Error ? lastError : new Error('已保存的云效令牌解密失败')
}

export function maskToken(token: string): string {
  const trimmed = token.trim()
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 3)}****`
  }
  return `${trimmed.slice(0, 7)}****${trimmed.slice(-4)}`
}

function assetCandidateKeys(): Buffer[] {
  const candidates = [
    env.ASSET_SECRET_KEY,
    env.YUNXIAO_TOKEN_SECRET,
    `${env.JWT_SECRET}:asset-secret-key-v1`
  ].filter(Boolean)
  const seen = new Set<string>()
  const keys: Buffer[] = []
  for (const raw of candidates) {
    if (seen.has(raw)) continue
    seen.add(raw)
    keys.push(crypto.createHash('sha256').update(raw).digest())
  }
  return keys
}

function assetKey() {
  return assetCandidateKeys()[0]
}

export function encryptAssetSecret(value: string) {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, assetKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('hex')).join(':')
}

export function decryptAssetSecret(value: string) {
  const parts = value.split(':')
  if (parts.length !== 3) {
    throw new Error('已保存的加密凭据格式无效')
  }
  const [iv, tag, ciphertext] = parts.map(part => Buffer.from(part, 'hex'))
  if (iv.length !== IV_LENGTH || tag.length !== 16) {
    throw new Error('已保存的加密凭据格式无效')
  }
  let lastError: unknown
  for (const key of assetCandidateKeys()) {
    try {
      const cipher = crypto.createDecipheriv(ALGORITHM, key, iv)
      cipher.setAuthTag(tag)
      return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8')
    } catch (err) {
      lastError = err
    }
  }
  throw lastError instanceof Error ? lastError : new Error('已保存的加密凭据解密失败')
}

export function maskAssetSecret(value: string) {
  return value.length > 12 ? `${value.slice(0, 4)}****${value.slice(-4)}` : '••••••••'
}
