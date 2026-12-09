import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { decryptToken, encryptToken, loadTokenKey, TokenKeyError } from "./crypto";

const key = randomBytes(32);

describe("token encryption", () => {
  test("round trip", () => {
    const encrypted = encryptToken("access-sandbox-1234", key);
    expect(encrypted).not.toContain("access-sandbox-1234");
    expect(decryptToken(encrypted, key)).toBe("access-sandbox-1234");
  });

  test("the same token encrypts differently each time", () => {
    expect(encryptToken("same", key)).not.toBe(encryptToken("same", key));
  });

  test("tampered ciphertext fails instead of returning a wrong token", () => {
    const parts = encryptToken("access-sandbox-1234", key).split(".");
    const body = Buffer.from(parts[3] as string, "base64");
    body[0] = (body[0] as number) ^ 1;
    parts[3] = body.toString("base64");
    expect(() => decryptToken(parts.join("."), key)).toThrow();
  });

  test("the wrong key fails", () => {
    expect(() => decryptToken(encryptToken("x", key), randomBytes(32))).toThrow();
  });

  test("unrecognised text fails", () => {
    expect(() => decryptToken("plain-text-token", key)).toThrow(/recognised/);
  });
});

describe("loading the key", () => {
  test("accepts 32 random bytes in base64", () => {
    expect(loadTokenKey(key.toString("base64"))).toEqual(key);
  });
  test("a missing key fails loudly", () => {
    expect(() => loadTokenKey(undefined)).toThrow(TokenKeyError);
    expect(() => loadTokenKey("")).toThrow(/not set/);
  });
  test("a short key fails loudly", () => {
    expect(() => loadTokenKey(Buffer.from("too short").toString("base64"))).toThrow(/32 bytes/);
  });
});
