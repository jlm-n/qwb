# Deploy QWB with Docker

QWB 1.3.12 runs the Go API and its embedded web app in a single server process. The image is available for `linux/amd64` and `linux/arm64`. It connects to qBittorrent 5.2 or later using a server-side API token. Pin `ghcr.io/jlm-n/qwb:1.3.12` to deploy this version.

<a id="go-backend-preview"></a>

## Upgrade from 1.2.x

1. Finish any torrent additions still in progress on the old server. Stop it and back up the entire `/data` volume, including `qwb.conf`, the SQLite databases and any SQLite sidecar files. [Back up data](site/guides/operations.md#back-up-data)
2. Reuse the `/data` and media mounts, qBittorrent credentials, account origin, process UID/GID and MCP token. The Go server uses the saved inventory and Monitoring databases. Owners of existing Go accounts can reuse their Go authentication database and origin.
3. Set the image to `ghcr.io/jlm-n/qwb:1.3.12`. The image listens on port `15173` by default. To preserve an existing `5173` container port and proxy configuration, set `QWB_PORT=5173`. Configure the [HTTPS proxy](#secure-browser-access) before starting QWB.
4. Installations coming from Better Auth use a separate `/data/auth-go.sqlite`. Keep `auth.sqlite` in the backup for rollback. Set the [Go authentication variables](#configure-authentication), issue a first administrator invitation, then invite the previous users to register passkeys in Go.

To verify the saved inventory before scanning media, set all five [automatic refresh intervals](site/guides/configuration.md#refresh-intervals) to `0` during the upgrade. Check the existing library data and qBittorrent status before restoring your usual schedules. If you also use YouTube, keep its sources paused during the check to suspend scheduled downloads.

## Configure authentication

Set runtime variables in the container environment or in `qwb.conf`. With the default database paths, Docker reads `/data/qwb.conf` at startup. Select a different file by setting `QWB_CONFIG_PATH` in the container environment. Environment variables take precedence, including empty values. Remove duplicate Docker or Unraid variables when moving `QWB_ORIGIN`, `QWB_LIBRARY_ENABLED` or refresh intervals into the file. Keep `PUID` and `PGID` in the container environment and give that process read access to `qwb.conf`. [Configuration file reference](site/guides/configuration.md#configuration-file)

| Variable | Value |
| --- | --- |
| `QBITTORRENT_INSTANCE_URL` | qBittorrent WebUI address as reached from QWB |
| `QBITTORRENT_API_TOKEN` | qBittorrent API token from its WebUI settings (qBittorrent 5.2 or later) |
| `QWB_ORIGIN` | Exact browser HTTPS origin, such as `https://qwb.example.net` |
| `QWB_BIND_HOST` | Set to `0.0.0.0` to accept connections from the proxy over the container network |
| `QWB_PORT` | Container listener port, `15173` by default. The Unraid and Compose examples use `5173` for existing deployments. |
| `QWB_ADMIN_USERNAME` | Username to use when issuing the initial administrator invitation |
| `QWB_GO_AUTH_DATABASE` | Go passkey database, `/data/auth-go.sqlite` by default |
| `PUID` and `PGID` | Numeric IDs for the QWB process. Both default to `1000`. The Unraid template sets `99` and `100`. |

### Passkeys and invitations

Start the container and issue an invitation from the Docker host. Replace `QWB` with the actual container name. The entrypoint runs the command with the service’s UID and GID.

```sh
docker exec QWB qwb-entrypoint qwb bootstrap
```

Open the printed link privately at `QWB_ORIGIN` and register the first administrator passkey. From **Account → Invite a user**, create a single-use invitation for each additional account. Invitations expire after 24 hours. Invited members can read the library and torrent data. Write operations require an administrator.

For an existing Go account, use `recover` to issue a new single-use enrollment link that expires after 15 minutes.

```sh
docker exec QWB qwb-entrypoint qwb recover YOUR_USERNAME
```

Open the recovery link while signed out or in a private window. Registering the new passkey keeps the account and its existing passkeys and revokes its previous sessions. Keep recovery and invitation links private.

## Docker Compose

Use the [Compose example](../compose.example.yaml). It loads runtime settings from `tools/.env` by default. Set `QWB_ORIGIN` in that file to the browser’s HTTPS origin. Set `QWB_LIBRARY_ENABLED=1` to enable the library. Adjust the image, host port, and media paths using Compose options in the shell or a separate project-root `.env` file.

| Compose option | Default or example |
| --- | --- |
| `QWB_IMAGE` | `ghcr.io/jlm-n/qwb:1.3.12` pins the Go release |
| `QWB_ENV_FILE` | `./tools/.env` |
| `QWB_HOST_BIND` | `127.0.0.1` |
| `QWB_HOST_PORT` | `5173` |
| `QWB_TVSHOWS_HOST_PATH` | `/tvshows`. Set this to an existing host directory. |
| `QWB_MOVIES_HOST_PATH` | `/movies`. Set this to an existing host directory. |

```sh
docker compose -f compose.example.yaml pull
docker compose -f compose.example.yaml up -d
docker compose -f compose.example.yaml exec qwb qwb health
docker compose -f compose.example.yaml exec qwb qwb-entrypoint qwb bootstrap
```

Run `bootstrap` for a fresh Go account database. To reach qBittorrent on the same Docker network, use its service name and internal port, such as `http://qbittorrent:8080`. Use its reachable LAN address and published WebUI port if it is on another network. [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)

The `qwb-data` volume holds `/data/auth-go.sqlite`, `/data/inventory.sqlite` and `/data/monitoring.sqlite`. Reuse it for upgrades. If `/data` is a host mount, give `PUID` and `PGID` access to it. The entrypoint prepares `/data` and configured SQLite files directly under it. Manage ownership of any custom database directories on the host. Movie and TV mounts are read-only by default. Make a mount writable to allow QWB file deletion, or omit both mounts and set `QWB_LIBRARY_ENABLED=0` for Torrents-only use.

If qBittorrent sees the media under different container paths, set `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH` and `QWB_LIBRARY_MOVIES_QBITTORRENT_PATH` to its paths. QWB still scans its own `/tvshows` and `/movies` mounts. [Path mappings and refresh intervals](site/guides/configuration.md#library-and-paths)

## Secure browser access

Use an HTTPS reverse proxy that preserves QWB’s browser-facing `Host` header, cookies and the MCP `Authorization` header. Set `QWB_ORIGIN` to the exact HTTPS scheme, hostname and port. The QWB listener serves HTTP to the proxy on a private container network or a host loopback port. A non-loopback QWB listener requires an HTTPS origin.

Caddy running on the Docker host can reach the default Compose port on loopback. A containerized proxy on a shared private Docker network can use the container name and configured port. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
qwb.example.net {
    reverse_proxy 127.0.0.1:5173
}
```

Set `QWB_GO_TRUSTED_PROXIES` to the proxy addresses or CIDRs when forwarding the client address. `http://localhost` is supported for a loopback-only native installation. For LAN browsers and Unraid, use the HTTPS origin.

### Connect a remote MCP client

Keep your existing `QWB_MCP_HTTP_TOKEN` or generate a dedicated one with `openssl rand -hex 32`. For LAN access via the HTTPS proxy, configure `QWB_GO_TRUSTED_PROXIES` and set `QWB_GO_MCP_NETWORKS` to the permitted private client CIDRs. Connect to `https://<QWB_HOSTNAME>/mcp` using the bearer token. From inside the container, MCP can use the loopback HTTP endpoint with the configured canonical `Host` header. [MCP client configuration](mcp.md#streamable-http)

## Unraid

Copy the [QWB template](../tools/unraid.xml) to `/boot/config/plugins/dockerMan/templates-user/my-qwb-starter.xml`. In **Docker → Add Container → Template → User Templates**, select **QWB**. Use **Advanced View** for optional providers, refresh intervals and MCP. For an existing container, update it in place and keep the existing `/data` host path. [Unraid template storage](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/community-applications/) · [Unraid container setup](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/managing-and-customizing-containers/)

| Setting | Value |
| --- | --- |
| Repository | `ghcr.io/jlm-n/qwb:1.3.12` |
| Network | Bridge or a private Docker network shared with the reverse proxy |
| Proxy backend port | `5173/tcp` in the template. The port mapping must match `QWB_PORT`. |
| `QWB_ORIGIN` | Exact browser HTTPS origin, such as `https://qwb.example.net` |
| Appdata | `/mnt/user/appdata/qwb` → `/data`, read/write. Reuse your current path when updating. |
| TV shows and movies | Your shares → `/tvshows` and `/movies`, read-only by default |
| `PUID`, `PGID` | Template defaults to `99`, `100`. Match your existing data ownership and share permissions. |

A proxy container on the same private network can reach `http://QWB:5173`. A proxy on the Unraid host can use a loopback mapping such as `-p 127.0.0.1:5173:5173` under **Advanced View → Extra Parameters**. Use a single mapping for the chosen port. If you choose the stock Go port `15173`, update the container mapping, `QWB_PORT`, and proxy backend together. Open the configured HTTPS address for sign-in and run the [administrator invitation command](#passkeys-and-invitations) for a fresh Go database.

Set the qBittorrent credentials and optional provider tokens. For library use, select the media shares and set `QWB_LIBRARY_ENABLED=1`. Replace a previous `--user` override with `PUID` and `PGID`, and give that identity read and traversal access to the shares. Use a package read token to authenticate Docker on the Unraid host if the image is private. [Authenticate to GHCR](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

To check the connection, run `docker exec QWB qwb-entrypoint qwb snapshot`. It prints the torrent count or a connection error. Requests time out after 25 seconds by default. Use `QWB_QBITTORRENT_REQUEST_TIMEOUT_SECONDS` to adjust the deadline.

## YouTube sources

On a Go build with YouTube support, set `QWB_YOUTUBE_ENABLED=1` in `/data/qwb.conf` and restart the container. Open **QWB → Media library → YouTube** to add a channel, preview an import from a script or a yt-dlp archive, and verify a source manually. All imported sources start paused. Manual verification reads entry metadata and indicates which videos already appear in the archive. The Go image bundles the latest official yt-dlp nightly available at build time. Run `docker exec QWB yt-dlp --ignore-config --version` to check the bundled version. [Official yt-dlp nightlies](https://github.com/yt-dlp/yt-dlp-nightly-builds/releases)

In the channel's source settings, choose **All channel videos** or **Selected playlists**. In the second mode, load the channel's public playlists or enter the YouTube URLs, then select up to ten. The discovery limit applies to each selected playlist. QWB combines the results by video ID and uses the same local folder, download profile and schedule for every selected playlist. Changing the selection preserves indexed episodes and establishes a new baseline for automatic downloads on the next successful scheduled check. Existing standalone playlists continue syncing. To turn one into a channel source, edit it and enter the channel URL while keeping the original playlist selected. QWB retains the source's folder and history.

Sources, imported archive IDs and verification history are stored in `/data/youtube.sqlite` by default. Keep the existing writable `/data` mapping in Unraid. A native installation can set `QWB_YOUTUBE_YTDLP_PATH` to an installed executable. [YouTube library plan](youtube-library-plan.md)

For local files and downloads, map your YouTube share to `/youtube` and set `QWB_YOUTUBE_MEDIA_DIR=/youtube` in `qwb.conf`. Use read/write access to create source folders and download videos. Scans support a read-only mount. In each source, choose **Actions → Set local folder** and select or enter a relative path. Saving creates missing directories under the mounted root. **Scan folder** reads only that directory. **Refresh YouTube** scans all assigned directories and checks all sources, including paused ones, for new video metadata. Manual refresh updates the library without starting downloads.

In **Actions → Edit source**, enable the source and set its automatic check interval. The first successful check records the current videos as a baseline. Later checks download newly observed videos into the assigned directory, skipping files already on disk and IDs already in the archive. A paused source or an interval of `0` disables its automatic downloads. Set `QWB_YOUTUBE_DOWNLOAD_CONCURRENCY` in `qwb.conf` to run up to eight individual downloads at a time. The default is one.

Open **QWB → Media library → Downloads** to see manual and automatic downloads, progress, scheduled retries and recent results. Pausing the queue prevents new jobs from starting. Running transfers continue. An administrator can cancel waiting jobs or retry a failed or cancelled job. QWB saves the queue and pause state in `/data/youtube.sqlite`. After a restart, queued work and retry times are restored, and interrupted transfers start a new attempt.

When yt-dlp returns a temporary error, QWB retries the video after one minute and, if needed, once more after five minutes. The episode and queue show the next retry time and the last error. Waiting retries free their download slots. Errors that require intervention, such as a private video, a sign-in prompt or an unavailable format, surface immediately. You can start a fresh attempt with **Retry download**.

If the mount already contains a folder per channel or playlist, choose **Scan YouTube folders** in the YouTube list to preview suggested matches. Confirm the matches you want to assign. The preview reads local filenames and cached metadata, and the confirmation saves the chosen folder paths.

**Download settings** defines a default profile for resolution, container, subtitles, metadata, and cover art. Sources can use that profile or save their own under **Actions → Download settings**. QWB stores the settings in `youtube.sqlite`.

New YouTube downloads save a same-name `.jpg` alongside the video when YouTube provides a usable thumbnail. Dated episodes also save an `.nfo` with the title, air date and episode number. The video filename keeps `SYYYYEYYYYMMDD` followed by the six-digit daily index. The `.plexmatch` in each season folder maps this to season `YYYY` and episode `MMDD` plus the daily index. Existing artwork, NFO files and `.plexmatch` files are preserved. In Plex Media Server 1.43.1 or later, select **Plex NFO Series** for the YouTube library and enable **Use local assets**. The Plex process needs read access to the files and their folders. [Plex NFO metadata](https://support.plex.tv/articles/using-nfo-metadata-files-with-plex/) · [Local artwork in Plex](https://support.plex.tv/articles/200220717-local-media-assets-tv-shows/) · [Plex match hints](https://support.plex.tv/articles/plexmatch/)

### Temporary download storage

Each YouTube download uses a private job directory under `<QWB_YOUTUBE_MEDIA_DIR>/.qwb-download-staging`. With the usual `/youtube` mount, QWB creates these directories under `/youtube/.qwb-download-staging`. yt-dlp and FFmpeg use them for partial files and remuxing. The bundled yt-dlp executable also needs the staging filesystem to allow execution while it extracts its runtime libraries. [PyInstaller temporary directory behavior](https://pyinstaller.org/en/latest/operating-mode.html#how-the-one-file-program-works)

To put temporary files on a separate disk in Unraid, add a read/write **Path** mapping from a directory on that disk to `/youtube/.qwb-download-staging` and keep the main `/youtube` mapping. Give the configured `PUID` and `PGID` write access to both locations. Allow room in staging for the separate audio and video streams and their merged output. QWB then copies the finished video to the season folder and computes its CRC32 checksum before publication. If both locations share one volume, it must have space for both copies while QWB publishes the episode. Allow more space for concurrent downloads.

On QWB 1.3.11, mount a writable directory from a filesystem that allows execution at `/qwb-tmp` and set `TMPDIR=/qwb-tmp` in the Docker environment. You can also set `DENO_DIR=/qwb-tmp/qwb-deno` there to move the Deno cache. Recreate the container to apply the environment and mounts.

## Patreon sources

Patreon uses the same **Downloads** queue as YouTube, with its own creator catalog and destination folders. Add a creator at **QWB → Media library → Patreon** using a Patreon creator URL such as `https://www.patreon.com/c/example/posts`. Choose a relative folder, refresh the creator, and add individual posts to Downloads. Sources start paused. Set a check interval and enable a source to download newly discovered posts automatically. Its first scheduled check records the current posts as a baseline.

On Unraid, add a writable host share mounted at `/patreon` and a private directory mounted read-only at `/run/secrets/patreon`. Place a Netscape-format cookie export for your Patreon account in that private directory as `cookies.txt` and grant QWB's configured UID read access. QWB reads Patreon cookies from that file at verification or download time. It passes a private, temporary copy restricted to Patreon to yt-dlp. [yt-dlp cookie file format](https://github.com/yt-dlp/yt-dlp/wiki/FAQ)

Add these settings to `/data/qwb.conf` and restart QWB.

```dotenv
QWB_PATREON_ENABLED=1
QWB_PATREON_MEDIA_DIR=/patreon
QWB_PATREON_COOKIES_FILE=/run/secrets/patreon/cookies.txt
QWB_PATREON_DOWNLOAD_CONCURRENCY=1
```

`QWB_PATREON_DATABASE` defaults to `/data/patreon.sqlite`. The shared download queue stays in the existing `/data/youtube.sqlite`, including on a Patreon-only configuration. On a native installation, use `QWB_PATREON_YTDLP_PATH` to select an executable. The integration handles audio and video served by the Patreon extractor. Posts that only embed other services are outside the current scope. [Patreon extractor in yt-dlp](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/patreon.py)

## Build and publish

Push a version tag to publish the container to GHCR. A stable tag such as `v1.3.12` publishes that version and also updates `latest`. A prerelease gets its own version tag. Both release types include `linux/amd64` and `linux/arm64`. [GitHub release workflow](../.github/workflows/release.yml)

```sh
git tag -a v1.3.12 -m 'Release QWB v1.3.12'
git push origin v1.3.12
```

The workflow uses the repository’s `GITHUB_TOKEN` to publish the image. If an existing GHCR package rejects the push, grant the repository **Write** access under the package’s **Manage Actions access** settings. [GitHub package access settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

### Test a local build

Use a disposable local container to start QWB and check its health without network access or production mounts.

```sh
docker build --target release -t qwb:local .
docker run -d --rm --name qwb-smoke --network none qwb:local
docker exec qwb-smoke qwb health
docker stop qwb-smoke
```
