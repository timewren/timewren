import { randomUUID } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";
import { createEmailVerificationToken } from "better-auth/api";
import { cleanupTestAccount } from "./cleanup-account";
import { BASE_URL, CONSENT_STATE } from "./consent";
import {
  db,
  expect,
  generateUniqueEmail,
  login,
  markChangelogSeen,
  markEmailVerified,
  markTourSeen,
  register,
  TEST_PASSWORD,
  test,
  waitForSubscription,
} from "./helpers";

/**
 * Invitationssiden: hvert link indløses én gang, også når svaret giver
 * browseren en ny session. Forløbet med bekræftelseslinket kræver serverens
 * BETTER_AUTH_SECRET.
 */
test.use({ storageState: CONSENT_STATE });

const SECRET = process.env.BETTER_AUTH_SECRET;
const ORG_NAME = "Firmaet ApS";
const FULL = "Teamet har ikke en ledig plads lige nu";
const acceptPath = (id: string) => `/auth/accept-invitation?token=${id}`;

let invited: { ownerEmail: string; orgId: string }[] = [];
test.afterEach(async () => {
  for (const { ownerEmail, orgId } of invited) {
    // En ejer med et medlem mere kan ikke slettes, så organisationen først.
    await db()`DELETE FROM subscriptions WHERE organization_id = ${orgId}`;
    await db()`DELETE FROM organizations WHERE id = ${orgId}`;
    await cleanupTestAccount(db(), ownerEmail);
  }
  invited = [];
});

/** En organisation med ledige pladser og en invitation til `email`. */
async function invite(
  email: string,
  { expired = false, seats = 5 } = {},
): Promise<string> {
  const sql = db();
  const ownerId = randomUUID();
  const orgId = randomUUID();
  const invitationId = randomUUID();
  const ownerEmail = generateUniqueEmail();
  invited.push({ ownerEmail, orgId });
  await sql`INSERT INTO "user" (id, email, name, "emailVerified")
    VALUES (${ownerId}, ${ownerEmail}, 'Ejer', true)`;
  await sql`INSERT INTO organizations (id, name, slug)
    VALUES (${orgId}, ${ORG_NAME}, ${orgId})`;
  await sql`INSERT INTO members (id, organization_id, user_id, role)
    VALUES (${randomUUID()}, ${orgId}, ${ownerId}, 'owner')`;
  await sql`INSERT INTO subscriptions
    (user_id, organization_id, billing_cycle, status, trial_ends_at, max_seats, plan_tier)
    VALUES (${ownerId}, ${orgId}, 'monthly', 'active', now(), ${seats}, 'team')`;
  await sql`INSERT INTO invitations
    (id, organization_id, email, role, inviter_id, expires_at)
    VALUES (${invitationId}, ${orgId}, ${email}, 'member', ${ownerId},
      ${new Date(Date.now() + (expired ? -1 : 1) * 86_400_000).toISOString()})`;
  return invitationId;
}

const setSeats = (invitationId: string, seats: number) =>
  db()`UPDATE subscriptions SET max_seats = ${seats} WHERE organization_id =
    (SELECT organization_id FROM invitations WHERE id = ${invitationId})`;

/** Brugerens organisationer, og status på invitationen. */
async function membership(email: string, invitationId: string) {
  const orgs = await db()`SELECT o.name FROM members m
    JOIN "user" u ON u.id = m.user_id
    JOIN organizations o ON o.id = m.organization_id
    WHERE u.email = ${email} ORDER BY o.name`;
  const [invitation] = await db()`SELECT status FROM invitations
    WHERE id = ${invitationId}`;
  return { orgs: orgs.map((org) => org.name), invitation: invitation.status };
}

/** Tilmeldt fra linket og bekræftet i samme browser, mens teamet er fuldt. */
async function confirmOnFullTeam(page: Page, email: string) {
  const invitationId = await invite(email, { seats: 1 });
  const path = acceptPath(invitationId);
  await register(page, "Ny Kollega", email, TEST_PASSWORD, path);
  await markTourSeen(email);
  await markChangelogSeen(email);
  await page.goto(await verifyLink(email, path));
  await expect(page.getByRole("heading", { name: FULL })).toBeVisible();
  return invitationId;
}

/** Lys, mørk og 390 px. Siderne har samme indhold i dem alle. */
async function shoot(page: Page, testInfo: TestInfo, name: string) {
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  const isDark = await page.evaluate(() =>
    document.documentElement.classList.contains("dark"),
  );
  for (const theme of ["lys", "moerk"]) {
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      theme === "moerk",
    );
    for (const width of [size.width, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: testInfo.outputPath(`${name}-${theme}-${width}.png`),
        animations: "disabled",
      });
    }
  }
  await page.setViewportSize(size);
  await page.evaluate(
    (dark) => document.documentElement.classList.toggle("dark", dark),
    isDark,
  );
}

