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
