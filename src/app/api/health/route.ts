import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createProbe } from "@/lib/health/probe";
import {
  isCronFresh,
  summarizeCron,
  summarizeRealtime,
} from "@/lib/health/summary";
import { SERVER_VERSION } from "@/lib/version/server-version";

export const dynamic = "force-dynamic";

/** `?detail=1` kræver CRON_SECRET — detaljen koster et DB-opslag. */
function isAuthorizedForDetail(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization");
  if (!secret || !header) return false;
  const expected = `Bearer ${secret}`;
  return (
    header.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected))
  );
}

const probeDatabase = createProbe(async () => {
  const { db } = await import("@/lib/db");
  await db.execute("SELECT 1");
});

const probeSchema = createProbe(async () => {
  const [{ db }, { checkSchema }] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/health/schema"),
  ]);
  return checkSchema(db);
});

// Endpointet er offentligt: ét opslag i minuttet rækker.
const probeLastCronRun = createProbe(async () => {
  const [{ db }, { queryLastCronRun }] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/stability/queries"),
  ]);
  return queryLastCronRun(db);
}, 60_000);

const probeCronDetail = createProbe(async () => {
  const [{ db }, { queryCronLastRuns }] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/stability/queries"),
  ]);
  return queryCronLastRuns(db);
});

export async function GET(request: Request) {
  const checks: Record<string, { status: string }> = {};

  // Samtidigt, så en udtømt pool koster én tidsgrænse og ikke to.
  const [database, schema, lastCronRun] = await Promise.allSettled([
    probeDatabase(),
    probeSchema(),
    probeLastCronRun(),
  ]);

  // Check database connection — never expose error details publicly
  if (database.status === "fulfilled") {
    checks.database = { status: "ok" };
  } else {
    console.error("[Health] Database check failed:", database.reason);
    checks.database = { status: "error" };
  }

  // Er databasen bagud i forhold til koden (en fejlet migration), må den nye
  // version ikke meldes sund: så beholder orkestratoren den gamle container.
  if (checks.database.status === "ok") {
    if (schema.status === "fulfilled") {
      checks.schema = { status: schema.value };
    } else {
      console.error("[Health] Schema check failed:", schema.reason);
      checks.schema = { status: "error" };
    }
  }

  // Check auth module
  try {
    const { auth } = await import("@/lib/auth");
    checks.auth = { status: auth ? "ok" : "error" };
  } catch (error) {
    console.error("[Health] Auth check failed:", error);
    checks.auth = { status: "error" };
  }

  // Signeringshemmelighed: tokens kan ikke signeres uden (#1013). Kun
  // tilstedeværelse, aldrig værdien.
  checks.signing_secret = {
    status: process.env.BETTER_AUTH_SECRET ? "ok" : "error",
  };

  // Realtime: kun processens hukommelse (intet netværkskald). "degraded"
  // fælder IKKE health-checket — polling er reserven, og en container-
  // genstart pga. Valkey ville gøre ondt værre. Stabilitetsvagten alarmerer.
  const now = new Date();
  let realtime: ReturnType<typeof summarizeRealtime> | { status: "error" };
  try {
    const { getRealtimeStatus } = await import("@/lib/realtime");
    realtime = summarizeRealtime(getRealtimeStatus(), now);
  } catch (error) {
    console.error("[Health] Realtime check failed:", error);
    realtime = { status: "error" };
  }

  // Cron: fælder IKKE health-checket — en genstart af appen hjælper ikke på
  // en død cron-sidecar, og en ny installation har ingen kørsler endnu.
  if (lastCronRun.status === "rejected") {
    console.error("[Health] Cron check failed:", lastCronRun.reason);
  }
  const cron = {
    status:
      lastCronRun.status === "fulfilled" && isCronFresh(lastCronRun.value, now)
        ? "ok"
        : "error",
  };

  const hasErrors = Object.values(checks).some(
    (c) => c.status === "error" || c.status === "behind",
  );

  let detail: Record<string, unknown> | undefined;
  const url = new URL(request.url);
  if (url.searchParams.has("detail") && isAuthorizedForDetail(request)) {
    try {
      const sched = await import("@/lib/cron/expected-schedule");
      detail = {
        cron: summarizeCron(
          await probeCronDetail(),
          sched.EXPECTED_INTERVAL_MINUTES,
          now,
        ),
      };
    } catch (error) {
      console.error("[Health] Detail check failed:", error);
      detail = { cron: { status: "error" } };
    }
  }

  return NextResponse.json(
    {
      status: hasErrors ? "unhealthy" : "healthy",
      timestamp: now.toISOString(),
      service: "timetrack",
      // Samme værdi som /api/version, så én forespørgsel viser både hvilken
      // version der svarer, og om den er sund (scripts/release/verify.mjs).
      version: SERVER_VERSION,
      checks: { ...checks, realtime, cron },
      ...(detail ? { detail } : {}),
    },
    { status: hasErrors ? 503 : 200 },
  );
}
