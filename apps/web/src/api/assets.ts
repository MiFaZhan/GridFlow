import type {
  AliyunApiTestResultDTO,
  AliyunSyncSummaryDTO,
  AssetAuditDTO,
  AssetDomainAccountSummaryDTO,
  AssetDomainDTO,
  AssetImportResult,
  AssetKind,
  AssetPreview,
  AssetRows,
  AssetServerDTO,
  AssetServiceDTO,
  AssetSummary,
  DnsRecordDTO,
  DnsRecordProbeResultDTO,
  DomainNsCheckResultDTO,
  RedisHostDTO,
  ServerLogSourceType,
  ServerLogSourcesDTO,
  ServerLogTailResultDTO,
  ServerSshCredentialStatusDTO
} from '@proj-manager/shared'
import { assetPaths } from '@proj-manager/shared'
import { apiClient } from './client'

const endpoint = (kind: AssetKind) => '/assets/' + assetPaths[kind]
export const assetApi = {
  async summary() {
    return (await apiClient.get<AssetSummary>('/assets/summary')).data
  },
  async list<K extends AssetKind>(kind: K, params: Record<string, unknown> = {}) {
    return (await apiClient.get<{ items: AssetRows[K][] }>(endpoint(kind), { params })).data.items
  },
  async detail(id: number) {
    return (
      await apiClient.get<{ server: AssetServerDTO; services: AssetServiceDTO[] }>(
        endpoint('servers') + '/' + id + '/detail'
      )
    ).data
  },
  async save(kind: AssetKind, id: number | undefined, values: Record<string, unknown>) {
    if (id) return apiClient.patch(endpoint(kind) + '/' + id, values, { silentError: true })
    return apiClient.post(endpoint(kind), values, { silentError: true })
  },
  async remove(kind: AssetKind, id: number) {
    await apiClient.delete(endpoint(kind) + '/' + id)
  },
  async reveal(kind: AssetKind, id: number, field: string, action: 'VIEW' | 'COPY') {
    return (await apiClient.post<{ value: string }>(endpoint(kind) + '/' + id + '/reveal', { field, action }))
      .data.value
  },
  async completeReview(id: number, nextReviewDate?: string) {
    return apiClient.post(endpoint('miniPrograms') + '/' + id + '/complete-review', { nextReviewDate })
  },
  async redisMap() {
    return (await apiClient.get<{ hosts: RedisHostDTO[] }>('/assets/services/redis-map')).data.hosts
  },
  async preview(file: File) {
    const form = new FormData()
    form.append('file', file)
    return (await apiClient.post<AssetPreview>('/assets/excel/import/preview', form)).data
  },
  async commit(previewToken: string, conflictStrategy: 'skip' | 'overwrite') {
    return (
      await apiClient.post<AssetImportResult>(
        '/assets/excel/import/commit',
        { previewToken, conflictStrategy },
        { timeout: 90000 }
      )
    ).data
  },
  async download(mode: 'masked' | 'full') {
    const { data } = await apiClient.get<Blob>('/assets/excel/export', {
      params: { mode },
      responseType: 'blob'
    })
    const url = URL.createObjectURL(data)
    const link = document.createElement('a')
    link.href = url
    link.download = `资源台账-${mode === 'full' ? '完整备份' : '脱敏版'}.xlsx`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },
  async audit(params: Record<string, unknown>) {
    return (await apiClient.get<{ total: number; items: AssetAuditDTO[] }>('/assets/audit-logs', { params }))
      .data
  },
  // Cloud account Aliyun OpenAPI
  async getAliyunPolicy() {
    return (await apiClient.get<{ policyJson: string }>('/assets/cloud-accounts/aliyun-policy')).data
      .policyJson
  },
  async saveCloudApiConfig(
    id: number,
    payload: {
      apiEnabled: boolean
      apiAccessKeyId?: string | null
      apiAccessKeySecret?: string | null
      clearApiKey?: boolean
      apiDnsReadOnly?: boolean
    }
  ) {
    return (
      await apiClient.patch(`/assets/cloud-accounts/${id}/api-config`, payload, { silentError: true })
    ).data
  },
  async testCloudApi(id: number, payload?: { accessKeyId?: string; accessKeySecret?: string }) {
    return (
      await apiClient.post<AliyunApiTestResultDTO>(`/assets/cloud-accounts/${id}/test-api`, payload ?? {}, {
        timeout: 25000,
        silentError: true
      })
    ).data
  },
  // Domains & DNS
  async listDomainAccounts() {
    return (
      await apiClient.get<{ items: AssetDomainAccountSummaryDTO[]; manualCount: number }>(
        '/assets/domains/accounts'
      )
    ).data
  },
  async listDomains(params: Record<string, unknown> = {}) {
    return (await apiClient.get<{ items: AssetDomainDTO[] }>('/assets/domains', { params })).data.items
  },
  async createDomain(payload: Record<string, unknown>) {
    return (await apiClient.post<{ id: number }>('/assets/domains', payload, { silentError: true })).data
  },
  async updateDomain(id: number, payload: Record<string, unknown>) {
    return (await apiClient.patch<{ id: number }>(`/assets/domains/${id}`, payload, { silentError: true })).data
  },
  async deleteDomain(id: number) {
    await apiClient.delete(`/assets/domains/${id}`)
  },
  async syncDomains(cloudAccountId?: number) {
    return (
      await apiClient.post<AliyunSyncSummaryDTO>(
        '/assets/domains/sync',
        cloudAccountId ? { cloudAccountId } : {},
        { timeout: 60000 }
      )
    ).data
  },
  async checkDomainNs(id: number, options: { silentError?: boolean } = {}) {
    return (
      await apiClient.post<DomainNsCheckResultDTO>(
        `/assets/domains/${id}/check-ns`,
        {},
        { timeout: 15000, silentError: options.silentError }
      )
    ).data
  },
  async probeDnsRecord(
    id: number,
    payload: { rr: string; type: string; value: string; priority?: number | null }
  ) {
    return (
      await apiClient.post<DnsRecordProbeResultDTO>(`/assets/domains/${id}/probe-record`, payload, {
        timeout: 15000
      })
    ).data
  },
  async listDnsRecords(id: number, params: Record<string, unknown> = {}) {
    return (
      await apiClient.get<{
        domain: AssetDomainDTO
        total: number
        page: number
        pageSize: number
        items: DnsRecordDTO[]
      }>(`/assets/domains/${id}/records`, { params, timeout: 25000, silentError: true })
    ).data
  },
  async createDnsRecord(id: number, payload: Record<string, unknown>) {
    return (
      await apiClient.post<{ recordId: string; remarkWarning?: string }>(
        `/assets/domains/${id}/records`,
        payload,
        { timeout: 25000, silentError: true }
      )
    ).data
  },
  async updateDnsRecord(id: number, recordId: string, payload: Record<string, unknown>) {
    return (
      await apiClient.patch<{ recordId: string; unchanged?: boolean; remarkWarning?: string }>(
        `/assets/domains/${id}/records/${encodeURIComponent(recordId)}`,
        payload,
        { timeout: 25000, silentError: true }
      )
    ).data
  },
  async setDnsRecordStatus(id: number, recordId: string, status: 'ENABLE' | 'DISABLE') {
    return (
      await apiClient.patch<{ recordId: string; status: 'ENABLE' | 'DISABLE' }>(
        `/assets/domains/${id}/records/${encodeURIComponent(recordId)}/status`,
        { status },
        { timeout: 25000 }
      )
    ).data
  },
  async deleteDnsRecord(id: number, recordId: string) {
    await apiClient.delete(`/assets/domains/${id}/records/${encodeURIComponent(recordId)}`, {
      timeout: 25000
    })
  },
  // Server runtime logs (SSH)
  async getServerLogCredentialStatus(serverId: number) {
    return (
      await apiClient.get<ServerSshCredentialStatusDTO>(`/assets/servers/${serverId}/logs/credential`, {
        silentError: true
      })
    ).data
  },
  async savePersonalSshCredential(serverId: number, payload: { sshAccount: string; sshPassword: string }) {
    return (
      await apiClient.put<ServerSshCredentialStatusDTO>(
        `/assets/servers/${serverId}/logs/credential`,
        payload,
        { timeout: 20000, silentError: true }
      )
    ).data
  },
  async deletePersonalSshCredential(serverId: number) {
    return (
      await apiClient.delete<ServerSshCredentialStatusDTO>(`/assets/servers/${serverId}/logs/credential`)
    ).data
  },
  async listServerLogSources(serverId: number) {
    return (
      await apiClient.get<ServerLogSourcesDTO>(`/assets/servers/${serverId}/logs/sources`, {
        timeout: 25000,
        silentError: true
      })
    ).data
  },
  async fetchServerLogTail(
    serverId: number,
    payload: { sourceType: ServerLogSourceType; target: string; lines: number; keyword?: string }
  ) {
    return (
      await apiClient.post<ServerLogTailResultDTO>(`/assets/servers/${serverId}/logs/tail`, payload, {
        timeout: 30000,
        silentError: true
      })
    ).data
  },
  streamServerLogs(
    serverId: number,
    params: { sourceType: ServerLogSourceType; target: string; lines: number; keyword?: string },
    handlers: {
      onChunk: (chunk: string) => void
      onStatus?: (state: string, message?: string) => void
      onError?: (message: string, code?: string) => void
    }
  ): AbortController {
    const controller = new AbortController()
    const search = new URLSearchParams({
      sourceType: params.sourceType,
      target: params.target,
      lines: String(params.lines)
    })
    if (params.keyword?.trim()) {
      search.set('keyword', params.keyword.trim())
    }
    const token = localStorage.getItem('pm_token')
    const url = `/api/assets/servers/${serverId}/logs/stream?${search.toString()}`

    void (async () => {
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: controller.signal
        })
        if (!res.ok) {
          let message = `实时日志流连接失败（HTTP ${res.status}）`
          let code: string | undefined
          try {
            const body = (await res.json()) as { message?: string; code?: string }
            if (body?.message) message = body.message
            if (body?.code) code = body.code
          } catch {
            // ignore
          }
          handlers.onError?.(message, code)
          return
        }
        const reader = res.body?.getReader()
        if (!reader) {
          handlers.onError?.('当前浏览器不支持流式读取响应')
          return
        }
        const decoder = new TextDecoder('utf-8')
        let buffer = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const blocks = buffer.split(/\r?\n\r?\n/)
          buffer = blocks.pop() ?? ''
          for (const block of blocks) {
            let eventName = 'message'
            const dataLines: string[] = []
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim()
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
            }
            if (dataLines.length === 0) continue
            const rawData = dataLines.join('\n')
            try {
              const parsed = JSON.parse(rawData) as Record<string, unknown>
              if (eventName === 'log' && typeof parsed.chunk === 'string') {
                handlers.onChunk(parsed.chunk)
              } else if (eventName === 'status') {
                handlers.onStatus?.(String(parsed.state ?? ''), parsed.message ? String(parsed.message) : undefined)
              } else if (eventName === 'error') {
                handlers.onError?.(
                  String(parsed.message ?? '日志流异常中断'),
                  parsed.code ? String(parsed.code) : undefined
                )
              }
            } catch {
              // ignore malformed SSE frame
            }
          }
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return
        handlers.onError?.(err instanceof Error ? err.message : '实时日志流连接异常')
      }
    })()

    return controller
  }
}
