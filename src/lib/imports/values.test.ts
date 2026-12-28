import { describe, expect, it } from "vitest";
import {
  jsonNumberText,
  parseImportDate,
  parseImportDay,
  parseImportHours,
  parseImportInvoiceStatus,
  parseImportNumber,
} from "./values";

const day = (text: string, locale: "da" | "en" | "de" | "ja") =>
  parseImportDate(text, locale)?.toISOString().slice(0, 10) ?? null;

describe("parseImportDate", () => {
  it.each([
    ["2026-11-05", "2026-11-05"],
    [" 2026-11-05 ", "2026-11-05"],
    ["2026/11/05", "2026-11-05"],
    ["2026/11/5", "2026-11-05"],
    ["2026-1-5", "2026-01-05"],
    ["2026-11-05 00:00", "2026-11-05"],
    ["2026-11-05T23:30:00+01:00", "2026-11-05"],
    ["2026-11-05T00:00:00.000Z", "2026-11-05"],
    ["05.11.2026", "2026-11-05"],
    ["5.11.2026", "2026-11-05"],
    ["15/11/2026", "2026-11-15"],
    ["11/15/2026", "2026-11-15"],
    ["11/11/2026", "2026-11-11"],
    ["2026-11-05 9:00", "2026-11-05"],
    ["05.11.2026 00:00:00", "2026-11-05"],
    ["15-11-2026 10:00", "2026-11-15"],
    ["11/15/2026, 10:00:00 AM", "2026-11-15"],
    ["Nov 5, 2026", "2026-11-05"],
    ["5 Nov 2026", "2026-11-05"],
    ["5-Nov-2026", "2026-11-05"],
    ["2026-Nov-05", "2026-11-05"],
    ["Thursday, November 5, 2026", "2026-11-05"],
    ["5 Nov 2026 9:00", "2026-11-05"],
    ["5. november 2026", "2026-11-05"],
  ])("reads %s the same way in every language", (text, expected) => {
    for (const locale of ["da", "en", "de", "ja"] as const)
      expect(day(text, locale)).toBe(expected);
  });

  it("reads a dash with the day first where dates are written that way", () => {
    expect(day("05-11-2026", "da")).toBe("2026-11-05");
    expect(day("05-11-2026", "de")).toBe("2026-11-05");
    expect(day("05-11-2026 00:00", "da")).toBe("2026-11-05");
    expect(day("11-15-2026", "da")).toBeNull();
  });

  it("does not guess when day and month can be swapped", () => {
    expect(day("05-11-2026", "en")).toBeNull();
    expect(day("05-11-2026", "ja")).toBeNull();
    expect(day("05/11/2026", "en")).toBeNull();
    expect(day("05/11/2026", "da")).toBeNull();
    expect(day("05/11/2026 10:00", "da")).toBeNull();
    expect(day("05-11-2026 10:00", "en")).toBeNull();
    expect(day("15-11-2026", "en")).toBe("2026-11-15");
  });

  it.each([
    "",
    "2026-02-31",
    "31.02.2026",
    "31/02/2026",
    "05-11-26",
    "05-11.2026",
    "2026-02-31T10:00:00Z",
    "2026-11-05T99:00:00Z",
    "2026/02/31",
    "2026/11-05",
    "2026-11-05 25:00",
    "2026-11-05T00:00:00+01:99",
    "2026-11-05T00:00:00-01:60",
    "2026-11-05T00:00:00+14:01",
    "2026-11-05T00:00:00+1500",
    "2026-11-05T00:00:00-12:01",
    "2026-11-05T00:00:00-13",
    "2026-11-05 13:00 PM",
    "November 5",
    "5 Nov 26",
    "31 Nov 2026",
    // Finnish for November, not March
    "5 marraskuu 2026",
    "46331",
  ])("rejects %j", (text) => {
    expect(day(text, "da")).toBeNull();
    expect(day(text, "en")).toBeNull();
  });
});

