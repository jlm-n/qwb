# Operate and troubleshoot QWB

## Update the container

1. Record your current image tag and make a backup while QWB is stopped. Keep the `/data` volume, path mappings, `QWB_ORIGIN`, and any MCP token.
2. With Compose, update `QWB_IMAGE` in the project’s `.env` file and run the commands below. With Unraid, stop `qwb`, open **Docker → qwb → Edit**, and update **Repository**. Keep the `/data` mount pointing to the existing appdata and apply the change.
3. Run `qwb health` in the container, sign in with an existing Go account, open **Torrents**, and verify that the existing library data is available. If MCP is enabled, test a client with its current token. For the first update from 1.2.x, finish any pending additions before stopping the old container, then follow the [Go enrollment steps](./install.md#network-access-and-first-sign-in).

```bash
docker compose -f compose.example.yaml pull qwb
docker compose -f compose.example.yaml up -d qwb
docker compose -f compose.example.yaml ps qwb
docker compose -f compose.example.yaml logs --tail=80 qwb
```

An update can change the SQLite schema. To roll back after a migration, run the earlier image with a **restored copy of the pre-update backup**. Keep the current volume available in case you need it again.

## Back up data

| What to save | Contents |
| --- | --- |
| `/data/auth-go.sqlite` | Go accounts, registered passkey credential IDs, and authentication data. Passkeys remain in users’ authenticators or password managers. |
| `/data/inventory.sqlite` | Local inventory, torrent links, metadata and matches, watchlists, MediaInfo tags, and add history. This database exists once the library has been initialized. |
| `/data/monitoring.sqlite` | qBittorrent transfer and status history, including mount samples. |
| `/data/youtube.sqlite` | YouTube sources, settings, archive IDs, and verification history if enabled. |
| Configuration and secrets | Image tag, Compose file or Unraid template, `qwb.conf`, environment variables, and proxy settings. Keep credentials and tokens in a private backup. For rollback to 1.2.x, retain the legacy `auth.sqlite` and `BETTER_AUTH_SECRET`. |

QWB uses SQLite in WAL mode. Stop QWB and any other process that can write to the databases, then archive the data directory, including any remaining `-wal` and `-shm` files. Copying only the `.sqlite` files while QWB is running can lose recent transactions recorded in the WAL. For an online backup, use SQLite’s `.backup` command on each database. Each command creates a snapshot at a separate point in time. [SQLite WAL](https://www.sqlite.org/wal.html) · [SQLite Backup API](https://www.sqlite.org/backup.html)

On **Unraid**, stop the container. This example assumes `/mnt/user/appdata/qwb` is QWB’s dedicated data directory and that the archive is stored outside it. Adjust both paths for your installation.

```bash
umask 077
backup_dir=/mnt/user/backups/qwb
mkdir -p "$backup_dir"
archive="$backup_dir/qwb-data-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$archive" -C /mnt/user/appdata/qwb .
tar -tzf "$archive"
```

If you use the **named volume** from the Compose example, inspect the stopped container to find the volume’s actual name. Mount that volume read-only in a temporary container. If you use a host directory instead, run the Unraid `tar` command against that directory.

```bash
docker compose -f compose.example.yaml stop qwb
qwb_container=$(docker compose -f compose.example.yaml ps --all --quiet qwb)
qwb_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$qwb_container")
umask 077
mkdir -p "$HOME/qwb-backups"
archive="$HOME/qwb-backups/qwb-data-$(date +%Y%m%d-%H%M%S).tar.gz"
test -n "$qwb_volume" && docker run --rm \
  --mount "type=volume,source=$qwb_volume,target=/data,readonly" \
  alpine:3 tar -czf - -C /data . > "$archive"
tar -tzf "$archive"
```

Check that the archive lists the expected databases before restarting QWB. If you put a database outside `/data`, back up its directory while QWB is stopped. Back up your media and qBittorrent data separately. QWB’s add history tracks operations QWB started. qBittorrent manages the active torrent list, settings, and torrent state.

## Restore and verify

Stop QWB. Restore into an empty directory or volume and keep the previous volume. Use the archive, image, and secrets from the same deployment.

On **Unraid**, extract the archive to a new, empty appdata directory, then update the host path for the `/data` mount in the template. In both examples, set `archive` to the path of the backup file you want to restore.

```bash
restore_dir=/mnt/user/appdata/qwb-restore
install -d -m 0700 "$restore_dir"
test -z "$(ls -A "$restore_dir")" && tar -xzf "$archive" -C "$restore_dir"
```

With **Compose**, restore into a new volume named `qwb-restore`. Then edit the `qwb-data` definition in the `volumes` section of your Compose file. Add `external: true` and `name: qwb-restore` at the same indentation level under that entry.

```bash
docker volume create qwb-restore
docker run --rm -i --mount type=volume,source=qwb-restore,target=/data \
  alpine:3 sh -c 'test -z "$(ls -A /data)" && tar -xzf - -C /data' < "$archive"
```

Restore the database paths, `PUID`, `PGID`, qBittorrent credentials, MCP token and exact origin. To verify the restored inventory without scanning the media folders, disable automatic refreshes before startup. Check that you can sign in and that the watchlist and existing matches are present, then restore your usual intervals. [Refresh interval variables](./configuration.md#refresh-intervals)

If `sqlite3` is available, check a copy extracted to a test directory with `sqlite3 /path/to/auth-go.sqlite 'PRAGMA integrity_check;'`. Repeat for `inventory.sqlite`, `monitoring.sqlite` and `youtube.sqlite` if present. Expect `ok` for each database. A full test also verifies that an existing user can sign in on the same origin and that the library data remains accessible. Run one QWB container at a time against a given data volume.

## Status and logs

In the library, open **Refresh** to see when each source last refreshed, whether the data is stale, and which actions you can trigger manually. Running refreshes show progress. File, torrent, and MediaInfo refreshes show counts when the total is known. The age warning appears once the time since the last successful refresh exceeds twice the configured interval for that source. With automatic refresh disabled, QWB keeps saved data without an age warning. Failed or incomplete refreshes can still raise a warning immediately.

**Refresh movie files** and **Refresh TV show files** scan their respective roots. **Refresh torrent state** updates links from the saved inventory. **Refresh TMDB metadata**, **Refresh TVDB metadata**, and **Scan MediaInfo** also use the existing inventory without rescanning the directory tree. To check a single title after a change on disk, refresh its files from the title page.

In Unraid, open **Docker → qwb → Logs**. From the command line, use `docker logs --tail=100 qwb` if your container is named `qwb`. To follow the Compose service, use `docker compose -f compose.example.yaml logs -f --tail=100 qwb`. Library logs show scan phases, which roots failed, and file associations. Search logs show the tracker, criteria, result count, and elapsed time. Open **Add history** to track an added torrent or resume verification.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| HTTP `403` or **Could not check your QWB session** | Open the exact address set in `QWB_ORIGIN`. Verify the scheme, hostname, port, and `Host` header forwarded by the proxy. After changing the origin, sign in at the new address. |
| Passkey or invitation unavailable on the LAN | Use the configured HTTPS origin or `http://localhost` on the machine running QWB. Sign out of any active session before opening an invitation. |
| Administrator cannot sign in after changing the initial account variables | Check `QWB_GO_AUTH_DATABASE` and sign in with the existing passkey. For a lost passkey, use `qwb recover YOUR_USERNAME` with the server configuration. |
| Torrents list does not load | Verify the WebUI address from the container, the port, the qBittorrent version, and its API token. `/healthz` checks the QWB server’s availability only. |
| Files are missing or marked unknown | Check the mounts, read and traversal permissions, any marker files, and the paths used by qBittorrent. Check when files and torrents were last refreshed. |
| Metadata or tracker results are missing | Check the provider configuration first. In **Find torrents**, review the selected trackers and the criteria shown under **Advanced search**. |
| Container fails to restart after a migration | Check its logs. Verify that `/data` is writable and accessible to `PUID`/`PGID`. When rolling back to an older image, restore a copy of the pre-migration backup. |
| MCP returns `404`, `401`, or `403` | `404` can indicate that MCP is disabled or that the proxy does not route `/mcp`. For `401`, check the token and forwarding of `Authorization`. If the client sends `Origin`, it must match `QWB_ORIGIN` to avoid `403`. |

[Search troubleshooting](./search.md) · [MCP connections](./mcp.md) · [Install QWB](./install.md)
