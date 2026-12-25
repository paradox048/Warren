import { addInterval, daysBetween, INTERVAL_DAYS, type Interval, type IsoDate } from "../dates";
import { knownMerchant } from "../merchants/known";
import type {
  Account,
  AmountKind,
  Confidence,
  SeriesDirection,
  SeriesKind,
  Transaction,
} from "../model";
import { fitInterval, hasEnded, MIN_CHARGES, TOLERANCE_DAYS, type IntervalFit } from "./interval";

/** Amounts within this share of the median count as the same price (spec 13.7). */
export const SAME_AMOUNT_TOLERANCE = 0.15;
/** A cluster this tight is one exact price, such as a plan at $16.49. */
const TIGHT_AMOUNT_TOLERANCE = 0.03;
/** A change smaller than this is never reported as a price change. */
export const PRICE_CHANGE_THRESHOLD = 0.03;
/** Pay seen fewer times than this is not yet trusted to set the payday. */
const INCOME_HIGH_CONFIDENCE_COUNT = 3;

/**
 * Fewest deposits that establish income. Two-monthly needs three, as for charges: two
 * deposits two months apart are also monthly pay that missed one.
 */
const INCOME_MIN_CHARGES: Readonly<Record<Interval, number>> = {
  weekly: 2,
  biweekly: 2,
  monthly: 2,
  bimonthly: 3,
  quarterly: 2,
  yearly: 2,
};

export interface DetectedPriceChange {
  readonly date: IsoDate;
  readonly oldAmount: number;
  readonly newAmount: number;
}

/** A recurring series found in the data, before it is matched to anything stored. */
export interface DetectedSeries {
  readonly accountId: string;
  readonly merchant: string;
  readonly direction: SeriesDirection;
  readonly kind: SeriesKind;
  readonly interval: Interval;
  /** Size of the most recent occurrence, always positive. */
  readonly amount: number;
  readonly currency: string;
  readonly amountKind: AmountKind;
  readonly confidence: Confidence;
  readonly lastDate: IsoDate;
  readonly nextDate: IsoDate;
  readonly occurrences: number;
  /** Two expected charges in a row are missing from the days Warren holds. */
  readonly ended: boolean;
  readonly transactionIds: readonly string[];
  readonly priceChanges: readonly DetectedPriceChange[];
}

export interface DetectInput {
  readonly transactions: readonly Transaction[];
  readonly accounts: readonly Account[];
  readonly today: IsoDate;
}

