import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, ne, notExists, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { st, tr } from "@/i18n/server-text";
import { orglessForbiddenMessage } from "@/lib/auth/orgless";
import { type AfterCommitEffect, asDb } from "@/lib/autopilot/auto-apply";
import { clientLimitMessage } from "@/lib/billing/plan-limits";
import { upgradeUrl } from "@/lib/billing/upgrade-url";
import {
  clients,
  companyProfiles,
  deviceImportMap,
  invoices,
  prepaidPackages,
  timeEntries,
} from "@/lib/db/schema";
import { sumMoney } from "@/lib/format";
import { resolveDueDate } from "@/lib/invoices/draft-steps";
import { invoiceDate } from "@/lib/invoices/invoice-date";
import { storedLineAmount } from "@/lib/invoices/line-amount";
import { missingPricesOfEntries } from "@/lib/invoices/missing-prices";
import {
  projectOrClientTerms,
  singleProjectDefaults,
} from "@/lib/invoices/project-defaults";
import { invoiceableEntriesFilter } from "@/lib/invoicing/entry-lines";
import { RESOLVED_CLIENT_ID } from "@/lib/invoicing/unbilled";
import { INVOICE_DOMAINS } from "@/lib/query/invalidate-domains";
import { publishDataChanged } from "@/lib/realtime";
import { upgradeUrlOf } from "../../app-code";
import { router } from "../../trpc";
import { markEntriesBilled } from "../invoices";
import {
  createWebCaller,
  type DeviceAuth,
  deviceProcedure,
  type WebCaller,
  type WebInputs,
  webInput,
} from "./device-procedure";
import { RULE_KINDS, RULES_DOMAIN, upsertDeviceRules } from "./rules";

/**
 * Lokal → cloud-import (spec A5/D7): ét klik flytter en lokal desktop-
 * database op i den nye konto.
 *
 * - Alt oprettes gennem web's egne procedurer (clients.create,
 *   projects.create, prepaid.create, time.create, invoices.create), så
 *   plan-grænser, timepris-hierarki, klippekort-træk og nummerserie er
 *   web's. Ingen ny forretningslogik.
 * - Idempotent: `device_import_map` husker lokalt id → server-id, og
 *   poster sendes med en `clientEntryId` afledt af org + lokalt id. Et gentaget eller
 *   afbrudt kald opretter intet to gange, så klienten kan sende store
 *   databaser i bidder (kunder/projekter/klippekort igen, poster i bidder).
 * - En faktura gemmes samlet: fakturaen, dens linjer og tid og koblingen
 *   til det lokale id. Ellers kunne et afbrud give den to gange.
 * - `dryRun` opretter intet og returnerer samme rapport med det, der VILLE
 *   ske, inkl. hvad planen ikke tillader.
 * - Rå aktivitet importeres aldrig (D3).
 * - Opgaver, regler og fakturalinjer går også gennem web's procedurer
 *   (tasks.create, saveLines) eller reglernes egen upsert.
 */

const localId = z.string().trim().min(1).max(64);

/**
 * `clientEntryId` for en importeret post: deterministisk ud fra org, bruger
 * og lokalt id. Kolonnen er globalt unik, så det lokale id kan ikke bruges
 * direkte (samme lokale database importeret i to orgs ville kollidere), men
 * et gentaget kald i samme org giver samme nøgle, og web's time.create
 * returnerer den eksisterende post.
 */
export function importClientEntryId(
  orgId: string,
  userId: string,
  local: string,
): string {
  const h = createHash("sha256")
    .update(`device-import:${orgId}:${userId}:${local}`)
    .digest("hex");
  // UUID-form (version 5-bits, RFC 4122-variant), som zod's uuid() godtager.
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    `${((Number.parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}`,
    h.slice(20, 32),
  ].join("-");
}

