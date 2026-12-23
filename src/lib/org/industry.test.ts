import { describe, expect, it } from "vitest";
import {
  industryCookieValue,
  industryFromCookieHeader,
  parseIndustryCookie,
} from "./industry";

describe("branchen i signup-requesten", () => {
  it("læses fra Cookie-headeren blandt andre cookies", () => {
    expect(
      industryFromCookieHeader(
        "tt_attr=%7B%7D; tt_branche=haandvaerk.1766300000; other=1",
      ),
    ).toBe("haandvaerk");
  });

  it("giver null uden eller med ugyldig cookie", () => {
    expect(industryFromCookieHeader(null)).toBeNull();
    expect(industryFromCookieHeader("x_tt_branche=haandvaerk.1")).toBeNull();
    expect(industryFromCookieHeader("tt_branche=bager.1766300000")).toBeNull();
  });
});

describe("branche-cookien fra landingssiden", () => {
  it("bærer klikkets tidspunkt, så kun en ny organisation får branchen", () => {
    const at = Date.UTC(2026, 11, 21, 9, 0, 0);
    const value = industryCookieValue("haandvaerk", at);
    expect(value).toBe(`haandvaerk.${at / 1000}`);
    expect(parseIndustryCookie(value)).toEqual({
      industry: "haandvaerk",
      capturedAt: new Date(at),
    });
  });

  it("afviser ukendte brancher og cookies uden tidspunkt", () => {
    expect(parseIndustryCookie("haandvaerk")).toBeNull();
    expect(parseIndustryCookie("bager.1700000000")).toBeNull();
    expect(parseIndustryCookie("haandvaerk.abc")).toBeNull();
    expect(parseIndustryCookie(undefined)).toBeNull();
  });
});
