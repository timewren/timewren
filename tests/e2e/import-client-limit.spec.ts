import type { Page, TestInfo } from "@playwright/test";
import { CONSENT_STATE } from "./consent";
import { db, expect, setFreeTier, signUpAndOnboard, test } from "./helpers";

/**
 * Importen på Gratis: filen tjekkes først, brugeren vælger selv kunderne, når
 * der ikke er plads til alle, og resultatet siger, hvad der blev udeladt.
 */
test.use({
  storageState: CONSENT_STATE,
  viewport: { width: 360, height: 740 },
});

async function addClients(email: string, names: string[]) {
  for (const name of names) {
    await db()`
      INSERT INTO clients (id, user_id, organization_id, name)
      SELECT gen_random_uuid(), u.id, m.organization_id, ${name}
      FROM "user" u JOIN members m ON m.user_id = u.id
      WHERE u.email = ${email}
    `;
  }
}

/** Modulet er slået fra på en ny konto og kræves af alle importer. */
async function enableIntegrations(email: string) {
  await db()`
    INSERT INTO organization_modules (id, organization_id, module_key, is_available, is_enabled)
    SELECT gen_random_uuid(), m.organization_id, 'integrations', true, true
    FROM members m JOIN "user" u ON u.id = m.user_id
    WHERE u.email = ${email}
    ON CONFLICT (organization_id, module_key) DO UPDATE
      SET is_available = true, is_enabled = true
  `;
}

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, "siden kan rulles sidelæns").toBeLessThanOrEqual(0);
}

const togglCsv = (names: string[]) =>
  [
    "Client,Project,Description,Task,Tags,Billable,Start date,Start time,End date,End time,Duration,Amount (DKK)",
    ...names.map((n) => `${n},Web,Arbejde,,,Yes,2026-11-20,,,,01:00:00,`),
  ].join("\n");

test("Toggl: vælg kunder med tastaturet på 360 px", async ({
  page,
}, testInfo) => {
  const email = await signUpAndOnboard(page, "E2E Import");
  await setFreeTier(email);
  await enableIntegrations(email);
  await addClients(email, ["Allerede Kunde"]);

  await page.goto("/dashboard/integrations/import-toggl");
  await page.locator("#import-file").setInputFiles({
    name: "toggl.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      togglCsv([
        "Allerede Kunde",
        "Birk Arkitekter",
        "Cedertræ og Sønner Tømrerforretning ApS",
        "Dansk Tag",
        "Egeskov Kommunikation",
      ]),
    ),
  });
  await page.getByRole("combobox").selectOption("YYYY-MM-DD");
  await page.getByRole("button", { name: "Tjek filen" }).press("Enter");

  const heading = page.getByRole("heading", { name: "Filen har 4 nye kunder" });
  await expect(heading).toBeFocused();
  await expect(page.getByText("Der er plads til 2 nye kunder.")).toBeVisible();
  const submit = page.getByRole("button", { name: "Importér", exact: true });
  // Filen har også en kunde, der findes i forvejen, så den kan altid importeres
  await expect(submit).toBeEnabled();
  await expect(page.getByText("0 af 2 valgt.")).toBeVisible();

  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("checkbox", { name: /Birk Arkitekter/ }),
  ).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(page.getByText("2 af 2 valgt.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Egeskov/ })).toBeDisabled();
  await shot(page, testInfo, "import-vaelg-360");

  await submit.press("Enter");
  await expect(page.getByText("2 kunder er udeladt")).toBeVisible();
  await expect(
    page.getByText("Egeskov Kommunikation: 1 projekt, 1 tidspost"),
  ).toBeVisible();
  await shot(page, testInfo, "import-resultat-360");

  const names = await db()`
    SELECT c.name FROM clients c
    JOIN members m ON m.organization_id = c.organization_id
    JOIN "user" u ON u.id = m.user_id
    WHERE u.email = ${email} ORDER BY c.name
  `;
  expect(names.map((r) => r.name)).toEqual([
    "Allerede Kunde",
    "Birk Arkitekter",
    "Dansk Tag",
  ]);
});

/** TimeOps' eget API erstattes; resten er appen og databasen. */
async function mockTimeOps(page: Page, importId: string) {
  const answers = {
    testConnection: {
      ok: true,
      organization: { name: "Testfirma", vatNumber: null },
    },
    createPreview: { importId },
  };
  for (const [name, json] of Object.entries(answers)) {
    await page.route(`**/api/trpc/imports.${name}?*`, (route) =>
      route.fulfill({ json: [{ result: { data: { json } } }] }),
    );
  }
}

test("TimeOps: en fuld konto kan importere tid uden projekt", async ({
  page,
}, testInfo) => {
  const email = await signUpAndOnboard(page, "E2E TimeOps");
  await setFreeTier(email);
  await enableIntegrations(email);
  await addClients(email, ["Kunde Et", "Kunde To", "Kunde Tre"]);
  const client = (sourceId: string, name: string) => ({
    sourceId,
    name,
    vatNumber: null,
    defaultRate: null,
    conflict: null,
  });
  const previewData = {
    organization: { name: "Testfirma", vatNumber: null },
    clients: [client("1", "Birk Arkitekter"), client("2", "Dansk Tag")],
    projects: [],
    tags: [],
    entryCount: 60,
    dateRange: null,
  };
  const [row] = await db()`
    INSERT INTO imports (id, user_id, organization_id, source, status, total_entries, preview_data)
    SELECT gen_random_uuid(), u.id, m.organization_id, 'timeops', 'preview_ready', 60,
      ${JSON.stringify(previewData)}::text::jsonb
    FROM "user" u JOIN members m ON m.user_id = u.id
    WHERE u.email = ${email}
    RETURNING id
  `;
  await mockTimeOps(page, row.id);

  await page.goto("/dashboard/integrations/import-timeops");
  await page.locator('input[type="password"]').fill("test");
  await page.getByRole("button", { name: "Test forbindelse" }).click();
  await page.getByRole("button", { name: "Næste" }).click();

  await expect(
    page.getByText(
      "Alle nye kunder bliver udeladt med deres projekter og tid.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Tid uden projekt i TimeOps kommer altid med."),
  ).toBeVisible();
  await shot(page, testInfo, "timeops-uden-projekt-360");

  await page.getByRole("button", { name: "Start import" }).click();
  await expect
    .poll(async () => {
      const [saved] = await db()`
        SELECT status, conflict_resolutions->'clients' AS clients
        FROM imports WHERE id = ${row.id}
      `;
      return saved;
    })
    .toEqual({ status: "running", clients: { "1": "omit", "2": "omit" } });
});
