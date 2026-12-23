// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drainQueue } from "@/lib/offline/replay";
import type { ServerConfirmation } from "@/lib/timer/server-confirmation";
import {
  discardCancelledStart,
  useOfflineQueueStore,
} from "@/stores/offlineQueueStore";
import { useTimerStore } from "@/stores/timerStore";

/**
 * Den rigtige useTimerSync: afstemningen sætter serverbekræftelsen, og fokus
 * glemmer den straks, også mens serverens svar stadig er undervejs (#1324).
 * Kun tRPC, react-query og realtime-kanalerne er erstattet.
 */
const h = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  refetch: null as null | ReturnType<typeof vi.fn>,
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: async () => {},
    setQueryData: () => {},
    getQueryData: () => undefined,
    cancelQueries: async () => {},
  }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const hooks: Record<string, unknown> = {
    useQuery: () => ({ data: undefined, refetch: h.refetch }),
    useMutation: () => ({
      mutate: () => {},
      mutateAsync: h.mutateAsync,
      isPending: false,
    }),
  };
  const node: object = new Proxy(() => node, {
    get: (_t, prop) => hooks[prop as string] ?? node,
  });
  return { trpc: node };
});
vi.mock("../useTimerRealtime", () => ({
  useTimerRealtime: () => ({ connected: false }),
}));
vi.mock("../useTimerElectricSync", () => ({
  useTimerElectricSync: () => {},
}));
vi.mock("../useTimerTabOwner", () => ({
  useTimerTabOwner: () => ({ isOwner: false, handover: false }),
}));

const { useTimerSync } = await import("../useTimerSync");

const HOUR = 3600;

let confirmation: ServerConfirmation;
let sync: ReturnType<typeof useTimerSync>;
function Probe() {
  sync = useTimerSync();
  confirmation = sync.serverConfirmation;
  return null;
}

