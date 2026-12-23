// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ui from "@/i18n/messages/da/ui.json";
import { EmptyState } from "./EmptyState";
import { FilterPills } from "./FilterPills";

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const show = (node: ReactNode) =>
  act(() =>
    root.render(
      <NextIntlClientProvider locale="da" messages={{ ui }}>
        {node}
      </NextIntlClientProvider>,
    ),
  );

it("FilterPills names the group and marks the chosen filter", () => {
  const onChange = vi.fn();
  show(
    <FilterPills
      label="Filtrer efter status"
      value="all"
      onChange={onChange}
      options={[
        { value: "all", label: "Alle", count: 7 },
        { value: "overdue", label: "Forfaldne", count: 2, alert: true },
      ]}
    />,
  );
  const group = container.querySelector('[role="group"]');
  expect(group?.getAttribute("aria-label")).toBe("Filtrer efter status");
  const [all, overdue] = [...container.querySelectorAll("button")];
  expect(all.getAttribute("aria-pressed")).toBe("true");
  expect(overdue.getAttribute("aria-pressed")).toBe("false");
  act(() => overdue.click());
  expect(onChange).toHaveBeenCalledWith("overdue");
});

it("EmptyState gives one Tab stop per action", () => {
  show(
    <EmptyState
      title="Ingen klippekort"
      description="Opret det første"
      action={{ label: "Opret", href: "/dashboard/klippekort/new" }}
      secondaryAction={{ label: "Se kunder", href: "/dashboard/clients" }}
    />,
  );
  expect(container.querySelectorAll("a[href]")).toHaveLength(2);
  expect(container.querySelectorAll("button")).toHaveLength(0);
});
