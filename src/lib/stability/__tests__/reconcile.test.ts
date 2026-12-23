import { describe, expect, it } from "vitest";
import {
  AFFECTED_USERS_KEY,
  type DetectedFinding,
  type DetectorId,
} from "../detectors";
import {
  alertWho,
  computeWindowStart,
  DISCORD_DESCRIPTION_LIMIT,
  formatAlertDescription,
  formatDanishTime,
  isHourlySlot,
  reconcileFindings,
  type StoredFinding,
  truncateForDiscord,
} from "../reconcile";

const now = new Date("2026-10-03T12:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

const detected = (over: Partial<DetectedFinding> = {}): DetectedFinding => ({
  detector: "duplicate_session",
  severity: "critical",
  fingerprint: "duplicate_session:u1",
  userId: "u1",
  organizationId: "o1",
  title: "1 dobbelt-gemt session",
  occurrenceKeys: ["e1|e2"],
  sample: {},
  ...over,
});

const stored = (over: Partial<StoredFinding> = {}): StoredFinding => ({
  id: "f1",
  detector: "duplicate_session",
  severity: "critical",
  fingerprint: "duplicate_session:u1",
  status: "open",
  firstSeen: minutesAgo(60),
  lastSeen: minutesAgo(15),
  count: 1,
  lastAlertedAt: minutesAgo(60),
  sample: { occurrenceKeys: ["e1|e2"] },
  ...over,
});

const all = new Set<DetectorId>([
  "duplicate_session",
  "stale_client",
  "realtime_down",
  "client_switch",
  "cron_stale",
]);

function run(
  s: StoredFinding[],
  d: DetectedFinding[],
  opts: { ran?: Set<DetectorId>; resolved?: Set<string> } = {},
) {
  return reconcileFindings({
    stored: s,
    detected: d,
    ranDetectors: opts.ran ?? all,
    previouslyResolved: opts.resolved ?? new Set(),
    now,
  });
}

describe("reconcileFindings", () => {
  it("gentager ikke samme løbske timer efter et døgn", () => {
    const timer = {
      detector: "runaway_timer",
      fingerprint: "runaway_timer:u1",
      severity: "warning",
      occurrenceKeys: [],
    } as const;
    const plan = run(
      [stored({ ...timer, lastAlertedAt: minutesAgo(25 * 60) })],
      [detected({ ...timer, occurrenceKeys: [] })],
    );
    expect(plan.updates[0].alert).toBeNull();
  });

  it("nyt fingerprint → indsæt + alarm", () => {
    const plan = run([], [detected()]);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].alert).toBe("new");
    expect(plan.inserts[0].finding.sample.occurrenceKeys).toEqual(["e1|e2"]);
  });

  it("fingerprint der har været løst før → 'recurred'", () => {
    const plan = run([], [detected()], {
      resolved: new Set(["duplicate_session:u1"]),
    });
    expect(plan.inserts[0].alert).toBe("recurred");
  });

  it("info-fund alarmerer ikke", () => {
    const plan = run([], [detected({ severity: "info" })]);
    expect(plan.inserts[0].alert).toBeNull();
  });

  it("samme forekomst set igen (vindues-overlap) tæller ikke og rører ikke last_seen", () => {
    const plan = run([stored()], [detected()]);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].count).toBe(1);
    expect(plan.updates[0].touchLastSeen).toBe(false);
    expect(plan.updates[0].alert).toBeNull();
  });

  it("ny forekomst tæller op, men alarmerer ikke inden for 24 t", () => {
    const plan = run(
      [stored()],
      [detected({ occurrenceKeys: ["e1|e2", "e3|e4"] })],
    );
    expect(plan.updates[0].count).toBe(2);
    expect(plan.updates[0].touchLastSeen).toBe(true);
    expect(plan.updates[0].alert).toBeNull();
    expect(plan.updates[0].sample.occurrenceKeys).toEqual(["e1|e2", "e3|e4"]);
  });

  it("ny forekomst efter 24 t → påmindelse", () => {
    const plan = run(
      [stored({ lastAlertedAt: minutesAgo(25 * 60) })],
      [detected({ occurrenceKeys: ["e5|e6"] })],
    );
    expect(plan.updates[0].alert).toBe("reminder");
  });

  it("tilstands-fund tæller kørsler og påminder efter 24 t", () => {
    const s = stored({
      detector: "realtime_down",
      fingerprint: "realtime_down",
      severity: "warning",
      lastAlertedAt: minutesAgo(24 * 60),
      sample: null,
    });
    const plan = run(
      [s],
      [
        detected({
          detector: "realtime_down",
          fingerprint: "realtime_down",
          severity: "warning",
          occurrenceKeys: [],
        }),
      ],
    );
    expect(plan.updates[0].count).toBe(2);
    expect(plan.updates[0].alert).toBe("reminder");
  });

  it("info → advarsel eskalerer og alarmerer", () => {
    const s = stored({
      detector: "client_switch",
      fingerprint: "client_switch:u1",
      severity: "info",
      lastAlertedAt: null,
      sample: { occurrenceKeys: ["ev1"] },
    });
    const plan = run(
      [s],
      [
        detected({
          detector: "client_switch",
          fingerprint: "client_switch:u1",
          severity: "warning",
          occurrenceKeys: ["ev2"],
        }),
      ],
    );
    expect(plan.updates[0].severity).toBe("warning");
    expect(plan.updates[0].alert).toBe("new");
  });

  it("ignorerede fund opdateres stille", () => {
    const plan = run(
      [stored({ status: "ignored", lastAlertedAt: minutesAgo(48 * 60) })],
      [detected({ occurrenceKeys: ["e7|e8"] })],
    );
    expect(plan.updates[0].alert).toBeNull();
  });

  it("tilstands-fund løses når det har været væk længe nok, med 'løst'-besked", () => {
    const s = stored({
      detector: "realtime_down",
      fingerprint: "realtime_down",
      severity: "warning",
      lastSeen: minutesAgo(25),
    });
    const plan = run([s], []);
    expect(plan.resolves).toEqual([
      expect.objectContaining({ id: "f1", alert: "resolved" }),
    ]);
  });

  it("tilstands-fund løses ikke efter kun én stille kørsel", () => {
    const s = stored({
      detector: "realtime_down",
      fingerprint: "realtime_down",
      severity: "warning",
      lastSeen: minutesAgo(15),
    });
    expect(run([s], []).resolves).toEqual([]);
  });

  it("løses ikke hvis detektoren ikke kørte (fejl eller gate)", () => {
    const s = stored({
      detector: "realtime_down",
      fingerprint: "realtime_down",
      lastSeen: minutesAgo(600),
    });
    expect(run([s], [], { ran: new Set() }).resolves).toEqual([]);
  });

  it("event-fund løses først efter 24 t uden nye forekomster", () => {
    expect(
      run([stored({ lastSeen: minutesAgo(23 * 60) })], []).resolves,
    ).toEqual([]);
    expect(
      run([stored({ lastSeen: minutesAgo(25 * 60) })], []).resolves,
    ).toHaveLength(1);
  });

  it("event-fund set igen uden nye forekomster løses også efter 24 t", () => {
    const plan = run([stored({ lastSeen: minutesAgo(25 * 60) })], [detected()]);
    expect(plan.resolves).toHaveLength(1);
    expect(plan.updates).toHaveLength(0);
  });

  it("fund der aldrig blev alarmeret, løses uden besked", () => {
    const s = stored({ lastAlertedAt: null, lastSeen: minutesAgo(25 * 60) });
    expect(run([s], []).resolves[0].alert).toBeNull();
  });
});

