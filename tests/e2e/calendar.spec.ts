import { expect, test } from "./helpers";

/**
 * Regression for QA-fund #1 (rebrand-qa.rapport.md): kalenderens auto-scroll
 * til nuværende klokkeslæt scrollede window, så ugedags-headeren (sticky
 * top-0) delte vinduets scroll-kontekst med DashboardShells sticky topbar og
 * kunne lande oven i den (reproducerede tydeligst når nu er lige efter
 * START_HOUR, fx kl. 07, hvor auto-scrollet lander præcis ved gittertoppen).
 * Fixet ved at lade kalenderens eget gitter-kort scrolle (gridScrollRef),
 * ikke window — derfor tjekkes her også at window slet ikke scroller.
 */
test.describe("Kalenderens ugedags-header overlapper ikke topbaren", () => {
  const viewports = [
    { width: 375, height: 667, label: "mobil" },
    { width: 1280, height: 900, label: "desktop" },
  ];
  const themes = ["light", "dark"] as const;

  for (const viewport of viewports) {
    for (const theme of themes) {
      test(`${viewport.label}, ${theme}`, async ({ page }) => {
        // kl. 07 = START_HOUR+1: auto-scrollet lander præcis ved
        // gittertoppen, hvilket var det reproducerbare worst case.
        await page.clock.setFixedTime(new Date("2026-01-14T07:00:00"));
        await page.addInitScript((t: string) => {
          localStorage.setItem("theme", t);
        }, theme);
        await page.setViewportSize(viewport);

        await page.goto("/dashboard/calendar");

        const dayHeader = page.getByTestId("calendar-week-day-header").first();
        await expect(dayHeader).toBeVisible();

        // Vent på at auto-scroll-effekten (smooth scroll) er færdig.
        await page.waitForTimeout(700);

        const windowScrollY = await page.evaluate(() => window.scrollY);
        expect(windowScrollY).toBe(0);

        const topbarBox = await page
          .getByTestId("dashboard-topbar")
          .boundingBox();
        const dayHeaderBox = await dayHeader.boundingBox();
        if (!topbarBox || !dayHeaderBox) {
          throw new Error("topbar eller ugedags-header blev ikke målt");
        }

        // Ugedags-headeren må starte, hvor topbaren slutter — aldrig oven i den.
        expect(dayHeaderBox.y).toBeGreaterThanOrEqual(
          topbarBox.y + topbarBox.height - 1,
        );
      });
    }
  }
});

/**
 * Klokkeslættene i venstre side og dagenes gitter skal starte i samme højde.
 * Klik aflæses i gitteret, så en forskydning registrerer en forkert tid.
 */
test.describe("Kalenderens klokkeslæt passer med gitteret", () => {
  for (const width of [1440, 390]) {
    for (const view of ["Uge", "Dag"] as const) {
      test(`dobbeltklik ud for 09:00 giver 09:00, ${view}, ${width} px`, async ({
        page,
      }) => {
        // Onsdag kl. 07, så 09:00 er synlig efter auto-scroll.
        await page.clock.setFixedTime(new Date("2026-01-14T07:00:00"));
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/dashboard/calendar");
        await page.getByRole("button", { name: view, exact: true }).click();

        const label = page.getByText("09:00", { exact: true });
        await expect(label).toBeVisible();
        // Vent på at auto-scroll-effekten (smooth scroll) er færdig.
        await page.waitForTimeout(700);

        const labelBox = await label.boundingBox();
        const dayBox =
          view === "Uge"
            ? await page
                .getByTestId("calendar-week-day-header")
                .nth(2)
                .boundingBox()
            : null;
        if (!labelBox || (view === "Uge" && !dayBox)) {
          throw new Error("klokkeslæt eller ugedags-header blev ikke målt");
        }
        // Teksten er centreret på sin timelinje.
        await page.mouse.dblclick(
          dayBox ? dayBox.x + dayBox.width / 2 : labelBox.x + 150,
          labelBox.y + labelBox.height / 2 + 1,
        );

        await expect(
          page.getByText(/ons\. 14\. jan\. · 09:00\s*[–-]\s*09:30/),
        ).toBeVisible();
      });
    }
  }
});

test("ugedags-headeren er ikke lys i mørk tilstand", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-14T07:00:00"));
  await page.goto("/dashboard/calendar");
  // Mandag: dagens dato (onsdag) har sin egen farve.
  const monday = page.getByTestId("calendar-week-day-header").first();
  await expect(monday).toBeVisible();
  // Temaet fra brugerens konto vinder over localStorage, så klassen sættes her.
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  // gray-50 i mørk tilstand, dvs. den lyse baggrund uden dark-variant.
  await expect(monday).not.toHaveCSS("background-color", "rgb(250, 250, 250)");
});