const importInput = z.object({
  dryRun: z.boolean().default(true),
  clients: z
    .array(
      z.object({
        localId,
        isArchived: z.boolean().optional(),
        data: webInput<WebInputs["clients"]["create"]>(),
      }),
    )
    .max(1000)
    .default([]),
  projects: z
    .array(
      z.object({
        localId,
        clientLocalId: localId.nullable().optional(),
        data: webInput<Omit<WebInputs["projects"]["create"], "clientId">>(),
      }),
    )
    .max(2000)
    .default([]),
  prepaidPackages: z
    .array(
      z.object({
        localId,
        clientLocalId: localId,
        /**
         * Arkivér kortet efter kaldets poster. Ved import i bidder: send det
         * kun i det sidste kald, for et arkiveret kort kan ikke trækkes på.
         */
        isArchived: z.boolean().optional(),
        data: webInput<Omit<WebInputs["prepaid"]["create"], "clientId">>(),
      }),
    )
    .max(1000)
    .default([]),
  tasks: z
    .array(
      z.object({
        localId,
        projectLocalId: localId.nullable().optional(),
        clientLocalId: localId.nullable().optional(),
        data: webInput<
          Omit<WebInputs["tasks"]["create"], "projectId" | "clientId">
        >(),
      }),
    )
    .max(2000)
    .default([]),
  entries: z
    .array(
      z.object({
        localId,
        projectLocalId: localId.nullable().optional(),
        clientLocalId: localId.nullable().optional(),
        prepaidLocalId: localId.nullable().optional(),
        taskLocalId: localId.nullable().optional(),
        data: webInput<
          Omit<
            WebInputs["time"]["create"],
            | "projectId"
            | "clientId"
            | "prepaidPackageId"
            | "clientEntryId"
            | "taskId"
          >
        >(),
      }),
    )
    .max(2000)
    .default([]),
  rules: z
    .array(
      z.object({
        localId,
        kind: z.enum(RULE_KINDS),
        pattern: z.string().trim().min(1).max(500),
        projectLocalId: localId.nullable().optional(),
        clientLocalId: localId.nullable().optional(),
        /** "Ikke arbejde" (uden projekt og kunde). */
        notWork: z.boolean().optional(),
        usageCount: z.number().int().min(0).max(1_000_000).optional(),
        lastUsedAt: z.string().datetime({ offset: true }).optional(),
      }),
    )
    .max(2000)
    .default([]),
  invoices: z
    .array(
      z.object({
        localId,
        clientLocalId: localId,
        entryLocalIds: z.array(localId).max(5000).optional(),
        /** Det lokale fakturanummer (web tildeler sit eget). */
        invoiceNumber: z.string().max(50).optional(),
        /**
         * Kreditnota (beløb ≤ 0) til den lokale faktura med dette id. Bliver
         * en rigtig kreditnota via web's createCreditNote: fuld kreditering
         * (beløbet skal være originalens med modsat fortegn), nummer fra
         * serien, negerede linjer, originalen udlignet. Posterne bliver på
         * originalen. `data` bruges kun til beløbet; `lines` ignoreres.
         */
        creditNoteForLocalId: localId.optional(),
        paidDate: z.string().max(30).optional(),
        /**
         * Fakturalinjer. Summen skal være fakturaens `amount`. En linje med
         * `entryLocalId` knytter posten til fakturaen via linjen.
         */
        lines: z
          .array(
            z.object({
              description: z.string().trim().min(1).max(1000),
              quantity: z.string().max(20),
              unitPrice: z.string().max(20),
              amount: z.string().max(20),
              entryLocalId: localId.nullable().optional(),
            }),
          )
          .max(1000)
          .optional(),
        data: webInput<
          Omit<WebInputs["invoices"]["create"], "clientId" | "timeEntryIds">
        >(),
      }),
    )
    .max(500)
    .default([]),
});

type ImportInput = z.infer<typeof importInput>;
type Entity =
  "client" | "project" | "prepaid" | "task" | "entry" | "rule" | "invoice";

interface EntityReport {
  total: number;
  /** Oprettet nu (eller ville blive det ved dry-run). */
  created: number;
  /** Allerede importeret i et tidligere kald. */
  existing: number;
  failed: number;
}

interface ImportError {
  entity: Entity;
  localId: string;
  message: string;
  /** Sat når planens kundeloft er nået: link til abonnementssiden. */
  upgradeUrl?: string;
}

const MAX_ERRORS = 200;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : st("common.unknownError");
}

type Db = typeof import("@/lib/db").db;

interface ImportCtx {
  db: Db;
  web: WebCaller;
  device: DeviceAuth;
  headers: Headers | null;
}

/** Opretter elementet gennem `web` og `db`: for fakturaer en transaktion. */
type Create = (web: WebCaller, db: Db) => Promise<string>;

/**
 * Rækken i `device_import_map` for en faktura, hvis status endnu ikke er sat
 * som i den lokale database. Uden den røres en importeret faktura ikke igen:
 * brugeren kan have rettet den siden.
 */
const INVOICE_PENDING = "invoice_pending";

class ImportRun {
  /** Lokale id'er på fakturaer, hvis status ikke er sat endnu. */
  readonly pendingInvoices = new Set<string>();
  readonly ids: Record<Entity, Map<string, string>>;
  readonly report: Record<Entity, EntityReport>;
  readonly errors: ImportError[] = [];
  readonly notes: ImportError[] = [];
  errorCount = 0;
  upgradeUrl: string | undefined;

  constructor(
    readonly ctx: ImportCtx,
    readonly orgId: string,
    readonly dryRun: boolean,
    existing: Array<{ entity: string; localId: string; serverId: string }>,
  ) {
    const empty = () => ({ total: 0, created: 0, existing: 0, failed: 0 });
    this.report = {
      client: empty(),
      project: empty(),
      prepaid: empty(),
      task: empty(),
      entry: empty(),
      rule: empty(),
      invoice: empty(),
    };
    this.ids = {
      client: new Map(),
      project: new Map(),
      prepaid: new Map(),
      task: new Map(),
      entry: new Map(),
      rule: new Map(),
      invoice: new Map(),
    };
    for (const row of existing) {
      if (row.entity === INVOICE_PENDING) this.pendingInvoices.add(row.localId);
      this.ids[row.entity as Entity]?.set(row.localId, row.serverId);
    }
  }

  fail(entity: Entity, id: string, message: string, link?: string | null) {
    this.report[entity].failed += 1;
    this.errorCount += 1;
    if (this.errors.length < MAX_ERRORS) {
      this.errors.push({
        entity,
        localId: id,
        message,
        ...(link && { upgradeUrl: link }),
      });
    }
    if (link) this.upgradeUrl = link;
  }

  /**
   * En besked om et element, der ikke er afvist. Den sendes i `errors` efter
   * fejlene. Appen viser alt dér, men kalder kun importen ufærdig, når noget
   * tæller som `failed`.
   */
  note(entity: Entity, id: string, message: string) {
    this.errorCount += 1;
    if (this.notes.length < MAX_ERRORS) {
      this.notes.push({ entity, localId: id, message });
    }
  }

  /** Elementet findes i TimeTrack uden kobling; beskeden siger hvorfor. */
  skip(entity: Entity, id: string, message: string) {
    this.report[entity].total += 1;
    this.report[entity].existing += 1;
    this.note(entity, id, message);
  }

