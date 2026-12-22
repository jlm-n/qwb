# A lightweight alternative to the *arr stack

QWB combines torrent management, movie and TV tracking, and release search in **one self-hosted service**. A setup for these workflows runs **two services**, QWB and qBittorrent. A comparable *arr setup runs qBittorrent with Radarr, Sonarr, and Prowlarr. QWB is designed for setups where you choose which release to add.

## What QWB brings together

| Task | With QWB | In the *arr stack |
| --- | --- | --- |
| Movies | Local inventory, TMDB metadata, a watchlist, and release search from a movie page. | Radarr monitors movies, manages acquisition, and can automatically find releases that meet your preferences. [Radarr](https://github.com/Radarr/Radarr) |
| TV shows | TVDB metadata, an airing calendar, missing episode tracking, and search by episode, season, or series. | Sonarr monitors episodes and can automate downloads, imports, and upgrades. [Sonarr](https://github.com/Sonarr/Sonarr) |
| Indexers | Direct searches through UNIT3D, C411, and AnimeZ connectors. Filter releases and select trackers from the same screen. | Prowlarr manages and syncs torrent and Usenet indexers across applications. [Prowlarr](https://wiki.servarr.com/prowlarr) |
| Downloads | qBittorrent management, stopped adds to the chosen folder, links to files, cross-seed rechecks, and add history. | Radarr and Sonarr send downloads to a compatible client and track their import. [Radarr](https://github.com/Radarr/Radarr) · [Sonarr](https://github.com/Sonarr/Sonarr) |

QWB suits setups where you want to **spot missing media, compare releases, and pick what to add**. The inventory and metadata can refresh automatically. Quality profiles, automatic upgrades, PVR import workflows, and access to a wide range of Usenet indexers are reasons to choose the *arr services. [Search in QWB](./search.md) · [QWB Library](./library.md) · [Prowlarr](https://wiki.servarr.com/prowlarr)

## Deployment footprint

The interface, Library, tracker search, and MCP run in the same QWB container. A minimal installation removes the need to run three separate management services and their background tasks. File scans, search, MediaInfo, and HDR analysis still use storage, CPU, and network resources. Actual usage depends on the size of the inventory and how often the jobs run.

To compare deployments on the same server, measure memory and CPU at idle, during an inventory scan, and during a search. Include qBittorrent in both setups and use the same mounts and data. [Docker stats command](https://docs.docker.com/reference/cli/docker/container/stats/)

[Install QWB on Docker or Unraid](./install.md) · [Set refresh intervals](./configuration.md#refresh-intervals)
