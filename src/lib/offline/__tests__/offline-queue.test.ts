import { describe, expect, it, vi } from "vitest";
import {
  afterFailure,
  type CreateEntryInput,
  classifyError,
  clipEntry,
  discardUnsendable,
  enqueueOp,
  gotNoServerReply,
  isAwaitingFirstReply,
  isNetworkError,
  isStuck,
  nextRunnable,
  type QueueItem,
  type QueueOp,
  queueStatus,
  retryNow,
  type TimerStatePayload,
} from "../queue";
import {
  drainQueue,
  type QueueStoreLike,
  type ReplayApi,
  type ServerTimer,
} from "../replay";

// =============================================
// Fake server med samme semantik som de rigtige procedurer:
// - sync med clientOpId: lander kun på en række der ikke kører; samme nøgle
//   to gange = én effekt (lastClientOpId)
// - claimForStop/confirmStop: version- og intent-predikater
// - time.create: unik clientEntryId → gentagelse returnerer eksisterende
// =============================================

const T0 = Date.UTC(2026, 9, 1, 8, 0, 0); // 10:00 dansk tid
const MIN = 60_000;
const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface Row {
  isRunning: boolean;
  startTime: number | null;
  elapsedSeconds: number;
  baseSeconds: number;
  version: number;
  intent: string | null;
  intentFrom: string | null;
  lastClientOpId: string | null;
  /** Server-udstedt session (timer-sessioner); null på en ryddet række. */
  sessionId: string | null;
}

class FakeServer {
  row: Row = {
    isRunning: false,
    startTime: null,
    elapsedSeconds: 0,
    baseSeconds: 0,
    version: 0,
    intent: null,
    intentFrom: null,
    lastClientOpId: null,
    sessionId: null,
  };
  entries: CreateEntryInput[] = [];
  calls: string[] = [];
  /** Sessionen claim/confirm blev sendt for (#1333). */
  claimSessionIds: (string | undefined)[] = [];
  confirmSessionIds: (string | undefined)[] = [];
  confirmStopIds: (string | undefined)[] = [];
  /** Id, serveren udsteder til næste claim (#1340); null: ældre server. */
  nextStopId: string | null = null;
  stopId: string | null = null;
  /** Metoder hvis NÆSTE kald skal lykkes på serveren men miste svaret. */
  loseResponse = new Set<keyof ReplayApi>();
  /** Metoder hvis næste kald fejler før serveren nås. */
  failBefore = new Set<keyof ReplayApi>();
  /**
   * Serverens genopstandelses-guard: starten ligger inde i en allerede gemt
   * post (sessionen er stoppet og gemt et andet sted).
   */
  staleStart = false;
  /** Pauset, ugemt tid på serveren: en ny start afvises (refusePaused). */
  pausedSession = false;
  /** Id, serveren udsteder til næste nye start (null: ingen sessioner). */
  nextSessionId: string | null = null;
  /** Sker på serveren lige før næste createEntry (en anden klient). */
  beforeCreate: (() => void) | null = null;

  /** En anden webfane starter B og claimer den for stop. */
  startAndClaimElsewhere(at: number, sessionId: string) {
    this.startElsewhere(at, sessionId);
    this.row = {
      ...this.row,
      intent: "stopping",
      intentFrom: "web",
      version: this.row.version + 1,
    };
  }

  /** En anden enhed starter en timer (online, uden kø). */
  startElsewhere(at: number, sessionId: string | null = null) {
    this.row = {
      ...this.row,
      isRunning: true,
      startTime: at,
      sessionId,
      version: this.row.version + 1,
    };
  }

  /** En anden enhed stopper og gemmer timeren. */
  stopElsewhere() {
    this.row = {
      ...this.row,
      isRunning: false,
      startTime: null,
      elapsedSeconds: 0,
      baseSeconds: 0,
      intent: null,
      intentFrom: null,
      sessionId: null,
      version: this.row.version + 2,
    };
  }

  private wrap<K extends keyof ReplayApi>(name: K, impl: ReplayApi[K]) {
    return (async (...args: unknown[]) => {
      this.calls.push(name);
      if (this.failBefore.delete(name)) throw new TypeError("Failed to fetch");
      const result = await (impl as (...a: unknown[]) => Promise<unknown>)(
        ...args,
      );
      if (this.loseResponse.delete(name))
        throw new TypeError("Failed to fetch");
      return result;
    }) as ReplayApi[K];
  }

  api: ReplayApi = {
    syncStart: this.wrap("syncStart", async (p) => {
      if (this.pausedSession) {
        return {
          success: false,
          reason: "paused_session",
          version: this.row.version,
          paused: {
            sessionId: SESSION_B,
            seconds: 7_200,
            projectId: null,
            clientId: null,
            taskId: null,
            description: "Pauset",
          },
        };
      }
      if (this.staleStart && !this.row.isRunning) {
        return {
          success: false,
          reason: "stale_start",
          version: this.row.version,
        };
      }
      if (this.row.lastClientOpId === p.clientOpId) {
        return {
          success: true,
          version: this.row.version,
          deduplicated: true,
          startTime: this.row.startTime
            ? new Date(this.row.startTime).toISOString()
            : null,
        };
      }
      if (this.row.isRunning || this.row.intent === "stopping") {
        return {
          success: false,
          reason: "already_running",
          version: this.row.version,
          runningStartTime: this.row.startTime
            ? new Date(this.row.startTime).toISOString()
            : null,
        };
      }
      this.row = {
        ...this.row,
        isRunning: true,
        startTime: p.startTime,
        elapsedSeconds: p.elapsedSeconds,
        baseSeconds: p.baseSeconds,
        version: this.row.version + 1,
        lastClientOpId: p.clientOpId,
        sessionId: this.nextSessionId,
      };
      return {
        success: true,
        version: this.row.version,
        sessionId: this.row.sessionId,
      };
    }),
    syncState: this.wrap("syncState", async (p) => {
      if (this.row.sessionId !== p.sessionId)
        return { success: false, reason: "session_mismatch" };
      if (p.isAdoption && !this.row.isRunning)
        return { success: false, reason: "adoption_stale" };
      this.row = {
        ...this.row,
        isRunning: p.isRunning,
        startTime: p.startTime,
        elapsedSeconds: p.elapsedSeconds,
        baseSeconds: p.baseSeconds,
        version: this.row.version + 1,
      };
      return { success: true, version: this.row.version };
    }),
    getTimerState: this.wrap(
      "getTimerState",
      async (): Promise<ServerTimer> => ({
        isRunning: this.row.isRunning,
        startTime: this.row.startTime
          ? new Date(this.row.startTime).toISOString()
          : null,
        elapsedSeconds: this.row.elapsedSeconds,
        baseSeconds: this.row.baseSeconds,
        version: this.row.version,
        intent: this.row.intent,
        intentFrom: this.row.intentFrom,
        sessionId: this.row.sessionId,
      }),
    ),
    claimForStop: this.wrap(
      "claimForStop",
      async (expectedVersion, sessionId) => {
        this.claimSessionIds.push(sessionId);
        // Som serveren: med et sessionId lander claimet kun på netop den.
        if (sessionId !== undefined && this.row.sessionId !== sessionId) {
          return {
            success: false,
            reason: "session_mismatch",
            version: this.row.version,
          };
        }
        if (
          this.row.version !== expectedVersion ||
          this.row.intent === "stopping"
        ) {
          return {
            success: false,
            reason:
              this.row.intent === "stopping"
                ? "already_stopping"
                : "version_mismatch",
            version: this.row.version,
          };
        }
        this.row = {
          ...this.row,
          intent: "stopping",
          intentFrom: "web",
          version: this.row.version + 1,
        };
        this.stopId = this.nextStopId;
        return {
          success: true,
          version: this.row.version,
          stopId: this.stopId ?? undefined,
        };
      },
    ),
    confirmStop: this.wrap(
      "confirmStop",
      async (version, sessionId, stopId) => {
        this.confirmSessionIds.push(sessionId);
        this.confirmStopIds.push(stopId);
        if (sessionId !== undefined && this.row.sessionId !== sessionId) {
          return { success: false, reason: "session_mismatch" };
        }
        if (this.row.intent !== "stopping") {
          return { success: false, reason: "not_stopping" };
        }
        if (stopId !== undefined && this.stopId !== stopId) {
          return { success: false, reason: "stop_mismatch" };
        }
        if (stopId === undefined && this.row.version !== version) {
          return {
            success: false,
            reason: "version_mismatch",
            version: this.row.version,
          };
        }
        this.row = {
          ...this.row,
          isRunning: false,
          startTime: null,
          elapsedSeconds: 0,
          baseSeconds: 0,
          intent: null,
          intentFrom: null,
          sessionId: null,
          version: this.row.version + 1,
        };
        return { success: true, version: this.row.version };
      },
    ),
    cancelStop: this.wrap("cancelStop", async (_version, sessionId) => {
      if (this.row.intent !== "stopping" || this.row.intentFrom !== "web") {
        return { success: false, reason: "not_owned" };
      }
      if (this.row.sessionId !== sessionId) {
        return { success: false, reason: "session_mismatch" };
      }
      if (this.entries.some((e) => e.timerSessionId === sessionId)) {
        return { success: false, reason: "already_saved" };
      }
      this.row = {
        ...this.row,
        intent: null,
        intentFrom: null,
        version: this.row.version + 1,
      };
      return { success: true, version: this.row.version };
    }),
    createEntry: this.wrap("createEntry", async (entry) => {
      this.beforeCreate?.();
      this.beforeCreate = null;
      // Som time.create: samme nøgle eller samme timer-session = én post.
      const existing = this.entries.find(
        (e) =>
          (e.clientEntryId && e.clientEntryId === entry.clientEntryId) ||
          (e.timerSessionId && e.timerSessionId === entry.timerSessionId),
      );
      if (existing) return { ...existing, deduplicated: true };
      this.entries.push(entry);
      return { ...entry, deduplicated: false };
    }),
  };
}