describe("reconcileFindings: outdated_client alarmerer kun når mængden vokser", () => {
  const FP = "outdated_client:o1:below";
  const U = AFFECTED_USERS_KEY;
  const clients = (...list: Array<[string, number]>) =>
    list.map(([client, users]) => ({ client, writes: 19, users }));
  // Detektorens nuværende sample: alle etiketter + brugere i alt
  const foundWith = (
    users: Record<string, number>,
    affected = Object.values(users).reduce((a, b) => a + b, 0),
  ) =>
    detected({
      detector: "outdated_client",
      severity: "warning",
      fingerprint: FP,
      userId: null,
      occurrenceKeys: [],
      sample: {
        clients: clients(...Object.entries(users)),
        clientUsers: users,
        affectedUsers: affected,
      },
    });
  const found = (...list: Array<[string, number]>) =>
    foundWith(Object.fromEntries(list));
  const known = (
    sample: Record<string, unknown>,
    over: Partial<StoredFinding> = {},
  ) =>
    stored({
      detector: "outdated_client",
      severity: "warning",
      fingerprint: FP,
      lastAlertedAt: minutesAgo(25 * 60),
      sample,
      ...over,
    });
  const outdated = new Set<DetectorId>(["outdated_client"]);
  const plan = (s: StoredFinding[], d: DetectedFinding[]) =>
    run(s, d, { ran: outdated });

  it("nyt fund alarmerer og husker mængden", () => {
    const p = plan([], [found(["extension 2.5.2", 1])]);
    expect(p.inserts[0].alert).toBe("new");
    expect(p.inserts[0].finding.sample.alertedSet).toEqual({
      "extension 2.5.2": 1,
      [U]: 1,
    });
    expect(p.inserts[0].alertedSet).toEqual({ "extension 2.5.2": 1, [U]: 1 });
  });

  it("uændret mængde → ingen påmindelse efter REMINDER_AFTER_MS, fundet står åbent", () => {
    const s = known({
      clients: clients(["extension 2.5.2", 1]),
      alertedSet: { "extension 2.5.2": 1, [U]: 1 },
    });
    const p = plan([s], [found(["extension 2.5.2", 1])]);
    expect(p.updates).toHaveLength(1);
    expect(p.updates[0].alert).toBeNull();
    expect(p.updates[0].touchLastSeen).toBe(true);
    expect(p.updates[0].count).toBe(2);
    expect(p.updates[0].sample.alertedSet).toEqual({
      "extension 2.5.2": 1,
      [U]: 1,
    });
    expect(p.resolves).toEqual([]);
  });

  it("fund gemt før alertedSet fandtes: forrige kørsels mængde er grundlaget", () => {
    const s = known({ clients: clients(["extension 2.5.2", 1]) });
    const p = plan([s], [found(["extension 2.5.2", 1])]);
    expect(p.updates[0].alert).toBeNull();
    expect(p.updates[0].sample.alertedSet).toEqual({
      "extension 2.5.2": 1,
      [U]: 1,
    });
  });

  it("en ny klientversion → alarm; den nye mængde bliver grundlaget først ved levering", () => {
    const s = known({
      clients: clients(["extension 2.5.2", 1]),
      alertedSet: { "extension 2.5.2": 1, [U]: 1 },
    });
    const p = plan(
      [s],
      [found(["extension 2.5.2", 1], ["extension 2.5.1", 1])],
    );
    expect(p.updates[0].alert).toBe("reminder");
    // Det nye grundlag følger alarmen (run.ts gemmer det med lastAlertedAt) …
    expect(p.updates[0].alertedSet).toEqual({
      "extension 2.5.2": 1,
      "extension 2.5.1": 1,
      [U]: 2,
    });
    // … mens sample beholder det gamle, til alarmen er leveret
    expect(p.updates[0].sample.alertedSet).toEqual({
      "extension 2.5.2": 1,
      [U]: 1,
    });
  });

  it("en ikke-leveret vækstalarm prøves igen i næste kørsel", () => {
    const s = known({
      clients: clients(["extension 2.5.2", 1]),
      alertedSet: { "extension 2.5.2": 1, [U]: 1 },
    });
    const grown = found(["extension 2.5.2", 1], ["extension 2.5.1", 1]);
    const first = plan([s], [grown]);
    // Discord fejlede: run.ts gemmer sample, men hverken lastAlertedAt eller
    // det nye grundlag
    const again = plan([{ ...s, sample: first.updates[0].sample }], [grown]);
    expect(again.updates[0].alert).toBe("reminder");
  });

  it("flere forskellige brugere i alt → alarm, også når hver etiket stadig har én bruger", () => {
    // Før: én bruger skrev fra både 2.5.2 og 2.5.1
    const one = { "extension 2.5.2": 1, "extension 2.5.1": 1 };
    const s = known({
      clientUsers: one,
      affectedUsers: 1,
      alertedSet: { ...one, [U]: 1 },
    });
    expect(plan([s], [foundWith(one, 1)]).updates[0].alert).toBeNull();
    // Nu: en anden bruger står for 2.5.1
    expect(plan([s], [foundWith(one, 2)]).updates[0].alert).toBe("reminder");
  });

  it("en sjette version uden for de viste fem alarmerer, og byttede pladser gør ikke", () => {
    const six = Object.fromEntries(
      ["2.5.0", "2.4.9", "2.4.8", "2.4.7", "2.4.6", "2.4.5"].map((v) => [
        `extension ${v}`,
        1,
      ]),
    );
    const visible = (users: Record<string, number>) =>
      Object.keys(users)
        .slice(0, 5)
        .map((client) => ({ client, writes: 1, users: 1 }));
    const withAll = (users: Record<string, number>) =>
      detected({
        detector: "outdated_client",
        severity: "warning",
        fingerprint: FP,
        userId: null,
        occurrenceKeys: [],
        sample: {
          clients: visible(users),
          clientUsers: users,
          affectedUsers: 1,
        },
      });
    const { "extension 2.4.5": _sixth, ...firstFive } = six;
    const s = known({
      clientUsers: firstFive,
      affectedUsers: 1,
      alertedSet: { ...firstFive, [U]: 1 },
    });
    expect(plan([s], [withAll(six)]).updates[0].alert).toBe("reminder");

    // Samme seks versioner (grundlaget kender alle seks): ingen alarm, uanset
    // hvilke fem der vises i `clients`
    const all = known({
      clients: visible(six),
      clientUsers: six,
      affectedUsers: 1,
      alertedSet: { ...six, [U]: 1 },
    });
    const { "extension 2.4.6": fifth, ...rest } = six;
    expect(
      plan([all], [withAll({ ...rest, "extension 2.4.6": fifth })]).updates[0]
        .alert,
    ).toBeNull();
  });

  describe("fund gemt før deployet (kun de øverste fem i `clients`)", () => {
    const versions = ["2.5.0", "2.4.9", "2.4.8", "2.4.7", "2.4.6", "2.4.5"];
    const six = Object.fromEntries(versions.map((v) => [`extension ${v}`, 1]));
    const topFive = versions.slice(0, 5).map((v) => ({
      client: `extension ${v}`,
      writes: 19,
      users: 1,
    }));
    // Titlen bærer det samlede antal skrivninger: 5 × 19 = alle fem, mere =
    // der var flere etiketter end de viste
    const legacy = (writes: number) =>
      known(
        { clients: topFive },
        {
          title: `${writes} skrivninger fra klienter under minimumsversionen (24 t): …`,
        },
      );
    const current = (users: Record<string, number>, affected: number) =>
      detected({
        detector: "outdated_client",
        severity: "warning",
        fingerprint: FP,
        userId: null,
        occurrenceKeys: [],
        sample: { clients: [], clientUsers: users, affectedUsers: affected },
      });

    it("titlen viser flere skrivninger end de fem: en sjette version er ikke ny, og den bliver grundlaget", () => {
      const s = legacy(5 * 19 + 7);
      const p = plan([s], [current(six, 1)]);
      expect(p.updates[0].alert).toBeNull();
      // Grundlaget er nu komplet, så næste kørsel heller ikke alarmerer …
      expect(p.updates[0].sample.alertedSet).toEqual({ ...six, [U]: 1 });
      const next = plan(
        [{ ...s, sample: p.updates[0].sample }],
        [current(six, 1)],
      );
      expect(next.updates[0].alert).toBeNull();

      // … men en kendt version med flere brugere er stadig vækst
      expect(
        plan([s], [current({ ...six, "extension 2.5.0": 2 }, 2)]).updates[0]
          .alert,
      ).toBe("reminder");
    });

    it("titlen viser, at de fem var alle: en ny sjette version alarmerer", () => {
      expect(plan([legacy(5 * 19)], [current(six, 1)]).updates[0].alert).toBe(
        "reminder",
      );
    });

    it("komplet liste: brugere i alt er summen, så samme brugere ikke alarmerer", () => {
      const { "extension 2.4.5": _sixth, ...five } = six;
      expect(plan([legacy(5 * 19)], [current(five, 1)]).updates[0].alert).toBe(
        null,
      );
      expect(plan([legacy(5 * 19)], [current(five, 6)]).updates[0].alert).toBe(
        "reminder",
      );
    });
  });

  it("gammelt fund med under fem versioner er komplet: en ny version alarmerer", () => {
    const legacy = known({ clients: clients(["extension 2.5.2", 1]) });
    const grown = detected({
      detector: "outdated_client",
      severity: "warning",
      fingerprint: FP,
      userId: null,
      occurrenceKeys: [],
      sample: {
        clients: [],
        clientUsers: { "extension 2.5.2": 1, "extension 2.5.1": 1 },
        affectedUsers: 1,
      },
    });
    expect(plan([legacy], [grown]).updates[0].alert).toBe("reminder");
  });

  it("flere berørte brugere → alarm, også kort efter forrige alarm", () => {
    const s = known(
      {
        clients: clients(["extension 2.5.2", 1]),
        alertedSet: { "extension 2.5.2": 1, [U]: 1 },
      },
      { lastAlertedAt: minutesAgo(10) },
    );
    expect(plan([s], [found(["extension 2.5.2", 2])]).updates[0].alert).toBe(
      "reminder",
    );
  });

  it("færre klienter end ved alarmen → ingen alarm, og grundlaget bevares", () => {
    const s = known({
      clients: clients(["extension 2.5.2", 2], ["extension 2.5.1", 1]),
      alertedSet: { "extension 2.5.2": 2, "extension 2.5.1": 1, [U]: 3 },
    });
    const shrunk = plan([s], [found(["extension 2.5.2", 1])]);
    expect(shrunk.updates[0].alert).toBeNull();
    expect(shrunk.updates[0].sample.alertedSet).toEqual({
      "extension 2.5.2": 2,
      "extension 2.5.1": 1,
      [U]: 3,
    });
  });

  it("løses stadig, når klienten er væk, med 'løst'-besked", () => {
    const s = known(
      { alertedSet: { "extension 2.5.2": 1, [U]: 1 } },
      { lastSeen: minutesAgo(61) },
    );
    expect(plan([s], []).resolves).toEqual([
      expect.objectContaining({ id: "f1", alert: "resolved" }),
    ]);
  });

  it("andre tilstands-detektorer påminder stadig efter 24 t", () => {
    const s = stored({
      detector: "realtime_down",
      fingerprint: "realtime_down",
      severity: "warning",
      lastAlertedAt: minutesAgo(24 * 60),
      sample: { alertedSet: {} },
    });
    const p = run(
      [s],
      [
        detected({
          detector: "realtime_down",
          fingerprint: "realtime_down",
          severity: "warning",
          occurrenceKeys: [],
        }),
      ],
    );
    expect(p.updates[0].alert).toBe("reminder");
  });
});

