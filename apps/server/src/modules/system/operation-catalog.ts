import type { OperationLogModule } from '@proj-manager/shared'

export interface OperationMeta {
  module: OperationLogModule
  action: string
}

/**
 * 操作日志「路由 → 模块 / 动作」对照表，键为 `${METHOD} ${路由模板}`。
 * 未登记的写操作仍会记录，模块记为「其他」、动作为「METHOD 路由」，新增接口时补一行即可显示中文名称。
 */
const CATALOG: Record<string, OperationMeta> = {
  // 客户反馈
  'POST /api/feedback/boards': { module: '客户反馈', action: '新建客户反馈本' },
  'PATCH /api/feedback/boards/:id': { module: '客户反馈', action: '修改客户反馈本' },
  'DELETE /api/feedback/boards/:id': { module: '客户反馈', action: '删除客户反馈本' },
  'POST /api/feedback/boards/:id/reset-share-token': { module: '客户反馈', action: '重置客户分享链接' },
  'POST /api/feedback/boards/:id/sections': { module: '客户反馈', action: '新增反馈专题' },
  'PATCH /api/feedback/sections/:id': { module: '客户反馈', action: '修改反馈专题' },
  'DELETE /api/feedback/sections/:id': { module: '客户反馈', action: '删除反馈专题' },
  'POST /api/feedback/items': { module: '客户反馈', action: '新增客户反馈' },
  'POST /api/feedback/items/batch-create': { module: '客户反馈', action: '批量新增客户反馈' },
  'PATCH /api/feedback/items/:id': { module: '客户反馈', action: '修改客户反馈' },
  'POST /api/feedback/items/batch-update': { module: '客户反馈', action: '批量修改客户反馈' },
  'DELETE /api/feedback/items/:id': { module: '客户反馈', action: '删除客户反馈' },
  'POST /api/feedback/items/batch-delete': { module: '客户反馈', action: '批量删除客户反馈' },
  'POST /api/feedback/items/:id/convert': { module: '客户反馈', action: '客户反馈转入研发需求' },
  'POST /api/feedback/items/batch-convert': { module: '客户反馈', action: '批量转入研发排期' },
  'POST /api/feedback/items/:id/links': { module: '客户反馈', action: '关联研发需求' },
  'DELETE /api/feedback/items/:id/links/:workItemId': { module: '客户反馈', action: '取消关联研发需求' },
  'POST /api/feedback/boards/:id/releases': { module: '客户反馈', action: '发布客户版本记录' },
  'PATCH /api/feedback/releases/:id': { module: '客户反馈', action: '修改客户版本记录' },
  'DELETE /api/feedback/releases/:id': { module: '客户反馈', action: '删除客户版本记录' },
  'POST /api/feedback/boards/:id/import/preview': { module: '客户反馈', action: '预览导入客户反馈表' },
  'POST /api/feedback/boards/:id/import/tencent-doc/preview': { module: '客户反馈', action: '解析腾讯文档反馈表' },
  'POST /api/feedback/boards/:id/import/commit': { module: '客户反馈', action: '导入客户反馈表' },
  'POST /api/feedback/import/tencent-docs/analyze': { module: '客户反馈', action: '批量解析腾讯文档反馈表' },
  'POST /api/feedback/import/tencent-docs/commit': { module: '客户反馈', action: '批量导入腾讯文档反馈表' },
  'POST /api/feedback/tencent-docs/auth/start': { module: '客户反馈', action: '发起腾讯文档扫码授权' },
  'POST /api/feedback/tencent-docs/auth/poll': { module: '客户反馈', action: '验证腾讯文档扫码授权' },
  'PUT /api/feedback/tencent-docs/auth/token': { module: '客户反馈', action: '保存腾讯文档授权令牌' },
  'DELETE /api/feedback/tencent-docs/auth/token': { module: '客户反馈', action: '解除腾讯文档授权绑定' },
  'GET /api/feedback/boards/:id/export': { module: '客户反馈', action: '导出客户反馈表' },

  // 需求
  'POST /api/work-items': { module: '需求', action: '新增需求' },
  'PATCH /api/work-items/:id': { module: '需求', action: '修改需求' },
  'DELETE /api/work-items/:id': { module: '需求', action: '删除需求' },
  'POST /api/work-items/batch-create': { module: '需求', action: '批量新增需求' },
  'POST /api/work-items/batch-update': { module: '需求', action: '批量修改需求' },
  'POST /api/work-items/batch-delete': { module: '需求', action: '批量删除需求' },
  'POST /api/work-items/return-to-feedback': { module: '需求', action: '退回客户反馈池' },
  'POST /api/work-items/reorder': { module: '需求', action: '调整需求排序' },
  'POST /api/storage/upload-image': { module: '需求', action: '上传图片' },
  'POST /api/storage/upload-file': { module: '需求', action: '上传附件' },

  // 迭代 / 项目
  'POST /api/sprints': { module: '迭代', action: '新增迭代' },
  'PATCH /api/sprints/:id': { module: '迭代', action: '修改迭代' },
  'DELETE /api/sprints/:id': { module: '迭代', action: '删除迭代' },
  'POST /api/sprints/:id/carry-over': { module: '迭代', action: '迭代结转' },
  'POST /api/projects': { module: '项目', action: '新增项目' },
  'PATCH /api/projects/:id': { module: '项目', action: '修改项目' },
  'DELETE /api/projects/:id': { module: '项目', action: '删除项目' },

  // Excel
  'POST /api/excel/import/preview': { module: 'Excel', action: '预览导入排期表' },
  'POST /api/excel/import/commit': { module: 'Excel', action: '导入排期表' },
  'GET /api/excel/export': { module: 'Excel', action: '导出排期表' },
  'POST /api/excel/export-report': { module: 'Excel', action: '导出日报/周报' },

  // 资源台账
  'POST /api/assets/servers': { module: '资源台账', action: '新增服务器' },
  'PATCH /api/assets/servers/:id': { module: '资源台账', action: '修改服务器' },
  'DELETE /api/assets/servers/:id': { module: '资源台账', action: '删除服务器' },
  'POST /api/assets/servers/:id/reveal': { module: '资源台账', action: '查看服务器密码' },
  'PUT /api/assets/servers/:id/logs/credential': { module: '资源台账', action: '保存服务器个人 SSH 凭据' },
  'DELETE /api/assets/servers/:id/logs/credential': { module: '资源台账', action: '清除服务器个人 SSH 凭据' },
  'POST /api/assets/servers/:id/logs/tail': { module: '资源台账', action: '查看服务器在线日志' },
  'GET /api/assets/servers/:id/logs/stream': { module: '资源台账', action: '实时跟踪服务器日志' },
  'POST /api/assets/services': { module: '资源台账', action: '新增服务' },
  'PATCH /api/assets/services/:id': { module: '资源台账', action: '修改服务' },
  'DELETE /api/assets/services/:id': { module: '资源台账', action: '删除服务' },
  'POST /api/assets/mini-programs': { module: '资源台账', action: '新增小程序' },
  'PATCH /api/assets/mini-programs/:id': { module: '资源台账', action: '修改小程序' },
  'DELETE /api/assets/mini-programs/:id': { module: '资源台账', action: '删除小程序' },
  'POST /api/assets/mini-programs/:id/reveal': { module: '资源台账', action: '查看小程序密钥' },
  'POST /api/assets/mini-programs/:id/complete-review': { module: '资源台账', action: '完成小程序审核' },
  'POST /api/assets/cloud-accounts': { module: '资源台账', action: '新增云账号' },
  'PATCH /api/assets/cloud-accounts/:id': { module: '资源台账', action: '修改云账号' },
  'DELETE /api/assets/cloud-accounts/:id': { module: '资源台账', action: '删除云账号' },
  'POST /api/assets/cloud-accounts/:id/reveal': { module: '资源台账', action: '查看云账号密码' },
  'PATCH /api/assets/cloud-accounts/:id/api-config': { module: '资源台账', action: '配置云账号 API' },
  'POST /api/assets/cloud-accounts/:id/test-api': { module: '资源台账', action: '测试云账号 API' },
  'POST /api/assets/excel/import/preview': { module: '资源台账', action: '预览导入台账' },
  'POST /api/assets/excel/import/commit': { module: '资源台账', action: '导入台账' },
  'GET /api/assets/excel/export': { module: '资源台账', action: '导出台账' },
  'POST /api/assets/domains': { module: '资源台账', action: '新增域名' },
  'POST /api/assets/domains/sync': { module: '资源台账', action: '同步阿里云域名' },
  'PATCH /api/assets/domains/:id': { module: '资源台账', action: '修改域名' },
  'DELETE /api/assets/domains/:id': { module: '资源台账', action: '删除域名' },
  'POST /api/assets/domains/:id/check-ns': { module: '资源台账', action: '检测域名 NS' },
  'POST /api/assets/domains/:id/probe-record': { module: '资源台账', action: '探测解析生效' },
  'POST /api/assets/domains/:id/records': { module: '资源台账', action: '新增解析记录' },
  'PATCH /api/assets/domains/:id/records/:recordId': { module: '资源台账', action: '修改解析记录' },
  'DELETE /api/assets/domains/:id/records/:recordId': { module: '资源台账', action: '删除解析记录' },
  'PATCH /api/assets/domains/:id/records/:recordId/status': { module: '资源台账', action: '启停解析记录' },

  // 帮助中心
  'PUT /api/help/settings': { module: '帮助中心', action: '修改帮助中心公开域名配置' },
  'POST /api/help/sites': { module: '帮助中心', action: '新增客户帮助站点' },
  'PATCH /api/help/sites/:id': { module: '帮助中心', action: '修改客户帮助站点' },
  'POST /api/help/sites/:id/rotate-token': { module: '帮助中心', action: '重置客户帮助链接' },
  'DELETE /api/help/sites/:id': { module: '帮助中心', action: '删除客户帮助站点' },
  'POST /api/help/sites/batch': { module: '帮助中心', action: '批量操作客户帮助站点' },
  'POST /api/help/categories': { module: '帮助中心', action: '新增帮助文档栏目' },
  'PATCH /api/help/categories/:id': { module: '帮助中心', action: '修改帮助文档栏目' },
  'POST /api/help/categories/reorder': { module: '帮助中心', action: '调整文档栏目树排序' },
  'DELETE /api/help/categories/:id': { module: '帮助中心', action: '删除帮助文档栏目' },
  'POST /api/help/docs': { module: '帮助中心', action: '新增帮助文档' },
  'PATCH /api/help/docs/:id': { module: '帮助中心', action: '编辑帮助文档' },
  'POST /api/help/docs/:id/publish': { module: '帮助中心', action: '发布帮助文档' },
  'POST /api/help/docs/:id/archive': { module: '帮助中心', action: '归档帮助文档' },
  'DELETE /api/help/docs/:id': { module: '帮助中心', action: '删除帮助文档' },
  'POST /api/help/docs/batch': { module: '帮助中心', action: '批量操作帮助文档' },
  'POST /api/help/docs/fix-broken-links': { module: '帮助中心', action: '批量修复文档历史相对链接' },
  'POST /api/help/media/upload-image': { module: '帮助中心', action: '上传帮助文档图片' },
  'POST /api/help/media/video-presign': { module: '帮助中心', action: '申请视频直传签名' },
  'POST /api/help/media/upload-video': { module: '帮助中心', action: '上传帮助文档视频' },
  'POST /api/help/releases': { module: '帮助中心', action: '新增版本发布日志' },
  'PATCH /api/help/releases/:id': { module: '帮助中心', action: '编辑版本发布日志' },
  'DELETE /api/help/releases/:id': { module: '帮助中心', action: '删除版本发布日志' },
  'POST /api/help/releases/batch': { module: '帮助中心', action: '批量操作版本发布日志' },

  // 产品演示
  'POST /api/demo-portal/products': { module: '产品演示', action: '新增演示产品线' },
  'PUT /api/demo-portal/products/:code': { module: '产品演示', action: '修改演示产品线配置' },
  'DELETE /api/demo-portal/products/:code': { module: '产品演示', action: '删除演示产品线' },
  'PUT /api/demo-portal/company': { module: '产品演示', action: '更新公司简介与联系信息' },
  'PUT /api/demo-portal/security': { module: '产品演示', action: '更新演示门户安全与告警配置' },
  'POST /api/demo-portal/upload': { module: '产品演示', action: '上传演示门户小程序码/画册' },
  'POST /api/demo-portal/health/run': { module: '产品演示', action: '手动执行演示环境探活' },
  'POST /api/demo-portal/webhook/test': { module: '产品演示', action: '测试演示告警 Webhook' },

  // 版本发布（应用热更新）
  'POST /api/app-release/apps': { module: '版本发布', action: '新增热更新应用' },
  'PATCH /api/app-release/apps/:id': { module: '版本发布', action: '修改热更新应用' },
  'DELETE /api/app-release/apps/:id': { module: '版本发布', action: '删除热更新应用' },
  'POST /api/app-release/packages': { module: '版本发布', action: '新建应用版本包' },
  'PATCH /api/app-release/packages/:id': { module: '版本发布', action: '修改应用版本包与灰度策略' },
  'POST /api/app-release/packages/:id/publish': { module: '版本发布', action: '发布应用版本包' },
  'POST /api/app-release/packages/:id/disable': { module: '版本发布', action: '停用应用版本包' },
  'POST /api/app-release/packages/:id/rollback': { module: '版本发布', action: '回滚应用版本包' },
  'POST /api/app-release/packages/:id/archive': { module: '版本发布', action: '归档应用版本包' },
  'DELETE /api/app-release/packages/:id': { module: '版本发布', action: '删除应用版本包' },
  'POST /api/app-release/upload-package': { module: '版本发布', action: '上传应用安装包至 OBS' },

  // 云效
  'POST /api/yunxiao/flow/pipelines/:pipelineId/runs': { module: '云效', action: '触发部署' },
  'POST /api/yunxiao/flow/pipelines/:pipelineId/runs/:runId/stop': { module: '云效', action: '终止流水线运行' },
  'PUT /api/yunxiao/binding': { module: '云效', action: '绑定云效账号' },
  'DELETE /api/yunxiao/binding': { module: '云效', action: '解绑云效账号' },
  'POST /api/yunxiao/binding/verify': { module: '云效', action: '验证云效令牌' },
  'POST /api/yunxiao/binding/reverify': { module: '云效', action: '重新验证云效令牌' },
  'PUT /api/yunxiao/users/:userId/binding': { module: '云效', action: '为成员绑定云效账号' },
  'DELETE /api/yunxiao/users/:userId/binding': { module: '云效', action: '为成员解绑云效账号' },

  // 成员管理 / 角色权限 / 基础管理 / 个人中心
  'POST /api/users': { module: '成员管理', action: '新增成员' },
  'PATCH /api/users/:id': { module: '成员管理', action: '修改成员' },
  'POST /api/users/:id/reset-password': { module: '成员管理', action: '重置成员密码' },
  'POST /api/roles': { module: '角色权限', action: '新增角色' },
  'PATCH /api/roles/:id': { module: '角色权限', action: '修改角色信息' },
  'PUT /api/roles/:id/permissions': { module: '角色权限', action: '保存角色功能权限' },
  'POST /api/roles/:id/reset-default': { module: '角色权限', action: '恢复角色默认权限' },
  'DELETE /api/roles/:id': { module: '角色权限', action: '删除角色' },
  'POST /api/roles/:id/members': { module: '角色权限', action: '添加角色成员' },
  'DELETE /api/roles/:id/members/:userId': { module: '角色权限', action: '移出角色成员' },
  'PUT /api/yunxiao/config': { module: '基础管理', action: '修改云效企业配置' },
  'POST /api/yunxiao/configs': { module: '基础管理', action: '新增云效企业配置' },
  'PATCH /api/yunxiao/configs/:id': { module: '基础管理', action: '修改云效企业配置' },
  'POST /api/yunxiao/configs/:id/set-primary': { module: '基础管理', action: '切换云效主配置' },
  'DELETE /api/yunxiao/configs/:id': { module: '基础管理', action: '删除云效企业配置' },
  'PUT /api/storage/obs/config': { module: '基础管理', action: '修改图片存储配置' },
  'POST /api/storage/obs/configs': { module: '基础管理', action: '新增对象存储配置' },
  'PATCH /api/storage/obs/configs/:id': { module: '基础管理', action: '修改对象存储配置' },
  'POST /api/storage/obs/configs/:id/set-primary': { module: '基础管理', action: '切换对象存储主配置' },
  'POST /api/storage/obs/configs/:id/test': { module: '基础管理', action: '测试对象存储配置' },
  'DELETE /api/storage/obs/configs/:id': { module: '基础管理', action: '删除对象存储配置' },
  'POST /api/storage/obs/test': { module: '基础管理', action: '测试图片存储连接' },
  'PUT /api/auth/password': { module: '个人中心', action: '修改密码' },
  'PUT /api/auth/profile': { module: '个人中心', action: '修改个人资料' }
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** 不进操作日志的路由：登录与人机验证单独记录在登录日志 */
const EXCLUDED = new Set([
  'POST /api/auth/login',
  'POST /api/auth/captcha/challenge',
  'POST /api/auth/captcha/verify'
])

/**
 * 判断一次请求是否需要记录：所有写操作 + 对照表中登记的敏感读操作（如导出）。
 * 返回 null 表示不记录。
 */
export function resolveOperationMeta(method: string, route: string | undefined): OperationMeta | null {
  if (!route || !route.startsWith('/api/')) return null
  const key = `${method} ${route}`
  if (EXCLUDED.has(key)) return null
  const meta = CATALOG[key]
  if (meta) return meta
  if (WRITE_METHODS.has(method)) return { module: '其他', action: key }
  return null
}
