# Warren: Phase 1 design

Date: 2026-12-09
Status: approved 2026-12-09; clarified 2026-12-10 (section 13 is authoritative where it differs);
home screen reframed 2026-12-09 (section 14 is authoritative for wording and for what Home shows)

Warren is a personal finance tracker for Canadians. It pulls bank, card and
brokerage accounts into one place and leads with one answer: whether the user
is covered until their next payday, and what is spare after everything they
are already committed to paying. The repository and the product
is named Warren. ("Bank" in a Canadian business name is restricted to actual
banks, so it is not used in the product name.)

## 1. Product position

Warren keeps the familiar shape of existing trackers such as Monarch (accounts,
transactions, net worth) and changes three things:

1. **Covered until payday, with no chores.** The first screen answers "am I
   okay?": whether known bills, subscriptions and regular savings are covered
   until the next payday, what is spare after them, and what was kept last pay
   period (section 14), followed by what is coming up. Subscriptions and bills are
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

The headline wording was changed again on 2026-12-09, from "you have X to
spend" to "everything is covered". The arithmetic is unchanged. Section 14
records the reason and the features that came with it.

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
- The covered statement, the spare figure and a 30-day look-ahead of expected
  charges, with kept, set aside, what-if and usual pace (section 14).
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
  Sessions are cookie-only in the code today. Bearer-token sign-in for the
  mobile app is not configured and is future work.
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
  readonly id: Source; // "plaid" | "snaptrade" | "import" | "manual"
  // Start a connection; returns whatever the client needs to show the
  // provider's own login (a link token or a redirect URL). Pass the stored
  // connection to sign in again to it, not to make a new one.
  beginConnect(userId: string, existing?: ConnectionRef): Promise<ConnectSession>;
  // Finish a connection after the user returns from the provider. Returns
  // what to store: institution, provider item id, access token.
  completeConnect(userId: string, payload: unknown): Promise<NewConnection>;
  fetchAccounts(conn: ConnectionRef): Promise<RawAccount[]>;
  // Incremental: returns changes since the cursor, and a new cursor. The
  // cursor may be null, going in and coming back.
  fetchActivity(conn: ConnectionRef, cursor?: string | null): Promise<ActivityPage>;
  fetchHoldings?(conn: ConnectionRef): Promise<RawHolding[]>;
}
```

This is the interface in `packages/providers/src/types.ts`. `remove(conn)` and
`verifyWebhook(...)` are not part of it: they sit on the concrete Plaid and
SnapTrade adapters.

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
- **De-duplication:** *superseded by 13.3, which the code follows; the
  fingerprint rule below is kept for the record.* Each transaction stores the provider's own id when there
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
3. **Find the interval.** Supported: weekly, every two weeks, monthly, every
   two months, quarterly, yearly. A group qualifies with at least three charges
   (two for quarterly and yearly) whose gaps fit one interval within a
   tolerance (for monthly, plus or minus four days).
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
  flag on chequing, savings and credit card accounts. Savings accounts are
  excluded by default, and investment, loan and asset accounts can never be
  spending accounts: the API refuses the flag on them.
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
| **Home** | Whether the user is covered until the next payday, with the sum behind the spare figure; the 30-day chart with a what-if; what was kept last pay period; a digest of what changed; upcoming charges; then recurring totals, review queue and net worth summary. Section 14 is authoritative |
| **Recurring** (`/recurring`) | Subscriptions, bills, savings and income, with totals per month or per year, the review queue, and what has stopped or been hidden |
| **Regular charge** (`/recurring/[id]`) | One charge's own page: every time it was charged, price changes, rename, change of kind, cancel, "this does not repeat" (14.12) |
| **Accounts** (`/accounts`) | Every account grouped by type, with balance, currency, last-synced time and connection health; holdings under each investment account (symbol, quantity, value, currency); add connection; add manual account; import a statement |
| **Brokerage return** (`/accounts/connected`) | Finishes a SnapTrade connection after the brokerage sends the user back |
| **Transactions** | Searchable list across accounts with Plaid's category (read-only), transfer and recurring markers |
| **Net worth** | History chart and breakdown by account type |
| **Sign-in** | Email and password |

There is no Investments screen: superseded by 14.12, holdings are shown on
Accounts.

Visual design was proposed as a mockup and approved on 2026-12-09 (the
"covered" version of Home, the Recurring screen and the iPhone home). Section
14.9 records the parts of it that are rules.

## 6. Data model

All tables carry `user_id` except `fx_rates` and Better Auth's `verifications`
(and `users` itself). Money is stored as an integer in
minor units (cents) with a three-letter currency code. The table lists what is
in `packages/db/src/schema.ts`; 13.10 and 14.10 record when each addition was
made.

| Table | Key fields |
|---|---|
| `users` | managed by Better Auth |
| `sessions`, `auth_accounts`, `verifications` | Better Auth's own tables: sign-in sessions, the hashed password, and verification values |
| `connections` | provider, institution name, provider item id, encrypted access token, sync cursor, status, consecutive failure count, last synced, last error code and reason |
| `provider_users` | provider, the provider's id for this user, encrypted secret (13.10) |
| `accounts` | connection, provider account id, name, type (chequing, savings, credit, investment, loan, asset), registered type (TFSA, RRSP, FHSA, none), currency, current balance, `balance_as_of`, `history_from`, `history_through`, spending-account flag |
| `history_ranges` | account, start, end (both included): a stretch of days for which the account's transactions are held in full (14.12, "History held"). The newest unbroken stretch is copied to `accounts.history_from` and `history_through` |
| `transactions` | account, date, amount, currency, raw description, normalised merchant, provider category, source, provider id, transfer pair id, recurring series id. No fingerprint: superseded by 13.3 |
| `holdings` | account, symbol, name, quantity, value, currency, as-of date |
| `balance_snapshots` | account, date, balance, currency |
| `recurring_series` | account, merchant, user-set name, kind (subscription, bill, income or saving), direction, interval, current amount, currency, amount kind (fixed or variable), confidence, status, confirmed, last date, next expected date, occurrences |
| `recurring_price_changes` | series, date, old amount, new amount |
| `alerts` | type, series or connection, de-duplication key, message, created, read, resolved |
| `fx_rates` | date, from currency, to currency, rate |
| `set_asides` | amount, currency, created, released (14.10) |
| `user_state` | time Home was last opened (14.10) |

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
| Import overlaps synced data | Overlapping rows are skipped by the matching rules of 13.3 (not by fingerprint: superseded); the user is told how many were added and how many skipped. |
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
  variable names, with values only for non-secret local defaults.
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
- **Providers:** unit tests with a stand-in `fetch`, and trial scripts run by
  hand against Plaid's sandbox and the live SnapTrade service
  (`pnpm --filter @warren/web try:plaid`, `try:plaid-sync`, `try:snaptrade`),
  separate from the unit suite because they need credentials.
- **API:** authorisation tests on every route.

No test requires a real bank account.

## 11. Definition of done

1. The founder connects real CIBC and Questrade accounts.
2. The home screen says whether the founder is covered and shows a spare
   figure they can reproduce by hand from their own balances and upcoming
   charges, and correctly identifies their next payday. The kept figure for the
   last pay period matches their own statement arithmetic.
3. It lists the actual subscriptions and bills with a yearly total the founder
   recognises as correct.
4. Net worth matches what CIBC and Questrade themselves show.
5. Disconnecting CIBC and importing a statement for the same period creates no
   duplicate transactions.
6. The unit and integration suites pass.

## 12. Open items

These do not block Phase 1.

- SnapTrade's pricing, as published on 2026-12-10: a free tier with up to five
  brokerage connections and real-time data; above that, a monthly fee plus a charge per
  connected user. One household fits the free tier. Limits: 250 requests a minute per
  client. Non-production keys include a simulated brokerage for testing.
- How SnapTrade labels Questrade's registered accounts (TFSA, RRSP, FHSA) is not
  documented. Warren reads the kind from the account's own label; confirm on the first
  real connection.
- Settled 2026-12-10: a second regular deposit expected before the main pay counts
  towards spare, as its own term in the sum (14.3, 14.12). Still open: how to word the
  headline when a charge falls before that deposit, so the user is short for a few days
  although the sum ends above zero.
- Plaid's per-connection price in Canada is shown only during the production
  application.
- The public product name needs a domain, app-store and trademark check.

## 13. Clarifications

Adopted on 2026-12-10 after an independent review of this spec, the engineering
design and the plan. **Where this section and an earlier section disagree, this
section is authoritative.**

### 13.1 Signs

- A transaction amount is **negative when money leaves the account** and
  positive when it enters.
- A balance is positive for an asset and **negative for a liability**: a credit
  card with $400 owing has a balance of -400.
- Provider adapters convert to this convention. "Spendable now" and net worth
  are then plain signed sums.
- The balance used is the posted balance (Plaid's `current`).

### 13.2 Pending transactions

Phase 1 stores **posted transactions only**. Pending ones are ignored until they
post. Known limit: a card charge that is still pending is not yet reflected in
the figures.

### 13.3 De-duplication (replaces the fingerprint rule in 5.2)

Each transaction records its `source` (`plaid`, `snaptrade`, `import`,
`manual`). For each incoming row, in date order:

1. **Same provider id** already on a row in that account: the same transaction.
   Update the row in place.
2. **Cross-source match.** Otherwise, if exactly one side has a provider id
   (a synced row against an imported one), look for an existing row in the same
   account with the same signed amount and currency, dated within three days,
   not already matched in this batch. Nearest date wins. If found, it is the
   same transaction: no new row, and a provider id on the incoming row is
   recorded on the existing one.
3. **Import against import.** If neither side has a provider id, match on the
   same account, the same date and the same signed amount, one-to-one. A file
   with two identical same-day charges against one stored row adds one.
4. Otherwise insert.

Descriptions are never used for matching, because the same transaction is
worded differently by Plaid and by a bank statement.

Known limit: rule 2 can treat a genuine second charge of the same amount within
three days as a duplicate when the two arrive from different sources and only
one of them is already stored.

### 13.4 Import

- A file can be imported into **any existing account**, including one whose
  connection is broken or disconnected, or into a new account created for it.
- The import adapter exposes `parse(bytes)` and returns rows. The upload route
  writes them through the same pipeline as a sync, in the request, then runs
  detection. Files are never queued or stored.
- **Balance.** Statement files often carry no balance. The import form takes a
  current balance and an as-of date, prefilled from an OFX `LEDGERBAL` when
  present. Accounts store `balance` and `balance_as_of`. For an account without
  a healthy connection, rows dated after `balance_as_of` adjust the balance and
  move the date forward. A snapshot is written on import and on manual edit.
  For an account with a healthy connection the provider's balance always wins.

Where a provider keeps the account up to date its balance wins; that holds only while
the connection is healthy and this server is set up to fetch from that provider. For an
investment account an import adds cash transactions only and never changes holdings;
the typed account value is what keeps its figure current.

### 13.5 Disconnecting

`DELETE /connections/:id` revokes and deletes the provider token and sets the
connection to `disconnected`. Accounts, transactions and snapshots are kept so
that history survives and statements can still be imported. Adding
`?purge=true` also deletes the connection's accounts and everything under them.

Connection statuses: `healthy`, `degraded`, `needs_reconnect`, `disconnected`.

Disconnecting resolves that connection's open sign-in and failing alerts.

### 13.6 Transfer pairing (tightens 5.3)

- The outflow must be in an account that is not a credit card or loan.
- Same currency, exactly opposite amounts, dates within three days.
- Pairing is one-to-one. The nearest date wins; ties go to the earliest.
- Cross-currency transfers are not paired. Known limit.

### 13.7 Recurring detection (tightens 5.4)

**Inputs.**
- *Outflow series*: non-transfer outflows on any account, grouped by merchant
  and account.
- *Income*: non-transfer inflows on spending accounts that are not credit
  cards. Refunds and card-payment credits therefore cannot become income.
- *Savings*: transfers paired from a spending account to a non-spending
  account, and unpaired outflows to a merchant the known list marks as a
  saving destination (for example a brokerage). A transfer paired into a loan
  account is a bill.

**Intervals and tolerances.** Weekly ±1 day, two-weekly ±2, monthly ±4,
two-monthly ±5, quarterly ±7, yearly ±10. One skipped occurrence is allowed
within a series. Minimum charges: three for weekly, two-weekly, monthly and
two-monthly; two for quarterly and yearly. Income needs two deposits, except
two-monthly income, which needs three: two dates two months apart are also a
monthly series that skipped one, and the fit with no skip would win.
Two-monthly was added for utilities such as BC Hydro and Hydro-Québec, which
commonly bill every two months.

**Amounts.**
- If the dates of a merchant group fit one interval, it is one series. Its
  amounts are *fixed* when all are within 15% of the median, otherwise
  *variable* (a utility bill), which makes it low confidence.
- If the dates do not fit one interval, the group is split into amount
  clusters (within 15% of the cluster median) and each is fitted separately.
  This is how two subscriptions at one merchant become two series.
- The expected amount is the last charge. The next expected date is the last
  date plus the interval.

**Order of detection, added while building the detector.** Real statements
showed three cases the rules above did not settle:

1. *Exact prices first.* The charges at one exact price (within 3% of each
   other) are fitted on their own before anything else. This finds a
   subscription even when the same merchant also has one-off purchases, and it
   separates two plans at one merchant. What is left over is then fitted as a
   whole, which covers variable bills and prices that creep by a few percent.
2. *A schedule must explain the merchant's recent activity.* Three visits to a
   coffee shop sometimes fall a week apart by chance. A fitted run is accepted
   only if it accounts for at least 80% of that merchant's transactions in the
   last six intervals.
3. *The first charge at a new price.* A charge that lands on a series' next
   expected date joins the series even at a different price, provided the new
   amount is between 0.5 and 1.6 times the old one. Two runs at different
   prices are joined when the second begins where the first would have
   continued. Without this a rise of more than 15% would look like one
   subscription ending and another beginning, and would be counted twice.

*Fixed or variable* is decided by how often the amount leaves its level by more
than 15%: on more than a third of the last twelve charges means variable. A
single price rise, however large, stays fixed.

**Price change.** Looked for only in a series that normally charges the same
amount from one occurrence to the next. Recorded when the latest charge differs from the median of
the previous three (or fewer) by more than 3% and by more than twice the spread
of those previous charges. The second condition stops exchange-rate movement on
a foreign-currency subscription from raising an alert every month.

**Confidence.** High: fixed amounts, at least the minimum charges, no skipped
occurrence. Low: variable amounts, a skipped occurrence, a single charge
matched by the known list, or income seen only twice.

**Known-merchant list.** Each entry has a kind and a default interval, used
when only one charge has been seen.

**State.** A series has `status` (`active`, `cancelled`, `dismissed`, `ended`)
and a separate `confirmed` flag set by the user. It also stores its account and
its `direction` (`outflow`, `income`, `saving`). The review queue is every
active, low-confidence, unconfirmed series. The user can switch a series among
subscription, bill and saving.

**Identity across re-runs.** A detected series is matched to a stored one by
account, merchant, direction and interval, and by nearest amount when several
share those. User decisions stay on the stored row.

**Ended.** A series is `ended` once two consecutive expected dates have passed
by more than the tolerance without a charge. Passed means passed within the
days Warren holds the account's transactions for: up to the last day of its
newest history and never after today, or up to today when none is recorded.
The days after the last imported statement show nothing either way, so they
never end a series, and a known merchant's single charge is still proposed
while they hide its next date.

Two further rules, found by running Plaid's sandbox data through the detector:

- A deposit whose merchant or description says it is money back (refund, reversal,
  return, rebate, cash back, reimbursement, chargeback, adjustment) is not income and
  never sets payday.
- A charge the provider puts in a food, drink, grocery or travel category is a habit
  until the user says otherwise: its series has low confidence and is proposed for
  review, unless the merchant is on the known list.

### 13.8 Projection boundaries (tightens 5.5)

- A series is **counted** when it is active, is high confidence or confirmed,
  and belongs to a spending account.
- **Occurrences.** Expected dates are the last charge date plus whole
  intervals. An expected date that has passed by more than the tolerance
  without a charge is treated as missed and skipped. One that has passed but is
  still within tolerance is **overdue**: it is still committed, and is shown at
  today's date.
- **A balance older than today.** A balance is true only as of its date, which
  for a statement import is often weeks ago. A stale balance never makes the
  answer rosier. For a charge, missed is judged against the date of the
  balance it would come out of instead of today: a charge expected after that
  date and not seen is not in the balance, so it is overdue, committed and
  shown at today, however long ago it was due. One expected more than the
  tolerance before that date would be in the balance, and is missed as before.
  A deposit is still judged against today, so one expected after the balance
  date and not seen is never counted, and a pay since then does not read as
  late. With no balance date, or one from today, nothing changes.
- **Committed** is every occurrence of a counted subscription, bill or saving
  that is overdue, or expected on or after today and **before** the horizon.
  The horizon day itself is excluded: a charge due on payday is paid from the
  new pay.
- **Horizon.** The main pay is the regular pay: among counted income series
  that come weekly, every two weeks or monthly, the one that brings in the
  most over a month (its amount spread over a month, not its single amount).
  A deposit that comes every three months or once a year is never the main
  pay, however large. If the main pay's next expected date is after today,
  that is the horizon. If it is today or overdue within tolerance (pay is due
  but has not posted), the horizon is tomorrow. Past the tolerance, roll
  forward by whole intervals. With no counted income, or only quarterly or
  yearly income, the horizon is the first day of next month, and such a
  deposit expected before it is "expected" like any second income (14.2).
- **Look-ahead.** Thirty days starting today. It contains every committed
  occurrence and every expected deposit from any counted income series, in date
  order, with a running balance that starts at spendable now. The lowest point
  and its date are reported.
- **Shortfall alert** when the running balance is below zero at any point
  before the horizon.
- Amounts in another currency are converted at the latest available rate.

### 13.9 Failures (tightens 8)

A temporary failure sets `degraded`. After three in a row the connection stays
`degraded` and an alert offers a statement import. `needs_reconnect` is used
only for login or authorisation errors. A successful sync resets the count.

A connection whose provider is not set up on this server is never called up to date,
whatever its stored status: it says Warren cannot fetch from it here, shows when data
last arrived, offers the statement import, and its accounts count as not updating.
"Up to date" is said only when data arrived in the last three days.

### 13.10 Data model additions (extends 6)

| Table | Change |
|---|---|
| `users` and related sign-in tables | Created with the rest of the schema (plan M4), because every table refers to a user |
| `connections` | add provider item id (for webhook lookup), consecutive failure count |
| `provider_users` | new: user, provider, the provider's id for that user, encrypted secret. SnapTrade needs this before any connection exists |
| `accounts` | add provider account id, `balance_as_of` |
| `transactions` | remove fingerprint; add `source` |
| `recurring_series` | add account, `direction`, `confirmed`, amount kind (fixed or variable) |
| `alerts` | add `dedupe_key` (one alert per event) and `resolved_at` |

### 13.11 API additions (extends 7)

- `GET /transactions` accepts `seriesId`.
- `POST /connections/begin` accepts a `connectionId` to reconnect.
- `DELETE /connections/:id` accepts `purge=true`.
- `POST /accounts/:id/import` accepts `balance` and `balanceAsOf`.
- `GET /today` returns today's date in Toronto, so the browser words dates from the
  server's day and not its own clock.

### 13.12 Background worker

Jobs run in a separate process started with `pnpm worker`, not inside the web
server. On start it syncs any connection not synced in the last 24 hours,
because a development machine is not always on.

Every morning, half an hour after the daily sync, and once on start, it runs
the analysis (13.13) for every user with a spending account. A shortfall comes
due with the calendar, not only with new data: without this, someone who only
imports statements or types balances in, or whose connection is broken, would
never be warned between imports. Two analyses of one user wait for each other.

### 13.13 Order after a sync write

Transfers, then recurring detection and reconciliation, then the balance
snapshot, then alerts (recurring, shortfall, connection).

### 13.14 Definition of done, exchange rates

Net worth must match the institutions exactly for CAD accounts and within 1%
for USD accounts, the difference being the exchange rate each side used.

## 14. Home screen: covered, spare, kept

Adopted on 2026-12-09 after a design review and a research pass. **Where this
section and an earlier section disagree about wording or about what Home
shows, this section is authoritative.** The projection arithmetic of 5.5 and
13.8 is unchanged.

### 14.1 Why

The first design led with "You have $X to spend before Friday's pay". The
concern was that a precise, large "to spend" figure reads as permission and
could encourage spending. Research did not settle it: no verified study
measures spending under a left-to-spend figure. One unverified working paper
reports that exact remaining-budget feedback raised spending late in a
period; one peer-reviewed study reports that budgets lower spending. Because
the wording costs nothing to change and the same number is still shown, Warren
takes the cautious framing: the subject of the headline is the commitments,
not the spending money.

### 14.2 Vocabulary

| Shown to the user | Meaning | Name in code |
|---|---|---|
| **Covered** | No shortfall before the horizon | `shortfall === false` |
| **Spoken for** | Committed occurrences before the horizon (13.8) | `committed` |
| **Expected** | Deposits from counted income other than the main pay, expected after today and before the horizon | `expectedIncome` |
| **Set aside** | Money the user has told Warren not to count as spare (14.5) | `setAside` |
| **Spare** | Spendable now, minus spoken for, plus expected, minus set aside | `leftToSpend - setAside` |
| **Kept** | What a completed pay period ended up with (14.4) | `kept` |

"Left to spend" is no longer used in the interface. It remains the name of the
value in `packages/core`: spendable now, minus spoken for, plus expected.

The main pay is never "expected": it sets the horizon, and spare is what there
is until it arrives. A deposit that is due today or overdue and has not posted
is not "expected" either. It counts when it shows up in the account.

Covered and spare follow one rule, so they cannot disagree. The shortfall test
walks the same items in date order: charges from the day they are due, expected
deposits from the day they are expected, nothing for a deposit that is due and
has not posted. The balance it ends on is spare. "Covered" is therefore never
said above a negative spare. The reverse can happen: a charge that falls before
an expected deposit leaves the user short for those days, and the headline says
so, although the sum ends above zero.

### 14.3 Headline and the sum under it

The headline is a sentence and never contains the spare figure when the user
is covered.

| State | Headline |
|---|---|
| Covered, payday horizon | "Everything is covered until <weekday>'s pay." When payday is more than six days away: "until your pay on <month day>." |
| Covered, pay due but not posted | "Everything is covered. Your pay is due." |
| Covered, no known income | "Everything is covered until the end of <month>." |
| Shortfall | "You are $X short before <weekday>'s pay." (or "before your pay on <month day>" when more than six days away, or "before the end of <month>") |
| Too little history | "Warren knows your balance, not your bills yet." |
| No spending account | An invitation to connect a bank, or add an account and import a statement, with a button to Accounts |

**Too little history.** Home never says covered before Warren could have found a
bill. While no recurring outflow is counted and Warren holds less than 60 days of
history (from the first day held on any spending account to today; none at all
counts as zero), the headline is "Warren knows your balance, not your bills yet."
A monthly bill is found from its second charge, and only two months of history
always hold two. A shortfall is still said, because it is true whatever else is
missing. A counted outflow ends the state, whenever it is due: the user has told
Warren about a bill, or Warren has found one. History is the stretches that
statement imports and syncs record, not the oldest transaction, so an account the
bank reports empty still counts the days it covered.

In this state the sum is the balances alone, with nothing spoken for and no
spare, and one next step follows: "Import the last three months from your bank,
or connect it, and Warren will find your pay, rent and bills on its own," with a
button to Accounts. The 30-day card, kept, the digest, spoken for and the two
summaries are not shown: each would state something Warren cannot know yet, and a
flat line on a chart reads as a forecast whatever sentence sits beside it. Charges
waiting for a yes or no are still shown; a yes counts a bill and ends the state.

Under the headline Home always shows the sum, so the figure can be checked:
each spending account's balance (with "as of <date>" when it is more than a
day old), minus what is spoken for before the horizon, plus each deposit
expected before the horizon from an income other than the main pay
("+ $600.00 expected from <name>, Tuesday"), minus anything set aside, equals
spare. The terms printed always add up to the spare figure printed. The
result reads "spare until <weekday>", or "spare until <month day>" when payday
is more than six days away.

More than three accounts collapse to one total. The total is a button that
opens a list of each account: its name, its balance and the date of that
balance. The list opens over the page, so nothing else moves. Opening it
moves focus into the list so the keyboard can scroll it; Escape closes it and
returns focus to the button. More than three
expected deposits collapse to one total ("expected from 4 deposits"). Below
the sum: how many regular charges the figure is based on and how many are
waiting for a yes or no.

### 14.4 Kept

For the income series that sets the horizon, a **pay period** runs from the
date of one deposit up to, but not including, the date of the next.

- **Kept** for a completed period is the signed sum of every posted
  transaction on spending accounts dated within the period. Transfers between
  two spending accounts cancel out. A regular saving leaves the spending
  accounts and so counts as money out: kept is what remained on top of it.
- Kept can be zero or negative. A negative period is shown as "You spent $X
  more than came in", never hidden.
- A period is shown only when every spending account has transactions
  covering all of it. Home shows the last completed period and up to six in
  the bar chart.
- With no income series there are no pay periods and the card is not shown.
- It is a pure function in `packages/core` over transactions, accounts and the
  income series' deposit dates. It is not stored.

### 14.5 Set aside

The user can tell Warren to stop counting an amount as spare, typically the
amount kept last period.

- Warren moves no money and says so beside the button.
- A set-aside is an amount, a currency, a created time and an optional
  released time. Open set-asides are summed and subtracted from spare, and the
  look-ahead running balance starts at spendable now minus that sum.
- The shortfall test uses the balance after set-asides. When there would be no
  shortfall without them, the headline says "You are $X short unless you use
  money you set aside".
- Undo releases the set-aside. Nothing else changes.

### 14.6 What if

Under the 30-day chart the user can enter an amount and pick a day. The
projection is recomputed with that one extra outflow and the chart redraws
with the new lowest point, or with how much the user would be short and when.

- Nothing is stored. It is the same pure function with one hypothetical
  occurrence added.
- The result is stated as arithmetic ("your lowest point is", "you would be
  short"), never as a recommendation.
- The sentence is worded from the same test as the headline (14.12, "The
  30-day sentence"): a purchase that would make the headline say short is
  reported as short by that same amount.

### 14.7 Usual pace

Beside spare, Home shows how this pay period compares with the user's own
recent ones: "By this point you have usually spent $A. This period: $B."

- **Day-to-day spending** is every outflow on a spending account that is not a
  transfer and not linked to a recurring series.
- A is the median, over the last completed pay periods (at most six), of
  day-to-day spending from the period's first day through the same day offset
  as today. B is the same sum for the current period.
- Shown only with at least three completed periods.
- The basis for this feature is an unverified research lead (a field
  experiment in which a figure shown beside the user's own past spending
  reduced discretionary spending). It is included because it is cheap and
  needs no upkeep, and it is the first candidate to remove if it does not earn
  its place.

### 14.8 Since you last looked

Home replaces the separate alert list with a short digest:

1. each unresolved alert created since the user last opened Home;
2. one line for the review queue, with the count and a link;
3. one closing line counting the regular charges that posted as expected since
   then, ending "Nothing else needs you" when 1 and 2 are empty.

Warren records when each user last opened Home. The digest never asks the user
to do anything except answer review questions, with one exception: a line about a
broken connection links to the place on Accounts where it can be fixed.

### 14.9 The 30-day chart

- A stepped balance line in the accent colour over a faint tint of it, with
  short ramps where the balance changes, horizontal gridlines and a value axis
  outside the plot on the right. The scale runs from $0 to just above the
  highest projected balance, so the line fills the plot and zero stays visible.
- Expected pay is a dashed vertical line with a label. The largest outflow is
  labelled.
- Exactly one marker on the line: the lowest point, with its amount. Charges
  are not marked on the line. When the line counts a deposit that is due and
  has not arrived, the marker says so ("Lowest: $X if what is due arrives").
- Beneath the plot, on the same time axis, a bar per day with money in above a
  baseline and money out below it, sized by amount. A what-if purchase is a bar
  in the accent colour.
- Colour: green for money in, ink for money out, the accent for the user's own
  hypothetical. Meaning never rests on colour alone; every bar has a text
  label for assistive technology and on hover.

### 14.10 Data model and API additions

| Where | Change |
|---|---|
| `set_asides` (new table) | user, amount, currency, created, released |
| `user_state` (new table) | user, time Home was last opened |
| `GET /cash-flow` | also returns spare, the set-aside total, the terms of the sum and usual pace |
| `POST /cash-flow/what-if` | amount and date in the body; returns the projection with that one extra outflow. Stores nothing. A body, not a query string, so amounts stay out of request logs |
| `GET /kept` | the last six completed pay periods, and whether the newest one listed is the period that has just ended |
| `GET /set-asides`, `POST /set-asides`, `DELETE /set-asides/:id` | list, create, release |
| `GET /digest`, `POST /digest/seen` | the items of 14.8; record that Home was opened |

### 14.11 What did not change

The review queue, the recurring screen, net worth, accounts, the "no chores"
rule and every rule in section 13. Budgets, goals and categories remain out of
Phase 1.

### 14.12 Rules settled while building (2026-12-10)

These were found by review of the finished code and are now how Warren behaves.

- **Pay that is due but has not arrived.** When the main pay is due today or late and
  has not posted, charges due today are not treated as paid from it. Warren says you
  are short until the pay shows up in the account. The 30-day line still draws the
  expected deposit (13.8).
- **A second income before payday.** A deposit from a counted income series other than
  the main pay, expected after today and before the horizon, is credited in the
  shortfall test from the day it is expected and is part of spare, as its own term in
  the sum (14.2, 14.3). The main pay is never such a term. A deposit that is due today
  or overdue and has not posted is credited nowhere until it arrives: not against
  today's charges and not against later ones. The what-if uses the same calculation.
  The 30-day line still draws every expected deposit (13.8).
- **Kept needs complete history.** A pay period is shown only when every day-to-day
  account covers all of it. *How far an account's history runs is superseded by "History
  held" below: it is the recorded stretches of days, and the date of a balance plays no
  part.* An account's history runs from its first transaction to its
  last one. For an account fetched from an institution it runs on to the date of its
  balance; a balance typed by hand proves nothing about transactions. A day-to-day account with
  no transactions means no periods are shown.
- **Old amounts in another currency.** History (kept, usual pace, net worth over time)
  uses the earliest exchange rate on file when there is none for an old date. Today's
  balances and the projection never guess a rate.
- **An older statement never rewinds a balance.** A balance from a statement replaces
  the stored one only when it is dated on or after the stored balance and not after
  today.
- **Alerts that come back.** A shortfall that clears and returns alerts again. A sign-in
  that stays broken is one alert, not one a day.
- **Other currencies in the interface.** An amount not in Canadian dollars is labelled
  with its currency, and the browser never adds two currencies together.
- **Day to day** can be set only on chequing, savings and credit card accounts.
- **Holdings** are shown under each investment account on Accounts. There is no
  separate Investments screen.
- **Each regular charge has its own page:** every time it was charged, price changes,
  rename, change of kind, cancel, and "this does not repeat", each with an undo.
- **History held.** Each account records the stretches of days for which its
  transactions are known to be complete. A statement proves only the days it covers:
  the range the file states (OFX DTSTART to DTEND, widened to its first and last row),
  or its first row to its last when it states none, as a CSV does; never after today.
  The date of the file's balance is not used: for a download of a chosen range it is
  the day of the download. A sync proves through the day it ran; one that carries on
  from the last sync extends what is held, and one that starts over begins at the
  oldest transaction the provider sends. Stretches that overlap or touch are joined;
  days between two statements that were never imported stay uncovered until they are,
  in whatever order the files arrive. The stretches are stored in `history_ranges`. An
  empty account the bank reports is complete as far back as that fetch reached. Kept uses the newest stretch, so quiet days
  inside a statement count and a gap between statements never does. A typed balance
  never changes any of this.
- **The 30-day sentence follows the headline's test.** The sentence beside the chart,
  with or without a what-if, is worked out by the server (`outlook`) and only worded by
  the browser. Before the horizon it is the headline's own shortfall and amount. It
  never counts a deposit that is due and has not arrived, although the line still draws
  it; when the line holds such a deposit a second sentence says so ("The line counts
  $500.00 from <name>, which is due and has not arrived. The figures here do not.").
  Covered until the horizon but below zero later in the thirty days reads "Later, you
  go $X below zero on <day>."
- **A deposit that arrives ahead of its date is not expected again.** An expected
  deposit is dropped when its account already holds an inflow from the same merchant,
  within 15% of the amount, dated after the last deposit the series knows, not after
  today, and nearer to this expected date than to the one before it. It is then in the
  balance and is credited nowhere else: not in spare, the shortfall test or the line.
  For the main pay the horizon moves to the payday after it. Transfers and deposits
  that belong to another series never count as the arrival.
- **Kept, when later periods are hidden,** says what will show them: a sync, or a
  statement, that reaches past the end of the pay period. It does not promise that
  importing a newer file is enough.
- **A broken connection always shows both ways forward:** sign in again, when that
  kind of institution can be connected here, and import a statement instead. Accounts
  under it show how old their balance is.
