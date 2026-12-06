# Secure QWB with Authelia

This example puts Caddy and Authelia in front of QWB on Docker or Unraid. Browser access to QWB, `/api/v2`, and `/api/library/v1` requires an Authelia session for a member of `qwb-admins` that satisfies `two_factor`. Only Caddy publishes ports. The exact `/mcp` path goes to QWB over the same HTTPS host and uses QWB’s dedicated bearer token. QWB keeps its qBittorrent API token server-side. [Authelia access policies](https://www.authelia.com/configuration/security/access-control/) · [Caddy integration](https://www.authelia.com/integration/proxies/caddy/)

Use the narrowest shared domain you control for the session cookie, for example `apps.example.net` for `qwb.apps.example.net` and `auth.apps.example.net`. Point both names at Caddy and use HTTPS trusted by the browser and the MCP client. The example uses Caddy’s automatic HTTPS. For a LAN-only deployment, you can add `tls internal` inside both site blocks and trust the Caddy root CA on your clients. [Authelia session domains](https://www.authelia.com/configuration/session/introduction/) · [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

## Docker Compose

Run the commands from the QWB repository root. Start with the protected [Compose example](../compose.authelia.example.yaml) and copy its deployment settings.

```sh
test -e deploy/authelia/.env || cp deploy/authelia/.env.example deploy/authelia/.env
install -d -m 700 deploy/authelia/data deploy/authelia/secrets
(
  umask 077
  test -e deploy/authelia/data/users_database.yml || cp deploy/authelia/users_database.example.yml deploy/authelia/data/users_database.yml
  for name in session storage; do
    file="deploy/authelia/secrets/$name"
    test -s "$file" || openssl rand -hex 32 > "$file"
  done
)
```

Set `QWB_DOMAIN`, `QWB_AUTH_DOMAIN`, and `QWB_AUTH_SESSION_DOMAIN` in `deploy/authelia/.env`. Set the host media paths there when they differ from `/tvshows` and `/movies`. The Compose file passes `https://<QWB_DOMAIN>` as `QWB_ORIGIN`, and loads QWB runtime settings from `tools/.env` by default. In that runtime file, set `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN`, and `QWB_LIBRARY_ENABLED=1` for the library. Generate a separate value for `QWB_MCP_HTTP_TOKEN` with `openssl rand -hex 32` if you use MCP.

Generate a password hash for the initial Authelia account. The command prompts for the password interactively.

```sh
docker run --rm -it authelia/authelia:4.39.28 authelia crypto hash generate argon2
```

In `deploy/authelia/data/users_database.yml`, paste the generated digest into `password`, set your email, and set `disabled: false` for `qwb-admin`. Keep the account in `qwb-admins`. Keep the Authelia data directory, including its SQLite database, and both secret files across updates. Then validate and start the protected stack.

```sh
docker compose --env-file deploy/authelia/.env -f compose.authelia.example.yaml config --quiet
docker compose --env-file deploy/authelia/.env -f compose.authelia.example.yaml run --rm --no-deps authelia authelia config validate --config /config/configuration.yml
docker compose --env-file deploy/authelia/.env -f compose.authelia.example.yaml up -d
```

When moving an existing QWB instance behind the proxy, keep its existing inventory volume and stop the old container before starting the replacement. Remove its old port mapping so clients reach QWB only through Caddy.

## Enroll a passkey

1. Open `https://<QWB_AUTH_DOMAIN>` and sign in with the initial password. In the Authelia portal, add a passkey from the security settings. Enter the identity verification code when prompted. The example’s filesystem notifier writes the code to `/config/notification.txt` for local administrator enrollment. Read it with `docker compose --env-file deploy/authelia/.env -f compose.authelia.example.yaml exec authelia cat /config/notification.txt`. Use [SMTP notifications](https://www.authelia.com/configuration/notifications/smtp/) for self-service or multiple users.
2. Save the passkey with an authenticator that verifies the user with a PIN or biometrics. After enrollment, sign out, open the QWB URL in a fresh browser session, and use **Sign in with a passkey**. Enroll a second passkey for recovery.

Authelia 4.39 normally counts a passkey login as one factor. The example requires discoverable WebAuthn credentials and user verification. It uses `experimental_enable_passkey_uv_two_factors: true` so an authenticator that reports successful PIN or biometric verification can satisfy `two_factor` without a password. Authelia marks that setting experimental and may replace it in a later release. The image is pinned. To use the supported password-plus-passkey flow, set the flag to `false` and keep `policy: two_factor`. [Authelia WebAuthn settings](https://www.authelia.com/configuration/second-factor/webauthn/) · [Passkey enrollment](https://www.authelia.com/docs/features/2fa/security-key/)

## Unraid container settings

You can run the same Compose file on Unraid. For containers managed through **Docker → Add Container**, create a user-defined bridge shared by Caddy, Authelia, and QWB.

```sh
docker network create qwb-proxy
```

Place the checked-in [`Caddyfile`](../deploy/authelia/Caddyfile) and [`configuration.yml`](../deploy/authelia/configuration.yml) under `/mnt/user/appdata/qwb-auth/`. Make the `data` and `secrets` subdirectories private and follow the same steps to prepare `data/users_database.yml`, `secrets/session`, and `secrets/storage`. The host paths in the table are relative to `/mnt/user/appdata`. Use the following container names so the Caddy upstreams resolve on the shared bridge. [Unraid Docker settings](https://docs.unraid.net/unraid-os/using-unraid-to/run-docker-containers/managing-and-customizing-containers/)

| Container on `qwb-proxy` | Image | Host ports and storage |
| --- | --- | --- |
| `caddy` | `caddy:2.11.9-alpine` | Publish `80/tcp` and `443/tcp`. Mount `qwb-auth/Caddyfile` at `/etc/caddy/Caddyfile` read-only, and persist `/data` and `/config` in separate appdata directories. |
| `authelia` | `authelia/authelia:4.39.28` | Leave host ports unpublished. Mount `qwb-auth/data` at `/config` read/write, `qwb-auth/configuration.yml` at `/config/configuration.yml` read-only, and `qwb-auth/secrets` at `/secrets` read-only. |
| `qwb` | `ghcr.io/jlm-n/qwb:<release-tag>` | Leave host ports unpublished. Mount the persistent `/data` and media shares using the [QWB Unraid settings](docker.md#unraid). |

Set these variables in the container templates.

| Container | Environment variables |
| --- | --- |
| `caddy` | `QWB_DOMAIN`, `QWB_AUTH_DOMAIN` |
| `authelia` | `QWB_DOMAIN`, `QWB_AUTH_DOMAIN`, `QWB_AUTH_SESSION_DOMAIN`, `X_AUTHELIA_CONFIG_FILTERS=template`, `UMASK=077`, `AUTHELIA_SESSION_SECRET_FILE=/secrets/session`, `AUTHELIA_STORAGE_ENCRYPTION_KEY_FILE=/secrets/storage` |
| `qwb` | `QWB_ORIGIN=https://<QWB_DOMAIN>`, `QBITTORRENT_INSTANCE_URL`, `QBITTORRENT_API_TOKEN`, `QWB_LIBRARY_ENABLED=1` for the library, `QWB_MCP_HTTP_TOKEN` for MCP |

For `authelia`, set **Post Arguments** to `authelia --config /config/configuration.yml` in Advanced View. This starts Authelia with the mounted configuration and leaves ownership of the bind mounts intact. Read enrollment notifications as an administrator with `docker exec authelia cat /config/notification.txt`.

If the Unraid management UI already uses ports 80 or 443, give Caddy a dedicated LAN IP with routing to its upstreams, or apply the equivalent forward-auth rules in your existing HTTPS reverse proxy. Keep the Unraid management UI on your administrative network.

## Check access

- In a private browser window, visit QWB and confirm Authelia requests sign-in. Direct unauthenticated requests to `/api/v2/sync/maindata` and `/api/library/v1/status` must also be refused or redirected to Authelia. After passkey sign-in as a `qwb-admins` member, both APIs should respond through QWB.
- With MCP enabled, `https://<QWB_DOMAIN>/mcp` must return `401` without a valid token. An MCP client configured with `Authorization: Bearer <QWB_MCP_HTTP_TOKEN>` should list the tools without an Authelia browser session. With MCP disabled, the path returns `404`. [MCP client configuration](mcp.md#streamable-http)
- The standalone mode uses qBittorrent’s native login and session. Install QWB in the alternate WebUI’s `private/` directory and keep qBittorrent’s native login assets in `public/`. [Alternate qBittorrent WebUI setup](../README.md#use-qwb-as-an-alternate-qbittorrent-webui)
