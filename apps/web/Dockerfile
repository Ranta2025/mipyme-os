# syntax=docker/dockerfile:1

# Production image for the panel: Vite builds the static bundle, nginx serves it
# and forwards `/api` to the API service. Same origin in every environment, so
# the API needs no CORS (see `nginx.conf` and decision 0005).
#
# Build context is the repository root (npm workspaces):
#   docker build -f apps/web/Dockerfile .

# 1. Dependencies.
FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci

# 2. Build the static bundle. `apps/api` is only a manifest here: the web
#    workspace needs the hoisted tree, not the API sources.
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contracts/tsconfig.json packages/contracts/package.json ./packages/contracts/
COPY packages/contracts/src ./packages/contracts/src
COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html apps/web/package.json ./apps/web/
COPY apps/web/src ./apps/web/src
COPY apps/web/public ./apps/web/public
RUN npm run build:contracts && npm run build --workspace @mipyme-os/web

# 3. Runtime: nginx serves `dist` and proxies `/api` to the API service.
FROM nginx:stable-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
