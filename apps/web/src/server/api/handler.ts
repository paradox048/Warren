import { MissingRateError, type ApiErrorBody, type ApiErrorCode } from "@warren/core";
import type { Executor } from "@warren/db";
import { ProviderError } from "@warren/providers";
import type { z } from "zod";
import { getContext, type ServerContext } from "../context";
import { BodyTooLargeError, MAX_JSON_BYTES, readLimited } from "./body";
import { isSameOrigin } from "./origin";
import { enforceAddressLimit, enforceUserLimit, RATE_LIMITS } from "./ratelimit";

/** An error a route raises on purpose. Its message is shown to the user. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFound = (what = "That") =>
  new HttpError(404, "not_found", `${what} was not found.`);

export interface RouteInput<P, Q, B> {
  /** The signed-in user. Every query a route makes takes this first. */
  readonly userId: string;
  readonly db: Executor;
  readonly params: P;
  readonly query: Q;
  readonly body: B;
  readonly server: ServerContext;
}

export interface RouteSpec<P, Q, B, O> {
  readonly params?: z.ZodType<P>;
  readonly query?: z.ZodType<Q>;
  /** A JSON body. */
  readonly body?: z.ZodType<B>;
  /** A multipart form, for file uploads. The route reads it as `body`. */
  readonly form?: (form: FormData) => B | Promise<B>;
  /**
   * The largest body accepted, in bytes. A larger one is refused before it is read into
   * memory. Defaults to a size no JSON request comes near; an upload route sets its own.
   */
  readonly maxBodyBytes?: number;
  /** What to answer when the body is larger than that. */
  readonly tooLarge?: () => HttpError;
  readonly output: z.ZodType<O>;
  readonly status?: number;
  handle(input: RouteInput<P, Q, B>): Promise<O>;
}

type NextRouteContext = { params: Promise<Record<string, string | string[] | undefined>> };
export type RouteHandler = ((request: Request, context: NextRouteContext) => Promise<Response>) & {
  /** Read by the test that walks every route. */
  readonly requiresSession: true;
};

/**
 * Headers on every API answer. Each one may carry the user's data, so nothing between
 * here and the browser, nor the browser itself, may keep a copy. The request id lets a
 * log line be matched to a report without the log holding anything about the person.
 */
export function apiHeaders(requestId: string): Record<string, string> {
  return { "cache-control": "no-store", "x-request-id": requestId };
}

/** The API's one error shape. Only the message chosen here is sent: never an error's own text. */
export function apiError(
  status: number,
  code: ApiErrorCode,
  message: string,
  headers: Record<string, string>,
  fields?: Record<string, string>,
): Response {
  const body: ApiErrorBody = { error: fields ? { code, message, fields } : { code, message } };
  return Response.json(body, { status, headers });
}

function parse<T>(schema: z.ZodType<T> | undefined, value: unknown, what: string): T {
  if (!schema) return undefined as T;
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    fields[issue.path.join(".") || what] ??= issue.message;
  }
  throw new HttpError(400, "invalid_request", `The ${what} is not valid.`, fields);
}

/** Reads the body within the route's limit, or raises the route's "too large" answer. */
async function readBody(
  request: Request,
  spec: { maxBodyBytes?: number; tooLarge?: () => HttpError },
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return await readLimited(request, spec.maxBodyBytes ?? MAX_JSON_BYTES);
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
    throw spec.tooLarge?.() ?? new HttpError(413, "invalid_request", "That request is too large.");
  }
}

/**
 * Wraps a route so that every one of them, in this order: requires a session (a caller
 * without one is counted by address and refused), refuses a state-changing request from
 * another site, counts the request against the user's rate limit, validates what came
 * in, runs, validates what goes out, and answers errors in the one shared shape. A route
 * cannot skip a step, because there is no other way to make a route.
 *
 * Logs name the request id, method and path, never the user, the query string, a body
 * or an error's message (which can quote SQL and the values in it).
 */
export function defineRoute<P = undefined, Q = undefined, B = undefined, O = unknown>(
  spec: RouteSpec<P, Q, B, O>,
): RouteHandler {
  const handler = async (request: Request, context: NextRouteContext): Promise<Response> => {
    const requestId = crypto.randomUUID();
    const headers = apiHeaders(requestId);
    const fail = (
      status: number,
      code: ApiErrorCode,
      message: string,
      fields?: Record<string, string>,
    ) => apiError(status, code, message, headers, fields);
    const where = () => `[api] ${requestId} ${request.method} ${new URL(request.url).pathname}`;
    try {
      const server = getContext();
      const session = await server.session(request);
      if (!session) {
        const limited = await enforceAddressLimit(RATE_LIMITS.anonymous, request, headers);
        return limited ?? fail(401, "unauthenticated", "Sign in to continue.");
      }
      // Checked before counting, so another site cannot use up a user's allowance.
      if (request.method !== "GET" && request.method !== "HEAD" && !isSameOrigin(request)) {
        return fail(403, "forbidden", "That request came from somewhere else.");
      }
      const limited = await enforceUserLimit(request, session.userId, headers);
      if (limited) {
        console.warn(`${where()}: rate limited`);
        return limited;
      }

      const params = parse(spec.params, await context.params, "address");
      const query = parse(
        spec.query,
        Object.fromEntries(new URL(request.url).searchParams),
        "query",
      );
      let body = undefined as B;
      if (spec.form) {
        const bytes = await readBody(request, spec);
        // Parsed from the bytes already counted, never from the request's own stream.
        const form = await new Response(bytes, {
          headers: { "content-type": request.headers.get("content-type") ?? "" },
        })
          .formData()
          .catch(() => null);
        if (!form) throw new HttpError(400, "invalid_request", "Expected a form with a file.");
        body = await spec.form(form);
      } else if (spec.body) {
        const bytes = await readBody(request, spec);
        let json: unknown;
        try {
          json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        } catch {
          json = undefined;
        }
        if (json === undefined)
          throw new HttpError(400, "invalid_request", "Expected a JSON body.");
        body = parse(spec.body, json, "request");
      }

      const result = await spec.handle({
        userId: session.userId,
        db: server.db,
        params,
        query,
        body,
        server,
      });
      const output = spec.output.safeParse(result);
      if (!output.success) {
        // A bug on our side. The response is withheld rather than sent in a shape clients do not expect.
        console.error(`${where()}: response did not match its schema`);
        return fail(500, "internal", "Something went wrong. Please try again.");
      }
      return Response.json(output.data, { status: spec.status ?? 200, headers });
    } catch (error) {
      if (error instanceof HttpError)
        return fail(error.status, error.code, error.message, error.fields);
      if (error instanceof ProviderError) {
        // The reason is written for the user and holds nothing from the institution.
        console.warn(`${where()}: provider ${error.code}`);
        return fail(502, "provider_unavailable", error.reason);
      }
      if (error instanceof MissingRateError) {
        return fail(
          409,
          "conflict",
          "An exchange rate needed to work this out has not arrived yet. Please try again later.",
        );
      }
      // Names only: an error message can quote a query and the values in it.
      console.error(`${where()}: ${error instanceof Error ? error.name : "error"}`);
      return fail(500, "internal", "Something went wrong. Please try again.");
    }
  };
  return Object.assign(handler, { requiresSession: true as const });
}
