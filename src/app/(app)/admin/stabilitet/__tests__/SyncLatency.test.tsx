// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import da from "@/i18n/messages/da/adminMonitoring.json";
import en from "@/i18n/messages/en/adminMonitoring.json";

/**
 * Synk-tabellen på /admin/stabilitet: enhedsnavnene kommer fra
 * sprogkatalogerne (engelsk admin så før "Mobilapp" og "Browserudvidelse").
 */

vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    admin: {
      stability: {
        syncLatency: {
          useQuery: () => ({
            isLoading: false,
            error: null,
            data: {
              days: 7,
              count: 3,
              p50Ms: 2_000,
              p90Ms: 15_000,
              byPath: [
                {
                  startSource: "mobile",
                  seenSource: "extension",
                  count: 2,
                  p50Ms: 2_000,
                  p90Ms: 15_000,
                },
                {
                  startSource: "watch",
                  seenSource: "web",
                  count: 1,
                  p50Ms: 1_000,
                  p90Ms: 1_000,
                },
              ],
            },
          }),
        },
      },
    },
  },
}));

let container: HTMLDivElement | null = null;
afterEach(() => {
  container?.remove();
  container = null;
});

async function render(locale: "da" | "en") {
  const { SyncLatency } = await import("../SyncLatency");
  container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <NextIntlClientProvider
        locale={locale}
        messages={{ adminMonitoring: locale === "da" ? da : en }}
      >
        <SyncLatency />
      </NextIntlClientProvider>,
    );
  });
  const cells = Array.from(container.querySelectorAll("tbody td")).map(
    (td) => td.textContent,
  );
  return { text: container.textContent ?? "", cells };
}

it("viser enhedsnavne på engelsk fra kataloget", async () => {
  const { text, cells } = await render("en");
  expect(cells).toContain("Mobile app");
  expect(cells).toContain("Browser extension");
  expect(cells).toContain("Web (tab)");
  expect(text).not.toContain("Mobilapp");
  expect(text).not.toContain("Browserudvidelse");
  // En ukendt kilde vises rå
  expect(cells).toContain("watch");
});

it("viser enhedsnavne på dansk fra kataloget", async () => {
  const { cells } = await render("da");
  expect(cells).toContain("Mobilapp");
  expect(cells).toContain("Browserudvidelse");
});
