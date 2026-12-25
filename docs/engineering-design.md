# Warren: engineering design

Date: 2026-12-09
Status: built. Plaid has been run end to end against its sandbox. SnapTrade's request
signing and user registration are confirmed against the live service; its accounts and
holdings await a connected brokerage. No real bank or brokerage is connected yet.
Where an older passage and the code disagreed, the passage has been corrected in place or
points to the later rule.

This document records how Warren is built and why. Each decision lists what was
chosen, the reasoning, and the alternatives that were turned down. The feature
scope for the first phase lives in
[the Phase 1 spec](specs/2026-12-09-warren-phase-1-design.md); this
document covers the engineering behind it and is meant to stay current as the
system grows.

## Contents

1. [What Warren is](#1-what-warren-is)
2. [Principles that drive the design](#2-principles-that-drive-the-design)
3. [System overview](#3-system-overview)
4. [Tech stack](#4-tech-stack)
5. [Repository layout](#5-repository-layout)
6. [Data aggregation](#6-data-aggregation)
7. [Sync engine](#7-sync-engine)
8. [Domain logic](#8-domain-logic)
9. [Data model](#9-data-model)
10. [API](#10-api)
11. [Sign-in and authorisation](#11-sign-in-and-authorisation)
12. [Security and privacy](#12-security-and-privacy)
13. [Web client](#13-web-client)
14. [Mobile path](#14-mobile-path)
15. [Testing](#15-testing)
16. [Development and deployment](#16-development-and-deployment)
17. [Costs](#17-costs)
18. [Risks](#18-risks)
19. [Decision log](#19-decision-log)

---

## 1. What Warren is

Warren is a personal finance tracker for Canadians. It connects bank, credit
card and brokerage accounts, and leads with one question banks answer badly:
*am I covered until payday, and what is spare after everything I am already
committed to?*

It is intended to become a product for other people, starting with Canadians
who manage their own investments. The first user is the founder, with CIBC and
Questrade accounts. The repository and the product are both named
Warren.

## 2. Principles that drive the design

Three ideas explain most of the choices below.

### 2.1 Change 3%, keep the rest

Warren copies the layout people already know from Monarch and Mint: accounts,
transactions, net worth. Reinventing that costs effort and confuses users. The
effort goes into three differences:

1. **A "covered until payday" home screen with no chores** instead of a
   budget: one statement, the sum behind it, what was kept last pay period,
   and nothing to categorise or maintain.
2. **Canada-first**: Canadian institutions, CAD, registered accounts.
3. **Sync that never dead-ends**: a broken connection always has a fallback.

Engineering consequence: use well-known, boring technology for the 97% and
spend the complexity budget on recurring detection, the cash-flow projection
built on it, the provider layer and the import fallback.

### 2.2 Asymmetric upside

Prefer work whose cost is small and capped but whose value is open-ended, and
avoid work that is expensive before the core is proven.

| Decision | Capped cost | Open-ended value |
|---|---|---|
| Provider interface | A little structure up front | Every future institution is an add-on |
| Own recurring detector | Pure computation | The engine behind the headline figure |
| Left-to-spend projection | A small function over detector output | A reason to open the app every week |
| API-first server | Slightly more code than direct page queries | A mobile app without a backend rewrite |
| Multi-currency from day one | An extra column and a rates table | Avoids rewriting every table later |
| `user_id` on every row from day one | Trivial | Avoids the single-user-to-multi-user rewrite |

Declined on the same reasoning: writing our own bank scrapers, building mobile
apps before the core works, billing before there are users.

### 2.3 Pure core, thin edges

The logic that makes Warren valuable (detecting recurring charges, projecting
cash flow, pairing transfers, computing net worth) is written as plain functions: data in, data
out, no database and no network. Everything that talks to the outside world
sits at the edges. This makes the valuable part easy to test, easy to reuse on
a phone, and immune to changes in providers.

## 3. System overview

```mermaid
flowchart LR
  subgraph Clients
    W[Web app]
    M[Mobile app, Phase 3]
  end

  subgraph Server["Next.js server"]
    API[HTTP API /api/v1]
    AUTH[Sign-in]
    SYNC[Sync engine]
    JOBS[Scheduler]
  end

  subgraph Core["packages/core (pure)"]
    REC[Recurring detector]
    TRF[Transfer detector]
    NW[Net worth]
    CF[Cash-flow projection]
  end

  subgraph Providers["packages/providers"]
    P1[Plaid adapter]
    P2[SnapTrade adapter]
    P3[Import adapter]
    P4[Manual adapter]
  end

  DB[(PostgreSQL)]
  PLAID[Plaid]
  SNAP[SnapTrade]
  BOC[Bank of Canada rates]

  W --> API
  M --> API
  API --> AUTH
  API --> DB
  API --> SYNC
  API --> CF
  JOBS --> SYNC
  SYNC --> P1 & P2 & P3 & P4
  SYNC --> REC & TRF & NW
  SYNC --> DB
  P1 --> PLAID
  P2 --> SNAP
  PLAID -. webhooks .-> API
  SNAP -. webhooks .-> API
  JOBS --> BOC
```

**How data moves:**

1. The user connects an institution. The provider's own hosted login handles
   credentials; Warren receives a token.
2. The sync engine asks the provider adapter for accounts and activity.
3. The engine converts the results to Warren's common model, removes
   duplicates and writes them to the database.
4. The engine runs the pure core over the stored data: transfers, then
   recurring series, then a balance snapshot.
5. Clients read results through the API. The left-to-spend figure is computed
   at this point from stored balances and series.

The clients and the core never talk to a provider. Only the sync engine does,
and only through the provider interface.

## 4. Tech stack

### 4.1 Summary

| Layer | Choice |
|---|---|
| Language | TypeScript, strict mode |
| Runtime | Node.js LTS |
| Monorepo | pnpm workspaces |
| Web framework | Next.js (App Router) |
| API | Next.js route handlers, REST under `/api/v1` |
| Validation | Zod |
| Database | PostgreSQL |
| Database access | Drizzle ORM and Drizzle migrations |
| Sign-in | Better Auth (self-hosted) |
| Client data fetching | TanStack Query |
| Styling | Tailwind CSS |
| Charts | Hand-built SVG; no chart library |
| Background jobs | pg-boss (queue stored in PostgreSQL) |
| Bank data | Plaid |
| Brokerage data | SnapTrade |
| Exchange rates | Bank of Canada Valet API |
| Tests | Vitest; Playwright for end-to-end |
| Local services | Docker Compose (PostgreSQL only) |
| Mobile, Phase 3 | Expo (React Native) |

### 4.2 Language: TypeScript everywhere

**Why.** One language covers the server, the web client, the shared logic and
the future phone app. The types for an account or a transaction are written
once and checked at every boundary. For a solo developer this removes a whole
class of mismatch bugs and halves the context-switching.

**Turned down.**
- *Python server with a TypeScript front end.* Python has strong data
  libraries, but Warren's analysis is date arithmetic and grouping, not
  statistics. Two languages means two sets of types kept in step by hand.
- *Go or Rust server.* Faster, but Warren is limited by provider response
  times, not by its own processing. The speed would buy nothing.

### 4.3 Web framework: Next.js

**Why.** It serves pages and API routes from one deployable unit, it is the
most widely used React framework so help and hosting are easy to find, and it
deploys to many hosts.

**Constraint we impose.** Next.js allows pages to query the database directly.
Warren does not use that. Pages fetch through `/api/v1` like any other client
(see [section 10](#10-api)).

**Turned down.**
- *Separate API server (Fastify, Hono, NestJS) plus a separate front end.*
  Cleaner separation, but two deployables and two build pipelines for one
  developer. The API routes can be lifted into a standalone server later
  without changing their contracts, because they hold no page logic.
- *Remix, SvelteKit.* Capable, but they share less with React Native, which is
  the planned mobile route.

### 4.4 Database: PostgreSQL

**Why.** Financial data is relational: users own connections, which own
accounts, which own transactions. PostgreSQL gives real transactions (a sync
either fully lands or does not), strict types, good date and aggregate
functions for net worth history, and row-level security as a second line of
defence in Phase 3. Every host offers it.

**Turned down.**
- *SQLite.* Ideal for a single-user local app, and it was the right answer had
  Warren stayed personal. It becomes awkward with many concurrent users and
  background workers.
- *MongoDB or another document store.* The data has a fixed shape and many
  joins. A document store gives up integrity checks that money data needs.
- *Firebase, Supabase as the whole backend.* Fast to start, but they pull
  logic into vendor-specific rules. Supabase remains an option purely as a
  PostgreSQL host.

### 4.5 Database access: Drizzle

**Why.** The schema is written in TypeScript, so table definitions and
application types cannot drift apart. Queries read like SQL, which matters for
the aggregate queries behind net worth. It has no heavyweight runtime.

**Turned down.**
- *Prisma.* More popular and easier for simple reads and writes, but its
  query language is awkward for grouped and windowed queries, and it adds a
  separate schema language and a generated client.
- *Raw SQL.* Full control, no type safety on results.

### 4.6 API style: REST with shared Zod schemas

**Why.** Plain HTTP and JSON can be called from a browser, a phone, a script
or a future partner. Zod schemas in `packages/core` describe every request and
response; the server validates with them and the client derives its types from
them, so both ends stay in step without code generation.

**Turned down.**
- *tRPC.* Excellent type safety with less code, but it ties clients to
  TypeScript and to its own transport. If a native Swift app or a public API
  is ever wanted, REST is already there.
- *GraphQL.* Solves over-fetching across many client types. Warren has two
  clients with near-identical needs; the extra schema layer is not earned.
- *Next.js server actions.* Convenient for the web, unusable from a phone app.

### 4.7 Sign-in: Better Auth

**Why.** It runs inside our server and stores users in our PostgreSQL
database, so the user list is not held by a third party. It supports cookie
sessions for the web and bearer tokens for the phone app, and has an Expo
integration. Today only cookie sessions are set up: no bearer-token plugin is
configured, and sign-in for the phone app is future work. For a product holding financial data, "your identity never leaves
our database" is a simpler privacy position.

**Turned down.**
- *Clerk, Auth0.* Faster to add and well polished, but the user list lives
  with the vendor and pricing is per active user.
- *Auth.js (NextAuth).* Mature, but designed around browser sessions; phone
  support takes extra work.
- *Writing our own.* Password handling is a place where mistakes are costly
  and invisible.

### 4.8 Background jobs: pg-boss

**Why.** Sync runs must happen daily, retry on failure and never overlap for
the same connection. pg-boss keeps its queue inside PostgreSQL, so there is no
extra service to run. Scheduling, retries with backoff and "one job per
connection at a time" are built in.

**Turned down.**
- *BullMQ with Redis.* The standard choice, but it adds a second data store
  to run and back up.
- *A plain timer inside the server.* Loses jobs on restart and cannot prevent
  overlap across multiple server instances.
- *Hosted schedulers (Vercel Cron, Inngest).* Tie the design to one host.
  Reconsider at deployment time.

**Hosting note.** pg-boss needs a long-running process. Serverless hosts do
not provide one, which affects the hosting choice in
[section 16](#16-development-and-deployment).

### 4.9 Web client libraries

- **TanStack Query** handles fetching, caching and refetching from the API.
  It also runs in React Native, so the data layer is reused on the phone.
- **Tailwind CSS** keeps styling next to the markup with no separate
  stylesheet to maintain. Its React Native equivalent (NativeWind) makes the
  later port easier.
- **Charts are hand-built SVG**, with the geometry in
  `apps/web/src/lib/chart.ts` so it can be unit-tested. Recharts was the
  first choice and was never installed; it is not a dependency.

### 4.10 Package manager: pnpm workspaces

**Why.** The repo holds several packages that depend on each other. pnpm links
them without publishing, installs quickly and refuses imports of undeclared
dependencies, which enforces the dependency rule in section 5.

**Turned down.**
- *npm workspaces.* Works, but slower and looser about undeclared imports.
- *Turborepo or Nx on top.* Build caching is worthwhile for large teams. Add
  Turborepo later if builds get slow; it layers over pnpm without changes.

## 5. Repository layout

```
apps/
  web/            Next.js app: pages, API routes, sync engine, job workers
  mobile/         empty until Phase 3 (Expo)
packages/
  core/           types, Zod schemas, money helpers, detectors, API client
  providers/      Provider interface and the four adapters
  db/             Drizzle schema, migrations, query functions
docs/
```

**Dependency rule.**

```
core        depends on nothing in the repo
providers   depends on core
db          depends on core
web         depends on core, providers, db
mobile      depends on core only
```

**Why this split.**

- `core` has no server-only dependencies, so it runs unchanged on a phone. The
  recurring detector can run on a device if that is ever useful.
- `providers` is isolated because it is the part most likely to change:
  aggregators alter their APIs, new ones appear, pricing shifts.
- `db` is separate so that only one package knows table and column names.
- `mobile` may depend only on `core`. It can never reach the database or a
  provider secret, by construction.

## 6. Data aggregation

This is the highest-risk area and the one where competitors draw the most
complaints.

### 6.1 Strategy: several providers behind one interface

No single aggregator covers Canadian banks and Canadian brokerages well.
Warren uses a specialist for each and hides the difference behind an
interface:

```ts
interface Provider {
  readonly id: Source; // "plaid" | "snaptrade" | "import" | "manual"
  // Pass the stored connection to sign in again to it, not to make a new one.
  beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession>;
  // Returns what to store: institution, provider item id, access token.
  completeConnect(userId: string, payload: unknown): Promise<NewConnection>;
  fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]>;
  fetchActivity(conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage>;
  fetchHoldings?(conn: ConnectionRef): Promise<RawHolding[]>;
}
```

This matches `packages/providers/src/types.ts`. The cursor may be null, both
going in and in the `ActivityPage` that comes back. Two more methods,
`remove(conn)` and `verifyWebhook(...)`, are not part of the shared interface:
they sit on the concrete Plaid and SnapTrade adapters, because the import and
manual sources have nothing to revoke and receive no webhooks.

The rest of the system knows only this interface. Swapping Plaid for another
aggregator, or adding a direct Questrade adapter, touches one file.

### 6.2 Banks and cards: Plaid

**Why.** Plaid supports CIBC in Canada, including transactions. Its sync
endpoint returns only what changed since a cursor, which makes daily refreshes
cheap and makes de-duplication straightforward. The trial plan gives real data
for up to 10 connections at no cost, enough to build and prove Phase 1.

**Turned down.**
- *Flinks.* Canadian and strong on local coverage, but sold to businesses
  through sales contracts, with no self-serve developer tier.
- *MX, Finicity.* Enterprise sales only.
- *SimpleFIN Bridge.* Cheap and friendly to personal projects, but Canadian
  coverage is thin and it is not built for distributing a product.
- *Scraping the bank's website.* Breaks whenever the bank changes a page,
  requires storing bank passwords, and violates the bank's terms.

### 6.3 Brokerages: SnapTrade

**Why.** SnapTrade specialises in brokerages and supports Questrade as a
generally available integration using Questrade's own OAuth login. It also
covers Wealthsimple and reports Canadian registered account types. Access is
read-only.

**Turned down.**
- *Plaid Investments.* One integration instead of two, but Canadian brokerage
  coverage is Plaid's weak area, and brokerage sync failures are the most
  common complaint about Monarch.
- *Questrade's own API directly.* Free and works well for one person, but
  each user would need to generate their own API token, which is not a
  workable sign-up flow for a product, and it covers one brokerage only. It
  remains a possible extra adapter.

### 6.4 Fallback: statement import

Two parsers: CIBC's CSV export, and OFX/QFX, the standard download format most
Canadian banks offer. Import is a provider like any other, so imported and
synced data flow through the same pipeline and de-duplication.

This is deliberate product strategy, not only a safety net. When an aggregator
connection fails, the user still gets their data in.

A column-mapping screen for arbitrary spreadsheets was turned down for
Phase 1: a large piece of interface for a rare case.

### 6.5 Manual accounts

A house, a car, cash, a private loan. Implemented as a provider with no
fetching, so net worth is complete without special cases elsewhere.

## 7. Sync engine

### 7.1 Triggers

| Trigger | Purpose |
|---|---|
| Daily schedule | Baseline freshness for every connection |
| Provider webhook | Sync early when the provider says new data is ready |
| "Refresh now" | User-initiated |
| After connect or import | Immediate first load. A new connection also gets follow-up syncs 20 seconds, 90 seconds and 10 minutes later (decision 65) |

All four enqueue the same job. Separately, a daily job runs the analysis half of
the pipeline below for every user with a spending account, with no new data
(decision 99). pg-boss guarantees one running job per
connection, so a webhook arriving mid-sync cannot cause a double write.

**Why not real-time.** Banks post transactions in daily batches. Polling more
often costs provider calls and returns nothing new.

### 7.2 Pipeline

```
fetch (provider) → normalise → de-duplicate → write (one DB transaction)
  → detect transfers → detect recurring → snapshot balances → raise alerts
```

The write is a single database transaction: a failed sync leaves the previous
state intact and never half-applies.

### 7.3 De-duplication

The same real-world transaction can arrive twice: from a re-run sync, or from
both a sync and an imported statement.

*Superseded by spec section 13.3 (and decision 30 below), which the code
follows: fingerprints were replaced by source-aware matching on 2026-12-10.
Everything in this subsection about fingerprints is kept for the record only.*

- Each transaction stores the provider's id when one exists.
- Each also stores a **fingerprint**: a hash of account, date, amount and
  normalised description.
- An incoming row is skipped if its provider id or its fingerprint already
  exists on that account.
- Two real, identical same-day charges (two coffees at the same price) are
  preserved by counting occurrences within the incoming batch: if the batch
  contains two and the database has one, one is added.

**Why fingerprints instead of provider ids alone.** Imported statements have
no provider ids, and the import fallback is a core feature.

**Known limit.** A pending transaction can change amount or date when it
posts. Pending transactions are never stored (spec 13.2), so the posted one
arrives as a new row. A posted transaction that Plaid later changes is
updated in place by its provider id (decision 48). Imported files contain
posted transactions only.

### 7.4 Connection health

Every run records status, time, error code and a plain-language reason on the
connection.

| State | Meaning | What the user sees |
|---|---|---|
| `healthy` | Last run succeeded | Last-synced time |
| `degraded` | Temporary failure, retrying | Nothing until three failures in a row |
| `needs_reconnect` | Login expired or access revoked | Reconnect, or import a statement |

Existing data is always kept and shown with its date.

## 8. Domain logic

All of this lives in `packages/core` as pure functions.

### 8.1 Why Warren has its own recurring detector

Plaid sells a recurring-transactions add-on. Warren does not use it:

- It would not see imported or manually added data, so the fallback path
  would lose the headline feature.
- It adds a per-connection fee to the core feature.
- The left-to-spend figure is only as good as detection, so detection quality
  is the product. It needs to be tunable and testable by
  us.

### 8.2 Transfer detection

Runs first, because a monthly credit card payment looks exactly like a
subscription.

Pairs an outflow in one of the user's accounts with an inflow in another: same
amount, same currency, opposite sign, dates within three days. Paired rows are
marked as transfers and excluded from spending. Transfers between two spending
accounts are also excluded from recurring detection. Transfers out to a
non-spending account, such as a regular brokerage deposit, are passed to the
detector as possible regular savings, because money the user moves away every
month is committed in the same way a bill is.

### 8.3 Recurring detection

1. **Normalise the merchant.** Strip reference numbers, store numbers,
   locations and processor prefixes. Prefer the provider's merchant name.
2. **Group** by merchant and account.
3. **Fit an interval**: weekly, two-weekly, monthly, two-monthly, quarterly or
   yearly. At least three charges are needed (two for quarterly and yearly),
   with gaps inside a tolerance (monthly: plus or minus four days).
4. **Check amounts.** Amounts within 15% count as one series; a shift in an
   otherwise regular series is recorded as a price change.
5. **Score confidence.** Regular and stable is high. Irregular, variable, or
   matched only by name is low.
6. **Known-merchant list.** Lets a single charge, such as a yearly renewal,
   be proposed. Always low confidence.
7. **Classify** as a subscription (cancellable), a bill (fixed commitment),
   income (a recurring inflow) or a saving (a recurring transfer to a
   non-spending account).

The same steps run separately over outflows, inflows and savings transfers.
Recurring income needs two regular deposits from one source; its next expected
date is the payday the projection works towards.

High-confidence series show on the home screen at once. Low-confidence series
go to a review queue.

**Why rules instead of a machine-learning model.** Rules are explainable ("we
saw this charge on the 3rd of each of the last four months"), testable with
fixtures, and need no training data, which does not exist yet. A model can
replace step 5 later without touching anything else.

**Why a review queue.** Fully automatic detection shows false positives, which
erode trust in the headline number. Confirming everything is a chore. Splitting
by confidence gives a trustworthy home screen and a short review list.

**User decisions are stored separately from detection results** so that
re-running the detector never undoes a confirm, dismiss, rename or cancel.

### 8.4 Cancelled-subscription watch

When the user marks a series cancelled, the detector keeps matching new
transactions against it. A match raises an alert. This costs almost nothing on
top of detection and answers a question no bank does.

### 8.5 Cash-flow projection

The headline figure. A pure function over spending-account balances and active
recurring series.

- **Spending accounts**: chequing accounts and credit cards by default; the
  user can change the flag on chequing, savings and credit card accounts, and
  on no other (decision 101).
- **Spendable now** = chequing balances minus credit card balances owed.
- **Horizon** = the next expected date of the regular pay, or the first day
  of next month if no regular income has been detected. The regular pay is
  chosen by its monthly-equivalent amount (decision 59, spec 13.8).
- **Left to spend** = spendable now minus every expected subscription, bill
  and saving occurrence before the horizon, plus income expected from a
  second source before it (decision 58).
- **Look-ahead** = expected charges and income for the next 30 days with a
  running balance, and the lowest projected point.

Since 2026-12-09 the interface calls this value **spare** and the headline
states whether the user is **covered** (spec section 14). The same module
gains four small pure functions, all over data Warren already holds:

| Function | Returns |
|---|---|
| `keptByPeriod` | For each completed pay period, the signed sum of spending-account transactions |
| `projectCashFlow` with `setAside` | Spare and a look-ahead that start below spendable now by the amount set aside |
| `projectCashFlow` with `hypothetical` | The same projection with one extra outflow, for the what-if |
| `usualPace` | Median day-to-day spending by this day of past pay periods, and the current period's |

**Why this is the headline.** Canadian surveys in 2026 put everyday cost of
living first among money worries (64% name grocery costs as their biggest
budget pressure; money is the top source of stress for 43%). The question
behind that is "am I okay, and can I afford this?", which a list of
subscriptions answers only indirectly. It is also a question people ask
weekly, where a subscription audit happens a few times a year, so it gives a
reason to open the app. The survey evidence is about worries, not feature
demand; choosing this feature in response is a product judgement.

**Why it is cheap.** It needs nothing the recurring detector does not already
produce, apart from running the same detection over inflows to find paydays.

**Why credit card balances are subtracted.** Most spending happens on cards,
so a chequing balance alone overstates what is available. Netting the two
gives the same answer whichever way the user pays.

**Why only confirmed and high-confidence series count.** A headline built on
guesses would be wrong in ways the user cannot see. The screen says how many
charges the figure rests on and how many are awaiting review, so the user can
judge it.

**Why computed on request, not stored.** It depends on today's date and
changes every day without any new data arriving. Storing it would create a
value that goes stale silently.

**Not advice.** The figure is arithmetic on the user's own data. Warren does
not tell the user what to do with it.

**Limit.** Irregular spending such as groceries and fuel is not projected,
because that requires categories and history (Phase 2). The figure is "left
after commitments", and the interface labels it that way.

### 8.6 Net worth

One balance snapshot per account per day, in the account's own currency. Net
worth for a date is the sum of that day's snapshots converted to CAD.

**Why snapshots instead of recomputing from transactions.** Brokerage values
move with the market, not with transactions, and providers do not always give
complete history. A stored daily balance is exact for the day it was taken.

**Limit.** History begins on the day an account is connected. Back-filling
earlier balances from transaction history is possible for bank accounts and is
left for Phase 2.

### 8.7 Money and currency

- Amounts are stored as **integers in minor units** (cents) with a currency
  code. Floating-point numbers cannot represent 0.10 exactly and produce
  rounding errors in sums.
- Amounts are stored in their **original currency** and converted only for
  display. Converting on write would bake in one day's rate permanently.
- Rates come from the **Bank of Canada Valet API**: official, free and without
  an API key. A missing day falls back to the most recent earlier rate.

## 9. Data model

```mermaid
erDiagram
  users ||--o{ connections : owns
  connections ||--o{ accounts : provides
  accounts ||--o{ transactions : has
  accounts ||--o{ holdings : has
  accounts ||--o{ balance_snapshots : has
  users ||--o{ recurring_series : has
  recurring_series ||--o{ transactions : groups
  recurring_series ||--o{ recurring_price_changes : records
  users ||--o{ alerts : receives
```

The diagram shows the first ten tables. The table below lists all seventeen in
`packages/db/src/schema.ts`.

| Table | Key fields |
|---|---|
| `users` | managed by Better Auth |
| `sessions`, `auth_accounts`, `verifications` | Better Auth's own tables: sign-in sessions, the hashed password, and verification values |
| `connections` | provider, institution, provider item id, encrypted token, cursor, status, consecutive failures, last synced, last error code and reason |
| `provider_users` | provider, the provider's id for this user, encrypted secret. SnapTrade needs it before any connection exists |
| `accounts` | connection, provider account id, name, type, registered type, currency, balance, `balance_as_of`, `history_from`, `history_through`, spending-account flag |
| `history_ranges` | account, start, end (both included): a stretch of days for which the account's transactions are held in full. Stretches that touch or overlap are stored as one |
| `transactions` | account, date, amount, currency, raw description, merchant, provider category, source, provider id, transfer pair, series |
| `holdings` | account, symbol, name, quantity, value, currency, as-of date |
| `balance_snapshots` | account, date, balance, currency |
| `recurring_series` | account, merchant, user-set name, kind (subscription, bill, income, saving), direction, interval, amount, currency, amount kind (fixed or variable), confidence, status, confirmed, last date, next expected, occurrences |
| `recurring_price_changes` | series, date, old amount, new amount |
| `alerts` | type, series or connection, de-duplication key, message, created, read, resolved, emailed |
| `fx_rates` | date, from, to, rate |
| `set_asides` | amount, currency, created, released |
| `user_state` | when Home was last opened; whether warnings are emailed (no row means yes) |

**Design choices.**

- **`user_id` on every user-owned table**, not only reachable through joins.
  Every query filters on it directly, which is simpler to verify and allows
  PostgreSQL row-level security to be switched on later.
- **Raw description is kept alongside the normalised merchant.** Normalisation
  rules will improve; keeping the original lets them be re-run.
- **Registered type is its own column** (TFSA, RRSP, FHSA, none) so Phase 2
  contribution tracking needs no migration of existing rows.
- **Soft state, hard data.** Detection results can be rebuilt from
  transactions at any time. Transactions and snapshots are never rebuilt.
- **Indexes** on `(account_id, date)`, `(user_id, date)`, `(series_id)` and
  a unique `(account_id, provider_id)` for the transactions table, which is
  the only one expected to grow large. There is no fingerprint column or
  index: superseded by spec section 13.3.
- **History is recorded, not inferred.** `history_ranges` holds the stretches
  of days each account's transactions are complete for; the newest unbroken
  stretch is copied to `accounts.history_from` and `history_through`
  (decisions 60 and 61).

## 10. API

REST under `/api/v1`. The full route list is in the Phase 1 spec.

**API-first rule.** Web pages call the API; they do not query the database.

*Why.* The phone app in Phase 3 needs an API. If pages read the database
directly, that API would be written later, in a hurry, as a second code path
with its own bugs. Building it first means the phone app is a new client for a
finished, already-exercised backend.

*Cost.* One extra network hop on page load and a little more code. Accepted.

**Conventions.**

- Versioned from the start (`/v1`) so the phone app, which users update
  slowly, can keep working when the API changes.
- Every request body and response is a Zod schema in `packages/core`.
- Errors share one shape: `{ error: { code, message } }`.
- Lists are paginated by cursor, not page number, so results stay stable as
  new transactions arrive.
- Webhook routes verify the provider's signature and carry no session.

## 11. Sign-in and authorisation

- Email and password through Better Auth. Passwords are hashed by the library.
- Sessions are cookie-only: HTTP-only cookies, kept in the database. No
  bearer-token sign-in is configured. Sign-in for the phone app is future
  work.
- **Authorisation is by ownership.** Every query function in `packages/db`
  takes a `userId` as a required first argument. There is no way to call one
  without it, so a route cannot forget the filter.
- Sign-up is open unless `ALLOW_SIGN_UP=false`; an address must be confirmed before the
  first sign-in. The production Compose file keeps sign-up off until the operator turns
  it on.
- **Requests from other sites.** A request that can change something (anything but
  GET and HEAD) must carry an Origin equal to `APP_URL` or to the host it was sent to.
  One the browser marks as cross-site through `Sec-Fetch-Site` is refused even with no
  Origin. A request with neither header (curl, a future phone app) still needs the
  session cookie. This check runs before the rate limit, so another site cannot use up
  a user's allowance.

## 12. Security and privacy

Warren holds read access to people's finances. The design assumes the database
could leak and limits what a leak would expose.

| Measure | Reason |
|---|---|
| Read-only provider access | Warren cannot move money or place trades, so neither can an attacker who gets in |
| Hosted provider logins | Bank passwords never reach Warren's servers |
| Provider tokens encrypted at rest with AES-256-GCM, key in an environment variable | A stolen database alone does not yield usable tokens |
| Secrets only in `.env`, which is git-ignored | Keys never enter version control |
| Imported files parsed then discarded | No store of raw statements to lose |
| Statement files git-ignored | Real financial data cannot be committed by accident |
| Webhook signature checks | Stops forged "new data" calls |
| `userId` required by every query | Prevents one user reading another's data |
| No financial data in logs | Logs are the most commonly leaked artefact |
| Error answers carry a fixed message; logs carry a request id, method and path only | An error's own text can quote SQL and the values in it; a stack trace maps the code for an attacker |
| API answers marked `no-store` | Balances must not be kept by a shared cache or the browser |
| Content-Security-Policy and hardening headers on every response (decisions 72 to 74) | Limits what injected markup could load or run, and stops other sites framing the app |
| Rate limits on every API route (decisions 75, 76) | Bounds what a stolen session, a script or a flood of webhooks can do, and what Plaid and SnapTrade bill for |
| Settings checked at start, never printed (decision 78) | A missing key fails loudly at once instead of on some user's request; a log never holds a secret |
| `pnpm audit --prod` in CI, failing on high severity | Known holes in what ships are caught before they merge |

The rules for each header, the exact policy and the limits live in
`apps/web/src/server/api/security-headers.ts` and `ratelimit.ts`. What is and is not
covered is summarised in `SECURITY.md`.

**Before any user other than the founder** (Phase 3): Plaid production
approval, a privacy policy, a review against PIPEDA, Canadian data residency
for hosting, a decision on incorporating, and row-level security in
PostgreSQL as a second barrier.

## 13. Web client

| Screen | Purpose |
|---|---|
| Home | Whether the user is covered until payday and the sum behind the spare figure, the 30-day chart with a what-if, what was kept last pay period, a digest of what changed, upcoming charges, then recurring totals, review queue and net worth summary (spec section 14) |
| Recurring (`/recurring`) | Subscriptions, bills, savings and income, with totals per month or per year, the review queue, and what has stopped or been hidden |
| Regular charge (`/recurring/[id]`) | One charge's own page: every time it was charged, price changes, rename, change of kind, cancel, "this does not repeat" |
| Accounts (`/accounts`) | Balances, holdings under each investment account, connection health, add connection, manual account, import |
| Brokerage return (`/accounts/connected`) | Finishes a SnapTrade connection after the brokerage sends the user back |
| Transactions | Search across accounts; transfer and recurring markers |
| Net worth | History and breakdown |
| Sign-in (`/sign-in`) | Email and password |

There is no Investments screen. One was planned; holdings are shown on
Accounts instead (spec 14.12).

The home screen is the product's argument, so it is designed first and
proposed as a mockup before being built. Visual design is not fixed by this
document.

## 14. Mobile path

**Choice: Expo (React Native), in Phase 3.**

**Why.**
- Shares TypeScript, `packages/core`, the API client and TanStack Query with
  the web app.
- Development works on Windows; iPhone builds run in Expo's cloud build
  service, so no Mac is required.
- The same code ships to Android.
- Plaid publishes a React Native SDK for its connection flow. SnapTrade's flow
  is a hosted page that opens in an in-app browser.

**Turned down.**
- *Native Swift.* Best possible feel and full access to widgets and Apple
  Watch, but needs a Mac, duplicates every type and rule in a second
  language, and gives no Android app. Small native pieces can be added to an
  Expo app later if widgets are wanted.
- *Wrapping the website (Capacitor, or a web view).* Fastest to ship, but
  feels like a website and risks App Store rejection as a thin wrapper.
- *Progressive web app only.* No App Store presence and weak notifications on
  iPhone.

**What Phase 1 does to prepare.** API-first server, a sign-in library that
can issue bearer tokens (not yet configured; see section 11), `core` kept
free of server-only code, and a reserved `apps/mobile` folder.

## 15. Testing

| Layer | Approach | Why |
|---|---|---|
| Cash-flow projection | Unit tests with fixed dates and balances | The headline figure; must be reproducible by hand |
| Recurring and transfer detectors | Unit tests over fixture transactions | Pure functions; the product's value; many edge cases |
| Importers | Sample CIBC CSV and OFX files, including malformed ones | File formats are where surprises live |
| Sync engine | Against a fake provider | Tests cursors, retries and de-duplication without a network |
| Query functions | Against a real PostgreSQL in Docker | Mocks of a database hide real query errors |
| API routes | Authorisation tests on every route | Cross-user leaks are the worst possible bug |
| Provider adapters | Unit tests with a stand-in `fetch`; and trial scripts run by hand against Plaid's sandbox and the live SnapTrade service (`try:plaid`, `try:plaid-sync`, `try:snaptrade`) | The scripts need credentials and a network, so they are not part of the suite |
| Critical journeys | Playwright (`apps/web/e2e/journey.spec.ts`): sign in, add two accounts by hand, import a statement into each, then use Home. It connects to no provider | Confirms the pieces work together, with no provider keys |

No test needs a real bank account. Fixtures are synthetic; real statements are
never committed.

## 16. Development and deployment

### 16.1 Local development

- PostgreSQL runs in Docker Compose. Everything else runs directly with Node.
- A tunnelling tool gives the machine a temporary public address so Plaid and
  SnapTrade can deliver webhooks and redirects.
- `.env.example` lists every variable; real values go in `.env`.
- Plaid and SnapTrade sandboxes are used by default. Real institutions are
  enabled with production-trial keys only when testing with the founder's own
  accounts.

**Why local first.** Phase 1 has one user. Hosting adds cost, configuration
and an exposed surface holding real financial data before the product is
proven.

### 16.2 Deployment

The constraints:

- A **long-running process** is needed for the job worker, which rules out
  purely serverless hosting for that part.
- **Canadian data residency** is preferable for a Canadian finance product.
- Managed PostgreSQL with automated backups.

What exists (decision 79): one `Dockerfile` with two targets, `web` (Next's
standalone server, run as an unprivileged user) and `worker` (the worker's TypeScript
run with tsx), and `docker-compose.prod.yml`, which runs both with PostgreSQL on one
machine behind a TLS proxy the operator supplies. No setting is baked into an image.
`GET /api/health` reports whether the app is up and reaches its database. How to run it,
the settings, `TRUST_PROXY`, backups and key rotation are in `docs/deploy.md`.

The likely production shape is still a container host with a Canadian region plus
managed PostgreSQL in the same region. Because the app is a standard container and the
queue lives in PostgreSQL, no code depends on a particular host. Rate-limit counts are
held in memory, so running more than one web container needs a shared store first.

### 16.3 Continuous integration

GitHub Actions (`.github/workflows/ci.yml`) runs on pushes to `main` and on
every pull request. One job, with a PostgreSQL 17 service container: install
with a frozen lockfile, type check, lint, all tests (unit, database and
route), then a production build. A second job runs `pnpm audit --prod` and fails on
any high or critical advisory in a production dependency. It does not run the Playwright journey or
the sandbox trial scripts; those are run by hand, the scripts because they
need provider keys.

## 17. Costs

| Item | Phase 1 | Later |
|---|---|---|
| Plaid | Free trial plan, 10 connections | Per-connection monthly fee; exact Canadian price shown during the production application |
| SnapTrade | Developer tier; pricing unconfirmed | Per-connected-user pricing; to be confirmed |
| Exchange rates | Free | Free |
| Hosting | None (local) | App host plus managed PostgreSQL |
| Apple Developer Program | None | US$99 a year, at mobile launch |
| Expo builds | None | Free tier, then paid if build volume grows |

**Consequence for the business model.** Each connected institution carries a
recurring provider fee, so a permanently free tier with live bank sync loses
money per user. A free tier, if offered, would be import-only. Pricing is a
Phase 3 decision, but the cost structure is fixed by this design.

## 18. Risks

| Risk | Likelihood | Effect | Response |
|---|---|---|---|
| Plaid's CIBC connection is unreliable | Medium | Core data missing | Import fallback; provider interface allows adding Flinks later |
| Plaid production approval is refused or slow | Medium | Cannot pass 10 connections | Apply early in Phase 3; import-only mode keeps the product usable |
| SnapTrade pricing is unworkable | Low to medium | Brokerage sync too costly | Direct Questrade adapter as an alternative; Plaid Investments as a third |
| Recurring detection gives false positives | High at first | Users distrust the home screen | Review queue; fixture tests grown from every miss |
| Spare figure is wrong or misread | Medium | The headline misleads | Count only confirmed and high-confidence series; show the sum behind the figure; payday shown so the user can correct it |
| A "to spend" figure encourages spending | Unknown; research did not settle it | The product works against its user | Headline states coverage, not spending money; kept and set-aside reward not spending; usual-pace comparison; wording is cheap to change again |
| Merchant names vary too much to group | Medium | Missed subscriptions | Keep raw descriptions; improve rules and re-run |
| A provider changes its API | Certain over time | One adapter breaks | Isolation in `packages/providers`; sandbox tests |
| Canadian open banking arrives and changes the market | Medium, timing unknown | Aggregator model shifts | Provider interface absorbs a new official source as one more adapter |
| Leak of financial data | Low | Severe | Section 12; read-only access limits the damage |
| Solo developer scope creep | High | Phase 1 never finishes | Fixed scope and a written definition of done |

## 19. Decision log

| # | Decision | Main reason |
|---|---|---|
| 1 | Build for Canadian self-directed investors first | A niche US-centred products serve poorly |
| 2 | "Left to spend" home screen; subscriptions and bills one level down (replaced subscription-first on 2026-12-09) | Answers the most common money worry and is asked weekly; reuses the detector |
| 3 | TypeScript across server, web, shared code and mobile | One set of types; one developer |
| 4 | pnpm monorepo with `core`, `providers`, `db`, `web`, `mobile` | Enforced boundaries; shared code for mobile |
| 5 | Next.js for pages and API in one deployable | Least operational work |
| 6 | Pages use the API, never the database | Mobile app needs the same API |
| 7 | REST with shared Zod schemas, versioned | Usable by any client; types stay in step |
| 8 | PostgreSQL | Relational money data; real transactions |
| 9 | Drizzle | Types from schema; SQL-like aggregates |
| 10 | Better Auth, self-hosted | User list stays in our database; web and phone |
| 11 | pg-boss for jobs | No extra service; queue lives in PostgreSQL |
| 12 | Plaid for banks, SnapTrade for brokerages | Each is strongest where the other is weakest in Canada |
| 13 | One provider interface for every source | Institutions become add-ons |
| 14 | Statement import as a first-class provider | Sync never dead-ends |
| 15 | Own recurring detector, rule-based | Works on all data; explainable; no per-connection fee |
| 16 | Transfers detected before recurring charges | Card payments would otherwise look like subscriptions |
| 17 | Confidence-split review queue | Trustworthy home screen without a confirm-everything chore |
| 18 | Integer minor units, original currency, convert on display | No rounding errors; no baked-in rates |
| 19 | Daily balance snapshots for net worth | Exact for market-valued accounts |
| 20 | `user_id` on every row from day one | No single-to-multi-user rewrite |
| 21 | Encrypted provider tokens; read-only access | Limits what a leak exposes |
| 22 | Daily sync plus webhooks and manual refresh | Matches how banks post data |
| 23 | Expo for mobile, in Phase 3 | Shared code; no Mac needed; Android included |
| 24 | Local development first, deploy after Phase 1 | No hosting risk or cost before the product is proven |
| 25 | Product and repo named Warren (the repo began as BunnyBank) | "Bank" is restricted in Canadian business names |
| 26 | Detect recurring income and regular savings with the same detector | Gives the payday horizon and a complete view of commitments at little cost |
| 27 | Net credit card balances against chequing for "spendable now" | Same answer however the user pays |
| 28 | Projection computed on request from confirmed and high-confidence series only | Never stale; never built on guesses |
| 29 | No feature may require the user to categorise or maintain data | Upkeep is the commonly reported reason people abandon trackers |
| 30 | De-duplicate by provider id, then by amount and date across sources, never by description (replaces fingerprints) | Plaid and a bank statement word the same transaction differently, so a description hash would let import-after-sync duplicate |
| 31 | Outflows negative, liabilities negative, adapters normalise | One convention makes spendable-now and net worth plain sums |
| 32 | Posted transactions only in Phase 1 | Pending charges change or vanish when they post and would orphan series links |
| 33 | Disconnecting keeps accounts and history unless purge is requested | The import fallback needs somewhere to land |
| 34 | Income only from non-transfer inflows on non-credit spending accounts | Refunds and card payments must not be mistaken for pay |
| 35 | A charge due on payday is not committed; an overdue charge still is | Avoids both double counting and dropping late charges |
| 36 | Price change needs more than 3% and more than twice the prior spread | Exchange-rate wobble on foreign subscriptions is not a price rise |
| 37 | Background jobs run in a separate worker process with catch-up on start | A development machine is not always on; Next.js is not a job runner |
| 38 | TypeScript pinned to 6.0.x rather than 7 | The lint tooling supports TypeScript below 6.1 only |
| 39 | Home headline states coverage ("Everything is covered until Friday's pay"); the figure is called spare and sits in the sum below (replaces "you have X to spend" on 2026-12-09) | A precise "to spend" figure can read as permission; research could not rule the risk out and the wording costs nothing |
| 40 | "Kept" per completed pay period, computed from transactions and never stored | Rewards not spending; needs no input from the user |
| 41 | "Set aside" is a note to Warren, not a transfer | Read-only access stays read-only; the user still gets a smaller spare figure |
| 42 | What-if is the projection function with one hypothetical occurrence; nothing is stored | A decision tool for free; arithmetic, not advice |
| 43 | Usual-pace comparison uses the user's own past pay periods, with no categories | A benchmark without a budget; first candidate to drop if it does not earn its place |
| 44 | Home shows a digest since the last visit and says when nothing needs the user | A tracker people can leave alone is one they keep |
| 45 | The 30-day chart marks only the lowest point on the line and shows money in and out as bars beneath | Per-charge markers cluttered the line and gave a $4 charge the weight of the rent |
| 46 | Plaid and SnapTrade are called over plain HTTPS, with no vendor SDK | Two small files that show every request; no dependency to keep in step; easy to test with a stand-in `fetch` |
| 47 | The Plaid adapter gathers every page of a sync before returning, and hands back the new cursor only then | Plaid requires a restart from the original cursor if data changes mid-sync; the engine already writes all-or-nothing |
| 48 | A changed Plaid transaction is updated in place by its provider id; only ids Plaid reports removed, or that went back to pending, are removed; pending transactions are never stored (corrected: this row first said remove-then-add) | Removals are applied after additions, so listing a changed transaction as both would delete it again; money counts once it posts (spec 13.2) |
| 49 | A webhook, once verified, only queues a sync. Its contents are not otherwise believed | The sync sees the truth for itself, including a broken sign-in, so there is one place where state changes |
| 50 | An adapter exists only when its keys are in the environment; the interface asks the API which kinds can be connected | The app runs fully on statement import with no keys, and never shows a button that cannot work |
| 51 | SnapTrade's per-user secret is kept encrypted twice: once per user, and inside each connection's sealed token | A sync needs nothing but the connection row, so the worker does not depend on the web server's context |
| 52 | Disconnecting tells the institution to forget the connection, then deletes the token even if that call fails | Access really ends; a provider outage cannot keep a token alive |
| 53 | Statement balances are accepted only when dated on or after the stored balance | An old statement must never rewind today's figure |
| 54 | History converts at the earliest known rate when none exists for an old date; today's figures never guess | A missing rate from years ago should not take down Home, but a wrong rate today would mislead |
| 55 | Request bodies are size-limited before they are read, including on unauthenticated webhook routes | Anyone can call a webhook address; memory use must not be theirs to choose |
| 56 | The browser journey runs against a real server and database, with its own user and synthetic statements written outside the repository | It tests what a person does; nothing real or generated is ever committed |
| 57 | Independent review after each large batch: one reviewer per area, a second told to refute each finding, then separate fixers with separate files | Thirty real defects were found this way that the tests had not caught |
| 58 | Spare includes income expected from a second source before payday, shown as its own term in the sum | Leaving it out understated spare for a household with two incomes; a separate term keeps the sum checkable by hand |
| 59 | The horizon is the regular pay, chosen by monthly-equivalent amount among weekly, two-weekly and monthly income; never a rare larger deposit | A quarterly or yearly deposit is larger on the day but is not what the household lives on until; picking it would push the horizon months away |
| 60 | Accounts record the stretches of days their history is complete for (history ranges); a typed balance never proves history | Kept needs to know which days are fully held. A single date could not describe a gap between two statements, and a balance says nothing about transactions |
| 61 | An empty account the bank reports is complete as far back as the fetch reached | No transactions is a true answer for those days; without this one unused account would hide every kept period |
| 62 | A deposit that arrived early is not expected again | It is already in the balance, so expecting it as well would count it twice in spare and on the chart |
| 63 | The chart sentence and the what-if verdict are worded from the same test as the headline, with `core` returning the figures | Two tests could disagree on the same screen; the browser only words what the server worked out |
| 64 | A connection this server cannot fetch from is never called up to date | A stored status of healthy means nothing when no adapter is set up to fetch; saying "up to date" would hide stale balances |
| 65 | A new connection gets follow-up syncs at 20 seconds, 90 seconds and 10 minutes | Banks hand over history in stages, and without a webhook reaching this server nothing else would bring the older transactions in |
| 66 | The SnapTrade adapter uses the current API: `accounts/all`, `positions/all`, `balances/v2` and `DELETE /connection` | Found by running against the live service: the addresses the adapter was first written to had been retired |
| 67 | Trial scripts exercise the adapters against the sandbox with a throwaway user and clean up after themselves | Unit tests on documented responses had already been wrong once; a real run is the check, and it must leave nothing behind |
| 68 | TypeScript stays on 6.0.3 | typescript-eslint does not support 7.0 yet (see decision 38) |
| 69 | A deposit worded as money back (refund, reversal, rebate, reimbursement) is never income | The regular pay sets the day Home counts to. In the Plaid sandbox run a monthly airline refund became payday |
| 70 | A fixed, regular charge in a food, drink, grocery or travel category is proposed for review, not counted, unless the merchant is on the known list | Nothing obliges the next one. Counting it would shrink "left to spend" for a habit. Asking once is cheaper than being wrong every period |
| 71 | A sync that fails because the provider retired an address is recorded at once and not retried | Trying again cannot help; only a new version of Warren can |
| 72 | The Content-Security-Policy is static and allows inline scripts; there is no per-request nonce | Cache Components serves pages from shells prerendered at build time, and their inline data scripts cannot carry a nonce made later. Next's guide says nonces need every page rendered per request. Scripts are still limited to this origin and Plaid's one script, and production never allows eval |
| 73 | Fixed security headers are set in `next.config.ts`; Strict-Transport-Security is added by `proxy.ts`, only when `APP_URL` is https | Config headers are frozen when the image is built, but the public address is only known where it runs. HSTS sent from a machine reached over http could lock a browser out of the name |
| 74 | Cross-Origin-Opener-Policy is `same-origin-allow-popups` | Plaid may open the bank's own sign-in in a pop-up that must report back; `same-origin` would cut it off. SnapTrade is a full-page redirect and is unaffected |
| 75 | Rate limits are fixed windows counted in the web server's memory, inside `defineRoute` and `webhookRoute` | No route can be added without them, and one instance needs no new service. A caller can send up to twice a limit across a window edge, and several instances would each count separately; both are accepted for now |
| 76 | Signed-in callers are counted by user id; everyone else by address, which is read from `X-Forwarded-For` only when `TRUST_PROXY=true`, from its last entry, with IPv6 grouped by /64 | Next fills that header only when the client did not, so it can be forged unless a proxy writes it. The last entry is the one the proxy wrote. One IPv6 holder usually has a whole /64 |
| 77 | A change request with no Origin is refused when `Sec-Fetch-Site` says cross-site or same-site, and Origin may match `APP_URL` as well as Host; the check runs before the rate limit | Behind a proxy the Host the app sees can be an internal name. Counting refused cross-site requests would let another site exhaust a user's allowance |
| 78 | Settings are checked once at start by `server/env.ts` (web through `instrumentation.ts`, and the worker); production requires https for `APP_URL` except on loopback | A missing key should stop the start, not fail later on a request; messages name the setting and never its value. Loopback is exempt so the production images can be tried on one machine |
| 79 | The web image is Next's standalone output; the worker image runs its TypeScript with tsx from production dependencies | Standalone carries only what the server needs. The worker is not bundled by Next, and tsx is already how it runs in development, so there is one way to run it |
| 80 | `GET /api/health` is public, limited by address, and reports only whether the app is up and the database answers, with 503 when it does not | A host or monitor needs it without a session; anything more (version, counts, error text) would help an attacker more than an operator |
| 81 | CI fails on high or critical advisories in production dependencies, not on moderate or low ones | A gate that fails for a moderate finding in a build tool deep in the tree (as today, in esbuild under drizzle-kit) gets switched off; high severity in what ships is worth stopping for |
| 82 | A webhook that fails after it is verified answers the API's generic 500 and logs only the error's name | It used to fall through to Next's own handler, which logs the whole error, and a database error can quote values |
| 83 | In production the web server will not start without `TRUST_PROXY=true` (unless `APP_URL` is loopback), nor with sign-up on and `RESEND_API_KEY` or `MAIL_FROM` missing | Production always sits behind a TLS proxy. Without trusting it, every signed-out caller shares one bucket, and one of them could lock everyone out of sign-in, fail the health check and block webhooks. Missing mail keys used to fail the first sign-in request while the health check stayed green |
| 84 | Reading the two-step secret and making new backup codes need a recent sign-in, like turning two-step on or off; Better Auth's own `/revoke-session`, `/revoke-sessions` and `/revoke-other-sessions` are turned off | Either read hands over a second factor, so a stolen old session should not get one. Signing devices out goes through `/account/sessions`, which writes the security log; the built-in routes do not, and nothing in the app calls them |
| 85 | A stored token the server cannot decrypt fails the sync as `TOKEN_UNREADABLE`, a sign-in problem: not retried, and the user is asked to sign in again, which then starts a fresh sign-in | Trying again with the same key cannot help. Reporting it as an unexpected, retryable error hid a lost or mismatched `TOKEN_ENCRYPTION_KEY` behind "Warren will try again" |
| 86 | Shortfall, sign in again, charged after cancelling and possible duplicate are emailed within five minutes; the other alerts are shown in Warren only (a weekly summary is planned and not built). The choice is one table in `core` that every alert type must appear in | These four can still be acted on before money is lost. A price rise or a new regular charge is worth knowing but not worth an interruption. A new alert type does not compile until someone decides |
| 87 | The worker sends a user's warning email first and marks the alerts emailed after, with an idempotency key made from the user and the exact alerts | A crash between the two then sends again rather than never; the key, which Resend holds for 24 hours, drops that second copy. Marking first would turn a failed send into a warning nobody sees |
| 88 | One email per user per run, listing every waiting warning, most urgent first | Two things going wrong at once should not mean two emails in a minute. The subject names the most urgent one, so the reason to open it is the first thing seen |
| 89 | A warning email holds each alert's own sentence, merchant names and amounts included, but its subject never holds either | The body is what lets someone act without signing in, and it reaches only their own inbox. A subject shows on a locked phone and in notification previews, where anyone nearby can read it |
| 90 | Migration 0005 marks every existing alert as emailed at its creation time, and only alerts raised in the last 48 hours are ever emailed | Turning this on must not send a backlog of old, often resolved, news; an email about something long past teaches people to ignore the next one |
| 91 | Home says "Warren knows your balance, not your bills yet" instead of covered while no recurring outflow is counted and the spending accounts hold under 60 days of history; a shortfall still wins. History is read from history ranges, not the oldest transaction | A new user with one account typed in by hand was told everything was covered until month end, with nothing spoken for, before Warren had seen a single bill. A monthly bill needs two charges to be found, which only two months always hold. Imports and syncs both record ranges, and an empty account the bank reported has history and no transactions |
| 92 | Confirming an email address does not sign anyone in; the confirmation page leads to sign-in instead | Anyone can sign up with another person's address and a password of their own. If the confirmation link signed in, the owner would land in that account, could connect a bank to it, and the other person could still sign in. Signing in by hand sends the owner to a password reset, which ends the other person's access |
| 93 | How far people get is counted first-party: one `funnel_steps` table in Warren's own database, read by `pnpm funnel`, which prints counts and never an address, id or name. No analytics script or service | Privacy is part of what Warren sells. Sending how people use it to an analytics company would undercut that, and the funnel audit and pricing tests need only counts the database already holds |
| 94 | A funnel step is a row written once, the first time it is reached (an insert that ignores a conflict), at the one place the step happens: Better Auth's user-created hook, its after-confirmation hook, `createAccount`, and Home's cash-flow answer. A failed write is logged by name and never fails the sign-up, confirmation or Home | Safe to call on every request, so Home counts without remembering what it counted. Every account, typed in or connected, is made by `createAccount`, so no path is missed |
| 95 | Deleting a user deletes their funnel rows with everything else, and their own rows are in their data export | The funnel then counts only people still here, so a week's cohort shrinks when someone leaves. That is the price of keeping nothing about a person who asked to be forgotten. Data about a person is theirs to see |
| 96 | The report leaves out addresses ending in `@warren.test`, and only the sign-up page records `signed_up`; migration 0006 backfills `signed_up`, `email_confirmed` and `first_account` for everyone already there, script users included | Demo, browser-test and screenshot users would swamp a small product's counts. A user made with `user:create` did not come through the sign-up page. Before 0006 the two cannot be told apart |
| 97 | A charge expected after the date of the balance it comes out of, and not seen, is owed however long ago it was due; a deposit is still judged against today. Home adds no wording: its sum already dates every balance older than yesterday, and each owed charge reads "expected by now" | A statement-dated balance can be weeks old. Judged against today, a bill due between the statement and today was skipped as missed, so it was in neither the balance nor what is spoken for, and Home said covered when the person was not. A deposit Warren has not seen is never counted; judged against the balance date, every pay since it would read as late and pull the horizon in to tomorrow, counting fewer bills |
| 98 | A series ends, and a known merchant's single charge stops being proposed, only on missed dates inside the history Warren holds for the account, not on days after its last statement or sync | Absence is evidence only where Warren has looked. Judged against today, the daily analysis (decision 99) would end a statement user's weekly and fortnightly series, pay included, every month between imports, and Home would stop counting those bills |
| 99 | A daily job, half an hour after the daily sync and once when the worker starts, runs the analysis for every user with a spending account, those a sync has just analysed included. Analyses of one user wait for each other on a lock of the user's row | Analysis ran only after a sync, an import or an edit, so someone who only imports statements or types balances in, or whose connection is broken, was never warned of a shortfall between imports. Nothing records when the analysis last ran, and a connection's last sync time is written before its analysis, in another transaction, so skipping by it could skip an analysis that failed. Running it again changes nothing and costs one more analysis a day per connected user. Two analyses at once each created every series, as a test showed, and the daily run makes that overlap likely |
| 100 | Two-monthly is an interval, with a tolerance of five days and three charges needed, three deposits for income; BC Hydro and Hydro-Québec are two-monthly on the known list and Toronto Hydro monthly | The list gave all three every two weeks, and with one skip allowed nothing billed every two months could be found. Two dates two months apart are also a monthly series that skipped one, and a fit with no skip wins, so two would turn a monthly bill or pay that missed a month into a two-monthly one |
| 101 | Which account types may be day-to-day is one table in `core`, read by the accounts page, the create request's schema and the edit route. Creating an investment, loan or asset account as day-to-day is refused as an invalid request; making an existing one day-to-day is refused as a conflict with its type | Only the page limited the flag, so a request straight to the API could make a TFSA or a loan day-to-day, and its balance would count as money to spend. Each refusal matches the one its route already makes: a create that contradicts itself is invalid, an edit that contradicts the stored account conflicts with it |
| 102 | The demo household keeps money in every pay period: its pay is $2,880.15 every two weeks, and its TFSA saving leaves chequing on the 15th, never in the period with the rent. A test builds it for every day of 2027 and 2028 and checks the period that has just ended kept money | The demo is built relative to today, and with pay of $2,480.15 the period holding the rent kept less than nothing, so on about two days in five the browser journey found nothing to set aside and failed. A demo that keeps money is also the honest picture for screenshots and `pnpm demo`. The journey does not branch on the data, so it still fails if the demo stops keeping money |

## Research on the home screen framing (2026-12-09)

A multi-source research pass with claim-by-claim verification was run before
the headline was changed. What it supports, and how strongly:

| Finding | Strength | Source |
|---|---|---|
| Upkeep effort is the main reason people stop tracking their finances | One small US study | Epstein et al., CHI 2016: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5428074/ |
| 49% of Canadians budget; 17% could benefit but do not | Nationally representative | Canadian Financial Capability Survey 2019: https://www.canada.ca/en/financial-consumer-agency/programs/research/canadian-financial-capability-survey-2019.html |
| A figure with bills already accounted for gave 74% of testers peace of mind | Small prototype test, hypothetical choices | CFPB 2017: https://files.consumerfinance.gov/f/documents/201702_cfpb_Consumer-Insights-on-Managing-Spending.pdf |
| Balance alerts plus an app cut overdraft charges by 24% | Large observational study | FCA Occasional Paper 10: https://www.fca.org.uk/publication/occasional-papers/occasional-paper-10.pdf |
| People open a finance app far more on payday | Panel data | Olafsson and Pagel: https://www.nber.org/papers/w23945.pdf |
| Whether a "to spend" figure raises spending | **Not established either way** | No verified study |

Three papers bear directly on the last row but were not verified by the
research pass and are treated as leads only: Ghosh and Huang, "Dynamic Budget
Monitoring" (exact remaining-budget feedback reportedly raised spending);
Lukas and Howard, "The Influence of Budgets on Consumer Spending" (budgets
reportedly lower spending); Levi, "Personal Financial Information
Presentation and Consumer Spending" (a figure beside the user's own past
spending reportedly cut discretionary spending).

## Sources checked on 2026-12-09

- Plaid CIBC coverage: https://plaid.com/institutions/cibc/
- Plaid billing and trial plan: https://plaid.com/docs/account/billing/
- Plaid pricing, US and Canada: https://plaid.com/pricing
- Plaid Transactions API: https://plaid.com/docs/api/products/transactions/
- SnapTrade Questrade integration: https://snaptrade.com/brokerage-integrations/questrade-api
- FP Canada Financial Stress Index coverage: https://www.wealthprofessional.ca/news/industry-news/money-still-remains-as-the-top-stressor-for-most-canadians-report/391818
- Nanos survey on top financial concerns: https://www.bnnbloomberg.ca/business/economics/2025/12/10/grocery-prices-remain-top-financial-concern-for-canadians-nanos-survey/

Library choices (Better Auth, Drizzle, pg-boss, Expo) reflect their documented
capabilities as understood at the time of writing; versions are pinned and
re-checked against current documentation when the implementation plan is
written.
