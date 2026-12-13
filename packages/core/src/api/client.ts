/**
 * A typed client for Warren's API. The web app uses it now and the phone app will use
 * the same one, so no screen ever builds a URL or guesses a response shape by hand.
 */
import type { z } from "zod";
import * as s from "./schemas";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: s.ApiErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiClientOptions {
  /** Where the API lives, without a trailing slash. Defaults to this origin's `/api/v1`. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
}

type Query = Record<string, string | number | boolean | undefined>;

export type TransactionsQuery = Omit<z.infer<typeof s.transactionsQuerySchema>, "limit"> & {
  readonly limit?: number;
};

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? "/api/v1";
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function call<S extends z.ZodType>(
    schema: S,
    method: string,
    path: string,
    init: { query?: Query; json?: unknown; form?: FormData } = {},
  ): Promise<z.infer<S>> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(init.query ?? {})) {
      if (value !== undefined) search.set(key, String(value));
    }
    const url = `${baseUrl}${path}${search.size > 0 ? `?${search.toString()}` : ""}`;
    const request: RequestInit = {
      method,
      credentials: "include",
      headers: { accept: "application/json" },
    };
    if (init.json !== undefined) {
      request.body = JSON.stringify(init.json);
      request.headers = { ...request.headers, "content-type": "application/json" };
    } else if (init.form) {
      request.body = init.form;
    }

    const response = await doFetch(url, request);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = s.apiErrorSchema.safeParse(body);
      if (parsed.success) {
        const { code, message, fields } = parsed.data.error;
        throw new ApiError(response.status, code, message, fields);
      }
      throw new ApiError(response.status, "internal", "Something went wrong. Please try again.");
    }
    return schema.parse(body);
  }

  const id = encodeURIComponent;

  return {
    accounts: {
      list: () => call(s.accountsResponseSchema, "GET", "/accounts"),
      create: (input: z.input<typeof s.createAccountRequestSchema>) =>
        call(s.accountResponseSchema, "POST", "/accounts", { json: input }),
      update: (accountId: string, patch: z.input<typeof s.updateAccountRequestSchema>) =>
        call(s.accountResponseSchema, "PATCH", `/accounts/${id(accountId)}`, { json: patch }),
      /** Uploads a statement file. The balance, when given, is signed as stored. */
      importStatement: (
        accountId: string,
        file: Blob,
        balance?: { amount: number; asOf: string },
      ) => {
        const form = new FormData();
        form.set("file", file);
        if (balance) {
          form.set("balance", String(balance.amount));
          form.set("balanceAsOf", balance.asOf);
        }
        return call(s.importResponseSchema, "POST", `/accounts/${id(accountId)}/import`, { form });
      },
    },
    connections: {
      list: () => call(s.connectionsResponseSchema, "GET", "/connections"),
      begin: (input: z.input<typeof s.beginConnectRequestSchema>) =>
        call(s.beginConnectResponseSchema, "POST", "/connections/begin", { json: input }),
      complete: (input: z.input<typeof s.completeConnectRequestSchema>) =>
        call(s.connectionResponseSchema, "POST", "/connections/complete", { json: input }),
      sync: (connectionId: string) =>
        call(s.syncResponseSchema, "POST", `/connections/${id(connectionId)}/sync`),
      remove: (connectionId: string, options: { purge?: boolean } = {}) =>
        call(s.okSchema, "DELETE", `/connections/${id(connectionId)}`, {
          query: { purge: options.purge ? true : undefined },
        }),
    },
    transactions: {
      list: (query: TransactionsQuery = {}) =>
        call(s.transactionsResponseSchema, "GET", "/transactions", { query }),
    },
    holdings: { list: () => call(s.holdingsResponseSchema, "GET", "/holdings") },
    recurring: {
      list: () => call(s.recurringResponseSchema, "GET", "/recurring"),
      update: (seriesId: string, patch: z.input<typeof s.updateSeriesRequestSchema>) =>
        call(s.seriesResponseSchema, "PATCH", `/recurring/${id(seriesId)}`, { json: patch }),
    },
    cashFlow: {
      get: () => call(s.cashFlowResponseSchema, "GET", "/cash-flow"),
      /** Sent in the body, not the address, so amounts stay out of request logs. */
      whatIf: (input: z.input<typeof s.whatIfRequestSchema>) =>
        call(s.whatIfResponseSchema, "POST", "/cash-flow/what-if", { json: input }),
    },
    kept: { get: () => call(s.keptResponseSchema, "GET", "/kept") },
    setAsides: {
      list: () => call(s.setAsidesResponseSchema, "GET", "/set-asides"),
      create: (input: z.input<typeof s.createSetAsideRequestSchema>) =>
        call(s.setAsideResponseSchema, "POST", "/set-asides", { json: input }),
      release: (setAsideId: string) => call(s.okSchema, "DELETE", `/set-asides/${id(setAsideId)}`),
    },
    digest: {
      get: () => call(s.digestResponseSchema, "GET", "/digest"),
      seen: () => call(s.okSchema, "POST", "/digest/seen"),
    },
    netWorth: { get: () => call(s.netWorthResponseSchema, "GET", "/net-worth") },
    alerts: {
      list: () => call(s.alertsResponseSchema, "GET", "/alerts"),
      markRead: (alertId: string) =>
        call(s.alertResponseSchema, "PATCH", `/alerts/${id(alertId)}`, { json: { read: true } }),
    },
    preferences: {
      get: () => call(s.preferencesSchema, "GET", "/me/preferences"),
      update: (input: s.Preferences) =>
        call(s.preferencesSchema, "PUT", "/me/preferences", { json: input }),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
