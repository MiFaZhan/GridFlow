import { Client, type ClientChannel } from 'ssh2'
import type {
  AssetEnv,
  ServerLogContainerDTO,
  ServerLogDirDTO,
  ServerLogFileDTO,
  ServerLogSourceType,
  ServerLogSourcesDTO,
  ServerLogTailResultDTO,
  ServerSshCredentialSource,
  ServerSshCredentialStatusDTO
} from '@proj-manager/shared'
import { prisma } from '../../lib/prisma.js'
import { decryptAssetSecret, encryptAssetSecret, maskAssetSecret } from '../../lib/crypto.js'
import { fail } from './schema.js'

const SSH_CONNECT_TIMEOUT_MS = 10_000
const SSH_INTERNAL_CONNECT_TIMEOUT_MS = 4_000
const SSH_EXEC_TIMEOUT_MS = 20_000
const MAX_TAIL_BYTES = 1_500_000

const DOCKER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/
const LOG_FILE_PATH_RE = /^\/[a-zA-Z0-9_./:@+-]{1,500}$/
const ALLOWED_LOG_EXT_RE = /\.(log|out|txt)(\.\d+)?$/i

export type ServerSshErrorCode = 'SSH_CREDENTIAL_REQUIRED' | 'SSH_AUTH_FAILED' | 'SSH_CONNECT_FAILED'

export class ServerSshError extends Error {
  statusCode: number
  code: ServerSshErrorCode
  credentialSource: ServerSshCredentialSource

  constructor(
    statusCode: number,
    code: ServerSshErrorCode,
    credentialSource: ServerSshCredentialSource,
    message: string
  ) {
    super(message)
    this.name = 'ServerSshError'
    this.statusCode = statusCode
    this.code = code
    this.credentialSource = credentialSource
  }
}

