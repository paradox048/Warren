# Warren: one Dockerfile, two images.
#   docker build --target web    -t warren-web .
#   docker build --target worker -t warren-worker .
# No .env is copied in (see .dockerignore): every setting comes from the environment
# the container is started with. See docs/deploy.md.

ARG NODE_IMAGE=node:22-bookworm-slim

# --- Shared base: Node and the pnpm version pinned in package.json -------------------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# --- Every dependency, for the build ------------------------------------------------
# Install scripts stay off, as pnpm-workspace.yaml sets. esbuild (under tsx and
# drizzle-kit) asks for one, but its binary comes from a platform package, so the
# refusal is not made an error here.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/providers/package.json packages/providers/
RUN pnpm install --frozen-lockfile --config.strict-dep-builds=false

# --- The Next build, as a standalone server -----------------------------------------
FROM deps AS build
COPY . .
RUN pnpm --filter @warren/web build

# --- Web: only the standalone output, run as an unprivileged user -------------------
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]

# --- Worker: production dependencies and the TypeScript source it runs with tsx -----
FROM base AS worker
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/providers/package.json packages/providers/
RUN pnpm install --frozen-lockfile --prod --config.strict-dep-builds=false
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/db packages/db
COPY packages/providers packages/providers
COPY apps/web/tsconfig.json apps/web/
COPY apps/web/src apps/web/src
RUN chown -R node:node /app
USER node
WORKDIR /app/apps/web
CMD ["node_modules/.bin/tsx", "src/server/jobs/worker.ts"]
