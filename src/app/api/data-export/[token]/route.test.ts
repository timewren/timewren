import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  sessionUserId: "user-me" as string | null,
  sessionEmail: "demo-eur-test@demo.invalid",
  csvRequest: null as Record<string, unknown> | null,
  orgRequest: null as Record<string, unknown> | null,
  memberOrg: "org-A",
  role: null as string | null,
  updates: 0,
  failSecondPage: false,
  pages: [] as unknown[],
  filters: [] as Parameters<PgDialect["sqlToQuery"]>[0][],
  /** Objektet i lageret; null = findes ikke. */
  stored: null as { stream: ReadableStream; size?: number } | null,
  storageConfigured: true,
  /** where-argumenterne til hvert opslag i dataExportRequests. */
  lookups: [] as unknown[],
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        state.sessionUserId
          ? { user: { id: state.sessionUserId, email: state.sessionEmail } }
          : null,
    },
  },
}));
vi.mock("@/lib/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const mock = drizzle.mock();
  const empty = { findMany: async () => [], findFirst: async () => null };
  const captureFilter = {
    findMany: async ({
      where,
    }: {
      where: Parameters<PgDialect["sqlToQuery"]>[0];
    }) => {
      state.filters.push(where);
      return [];
    },
  };
  return {
    db: {
      select: mock.select.bind(mock),
      query: {
        users: empty,
        companyProfiles: empty,
        emailPreferences: empty,
        projects: captureFilter,
        timeEntries: captureFilter,
        tasks: empty,
        invoiceLines: empty,
        prepaidUsage: empty,
        rateHistory: empty,
        timerTemplates: empty,
        notificationChannels: empty,
        clients: {
          findMany: async ({
            where,
            limit,
          }: {
            where: unknown;
            limit: number;
          }) => {
            state.pages.push(where);
            if (state.failSecondPage && state.pages.length === 2) {
              throw new Error("Page two failed");
            }
            return Array.from(
              { length: state.pages.length === 1 ? limit : 1 },
              (_, i) => ({ id: String(i), name: "Client" }),
            );
          },
        },
        invoices: { findMany: async () => [{ amount: "125.50" }] },
        prepaidPackages: { findMany: async () => [{ totalValue: "450.75" }] },

        dataExportRequests: {
          findFirst: vi
            .fn()
            .mockImplementation(async (args: { where: unknown }) => {
              state.lookups.push(args.where);
              return state.lookups.length === 1
                ? state.orgRequest
                : state.csvRequest;
            })
            .mockName("findFirst"),
        },
        members: {
          findFirst: async ({
            where,
          }: {
            where: Parameters<PgDialect["sqlToQuery"]>[0];
          }) => {
            const { params } = new PgDialect().sqlToQuery(where);
            return state.role &&
              params.includes(state.memberOrg) &&
              params.includes(state.sessionUserId)
              ? { role: state.role }
              : undefined;
          },
        },
      },
      update: () => {
        state.updates++;
        return { set: () => ({ where: async () => undefined }) };
      },
    },
  };
});
vi.mock("@/lib/export/org-export/storage", () => ({
  isExportStorageConfigured: () => state.storageConfigured,
  getOrgExportStream: async () => state.stored,
}));

import { PgDialect } from "drizzle-orm/pg-core";
import { GET } from "./route";

function zipStream() {
  return {
    stream: new Blob([new Uint8Array([80, 75, 3, 4])]).stream(),
    size: 4,
  };
}

function call() {
  return GET(new Request("http://localhost/api/data-export/t"), {
    params: Promise.resolve({ token: "t" }),
  });
}

beforeEach(() => {
  state.failSecondPage = false;
  state.pages = [];
  state.memberOrg = "org-A";
  state.filters = [];
  state.csvRequest = null;
});

describe.each(["org_full", "user_full", "gdpr_full"])(
  "%s download",
  (requestType) => {
    it.each([
      ["removed or pending invitation", null, "org-A"],
      ["administrator elsewhere", "admin", "org-B"],
    ])("returns 403 for %s", async (_, role, org) => {
      state.sessionUserId = "user-me";
      state.role = role;
      state.memberOrg = org!;
      state.lookups = [];
      state.updates = 0;
      const request = {
        userId: "user-me",
        organizationId: "org-A",
        requestType,
        format: "json",
      };
      state.orgRequest = requestType === "gdpr_full" ? null : request;
      state.csvRequest = requestType === "gdpr_full" ? request : null;
      expect((await call()).status).toBe(403);
      expect(state.updates).toBe(0);
    });
  },
);