describe("alertWho", () => {
  it("viser kun id-præfikser", () => {
    expect(alertWho("abcdefgh-1234", "99887766-5544")).toBe(
      "bruger abcdefgh (org 99887766)",
    );
    expect(alertWho(null, "99887766")).toBeNull();
  });
});

describe("formatAlertDescription", () => {
  const params = {
    kind: "new" as const,
    detector: "duplicate_session" as const,
    severity: "critical" as const,
    title: "1 dobbelt-gemt session",
    who: "Bruger (Eksempel ApS)",
    count: 1,
    firstSeen: new Date("2026-10-03T07:00:00Z"),
    lastSeen: new Date("2026-10-03T07:15:00Z"),
    trail: [
      {
        createdAt: new Date("2026-10-03T07:00:00Z"),
        event: "confirm_stop",
        source: "extension",
        clientHint: "extension/chrome",
        startTime: new Date("2026-10-03T06:00:00Z"),
        versionAfter: 12,
        clientName: "Kunde A",
        clientId: "c-1234567890",
      },
    ],
    adminUrl: "https://app.timetrack.dk/admin/stabilitet",
    userUrl: "https://app.timetrack.dk/admin/users/u1?tab=timerlog",
    runbookUrl:
      "https://github.com/x/y/blob/main/docs/runbooks/timer-fejlsoegning.md#a",
    environment: "https://app.timetrack.dk",
  };

  it("viser tider i dansk tid", () => {
    // 07:00 UTC = 09:00 sommertid
    expect(formatDanishTime(params.firstSeen)).toContain("09.00");
  });

  it("indeholder detektor, hvem, spor og links", () => {
    const text = formatAlertDescription(params);
    expect(text).toContain("KRITISK");
    expect(text).toContain("Bruger (Eksempel ApS)");
    expect(text).toContain("confirm_stop");
    expect(text).toContain("extension/extension/chrome");
    // Review: kundens kunders navne hører ikke hjemme i Discord
    expect(text).not.toContain("Kunde A");
    expect(text).toContain("kunde c-123456");
    expect(text).toContain("tab=timerlog");
    expect(text).toContain("Runbook");
  });

  it("'løst' viser ikke sporet", () => {
    expect(
      formatAlertDescription({ ...params, kind: "resolved" }),
    ).not.toContain("confirm_stop");
  });

  it("holder sig under Discords grænse og beholder links", () => {
    const trail = Array.from({ length: 200 }, () => params.trail[0]);
    const text = formatAlertDescription({ ...params, trail });
    expect(text.length).toBeLessThanOrEqual(DISCORD_DESCRIPTION_LIMIT);
    expect(text).toContain("Runbook");
  });
});

