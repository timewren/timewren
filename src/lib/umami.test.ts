import { afterEach, expect, it, vi } from "vitest";
import {
  getAggregateStats,
  getRealtimeVisitors,
  getTopPages,
  getTrafficSources,
  getVisitorsBetween,
  getVisitorTimeseries,
  umamiSitesFor,
} from "./umami";

vi.mock("./umami-site", () => ({
  websiteIds: { timetrack: "a", timewren: "b" },
}));
const mock = vi.fn();
function setup() {
  vi.stubEnv("UMAMI_API_URL", "https://stats.example/api/");
  vi.stubEnv("UMAMI_API_TOKEN", "test-token");
  vi.stubGlobal("fetch", mock);
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  mock.mockReset();
});
it("requires credentials and isolates brands", () => {
  setup();
  expect(umamiSitesFor("timewren")).toEqual(["b"]);
  expect(umamiSitesFor(null)).toEqual(["a", "b"]);
  vi.stubEnv("UMAMI_API_TOKEN", "");
  vi.stubEnv("UMAMI_API_PASSWORD", "");
  expect(umamiSitesFor("timetrack")).toEqual([]);
});
it("combines v2 and v3 totals before calculating rates", async () => {
  setup();
  mock
    .mockResolvedValueOnce(
      Response.json({
        visitors: { value: 2 },
        visits: { value: 2 },
        pageviews: { value: 4 },
        totaltime: { value: 100 },
        bounces: { value: 1 },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        visitors: 5,
        visits: 8,
        pageviews: 14,
        totaltime: 300,
        bounces: 2,
      }),
    );
  expect(await getAggregateStats(["a", "b"], "7d")).toEqual({
    visitors: 7,
    visits: 10,
    pageviews: 18,
    bounceRate: 30,
    visitDuration: 40,
  });
  expect(mock.mock.calls[0][1].headers.Authorization).toBe("Bearer test-token");
});
it("joins series by timestamp and sums visitors across sites", async () => {
  setup();
  mock
    .mockResolvedValueOnce(
      Response.json({ sessions: [{ x: "2026-01-02", y: 2 }], pageviews: [] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        sessions: [
          { x: "2026-01-01", y: 1 },
          { x: "2026-01-02", y: 5 },
        ],
        pageviews: [],
      }),
    );
  expect(await getVisitorTimeseries(["a", "b"], "30d")).toEqual([
    { date: "2026-01-01", visitors: 1 },
    { date: "2026-01-02", visitors: 7 },
  ]);
});
it("sums visitors, not page views, over the sites in the exact period", async () => {
  setup();
  const site = (visitors: number) =>
    Response.json({
      visitors,
      visits: 20,
      pageviews: 30,
      totaltime: 0,
      bounces: 0,
    });
  mock.mockResolvedValueOnce(site(4)).mockResolvedValueOnce(site(5));
  const from = new Date("2026-10-31T23:00:00Z");
  const to = new Date("2026-11-30T23:00:00Z");
  expect(await getVisitorsBetween(["a", "b"], from, to)).toBe(9);
  for (const [url] of mock.mock.calls) {
    expect(url.searchParams.get("startAt")).toBe(String(from.getTime()));
    // Umami includes endAt; `to` is the first instant outside the period
    expect(url.searchParams.get("endAt")).toBe(String(to.getTime() - 1));
  }
  expect(mock).toHaveBeenCalledTimes(2);
});
it("uses the v2 url dimension when path is unsupported", async () => {
  setup();
  mock
    .mockResolvedValueOnce(new Response(null, { status: 400 }))
    .mockResolvedValueOnce(Response.json([{ x: "/pricing", y: 3 }]));
  expect(await getTopPages(["a"], "day", 10)).toEqual([
    { page: "/pricing", visitors: 3 },
  ]);
  expect(String(mock.mock.calls[1][0])).toContain("type=url");
});
it("groups private pages", async () => {
  setup();
  const id = "Ab1".repeat(11);
  mock.mockResolvedValueOnce(
    Response.json([
      { x: `/portal/t/${id}`, y: 9 },
      { x: `/Portal/T/${id}a?x=1`, y: 1 },
      { x: "/portal/t/abcdef", y: 1 },
      { x: `/portal/timeseddel/${id}`, y: 5 },
      { x: `/r/${id}`, y: 4 },
      { x: `/rapport/${id}`, y: 2 },
      { x: `/portal%2Ft%2F${id}`, y: 1 },
      { x: "/portal/jens-hansen", y: 1 },
      { x: "/Portal/jens/hansen", y: 2 },
      { x: "/invite/jens", y: 1 },
      { x: "/priser?plan=solo", y: 8 },
      { x: "/blog/freelancer-timepris-2026", y: 6 },
      { x: "/", y: 20 },
    ]),
  );
  expect(await getTopPages(["a"], "all", 10)).toEqual([
    { page: "/", visitors: 20 },
    { page: "/portal/t/*", visitors: 11 },
    { page: "/priser", visitors: 8 },
    { page: "/blog/freelancer-timepris-2026", visitors: 6 },
    { page: "/portal/timeseddel/*", visitors: 5 },
    { page: "/r/*", visitors: 4 },
    { page: "/*", visitors: 3 },
    { page: "/portal/*", visitors: 3 },
    { page: "/invite/*", visitors: 1 },
  ]);
});
it("groups referring pages by domain", async () => {
  setup();
  mock.mockResolvedValueOnce(
    Response.json([
      { x: "https://timetrack.dk/portal/t/abc", y: 2 },
      { x: "timetrack.dk/r/abc?x=1", y: 1 },
      { x: "timetrack.dk\\r\\abc", y: 1 },
      { x: "timetrack.dk%2Fr%2Fabc", y: 1 },
      { x: "google.com", y: 5 },
      { x: null, y: 4 },
    ]),
  );
  expect(await getTrafficSources(["a"], "all", 10)).toEqual([
    { source: "google.com", visitors: 5 },
    { source: "Direkte", visitors: 4 },
    { source: "timetrack.dk", visitors: 3 },
    { source: "*", visitors: 2 },
  ]);
});
it("shares one login and sends its bearer token to each website", async () => {
  setup();
  vi.stubEnv("UMAMI_API_TOKEN", "");
  vi.stubEnv("UMAMI_API_USERNAME", "user");
  vi.stubEnv("UMAMI_API_PASSWORD", "test");
  mock
    .mockResolvedValueOnce(Response.json({ token: "login-token" }))
    .mockResolvedValueOnce(Response.json([{ x: 3 }]))
    .mockResolvedValueOnce(Response.json({ visitors: 4 }));
  expect(await getRealtimeVisitors(["a", "b"])).toBe(7);
  expect(String(mock.mock.calls[0][0])).toBe(
    "https://stats.example/api/auth/login",
  );
  expect(mock.mock.calls[2][1].headers.Authorization).toBe(
    "Bearer login-token",
  );
});
it.each([
  ["2026-08-31", "6mo", "2026-02-28"],
  ["2024-08-31", "6mo", "2024-02-29"],
  ["2024-02-29", "12mo", "2023-02-28"],
])("clamps %s minus %s to %s", async (end, range, start) => {
  setup();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(`${end}T14:15:16Z`));
    mock.mockResolvedValueOnce(Response.json([]));
    await getTopPages(["a"], range, 10);
    expect(mock.mock.calls[0][0].searchParams.get("startAt")).toBe(
      String(Date.parse(`${start}T14:15:16Z`)),
    );
  } finally {
    vi.useRealTimers();
  }
});