describe("GET /api/data-export/[token] for organisations-eksport", () => {
  beforeEach(() => {
    state.sessionUserId = "user-me";
    state.orgRequest = {
      id: "req-1",
      userId: "user-me",
      organizationId: "org-A",
      requestType: "org_full",
      status: "ready",
    };
    state.role = "admin";
    state.updates = 0;
    state.storageConfigured = true;
    state.stored = zipStream();
    state.lookups = [];
  });

  it("kræver login", async () => {
    state.sessionUserId = null;
    expect((await call()).status).toBe(401);
  });

  it("en medarbejder får 403 og intet genereres", async () => {
    state.role = "member";
    const res = await call();
    expect(res.status).toBe(403);
    expect(state.updates).toBe(0);
    expect(state.updates).toBe(0);
  });

  it("en bruger uden for organisationen får 403", async () => {
    state.role = null;
    expect((await call()).status).toBe(403);
    expect(state.updates).toBe(0);
  });

  it("en anden bruger end bestilleren får 403", async () => {
    state.sessionUserId = "en-anden";
    expect((await call()).status).toBe(403);
  });

  it("administratoren, der bestilte den, får en ZIP", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Content-Length")).toBe("4");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      new Uint8Array([80, 75, 3, 4]),
    );
    expect(state.updates).toBe(1); // markeret som hentet
  });

  it("mangler ZIP'en i lageret, bygges den ikke om i requesten: 410 og intet markeres hentet", async () => {
    state.stored = null;
    const res = await call();
    expect(res.status).toBe(410);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("udløbet");
    expect(body.error).toContain("Bestil en ny eksport");
    expect(state.updates).toBe(0);
  });

  it("uden objektlager er svaret det samme 410 (intet at hente)", async () => {
    state.storageConfigured = false;
    state.stored = zipStream();
    const res = await call();
    expect(res.status).toBe(410);
    expect(state.updates).toBe(0);
  });
});

describe("GET /api/data-export/[token] for bruger-eksport (egne data)", () => {
  beforeEach(() => {
    state.sessionUserId = "user-me";
    state.orgRequest = {
      id: "req-2",
      userId: "user-me",
      organizationId: "org-A",
      requestType: "user_full",
      status: "ready",
    };
    state.role = "member";
    state.updates = 0;
    state.storageConfigured = true;
    state.stored = zipStream();
    state.lookups = [];
  });

  it("medarbejderen, der bestilte den, får sin ZIP, bygget som bruger-eksport", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Content-Disposition")).toContain("mine-data");
  });

  it("kræver login", async () => {
    state.sessionUserId = null;
    expect((await call()).status).toBe(401);
  });

  it("ejeren af organisationen får 403 på en medarbejders eksport", async () => {
    state.sessionUserId = "ejeren";
    state.role = "owner";
    const res = await call();
    expect(res.status).toBe(403);
    expect(state.updates).toBe(0);
    expect(state.updates).toBe(0);
  });

  it("en kollega i samme organisation får 403", async () => {
    state.sessionUserId = "kollega";
    state.role = "member";
    expect((await call()).status).toBe(403);
    expect(state.updates).toBe(0);
  });

  it("en bruger uden for organisationen får 403", async () => {
    state.role = null;
    expect((await call()).status).toBe(403);
    expect(state.updates).toBe(0);
  });

  it("ZIP-typerne slås op for sig, og den gamle JSON/CSV-gren udelukker dem", async () => {
    // Slå begge opslag op: et der finder intet (udløbet/ukendt token).
    state.orgRequest = null;
    await call();
    expect(state.lookups).toHaveLength(2);
    const dialect = new PgDialect();
    const render = (where: unknown) =>
      dialect.sqlToQuery(where as Parameters<PgDialect["sqlToQuery"]>[0]);
    const zip = render(state.lookups[0]);
    const legacy = render(state.lookups[1]);
    expect(zip.sql).toContain('"request_type" in (');
    expect(zip.params).toEqual(
      expect.arrayContaining(["org_full", "user_full"]),
    );
    expect(legacy.sql).toContain('"request_type" not in (');
    expect(legacy.params).toEqual(
      expect.arrayContaining(["org_full", "user_full"]),
    );
  });
});

