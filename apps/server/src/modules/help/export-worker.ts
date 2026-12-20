import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import dayjs from 'dayjs'
import { env } from '../../config/env.js'
import { prisma } from '../../lib/prisma.js'
import { buildHelpMarkdownExport } from './export-md.js'
import { buildHelpPdfExport } from './export-pdf.js'
import { buildPublicDocTree, getGeneralSiteMap, getSharedSiteIds } from './scope.js'

export const HELP_EXPORT_RETENTION_DAYS = 7
const MAX_ATTEMPTS = 2
const STALE_RUNNING_MS = 10 * 60 * 1000
const EXPORT_DIR = env.HELP_EXPORT_DIR || path.join(os.tmpdir(), 'proj-manager-help-exports')

const exportEvents = new EventEmitter()
exportEvents.setMaxListeners(100)

export function getExportFilePath(jobId: string): string {
  return path.join(EXPORT_DIR, `${jobId}.export`)
}

export function onHelpExportJobUpdate(key: string, listener: () => void): () => void {
  exportEvents.on(key, listener)
  return () => {
    exportEvents.off(key, listener)
  }
}

function emitJobUpdate(siteId: number, accessToken: string, owner: string) {
  exportEvents.emit(`${siteId}:${accessToken}:${owner}`)
}

export async function purgeExpiredHelpExports(): Promise<number> {
  try {
    const entries = await fs.readdir(EXPORT_DIR)
    const cutoffMs = Date.now() - HELP_EXPORT_RETENTION_DAYS * 86_400_000
    let removed = 0
    for (const name of entries) {
      if (!/^[0-9a-f]{32}\.export(?:\.\d+\.part)?$/.test(name)) continue
      const full = path.join(EXPORT_DIR, name)
      try {
        const stat = await fs.stat(full)
        if (stat.mtimeMs < cutoffMs) {
          await fs.unlink(full)
          removed++
        }
      } catch {
        // ignore missing files
      }
    }
    return removed
  } catch {
    return 0
  }
}

let running = false
let rerunRequested = false
let pollTimer: NodeJS.Timeout | null = null

export function kickHelpExportWorker() {
  if (running) {
    rerunRequested = true
    return
  }
  void drainQueue()
}

export function startHelpExportScheduler() {
  if (pollTimer) return
  pollTimer = setInterval(() => {
    void drainQueue()
  }, 15_000)
  pollTimer.unref()
}

export function stopHelpExportScheduler() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function drainQueue() {
  if (running) return
  running = true
  try {
    do {
      rerunRequested = false
      let processedAny = true
      while (processedAny) {
        processedAny = await processNextExportJob()
      }
    } while (rerunRequested)
  } catch (err) {
    console.error('[HelpExportWorker] unexpected error:', err)
  } finally {
    running = false
  }
}

async function reclaimStaleRunningJobs() {
  const staleBefore = new Date(Date.now() - STALE_RUNNING_MS)
  await prisma.helpExportJob.updateMany({
    where: {
      status: 'running',
      createdAt: { lt: staleBefore }
    },
    data: { status: 'queued' }
  })
}

