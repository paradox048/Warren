import { describe, expect, test } from "vitest";
import { ApiError, createApiClient } from "./client";

interface Call {
  url: string;
  init: RequestInit;
}

function client(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const api = createApiClient({
    baseUrl: "https://warren.test/api/v1",
    fetch: ((url: string, init: RequestInit) => {
      const call = { url, init };
      calls.push(call);
      return Promise.resolve(respond(call));
    }) as unknown as typeof fetch,
  });
  return { api, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("apiClient", () => {
  test("builds the address and query, leaving out what is not set", async () => {
    const { api, calls } = client(() => json({ items: [], nextCursor: null }));
    await api.transactions.list({ accountId: "a 1", q: "coffee", limit: 20 });
    expect(calls[0]?.url).toBe(
      "https://warren.test/api/v1/transactions?accountId=a+1&q=coffee&limit=20",
    );
    expect(calls[0]?.init).toMatchObject({ method: "GET", credentials: "include" });
  });

  test("sends JSON bodies and escapes ids in the path", async () => {
    const { api, calls } = client(() => json({ ok: true }));
    await api.setAsides.release("a/b");
    expect(calls[0]?.url).toBe("https://warren.test/api/v1/set-asides/a%2Fb");
    await api.connections.remove("c1", { purge: true });
    expect(calls[1]?.url).toBe("https://warren.test/api/v1/connections/c1?purge=true");
  });

  test("a what-if amount travels in the body, never in the address", async () => {
    const { api, calls } = client(() => json({ nope: true }));
    await expect(api.cashFlow.whatIf({ amount: 123456, date: "2026-12-12" })).rejects.toThrow();
    expect(calls[0]?.url).toBe("https://warren.test/api/v1/cash-flow/what-if");
    expect(calls[0]?.init.body).toBe('{"amount":123456,"date":"2026-12-12"}');
  });

  test("a statement is uploaded as a form with the balance beside it", async () => {
    const { api, calls } = client(() => json({ format: "ofx", added: 3, skipped: 1 }));
    const result = await api.accounts.importStatement("acc", new Blob(["x"]), {
      amount: -40000,
      asOf: "2026-12-09",
    });
    expect(result).toEqual({ format: "ofx", added: 3, skipped: 1 });
    const form = calls[0]?.init.body as FormData;
    expect(form.get("balance")).toBe("-40000");
    expect(form.get("balanceAsOf")).toBe("2026-12-09");
    expect(form.get("file")).toBeInstanceOf(Blob);
  });

  test("an error response becomes an ApiError with its code and fields", async () => {
    const { api } = client(() =>
      json(
        {
          error: {
            code: "invalid_request",
            message: "Check the amount.",
            fields: { amount: "Too small" },
          },
        },
        400,
      ),
    );
    const error = await api.setAsides.create({ amount: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: "invalid_request",
      message: "Check the amount.",
      fields: { amount: "Too small" },
    });
  });

  test("an error that is not in the shared shape is reported without its contents", async () => {
    const { api } = client(() => new Response("<html>stack trace</html>", { status: 502 }));
    const error = await api.kept.get().catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 502, code: "internal" });
    expect((error as Error).message).not.toContain("stack");
  });

  test("a response in the wrong shape is rejected rather than trusted", async () => {
    const { api } = client(() => json({ accounts: [{ id: "a" }] }));
    await expect(api.accounts.list()).rejects.toThrow();
  });
});
