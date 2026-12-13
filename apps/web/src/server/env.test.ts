import { describe, expect, test } from "vitest";
import { assertEnv, EnvError, envProblems, isTokenKey } from "./env";

// Made-up values that pass the checks. None is a real secret.
const KEY = Buffer.alloc(32, 7).toString("base64");
const SECRET = "x".repeat(32);
const prod = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://user:pass@db:5432/warren",
  AUTH_SECRET: SECRET,
  APP_URL: "https://warren.example.com",
  TOKEN_ENCRYPTION_KEY: KEY,
  TRUST_PROXY: "true",
  RESEND_API_KEY: "re_test_not_a_real_key",
  MAIL_FROM: "Warren <warren@example.com>",
};

describe("environment check", () => {
  test("passes a complete production setup for both the web server and the worker", () => {
    expect(envProblems(prod, "web")).toEqual([]);
    expect(envProblems(prod, "worker")).toEqual([]);
  });

  test("names every missing setting in production", () => {
    const problems = envProblems({ NODE_ENV: "production" }, "web").join("\n");
    expect(problems).toContain("DATABASE_URL");
    expect(problems).toContain("AUTH_SECRET");
    expect(problems).toContain("APP_URL");
    expect(envProblems({ NODE_ENV: "production" }, "worker").join("\n")).toContain(
      "TOKEN_ENCRYPTION_KEY",
    );
  });

  test("requires a long AUTH_SECRET and a 32-byte base64 key", () => {
    expect(envProblems({ ...prod, AUTH_SECRET: "short" }, "web")[0]).toContain("shorter than 32");
    for (const bad of [
      "abc",
      Buffer.alloc(16).toString("base64"),
      `${KEY}${KEY}`,
      "!".repeat(44),
    ]) {
      expect(isTokenKey(bad)).toBe(false);
      expect(envProblems({ ...prod, TOKEN_ENCRYPTION_KEY: bad }, "worker")).toHaveLength(1);
    }
    expect(isTokenKey(KEY)).toBe(true);
    expect(isTokenKey(KEY.replace(/=$/, ""))).toBe(true);
  });

  test("requires https for APP_URL in production, except on the machine itself", () => {
    expect(envProblems({ ...prod, APP_URL: "http://warren.example.com" }, "web")[0]).toContain(
      "https",
    );
    expect(envProblems({ ...prod, APP_URL: "ftp://warren.example.com" }, "web")).toHaveLength(1);
    expect(envProblems({ ...prod, APP_URL: "not a url" }, "web")).toHaveLength(1);
    expect(envProblems({ ...prod, APP_URL: "http://localhost:3000" }, "web")).toEqual([]);
    expect(envProblems({ ...prod, APP_URL: "http://warren.example.com" }, "worker")[0]).toContain(
      "https",
    );
  });

  test("the worker in production needs APP_URL, for the links in warning emails", () => {
    const problems = envProblems({ ...prod, APP_URL: undefined }, "worker");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("APP_URL is not set");
    expect(envProblems({ ...prod, APP_URL: "not a url" }, "worker")).toHaveLength(1);
    // In development it falls back to http://localhost:3000, as the web server does.
    expect(envProblems({ TOKEN_ENCRYPTION_KEY: KEY }, "worker")).toEqual([]);
  });

  test("in development, falls back where the code does, but still checks what is given", () => {
    expect(envProblems({ AUTH_SECRET: SECRET }, "web")).toEqual([]);
    expect(envProblems({ AUTH_SECRET: SECRET, DATABASE_URL: "mysql://x" }, "web")).toHaveLength(1);
    expect(envProblems({ AUTH_SECRET: SECRET, TOKEN_ENCRYPTION_KEY: "abc" }, "web")).toHaveLength(
      1,
    );
    expect(envProblems({}, "web").join("\n")).toContain("AUTH_SECRET");
  });

  test("the web server needs the key in production only when a provider is set up", () => {
    const noKey = { ...prod, TOKEN_ENCRYPTION_KEY: undefined };
    expect(envProblems(noKey, "web")).toEqual([]);
    expect(envProblems({ ...noKey, PLAID_CLIENT_ID: "id" }, "web")[0]).toContain(
      "TOKEN_ENCRYPTION_KEY",
    );
  });

  test("TRUST_PROXY must be spelled true or false", () => {
    expect(envProblems({ ...prod, TRUST_PROXY: "yes" }, "web")).toHaveLength(1);
    expect(envProblems({ ...prod, TRUST_PROXY: "true" }, "web")).toEqual([]);
  });

  test("the web server in production needs TRUST_PROXY=true, unless it serves only itself", () => {
    for (const TRUST_PROXY of [undefined, "false"]) {
      const problems = envProblems({ ...prod, TRUST_PROXY }, "web");
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("TRUST_PROXY must be true in production");
      expect(envProblems({ ...prod, TRUST_PROXY }, "worker")).toEqual([]);
      expect(envProblems({ ...prod, TRUST_PROXY, NODE_ENV: "development" }, "web")).toEqual([]);
      for (const APP_URL of [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://[::1]:3000",
      ]) {
        expect(envProblems({ ...prod, TRUST_PROXY, APP_URL }, "web")).toEqual([]);
      }
    }
  });

  test("the web server in production needs mail keys while sign-up is allowed", () => {
    for (const missing of ["RESEND_API_KEY", "MAIL_FROM"]) {
      for (const ALLOW_SIGN_UP of [undefined, "true"]) {
        const problems = envProblems({ ...prod, ALLOW_SIGN_UP, [missing]: " " }, "web");
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain("ALLOW_SIGN_UP=false");
      }
      expect(envProblems({ ...prod, ALLOW_SIGN_UP: "false", [missing]: undefined }, "web")).toEqual(
        [],
      );
      expect(envProblems({ ...prod, [missing]: undefined }, "worker")).toEqual([]);
      expect(envProblems({ ...prod, NODE_ENV: "test", [missing]: undefined }, "web")).toEqual([]);
    }
  });

  test("never puts a value in its message", () => {
    const secrets = {
      NODE_ENV: "production",
      DATABASE_URL: "mysql://user:hunter2-db@db/warren",
      AUTH_SECRET: "hunter2-auth",
      APP_URL: "http://hunter2-host.example",
      TOKEN_ENCRYPTION_KEY: "hunter2-key",
      TRUST_PROXY: "hunter2-proxy",
    };
    let message = "";
    try {
      assertEnv(secrets, "web");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      message = (error as Error).message;
    }
    expect(message).toContain("Warren cannot start");
    expect(message).not.toContain("hunter2");
  });
});
