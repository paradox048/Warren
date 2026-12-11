# Security

Warren holds read access to people's bank and brokerage accounts. This file says how to
report a problem and what the design does and does not protect against.

## Reporting a problem

Please report it privately through GitHub's "Report a vulnerability" button on this
repository (Security tab, private vulnerability reporting). Do not open a public issue.

Include what you found, how to reproduce it, and what you think it allows. You will get
an answer within a week. This is a personal project with no bounty. Please test only
against your own installation, never against someone else's, and never with real
financial data that is not yours.

## What the design protects against

**A stolen database.** Provider access tokens are encrypted with AES-256-GCM under
`TOKEN_ENCRYPTION_KEY`, which lives only in the environment, never in the database.
Passwords are hashed by Better Auth. Bank passwords never reach Warren: people sign in
on Plaid's or SnapTrade's own pages. A copy of the database alone does not give access
to anyone's accounts at their bank. It does expose the transactions themselves, which
are stored in clear text.

**Cross-site requests.** Sessions are HTTP-only cookies. Every API request that can
change something must come from Warren's own pages: its Origin must be the app's
address, and a request the browser marks as coming from another site is refused even
without an Origin. A Content-Security-Policy limits scripts to Warren's own origin and
Plaid's one script, forbids plugins, and stops other sites from framing Warren.

**A stolen session.** Cookies are HTTP-only, so page script cannot read them, and are
marked Secure when the app is served over https, which production requires
(Strict-Transport-Security is sent). Every query takes the signed-in user's id, so a
session only ever reaches its own user's data. API answers are marked `no-store` so
they are not kept by shared caches or the browser.

**Forged webhooks.** A webhook is acted on only after the provider's signature over the
exact body is verified, and only within a few minutes of when it was signed. Even a
genuine one can only ask Warren to fetch again from the provider; nothing in its body is
believed.

**Abusive clients.** Every API route is rate-limited: signed-in users by account,
everything else (signed-out requests, webhooks, the health check) by address. In
production the web server will not start unless it reads the address from its proxy
(`TRUST_PROXY=true`), so one signed-out caller cannot use up everyone's allowance. Request
bodies are refused past a size limit before they are held in memory. Sign-in has its own
limits in Better Auth.

**Leaks through logs and errors.** Error answers carry a fixed message, never an
error's own text, a stack trace or SQL. Logs name a request id, the method and the path;
never the user, a query string, a body, a token or an amount.

## What it does not protect against

- **A compromised server.** Anyone who can read the server's environment has the token
  key and the database, and so everything.
- **A stolen database together with the key**, for example a backup stored beside it.
- **A compromised device or browser** of a user, or a browser extension with access to
  the page.
- **A malicious or compromised dependency** in the build. CI fails on known high
  severity advisories in production dependencies (`pnpm audit --prod`), which catches
  only what is already known.
- **Script injection through inline script.** The policy allows inline scripts, because
  pages are prerendered and cannot carry a per-request nonce (see
  docs/engineering-design.md, decision 72). React's escaping is what keeps injected
  markup inert.
- **Distributed abuse.** Limits are per account and per address, kept in one server's
  memory. Many addresses, or several app instances, get through. See docs/deploy.md.
- **Plaid, SnapTrade or a bank being compromised.**
- **Key rotation.** `TOKEN_ENCRYPTION_KEY` cannot yet be rotated without every
  connection signing in again (docs/deploy.md).
- **Row-level security.** Isolation between users rests on every query taking a user id,
  not on PostgreSQL policies.
