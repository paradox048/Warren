/**
 * Money is always an integer count of minor units (cents) plus a currency code.
 * Floating-point amounts are never stored or summed.
 */
export interface Money {
  readonly amount: number;
  readonly currency: string;
}

export function money(amount: number, currency: string): Money {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Money amount must be a safe integer of minor units, got ${amount}`);
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new RangeError(`Currency must be a three-letter code, got ${currency}`);
  }
  return { amount, currency };
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new TypeError(`Cannot combine ${a.currency} with ${b.currency} without converting`);
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amount + b.amount, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amount - b.amount, a.currency);
}

export function negate(a: Money): Money {
  return money(a.amount === 0 ? 0 : -a.amount, a.currency);
}

/** Sums amounts that all share `currency`. An empty list sums to zero. */
export function sum(items: readonly Money[], currency: string): Money {
  let total = money(0, currency);
  for (const item of items) total = add(total, item);
  return total;
}

const RATE_SCALE = 1_000_000n;

/** Divides, rounding half to even ("banker's rounding"), so repeated conversions do not drift. */
function divideHalfEven(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  let quotient = n / denominator;
  const twiceRemainder = (n % denominator) * 2n;
  if (twiceRemainder > denominator || (twiceRemainder === denominator && quotient % 2n === 1n)) {
    quotient += 1n;
  }
  return negative ? -quotient : quotient;
}

/**
 * Converts to another currency at `rate` (units of `to` per one unit of the source).
 * The rate is honoured to six decimal places.
 */
export function convert(source: Money, rate: number, to: string): Money {
  if (!(rate > 0) || !Number.isFinite(rate)) {
    throw new RangeError(`Exchange rate must be a positive number, got ${rate}`);
  }
  if (source.currency === to) return source;
  const scaledRate = BigInt(Math.round(rate * Number(RATE_SCALE)));
  return money(Number(divideHalfEven(BigInt(source.amount) * scaledRate, RATE_SCALE)), to);
}

/**
 * Parses a decimal string such as "1,234.56", "-12.5" or "(12.50)" into minor units
 * without going through floating point. Returns null if the text is not a number.
 */
export function parseDecimalToMinor(text: string): number | null {
  let s = text.trim().replace(/[$\s,]/g, "");
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!match || (match[1] === "" && (match[2] ?? "") === "")) return null;
  const whole = match[1] === "" ? "0" : (match[1] as string);
  const fraction = match[2] ?? "";
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) return null;
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

export function format(value: Money, locale = "en-CA"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: value.currency }).format(
    value.amount / 100,
  );
}
