import { describe, expect, test } from "vitest";
import { isSameOrigin } from "./origin";

const request = (headers: Record<string, string>, url = "http://localhost:3000/api/v1/x") =>
  new Request(url, { method: "POST", headers });
const APP = "https://warren.example.com";

describe("same-origin check", () => {
  test("lets through a request whose Origin is the app's public address", () => {
    // Behind a proxy the Host the app sees can be an internal name.
    expect(isSameOrigin(request({ origin: APP, host: "web:3000" }), APP)).toBe(true);
  });

  test("lets through a request whose Origin is the host it was sent to", () => {
    expect(
      isSameOrigin(request({ origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" }), APP),
    ).toBe(true);
    expect(isSameOrigin(request({ origin: "http://localhost:3000" }), undefined)).toBe(true);
  });

  test("refuses another site, a look-alike, another port or scheme on the public name", () => {
    for (const origin of [
      "https://evil.example",
      "https://warren.example.com.evil.example",
      "https://warren.example.com:8443",
      "http://warren.example.com",
      "null",
      "not a url",
    ]) {
      expect(isSameOrigin(request({ origin, host: "web:3000" }), APP), origin).toBe(false);
    }
  });

  test("refuses a request with no Origin that the browser marks as from another site", () => {
    expect(isSameOrigin(request({ "sec-fetch-site": "cross-site" }), APP)).toBe(false);
    expect(isSameOrigin(request({ "sec-fetch-site": "same-site" }), APP)).toBe(false);
  });

  test("believes Sec-Fetch-Site over an Origin that claims to be ours", () => {
    expect(isSameOrigin(request({ origin: APP, "sec-fetch-site": "cross-site" }), APP)).toBe(false);
  });

  test("lets through a request with no Origin from the same origin, the address bar, or no browser", () => {
    expect(isSameOrigin(request({ "sec-fetch-site": "same-origin" }), APP)).toBe(true);
    expect(isSameOrigin(request({ "sec-fetch-site": "none" }), APP)).toBe(true);
    expect(isSameOrigin(request({}), APP)).toBe(true);
  });

  test("a malformed APP_URL never matches but does not break the Host comparison", () => {
    expect(isSameOrigin(request({ origin: "http://localhost:3000" }), "::bad::")).toBe(true);
    expect(isSameOrigin(request({ origin: "https://evil.example" }), "::bad::")).toBe(false);
  });
});
