// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import forms from "@/i18n/messages/da/forms.json";
import { MarketingIntlProvider } from "./MarketingIntlProvider";
import { MinutterTilTimerBeregner } from "./MinutterTilTimerBeregner";
import { TimeloenBeregner } from "./TimeloenBeregner";
import { ToolUsageTracker } from "./ToolUsageTracker";

const container = document.createElement("div");
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.render(null));
  vi.unstubAllGlobals();
});

async function change(id: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) throw new Error(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it.each([
  ["timeloen-beregner", TimeloenBeregner, ["tl-timer-a"]],
  ["timeloen-beregner", TimeloenBeregner, ["tl-time"]],
  ["minutter-til-timer", MinutterTilTimerBeregner, ["mt-decimal"]],
  ["minutter-til-timer", MinutterTilTimerBeregner, ["mt-timer", "mt-minutter"]],
  ["minutter-til-timer", MinutterTilTimerBeregner, ["mt-timepris"]],
] as const)(
  "requires a valid edited result for %s (%#)",
  async (tool, Calculator, fields) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await act(async () =>
      root.render(
        <MarketingIntlProvider locale="da" messages={{ forms }}>
          <ToolUsageTracker tool={tool}>
            <Calculator />
          </ToolUsageTracker>
        </MarketingIntlProvider>,
      ),
    );
    const link = () =>
      container.querySelector(`a[href*="register?kilde=${tool}"]`);
    expect(link()).toBeNull();
    for (const id of fields) await change(id, "");
    expect(link()).toBeNull();
    await change(fields[0], "12");
    expect(link()?.hasAttribute("data-calculator-result")).toBe(true);
    await change(fields[0], "");
    expect(link()).toBeNull();
  },
);
