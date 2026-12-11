#!/usr/bin/env node
/**
 * gfl —— GridFlow 命令行入口（MCP 客户端）
 *
 * 设计原则：CLI 不重复实现业务逻辑，它只是 MCP 端点 `POST /api/mcp` 的一个薄客户端。
 * 因此服务端新增 action 时，CLI 无需改动即可使用。
 *
 * 用法：
 *   gfl                             查看帮助
 *   gfl mine                   我当前迭代里没做完的任务（最常用）
 *   gfl <domain> <action> [--k v]   通用调用，domain 见 gfl help
 *   gfl status <id> <状态>         把某条任务改成指定完成状态
 *
 * 环境：
 *   GF_TOKEN   API 令牌（默认读 ~/.gridflow/mcp-token.txt）
 *   GF_BASE    服务地址（默认 http://127.0.0.1:3001，失败自动尝试 tailnet 地址）
 *   GF_JSON=1  输出原始 JSON
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
const TOKEN_FILE = path.join(HOME, '.gridflow', 'mcp-token.txt')
const CFG_FILE = path.join(HOME, '.gridflow', 'config.json')
const FALLBACK_BASES = ['http://127.0.0.1:3001', 'http://100.96.247.26:8096']

const DOMAINS = ['projects', 'sprints', 'work_items', 'assets', 'feedback', 'system', 'yunxiao']

const HELP = `gfl —— GridFlow 命令行

常用：
  gfl mine                              我当前迭代未完成的任务
  gfl status <id> <状态码|状态名>        回填状态（如 gfl status 12 待上线）
  gfl add --desc "描述" [--project 1] [--sprint 1] [--type REQ] [--priority P1]
  gfl logs <id>                         看某条任务的变更轨迹

通用（与 MCP 工具完全一致）：
  gfl <domain> <action> [--key value ...]
  domain: ${DOMAINS.join(' | ')}

  例：gfl work_items list --onlyMine true --pageSize 20
      gfl sprints list
      gfl assets servers
      gfl system meta

参数：
  --json        输出原始 JSON（分页参数 pageSize 有效范围 10~200）
  --json-body   写操作直接传 JSON 字符串或 @文件路径（用于批量建单、改配置等嵌套结构）
  --base <url>  临时指定服务地址
  -h, --help    帮助

环境变量：GF_TOKEN / GF_BASE / GF_JSON
`;

function readConfig() {
  const cfg = {}
  if (fs.existsSync(CFG_FILE)) {
    try {
      Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')))
    } catch {
      /* 忽略坏配置 */
    }
  }
  const token =
    process.env.GF_TOKEN ||
    (fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '') ||
    cfg.token ||
    ''
  const bases = process.env.GF_BASE ? [process.env.GF_BASE] : cfg.base ? [cfg.base] : FALLBACK_BASES
  return { token, bases }
}

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      flags.help = true
    } else if (arg === '--json') {
      flags.json = true
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        flags[key] = 'true'
      } else {
        flags[key] = next
        i++
      }
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags }
}

function readJsonBody(value) {
  const text = value.startsWith('@') ? fs.readFileSync(value.slice(1), 'utf8') : value
  return JSON.parse(text)
}

function normalizeParams(flags) {
  const params = {}
  for (const [key, value] of Object.entries(flags)) {
    if (['json', 'help', 'base'].includes(key)) continue
    if (value === 'true') params[key] = true
    else if (value === 'false') params[key] = false
    else if (/^-?\d+$/.test(value)) params[key] = Number(value)
    else if (value.includes(',')) params[key] = value.split(',').map((v) => v.trim())
    else params[key] = value
  }
  return params
}

async function callMcp(base, token, domain, action, params) {
  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: domain, arguments: { action, params } }
    }),
    signal: AbortSignal.timeout(20000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
  const json = JSON.parse(text)
  if (json.error) throw new Error(json.error.message || 'MCP 调用失败')
  const result = json.result || {}
  const content = (result.content || [])[0]
  const payload = content?.text ?? ''
  if (result.isError) throw new Error(payload)
  try {
    return JSON.parse(payload)
  } catch {
    return payload
  }
}

