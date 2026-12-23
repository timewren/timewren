/** Desktop-push følger rollens moduler og medlemmets kundeadgang pr. post. */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  desktopDevices,
  invoiceLines,
  prepaidPackages,
  rolePermissions,
} from "@/lib/db/schema";
import {
  seedClient,
  seedInvoice,
  seedPackage,
} from "@/lib/trpc/routers/__tests__/db-seed";
import {
  type Account,
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET ??= "dbtest-secret-dbtest-secret-dbtest";
});

const enabled = process.env.TT_DB_TESTS === "1";

let caller = 0;
async function push(account: Account, entities: object[]) {
  const { generateDeviceToken } = await import("@/lib/desktop-auth");
  const { POST } = await import("./route");
  const deviceId = randomUUID();
  await db.insert(desktopDevices).values({
    id: deviceId,
    userId: account.userId,
    machineId: `machine-${deviceId}`,
  } as never);
  const token = await generateDeviceToken(account.userId, deviceId, "solo");
  caller += 1;
  const response = await POST(
    new Request("http://localhost/api/desktop/sync/push", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-forwarded-for": `203.0.113.${caller}`,
      },
      body: JSON.stringify({ entities }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    accepted: { localId: string }[];
    errors: { localId?: string; error: string }[];
  };
}

async function setLevel(owner: Account, moduleKey: string, level: string) {
  await db.insert(rolePermissions).values({
    organizationId: owner.orgId,
    roleName: "member",
    moduleKey,
    accessLevel: level,
  } as never);
}

async function seedLine(invoiceId: string) {
  const [line] = await db
    .insert(invoiceLines)
    .values({
      invoiceId,
      description: "Arbejde",
      quantity: "1.00",
      unitPrice: "100.00",
      amount: "100.00",
    } as never)
    .returning();
  return line;
}

const lineChanges = (invoiceId: string, updateId: string, deleteId: string) => [
  {
    type: "invoice_line",
    action: "create",
    localId: "create",
    data: {
      invoiceId,
      description: "Ny",
      quantity: 1,
      unitPrice: 50,
      amount: 50,
    },
  },
  {
    type: "invoice_line",
    action: "update",
    localId: "update",
    data: { id: updateId, description: "Rettet" },
  },
  {
    type: "invoice_line",
    action: "delete",
    localId: "delete",
    data: { id: deleteId },
  },
];

const ids = (rows: { localId?: string }[]) => rows.map((r) => r.localId).sort();

describe.runIf(enabled)("desktop push og adgang", () => {
  it("afviser fakturalinjer uden skriveadgang, men tager resten af batchen", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner);
    const invoice = await seedInvoice(owner, client.id, { status: "draft" });
    const [a, b] = [await seedLine(invoice.id), await seedLine(invoice.id)];
    const changes = lineChanges(invoice.id, a.id, b.id);
    await setLevel(owner, "invoices", "read");

    const result = await push(member, [
      ...changes,
      {
        type: "client",
        action: "create",
        localId: "kunde",
        data: { name: "Ny kunde" },
      },
    ]);

    expect(ids(result.errors)).toEqual(["create", "delete", "update"]);
    expect(ids(result.accepted)).toEqual(["kunde"]);
    const lines = await db
      .select({ description: invoiceLines.description })
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoice.id));
    expect(lines).toEqual([
      { description: "Arbejde" },
      { description: "Arbejde" },
    ]);

    // Ejeren må det samme som før.
    const byOwner = await push(owner, changes);
    expect(byOwner.errors.map((e) => e.error)).toEqual([]);
  });

  it("afviser fakturalinjer for en kunde uden for medlemmets adgang", async () => {
    const owner = await seedAccount();
    const open = await seedClient(owner);
    const hidden = await seedClient(owner);
    const member = await seedMember(owner, { clientIds: [open.id] });
    for (const [client, refused] of [
      [hidden, ["create", "delete", "update"]],
      [open, []],
    ] as const) {
      const invoice = await seedInvoice(owner, client.id, { status: "draft" });
      const [a, b] = [await seedLine(invoice.id), await seedLine(invoice.id)];
      const result = await push(member, lineChanges(invoice.id, a.id, b.id));
      expect(ids(result.errors)).toEqual([...refused]);
    }
  });

  it("retter og arkiverer kun kunder og klippekort med skriveadgang", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(member);
    const pkg = await seedPackage(member, client.id);
    const changes = [
      {
        type: "client",
        action: "update",
        localId: "ret-kunde",
        data: { id: client.id, name: "Omdøbt" },
      },
      {
        type: "klippekort",
        action: "delete",
        localId: "arkiver-kort",
        data: { id: pkg.id },
      },
      {
        type: "client",
        action: "delete",
        localId: "arkiver-kunde",
        data: { id: client.id },
      },
    ];
    await setLevel(owner, "clients", "read");
    await setLevel(owner, "klippekort", "read");

    expect(ids((await push(member, changes)).errors)).toEqual([
      "arkiver-kort",
      "arkiver-kunde",
      "ret-kunde",
    ]);
    const [row] = await db
      .select()
      .from(clients)
      .where(eq(clients.id, client.id));
    expect(row).toMatchObject({ name: "Kunde", isArchived: false });
    const [card] = await db
      .select()
      .from(prepaidPackages)
      .where(eq(prepaidPackages.id, pkg.id));
    expect(card.isArchived).toBe(false);
  });

  it("arkiverer ikke en kunde, medlemmet har mistet adgangen til", async () => {
    const owner = await seedAccount();
    const open = await seedClient(owner);
    const member = await seedMember(owner, { clientIds: [open.id] });
    const lost = await seedClient(member);
    const pkg = await seedPackage(member, lost.id);
    const result = await push(member, [
      {
        type: "client",
        action: "update",
        localId: "ret",
        data: { id: lost.id, name: "Omdøbt" },
      },
      {
        type: "client",
        action: "delete",
        localId: "arkiver",
        data: { id: lost.id },
      },
      {
        type: "klippekort",
        action: "delete",
        localId: "kort",
        data: { id: pkg.id },
      },
    ]);
    expect(ids(result.errors)).toEqual(["arkiver", "kort", "ret"]);
  });
});
