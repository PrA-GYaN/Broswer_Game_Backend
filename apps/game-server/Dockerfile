# Production image for apps/game-server (S0-T09). Build context: repository root.
#   docker build -f apps/game-server/Dockerfile .
# Same Node LTS as .nvmrc.

FROM node:26.15.0-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN npm install -g pnpm@12.29.0 --allow-scripts=pnpm
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter @arena/game-server...
RUN pnpm turbo run build --filter=@arena/game-server
# Self-contained production tree with only runtime dependencies.
RUN pnpm deploy --filter @arena/game-server --prod --legacy /out

FROM node:26.15.0-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 2567
# Exec form (no shell wrapper) so the host's SIGTERM reaches Node directly.
# --import loads Sentry before any other module (OBS-02).
CMD ["node", "--import", "./dist/instrument.js", "dist/index.js"]
