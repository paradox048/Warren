import { knownMerchant, matchKnownMerchant } from "./known";

/** Words banks and payment processors put in front of the real merchant name. */
const PREFIXES: readonly RegExp[] = [
  /^INTERNET BANKING\s+/,
  /^POINT OF SALE\s*-?\s*/,
  /^(VISA DEBIT|INTERAC|DEBIT CARD)\s+/,
  /^(RETAIL\s+)?PURCHASE\s+/,
  /^PRE-?AUTHORIZED\s+(DEBIT|PAYMENT)\s+/,
  /^ELECTRONIC FUNDS TRANSFER\s+/,
  /^INTERNET BILL PAY(MENT)?\s+/,
  /^BILL PAY(MENT)?\s+/,
  /^RECURRING\s+(PAYMENT|PURCHASE)\s+/,
  /^MISC(ELLANEOUS)?\s+PAYMENT\s+/,
  /^(PAYROLL|DIRECT)\s+DEPOSIT\s+/,
  /^(PAYPAL|PP|SQ|TST|SP|GOOGLE|MICROSOFT|FS|DD|CKO)\s*\*\s*/,
];

const PROVINCES = new Set([
  "ON",
  "BC",
  "AB",
  "QC",
  "MB",
  "SK",
  "NS",
  "NB",
  "NL",
  "PE",
  "YT",
  "NT",
  "NU",
]);

/** Common cities that trail a merchant name on card statements. Longest first. */
const CITIES: readonly string[] = [
  "NORTH VANCOUVER",
  "WEST VANCOUVER",
  "RICHMOND HILL",
  "NIAGARA FALLS",
  "ST CATHARINES",
  "NEW WESTMINSTER",
  "QUEBEC CITY",
  "NORTH YORK",
  "ST JOHNS",
  "THUNDER BAY",
  "SCARBOROUGH",
  "MISSISSAUGA",
  "CHARLOTTETOWN",
  "PETERBOROUGH",
  "FREDERICTON",
  "SHERBROOKE",
  "ABBOTSFORD",
  "BURLINGTON",
  "SASKATOON",
  "ETOBICOKE",
  "KITCHENER",
  "VANCOUVER",
  "COQUITLAM",
  "EDMONTON",
  "WINNIPEG",
  "MONTREAL",
  "BRAMPTON",
  "HAMILTON",
  "WATERLOO",
  "OAKVILLE",
  "VICTORIA",
  "GATINEAU",
  "KINGSTON",
  "RICHMOND",
  "MONCTON",
  "TORONTO",
  "CALGARY",
  "MARKHAM",
  "VAUGHAN",
  "HALIFAX",
  "BURNABY",
  "KELOWNA",
  "WINDSOR",
  "LANGLEY",
  "NANAIMO",
  "SUDBURY",
  "OSHAWA",
  "OTTAWA",
  "LONDON",
  "SURREY",
  "REGINA",
  "GUELPH",
  "BARRIE",
  "QUEBEC",
  "LAVAL",
  "AJAX",
].sort((a, b) => b.length - a.length);

function stripPrefixes(text: string): string {
  let current = text;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const prefix of PREFIXES) {
      const next = current.replace(prefix, "");
      if (next !== current && next.trim() !== "") {
        current = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return current;
}

/** A token that is a reference rather than part of a name: long numbers, #123, mixed codes. */
function isReferenceToken(token: string): boolean {
  if (/^#[A-Z0-9]*$/.test(token)) return true;
  if (/^\d{4,}$/.test(token)) return true;
  const digits = token.replace(/\D/g, "").length;
  return token.length >= 6 && digits >= 4;
}

function stripTrailingLocation(tokens: string[]): string[] {
  let out = tokens;
  if (out.length > 1 && (out.at(-1) === "CANADA" || out.at(-1) === "CAN" || out.at(-1) === "CA")) {
    out = out.slice(0, -1);
  }
  const last = out.at(-1);
  if (out.length > 1 && last !== undefined && PROVINCES.has(last)) {
    out = out.slice(0, -1);
  }
  const joined = out.join(" ");
  for (const city of CITIES) {
    if (joined.endsWith(` ${city}`)) {
      return joined.slice(0, -city.length).trim().split(" ");
    }
  }
  return out;
}

function clean(text: string): string {
  let s = text.toUpperCase().trim();
  s = stripPrefixes(s);
  s = s.replace(/\bHTTPS?:\/\//g, " ").replace(/\bWWW\./g, " ");
  s = s.replace(/\.(COM|CA|NET|ORG|IO|CO|TV)\b/g, " ");
  s = s.replace(/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/g, " "); // phone numbers
  s = s.replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, " "); // dates
  s = s.replace(/'/g, "");
  s = s.replace(/[^A-Z0-9&+#-]+/g, " ");
  s = s.replace(/(^|\s)-+|-+(\s|$)/g, " "); // hyphens that are not inside a word
  const tokens = s
    .split(/\s+/)
    .filter((t) => t !== "" && !isReferenceToken(t))
    // "AMAZON.CA*1Z2Y3 AMAZON.CA" would otherwise read "AMAZON AMAZON".
    .filter((t, i, all) => i === 0 || t !== all[i - 1]);
  return tokens.join(" ");
}

/**
 * Turns the text a bank prints for a transaction into a stable merchant name, so that
 * every charge from one merchant groups together whatever store number, city or
 * reference code is attached.
 *
 * When the provider supplies its own merchant name, that is preferred over the raw text.
 */
export function normaliseMerchant(
  rawDescription: string,
  providerMerchant?: string | null,
): string {
  const source = providerMerchant?.trim() ? providerMerchant : rawDescription;
  const cleaned = clean(source);

  let tokens = stripTrailingLocation(cleaned.split(" ").filter((t) => t !== ""));
  // Store numbers: trailing bare numbers.
  while (tokens.length > 1 && /^\d+$/.test(tokens.at(-1) ?? "")) tokens = tokens.slice(0, -1);
  tokens = stripTrailingLocation(tokens);
  const bare = tokens.join(" ").trim();

  // Known names are matched against the text before store numbers are removed, so that
  // "MICROSOFT 365" keeps its number.
  const known = matchKnownMerchant(cleaned, bare);
  if (known) return known.key;
  return bare === "" ? "UNKNOWN" : bare;
}

/** A readable name for a merchant key: the known name, or the key in title case. */
export function displayMerchant(key: string): string {
  const known = knownMerchant(key);
  if (known) return known.name;
  return key
    .toLowerCase()
    .replace(
      /(^|[\s-])([a-z])/g,
      (_all, lead: string, letter: string) => lead + letter.toUpperCase(),
    );
}
