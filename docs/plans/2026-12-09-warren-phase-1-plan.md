# Warren: Phase 1 implementation plan

Date: 2026-12-09
Implements: [Phase 1 spec](../specs/2026-12-09-warren-phase-1-design.md)
Background: [engineering design](../engineering-design.md)

## How to read this plan

Work is split into eleven milestones, M0 to M10. Each ends in something that runs and is
committed. Within a milestone, tasks are in build order, and every task that
contains logic is written test-first: write the failing test, make it pass,
commit.

The order is chosen so that the valuable, risk-free part (the pure core) is
finished and tested before any outside service is involved:

```
M0 scaffold ─ M1 core: money, types
              ├ M2 core: transfers + recurring detector
              ├ M3 core: cash-flow projection + net worth
              M4 database ─ M5 sync engine + import + manual
                            ├ M6 sign-in + API
                            │   ├ M7 web interface
                            │   ├ M8 Plaid (CIBC)
                            │   └ M9 SnapTrade (Questrade)
                            M10 real accounts, hardening, done
```

M1 to M3 need no database, no network and no accounts with anyone. M8 and M9
are the first points that need provider keys.

## What the founder must do

These steps need a person and cannot be done by the coding agent.

| When | Action |
|---|---|
| Before M8 | Create a Plaid developer account, note the sandbox keys, and request the trial plan for real data |
| Before M9 | Create a SnapTrade developer account and note the client id and consumer key |
| Before M8 | Install a tunnelling tool (for example cloudflared or ngrok) for webhooks and redirects |
| M10 | Connect real CIBC and Questrade accounts through the app and compare its figures with the institutions' own |

Keys go into `.env` by hand. They are never pasted into chat or committed.

## Tooling and versions

Checked on this machine and against the npm registry on 2026-12-09.

| Tool | State |
|---|---|
| Node.js | 22.23.5 installed |
| Docker | 29.8.2 installed |
| pnpm | not installed; M0 enables it through Corepack |

| Package | Latest at time of writing |
|---|---|
| typescript | 7.0.2. Not used: pinned at 6.0.3, because typescript-eslint does not support 7.0 yet |
| next | 16.5.1 |
| react | 19.3.1 |
| zod | 4.6.7 |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 |
| postgres (driver) | 4.3.0 |
| better-auth | 1.7.30 |
| pg-boss | 12.41.0 (needs Node 22.12 or later) |
| @tanstack/react-query | 5.108.7 |
| tailwindcss | 4.3.5 |
| recharts | 3.11.3. Not installed: charts are hand-built SVG (`apps/web/src/lib/chart.ts`) |
| vitest | 5.1.2 |
| @playwright/test | 1.65.2 |
| plaid | 52.0.0. Not installed: Plaid is called over plain HTTPS (engineering design, decision 46) |
| react-plaid-link | 5.0.0. Not installed |
| snaptrade-typescript-sdk | 13.4.22. Not installed: SnapTrade is called over plain HTTPS |

Exact versions are pinned in `package.json` when each package is first added.

The commands that exist, from the `package.json` files:

| Command | What it does |
|---|---|
| `pnpm dev`, `pnpm build` | The web app, in development or as a production build |
| `pnpm test`, `pnpm typecheck`, `pnpm lint` | Run in every package |
| `pnpm check` | Types, lint, tests, then a production build |
| `pnpm format`, `pnpm format:check` | Prettier |
| `pnpm db:up`, `pnpm db:down` | PostgreSQL in Docker |
| `pnpm worker` | The background worker. It applies database migrations when it starts |
| `pnpm user:create <email>` | Creates a user |
| `pnpm demo:seed` | Creates the synthetic demo household. It also applies migrations |
| `pnpm --filter @warren/web e2e` | The Playwright journey |
| `pnpm --filter @warren/web try:plaid`, `try:plaid-sync`, `try:snaptrade` | Trial scripts against Plaid's sandbox and the live SnapTrade service |

`pnpm demo` starts the database, seeds the demo household and runs the app. There is
no `pnpm db:migrate` or `pnpm test:integration`, and no
`seed.ts`. Where a milestone below names one of them, a note gives the real
command.

**Rule for every milestone:** several of these are newer major versions than
the design doc's reasoning was based on. Before using a library's API, read
its current documentation rather than relying on memory. If a library has
changed in a way that undermines a design decision, stop and record it in the
engineering design's decision log before continuing.

