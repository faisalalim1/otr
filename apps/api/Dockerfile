# API and worker image (same code, different command). Build context: repo root.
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
RUN pnpm install --frozen-lockfile --filter @otr/api...
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN pnpm --filter @otr/api... build \
 && pnpm --filter @otr/api deploy --prod --legacy /out

FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
COPY apps/api/migrations ./migrations
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
