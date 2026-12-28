import {
  and,
  eq,
  inArray,
  like,
  lt,
  ne,
  notLike,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { type AluntaSubscription, alunta } from "@/lib/alunta";
import type { db as DbHandle } from "@/lib/db";
import { verifications } from "@/lib/db/schema";

/**
 * Spor af, at kunden selv stoppede et pladsabonnement her i appen (#1683).
 * Alunta kan ikke vise, om pladser blev opsagt sammen med planen, af support
 * eller fordi de blev erstattet. Kun med sporet må de genoptages.
 *
 * Værdien begynder med, hvem der har bestemt hvad:
 * - `with-plan`, `seats-only`: kunden stoppede pladserne
 * - `auto-sent`: vi er ved at stoppe dem, fordi ingen bruger dem. Alunta har ikke
 *   bekræftet det over for os, så en opsigelse kan være en andens
 * - `seats-only-sent`: kunden bestemte sig, før Alunta bekræftede vores stop. De
 *   fortsætter ikke, og "Behold pladserne" tilbydes først, når det er bekræftet
 * - `auto`: vi stoppede dem, og Alunta har bekræftet det. Kun de fortsætter selv
 * - `auto-resuming`: som `auto`, og vi er ved at genoptage dem
 * - `seats-only-resuming`: kunden stoppede dem, mens vi var ved at genoptage.
 *   Vi gør det selv færdigt (finishPendingStop i seat-addons.ts)
 * - `with-plan-late`, `seats-only-late`: som uden `-late`, men pladserne blev
 *   fornyet én gang til, før stoppet lykkedes
 * - `keep`: kunden vil beholde dem, også når de er tomme
 *
 * `keep` gælder, til pladserne har været i brug, kunden stopper dem eller
 * skifter plan.
 *
 * Ligger i `verification`, der allerede har udløb: én række pr. tilkøb, samlet
 * under planens id. Skifter kunden plan, gælder sporet ikke længere. Værdien
 * ender på organisationens id (ellers brugerens), så sporet kan slettes sammen
 * med organisationen eller kontoen, også efter et planskift
 * (ORG_DATA_DELETION_SQL i account-deletion.ts).
 */

export type SeatStopDb = Pick<typeof DbHandle, "insert" | "update" | "delete">;

export interface SeatStop {
  /** Opsagt i samme ombæring som planen. */
  withPlan: boolean;
  /** Stoppet af os, fordi pladserne var tomme (empty-seats.ts). */
  auto: boolean;
  /** Alunta har bekræftet stoppet over for os. */
  confirmed: boolean;
  /** En genoptagelse fra os er sendt, og udfaldet er ikke set endnu. */
  resuming: boolean;
  /** Kunden har valgt at beholde pladserne, også når de er tomme. */
  keep: boolean;
  /** Pladserne blev fornyet, før kundens stop lykkedes. */
  late: boolean;
  /** Slutdatoen, Alunta gav ved opsigelsen. */
  endsAt: Date;
  /** Hvornår sporet sidst blev skrevet. */
  savedAt: Date;
  /** Hvornår opsigelsen, sporet hører til, blev bekræftet. */
  stoppedAt: Date;
}

/** Spor pr. pladsabonnement. */
export type SeatStops = Map<string, SeatStop>;

const PREFIX = "seat-stop:";
const WITH_PLAN = "with-plan";
const SEATS_ONLY = "seats-only";
const AUTO_SENT = "auto-sent";
const AUTO = "auto";
const SEATS_ONLY_SENT = "seats-only-sent";
const AUTO_RESUMING = "auto-resuming";
const SEATS_ONLY_RESUMING = "seats-only-resuming";
const KEEP = "keep";
const LATE = "-late";
/** `keep` har ingen dato. Rækken slettes, når valget ophører. */
const NO_END = new Date("9999-12-31T00:00:00Z");

/**
 * Så længe kan et kald til Alunta, vi ikke fik svar på, stadig lande. Indtil da
 * viser et opslag ikke med sikkerhed, hvordan det ender.
 */
export const UNSETTLED_MS = 60 * 60 * 1000;

/**
 * Better Auth sletter udløbne rækker. Et stop, der venter, skal blive stående,
 * til det er gennemført, også efter slutdatoen, så datoen skubbes imens.
 */
const PENDING_DAYS = 36_500;
const DAY_MS = 24 * 60 * 60 * 1000;

const endOf = (row: { value: string; expiresAt: Date }) =>
  row.value.startsWith(`${SEATS_ONLY_RESUMING}:`)
    ? new Date(row.expiresAt.getTime() - PENDING_DAYS * DAY_MS)
    : row.expiresAt;

/** Er perioden, der slutter `end`, en senere end den, der sluttede `known`? */
export function renewedSince(
  known: Date,
  end: string | null | undefined,
): boolean {
  return !!end && new Date(end).getTime() - known.getTime() > DAY_MS;
}

const has = (kind: string) => like(verifications.value, `${kind}:%`);
const isConfirmedAuto = () => or(has(AUTO), has(AUTO_RESUMING));
const isAuto = () => or(has(AUTO_SENT), isConfirmedAuto());
/** Samme ejer, ny art. */
const become = (kind: string) =>
  sql`${`${kind}:`}::text || split_part(${verifications.value}, ':', 2)`;

/**
 * Sandt, når pladserne blev fornyet, mens kundens stop ventede: kunden skal vide,
 * at stoppet kom for sent til den periode.
 */
export async function recordSeatStop(
  db: SeatStopDb & Pick<typeof DbHandle, "query">,
  owner: { userId: string; organizationId: string | null },
  planUuid: string,
  seat: AluntaSubscription,
  withPlan: boolean,
): Promise<boolean> {
  if (!seat.end_date) return false;
  const [pending] = await loadPendingStops(db, [seat.uuid]);
  const late = !!pending && renewedSince(pending.endsAt, seat.end_date);
  const kind = withPlan ? WITH_PLAN : SEATS_ONLY;
  const row = {
    identifier: PREFIX + planUuid,
    value: `${late ? kind + LATE : kind}:${owner.organizationId ?? owner.userId}`,
    expiresAt: new Date(seat.end_date),
    updatedAt: new Date(),
  };
  await db
    .insert(verifications)
    .values({ id: PREFIX + seat.uuid, ...row })
    .onConflictDoUpdate({ target: verifications.id, set: row });
  return late;
}

/**
 * Husk, at vi stopper tomme pladser. `confirmed` er sandt, når Alunta lige har
 * bekræftet det over for os; ellers skal confirmEmptySeatStop kaldes bagefter.
 * Er et andet kald nået længere, røres dets spor ikke. Kundens eget valg
 * overskrives aldrig, og så er svaret falsk: pladserne må hverken stoppes eller
 * genoptages af sig selv. Et valg under en tidligere plan gælder ikke længere,
 * medmindre det er et stop, der stadig venter.
 */
export async function recordEmptySeatStop(
  db: SeatStopDb,
  owner: { userId: string; organizationId: string | null },
  planUuid: string,
  seatUuid: string,
  endsAt: Date,
  confirmed: boolean,
): Promise<boolean> {
  const row = {
    identifier: PREFIX + planUuid,
    value: `${confirmed ? AUTO : AUTO_SENT}:${owner.organizationId ?? owner.userId}`,
    expiresAt: endsAt,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const saved = await db
    .insert(verifications)
    .values({ id: PREFIX + seatUuid, ...row })
    .onConflictDoUpdate({
      target: verifications.id,
      set: row,
      setWhere: or(
        confirmed ? isAuto() : has(AUTO_SENT),
        and(
          ne(verifications.identifier, row.identifier),
          notLike(verifications.value, `${SEATS_ONLY_RESUMING}:%`),
        ),
      ),
    })
    .returning({ id: verifications.id });
  return saved.length > 0;
}

/**
 * Alunta har bekræftet, at det var os, der opsagde pladserne. Datoen er den, den
 * gav ved selve opsigelsen: abonnementet kan være fornyet, siden den blev slået
 * op. Falsk, når kunden har valgt noget andet imens.
 */
export async function confirmEmptySeatStop(
  db: SeatStopDb,
  seatUuid: string,
  endDate: string | null,
): Promise<boolean> {
  const saved = await db
    .update(verifications)
    .set({
      value: become(AUTO),
      expiresAt: endDate ? new Date(endDate) : sql`${verifications.expiresAt}`,
      createdAt: new Date(),
    })
    .where(and(eq(verifications.id, PREFIX + seatUuid), isAuto()))
    .returning({ id: verifications.id });
  if (saved.length > 0) return true;
  await db
    .update(verifications)
    .set({ value: become(SEATS_ONLY) })
    .where(and(eq(verifications.id, PREFIX + seatUuid), has(SEATS_ONLY_SENT)));
  return false;
}

/**
 * Kunden vil beholde pladserne. `before` er tiden lige før genoptagelsen: et
 * nyere stop fra kunden vinder.
 */
export async function recordKeepSeats(
  db: SeatStopDb,
  owner: { userId: string; organizationId: string | null },
  planUuid: string,
  seatUuid: string,
  before: Date,
): Promise<void> {
  const row = {
    identifier: PREFIX + planUuid,
    value: `${KEEP}:${owner.organizationId ?? owner.userId}`,
    expiresAt: NO_END,
    updatedAt: new Date(),
  };
  await db
    .insert(verifications)
    .values({ id: PREFIX + seatUuid, ...row })
    .onConflictDoUpdate({
      target: verifications.id,
      set: row,
      setWhere: or(lt(verifications.updatedAt, before), isAuto()),
    });
}

/** Pladserne er i brug, så kundens valg om at beholde tomme pladser er opfyldt. */
export async function endKeepSeats(
  db: SeatStopDb,
  planUuid: string,
): Promise<void> {
  await db
    .delete(verifications)
    .where(and(eq(verifications.identifier, PREFIX + planUuid), has(KEEP)));
}

/** Så langt kan Aluntas ur og vores være fra hinanden. */
const CLOCK_MS = 60 * 1000;

/**
 * Tidspunkterne for pladsernes opsigelser i Aluntas log. Loggens format er kun
 * kendt fra dokumentationen, så alt uventet kaster: en ukendt type, et andet
 * abonnement, en dato uden tidszone, eller at vores egen opsigelse mangler. Så
 * ved vi ikke, hvem der sidst opsagde pladserne, og de røres ikke.
 */
export function readCancellations(
  seatUuid: string,
  stop: Pick<SeatStop, "stoppedAt">,
  answer: unknown,
): Date[] {
  const log = z
    .object({
      data: z.array(
        z.object({
          type: z.literal("membership_cancelled"),
          created_at: z.string().datetime({ offset: true }),
          membership: z.object({ uuid: z.literal(seatUuid) }),
        }),
      ),
    })
    .safeParse(answer);
  const dates = log.success
    ? log.data.data.map((e) => new Date(e.created_at))
    : [];
  if (!dates.some((d) => d.getTime() >= stop.stoppedAt.getTime() - CLOCK_MS))
    throw new Error("Alunta: opsigelserne kan ikke læses i loggen");
  return dates;
}

/**
 * Er pladserne opsagt igen, efter at Alunta bekræftede vores stop?
 * `cancellations` er tidspunkterne for alle deres opsigelser hos Alunta.
 */
export function stoppedAgain(
  stop: Pick<SeatStop, "stoppedAt">,
  cancellations: readonly Date[],
): boolean {
  return cancellations.some(
    (c) => c.getTime() - stop.stoppedAt.getTime() > CLOCK_MS,
  );
}

/**
 * Er vores stop stadig den seneste opsigelse? Slår op hos Alunta. Kaster, når
 * loggen ikke kan læses: så ved vi det ikke.
 */
export async function isStillOurStop(
  seatUuid: string,
  stop: Pick<SeatStop, "stoppedAt">,
): Promise<boolean> {
  const log = await alunta.events.cancellations(seatUuid);
  return !stoppedAgain(stop, readCancellations(seatUuid, stop, log));
}

/**
 * Sporet af vores stop gælder ikke længere: pladserne løber igen og er i brug,
 * eller en anden har opsagt dem siden. `before` er tiden lige før det opslag,
 * der viste det. Kundens egne valg røres ikke.
 */
export async function clearAutoStop(
  db: SeatStopDb,
  seatUuid: string,
  before: Date,
): Promise<void> {
  await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.id, PREFIX + seatUuid),
        lt(verifications.updatedAt, before),
        isAuto(),
      ),
    );
}

