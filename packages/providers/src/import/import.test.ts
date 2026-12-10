import { describe, expect, test } from "vitest";
import { parseCents, parseCibcCsv, parseOfx, parseStatement, StatementError } from "./index";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("parseCents", () => {
  test.each([
    ["12.34", 1234],
    ["1,234.56", 123456],
    ["-12.5", -1250],
    ["$40", 4000],
    ["(3.00)", -300],
    ["+7.01", 701],
    [".5", 50],
    ["0.07", 7],
    ["19.99", 1999],
    ["1,234", 123400],
    ["1,234,567.89", 123456789],
    // A decimal comma, as OFX allows and French-language exports write.
    ["-12,50", -1250],
    ["1234,56", 123456],
    ["1 234,56", 123456],
    ["0,5", 50],
  ])("%s", (text, cents) => {
    expect(parseCents(text)).toBe(cents);
  });
  test.each([
    "",
    "abc",
    "1.234",
    "1.2.3",
    "-",
    ".",
    // Neither grouped in threes nor a decimal comma: refused, not guessed at.
    "1.234,56",
    "12,345,6",
    "1,2,3",
    "12,3456",
    "1234,567",
    ",50",
    "1,23.45",
  ])("rejects %j", (text) => {
    expect(parseCents(text)).toBeNull();
  });
});

describe("CIBC CSV", () => {
  test("chequing layout: money out is negative, money in positive", () => {
    const result = parseCibcCsv(
      [
        "2026-11-27,PAYROLL DEPOSIT NORTHWIND,,2400.00",
        "2026-11-28,INTERNET BILL PAY ROGERS,85.00,",
        "",
      ].join("\r\n"),
    );
    expect(result.rows).toEqual([
      { date: "2026-11-27", description: "PAYROLL DEPOSIT NORTHWIND", amount: 240000 },
      { date: "2026-11-28", description: "INTERNET BILL PAY ROGERS", amount: -8500 },
    ]);
    expect(result).toMatchObject({
      format: "cibc-csv",
      currency: null,
      balance: null,
      period: { start: null, end: null },
    });
  });

  test("credit card layout: the trailing card number is ignored", () => {
    const result = parseCibcCsv(
      [
        '2026-11-10,"NETFLIX.COM 866-579-7172, ON",18.99,,4500********0000',
        "2026-11-20,PAYMENT THANK YOU,,400.00,4500********0000",
      ].join("\n"),
    );
    expect(result.rows).toEqual([
      { date: "2026-11-10", description: "NETFLIX.COM 866-579-7172, ON", amount: -1899 },
      { date: "2026-11-20", description: "PAYMENT THANK YOU", amount: 40000 },
    ]);
    expect(JSON.stringify(result)).not.toContain("4500");
  });

  test("a byte-order mark and a header row are tolerated", () => {
    const result = parseCibcCsv("\uFEFFDate,Description,Debit,Credit\n2026-11-01,COFFEE,4.25,\n");
    expect(result.rows).toEqual([{ date: "2026-11-01", description: "COFFEE", amount: -425 }]);
  });

  test("a bad row reports its line number", () => {
    const attempt = () => parseCibcCsv("2026-11-01,COFFEE,4.25,\n2026-13-45,COFFEE,4.25,\n");
    expect(attempt).toThrow(StatementError);
    expect(attempt).toThrow(/^Line 2: /);
  });

  test("both or neither amount column filled is an error", () => {
    expect(() => parseCibcCsv("2026-11-01,X,1.00,2.00")).toThrow(/Line 1: .*exactly one/);
    expect(() => parseCibcCsv("2026-11-01,X,,")).toThrow(/Line 1: .*exactly one/);
    expect(() => parseCibcCsv("2026-11-01,X,abc,")).toThrow(/Line 1: An amount/);
    expect(() => parseCibcCsv("2026-11-01,X")).toThrow(/Line 1: /);
  });

  test("an empty file is an error", () => {
    expect(() => parseCibcCsv("\n\n")).toThrow("no transactions");
  });
});

const SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<CURDEF>CAD
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261128120000[-5:EST]
<TRNAMT>-85.00
<FITID>0001
<NAME>ROGERS
<MEMO>INTERNET BILL PAY
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261127
<TRNAMT>2400.00
<FITID>0002
<NAME>PAYROLL DEPOSIT &amp; BONUS
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL>
<BALAMT>2526.47
<DTASOF>20261209
</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="211"?>
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
<CURDEF>CAD</CURDEF>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261110</DTPOSTED><TRNAMT>-18.99</TRNAMT><FITID>a1</FITID><NAME>NETFLIX.COM</NAME></STMTTRN>
<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20261120</DTPOSTED><TRNAMT>400.00</TRNAMT><FITID>a2</FITID><MEMO>PAYMENT THANK YOU</MEMO></STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>-400.00</BALAMT><DTASOF>20261209120000</DTASOF></LEDGERBAL>
</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

describe("OFX and QFX", () => {
  test("SGML-style bank statement", () => {
    expect(parseOfx(SGML)).toEqual({
      format: "ofx",
      currency: "CAD",
      balance: { amount: 252647, asOf: "2026-12-09" },
      period: { start: null, end: null },
      rows: [
        { date: "2026-11-28", amount: -8500, description: "ROGERS INTERNET BILL PAY" },
        { date: "2026-11-27", amount: 240000, description: "PAYROLL DEPOSIT & BONUS" },
      ],
    });
  });

  test("XML-style card statement: a balance owing is negative", () => {
    expect(parseOfx(XML)).toEqual({
      format: "ofx",
      currency: "CAD",
      balance: { amount: -40000, asOf: "2026-12-09" },
      period: { start: null, end: null },
      rows: [
        { date: "2026-11-10", amount: -1899, description: "NETFLIX.COM" },
        { date: "2026-11-20", amount: 40000, description: "PAYMENT THANK YOU" },
      ],
    });
  });

  test("the days the list covers are read apart from the date of the balance", () => {
    // October's activity, downloaded on 2026-12-10 with that day's balance.
    const sgml = SGML.replace(
      "<BANKTRANLIST>",
      "<BANKTRANLIST>\n<DTSTART>20261001120000[-5:EST]\n<DTEND>20261031",
    ).replace("<DTASOF>20261209", "<DTASOF>20261210");
    expect(parseOfx(sgml)).toMatchObject({
      balance: { asOf: "2026-12-10" },
      period: { start: "2026-10-01", end: "2026-10-31" },
    });
    const card = XML.replace(
      "<BANKTRANLIST>",
      "<BANKTRANLIST><DTSTART>20261101</DTSTART><DTEND>20261130</DTEND>",
    );
    expect(parseOfx(card).period).toEqual({ start: "2026-11-01", end: "2026-11-30" });
  });

  test("a range that is missing, half given, unreadable or backwards is not made up", () => {
    const withHead = (head: string) =>
      parseOfx(XML.replace("<BANKTRANLIST>", `<BANKTRANLIST>${head}`));
    expect(parseOfx(XML).period).toEqual({ start: null, end: null });
    expect(withHead("<DTEND>20261130</DTEND>").period).toEqual({ start: null, end: "2026-11-30" });
    expect(withHead("<DTSTART>2026</DTSTART><DTEND>20261330</DTEND>").period).toEqual({
      start: null,
      end: null,
    });
    expect(withHead("<DTSTART>20261130</DTSTART><DTEND>20261101</DTEND>").period).toEqual({
      start: null,
      end: null,
    });
    // A date inside a transaction is never read as the range.
    expect(
      parseOfx(XML.replace("<TRNTYPE>DEBIT</TRNTYPE>", "<DTEND>20270101</DTEND>")).period,
    ).toEqual({ start: null, end: null });
  });

  test("a statement without a balance still parses", () => {
    expect(parseOfx(XML.replace(/<LEDGERBAL>.*<\/LEDGERBAL>/, "")).balance).toBeNull();
  });

  test("malformed files are rejected with a reason", () => {
    expect(() => parseOfx("hello")).toThrow("not an OFX");
    expect(() => parseOfx("<OFX><BANKTRANLIST></BANKTRANLIST></OFX>")).toThrow("no transactions");
    expect(() => parseOfx(XML.replace("<DTPOSTED>20261110</DTPOSTED>", ""))).toThrow(
      /Line \d+: .*date/,
    );
    expect(() => parseOfx(XML.replace("-18.99", "lots"))).toThrow(/amount/);
  });

  test("amounts with a decimal comma are read as written, not 100 times larger", () => {
    const parsed = parseOfx(
      "<OFX><STMTRS><CURDEF>CAD<BANKTRANLIST><STMTTRN><DTPOSTED>20261110<TRNAMT>-12,50<NAME>BOULANGERIE FICTIVE</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>1234,56<DTASOF>20261130</LEDGERBAL></STMTRS></OFX>",
    );
    expect(parsed.rows).toEqual([
      { date: "2026-11-10", amount: -1250, description: "BOULANGERIE FICTIVE" },
    ]);
    expect(parsed.balance).toEqual({ amount: 123456, asOf: "2026-11-30" });
  });

  test("a file with statements for more than one account is refused", () => {
    const statement = (account: string, amount: string) =>
      `<STMTTRNRS><STMTRS><CURDEF>CAD<BANKACCTFROM><ACCTID>${account}</BANKACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20261110<TRNAMT>${amount}<NAME>TRANSFER</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>100.00<DTASOF>20261130</LEDGERBAL></STMTRS></STMTTRNRS>`;
    const two = `<OFX><BANKMSGSRSV1>${statement("000111", "-50.00")}${statement("000222", "50.00")}</BANKMSGSRSV1></OFX>`;
    expect(() => parseOfx(two)).toThrow(StatementError);
    expect(() => parseOfx(two)).toThrow(/more than one account.*one account per file/);
    // A bank statement and a card statement together are refused the same way.
    expect(() => parseOfx(SGML.replace("</OFX>", "") + XML.replace(/^[\s\S]*?<OFX>/, ""))).toThrow(
      /more than one account/,
    );
    expect(parseOfx(`<OFX>${statement("000111", "-50.00")}</OFX>`).rows).toHaveLength(1);
  });

  test("a very long statement parses in time proportional to its size", () => {
    const count = 60_000;
    const text =
      "<OFX>\n<BANKTRANLIST>\n" +
      "<STMTTRN>\n<DTPOSTED>20260105\n<TRNAMT>-1.00\n<NAME>CORNER SHOP\n</STMTTRN>\n".repeat(
        count,
      ) +
      "</BANKTRANLIST>\n</OFX>";
    const started = performance.now();
    expect(parseOfx(text).rows).toHaveLength(count);
    // The quadratic version took minutes on a file this size.
    expect(performance.now() - started).toBeLessThan(5_000);
    // The line number is still reported for the row that cannot be read.
    const broken = text.replace(
      /<TRNAMT>-1\.00\n(?=<NAME>CORNER SHOP\n<\/STMTTRN>\n<\/BANKTRANLIST>)/,
      "",
    );
    expect(() => parseOfx(broken)).toThrow(
      `Line ${3 + (count - 1) * 5}: A transaction has no readable amount`,
    );
  });
});

describe("parseStatement", () => {
  test("detects the format from the contents", () => {
    expect(parseStatement(bytes(SGML)).format).toBe("ofx");
    expect(parseStatement(bytes(XML)).format).toBe("ofx");
    expect(parseStatement(bytes("2026-11-01,COFFEE,4.25,\n")).format).toBe("cibc-csv");
  });

  test("rejects empty, binary and oversized files", () => {
    expect(() => parseStatement(new Uint8Array())).toThrow("empty");
    expect(() => parseStatement(new Uint8Array([80, 75, 3, 4, 0, 0]))).toThrow("not a text");
    expect(() => parseStatement(new Uint8Array(5 * 1024 * 1024 + 1))).toThrow("larger than 5 MB");
  });
});
