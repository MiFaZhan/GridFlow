import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  buildColumnModifyClause,
  buildTableCommentAlterPlan,
  DB_SCHEMA_COMMENTS,
  generateStaticCommentsSql
} from '../src/lib/db-comments.ts'
import {
  CREATE_MIGRATION_TABLE_SQL,
  DDL_MIGRATIONS,
  MIGRATION_TABLE_NAME
} from '../src/lib/db-migrations.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const serverRoot = path.resolve(__dirname, '..')
const schemaPrismaPath = path.join(serverRoot, 'prisma/schema.prisma')
const staticCommentsSqlPath = path.join(serverRoot, 'prisma/comments.sql')

const PRISMA_SCALAR_TYPES = new Set([
  'Int',
  'BigInt',
  'String',
  'Boolean',
  'DateTime',
  'Decimal',
  'Float',
  'Json',
  'Bytes'
])

function parsePrismaSchemaTables(source) {
  const enums = new Set()
  for (const match of source.matchAll(/^\s*enum\s+(\w+)\s*\{/gm)) {
    enums.add(match[1])
  }

  const tables = new Map()
  const modelRegex = /^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm
  for (const match of source.matchAll(modelRegex)) {
    const [, modelName, body] = match
    const mapMatch = body.match(/@@map\("([^"]+)"\)/)
    const tableName = mapMatch ? mapMatch[1] : modelName
    const cols = []

    for (const rawLine of body.split('\n')) {
      const line = rawLine.replace(/\/\/.*$/, '').trim()
      if (!line || line.startsWith('@@')) continue
      const fieldMatch = line.match(/^(\w+)\s+(\w+)(\[\])?(\?)?/)
      if (!fieldMatch) continue
      const [, fieldName, fieldType, isList] = fieldMatch
      if (isList) continue
      if (!PRISMA_SCALAR_TYPES.has(fieldType) && !enums.has(fieldType)) continue
      const colMapMatch = line.match(/@map\("([^"]+)"\)/)
      cols.push(colMapMatch ? colMapMatch[1] : fieldName)
    }

    tables.set(tableName, cols)
  }

  return tables
}

function collectManagedDdlTables() {
  const tables = new Map()

  const parseCols = (createSql) => {
    const cols = []
    for (const rawLine of createSql.split('\n')) {
      const line = rawLine.trim()
      if (!line.startsWith('`')) continue
      const m = line.match(/^`([^`]+)`\s+/)
      if (m) cols.push(m[1])
    }
    return cols
  }

  tables.set(MIGRATION_TABLE_NAME, new Set(parseCols(CREATE_MIGRATION_TABLE_SQL)))

  for (const m of DDL_MIGRATIONS) {
    for (const t of m.tables ?? []) {
      const set = tables.get(t.name) ?? new Set()
      for (const col of parseCols(t.createSql)) set.add(col)
      for (const col of t.columns) set.add(col.name)
      tables.set(t.name, set)
    }
    for (const c of m.columns ?? []) {
      const set = tables.get(c.table) ?? new Set()
      set.add(c.column)
      tables.set(c.table, set)
    }
  }

  return tables
}

test('schema.prisma 与 DDL_MIGRATIONS 的全部数据表与字段 100% 具备中文注释且无漂移', () => {
  const prismaSource = fs.readFileSync(schemaPrismaPath, 'utf8')
  const prismaTables = parsePrismaSchemaTables(prismaSource)
  const ddlTables = collectManagedDdlTables()

  assert.ok(prismaTables.size >= 34, `预期至少 34 张业务表，实际解析到 ${prismaTables.size}`)

  // 1) schema.prisma 每张表、每个列必须有非空注释
  for (const [tableName, cols] of prismaTables) {
    const spec = DB_SCHEMA_COMMENTS[tableName]
    assert.ok(spec, `schema.prisma 表 \`${tableName}\` 缺少 DB_SCHEMA_COMMENTS 定义`)
    assert.ok(spec.tableComment.trim().length > 0, `表 \`${tableName}\` 表注释不能为空`)
    assert.ok(spec.tableComment.length <= 2048, `表 \`${tableName}\` 表注释超长`)
    for (const colName of cols) {
      const comment = spec.columns[colName]
      assert.ok(comment && comment.trim().length > 0, `表 \`${tableName}\` 字段 \`${colName}\` 缺少注释`)
      assert.ok(comment.length <= 1024, `表 \`${tableName}\` 字段 \`${colName}\` 注释超长`)
    }
  }

  // 2) DDL_MIGRATIONS（含 _app_schema_migrations）每张表、每个列必须有注释，且反向无冗余列
  for (const [tableName, colSet] of ddlTables) {
    const spec = DB_SCHEMA_COMMENTS[tableName]
    assert.ok(spec, `DDL 受管表 \`${tableName}\` 缺少 DB_SCHEMA_COMMENTS 定义`)
    for (const colName of colSet) {
      assert.ok(
        spec.columns[colName]?.trim(),
        `DDL 受管表 \`${tableName}\` 字段 \`${colName}\` 缺少注释`
      )
    }
    for (const definedCol of Object.keys(spec.columns)) {
      assert.ok(
        colSet.has(definedCol),
        `DB_SCHEMA_COMMENTS 中表 \`${tableName}\` 存在 DDL 中未定义的冗余字段 \`${definedCol}\``
      )
    }
  }

  // 3) 非可选表必须均在受管 DDL 表清单中
  for (const [tableName, spec] of Object.entries(DB_SCHEMA_COMMENTS)) {
    if (spec.optional) continue
    assert.ok(
      ddlTables.has(tableName),
      `DB_SCHEMA_COMMENTS 中表 \`${tableName}\` 未在 DDL_MIGRATIONS 中声明`
    )
  }
})