async function callWithFallback(bases, token, domain, action, params) {
  let lastError
  for (const base of bases) {
    try {
      return { data: await callMcp(base, token, domain, action, params), base }
    } catch (err) {
      lastError = err
      // 4xx/业务错误不该换地址重试
      if (!/fetch failed|ECONNREFUSED|timeout|abort/i.test(String(err?.message || err))) throw err
    }
  }
  throw lastError
}

let metaCache = null

async function loadMeta(bases, token) {
  if (metaCache) return metaCache
  try {
    const { data } = await callWithFallback(bases, token, 'system', 'meta', {})
    const status = new Map()
    const type = new Map()
    for (const s of data.statuses || []) {
      status.set(s.code, s.label)
      STATUS_ALIASES[s.label] = s.code
    }
    for (const t of data.types || []) type.set(t.code, t.label)
    metaCache = { status, type }
  } catch {
    metaCache = { status: new Map(), type: new Map() }
  }
  return metaCache
}

const STATUS_ALIASES = {
  未排期: 'UNSCHEDULED',
  未开始: 'NOT_STARTED',
  开发中: 'IN_PROGRESS',
  联调中: 'INTEGRATING',
  已完成: 'COMPLETED',
  待上线: 'PENDING_RELEASE',
  已上线: 'RELEASED'
}

function resolveStatus(input) {
  if (!input) return ''
  return STATUS_ALIASES[input] || input.toUpperCase()
}

function fmtDate(iso) {
  if (!iso) return '-'
  return String(iso).replace('T', ' ').slice(0, 16)
}

function looksLikeWorkItem(items) {
  return items.some((it) => it && it.code && it.description !== undefined)
}

function printGeneric(items) {
  const sample = items[0] || {}
  const has = (...keys) => keys.every((k) => k in sample)
  let columns
  if (has('name')) {
    columns = ['name', 'status', 'startDate', 'endDate', 'leadTime']
      .filter((k) => k in sample)
  } else if (has('hostIp') || has('port')) {
    columns = ['name', 'hostIp', 'port', 'env', 'systemModule'].filter((k) => k in sample)
  } else if (has('domainName')) {
    columns = ['domainName', 'syncStatus', 'expireAt', 'projectId'].filter((k) => k in sample)
  } else {
    columns = Object.keys(sample).filter((k) => typeof sample[k] !== 'object').slice(0, 6)
  }

  const rows = items.map((it) => columns.map((k) => {
    const v = it[k]
    if (v === null || v === undefined || v === '') return '-'
    const str = String(v)
    // 只对 ISO 时间做美化，别把 ACTIVE 里的 T 也换掉
    const pretty = /^\d{4}-\d{2}-\d{2}T/.test(str) ? str.replace('T', ' ').slice(0, 16) : str
    return pretty.slice(0, 24)
  }))

  const widths = columns.map((c, i) =>
    Math.max(displayWidth(c), ...rows.map((r) => displayWidth(r[i])))
  )
  const line = (cells) => cells.map((c, i) => pad(String(c), widths[i])).join('  ')
  console.log(line(columns))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const r of rows) console.log(line(r))
}

function printList(items, meta = { status: new Map(), type: new Map() }) {
  if (!Array.isArray(items) || items.length === 0) {
    console.log('（没有匹配的记录）')
    return
  }
  if (!looksLikeWorkItem(items)) {
    return printGeneric(items)
  }
  const rows = items.map((it) => ({
    编号: it.code || it.id,
    类型: meta.type.get(it.type) || it.type || '',
    描述: String(it.description || it.name || '').replace(/\s+/g, ' ').slice(0, 40),
    状态: meta.status.get(it.status) || it.statusLabel || it.status || '',
    负责人: it.owner?.realName || '-',
    迭代: it.sprint?.name || '-',
    优先级: it.priority || ''
  }))
  const widths = {}
  for (const key of Object.keys(rows[0])) {
    widths[key] = Math.max(
      displayWidth(key),
      ...rows.map((r) => displayWidth(String(r[key])))
    )
  }
  const line = (cells) =>
    Object.keys(widths)
      .map((k, i) => pad(String(cells[i] ?? ''), widths[k]))
      .join('  ')
  console.log(line(Object.keys(widths)))
  console.log(Object.values(widths).map((w) => '-'.repeat(w)).join('  '))
  for (const r of rows) console.log(line(Object.values(r)))
}

