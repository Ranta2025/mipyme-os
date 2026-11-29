# syntax=docker/dockerfile:1

# Production image for the API: the NestJS app is compiled once, then only the
# packages the process needs at runtime ship. The image also carries the versioned
# SQL migrations (`apps/api/drizzle`), so the same image applies the schema:
# Compose runs it as the `migrate` service
# (`node apps/api/dist/platform/database/migrate.js`) before the API starts.
#
# Build context is the repository root (npm workspaces):
#   docker build -f apps/api/Dockerfile .

# 1. Dependencies. Manifests first, so the layer is cached until a dependency
#    or the lockfile changes.
FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci

# 2. Build. `packages/contracts` compiles to `dist` first because the API
#    imports its types from there (decision 0004).
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contracts/tsconfig.json packages/contracts/package.json ./packages/contracts/
COPY packages/contracts/src ./packages/contracts/src
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json apps/api/nest-cli.json apps/api/package.json ./apps/api/
COPY apps/api/drizzle ./apps/api/drizzle
COPY apps/api/src ./apps/api/src
RUN npm run build:contracts && npm run build --workspace @mipyme-os/api
# Drop every dev dependency after compiling: the runtime stage copies the
# pruned tree, so TypeScript, the Nest CLI and the test runner never ship.
RUN npm prune --omit=dev

# 3. Runtime.
FROM node:26-alpine AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
# Versioned SQL migrations: the runtime stage applies them, so they ship with the
# image instead of being mounted from the host.
COPY --from=build --chown=node:node /app/apps/api/drizzle ./apps/api/drizzle
# The process never needs to write: run it as the unprivileged user.
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
