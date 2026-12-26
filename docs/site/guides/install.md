<script setup>
import unraidTemplate from '../../../tools/unraid.xml?url'
</script>

# Install QWB

QWB connects to qBittorrent **5.2 or later** using an API token created in the qBittorrent WebUI settings. Sign in to QWB with a Better Auth account. To enable the library, give the QWB server read access to your movie and TV show folders.

| Setting | Value |
| --- | --- |
| Docker image | `ghcr.io/jlm-n/qwb:1.2.10` is an example. Replace `1.2.10` with the release you want. |
| Architectures | `linux/amd64` and `linux/arm64` |
| Container port | `5173/tcp` |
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

In `tools/.env`, set `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN`, `BETTER_AUTH_SECRET`, `QWB_ADMIN_USERNAME`, and `QWB_ADMIN_PASSWORD`. Generate the secret with `openssl rand -hex 32`. Use a qBittorrent address reachable **from the QWB container**, such as `http://qbittorrent:8080` on a shared Docker network. Inside the container, `localhost` refers to QWB itself.

The example Compose file reads `tools/.env` for QWB’s runtime configuration. Compose uses a separate `.env` at the project root for the image, host port, and host paths. [Example Compose file](https://github.com/jlm-n/qwb/blob/main/compose.example.yaml)

```dotenv
QWB_IMAGE=ghcr.io/jlm-n/qwb:1.2.10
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
curl -fsS --retry 10 --retry-connrefused http://localhost:5173/healthz
```

With the default ports and origin, open `http://localhost:5173` from the Docker host. If you change the published port and open that port in your browser, update `QWB_ORIGIN` too. `/healthz` confirms that the HTTP server responds. Sign in to QWB and load **Torrents** to verify authentication and access to qBittorrent.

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
| Repository | Defaults to `ghcr.io/jlm-n/qwb:latest`. To pin a release, enter a version such as `ghcr.io/jlm-n/qwb:1.2.10`. |
| Network Type | `Bridge` for a published port, or a custom Docker network shared with the reverse proxy |
| WebUI port | Keep the container port at `5173/tcp`. Choose an available host port, `5173` by default. |
| Appdata | Defaults to `/mnt/user/appdata/qwb`, mounted at `/data` with read/write access. Reuse your existing path if QWB is already installed. |
| `QWB_ORIGIN` | The address you open in the browser, such as `http://unraid:5173` or `https://qwb.example.net`. The scheme, hostname, and port must match. |
| `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN` | The qBittorrent WebUI URL reachable from QWB and the qBittorrent API token. On a shared Docker network, the URL might be `http://qbittorrent:8080`. |
| `BETTER_AUTH_SECRET` | For a new deployment, generate a secret with `openssl rand -hex 32`. With an existing database, reuse the current secret. |
| `QWB_ADMIN_USERNAME`, `QWB_ADMIN_PASSWORD` | Create the administrator on the first startup with a fresh database. The template suggests `qwb-admin`, and the password must be 12 to 128 characters long. |
| `QWB_LIBRARY_ENABLED`, Movies, TV shows | Select the shares to index, read-only by default, then set the variable to `1`. At `0`, QWB serves the Torrents view with the library disabled. |
| `PUID`, `PGID` | The template suggests `99` and `100`. Adjust them to match your data ownership and share permissions. |

Check that the process can traverse and read the mounted directories. Set its identity with `PUID` and `PGID` and remove any previous `--user` override. Make a media mount writable if you want to let QWB delete files there. [Manage Unraid containers](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/managing-and-customizing-containers/)

If qBittorrent sees your media at different paths, configure `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH` and `QWB_LIBRARY_MOVIES_QBITTORRENT_PATH`. Set credentials for the TMDB, TVDB, tracker, and MCP integrations you use. The template defaults to five minutes for torrent state, one hour for each file scan, and one day for metadata. Set an interval to `0` to refresh that source on demand. [Path mappings and variables](./configuration.md)

Unraid’s **WebUI** shortcut opens the host’s HTTP address by default. If you use another hostname or an HTTPS proxy, open `QWB_ORIGIN` directly or update **WebUI** in **Advanced View**. For an existing deployment, go to **Docker → QWB → Edit** and keep your appdata mount, passkey origin, and authentication and MCP secrets. [Maintenance and backups](./operations.md)

Starting with v1.2.7, you can put QWB settings in `qwb.conf` in the same Appdata folder as the SQLite databases. Keep `PUID` and `PGID` in the template. To enable the Library from the file, set `QWB_LIBRARY_ENABLED=1` in `qwb.conf` and remove any `QWB_LIBRARY_ENABLED=0` variable left by the template. Keep the existing `QWB_LIBRARY_DATABASE` path and media mappings to reuse the saved inventory. [Configuration file reference](./configuration.md#configuration-file) · [Library and paths](./configuration.md#library-and-paths)

## Network access and first sign-in

For direct LAN access, publish the port on the LAN interface. With Compose, set `QWB_HOST_BIND` to the host’s LAN IP. Set `QWB_ORIGIN` to the exact address, such as `http://unraid:5173`. For HTTP access on the LAN, sign in with the administrator password. For passkeys on other devices, use HTTPS with a stable DNS hostname. [WebAuthn and secure contexts](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API)

For HTTPS access, terminate TLS at your reverse proxy. Set `QWB_ORIGIN` to the public address, such as `https://qwb.example.net`. The proxy must preserve the public `Host` header, cookies, and `Authorization` for MCP. A proxy on the Docker host can reach the port published on `127.0.0.1`. A proxy container on the same Docker network can reach `http://qwb:5173` without publishing a QWB port on the host.

```text
qwb.example.net {
    reverse_proxy 127.0.0.1:5173
}
```

Open the configured origin, expand **Administrator sign-in**, and sign in with the account created during the first startup. On HTTPS or `http://localhost`, choose **Account → Add a passkey**. The administrator can invite another person from the same page. Each invitation is single-use and expires after 24 hours. The recipient opens it, signs out if a session is already active, and registers their own passkey. When enabled, the MCP token authenticates MCP clients independently of the browser session. [Authentication settings](./configuration.md) · [Connect an MCP client](./mcp.md)

## Local development

Use the Node.js version specified in `.node-version` and the pnpm version in `package.json`. Configure `tools/.env` as described above. For library development, use test mounts and separate databases from your production deployment.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://localhost:5173`. The development proxy starts Vite on the next port, `5174` by default. If either port is in use, change `QWB_PORT` and open the corresponding origin. To test the production build, stop the development session and run these commands.

```bash
pnpm build
pnpm serve
```

Install `mediainfo` on your local `PATH` to test stream analysis. Dynamic metadata plots also use `ffmpeg` and `dovi_tool` for Dolby Vision or `hdr10plus_tool` for HDR10+. The published image includes these tools. [Library features](./library.md) · [Updates and backups](./operations.md)
