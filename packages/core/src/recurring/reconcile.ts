import { INTERVALS_PER_YEAR, type IsoDate } from "../dates";
import { displayMerchant } from "../merchants/normalise";
import type { AlertType, RecurringSeries, SeriesStatus } from "../model";
import { format, money } from "../money";
import type { DetectedPriceChange, DetectedSeries } from "./detect";
import { hasEnded } from "./interval";

/** Fields the detector owns. Everything else on a stored series belongs to the user. */
export type DerivedFields = Pick<
  RecurringSeries,
  | "interval"
  | "amount"
  | "currency"
  | "amountKind"
  | "confidence"
  | "lastDate"
  | "nextDate"
  | "occurrences"
>;

export interface SeriesCreate {
  /** Stands in for the id until the database assigns one. Alerts refer to it. */
  readonly tempKey: string;
  readonly series: Omit<RecurringSeries, "id">;
  readonly transactionIds: readonly string[];
  readonly priceChanges: readonly DetectedPriceChange[];
}

export interface SeriesUpdate {
  readonly id: string;
  readonly patch: Partial<DerivedFields> & { status?: SeriesStatus };
  /** Null when the series was not re-detected and its links should be left alone. */
  readonly transactionIds: readonly string[] | null;
  readonly priceChanges: readonly DetectedPriceChange[];
}

export interface AlertDraft {
  readonly type: AlertType;
  /** A stored series id, or the tempKey of a series being created. */
  readonly seriesRef: string | null;
  readonly dedupeKey: string;
  readonly message: string;
}

export interface ReconcileResult {
  readonly creates: readonly SeriesCreate[];
  readonly updates: readonly SeriesUpdate[];
  readonly alerts: readonly AlertDraft[];
}

export interface ReconcileInput {
  readonly detected: readonly DetectedSeries[];
  readonly existing: readonly RecurringSeries[];
  readonly today: IsoDate;
}

const groupKey = (s: Pick<RecurringSeries, "accountId" | "merchant" | "direction">) =>
  `${s.accountId}|${s.merchant}|${s.direction}`;

function derived(d: DetectedSeries): DerivedFields {
  return {
    interval: d.interval,
    amount: d.amount,
    currency: d.currency,
    amountKind: d.amountKind,
    confidence: d.confidence,
    lastDate: d.lastDate,
    nextDate: d.nextDate,
    occurrences: d.occurrences,
  };
}

/**
 * Pairs each detected series with the stored series it continues (spec 13.7): same
 * account, merchant and direction, preferring the same interval and then the nearest
 * amount. This keeps a series' identity when its price or billing day changes.
 */
function matchSeries(
  detected: readonly DetectedSeries[],
  existing: readonly RecurringSeries[],
): {
  pairs: [DetectedSeries, RecurringSeries][];
  unmatchedDetected: DetectedSeries[];
  unmatchedExisting: RecurringSeries[];
} {
  const existingByGroup = new Map<string, RecurringSeries[]>();
  for (const e of existing) {
    const list = existingByGroup.get(groupKey(e));
    if (list) list.push(e);
    else existingByGroup.set(groupKey(e), [e]);
  }

  const candidates: {
    d: DetectedSeries;
    e: RecurringSeries;
    intervalDiffers: number;
    gap: number;
  }[] = [];
  for (const d of detected) {
    for (const e of existingByGroup.get(groupKey(d)) ?? []) {
      candidates.push({
        d,
        e,
        intervalDiffers: d.interval === e.interval ? 0 : 1,
        gap: Math.abs(d.amount - e.amount),
      });
    }
  }
  candidates.sort(
    (a, b) =>
      a.intervalDiffers - b.intervalDiffers || a.gap - b.gap || a.e.id.localeCompare(b.e.id),
  );

  const usedDetected = new Set<DetectedSeries>();
  const usedExisting = new Set<string>();
  const pairs: [DetectedSeries, RecurringSeries][] = [];
  for (const c of candidates) {
    if (usedDetected.has(c.d) || usedExisting.has(c.e.id)) continue;
    usedDetected.add(c.d);
    usedExisting.add(c.e.id);
    pairs.push([c.d, c.e]);
  }
  return {
    pairs,
    unmatchedDetected: detected.filter((d) => !usedDetected.has(d)),
    unmatchedExisting: existing.filter((e) => !usedExisting.has(e.id)),
  };
}

function nextStatus(current: SeriesStatus, detectedEnded: boolean): SeriesStatus {
  // The user's decisions are never undone by a re-run.
  if (current === "dismissed" || current === "cancelled") return current;
  return detectedEnded ? "ended" : "active";
}

const cad = (amount: number, currency: string) => format(money(amount, currency));

/**
 * Works out what to store after a detection run: which series are new, which stored
 * series to update, and which alerts to raise. Pure; the database layer applies it.
 *
 * User decisions (confirm, dismiss, rename, change of kind, cancel) live on the stored
 * row and are never overwritten here.
 */
