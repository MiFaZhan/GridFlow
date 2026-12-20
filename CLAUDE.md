# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

GridFlow · 格流（研发项目管理与交付工作台）：a Grid-first web tool replacing spreadsheet-based sprint planning, plus a resource ledger (服务器/域名/云账号/小程序 assets) and Aliyun Yunxiao (Codeup/Flow) integration. UI text, error messages, and commit messages are in Chinese. Product specs live in `docs/PRD.md` and `docs/PRD-assets-ledger.md`.

## Commands

pnpm monorepo (Node ≥ 20, pnpm 11). Run from the repo root:

```bash
pnpm install --config.dangerouslyAllowAllBuilds=true   # needed so prisma/esbuild postinstall scripts run
pnpm dev            # shared (tsc --watch) + server (tsx watch, :3001) + web (vite, :5173) in parallel
pnpm dev:server     # server only
pnpm dev:web        # web only (proxies /api → 127.0.0.1:3001)
pnpm typecheck      # shared → server → web; main static verification step
pnpm test           # server contract & unit tests (no DB required)
pnpm test:mysql     # server MySQL transaction rollback integration tests (requires local MySQL)
pnpm build          # shared → server → web (order matters)
pnpm db:generate    # prisma generate (run after editing schema.prisma)
pnpm db:push        # prisma db push to local DB
pnpm db:comments    # sync MySQL table & column Chinese comments idempotently (supports -- --dry-run)
pnpm db:comments:generate  # regenerate apps/server/prisma/comments.sql from db-comments.ts
pnpm db:seed        # seed default projects & admin (set DEFAULT_ADMIN_PASSWORD in .env or save generated password)
```

No linter is configured; verify with `pnpm typecheck`, `pnpm test` (and `pnpm test:mysql` when local MySQL is running), and `pnpm build`.

Local setup: `cp .env.development.example apps/server/.env` and set `DATABASE_URL`. `docker-compose.dev.yml` provides a MySQL 8 on host port `33066`. Production uses root `.env.production` loaded by `docker-compose.yml` (`docker compose up -d --build`); `Dockerfile.runtime` (select via `DOCKERFILE=Dockerfile.runtime`) only copies pre-built `apps/` for CI-built deploys.

## Production Pipeline Deploy

- Aliyun Yunxiao Flow pipeline: configurable via `DEPLOY_PIPELINE_ID`, `DEPLOY_PIPELINE_NAME`, and `YUNXIAO_ORG_ID`.
- One-click CLI trigger: `pnpm deploy:prod` (implemented in `scripts/deploy-prod.mjs`). Reads credentials from `.env.deploy.local` (git-ignored, template in `.env.deploy.example`) or shell env (`YUNXIAO_PAT` for direct Yunxiao OpenAPI, or `PM_USERNAME` + `PM_PASSWORD` / `PM_TOKEN` via `POST /api/yunxiao/flow/pipelines/:id/runs`).
- Supports `--branch <name>`, `--comment <text>`, `--no-wait`, `--dry-run`. By default it triggers `main` and polls until completion.

## Architecture

