# Manage your media library

QWB connects files on disk with qBittorrent torrents and media metadata. Use **Files** to browse the inventory by folder, **Movies** and **TV Shows** to review titles, and **Calendar** to look up episode air dates. Use **Watchlist** to track titles before you have any local files.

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

**Files** shows progress and any unreadable paths during a scan. To change the language for TV series, open **TVDB metadata language** in **Refresh**, choose a language, and run a TVDB refresh. Use **Original language** to keep each series in its original language.

## Browse folders and associations

In **Files**, click the arrow beside a folder name to expand it. Expand any subfolders the same way. **Files** counts indexed files in a folder and its subfolders. **Size** adds their file sizes. **Torrent association** summarizes the links.

- **Linked** identifies folders whose files are linked to torrents.
- **Unassociated** identifies folders whose files have no identified torrent links.
- **Unknown** identifies folders with insufficient data to establish an association.
- **Mixed** indicates more than one association status. Check the breakdown counts or expand the folder to review its files.

**Search files** searches paths, torrent names, and hashes. Start with `/` to use a regular expression. Narrow the results with **Library root** and **File type**. The main library tables remember their sort order, filters, and rows per page. **Auto** adjusts page size to the available height.

Use the checkboxes to select visible rows and **Clear selection** to clear them. Choose **Search for torrent** on a folder or file to look for a release. To remove an item, choose **Delete** on its row and check the paths listed in the confirmation. The operation targets the indexed files listed in the dialog.

## Match movies and series to provider records

1. Open **Movies** for TMDB records or **TV Shows** for TVDB records.
2. Use **Unmatched** to find titles to match. In **Movies**, **Needs review** isolates films that need a decision. **Metadata** explains why, for example when the year could not be determined or several candidates look plausible.
3. Open the row menu and choose **Match title** or **Change match**. For a movie marked **Needs review**, you can also choose **Review match**.
4. In **Choose a TMDB match** or **Choose a TVDB match**, search for a different title if needed. Movie results show the poster when available and link to TMDB. Click **Use match** on the correct record.

A movie refresh can also look up a TMDB ID through a linked torrent and a configured tracker. If linked torrents report conflicting IDs, QWB leaves the movie for review. Matched titles display verified UNIT3D links when available.

## Read title details and find missing episodes

**Movies** and **TV Shows** details show the poster, title, years, total file size, and available actions. **Find torrents** searches for a movie or an entire show. TV shows also offer the same action for each season and episode, including episodes with a local file.

For a matched TVDB series, each season has its own unpaginated table. **Specials** appears at the bottom, collapsed by default. Search for an episode, filter with **Availability**, or click the count in the file or torrent column to open the details drawer. The drawer lists each local copy and its associated torrents. For movies, **Movie files** provides the same actions from the file list.

- **Local file** shows what's available on disk. The **Missing** count includes episodes from season 1 onward that aired before today and have no local file. It excludes specials and future air dates.
- **Torrent** shows the qBittorrent status separately. **Complete**, **In progress**, **Queued**, **Skipped**, **None**, and **Unknown** help you decide whether to look for another release.
- **TV Shows → Missing episodes** uses the same criteria as the **Missing** column. In episodes and **Calendar**, **Availability → Missing and not queued** finds items with missing or partial local files and current torrent status of **None** or **Skipped**.

### Refresh, move, or remove a title

- Choose **Refresh movie files** or **Refresh show files** from the title's actions to refresh its files. **Refresh metadata** queries that title's provider.
- On a matched TV show, choose **Set download folder** and enter a **Save path** under the TV root as seen by qBittorrent. The setting applies to future downloads. To move existing torrents too, select **Relocate linked torrents** and review each old and new path before confirming. QWB moves the torrents one at a time, preserves season subfolders, and reports progress and errors.
- **Delete movie** or **Delete show** removes the title from the library. You can separately select **Also delete files and folders** or **Also remove linked torrents from qBittorrent** before confirming. Check the paths and names listed in the dialog. Deleting a series also removes its Watchlist entry.

## Track titles in Watchlist and Calendar

In **Watchlist → Movies**, click **Add movie**, search TMDB by title, and add the correct movie. The columns show the release date, local files, and torrent status. You can set a region to prefer local digital or physical release dates. See [Configuration](./configuration.md).

In **Watchlist → TV shows**, choose **Add TV show**, search TVDB, and add the series. It also appears in **TV Shows**. Its dated episodes appear in **Calendar** even when you add the series before getting its files. Removing a title from the Watchlist keeps its library record.

**Calendar** combines past and upcoming air dates, excluding season 0. By default it jumps to the first episode airing today or later. **Today** repeats the jump within the current results. Use **From**, **Through**, and **Search calendar** to narrow the dates or find a show or episode. **Reset dates** restores the default range of 30 days back through 90 days ahead.

## Inspect a video file

Choose **MediaInfo** beside a compatible file in **Files**, in movie or episode details, or in **Torrents → Content** for a completed file. The report lists video, audio, and subtitle streams along with their properties.

QWB saves on-demand reports against the current file. Reopening the report reuses it while the file remains unchanged. Use **Refresh report** to generate a new report and update the saved one.

**Refresh → Scan MediaInfo** analyzes videos already in the inventory and stores their codec, audio and subtitle languages, and HDR format. In a TV show, use **Scan MediaInfo** from the show actions, a season header, or an episode’s **Files** drawer to analyze only those indexed files. The progress bar shows how many files were processed, skipped, or failed. The Library-wide scan skips unchanged files with saved tags.

In a file's report, use **Dolby Vision plot** or **HDR10+ plot** to graph dynamic brightness metadata. For static HDR10, see the MediaInfo report. The Docker image includes MediaInfo, FFmpeg, and the HDR tools. For local setup, see [Installation](./install.md).

See [Tracker search and cross-seed](./search.md) for finding releases and checking where qBittorrent saves them.
