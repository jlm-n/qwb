# syntax=docker/dockerfile:1
ARG NODE_VERSION=26.14.0
ARG GO_VERSION=1.27.5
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

FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS hdr-tools
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN <<'INSTALL_HDR_TOOLS'
set -eu
case "$TARGETARCH" in
    amd64)
        architecture=x86_64
        dovi_digest=1844258e13c26607b32224bf1fa82b595d3b35949f5467405fda560daad32b3f
        hdr_digest=06385f37a639d61ba21d4be3150c863846933bc3b58110e094d8fc8f1c2249f2
        ;;
    arm64)
        architecture=aarch64
        dovi_digest=b4f22a7db56954efe4ed8d02276d0f991799e84602f3584711be6c9df950cb15
        hdr_digest=5fb90607cd94296640f1fc2355207b8107b67baac96d37481423d08a9fce437d
        ;;
    *)
        echo "Unsupported HDR plot architecture: $TARGETARCH" >&2
        exit 1
        ;;
esac
mkdir -p /hdr-tools /hdr-notices
download_tool() {
    binary=$1
    version=$2
    digest=$3
    license_digest=$4
    archive="/tmp/$binary.tar.gz"
    asset="$binary-$version-$architecture-unknown-linux-musl.tar.gz"
    curl --fail --silent --show-error --location --retry 3 --output "$archive" "https://github.com/quietvoid/$binary/releases/download/$version/$asset"
    printf '%s  %s\n' "$digest" "$archive" | sha256sum --check
    tar -xzf "$archive" -C /hdr-tools "./$binary"
    rm "$archive"
    mkdir -p "/hdr-notices/$binary"
    notice="/hdr-notices/$binary/LICENSE"
    curl --fail --silent --show-error --location --retry 3 --output "$notice" "https://raw.githubusercontent.com/quietvoid/$binary/$version/LICENSE"
    printf '%s  %s\n' "$license_digest" "$notice" | sha256sum --check
}
download_tool dovi_tool 2.3.4 "$dovi_digest" e9d76c149b1176de4aa0202cfb6a4a266a0c4cb71959f429d670c3a857f95e52
download_tool hdr10plus_tool 1.7.2 "$hdr_digest" f35d4515dd8d81c7996af2b20e9605561d1af0c21bc12ba7cc4fa4c60aed2178
INSTALL_HDR_TOOLS

FROM --platform=$BUILDPLATFORM golang:${GO_VERSION}-bookworm AS go-build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /app
ENV GOTOOLCHAIN=local
COPY go.mod go.sum ./
RUN go mod download
COPY frontend_*.go ./
COPY cmd ./cmd
COPY internal ./internal
COPY --from=build /app/dist ./dist
RUN CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" go build -mod=readonly -tags qwb_embed -trimpath -o /out/qwb ./cmd/qwb

FROM node:${NODE_VERSION}-bookworm-slim AS runtime-base
LABEL org.opencontainers.image.source="https://github.com/jlm-n/qwb"
WORKDIR /app
ENV NODE_ENV=production QWB_DOCKER=1
COPY package.json LICENSE ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=hdr-tools /hdr-tools/ /usr/local/bin/
COPY --from=hdr-tools /hdr-notices/ /usr/local/share/doc/
COPY server ./server
COPY src/lib ./src/lib
COPY src/types ./src/types
COPY src/components/torrentTable/normalizeTorrentName.ts src/components/torrentTable/normalizeTorrentPath.ts ./src/components/torrentTable/
COPY tools/dev-proxy.js ./tools/
COPY --chmod=755 tools/docker-entrypoint.sh /usr/local/bin/qwb-entrypoint
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core mediainfo util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /data
ENTRYPOINT ["qwb-entrypoint"]

# Standalone Go runtime with a separate authentication database.
FROM debian:bookworm-slim AS go-native
LABEL org.opencontainers.image.source="https://github.com/jlm-n/qwb"
WORKDIR /app
ENV QWB_DOCKER=1
COPY LICENSE ./
COPY --from=go-build /out/qwb /usr/local/bin/qwb
COPY --from=hdr-tools /hdr-tools/ /usr/local/bin/
COPY --from=hdr-tools /hdr-notices/ /usr/local/share/doc/
COPY --chmod=755 tools/docker-entrypoint.sh /usr/local/bin/qwb-entrypoint
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg fonts-dejavu-core mediainfo util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 /data

