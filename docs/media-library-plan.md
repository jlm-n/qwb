# QWB media library architecture and implementation plan

Add a media library to QWB with three workflows. Inventory `/tvshows` and `/movies` and show which files belong to torrents in qBittorrent. Match the library to TVDB series and TMDB movies, then show episode availability and air dates. Search configured trackers for missing media and submit a selected release to qBittorrent with the library destination prefilled.

The proposed first release assumes one self-hosted library and one qBittorrent instance. An association refers to a file within a torrent currently registered in qBittorrent, including torrents added from magnets once their metadata arrives. A local file can have several associations, such as when it is cross-seeded. A tracker download requires user confirmation.

## Runtime and integration

QWB ships a static Vite bundle. The browser hooks can call qBittorrent directly or through QWB's local server. The library uses the local server for filesystem access, durable state, and provider credentials. [Browser API hooks](../src/api/useGetMaindata.tsx) · [Local server](../tools/dev-proxy.js)

```mermaid
flowchart LR
    Browser[QWB React app] -->|/api/v2| QB[qBittorrent Web API]
    Browser -->|/api/library/v1| Library[Node.js library service]
    Library -->|Inventory and confirmed adds| QB
    Library -->|Read-only mounts| Media[TV and movie roots]
    Library -->|Snapshots and user choices| DB[(SQLite)]
    Library --> TVDB[TVDB]
    Library --> TMDB[TMDB]
    Library --> Trackers[UNIT3D tracker APIs]
```

