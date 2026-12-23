// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { normalizeDetails } from "@/lib/timer/heartbeat-version";
import { noteServerSync } from "@/lib/timer/stop-at-last-activity";
import { validateStopEnd } from "@/lib/timer/stop-protocol";
import { getLostStopClaim, setLostStopClaim } from "@/lib/timer/web-session";
import { useOfflineQueueStore } from "@/stores/offlineQueueStore";
import { useTimerStore } from "@/stores/timerStore";

/**
 * "Gem til sidste aktivitet" i timer-widgeten (tidssiden): et 55 t langt
 * stop efter lang stilhed spørger først, sender det valgte sluttidspunkt med
 * claimet og gemmer posten med serverens tid.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 10, 23, 11, 52);
const START = NOW - 55 * HOUR;
const LAST_SYNC = START + 2 * MIN;
const SESSION = "11111111-1111-4111-8111-111111111111";
const KUNDE = "00000000-0000-4000-8000-000000000001";

const claims: Array<{ endAt?: number; sessionId?: string }> = [];
/** Argumenterne til getState.fetch (stoppets friske læsning) */
const stateFetchArgs: unknown[][] = [];
const creates: Array<{
  hours: number;
  startTime?: string;
  endTime?: string;
}> = [];
let autoPause: number | null = 120;
const SESSION_B = "22222222-2222-4222-8222-222222222222";

/** Serverens timer, som stoppets friske læsning ser den (getState) */
function serverState(over: Record<string, unknown> = {}) {
  return {
    isRunning: true,
    version: 3,
    elapsedSeconds: 0,
    baseSeconds: 0,
    sessionId: SESSION,
    startTime: new Date(START).toISOString(),
    lastSyncedAt: new Date(LAST_SYNC).toISOString(),
    lastSyncedFrom: "web",
    intent: null,
    projectId: null,
    clientId: KUNDE,
    taskId: null,
    description: "",
    ...over,
  };
}
// Testene kan udskifte opslagene (sessionsskift, hængende kald)
let fetchIdleSettings: () => Promise<unknown>;
let fetchServerState: () => Promise<unknown>;
let cachedIdleSettings: { autoPauseAfterMinutes: number | null } | undefined;

let claimError: Error | null = null;
let onCancelStop: () => void = () => {};

// Serverens claim: samme validering som stop-protocol (startTime = START)
function serverClaim(input: { endAt?: number }) {
  claims.push(input);
  if (claimError) throw claimError;
  const stopEnd =
    input.endAt !== undefined
      ? validateStopEnd(
          { isRunning: true, startTime: new Date(START), baseSeconds: 0 },
          input.endAt,
          new Date(NOW),
        )
      : null;
  return {
    success: true,
    version: 4,
    sessionId: SESSION,
    prepaidChoice: null,
    session: {
      id: SESSION,
      projectId: null,
      clientId: KUNDE,
      taskId: null,
      description: "",
      startedAt: new Date(START).toISOString(),
    },
    ...(stopEnd
      ? {
          stopEnd: {
            endAt: stopEnd.endAt.toISOString(),
            elapsedSeconds: stopEnd.elapsedSeconds,
          },
        }
      : {}),
  };
}