RUN --network=none --mount=type=tmpfs,target=/data <<'GO_NATIVE_SMOKE_TEST'
set -eu
mediainfo --Version >/dev/null
ffmpeg -version >/dev/null
dovi_tool --version >/dev/null
hdr10plus_tool --version >/dev/null
cat > /data/qwb.conf <<'QWB_CONF'
QWB_PORT=15173
QWB_ORIGIN=http://localhost:15173
QWB_ADMIN_USERNAME=qwb-admin
QWB_LIBRARY_ENABLED=1
QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0
QWB_MCP_HTTP_TOKEN=smoke-mcp-token
QBITTORRENT_INSTANCE_URL=http://127.0.0.1:9
QBITTORRENT_API_TOKEN=smoke-qbittorrent-token
QWB_CONF
chown 1000:1000 /data/qwb.conf
chmod 600 /data/qwb.conf
qwb-entrypoint qwb &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
    kill -0 "$server_pid" 2>/dev/null || { wait "$server_pid"; exit 1; }
    if qwb health 2>/dev/null; then
        invitation=$(qwb-entrypoint qwb bootstrap)
        case "$invitation" in
            'http://localhost:15173/#/enroll?token='?*) ;;
            *) echo 'Go administrator invitation could not be issued.' >&2; exit 1 ;;
        esac
        exit 0
    fi
    sleep 1
done
echo 'The standalone QWB Go server did not become healthy.' >&2
exit 1
GO_NATIVE_SMOKE_TEST

EXPOSE 15173
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["qwb", "health"]
ENTRYPOINT ["qwb-entrypoint"]
CMD ["qwb"]

FROM go-native AS go-runtime

# Legacy compatibility for deployments still settling Node add jobs.
FROM runtime-base AS go-compat
ENV QWB_GO_WORKER_SCRIPT=/app/tools/dev-proxy.js
COPY --from=go-build /out/qwb /usr/local/bin/qwb

# Test the Go listener and compatibility worker with disposable databases.
RUN --network=none --mount=type=tmpfs,target=/data <<'GO_SMOKE_TEST'
set -eu
cat > /data/qwb.conf <<'QWB_CONF'
QWB_PORT=15173
QWB_ORIGIN=http://localhost:15173
QWB_GO_AUTH_DATABASE=/data/auth-go.sqlite
QWB_LIBRARY_ENABLED=1
QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0
QWB_MCP_HTTP_TOKEN=smoke-mcp-token
QBITTORRENT_INSTANCE_URL=http://127.0.0.1:9
QBITTORRENT_API_TOKEN=smoke-qbittorrent-token
QWB_CONF
chown node:node /data/qwb.conf
chmod 600 /data/qwb.conf

qwb-entrypoint qwb &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
    kill -0 "$server_pid" 2>/dev/null || { wait "$server_pid"; exit 1; }
    if node -e 'fetch("http://127.0.0.1:15173/healthz", { headers: { Host: "localhost:15173" }, signal: AbortSignal.timeout(1000) }).then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))'; then
        exit 0
    fi
    sleep 1
done
echo 'QWB Go did not become healthy with the compatibility worker enabled.' >&2
exit 1
GO_SMOKE_TEST

EXPOSE 15173
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "import { readQwbConfig } from './server/runtime-config.ts'; const { settings } = readQwbConfig(); const port = String(settings.QWB_PORT ?? 15173).trim(); const host = new URL(settings.QWB_ORIGIN?.trim() || 'http://localhost:' + port).host; fetch('http://127.0.0.1:' + port + '/healthz', { headers: { Host: host }, signal: AbortSignal.timeout(1000) }).then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]
CMD ["qwb"]

# Keep the legacy Node image available for local compatibility builds.
FROM runtime-base AS runtime

# Test the packaged server with the Library and MCP enabled and disposable databases.
RUN --network=none --mount=type=tmpfs,target=/data <<'SMOKE_TEST'
set -eu
mediainfo --Version >/dev/null
ffmpeg -version >/dev/null
dovi_tool --version >/dev/null
hdr10plus_tool --version >/dev/null
cat > /data/qwb.conf <<'QWB_CONF'
QWB_PORT=15173
QWB_LIBRARY_ENABLED=1
QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0
QWB_MCP_HTTP_TOKEN=smoke-mcp-token
QBITTORRENT_INSTANCE_URL=http://127.0.0.1:9
QBITTORRENT_API_TOKEN=smoke-qbittorrent-token
BETTER_AUTH_SECRET=qwb-docker-smoke-test-disposable-auth-secret
QWB_ADMIN_USERNAME=qwb-admin
QWB_ADMIN_PASSWORD=docker-smoke-password
QWB_CONF
chown node:node /data/qwb.conf
chmod 600 /data/qwb.conf

qwb-entrypoint node tools/dev-proxy.js --static &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
    kill -0 "$server_pid" 2>/dev/null || { wait "$server_pid"; exit 1; }
    if node -e 'fetch("http://127.0.0.1:15173/healthz", { signal: AbortSignal.timeout(1000) }).then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))'; then
        exit 0
    fi
    sleep 1
done
echo 'QWB did not become healthy with the Library enabled.' >&2
exit 1
SMOKE_TEST

EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "import { readQwbConfig } from './server/runtime-config.ts'; const { settings } = readQwbConfig(); fetch('http://127.0.0.1:' + (settings.QWB_PORT ?? 5173) + '/healthz').then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "tools/dev-proxy.js", "--static"]

FROM go-runtime AS release
