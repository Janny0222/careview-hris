# syntax=docker/dockerfile:1
# API + worker + migrator image. Build from the repo root:
#   docker build -f infrastructure/docker/api.Dockerfile .
# Runs `node dist/server.js` by default; the worker uses `node dist/worker.js`, the one-shot
# migrator `node dist/migrate-cli.js`, and `node dist/audit-verify.js` checks the audit chain.

FROM node:24-alpine AS build
WORKDIR /repo
RUN npm install --global --no-fund --no-audit pnpm@12.21.0
# Manifests first so the dependency layer is cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/validation/package.json packages/validation/
COPY packages/payroll-engine/package.json packages/payroll-engine/
RUN pnpm install --frozen-lockfile --filter "@careview/api..."
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter @careview/api build \
 && pnpm --filter @careview/api --prod deploy /out

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
# Every entrypoint (migrate, api, worker, CLIs) validates env on load; production requires this.
ENV FILE_STORAGE_DIR=/var/lib/careview/files
WORKDIR /app
# Root-owned and read-only to the runtime user.
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
# Private file storage (a volume in compose); the runtime user must be able to write to it.
RUN mkdir -p /var/lib/careview/files && chown node:node /var/lib/careview/files
USER node
EXPOSE 4000
CMD ["node", "--enable-source-maps", "dist/server.js"]
