import { describe, expect, it } from "vitest";
import {
  type UnbilledReminderFigures,
  unbilledReminderFigures,
} from "../unbilled-reminder-figures";

const client = (
  clientId: string,
  hours: number,
  value: number,
  hoursWithoutValue = 0,
) => ({
  clientId,
  clientName: `Kunde ${clientId}`,
  hours,
  value,
  hoursWithoutValue,
  entryCount: 1,
});

/** Rækkerne, som de læses: [navn eller type, timer, værdi]. */
const read = (figures: UnbilledReminderFigures) =>
  figures.rows.map((r) => [
    r.kind === "client"
      ? r.name
      : r.kind === "others"
        ? `${r.count} øvrige`
        : "uden værdi",
    r.hours,
    r.value,
  ]);

function expectRowsToAddUp({ rows, ...totals }: UnbilledReminderFigures) {
  const sum = (key: "hours" | "value") =>
    rows.reduce((s, r) => s + Math.round(r[key] * 100), 0);
  expect(sum("hours")).toBe(Math.round(totals.totalHours * 100));
  expect(sum("value")).toBe(totals.totalValue * 100);
}

describe("unbilledReminderFigures", () => {
  it("samler kunderne efter de fem største i én række", () => {
    const figures = unbilledReminderFigures(
      [800, 700, 600, 500, 400, 300, 200, 100].map((v, i) =>
        client(`${i}`, 1.5, v),
      ),
    );
    expect(read(figures).slice(4)).toEqual([
      ["Kunde 4", 1.5, 400],
      ["3 øvrige", 4.5, 600],
    ]);
    expect(figures).toMatchObject({ totalHours: 12, totalValue: 3600 });
    expectRowsToAddUp(figures);
  });

  it("har ingen restrække ved præcis fem kunder", () => {
    const figures = unbilledReminderFigures(
      [500, 400, 300, 200, 100].map((v, i) => client(`${i}`, 1, v)),
    );
    expect(figures.rows.map((r) => r.kind)).toEqual(Array(5).fill("client"));
    expectRowsToAddUp(figures);
  });

  it("viser en kunde uden værdi i rækken uden værdi og tæller timerne med", () => {
    const figures = unbilledReminderFigures([
      client("a", 10, 8000),
      client("b", 13.28, 0, 13.28),
    ]);
    expect(read(figures)).toEqual([
      ["Kunde a", 10, 8000],
      ["uden værdi", 13.28, 0],
    ]);
    expect(figures.totalHours).toBe(23.28);
  });

  it("deler en kunde med timer både med og uden værdi", () => {
    const figures = unbilledReminderFigures([
      client("a", 10, 6000, 2.5),
      client("b", 3, 0, 3),
    ]);
    expect(read(figures)).toEqual([
      ["Kunde a", 7.5, 6000],
      ["uden værdi", 5.5, 0],
    ]);
    expectRowsToAddUp(figures);
  });

  it("viser resten, også når den kun er småbeløb", () => {
    const figures = unbilledReminderFigures([
      ...[500, 400, 300, 200, 100].map((v, i) => client(`${i}`, 1, v)),
      client("f", 0.01, 0.2),
      client("g", 0.01, 0.1),
    ]);
    expect(read(figures).at(-1)).toEqual(["2 øvrige", 0.02, 0]);
    expect(figures.totalValue).toBe(1500);
    expectRowsToAddUp(figures);
  });

  it("giver de manglende kroner til de største ørebeløb", () => {
    const figures = unbilledReminderFigures([
      client("a", 0.1, 100.4),
      client("b", 0.2, 50.45),
      client("c", 0.7, 20.45),
    ]);
    // 171,30 kr. vises som 171; hver for sig ville rækkerne give 170
    expect(read(figures)).toEqual([
      ["Kunde a", 0.1, 100],
      ["Kunde b", 0.2, 51],
      ["Kunde c", 0.7, 20],
    ]);
    expect(figures).toMatchObject({ totalHours: 1, totalValue: 171 });
  });

  it("summer præcis for mange forskellige beløb", () => {
    let seed = 1633;
    const next = (max: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % max;
    };
    for (let n = 0; n < 500; n++) {
      const clients = Array.from({ length: next(12) }, (_, i) => {
        const without = next(3) === 0 ? next(2000) / 100 : 0;
        const valued = next(5000) / 100;
        return client(
          `${i}`,
          valued + without,
          valued === 0 ? 0 : 0.01 + next(500_000) / 100,
          without,
        );
      }).sort((a, b) => b.value - a.value);
      const figures = unbilledReminderFigures(clients);
      expectRowsToAddUp(figures);
      for (const row of figures.rows) {
        if (row.kind !== "client") continue;
        const exact = clients.find((c) => c.clientId === row.clientId)?.value;
        expect(Math.abs(row.value - (exact ?? 0))).toBeLessThan(1);
      }
    }
  });

  it("er tom uden kunder", () => {
    expect(unbilledReminderFigures([])).toEqual({
      totalHours: 0,
      totalValue: 0,
      rows: [],
    });
  });
});