class MemoryStore implements QueueStoreLike {
  items: QueueItem[] = [];
  inFlight: string | null = null;
  getItems = () => this.items;
  setItems = (items: QueueItem[]) => {
    this.items = items;
  };
  setInFlight = (opId: string | null) => {
    this.inFlight = opId;
  };
  add(op: QueueOp, now = T0) {
    this.items = enqueueOp(this.items, op, now, this.inFlight);
  }
}

function entry(overrides: Partial<CreateEntryInput> = {}): CreateEntryInput {
  return {
    description: "Support",
    date: "2026-10-01",
    hours: 1,
    startTime: new Date(T0).toISOString(),
    endTime: new Date(T0 + 60 * MIN).toISOString(),
    fromTimer: true,
    ...overrides,
  };
}

function startOp(opId: string, sessionStart = T0): QueueOp {
  return {
    kind: "timer.start",
    opId,
    payload: {
      startTime: sessionStart,
      sessionStartTime: sessionStart,
      elapsedSeconds: 0,
      baseSeconds: 0,
      projectId: null,
      clientId: null,
      taskId: null,
      description: "Support",
    },
  };
}

function stopOp(
  opId: string,
  opts: Partial<Extract<QueueOp, { kind: "timer.stop" }>> = {},
): QueueOp {
  return {
    kind: "timer.stop",
    opId,
    sessionStartTime: T0,
    serverStartTime: T0,
    knownVersion: null,
    serverKnown: true,
    entry: entry(),
    ...opts,
  };
}

const later = () => T0 + 24 * 60 * MIN; // ingen backoff i vejen

// =============================================
// Rækkefølge
// =============================================
describe("offline-kø: rækkefølge", () => {
  it("afspiller start → stop → oprettelse i den rækkefølge de skete", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    // Starten er undervejs, da stoppet lægges i køen → ingen komprimering.
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;
    store.add({
      kind: "time.create",
      opId: "33333333-3333-4333-8333-333333333333",
      entry: entry({ description: "Manuel" }),
    });

    const result = await drainQueue(store, server.api, later);

    expect(result.succeeded).toBe(3);
    expect(server.calls).toEqual([
      "syncStart",
      "getTimerState",
      "claimForStop",
      "createEntry",
      "confirmStop",
      "createEntry",
    ]);
    expect(server.entries.map((e) => e.description)).toEqual([
      "Support",
      "Manuel",
    ]);
    expect(server.row.isRunning).toBe(false);
    expect(store.items).toEqual([]);
  });

  it("markerer en afspillet manuel oprettelse, så serveren dropper en forældet aktivitet (#1418)", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add({
      kind: "time.create",
      opId: "33333333-3333-4333-8333-333333333333",
      entry: entry({
        description: "Manuel",
        activityTypeId: "44444444-4444-4444-8444-444444444444",
      }),
    });

    await drainQueue(store, server.api, later);

    expect(server.entries).toHaveLength(1);
    expect(server.entries[0]).toMatchObject({
      offlineReplay: true,
      activityTypeId: "44444444-4444-4444-8444-444444444444",
    });
  });

  it("lader et element i backoff blokere resten (et stop overhaler aldrig sin start)", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;

    server.failBefore.add("syncStart");
    const first = await drainQueue(store, server.api, () => T0);
    expect(first.stopped).toBe(true);
    expect(server.calls).toEqual(["syncStart"]);
    // Starten venter i backoff — stoppet må ikke køre før den.
    expect(nextRunnable(store.items, T0 + 1)).toBeNull();

    const second = await drainQueue(store, server.api, later);
    expect(second.succeeded).toBe(2);
    expect(server.entries).toHaveLength(1);
    expect(server.row.isRunning).toBe(false);
  });

  it("komprimerer start + stop af en offline-session til én oprettelse", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", { serverKnown: true }),
    );

    expect(store.items).toHaveLength(1);
    expect(store.items[0]).toMatchObject({
      kind: "timer.stop",
      serverKnown: false,
    });

    await drainQueue(store, server.api, later);
    // Serverens timer røres slet ikke — den kan tilhøre en anden enhed.
    expect(server.calls).toEqual(["createEntry"]);
    expect(server.row.version).toBe(0);
    expect(server.entries).toHaveLength(1);
  });
});

