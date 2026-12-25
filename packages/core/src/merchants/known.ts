import type { Interval } from "../dates";

export type KnownKind = "subscription" | "bill" | "saving";

export interface KnownMerchant {
  /** Canonical name used to group transactions. Upper case. */
  readonly key: string;
  /** Name shown to the user. */
  readonly name: string;
  readonly kind: KnownKind;
  /** Interval assumed when only one charge has been seen. */
  readonly interval: Interval;
  /** Other spellings seen on statements, already cleaned and upper case. */
  readonly aliases: readonly string[];
  /**
   * True when the name is also an ordinary word or part of other business names
   * ("Bell" in "Taco Bell", "Apple" in "Apple Store"). Such a name only matches when it
   * is the whole of the cleaned text; its aliases still match as a prefix.
   */
  readonly ambiguous: boolean;
}

function m(
  name: string,
  kind: KnownKind,
  interval: Interval = "monthly",
  aliases: readonly string[] = [],
): KnownMerchant {
  const key = name.toUpperCase();
  return { key, name, kind, interval, aliases, ambiguous: AMBIGUOUS.has(key) };
}

const AMBIGUOUS = new Set([
  "APPLE",
  "BELL",
  "ROGERS",
  "SHAW",
  "CALM",
  "ZOOM",
  "CRAVE",
  "CAA",
  "TSN",
]);

/**
 * A starter list of merchants that commonly bill Canadians on a schedule. It lets a
 * single charge be proposed as recurring, and tells a subscription from a bill from a
 * regular saving. It is a hint, never the only evidence: single-charge matches always go
 * to the review queue.
 */