  /**
   * Opslag af en reference (lokalt id → server-id). Ved dry-run tæller en
   * reference til noget, der ville blive oprettet, som fundet.
   */
  ref(entity: Entity, id: string | null | undefined): string | null {
    if (!id) return null;
    return this.ids[entity].get(id) ?? null;
  }

  /**
   * Opret ét element (eller spring over / simulér). Koblingen lokalt id →
   * server-id gemmes, så snart elementet findes på serveren, og først
   * derefter køres `followUp` (fx arkivering eller "betalt"). Fejler
   * opfølgningen, ved et nyt forsøg stadig, at elementet findes, så der
   * aldrig oprettes en dublet (for fakturaer: et nyt fakturanummer).
   * Opfølgningen køres også for elementer, der findes i forvejen, så en
   * fejlet opfølgning gennemføres ved næste forsøg. Den skal derfor selv
   * springe over, når den allerede er sket. En faktura får den kun igen,
   * indtil den er lykkedes (INVOICE_PENDING). Mangler den stadig noget
   * (`unfinished`), tæller den som ny, også ved dry-run: desktop-appen lader
   * kun brugeren importere, når dry-run finder noget nyt.
   */
  async one(
    entity: Entity,
    id: string,
    create: Create,
    blocked?: string | { message: string; upgradeUrl: string } | null,
    followUp?: (serverId: string) => Promise<unknown>,
    unfinished = false,
  ): Promise<void> {
    const rep = this.report[entity];
    rep.total += 1;
    const known = this.ids[entity].get(id);
    if (known) {
      rep[unfinished ? "created" : "existing"] += 1;
      const done = entity === "invoice" && !this.pendingInvoices.has(id);
      if (followUp && !done && !this.dryRun && !known.startsWith("dry-run:")) {
        await this.runFollowUp(entity, id, known, followUp);
      }
      return;
    }
    if (blocked) {
      if (typeof blocked === "string") this.fail(entity, id, blocked);
      else this.fail(entity, id, blocked.message, blocked.upgradeUrl);
      return;
    }
    if (this.dryRun) {
      rep.created += 1;
      this.ids[entity].set(id, `dry-run:${id}`);
      return;
    }
    let serverId: string;
    try {
      const { db, web } = this.ctx;
      serverId =
        entity === "invoice"
          ? await this.createInvoice(id, create, followUp !== undefined)
          : await this.remember(db, entity, id, await create(web, db));
    } catch (err) {
      this.fail(entity, id, errorMessage(err), upgradeUrlOf(err));
      return;
    }
    this.ids[entity].set(id, serverId);
    rep.created += 1;
    if (followUp) await this.runFollowUp(entity, id, serverId, followUp);
  }

  /**
   * Fakturaen og koblingen gemmes i samme transaktion, så et afbrud enten
   * efterlader begge eller ingen. Webhooks og mails sendes bagefter.
   */
  private async createInvoice(
    id: string,
    create: Create,
    pending: boolean,
  ): Promise<string> {
    const { device, headers } = this.ctx;
    const effects: AfterCommitEffect[] = [];
    const serverId = await this.ctx.db.transaction(async (tx) => {
      const own = asDb(tx);
      const web = await createWebCaller(own, headers, device, {
        afterCommit: (effect) => effects.push(effect),
      });
      const created = await create(web, own);
      // Et samtidigt kald nåede det først: rul denne faktura tilbage.
      if ((await this.remember(own, "invoice", id, created)) !== created) {
        throw new TRPCError({
          code: "CONFLICT",
          message: await tr("serverErrors", "ext.import.alreadyRunning"),
        });
      }
      if (pending) await this.remember(own, INVOICE_PENDING, id, created);
      return created;
    });
    for (const effect of effects) {
      try {
        await effect(this.ctx.db);
      } catch (err) {
        console.error("[import] after-commit effect failed:", err);
      }
    }
    // Web's egne beskeder gik ud, før fakturaen var gemt.
    void publishDataChanged(device.userId, this.orgId, INVOICE_DOMAINS);
    return serverId;
  }

  private async runFollowUp(
    entity: Entity,
    id: string,
    serverId: string,
    followUp: (serverId: string) => Promise<unknown>,
  ) {
    try {
      await followUp(serverId);
      if (entity === "invoice") {
        await this.ctx.db
          .delete(deviceImportMap)
          .where(this.link(INVOICE_PENDING, id));
      }
    } catch (err) {
      // Elementet findes og er koblet; kun opfølgningen mangler.
      this.fail(entity, id, errorMessage(err));
    }
  }

  /**
   * Gem koblingen. Har et samtidigt kald allerede koblet samme lokale id,
   * bruges dens server-id, så resten af importen peger samme sted hen.
   * En faktura skal findes, når den kobles: ryger forbindelsen midt i en
   * transaktion, kan driveren sende resten af den for sig selv.
   */
  private async remember(
    db: Db,
    entity: Entity | typeof INVOICE_PENDING,
    localId: string,
    serverId: string,
  ): Promise<string> {
    const isInvoice = entity === "invoice" || entity === INVOICE_PENDING;
    const [inserted] = await db
      .insert(deviceImportMap)
      .values({
        userId: this.ctx.device.userId,
        organizationId: this.orgId,
        entity,
        localId,
        serverId: isInvoice
          ? sql`(SELECT i.id FROM ${invoices} i WHERE i.id = ${serverId})`
          : serverId,
      })
      .onConflictDoNothing()
      .returning({ serverId: deviceImportMap.serverId });
    if (inserted) return inserted.serverId;
    const [row] = await db
      .select({ serverId: deviceImportMap.serverId })
      .from(deviceImportMap)
      .where(this.link(entity, localId));
    return row?.serverId ?? serverId;
  }

