import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execute = vi.fn();
const queryLastCronRun = vi.fn();
const queryCronLastRuns = vi.fn();
const queryLastWatchAttempt = vi.fn();
const checkSchema = vi.fn();

vi.mock("@/lib/db", () => ({ db: { execute } }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/health/schema", () => ({ checkSchema }));
vi.mock("@/lib/version/server-version", () => ({
  SERVER_VERSION: "0.41.0-abc1234",
}));
vi.mock("@/lib/stability/queries", () => ({
  queryLastCronRun,
  queryCronLastRuns,
  queryLastWatchAttempt,
}));
vi.mock("@/lib/realtime", () => ({
  getRealtimeStatus: () => ({
    enabled: false,
    configured: false,
    subscribed: false,
    lastMessageAt: null,
    lastPublishAt: null,
  }),
}));

const NOW = new Date("2026-12-22T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const never = () => new Promise<never>(() => {});

// Ruten holder prober på modulniveau, så hver test får sit eget modul.
async function loadRoutes() {
  vi.resetModules();
  const health = await import("./route");
  const watch = await import("./watch/route");
  return { health: health.GET, watch: watch.GET };
}

const request = (query = "", secret?: string) =>
  new Request(`http://localhost/api/health${query}`, {
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });

/** Starter kaldet, spoler tiden frem og venter på svaret. */
async function settle(ms: number, pending: Promise<Response>) {
  await vi.advanceTimersByTimeAsync(ms);
  const res = await pending;
  return { status: res.status, body: await res.json() };
}

describe("/api/health", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret");
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.spyOn(console, "error").mockImplementation(() => {});
    execute.mockReset().mockResolvedValue([]);
    checkSchema.mockReset().mockResolvedValue("ok");
    queryLastCronRun.mockReset().mockResolvedValue(minutesAgo(1));
    queryCronLastRuns.mockReset().mockResolvedValue([]);
    queryLastWatchAttempt.mockReset().mockResolvedValue(minutesAgo(1));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is healthy when the database answers and cron is running", async () => {
    const { health } = await loadRoutes();
    const res = await settle(0, health(request()));
    expect(res.status).toBe(200);
    expect(res.body.checks.database).toEqual({ status: "ok" });
    expect(res.body.checks.cron).toEqual({ status: "ok" });
  });

  it("reports the running version, so a deploy can be verified", async () => {
    const { health } = await loadRoutes();
    const res = await settle(0, health(request()));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "healthy",
      version: "0.41.0-abc1234",
    });
  });

  it("answers 503 after 3 seconds when the schema check hangs", async () => {
    checkSchema.mockImplementation(never);
    const { health } = await loadRoutes();
    const res = await settle(3_000, health(request()));
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toEqual({ status: "ok" });
    expect(res.body.checks.schema).toEqual({ status: "error" });
  });

  it("answers 503 after 3 seconds when the database query hangs", async () => {
    execute.mockImplementation(never);
    queryLastCronRun.mockImplementation(never);
    const { health } = await loadRoutes();
    const res = await settle(3_000, health(request()));
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toEqual({ status: "error" });
    expect(res.body.checks.cron).toEqual({ status: "error" });
  });

  it("does not queue a new query while one is still waiting", async () => {
    execute.mockImplementation(never);
    const { health } = await loadRoutes();
    await settle(3_000, health(request()));
    await settle(3_000, health(request()));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("starts a new query when the old one has hung for 30 seconds", async () => {
    execute.mockImplementationOnce(never);
    const { health } = await loadRoutes();
    await settle(3_000, health(request()));
    await vi.advanceTimersByTimeAsync(30_000);
    const res = await settle(0, health(request()));
    expect(res.status).toBe(200);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["old", minutesAgo(16)],
    ["missing", null],
  ])(
    "reports cron as error when the last run is %s, but stays healthy",
    async (_, lastRun) => {
      queryLastCronRun.mockResolvedValue(lastRun);
      const { health } = await loadRoutes();
      const res = await settle(0, health(request()));
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("healthy");
      expect(res.body.checks.cron).toEqual({ status: "error" });
    },
  );

  it("reads the last cron run at most once a minute", async () => {
    const { health } = await loadRoutes();
    await settle(0, health(request()));
    await settle(0, health(request()));
    expect(queryLastCronRun).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle(0, health(request()));
    expect(queryLastCronRun).toHaveBeenCalledTimes(2);
  });

  it("gives up on the cron detail after 3 seconds", async () => {
    queryCronLastRuns.mockImplementation(never);
    const { health } = await loadRoutes();
    const pending = health(request("?detail=1", "cron-secret"));
    // Detaljen starter først efter tjekkene og dens egne imports.
    await vi.waitFor(() => expect(queryCronLastRuns).toHaveBeenCalled());
    const res = await settle(3_000, pending);
    expect(res.status).toBe(200);
    expect(res.body.detail).toEqual({ cron: { status: "error" } });
  });

  it("answers 503 on /watch after 3 seconds when the query hangs", async () => {
    queryLastWatchAttempt.mockImplementation(never);
    const { watch } = await loadRoutes();
    const res = await settle(3_000, watch());
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "error" });
  });
});
