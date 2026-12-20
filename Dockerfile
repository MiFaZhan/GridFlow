FROM node:22-alpine AS base
WORKDIR /app

ARG ALPINE_MIRROR=https://mirrors.aliyun.com/alpine
ARG NPM_REGISTRY=https://registry.npmmirror.com
ENV TZ=Asia/Shanghai \
    CI=true \
    UV_USE_IO_URING=0 \
    npm_config_registry=${NPM_REGISTRY}

RUN sed -i -E "s|https?://(dl-)?cdn\.alpinelinux\.org(/alpine)?/|${ALPINE_MIRROR}/|g" /etc/apk/repositories \
    && apk add --no-cache openssl tzdata \
    && npm install -g pnpm@11.20.0 --registry=${NPM_REGISTRY} --no-audit --no-fund

FROM base AS builder
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile --config.dangerouslyAllowAllBuilds=true

COPY packages packages
COPY apps apps

RUN pnpm --filter @proj-manager/server db:generate
RUN pnpm build

FROM base AS runner
ENV NODE_ENV=production
RUN apk add --no-cache font-noto-cjk

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/server/package.json ./apps/server/
COPY --from=builder /app/apps/server/prisma ./apps/server/prisma
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/package.json ./apps/web/
COPY --from=builder /app/apps/web/dist ./apps/web/dist

RUN pnpm install --prod --frozen-lockfile --filter @proj-manager/server... --config.dangerouslyAllowAllBuilds=true
RUN pnpm --filter @proj-manager/server db:generate

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