export function reconcile(input: ReconcileInput): ReconcileResult {
  const { pairs, unmatchedDetected, unmatchedExisting } = matchSeries(
    input.detected,
    input.existing,
  );
  const firstRun = input.existing.length === 0;
  const creates: SeriesCreate[] = [];
  const updates: SeriesUpdate[] = [];
  const alerts: AlertDraft[] = [];

  /** Series that will be active subscriptions after this run, for the duplicate check. */
  const activeSubscriptions: { ref: string; merchant: string; label: string }[] = [];

  const priceAlert = (ref: string, d: DetectedSeries, change: DetectedPriceChange) => {
    if (d.direction === "income" || change.newAmount <= change.oldAmount) return;
    alerts.push({
      type: "price_increase",
      seriesRef: ref,
      dedupeKey: `price_increase|${groupKey(d)}|${change.date}`,
      message: `${displayMerchant(d.merchant)} went up from ${cad(change.oldAmount, d.currency)} to ${cad(change.newAmount, d.currency)}.`,
    });
  };

  for (const [d, e] of pairs) {
    const status = nextStatus(e.status, d.ended);
    updates.push({
      id: e.id,
      patch: { ...derived(d), status },
      transactionIds: d.transactionIds,
      priceChanges: d.priceChanges,
    });

    if (e.status === "cancelled" && d.lastDate > e.lastDate) {
      alerts.push({
        type: "charged_after_cancel",
        seriesRef: e.id,
        dedupeKey: `charged_after_cancel|${e.id}|${d.lastDate}`,
        message: `${e.displayName ?? displayMerchant(e.merchant)} charged ${cad(d.amount, d.currency)} on ${d.lastDate}, after you marked it cancelled.`,
      });
    }
    if (status === "active") {
      for (const change of d.priceChanges) {
        if (change.date > e.lastDate) priceAlert(e.id, d, change);
      }
      if (e.kind === "subscription") {
        activeSubscriptions.push({
          ref: e.id,
          merchant: e.merchant,
          label: `${e.accountId}:${d.amount}`,
        });
      }
    }
  }

  unmatchedDetected.forEach((d, index) => {
    if (d.ended) return; // Already over before Warren ever saw it; nothing to track.
    const tempKey = `new-${index}`;
    creates.push({
      tempKey,
      series: {
        accountId: d.accountId,
        merchant: d.merchant,
        displayName: null,
        kind: d.kind,
        direction: d.direction,
        status: "active",
        confirmed: false,
        ...derived(d),
      },
      transactionIds: d.transactionIds,
      priceChanges: d.priceChanges,
    });
    // On the first run everything is new; announcing it all would bury real news.
    if (!firstRun) {
      alerts.push({
        type: "new_series",
        seriesRef: tempKey,
        dedupeKey: `new_series|${groupKey(d)}|${d.interval}`,
        message:
          d.direction === "income"
            ? `New regular deposit found: ${displayMerchant(d.merchant)}, ${cad(d.amount, d.currency)}.`
            : `New recurring charge found: ${displayMerchant(d.merchant)}, ${cad(d.amount, d.currency)}.`,
      });
      const latest = d.priceChanges.at(-1);
      if (latest && latest.date === d.lastDate) priceAlert(tempKey, d, latest);
    }
    if (d.kind === "subscription") {
      activeSubscriptions.push({
        ref: tempKey,
        merchant: d.merchant,
        label: `${d.accountId}:${d.amount}`,
      });
    }
  });

  for (const e of unmatchedExisting) {
    // No longer detected (for example its transactions were removed). It ends on the
    // usual rule; until then it is left exactly as it is.
    if (e.status === "active" && hasEnded(e.lastDate, e.interval, input.today)) {
      updates.push({
        id: e.id,
        patch: { status: "ended" },
        transactionIds: null,
        priceChanges: [],
      });
    } else if (e.status === "active" && e.kind === "subscription") {
      activeSubscriptions.push({
        ref: e.id,
        merchant: e.merchant,
        label: `${e.accountId}:${e.amount}`,
      });
    }
  }

  const byMerchant = new Map<string, typeof activeSubscriptions>();
  for (const s of activeSubscriptions) {
    const list = byMerchant.get(s.merchant);
    if (list) list.push(s);
    else byMerchant.set(s.merchant, [s]);
  }
  for (const [merchant, list] of byMerchant) {
    if (list.length < 2) continue;
    const labels = list.map((s) => s.label).sort();
    alerts.push({
      type: "possible_duplicate",
      seriesRef: (list[0] as (typeof list)[number]).ref,
      dedupeKey: `possible_duplicate|${merchant}|${labels.join(",")}`,
      message: `You have ${list.length} active subscriptions with ${displayMerchant(merchant)}. Check they are not duplicates.`,
    });
  }

  return { creates, updates, alerts };
}

/** What one series costs (or pays) per year, in its own currency's minor units. */
export function yearlyAmount(series: Pick<RecurringSeries, "amount" | "interval">): number {
  return series.amount * INTERVALS_PER_YEAR[series.interval];
}

/** Yearly amount spread evenly over twelve months, rounded to the cent. */
export function monthlyAmount(series: Pick<RecurringSeries, "amount" | "interval">): number {
  return Math.round(yearlyAmount(series) / 12);
}
