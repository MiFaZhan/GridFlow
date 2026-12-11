# GridFlow MCP + CLI 使用说明

> 能力源只有一处：GridFlow 的 REST API。MCP 与 CLI 都是它的薄壳，因此校验、权限、操作审计、状态语义与网页端完全一致。

## 1. 先拿一个 API 令牌

网页：**系统管理 → 基础管理 → API 令牌 → 新建令牌**
- 明文只显示一次，关闭后不可再查看
- 可选有效期（留空为长期）
- 吊销立即生效；「最近使用」可用于判断令牌是否还在被用

命令行等价物：

```bash
curl -sX POST http://127.0.0.1:3001/api/api-tokens \
  -H "Authorization: Bearer <你的登录 JWT>" \
  -H 'Content-Type: application/json' \
  -d '{"name":"pi 客户端","expiresInDays":90}'
```

令牌形如 `gf_<48位hex>`，所有请求带 `Authorization: Bearer gf_...`。

## 2. MCP 端点

```
POST http://100.96.247.26:8096/api/mcp        # 或 http://127.0.0.1:3001/api/mcp
Authorization: Bearer gf_xxx
Content-Type: application/json
```

协议：Streamable HTTP + JSON-RPC 2.0，支持 `initialize` / `tools/list` / `tools/call`。

### 工具面（6 个域，42 个 action）

| 工具 | actions |
|---|---|
| `projects` | list, modules, create, update, delete |
| `sprints` | list, create, update, delete, carry_over_preview, carry_over, carry_over_records |
| `work_items` | list, create, update, update_status, delete, logs, batch_create, batch_update, batch_delete, reorder |
| `assets` | summary, servers, server_detail, services, redis_map, mini_programs, cloud_accounts, domains, domain_records, audit_logs |
| `system` | me, meta, analytics_overview, login_logs, operation_logs, users |
| `yunxiao` | config, repos, pipeline_groups, pipelines |

调用形态（`params` 直接透传给对应 REST，路径里的 `:id` 从 `params` 取）：

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call",
 "params":{"name":"work_items","arguments":{"action":"list","params":{"onlyMine":true,"sprintId":"scheduled"}}}}
```

### 接到 pi / Claude Code

`~/.pi/agent/mcp.json` 里加一段（**改这个文件会影响本机所有 agent run，改前确认**）：

```json
{
  "mcpServers": {
    "gridflow": {
      "url": "http://100.96.247.26:8096/api/mcp",
      "headers": { "Authorization": "Bearer gf_xxx" }
    }
  }
}
```

## 3. CLI（`gridflow`，可简写 `gf`）

```bash
gridflow help                                # 帮助
gridflow mine                                # 我当前迭代未完成的任务（最常用）
gridflow status 12 待上线                     # 回填状态（支持中文状态名）
gridflow add --desc "登录加验证码" --project 1 --sprint 1 --type REQ --priority P1
gridflow logs 12                             # 变更轨迹
gridflow work_items list --onlyMine true --pageSize 20
gridflow sprints list
gridflow assets servers
gridflow system meta --json
```

- 安装：
  ```bash
  install -m 755 tools/cli/gridflow.mjs ~/.local/bin/gridflow
  ln -sf ~/.local/bin/gridflow ~/.local/bin/gf   # 可选短别名
  ```
- 命名说明：命令名取 `gridflow`（明确无歧义）。`gf` 是 **GoFrame 官方 CLI 的名字**，装了 GoFrame 会撞名，因此只作为可选软链，且 `~/.local/bin` 在 PATH 中靠前会遮住它——团队机器上装 GoFrame 前先删掉这个软链。
- 令牌：默认读 `~/.gridflow/mcp-token.txt`，可用 `GF_TOKEN` 覆盖
- 地址：默认 `http://127.0.0.1:3001`，失败自动回落 `http://100.96.247.26:8096`，`GF_BASE` 可覆盖
- 输出：默认中文表格（状态/类型显示中文标签），`--json` 输出原始 JSON 便于管道

## 4. Agent 身份

「Agent」是一类成员账号（`kind=AGENT`）：
- **不能密码登录**，只能凭 API Token 访问（登录接口直接 403）
- 可以在「团队成员」里创建，出现在任务负责人下拉里
- 把任务派给某个 Agent 后，该 Agent 用**自己的令牌**调 `work_items.list` + `onlyMine:true` 就能查到自己的任务，`update_status` 回填状态

已实测链路：
1. 建 `review-agent`（kind=AGENT）→ 密码登录 403
2. 给它建令牌 → 管理员把一条任务派给它
3. `GF_TOKEN=<agent令牌> gf mine` → 只看到派给它的那条
4. `GF_TOKEN=<agent令牌> gf status <id> 待上线` → 成功，操作日志记录操作人

## 5. 已验证 / 未实现

**已实测通过**：initialize、tools/list、system.me、work_items.create / list(onlyMine) / update / update_status / logs / delete、非法状态 400、令牌吊销、Agent 隔离。

**尚未实现**（下一步）：
- 版本（releases）实体与「版本 ↔ 功能」查询（目前 `releaseVersion` 只是工作项上的字符串字段，没有界面入口）
- 统计卡片对自定义状态的分桶（自定义状态计入完成率，但不出现在固定 KPI 卡里）
- CLI 分页/管道友好输出（当前一次最多返回默认页大小）