  private link(entity: Entity | typeof INVOICE_PENDING, localId: string) {
    return and(
      eq(deviceImportMap.organizationId, this.orgId),
      eq(deviceImportMap.userId, this.ctx.device.userId),
      eq(deviceImportMap.entity, entity),
      eq(deviceImportMap.localId, localId),
    );
  }
}

/** Datoen, som en faktura gemmer den; null, når den ikke kan læses. */
function dayOf(date: string | Date): number | null {
  const value = new Date(date);
  return Number.isNaN(value.getTime()) ? null : invoiceDate(value).getTime();
}

/** Mangler en reference, hvis et lokalt id er angivet, men ikke importeret. */
function missingRef(
  run: ImportRun,
  entity: Entity,
  id: string | null | undefined,
): string | null {
  if (!id) return null;
  return run.ref(entity, id)
    ? null
    : st(`ext.import.refMissing.${entity}`, { id });
}

/**
 * En importeret linje med samme beløb som på desktop-fakturaen. Passer
 * antal × pris ikke med beløbet (fx timer med flere decimaler), gemmes den
 * som ét styk med beløbet som pris, og regnestykket står i teksten: en
 * faktura, kunden har fået, må ikke skifte beløb ved importen.
 */
function importedLine(line: {
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
}) {
  const { description, quantity, unitPrice, amount } = line;
  const calculated = storedLineAmount({ quantity, unitPrice })?.amount;
  if (Number(calculated) === Number(amount)) {
    return { description, quantity, unitPrice };
  }
  return {
    description: `${description} (${quantity} × ${unitPrice})`,
    quantity: "1",
    unitPrice: amount,
  };
}

/**
 * Brugerens fakturaer uden kobling til et lokalt id. Før faktura og kobling
 * blev gemt samlet, kunne en afbrudt import efterlade sådan en. Slettede og
 * krediterede er der taget stilling til.
 */
function unlinkedInvoices(db: Db, orgId: string, userId: string) {
  const credit = alias(invoices, "credit");
  return db
    .select({
      id: invoices.id,
      number: invoices.invoiceNumber,
      createdAt: invoices.createdAt,
      clientId: invoices.clientId,
      amount: invoices.amount,
      issueDate: invoices.issueDate,
      notes: invoices.notes,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.organizationId, orgId),
        eq(invoices.userId, userId),
        eq(invoices.kind, "invoice"),
        ne(invoices.status, "deleted"),
        notExists(
          db
            .select({ id: deviceImportMap.id })
            .from(deviceImportMap)
            .where(
              and(
                eq(deviceImportMap.organizationId, orgId),
                eq(deviceImportMap.entity, "invoice"),
                eq(deviceImportMap.serverId, invoices.id),
              ),
            ),
        ),
        notExists(
          db
            .select({ id: credit.id })
            .from(credit)
            .where(eq(credit.relatedInvoiceId, invoices.id)),
        ),
      ),
    );
}

