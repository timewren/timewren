import { readFile } from "node:fs/promises";
import path from "node:path";
import { desc, eq, sql } from "drizzle-orm";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { cronJobLogs } from "@/lib/db/schema";
import { sendAdminDiscordEmbed } from "@/lib/notifications/admin";
import { appUrlEnv } from "@/lib/runtime-env";

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

const DAY_MS = 24 * 60 * 60_000;
/** 30 days of hourly runs. If ahead for longer, the notice understates the age. */
const MAX_RUNS = 30 * 24;

interface AheadState {
  /** First run that saw the database ahead of this image. */
  since: Date;
  /** Latest run that posted the "ahead" notice in this period. */
  lastNoticeAt: Date | null;
}

/**
 * How long the database has been ahead, read from this job's own runs in
 * cron_job_logs. `created_at` in drizzle.__drizzle_migrations cannot tell: it
 * holds the journal's `when`, not the time the migration was applied.
 */
async function readAheadState(expected: number, now: Date) {
  const runs = await db
    .select({
      startedAt: cronJobLogs.startedAt,
      metadata: cronJobLogs.metadata,
    })
    .from(cronJobLogs)
    .where(eq(cronJobLogs.jobName, "migration-drift"))
    .orderBy(desc(cronJobLogs.startedAt))
    .limit(MAX_RUNS);

  const state: AheadState = { since: now, lastNoticeAt: null };
  for (const run of runs) {
    const seen = run.metadata as {
      expected?: number;
      applied?: number;
      queryError?: string | null;
      aheadNoticeSent?: boolean;
    } | null;
    // This run, a crashed run or a failed query says nothing about the state.
    if (
      typeof seen?.applied !== "number" ||
      typeof seen.expected !== "number" ||
      seen.queryError
    ) {
      continue;
    }
    // The period began after the last run where the database was not ahead. The
    // second check covers a deploy and a new beta migration between two runs.
    if (seen.applied <= seen.expected || seen.applied <= expected) break;
    state.since = run.startedAt;
    if (seen.aheadNoticeSent) state.lastNoticeAt ??= run.startedAt;
  }
  return state;
}

/**
 * Detects silent schema drift: compares the migrations bundled with the
 * running image (drizzle/meta/_journal.json) against the migrations actually
 * applied in the database (drizzle.__drizzle_migrations).
 *
 * Background: on 2026-08-07 a boot migration failed silently ("App will start
 * anyway"), leaving prod one migration behind the code for a week — every
 * organizations query failed and the nav collapsed for all customers.
 * This job alerts Discord (hourly, until resolved) if that ever recurs.
 *
 * The opposite, a database AHEAD of the image, is normal between the beta
 * migration and the deploy (docs/RELEASING.md). It is only logged for the first
 * 24 hours; after that a calm notice is posted at most once every 24 hours.
 *
 * Schedule: Hourly (configured externally)
 */
