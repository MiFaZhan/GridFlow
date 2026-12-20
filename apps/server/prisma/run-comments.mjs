import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const serverDir = path.resolve(__dirname, '..')
const srcBootstrap = path.resolve(serverDir, 'src/lib/db-bootstrap.ts')
const srcComments = path.resolve(serverDir, 'src/lib/db-comments.ts')
const distBootstrap = path.resolve(serverDir, 'dist/lib/db-bootstrap.js')
const distComments = path.resolve(serverDir, 'dist/lib/db-comments.js')
const outputSqlPath = path.resolve(__dirname, 'comments.sql')

const args = new Set(process.argv.slice(2))
const useDist =
  (process.env.NODE_ENV === 'production' && fs.existsSync(distBootstrap)) || !fs.existsSync(srcBootstrap)

if (!useDist && process.env.__PM_COMMENTS_TSX !== '1') {
  const res = spawnSync(
    process.execPath,
    ['--import', 'tsx', __filename, ...process.argv.slice(2)],
    {
      cwd: serverDir,
      stdio: 'inherit',
      env: { ...process.env, __PM_COMMENTS_TSX: '1' }
    }
  )
  if (res.error) {
    throw res.error
  }
  process.exit(res.status ?? 0)
}

const commentsMod = await import(pathToFileURL(useDist ? distComments : srcComments).href)

if (args.has('--generate-sql')) {
  const sql = commentsMod.generateStaticCommentsSql()
  fs.writeFileSync(outputSqlPath, sql, 'utf8')
  const tableCount = Object.values(commentsMod.DB_SCHEMA_COMMENTS).filter((s) => !s.optional).length
  const colCount = Object.values(commentsMod.DB_SCHEMA_COMMENTS)
    .filter((s) => !s.optional)
    .reduce((sum, s) => sum + Object.keys(s.columns).length, 0)
  console.log(
    `[DB Comments] 已生成静态 SQL 注释脚本：${outputSqlPath}（${tableCount} 张受管表，${colCount} 个字段）`
  )
  process.exit(0)
}

const bootstrapMod = await import(pathToFileURL(useDist ? distBootstrap : srcBootstrap).href)
const dryRun = args.has('--dry-run')

try {
  const result = await bootstrapMod.applyDatabaseComments({ dryRun })
  if (dryRun) {
    console.log(
      `[DB Comments][DRY-RUN] 目标库：${result.database}，待补齐表注释 ${result.updatedTables.length} 张，字段注释 ${result.updatedColumns.length} 个，共 ${result.executedStatements} 条 ALTER TABLE（已齐全跳过 ${result.skippedTables} 张，耗时 ${result.elapsedMs}ms）`
    )
    for (const stmt of result.dryRunStatements ?? []) {
      console.log('\n' + stmt)
    }
  } else if (result.executedStatements > 0) {
    console.log(
      `[DB Comments] 数据库注释同步完成（库：${result.database}，耗时 ${result.elapsedMs}ms）：补齐表注释 ${result.updatedTables.length} 张，字段注释 ${result.updatedColumns.length} 个（执行 ${result.executedStatements} 条 ALTER TABLE，跳过已齐全 ${result.skippedTables} 张）`
    )
  } else {
    console.log(
      `[DB Comments] 数据库注释校验通过（库：${result.database}，全部 ${result.skippedTables} 张表注释与字段注释已齐全，无需变更，耗时 ${result.elapsedMs}ms）`
    )
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
}
