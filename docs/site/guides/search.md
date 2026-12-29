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

- In **Movies**, **TV Shows**, or **Watchlist**, choose **Find torrents** for the media you want. The season and episode actions prefill those numbers. [Manage the Library](./library.md)
- In **Files**, select **Search for torrent** from the file or folder actions. The release name starts with the selected file or folder name.
- In **Torrents**, open the context menu for a torrent and choose **Find alternatives**. QWB fills in the title, year, and any season or episode numbers it detects. It omits technical tags and the release group when it recognizes them. Edit the query if needed, then select **Search**. The source summary shows the original torrent's size and the release tags inferred from its name. The **Size difference** column compares each result with that torrent. [Manage torrents](./torrents.md)

Every panel prefills the search fields from the selected source. Select **Search** to query the trackers with the values shown in the form.

Results appear as each tracker responds. The source status shows which trackers are still searching, returned results, or encountered an error. Use **Retry** on a failed source to repeat the submitted search for that tracker and keep the other results in the table.

## Refine criteria and filter results

1. In **Trackers**, select the sources to query. Edit the release name, media type, TMDB, IMDb or TVDB ID, season or episode directly in the form.
2. Use **Clear criteria** to keep only the release name. Clear the release name to search by a provider ID with optional season and episode numbers. After **Search**, the panel shows which criteria each tracker used and marks trackers that could not apply a selected criterion as skipped.
3. Use the counted release-type buttons above the results. Open **Filters** to select resolutions, groups, codecs, and video formats. Result tags also toggle their filters. Selected values in the same category generally match with **OR**. Selecting both DV and HDR requires both formats. When a tag filter is active, QWB loads the remaining available tracker pages.
4. Use **Filter releases** to narrow the displayed results. A pattern starting with `/`, such as `/2160p|1080p`, filters the loaded results using a regular expression. Matching ignores case by default. A pattern entered in the release name also filters loaded results locally. Use **Filter releases** to keep the original release name while filtering.

A provider ID search requests up to 100 releases per UNIT3D page. QWB retries an oversized first response with smaller pages. It displays the first results and loads one more available page in the background from each tracker that used an ID and returned fewer than 100 usable results. The table page selector navigates the results already loaded. Use **More from** next to it to fetch further results from an individual tracker. The loaded count combines the results QWB has received and kept across trackers, before table filters.

**Find torrents** and **Find alternatives** sort across all releases. The type counters reflect the loaded results that match the other filters.

QWB displays the TMDB ID reported by UNIT3D or C411 in a sortable **TMDB** column. Select an ID in a row or enter it in **Filters** to keep only releases with that exact ID. Use **Columns** to choose which columns are visible. QWB remembers the selection per table, and the TMDB filter is available when its column is hidden.

Sort by **Priority** to compare releases on a 100-point scale. Select a score to see its breakdown. QWB assigns up to 36 points for the TRaSH release-group tier, 20 for the source, 20 for video codec and HDR formats, 12 for potential cross-seeds, and 12 for French and English subtitles.

