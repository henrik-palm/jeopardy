# Container deployment

The image contains the frontend and backend. Docker Compose is the only runtime
dependency; no database, identity provider, or reverse proxy is needed for the
standalone setup. Run commands below from the repository root.

## Standalone (local or LAN)

```sh
cp .env.example .env
openssl rand -hex 32
# Put the generated value in HOST_PASSCODE in .env.
docker compose up -d --build
docker compose logs -f app
```

Open `http://localhost:3001`. Hosts enter the passcode when editing or hosting;
players open the `/buzz/ROOM` link without authentication. The projection page
also requires host authorization because it receives answers and media controls.
Set `PUBLIC_BASE_URL=http://YOUR_LAN_IP:3001` before starting to make generated
player links and QR codes work on phones. You can also change the join URL in the
host panel. Set `BIND_ADDRESS=127.0.0.1` for access only from this machine, or
change `APP_PORT` to use another host port. Use TLS through a reverse proxy for
internet access: passcodes travel with host requests.

## Existing Traefik and SSO

Use **docker-compose.traefik.yml instead of docker-compose.yml**. It starts the
same image without publishing a host port and joins an existing external Docker
network. It does not create or modify your reverse proxy or identity provider.

There are two hostnames pointing to the same app and shared game state:

| Address | Access |
| --- | --- |
| `https://jeopardy-admin.example.com/` | SSO for dashboard, editor, host panel, projection, REST API and host sockets |
| `https://jeopardy.example.com/buzz/ROOM` | Public player socket and buzzer; no login |
| `https://jeopardy.example.com/qr/ROOM` | Public join-code display |

The public hostname deliberately has no dashboard or board API. Open the
projection on the admin hostname and authenticate that browser too. Host-created
rooms automatically use the public hostname for player links and QR codes.
Public media URLs are accessible without login; do not upload private material.

1. Copy `.env.example` to `.env` if needed. Set **different** `ADMIN_HOST` and
   `PLAYER_HOST` values and point both DNS names at Traefik.
2. Generate `PROXY_AUTH_TOKEN` with `openssl rand -hex 32`. Keep it server-side;
   never use it as a player code or put it in frontend build variables. In this
   mode a host passcode cannot bypass SSO.
3. Match `TRAEFIK_NETWORK`, `TRAEFIK_ENTRYPOINT`, and `TRAEFIK_CERT_RESOLVER` to
   your proxy. Defaults are `traefik`, `websecure`, and `myresolver`.
4. Set `ADMIN_AUTH_MIDDLEWARES` to your existing middleware chain. The default
   `oauth2-errors@docker,forward-auth@docker` handles OAuth2 login redirects and
   session checks. These middlewares must reject unauthenticated requests and
   authorize only users allowed to host/edit games. A valid SSO account alone
   grants admin access unless your identity provider/proxy restricts it.
5. For OAuth2 Proxy, keep `OAUTH_SERVICE=forward-auth@docker` or set your existing
   Traefik service name. The `/oauth2/` router sends login/callback traffic there
   without authentication loops. Register
   `https://YOUR_ADMIN_HOST/oauth2/callback` with the OIDC client, allow the admin
   hostname in OAuth2 Proxy's redirect/whitelist settings, and ensure its secure
   session cookie is valid on that hostname. With another auth system, remove
   the `jeopardy-oauth` labels and use its login/callback routing instead.
6. Set `SSO_ISSUER` to the exact OIDC issuer URL. Configure the auth service to
   return `X-Auth-Request-User` containing a stable, unique subject (OIDC `sub`),
   plus optional `X-Auth-Request-Email` and `X-Auth-Request-Preferred-Username`.
   For OAuth2 Proxy, enable `--set-xauthrequest=true` and ensure the provider's
   user field is the stable subject, not an email address or display name.
   Add this label to your **existing forward-auth middleware** (adjust its name):

   ```yaml
   traefik.http.middlewares.forward-auth.forwardauth.authResponseHeaders: X-Auth-Request-User,X-Auth-Request-Email,X-Auth-Request-Preferred-Username
   ```

   The app requires both proxy proof and user identity, including on host socket
   connections. Missing identity is rejected. The supplied compose file clears
   client identity headers before SSO and strips them on the public router.
   Custom SSO providers must map verified identity to the same header names.
   Keep the issuer and subject mapping stable; changing either creates a new
   account. The shared `PROXY_AUTH_TOKEN` is not a user ID.
7. Start the deployment:

   ```sh
   docker compose -f docker-compose.traefik.yml config --quiet
   docker compose -f docker-compose.traefik.yml up -d --build
   docker compose -f docker-compose.traefik.yml logs -f app
   ```