/** Kundens eget, afsluttede stop, også når Alunta ikke har bekræftet vores. */
const customerStop = () =>
  or(
    has(SEATS_ONLY_SENT),
    ...[WITH_PLAN, SEATS_ONLY].flatMap((k) => [has(k), has(k + LATE)]),
  );

/**
 * Et betalt køb har erstattet pladserne, så intet må lade dem løbe igen. Kaldes,
 * før de slås op hos Alunta:
 * - er en genoptagelse ikke begyndt, begynder den ikke (claimAutoResume)
 * - er den i gang, ser den det bagefter og stopper dem igen (finishAutoResume
 *   eller, når kunden selv genoptager, recordKeepSeats)
 * - er den færdig, løber de ved opslaget, og så opsiges de dér
 */
export async function retireSeatStops(
  db: SeatStopDb,
  seatUuids: string[],
): Promise<void> {
  if (seatUuids.length === 0) return;
  const seats = inArray(
    verifications.id,
    seatUuids.map((uuid) => PREFIX + uuid),
  );
  await leaveStopped(db, seats);
  await db
    .update(verifications)
    .set({ updatedAt: new Date() })
    .where(and(seats, customerStop()));
}

/**
 * Sig til, før vi genoptager pladser, vi selv stoppede. Falsk, når sporet ikke
 * længere er vores eller aldrig blev bekræftet: så har en anden stoppet dem,
 * eller de løber allerede.
 */
