import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/email/engagement", () => ({ sendFirstTimeEntryEmail: vi.fn() }));
// Ændringsloggen har egne tests; den læser brugeren, som mock-databasen ikke kan.
vi.mock("@/lib/org-audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-audit")>()),
  logTimeEntryUpdates: vi.fn(async () => {}),
}));
vi.mock("@/lib/email/prepaid", () => ({ sendLowBalanceAlert: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_opts: unknown, fn: () => unknown) => fn()),
  captureException: vi.fn(),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));

import {
  spanForEditedHours,
  startForPartialUpdate,
} from "@/lib/timer/entry-span";
import {
  BL_ENTRY_ID,
  entryRow,
  makeTimeCaller,
  makeTimeDb,
} from "@/test/billed-entry-mocks";

// En timer-post 10:00-11:00 dansk tid (CET = UTC+1), 1 time.
const timerEntry = (over: Record<string, unknown> = {}) =>
  entryRow({
    isBilled: false,
    invoiceId: null,
    hours: "1.00",
    clientId: "client-1",
    startTime: new Date("2026-12-15T09:00:00Z"),
    endTime: new Date("2026-12-15T10:00:00Z"),
    date: new Date("2026-12-15T00:00:00Z"),
    ...over,
  });

/**
 * `timerOrigin`: svaret på timer-oprindelses-opslaget (lib/timer/
 * entry-origin.ts), som for en post med source "manual" går til databasen.
 */
function dbFor(
  entry: ReturnType<typeof entryRow>,
  segments = false,
  timerOrigin = true,
) {
  const { db, sets } = makeTimeDb([entry]);
  (db as unknown as { execute: () => Promise<unknown> }).execute = async () => [
    { origin: timerOrigin },
  ];
  (
    db.query.timeEntrySegments as { findFirst: () => Promise<unknown> }
  ).findFirst = async () =>
    segments ? { id: "seg-1", timeEntryId: entry.id } : undefined;
  db.transaction = vi.fn(async (fn: (tx: unknown) => unknown) =>
    fn(db),
  ) as never;
  return { db, sets };
}

describe("time.quickUpdateHours holder timer inden for slut − start (hours_mismatch)", () => {
  it("flytter starten, når det nye timetal ikke kan rummes", async () => {
    const { db, sets } = dbFor(timerEntry());
    await makeTimeCaller(db).time.quickUpdateHours({
      id: BL_ENTRY_ID,
      hours: 2.5,
    });
    expect(sets).toHaveLength(1);
    expect(sets[0].hours).toBe("2.5");
    expect(sets[0].startTime).toEqual(new Date("2026-12-15T07:30:00Z"));
    expect(sets[0].date).toEqual(new Date("2026-12-15T00:00:00Z"));
  });

  it("rører ikke tidsrummet, når timetallet falder (en pause)", async () => {
    const { db, sets } = dbFor(timerEntry());
    await makeTimeCaller(db).time.quickUpdateHours({
      id: BL_ENTRY_ID,
      hours: 0.5,
    });
    expect(sets[0]).not.toHaveProperty("startTime");
  });

  it("rører ikke en post med segmenter eller uden tidsrum", async () => {
    const segmented = dbFor(timerEntry(), true);
    await makeTimeCaller(segmented.db).time.quickUpdateHours({
      id: BL_ENTRY_ID,
      hours: 3,
    });
    expect(segmented.sets[0]).not.toHaveProperty("startTime");

    const manual = dbFor(timerEntry({ startTime: null, endTime: null }));
    await makeTimeCaller(manual.db).time.quickUpdateHours({
      id: BL_ENTRY_ID,
      hours: 3,
    });
    expect(manual.sets[0]).not.toHaveProperty("startTime");
  });

  it("bevarer tidsrummet på en manuel post (timer ≠ tidsrum er tilladt)", async () => {
    // Manuel post 01-02 dansk tid rettet til 3 timer: før blev den flyttet
    // til kl. 23 dagen før.
    const manual = dbFor(
      timerEntry({
        source: "manual",
        startTime: new Date("2026-12-15T00:00:00Z"),
        endTime: new Date("2026-12-15T01:00:00Z"),
      }),
      false,
      false,
    );
    await makeTimeCaller(manual.db).time.quickUpdateHours({
      id: BL_ENTRY_ID,
      hours: 3,
    });
    expect(manual.sets[0].hours).toBe("3");
    expect(manual.sets[0]).not.toHaveProperty("startTime");
    expect(manual.sets[0]).not.toHaveProperty("date");
  });
});

