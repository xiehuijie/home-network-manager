# syntax=docker/dockerfile:1.7

# ==============================================================================
# Stage 1: Install workspace dependencies (without running git-hook prepare)
# ==============================================================================
FROM node:24-slim AS deps

WORKDIR /app

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN npm install -g pnpm@12.28.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/liquid-glass/package.json ./packages/liquid-glass/package.json
COPY packages/aceternity-ui/package.json ./packages/aceternity-ui/package.json
COPY packages/magic-ui/package.json ./packages/magic-ui/package.json

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts

# ==============================================================================
# Stage 2: Sync UI registries & build Next.js standalone bundle
# ==============================================================================
FROM deps AS builder

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

COPY . .

# 拉取 packages/* 中被 gitignore 的第三方 UI 组件源码后执行生产构建
RUN pnpm run ui:sync && pnpm run build

# ==============================================================================
# Stage 3: Minimal production runtime image (all secrets injected at runtime)
# ==============================================================================
FROM node:24-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV PREVIEW_PROXY_HOST=0.0.0.0
ENV PREVIEW_PROXY_PORT=3001
ENV DATA_DIR=/app/data

RUN mkdir -p /app/data

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

EXPOSE 3000 3001

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/login').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
