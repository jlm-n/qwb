# Connect an MCP client

QWB’s native MCP server lets an assistant inspect qBittorrent and the Library, search for releases, and call management tools. Torrent tools use the configured qBittorrent connection. File, metadata, tracker search, and Watchlist tools require the Library. [Configuration](./configuration.md)

## Streamable HTTP

Start QWB, generate a dedicated token with `openssl rand -hex 32`, then set `QWB_MCP_HTTP_TOKEN` in `qwb.conf` or the server environment and restart QWB. The endpoint stays disabled while the token is empty. Configure the client with **Streamable HTTP** and supply an `Authorization: Bearer …` header. This token is independent of your browser session. [Installation](./install.md) · [MCP transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

For direct loopback access with the default origin, use `http://localhost:15173/mcp`. For private network clients, use an HTTPS reverse proxy. Set `QWB_ORIGIN` to the exact HTTPS address, add the proxy IP or CIDR to `QWB_GO_TRUSTED_PROXIES`, and list the allowed private client subnets in `QWB_GO_MCP_NETWORKS`. Forward `Host`, `Authorization`, `X-Forwarded-For`, and `X-Forwarded-Proto`. The request host and any `Origin` header must match the configured origin. [Network access and first sign-in](./install.md#network-access-and-first-sign-in)

For a client that accepts `mcpServers`, `type`, `url`, and `headers`, replace the example address and token placeholder with your own values.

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

## Stdio

Stdio runs the QWB Go binary directly with its qBittorrent and Library configuration. A local stdio process uses its own filesystem permissions and requires no HTTP token or browser session.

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

To run stdio in Docker, configure `docker` as the command and `exec -i QWB qwb-entrypoint qwb mcp` as its arguments. Replace `QWB` with the container name. Use Streamable HTTP to share the running web server’s active jobs and tracker search state.

## Choose a tool

| Task | Start with |
| --- | --- |
| Count torrents or summarize a selection | `qwb_summarize_torrents` |
| Inspect torrents, files, and trackers | `qwb_list_torrents`, `qwb_get_torrent`, `qwb_list_torrent_files`, `qwb_list_torrent_trackers` |
| Inspect the inventory or find missing episodes | `qwb_list_library_files`, `qwb_list_media_titles`, `qwb_list_media_episodes` |
| Check source health and last refresh times | `qwb_library_status` |
| Find a release or a cross-seed | `qwb_search_trackers`, `qwb_list_cross_seed_sources` |
| Track an add | `qwb_list_torrent_add_jobs`, `qwb_get_torrent_add_job` |

The client discovers tool schemas when it connects. List tools return pages for large collections. Use the QWB keys and IDs returned by the tools in later calls. To refresh one source, pass a value such as `torrents`, `movies`, `tvshows`, `tmdb`, or `tvdb` as the `source` to `qwb_refresh_library`. [Refresh the inventory](./operations.md)

Use the show key with `qwb_get_tvdb_languages` and `qwb_set_tvdb_language`. For `qwb_refresh_media_title` with `source: "metadata"`, pass `season` to refresh only that season. Use `0` for Specials.

## Search and verify a release

To find a release of an episode, list the show’s episodes with `qwb_list_media_episodes`. Pass the QWB show key and the episode ID to `qwb_search_trackers` in an `episode` target. Use an ID returned by that query with `qwb_continue_tracker_search` to fetch the next page.

A `release` selection in `qwb_add_tracker_release` adds a compatible release stopped in qBittorrent. A cross-seed requires a `preview` selection. Use the hash of a completed source torrent to find candidates, then call `qwb_preview_torrent_add` with the result ID. Review the destination and warnings, confirm the preview with `qwb_add_tracker_release`, and track the job until it reports the file verification result. [Search for torrents](./search.md)

## Token scope

The MCP token grants access to the server’s inspection and write tools. Read-only and destructive annotations provide information to the client. QWB applies the same token to the entire tool catalog.

- Torrent commands target explicit hashes. `qwb_control_torrents` starts, stops, rechecks, or reannounces torrents. The category and tag tools update those labels.
- `qwb_remove_torrents` removes qBittorrent entries and keeps downloaded files.
- To delete Library files, call `qwb_preview_library_deletion` and pass its preview ID to `qwb_confirm_library_deletion`. Removing a title along with its files or linked torrents uses the corresponding media preview and confirmation tools.

Share the token only with clients you want to grant those permissions. To disable HTTP access, clear `QWB_MCP_HTTP_TOKEN` from `qwb.conf` and the server environment, then restart QWB.
