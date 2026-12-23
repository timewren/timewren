/** Roller på fakturaeksport, statussync, webhooks og Alunta-tokenet. */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "0".repeat(64);
});

import { db } from "@/lib/db";
import { invoices, rolePermissions, users } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedInvoice } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;

const statusOf = async (id: string) =>
  (
    await db
      .select({ status: invoices.status })
      .from(invoices)
      .where(eq(invoices.id, id))
  )[0].status;

async function closeModule(owner: Account, moduleKey: string) {
  await db.insert(rolePermissions).values({
    organizationId: owner.orgId,
    roleName: "member",
    moduleKey,
    accessLevel: "none",
  } as never);
}

const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "OK",
    (e: { code?: string }) => e.code,
  );

describe.runIf(enabled)("roller på integrationer", () => {
  it("markerer kun forfaldne fakturaer og kræver skriveadgang", async () => {
    const owner = await seedAccount();
    const reader = await seedMember(owner, { readOnlyModules: ["invoices"] });
    const client = await seedClient(owner);
    const late = await seedInvoice(owner, client.id, {
      status: "sent",
      dueDate: new Date(Date.now() - 5 * DAY),
    });
    const future = await seedInvoice(owner, client.id, {
      status: "sent",
      dueDate: new Date(Date.now() + 30 * DAY),
    });

    expect(
      await codeOf(webCaller(reader).integrations.batchMarkOverdue()),
    ).toBe("FORBIDDEN");
    expect(await statusOf(late.id)).toBe("sent");

    const result = await webCaller(owner).integrations.batchMarkOverdue();
    expect(result).toEqual({ markedOverdue: 1 });
    expect(await statusOf(late.id)).toBe("overdue");
    expect(await statusOf(future.id)).toBe("sent");
  });

  it("markerer kun fakturaer for medlemmets kunder", async () => {
    const owner = await seedAccount();
    const [open, closed] = [await seedClient(owner), await seedClient(owner)];
    const member = await seedMember(owner, { clientIds: [open.id] });
    const late = { status: "sent", dueDate: new Date(Date.now() - 5 * DAY) };
    const visible = await seedInvoice(owner, open.id, late);
    const hidden = await seedInvoice(owner, closed.id, late);
    await webCaller(member).integrations.batchMarkOverdue();
    expect(await statusOf(visible.id)).toBe("overdue");
    expect(await statusOf(hidden.id)).toBe("sent");
  });

  it("følger rollens fakturaadgang i eksport og statussync", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner);
    const invoice = await seedInvoice(owner, client.id);
    const calls = (account: Account) => {
      const { integrations } = webCaller(account);
      const input = { invoiceId: invoice.id };
      return [
        integrations.exportInvoiceToBilly(input as never),
        integrations.exportInvoiceToDinero(input as never),
        integrations.exportInvoiceToEconomic(input as never),
        integrations.syncBillyInvoiceStatus(input as never),
        integrations.syncDineroInvoiceStatus(input as never),
        integrations.syncEconomicInvoiceStatus(input as never),
        integrations.batchSyncInvoiceStatus(),
      ].map(codeOf);
    };

    // Standardmedlemmet når forbi rollen (og stopper ved manglende opsætning).
    expect(await Promise.all(calls(member))).not.toContain("FORBIDDEN");

    await closeModule(owner, "invoices");
    expect(new Set(await Promise.all(calls(member)))).toEqual(
      new Set(["FORBIDDEN"]),
    );
  });

  it("følger medlemmets kundeadgang i eksport og statussync", async () => {
    const owner = await seedAccount();
    const own = await seedClient(owner);
    const other = await seedClient(owner);
    const member = await seedMember(owner, { clientIds: [own.id] });
    await db
      .update(users)
      .set({
        billyApiKey: "test",
        economicAppSecretToken: "test",
        economicAgreementGrantToken: "test",
        economicDefaultPaymentTermsNumber: 1,
        dineroApiKey: "test",
        dineroOrganizationId: "1",
      } as never)
      .where(eq(users.id, member.userId));
    const invoice = await seedInvoice(owner, other.id);
    const { integrations } = webCaller(member);
    const input = { invoiceId: invoice.id };

    expect(await codeOf(integrations.exportInvoiceToEconomic(input))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(integrations.syncEconomicInvoiceStatus(input))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(integrations.syncBillyInvoiceStatus(input))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(integrations.syncDineroInvoiceStatus(input))).toBe(
      "FORBIDDEN",
    );
  });

  it("viser kun webhooks og Alunta-tokenet for administratorer", async () => {
    const owner = await seedAccount();
    const admin = await seedMember(owner, { role: "admin" });
    const member = await seedMember(owner);
    const calls = (account: Account) => {
      const api = webCaller(account);
      return Promise.all(
        [
          api.webhooks.list(),
          api.webhooks.getStats(),
          api.aluntaKlippekort.getToken(),
          api.aluntaKlippekort.regenerateToken(),
        ].map(codeOf),
      );
    };

    expect(await calls(admin)).toEqual(["OK", "OK", "OK", "OK"]);
    expect(new Set(await calls(member))).toEqual(new Set(["FORBIDDEN"]));
    // Koblinger følger stadig klippekortmodulet.
    expect(
      await codeOf(webCaller(member).aluntaKlippekort.listMappings()),
    ).toBe("OK");
  });
});
