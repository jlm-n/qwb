# Manage your media library

QWB connects files on disk with qBittorrent torrents and media metadata. Use **Files** to browse the inventory by folder, **Movies** and **TV Shows** to review titles, and **Calendar** to look up episode air dates. Use **Watchlist** to track titles before you have any local files.

## Find an item from any page

Select **Search QWB** beside the logo, or press **Ctrl+K** (**⌘K** on Mac). Search by title, episode name or code such as `S02E03` or `2x03`, or torrent name or hash. Results are grouped by Movies, TV Shows, Episodes, and Torrents. Use the arrow keys to select a result and press **Enter** to open it.

Global search reads the saved library and the qBittorrent snapshot. The filters above each list narrow that list. Use **Table** or **Posters** in **Movies**, **TV Shows**, and **Watchlist** to change how their results are displayed.

## Discover with TMDB

Open **Discover** under **Media library** in the QWB menu. Set `TMDB_ACCESS_TOKEN` on the server to load these lists, including when the file inventory is empty. [TMDB API access](https://developer.themoviedb.org/docs/faq)

- **Trending** shows movies and TV shows trending over the last 24 hours or 7 days. [TMDB trending](https://developer.themoviedb.org/docs/popularity-and-trending)
- **Streaming** shows movies and TV shows available by subscription. [TMDB movie availability filters](https://developer.themoviedb.org/reference/discover-movie), [TMDB TV availability filters](https://developer.themoviedb.org/reference/discover-tv)
- **On TV** shows series airing in the next 7 days. [TMDB On The Air](https://developer.themoviedb.org/reference/tv-series-on-the-air-list)
- **For Rent** shows movies available to rent. [TMDB movie availability filters](https://developer.themoviedb.org/reference/discover-movie)

Use the **Region** menu in **Streaming** and **For Rent** to choose a market. The menu starts with the server default from `QWB_TMDB_RELEASE_REGION`, or `US` if unset. **Trending** and **On TV** use TMDB’s global lists. [Server configuration](./configuration.md) · [TMDB available regions](https://developer.themoviedb.org/reference/watch-providers-available-regions)

Discover marks titles that have indexed files or are already on your watchlist. Open a card marked **In library** to go straight to its QWB details. For other titles, choose **Add to watchlist** to save them without leaving Discover. Series use the existing TVDB watchlist and require a TVDB match.

## Start the inventory

1. Enable `QWB_LIBRARY_ENABLED=1` and give QWB access to the movie and TV folders. Configure the corresponding qBittorrent paths if qBittorrent sees different mounts. See [Configuration](./configuration.md) for the variables.
2. In **Files**, open **Refresh** to the right of the search field. Run **Refresh movie files** and **Refresh TV show files** to index both roots.
3. Run **Refresh torrent state** to associate indexed files with torrents in the client. QWB matches exact paths and can identify files shared through hardlinks when the mounts and path mappings expose both sides.
4. If metadata providers are configured, run **Refresh TMDB metadata** and **Refresh TVDB metadata**. The resulting titles, posters, and episodes appear in **Movies** and **TV Shows**.

### Choose the right refresh

| Action in **Refresh** | Data updated |
|---|---|
| **Refresh movie files** | Files under the movie root. |
| **Refresh TV show files** | Files under the TV show root. |
| **Refresh torrent state** | Torrent states and links to the existing inventory, using saved file information. |
| **Refresh TMDB metadata** | Movie matches, posters, and release dates. |
| **Refresh TVDB metadata** | TV show matches, posters, seasons, and episodes. |
| **Scan MediaInfo** | Technical details for compatible videos already in the inventory. |

Each source has its own timestamp. **Stale data** marks information from the last successful refresh. **Refresh needed** indicates a source needs its first refresh. If a mount or provider becomes unavailable, QWB can still show saved information. Check the source behind an **Unknown** status before concluding that a file or torrent is missing.

**Files** shows progress and any unreadable paths during a scan. TVDB metadata defaults to each series’ original language. Changing **TVDB metadata language** on a matched series saves the preference and immediately refreshes that series’ metadata. The header shows progress until the refresh completes.

## Browse folders and associations

In **Files**, click the arrow beside a folder name to expand it. Expand any subfolders the same way. **Files** counts indexed files in a folder and its subfolders. **Size** adds their file sizes. **Links** shows the torrent association. Click the link icon on a file to open its linked torrents, including the tracker, progress and how the file was matched.

- **Linked** identifies folders whose files are linked to torrents.
- **Unlinked** identifies folders or files with no identified torrent links. Use **Unassociated** in the association filter to find them.
- **Unknown** identifies folders with insufficient data to establish an association.
- **Mixed** indicates more than one association status. Check the breakdown counts or expand the folder to review its files.

**Search files** searches paths, torrent names, and hashes. Start with `/` to use a regular expression. Narrow the results with **Library root** and **File type**. The main library tables remember their sort order, filters, and rows per page. **Auto** adjusts page size to the available height.

Choose **Search for torrent** on a folder or file to look for a release. To remove an item, choose **Delete** on its row and check the paths listed in the confirmation. The operation targets the indexed files listed in the dialog.

## Match movies and series to provider records

1. Open **Movies** for TMDB records or **TV Shows** for TVDB records.
2. In **Movies**, the **Unmatched** and **Needs review** counters follow the search and availability filter. Choose **Match** or **Review match** from the **Metadata** column. You can also right-click a row to open the corresponding provider match dialog.
3. If QWB needs a decision, the dialog explains why and shows the candidates. Movie candidates include a poster when available and a link to TMDB. Search for a different title if needed and select **Use match** on the correct record.

When matching a movie, QWB looks for a verified TMDB ID in the linked torrent's qBittorrent comment or on its tracker. If that check cannot identify a single movie, QWB searches TMDB and matches a unique exact title or alias with the same release year. The scheduled TMDB refresh and **Refresh TMDB** apply the same rules using the indexed inventory. Series can use a verified TVDB ID from a linked torrent. Matched titles display UNIT3D links when available.

## Read title details and find missing episodes

**Movies** and **TV Shows** details show the poster, title, years, total file size, and available actions. **Find torrents** searches for a movie or an entire show. TV shows also offer the same action for each season and episode, including episodes with a local file.

For a matched TVDB series, each season has its own unpaginated table. **Specials** appears at the bottom, collapsed by default. Search for an episode, filter with **Availability**, or click the count in the file or torrent column to open the details drawer. The drawer lists each local copy and its associated torrents. For movies, **Movie files** provides the same actions from the file list.

- **Local file** shows what's available on disk. The **Missing** count includes episodes from season 1 onward that aired before today and have no local file. It excludes specials and future air dates.
- **Torrent** shows the qBittorrent status separately. **Complete**, **In progress**, **Queued**, **Skipped**, **None**, and **Unknown** help you decide whether to look for another release.
- **TV Shows → Missing episodes** uses the same criteria as the **Missing** column. In episodes and **Calendar**, **Availability → Missing and not queued** finds items with missing or partial local files and current torrent status of **None** or **Skipped**.

### Refresh, move, or remove a title

- Choose **Refresh movie files** or **Refresh show files** from the title's actions to refresh its files. **Refresh metadata** queries that title's provider. On a TV series, use the button in a season heading to refresh only that season’s episodes, including Specials.
- On a matched TV show, choose **Set download folder** and enter a **Save path** under the TV root as seen by qBittorrent. The setting applies to future downloads. To move existing torrents too, select **Relocate linked torrents** and review each old and new path before confirming. QWB moves the torrents one at a time, preserves season subfolders, and reports progress and errors.
- **Delete movie** or **Delete show** removes the title from the library. You can separately select **Also delete files and folders** or **Also remove linked torrents from qBittorrent** before confirming. Check the paths and names listed in the dialog. Deleting a series also removes its Watchlist entry.

## Track titles in Watchlist and Calendar

In **Watchlist → Movies**, click **Add movie**, search TMDB by title, and add the correct movie. The columns show the release date, local files, and torrent status. You can set a region to prefer local digital or physical release dates. See [Configuration](./configuration.md).

In **Watchlist → TV shows**, choose **Add TV show**, search TVDB, and add the series. It also appears in **TV Shows**. Its dated episodes appear in **Calendar** even when you add the series before getting its files. Removing a title from the Watchlist keeps its library record.

**Calendar** combines episodes from season 1 onward with dated movies from your Watchlist. **Agenda** groups past and upcoming releases by day. **Week** shows the Monday–Sunday schedule and offers **Find torrents** for missing or incomplete items. Select an episode to open its exact row on the show page.

Use **Today** or **Go to date** to jump to a day. **From**, **Through**, and **Filter calendar** narrow the results. **Reset dates** restores the default range of 30 days back through 90 days ahead.

Choose **Availability → To acquire** to see releases due today or earlier with current inventory records showing missing or partial local files and a torrent status of **None** or **Skipped**. A cinema-only date remains a calendar event until an eligible release date is available.

## Inspect a video file

Choose **MediaInfo** beside a compatible file in **Files**, in movie or episode details, or in **Torrents → Content** for a completed file. The report lists video, audio, and subtitle streams along with their properties.

QWB saves on-demand reports against the current file. Reopening the report reuses it while the file remains unchanged. Use **Refresh report** to generate a new report and update the saved one.

**Refresh → Scan MediaInfo** analyzes videos already in the inventory and stores their codec, audio and subtitle languages, and HDR format. In a TV show, use **Scan MediaInfo** from the show actions, a season header, or an episode’s **Files** drawer to analyze only those indexed files. The progress bar shows how many files were processed, skipped, or failed. The Library-wide scan skips unchanged files with saved tags.

In a file's report, use **Dolby Vision plot** or **HDR10+ plot** to graph dynamic brightness metadata. For static HDR10, see the MediaInfo report. The Docker image includes MediaInfo, FFmpeg, and the HDR tools. For local setup, see [Installation](./install.md).

See [Tracker search and cross-seed](./search.md) for finding releases and checking where qBittorrent saves them.