## Conventions

- Strict TypeScript; no `any` in `packages/`.
- Money is always `{ amount: number (integer minor units), currency: string }`.
  No bare numbers for money anywhere.
- Dates without times are `YYYY-MM-DD` strings in `core`. No `Date` objects
  cross a package boundary, which avoids time-zone drift.
- Pure functions in `core` receive "today" as an argument. They never read the
  clock.
- Every query function in `db` takes `userId` as its first parameter.
- Fixtures are synthetic. No real statement or transaction is ever committed.
- One commit per task, with a message stating what now works.

---

## M0: Scaffold

**Goal:** an empty monorepo where `pnpm test`, `pnpm typecheck` and `pnpm lint`
all run and pass, locally and in CI.

1. Enable pnpm with Corepack; add root `package.json` with a `packageManager`
   field and `pnpm-workspace.yaml` covering `apps/*` and `packages/*`.
2. Root `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`), ESLint and
   Prettier configs.
3. Create `packages/core`, `packages/providers`, `packages/db`, each with
   `package.json`, `tsconfig.json`, `src/index.ts` and one placeholder test.
4. Create `apps/web` with Next.js (App Router, Tailwind). Add
   `apps/mobile/README.md` reserving the folder for Phase 3.
5. Add an ESLint rule enforcing the dependency rule: `core` imports nothing
   from the repo; `providers` and `db` import only `core`.
6. `docker-compose.yml` with PostgreSQL on a non-default port and a named
   volume; `.env.example` listing every variable with no values.
7. `.gitattributes` with `* text=auto eol=lf` to stop line-ending churn on
   Windows.
8. GitHub Actions workflow: install, typecheck, lint, unit tests, and database
   tests against a PostgreSQL service container.
9. `README.md`: what Warren is, how to run it, links to the three docs.

**Done when:** a fresh clone runs `pnpm install && pnpm test` green, and CI is
green on GitHub.

---

## M1: Core foundations

**Goal:** the shared vocabulary every other package uses.

Files under `packages/core/src/`:

1. `money.ts`: `Money` type; `add`, `subtract`, `negate`, `sum` (throws on
   mixed currencies); `convert(money, rate)` with half-even rounding; `format`.
   *Tests:* cent-exact sums, mixed-currency error, rounding at .5.
2. `dates.ts`: `addDays`, `daysBetween`, `addInterval`, `endOfMonth` over
   `YYYY-MM-DD` strings. *Tests:* month ends, leap years, 31st plus one month.
3. `model.ts`: Zod schemas and inferred types for `Account`, `Transaction`,
   `Holding`, `BalanceSnapshot`, `RecurringSeries`, `Alert`, `Connection`, and
   the enums (account type, registered type, series kind, interval, confidence,
   series status, connection status).
4. `fx.ts`: `rateOn(rates, date, from, to)` with fall-back to the most recent
   earlier rate. *Tests:* exact day, weekend gap, no rate available.
5. `merchant.ts`: `normaliseMerchant(rawDescription, providerMerchant?)`.
   *Tests:* a fixture table of at least 40 raw Canadian-style descriptions and
   their expected normalised names (processor prefixes, store numbers, city and
   province suffixes, reference numbers).
6. ~~`fingerprint.ts`~~ dropped; see "Changes after independent review".
   Originally: `fingerprint(accountId, date, amount, description)`.
   *Tests:* stable across whitespace and case; differs on amount or date.

**Done when:** all tests pass and `core` has no dependency other than Zod.

---

## M2: Transfer and recurring detection

**Goal:** given a list of transactions, produce the correct recurring series.
This is the heart of the product and gets the most test effort.

1. **Fixture builder** (`test/fixtures/`): helpers such as
   `monthly("NETFLIX", 16.49, from, count)` so that scenarios read clearly.
2. `transfers.ts`: `detectTransfers(transactions, accounts)` returning pairs.
   *Tests:* card payment pair; brokerage deposit pair; amount off by a cent
   (no pair); four days apart (no pair); two candidates for one outflow
   (nearest date wins); different currencies (no pair).
3. `recurring/interval.ts`: `fitInterval(dates)` returning an interval and a
   fit quality, or nothing. *Tests:* each supported interval; drifting billing
   day; one missed month; random dates (nothing).
