// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseFreetextEntry } from "@/lib/time/freetext-parser";
import {
  mapRowsToTimeEntries,
  parseCSV,
  processCSVImport,
} from "@/lib/utils/csv-import";
import {
  draftMinutes,
  draftText,
  parseDraft,
  rememberDraft,
  rememberWage,
  takeWage,
} from "./calculator-draft";
import {
  monthTimesheetCsv,
  monthTimesheetName,
  TIMESHEET_COLUMNS,
} from "./month-timesheet";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("tiden fra beregneren til den nye konto", () => {
  it("skriver kun minutterne i en kortlivet cookie på begge hosts", () => {
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
    vi.stubGlobal("location", new URL("https://timetrack.dk/x"));
    const set = vi.spyOn(document, "cookie", "set").mockReturnValue();
    rememberDraft(105);
    expect(set).toHaveBeenCalledExactlyOnceWith(
      "tt_udkast=105; path=/; max-age=86400; SameSite=Lax; Secure; domain=.timetrack.dk",
    );
    for (const wrong of [0, -5, 1441, Number.NaN, Number.POSITIVE_INFINITY])
      rememberDraft(wrong);
    expect(set).toHaveBeenCalledOnce();
  });

  it.each([
    ["tt_udkast=105", 105],
    ["a=1; tt_udkast=1440; b=2", 1440],
    ["tt_udkast=1441", null],
    ["tt_udkast=0", null],
    ["tt_udkast=-5", null],
    ["tt_udkast=1.5", null],
    ["tt_udkast=<b>hej</b>", null],
    ["x_tt_udkast=105", null],
    ["", null],
  ])("læser %j som %j", (cookies, minutes) => {
    expect(parseDraft(cookies)).toBe(minutes);
  });

  it.each([1, 45, 60, 105, 450, 1439, 1440])(
    "teksten for %i minutter forstås af tekstfeltet på Hjem",
    (minutes) => {
      const parsed = parseFreetextEntry(`${draftText(minutes)} logo`, {
        today: "2026-12-22",
        clients: [],
        projects: [],
      });
      expect(Math.round((parsed.hours ?? 0) * 60)).toBe(minutes);
    },
  );

  it("runder til hele minutter", () => {
    expect(draftMinutes(2.3 * 60)).toBe(138);
    expect(draftMinutes(0.2)).toBeNull();
  });
});

describe("lønnen til timeprisberegneren", () => {
  it("bliver i fanen og læses kun én gang", () => {
    rememberWage({ monthly: 34666.67, hoursPerWeek: 37 });
    expect(takeWage()).toEqual({ monthly: 34667, hoursPerWeek: 37 });
    expect(takeWage()).toBeNull();
  });

  it("afviser ugyldige tal, også når lageret er rettet", () => {
    rememberWage({ monthly: 0, hoursPerWeek: 37 });
    rememberWage({ monthly: 35000, hoursPerWeek: 81 });
    expect(takeWage()).toBeNull();
    for (const raw of ["{", "null", '{"monthly":"35000","hoursPerWeek":37}']) {
      sessionStorage.setItem("tt_loen", raw);
      expect(takeWage()).toBeNull();
    }
  });
});

describe("timeseddel for en måned", () => {
  const csv = monthTimesheetCsv(2027, 2, 32);
  const { rows } = parseCSV(csv.replace("\uFEFF", ""));

  it("har alle dage, helligdage og norm for marts 2027", () => {
    expect(csv.startsWith("\uFEFFDato;")).toBe(true);
    expect(rows).toHaveLength(31);
    const row = (date: string) => rows.find((r) => r.Dato === date);
    expect(row("24-03-2027")).toMatchObject({ Ugedag: "onsdag", Norm: "6,4" });
    expect(row("25-03-2027")).toMatchObject({
      Norm: "0",
      Bemærkning: "Skærtorsdag",
    });
    expect(row("27-03-2027")).toMatchObject({ Ugedag: "lørdag", Norm: "0" });
    // 20 arbejdsdage a 6,4 timer.
    expect(rows.filter((r) => r.Norm === "6,4")).toHaveLength(20);
    expect(monthTimesheetName(2027, 2)).toBe("timeseddel-marts-2027.csv");
  });

  it("kan hentes ind i TimeTrack, når den er udfyldt", () => {
    const line = csv.split("\r\n").findIndex((l) => l.startsWith("24-03-2027"));
    const lines = csv.replace("\uFEFF", "").split("\r\n");
    const cells = lines[line].split(";");
    cells[TIMESHEET_COLUMNS.indexOf("Timer")] = "7,5";
    cells[TIMESHEET_COLUMNS.indexOf("Beskrivelse")] = "Logo";
    cells[TIMESHEET_COLUMNS.indexOf("Kunde")] = "Bager Hansen";
    lines[line] = cells.join(";");
    const { entries, result } = processCSVImport(lines.join("\r\n"));
    expect(result.suggestedMapping).toMatchObject({
      date: "Dato",
      hours: "Timer",
      description: "Beskrivelse",
      clientName: "Kunde",
    });
    // Tomme dage springes over; kun den udfyldte linje er gyldig.
    expect(entries.filter((e) => e.isValid)).toEqual([
      expect.objectContaining({
        date: "2027-03-24",
        hours: 7.5,
        description: "Logo",
        clientName: "Bager Hansen",
      }),
    ]);
    expect(
      mapRowsToTimeEntries(rows, {
        date: "Dato",
        hours: "Timer",
        description: "Beskrivelse",
      }).some((e) => e.isValid),
    ).toBe(false);
  });

  it.each([
    [2027, 12, 37],
    [2027, -1, 37],
    [2027, 0, 0],
    [2027, 0, 81],
    [2027, 0, Number.NaN],
  ])("afviser %i, måned %i og %d timer", (year, month, hours) => {
    expect(() => monthTimesheetCsv(year, month, hours)).toThrow(RangeError);
  });
});