Traefik authenticates every request on the admin hostname, then injects
`X-Jeopardy-Admin` with the server-side token. The public router always removes
that header. The backend checks it together with the verified user ID for board reads/writes
and for gaining host socket room membership. Each user sees their own boards and
any boards that other hosts have shared. A host can resume only their own rooms.
Player sockets remain open, but cannot create games, resume host
sessions, or forge host actions. Restrict access to the Docker API and proxy
network: container labels contain the token. Do not expose the app port directly
or add another router that injects the token without authentication. Use one
replica; game state lives in memory. SSO is checked when a socket connects;
existing host connections last until disconnected even if the SSO session expires.

The routing uses Traefik's [header middleware](https://doc.traefik.io/traefik/reference/routing-configuration/http/middlewares/headers/)
and [forward authentication](https://doc.traefik.io/traefik/reference/routing-configuration/http/middlewares/forwardauth/).
WebSocket upgrades and polling use the same protected or public router.

## Account ownership and legacy boards

The dashboard shows your own boards under **My boards** and boards that others
have shared under **Shared boards**. Boards start private. In the board editor,
the owner can enable **Allow all signed-in hosts to find, edit, and host this board**.
The owner can turn sharing off at any time and is the only person who can delete
the board. Collaborators can start their own game rooms from the board.

The dashboard also shows **My active games**.
The room list is fetched from the server, so owners can resume from another
browser/device. Running games remain in memory and disappear after a restart or
idle expiration. Anonymous player joining and public media delivery are unchanged.
Uploads can only be deleted by their owner; media URLs themselves remain public.
Standalone passcode mode uses one shared local account. It cannot access boards
already assigned to SSO identities.

Existing boards are not automatically given to the first person who signs in.
Back up the data volume, stop the app (this ends active games), and explicitly
assign all legacy/unowned boards and uploads to a designated account:

```sh
docker compose -f docker-compose.traefik.yml stop app
docker compose -f docker-compose.traefik.yml run --rm --no-deps app node dist/migrateOwners.js 'https://sso.example.com/realms/example' 'stable-user-subject'
docker compose -f docker-compose.traefik.yml up -d app
```

Build the updated image before running the migration. For Node.js deployments,
run `npm run build --prefix backend`, then from `backend/` run
`DATA_DIR=/absolute/path/to/data npm run migrate:owners -- 'issuer-url' 'subject'`.
Use the exact issuer configured in `SSO_ISSUER` and the value your auth proxy
provides in `X-Auth-Request-User`. The command assigns unowned/local resources
and preserves resources already owned by an SSO user. Re-running it is safe.
For separate owners of different legacy boards, migrate a selected copy of the
legacy data per account rather than assigning the entire volume at once.

## Data, upgrades and backup

Boards and uploads live in the named `jeopardy_data` volume at `/app/data`, and
survive container replacement. Active games live in memory and are lost on a
restart; upgrade between games. The image runs as the unprivileged `node` user
(UID 1000). An existing bind mount or older root-owned volume needs write access
for that UID before starting the new image.

Use the same Compose project name/directory to retain the same volume. When
switching between deployment files, stop the old service with `docker compose down`
(select the old file with `-f` if necessary), then start the new one. Never
use `down -v` unless you intend to delete all saved content.

To back up a consistent copy (standalone example; use `-f` for the proxy file):

```sh
docker compose stop app
docker compose run --rm -T --no-deps --user root --entrypoint tar app -czf - -C /app/data . > jeopardy-data.tar.gz
docker compose start app
```

To restore into an initialized volume while the app is stopped:

```sh
cat jeopardy-data.tar.gz | docker compose run --rm -T --no-deps --user root --entrypoint sh app -c 'tar -xzf - -C /app/data && chown -R node:node /app/data'
```

Restore into an empty volume for an exact replacement. Rebuild an upgrade with
`docker compose up -d --build` (include the proxy file's `-f` when using it).
Check `/api/health`, the container health status, and a real game after upgrades.

## Access checks after deployment

- In a private browser, the admin URL redirects to SSO. Verify an unauthorized
  account cannot sign in to the admin application.
- On a phone without an SSO session, scan the lobby QR, join, and buzz.
- The public `/`, `/editor/test`, `/host/test`, `/board/test`, `/api/boards`, and
  `/api/host-auth` paths must return Traefik 404s. Public `/api/health` returns 200.
- Public sockets attempting `host:create` or `host:join` receive an authentication
  error, including requests supplying a forged `X-Jeopardy-Admin` header.
- Confirm projection playback, uploads, scoring, and host refresh/reconnection
  through the authenticated hostname.
