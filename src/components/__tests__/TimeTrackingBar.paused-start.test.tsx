// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOfflineQueueStore } from "@/stores/offlineQueueStore";
import { useTimerStore } from "@/stores/timerStore";

/**
 * "Seneste" i Mere-arket, mens timeren er på pause: den rigtige bjælke, den
 * rigtige useTimerSync og den rigtige dialog. Kun tRPC, react-query og
 * realtime-kanalerne er erstattet.
 */
const h = vi.hoisted(() => ({
  server: null as null | Record<string, unknown>,
  refetch: null as null | ReturnType<typeof vi.fn>,
  claim: null as null | ReturnType<typeof vi.fn>,
  clear: null as null | ReturnType<typeof vi.fn>,
  sync: vi.fn(),
  notifyStart: vi.fn(),
  recent: null as null | {
    onSelectTask: (task: {
      projectId: string | null;
      clientId: string | null;
      description: string;
    }) => void;
  },
  saveModal: null as null | {
    isOpen: boolean;
    onClose: () => unknown;
    projectId: string | null;
    clientId: string | null;
    onProjectChange: (projectId: string, clientId: string) => void;
    onSave: (o: {
      usePrepaid: boolean;
      isBillable: boolean;
      prepaidPackageId?: string;
    }) => unknown;
  },
  toast: {
    warning: vi.fn(),
    dismiss: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/i18n/shared-text", () => ({
  sharedT: (_ns: string, key: string) => key,
}));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: async () => {},
    setQueryData: () => {},
    getQueryData: () => undefined,
    cancelQueries: async () => {},
  }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = (path: string) => ({
    mutate:
      path === "notifications.sendTimerStartNotification"
        ? h.notifyStart
        : () => {},
    mutateAsync:
      path === "timerSync.claimForStop"
        ? h.claim
        : path === "timerSync.sync"
          ? h.sync
          : path === "timerSync.clear"
            ? h.clear
            : async () => undefined,
    isPending: false,
  });
  const query = (path: string) =>
    path === "timerSync.getState"
      ? { data: undefined, refetch: h.refetch }
      : { data: undefined, isLoading: false };
  const node = (path: string[]): object =>
    new Proxy(() => node(path), {
      get: (_t, prop) => {
        const key = path.join(".");
        if (prop === "useQuery") return () => query(key);
        if (prop === "useMutation") return () => mutation(key);
        return node([...path, String(prop)]);
      },
    });
  return { trpc: node([]) };
});
vi.mock("@/hooks/useTimerRealtime", () => ({
  useTimerRealtime: () => ({ connected: false }),
}));
vi.mock("@/hooks/useTimerElectricSync", () => ({
  useTimerElectricSync: () => {},
}));
vi.mock("@/hooks/useTimerTabOwner", () => ({
  useTimerTabOwner: () => ({ isOwner: false, handover: false }),
}));
vi.mock("@/hooks/useTimerShortcuts", () => ({ useTimerShortcuts: () => {} }));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ id: "timetrack", name: "TimeTrack" }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}));
vi.mock("@/components/ui", () => ({ ConfirmDialog: () => null }));
vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/timer", () => {
  const none = () => null;
  return {
    AddTimeModal: none,
    ClientProjectSelectModal: none,
    CreateTemplateModal: none,
    DescriptionAutocomplete: none,
    MobileActionsSheet: none,
    QuickActionsDropdown: none,
    RecentTasksModal: (props: NonNullable<typeof h.recent>) => {
      h.recent = props;
      return null;
    },
    SaveTimeEntryModal: (props: NonNullable<typeof h.saveModal>) => {
      h.saveModal = props;
      return null;
    },
  };
});

const { TimeTrackingBar } = await import("../TimeTrackingBar");