/** Tæl sidens kald, vent til den er faldet til ro, og gem et billede. */
function countCalls(page: Page) {
  const calls = { accept: 0, setActive: 0 };
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith("/organization/accept-invitation")) calls.accept++;
    if (pathname.endsWith("/organization/set-active")) calls.setActive++;
  });
  return calls;
}
async function settle(page: Page, testInfo: TestInfo, name: string) {
  // En løkke når mange kald på tre sekunder.
  await page.waitForTimeout(3000);
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

/** Linket fra bekræftelsesmailen. Testadresser får aldrig mail. */
async function verifyLink(email: string, callbackURL: string) {
  const token = await createEmailVerificationToken(SECRET ?? "", email);
  return `/api/auth/verify-email?${new URLSearchParams({ token, callbackURL })}`;
}

/** Login uden dashboardet, som testene her ikke handler om. */
async function signIn(page: Page, email: string) {
  // Forlad /register, som selv går videre, når den ser sessionen.
  await page.goto("about:blank");
  const res = await page.request.post("/api/auth/sign-in/email", {
    data: { email, password: TEST_PASSWORD },
    headers: { origin: BASE_URL },
  });
  expect(res.status()).toBe(200);
}

test("nyt medlem, derefter det samme link igen som medlem", async ({
  page,
}, testInfo) => {
  const email = generateUniqueEmail();
  await register(page, "Ny Kollega", email);
  await markEmailVerified(email);
  const invitationId = await invite(email);
  await signIn(page, email);

  const calls = countCalls(page);
  await page.goto(acceptPath(invitationId));
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  await settle(page, testInfo, "nyt-medlem");
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  expect(calls).toEqual({ accept: 1, setActive: 1 });

  await page.reload();
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  await settle(page, testInfo, "eksisterende-medlem");
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  expect(calls).toEqual({ accept: 2, setActive: 2 });
});

test("et ældre link, afløst af det brugte, viser medlemskabet", async ({
  page,
}, testInfo) => {
  const email = generateUniqueEmail();
  await register(page, "Ny Kollega", email);
  await markEmailVerified(email);
  const invitationId = await invite(email);
  const olderId = randomUUID();
  await db()`INSERT INTO invitations
    (id, organization_id, email, role, status, inviter_id, expires_at, created_at)
    SELECT ${olderId}, organization_id, email, role, 'canceled', inviter_id,
      expires_at, created_at - interval '1 hour'
    FROM invitations WHERE id = ${invitationId}`;
  await signIn(page, email);
  await page.goto(acceptPath(invitationId));
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  await settle(page, testInfo, "nyeste-link");

  const calls = countCalls(page);
  await page.goto(acceptPath(olderId));
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  await settle(page, testInfo, "aeldre-link");
  expect(calls).toEqual({ accept: 1, setActive: 1 });
});

test("et ugyldigt link giver én fejl", async ({ page }, testInfo) => {
  const email = generateUniqueEmail();
  await register(page, "Ny Kollega", email);
  await markEmailVerified(email);
  await signIn(page, email);

  const calls = countCalls(page);
  await page.goto(acceptPath(randomUUID()));
  await expect(
    page.getByRole("button", { name: "Log ud og skift konto" }),
  ).toBeVisible();
  await settle(page, testInfo, "ugyldigt-link");
  expect(calls).toEqual({ accept: 1, setActive: 0 });
});

test("et udløbet link giver én fejl og intet medlemskab", async ({
  page,
}, testInfo) => {
  const email = generateUniqueEmail();
  await register(page, "Ny Kollega", email);
  await markEmailVerified(email);
  const invitationId = await invite(email, { expired: true });
  await signIn(page, email);

  const calls = countCalls(page);
  await page.goto(acceptPath(invitationId));
  await expect(
    page.getByRole("button", { name: "Log ud og skift konto" }),
  ).toBeVisible();
  await settle(page, testInfo, "udloebet-link");
  expect(calls).toEqual({ accept: 1, setActive: 0 });
  const rows = await db()`SELECT m.id FROM members m
    JOIN "user" u ON u.id = m.user_id
    JOIN invitations i ON i.organization_id = m.organization_id
    WHERE u.email = ${email} AND i.id = ${invitationId}`;
  expect(rows).toHaveLength(0);
});

test("tilmelding fra linket, bekræftet i samme browser, uden ekstra trin", async ({
  page,
}, testInfo) => {
  test.skip(!SECRET, "kræver BETTER_AUTH_SECRET");
  const email = generateUniqueEmail();
  const invitationId = await invite(email);
  const calls = countCalls(page);
  await register(
    page,
    "Ny Kollega",
    email,
    TEST_PASSWORD,
    acceptPath(invitationId),
  );

  await page.goto(await verifyLink(email, acceptPath(invitationId)));
  await expect(page).toHaveURL(new RegExp(`token=${invitationId}`));
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  await settle(page, testInfo, "bekraeftet-i-samme-browser");
  expect(calls).toEqual({ accept: 1, setActive: 1 });

  // Koden fra tilmeldingen gælder stadig.
  await page.context().clearCookies();
  await signIn(page, email);
});

test("fuldt team: rolig forklaring, og medlem når der er en plads", async ({
  page,
}, testInfo) => {
  test.skip(!SECRET, "kræver BETTER_AUTH_SECRET");
  const email = generateUniqueEmail();
  const accepts: number[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/organization/accept-invitation")) {
      accepts.push(response.status());
    }
  });

  // Bekræftet, mens teamet er fuldt: invitationen står åben.
  const invitationId = await confirmOnFullTeam(page, email);
  await expect(page.getByText("Invitationen er stadig åben.")).toBeVisible();
  await expect(page.getByText(/udløbet|allerede brugt/)).toHaveCount(0);
  await shoot(page, testInfo, "invitation-fuldt-team");
  expect(accepts).toEqual([403]);

  // Appen: siden forklarer ventetiden og nævner teamet.
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: FULL })).toBeVisible();
  await expect(
    page.getByText(`Du er inviteret til ${ORG_NAME}.`),
  ).toBeVisible();
  await expect(page.getByText("Noget gik galt")).toHaveCount(0);
  await shoot(page, testInfo, "app-fuldt-team");
  await page.getByRole("button", { name: "Prøv igen" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Der er stadig ikke en ledig plads.",
  );
  const waiting = { orgs: [], invitation: "pending" };
  expect(await membership(email, invitationId)).toEqual(waiting);

  // En plads bliver ledig: det samme klik gør brugeren til medlem.
  await setSeats(invitationId, 2);
  await page.getByRole("button", { name: "Prøv igen" }).click();
  await expect(
    page.getByRole("navigation", { name: "Hovednavigation" }),
  ).toBeVisible();
  expect(accepts).toEqual([403, 403, 200]);
  expect(await membership(email, invitationId)).toEqual({
    orgs: [ORG_NAME],
    invitation: "accepted",
  });
});

