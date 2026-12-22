# Monitor qBittorrent

Open **QWB → qBittorrent → Monitoring**. The page shows the current upload and download rates, torrent status counts, errors, disk capacity, and unassociated media files. Monitoring also works with the media library disabled.

## Live data and history

QWB polls qBittorrent with its incremental `rid` cursor. By default it polls once per second while clients use the qBittorrent proxy and once per minute after 30 seconds without an authenticated proxy request. An API request wakes the poller. Monitoring reads the cached data at either cadence. Browsers and other clients using `/api/v2/sync/maindata` share the server’s snapshot. QWB tracks each client’s cursor and sends a full snapshot when it can no longer replay the previous changes. [Configure polling](./configuration.md#qbittorrent-polling)

| History series | What a bucket measures |
| --- | --- |
| Transfer volume | Bytes downloaded and uploaded by qBittorrent. QWB uses counter changes and records each measured interval in the bucket of the later sample. Longer idle intervals give fewer points at minute granularity. |
| Download and upload speed | Separate charts show the minimum, average, and maximum client-wide rate in bytes per second. The average uses every observed rate in the bucket. A single observed rate supplies all three values, and earlier history without rate samples stays blank. |
| Torrent counts | The number of torrents in each qBittorrent state at the last successful sample in that bucket. Each cross-seeded copy is a separate torrent. |
| Torrent errors | The number of distinct torrents with an error or missing-files state, or with a tracker or announce error at the last successful sample. Tracker warnings are excluded. |

Select **Minute** for the last 24 hours, **Hour** for the last seven days, or **Day** for the last 60 days. Each resolution has its own retention window, including the current partial bucket. Hourly and daily summaries remain available after their minute samples expire. Use **Torrent status** to chart an individual qBittorrent state. History uses UTC, and gaps indicate periods without a successful sample. Keep `monitoring.sqlite` on your data volume across upgrades. [Backup and restore](./operations.md#back-up-data)

## Storage and unassociated files

**Storage** shows filesystem capacity, used space, and available space for configured paths. Select a mount in **Storage history** to see how its usage changed over the selected period. To add a download share or another disk, mount it inside QWB and add it to `QWB_MONITORING_MOUNTS`. Multiple paths on one filesystem can report the same capacity. [Configure monitoring mounts](./configuration.md#monitoring-mounts)

**Unassociated files** totals the visible file sizes in the saved media inventory where QWB has established that no torrent is linked. Files with unknown or stale evidence are excluded from the count. If the inventory is incomplete or overdue, the card marks the result as last known or unknown. Opening Monitoring uses the inventory already saved in SQLite. Use the Library **Refresh** menu when you want to update the file or torrent inventory. [Library refreshes](./library.md)

## Storage tiering preview

With the Library enabled, open **Storage tiering** from Monitoring or the QWB menu. Set `QWB_STORAGE_PREVIEW_VOLUMES` to a JSON array with at least one source and one target. Supply `id`, `label`, `role` (`source` or `target`), and `path` (an exact mount point inside QWB) for every volume. Direct volumes also need `torrentPath`, a path in qBittorrent's namespace. Mount the directories read-only in QWB. Targets default to a 200 GiB reserve and accept a custom `reserveBytes`. Give datasets that share a capacity budget the same optional `capacityGroup`.

```json
[
  {"id":"ssd","label":"Cache SSD","role":"source","path":"/preview/cache","torrentPath":"/incoming","reserveBytes":0},
  {"id":"disk1","label":"Disk 1","role":"target","path":"/preview/disk1","torrentPath":"/archive/disk1","reserveBytes":214748364800}
]
```

The preview estimates reclaimable bytes and candidate disks from saved torrent manifests, Library file associations, and direct volume capacity. Shared payloads, stale or incomplete inventory, missing indexed file evidence, and insufficient destination capacity can block a proposal. Unknown bytes describe payloads listed by the saved torrents whose file evidence is missing. A dedicated ingest directory outside the indexed Library may leave ordinary files in that category even with a path mapping. **Reload preview** reads the existing inventory again. The preview performs no Library scans, qBittorrent requests, or moves. A proposed disk describes available capacity in QWB. The qBittorrent mount and final file paths remain to be verified before any future move.

### Unraid media shares on cache and array

Keep the existing `/mnt/user/movies` → `/movies` and `/mnt/user/tvshows` → `/tvshows` Library mappings. qBittorrent can continue to report completed torrents under the same logical paths. QWB checks physical cache residency per saved file, since a path under either merged share can be on an HDD or SSD. An exclusive `/downloads` share for incomplete data can keep its existing setup. [Unraid user shares](https://docs.unraid.net/unraid-os/using-unraid-to/manage-storage/shares/)

Add only the selected direct volume roots as read-only QWB mounts. This example uses both SSD pools and one possible HDD destination.

| Host path | QWB path | Mode |
| --- | --- | --- |
| `/mnt/cache` | `/preview/cache` | Read-only |
| `/mnt/cache-ssd` | `/preview/cache-ssd` | Read-only |
| `/mnt/disk16` | `/preview/disk16` | Read-only |

For each Unraid source, provide its branch name as `unraidDevice` in place of `torrentPath`. Mount the entire selected pool at the configured path so the `movies` and `tvshows` subdirectories remain visible. Set `QWB_STORAGE_PREVIEW_VOLUMES` to this JSON, using only volumes that you have mounted. `/archive/disk16` is a proposed qBittorrent path used by the simulation.

```json
[
  {"id":"cache","label":"Cache","role":"source","path":"/preview/cache","unraidDevice":"cache","reserveBytes":0},
  {"id":"cache-ssd","label":"Cache SSD","role":"source","path":"/preview/cache-ssd","unraidDevice":"cache-ssd","reserveBytes":0},
  {"id":"disk16","label":"Disk 16","role":"target","path":"/preview/disk16","torrentPath":"/archive/disk16"}
]
```

The QWB image includes `getfattr`. It checks exact indexed paths on the configured SSD pools first and reads `system.LOCATION` from the merged view for SSD candidates. A location such as `disk5` reports an HDD copy. Missing, conflicting, mixed-volume, or unverified placement stays out of the reclaimable estimate. The bounded metadata checks leave the inventory and qBittorrent unchanged. [Lime Technology's Mover path resolution](https://forums.unraid.net/topic/140892-vm-mapped-network-drive-smb-with-open-files-being-corrupted-when-mover-runs/)

### Test with the saved inventory

Keep the existing `/data` mount and Library path settings so QWB can load the inventory. To pause scheduled file, torrent inventory, and provider refreshes while testing, set these variables on the QWB container.

```dotenv
QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0
QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS=0
QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS=0
QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS=0
QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS=0
```

If the test needs QWB's torrent activity limited to browsing, let existing **Add history** jobs finish before restarting. QWB resumes pending jobs at startup. Open **Storage tiering**, where **Reload preview** reads the saved inventory and repeats the storage checks. Use the timestamps and blocker reasons to see whether the saved data can support a proposal.
