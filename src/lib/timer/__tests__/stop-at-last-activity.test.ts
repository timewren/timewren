import { describe, expect, it } from "vitest";
import { LONG_TIMER_SECONDS } from "../long-timer-reminder";
import {
  bindStop,
  confirmLastActivity,
  decideStopEnd,
  elapsedUntil,
  isStopEndRejected,
  noteServerSync,
  noteServerTimer,
  readSilences,
  type SessionRef,
  SILENCE_STORAGE_KEY,
  type StopRequest,
} from "../stop-at-last-activity";
import { StopEndRejectedError, validateStopEnd } from "../stop-protocol";

const MIN = 60_000;
const HOUR = 60 * MIN;
const START = Date.UTC(2026, 10, 21, 4, 52);
const SESSION = "11111111-1111-4111-8111-111111111111";
const REF = { sessionId: SESSION, startMs: START };
/** Samme session, som en fane eller række uden id kender den */
const LEGACY_REF = { sessionId: null, startMs: START };

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

/** Prod 21/11: start 04:52, sidste synk 04:54, stoppet 55 t senere. */
function runaway() {
  const storage = memoryStorage();
  const lastSync = START + 2 * MIN;
  const now = START + 55 * HOUR;
  // Fanen åbnes: første afstemning ser den gamle lastSyncedAt
  noteServerSync(storage, {
    session: REF,
    isRunning: true,
    lastSyncedAtMs: lastSync,
    nowMs: now - 5 * MIN,
  });
  // Fanens egne heartbeats flytter lastSyncedAt til nu
  noteServerSync(storage, {
    session: REF,
    isRunning: true,
    lastSyncedAtMs: now - 30_000,
    nowMs: now,
  });
  return { storage, lastSync, now };
}

