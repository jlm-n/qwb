<script setup>
import unraidTemplate from '../../../tools/unraid.xml?url'
</script>

# Install QWB

QWB connects to qBittorrent **5.2 or later** using an API token created in the qBittorrent WebUI settings. The Go server uses passkeys. Register the first administrator through an invitation, and give QWB read access to your movie and TV show folders to enable the library.

| Setting | Value |
| --- | --- |
| Docker image | `ghcr.io/jlm-n/qwb:1.3.10` |
| Architectures | `linux/amd64` and `linux/arm64` |
| Container port | `15173/tcp` in the image. The Compose example and Unraid template set `QWB_PORT=5173` for existing deployments. |
| Persistent data | `/data`, writable by QWB for its authentication, monitoring, and library databases |
| Media mounts | `/tvshows` and `/movies`, read-only for inventory scans and MediaInfo analysis |

Check the package page for available versions. Pin a release tag for a reproducible deployment. If the package is private, sign in to `ghcr.io` from Docker with a package read token before pulling the image. [QWB on GHCR](https://github.com/jlm-n/qwb/pkgs/container/qwb) · [Authenticate to GHCR](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

## Docker Compose

Clone the repository and prepare QWB’s environment file. These commands preserve an existing configuration file.

```bash
git clone https://github.com/jlm-n/qwb.git
cd qwb
umask 077
test -e tools/.env || cp tools/.env.sample tools/.env
chmod 600 tools/.env
```

In `tools/.env`, set `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN`, `QWB_ADMIN_USERNAME`, and `QWB_ORIGIN`. Use the HTTPS URL your browser will open, such as `https://qwb.example.net`, for `QWB_ORIGIN`. Use a qBittorrent address reachable **from the QWB container**, such as `http://qbittorrent:8080` on a shared Docker network. Inside the container, `localhost` refers to QWB itself.

The example Compose file reads `tools/.env` for QWB’s runtime configuration. Compose uses a separate `.env` at the project root for the image, host port, and host paths. [Example Compose file](https://github.com/jlm-n/qwb/blob/main/compose.example.yaml)

```dotenv
QWB_IMAGE=ghcr.io/jlm-n/qwb:1.3.10
QWB_HOST_BIND=127.0.0.1
QWB_HOST_PORT=5173
QWB_TVSHOWS_HOST_PATH=/srv/media/tvshows
QWB_MOVIES_HOST_PATH=/srv/media/movies
```

Replace the example paths with existing folders. To enable the library, set `QWB_LIBRARY_ENABLED=1` in `tools/.env`. For a Torrents-only setup, leave `QWB_LIBRARY_ENABLED=0` and remove both media mounts from your Compose file. Keep the `/data` mount for either setup. [Configure paths and tokens](./configuration.md)

```bash
docker compose -f compose.example.yaml pull
docker compose -f compose.example.yaml up -d
docker compose -f compose.example.yaml ps
docker compose -f compose.example.yaml exec qwb qwb health
```

Connect the HTTPS reverse proxy to your chosen host port. Use the [first sign-in steps](#network-access-and-first-sign-in), then load **Torrents** to verify access to qBittorrent. The health check verifies the QWB listener.

## Unraid

### Import the XML template

1. <a :href="unraidTemplate" download="my-qwb-starter.xml">Download the QWB template</a> or use `tools/unraid.xml` from your checkout.
2. Copy the file to `/boot/config/plugins/dockerMan/templates-user/my-qwb-starter.xml` on the Unraid server. If that directory already contains a template used by your QWB installation, keep it and use the separate `my-qwb-starter.xml` filename for this starter template.
3. In Unraid, open **Docker → Add Container**, then choose **QWB** from **Template → User Templates**. [Unraid template locations](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/community-applications/) · [Choosing a local template](https://forums.unraid.net/topic/197984-custom-apps-repository/)
4. Fill in the fields below. Open **Advanced View** for providers, MCP, refresh intervals, and user IDs. Click **Apply**, then open the exact address you entered in `QWB_ORIGIN`.

### Fill in the template fields

| Unraid field | Value or example |
| --- | --- |
| Name | `QWB`, or the name used in your network configuration |
| Repository | `ghcr.io/jlm-n/qwb:1.3.10` |
| Network Type | `Bridge` for a published port, or a custom Docker network shared with the reverse proxy |
| Proxy backend port | Defaults to `5173/tcp` inside the container and on the host. You can change the host port. Change `QWB_PORT` and the container port together to use `15173`. |
| Appdata | Defaults to `/mnt/user/appdata/qwb`, mounted at `/data` with read/write access. Reuse your existing path if QWB is already installed. |
| `QWB_ORIGIN` | Your exact browser HTTPS origin, such as `https://qwb.example.net`. Set it before starting the container. |
| `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN` | The qBittorrent WebUI URL reachable from QWB and the qBittorrent API token. On a shared Docker network, the URL might be `http://qbittorrent:8080`. |
| `QWB_ADMIN_USERNAME` | Username to use when issuing the first administrator invitation. The template suggests `qwb-admin`. |
| `QWB_GO_AUTH_DATABASE` | Go passkey database, `/data/auth-go.sqlite` by default. Reuse an existing Go database on the same origin. |
| `QWB_LIBRARY_ENABLED`, Movies, TV shows | Select the shares to index, read-only by default, then set the variable to `1`. At `0`, QWB serves the Torrents view with the library disabled. |
| `PUID`, `PGID` | The template suggests `99` and `100`. Adjust them to match your data ownership and share permissions. |

Check that the process can traverse and read the mounted directories. Set its identity with `PUID` and `PGID` and remove any previous `--user` override. Make a media mount writable if you want to let QWB delete files there. [Manage Unraid containers](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/managing-and-customizing-containers/)

If qBittorrent sees your media at different paths, configure `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH` and `QWB_LIBRARY_MOVIES_QBITTORRENT_PATH`. Set credentials for the TMDB, TVDB, tracker, and MCP integrations you use. The template defaults to five minutes for torrent state, one hour for each file scan, and one day for metadata. Set an interval to `0` to refresh that source on demand. [Path mappings and variables](./configuration.md)

Open the configured HTTPS address directly. For an existing deployment, go to **Docker → QWB → Edit** and keep your appdata and media mounts, passkey origin, qBittorrent credentials, and MCP token. When upgrading from 1.2.x, back up appdata after finishing any old torrent additions and stopping QWB. Keep its `auth.sqlite` for rollback. Go uses `auth-go.sqlite`, and users register new passkeys via invitations. An existing Go installation can keep its Go authentication database. [Maintenance and backups](./operations.md)

Put shared server settings in `qwb.conf` in the same Appdata folder as the SQLite databases. Keep `PUID` and `PGID` in the template. Remove duplicate variables when moving `QWB_ORIGIN`, `QWB_LIBRARY_ENABLED` or the refresh intervals into the file. An empty environment value also overrides the file. Keep the existing `QWB_LIBRARY_DATABASE` path and media mappings to reuse the saved inventory. To review it before scanning, set the five automatic refresh intervals to `0` before the first Go startup. [Configuration file reference](./configuration.md#configuration-file) · [Refresh intervals](./configuration.md#refresh-intervals)

## Network access and first sign-in

For Unraid, Docker and LAN clients, terminate TLS at a reverse proxy with a stable DNS hostname. Set `QWB_ORIGIN` to that HTTPS address, such as `https://qwb.example.net`. The proxy must preserve the browser-facing `Host` header, cookies, and `Authorization` for MCP. A proxy on the Docker host can reach the port published on `127.0.0.1`. A proxy container on the same private Docker network can reach `http://qwb:5173` using the port in the example, without publishing a QWB port on the host.

```text
qwb.example.net {
    reverse_proxy 127.0.0.1:5173
}
```

Run the bootstrap command after starting a container with a fresh Go authentication database. Replace `QWB` with the actual container name. For Compose, use `docker compose -f compose.example.yaml exec qwb qwb-entrypoint qwb bootstrap`.

```bash
docker exec QWB qwb-entrypoint qwb bootstrap
```

Open the printed link privately and register the administrator passkey at your configured origin. Use **Account → Invite a user** for additional accounts. Invitations are single-use and expire after 24 hours. To recover an existing Go account, run `docker exec QWB qwb-entrypoint qwb recover YOUR_USERNAME`. Open the link while signed out or in a private window, within 15 minutes. When enabled, the MCP token authenticates MCP clients independently of the browser session. [Authentication settings](./configuration.md) · [Connect an MCP client](./mcp.md)

## Install on iPhone or iPad

Open QWB’s HTTPS address in Safari. From the Share menu, choose **Add to Home Screen**, turn on **Open as Web App** if offered, and tap **Add**. Launch QWB from its Library Index icon to use it without Safari’s address and tab bars. [Apple’s Home Screen guide](https://support.apple.com/guide/iphone/turn-a-website-into-an-app-in-safari-iphea86e5236/ios)

## Local development

Use the Go version from `go.mod` and the Node.js and pnpm versions pinned for the frontend. Put local Go settings in `.qwb-library/qwb.conf`, or select a test configuration with `QWB_CONFIG_PATH`. Include `QWB_ADMIN_USERNAME` before creating the first invitation. Use test mounts and databases for library development.

```bash
pnpm install --frozen-lockfile
pnpm build
go run ./cmd/qwb
```

The Go server serves the frontend on `http://localhost:15173` by default. If you change `QWB_PORT`, use the corresponding browser origin. Open a second terminal and use the same test configuration to create the first passkey invitation.

```bash
go run ./cmd/qwb bootstrap
```

Install `mediainfo` on your local `PATH` to test stream analysis. Dynamic metadata plots also use `ffmpeg` and `dovi_tool` for Dolby Vision or `hdr10plus_tool` for HDR10+. The published image includes these tools. [Library features](./library.md) · [Updates and backups](./operations.md)