function displayWidth(value) {
  let width = 0
  for (const ch of value) {
    const code = ch.codePointAt(0)
    width +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
        ? 2
        : 1
  }
  return width
}

function pad(value, width) {
  return value + ' '.repeat(Math.max(0, width - displayWidth(value)))
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2))
  if (flags.help || positional.length === 0 || positional[0] === 'help') {
    console.log(HELP)
    return
  }

  const { token, bases } = readConfig()
  if (!token) {
    console.error('缺少 API 令牌：请设置 GF_TOKEN，或把令牌写入 ~/.gridflow/mcp-token.txt')
    process.exit(2)
  }
  const baseList = flags.base ? [flags.base] : bases
  const asJson = flags.json || process.env.GF_JSON === '1'

  const [first, second, third] = positional

  // 便捷命令
  if (first === 'mine') {
    const { data } = await callWithFallback(baseList, token, 'work_items', 'list', {
      onlyMine: true,
      sprintId: 'scheduled',
      statuses: ['UNSCHEDULED', 'NOT_STARTED', 'IN_PROGRESS', 'INTEGRATING', 'PENDING_RELEASE']
    })
    if (asJson) return console.log(JSON.stringify(data, null, 2))
    const meta = await loadMeta(baseList, token)
    console.log(`我的未完成任务：${data.items?.length ?? 0} 条`)
    return printList(data.items, meta)
  }

  if (first === 'status') {
    if (!second || !third) {
      console.error('用法：gfl status <id> <状态码|状态名>')
      process.exit(2)
    }
    await loadMeta(baseList, token)
    const status = resolveStatus(third)
    const { data } = await callWithFallback(baseList, token, 'work_items', 'update', {
      id: Number(second),
      status
    })
    console.log(`已更新 ${data.item?.code || second} → ${data.item?.status || status}`)
    return
  }

  if (first === 'logs') {
    const { data } = await callWithFallback(baseList, token, 'work_items', 'logs', {
      id: Number(second)
    })
    if (asJson) return console.log(JSON.stringify(data, null, 2))
    for (const log of data.logs || []) {
      console.log(`${fmtDate(log.createdAt)}  ${log.operatorName}  ${log.fieldName}: ${log.oldValue} → ${log.newValue}`)
    }
    return
  }

  if (first === 'add') {
    const params = normalizeParams(flags)
    if (!params.description && params.desc) params.description = params.desc
    if (!params.description) {
      console.error('用法：gfl add --desc "描述" [--project 1] [--sprint 1]')
      process.exit(2)
    }
    if (!params.projectId && params.project) params.projectId = Number(params.project)
    if (!params.sprintId && params.sprint) params.sprintId = Number(params.sprint)
    if (params.type) params.type = String(params.type).toUpperCase()
    // 默认把新任务派给自己（--owner <id> 可覆盖）
    let ownerId = params.ownerId ?? null
    if (ownerId === 'me' || ownerId === null || ownerId === undefined) {
      try {
        const me = await callWithFallback(baseList, token, 'system', 'me', {})
        ownerId = me.data?.user?.id ?? null
      } catch {
        ownerId = null
      }
    }
    const { data } = await callWithFallback(baseList, token, 'work_items', 'create', {
      ownerId,
      projectId: params.projectId || 1,
      description: params.description || params.desc,
      type: params.type || 'REQ',
      priority: params.priority || 'P1',
      sprintId: params.sprintId ?? null
    })
    console.log(`已创建 ${data.item.code}（${data.item.status}）`)
    return
  }

  // 通用：gfl <domain> <action> [--k v]
  if (!DOMAINS.includes(first)) {
    console.error(`未知 domain：${first}\n可用：${DOMAINS.join(', ')}`)
    process.exit(2)
  }
  const action = second || 'list'
  const rawParams = flags['json-body'] ? readJsonBody(String(flags['json-body'])) : normalizeParams(flags)
  const { data } = await callWithFallback(baseList, token, first, action, rawParams)

  if (asJson) return console.log(JSON.stringify(data, null, 2))
  if (Array.isArray(data?.items)) {
    const meta = await loadMeta(baseList, token)
    return printList(data.items, meta)
  }
  console.log(JSON.stringify(data, null, 2))
}

main().catch((err) => {
  console.error(`失败：${err?.message || err}`)
  process.exit(1)
})