describe("decideStopEnd + noteServerSync", () => {
  it("55 t med sidste synk 2 min efter start → spørg, forvalgt slut ved sidste synk", () => {
    const { storage, lastSync, now } = runaway();
    const decision = decideStopEnd({
      isRunning: true,
      elapsedSeconds: 55 * 3600,
      startMs: START,
      autoPauseAfterMinutes: 120,
      silences: readSilences(storage, REF),
      nowMs: now,
    });
    expect(decision).toEqual({ ask: true, lastActivityMs: lastSync });

    // Serveren regner tiden: slut − start
    const end = validateStopEnd(
      { isRunning: true, startTime: new Date(START), baseSeconds: 0 },
      decision.ask ? decision.lastActivityMs : 0,
      new Date(now),
    );
    expect(end.elapsedSeconds).toBe((lastSync - START) / 1000);
    expect(end.elapsedSeconds / 3600).toBeCloseTo(2 / 60, 6);
  });

  it("nylig synk → intet valg", () => {
    const storage = memoryStorage();
    const now = START + 55 * HOUR;
    noteServerSync(storage, {
      session: REF,
      isRunning: true,
      lastSyncedAtMs: now - 30_000,
      nowMs: now,
    });
    expect(storage.map.size).toBe(0);
    expect(
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, REF),
        nowMs: now,
      }),
    ).toEqual({ ask: false });
  });

  it("autoPauseAfterMinutes null (slået fra) → intet valg", () => {
    const { storage, now } = runaway();
    expect(
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: null,
        silences: readSilences(storage, REF),
        nowMs: now,
      }),
    ).toEqual({ ask: false });
  });

  it("sessionen er ikke længere end LONG_TIMER_SECONDS → intet valg", () => {
    // Stilhed på 3 t inden for sessionen: kun længden afgør
    const now = START + 55 * HOUR;
    const base = {
      isRunning: true,
      startMs: START,
      autoPauseAfterMinutes: 120,
      silences: [{ fromMs: now - 3 * HOUR, untilMs: now }],
      nowMs: now,
    };
    expect(
      decideStopEnd({ ...base, elapsedSeconds: LONG_TIMER_SECONDS }),
    ).toEqual({ ask: false });
    expect(
      decideStopEnd({ ...base, elapsedSeconds: LONG_TIMER_SECONDS + 60 }),
    ).toEqual({ ask: true, lastActivityMs: now - 3 * HOUR });
  });

  it("stilhed under grænsen → intet valg", () => {
    const storage = memoryStorage();
    const now = START + 55 * HOUR;
    noteServerSync(storage, {
      session: REF,
      isRunning: true,
      lastSyncedAtMs: now - 90 * MIN,
      nowMs: now,
    });
    expect(
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, REF),
        nowMs: now,
      }),
    ).toEqual({ ask: false });
  });

  it("en anden session ser ikke sporet, og en pause rydder det", () => {
    const { storage } = runaway();
    expect(
      readSilences(storage, { ...REF, sessionId: "en-anden-session" }),
    ).toEqual([]);
    expect(readSilences(storage, REF)).toHaveLength(1);

    noteServerSync(storage, {
      session: REF,
      isRunning: false,
      lastSyncedAtMs: Date.now(),
      nowMs: Date.now(),
    });
    expect(storage.map.has(SILENCE_STORAGE_KEY)).toBe(false);
  });

  it("den seneste lange stilhed tæller", () => {
    const storage = memoryStorage();
    const first = START + 2 * MIN;
    const second = START + 20 * HOUR;
    const now = START + 55 * HOUR;
    noteServerSync(storage, {
      session: REF,
      isRunning: true,
      lastSyncedAtMs: first,
      nowMs: START + 10 * HOUR,
    });
    noteServerSync(storage, {
      session: REF,
      isRunning: true,
      lastSyncedAtMs: second,
      nowMs: now,
    });
    expect(
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, REF),
        nowMs: now,
      }),
    ).toEqual({ ask: true, lastActivityMs: second });
  });

  describe("aktivitet efter stilheden", () => {
    const lastSync = START + 2 * MIN;
    const now = START + 55 * HOUR;
    const DETAILS = JSON.stringify({ projectId: "p1", description: "" });
    const ask = (storage: ReturnType<typeof memoryStorage>) =>
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, REF),
        nowMs: now,
      });
    // Fanen ser først den gamle synk kl. 04:54
    const observed = () => {
      const storage = memoryStorage();
      noteServerSync(storage, {
        session: REF,
        isRunning: true,
        lastSyncedAtMs: lastSync,
        nowMs: now - 5 * MIN,
        details: DETAILS,
        lastSyncedFrom: "web",
      });
      return storage;
    };

    it("fanens egne heartbeats (web, samme detaljer) beholder tilbuddet", () => {
      const storage = observed();
      noteServerSync(storage, {
        session: REF,
        isRunning: true,
        lastSyncedAtMs: now - 30_000,
        nowMs: now,
        details: DETAILS,
        lastSyncedFrom: "web",
      });
      expect(ask(storage)).toEqual({ ask: true, lastActivityMs: lastSync });
    });

    it("en anden klient ændrer projektet og arbejder videre → intet tilbud om 04:54", () => {
      const storage = observed();
      noteServerSync(storage, {
        session: REF,
        isRunning: true,
        lastSyncedAtMs: now - 2 * MIN,
        nowMs: now - MIN,
        details: JSON.stringify({ projectId: "p2", description: "" }),
        lastSyncedFrom: "web",
      });
      expect(ask(storage)).toEqual({ ask: false });
    });

    it("en skrivning fra desktop efter stilheden → intet tilbud", () => {
      const storage = observed();
      noteServerSync(storage, {
        session: REF,
        isRunning: true,
        lastSyncedAtMs: now - 2 * MIN,
        nowMs: now,
        details: DETAILS,
        lastSyncedFrom: "desktop",
      });
      expect(ask(storage)).toEqual({ ask: false });
    });

    it("desktop skrev sidst FØR stilheden (selve 04:54) → tilbuddet står", () => {
      const storage = observed();
      noteServerSync(storage, {
        session: REF,
        isRunning: true,
        lastSyncedAtMs: lastSync,
        nowMs: now,
        details: DETAILS,
        lastSyncedFrom: "desktop",
      });
      expect(ask(storage)).toEqual({ ask: true, lastActivityMs: lastSync });
    });
  });

  describe("fanen har holdt timeren i live efter stilheden", () => {
    // Startet på mobilen kl. 08:00, sidst skrevet 08:02; webfanen åbnes 11:00
    const lastSync = START + 2 * MIN;
    const opened = START + 3 * HOUR;
    const server = (syncedAtMs: number) => ({
      sessionId: SESSION,
      startTime: new Date(START).toISOString(),
      isRunning: true,
      lastSyncedAt: new Date(syncedAtMs).toISOString(),
      lastSyncedFrom: "web",
      clientId: "kunde",
    });
    /** Fanen åbnes og sender heartbeats hvert 30. sekund i `ms` */
    const aliveFor = (ms: number) => {
      const storage = memoryStorage();
      noteServerTimer(storage, server(lastSync), opened);
      for (let t = opened + 30_000; t <= opened + ms; t += 30_000) {
        noteServerTimer(storage, server(t), t);
      }
      return storage;
    };
    const ask = (storage: ReturnType<typeof memoryStorage>, nowMs: number) =>
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 11 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, REF),
        nowMs,
      });

    it("8 timers heartbeats: intet tilbud, og stoppets kontrol afviser 08:02", () => {
      const now = opened + 8 * HOUR;
      const storage = aliveFor(8 * HOUR);
      expect(ask(storage, now)).toEqual({ ask: false });
      expect(confirmLastActivity(storage, server(now), lastSync, now)).toBe(
        false,
      );
    });

    it("grænsen er 15 minutters livstegn", () => {
      expect(ask(aliveFor(15 * MIN), opened + 15 * MIN)).toEqual({
        ask: true,
        lastActivityMs: lastSync,
      });
      expect(
        ask(aliveFor(15 * MIN + 30_000), opened + 15 * MIN + 30_000),
      ).toEqual({ ask: false });
    });

    it("livstegn, der først ses ved stoppet, fanges af den friske læsning", () => {
      const storage = aliveFor(MIN);
      const now = opened + 8 * HOUR;
      expect(confirmLastActivity(storage, server(now), lastSync, now)).toBe(
        false,
      );
    });

    it("en ny lang stilhed efter livstegnene tilbydes med sit eget tidspunkt", () => {
      const storage = aliveFor(HOUR);
      const now = opened + 9 * HOUR;
      noteServerTimer(storage, server(opened + HOUR), now);
      expect(ask(storage, now)).toEqual({
        ask: true,
        lastActivityMs: opened + HOUR,
      });
    });
  });

  it("fanens tid er klippet ved 24 t: en 55 t gammel synk tilbydes stadig", () => {
    const { storage, lastSync, now } = runaway();
    expect(
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 24 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, REF),
        nowMs: now,
      }),
    ).toEqual({ ask: true, lastActivityMs: lastSync });
  });

  it("en genoptagelse i samme session: tiden før den foreslås ikke", () => {
    const { storage, now } = runaway();
    const resumedAt = START + 40 * HOUR;
    noteServerSync(storage, {
      session: { sessionId: SESSION, startMs: resumedAt },
      isRunning: true,
      lastSyncedAtMs: now - 30_000,
      nowMs: now,
    });
    expect(readSilences(storage, REF)).toEqual([]);
  });

  it("en kørende række fra før sessions-id'er får også tilbuddet", () => {
    const storage = memoryStorage();
    const lastSync = START + 2 * MIN;
    const now = START + 55 * HOUR;
    noteServerSync(storage, {
      session: LEGACY_REF,
      isRunning: true,
      lastSyncedAtMs: lastSync,
      nowMs: now - 5 * MIN,
    });
    noteServerSync(storage, {
      session: LEGACY_REF,
      isRunning: true,
      lastSyncedAtMs: now - 30_000,
      nowMs: now,
    });
    expect(
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, LEGACY_REF),
        nowMs: now,
      }),
    ).toEqual({ ask: true, lastActivityMs: lastSync });
  });

  describe("rækken uden id får et dovent id", () => {
    const lastSync = START + 2 * MIN;
    const now = START + 55 * HOUR;
    const legacyServer = {
      sessionId: null,
      startTime: new Date(START).toISOString(),
      isRunning: true,
      lastSyncedAt: new Date(lastSync).toISOString(),
      lastSyncedFrom: "web",
      clientId: "kunde",
    };
    const ask = (
      storage: ReturnType<typeof memoryStorage>,
      session: SessionRef = REF,
    ) =>
      decideStopEnd({
        isRunning: true,
        elapsedSeconds: 55 * 3600,
        startMs: START,
        autoPauseAfterMinutes: 120,
        silences: readSilences(storage, session),
        nowMs: now,
      });

    it("serveren har givet rækken et id, som fanen ikke kender: begge finder sporet", () => {
      const storage = memoryStorage();
      // Første læsning ser id'et og den gamle synk; fanen er stadig uden id
      noteServerTimer(storage, { ...legacyServer, sessionId: SESSION }, now);
      const expected = { ask: true, lastActivityMs: lastSync };
      expect(ask(storage, LEGACY_REF)).toEqual(expected);
      expect(ask(storage, REF)).toEqual(expected);
    });

    it("fanen lærer id'et før næste afstemning: sporet uden id findes stadig", () => {
      const storage = memoryStorage();
      noteServerTimer(storage, legacyServer, now - 5 * MIN);
      expect(ask(storage, REF)).toEqual({
        ask: true,
        lastActivityMs: lastSync,
      });
    });

    it("afstemningen ser id'et før heartbeatets svar: samme start flytter sporet", () => {
      const storage = memoryStorage();
      noteServerTimer(storage, legacyServer, now - 5 * MIN);
      noteServerTimer(
        storage,
        {
          ...legacyServer,
          sessionId: SESSION,
          lastSyncedAt: new Date(now - 30_000).toISOString(),
        },
        now,
      );
      expect(ask(storage)).toEqual({
        ask: true,
        lastActivityMs: lastSync,
      });
    });

    it("en anden start er en anden række: sporet flyttes ikke", () => {
      const storage = memoryStorage();
      noteServerTimer(storage, legacyServer, now - 5 * MIN);
      noteServerTimer(
        storage,
        {
          ...legacyServer,
          sessionId: SESSION,
          startTime: new Date(now - MIN).toISOString(),
          lastSyncedAt: new Date(now - 30_000).toISOString(),
        },
        now,
      );
      expect(ask(storage)).toEqual({ ask: false });
    });
  });
});