export const GET = withCronLogging("migration-drift", async (_request) => {
  const journalPath = path.join(
    process.cwd(),
    "drizzle",
    "meta",
    "_journal.json",
  );
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
    entries: JournalEntry[];
  };
  const expected = journal.entries.length;

  let applied = 0;
  let queryError: string | null = null;
  try {
    const [row] = await db.execute(
      sql`select count(*)::int as applied from drizzle.__drizzle_migrations`,
    );
    applied = Number((row as { applied?: number })?.applied ?? 0);
  } catch (err) {
    queryError = err instanceof Error ? err.message : String(err);
  }

  // Bevidst antal-baseret (ikke hash-baseret): migrationsfiler kan retroaktivt
  // gøres idempotente (fx 0082 → IF NOT EXISTS efter incidentet 14/8), hvilket
  // ændrer fil-hashen uden at DB'en er forkert. Drizzles egen migrator
  // sammenligner heller ikke hashes for allerede-anvendte migrationer.
  const drift = expected - applied;
  const missing =
    drift > 0 ? journal.entries.slice(applied).map((e) => e.tag) : [];

  const ahead = drift < 0 && !queryError;
  let aheadSince: Date | null = null;
  let noticeDue = false;
  if (ahead) {
    const now = new Date();
    try {
      const state = await readAheadState(expected, now);
      aheadSince = state.since;
      noticeDue =
        now.getTime() - state.since.getTime() >= DAY_MS &&
        (!state.lastNoticeAt ||
          now.getTime() - state.lastNoticeAt.getTime() >= DAY_MS);
    } catch (logError) {
      console.error(
        "[Migration Drift] Kunne ikke læse cron-loggen, så alderen er ukendt:",
        logError,
      );
    }
    console.warn(
      `[Migration Drift] DB er foran koden: ${applied} anvendte migrationer mod ${expected} i imaget (siden ${aheadSince?.toISOString() ?? "ukendt"})`,
    );
  }

  let aheadNoticeSent = false;
  if (queryError || drift > 0 || noticeDue) {
    // Env-fallback FØRST: under et reelt drift-incident kan DB'en selv være
    // problemet, og alarmen skal kunne sendes selv når settings-opslaget fejler.
    let webhookUrl = process.env.ADMIN_DISCORD_WEBHOOK_URL;
    try {
      const settings = await db.query.adminSettings.findMany();
      webhookUrl =
        settings.find((s) => s.id === "discord_webhook_url")?.value ||
        webhookUrl;
    } catch (settingsError) {
      console.error(
        "[Migration Drift] Kunne ikke læse admin-settings — bruger env-webhook:",
        settingsError,
      );
    }

    let detail: string;
    if (queryError) {
      detail = `Kunne ikke læse \`drizzle.__drizzle_migrations\`: ${queryError}`;
    } else if (ahead) {
      const hours = Math.floor(
        (Date.now() - (aheadSince as Date).getTime()) / 3_600_000,
      );
      detail = `Databasen har nyere migrationer end den kørende version: ${applied} anvendte mod ${expected} i imaget, i mindst ${hours} timer.`;
    } else {
      detail = `DB er BAGUD: ${applied}/${expected} migrationer. Mangler:\n${missing
        .map((t) => `- \`${t}\``)
        .join("\n")}`;
    }

    if (!ahead) console.error(`[Migration Drift] DRIFT DETECTED: ${detail}`);

    if (webhookUrl) {
      try {
        await sendAdminDiscordEmbed({
          webhookUrl,
          title: ahead
            ? "Databasen er foran den kørende version"
            : "🚨 Schema-drift mellem kode og database",
          description: [
            `**Miljø:** ${appUrlEnv() || "ukendt"}`,
            detail,
            ahead
              ? "\nDet er forventet mellem beta-migrationen og deployet, men det har varet længere end normalt. Mangler der et deploy, eller kører en gammel container stadig?"
              : "\nKørende kode kan SELECT'e kolonner der ikke findes → fejl for alle brugere (jf. incident 2026-08-14). Tjek boot-loggen for den fejlede migration.",
          ].join("\n"),
          color: ahead ? 0x3b82f6 : 0xef4444,
          timestamp: new Date().toISOString(),
        });
        aheadNoticeSent = ahead;
      } catch (webhookError) {
        console.error(
          "[Migration Drift] Discord-alarm fejlede — drift er stadig logget:",
          webhookError,
        );
      }
    } else {
      console.error(
        "[Migration Drift] Ingen Discord-webhook konfigureret — drift kun logget",
      );
    }
  } else if (!ahead) {
    console.warn(
      `[Migration Drift] OK: ${applied}/${expected} migrationer anvendt`,
    );
  }

  const healthy = drift === 0 && !queryError;
  return {
    itemsProcessed: 1,
    itemsSucceeded: healthy ? 1 : 0,
    itemsFailed: healthy ? 0 : 1,
    metadata: {
      expected,
      applied,
      drift,
      missing,
      queryError,
      ...(ahead && {
        aheadSince: aheadSince?.toISOString() ?? null,
        aheadNoticeSent,
      }),
    },
  };
});
