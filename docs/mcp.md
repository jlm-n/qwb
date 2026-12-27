# QWB MCP server

QWB v1.3.0 provides native MCP tools for qBittorrent, the Library, trackers, and add jobs. Streamable HTTP uses the running QWB server and authenticates with a dedicated bearer token. Stdio launches `qwb mcp` with direct access to the configured qBittorrent connection and Library database.

## Connect a client

Configure the qBittorrent connection for torrent tools. Set `QWB_LIBRARY_ENABLED=1` to also use metadata, files, tracker search, and watchlist tools. [Docker and Unraid setup](docker.md)

### Streamable HTTP

Generate a dedicated token with `openssl rand -hex 32`. Set `QWB_MCP_HTTP_TOKEN` in `qwb.conf` or the server environment and restart QWB. An empty token disables the HTTP endpoint. The token grants access to the MCP tool catalog, including write tools, independently of browser sessions.

Set your client's transport to **Streamable HTTP**. For a direct loopback connection with the default QWB origin, use `http://localhost:15173/mcp`. Supply `Authorization: Bearer <QWB_MCP_HTTP_TOKEN>` on each request. The endpoint is stateless and accepts POST requests on the QWB web port.

For private network clients, use an HTTPS reverse proxy and set `QWB_ORIGIN` to its exact HTTPS address. Add the proxy IP or CIDR to `QWB_GO_TRUSTED_PROXIES` and the private client subnets to `QWB_GO_MCP_NETWORKS`. Preserve `Host` and `Authorization` and forward the client IP and HTTPS scheme in `X-Forwarded-For` and `X-Forwarded-Proto`. [Proxy and MCP configuration](docker.md#connect-a-remote-mcp-client)

Clients vary in how they store remote server configuration. For a client that accepts `mcpServers` with `type`, `url`, and `headers`, use this example and replace the URL and token placeholder.

```json
{
  "mcpServers": {
    "qwb": {
      "type": "http",
      "url": "https://qwb.example.net/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_QWB_MCP_HTTP_TOKEN"
      }
    }
  }
}
```

The request host must match `QWB_ORIGIN`. If the client sends an `Origin` header, it must match `QWB_ORIGIN` exactly.

### Stdio

Configure a local stdio client to launch the QWB Go binary with the `mcp` subcommand. Give it a `qwb.conf` with the qBittorrent connection and any Library settings it needs. The local process uses its own filesystem permissions and configuration. It requires no browser session or HTTP token.

```json
{
  "mcpServers": {
    "qwb": {
      "command": "/absolute/path/to/qwb",
      "args": ["mcp"],
      "env": {
        "QWB_CONFIG_PATH": "/absolute/path/to/qwb.conf"
      }
    }
  }
}
```

To run stdio in Docker, use `docker` as the command and `exec -i QWB qwb-entrypoint qwb mcp` as its arguments. Replace `QWB` with the container name. The entrypoint uses the same UID and GID as the service. When the web server is running, use Streamable HTTP to share its active jobs and tracker search state.

## Tool workflows

| Task | Start with |
| --- | --- |
| Inspect qBittorrent | `qwb_summarize_torrents`, `qwb_list_torrents`, `qwb_get_torrent` |
| Inspect files and trackers | `qwb_list_torrent_files`, `qwb_list_torrent_trackers`, `qwb_list_library_files`, `qwb_list_library_folder_children` |
| Find missing media | `qwb_list_media_titles`, `qwb_list_media_episodes`, `qwb_library_calendar` |
| Review or correct metadata | `qwb_get_media_match_candidates`, `qwb_match_media_title`, `qwb_match_movie_from_trackers` |
| Search configured trackers and add a release | `qwb_search_trackers`, `qwb_preview_torrent_add`, `qwb_add_tracker_release` |
| Find and verify a cross-seed | `qwb_list_cross_seed_sources`, then tracker search with the source hash, preview, and add |
| Review upcoming movies | `qwb_list_movie_watchlist`, `qwb_search_watchlist_movies` |
| Check and refresh the saved inventory | `qwb_library_status`, `qwb_refresh_library`, `qwb_refresh_media_title` |

MCP clients discover all available tools and their input schemas when they connect. List tools that return large inventories support pagination. Use titles and aggregate counts to narrow a query, then use the returned QWB key or torrent hash for details.

Pass `source: "movies"` or `source: "tvshows"` to `qwb_refresh_library` to scan one filesystem root. Use `source: "filesystem"` to scan both roots. `qwb_library_status` reports each root's refresh state.

Use `source: "tvdb"` for TV show metadata or `source: "tmdb"` for movie and watchlist metadata. `qwb_library_status` reports each provider's refresh state.

Pass the matched show’s QWB key to `qwb_get_tvdb_languages` and `qwb_set_tvdb_language` to manage its language. Use `null` for the original language. For `qwb_refresh_media_title` with `source: "metadata"`, pass a `season` number to refresh only that TV season. Use `0` for Specials.

To check an unmatched movie against its existing torrent, pass its QWB media key to `qwb_match_movie_from_trackers`. To look for a missing episode, use `qwb_list_media_episodes` to get its episode ID, then call `qwb_search_trackers` with the episode target. Release and continuation IDs come from that search. For movies, pass the release ID directly to `qwb_add_tracker_release` to add it stopped. Episode releases also support a preview. Cross-seeds require the preview flow and a file recheck. The add-history tools report progress and available recovery actions.

File and folder deletion uses the existing preview and confirmation IDs. Movie and TV show deletion can also preview associated torrent entries. Torrent controls operate on explicit hashes.
