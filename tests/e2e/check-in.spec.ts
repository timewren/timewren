import type { BrowserContext } from "@playwright/test";
import { CONSENT_STATE } from "./consent";
import { db, expect, signUpAndOnboard, test } from "./helpers";

// Egen bruger: modulet Virksomhed slås til for organisationen.
test.use({ storageState: CONSENT_STATE });

/**
 * En fane, der ikke hører om ændringer andre steder fra, så den stadig viser
 * det, den vidste. Kun svaret på dens eget klik kan få den til at hente igen.
 */
async function deafTab(context: BrowserContext) {
  const tab = await context.newPage();
  await tab.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", { value: undefined });
  });
  await tab.route(/\/api\/realtime/, (route) => route.abort());
  return tab;
}

test("fremmødeboksen siger til, når man er checket ind eller ud i en anden fane", async ({
  page,
}, testInfo) => {
  const email = await signUpAndOnboard(page, "E2E Fremmøde");
  await db()`
    INSERT INTO organization_modules (id, organization_id, module_key, is_available, is_enabled)
    SELECT gen_random_uuid()::text, m.organization_id, 'enterprise', true, true
    FROM members m JOIN "user" u ON u.id = m.user_id
    WHERE u.email = ${email}
    ON CONFLICT (organization_id, module_key) DO UPDATE
      SET is_available = true, is_enabled = true
  `;
  const checkIns = () => db()`
    SELECT c.checked_out_at IS NULL AS open
    FROM check_ins c JOIN "user" u ON u.id = c.user_id
    WHERE u.email = ${email}
  `;
  const other = await deafTab(page.context());
  const checkIn = { name: "Check ind", exact: true };
  const checkOut = { name: "Check ud", exact: true };
  for (const tab of [page, other]) {
    await tab.goto("/dashboard/enterprise");
    await expect(tab.getByRole("button", checkIn)).toBeVisible();
  }

  await page.getByRole("button", checkIn).click();
  await expect(page.getByRole("button", checkOut)).toBeVisible();
  await other.getByRole("button", checkIn).click();
  await expect(other.getByText("Du er allerede checket ind")).toBeVisible();
  await other.screenshot({ path: testInfo.outputPath("allerede-ind.png") });
  await expect(other.getByRole("button", checkOut)).toBeVisible();
  expect([...(await checkIns())]).toEqual([{ open: true }]);

  await page.getByRole("button", checkOut).click();
  await expect(page.getByRole("button", checkIn)).toBeVisible();
  await other.getByRole("button", checkOut).click();
  await expect(other.getByText("Du er allerede checket ud")).toBeVisible();
  await other.screenshot({ path: testInfo.outputPath("allerede-ud.png") });
  await expect(other.getByRole("button", checkIn)).toBeVisible();
  expect([...(await checkIns())]).toEqual([{ open: false }]);
});
