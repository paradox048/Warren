# Warren: Phase 1 design

Date: 2026-12-09
Status: awaiting review

Warren is a personal finance tracker for Canadians. It pulls bank, card and
brokerage accounts into one place and leads with one figure: what the user has
left to spend before their next payday, after everything they are already
committed to paying. The repository is named BunnyBank; the product
is named Warren. ("Bank" in a Canadian business name is restricted to actual
banks, so it is not used in the product name.)

## 1. Product position

Warren keeps the familiar shape of existing trackers such as Monarch (accounts,
transactions, net worth) and changes three things:

1. **Left to spend, with no chores.** The first screen answers "am I okay?":
   money available until the next payday after known bills, subscriptions and
   regular savings, followed by what is coming up. Subscriptions and bills are
   the explanation one tap away, not the destination. Nothing in the product
   requires the user to categorise or maintain anything.
2. **Canada-first.** CIBC, Questrade and Wealthsimple are the main case, not an
   afterthought. CAD is the display currency. Registered account types (TFSA,
   RRSP, FHSA) are recognised.
3. **Sync never dead-ends.** A broken connection always offers a statement
   import as well as a reconnect.

Target user: Canadians who self-direct their investing (Questrade and
Wealthsimple users). The first user is the founder, with CIBC and Questrade.

The headline was changed from "subscription-first" on 2026-12-09. Surveys of
Canadians put everyday cost of living, not subscriptions, as the main money
worry, and a subscription audit is an occasional task whereas "am I okay?" is a
weekly one. The recurring detector remains the engine behind the new headline.

Work is prioritised by asymmetric upside: build what is cheap and capped in cost
but open-ended in value (recurring detection, the provider interface, the
Canadian niche), and skip or defer what is costly before the core is proven
(own bank scrapers, mobile apps, billing, AI assistant).

## 2. Phases

| Phase | Contents |
|---|---|
| **1: Core (this spec)** | Multi-provider sync, transactions, holdings, recurring detection, left-to-spend projection, net worth, import fallback, sign-in |
| 2: Planning | Editable categories and rules, budgets, goals, long-range forecasting, price-creep tracking, registered-account contribution tracking, investment performance |
| 3: Product | Public sign-up, partner sharing, billing, email and push alerts, iPhone and Android apps (Expo) |

Each later phase gets its own spec.

## 3. Scope of Phase 1

### In scope

- Connect CIBC through Plaid (transactions, balances).
- Connect Questrade through SnapTrade (balances, holdings).
- Import statements: CIBC CSV export and OFX/QFX files.
- Manual accounts: name, type, value, currency, updated by hand.
- Any number of connections per user, across all providers.
- Recurring detection covering subscriptions, bills, income and regular
  savings.
- Left-to-spend figure and a 30-day look-ahead of expected charges.
- Transfer detection between the user's own accounts.
- Net worth with daily history.
- Multi-currency storage with totals shown in CAD.
- Sign-in with email and password; every record is owned by a user.
- In-app alerts.

### Out of scope

Budgets, goals, forecasting beyond the 30-day look-ahead, editable categories, category rules, investment
trades and performance, contribution-room tracking, partner sharing, billing,
email or push notifications, mobile apps, a column-mapping importer, public
sign-up, production deployment.

## 4. Architecture

One TypeScript monorepo using pnpm workspaces.

```
apps/
  web/          Next.js app: pages and the HTTP API
  mobile/       empty until Phase 3 (Expo)
packages/
  core/         shared types, money and currency helpers, recurring detector,
                transfer detector, API client
  providers/    provider interface and the four adapters
  db/           schema, migrations, queries
```

- **Database:** PostgreSQL, run locally in Docker during Phase 1. Schema and
  queries through Drizzle ORM.
- **API-first:** the web pages read and write only through the HTTP API under
  `/api/v1`. The future mobile app uses the same API. Pages never query the
  database directly.
- **Sign-in:** Better Auth, self-hosted, with users stored in our database.
  Cookie sessions for the web; bearer tokens available for the mobile app.
- **Validation:** Zod schemas in `packages/core`, shared by the API and its
  clients.
- **Tests:** Vitest.
- **Local callbacks:** a tunnelling tool gives the development machine a
  temporary public address for Plaid and SnapTrade webhooks and redirects.

### Dependency rule

