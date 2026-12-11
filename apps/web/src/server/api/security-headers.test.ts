import { describe, expect, test } from "vitest";
import {
  contentSecurityPolicy,
  staticSecurityHeaders,
  strictTransportSecurity,
} from "./security-headers";

const directives = (policy: string) =>
  new Map(
    policy.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values] as const;
    }),
  );

describe("security headers", () => {
  test("the production policy never allows eval and keeps everything else tight", () => {
    const csp = directives(contentSecurityPolicy({ dev: false }));
    expect(csp.get("script-src")).not.toContain("'unsafe-eval'");
    expect(csp.get("script-src")).toEqual([
      "'self'",
      "'unsafe-inline'",
      "https://cdn.plaid.com/link/v2/stable/link-initialize.js",
    ]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'self'"]);
    expect(csp.get("form-action")).toEqual(["'self'"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(csp.get("frame-src")).toEqual(["https://cdn.plaid.com"]);
    expect(csp.get("connect-src")).not.toContain("ws:");
    for (const values of csp.values()) expect(values).not.toContain("*");
  });

  test("development adds only eval and the reload websocket", () => {
    const prod = directives(contentSecurityPolicy({ dev: false }));
    const dev = directives(contentSecurityPolicy({ dev: true }));
    expect(dev.get("script-src")).toEqual([...(prod.get("script-src") ?? []), "'unsafe-eval'"]);
    expect(dev.get("connect-src")).toEqual([...(prod.get("connect-src") ?? []), "ws:", "wss:"]);
  });

  test("sends the fixed headers", () => {
    const headers = new Map(staticSecurityHeaders({ dev: false }).map((h) => [h.key, h.value]));
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("Permissions-Policy")).toBe(
      "camera=(), microphone=(), geolocation=(), payment=()",
    );
    expect(headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin-allow-popups");
  });

  test("asks for https only when the public address is https", () => {
    expect(strictTransportSecurity("https://warren.example.com")).toMatch(/^max-age=31536000/);
    expect(strictTransportSecurity("http://localhost:3000")).toBeNull();
    expect(strictTransportSecurity(undefined)).toBeNull();
    expect(strictTransportSecurity("nonsense")).toBeNull();
  });
});