QWB evaluates the HQ WEB, Blu-ray and Remux conditions, including the French groups, Sonarr WEB Scene, and FR Scene Groups. WEB Scene contributes 20 points and FR Scene Groups 19. The selected media type determines whether to use Radarr or Sonarr. For an unspecified type, a season or episode marker selects Sonarr. If the title provides no media type, QWB keeps a tier from either profile and takes the lower rank when both apply. The score breakdown shows the source profile. [TRaSH Guides snapshot source](https://github.com/TRaSH-Guides/Guides/tree/51ee0123f6375f2fcf4d2eaf87441bcce6cf08ae/docs/json)

- **Unwanted formats** reduce priority. A TRaSH score of −10,000 becomes −100 QWB points. When the media type is unknown, unwanted rules must match in both profiles.
- **Repack/Proper**, **Repack2**, and **Repack3** contribute +5, +6, and +7. Only the highest matching bonus applies.
- **Golden Rule** uses the x265 (no HDR/DV) variant. This lowers priority for 720p or 1080p x265/HEVC releases without HDR or Dolby Vision. QWB exempts remuxes and full discs.

The display is bounded to 0–100. Sorting uses the score before that limit, so repacks can still rank above an otherwise equivalent release at 100. When the breakdown shows an unwanted format, **Add stopped** remains available. [Radarr format groups](https://trash-guides.info/Guide-Sync/radarr-cf-groups/) · [Sonarr format groups](https://trash-guides.info/Guide-Sync/sonarr-cf-groups/) · [Golden Rule](https://trash-guides.info/Misc/x265-4k/)

Each other loaded tracker with a size and resolution match contributes 4 cross-seed points, up to three trackers. A reported French or English subtitle track contributes 6 points per language. The score updates when you load more results or fetch subtitle data with **MediaInfo**.

The **Add stopped** button displays **Already in qBittorrent** when the result's torrent hash exactly matches a torrent in qBittorrent. Select **Hide already in qBittorrent** to keep those results out of the table.

QWB uses type and resolution labels from UNIT3D when available. A WEB-DL or WEBRip marker in the release name takes precedence over a generic Encode label. QWB adapts the TRaSH Guides title rules for codec, HDR, Dolby Vision, and Blu-ray disc detection. [TRaSH custom formats](https://github.com/TRaSH-Guides/Guides/tree/51ee0123f6375f2fcf4d2eaf87441bcce6cf08ae/docs/json/radarr/cf)

When a MediaInfo or BDInfo report is available, the release row shows the audio track count and puts French and English subtitles first. Select the flag with the `+N` count to see the other languages. In a season pack or a multi-disc release, the report may describe only part of the torrent.

Select **MediaInfo** on a UNIT3D or C411 result to load its report when track information is unavailable in the search response. QWB makes one detail request for the selected release and reuses the summary while the search drawer is open. [UNIT3D torrent API](https://hdinnovations.github.io/UNIT3D/torrent_api.html#fetch-a-torrent) · [C411 MediaInfo client](https://git.c411.org/c411/c411-app/src/branch/main/lib/services/c411_api/torrent_detail_reader.dart#L68)

To find releases with incomplete tracker metadata, clear the IDs and submit a title search. **Cross-seed opportunities** identifies releases across different trackers that have the same recognized resolution and exact size. Use the MCP workflow to verify a candidate against a completed source torrent. [Verify a cross-seed](#verify-a-cross-seed)

## Add a release

Select **Add stopped** to add the torrent to qBittorrent without starting it. The result row shows progress and the drawer stays open. QWB keeps the torrent’s filenames and directory layout when setting the destination.

| Search started from | Destination |
| --- | --- |
| Show, season, or episode | The show folder as seen by qBittorrent |
| Movie or Watchlist movie | The movie root for a torrent with its own folder, or a subfolder named from the release |
| File or folder in **Files**, or **Find alternatives** | The destination calculated by the wand in **Set location**, using the added torrent’s metadata |
| File on a movie’s details page | The file’s parent folder |

## Verify a cross-seed

1. In MCP, call `qwb_list_cross_seed_sources` to find the completed torrent whose files you want to reuse. Pass its hash to `qwb_search_trackers` with a `cross-seed` target. [Connect an MCP client](./mcp.md)
2. Call `qwb_preview_torrent_add` with the candidate result ID. Review the proposed save path and the files that QWB will reuse.
3. Confirm the preview with `qwb_add_tracker_release`. QWB adds the torrent stopped and qBittorrent checks the files in place. QWB starts the torrent only after the full check passes. A candidate with failed verification stays stopped.

Open **Add history** from the menu to check the status of an add or recheck and see the available actions. A recheck continues if you close the drawer. [Track operations](./operations.md)
