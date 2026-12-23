import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({
  info: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));

import { useOfflineQueueStore } from "../offlineQueueStore";
import {
  requestTimerStart,
  usePausedStartStore,
  yieldToPausedTimer,
} from "../pausedStartStore";
import { useTimerStore } from "../timerStore";

describe("requestTimerStart", () => {
  const onStarted = vi.fn();
  const start = () => useTimerStore.getState().startTimer({ clientId: "b" });

  beforeEach(() => {
    toast.info.mockReset();
    onStarted.mockReset();
    useTimerStore.getState().resetTimer();
    usePausedStartStore.setState({ pending: null, hasDialog: true });
    toast.warning.mockReset();
  });

  it("melder først startet, når timeren er startet", () => {
    expect(requestTimerStart(start, onStarted)).toBe("started");
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("siger, hvilken timer der kører, i stedet for at melde startet", () => {
    useTimerStore.getState().startTimer({ description: "Møde" });
    expect(requestTimerStart(start, onStarted)).toBe("running");
    expect(onStarted).not.toHaveBeenCalled();
    expect(toast.info.mock.calls[0][0]).toContain("Møde");
  });

  it("gemmer starten til dialogen, når der er pauset tid", () => {
    useTimerStore.setState({
      sessionStartTime: 1,
      elapsedTime: 60,
      baseTime: 60,
    });
    expect(requestTimerStart(start, onStarted)).toBe("paused");
    expect(onStarted).not.toHaveBeenCalled();
    expect(usePausedStartStore.getState().pending).toEqual({
      start,
      onStarted,
    });
  });

  it("uden en dialog på siden siges det, at pausen holder starten tilbage", () => {
    usePausedStartStore.setState({ hasDialog: false });
    useTimerStore.setState({
      sessionStartTime: 1,
      elapsedTime: 3_660,
      baseTime: 3_660,
    });
    expect(requestTimerStart(start, onStarted)).toBe("paused");
    expect(usePausedStartStore.getState().pending).toBeNull();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.warning.mock.calls[0][0]).toContain("01:01:00");
  });

  it.each([
    ["rigtig tid gemmes", null, 1],
    ["eksempeltid gemmes ikke", "example", 0],
  ])("afvist af en pause på en anden enhed: %s", (_name, example, entries) => {
    useOfflineQueueStore.setState({ items: [] });
    const from = Date.now() - 600_000;
    useTimerStore.setState({
      isRunning: true,
      startTime: from,
      sessionStartTime: from,
      elapsedTime: 600,
      projectId: "example",
      exampleProjectId: example,
      timerKey: "refused",
    });
    yieldToPausedTimer({
      sessionId: "session-a",
      seconds: 7_200,
      projectId: null,
      clientId: null,
      taskId: null,
      description: "A",
    });
    expect(useOfflineQueueStore.getState().items).toHaveLength(entries);
    expect(useTimerStore.getState()).toMatchObject({
      isRunning: false,
      elapsedTime: 7_200,
      sessionId: "session-a",
    });
    // Et stop af den afviste timer må ikke ramme pausen (#1340).
    expect(useTimerStore.getState().timerKey).not.toBe("refused");
    useOfflineQueueStore.setState({ items: [] });
  });
});
