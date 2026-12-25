# Warren: overview for review

Date: 2026-12-10
Branch described: `m11-iterate`, at the commit "Run the whole pipeline against Plaid's sandbox and fix what it showed"

This is one document covering the product design, the tech stack, the architecture, the
implementation and the current state of Warren. It is written from the code and the three
existing documents ([engineering design](engineering-design.md),
[Phase 1 spec](specs/2026-12-09-warren-phase-1-design.md),
[Phase 1 plan](plans/2026-12-09-warren-phase-1-plan.md)). Where the code and those documents
disagree, this document follows the code and says so. Those documents were corrected on
2026-12-10; section 12.7 lists what was corrected and what is still out of date.

Reading time is about 30 minutes; much of it is tables that can be scanned. Sections 1,
2, 11 and 12 are the ones to read if you only have fifteen.

## Contents

1. [What Warren is](#1-what-warren-is)
2. [Product design](#2-product-design)
3. [Tech stack](#3-tech-stack)
4. [Architecture](#4-architecture)
5. [Data model](#5-data-model)
6. [Domain logic](#6-domain-logic)
7. [Providers](#7-providers)
8. [API](#8-api)
9. [Security and privacy](#9-security-and-privacy)
10. [Testing and review](#10-testing-and-review)
11. [Key design decisions](#11-key-design-decisions)
12. [Current state](#12-current-state)
13. [How to run it and where to look](#13-how-to-run-it-and-where-to-look)

---

## 1. What Warren is

Warren is a personal finance tracker for Canadians. It pulls bank, credit card and
brokerage accounts into one place, finds recurring charges, pay deposits and regular
savings on its own, and leads with one answer: are you covered until your next payday, and
what is spare after everything you are already committed to paying? The user never
categorises or maintains anything. The first user is the founder, with CIBC and Questrade
accounts. The longer-term audience is Canadians who manage their own investments.

### Change 3%, keep the rest

Warren copies the shape people already know from Monarch and Mint: accounts, transactions,
net worth. The effort goes into three differences.

| Difference | What it means |
|---|---|
| Covered until payday, with no chores | The first screen is a sentence about whether known commitments are covered, the sum behind it, and what was kept last pay period. There is no budget to maintain |
| Canada-first | CIBC, Questrade and Wealthsimple are the main case. Totals are in CAD. Registered accounts (TFSA, RRSP, FHSA, RESP) are recognised |
| Sync never dead-ends | A broken connection always offers two ways forward: sign in again, or import a statement file. Imported and synced data go through the same pipeline |

The engineering consequence: use well-known technology for the 97%, and spend the
complexity on recurring detection, the cash-flow projection built on it, the provider layer
and the import fallback.

### Asymmetric upside

Work is chosen when its cost is small and capped but its value is open-ended.

| Decision | Capped cost | Open-ended value |
|---|---|---|
| One provider interface | A little structure up front | Every future institution is an add-on |
| Own recurring detector | Pure computation | The engine behind the headline |
| API-first server | Slightly more code than pages querying the database | A phone app without a backend rewrite |
| Multi-currency from day one | A currency column and a rates table | No rewrite of every table later |
| `user_id` on every row | Trivial | No single-user to multi-user rewrite |

Declined on the same reasoning: writing bank scrapers, building mobile apps before the core
works, billing before there are users.

A third principle sits under both: **pure core, thin edges**. The valuable logic is plain
functions with data in and data out. Everything that touches a database or a network sits
at the edge.

---

## 2. Product design

### 2.1 Vocabulary

These terms are used the same way in the interface, the API and this document.

| Term | Meaning | Name in code |
|---|---|---|
| Day-to-day account | An account everyday money moves through. Chequing and credit cards by default; the user can change the flag on chequing, savings and card accounts, and the API refuses it on any other | `isSpending` (the docs also say "spending account") |
| Spendable now | Day-to-day balances added up. A card balance is negative, so it subtracts | `spendableNow` |
| Regular charge | A recurring series: a subscription, a bill, a regular saving or a regular deposit | `RecurringSeries` |
| Counted | A regular charge that is active and either high confidence or confirmed by the user. Only counted charges affect any figure | `isCounted` |
| Main pay | The counted income, paid monthly or more often, that brings in the most per month | `incomeSeriesId` |
| Horizon | The next expected date of the main pay. With no such income, the first day of next month | `horizon` |
| Spoken for | Counted charges, bills and savings due before the horizon | `committed` |
| Expected | Deposits from counted income other than the main pay, due after today and before the horizon | `expectedIncome` |
| Set aside | Money the user has told Warren not to count as spare. Warren moves nothing | `setAside` |
| Spare | Spendable now, minus spoken for, plus expected, minus set aside | `spare` |
| Covered | The running balance never goes below zero before the horizon | `shortfall === false` |
| Kept | Money in minus money out on day-to-day accounts over one completed pay period | `kept` |
| Pay period | From the date of one main-pay deposit up to, but not including, the next | `KeptPeriod` |

"Left to spend" was the first name for the headline figure. It is no longer shown anywhere,
but it survives in `packages/core` as `leftToSpend` (spare before set-asides).

### 2.2 The Home screen

Home is the product's argument. From top to bottom:

| Part | What it shows | Rule worth knowing |
|---|---|---|
| Headline | A sentence: "Everything is covered until Friday's pay." | It never contains a dollar figure when the user is covered. When short it says by how much and before when. Seven states, chosen on the server (`headlineFor`) so every client words them the same. With under 60 days of history and no counted bill it says "Warren knows your balance, not your bills yet" instead of covered |
| The sum | Each day-to-day balance, minus spoken for, plus each expected deposit, minus set aside, equals spare | The printed terms always add up to the printed spare. More than three accounts collapse to a total that opens a list. A balance more than a day old shows its date |
| Basis line | "Based on N regular charges", and how many are waiting for a yes or no | Low-confidence detections are left out of the figure until the user answers |
| Usual pace | "By this point you have usually spent $A. This period: $B." | Median of the user's own last pay periods (up to six). Shown only with three or more completed periods |
| 30-day chart | A stepped balance line, one marker at the lowest point, a dashed line at each expected pay, and a bar per day for money in and out | Hand-drawn SVG. The sentence beside it is worked out on the server (`outlookFor`) from the same test as the headline |
| What-if | An amount and a day typed under the chart | Re-runs the same projection with one extra outflow. Nothing is stored. Worded as arithmetic, never as advice |
| Kept | What the last completed pay period ended with, and a bar chart of up to six periods | A negative period reads "You spent $X more than came in". Hidden periods are explained, not silently dropped |
| Set aside | A button on the kept card: "Set the $X aside", with undo | A note to Warren. It lowers spare and the chart's starting balance. Warren says beside the button that it moves no money |
| Since you last looked | Unresolved alerts since the last visit, one line for the review queue, and a closing line ending "Nothing else needs you" when that is true | Replaces a separate alert list |
| Needs a yes or no | The review queue: one question per low-confidence regular charge | Yes confirms, no dismisses. Either changes the sum at once |
| Spoken for | The list of charges before the horizon | |
| Summaries | Regular charges per month, and net worth | Links to the screens below |

The headline changed twice on 2026-12-09. It began as "subscription-first", moved to "You
have $X to spend before Friday's pay", then to the covered wording. The worry was that a
precise "to spend" figure reads as permission. A research pass could not settle whether it
raises spending, so the cautious wording was chosen because it costs nothing: the same
number is still shown one line down.

### 2.3 The other screens

| Screen | Path | What it does |
|---|---|---|
| Sign-in | `/sign-in` | Email and password, and a two-step code when it is on. New accounts come from `/sign-up`, and the address must be confirmed before the first sign-in |
| Recurring | `/recurring` | Headline total with a per month or per year switch; subscriptions with yearly-cost bars; bills and saving; money coming in; not counted yet; stopped and hidden |
| Regular charge | `/recurring/[id]` | Every time it was charged, price changes, rename, change of kind, "I cancelled this", "this does not repeat", each with undo |
| Transactions | `/transactions` | Search, filter by account, grouped by day, "show older" paging, markers for transfers and regular charges |
| Accounts | `/accounts` | Accounts grouped by type, holdings under each investment account, the day-to-day tick box, statement import with an added and skipped summary, add an account by hand, and a Connections card |
| Brokerage return | `/accounts/connected` | Finishes a SnapTrade connection after the brokerage sends the user back |
| Net worth | `/net-worth` | Total, change since the start, history chart, breakdown by account type |

There is no separate Investments screen. The plan had one; with two brokerage accounts the
page was mostly empty, so holdings moved onto Accounts.

### 2.4 The no-chores rule

No feature may require the user to categorise or maintain data (decision 29). Upkeep is the
commonly reported reason people abandon trackers. The rule shapes several features:

- Detection is automatic. The only question Warren asks is a yes or no on uncertain cases.
- Kept, usual pace and the digest are computed from data already held. None needs input.
- Budgets, goals and editable categories are out of Phase 1.

### 2.5 Visual design

The mockup (Home, Recurring and an iPhone-width Home) was approved on 2026-12-09. The
tokens live in `apps/web/src/app/globals.css`.

| Token | Value | Use |
|---|---|---|
| Ground | `#EEF1F6` | Page background |
| Surface | `#FFFFFF` | Cards |
| Ink | `#1B1D3A` | Text, and money out on the chart |
| Muted | `#565B78` | Secondary text |
| Line, edge, track | `#E4E8F0`, `#B9C0D2`, `#C9CFDD` | Rules, borders, bar tracks |
| Accent | `#5B3FD1` (deep `#3D279C`) | Links, the balance line, the user's own what-if |
| Money in | `#17694C` | Deposits |
| Attention | `#8A4B00` | Things that need a look |
| Shortfall | `#8A1F3D` | Being short |

| Aspect | Choice |
|---|---|
| Fonts | Bricolage Grotesque (600, 700) for the headline and figures; Hanken Grotesk (400 to 600) for everything else. Loaded with `next/font`, so they are served from the app |
| Type size | 15px body, 13px secondary |
| Radii | 24px for the chart surface, 14px for cards, 10px for controls |
| Numerals | Tabular (`font-variant-numeric: tabular-nums`, class `.n`), so figures line up in columns |
| Colour and meaning | Meaning never rests on colour alone. Every chart bar has a text label for assistive technology and on hover |
| Contrast | I computed the ratios for this document: every text colour above is at least 5.8:1 on the ground and on white. The docs do not state a target |
| Focus | A 3px accent outline on links, buttons, inputs and selects |
| Touch targets | Standalone controls use a 44px minimum height |
| Motion | Transitions and animations are switched off under `prefers-reduced-motion` |
| Keyboard | The account list on Home takes focus when opened; Escape closes it and returns focus |
| Language | Pages are marked `en-CA`. Amounts not in CAD carry their currency, and the browser never adds two currencies together |
| Phone layout | Below 768px the side navigation becomes a top bar with a scrolling row of links. The chart drops the "largest charge" label and every second date |

---

## 3. Tech stack

Versions are the ones pinned in the `package.json` files today.

| Technology | Version | Used for | Why this and not the obvious alternative |
|---|---|---|---|
| TypeScript, strict | 6.0.3 | Everything | One language and one set of types across server, web, shared logic and a future phone app. Python or Go on the server would mean two type systems kept in step by hand. Pinned below 7 because the lint tooling does not support 7 yet |
| Node.js | 22.12 or later | Runtime | pg-boss needs 22.12 |
| pnpm workspaces | 12.28.0 | Monorepo | Links packages without publishing and refuses imports of undeclared dependencies. npm workspaces are looser. Turborepo or Nx would add build caching nobody needs yet |
| Next.js (App Router) | 16.5.1 | Pages and the HTTP API in one deployable | A separate API server (Fastify, Hono) is cleaner but doubles the deployables for one developer. The API routes hold no page logic, so they can be lifted out later |
| React | 19.3.1 | Interface | Shares the most with React Native, the planned phone route |
| Zod | 4.6.7 | Request and response schemas in `packages/core` | The server validates with them and the client derives its types from them, with no code generation. tRPC ties clients to TypeScript; GraphQL is not earned by two near-identical clients |
| PostgreSQL | 17 (Docker image) | Database | Money data is relational and needs real transactions. SQLite suits a single-user local app but not concurrent users and a worker. A document store gives up integrity checks |
| Drizzle ORM | 0.45.4 (drizzle-kit 0.31.11) | Schema, migrations, queries | The schema is TypeScript, so tables and types cannot drift, and queries read like SQL. Prisma adds a schema language and a generated client |
| `postgres` driver | 4.3.0 | Database connection | |
| Better Auth | 1.7.30 | Email and password sign-in, sessions in our own database | Clerk or Auth0 hold the user list and charge per user. Writing our own password handling is where mistakes are costly and invisible |
| pg-boss | 12.41.0 | Background jobs | The queue lives in PostgreSQL, so there is no second service. BullMQ needs Redis. A timer inside the server loses jobs on restart |
| TanStack Query | 5.108.7 | Fetching and caching in the browser | Also runs in React Native |
| Tailwind CSS | 4.3.5 | Styling | Styles sit next to the markup; NativeWind eases a later port |
| Charts | none | 30-day chart and net worth chart | Hand-built SVG, with the geometry in `apps/web/src/lib/chart.ts` so it can be unit-tested. Recharts was the first choice and was never installed |
| Plaid | REST over `fetch`, no SDK | Banks and cards | Supports CIBC with an incremental sync endpoint and a free trial plan. Flinks, MX and Finicity are sold through enterprise contracts |
| SnapTrade | REST over `fetch`, no SDK | Brokerages | Specialises in brokerages and supports Questrade and Wealthsimple, read-only. Plaid Investments is weak on Canadian brokerages |
| Bank of Canada Valet API | public, no key | Daily USD/CAD rate | Official and free |
| Vitest | 5.1.2 | Unit, database and route tests | |
| Playwright | 1.65.2 | The browser journey | |
| ESLint, typescript-eslint, Prettier | 10.x, 8.75.0, 3.10.2 | Lint and format. ESLint also enforces the package dependency rule | |
| Docker Compose | | PostgreSQL only, on host port 5433 | Everything else runs directly with Node |
| GitHub Actions | | Type check, lint, tests and a production build on pushes to `main` and on pull requests | |
| Expo (React Native) | not started | The phone app, Phase 3 | Shares the core and the API client; no Mac needed for iPhone builds; Android included |

---

## 4. Architecture

### 4.1 Packages and the dependency rule

| Package | Holds | May import |
|---|---|---|
| `packages/core` | Types, Zod schemas, money and date helpers, the detectors, the projection, net worth, the typed API client. No database, no network, no clock | Nothing in the repo (only Zod) |
| `packages/providers` | The `Provider` interface and the adapters: Plaid, SnapTrade, statement import, manual, and a fake for tests | `core` |
| `packages/db` | Drizzle schema, migrations, token encryption, query functions | `core` |
| `apps/web` | Pages, the `/api/v1` routes, the sync engine, the worker, sign-in | `core`, `providers`, `db` |
| `apps/mobile` | A README reserving the folder | `core` only, when it exists |

The rule is enforced by an ESLint `no-restricted-imports` rule in `eslint.base.mjs`, and by
pnpm refusing undeclared imports. Why the split: `core` runs unchanged on a phone;
`providers` is the part most likely to change; only `db` knows table and column names; a
phone app can never reach the database or a provider secret, by construction.

Two conventions hold across every package. Calendar dates are `YYYY-MM-DD` strings, never
`Date` objects, which avoids time-zone drift. Pure functions receive "today" as an argument
and never read the clock.

### 4.2 The request path

```mermaid
flowchart LR
  B[Browser page<br/>client component] -->|TanStack Query + typed client| R["/api/v1 route<br/>defineRoute"]
  R -->|session, origin, Zod in| Q[packages/db<br/>query functions, userId first]
  R -->|pure functions| C[packages/core]
  Q --> PG[(PostgreSQL)]
  R -->|Zod out, JSON| B
```

Pages never query the database. They are client components that call the API through the
typed client in `packages/core/src/api/client.ts`, exactly as a phone app would.

Every route is built with one wrapper, `defineRoute` (`apps/web/src/server/api/handler.ts`).
In this order it: requires a session, refuses a state-changing request from another origin,
validates params, query and body with Zod, runs the handler, validates the response with
Zod, and answers any error in one shared shape. A route cannot skip a step because there is
no other way to make a route. A test walks every route file and fails if one was not made
this way.

Figures that depend on today's date (the projection, kept, usual pace) are computed on each
request and never stored, so they cannot go stale.

### 4.3 The sync pipeline

```mermaid
flowchart TD
  T[Trigger: daily schedule, verified webhook,<br/>Refresh now, or after connect] --> J[pg-boss job<br/>one per connection at a time]
  J --> F[Fetch everything from the adapter:<br/>accounts, all activity pages, holdings]
  F -->|any fetch fails| X[Record the failure on the connection.<br/>Nothing is written]
  F --> W[One database transaction:<br/>upsert accounts, de-duplicate and insert,<br/>apply removals, replace holdings,<br/>record history range, save cursor]
  W --> A1[Pair transfers]
  A1 --> A2[Detect recurring series,<br/>reconcile with stored ones]
  A2 --> A3[Save today's balance snapshot<br/>for every account]
  A3 --> A4[Project cash flow,<br/>raise or resolve alerts]
```

Points that matter:

- **All or nothing.** Nothing is written until every fetch has succeeded, and the write is
  one transaction. A failed sync leaves the previous data exactly as it was.
- **One analysis for every source.** The four steps after the write live in
  `apps/web/src/server/sync/analyse.ts`. The same function runs after a statement import, a
  manual edit, a yes or no on a regular charge, and a purge. It reads the user's whole
  history each time, so running it twice changes nothing.
- **Order is fixed.** Transfers first, because a monthly card payment looks exactly like a
  subscription.
- **Disconnect races are handled.** If the user disconnects while a provider is answering,
  the write rolls back and nothing fetched is kept.

### 4.4 Background jobs

Jobs run in a separate process, `pnpm worker`, not inside the web server. Next.js is not a
job runner, and a development machine is not always on.

| Queue | When | What |
|---|---|---|
| `sync-connection` | Queued by the daily run, a webhook, Refresh now, or a new connection | Syncs one connection. The queue policy allows at most one waiting and one running job per connection. Three retries with backoff. The retries of one job count as one failure |
| `sync-all` | 10:00 UTC daily, and on worker start | Queues every connection not synced in the last 24 hours |
| `fetch-rates` | 22:30 UTC daily, and on worker start | Fetches USD/CAD rates published since the newest stored one. On a first run it goes back 400 days |
| `analyse-all` | 10:30 UTC daily, and on worker start | Runs the analysis for every user with a day-to-day account, so a shortfall that comes due with the calendar is raised or cleared with no new data. Two analyses of one user wait for each other |

On start the worker also applies database migrations.

### 4.5 Sign-in and authorisation

- Better Auth with email and password. Passwords are hashed by the library; the minimum
  length is 12. Sessions live in the database, last 30 days and are refreshed daily.
- Anyone who can reach the address can make an account at `/sign-up` unless `ALLOW_SIGN_UP=false`. The production Compose file keeps it off until the operator turns it on. The address must be confirmed before the first sign-in. `pnpm user:create` still makes accounts by script.
- The browser shell (`apps/web/src/components/app-shell.tsx`) asks the server who is signed
  in and sends a signed-out visitor to `/sign-in`. That is a convenience. The real barrier
  is the API: every route returns 401 without a session.
- Authorisation is by ownership. Every query function in `packages/db` takes `userId` as a
  required argument and filters on it. A route cannot forget the filter because it cannot
  call the function without it.

### 4.6 Where "today" comes from

"Today" is the calendar day in Toronto (`America/Toronto`), computed in one place:
`apps/web/src/server/today.ts`. Routes get it from the server context, the worker calls the
same function, and tests supply a fixed date. The browser asks `GET /api/v1/today` instead
of using its own clock, so the server and the screen cannot disagree about the date. Core
functions take it as a parameter.

---

## 5. Data model

Schema: `packages/db/src/schema.ts`. Four migrations exist (`0000` to `0003`).

| Table | Holds | Important columns and constraints |
|---|---|---|
| `users`, `sessions`, `auth_accounts`, `verifications` | Sign-in, in the shape Better Auth expects | The password hash lives in `auth_accounts` |
| `connections` | One link to an institution | `provider`, `institution`, `provider_item_id` (webhooks are looked up by it; unique per provider), `access_token_enc` (encrypted; null once disconnected), `cursor`, `status`, `consecutive_failures`, last synced time, last error code and reason |
| `provider_users` | A provider's own identity for a user. SnapTrade needs one before any connection exists | `external_user_id`, `secret_enc` (encrypted). One row per user and provider |
| `accounts` | A bank, card, investment, loan or asset account | `type` (chequing, savings, credit, investment, loan, asset), `registered_type` (none, tfsa, rrsp, fhsa, resp, other), `currency`, `balance`, `balance_as_of`, `is_spending`, `history_from`, `history_through`. `connection_id` is null for a hand-entered account |
| `history_ranges` | The stretches of days for which an account's transactions are held in full | `start`, `end`, both included. Stretches that touch or overlap are merged into one |
| `transactions` | Posted transactions | `date`, `amount`, `currency`, `description` (raw text, kept so merchant rules can be re-run), `merchant` (normalised), `category`, `source`, `provider_id` (unique per account when present), `transfer_pair_id`, `series_id` |
| `holdings` | Positions in an investment account | `symbol`, `name`, `quantity`, `value`, `currency`, `as_of`. Replaced whole on each sync |
| `balance_snapshots` | One balance per account per day | Primary key `(account_id, date)`. The source of net worth history |
| `recurring_series` | A regular charge | `merchant`, `display_name` (user's rename), `kind` (subscription, bill, income, saving), `direction` (outflow, income, saving), `interval`, `amount` (always positive), `amount_kind` (fixed or variable), `confidence` (high or low), `status` (active, cancelled, dismissed, ended), `confirmed`, `last_date`, `next_date`, `occurrences` |
| `recurring_price_changes` | A recorded price change on a series | One per series and date |
| `alerts` | In-app alerts | `type`, `dedupe_key` (unique per user: one alert per event), `message`, `read_at`, `resolved_at` |
| `fx_rates` | Daily exchange rates | Shared by all users. Primary key `(date, from, to)` |
| `set_asides` | Money the user told Warren not to count | `amount`, `currency`, `released_at` (set by undo) |
| `user_state` | One row per user | `last_home_visit_at`, for the digest |

The conventions that hold everywhere:

- **`user_id` on every user-owned row**, not only reachable through joins. Every query
  filters on it directly, and PostgreSQL row-level security can be switched on later.
  `fx_rates` is the one shared table.
- **Money is an integer count of cents** (`bigint`) beside a three-letter currency code.
  Floating point is never stored or summed. In `core`, the `money()` constructor rejects
  anything that is not a safe integer.
- **Signs.** A transaction is negative when money leaves the account. A balance is negative
  for a liability: a card with $400 owing is -40000. Adapters convert to this, so spendable
  now and net worth are plain sums.
- **Original currency.** Amounts are stored as they happened and converted only for display.
- **Dates** are `date` columns read as `YYYY-MM-DD` strings.
- **Tokens are encrypted** before storage and never leave the server.
- **Posted transactions only.** Pending ones are ignored until they post.
- **Soft state, hard data.** Series and transfer pairs can be rebuilt from transactions at
  any time. Transactions and snapshots are never rebuilt. User decisions (confirm, dismiss,
  rename, kind, cancel) live on the stored series row and detection never overwrites them.
- **History coverage.** `history_ranges` records which days are proven complete: each sync
  proves a stretch ending today, and each statement proves the days it covers. The newest
  unbroken stretch is copied to `history_from` and `history_through` on the account. A
  balance typed by hand never sets either. Kept depends on this (section 6.6).

---

## 6. Domain logic

All of this is in `packages/core/src` as pure functions, except de-duplication, which needs
the stored rows and lives in `packages/db`. Amounts in the examples are made up.

### 6.1 De-duplication

Where: `insertNewTransactions` in `packages/db/src/queries/transactions.ts`.

The same real transaction can arrive twice: from a re-run sync, or from both a sync and an
imported statement. Each incoming row is checked against the account in this order:

1. **Same provider id**: the same transaction. The stored row is updated in place.
2. **Import against import**: neither side has a provider id, and date and amount are
   equal. It is a re-import and is skipped.
3. **Cross-source**: exactly one side has a provider id, the amounts are equal and the
   dates are within three days. It is one transaction seen through two sources. No row is
   added, and the provider id is recorded on the stored row. Same-day matches are claimed
   first, then the nearest remaining date.
4. Otherwise it is new.

Matching is one-to-one, and descriptions are never compared, because a bank statement and
Plaid word the same transaction differently.

Example: a sync stored `2026-11-03, -16.49, "NETFLIX.COM"` with a provider id. A statement
then carries `2026-11-04, -16.49, "NETFLIX COM 866-579"`. Rule 3 matches: nothing is
added. Import the same file again and rule 2 skips every row. If a file holds two $4.75
coffees on one day and the account holds one, one is added.

Known limit: rule 3 can mistake a genuine second charge of the same amount within three
days for a duplicate when the two arrive from different sources.

### 6.2 Transfer pairing

Where: `detectTransfers` in `packages/core/src/transfers.ts`.

An outflow in one of the user's accounts is paired with an inflow in another when the
currency is the same, the amounts are exactly opposite and the dates are within three days.
The outflow must not come from a card or loan. Pairing is one-to-one, nearest dates win,
and rows already paired are left alone so earlier pairs never rearrange.

Example: chequing shows `-500.00` on 14 November and the card shows `+500.00` on the 15th.
They pair. Both accounts are day-to-day, so the pair is neither spending nor income and is
not offered to the recurring detector. A `-300.00` from chequing matched by `+300.00` in a
TFSA also pairs, but the destination is not day-to-day, so the outflow is passed on as a
possible regular saving.

Known limit: transfers across currencies are not paired.

### 6.3 Recurring detection

Where: `packages/core/src/recurring/` (`detect.ts`, `interval.ts`, `reconcile.ts`) and
`packages/core/src/merchants/`.

**Steps.**

1. **Normalise the merchant.** Strip reference numbers, store numbers, locations and
   payment-processor prefixes from the raw description.
2. **Group** by direction, account, merchant and currency. There are three streams:
   ordinary outflows; income (inflows on day-to-day accounts that are not cards, so refunds
   and card payments cannot become pay); and paired transfers out to an account that is
   not day-to-day (a saving, or a bill when the destination is a loan or card).
3. **Exact prices first.** Charges within 3% of each other are fitted on their own. This
   finds a subscription at a merchant that also has one-off purchases, and separates two
   plans at one merchant.
4. **Fit an interval**, counting back from the most recent charge.

   | Interval | Tolerance | Minimum charges |
   |---|---|---|
   | Weekly | 1 day | 3 |
   | Every two weeks | 2 days | 3 |
   | Monthly | 4 days | 3 |
   | Every two months | 5 days | 3 |
   | Quarterly | 7 days | 2 |
   | Yearly | 10 days | 2 |

   One skipped occurrence is allowed. Income needs two deposits to be proposed (three every
   two months, since two deposits two months apart are also monthly pay that missed one)
   and three to be high confidence.
5. **Believe a schedule only if it explains the merchant.** The fitted run must account for
   at least 80% of that merchant's transactions over the last six intervals. Three coffee
   shop visits a week apart by chance do not pass.
6. **Follow a price step.** A charge that lands on the next expected date joins the series
   at a new price if the new amount is between 0.5 and 1.6 times the old one. Two runs at
   different prices are joined when the second starts where the first would have continued.
7. **Fit what is left** as a whole, which catches variable bills.
8. **Known merchants.** A starter list of about 90 Canadian-relevant merchants lets a
   single charge be proposed. Such a proposal is always low confidence.
9. **Classify.** Fixed or variable amount (variable when the amount leaves its level by
   more than 15% on more than a third of the last twelve charges). High confidence needs
   fixed amounts, enough charges and no skip. Kind comes from the known list, the
   provider's category and bill words such as "insurance" or "hydro"; otherwise it is a
   subscription.

**Price changes** are looked for only in a series that normally charges the same amount. A
change is recorded when the latest charge differs from the median of the previous three by
more than 3% and by more than twice their spread. The second condition stops exchange-rate
wobble on a US-dollar subscription from alerting every month.

**Reconciliation** matches each detected series to a stored one by account, merchant and
direction, preferring the same interval and then the nearest amount. Identity survives a
price or billing-day change, and user decisions stay on the stored row. A series becomes
`ended` once two expected dates in a row have passed beyond tolerance within the days
Warren holds the account's transactions for; the days after the last statement or sync
show nothing either way. Alerts raised here:
price increase, charge after cancel, possible duplicate, new series.

Example: a streaming service charges $16.49 on 3 September, 3 October and 4 November.
Three charges at one exact price with monthly gaps inside four days: one monthly series,
fixed, high confidence, next expected 4 December. On 4 December it charges $18.99. That is
more than 15% higher, so it is not in the same price cluster, but it lands on the expected
date and is 1.15 times the old price, so it joins the series. The change (15% against a
spread of zero) is recorded as a price change from $16.49 to $18.99 and raises a price
increase alert. The series is still one series, not one ending and another beginning.

Why rules and not a model: rules are explainable ("seen on the 3rd of each of the last
four months"), testable with fixtures, and need no training data, which does not exist.

### 6.4 The cash-flow projection and the shortfall test

Where: `projectCashFlow`, `headlineFor`, `outlookFor` in `packages/core/src/cashflow.ts`.

1. **Spendable now** is the sum of day-to-day balances, converted to CAD at today's rate.
2. **Horizon** is the next expected date of the main pay. If that pay is due today or
   overdue within tolerance, the horizon is tomorrow and the state is "pay is due". With no
   regular income it is the first day of next month. A quarterly or yearly deposit never
   sets the horizon, however large.
3. **Occurrences** of each counted series are its last date plus whole intervals. One that
   passed beyond tolerance was missed and is skipped. One that passed within tolerance is
   overdue: still expected, placed at today. For a charge, passed is judged against the
   date of its account's balance when that is before today: a charge expected after it is
   not in the balance, so it stays overdue however long ago it was due. Deposits are
   judged against today, so one Warren has not seen is never counted.
4. **Spoken for** is every charge, bill and saving placed on or after today and before the
   horizon. A charge due on the horizon day itself is excluded: it is paid from the new pay.
5. **The shortfall test** walks those items in date order from spendable now minus
   set-asides. On one day, deposits come before charges and a what-if purchase comes last.
   A deposit expected on a later day is credited from that day. A deposit due today or
   overdue is not credited at all until it posts. If the running balance dips below zero
   before the horizon, the user is short by that amount.
6. **The 30-day line** is the same walk continued for thirty days, with one difference: it
   draws every expected deposit, including one that is due and has not arrived. The chart
   and its sentence say so when that happens.
7. **Early arrivals.** An expected deposit is dropped when the account already holds an
   inflow from the same merchant, within 15% of the amount, dated after the last deposit
   the series knows and nearer to this expected date than the one before. It is already in
   the balance.

Example: today is Monday 7 December and the main pay is expected Friday the 11th.

| Item | Amount |
|---|---|
| Chequing | $1,840.00 |
| Credit card | -$420.00 |
| **Spendable now** | **$1,420.00** |
| Phone bill, Tuesday | -$65.00 |
| Streaming, Wednesday | -$18.99 |
| Transfer to TFSA, Thursday | -$300.00 |
| **Spoken for** | **$383.99** |
| Rent of $1,500.00, Friday | not counted: due on payday |

Spare is $1,420.00 - $383.99 = $1,036.01. The balance never dips below zero before Friday,
so the headline is "Everything is covered until Friday's pay."

What-if: $900.00 on Wednesday. The walk goes $1,420.00, $1,355.00, $1,336.01, then $436.01
after the purchase, then $136.01 after Thursday's transfer. Still covered, and the chart's
lowest point becomes $136.01. At $1,100.00 instead, Thursday ends at -$63.99, and the
sentence reads that with that purchase the user would be $63.99 short.

### 6.5 Spare and set aside

Spare = spendable now - spoken for + expected - set aside. Because the shortfall test walks
exactly the items in that sum, the balance it ends on is spare. "Covered" is therefore
never said above a negative spare. The reverse can happen: a charge that falls before an
expected second income leaves the user short for a few days although the sum ends positive,
and the headline says short.

Continuing the example: the user sets $200.00 aside. Spare becomes $836.01 and the chart's
line starts $200.00 lower. If a set-aside is the only reason for a shortfall, the headline
says "You are $X short unless you use money you set aside". Undo releases it.

### 6.6 Kept, coverage and usual pace

Where: `keptByPeriod`, `usualPace` in `packages/core/src/periods.ts`.

**Kept** for a completed pay period is the signed sum of every posted transaction on
day-to-day accounts dated within it. A transfer between two day-to-day accounts (a card
payment) cancels out. A regular saving leaves the day-to-day accounts and so counts as
money out: kept is what remained on top of it.

Example: pay arrives on 13 and 27 November, so the period is 13 to 26 November. In: $2,400.00
of pay. Out: $1,950.00, including a $300.00 TFSA transfer. A $500.00 card payment appears
on both chequing and the card and cancels. Kept is $450.00.

**Coverage.** A period is reported only when every day-to-day account's history covers
all of it. An account's history is its newest recorded stretch (`history_from` to
`history_through`), or, when none has been recorded, its first to its last transaction.
A quiet week inside a statement counts as covered. The gap between two statements nobody
imported does not. A day-to-day account with no transactions means no periods are shown.
In the example, if the card's history stops on 20 November, the period is hidden and the
card says a sync or a statement reaching past the end of the period will show it.

**Usual pace** compares day-to-day spending (outflows that are neither a transfer nor part
of a regular charge) so far this period with the median for the same day offset over up to
six completed periods. It needs three completed periods, and the most recent completed
period must itself be covered.

### 6.7 Net worth and currency

Where: `packages/core/src/networth.ts`, `fx.ts`, `money.ts`.

- One balance snapshot per account per day, in the account's own currency. Net worth for a
  day sums each account's most recent snapshot on or before that day, converted to CAD.
  A day without a sync carries the last balance forward. Liabilities are negative, so they
  subtract by themselves.
- Snapshots are used, not transaction sums, because brokerage values move with the market.
  History therefore begins on the day an account is added.
- Conversion honours the rate to six decimal places, uses integer arithmetic and rounds
  half to even, so repeated conversions do not drift.
- A missing day (weekend, holiday) uses the most recent earlier rate.
- Two strictness levels. Today's balances and the projection are strict: no rate on or
  before today is an error (the API answers 409). History (kept, usual pace, net worth
  over time) falls back to the earliest rate on file for a date older than any stored rate.
  A missing rate from years ago should not take down Home; a guessed rate today would
  mislead.

Example: chequing $1,840.00, card -$420.00, TFSA $12,000.00, a US-dollar account at
US$1,000.00 with a rate of 1.38, and a car entered by hand at $9,000.00. Net worth is
1,840 - 420 + 12,000 + 1,380 + 9,000 = $23,800.00 CAD. The US account is always shown as
"US$1,000.00", never added raw to the others.

---

## 7. Providers

### 7.1 The interface

Where: `packages/providers/src/types.ts`.

```ts
interface Provider {
  readonly id: "plaid" | "snaptrade" | "import" | "manual";
  beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession>;
  completeConnect(userId: string, payload: unknown): Promise<NewConnection>;
  fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]>;
  fetchActivity(conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage>;
  fetchHoldings?(conn: ConnectionRef): Promise<RawHolding[]>;
}
```

Adapters convert to Warren's conventions before returning: whole cents, signs, ISO dates,
posted transactions only. A failure is a `ProviderError` with a kind (`auth` or
`temporary`), a code, and a plain sentence that is safe to show the user. The Plaid and
SnapTrade adapters add two methods outside the interface: `remove` and `verifyWebhook`.

An adapter exists only when its keys are in the environment
(`apps/web/src/server/providers.ts`). Without keys the connect buttons are hidden and the
worker skips that kind of connection. The app then runs on statements and hand-entered
accounts alone.

### 7.2 Statement import

Where: `packages/providers/src/import/`, `apps/web/src/server/sync/import-statement.ts`.

| Format | What is read |
|---|---|
| CIBC CSV | No header row. Date, description, money out, money in, and an optional card number that is ignored and never stored. Chequing and card layouts map to the same signs |
| OFX and QFX | Both the older SGML style and the XML style. Transactions, the ledger balance and its date, the currency, and the date range the transaction list says it covers |

The format is detected from the content, not the file name. The file is parsed in memory
and never stored or queued. A bad row names its line. A file larger than 5 MB, an empty
file, a binary file, or an OFX file holding more than one account is refused, and nothing
is written.

Rows go through the same de-duplication as a sync, then the same analysis. Other rules:

- A file can go into any account, including one whose connection is broken or disconnected.
- **Balance.** Where a healthy connection keeps the account up to date, the provider's
  balance wins. Otherwise a balance from the form, or failing that the file, replaces the
  stored one only when it is dated on or after the stored balance and not after today. An
  older statement never rewinds a balance. New rows dated after the balance then move it
  forward.
- **History.** The days the file covers are recorded as a history range: the range an OFX
  file states, widened to its first and last row; for a CSV, its first row to its last.

### 7.3 Plaid

Where: `packages/providers/src/plaid.ts` (about 600 lines).

- Asks for one product, Transactions, for Canada, with 730 days of history. It cannot move
  money by construction.
- Sign-in happens in Plaid's own window, loaded from Plaid's address. Warren exchanges the
  public token for an access token and stores it encrypted.
- "Sign in again" uses Plaid's update mode, so a broken sign-in is repaired on the same
  connection and nothing is duplicated.
- A sync gathers every page before returning and hands back the new cursor only then. If
  Plaid's data changes mid-sync it restarts from the original cursor, up to three times.
- Plaid's signs are flipped (Plaid: positive is money out). Card and loan balances become
  negative. A card with no current balance is worked out as limit minus available; with
  neither, the sync fails and retries instead of storing a made-up zero.
- Pending transactions are skipped. A changed posted transaction is updated in place by its
  id. A transaction that went back to pending is removed.
- Plaid error codes are mapped to `auth` or `temporary` with a plain reason. Plaid's own
  message is never passed on.

### 7.4 SnapTrade

Where: `packages/providers/src/snaptrade.ts` (about 680 lines).

- Every request is signed with HMAC-SHA256 over the body, path and query.
- SnapTrade has its own idea of a user. Warren registers one per Warren user and keeps the
  secret it returns, encrypted, in `provider_users` and inside each connection's sealed
  token, so the worker needs only the connection row.
- The connection portal is opened with the read-only connection type, so trading can never
  be granted. The brokerage sends the user back to `/accounts/connected`.
- It supplies accounts, balances and holdings. No brokerage transactions in Phase 1.
- Registered kinds (TFSA, RRSP, FHSA, RESP) are read from the account's own labels. The
  brokerage's type wins over a nickname.
- A missing price or balance is skipped, never stored as $0.

### 7.5 Webhooks

Routes: `POST /api/v1/webhooks/plaid` and `/webhooks/snaptrade`, built with `webhookRoute`
(`apps/web/src/server/api/webhook.ts`). They carry no session; the signature is the only
proof of who is calling.

| Provider | Check |
|---|---|
| Plaid | ES256 signed token, key fetched by id and trusted for 15 minutes, issued within 5 minutes, body hash compared in constant time. Lookups of unknown key ids are rationed, so an unsigned caller cannot make the server call Plaid without limit |
| SnapTrade | HMAC-SHA256 of the payload with the consumer key, compared in constant time, and an event timestamp within 5 minutes |

A verified webhook does one thing: it queues a sync for the connection it names. Its
contents are not otherwise believed. The sync then sees the truth for itself, including a
broken sign-in. With no adapter configured, every webhook is refused. Plaid is told the
webhook address only when `APP_URL` is https; on plain localhost there are no webhooks, and
the daily sync and Refresh now still work.

### 7.6 When a connection breaks

| Status | When | What the user sees |
|---|---|---|
| `healthy` | Last sync succeeded | Last-synced time |
| `degraded` | A temporary failure | Nothing until three syncs in a row fail. Then one alert offering a statement import |
| `needs_reconnect` | Sign-in expired or access revoked | One open alert, however many days it stays broken |
| `disconnected` | The user disconnected | Accounts and history remain; statements can still be imported |

- Existing data is never deleted by a failed sync, and is shown with the age of its balance.
- A broken connection always shows both ways forward: sign in again (when that kind of
  institution can be connected on this server) and import a statement.
- A connection to a provider this server has no keys for never syncs, so its status would
  read "healthy" for ever. The interface checks for that case
  (`apps/web/src/lib/connection-health.ts`) and treats it as not updating.
- Disconnecting tells the institution to forget the connection, then deletes the token even
  if that call fails. `?purge=true` also deletes the accounts and everything under them.

---

## 8. API

All routes are under `/api/v1`. Sign-in itself is served by Better Auth under `/api/auth`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/today` | Today's date in Toronto |
| GET | `/accounts` | List accounts |
| POST | `/accounts` | Add an account by hand |
| PATCH | `/accounts/:id` | Change name, balance or the day-to-day flag |
| POST | `/accounts/:id/import` | Upload a statement file, with an optional balance and date |
| GET | `/connections` | List connections, and which providers this server can connect |
| POST | `/connections/begin` | Start a connection, or sign in again with `connectionId` |
| POST | `/connections/complete` | Finish a connection after the provider's sign-in |
| POST | `/connections/:id/sync` | Refresh now: queue a sync |
| DELETE | `/connections/:id` | Disconnect; `?purge=true` also deletes the data |
| GET | `/transactions` | List, filtered by account, series, dates or text; cursor paging |
| GET | `/holdings` | Investment positions |
| GET | `/recurring` | All regular charges with monthly and yearly amounts |
| PATCH | `/recurring/:id` | Confirm, dismiss, cancel, restore, rename, change kind |
| GET | `/cash-flow` | The projection, headline, terms of the sum, outlook and usual pace |
| POST | `/cash-flow/what-if` | The projection with one extra outflow. Stores nothing |
| GET | `/kept` | Up to six completed pay periods |
| GET | `/set-asides` | Open set-asides |
| POST | `/set-asides` | Set an amount aside |
| DELETE | `/set-asides/:id` | Release one (undo) |
| GET | `/digest` | What changed since Home was last opened |
| POST | `/digest/seen` | Record that Home was opened |
| GET | `/net-worth` | History and breakdown |
| GET | `/alerts` | List alerts |
| PATCH | `/alerts/:id` | Mark one read |
| POST | `/webhooks/plaid` | Signature-verified; queues a sync |
| POST | `/webhooks/snaptrade` | Signature-verified; queues a sync |

Conventions:

| Topic | Rule |
|---|---|
| Session | Every route except the two webhooks requires a session cookie. A test enforces the list |
| Cross-site requests | A request that can change something and carries an `Origin` header from another host is refused with 403 |
| Validation | Params, query, body and the response are each a Zod schema in `packages/core/src/api/schemas.ts`. A response that does not match its schema is withheld and answered as 500 |
| Errors | One shape: `{ error: { code, message, fields? } }`. Codes: `unauthenticated`, `not_found`, `invalid_request`, `forbidden`, `conflict`, `provider_unavailable`, `unreadable_file`, `internal`. The message is safe to show |
| Status mapping | Provider failure 502 with its plain reason; missing exchange rate 409; another user's record 404, the same as a record that does not exist |
| Size limits | Enforced before the body is held in memory, from `Content-Length` and again as it streams. JSON 64 KB; webhooks 256 KB; statement upload 5 MB plus form overhead |
| Caching | Every response is `no-store` |
| Paging | Transactions page by a cursor of date and id, at most 200 a page |
| What-if | Amount and date go in the body, not the query string, so amounts stay out of request logs |
| Versioning | `/v1` from the start, because phone users update slowly |

---

## 9. Security and privacy

Warren holds read access to people's finances. The design assumes the database could leak
and limits what a leak would expose.

| Measure | Reason |
|---|---|
| Read-only provider access (Plaid Transactions only; SnapTrade read connection type) | Warren cannot move money or trade, so neither can an attacker who gets in |
| Hosted provider sign-ins | Bank passwords never reach Warren |
| Tokens encrypted at rest with AES-256-GCM (`packages/db/src/crypto.ts`); random 12-byte IV per token; the key is 32 bytes from `TOKEN_ENCRYPTION_KEY` and the app fails loudly without it | A stolen database alone yields no usable tokens. A tampered token fails to decrypt instead of returning a wrong one |
| Tokens never appear in an API response (a test checks) | |
| `userId` required by every query; isolation tests for every query function | One user cannot read or change another's data |
| One route wrapper with session, origin and schema checks | A route cannot forget a check |
| Webhook signatures verified; a webhook can only queue a sync | A forged call does nothing; a genuine one cannot inject data |
| Body size limits before reading, including on unauthenticated webhook routes | Memory use is not the caller's to choose |
| Logs carry a route, a status or an error name. Never a token, amount, merchant or request body | Logs are the most commonly leaked artefact |
| Statement files parsed in memory and discarded; card numbers in CSVs ignored | No store of raw statements to lose |
| Secrets only in `.env`, which is git-ignored. OFX and QFX files and an `imports/` folder are git-ignored too. CSV files are not, so a real CSV statement must be kept outside the repository or in `imports/` | Keys and real data are hard to commit by accident |
| No public sign-up; passwords at least 12 characters; sessions expire | |
| Disconnect revokes at the institution and deletes the token regardless | Access really ends |
| Synthetic fixtures only | The public repository holds no real financial data |

Not done, and required before any user other than the founder: Plaid production approval,
a privacy policy, a PIPEDA review, Canadian data residency for hosting, a decision on
incorporating, and PostgreSQL row-level security as a second barrier. There is also no
per-address rate limit on the webhook routes.

---

## 10. Testing and review

### 10.1 Test layers

| Layer | Approach | Where |
|---|---|---|
| Projection, kept, pace | Fixed-date unit tests with hand-worked figures | `packages/core/src/cashflow.test.ts`, `periods.test.ts` |
| Detectors | Fixture-driven unit tests, one per spec case, plus a twelve-month synthetic household that must yield exactly the expected series | `packages/core/src/recurring/*.test.ts`, `transfers.test.ts`, `testing/demo.test.ts` |
| Merchant names | A table of raw Canadian-style descriptions and expected names | `packages/core/src/merchants/normalise.test.ts` |
| Importers | Synthetic CIBC CSV and OFX files, including malformed ones | `packages/providers/src/import/import.test.ts` |
| Adapters | Unit tests with a stand-in `fetch`, on documented response shapes | `packages/providers/src/plaid.test.ts`, `snaptrade.test.ts` |
| Queries | Against a real PostgreSQL, each test in a rolled-back transaction. Includes user-isolation tests | `packages/db/src/queries/*.test.ts` |
| Sync engine and import | Against a fake provider: cursors, repeated pages, failures, sync-then-import and import-then-sync | `apps/web/src/server/sync/*.test.ts` |
| API routes | Happy path, validation and wrong-user tests; a walk of every route file | `apps/web/src/server/api/routes.test.ts`, `connect.test.ts` |
| Browser journey | Playwright against a real server and database | `apps/web/e2e/journey.spec.ts` |

Counts at the latest commit: 923 tests (core 408, providers 132, db 94, web 289).

Tests force both adapters off, so they never call a real institution whatever is in `.env`.

### 10.2 The browser journey

`pnpm --filter @warren/web e2e` runs one journey in Chromium: sign in; add a chequing
account and a card by hand; import a statement into each; import the same files again and
see zero added; see a covered headline with no dollar sign in it; answer a review question
and see the count change; set the kept amount aside and see spare fall by exactly that
amount; undo; enter a what-if larger than spare and see the shortfall sentence; confirm the
real figure did not move.

It creates its own user with a random password each run and writes its synthetic
statements to the system temp folder, not the repository. It is not part of `pnpm check`
or CI, because it needs a database and a browser.

### 10.3 Independent review rounds

After each large batch of work the code was reviewed by separate reviewers, one per area.
A second reviewer was told to try to refute each finding, and fixes were made by separate
fixers owning separate files (decision 57).

| Round | Result | The findings that mattered most |
|---|---|---|
| Design review (before code) | Gaps in the spec, settled in spec section 13 | Fingerprint de-duplication would duplicate on import-after-sync; sign conventions were unstated; pending transactions were undecided |
| First code review | 33 reported, 30 confirmed, 3 rejected | An older statement overwrote the balance with a stale one. One old US-dollar transaction with no rate made Home fail permanently. The OFX parser re-scanned the file per transaction and could take minutes. "Covered" could sit above a negative spare when pay was due but not posted |
| Second code review | 31 reported, 27 confirmed, 4 rejected | The Plaid adapter listed a changed transaction as both added and removed, and removals apply after additions, so every changed transaction would have been stored and then deleted. A unit test had locked the mistake in. SnapTrade disconnect called the wrong address. Reconnecting after a disconnect duplicated accounts. Plaid webhook keys were cached for ever |
| Third code review | 12 findings | All fixed and committed on `m11-iterate` |

The second-round Plaid finding is the best argument for the process: the tests passed, and
were wrong in the same way as the code.

---

## 11. Key design decisions

The full log, numbered 1 to 71, is in
[engineering design section 19](engineering-design.md#19-decision-log). These are the
ones most worth being able to explain.

| # | Decision | Alternative rejected | Why |
|---|---|---|---|
| 2, 39 | The headline states coverage; the figure is called spare and sits in the sum below | "You have $X to spend"; before that, a subscription-first home | Cost of living, not subscriptions, is the common worry, and "am I okay?" is asked weekly. A precise "to spend" figure can read as permission; research could not rule that out and the wording is free |
| 29 | No feature may require the user to categorise or maintain data | A budget with categories | Upkeep is the commonly reported reason people abandon trackers |
| 6, 7 | Pages use the versioned REST API, never the database; schemas are shared Zod | Server components querying the database; tRPC; server actions | The phone app needs the same API. Built first, it is exercised by the web app instead of written later in a hurry |
| 4 | A monorepo with `core`, `providers`, `db`, `web` and a lint-enforced dependency rule | One Next.js app | The valuable logic stays pure, testable and portable; secrets cannot reach a client package |
| 13, 14 | One provider interface; statement import is a first-class provider | Plaid calls spread through the app; import as an afterthought | Institutions become add-ons, and a broken connection always has a fallback through the same pipeline |
| 12 | Plaid for banks, SnapTrade for brokerages | Plaid for both; Questrade's own API | Each is strongest where the other is weakest in Canada. Questrade's API would need every user to generate a token |
| 15 | Own rule-based recurring detector | Plaid's recurring add-on; a machine-learning model | It must work on imported data too, carries no per-connection fee, and is explainable and testable. No training data exists |
| 16 | Transfers detected before recurring charges | One pass | A monthly card payment looks exactly like a subscription |
| 17, 28 | Confidence-split review queue; only confirmed and high-confidence series count | Show everything; or confirm everything | False positives erode trust in the headline; confirming everything is a chore |
| 30 | De-duplicate by provider id, then by amount and date across sources, never by description | A fingerprint hash including the description | Plaid and a bank statement word the same transaction differently, so a hash would let import-after-sync duplicate |
| 18, 31 | Integer cents, original currency, convert on display; outflows and liabilities negative | Floats; converting on write; per-provider signs | No rounding errors, no baked-in rates, and spendable now and net worth become plain sums |
| 20 | `user_id` on every row and required by every query | Reaching the user through joins | Simple to verify, impossible to forget, and row-level security can be added later |
| 28 | The projection is computed on request, never stored | A stored figure updated by the sync | It depends on today's date and would go stale silently |
| 35 | A charge due on payday is not committed; an overdue charge still is | Count everything up to and including payday | Avoids both double counting and dropping late charges |
| 36 | A price change needs more than 3% and more than twice the prior spread | Any change in amount | Exchange-rate wobble on a foreign subscription is not a price rise |
| 41, 42 | Set aside is a note, not a transfer; what-if stores nothing | Moving money; saving scenarios | Read-only access stays read-only; both are the same pure function with one extra input |
| 11, 37 | pg-boss, in a separate worker process with catch-up on start | BullMQ with Redis; a timer in the web server | No second service; jobs survive restarts; a development machine is not always on |
| 46 | Plaid and SnapTrade over plain HTTPS, no vendor SDK | The official SDKs | Two files that show every request, no dependency to keep in step, easy to test with a stand-in `fetch` |
| 49 | A verified webhook only queues a sync | Acting on the webhook's contents | One place where state changes; the sync sees the truth for itself |
| 50 | An adapter exists only when its keys are set | Buttons that fail without keys | The app runs fully on statements, and never shows a button that cannot work |
| 53, 54 | An older statement never rewinds a balance; history may use the earliest rate, today never guesses | Last write wins; strict rates everywhere | Both came from review findings where a correct-looking rule produced a wrong figure or a broken Home |
| 57 | Independent review after each large batch, with a refuter and separate fixers | Trusting the tests | Thirty real defects in round one were not caught by tests |

---

## 12. Current state

### 12.1 What is built

| Area | State |
|---|---|
| Core logic: money, dates, rates, merchants, transfers, recurring detection, reconciliation, projection, headline, outlook, kept, usual pace, net worth | Built and unit-tested against hand-worked examples |
| Database: schema, seven migrations, token encryption, query layer with isolation tests | Built |
| Sync engine, analysis, worker, exchange-rate job | Built and tested against a fake provider. The sync engine has also run against Plaid's sandbox (see below) |
| Statement import (CIBC CSV, OFX, QFX) | Built and tested on synthetic files |
| Sign-in and the API | Built. 25 session-protected routes and 2 webhook routes |
| Web interface: Sign-in, Home, Recurring, regular charge detail, Transactions, Accounts, Net worth | Built on statement import, hand-entered accounts and the demo household |
| Plaid adapter, connect flow, update mode, webhook verification | Written, unit-tested, and run against Plaid's sandbox, both on its own and through the whole pipeline (see below) |
| SnapTrade adapter, portal flow, return page, webhook verification | Written and unit-tested, on SnapTrade's current API. Partly run against the live service (see below) |
| Demo household | A synthetic twelve-month Canadian household, generated from a fixed seed relative to today. Every name and figure is made up |
| Accounts | Sign-up with a confirmed address, password reset, two-step sign-in, Settings, a security log, data export and account deletion |
| Warning emails | A shortfall, a connection that needs signing in again, a charge after cancelling and a possible duplicate are emailed within five minutes, once per warning. Off with one switch in Settings |
| Daily analysis | Every morning the analysis runs for every user with a day-to-day account, so a shortfall that comes due with the calendar is raised with no new data |
| Funnel counting | The first time each person signs up, confirms, adds an account, has enough history and gets a real answer, in Warren's own database. `pnpm funnel` prints the weekly report |
| Phone app | Not started. The folder is reserved |

Tests: 923 tests (core 408, providers 132, db 94, web 289).

### 12.2 What has met a real service, exactly

| Thing | State on 2026-12-10 |
|---|---|
| Plaid sandbox, adapter alone | Run end to end with `pnpm --filter @warren/web try:plaid` (`apps/web/scripts/try-plaid-sandbox.ts`): connect, accounts read, transactions synced, a second sync, update mode, removal. It calls the adapter directly and writes nothing to Warren's database |
| Plaid sandbox, whole pipeline | Done and passed, with `pnpm --filter @warren/web try:plaid-sync` (`apps/web/scripts/try-plaid-sync.ts`). A throwaway user, a sandbox connection stored the way the app stores it, and the same sync the worker runs: 14 sandbox accounts, 394 transactions over two years, 15 recurring series, the projection computed, nothing duplicated on a second sync, and the cleanup verified. It does not exercise the browser connect flow or a Plaid webhook |
| SnapTrade live service | Request signing and user registration work (`pnpm --filter @warren/web try:snaptrade`). Running it showed SnapTrade had retired the addresses the adapter first used; the adapter now uses the current ones (`/accounts/all`, `/accounts/{id}/positions/all`, `/accounts/{id}/balances/v2`, `DELETE /connection/{id}`). Accounts, holdings and cash have not been fetched from a real brokerage: that needs a connected one |
| A real bank or brokerage | None connected. Plaid has only met sandbox data, which Plaid makes up |
| A real CIBC statement | Not imported. The CSV parser is built from the documented layout and synthetic files |
| Bank of Canada rates | A public, keyless API. Its parser is tested on a recorded response |
| Webhooks from either provider | Not received. They need a public https address |
| Connect buttons, Connections card and the brokerage return page in a browser | Not recorded as seen. They are hidden without keys, and the trial scripts do not open a browser |
| Hosting | None. Everything runs locally |

### 12.3 Against the definition of done

The spec's definition of done has six points. Points 1 to 5 need the founder's real CIBC
and Questrade connections and are not met. Point 6 (the suites pass) holds at the latest
commit: 923 tests.

### 12.4 Git state

- `main` is pushed to GitHub at "A newcomer is told only what Warren knows" (3a620f9).
- Branch `m16-funnel` holds the audit round of 2026-12-24: CI fixes, warning email
  fixes, funnel counting, the stale-balance rule, daily analysis, two-monthly bills,
  the day-to-day rule in the API and a demo that keeps money on every date.

### 12.5 Known limits

| Limit | Detail |
|---|---|
| Pending card charges are invisible | Posted transactions only. A pending charge is not in any figure |
| Irregular spending is not projected | Spare is "after commitments". Groceries and fuel are not forecast; that needs categories (Phase 2) |
| Cross-source de-duplication can over-match | A genuine second charge of the same amount within three days, arriving from the other source, is treated as a duplicate |
| Cross-currency transfers are not paired | |
| Only USD/CAD rates are fetched | Another currency has no rate, so the projection would answer 409 |
| Net worth history starts when an account is added | No back-fill from transactions |
| Brokerage transactions are not fetched | Balances and holdings only |
| A holding with no price disappears until a price returns | |
| A statement-only account holds back newer kept periods until a newer statement is imported | By design; the card says so |
| Sorting on Recurring compares raw amounts across currencies | Noted in the night log; not re-checked for this document |
| Sessions are cookie-only | No bearer-token sign-in is configured. Sign-in for the phone app is future work, and the documents now say so |
| No per-address rate limit on webhook routes | |

Shown by the Plaid sandbox run and still open:

| Limit | Detail |
|---|---|
| Habits are told from subscriptions only where a category exists | A fixed monthly meal, grocery or travel charge is proposed for the user to confirm, but only Plaid sends a category. From a statement file it is still counted |
| Money back is recognised by its wording | A repeating refund is not income when its description says refund, reversal, rebate or similar. One with no such word could still be taken for pay |
| Transfer pairing was not exercised | The sandbox run did not exercise it, so pairing has still only met synthetic data |
| A health savings account maps to plain savings | Warren has no account type or registered type for it |

### 12.6 Open questions

- How to word the headline when a charge falls before an expected second income, so the
  user is short for a few days although the sum ends above zero.
- How SnapTrade labels Questrade's registered accounts. To confirm on the first real
  connection.
- Whether to delete the stored SnapTrade user on the last disconnect. Today it is kept,
  encrypted, so reconnecting is quick.
- Whether a misconfigured SnapTrade key deserves its own message instead of the generic
  "failed three times" alert.
- Whether usual pace earns its place. Its research basis is an unverified lead, and it is
  the first candidate to remove.
- Plaid's per-connection price in Canada, shown only during the production application.
- The public product name needs a domain, app-store and trademark check.

### 12.7 Where the existing documents were out of date

The README, the engineering design, the spec and the plan were corrected on 2026-12-10.
Each row below was a place where they disagreed with the code, and what was done about it.
Old passages were corrected in place or given a pointer to the later rule, not rewritten.

| Document | Said | Now |
|---|---|---|
| README, "What works today" | Plaid "not yet run against Plaid's sandbox"; SnapTrade "not yet run against the live service" | Corrected. The three `try:` commands are in the run section |
| Engineering design 4.1, 4.9 | Charts use Recharts | Corrected: hand-built SVG |
| Engineering design decision 48 | A changed Plaid transaction is stored as remove-then-add | Corrected: updated in place by its id. Remove-then-add was the second review's most serious bug |
| Engineering design 6.1; spec 5.1 | The `Provider` interface as first drafted | Updated to match `packages/providers/src/types.ts` |
| Engineering design 7.3 and 9; spec 5.2, 6 and 8; plan M4 | Fingerprint de-duplication, a `fingerprint` column and index | Each passage points to spec 13.3; the column and index are gone from the table lists |
| Engineering design 9; spec 6 | Ten tables | Seventeen, as in `schema.ts`: the ten, plus `sessions`, `auth_accounts`, `verifications`, `provider_users`, `history_ranges`, `set_asides` and `user_state`. The engineering design's diagram still draws the first ten and says so |
| Spec 14.12, "Kept needs complete history" | That a fetched account's history runs to its balance date | Marked superseded by "History held" in the same section, which now names `history_ranges` |
| Engineering design 13; spec 5.8; plan M7 | An Investments screen; no Recurring screen, charge page or brokerage return page | Corrected in both screen tables; the plan step carries a note |
| Engineering design 4.7, 11 and 14; spec 4; plan (M6 changes) | Bearer tokens for the phone app; "a bearer-token test proves the API works without cookies" | All say sessions are cookie-only and that phone sign-in is future work |
| Engineering design 15 | The Playwright journey connects in a sandbox | Corrected: it uses statement import |
| Engineering design 16.3 | CI on every push: types, lint, tests | Corrected: pushes to `main` and pull requests; types, lint, tests and a production build |
| Plan, tooling table | `plaid`, `react-plaid-link`, `snaptrade-typescript-sdk`, `recharts`, TypeScript 7 | Each marked not installed or not used, with a table of the commands that exist |
| Plan M4, M8, M9, showcase track | `pnpm db:migrate`, `seed.ts`, `pnpm test:integration`, `pnpm demo`, README screenshots | Each carries a note with the real command. Screenshots are marked not done |
| Plan, status table | M8 and M9 "not done: need keys" | Updated, with a row for the work after M10 |
| Engineering design header | "Status: awaiting review" | Updated |
| Engineering design decision log | Ended at 57 | Decisions 58 to 71 added |
| Spec 13.11 | No `GET /today` | Added |

Still out of date, left as history:

| Document | Says | The code |
|---|---|---|
| Plan, milestones M0 to M10 | The tasks as first planned, including file names such as `merchant.ts`, `cashflow-alerts.ts` and `snapshots.ts` | Some files were named or split differently. Section 13.2 of this document is the map of the code |
| Plan M0, step 8 | CI runs install, typecheck, lint and tests | It also runs a production build (engineering design 16.3) |

---

## 13. How to run it and where to look

### 13.1 Running it

Requirements: 64-bit Node.js 22.12 or later, pnpm 12, Docker.

```sh
pnpm install
cp .env.example .env                      # then fill in AUTH_SECRET and TOKEN_ENCRYPTION_KEY
pnpm db:up                                # PostgreSQL in Docker, on port 5433
pnpm --filter @warren/web demo:seed       # the synthetic household; also applies migrations
pnpm dev                                  # http://localhost:3000
pnpm worker                               # background syncs and exchange rates
```

Sign in with `DEMO_EMAIL` and `DEMO_PASSWORD` from `.env`. Your own user is created with
`pnpm user:create you@example.com`.

| Command | What it does |
|---|---|
| `pnpm check` | Types, lint, all tests, production build. The database must be running |
| `pnpm --filter @warren/web e2e` | The browser journey |
| `pnpm --filter @warren/web try:plaid` | Runs the Plaid adapter against the sandbox. Refuses unless `PLAID_ENV=sandbox` |
| `pnpm --filter @warren/web try:plaid-sync` | Runs the whole pipeline on sandbox data with a throwaway user: sync into the database, detection, projection. Cleans up after itself |
| `pnpm --filter @warren/web try:snaptrade` | Checks signing and registration with a throwaway SnapTrade user |

With the Plaid and SnapTrade keys blank, the connect buttons are hidden and Warren runs on
imported statements and hand-entered accounts.

### 13.2 A map of the code

| To understand | Read |
|---|---|
| The headline, spare, the shortfall test | `packages/core/src/cashflow.ts` |
| Kept, coverage, usual pace | `packages/core/src/periods.ts` |
| Recurring detection | `packages/core/src/recurring/detect.ts`, `interval.ts` |
| Keeping series identity and user decisions | `packages/core/src/recurring/reconcile.ts` |
| Transfer pairing | `packages/core/src/transfers.ts` |
| Money, rates, net worth | `packages/core/src/money.ts`, `fx.ts`, `networth.ts` |
| Merchant names | `packages/core/src/merchants/normalise.ts`, `known.ts` |
| The shared types and API contracts | `packages/core/src/model.ts`, `packages/core/src/api/schemas.ts`, `api/client.ts` |
| The demo household | `packages/core/src/testing/demo.ts` |
| The provider interface | `packages/providers/src/types.ts` |
| Plaid, SnapTrade | `packages/providers/src/plaid.ts`, `snaptrade.ts` |
| Statement parsers | `packages/providers/src/import/cibc-csv.ts`, `ofx.ts`, `index.ts` |
| Tables | `packages/db/src/schema.ts` |
| De-duplication | `packages/db/src/queries/transactions.ts` |
| History ranges | `packages/db/src/queries/accounts.ts` (`recordHistory`) |
| Token encryption | `packages/db/src/crypto.ts` |
| The sync engine | `apps/web/src/server/sync/run-sync.ts` |
| What runs after new data | `apps/web/src/server/sync/analyse.ts` |
| Statement import rules | `apps/web/src/server/sync/import-statement.ts` |
| The route wrapper | `apps/web/src/server/api/handler.ts`, `body.ts`, `webhook.ts` |
| How responses are assembled | `apps/web/src/server/api/views.ts` |
| Queues and the worker | `apps/web/src/server/jobs/queues.ts`, `worker.ts` |
| Sign-in | `apps/web/src/server/auth/auth.ts` |
| Which adapters exist | `apps/web/src/server/providers.ts` |
| "Today" | `apps/web/src/server/today.ts` |
| Routes | `apps/web/src/app/api/v1/` |
| Home | `apps/web/src/app/(app)/page.tsx`, `apps/web/src/components/home/` |
| The sum's wording and the chart's geometry | `apps/web/src/lib/sum.ts`, `chart.ts` |
| Broken-connection wording | `apps/web/src/lib/connection-health.ts` |
| Design tokens | `apps/web/src/app/globals.css` |
| The browser journey | `apps/web/e2e/journey.spec.ts` |
| Every decision and its reason | `docs/engineering-design.md`, section 19 |
| Every product rule | `docs/specs/2026-12-09-warren-phase-1-design.md`, sections 13 and 14 |
