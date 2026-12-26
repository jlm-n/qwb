# Configure QWB

For a local installation, copy the example environment file to `tools/.env`. Docker Compose passes this file to the container by default. You can also put your server settings in `qwb.conf` alongside the SQLite databases. [Example environment file](https://github.com/jlm-n/qwb/blob/main/tools/.env.sample) · [Installation guide](./install.md)

## Configuration file

QWB reads `/data/qwb.conf` in Docker and `.qwb-library/qwb.conf` in a local checkout when using the default database paths. If you set a database path before startup, QWB looks beside the first configured database in this order: library, authentication, monitoring. To select a different file, set the environment variable `QWB_CONFIG_PATH` to a path inside the container. The default file is optional. Startup reports an error if an explicitly selected file cannot be read.

Use the same `KEY=value` format as `docker run --env-file`. Lines beginning with `#` are comments. Values are literal, so keep any `#` or `$` in secrets and leave off shell quotes. Container environment variables take precedence, even when empty. QWB falls back to local `tools/.env` and built-in defaults for settings absent from both. Restart QWB after changing the file. Recreate the container if you change its environment.

In Unraid, place `qwb.conf` in the existing **Appdata** directory mapped to `/data`. If you used `--env-file`, you can copy its contents into `qwb.conf` and remove that Docker option and any **Variable** entries you moved. Keep `PUID` and `PGID` as container variables. Give that user read access to the config file and keep its secrets private. If you configure a database at a custom path in `qwb.conf`, give the same user write access to the database and its directory.

## Connection, identity, and databases

| Variable | Purpose and default |
| --- | --- |
| `QBITTORRENT_INSTANCE_URL` | HTTP or HTTPS WebUI URL reachable from QWB, such as `http://qbittorrent:8080`. |
| `QBITTORRENT_API_TOKEN` | Required API token for that qBittorrent instance. QWB keeps it on the server. |
| `QWB_ORIGIN` | Exact browser origin, including scheme, host, and port. Defaults to `http://localhost:5173`, using `QWB_PORT` if set. |
| `QWB_BIND_HOST` | Listen address. Defaults to loopback in development and `0.0.0.0` in the Docker image. |
| `QWB_PORT` | QWB’s listen port, `5173` by default. Configure the Docker host port separately. |
| `BETTER_AUTH_SECRET` | Persistent secret of at least 32 characters. Generate it with `openssl rand -hex 32` and store it with your authentication database backup. |
| `QWB_ADMIN_USERNAME` | Initial administrator username, 3 to 30 characters. Use letters, numbers, periods, hyphens, or underscores, starting with a letter or number. |
| `QWB_ADMIN_PASSWORD` | Initial administrator password, 12 to 128 characters. |
| `QWB_AUTH_DATABASE` | Better Auth database. `/data/auth.sqlite` in Docker, `.qwb-library/auth.sqlite` from a local checkout. |
| `QWB_LIBRARY_DATABASE` | Library database. `/data/inventory.sqlite` in Docker, `.qwb-library/inventory.sqlite` from a local checkout. |
| `QWB_MONITORING_DATABASE` | Monitoring history. `/data/monitoring.sqlite` in Docker, `.qwb-library/monitoring.sqlite` from a local checkout. |
| `PUID`, `PGID` | Numeric UID and GID of the QWB process in Docker. Both default to `1000`. The UID must be nonzero. |

QWB creates the administrator account on the first startup with a fresh authentication database. Afterward, it uses the account stored in SQLite, and you can remove the initial username and password variables. To sign in with an existing database, use the credentials already stored for the account. Preserve `auth.sqlite`, the secret, and the passkey hostname when updating QWB. [Back up data](./operations.md#back-up-data) · [Restore and verify](./operations.md#restore-and-verify)

QWB verifies the browser session for the Torrents and Library APIs. Invited users can manage torrents and files through the features available in their QWB instance. Invite only people you want to grant those permissions. Passkeys use the domain from `QWB_ORIGIN` and can be registered over HTTPS or at `http://localhost`. [WebAuthn and secure contexts](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API)

## Library and paths

| Variable | Purpose and default |
| --- | --- |
| `QWB_LIBRARY_ENABLED` | `1` enables the library and its search features. Leave it at `0` for torrent management only. |
| `QWB_LIBRARY_TVSHOWS_DIR` | TV show folder reachable from QWB, `/tvshows` by default. |
| `QWB_LIBRARY_MOVIES_DIR` | Movie folder reachable from QWB, `/movies` by default. |
| `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH` | Corresponding path in qBittorrent, `/tvshows` by default. |
| `QWB_LIBRARY_MOVIES_QBITTORRENT_PATH` | Corresponding path in qBittorrent, `/movies` by default. |
| `QWB_LIBRARY_TVSHOWS_MARKER`, `QWB_LIBRARY_MOVIES_MARKER` | Optional path relative to the library root to a marker file such as `.qwb-root`. QWB uses it to verify the mount. |
| `QWB_LIBRARY_PATH_MAPPINGS` | Optional JSON array of objects with `localPath` and `torrentPath` for additional paths such as hardlink source folders. |

If the Library is missing after switching an existing Unraid container to `qwb.conf`, set `QWB_LIBRARY_ENABLED=1` in the file. In **Docker → QWB → Edit**, remove any `QWB_LIBRARY_ENABLED=0` variable left by the template and click **Apply**. The container variable takes precedence over the file. To reuse the saved inventory, keep the same `/data` host mount, `QWB_LIBRARY_DATABASE` path, and media path mappings.

The host, QWB, and qBittorrent can use different paths for the same folder. For example, mount `/mnt/user/media/tvshows` at `/tvshows` in QWB. If qBittorrent sees that folder as `/media/series`, set `QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH=/media/series`. If torrents point to files hardlinked from another folder, mount that source folder read-only in QWB and map its qBittorrent path.

```dotenv
QWB_LIBRARY_PATH_MAPPINGS=[{"localPath":"/data/downloads","torrentPath":"/downloads"}]
```

In this example, mount the source folder at `/data/downloads` in QWB. Hardlink association requires QWB to observe the same file identity at both paths. QWB also uses qBittorrent paths to place new torrents and relocate existing torrents. A read-only media mount supports inventory scans and MediaInfo. qBittorrent uses its own access to the shares. [Inventory and file management](./library.md)

## Refresh intervals

| Variable in seconds | Data refreshed | Default when unset |
| --- | --- | --- |
| `QWB_LIBRARY_SCAN_INTERVAL_SECONDS` | qBittorrent state and associations from the saved inventory. | `300` |
| `QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS` | Files under the movie root. | Uses `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`. |
| `QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS` | Files under the TV show root. | Uses `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`. |
| `QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS` | Movie metadata and movie watchlist release dates. | QWB checks at the main interval and refreshes data once it is six hours old. |
| `QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS` | TV show and episode metadata. | QWB checks at the main interval and refreshes data once it is six hours old. |

A value of `0` disables automatic refresh for that source. Unset file intervals inherit the main interval. Metadata providers without their own interval use the main interval to check for updates. To disable all automatic refreshes, set all five variables to `0` and use the **Refresh** menu as needed.

**Scan MediaInfo** runs on demand against eligible video files in the inventory. QWB reuses tags for analyzed files when their identity, size, and modification time match. [Refresh status and logs](./operations.md#status-and-logs)

## qBittorrent polling

These settings control the shared server-side qBittorrent poll. Use positive whole seconds.

| Variable | Default | Meaning |
| --- | ---: | --- |
| `QWB_QBITTORRENT_POLL_INTERVAL_SECONDS` | `1` | Poll interval while clients use the qBittorrent proxy. |
| `QWB_QBITTORRENT_IDLE_POLL_INTERVAL_SECONDS` | `60` | Poll interval while the proxy is idle. |
| `QWB_QBITTORRENT_ACTIVE_WINDOW_SECONDS` | `30` | Time to keep the active cadence after the last authenticated qBittorrent proxy request. |

The server takes an initial sample at startup and then uses the idle interval until a client requests qBittorrent through the proxy. The Monitoring dashboard reads the cached history and keeps the idle schedule when it is the only open view. These settings are independent of the library scans. [Monitoring guide](./monitoring.md)

## Monitoring mounts

Monitoring reads storage usage from `QWB_LIBRARY_MOVIES_DIR` and `QWB_LIBRARY_TVSHOWS_DIR`, using mounted `/movies` and `/tvshows` when available. Specify additional mounts in `QWB_MONITORING_MOUNTS`. Each path is an absolute path **inside QWB**.

```dotenv
QWB_MONITORING_MOUNTS=[{"label":"Downloads","path":"/downloads"},{"label":"Archive","path":"/archive"}]
```

In Docker or Unraid, add a path mapping for each additional mount. Read-only access is sufficient. When two folders share a filesystem, their capacity figures describe that same filesystem. [Monitoring guide](./monitoring.md)

## Metadata providers and trackers

| Variable | Purpose |
| --- | --- |
| `TMDB_ACCESS_TOKEN` | TMDB API read access token for matching movies and populating the movie watchlist. |
| `TVDB_API_KEY` | TVDB API key for TV shows and episodes. |
| `TVDB_PIN` | TVDB PIN, if required for your provider access. |
| `QWB_TMDB_RELEASE_REGION` | Two-letter country code such as `FR`. The movie watchlist prefers available digital or physical release dates for that region. |
| `QWB_AITHER_TOKEN`, `QWB_BLUTOPIA_TOKEN`, `QWB_HAWK_UNO_TOKEN` | Optional tokens for the built-in UNIT3D trackers. |
| `QWB_UNIT3D_TRACKERS` | JSON array of additional UNIT3D trackers with `name`, HTTPS `url`, and `token`. Names must be unique. |
| `QWB_C411_TOKEN` | API key with Torznab access from C411’s integrations page. |
| `QWB_ANIMEZ_USERNAME`, `QWB_ANIMEZ_PASSWORD`, `QWB_ANIMEZ_PID` | Username or email address, password, and 32-character PID from AnimeZ’s **Settings → Passkey (PID)**. |

TVDB metadata defaults to the original language. Choose a different language in the details of an individual series. Use this format to add a UNIT3D tracker of your own.

```dotenv
QWB_UNIT3D_TRACKERS=[{"name":"Example","url":"https://tracker.example","token":"YOUR_TOKEN"}]
```

AnimeZ issues one API token per account. Signing in through QWB can replace the token used by another integration on the same account, such as Prowlarr or Jackett. [Search and download](./search.md) · [C411 integrations](https://c411.org/user/integrations) · [AnimeZ API reference](https://github.com/Prowlarr/Prowlarr/issues/2620)

In a Compose environment file, wrap values containing a literal `$` in single quotes. Keep tokens and passwords in a private environment file outside version control. [Compose environment file syntax](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/#env-file-syntax)

## MCP access

| Variable | Purpose |
| --- | --- |
| `QWB_MCP_HTTP_TOKEN` | Dedicated token that enables the Streamable HTTP endpoint `/mcp`. Generate a separate secret with `openssl rand -hex 32`. |
| `QWB_MCP_URL` | QWB server URL used by the stdio MCP bridge. Defaults to loopback with `QWB_PORT` or `5173`. |
| `QWB_MCP_BEARER_TOKEN` | Token the stdio bridge uses to reach `/mcp`. The bridge falls back to `QWB_MCP_HTTP_TOKEN` when unset. |

An HTTP client sends `Authorization: Bearer <token>` on the same port as the WebUI. The token must match `QWB_MCP_HTTP_TOKEN` on the server receiving the request. The stdio bridge uses the same HTTP endpoint. [MCP client examples](./mcp.md)