`core` depends on nothing in the repo. `providers` and `db` depend on `core`.
`web` depends on all three. The recurring detector, transfer detector and net
worth calculation take plain data in and return plain data out; they never call
a provider or the database themselves.

## 5. Components

### 5.1 Providers (`packages/providers`)

Every source implements one interface:

```ts
interface Provider {
  id: "plaid" | "snaptrade" | "import" | "manual";
  // Start a connection; returns whatever the client needs to show the
  // provider's own login (a link token or a redirect URL).
  beginConnect(userId: string): Promise<ConnectSession>;
  // Finish a connection after the user returns from the provider.
  completeConnect(userId: string, payload: unknown): Promise<ConnectionRef>;
  fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]>;
  // Incremental: returns changes since the cursor, and a new cursor.
  fetchActivity(conn: ConnectionRef, cursor?: string): Promise<ActivityPage>;
  fetchHoldings?(conn: ConnectionRef): Promise<RawHolding[]>;
}
```

| Adapter | Source | Notes |
|---|---|---|
| `plaid` | Banks and cards | Uses Plaid Link and `/transactions/sync`. Requests the maximum history on first connect. Runs on Plaid's trial plan (real data, 10 connections). |
| `snaptrade` | Brokerages | Uses SnapTrade's connection portal; Questrade authenticates through its own OAuth page. Read-only. Supplies holdings. |
| `import` | Statement files | Parsers for CIBC CSV and OFX/QFX. A "connection" is an account the user created to import into. |
| `manual` | Hand-entered assets and debts | No fetching; the user edits the value. |

Adding an institution later means adding or configuring an adapter. Nothing
else changes.

### 5.2 Sync engine (`apps/web`, server side)

- Runs each connection once a day and on demand ("refresh now"). Plaid webhooks
  trigger an early sync when new data is ready.
- Converts raw provider data into the common model in section 6.
- **De-duplication:** each transaction stores the provider's own id when there
  is one. Imported rows have none, so each transaction also gets a fingerprint
  of account, date, amount and normalised description. An incoming row is
  skipped when its provider id or its fingerprint already exists for that
  account. Two genuine identical same-day charges are kept by counting
  occurrences within one incoming batch.
- Records the outcome of every run on the connection: status, time, error code
  and a plain-language reason.
- After a successful sync it runs, in order: transfer detection, recurring
  detection, balance snapshot, shortfall check.

### 5.3 Transfer detector (`packages/core`)

Pairs an outflow in one of the user's accounts with a matching inflow in
another: same amount in the same currency, opposite sign, dates within three
days. Paired transactions are marked as transfers and excluded from spending.
Transfers between two spending accounts, such as a credit card payment, are
also excluded from recurring detection. Transfers from a spending account to a
non-spending account, such as a regular deposit to Questrade, are passed to the
recurring detector as possible regular savings.

### 5.4 Recurring detector (`packages/core`)

Input: a user's non-transfer outflows, their inflows, and their transfers out
to non-spending accounts. Output: a list of recurring series. Outflows, inflows
and savings transfers are grouped separately and go through the same steps.

1. **Normalise the merchant.** Strip reference numbers, store numbers,
   locations and payment-processor prefixes from the description. Use the
   provider's merchant name when present.
2. **Group** by normalised merchant and account.
3. **Find the interval.** Supported: weekly, every two weeks, monthly,
   quarterly, yearly. A group qualifies with at least three charges (two for
   quarterly and yearly) whose gaps fit one interval within a tolerance (for
   monthly, plus or minus four days).
4. **Check the amount.** Equal amounts, or amounts within 15% of each other,
   count as one series. A change in amount on an otherwise regular series is
   recorded as a price change, not a new series.
5. **Score confidence.** High: regular interval and stable amount. Low:
   irregular gaps, varying amounts, or a single charge matched only by the
   known-merchant list.
6. **Known merchants.** A starter list of common subscription merchants lets a
   single charge (for example a yearly renewal) be proposed. These always go to
   the review queue.
7. **Classify** each series as a *subscription* (cancellable: streaming,
   software, memberships) or a *bill* (fixed commitment: rent, utilities,
   insurance, phone, loan payments), from the known-merchant list and the
   provider's category. The user can switch a series between the two. A
   recurring inflow is classified as *income*, and a recurring transfer to a
   non-spending account as a *saving*.