vi.mock("@/providers/trpc-provider", () => {
  const empty = { data: undefined, isLoading: false, isError: false };
  const fetchers: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    "timerSync.getIdleSettings.fetch": () => fetchIdleSettings(),
    "timerSync.getState.fetch": (...args: unknown[]) => {
      stateFetchArgs.push(args);
      return fetchServerState();
    },
  };
  const mutations: Record<string, (input: never) => Promise<unknown>> = {
    "timerSync.claimForStop": async (input: { endAt?: number }) =>
      serverClaim(input),
    "time.create": async (input: (typeof creates)[number]) => {
      creates.push(input);
      return { id: "e1", complianceWarnings: [], prepaidDeduction: null };
    },
    "timerSync.confirmStop": async () => ({ success: true }),
    "timerSync.cancelStop": async () => {
      onCancelStop();
      return { success: true, version: 6 };
    },
  };
  const make = (path: string[]): object =>
    new Proxy(() => {}, {
      get: (_t, prop: string) => {
        if (prop === "useQuery") return () => empty;
        if (prop === "useMutation")
          return () => ({
            mutate: () => {},
            mutateAsync:
              mutations[path.join(".")] ?? (async () => ({ success: true })),
            isPending: false,
          });
        if (prop === "useUtils") return () => make([]);
        if (prop === "fetch") {
          return fetchers[[...path, prop].join(".")] ?? (async () => null);
        }
        if (prop === "getData") {
          return () =>
            path.join(".") === "timerSync.getIdleSettings"
              ? cachedIdleSettings
              : undefined;
        }
        if (prop === "then") return undefined;
        return make([...path, prop]);
      },
      apply: () => make(path),
    });
  return { trpc: make([]) };
});

vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));

vi.mock("@/hooks/useClientProjectSelection", () => ({
  useClientProjectSelection: () => ({
    autoSelectedProjectId: null,
    projects: [],
    isLoading: false,
  }),
}));

const { TimerWidget } = await import("../TimerWidget");
const { useStopEndChoice } = await import("../StopAtLastActivityDialog");
const messages = await loadMessages("da");

/** useStopEndChoice alene: testen kalder `ask` direkte */
let harnessAsk: (() => Promise<{ kind: string }>) | undefined;
function Harness() {
  const choice = useStopEndChoice();
  harnessAsk = choice.ask;
  return choice.dialog;
}

/** Sporet fanen ville have gemt: første afstemning så den gamle synk. */
function observeSilence(lastSyncedAtMs: number) {
  noteServerSync(window.localStorage, {
    session: { sessionId: SESSION, startMs: START },
    isRunning: true,
    lastSyncedAtMs,
    nowMs: NOW - MIN,
    details: JSON.stringify(normalizeDetails(serverState())),
  });
}

/** 11 t: over LONG_TIMER_SECONDS, men under bjælkens gem-dialog (12 t) */
const SHORT_START = NOW - 11 * HOUR;
function runElevenHours(lastSyncedAtMs: number) {
  useTimerStore.setState({
    sessionStartTime: SHORT_START,
    startTime: SHORT_START,
    elapsedTime: 11 * 3600,
  });
  fetchServerState = async () =>
    serverState({
      startTime: new Date(SHORT_START).toISOString(),
      lastSyncedAt: new Date(lastSyncedAtMs).toISOString(),
    });
}

const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