export async function claimAutoResume(
  db: SeatStopDb,
  seatUuid: string,
): Promise<boolean> {
  const claimed = await db
    .update(verifications)
    .set({ value: become(AUTO_RESUMING), updatedAt: new Date() })
    .where(and(eq(verifications.id, PREFIX + seatUuid), isConfirmedAuto()))
    .returning({ id: verifications.id });
  return claimed.length > 0;
}

/**
 * Pladserne løber igen. Sandt, når kunden stoppede dem imens; så skal de stoppes
 * igen. Sletning og læsning er delt: et stop bagefter ser pladserne løbe hos
 * Alunta og opsiger dem selv.
 */
export async function finishAutoResume(
  db: SeatStopDb & Pick<typeof DbHandle, "query">,
  planUuid: string,
  seatUuid: string,
): Promise<boolean> {
  const ours = await db
    .delete(verifications)
    .where(and(eq(verifications.id, PREFIX + seatUuid), isAuto()))
    .returning({ id: verifications.id });
  return ours.length === 0 && stoppedByCustomer(db, planUuid, seatUuid);
}

/** Er det kunden selv, der senest har stoppet pladserne? */
export async function stoppedByCustomer(
  db: Pick<typeof DbHandle, "query">,
  planUuid: string,
  seatUuid: string,
): Promise<boolean> {
  const stop = (await loadSeatStops(db, planUuid)).get(seatUuid);
  return !!stop && !stop.auto && !stop.keep;
}

