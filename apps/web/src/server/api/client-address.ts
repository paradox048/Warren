import { isIPv4, isIPv6 } from "node:net";

/**
 * The address a request came from, for rate limiting only. It is never logged.
 *
 * A route handler cannot see the network socket, only headers. Next fills in
 * X-Forwarded-For from the socket only when the request did not already carry one, so a
 * client can put anything it likes there. The header is therefore believed only when the
 * operator says the app sits behind a proxy that writes it: TRUST_PROXY=true.
 *
 * With TRUST_PROXY=true the LAST entry is used. A proxy appends the address it saw to
 * whatever the client sent, so the last entry is the one written by the proxy next to the
 * app and everything before it may be invented. This assumes exactly one proxy in front
 * of the app. Behind two (a CDN, then a load balancer) the last entry is the CDN, and
 * every visitor shares its buckets.
 *
 * An IPv6 address is cut to its /64 network. One home or one server is usually handed a
 * whole /64, so counting single IPv6 addresses would let one caller use billions of keys.
 *
 * Without TRUST_PROXY every caller without a session shares one bucket, named "direct".
 * That is safe (nobody can dodge a limit by inventing a header) but coarse: one noisy
 * caller can use up the shared allowance for webhooks and for signed-out requests.
 * Signed-in users are counted by user id and are not affected.
 */
export const SHARED_ADDRESS = "direct";

export function trustsProxy(env: Record<string, string | undefined> = process.env): boolean {
  return env.TRUST_PROXY === "true";
}

/** The /64 network of an IPv6 address, written in full, such as `2001:0db8:0000:0001::/64`. */
function ipv6Network(address: string): string {
  const [head = "", tail = ""] = address.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const groups = address.includes("::")
    ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => g.padStart(4, "0"))
    .join(":")}::/64`;
}

export function clientAddress(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): string {
  if (!trustsProxy(env)) return SHARED_ADDRESS;
  const forwarded = request.headers.get("x-forwarded-for");
  let address = (forwarded?.split(",").at(-1) ?? "").trim().toLowerCase();
  // An IPv6 address may arrive in brackets with a port; an IPv4 one with a port, or
  // mapped into IPv6.
  address = address
    .replace(/^\[([^\]]+)\](?::\d+)?$/, "$1")
    .replace(/^::ffff:(?=\d+\.)/, "")
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
  if (isIPv4(address)) return address;
  // A dotted IPv4 tail inside IPv6 is rare enough to count as one address.
  if (isIPv6(address)) return address.includes(".") ? address : ipv6Network(address);
  return SHARED_ADDRESS;
}