Recurring income needs at least two deposits from the same source at a regular
interval. Its next expected date sets the horizon for the left-to-spend figure
(section 5.5).

High-confidence series appear on the home screen immediately. Low-confidence
series wait in a review queue for the user to confirm or dismiss.

Derived per series: next expected date, yearly cost, price-change history, and
status (`active`, `cancelled`, `dismissed`, `ended`). A series becomes `ended`
when two expected charges in a row are missed.

User actions: confirm, dismiss, rename, switch between subscription and bill,
mark cancelled. Dismissals and confirmations are remembered so the detector
does not re-propose or undo them.

Alerts raised:

- a price increase on an active series;
- a charge on a series the user marked cancelled;
- two active series from the same merchant (possible duplicate);
- a new series detected;
- a projected shortfall: the look-ahead balance falls below zero before the
  next income date.

### 5.5 Cash-flow projection (`packages/core`)

A pure function. Input: spending-account balances, active recurring series and
today's date. Output: the left-to-spend figure and a dated look-ahead.

- **Spending accounts** are the accounts day-to-day money moves through. By
  default these are chequing accounts and credit cards; the user can change the
  flag on any account. Savings, investment, loan and asset accounts are
  excluded by default.
- **Spendable now** = chequing balances minus credit card balances owed, across
  spending accounts, in CAD.
- **Horizon** = the next expected income date. If no recurring income has been
  detected, the horizon is the end of the calendar month and the screen says
  so.
- **Committed** = every expected occurrence, between today and the horizon, of
  an active subscription, bill or saving series.
- **Left to spend** = spendable now minus committed.
- **Look-ahead** = each expected charge and income for the next 30 days in date
  order, with the running projected balance, and the lowest projected balance
  and its date.

Only confirmed and high-confidence series are counted. Items in the review
queue are left out, and the screen states how many charges the figure is based
on and how many are awaiting review. The figure can be negative; it is shown as
a shortfall, never hidden.

The projection is computed on request and not stored. It is arithmetic on the
user's own data and makes no recommendation.

### 5.6 Net worth (`packages/core` and `db`)

One balance snapshot per account per day, in the account's own currency.
Net worth for a day is the sum of all snapshots converted to CAD at that day's
rate. Brokerage account value comes from the provider's reported total;
holdings are stored for display.

### 5.7 Exchange rates

Daily USD/CAD rate from the Bank of Canada's public Valet API, stored in the
database. Every amount is stored in its original currency and converted only
when displayed or summed. If a day's rate is missing, the most recent earlier
rate is used.

### 5.8 Web interface (`apps/web`)

| Screen | Shows |
|---|---|
| **Home** | Left to spend until the next payday, with the charges it is based on; look-ahead of upcoming charges and the lowest projected balance; alerts; then subscriptions and bills with monthly and yearly totals; review queue; net worth summary |
| **Accounts** | Every account grouped by type, with balance, currency, last-synced time and connection health; add connection; add manual account; import a statement |
| **Transactions** | Searchable list across accounts with Plaid's category (read-only), transfer and recurring markers |
| **Investments** | Holdings per brokerage account: symbol, quantity, value, currency |
| **Net worth** | History chart and breakdown by account type |
| **Sign-in** | Email and password |

Visual design is proposed separately with a mockup before the interface is
built.

## 6. Data model

All tables carry `user_id` except `fx_rates`. Money is stored as an integer in
minor units (cents) with a three-letter currency code.

| Table | Key fields |
|---|---|
| `users` | managed by Better Auth |
| `connections` | provider, institution name, encrypted access token, sync cursor, status, last synced, last error code and reason |
| `accounts` | connection, name, type (chequing, savings, credit, investment, loan, asset), registered type (TFSA, RRSP, FHSA, none), currency, current balance, spending-account flag |
| `transactions` | account, date, amount, currency, raw description, normalised merchant, provider category, provider id, fingerprint, transfer pair id, recurring series id |
| `holdings` | account, symbol, name, quantity, value, currency, as-of date |
| `balance_snapshots` | account, date, balance, currency |
| `recurring_series` | merchant, kind (subscription, bill, income or saving), interval, current amount, currency, confidence, status, next expected date, user-set name |
| `recurring_price_changes` | series, date, old amount, new amount |
| `alerts` | type, series or connection, created, read |
| `fx_rates` | date, from currency, to currency, rate |