4. `recurring/detect.ts`: `detectRecurring(input)` implementing spec
   section 5.4: group, fit, amount check, confidence, classification, for
   outflows, inflows and savings transfers separately.
   *Tests, one per spec case:*
   - stable monthly subscription → high confidence
   - billing date drifts by three days → still one series
   - price rises once → one series plus a price change
   - yearly charge seen once, merchant on the known list → low confidence
   - yearly charge seen once, unknown merchant → nothing
   - two subscriptions from one merchant at different amounts → two series
   - irregular purchases at one merchant → nothing
   - fortnightly pay deposits → income series with correct next date
   - monthly transfer to an investment account → saving series
   - card payment between spending accounts → nothing
5. `recurring/known-merchants.ts`: starter list of about 60 merchants with
   their kind (subscription or bill).
6. `recurring/reconcile.ts`: `reconcile(detected, existing, userDecisions)`
   so that re-running detection keeps ids stable and never undoes a confirm,
   dismiss, rename, kind switch or cancel. Sets `ended` after two missed
   expected charges. *Tests:* each decision survives a re-run; ended logic.
7. `recurring/alerts.ts`: derive alerts for price increase, charge on a
   cancelled series, duplicate merchant, new series. *Tests:* one per alert,
   and no repeat alert for the same event.

**Done when:** every case above passes, and a combined fixture of one
synthetic user's twelve months yields exactly the expected series list.

---

## M3: Cash-flow projection and net worth

**Goal:** the headline figure and the net worth history, as pure functions.

1. `cashflow.ts`: `projectCashFlow({ accounts, series, rates, today })`
   implementing spec section 5.5. Returns spendable now, horizon and its
   reason (payday or month-end), committed items, left to spend, the 30-day
   look-ahead with running balance, the lowest point, and the counts of
   charges used and awaiting review.
   *Tests, with fixed dates:*
   - normal pay cycle
   - no income detected → month-end horizon, reason reported
   - charge due on payday itself (decide and document: counted as after
     income)
   - projected shortfall → negative figure and lowest point flagged
   - USD subscription on a CAD account → converted at the day's rate
   - review-queue and dismissed series excluded
   - credit card balance reduces spendable now
   - account not flagged as spending is ignored
2. `cashflow-alerts.ts`: shortfall alert when the look-ahead goes below zero
   before the horizon. *Tests:* raised once, cleared when resolved.
3. `networth.ts`: `netWorthSeries(snapshots, rates)` and
   `netWorthBreakdown(snapshots, rates, date)`. *Tests:* mixed currencies; an
   account with no snapshot on a day carries its last value forward; debts
   subtract.

**Done when:** tests pass. At this point the entire product logic exists and
is proven without a database or a network.

---

## M4: Database

**Goal:** the schema from spec section 6 and a typed query layer.

1. `packages/db/src/schema.ts`: Drizzle tables for `connections`, `accounts`,
   `transactions`, `holdings`, `balance_snapshots`, `recurring_series`,
   `recurring_price_changes`, `alerts`, `fx_rates`. Money columns are
   `bigint` minor units plus a `char(3)` currency. Indexes on
   `(account_id, date)`, `(account_id, fingerprint)` and
   `(account_id, provider_id)`. *The fingerprint column and index were never
   built: superseded by spec 13.3. The real table list is in spec section 6.*
2. Drizzle migration setup and the first migration; `pnpm db:migrate`.
   *As built there is no `db:migrate` command: migrations are applied when the
   worker or a script (`demo:seed`, `user:create`) starts.*
3. `crypto.ts`: `encryptToken` and `decryptToken` using AES-256-GCM with the
   key from `TOKEN_ENCRYPTION_KEY`. *Tests:* round trip; tampered ciphertext
   fails; missing key fails loudly at start-up.
4. Query modules, one per table group, every function taking `userId` first:
   `connections.ts`, `accounts.ts`, `transactions.ts` (including
   `insertNewTransactions` implementing the de-duplication rules),
   `recurring.ts`, `snapshots.ts`, `alerts.ts`, `fx.ts`.
