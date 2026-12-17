# Build from the repository root:
#   docker build -f apps/frontend/Dockerfile -t stock-frontend .
#
# The image needs no configuration: the app calls only its own origin (/bff, /quotes, /stream,
# /portfolio/, /realms), and the reverse proxy in front routes those (README Q9). Keep it that
# way: a VITE_* value read by app code would be baked in here at build time.

FROM node:22-alpine AS builder
WORKDIR /app

RUN npm install -g pnpm@9.15.9

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml turbo.json tsconfig.base.json ./
COPY packages/design-tokens ./packages/design-tokens
COPY apps/frontend ./apps/frontend

RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo run build --filter=@stock-platform/frontend...

# nginx built to run as a non-root user (uid 101) on port 8080.
FROM nginxinc/nginx-unprivileged:1.30-alpine AS runner

COPY apps/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/frontend/dist /usr/share/nginx/html

EXPOSE 8080
