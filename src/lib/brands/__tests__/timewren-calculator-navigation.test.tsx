// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Calculator } from "@/app/(timewren)/timewren-site/[locale]/calculators/Calculator";
import en from "@/i18n/timewren-site/calculators/en.json";

it("keeps the week on skip navigation and restores subsequent shared weeks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  function navigate(hash: string) {
    history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
  try {
    history.replaceState(null, "", "#start0=08:00&end0=16:00&break0=30");
    await act(() =>
      root.render(
        <Calculator
          tool="work-hours"
          locale="en"
          ui={en.ui}
          results={en.pages.workHours.results}
        >
          Cloud
        </Calculator>,
      ),
    );
    expect(el.querySelector("dd")?.textContent).toBe("7:30");
    await act(() => navigate("#main"));
    expect(el.querySelector<HTMLInputElement>("#calc-start0")?.value).toBe(
      "08:00",
    );
    expect(el.querySelector("dd")?.textContent).toBe("7:30");
    await act(() => navigate("#start1=10:00&end1=11:00"));
    expect(el.querySelector("dd")?.textContent).toBe("1:00");
  } finally {
    await act(() => root.unmount());
    history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  }
});