describe("time.quickUpdateTimeRange validerer de samlede værdier (hours_mismatch)", () => {
  // Timer-post 09-12 dansk tid med 3 timer.
  const threeHours = (over: Record<string, unknown> = {}) =>
    timerEntry({
      hours: "3.00",
      startTime: new Date("2026-12-15T08:00:00Z"),
      endTime: new Date("2026-12-15T11:00:00Z"),
      ...over,
    });

  it("afviser et forkortet tidsrum, der ikke kan rumme timerne", async () => {
    const { db, sets } = dbFor(threeHours());
    await expect(
      makeTimeCaller(db).time.quickUpdateTimeRange({
        id: BL_ENTRY_ID,
        startTime: "2026-12-15T10:00:00Z",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(sets).toHaveLength(0);
  });

  it("tager imod det forkortede tidsrum, når timerne rettes med", async () => {
    const { db, sets } = dbFor(threeHours());
    await makeTimeCaller(db).time.quickUpdateTimeRange({
      id: BL_ENTRY_ID,
      startTime: "2026-12-15T10:00:00Z",
      hours: 1,
    });
    expect(sets).toHaveLength(1);
    expect(sets[0].hours).toBe("1");
  });

  it("lader manuelle poster og poster med segmenter være", async () => {
    const manual = dbFor(threeHours({ source: "manual" }), false, false);
    await makeTimeCaller(manual.db).time.quickUpdateTimeRange({
      id: BL_ENTRY_ID,
      startTime: "2026-12-15T10:00:00Z",
    });
    expect(manual.sets).toHaveLength(1);

    const segmented = dbFor(threeHours(), true);
    await makeTimeCaller(segmented.db).time.quickUpdateTimeRange({
      id: BL_ENTRY_ID,
      startTime: "2026-12-15T10:00:00Z",
    });
    expect(segmented.sets).toHaveLength(1);
  });
});

describe("startForPartialUpdate (desktop-synk)", () => {
  const stored = {
    startTime: new Date("2026-12-15T08:00:00Z"),
    endTime: new Date("2026-12-15T11:00:00Z"),
    hours: "3.00",
  };

  it("flytter starten, når et forkortet rum sendes med de gamle timer", () => {
    expect(
      startForPartialUpdate(stored, {
        startTime: new Date("2026-12-15T10:00:00Z"),
        hours: 3,
      }),
    ).toEqual(new Date("2026-12-15T08:00:00Z"));
  });

  it("bruger den gemte post for felter, appen ikke sender", () => {
    expect(
      startForPartialUpdate(stored, {
        endTime: new Date("2026-12-15T09:00:00Z"),
      }),
    ).toEqual(new Date("2026-12-15T06:00:00Z"));
  });

  it("rører ikke et rum, der kan rumme timerne, eller en pause", () => {
    expect(startForPartialUpdate(stored, { hours: 3 })).toBeNull();
    expect(startForPartialUpdate(stored, { hours: 1 })).toBeNull();
    expect(
      startForPartialUpdate(stored, { startTime: null, hours: 5 }),
    ).toBeNull();
  });
});

describe("spanForEditedHours", () => {
  it("flytter datoen med, når starten krydser midnat dansk tid", () => {
    const moved = spanForEditedHours(
      {
        startTime: new Date("2026-12-15T00:00:00Z"), // 01:00 dansk tid
        endTime: new Date("2026-12-15T01:00:00Z"),
        date: new Date("2026-12-15T00:00:00Z"),
      },
      3,
    );
    expect(moved?.startTime).toEqual(new Date("2026-12-14T22:00:00Z"));
    expect(moved?.date).toEqual(new Date("2026-12-14T00:00:00Z"));
  });

  it("beholder en dato, brugeren selv har lagt på en anden dag", () => {
    const date = new Date("2026-12-20T00:00:00Z");
    const moved = spanForEditedHours(
      {
        startTime: new Date("2026-12-15T09:00:00Z"),
        endTime: new Date("2026-12-15T10:00:00Z"),
        date,
      },
      2,
    );
    expect(moved?.date).toBe(date);
  });
});
