import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma.js'
import { recordAssetAudit } from './formatters.js'
import {
  buildLogCommand,
  connectSsh,
  deletePersonalSshCredential,
  discoverServerLogSources,
  fetchServerLogTail,
  getServerSshCredentialStatus,
  loadServerSshContext,
  mapSshError,
  validateLogTarget,
  verifyAndSavePersonalSshCredential
} from './server-logs.js'

const idParam = (params: unknown) => z.object({ id: z.coerce.number().int().positive() }).parse(params).id
const MAX_STREAM_DURATION_MS = 15 * 60 * 1000

const credentialBodySchema = z.object({
  sshAccount: z.string().trim().min(1).max(64),
  sshPassword: z.string().min(1).max(256)
})

const tailBodySchema = z.object({
  sourceType: z.enum(['DOCKER', 'FILE']),
  target: z.string().trim().min(1).max(512),
  lines: z.coerce.number().int().min(10).max(2000).default(200),
  keyword: z.string().trim().max(120).optional()
})

const streamQuerySchema = z.object({
  sourceType: z.enum(['DOCKER', 'FILE']),
  target: z.string().trim().min(1).max(512),
  lines: z.coerce.number().int().min(10).max(1000).default(150),
  keyword: z.string().trim().max(120).optional()
})

export function registerServerLogRoutes(app: FastifyInstance) {
  const auth = { preHandler: [app.requirePermission('asset:server:logs')] }

  app.get('/servers/:id/logs/credential', auth, async (req) => {
    const id = idParam(req.params)
    return getServerSshCredentialStatus(id, req.user.id)
  })

  app.put('/servers/:id/logs/credential', auth, async (req) => {
    const id = idParam(req.params)
    const body = credentialBodySchema.parse(req.body)
    const { server, status } = await verifyAndSavePersonalSshCredential(id, req.user.id, body)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'SERVER',
      id,
      `${server.name} (${server.ip})`,
      'SAVE_SSH_CREDENTIAL',
      `保存个人 SSH 凭据（账号：${body.sshAccount}）`
    )
    return status
  })

  app.delete('/servers/:id/logs/credential', auth, async (req) => {
    const id = idParam(req.params)
    const { server, status } = await deletePersonalSshCredential(id, req.user.id)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'SERVER',
      id,
      `${server.name} (${server.ip})`,
      'DELETE_SSH_CREDENTIAL',
      '清除个人 SSH 凭据'
    )
    return status
  })

  app.get('/servers/:id/logs/sources', auth, async (req) => {
    const id = idParam(req.params)
    const data = await discoverServerLogSources(id, req.user.id)
    await recordAssetAudit(
      prisma,
      req.user.id,
      'SERVER',
      id,
      `${data.server.name} (${data.server.ip})`,
      'DISCOVER_LOGS',
      `[${data.credentialSource}] 发现 ${data.containers.length} 个容器，${data.logDirs.length} 个日志目录`
    )
    return data
  })

  app.post('/servers/:id/logs/tail', auth, async (req) => {
    const id = idParam(req.params)
    const body = tailBodySchema.parse(req.body)
    const target = validateLogTarget(body.sourceType, body.target)
    const { ctx, result } = await fetchServerLogTail(id, req.user.id, { ...body, target })
    await recordAssetAudit(
      prisma,
      req.user.id,
      'SERVER',
      id,
      `${ctx.name} (${ctx.ip})`,
      'VIEW_LOGS',
      `[${ctx.credentialSource}] ${body.sourceType}:${target} (tail ${body.lines}${body.keyword ? `, kw=${body.keyword}` : ''})`
    )
    return result
  })

  app.get('/servers/:id/logs/stream', auth, async (req, reply) => {
    const id = idParam(req.params)
    const query = streamQuerySchema.parse(req.query)
    const target = validateLogTarget(query.sourceType, query.target)
    const ctx = await loadServerSshContext(id, req.user.id)
    const cmd = buildLogCommand({
      sourceType: query.sourceType,
      target,
      lines: query.lines,
      keyword: query.keyword,
      follow: true
    })

    const conn = await connectSsh(ctx)

    await recordAssetAudit(
      prisma,
      req.user.id,
      'SERVER',
      id,
      `${ctx.name} (${ctx.ip})`,
      'STREAM_LOGS',
      `[${ctx.credentialSource}] ${query.sourceType}:${target} (tail ${query.lines}${query.keyword ? `, kw=${query.keyword}` : ''})`
    )

    reply.hijack()
    const res = reply.raw
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })

    let closed = false
    const sendEvent = (event: string, payload: unknown) => {
      if (closed || res.writableEnded) return
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
    }

    let sshStream: import('ssh2').ClientChannel | null = null
    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(pingTimer)
      clearTimeout(maxDurationTimer)
      try {
        sshStream?.close()
      } catch {
        // ignore
      }
      try {
        conn.end()
      } catch {
        // ignore
      }
      if (!res.writableEnded) {
        res.end()
      }
    }

    const pingTimer = setInterval(() => {
      sendEvent('ping', { ts: Date.now() })
    }, 15_000)

    const maxDurationTimer = setTimeout(() => {
      sendEvent('status', { state: 'timeout', message: '实时日志流已达到 15 分钟自动断开上限，可重新开启' })
      cleanup()
    }, MAX_STREAM_DURATION_MS)

    req.raw.once('close', cleanup)
    req.raw.once('error', cleanup)

    sendEvent('status', { state: 'connected', target, sourceType: query.sourceType })

    conn.exec(cmd, (err, stream) => {
      if (err) {
        const mapped = mapSshError(err, ctx.ip, ctx.port, ctx.credentialSource)
        sendEvent('error', { message: mapped.message, code: mapped.code })
        cleanup()
        return
      }
      sshStream = stream
      const onData = (buf: Buffer) => {
        sendEvent('log', { chunk: buf.toString('utf8') })
      }
      stream.on('data', onData)
      stream.stderr.on('data', onData)
      stream.on('close', () => {
        sendEvent('status', { state: 'closed', message: '日志流已结束' })
        cleanup()
      })
      stream.on('error', (streamErr: Error) => {
        sendEvent('error', { message: streamErr.message })
        cleanup()
      })
    })
  })
}