- Add a TypeScript service under `server/` using Node.js, Express, and SQLite. Deploy it beside qBittorrent or wherever the same media files can be mounted read-only. Persist the database in a separate writable volume. qBittorrent retains responsibility for writing downloads.
- Serve the Vite build and the library API behind the same authenticated origin. Use loopback access for local development and an authenticated reverse proxy for network access. Apply the same access boundary to the qBittorrent proxy when it injects credentials. Check request origin on mutations. Keep API keys, PINs, and token-bearing tracker URLs server-side and out of logs.
- Preserve the static torrent deployment through the existing Vite build. Discover the optional library via `GET /api/library/v1/status` and resolve that API relative to the app deployment base. In library mode, the browser's `/api/v2` proxy and the inventory worker must use the same configured qBittorrent instance. Prompt the user to clear a saved custom Server URL before enabling the library. Verify that a torrent associated or added in the library can be found by hash in that client.
- Configure each root with a stable ID, media kind, service-side mount, and qBittorrent-side path. For example, the service may scan `/media/tvshows` while qBittorrent writes to `/tvshows`. Use additional read-only mappings for known torrent source paths if the library contains hardlinks from elsewhere. Choose the most specific mapping by path segment and validate path containment in both directions. The first implementation targets a qBittorrent 5.2+ media deployment and checks the reported Web API version during setup. [qBittorrent API key authentication](https://github.com/qbittorrent/qBittorrent/wiki/API-Key-Authentication-%28%E2%89%A5v5.2.0%29)

## File inventory and torrent association

1. **Scan the roots.** Walk regular files recursively and record root-relative path, size, modification time, and device/inode where reliable. Offer a manual scan and a periodic rescan through one background worker with bounded I/O. Include all regular files in the inventory, classify video and sidecars, and filter to video by default in the library. Skip symlinks by default. Verify mount identity or a configured root marker before publishing a scan so a disconnected share cannot look like an empty library. Write scan results in generations and retire unseen entries only within successfully scanned scopes. A missing mount or inaccessible subtree keeps its last known inventory with a stale marker.
2. **Read qBittorrent independently of the browser.** Start with full reconciliations on the scan interval and on demand. Use `/torrents/info?includeFiles=true` when available and fetch `/torrents/files` where needed. Full reconciliations pick up moves, removals, renames, and newly available magnet metadata. Add `sync/maindata` deltas between full runs if library size or freshness requirements warrant it. Failed file-list requests and magnets awaiting metadata have unknown membership. [qBittorrent Web API](https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-(qBittorrent-5.0)) · [Web API changelog](https://github.com/qbittorrent/qBittorrent/blob/master/WebAPI_Changelog.md)
3. **Resolve member paths.** Use a version-tested qBittorrent adapter to reconstruct each file’s current and final paths from storage information and its relative member name. Cover single files, multifile torrents with and without a common root, renamed members, and temporary download locations. `content_path` can already include the single filename or the shared directory, so joining it directly with every member name can duplicate path segments. Compare resolved paths and expected size to scanned files. Where both locations are visible on the same filesystem, device/inode and size can confirm hardlinks. Same-name or same-size candidates go to review. [qBittorrent torrent path implementation](https://github.com/qbittorrent/qBittorrent/blob/master/src/base/bittorrent/torrentimpl.cpp)
4. **Publish the associations.** Keep every confirmed file-to-member link with its evidence. Expose linked files with torrent hashes, an unassociated-files view, and a review state for ambiguous or incomplete observations. Classify a file as unassociated only after a healthy reconciliation of the relevant sources. Keep torrent progress and file priority separate from the association so incomplete, preallocated, and skipped payloads can be displayed accurately. Scanning and matching leave existing media files in place.

### Data model

| Record | Identity and purpose |
| --- | --- |
| `library_root`, `scan_run`, `local_file` | Root mapping, source health, and observed files keyed by root and relative path. |
| `torrent`, `torrent_file` | qBittorrent instance and torrent hash, with member index, paths, size, progress, and priority. |
| `file_torrent_link` | Many-to-many links from local files to torrent members, with evidence and confirmation state. |
| `media_title`, `episode`, `media_folder` | Canonical TMDB movie and TVDB series/episode IDs, episode coordinates by numbering order, and one or more confirmed movie, show, or season folders. Store a preferred destination separately from all observed locations. |
| `media_file_link`, `media_torrent_link` | File-to-episode or file-to-movie matches, plus torrent-member coverage before any local file exists. One file can cover several episodes and one episode can have multiple copies. |
| `watchlist_entry` | A tracked TMDB movie that can exist before a release date or local copy. |
| `add_request` | A confirmed add intent, expected torrent identity and destination, and the observed qBittorrent result. |

Keep user-confirmed matches and folder choices durable across rescans and metadata refreshes. If a stale file reappears at the same path with changed identity, revalidate its association. Derive view statuses from these records so the filesystem, tracker coverage, and metadata can update independently.

## Metadata, library, and calendar

- **Movies.** Parse title and year from folder and video names. Query TMDB and persist the selected movie ID, so alternate titles and rereleases can share a catalog entry while remaining separate files. [TMDB movie search](https://developer.themoviedb.org/reference/search-movie)
- **TV.** Resolve show folders to TVDB series, fetch the episode catalog in aired order by default, and match files using folder context and season/episode tokens. Support specials, `S01E02E03`, and one-to-many mappings for packs. Allow a per-series numbering override and manual episode corrections for absolute, alternate-order, or ambiguous numbering. Store provider episode IDs so a refresh that changes numbering or a title can preserve confirmed links. [TVDB v4 API](https://thetvdb.github.io/v4-api/)
- **Review.** Propose matches using explicit IDs, normalized names and year, and the episode coordinates available in the catalog. Auto-link only unambiguous matches and show competing candidates with a manual select or correct action. Cache metadata server-side, refresh on a schedule, and back off on rate limits or failures. Set up TVDB project credentials and any required subscriber PIN, and add provider attribution to the UI. [TVDB API access](https://thetvdb.com/api-information) · [TMDB attribution](https://developer.themoviedb.org/docs/faq)
- **Show detail.** List every season and episode from the catalog. Show local availability as complete, partial, missing, or unknown. Use missing for aired episodes with no local copy after a healthy scan and resolved file matching in the relevant scope. Treat stale sources or plausible unresolved matches as unknown. Report torrent status independently, including pending metadata, queued, downloading, skipped, complete, none, and unknown. A local file can be present without a torrent, and a torrent can be queued before a file exists. Season rows summarize complete, missing, and torrent-covered episodes.
- **Calendar.** Show dated past and upcoming TVDB episodes for shows in the library, with adjustable date range and a missing filter. Keep date-only air dates as calendar dates and use the configured timezone for the today boundary. Show undated episodes as TBD in the series view and refresh upcoming dates as schedules change. Reuse the library's availability and torrent status rules in the calendar and tracker-search entry points.
- **Movie watchlist.** Let users search TMDB and add upcoming or released movies before files exist. Show the selected region and release type, the release date or TBD, and current local and torrent status. Prefer digital or physical dates when available for the selected release view, and label theatrical dates when displayed. Keep tracker availability independent of release dates and allow manual search from any watchlist entry. [TMDB release dates](https://developer.themoviedb.org/reference/movie-release-dates)

## Tracker search and add

1. **Query UNIT3D trackers directly.** Reuse the scripts' release-name cleanup and filter API. Search by TMDB movie ID or by TVDB series ID and aired episode coordinates, with title and year or title and episode token fallbacks. Let users refine the text query. Show the tracker, release name, size, seeders, completed count, and any per-tracker errors. Keep download references and tracker credentials server-side behind short-lived result IDs. [UNIT3D adapter](../server/unit3d.ts)
2. **Preview the destination when a result is selected.** Retrieve tracker-issued `.torrent` bytes server-side, limiting fetches and redirects to the configured tracker. Inspect member paths and infohash via qBittorrent's `parseMetadata`. Translate the existing or proposed library folder into qBittorrent's path namespace and show each effective payload path. New seasons use `Season.NN` or `Specials` and new movies use the matched title and year when available. Choose `contentLayout` and the base directory together. A single episode can target the season folder, while a pack with season directories can target the show root. Stop preview if the package conflicts with the library layout or the planned files would collide with local files. [Destination planner](../server/qbittorrent-acquisition.ts) · [qBittorrent metadata APIs](https://github.com/qbittorrent/qBittorrent/blob/master/WebAPI_Changelog.md#2119)
3. **Submit the confirmed release through QWB.** Bind the confirmation to the exact infohash, member paths, and selected layout. Revalidate it at submission and reserve canonical destinations across concurrent adds. Block collisions with unrelated files and block submissions when the destination cannot be checked on a fresh, accessible mount. Post with an explicit `savepath`, layout, and `autoTMM=false`, accounting for the client's incomplete-download location. Add stopped and verify the effective paths before starting. On a mismatch, keep the torrent stopped and display the expected and actual paths. A release whose metadata remains unavailable stays in preview with a retry option. [Existing manual add hook](../src/api/useAddTorrents.tsx) · [qBittorrent 5.2 add implementation](https://github.com/qbittorrent/qBittorrent/blob/release-5.2.0/src/webui/api/torrentscontroller.cpp)
4. **Reconcile the outcome.** Use an idempotency key and check known infohashes before adding. If the torrent already exists, show its current path and state. If submission times out or qBittorrent reports pending, reconcile by infohash or returned ID before retrying. Surface a path mismatch or rejection, then refresh torrent coverage for successful adds so the missing episode can show that a download is queued.
5. **Cross-seed a completed torrent.** Search other configured UNIT3D trackers using the release name and exclude the source hash and trackers. Preview the source save path and the candidate's file list. Reuse that path when names and lengths match, add the candidate stopped, and force a recheck in qBittorrent. Start it only after qBittorrent confirms every file passed. Persist the confirmation so QWB can resume checking the result after a restart.

## API and screens

| Screen or flow | `/api/library/v1` operations |
| --- | --- |
| Library setup and indexing | `GET /status`, `POST /scans`. Poll status while a scan runs. |
| Movies, TV shows, and unassociated files | `GET /media/titles?kind=`, `GET /media/titles/:key`, `GET /files?association=unassociated` |
| Match review and metadata refresh | `GET /media/titles/:key/matches?q=`, `PUT /media/titles/:key/match`, `POST /media/refresh` |
| Calendar and movie watchlist | `GET /media/calendar?from=&to=`, `GET /media/watchlist/movies?q=`, `GET /media/watchlist`, `PUT /media/watchlist/:tmdbId`, `DELETE /media/watchlist/:tmdbId` |
| Tracker search and add | `POST /media/tracker-search`, `POST /media/add-previews`, `POST /media/adds`. Resubmit the preview ID to check a pending add. |
| Cross-seed discovery and add | `GET /media/cross-seed-sources`, `POST /media/tracker-search`, `POST /media/add-previews`, `POST /media/adds` |

Library contains the Files, TV Shows, Movies, Calendar, Watchlist, and Cross-seed routes. Open search from a missing episode, a matched movie that needs a local copy, a watchlist entry, or a completed cross-seed source. The UI shares searchable, sortable tables and keeps tracker access and qBittorrent submission in the service. [React router](../src/App.tsx)

## Implementation sequence

| Phase | Deliverable | Acceptance check |
| --- | --- | --- |
| 0. Validate the deployment | Confirm actual mount mappings and the qBittorrent Web API version. Test TVDB/TMDB access and one search against the desired tracker setup. Capture sanitized fixtures for torrent layouts and paths. | A known episode and movie resolve to the same files from the service and qBittorrent namespaces. The first tracker returns a usable payload. |
| 1. Inventory and associations | Add the optional service, migrations, background scans, qBittorrent reconciliation, and Files/Unassociated UI. | A cross-seeded file shows both torrents and an independent file appears in Unassociated. A move, removal, or disconnected mount produces the expected updated or stale state. A saved custom Server URL cannot silently pair two different clients. Static torrent mode still builds and opens. |
| 2. Media library and calendar | Add matching and correction, the TVDB episode catalog, TMDB movie details, season/episode availability, and historical and upcoming calendar views. | A multi-episode file populates every covered row. A skipped member, queued episode without a file, and unresolved match each show their expected states. Confirmed matches survive rescans and date updates appear in the calendar. |
| 3. Watchlist and tracker search | Persist the TMDB watchlist, enable manual searches from missing titles and episodes with the UNIT3D adapter, and find cross-seed candidates from completed torrents. | A future movie with no files remains on the watchlist. A provider failure appears alongside any available results, and cross-seed searches skip source trackers. |
| 4. Search-to-download | Add destination preview, version-aware qBittorrent submission, and outcome reconciliation. Roll out with a test library and queue before enabling the production configuration. | A selected episode lands in the correct mapped season directory and a movie can start in a newly confirmed folder. An occupied path, stale mount, concurrent add, or post-add mismatch blocks the start. A nested season pack displays its full coverage and a retry finds the original torrent. |

The deployment depends on the library root mappings, qBittorrent version, TVDB and TMDB credentials, and the configured UNIT3D tracker tokens. [Tracker and watchlist setup](../README.md#track-movies-and-search-trackers)

## Inventory implementation

The local server supports startup, periodic, and manual inventory scans. It publishes snapshots to SQLite and serves a paginated Files view with linked, unassociated, and unknown filters. If a root scan fails, its last successful file listing stays available with a stale marker. The inventory treats unresolved torrent membership conservatively while preserving associations it can verify. [Library setup](../README.md#scan-a-media-library) · [Inventory service](../server/library-service.ts)