describe("confirmLastActivity (stoppets friske læsning)", () => {
  const lastSync = START + 2 * MIN;
  const now = START + 55 * HOUR;
  const server = {
    sessionId: SESSION,
    startTime: new Date(START).toISOString(),
    isRunning: true,
    lastSyncedAt: new Date(now - 30_000).toISOString(),
    lastSyncedFrom: "web",
    clientId: "kunde",
    projectId: null,
  };
  function observed() {
    const storage = memoryStorage();
    noteServerTimer(
      storage,
      { ...server, lastSyncedAt: new Date(lastSync).toISOString() },
      now - 5 * MIN,
    );
    return storage;
  }

  it("intet nyt siden sporet → tidspunktet står", () => {
    expect(confirmLastActivity(observed(), server, lastSync, now)).toBe(true);
  });

  it("projektskift på samme session (også fra web) → afvist", () => {
    expect(
      confirmLastActivity(
        observed(),
        { ...server, projectId: "andet-projekt" },
        lastSync,
        now,
      ),
    ).toBe(false);
  });

  it("skrivning fra desktop efter stilheden → afvist", () => {
    expect(
      confirmLastActivity(
        observed(),
        { ...server, lastSyncedFrom: "desktop" },
        lastSync,
        now,
      ),
    ).toBe(false);
  });

  it("en anden session, et stop i gang eller en timer der ikke kører → afvist", () => {
    expect(
      confirmLastActivity(
        observed(),
        {
          ...server,
          sessionId: "22222222-2222-4222-8222-222222222222",
        },
        lastSync,
        now,
      ),
    ).toBe(false);
    expect(
      confirmLastActivity(
        observed(),
        { ...server, intent: "stopping" },
        lastSync,
        now,
      ),
    ).toBe(false);
    expect(
      confirmLastActivity(
        observed(),
        { ...server, isRunning: false },
        lastSync,
        now,
      ),
    ).toBe(false);
    expect(confirmLastActivity(null, server, lastSync, now)).toBe(false);
  });
});