export interface ServerSshContext {
  id: number
  name: string
  ip: string
  internalIp: string | null
  env: AssetEnv
  port: number
  username: string
  password: string
  credentialSource: 'PERSONAL' | 'SERVER'
  connectedHost?: string
  usedInternalIp?: boolean
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function validateLogTarget(sourceType: ServerLogSourceType, target: string): string {
  const trimmed = target.trim()
  if (sourceType === 'DOCKER') {
    if (!DOCKER_NAME_RE.test(trimmed)) {
      fail(400, 'Docker 容器名称格式无效')
    }
    return trimmed
  }
  if (!LOG_FILE_PATH_RE.test(trimmed) || trimmed.includes('..') || !ALLOWED_LOG_EXT_RE.test(trimmed)) {
    fail(400, '仅允许查看合法的 .log / .out / .txt 日志文件路径')
  }
  return trimmed
}

export function mapSshError(
  err: unknown,
  ip: string,
  port: number,
  credentialSource: ServerSshCredentialSource = 'SERVER'
): ServerSshError {
  if (err instanceof ServerSshError) return err
  const msg = err instanceof Error ? err.message : String(err)
  const lower = msg.toLowerCase()
  if (lower.includes('all configured authentication methods failed') || lower.includes('authentication')) {
    const hint =
      credentialSource === 'PERSONAL'
        ? `您保存的 SSH 凭据认证失败（${ip}:${port}），可能密码已变更，请重新录入`
        : `管理员托管的 SSH 凭据认证失败（${ip}:${port}），可录入您的个人 SSH 凭据继续`
    return new ServerSshError(400, 'SSH_AUTH_FAILED', credentialSource, hint)
  }
  if (lower.includes('econnrefused')) {
    return new ServerSshError(
      502,
      'SSH_CONNECT_FAILED',
      credentialSource,
      `无法连接到 ${ip}:${port}，请确认目标机 SSH 服务已启动`
    )
  }
  if (lower.includes('timed out') || lower.includes('etimedout') || lower.includes('ehostunreach')) {
    return new ServerSshError(
      504,
      'SSH_CONNECT_FAILED',
      credentialSource,
      `连接 ${ip}:${port} 超时，请检查网络连通性或安全组策略`
    )
  }
  return new ServerSshError(502, 'SSH_CONNECT_FAILED', credentialSource, `SSH 连接异常：${msg}`)
}

export async function getServerSshCredentialStatus(
  serverId: number,
  userId: number
): Promise<ServerSshCredentialStatusDTO> {
  const [server, personal] = await Promise.all([
    prisma.assetServer.findUnique({
      where: { id: serverId },
      select: { id: true, sshAccount: true, sshPasswordEncrypted: true }
    }),
    prisma.userServerSshCredential.findUnique({
      where: { userId_serverId: { userId, serverId } },
      select: { sshAccount: true, sshPasswordMask: true, lastVerifiedAt: true }
    })
  ])
  if (!server) fail(404, '服务器不存在')
  const hasPersonal = Boolean(personal)
  const hasServerDefault = Boolean(server.sshAccount?.trim() && server.sshPasswordEncrypted)
  const source: ServerSshCredentialSource = hasPersonal
    ? 'PERSONAL'
    : hasServerDefault
      ? 'SERVER'
      : 'NONE'

  return {
    source,
    hasPersonal,
    personalAccount: personal?.sshAccount ?? null,
    personalPasswordMask: personal?.sshPasswordMask ?? null,
    personalLastVerifiedAt: personal?.lastVerifiedAt ? personal.lastVerifiedAt.toISOString() : null,
    hasServerDefault,
    serverAccount: server.sshAccount ?? null
  }
}

export async function loadServerSshContext(serverId: number, userId: number): Promise<ServerSshContext> {
  const [server, personal] = await Promise.all([
    prisma.assetServer.findUnique({
      where: { id: serverId },
      select: {
        id: true,
        name: true,
        ip: true,
        internalIp: true,
        env: true,
        status: true,
        sshPort: true,
        sshAccount: true,
        sshPasswordEncrypted: true
      }
    }),
    prisma.userServerSshCredential.findUnique({
      where: { userId_serverId: { userId, serverId } },
      select: { sshAccount: true, sshPasswordEncrypted: true }
    })
  ])

  if (!server) fail(404, '服务器不存在')
  if (server.status === 'DEPRECATED') fail(400, '该服务器已标记为废弃，暂不支持查看实时日志')

  // 1. Prefer user's personal encrypted credential if configured
  if (personal) {
    try {
      const password = decryptAssetSecret(personal.sshPasswordEncrypted)
      return {
        id: server.id,
        name: server.name,
        ip: server.ip,
        internalIp: server.internalIp?.trim() || null,
        env: server.env,
        port: server.sshPort || 22,
        username: personal.sshAccount.trim(),
        password,
        credentialSource: 'PERSONAL'
      }
    } catch {
      throw new ServerSshError(
        400,
        'SSH_AUTH_FAILED',
        'PERSONAL',
        '您保存的 SSH 密码解密失败，请重新录入'
      )
    }
  }

  // 2. Fall back to admin-configured server credential
  if (server.sshAccount?.trim() && server.sshPasswordEncrypted) {
    try {
      const password = decryptAssetSecret(server.sshPasswordEncrypted)
      return {
        id: server.id,
        name: server.name,
        ip: server.ip,
        internalIp: server.internalIp?.trim() || null,
        env: server.env,
        port: server.sshPort || 22,
        username: server.sshAccount.trim(),
        password,
        credentialSource: 'SERVER'
      }
    } catch {
      throw new ServerSshError(
        400,
        'SSH_AUTH_FAILED',
        'SERVER',
        '管理员托管的 SSH 密码解密失败，可录入您的个人 SSH 凭据继续'
      )
    }
  }

  // 3. Neither configured
  throw new ServerSshError(
    400,
    'SSH_CREDENTIAL_REQUIRED',
    'NONE',
    '该服务器尚未配置 SSH 密码，请输入您的 SSH 账号与密码后查看日志'
  )
}

function connectSingleHost(
  host: string,
  ctx: ServerSshContext,
  timeoutMs: number
): Promise<Client> {
  return new Promise((resolve, reject) => {
    const conn = new Client()
    let settled = false
    const onError = (err: Error) => {
      if (settled) return
      settled = true
      conn.end()
      reject(mapSshError(err, host, ctx.port, ctx.credentialSource))
    }
    conn.once('ready', () => {
      if (settled) return
      settled = true
      conn.removeListener('error', onError)
      resolve(conn)
    })
    conn.once('error', onError)
    conn.connect({
      host,
      port: ctx.port,
      username: ctx.username,
      password: ctx.password,
      readyTimeout: timeoutMs,
      keepaliveInterval: 10_000,
      keepaliveCountMax: 3
    })
  })
}

export async function connectSsh(ctx: ServerSshContext): Promise<Client> {
  const internal = ctx.internalIp?.trim()
  if (internal && internal !== ctx.ip) {
    try {
      const conn = await connectSingleHost(internal, ctx, SSH_INTERNAL_CONNECT_TIMEOUT_MS)
      ctx.connectedHost = internal
      ctx.usedInternalIp = true
      return conn
    } catch (err) {
      // Only fall back to public IP on network/timeout errors, NOT on auth failure
      if (err instanceof ServerSshError && err.code === 'SSH_AUTH_FAILED') {
        throw err
      }
    }
  }
  const conn = await connectSingleHost(ctx.ip, ctx, SSH_CONNECT_TIMEOUT_MS)
  ctx.connectedHost = ctx.ip
  ctx.usedInternalIp = false
  return conn
}

export async function verifyAndSavePersonalSshCredential(
  serverId: number,
  userId: number,
  input: { sshAccount: string; sshPassword: string }
): Promise<{ server: { id: number; name: string; ip: string }; status: ServerSshCredentialStatusDTO }> {
  const server = await prisma.assetServer.findUnique({
    where: { id: serverId },
    select: { id: true, name: true, ip: true, internalIp: true, env: true, status: true, sshPort: true }
  })
  if (!server) fail(404, '服务器不存在')
  if (server.status === 'DEPRECATED') fail(400, '该服务器已标记为废弃')

  const username = input.sshAccount.trim()
  const password = input.sshPassword

  // Verify SSH login before persisting
  const conn = await connectSsh({
    id: server.id,
    name: server.name,
    ip: server.ip,
    internalIp: server.internalIp?.trim() || null,
    env: server.env,
    port: server.sshPort || 22,
    username,
    password,
    credentialSource: 'PERSONAL'
  })
  conn.end()

  await prisma.userServerSshCredential.upsert({
    where: { userId_serverId: { userId, serverId } },
    create: {
      userId,
      serverId,
      sshAccount: username,
      sshPasswordEncrypted: encryptAssetSecret(password),
      sshPasswordMask: maskAssetSecret(password),
      lastVerifiedAt: new Date()
    },
    update: {
      sshAccount: username,
      sshPasswordEncrypted: encryptAssetSecret(password),
      sshPasswordMask: maskAssetSecret(password),
      lastVerifiedAt: new Date()
    }
  })

  const status = await getServerSshCredentialStatus(serverId, userId)
  return { server: { id: server.id, name: server.name, ip: server.ip }, status }
}

export async function deletePersonalSshCredential(
  serverId: number,
  userId: number
): Promise<{ server: { id: number; name: string; ip: string }; status: ServerSshCredentialStatusDTO }> {
  const server = await prisma.assetServer.findUnique({
    where: { id: serverId },
    select: { id: true, name: true, ip: true }
  })
  if (!server) fail(404, '服务器不存在')

  await prisma.userServerSshCredential.deleteMany({
    where: { userId, serverId }
  })

  const status = await getServerSshCredentialStatus(serverId, userId)
  return { server, status }
}

async function execSshCommand(
  ctx: ServerSshContext,
  command: string,
  options: { timeoutMs?: number; maxBytes?: number } = {}
): Promise<{ output: string; truncated: boolean }> {
  const timeoutMs = options.timeoutMs ?? SSH_EXEC_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_TAIL_BYTES
  const conn = await connectSsh(ctx)

  return new Promise((resolve, reject) => {
    let settled = false
    let totalBytes = 0
    let truncated = false
    const chunks: Buffer[] = []
    let activeStream: ClientChannel | null = null

    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        activeStream?.close()
      } catch {
        // ignore
      }
      conn.end()
      if (err) {
        reject(err)
      } else {
        resolve({ output: Buffer.concat(chunks).toString('utf8'), truncated })
      }
    }

    const timer = setTimeout(() => {
      finish(
        new ServerSshError(
          504,
          'SSH_CONNECT_FAILED',
          ctx.credentialSource,
          '远程日志命令执行超时，请缩小行数或稍后重试'
        )
      )
    }, timeoutMs)

    const onChunk = (data: Buffer) => {
      if (settled || truncated) return
      if (totalBytes + data.length > maxBytes) {
        const remain = maxBytes - totalBytes
        if (remain > 0) chunks.push(data.subarray(0, remain))
        truncated = true
        totalBytes = maxBytes
        return
      }
      chunks.push(data)
      totalBytes += data.length
    }

    conn.exec(command, (err, stream) => {
      if (err) {
        finish(mapSshError(err, ctx.ip, ctx.port, ctx.credentialSource))
        return
      }
      activeStream = stream
      stream.on('data', onChunk)
      stream.stderr.on('data', onChunk)
      stream.on('close', () => finish())
      stream.on('error', (streamErr: Error) =>
        finish(mapSshError(streamErr, ctx.ip, ctx.port, ctx.credentialSource))
      )
    })
  })
}

