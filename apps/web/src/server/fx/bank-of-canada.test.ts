import { describe, expect, test } from "vitest";
import { fetchUsdCadRates, parseValet, RateFetchError } from "./bank-of-canada";

/** The shape the Valet API returns, with made-up values. */
const RECORDED = {
  terms: { url: "https://www.bankofcanada.ca/terms/" },
  seriesDetail: {
    FXUSDCAD: { label: "USD/CAD", description: "US dollar to Canadian dollar daily exchange rate" },
  },
  observations: [
    { d: "2026-12-07", FXUSDCAD: { v: "1.3987" } },
    { d: "2026-12-08", FXUSDCAD: { v: "1.4012" } },
    { d: "not-a-date", FXUSDCAD: { v: "1.4" } },
    { d: "2026-12-09", FXUSDCAD: { v: "" } },
    { d: "2026-12-10" },
  ],
};

const respond = (body: unknown, status = 200) =>
  (() =>
    Promise.resolve(new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;

describe("Bank of Canada rates", () => {
  test("reads the published days and skips rows it cannot use", () => {
    expect(parseValet(RECORDED)).toEqual([
      { date: "2026-12-07", from: "USD", to: "CAD", rate: 1.3987 },
      { date: "2026-12-08", from: "USD", to: "CAD", rate: 1.4012 },
    ]);
  });

  test("asks for rates from the given day and sends nothing else", async () => {
    let asked = "";
    const fetcher = ((url: string) => {
      asked = url;
      return Promise.resolve(new Response(JSON.stringify(RECORDED)));
    }) as unknown as typeof fetch;
    expect(await fetchUsdCadRates("2026-12-01", fetcher)).toHaveLength(2);
    expect(asked).toBe(
      "https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2026-12-01",
    );
  });

  test("failures are reported as RateFetchError", async () => {
    await expect(fetchUsdCadRates("2026-12-01", respond({}, 503))).rejects.toThrow("answered 503");
    await expect(fetchUsdCadRates("2026-12-01", respond({ nope: true }))).rejects.toThrow(
      "no observations",
    );
    await expect(fetchUsdCadRates("12/01/2026", respond(RECORDED))).rejects.toThrow(RateFetchError);
    const offline = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    await expect(fetchUsdCadRates("2026-12-01", offline)).rejects.toThrow("could not be reached");
    const html = (() => Promise.resolve(new Response("<html>"))) as unknown as typeof fetch;
    await expect(fetchUsdCadRates("2026-12-01", html)).rejects.toThrow("not JSON");
  });
});