test("fuldt team: næste login gør brugeren til medlem, når der er en plads", async ({
  page,
}) => {
  test.skip(!SECRET, "kræver BETTER_AUTH_SECRET");
  const email = generateUniqueEmail();
  const invitationId = await confirmOnFullTeam(page, email);
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Log ud" }).click();
  await expect(page).toHaveURL(/\/login/);

  await login(page, email);
  await expect(page.getByRole("heading", { name: FULL })).toBeVisible();
  await setSeats(invitationId, 2);
  await page.getByRole("button", { name: "Log ud" }).click();
  await expect(page).toHaveURL(/\/login/);
  await login(page, email);
  await expect(
    page.getByRole("navigation", { name: "Hovednavigation" }),
  ).toBeVisible();
  expect(await membership(email, invitationId)).toEqual({
    orgs: [ORG_NAME],
    invitation: "accepted",
  });
});

test("fuldt team: brugeren kan selv oprette et arbejdsområde og blive medlem senere", async ({
  page,
}, testInfo) => {
  test.skip(!SECRET, "kræver BETTER_AUTH_SECRET");
  const email = generateUniqueEmail();
  const invitationId = await confirmOnFullTeam(page, email);
  await page.goto("/dashboard");
  await page
    .getByRole("button", { name: "Opret dit eget arbejdsområde" })
    .click();
  await page.getByLabel("Navn på arbejdsområdet").fill("Eget Værksted");
  await shoot(page, testInfo, "app-eget-arbejdsomraade");
  await page.getByRole("button", { name: "Opret arbejdsområde" }).click();
  await expect(
    page.getByRole("navigation", { name: "Hovednavigation" }),
  ).toBeVisible();
  await waitForSubscription(email);
  expect(await membership(email, invitationId)).toEqual({
    orgs: ["Eget Værksted"],
    invitation: "pending",
  });

  await setSeats(invitationId, 2);
  await page.goto(acceptPath(invitationId));
  await expect(page.getByText(ORG_NAME)).toBeVisible();
  expect(await membership(email, invitationId)).toEqual({
    orgs: ["Eget Værksted", ORG_NAME],
    invitation: "accepted",
  });
});

test("en bruger uden organisation og uden invitation får ingen forklaring om en", async ({
  page,
}, testInfo) => {
  const email = generateUniqueEmail();
  await register(page, "Tidligere Kollega", email);
  await markEmailVerified(email);
  await db()`DELETE FROM organizations WHERE id IN (SELECT organization_id
    FROM members JOIN "user" u ON u.id = user_id WHERE u.email = ${email})`;
  await signIn(page, email);
  await page.goto("/dashboard");
  await expect(
    page.getByRole("heading", { name: "Du har ikke et arbejdsområde endnu" }),
  ).toBeVisible();
  await expect(page.getByText(/inviteret|ledig plads/)).toHaveCount(0);
  await shoot(page, testInfo, "app-uden-invitation");
});
