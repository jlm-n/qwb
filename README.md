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
git clone https://github.com/nextui-org/vite-template.git
```

### Install dependencies

Use the Node.js version pinned in `.node-version`.

You can use one of them `npm`, `yarn`, `pnpm`, `bun`, Example using `npm`:

```bash
npm install
```

### Run the development server

```bash
npm run dev
```

### Run the dev proxy

Copy the sample to `tools/.env` and set `QBITTORRENT_INSTANCE_URL` to the qBittorrent WebUI base URL. Set `QBITTORRENT_API_TOKEN` to the API key from qBittorrent's WebUI settings (qBittorrent 5.2.0 or later).

```bash
cp tools/.env.sample tools/.env
```

After editing `tools/.env`, start the proxy.

```bash
pnpm proxy
```

Open `http://127.0.0.1:5173` and leave the app's server base URL blank so its API requests go through the proxy.

### Use QWB as an alternate qBittorrent WebUI

Keep the native login files from your qBittorrent version in the alternate WebUI's `public/` directory, and place the contents of the QWB build in `private/`. Open the qBittorrent WebUI address and sign in there. qBittorrent then serves QWB using the same session. Leave the QWB server URL blank to use that origin. [qBittorrent alternate WebUI layout](https://github.com/qbittorrent/qBittorrent/wiki/Developing-alternate-WebUIs-%28WIP%29)

### Deploy with Docker

The Docker image runs the production web UI and API together. Follow the [Docker deployment guide](docs/docker.md) to build and publish the image. Use the [Authelia example](docs/authelia.md) to deploy on Docker or Unraid with MFA and passkey sign-in.

### Connect an MCP client