describe("computeWindowStart", () => {
  it("første kørsel: 24 t tilbage", () => {
    expect(computeWindowStart(null, now).toISOString()).toBe(
      "2026-10-02T12:00:00.000Z",
    );
  });

  it("siden forrige kørsel minus 2 min overlap, men mindst 20 min", () => {
    expect(computeWindowStart(minutesAgo(15), now).toISOString()).toBe(
      minutesAgo(20).toISOString(),
    );
    expect(computeWindowStart(minutesAgo(90), now).toISOString()).toBe(
      minutesAgo(92).toISOString(),
    );
  });

  it("højst 24 t, selv efter et langt udfald", () => {
    expect(computeWindowStart(minutesAgo(5 * 24 * 60), now).toISOString()).toBe(
      minutesAgo(24 * 60).toISOString(),
    );
  });
});

describe("isHourlySlot", () => {
  it("kun første kvarter i timen", () => {
    expect(isHourlySlot(new Date("2026-10-03T12:00:30Z"))).toBe(true);
    expect(isHourlySlot(new Date("2026-10-03T12:15:00Z"))).toBe(false);
    expect(isHourlySlot(new Date("2026-10-03T12:45:00Z"))).toBe(false);
  });
});

describe("truncateForDiscord", () => {
  it("lader korte tekster være", () => {
    expect(truncateForDiscord("hej", 10)).toBe("hej");
  });

  it("klipper lange tekster under grænsen med en markør", () => {
    const out = truncateForDiscord("x".repeat(5000), 4000);
    expect(out.length).toBeLessThanOrEqual(4000);
    expect(out.endsWith("…")).toBe(true);
  });
});