const DISCOVERY_SCRIPT = `
echo "===DOCKER==="
if command -v docker >/dev/null 2>&1; then
  docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}' 2>/dev/null || true
fi
echo "===PORTS==="
ss -tlnp 2>/dev/null | grep -E 'java|node|python' || true
echo "===PROCS==="
ps -eo pid,args 2>/dev/null | grep -E '[j]ava .*-jar' || true
echo "===LOG_DIRS==="
CANDIDATES=""
for p in $(ps -eo args 2>/dev/null | grep -E '[j]ava .*-jar' | sed -n 's/.*-jar[[:space:]]\\+\\([^[:space:]]*\\).*/\\1/p'); do
  if [ -n "$p" ] && [ "\${p#/}" != "$p" ]; then
    d="$(dirname "$p")/logs"
    [ -d "$d" ] && CANDIDATES="$CANDIDATES\\n$d"
  fi
done
for d in /data/java-project/*/logs /root/logs /www/wwwlogs; do
  [ -d "$d" ] && CANDIDATES="$CANDIDATES\\n$d"
done
printf "%b\\n" "$CANDIDATES" | awk 'NF && !seen[$0]++' | while IFS= read -r dir; do
  printf 'DIR\\t%s\\n' "$dir"
  find "$dir" -maxdepth 1 -type f \\( -name '*.log' -o -name '*.out' \\) -printf '%T@\\t%s\\t%p\\n' 2>/dev/null | sort -rn | head -n 20 | while IFS= read -r line; do
    printf 'FILE\\t%s\\n' "$line"
  done
done
`