QWB includes a Model Context Protocol server for torrent analysis and control, the media library, tracker searches, downloads, cross-seeds, and the watchlist. Connect over stdio or enable authenticated Streamable HTTP at `/mcp` for remote clients. [MCP setup and tool workflows](docs/mcp.md) · [Docker and Unraid setup](docs/docker.md#connect-a-remote-mcp-client)

### Scan a media library

1. Enable `QWB_LIBRARY_ENABLED=1` in `tools/.env` and set `QBITTORRENT_API_TOKEN` for the same qBittorrent 5.2+ instance used by the proxy.
2. Give the QWB process read access to `/tvshows` and `/movies`. If the library is mounted elsewhere, set `QWB_LIBRARY_TVSHOWS_DIR` and `QWB_LIBRARY_MOVIES_DIR` to the local mounts and use the `*_QBITTORRENT_PATH` settings for the corresponding paths in qBittorrent. The optional marker files in [the environment sample](tools/.env.sample) let the scanner verify a remounted volume. Keep the SQLite database on a writable volume outside the media roots.
3. Run `pnpm proxy` for development or `pnpm build` followed by `pnpm serve` for the built app. Open `http://127.0.0.1:5173` and choose **Files** from the **QWB** menu. Open **Refresh** beside the search box. Choose **Refresh movie files** or **Refresh TV show files** to index one media folder, or **Refresh torrent state** to update associations from qBittorrent. Expand a folder row to browse its files and subfolders. Each folder reports totals for its indexed files, including its subfolders. Use **Unassociated** to find groups where every file lacks a torrent link. Search by path, torrent name, or hash, and filter by root and file type. Use **Search for torrent** on a folder or file to search trackers by name. **Delete** previews the exact files before permanently removing them.

Exact paths and matching hardlink identity can link a local file to multiple torrent members. For hardlinks whose torrent source lives outside the media roots, mount that source read-only and add a `QWB_LIBRARY_PATH_MAPPINGS` entry. The server saves the last filesystem, torrent, and metadata results in SQLite and reads them again on restart. The **Refresh** menu shows the last refresh time for each source and flags stale data. Filesystem data is flagged stale after one hour for each media root, torrent data after 15 minutes, and metadata after six hours. A refresh error can flag data stale sooner. If a mount or an upstream service becomes unavailable, QWB keeps the results it could previously verify. A source with no saved evidence can still show unknown status. An upgraded database records its first separate torrent timestamp when qBittorrent is refreshed.

Set `QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS` and `QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS` to control automatic film and series scans independently. Each defaults to `QWB_LIBRARY_SCAN_INTERVAL_SECONDS`, which also sets the torrent inventory interval and defaults to `300`. Set an interval to `0` to refresh that source on demand only. The first automatic refresh waits for the configured interval.

If QWB cannot read a subdirectory, the scan publishes the files it could read and marks previously indexed files in the skipped path as stale. Check the skipped paths in **Files** or the server logs. Once the QWB process has read and directory traversal access, refresh the corresponding media root.

During a scan, the Files view shows the current phase, files found, and torrent files checked. The server logs each scan's trigger, root results, qBittorrent status, and final association counts. Longer scans log progress every ten seconds.

The local server listens on loopback by default. For network access, use an authenticated reverse proxy that preserves the browser-facing Host header and configure `QWB_ORIGIN` to that origin. If you host QWB under a subpath, strip the prefix before forwarding to QWB and route `/api/v2` at the origin root to the same QWB server.

### Match movies and TV shows

1. Set `TMDB_ACCESS_TOKEN` to the TMDB API Read Access Token and `TVDB_API_KEY` to your TheTVDB project key in `tools/.env`. Set `TVDB_PIN` if your TVDB access requires a subscriber PIN. Restart the local server to load the credentials. [TMDB API access](https://developer.themoviedb.org/docs/faq) · [TheTVDB API access](https://thetvdb.com/api-information)
2. Open **Movies** or **TV Shows** from the **QWB** menu. After indexing the folders, select **Refresh metadata** to match titles by name and year. Matched rows show the provider poster when available. Use **Unmatched** to find rows without a metadata match or candidates to review. Right-click a row or use its actions menu to choose or change a match. Matches and TVDB episodes are saved in the library database. When several folders match the same title, open its detail page to choose the preferred download folder.
3. Open a matched show to browse episodes in TVDB aired order with separate local file and torrent columns. **Calendar** shows past and upcoming air dates for matched shows in the library. Adjust the date range or search by show, episode name, or episode number.

In **TV Shows**, use **Add TV show** to search TVDB and start tracking a series before downloading episodes. On a show’s details page, **Delete show** removes it from TV Shows and Calendar. Select **Also delete files and folders** to review and permanently delete the listed local paths. Select **Also remove linked torrents from qBittorrent** to review the torrent names and remove those entries. Local data deletion is controlled separately by the files and folders option. Add the series again to resume tracking it.

**Refresh metadata** updates title matches, episode schedules, posters, and cached watchlist release dates. A filesystem refresh uses the saved torrent data to link files in the selected media root. A torrent refresh updates links from the saved file inventory without traversing the media folders. Existing metadata stays available during provider outages.

For an unmatched movie with verified file links, **Refresh metadata** also checks its configured trackers for TMDB IDs. If linked releases report different IDs, the movie stays in **Needs review** with those candidates.

### Track movies and search trackers

1. In `tools/.env`, set the credentials for each tracker you use. Use `QWB_AITHER_TOKEN`, `QWB_BLUTOPIA_TOKEN`, or `QWB_HAWK_UNO_TOKEN` for the built-in UNIT3D trackers. To enable C411, set `QWB_C411_TOKEN` to a key from its API integrations page with Torznab access. QWB connects directly to C411's Torznab API. Use `QWB_UNIT3D_TRACKERS` to add another UNIT3D instance with its name, HTTPS base URL, and token. Restart the local server after editing the configuration. [C411 API integrations](https://c411.org/user/integrations) · [Environment sample](tools/.env.sample)
2. Open **Watchlist** from the **QWB** menu, search TMDB by title, and add an upcoming or released movie. QWB saves watchlist entries in the library database and shows the release date and current local and torrent status. Set `QWB_TMDB_RELEASE_REGION` to a two-letter country code such as `FR` to prefer that region's digital or physical dates when available.
3. Use **Find torrents** on a season, an episode, a matched movie that needs a local copy, or a watchlist entry. Use the tracker dropdown to select sources and press **Search**. QWB remembers the submitted selection for that view. You can refine the query or load the next page from an individual tracker when that tracker offers one. **Download** shows progress on the result row and adds the torrent stopped with its original folders and filenames.

To enable AnimeZ, set `QWB_ANIMEZ_USERNAME` to your username or email, `QWB_ANIMEZ_PASSWORD` to your password, and `QWB_ANIMEZ_PID` to the Personal ID under **Settings > Passkey (PID)**. AnimeZ requires Member rank or above and download permission. QWB connects directly to AnimeZ's JSON API. AnimeZ issues one API token per account, so authenticating in QWB replaces any token issued to Prowlarr or Jackett. [AnimeZ API reference](https://github.com/Prowlarr/Prowlarr/issues/2620)

Episode and season downloads use the matched show’s base folder. Downloads from movie details use the movie’s library folder. Downloads from **Files** and from individual movie files use the selected folder or file’s parent. QWB sets and verifies these locations in qBittorrent. Watchlist downloads use qBittorrent’s default save location.

Matched movies use their TMDB ID on UNIT3D trackers and C411. UNIT3D trackers use the TVDB ID with season and episode numbers when available. C411 uses the show title with season and episode numbers for individual episodes, and a season marker in the title query for season searches. AnimeZ checks release names and linked titles against the library title and its aliases. For TV, it checks season and episode labels and uses absolute episode numbers when available. Entering a release name refines the search. The server logs each tracker request's search mode, available IDs, results, errors, and elapsed time. The same search ID follows the release into preview and add logs.

For movies and individual episodes, **Preview** shows the library destination and file layout before you choose **Add stopped**. QWB checks for destination collisions before submission.

### Cross-seed an existing torrent

1. Select a completed torrent in **Torrents**, open its actions menu, and choose **Cross-seed search**. You can also open **Cross-seed** from the **QWB** menu and select **Find candidates**. QWB groups completed copies with the same name and compatible sizes, skips trackers already used by the group, and sends matched provider IDs to trackers that support them. If a release has several copies, choose the source copy whose files and save path you want to reuse.
2. Select **Preview** on a candidate to review the original torrent's save path and the files that will be reused. QWB checks that the file paths and sizes match before it offers **Recheck and seed**.
3. Confirm to add the candidate stopped. qBittorrent rechecks the files in place and starts the candidate only after every file passes. QWB continues checking the result if you close the dialog. A failed verification leaves the candidate stopped.

Cross-seeding uses paths reported by qBittorrent, including save paths outside the library mounts. QWB checks qBittorrent's incomplete-file and preallocation settings before submitting a cross-seed because those settings can rename or resize shared files.

In the Torrents table, **Group copies** collapses same-name completed torrents. Expand the copies to select and manage each torrent individually. When Torrents and the Library use the same client, torrent links in the Library open the exact copy in Torrents.

### Connect to a separate qBittorrent client

Hover over or select the **QWB** logo to open the menu for Torrents and the Library views. The current view’s search box is beside the logo. Torrents works independently with a Server URL set in **App Settings**. Select **Connect** to commit the change. Clear the Server URL and connect to use the built-in `/api/v2` connection. The Library always uses the API server's configured qBittorrent instance.

### Review torrent adds

Open **Add history** from the **QWB** menu to view confirmed media downloads and cross-seed rechecks. QWB keeps the verification status across restarts. A job that needs review shows the recovery actions available for its current state. On the built-in connection, the manual add drawer can also preview a single `.torrent` file targeting a configured library mount.

### Setup pnpm (optional)

Use the pnpm version pinned in `package.json` and run:

```bash
pnpm install
```

## License

Licensed under the [MIT license](https://github.com/nextui-org/vite-template/blob/main/LICENSE).
