# QWB and qui compared

**qui provides more tools for day-to-day qBittorrent administration. QWB connects the release you're looking for with its torrent and the files on disk.** This comparison uses qui v1.39.0 and the features available in QWB today. [qui v1.39.0 release notes](https://getqui.com/release-notes/v1.39.0/)

## Compare features

| Area | qui | QWB |
| --- | --- | --- |
| Daily torrent management | Virtualized table, server-sent events, display profiles, saved filter views, and cards on mobile. [Torrent management](https://getqui.com/docs/features/torrent-management/) · [Dashboard](https://getqui.com/docs/features/dashboard/) | Paginated table, saved sort order, regular expression search, status counts, copy grouping, and batch renaming with file mapping between torrents. [Torrents](./torrents.md) |
| Media library | Orphan scan for download paths and MediaInfo and BDInfo reports for torrents. [Orphan scan](https://getqui.com/docs/features/orphan-scan/) · [Media reports](https://getqui.com/docs/features/torrent-management/) | Movie and TV inventory linked to torrents, TMDB and TVDB records, missing episodes, calendar, and Watchlist. MediaInfo indexes tracks and HDR formats across the library. QWB plots Dolby Vision and HDR10+ metadata. [Media library](./library.md) |
| Search | Searches configurable indexers, with source status, partial results, and retries. [Search](https://getqui.com/docs/features/search/) | UNIT3D, C411, and AnimeZ connectors. Search by title, provider ID, season, or episode and filter by release attributes. The selected movie, show, or file determines the download path. [Tracker search](./search.md) |
| Cross-seed | Searches after a download completes, via RSS, or via autobrr. Reuses files directly or through hardlinks or reflinks. Supports season pack matching and run history. [Cross-seed](https://getqui.com/docs/features/cross-seed/overview/) | On-demand search with path and size checks. Adds candidates stopped, rechecks in qBittorrent, and starts them after verification succeeds. History persists across restarts. [Verify a cross-seed](./search.md#verify-a-cross-seed) |
| Automation | Conditions and actions, previews, notifications, and an activity log. [Automations](https://getqui.com/docs/features/automations/) | Scheduled inventory and metadata refreshes, plus tracking for torrent additions. [Configuration](./configuration.md) |
| Instances and backups | Multiple instances, a per-client proxy, and scheduled backups and restores for torrent metadata. Downloaded data is backed up separately. [Instances](https://getqui.com/docs/features/instance-settings/) · [Backups](https://getqui.com/docs/features/backups/) | One configured instance per installation. The library and account SQLite databases live on the data volume, which an administrator can back up. [Operations](./operations.md) |
| Sign-in and MCP | Optional OIDC and MCP keys with permissions and per-instance restrictions. [OIDC](https://getqui.com/docs/configuration/oidc/) · [MCP](https://getqui.com/docs/features/mcp/) | Administrator sign-in, invitation-based enrollment, and passkeys. MCP over stdio or token-authenticated Streamable HTTP includes library, Watchlist, and search tools. [Installation](./install.md) · [MCP](./mcp.md) |

A file marked **Unassociated** in QWB may intentionally be kept outside a torrent. A disk space audit deserves a dedicated workflow that checks paths again and accounts for hardlinks before proposing deletion. [Orphan scan in qui](https://getqui.com/docs/features/orphan-scan/)

## Interface improvements to prioritize

1. **Keep filters visible and reusable.** Show active filters below the search bar, with individual remove buttons and a clear-all action. Offer saved views with their own sort order, density, and columns. Start with **Torrents** and **Files**, where people most often return to the same selections. On mobile, make all filters available in one panel. [Filters and profiles in qui](https://getqui.com/docs/features/dashboard/)
2. **Report each tracker's outcome in Find torrents.** Show which criterion each tracker used and whether it succeeded. Useful labels include “IMDb”, “title fallback”, “rate limited”, and “no results”. Retry a failed source from the same drawer while keeping the sort order, filters, and existing results. QWB already exposes search criteria and pagination per source. [Search in qui](https://getqui.com/docs/features/search/) · [Search in QWB](./search.md)
3. **Make torrent details easy to read on phones.** Use a compact list with name, status, tracker, and progress. Open details in a full-screen panel and restore the selection when the user returns. Keep the resizable split view on desktop. [Mobile details in qui](https://getqui.com/release-notes/v1.35.0/)
4. **Bring operation status into one place.** Build on **Add history** to show pending and failed downloads, rechecks, and moves. Link each operation to its release, torrent, and affected file. In **Find torrents**, indicate which candidates match by size and which cross-seeds have passed a recheck. [Cross-seed outcomes in qui](https://getqui.com/release-notes/v1.39.0/)

## Feature proposals

| Proposal | Starting point |
| --- | --- |
| Generic Torznab indexers | Add Prowlarr or Jackett indexers alongside the existing connectors. Read their capabilities and show which identifier filters each supports. C411 already uses Torznab through a dedicated connector. [Current configuration](./configuration.md) |
| Cross-seed suggestions | When a download finishes, suggest matches from selected trackers. Let the user approve each addition from a queue and reuse the existing recheck. Measure successful matches and failures before considering rule-based automatic adds. [Triggers in qui](https://getqui.com/docs/features/cross-seed/overview/) |
| Disk space audit | List unassociated, unverified, or stale files and distinguish apparent size from reclaimable space. Show any still-linked copies before deletion and check again when the user confirms. [Orphan scan in qui](https://getqui.com/docs/features/orphan-scan/) |
| Scoped MCP access | Add named tokens for read and write operations, with revocation and an activity log per token. Allow a client to connect with deletion disabled. [MCP permissions in qui](https://getqui.com/docs/features/mcp/) |
| App backup and multiple instances | Start with a verifiable export of QWB data and the configuration needed to restore it. If multiple clients become necessary, record the instance ID in links, inventory records, history, and jobs before adding an instance selector. [Backups in qui](https://getqui.com/docs/features/backups/) |

## Performance and packaging

qui embeds its compiled React frontend in a Go binary. Table virtualization and server-sent updates are independent choices that QWB can adopt with its current backend. Measure memory use, filter latency, and scrolling with a collection of 6,000 or more torrents. Trial virtualization in a dedicated view and verify keyboard selection, navigation, and grouping. qui's published performance numbers reflect its own benchmarks. [Embedded frontend](https://github.com/autobrr/qui/blob/v1.39.0/web/build.go) · [Table virtualization](https://github.com/autobrr/qui/blob/v1.39.0/web/src/hooks/torrent-table/useTorrentTableVirtualization.ts) · [Benchmark release notes](https://getqui.com/release-notes/v1.39.0/)

Start with **saved views, mobile filters, and per-tracker status in Find torrents**. These changes build on existing screens and improve everyday workflows ahead of any data model change or backend port.
