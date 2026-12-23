/** Et formularkald fra et andet underdomæne kører ingen mutation. */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

const secret = vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
  process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost:3000";
  return process.env.BETTER_AUTH_SECRET;
});

import { makeSignature } from "better-auth/crypto";
import { db } from "@/lib/db";
import { sessions, users } from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { POST } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";

describe.runIf(enabled)("tRPC og Origin", () => {
  it("afviser et fremmed underdomæne og tillader appens egen side", async () => {
    const acc = await seedAccount();
    const onboarded = async () =>
      (
        await db
          .select({ done: users.onboardingCompleted })
          .from(users)
          .where(eq(users.id, acc.userId))
      )[0].done;
    await db
      .update(users)
      .set({ onboardingCompleted: true })
      .where(eq(users.id, acc.userId));
    const token = randomUUID();
    await db.insert(sessions).values({
      id: randomUUID(),
      userId: acc.userId,
      token,
      expiresAt: new Date(Date.now() + 3_600_000),
      activeOrganizationId: acc.orgId,
    } as never);
    const signed = `${token}.${await makeSignature(token, secret)}`;
    const post = (origin: string) => {
      const body = new FormData();
      body.set("x", "1");
      return POST(
        new Request("http://localhost:3000/api/trpc/onboarding.restart", {
          method: "POST",
          body,
          headers: {
            cookie: `better-auth.session_token=${encodeURIComponent(signed)}`,
            origin,
          },
        }),
      );
    };

    expect((await post("http://andet.localhost:3000")).status).toBe(403);
    expect(await onboarded()).toBe(true);

    expect((await post("http://localhost:3000")).status).toBe(200);
    expect(await onboarded()).toBe(false);
  });
});
