// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLostStopClaim, setLostStopClaim } from "@/lib/timer/web-session";
import { useActivityPreferencesStore } from "@/stores/activityPreferencesStore";
import { useOfflineQueueStore } from "@/stores/offlineQueueStore";
import { useTimerStore } from "@/stores/timerStore";

/**
 * Widgettens online stop mod en session, fanen afløser undervejs (#1333).
 * Testen styrer, hvornår serverkaldene svarer, og adopterer B i store'en
 * imens, som afstemningen i bjælken ville gøre.
 */
const h = vi.hoisted(() => ({
  calls: {} as Record<
    string,
    ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>
  >,
  toast: {
    warning: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/providers/trpc-provider", () => {
  const call = (path: string) => {
    h.calls[path] ??= vi.fn(async () => undefined);
    return h.calls[path];
  };
  const utilsNode = (path: string[]): object =>
    new Proxy(() => {}, {
      get: (_t, prop: string) => {
        if (prop === "fetch") return call(`${path.join(".")}.fetch`);
        if (prop === "invalidate") return () => {};
        return utilsNode([...path, prop]);
      },
    });
  const node = (path: string[]): object =>
    new Proxy(() => {}, {
      get: (_t, prop: string) => {
        if (prop === "useUtils") return () => utilsNode([]);
        if (prop === "useQuery") {
          return () => ({ data: undefined, isLoading: false, isError: false });
        }
        if (prop === "useMutation") {
          return () => ({
            mutate: () => {},
            mutateAsync: (...args: unknown[]) => call(path.join("."))(...args),
            isPending: false,
          });
        }
        return node([...path, prop]);
      },
    });
  return { trpc: node([]) };
});
vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/components/ui/ClientSearchCombobox", () => ({
  ClientSearchCombobox: () => null,
}));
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

const KUNDE = "00000000-0000-4000-8000-000000000001";
const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STOP_A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MIN = 60_000;

