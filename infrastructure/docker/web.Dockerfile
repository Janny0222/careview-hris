# syntax=docker/dockerfile:1
# SPA served by nginx over TLS; /api, /healthz and /readyz are proxied to the api service.
# Build from the repo root: docker build -f infrastructure/docker/web.Dockerfile .

FROM node:24-alpine AS build
WORKDIR /repo
RUN npm install --global --no-fund --no-audit pnpm@12.21.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/validation/package.json packages/validation/
COPY packages/payroll-engine/package.json packages/payroll-engine/
RUN pnpm install --frozen-lockfile --filter "@careview/web..."
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @careview/web build

FROM nginx:1.30-alpine AS runtime
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
# 443: the app over TLS (certs mounted at /etc/nginx/certs). 80: /healthz and a redirect.
EXPOSE 80 443
