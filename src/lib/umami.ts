import { z } from "zod";
import type { BrandKey } from "@/lib/brands/registry";
import { READABLE_PATH } from "@/lib/google-ads-page";
import { websiteIds } from "@/lib/umami-site";

export function umamiSitesFor(brand: BrandKey | null) {
  if (
    !process.env.UMAMI_API_URL ||
    !(
      process.env.UMAMI_API_TOKEN ||
      (process.env.UMAMI_API_USERNAME && process.env.UMAMI_API_PASSWORD)
    )
  )
    return [];
  return [
    ...new Set(
      (brand ? [websiteIds[brand]] : Object.values(websiteIds)).filter(
        (id): id is string => Boolean(id),
      ),
    ),
  ];
}
export function isUmamiConfigured() {
  return umamiSitesFor(null).length > 0;
}

let session:
  | { base: string; username: string; expires: number; token: Promise<string> }
  | undefined;
async function authenticate(base: string) {
  if (process.env.UMAMI_API_TOKEN) return process.env.UMAMI_API_TOKEN;
  const username = process.env.UMAMI_API_USERNAME;
  const password = process.env.UMAMI_API_PASSWORD;
  if (!username || !password) throw new Error("Missing Umami credentials");
  if (
    session?.base === base &&
    session.username === username &&
    session.expires > Date.now()
  )
    return session.token;
  const token = fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  }).then(async (response) => {
    if (!response.ok) throw new Error("Umami login failed");
    return z.object({ token: z.string().min(1) }).parse(await response.json())
      .token;
  });
  session = { base, username, expires: Date.now() + 3600000, token };
  try {
    return await token;
  } catch (error) {
    if (session?.token === token) session = undefined;
    throw error;
  }
}

async function query<T>(
  ids: string[],
  path: string,
  schema: z.ZodType<T>,
  params: Record<string, string> = {},
) {
  const root = process.env.UMAMI_API_URL?.replace(/\/+$/, "");
  if (!root) throw new Error("Missing Umami API URL");
  const base = root.endsWith("/api") ? root : `${root}/api`;
  const token = await authenticate(base);
  return Promise.all(
    ids.map(async (id) => {
      const url = new URL(`${base}/websites/${encodeURIComponent(id)}/${path}`);
      url.search = new URLSearchParams(params).toString();
      const request = (bearer: string) =>
        fetch(url, {
          headers: { Authorization: `Bearer ${bearer}` },
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
        });
      let response = await request(token);
      if (response.status === 401 && !process.env.UMAMI_API_TOKEN) {
        if (session && (await session.token) === token) session = undefined;
        response = await request(await authenticate(base));
      }
      // Umami 2 calls the page dimension "url", Umami 3 calls it "path".
      if (response.status === 400 && params.type === "path") {
        url.searchParams.set("type", "url");
        response = await request(await authenticate(base));
      }
      if (!response.ok)
        throw new Error(`Umami ${path} failed (${response.status})`);
      return schema.parse(await response.json());
    }),
  );
}

function period(range: string) {
  const end = new Date();
  const start = new Date(end);
  if (range === "all") start.setTime(1);
  else if (range === "6mo" || range === "12mo") {
    // Day zero of the following month is the target month's last day.
    start.setUTCMonth(end.getUTCMonth() - Number.parseInt(range, 10) + 1, 0);
    start.setUTCDate(Math.min(end.getUTCDate(), start.getUTCDate()));
  } else
    start.setUTCDate(
      end.getUTCDate() - (range === "day" ? 1 : Number.parseInt(range, 10)),
    );
  return { startAt: String(start.getTime()), endAt: String(end.getTime()) };
}

const count = z.coerce.number();
const active = z.union([
  z.object({ visitors: count }).transform((r) => r.visitors),
  z.array(z.object({ x: count })).transform((rows) => rows[0]?.x ?? 0),
]);
export async function getRealtimeVisitors(ids: string[]) {
  return (await query(ids, "active", active)).reduce((sum, n) => sum + n, 0);
}

