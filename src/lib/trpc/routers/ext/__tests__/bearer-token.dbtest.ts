/**
 * Tokenet i `Authorization: Bearer <token>` i stedet for i input, så det
 * ikke står i `?input=` på en GET (og i proxy-logs). Input-tokenet virker
 * stadig, så udvidelsen ikke går i stykker.
 */

import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as shapeRoute } from "@/app/api/shapes/ext/timer/route";
import { GET as trpcGet } from "@/app/api/trpc/[trpc]/route";
import { db } from "@/lib/db";
import { extensionTokens } from "@/lib/db/schema";
import { authenticateDeviceTokenById } from "../device-procedure";
import { deviceCaller, seedAccount, webCaller } from "./fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function errorOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err as { code?: string; message: string };
  }
  throw new Error("forventede en fejl");
}

/** Token-API'ets queries uden token i input (kun headeren). */
// biome-ignore lint/suspicious/noExplicitAny: input uden token er kontrakten her
type Loose = any;

describe.skipIf(!enabled)("token i Authorization-headeren", () => {
  it("ext-queries og de flade queries virker med headeren alene", async () => {
    const acc = await seedAccount();
    const api = deviceCaller("desktop/0.2.24", undefined, acc.token)
      .extension as Loose;
    await deviceCaller().extension.clients.create({
      token: acc.token,
      data: { name: "Headerkunde" },
    });

    const ent = await api.entitlements.get({});
    expect(ent).toBeTruthy();
    const list = await api.clients.list({});
    expect(list.map((c: { name: string }) => c.name)).toContain("Headerkunde");
    // Uden input overhovedet (GET uden ?input=).
    await expect(api.invoices.uninvoicedSummary()).resolves.toBeDefined();

    const valid = await api.validateToken({});
    expect(valid.valid).toBe(true);
    const orgs = await api.listOrganizations({});
    expect(orgs.some((o: { id: string }) => o.id === acc.orgId)).toBe(true);
    await expect(api.getTimerStateWithVersion({})).resolves.toBeDefined();
    await expect(api.getPrepaidPackages({})).resolves.toBeDefined();
  });

  it("input-tokenet virker stadig, og et forkert header-token afvises", async () => {
    const acc = await seedAccount();
    const plain = deviceCaller().extension;
    expect(await plain.entitlements.get({ token: acc.token })).toBeTruthy();
    expect(await plain.clients.list({ token: acc.token })).toEqual([]);

    const wrong = deviceCaller("desktop/0.2.24", "10.9.0.1", "forkert-token")
      .extension as Loose;
    const err = await errorOf(wrong.clients.list({}));
    expect(err.code).toBe("UNAUTHORIZED");

    // Hverken input eller header: afvist.
    const none = deviceCaller().extension as Loose;
    const err2 = await errorOf(none.clients.list({}));
    expect(err2.code).toMatch(/UNAUTHORIZED|BAD_REQUEST/);
  });

  it("over HTTP: GET uden token i URL'en", async () => {
    const acc = await seedAccount();
    const url = "http://localhost/api/trpc/extension.clients.list";
    const res = await trpcGet(
      new Request(url, {
        headers: {
          authorization: `Bearer ${acc.token}`,
          "x-timetrack-client": "desktop/0.2.24",
        },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.data.json).toEqual([]);
    expect(url).not.toContain(acc.token);
  });
});

/**
 * Bevidst uafhængig af EXTENSION_TOKEN_IDLE_MS: grænsen er 90 dage, så
 * 89 dage skal virke og 91 dage skal afvises, uanset hvordan konstanten
 * er regnet ud.
 */
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

async function setUsage(
  tokenId: string,
  values: { lastUsedAt: Date | null; createdAt?: Date },
) {
  await db
    .update(extensionTokens)
    .set(values)
    .where(eq(extensionTokens.id, tokenId));
}

async function usage(tokenId: string) {
  const row = await db.query.extensionTokens.findFirst({
    where: eq(extensionTokens.id, tokenId),
    columns: { lastUsedAt: true, usageCount: true },
  });
  return { lastUsedAt: row?.lastUsedAt ?? null, count: row?.usageCount ?? 0 };
}

/** Brug registreres i baggrunden; vent til tælleren når `count`. */
async function waitForCount(tokenId: string, count: number) {
  for (let i = 0; i < 100; i++) {
    const u = await usage(tokenId);
    if (u.count >= count) return u;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`usageCount nåede ikke ${count}`);
}

/** Vent til lastUsedAt er nyere end `after`. */
async function waitForTouch(tokenId: string, after: Date) {
  for (let i = 0; i < 100; i++) {
    const u = await usage(tokenId);
    if (u.lastUsedAt && u.lastUsedAt > after) return u.lastUsedAt;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("lastUsedAt blev ikke opdateret");
}

describe.skipIf(!enabled)("glidende udløb (#1303)", () => {
  it("mutationer virker med headeren alene", async () => {
    const acc = await seedAccount();
    const api = deviceCaller("extension/2.9.1", "10.13.3.1", acc.token)
      .extension as Loose;
    await expect(
      api.updateIdleThreshold({ thresholdMinutes: 10 }),
    ).resolves.toBeDefined();
  });

  it("89 dage uden brug virker, 91 dage afvises, også fra før reglen", async () => {
    const acc = await seedAccount();
    const api = deviceCaller("extension/2.9.1", "10.13.3.2", acc.token)
      .extension as Loose;

    await setUsage(acc.tokenId, { lastUsedAt: daysAgo(89) });
    expect((await api.validateToken({})).valid).toBe(true);
    await expect(api.clients.list({})).resolves.toBeDefined();

    // Sidst brugt for 91 dage siden.
    await setUsage(acc.tokenId, { lastUsedAt: daysAgo(91) });
    expect(await api.validateToken({})).toEqual({ valid: false, user: null });
    expect((await errorOf(api.clients.list({}))).code).toBe("UNAUTHORIZED");
    expect((await errorOf(api.getTimerState({}))).code).toBe("UNAUTHORIZED");

    // Aldrig brugt: regnes fra createdAt (ældre tokens uden udløb).
    await setUsage(acc.tokenId, { lastUsedAt: null, createdAt: daysAgo(89) });
    expect((await api.validateToken({})).valid).toBe(true);
    await setUsage(acc.tokenId, { lastUsedAt: null, createdAt: daysAgo(91) });
    expect(await api.validateToken({})).toEqual({ valid: false, user: null });

    // Et afvist kald forlænger ikke tokenet.
    await new Promise((r) => setTimeout(r, 200));
    expect((await usage(acc.tokenId)).lastUsedAt).toBeNull();
  });

  it("hvert vellykket kald skriver brug præcis én gang og forlænger fristen", async () => {
    const acc = await seedAccount();
    const api = deviceCaller("extension/2.9.1", "10.13.3.3", acc.token)
      .extension as Loose;
    const nearlyIdle = daysAgo(89);
    await setUsage(acc.tokenId, { lastUsedAt: nearlyIdle });
    const start = (await usage(acc.tokenId)).count;

    // To getTimerState med sekunders mellemrum: to kald, to tællinger
    // (før skrev både proceduren og middlewaren).
    await api.getTimerState({});
    const touched = await waitForTouch(acc.tokenId, nearlyIdle);
    expect(Date.now() - touched.getTime()).toBeLessThan(60_000);
    await api.getTimerState({});
    // En device-procedure (clients.list) og en flad uden egen skrivning.
    await api.clients.list({});
    await api.listOrganizations({});
    await waitForCount(acc.tokenId, start + 4);
    await new Promise((r) => setTimeout(r, 200));
    expect((await usage(acc.tokenId)).count).toBe(start + 4);
  });

  it("SSE-strømmens tjek efter id lukker ved inaktivitet, ikke ved rotation", async () => {
    const acc = await seedAccount();
    const used = daysAgo(89);
    await setUsage(acc.tokenId, { lastUsedAt: used });
    const auth = await authenticateDeviceTokenById(db, acc.tokenId, null, {
      recordUse: false,
    });
    expect(auth.tokenId).toBe(acc.tokenId);
    // Tjekket registrerer ikke brug: en åben strøm forlænger ikke tokenet.
    await new Promise((r) => setTimeout(r, 200));
    expect((await usage(acc.tokenId)).lastUsedAt?.getTime()).toBe(
      used.getTime(),
    );

    // Tokenstrengen roteres (som ved fornyelse): id-tjekket holder stadig.
    await db
      .update(extensionTokens)
      .set({ tokenHash: "roteret-hash" })
      .where(eq(extensionTokens.id, acc.tokenId));
    await expect(
      authenticateDeviceTokenById(db, acc.tokenId, null, { recordUse: false }),
    ).resolves.toBeTruthy();

    await setUsage(acc.tokenId, { lastUsedAt: daysAgo(91) });
    const err = await errorOf(
      authenticateDeviceTokenById(db, acc.tokenId, null, { recordUse: false }),
    );
    expect(err.code).toBe("UNAUTHORIZED");
  });

  it("web viser udløb 90 dage efter sidste brug", async () => {
    const acc = await seedAccount();
    const used = daysAgo(10);
    await setUsage(acc.tokenId, { lastUsedAt: used });
    const listed = await webCaller(acc).extension.listTokens();
    const row = listed.find((t) => t.id === acc.tokenId);
    expect(row?.idleExpiresAt?.getTime()).toBe(used.getTime() + 90 * DAY);
    expect(row).not.toHaveProperty("refreshTokenHash");
  });
});

describe.skipIf(!enabled)("shape-proxyen registrerer brug (#1303)", () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ELECTRIC_URL = "http://electric.test";
    process.env.ELECTRIC_SECRET = "s";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[]", { status: 200 })),
    );
  });
  afterEach(() => {
    process.env.ELECTRIC_URL = env.ELECTRIC_URL;
    process.env.ELECTRIC_SECRET = env.ELECTRIC_SECRET;
    vi.unstubAllGlobals();
  });

  const shapeGet = (token: string) =>
    shapeRoute(
      new NextRequest("http://localhost/api/shapes/ext/timer?offset=-1", {
        headers: { "x-extension-token": token },
      }),
    );

  it("forlænger et token tæt på udløb, højst én gang i timen", async () => {
    const acc = await seedAccount();
    const nearlyIdle = daysAgo(89);
    await setUsage(acc.tokenId, { lastUsedAt: nearlyIdle });

    expect((await shapeGet(acc.token)).status).toBe(200);
    const touched = await waitForTouch(acc.tokenId, nearlyIdle);
    expect(Date.now() - touched.getTime()).toBeLessThan(60_000);

    // Inden for en time skrives der ikke igen.
    expect((await shapeGet(acc.token)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect((await usage(acc.tokenId)).lastUsedAt?.getTime()).toBe(
      touched.getTime(),
    );

    // Et udløbet token afvises og forlænges ikke.
    await setUsage(acc.tokenId, { lastUsedAt: daysAgo(91) });
    expect((await shapeGet(acc.token)).status).toBe(401);
  });
});