/**
 * Genoptagelsen kan ikke længere lande. Sporet er igen et almindeligt stop.
 * `endDate` er slutdatoen, som Alunta har den nu. Sandt, når kundens stop kom
 * for sent til at undgå en fornyelse.
 */
export async function settleAutoResume(
  db: SeatStopDb & Pick<typeof DbHandle, "query">,
  seatUuid: string,
  endDate: string | null,
): Promise<boolean> {
  const id = eq(verifications.id, PREFIX + seatUuid);
  await db
    .update(verifications)
    .set({ value: become(AUTO) })
    .where(and(id, has(AUTO_RESUMING)));
  const [pending] = await loadPendingStops(db, [seatUuid]);
  if (!pending) return false;
  const late = renewedSince(pending.endsAt, endDate);
  await db
    .update(verifications)
    .set({
      value: become(late ? SEATS_ONLY + LATE : SEATS_ONLY),
      expiresAt: endDate ? new Date(endDate) : pending.endsAt,
    })
    .where(and(id, has(SEATS_ONLY_RESUMING)));
  return late;
}

/** Kundens stop, der først er gennemført, når vores genoptagelse er slut. */
export interface PendingStop {
  seatUuid: string;
  /** Hvornår genoptagelsen blev sendt. */
  since: Date;
  /** Slutdatoen, pladserne havde, da kunden stoppede dem. */
  endsAt: Date;
}

/** Alle ventende stop, uanset plan, eller kun dem for `seatUuids`. */
export async function loadPendingStops(
  db: Pick<typeof DbHandle, "query">,
  seatUuids?: string[],
): Promise<PendingStop[]> {
  if (seatUuids?.length === 0) return [];
  const rows = await db.query.verifications.findMany({
    where: and(
      seatUuids
        ? inArray(
            verifications.id,
            seatUuids.map((uuid) => PREFIX + uuid),
          )
        : like(verifications.identifier, `${PREFIX}%`),
      has(SEATS_ONLY_RESUMING),
    ),
  });
  return rows.map((r) => ({
    seatUuid: r.id.slice(PREFIX.length),
    since: r.updatedAt,
    endsAt: endOf(r),
  }));
}

