import { describe, expect, test } from "vitest";
import { displayMerchant, normaliseMerchant } from "./normalise";

// Synthetic descriptions in the styles Canadian banks and card issuers print.
const CASES: readonly (readonly [string, string])[] = [
  // Known subscriptions, in many spellings
  ["NETFLIX.COM 866-579-7172 ON", "NETFLIX"],
  ["Netflix.com", "NETFLIX"],
  ["PAYPAL *NETFLIX 4029357733", "NETFLIX"],
  ["RECURRING PAYMENT NETFLIX.COM", "NETFLIX"],
  ["SPOTIFY P2A1B3C4D5 STOCKHOLM", "SPOTIFY"],
  ["Spotify Canada", "SPOTIFY"],
  ["APPLE.COM/BILL 866-712-7753 ON", "APPLE"],
  ["GOOGLE *YOUTUBEPREMIUM g.co/helppay#", "YOUTUBE PREMIUM"],
  ["GOOGLE *Google One", "GOOGLE ONE"],
  ["DISNEY PLUS 888-9057888 CA", "DISNEY PLUS"],
  ["DISNEY+ BURBANK", "DISNEY PLUS"],
  ["AMZN PRIME*2K4LM81Q3 AMAZON.CA BC", "AMAZON PRIME"],
  ["Amazon Prime Member amzn.com/bill", "AMAZON PRIME"],
  ["MICROSOFT*MICROSOFT 365 MSBILL.INFO", "MICROSOFT 365"],
  ["MSFT * E0500ABCDE", "MICROSOFT 365"],
  ["ADOBE *CREATIVE CLOUD", "ADOBE"],
  ["OPENAI *CHATGPT SUBSCR", "OPENAI"],
  ["GITHUB, INC. HTTPSGITHUB.C", "GITHUB"],
  ["GOODLIFE FITNESS #214 TORONTO ON", "GOODLIFE FITNESS"],
  ["COSTCO MEMBERSHIP RENEWAL", "COSTCO MEMBERSHIP"],
  // Bills paid by pre-authorised debit or bill payment
  ["PREAUTHORIZED DEBIT ROGERS 123456789", "ROGERS"],
  ["PRE-AUTHORIZED DEBIT BELL CANADA", "BELL"],
  ["INTERNET BILL PAY 000000123456 TORONTO HYDRO", "TORONTO HYDRO"],
  ["ELECTRONIC FUNDS TRANSFER PREAUTHORIZED DEBIT ENBRIDGE GAS", "ENBRIDGE"],
  ["Bill Payment TELUS MOBILITY", "TELUS"],
  ["PREAUTHORIZED DEBIT INTACT INS 00123456", "INTACT INSURANCE"],
  ["HYDRO-QUEBEC MONTREAL QC", "HYDRO QUEBEC"],
  ["FIDO MOBILE 888-481-3436 ON", "FIDO"],
  // Brokerages
  ["INTERNET BANKING INTERNET BILL PAY 000000456789 QUESTRADE", "QUESTRADE"],
  ["PREAUTHORIZED DEBIT WEALTHSIMPLE INVESTMENTS", "WEALTHSIMPLE"],
  // Unknown merchants: store numbers, cities and provinces fall away
  ["TIM HORTONS #1234 TORONTO ON", "TIM HORTONS"],
  ["TIM HORTONS #0871 NORTH YORK ON", "TIM HORTONS"],
  ["POINT OF SALE - INTERAC RETAIL PURCHASE 612345678901 LOBLAWS 1024", "LOBLAWS"],
  ["STARBUCKS 04521 VANCOUVER BC", "STARBUCKS"],
  ["McDONALD'S #40312 MISSISSAUGA ON", "MCDONALDS"],
  ["SHOPPERS DRUG MART #08 TORONTO ON", "SHOPPERS DRUG MART"],
  ["SQ *CORNER BAKERY Toronto ON", "CORNER BAKERY"],
  ["TST* THE LOCAL PUB", "THE LOCAL PUB"],
  ["7-ELEVEN 34021 CALGARY AB", "7-ELEVEN"],
  ["PETRO-CANADA 91234 OTTAWA ON", "PETRO-CANADA"],
  ["407 ETR", "407 ETR"],
  ["AMAZON.CA*1Z2Y3X4W5 AMAZON.CA BC", "AMAZON"],
  ["UBER CANADA/UBERTRIP TORONTO ON", "UBER CANADA UBERTRIP"],
  // Names that contain a known merchant's name but are a different business
  ["TACO BELL #3321 TORONTO ON", "TACO BELL"],
  ["APPLE STORE #R121 TORONTO ON", "APPLE STORE"],
  ["ROGERS CENTRE TORONTO ON", "ROGERS CENTRE"],
  ["CALM WATERS SPA", "CALM WATERS SPA"],
  ["NEW BELL DINER", "NEW BELL DINER"],
  // ...while the bare ambiguous name still matches
  ["PREAUTHORIZED DEBIT BELL 4432210", "BELL"],
  ["ROGERS 888-764-3771 ON", "ROGERS"],
  // Income and transfers keep the party's name
  ["PAYROLL DEPOSIT ACME WIDGETS LTD", "ACME WIDGETS LTD"],
  ["DIRECT DEPOSIT ACME WIDGETS LTD 00042", "ACME WIDGETS LTD"],
  ["INTERNET BANKING E-TRANSFER 105012345678 JORDAN LEE", "E-TRANSFER JORDAN LEE"],
  // Degenerate input
  ["", "UNKNOWN"],
  ["   ", "UNKNOWN"],
  ["#4471 000123456", "UNKNOWN"],
];

describe("normaliseMerchant", () => {
  test.each(CASES)("%s -> %s", (raw, expected) => {
    expect(normaliseMerchant(raw)).toBe(expected);
  });

  test("the same merchant at different stores groups together", () => {
    const a = normaliseMerchant("TIM HORTONS #1234 TORONTO ON");
    const b = normaliseMerchant("TIM HORTONS #9 SCARBOROUGH ON");
    expect(a).toBe(b);
  });

  test("is unaffected by case and spacing", () => {
    expect(normaliseMerchant("  netflix.com   866-579-7172  on ")).toBe("NETFLIX");
  });

  test("prefers the provider's merchant name when given", () => {
    expect(normaliseMerchant("POS 88123 XJ-22 SBUX", "Starbucks")).toBe("STARBUCKS");
    expect(normaliseMerchant("PAYPAL *SOMETHING", "Netflix")).toBe("NETFLIX");
  });

  test("ignores a blank provider name", () => {
    expect(normaliseMerchant("NETFLIX.COM", "  ")).toBe("NETFLIX");
    expect(normaliseMerchant("NETFLIX.COM", null)).toBe("NETFLIX");
  });

  test("a province code is not stripped when it is the whole name", () => {
    expect(normaliseMerchant("BC HYDRO")).toBe("BC HYDRO");
    expect(normaliseMerchant("ON")).toBe("ON");
  });
});

describe("displayMerchant", () => {
  test("uses the known name", () => {
    expect(displayMerchant("YOUTUBE PREMIUM")).toBe("YouTube Premium");
    expect(displayMerchant("GOODLIFE FITNESS")).toBe("GoodLife Fitness");
  });
  test("title-cases an unknown merchant", () => {
    expect(displayMerchant("TIM HORTONS")).toBe("Tim Hortons");
    expect(displayMerchant("E-TRANSFER JORDAN LEE")).toBe("E-Transfer Jordan Lee");
  });
});