5. Test harness that runs against the Docker PostgreSQL, with each test in a
   rolled-back transaction.
   *Tests:* de-duplication by provider id; by fingerprint (superseded by spec
   13.3: by amount and date across sources); two identical
   same-day charges both kept; **for every query function, user B cannot see
   or change user A's rows.**
6. `seed.ts`: loads the synthetic twelve-month user from M2 for development.
   *As built: `apps/web/scripts/seed-demo.ts`, run with `pnpm demo:seed`.*

**Done when:** migrations apply to an empty database, the seed loads, and the
isolation tests pass.

---

## M5: Sync engine, import and manual providers

**Goal:** data flows end to end from a provider into the database and through
the core, using only providers that need no outside account.

1. `packages/providers/src/types.ts`: the `Provider` interface and raw types
   from spec section 5.1.
2. `fake.ts`: an in-memory provider for tests, scriptable to return pages,
   cursors and errors.
3. `manual.ts`: the manual-account provider.
4. `import/cibc-csv.ts`: parser for CIBC's CSV export (chequing and credit
   card layouts). *Tests:* synthetic samples of both; debit and credit columns;
   bad row reports its line number.
5. `import/ofx.ts`: OFX and QFX parser. *Tests:* synthetic bank and card
   statements; SGML-style and XML-style files; malformed file.
6. `import/index.ts`: format detection and the import provider.
7. `apps/web/src/server/sync/run-sync.ts`: the pipeline from engineering
   design section 7.2, with the write in one database transaction followed by
   transfers, recurring, snapshot and alerts.
   *Tests against the fake provider:* first sync; incremental sync by cursor;
   same page delivered twice; provider error leaves data untouched and records
   the reason; three consecutive failures change the status; sync then import
   of the same period adds nothing; import then sync adds nothing.
8. `apps/web/src/server/jobs/`: pg-boss set-up, the `sync-connection` job with
   one-at-a-time per connection, the daily schedule, and a daily job fetching
   USD/CAD from the Bank of Canada Valet API.
9. `apps/web/src/server/fx/bank-of-canada.ts` with a recorded-response test.

**Done when:** importing a synthetic CIBC file into the seeded database
produces the expected series and left-to-spend figure, checked by a test.

---

## M6: Sign-in and API

**Goal:** every route in spec section 7, protected and tested.

1. Better Auth set-up with the Drizzle adapter, email and password, sign-up
   disabled except through an invite script (`pnpm user:create`).
2. `apps/web/src/server/api/handler.ts`: a wrapper that loads the session,
   validates input and output with the Zod schemas, and returns errors in the
   shared shape.
3. Request and response schemas in `packages/core/src/api/`, plus a typed
   `apiClient` used by the web app now and the phone app later.
4. Routes, each with a happy-path test, a validation test and a
   wrong-user test:
   - connections: begin, complete, list, sync now, delete
   - accounts: list, create manual, update (name, value, spending flag)
   - import: file upload to an account
   - transactions: list with filters and cursor pagination
   - holdings: list
   - recurring: list, update
   - cash-flow: get
   - net-worth: get
   - alerts: list, mark read
5. Webhook routes with signature verification stubs, completed in M8 and M9.

**Done when:** all route tests pass, including a test that walks every
registered route and fails if any lacks a session check.

---

## M7: Web interface

**Goal:** a usable app on seeded and imported data.

1. **Design first.** Done on 2026-12-09: the founder approved the "covered"
   version of Home, the Recurring screen and the iPhone home. Spec section 14
   records the rules; the tokens are listed under "Changes after adopting the
   covered home screen" below.
2. App shell: sign-in page, navigation, TanStack Query provider using
   `apiClient`, loading and error states.
3. **Home** (spec section 14): the covered headline in each of its states;
   the sum behind the spare figure with "based on N charges, M to review";
   the 30-day chart with the what-if; the kept card with set aside; the
   usual-pace line; the digest since the last visit; upcoming charges;
   recurring totals; review queue with yes and no; net worth summary.
4. **Accounts:** grouped list with health and last-synced time; add manual
   account; import a statement with a result summary (added, skipped);
   spending-account toggle; refresh now.
5. **Recurring detail:** charge history, price changes, rename, switch kind,
   mark cancelled.
6. **Transactions:** searchable, filterable list with transfer and recurring
   markers.
7. **Investments:** holdings per account. *Not built as a screen: holdings
   are shown on Accounts (spec 14.12).*
