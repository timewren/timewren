// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import shell from "@/i18n/messages/da/shell.json";
import { documentTitle, usePageName } from "../usePageName";

const nav = vi.hoisted(() => ({ pathname: "/dashboard" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

let name: string | null;
function Probe() {
  name = usePageName();
  return null;
}
let main: HTMLElement;
let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  main = document.createElement("main");
  main.id = "main-content";
  container = document.createElement("div");
  document.body.append(main, container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  main.remove();
  container.remove();
});
const go = (pathname: string, h1 = "") =>
  act(async () => {
    nav.pathname = pathname;
    main.innerHTML = h1 && `<h1>${h1}</h1>`;
    root.render(
      <NextIntlClientProvider locale="da" messages={{ shell }}>
        <Probe />
      </NextIntlClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 40));
  });

it("uses the page's heading, and the menu name until it is there", async () => {
  await go("/dashboard/clients/1");
  expect(name).toBe("Kunder");
  await go("/dashboard/clients/1", "Mosfjer Værksted");
  expect(name).toBe("Mosfjer Værksted");
});

it("does not keep the previous page's heading", async () => {
  await go("/dashboard/clients/1", "Mosfjer Værksted");
  await go("/dashboard/invoices");
  expect(name).toBe("Fakturaer");
});

it("calls Home by its menu name, not by the greeting", async () => {
  await go("/dashboard", "God morgen, Kim");
  expect(name).toBe("Hjem");
});

it("puts the clock first while a timer runs", () => {
  const base = { brand: "TimeTrack", fallback: "TimeTrack - Tid" };
  expect(documentTitle({ ...base, page: "Fakturaer" })).toBe(
    "Fakturaer | TimeTrack",
  );
  expect(documentTitle({ ...base, page: "Fakturaer", clock: "01:24:08" })).toBe(
    "01:24:08 Fakturaer | TimeTrack",
  );
  expect(documentTitle({ ...base, page: null, clock: "01:24:08" })).toBe(
    "01:24:08 TimeTrack",
  );
  expect(documentTitle({ ...base, page: null })).toBe("TimeTrack - Tid");
});
