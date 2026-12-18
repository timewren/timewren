// @vitest-environment happy-dom
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { trackVisit } from "@/lib/umami-events";
import { PlanSelector } from "./PlanSelector";

vi.mock("@/lib/umami-events", () => ({ trackVisit: vi.fn() }));

it("reports a mobile plan change once, using the tier instead of the translated label", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() =>
      root.render(
        <PlanSelector
          names={{
            free: "Gratis",
            privat: "Privat",
            solo: "Selvstændig",
            team: "Team",
            business: "Virksomhed",
          }}
          label="Vælg en plan"
        />,
      ),
    );
    expect(trackVisit).not.toHaveBeenCalled();
    const option = host.querySelector<HTMLInputElement>(
      'input[value="business"]',
    );
    option?.click();
    option?.click();
    expect(trackVisit).toHaveBeenCalledExactlyOnceWith("pricing_compare_open", {
      plan: "business",
    });
  } finally {
    root.unmount();
    host.remove();
  }
});