describe("parseImportDate with a zone", () => {
  it.each([
    "2026-11-04 23:00:00 UTC",
    "2026-11-04 23:00:00+00",
    "2026-11-04T23:00:00z",
    "2026-11-05T00:00:00+01:00",
    "5 Nov 2026 00:00 +0100",
    "2026-11-04 6:00 PM -05:00",
    "2026-11-05T13:00:00+14:00",
    "2026-11-04T11:00:00-12:00",
    "2026-11-05T04:45:00+05:45",
    "2026-11-04T13:01:00-09:59",
  ])("reads %j as the exact moment", (text) => {
    expect(parseImportDate(text, "da")?.toISOString()).toBe(
      "2026-11-04T23:00:00.000Z",
    );
  });
});

it("uses only the day when a time has no zone", () => {
  expect(parseImportDate("05.11.2026 23:30", "da")?.toISOString()).toBe(
    "2026-11-05T00:00:00.000Z",
  );
});

describe("parseImportDay", () => {
  it("gives the day in the file, whatever the time zone of the computer", () => {
    expect(parseImportDay("5.11.2026", "da")).toBe("2026-11-05");
    expect(parseImportDay("2026-11-05 23:30", "da")).toBe("2026-11-05");
    expect(parseImportDay("05/11/2026", "da")).toBeNull();
  });
});

describe("parseImportNumber", () => {
  it.each([
    ["1000", "1000"],
    ["1000.00", "1000.00"],
    ["1000,00", "1000.00"],
    ["1.000,00", "1000.00"],
    ["1,000.00", "1000.00"],
    ["1 000,50", "1000.50"],
    ["1.234.567,8", "1234567.8"],
    ["1.234.567", "1234567"],
    ["-250,00", "-250.00"],
    ["1000,00 kr", "1000.00"],
    ["1.000,00 kr.", "1000.00"],
    ["12.5000", "12.5000"],
    ["0.500", "0.500"],
    ["0,125", "0.125"],
    ["07,50", "07.50"],
    ["1234.567", "1234.567"],
    ["1.234,5000", "1234.5000"],
    ["1 234 567,8", "1234567.8"],
    ["1.000,00 DKK", "1000.00"],
    ["kr. 1.000,00", "1000.00"],
    ["750,-", "750.00"],
    ["1.000,-", "1000.00"],
    ["\u2212250,00", "-250.00"],
    ["+250", "250"],
    ["750.", "750"],
    [".5", "0.5"],
  ])("reads %s", (text, expected) => {
    expect(parseImportNumber(text)).toBe(expected);
  });

  it.each([
    "",
    "1.000",
    "1,000",
    "1.00,00",
    "10.00.00",
    "1000 EUR",
    "12 50",
    "01.000",
    "kr. 1.000",
    "1.000.",
    "€100",
    "1 00",
    "abc",
    "1e3",
  ])("does not guess %j", (text) => {
    expect(parseImportNumber(text)).toBeNull();
  });
});

describe("parseImportHours", () => {
  it.each([
    ["7,5", 7.5],
    ["7.50", 7.5],
    // A row holds less than 1000 hours, so this is not thousands
    ["1.250", 1.25],
    ["1,250", 1.25],
    ["7,5 timer", 7.5],
    ["7.5h", 7.5],
    ["7,5 Std.", 7.5],
    ["7,5 horas", 7.5],
    ["160", 160],
  ])("reads %j", (text, expected) => {
    expect(parseImportHours(text)).toBe(expected);
  });

  it.each([
    "",
    "0",
    "0,009",
    "-1",
    "1.234,5",
    "1000",
    "7:30",
    "7t 30m",
    "90 min",
  ])("rejects %j", (text) => {
    expect(parseImportHours(text)).toBeNull();
  });
});

describe("jsonNumberText", () => {
  it("keeps the dot of a JSON number a decimal", () => {
    expect(parseImportNumber(jsonNumberText(37.125))).toBe("37.1250");
    expect(jsonNumberText(1000)).toBe("1000");
    expect(jsonNumberText(7.5)).toBe("7.5");
  });
});

describe("parseImportInvoiceStatus", () => {
  it.each([
    [undefined, "draft"],
    ["", "draft"],
    ["Betalt", "paid"],
    ["paid", "paid"],
    ["SENDT", "sent"],
    ["Forfalden", "overdue"],
    ["Kladde", "draft"],
    ["Bezahlt", null],
    ["toString", null],
  ])("%j is %j", (text, expected) => {
    expect(parseImportInvoiceStatus(text)).toBe(expected);
  });
});