test('buildColumnModifyClause 兼容 MySQL 5.7/8.0 无损重建各类列定义', () => {
  // 自增主键
  assert.equal(
    buildColumnModifyClause(
      {
        tableName: 'users',
        columnName: 'id',
        dataType: 'int',
        columnType: 'int(11)',
        isNullable: 'NO',
        columnDefault: null,
        extra: 'auto_increment',
        characterSetName: null,
        collationName: null,
        columnComment: ''
      },
      '主键ID'
    ),
    "MODIFY COLUMN `id` int(11) NOT NULL AUTO_INCREMENT COMMENT '主键ID'"
  )

  // MySQL 8.0 DEFAULT_GENERATED + on update CURRENT_TIMESTAMP(3) 必须剔除非法关键字 DEFAULT_GENERATED
  const mysql8Ts = buildColumnModifyClause(
    {
      tableName: 'user_server_ssh_credentials',
      columnName: 'updated_at',
      dataType: 'datetime',
      columnType: 'datetime(3)',
      isNullable: 'NO',
      columnDefault: 'CURRENT_TIMESTAMP(3)',
      extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)',
      characterSetName: null,
      collationName: null,
      columnComment: ''
    },
    '最后更新时间'
  )
  assert.equal(
    mysql8Ts,
    "MODIFY COLUMN `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '最后更新时间'"
  )
  assert.doesNotMatch(mysql8Ts, /DEFAULT_GENERATED/i)

  // VARCHAR 中文默认值 + 字符集排序规则 + 单引号转义
  assert.equal(
    buildColumnModifyClause(
      {
        tableName: 'storage_obs_configs',
        columnName: 'provider',
        dataType: 'varchar',
        columnType: 'varchar(32)',
        isNullable: 'NO',
        columnDefault: '华为云 OBS',
        extra: '',
        characterSetName: 'utf8mb4',
        collationName: 'utf8mb4_unicode_ci',
        columnComment: ''
      },
      "厂商名称（如 '华为云 OBS'）"
    ),
    "MODIFY COLUMN `provider` varchar(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '华为云 OBS' COMMENT '厂商名称（如 ''华为云 OBS''）'"
  )

  // VARCHAR 空串默认值保留 DEFAULT ''
  assert.equal(
    buildColumnModifyClause(
      {
        tableName: 'work_items',
        columnName: 'module_name',
        dataType: 'varchar',
        columnType: 'varchar(100)',
        isNullable: 'NO',
        columnDefault: '',
        extra: '',
        characterSetName: 'utf8mb4',
        collationName: 'utf8mb4_unicode_ci',
        columnComment: ''
      },
      '功能模块名称'
    ),
    "MODIFY COLUMN `module_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '' COMMENT '功能模块名称'"
  )

  // TEXT / MEDIUMTEXT 不追加 DEFAULT 子句（兼容 MySQL 5.7）
  assert.equal(
    buildColumnModifyClause(
      {
        tableName: 'help_docs',
        columnName: 'content',
        dataType: 'mediumtext',
        columnType: 'mediumtext',
        isNullable: 'NO',
        columnDefault: null,
        extra: '',
        characterSetName: 'utf8mb4',
        collationName: 'utf8mb4_unicode_ci',
        columnComment: ''
      },
      '文档正文内容'
    ),
    "MODIFY COLUMN `content` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '文档正文内容'"
  )

  // 布尔 / 数值默认值不加引号
  assert.equal(
    buildColumnModifyClause(
      {
        tableName: 'asset_servers',
        columnName: 'ssh_port',
        dataType: 'int',
        columnType: 'int(11)',
        isNullable: 'NO',
        columnDefault: '22',
        extra: '',
        characterSetName: null,
        collationName: null,
        columnComment: ''
      },
      'SSH 端口号'
    ),
    "MODIFY COLUMN `ssh_port` int(11) NOT NULL DEFAULT 22 COMMENT 'SSH 端口号'"
  )

  // 生成列自动跳过
  assert.equal(
    buildColumnModifyClause(
      {
        tableName: 'demo',
        columnName: 'full_name',
        dataType: 'varchar',
        columnType: 'varchar(128)',
        isNullable: 'YES',
        columnDefault: null,
        extra: 'VIRTUAL GENERATED',
        characterSetName: 'utf8mb4',
        collationName: 'utf8mb4_unicode_ci',
        columnComment: '',
        generationExpression: "concat(`a`, `b`)"
      },
      '完整名'
    ),
    null
  )
})