// =============================================
// Idempotens: samme operation to gange = én effekt
// =============================================
describe("offline-kø: idempotens", () => {
  it("samme opId lagt i køen to gange giver ét element", () => {
    const op = stopOp("22222222-2222-4222-8222-222222222222");
    const once = enqueueOp([], op, T0);
    expect(enqueueOp(once, op, T0)).toHaveLength(1);
  });

  it("en start, hvis svar gik tabt, lander kun én gang", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));

    server.loseResponse.add("syncStart");
    await drainQueue(store, server.api, () => T0);
    expect(server.row.version).toBe(1); // serveren nåede at skrive

    const result = await drainQueue(store, server.api, later);
    expect(result.succeeded).toBe(1);
    expect(server.row.version).toBe(1); // genforsøget skrev IKKE igen
    expect(result.events).toEqual([]);
  });

  it("en afspillet start genkendes også efter at timeren er stoppet et andet sted", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    server.loseResponse.add("syncStart");
    await drainQueue(store, server.api, () => T0);

    server.stopElsewhere();
    const versionAfterStop = server.row.version;
    await drainQueue(store, server.api, later);

    // Ingen genoplivning af en stoppet timer.
    expect(server.row.isRunning).toBe(false);
    expect(server.row.version).toBe(versionAfterStop);
  });

  it("et stop, hvis oprettelse mistede svaret, gemmer posten én gang", async () => {
    const server = new FakeServer();
    server.startElsewhere(T0); // vores session kører på serveren
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );

    server.loseResponse.add("createEntry");
    await drainQueue(store, server.api, () => T0);
    expect(server.entries).toHaveLength(1);
    expect(store.items[0]).toMatchObject({ claimedVersion: 2 });

    await drainQueue(store, server.api, later);
    expect(server.entries).toHaveLength(1);
    expect(server.row.isRunning).toBe(false);
    expect(server.row.intent).toBeNull();
    expect(store.items).toEqual([]);
  });

  it("et claimet stop med stop-id gøres færdigt uden at læse rækken, også når versionen er flyttet (#1340)", async () => {
    const STOP = "33333333-3333-4333-8333-333333333333";
    const server = new FakeServer();
    server.nextStopId = STOP;
    server.startElsewhere(T0);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );
    server.failBefore.add("createEntry");
    await drainQueue(store, server.api, () => T0);
    expect(store.items[0]).toMatchObject({ claimedVersion: 2, stopId: STOP });

    server.row = { ...server.row, version: server.row.version + 5 };
    server.calls = [];
    await drainQueue(store, server.api, later);
    expect(server.calls).toEqual(["createEntry", "confirmStop"]);
    expect(server.entries).toMatchObject([{ stopId: STOP }]);
    expect(server.confirmStopIds).toEqual([STOP]);
    expect(server.row.intent).toBeNull();
    expect(store.items).toEqual([]);
  });

  it("et gammelt stop-id bekræfter ikke en anden fanes stop (#1340)", async () => {
    const server = new FakeServer();
    server.nextStopId = "33333333-3333-4333-8333-333333333333";
    server.startElsewhere(T0);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );
    server.failBefore.add("createEntry");
    await drainQueue(store, server.api, () => T0);

    // Claimet er parkeret, og en anden fane har startet og claimet B.
    server.stopElsewhere();
    server.startAndClaimElsewhere(T0, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    server.stopId = "44444444-4444-4444-8444-444444444444";
    await drainQueue(store, server.api, later);
    expect(server.entries).toHaveLength(1);
    expect(server.row.intent).toBe("stopping");
    expect(server.row.isRunning).toBe(true);
  });

  it("et claim, hvis svar gik tabt, gøres færdigt — tiden tabes ikke", async () => {
    const server = new FakeServer();
    server.startElsewhere(T0);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );

    server.loseResponse.add("claimForStop");
    await drainQueue(store, server.api, () => T0);
    expect(server.row.intent).toBe("stopping");
    expect(store.items[0]).toMatchObject({ claiming: true });

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toEqual([]);
    expect(server.entries).toHaveLength(1);
    expect(server.row.isRunning).toBe(false);
    expect(server.row.intent).toBeNull();
  });

  // Et online-stop, hvis claim døde på nettet: vi ved ikke, om det landede.
  describe.each([
    ["kørende", true],
    ["pauset", false],
  ])("online-claimet fik intet svar (%s timer)", (_name, running) => {
    const setup = () => {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      if (!running) {
        server.row = {
          ...server.row,
          isRunning: false,
          startTime: null,
          baseSeconds: 3_600,
          elapsedSeconds: 3_600,
        };
      }
      const claimVersion = server.row.version;
      const store = new MemoryStore();
      const op = stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: claimVersion,
        sessionId: SESSION_A,
        // Fanen adopterede timeren: dens starttid er ikke serverens.
        serverStartTime: running ? T0 - 30 * MIN : null,
        claiming: true,
        lostClaimVersion: claimVersion,
      });
      return { server, store, op, claimVersion };
    };
    const expectOneEntry = (server: FakeServer, store: MemoryStore) => {
      expect(server.entries).toHaveLength(1);
      expect(server.row).toMatchObject({ intent: null, isRunning: false });
      expect(server.row.baseSeconds).toBe(0);
      expect(store.items).toEqual([]);
    };

    it("claimet nåede aldrig frem: én post", async () => {
      const { server, store, op } = setup();
      store.add(op);
      const result = await drainQueue(store, server.api, later);
      expect(result.events).toEqual([]);
      expectOneEntry(server, store);
    });

    it("claimet landede, men svaret gik tabt: én post", async () => {
      const { server, store, op, claimVersion } = setup();
      await server.api.claimForStop(claimVersion, SESSION_A);
      store.add(op);
      const result = await drainQueue(store, server.api, later);
      expect(result.events).toEqual([]);
      expectOneEntry(server, store);
    });

    it("oprydningen har allerede parkeret det som pause: én post", async () => {
      const { server, store, op, claimVersion } = setup();
      await server.api.claimForStop(claimVersion, SESSION_A);
      server.row = {
        ...server.row,
        isRunning: false,
        startTime: null,
        baseSeconds: 3_600,
        elapsedSeconds: 3_600,
        intent: null,
        intentFrom: null,
        version: server.row.version + 1,
      };
      store.add(op);
      const result = await drainQueue(store, server.api, later);
      expect(result.events).toEqual([]);
      expectOneEntry(server, store);
    });
  });

  it("skelner et svar fra serveren fra intet svar", () => {
    const trpc = (message: string, code?: string) =>
      Object.assign(new Error(message), {
        name: "TRPCClientError",
        data: code ? { code } : undefined,
      });
    expect(gotNoServerReply(new TypeError("Failed to fetch"))).toBe(true);
    // En proxy, der svarer HTML, mens serveren genstarter
    expect(gotNoServerReply(trpc("Unexpected token '<'"))).toBe(true);
    expect(gotNoServerReply(trpc("Boom", "INTERNAL_SERVER_ERROR"))).toBe(false);
    expect(gotNoServerReply(new Error("fejl i vores egen kode"))).toBe(false);
  });

  it("en online-start uden nøgle, hvis svar gik tabt, er ingen konflikt", async () => {
    const server = new FakeServer();
    // Den etablerende sync landede (uden clientOpId), men svaret forsvandt,
    // så starten blev lagt i køen med en ny nøgle.
    server.startElsewhere(T0);
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toEqual([]);
    expect(result.establishedSessions).toEqual([T0]);
    expect(server.entries).toHaveLength(0);
  });

  it("en afspilning, hvor rækken nu bærer en anden session, giver ikke dens version videre", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    server.loseResponse.add("syncStart");
    await drainQueue(store, server.api, () => T0);
    // Telefonen stoppede vores session og startede en ny.
    server.stopElsewhere();
    server.startElsewhere(T0 + 30 * MIN);

    const result = await drainQueue(store, server.api, later);
    expect(result.establishedSessions).toEqual([]);
    expect(server.row.startTime).toBe(T0 + 30 * MIN);
  });

  it("en oprettelse bærer altid operationens nøgle som clientEntryId", () => {
    const [item] = enqueueOp(
      [],
      {
        kind: "time.create",
        opId: "33333333-3333-4333-8333-333333333333",
        entry: entry(),
      },
      T0,
    );
    expect(item.kind === "time.create" && item.entry.clientEntryId).toBe(
      "33333333-3333-4333-8333-333333333333",
    );
  });
});

