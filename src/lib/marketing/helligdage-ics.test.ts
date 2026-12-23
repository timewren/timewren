import { describe, expect, it } from "vitest";
import {
  GET,
  generateStaticParams,
} from "@/app/(marketing)/kalender/[fil]/route";
import { helligdageIcs, icsPath, icsYear } from "./helligdage-ics";

/**
 * Datoerne er skrevet i hånden efter lov nr. 214 af 6. marts 2023, § 7
 * (https://www.retsinformation.dk/eli/lta/2023/214) og påskedagen i året, ikke
 * hentet fra koden, så en fejl i beregningen kan ses.
 */
const OFFICIAL = {
  2027: [
    ["20270101", "Nytårsdag"],
    ["20270325", "Skærtorsdag"],
    ["20270326", "Langfredag"],
    ["20270328", "Påskedag"],
    ["20270329", "2. påskedag"],
    ["20270506", "Kristi himmelfartsdag"],
    ["20270516", "Pinsedag"],
    ["20270517", "2. pinsedag"],
    ["20271225", "Juledag"],
    ["20271226", "2. juledag"],
  ],
  2028: [
    ["20280101", "Nytårsdag"],
    ["20280413", "Skærtorsdag"],
    ["20280414", "Langfredag"],
    ["20280416", "Påskedag"],
    ["20280417", "2. påskedag"],
    ["20280525", "Kristi himmelfartsdag"],
    ["20280604", "Pinsedag"],
    ["20280605", "2. pinsedag"],
    ["20281225", "Juledag"],
    ["20281226", "2. juledag"],
  ],
} as const;

type Event = Record<string, string>;

/** Læser filen som en kalender gør: folder linjer ud og samler aftalerne. */
function events(ics: string): Event[] {
  const lines = ics.replace(/\r\n /g, "").split("\r\n");
  const out: Event[] = [];
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") out.push({});
    const at = line.indexOf(":");
    const last = out.at(-1);
    if (last && at > 0) last[line.slice(0, at)] ??= line.slice(at + 1);
  }
  return out;
}
const isHoliday = (e: Event) => e.UID.startsWith("helligdag-");

describe("kalenderfil med helligdage", () => {
  it.each([2027, 2028] as const)("%i har præcis de ti helligdage", (year) => {
    const holidays = events(helligdageIcs(year)).filter(isHoliday);
    expect(holidays.map((e) => [e["DTSTART;VALUE=DATE"], e.SUMMARY])).toEqual(
      OFFICIAL[year],
    );
  });

  it("har ikke store bededag, heller ikke på dagen", () => {
    const ics = helligdageIcs(2027);
    expect(ics).not.toMatch(/bededag/i);
    // Fjerde fredag efter påske: 23. april 2027.
    expect(ics).not.toContain("20270423");
  });

  it("har antal arbejdsdage den 1. i hver måned", () => {
    const months = events(helligdageIcs(2027)).filter((e) => !isHoliday(e));
    // Talt i kalenderen: hverdage minus helligdage på hverdage.
    const days = [20, 20, 20, 22, 19, 22, 22, 22, 22, 21, 22, 23];
    expect(
      months.map((e) => Number(/: (\d+) arbejdsdage/.exec(e.SUMMARY)?.[1])),
    ).toEqual(days);
    expect(days.reduce((a, b) => a + b)).toBe(255);
    expect(months[2]["DTSTART;VALUE=DATE"]).toBe("20270301");
    expect(months[2].DESCRIPTION).toContain("148 timer ved 37 timer om ugen");
  });

  it("er gyldig iCalendar: CRLF, højst 75 bytes, heldags og unikke UID'er", () => {
    const ics = helligdageIcs(2027);
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    for (const line of ics.split("\r\n"))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    const all = events(ics);
    expect(all).toHaveLength(22);
    expect(new Set(all.map((e) => e.UID)).size).toBe(22);
    // Sidste dag i året slutter i det næste, og skuddag findes.
    expect(all.find((e) => e.SUMMARY === "2. juledag")).toMatchObject({
      "DTEND;VALUE=DATE": "20271227",
      TRANSP: "TRANSPARENT",
    });
  });

  it("kender kun de år, der findes en fil for", async () => {
    expect(icsYear("helligdage-2027.ics")).toBe(2027);
    for (const wrong of [
      "helligdage-2023.ics",
      "helligdage-2027.ICS",
      "helligdage-2027.ics.exe",
      "helligdage-20270.ics",
      "../helligdage-2027.ics",
      "",
    ])
      expect(icsYear(wrong), wrong).toBeNull();

    const get = (fil: string) =>
      GET(new Request("https://timetrack.dk/"), {
        params: Promise.resolve({ fil }),
      });
    for (const { fil } of generateStaticParams()) {
      const res = await get(fil);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(
        "text/calendar; charset=utf-8",
      );
      expect(icsPath(icsYear(fil) ?? 0)).toBe(`/kalender/${fil}`);
    }
    expect((await get("helligdage-2023.ics")).status).toBe(404);
  });
});
