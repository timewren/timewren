import { describe, expect, it } from "vitest";
import { runWithLocale } from "@/i18n/server-text";
import {
  convertToExcelCSV,
  convertToStandardCSV,
  TIME_ENTRY_COLUMNS,
} from "./csv-export";
import {
  lineText,
  mapRowsToTimeEntries,
  parseCSV,
  processCSVImport,
} from "./csv-import";

const read = (Dato: string, Timer = "1", locale: "da" | "en" = "da") =>
  mapRowsToTimeEntries(
    [{ Dato, Timer, Beskrivelse: "Møde" }],
    { date: "Dato", hours: "Timer", description: "Beskrivelse" },
    locale,
  )[0];

describe("time entries from CSV", () => {
  it("reads our own export", () => {
    const row = {
      date: new Date("2026-11-05"),
      clientName: "Acme",
      projectName: "Web",
      description: "Møde",
      hours: 1.25,
      billableRate: 750,
    };
    for (const convert of [convertToExcelCSV, convertToStandardCSV]) {
      const { entries } = processCSVImport(convert([row], TIME_ENTRY_COLUMNS));
      expect(entries).toEqual([
        expect.objectContaining({
          date: "2026-11-05",
          hours: 1.25,
          clientName: "Acme",
          isValid: true,
        }),
      ]);
    }
  });

  it.each(["da", "en", "de", "es"] as const)(
    "reads our own export in %s",
    (locale) => {
      const row = {
        date: "2026-11-05",
        clientName: "Acme",
        projectName: "Web",
        description: "- Møde\n- Referat; sendt",
        hours: 1.25,
        billableRate: 750,
        isBilled: false,
      };
      const { entries, result } = runWithLocale(locale, () =>
        processCSVImport(convertToExcelCSV([row], TIME_ENTRY_COLUMNS)),
      );
      expect(result.suggestedMapping).not.toBeNull();
      expect(entries).toEqual([
        {
          date: "2026-11-05",
          hours: 1.25,
          description: "- Møde\n- Referat; sendt",
          projectName: "Web",
          clientName: "Acme",
          isValid: true,
          errors: [],
        },
      ]);
    },
  );

  it("writes the errors of a row in the language of the user", () => {
    const { errors } = mapRowsToTimeEntries(
      [{ Dato: "2026-11-05", Timer: "7:30", Beskrivelse: "" }],
      { date: "Dato", hours: "Timer", description: "Beskrivelse" },
      "en",
    )[0];
    expect(errors).toEqual(['Invalid hours: "7:30"', "Description is missing"]);
  });

  it.each([
    "2026-11-05",
    "05-11-2026",
    "05.11.2026",
    "5.11.2026",
    "2026/11/05",
    "2026-11-05 9:00",
    "Nov 5, 2026",
  ])("reads %s as 5 November", (text) => {
    expect(read(text)).toMatchObject({ date: "2026-11-05", isValid: true });
  });

  it.each(["05/11/2026", "31-02-2026", "November 5", "", "46331"])(
    "reports %j",
    (text) => {
      const entry = read(text);
      expect(entry).toMatchObject({ date: "", isValid: false });
      expect(entry.errors).toEqual([expect.stringContaining(`"${text}"`)]);
    },
  );

  it("does not take the day first in English", () => {
    expect(read("05-11-2026", "1", "en").isValid).toBe(false);
    expect(read("15-11-2026", "1", "en").date).toBe("2026-11-15");
  });

  it("reads hours, and reports what cannot be hours in one row", () => {
    for (const [text, hours] of [
      ["7,5", 7.5],
      ["7.5", 7.5],
      ["1.250", 1.25],
      ["7,5 timer", 7.5],
    ] as const)
      expect(read("2026-11-05", text)).toMatchObject({ hours, isValid: true });
    for (const text of ["1.234,5", "7:30", "7t 30m", "0", "abc"])
      expect(read("2026-11-05", text).isValid).toBe(false);
  });
});

describe("what the server does not take", () => {
  it("reports a text that is too long and hours that are too few", () => {
    const [entry] = mapRowsToTimeEntries(
      [{ D: "2026-11-05", T: "0,001", B: "x".repeat(501), K: "y".repeat(256) }],
      { date: "D", hours: "T", description: "B", clientName: "K" },
    );
    expect(entry.errors).toEqual([
      expect.stringContaining("0,001"),
      '"B" er på 501 tegn. Der er plads til 500.',
      '"K" er på 256 tegn. Der er plads til 255.',
    ]);
    expect(
      mapRowsToTimeEntries(
        [{ D: "2026-11-05", T: "0,01", B: "x".repeat(500) }],
        { date: "D", hours: "T", description: "B" },
      )[0].isValid,
    ).toBe(true);
  });
});

describe("parseCSV", () => {
  it("keeps a text with line breaks in one row", () => {
    expect(parseCSV('Titel;Noter\r\nEt;"a\r\nb;c"\r\nTo;d\r\n')).toEqual({
      headers: ["Titel", "Noter"],
      rows: [
        { Titel: "Et", Noter: "a\r\nb;c" },
        { Titel: "To", Noter: "d" },
      ],
      lines: [2, 4],
      errors: [],
    });
  });

  it("reports a row with too many or too few fields", () => {
    const { rows, errors } = parseCSV(
      'Titel,Pris\n"To\nlinjer",1\nFor mange,1000,00\nFor få\nEt,2',
    );
    expect(rows.map((row) => row.Titel)).toEqual(["To\nlinjer", "Et"]);
    expect(errors.map(lineText)).toEqual([
      expect.stringMatching(/^Linje 4: 3 felter/),
      expect.stringMatching(/^Linje 5: 1 felter/),
    ]);
  });

  it("does not let an open quotation mark swallow the rest", () => {
    const { rows, lines, errors } = parseCSV(
      'Titel;Beskrivelse\nA;"Møde\nB;Ring\nC;Skriv',
    );
    expect(rows.map((row) => row.Titel)).toEqual(["B", "C"]);
    expect(lines).toEqual([3, 4]);
    expect(errors.map(lineText)).toEqual([
      "Linje 2: Et citationstegn mangler sin afslutning. Linjen er ikke med.",
    ]);
  });

  it("keeps two columns with the same name apart", () => {
    expect(parseCSV("Dato;Dato;;\n1;2;;").headers).toEqual([
      "Dato",
      "Dato (2)",
      "",
      "",
    ]);
    expect(parseCSV("Dato;Dato;Dato (2)\n1;2;3").rows).toEqual([
      { Dato: "1", "Dato (3)": "2", "Dato (2)": "3" },
    ]);
  });

  it("removes the apostrophe our export puts in front of a formula", () => {
    const { rows } = parseCSV("Titel;Noter\n'- Ring;'s-Hertogenbosch");
    expect(rows).toEqual([{ Titel: "- Ring", Noter: "'s-Hertogenbosch" }]);
  });

  it("reads text with apostrophes back from our own export", () => {
    const texts = [
      "=1+1",
      "'=1+1",
      "''=1+1",
      "'almindelig tekst",
      "-5",
      '- Ring; "nu"',
    ];
    const read = (Noter: string) =>
      parseCSV(
        convertToExcelCSV([{ Noter }], [{ key: "Noter", header: "Noter" }]),
      ).rows;
    for (const text of texts) {
      expect(read(text)).toEqual([{ Noter: text }]);
      expect(read(` ${text}`)).toEqual([{ Noter: text }]);
    }
  });
});