/** Har kunden senest valgt at beholde pladserne? Uanset plan. */
export async function wantsToKeep(
  db: Pick<typeof DbHandle, "query">,
  seatUuid: string,
): Promise<boolean> {
  const row = await db.query.verifications.findFirst({
    where: and(eq(verifications.id, PREFIX + seatUuid), has(KEEP)),
  });
  return !!row;
}

/**
 * Tomme pladser, vi stoppede, fortsætter ikke længere af sig selv. Kaldes, når
 * kunden genaktiverer planen og har fået at vide, at pladserne ikke følger med.
 * "Behold pladserne" kan stadig genoptage dem.
 */
export async function leaveEmptySeatsStopped(
  db: SeatStopDb,
  planUuid: string,
): Promise<void> {
  await leaveStopped(db, eq(verifications.identifier, PREFIX + planUuid));
}

async function leaveStopped(db: SeatStopDb, rows: SQL): Promise<void> {
  // I den rækkefølge: en bekræftelse eller en genoptagelse, der begynder
  // imellem, kommer med i den næste.
  await db
    .update(verifications)
    .set({ value: become(SEATS_ONLY_SENT) })
    .where(and(rows, has(AUTO_SENT)));
  await db
    .update(verifications)
    .set({ value: become(SEATS_ONLY) })
    .where(and(rows, has(AUTO)));
  await db
    .update(verifications)
    .set({
      value: become(SEATS_ONLY_RESUMING),
      expiresAt: sql`${verifications.expiresAt} + ${`${PENDING_DAYS} days`}::interval`,
    })
    .where(and(rows, has(AUTO_RESUMING)));
}

/**
 * Pladserne løber igen, så sporet gælder ikke længere. `before` er tiden lige
 * før det kald, der viste det: et nyere spor hører til en senere opsigelse og
 * bliver stående. Det gør valget om at beholde pladserne også.
 */
export async function clearSeatStop(
  db: SeatStopDb,
  seatUuid: string,
  before: Date,
): Promise<void> {
  await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.id, PREFIX + seatUuid),
        lt(verifications.updatedAt, before),
        notLike(verifications.value, `${KEEP}:%`),
      ),
    );
}

/**
 * Alunta har sendt besked om, at pladserne er genoptaget, og de løb ved opslaget
 * lige efter `before`. Har vi selv stoppet dem inden for den seneste time, kan
 * opsigelsen være på vej uden at kunne ses endnu. Så bliver sporet stående;
 * ellers kunne pladserne ikke fortsætte, når de bruges.
 */
export async function clearResumedSeatStop(
  db: SeatStopDb,
  seatUuid: string,
  before: Date,
): Promise<void> {
  const settled = new Date(before.getTime() - UNSETTLED_MS);
  await clearSeatStop(db, seatUuid, settled);
  await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.id, PREFIX + seatUuid),
        lt(verifications.updatedAt, before),
        customerStop(),
      ),
    );
}

export async function loadSeatStops(
  db: Pick<typeof DbHandle, "query">,
  planUuid: string | null,
): Promise<SeatStops> {
  if (!planUuid) return new Map();
  const rows = await db.query.verifications.findMany({
    where: eq(verifications.identifier, PREFIX + planUuid),
  });
  return new Map(
    rows.map((r) => {
      const kind = r.value.split(":")[0];
      return [
        r.id.slice(PREFIX.length),
        {
          withPlan: kind === WITH_PLAN || kind === WITH_PLAN + LATE,
          auto: [AUTO_SENT, AUTO, AUTO_RESUMING].includes(kind),
          confirmed: kind !== AUTO_SENT && kind !== SEATS_ONLY_SENT,
          resuming: kind === AUTO_RESUMING || kind === SEATS_ONLY_RESUMING,
          keep: kind === KEEP,
          late: kind.endsWith(LATE),
          endsAt: endOf(r),
          savedAt: r.updatedAt,
          stoppedAt: r.createdAt,
        },
      ];
    }),
  );
}
