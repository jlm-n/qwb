#!/bin/sh
set -eu
umask 077

valid_id() {
    case "$1" in
        ''|*[!0-9]*) return 1 ;;
    esac
    [ "$1" -le 4294967294 ] 2>/dev/null
}

uid=${PUID-1000}
gid=${PGID-1000}
if ! valid_id "$uid" || [ "$uid" -eq 0 ]; then
    echo 'PUID must be a nonzero numeric user ID.' >&2
    exit 1
fi
if ! valid_id "$gid"; then
    echo 'PGID must be a numeric group ID.' >&2
    exit 1
fi

set_data_owner() {
    if [ "$(stat -c '%u:%g' -- "$1")" != "$uid:$gid" ]; then
        chown --no-dereference -- "$uid:$gid" "$1"
    fi
}

if [ "$(id -u)" -eq 0 ]; then
    set_data_owner /data
    # Update existing SQLite files in the dedicated data directory.
    for database in \
        "${QWB_GO_AUTH_DATABASE:-/data/auth-go.sqlite}" \
        "${QWB_LIBRARY_DATABASE:-/data/inventory.sqlite}" \
        "${QWB_MONITORING_DATABASE:-/data/monitoring.sqlite}" \
        "${QWB_YOUTUBE_DATABASE:-/data/youtube.sqlite}" \
        "${QWB_PATREON_DATABASE:-/data/patreon.sqlite}"; do
        [ "$(dirname -- "$database")" = /data ] || continue
        for path in "$database" "$database-wal" "$database-shm" "$database-journal"; do
            if [ -f "$path" ] && [ ! -L "$path" ]; then
                set_data_owner "$path"
            fi
        done
    done
    exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs -- "$@"
fi

# Docker can also start the image directly with --user.
if { [ "${PUID+x}" = x ] && [ "$(id -u)" -ne "$uid" ]; } ||
    { [ "${PGID+x}" = x ] && [ "$(id -g)" -ne "$gid" ]; }; then
    echo 'The container user must match the configured PUID and PGID.' >&2
    exit 1
fi
exec "$@"
