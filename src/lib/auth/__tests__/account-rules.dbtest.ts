/**
 * Regler i den rigtige auth-konfiguration: sessioner efter en nulstillet
 * adgangskode, linking af konti og udløbne invitationer ved tilmelding.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { invitations, members, sessions, subscriptions } from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const inOneHour = () => new Date(Date.now() + 3_600_000);

describe.skipIf(!enabled)("auth: konti, sessioner og invitationer", () => {
  it("nulstilling af adgangskoden logger alle sessioner ud", async () => {
    const { userId } = await seedAccount();
    const ctx = await auth.$context;
    await ctx.internalAdapter.createAccount({
      userId,
      providerId: "credential",
      accountId: userId,
      password: await ctx.password.hash("gammel-kode-123"),
    });
    await db.insert(sessions).values({
      id: randomUUID(),
      token: randomUUID(),
      userId,
      expiresAt: inOneHour(),
    } as never);
    const token = randomUUID().replaceAll("-", "");
    await ctx.internalAdapter.createVerificationValue({
      identifier: `reset-password:${token}`,
      value: userId,
      expiresAt: inOneHour(),
    });

    await auth.api.resetPassword({
      body: { newPassword: `test-${"x".repeat(12)}`, token },
    });

    expect(
      await db.query.sessions.findMany({ where: eq(sessions.userId, userId) }),
    ).toHaveLength(0);
  });

  it("ingen udbyder linkes på en mail, den ikke har verificeret", async () => {
    const ctx = await auth.$context;
    expect(ctx.trustedProviders).toEqual([]);
  });

  it.each([
    ["udløbet", -3_600_000, 0],
    ["gyldig", 3_600_000, 1],
  ])("%s invitation ved tilmelding", async (_name, offset, expected) => {
    const owner = await seedAccount();
    // Plads nok, så kun udløbet afgør det.
    await db
      .update(subscriptions)
      .set({ maxSeats: 5 })
      .where(eq(subscriptions.organizationId, owner.orgId));
    const email = `${randomUUID()}@example.test`;
    await db.insert(invitations).values({
      id: randomUUID(),
      organizationId: owner.orgId,
      email,
      role: "admin",
      status: "pending",
      expiresAt: new Date(Date.now() + offset),
      inviterId: owner.userId,
    } as never);

    const ctx = await auth.$context;
    const user = await ctx.internalAdapter.createUser(
      {
        email,
        name: "Ny Bruger",
        emailVerified: true,
      },
      { method: "email-password" },
    );

    const rows = await db.query.members.findMany({
      where: eq(members.userId, user.id),
    });
    expect(rows.filter((m) => m.organizationId === owner.orgId)).toHaveLength(
      expected,
    );
  });
});