const metric = z.union([
  z.object({ value: count }).transform((r) => r.value),
  count,
]);
const stats = z.object({
  visits: metric,
  visitors: metric,
  pageviews: metric,
  bounces: metric,
  totaltime: metric,
});
export async function getAggregateStats(ids: string[], range: string) {
  const rows = await query(ids, "stats", stats, period(range));
  const total = (key: keyof z.infer<typeof stats>) =>
    rows.reduce((sum, r) => sum + r[key], 0);
  const visits = total("visits");
  return {
    visits,
    visitors: total("visitors"),
    pageviews: total("pageviews"),
    bounceRate: visits ? Math.round((100 * total("bounces")) / visits) : 0,
    visitDuration: visits ? Math.round(total("totaltime") / visits) : 0,
  };
}

/** Unique visitors in an exact period, summed over the sites. */
export async function getVisitorsBetween(ids: string[], from: Date, to: Date) {
  const rows = await query(ids, "stats", stats, {
    startAt: String(from.getTime()),
    endAt: String(to.getTime() - 1),
  });
  return rows.reduce((sum, r) => sum + r.visitors, 0);
}

const points = z.array(z.object({ x: z.string().nullable(), y: count }));
function combine(rows: z.infer<typeof points>[]) {
  const sums = new Map<string, number>();
  for (const { x, y } of rows.flat())
    sums.set(x ?? "", (sums.get(x ?? "") ?? 0) + y);
  return [...sums];
}

export async function getVisitorTimeseries(ids: string[], range: string) {
  const series = await query(ids, "pageviews", z.object({ sessions: points }), {
    ...period(range),
    unit: range === "day" ? "hour" : "day",
    timezone: "Europe/Copenhagen",
  });
  return combine(series.map((r) => r.sessions))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, visitors]) => ({ date, visitors }));
}

/** Areas that are one row each, whatever comes after them. */
const PRIVATE_AREA =
  /^\/(portal\/t|portal\/timeseddel|portal|r|auth|login|invite|admin|dashboard|api)\/./i;

/**
 * A page address as the admin sees it. Private pages are grouped under one
 * name.
 */
function shownPage(page: string): string {
  const path = page.split(/[?#]/, 1)[0];
  const area = PRIVATE_AREA.exec(path);
  if (area) return `/${area[1].toLowerCase()}/*`;
  return READABLE_PATH.test(path) ? path : "/*";
}

/** Referring pages are grouped by domain. */
function shownSource(source: string): string {
  const domain = source
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split(/[/?#]/, 1)[0];
  return !domain || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(domain)
    ? domain
    : "*";
}

async function breakdown(
  ids: string[],
  range: string,
  type: string,
  limit: number,
  shown = (name: string) => name,
) {
  const rows = await query(ids, "metrics", points, {
    ...period(range),
    type,
    // More than we show: rows are grouped below.
    limit: "500",
  });
  return combine(
    rows.map((site) => site.map(({ x, y }) => ({ x: shown(x ?? ""), y }))),
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}
export async function getTopPages(ids: string[], range: string, limit: number) {
  return (await breakdown(ids, range, "path", limit, shownPage)).map(
    ([page, visitors]) => ({ page, visitors }),
  );
}
export async function getTrafficSources(
  ids: string[],
  range: string,
  limit: number,
) {
  return (await breakdown(ids, range, "referrer", limit, shownSource)).map(
    ([source, visitors]) => ({ source: source || "Direkte", visitors }),
  );
}
export async function getDeviceBreakdown(
  ids: string[],
  range: string,
  dimension: "device" | "browser" | "os",
) {
  return (await breakdown(ids, range, dimension, 10)).map(
    ([name, visitors]) => ({ name: name || "Ukendt", visitors }),
  );
}
export async function getCountryBreakdown(
  ids: string[],
  range: string,
  limit: number,
) {
  return (await breakdown(ids, range, "country", limit)).map(
    ([country, visitors]) => ({ country: country || "Ukendt", visitors }),
  );
}
