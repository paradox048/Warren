import { clientAddress, SHARED_ADDRESS } from "../api/client-address";

/**
 * The header Better Auth reads the client address from. The auth handler always writes
 * it from `clientAddress()`, replacing whatever the client sent, so it can be believed.
 */
export const CLIENT_ADDRESS_HEADER = "x-warren-client-address";

/** A copy of the request carrying the address Warren is willing to believe. */
export function withClientAddress(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): Request {
  const headers = new Headers(request.headers);
  // An IPv6 caller arrives as its /64 network ("2001:0db8:0000:0001::/64"). Better Auth
  // takes only a plain address, and keys IPv6 by /64 itself, so the network's first
  // address stands for it.
  headers.set(CLIENT_ADDRESS_HEADER, clientAddress(request, env).replace(/\/64$/, ""));
  return new Request(request, { headers });
}

/** The trusted address, or null when the app is not behind a proxy that reports it. */
export function addressFrom(headers: Headers | undefined | null): string | null {
  const value = headers?.get(CLIENT_ADDRESS_HEADER) ?? null;
  return value && value !== SHARED_ADDRESS ? value : null;
}

const BROWSERS: readonly [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SYSTEMS: readonly [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/**
 * A short, human summary of a User-Agent header, such as "Firefox on Windows". The full
 * header is never stored for the security log: it identifies a browser too precisely.
 */
export function summarizeUserAgent(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  if (/Playwright|HeadlessChrome/.test(userAgent)) return "Automated browser";
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  const either = browser ?? system;
  if (either) return either;
  if (/^(curl|Wget|node|undici)/i.test(userAgent)) return "Command-line tool";
  return "Unknown browser";
}