describe("useTimerSync: serverbekræftelse (#1324)", () => {
  let container: HTMLElement;
  let root: Root;
  let startedAt: number;

  const serverRead = () => ({
    isSuccess: true,
    data: {
      isRunning: true,
      intent: null,
      sessionId: "s1",
      startTime: new Date(startedAt).toISOString(),
      baseSeconds: 0,
      elapsedSeconds: 0,
      sessionStartTime: new Date(startedAt).toISOString(),
      projectId: null,
      clientId: null,
      taskId: null,
      description: "",
      version: 1,
    },
  });
  const confirmed = () =>
    confirmation.elapsedSeconds(useTimerStore.getState(), Date.now());

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    startedAt = Date.now() - 11 * HOUR * 1000;
    useTimerStore.getState().resetTimer();
    useTimerStore.setState({
      isRunning: true,
      sessionId: "s1",
      startTime: startedAt,
      sessionStartTime: startedAt,
      baseTime: 0,
      elapsedTime: 11 * HOUR,
    });
    h.mutateAsync.mockClear();
    h.refetch = vi.fn(async () => serverRead());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    useTimerStore.getState().resetTimer();
  });

  it.each([
    { success: true, sessionId: "example-session", version: 1 },
    { success: false, reason: "already_running", version: 2 },
  ])(
    "discards a paused example without unbound writes (start success=$success)",
    async (result) => {
      useTimerStore.getState().resetTimer();
      act(() => root.render(createElement(Probe)));
      let respond!: (result: unknown) => void;
      let active = "other-session";
      h.mutateAsync
        .mockReset()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              respond = resolve;
            }),
        )
        .mockImplementation(async (input) => {
          if (!input.sessionOpId || input.sessionOpId === "other-operation")
            active = "";
          return { success: false };
        });
      act(() => {
        useTimerStore.getState().startTimer({ projectId: "example" });
      });
      const { sessionId, startOpId, resetTimer } = useTimerStore.getState();
      expect(startOpId).toBeTruthy();
      act(() => {
        useTimerStore.getState().pauseTimer();
        void sync.syncToServer();
      });
      act(() => resetTimer());
      const cleared = sync.clearServerState(sessionId, startOpId);
      expect(h.mutateAsync).toHaveBeenCalledTimes(1);
      await act(async () => {
        respond(result);
        await cleared;
      });
      expect(h.mutateAsync.mock.calls).toEqual([
        [expect.objectContaining({ isRunning: true, clientOpId: startOpId })],
        [{ source: "web", sessionOpId: startOpId }],
      ]);
      expect(active).toBe("other-session");
    },
  );

  it("targets the recovered legacy pause by its original version", async () => {
    useTimerStore.getState().resetTimer();
    h.mutateAsync.mockReset().mockResolvedValue({ success: true, version: 8 });
    h.refetch = vi.fn(async () => ({
      isSuccess: true,
      data: {
        ...serverRead().data,
        isRunning: false,
        startTime: null,
        sessionId: null,
        elapsedSeconds: 120,
        baseSeconds: 120,
        version: 7,
      },
    }));
    act(() => root.render(createElement(Probe)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const pause = useTimerStore.getState();
    expect(pause.elapsedTime).toBe(120);
    act(() => pause.resetTimer());
    await sync.clearServerState(
      pause.sessionId,
      pause.startOpId,
      pause.legacyPauseVersion,
    );
    expect(h.mutateAsync.mock.calls).toEqual([
      [{ source: "web", legacyPauseVersion: 7 }],
    ]);
  });

  it.each([
    { projectId: "example", version: null, expected: 7 },
    { projectId: "other", version: null, expected: null },
    { projectId: "example", version: 5, expected: 5 },
  ])(
    "reconciles a stored pause in $projectId at version $version",
    async ({ projectId, version, expected }) => {
      useTimerStore.getState().resetTimer();
      localStorage.setItem(
        "timer-storage",
        JSON.stringify({
          version: 0,
          state: {
            projectId,
            sessionStartTime: startedAt,
            baseTime: 120,
            elapsedTime: 120,
            legacyPauseVersion: version ?? undefined,
          },
        }),
      );
      await useTimerStore.persist.rehydrate();
      h.mutateAsync.mockReset().mockResolvedValue({ success: true });
      const data = {
        ...serverRead().data,
        projectId: "example",
        isRunning: false,
        sessionId: null,
        startTime: null,
        elapsedSeconds: 120,
        baseSeconds: 120,
        version: 7,
      };
      h.refetch = vi
        .fn(async () => ({ isSuccess: true, data }))
        .mockResolvedValueOnce({
          isSuccess: false,
          data: { ...data, version: 5 },
        });
      act(() => root.render(createElement(Probe)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(useTimerStore.getState().legacyPauseVersion ?? null).toBe(version);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(h.refetch).toHaveBeenCalledTimes(2);
      const pause = useTimerStore.getState();
      expect(pause.sessionStartTime).toBe(startedAt);
      act(() => pause.resetTimer());
      await sync.clearServerState(
        pause.sessionId,
        pause.startOpId,
        pause.legacyPauseVersion,
      );
      expect(h.mutateAsync.mock.calls).toEqual(
        expected === null
          ? []
          : [[{ source: "web", legacyPauseVersion: expected }]],
      );
    },
  );

  function mockLocks() {
    const locks = new Map<string, Promise<void>>();
    const request = async (name: string, run: () => Promise<void>) => {
      const next = (locks.get(name) ?? Promise.resolve()).then(run);
      locks.set(name, next);
      await next;
    };
    return { request };
  }

  it("skips an unsent start when Stop interrupts a locked time.create", async () => {
    const queue = useOfflineQueueStore.getState();
    const locks = mockLocks();
    vi.stubGlobal("navigator", { onLine: false, locks });
    try {
      useTimerStore.getState().resetTimer();
      h.mutateAsync.mockReset().mockResolvedValue({ success: true });
      act(() => root.render(createElement(Probe)));
      queue.enqueue({
        kind: "time.create",
        opId: "entry",
        entry: { description: "Support", date: "2026-10-01", hours: 1 },
      });
      act(() => {
        useTimerStore.getState().startTimer({ projectId: "example" });
      });
      const timer = useTimerStore.getState();
      expect(useOfflineQueueStore.getState().items.map((i) => i.opId)).toEqual([
        "entry",
        timer.startOpId,
      ]);
      let finishEntry!: () => void;
      const response = new Promise<void>((resolve) => {
        finishEntry = resolve;
      });
      const syncStart = vi.fn(async () => ({
        success: true as const,
        version: 1,
      }));
      const replay = locks.request("timetrack-offline-queue", async () => {
        await drainQueue(
          {
            discardCancelledStart,
            getItems: () => useOfflineQueueStore.getState().items,
            setItems: queue.setItems,
            setInFlight: queue.setInFlight,
          },
          {
            syncStart,
            createEntry: async () => response,
            getTimerState: vi.fn(),
            syncState: vi.fn(),
            claimForStop: vi.fn(),
            confirmStop: vi.fn(),
            cancelStop: vi.fn(),
          },
        );
      });
      await Promise.resolve();
      expect(useOfflineQueueStore.getState().inFlightOpId).toBe("entry");
      act(() => timer.resetTimer());
      const clear = sync.clearServerState(null, timer.startOpId);
      finishEntry();
      await Promise.all([replay, clear]);
      expect(syncStart).not.toHaveBeenCalled();
      expect(h.mutateAsync).toHaveBeenCalledWith({
        source: "web",
        sessionOpId: timer.startOpId,
      });
      expect(useOfflineQueueStore.getState().items).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      queue.setItems([]);
    }
  });

  it("waits for another tab to finish replaying the discarded start", async () => {
    const queue = useOfflineQueueStore.getState();
    // Tab B holds the replay lock. Its inFlightOpId is private to B.
    let finishStart!: () => void;
    const response = new Promise<void>((resolve) => {
      finishStart = resolve;
    });
    const { request } = mockLocks();
    vi.stubGlobal("navigator", { onLine: false, locks: { request } });
    try {
      useTimerStore.getState().resetTimer();
      act(() => root.render(createElement(Probe)));
      act(() => {
        useTimerStore.getState().startTimer({ projectId: "example" });
      });
      const timer = useTimerStore.getState();
      let items = useOfflineQueueStore.getState().items;
      expect(items[0].opId).toBe(timer.startOpId);
      let active: string | null = null;
      h.mutateAsync.mockReset().mockImplementation(async ({ sessionOpId }) => {
        if (active === sessionOpId) active = null;
        return { success: true };
      });
      let sent = false;
      const replay = request("timetrack-offline-queue", async () => {
        await drainQueue(
          {
            getItems: () => items,
            setItems: (next) => {
              items = next;
            },
            setInFlight: vi.fn(),
          },
          {
            syncStart: async ({ clientOpId }) => {
              sent = true;
              await response;
              active = clientOpId;
              return { success: true, version: 1 };
            },
            getTimerState: vi.fn(),
            syncState: vi.fn(),
            claimForStop: vi.fn(),
            confirmStop: vi.fn(),
            cancelStop: vi.fn(),
            createEntry: vi.fn(),
          },
        );
      });
      await Promise.resolve();
      expect(sent).toBe(true);
      act(() => timer.resetTimer());
      const clear = sync.clearServerState(null, timer.startOpId);
      const earlyWrites = h.mutateAsync.mock.calls.length;
      finishStart();
      await Promise.all([replay, clear]);
      expect(earlyWrites).toBe(0);
      expect(h.mutateAsync.mock.calls).toEqual([
        [{ source: "web", sessionOpId: timer.startOpId }],
      ]);
      expect(active).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      queue.setItems([]);
    }
  });

  it("skips the discarded example when replaying offline starts on reconnect", async () => {
    const queue = useOfflineQueueStore.getState();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      useTimerStore.getState().resetTimer();
      h.mutateAsync.mockReset().mockResolvedValue({ success: false });
      act(() => root.render(createElement(Probe)));
      act(() => {
        useTimerStore.getState().startTimer({ projectId: "example" });
      });
      const timer = useTimerStore.getState();
      const [start] = useOfflineQueueStore.getState().items;
      if (start?.kind !== "timer.start")
        throw new Error("Missing offline start");
      expect(start.opId).toBe(timer.startOpId);
      queue.enqueue({
        kind: "timer.start",
        opId: "other",
        payload: {
          ...start.payload,
          projectId: "other",
          sessionStartTime: start.payload.sessionStartTime + 1,
        },
      });
      act(() => timer.resetTimer());
      await sync.clearServerState(timer.sessionId, timer.startOpId);
      online.mockReturnValue(true);
      const syncStart = vi.fn(async () => ({
        success: true as const,
        version: 1,
      }));
      await drainQueue(
        {
          getItems: () => useOfflineQueueStore.getState().items,
          setItems: queue.setItems,
          setInFlight: queue.setInFlight,
        },
        {
          syncStart,
          getTimerState: vi.fn(),
          syncState: vi.fn(),
          claimForStop: vi.fn(),
          confirmStop: vi.fn(),
          cancelStop: vi.fn(),
          createEntry: vi.fn(),
        },
      );
      expect(syncStart.mock.calls).toEqual([
        [expect.objectContaining({ clientOpId: "other" })],
      ]);
      expect(useOfflineQueueStore.getState().items).toEqual([]);
    } finally {
      online.mockRestore();
      queue.setItems([]);
    }
  });

  it("waits for a replay already in flight before clearing its operation", async () => {
    const queue = useOfflineQueueStore.getState();
    useTimerStore.getState().resetTimer();
    h.mutateAsync.mockReset().mockResolvedValue({ success: true });
    act(() => root.render(createElement(Probe)));
    queue.setInFlight("replaying");
    const cleared = sync.clearServerState(null, "replaying");
    const writesBeforeResponse = h.mutateAsync.mock.calls.length;
    queue.setInFlight(null);
    await cleared;
    expect(writesBeforeResponse).toBe(0);
    expect(h.mutateAsync.mock.calls).toEqual([
      [{ source: "web", sessionOpId: "replaying" }],
    ]);
  });

  it.each([0, 120])(
    "overtager serverens pause på %i s ved genåbning af samme session",
    async (seconds) => {
      h.refetch?.mockResolvedValue({
        isSuccess: true,
        data: {
          ...serverRead().data,
          isRunning: false,
          startTime: null,
          sessionStartTime: null,
          elapsedSeconds: seconds,
          baseSeconds: seconds,
          lastSyncedFrom: "server_auto_pause",
          lastSyncedAt: new Date(
            startedAt + seconds * 1000 + 100,
          ).toISOString(),
        },
      });
      act(() => root.render(createElement(Probe)));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(h.mutateAsync).not.toHaveBeenCalled();
      expect(useTimerStore.getState()).toMatchObject({
        isRunning: false,
        startTime: null,
        sessionId: "s1",
        sessionStartTime: startedAt,
        elapsedTime: seconds,
        baseTime: seconds,
      });
    },
  );

  it("bekræfter efter afstemning og glemmer det straks ved fokus", async () => {
    act(() => root.render(createElement(Probe)));
    expect(confirmed()).toBeNull();

    // Afstemningen ved indlæsning bekræfter serverens starttid.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(h.refetch).toHaveBeenCalled();
    expect(confirmed()).toBeGreaterThanOrEqual(11 * HOUR);

    // Fokus: serverens svar hænger, men bekræftelsen er væk med det samme.
    let answer: (v: ReturnType<typeof serverRead>) => void = () => {};
    h.refetch?.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(confirmed()).toBeNull();

    // Svaret lander: bekræftet igen.
    await act(async () => {
      answer(serverRead());
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(confirmed()).toBeGreaterThanOrEqual(11 * HOUR);
  });
});
