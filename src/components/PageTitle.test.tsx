// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PageTitle } from "./PageTitle";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ name: "TimeTrack" }),
}));
vi.mock("@/hooks/usePageName", async (original) => ({
  ...(await original<typeof import("@/hooks/usePageName")>()),
  usePageName: () => "Fakturaer",
}));

it("keeps the page's name when the framework sets its own title later", async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<PageTitle />));
  expect(document.title).toBe("Fakturaer | TimeTrack");
  document.title = "TimeTrack: tidsregistrering med klippekort";
  await new Promise((r) => setTimeout(r, 20));
  expect(document.title).toBe("Fakturaer | TimeTrack");
  await act(async () => root.unmount());
  document.title = "Log ind";
  await new Promise((r) => setTimeout(r, 20));
  expect(document.title).toBe("Log ind");
});
