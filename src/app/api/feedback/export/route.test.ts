import { afterEach, describe, expect, it, vi } from "vitest";

const MARK = "hemmelig-markoer";
const rows = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => rows.list }),
        }),
      }),
    }),
  },
}));

const { GET } = await import("./route");

const request = (secret?: string) =>
  new Request("https://app.timetrack.dk/api/feedback/export", {
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });

/** Alle tekstfelter fyldt med markøren. */
const report = {
  id: "1a2b3c4d-0000-4000-8000-000000000001",
  type: "bug",
  createdAt: new Date("2026-12-20T10:00:00Z"),
  message: MARK,
  contactEmail: MARK,
  screenshotKey: MARK,
  context: {
    url: `https://app.timetrack.dk/dashboard/invoices/3f1c2d9e-0000-4000-8000-000000000002?q=${MARK}#${MARK}`,
    viewport: MARK,
    userAgent: `Mozilla/5.0 ${MARK} Chrome/130.0 Safari/537.36`,
    appVersion: MARK,
    language: MARK,
    console: [
      {
        ts: MARK,
        level: "error",
        message: MARK,
        stack: [
          {
            file: `https://app.timetrack.dk/_next/static/chunks/a1.js?${MARK}`,
            line: 1,
            col: 37768,
            fn: MARK,
          },
        ],
      },
    ],
    breadcrumbs: [{ kind: "click", target: MARK, text: MARK }],
    elements: [{ selector: MARK, text: MARK }],
    notes: [MARK],
  },
};

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/feedback/export", () => {
  it("findes ikke uden hemmelighed, og forkert nøgle giver ingen data", async () => {
    rows.list = [report];
    vi.stubEnv("FEEDBACK_EXPORT_SECRET", "");
    expect((await GET(request("x"))).status).toBe(404);

    vi.stubEnv("FEEDBACK_EXPORT_SECRET", "rigtig");
    for (const res of [await GET(request()), await GET(request("forkert"))]) {
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain("1a2b3c4d");
    }
  });

  it("giver kun tekniske felter", async () => {
    rows.list = [report];
    vi.stubEnv("FEEDBACK_EXPORT_SECRET", "rigtig");

    const body = await (await GET(request("rigtig"))).text();

    expect(body).not.toContain(MARK);
    expect(JSON.parse(body).reports).toEqual([
      {
        report: "1a2b3c4d",
        type: "bug",
        date: "2026-12-20",
        brand: "timetrack",
        appVersion: null,
        page: "/dashboard/invoices/:id",
        browser: "Chrome",
        errors: [{ file: "/_next/static/chunks/a1.js", line: 1, col: 37768 }],
      },
    ]);
  });

  it("skjuler kundens link i portalen", async () => {
    vi.stubEnv("FEEDBACK_EXPORT_SECRET", "rigtig");
    rows.list = [
      {
        ...report,
        context: { url: "https://timewren.com/portal/abcdefgh/faktura" },
      },
    ];

    const { reports } = await (await GET(request("rigtig"))).json();

    expect(reports[0]).toMatchObject({
      brand: "timewren",
      page: "/portal/:link",
    });
  });
});
