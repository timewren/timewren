// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ColorSwatches } from "@/components/clients/ColorSwatches";
import { NotificationToggle } from "@/components/settings/NotificationToggle";
import { loadMessages } from "@/i18n/messages/load";
import { ClientSearchCombobox } from "./ClientSearchCombobox";
import { ProjectSelect } from "./ProjectSelect";

const messages = await loadMessages("da");
let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = (ui: ReactNode) =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        {ui}
      </NextIntlClientProvider>,
    ),
  );
const pickerName = () =>
  container.querySelector('[role="combobox"]')?.getAttribute("aria-label");

it("names the client picker with its field and the chosen client", async () => {
  const picker = (value: string) => (
    <ClientSearchCombobox
      clients={[{ id: "c1", name: "Mosfjer Værksted" }]}
      value={value}
      onChange={vi.fn()}
    />
  );
  await render(picker(""));
  expect(pickerName()).toBe("Kunde: Vælg kunde");
  await render(picker("c1"));
  expect(pickerName()).toBe("Kunde: Mosfjer Værksted");
});

it("lets a visible label point at the project picker's button", async () => {
  await render(
    <ProjectSelect
      id="project"
      projects={[]}
      value={null}
      onChange={vi.fn()}
    />,
  );
  expect(container.querySelector("#project")?.getAttribute("role")).toBe(
    "combobox",
  );
  expect(pickerName()).toBe("Projekt: Vælg projekt");
});

it("names the colours and tells which one is chosen", async () => {
  const onChange = vi.fn();
  await render(<ColorSwatches value="#10b981" onChange={onChange} />);
  const green = container.querySelector<HTMLElement>('[aria-label="Grøn"]');
  expect(green?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Rød"]')?.click(),
  );
  expect(onChange).toHaveBeenCalledWith("#ef4444");
});

it("names a notification switch with its label and description", async () => {
  await render(
    <NotificationToggle
      label="Ugerapport"
      description="Overblik over ugen"
      checked
      onChange={vi.fn()}
    />,
  );
  const input = container.querySelector("input");
  const textOf = (attr: string) =>
    document.getElementById(input?.getAttribute(attr) ?? "")?.textContent;
  expect(textOf("aria-labelledby")).toBe("Ugerapport");
  expect(textOf("aria-describedby")).toBe("Overblik over ugen");
});
