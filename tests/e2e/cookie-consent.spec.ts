import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";

/**
 * The attribution cookie follows the visitor's choice, and the cookie page
 * names every cookie the pages set. The shared fixture blocks external
 * requests, so Google is never called.
 */

test.use({ storageState: { cookies: [], origins: [] } });

const names = async (page: Page) =>
  (await page.context().cookies()).map((cookie) => cookie.name);

test.beforeEach(async ({ page }) => {
  await page.goto("/cookies?gclid=test");
  await expect(
    page.getByRole("button", { name: "Kun nødvendige" }),
  ).toBeVisible();
});

test("sets no attribution cookie before a choice or after a refusal", async ({
  page,
}) => {
  await page.waitForTimeout(500);
  expect(await names(page)).not.toContain("tt_attr");
  await page.getByRole("button", { name: "Kun nødvendige" }).click();
  await page.reload();
  await page.waitForTimeout(500);
  expect(await names(page)).not.toContain("tt_attr");
});

test("sets it after consent, removes it on withdrawal, and documents all cookies", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Accepter alle" }).click();
  await expect.poll(() => names(page)).toContain("tt_attr");

  const text = await page.locator("body").textContent();
  for (const name of await names(page)) {
    expect(text, `${name} mangler på cookiesiden`).toContain(name);
  }

  await page.getByRole("button", { name: "Skift cookievalg" }).click();
  await page
    .getByRole("switch", { name: "Marketing" })
    .uncheck({ force: true });
  await page.getByRole("button", { name: "Gem valg" }).click();
  await expect.poll(() => names(page)).not.toContain("tt_attr");
});
