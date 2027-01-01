# Build from the repository root:
#   docker build -f apps/portfolio/Dockerfile -t stock-portfolio .
#
# Configuration comes only from environment variables at run time; the image holds no secrets.

FROM node:22-alpine AS builder
WORKDIR /app

RUN npm install -g pnpm@9.15.9

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml turbo.json tsconfig.base.json ./
# Only the workspace packages the portfolio depends on (directly or through another package).
COPY packages/auth-guard ./packages/auth-guard
COPY packages/db ./packages/db
COPY packages/env ./packages/env
COPY packages/errors ./packages/errors
COPY packages/kafka ./packages/kafka
COPY packages/logger ./packages/logger
COPY packages/redis ./packages/redis
COPY packages/schemas ./packages/schemas
COPY packages/symbols ./packages/symbols
COPY packages/telemetry ./packages/telemetry
COPY packages/types ./packages/types
COPY apps/portfolio ./apps/portfolio

RUN pnpm install --frozen-lockfile
# `...` builds the app and every workspace package it depends on.
RUN pnpm exec turbo run build --filter=@stock-platform/portfolio...
RUN pnpm --filter @stock-platform/portfolio deploy --prod /out

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -g 1001 -S nodejs \
  && adduser -S -u 1001 -G nodejs nodejs

# /out holds dist/, migrations/ (read at start from ../migrations/ next to dist/) and the
# production node_modules.
COPY --from=builder /out/ ./

USER nodejs
EXPOSE 3006
# Node is PID 1, so SIGTERM reaches the app's shutdown handler (packages/env).
# --import loads the telemetry first, so it can wrap the libraries the app imports.
CMD ["node", "--import", "@stock-platform/telemetry", "dist/index.js"]
