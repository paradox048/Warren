/**
 * Whether a request that can change something was sent by one of Warren's own pages.
 *
 * A browser sends Origin on every POST, PUT, PATCH and DELETE, and on a cross-site
 * request it cannot be forged by the page that caused it. It must name this app: the
 * public address in APP_URL, or the host the request was sent to (which covers the
 * app reached on another local name, such as 127.0.0.1 instead of localhost).
 *
 * Origin can be missing: some privacy tools strip it, and clients that are not browsers
 * (curl, the future phone app) do not send it. Those are let through, because without a
 * browser there is no other site to fear and the session cookie is still required. The
 * exception is a browser that says outright, through Sec-Fetch-Site, that the request
 * came from another site: that is refused whatever Origin says.
 */
export function isSameOrigin(
  request: Request,
  appUrl: string | undefined = process.env.APP_URL,
): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return false;

  const origin = request.headers.get("origin");
  if (origin === null) return true;
  let from: URL;
  try {
    from = new URL(origin);
  } catch {
    // Includes the literal "null" a sandboxed frame or a privacy redirect sends.
    return false;
  }
  if (appUrl) {
    try {
      if (from.origin === new URL(appUrl).origin) return true;
    } catch {
      // A malformed APP_URL is reported at start by env.ts; here it just never matches.
    }
  }
  const host = request.headers.get("host") ?? new URL(request.url).host;
  return from.host === host;
}