describe("validateStopEnd", () => {
  const now = new Date(START + 55 * HOUR);
  const running = {
    isRunning: true,
    startTime: new Date(START),
    baseSeconds: 0,
  };

  it("afviser før start og i fremtiden", () => {
    expect(() => validateStopEnd(running, START - 1, now)).toThrow(
      StopEndRejectedError,
    );
    expect(() => validateStopEnd(running, now.getTime() + 1, now)).toThrow(
      StopEndRejectedError,
    );
  });

  it("afviser før seneste genoptagelse og på en timer, der ikke kører", () => {
    const resumed = {
      isRunning: true,
      startTime: new Date(START + HOUR),
      baseSeconds: 1800,
    };
    expect(() => validateStopEnd(resumed, START + 40 * MIN, now)).toThrow(
      StopEndRejectedError,
    );
    expect(validateStopEnd(resumed, START + HOUR + 10 * MIN, now)).toEqual({
      endAt: new Date(START + HOUR + 10 * MIN),
      elapsedSeconds: 1800 + 600,
    });
    expect(() =>
      validateStopEnd(
        { isRunning: false, startTime: null, baseSeconds: 3600 },
        START,
        now,
      ),
    ).toThrow(StopEndRejectedError);
  });
});

describe("isStopEndRejected", () => {
  it("genkender kun appCode STOP_END_REJECTED", () => {
    expect(isStopEndRejected({ data: { appCode: "STOP_END_REJECTED" } })).toBe(
      true,
    );
    expect(isStopEndRejected({ data: { code: "BAD_REQUEST" } })).toBe(false);
    expect(isStopEndRejected(new Error("x"))).toBe(false);
  });
});

