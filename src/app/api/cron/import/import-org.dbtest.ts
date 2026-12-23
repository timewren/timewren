/**
 * TimeOps-importen skriver i den organisation, den blev startet i, og en ny
 * kørsel af samme import giver ingen dubletter på den første dag.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { imports, members, timeEntries } from "@/lib/db/schema";
import { seedClient, seedProject } from "@/lib/trpc/routers/__tests__/db-seed";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: () => unknown) => handler,
}));
vi.mock("@/lib/email/import-notification", () => ({
  sendImportCompleteEmail: vi.fn(),
}));
vi.mock("@/lib/integrations/timeops", () => ({
  createTimeOpsClient: () => ({
    listRegistrations: async () => ({
      items: [
        {
          id: 1,
          projectId: 7,
          description: "Møde",
          startedAt: "2026-03-10T08:00:00.000Z",
          stoppedAt: "2026-03-10T10:00:00.000Z",
          billable: true,
          tags: [],
        },
      ],
    }),
  }),
}));

import { GET } from "./route";

describe.skipIf(!enabled)("TimeOps-import", () => {
  it("bruger importens organisation og springer allerede hentede poster over", async () => {
    const own = await seedAccount();
    const team = await seedAccount();
    await db.insert(members).values({
      id: crypto.randomUUID(),
      userId: own.userId,
      organizationId: team.orgId,
      role: "member",
    });
    const client = await seedClient(team);
    const project = await seedProject(team, client.id);
    for (let run = 0; run < 2; run++) {
      const [row] = await db
        .insert(imports)
        .values({
          userId: own.userId,
          organizationId: team.orgId,
          source: "timeops",
          status: "running",
          credentials: encrypt(JSON.stringify({ apiKey: "k" })),
          totalEntries: 1,
          previewData: {
            tags: [],
            clients: [],
            projects: [],
            dateRange: {
              from: "2026-03-10T08:00:00.000Z",
              to: "2026-03-10T10:00:00.000Z",
            },
          },
          idMapping: { clients: {}, projects: { "7": project.id }, tags: {} },
        } as never)
        .returning();
      await (GET as unknown as (r: Request) => Promise<unknown>)(
        new Request("https://example.test"),
      );
      const done = await db.query.imports.findFirst({
        where: eq(imports.id, row.id),
      });
      expect(done).toMatchObject({ status: "completed", errors: [] });
    }
    const rows = await db.query.timeEntries.findMany({
      where: eq(timeEntries.userId, own.userId),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].organizationId).toBe(team.orgId);
  });
});
