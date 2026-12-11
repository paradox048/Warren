/**
 * The security headers sent with every response. Kept in one place, with tests, and read
 * by next.config.ts (the headers that never change) and proxy.ts (Strict-Transport-
 * Security, which depends on APP_URL when the server starts, not when it was built).
 *
 * Why the script policy is static and not a per-request nonce: this app uses Cache
 * Components, so most pages are served from a shell prerendered at build time, and the
 * inline scripts in that shell (React's streamed data) cannot carry a nonce made for a
 * request that did not exist yet. Next's own guide says nonces need every page rendered
 * per request and do not work with partial prerendering. So scripts are limited to this
 * origin and Plaid's one script, and inline scripts are allowed. React escapes all text
 * it renders and the app never sets raw HTML, which is what keeps injected script out.
 */

/** Plaid asks that Link is always loaded from this exact address (lib/connect.ts). */
export const PLAID_LINK_SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";

export function contentSecurityPolicy({ dev }: { dev: boolean }): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // 'unsafe-inline' for the streamed data in prerendered shells (see above). Development
    // also needs eval: React uses it to rebuild server error stacks in the browser.
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      PLAID_LINK_SCRIPT,
      ...(dev ? ["'unsafe-eval'"] : []),
    ],
    // React writes style attributes (chart positions) and Next inlines some styles.
    "style-src": ["'self'", "'unsafe-inline'"],
    // Fonts are downloaded at build time by next/font and served from here.
    "font-src": ["'self'"],
    // The app's own icons; data: for small images inlined into CSS.
    "img-src": ["'self'", "data:"],
    // Plaid Link's window is an iframe from its CDN; it talks to Plaid from there.
    "frame-src": ["https://cdn.plaid.com"],
    // The Link script on our page reports to Plaid's API host for the environment in use.
    // Development adds the websocket the bundler uses to reload changed code.
    "connect-src": [
      "'self'",
      "https://production.plaid.com",
      "https://sandbox.plaid.com",
      ...(dev ? ["ws:", "wss:"] : []),
    ],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

/** Headers that are the same on every response of a build. */
export function staticSecurityHeaders({ dev }: { dev: boolean }): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ dev }) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), payment=()",
    },
    // Keeps other sites' windows from reaching into ours, while still letting a window we
    // open (a bank's sign-in that Plaid opens for OAuth) report back. 'same-origin' would
    // cut that pop-up off. SnapTrade is a full-page redirect and is unaffected either way.
    { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
    // Older browsers ignore frame-ancestors; this says the same to them.
    { key: "X-Frame-Options", value: "DENY" },
  ];
}

/**
 * Strict-Transport-Security, only when the app's public address is https. Sent over plain
 * http it would be ignored anyway; sent from a machine reached over http it could lock
 * a browser out of the name for a year.
 */
export function strictTransportSecurity(appUrl: string | undefined): string | null {
  if (!appUrl) return null;
  try {
    return new URL(appUrl).protocol === "https:" ? "max-age=31536000; includeSubDomains" : null;
  } catch {
    return null;
  }
}
