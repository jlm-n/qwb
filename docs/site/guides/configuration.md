# Configure QWB

For a native Go installation, put your server settings in `qwb.conf` alongside the SQLite databases, or export the environment variables before starting QWB. Docker Compose passes `tools/.env` to the container by default. [Example environment file](https://github.com/jlm-n/qwb/blob/main/tools/.env.sample) · [Installation guide](./install.md)

## Configuration file

QWB reads `/data/qwb.conf` in Docker and `.qwb-library/qwb.conf` in a local checkout when using the default database paths. To select a different file, set `QWB_CONFIG_PATH` in the environment. The default file is optional. Startup reports an error if an explicitly selected file cannot be read. If you use custom database paths in the environment, set `QWB_CONFIG_PATH` explicitly to select the intended file.

Use the same `KEY=value` format as `docker run --env-file`. Lines beginning with `#` are comments. Values are literal, so keep any `#` or `$` in secrets and leave off shell quotes. Environment variables take precedence, even when empty. Restart QWB after changing the file. Recreate the container if you change its environment.

In Unraid, place `qwb.conf` in the existing **Appdata** directory mapped to `/data`. If you used `--env-file`, you can copy its contents into `qwb.conf` and remove that Docker option and any **Variable** entries you moved. Keep `PUID` and `PGID` as container variables. Give that user read access to the config file and keep its secrets private. If you configure a database at a custom path in `qwb.conf`, give the same user write access to the database and its directory.

## Connection, identity, and databases

| Variable | Purpose and default |
| --- | --- |
| `QBITTORRENT_INSTANCE_URL` | HTTP or HTTPS WebUI URL reachable from QWB, such as `http://qbittorrent:8080`. |
| `QBITTORRENT_API_TOKEN` | Required API token for that qBittorrent instance. QWB keeps it on the server. |
| `QWB_ORIGIN` | Exact browser origin, including scheme, host, and port. Defaults to `http://localhost:15173`, using `QWB_PORT` if set. Set your HTTPS origin for remote access. |
| `QWB_BIND_HOST` | Listen address. Defaults to loopback. The Unraid and Compose examples use `0.0.0.0` inside the container and require an HTTPS origin. |
| `QWB_PORT` | QWB’s listen port, `15173` by default. The Unraid and Compose examples set it to `5173`. Configure the published host port separately. |
| `QWB_ADMIN_USERNAME` | Initial administrator username, 3 to 30 characters. Use letters, numbers, periods, hyphens, or underscores, starting with a letter or number. |
| `QWB_GO_AUTH_DATABASE` | Go passkey database. `/data/auth-go.sqlite` in Docker, `.qwb-library/auth-go.sqlite` from a local checkout. |
| `QWB_LIBRARY_DATABASE` | Library database. `/data/inventory.sqlite` in Docker, `.qwb-library/inventory.sqlite` from a local checkout. |
| `QWB_MONITORING_DATABASE` | Monitoring history. `/data/monitoring.sqlite` in Docker, `.qwb-library/monitoring.sqlite` from a local checkout. |
| `PUID`, `PGID` | Numeric UID and GID of the QWB process in Docker. Both default to `1000`. The UID must be nonzero. |

With a fresh Go authentication database, set `QWB_ADMIN_USERNAME` and run `qwb bootstrap` in the same environment as the server. Open the invitation to enroll the first administrator passkey. For standard Go upgrades, preserve `auth-go.sqlite` and the passkey origin. Users upgrading from Better Auth need new Go invitations and passkeys. [First sign-in](./install.md#network-access-and-first-sign-in) · [Back up data](./operations.md#back-up-data)

QWB verifies the browser session for the Torrents and Library APIs. Member accounts can read data. Write operations require an administrator. Passkeys use the domain from `QWB_ORIGIN` and can be registered over HTTPS or at `http://localhost` with a loopback listener. [WebAuthn and secure contexts](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API)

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

## YouTube sources

| Variable | Purpose and default |
| --- | --- |
| `QWB_YOUTUBE_ENABLED` | Set to `1` on the Go server to enable YouTube sources and downloads. Defaults to `0`. |
| `QWB_YOUTUBE_DATABASE` | Sources, archive IDs, and verification state. `/data/youtube.sqlite` in Docker, `.qwb-library/youtube.sqlite` from a local checkout. |
| `QWB_YOUTUBE_YTDLP_PATH` | Optional path to a local yt-dlp executable. The Go Docker image bundles yt-dlp and uses it from `PATH` by default. |
| `QWB_YOUTUBE_MEDIA_DIR` | Optional root for YouTube local folders. Mount the YouTube share at this path, e.g. `/youtube`. Enable write access for individual downloads. |
| `QWB_YOUTUBE_DOWNLOAD_CONCURRENCY` | Global number of simultaneous YouTube downloads. Accepts `1` to `8` and defaults to `1`. Each job downloads one video. |

## Patreon sources

| Setting | Purpose |
| --- | --- |
| `QWB_PATREON_ENABLED` | Set to `1` to enable Patreon creator sources and downloads. Defaults to `0`. |
| `QWB_PATREON_DATABASE` | Creator subscriptions and post catalog. Defaults to `/data/patreon.sqlite` in Docker. Queue state is stored in `QWB_YOUTUBE_DATABASE` for both providers. |
| `QWB_PATREON_COOKIES_FILE` | Path to a private Netscape-format file for the authorized Patreon session. Give the QWB user read access and mount the directory read-only in Docker. |
| `QWB_PATREON_MEDIA_DIR` | Writable root for Patreon creator folders, for example `/patreon`. |
| `QWB_PATREON_YTDLP_PATH` | Optional path to yt-dlp. The Docker image includes yt-dlp on `PATH`. |
| `QWB_PATREON_DOWNLOAD_CONCURRENCY` | Maximum simultaneous Patreon downloads, from `1` to `8`. Defaults to `1`. |

Open **Media library → YouTube** to add channels and playlists, preview an import, or verify a source. All imported sources start paused. Choose **Table** or **Posters** and open a source to see its episodes grouped by publication year. **Refresh YouTube** verifies all sources, including paused ones, and scans their assigned folders. This manual action updates the episode list without starting downloads.

QWB reads original channel, playlist and episode titles from YouTube’s public feed, oEmbed or the video’s watch page. If YouTube does not provide an original title, QWB keeps the saved title or displays the video ID for a new episode.

With a media root configured, select or enter a relative path in **Actions → Set local folder**. Saving creates missing directories under the mounted root. **Scan folder** reads the assigned directory for filenames such as `Title-[AbCdEfGhIj0].mp4`. Downloads recreate the assigned folder if needed and save episodes under `Season.YYYY` when the year is known. Creating folders and downloading require a writable YouTube mount. The server also needs a writable `/data` for the database.

YouTube downloads use a private job directory in `<QWB_YOUTUBE_MEDIA_DIR>/.qwb-download-staging` for partial files and remuxing. To keep these files on a separate disk, bind-mount a writable directory from a filesystem that allows execution at that path. Leave room in staging for the merge and in the season folder for the finished copy.

Expand an episode and choose **MediaInfo** next to one of its indexed files to analyze it. The saved analysis displays codec, HDR, audio and subtitle tags next to that file. **Scan MediaInfo** on the source or a season analyzes its indexed files in the background. The progress bar shows how many files were analyzed, were already up to date, or failed. The scan reanalyzes changed files and uses the existing inventory to select files. **Remove source** shows the assigned folder before permanently deleting it and all its contents. Folder deletion requires a writable YouTube mount.

Use **Re-download** on an episode to fetch it again. A different result is stored alongside the existing files. An identical result can reuse the file already at its destination. Expand the episode to delete a single file by confirming its path. The episode and its archive history remain available for manual downloads.

**Scan YouTube folders** on the YouTube list proposes folder assignments for your saved sources. It inspects directories directly under the media root, looking for cached episode IDs in filenames and matching normalized names. Review the suggestions, choose a folder for any ambiguous match you want to use, and confirm the selected assignments. Existing assignments are kept. Scanning and applying suggestions use local data and leave downloads to the existing manual and scheduled actions.

The folder preview checks up to 500,000 entries across folders that can still be assigned. If the share exceeds this limit, assign some folders through **Actions → Set local folder** before retrying. An individual source scan has its own limit of 500,000 entries and 100,000 recognized video files.

In **Actions → Edit source**, set a positive automatic download interval and enable the channel or playlist. The first successful scheduled check records the current video IDs as a baseline. Later checks queue newly observed videos, skipping IDs already in the archive or files already present in the assigned folder. Pausing the source or setting the interval to `0` stops automatic work for that source. Adjust the discovery limit to cover the number of videos a source can publish between checks.

Open **Download settings** on the YouTube list to set the default maximum resolution, container, subtitle mode and languages, metadata with chapters, and embedded thumbnail. From a channel or playlist, **Actions → Download settings** can override or restore these defaults. Both manual and automatic jobs read the effective settings when the download starts. Subtitle languages are exact codes such as `en`, `fr`, or `en-US`. The automatic container uses MKV. An explicit MP4 profile uses MP4. [yt-dlp post-processing options](https://github.com/yt-dlp/yt-dlp#post-processing-options)

A dated download uses `<channel>.S<year>E<YYYYMMDD><index>.<title>.<CRC32>.mkv` in the assigned source folder under `Season.<year>`. The six-digit index uses the available YouTube index, the UTC publication time (`HHMMSS`), or alphabetical order among the known episodes of that day. When two values collide, QWB allocates a free slot and keeps published slots stable. Undated files use an `Undated` marker. The checksum is the CRC32 of the final video bytes. SQLite links the published path to the YouTube ID for scans, deduplication and the archive.

With `TVDB_API_KEY` and the optional `TVDB_PIN` configured, use **Actions → Match TVDB** on a channel or playlist. Choosing a series saves its metadata with the source. The episode list comes from YouTube and shows dates and durations when available.

## Refresh intervals

| Variable in seconds | Data refreshed | Default when unset |
| --- | --- | --- |
| `QWB_LIBRARY_SCAN_INTERVAL_SECONDS` | qBittorrent state and associations from the saved inventory. | `300` |
| `QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS` | Files under the movie root. | Uses `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`. |
| `QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS` | Files under the TV show root. | Uses `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`. |
| `QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS` | Movie metadata and movie watchlist release dates. | Uses `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`. |
| `QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS` | TV show and episode metadata. | Uses `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`. |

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
| `QWB_GO_TRUSTED_PROXIES` | Comma-separated CIDRs for the proxies QWB trusts to forward HTTPS and client addresses. |
| `QWB_GO_MCP_NETWORKS` | Comma-separated CIDRs of permitted private MCP clients behind the trusted HTTPS proxy. Loopback can reach the endpoint directly. |

An HTTP client sends `Authorization: Bearer <token>` to `/mcp` on the same listener as the web app. The token must match `QWB_MCP_HTTP_TOKEN` on the server receiving the request. For local stdio, `qwb mcp` runs the Go MCP server using the same configuration. [MCP client examples](./mcp.md)
