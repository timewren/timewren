import { afterEach, describe, expect, it, vi } from "vitest";
import { createRunSlots, RunSlotTimeoutError } from "../run-slots";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("createRunSlots", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs at most max at a time, and everything in the end", async () => {
    const withSlot = createRunSlots(2);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        withSlot(async () => {
          peak = Math.max(peak, ++active);
          await tick();
          active--;
          return i;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("frees the slot when the work throws", async () => {
    const withSlot = createRunSlots(1);
    await expect(
      withSlot(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(withSlot(async () => "next")).resolves.toBe("next");
  });

  it("gives up after maxWaitMs without running, and without losing a slot", async () => {
    vi.useFakeTimers();
    const withSlot = createRunSlots(1, { maxWaitMs: 1000 });
    let finish = () => {};
    const first = withSlot(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const late = vi.fn(async () => {});
    const second = expect(withSlot(late)).rejects.toBeInstanceOf(
      RunSlotTimeoutError,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await second;
    expect(late).not.toHaveBeenCalled();
    finish();
    await first;
    await expect(withSlot(async () => "free")).resolves.toBe("free");
  });
});
