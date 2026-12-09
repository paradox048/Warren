# Warren

[![CI](https://github.com/paradox048/Warren/actions/workflows/ci.yml/badge.svg)](https://github.com/paradox048/Warren/actions/workflows/ci.yml)

A personal finance tracker for Canadians that answers one question banks answer badly:
**am I covered until payday, and what is spare after everything I am already committed to?**

Warren connects bank, credit card and brokerage accounts, finds recurring charges, pay
deposits and regular savings on its own, and turns them into one plain statement with the
sum behind it. Nothing needs to be categorised or maintained by hand.

> Status: early development. See the [implementation plan](docs/plans/2026-12-09-warren-phase-1-plan.md)
> for what is built so far.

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

Checks:

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

## Security

Warren has read-only access to institutions and never sees bank passwords. Provider
tokens are encrypted at rest. No real financial data is stored in this repository; all
fixtures are synthetic.