8. **Net worth:** history chart and breakdown.
9. Playwright journey: sign in, import a statement, see the covered headline
   and the spare figure, answer a review question and see the sum change, set
   an amount aside and see spare fall by it, enter a what-if larger than spare
   and see the shortfall message.

**Done when:** the Playwright journey passes and the founder has clicked
through every screen on seeded data.

---

## M8: Plaid

**Needs:** Plaid sandbox keys and a tunnel address in `.env`.

1. Read Plaid's current documentation for Link, `/transactions/sync` and
   webhooks before writing code.
2. `packages/providers/src/plaid.ts`: `beginConnect` (link token for Canada,
   Transactions product, maximum history), `completeConnect` (exchange and
   encrypt the token), `fetchAccounts`, `fetchActivity` using the sync cursor
   and handling added, modified and removed transactions.
3. Mapping from Plaid account types and subtypes to Warren's types, including
   registered types where Plaid reports them. *Unit tests on recorded sandbox
   responses.*
4. Plaid webhook route: verify the signature, enqueue a sync.
5. Web: Plaid Link in the add-connection flow; reconnect (update mode) for
   `needs_reconnect`.
6. Error mapping from Plaid error codes to connection status and a
   plain-language reason.
7. Sandbox integration tests, run with `pnpm test:integration`: connect a
   sandbox institution, sync, re-sync with no duplicates, simulate a login
   error and see `needs_reconnect`. *As built there is no `test:integration`
   command: the sandbox runs are the trial scripts
   `pnpm --filter @warren/web try:plaid` and `try:plaid-sync`.*

**Done when:** a sandbox bank can be connected through the interface and its
transactions appear on the home screen.

---

## M9: SnapTrade

**Needs:** SnapTrade keys in `.env`.

1. Read SnapTrade's current documentation for user registration, the
   connection portal, accounts, balances and holdings, and webhooks. Confirm
   pricing and limits, and record them in the spec's open items.
2. `packages/providers/src/snaptrade.ts`: register the user with SnapTrade
   (store the user secret encrypted), `beginConnect` (portal link, read-only),
   `completeConnect`, `fetchAccounts`, `fetchHoldings`. `fetchActivity`
   returns cash movements only if available; trades are out of scope.
3. Mapping to Warren account and registered types (TFSA, RRSP, FHSA) and
   currencies. *Unit tests on recorded responses.*
4. Webhook route with signature verification.
5. Web: brokerage option in the add-connection flow; reconnect.
6. Integration tests against SnapTrade's test environment. *As built: the
   trial script `pnpm --filter @warren/web try:snaptrade`, against the live
   service.*

**Done when:** a test brokerage connection shows balances and holdings, and
its value appears in net worth.

---

## M10: Real accounts and hardening

1. Founder connects real CIBC through Plaid's trial plan and real Questrade
   through SnapTrade.
2. Reconcile against the spec's definition of done:
   - left-to-spend figure reproduced by hand
   - payday identified correctly
   - subscription and bill list and totals recognised as correct
   - net worth equals what both institutions show
   - disconnect CIBC, import a statement for the same period, zero duplicates
3. Every detection miss or false positive found on real data becomes a
   synthetic fixture and a test, then the rule is fixed.
4. Security pass: confirm no secrets or financial values in logs, tokens
   encrypted in the database, `.env` and statement files untracked, every
   route session-checked, webhook signatures enforced.
5. Update the README and both design docs with anything that changed.

**Done when:** all six points of the spec's definition of done hold.

---

## Out of this plan

Budgets, goals, editable categories, price-creep tracking, contribution-room
tracking, investment performance, email and push alerts, partner sharing,
billing, public sign-up, deployment and the mobile app. These belong to
Phases 2 and 3 and get their own specs. Since then email warnings, public sign-up with
confirmed addresses and a Docker deployment were built anyway; see "Paid-product
roadmap" below.

---

## Showcase track

Warren is also a portfolio project, so the public repository has to stand on
its own for someone who will never run it. These tasks are spread across the
milestones above.

