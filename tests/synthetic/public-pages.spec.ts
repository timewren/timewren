import { expect, test } from "@playwright/test";

// Syntetisk check af offentlige sider i prod (ingen login), for begge brands:
// de kører i samme proces, men har hvert sit domæne, certifikat, tekster og
// login. Køres hver tredje time af .github/workflows/synthetic.yml, ikke af den
// almindelige E2E-suite.

const BRANDS = [
  {
    name: "TimeTrack",
    title: /TimeTrack/,
    front: "https://timetrack.dk/",
    app: "https://app.timetrack.dk",
  },
  {
    name: "TimeWren",
    title: /TimeWren/,
    front: "https://timewren.com/",
    app: "https://timewren.com",
  },
];

for (const brand of BRANDS) {
  test.describe(brand.name, () => {
    test("login-siden renderer med e-mail- og adgangskodefelt", async ({
      page,
    }) => {
      const res = await page.goto(`${brand.app}/login`);
      expect(res?.status()).toBe(200);
      await expect(page).toHaveTitle(brand.title);
      await expect(page.locator('input[type="email"]').first()).toBeVisible();
      await expect(
        page.locator('input[type="password"]').first(),
      ).toBeVisible();
    });

    test("forsiden renderer", async ({ page }) => {
      const res = await page.goto(brand.front);
      expect(res?.status()).toBe(200);
      await expect(page).toHaveTitle(brand.title);
      await expect(page.locator("h1").first()).toBeVisible();
    });

    test("app-health svarer healthy", async ({ request }) => {
      const res = await request.get(`${brand.app}/api/health`);
      expect(res.status()).toBe(200);
      expect((await res.json()).status).toBe("healthy");
    });
  });
}
