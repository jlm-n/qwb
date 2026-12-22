# Vite & NextUI Template

This is a template for creating applications using Vite and NextUI (v2).

[Try it on CodeSandbox](https://githubbox.com/nextui-org/vite-template)

## Technologies Used

- [Vite](https://vitejs.dev/guide/)
- [NextUI](https://nextui.org)
- [Tailwind CSS](https://tailwindcss.com)
- [Tailwind Variants](https://tailwind-variants.org)
- [TypeScript](https://www.typescriptlang.org)
- [Framer Motion](https://www.framer.com/motion)

## How to Use

To clone the project, run the following command:

```bash
git clone https://github.com/jlm-n/qwb.git
cd qwb
```

### Install dependencies

Use the Node.js version pinned in `.node-version` and the pnpm version pinned in `package.json`.

```bash
pnpm install
```

### Run the development server

Copy the sample to `tools/.env`. Set `QBITTORRENT_INSTANCE_URL` to your qBittorrent WebUI URL and `QBITTORRENT_API_TOKEN` to the API token from its WebUI settings (qBittorrent 5.2 or newer). Set `BETTER_AUTH_SECRET` to the output of `openssl rand -hex 32`, then choose `QWB_ADMIN_USERNAME` and `QWB_ADMIN_PASSWORD` for the first QWB administrator.

```bash
test -e tools/.env || cp tools/.env.sample tools/.env
```

After editing `tools/.env`, start the proxy.

```bash
pnpm proxy
```

Open `http://localhost:5173` and sign in with the QWB administrator account. Add a passkey for future sign-ins, or generate an invitation to let another user enroll their first passkey. [Account setup and deployment](docs/docker.md#configure-authentication)

### Deploy with Docker

The Docker image runs the QWB web app, authenticated API, and MCP endpoint together. Follow the [Docker deployment guide](docs/docker.md) to build and publish the image or deploy on Docker and Unraid with passkey sign-in.

### Connect an MCP client

QWB includes a Model Context Protocol server for torrent analysis and control, the media library, tracker searches, downloads, cross-seeds, and the watchlist. Connect over stdio or enable authenticated Streamable HTTP at `/mcp` for remote clients. [MCP setup and tool workflows](docs/mcp.md) · [Docker and Unraid setup](docs/docker.md#connect-a-remote-mcp-client)

### Batch rename torrent files

Open a torrent’s **Content** tab, select the files to rename, and choose **Batch rename**. With an empty selection the preview covers every file in the torrent. The expression matches filenames within their current directories. Use `^(.*)\.S(\d+)E(\d+)\.mkv$` with the replacement `$1 - $2x$3.mkv`, or use a named capture such as `$<episode>`. Add flags with slash syntax such as `/old/gi`. Review the preview before confirming. QWB verifies each new path before moving to the next file and stops the batch if a rename fails.

Choose **Copy from torrent** in the same dialog to use filenames from another torrent. Select the source, then match files by exact byte size, file index, similar filename, or manually. Ambiguous automatic matches stay unmapped. You can edit or skip any mapping, then review the proposed paths and choose **Copy filenames**. Each target file keeps its current directory.

### Scan a media library

1. Enable `QWB_LIBRARY_ENABLED=1` in `tools/.env` and set `QBITTORRENT_API_TOKEN` for the same qBittorrent 5.2+ instance used by the proxy.
2. Give the QWB process read access to `/tvshows` and `/movies`. If the library is mounted elsewhere, set `QWB_LIBRARY_TVSHOWS_DIR` and `QWB_LIBRARY_MOVIES_DIR` to the local mounts and use the `*_QBITTORRENT_PATH` settings for the corresponding paths in qBittorrent. The optional marker files in [the environment sample](tools/.env.sample) let the scanner verify a remounted volume. Keep the SQLite database on a writable volume outside the media roots.
3. Run `pnpm proxy` for development or `pnpm build` followed by `pnpm serve` for the built app. Sign in at `http://localhost:5173` and choose **Files** from the **QWB** menu. Open **Refresh** beside the search box. Choose **Refresh movie files** or **Refresh TV show files** to index one media folder, or **Refresh torrent state** to update associations from qBittorrent. Expand a folder row to browse its files and subfolders. Each folder reports totals for its indexed files, including its subfolders. Use **Unassociated** to find groups where every file lacks a torrent link. Search by path, torrent name, or hash, and filter by root and file type. Use **Search for torrent** on a folder or file to search trackers by name. **Delete** previews the exact files before permanently removing them.

Exact paths and matching hardlink identity can link a local file to multiple torrent members. For hardlinks whose torrent source lives outside the media roots, mount that source read-only and add a `QWB_LIBRARY_PATH_MAPPINGS` entry. The server saves the last filesystem, torrent, and metadata results in SQLite and reads them again on restart. The **Refresh** menu shows the last refresh time for each source and flags stale data. Filesystem data is flagged stale after one hour for each media root, torrent data after 15 minutes, and metadata after six hours by default. A refresh error can flag data stale sooner. If a mount or an upstream service becomes unavailable, QWB keeps the results it could previously verify. A source with no saved evidence can still show unknown status. An upgraded database records its first separate torrent timestamp when qBittorrent is refreshed.

Use **MediaInfo** beside a file in **Files**, a movie or episode's file list, or a completed file in **Torrents → Content** to inspect its streams and container. QWB needs read access to that file through the media mounts or a path mapping. The Docker image includes MediaInfo. For local development, install the `mediainfo` command and add it to the server's `PATH`.

Choose **Refresh → Scan MediaInfo** to analyze indexed videos and save codec, HDR, audio language, and subtitle language tags. The refresh shows progress and uses the existing inventory. In a file's **MediaInfo** dialog, use **Dolby Vision plot** or **HDR10+ plot** to graph the dynamic brightness metadata. HDR10 reports its static metadata in MediaInfo. Generating plots locally requires `ffmpeg` and the matching `dovi_tool` or `hdr10plus_tool` binary in the server's `PATH`.

Set `QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS` and `QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS` to control automatic film and series scans independently. Each defaults to `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`, which also sets the torrent inventory interval and defaults to `300`. Set an interval to `0` to refresh that source on demand only. The first automatic refresh waits for the configured interval.

Set `QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS` for series metadata and `QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS` for movie and watchlist metadata. Each value controls its provider’s automatic schedule in seconds. Use `0` for on-demand refresh only. When unset, QWB checks for due metadata every `QWB_LIBRARY_SCAN_INTERVAL_SECONDS` and refreshes cached metadata after six hours. Metadata refreshes use the existing library inventory.

If QWB cannot read a subdirectory, the scan publishes the files it could read and marks previously indexed files in the skipped path as stale. Check the skipped paths in **Files** or the server logs. Once the QWB process has read and directory traversal access, refresh the corresponding media root.

During a scan, the Files view shows the current phase, files found, and torrent files checked. The server logs each scan's trigger, root results, qBittorrent status, and final association counts. Longer scans log progress every ten seconds.

The local server listens on loopback by default. On a private LAN, you can configure `QWB_BIND_HOST` and an HTTP `QWB_ORIGIN` for administrator password sign-in. Use HTTPS for passkeys and browser access over the internet. QWB checks the browser's session for both APIs. [LAN access](docs/docker.md#direct-http-access-on-a-lan) · [HTTPS access](docs/docker.md#secure-browser-access)

### Match movies and TV shows

1. Set `TMDB_ACCESS_TOKEN` to the TMDB API Read Access Token and `TVDB_API_KEY` to your TheTVDB project key in `tools/.env`. Set `TVDB_PIN` if your TVDB access requires a subscriber PIN. Restart the local server to load the credentials. [TMDB API access](https://developer.themoviedb.org/docs/faq) · [TheTVDB API access](https://thetvdb.com/api-information)
2. Open **Movies** or **TV Shows** from the **QWB** menu. After indexing the folders, select **Refresh TMDB metadata** for movies or **Refresh TVDB metadata** for series. Matched rows show the provider poster when available. Use **Unmatched** to find rows without a metadata match or candidates to review. Right-click a row or use its actions menu to choose or change a match. Matches and TVDB episodes are saved in the library database. When several folders match the same series, open its detail page to choose the preferred download folder.
3. Open a matched show to browse episodes in TVDB aired order with separate local file and torrent columns. **Calendar** shows past and upcoming air dates for matched shows in the library. Adjust the date range or search by show, episode name, or episode number.

In **Watchlist → TV shows**, use **Add TV show** to find a series on TVDB and track its upcoming and missing episodes. The show also appears in TV Shows and Calendar. Removing an entry from Watchlist keeps its library record. On a show’s details page, **Delete show** removes the library record and watchlist entry. Select **Also delete files and folders** to review and permanently delete the listed local paths. Select **Also remove linked torrents from qBittorrent** to review the torrent names and remove those entries.

On a matched show’s details page, open **Set download folder** from the header or from **Actions** on mobile. Choose a **Save path** under the TV shows root seen by qBittorrent. The choice applies to future downloads. To move existing linked torrents, select **Relocate linked torrents**, review each torrent’s current and proposed save path, and save. Review the updated preview if the paths change before confirmation. QWB moves torrents sequentially, preserves season subfolders, and reports failures individually. You can reopen **Set download folder** to check progress. If a folder name is embedded in the torrent itself, changing that name requires a separate rename in qBittorrent.

**Refresh metadata** updates title matches, episode schedules, posters, and cached watchlist release dates. A filesystem refresh uses the saved torrent data to link files in the selected media root. A torrent refresh updates links from the saved file inventory without traversing the media folders. Existing metadata stays available during provider outages.

For an unmatched movie with verified file links, **Refresh metadata** also checks its configured trackers for TMDB IDs. If linked releases report different IDs, the movie stays in **Needs review** with those candidates.

### Track movies and search trackers

1. In `tools/.env`, set the credentials for each tracker you use. Use `QWB_AITHER_TOKEN`, `QWB_BLUTOPIA_TOKEN`, or `QWB_HAWK_UNO_TOKEN` for the built-in UNIT3D trackers. To enable C411, set `QWB_C411_TOKEN` to a key from its API integrations page with Torznab access. QWB connects directly to C411's Torznab API. Use `QWB_UNIT3D_TRACKERS` to add another UNIT3D instance with its name, HTTPS base URL, and token. Restart the local server after editing the configuration. [C411 API integrations](https://c411.org/user/integrations) · [Environment sample](tools/.env.sample)
2. Open **Watchlist** from the **QWB** menu, search TMDB by title, and add an upcoming or released movie. QWB saves watchlist entries in the library database and shows the release date and current local and torrent status. Set `QWB_TMDB_RELEASE_REGION` to a two-letter country code such as `FR` to prefer that region's digital or physical dates when available.
3. Use **Find torrents** on a season, an episode, a matched movie that needs a local copy, or a watchlist entry. Use the tracker dropdown to select sources and press **Search**. QWB remembers the submitted selection for that view. You can refine the query or load the next page from an individual tracker when that tracker offers one. **Download** shows progress on the result row and adds the torrent stopped with its original folders and filenames.

In the **Torrents** table, choose **Find alternatives** from the context menu of a single torrent. **Find torrents** fills the query with the title, year, and any season or episode numbers it finds, omitting technical tags and the release group. Edit the query as needed, then press **Search** to query the trackers. The **Size difference** column compares each result with the selected torrent’s full size. **Download** adds a result stopped and uses the same folder rule as the **Set location** wand under the configured movie or TV root.

The search panel shows detected IDs and episode numbers beside **Advanced search**. Open it to edit the TMDB, IMDb, or TVDB ID, season, or episode, or choose **Use title only**. Clear the release name to search using only the selected IDs and episode filters. QWB shows which criteria each tracker used and skips trackers that cannot apply a custom criterion.

Click a tag in **Tags** or **Release group** to turn its filter on or off. You can also use the filter menus to select multiple resolutions, groups, release types (**Encode**, **WEB-DL**, **WEBRip**, **Remux**), or codecs (**H264**, **H265**, **AV1**). A result can match any selected value within each of those menus. Selecting both video formats requires both DV (Dolby Vision) and HDR. These filters combine with **Cross-seed opportunities**, which compares known resolutions and exact byte sizes across different trackers in the loaded results. In a cross-seed search started from a completed torrent, QWB compares candidates with that torrent. qBittorrent rechecks the files before seeding.

Changing a tag filter returns to the first results page. While any tag filter is active, QWB loads the remaining available tracker pages and applies the same filters to those results.

Start a query with `/` to apply a regular expression to the loaded result names, trackers, and tags. For example, `/2160p|1080p/` matches either resolution and `/^DV$/` matches the Dolby Vision tag. A regular expression ignores case by default. In **Tracker search query**, submit plain text with **Search** to query selected trackers for a release name.

To enable AnimeZ, set `QWB_ANIMEZ_USERNAME` to your username or email, `QWB_ANIMEZ_PASSWORD` to your password, and `QWB_ANIMEZ_PID` to the Personal ID under **Settings > Passkey (PID)**. AnimeZ requires Member rank or above and download permission. QWB connects directly to AnimeZ's JSON API. AnimeZ issues one API token per account, so authenticating in QWB replaces any token issued to Prowlarr or Jackett. [AnimeZ API reference](https://github.com/Prowlarr/Prowlarr/issues/2620)

Episode and season downloads use the matched show’s base folder. Movie and watchlist downloads use the same naming rule as the **Set location** wand. A flat movie torrent gets a folder based on its normalized torrent name under the configured movie root. A torrent that has its own folder uses the movie root directly. Downloads from **Files** and from individual movie files use the selected folder or file’s parent. QWB sets and verifies these locations in qBittorrent.

Matched movies use their TMDB ID on UNIT3D trackers and C411. QWB saves verified UNIT3D media associations per tracker and shows links to those tracker pages in the movie and show headers. TV searches use the associated TMDB ID and category when available, with TVDB as the initial identifier for unlinked shows. QWB combines those results with a title search to find releases with missing tracker metadata, checks their title and episode or season scope, and removes duplicates. C411 uses the show title with season and episode numbers for individual episodes, and a season marker in the title query for season searches. AnimeZ checks release names and linked titles against the library title and its aliases. For TV, it checks season and episode labels and uses absolute episode numbers when available. Entering a release name refines the search. The server logs each tracker request's search mode, available IDs, results, errors, and elapsed time. The same search ID follows the release into preview and add logs.

In the torrent table and the **Trackers** tab, a tracker chip opens the original torrent page when the qBittorrent comment contains a matching tracker permalink.

For individual episodes, **Preview** shows the library destination and file layout before you choose **Add stopped**. QWB checks for destination collisions before submission.

### Cross-seed an existing torrent

1. Select a completed torrent in **Torrents**, open its actions menu, and choose **Cross-seed search**. You can also open **Cross-seed** from the **QWB** menu and select **Find candidates**. QWB groups completed copies with the same name and compatible sizes, skips trackers already used by the group, and sends matched provider IDs to trackers that support them. If a release has several copies, choose the source copy whose files and save path you want to reuse.
2. Select **Preview** on a candidate to review the original torrent's save path and the files that will be reused. QWB checks that the file paths and sizes match before it offers **Recheck and seed**.
3. Confirm to add the candidate stopped. qBittorrent rechecks the files in place and starts the candidate only after every file passes. QWB continues checking the result if you close the dialog. A failed verification leaves the candidate stopped.

Cross-seeding uses paths reported by qBittorrent, including save paths outside the library mounts. QWB checks qBittorrent's incomplete-file and preallocation settings before submitting a cross-seed because those settings can rename or resize shared files.

In the Torrents table, **Group copies** collapses same-name completed torrents. Expand the copies to select and manage each torrent individually. Torrent links in the Library open the exact copy in Torrents.

### Review torrent adds

Open **Add history** from the **QWB** menu to view confirmed media downloads and cross-seed rechecks. QWB keeps the verification status across restarts. A job that needs review shows the recovery actions available for its current state. On the built-in connection, the manual add drawer can also preview a single `.torrent` file targeting a configured library mount.

## License

Licensed under the [MIT license](https://github.com/nextui-org/vite-template/blob/main/LICENSE).
