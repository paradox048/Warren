import { describe, expect, test } from "vitest";
import { clientAddress, SHARED_ADDRESS } from "./client-address";

const from = (forwarded?: string) =>
  new Request("http://warren.test/", {
    headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
  });
const trusted = { TRUST_PROXY: "true" };

describe("client address", () => {
  test("is never taken from a header unless TRUST_PROXY is exactly true", () => {
    for (const env of [
      {},
      { TRUST_PROXY: "1" },
      { TRUST_PROXY: "TRUE" },
      { TRUST_PROXY: "false" },
    ]) {
      expect(clientAddress(from("203.0.113.7"), env)).toBe(SHARED_ADDRESS);
    }
  });

  test("behind a proxy, is the last entry, the one the proxy wrote", () => {
    expect(clientAddress(from("203.0.113.7"), trusted)).toBe("203.0.113.7");
    expect(clientAddress(from("6.6.6.6, 203.0.113.7"), trusted)).toBe("203.0.113.7");
    expect(clientAddress(from(" 6.6.6.6 ,203.0.113.7 "), trusted)).toBe("203.0.113.7");
  });

  test("drops a port and the IPv6 wrapping around an IPv4 address", () => {
    expect(clientAddress(from("203.0.113.7:51234"), trusted)).toBe("203.0.113.7");
    expect(clientAddress(from("::ffff:203.0.113.7"), trusted)).toBe("203.0.113.7");
  });

  test("drops the brackets and port around an IPv6 address", () => {
    expect(clientAddress(from("[2001:db8:1:2::1]:443"), trusted)).toBe("2001:0db8:0001:0002::/64");
    expect(clientAddress(from("[2001:db8:1:2::1]"), trusted)).toBe("2001:0db8:0001:0002::/64");
    expect(clientAddress(from("[::ffff:203.0.113.7]:443"), trusted)).toBe("203.0.113.7");
  });

  test("groups IPv6 by its /64 network", () => {
    const a = clientAddress(from("2001:db8:1:2:aaaa::1"), trusted);
    const b = clientAddress(from("2001:DB8:1:2:bbbb:cccc:dddd:eeee"), trusted);
    expect(a).toBe("2001:0db8:0001:0002::/64");
    expect(b).toBe(a);
    expect(clientAddress(from("2001:db8:1:3::1"), trusted)).not.toBe(a);
    expect(clientAddress(from("::1"), trusted)).toBe("0000:0000:0000:0000::/64");
  });

  test("falls back to the shared bucket for anything that is not an address", () => {
    for (const value of [undefined, "", "unknown", "<script>", "1.2.3", "999.1.1.1", "a, "]) {
      expect(clientAddress(from(value), trusted)).toBe(SHARED_ADDRESS);
    }
  });
});
