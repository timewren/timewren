/** Kollegers tidsposter: samme læseadgang i kopi, segmenter og holdtal som i time.getById. */
import { describe, expect, it } from "vitest";
import {
  deviceCaller,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedEntry, seedInvoice, seedProject } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";

describe.runIf(enabled)("kollegers tidsposter", () => {
  it("kan kun kopieres og åbnes med indsigt i holdets tid", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const admin = await seedMember(owner, { role: "admin" });
    const entry = await seedEntry(owner, { description: "Ejerens arbejde" });
    const own = await seedEntry(member);
    const { time } = webCaller(member);

    await expect(time.duplicate({ id: entry.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      time.listSegments({ timeEntryId: entry.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await time.duplicate({ id: own.id });
    await time.listSegments({ timeEntryId: own.id });
    await webCaller(admin).time.duplicate({ id: entry.id });
    await webCaller(admin).time.listSegments({ timeEntryId: entry.id });
  });

  it("tæller kun egne timer og fakturaer med uden den indsigt", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const client = await seedClient(owner);
    const today = new Date(new Date().toISOString().slice(0, 10));
    await seedEntry(owner, { date: today, hours: "5.00", clientId: client.id });
    await seedEntry(member, {
      date: today,
      hours: "2.00",
      clientId: client.id,
    });
    await seedInvoice(owner, client.id, { issueDate: today });

    const hours = async (account: typeof owner) =>
      Number(
        JSON.stringify(
          await webCaller(account).time.monthlyHours({ scope: "team" }),
        ).match(/[\d.]+/)?.[0],
      );
    expect(await hours(owner)).toBe(7);
    expect(await hours(member)).toBe(2);

    const invoiced = async (account: typeof owner) =>
      JSON.stringify(await webCaller(account).time.getProfitability({}));
    expect(await invoiced(owner)).toContain("1000");
    expect(await invoiced(member)).not.toContain("1000");
  });

  it("knytter kun en opgave til et projekt, medlemmet har adgang til", async () => {
    const owner = await seedAccount();
    const open = await seedClient(owner);
    const hidden = await seedClient(owner);
    const member = await seedMember(owner, { clientIds: [open.id] });
    const project = await seedProject(owner, hidden.id);
    await expect(
      deviceCaller("extension/2.9.1").extension.createTask({
        token: member.token,
        title: "Opgave",
        projectId: project.id,
      } as never),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