describe("bindStop (claimet rammer kun den stoppede session)", () => {
  const B = "22222222-2222-4222-8222-222222222222";
  const OP = "33333333-3333-4333-8333-333333333333";
  const LATER = START + 55 * HOUR;
  const iso = (ms: number) => new Date(ms).toISOString();
  /** A: en ældre række uden id og uden startnøgle */
  const legacyA: StopRequest = {
    sessionId: null,
    timerKey: "fane-a",
    startTime: START,
    startOpId: null,
  };
  const row = { isRunning: true, sessionId: B, startTime: iso(LATER) };

  it("med id bindes til det, uanset hvad serveren står med", () => {
    const a = { ...legacyA, sessionId: SESSION };
    expect(bindStop(a, a, row)).toEqual({ sessionId: SESSION });
    expect(bindStop(a, a, undefined)).toEqual({ sessionId: SESSION });
    expect(bindStop(a, { ...a, sessionId: B }, row)).toBeNull();
  });

  it("med startnøgle finder serveren sessionen; et id lært undervejs bruges ikke", () => {
    const a = { ...legacyA, startOpId: OP };
    expect(bindStop(a, a, row)).toEqual({ sessionOpId: OP });
    // Afstemningen tog B for vores egen start (±1 s) efter klikket
    expect(bindStop(a, { ...a, sessionId: B }, row)).toEqual({
      sessionOpId: OP,
    });
  });

  it("uden begge: en kørende B er ikke vores, heller ikke 500 ms efter A", () => {
    expect(bindStop(legacyA, legacyA, row)).toBeNull();
    const near = { ...row, startTime: iso(START + 500) };
    expect(bindStop(legacyA, legacyA, near)).toBeNull();
    expect(bindStop(legacyA, { ...legacyA, sessionId: B }, near)).toBeNull();
  });

  it("uden begge: en pauset B er ikke vores", () => {
    expect(
      bindStop(legacyA, legacyA, {
        isRunning: false,
        sessionId: B,
        startTime: null,
      }),
    ).toBeNull();
  });

  it("uden begge: en fejlet læsning beviser intet", () => {
    expect(bindStop(legacyA, legacyA, undefined)).toBeNull();
  });

  it("samme række med dovent id claimes med rækkens id", () => {
    const own = { isRunning: true, sessionId: SESSION, startTime: iso(START) };
    expect(bindStop(legacyA, legacyA, own)).toEqual({ sessionId: SESSION });
    expect(bindStop(legacyA, { ...legacyA, sessionId: SESSION }, own)).toEqual({
      sessionId: SESSION,
    });
  });

  it("en række uden id er fra før id'erne: kun en kørende med en anden start afvises", () => {
    const old = { isRunning: true, sessionId: null, startTime: iso(START) };
    expect(bindStop(legacyA, legacyA, old)).toEqual({});
    expect(
      bindStop(legacyA, legacyA, { ...old, startTime: iso(LATER) }),
    ).toBeNull();
    expect(
      bindStop(legacyA, legacyA, { ...old, isRunning: false, startTime: null }),
    ).toEqual({});
  });

  it("fanen har skiftet timer (ny timerKey) → intet claim", () => {
    const own = { isRunning: true, sessionId: SESSION, startTime: iso(START) };
    expect(
      bindStop(legacyA, { sessionId: SESSION, timerKey: "fane-b" }, own),
    ).toBeNull();
  });
});

describe("elapsedUntil", () => {
  it("regner som serveren: tiden før segmentet plus segmentet frem til slut", () => {
    const local = { startTime: START, baseTime: 1800 };
    const end = START + 10 * MIN + 400;
    expect(elapsedUntil(local, end)).toBe(1800 + 600);
    expect(elapsedUntil(local, end)).toBe(
      validateStopEnd(
        { isRunning: true, startTime: new Date(START), baseSeconds: 1800 },
        end,
        new Date(START + 55 * HOUR),
      ).elapsedSeconds,
    );
  });
});
