# syntax=docker/dockerfile:1
ARG NODE_VERSION=26.14.0
FROM node:${NODE_VERSION}-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1].split('+')[0]")"

FROM dependencies AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM dependencies AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
LABEL org.opencontainers.image.source="https://github.com/jlm-n/qwb"
WORKDIR /app
ENV NODE_ENV=production \
    QWB_BIND_HOST=0.0.0.0 \
    QWB_PORT=5173 \
    QWB_LIBRARY_DATABASE=/data/inventory.sqlite
COPY package.json LICENSE ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server ./server
COPY src/lib ./src/lib
COPY tools/dev-proxy.js ./tools/
RUN install -d -m 0700 -o node -g node /data
USER node
EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.QWB_PORT + '/healthz').then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "tools/dev-proxy.js", "--static"]