| Milestone | Task |
|---|---|
| M0 | README opens with what Warren is, the problem it solves and a link to the engineering design. CI status badge. |
| M4 | The synthetic twelve-month user becomes a named demo dataset, with realistic Canadian merchants and no real data. |
| M7 | Demo mode: `pnpm demo` starts the app signed in as the demo user with no provider keys needed, so a reviewer can run it in one command. As built: `pnpm demo:seed` creates the demo household, then `pnpm dev`; the reviewer signs in with `DEMO_EMAIL` and `DEMO_PASSWORD` from `.env`. `pnpm demo` now does all of it in one command |
| M7 | Screenshots of the home screen, a recurring series and net worth, taken from demo data, added to the README. Done: the README shows Home, Accounts, Recurring and Settings from demo data |
| M10 | README sections on architecture (the diagram from the design doc), the detection approach, testing, and what was learned from real data. |
| After M10 | Optional hosted demo running on demo data only, with no bank connections enabled. |

Rules for the public repository:

- No real balances, transactions, merchants or account numbers in code,
  fixtures, screenshots or commit messages.
- Commit history stays readable: one commit per task, each stating what now
  works.

---

## Changes after independent review (2026-12-10)

An independent review of the spec, design and plan found gaps. The rules are
settled in spec section 13. Their effect on this plan:

| Milestone | Change |
|---|---|
| M1 | Task 6 (`fingerprint.ts`) is dropped. The model gains transaction `source`, series `direction`, `confirmed` and amount kind, and the sign conventions of spec 13.1. |
| M2 | Thresholds, clustering, price-change rule and series identity follow spec 13.6 and 13.7. The known-merchant list carries a default interval and includes saving destinations. Fixtures are exported from `core` so the database seed can reuse them. |
| M3 | Boundary rules follow spec 13.8. The "USD charge on a CAD account" test becomes "a series on a USD account, converted at the latest rate". |
| M4 | Sign-in tables are created here, not in M6. Schema follows spec 13.10. De-duplication follows spec 13.3, with a test where the synced and imported descriptions and dates differ. |
| M5 | The import adapter exposes `parse(bytes)`; import takes a balance and as-of date (spec 13.4). Disconnect keeps data (13.5). Failure handling follows 13.9. Jobs run from a separate `pnpm worker` entry point with a catch-up sync on start (13.12). |
| M6 | Route additions from spec 13.11. A bearer-token test proves the API works without cookies. Not done: sessions are cookie-only in the code, no bearer plugin is configured and no such test exists. Sign-in for the phone app is future work. |
| M7 | The end-to-end journey uses statement import, which needs no provider keys. |

Additional steps that need the founder:

| When | Action |
|---|---|
| As early as possible | Request Plaid trial access and prove one real CIBC link. It is the largest external risk and should not wait for M10. |
| Before relying on CIBC import | Export one real CIBC CSV and confirm its column layout matches the parser (do not commit the file). |
| M6 | Create their own user with `pnpm user:create`. |
| M7 | Approve or change the interface design. Done 2026-12-09. |
| M8 | Set the redirect and webhook addresses in the Plaid dashboard. |
| M9 | Confirm whether SnapTrade offers a test brokerage; if not, link a real one. |

---

## Changes after adopting the covered home screen (2026-12-09)

The founder approved the design and chose the "covered, spare, kept" framing.
The rules are in spec section 14. Their effect on this plan:

| Milestone | Change |
|---|---|
| M3b (new, before M5) | In `packages/core`: `keptByPeriod`; `setAside` and `hypothetical` inputs to `projectCashFlow`; `usualPace`; the headline state as a function of the projection, so every client words it the same way. *Tests:* kept with a card payment inside the period (cancels out); kept negative; a period without full transaction coverage is not reported; set-aside lowers spare and the running balance; shortfall caused only by set-aside is reported as such; what-if before and after payday; what-if on a day with other charges; usual pace with fewer than three periods returns nothing; each headline state. The demo household gains a hand-checked kept figure. |
| M4b (new, with M3b) | A second migration: `set_asides` and `user_state`. Queries take `userId` first and are added to the isolation tests. |
| M5 | The demo seed runs the full pipeline so demo mode has kept, pace and digest data. |
| M6 | Routes from spec 14.10: `GET /kept`, set-asides (list, create, release), `GET /digest` and `POST /digest/seen`; `POST /cash-flow/what-if`; `GET /cash-flow` also returns the terms of the sum, spare and pace. Each with the usual happy-path, validation and wrong-user tests. |
| M7 | Home is built to spec section 14. The chart follows 14.9. Only screens with working data behind them appear in the navigation. |
| M10 | Reconciliation adds: the kept figure for the last pay period matches the founder's own statement arithmetic. |

