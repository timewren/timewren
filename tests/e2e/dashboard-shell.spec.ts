import * as dotenv from "dotenv";
import postgres from "postgres";
import { CONSENT_STATE } from "./consent";
import {
  expect,
  isolateContext,
  login,
  signUpAndOnboard,
  test,
} from "./helpers";

/**
 * Skallen omkring dashboardet: hvem får den at se, og hvornår. Samme spec
 * kører mod en server med og uden DASHBOARD_SERVER_SHELL=1 (session og profil
 * hentet på serveren), for adfærden skal være den samme. Sæt
 * E2E_SERVER_SHELL=1, når serveren kører med flaget, så testes gevinsten også.
 */
if (!process.env.DATABASE_URL) {
  dotenv.config({ path: ".env.local", quiet: true });
}
const serverShell = process.env.E2E_SERVER_SHELL === "1";
const sql = postgres(process.env.DATABASE_URL ?? "", { max: 1 });
test.afterAll(() => sql.end());

const promptField = /Hvad har du lavet/;

test.describe("Dashboardets skal", () => {
  // Hver test har sin egen konto: de ændrer session og abonnement.
  test.use({ storageState: CONSENT_STATE });

  test("ny bruger lander på Hjem, og sidens egne data venter ikke på skallen", async ({
    page,
  }) => {
    await signUpAndOnboard(page, "E2E Skal");
    const calls: { at: number; paths: string[] }[] = [];
    let profileAnswered = Number.POSITIVE_INFINITY;
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith("/api/trpc/"))
        calls.push({
          at: Date.now(),
          paths: path.slice("/api/trpc/".length).split(","),
        });
    });
    page.on("response", (r) => {
      if (/user\.getProfile/.test(r.url()))
        profileAnswered = Math.min(profileAnswered, Date.now());
    });
    // Hverken betalingsmur eller fejlside må blinke frem undervejs.
    await page.addInitScript(() => {
      const w = window as unknown as { flashed: string[] };
      w.flashed = [];
      new MutationObserver(() => {
        const wall = document.querySelector("h1, h2")?.textContent ?? "";
        if (/abonnement|prøveperiode er udløbet|forbinde/i.test(wall))
          w.flashed.push(wall);
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await expect(page.getByLabel(promptField).first()).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { flashed: string[] }).flashed,
      ),
    ).toEqual([]);
    const own = calls.find((c) => c.paths.includes("dashboard.homeToday"));
    expect(own).toBeDefined();
    if (serverShell) {
      expect(own?.at).toBe(calls[0].at);
      // En ny konto henter profilen igen, når opstarten har gemt noget.
      expect(own?.at).toBeLessThan(profileAnswered);
    }
  });

  test("log ud fører til login, og tilbage-knappen viser ikke dashboardet", async ({
    page,
  }) => {
    await signUpAndOnboard(page, "E2E Afgang");
    await page.reload();
    await expect(page.getByLabel(promptField).first()).toBeVisible();
    await page.getByRole("button", { name: /bruger menu/ }).click();
    await page.getByRole("button", { name: "Log ud" }).first().click();
    await expect(page).toHaveURL(/\/login/);
    await page.goBack();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel(promptField)).toHaveCount(0);
  });

  test("en anden bruger i samme fane ser kun sine egne oplysninger", async ({
    page,
    browser,
  }) => {
    const other = await browser.newContext({ storageState: CONSENT_STATE });
    await isolateContext(other);
    const second = await signUpAndOnboard(await other.newPage(), "Bruger To");
    await other.close();

    await signUpAndOnboard(page, "Bruger Et");
    await page.reload();
    await page.getByRole("button", { name: /bruger menu/ }).click();
    await page.getByRole("button", { name: "Log ud" }).first().click();
    await expect(page).toHaveURL(/\/login/);
    await login(page, second);
    await expect(
      page.getByRole("button", { name: /Bruger To/ }).first(),
    ).toBeVisible();
    await expect(page.getByText("Bruger Et")).toHaveCount(0);
  });

  test("udløbet session sender til login", async ({ page }) => {
    const email = await signUpAndOnboard(page, "E2E Udløbet");
    await sql`
      DELETE FROM session
      WHERE "userId" = (SELECT id FROM "user" WHERE email = ${email})`;
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
  });

  test("uden forbindelse til sessionen logges ingen ud", async ({ page }) => {
    await signUpAndOnboard(page, "E2E Offline");
    await page.route("**/api/auth/get-session**", (r) => r.abort());
    await page.reload();
    if (serverShell) {
      // Serveren har svaret på sessionen, så appen kan bruges.
      await expect(page.getByLabel(promptField).first()).toBeVisible();
    } else {
      await expect(
        page.getByRole("heading", { name: /Kunne ikke forbinde/ }),
      ).toBeVisible();
    }
    await page.waitForTimeout(3000);
    await expect(page).toHaveURL(/\/dashboard/);
    await page.unroute("**/api/auth/get-session**");
    await page.reload();
    await expect(page.getByLabel(promptField).first()).toBeVisible();
  });

  test("skift af organisation viser den nye", async ({ page, browser }) => {
    const other = await browser.newContext({ storageState: CONSENT_STATE });
    await isolateContext(other);
    const owner = await signUpAndOnboard(
      await other.newPage(),
      "Vært Sørensen",
    );
    await other.close();
    const email = await signUpAndOnboard(page, "E2E Skift");
    await sql`
      INSERT INTO members (id, organization_id, user_id, role)
      SELECT ${crypto.randomUUID()}, m.organization_id, guest.id, 'member'
      FROM members m
      JOIN "user" host ON host.id = m.user_id AND host.email = ${owner}
      CROSS JOIN (SELECT id FROM "user" WHERE email = ${email}) guest`;
    await page.reload();
    await page
      .getByRole("button", { name: /E2E Skifts? arbejdsområde/ })
      .click();
    // Skiftet genindlæser selv siden.
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: /Vært Sørensen/ }).click();
    await reloaded;
    await expect(
      page.getByRole("button", { name: /Vært Sørensen/ }),
    ).toBeVisible();
    // Også efter en ny indlæsning, hvor serveren kan have slået skallen op.
    await page.reload();
    await expect(
      page.getByRole("button", { name: /Vært Sørensen/ }),
    ).toBeVisible();
    await expect(page.getByLabel(promptField).first()).toBeVisible();
  });

  test("udløbet prøve viser betalingsmuren, og forfalden betaling en advarsel", async ({
    page,
  }) => {
    const email = await signUpAndOnboard(page, "E2E Prøve");
    const owner = sql`(SELECT id FROM "user" WHERE email = ${email})`;
    await sql`
      UPDATE subscriptions SET status = 'trialing', is_trial = true,
        trial_ends_at = now() - interval '2 days'
      WHERE user_id = ${owner}`;
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: /prøve/i })).toBeVisible();
    await expect(page.getByLabel(promptField)).toHaveCount(0);

    await sql`
      UPDATE subscriptions SET status = 'past_due', is_trial = false,
        past_due_since = now() - interval '1 day'
      WHERE user_id = ${owner}`;
    await page.goto("/dashboard");
    await expect(page.getByText(/Din betaling er fejlet/)).toBeVisible();
    await expect(page.getByLabel(promptField).first()).toBeVisible();
  });
});
