import { isIsoDate, type FxRate, type IsoDate } from "@warren/core";

/**
 * Daily USD/CAD rates from the Bank of Canada's public Valet API. It is official, free
 * and needs no key. Nothing about the user is sent: the request is the same for everyone.
 */
const VALET = "https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json";
const TIMEOUT_MS = 15_000;

export class RateFetchError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RateFetchError";
  }
}

/**
 * Fetches the published rates from `from` onwards. The bank publishes on business days
 * only, so weekends and holidays are simply absent; `rateOn` falls back to the most
 * recent earlier day.
 */
export async function fetchUsdCadRates(
  from: IsoDate,
  fetcher: typeof fetch = fetch,
): Promise<FxRate[]> {
  if (!isIsoDate(from)) throw new RateFetchError("The start date is not a date");
  let response: Response;
  try {
    response = await fetcher(`${VALET}?start_date=${from}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new RateFetchError("The Bank of Canada could not be reached", { cause: error });
  }
  if (!response.ok) throw new RateFetchError(`The Bank of Canada answered ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new RateFetchError("The Bank of Canada sent something that is not JSON", {
      cause: error,
    });
  }
  return parseValet(body);
}

/** Reads a Valet observations response. Rows that are not a date and a positive rate are skipped. */
export function parseValet(body: unknown): FxRate[] {
  const observations = (body as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(observations)) {
    throw new RateFetchError("The Bank of Canada response has no observations in it");
  }
  const rates: FxRate[] = [];
  for (const row of observations as { d?: unknown; FXUSDCAD?: { v?: unknown } }[]) {
    const date = row?.d;
    const rate = Number(row?.FXUSDCAD?.v);
    if (typeof date !== "string" || !isIsoDate(date)) continue;
    if (!Number.isFinite(rate) || rate <= 0) continue;
    rates.push({ date, from: "USD", to: "CAD", rate });
  }
  return rates;
}
