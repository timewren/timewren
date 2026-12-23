// @vitest-environment happy-dom
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServerConfirmation } from "@/lib/timer/server-confirmation";
import { useTimerStore } from "@/stores/timerStore";
import type { SaveTimeEntryModalProps } from "../timer/SaveTimeEntryModal";

/**
 * The real idle dialog and the real timer bar together: "Stop the timer at
 * HH:MM" goes from one to the other through a window event.
 */
const h = vi.hoisted(() => ({
  sync: null as null | Record<string, unknown>,
  dialog: null as null | SaveTimeEntryModalProps,
  idle: null as null | { onIdle: () => void; onActive: () => void },
  idleDetectedAt: null as null | string,
}));

vi.mock("sonner", () => ({
  toast: {
    warning: vi.fn(),
    dismiss: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/hooks/useTimerSync", () => ({ useTimerSync: () => h.sync }));
vi.mock("@/hooks/useTimerShortcuts", () => ({ useTimerShortcuts: () => {} }));
vi.mock("@/hooks/useTimerTabOwner", () => ({
  useTimerTabOwner: () => ({ isOwner: true }),
}));
vi.mock("@/hooks/useIdleDetection", () => ({
  useIdleDetection: (options: NonNullable<typeof h.idle>) => {
    h.idle = options;
    return { isIdle: false };
  },
}));
vi.mock("@/hooks/useWakeLock", () => ({
  useWakeLock: () => ({ request: () => {}, release: () => {} }),
}));
vi.mock("@/hooks/useBadge", () => ({
  useBadge: () => ({ isSupported: false, clearBadge: () => {} }),
}));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ id: "timetrack", name: "TimeTrack" }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/components/ui", () => ({
  ConfirmDialog: () => null,
  Modal: (props: { isOpen: boolean; children: ReactNode }) =>
    props.isOpen ? props.children : null,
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
  const node = (path: string): object =>
    new Proxy(() => node(path), {
      get: (_t, prop) => {
        if (prop === "useQuery")
          return () => ({
            data: path.endsWith("getIdleSettings")
              ? { idleThresholdMinutes: 5, autoPauseAfterMinutes: 120 }
              : undefined,
          });
        if (prop === "useMutation")
          return () => ({
            mutate: () => {},
            mutateAsync: async () =>
              path.endsWith("reportIdle")
                ? { idleDetectedAt: h.idleDetectedAt }
                : undefined,
            isPending: false,
          });
        return node(`${path}.${String(prop)}`);
      },
    });
  return { trpc: node("trpc") };
});

const { TimeTrackingBar } = await import("../TimeTrackingBar");
const { TimerEnhancements } = await import("../TimerEnhancements");

const HOUR = 3600;
const MINUTE = 60;

describe("stop at the time the user went idle", () => {
  let container: HTMLElement;
  let root: Root;
  let startedAt: number;

  const timer = () => useTimerStore.getState();
  const at = (seconds: number) => startedAt + seconds * 1000;
  const setClock = (seconds: number) => {
    vi.setSystemTime(at(seconds));
    act(() => timer().tick());
  };
  const click = (label: string) =>
    act(async () => {
      const button = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === label,
      );
      if (!button) throw new Error(`no button: ${label}`);
      button.click();
    });
  const stop = () =>
    act(async () => {
      window.dispatchEvent(new CustomEvent("timer-stop-shortcut"));
    });
  const closeDialog = async () => {
    expect(h.dialog?.isOpen).toBe(true);
    await act(async () => {
      await h.dialog?.onClose();
    });
    expect(h.dialog?.isOpen).toBe(false);
  };
  const comeBack = async (idleAt: number, now: number) => {
    setClock(now);
    h.idleDetectedAt = new Date(at(idleAt)).toISOString();
    await act(async () => h.idle?.onActive());
  };

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    timer().resetTimer();
    startedAt = Date.now();
    useTimerStore.setState({
      isRunning: true,
      sessionId: "s1",
      clientId: "c1",
      projectId: "p1",
      startTime: startedAt,
      sessionStartTime: startedAt,
      lastPause: null,
    });
    h.sync = {
      serverConfirmation: createServerConfirmation(),
      claimTimerForStop: vi.fn(async () => true),
      checkAndRecoverFromServer: vi.fn(),
      syncToServer: vi.fn(),
      cancelStopOnUnload: vi.fn(),
      cancelStop: vi.fn(async () => "cancelled"),
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() =>
      root.render(
        createElement(
          Fragment,
          null,
          createElement(TimeTrackingBar),
          createElement(TimerEnhancements),
        ),
      ),
    );
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    timer().resetTimer();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps an auto-paused timer paused when the save dialog is closed", async () => {
    await comeBack(13 * HOUR, 23 * HOUR);
    expect(timer()).toMatchObject({ isRunning: false, elapsedTime: 13 * HOUR });

    await click("enhancements.stopAt");
    expect(h.dialog?.hours).toBe(13);
    expect(h.dialog?.longSession?.endTime.getTime()).toBe(at(13 * HOUR));
    await closeDialog();
    expect(timer().isRunning).toBe(false);

    setClock(24 * HOUR);
    await stop();
    expect(h.dialog?.hours).toBe(13);
    const session = h.dialog?.longSession;
    expect(session?.endTime.getTime()).toBe(at(13 * HOUR));
    act(() => session?.onEndTimeChange(new Date(at(13 * HOUR))));
    expect(h.dialog?.hours).toBe(13);
  });

  it("keeps an auto-paused timer paused when the question is left for later", async () => {
    await comeBack(13 * HOUR, 23 * HOUR);
    await click("enhancements.decideLater");
    await stop();
    await closeDialog();
    expect(timer().isRunning).toBe(false);
    setClock(24 * HOUR);
    await stop();
    expect(h.dialog?.longSession?.endTime.getTime()).toBe(at(13 * HOUR));
  });

  it("keeps a timer paused that was paused while the question was open", async () => {
    await comeBack(13 * HOUR, 13 * HOUR + 30 * MINUTE);
    expect(timer().isRunning).toBe(true);
    act(() => timer().pauseTimer());

    await click("enhancements.stopAt");
    expect(h.dialog?.hours).toBe(13);
    await closeDialog();
    expect(timer().isRunning).toBe(false);

    setClock(20 * HOUR);
    await stop();
    expect(h.dialog?.hours).toBe(13);
    expect(h.dialog?.longSession?.endTime.getTime()).toBe(at(13 * HOUR));
  });

  it("lets a running timer run on without the time away", async () => {
    await comeBack(13 * HOUR, 13 * HOUR + 30 * MINUTE);
    await click("enhancements.stopAt");
    // Fraværet er afgjort i idle-dialogen: intet nyt valg, intet endAt
    expect(h.sync?.claimTimerForStop).toHaveBeenCalledWith({
      endTime: at(13 * HOUR),
      runStart: startedAt,
      endAt: undefined,
      request: expect.objectContaining({ sessionId: "s1" }),
    });
    expect(h.dialog?.hours).toBe(13);
    expect(h.dialog?.longSession?.endTime.getTime()).toBe(at(13 * HOUR));
    await closeDialog();
    expect(timer()).toMatchObject({ isRunning: true, elapsedTime: 13 * HOUR });
  });
});