async function processNextExportJob(): Promise<boolean> {
  try {
    await reclaimStaleRunningJobs()

    const candidate = await prisma.helpExportJob.findFirst({
      where: { status: 'queued' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
    })
    if (!candidate) return false

    if (candidate.attempts >= MAX_ATTEMPTS) {
      const closed = await prisma.helpExportJob.updateMany({
        where: { id: candidate.id, status: 'queued' },
        data: { status: 'failed', errorMessage: '导出重试次数已达上限', finishedAt: new Date() }
      })
      if (closed.count > 0) {
        emitJobUpdate(candidate.siteId, candidate.accessToken, candidate.owner)
      }
      return true
    }

    // 原子抢占（连接池与多实例并发均安全，无 Session Lock 泄露风险）
    const claimed = await prisma.helpExportJob.updateMany({
      where: { id: candidate.id, status: 'queued', attempts: candidate.attempts },
      data: {
        status: 'running',
        progress: 0,
        attempts: candidate.attempts + 1,
        errorMessage: null
      }
    })
    if (claimed.count === 0) {
      // 已被其他 worker 抢占，继续检查下一条
      return true
    }

    emitJobUpdate(candidate.siteId, candidate.accessToken, candidate.owner)
    await executeExportJob(
      candidate.id,
      candidate.siteId,
      candidate.accessToken,
      candidate.owner,
      candidate.format,
      candidate.attempts + 1
    )
    return true
  } catch (err) {
    console.error('[HelpExportWorker] processNext failed:', err)
    return false
  }
}

async function executeExportJob(
  jobId: string,
  siteId: number,
  accessToken: string,
  owner: string,
  format: string,
  attemptNo: number
) {
  let lastProgress = 0
  let lastReportAt = 0
  const outputPath = getExportFilePath(jobId)
  const tmpPath = `${outputPath}.${attemptNo}.part`

  const reportProgress = (value: number) => {
    const clamped = Math.max(0, Math.min(99, Math.round(value)))
    const now = Date.now()
    if (
      clamped <= lastProgress ||
      (clamped !== 5 && clamped !== 52 && clamped !== 85 && clamped !== 95 && now - lastReportAt < 600)
    ) {
      return
    }
    lastProgress = clamped
    lastReportAt = now
    void prisma.helpExportJob
      .update({ where: { id: jobId }, data: { progress: clamped } })
      .then(() => emitJobUpdate(siteId, accessToken, owner))
      .catch(() => {})
  }

  try {
    const site = await prisma.helpSite.findFirst({
      where: { id: siteId, shareToken: accessToken, status: 'ACTIVE' }
    })
    if (!site) {
      await prisma.helpExportJob.update({
        where: { id: jobId },
        data: { status: 'failed', errorMessage: '站点不存在或已停用', finishedAt: new Date() }
      })
      emitJobUpdate(siteId, accessToken, owner)
      return
    }

    const [allSites, allCategories, allDocs] = await Promise.all([
      prisma.helpSite.findMany(),
      prisma.helpDocCategory.findMany(),
      prisma.helpDoc.findMany({ where: { status: 'PUBLISHED' } })
    ])
    const generalMap = getGeneralSiteMap(allSites)
    const sharedSiteIds = getSharedSiteIds(site, generalMap)
    const { tree } = buildPublicDocTree(site.id, sharedSiteIds, allCategories, allDocs)

    reportProgress(5)

    const result =
      format === 'pdf'
        ? await buildHelpPdfExport(site, tree, reportProgress)
        : buildHelpMarkdownExport(site, tree, reportProgress)

    await fs.mkdir(EXPORT_DIR, { recursive: true })
    await fs.writeFile(tmpPath, result.buffer)
    await fs.rename(tmpPath, outputPath)

    await prisma.helpExportJob.update({
      where: { id: jobId },
      data: {
        status: 'ready',
        progress: 100,
        filename: result.filename,
        errorMessage: null,
        finishedAt: new Date()
      }
    })
    emitJobUpdate(siteId, accessToken, owner)
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {})
    const msg = err instanceof Error ? err.message : '导出失败'
    console.error(`[HelpExportWorker] job ${jobId} failed:`, err)
    await prisma.helpExportJob
      .update({
        where: { id: jobId },
        data: { status: 'failed', errorMessage: msg.slice(0, 500), finishedAt: new Date() }
      })
      .catch(() => {})
    emitJobUpdate(siteId, accessToken, owner)
  }
}

export function computeExportJobStatus(job: {
  status: string
  finishedAt: Date | null
}): 'queued' | 'running' | 'ready' | 'failed' | 'expired' {
  if (
    job.status === 'ready' &&
    job.finishedAt &&
    dayjs(job.finishedAt).isBefore(dayjs().subtract(HELP_EXPORT_RETENTION_DAYS, 'day'))
  ) {
    return 'expired'
  }
  if (job.status === 'queued' || job.status === 'running' || job.status === 'ready' || job.status === 'failed') {
    return job.status
  }
  return 'failed'
}
