// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { LongSessionEndTime } from "../LongSessionEndTime";

const messages = await loadMessages("en");
const startTime = new Date(2026, 11, 21, 8, 0, 20);
const endTime = new Date(2026, 11, 21, 21, 30, 40);
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (hours: number, onEndTimeChange = vi.fn()) => {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <LongSessionEndTime
          session={{ startTime, endTime, onEndTimeChange }}
          hours={hours}
        />
      </NextIntlClientProvider>,
    ),
  );
  const input = container.querySelector("input");
  if (!input) throw new Error("no input");
  return { input, onEndTimeChange };
};
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("shows the start and reports the end the user picks", () => {
  const { input, onEndTimeChange } = render(13.5);
  expect(container.textContent).toContain("21 December");
  expect(input.value).toBe("2026-12-21T21:30");
  expect(container.querySelector("[role=alert]")).toBeNull();

  type(input, "2026-12-21T16:15");
  expect(onEndTimeChange).toHaveBeenLastCalledWith(
    new Date(2026, 11, 21, 16, 15),
  );
  // Back at the stop minute: the exact stop time, seconds included
  type(input, "2026-12-21T21:30");
  expect(onEndTimeChange).toHaveBeenLastCalledWith(endTime);
});

it("says so when the time cannot be saved yet", () => {
  render(24);
  expect(container.querySelector("[role=alert]")?.textContent).toBe(
    "Pick an end time after the start that keeps the time under 24 hours.",
  );
});