function deferred() {
  let resolve: (v: unknown) => void = () => {};
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("TimerWidget: stop mod en session, der er afløst (#1333)", () => {
  let container: HTMLElement;
  let root: Root;
  let startA: number;

  const claimSuccessA = () => ({
    success: true,
    version: 2,
    sessionId: SESSION_A,
    stopId: STOP_A,
    session: {
      projectId: null,
      clientId: KUNDE,
      taskId: null,
      description: "",
      startedAt: new Date(startA).toISOString(),
    },
  });
  /** Afstemningen adopterer B fra en anden enhed. */
  const adoptB = () =>
    act(() => {
      const startB = Date.now() - 2 * MIN;
      useTimerStore.setState({
        isRunning: true,
        sessionId: SESSION_B,
        timerKey: "b",
        clientId: KUNDE,
        description: "B",
        startTime: startB,
        sessionStartTime: startB,
        elapsedTime: 120,
      });
    });
  const expectBUntouched = () =>
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: true,
      description: "B",
      elapsedTime: 120,
    });
  const clickStop = async () => {
    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="widget.stopTimer"]',
    );
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
    });
  };
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    for (const fn of Object.values(h.toast)) fn.mockReset();
    // mockReset keeps an implementation, so drop the mocks one test adds.
    delete h.calls["time.getById.fetch"];
    delete h.calls["time.update"];
    for (const fn of Object.values(h.calls)) fn.mockReset();
    useOfflineQueueStore.setState({ items: [] });
    setLostStopClaim(null);
    useTimerStore.getState().resetTimer();
    useActivityPreferencesStore.setState({ lastByProject: {} });
    startA = Date.now() - 30 * MIN;
    useTimerStore.setState({
      isRunning: true,
      sessionId: SESSION_A,
      clientId: KUNDE,
      projectId: "",
      description: "A",
      startTime: startA,
      sessionStartTime: startA,
      baseTime: 0,
      elapsedTime: 30 * 60,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() =>
      root.render(
        createElement(TimerWidget, {
          projects: [],
          clients: [],
          onTimeEntrySaved: () => {},
        }),
      ),
    );
    h.calls["timerSync.getState.fetch"] = vi.fn(async () => ({
      isRunning: true,
      version: 1,
    }));
    h.calls["timerSync.claimForStop"] = vi.fn(async () => claimSuccessA());
    h.calls["time.create"] = vi.fn(async () => ({ complianceWarnings: [] }));
    h.calls["timerSync.confirmStop"] = vi.fn(async () => ({ success: true }));
    h.calls["timerSync.sync"] = vi.fn(async () => ({ success: true }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useTimerStore.getState().resetTimer();
  });

  it("gemmer ikke det gamle projekts aktivitet, når claimet har et andet (#1424)", async () => {
    useTimerStore.setState({ activityTypeId: "act-a", activityChosen: true });
    h.calls["timerSync.claimForStop"] = vi.fn(async () => ({
      ...claimSuccessA(),
      session: { ...claimSuccessA().session, projectId: "project-b" },
    }));
    await clickStop();
    await settle();
    expect(h.calls["time.create"]).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-b",
        activityTypeId: undefined,
      }),
    );
    expect(useActivityPreferencesStore.getState().lastByProject).toEqual({});
  });

  it("husker heller ikke aktiviteten, når en fortsat post forlænges (#1424)", async () => {
    await act(async () =>
      useTimerStore.setState({
        activityTypeId: "act-a",
        activityChosen: true,
        continuingEntryId: "entry-1",
        continuingEntryHours: 1,
      }),
    );
    h.calls["timerSync.claimForStop"] = vi.fn(async () => ({
      ...claimSuccessA(),
      session: { ...claimSuccessA().session, projectId: "project-b" },
    }));
    h.calls["time.getById.fetch"] = vi.fn(async () => ({
      date: new Date(startA),
      startTime: null,
      isBilled: false,
    }));
    h.calls["time.update"] = vi.fn(async () => ({ complianceWarnings: [] }));
    await clickStop();
    await settle();
    expect(h.calls["time.update"]).toHaveBeenCalledTimes(1);
    expect(useActivityPreferencesStore.getState().lastByProject).toEqual({});
  });

  it("stops a restored example before the client list has loaded", async () => {
    const stop = vi.fn();
    window.addEventListener("timer-stop-shortcut", stop);
    try {
      act(() => {
        useTimerStore.setState({
          projectId: "example",
          exampleProjectId: "example",
        });
      });
      await clickStop();
      expect(stop).toHaveBeenCalledOnce();
      expect(h.calls["time.create"]).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("timer-stop-shortcut", stop);
    }
  });

  it.each([
    ["hands a timer above 12 hours to the save dialog", true],
    ["saves it directly when there is no save dialog", false],
  ])("%s", async (_title, hasDialog) => {
    const stop = vi.fn((event: Event) => {
      if (hasDialog) event.preventDefault();
    });
    window.addEventListener("timer-stop-shortcut", stop);
    try {
      act(() => {
        useTimerStore.setState({ elapsedTime: 13 * 3600 });
      });
      await clickStop();
      await settle();
      expect(stop).toHaveBeenCalledOnce();
      expect(h.calls["time.create"]).toHaveBeenCalledTimes(hasDialog ? 0 : 1);
    } finally {
      window.removeEventListener("timer-stop-shortcut", stop);
    }
  });

  describe("pause", () => {
    const clickPause = async () => {
      const button = container.querySelector<HTMLButtonElement>(
        'button[aria-label="widget.pauseTimer"]',
      );
      expect(button).not.toBeNull();
      await act(async () => {
        button?.click();
      });
      await settle();
    };
    /** The timer bar, which queues or sends the state when asked. */
    const withBar = async (run: (sync: () => void) => Promise<void>) => {
      const sync = vi.fn((event: Event) => event.preventDefault());
      window.addEventListener("timer-sync-request", sync);
      try {
        await run(sync as unknown as () => void);
      } finally {
        window.removeEventListener("timer-sync-request", sync);
      }
    };
    const offline = () =>
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    it("is sent directly when there is a connection", () =>
      withBar(async (sync) => {
        await clickPause();
        expect(h.calls["timerSync.sync"]).toHaveBeenCalledOnce();
        expect(h.calls["timerSync.sync"].mock.calls[0][0]).toMatchObject({
          isRunning: false,
          sessionId: SESSION_A,
        });
        expect(sync).not.toHaveBeenCalled();
      }));

    it("goes through the queue without a connection", () =>
      withBar(async (sync) => {
        const onLine = offline();
        try {
          await clickPause();
        } finally {
          onLine.mockRestore();
        }
        expect(sync).toHaveBeenCalledOnce();
        expect(h.calls["timerSync.sync"]).not.toHaveBeenCalled();
        expect(useTimerStore.getState().isRunning).toBe(false);
      }));

    it.each([
      [
        "is queued when the connection drops",
        new TypeError("Failed to fetch"),
        1,
      ],
      ["is not queued when the server refuses it", new Error("refused"), 0],
    ])("%s", (_title, error, requests) =>
      withBar(async (sync) => {
        h.calls["timerSync.sync"].mockRejectedValue(error);
        await clickPause();
        expect(sync).toHaveBeenCalledTimes(requests);
      }),
    );

    it("is still tried directly when there is no timer bar", async () => {
      const onLine = offline();
      try {
        await clickPause();
      } finally {
        onLine.mockRestore();
      }
      expect(h.calls["timerSync.sync"]).toHaveBeenCalledOnce();
    });
  });

  it("saves the time up to a pause made elsewhere that the tab has not seen", async () => {
    const claimed = claimSuccessA();
    h.calls["timerSync.claimForStop"].mockResolvedValue({
      ...claimed,
      session: {
        ...claimed.session,
        pausedAt: new Date(startA + 15 * MIN).toISOString(),
        pausedSeconds: 15 * 60,
      },
    });
    await clickStop();
    await settle();
    expect(h.calls["time.create"].mock.calls[0][0]).toMatchObject({
      hours: 0.25,
    });
  });

  describe("a stop whose confirmation gets no answer", () => {
    const stored = () => useOfflineQueueStore.getState().items;
    beforeEach(() => useOfflineQueueStore.setState({ ownerUserId: "user-1" }));

    it("is stored before the call and forgotten when the server answers", async () => {
      const answer = deferred();
      h.calls["timerSync.confirmStop"].mockImplementation(() => answer.promise);
      await clickStop();
      await settle();
      expect(h.calls["timerSync.confirmStop"]).toHaveBeenCalledOnce();
      expect(stored()).toMatchObject([
        { kind: "timer.confirm", sessionId: SESSION_A, stopId: STOP_A },
      ]);
      answer.resolve({ success: true });
      await settle();
      expect(stored()).toEqual([]);
    });

    it("stays in the queue with its session and stop id", async () => {
      h.calls["timerSync.confirmStop"].mockRejectedValue(
        new TypeError("Failed to fetch"),
      );
      await clickStop();
      await settle();
      expect(h.calls["time.create"]).toHaveBeenCalledOnce();
      expect(useTimerStore.getState().isRunning).toBe(false);
      expect(stored()).toMatchObject([
        {
          kind: "timer.confirm",
          sessionId: SESSION_A,
          stopId: STOP_A,
          attempts: 1,
        },
      ]);
    });
  });

  it("claimer ikke B, når B adopteres, mens serverens tilstand hentes", async () => {
    const state = deferred();
    h.calls["timerSync.getState.fetch"].mockImplementation(() => state.promise);
    await clickStop();
    adoptB();
    state.resolve({ isRunning: true, version: 4 });
    await settle();

    expect(h.calls["timerSync.claimForStop"]).not.toHaveBeenCalled();
    expect(h.calls["time.create"]).not.toHaveBeenCalled();
    expectBUntouched();
  });

  it("gemmer ikke B's tid som A's, når claim-svaret for A lander efter B", async () => {
    const claim = deferred();
    h.calls["timerSync.claimForStop"].mockImplementation(() => claim.promise);
    await clickStop();
    adoptB();
    claim.resolve(claimSuccessA());
    await settle();

    expect(h.calls["time.create"]).not.toHaveBeenCalled();
    expectBUntouched();
    expect(h.toast.error).toHaveBeenCalledWith("widget.stoppedElsewhere");
  });

  it("frigiver et claim, der lykkes, men afvises bagefter, bundet til den claimede session (#1333)", async () => {
    // Hverken id eller startnøgle, og rækken kører uden session: ubundet claim.
    useTimerStore.setState({ sessionId: null, startOpId: null });
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: true,
      version: 1,
      sessionId: null,
      startTime: new Date(startA).toISOString(),
    });
    const claim = deferred();
    h.calls["timerSync.claimForStop"].mockImplementation(() => claim.promise);
    h.calls["timerSync.cancelStop"] = vi.fn(async () => ({
      success: true,
      version: 6,
    }));
    await clickStop();
    adoptB();
    claim.resolve({ ...claimSuccessA(), sessionId: SESSION_B, version: 5 });
    await settle();

    expect(h.calls["time.create"]).not.toHaveBeenCalled();
    expect(h.calls["timerSync.cancelStop"]).toHaveBeenCalledTimes(1);
    expect(h.calls["timerSync.cancelStop"].mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_B,
      stopId: STOP_A,
      version: 5,
      source: "web",
    });
    expectBUntouched();
  });

  it("claimer ikke B, når fanen aldrig fik A's id, og serveren allerede kører B", async () => {
    useTimerStore.setState({ sessionId: null });
    const startB = Date.now() - 2 * MIN;
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: true,
      version: 4,
      sessionId: SESSION_B,
      startTime: new Date(startB).toISOString(),
    });
    await clickStop();
    await settle();

    expect(h.calls["timerSync.claimForStop"]).not.toHaveBeenCalled();
    expect(h.calls["time.create"]).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith("widget.stoppedElsewhere");
  });

  it("binder claimet til rækkens id, når fanen aldrig fik A's id, men starten er A's", async () => {
    useTimerStore.setState({ sessionId: null });
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: true,
      version: 1,
      sessionId: SESSION_A,
      startTime: new Date(startA).toISOString(),
    });
    await clickStop();
    await settle();

    expect(h.calls["timerSync.claimForStop"].mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_A,
    });
    expect(h.calls["time.create"]).toHaveBeenCalledTimes(1);
  });

  it("bruger startnøglen, ikke B's id, når en pauset B på serveren ikke har nogen start", async () => {
    // A uden id (tabt startsvar); B er pauset på serveren med opsparet tid.
    const startOpId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    useTimerStore.setState({ sessionId: null, startOpId });
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: false,
      startTime: null,
      elapsedSeconds: 300,
      baseSeconds: 300,
      version: 4,
      sessionId: SESSION_B,
    });
    h.calls["timerSync.claimForStop"].mockResolvedValue({
      success: false,
      reason: "session_mismatch",
      version: 4,
    });
    await clickStop();
    await settle();

    const input = h.calls["timerSync.claimForStop"].mock.calls[0][0];
    expect(input).toMatchObject({ sessionOpId: startOpId });
    expect(input).not.toHaveProperty("sessionId", SESSION_B);
    expect(h.calls["time.create"]).not.toHaveBeenCalled();
  });

  it("bruger startnøglen, ikke B's id, når B kører med en start inden for et sekund af A's", async () => {
    // A uden id (tabt startsvar) er kasseret; en anden klient startede B
    // 500 ms efter A. B's start ligner A's, men B er ikke A.
    const startOpId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    useTimerStore.setState({ sessionId: null, startOpId });
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: true,
      version: 4,
      sessionId: SESSION_B,
      startTime: new Date(startA + 500).toISOString(),
    });
    h.calls["timerSync.claimForStop"].mockResolvedValue({
      success: false,
      reason: "session_mismatch",
      version: 4,
    });
    await clickStop();
    await settle();

    const input = h.calls["timerSync.claimForStop"].mock.calls[0][0];
    expect(input).toMatchObject({ sessionOpId: startOpId });
    expect(input).not.toHaveProperty("sessionId", SESSION_B);
    expect(h.calls["time.create"]).not.toHaveBeenCalled();
  });

  it("claimer ikke en pauset B, når A hverken har id eller startnøgle", async () => {
    useTimerStore.setState({ sessionId: null, startOpId: null });
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: false,
      startTime: null,
      elapsedSeconds: 300,
      baseSeconds: 300,
      version: 4,
      sessionId: SESSION_B,
    });
    await clickStop();
    await settle();

    expect(h.calls["timerSync.claimForStop"]).not.toHaveBeenCalled();
    expect(h.calls["time.create"]).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith("widget.stoppedElsewhere");
  });

  it("beholder A's lokale tid, når startnøglen aldrig nåede serveren", async () => {
    const startOpId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    useTimerStore.setState({ sessionId: null, startOpId });
    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: false,
      startTime: null,
      elapsedSeconds: 300,
      baseSeconds: 300,
      version: 4,
      sessionId: SESSION_B,
    });
    h.calls["timerSync.claimForStop"].mockResolvedValue({
      success: false,
      reason: "session_mismatch",
      version: 4,
      startNeverLanded: true,
    });
    await clickStop();
    await settle();

    expect(useTimerStore.getState()).toMatchObject({
      isRunning: true,
      description: "A",
      elapsedTime: 30 * 60,
    });
  });

  it("stopper ikke B, når B adopteres, mens A's post gemmes", async () => {
    const create = deferred();
    h.calls["time.create"].mockImplementation(() => create.promise);
    await clickStop();
    await settle();
    expect(h.calls["time.create"]).toHaveBeenCalledTimes(1);
    expect(h.calls["time.create"].mock.calls[0][0]).toMatchObject({
      timerSessionId: SESSION_A,
      stopId: STOP_A,
      description: "A",
      hours: 0.5,
    });

    adoptB();
    create.resolve({ complianceWarnings: [] });
    await settle();

    expectBUntouched();
    expect(h.calls["timerSync.confirmStop"].mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_A,
      stopId: STOP_A,
    });
  });

  it.each([
    ["claimet", "timerSync.claimForStop", 1],
    ["hentningen af tilstanden", "timerSync.getState.fetch", undefined],
  ])("får %s intet svar, lægges stoppet i køen", async (_n, path, version) => {
    h.calls[path].mockRejectedValue(new TypeError("Failed to fetch"));
    await clickStop();
    await settle();
    const { items } = useOfflineQueueStore.getState();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "timer.stop",
      sessionId: SESSION_A,
      claimingFrom: {
        startTime: expect.any(Number),
        seconds: expect.closeTo(1800, -1),
      },
      entry: { timerSessionId: SESSION_A, hours: 0.5 },
    });
    expect((items[0] as { lostClaimVersion?: number }).lostClaimVersion).toBe(
      version,
    );
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.toast.success).toHaveBeenCalledWith("widget.savedOffline");
    expect(useTimerStore.getState().isRunning).toBe(false);
  });

  it("et nyt stop efter et tabt claim-svar frigiver vores eget claim og gemmer", async () => {
    act(() => {
      useTimerStore.setState({ continuingEntryId: "entry-1" });
    });
    h.calls["timerSync.claimForStop"].mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    await clickStop();
    await settle();
    expect(h.toast.error).toHaveBeenCalledWith("widget.stopOfflineExisting");
    h.toast.error.mockClear();

    h.calls["timerSync.getState.fetch"].mockResolvedValue({
      isRunning: true,
      version: 2,
      sessionId: SESSION_A,
      intent: "stopping",
      intentFrom: "web",
    });
    h.calls["timerSync.cancelStop"] = vi.fn(async () => {
      // Rækken efter frigivelsen
      h.calls["timerSync.getState.fetch"].mockResolvedValue({
        isRunning: true,
        version: 3,
        sessionId: SESSION_A,
        intent: null,
        intentFrom: null,
      });
      return { success: true, version: 3 };
    });
    await clickStop();
    await settle();
    expect(h.calls["timerSync.cancelStop"]).toHaveBeenCalledTimes(1);
    expect(h.calls["timerSync.claimForStop"].mock.lastCall?.[0]).toMatchObject({
      expectedVersion: 3,
      sessionId: SESSION_A,
    });
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.calls["time.create"]).toHaveBeenCalledTimes(1);
    expect(getLostStopClaim()).toBeNull();
  });

  it("er serveren stadig væk ved det nye stop, følger det første claim med i køen", async () => {
    setLostStopClaim({ sessionId: SESSION_A, version: 1 });
    h.calls["timerSync.getState.fetch"].mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    await clickStop();
    await settle();
    expect(useOfflineQueueStore.getState().items).toMatchObject([
      { kind: "timer.stop", claiming: true, lostClaimVersion: 1 },
    ]);
    expect(getLostStopClaim()).toBeNull();
  });

  it("svarer serveren med en fejl, siges det, og timeren bevares", async () => {
    h.calls["timerSync.claimForStop"].mockRejectedValue(
      Object.assign(new Error("Boom"), {
        name: "TRPCClientError",
        data: { code: "INTERNAL_SERVER_ERROR" },
      }),
    );
    await clickStop();
    await settle();
    expect(h.toast.error).toHaveBeenCalledWith("widget.stopRejected");
    expect(useOfflineQueueStore.getState().items).toEqual([]);
    expect(useTimerStore.getState().isRunning).toBe(true);
  });
});
