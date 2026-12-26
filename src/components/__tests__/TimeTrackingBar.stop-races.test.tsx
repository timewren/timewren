// @vitest-environment happy-dom
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drainQueue } from "@/lib/offline/replay";
import { setLostStopClaim } from "@/lib/timer/web-session";
import { useOfflineQueueStore } from "@/stores/offlineQueueStore";
import { timerPausedAt, useTimerStore } from "@/stores/timerStore";

/**
 * Stopvejen gennem den rigtige TimeTrackingBar og den rigtige useTimerSync
 * (#1333). Kun tRPC, react-query og realtime-kanalerne er erstattet; testen
 * styrer serverens svar og hvornår claimet svarer.
 */
const h = vi.hoisted(() => ({
  server: null as null | Record<string, unknown>,
  refetch: null as null | ReturnType<typeof vi.fn>,
  claim: null as null | ReturnType<typeof vi.fn>,
  cancel: null as null | ReturnType<typeof vi.fn>,
  clear: null as null | ReturnType<typeof vi.fn>,
  create: null as null | ReturnType<typeof vi.fn>,
  confirm: null as null | ReturnType<typeof vi.fn>,
  autoPause: 120 as number | null,
  onActive: null as null | (() => void),
  idleDetectedAt: null as null | string,
  saveModal: null as null | {
    isOpen: boolean;
    onClose: () => unknown;
    hours: number;
    longSession?: { endTime: Date } | null;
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

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@tanstack/react-query", () => ({
  onlineManager: { isOnline: () => true },
  useQueryClient: () => ({
    invalidateQueries: async () => {},
    setQueryData: () => {},
    getQueryData: () => undefined,
    cancelQueries: async () => {},
  }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const readServer = () =>
    (h.refetch as unknown as () => Promise<{ data: unknown }>)();
  const mutation = (path: string) => ({
    mutate: () => {},
    mutateAsync:
      path === "timerSync.claimForStop"
        ? h.claim
        : path === "timerSync.cancelStop"
          ? h.cancel
          : path === "timerSync.clear"
            ? h.clear
            : path === "time.create"
              ? h.create
              : path === "timerSync.confirmStop"
                ? h.confirm
                : path === "timerSync.reportIdle"
                  ? async () => ({ idleDetectedAt: h.idleDetectedAt })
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
        // Opslagene før et langt stop (StopAtLastActivityDialog)
        if (prop === "fetch" && key.endsWith("timerSync.getIdleSettings"))
          return async () => ({ autoPauseAfterMinutes: h.autoPause });
        if (prop === "fetch" && key.endsWith("timerSync.getState"))
          return async () => (await readServer()).data;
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
vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useLocale: () => "da",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}));
vi.mock("@/components/ui", () => ({
  ConfirmDialog: () => null,
  Modal: (props: { isOpen: boolean; children: ReactNode }) =>
    props.isOpen ? props.children : null,
}));
vi.mock("@/hooks/useIdleDetection", () => ({
  useIdleDetection: (options: { onActive: () => void }) => {
    h.onActive = options.onActive;
    return { isIdle: false };
  },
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
    RecentTasksModal: none,
    SaveTimeEntryModal: (props: NonNullable<typeof h.saveModal>) => {
      h.saveModal = props;
      return null;
    },
  };
});

const { TimeTrackingBar } = await import("../TimeTrackingBar");
const { TimerEnhancements } = await import("../TimerEnhancements");

const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STOP_A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MIN = 60_000;

describe("TimeTrackingBar: stop mod en session, der er afløst (#1333)", () => {
  let container: HTMLElement;
  let root: Root;
  let online: boolean;
  let startA: number;

  const serverRunning = (
    sessionId: string,
    startedAt: number,
    version: number,
    projectId: string,
  ) => ({
    isSuccess: true,
    data: {
      isRunning: true,
      intent: null as string | null,
      intentFrom: null as string | null,
      sessionId,
      startTime: new Date(startedAt).toISOString(),
      sessionStartTime: new Date(startedAt).toISOString(),
      baseSeconds: 0,
      elapsedSeconds: 0,
      projectId,
      clientId: null,
      taskId: null,
      description: "",
      version,
      lastSyncedAt: new Date().toISOString(),
    },
  });
  const serverSays = (answer: ReturnType<typeof serverRunning>) => {
    h.refetch?.mockImplementation(async () => answer);
  };
  /** Som afstemningen ved fokus (efter 2 s-grænsen). */
  const reconcile = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(50);
    });
  };
  const clickStop = async () => {
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="timer-save"]',
    );
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  beforeEach(async () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    online = true;
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => online,
    });
    sessionStorage.clear();
    for (const fn of Object.values(h.toast)) fn.mockReset();
    h.saveModal = null;
    setLostStopClaim(null);
    useOfflineQueueStore.setState({ items: [] });
    useTimerStore.getState().resetTimer();
    startA = Date.now() - 30 * MIN;
    useTimerStore.setState({
      isRunning: true,
      sessionId: SESSION_A,
      projectId: "project-a",
      startTime: startA,
      sessionStartTime: startA,
      baseTime: 0,
      elapsedTime: 30 * 60,
    });
    h.refetch = vi.fn();
    serverSays(serverRunning(SESSION_A, startA, 1, "project-a"));
    h.claim = vi.fn();
    h.cancel = vi.fn(async () => ({ success: true, version: 9 }));
    h.clear = vi.fn(async () => ({ success: true, version: 9 }));
    h.create = vi.fn(async () => ({ id: "entry-a" }));
    h.confirm = vi.fn(async () => ({ success: true, version: 9 }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(createElement(TimeTrackingBar)));
    // Afstemningen ved indlæsning: serveren bekræfter A.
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

  it("Escape-annullering rydder også serverens session (#1424)", async () => {
    await act(async () => {
      window.dispatchEvent(new Event("timer-cancel-shortcut"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useTimerStore.getState().isRunning).toBe(false);
    expect(h.clear).toHaveBeenCalledWith(
      expect.objectContaining({ source: "web", sessionId: SESSION_A }),
    );
  });

  it("claimet fjerner aktiviteten, når serverens projekt er et andet (#1424)", async () => {
    useTimerStore.setState({ activityTypeId: "act-a", activityChosen: true });
    h.claim?.mockResolvedValue({
      success: true,
      version: 2,
      sessionId: SESSION_A,
      session: {
        projectId: "project-b",
        clientId: null,
        taskId: null,
        description: "",
        startedAt: new Date(startA).toISOString(),
      },
    });
    await clickStop();
    expect(useTimerStore.getState()).toMatchObject({
      projectId: "project-b",
      activityTypeId: null,
      activityChosen: false,
    });
  });

  it("a timer paused on another device stays paused and ends at its pause", async () => {
    // An empty browser takes over the server's paused timer.
    const pausedAt = Date.now() - 10 * 60 * MIN;
    const seconds = 13 * 3600;
    const { data } = serverRunning(SESSION_A, startA, 5, "project-a");
    serverSays({
      isSuccess: true,
      data: {
        ...data,
        isRunning: false,
        startTime: null as unknown as string,
        sessionStartTime: null as unknown as string,
        baseSeconds: seconds,
        elapsedSeconds: seconds,
      },
    });
    act(() => useTimerStore.getState().resetTimer());
    await reconcile();
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: false,
      elapsedTime: seconds,
    });

    h.claim?.mockResolvedValue({
      success: true,
      version: 6,
      sessionId: SESSION_A,
      session: {
        projectId: "project-a",
        clientId: null,
        taskId: null,
        description: "",
        startedAt: new Date(pausedAt - seconds * 1000).toISOString(),
        pausedAt: new Date(pausedAt).toISOString(),
      },
    });
    for (let i = 0; i < 2; i++) {
      await clickStop();
      expect(h.saveModal).toMatchObject({ isOpen: true, hours: 13 });
      expect(h.saveModal?.longSession?.endTime.getTime()).toBe(pausedAt);
      await act(async () => {
        await h.saveModal?.onClose();
      });
      expect(useTimerStore.getState().isRunning).toBe(false);
    }
  });

  describe("a timer paused elsewhere before this tab has noticed", () => {
    // The tab has counted 30 minutes since startA.
    const claimSaysPaused = (pausedAt: number, seconds: number) =>
      h.claim?.mockResolvedValue({
        success: true,
        version: 3,
        sessionId: SESSION_A,
        session: {
          projectId: "project-a",
          clientId: "client-a",
          taskId: null,
          description: "",
          startedAt: new Date(startA).toISOString(),
          pausedAt: new Date(pausedAt).toISOString(),
          pausedSeconds: seconds,
        },
      });
    const closeDialog = () =>
      act(async () => {
        await h.saveModal?.onClose();
      });

    it("shows the paused time and stays paused when the dialog is closed", async () => {
      claimSaysPaused(startA + 20 * MIN, 20 * 60);
      for (let i = 0; i < 2; i++) {
        await clickStop();
        expect(h.saveModal).toMatchObject({ isOpen: true, hours: 20 / 60 });
        await closeDialog();
        expect(useTimerStore.getState()).toMatchObject({
          isRunning: false,
          elapsedTime: 20 * 60,
        });
        expect(timerPausedAt(useTimerStore.getState())).toBe(startA + 20 * MIN);
      }
    });

    it.each([
      ["after the user left", 20, 10, 10],
      ["before the user left", 8, 8, 8],
    ])(
      "also after a stop from the idle dialog, paused %s",
      async (_title, paused, end, minutes) => {
        useTimerStore.setState({ clientId: "client-a" });
        claimSaysPaused(startA + paused * MIN, paused * 60);
        // The idle dialog has cut the time to 10 minutes.
        void act(() =>
          useTimerStore.setState({
            startTime: Date.now() - 10 * MIN,
            elapsedTime: 10 * 60,
          }),
        );
        await act(async () => {
          window.dispatchEvent(
            new CustomEvent("timer-stop-shortcut", {
              detail: { endTime: startA + 10 * MIN, runStart: startA },
            }),
          );
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(h.saveModal).toMatchObject({
          isOpen: true,
          hours: minutes / 60,
        });
        await closeDialog();
        expect(useTimerStore.getState().isRunning).toBe(false);
        expect(timerPausedAt(useTimerStore.getState())).toBe(
          startA + end * MIN,
        );
      },
    );

    it("runs on when the pause is older than the run in this tab", async () => {
      // Resumed here, and the server has not heard of it yet.
      claimSaysPaused(startA - 5 * MIN, 10 * 60);
      await clickStop();
      expect(h.saveModal).toMatchObject({ isOpen: true, hours: 0.5 });
      await closeDialog();
      expect(useTimerStore.getState().isRunning).toBe(true);
    });
  });

  describe("Gem til sidste aktivitet", () => {
    // 11 t, sidst skrevet 2 min efter start
    let start: number;
    let lastSync: number;
    const choose = async (key: "saveToActivity" | "saveAll") => {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button',
        ),
      ].find((b) => b.textContent?.includes(`stopAtActivity.${key}`));
      expect(button).toBeDefined();
      await act(async () => {
        button?.click();
        await vi.advanceTimersByTimeAsync(0);
      });
    };
    /** Serverens claim: tiden regnes af serveren, ikke af fanen */
    const claimSucceeds = (seconds?: number) =>
      h.claim?.mockImplementation(async (input: { endAt?: number }) => ({
        success: true,
        version: 3,
        sessionId: SESSION_A,
        stopId: STOP_A,
        session: {
          projectId: "project-a",
          clientId: null,
          taskId: null,
          description: "",
          startedAt: new Date(start).toISOString(),
        },
        ...(input.endAt !== undefined && {
          stopEnd: {
            endAt: new Date(input.endAt).toISOString(),
            elapsedSeconds: seconds,
          },
        }),
      }));

    beforeEach(() => {
      start = Date.now() - 11 * 60 * MIN;
      lastSync = start + 2 * MIN;
      h.autoPause = 120;
      localStorage.removeItem("timetrack:timer-silence");
      void act(() =>
        useTimerStore.setState({
          startTime: start,
          sessionStartTime: start,
          elapsedTime: 11 * 3600,
        }),
      );
      const answer = serverRunning(SESSION_A, start, 2, "project-a");
      answer.data.lastSyncedAt = new Date(lastSync).toISOString();
      serverSays(answer);
    });
    afterEach(() => localStorage.removeItem("timetrack:timer-silence"));

    it("sender endAt med claimet og gemmer serverens tid og sluttidspunkt", async () => {
      // 125 s, så serverens tid kan skelnes fra fanens egen (120 s)
      claimSucceeds(125);
      await clickStop();
      expect(h.claim).not.toHaveBeenCalled();
      await choose("saveToActivity");

      expect(h.claim).toHaveBeenCalledTimes(1);
      expect(h.claim?.mock.calls[0][0]).toMatchObject({
        sessionId: SESSION_A,
        endAt: lastSync,
      });
      expect(h.saveModal).toMatchObject({ isOpen: true, hours: 125 / 3600 });
      await act(async () => {
        await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
      });
      expect(h.create?.mock.calls[0][0]).toMatchObject({
        hours: 125 / 3600,
        endTime: new Date(lastSync).toISOString(),
      });
    });

    it("genvejen (kommandopalet, fokus-tilstand) går samme vej", async () => {
      claimSucceeds(125);
      // Genvejen kræver en valgt kunde
      void act(() => useTimerStore.setState({ clientId: "client-a" }));
      await act(async () => {
        window.dispatchEvent(new CustomEvent("timer-stop-shortcut"));
        await vi.advanceTimersByTimeAsync(0);
      });
      await choose("saveToActivity");
      expect(h.claim?.mock.calls[0][0]).toMatchObject({ endAt: lastSync });
      expect(h.saveModal).toMatchObject({ isOpen: true, hours: 125 / 3600 });
    });

    it("'Gem hele tiden' claimer uden endAt og gemmer alle 11 t", async () => {
      claimSucceeds();
      await clickStop();
      await choose("saveAll");
      expect(h.claim).toHaveBeenCalledTimes(1);
      expect(h.claim?.mock.calls[0][0].endAt).toBeUndefined();
      expect(h.saveModal?.isOpen).toBe(true);
      expect(h.saveModal?.hours).toBeCloseTo(11, 1);
    });

    describe("gem-dialogen annulleres", () => {
      const closeDialog = () =>
        act(async () => {
          await h.saveModal?.onClose();
          await vi.advanceTimersByTimeAsync(0);
        });
      const expectSameRun = () => {
        const state = useTimerStore.getState();
        expect(state).toMatchObject({
          isRunning: true,
          sessionId: SESSION_A,
          startTime: start,
          baseTime: 0,
        });
        expect(state.elapsedTime).toBeGreaterThanOrEqual(11 * 3600);
        expect(state.elapsedTime).toBeLessThan(11 * 3600 + 60);
      };

      it.each(["saveToActivity", "saveAll"] as const)(
        "efter %s: timeren er som før stoppet, og næste stop spørger igen",
        async (first) => {
          claimSucceeds(125);
          await clickStop();
          await choose(first);
          await closeDialog();
          expect(h.cancel).toHaveBeenCalledTimes(1);
          expectSameRun();

          await clickStop();
          await choose("saveToActivity");
          expect(h.claim?.mock.calls[1][0]).toMatchObject({
            endAt: lastSync,
          });
        },
      );

      it("også når claimet ikke fik svar", async () => {
        h.claim?.mockRejectedValue(new TypeError("Failed to fetch"));
        await clickStop();
        await choose("saveToActivity");
        await closeDialog();
        expectSameRun();
      });

      it("tid lagt til imens bevares", async () => {
        claimSucceeds(125);
        await clickStop();
        await choose("saveToActivity");
        void act(() => useTimerStore.getState().addMinutes(15));
        await closeDialog();
        const state = useTimerStore.getState();
        expect(state.isRunning).toBe(true);
        expect(state.baseTime).toBe(11 * 3600 + 15 * 60);
      });
    });

    it("fejler serverens svar på læsningen efter valget, siges det ikke, at timeren er ændret", async () => {
      await clickStop();
      h.refetch?.mockImplementation(async () => ({
        isSuccess: false,
        data: undefined,
        error: Object.assign(new Error("Boom"), {
          name: "TRPCClientError",
          data: { code: "INTERNAL_SERVER_ERROR" },
        }),
      }));
      await choose("saveToActivity");
      expect(h.claim).not.toHaveBeenCalled();
      expect(h.toast.error.mock.calls).toEqual([["bar.stopRejected"]]);
      expect(useTimerStore.getState().isRunning).toBe(true);
    });

    it("end_changed: desktop har skrevet siden, så intet claimes, og timeren kører videre", async () => {
      claimSucceeds(125);
      await clickStop();
      const later = serverRunning(SESSION_A, start, 3, "project-a");
      Object.assign(later.data, { lastSyncedFrom: "desktop" });
      serverSays(later);
      await choose("saveToActivity");

      expect(h.claim).not.toHaveBeenCalled();
      expect(h.toast.error).toHaveBeenCalledWith("stopAtActivity.changed");
      expect(h.saveModal?.isOpen).not.toBe(true);
      expect(useTimerStore.getState().isRunning).toBe(true);
    });

    it("end_rejected: serveren afviser sluttidspunktet, og timeren kører videre", async () => {
      h.claim?.mockRejectedValue(
        Object.assign(new Error("afvist"), {
          data: { appCode: "STOP_END_REJECTED" },
        }),
      );
      await clickStop();
      await choose("saveToActivity");

      expect(h.claim).toHaveBeenCalledTimes(1);
      expect(h.toast.error).toHaveBeenCalledWith("stopAtActivity.rejected");
      expect(h.saveModal?.isOpen).not.toBe(true);
      expect(useTimerStore.getState().isRunning).toBe(true);
    });

    const saveAndReadQueue = async () => {
      expect(h.toast.error).not.toHaveBeenCalled();
      expect(h.saveModal).toMatchObject({ isOpen: true, hours: 120 / 3600 });
      await act(async () => {
        await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
      });
      return useOfflineQueueStore.getState().items;
    };

    it("claimet får intet svar: stoppet i køen slutter stadig ved sidste aktivitet", async () => {
      h.claim?.mockRejectedValue(new TypeError("Failed to fetch"));
      await clickStop();
      await choose("saveToActivity");
      expect(h.claim).toHaveBeenCalledTimes(1);
      expect(await saveAndReadQueue()).toMatchObject([
        {
          kind: "timer.stop",
          lostClaimVersion: 2,
          entry: {
            hours: 120 / 3600,
            endTime: new Date(lastSync).toISOString(),
          },
        },
      ]);
    });

    it("nettet falder ud efter valget: stoppet køes og meldes ikke som ændret", async () => {
      await clickStop();
      h.refetch?.mockImplementation(async () => ({
        isSuccess: false,
        data: undefined,
        error: new TypeError("Failed to fetch"),
      }));
      await choose("saveToActivity");
      // Uden frisk læsning kan tidspunktet ikke kontrolleres: intet claim
      expect(h.claim).not.toHaveBeenCalled();
      const [item] = await saveAndReadQueue();
      expect(item).toMatchObject({
        kind: "timer.stop",
        entry: {
          hours: 120 / 3600,
          endTime: new Date(lastSync).toISOString(),
        },
      });
      expect(
        (item as { lostClaimVersion?: number }).lostClaimVersion,
      ).toBeUndefined();
    });
  });

  it("et forsinket claim-svar for A rammer ikke B, som afstemningen har adopteret", async () => {
    let answerClaim: (v: unknown) => void = () => {};
    h.claim?.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerClaim = resolve;
        }),
    );
    await clickStop();
    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.claim?.mock.calls[0][0]).toMatchObject({ sessionId: SESSION_A });

    // Imens: A kasseres, og B startes på en anden enhed; fanen adopterer B.
    const startB = Date.now() - 2 * MIN;
    serverSays(serverRunning(SESSION_B, startB, 4, "project-b"));
    await reconcile();
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: true,
      projectId: "project-b",
    });

    // Nu lander det forsinkede svar på claimet af A.
    await act(async () => {
      answerClaim({
        success: true,
        version: 2,
        sessionId: SESSION_A,
        stopId: STOP_A,
        session: {
          projectId: "project-a",
          clientId: null,
          taskId: null,
          description: "",
          startedAt: new Date(startA).toISOString(),
        },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    // B er urørt: samme id og projekt, kører stadig, ingen gem-dialog.
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: true,
      projectId: "project-b",
    });
    expect(h.saveModal?.isOpen).toBe(false);
    expect(h.toast.error).toHaveBeenCalledWith("bar.stoppedElsewhere");
  });

  it("et stop af A claimer ikke B, som afstemningen adopterer, mens refetch'et før claimet venter", async () => {
    let answerRefetch: (v: unknown) => void = () => {};
    h.refetch?.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerRefetch = resolve;
        }),
    );
    h.claim?.mockResolvedValue({ success: false, reason: "session_mismatch" });
    await clickStop();

    // Imens: A kasseres, og B startes på en anden enhed; fanen adopterer B.
    const startB = Date.now() - 2 * MIN;
    const b = serverRunning(SESSION_B, startB, 4, "project-b");
    serverSays(b);
    await reconcile();
    expect(useTimerStore.getState().sessionId).toBe(SESSION_B);

    // Refetch'et før claimet svarer nu med B's version.
    await act(async () => {
      answerRefetch(b);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(h.claim).not.toHaveBeenCalled();
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: true,
      projectId: "project-b",
    });
    expect(h.saveModal?.isOpen).toBe(false);
  });

  it("et stop af A uden id claimer med startnøglen, ikke B's id, når B startede inden for et sekund af A (#1333)", async () => {
    // Svaret på A's start gik tabt: fanen har startnøglen, men intet id.
    const startOpId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    useTimerStore.setState({ sessionId: null, startOpId });
    // A er kasseret; en anden klient startede B 500 ms efter A.
    serverSays(serverRunning(SESSION_B, startA + 500, 4, "project-a"));
    h.claim?.mockResolvedValue({ success: false, reason: "session_mismatch" });
    await clickStop();

    expect(h.claim).toHaveBeenCalledTimes(1);
    const input = h.claim?.mock.calls[0][0];
    expect(input).toMatchObject({ sessionOpId: startOpId });
    expect(input).not.toHaveProperty("sessionId", SESSION_B);
  });

  it("et sent afvist claim for A nulstiller ikke B", async () => {
    let answerClaim: (v: unknown) => void = () => {};
    h.claim?.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerClaim = resolve;
        }),
    );
    await clickStop();
    const startB = Date.now() - 2 * MIN;
    serverSays(serverRunning(SESSION_B, startB, 4, "project-b"));
    await reconcile();

    await act(async () => {
      answerClaim({ success: false, reason: "session_mismatch", version: 4 });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: true,
    });
  });

  it("et claim, der lykkes, men afvises bagefter, frigives bundet til den claimede session (#1333)", async () => {
    // Hverken id eller startnøgle, og rækken har heller intet id: claimet er
    // ubundet, og svaret viser sig at være for B.
    useTimerStore.setState({ sessionId: null, startOpId: null });
    const startB = Date.now() - 2 * MIN;
    const legacy = serverRunning(SESSION_A, startA, 4, "project-a");
    serverSays({
      ...legacy,
      data: { ...legacy.data, sessionId: null },
    } as unknown as typeof legacy);
    let answerClaim: (v: unknown) => void = () => {};
    h.claim?.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerClaim = resolve;
        }),
    );
    await clickStop();
    expect(h.claim?.mock.calls[0][0]).not.toHaveProperty(
      "sessionId",
      SESSION_A,
    );
    // Imens skifter fanen til B, som afstemningen ville gøre.
    void act(() =>
      useTimerStore.setState({
        isRunning: true,
        sessionId: SESSION_B,
        timerKey: "b",
        projectId: "project-b",
        startTime: startB,
        sessionStartTime: startB,
        elapsedTime: 120,
      }),
    );

    await act(async () => {
      answerClaim({
        success: true,
        version: 5,
        sessionId: SESSION_B,
        stopId: STOP_A,
        session: {
          projectId: "project-b",
          clientId: null,
          taskId: null,
          description: "",
          startedAt: new Date(startB).toISOString(),
        },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(h.saveModal?.isOpen).toBe(false);
    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(h.cancel?.mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_B,
      stopId: STOP_A,
      version: 5,
      source: "web",
    });
  });

  it.each([
    [
      "pauset B",
      {
        isRunning: false,
        startTime: null,
        baseSeconds: 60,
        elapsedSeconds: 60,
      },
    ],
    ["B startet 500 ms efter A", null],
  ])(
    "en ældre timer uden id og startnøgle claimer ikke %s",
    async (_navn, paused) => {
      useTimerStore.setState({ sessionId: null, startOpId: null });
      const b = serverRunning(SESSION_B, startA + 500, 4, "project-b");
      serverSays({ ...b, data: { ...b.data, ...paused } } as typeof b);
      await clickStop();

      expect(h.claim).not.toHaveBeenCalled();
      expect(h.saveModal?.isOpen).toBe(false);
      expect(h.toast.error).toHaveBeenCalledWith("bar.stoppedElsewhere");
    },
  );

  it("en ældre timer uden id claimes med rækkens id, når starten er præcis dens", async () => {
    useTimerStore.setState({ sessionId: null, startOpId: null });
    await clickStop();
    expect(h.claim?.mock.calls[0][0]).toMatchObject({ sessionId: SESSION_A });
  });

  it("et stop uden id gennemføres, når afstemningen ser fanens eget claim som 'stopping' før svaret (#1333)", async () => {
    const startOpId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    useTimerStore.setState({ sessionId: null, startOpId });
    let answerClaim: (v: unknown) => void = () => {};
    h.claim?.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerClaim = resolve;
        }),
    );
    await clickStop();
    expect(h.claim?.mock.calls[0][0]).toMatchObject({ sessionOpId: startOpId });

    // Realtime: rækken står nu i vores eget "stopping", før svaret er her.
    const own = serverRunning(SESSION_A, startA, 2, "project-a");
    serverSays({
      ...own,
      data: { ...own.data, intent: "stopping", intentFrom: "web" },
    });
    await reconcile();

    await act(async () => {
      answerClaim({
        success: true,
        version: 2,
        sessionId: SESSION_A,
        stopId: STOP_A,
        session: {
          projectId: "project-a",
          clientId: null,
          taskId: null,
          description: "",
          startedAt: new Date(startA).toISOString(),
        },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.saveModal?.isOpen).toBe(true);
    expect(useTimerStore.getState().sessionId).toBe(SESSION_A);
  });

  /** Stop A, så gem-dialogen står åben, og lad fanen skifte til en pauset B. */
  const stopAThenAdoptPausedB = async () => {
    h.claim?.mockResolvedValue({
      success: true,
      version: 2,
      sessionId: SESSION_A,
      stopId: STOP_A,
      session: {
        projectId: "project-a",
        clientId: null,
        taskId: null,
        description: "",
        startedAt: new Date(startA).toISOString(),
      },
    });
    await clickStop();
    expect(h.saveModal?.isOpen).toBe(true);
    const startB = Date.now() - 2 * MIN;
    void act(() =>
      useTimerStore.setState({
        isRunning: false,
        sessionId: SESSION_B,
        timerKey: "b",
        projectId: "project-b",
        startTime: null,
        sessionStartTime: startB,
        baseTime: 120,
        elapsedTime: 120,
      }),
    );
  };

  it("annullér i A's gem-dialog frigiver A's claim og genoptager ikke en pauset B (#1333)", async () => {
    await stopAThenAdoptPausedB();
    h.cancel?.mockResolvedValue({ success: true, version: 3 });
    await act(async () => {
      await h.saveModal?.onClose();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(h.cancel?.mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_A,
      stopId: STOP_A,
    });
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: false,
      elapsedTime: 120,
    });
  });

  it("gem efter at B er adopteret sender A's stop-id på post og confirm (#1340)", async () => {
    await stopAThenAdoptPausedB();
    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.create?.mock.calls[0][0]).toMatchObject({
      timerSessionId: SESSION_A,
      stopId: STOP_A,
    });
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.confirm?.mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_A,
      stopId: STOP_A,
    });
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      elapsedTime: 120,
    });
  });

  it("et stop af en timer uden id rammer ikke B, som den rigtige afstemning adopterer (#1340)", async () => {
    // Hverken id eller startnøgle: kun fanens egen nøgle kender A.
    useTimerStore.setState({ sessionId: null, startOpId: null });
    online = false;
    await clickStop();
    expect(h.saveModal?.isOpen).toBe(true);
    online = true;
    // 5 s fra: ikke fanens egen landede start, så B adopteres som en ny timer.
    serverSays(serverRunning(SESSION_B, startA - 5_000, 4, "project-b"));
    await reconcile();
    expect(useTimerStore.getState().sessionId).toBe(SESSION_B);

    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      projectId: "project-b",
      isRunning: true,
    });
  });

  it("gem nulstiller fanen, når afstemningen imens fandt fanens egen start uden id (#1340)", async () => {
    // Svaret på A's start gik tabt; A stoppes offline, og nettet kommer igen.
    useTimerStore.setState({ sessionId: null, startOpId: null });
    online = false;
    await clickStop();
    expect(h.saveModal?.isOpen).toBe(true);
    online = true;
    serverSays(serverRunning(SESSION_A, startA, 4, "project-a"));
    await reconcile();
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_A,
      isRunning: true,
    });

    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });
    expect(useOfflineQueueStore.getState().items).toHaveLength(1);
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: null,
      isRunning: false,
      elapsedTime: 0,
    });
  });

  it("lukkes siden med A's gem-dialog åben, frigives A's claim, ikke B's (#1333)", async () => {
    await stopAThenAdoptPausedB();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}"));
    try {
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      const cancelCall = fetchSpy.mock.calls.find(([url]) =>
        String(url).includes("timerSync.cancelStop"),
      );
      expect(cancelCall).toBeDefined();
      const body = JSON.parse(String(cancelCall?.[1]?.body));
      expect(body.json).toMatchObject({
        sessionId: SESSION_A,
        stopId: STOP_A,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("et offline-stop af A gemmes med A's session, også når B er adopteret før gem", async () => {
    online = false;
    await clickStop();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.saveModal?.isOpen).toBe(true);

    // Nettet kommer igen. A er gemt et andet sted, B kører; fanen adopterer B.
    online = true;
    const startB = Date.now() - 2 * MIN;
    serverSays(serverRunning(SESSION_B, startB, 4, "project-b"));
    await reconcile();
    expect(useTimerStore.getState().sessionId).toBe(SESSION_B);

    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });

    const [stop] = useOfflineQueueStore.getState().items;
    expect(stop).toMatchObject({
      kind: "timer.stop",
      sessionId: SESSION_A,
      sessionStartTime: startA,
      entry: { timerSessionId: SESSION_A },
    });
    // B kører videre lokalt.
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      isRunning: true,
    });
  });

  it("gem-dialogens valg efter at B er adopteret går til A's post, ikke til B (#1333)", async () => {
    online = false;
    await clickStop();
    expect(h.saveModal?.isOpen).toBe(true);

    online = true;
    const startB = Date.now() - 2 * MIN;
    serverSays(serverRunning(SESSION_B, startB, 4, "project-b"));
    await reconcile();
    expect(useTimerStore.getState().projectId).toBe("project-b");
    // Dialogen viser stadig A.
    expect(h.saveModal?.projectId).toBe("project-a");

    // Brugeren vælger projekt og klippekort i A's dialog.
    act(() => h.saveModal?.onProjectChange("project-c", "client-c"));
    expect(h.saveModal).toMatchObject({
      projectId: "project-c",
      clientId: "client-c",
    });
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      projectId: "project-b",
    });

    await act(async () => {
      await h.saveModal?.onSave({
        usePrepaid: true,
        isBillable: true,
        prepaidPackageId: "package-c",
      });
    });
    const [stop] = useOfflineQueueStore.getState().items;
    expect(stop).toMatchObject({
      kind: "timer.stop",
      sessionId: SESSION_A,
      entry: {
        projectId: "project-c",
        prepaidPackageId: "package-c",
        timerSessionId: SESSION_A,
      },
    });
    expect(useTimerStore.getState()).toMatchObject({
      sessionId: SESSION_B,
      projectId: "project-b",
      isRunning: true,
    });
  });

  it("et offline-stop af en adopteret A afspilles mod serveren og lægger aldrig A's tid på B (#1333)", async () => {
    // Fanen adopterede A fra en anden enhed; offline-store'en har aldrig
    // selv etableret den.
    useOfflineQueueStore.setState({ establishedSessionStart: null });
    online = false;
    await clickStop();
    expect(h.saveModal?.isOpen).toBe(true);

    online = true;
    const startB = Date.now() - 2 * MIN;
    const b = serverRunning(SESSION_B, startB, 4, "project-b");
    serverSays(b);
    await reconcile();
    expect(useTimerStore.getState().projectId).toBe("project-b");

    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });
    const [stop] = useOfflineQueueStore.getState().items;
    expect(stop).toMatchObject({
      kind: "timer.stop",
      sessionId: SESSION_A,
      serverKnown: true,
      entry: { projectId: "project-a", timerSessionId: SESSION_A },
    });

    // Det rigtige køelement afspilles mod en server, der kører B.
    const api = {
      syncStart: vi.fn(),
      syncState: vi.fn(),
      getTimerState: vi.fn(async () => ({
        ...b.data,
        intent: null,
        intentFrom: null,
      })),
      claimForStop: vi.fn(),
      confirmStop: vi.fn(),
      cancelStop: vi.fn(),
      createEntry: vi.fn(),
    };
    const result = await drainQueue(
      {
        getItems: () => useOfflineQueueStore.getState().items,
        setItems: (items) => useOfflineQueueStore.setState({ items }),
        setInFlight: () => {},
      },
      api,
    );
    expect(result.events).toMatchObject([{ type: "stopped_elsewhere" }]);
    expect(api.createEntry).not.toHaveBeenCalled();
    expect(api.claimForStop).not.toHaveBeenCalled();
    expect(api.confirmStop).not.toHaveBeenCalled();
  });

  it.each([
    ["genoptaget på en anden enhed, mens dialogen er åben", true],
    ["ikke rørt imens", false],
  ])("et offline-stop af A, som er %s", async (_, resumed) => {
    online = false;
    await clickStop();
    online = true;
    const row = resumed
      ? serverRunning(SESSION_A, Date.now() - 2 * MIN, 3, "project-a")
      : serverRunning(SESSION_A, startA, 1, "project-a");
    serverSays(row);
    await reconcile();
    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });
    expect(useOfflineQueueStore.getState().items).toHaveLength(1);

    const api = {
      syncStart: vi.fn(),
      syncState: vi.fn(),
      getTimerState: vi.fn(async () => row.data),
      claimForStop: vi.fn(async () => ({ success: true, version: 9 })),
      confirmStop: vi.fn(async () => ({ success: true })),
      cancelStop: vi.fn(),
      createEntry: vi.fn(),
    };
    const { events } = await drainQueue(
      {
        getItems: () => useOfflineQueueStore.getState().items,
        setItems: (items) => useOfflineQueueStore.setState({ items }),
        setInFlight: () => {},
      },
      api,
    );
    expect(events.map((e) => e.type)).toEqual(
      resumed ? ["stop_superseded"] : [],
    );
    expect(api.claimForStop).toHaveBeenCalledTimes(resumed ? 0 : 1);
    expect(api.createEntry).toHaveBeenCalledTimes(resumed ? 0 : 1);
  });

  it.each([
    ["gets no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["is answered", async () => ({ success: false, reason: "not_stopping" })],
  ])("a saved stop whose confirmation %s", async (title, answer) => {
    useOfflineQueueStore.setState({ ownerUserId: "user-1" });
    h.claim?.mockResolvedValue({
      success: true,
      version: 2,
      sessionId: SESSION_A,
      stopId: STOP_A,
      session: {
        projectId: "project-a",
        clientId: null,
        taskId: null,
        description: "",
        startedAt: new Date(startA).toISOString(),
      },
    });
    const confirmation = {
      kind: "timer.confirm",
      sessionId: SESSION_A,
      stopId: STOP_A,
    };
    let duringCall: unknown;
    h.confirm?.mockImplementation(() => {
      duringCall = useOfflineQueueStore.getState().items;
      return answer();
    });
    await clickStop();
    await act(async () => {
      await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
    });
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(duringCall).toMatchObject([confirmation]);
    expect(useOfflineQueueStore.getState().items).toMatchObject(
      title === "is answered" ? [] : [confirmation],
    );
    expect(useTimerStore.getState().isRunning).toBe(false);
  });

  describe("a stop from the idle dialog, sent from the queue", () => {
    // Started 30 minutes ago, and the user left after 10.
    const answerIdle = async (answer: "stopAt" | "removeAway") => {
      act(() => {
        useTimerStore.setState({ clientId: "client-a" });
        root.render(
          createElement(
            Fragment,
            null,
            createElement(TimeTrackingBar),
            createElement(TimerEnhancements),
          ),
        );
      });
      h.idleDetectedAt = new Date(startA + 10 * MIN).toISOString();
      await act(async () => {
        h.onActive?.();
        await vi.advanceTimersByTimeAsync(0);
      });
      const button = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(`enhancements.${answer}`),
      );
      expect(button).toBeDefined();
      await act(async () => {
        button?.click();
        await vi.advanceTimersByTimeAsync(0);
      });
    };
    const save = async () => {
      expect(h.saveModal?.isOpen).toBe(true);
      await act(async () => {
        await h.saveModal?.onSave({ usePrepaid: false, isBillable: false });
      });
      expect(useOfflineQueueStore.getState().items).toHaveLength(1);
    };
    const stopAtIdle = async () => {
      await answerIdle("stopAt");
      await save();
    };

    const replay = async (row: Record<string, unknown>) => {
      const api = {
        syncStart: vi.fn(),
        syncState: vi.fn(),
        getTimerState: vi.fn(async () => ({
          ...serverRunning(SESSION_A, startA, 1, "project-a").data,
          ...row,
        })),
        claimForStop: vi.fn(async () => ({ success: true, version: 9 })),
        confirmStop: vi.fn(async () => ({ success: true })),
        cancelStop: vi.fn(),
        createEntry: vi.fn(),
      };
      const { events } = await drainQueue(
        {
          getItems: () => useOfflineQueueStore.getState().items,
          setItems: (items) => useOfflineQueueStore.setState({ items }),
          setInFlight: () => {},
        },
        api,
      );
      return { events: events.map((e) => e.type), api };
    };

    const expectTenMinutes = ({
      events,
      api,
    }: Awaited<ReturnType<typeof replay>>) => {
      expect(events).toEqual([]);
      expect(api.createEntry).toHaveBeenCalledTimes(1);
      expect(api.createEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          hours: 10 / 60,
          endTime: new Date(startA + 10 * MIN).toISOString(),
          isBillable: false,
          timerSessionId: SESSION_A,
        }),
      );
      expect(api.confirmStop).toHaveBeenCalledTimes(1);
    };

    const loseClaimReply = () =>
      h.claim?.mockRejectedValue(new TypeError("Failed to fetch"));

    it("saves 10 minutes when only a heartbeat has moved the row", async () => {
      online = false;
      await stopAtIdle();
      expectTenMinutes(await replay({ version: 2 }));
    });

    it("saves a stop made after the time away was removed", async () => {
      online = false;
      await answerIdle("removeAway");
      await clickStop();
      await save();
      const { events, api } = await replay({ version: 2 });
      expect(events).toEqual([]);
      expect(api.createEntry).toHaveBeenCalledWith(
        expect.objectContaining({ hours: 10 / 60 }),
      );
    });

    it("keeps a timer resumed elsewhere before the time away was removed", async () => {
      online = false;
      await answerIdle("removeAway");
      await clickStop();
      await save();
      const { events, api } = await replay({
        version: 4,
        startTime: new Date(startA + 15 * MIN).toISOString(),
        baseSeconds: 600,
      });
      expect(events).toEqual(["stop_superseded"]);
      expect(api.claimForStop).not.toHaveBeenCalled();
      expect(api.createEntry).not.toHaveBeenCalled();
    });

    it("saves 10 minutes when the lost claim was parked with the whole run", async () => {
      loseClaimReply();
      await stopAtIdle();
      expectTenMinutes(
        await replay({
          version: 3,
          isRunning: false,
          startTime: null,
          baseSeconds: 1800,
          elapsedSeconds: 1800,
        }),
      );
    });

    it("takes over the lost claim while it still holds the row", async () => {
      loseClaimReply();
      await stopAtIdle();
      expectTenMinutes(
        await replay({ version: 5, intent: "stopping", intentFrom: "web" }),
      );
    });

    it.each([
      // Resumed after the user left, but before they answered the dialog
      ["while the user was away", () => startA + 15 * MIN, 600],
      ["after the stop", () => Date.now() + MIN, 1800],
    ])(
      "keeps a timer that was resumed elsewhere %s",
      async (_, start, base) => {
        online = false;
        await stopAtIdle();
        const { events, api } = await replay({
          version: 4,
          startTime: new Date(start()).toISOString(),
          baseSeconds: base,
        });
        expect(events).toEqual(["stop_superseded"]);
        expect(api.claimForStop).not.toHaveBeenCalled();
        expect(api.createEntry).not.toHaveBeenCalled();
      },
    );
  });

  describe("claimet får intet svar", () => {
    const noReply = () =>
      h.claim?.mockRejectedValue(new TypeError("Failed to fetch"));

    it("åbner gem-dialogen, lægger ét stop i køen og siger ikke 'stoppet fra en anden enhed'", async () => {
      noReply();
      await clickStop();
      expect(h.saveModal?.isOpen).toBe(true);
      expect(h.toast.error).not.toHaveBeenCalled();

      await act(async () => {
        await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
      });
      expect(useOfflineQueueStore.getState().items).toMatchObject([
        {
          kind: "timer.stop",
          sessionId: SESSION_A,
          claiming: true,
          lostClaimVersion: 1,
          entry: { timerSessionId: SESSION_A, hours: 0.5 },
        },
      ]);
      expect(h.toast.success).toHaveBeenCalledWith(
        expect.stringContaining("bar.savedOffline"),
      );
    });

    it("genvejsstoppet går samme vej", async () => {
      noReply();
      act(() => {
        useTimerStore.setState({ clientId: "client-a" });
      });
      await act(async () => {
        window.dispatchEvent(new CustomEvent("timer-stop-shortcut"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(h.saveModal?.isOpen).toBe(true);
      expect(h.toast.error).not.toHaveBeenCalled();
    });

    it("annulleres dialogen, frigives det claim, der alligevel landede", async () => {
      noReply();
      await clickStop();
      const landed = serverRunning(SESSION_A, startA, 2, "project-a");
      landed.data.intent = "stopping";
      landed.data.intentFrom = "web";
      serverSays(landed);
      await act(async () => {
        await h.saveModal?.onClose();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(h.cancel).toHaveBeenCalledTimes(1);
      expect(h.cancel?.mock.calls[0][0]).toMatchObject({
        sessionId: SESSION_A,
      });
      expect(useTimerStore.getState()).toMatchObject({
        isRunning: true,
        sessionId: SESSION_A,
      });
    });

    it("rører ikke en anden fanes claim, når dialogen annulleres", async () => {
      noReply();
      await clickStop();
      const other = serverRunning(SESSION_A, startA, 7, "project-a");
      other.data.intent = "stopping";
      other.data.intentFrom = "web";
      serverSays(other);
      await act(async () => {
        await h.saveModal?.onClose();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(h.cancel).not.toHaveBeenCalled();
    });

    /** Rækken i serverens tabel efter vores claim: svaret nåede aldrig frem. */
    const serverHoldsOurClaim = (paused = false) => {
      const row = serverRunning(SESSION_A, startA, 2, "project-a");
      row.data.intent = "stopping";
      row.data.intentFrom = "web";
      if (paused) {
        row.data.isRunning = false;
        row.data.baseSeconds = 1_800;
        row.data.elapsedSeconds = 1_800;
      }
      let released = false;
      h.refetch?.mockImplementation(async () =>
        released
          ? {
              ...row,
              data: { ...row.data, intent: null, intentFrom: null, version: 3 },
            }
          : row,
      );
      h.cancel?.mockImplementation(async () => {
        released = true;
        return { success: true, version: 3 };
      });
      h.claim?.mockImplementation(async () =>
        released
          ? {
              success: true,
              version: 4,
              sessionId: SESSION_A,
              session: {
                projectId: "project-a",
                clientId: null,
                taskId: null,
                description: "",
                startedAt: new Date(startA).toISOString(),
              },
            }
          : {
              success: false,
              reason: "already_stopping",
              version: 2,
              sessionId: SESSION_A,
            },
      );
    };
    const serverUnreachable = () => {
      noReply();
      h.refetch?.mockImplementation(async () => ({
        isSuccess: false,
        data: undefined,
      }));
    };

    it.each([
      ["kørende timer på en eksisterende post", false, "entry-1"],
      ["pauset timer på en eksisterende post", true, "entry-1"],
      ["kørende timer, hvor dialogen blev annulleret", false, null],
    ])(
      "et nyt stop frigiver vores eget claim og gemmer: %s",
      async (_n, paused, entry) => {
        act(() => {
          useTimerStore.setState({
            continuingEntryId: entry,
            ...(paused
              ? { isRunning: false, startTime: null, baseTime: 1_800 }
              : {}),
          });
        });
        serverUnreachable();
        await clickStop();
        if (!entry) {
          await act(async () => {
            await h.saveModal?.onClose();
            await vi.advanceTimersByTimeAsync(0);
          });
        }
        h.toast.error.mockClear();

        serverHoldsOurClaim(paused);
        await clickStop();
        expect(h.toast.error).not.toHaveBeenCalled();
        expect(h.cancel).toHaveBeenCalledTimes(1);
        expect(h.claim?.mock.lastCall?.[0]).toMatchObject({
          expectedVersion: 3,
          sessionId: SESSION_A,
        });
        expect(h.saveModal?.isOpen).toBe(true);
      },
    );

    it("er serveren stadig væk ved det nye stop, huskes det første claim i køen", async () => {
      serverUnreachable();
      await clickStop();
      await act(async () => {
        await h.saveModal?.onClose();
        await vi.advanceTimersByTimeAsync(0);
      });
      await clickStop();
      await act(async () => {
        await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
      });
      expect(h.toast.error).not.toHaveBeenCalled();
      expect(useOfflineQueueStore.getState().items).toMatchObject([
        { kind: "timer.stop", claiming: true, lostClaimVersion: 1 },
      ]);
    });

    it("er browseren offline ved det nye stop, huskes det første claim i køen", async () => {
      serverUnreachable();
      await clickStop();
      await act(async () => {
        await h.saveModal?.onClose();
        await vi.advanceTimersByTimeAsync(0);
      });
      online = false;
      await clickStop();
      await act(async () => {
        await h.saveModal?.onSave({ usePrepaid: false, isBillable: true });
      });
      expect(useOfflineQueueStore.getState().items).toMatchObject([
        { kind: "timer.stop", claiming: true, lostClaimVersion: 1 },
      ]);
    });

    it("tid til en eksisterende post kan ikke køes: timeren bevares, og årsagen siges", async () => {
      noReply();
      act(() => {
        useTimerStore.setState({ continuingEntryId: "entry-1" });
      });
      await clickStop();
      expect(h.saveModal?.isOpen).toBe(false);
      expect(h.toast.error).toHaveBeenCalledWith("bar.stopOfflineExisting");
      expect(useTimerStore.getState()).toMatchObject({
        isRunning: true,
        sessionId: SESSION_A,
      });
    });
  });

  it("skrev et heartbeat på rækken lige før claimet, siges det ikke, at en anden enhed stoppede", async () => {
    h.claim?.mockResolvedValue({
      success: false,
      reason: "version_mismatch",
      version: 2,
    });
    await clickStop();
    expect(h.toast.error.mock.calls).toEqual([["bar.stopRejected"]]);
    expect(h.saveModal?.isOpen).toBe(false);
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: true,
      sessionId: SESSION_A,
    });
  });

  it("svarer serveren med en fejl, siges det, og timeren kører videre", async () => {
    h.claim?.mockRejectedValue(
      Object.assign(new Error("Boom"), {
        name: "TRPCClientError",
        data: { code: "INTERNAL_SERVER_ERROR" },
      }),
    );
    await clickStop();
    expect(h.toast.error).toHaveBeenCalledWith("bar.stopRejected");
    expect(h.saveModal?.isOpen).toBe(false);
    expect(useOfflineQueueStore.getState().items).toEqual([]);
    expect(useTimerStore.getState().isRunning).toBe(true);
  });
});
