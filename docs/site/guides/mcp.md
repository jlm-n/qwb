# Connect an MCP client

QWB’s MCP server lets an assistant inspect qBittorrent and the Library, search for releases, and call management tools. It uses the connection and settings of the running QWB server. Torrent tools work with the Library disabled. File, metadata, tracker search, and Watchlist tools require the Library. [Configuration](./configuration.md)

## Enable access

1. Start QWB from a local installation, Docker, or Unraid. [Installation](./install.md)
2. Generate a dedicated token with `openssl rand -hex 32`. Set `QWB_MCP_HTTP_TOKEN` on the server and restart the process or recreate the container. The HTTP endpoint stays disabled while this variable is empty.
3. Configure the client with **Streamable HTTP** or **stdio**. Both use the same token and server endpoint. MCP access is independent of your browser session. [MCP transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## Streamable HTTP

With the default port, the local endpoint is `http://127.0.0.1:5173/mcp`. It accepts `POST` requests with an `Authorization: Bearer …` header. For remote access, use the HTTPS address of QWB and forward the header through your reverse proxy. If the client sends an `Origin` header, it must match `QWB_ORIGIN` exactly.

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

The stdio process forwards calls to QWB’s HTTP endpoint. Start QWB with the server token configured before connecting the client. Use the Node.js version pinned in `.node-version`.

```json
{
  "mcpServers": {
    "qwb": {
      "command": "node",
      "args": ["/path/to/qwb/server/mcp/index.ts"],
      "env": {
        "QWB_MCP_URL": "http://127.0.0.1:5173",
        "QWB_MCP_BEARER_TOKEN": "YOUR_QWB_MCP_HTTP_TOKEN"
      }
    }
  }
}
```

`QWB_MCP_URL` is the server’s base address. The script appends `/mcp`, also reads `tools/.env`, and falls back to `QWB_MCP_HTTP_TOKEN` when `QWB_MCP_BEARER_TOKEN` is unset. You can run `pnpm --silent mcp` locally with the repository root as the working directory. To run the relay in a container named `qwb`, configure `docker` as the command and `exec -i qwb node /app/server/mcp/index.ts` as its arguments.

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

Share the token only with clients you want to grant those permissions. To disable access, unset `QWB_MCP_HTTP_TOKEN` and restart QWB.
