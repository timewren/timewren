import { beforeEach, describe, expect, it } from "vitest";
import { useTimerStore } from "../timerStore";

/**
 * En pause er tid, der endnu ikke er en post. Ingen startaktion må erstatte
 * den: de svarer "paused" og lader tilstanden stå.
 */
const store = () => useTimerStore.getState();
const starts: [string, () => unknown][] = [
  ["startTimer", () => store().startTimer({ clientId: "client-b" })],
  ["resumeFromEntry", () => store().resumeFromEntry({ description: "B" })],
  [
    "startTimerFromTask",
    () => store().startTimerFromTask({ id: "task-b", title: "B" }),
  ],
  [
    "continueEntry",
    () => store().continueEntry({ entryId: "b", description: "B", hours: 1 }),
  ],
  [
    "resumeAsSegment",
    () => store().resumeAsSegment({ entryId: "b", description: "B" }),
  ],
];

describe("timerStore: start mens der er pauset, ugemt tid", () => {
  beforeEach(() => {
    store().resetTimer();
    useTimerStore.setState({
      isRunning: false,
      sessionStartTime: Date.now() - 3 * 3_600_000,
      startTime: null,
      baseTime: 7_200,
      elapsedTime: 7_200,
      clientId: "client-a",
      description: "A",
      sessionId: "session-a",
    });
  });

  it.each(starts)("%s bevarer 7.200 pausede sekunder", (_name, start) => {
    const before = store();
    expect(start()).toBe("paused");
    expect(store()).toEqual(before);
  });

  it.each(starts)("%s rører ikke en kørende timer", (_name, start) => {
    store().resumeTimer();
    const before = store();
    expect(start()).toBe("running");
    expect(store()).toEqual(before);
  });

  it.each(starts)(
    "%s starter oven på en rest uden sessionsstart (allerede gemt)",
    (_name, start) => {
      useTimerStore.setState({ sessionStartTime: null });
      expect(start()).toBe("started");
      expect(store()).toMatchObject({ isRunning: true, elapsedTime: 0 });
    },
  );

  it("serverens kørende timer kan stadig adopteres over en lokal pause", () => {
    expect(
      store().startTimer({ clientId: "client-b", adoptServerTimer: true }),
    ).toBe("started");
    expect(store()).toMatchObject({ isRunning: true, clientId: "client-b" });
  });

  it("resumeTimer på en kørende timer flytter ikke starten", () => {
    const start = Date.now() - 1_800_000;
    useTimerStore.setState({
      isRunning: true,
      startTime: start,
      baseTime: 0,
      elapsedTime: 1_800,
    });
    store().resumeTimer();
    expect(store().startTime).toBe(start);
  });
});
