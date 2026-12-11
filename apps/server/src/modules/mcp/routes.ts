import type { FastifyInstance, FastifyReply } from 'fastify'
import { env } from '../../config/env.js'

/**
 * GridFlow MCP Server（Streamable HTTP，JSON-RPC 2.0）
 *
 * 设计取舍：
 * - 不重复实现业务逻辑：每个工具最终就是对本机 REST API 的一次调用，
 *   因此校验、权限、操作审计、状态语义全部与网页端完全一致。
 * - 不做能力裁剪：现有 REST 端点按「域」聚成 7 个工具，用 action 选择具体操作，
 *   既能覆盖全部功能，又不会把几十个工具 schema 塞进模型上下文。
 */

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

interface ActionSpec {
  method: HttpMethod
  /** 路径里的 :x 从 params 取 */
  path: string
  /** true = params 作为 JSON body；false/省略 = 作为 query */
  body?: boolean
}

const ROUTES: Record<string, Record<string, ActionSpec>> = {
  projects: {
    list: { method: 'GET', path: '/api/projects' },
    modules: { method: 'GET', path: '/api/projects/modules' },
    create: { method: 'POST', path: '/api/projects', body: true },
    update: { method: 'PATCH', path: '/api/projects/:id', body: true },
    delete: { method: 'DELETE', path: '/api/projects/:id' }
  },
  sprints: {
    list: { method: 'GET', path: '/api/sprints' },
    create: { method: 'POST', path: '/api/sprints', body: true },
    update: { method: 'PATCH', path: '/api/sprints/:id', body: true },
    delete: { method: 'DELETE', path: '/api/sprints/:id' },
    carry_over_preview: { method: 'GET', path: '/api/sprints/:id/carry-over-preview' },
    carry_over: { method: 'POST', path: '/api/sprints/:id/carry-over', body: true },
    carry_over_records: { method: 'GET', path: '/api/sprints/:id/carry-over-records' }
  },
  work_items: {
    list: { method: 'GET', path: '/api/work-items' },
    create: { method: 'POST', path: '/api/work-items', body: true },
    update: { method: 'PATCH', path: '/api/work-items/:id', body: true },
    update_status: { method: 'PATCH', path: '/api/work-items/:id', body: true },
    delete: { method: 'DELETE', path: '/api/work-items/:id' },
    logs: { method: 'GET', path: '/api/work-items/:id/logs' },
    batch_create: { method: 'POST', path: '/api/work-items/batch-create', body: true },
    batch_update: { method: 'POST', path: '/api/work-items/batch-update', body: true },
    batch_delete: { method: 'POST', path: '/api/work-items/batch-delete', body: true },
    reorder: { method: 'POST', path: '/api/work-items/reorder', body: true }
  },
  assets: {
    summary: { method: 'GET', path: '/api/assets/summary' },
    servers: { method: 'GET', path: '/api/assets/servers' },
    server_detail: { method: 'GET', path: '/api/assets/servers/:id/detail' },
    services: { method: 'GET', path: '/api/assets/services' },
    redis_map: { method: 'GET', path: '/api/assets/services/redis-map' },
    mini_programs: { method: 'GET', path: '/api/assets/mini-programs' },
    cloud_accounts: { method: 'GET', path: '/api/assets/cloud-accounts' },
    domains: { method: 'GET', path: '/api/assets/domains' },
    domain_records: { method: 'GET', path: '/api/assets/domains/:id/records' },
    audit_logs: { method: 'GET', path: '/api/assets/audit-logs' }
  },
  feedback: {
    summary: { method: 'GET', path: '/api/feedback/summary' },
    boards: { method: 'GET', path: '/api/feedback/boards' },
    board_create: { method: 'POST', path: '/api/feedback/boards', body: true },
    board_update: { method: 'PATCH', path: '/api/feedback/boards/:id', body: true },
    board_delete: { method: 'DELETE', path: '/api/feedback/boards/:id' },
    board_facets: { method: 'GET', path: '/api/feedback/boards/:id/facets' },
    board_releases: { method: 'GET', path: '/api/feedback/boards/:id/releases' },
    board_release_create: { method: 'POST', path: '/api/feedback/boards/:id/releases', body: true },
    items: { method: 'GET', path: '/api/feedback/items' },
    item_create: { method: 'POST', path: '/api/feedback/items', body: true },
    item_update: { method: 'PATCH', path: '/api/feedback/items/:id', body: true },
    item_delete: { method: 'DELETE', path: '/api/feedback/items/:id' },
    item_logs: { method: 'GET', path: '/api/feedback/items/:id/logs' },
    item_convert: { method: 'POST', path: '/api/feedback/items/:id/convert', body: true },
    items_batch_create: { method: 'POST', path: '/api/feedback/items/batch-create', body: true },
    items_batch_update: { method: 'POST', path: '/api/feedback/items/batch-update', body: true }
  },
  system: {
    me: { method: 'GET', path: '/api/auth/me' },
    roles: { method: 'GET', path: '/api/roles' },
    role_create: { method: 'POST', path: '/api/roles', body: true },
    role_update: { method: 'PATCH', path: '/api/roles/:id', body: true },
    role_permissions: { method: 'PUT', path: '/api/roles/:id/permissions', body: true },
    user_permissions: { method: 'GET', path: '/api/users/:id/permissions' },
    obs_configs: { method: 'GET', path: '/api/storage/obs/configs' },
    meta: { method: 'GET', path: '/api/work-item-meta' },
    analytics_overview: { method: 'GET', path: '/api/analytics/overview' },
    login_logs: { method: 'GET', path: '/api/system/login-logs' },
    operation_logs: { method: 'GET', path: '/api/system/operation-logs' },
    users: { method: 'GET', path: '/api/users' },
    users_create: { method: 'POST', path: '/api/users', body: true },
    users_update: { method: 'PATCH', path: '/api/users/:id', body: true },
    meta_update: { method: 'PUT', path: '/api/work-item-meta', body: true }
  },
  yunxiao: {
    config: { method: 'GET', path: '/api/yunxiao/config' },
    repos: { method: 'GET', path: '/api/yunxiao/codeup/repositories' },
    pipeline_groups: { method: 'GET', path: '/api/yunxiao/flow/pipeline-groups' },
    pipelines: { method: 'GET', path: '/api/yunxiao/flow/pipelines' },
    configs: { method: 'GET', path: '/api/yunxiao/configs' },
    config_create: { method: 'POST', path: '/api/yunxiao/configs', body: true },
    config_update: { method: 'PATCH', path: '/api/yunxiao/configs/:id', body: true }
  }
}

