import zlib from 'node:zlib'

export interface WgtManifestMeta {
  uniAppId: string | null
  appName: string | null
  versionName: string | null
  versionCode: number | null
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_DIR_SIGNATURE = 0x02014b50
const LOCAL_FILE_SIGNATURE = 0x04034b50
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65557)
  for (let offset = buffer.length - 22; offset >= minOffset; offset--) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      return offset
    }
  }
  return -1
}

function stripJsonComments(input: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = input[i + 1]
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < input.length && input[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++
      i++
      continue
    }
    out += ch
  }
  return out
}

/**
 * 零依赖解析 UniApp `.wgt`（ZIP 归档）根目录下的 `manifest.json`，
 * 提取应用 ID、名称、展示版本号及整数版本码。解析失败时安全返回 null，不阻断上传。
 */
export function extractWgtManifestMeta(buffer: Buffer): WgtManifestMeta | null {
  try {
    if (buffer.length < 22) return null
    const eocdOffset = findEocdOffset(buffer)
    if (eocdOffset < 0) return null

    const totalEntries = buffer.readUInt16LE(eocdOffset + 10)
    const cdSize = buffer.readUInt32LE(eocdOffset + 12)
    const cdOffset = buffer.readUInt32LE(eocdOffset + 16)
    if (cdOffset + cdSize > buffer.length) return null

    let cursor = cdOffset
    for (let idx = 0; idx < totalEntries && cursor + 46 <= cdOffset + cdSize; idx++) {
      if (buffer.readUInt32LE(cursor) !== CENTRAL_DIR_SIGNATURE) break

      const compressionMethod = buffer.readUInt16LE(cursor + 10)
      const compressedSize = buffer.readUInt32LE(cursor + 20)
      const uncompressedSize = buffer.readUInt32LE(cursor + 24)
      const fileNameLen = buffer.readUInt16LE(cursor + 28)
      const extraLen = buffer.readUInt16LE(cursor + 30)
      const commentLen = buffer.readUInt16LE(cursor + 32)
      const localHeaderOffset = buffer.readUInt32LE(cursor + 42)

      const nameStart = cursor + 46
      const nameEnd = nameStart + fileNameLen
      if (nameEnd > buffer.length) break
      const rawName = buffer.subarray(nameStart, nameEnd).toString('utf8')
      const normalizedName = rawName.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()

      cursor = nameEnd + extraLen + commentLen

      if (normalizedName !== 'manifest.json') continue
      if (uncompressedSize > MAX_MANIFEST_BYTES || compressedSize > MAX_MANIFEST_BYTES) {
        return null
      }
      if (localHeaderOffset + 30 > buffer.length) return null
      if (buffer.readUInt32LE(localHeaderOffset) !== LOCAL_FILE_SIGNATURE) return null

      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
      const dataEnd = dataStart + compressedSize
      if (dataEnd > buffer.length) return null

      const rawData = buffer.subarray(dataStart, dataEnd)
      let contentBuf: Buffer
      if (compressionMethod === 0) {
        contentBuf = rawData
      } else if (compressionMethod === 8) {
        contentBuf = zlib.inflateRawSync(rawData, { maxOutputLength: MAX_MANIFEST_BYTES })
      } else {
        return null
      }

      const rawText = contentBuf.toString('utf8').replace(/^\uFEFF/, '').trim()
      const parsed = JSON.parse(stripJsonComments(rawText)) as {
        id?: unknown
        name?: unknown
        version?: { name?: unknown; code?: unknown }
      }

      const uniAppId = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim().slice(0, 64) : null
      const appName = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 100) : null
      const versionName =
        typeof parsed.version?.name === 'string' && parsed.version.name.trim()
          ? parsed.version.name.trim().slice(0, 64)
          : null
      const rawCode = parsed.version?.code
      const parsedCode =
        typeof rawCode === 'number'
          ? rawCode
          : typeof rawCode === 'string' && /^\d+$/.test(rawCode.trim())
            ? Number(rawCode.trim())
            : NaN
      const versionCode = Number.isInteger(parsedCode) && parsedCode > 0 ? parsedCode : null

      if (!uniAppId && !appName && !versionName && versionCode === null) return null
      return { uniAppId, appName, versionName, versionCode }
    }
    return null
  } catch {
    return null
  }
}