describe("TimerWidget — Gem til sidste aktivitet", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    claims.length = 0;
    stateFetchArgs.length = 0;
    creates.length = 0;
    autoPause = 120;
    fetchIdleSettings = async () => ({ autoPauseAfterMinutes: autoPause });
    fetchServerState = async () => serverState();
    cachedIdleSettings = undefined;
    claimError = null;
    onCancelStop = () => {};
    setLostStopClaim(null);
    window.localStorage.clear();
    useOfflineQueueStore.setState({ items: [] });
    useTimerStore.getState().resetTimer();
    useTimerStore.setState({
      isRunning: true,
      clientId: KUNDE,
      projectId: "",
      sessionId: SESSION,
      sessionStartTime: START,
      startTime: START,
      // Storen klipper et segment ved 24 t (timerStore.tick)
      elapsedTime: 24 * 3600,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <TimerWidget
            projects={[]}
            clients={[{ id: KUNDE, name: "Kunde" } as never]}
            onTimeEntrySaved={() => {}}
          />
        </NextIntlClientProvider>,
      ),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const stopButton = () =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="${(messages.timer as { widget: { stopTimer: string } }).widget.stopTimer}"]`,
    );
  const dialogButtons = () => [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ];

  it("55 t, sidste synk 2 min efter start: spørger, og standardvalget slutter ved sidste synk", async () => {
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();

    const [toActivity] = dialogButtons();
    expect(toActivity?.textContent).toContain("Gem til sidste aktivitet");
    // Forvalgt: første knap har fokus
    expect(document.activeElement).toBe(toActivity);
    expect(claims).toEqual([]);

    await act(async () => toActivity.click());
    await flush();

    expect(claims).toEqual([expect.objectContaining({ endAt: LAST_SYNC })]);
    expect(creates).toHaveLength(1);
    // Timer = slut − start (2 min), ikke 55 t
    expect(creates[0].hours).toBeCloseTo((LAST_SYNC - START) / HOUR, 6);
    // Posten slutter ved sidste synk og starter ved sessionens start
    expect(creates[0].endTime).toBe(new Date(LAST_SYNC).toISOString());
    expect(creates[0].startTime).toBe(new Date(START).toISOString());
  });

  it("'Gem hele tiden' gemmer alle 11 t uden sluttidspunkt", async () => {
    runElevenHours(SHORT_START + 2 * MIN);
    await act(async () => stopButton()?.click());
    await flush();

    const saveAll = dialogButtons().find((b) =>
      b.textContent?.includes("Gem hele tiden"),
    );
    await act(async () => saveAll?.click());
    await flush();

    expect(claims).toEqual([expect.objectContaining({ endAt: undefined })]);
    expect(creates[0].hours).toBeCloseTo(11, 6);
    // Som før: kun timetal og dato
    expect(creates[0].endTime).toBeUndefined();
  });

  it("nylig synk: ingen dialog, stoppet er som før", async () => {
    runElevenHours(NOW - 2 * MIN);
    await act(async () => stopButton()?.click());
    await flush();

    expect(dialogButtons()).toEqual([]);
    expect(claims).toEqual([expect.objectContaining({ endAt: undefined })]);
    expect(creates[0].hours).toBeCloseTo(11, 6);
  });

  it("fanen har holdt timeren i live i timevis siden sporet: ingen dialog", async () => {
    // Heartbeats siden sporet ses først i den friske læsning ved stoppet
    noteServerSync(window.localStorage, {
      session: { sessionId: SESSION, startMs: START },
      isRunning: true,
      lastSyncedAtMs: LAST_SYNC,
      nowMs: NOW - 8 * HOUR,
      details: JSON.stringify(normalizeDetails(serverState())),
    });
    fetchServerState = async () =>
      serverState({ lastSyncedAt: new Date(NOW - 30_000).toISOString() });
    await act(async () => stopButton()?.click());
    await flush();

    expect(dialogButtons()).toEqual([]);
    expect(claims).toEqual([expect.objectContaining({ endAt: undefined })]);
  });

  it("sessionen afløses, mens dialogen er åben: lukkes uden at claime den nye", async () => {
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();
    const [toActivity] = dialogButtons();
    expect(toActivity).toBeDefined();

    // Desktop stopper A og starter B; fanen adopterer B
    await act(async () => {
      useTimerStore.setState({
        sessionId: "22222222-2222-4222-8222-222222222222",
        sessionStartTime: NOW - MIN,
        startTime: NOW - MIN,
        elapsedTime: 60,
      });
    });
    await flush();

    expect(dialogButtons()).toEqual([]);
    expect(claims).toEqual([]);
    expect(creates).toEqual([]);
  });

  it("sessionen afløses under opslaget af indstillingen: intet stop", async () => {
    observeSilence(LAST_SYNC);
    fetchIdleSettings = async () => {
      // Desktop stopper A og starter B, mens indstillingen hentes
      useTimerStore.setState({
        sessionId: SESSION_B,
        timerKey: "fane-b",
        sessionStartTime: NOW - MIN,
        startTime: NOW - MIN,
        elapsedTime: 60,
      });
      return { autoPauseAfterMinutes: autoPause };
    };
    await act(async () => stopButton()?.click());
    await flush();

    expect(dialogButtons()).toEqual([]);
    expect(claims).toEqual([]);
    expect(creates).toEqual([]);
    // B kører videre lokalt
    expect(useTimerStore.getState().sessionId).toBe(SESSION_B);
  });

  it("'Gem hele tiden', og fanen adopterer B under serveropslaget: B claimes ikke", async () => {
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();
    const saveAll = dialogButtons().find((b) =>
      b.textContent?.includes("Gem hele tiden"),
    );
    fetchServerState = async () => {
      useTimerStore.setState({
        sessionId: SESSION_B,
        timerKey: "fane-b",
        sessionStartTime: NOW - MIN,
        startTime: NOW - MIN,
        elapsedTime: 60,
      });
      return serverState({
        version: 9,
        sessionId: SESSION_B,
        startTime: new Date(NOW - MIN).toISOString(),
        lastSyncedAt: new Date(NOW - MIN).toISOString(),
        lastSyncedFrom: "desktop",
      });
    };
    await act(async () => saveAll?.click());
    await flush();

    expect(claims).toEqual([]);
    expect(creates).toEqual([]);
    expect(useTimerStore.getState().sessionId).toBe(SESSION_B);
  });

  it("desktop skifter projekt, mens dialogen står åben: det gamle sluttidspunkt gemmes ikke", async () => {
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();
    const [toActivity] = dialogButtons();

    // Afstemningen ser projektskiftet: samme session, nye detaljer
    noteServerSync(window.localStorage, {
      session: { sessionId: SESSION, startMs: START },
      isRunning: true,
      lastSyncedAtMs: NOW - 30 * 1000,
      nowMs: NOW,
      details: "andet-projekt",
      lastSyncedFrom: "desktop",
    });
    await act(async () => toActivity.click());
    await flush();

    expect(claims).toEqual([]);
    expect(creates).toEqual([]);
  });

  it("projektskiftet ses først i stoppets friske serverlæsning: intet sluttidspunkt claimes", async () => {
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();
    const [toActivity] = dialogButtons();
    fetchServerState = async () =>
      serverState({
        version: 7,
        projectId: "33333333-3333-4333-8333-333333333333",
        lastSyncedAt: new Date(NOW - 10 * 1000).toISOString(),
        // Også fra en anden web-fane: de ændrede detaljer rydder sporet
        lastSyncedFrom: "web",
      });
    await act(async () => toActivity.click());
    await flush();

    expect(claims).toEqual([]);
    expect(creates).toEqual([]);
  });

  it("offline med tom forespørgsel: valget bygger på den hentede indstilling og hænger ikke", async () => {
    Object.defineProperty(navigator, "onLine", {
      value: false,
      configurable: true,
    });
    // Et fetch uden net sættes på pause af TanStack Query og afgøres aldrig
    fetchIdleSettings = () => new Promise(() => {});
    cachedIdleSettings = { autoPauseAfterMinutes: 120 };
    try {
      observeSilence(LAST_SYNC);
      await act(async () => stopButton()?.click());
      await flush();
      const [toActivity] = dialogButtons();
      expect(toActivity?.textContent).toContain("Gem til sidste aktivitet");
    } finally {
      Object.defineProperty(navigator, "onLine", {
        value: true,
        configurable: true,
      });
    }
  });

  it("offline: standardvalget lægger posten i køen med slut ved sidste synk", async () => {
    Object.defineProperty(navigator, "onLine", {
      value: false,
      configurable: true,
    });
    cachedIdleSettings = { autoPauseAfterMinutes: 120 };
    try {
      observeSilence(LAST_SYNC);
      await act(async () => stopButton()?.click());
      await flush();
      const [toActivity] = dialogButtons();
      expect(toActivity?.textContent).toContain("Gem til sidste aktivitet");
      await act(async () => toActivity.click());
      await flush();

      expect(claims).toEqual([]);
      const queued = useOfflineQueueStore
        .getState()
        .items.find((i) => i.kind === "timer.stop");
      const entry = (
        queued as { entry: { hours: number; endTime?: string } } | undefined
      )?.entry;
      expect(entry?.hours).toBeCloseTo((LAST_SYNC - START) / HOUR, 6);
      expect(entry?.endTime).toBe(new Date(LAST_SYNC).toISOString());
    } finally {
      Object.defineProperty(navigator, "onLine", {
        value: true,
        configurable: true,
      });
    }
  });

  it("claimet får intet svar: stoppet i køen slutter ved sidste synk", async () => {
    claimError = new TypeError("Failed to fetch");
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();
    await act(async () => dialogButtons()[0].click());
    await flush();

    expect(claims).toEqual([expect.objectContaining({ endAt: LAST_SYNC })]);
    expect(creates).toEqual([]);
    const items = useOfflineQueueStore.getState().items;
    expect(items).toMatchObject([
      {
        kind: "timer.stop",
        lostClaimVersion: 3,
        entry: { endTime: new Date(LAST_SYNC).toISOString() },
      },
    ]);
    expect((items[0] as { entry: { hours: number } }).entry.hours).toBeCloseTo(
      (LAST_SYNC - START) / HOUR,
      6,
    );
  });

  it("et tidligere claim landede uden svar: det frigives, og sidste aktivitet gælder stadig", async () => {
    observeSilence(LAST_SYNC);
    setLostStopClaim({ sessionId: SESSION, version: 4 });
    const held = { version: 5, intent: "stopping", intentFrom: "web" };
    fetchServerState = async () => serverState(held);
    onCancelStop = () => {
      fetchServerState = async () => serverState({ version: 6 });
    };
    await act(async () => stopButton()?.click());
    await flush();
    await act(async () => dialogButtons()[0].click());
    await flush();

    expect(claims).toEqual([
      expect.objectContaining({ endAt: LAST_SYNC, expectedVersion: 6 }),
    ]);
    expect(creates[0]?.endTime).toBe(new Date(LAST_SYNC).toISOString());
    expect(getLostStopClaim()).toBeNull();
  });

  it("intet spor endnu (genåbnet før første afstemning): den friske læsning viser den gamle synk, og valget tilbydes", async () => {
    // Ingen observeSilence: fanen har ikke nået at afstemme
    await act(async () => stopButton()?.click());
    await flush();

    const [toActivity] = dialogButtons();
    expect(toActivity?.textContent).toContain("Gem til sidste aktivitet");
    await act(async () => toActivity.click());
    await flush();
    expect(claims).toEqual([expect.objectContaining({ endAt: LAST_SYNC })]);
    expect(creates[0].hours).toBeCloseTo((LAST_SYNC - START) / HOUR, 6);
  });

  it("stoppets læsning går uden om cachen (frisk version)", async () => {
    autoPause = null;
    await act(async () => stopButton()?.click());
    await flush();

    expect(stateFetchArgs.length).toBeGreaterThan(0);
    for (const args of stateFetchArgs) {
      expect(args[1]).toEqual(expect.objectContaining({ staleTime: 0 }));
    }
  });

  it("ældre session uden id: står serveren med B, claimes B ikke (heller ikke 'hele tiden')", async () => {
    autoPause = null;
    useTimerStore.setState({ sessionId: null, startOpId: null });
    // Desktop har stoppet A og startet B
    fetchServerState = async () =>
      serverState({
        version: 9,
        sessionId: SESSION_B,
        startTime: new Date(NOW - MIN).toISOString(),
        lastSyncedAt: new Date(NOW - MIN).toISOString(),
        lastSyncedFrom: "desktop",
      });
    await act(async () => stopButton()?.click());
    await flush();

    expect(claims).toEqual([]);
    expect(creates).toEqual([]);
  });

  it.each([
    [
      "pauset",
      {
        isRunning: false,
        startTime: null,
        elapsedSeconds: 60,
        baseSeconds: 60,
      },
    ],
    [
      "startet 500 ms efter A",
      { startTime: new Date(START + 500).toISOString() },
    ],
  ])(
    "ældre session uden id: en anden session (%s) claimes ikke med 'hele tiden'",
    async (_navn, over) => {
      autoPause = null;
      useTimerStore.setState({ sessionId: null, startOpId: null });
      fetchServerState = async () =>
        serverState({
          version: 9,
          sessionId: SESSION_B,
          lastSyncedAt: new Date(NOW - MIN).toISOString(),
          lastSyncedFrom: "desktop",
          ...over,
        });
      await act(async () => stopButton()?.click());
      await flush();

      expect(claims).toEqual([]);
      expect(creates).toEqual([]);
    },
  );

  it("serveren har id'et, fanen ikke, og intet spor endnu: valget tilbydes", async () => {
    useTimerStore.setState({ sessionId: null, startOpId: null });
    await act(async () => stopButton()?.click());
    await flush();

    const [toActivity] = dialogButtons();
    expect(toActivity?.textContent).toContain("Gem til sidste aktivitet");
    await act(async () => toActivity.click());
    await flush();
    expect(claims).toEqual([
      expect.objectContaining({ endAt: LAST_SYNC, sessionId: SESSION }),
    ]);
    expect(creates[0].hours).toBeCloseTo((LAST_SYNC - START) / HOUR, 6);
  });

  it("ældre session uden id: samme række med dovent id claimes med det id", async () => {
    autoPause = null;
    useTimerStore.setState({ sessionId: null, startOpId: null });
    await act(async () => stopButton()?.click());
    await flush();

    expect(claims).toEqual([
      expect.objectContaining({ sessionId: SESSION, endAt: undefined }),
    ]);
    expect(creates).toHaveLength(1);
  });

  it("ældre række får sit dovne id under opslaget: samme session, valget står", async () => {
    useTimerStore.setState({ sessionId: null, startOpId: null });
    noteServerSync(window.localStorage, {
      session: { sessionId: null, startMs: START },
      isRunning: true,
      lastSyncedAtMs: LAST_SYNC,
      nowMs: NOW - MIN,
      details: JSON.stringify(normalizeDetails(serverState())),
    });
    fetchIdleSettings = async () => {
      // Fanens heartbeat giver rækken id'et (useTimerSync)
      useTimerStore.getState().setSessionId(SESSION);
      return { autoPauseAfterMinutes: autoPause };
    };
    await act(async () => stopButton()?.click());
    await flush();

    const [toActivity] = dialogButtons();
    expect(toActivity?.textContent).toContain("Gem til sidste aktivitet");
    await act(async () => toActivity.click());
    await flush();
    expect(claims).toEqual([
      expect.objectContaining({ endAt: LAST_SYNC, sessionId: SESSION }),
    ]);
  });

  it("to stoptryk under samme langsomme opslag: det første stop hænger ikke", async () => {
    observeSilence(LAST_SYNC);
    let release: (() => void) | undefined;
    fetchIdleSettings = () =>
      new Promise((resolve) => {
        release = () => resolve({ autoPauseAfterMinutes: autoPause });
      });
    const ask = () => harnessAsk?.() ?? Promise.resolve({ kind: "none" });
    const harnessEl = document.createElement("div");
    document.body.appendChild(harnessEl);
    const harnessRoot = createRoot(harnessEl);
    act(() =>
      harnessRoot.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <Harness />
        </NextIntlClientProvider>,
      ),
    );
    try {
      const results: string[] = [];

      await act(async () => {
        void ask().then((c) => void results.push(`1:${c.kind}`));
        void ask().then((c) => void results.push(`2:${c.kind}`));
      });
      await act(async () => release?.());
      await flush();
      const [toActivity] = [
        ...harnessEl.ownerDocument.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button',
        ),
      ];
      await act(async () => toActivity.click());
      await flush();
      expect(results.sort()).toEqual(["1:lastActivity", "2:cancel"]);
    } finally {
      act(() => harnessRoot.unmount());
      harnessEl.remove();
    }
  });

  it("autoPauseAfterMinutes slået fra: ingen dialog", async () => {
    autoPause = null;
    observeSilence(LAST_SYNC);
    await act(async () => stopButton()?.click());
    await flush();

    expect(dialogButtons()).toEqual([]);
    expect(claims).toEqual([expect.objectContaining({ endAt: undefined })]);
  });
});