const TOOL_DESCRIPTIONS: Record<string, string> = {
  feedback:
    '客户反馈本（客户产线反馈）。action=summary 汇总|boards 反馈本列表|board_create/board_update/board_delete|board_facets 维度统计|board_releases 版本发布记录|board_release_create|items 反馈条目查询|item_create/item_update/item_delete|item_logs 变更轨迹|item_convert 转为工作项|items_batch_create/items_batch_update。',
  projects:
    '项目（产品线/客户线）与功能模块。action=list|modules|create|update|delete。功能模块不是字典，工作项里写过的模块名会出现在 modules 里。',
  sprints:
    '迭代（双周迭代）。action=list 查迭代（可传 includeWorkItems 等参数）|create 新建|update 改名改期|delete|carry_over_preview 预览结转|carry_over 执行结转（把未完成搬到下一期）|carry_over_records 查结转记录。',
  work_items:
    '工作项（需求/缺陷/调研/其他），全系统最核心的对象。action=list 查询（sprintId/projectIds/types/statuses/ownerIds/keyword/backlogTab/onlyMine/page/pageSize 等）|create 新建|update 改字段|update_status 只改完成状态（你回填状态用这个）|logs 查变更轨迹|batch_create|batch_update|batch_delete|reorder|delete。',
  assets:
    '资源台账。action=summary 总览|servers 服务器列表|server_detail 单台详情|services 服务与端口|redis_map Redis 0~15 槽位占用|mini_programs 小程序|cloud_accounts 云账号|domains 域名|domain_records 某域名解析记录|audit_logs 台账审计。',
  system:
    '系统与统计。action=me 当前身份|meta 查工作项类型与状态配置|meta_update 改配置|analytics_overview 全局统计|login_logs 登录日志|operation_logs 操作日志|users 成员列表|users_create 建成员|users_update 改成员|roles 角色列表|role_create/role_update|role_permissions 改角色权限|user_permissions 查某人权限|obs_configs 对象存储配置。',
  yunxiao:
    '阿里云效集成（需先在网页里绑定 PAT）。action=config|configs|config_create|config_update|repos|pipeline_groups|pipelines。未绑定时返回空或错误。'
}

function buildTool(name: string) {
  const actions = Object.keys(ROUTES[name])
  return {
    name,
    description: TOOL_DESCRIPTIONS[name],
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: actions,
          description: `要执行的操作，可选：${actions.join(' / ')}`
        },
        params: {
          type: 'object',
          description:
            '透传给后端 REST 接口的参数。路径里的 :id 从这里取（如 {"id": 12}）；GET 类操作会转成查询串，写操作会作为 JSON body。'
        }
      },
      required: ['action'],
      additionalProperties: false
    }
  }
}

