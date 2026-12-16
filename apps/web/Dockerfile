# Web app: build static files, serve with nginx, proxy /api to the API container.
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
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @otr/web...
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN pnpm --filter @otr/web... build

FROM nginx:1.29-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
