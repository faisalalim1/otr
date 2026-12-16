# Whole app in one container, for hosts that give a single free service (Render).
# The API serves the built web app (WEB_DIR) and the worker runs beside it.
# Build context: repo root.   docker build -f deploy/render/Dockerfile .
FROM node:26-slim AS build
WORKDIR /repo
# pnpm only (never npm): unpack the pinned pnpm release from the registry tarball.
ADD https://registry.npmjs.org/pnpm/-/pnpm-12.23.0.tgz /tmp/pnpm.tgz
RUN mkdir -p /opt/pnpm && tar -xzf /tmp/pnpm.tgz -C /opt/pnpm --strip-components=1 \
 && echo '#!/bin/sh' > /usr/local/bin/pnpm \
 && echo 'exec node /opt/pnpm/bin/pnpm.mjs "$@"' >> /usr/local/bin/pnpm \
 && chmod +x /usr/local/bin/pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY scripts ./scripts
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY packages/contracts packages/contracts
COPY apps/api apps/api
COPY apps/web apps/web
RUN pnpm -r build \
 && pnpm --filter @otr/api deploy --prod --legacy /out

FROM node:26-slim
ENV NODE_ENV=production \
    WEB_DIR=/app/web \
    UPLOAD_DIR=/tmp/uploads
WORKDIR /app
COPY --from=build /out ./
COPY apps/api/migrations ./migrations
COPY --from=build /repo/apps/web/dist ./web
USER node
EXPOSE 10000
# 1. Use the host's public address for email links unless APP_URL is set.
# 2. Apply migrations; load the starter data only if the database is empty.
# 3. Keep the worker running in the background; the API is the main process.
CMD ["sh", "-c", "export APP_URL=${APP_URL:-$RENDER_EXTERNAL_URL} CORS_ORIGIN=${CORS_ORIGIN:-$RENDER_EXTERNAL_URL} && node dist/db/migrate.js && node dist/db/seed.js && (while true; do node dist/worker.js; echo 'worker stopped, restarting in 5s'; sleep 5; done &) && exec node dist/main.js"]
