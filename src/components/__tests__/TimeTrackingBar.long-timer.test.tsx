// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createServerConfirmation,
  type ServerConfirmation,
} from "@/lib/timer/server-confirmation";
import { stopRequestOf } from "@/lib/timer/stop-at-last-activity";
import { useTimerStore } from "@/stores/timerStore";
import type { SaveTimeEntryModalProps } from "../timer/SaveTimeEntryModal";

/**
 * Den rigtige TimeTrackingBar koblet til en rigtig serverbekræftelse
 * (#1324). useTimerSync er erstattet af en stub, der kun leverer
 * bekræftelsen og stopvejens kald; testen driver bekræftelsen, som
 * afstemningen gør det.
 */
const h = vi.hoisted(() => ({
  sync: null as null | Record<string, unknown>,
  dialog: null as null | SaveTimeEntryModalProps,
  create: vi.fn(async (_input: Record<string, unknown>) => ({})),
  toast: {
    warning: vi.fn(),
    dismiss: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/hooks/useTimerSync", () => ({ useTimerSync: () => h.sync }));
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
// Opslaget før et langt stop har sin egen test (TimerWidget.stopAtActivity);
// her er svaret altid "hele tiden".
vi.mock("../timer/StopAtLastActivityDialog", () => ({
  useStopEndChoice: () => ({
    ask: async () => ({
      kind: "full",
      request: stopRequestOf(useTimerStore.getState()),
    }),
    dialog: null,
  }),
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
    SaveTimeEntryModal: (props: SaveTimeEntryModalProps) => {
      h.dialog = props;
      return null;
    },
  };
});
vi.mock("@/providers/trpc-provider", () => {
  const hooks: Record<string, unknown> = {
    useQuery: () => ({ data: undefined, isLoading: false }),
    useMutation: () => ({
      mutate: () => {},
      mutateAsync: async () => undefined,
      isPending: false,
    }),
  };
  const node: object = new Proxy(() => node, {
    get: (_t, prop) => hooks[prop as string] ?? node,
  });
  const time = new Proxy(node, {
    get: (_t, prop) =>
      prop === "create"
        ? { useMutation: () => ({ mutateAsync: h.create, isPending: false }) }
        : node,
  });
  return {
    trpc: new Proxy(node, {
      get: (_t, prop) => (prop === "time" ? time : node),
    }),
  };
});

const { TimeTrackingBar } = await import("../TimeTrackingBar");

const HOUR = 3600;

describe("TimeTrackingBar: påmindelse om lang timer (#1324)", () => {
  let container: HTMLElement;
  let root: Root;
  let confirmation: ServerConfirmation;
  let claimTimerForStop: ReturnType<typeof vi.fn>;

  /** Som afstemningen i useTimerSync: serverens svar er anvendt på fanen. */
  const serverAnswers = (sessionId: string, serverElapsedSeconds: number) => {
    act(() => {
      const read = confirmation.beginRead();
      confirmation.complete(read, {
        server: { isRunning: true, intent: null, sessionId },
        serverElapsedSeconds,
        local: useTimerStore.getState(),
        at: Date.now(),
      });
    });
  };
  const runLocal = (sessionId: string, elapsedSeconds: number) => {
    const start = Date.now() - elapsedSeconds * 1000;
    void act(() =>
      useTimerStore.setState({
        isRunning: true,
        sessionId,
        startTime: start,
        sessionStartTime: start,
        baseTime: 0,
        elapsedTime: elapsedSeconds,
      }),
    );
  };
  const reminderTitles = () =>
    h.toast.warning.mock.calls.map((c) => String(c[0]));

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    sessionStorage.clear();
    for (const fn of Object.values(h.toast)) fn.mockReset();
    useTimerStore.getState().resetTimer();
    confirmation = createServerConfirmation();
    claimTimerForStop = vi.fn(async () => true);
    h.sync = {
      serverConfirmation: confirmation,
      claimTimerForStop,
      checkAndRecoverFromServer: vi.fn(),
      syncToServer: vi.fn(),
      cancelStopOnUnload: vi.fn(),
      clearServerState: vi.fn(async () => {}),
      confirmStop: vi.fn(async () => {}),
      cancelStop: vi.fn(async () => "cancelled"),
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useTimerStore.getState().resetTimer();
  });

  it("minder ikke om en forældet lokal timer, når serveren kører en frisk", () => {
    // Fanen fra i går: localStorage siger, at "old" har kørt i 22 timer.
    runLocal("old", 22 * HOUR);
    act(() => root.render(createElement(TimeTrackingBar)));
    expect(h.toast.warning).not.toHaveBeenCalled();

    // Afstemningen adopterer timeren fra udvidelsen (3 min.) og bekræfter den.
    runLocal("new", 180);
    serverAnswers("new", 180);
    expect(h.toast.warning).not.toHaveBeenCalled();
  });

  it("regner påmindelsen fra serverens starttid, ikke fanens", () => {
    runLocal("s1", 22 * HOUR);
    act(() => root.render(createElement(TimeTrackingBar)));
    serverAnswers("s1", 11 * HOUR);
    expect(reminderTitles()).toEqual(['bar.longTimer.title:{"hours":11}']);
  });

  it("stop-knappen går den almindelige stopvej, kun mens bekræftelsen gælder", async () => {
    runLocal("s1", 11 * HOUR);
    act(() => root.render(createElement(TimeTrackingBar)));
    serverAnswers("s1", 11 * HOUR);
    const [, options] = h.toast.warning.mock.calls[0];
    const key = options.id;

    // Fokus: bekræftelsen er glemt, påmindelsen skjules, og stop gør intet.
    act(() => confirmation.invalidate());
    expect(h.toast.dismiss).toHaveBeenCalledWith(key);
    await act(async () => options.action.onClick());
    expect(claimTimerForStop).not.toHaveBeenCalled();

    // Sonner melder den programmatiske skjulning som lukket; den tæller ikke.
    void act(() => options.onDismiss());
    serverAnswers("s1", 11 * HOUR);
    expect(h.toast.warning).toHaveBeenCalledTimes(2);
    const [, again] = h.toast.warning.mock.calls[1];
    // Nyt toast-id: Sonner fjerner ellers også den nye visning, mens den
    // gamle stadig er under lukning.
    expect(again.id).not.toBe(key);
    await act(async () => again.action.onClick());
    expect(claimTimerForStop).toHaveBeenCalledTimes(1);
    expect(useTimerStore.getState().isRunning).toBe(false);
  });

  const stop = async (detail?: { clientId: string }) => {
    const event = new CustomEvent("timer-stop-shortcut", {
      cancelable: true,
      detail,
    });
    await act(async () => {
      window.dispatchEvent(event);
    });
    return event;
  };

  it("saves a forgotten timer with the corrected end time", async () => {
    runLocal("s1", 13 * HOUR);
    useTimerStore.setState({ clientId: "c1", projectId: "p1" });
    act(() => root.render(createElement(TimeTrackingBar)));
    expect((await stop()).defaultPrevented).toBe(true);

    const session = h.dialog?.longSession;
    if (!session) throw new Error("no end time to correct");
    const end = new Date(session.startTime.getTime() + 8 * HOUR * 1000);
    act(() => session.onEndTimeChange(end));
    expect(h.dialog?.hours).toBe(8);
    // Changed again: still counted from the stop, not from the first change
    const later = new Date(end.getTime() + HOUR * 1000);
    act(() => h.dialog?.longSession?.onEndTimeChange(later));
    expect(h.dialog?.hours).toBe(9);

    await act(async () => {
      await h.dialog?.onSave({
        usePrepaid: false,
        isBillable: true,
        activityTypeId: null,
      });
    });
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({ hours: 9, endTime: later.toISOString() }),
    );
  });

  it("counts a paused timer from its pause, not from the save", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      runLocal("s1", 13 * HOUR);
      useTimerStore.setState({ clientId: "c1", projectId: "p1" });
      const { sessionStartTime } = useTimerStore.getState();
      const pausedAt = Date.now();
      act(() => root.render(createElement(TimeTrackingBar)));
      act(() => useTimerStore.getState().pauseTimer());
      vi.setSystemTime(pausedAt + 10 * HOUR * 1000);
      await stop();

      const session = h.dialog?.longSession;
      if (!session) throw new Error("no end time to correct");
      expect(session.startTime.getTime()).toBe(sessionStartTime);
      expect(session.endTime.getTime()).toBe(pausedAt);
      act(() => session.onEndTimeChange(new Date(pausedAt)));
      expect(h.dialog?.hours).toBe(13);
      const earlier = new Date(pausedAt - 5 * HOUR * 1000);
      act(() => h.dialog?.longSession?.onEndTimeChange(earlier));
      expect(h.dialog?.hours).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("when the save dialog is closed without saving", () => {
    const closeDialog = () =>
      act(async () => {
        await h.dialog?.onClose();
      });
    const returnToPage = () =>
      act(async () => {
        const event = new Event("pageshow");
        Object.defineProperty(event, "persisted", { value: true });
        window.dispatchEvent(event);
      });
    const setOnline = (online: boolean) =>
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => online,
      });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      runLocal("s1", 13 * HOUR);
      useTimerStore.setState({ clientId: "c1", projectId: "p1" });
      act(() => root.render(createElement(TimeTrackingBar)));
    });
    afterEach(() => {
      setOnline(true);
      vi.useRealTimers();
    });

    it.each([
      ["closed", true, closeDialog],
      ["closed offline", false, closeDialog],
      ["left with the back button", true, returnToPage],
    ])("keeps a paused timer paused (%s)", async (_name, online, leave) => {
      const pausedAt = Date.now();
      act(() => useTimerStore.getState().pauseTimer());
      vi.setSystemTime(pausedAt + 10 * HOUR * 1000);
      setOnline(online);
      await stop();
      expect(h.dialog?.isOpen).toBe(true);
      await leave();
      expect(h.dialog?.isOpen).toBe(false);
      expect(useTimerStore.getState().isRunning).toBe(false);

      vi.setSystemTime(pausedAt + 11 * HOUR * 1000);
      await stop();
      expect(h.dialog?.hours).toBe(13);
      expect(h.dialog?.longSession?.endTime.getTime()).toBe(pausedAt);
    });

    it.each([
      ["closed", true, closeDialog],
      ["closed offline", false, closeDialog],
      ["left with the back button", true, returnToPage],
    ])("lets a running timer run on (%s)", async (_name, online, leave) => {
      setOnline(online);
      await stop();
      expect(useTimerStore.getState().isRunning).toBe(false);
      await leave();
      expect(useTimerStore.getState().isRunning).toBe(true);
    });
  });

  it("tells the sender of a sync request that the bar handles it", () => {
    act(() => root.render(createElement(TimeTrackingBar)));
    const event = new Event("timer-sync-request", { cancelable: true });
    act(() => void window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(h.sync?.syncToServer).toHaveBeenCalledTimes(1);
  });

  it("does not guess the end of a pause made on another device", async () => {
    // As useTimerSync takes over a paused server timer in an empty browser
    useTimerStore.setState({
      isRunning: false,
      sessionId: "s1",
      clientId: "c1",
      startTime: null,
      sessionStartTime: Date.now() - 13 * HOUR * 1000,
      elapsedTime: 13 * HOUR,
      baseTime: 13 * HOUR,
    });
    act(() => root.render(createElement(TimeTrackingBar)));
    await stop();
    expect(h.dialog).toMatchObject({
      isOpen: true,
      hours: 13,
      longSession: null,
    });
  });

  it("uses the client picked in the timer widget", async () => {
    runLocal("s1", 13 * HOUR);
    act(() => root.render(createElement(TimeTrackingBar)));
    await stop({ clientId: "c1" });
    expect(h.dialog?.isOpen).toBe(true);
    expect(useTimerStore.getState().clientId).toBe("c1");
  });

  it("ends a short paused timer at its pause as well", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      runLocal("s1", 3 * HOUR);
      useTimerStore.setState({ clientId: "c1", projectId: "p1" });
      const { sessionStartTime } = useTimerStore.getState();
      const pausedAt = Date.now();
      act(() => root.render(createElement(TimeTrackingBar)));
      act(() => useTimerStore.getState().pauseTimer());
      for (const hoursLater of [5, 6]) {
        vi.setSystemTime(pausedAt + hoursLater * HOUR * 1000);
        await stop();
        if (hoursLater === 5) await act(async () => h.dialog?.onClose());
      }
      h.create.mockClear();
      await act(async () => {
        await h.dialog?.onSave({
          usePrepaid: false,
          isBillable: true,
          activityTypeId: null,
        });
      });
      expect(h.create).toHaveBeenCalledWith(
        expect.objectContaining({
          hours: 3,
          startTime: new Date(sessionStartTime ?? 0).toISOString(),
          endTime: new Date(pausedAt).toISOString(),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask about a normal working day", async () => {
    runLocal("s1", 9 * HOUR);
    useTimerStore.setState({ clientId: "c1" });
    act(() => root.render(createElement(TimeTrackingBar)));
    await stop();
    expect(h.dialog).toMatchObject({ isOpen: true, longSession: null });
  });
});