export function parseDiscoveryOutput(raw: string): {
  containers: ServerLogContainerDTO[]
  logDirs: ServerLogDirDTO[]
} {
  const sections: Record<string, string[]> = {}
  let current = ''
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (line.startsWith('===') && line.endsWith('===')) {
      current = line.slice(3, -3)
      sections[current] = []
      continue
    }
    if (current && line) {
      sections[current].push(line)
    }
  }

  const containers: ServerLogContainerDTO[] = []
  for (const line of sections.DOCKER ?? []) {
    const [name = '', image = '', status = '', ports = ''] = line.split('\t')
    if (!name || !DOCKER_NAME_RE.test(name)) continue
    containers.push({
      name,
      image,
      status,
      ports,
      running: status.toLowerCase().startsWith('up')
    })
  }
  containers.sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name))

  const pidPorts = new Map<number, number[]>()
  for (const line of sections.PORTS ?? []) {
    const portMatch = line.match(/:(\d+)\s+/)
    const pidMatch = line.match(/pid=(\d+)/)
    if (portMatch && pidMatch) {
      const port = Number(portMatch[1])
      const pid = Number(pidMatch[1])
      const list = pidPorts.get(pid) ?? []
      if (!list.includes(port)) list.push(port)
      pidPorts.set(pid, list)
    }
  }

  const dirPorts = new Map<string, number[]>()
  for (const line of sections.PROCS ?? []) {
    const m = line.trim().match(/^(\d+)\s+.*-jar\s+(\/\S+)/)
    if (!m) continue
    const pid = Number(m[1])
    const jarPath = m[2]
    const lastSlash = jarPath.lastIndexOf('/')
    if (lastSlash <= 0) continue
    const logDir = `${jarPath.slice(0, lastSlash)}/logs`
    const ports = pidPorts.get(pid) ?? []
    if (ports.length > 0) {
      const existing = dirPorts.get(logDir) ?? []
      for (const p of ports) {
        if (!existing.includes(p)) existing.push(p)
      }
      dirPorts.set(logDir, existing)
    }
  }

  const logDirs: ServerLogDirDTO[] = []
  let activeDir: ServerLogDirDTO | null = null
  for (const line of sections.LOG_DIRS ?? []) {
    if (line.startsWith('DIR\t')) {
      const dirPath = line.slice(4).trim()
      if (!dirPath) continue
      const segments = dirPath.split('/').filter(Boolean)
      const label =
        segments.length >= 2 && segments[segments.length - 1] === 'logs'
          ? segments[segments.length - 2]
          : dirPath
      activeDir = {
        label,
        dirPath,
        ports: (dirPorts.get(dirPath) ?? []).sort((a, b) => a - b),
        files: [],
        defaultFilePath: null
      }
      logDirs.push(activeDir)
    } else if (line.startsWith('FILE\t') && activeDir) {
      const parts = line.split('\t')
      if (parts.length < 4) continue
      const mtimeSec = Number(parts[1])
      const size = Number(parts[2])
      const filePath = parts[3].trim()
      if (!LOG_FILE_PATH_RE.test(filePath) || !ALLOWED_LOG_EXT_RE.test(filePath)) continue
      const name = filePath.slice(filePath.lastIndexOf('/') + 1)
      const file: ServerLogFileDTO = {
        name,
        path: filePath,
        size: Number.isFinite(size) ? size : 0,
        mtime: Number.isFinite(mtimeSec) ? new Date(mtimeSec * 1000).toISOString() : ''
      }
      activeDir.files.push(file)
    }
  }

  const nonEmptyDirs = logDirs
    .filter((d) => d.files.length > 0)
    .map((d) => {
      const firstNonEmpty = d.files.find((f) => f.size > 0 && !f.name.startsWith('gc.log'))
      const fallback = d.files.find((f) => f.size > 0) ?? d.files[0]
      return {
        ...d,
        defaultFilePath: (firstNonEmpty ?? fallback)?.path ?? null
      }
    })

  return { containers, logDirs: nonEmptyDirs }
}

