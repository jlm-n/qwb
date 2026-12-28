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

FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS youtube-tools
ARG TARGETARCH
ARG YTDLP_CHANNEL=nightly
ARG YTDLP_VERSION=latest
ARG YTDLP_CHECKSUM_SHA256=""
ARG YTDLP_SOURCE_REF=""
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl jq unzip && rm -rf /var/lib/apt/lists/*
WORKDIR /tmp/youtube-tools
RUN <<'INSTALL_YOUTUBE_TOOLS'
set -eu
case "$TARGETARCH" in
    amd64)
        ytdlp_asset=yt-dlp_linux
        deno_asset=deno-x86_64-unknown-linux-gnu.zip
        deno_digest=8ce63c0f2940d01c56d01c24669876398f2308ace98791f0648e882e09cb2b63
        ;;
    arm64)
        ytdlp_asset=yt-dlp_linux_aarch64
        deno_asset=deno-aarch64-unknown-linux-gnu.zip
        deno_digest=1bd35139f9c0834e9b79d251584109cbe645954262f6378de313dae527d98e2c
        ;;
    *)
        echo "Unsupported YouTube tool architecture: $TARGETARCH" >&2
        exit 1
        ;;
esac

fetch() {
    curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 --max-time 180 \
        --proto '=https' --proto-redir '=https' "$@"
}

ytdlp_repository=yt-dlp/yt-dlp
case "$YTDLP_CHANNEL" in
    nightly) ytdlp_repository=yt-dlp/yt-dlp-nightly-builds ;;
    stable) ;;
    *) echo 'YTDLP_CHANNEL must be nightly or stable.' >&2; exit 1 ;;
esac
ytdlp_version_pattern='^[0-9]{4}\.[0-9]{2}\.[0-9]{2}(\.[0-9]+)?$'
ytdlp_version=$YTDLP_VERSION
ytdlp_source_ref=$YTDLP_SOURCE_REF
ytdlp_checksum=$YTDLP_CHECKSUM_SHA256
if [ "$ytdlp_version" != latest ] && ! printf '%s\n' "$ytdlp_version" | grep -Eq "$ytdlp_version_pattern"; then
    echo 'YTDLP_VERSION must identify a yt-dlp release, such as 2026.12.22.232701.' >&2
    exit 1
fi
if [ "$ytdlp_version" = latest ] || [ -z "$ytdlp_source_ref" ] || [ -z "$ytdlp_checksum" ]; then
    release_path=latest
    if [ "$ytdlp_version" != latest ]; then
        release_path="tags/$ytdlp_version"
    fi
    release=$(fetch "https://api.github.com/repos/$ytdlp_repository/releases/$release_path")
    ytdlp_version=$(printf '%s\n' "$release" | jq -er '.tag_name')
    if [ -z "$ytdlp_checksum" ]; then
        ytdlp_checksum=$(printf '%s\n' "$release" | jq -er '.assets[] | select(.name == "SHA2-256SUMS") | .digest | sub("^sha256:"; "")')
    fi
    if [ "$YTDLP_CHANNEL" = nightly ] && [ -z "$ytdlp_source_ref" ]; then
        # Nightly release tags live in a separate repository from the source and its notices.
        ytdlp_source_ref=$(printf '%s\n' "$release" | jq -er '.body | capture("(?m)^Generated from: https://github.com/yt-dlp/yt-dlp/commit/(?<sha>[0-9a-f]{40})\\r?$").sha')
    fi
fi
if ! printf '%s\n' "$ytdlp_version" | grep -Eq "$ytdlp_version_pattern" ||
   ! printf '%s\n' "$ytdlp_checksum" | grep -Eq '^[0-9a-f]{64}$'; then
    echo 'Could not verify the yt-dlp release metadata.' >&2
    exit 1
fi
if [ "$YTDLP_CHANNEL" = stable ]; then
    ytdlp_source_ref=$ytdlp_version
elif ! printf '%s\n' "$ytdlp_source_ref" | grep -Eq '^[0-9a-f]{40}$'; then
    echo 'Could not verify the yt-dlp nightly source revision.' >&2
    exit 1
fi
echo "Installing yt-dlp $ytdlp_version ($TARGETARCH)"
ytdlp_release="https://github.com/$ytdlp_repository/releases/download/$ytdlp_version"
fetch --output SHA2-256SUMS "$ytdlp_release/SHA2-256SUMS"
printf '%s  SHA2-256SUMS\n' "$ytdlp_checksum" | sha256sum --strict --check -
fetch --output "$ytdlp_asset" "$ytdlp_release/$ytdlp_asset"
awk -v asset="$ytdlp_asset" '$2 == asset || $2 == "*" asset' SHA2-256SUMS | sha256sum --strict --check -

# The yt-dlp standalone binary includes EJS. Deno supplies its local JavaScript runtime.
deno_version=v2.9.10
fetch --output "$deno_asset" "https://github.com/denoland/deno/releases/download/$deno_version/$deno_asset"
printf '%s  %s\n' "$deno_digest" "$deno_asset" | sha256sum --strict --check -
unzip -q "$deno_asset" deno
install -d /youtube-tools /youtube-notices/yt-dlp /youtube-notices/deno
install -m 0755 "$ytdlp_asset" /youtube-tools/yt-dlp
install -m 0755 deno /youtube-tools/deno
printf '%s\n' "$ytdlp_version" > /youtube-notices/yt-dlp/VERSION
ytdlp_source="https://raw.githubusercontent.com/yt-dlp/yt-dlp/$ytdlp_source_ref"
fetch --output /youtube-notices/yt-dlp/LICENSE "$ytdlp_source/LICENSE"
fetch --output /youtube-notices/yt-dlp/THIRD_PARTY_LICENSES.txt "$ytdlp_source/THIRD_PARTY_LICENSES.txt"
fetch --output /youtube-notices/deno/LICENSE.md "https://raw.githubusercontent.com/denoland/deno/$deno_version/LICENSE.md"
INSTALL_YOUTUBE_TOOLS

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

# Standalone Go runtime with a separate authentication database.
FROM debian:bookworm-slim AS go-native
LABEL org.opencontainers.image.source="https://github.com/jlm-n/qwb"
WORKDIR /app
ENV QWB_DOCKER=1 DENO_DIR=/tmp/qwb-deno
COPY LICENSE ./
COPY --from=go-build /out/qwb /usr/local/bin/qwb
COPY --from=hdr-tools /hdr-tools/ /usr/local/bin/
COPY --from=hdr-tools /hdr-notices/ /usr/local/share/doc/
COPY --from=youtube-tools /youtube-tools/ /usr/local/bin/
COPY --from=youtube-tools /youtube-notices/ /usr/local/share/doc/
COPY --chmod=755 tools/docker-entrypoint.sh /usr/local/bin/qwb-entrypoint
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg fonts-dejavu-core mediainfo util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 /data

# Keep the Deno cache out of the image so it is created by the runtime UID.
RUN --network=none --mount=type=tmpfs,target=/data --mount=type=tmpfs,target=/tmp <<'GO_NATIVE_SMOKE_TEST'
set -eu
chmod 1777 /tmp
if command -v node >/dev/null 2>&1; then
    echo 'The Go runtime unexpectedly includes Node.js.' >&2
    exit 1
fi
mediainfo --Version >/dev/null
ffmpeg -version >/dev/null
ffprobe -version >/dev/null
dovi_tool --version >/dev/null
hdr10plus_tool --version >/dev/null
test "$(qwb-entrypoint yt-dlp --ignore-config --version)" = "$(cat /usr/local/share/doc/yt-dlp/VERSION)"
qwb-entrypoint deno eval --no-config 'console.log(Deno.version.deno)' >/dev/null
ytdlp_debug=$(qwb-entrypoint yt-dlp --ignore-config --no-remote-components --verbose \
    --cache-dir /tmp/qwb-youtube-smoke-cache --rm-cache-dir 2>&1)
if ! printf '%s\n' "$ytdlp_debug" | grep -Eq '^\[debug\] JS runtimes: deno-[0-9.]+$' || \
    ! printf '%s\n' "$ytdlp_debug" | grep -Eq '^\[debug\] Optional libraries: .*yt_dlp_ejs-'; then
    echo 'yt-dlp did not detect the bundled Deno runtime and EJS scripts.' >&2
    exit 1
fi
cat > /data/qwb.conf <<'QWB_CONF'
QWB_PORT=15173
QWB_ORIGIN=http://localhost:15173
QWB_ADMIN_USERNAME=qwb-admin
QWB_LIBRARY_ENABLED=1
QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0
QWB_YOUTUBE_ENABLED=1
QWB_PATREON_ENABLED=1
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
        test -s /data/youtube.sqlite
        test -s /data/patreon.sqlite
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

RUN test ! -e "$DENO_DIR"

EXPOSE 15173
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["qwb", "health"]
ENTRYPOINT ["qwb-entrypoint"]
CMD ["qwb"]

FROM go-native AS go-runtime

FROM go-runtime AS release
