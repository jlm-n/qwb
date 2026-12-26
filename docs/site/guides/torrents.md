# Manage torrents

Open **Torrents** from the QWB logo menu to control the qBittorrent instance configured on the server. Torrent management is available with the media library disabled. Finding alternatives, verifying additions, and inspecting files with MediaInfo require the library server.

## Search, filter, and select

- **Search torrents** searches by torrent name or hash. Enter a name with spaces, or use `+` between terms that must all match. You can also search by an exact, full hash.
- Prefix a search with `/` to use a regular expression. For example, `/^hannibal[ .]s01/i` finds names starting with “Hannibal” followed by a space or period and “S01”. Regex search also checks the hash and is case-insensitive by default.
- Combine **Status**, **Trackers**, **Tags**, and **Categories**. Status counts cover the full qBittorrent instance. **Active** includes transfers, checks, metadata retrieval, and moves. The tracker alerts filter distinguishes errors from warnings.
- Click a column header to sort. At the bottom of the table, choose **Rows per page**. **Auto** sizes the page to the available height. QWB remembers the sort order and page size in the browser. When you change pages, it records the page number in the URL.
- Click a row to select it and **Shift-click** to select a range in display order. Expand copies before selecting them. The footer shows how many torrents you selected and how many match the current filters.

**Group copies** collapses completed torrents with the same name and a compatible size into one expandable row. Each copy has its own hash and tracker. Expand the group to act on an individual copy. A torrent link in the library opens that exact copy in **Torrents**.

## Add a torrent

1. Click **Add New** in the toolbar to open **Add a new torrent**.
2. On the **File** tab, choose one or more `.torrent` files. On **Magnets/URLs**, paste one link per line.
3. Set the category, tags, or **Save files to location** as needed. Enter the path as qBittorrent sees it. Use **Start torrents** to start the new torrents immediately.
4. Click **Add torrent(s)**.

Manual additions also support automatic torrent management, content layout, queue priority, transfer limits, and sharing limits by ratio or time.

To check the destination for a manual addition, use **Verify the save path** when available. Choose one `.torrent` file, enter an absolute path, and click **Review file add**. Review the destination and file list, then click **Confirm add**. This option applies the save path, content layout, and start setting. Use the direct add flow to apply the other settings in the form.

## Work with selected torrents

Right-click a row or open **Torrent actions**. The menu provides these actions.

| Action | Effect |
|---|---|
| **Start**, **Force start**, **Stop** | Resume, force start, or stop the selected torrents. |
| **Move to top**, **Move up**, **Move down**, **Move to bottom** | Change their order in the qBittorrent queue. |
| **Set location** | Move the data to **New location**. The **Normalize location** wand suggests a path based on the torrent name. Check the path before confirming. |
| **Rename**, **Set tags** | Change a torrent's display name or update tags on the selection. |
| **Re-check**, **Re-announce** | Verify local data or request a new announce to the trackers. |
| **Remove**, **Remove w. Files** | Remove the entries from qBittorrent. The second option also deletes their data. Check the names in the confirmation, especially when torrents share files. |
| **Export** | Download the selected row's `.torrent` file. |
| **Find alternatives** | Open tracker search for one torrent. QWB fills in the title, year, and any season or episode numbers it can identify. Click **Search** when ready. |

**Rename** and **Export** act on a single torrent. Use **Content** to rename files within a torrent.

## Inspect torrent details

Turn on **Show bottom panel**, then select a torrent. Drag the divider to resize the pane.

- **General** shows torrent properties and piece status.
- **Trackers** shows trackers and their responses. When the qBittorrent comment contains the matching UNIT3D release link, click the tracker chip to open that release.
- **Peers** lists connected peers and transfer information.
- **Content** shows files and their priorities. Change file priority or rename an item. Use **MediaInfo** on a completed video file when QWB has read access to it. See [Inspect a video file](./library.md#inspect-a-video-file) for HDR plots.

Under **Settings**, use **App Settings** to choose visible columns and refresh intervals, and **QBittorrent Settings** to edit the client's preferences. The **Refresh** icon toggles automatic refresh. With automatic refresh off, the **Refresh** button fetches updates on demand.

## Batch rename files

1. Open **Content** and select the files to rename. With an empty selection, **Batch rename** applies to all files.
2. In **Regex replace**, fill in **Regex pattern** and **Replacement**. For example, `^(.*)\.S(\d+)E(\d+)\.mkv$` with `$1 - $2x$3.mkv` renames `Hannibal.S01E02.mkv` to `Hannibal - 01x02.mkv`. Use `$<name>` for a named capture or add flags with syntax such as `/old/gi`.
3. Review the proposed names and paths, then confirm. QWB renames each file within its current directory and verifies the new path before moving to the next file. An error stops the batch. Earlier renames are already applied.

### Copy names from another torrent

In **Batch rename**, open **Copy from torrent** and choose the source torrent. Under **Match files by**, choose **File size** for exact byte sizes, **File index** for qBittorrent's file order, **Similar filename** for name matching, or **Manual** to pick each pair. QWB leaves ambiguous matches unmapped. You can fix or skip each mapping before clicking **Copy filenames**. The new name applies within the destination file's current folder.

To compare releases across trackers, choose **Find alternatives** and enable **Cross-seed opportunities**. Use MCP to verify and seed a candidate against the existing data. [Verify a cross-seed](./search.md#verify-a-cross-seed)