test('buildTableCommentAlterPlan 仅对差异注释生成单条合并 ALTER TABLE，一致时幂等跳过', () => {
  const spec = {
    group: '测试',
    tableComment: '示例表',
    columns: {
      id: '主键ID',
      name: '名称'
    }
  }
  const cols = [
    {
      tableName: 'demo',
      columnName: 'id',
      dataType: 'int',
      columnType: 'int(11)',
      isNullable: 'NO',
      columnDefault: null,
      extra: 'auto_increment',
      characterSetName: null,
      collationName: null,
      columnComment: '主键ID'
    },
    {
      tableName: 'demo',
      columnName: 'name',
      dataType: 'varchar',
      columnType: 'varchar(64)',
      isNullable: 'NO',
      columnDefault: '',
      extra: '',
      characterSetName: 'utf8mb4',
      collationName: 'utf8mb4_unicode_ci',
      columnComment: ''
    }
  ]

  // 仅 name 缺注释、表注释也缺 -> 合并为一条 SQL，跳过已一致的 id
  const partial = buildTableCommentAlterPlan('demo', '', cols, spec)
  assert.equal(partial.tableCommentChanged, true)
  assert.deepEqual(partial.changedColumns, ['name'])
  assert.ok(partial.sql)
  assert.doesNotMatch(partial.sql, /MODIFY COLUMN `id`/)
  assert.match(partial.sql, /MODIFY COLUMN `name`/)
  assert.match(partial.sql, /COMMENT = '示例表'$/)

  // 全部一致 -> 返回 null，零 DDL 执行
  const noop = buildTableCommentAlterPlan(
    'demo',
    '示例表',
    cols.map((c) => ({ ...c, columnComment: spec.columns[c.columnName] })),
    spec
  )
  assert.equal(noop.sql, null)
  assert.equal(noop.tableCommentChanged, false)
  assert.deepEqual(noop.changedColumns, [])
})

test('静态 SQL 注释脚本 apps/server/prisma/comments.sql 与代码权威定义保持同步', () => {
  assert.ok(fs.existsSync(staticCommentsSqlPath), '缺少 apps/server/prisma/comments.sql')
  const actual = fs.readFileSync(staticCommentsSqlPath, 'utf8')
  const expected = generateStaticCommentsSql()
  assert.equal(
    actual,
    expected,
    'apps/server/prisma/comments.sql 与 db-comments.ts 不同步，请运行 `pnpm db:comments:generate` 更新'
  )
})
