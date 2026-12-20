interface AxiosLikeError {
  code?: string
  message?: string
  request?: unknown
  response?: {
    status?: number
    data?: {
      message?: string
      error?: string
    } | string
  }
}

/**
 * 从 axios / fetch / 普通异常中提取面向用户的中文上传失败提示。
 * 重点覆盖公开反馈页无全局拦截器时的 429 限流、413 超大、超时与断网场景。
 */
export function resolveUploadErrorMessage(err: unknown, fallback = '上传失败，请稍后重试'): string {
  const e = err as AxiosLikeError | null | undefined
  const data = e?.response?.data
  if (typeof data === 'object' && data !== null) {
    const serverMsg = (data.message || data.error || '').trim()
    if (serverMsg) return serverMsg
  } else if (typeof data === 'string' && data.trim()) {
    try {
      const parsed = JSON.parse(data) as { message?: string; error?: string }
      const parsedMsg = (parsed.message || parsed.error || '').trim()
      if (parsedMsg) return parsedMsg
    } catch {
      // non-JSON text body
    }
  }

  const status = e?.response?.status
  if (status === 429) return '上传过于频繁，请稍后再试'
  if (status === 413) return '文件体积超出服务端限制，请压缩后重试'
  if (status === 403) return '访问权限不足或访问码已失效，请刷新验证后重试'
  if (status === 404) return '上传入口不存在或分享链接已关闭'
  if (status && status >= 500) return `服务暂时不可用（HTTP ${status}），请稍后重试`
  if (status) return `上传失败（HTTP ${status}）`

  const rawMsg = typeof e?.message === 'string' ? e.message : ''
  if (e?.code === 'ECONNABORTED' || /timeout/i.test(rawMsg)) {
    return '上传超时，请检查网络或减小文件后重试'
  }
  if (e?.code === 'ERR_NETWORK' || /network\s*error/i.test(rawMsg) || (e?.request && !e?.response)) {
    return '网络连接异常，上传失败，请稍后重试'
  }
  if (rawMsg && /[\u4e00-\u9fa5]/.test(rawMsg)) {
    return rawMsg
  }
  return fallback
}