// =============================================
// Konflikter efter timer-sync-arkitekturen
// =============================================
describe("offline-kø: konflikter", () => {
  it("start afvist som allerede gemt (stale_start): sessionen gemmes ikke igen og meldes ikke som en kørende konflikt", async () => {
    const server = new FakeServer();
    server.staleStart = true;
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;

    const result = await drainQueue(store, server.api, later);

    expect(result.events.map((e) => e.type)).not.toContain("start_conflict");
    expect(result.events[0]).toMatchObject({ type: "stopped_elsewhere" });
    expect(server.entries).toHaveLength(0);
    expect(store.items).toEqual([]);
  });

  it("start afvist af en pause på serveren: tiden bliver en post, og pausen røres ikke", async () => {
    const server = new FakeServer();
    server.pausedSession = true;
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    // Stoppet kom til, mens starten var undervejs, så de smelter ikke sammen.
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;
    const before = { ...server.row };

    const result = await drainQueue(store, server.api, later);

    expect(result).toMatchObject({ stopped: false, failed: 0 });
    expect(result.events).toMatchObject([
      {
        type: "start_conflict",
        droppedStops: 0,
        paused: { sessionId: SESSION_B, seconds: 7_200 },
      },
    ]);
    // Hele tiden er gemt som post; der blev ikke claimet noget.
    expect(server.entries).toHaveLength(1);
    expect(server.entries[0].hours).toBe(1);
    expect(server.calls).toEqual(["syncStart", "createEntry"]);
    expect(server.row).toEqual(before);
    expect(store.items).toEqual([]);
  });

  it("timer startet på anden enhed imens: den kørende vinder, vores tid klippes", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;

    // Mens vi var offline, startede telefonen en timer kl. 10:20.
    server.startElsewhere(T0 + 20 * MIN);
    const versionBefore = server.row.version;

    const result = await drainQueue(store, server.api, later);

    expect(result.events).toMatchObject([
      { type: "start_conflict", otherStart: T0 + 20 * MIN, droppedStops: 0 },
    ]);
    // Den anden enheds timer er urørt.
    expect(server.row.isRunning).toBe(true);
    expect(server.row.startTime).toBe(T0 + 20 * MIN);
    expect(server.row.version).toBe(versionBefore);
    // Vores session er gemt — men kun frem til 10:20.
    expect(server.entries).toHaveLength(1);
    expect(server.entries[0]).toMatchObject({
      hours: 0.33,
      endTime: new Date(T0 + 20 * MIN).toISOString(),
    });
  });

  it("anden timer kørte allerede før vores offline-start: intet dobbelt", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;
    server.startElsewhere(T0 - 30 * MIN);

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toMatchObject([
      { type: "start_conflict", droppedStops: 1 },
    ]);
    expect(server.entries).toHaveLength(0);
    expect(store.items).toEqual([]);
  });

  it("vores session stoppet på anden enhed imens: offline-stoppet gemmer ikke igen", async () => {
    const server = new FakeServer();
    server.startElsewhere(T0);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );
    server.stopElsewhere();

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toMatchObject([{ type: "stopped_elsewhere" }]);
    expect(server.entries).toHaveLength(0);
    expect(server.calls).not.toContain("claimForStop");
  });

  it("en ny session på anden enhed er ikke vores: den stoppes ikke", async () => {
    const server = new FakeServer();
    server.startElsewhere(T0);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );
    server.stopElsewhere();
    server.startElsewhere(T0 + 45 * MIN);

    await drainQueue(store, server.api, later);
    expect(server.row.isRunning).toBe(true);
    expect(server.row.intent).toBeNull();
    expect(server.entries).toHaveLength(0);
  });

  it("et offline-stop er bundet til sin session: claim og confirm sender id'et (#1333)", async () => {
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
        sessionId: SESSION_A,
      }),
    );

    await drainQueue(store, server.api, later);
    expect(server.claimSessionIds).toEqual([SESSION_A]);
    expect(server.confirmSessionIds).toEqual([SESSION_A]);
    expect(server.entries).toHaveLength(1);
    expect(server.row.isRunning).toBe(false);
  });

  it("en ny session adopteret før gem bærer samme version: den stoppes ikke (#1333)", async () => {
    // A blev stoppet offline og gemt på en anden enhed; B kører nu. Fanen
    // kom online og adopterede B, så den kendte version er B's.
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.stopElsewhere();
    server.startElsewhere(T0 + 45 * MIN, SESSION_B);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
        sessionId: SESSION_A,
      }),
    );

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toMatchObject([{ type: "stopped_elsewhere" }]);
    expect(server.calls).not.toContain("claimForStop");
    expect(server.row).toMatchObject({
      isRunning: true,
      intent: null,
      sessionId: SESSION_B,
    });
    expect(server.entries).toHaveLength(0);
  });

  it("et stop bag en afspillet start får startens id og bekræfter aldrig en anden fanes stop (#1333)", async () => {
    const server = new FakeServer();
    server.nextSessionId = SESSION_A;
    const store = new MemoryStore();
    // A startes og stoppes offline.
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;

    // Efter genforbindelse claimes A, men posten fejler midlertidigt.
    server.failBefore.add("createEntry");
    await drainQueue(store, server.api, () => T0);
    expect(server.claimSessionIds).toEqual([SESSION_A]);
    expect(store.items).toHaveLength(1);
    expect(store.items[0]).toMatchObject({
      kind: "timer.stop",
      sessionId: SESSION_A,
      claimedVersion: 2,
    });

    // A kasseres; B startes, og en anden webfane claimer B for stop.
    server.stopElsewhere();
    server.startElsewhere(T0 + 45 * MIN, SESSION_B);
    server.row = { ...server.row, intent: "stopping", intentFrom: "web" };

    await drainQueue(store, server.api, later);
    expect(server.calls.filter((c) => c === "confirmStop")).toEqual([]);
    expect(server.row).toMatchObject({
      isRunning: true,
      intent: "stopping",
      sessionId: SESSION_B,
    });
  });

  it("et ældre claimet stop uden id bekræfter ikke en anden sessions stop (#1333)", async () => {
    // Vores claim af A gav version 2; siden er A ryddet, og B er startet og
    // claimet af en anden webfane (en senere version).
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.row = { ...server.row, version: server.row.version + 1 };
    server.stopElsewhere();
    server.startAndClaimElsewhere(T0 + 45 * MIN, SESSION_B);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", { claimedVersion: 2 }),
    );

    await drainQueue(store, server.api, later);
    expect(server.calls).not.toContain("confirmStop");
    expect(server.row).toMatchObject({ intent: "stopping" });
  });

  it("et ældre claimet stop uden id bekræfter med id'et fra rækken, det matchede (#1333)", async () => {
    // A er claimet af køen (svaret kom); elementet har intet id.
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.row = {
      ...server.row,
      intent: "stopping",
      intentFrom: "web",
      version: server.row.version + 1,
    };
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        claimedVersion: server.row.version,
      }),
    );
    // Mens posten gemmes, kasseres A, og en anden webfane claimer B.
    server.beforeCreate = () => {
      server.stopElsewhere();
      server.startAndClaimElsewhere(T0 + 45 * MIN, SESSION_B);
    };

    await drainQueue(store, server.api, later);
    expect(server.confirmSessionIds.every((id) => id === SESSION_A)).toBe(true);
    expect(server.entries).toMatchObject([{ timerSessionId: SESSION_A }]);
    expect(server.row).toMatchObject({
      isRunning: true,
      intent: "stopping",
      sessionId: SESSION_B,
    });
  });

  it("et stop uden id rydder ikke en anden sessions stop efter sit claim (#1333)", async () => {
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
      }),
    );
    server.beforeCreate = () => {
      server.stopElsewhere();
      server.startAndClaimElsewhere(T0 + 45 * MIN, SESSION_B);
    };

    await drainQueue(store, server.api, later);
    expect(server.confirmSessionIds.every((id) => id === SESSION_A)).toBe(true);
    expect(server.row).toMatchObject({
      isRunning: true,
      intent: "stopping",
      sessionId: SESSION_B,
    });
  });

  it("et stop bag en afspillet start gemmes ikke igen, når en anden klient har gemt sessionen (#1333)", async () => {
    const server = new FakeServer();
    server.nextSessionId = SESSION_A;
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;

    // A claimes af køen, men posten fejler midlertidigt.
    server.failBefore.add("createEntry");
    await drainQueue(store, server.api, () => T0);
    expect(store.items).toMatchObject([
      {
        kind: "timer.stop",
        entry: { timerSessionId: SESSION_A },
      },
    ]);

    // En anden klient gemmer A (sin egen nøgle, samme session).
    server.entries.push(
      entry({ clientEntryId: undefined, timerSessionId: SESSION_A }),
    );
    server.stopElsewhere();

    await drainQueue(store, server.api, later);
    expect(store.items).toHaveLength(0);
    expect(server.entries).toHaveLength(1);
  });

  it("et ældre claimet stop uden id gemmer bindingen, før posten sendes (#1333)", async () => {
    // A er claimet af køen (svaret kom); elementet har intet id.
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.row = {
      ...server.row,
      intent: "stopping",
      intentFrom: "web",
      version: server.row.version + 1,
    };
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        claimedVersion: server.row.version,
      }),
    );

    // Posten fejler midlertidigt.
    server.failBefore.add("createEntry");
    await drainQueue(store, server.api, () => T0);
    expect(store.items).toMatchObject([
      {
        kind: "timer.stop",
        sessionId: SESSION_A,
        entry: { timerSessionId: SESSION_A },
      },
    ]);

    // En anden klient gemmer A og rydder rækken inden næste forsøg.
    server.entries.push(
      entry({ clientEntryId: undefined, timerSessionId: SESSION_A }),
    );
    server.stopElsewhere();

    await drainQueue(store, server.api, later);
    expect(store.items).toHaveLength(0);
    expect(server.entries).toHaveLength(1);
  });

  it("et ældre claimet stop uden id binder en pauset A på den claimede version (#1333)", async () => {
    // A er pauset (ingen starttid, opsparet tid) og claimet af køen; elementet
    // har intet id. Rækken står præcis på den claimede version.
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.row = {
      ...server.row,
      isRunning: false,
      startTime: null,
      baseSeconds: 1800,
      intent: "stopping",
      intentFrom: "web",
      version: server.row.version + 2,
    };
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        claimedVersion: server.row.version,
      }),
    );

    // Posten fejler midlertidigt.
    server.failBefore.add("createEntry");
    await drainQueue(store, server.api, () => T0);
    expect(store.items).toMatchObject([
      {
        kind: "timer.stop",
        sessionId: SESSION_A,
        entry: { timerSessionId: SESSION_A },
      },
    ]);

    // En anden klient gemmer A og rydder rækken inden næste forsøg.
    server.entries.push(
      entry({ clientEntryId: undefined, timerSessionId: SESSION_A }),
    );
    server.stopElsewhere();

    await drainQueue(store, server.api, later);
    expect(store.items).toHaveLength(0);
    expect(server.entries).toHaveLength(1);
  });

  it("et stop for en pauset A gemmes, selv om en anden klient har skrevet på A siden (#1333)", async () => {
    // A er pauset, da den stoppes offline. Bagefter ændrer en anden klient
    // beskrivelsen på A, så versionen stiger; A er stadig pauset.
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.row = {
      ...server.row,
      isRunning: false,
      startTime: null,
      baseSeconds: 1800,
      version: server.row.version + 1,
    };
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
        sessionId: SESSION_A,
      }),
    );
    server.row = { ...server.row, version: server.row.version + 1 };

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toEqual([]);
    expect(server.claimSessionIds).toEqual([SESSION_A]);
    expect(server.confirmSessionIds).toEqual([SESSION_A]);
    expect(server.entries).toMatchObject([{ timerSessionId: SESSION_A }]);
    expect(server.row).toMatchObject({ intent: null, sessionId: null });
  });

  it("et stop overtager ikke en anden webfanes claim af en pauset A (#1333)", async () => {
    // Køens claim når aldrig frem. En anden webfane claimer den pausede A og
    // har sin gemmedialog åben: det er dens stop, ikke køens.
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    server.row = {
      ...server.row,
      isRunning: false,
      startTime: null,
      baseSeconds: 1800,
      version: server.row.version + 1,
    };
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        knownVersion: server.row.version,
        sessionId: SESSION_A,
      }),
    );
    server.failBefore.add("claimForStop");
    await drainQueue(store, server.api, () => T0);
    expect(store.items[0]).toMatchObject({ claiming: true });

    server.row = {
      ...server.row,
      intent: "stopping",
      intentFrom: "web",
      version: server.row.version + 1,
    };
    await drainQueue(store, server.api, later);
    expect(server.entries).toEqual([]);
    expect(server.confirmSessionIds).toEqual([]);
    expect(server.row).toMatchObject({
      intent: "stopping",
      sessionId: SESSION_A,
    });
  });

  describe("køens eget claim af en pauset A, hvis svar gik tabt (#1333)", () => {
    const PROJECT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    /** A er pauset på serveren og stoppet offline; claimet lander uden svar. */
    async function loseClaimOfPausedA(sessionId: string | null = SESSION_A) {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      server.row = {
        ...server.row,
        isRunning: false,
        startTime: null,
        elapsedSeconds: 1800,
        baseSeconds: 1800,
        version: server.row.version + 1,
      };
      const store = new MemoryStore();
      store.add(
        stopOp("22222222-2222-4222-8222-222222222222", {
          knownVersion: server.row.version,
          sessionId,
          entry: entry({ projectId: PROJECT }),
        }),
      );
      server.loseResponse.add("claimForStop");
      await drainQueue(store, server.api, () => T0);
      expect(server.row.intent).toBe("stopping");
      expect(store.items[0]).toMatchObject({ claiming: true });

      // Rækken kan også være en anden webfanes stop: køen venter.
      const waiting = await drainQueue(store, server.api, () => T0 + MIN);
      expect(waiting).toMatchObject({ stopped: true, events: [] });
      expect(store.items).toMatchObject([
        { kind: "timer.stop", failed: false },
      ]);
      expect(server.entries).toEqual([]);
      return { server, store };
    }

    /** Cron'en parkerer et stop, ingen har gjort færdigt. */
    function park(server: FakeServer) {
      server.row = {
        ...server.row,
        intent: null,
        intentFrom: null,
        version: server.row.version + 1,
      };
    }

    it.each([
      ["med id", SESSION_A],
      ["uden id", null],
    ])(
      "gemmer brugerens valg, når A er parkeret (%s)",
      async (_, sessionId) => {
        const { server, store } = await loseClaimOfPausedA(sessionId);
        park(server);
        const result = await drainQueue(store, server.api, later);
        expect(result.events).toEqual([]);
        expect(server.entries).toMatchObject([
          { projectId: PROJECT, timerSessionId: SESSION_A },
        ]);
        expect(server.row).toMatchObject({ intent: null, sessionId: null });
        expect(store.items).toEqual([]);
      },
    );

    it("gemmer ikke igen, når den anden webfane har gemt A", async () => {
      const { server, store } = await loseClaimOfPausedA();
      server.entries.push(
        entry({ clientEntryId: undefined, timerSessionId: SESSION_A }),
      );
      server.stopElsewhere();
      const result = await drainQueue(store, server.api, later);
      expect(result.events).toMatchObject([{ type: "stopped_elsewhere" }]);
      expect(server.entries).toHaveLength(1);
      expect(store.items).toEqual([]);
    });

    it("rører ikke B, når B har afløst A", async () => {
      const { server, store } = await loseClaimOfPausedA();
      server.stopElsewhere();
      server.startAndClaimElsewhere(
        T0 + 30 * MIN,
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      );
      const before = server.row;
      await drainQueue(store, server.api, later);
      expect(server.row).toEqual(before);
      expect(server.entries).toEqual([]);
      expect(store.items).toEqual([]);
    });

    /** A genoptages på en anden enhed; med `pausedAfter` pauses den igen. */
    function resume(server: FakeServer, pausedAfter?: number) {
      const { row } = server;
      const seconds = row.baseSeconds + (pausedAfter ?? 0);
      server.row = {
        ...row,
        isRunning: pausedAfter === undefined,
        startTime: pausedAfter === undefined ? T0 + 60 * MIN : null,
        elapsedSeconds: seconds,
        baseSeconds: seconds,
        version: row.version + (pausedAfter === undefined ? 1 : 2),
      };
    }

    it.each([
      ["genoptaget", undefined],
      ["genoptaget og pauset igen", 10],
    ])(
      "lader A og dens tid stå, når den er %s efter parkeringen",
      async (_, pausedAfter) => {
        const { server, store } = await loseClaimOfPausedA();
        park(server);
        resume(server, pausedAfter);
        const before = server.row;
        const result = await drainQueue(store, server.api, later);
        expect(result.events).toMatchObject([{ type: "stop_superseded" }]);
        expect(server.row).toEqual(before);
        expect(server.entries).toEqual([]);
        expect(store.items).toEqual([]);
      },
    );

    it.each([
      ["ikke rørt siden", undefined, 1],
      ["genoptaget", null, 0],
      ["genoptaget og pauset igen", 600, 0],
    ])(
      "afgør en kørende A, der er parkeret og %s, på tiden ved claimet",
      async (_, more, saved) => {
        const server = new FakeServer();
        server.startElsewhere(T0, SESSION_A);
        const store = new MemoryStore();
        store.add(
          stopOp("22222222-2222-4222-8222-222222222222", {
            sessionId: SESSION_A,
          }),
        );
        server.loseResponse.add("claimForStop");
        await drainQueue(store, server.api, () => T0 + 60 * MIN);
        // Cron'en regner tiden frem til claimet, som serveren fik lidt senere.
        server.row = {
          ...server.row,
          isRunning: false,
          startTime: null,
          elapsedSeconds: 3605,
          baseSeconds: 3605,
        };
        park(server);
        if (more !== undefined) resume(server, more ?? undefined);
        const before = server.row;
        const { events } = await drainQueue(store, server.api, later);
        expect(server.entries).toHaveLength(saved);
        if (saved) {
          expect(server.row.sessionId).toBeNull();
        } else {
          expect(events).toMatchObject([{ type: "stop_superseded" }]);
          expect(server.row).toEqual(before);
        }
      },
    );

    it.each([
      ["parkeret igen", false],
      ["genoptaget", true],
    ])(
      "gemmer højst én gang, når både fanens og køens claim mistede svaret (%s)",
      async (_, resumed) => {
        const { server, store } = await loseClaimOfPausedA();
        park(server);
        // Fanens eget claim var det første tabte; køens næste står højere.
        store.items = store.items.map((i) =>
          i.kind === "timer.stop"
            ? { ...i, lostClaimVersion: server.row.version - 2 }
            : i,
        );
        server.loseResponse.add("claimForStop");
        await drainQueue(store, server.api, () => T0 + 60 * MIN);
        expect(server.row.intent).toBe("stopping");
        expect(server.entries).toEqual([]);
        expect(store.items).toHaveLength(1);

        park(server);
        if (resumed) resume(server);
        const before = server.row;
        const { events } = await drainQueue(store, server.api, later);
        expect(store.items).toEqual([]);
        if (resumed) {
          expect(events).toMatchObject([{ type: "stop_superseded" }]);
          expect(server.row).toEqual(before);
          expect(server.entries).toEqual([]);
        } else {
          expect(server.entries).toMatchObject([
            { projectId: PROJECT, timerSessionId: SESSION_A },
          ]);
          expect(server.row.sessionId).toBeNull();
        }
        await drainQueue(store, server.api, () => later() + 60 * MIN);
        expect(server.entries).toHaveLength(resumed ? 0 : 1);
      },
    );

    it("venter ikke på et stop fra extensionen: det gemmer selv tiden", async () => {
      const { server, store } = await loseClaimOfPausedA();
      server.row = { ...server.row, intentFrom: "extension" };
      const before = server.row;
      const result = await drainQueue(store, server.api, later);
      expect(result).toMatchObject({
        stopped: false,
        events: [{ type: "stopped_elsewhere" }],
      });
      expect(server.row).toEqual(before);
      expect(server.entries).toEqual([]);
      expect(store.items).toEqual([]);
    });

    it("venter også, når det første claim først lander efter læsningen", async () => {
      const { server, store } = await loseClaimOfPausedA();
      park(server);
      const read = server.api.getTimerState;
      server.api.getTimerState = async () => {
        const state = await read();
        server.api.getTimerState = read;
        server.row = {
          ...server.row,
          intent: "stopping",
          intentFrom: "web",
          version: server.row.version + 1,
        };
        return state;
      };
      const result = await drainQueue(store, server.api, () => T0 + 60 * MIN);
      expect(result).toMatchObject({ stopped: true, events: [] });
      expect(store.items).toHaveLength(1);
    });
  });

  describe("genoptaget på en anden enhed, før køen har claimet noget", () => {
    /** A er stoppet i fanen efter 30 minutter; `running` er dens stand da. */
    function stopped(running: boolean, lostClaim = false) {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      if (!running) set(server, { pausedAt: 1800 });
      const { version } = server.row;
      const store = new MemoryStore();
      store.add(
        stopOp("22222222-2222-4222-8222-222222222222", {
          sessionId: SESSION_A,
          knownVersion: version,
          serverStartTime: running ? T0 : null,
          claimingFrom: {
            startTime: running ? T0 : null,
            seconds: 1800,
            version,
          },
          ...(lostClaim && { claiming: true, lostClaimVersion: version }),
        }),
      );
      return { server, store };
    }

    function set(
      server: FakeServer,
      to: { pausedAt: number } | { runningFrom: number },
      writes = 1,
    ) {
      const paused = "pausedAt" in to;
      const seconds = paused ? to.pausedAt : 1800;
      server.row = {
        ...server.row,
        isRunning: !paused,
        startTime: paused ? null : to.runningFrom,
        elapsedSeconds: seconds,
        baseSeconds: seconds,
        intent: null,
        intentFrom: null,
        version: server.row.version + writes,
      };
    }

    async function expectKept(server: FakeServer, store: MemoryStore) {
      const before = server.row;
      const { events } = await drainQueue(store, server.api, later);
      expect(events).toMatchObject([{ type: "stop_superseded" }]);
      expect(server.row).toEqual(before);
      expect(server.entries).toEqual([]);
      expect(store.items).toEqual([]);
    }

    async function expectSaved(server: FakeServer, store: MemoryStore) {
      const { events } = await drainQueue(store, server.api, later);
      expect(events).toEqual([]);
      expect(server.entries).toHaveLength(1);
      expect(server.row.sessionId).toBeNull();
      expect(store.items).toEqual([]);
    }

    it.each([
      ["pauset A, som kører igen", false, { runningFrom: T0 + 60 * MIN }],
      ["pauset A, som er pauset igen", false, { pausedAt: 5400 }],
      ["kørende A, som kører igen", true, { runningFrom: T0 + 60 * MIN }],
      ["kørende A, som er pauset igen", true, { pausedAt: 5400 }],
    ])("lader tiden stå på en %s", async (_, running, to) => {
      const { server, store } = stopped(running);
      set(server, to, 2);
      await expectKept(server, store);
    });

    it.each([
      ["kørende", true],
      ["pauset", false],
    ])(
      "fanens tabte claim af en %s A er parkeret: gemmes, men ikke når A er genoptaget",
      async (_, running) => {
        for (const resumed of [false, true]) {
          const { server, store } = stopped(running, true);
          await server.api.claimForStop(server.row.version, SESSION_A);
          set(server, { pausedAt: running ? 1803 : 1800 });
          if (resumed) {
            set(server, { runningFrom: T0 + 60 * MIN });
            await expectKept(server, store);
          } else {
            await expectSaved(server, store);
          }
        }
      },
    );

    it("gemmer en kørende A, som andre kun har sendt heartbeats på", async () => {
      const { server, store } = stopped(true);
      server.row = { ...server.row, version: server.row.version + 9 };
      await expectSaved(server, store);
    });

    it("gemmer, når serveren aldrig har set fanens egen start eller pause", async () => {
      const { server, store } = stopped(true);
      server.row = { ...server.row, startTime: T0 - 5 * MIN };
      await expectSaved(server, store);
    });

    it("gemmer, når serveren selv har pauset den tavse A senere end stoppet", async () => {
      const { server, store } = stopped(true);
      set(server, { pausedAt: 3000 });
      const read = server.api.getTimerState;
      server.api.getTimerState = async () => ({
        ...(await read()),
        lastSyncedFrom: "server_auto_pause",
      });
      await expectSaved(server, store);
    });

    it.each([
      ["afløst i køen", null],
      ["sendt imens", "44444444-4444-4444-8444-444444444444"],
    ])("gemmer et stop efter en offline-pause, der er %s", async (_, sent) => {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      const { version } = server.row;
      const store = new MemoryStore();
      store.add({
        kind: "timer.state",
        opId: "44444444-4444-4444-8444-444444444444",
        sessionId: SESSION_A,
        serverStartTime: T0,
        knownVersion: version,
        payload: {
          isRunning: false,
          startTime: null,
          sessionStartTime: T0,
          baseSeconds: 1800,
          projectId: null,
          clientId: null,
          taskId: null,
          description: "",
          keepDetails: true,
        },
      });
      store.inFlight = sent;
      store.add(
        stopOp("22222222-2222-4222-8222-222222222222", {
          sessionId: SESSION_A,
          knownVersion: version,
          claimingFrom: { startTime: null, seconds: 1800, version },
        }),
      );
      store.inFlight = null;
      expect(store.items).toHaveLength(sent ? 2 : 1);
      await expectSaved(server, store);
    });

    const STATE_ID = "44444444-4444-4444-8444-444444444444";
    const queuedState = (
      knownVersion: number,
      running: { from: number } | null,
    ) => ({
      kind: "timer.state" as const,
      opId: STATE_ID,
      sessionId: SESSION_A,
      serverStartTime: T0,
      knownVersion,
      payload: {
        isRunning: running !== null,
        startTime: running?.from ?? null,
        sessionStartTime: T0,
        baseSeconds: 1800,
        projectId: null,
        clientId: null,
        taskId: null,
        description: "",
        keepDetails: true,
      },
    });
    /**
     * Et stop, der blev lagt i køen, mens `first` var undervejs. Er `first`
     * landet, når serveren selv at pause den tavse timer før stoppet læser den.
     */
    const stopBehind = async (first: QueueOp, server: FakeServer) => {
      const store = new MemoryStore();
      const { version } = server.row;
      store.add(first);
      store.inFlight = first.opId;
      store.add(
        stopOp("22222222-2222-4222-8222-222222222222", {
          sessionId: server.row.sessionId,
          knownVersion: version,
          claimingFrom: { startTime: T0 + 30 * MIN, seconds: 1800, version },
        }),
      );
      store.inFlight = null;
      expect(store.items).toHaveLength(2);

      const read = server.api.getTimerState;
      server.api.getTimerState = async () => {
        const landed = store.items[0]?.kind === "timer.stop";
        if (landed && server.row.isRunning) set(server, { pausedAt: 5400 });
        return {
          ...(await read()),
          ...(landed && { lastSyncedFrom: "server_auto_pause" }),
        };
      };
      await expectSaved(server, store);
    };

    it("gemmer, når serveren pauser den tavse timer, efter at køens start landede", async () => {
      const server = new FakeServer();
      server.nextSessionId = SESSION_A;
      await stopBehind(startOp("11111111-1111-4111-8111-111111111111"), server);
    });

    it("gemmer, når serveren pauser den tavse timer, efter at køens genoptagelse landede", async () => {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      set(server, { pausedAt: 1800 });
      await stopBehind(
        queuedState(server.row.version, { from: T0 + 30 * MIN }),
        server,
      );
    });

    it("et stop, der afløser en køet pause, måles mod rækken før pausen", async () => {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      const { version } = server.row;
      const store = new MemoryStore();
      store.add(queuedState(version, null));
      // Genoptaget et andet sted; fanen når at se versionen før stoppet
      set(server, { runningFrom: T0 + 60 * MIN }, 2);
      store.add(
        stopOp("22222222-2222-4222-8222-222222222222", {
          sessionId: SESSION_A,
          knownVersion: server.row.version,
          serverStartTime: null,
          claimingFrom: {
            startTime: null,
            seconds: 1800,
            version: server.row.version,
          },
        }),
      );
      expect(store.items).toHaveLength(1);
      await expectKept(server, store);
    });

    it("beholder en timer genoptaget et andet sted, før fanen selv genoptog den uden net", async () => {
      const server = new FakeServer();
      server.startElsewhere(T0, SESSION_A);
      const { version } = server.row;
      const store = new MemoryStore();
      store.add(queuedState(version, null));
      store.add({
        ...queuedState(version, { from: T0 + 40 * MIN }),
        opId: "55555555-5555-4555-8555-555555555555",
      });
      set(server, { runningFrom: T0 + 30 * MIN }, 2);
      store.add(
        stopOp("22222222-2222-4222-8222-222222222222", {
          sessionId: SESSION_A,
          knownVersion: version,
          serverStartTime: T0 + 40 * MIN,
          claimingFrom: { startTime: T0 + 40 * MIN, seconds: 1800, version },
        }),
      );
      expect(store.items).toHaveLength(1);
      await expectKept(server, store);
    });

    it("gemmer en timer pauset i fanen, som serveren kun har fået heartbeats på", async () => {
      const { server, store } = stopped(false);
      server.row = {
        ...server.row,
        isRunning: true,
        startTime: T0,
        baseSeconds: 0,
        elapsedSeconds: 0,
        version: server.row.version + 9,
      };
      const [stop] = store.items;
      store.items = [{ ...stop, serverStartTime: T0 } as QueueItem];
      await expectSaved(server, store);
    });
  });

  it("et køelement med id, men uden id på posten, sender posten med id'et (#1333)", async () => {
    // Fra den forrige implementation: sessionId sat, entry.timerSessionId ikke.
    // En anden klient har allerede gemt A og ryddet rækken.
    const server = new FakeServer();
    server.entries.push(
      entry({ clientEntryId: undefined, timerSessionId: SESSION_A }),
    );
    const store = new MemoryStore();
    store.add(
      stopOp("22222222-2222-4222-8222-222222222222", {
        sessionId: SESSION_A,
        claimedVersion: 2,
      }),
    );

    await drainQueue(store, server.api, later);
    expect(store.items).toHaveLength(0);
    expect(server.entries).toHaveLength(1);
  });

  it("en permanent afvist start gør sit stop til en ren oprettelse", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.add(startOp("11111111-1111-4111-8111-111111111111"));
    store.inFlight = "11111111-1111-4111-8111-111111111111";
    store.add(stopOp("22222222-2222-4222-8222-222222222222"));
    store.inFlight = null;
    server.api.syncStart = async () => {
      throw Object.assign(new Error("Projekt ikke fundet"), {
        data: { code: "NOT_FOUND" },
      });
    };

    const result = await drainQueue(store, server.api, later);
    expect(result.events).toMatchObject([{ type: "failed" }]);
    // Stoppet led ikke efter en session, serveren aldrig fik — tiden er gemt.
    expect(server.entries).toHaveLength(1);
    expect(store.items).toHaveLength(1);
    expect(store.items[0]).toMatchObject({ kind: "timer.start", failed: true });
  });
});

