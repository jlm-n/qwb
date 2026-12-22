# Search for torrents

QWB searches the trackers configured on the server. You can start from a movie, show, season, episode, Watchlist entry, file, folder, or existing torrent. The starting point determines which criteria QWB suggests and where it saves the torrent in qBittorrent.

## Configure tracker sources

Enable the Library and configure tracker credentials on the server. QWB includes UNIT3D integrations for Aither, Blutopia, and HAWK UNO. You can also configure additional UNIT3D trackers. QWB connects to C411 through its Torznab API and to AnimeZ through its JSON API. Restart QWB after changing its configuration. [Configuration and prerequisites](./configuration.md)

| Source | Configuration |
| --- | --- |
| Aither, Blutopia, and HAWK UNO | `QWB_AITHER_TOKEN`, `QWB_BLUTOPIA_TOKEN`, `QWB_HAWK_UNO_TOKEN` |
| Other UNIT3D trackers | `QWB_UNIT3D_TRACKERS`, a JSON list with a unique name, HTTPS URL, and token for each source |
| C411 | `QWB_C411_TOKEN`, an integration key with Torznab access |
| AnimeZ | `QWB_ANIMEZ_USERNAME`, `QWB_ANIMEZ_PASSWORD`, `QWB_ANIMEZ_PID` |

AnimeZ requires an account with download permission and Member rank or higher. Signing in through QWB can replace the API token another application uses with the same account. [AnimeZ API reference](https://github.com/Prowlarr/Prowlarr/issues/2620)

## Open the search

- In **Movies**, **TV Shows**, or **Watchlist**, choose **Find torrents** for the media you want. In **TV Shows**, searching from the show targets complete series packs. Use the season or episode action to narrow the search. [Manage the Library](./library.md)
- In **Files**, select **Search for torrent** from the file or folder actions. QWB searches by its indexed name.
- In **Torrents**, open the context menu for a torrent and choose **Find alternatives**. QWB fills in the title, year, and any season or episode numbers it detects. It omits technical tags and the release group when it recognizes them. Edit the query if needed, then select **Search**. The **Size difference** column compares each result with the source torrent. [Manage torrents](./torrents.md)

Search panels opened from the Library or **Cross-seed** run their first query when they open. **Find alternatives** waits for you to select **Search**.

## Refine criteria and filter results

1. In **Trackers**, select the sources to query. Enter a text query and select **Search**.
2. Open **Advanced search** to review or edit the TMDB, IMDb, or TVDB IDs and the season and episode numbers. **Use detected criteria** restores the detected values. **Use title only** searches by title. Clear the release name to search using only the supplied IDs and numbers. The panel shows which criteria each tracker used and which trackers were skipped because they could not apply a custom criterion.
3. Click a result tag or use the filter menus to select resolutions, groups, release types, codecs, and video formats. Values in the same menu generally match with **OR**. Selecting both DV and HDR requires both formats. When a tag filter is active, QWB loads the remaining available tracker pages.
4. Use **Filter releases** to narrow the displayed results. A pattern starting with `/`, such as `/2160p|1080p`, filters the loaded results using a regular expression. Matching ignores case by default. This also works in the query field, where the pattern remains local to QWB. Use **More from** to load the next page from a tracker when available.

QWB can combine an ID search with a title search to find releases with incomplete tracker metadata. **Cross-seed opportunities** identifies releases across different trackers that have the same recognized resolution and exact size. Use this filter to find candidates, then verify the files through **Cross-seed**.

## Add a release

Select **Download** to add the torrent stopped in qBittorrent. The result row shows progress and the drawer stays open. QWB keeps the torrent’s filenames and directory layout when setting the destination.

| Search started from | Destination |
| --- | --- |
| Show, season, or episode | The show folder as seen by qBittorrent |
| Movie or Watchlist movie | The movie root for a torrent with its own folder, or a subfolder named from the release |
| Folder or file | The selected folder or the file’s parent folder |
| Find alternatives | The destination calculated by the wand in **Set location** |

For an episode, you can also open **Preview**, review the paths, and confirm with **Add stopped**.

## Verify a cross-seed

1. Open **Cross-seed** from the QWB menu, find a completed torrent, and select **Find candidates**. If the torrent has grouped copies, choose the copy whose files and path you want to reuse.
2. Select **Preview** on a candidate. Review the proposed save path and the files that QWB will reuse.
3. Select **Recheck and seed**. QWB adds the torrent stopped at the proposed path. qBittorrent checks the files in place. QWB starts the torrent only after the full check passes. If verification fails, the torrent stays stopped.

Open **Add history** from the menu to check the status of an add or recheck and see the available actions. A recheck continues if you close the drawer. [Track operations](./operations.md)