const TOOLS = Object.keys(ROUTES).map(buildTool)

interface JsonRpcRequest {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  params?: Record<string, unknown>
}

function rpcOk(id: number | string | null | undefined, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function rpcError(id: number | string | null | undefined, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function buildPath(spec: ActionSpec, params: Record<string, unknown>) {
  const used = new Set<string>()
  const path = spec.path.replace(/:([a-zA-Z_]+)/g, (_m, key: string) => {
    used.add(key)
    return encodeURIComponent(String(params[key] ?? ''))
  })
  return { path, used }
}

function toQuery(params: Record<string, unknown>, used: Set<string>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (used.has(key) || value === undefined || value === null) continue
    if (Array.isArray(value)) search.set(key, value.join(','))
    else if (typeof value === 'object') search.set(key, JSON.stringify(value))
    else search.set(key, String(value))
  }
  const qs = search.toString()
  return qs ? `?${qs}` : ''
}

async function callTool(
  app: FastifyInstance,
  authHeader: string,
  tool: string,
  action: string,
  params: Record<string, unknown>
) {
  const spec = ROUTES[tool]?.[action]
  if (!spec) {
    return { isError: true, text: `未知操作：${tool}.${action}` }
  }

  const { path, used } = buildPath(spec, params)

  // 只走本机 REST：校验 / 权限 / 审计 / 状态语义全部复用网页端那条链路
  const base = `http://127.0.0.1:${env.PORT}`
  const url = spec.body ? base + path : base + path + toQuery(params, used)
  const body = spec.body
    ? JSON.stringify(
        Object.fromEntries(Object.entries(params).filter(([key]) => !used.has(key)))
      )
    : undefined

  const res = await fetch(url, {
    method: spec.method,
    headers: body
      ? { 'content-type': 'application/json', authorization: authHeader }
      : { authorization: authHeader },
    body
  })

  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {
    /* 保留原始文本（如 Excel 二进制不会走到这里） */
  }

  return {
    isError: !res.ok,
    text: res.ok ? JSON.stringify(parsed) : `HTTP ${res.status}: ${text.slice(0, 800)}`
  }
}

export async function mcpRoutes(app: FastifyInstance) {
  app.get('/api/mcp', async () => ({
    name: 'GridFlow MCP',
    transport: 'streamable-http',
    tools: TOOLS.map((t) => t.name),
    hint: 'POST JSON-RPC 2.0 到此地址；Authorization: Bearer gf_xxx'
  }))

  app.post('/api/mcp', { preHandler: [app.authenticate] }, async (request, reply: FastifyReply) => {
    const authorization = String(request.headers.authorization || '')
    const payload = request.body as JsonRpcRequest | JsonRpcRequest[]
      const single = Array.isArray(payload) ? payload : [payload]
      const responses = []

      for (const msg of single) {
        const id = msg?.id ?? null
        switch (msg?.method) {
          case 'initialize':
            responses.push(
              rpcOk(id, {
                protocolVersion: '2025-06-18',
                capabilities: { tools: { listChanged: false } },
                serverInfo: { name: 'gridflow-mcp', version: '1.0.0' },
                instructions:
                  'GridFlow 研发工作台。用 params 透传后端参数；「我的任务」用 work_items.list 传 onlyMine:"true"。'
              })
            )
            break
          case 'notifications/initialized':
          case 'notifications/cancelled':
            break
          case 'ping':
            responses.push(rpcOk(id, {}))
            break
          case 'tools/list':
            responses.push(rpcOk(id, { tools: TOOLS }))
            break
          case 'tools/call': {
            const params = (msg.params || {}) as {
              name?: string
              arguments?: { action?: string; params?: Record<string, unknown> }
            }
            const tool = String(params.name || '')
            const action = String(params.arguments?.action || '')
            const toolParams = (params.arguments?.params || {}) as Record<string, unknown>
            try {
              const out = await callTool(app, authorization, tool, action, toolParams)
              responses.push(
                rpcOk(id, {
                  content: [{ type: 'text', text: out.text }],
                  isError: out.isError
                })
              )
            } catch (err) {
              responses.push(
                rpcOk(id, {
                  content: [
                    { type: 'text', text: `调用失败：${err instanceof Error ? err.message : String(err)}` }
                  ],
                  isError: true
                })
              )
            }
            break
          }
          default:
            responses.push(rpcError(id, -32601, `未实现的方法：${String(msg?.method)}`))
        }
      }

      if (responses.length === 0) {
        return reply.code(202).send()
      }
      return Array.isArray(payload) ? responses : responses[0]
  })
}
