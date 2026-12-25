// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLostStopClaim } from "@/lib/timer/web-session";
import { useOfflineQueueStore } from "@/stores/offlineQueueStore";
import { useTimerStore } from "@/stores/timerStore";

// A tab that shows a timer from another device: what it shows, and what it
// writes back. Only tRPC, react-query and the realtime channels are replaced.
const h = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  refetch: vi.fn(),
  signal: () => {},
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const hooks: Record<string, unknown> = {
    useQuery: () => ({ data: undefined, refetch: h.refetch }),
    useMutation: () => ({ mutateAsync: h.mutateAsync, isPending: false }),
  };
  const node: object = new Proxy(() => node, {
    get: (_t, prop) => hooks[prop as string] ?? node,
  });
  return { trpc: node };
});
vi.mock("../useTimerRealtime", () => ({
  useTimerRealtime: (onSignal: () => void) => {
    h.signal = onSignal;
    return { connected: false };
  },
}));
// Not logged in: the queue hook only follows what other tabs store
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
vi.mock("../useTimerElectricSync", () => ({ useTimerElectricSync: () => {} }));
vi.mock("../useTimerTabOwner", () => ({
  useTimerTabOwner: () => ({ isOwner: true, handover: false }),
}));

const { useTimerSync } = await import("../useTimerSync");
const { useOfflineQueueSync } = await import("../useOfflineQueueSync");

let sync: ReturnType<typeof useTimerSync>;
function Probe() {
  sync = useTimerSync();
  useOfflineQueueSync();
  return null;
}

const HOUR = 3600;

