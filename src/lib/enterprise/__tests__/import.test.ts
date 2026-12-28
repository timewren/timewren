import { describe, expect, it } from "vitest";
import { parseEmployeeImport, parseTimeEntryImport, readCsv } from "../import";

const parseCsv = (text: string) => readCsv(text).rows.map((row) => row.cells);

describe("readCsv", () => {
  it("auto-detekterer semikolon", () => {
    expect(parseCsv("a;b\n1;2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("auto-detekterer komma", () => {
    expect(parseCsv("a,b\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("håndterer citater med separator og escaped citater", () => {
    expect(parseCsv('navn;note\n"Jensen; Anne";"Han sagde ""hej"""')).toEqual([
      ["navn", "note"],
      ["Jensen; Anne", 'Han sagde "hej"'],
    ]);
  });

  it("tager kun et citationstegn først i feltet som citat", () => {
    expect(parseCsv('a;b\nSkærm 27";1\n "x;y" ;2')).toEqual([
      ["a", "b"],
      ['Skærm 27"', "1"],
      ["x;y ", "2"],
    ]);
  });

  it.each(["\n", "\r\n"])("kender linjen i filen med %j", (end) => {
    const text = ["a;b", "", '"1', '2";3', "4;5"].join(end);
    expect(readCsv(text).rows).toEqual([
      { line: 1, cells: ["a", "b"] },
      { line: 3, cells: [`1${end}2`, "3"] },
      { line: 5, cells: ["4", "5"] },
    ]);
  });

  it("vælger semikolon, når overskriften har et, også efter en tom linje", () => {
    expect(parseCsv("Navn;Beløb, ekskl. moms, DKK\nEt;1,5")[1]).toEqual([
      "Et",
      "1,5",
    ]);
    expect(parseCsv("\na,b\n1,2")[1]).toEqual(["1", "2"]);
    expect(parseCsv('"a;b",c\n1,2')[1]).toEqual(["1", "2"]);
  });

  describe("citationstegn uden afslutning", () => {
    const read = (...lines: string[]) => {
      const { rows, openQuote } = readCsv(["Titel;Tekst", ...lines].join("\n"));
      return { titles: rows.slice(1).map((r) => r.cells[0]), openQuote };
    };

    it("springer linjen over og læser resten, når den er entydig", () => {
      const openQuote = { line: 3, restRead: true };
      expect(read("A;Et", 'B;"Møde', "C;Ring", 'D;"x;y"')).toEqual({
        titles: ["A", "C", "D"],
        openQuote,
      });
      // Tegnet, der lukker, er det, der åbner feltet på en senere linje
      expect(read("A;Et", 'B;"Møde', 'C;"Ring"', "D;To")).toEqual({
        titles: ["A", "C", "D"],
        openQuote,
      });
      expect(read("A;Et", 'B;"Møde')).toEqual({ titles: ["A"], openQuote });
    });

    it.each([
      ["et andet antal felter", ["mere tekst", "C;Ring"]],
      ["et tegn til uden afslutning", ['C;"Ring', "D;To"]],
      ["et citationstegn inde i teksten", ['C;Skærm 27" sort', "D;To"]],
    ])("tager intet fra linjen, når resten har %s", (_, rest) => {
      expect(read("A;Et", 'B;"Møde', ...rest)).toEqual({
        titles: ["A"],
        openQuote: { line: 3, restRead: false },
      });
    });

    it("gætter ikke, når filen kun har én kolonne", () => {
      const { rows, openQuote } = readCsv('Titel\nA\n"Møde\nRing');
      expect(rows.map((r) => r.cells[0])).toEqual(["Titel", "A"]);
      expect(openQuote).toEqual({ line: 3, restRead: false });
    });

    it("tager tekst efter et citat på samme linje med", () => {
      expect(read('A;"Skærm" 27', "B;To")).toEqual({
        titles: ["A", "B"],
        openQuote: null,
      });
    });

    it("melder linjen, hvor tegnet står", () => {
      expect(read('A;"x\ny"', 'B;"x\ny";"z', "C;To").openQuote?.line).toBe(5);
    });
  });

  it("springer tomme linjer over og håndterer CRLF", () => {
    expect(parseCsv("a;b\r\n1;2\r\n\r\n3;4\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });
});

describe("parseEmployeeImport", () => {
  const HEADER = "navn;email;afdeling;rolle;timer_pr_uge;leder_email;startdato";

  it("parser gyldige rækker med danske kolonnenavne", () => {
    const result = parseEmployeeImport(
      `${HEADER}\nAnne Hansen;ANNE@example.dk;Almen;medarbejder;37;leder@example.dk;2026-08-01`,
    );
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        name: "Anne Hansen",
        email: "anne@example.dk",
        department: "Almen",
        role: "member",
        weeklyHours: 37,
        managerEmail: "leder@example.dk",
        startDate: "2026-08-01",
      },
    ]);
  });

  it("kræver navn- og email-kolonner i headeren", () => {
    const result = parseEmployeeImport("foo;bar\n1;2");
    expect(result.rows).toEqual([]);
    expect(result.errors[0].message).toContain("navn");
  });

  it("accepterer minimal fil med kun navn og email", () => {
    const result = parseEmployeeImport("navn;email\nBo;bo@x.dk");
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      name: "Bo",
      email: "bo@x.dk",
      role: "member",
      weeklyHours: 37,
      department: null,
      managerEmail: null,
      startDate: null,
    });
  });

  it("afviser ugyldig email, dublet, rolle, timetal og dato med linjenumre", () => {
    const result = parseEmployeeImport(
      [
        HEADER,
        "A;ikke-en-email;;;;;",
        "B;b@x.dk;;chef;;;",
        "C;c@x.dk;;;99;;",
        "D;d@x.dk;;;;;31-13-2026",
        "E;b@x.dk;;;;;",
        "F;f@x.dk;;;;;",
      ].join("\n"),
    );
    expect(result.rows.map((r) => r.email)).toEqual(["f@x.dk"]);
    const messages = result.errors.map((e) => `${e.line}: ${e.message}`);
    expect(messages[0]).toContain("2: Ugyldig email");
    expect(messages[1]).toContain("3: Ukendt rolle");
    expect(messages[2]).toContain("4: Ugyldigt timetal");
    expect(messages[3]).toContain("5: Ugyldig startdato");
    expect(messages[4]).toContain("6: Dublet");
  });

  it("normaliserer dansk dato- og talformat", () => {
    const result = parseEmployeeImport(
      `${HEADER}\nAnne;a@x.dk;;leder;30,5;;01-08-2026`,
    );
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      role: "manager",
      weeklyHours: 30.5,
      startDate: "2026-08-01",
    });
  });
});

describe("linjer, der ikke passer til overskriften", () => {
  it("afviser timer, hvor kommaet har delt feltet", () => {
    const result = parseTimeEntryImport(
      "email,dato,timer,beskrivelse\na@x.dk,2026-11-05,7,5,Møde\na@x.dk,2026-11-05,7,Møde\na@x.dk,2026-11-05,7",
    );
    expect(result.rows).toEqual([
      expect.objectContaining({ hours: 7, description: "Møde" }),
    ]);
    expect(result.errors).toEqual([
      { line: 2, message: expect.stringContaining("5 felter") },
      { line: 4, message: expect.stringContaining("3 felter") },
    ]);
  });

  it("afviser en medarbejder med et felt for meget eller for lidt", () => {
    const result = parseEmployeeImport(
      "navn,email,timer_pr_uge,afdeling\nAnne,a@x.dk,30,5,Drift\nBo,b@x.dk,37\nCarl,c@x.dk,37,Drift",
    );
    expect(result.rows.map((r) => r.name)).toEqual(["Carl"]);
    expect(result.errors.map((e) => e.line)).toEqual([2, 3]);
  });

  it("melder linjen i filen efter en tom linje og en tekst på flere linjer", () => {
    const time = parseTimeEntryImport(
      'email;dato;timer;note\n\na@x.dk;2026-11-05;1;"en\nto"\na@x.dk;05/11/2026;1;\na@x.dk;2026-11-05;1',
    );
    expect(time.errors.map((e) => e.line)).toEqual([5, 6]);
    const staff = parseEmployeeImport(
      'navn;email;afdeling\n\nAnne;a@x.dk;"en\nto"\nBo;forkert;\nCarl;c@x.dk',
    );
    expect(staff.errors.map((e) => e.line)).toEqual([5, 6]);
  });

  it("melder et citationstegn uden afslutning", () => {
    const result = parseTimeEntryImport(
      'email;dato;timer;note\na@x.dk;2026-11-05;1;"en\na@x.dk;2026-11-05;2;to',
    );
    expect(result.rows.map((r) => r.hours)).toEqual([2]);
    expect(result.errors).toEqual([
      { line: 2, message: expect.stringContaining("citationstegn") },
    ]);
    // Står det i overskriften, er der ingen kolonner at læse efter
    expect(parseEmployeeImport('navn;"email\nAnne;a@x.dk')).toEqual({
      rows: [],
      errors: [
        { line: 1, message: expect.stringContaining("resten af filen") },
      ],
    });
  });
});

describe("datoer og tal, der kan læses på flere måder", () => {
  const employee = (date: string, hours = "37", locale: "da" | "en" = "da") =>
    parseEmployeeImport(
      `navn;email;timer_pr_uge;startdato\nAnne;a@x.dk;${hours};${date}`,
      locale,
    );
  const entry = (date: string, hours = "7", locale: "da" | "en" = "da") =>
    parseTimeEntryImport(`email;dato;timer\na@x.dk;${date};${hours}`, locale);

  it("afviser 05/11/2026 og melder linjen", () => {
    for (const result of [employee("05/11/2026"), entry("05/11/2026")]) {
      expect(result.rows).toEqual([]);
      expect(result.errors).toEqual([
        { line: 2, message: expect.stringContaining("05/11/2026") },
      ]);
    }
  });

  it("tager kun dagen først på sprog, der skriver sådan", () => {
    expect(employee("05-11-2026").rows[0].startDate).toBe("2026-11-05");
    expect(entry("05-11-2026").rows[0].date).toBe("2026-11-05");
    expect(employee("05-11-2026", "37", "en").rows).toEqual([]);
    expect(entry("05-11-2026", "7", "en").rows).toEqual([]);
  });

  it("læser entydige datoer og timer", () => {
    for (const date of ["2026-11-05", "05.11.2026", "2026/11/05"]) {
      expect(employee(date).rows[0].startDate).toBe("2026-11-05");
      expect(entry(date).rows[0].date).toBe("2026-11-05");
    }
    expect(employee("", "37.000").rows[0]).toMatchObject({
      weeklyHours: 37,
      startDate: null,
    });
    expect(entry("2026-11-05", "1.250").rows[0].hours).toBe(1.25);
    expect(entry("2026-11-05", "1.234,5").rows).toEqual([]);
  });
});

describe("parseTimeEntryImport", () => {
  it("parser TimeLog-agtig eksport med danske kolonner", () => {
    const result = parseTimeEntryImport(
      "Medarbejder;Dato;Timer;Projekt;Kommentar\nanne@example.dk;06-01-2026;7,5;Undervisning;Dansk hold A",
    );
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        email: "anne@example.dk",
        date: "2026-01-06",
        hours: 7.5,
        projectName: "Undervisning",
        activityName: null,
        description: "Dansk hold A",
      },
    ]);
  });

  it("læser valgfri aktivitet-kolonne (#459)", () => {
    const result = parseTimeEntryImport(
      "email;dato;timer;projekt;aktivitet\nanne@example.dk;2026-01-06;3;Dansk hold A;Forberedelse\nanne@example.dk;2026-01-06;4;Dansk hold A;",
    );
    expect(result.errors).toEqual([]);
    expect(result.rows.map((r) => r.activityName)).toEqual([
      "Forberedelse",
      null,
    ]);
  });

  it("kræver email-, dato- og timer-kolonner", () => {
    const result = parseTimeEntryImport("projekt;note\nX;Y");
    expect(result.rows).toEqual([]);
    expect(result.errors[0].message).toContain("dato");
  });

  it("afviser ugyldige rækker med linjenumre men beholder resten", () => {
    const result = parseTimeEntryImport(
      [
        "email;dato;timer",
        "ikke-email;2026-01-05;7",
        "a@x.dk;forkert-dato;7",
        "a@x.dk;2026-01-05;25",
        "a@x.dk;2026-01-05;0",
        "a@x.dk;2026-01-05;7,4",
      ].join("\n"),
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].hours).toBe(7.4);
    expect(result.errors).toHaveLength(4);
    expect(result.errors.map((e) => e.line)).toEqual([2, 3, 4, 5]);
  });
});
