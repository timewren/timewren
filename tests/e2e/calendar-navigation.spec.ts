import { expect, type Page, test } from "./helpers";

/**
 * Regression for #1403: the first click on an arrow after the page loaded (or
 * the first click on the opposite arrow) did not move the calendar; only the
 * second click did. Every click must move exactly one step, in week view and
 * in day view, whichever arrow is clicked first.
 */

type Arrow = "Forrige" | "Næste";

const expected = {
  Uge: { start: "Uge 3", Næste: "Uge 4", Forrige: "Uge 2" },
  Dag: {
    start: "14. januar 2026",
    Næste: "15. januar 2026",
    Forrige: "13. januar 2026",
  },
} as const;

async function clickAndExpectChange(page: Page, name: Arrow): Promise<string> {
  const label = page.getByTestId("calendar-range-label");
  const before = (await label.textContent()) ?? "";
  await page.getByRole("button", { name, exact: true }).click();
  await expect(label).not.toHaveText(before);
  return (await label.textContent()) ?? "";
}

test.describe("Kalenderens pile flytter ét trin pr. klik", () => {
  for (const view of ["Uge", "Dag"] as const) {
    // Each arrow gets to be the first click on a fresh page, and each sequence
    // then switches to the opposite arrow.
    const orders: [Arrow, Arrow][] = [
      ["Næste", "Forrige"],
      ["Forrige", "Næste"],
    ];
    for (const [first, second] of orders) {
      test(`${view.toLowerCase()}svisning, først ${first.toLowerCase()}`, async ({
        page,
      }, testInfo) => {
        // Onsdag midt i en uge: ingen år- eller måneds-kant i nærheden.
        await page.clock.setFixedTime(new Date("2026-01-14T10:00:00"));
        await page.goto("/dashboard/calendar");

        const label = page.getByTestId("calendar-range-label");
        await expect(label).toBeVisible();
        if (view === "Dag") {
          await page.getByRole("button", { name: "Dag", exact: true }).click();
        }
        await expect(label).toContainText(expected[view].start);
        const start = (await label.textContent()) ?? "";

        // Screenshots of the visible range before and after the first clicks,
        // attached to the report as evidence.
        const shot = async (step: string) => {
          const path = testInfo.outputPath(`${step}.png`);
          await page.screenshot({ path });
          await testInfo.attach(step, { path, contentType: "image/png" });
        };
        await shot("1-start");

        // Første klik efter sideindlæsning.
        const step1 = await clickAndExpectChange(page, first);
        expect(step1).toContain(expected[view][first]);
        await shot(`2-efter-${first.toLowerCase()}`);

        // Første klik på den modsatte pil går tilbage til start.
        const back = await clickAndExpectChange(page, second);
        expect(back).toBe(start);
        await shot(`3-efter-${second.toLowerCase()}`);

        const step3 = await clickAndExpectChange(page, second);
        expect(step3).toContain(expected[view][second]);

        // Og vend igen.
        const again = await clickAndExpectChange(page, first);
        expect(again).toBe(start);
      });
    }
  }
});
