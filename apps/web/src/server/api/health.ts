import { getContext } from "../context";
import { apiHeaders } from "./handler";
import { enforceAddressLimit, RATE_LIMITS } from "./ratelimit";

/** How long the database has to answer before it counts as unreachable. */
export const HEALTH_TIMEOUT_MS = 2_000;

export interface HealthBody {
  readonly ok: boolean;
  readonly database: "ok" | "unreachable";
}

/** Runs `select 1`, or gives up after the timeout. Never throws. */
async function databaseAnswers(timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      getContext()
        .db.execute("select 1")
        .then(
          () => true,
          () => false,
        ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The health check, for a container host or an uptime monitor. It is public, so it says
 * only whether the app is up and can reach its database: no version, no counts, no error
 * text. It answers 503 when the database cannot be reached, so a host can tell.
 */
export function healthRoute(timeoutMs = HEALTH_TIMEOUT_MS) {
  return async (request: Request): Promise<Response> => {
    const headers = apiHeaders(crypto.randomUUID());
    const limited = await enforceAddressLimit(RATE_LIMITS.health, request, headers);
    if (limited) return limited;
    const database = (await databaseAnswers(timeoutMs)) ? "ok" : "unreachable";
    const body: HealthBody = { ok: database === "ok", database };
    return Response.json(body, { status: body.ok ? 200 : 503, headers });
  };
}
