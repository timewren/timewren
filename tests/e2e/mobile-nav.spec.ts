import { readFile } from "node:fs/promises";
import { db, expect, test } from "./helpers";

test.use({ viewport: { width: 360, height: 740 } });

test("bundmenuen har Klippekort og kan stå på 360 px", async ({
  page,
}, testInfo) => {
  // Opgaver er slået fra på en ny konto; seks punkter er det trangeste tilfælde
  const authDir = testInfo.config.metadata.authDir as string;
  const email = await readFile(`${authDir}/account`, "utf8");
  await db()`
    INSERT INTO organization_modules (id, organization_id, module_key, is_available, is_enabled)
    SELECT gen_random_uuid()::text, m.organization_id, 'tasks', true, true
    FROM members m JOIN "user" u ON u.id = m.user_id
    WHERE u.email = ${email}
    ON CONFLICT (organization_id, module_key) DO UPDATE
      SET is_available = true, is_enabled = true
  `;

  await page.goto("/dashboard/overblik");
  const nav = page.getByRole("navigation", { name: "Mobilnavigation" });
  await expect(nav.getByRole("link")).toHaveText([
    "Hjem",
    "Tid",
    "Opgaver",
    "Kunder",
    "Klippekort",
    "Mere",
  ]);

  for (const link of await nav.getByRole("link").all()) {
    const name = await link.textContent();
    const box = await link.boundingBox();
    expect(box?.width, `${name}: bredde`).toBeGreaterThanOrEqual(44);
    expect(box?.height, `${name}: højde`).toBeGreaterThanOrEqual(44);
    await expect(link, `${name}: inden for skærmen`).toBeInViewport({
      ratio: 1,
    });
    // Teksten må hverken løbe ud over sit felt eller brydes
    const label = link.locator("span").last();
    expect(
      await label.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const field = element.closest("a")?.getBoundingClientRect();
        const text = range.getBoundingClientRect();
        return (
          !!field &&
          range.getClientRects().length === 1 &&
          text.left >= field.left &&
          text.right <= field.right
        );
      }),
      `${name}: teksten passer`,
    ).toBe(true);
  }

  for (const colorScheme of ["light", "dark"] as const) {
    await page.evaluate((theme) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
    }, colorScheme);
    const path = testInfo.outputPath(`bundmenu-360-${colorScheme}.png`);
    // Next.js' udviklerknap ligger oven på bundmenuen
    await page.screenshot({
      path,
      style: "nextjs-portal { display: none; }",
      animations: "disabled",
    });
    await testInfo.attach(`bundmenu-360-${colorScheme}`, { path });
  }

  await nav.getByRole("link", { name: "Klippekort", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/klippekort$/);
});