interface Group {
  readonly accountId: string;
  readonly merchant: string;
  readonly currency: string;
  readonly direction: SeriesDirection;
  /** Set for transfers, where the kind follows the destination account. */
  readonly transferKind: SeriesKind | null;
  readonly transactions: Transaction[];
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

function withinShareOfMedian(amounts: readonly number[], share: number): boolean {
  const mid = median(amounts);
  if (mid === 0) return amounts.every((a) => a === 0);
  return amounts.every((a) => Math.abs(a - mid) / mid <= share);
}

const byDate = (a: Transaction, b: Transaction) =>
  a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

const BILL_WORDS =
  /\b(INSURANCE|ASSURANCE|INS|HYDRO|UTILIT\w*|ENERGY|GAS|MORTGAGE|RENT|LOAN|LEASE|TAX|WATER|ELECTRIC\w*|TUITION|DAYCARE|CONDO|STRATA)\b/;
const BILL_PAYMENT_STYLE = /\b(PRE-?AUTHORIZED|BILL PAY(MENT)?|E-TRANSFER)\b/;
const BILL_CATEGORIES = /RENT|UTILIT|LOAN|INSURANCE|MORTGAGE|TAX/;

/**
 * Money coming back, not money earned. A refund that happens to repeat must never be
 * taken for pay: the regular pay sets the day Home counts to.
 */
const MONEY_BACK =
  /\b(REFUNDS?|REFUNDED|REVERSALS?|REVERSED|RETURNS?|REBATES?|CASH ?BACK|REIMBURSE\w*|CHARGEBACK|ADJUSTMENT)\b/;

/**
 * Spending done in person, by habit: meals, coffee, groceries, trips. The same order on
 * the same day each month looks exactly like a subscription, but nothing obliges the
 * next one. Such a series is proposed for the user to confirm, never counted unasked.
 */
const HABIT_CATEGORIES = /FOOD|DRINK|RESTAURANT|DINING|GROCER|COFFEE|TRAVEL/;

function isHabit(group: Group, sample: Transaction): boolean {
  if (group.direction !== "outflow" || knownMerchant(group.merchant)) return false;
  return sample.category !== null && HABIT_CATEGORIES.test(sample.category.toUpperCase());
}

/** A fixed commitment (bill) or something the user could cancel (subscription)? */
function classifyOutflow(merchant: string, sample: Transaction): SeriesKind {
  const known = knownMerchant(merchant);
  if (known) return known.kind;
  if (sample.category && BILL_CATEGORIES.test(sample.category.toUpperCase())) return "bill";
  if (BILL_WORDS.test(merchant)) return "bill";
  if (BILL_PAYMENT_STYLE.test(sample.description.toUpperCase())) return "bill";
  return "subscription";
}

/**
 * Sorts transactions into the three streams the detector looks at (spec 13.7):
 * ordinary outflows, income, and regular transfers out of the spending accounts.
 */
function buildGroups(input: DetectInput): Group[] {
  const accountById = new Map(input.accounts.map((a) => [a.id, a]));
  const pairPartner = new Map<string, Transaction>();
  const byPair = new Map<string, Transaction[]>();
  for (const t of input.transactions) {
    if (t.transferPairId === null) continue;
    const list = byPair.get(t.transferPairId);
    if (list) list.push(t);
    else byPair.set(t.transferPairId, [t]);
  }
  for (const pair of byPair.values()) {
    if (pair.length !== 2) continue;
    const [a, b] = pair as [Transaction, Transaction];
    pairPartner.set(a.id, b);
    pairPartner.set(b.id, a);
  }

  const groups = new Map<string, Group>();
  const put = (
    t: Transaction,
    direction: SeriesDirection,
    merchant: string,
    transferKind: SeriesKind | null,
  ) => {
    const key = [direction, t.accountId, merchant, t.currency].join("|");
    const group = groups.get(key);
    if (group) group.transactions.push(t);
    else {
      groups.set(key, {
        accountId: t.accountId,
        merchant,
        currency: t.currency,
        direction,
        transferKind,
        transactions: [t],
      });
    }
  };

  for (const t of input.transactions) {
    const account = accountById.get(t.accountId);
    if (!account || t.amount === 0) continue;

    if (t.transferPairId !== null) {
      // Only money leaving the spending accounts for somewhere else is a commitment.
      const partner = pairPartner.get(t.id);
      const destination = partner ? accountById.get(partner.accountId) : undefined;
      if (t.amount < 0 && account.isSpending && destination && !destination.isSpending) {
        const kind: SeriesKind =
          destination.type === "loan" || destination.type === "credit" ? "bill" : "saving";
        put(t, "saving", `TRANSFER TO ${destination.name.toUpperCase()}`, kind);
      }
      continue;
    }

    if (t.amount < 0) {
      put(t, "outflow", t.merchant, null);
    } else if (
      account.isSpending &&
      account.type !== "credit" &&
      !MONEY_BACK.test(`${t.merchant} ${t.description}`.toUpperCase())
    ) {
      put(t, "income", t.merchant, null);
    }
  }
  return [...groups.values()];
}

function clusterByAmount(transactions: readonly Transaction[]): Transaction[][] {
  const sorted = [...transactions].sort((a, b) => Math.abs(a.amount) - Math.abs(b.amount));
  const clusters: Transaction[][] = [];
  for (const t of sorted) {
    const current = clusters.at(-1);
    const previous = current?.at(-1);
    if (
      current &&
      previous &&
      Math.abs(t.amount) <= Math.abs(previous.amount) * (1 + SAME_AMOUNT_TOLERANCE)
    ) {
      current.push(t);
    } else {
      clusters.push([t]);
    }
  }
  return clusters.map((c) => c.sort(byDate));
}

/**
 * Fixed or variable? A subscription holds one price, then steps to another and holds
 * that. A utility bill is different every time. So count how often the amount leaves
 * the level it was at (by more than 15%): if that happens on more than a third of the
 * charges, the series is variable. A single price rise, however large, stays fixed.
 */
function classifyAmounts(amounts: readonly number[]): AmountKind {
  let level: number[] = [];
  let levelChanges = 0;
  for (const amount of amounts) {
    if (level.length === 0) {
      level = [amount];
      continue;
    }
    const mid = median(level);
    const same = mid === 0 ? amount === 0 : Math.abs(amount - mid) / mid <= SAME_AMOUNT_TOLERANCE;
    if (same) level.push(amount);
    else {
      levelChanges += 1;
      level = [amount];
    }
  }
  return levelChanges * 3 > amounts.length ? "variable" : "fixed";
}

/**
 * True when a series normally charges the same amount from one occurrence to the next,
 * as a subscription does. A bill that wanders by a few percent every time has no
 * "price" to change, so price changes are only looked for in steady series.
 */
function isSteady(amounts: readonly number[]): boolean {
  if (amounts.length <= 2) return true;
  let unchanged = 0;
  for (let i = 1; i < amounts.length; i++) {
    const previous = amounts[i - 1] as number;
    const current = amounts[i] as number;
    if (previous !== 0 && Math.abs(current - previous) / previous <= TIGHT_AMOUNT_TOLERANCE) {
      unchanged += 1;
    }
  }
  return unchanged * 2 >= amounts.length - 1;
}

/**
 * Where the price of a charge changed, given its charges oldest first. Sizes are
 * compared, not signs. Only a steady charge has a price: a change counts when it is more
 * than PRICE_CHANGE_THRESHOLD away from the middle of the three charges before it and
 * more than twice their spread, so exchange-rate drift is not a change.
 *
 * Exported so that every client shows the same price changes the alerts are raised for.
 */
export function findPriceChanges(
  run: readonly Pick<Transaction, "date" | "amount">[],
): DetectedPriceChange[] {
  const changes: DetectedPriceChange[] = [];
  if (!isSteady(run.map((t) => Math.abs(t.amount)))) return changes;
  for (let i = 1; i < run.length; i++) {
    const previous = run.slice(Math.max(0, i - 3), i).map((t) => Math.abs(t.amount));
    const baseline = median(previous);
    if (baseline === 0) continue;
    const spread = (Math.max(...previous) - Math.min(...previous)) / baseline;
    const charge = run[i] as Pick<Transaction, "date" | "amount">;
    const current = Math.abs(charge.amount);
    const change = Math.abs(current - baseline) / baseline;
    if (change > PRICE_CHANGE_THRESHOLD && change > 2 * spread) {
      changes.push({
        date: charge.date,
        oldAmount: Math.round(baseline),
        newAmount: current,
      });
    }
  }
  return changes;
}

function toSeries(
  group: Group,
  run: readonly Transaction[],
  fit: Pick<IntervalFit, "interval" | "skipped">,
  heldThrough: IsoDate,
  proposedFromKnownList: boolean,
): DetectedSeries {
  const last = run.at(-1) as Transaction;
  const amountKind = classifyAmounts(run.slice(-12).map((t) => Math.abs(t.amount)));
  const enoughHistory =
    group.direction === "income"
      ? run.length >= INCOME_HIGH_CONFIDENCE_COUNT
      : run.length >= MIN_CHARGES[fit.interval];
  const confidence: Confidence =
    !proposedFromKnownList &&
    amountKind === "fixed" &&
    fit.skipped === 0 &&
    enoughHistory &&
    !isHabit(group, last)
      ? "high"
      : "low";
  const kind: SeriesKind =
    group.direction === "income"
      ? "income"
      : (group.transferKind ?? classifyOutflow(group.merchant, last));

  return {
    accountId: group.accountId,
    merchant: group.merchant,
    direction: group.direction,
    kind,
    interval: fit.interval,
    amount: Math.abs(last.amount),
    currency: group.currency,
    amountKind,
    confidence,
    lastDate: last.date,
    nextDate: addInterval(last.date, fit.interval),
    occurrences: run.length,
    ended: hasEnded(last.date, fit.interval, heldThrough),
    transactionIds: run.map((t) => t.id),
    priceChanges: amountKind === "fixed" ? findPriceChanges(run) : [],
  };
}

interface Run {
  readonly transactions: Transaction[];
  readonly interval: Interval;
  readonly skipped: number;
}

/** How far back, in intervals, the regularity check looks. */
const REGULARITY_WINDOW_INTERVALS = 6;
/** Share of a merchant's recent transactions a schedule must explain to be believed. */
const REGULARITY_SHARE = 0.8;

/**
 * Finds the schedule in a set of transactions, if there is one that can be believed.
 *
 * A few visits to a coffee shop will sometimes fall a week apart by chance. A real
 * schedule explains nearly everything the merchant charged recently; a chance one
 * explains three visits out of ten. So the fitted run must account for at least 80% of
 * these transactions over the last six intervals.
 */
function findRun(transactions: readonly Transaction[], direction: SeriesDirection): Run | null {
  const sorted = [...transactions].sort(byDate);
  const fit = fitInterval(
    sorted.map((t) => t.date),
    direction === "income" ? INCOME_MIN_CHARGES : MIN_CHARGES,
  );
  if (!fit) return null;
  const run = sorted.slice(sorted.length - fit.count);
  const last = run.at(-1) as Transaction;
  const windowDays = REGULARITY_WINDOW_INTERVALS * INTERVAL_DAYS[fit.interval];
  const recent = sorted.filter((t) => daysBetween(t.date, last.date) <= windowDays);
  const explained = recent.filter((t) => run.includes(t)).length;
  if (explained < REGULARITY_SHARE * recent.length) return null;
  return { transactions: run, interval: fit.interval, skipped: fit.skipped };
}

/**
 * Joins runs that are one series seen at two prices: same interval, and the later one
 * starts where the earlier one would have continued. Without this, a price rise of more
 * than 15% would look like one subscription ending and another beginning.
 */
function mergeConsecutive(runs: readonly Run[]): Run[] {
  const ordered = [...runs].sort((a, b) =>
    (a.transactions[0] as Transaction).date.localeCompare((b.transactions[0] as Transaction).date),
  );
  const merged: Run[] = [];
  for (const run of ordered) {
    const previous = merged.at(-1);
    if (previous && previous.interval === run.interval) {
      const lastOfPrevious = (previous.transactions.at(-1) as Transaction).date;
      const firstOfThis = (run.transactions[0] as Transaction).date;
      const tolerance = TOLERANCE_DAYS[run.interval];
      const offOne = Math.abs(
        daysBetween(addInterval(lastOfPrevious, run.interval, 1), firstOfThis),
      );
      const offTwo = Math.abs(
        daysBetween(addInterval(lastOfPrevious, run.interval, 2), firstOfThis),
      );
      const continues = offOne <= tolerance;
      const continuesAfterSkip = offTwo <= tolerance && previous.skipped + run.skipped === 0;
      if (lastOfPrevious < firstOfThis && (continues || continuesAfterSkip)) {
        merged[merged.length - 1] = {
          transactions: [...previous.transactions, ...run.transactions],
          interval: run.interval,
          skipped: previous.skipped + run.skipped + (continues ? 0 : 1),
        };
        continue;
      }
    }
    merged.push(run);
  }
  return merged;
}

/** A new price is believed to be the same subscription only within these bounds. */
const PRICE_STEP_MIN = 0.5;
const PRICE_STEP_MAX = 1.6;

/**
 * Lets a run continue into a charge at a new price. When a subscription's price jumps,
 * the first charge at the new price belongs to no price cluster yet; but it arrives
 * exactly when the next charge was due. Such a charge is taken into the run, provided
 * the new amount is between half and 1.6 times the old one, so that an unrelated
 * purchase at the same merchant is not mistaken for a price change.
 */
function extendIntoNewPrice(run: Run, rest: Transaction[]): Run {
  const transactions = [...run.transactions];
  for (;;) {
    const last = transactions.at(-1) as Transaction;
    const expected = addInterval(last.date, run.interval);
    const tolerance = TOLERANCE_DAYS[run.interval];
    const lastAmount = Math.abs(last.amount);
    let best: Transaction | null = null;
    for (const t of rest) {
      if (t.date <= last.date) continue;
      const off = Math.abs(daysBetween(expected, t.date));
      const ratio = lastAmount === 0 ? 0 : Math.abs(t.amount) / lastAmount;
      if (off > tolerance || ratio < PRICE_STEP_MIN || ratio > PRICE_STEP_MAX) continue;
      if (best === null || off < Math.abs(daysBetween(expected, best.date))) best = t;
    }
    if (best === null) break;
    transactions.push(best);
    rest.splice(rest.indexOf(best), 1);
  }
  return { ...run, transactions };
}

function detectGroup(group: Group, heldThrough: IsoDate): DetectedSeries[] {
  // 1. Exact prices first. A subscription charges the same amount each time, so the
  //    charges at one price are looked at on their own. This finds a subscription even
  //    when the same merchant also has one-off purchases, and tells two plans apart.
  let exactRuns: Run[] = [];
  const rest: Transaction[] = [];
  for (const cluster of clusterByAmount(group.transactions)) {
    const amounts = cluster.map((t) => Math.abs(t.amount));
    const run = withinShareOfMedian(amounts, TIGHT_AMOUNT_TOLERANCE)
      ? findRun(cluster, group.direction)
      : null;
    if (run) exactRuns.push(run);
    else rest.push(...cluster);
  }

  rest.sort(byDate);
  exactRuns = exactRuns.map((run) => extendIntoNewPrice(run, rest));

  // 2. Whatever is left may still be on a schedule with changing amounts: a utility
  //    bill, or a price that crept up by a few percent.
  const looseRun = rest.length > 0 ? findRun(rest, group.direction) : null;
  const runs = mergeConsecutive(looseRun ? [...exactRuns, looseRun] : exactRuns);
  if (runs.length > 0) {
    return runs.map((run) => toSeries(group, run.transactions, run, heldThrough, false));
  }

  // 3. No schedule can be proven yet. A merchant known to bill on a schedule is still
  //    worth proposing from its latest charge, for the user to confirm.
  const known = knownMerchant(group.merchant);
  if (known && group.direction === "outflow") {
    const last = [...group.transactions].sort(byDate).at(-1) as Transaction;
    const nextDue = addInterval(last.date, known.interval);
    const stillPlausible = daysBetween(nextDue, heldThrough) <= TOLERANCE_DAYS[known.interval];
    if (stillPlausible) {
      return [toSeries(group, [last], { interval: known.interval, skipped: 0 }, heldThrough, true)];
    }
  }
  return [];
}

/**
 * Finds every recurring series in a user's transactions: subscriptions and bills, pay
 * deposits, and regular transfers to savings or investments.
 *
 * A charge is judged missing only on days Warren holds the account's transactions for:
 * up to the account's `historyThrough`, never after today, and up to today when it is
 * not known. For someone who imports statements, the days since the last one show
 * nothing either way, so they never end a series or rule out a proposed one.
 *
 * Pure: the same transactions and the same `today` always give the same answer.
 */
export function detectRecurring(input: DetectInput): DetectedSeries[] {
  const heldThrough = new Map(
    input.accounts.map((a) => {
      const through = a.historyThrough ?? null;
      return [a.id, through !== null && through < input.today ? through : input.today];
    }),
  );
  return buildGroups(input)
    .flatMap((group) => detectGroup(group, heldThrough.get(group.accountId) ?? input.today))
    .sort(
      (a, b) =>
        a.accountId.localeCompare(b.accountId) ||
        a.merchant.localeCompare(b.merchant) ||
        a.direction.localeCompare(b.direction) ||
        a.amount - b.amount,
    );
}
