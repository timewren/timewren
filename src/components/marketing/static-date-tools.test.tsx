// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakturaSkabelon } from "./FakturaSkabelon";
import { ProjectDeadlineCalculator } from "./ProjectDeadlineCalculator";

// The pages are built statically and visited on later days. If the first
// render depends on today's date, hydration fails with React #418.
describe("marketing tools with a date", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function markupAt(iso: string, element: ReactElement): string {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(iso));
    return renderToString(element);
  }

  it.each([
    ["deadline calculator", ProjectDeadlineCalculator],
    ["invoice template", FakturaSkabelon],
  ])("renders the %s the same on a later day", (_name, Tool) => {
    const element = <Tool builtOn="2026-12-25" />;
    const buildDay = markupAt("2026-12-25T12:00:00", element);
    const visitDay = markupAt("2027-01-04T12:00:00", element);
    expect(visitDay).toBe(buildDay);
  });

  it.each([
    ["deadline calculator", ProjectDeadlineCalculator, "#startDate"],
    ["invoice template", FakturaSkabelon, "#fk-date"],
  ])(
    "hydrates the %s on a later day and shows that day",
    async (_name, Tool, field) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const element = <Tool builtOn="2026-12-25" />;
      const container = document.createElement("div");
      container.innerHTML = markupAt("2026-12-25T12:00:00", element);
      vi.setSystemTime(new Date("2027-01-04T12:00:00"));

      const onRecoverableError = vi.fn();
      let root: Root | undefined;
      await act(async () => {
        root = hydrateRoot(container, element, { onRecoverableError });
      });

      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container.querySelector<HTMLInputElement>(field)?.value).toBe(
        "2027-01-04",
      );
      await act(async () => root?.unmount());
    },
  );

  // Fails without the fix only in a zone with summer time (CI has such a run).
  it("counts six weeks across the change to winter time", () => {
    const html = markupAt(
      "2027-09-20T12:00:00",
      <ProjectDeadlineCalculator builtOn="2027-09-20" />,
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("6 kalenderuger");
    expect(html).toContain("7 kalenderuger");
    expect(html).not.toContain("8 kalenderuger");
  });

  it("suggests a due date 30 days after the invoice date", () => {
    const html = markupAt(
      "2026-12-25T12:00:00",
      <FakturaSkabelon builtOn="2026-12-25" />,
    );
    expect(html).toContain("25/12/2026");
    expect(html).toContain("24/01/2027");
  });
});
