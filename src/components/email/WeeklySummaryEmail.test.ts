import { createElement } from "react";
import { expect, it } from "vitest";
import { renderEmail } from "@/lib/email/render-email";
import { WeeklySummaryEmail } from "./WeeklySummaryEmail";

const base = {
  userName: "Test",
  weekNumber: 51,
  year: 2026,
  hoursThisWeek: 25.6,
  hoursLastWeek: 30,
  revenueThisWeek: 18_000,
  revenueLastWeek: 20_000,
  unbilledAmount: 0,
  topClients: [],
  daysTracked: 4,
  locale: "da",
};

const text = ({ html }: { html: string }) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ");

it("viser fakturerbart, belægningsgrad og huller mod normtiden", async () => {
  const html = text(
    await renderEmail(
      createElement(WeeklySummaryEmail, {
        ...base,
        overview: {
          billableHours: 18.2,
          expectedHours: 29.6,
          utilizationPct: 61,
          missingHours: 11.8,
        },
      }),
    ),
  );
  expect(html).toContain("Fakturerbart");
  expect(html).toContain("18,2 t");
  expect(html).toContain("af 25,6 t i alt");
  expect(html).toContain("Belægningsgrad");
  expect(html).toContain("61 %");
  expect(html).toContain("af 29,6 t normtid");
  expect(html).toContain("Ugen mangler 11,8 t");
});

it("uden normtid: kun fakturerbart; uden overblik: ingen af tallene", async () => {
  const noNorm = text(
    await renderEmail(
      createElement(WeeklySummaryEmail, {
        ...base,
        overview: {
          billableHours: 5,
          expectedHours: 0,
          utilizationPct: null,
          missingHours: 0,
        },
      }),
    ),
  );
  expect(noNorm).toContain("Fakturerbart");
  expect(noNorm).not.toContain("Belægningsgrad");
  expect(noNorm).not.toContain("Ugen mangler");

  const none = text(
    await renderEmail(createElement(WeeklySummaryEmail, { ...base })),
  );
  expect(none).not.toContain("Fakturerbart");
});
