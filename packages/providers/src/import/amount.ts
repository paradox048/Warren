/**
 * Reads a money amount written in a statement ("1,234.56", "-12.5", "$40", "(3.00)")
 * as whole cents, without going through floating point. Returns null when the text is
 * not an amount.
 *
 * A comma is read as a thousands separator only where the digits are grouped in threes
 * ("1,234" or "1,234,567.89"). A single comma followed by one or two final digits and no
 * period is a decimal comma, as OFX allows and French-language exports write ("12,50").
 * Anything else with a comma in it is refused rather than guessed at, because a wrong
 * guess is a plausible figure a hundred times too large.
 */
export function parseCents(text: string): number | null {
  let s = text.trim();
  if (s === "") return null;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$\s]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  if (s.includes(",")) {
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d{0,2})?$/.test(s)) s = s.replace(/,/g, "");
    else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
    else return null;
  }
  const match = /^(\d*)(?:\.(\d{0,2}))?$/.exec(s);
  if (!match || (match[1] === "" && (match[2] ?? "") === "")) return null;
  const cents = Number(match[1] || "0") * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}
