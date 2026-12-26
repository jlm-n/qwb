# Deploy QWB with Docker

The stable `1.2.x` image includes the QWB web app and its API server on TCP port `5173`. It uses Better Auth for browser sessions and connects to qBittorrent with a server-side API token. Configure credentials and media paths before starting the container. For `1.3.0-rc.2`, use the [Go deployment instructions](#go-backend-preview).

## Go backend preview

Use `ghcr.io/jlm-n/qwb:1.3.0-rc.2` for the Go image. This preview leaves `latest` on the stable Node release, which continues to use the standard Unraid template.

The Go image serves the web app, API and MCP on port `15173` by default. On Unraid, set `QWB_PORT=5173` if you want to keep the current container port mapping. Keep your qBittorrent token, `/data` and media mounts, and the `PUID` and `PGID` in the container environment. Stop the old QWB instance before sharing its `/data` volume, and back up that volume first. The inventory and monitoring use their existing paths. Go creates its own account database at `/data/auth-go.sqlite` by default.

To check the connection from the container, run `docker exec QWB qwb snapshot`. It prints the torrent count or a connection error. QWB Go waits up to 25 seconds by default. Change `QWB_QBITTORRENT_REQUEST_TIMEOUT_SECONDS` to override the limit.

Set `QWB_ORIGIN` to the exact browser origin, such as `https://qwb.example.net`, and set `QWB_BIND_HOST=0.0.0.0` for network ingress inside Docker. Forward requests from an HTTPS reverse proxy that preserves the public Host header. Keep the backend port on a private Docker network or publish it to host loopback for a proxy running on the NAS. Configure `QWB_GO_TRUSTED_PROXIES` with the proxy's actual address or CIDR when QWB needs the forwarded client address. [HTTPS forwarding example](#secure-browser-access)

Set `QWB_ADMIN_USERNAME` and use the Unraid host terminal to create the first passkey invitation. Replace `QWB` with the actual container name. `qwb-entrypoint` runs the command with the service's configured UID and GID.

```sh
docker exec QWB qwb-entrypoint qwb bootstrap
```

Open the printed link privately at the configured origin. Users from Better Auth need to enroll passkeys again. Once the Go administrator is enrolled, use **Account → Invite a user** for users who still need a Go account.

For an existing Go account, the following command issues a new, single-use enrollment link that expires after 15 minutes. A new link supersedes the previous unconsumed link for that user.

```sh
docker exec QWB qwb-entrypoint qwb recover YOUR_USERNAME
```

Open the recovery link while signed out or in a private window. Registering the new passkey keeps the account and its existing passkeys and revokes its previous sessions. Treat the link as a temporary credential.

## Build and publish

Push a new version tag on a commit containing the release workflow. For example, `v1.1.0` publishes `ghcr.io/jlm-n/qwb:1.1.0` and updates `latest`. A prerelease tag such as `v1.2.0-rc.1` publishes `ghcr.io/jlm-n/qwb:1.2.0-rc.1` only. Both release types include `linux/amd64` and `linux/arm64`. [GitHub release workflow](../.github/workflows/release.yml) · [Docker multi-platform builds](https://docs.docker.com/build/ci/github-actions/multi-platform/)

```sh
git tag v1.1.0
git push origin v1.1.0
```

The workflow publishes with the repository's built-in `GITHUB_TOKEN`. If the package already exists and the workflow gets a permission error, grant the repository **Write** access under the package's **Manage Actions access** settings. New GHCR packages default to private. Authenticate the deployment host with a token that has `read:packages`, or make the package public for anonymous pulls. [GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) · [GitHub package access settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

### Test a local build

Build from the repository root after setting up `tools/.env` as described below. Use an unused host port to check the health endpoint.

```sh
docker build --target runtime -t qwb:local .
docker run -d --rm --name qwb-smoke --env-file tools/.env \
  -e QWB_ORIGIN=http://localhost:15173 -e QWB_LIBRARY_ENABLED=0 \
  -p 127.0.0.1:15173:5173 qwb:local
curl -fsS --retry 10 --retry-connrefused http://127.0.0.1:15173/healthz
docker stop qwb-smoke
```

## Configure authentication

Create `tools/.env` from the [environment sample](../tools/.env.sample). Protect the file and keep its secrets in your backup.

```sh
test -e tools/.env || cp tools/.env.sample tools/.env
```

Set these variables in the runtime environment or in `qwb.conf`. With the default database paths, Docker reads `/data/qwb.conf` at startup. Set `QWB_CONFIG_PATH` in the container environment to select a different file. Environment variables take precedence over file values. Keep `PUID` and `PGID` in the container environment and give that process read access to the file. [Configuration file reference](site/guides/configuration.md#configuration-file)

| Variable | Value |
| --- | --- |
| `QBITTORRENT_INSTANCE_URL` | qBittorrent WebUI address as reached from QWB |
| `QBITTORRENT_API_TOKEN` | qBittorrent API token from its WebUI settings (qBittorrent 5.2 or newer) |
| `BETTER_AUTH_SECRET` | Persistent secret generated with `openssl rand -hex 32` |
| `QWB_ADMIN_USERNAME` | Initial QWB administrator username, such as `admin` |
| `QWB_ADMIN_PASSWORD` | Unique password of 12–128 characters for bootstrapping the administrator account |
| `QWB_AUTH_DATABASE` | Path to the authentication database. The image defaults to `/data/auth.sqlite`. |
| `QWB_ORIGIN` | Exact browser origin, such as `https://qwb.example.net`, `http://localhost:5173`, or `http://unraid:5173`. |
| `PUID` and `PGID` | Numeric IDs for the QWB server process inside the container. Both default to `1000`. |

In a Compose runtime file, wrap values containing literal dollar signs in single quotes. [Compose environment file syntax](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/#env-file-syntax)

After the administrator is created, the two administrator variables can be omitted from the runtime configuration. Password sign-in uses the credential stored in the authentication database.

### Passkeys and invitations

1. Open QWB at `QWB_ORIGIN`, expand **Administrator sign-in**, and sign in with the initial QWB administrator. Open **Account** from the QWB menu and select **Add a passkey**. Future logins can use the passkey with a PIN, biometrics, or a supported security key.
2. From the administrator's account page, use **Invite a user** to enter a username and create a link. Share it privately. The invitee opens the link and registers their first passkey. An invitation expires after 24 hours and can enroll one account.
3. Keep the authentication database and `BETTER_AUTH_SECRET` when replacing the container. Passkeys are tied to the configured site. Use a stable HTTPS hostname for remote access. [Better Auth passkey enrollment](https://better-auth.com/docs/plugins/passkey)

## Docker Compose

Use the [Compose example](../compose.example.yaml). It loads runtime settings from `tools/.env` by default. To use a different file, set `QWB_ENV_FILE`. Set `QWB_LIBRARY_ENABLED=1` in the runtime file to enable the library.

Set the following Compose options in the shell or in a project-root `.env` file. Compose reads that file for interpolation and passes the separate runtime file to QWB.

| Compose option | Default or example |
| --- | --- |
| `QWB_IMAGE` | `ghcr.io/jlm-n/qwb:latest`. Pin a published release tag or use `qwb:local` for the local build. |
| `QWB_ENV_FILE` | `./tools/.env` |
| `QWB_HOST_BIND` | `127.0.0.1` |
| `QWB_HOST_PORT` | `5173` |
| `QWB_TVSHOWS_HOST_PATH` | `/tvshows`. Set this to an existing host directory. |
| `QWB_MOVIES_HOST_PATH` | `/movies`. Set this to an existing host directory. |

```sh
docker compose -f compose.example.yaml pull
docker compose -f compose.example.yaml up -d
docker compose -f compose.example.yaml ps
```

For a local build run `QWB_IMAGE=qwb:local docker compose -f compose.example.yaml up -d`. Open `http://localhost:5173` on the Docker host. If you change the host port, set `QWB_ORIGIN` to the exact browser origin, such as `http://localhost:15173`.

The example stores `/data/auth.sqlite`, `/data/inventory.sqlite`, and `/data/monitoring.sqlite` in the `qwb-data` volume. Reuse this volume when updating to preserve accounts, passkeys, the library inventory, and monitoring history. If you mount `/data` from the host, give the selected `PUID` and `PGID` access to it. The entrypoint prepares `/data` and the configured SQLite database files directly under it. Manage ownership of any custom database directories on the host. Media mounts are read-only by default. Use read/write access for a media mount if you want Library file deletion there. To run without the library, omit the two media mounts and set `QWB_LIBRARY_ENABLED=0`.

Set `QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS` and `QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS` in the container environment to schedule movie and TV file scans separately. Both inherit `QWB_LIBRARY_SCAN_INTERVAL_SECONDS` when unset. That variable also controls the torrent inventory refresh and defaults to `300`. Set an interval to `0` to disable automatic refresh for that source.

Set `QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS` and `QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS` in the Compose environment file or as Unraid container variables to schedule series and movie metadata refreshes independently. TMDB also refreshes the watchlist. Use `0` for manual refresh only. When unset, QWB checks for due metadata every `QWB_LIBRARY_SCAN_INTERVAL_SECONDS` and refreshes cached metadata after six hours.

To reach qBittorrent on the same Docker network, use its service name and internal WebUI port, such as `http://qbittorrent:8080`. Otherwise use its reachable LAN address and published WebUI port. If qBittorrent sees the media under different container paths, set `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH` and `QWB_LIBRARY_MOVIES_QBITTORRENT_PATH` to its paths. QWB still scans its own `/tvshows` and `/movies` mounts. [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)

### Direct HTTP access on a LAN

Publish container port `5173/tcp` on your chosen LAN port. In Compose, set `QWB_HOST_BIND` to the Docker host's LAN IP and set `QWB_HOST_PORT` if you want to use a different port. In Unraid, use **Bridge** and add a TCP port mapping from your host port to `5173` in the container. Set `QWB_ORIGIN` to the exact address you open in the browser, for example `http://unraid:5173` or `http://192.168.1.20:5173`.

Sign in with the QWB administrator username and password. HTTP transmits credentials and session cookies without encryption. Use HTTPS for access over the internet and for passkeys and invitation enrollment from other devices. [Web Authentication standard](https://www.w3.org/TR/webauthn-3/#sctn-api)

### Secure browser access

Use an HTTPS reverse proxy that preserves the browser-facing Host header, cookies, and `Authorization` header. Set `QWB_ORIGIN` to the HTTPS origin used by the browser. QWB verifies Better Auth sessions before serving browser requests to `/api/v2` and `/api/library/v1`. Grant access only to users allowed to manage torrents and delete library files.

Only the proxy needs a reachable port. A proxy on the Docker host can use the loopback-published QWB port. A containerized proxy can reach QWB on a shared Docker network without a published QWB port. For example, Caddy on the Docker host can forward everything from `qwb.example.net` to the local QWB server as follows. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
qwb.example.net {
    reverse_proxy 127.0.0.1:5173
}
```

When upgrading an installation that applied authentication at the reverse proxy, replace the previous authentication handlers with direct forwarding to QWB. Keep the QWB hostname and data mount. QWB initializes its own administrator and account database on the first startup. The existing MCP token still authorizes `/mcp`.

### Connect a remote MCP client

Generate a dedicated token with `openssl rand -hex 32` and set `QWB_MCP_HTTP_TOKEN` in the Compose runtime environment file, `tools/.env` by default. Apply the change with `docker compose -f compose.example.yaml up -d qwb`. QWB serves Streamable HTTP at `/mcp` on the same published port as the UI. Configure your client with the endpoint URL and `Authorization: Bearer <QWB_MCP_HTTP_TOKEN>`. [MCP client configuration](mcp.md#streamable-http)

Use the same HTTPS proxy for remote MCP access. Forward `/mcp` and the `Authorization` header to QWB, then enter `https://<QWB_HOSTNAME>/mcp` in your client. QWB validates the MCP token independently of the browser session.

## Unraid

Copy the [QWB template](../tools/unraid.xml) to `/boot/config/plugins/dockerMan/templates-user/my-qwb-starter.xml` on your Unraid host. In **Docker → Add Container → Template → User Templates**, select **QWB**. Fill in the connection and authentication fields, then select **Apply**. Use **Advanced View** for optional providers, refresh intervals, and MCP. For an existing QWB container, edit it and keep its appdata mapping and secrets. [Unraid template storage](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/community-applications/) · [Selecting a local template](https://forums.unraid.net/topic/197984-custom-apps-repository/)

The template defaults to `ghcr.io/jlm-n/qwb:latest`. Pin a published version in **Repository** if desired. For a private GHCR image, authenticate Docker on the Unraid host with a token that has `read:packages` before pulling. [Unraid container networking and mappings](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/managing-and-customizing-containers/)

| Setting | Value |
| --- | --- |
| Repository | `ghcr.io/jlm-n/qwb:<tag>`, using a release with Better Auth |
| Network type | Bridge, or a user-defined network shared with a containerized reverse proxy |
| Container port | `5173/tcp`. On a shared network, point the proxy at `http://qwb:5173`. For a proxy on the Unraid host, publish on loopback with `-p 127.0.0.1:5173:5173` under **Advanced View → Extra Parameters**. |
| Persistent data | `/mnt/user/appdata/qwb` → `/data`, read/write |
| TV shows | Your TV share → `/tvshows`, read-only |
| Movies | Your movies share → `/movies`, read-only |

Set the [authentication variables](#configure-authentication), including `QWB_ORIGIN` with the exact URL you open in the browser. The Unraid **WebUI** shortcut defaults to the host's HTTP address. Open the configured origin directly or update the shortcut for a DNS/HTTPS deployment. For library use, select the media shares and set `QWB_LIBRARY_ENABLED=1`. Enter optional metadata and tracker credentials as needed. Set `PUID` and `PGID` to values appropriate for your shares and appdata. The template proposes `99` and `100`. Replace a previous `--user` override in **Advanced View → Extra Parameters** with these variables. Give that identity read and traversal access to the media shares. [LAN port mapping](#direct-http-access-on-a-lan) · [HTTPS forwarding](#secure-browser-access)

For remote MCP access, add `QWB_MCP_HTTP_TOKEN` as a container variable and use `https://<QWB_HOSTNAME>/mcp` with the same Bearer header. Keep your previous token to preserve existing client credentials. [MCP client configuration](mcp.md#streamable-http)
