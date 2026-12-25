# Warren

[![CI](https://github.com/paradox048/Warren/actions/workflows/ci.yml/badge.svg)](https://github.com/paradox048/Warren/actions/workflows/ci.yml)

A personal finance tracker for Canadians that answers one question banks answer badly:
**am I covered until payday, and what is spare after everything I am already committed to?**

Warren connects bank, credit card and brokerage accounts, finds recurring charges, pay
deposits and regular savings on its own, and turns them into one plain statement with the
sum behind it. Nothing needs to be categorised or maintained by hand.

> Status: early development. See the [implementation plan](docs/plans/2026-12-09-warren-phase-1-plan.md)
> for what is built so far.

![Home: everything is covered until the next pay, with the sum behind it](docs/screenshots/home.png)

Every name and figure in these pictures is made up; they come from the demo household
(`pnpm demo`) and are retaken with `pnpm --filter @warren/web screenshots`.

| When a bank connection breaks                                                                                | On a phone                                                   |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| ![Accounts offering to sign in again or import a statement](docs/screenshots/accounts-broken-connection.png) | ![Home at phone width](docs/screenshots/home-phone.png)      |
| **Recurring charges Warren found on its own**                                                                | **Settings: password, two-step sign-in, devices, your data** |
| ![Recurring](docs/screenshots/recurring.png)                                                                 | ![Settings](docs/screenshots/settings.png)                   |

## Why it exists

- Trackers such as Monarch are built for the United States. Canadian banks and
  brokerages (CIBC, Questrade, Wealthsimple) and registered accounts (TFSA, RRSP, FHSA)
  are the main case here.
- Most trackers lead with a budget that needs constant upkeep. Warren leads with money
  left until payday, worked out from the data.
- When a bank connection breaks, Warren offers a statement import on the spot, so the
  data keeps flowing.

## How it is built

A TypeScript monorepo.

| Path                 | Purpose                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`      | Shared types and the pure domain logic: recurring detection, transfer pairing, cash-flow projection, net worth. No database, no network. |
| `packages/providers` | One adapter per data source (Plaid, SnapTrade, statement import, manual) behind a single interface.                                      |
| `packages/db`        | PostgreSQL schema, migrations and query functions (Drizzle).                                                                             |
| `apps/web`           | Next.js app: pages, the `/api/v1` HTTP API, the sync engine and background jobs.                                                         |
| `apps/mobile`        | Reserved for the Expo app.                                                                                                               |

`core` depends on nothing else in the repo; `providers` and `db` depend only on `core`.
ESLint enforces this.

The reasoning behind every choice is in the
[engineering design](docs/engineering-design.md). The feature rules are in the
[Phase 1 spec](docs/specs/2026-12-09-warren-phase-1-design.md).

## Running it

Requirements: 64-bit Node.js 22.12 or later, pnpm 12, Docker.

```sh
pnpm install
cp .env.example .env      # then fill in the blank values
pnpm db:up                # PostgreSQL in Docker, on port 5433
pnpm dev                  # http://localhost:3000
```

To look around without connecting anything, run the demo. It starts the database,
creates the demo household (every name and figure in it is made up) and starts the app;
sign in with `DEMO_EMAIL` and `DEMO_PASSWORD` from `.env`:

```sh
pnpm demo
pnpm --filter @warren/web worker       # optional, in a second terminal: background syncs and exchange rates
```

To make your own account, open `/sign-up` and confirm your address from the email it
sends. In development, with no mail keys set, that email (link included) is printed in
the server console. Set `ALLOW_SIGN_UP=false` to close sign-up; accounts are then made
only with `pnpm --filter @warren/web user:create you@example.com`. In production, sign-up
needs `RESEND_API_KEY` and `MAIL_FROM` to send mail, and the production Compose file
keeps it off unless you set `ALLOW_SIGN_UP=true` (see docs/deploy.md).

Checks:

```sh
pnpm check                             # types, lint, tests and a production build
pnpm --filter @warren/web e2e          # the browser journey; needs the database running
```

With provider keys in `.env`, three trial scripts exercise the adapters against the real
services. Each makes a throwaway connection or user and removes it again:

```sh
pnpm --filter @warren/web try:plaid        # the Plaid adapter against Plaid's sandbox; writes nothing to the database
pnpm --filter @warren/web try:plaid-sync   # the whole pipeline on sandbox data: sync into the database, detection, projection
pnpm --filter @warren/web try:snaptrade    # SnapTrade request signing and user registration
```

The two Plaid scripts refuse to run unless `PLAID_ENV` is `sandbox`.

To run it on a server, see [docs/deploy.md](docs/deploy.md): Docker images for the web
server and the worker, a Compose file with PostgreSQL, the settings each needs, running
behind a TLS proxy, and backups. `GET /api/health` reports whether the app is up and
can reach its database, and nothing else.

## What works today

| Area                                                        | State                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home, Recurring, Transactions, Accounts, Net worth          | Built, on statement import and hand-entered accounts                                                                                                                                                                                                                   |
| Statement import (CIBC CSV, OFX and QFX)                    | Built. Importing the same file twice adds nothing                                                                                                                                                                                                                      |
| Recurring and transfer detection, projection, kept, what-if | Built and tested against hand-worked examples                                                                                                                                                                                                                          |
| Plaid (banks and cards)                                     | Adapter, connect flow and verified webhooks are written and unit-tested. The adapter and the whole pipeline (sync into the database, detection, projection) have been run against Plaid's sandbox with `try:plaid` and `try:plaid-sync`. No real bank is connected yet |
| SnapTrade (brokerages)                                      | Written and unit-tested. Request signing and user registration are confirmed against the live service with `try:snaptrade`. Accounts, holdings and cash have not yet been fetched from a real brokerage                                                                |
| Accounts and security                                       | Sign-up with a confirmed address, password reset, two-step sign-in, a security log, data export and account deletion                                                                                                                                                   |
| Warning emails                                              | A shortfall, a connection that needs signing in again, a charge after cancelling or a possible duplicate is emailed within five minutes. Checked every morning even with no new data                                                                                   |
| Funnel counting                                             | `pnpm funnel` shows how many people reach each step, from Warren's own database                                                                                                                                                                                        |
| iPhone app                                                  | Not started. The API it will use is the one the web app already uses                                                                                                                                                                                                   |

With no provider keys in `.env`, the connect buttons are hidden and Warren runs on
imported statements alone.

## Security

Warren has read-only access to institutions and never sees bank passwords: you sign in
on the institution's own page. Provider tokens are encrypted at rest and never sent to
the browser or written to a log. A webhook is acted on only after its signature is
verified, and all it can do is ask Warren to fetch again. Every API route checks the
session first and every query is scoped to the signed-in user.

Every API route is also rate-limited (by account, or by address for callers without a
session) and refuses a change sent from another site. Error answers never include an
error's own text, and API answers are never cached. Every response carries a
Content-Security-Policy and the usual hardening headers, and Strict-Transport-Security
when the app is served over https. The web server and the worker refuse to start when a
required setting is missing or malformed. CI fails on known high-severity advisories in
production dependencies.

[SECURITY.md](SECURITY.md) says how to report a problem and what the design does and
does not protect against. No real financial data is stored in this repository; all
fixtures are synthetic.