export async function discoverServerLogSourcesByContext(ctx: ServerSshContext): Promise<ServerLogSourcesDTO> {
  const { output } = await execSshCommand(ctx, DISCOVERY_SCRIPT, { timeoutMs: 15_000, maxBytes: 512_000 })
  const { containers, logDirs } = parseDiscoveryOutput(output)
  return {
    server: { id: ctx.id, name: ctx.name, ip: ctx.ip, env: ctx.env },
    credentialSource: ctx.credentialSource,
    sshAccount: ctx.username,
    sshHost: ctx.connectedHost ?? ctx.ip,
    usedInternalIp: Boolean(ctx.usedInternalIp),
    containers,
    logDirs,
    discoveredAt: new Date().toISOString()
  }
}

export async function discoverServerLogSources(serverId: number, userId: number): Promise<ServerLogSourcesDTO> {
  const ctx = await loadServerSshContext(serverId, userId)
  return discoverServerLogSourcesByContext(ctx)
}

export function buildLogCommand(params: {
  sourceType: ServerLogSourceType
  target: string
  lines: number
  keyword?: string
  follow: boolean
}): string {
  const target = validateLogTarget(params.sourceType, params.target)
  const lines = Math.min(Math.max(Math.floor(params.lines), 10), 2000)
  const kw = params.keyword?.trim()
  const quotedTarget = shellQuote(target)

  if (params.follow) {
    const baseCmd =
      params.sourceType === 'DOCKER'
        ? `docker logs --tail ${lines} --timestamps -f ${quotedTarget} 2>&1`
        : `tail -n ${lines} -F -- ${quotedTarget} 2>&1`
    if (kw) {
      return `${baseCmd} | grep --line-buffered -i -F -- ${shellQuote(kw)}`
    }
    return baseCmd
  }

  const preLines = kw ? Math.min(lines * 5, 5000) : lines
  const baseCmd =
    params.sourceType === 'DOCKER'
      ? `docker logs --tail ${preLines} --timestamps ${quotedTarget} 2>&1`
      : `tail -n ${preLines} -- ${quotedTarget} 2>&1`
  if (kw) {
    return `${baseCmd} | grep -i -F -- ${shellQuote(kw)} | tail -n ${lines}`
  }
  return baseCmd
}

export async function fetchServerLogTail(
  serverId: number,
  userId: number,
  params: { sourceType: ServerLogSourceType; target: string; lines: number; keyword?: string }
): Promise<{ ctx: ServerSshContext; result: ServerLogTailResultDTO }> {
  const ctx = await loadServerSshContext(serverId, userId)
  const cmd = buildLogCommand({ ...params, follow: false })
  const { output, truncated } = await execSshCommand(ctx, cmd)
  const lineCount = output
    ? output.split(/\r?\n/).filter((l, i, arr) => i < arr.length - 1 || l.length > 0).length
    : 0
  return {
    ctx,
    result: {
      content: output,
      lineCount,
      truncated,
      fetchedAt: new Date().toISOString()
    }
  }
}