async function runImport(ctx: ImportCtx, input: ImportInput) {
  const orgId = ctx.device.orgId;
  if (!orgId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: orglessForbiddenMessage(),
    });
  }
  const existing = await ctx.db
    .select({
      entity: deviceImportMap.entity,
      localId: deviceImportMap.localId,
      serverId: deviceImportMap.serverId,
    })
    .from(deviceImportMap)
    .where(
      and(
        eq(deviceImportMap.organizationId, orgId),
        eq(deviceImportMap.userId, ctx.device.userId),
      ),
    );
  const run = new ImportRun(ctx, orgId, input.dryRun, existing);

  // Opfølgninger springer over, når de allerede er sket, fordi de også
  // køres for elementer fra et tidligere forsøg.
  const archiveClient = async (id: string) => {
    const row = await ctx.db.query.clients.findFirst({
      where: and(eq(clients.id, id), eq(clients.organizationId, orgId)),
      columns: { isArchived: true },
    });
    if (row?.isArchived) return;
    await ctx.web.clients.archive({ id });
  };
  const markInvoicePaid = async (id: string, paidDate?: string) => {
    const row = await ctx.db.query.invoices.findFirst({
      where: and(eq(invoices.id, id), eq(invoices.organizationId, orgId)),
      columns: { status: true },
    });
    if (row?.status === "paid") return;
    await ctx.web.invoices.update({ id, status: "paid", paidDate });
  };

  // Kun til dry-run-rapportens plan-felt; web håndhæver selv kundeloftet.
  const details = await ctx.web.subscription.getDetails();
  const tier = details ? (details.isFree ? "free" : details.planTier) : null;
  // Web kræver virksomhedsoplysninger før org'ens første faktura.
  const missingCompanyProfile =
    input.dryRun && input.invoices.length > 0
      ? !(await ctx.db.query.companyProfiles.findFirst({
          where: eq(companyProfiles.organizationId, orgId),
          columns: { id: true },
        })) &&
        !(await ctx.db.query.invoices.findFirst({
          where: eq(invoices.organizationId, orgId),
          columns: { id: true },
        }))
      : false;
  let activeCapacity =
    details?.limits.maxActiveClients == null
      ? Number.POSITIVE_INFINITY
      : details.limits.maxActiveClients - details.usage.activeClients;

  // 1. Kunder: arkiverede først (de tæller ikke mod Gratis' loft, når de
  // arkiveres med det samme), så de aktive.
  const clientsSorted = [...input.clients].sort(
    (a, b) => Number(!a.isArchived) - Number(!b.isArchived),
  );
  for (const c of clientsSorted) {
    let blocked: { message: string; upgradeUrl: string } | null = null;
    if (run.dryRun && !run.ids.client.has(c.localId)) {
      if (activeCapacity <= 0)
        blocked = {
          message: clientLimitMessage(tier),
          upgradeUrl: await upgradeUrl(),
        };
      else if (!c.isArchived) activeCapacity -= 1;
    }
    await run.one(
      "client",
      c.localId,
      async () => (await ctx.web.clients.create(c.data)).id,
      blocked,
      c.isArchived ? archiveClient : undefined,
    );
  }

  // 2. Projekter (status som i den lokale database, fx "archived").
  for (const p of input.projects) {
    await run.one(
      "project",
      p.localId,
      async () => {
        const created = await ctx.web.projects.create({
          ...p.data,
          clientId: run.ref("client", p.clientLocalId),
        });
        return created.id;
      },
      missingRef(run, "client", p.clientLocalId),
    );
  }

  // 3. Klippekort.
  for (const k of input.prepaidPackages) {
    await run.one(
      "prepaid",
      k.localId,
      async () => {
        const clientId = run.ref("client", k.clientLocalId) as string;
        const created = await ctx.web.prepaid.create({ ...k.data, clientId });
        return created.id;
      },
      missingRef(run, "client", k.clientLocalId),
    );
  }

  // 3b. Opgaver (på projekt og/eller kunde).
  for (const t of input.tasks) {
    await run.one(
      "task",
      t.localId,
      async () => {
        const created = await ctx.web.tasks.create({
          ...t.data,
          projectId: run.ref("project", t.projectLocalId) ?? undefined,
          clientId: run.ref("client", t.clientLocalId) ?? undefined,
        });
        return created.id;
      },
      missingRef(run, "project", t.projectLocalId) ??
        missingRef(run, "client", t.clientLocalId),
    );
  }

  // 4. Poster: web's time.create sætter timepris og trækker klippekort.
  for (const e of input.entries) {
    await run.one(
      "entry",
      e.localId,
      async () => {
        const created = await ctx.web.time.create({
          ...e.data,
          projectId: run.ref("project", e.projectLocalId) ?? undefined,
          clientId: run.ref("client", e.clientLocalId) ?? undefined,
          prepaidPackageId: run.ref("prepaid", e.prepaidLocalId) ?? undefined,
          taskId: run.ref("task", e.taskLocalId) ?? undefined,
          clientEntryId: importClientEntryId(
            run.orgId,
            ctx.device.userId,
            e.localId,
          ),
        });
        return created.id;
      },
      missingRef(run, "project", e.projectLocalId) ??
        missingRef(run, "client", e.clientLocalId) ??
        missingRef(run, "prepaid", e.prepaidLocalId) ??
        missingRef(run, "task", e.taskLocalId),
    );
  }

  // 4b. Regler (bekræftede koblinger): idempotente pr. type og mønster.
  let rulesCreated = false;
  for (const r of input.rules) {
    const projectId = run.ref("project", r.projectLocalId);
    const clientId = run.ref("client", r.clientLocalId);
    await run.one(
      "rule",
      r.localId,
      async () => {
        const [row] = await upsertDeviceRules(ctx.db, ctx.device, [
          {
            kind: r.kind,
            pattern: r.pattern,
            projectId,
            clientId,
            notWork: r.notWork,
            source: "desktop",
            usageCount: r.usageCount,
            lastUsedAt: r.lastUsedAt,
          },
        ]);
        rulesCreated = true;
        return row.id;
      },
      missingRef(run, "project", r.projectLocalId) ??
        missingRef(run, "client", r.clientLocalId) ??
        (r.notWork
          ? r.projectLocalId || r.clientLocalId
            ? st("ext.import.noWorkRuleNoTarget")
            : null
          : !r.projectLocalId && !r.clientLocalId
            ? st("ext.import.ruleNeedsTarget")
            : null),
    );
  }
  if (rulesCreated)
    void publishDataChanged(ctx.device.userId, orgId, [RULES_DOMAIN]);

  // 5. Fakturaer: web tildeler nummer fra org'ens serie; det lokale nummer
  // står i noten. Betalte oprettes som sendt og markeres betalt. Med linjer
  // oprettes fakturaen som kladde, linjerne gemmes med web's saveLines (der
  // knytter linjernes poster til fakturaen), og den udstedes bagefter.

  // Forfaldsdato: appen sender normalt fakturaens egen. Mangler den, gælder
  // projektets frist, når al fakturaens tid er fra ét projekt, ellers kundens.
  // Projektets fakturatekst lægges ikke på et bilag, der er skrevet i appen.
  type ImportedInvoiceData = ImportInput["invoices"][number]["data"];
  const dueDateFromTime = async (
    db: Pick<typeof ctx.db, "query">,
    data: ImportedInvoiceData,
    clientId: string,
    time: SQL | undefined,
  ): Promise<Date> => {
    const entries = await db.query.timeEntries.findMany({
      where: time,
      columns: { projectId: true },
      with: {
        project: { columns: { clientId: true, paymentTermsDays: true } },
      },
    });
    const client = await db.query.clients.findFirst({
      where: and(eq(clients.id, clientId), eq(clients.organizationId, orgId)),
      columns: { paymentTermsDays: true },
    });
    return resolveDueDate(
      db,
      { userId: ctx.device.userId, orgId },
      {
        dueDate: undefined,
        from: invoiceDate(data.issueDate),
        clientTerms: projectOrClientTerms(
          singleProjectDefaults(entries, clientId),
          client?.paymentTermsDays,
        ),
        templateId: data.templateId,
      },
    );
  };

  /**
   * Fristen ud fra de poster, kladden fik. Kaldes, når de er markeret: så er
   * de låst, og en post, der blev flyttet imens, tæller med sit nye projekt.
   */
  const storeDueDate = async (
    db: Pick<typeof ctx.db, "query" | "update">,
    id: string,
    data: ImportedInvoiceData,
    clientId: string,
  ) => {
    if (data.dueDate) return;
    const time = eq(timeEntries.invoiceId, id);
    const dueDate = await dueDateFromTime(db, data, clientId, time);
    await db
      .update(invoices)
      .set({ dueDate })
      .where(and(eq(invoices.id, id), eq(invoices.status, "draft")));
  };

  /**
   * Fakturaens status som i den lokale database. En kladde her har linjer,
   * eller en af dens poster mangler en pris; så fortæller fejlen, hvilke
   * linjer det er, og udstedelsen prøves igen ved næste import. Det kan være
   * en senere dag, men datoerne er dem, kunden har fået.
   */
  const finishInvoice = async (
    id: string,
    inv: ImportInput["invoices"][number],
    status: string,
  ) => {
    const row = await ctx.db.query.invoices.findFirst({
      where: and(eq(invoices.id, id), eq(invoices.organizationId, orgId)),
      columns: { status: true },
    });
    // Kladden kan være slettet siden.
    if (!row || row.status === "deleted") return;
    if (row.status === "draft") {
      const web = await createWebCaller(ctx.db, ctx.headers, ctx.device, {
        keepInvoiceDates: true,
      });
      await web.invoices.update({ id, status: "sent" });
    }
    if (status === "overdue" && ["draft", "sent"].includes(row.status ?? "")) {
      await ctx.web.invoices.update({ id, status: "overdue" });
    }
    if (status === "paid") await markInvoicePaid(id, inv.paidDate);
  };

  /** Fakturaen fra en tidligere import, som den er nu. Slettet tæller ikke. */
  const savedInvoice = async (localId: string) => {
    const id = run.ref("invoice", localId);
    if (!id || id.startsWith("dry-run:")) return null;
    const row = await ctx.db.query.invoices.findFirst({
      where: and(eq(invoices.id, id), eq(invoices.organizationId, orgId)),
      columns: {
        id: true,
        status: true,
        invoiceNumber: true,
        amount: true,
        issueDate: true,
        dueDate: true,
        createdAt: true,
      },
      with: { lines: { columns: { id: true }, limit: 1 } },
    });
    return row && row.status !== "deleted" ? row : null;
  };
  type SavedInvoice = NonNullable<Awaited<ReturnType<typeof savedInvoice>>>;

  /** Er en importeret faktura bagud i forhold til den lokale, siges det kun. */
  const isBehind = (
    row: SavedInvoice,
    inv: ImportInput["invoices"][number],
    status: string,
  ) =>
    row.status === "draft"
      ? status !== "draft" || (!!inv.lines?.length && !row.lines.length)
      : status === "paid" && row.status !== "paid";

  const localNote = (inv: ImportInput["invoices"][number]) =>
    inv.invoiceNumber
      ? `Importeret fra TimeTrack Desktop, lokalt fakturanummer ${inv.invoiceNumber}.`
      : null;
  const unlinked = input.invoices.length
    ? await unlinkedInvoices(ctx.db, orgId, ctx.device.userId)
    : [];
  const taken = new Set<string>();
  /** Fakturaer uden kobling med samme kunde, beløb, dato og note. */
  const unlinkedLike = (inv: ImportInput["invoices"][number]) => {
    const clientId = run.ref("client", inv.clientLocalId);
    const note = localNote(inv);
    return unlinked.filter(
      (row) =>
        row.clientId === clientId &&
        Number(row.amount) === Number(inv.data.amount) &&
        dayOf(row.issueDate) === dayOf(inv.data.issueDate) &&
        (note
          ? row.notes?.includes(note)
          : (row.notes ?? "") === (inv.data.notes ?? "")),
    );
  };
  /**
   * Før faktura og kobling blev gemt samlet, kunne en afbrudt import give
   * flere fakturaer, hvor kun den sidste er koblet. En senere kopi er
   * brugerens egen. Appen kalder alle kladder det samme, så det lokale nummer
   * skal have et tal.
   */
  const savedTwice = async (
    row: SavedInvoice,
    inv: ImportInput["invoices"][number],
  ): Promise<string[]> => {
    if (!/\d/.test(inv.invoiceNumber ?? "")) return [];
    const others = unlinkedLike(inv).filter(
      (other) => other.createdAt < row.createdAt,
    );
    if (!others.length) return [];
    const credited = await ctx.db.query.invoices.findFirst({
      where: and(
        eq(invoices.relatedInvoiceId, row.id),
        eq(invoices.organizationId, orgId),
      ),
      columns: { id: true },
    });
    return credited ? [] : others.map((other) => other.number);
  };

  /**
   * Datoen, fakturaen oprettes med. invoices.create får ikke posterne og kender
   * derfor kun kundens frist, men webhooken invoice.created sender datoen
   * herfra. storeDueDate retter den gemte dato, når posterne er markeret.
   */
  const expectedDueDate = async (
    db: Pick<typeof ctx.db, "query">,
    data: ImportedInvoiceData,
    clientId: string,
    entryIds: string[],
  ): Promise<string | undefined> => {
    if (data.dueDate || entryIds.length === 0) return data.dueDate;
    // En ugyldig fakturadato afvises af invoices.create med dens egen tekst.
    if (Number.isNaN(Date.parse(data.issueDate))) return undefined;
    const time = and(
      inArray(timeEntries.id, entryIds),
      invoiceableEntriesFilter({ userId: ctx.device.userId, orgId }),
      sql`${RESOLVED_CLIENT_ID} = ${clientId}`,
    );
    const dueDate = await dueDateFromTime(db, data, clientId, time);
    return dueDate.toISOString();
  };

  const creditNotes = input.invoices.filter((inv) => inv.creditNoteForLocalId);
  for (const inv of input.invoices) {
    if (inv.creditNoteForLocalId) continue;
    const lines = inv.lines ?? [];
    const lineEntryLocalIds = new Set(
      lines.flatMap((l) => (l.entryLocalId ? [l.entryLocalId] : [])),
    );
    // Poster på en linje knyttes af linjen; de øvrige af selve fakturaen.
    const entryLocalIds = (inv.entryLocalIds ?? []).filter(
      (id) => !lineEntryLocalIds.has(id),
    );
    const entryIds = entryLocalIds.map((id) => run.ref("entry", id));
    const missingEntry =
      entryLocalIds.find((_, i) => !entryIds[i]) ??
      [...lineEntryLocalIds].find((id) => !run.ref("entry", id));
    const status = inv.data.status ?? "draft";
    const linesSum = lines.length ? sumMoney(lines.map((l) => l.amount)) : null;
    const wrongSum =
      linesSum !== null && linesSum !== Number(inv.data.amount)
        ? st("ext.import.linesSumMismatch", {
            sum: linesSum.toFixed(2),
            amount: inv.data.amount,
          })
        : null;
    const blocked =
      missingRef(run, "client", inv.clientLocalId) ??
      (missingEntry
        ? st("ext.import.entryNotImported", { id: missingEntry })
        : null) ??
      wrongSum ??
      (missingCompanyProfile ? st("ext.import.companyProfileMissing") : null);
    // Opret ikke en til, men sig det. Den fundne svarer kun til én lokal
    // faktura: to kladder i appen kan være helt ens.
    if (!blocked && !run.ref("invoice", inv.localId)) {
      const found = unlinkedLike(inv).find((row) => !taken.has(row.id));
      if (found) {
        taken.add(found.id);
        run.skip(
          "invoice",
          inv.localId,
          st("ext.import.invoiceAlreadySaved", { number: found.number }),
        );
        continue;
      }
    }
    const saved = await savedInvoice(inv.localId);
    const pending = run.pendingInvoices.has(inv.localId);
    const statusMissing =
      !!saved &&
      status !== "draft" &&
      (isBehind(saved, inv, status) ||
        (status === "overdue" && saved.status === "sent"));
    // Kladdens datoer er andre end dem, appen sender nu. En ugyldig dato i
    // appen er også en anden.
    const { issueDate, dueDate } = inv.data;
    const otherDates =
      saved?.status === "draft" &&
      (dayOf(saved.issueDate) !== dayOf(issueDate) ||
        (!!dueDate && dayOf(saved.dueDate ?? "") !== dayOf(dueDate)));
    // Beløbet eller en dato er ændret siden, så den må ikke udstedes af sig
    // selv.
    const edited =
      pending &&
      statusMissing &&
      (Number(saved?.amount) !== Number(inv.data.amount) || otherDates);
    await run.one(
      "invoice",
      inv.localId,
      async (web, db) => {
        const note = localNote(inv);
        const clientId = run.ref("client", inv.clientLocalId) as string;
        const missingPrice =
          !lines.length &&
          status !== "draft" &&
          (
            await missingPricesOfEntries(
              db,
              { clientId, amount: inv.data.amount },
              entryIds as string[],
            )
          ).length > 0;
        const lineEntryIds = [...lineEntryLocalIds].map((id) =>
          run.ref("entry", id),
        );
        const dueDateFollowsTime = !inv.data.dueDate && entryIds.length > 0;
        const created = await web.invoices.create({
          ...inv.data,
          dueDate: await expectedDueDate(db, inv.data, clientId, [
            ...(entryIds as string[]),
            ...(lineEntryIds as string[]),
          ]),
          status:
            lines.length || missingPrice || dueDateFollowsTime
              ? "draft"
              : status === "paid"
                ? "sent"
                : status,
          clientId,
          notes:
            [inv.data.notes, note].filter(Boolean).join("\n\n") || undefined,
        });
        // The amount is the imported one. Entries that cannot be billed (e.g.
        // non-billable or prepaid) are skipped and do not stop the import.
        await db.transaction((tx) =>
          markEntriesBilled(
            tx,
            entryIds as string[],
            created.id,
            orgId,
            ctx.device.userId,
            created.clientId,
          ),
        );
        if (lines.length) {
          await web.invoices.saveLines({
            invoiceId: created.id,
            lines: lines.map((l, i) => ({
              ...importedLine(l),
              timeEntryId: run.ref("entry", l.entryLocalId),
              sortOrder: i,
            })),
          });
        }
        await storeDueDate(db, created.id, inv.data, created.clientId);
        return created.id;
      },
      blocked,
      status !== "draft" && !edited
        ? (id) => finishInvoice(id, inv, status)
        : undefined,
      pending && statusMissing && !edited,
    );
    if (!saved) continue;
    const number = saved.invoiceNumber;
    if (edited || (!pending && isBehind(saved, inv, status))) {
      const differs = st("ext.import.invoiceDiffers", { number });
      run.note("invoice", inv.localId, differs);
    }
    for (const other of await savedTwice(saved, inv)) {
      const twice = st("ext.import.invoiceSavedTwice", { number, other });
      run.note("invoice", inv.localId, twice);
    }
  }

  // 5b. Kreditnotaer efter fakturaerne, så originalen findes.
  const cents = (amount: string | number) => Math.round(Number(amount) * 100);
  for (const inv of creditNotes) {
    const originalLocalId = inv.creditNoteForLocalId as string;
    const amount = cents(inv.data.amount);
    const fullCredit = (originalAmount: string) =>
      cents(originalAmount) === -amount
        ? null
        : st("ext.import.fullCreditOnly", {
            amount: inv.data.amount,
            original: originalAmount,
          });
    const originalInput = input.invoices.find(
      (i) => i.localId === originalLocalId && !i.creditNoteForLocalId,
    );
    await run.one(
      "invoice",
      inv.localId,
      async (web, db) => {
        const originalId = run.ref("invoice", originalLocalId) as string;
        const original = await db.query.invoices.findFirst({
          where: and(
            eq(invoices.id, originalId),
            eq(invoices.organizationId, orgId),
          ),
          columns: { amount: true },
        });
        if (!original)
          throw new Error(
            st("ext.import.invoiceNotFound", { id: originalLocalId }),
          );
        const partial = fullCredit(original.amount);
        if (partial) throw new Error(partial);
        // Originalen kan være krediteret i forvejen, fx i web.
        const earlier = await db.query.invoices.findFirst({
          where: and(
            eq(invoices.relatedInvoiceId, originalId),
            eq(invoices.kind, "credit_note"),
            eq(invoices.organizationId, orgId),
          ),
          columns: { id: true },
        });
        if (earlier) return earlier.id;
        const created = await web.invoices.createCreditNote({
          invoiceId: originalId,
          releaseTimeEntries: false,
        });
        return created.id;
      },
      (amount > 0 ? st("ext.import.creditNoteAmount") : null) ??
        missingRef(run, "invoice", originalLocalId) ??
        (originalInput ? fullCredit(originalInput.data.amount) : null) ??
        // Web krediterer ikke kladder (createCreditNote); dry-run siger det.
        (originalInput && (originalInput.data.status ?? "draft") === "draft"
          ? st("ext.import.invoiceIsDraft", { id: originalLocalId })
          : null),
    );
  }

  // 6. Arkiverede klippekort arkiveres til sidst, efter kaldets poster
  // (web trækker ikke på et arkiveret kort). Springer over, hvis det er sket.
  if (!run.dryRun) {
    for (const k of input.prepaidPackages) {
      if (!k.isArchived) continue;
      const id = run.ref("prepaid", k.localId);
      if (!id) continue;
      try {
        const row = await ctx.db.query.prepaidPackages.findFirst({
          where: and(
            eq(prepaidPackages.id, id),
            eq(prepaidPackages.organizationId, orgId),
          ),
          columns: { isArchived: true },
        });
        if (row && !row.isArchived) await ctx.web.prepaid.archive({ id });
      } catch (err) {
        run.fail("prepaid", k.localId, errorMessage(err));
      }
    }
  }

  const ids = (entity: Entity, list: Array<{ localId: string }>) =>
    Object.fromEntries(
      list
        .map((item) => [item.localId, run.ids[entity].get(item.localId)])
        .filter(([, v]) => v && !v.startsWith("dry-run:")),
    ) as Record<string, string>;

  return {
    dryRun: run.dryRun,
    organizationId: orgId,
    plan: tier,
    report: {
      clients: run.report.client,
      projects: run.report.project,
      prepaidPackages: run.report.prepaid,
      tasks: run.report.task,
      entries: run.report.entry,
      rules: run.report.rule,
      invoices: run.report.invoice,
    },
    errorCount: run.errorCount,
    /** De første 200, fejl før beskeder. */
    errors: [...run.errors, ...run.notes].slice(0, MAX_ERRORS),
    /** Sat når mindst ét element blev afvist af planens kundeloft. */
    ...(run.upgradeUrl && { upgradeUrl: run.upgradeUrl }),
    /** Lokalt id → server-id for elementerne i dette kald (ikke ved dry-run). */
    ids: {
      clients: ids("client", input.clients),
      projects: ids("project", input.projects),
      prepaidPackages: ids("prepaid", input.prepaidPackages),
      tasks: ids("task", input.tasks),
      entries: ids("entry", input.entries),
      rules: ids("rule", input.rules),
      invoices: ids("invoice", input.invoices),
    },
  };
}

/**
 * Kun én rigtig import ad gangen pr. bruger og org. To samtidige kald ville
 * begge se et element som nyt og oprette det to gange. Låsen holdes af en
 * transaktion, der kun bærer låsen; selve importen kører gennem web's egne
 * procedurer som før. Dry-run opretter intet og låser ikke.
 */
async function withImportLock<T>(
  ctx: { db: typeof import("@/lib/db").db; device: DeviceAuth },
  fn: () => Promise<T>,
): Promise<T> {
  const key = `device-import:${ctx.device.orgId ?? ""}:${ctx.device.userId}`;
  return ctx.db.transaction(async (tx) => {
    const [row] = (await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`,
    )) as unknown as Array<{ locked: boolean }>;
    if (!row?.locked) {
      throw new TRPCError({
        code: "CONFLICT",
        message: await tr("serverErrors", "ext.import.alreadyRunning"),
      });
    }
    return fn();
  });
}

export const extImportRouter = router({
  /** Importér (eller dry-run) en lokal database. Standard er dry-run. */
  run: deviceProcedure
    .input(importInput)
    .mutation(({ ctx, input }) =>
      input.dryRun
        ? runImport(ctx, input)
        : withImportLock(ctx, () => runImport(ctx, input)),
    ),
});
