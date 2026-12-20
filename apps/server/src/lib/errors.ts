import type { FastifyInstance } from 'fastify'
import { ZodError } from 'zod'

/** 只向客户端发送明确可公开的业务错误。 */
export class HttpError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message)
  }
}

const transientCodes = new Set([
  'P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'
])

function formatZodErrorMessage(error: ZodError): string {
  const chineseMessages = [
    ...new Set(
      error.issues
        .map((i) => i.message.trim())
        .filter((msg) => /[\u4e00-\u9fa5]/.test(msg))
    )
  ]
  if (chineseMessages.length > 0) {
    return chineseMessages.slice(0, 3).join('；')
  }
  const fields = [...new Set(error.issues.map((i) => i.path.join('.')).filter(Boolean))]
  return fields.length > 0 ? `字段格式有误：${fields.join('、')}` : '请求参数格式有误'
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error
  if (error instanceof ZodError) {
    return new HttpError(400, 'INVALID_INPUT', formatZodErrorMessage(error))
  }
  const err = error as { code?: string; errorCode?: string; statusCode?: number; message?: string }
  const code = err?.code ?? err?.errorCode
  if (code && transientCodes.has(code)) {
    return new HttpError(503, 'SERVICE_UNAVAILABLE', '服务暂时不可用，请稍后重试')
  }
  switch (code) {
    case 'P2025': return new HttpError(404, 'NOT_FOUND', '记录不存在')
    case 'P2002': return new HttpError(409, 'DUPLICATE', '唯一标识已被占用，请刷新后重试')
    case 'P2003': return new HttpError(400, 'INVALID_REFERENCE', '关联记录不存在或仍被引用')
    case 'P2034': return new HttpError(409, 'WRITE_CONFLICT', '数据正在被修改，请刷新重试')
  }
  if (err?.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return new HttpError(err.statusCode, code ?? 'INVALID_REQUEST', err.message || '请求参数有误')
  }
  return new HttpError(500, 'INTERNAL_ERROR', '服务器内部异常，请稍后重试')
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((error: unknown, request, reply) => {
    const { statusCode, code, message } = toHttpError(error)
    if (statusCode >= 500) {
      // 不记录原始请求、SQL 或异常中的用户输入。
      request.log.error({
        route: request.routeOptions.url, code,
        cause: (error as { code?: string })?.code,
        stack: error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)) : undefined
      }, '请求处理失败')
    }
    return reply.code(statusCode).send({ message, code, requestId: request.id })
  })
}
