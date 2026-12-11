import { describe, expect, test } from "vitest";
import { addressFrom, summarizeUserAgent, withClientAddress } from "./request-facts";

const request = (headers: Record<string, string>) =>
  new Request("http://localhost:3000/api/auth/sign-in/email", { method: "POST", headers });

describe("the client address Better Auth is given", () => {
  test("a client cannot choose it", () => {
    const sent = withClientAddress(
      request({ "x-warren-client-address": "203.0.113.9", "x-forwarded-for": "203.0.113.9" }),
      {},
    );
    expect(addressFrom(sent.headers)).toBeNull();
  });

  test("behind a trusted proxy it is the address the proxy saw, as a plain IP", () => {
    const v4 = withClientAddress(request({ "x-forwarded-for": "198.51.100.7" }), {
      TRUST_PROXY: "true",
    });
    expect(addressFrom(v4.headers)).toBe("198.51.100.7");
    const v6 = withClientAddress(request({ "x-forwarded-for": "2001:db8:1:2:3:4:5:6" }), {
      TRUST_PROXY: "true",
    });
    expect(addressFrom(v6.headers)).toBe("2001:0db8:0001:0002::");
  });
});

describe("browser summaries", () => {
  test("name the browser and system, never the full header", () => {
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
      ),
    ).toBe("Safari on macOS");
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
      ),
    ).toBe("Edge on Windows");
    expect(summarizeUserAgent(null)).toBeNull();
  });

  test("name whichever of the two is known when only one is", () => {
    expect(summarizeUserAgent("Firefox/140.0")).toBe("Firefox");
    expect(summarizeUserAgent("SomeApp/1.0 (Windows NT 10.0; Win64; x64)")).toBe("Windows");
  });
});
