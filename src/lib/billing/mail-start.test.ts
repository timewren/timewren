import { afterEach, describe, expect, it, vi } from "vitest";
import { isAfterMailStart, mailStart } from "./mail-start";

const NAME = "DUNNING_INVOICE_LINK_FROM";
const now = Date.parse("2027-02-10T12:00:00Z");

describe("startdato for betalingsmails", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["tom", ""],
    ["kun mellemrum", "  "],
    ["til/fra-værdi", "1"],
    ["true", "true"],
    ["ord", "i morgen"],
    ["dato uden tid", "2027-02-01"],
    ["dansk dato", "10.02.2027"],
    ["dato, der ikke findes", "2027-02-30T00:00:00Z"],
    ["måned, der ikke findes", "2027-13-01T00:00:00Z"],
    ["dag og måned, der ikke findes", "2027-13-40"],
    ["klokkeslæt uden tidszone", "2027-02-01T10:00:00"],
    ["klokkeslæt, der ikke findes", "2027-02-01T25:00:00Z"],
    ["fremtidig dato", "2027-02-11T00:00:00Z"],
    ["senere samme dag", "2027-02-10T12:00:01Z"],
  ])("er slukket ved %s", (_name, value) => {
    vi.stubEnv(NAME, value);
    expect(mailStart(NAME, now)).toBeNull();
    expect(isAfterMailStart(NAME, now, now)).toBe(false);
  });

  it("er slukket, når variablen mangler", () => {
    vi.stubEnv(NAME, undefined);
    expect(mailStart(NAME, now)).toBeNull();
  });

  it("gælder hændelser på eller efter datoen", () => {
    vi.stubEnv(NAME, "2027-02-01T00:00:00Z");
    const start = Date.parse("2027-02-01T00:00:00Z");
    expect(isAfterMailStart(NAME, new Date(start - 1), now)).toBe(false);
    expect(isAfterMailStart(NAME, new Date(start), now)).toBe(true);
    expect(isAfterMailStart(NAME, now, now)).toBe(true);
    expect(isAfterMailStart(NAME, null, now)).toBe(false);
    expect(isAfterMailStart(NAME, new Date("x"), now)).toBe(false);
  });

  it("læser et klokkeslæt med tidszone", () => {
    vi.stubEnv(NAME, "2027-02-10T13:00:00+01:00");
    expect(mailStart(NAME, now)?.getTime()).toBe(now);
  });

  it("tænder ikke den anden mail", () => {
    vi.stubEnv(NAME, "2027-02-01T00:00:00Z");
    vi.stubEnv("PLAN_END_NOTICE_FROM", "");
    expect(mailStart("PLAN_END_NOTICE_FROM", now)).toBeNull();
  });
});