## 7. API (`/api/v1`)

- `POST /connections/begin`, `POST /connections/complete`, `GET /connections`,
  `POST /connections/:id/sync`, `DELETE /connections/:id`
- `GET /accounts`, `POST /accounts` (manual), `PATCH /accounts/:id`
- `POST /accounts/:id/import` (file upload)
- `GET /transactions` (filter by account, date, text; paginated)
- `GET /holdings`
- `GET /recurring`, `PATCH /recurring/:id` (confirm, dismiss, rename, switch
  kind, mark cancelled)
- `GET /cash-flow` (left to spend, horizon, look-ahead)
- `GET /net-worth` (history and breakdown)
- `GET /alerts`, `PATCH /alerts/:id`
- `POST /webhooks/plaid`, `POST /webhooks/snaptrade` (signature-verified, no
  session)

Every route except webhooks and sign-in requires a session and returns only the
caller's own data.

## 8. Failure handling

| Failure | Behaviour |
|---|---|
| Provider login expired or revoked | Connection marked `needs_reconnect`. Last good data stays visible with its date. The user is offered reconnect and statement import. |
| Institution temporarily down | Connection marked `degraded`; retried on the next daily run. No action asked of the user until three consecutive failures. |
| Provider rate limit or outage | Retry with backoff within the run, then treat as temporarily down. |
| Import file unreadable | Nothing is written. The user sees which line failed and why. |
| Import overlaps synced data | Overlapping rows are skipped by fingerprint; the user is told how many were added and how many skipped. |
| Missing exchange rate | Use the most recent earlier rate. |
| Webhook with bad signature | Rejected and logged. |

A failed sync never deletes existing data.

## 9. Security and privacy

- Read-only access to every institution. Warren cannot move money or trade.
- Warren never sees or stores bank passwords; Plaid and SnapTrade host the
  logins.
- Provider access tokens are encrypted at rest (AES-256-GCM) with a key held in
  an environment variable.
- Secrets live in `.env`, which is git-ignored. `.env.example` lists the
  variable names only.
- Imported statement files are parsed and discarded, not stored.
- Every query is scoped by `user_id`; tests assert one user cannot read
  another's data.
- Passwords are hashed by Better Auth. Sessions expire.

Before real users other than the founder: Plaid production approval, a privacy
policy, PIPEDA review, and a decision on incorporating. These belong to
Phase 3.

## 10. Testing

- **Recurring detector:** fixture-driven unit tests. Cases include a monthly
  subscription, a billing date that drifts, a price increase, a yearly renewal
  with one charge, two subscriptions from one merchant, irregular purchases
  from one merchant that must not be detected, and a cancelled series that
  charges again.
- **Cash-flow projection:** fixed-date unit tests. Cases include a normal pay
  cycle, no detected income (month-end horizon), a charge due on payday itself,
  a projected shortfall, a USD charge on a CAD account, and review-queue items
  being excluded.
- **Transfer detector:** card payment pair, brokerage deposit pair, near-miss
  amounts and dates that must not pair.
- **Sync engine:** tested against a fake provider. Covers incremental cursors,
  re-running the same page twice, and sync-then-import and import-then-sync
  overlap producing no duplicates.
- **Importers:** sample CIBC CSV and OFX files, including malformed ones.
- **Providers:** integration tests against the Plaid and SnapTrade sandboxes,
  run separately from the unit suite because they need credentials.
- **API:** authorisation tests on every route.

No test requires a real bank account.

## 11. Definition of done

1. The founder connects real CIBC and Questrade accounts.
2. The home screen shows a left-to-spend figure the founder can reproduce by
   hand from their own balances and upcoming charges, and correctly identifies
   their next payday.
3. It lists the actual subscriptions and bills with a yearly total the founder
   recognises as correct.
4. Net worth matches what CIBC and Questrade themselves show.
5. Disconnecting CIBC and importing a statement for the same period creates no
   duplicate transactions.
6. The unit and integration suites pass.

## 12. Open items

These do not block Phase 1.

- SnapTrade's developer pricing and limits are unconfirmed.
- Plaid's per-connection price in Canada is shown only during the production
  application.
- The public product name needs a domain, app-store and trademark check.
