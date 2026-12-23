import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Fixture } from "@/lib/timer/__model__/world";

// Every committed change reaches the device: a row written while a pull is
// reading carries an older `updatedAt` than the moment the pull finished.
const device = vi.hoisted(() => ({ userId: "" }));
const reads = vi.hoisted(() => ({
  afterRead: null as null | (() => Promise<void>),
}));

vi.mock("@/lib/desktop-auth", () => ({
  authenticateDevice: async () => ({
    userId: device.userId,
    deviceId: "00000000-0000-4000-8000-000000000000",
  }),
  deviceAuthErrorResponse: () => null,
}));
vi.mock("@/lib/desktop-sync-read", async (original) => {
  const actual = await original<typeof import("@/lib/desktop-sync-read")>();
  return {
    readDesktopEntities: async (
      ...args: Parameters<typeof actual.readDesktopEntities>
    ) => {
      const entities = await actual.readDesktopEntities(...args);
      await reads.afterRead?.();
      return entities;
    },
  };
});

interface Body {
  serverTime: string;
  entities: { type: string; data: { id: string } }[];
}

describe.skipIf(process.env.TT_DB_TESTS !== "1")("desktop sync cursor", () => {
  let fx: Fixture;

  beforeAll(async () => {
    const { seedFixture } = await import("@/lib/timer/__model__/world");
    fx = await seedFixture();
    device.userId = fx.userId;
  });

  async function call(route: "pull" | "full", since?: string): Promise<Body> {
    const { GET } =
      route === "pull"
        ? await import("./route")
        : await import("../full/route");
    const url = new URL(`https://app.test/api/desktop/sync/${route}`);
    if (since) url.searchParams.set("since", since);
    const res = await GET(new NextRequest(url));
    expect(res.status).toBe(200);
    return res.json();
  }
  const clientIds = (body: Body) =>
    body.entities.filter((e) => e.type === "client").map((e) => e.data.id);

  it.each(["pull", "full"] as const)(
    "sends a client whose transaction was open during a %s",
    async (route) => {
      const { db } = await import("@/lib/db");
      const { clients } = await import("@/lib/db/schema");
      let commit!: () => void;
      const hold = new Promise<void>((resolve) => {
        commit = resolve;
      });
      let written!: (id: string) => void;
      const inserted = new Promise<string>((resolve) => {
        written = resolve;
      });
      const tx = db.transaction(async (t) => {
        const [row] = await t
          .insert(clients)
          .values({
            name: "Open transaction",
            userId: fx.userId,
            organizationId: fx.orgId,
            updatedAt: new Date(),
          } as never)
          .returning({ id: clients.id });
        written(row.id);
        await hold;
      });
      const id = await inserted;

      const first = await call(
        route,
        new Date(Date.now() - 1000).toISOString(),
      );
      expect(clientIds(first)).not.toContain(id);
      commit();
      await tx;

      const second = await call("pull", first.serverTime);
      expect(clientIds(second)).toContain(id);
    },
  );

  it("sends a client saved after its table was read", async () => {
    const { db } = await import("@/lib/db");
    const { clients } = await import("@/lib/db/schema");
    let id = "";
    reads.afterRead = async () => {
      reads.afterRead = null;
      const [row] = await db
        .insert(clients)
        .values({
          name: "Between reads",
          userId: fx.userId,
          organizationId: fx.orgId,
          updatedAt: new Date(),
        } as never)
        .returning({ id: clients.id });
      id = row.id;
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const first = await call("pull", new Date(Date.now() - 1000).toISOString());
    expect(clientIds(first)).not.toContain(id);
    const second = await call("pull", first.serverTime);
    expect(clientIds(second)).toContain(id);
  });
});
