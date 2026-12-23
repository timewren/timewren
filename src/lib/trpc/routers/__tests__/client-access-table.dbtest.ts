/**
 * Begrænset kundeadgang i tabelform: hver procedure, der tager eller returnerer
 * en kunde, kaldes af et medlem uden adgang til kunden. Nye procedurer med
 * kundedata føjes til listen her.
 */
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { timerTemplates } from "@/lib/db/schema";
import {
  deviceCaller,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import {
  seedClient,
  seedEntry,
  seedInvoice,
  seedPackage,
  seedProject,
} from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const HIDDEN = "Skjultkunde";
const DAY = 86_400_000;

async function setup() {
  const owner = await seedAccount();
  const open = await seedClient(owner, { name: "Aabenkunde" });
  const hidden = await seedClient(owner, { name: HIDDEN });
  const member = await seedMember(owner, { clientIds: [open.id] });
  const url = "https://eksempel.test/sag";
  const pattern = "*eksempel.test*";
  const openProject = await seedProject(owner, open.id, {
    name: "Aabenkunde projekt",
    status: "active",
  });
  const project = await seedProject(owner, hidden.id, {
    name: `${HIDDEN} projekt`,
    status: "active",
    urlPatterns: [pattern],
  });
  const soon = new Date(Date.now() + 5 * DAY);
  const openPkg = await seedPackage(owner, open.id, {
    name: "Aabenkunde kort",
    expiryDate: soon,
    remainingHours: "0.50",
  });
  const pkg = await seedPackage(owner, hidden.id, {
    name: `${HIDDEN} kort`,
    expiryDate: soon,
    remainingHours: "0.50",
  });
  await seedInvoice(owner, hidden.id, { invoiceNumber: `${HIDDEN}-1` });
  for (const clientId of [open.id, hidden.id]) {
    await seedEntry(owner, {
      clientId,
      projectId: clientId === open.id ? openProject.id : project.id,
      date: new Date(Date.now() - 100 * DAY),
    });
  }
  const template = (clientId: string | null, projectId: string | null) => ({
    userId: member.userId,
    organizationId: owner.orgId,
    name: "Skabelon",
    clientId,
    projectId,
  });
  const [, hiddenTemplate] = await db
    .insert(timerTemplates)
    .values([
      template(open.id, null),
      template(hidden.id, null),
      template(null, project.id),
    ])
    .returning();
  return {
    owner,
    member,
    open,
    hidden,
    project,
    pkg,
    openPkg,
    url,
    hiddenTemplate,
  };
}

const settle = (call: Promise<unknown>) =>
  call.then(
    (value) => ({ value: JSON.stringify(value) ?? "" }),
    (error: { code?: string; message: string }) => ({
      refused: error.code ?? error.message,
    }),
  );

describe.runIf(enabled)("begrænset kundeadgang på alle læsninger", () => {
  it("viser aldrig en kunde, medlemmet ikke har adgang til", async () => {
    const s = await setup();
    const reads = (web: ReturnType<typeof webCaller>, token: string) => {
      const ext = deviceCaller("extension/2.9.1", undefined).extension;
      return {
        atRisk: web.clients.getAtRiskClients({ daysSilent: 30 }),
        topClients: web.clients.getTopClients({}),
        projects: web.projects.list(),
        packages: web.prepaid.list(),
        activeForClient: web.prepaid.getActiveForClient({
          clientId: s.hidden.id,
        }),
        packageById: web.prepaid.getById({ id: s.pkg.id }),
        lowBalance: web.prepaid.getLowBalance({}),
        expiring: web.prepaid.getExpiring(),
        report: web.prepaid.getReport(),
        search: web.search.global({ query: HIDDEN.toLowerCase() }),
        extProjects: ext.getProjectsAndClients({ token }),
        extPatterns: ext.getUrlPatterns({ token }),
        extMatch: ext.matchUrlToProject({ token, url: s.url }),
        extPackages: ext.getPrepaidPackages({ token }),
      };
    };
    const run = async (calls: Record<string, Promise<unknown>>) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(calls).map(async ([name, call]) => [
            name,
            await settle(call),
          ]),
        ),
      ) as Record<string, { value?: string; refused?: string }>;

    // Ejeren ser kunden overalt, ellers beviser listen intet.
    const all = await run(reads(webCaller(s.owner), s.owner.token));
    const blind = Object.entries(all)
      .filter(
        ([, r]) => !r.value?.includes(HIDDEN) && !r.value?.includes(s.pkg.id),
      )
      .map(([name, r]) => [name, r.refused ?? "uden kunden"]);
    expect(blind).toEqual([]);

    const own = await run(reads(webCaller(s.member), s.member.token));
    const visible = Object.entries(own)
      .filter(
        ([, r]) => r.value?.includes(HIDDEN) || r.value?.includes(s.pkg.id),
      )
      .map(([name]) => name);
    expect(visible).toEqual([]);
    // Medlemmets egen kunde er der stadig.
    expect(own.packages.value).toContain("Aabenkunde");
    expect(own.extProjects.value).toContain("Aabenkunde");
    expect(own.lowBalance.value).toContain("Aabenkunde");
  });

  it("tæller kun de kunder, medlemmet har adgang til", async () => {
    const s = await setup();
    expect(await webCaller(s.owner).clients.count()).toBe(2);
    expect(await webCaller(s.member).clients.count()).toBe(1);
  });

  it("viser kun timerskabeloner for tilgængelige kunder", async () => {
    const s = await setup();
    const { timerTemplates: api } = webCaller(s.member);

    const list = await api.list();
    expect(list).toHaveLength(1);
    expect(list[0].clientId).toBe(s.open.id);
    await expect(api.getById({ id: s.hiddenTemplate.id })).rejects.toThrow();
    await expect(
      api.create({ name: "Ny", clientId: s.hidden.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api.create({ name: "Ny", projectId: s.project.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await api.create({ name: "Ny", clientId: s.open.id });
  });

  it("afviser ændringer af klippekort for andre kunder", async () => {
    const s = await setup();
    const { prepaid } = webCaller(s.member);
    const data = {
      clientId: s.hidden.id,
      name: "Nyt",
      totalHours: 10,
      hourlyRate: 100,
      purchaseDate: "2026-01-01",
    } as never;
    const calls: Record<string, () => Promise<unknown>> = {
      create: () => prepaid.create(data),
      update: () => prepaid.update({ id: s.pkg.id, data }),
      move: () => prepaid.update({ id: s.openPkg.id, data }),
      topUp: () => prepaid.topUp({ packageId: s.pkg.id, hours: 1 }),
      visibility: () =>
        prepaid.setPortalVisibility({ id: s.pkg.id, hidden: true }),
      toggle: () => prepaid.toggleActive({ id: s.pkg.id }),
      archive: () => prepaid.archive({ id: s.pkg.id }),
      remove: () => prepaid.delete({ id: s.pkg.id }),
      manual: () =>
        prepaid.manualDeduct({
          packageId: s.pkg.id,
          hours: 0.1,
          description: "Træk",
        }),
      duplicate: () => prepaid.duplicate({ id: s.pkg.id }),
    };
    const allowed: string[] = [];
    for (const [name, call] of Object.entries(calls)) {
      const result = await settle(call());
      if (
        !["FORBIDDEN", "NOT_FOUND"].includes(
          String((result as { refused?: string }).refused),
        )
      )
        allowed.push(`${name}: ${JSON.stringify(result).slice(0, 80)}`);
    }
    expect(allowed).toEqual([]);
    await prepaid.topUp({ packageId: s.openPkg.id, hours: 1 });
  });
});