describe("useTimerSync: adopting another device's timer", () => {
  let container: HTMLElement;
  let root: Root;
  let row: Record<string, unknown>;

  const server = (over: Record<string, unknown>) => {
    row = {
      isRunning: true,
      intent: null,
      sessionId: "s1",
      startTime: null,
      baseSeconds: 0,
      elapsedSeconds: 0,
      projectId: null,
      clientId: null,
      taskId: null,
      description: "",
      version: 1,
      lastSyncedFrom: "web",
      ...over,
    };
  };
  const mount = async () => {
    act(() => root.render(createElement(Probe)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
  };
  const reconcile = async () => {
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    useTimerStore.getState().resetTimer();
    useOfflineQueueStore.setState({ items: [] });
    h.mutateAsync
      .mockReset()
      .mockResolvedValue({ success: true, sessionId: "s1", version: 2 });
    h.refetch
      .mockReset()
      .mockImplementation(async () => ({ isSuccess: true, data: row }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useTimerStore.getState().resetTimer();
  });

  // 437 ms past a whole second, after an earlier period of half an hour
  const start = () => Math.floor(Date.now() / 1000) * 1000 - 600_000 - 563;

  const expectUntouched = (startTime: number, elapsed = 2400) => {
    const timer = useTimerStore.getState();
    expect(timer).toMatchObject({ startTime, baseTime: 1800 });
    expect(Math.abs(timer.elapsedTime - elapsed)).toBeLessThanOrEqual(1);
    timer.tick();
    expect(
      Math.abs(useTimerStore.getState().elapsedTime - elapsed),
    ).toBeLessThanOrEqual(1);
    for (const [input] of h.mutateAsync.mock.calls) {
      expect(input).toMatchObject({ startTime, baseSeconds: 1800 });
    }
  };

  it("sends the start and base back unchanged from an empty tab", async () => {
    const startTime = start();
    server({ startTime: new Date(startTime).toISOString(), baseSeconds: 1800 });
    await mount();
    expect(h.mutateAsync).toHaveBeenCalled();
    expectUntouched(startTime);
  });

  it("keeps the start of a timer that began this second", async () => {
    const startTime = Date.now() - 40;
    server({ startTime: new Date(startTime).toISOString() });
    await mount();
    expect(useTimerStore.getState().startTime).toBe(startTime);
  });

  it("keeps them when a reloaded tab takes the server's timer", async () => {
    const startTime = start();
    server({
      startTime: new Date(startTime).toISOString(),
      baseSeconds: 1800,
      lastSyncedAt: new Date().toISOString(),
    });
    useTimerStore.setState({
      isRunning: true,
      sessionId: "s1",
      startTime: startTime - 1_800_000,
      sessionStartTime: startTime - 1_800_000,
      elapsedTime: 2400,
    });
    await mount();
    expectUntouched(startTime);
  });

  it("follows a pause and resume made on another device", async () => {
    const first = Date.now() - 2_400_000;
    server({ startTime: new Date(first).toISOString() });
    await mount();
    h.mutateAsync.mockClear();

    const startTime = start();
    server({
      startTime: new Date(startTime).toISOString(),
      baseSeconds: 1800,
      version: 3,
    });
    await reconcile();
    expectUntouched(startTime);
  });

  it("never counts backwards from a start slightly in the future", async () => {
    server({
      startTime: new Date(Date.now() + 5_000).toISOString(),
      baseSeconds: 1800,
    });
    await mount();
    useTimerStore.getState().tick();
    expect(useTimerStore.getState().elapsedTime).toBe(1800);
  });

  it("follows a moved start that leaves the elapsed time unchanged", async () => {
    server({ startTime: new Date(start() - 1_800_000).toISOString() });
    await mount();
    h.mutateAsync.mockClear();
    const startTime = start();
    server({
      startTime: new Date(startTime).toISOString(),
      baseSeconds: 1800,
      version: 3,
    });
    await reconcile();
    expectUntouched(startTime);
  });

  it.each([
    ["running", true],
    ["paused", false],
  ])("shows a %s timer of 13 hours in an empty tab", async (_s, isRunning) => {
    server(
      isRunning
        ? { startTime: new Date(Date.now() - 13 * HOUR * 1000).toISOString() }
        : {
            isRunning: false,
            elapsedSeconds: 13 * HOUR,
            baseSeconds: 13 * HOUR,
          },
    );
    await mount();
    const timer = useTimerStore.getState();
    expect(timer.isRunning).toBe(isRunning);
    expect(timer.sessionId).toBe("s1");
    expect(Math.abs(timer.elapsedTime - 13 * HOUR)).toBeLessThanOrEqual(1);
  });

  it("follows another device onto a timer of 13 hours", async () => {
    server({ startTime: new Date(Date.now() - 60_000).toISOString() });
    await mount();
    server({
      startTime: new Date(Date.now() - 13 * HOUR * 1000).toISOString(),
      version: 3,
    });
    await reconcile();
    expect(
      Math.abs(useTimerStore.getState().elapsedTime - 13 * HOUR),
    ).toBeLessThanOrEqual(1);
  });

  describe("a pause without a connection", () => {
    const queued = () => useOfflineQueueStore.getState().items;
    const online = (value: boolean) =>
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
    afterEach(() => {
      vi.restoreAllMocks();
      useOfflineQueueStore.setState({ items: [] });
    });
    const runForAnHour = async () => {
      const startTime = Date.now() - HOUR * 1000;
      server({ startTime: new Date(startTime).toISOString() });
      await mount();
      return startTime;
    };

    it("is queued, and survives the reconnect", async () => {
      const startTime = await runForAnHour();
      online(false);
      await act(async () => {
        useTimerStore.getState().pauseTimer();
        await sync.syncToServer();
      });
      expect(queued()).toEqual([
        expect.objectContaining({
          kind: "timer.state",
          sessionId: "s1",
          serverStartTime: startTime,
          knownVersion: 2,
          payload: expect.objectContaining({
            isRunning: false,
            startTime: null,
            baseSeconds: HOUR,
          }),
        }),
      ]);
      // The server still has it running; the tab must not pick that up again
      online(true);
      await reconcile();
      expect(useTimerStore.getState().isRunning).toBe(false);
    });

    it("becomes one change together with the resume", async () => {
      await runForAnHour();
      online(false);
      await act(async () => {
        useTimerStore.getState().pauseTimer();
        await sync.syncToServer();
      });
      await act(async () => useTimerStore.getState().resumeTimer());
      const { startTime } = useTimerStore.getState();
      expect(queued()).toHaveLength(1);
      expect(queued()[0]).toMatchObject({
        payload: { isRunning: true, startTime, baseSeconds: HOUR },
      });
    });

    it("is queued when the request dies on a bad connection", async () => {
      await runForAnHour();
      vi.spyOn(console, "error").mockImplementation(() => {});
      h.mutateAsync.mockRejectedValue(new TypeError("Failed to fetch"));
      await act(async () => {
        await sync.syncToServer({ background: true });
      });
      expect(queued()).toEqual([]);
      await act(async () => {
        useTimerStore.getState().pauseTimer();
        await sync.syncToServer();
      });
      expect(queued()).toHaveLength(1);
    });

    it("is queued while the server has not answered a stop", async () => {
      await runForAnHour();
      setLostStopClaim({ sessionId: "s1", version: 2 });
      h.refetch.mockResolvedValue({ isSuccess: false, data: undefined });
      await act(async () => {
        useTimerStore.getState().pauseTimer();
        await sync.syncToServer();
      });
      setLostStopClaim(null);
      expect(queued()).toEqual([
        expect.objectContaining({ kind: "timer.state", lostClaimVersion: 2 }),
      ]);
    });

    it("is not sent after the timer has been reset", async () => {
      await runForAnHour();
      online(false);
      await act(async () => {
        useTimerStore.getState().pauseTimer();
        await sync.syncToServer();
        await sync.clearServerState("s1", null);
      });
      expect(queued()).toEqual([]);
    });
  });

  it.each(["is answered", "is sent again after no answer"])(
    "shows a stop from another tab as soon as its confirmation %s",
    async (title) => {
      server({ startTime: new Date(Date.now() - HOUR * 1000).toISOString() });
      await mount();
      expect(useTimerStore.getState().isRunning).toBe(true);

      // The other tab: its own copy of the store on the same localStorage
      vi.resetModules();
      const other = await import("@/stores/offlineQueueStore");
      other.useOfflineQueueStore.setState({ ownerUserId: "user-1" });
      const storageEvent = () =>
        act(async () => {
          // key null: this tab reads the queue again, whatever changed
          window.dispatchEvent(new StorageEvent("storage", { key: null }));
          await vi.advanceTimersByTimeAsync(0);
        });
      let answer: () => void = () => {};
      let cutOff: (e: Error) => void = () => {};
      const sent = other
        .sendStopConfirm(
          { version: 2, sessionId: "s1", stopId: "stop-1" },
          () =>
            new Promise<void>((resolve, reject) => {
              answer = resolve;
              cutOff = reject;
            }),
        )
        .catch(() => {});
      await storageEvent();
      expect(useOfflineQueueStore.getState().items).toHaveLength(1);
      if (title !== "is answered") {
        cutOff(new TypeError("Failed to fetch"));
        await sent;
        await storageEvent();
      }

      // The server sends its signal before it answers the other tab
      server({ isRunning: false, sessionId: null, version: 3 });
      await act(async () => {
        h.signal();
        await vi.advanceTimersByTimeAsync(0);
      });
      if (title === "is answered") {
        answer();
        await sent;
      } else {
        other.useOfflineQueueStore.getState().setItems([]);
      }
      await storageEvent();

      expect(useTimerStore.getState()).toMatchObject({
        isRunning: false,
        sessionId: null,
        elapsedTime: 0,
      });
    },
  );
});