describe("GET /api/data-export/[token] for legacy CSV", () => {
  it.each([
    ["1", "demo-eur-test@demo.invalid", "EUR"],
    ["1", "demo-legacy@demo.invalid", "kr"],
    ["0", "demo-eur-test@demo.invalid", "kr"],
  ])(
    "formats CSV amounts with DEMO_MODE=%s for %s",
    async (mode, email, currency) => {
      vi.stubEnv("DEMO_MODE", mode);
      state.sessionUserId = "user-me";
      state.sessionEmail = email;
      state.lookups = [];
      state.orgRequest = null;
      state.role = "admin";
      state.csvRequest = {
        organizationId: "org-A",
        id: "req-csv",
        userId: "user-me",
        format: "csv",
      };

      try {
        const response = await call();
        expect(response.status).toBe(200);
        const csv = await response.text();
        expect(csv).toContain(`125,50 ${currency}`);
        expect(csv).toContain(`450,75 ${currency}`);
      } finally {
        state.csvRequest = null;
        vi.unstubAllEnvs();
      }
    },
  );
});

it("streams scoped JSON pages and counts the last partial page", async () => {
  state.lookups = [];
  state.sessionUserId = "user-me";
  state.role = "owner";
  state.orgRequest = null;
  state.csvRequest = {
    id: "req",
    userId: "user-me",
    organizationId: "org-A",
    format: "json",
  };
  const res = await call();
  expect(state.pages).toHaveLength(0);
  const body = await res.json();
  expect(body.clients).toHaveLength(501);
  expect(body.metadata.totalRecords).toBe(503);
  expect(state.pages).toHaveLength(2);
  const query = new PgDialect().sqlToQuery(
    state.pages[1] as Parameters<PgDialect["sqlToQuery"]>[0],
  );
  expect(query.sql).toContain('"organization_id" =');
  expect(query.sql).toContain('"id" >');
  expect(query.sql).toContain('"is_demo_data" =');
  expect(query.params).toEqual(["user-me", "org-A", false, "499"]);
});

it.each([
  [null, "admin"],
  ["org-A", "member"],
])(
  "rejects unscoped links and demoted admins (%s, %s)",
  async (organizationId, role) => {
    state.lookups = [];
    state.sessionUserId = "user-me";
    state.role = role;
    state.orgRequest = null;
    state.csvRequest = {
      id: "req",
      userId: "user-me",
      organizationId,
      format: "csv",
    };
    expect((await call()).status).toBe(403);
    expect(state.pages).toHaveLength(0);
  },
);

it.each(["json", "csv"])(
  "keeps the %s link ready after a second-page failure",
  async (format) => {
    state.lookups = [];
    state.sessionUserId = "user-me";
    state.role = "admin";
    state.orgRequest = null;
    state.csvRequest = {
      id: "req",
      userId: "user-me",
      organizationId: "org-A",
      format,
    };
    state.updates = 0;
    state.failSecondPage = true;
    await expect((await call()).text()).rejects.toThrow("Page two failed");
    expect(state.pages).toHaveLength(2);
    expect(state.updates).toBe(0);

    state.failSecondPage = false;
    state.lookups = [];
    state.pages = [];
    const retry = await call();
    expect(state.updates).toBe(0);
    await retry.text();
    expect(state.pages).toHaveLength(2);
    expect(state.updates).toBe(1);
  },
);

it.each(["json", "csv"])(
  "filters sample projects and time from %s downloads",
  async (format) => {
    state.lookups = [];
    state.sessionUserId = "user-me";
    state.role = "owner";
    state.orgRequest = null;
    state.csvRequest = {
      id: "req",
      userId: "user-me",
      organizationId: "org-A",
      format,
    };
    await (await call()).text();
    const [project, time] = state.filters.map((where) =>
      new PgDialect().sqlToQuery(where),
    );
    expect(project.sql).toContain('"client_id" not in');
    expect(project.sql).toContain('"is_demo_data" is true');
    expect(project.params).toEqual(["user-me", "org-A"]);
    expect(time.sql).toContain("IS DISTINCT FROM 'demo'");
    expect(time.sql).toContain('"client_id" not in');
    expect(time.sql).toContain('"project_id" not in');
    expect(time.sql.match(/"is_demo_data" is true/g)).toHaveLength(2);
    expect(time.params).toEqual(["user-me", "org-A"]);
  },
);
