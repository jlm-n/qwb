# Deploy QWB with Docker

The image includes the built QWB web app and its API server. It serves both on TCP port `5173` and connects to your existing qBittorrent WebUI. Configure credentials and media paths when starting the container.

## Build and publish

Push a new version tag on a commit containing the release workflow. For example, `v0.2.1` publishes `ghcr.io/jlm-n/qwb:0.2.1` and updates `latest`. A prerelease tag such as `v0.2.1-rc.1` publishes `ghcr.io/jlm-n/qwb:0.2.1-rc.1` only. Both release types include `linux/amd64` and `linux/arm64`. [GitHub release workflow](../.github/workflows/release.yml) · [Docker multi-platform builds](https://docs.docker.com/build/ci/github-actions/multi-platform/)

```sh
git tag v0.2.1
git push origin v0.2.1
```

The workflow publishes with the repository's built-in `GITHUB_TOKEN`. If the package already exists and the workflow gets a permission error, grant the repository **Write** access under the package's **Manage Actions access** settings. New GHCR packages default to private. Authenticate the deployment host with a token that has `read:packages`, or make the package public for anonymous pulls. [GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) · [GitHub package access settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

### Test a local build

Build from the repository root. Use an unused host port to check the health endpoint.

```sh
docker build -t qwb:local .
docker run -d --rm --name qwb-smoke -p 127.0.0.1:15173:5173 qwb:local
curl -fsS --retry 10 --retry-connrefused http://127.0.0.1:15173/healthz
docker stop qwb-smoke
```

## Docker Compose

Use [the Compose example](../compose.example.yaml) and [the environment sample](../tools/.env.sample). Create `tools/.env` from the sample if you need a new runtime configuration, or point `QWB_ENV_FILE` at a separate file. Set `QBITTORRENT_INSTANCE_URL` to the qBittorrent WebUI address as reached from QWB. Set `QWB_LIBRARY_ENABLED=1` and supply the qBittorrent API token for Library features. The token requires qBittorrent 5.2 or newer.

```sh
test -e tools/.env || cp tools/.env.sample tools/.env
```

In the runtime file, wrap credential values containing a literal dollar sign in single quotes. [Compose environment file syntax](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/#env-file-syntax)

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

For a local build run `QWB_IMAGE=qwb:local docker compose -f compose.example.yaml up -d`. Open `http://127.0.0.1:5173` on the Docker host. If you change the host port, set `QWB_ORIGIN` to the exact browser origin, such as `http://127.0.0.1:15173`.

The example stores the library database at `/data/inventory.sqlite` in the `qwb-data` volume. It mounts the media directories read-only. Use read/write access for a media mount if you want Library file deletion there. For a Torrents-only instance, omit the two media mounts and leave `QWB_LIBRARY_ENABLED=0`.

Set `QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS` and `QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS` in the container environment to schedule movie and TV file scans separately. Both inherit `QWB_LIBRARY_SCAN_INTERVAL_SECONDS` when unset. That variable also controls the torrent inventory refresh and defaults to `300`. Set an interval to `0` to disable automatic refresh for that source.

To reach qBittorrent on the same Docker network, use its service name and internal WebUI port, such as `http://qbittorrent:8080`. Otherwise use its reachable LAN address and published WebUI port. If qBittorrent sees the media under different container paths, set `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH` and `QWB_LIBRARY_MOVIES_QBITTORRENT_PATH` to its paths. QWB still scans its own `/tvshows` and `/movies` mounts. [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)

### Secure browser access

Use the [Authelia and Caddy setup](authelia.md) to protect QWB and its APIs with MFA and support passwordless passkey sign-in. The guide includes a separate Compose stack and Unraid container settings. Grant access only to users allowed to manage torrents and delete library files.

Only the proxy needs a reachable port. A proxy on the Docker host can use the loopback-published QWB port. A containerized proxy can reach QWB on a shared Docker network without a published QWB port. Set `QWB_ORIGIN` to the browser-facing origin, such as `https://qwb.example.net`, and preserve the browser's `Host` header. The origin setting configures request validation. Authentication happens at the proxy, and the qBittorrent API token stays in the QWB server environment.

If you also expose `/mcp`, configure that exact path for the MCP bearer token, keep the same HTTPS transport, and forward its `Authorization` header. Keep browser authentication on the UI and both APIs.

### Connect a remote MCP client

Generate a dedicated token with `openssl rand -hex 32` and set `QWB_MCP_HTTP_TOKEN` in the Compose runtime environment file, `tools/.env` by default. Apply the change with `docker compose -f compose.example.yaml up -d qwb`. QWB serves Streamable HTTP at `/mcp` on the same published port as the UI. Configure your client with the endpoint URL and `Authorization: Bearer <QWB_MCP_HTTP_TOKEN>`. [MCP client configuration](mcp.md#streamable-http)

The default `QWB_HOST_BIND=127.0.0.1` publishes the port only on the Docker host. To connect directly from another machine on your LAN, set `QWB_HOST_BIND` to the Docker host's LAN IP and use `http://<LAN_IP>:<QWB_HOST_PORT>/mcp`. For HTTPS, keep the loopback binding and use a reverse proxy that forwards `/mcp` and the `Authorization` header to QWB. From a proxy container on a shared network, forward to `http://qwb:5173/mcp`. Use the HTTPS URL in your client and set `QWB_ORIGIN` to that URL's origin if the client sends an `Origin` header. The MCP token protects `/mcp` only. Apply your existing proxy authentication to any exposed UI or API routes.

## Unraid

In **Docker → Add Container**, create a container named `qwb` using the following mappings. Use a published tag in the **Repository** field. For a private GHCR image, authenticate Docker on the Unraid host with a token that has `read:packages` before pulling. [Unraid container networking and mappings](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/managing-and-customizing-containers/)

| Setting | Value |
| --- | --- |
| Repository | `ghcr.io/jlm-n/qwb:0.2.1`, with the tag you published |
| Network type | Bridge, or a user-defined network shared with a containerized reverse proxy |
| Container port | `5173/tcp`. On a shared network, point the proxy at `http://qwb:5173`. For a proxy on the Unraid host, publish on loopback with `-p 127.0.0.1:5173:5173` under **Advanced View → Extra Parameters**. |
| Persistent data | `/mnt/user/appdata/qwb` → `/data`, read/write |
| TV shows | Your TV share → `/tvshows`, read-only |
| Movies | Your movies share → `/movies`, read-only |

Add `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN`, `QWB_LIBRARY_ENABLED=1`, and `QWB_ORIGIN` as container variables. Add any metadata or tracker credentials you use from the environment sample. Use the same qBittorrent path settings as in Compose. The image defaults to UID/GID `1000:1000`. Give the configured user write access to the appdata directory and read and traversal access to the media shares. To use the UID and GID that already own your directories, set `--user UID:GID` in **Advanced View → Extra Parameters**. Keep the appdata directory mounted when updating or recreating the container.

To enable remote MCP access, edit the container and add a **Variable** named `QWB_MCP_HTTP_TOKEN` with a dedicated token as its value. For a direct LAN connection, add a **Port** mapping from container port `5173` to an available host TCP port and use `http://<Unraid_IP>:<host_port>/mcp`. If you already publish that port for QWB, reuse it. With an HTTPS reverse proxy, forward `/mcp` and the `Authorization` header and use `https://<QWB_hostname>/mcp`. Apply the template changes and use the same Bearer header in your MCP client. [MCP client configuration](mcp.md#streamable-http)