export const KNOWN_MERCHANTS: readonly KnownMerchant[] = [
  // Streaming and media
  m("Netflix", "subscription"),
  m("Spotify", "subscription"),
  m("Disney Plus", "subscription", "monthly", ["DISNEYPLUS", "DISNEY+"]),
  m("Crave", "subscription"),
  m("Amazon Prime", "subscription", "monthly", ["AMZN PRIME", "PRIME VIDEO", "PRIME MEMBER"]),
  m("YouTube Premium", "subscription", "monthly", ["YOUTUBEPREMIUM", "YOUTUBE MUSIC"]),
  m("Apple", "subscription", "monthly", ["APPLE BILL", "ITUNES", "APPLE SERVICES", "APPLE ONE"]),
  m("Paramount Plus", "subscription", "monthly", ["PARAMOUNT+", "PARAMOUNTPLUS"]),
  m("DAZN", "subscription"),
  m("Sportsnet", "subscription"),
  m("TSN", "subscription"),
  m("Audible", "subscription"),
  m("Kindle Unlimited", "subscription", "monthly", ["KINDLE UNLTD"]),
  m("Twitch", "subscription"),
  m("Patreon", "subscription"),
  m("New York Times", "subscription", "monthly", ["NYTIMES", "NY TIMES"]),
  m("Globe and Mail", "subscription", "monthly", ["GLOBE & MAIL", "GLOBEANDMAIL"]),
  m("Toronto Star", "subscription"),
  // Software and cloud
  m("Google One", "subscription", "monthly", ["GOOGLE STORAGE"]),
  m("Microsoft 365", "subscription", "monthly", ["MSFT", "MICROSOFT OFFICE", "MICROSOFT365"]),
  m("Adobe", "subscription"),
  m("Dropbox", "subscription"),
  m("iCloud", "subscription"),
  m("OpenAI", "subscription", "monthly", ["CHATGPT"]),
  m("Anthropic", "subscription", "monthly", ["CLAUDE AI"]),
  m("GitHub", "subscription"),
  m("Notion", "subscription"),
  m("Canva", "subscription"),
  m("LinkedIn", "subscription"),
  m("Zoom", "subscription", "monthly", ["ZOOM US", "ZOOM VIDEO"]),
  m("1Password", "subscription"),
  m("NordVPN", "subscription"),
  m("ExpressVPN", "subscription"),
  m("GoDaddy", "subscription", "yearly"),
  m("Namecheap", "subscription", "yearly"),
  m("Squarespace", "subscription"),
  // Gaming
  m("Xbox", "subscription", "monthly", ["MICROSOFT XBOX", "XBOX GAME PASS"]),
  m("PlayStation", "subscription", "monthly", ["PLAYSTATION NETWORK", "SONY PLAYSTATION"]),
  m("Nintendo", "subscription", "yearly"),
  // Health and fitness
  m("GoodLife Fitness", "subscription", "biweekly", ["GOODLIFE"]),
  m("Planet Fitness", "subscription"),
  m("Fit4Less", "subscription", "biweekly"),
  m("Anytime Fitness", "subscription", "biweekly"),
  m("Peloton", "subscription"),
  m("Strava", "subscription", "yearly"),
  m("Headspace", "subscription", "yearly"),
  m("Calm", "subscription", "yearly"),
  m("Duolingo", "subscription"),
  // Memberships and delivery
  m("Costco Membership", "subscription", "yearly", ["COSTCO MEMBER"]),
  m("CAA", "subscription", "yearly"),
  m("Uber One", "subscription"),
  m("DoorDash DashPass", "subscription", "monthly", ["DASHPASS"]),
  m("HelloFresh", "subscription", "weekly"),
  m("Chefs Plate", "subscription", "weekly"),
  m("Goodfood", "subscription", "weekly"),
  // Phone, internet and television
  m("Rogers", "bill", "monthly", ["ROGERS WIRELESS", "ROGERS COMMUNICATIONS", "ROGERS CABLE"]),
  m("Bell", "bill", "monthly", ["BELL CANADA", "BELL MOBILITY"]),
  m("Telus", "bill", "monthly", ["TELUS MOBILITY"]),
  m("Fido", "bill"),
  m("Koodo", "bill"),
  m("Virgin Plus", "bill", "monthly", ["VIRGIN MOBILE"]),
  m("Freedom Mobile", "bill"),
  m("Public Mobile", "bill"),
  m("Shaw", "bill", "monthly", ["SHAW CABLE", "SHAW COMMUNICATIONS"]),
  m("Videotron", "bill"),
  m("Cogeco", "bill"),
  m("Eastlink", "bill"),
  m("TekSavvy", "bill"),
  // Utilities
  m("Hydro One", "bill"),
  m("Toronto Hydro", "bill", "monthly"),
  m("BC Hydro", "bill", "bimonthly"),
  m("Hydro Quebec", "bill", "bimonthly", ["HYDRO-QUEBEC"]),
  m("Alectra", "bill"),
  m("Enbridge", "bill", "monthly", ["ENBRIDGE GAS"]),
  m("FortisBC", "bill"),
  m("Enmax", "bill"),
  m("Epcor", "bill"),
  // Insurance and loans
  m("Intact Insurance", "bill", "monthly", ["INTACT INS"]),
  m("Aviva", "bill"),
  m("TD Insurance", "bill", "monthly", ["TD INS"]),
  m("Belairdirect", "bill"),
  m("Sonnet Insurance", "bill", "monthly", ["SONNET"]),
  m("Desjardins Insurance", "bill", "monthly", ["DESJARDINS INS"]),
  m("Manulife", "bill"),
  m("Sun Life", "bill", "monthly", ["SUNLIFE"]),
  m("Canada Life", "bill"),
  m("NSLSC", "bill", "monthly", ["NATIONAL STUDENT LOAN"]),
  // Brokerages: regular deposits here are savings, not spending
  m("Questrade", "saving"),
  m("Wealthsimple", "saving", "monthly", ["WEALTHSIMPLE INVESTMENTS", "WS INVESTMENTS"]),
  m("Interactive Brokers", "saving", "monthly", ["IBKR"]),
  m("Qtrade", "saving"),
];

const BY_KEY = new Map(KNOWN_MERCHANTS.map((k) => [k.key, k]));

interface Spelling {
  readonly text: string;
  readonly known: KnownMerchant;
  /** Must equal the whole cleaned text rather than begin it. */
  readonly wholeOnly: boolean;
}

/** Every spelling, longest first, so "AMAZON PRIME" wins over a shorter overlap. */
const SPELLINGS: readonly Spelling[] = KNOWN_MERCHANTS.flatMap((known) => [
  { text: known.key, known, wholeOnly: known.ambiguous },
  ...known.aliases.map((text) => ({ text, known, wholeOnly: false })),
]).sort((a, b) => b.text.length - a.text.length);

export function knownMerchant(key: string): KnownMerchant | undefined {
  return BY_KEY.get(key);
}

/**
 * Finds a known merchant in cleaned statement text.
 *
 * @param cleaned  Text with prefixes, punctuation and reference codes removed.
 * @param bare     The same text with trailing store numbers and locations removed too.
 *
 * A spelling matches when the cleaned text begins with it. An ambiguous name must be the
 * entire bare text, so "TACO BELL" and "APPLE STORE" are left alone.
 */
export function matchKnownMerchant(cleaned: string, bare: string): KnownMerchant | undefined {
  for (const { text, known, wholeOnly } of SPELLINGS) {
    if (wholeOnly) {
      if (bare === text) return known;
    } else if (cleaned === text || cleaned.startsWith(`${text} `)) {
      return known;
    }
  }
  return undefined;
}