const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("TimeTrackingBar: start mens timeren er på pause", () => {
  let container: HTMLElement;
  let root: Root;

  const pickRecent = () =>
    act(() => {
      h.recent?.onSelectTask({
        projectId: null,
        clientId: "client-b",
        description: "B",
      });
    });
  const click = async (testId: string) => {
    const button = document.querySelector<HTMLButtonElement>(
      `[data-testid="${testId}"]`,
    );
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  const dialog = () => document.querySelector('[data-testid="paused-start"]');
  const goOffline = () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => false,
    });
    // TanStack Query sætter en mutation på pause uden net: intet svar.
    h.clear?.mockImplementation(() => new Promise(() => {}));
  };
  const expectPauseKept = () =>
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: false,
      elapsedTime: 7_200,
      baseTime: 7_200,
      sessionId: SESSION_A,
      description: "A",
    });

  beforeEach(async () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
    for (const fn of Object.values(h.toast)) fn.mockReset();
    h.notifyStart.mockReset();
    h.sync.mockReset();
    h.sync.mockResolvedValue({ success: true, version: 7 });
    h.saveModal = null;
    h.clear = vi.fn(async () => ({ success: true, version: 9 }));
    h.claim = vi.fn(async () => ({
      success: true,
      version: 6,
      sessionId: SESSION_A,
      session: {
        projectId: null,
        clientId: "client-a",
        taskId: null,
        description: "A",
        startedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      },
    }));
    h.refetch = vi.fn(async () => ({
      isSuccess: true,
      data: {
        isRunning: false,
        intent: null,
        sessionId: SESSION_A,
        startTime: null,
        baseSeconds: 7_200,
        elapsedSeconds: 7_200,
        projectId: null,
        clientId: "client-a",
        taskId: null,
        description: "A",
        version: 5,
      },
    }));
    useOfflineQueueStore.setState({ items: [] });
    useTimerStore.getState().resetTimer();
    useTimerStore.setState({
      isRunning: false,
      sessionId: SESSION_A,
      clientId: "client-a",
      description: "A",
      startTime: null,
      sessionStartTime: Date.now() - 3 * 3_600_000,
      baseTime: 7_200,
      elapsedTime: 7_200,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(createElement(TimeTrackingBar)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    useTimerStore.getState().resetTimer();
    useOfflineQueueStore.setState({ items: [] });
  });

  it("spørger i stedet for at smide tiden væk, og melder ikke 'startet'", () => {
    pickRecent();
    expectPauseKept();
    expect(dialog()).not.toBeNull();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.notifyStart).not.toHaveBeenCalled();
  });

  it("'Fortsæt' genoptager den pausede timer og starter ikke den nye", async () => {
    pickRecent();
    await click("paused-start-continue");
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: true,
      baseTime: 7_200,
      sessionId: SESSION_A,
      description: "A",
    });
    expect(dialog()).toBeNull();
    expect(h.notifyStart).not.toHaveBeenCalled();
  });

  it("'Kassér' rydder den pausede session og starter den nye", async () => {
    pickRecent();
    await click("paused-start-discard");
    expect(h.clear?.mock.calls[0][0]).toMatchObject({ sessionId: SESSION_A });
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: true,
      elapsedTime: 0,
      description: "B",
    });
    expect(h.toast.success).toHaveBeenCalledWith("bar.started");
    expect(h.notifyStart).toHaveBeenCalledTimes(1);
  });

  it("'Gem' åbner gem-dialogen, og den nye timer starter først, når tiden er gemt", async () => {
    pickRecent();
    await click("paused-start-save");
    expect(h.saveModal?.isOpen).toBe(true);
    expect(useTimerStore.getState().description).toBe("A");
    expect(h.toast.success).not.toHaveBeenCalledWith("bar.started");
    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: true,
      elapsedTime: 0,
      description: "B",
    });
    expect(h.toast.success).toHaveBeenCalledWith("bar.started");
  });

  it("annulleres gem-dialogen, starter den nye timer ikke", async () => {
    pickRecent();
    await click("paused-start-save");
    await act(async () => {
      await h.saveModal?.onClose();
    });
    expect(useTimerStore.getState().description).toBe("A");
    expect(h.toast.success).not.toHaveBeenCalledWith("bar.started");
  });

  it("en genoptaget pause bærer ikke 'afvis ved pause', som ville ramme den selv", async () => {
    pickRecent();
    await click("paused-start-continue");
    expect(h.sync.mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_A,
      baseSeconds: 7_200,
    });
    expect(h.sync.mock.calls[0][0].refusePaused).toBeFalsy();
  });

  it("når rydningen dør undervejs, bærer den nye start selv den kasserede session", async () => {
    h.clear?.mockRejectedValue(new TypeError("Failed to fetch"));
    pickRecent();
    await click("paused-start-discard");
    expect(h.sync.mock.calls[0][0]).toMatchObject({
      isRunning: true,
      description: "B",
      refusePaused: true,
      discardsSessionId: SESSION_A,
    });
  });

  it("kan en ældre pause uden id ikke ryddes, bevares den, og det siges", async () => {
    useTimerStore.setState({ sessionId: null, legacyPauseVersion: 5 });
    h.clear?.mockRejectedValue(new TypeError("Failed to fetch"));
    pickRecent();
    await click("paused-start-discard");
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: false,
      elapsedTime: 7_200,
      description: "A",
    });
    expect(h.toast.error).toHaveBeenCalledWith("pausedStart.discardFailed");
  });

  it("offline kasseres en session, der kun findes her, uden at vente på serveren", async () => {
    useTimerStore.setState({ sessionId: null, startOpId: "op-a" });
    goOffline();
    useOfflineQueueStore.getState().enqueue({
      kind: "timer.start",
      opId: "op-a",
      payload: {
        startTime: 1,
        sessionStartTime: 1,
        elapsedSeconds: 0,
        baseSeconds: 0,
        projectId: null,
        clientId: "client-a",
        taskId: null,
        description: "A",
      },
    });
    pickRecent();
    await click("paused-start-discard");
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: true,
      elapsedTime: 0,
      description: "B",
    });
    expect(useOfflineQueueStore.getState().items).toMatchObject([
      { kind: "timer.start", payload: { description: "B" } },
    ]);
  });

  it("offline kan en ældre pause uden id ikke kasseres: det siges straks, og intet sendes senere", async () => {
    useTimerStore.setState({ sessionId: null, legacyPauseVersion: 5 });
    goOffline();
    pickRecent();
    await click("paused-start-discard");
    expect(h.toast.error).toHaveBeenCalledWith("pausedStart.discardFailed");
    expect(h.clear).not.toHaveBeenCalled();
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: false,
      elapsedTime: 7_200,
      description: "A",
    });
  });

  describe("pausen ligger på en anden enhed", () => {
    const refused = {
      success: false,
      reason: "paused_session",
      version: 5,
      paused: {
        sessionId: SESSION_A,
        seconds: 50_000,
        projectId: null,
        clientId: "client-a",
        taskId: null,
        description: "A",
      },
    };
    const startB = async (elapsed: number) => {
      act(() => useTimerStore.getState().resetTimer());
      h.sync.mockResolvedValue(refused);
      await act(async () => {
        useTimerStore.getState().startTimer({ description: "B" });
        const start = Date.now() - elapsed * 1_000;
        useTimerStore.setState({
          startTime: start,
          sessionStartTime: start,
          elapsedTime: elapsed,
        });
        await vi.advanceTimersByTimeAsync(0);
      });
    };

    it("viser den pausede timer, også over 12 timer, og spørger", async () => {
      await startB(3);
      expect(useTimerStore.getState()).toMatchObject({
        isRunning: false,
        elapsedTime: 50_000,
        baseTime: 50_000,
        sessionId: SESSION_A,
        description: "A",
      });
      expect(dialog()).not.toBeNull();
      expect(useOfflineQueueStore.getState().items).toEqual([]);

      // Valget "kassér" starter den afviste timer igen.
      h.sync.mockResolvedValue({ success: true, version: 8, sessionId: "s" });
      await click("paused-start-discard");
      expect(useTimerStore.getState()).toMatchObject({
        isRunning: true,
        description: "B",
      });
    });

    it("har den afviste timer kørt længe, gemmes dens tid som en post", async () => {
      await startB(1_800);
      expect(useTimerStore.getState().description).toBe("A");
      expect(useOfflineQueueStore.getState().items).toMatchObject([
        { kind: "time.create", entry: { description: "B", hours: 0.5 } },
      ]);
      expect(h.toast.warning.mock.calls[0][0]).toBe("offlineSync.pausedSaved");
    });
  });
});