// =============================================
// Hjælpere
// =============================================
describe("offline-kø: hjælpere", () => {
  it("klassificerer netværksfejl som forbigående og afvisninger som permanente", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(
      isNetworkError(
        Object.assign(new Error("x"), { data: { code: "BAD_REQUEST" } }),
      ),
    ).toBe(false);
    expect(classifyError(new TypeError("Failed to fetch"))).toBe("transient");
    expect(
      classifyError(
        Object.assign(new Error("låst"), { data: { code: "FORBIDDEN" } }),
      ),
    ).toBe("permanent");
    expect(
      classifyError(
        Object.assign(new Error("udløbet"), { data: { code: "UNAUTHORIZED" } }),
      ),
    ).toBe("transient");
  });

  it("giver backoff efter forbigående fejl og markerer permanente som fejlet", () => {
    const [item] = enqueueOp(
      [],
      { kind: "time.create", opId: "a", entry: entry() },
      T0,
    );
    const transient = afterFailure(item, new TypeError("Failed to fetch"), T0);
    expect(transient).toMatchObject({
      failed: false,
      nextAttemptAt: T0 + 2000,
    });
    const permanent = afterFailure(
      item,
      Object.assign(new Error("nej"), { data: { code: "BAD_REQUEST" } }),
      T0,
    );
    expect(permanent.failed).toBe(true);
  });

  const coded = (code: string) =>
    Object.assign(new Error(code), { data: { code } });
  const queued = () =>
    enqueueOp([], { kind: "time.create", opId: "a", entry: entry() }, T0)[0];

  it("keeps retrying a server error, at most every five minutes", () => {
    let item = queued();
    let now = T0;
    for (let i = 0; i < 20; i++) {
      item = afterFailure(item, coded("INTERNAL_SERVER_ERROR"), now);
      expect(item.failed).toBe(false);
      expect(item.nextAttemptAt - now).toBeLessThanOrEqual(5 * MIN);
      now = item.nextAttemptAt;
    }
    expect(nextRunnable([item], now)).toBe(item);
    // The user can step in once it has failed for an hour
    expect(isStuck(item, T0 + 59 * MIN)).toBe(false);
    expect(isStuck(item, T0 + 60 * MIN)).toBe(true);
  });

  it("asks for a login, and retries at once when it is back", () => {
    const expired = afterFailure(queued(), coded("UNAUTHORIZED"), T0);
    expect(expired).toMatchObject({ failed: false, loginRequired: true });
    const [ready] = retryNow([expired]);
    expect(nextRunnable([ready], T0)).toBe(ready);
    const offline = afterFailure(ready, new TypeError("Failed to fetch"), T0);
    expect(offline.loginRequired).toBe(false);
  });

  it("sends again what an older version gave up on, but not a rejection", () => {
    const { firstFailedAt: _, ...old } = {
      ...queued(),
      failed: true,
      attempts: 8,
      nextAttemptAt: Number.MAX_SAFE_INTEGER,
    } as QueueItem;
    const rejected = { ...old, opId: "b", attempts: 1 };
    const [first, second] = retryNow([old, rejected]);
    expect(first).toMatchObject({ failed: false, nextAttemptAt: 0 });
    expect(second).toBe(rejected);

    let item = queued();
    for (let i = 0; i < 9; i++) item = afterFailure(item, coded("TIMEOUT"), T0);
    item = afterFailure(item, coded("BAD_REQUEST"), T0);
    expect(retryNow([item])[0].failed).toBe(true);
  });

  it("discards what is rejected or stuck, and nothing behind it", () => {
    let items = enqueueOp([], startOp("start"), T0);
    items = enqueueOp(items, stopOp("stop"), T0, "start");
    items = items.map((i) =>
      i.opId === "start" ? afterFailure(i, coded("TIMEOUT"), T0) : i,
    );
    expect(discardUnsendable(items, T0 + MIN)).toEqual(items);
    // The stop saves its own time once its start is gone
    expect(discardUnsendable(items, T0 + 61 * MIN)).toEqual([
      expect.objectContaining({ opId: "stop", serverKnown: false }),
    ]);
  });

  it("klipper en post til et tidspunkt og afviser tomme", () => {
    expect(clipEntry(entry(), T0, T0 + 30 * MIN)).toMatchObject({
      hours: 0.5,
    });
    expect(clipEntry(entry(), T0, T0)).toBeNull();
    expect(clipEntry(entry(), T0, T0 + 120 * MIN)?.hours).toBe(1);
  });

  it("viser status-chippens tilstand", () => {
    const base = { failed: 0, syncing: false, justSynced: false };
    expect(queueStatus({ ...base, online: false, pending: 3 })?.kind).toBe(
      "offlinePending",
    );
    expect(queueStatus({ ...base, online: false, pending: 0 })?.kind).toBe(
      "offline",
    );
    expect(
      queueStatus({ ...base, online: true, pending: 0, justSynced: true })
        ?.kind,
    ).toBe("synced");
    expect(queueStatus({ ...base, online: true, pending: 0 })).toBeNull();
    expect(
      queueStatus({ ...base, online: true, pending: 0, failed: 2 })?.tone,
    ).toBe("error");
    expect(
      queueStatus({ ...base, online: true, pending: 2, stuck: 1 }),
    ).toMatchObject({ kind: "stuck", tone: "error" });
    expect(
      queueStatus({ ...base, online: true, pending: 2, loginRequired: true }),
    ).toMatchObject({ kind: "loginRequired", tone: "error" });
  });
});