- `packages/shared` — enums, DTO types, RBAC permission registry (`src/permissions.ts`), work-item data permission rules, and enum display metadata shared by server and web. Consumed via its compiled `dist/`, so it must be built (or running in watch via `pnpm dev`) before server/web typecheck sees changes.
- `apps/server` — Fastify 5 + Prisma 6 (MySQL), ESM (`"type": "module"`, imports use `.js` suffixes).
  - `src/app.ts` registers every module explicitly (`await xxxRoutes(app)`); each `src/modules/<name>/routes.ts` exports one function that declares full `/api/...` paths. A new module must be added there.
  - Auth & RBAC: `src/plugins/auth.ts` + `src/lib/rbac.ts` decorate `app.authenticate`, `app.requireAdmin`, `app.requirePermission`, `app.requireAnyPermission`, and `app.requireAllPermissions`. `authenticate` resolves active user + multi-role permissions (30s cache, invalidated on role/user changes); deactivated users get 401, DB transient failures surface as 503.
  - Errors & Idempotency: `src/lib/errors.ts` centralizes error handling (`HttpError`, `ZodError`, Prisma codes → `{ message, code, requestId }`, hiding internal 5xx details). `src/lib/idempotency.ts` provides InnoDB row-locked import receipts (cleaned up by `src/lib/log-retention.ts`).
  - Request bodies are validated with zod schemas; the web client automatically toasts `message` (with `requestId` on 5xx).
  - In production the server also serves `apps/web/dist` with SPA fallback (single container on :3001).
  - Multi-config tables `YunxiaoEnterpriseConfig` and `StorageObsConfig` (with primary switching) hold Yunxiao and Huawei OBS configs; `SystemSetting` stores runtime flags and temporary import receipts.
  - Secrets: `lib/crypto.ts` AES-256-GCM. Yunxiao PATs use `YUNXIAO_TOKEN_SECRET` (falls back to a key derived from `JWT_SECRET`); asset credentials and OBS keys use `ASSET_SECRET_KEY`. Changing these keys makes stored secrets undecryptable.
  - Work item codes `REQ/BUG/OTH-YYYYMMDD-XXXXXX` are batch-allocated via `lib/code-gen.ts` (`allocateWorkItemCodes`).
  - Excel import (`modules/excel/importer.ts` + `commit.ts`) is tailored to the legacy `2026-12迭代计划排期.xlsx` layout; `modules/feedback/` handles customer feedback boards, public share portal, Tencent Docs import, and WorkItem status auto-sync (`sync.ts`); `modules/assets/` handles servers (with SSH live logs), services, mini-programs, cloud accounts, and Aliyun DNS domains.
- `apps/web` — Vue 3 + Vite + Element Plus + UnoCSS + Pinia + ECharts. `@` aliases `src/`.
  - `src/api/client.ts` axios instance (`baseURL: '/api'`, token in `localStorage.pm_token`, 401 → redirect to `/login`, route-change GET abort); typed API wrappers in `src/api/index.ts`, `src/api/assets.ts`, and `src/api/feedback.ts`.
  - `stores/workspace.ts` caches projects/users/sprints/modules globally; refresh it after mutating those entities.
  - Routes in `src/router/index.ts` use `meta.permission` for RBAC guards; sidebar groups live in `layouts/MainLayout.vue`.
  - The core grid UX (inline add with Enter, click-to-edit cells, paste-to-create rows, grouping by 项目 → 功能模块) lives in `components/grid/`.

## Database schema changes (important)

The schema and comments are maintained in three synchronized places:

1. `apps/server/prisma/schema.prisma` — for the Prisma client (`pnpm db:generate`).
2. `apps/server/src/lib/db-migrations.ts` — `DDL_MIGRATIONS`, the authoritative versioned DDL registry used in production.
3. `apps/server/src/lib/db-comments.ts` — `DB_SCHEMA_COMMENTS`, the authoritative Chinese table & column comment registry (exported to `apps/server/prisma/comments.sql` via `pnpm db:comments:generate`).

On every server start, `lib/db-bootstrap.ts` (`ensureDatabaseSchema`, controlled by `AUTO_MIGRATE_DDL`, default on) takes a MySQL `GET_LOCK`, inspects `information_schema`, idempotently creates missing tables/columns/indexes/foreign keys/column-type changes, and then runs `syncDatabaseComments` to losslessly backfill any missing or updated table/column comments (rebuilding `MODIFY COLUMN` clauses directly from `information_schema.COLUMNS`), recording applied IDs in `_app_schema_migrations`. Production never runs `prisma db push`.

When adding a table, column, index, or FK: update `schema.prisma`, **append** a new entry to the end of `DDL_MIGRATIONS` (id format `YYYYMMDD_NNN_description`), add Chinese comments in `DB_SCHEMA_COMMENTS` (`db-comments.ts`), and run `pnpm db:comments:generate` to refresh `apps/server/prisma/comments.sql` (enforced by unit tests in `apps/server/test/db-comments.test.mjs`). Don't edit already-shipped migration entries. Column `definitionSql` used for ALTER self-healing should include a `DEFAULT` for `NOT NULL` columns so it can be added to tables with existing rows.
