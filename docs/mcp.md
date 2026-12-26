# QWB MCP server

The MCP server uses the same QWB server as the web UI. QWB supplies the qBittorrent credentials and owns the library database, tracker configuration, and add jobs. The same tools are available over stdio and Streamable HTTP. Both use a dedicated MCP token. [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/)

## Connect a client

Start QWB with `pnpm proxy`, `pnpm serve`, or Docker. Enable the library in QWB to use metadata, files, tracker search, and watchlist tools. Torrent tools use the proxy’s qBittorrent connection independently of the library.

### Streamable HTTP

Generate a dedicated token with `openssl rand -hex 32`. Set `QWB_MCP_HTTP_TOKEN` to that value in the QWB server environment, or add it to the Docker container variables. Restart QWB or recreate the container to apply it. Leaving the variable unset disables the HTTP endpoint. [Docker and Unraid setup](docker.md#connect-a-remote-mcp-client)

Set your client's transport to **Streamable HTTP** and enter `http://127.0.0.1:5173/mcp` for a local instance, or use the reachable QWB hostname and published port. Supply `Authorization: Bearer <QWB_MCP_HTTP_TOKEN>` on each request. The endpoint is stateless and accepts POST requests on the existing QWB port.

For remote access, use `https://<QWB_HOSTNAME>/mcp` behind your [HTTPS reverse proxy](docker.md#secure-browser-access). Forward the `Authorization` header to QWB. The MCP client authenticates with its token independently of the QWB browser session.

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

If the client sends an `Origin` header, it must match `QWB_ORIGIN`. This defaults to `http://localhost:5173` on the default port. Set the exact browser origin, such as `https://qwb.example.net`, for a deployment behind a proxy.

### Stdio

In a client that accepts `mcpServers` configuration, register a stdio server with this command. Replace `/absolute/path/to/qwb` with your checkout path and use the project's pinned Node.js version.

```json
{
  "mcpServers": {
    "qwb": {
      "command": "node",
      "args": ["/absolute/path/to/qwb/server/mcp/index.ts"],
      "env": {
        "QWB_MCP_URL": "http://127.0.0.1:5173",
        "QWB_MCP_BEARER_TOKEN": "YOUR_QWB_MCP_HTTP_TOKEN"
      }
    }
  }
}
```

Stdio forwards tool calls to the running QWB server's `/mcp` endpoint. `QWB_MCP_URL` defaults to loopback with `QWB_PORT`, or port `5173`. The process also reads `tools/.env` from the checkout. It sends `QWB_MCP_BEARER_TOKEN` when set and otherwise uses `QWB_MCP_HTTP_TOKEN`. Run `pnpm --silent mcp` from the checkout when your client lets you set the working directory.

For QWB in Docker, use `docker` as the command and `exec -i qwb node /app/server/mcp/index.ts` as its arguments. Substitute your container name for `qwb`.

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