// =============================================
// Et gemt stop, hvis bekræftelse ikke fik svar (#1635)
// =============================================
describe("offline queue: a stop that is not confirmed", () => {
  const confirmOp: QueueOp = {
    kind: "timer.confirm",
    opId: "stop-a",
    stopId: "stop-a",
    sessionId: SESSION_A,
    version: 2,
  };
  const coded = (code: string) =>
    Object.assign(new Error(code), { data: { code } });
  /** Drains at `at` against a server whose confirmStop does `answer`. */
  const run = async (
    items: QueueItem[],
    at: number,
    answer: () => Promise<{ success: boolean }>,
  ) => {
    const server = new FakeServer();
    const confirmStop = vi.fn<ReplayApi["confirmStop"]>(answer);
    const result = await drainQueue(
      {
        getItems: () => items,
        setItems: (next) => {
          items = next;
        },
        setInFlight: () => {},
      },
      { ...server.api, confirmStop },
      () => at,
    );
    return { items, result, confirmStop, server };
  };

  it("leaves the first call time to be answered, then sends the same stop", async () => {
    const queued = enqueueOp([], confirmOp, T0);
    expect(isAwaitingFirstReply(queued[0])).toBe(true);
    const early = await run(queued, T0 + 5_000, async () => ({
      success: true,
    }));
    expect(early.confirmStop).not.toHaveBeenCalled();
    const { items, confirmStop } = await run(queued, T0 + 10_000, async () => ({
      success: true,
    }));
    expect(confirmStop.mock.calls).toEqual([[2, SESSION_A, "stop-a"]]);
    expect(items).toEqual([]);
  });

  it("is sent before a timer started after it", async () => {
    const queued = retryNow(
      enqueueOp(enqueueOp([], confirmOp, T0), startOp("start"), T0),
    );
    const blocked = await run(queued, T0, () =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    expect(blocked.server.calls).toEqual([]);
    const { items, server } = await run(queued, T0, async () => ({
      success: true,
    }));
    expect(server.calls).toEqual(["syncStart"]);
    expect(items).toEqual([]);
  });

  it.each([
    ["no answer for days", new TypeError("Failed to fetch"), 48 * 60, 1],
    ["an expired login", coded("UNAUTHORIZED"), 48 * 60, 1],
    ["a server error", coded("INTERNAL_SERVER_ERROR"), 59, 1],
    ["server errors for an hour", coded("INTERNAL_SERVER_ERROR"), 60, 0],
    ["a refusal", coded("FORBIDDEN"), 1, 0],
  ])("after %s", async (_title, error, minutes, left) => {
    const failed = enqueueOp([], confirmOp, T0).map((i) =>
      afterFailure(i, new TypeError("Failed to fetch"), T0),
    );
    const now = T0 + minutes * MIN;
    const { items } = await run(retryNow(failed), now, () =>
      Promise.reject(error),
    );
    expect(items).toHaveLength(left);
    // The time is saved, so there is nothing for the user to discard
    expect(items.some((i) => i.failed || isStuck(i, now))).toBe(false);
  });
});

// =============================================
// Orgskift: elementer afspilles i den org, de blev lagt i køen i
// =============================================
describe("offline-kø: orgskift", () => {
  it("husker den org, elementet blev lagt i køen i", () => {
    const op: QueueOp = {
      kind: "time.create",
      opId: "33333333-3333-4333-8333-333333333333",
      entry: entry(),
    };
    const [item] = enqueueOp([], op, T0, null, "org-a");
    expect(item.orgId).toBe("org-a");
  });

  it("afspiller hvert element med sin egen org", async () => {
    const server = new FakeServer();
    const store = new MemoryStore();
    store.items = enqueueOp(
      enqueueOp(
        [],
        {
          kind: "time.create",
          opId: "44444444-4444-4444-8444-444444444444",
          entry: entry(),
        },
        T0,
        null,
        "org-a",
      ),
      {
        kind: "time.create",
        opId: "55555555-5555-4555-8555-555555555555",
        entry: entry({ description: "Andet" }),
      },
      T0,
      null,
      "org-b",
    );

    const usedOrgs: (string | null | undefined)[] = [];
    const result = await drainQueue(
      store,
      (item) => {
        usedOrgs.push(item.orgId);
        return server.api;
      },
      later,
    );

    expect(result.succeeded).toBe(2);
    expect(result.failed).toBe(0);
    expect(usedOrgs).toEqual(["org-a", "org-b"]);
    expect(store.items).toEqual([]);
  });
});

describe("offline queue: pause and resume", () => {
  const HOUR = 60 * MIN;
  const stateOp = (
    opId: string,
    payload: Partial<TimerStatePayload>,
    over: Partial<Extract<QueueOp, { kind: "timer.state" }>> = {},
  ): QueueOp => ({
    kind: "timer.state",
    opId,
    sessionId: SESSION_A,
    serverStartTime: T0,
    knownVersion: 1,
    ...over,
    payload: {
      isRunning: false,
      startTime: null,
      sessionStartTime: T0,
      baseSeconds: 3600,
      projectId: null,
      clientId: null,
      taskId: null,
      description: "Support",
      keepDetails: true,
      ...payload,
    },
  });
  const running = () => {
    const server = new FakeServer();
    server.startElsewhere(T0, SESSION_A);
    return { server, store: new MemoryStore() };
  };

  it("pauses the session at the time of the pause", async () => {
    const { server, store } = running();
    server.row.version = 9; // heartbeats from another tab since
    store.add(stateOp("p", {}));
    await drainQueue(store, server.api, later);
    expect(server.row).toMatchObject({ isRunning: false, baseSeconds: 3600 });
    expect(store.items).toEqual([]);
  });

  it("sends a pause and the resume after it as one change", async () => {
    const { server, store } = running();
    store.add(stateOp("p", {}));
    store.add(stateOp("r", { isRunning: true, startTime: T0 + 2 * HOUR }));
    expect(store.items).toHaveLength(1);
    await drainQueue(store, server.api, later);
    expect(server.row).toMatchObject({
      isRunning: true,
      startTime: T0 + 2 * HOUR,
      baseSeconds: 3600,
      version: 2,
    });
  });

  it.each([undefined, "claimForStop" as const])(
    "folds a pause into the stop (lost answer: %s)",
    async (lost) => {
      const { server, store } = running();
      store.add(stateOp("p", {}));
      store.add(stateOp("r", { isRunning: true, startTime: T0 + 2 * HOUR }));
      store.add(
        stopOp("s", {
          sessionId: SESSION_A,
          serverStartTime: T0 + 2 * HOUR,
          entry: entry({ hours: 1.5 }),
        }),
      );
      expect(store.items.map((i) => i.opId)).toEqual(["s"]);
      if (lost) server.loseResponse.add(lost);
      await drainQueue(store, server.api, later);
      await drainQueue(store, server.api, () => later() + HOUR);
      expect(server.entries.map((e) => e.hours)).toEqual([1.5]);
      expect(server.row.sessionId).toBeNull();
    },
  );

  it("follows a start made offline", async () => {
    const server = new FakeServer();
    server.nextSessionId = SESSION_A;
    const store = new MemoryStore();
    store.add(startOp("start"));
    store.add(stateOp("p", {}, { sessionId: null, knownVersion: null }));
    await drainQueue(store, server.api, later);
    expect(server.row).toMatchObject({ isRunning: false, baseSeconds: 3600 });

    store.add(startOp("start2", T0 + HOUR));
    store.add(
      stateOp("p2", { sessionStartTime: T0 + HOUR }, { sessionId: null }),
    );
    server.startElsewhere(T0 + 5 * MIN, SESSION_B);
    const { events } = await drainQueue(store, server.api, later);
    expect(events.map((e) => e.type)).toEqual(["start_conflict"]);
    expect(store.items).toEqual([]);
  });

  it("lands once when the answer is lost", async () => {
    const { server, store } = running();
    store.add(stateOp("p", {}));
    server.loseResponse.add("syncState");
    await drainQueue(store, server.api, later);
    expect(store.items).toHaveLength(1);
    const { events } = await drainQueue(
      store,
      server.api,
      () => later() + HOUR,
    );
    expect(events).toEqual([]);
    expect(server.calls.filter((c) => c === "syncState")).toHaveLength(1);
  });

  it.each([
    ["stopped", (s: FakeServer) => s.stopElsewhere()],
    ["replaced", (s: FakeServer) => s.startElsewhere(T0 + MIN, SESSION_B)],
    ["resumed", (s: FakeServer) => s.startElsewhere(T0 + MIN, SESSION_A)],
  ])("is dropped, and says so, when the session was %s", async (_w, change) => {
    const { server, store } = running();
    store.add(stateOp("p", {}));
    change(server);
    const before = { ...server.row };
    const { events } = await drainQueue(store, server.api, later);
    expect(events.map((e) => e.type)).toEqual(["state_superseded"]);
    expect(server.row).toEqual(before);
    expect(store.items).toEqual([]);
  });

  describe("after a stop whose claim got no answer", () => {
    /** The claim was sent on version 1; `landed` leaves the row stopping. */
    const lostClaim = (landed: boolean) => {
      const { server, store } = running();
      if (landed) {
        Object.assign(server.row, {
          intent: "stopping",
          intentFrom: "web",
          version: 2,
        });
      }
      store.add(stateOp("p", {}, { lostClaimVersion: 1 }));
      return { server, store };
    };

    it.each([true, false])(
      "pauses the session (claim landed: %s)",
      async (landed) => {
        const { server, store } = lostClaim(landed);
        const { events } = await drainQueue(store, server.api, later);
        expect(events).toEqual([]);
        expect(server.row).toMatchObject({
          isRunning: false,
          baseSeconds: 3600,
          intent: null,
          sessionId: SESSION_A,
        });
        expect(store.items).toEqual([]);
      },
    );

    it.each(["cancelStop" as const, "syncState" as const])(
      "lands once when the answer to %s is lost too",
      async (method) => {
        const { server, store } = lostClaim(true);
        server.loseResponse.add(method);
        await drainQueue(store, server.api, later);
        expect(store.items).toHaveLength(1);
        const { events } = await drainQueue(
          store,
          server.api,
          () => later() + HOUR,
        );
        expect(events).toEqual([]);
        expect(server.row).toMatchObject({
          isRunning: false,
          baseSeconds: 3600,
        });
        expect(server.calls.filter((c) => c === "syncState")).toHaveLength(1);
      },
    );

    it.each([
      ["another tab's claim", { version: 3 }],
      ["the extension's claim", { intentFrom: "extension" }],
    ])("leaves %s alone", async (_who, row) => {
      const { server, store } = lostClaim(true);
      Object.assign(server.row, row);
      const before = { ...server.row };
      const { events } = await drainQueue(store, server.api, later);
      expect(events.map((e) => e.type)).toEqual(["state_superseded"]);
      expect(server.row).toEqual(before);
    });

    it("hands the claim on to a stop that replaces the pause", async () => {
      const { server, store } = lostClaim(true);
      // The tab was reloaded: the stop itself does not know of the claim
      store.add(stopOp("s", { sessionId: SESSION_A }));
      const { events } = await drainQueue(store, server.api, later);
      expect(events).toEqual([]);
      expect(server.entries).toHaveLength(1);
      expect(server.row.sessionId).toBeNull();
    });
  });

  it("tells a stop queued meanwhile where the session now is", async () => {
    const { server, store } = running();
    store.add(stateOp("r", { isRunning: true, startTime: T0 + 2 * HOUR }));
    const send = server.api.syncState;
    server.api.syncState = async (input) => {
      store.add(stopOp("s", { sessionId: SESSION_A }));
      return send(input);
    };
    server.failBefore.add("claimForStop");
    await drainQueue(store, server.api, later);
    expect(store.items).toEqual([
      expect.objectContaining({
        opId: "s",
        serverStartTime: T0 + 2 * HOUR,
        knownVersion: 2,
      }),
    ]);
  });
});
