/**
 * Udvælgelsen i drip-cronjobbet mod en rigtig database: hvem får dag 2-mailen
 * og bekræftelsespåmindelsen på en timevis kørsel. Selve mailene er stubbet.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  emailDeliveryLogs,
  emailPreferences,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { seedDemoData } from "@/lib/demo/seed-demo-data";

const sent = vi.hoisted(() => {
  // Build-brandet læses ved import; TimeTrack som i prod.
  process.env.NEXT_PUBLIC_BRAND = "timetrack";
  return {
    dayTwo: [] as string[],
    remind: [] as string[],
    extension: [] as string[],
    needHelp: [] as string[],
  };
});

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: () => {} }));
vi.mock("@/lib/email/drip", async (orig) => {
  const real = await orig<typeof import("@/lib/email/drip")>();
  const stubbed: Record<string, unknown> = {};
  for (const name of Object.keys(real)) {
    stubbed[name] = async () => {};
  }
  stubbed.sendDripDayTwoEmail = async ({ userId }: { userId: string }) => {
    sent.dayTwo.push(userId);
  };
  stubbed.sendDripExtensionTipsEmail = async (p: { userId: string }) => {
    sent.extension.push(p.userId);
  };
  stubbed.sendDripNeedHelpEmail = async (p: { userId: string }) => {
    sent.needHelp.push(p.userId);
  };
  return stubbed;
});
vi.mock("@/lib/email/signup-welcome", () => ({
  sendPendingWelcome: async () => false,
}));
vi.mock("@/lib/email/verification-reminder", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/verification-reminder")>()),
  remindUnverified: async (user: { id: string }) => {
    sent.remind.push(user.id);
    return true;
  },
}));

const { GET } = await import("./route");
const run = () =>
  (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request("http://localhost/api/cron/drip-emails"),
  );

const enabled = process.env.TT_DB_TESTS === "1";
// 11:00 i København: en timevis kørsel (ikke den daglige kl. 9)
const NOW = new Date("2026-12-18T10:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

async function addUser(opts: { verified: boolean; createdHoursAgo: number }) {
  const id = `drip-${randomUUID()}`;
  await db.insert(users).values({
    id,
    email: `${id}@kunde-post.dk`,
    name: "Drip",
    emailVerified: opts.verified,
    signupReminders: opts.verified ? null : 0,
    createdAt: hoursAgo(opts.createdHoursAgo),
  } as never);
  return id;
}

async function addEntry(userId: string, createdHoursAgo: number) {
  await db.insert(timeEntries).values({
    userId,
    description: "Arbejde",
    hours: "1",
    date: hoursAgo(createdHoursAgo),
    createdAt: hoursAgo(createdHoursAgo),
  } as never);
}

describe.skipIf(!enabled)(
  "drip-emails: udvælgelse på en timevis kørsel",
  () => {
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      // Én rigtig post i første omgang (13:00 i går): dag 2-mailen
      ids.one = await addUser({ verified: true, createdHoursAgo: 30 });
      await addEntry(ids.one, 21);
      // 13:00 og 19:00 samme dag: stadig første dag
      ids.sameDay = await addUser({ verified: true, createdHoursAgo: 30 });
      await addEntry(ids.sameDay, 21);
      await addEntry(ids.sameDay, 15);
      // Kom tilbage i dag kl. 9: ingen mail
      ids.back = await addUser({ verified: true, createdHoursAgo: 30 });
      await addEntry(ids.back, 21);
      await addEntry(ids.back, 2);
      // Kun eksempeldata (oprettet i vinduet): ingen mail
      ids.demoOnly = await addUser({ verified: true, createdHoursAgo: 30 });
      await seedDemoData(db, { userId: ids.demoOnly });
      await db
        .update(timeEntries)
        .set({ createdAt: hoursAgo(21) })
        .where(eq(timeEntries.userId, ids.demoOnly));
      // Eksempeldata og én rigtig post: dag 2-mailen
      ids.demoAndReal = await addUser({ verified: true, createdHoursAgo: 30 });
      await seedDemoData(db, { userId: ids.demoAndReal });
      await addEntry(ids.demoAndReal, 21);
      // Ubekræftet uden tid, tilmeldt for 2 timer siden: påmindelse
      ids.unverified = await addUser({ verified: false, createdHoursAgo: 2 });
      // Ubekræftet for længe siden: hverken påmindelse eller dag 2
      ids.oldUnverified = await addUser({
        verified: false,
        createdHoursAgo: 72,
      });
      // Bekræftet uden tid: ingenting på en timevis kørsel
      ids.noTime = await addUser({ verified: true, createdHoursAgo: 30 });

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      await run();
    });

    afterAll(() => {
      vi.useRealTimers();
    });

    it("sender dag 2-mailen ud fra første rigtige post", () => {
      const mine = new Set(Object.values(ids));
      expect(sent.dayTwo.filter((id) => mine.has(id)).sort()).toEqual(
        [ids.one, ids.sameDay, ids.demoAndReal].sort(),
      );
    });

    it("minder kun nyligt tilmeldte, ubekræftede brugere uden tid", () => {
      const mine = new Set(Object.values(ids));
      expect(sent.remind.filter((id) => mine.has(id))).toEqual([
        ids.unverified,
      ]);
    });
  },
);

describe.skipIf(!enabled)("drip-emails: mailen om udvidelsen (#1302)", () => {
  // 09:00 i København: den daglige kørsel
  const DAILY = new Date("2026-12-18T08:00:00Z");
  const before = (h: number) => new Date(DAILY.getTime() - h * 3_600_000);

  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("sendes til TimeTrack-konti, ikke til TimeWren-konti", async () => {
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    const add = async (brand: "timetrack" | "timewren") => {
      const id = `drip-ext-${randomUUID()}`;
      await db.insert(users).values({
        id,
        email: `${id}@kunde-post.dk`,
        name: "Drip",
        brand,
        emailVerified: true,
        signupReminders: null,
        createdAt: before(12 * 24),
      } as never);
      // Tips er slået fra som standard.
      await db
        .insert(emailPreferences)
        .values({ userId: id, tipsAndTricks: true });
      await db.insert(timeEntries).values({
        userId: id,
        description: "Arbejde",
        hours: "1",
        date: before(48),
        createdAt: before(48),
      } as never);
      return id;
    };
    const timetrack = await add("timetrack");
    const timewren = await add("timewren");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(DAILY);
    await run();

    expect(sent.extension).toContain(timetrack);
    expect(sent.extension).not.toContain(timewren);
    // Kontoen springer videre til næste mail i rækken.
    expect(sent.needHelp).toContain(timewren);
  });

  it("uden tips venter rækken 48 timer og fortsætter så", async () => {
    const id = `drip-held-${randomUUID()}`;
    await db.insert(users).values({
      id,
      email: `${id}@kunde-post.dk`,
      name: "Drip",
      brand: "timetrack",
      emailVerified: true,
      signupReminders: null,
      // Under 14 dage på dag 2, så AI-tippet ikke også står for tur.
      createdAt: before(10 * 24),
    } as never);
    await db.insert(timeEntries).values({
      userId: id,
      description: "Arbejde",
      hours: "1",
      date: before(48),
      createdAt: before(48),
    } as never);

    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [day, helped] of [
      [0, false],
      [1, false],
      [2, true],
    ] as const) {
      vi.setSystemTime(before(-24 * day));
      await run();
      expect(sent.needHelp.includes(id), `dag ${day}`).toBe(helped);
    }
    expect(sent.extension).not.toContain(id);
    expect(
      await db
        .select({
          type: emailDeliveryLogs.templateType,
          status: emailDeliveryLogs.status,
        })
        .from(emailDeliveryLogs)
        .where(eq(emailDeliveryLogs.userId, id)),
    ).toEqual([{ type: "drip_extension_tips", status: "skipped" }]);
  });
});
