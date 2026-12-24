# Deploying Warren

Warren runs as three processes: PostgreSQL, the web server and the background worker.
The repository has one Dockerfile with a target for each of the two app images, and a
Compose file that runs all three on one machine.

## Running it

On a machine with Docker:

```sh
# Settings, in a file outside the repository, readable only by you.
cat > ~/warren.env <<'VARS'
POSTGRES_PASSWORD=...           # openssl rand -base64 24
AUTH_SECRET=...                 # openssl rand -base64 32
TOKEN_ENCRYPTION_KEY=...        # openssl rand -base64 32
APP_URL=https://warren.example.com
# Mail: warning emails, password resets. Required to let strangers make accounts.
# RESEND_API_KEY=...
# MAIL_FROM=Warren <hello@example.com>
# ALLOW_SIGN_UP=true
VARS
chmod 600 ~/warren.env

docker compose --env-file ~/warren.env -f docker-compose.prod.yml up -d --build
curl http://127.0.0.1:3000/api/health      # {"ok":true,"database":"ok"}
```

Pass the settings with `--env-file` (or export them in the shell). Compose also reads a
file named `.env` beside the Compose file on its own, so do not run this from a
development checkout whose `.env` holds development values.

The worker brings the database schema up to date each time it starts. The images hold
only what runs the app, not the maintenance scripts, so create the first user from a
checkout of the repository with `DATABASE_URL` and `AUTH_SECRET` set to the production
values: `pnpm user:create you@example.com`. The database port is not published, so run
it on the same machine through a temporary port mapping or an SSH tunnel.

## Settings

Checked when the web server and the worker start (`apps/web/src/server/env.ts`). A
missing or malformed one stops the process with a message naming it; the message never
includes a value.

| Name | Needed by | Rule |
| --- | --- | --- |
| `DATABASE_URL` | web, worker | `postgres://...`. Compose builds it from `POSTGRES_PASSWORD` |
| `AUTH_SECRET` | web | At least 32 characters. Changing it signs everyone out |
| `APP_URL` | web, worker | The address people use, and where the links in emails point. Must be `https://` in production, except `http://localhost` for a trial on the machine itself |
| `TOKEN_ENCRYPTION_KEY` | worker; web when a provider is set up | 32 random bytes in base64 |
| `TRUST_PROXY` | web | Must be `true` in production, behind a proxy that appends to `X-Forwarded-For` (see below). Only an `APP_URL` on the machine itself (`localhost`, `127.0.0.1`, `[::1]`) may leave it off. Compose sets `true` |
| `ALLOW_SIGN_UP` | web | `false` turns the sign-up page off; accounts are then made with `pnpm user:create`. Compose sets `false`. With it on, a public instance is open registration: anyone who can reach the address can make an account |
| `RESEND_API_KEY`, `MAIL_FROM` | web, worker | Mail through Resend: address confirmation and password resets from the web server, warning emails from the worker. `MAIL_FROM` is an address on a domain verified there. Both are required in production while sign-up is on. Without them and with sign-up off, no mail is sent, so nobody can reset a forgotten password by email and no warning is emailed; the worker says so once as it starts |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `PLAID_REDIRECT_URI` | web, worker | Optional. Without them the bank connect button is hidden |
| `SNAPTRADE_CLIENT_ID`, `SNAPTRADE_CONSUMER_KEY` | web, worker | Optional. Without them the brokerage connect button is hidden |

No setting is baked into an image: `.dockerignore` keeps every `.env` file out of the
build.

## Behind a TLS-terminating proxy

The web container publishes port 3000 on `127.0.0.1` only. Put a proxy that holds the
certificate in front of it (Caddy, nginx, a cloud load balancer) and forward to
`127.0.0.1:3000`. Then:

- Set `APP_URL` to the `https://` address. The server then sends
  `Strict-Transport-Security`, and sign-in cookies are marked `Secure`.
- Pass the `Host` header through unchanged.
- Make sure the proxy appends the client's address to `X-Forwarded-For` (Caddy does,
  and nginx with `$proxy_add_x_forwarded_for`), and keep `TRUST_PROXY=true`.

### TRUST_PROXY

Requests without a session, webhooks and the health check are rate-limited by the
address they came from. The app cannot see the network connection, only headers, and
any client can write `X-Forwarded-For` itself. So:

- `TRUST_PROXY=false` (the app's default outside Compose): the header is ignored and
  every caller without a session shares one allowance. Nobody can dodge a limit, but one
  caller can use up the allowance for everyone signed out (sign-in, five a minute), for
  webhooks and for the health check. So the web server will not start in production
  with it off, unless `APP_URL` is on the machine itself.
- `TRUST_PROXY=true`: the last entry in `X-Forwarded-For`, the one your proxy wrote, is
  the address. This assumes exactly one proxy. Behind two (a CDN in front of a load
  balancer) the last entry is the CDN's, and everyone shares its allowance. Never set it
  when the app is reachable directly: anyone could then pick their own address.

Signed-in users are limited by account and are not affected by this setting.

## Webhooks

Plaid is told the webhook address when a connection is made:
`APP_URL/api/v1/webhooks/plaid`. Set `APP_URL/api/v1/webhooks/snaptrade` in
SnapTrade's dashboard. Both must be reachable from the internet over https. A webhook
whose signature does not verify is refused, and a genuine one only asks the worker to
fetch again.

## Health check

`GET /api/health` answers `{"ok":true,"database":"ok"}` with 200, or
`{"ok":false,"database":"unreachable"}` with 503 when the database does not answer
within two seconds. It says nothing else, needs no session and is limited to 60 calls a
minute per address. The web image's Docker health check uses it.

## Rate limits

Counts are kept in the web server's memory. That is correct for one web container,
which is what the Compose file runs. With two or more, each keeps its own counts (so
the real limit is multiplied) and a restart forgets them. Running several needs a
shared store first; see `apps/web/src/server/api/ratelimit.ts`.

## Backups

The data is in the `warren_pgdata_prod` volume. Back it up with `pg_dump` on a schedule
and keep copies off the machine:

```sh
docker compose --env-file ~/warren.env -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U warren -d warren --format=custom > warren-$(date +%F).dump
```

Restore into an empty database with `pg_restore -U warren -d warren --clean`. Test a
restore before you need one.

A dump holds everyone's transactions in clear text; only provider tokens are encrypted.
Store dumps encrypted, and keep `TOKEN_ENCRYPTION_KEY` somewhere separate from them: a
backup and its key together are as good as the live database. A managed PostgreSQL with
automatic backups and point-in-time recovery is a better choice than this once there is
more than one user.

## Rotating TOKEN_ENCRYPTION_KEY

Not supported yet. Every provider token is sealed with the one key, and there is no
tool that re-encrypts stored tokens under a new one, nor a way to hold two keys at
once. Changing the key makes every stored token unreadable: each connection then fails
to sync and must be signed into again from the Accounts page.

So, today: if the key may have leaked, change it, restart the web server and the
worker, and reconnect every bank and brokerage (disconnecting also revokes the old
token at the provider). Planned rotation without reconnecting would need a key id
stored with each token and a re-encryption script.

`AUTH_SECRET` can be changed at any time; everyone is signed out.

## Measuring the funnel

Warren counts how far people get, in its own database and nowhere else. Each person has
at most one row per step in the `funnel_steps` table, written the first time they reach
it:

| Step | Recorded when |
| --- | --- |
| `signed_up` | An account is made on the sign-up page. Users made with `pnpm user:create`, the demo seed or the browser tests are not counted |
| `email_confirmed` | The link in the confirmation email is opened |
| `first_account` | The first account is added, typed in or brought in by a connection |
| `enough_history` | Home's projection holds at least 60 days of history on the spending accounts |
| `first_answer` | Home says covered or short, rather than asking for an account or for more history |

A row holds the user id, the step and when it was reached. Deleting a user deletes their
rows, and each person's own rows are in their data export. Migration 0006 filled in
`signed_up`, `email_confirmed` and `first_account` for everyone already there, from the
user and account rows; the other two are recorded the next time each person opens Home.

To read it, run this from a checkout with `DATABASE_URL` set to the database (on the
production machine, through a temporary port mapping or an SSH tunnel, as for
`pnpm user:create`):

```sh
pnpm funnel               # people who signed up in each of the last 8 weeks
pnpm funnel --weeks 12
```

For each sign-up week (ISO weeks, from Monday, UTC) it prints how many signed up, how
many of them have reached each later step and what share that is, and the median time
from signing up to the first answer. It prints no address, id or name, and changes
nothing, the schema included. Addresses ending in `@warren.test` (the demo, browser tests
and screenshots) are left out.

For people who signed up before 0006, `first_answer` is dated at their first visit to
Home after the upgrade, so those weeks' median time to an answer reads long.

## What this setup does not do

- It does not obtain certificates or run the TLS proxy.
- It runs one copy of each process (see Rate limits).
- It does not ship logs or alerts anywhere; read them with `docker compose logs`.
- The web server can start answering before the worker has finished migrating the
  schema on a first start or an upgrade. Requests in those seconds fail and succeed on
  retry.