Design tokens approved with the mockup:

| Token | Value |
|---|---|
| Ground | `#EEF1F6` |
| Surface | `#FFFFFF` |
| Ink | `#1B1D3A` |
| Muted text | `#565B78` |
| Rule | `#E4E8F0` |
| Accent | `#5B3FD1` |
| Money in | `#17694C` |
| Attention text | `#8A4B00` |
| Shortfall text | `#8A1F3D` |
| Headline and figures | Bricolage Grotesque, weight 600 |
| Everything else | Hanken Grotesk, 15px body, 13px secondary |
| Radii | 24px for the chart surface, 14px for other surfaces, 10px for controls |

Order of work from here: M3b and M4b, then M5, M6, M7 as before.

---

## Status on 2026-12-10

| Milestone | State |
|---|---|
| M0 to M6 | Done |
| M7 | Done. The browser journey passes. Holdings are shown on Accounts, so there is no separate Investments screen. "Refresh now" is on each connection, so it appears once a provider is connected |
| M8 Plaid | Adapter, routes, webhook verification and interface written and unit-tested. Verified against Plaid's sandbox: the adapter with `try:plaid`, and the whole pipeline (sync into the database, detection, projection, re-sync with nothing duplicated, cleanup) with `try:plaid-sync`. **Not done:** the connect flow in a browser, a received webhook, and a real bank |
| M9 SnapTrade | Adapter, routes, webhook verification and interface written and unit-tested. Request signing and user registration verified against the live service with `try:snaptrade`. **Not done:** fetching accounts, holdings and cash, which awaits a connected brokerage |
| M10 | Step 4 (security pass) and step 5 (docs) done. Steps 1 to 3 need real accounts |
| After M10 (branch `m11-iterate`) | Second income counted in spare as its own term. History ranges: accounts record the stretches of days their history is complete for. Fallbacks for every broken connection (sign in again, or import a statement). Third review: 12 findings, all fixed. Follow-up syncs 20 seconds, 90 seconds and 10 minutes after connecting. SnapTrade moved to its current API. Trial scripts for both providers |

What is left needs the founder: a tunnel address for webhooks, and the real CIBC and
Questrade connections. The keys now exist and the sandbox comparison has been run.

## Status on 2026-12-24

Milestones M0 to M7 are done, M8 and M9 are done as far as sandbox and live sign-up
go, and M10 steps 1 to 3 still need real accounts. Since 2026-12-10: full accounts and
security, a Docker deployment, the redesigned sign-in and Settings, `pnpm demo`,
README screenshots, warning emails, the newcomer headline, funnel counting, and the
audit fixes on branch `m16-funnel`. Tests: 923.

## Paid-product roadmap

Agreed on 2026-12-11, in this order. The growth playbook the owner follows runs beside
it: phase 1 is an interface a newcomer understands without help, phases 2 and 3
(influencers, paid ads) are the owner's, phase 4 is a funnel audit and phase 5 tests
prices before onboarding changes.

| # | Item | State on 2026-12-24 |
|---|---|---|
| 1 | Email warnings before money goes wrong | Done (4a92100, fixed in 2201e75) |
| 2 | Show how right Warren was last pay period | Not started. Past forecasts are not stored yet, so every day without it is history lost |
| 3 | TFSA, RRSP and FHSA contribution room, with over-contribution warnings | Not started |
| 4 | A first answer within five minutes for a newcomer | Partly: the newcomer headline (3a620f9). The funnel now measures the time to a first answer |
| 5 | Billing: a free plan on statement imports, a paid plan with live connections, a 30-day trial with no card | Not started. Prices must be changeable without a deploy, for playbook phase 5 |
| 6 | iPhone app | Not started. Needs bearer-token sign-in first |
| - | Funnel measurement for playbook phase 4 | Done (ebc4eed): five steps, `pnpm funnel`. Trial and paid steps follow billing |

Before anyone pays: a privacy policy and terms, a support address, a PIPEDA review,
Canadian hosting, scheduled off-machine backups with one restore tested, error
alerts, and Plaid production approval.
